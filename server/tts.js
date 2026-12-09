const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { TTS_DIR } = require('./state');
const hosts = require('./hosts');

const REPO_ENV_PATH = path.join(__dirname, '..', '.env');
const VOLCENGINE_ENDPOINT = 'https://openspeech.bytedance.com/api/v3/tts/unidirectional';

const VOICE_PRESETS = hosts.HOSTS;

const CALLER_VOICES = {
  zh: {
    id: 'caller_zh',
    label: '听众来电 · 中文',
    speaker: 'zh_male_taocheng_uranus_bigtts',
    speechRate: 4,
    language: 'zh',
    stylePrompt:
      '用自然日常、轻松真诚的年轻听众语音来电口吻说话，像深夜打进音乐电台热线点歌或聊两句，语速略微轻快自然，绝不要播音腔或念稿感。',
  },
  en: {
    id: 'caller_en',
    label: 'Listener Call-in · EN',
    speaker: 'en_male_tim_uranus_bigtts',
    speechRate: 8,
    language: 'en',
    stylePrompt:
      'Speak like a casual, friendly radio listener calling into a late-night FM hotline over the phone in everyday conversational English, slightly brisk and spontaneous, never sounding like a polished radio host.',
  },
};

const inFlight = new Map();

function getPreset(personaId = 'luyunzhou') {
  return hosts.getHost(personaId);
}

function listVoicePresets() {
  return hosts.HOST_LIST;
}

function readKeyFromEnvFile(filePath, keyName) {
  if (!filePath || !fs.existsSync(filePath)) return '';
  try {
    const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      if (trimmed.startsWith(`${keyName}=`)) {
        return trimmed.slice(keyName.length + 1).trim().replace(/^['"]|['"]$/g, '');
      }
    }
  } catch {
    return '';
  }
  return '';
}

function getDoubaoApiKey() {
  if (process.env.DOUBAO_API_KEY) return process.env.DOUBAO_API_KEY.trim();
  const candidates = [process.env.CHRISFM_ENV_PATH, REPO_ENV_PATH].filter(Boolean);
  for (const candidate of candidates) {
    const val = readKeyFromEnvFile(candidate, 'DOUBAO_API_KEY');
    if (val) return val;
  }
  return '';
}

function extractJsonObjects(raw) {
  const objects = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0 && start !== -1) {
        objects.push(raw.slice(start, i + 1));
        start = -1;
      }
    }
  }

  return objects;
}

function containsCjk(str) {
  return /[\u3400-\u9fff]/.test(str);
}

function joinPair(a, b) {
  if (!a) return b;
  if (!b) return a;
  const endsWithCjkOrPunct = /[\u3400-\u9fff。！？；，、…]$/.test(a);
  const startsWithCjk = /^[\u3400-\u9fff]/.test(b);
  if (endsWithCjkOrPunct && startsWithCjk) return `${a}${b}`;
  if (/[。！？…]$/.test(a) && startsWithCjk) return `${a}${b}`;
  return `${a} ${b}`;
}

