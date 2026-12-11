const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const hosts = require('./hosts');
const state = require('./state');
const schedule = require('./schedule');
const candidates = require('./candidates');
const rotation = require('./rotation');
const memory = require('./memory');
const actionsMod = require('./actions');
const { DEFAULT_MOOD_QUADS, normalizeMoodQuads } = require('./distill');
const { splitSpeechParts } = require('./tts');

function getRadioEngineSafe() {
  try {
    return require('./radio-engine');
  } catch {
    return null;
  }
}

function getStationsSafe() {
  try {
    return require('./stations');
  } catch {
    return null;
  }
}

function getLlmTransportSafe() {
  try {
    return require('./llm-transport');
  } catch {
    return null;
  }
}

function getMusicologySafe() {
  try {
    return require('./musicology');
  } catch {
    return null;
  }
}

const PERSONA_DOC_PATH = path.join(__dirname, '..', 'prompts', 'dj-persona.md');
const MAX_ARGV_PROMPT_CHARS = 28000;
const envAgyConc = state.toFiniteOrNull(process.env.CHRISFM_AGY_CONCURRENCY);
const AGY_MAX_CONCURRENCY = Math.max(1, envAgyConc !== null && envAgyConc >= 1 ? Math.floor(envAgyConc) : 2);
const MAX_AGY_OUTPUT_BYTES = 2 * 1024 * 1024;
const AGY_KILL_ESCALATION_MS = 3000;

const PERSONA_PROMPTS = Object.fromEntries(
  Object.values(hosts.HOSTS).map((h) => [h.id, h.personaPrompt])
);

let cachedPersonaDoc = null;
let cachedPersonaMtimeMs = 0;

function resolvePersonaId(personaId) {
  return hosts.mapLegacyPersona(personaId) || 'hean';
}

function isEnglishPersona(personaId) {
  return hosts.getHost(personaId).language === 'en';
}

function resolveActiveHost({ host, settings = {} } = {}) {
  if (host && typeof host === 'object' && host.id) {
    return hosts.HOSTS[host.id] || host;
  }
  if (typeof host === 'string' && host.trim()) {
    return hosts.getHost(host.trim());
  }
  if (settings.pinnedHost) {
    const pinned = hosts.mapLegacyPersona(settings.pinnedHost);
    if (pinned && hosts.HOSTS[pinned]) return hosts.HOSTS[pinned];
  }
  if (settings.persona) {
    const mapped = hosts.mapLegacyPersona(settings.persona);
    if (mapped && hosts.HOSTS[mapped]) return hosts.HOSTS[mapped];
  }
  return hosts.pickHost({ djLanguage: settings.djLanguage || 'zh' });
}

function loadPersonaDoc() {
  try {
    const stat = fs.statSync(PERSONA_DOC_PATH);
    if (cachedPersonaDoc !== null && stat.mtimeMs === cachedPersonaMtimeMs) {
      return cachedPersonaDoc;
    }
    cachedPersonaDoc = fs.readFileSync(PERSONA_DOC_PATH, 'utf8').trim();
    cachedPersonaMtimeMs = stat.mtimeMs;
    return cachedPersonaDoc;
  } catch {
    return '';
  }
}

// --- Global agy CLI Concurrency Semaphore & Graceful Child Cleanup ---
const activeAgyChildren = new Set();
const agyWaitQueue = []; // { priorityRank, resolve }
let agyActiveCount = 0;
let agyShuttingDown = false;
let agyMaxConcurrency = AGY_MAX_CONCURRENCY;

function setAgyMaxConcurrency(limit) {
  const parsed = state.toFiniteOrNull(limit);
  const n = parsed !== null ? Math.floor(parsed) : NaN;
  if (Number.isFinite(n) && n >= 1) agyMaxConcurrency = n;
  return agyMaxConcurrency;
}

function getAgyConcurrencyState() {
  return {
    active: agyActiveCount,
    queued: agyWaitQueue.length,
    max: agyMaxConcurrency,
    activeChildren: activeAgyChildren.size,
  };
}

function acquireAgySlot(priority = 'background') {
  const priorityRank = priority === 'interactive' ? 0 : 1;
  if (agyActiveCount < agyMaxConcurrency) {
    agyActiveCount += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const entry = { priorityRank, resolve };
    // Interactive requests jump ahead of queued background tasks (FIFO within same priority)
    let insertIdx = agyWaitQueue.length;
    if (priorityRank === 0) {
      insertIdx = agyWaitQueue.findIndex((item) => item.priorityRank > 0);
      if (insertIdx === -1) insertIdx = agyWaitQueue.length;
    }
    agyWaitQueue.splice(insertIdx, 0, entry);
  });
}

function releaseAgySlot() {
  agyActiveCount = Math.max(0, agyActiveCount - 1);
  if (agyWaitQueue.length > 0 && agyActiveCount < agyMaxConcurrency) {
    const next = agyWaitQueue.shift();
    agyActiveCount += 1;
    next.resolve();
  }
}

function terminateChildProcess(child, signal = 'SIGTERM') {
  if (!child || child.killed) return;
  try {
    if (process.platform !== 'win32' && child.pid) {
      process.kill(-child.pid, signal);
    } else {
      child.kill(signal);
    }
  } catch {
    try {
      child.kill(signal);
    } catch {
      // ignore already exited child
    }
  }
}

function forceKillChildProcess(child) {
  if (!child) return;
  try {
    if (process.platform !== 'win32' && child.pid) {
      process.kill(-child.pid, 'SIGKILL');
      return;
    }
    child.kill('SIGKILL');
    if (process.platform === 'win32' && child.pid) {
      const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      killer.on('error', () => {});
    }
  } catch {
    // ignore
  }
}

function shutdownAgy() {
  agyShuttingDown = true;
  for (const child of Array.from(activeAgyChildren)) {
    terminateChildProcess(child, 'SIGTERM');
    forceKillChildProcess(child);
    activeAgyChildren.delete(child);
  }
}

process.once('exit', () => {
  shutdownAgy();
});

function truncatePreservingTail(rawPrompt, maxChars = MAX_ARGV_PROMPT_CHARS) {
  if (rawPrompt.length <= maxChars) return rawPrompt;
  const tailBudget = Math.min(4800, Math.floor(maxChars * 0.25));
  const notice = '\n\n[以上中间参考已按长度预算精简，请严格遵守末尾任务指令与 JSON 格式输出]\n\n';
  const headBudget = Math.max(200, maxChars - tailBudget - notice.length);
  return `${rawPrompt.slice(0, headBudget)}${notice}${rawPrompt.slice(-tailBudget)}`;
}

function runSingleAgyAttempt(safePrompt, { effort = 'low', timeoutMs = 90000, spawnFn = spawn, maxOutputBytes = MAX_AGY_OUTPUT_BYTES, killEscalationMs = AGY_KILL_ESCALATION_MS } = {}) {
  return new Promise((resolve, reject) => {
    const isPosix = process.platform !== 'win32';
    const child = spawnFn(
      'agy',
      ['--output-format', 'json', '--disable-slash-commands', '--effort', effort, '-p', safePrompt],
      {
        windowsHide: true,
        detached: isPosix,
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );

    activeAgyChildren.add(child);
    let stdout = '';
    let stderr = '';
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    let timer = null;
    let escalationTimer = null;

    const cleanupTimers = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (escalationTimer) {
        clearTimeout(escalationTimer);
        escalationTimer = null;
      }
      activeAgyChildren.delete(child);
    };

    const failOnce = (err) => {
      if (settled) return;
      settled = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      reject(err);
    };

    const killWithEscalation = () => {
      terminateChildProcess(child, 'SIGTERM');
      escalationTimer = setTimeout(() => {
        escalationTimer = null;
        forceKillChildProcess(child);
        activeAgyChildren.delete(child);
      }, killEscalationMs);
      if (typeof escalationTimer.unref === 'function') escalationTimer.unref();
    };

    timer = setTimeout(() => {
      timer = null;
      killWithEscalation();
      failOnce(new Error('Antigravity (agy) 响应超时'));
    }, timeoutMs);

    child.stdout?.on('data', (chunk) => {
      if (settled) return;
      const bufLen = Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(String(chunk), 'utf8');
      stdoutBytes += bufLen;
      if (stdoutBytes > maxOutputBytes) {
        killWithEscalation();
        failOnce(new Error('Antigravity (agy) 输出超出 2MB 上限'));
        return;
      }
      stdout += chunk.toString('utf8');
    });

    child.stderr?.on('data', (chunk) => {
      if (settled) return;
      const bufLen = Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(String(chunk), 'utf8');
      stderrBytes += bufLen;
      if (stderrBytes > maxOutputBytes) {
        killWithEscalation();
        failOnce(new Error('Antigravity (agy) 错误输出超出 2MB 上限'));
        return;
      }
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      cleanupTimers();
      failOnce(new Error(`调用 agy CLI 失败: ${err.message}`));
    });

    child.on('close', (code) => {
      cleanupTimers();
      if (settled) return;
      settled = true;
      if (code !== 0) {
        return reject(new Error(`agy CLI 退出码 ${code}: ${stderr.slice(0, 300)}`));
      }
      try {
        const parsed = JSON.parse(stdout);
        resolve(parsed.response || parsed.result || stdout);
      } catch {
        resolve(stdout.trim());
      }
    });
  });
}

async function callAgy(
  prompt,
  {
    effort = 'low',
    timeoutMs = 90000,
    priority = 'background',
    retries = 1,
    retryDelayMs = 350,
    spawnFn = spawn,
    maxOutputBytes = MAX_AGY_OUTPUT_BYTES,
    killEscalationMs = AGY_KILL_ESCALATION_MS,
  } = {}
) {
  const rawPrompt = String(prompt || '');
  const safePrompt = truncatePreservingTail(rawPrompt, MAX_ARGV_PROMPT_CHARS);
  const parsedRetries = state.toFiniteOrNull(retries);
  const maxAttempts = 1 + Math.max(0, Math.min(2, Math.floor(parsedRetries ?? 0)));

  let lastErr = null;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (agyShuttingDown) {
      throw new Error('agy CLI 正在关闭，已中止调用');
    }
    await acquireAgySlot(priority);
    try {
      const out = await runSingleAgyAttempt(safePrompt, {
        effort,
        timeoutMs,
        spawnFn,
        maxOutputBytes,
        killEscalationMs,
      });
      if (String(out || '').trim()) {
        return out;
      }
      lastErr = new Error('agy CLI 返回空响应');
    } catch (err) {
      lastErr = err;
      if (/输出超出 2MB 上限|ENOENT/.test(String(err?.message || ''))) {
        throw err;
      }
    } finally {
      releaseAgySlot();
    }

    if (attempt + 1 < maxAttempts && !agyShuttingDown && retryDelayMs > 0) {
      await new Promise((r) => setTimeout(r, retryDelayMs));
    }
  }
  throw lastErr || new Error('调用 agy CLI 失败');
}

async function invokeModel(
  callModel,
  prompt,
  {
    tier = 'fast',
    effort = 'low',
    priority = 'background',
    jsonMode = true,
    timeoutMs = undefined,
    systemBlocks = null,
  } = {}
) {
  const runner = typeof callModel === 'function' ? callModel : callAgy;
  const resolvedTimeoutMs = state.toFiniteOrNull(timeoutMs);
  if (runner === callAgy) {
    const transport = getLlmTransportSafe();
    if (transport && typeof transport.isDirectGatewayConfigured === 'function' && transport.isDirectGatewayConfigured()) {
      const res = await transport.complete({
        systemBlocks: Array.isArray(systemBlocks) ? systemBlocks : [],
        messages: [{ role: 'user', content: String(prompt || '') }],
        tier: tier === 'strong' ? 'strong' : 'fast',
        jsonMode,
        priority,
        ...(resolvedTimeoutMs !== null && resolvedTimeoutMs > 0 ? { timeoutMs: resolvedTimeoutMs } : {}),
        callAgyFn: callAgy,
      });
      return String(res?.text || '');
    }
  }
  const opts = { effort, priority };
  if (resolvedTimeoutMs !== null && resolvedTimeoutMs > 0) opts.timeoutMs = resolvedTimeoutMs;
  return await runner(prompt, opts);
}

function formatMusicologyInput(card, { maxChars = 320, isEn = false } = {}) {
  if (!card) return '';
  if (typeof card === 'string') return card.replace(/\s+/g, ' ').trim().slice(0, maxChars);
  if (typeof card === 'object') {
    const musicologyMod = getMusicologySafe();
    if (musicologyMod && typeof musicologyMod.formatCardForPrompt === 'function') {
      const formatted = musicologyMod.formatCardForPrompt(card, { maxChars, isEn });
      if (formatted) return formatted;
    }
    const summary = String(card.summary || card.neteaseStory || card.wikiBio || '').replace(/\s+/g, ' ').trim();
    return summary ? summary.slice(0, maxChars) : '';
  }
  return '';
}

function buildExtraAgentContextSections({
  musicologyCard = null,
  bridgeConnectionHint = '',
  episodicContext = '',
  notebookContext = '',
  isEn = false,
} = {}) {
  const sections = [];
  const cardText = formatMusicologyInput(musicologyCard, { maxChars: 320, isEn });
  const connText = String(bridgeConnectionHint || '').replace(/\s+/g, ' ').trim().slice(0, 220);
  if (cardText || connText) {
    const lines = [];
    if (cardText) lines.push(cardText);
    if (connText) {
      lines.push(isEn ? `Musical Connection Hint: ${connText}` : `曲间关联线索：${connText}`);
    }
    sections.push({
      key: 'musicology',
      text: isEn
        ? `## Verified Musicology Notes\n${lines.join('\n')}`
        : `## 乐评与音乐史资料卡（仅作真实依据，勿背词条）\n${lines.join('\n')}`,
      pinned: false,
      trimOrder: 58,
      minChars: 120,
    });
  }
  const epStr = String(episodicContext || '').trim();
  if (epStr) {
    sections.push({
      key: 'episodic',
      text: epStr.startsWith('#') ? epStr : isEn ? `## Episodic Memory\n${epStr}` : `## 近期情景记忆\n${epStr}`,
      pinned: false,
      trimOrder: 52,
      minChars: 100,
    });
  }
  const nbStr = String(notebookContext || '').trim();
  if (nbStr) {
    sections.push({
      key: 'notebook',
      text: nbStr.startsWith('#') ? nbStr : isEn ? `## Live Show Notebook\n${nbStr}` : `## 当班电台笔记本\n${nbStr}`,
      pinned: false,
      trimOrder: 62,
      minChars: 120,
    });
  }
  return sections;
}

function repairJsonText(str) {
  const s = String(str || '');
  let escaped = '';
  let inString = false;
  let backslashCount = 0;

  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inString) {
      if (ch === '\\') {
        backslashCount += 1;
        escaped += ch;
        continue;
      }
      if (ch === '"' && backslashCount % 2 === 0) {
        inString = false;
        escaped += ch;
        backslashCount = 0;
        continue;
      }
      backslashCount = 0;
      if (ch === '\n') {
        escaped += '\\n';
      } else if (ch === '\r') {
        escaped += '\\r';
      } else if (ch === '\t') {
        escaped += '\\t';
      } else {
        escaped += ch;
      }
    } else {
      if (ch === '"') {
        inString = true;
        backslashCount = 0;
      }
      escaped += ch;
    }
  }

  // Strip trailing commas before '}' or ']' strictly outside string literals
  let out = '';
  inString = false;
  backslashCount = 0;
  for (let i = 0; i < escaped.length; i++) {
    const ch = escaped[i];
    if (inString) {
      if (ch === '\\') {
        backslashCount += 1;
      } else if (ch === '"' && backslashCount % 2 === 0) {
        inString = false;
        backslashCount = 0;
      } else {
        backslashCount = 0;
      }
      out += ch;
      continue;
    }
    if (ch === '"') {
      inString = true;
      backslashCount = 0;
      out += ch;
      continue;
    }
    if (ch === ',') {
      let j = i + 1;
      while (j < escaped.length && /\s/.test(escaped[j])) j++;
      if (j < escaped.length && (escaped[j] === '}' || escaped[j] === ']')) {
        continue;
      }
    }
    out += ch;
  }
  return out;
}

function parseJsonTolerant(slice) {
  try {
    return JSON.parse(slice);
  } catch {
    return JSON.parse(repairJsonText(slice));
  }
}

function extractJson(text, { allowArray = false } = {}) {
  const raw = String(text || '').trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start !== -1 && end > start) {
    return parseJsonTolerant(candidate.slice(start, end + 1));
  }
  if (allowArray) {
    const arrStart = candidate.indexOf('[');
    const arrEnd = candidate.lastIndexOf(']');
    if (arrStart !== -1 && arrEnd > arrStart) {
      return parseJsonTolerant(candidate.slice(arrStart, arrEnd + 1));
    }
  }
  throw new Error('AI 返回内容不是有效 JSON');
}

function cleanSpokenText(text) {
  if (!text) return '';
  return String(text)
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/\[[^\]]*(?:停顿|轻笑|笑声|呼吸|音乐|渐弱|渐强)[^\]]*\]/g, '')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function joinSpeechParts(parts, isEn = false) {
  if (!Array.isArray(parts) || !parts.length) return '';
  if (isEn) return parts.join(' ').replace(/\s{2,}/g, ' ').trim();
  let out = '';
  for (const part of parts) {
    if (!part) continue;
    if (!out) {
      out = part;
    } else if (/[。！？…]$/.test(out) && /^[\u3400-\u9fff]/.test(part)) {
      out += part;
    } else {
      out += ` ${part}`;
    }
  }
  return out.trim();
}

function normalizeParts(rawParts, fallbackSay, segmentType = 'bridge', isEn = false) {
  if (segmentType === 'silence') return [];
  const maxByType = {
    cold_open: 4,
    bridge: 2,
    track_story: 2,
    quick_touch: 2,
    station_id: 2,
  };
  const maxParts = maxByType[segmentType] || 4;

  let cleaned = [];
  if (Array.isArray(rawParts) && rawParts.length) {
    cleaned = rawParts.map((p) => cleanSpokenText(p)).filter(Boolean);
  }
  if (!cleaned.length && fallbackSay) {
    cleaned = splitSpeechParts(cleanSpokenText(fallbackSay), { maxParts });
  } else if (cleaned.length === 1 && (segmentType === 'cold_open' || cleaned[0].length > (isEn ? 175 : 68))) {
    cleaned = splitSpeechParts(cleaned[0], { maxParts });
  } else if (cleaned.length > maxParts) {
    cleaned = splitSpeechParts(joinSpeechParts(cleaned, isEn), { maxParts });
  }

  return cleaned;
}

