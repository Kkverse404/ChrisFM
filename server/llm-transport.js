/**
 * [INPUT]: 依赖 Node 内置 fetch / AbortController、环境变量 (CHRISFM_LLM_BASE_URL / CHRISFM_LLM_API_KEY / CHRISFM_LLM_PROTOCOL / CHRISFM_LLM_FAST_MODEL / CHRISFM_LLM_STRONG_MODEL) 与零配置兜底 server/brain.js (callAgy)
 * [OUTPUT]: 提供 complete / getTransportInfo / isDirectGatewayConfigured / redactSecrets / parseStructuredToolCalls
 * [POS]: Phase 4 统一模型传输层与快/强分级路由，优先直连持久化 OpenAI/Anthropic 兼容网关（支持固定前缀缓存与原生 tools），未配置或瞬时异常时无缝回退 agy CLI
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

const crypto = require('crypto');

const DEFAULT_TIMEOUT_MS = 45000;
const DEFAULT_OPENAI_FAST_MODEL = 'gpt-4o-mini';
const DEFAULT_OPENAI_STRONG_MODEL = 'gpt-4o';
const DEFAULT_ANTHROPIC_FAST_MODEL = 'claude-3-5-haiku-latest';
const DEFAULT_ANTHROPIC_STRONG_MODEL = 'claude-3-5-sonnet-latest';
const ANTHROPIC_VERSION = '2023-06-01';
const ANTHROPIC_CACHE_BETA = 'prompt-caching-2024-07-31';
const MAX_ANTHROPIC_CACHE_BLOCKS = 4;

function toFiniteOrNull(val) {
  if (
    val === null ||
    val === undefined ||
    typeof val === 'boolean' ||
    Array.isArray(val) ||
    (typeof val === 'string' && !val.trim())
  ) {
    return null;
  }
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function getDefaultCallAgy() {
  // Lazy require prevents circular dependency when brain.js adopts llm-transport.js
  const brain = require('./brain');
  return brain.callAgy;
}

function readEnvConfig(env = process.env) {
  const baseUrl = String(env.CHRISFM_LLM_BASE_URL || '').trim();
  const apiKey = String(env.CHRISFM_LLM_API_KEY || '').trim();
  const rawProtocol = String(env.CHRISFM_LLM_PROTOCOL || 'openai').trim().toLowerCase();
  const protocol = rawProtocol === 'anthropic' ? 'anthropic' : 'openai';
  const genericModel = String(env.CHRISFM_LLM_MODEL || '').trim();

  const defaultFast =
    protocol === 'anthropic' ? DEFAULT_ANTHROPIC_FAST_MODEL : DEFAULT_OPENAI_FAST_MODEL;
  const defaultStrong =
    protocol === 'anthropic' ? DEFAULT_ANTHROPIC_STRONG_MODEL : DEFAULT_OPENAI_STRONG_MODEL;

  const fastModel = String(env.CHRISFM_LLM_FAST_MODEL || genericModel || defaultFast).trim();
  const strongModel = String(env.CHRISFM_LLM_STRONG_MODEL || genericModel || defaultStrong).trim();

  return {
    baseUrl,
    apiKey,
    protocol,
    fastModel,
    strongModel,
  };
}

function isDirectGatewayConfigured(env = process.env) {
  const cfg = readEnvConfig(env);
  return Boolean(cfg.baseUrl && cfg.apiKey);
}

function sanitizeUrlForDisplay(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  try {
    const parsed = new URL(s);
    parsed.username = '';
    parsed.password = '';
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return '[invalid-url]';
  }
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function redactSecrets(text, extraSecrets = []) {
  let out = String(text ?? '');
  if (!out) return '';

  const cfg = readEnvConfig();
  const secrets = [cfg.apiKey, ...(Array.isArray(extraSecrets) ? extraSecrets : [])]
    .map((s) => String(s || '').trim())
    .filter((s) => s.length >= 4);

  for (const secret of secrets) {
    out = out.replace(new RegExp(escapeRegExp(secret), 'g'), '[REDACTED]');
  }

  // Defense-in-depth scrubbing of common token/header/URL-credential patterns
  out = out
    .replace(/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/gi, '$1[REDACTED]@')
    .replace(/(Bearer\s+)[A-Za-z0-9._\-~+/=]{6,}/gi, '$1[REDACTED]')
    .replace(/(x-api-key\s*[:=]\s*)['"]?[A-Za-z0-9._\-~+/=]{6,}['"]?/gi, '$1[REDACTED]')
    .replace(/((?:api[_-]?key|key|authorization|token)\s*[:=]\s*)['"]?[A-Za-z0-9._\-~+/=]{6,}['"]?/gi, '$1[REDACTED]')
    .replace(/\b(?:sk|rk|pk)-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]');

  return out;
}

function getTransportInfo(env = process.env) {
  const cfg = readEnvConfig(env);
  const configured = Boolean(cfg.baseUrl && cfg.apiKey);
  return {
    mode: configured ? 'direct_http' : 'agy_fallback',
    configured,
    hasApiKey: Boolean(cfg.apiKey),
    protocol: cfg.protocol,
    baseUrl: configured ? sanitizeUrlForDisplay(cfg.baseUrl) : '',
    models: {
      fast: configured ? cfg.fastModel : 'agy:low',
      strong: configured ? cfg.strongModel : 'agy:medium',
    },
  };
}

function normalizeTier(tier) {
  return String(tier || 'fast').trim().toLowerCase() === 'strong' ? 'strong' : 'fast';
}

function normalizeSystemBlocks(systemBlocks) {
  if (!systemBlocks) return [];
  const rawList = Array.isArray(systemBlocks) ? systemBlocks : [systemBlocks];
  const out = [];
  for (const item of rawList) {
    if (typeof item === 'string') {
      const text = item.trim();
      if (text) out.push({ text, cacheable: true });
    } else if (item && typeof item === 'object') {
      const text = String(item.text ?? item.content ?? '').trim();
      if (text) {
        out.push({
          text,
          cacheable: item.cacheable !== false,
        });
      }
    }
  }
  return out;
}

function normalizeToolDefs(tools) {
  if (!Array.isArray(tools) || !tools.length) return [];
  const out = [];
  for (const t of tools) {
    if (!t || typeof t !== 'object') continue;
    const fn = t.type === 'function' && t.function && typeof t.function === 'object' ? t.function : t;
    const name = String(fn.name || '').trim();
    if (!name) continue;
    const description = String(fn.description || '').trim();
    const parameters =
      fn.parameters && typeof fn.parameters === 'object'
        ? fn.parameters
        : fn.input_schema && typeof fn.input_schema === 'object'
          ? fn.input_schema
          : { type: 'object', properties: {} };
    out.push({ name, description, parameters });
  }
  return out;
}

function safeParseJsonObject(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  const s = String(raw ?? '').trim();
  if (!s) return {};
  try {
    const parsed = JSON.parse(s);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function normalizeMessages(messages) {
  if (!Array.isArray(messages)) return [];
  const out = [];
  for (const m of messages) {
    if (!m || typeof m !== 'object') continue;
    const role = String(m.role || 'user').trim().toLowerCase();
    const rawToolCalls = Array.isArray(m.toolCalls)
      ? m.toolCalls
      : Array.isArray(m.tool_calls)
        ? m.tool_calls
        : [];
    const normalizedToolCalls = rawToolCalls
      .map((tc, idx) => {
        if (!tc || typeof tc !== 'object') return null;
        const name = String(tc.name || tc.function?.name || '').trim();
        if (!name) return null;
        const id = String(tc.id || `call_${idx + 1}_${crypto.randomBytes(3).toString('hex')}`).trim();
        const args = safeParseJsonObject(tc.arguments ?? tc.function?.arguments ?? tc.input);
        return { id, name, arguments: args };
      })
      .filter(Boolean);

    const content =
      m.content === undefined || m.content === null
        ? ''
        : typeof m.content === 'string'
          ? m.content
          : JSON.stringify(m.content);

    out.push({
      role,
      content,
      ...(normalizedToolCalls.length ? { toolCalls: normalizedToolCalls } : {}),
      ...(m.tool_call_id || m.toolCallId ? { toolCallId: String(m.tool_call_id || m.toolCallId) } : {}),
      ...(m.name ? { name: String(m.name) } : {}),
    });
  }
  return out;
}

function buildEndpointUrl(baseUrl, suffix) {
  const clean = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (clean.endsWith(suffix)) return clean;
  return `${clean}${suffix}`;
}

async function fetchJsonWithTimeout(url, options, fetchFn, timeoutMs, apiKey) {
  const parsedTimeout = toFiniteOrNull(timeoutMs);
  const limit = Math.max(500, parsedTimeout !== null && parsedTimeout > 0 ? parsedTimeout : DEFAULT_TIMEOUT_MS);
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  let timer = null;

  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      if (controller) controller.abort();
      reject(new Error(`LLM HTTP gateway timeout after ${limit}ms`));
    }, limit);
    if (typeof timer.unref === 'function') timer.unref();
  });

  const reqPromise = Promise.resolve().then(() =>
    fetchFn(url, {
      ...options,
      ...(controller ? { signal: controller.signal } : {}),
    })
  );
  // Avoid unhandled rejection if timeout settles first
  reqPromise.catch(() => {});

  try {
    const res = await Promise.race([reqPromise, timeoutPromise]);
    if (!res) {
      throw new Error('LLM HTTP gateway returned empty response object');
    }
    const rawBody = typeof res.text === 'function' ? await res.text() : JSON.stringify(await res.json());
    if (!res.ok) {
      const safeSnippet = redactSecrets(String(rawBody || '').slice(0, 260), [apiKey]);
      const err = new Error(`LLM HTTP gateway status ${res.status}: ${safeSnippet}`);
      err.status = res.status;
      throw err;
    }
    try {
      return JSON.parse(rawBody);
    } catch {
      throw new Error('LLM HTTP gateway returned invalid JSON');
    }
  } catch (err) {
    const safeMsg = redactSecrets(err?.message || String(err), [apiKey]);
    const sanitizedErr = new Error(safeMsg);
    if (err?.status) sanitizedErr.status = err.status;
    throw sanitizedErr;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function extractOpenAiContent(content) {
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : part?.type === 'text' ? String(part.text || '') : ''))
      .filter(Boolean)
      .join('\n')
      .trim();
  }
  return '';
}

async function callOpenAiGateway({
  cfg,
  model,
  tier,
  systemBlocks,
  messages,
  tools,
  jsonMode,
  timeoutMs,
  maxTokens,
  temperature,
  fetchFn,
}) {
  const endpoint = buildEndpointUrl(cfg.baseUrl, '/chat/completions');
  const wireMessages = [];

  if (systemBlocks.length) {
    // Keep stable cacheable blocks first in deterministic order to maximize prefix cache hits
    wireMessages.push({
      role: 'system',
      content: systemBlocks.map((b) => b.text).join('\n\n'),
    });
  }

  for (const m of messages) {
    if (m.role === 'system') {
      if (m.content) wireMessages.push({ role: 'system', content: m.content });
    } else if (m.role === 'assistant') {
      const msgObj = {
        role: 'assistant',
        content: m.content || (m.toolCalls?.length ? null : ''),
      };
      if (m.toolCalls?.length) {
        msgObj.tool_calls = m.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.arguments || {}),
          },
        }));
      }
      wireMessages.push(msgObj);
    } else if (m.role === 'tool') {
      wireMessages.push({
        role: 'tool',
        tool_call_id: m.toolCallId || 'call_unknown',
        ...(m.name ? { name: m.name } : {}),
        content: m.content,
      });
    } else {
      wireMessages.push({
        role: 'user',
        content: m.content,
      });
    }
  }

  const body = {
    model,
    messages: wireMessages,
  };
  const resolvedMaxTokens = toFiniteOrNull(maxTokens);
  if (resolvedMaxTokens !== null && resolvedMaxTokens > 0) {
    body.max_tokens = Math.floor(resolvedMaxTokens);
  }
  const resolvedTemp = toFiniteOrNull(temperature);
  if (resolvedTemp !== null) {
    body.temperature = resolvedTemp;
  }
  if (tools.length) {
    body.tools = tools.map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }));
    body.tool_choice = 'auto';
  } else if (jsonMode) {
    body.response_format = { type: 'json_object' };
  }

  const data = await fetchJsonWithTimeout(
    endpoint,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify(body),
    },
    fetchFn,
    timeoutMs,
    cfg.apiKey
  );

  const choice = Array.isArray(data?.choices) ? data.choices[0] : null;
  const msg = choice?.message || {};
  const text = extractOpenAiContent(msg.content);
  const rawCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
  const toolCalls = rawCalls
    .map((tc, idx) => {
      const name = String(tc?.function?.name || tc?.name || '').trim();
      if (!name) return null;
      return {
        id: String(tc.id || `call_${idx + 1}`),
        name,
        arguments: safeParseJsonObject(tc?.function?.arguments ?? tc?.arguments),
      };
    })
    .filter(Boolean);

  if (!text && !toolCalls.length) {
    throw new Error('OpenAI gateway returned empty content and no tool_calls');
  }

  const usage = data?.usage
    ? {
        promptTokens: toFiniteOrNull(data.usage.prompt_tokens) ?? 0,
        completionTokens: toFiniteOrNull(data.usage.completion_tokens) ?? 0,
        cachedTokens: toFiniteOrNull(data.usage.prompt_tokens_details?.cached_tokens) ?? 0,
      }
    : null;

  return {
    text,
    toolCalls,
    provider: 'openai',
    model: String(data?.model || model),
    tier,
    fallback: false,
    finishReason: String(choice?.finish_reason || ''),
    usage,
  };
}

function serializeToolCallsToText(toolCalls = []) {
  return `[Assistant Tool Request]\n${JSON.stringify({
    tool_calls: toolCalls.map((tc) => ({
      name: tc.name,
      arguments: tc.arguments || {},
    })),
  })}`;
}

function serializeAnthropicBlocksToText(blocks) {
  if (typeof blocks === 'string') return blocks;
  if (!Array.isArray(blocks)) return String(blocks ?? '');
  return blocks
    .map((b) => {
      if (!b || typeof b !== 'object') return String(b ?? '');
      if (b.type === 'text') return String(b.text || '');
      if (b.type === 'tool_use') {
        return serializeToolCallsToText([{ name: b.name, arguments: b.input || {} }]);
      }
      if (b.type === 'tool_result') {
        const body = typeof b.content === 'string' ? b.content : JSON.stringify(b.content ?? '');
        return `[Tool Result: ${b.tool_use_id || 'tool'}]\n${body}`;
      }
      return JSON.stringify(b);
    })
    .filter(Boolean)
    .join('\n\n');
}

function toAnthropicBlockArray(content) {
  if (Array.isArray(content)) return content.slice();
  const str = String(content ?? '');
  return str ? [{ type: 'text', text: str }] : [];
}

function pushAnthropicWireMessage(wireMessages, role, content) {
  const prev = wireMessages[wireMessages.length - 1];
  if (prev && prev.role === role) {
    if (typeof prev.content === 'string' && typeof content === 'string') {
      prev.content = prev.content && content ? `${prev.content}\n\n${content}` : prev.content || content;
    } else {
      const merged = [...toAnthropicBlockArray(prev.content), ...toAnthropicBlockArray(content)];
      prev.content = merged.length ? merged : [{ type: 'text', text: '' }];
    }
    return;
  }
  wireMessages.push({ role, content });
}

async function callAnthropicGateway({
  cfg,
  model,
  tier,
  systemBlocks,
  messages,
  tools,
  timeoutMs,
  maxTokens,
  temperature,
  fetchFn,
}) {
  const endpoint = buildEndpointUrl(cfg.baseUrl, '/messages');
  const hasTools = Array.isArray(tools) && tools.length > 0;

  // Attach cache_control: { type: 'ephemeral' } to cacheable system blocks (capped per Anthropic spec)
  let cacheMarked = 0;
  const wireSystem = systemBlocks.map((b) => {
    const block = { type: 'text', text: b.text };
    if (b.cacheable && cacheMarked < MAX_ANTHROPIC_CACHE_BLOCKS) {
      block.cache_control = { type: 'ephemeral' };
      cacheMarked += 1;
    }
    return block;
  });

  // Merge consecutive turns of the same role and flatten tool_use/tool_result to plain text when tools.length === 0
  const wireMessages = [];
  for (const m of messages) {
    if (!m || m.role === 'system') continue;
    if (m.role === 'tool') {
      if (hasTools) {
        const toolResultBlock = {
          type: 'tool_result',
          tool_use_id: m.toolCallId || 'call_unknown',
          content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? ''),
        };
        pushAnthropicWireMessage(wireMessages, 'user', [toolResultBlock]);
      } else {
        const bodyText = typeof m.content === 'string' ? m.content : serializeAnthropicBlocksToText(m.content);
        pushAnthropicWireMessage(wireMessages, 'user', `[Tool Result: ${m.name || m.toolCallId || 'tool'}]\n${bodyText}`);
      }
    } else if (m.role === 'assistant') {
      if (hasTools) {
        const blocks = [];
        if (Array.isArray(m.content)) {
          blocks.push(...m.content);
        } else if (m.content) {
          blocks.push({ type: 'text', text: String(m.content) });
        }
        for (const tc of m.toolCalls || []) {
          blocks.push({
            type: 'tool_use',
            id: tc.id,
            name: tc.name,
            input: tc.arguments || {},
          });
        }
        pushAnthropicWireMessage(
          wireMessages,
          'assistant',
          blocks.length ? blocks : [{ type: 'text', text: '' }]
        );
      } else {
        const parts = [];
        const baseText = serializeAnthropicBlocksToText(m.content);
        if (baseText) parts.push(baseText);
        if (Array.isArray(m.toolCalls) && m.toolCalls.length) {
          parts.push(serializeToolCallsToText(m.toolCalls));
        }
        pushAnthropicWireMessage(wireMessages, 'assistant', parts.join('\n\n') || '');
      }
    } else {
      const content = hasTools
        ? Array.isArray(m.content)
          ? m.content
          : String(m.content ?? '')
        : serializeAnthropicBlocksToText(m.content);
      pushAnthropicWireMessage(wireMessages, 'user', content);
    }
  }

  const cleanMessages = wireMessages.map(({ role, content }) => ({ role, content }));
  if (!cleanMessages.length) {
    cleanMessages.push({ role: 'user', content: 'Please proceed.' });
  } else if (cleanMessages[0].role !== 'user') {
    cleanMessages.unshift({ role: 'user', content: 'Please proceed.' });
  }

  const parsedMaxTokens = toFiniteOrNull(maxTokens);
  const resolvedMaxTokens =
    parsedMaxTokens !== null && parsedMaxTokens > 0
      ? Math.floor(parsedMaxTokens)
      : tier === 'strong'
        ? 2048
        : 1024;

  const body = {
    model,
    max_tokens: resolvedMaxTokens,
    messages: cleanMessages,
  };
  if (wireSystem.length) {
    body.system = wireSystem;
  }
  const resolvedTemp = toFiniteOrNull(temperature);
  if (resolvedTemp !== null) {
    body.temperature = resolvedTemp;
  }
  if (hasTools) {
    body.tools = tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters,
    }));
  }

  const data = await fetchJsonWithTimeout(
    endpoint,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': cfg.apiKey,
        'anthropic-version': ANTHROPIC_VERSION,
        'anthropic-beta': ANTHROPIC_CACHE_BETA,
      },
      body: JSON.stringify(body),
    },
    fetchFn,
    timeoutMs,
    cfg.apiKey
  );

  const blocks = Array.isArray(data?.content) ? data.content : [];
  const textParts = [];
  const toolCalls = [];
  for (const b of blocks) {
    if (!b || typeof b !== 'object') continue;
    if (b.type === 'text' && b.text) {
      textParts.push(String(b.text));
    } else if (b.type === 'tool_use' && b.name) {
      toolCalls.push({
        id: String(b.id || `toolu_${toolCalls.length + 1}`),
        name: String(b.name).trim(),
        arguments: safeParseJsonObject(b.input),
      });
    }
  }
  const text = textParts.join('\n').trim();
  if (!text && !toolCalls.length) {
    throw new Error('Anthropic gateway returned empty content and no tool_use');
  }

  const usage = data?.usage
    ? {
        promptTokens: toFiniteOrNull(data.usage.input_tokens) ?? 0,
        completionTokens: toFiniteOrNull(data.usage.output_tokens) ?? 0,
        cachedTokens: toFiniteOrNull(data.usage.cache_read_input_tokens) ?? 0,
        cacheCreationTokens: toFiniteOrNull(data.usage.cache_creation_input_tokens) ?? 0,
      }
    : null;

  return {
    text,
    toolCalls,
    provider: 'anthropic',
    model: String(data?.model || model),
    tier,
    fallback: false,
    finishReason: String(data?.stop_reason || ''),
    usage,
  };
}

function buildAgyPrompt({ systemBlocks, messages, tools, jsonMode }) {
  const sections = [];

  if (systemBlocks.length) {
    sections.push(systemBlocks.map((b) => b.text).join('\n\n'));
  }

  if (tools.length) {
    const toolManifest = tools
      .map((t) => {
        const schema = JSON.stringify(t.parameters || {});
        return `- ${t.name}: ${t.description} | args schema: ${schema}`;
      })
      .join('\n');
    sections.push(
      `## Available Read-Only Tools\n${toolManifest}\n\nIf you need tool results before your final answer, reply ONLY with JSON:\n{"tool_calls":[{"name":"<tool_name>","arguments":{...}}]}\nOtherwise reply directly with your final JSON answer.`
    );
  }

  if (messages.length) {
    const transcript = messages
      .map((m) => {
        if (m.role === 'tool') {
          return `[Tool Result: ${m.name || m.toolCallId || 'tool'}]\n${m.content}`;
        }
        if (m.role === 'assistant') {
          if (m.toolCalls?.length) {
            return `[Assistant Tool Request]\n${JSON.stringify({ tool_calls: m.toolCalls.map(({ name, arguments: args }) => ({ name, arguments: args })) })}`;
          }
          return `[Assistant]\n${m.content}`;
        }
        if (m.role === 'system') {
          return `[System]\n${m.content}`;
        }
        return `[User]\n${m.content}`;
      })
      .join('\n\n');
    sections.push(transcript);
  }

  if (jsonMode && !tools.length) {
    sections.push('Output strictly valid JSON only (no extra commentary or code fences).');
  }

  return sections.filter(Boolean).join('\n\n');
}

function parseStructuredToolCalls(rawText, allowedTools = []) {
  const s = String(rawText || '').trim();
  if (!s || !allowedTools.length) return [];
  const allowedNames = new Set(allowedTools.map((t) => t.name));

  let parsed = null;
  try {
    const brain = require('./brain');
    parsed = brain.extractJson(s);
  } catch {
    const start = s.indexOf('{');
    const end = s.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        parsed = JSON.parse(s.slice(start, end + 1));
      } catch {
        parsed = null;
      }
    }
  }
  if (!parsed || typeof parsed !== 'object') return [];

  const list = Array.isArray(parsed.tool_calls)
    ? parsed.tool_calls
    : Array.isArray(parsed.toolCalls)
      ? parsed.toolCalls
      : [];
  if (!list.length) return [];

  return list
    .map((tc, idx) => {
      if (!tc || typeof tc !== 'object') return null;
      const name = String(tc.name || tc.function?.name || '').trim();
      if (!name || !allowedNames.has(name)) return null;
      return {
        id: String(tc.id || `agy_call_${idx + 1}`),
        name,
        arguments: safeParseJsonObject(tc.arguments ?? tc.args ?? tc.input ?? tc.function?.arguments),
      };
    })
    .filter(Boolean);
}

async function complete({
  systemBlocks = [],
  messages = [],
  tools = [],
  tier = 'fast',
  jsonMode = false,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  priority = 'background',
  maxTokens = null,
  temperature = undefined,
  fallbackToAgy = true,
  fetchFn = globalThis.fetch,
  callAgyFn = null,
} = {}) {
  const resolvedTier = normalizeTier(tier);
  const normSystem = normalizeSystemBlocks(systemBlocks);
  const normMessages = normalizeMessages(messages);
  const normTools = normalizeToolDefs(tools);
  const cfg = readEnvConfig();
  const useDirectHttp = Boolean(cfg.baseUrl && cfg.apiKey && typeof fetchFn === 'function');

  let fallbackReason = '';

  if (useDirectHttp) {
    const model = resolvedTier === 'strong' ? cfg.strongModel : cfg.fastModel;
    try {
      if (cfg.protocol === 'anthropic') {
        return await callAnthropicGateway({
          cfg,
          model,
          tier: resolvedTier,
          systemBlocks: normSystem,
          messages: normMessages,
          tools: normTools,
          timeoutMs,
          maxTokens,
          temperature,
          fetchFn,
        });
      }
      return await callOpenAiGateway({
        cfg,
        model,
        tier: resolvedTier,
        systemBlocks: normSystem,
        messages: normMessages,
        tools: normTools,
        jsonMode,
        timeoutMs,
        maxTokens,
        temperature,
        fetchFn,
      });
    } catch (err) {
      fallbackReason = redactSecrets(err?.message || String(err), [cfg.apiKey]);
      if (!fallbackToAgy) {
        throw new Error(fallbackReason);
      }
      console.warn(
        `[ChrisFM LLMTransport] Direct ${cfg.protocol} gateway failed (${fallbackReason}); falling back to agy CLI`
      );
    }
  }

  const agyRunner = typeof callAgyFn === 'function' ? callAgyFn : getDefaultCallAgy();
  const effort = resolvedTier === 'strong' ? 'medium' : 'low';
  const prompt = buildAgyPrompt({
    systemBlocks: normSystem,
    messages: normMessages,
    tools: normTools,
    jsonMode,
  });

  try {
    const rawOut = await agyRunner(prompt, {
      effort,
      timeoutMs,
      priority,
    });
    const text = String(rawOut || '').trim();
    const toolCalls = normTools.length ? parseStructuredToolCalls(text, normTools) : [];
    return {
      text,
      toolCalls,
      provider: 'agy',
      model: `agy:${effort}`,
      tier: resolvedTier,
      fallback: Boolean(fallbackReason),
      ...(fallbackReason ? { fallbackReason } : {}),
      finishReason: toolCalls.length ? 'tool_calls' : 'stop',
      usage: null,
    };
  } catch (err) {
    const safeErr = redactSecrets(err?.message || String(err), [cfg.apiKey]);
    throw new Error(safeErr);
  }
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  complete,
  getTransportInfo,
  isDirectGatewayConfigured,
  redactSecrets,
  parseStructuredToolCalls,
};