function isTinyFragment(segment) {
  const trimmed = String(segment || '').trim();
  if (!trimmed) return true;
  const core = trimmed.replace(/[\s.,!?;:'"“”‘’()（）【】[\]—\-…，。！？、；：·~]/g, '');
  if (!core) return true;
  if (containsCjk(core)) {
    return core.length < 6;
  }
  const words = trimmed.split(/\s+/).filter(Boolean);
  return core.length < 14 || words.length < 3;
}

function splitLongClause(segment) {
  const text = String(segment || '').trim();
  const isZh = containsCjk(text);
  const threshold = isZh ? 68 : 175;
  if (text.length <= threshold) return [text];

  // Try ellipsis split first
  const ellipsisParts = text
    .split(/(?<=……|\.\.\.)\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (ellipsisParts.length > 1) {
    return ellipsisParts;
  }

  // Fallback: split near the midpoint on semicolon or comma
  const mid = Math.floor(text.length / 2);
  let bestIdx = -1;
  let bestDist = Infinity;
  const re = isZh ? /[；，]/g : /[;,]\s+/g;
  let match;
  while ((match = re.exec(text)) !== null) {
    const cut = match.index + match[0].length;
    if (cut < 12 || text.length - cut < 12) continue;
    const dist = Math.abs(cut - mid);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = cut;
    }
  }
  if (bestIdx !== -1) {
    return [text.slice(0, bestIdx).trim(), text.slice(bestIdx).trim()].filter(Boolean);
  }
  return [text];
}

function splitSpeechParts(text, { maxParts = 5 } = {}) {
  const raw = String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .trim();
  if (!raw) return [];

  // Protect decimals, common abbreviations, and ellipses before sentence splitting
  const tokens = [];
  const protect = (str, regex) =>
    str.replace(regex, (m) => {
      const idx = tokens.length;
      tokens.push(m);
      return `__TOK${idx}__`;
    });

  let safe = raw;
  safe = protect(safe, /\b(?:a\.m\.|p\.m\.|U\.S\.|U\.K\.|e\.g\.|i\.e\.)/gi);
  safe = protect(safe, /\b(?:Mr|Mrs|Ms|Dr|St|Jr|Sr|Prof|No|vs)\./g);
  safe = protect(safe, /\d+\.\d+/g);
  safe = protect(safe, /\.{3,}/g);

  const restore = (str) => str.replace(/__TOK(\d+)__/g, (_m, i) => tokens[Number(i)] || '');

  // Split by explicit lines first, then by sentence-ending punctuation
  const lines = safe
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean);

  const rawSegments = [];
  for (const line of lines) {
    // Match Chinese terminal punctuation (。！？) or English terminal punctuation (.!?) followed by space/end
    const matches = line.match(/[^。！？.!?]+(?:[。！？]+["”’」』）)]*|[.!?]+["”’)\]]*(?=\s+|$))?|[^。！？.!?]+$/g);
    if (!matches) {
      rawSegments.push(restore(line).trim());
      continue;
    }
    let buf = '';
    for (const chunk of matches) {
      const piece = chunk.trim();
      if (!piece) continue;
      buf = buf ? `${buf} ${piece}` : piece;
      const endsBoundary =
        /[。！？]["”’」』）)]*$/.test(piece) || /[.!?]["”’)\]]*$/.test(piece);
      if (endsBoundary) {
        rawSegments.push(restore(buf).trim());
        buf = '';
      }
    }
    if (buf.trim()) {
      rawSegments.push(restore(buf).trim());
    }
  }

  // Expand overly long run-on sentences cleanly
  let parts = [];
  for (const seg of rawSegments) {
    if (!seg) continue;
    parts.push(...splitLongClause(seg));
  }

  // Merge tiny fragments (e.g., 2-char Chinese or 1-word English stubs) into neighbors
  let merged = [];
  for (let i = 0; i < parts.length; i++) {
    const cur = parts[i];
    if (isTinyFragment(cur)) {
      if (merged.length > 0) {
        merged[merged.length - 1] = joinPair(merged[merged.length - 1], cur);
      } else if (i + 1 < parts.length) {
        parts[i + 1] = joinPair(cur, parts[i + 1]);
      } else {
        merged.push(cur);
      }
    } else {
      merged.push(cur);
    }
  }

  // Second check: if final element is still tiny and there are multiple parts, merge backward
  while (merged.length > 1 && isTinyFragment(merged[merged.length - 1])) {
    const tail = merged.pop();
    merged[merged.length - 1] = joinPair(merged[merged.length - 1], tail);
  }

  // Cap total breath units to maxParts (default 5) by merging shortest adjacent pairs
  const cap = Math.max(1, Number(maxParts) || 5);
  while (merged.length > cap) {
    let bestIdx = 0;
    let bestLen = Infinity;
    for (let i = 0; i < merged.length - 1; i++) {
      const combined = merged[i].length + merged[i + 1].length;
      if (combined < bestLen) {
        bestLen = combined;
        bestIdx = i;
      }
    }
    merged.splice(bestIdx, 2, joinPair(merged[bestIdx], merged[bestIdx + 1]));
  }

  return merged.filter(Boolean);
}