function resolveFullSay(rawSay, parts, isEn = false) {
  const joined = joinSpeechParts(parts, isEn);
  if (!rawSay) return joined;
  if (joined && joined.length > rawSay.length + 2) return joined;
  return rawSay;
}

function getTimeContext(now = new Date()) {
  const daysZh = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const daysEn = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const hour = now.getHours();
  const def = schedule.slotAt(now);

  return {
    dateStr: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
      now.getDate()
    ).padStart(2, '0')}`,
    dayOfWeek: daysZh[now.getDay()],
    dayOfWeekEn: daysEn[now.getDay()],
    timeStr: `${hh}:${mm}`,
    hour,
    slot: def.title,
    slotEn: def.titleEn,
    slotId: def.id,
  };
}

function defaultSegmentTitle(time, isEn, fallbackKind = 'cold_open') {
  if (isEn) {
    if (fallbackKind === 'bridge') return `${time.slotEn} Segue`;
    if (fallbackKind === 'quick_touch') return `${time.dayOfWeekEn} Note`;
    if (fallbackKind === 'station_id') return `Top of the Hour`;
    return `${time.dayOfWeekEn} ${time.slotEn}`;
  }
  if (fallbackKind === 'station_id') return `${time.timeStr} 整点频率`;
  const map = {
    清晨唤醒: '晨光里的第一拍',
    上午专注: '桌面上的安静频段',
    午后松弛: '午后慢拍时光',
    傍晚时分: '暮色里的晚间频率',
    傍晚夜驾: '暮色里的晚间频率',
    深夜微醺: '深夜窗前的慢拍',
  };
  return map[time.slot] || `${time.dayOfWeek}夜色频段`;
}

function stripAnchorSection(taste) {
  if (!taste) return '';
  return String(taste)
    .replace(/\r?\n##\s*(?:代表(?:艺人坐标与)?锚点曲目|代表曲目锚点)[\s\S]*?(?=\r?\n##\s|$)/g, '')
    .replace(/^##\s*(?:代表(?:艺人坐标与)?锚点曲目|代表曲目锚点)[\s\S]*?(?=\r?\n##\s|$)/g, '')
    .trim();
}

function splitMarkdownSections(doc) {
  const raw = String(doc || '').trim();
  if (!raw) return [];
  const parts = raw.split(/(?=\r?\n##\s)/);
  return parts
    .map((p) => p.trim())
    .filter(Boolean)
    .map((block) => {
      const firstLine = block.split(/\r?\n/, 1)[0] || '';
      const heading = firstLine.replace(/^#+\s*/, '').trim();
      return { heading, block };
    });
}

function trimTasteBySections(taste, maxChars = 3600) {
  const raw = String(taste || '').trim();
  if (!raw || raw.length <= maxChars) return raw;
  const sections = splitMarkdownSections(raw);
  if (sections.length <= 1) return raw.slice(0, maxChars);

  // Preserve high-value voice/strategy sections (including tail "主播播报语气法则" & late-night guidance)
  const scoreSection = (sec, idx) => {
    const h = sec.heading;
    if (idx === 0) return 100;
    if (/语气法则|播报语气|主播|说话|口播/.test(h)) return 95;
    if (/核心标签|听歌画像|审美/.test(h)) return 90;
    if (/分时段|时段|深夜|策略/.test(h)) return 85;
    if (/锚点/.test(h)) return 10;
    return 50;
  };

  const indexed = sections.map((sec, idx) => ({ ...sec, idx, score: scoreSection(sec, idx) }));
  const byPriority = indexed.slice().sort((a, b) => b.score - a.score || a.idx - b.idx);
  const kept = [];
  let used = 0;
  for (const sec of byPriority) {
    const sep = kept.length ? 2 : 0;
    if (used + sep + sec.block.length <= maxChars) {
      kept.push(sec);
      used += sep + sec.block.length;
    } else if (sec.score >= 85 && maxChars - used - sep >= 160) {
      const lines = sec.block.split(/\r?\n/);
      let partial = lines[0] || '';
      for (let i = 1; i < lines.length; i++) {
        if (used + sep + partial.length + 1 + lines[i].length > maxChars) break;
        partial += `\n${lines[i]}`;
      }
      if (partial.trim()) {
        kept.push({ ...sec, block: partial.trim() });
        used += sep + partial.trim().length;
      }
    }
  }
  kept.sort((a, b) => a.idx - b.idx);
  return kept.map((s) => s.block).join('\n\n');
}

function selectRelevantRoutines(routines, time = null, maxChars = 1200) {
  const raw = String(routines || '').trim();
  if (!raw || raw.length <= maxChars) return raw;

  const slotTitle = String(time?.slot || '').trim();
  const slotId = String(time?.slotId || '').trim();
  const slotKeywords = {
    morning: /清晨|早晨|早上|唤醒|morning|0[6-9]:/i,
    focus: /上午|专注|工作|学习|写代码|focus|1[0-2]:/i,
    afternoon: /午后|下午|松弛|afternoon|1[3-7]:/i,
    evening: /傍晚|晚间|夜驾|下班|evening|1[8-9]:|2[0-1]:/i,
    night: /深夜|午夜|凌晨|微醺|睡前|night|2[2-3]:|0[0-5]:/i,
  };
  const activeRe = slotKeywords[slotId] || null;
  const sections = splitMarkdownSections(raw);
  if (sections.length > 1) {
    const scored = sections.map((sec, idx) => {
      let score = idx === 0 ? 60 : 30;
      if (slotTitle && sec.block.includes(slotTitle)) score += 60;
      if (activeRe && activeRe.test(sec.block)) score += 50;
      if (/通用|总则|原则|禁忌|红线|general/i.test(sec.heading)) score += 45;
      return { ...sec, idx, score };
    });
    const chosen = [];
    let used = 0;
    for (const sec of scored.slice().sort((a, b) => b.score - a.score || a.idx - b.idx)) {
      const sep = chosen.length ? 2 : 0;
      if (used + sep + sec.block.length <= maxChars) {
        chosen.push(sec);
        used += sep + sec.block.length;
      }
    }
    if (chosen.length) {
      chosen.sort((a, b) => a.idx - b.idx);
      return chosen.map((s) => s.block).join('\n\n');
    }
  }

  // Line-level selection preserving current-slot lines + general lines without mid-line slicing
  const lines = raw.split(/\r?\n/);
  const matched = [];
  const general = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if ((slotTitle && trimmed.includes(slotTitle)) || (activeRe && activeRe.test(trimmed))) {
      matched.push(line);
    } else if (/^#|通用|原则|禁忌|禁止/.test(trimmed)) {
      general.push(line);
    }
  }
  const combined = [...general, ...matched];
  if (combined.length) {
    let out = '';
    for (const line of combined) {
      const next = out ? `${out}\n${line}` : line;
      if (next.length > maxChars) break;
      out = next;
    }
    if (out) return out;
  }
  return raw.slice(0, maxChars);
}

function selectRelevantMoodRules(moodRules, { station = null, mood = null, message = '' } = {}, maxChars = 1200) {
  const raw = String(moodRules || '').trim();
  if (!raw || raw.length <= maxChars) return raw;

  const intentHints = [
    station?.name || '',
    ...(Array.isArray(station?.genres) ? station.genres : []),
    mood?.label || '',
    mood?.title || '',
    String(message || '').slice(0, 80),
  ]
    .join(' ')
    .toLowerCase();

  const sections = splitMarkdownSections(raw);
  if (sections.length > 1) {
    const scored = sections.map((sec, idx) => {
      let score = idx === 0 ? 55 : 25;
      if (/通用|总则|原则|禁忌|安全|general/i.test(sec.heading)) score += 50;
      if (intentHints && sec.heading) {
        const tokens = sec.heading.toLowerCase().split(/[\s/·•,，、()（）]+/).filter((t) => t.length >= 2);
        if (tokens.some((t) => intentHints.includes(t))) score += 70;
      }
      return { ...sec, idx, score };
    });
    const chosen = [];
    let used = 0;
    for (const sec of scored.slice().sort((a, b) => b.score - a.score || a.idx - b.idx)) {
      const sep = chosen.length ? 2 : 0;
      if (used + sep + sec.block.length <= maxChars) {
        chosen.push(sec);
        used += sep + sec.block.length;
      }
    }
    if (chosen.length) {
      chosen.sort((a, b) => a.idx - b.idx);
      return chosen.map((s) => s.block).join('\n\n');
    }
  }

  // Fallback line-boundary trim (never mid-line)
  const lines = raw.split(/\r?\n/);
  let out = '';
  for (const line of lines) {
    const next = out ? `${out}\n${line}` : line;
    if (next.length > maxChars) break;
    out = next;
  }
  return out || raw.slice(0, maxChars);
}

function stripDuplicateStationHeader(candidateText, hasStationInContext) {
  const raw = String(candidateText || '').trim();
  if (!raw || !hasStationInContext) return raw;
  return raw.replace(/^##\s*当前(?:调频)?频点[\s\S]*?(?=\r?\n##\s|$)/, '').trim();
}

function trimCandidateTextByLines(text, maxChars) {
  const raw = String(text || '').trim();
  if (!raw || raw.length <= maxChars) return raw;
  if (maxChars <= 0) return '';
  const sections = raw.split(/\r?\n\r?\n(?=##\s)/);
  if (sections.length === 1) {
    const lines = raw.split(/\r?\n/);
    let out = '';
    for (const line of lines) {
      const next = out ? `${out}\n${line}` : line;
      if (next.length > maxChars) break;
      out = next;
    }
    return out;
  }
  // Allocate budget across candidate sections (keep both L and N lanes balanced!)
  const perSection = Math.max(120, Math.floor((maxChars - (sections.length - 1) * 2) / sections.length));
  const trimmed = sections.map((sec) => {
    if (sec.length <= perSection) return sec;
    const lines = sec.split(/\r?\n/);
    let out = '';
    for (const line of lines) {
      const next = out ? `${out}\n${line}` : line;
      if (next.length > perSection) break;
      out = next;
    }
    return out;
  });
  return trimmed.filter(Boolean).join('\n\n').slice(0, maxChars);
}

function trimTailLinesBlock(text, maxChars) {
  const raw = String(text || '').trim();
  if (!raw || raw.length <= maxChars) return raw;
  if (maxChars <= 0) return '';
  const lines = raw.split(/\r?\n/);
  if (lines.length <= 1) return raw.slice(0, maxChars);
  const header = lines[0];
  const kept = [];
  let used = header.length;
  // Keep newest lines from the bottom
  for (let i = lines.length - 1; i >= 1; i--) {
    const line = lines[i];
    if (used + 1 + line.length > maxChars) break;
    kept.unshift(line);
    used += 1 + line.length;
  }
  return kept.length ? `${header}\n${kept.join('\n')}` : '';
}

/**
 * Budget-aware prompt assembler:
 * NEVER chops pinned task instructions or JSON schemas at the tail.
 * Trims low-priority context blocks first (recentMessages -> recentPlays -> candidateText -> moodRules/routines -> taste).
 */
function assembleBudgetedPrompt({ sections = [], maxChars = MAX_ARGV_PROMPT_CHARS } = {}) {
  const items = sections
    .filter((s) => s && String(s.text || '').trim())
    .map((s) => {
      const parsedTrimOrder = state.toFiniteOrNull(s.trimOrder);
      const parsedMinChars = state.toFiniteOrNull(s.minChars);
      return {
        key: s.key || 'block',
        text: String(s.text).trim(),
        pinned: Boolean(s.pinned),
        trimOrder: parsedTrimOrder !== null ? parsedTrimOrder : 50,
        minChars: parsedMinChars !== null ? parsedMinChars : 0,
        mode: s.mode || 'head', // 'head' | 'candidates' | 'tail_lines' | 'taste'
      };
    });

  const renderLen = () => items.reduce((sum, it, idx) => sum + it.text.length + (idx > 0 && it.text ? 2 : 0), 0);

  let total = renderLen();
  if (total > maxChars) {
    const trimmable = items
      .filter((it) => !it.pinned)
      .sort((a, b) => a.trimOrder - b.trimOrder);

    for (const it of trimmable) {
      if (total <= maxChars) break;
      const excess = total - maxChars;
      const targetLen = Math.max(it.minChars, it.text.length - excess);
      if (targetLen >= it.text.length) continue;

      const beforeLen = it.text.length;
      if (targetLen <= 0) {
        it.text = '';
      } else if (it.mode === 'candidates') {
        it.text = trimCandidateTextByLines(it.text, targetLen);
      } else if (it.mode === 'tail_lines') {
        it.text = trimTailLinesBlock(it.text, targetLen);
      } else if (it.mode === 'taste') {
        it.text = trimTasteBySections(it.text, targetLen);
      } else {
        const lines = it.text.split(/\r?\n/);
        let out = '';
        for (const line of lines) {
          const next = out ? `${out}\n${line}` : line;
          if (next.length > targetLen) break;
          out = next;
        }
        it.text = out;
      }
      total -= beforeLen - it.text.length;
    }
  }

  return items
    .map((it) => it.text)
    .filter(Boolean)
    .join('\n\n');
}

function normalizeSegueStyle(rawStyle, fallback = 'cross') {
  const s = String(rawStyle || '').trim().toLowerCase();
  if (s === 'tail' || s === 'cross' || s === 'intro') return s;
  return fallback;
}

function describeMoodCoord(x = 0, y = 0, moodQuads = null) {
  const parsedX = state.toFiniteOrNull(x);
  const parsedY = state.toFiniteOrNull(y);
  const cx = parsedX !== null ? Math.max(-1, Math.min(1, parsedX)) : 0;
  const cy = parsedY !== null ? Math.max(-1, Math.min(1, parsedY)) : 0;
  const dist = Math.hypot(cx, cy);
  const intensity = Math.min(100, Math.round(dist * 100));

  if (dist < 0.22) {
    return {
      x: cx,
      y: cy,
      dist,
      intensity,
      quadrant: 'center',
      label: '平衡',
      title: '此刻平衡',
      hint: '顺应当前时段与窗外天气自然选曲',
      playlists: [],
      artists: [],
      promptBlock: '',
    };
  }

  const quads = normalizeMoodQuads(moodQuads);
  let cornerKey = 'bl';
  if (cx <= 0 && cy >= 0) {
    cornerKey = 'tl';
  } else if (cx > 0 && cy >= 0) {
    cornerKey = 'tr';
  } else if (cx > 0 && cy < 0) {
    cornerKey = 'br';
  }

  const corner = quads[cornerKey] || DEFAULT_MOOD_QUADS[cornerKey];
  const promptBlock = `## 当前情绪坐标盘锚点 (XY Mood Pad)
坐标：X=${cx.toFixed(2)}（左=${quads.bl.label}/${quads.tl.label} / 右=${quads.tr.label}/${quads.br.label}），Y=${cy.toFixed(2)}（下=${quads.bl.label}/${quads.br.label} / 上=${quads.tl.label}/${quads.tr.label}）
象限：${corner.title}（强度 ${intensity}%）
选曲方向：${corner.directionText}`;

  return {
    x: cx,
    y: cy,
    dist,
    intensity,
    quadrant: corner.quadrant,
    label: corner.label,
    title: corner.title,
    hint: corner.hint,
    playlists: [...corner.playlists],
    artists: [...corner.artists],
    promptBlock,
  };
}

// Legacy fixed-stride samplers deleted (replaced by server/candidates.js).

function buildWeatherBlock(weather, settings = {}, { suppressWeather = false } = {}) {
  if (suppressWeather) {
    return '## 窗外天气冷却提示\n本时段已播报过天气，本轮禁止再提天气（请勿提及降雨、阴晴、温度、风或窗外天气，把焦点留给音乐质感与当下陪伴）。';
  }
  if (!weather) {
    return settings.city
      ? `## 窗外地点\n听众所在城市：${settings.city}（暂未获取到实时天气数据，不要编造天气）`
      : '';
  }
  const lines = [];
  if (weather.radioBrief) {
    lines.push(weather.radioBrief);
  } else {
    const city = weather.city || settings.city || '本地';
    const sky = weather.skyconLabel || weather.skycon || '';
    const temp = weather.temperature !== undefined && weather.temperature !== null ? `${weather.temperature}°C` : '';
    lines.push(`当前位置：${city}；天气：${sky} ${temp}`.trim());
  }
  if (weather.hourlyRainHint && !(weather.radioBrief || '').includes(weather.hourlyRainHint)) {
    lines.push(`降水/转晴节奏：${weather.hourlyRainHint}`);
  }
  if (weather.sunset && !(weather.radioBrief || '').includes(weather.sunset)) {
    lines.push(`今日日出/日落：${weather.sunrise || '--'} / ${weather.sunset}`);
  }
  return `## 窗外实时天气（请化作自然电台氛围，绝不要像气象播报员那样照念数字）\n${lines.join('\n')}`;
}

function buildShortTermHandoverBlock({ shortTermContext = null, draftContext = null } = {}) {
  const lines = [];

  const topicSet = new Set();
  const topics = [];
  for (const list of [shortTermContext?.recentTopics, draftContext?.recentTopics]) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      const clean = String(raw || '').trim();
      if (clean && !topicSet.has(clean)) {
        topicSet.add(clean);
        topics.push(clean);
      }
    }
  }
  if (topics.length) {
    lines.push(`近期已聊过主题（严禁重复相同角度）：${topics.slice(-6).join('；')}`);
  }

  const drafts = Array.isArray(draftContext?.earlierDrafts) ? draftContext.earlierDrafts : [];
  if (drafts.length) {
    const draftStr = drafts
      .slice(-3)
      .map((d, idx) => {
        const title = d.segmentTitle ? `「${d.segmentTitle}」` : `第${idx + 1}段`;
        const snip = d.snippet ? `：${d.snippet}` : '';
        return `${title}${snip}`;
      })
      .join(' | ');
    lines.push(`本批次前序预备串场草稿（请换全新切入点，避免口癖与主题雷同）：${draftStr}`);
  }

  const activeScene = String(shortTermContext?.activeUserScene?.text || '').trim();
  if (activeScene) {
    lines.push(
      `听众当下实时场景（近期亲口提及，务必贴合、绝不自相矛盾或擅自假设他在开车/独处）：${activeScene}`
    );
  }

  const skips = Array.isArray(shortTermContext?.recentSkips) ? shortTermContext.recentSkips : [];
  if (skips.length) {
    const skipStr = skips
      .slice(-5)
      .map((s) => {
        const elapsed = state.toFiniteOrNull(s.elapsedSec);
        return `《${s.name || '未知曲目'}》${s.artist ? `-${s.artist}` : ''}${elapsed !== null ? `(${elapsed}s跳过)` : ''}`;
      })
      .join('、');
    lines.push(`近期听众提前跳过记录（自然避开类似刺激或重复方向，不要刻意点破）：${skipStr}`);
  }

  if (!lines.length) return '';
  return `## 跨主播短期交接备忘\n${lines.join('\n')}`;
}

function buildStationPromptBlock(station, { time = null, weather = null, suppressWeather = false } = {}) {
  if (!station || typeof station !== 'object') return '';
  const stationsMod = getStationsSafe();
  if (stationsMod && typeof stationsMod.describeStationForPrompt === 'function') {
    const desc = stationsMod.describeStationForPrompt(station, {
      timeContext: time,
      weather: suppressWeather ? null : weather,
    });
    if (desc) return `## 当前调频频点\n${desc}`;
  }
  const label = [station.freq, station.name].filter(Boolean).join(' ');
  return label ? `## 当前调频频点\n${label}${station.sourceDesc ? `：${station.sourceDesc}` : ''}` : '';
}

function buildTimeContextForSlot(slotDef, date = new Date()) {
  const base = date instanceof Date ? new Date(date.getTime()) : new Date(date || Date.now());
  const representativeHours = {
    morning: 7,
    focus: 10,
    afternoon: 15,
    evening: 19,
    night: 23,
  };
  const repHour = state.toFiniteOrNull(representativeHours[slotDef?.id]);
  const startHour = state.toFiniteOrNull(slotDef?.startHour);
  const h = repHour !== null ? repHour : startHour !== null ? startHour : base.getHours();
  base.setHours(h, 30, 0, 0);
  const ctx = getTimeContext(base);
  if (slotDef) {
    ctx.slot = slotDef.title || ctx.slot;
    ctx.slotEn = slotDef.titleEn || ctx.slotEn;
    ctx.slotId = slotDef.id || ctx.slotId;
  }
  return ctx;
}