async function requestDoubaoAudio({ apiKey, cleanText, speaker, speechRate, additions, resourceId, timeoutMs = 15000 }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(3000, Number(timeoutMs) || 15000));
  let raw = '';
  try {
    const res = await fetch(VOLCENGINE_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Api-Key': apiKey,
        'X-Api-Resource-Id': resourceId,
      },
      body: JSON.stringify({
        user: { uid: 'chrisfm-dj' },
        req_params: {
          text: cleanText,
          speaker,
          audio_params: {
            format: 'mp3',
            sample_rate: 24000,
            speech_rate: speechRate,
          },
          additions: JSON.stringify(additions),
        },
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`豆包语音合成失败: HTTP ${res.status}${errText ? ` (${errText.slice(0, 160)})` : ''}`);
    }

    raw = await res.text();
  } finally {
    clearTimeout(timer);
  }
  const jsonFrames = extractJsonObjects(raw);
  const chunks = [];
  let lastError = null;

  for (const frame of jsonFrames) {
    try {
      const obj = JSON.parse(frame);
      const code = Number(obj.code);
      if (Number.isFinite(code) && code !== 0 && code !== 20000000) {
        lastError = `豆包语音返回错误 (${code}): ${obj.message || '未知错误'}`;
      }
      if (obj.data) {
        chunks.push(Buffer.from(obj.data, 'base64'));
      }
    } catch {
      // ignore malformed frames
    }
  }

  if (!chunks.length) {
    throw new Error(lastError || '豆包语音未返回有效音频流');
  }

  return Buffer.concat(chunks);
}

async function synthesizeCore({
  cachePrefix,
  cleanText,
  speaker,
  speechRate,
  stylePrompt,
  language,
  voiceLabel,
  personaId,
  resourceId,
}) {
  if (!cleanText) return null;

  const isEn = language === 'en' || language === 'bilingual';
  const hash = crypto
    .createHash('md5')
    .update(
      `${cachePrefix}:${speaker}:${speechRate}:${isEn ? 'en' : 'zh'}:${stylePrompt}:${cleanText}`
    )
    .digest('hex')
    .slice(0, 16);
  const fileName = `${hash}.mp3`;
  const filePath = path.join(TTS_DIR, fileName);

  if (fs.existsSync(filePath) && fs.statSync(filePath).size > 500) {
    return {
      url: `/api/tts/${fileName}`,
      voice: voiceLabel,
      persona: personaId,
      speaker,
      cached: true,
    };
  }

  const apiKey = getDoubaoApiKey();
  if (!apiKey) return null;

  if (inFlight.has(hash)) {
    return inFlight.get(hash);
  }

  const work = (async () => {
    const additions = {
      disable_markdown_filter: true,
      context_texts: [stylePrompt],
      ...(isEn ? { enable_language_detector: true } : { explicit_language: 'zh-cn' }),
    };

    const primaryResource =
      resourceId || (speaker.startsWith('S_') ? 'seed-icl-2.0' : 'seed-tts-2.0');

    let audioBuffer;
    try {
      audioBuffer = await requestDoubaoAudio({
        apiKey,
        cleanText,
        speaker,
        speechRate,
        additions,
        resourceId: primaryResource,
      });
    } catch (err) {
      if (speaker.startsWith('S_') && primaryResource !== 'seed-tts-2.0') {
        audioBuffer = await requestDoubaoAudio({
          apiKey,
          cleanText,
          speaker,
          speechRate,
          additions,
          resourceId: 'seed-tts-2.0',
        });
      } else {
        throw err;
      }
    }

    fs.mkdirSync(TTS_DIR, { recursive: true });
    const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmpPath, audioBuffer);
    fs.renameSync(tmpPath, filePath);

    return {
      url: `/api/tts/${fileName}`,
      voice: voiceLabel,
      persona: personaId,
      speaker,
      cached: false,
    };
  })();

  inFlight.set(hash, work);
  try {
    return await work;
  } finally {
    inFlight.delete(hash);
  }
}