function stripShortHorizonWeather(weather) {
  if (!weather || typeof weather !== 'object') return weather;
  const cleaned = { ...weather };
  delete cleaned.hourlyRainHint;
  if (cleaned.radioBrief) {
    cleaned.radioBrief = String(cleaned.radioBrief)
      .replace(/[，,；;。]?\s*(?:约|大概|预计)?\s*\d+\s*(?:分钟|小时)(?:内|后)[^，,；;。]*/g, '')
      .replace(/[，,；;。]?\s*(?:即将|马上|快要)(?:下雨|转雨|停雨|放晴)[^，,；;。]*/g, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }
  return cleaned;
}

function buildSharedContext({
  host,
  weather = null,
  settings = {},
  taste = '',
  routines = '',
  moodRules = '',
  recentPlays = [],
  recentMessages = [],
  stripAnchors = false,
  dayTone = '',
  station = null,
  memoryText = undefined,
  shortTermContext = null,
  suppressWeather = undefined,
  draftContext = null,
  includePersonaDoc = true,
  timeOverride = null,
  intentMessage = '',
  mood = null,
}) {
  const activeHost = resolveActiveHost({ host, settings });
  const isEn = activeHost.language === 'en';
  const personaDoc = includePersonaDoc ? loadPersonaDoc() : '';
  const time = timeOverride && typeof timeOverride === 'object' ? timeOverride : getTimeContext();
  const radioName = settings.radioName || 'ChrisFM';
  const userCallName = (settings.userCallName || '').trim();

  const engine = getRadioEngineSafe();
  const resolvedShortTerm =
    shortTermContext !== null && shortTermContext !== undefined
      ? shortTermContext
      : engine && typeof engine.getShortTermContext === 'function'
        ? engine.getShortTermContext(weather, settings)
        : null;

  const weatherSuppressed =
    suppressWeather !== undefined
      ? Boolean(suppressWeather)
      : Boolean(draftContext?.suppressWeather || resolvedShortTerm?.suppressWeather);

  const quietActive =
    settings?.talkFrequency === 'silent' ||
    Boolean(resolvedShortTerm?.quietActive) ||
    Boolean(engine && typeof engine.isQuietActive === 'function' && engine.isQuietActive(settings));

  const plays = (recentPlays || []).slice(-20);
  const playsText = plays.length
    ? plays.map((p) => `- ${p.name}${p.artist ? ` - ${p.artist}` : ''}`).join('\n')
    : '（暂无最近播放记录）';

  const messages = (recentMessages || []).slice(-8);
  const dialogText = messages.length
    ? messages
        .map((m) => {
          const speaker =
            m.role === 'user'
              ? userCallName || '听众'
              : `${m.hostName || radioName}${m.segmentType ? `[${m.segmentType}]` : ''}`;
          const content = (m.say || m.text || '').trim();
          return `${speaker}: ${content || '(silence)'}`;
        })
        .join('\n')
    : '（本场刚刚开播，暂无近期对话）';

  const hostSection = [
    `## 本场当班主播`,
    `电台名：${radioName}`,
    `当班主播：${activeHost.name}（${activeHost.label} · 语言：${isEn ? 'English' : '中文'}）`,
    userCallName ? `听众称呼：${userCallName}（偶尔在合适时刻自然提及即可，不必频繁叫名字）` : '',
    includePersonaDoc ? activeHost.personaPrompt : '',
  ]
    .filter(Boolean)
    .join('\n');

  const weatherSection = buildWeatherBlock(weather, settings, { suppressWeather: weatherSuppressed });
  const rawTaste = stripAnchors ? stripAnchorSection(taste) : String(taste || '').trim();
  const effectiveTaste = trimTasteBySections(rawTaste, 3600);
  const effectiveRoutines = selectRelevantRoutines(routines, time, 1200);
  const effectiveMoodRules = selectRelevantMoodRules(moodRules, { station, mood, message: intentMessage }, 1200);

  // Read today's dayTone from plan.json if caller did not pass explicitly
  let resolvedDayTone = String(dayTone || '').trim();
  if (!resolvedDayTone) {
    try {
      const savedPlan = state.getPlan();
      if (savedPlan && savedPlan.date === time.dateStr && savedPlan.dayTone) {
        resolvedDayTone = String(savedPlan.dayTone).trim();
      }
    } catch {
      // ignore
    }
  }

  let memorySection = '';
  if (memoryText !== undefined) {
    memorySection = String(memoryText || '').slice(0, memory.DEFAULT_PROMPT_MAX_CHARS).trim();
  } else {
    try {
      memorySection = memory.formatMemoryForPrompt(state, memory.DEFAULT_PROMPT_MAX_CHARS, {
        slotId: time.slotId,
        slotTitle: time.slot,
        stationName: station?.name || '',
        message: intentMessage,
      });
    } catch {
      memorySection = '';
    }
  }

  const stationSection = station
    ? buildStationPromptBlock(station, { time, weather, suppressWeather: weatherSuppressed })
    : '';
  const handoverSection = buildShortTermHandoverBlock({
    shortTermContext: resolvedShortTerm,
    draftContext,
  });

  const contextSections = [
    personaDoc ? { key: 'personaDoc', text: personaDoc, pinned: false, trimOrder: 80, minChars: 1200 } : null,
    { key: 'host', text: hostSection, pinned: true },
    {
      key: 'time',
      text: `## 当前现场时间\n${time.dateStr} ${time.dayOfWeek} (${time.dayOfWeekEn}) ${time.timeStr} · 时段：${time.slot} (${time.slotEn})`,
      pinned: true,
    },
    stationSection ? { key: 'station', text: stationSection, pinned: true } : null,
    resolvedDayTone
      ? {
          key: 'dayTone',
          text: `## 今日基调\n听众为今天设定的整体收听基调：${resolvedDayTone}（全天选曲与说话质感请自然贴合这个方向）`,
          pinned: false,
          trimOrder: 75,
          minChars: 80,
        }
      : null,
    weatherSection ? { key: 'weather', text: weatherSection, pinned: false, trimOrder: 70, minChars: 100 } : null,
    memorySection ? { key: 'memory', text: memorySection, pinned: false, trimOrder: 65, minChars: 120 } : null,
    handoverSection ? { key: 'handover', text: handoverSection, pinned: false, trimOrder: 60, minChars: 120 } : null,
    {
      key: 'taste',
      text: effectiveTaste
        ? `## 听众音乐品味档案 (taste.md)\n${effectiveTaste}`
        : '## 听众音乐品味档案\n暂无个人歌单档案，请按高品味独立音乐、爵士、复古华语与氛围器乐来策展。',
      pinned: false,
      trimOrder: 45,
      minChars: 500,
      mode: 'taste',
    },
    effectiveRoutines
      ? { key: 'routines', text: `## 听众作息节律 (routines.md)\n${effectiveRoutines}`, pinned: false, trimOrder: 35, minChars: 150 }
      : null,
    effectiveMoodRules
      ? { key: 'moodRules', text: `## 情绪规则 (mood-rules.md)\n${effectiveMoodRules}`, pinned: false, trimOrder: 30, minChars: 150 }
      : null,
    {
      key: 'recentPlays',
      text: `## 最近播放记录（最近 ${plays.length} 首，选曲请避免重复）\n${playsText}`,
      pinned: false,
      trimOrder: 15,
      minChars: 80,
      mode: 'tail_lines',
    },
    includePersonaDoc
      ? {
          key: 'recentMessages',
          text: `## 最近 on-air / call-in 对话（最近 ${messages.length} 条，注意控制说话密度）\n${dialogText}`,
          pinned: false,
          trimOrder: 10,
          minChars: 80,
          mode: 'tail_lines',
        }
      : null,
  ].filter(Boolean);

  return {
    contextText: contextSections.map((s) => s.text).join('\n\n'),
    contextSections,
    hasStation: Boolean(stationSection),
    time,
    activeHost,
    personaId: activeHost.id,
    isEn,
    weatherSuppressed,
    quietActive,
  };
}

function normalizeSegmentType(rawType, fallback = 'bridge') {
  const valid = new Set(['cold_open', 'bridge', 'quick_touch', 'station_id', 'silence']);
  const t = String(rawType || '').trim().toLowerCase();
  return valid.has(t) ? t : fallback;
}

const BRIDGE_ANGLES_ZH = [
  '器乐与制作细节（聚焦吉他音色、鼓点切分、混响空间、人声气声或配器层次，不要套用「慢慢退/滑进接住」句式）',
  '年代与地域背景（点出唱片年代感、城市气质或声音流派坐标，直接自然切入，不要用「尾音慢慢散开」套话）',
  '乐队与创作语境（聊聊曲目在专辑里的位置、编曲巧思或演出现场张力，克制简短）',
  '情绪与节奏转场（点明两首歌在速度、明暗或张力上的轻巧落差，换新鲜动词表达）',
  '空间与听感意象（一句具体的灯光、桌面或空气画面，不提天气冷却禁忌，杜绝「慢慢退/滑进」模板）',
];

const BRIDGE_ANGLES_EN = [
  'Instrument & production texture (guitar tone, drum pocket, reverb space, vocal phrasing — avoid "fade out gently / slip right into" clichés)',
  'Era & city backdrop (a concrete year feel, scene, or sonic lineage, concise and natural)',
  'Band / songwriting craft (arrangement quirk, album sequencing, or live energy)',
  'Tempo & mood contrast (a clean pivot in dynamics or pulse using fresh verbs)',
  'Room & sensory image (one understated visual detail without cliché segue phrasing)',
];

function pickBridgeAngle({ prevTrack = null, nextTrack = null, recentMessages = [], isEn = false } = {}) {
  const pool = isEn ? BRIDGE_ANGLES_EN : BRIDGE_ANGLES_ZH;
  const seedStr = `${prevTrack?.id || prevTrack?.name || ''}:${nextTrack?.id || nextTrack?.name || ''}:${(recentMessages || []).length}`;
  let hash = 0;
  for (let i = 0; i < seedStr.length; i++) {
    hash = (hash * 31 + seedStr.charCodeAt(i)) >>> 0;
  }
  const idx = hash % pool.length;
  return {
    index: idx,
    hint: isEn
      ? `- [Fresh Angle #${idx + 1}]: ${pool[idx]}`
      : `- 【本轮切入视角 #${idx + 1}】：${pool[idx]}`,
  };
}

function analyzeRecentPacing(recentMessages = [], pacing = null, settings = {}) {
  const recentDj = (recentMessages || []).filter((m) => m.role === 'dj').slice(-4);
  let inferredSpoken = 0;
  for (let i = recentDj.length - 1; i >= 0; i--) {
    const m = recentDj[i];
    if (m.segmentType === 'silence' || !(m.say || m.text || '').trim()) break;
    inferredSpoken++;
  }

  const rawSilent = state.toFiniteOrNull(pacing?.consecutiveSilentTracks);
  const consecutiveSilentTracks = rawSilent !== null ? Math.max(0, rawSilent) : 0;
  const rawSpoken = state.toFiniteOrNull(pacing?.consecutiveSpokenTracks);
  const consecutiveSpokenTracks = rawSpoken !== null ? Math.max(0, rawSpoken) : inferredSpoken;
  const rawLastLen = state.toFiniteOrNull(pacing?.lastSpokenLen);
  const lastSpokenLen =
    rawLastLen !== null
      ? Math.max(0, rawLastLen)
      : String(recentDj[recentDj.length - 1]?.say || recentDj[recentDj.length - 1]?.text || '').length;

  const engine = getRadioEngineSafe();
  const effectiveFreq =
    engine && typeof engine.getEffectiveTalkFrequency === 'function'
      ? engine.getEffectiveTalkFrequency(settings)
      : String(settings?.talkFrequency || 'normal').trim().toLowerCase() || 'normal';
  const quietMode =
    Boolean(pacing?.quietActive) ||
    effectiveFreq === 'silent' ||
    Boolean(engine && typeof engine.isQuietActive === 'function' && engine.isQuietActive(settings));

  if (quietMode) {
    return {
      mustSpeak: false,
      forceSilence: true,
      quietMode: true,
      effectiveTalkFrequency: 'silent',
      consecutiveSilentTracks,
      consecutiveSpokenTracks,
      hint: '【安静陪伴模式】听众当前处于静音/安静模式，本轮严禁开口，必须返回 "silence"（parts 返回 []，say 返回 ""）。',
    };
  }

  const lessTalk = effectiveFreq === 'less';
  const mustSpeak = lessTalk
    ? Boolean(pacing?.forceSpeak || consecutiveSilentTracks >= 3)
    : Boolean(pacing?.forceSpeak || consecutiveSilentTracks >= 1);

  // Deterministic code-enforced silence so talk ratio stays disciplined & saves LLM calls
  const forceSilence = !mustSpeak
    ? lessTalk
      ? consecutiveSpokenTracks >= 1 || consecutiveSilentTracks < 2
      : consecutiveSpokenTracks >= 3 || (consecutiveSpokenTracks >= 2 && lastSpokenLen >= 90)
    : false;

  let hint;
  if (mustSpeak) {
    hint =
      '【节奏强制要求】上一处切歌已经静默留白，这一次必须开口串场！严禁返回 "silence"，请用 1~2 句自然贴耳的 "bridge" 或 1 句轻巧的 "quick_touch" 回扣上一首细节并带出下一首。';
  } else if (forceSilence) {
    hint =
      '【代码层留白节拍】前序播报已足够充分，本处刻意纯留白让两首歌无缝呼吸（直接返回 "silence"，parts 为 []，say 为 ""）。';
  } else if (lessTalk) {
    hint =
      '【少说话模式】听众当前偏好克制陪伴：仅用 1 句极简 "quick_touch" 点睛，或直接选择 "silence" 让两首歌静静衔接。';
  } else if (consecutiveSpokenTracks >= 2) {
    hint =
      '【节奏提示】刚刚已经连续开口了两处，这次优先选择 "silence"（parts 返回 []、say 返回 ""，让两首歌静静衔接一次），若确实有不可错过的音乐细节也只用 1 句极轻的 "quick_touch"。';
  } else if (consecutiveSpokenTracks === 1) {
    hint =
      '【节奏提示】上一处刚有过开场或串场。这一次用 1 句利落的 "quick_touch" 或精炼 "bridge" 换新视角切入，也可以直接选 "silence" 留白。';
  } else {
    hint =
      '【节奏提示】已经安静播放了一段，这次非常适合用 1~2 句贴耳自然的 "bridge" 或 "station_id" 轻声报时。';
  }

  return {
    mustSpeak,
    forceSilence,
    quietMode: false,
    effectiveTalkFrequency: effectiveFreq,
    consecutiveSilentTracks,
    consecutiveSpokenTracks,
    hint,
  };
}

function buildFallbackSpokenBridge({ prevTrack, nextTrack, isEn }) {
  const prevName = prevTrack?.name ? String(prevTrack.name).trim() : '';
  const nextName = nextTrack?.name ? String(nextTrack.name).trim() : '';
  const nextArtist = nextTrack?.artist ? String(nextTrack.artist).trim() : '';

  if (isEn) {
    if (prevName && nextName) {
      return `That was ${prevName} — up next on the dial, ${nextName}${nextArtist ? ` from ${nextArtist}` : ''}.`;
    }
    if (nextName) {
      return `Keeping the frequency warm, here comes ${nextName}${nextArtist ? ` by ${nextArtist}` : ''}.`;
    }
    return `Keeping the air steady on ChrisFM, rolling right into the next record.`;
  }

  if (prevName && nextName) {
    return `刚播完这首《${prevName}》，接下来换上${nextArtist ? `${nextArtist} 的` : ''}《${nextName}》，听听这一段的编曲质感。`;
  }
  if (nextName) {
    return `接着听${nextArtist ? `${nextArtist} 的` : ''}《${nextName}》，把节奏留给这首歌。`;
  }
  return '频率一直在线，我们把时间交给下一首歌。';
}

async function distillTaste({ user, playlists, songs }) {
  const playlistSummary = (playlists || [])
    .slice(0, 15)
    .map((p) => `- ${p.name}（${p.trackCount}首）`)
    .join('\n');

  const artistFreq = new Map();
  for (const s of songs || []) {
    const a = (s.artist || '').split(' / ')[0];
    if (a) artistFreq.set(a, (artistFreq.get(a) || 0) + 1);
  }
  const topArtists = Array.from(artistFreq.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 25)
    .map(([name, count]) => `${name}(${count})`)
    .join('、');

  const songSample = (songs || [])
    .slice(0, 120)
    .map((s) => `${s.name} - ${s.artist}`)
    .join('\n');

  const prompt = `你是一位资深音乐策展人。请根据这位听众的网易云音乐歌单数据，为他蒸馏出一份精炼、有温度的个人音乐品味档案（Markdown 格式，约 400~600 字）。

听众昵称：${user?.nickname || '听众'}
签名：${user?.signature || '无'}
歌单列表：
${playlistSummary}

高频歌手：${topArtists}

曲库抽样（共 ${(songs || []).length} 首中的前 120 首）：
${songSample}

请严格按以下结构输出 Markdown（直接输出正文，不要寒暄）：
# 音乐品味档案
## 核心标签
（列出 6~10 个精准风格/年代/情绪标签，用逗号分隔）
## 听歌画像
（3~4 句精准洞察他的审美底色、偏好的器乐/人声质感、反感什么样的口水歌）
## 分时段推荐策略
- 清晨唤醒：...
- 深度工作：...
- 午后松弛：...
- 深夜独处：...
## 代表曲目锚点
（挑出 5~8 首最能代表他品味坐标的歌名 - 歌手，并各用一句话说明定位）`;

  return await invokeModel(callAgy, prompt, { tier: 'strong', effort: 'medium', priority: 'background', jsonMode: false });
}

const CANDIDATE_SELECTION_RULE =
  '选曲纪律：品味档案只用来把握风格质感；优先从本轮洗牌候选里挑平时少露面的曲目（标有「未播」的优先考虑）；返回的每首 tracks 必须带上对应的候选编号 "ref"（如 "L07" 或 "N03"）。';

function buildFallbackCandidateText({
  songs,
  station = null,
  activeStationId = 'now',
  recentPlays,
  discoveryMode = 'balanced',
  discoveryPool = [],
  limits = {},
}) {
  if (!Array.isArray(songs) || !songs.length) return '';
  const ctx = rotation.buildRotationContext({
    plays: recentPlays || [],
    stats: state.getPlayStats(),
    librarySize: songs.length,
  });
  return candidates.buildCandidateSet({
    songs,
    activeStationId: station?.id || activeStationId || 'now',
    station,
    rotationCtx: ctx,
    discoveryPool,
    discoveryMode,
    blocklist: memory.getBlocklist(state),
    limits,
  }).text;
}

async function openStation({
  host,
  weather = null,
  station = null,
  taste,
  routines,
  moodRules,
  moodQuads = null,
  songs,
  settings = {},
  recentPlays = [],
  recentMessages = [],
  candidateText = '',
  discoveryPool = [],
  shortTermContext = null,
  suppressWeather = undefined,
  memoryText = undefined,
  musicologyCard = null,
  bridgeConnectionHint = '',
  episodicContext = '',
  notebookContext = '',
  callModel = callAgy,
}) {
  const { contextSections, hasStation, time, activeHost, isEn } = buildSharedContext({
    host,
    weather,
    station,
    settings,
    taste,
    routines,
    moodRules,
    recentPlays,
    recentMessages,
    stripAnchors: true,
    shortTermContext,
    suppressWeather,
    memoryText,
  });

  const effectiveMoodQuads = moodQuads || state.getMoodQuads();
  const mood = station ? { promptBlock: '' } : describeMoodCoord(settings?.moodCoord?.x, settings?.moodCoord?.y, effectiveMoodQuads);
  const rawCandidateSample =
    candidateText ||
    buildFallbackCandidateText({
      songs,
      station,
      activeStationId: settings.activeStationId || 'now',
      recentPlays,
      discoveryMode: settings.discoveryMode || 'balanced',
      discoveryPool,
    });
  const songSample = stripDuplicateStationHeader(rawCandidateSample, hasStation);
  const lengthRule = isEn
    ? `Write a soulful cold_open narration as 2-4 natural breath-paced English sentences in "parts" (60-110 words total) following the five-part arc (Anchor -> Heart -> Turn -> Image -> Invitation) organically, weaving in live weather/rain/sunset only if it elevates the moment. Casually sign in as ${activeHost.name}. segmentTitle must be 2-5 evocative English words.`
    : `请用五段式故事弧线（锚点具体年代/器乐/专辑细节 → 质感与故事 → 落回此刻时段、窗外天气与心境 → 一句有画面感的感官意象 → 轻递入歌），拆分为 2~4 个自然呼吸短句输出在 "parts" 数组中（总字数 90~170 字），并在合适处自然自报一声「${activeHost.name}」。严禁 Markdown、列表或播报式气象数字。segmentTitle 必须是 2~5 个有画面感的中文词组。`;

  const taskTail = `## 本次任务：正式开播 Cold Open
听众刚刚打开电台收听今天这一刻的「${settings.radioName || 'ChrisFM'}」。
请结合当前时间（${time.dayOfWeek} ${time.timeStr} · ${time.slot}）、窗外天气氛围、听众的品味档案、作息节律与情绪规则，策展一组 **3~4 首**情绪顺畅的开场歌单，并为第 1 首歌写出极具电台灵魂的 Cold Open 开播词。
${CANDIDATE_SELECTION_RULE}
${lengthRule}

只输出严格合法的 JSON，不要输出任何额外文字或代码围栏：
{
  "segmentTitle": "2-5词的电台时刻标题",
  "segmentType": "cold_open",
  "parts": ["第1句开播词", "第2句故事或氛围", "第3句轻递入歌"],
  "say": "由 parts 组成的完整适合直接语音朗读的开播串场词（无Markdown无Emoji）",
  "reply": "显示在电台聊天卡片中的文字（可与say一致）",
  "tracks": [
    { "ref": "L07", "name": "歌名", "artist": "歌手", "reason": "一句话选曲理由" }
  ]
}`;

  const extraAgentSections = buildExtraAgentContextSections({
    musicologyCard,
    bridgeConnectionHint,
    episodicContext,
    notebookContext,
    isEn,
  });

  const prompt = assembleBudgetedPrompt({
    sections: [
      ...contextSections,
      ...extraAgentSections,
      mood.promptBlock ? { key: 'mood', text: mood.promptBlock, pinned: false, trimOrder: 68, minChars: 120 } : null,
      {
        key: 'candidates',
        text: songSample || '（尚未同步曲库，请推荐网易云音乐上真实存在、高口碑且贴合此刻氛围的曲目）',
        pinned: false,
        trimOrder: 20,
        minChars: 800,
        mode: 'candidates',
      },
      { key: 'task', text: taskTail, pinned: true },
    ],
  });

  const raw = await invokeModel(callModel, prompt, { tier: 'strong', effort: 'low', priority: 'interactive' });
  const parsed = extractJson(raw);
  const segmentType = normalizeSegmentType(parsed.segmentType, 'cold_open');
  const rawSay = cleanSpokenText(parsed.say || parsed.reply || '');
  const parts = normalizeParts(parsed.parts, rawSay, segmentType, isEn);
  const say = resolveFullSay(rawSay, parts, isEn);
  const segmentTitle =
    String(parsed.segmentTitle || parsed.title || '').trim() ||
    defaultSegmentTitle(time, isEn, 'cold_open');

  return {
    segmentTitle,
    segmentType,
    parts,
    say,
    reply: String(parsed.reply || say).trim(),
    tracks: Array.isArray(parsed.tracks) ? parsed.tracks.slice(0, 4) : [],
    hostId: activeHost.id,
    hostName: activeHost.name,
  };
}

async function generatePlanSlot({
  slotDef,
  host,
  weather = null,
  taste = '',
  routines = '',
  moodRules = '',
  settings = {},
  dayTone = '',
  date = new Date(),
  candidateText = '',
  specialCandidates = [],
  callModel = callAgy,
}) {
  const slotTime = buildTimeContextForSlot(slotDef, date);
  const slotWeather = stripShortHorizonWeather(weather);
  const { contextSections, hasStation, time, activeHost, isEn } = buildSharedContext({
    host,
    weather: slotWeather,
    settings,
    taste,
    routines,
    moodRules,
    recentPlays: [],
    recentMessages: [],
    stripAnchors: true,
    dayTone,
    timeOverride: slotTime,
  });

  const isEvening = slotDef?.id === 'evening';
  const specialSection =
    isEvening && Array.isArray(specialCandidates) && specialCandidates.length
      ? isEn
        ? `## Tonight's Special Feature Candidate Artists (pick at most 1 artist or iconic album strictly from this list)\n${specialCandidates.slice(0, 24).join(', ')}`
        : `## 今晚特别企划候选艺人（仅可从中挑选 1 位或选出其代表专辑，严禁编造名单外艺人）\n${specialCandidates.slice(0, 24).join('、')}`
      : '';

  const taskTail = isEn
    ? `## Task: Curate Today's "${slotDef.titleEn || slotDef.title} (${slotDef.start} - ${slotDef.end})" Radio Slot
- Give this slot a vivid 2-5 word English show title ("title") and a real atmospheric description ("vibe", 10-24 English words, never placeholder text).
- Pick **4-5 cohesive tracks** from the candidates above with distinct artists; attach one genuine sentence per track ("reason") — never placeholder text.
- Write all text ("title", "vibe", "openingSay", track reasons${isEvening ? ', and "special.pitch"' : ''}) in natural, warm English matching host ${activeHost.name}.
- ${CANDIDATE_SELECTION_RULE}
- openingSay must be 28-60 warm English words suitable for TTS when the listener tunes into this ${slotDef.titleEn || slotDef.title} slot (never reference real-time short-horizon forecasts like "rain in 2 hours").${
        isEvening
          ? '\n- For this evening prime slot, also return "special": { "kind": "artist"|"album", "name": "Artist or Album", "artist": "Artist Name", "pitch": "One evocative 12-26 word English pitch" } or null if unsure.'
          : ''
      }

Output strictly valid JSON only:
{
  "title": "Evocative Slot Show Title",
  "vibe": "Real atmospheric description",
  "openingSay": "Warm English host opening spoken cue",
  "tracks": [
    { "ref": "L03", "name": "Track Name", "artist": "Artist Name", "reason": "Concrete one-line curation note" }
  ]${isEvening ? ',\n  "special": { "kind": "artist", "name": "Artist Name", "artist": "Artist Name", "pitch": "Tonight\'s special pitch" }' : ''}
}`
    : `## 本次任务：策展今日「${slotDef.title}（${slotDef.start} - ${slotDef.end}）」单档节目
- 请给本档起一个有画面感的专属栏目名（title，4~10 字），写一句贴合本档时段氛围与今日基调的真实氛围描述（vibe，15~32 字，严禁照抄「一句氛围描述」等模板占位字）。
- 从上方候选名单中挑选 **4~5 首**情绪连贯、不重复歌手的曲目，每首附一句真实的选曲理由（严禁写「简短理由」「一句话选曲理由」）。
- ${CANDIDATE_SELECTION_RULE}
- openingSay 为收听「${slotDef.title}（${slotDef.start}-${slotDef.end}）」本档时的开场口播，45~90 字自然中文口语，带停顿感，无 Markdown、无客服腔，严禁引用“几小时后下雨”等生成时刻的短时天气预报。${
        isEvening
          ? '\n- 作为晚间黄金档，额外返回 "special"：{ "kind": "artist"|"album", "name": "艺人名或专辑名", "artist": "歌手名", "pitch": "一句吸引人的企划导语（20~40字）" }；如果没有把握可返回 null。'
          : ''
      }

只输出严格合法的 JSON，不要输出额外解释：
{
  "title": "本档专属栏目名",
  "vibe": "真实的氛围描述",
  "openingSay": "收听本档时的主播开场白",
  "tracks": [
    { "ref": "L03", "name": "歌名", "artist": "歌手", "reason": "真实具体的选曲理由" }
  ]${isEvening ? ',\n  "special": { "kind": "artist", "name": "艺人名", "artist": "艺人名", "pitch": "今晚企划导语" }' : ''}
}`;

  const prompt = assembleBudgetedPrompt({
    sections: [
      ...contextSections,
      specialSection ? { key: 'special', text: specialSection, pinned: false, trimOrder: 55, minChars: 120 } : null,
      {
        key: 'candidates',
        text: stripDuplicateStationHeader(candidateText, hasStation) || '（请结合听众品味推荐 4~5 首高口碑曲目）',
        pinned: false,
        trimOrder: 20,
        minChars: 800,
        mode: 'candidates',
      },
      { key: 'task', text: taskTail, pinned: true },
    ],
  });

  const raw = await invokeModel(callModel, prompt, { tier: 'fast', effort: 'low', priority: 'background' });
  const parsed = extractJson(raw);
  return {
    title: cleanSpokenText(parsed.title || '') || (isEn ? slotDef.titleEn || slotDef.title : slotDef.title),
    vibe: cleanSpokenText(parsed.vibe || ''),
    openingSay: cleanSpokenText(parsed.openingSay || parsed.greeting || ''),
    tracks: Array.isArray(parsed.tracks) ? parsed.tracks.slice(0, 5) : [],
    special: isEvening && parsed.special && typeof parsed.special === 'object' ? parsed.special : null,
    hostId: activeHost.id,
    hostName: activeHost.name,
    dateStr: time.dateStr,
  };
}

async function generateDailyPlan({
  host,
  weather = null,
  taste,
  routines,
  moodRules,
  songs,
  settings = {},
  recentPlays = [],
  dayTone = '',
  callModel = callAgy,
}) {
  const { time, activeHost } = buildSharedContext({
    host,
    weather,
    settings,
    taste,
    routines,
    moodRules,
    recentPlays,
    recentMessages: [],
    stripAnchors: true,
    dayTone,
  });
  const slots = [];
  let prevHostId = activeHost.id;
  for (const def of schedule.SLOT_DEFS) {
    const slotHost = hosts.pickHost({
      djLanguage: settings.djLanguage || 'zh',
      pinnedHost: settings.pinnedHost || '',
      lastHostId: prevHostId,
      slot: def.id,
    });
    prevHostId = slotHost.id;
    const candidateText = buildFallbackCandidateText({
      songs,
      recentPlays,
      discoveryMode: settings.discoveryMode || 'balanced',
    });
    const out = await generatePlanSlot({
      slotDef: def,
      host: slotHost,
      weather,
      taste,
      routines,
      moodRules,
      settings,
      dayTone,
      candidateText,
      callModel,
    });
    slots.push({
      id: def.id,
      start: def.start,
      end: def.end,
      baseTitle: def.title,
      title: out.title,
      vibe: out.vibe || def.defaultVibe,
      hostId: slotHost.id,
      hostName: slotHost.name,
      openingSay: out.openingSay,
      openingParts: null,
      tracks: out.tracks,
      status: 'ready',
      ...(out.special ? { special: out.special } : {}),
    });
  }
  return {
    version: 2,
    date: time.dateStr,
    dayTone: String(dayTone || '').trim(),
    weatherBrief: weather?.radioBrief || '',
    slots,
    hostId: activeHost.id,
    hostName: activeHost.name,
  };
}

function normalizeSeriesOptions(rawOptions) {
  if (!Array.isArray(rawOptions) || !rawOptions.length) return [];
  return rawOptions
    .slice(0, 3)
    .map((opt, idx) => {
      if (!opt || typeof opt !== 'object') return null;
      const title = cleanSpokenText(opt.title || '').slice(0, 24);
      const query = cleanSpokenText(opt.query || opt.title || '').slice(0, 80);
      if (!title || !query) return null;
      return {
        id: String(opt.id || `series_${idx + 1}`).trim(),
        title,
        subtitle: cleanSpokenText(opt.subtitle || '').slice(0, 48),
        query,
        arc: cleanSpokenText(opt.arc || '').slice(0, 80),
      };
    })
    .filter(Boolean);
}

function describeSingleAction(act) {
  if (!act || !act.type) return '';
  switch (act.type) {
    case 'play_playlist':
      return `切换播放歌单《${act.playlistName || act.query}》`;
    case 'set_sleep_timer':
      if (act.mode === 'cancel') return '取消睡眠定时';
      if (act.mode === 'songs') return `设置播完 ${act.songs} 首后自动暂停`;
      return `设置 ${act.minutes} 分钟后自动暂停`;
    case 'ban_track':
      return `永久拉黑曲目《${act.name || act.trackId}》`;
    case 'ban_artist':
      return `永久拉黑艺人 ${act.artist}`;
    case 'save_memory':
      return `记住偏好「${act.text}」`;
    case 'set_talk_frequency':
      return act.quietMinutes
        ? `切换为${act.frequency === 'silent' ? '安静免打扰' : '少说话'}模式（持续 ${act.quietMinutes} 分钟）`
        : `播报频率调整为 ${act.frequency}`;
    case 'switch_host_lang':
      return `切换为${act.language === 'en' ? '英文/双语' : '中文'}主播`;
    default:
      return '';
  }
}

function describeDeterministicActionsForPrompt(actionList = [], actionResults = null) {
  const source = Array.isArray(actionResults) && actionResults.length ? actionResults : actionList;
  if (!Array.isArray(source) || !source.length) return '';

  const executed = [];
  const skipped = [];
  for (const act of source) {
    const desc = describeSingleAction(act);
    if (!desc) continue;
    if (act.status === 'skipped' || act.status === 'failed' || act.ok === false) {
      const reason = act.reason ? `（原因：${act.reason}）` : '';
      skipped.push(`${desc}${reason}`);
    } else {
      executed.push(desc);
    }
  }

  const lines = [];
  if (executed.length) {
    lines.push(`系统已成功执行：${executed.join('；')}。请用 1~2 句温暖简短的自然电台口语轻轻确认（不要机械复读参数，也不要重复在 actions 里输出相同指令）。`);
  }
  if (skipped.length) {
    lines.push(`以下指令未能执行：${skipped.join('；')}。请如实温和告知听众原因，切勿谎称已经执行成功。`);
  }
  if (!lines.length) return '';
  return `## 已同步执行的确定性指令\n${lines.join('\n')}`;
}

async function chatWithDJ({
  message,
  userMessage = '',
  host,
  weather = null,
  station = null,
  taste,
  routines,
  moodRules,
  moodQuads = null,
  songs,
  playlists = null,
  settings = {},
  nowPlaying,
  recentMessages = [],
  recentPlays = [],
  mode = 'music',
  suggestSeries = false,
  themeAnchor = null,
  candidateText = '',
  discoveryPool = [],
  deterministicActions = [],
  actionResults = null,
  allowActions = true,
  shortTermContext = null,
  suppressWeather = undefined,
  memoryText = undefined,
  musicologyCard = null,
  bridgeConnectionHint = '',
  episodicContext = '',
  notebookContext = '',
  callModel = callAgy,
}) {
  const effectiveMessage = String(message ?? userMessage ?? '').trim();
  const effectiveMoodQuads = moodQuads || state.getMoodQuads();
  const mood = station ? { promptBlock: '' } : describeMoodCoord(settings?.moodCoord?.x, settings?.moodCoord?.y, effectiveMoodQuads);
  const { contextSections, hasStation, time, activeHost, isEn } = buildSharedContext({
    host,
    weather,
    station,
    settings,
    taste,
    routines,
    moodRules,
    recentPlays,
    recentMessages,
    stripAnchors: !Boolean(mode === 'speech-only'),
    shortTermContext,
    suppressWeather,
    memoryText,
    intentMessage: effectiveMessage,
    mood,
  });

  const isSpeechOnly = mode === 'speech-only';
  const effectivePlaylists = Array.isArray(playlists)
    ? playlists
    : typeof state.getPlaylists === 'function'
      ? state.getPlaylists()
      : [];
  const validatedDeterministic = allowActions
    ? actionsMod.validateActions(deterministicActions, {
        playlists: effectivePlaylists,
        currentTrack: nowPlaying,
        userMessage: effectiveMessage,
        hosts: hosts.HOSTS,
      })
    : [];
  const hasPlaylistTakeover = validatedDeterministic.some((a) => a.type === 'play_playlist');

  const rawSongSample =
    isSpeechOnly || suggestSeries || hasPlaylistTakeover
      ? ''
      : candidateText ||
        buildFallbackCandidateText({
          songs,
          station,
          activeStationId: settings.activeStationId || 'now',
          recentPlays,
          discoveryMode: settings.discoveryMode || 'balanced',
          discoveryPool,
        });
  const songSample = stripDuplicateStationHeader(rawSongSample, hasStation);

  const themeBlock = themeAnchor
    ? `## 当前正在进行主题长专场\n主题：${themeAnchor.title}（${themeAnchor.query} · 当前阶段：${themeAnchor.phaseLabel || '进行中'}）\n如果听众想微调方向，请顺着当前专场语境自然回应并按新要求调整后续选曲。`
    : '';
  const deterministicBlock = allowActions
    ? describeDeterministicActionsForPrompt(validatedDeterministic, actionResults)
    : '';

  const actionsRule = allowActions
    ? `- 可选字段 "actions"（数组，默认 []）：仅当听众在本次消息中**明确表达**以下诉求且系统尚未执行时才输出：
  * 睡眠定时：{ "type": "set_sleep_timer", "mode": "duration", "minutes": 1..480 } 或 { "type": "set_sleep_timer", "mode": "songs", "songs": 1..30 } 或 { "type": "set_sleep_timer", "mode": "cancel" }
  * 播放已有歌单：{ "type": "play_playlist", "query": "歌单名" }
  * 永久拉黑当前或明确提及的歌/歌手：{ "type": "ban_track", "target": "current" } / { "type": "ban_artist", "artist": "歌手名" }（严禁因歌名/歌词中的文字触发拉黑）
  * 记住长期偏好：{ "type": "save_memory", "category": "habit|vibe|host|schedule", "text": "不超过100字的客观偏好" }
  * 调整播报密度：{ "type": "set_talk_frequency", "frequency": "normal|less|silent", "quietMinutes": 1..480(可选) }
  * 切换主播语种：{ "type": "switch_host_lang", "language": "zh|en" }`
    : '- 公网热线只读安全限制：严禁输出任何管理动作，"actions" 必须严格为 []。';

  let intentRule;
  if (suggestSeries) {
    intentRule = `【本轮模式：series-suggest（给出 3 个可点选长专场提案）】
- 听众一时拿不准想听什么，正在请你推荐几个不同氛围的系列/专场。
- 必须设置 "action": "chat"，"tracks": []，并在 "seriesOptions" 中**严格返回 3 个**风格差异鲜明、贴合此刻时段/天气/听众品味的长专场提案。
- 每个提案包含 id、title（6~12字精炼标题）、subtitle（简短风格标签）、query（可直接用于规划 12~18 首长歌单的场景描述）、arc（三段情绪走向简述）。
- segmentType 选 "bridge"，parts 放 1~2 句自然口语（35~75 字），引导听众直接点下面三个方案之一或在底下告诉我新想法。`;
  } else if (isSpeechOnly || hasPlaylistTakeover) {
    intentRule = `【本轮模式：${hasPlaylistTakeover ? 'playlist-confirm（确认歌单接管与指令，不额外推荐散歌）' : 'speech-only（只说话不换歌）'}】
- ${hasPlaylistTakeover ? '歌单队列已由系统直接切换接管，请只用 1~2 句温暖简短的电台口语自然确认。' : '听众明确不想换歌，只是想听你聊聊当前播放的歌、测试声音或随便聊两句。'}
- 必须设置 "action": "chat"，"tracks": []，"seriesOptions": []，绝不推荐或替换队列。
- segmentType 选择 "quick_touch" 或 "bridge"，parts 放 1~2 句完整自然口语，${
      isEn
        ? 'keep total spoken text concise (20-55 English words), warm and direct.'
        : '总字数控制在 25~80 字自然口语，直接有温度。'
    }`;
  } else {
    intentRule = `【本轮模式：music（电台互动点播 / 氛围调频）】
- 如果听众想听歌、要氛围、换歌、找 BGM、情绪表达或点播某类音乐：设置 "action": "play"，给出 3~4 首真实存在、高度契合品味与情绪规则的歌曲（避免刚播过的歌）。${CANDIDATE_SELECTION_RULE} 如果这是一次全新情绪转向，用 "cold_open"（parts 为 2~4 句，${
      isEn ? '55-100 English words' : '80~150 字，带具体音乐锚点与画面感'
    }）；否则用 "bridge"（parts 为 1~2 句，${isEn ? '25-55 English words' : '40~80 字'}）。
- 如果听众纯粹在聊音乐、问这首歌的故事、下达控场指令或聊天气而不要求换歌：设置 "action": "chat"，"tracks": []，segmentType 选 "quick_touch"（1 句）或 "bridge"（1~2 句）。
- 只有当听众明显拿不准方向、希望你给出几个不同系列去挑时才填充 "seriesOptions"（严格 3 项）；其余情况 "seriesOptions" 必须返回 []。`;
  }

  const callinTail = `## 当前播放状态
正在播放：${nowPlaying ? `${nowPlaying.name} - ${nowPlaying.artist}${nowPlaying.album ? `（专辑：${nowPlaying.album}）` : ''}` : '暂无'}

## 听众刚刚发来一条 Call-in
${effectiveMessage}

${intentRule}
${actionsRule}
- parts 是按呼吸节奏拆分好的口播句子数组，say 是完整口播词：自然短句、适当逗号与「……」停顿，绝不含 Markdown、编号列表、Emoji 或 AI 客服套话。
- segmentTitle 必须是 2~5 个有画面感的时刻标题（与主播语言一致）。

只输出严格合法的 JSON，不要输出任何额外文字：
{
  "segmentTitle": "2-5词的电台时刻标题",
  "segmentType": "${isSpeechOnly || hasPlaylistTakeover ? 'quick_touch' : suggestSeries ? 'bridge' : 'cold_open'}",
  "parts": ["第一句口播", "第二句口播"],
  "say": "电台语音串场词",
  "reply": "聊天框显示的文字",
  "action": "${isSpeechOnly || suggestSeries || hasPlaylistTakeover ? 'chat' : 'play'}",
  "tracks": ${isSpeechOnly || suggestSeries || hasPlaylistTakeover ? '[]' : '[{ "ref": "L07", "name": "歌名", "artist": "歌手", "reason": "一句话推荐理由" }]'},
  "seriesOptions": ${
    suggestSeries
      ? '[{"id":"s1","title":"系列名","subtitle":"风格标签","query":"完整场景与风格描述","arc":"暖场→推高→回落"}]'
      : '[]'
  },
  "actions": []
}`;

  const extraAgentSections = buildExtraAgentContextSections({
    musicologyCard,
    bridgeConnectionHint,
    episodicContext,
    notebookContext,
    isEn,
  });

  const prompt = assembleBudgetedPrompt({
    sections: [
      ...contextSections,
      ...extraAgentSections,
      !isSpeechOnly && !hasPlaylistTakeover && mood.promptBlock
        ? { key: 'mood', text: mood.promptBlock, pinned: false, trimOrder: 68, minChars: 120 }
        : null,
      themeBlock ? { key: 'theme', text: themeBlock, pinned: true } : null,
      deterministicBlock ? { key: 'deterministic', text: deterministicBlock, pinned: true } : null,
      songSample
        ? { key: 'candidates', text: songSample, pinned: false, trimOrder: 20, minChars: 800, mode: 'candidates' }
        : null,
      { key: 'task', text: callinTail, pinned: true },
    ],
  });

  const raw = await invokeModel(callModel, prompt, { tier: 'strong', effort: 'low', priority: 'interactive' });
  const parsed = extractJson(raw);
  const seriesOptions = normalizeSeriesOptions(parsed.seriesOptions);
  const validatedLlmActions = allowActions
    ? actionsMod.validateActions(parsed.actions, {
        playlists: effectivePlaylists,
        currentTrack: nowPlaying,
        userMessage: effectiveMessage,
        hosts: hosts.HOSTS,
      })
    : [];
  const mergedActions = allowActions
    ? actionsMod.mergeActions(validatedDeterministic, validatedLlmActions)
    : [];

  const action =
    isSpeechOnly || suggestSeries || hasPlaylistTakeover || seriesOptions.length === 3
      ? 'chat'
      : parsed.action === 'play'
        ? 'play'
        : 'chat';
  const tracks = action === 'play' && Array.isArray(parsed.tracks) ? parsed.tracks : [];
  const defaultType = isSpeechOnly || hasPlaylistTakeover ? 'quick_touch' : action === 'play' ? 'cold_open' : 'bridge';
  const segmentType = normalizeSegmentType(parsed.segmentType, defaultType);
  const rawSay = cleanSpokenText(parsed.say || parsed.reply || '');
  const parts = normalizeParts(parsed.parts, rawSay, segmentType, isEn);
  const say = resolveFullSay(rawSay, parts, isEn);
  const segmentTitle =
    String(parsed.segmentTitle || parsed.title || '').trim() ||
    defaultSegmentTitle(time, isEn, segmentType);

  return {
    segmentTitle,
    segmentType,
    parts,
    say,
    reply: String(parsed.reply || say).trim(),
    action,
    tracks,
    seriesOptions: seriesOptions.length === 3 ? seriesOptions : [],
    actions: mergedActions,
    hostId: activeHost.id,
    hostName: activeHost.name,
  };
}

function pickRandomLoreCue({
  prevTrack = null,
  nextTrack = null,
  recentMessages = [],
  artistBioSummary = '',
  isEn = false,
  forceLore = undefined,
  rng = Math.random,
} = {}) {
  const target = nextTrack?.artist ? nextTrack : prevTrack?.artist ? prevTrack : null;
  if (!target || !String(target.artist || '').trim()) {
    return { active: false, artist: '', trackName: '', promptBlock: '' };
  }

  const artist = String(target.artist).trim();
  const trackName = String(target.name || '').trim();

  // Avoid telling band lore on two consecutive DJ breaks unless explicitly forced
  const recentDj = (Array.isArray(recentMessages) ? recentMessages : [])
    .filter((m) => m && m.role === 'dj' && String(m.say || m.text || '').trim())
    .slice(-2);
  const recentHadLore = recentDj.some((m) =>
    /八卦|趣闻|轶事|当年|录音室|主唱|吉他手|鼓手|成团|组建|巡演|幕后|backstory|studio|anecdote|formed|touring/i.test(
      String(m.say || m.text || '')
    )
  );

  let active = false;
  if (forceLore === true) {
    active = true;
  } else if (forceLore === false) {
    active = false;
  } else if (!recentHadLore) {
    const roll = typeof rng === 'function' ? rng() : Math.random();
    active = roll < 0.35;
  }

  if (!active) {
    return { active: false, artist, trackName, promptBlock: '' };
  }

  const bioSnippet = String(artistBioSummary || '').trim().slice(0, 420);
  const promptBlock = isEn
    ? `\n- [Random Band Lore Beat]: Casually weave in one real, charming band anecdote, recording-studio quirk, lineup story, or songwriting backstory about ${artist}${
        trackName ? ` or "${trackName}"` : ''
      } — conversational like a late-night DJ friend, never stiff encyclopedia prose. Only share genuine well-known facts${
        bioSnippet ? ` (verified notes: ${bioSnippet})` : ''
      }; if unsure of factual trivia, talk about the record's sound and arrangement instead of inventing anything.`
    : `\n- 【本轮随机乐队故事/八卦彩蛋】：顺口聊一则关于 ${artist}${
        trackName ? ` 或《${trackName}》` : ''
      } 的真实乐队八卦、录音室趣闻、成员渊源、队名来历或演出幕后小故事——像深夜电台老友闲聊一样自然有画面感，绝不背百科词条。只讲确有其事的真实音乐史或下方参考速记${
        bioSnippet ? `（参考档案：${bioSnippet}）` : ''
      }；若对具体年份或幕后细节没把握，改聊声音质感与编曲细节，严禁编造虚假年份或绯闻。`;

  return { active: true, artist, trackName, promptBlock };
}

function buildFeatureContinuityBlock(featureContext, isEn = false) {
  if (!featureContext || typeof featureContext !== 'object' || !featureContext.bandName) return '';
  const bandName = String(featureContext.bandName).trim();
  const rawChapterIdx = state.toFiniteOrNull(featureContext.chapterIndex);
  const chapterIndex = rawChapterIdx !== null ? rawChapterIdx : 1;
  const rawTotalTracks = state.toFiniteOrNull(featureContext.totalTracks);
  const totalTracks = rawTotalTracks !== null ? rawTotalTracks : 0;
  const previousBeats = Array.isArray(featureContext.previousBeats)
    ? featureContext.previousBeats.map((b) => String(b || '').trim()).filter(Boolean).slice(-4)
    : [];
  const bioSnippet = String(featureContext.artistBioSummary || '').trim().slice(0, 480);

  const beatsText = previousBeats.length
    ? previousBeats.map((b, i) => `  ${i + 1}. ${b.slice(0, 140)}`).join('\n')
    : isEn
      ? '  (Opening chapter just aired.)'
      : '  （开篇章节刚刚播完。）';

  if (featureContext.isClosing) {
    return isEn
      ? `\n## Band Feature Finale (${bandName})\nPrevious story beats already aired:\n${beatsText}\n- Wrap up ${bandName}'s story arc warmly in 1-2 sentences without repeating earlier beats, then hand gently back to the next track.`
      : `\n## 乐队特辑故事收束（${bandName}）\n前序已播出的故事线：\n${beatsText}\n- 本场 ${bandName} 特辑刚刚播完最后一首，请顺着刚才讲过的乐队故事与余韵温柔收尾（1~2 句），不重复前文，再自然接回下一首日常曲目。`;
  }

  return isEn
    ? `\n## Ongoing Band Feature Story Arc (${bandName} · Track ${chapterIndex + 1}${totalTracks ? `/${totalTracks}` : ''})\nPrevious chapters already told:\n${beatsText}${
        bioSnippet ? `\nReference notes: ${bioSnippet}` : ''
      }\n- MUST continue ${bandName}'s story right from where the previous chapter left off (next studio anecdote, lineup chemistry, creative shift, or memorable band lore tied to the upcoming song). Never repeat what was already told; never invent fake years or rumors.`
    : `\n## 正在进行「${bandName}」乐队特辑 · 故事续讲（第 ${chapterIndex + 1}${totalTracks ? `/${totalTracks}` : ''} 首）\n前序章节已经讲过的故事：\n${beatsText}${
        bioSnippet ? `\n艺人参考档案：${bioSnippet}` : ''
      }\n- 本次串场**必须顺着上面刚讲完的乐队故事/八卦继续往下推进**（例如从早期成团推进到录音室趣事、成员化学反应、创作转折或巡演名场面），用自然电台衔接词带出下一首歌，绝不重复前文已经讲过的内容，严禁编造不实年份或假绯闻。`;
}

async function generateBridge({
  prevTrack,
  nextTrack,
  host,
  weather = null,
  station = null,
  taste,
  routines,
  moodRules,
  settings = {},
  recentMessages = [],
  pacing = null,
  themeAnchor = null,
  featureContext = null,
  artistBioSummary = '',
  forceLore = undefined,
  rng = Math.random,
  shortTermContext = null,
  suppressWeather = undefined,
  draftContext = null,
  memoryText = undefined,
  musicologyCard = null,
  bridgeConnectionHint = '',
  episodicContext = '',
  notebookContext = '',
  callModel = callAgy,
}) {
  const { contextSections, time, activeHost, isEn, quietActive } = buildSharedContext({
    host,
    weather,
    station,
    settings,
    taste,
    routines,
    moodRules,
    recentPlays: prevTrack ? [prevTrack] : [],
    recentMessages,
    shortTermContext,
    suppressWeather,
    draftContext,
    memoryText,
  });

  const effectivePacingInput = featureContext && !quietActive
    ? { ...(pacing || {}), forceSpeak: true, quietActive }
    : pacing
      ? { ...pacing, quietActive: pacing.quietActive ?? quietActive }
      : { quietActive };
  const pacingInfo = analyzeRecentPacing(recentMessages, effectivePacingInput, settings);
  if (featureContext && !pacingInfo.quietMode) {
    pacingInfo.mustSpeak = true;
    pacingInfo.forceSilence = false;
  }

  // Silent / quiet window OR deterministic pacing silence skips LLM call completely
  if (pacingInfo.quietMode || (pacingInfo.forceSilence && !featureContext)) {
    return {
      segmentType: 'silence',
      segueStyle: 'tail',
      segmentTitle: '',
      parts: [],
      say: '',
      hostId: activeHost.id,
      hostName: activeHost.name,
    };
  }

  const allowedTypes = pacingInfo.mustSpeak
    ? '"bridge" | "quick_touch" | "station_id"'
    : '"bridge" | "quick_touch" | "station_id" | "silence"';
  const discoveryNote = nextTrack?.isDiscovery
    ? isEn
      ? '\n- Note: The upcoming track is a fresh discovery outside the listener\'s saved library. You may casually mention it as a new find, never using robotic phrases like "recommended for you".'
      : '\n- 提示：下一首是歌单外新发现，可以自然提一句，不要说「为您推荐」。'
    : '';
  const themeBeats = Array.isArray(themeAnchor?.storyBeats) ? themeAnchor.storyBeats.filter(Boolean).slice(-3) : [];
  const themeNote = themeAnchor
    ? `\n- 当前正处于主题长专场「${themeAnchor.title}」（${themeAnchor.query}），串场请自然紧扣当下氛围语境并顺着前序叙事往下延续${
        themeBeats.length ? `（前序刚聊过：${themeBeats.map((b) => b.slice(0, 70)).join(' / ')}）` : ''
      }。`
    : '';
  const featureBlock = buildFeatureContinuityBlock(
    featureContext ? { ...featureContext, artistBioSummary: featureContext.artistBioSummary || artistBioSummary } : null,
    isEn
  );
  const loreCue = featureContext
    ? { active: false, promptBlock: '' }
    : pickRandomLoreCue({
        prevTrack,
        nextTrack,
        recentMessages,
        artistBioSummary,
        isEn,
        forceLore,
        rng,
      });
  const angleCue = featureContext ? null : pickBridgeAngle({ prevTrack, nextTrack, recentMessages, isEn });
  const defaultSegue = featureContext || nextTrack?.isDiscovery ? 'intro' : 'cross';
  const lengthRule = isEn
    ? `- Choose natural segueStyle ("tail" | "cross" | "intro"):
  * "tail" (wrap up softly over outgoing outro): 20-45 words.
  * "cross" (speak continuously from outgoing outro across incoming intro, great for mellow flow): 26-60 words.
  * "intro" (speak gently over the new song's intro, preferred for discoveries or feature chapters): 28-68 words.
- quick_touch / station_id: 1 crisp sentence (10-22 words).${
        pacingInfo.mustSpeak ? '' : ' silence: parts must be [] and say must be "".'
      }`
    : `- 选择最贴合这两首歌节奏的串场方式 segueStyle（"tail" | "cross" | "intro"）：
  * "tail"（尾奏轻收）：28~65 字，在上一首尾奏里利落收住。
  * "cross"（尾奏跨前奏连讲，节奏舒缓时优先选用）：40~90 字，人声自然跨过切歌点不断线。
  * "intro"（新歌前奏导赏，下一首是新歌、乐队故事或专题章节时优先选用）：45~110 字，铺在新歌前奏上讲述。
- quick_touch / station_id：1 句轻巧口播（15~36 字）${
        pacingInfo.mustSpeak ? '；本轮必须开口，禁止 silence。' : '；silence：parts 必须为 []，say 必须为 ""。'
      }`;

  const taskTail = `## 曲间自然串场节点 (Track Segue)
即将淡出的上一首歌：${prevTrack ? `${prevTrack.name} - ${prevTrack.artist}` : '上一首曲目'}
紧接着切入的下一首歌：${nextTrack ? `${nextTrack.name} - ${nextTrack.artist}${nextTrack.isDiscovery ? ' [歌单外新发现]' : ''}` : '下一首曲目'}${discoveryNote}${themeNote}${loreCue.promptBlock}${angleCue ? `\n${angleCue.hint}` : ''}

${pacingInfo.hint}
请决定这一处曲间缝隙是否开口（segmentType 只能是 ${allowedTypes}）及最自然的串场节奏（segueStyle）：
${lengthRule}
- 绝不使用 Markdown、编号、Emoji、AI 套话或「慢慢退/滑进/接住/尾音慢慢散开」等重复转场模板。${
    pacingInfo.mustSpeak
      ? ''
      : '\n- 若选择 "silence"，segmentTitle 返回 ""，parts 返回 []，say 返回 ""。'
  }

只输出严格合法的 JSON，不要输出任何额外文字：
{
  "segmentType": "bridge",
  "segueStyle": "${defaultSegue}",
  "segmentTitle": "2-5词的时刻标题或空字符串",
  "parts": ["回扣上一首细节或此刻氛围", "自然引出下一首"],
  "say": "完整串场词，或 silence 时为空字符串"
}`;

  const extraAgentSections = buildExtraAgentContextSections({
    musicologyCard,
    bridgeConnectionHint,
    episodicContext,
    notebookContext,
    isEn,
  });

  const prompt = assembleBudgetedPrompt({
    sections: [
      ...contextSections,
      ...extraAgentSections,
      featureBlock ? { key: 'feature', text: featureBlock, pinned: true } : null,
      { key: 'task', text: taskTail, pinned: true },
    ],
  });

  const raw = await invokeModel(callModel, prompt, { tier: 'fast', effort: 'low', priority: 'background' });
  const parsed = extractJson(raw);
  let rawType = normalizeSegmentType(parsed.segmentType, 'bridge');
  let rawSay = rawType === 'silence' ? '' : cleanSpokenText(parsed.say || '');
  let parts = normalizeParts(parsed.parts, rawSay, rawType, isEn);
  let say = rawType === 'silence' ? '' : resolveFullSay(rawSay, parts, isEn);
  const segueStyle = normalizeSegueStyle(parsed.segueStyle, defaultSegue);

  if (pacingInfo.mustSpeak && (rawType === 'silence' || !parts.length || !say)) {
    rawType = 'quick_touch';
    say = buildFallbackSpokenBridge({ prevTrack, nextTrack, isEn });
    parts = normalizeParts([], say, rawType, isEn);
  }

  if (rawType === 'silence' || !parts.length || !say) {
    return {
      segmentType: 'silence',
      segueStyle: 'tail',
      segmentTitle: '',
      parts: [],
      say: '',
      hostId: activeHost.id,
      hostName: activeHost.name,
    };
  }

  const segmentTitle =
    String(parsed.segmentTitle || parsed.title || '').trim() ||
    defaultSegmentTitle(time, isEn, rawType);

  return {
    segmentType: rawType,
    segueStyle,
    segmentTitle,
    parts,
    say,
    hostId: activeHost.id,
    hostName: activeHost.name,
  };
}

async function generateTransition({
  prevTrack,
  nextTrack,
  host,
  weather = null,
  station = null,
  taste,
  routines,
  moodRules,
  moodQuads = null,
  songs,
  settings = {},
  recentPlays = [],
  recentMessages = [],
  needMoreTracks = false,
  pacing = null,
  candidateText = '',
  discoveryPool = [],
  shortTermContext = null,
  suppressWeather = undefined,
  draftContext = null,
  memoryText = undefined,
  callModel = callAgy,
}) {
  const { contextSections, hasStation, time, activeHost, isEn, quietActive } = buildSharedContext({
    host,
    weather,
    station,
    settings,
    taste,
    routines,
    moodRules,
    recentPlays,
    recentMessages,
    stripAnchors: needMoreTracks,
    shortTermContext,
    suppressWeather,
    draftContext,
    memoryText,
  });

  const pacingInfo = analyzeRecentPacing(recentMessages, pacing ? { ...pacing, quietActive: pacing.quietActive ?? quietActive } : { quietActive }, settings);

  // Quiet / silent mode OR deterministic silence with no track refill needed: immediately stay silent without LLM call
  if ((pacingInfo.quietMode || pacingInfo.forceSilence) && !needMoreTracks) {
    return {
      segmentType: 'silence',
      segueStyle: 'tail',
      segmentTitle: '',
      parts: [],
      say: '',
      nextTracks: [],
      hostId: activeHost.id,
      hostName: activeHost.name,
    };
  }

  const suppressSpeechThisTurn = pacingInfo.quietMode || pacingInfo.forceSilence;
  const allowedTypes = suppressSpeechThisTurn
    ? '"silence"'
    : pacingInfo.mustSpeak
      ? '"bridge" | "quick_touch" | "station_id"'
      : '"bridge" | "quick_touch" | "station_id" | "silence"';
  const effectiveMoodQuads = moodQuads || state.getMoodQuads();
  const mood = station ? { promptBlock: '' } : describeMoodCoord(settings?.moodCoord?.x, settings?.moodCoord?.y, effectiveMoodQuads);
  const rawSongSample = needMoreTracks
    ? candidateText ||
      buildFallbackCandidateText({
        songs,
        station,
        activeStationId: settings.activeStationId || 'now',
        recentPlays,
        discoveryMode: settings.discoveryMode || 'balanced',
        discoveryPool,
      })
    : '';
  const songSample = stripDuplicateStationHeader(rawSongSample, hasStation);
  const lengthRule = isEn
    ? `- bridge: 1-2 English sentences (25-60 words). quick_touch / station_id: 1 sentence (10-25 words).${
        pacingInfo.mustSpeak ? '' : ' silence: parts must be [] and say must be "".'
      }`
    : `- bridge：1~2 句自然中文（35~85 字）；quick_touch / station_id：1 句（15~40 字）${
        pacingInfo.mustSpeak ? '；本轮必须开口，禁止 silence。' : '；silence：parts 为 []，say 为 ""。'
      }`;

  const loreCue = suppressSpeechThisTurn
    ? { active: false, promptBlock: '' }
    : pickRandomLoreCue({
        prevTrack,
        nextTrack,
        recentMessages,
        isEn,
      });
  const angleCue = suppressSpeechThisTurn ? null : pickBridgeAngle({ prevTrack, nextTrack, recentMessages, isEn });

  const taskTail = `## 当前切歌节点
刚才播完的歌：${prevTrack ? `${prevTrack.name} - ${prevTrack.artist}` : '上一首曲目'}
${
  nextTrack
    ? `即将切入的下一首歌：${nextTrack.name} - ${nextTrack.artist}${nextTrack.isDiscovery ? ' [歌单外新发现]' : ''}`
    : '当前队列已播完，需要你顺着刚才的氛围与听众品味，自动续播 3 首新歌，并把第 1 首作为下一首自然接上。'
}${loreCue.promptBlock}${angleCue ? `\n${angleCue.hint}` : ''}

${pacingInfo.hint}
${needMoreTracks ? CANDIDATE_SELECTION_RULE : ''}
请决定这一处曲间缝隙的播报形式（segmentType 只能是 ${allowedTypes}）与 segueStyle（"tail" | "cross" | "intro"）：
${lengthRule}
- 绝不使用 Markdown、编号、Emoji、AI 套话或「慢慢退/滑进/接住」模板。${
    pacingInfo.mustSpeak
      ? ''
      : '\n- 如果选择 "silence"，segmentTitle 返回 ""，parts 返回 []，say 返回 ""（若需要续播仍照常在 nextTracks 返回 3 首歌）。'
  }

只输出严格合法的 JSON，不要输出任何额外文字：
{
  "segmentType": "${suppressSpeechThisTurn ? 'silence' : 'bridge'}",
  "segueStyle": "cross",
  "segmentTitle": "2-5词的时刻标题或空字符串",
  "parts": ${suppressSpeechThisTurn ? '[]' : '["过渡句1", "过渡句2"]'},
  "say": "${suppressSpeechThisTurn ? '' : '两首歌之间的电台过渡串场词，或 silence 时为空字符串'}",
  "nextTracks": ${
    needMoreTracks
      ? '[{ "ref": "L07", "name": "歌名", "artist": "歌手", "reason": "简短理由" }]'
      : '[]'
  }
}`;

  const prompt = assembleBudgetedPrompt({
    sections: [
      ...contextSections,
      mood.promptBlock ? { key: 'mood', text: mood.promptBlock, pinned: false, trimOrder: 68, minChars: 120 } : null,
      songSample
        ? { key: 'candidates', text: songSample, pinned: false, trimOrder: 20, minChars: 800, mode: 'candidates' }
        : null,
      { key: 'task', text: taskTail, pinned: true },
    ],
  });

  const raw = await invokeModel(callModel, prompt, { tier: 'fast', effort: 'low', priority: 'background' });
  const parsed = extractJson(raw);
  const nextTracks = needMoreTracks && Array.isArray(parsed.nextTracks) ? parsed.nextTracks : [];

  if (suppressSpeechThisTurn) {
    return {
      segmentType: 'silence',
      segueStyle: 'tail',
      segmentTitle: '',
      parts: [],
      say: '',
      nextTracks,
      hostId: activeHost.id,
      hostName: activeHost.name,
    };
  }

  let rawType = normalizeSegmentType(parsed.segmentType, 'bridge');
  let rawSay = rawType === 'silence' ? '' : cleanSpokenText(parsed.say || '');
  let parts = normalizeParts(parsed.parts, rawSay, rawType, isEn);
  let say = rawType === 'silence' ? '' : resolveFullSay(rawSay, parts, isEn);
  const segueStyle = normalizeSegueStyle(parsed.segueStyle, 'cross');

  if (pacingInfo.mustSpeak && (rawType === 'silence' || !parts.length || !say)) {
    rawType = 'quick_touch';
    say = buildFallbackSpokenBridge({
      prevTrack,
      nextTrack: nextTrack || nextTracks[0] || null,
      isEn,
    });
    parts = normalizeParts([], say, rawType, isEn);
  }

  if (rawType === 'silence' || !parts.length || !say) {
    return {
      segmentType: 'silence',
      segueStyle: 'tail',
      segmentTitle: '',
      parts: [],
      say: '',
      nextTracks,
      hostId: activeHost.id,
      hostName: activeHost.name,
    };
  }

  const segmentTitle =
    String(parsed.segmentTitle || parsed.title || '').trim() ||
    defaultSegmentTitle(time, isEn, rawType);

  return {
    segmentType: rawType,
    segueStyle,
    segmentTitle,
    parts,
    say,
    nextTracks,
    hostId: activeHost.id,
    hostName: activeHost.name,
  };
}

async function retuneByMood({
  x = 0,
  y = 0,
  host,
  weather = null,
  station = null,
  taste,
  routines,
  moodRules,
  moodQuads = null,
  songs = [],
  settings = {},
  recentPlays = [],
  recentMessages = [],
  nowPlaying = null,
  candidateText = '',
  discoveryPool = [],
  shortTermContext = null,
  suppressWeather = undefined,
  memoryText = undefined,
  callModel = callAgy,
}) {
  const effectiveMoodQuads = moodQuads || state.getMoodQuads();
  const mood = describeMoodCoord(x, y, effectiveMoodQuads);
  const { contextSections, hasStation, time, activeHost, isEn, quietActive } = buildSharedContext({
    host,
    weather,
    station,
    settings,
    taste,
    routines,
    moodRules,
    recentPlays,
    recentMessages,
    stripAnchors: true,
    shortTermContext,
    suppressWeather,
    memoryText,
    mood,
  });

  const rawSongSample =
    candidateText ||
    buildFallbackCandidateText({
      songs,
      station,
      activeStationId: settings.activeStationId || 'now',
      recentPlays,
      discoveryMode: settings.discoveryMode || 'balanced',
      discoveryPool,
    });
  const songSample = stripDuplicateStationHeader(rawSongSample, hasStation);
  const targetTitle = station ? `${station.freq || ''} ${station.name || ''}`.trim() : mood.title;
  const targetHint = station ? station.sourceDesc || '专属红心频点' : mood.hint;
  const lengthRule = quietActive
    ? '【安静陪伴模式】听众当前处于静音/安静模式，本轮严禁开口说话：segmentType 必须返回 "silence"，parts 返回 []，say 返回 ""，只需精准挑选 3~4 首曲目。'
    : isEn
      ? `Write 1-2 effortless English sentences (20-50 words) smoothly pivoting the frequency toward "${targetTitle}" (${targetHint}) and introducing the first track. Sign naturally as ${activeHost.name} only if it flows.`
      : `请用 1~2 句贴耳克制的自然中文口语（30~75 字），像顺手拧了一下电台旋钮那样把氛围带向「${targetTitle}」（${targetHint}），并轻声引出第 1 首歌。严禁报坐标数字、严禁 AI 客服腔或 Markdown。`;

  const taskTail = `## 当前播放状态
正在播放：${nowPlaying ? `${nowPlaying.name} - ${nowPlaying.artist}` : '待机中'}

## 本次任务：电台实时调频
听众刚刚将电台频点调到了「${targetTitle}」（${targetHint}）。
请立刻策展 **3~4 首**最精准贴合这一方向的真实曲目（避免重复近期刚播过的歌），并写出简短自然的调频串场词。
${CANDIDATE_SELECTION_RULE}
${lengthRule}

只输出严格合法的 JSON，不要输出任何额外文字：
{
  "segmentTitle": "2-5词的电台时刻标题",
  "segmentType": "${quietActive ? 'silence' : 'bridge'}",
  "segueStyle": "intro",
  "parts": ${quietActive ? '[]' : '["顺手把氛围拧向这一频点的过渡句", "轻声引出第一首歌"]'},
  "say": "${quietActive ? '' : '完整串场词'}",
  "tracks": [
    { "ref": "L07", "name": "歌名", "artist": "歌手", "reason": "一句话选曲理由" }
  ]
}`;

  const prompt = assembleBudgetedPrompt({
    sections: [
      ...contextSections,
      !station
        ? {
            key: 'mood',
            text: mood.promptBlock || `## 情绪坐标盘回到平衡点\n请按当下时段（${time.slot}）与窗外天气自然回到均衡状态选曲。`,
            pinned: false,
            trimOrder: 68,
            minChars: 120,
          }
        : null,
      {
        key: 'candidates',
        text: songSample || '（请按听众品味自由挑选网易云高口碑曲目）',
        pinned: false,
        trimOrder: 20,
        minChars: 800,
        mode: 'candidates',
      },
      { key: 'task', text: taskTail, pinned: true },
    ],
  });

  const raw = await invokeModel(callModel, prompt, { tier: 'fast', effort: 'low', priority: 'interactive' });
  const parsed = extractJson(raw);
  if (quietActive) {
    return {
      segmentTitle: '',
      segmentType: 'silence',
      segueStyle: 'tail',
      parts: [],
      say: '',
      tracks: Array.isArray(parsed.tracks) ? parsed.tracks.slice(0, 4) : [],
      mood,
      hostId: activeHost.id,
      hostName: activeHost.name,
    };
  }
  const segmentType = normalizeSegmentType(parsed.segmentType, 'bridge');
  const effectiveType = segmentType === 'silence' ? 'quick_touch' : segmentType;
  const rawSay = cleanSpokenText(parsed.say || parsed.reply || '');
  const parts = normalizeParts(parsed.parts, rawSay, effectiveType, isEn);
  const say = resolveFullSay(rawSay, parts, isEn) || buildFallbackSpokenBridge({ prevTrack: nowPlaying, nextTrack: parsed.tracks?.[0], isEn });
  const segmentTitle =
    String(parsed.segmentTitle || parsed.title || '').trim() ||
    (isEn ? `${mood.quadrant.toUpperCase()} Shift` : targetTitle);

  return {
    segmentTitle,
    segmentType: effectiveType,
    segueStyle: normalizeSegueStyle(parsed.segueStyle, 'intro'),
    parts: parts.length ? parts : [say],
    say,
    tracks: Array.isArray(parsed.tracks) ? parsed.tracks.slice(0, 4) : [],
    mood,
    hostId: activeHost.id,
    hostName: activeHost.name,
  };
}

async function generateRefill({
  currentQueue = [],
  recentPlays = [],
  host,
  weather = null,
  station = null,
  taste,
  routines,
  moodRules,
  moodQuads = null,
  settings = {},
  songs = [],
  candidateText = '',
  discoveryPool = [],
  themeAnchor = null,
  shortTermContext = null,
  suppressWeather = undefined,
  memoryText = undefined,
  callModel = callAgy,
}) {
  // Pure track-selection task: omit full prompts/dj-persona.md to preserve prompt budget & curation focus
  const { contextSections, hasStation, time, activeHost } = buildSharedContext({
    host,
    weather,
    station,
    settings,
    taste,
    routines,
    moodRules,
    recentPlays,
    recentMessages: [],
    stripAnchors: true,
    shortTermContext,
    suppressWeather,
    memoryText,
    includePersonaDoc: false,
  });

  const effectiveMoodQuads = moodQuads || state.getMoodQuads();
  const mood = station ? { promptBlock: '' } : describeMoodCoord(settings?.moodCoord?.x, settings?.moodCoord?.y, effectiveMoodQuads);
  const rawSongSample =
    candidateText ||
    buildFallbackCandidateText({
      songs,
      station,
      activeStationId: settings.activeStationId || 'now',
      recentPlays: [...(recentPlays || []), ...(currentQueue || [])],
      discoveryMode: settings.discoveryMode || 'balanced',
      discoveryPool,
    });
  const songSample = stripDuplicateStationHeader(rawSongSample, hasStation);
  const queueSummary = (currentQueue || [])
    .slice(-6)
    .map((t) => `- ${t.name}${t.artist ? ` - ${t.artist}` : ''}`)
    .join('\n');
  const themeBlock = themeAnchor
    ? `## 主题长专场锁定（必须严格延续此场景与流派）\n主题：${themeAnchor.title}\n要求：${themeAnchor.query}\n情绪弧线：${themeAnchor.arc || '平稳延展'}`
    : '';

  const taskTail = `## 当前正在播放的队列尾段（严禁重复以下任何曲目）
${queueSummary || '（队列即将见底）'}

## 本次任务：无感队列续播 (Endless Queue Refill)
你是私人电台资深音乐策展人。当前电台队列余量不足。请顺着此刻时间（${time.dayOfWeek} ${time.timeStr} · ${time.slot}）、窗外天气与队列尾段的情绪弧线，挑选 **3~4 首**绝不重复的新曲目接续播放，并附一句简短内部氛围备注（vibeNote）。
${CANDIDATE_SELECTION_RULE}

只输出严格合法的 JSON，不要输出任何额外文字：
{
  "vibeNote": "一句话说明这批续播曲目的氛围走向",
  "tracks": [
    { "ref": "L07", "name": "歌名", "artist": "歌手", "reason": "一句话选曲理由" }
  ]
}`;

  const prompt = assembleBudgetedPrompt({
    sections: [
      ...contextSections,
      mood.promptBlock ? { key: 'mood', text: mood.promptBlock, pinned: false, trimOrder: 68, minChars: 120 } : null,
      themeBlock ? { key: 'theme', text: themeBlock, pinned: true } : null,
      {
        key: 'candidates',
        text: songSample || '（尚未同步曲库，请推荐网易云上真实存在且贴合此刻氛围的高口碑曲目）',
        pinned: false,
        trimOrder: 20,
        minChars: 800,
        mode: 'candidates',
      },
      { key: 'task', text: taskTail, pinned: true },
    ],
  });

  const raw = await invokeModel(callModel, prompt, { tier: 'fast', effort: 'low', priority: 'background' });
  const parsed = extractJson(raw);
  const tracks = Array.isArray(parsed.tracks) ? parsed.tracks.slice(0, 4) : [];
  return {
    tracks,
    vibeNote: cleanSpokenText(parsed.vibeNote || ''),
    hostId: activeHost.id,
    hostName: activeHost.name,
  };
}

async function generateHourlyCheck({
  nowPlaying = null,
  host,
  weather = null,
  station = null,
  taste,
  routines,
  moodRules,
  settings = {},
  recentPlays = [],
  shortTermContext = null,
  suppressWeather = undefined,
  memoryText = undefined,
  callModel = callAgy,
}) {
  const { contextSections, time, activeHost, isEn, weatherSuppressed, quietActive } = buildSharedContext({
    host,
    weather,
    station,
    settings,
    taste,
    routines,
    moodRules,
    recentPlays,
    recentMessages: [],
    shortTermContext,
    suppressWeather,
    memoryText,
  });

  if (quietActive) {
    return {
      shouldShift: false,
      segmentType: 'silence',
      segmentTitle: '',
      parts: [],
      say: '',
      tracks: [],
      hostId: activeHost.id,
      hostName: activeHost.name,
    };
  }

  const weatherClauseEn = weatherSuppressed
    ? 'noting the turn of the hour gently without mentioning weather'
    : 'noting the turn of the hour and any weather/light shift naturally';
  const weatherClauseZh = weatherSuppressed
    ? '轻声报时并陪伴此刻音乐，本轮禁止提及天气'
    : '轻声报时并自然带过天色、日落或雨势变化';
  const lengthRule = isEn
    ? `- station_id / bridge: 1-2 warm English sentences (15-45 words) ${weatherClauseEn}. silence: parts [], say "".`
    : `- station_id / bridge：1~2 句自然中文（20~65 字），${weatherClauseZh}；silence：parts 返回 []，say 返回 ""。`;

  const taskTail = `## 整点报时与天色播报 (Hourly Station ID · ${time.timeStr})
当前正在播放：${nowPlaying ? `${nowPlaying.name} - ${nowPlaying.artist}` : '空闲 / 刚播完'}

## 本次任务：轻声整点报时（只报时，不换歌）
刚刚进入新的整点（${time.timeStr} · ${time.slot}）。请决定是否开口报时（segmentType 只能是 "station_id" | "bridge" | "silence"）：
${lengthRule}

只输出严格合法的 JSON，不要输出任何额外文字：
{
  "segmentType": "station_id",
  "segmentTitle": "2-5词的整点时刻标题或空字符串",
  "parts": ["轻声报时", "可选第二句"],
  "say": "完整整点口播词，或 silence 时为空字符串"
}`;

  const prompt = assembleBudgetedPrompt({
    sections: [...contextSections, { key: 'task', text: taskTail, pinned: true }],
  });

  const raw = await invokeModel(callModel, prompt, { tier: 'fast', effort: 'low', priority: 'background' });
  const parsed = extractJson(raw);
  const allowedHourly = new Set(['station_id', 'bridge', 'silence']);
  const candidateType = normalizeSegmentType(parsed.segmentType, 'station_id');
  const segmentType = allowedHourly.has(candidateType) ? candidateType : 'station_id';
  const rawSay = segmentType === 'silence' ? '' : cleanSpokenText(parsed.say || '');
  const parts = normalizeParts(parsed.parts, rawSay, segmentType, isEn);
  const say = segmentType === 'silence' ? '' : resolveFullSay(rawSay, parts, isEn);

  if (segmentType === 'silence' || !parts.length || !say) {
    return {
      shouldShift: false,
      segmentType: 'silence',
      segmentTitle: '',
      parts: [],
      say: '',
      tracks: [],
      hostId: activeHost.id,
      hostName: activeHost.name,
    };
  }

  const segmentTitle =
    String(parsed.segmentTitle || parsed.title || '').trim() ||
    defaultSegmentTitle(time, isEn, segmentType);

  return {
    shouldShift: false,
    segmentType,
    segmentTitle,
    parts,
    say,
    tracks: [],
    hostId: activeHost.id,
    hostName: activeHost.name,
  };
}

// =========================================================================
// Lightweight Modular Voice-Asset Generators (No full dj-persona.md injection)
// =========================================================================

const VALID_EVERGREEN_ANGLES = new Set(['arrangement', 'lore', 'quick_touch']);
const VALID_STINGER_CONTEXT_KINDS = new Set(['opening', 'transition', 'feature_open', 'hourly']);

function formatTrackTagCompact(trackTag) {
  if (!trackTag || typeof trackTag !== 'object') return '';
  const bits = [];
  if (trackTag.genre) bits.push(`流派:${trackTag.genre}`);
  if (Array.isArray(trackTag.genres) && trackTag.genres.length) {
    bits.push(`流派:${trackTag.genres.slice(0, 3).join('/')}`);
  }
  const bpm = state.toFiniteOrNull(trackTag.bpm);
  if (bpm !== null && bpm >= 35 && bpm <= 240) {
    bits.push(`BPM:${Math.round(bpm)}`);
  }
  const energy = state.toFiniteOrNull(trackTag.energy);
  if (energy !== null) {
    bits.push(`能量:${energy.toFixed(2)}`);
  }
  if (Array.isArray(trackTag.sceneTags) && trackTag.sceneTags.length) {
    bits.push(`场景:${trackTag.sceneTags.slice(0, 3).join('/')}`);
  }
  if (trackTag.mood) bits.push(`氛围:${trackTag.mood}`);
  if (Array.isArray(trackTag.moods) && trackTag.moods.length) {
    bits.push(`氛围:${trackTag.moods.slice(0, 3).join('/')}`);
  }
  if (Array.isArray(trackTag.tags) && trackTag.tags.length) {
    bits.push(`标签:${trackTag.tags.slice(0, 4).join('/')}`);
  }
  if (Array.isArray(trackTag.simiArtists) && trackTag.simiArtists.length) {
    bits.push(`关联艺人:${trackTag.simiArtists.slice(0, 3).join('/')}`);
  }
  const brief = String(trackTag.artistBrief || '').replace(/\s+/g, ' ').trim();
  if (brief) {
    bits.push(`艺人速写:${brief.slice(0, 64)}`);
  }
  return bits.join(' · ');
}

function ensureTerminalPunctuation(text, isEn = false) {
  const s = String(text || '').trim();
  if (!s) return '';
  if (isEn) {
    if (/[.!?]["”’)\]]*$/.test(s)) return s;
    return `${s.replace(/[,;:—–\-]+$/g, '').trim()}.`;
  }
  if (/[。！？]["”’」』）)]*$/.test(s)) return s;
  return `${s.replace(/[，,、；;：:——\-]+$/g, '').trim()}。`;
}

function buildFallbackEvergreenLiner(track, angle, isEn = false) {
  const name = String(track?.name || '').trim();
  const artist = String(track?.artist || '').trim();
  if (isEn) {
    if (angle === 'quick_touch') {
      return name
        ? `Up next, ${name}${artist ? ` by ${artist}` : ''} — let its texture settle into the room.`
        : 'Let this next record settle quietly into the room.';
    }
    return name
      ? `Here is ${name}${artist ? ` from ${artist}` : ''}. Listen closely to the way the rhythm section and vocal phrasing leave space to breathe.`
      : 'Here is a finely textured cut — listen closely to the balance between the instruments and the room tone.';
  }
  if (angle === 'quick_touch') {
    return name
      ? `接下来听${artist ? `${artist} 的` : ''}《${name}》，把注意力留给它的旋律线条。`
      : '把耳朵留给这首歌的旋律与空间感。';
  }
  return name
    ? `接下来听${artist ? `${artist} 的` : ''}《${name}》，留意一下这首歌里器乐层次与人声质感的细腻配合。`
    : '接下来这首歌的配器层次很耐听，慢慢把细节铺开。';
}

function buildFallbackStinger({ host, time, weather, contextKind, settings = {}, isEn = false }) {
  const radioName = String(settings?.radioName || 'ChrisFM').trim() || 'ChrisFM';
  const hostName = host?.name || radioName;
  const city = String(weather?.city || settings?.city || '').trim();
  const skyLabel = String(weather?.skyconLabel || '').trim();

  if (isEn) {
    if (contextKind === 'hourly') {
      return `It is ${time?.timeStr || 'the top of the hour'} on ${radioName}${city ? ` in ${city}` : ''}, keeping the frequency steady.`;
    }
    if (contextKind === 'feature_open') {
      return `Welcome to a special session on ${radioName}, ${hostName} with you${city ? ` from ${city}` : ''}.`;
    }
    if (contextKind === 'transition') {
      return skyLabel && city
        ? `${city} sits under ${skyLabel.toLowerCase()} skies as the dial keeps rolling.`
        : `Keeping the ${time?.slotEn?.toLowerCase() || 'late'} shift steady here on ${radioName}.`;
    }
    return `You are tuned to ${radioName}, ${hostName} on the mic for the ${time?.slotEn?.toLowerCase() || 'evening'} shift.`;
  }

  if (contextKind === 'hourly') {
    return `现在是 ${time?.timeStr || '整点'}，这里是 ${radioName}，频率依然稳稳亮着。`;
  }
  if (contextKind === 'feature_open') {
    return `这里是 ${radioName}，我是${hostName}，这一段留给一场完整的音乐特辑。`;
  }
  if (contextKind === 'transition') {
    return skyLabel && city
      ? `${city}此刻是${skyLabel}，继续留在 ${radioName} 的频率里。`
      : `${time?.slot || '此刻'}的频段刚好松弛，继续听歌。`;
  }
  return `这里是 ${radioName}，我是${hostName}，欢迎接入此刻的电台频率。`;
}

async function generateEvergreenTrackLiner({
  track,
  angle = 'arrangement',
  host,
  artistBioSummary = '',
  trackTag = null,
  musicologyCard = null,
  settings = {},
  priority = 'background',
  callModel = callAgy,
} = {}) {
  const activeHost = resolveActiveHost({ host, settings });
  const isEn = activeHost.language === 'en';
  const safeAngle = VALID_EVERGREEN_ANGLES.has(angle) ? angle : 'arrangement';
  const segmentType = safeAngle === 'quick_touch' ? 'quick_touch' : 'track_story';
  const maxParts = safeAngle === 'quick_touch' ? 1 : 2;
  const radioName = String(settings?.radioName || 'ChrisFM').trim() || 'ChrisFM';

  const trackName = String(track?.name || '未知曲目').trim();
  const trackArtist = String(track?.artist || '').trim();
  const trackAlbum = String(track?.album || '').trim();
  const pubTs = state.toFiniteOrNull(track?.publishTime);
  const pubYear = pubTs !== null && pubTs > 0 ? new Date(pubTs).getFullYear() : null;
  const validYear = pubYear && pubYear >= 1920 && pubYear <= 2035 ? String(pubYear) : '';
  const tagLine = formatTrackTagCompact(trackTag);
  const bioSnippet = String(artistBioSummary || '').replace(/\s+/g, ' ').trim().slice(0, 260);
  const musicologySnippet = formatMusicologyInput(musicologyCard, { maxChars: 240, isEn });

  const angleSpecZh = {
    arrangement:
      '【视角：编曲与声音质感 (arrangement)】聚焦器乐音色、鼓点节奏、和声空间、人声质感或制作细节；长度严格 40~75 个中文字符（1~2 句）。',
    lore:
      '【视角：背景与创作花絮 (lore)】聚焦乐队/专辑坐标、唱片气质或下方提供的真实资料花絮（严禁编造年份或虚假八卦）；长度严格 50~85 个中文字符（1~2 句）。',
    quick_touch:
      '【视角：一句话轻触 (quick_touch)】极简点睛，仅用 1 句轻巧口播引出这首歌的氛围与名字；长度严格 20~42 个中文字符（严格 1 句）。',
  };

  const angleSpecEn = {
    arrangement:
      '[Angle: arrangement] Focus on instrumentation, drum pocket, reverb space, harmonic texture, or vocal delivery; strictly 28-55 English words (1-2 sentences).',
    lore:
      '[Angle: lore] Focus on band/album lineage or factual studio background strictly from provided notes (never invent years or rumors); strictly 34-65 English words (1-2 sentences).',
    quick_touch:
      '[Angle: quick_touch] One effortless, understated sentence introducing the track vibe; strictly 14-28 English words (strictly 1 sentence).',
  };

  const trackLines = [
    `曲目：${trackName}${trackArtist ? ` - ${trackArtist}` : ''}`,
    trackAlbum ? `专辑：${trackAlbum}` : '',
    validYear ? `发行年份：${validYear}` : '',
    track?.isDiscovery ? '属性：曲库外新发现（可自然一笔带过，严禁说「为您推荐」）' : '',
    tagLine ? `声音特征：${tagLine}` : '',
    musicologySnippet ? `乐评资料卡（仅作事实依据，勿照搬）：${musicologySnippet}` : '',
    bioSnippet && !musicologySnippet ? `艺人参考档案（仅作事实依据，勿照搬）：${bioSnippet}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const prompt = isEn
    ? `You are ${activeHost.name} on ${radioName} (${activeHost.desc}). Write a reusable, evergreen spoken track intro in natural close-mic English.
${angleSpecEn[safeAngle]}

Track Info:
${trackLines}

Hard Rules (MUST obey):
1. NEVER mention live clock times, dates, greetings, weekdays, or relative time words (no morning/afternoon/evening/night greetings, tonight, today, yesterday, tomorrow, right now, Monday-Sunday, am/pm/o'clock).
2. NEVER mention live outdoor weather, rain outside, window sky, temperature, humidity, or sunset countdowns.
3. NEVER reference a previous track (no "that last track", "just finished", "coming off that last one"). The intro MUST stand cleanly on its own as an independent opening line.
4. No Markdown, numbering, emojis, or robotic clichés ("recommended for you", "fades gently into").

Return strict JSON only:
{
  "segmentTitle": "2-4 word title",
  "segmentType": "${segmentType}",
  "parts": ${maxParts === 1 ? '["Single complete sentence."]' : '["Sentence 1.", "Optional sentence 2."]'},
  "say": "Full spoken intro matching parts"
}`
    : `你是 ${radioName} 主播「${activeHost.name}」（${activeHost.desc}），请用自然克制、贴耳的中文电台口吻写一段可长期复用的单曲介绍（外文歌名与艺人保留原名）。
${angleSpecZh[safeAngle]}

曲目信息：
${trackLines}

硬性纪律（必须严格遵守）：
1. 严禁出现任何实时时间、问候、星期或钟点词（禁止早安、晚上好、晚安、今晚、今天、此刻、这会儿、周一至周日、周末、几点整/半等）。
2. 严禁出现任何窗外实时天气、气温、雨雪、阴晴或日落词（禁止窗外、下雨、阴天、多云、降温、微凉、晚霞等实时气象描述）。
3. 严禁回溯上一首歌（禁止上一首、刚才那首、刚听完、顺着上一首等），必须可以完全独立开头。
4. 严禁 Markdown、编号、Emoji、鸡汤或 AI 套话（禁止「为您推荐」「慢慢退/滑进/接住」）。

只输出严格合法的 JSON，不要输出任何额外文字：
{
  "segmentTitle": "2-5词短标题",
  "segmentType": "${segmentType}",
  "parts": ${maxParts === 1 ? '["单句完整单曲轻触。"]' : '["第一句自然引入与声音细节。", "可选第二句延展。"]'},
  "say": "完整口播词"
}`;

  const raw = await invokeModel(callModel, prompt, { tier: 'fast', effort: 'low', priority });
  const parsed = extractJson(raw);
  const rawSay = cleanSpokenText(parsed.say || parsed.text || '');
  let parts = [];
  if (Array.isArray(parsed.parts) && parsed.parts.length) {
    parts = parsed.parts.map((p) => cleanSpokenText(p)).filter(Boolean);
  }
  if (!parts.length && rawSay) {
    parts = splitSpeechParts(rawSay, { maxParts });
  }
  if (parts.length > maxParts) {
    parts = splitSpeechParts(joinSpeechParts(parts, isEn), { maxParts });
  }
  if (safeAngle === 'quick_touch' && parts.length > 1) {
    parts = [joinSpeechParts(parts, isEn)];
  }
  if (!parts.length) {
    const fallback = buildFallbackEvergreenLiner(track, safeAngle, isEn);
    parts = [fallback];
  }

  const say = joinSpeechParts(parts, isEn) || rawSay;
  const segmentTitle =
    cleanSpokenText(parsed.segmentTitle || parsed.title || '') ||
    (trackName ? trackName.slice(0, 18) : isEn ? 'Track Note' : '单曲札记');

  return {
    segmentTitle,
    segmentType,
    angle: safeAngle,
    parts,
    say,
    hostId: activeHost.id,
    hostName: activeHost.name,
  };
}

async function generateTimeWeatherStinger({
  host,
  time = null,
  weather = null,
  contextKind = 'opening',
  settings = {},
  existingVariants = [],
  activeUserScene = '',
  priority = 'background',
  callModel = callAgy,
} = {}) {
  const activeHost = resolveActiveHost({ host, settings });
  const isEn = activeHost.language === 'en';
  const safeKind = VALID_STINGER_CONTEXT_KINDS.has(contextKind) ? contextKind : 'opening';
  const timeCtx = time && typeof time === 'object' ? time : getTimeContext();
  const radioName = String(settings?.radioName || 'ChrisFM').trim() || 'ChrisFM';
  const userCallName = String(settings?.userCallName || '').trim();
  const city = String(weather?.city || settings?.city || '').trim();

  const weatherSummary = weather
    ? weather.radioBrief ||
      [
        city ? `城市：${city}` : '',
        weather.skyconLabel || weather.skycon ? `天气：${weather.skyconLabel || weather.skycon}` : '',
        weather.temperature !== undefined && weather.temperature !== null ? `${weather.temperature}°C` : '',
        weather.hourlyRainHint ? `降水提示：${weather.hourlyRainHint}` : '',
      ]
        .filter(Boolean)
        .join('，')
    : city
      ? `城市：${city}（暂无实时天气数据，严禁编造天气）`
      : '暂无实时天气数据，严禁编造天气';

  const existingList = Array.isArray(existingVariants)
    ? existingVariants.map((v) => cleanSpokenText(v)).filter(Boolean).slice(0, 4)
    : [];

  const kindGuideZh = {
    opening: `场景：电台开播首句引子（可自然带出 ${radioName} 或主播名「${activeHost.name}」与当下时段/天色），后面会紧接一首单曲介绍。`,
    transition: '场景：曲间轻巧的时间/天气引子（不提任何歌名，轻点当下天色或时段氛围，后面会紧接下一首单曲介绍）。',
    feature_open: `场景：乐队/专辑特辑开场前的 1 句实时时段/天气引子（不提任何具体乐队名或歌名，后面会紧接特辑首章正文）。`,
    hourly: `场景：整点报时引子（自然报出此刻时间 ${timeCtx.timeStr} 与时段/天色或细微天气感，不换歌）。`,
  };

  const kindGuideEn = {
    opening: `Context: Opening line for ${radioName} (you may casually mention ${radioName} or ${activeHost.name} plus the current mood/time); a standalone song intro follows right after.`,
    transition:
      'Context: Brief between-track time/weather atmospheric cue (never mention any song/artist name); a standalone song intro follows right after.',
    feature_open:
      'Context: Brief live time/weather opener right before an artist/album special begins (never mention any specific artist/album/song name).',
    hourly: `Context: Top-of-the-hour station ID noting ${timeCtx.timeStr} (${timeCtx.slotEn}) and subtle sky/weather mood without introducing a new song.`,
  };

  const liveSceneClean = cleanSpokenText(activeUserScene || '').slice(0, 80);

  const prompt = isEn
    ? `You are ${activeHost.name} on ${radioName} (${activeHost.desc}). Write a crisp, natural 1-sentence time/weather stinger in close-mic English.
${kindGuideEn[safeKind]}
Current Clock: ${timeCtx.dayOfWeekEn} ${timeCtx.timeStr} · ${timeCtx.slotEn}
Weather Context: ${weatherSummary}${userCallName ? `\nListener Name (optional): ${userCallName}` : ''}${
        liveSceneClean ? `\nListener Live Scene (MUST honor, never contradict): ${liveSceneClean}` : ''
      }${
        existingList.length
          ? `\nAlready used variants (MUST use fresh wording & imagery, never repeat):\n${existingList.map((v) => `- ${v}`).join('\n')}`
          : ''
      }

Hard Rules:
1. Strictly 1 complete sentence, 12-24 English words, ending cleanly with a period (never leave an incomplete half-sentence or trailing colon).
2. Never mention any specific song, album, or artist name.
3. No Markdown, emojis, or weather-forecaster number dumping.
4. NEVER assume the listener is driving, behind the wheel, commuting home, or sitting alone unless explicitly stated in Listener Live Scene above; stick to the clock, sky, weather air, and quiet radio companionship.

Return strict JSON only:
{
  "segmentTitle": "2-4 word title",
  "text": "Exactly one complete sentence ending with a period."
}`
    : `你是 ${radioName} 主播「${activeHost.name}」（${activeHost.desc}），请用自然克制、贴耳的中文电台口吻写一句简短的时间/天气引子。
${kindGuideZh[safeKind]}
当前现场时间：${timeCtx.dayOfWeek} ${timeCtx.timeStr} · ${timeCtx.slot}
天气信息：${weatherSummary}${userCallName ? `\n听众称呼（可选，不必强求）：${userCallName}` : ''}${
        liveSceneClean ? `\n听众当下实时场景（务必贴合，绝不自相矛盾）：${liveSceneClean}` : ''
      }${
        existingList.length
          ? `\n已有引子变体（必须换全新句式与意象，绝不雷同）：\n${existingList.map((v) => `- ${v}`).join('\n')}`
          : ''
      }

硬性纪律：
1. 严格 1 句话，长度 15~32 个中文字符，必须以完整句号「。」收束，绝不留未尽半句或冒号。
2. 严禁提及任何具体歌名、专辑名或歌手名。
3. 严禁 Markdown、Emoji、编号或气象播报员式报数字。
4. 严禁擅自臆测听众此刻正在开车、夜驾、关车窗、通勤路上、刚下班、独处或在家；除非上方明确提供了听众当下实时场景，否则只写当下天色、时间、空气感或电台陪伴本身。

只输出严格合法的 JSON，不要输出任何额外文字：
{
  "segmentTitle": "2-5词短标题",
  "text": "严格一句以句号结尾的简短引子。"
}`;

  const raw = await invokeModel(callModel, prompt, { tier: 'fast', effort: 'low', priority });
  const parsed = extractJson(raw);
  const rawText = cleanSpokenText(
    parsed.text || parsed.say || (Array.isArray(parsed.parts) ? parsed.parts[0] : '') || ''
  );
  const finalText = ensureTerminalPunctuation(
    rawText || buildFallbackStinger({ host: activeHost, time: timeCtx, weather, contextKind: safeKind, settings, isEn }),
    isEn
  );
  const fallbackTitleKind =
    safeKind === 'hourly' ? 'station_id' : safeKind === 'opening' ? 'cold_open' : 'quick_touch';
  const segmentTitle =
    cleanSpokenText(parsed.segmentTitle || parsed.title || '') ||
    defaultSegmentTitle(timeCtx, isEn, fallbackTitleKind);

  return {
    text: finalText,
    segmentTitle,
    contextKind: safeKind,
    hostId: activeHost.id,
    hostName: activeHost.name,
  };
}

async function rewriteEvergreenLiner({
  draftText,
  violations = [],
  track = null,
  host,
  forbidPrevTrack = true,
  priority = 'background',
  callModel = callAgy,
} = {}) {
  const activeHost = resolveActiveHost({ host });
  const isEn = activeHost.language === 'en';
  const draftStr = Array.isArray(draftText)
    ? joinSpeechParts(
        draftText.map((item) => cleanSpokenText(typeof item === 'string' ? item : item?.text || '')).filter(Boolean),
        isEn
      )
    : cleanSpokenText(draftText || '');

  const violationList = (Array.isArray(violations) ? violations : [])
    .map((v) => (typeof v === 'string' ? v : `${v?.type || 'dynamic'}: ${v?.match || ''}`))
    .filter(Boolean)
    .join(isEn ? ', ' : '、');

  const trackLine = track?.name
    ? `${track.name}${track.artist ? ` - ${track.artist}` : ''}${track.album ? ` (${track.album})` : ''}`
    : '';

  const prompt = isEn
    ? `You are ${activeHost.name}. Clean up the following radio liner so it becomes 100% evergreen and reusable at any time of day or weather.
${trackLine ? `Track: ${trackLine}\n` : ''}Original Draft: ${draftStr}
Forbidden dynamic phrases detected: ${violationList || 'time/weather/previous-track reference'}

Rules:
- Keep the musical observation, song/artist/album names, and similar concise length.
- Completely remove all live clock/date/greeting/weekday words and outdoor weather words${
        forbidPrevTrack ? ', and remove any reference to a previous song' : ''
      }.
- Return strict JSON only:
{
  "parts": ["Cleaned sentence 1.", "Optional sentence 2."],
  "say": "Cleaned full text."
}`
    : `你是电台主播「${activeHost.name}」。请对下面这段单曲介绍做一次定向清洗重写，使其可脱离具体时间与天气长期复用。
${trackLine ? `曲目：${trackLine}\n` : ''}原稿：${draftStr}
检测到的违规动态词：${violationList || '实时时间/天气/前曲衔接词'}

要求：
- 保留原稿的音乐观察、歌名/歌手/专辑名及相近字数。
- 彻底删除所有实时时间、问候、星期、钟点、窗外天气描述${
        forbidPrevTrack ? '以及任何回溯上一首歌的衔接词' : ''
      }，使文案能独立自然开头。
- 只输出严格合法的 JSON，不要输出任何额外文字：
{
  "parts": ["清洗后的第一句。", "可选第二句。"],
  "say": "清洗后的完整口播词。"
}`;

  const raw = await invokeModel(callModel, prompt, { tier: 'fast', effort: 'low', priority });
  const parsed = extractJson(raw);
  const rawSay = cleanSpokenText(parsed.say || parsed.text || '');
  let parts = [];
  if (Array.isArray(parsed.parts) && parsed.parts.length) {
    parts = parsed.parts.map((p) => cleanSpokenText(p)).filter(Boolean);
  }
  if (!parts.length && rawSay) {
    parts = splitSpeechParts(rawSay, { maxParts: 2 });
  }
  if (parts.length > 2) {
    parts = splitSpeechParts(joinSpeechParts(parts, isEn), { maxParts: 2 });
  }
  const say = joinSpeechParts(parts, isEn) || rawSay;

  return {
    parts,
    say,
    hostId: activeHost.id,
    hostName: activeHost.name,
  };
}

function estimateSpeechDurationSec(textOrParts, optsOrIsEn = {}) {
  const opts =
    typeof optsOrIsEn === 'boolean'
      ? { isEn: optsOrIsEn }
      : optsOrIsEn && typeof optsOrIsEn === 'object'
        ? optsOrIsEn
        : {};
  const text = (Array.isArray(textOrParts)
    ? textOrParts
        .map((p) => (typeof p === 'string' ? p : String(p?.text || '').trim()))
        .filter(Boolean)
        .join(' ')
    : String(textOrParts || '')
  ).trim();
  const minSec = state.toFiniteOrNull(opts.minSec);
  const maxSec = state.toFiniteOrNull(opts.maxSec);
  if (!text) {
    return Math.max(0, minSec !== null ? minSec : 0);
  }
  const cjkCount = (text.match(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g) || []).length;
  const latinWordsList = text.match(/[A-Za-z]+(?:'[A-Za-z]+)*/g) || [];
  const latinWords = latinWordsList.length;
  const isEn =
    typeof opts.isEn === 'boolean'
      ? opts.isEn
      : (cjkCount === 0 && latinWords >= 2) || latinWords > cjkCount * 2;
  let sec;
  if (isEn) {
    const words = (text.match(/[A-Za-z0-9]+(?:'[A-Za-z0-9]+)*/g) || []).length || Math.ceil(text.length / 5);
    sec = Math.ceil(words / 2.6);
  } else {
    sec = Math.ceil(text.length / 4.2);
  }
  if (minSec !== null) sec = Math.max(minSec, sec);
  if (maxSec !== null) sec = Math.min(maxSec, sec);
  return sec;
}

module.exports = {
  MAX_ARGV_PROMPT_CHARS,
  MAX_AGY_OUTPUT_BYTES,
  callAgy,
  invokeModel,
  shutdownAgy,
  setAgyMaxConcurrency,
  getAgyConcurrencyState,
  extractJson,
  repairJsonText,
  assembleBudgetedPrompt,
  trimTasteBySections,
  selectRelevantRoutines,
  selectRelevantMoodRules,
  stripDuplicateStationHeader,
  buildTimeContextForSlot,
  stripShortHorizonWeather,
  PERSONA_PROMPTS,
  PERSONA_DOC_PATH,
  loadPersonaDoc,
  resolvePersonaId,
  resolveActiveHost,
  isEnglishPersona,
  estimateSpeechDurationSec,
  cleanSpokenText,
  joinSpeechParts,
  normalizeParts,
  normalizeSegueStyle,
  stripAnchorSection,
  buildSharedContext,
  defaultSegmentTitle,
  analyzeRecentPacing,
  pickBridgeAngle,
  pickRandomLoreCue,
  buildFeatureContinuityBlock,
  DEFAULT_MOOD_QUADS,
  normalizeMoodQuads,
  describeMoodCoord,
  getTimeContext,
  distillTaste,
  generatePlanSlot,
  generateDailyPlan,
  openStation,
  chatWithDJ,
  generateTransition,
  generateBridge,
  retuneByMood,
  generateRefill,
  generateHourlyCheck,
  generateEvergreenTrackLiner,
  generateTimeWeatherStinger,
  rewriteEvergreenLiner,
  formatTrackTagCompact,
};