async function synthesize(text, personaId = 'luyunzhou', options = {}) {
  const cleanText = String(text || '').trim();
  if (!cleanText) return null;

  const preset = getPreset(personaId);
  const customSpeaker = typeof options.customSpeaker === 'string' ? options.customSpeaker.trim() : '';
  const effectiveSpeaker = customSpeaker || preset.speaker;
  const effectiveSpeechRate = Number.isFinite(Number(options.speechRate))
    ? Number(options.speechRate)
    : preset.speechRate;
  const effectiveStyle =
    typeof options.stylePrompt === 'string' && options.stylePrompt.trim()
      ? options.stylePrompt.trim()
      : preset.stylePrompt;

  const voiceLabel = customSpeaker ? `${preset.shortLabel} · 自定义音色` : preset.label;

  return synthesizeCore({
    cachePrefix: preset.id,
    cleanText,
    speaker: effectiveSpeaker,
    speechRate: effectiveSpeechRate,
    stylePrompt: effectiveStyle,
    language: preset.language,
    voiceLabel,
    personaId: preset.id,
    resourceId: options.resourceId,
  });
}

async function synthesizeParts(partsOrText, hostId = 'luyunzhou', opts = {}) {
  const host = getPreset(hostId);
  let partTexts = [];
  if (Array.isArray(partsOrText)) {
    const cleaned = partsOrText.map((p) => String(p || '').trim()).filter(Boolean);
    partTexts = cleaned.length === 1 ? splitSpeechParts(cleaned[0]) : cleaned;
  } else {
    partTexts = splitSpeechParts(partsOrText);
  }

  if (!partTexts.length) return [];

  const ttsEnabled = opts.ttsEnabled !== false;
  const customSpeaker = typeof opts.customSpeaker === 'string' ? opts.customSpeaker.trim() : '';
  const defaultVoiceLabel = customSpeaker ? `${host.shortLabel} · 自定义音色` : host.label;

  if (!ttsEnabled || !getDoubaoApiKey()) {
    return partTexts.map((text) => ({
      text,
      ttsUrl: '',
      voice: defaultVoiceLabel,
      hostId: host.id,
      hostName: host.name,
    }));
  }

  const concurrency = Math.max(1, Math.min(3, Number(opts.concurrency) || 2));
  const results = new Array(partTexts.length);
  let cursor = 0;

  async function worker() {
    while (cursor < partTexts.length) {
      const idx = cursor++;
      const text = partTexts[idx];
      let synth = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          synth = await synthesize(text, host.id, opts);
          break;
        } catch (err) {
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, 400));
          } else {
            console.warn(`[ChrisFM TTS] 分段合成失败 (${host.id}): ${err?.message || err}`);
            synth = null;
          }
        }
      }
      results[idx] = {
        text,
        ttsUrl: synth?.url || '',
        voice: synth?.voice || defaultVoiceLabel,
        hostId: host.id,
        hostName: host.name,
      };
    }
  }

  const workers = [];
  for (let i = 0; i < Math.min(concurrency, partTexts.length); i++) {
    workers.push(worker());
  }
  await Promise.all(workers);
  return results;
}

async function synthesizeCaller(text, djLanguage = 'zh', options = {}) {
  const cleanText = String(text || '').trim();
  if (!cleanText) return null;

  const lang = hosts.normalizeLanguage(djLanguage);
  const profile = CALLER_VOICES[lang] || CALLER_VOICES.zh;
  const res = await synthesizeCore({
    cachePrefix: profile.id,
    cleanText,
    speaker: options.speaker || profile.speaker,
    speechRate: Number.isFinite(Number(options.speechRate))
      ? Number(options.speechRate)
      : profile.speechRate,
    stylePrompt: options.stylePrompt || profile.stylePrompt,
    language: profile.language,
    voiceLabel: profile.label,
    personaId: profile.id,
    resourceId: options.resourceId,
  });

  if (!res) return null;
  return {
    ...res,
    language: lang,
    text: cleanText,
  };
}

module.exports = {
  VOICE_PRESETS,
  CALLER_VOICES,
  getPreset,
  listVoicePresets,
  extractJsonObjects,
  splitSpeechParts,
  synthesize,
  synthesizeParts,
  synthesizeCaller,
  hasApiKey: () => Boolean(getDoubaoApiKey()),
};
