const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { TTS_DIR, toFiniteOrNull } = require('./state');
const hosts = require('./hosts');

const REPO_ENV_PATH = path.join(__dirname, '..', '.env');
const VOLCENGINE_ENDPOINT = 'https://openspeech.bytedance.com/api/v3/tts/unidirectional';

const MIN_TTS_AUDIO_BYTES = 500;
const MAX_PART_CHARS_ZH = 95;
const MAX_PART_CHARS_EN = 220;
const MAX_TTS_FILES = 200;
const MAX_TTS_BYTES = 60 * 1024 * 1024;
const TTS_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const STALE_TMP_MS = 5 * 60 * 1000;
const ENV_CACHE_TTL_MS = 30 * 1000;
const DEFAULT_SINGLE_TIMEOUT_MS = 12000;
const DEFAULT_PARTS_BUDGET_MS = 25000;
const DEFAULT_CALLER_TIMEOUT_MS = 10000;

const FOREIGN_SCRIPT_RE =
  /[\u3040-\u309f\u30a0-\u30ff\u31f0-\u31ff\uff65-\uff9f\uac00-\ud7af\u1100-\u11ff\u3130-\u318f\u0400-\u04ff\u0370-\u03ff\u0600-\u06ff\u0e00-\u0e7f\u00c0-\u024f]/;
const MIXED_FOREIGN_PHRASE_RE =
  /[A-Za-z]{2,}\s+[A-Za-z]{2,}|[《「"][^》」"]*[A-Za-z]{3,}[^》」"]*[》」"]/;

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
const envFileKeyCache = new Map();

function getPreset(personaId = 'hean') {
  return hosts.getHost(personaId);
}

function listVoicePresets() {
  return hosts.HOST_LIST;
}

function clearEnvCache() {
  envFileKeyCache.clear();
}

function readKeyFromEnvFile(filePath, keyName) {
  if (!filePath) return '';
  const cacheKey = `${path.resolve(filePath)}::${keyName}`;
  const now = Date.now();
  const cached = envFileKeyCache.get(cacheKey);
  if (cached && now - cached.checkedAt < ENV_CACHE_TTL_MS) {
    return cached.value;
  }

  let value = '';
  if (fs.existsSync(filePath)) {
    try {
      const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        if (trimmed.startsWith(`${keyName}=`)) {
          value = trimmed.slice(keyName.length + 1).trim().replace(/^['"]|['"]$/g, '');
          break;
        }
      }
    } catch {
      value = '';
    }
  }
  envFileKeyCache.set(cacheKey, { value, checkedAt: now });
  return value;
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

function needsLanguageDetector(text, language = 'zh') {
  if (language === 'en' || language === 'bilingual') return true;
  const s = String(text || '');
  if (!s) return false;
  if (FOREIGN_SCRIPT_RE.test(s)) return true;
  if (MIXED_FOREIGN_PHRASE_RE.test(s)) return true;
  return false;
}

function resolveDeliveryProfile(params = {}) {
  return hosts.resolveDeliveryProfile(params);
}

function buildMergedContextText(stylePrompt, prevContextText = '', language = 'zh') {
  const cleanStyle = String(stylePrompt || '').trim();
  const cleanPrev = String(prevContextText || '').trim().slice(-240);
  if (cleanStyle && cleanPrev) {
    const prefix = language === 'en' ? 'Previous line context: ' : '前句语境参考：';
    return `${cleanStyle}\n${prefix}${cleanPrev}`;
  }
  return cleanStyle || cleanPrev || '';
}

function buildDoubaoAdditions({ cleanText, stylePrompt, prevContextText = '', language = 'zh' }) {
  const useDetector = needsLanguageDetector(cleanText, language);
  const mergedContext = buildMergedContextText(stylePrompt, prevContextText, language);
  return {
    disable_markdown_filter: true,
    context_texts: mergedContext ? [mergedContext] : [],
    ...(useDetector ? { enable_language_detector: true } : { explicit_language: 'zh-cn' }),
  };
}

function cleanupTtsCache({
  dir = TTS_DIR,
  protectedPath = '',
  now = Date.now(),
  maxFiles = MAX_TTS_FILES,
  maxBytes = MAX_TTS_BYTES,
  ttlMs = TTS_TTL_MS,
  cleanForeignTmp = false,
} = {}) {
  const result = { removedTmp: 0, removedExpired: 0, removedLru: 0 };
  if (!dir || !fs.existsSync(dir)) return result;

  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return result;
  }

  const protectedResolved = protectedPath ? path.resolve(protectedPath) : '';
  const entries = [];
  let totalBytes = 0;

  for (const name of names) {
    const filePath = path.join(dir, name);
    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;

    if (name.includes('.tmp')) {
      const isOwnActiveTmp = name.includes(`.tmp-${process.pid}-`) && now - stat.mtimeMs <= STALE_TMP_MS;
      if ((cleanForeignTmp && !isOwnActiveTmp) || now - stat.mtimeMs > STALE_TMP_MS) {
        try {
          fs.unlinkSync(filePath);
          result.removedTmp += 1;
        } catch {
          // ignore
        }
      }
      continue;
    }

    if (!name.endsWith('.mp3')) continue;

    const resolvedPath = path.resolve(filePath);
    const isProtected = Boolean(protectedResolved && resolvedPath === protectedResolved);

    if (!isProtected && ttlMs > 0 && now - stat.mtimeMs > ttlMs) {
      try {
        fs.unlinkSync(filePath);
        result.removedExpired += 1;
      } catch {
        // ignore
      }
      continue;
    }

    entries.push({ filePath: resolvedPath, size: stat.size, mtimeMs: stat.mtimeMs, isProtected });
    totalBytes += stat.size;
  }

  if (entries.length <= maxFiles && totalBytes <= maxBytes) {
    return result;
  }

  entries.sort((a, b) => a.mtimeMs - b.mtimeMs);

  while ((entries.length > maxFiles || totalBytes > maxBytes) && entries.length > 0) {
    const idx = entries.findIndex((e) => !e.isProtected);
    if (idx === -1) break;
    const [victim] = entries.splice(idx, 1);
    totalBytes -= victim.size;
    try {
      fs.unlinkSync(victim.filePath);
      result.removedLru += 1;
    } catch {
      // ignore locked files
    }
  }

  return result;
}

// Run startup cleanup for leftover .tmp files and expired/over-budget TTS cache files
try {
  cleanupTtsCache({ cleanForeignTmp: true });
} catch {
  // non-fatal startup cleanup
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

function findCleanFallbackCut(text, targetIdx, minSide = 12) {
  const len = text.length;
  const lo = Math.max(minSide, 1);
  const hi = Math.min(len - minSide, len - 1);
  if (hi < lo) return -1;

  // Prefer whitespace boundary nearest targetIdx
  let bestSpace = -1;
  let bestDist = Infinity;
  for (let i = lo; i <= hi; i++) {
    if (/\s/.test(text[i])) {
      const dist = Math.abs(i - targetIdx);
      if (dist < bestDist) {
        bestDist = dist;
        bestSpace = i + 1;
      }
    }
  }
  if (bestSpace !== -1 && bestSpace >= lo && len - bestSpace >= minSide) {
    return bestSpace;
  }

  // Fallback character cut: avoid splitting inside ASCII word/number or surrogate pair
  let cut = Math.max(lo, Math.min(hi, targetIdx));
  for (let offset = 0; offset <= 12; offset++) {
    for (const cand of [cut - offset, cut + offset]) {
      if (cand < lo || cand > hi) continue;
      const prev = text.charCodeAt(cand - 1);
      const next = text.charCodeAt(cand);
      if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) continue;
      if (/[A-Za-z0-9]/.test(text[cand - 1]) && /[A-Za-z0-9]/.test(text[cand])) continue;
      return cand;
    }
  }
  return cut;
}

function splitLongClause(segment, depth = 0, opts = {}) {
  const text = String(segment || '').trim();
  if (!text) return [];
  const isZh = containsCjk(text);
  const parsedMax = toFiniteOrNull(opts?.maxPartChars);
  const threshold = parsedMax !== null && parsedMax > 0 ? Math.floor(parsedMax) : isZh ? 68 : 175;
  const hardCap = Math.max(threshold, isZh ? MAX_PART_CHARS_ZH : MAX_PART_CHARS_EN);
  if (text.length <= threshold || depth >= 6) return [text];

  // Try ellipsis split first
  const ellipsisParts = text
    .split(/(?<=……|\.\.\.)\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (ellipsisParts.length > 1) {
    const out = [];
    for (const part of ellipsisParts) {
      out.push(...splitLongClause(part, depth + 1, opts));
    }
    return out;
  }

  // Fallback: split near the midpoint on semicolon or comma (and Chinese pause mark as secondary)
  const mid = Math.floor(text.length / 2);
  const minSide = text.length > 28 ? 10 : 6;
  const regexes = isZh ? [/[；，]/g, /[、]/g] : [/[;,]\s+/g];
  for (const re of regexes) {
    let bestIdx = -1;
    let bestDist = Infinity;
    let match;
    while ((match = re.exec(text)) !== null) {
      const cut = match.index + match[0].length;
      if (cut < minSide || text.length - cut < minSide) continue;
      const dist = Math.abs(cut - mid);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = cut;
      }
    }
    if (bestIdx !== -1) {
      const left = text.slice(0, bestIdx).trim();
      const right = text.slice(bestIdx).trim();
      const out = [];
      if (left) out.push(...splitLongClause(left, depth + 1, opts));
      if (right) out.push(...splitLongClause(right, depth + 1, opts));
      if (out.length > 0) return out;
    }
  }

  // Space / safe-cap fallback when no punctuation exists
  if (text.length > hardCap || (!isZh && /\s/.test(text))) {
    const targetCut = text.length > hardCap * 2 ? mid : Math.min(mid, hardCap);
    const cut = findCleanFallbackCut(text, targetCut, minSide);
    if (cut > 0 && cut < text.length) {
      const left = text.slice(0, cut).trim();
      const right = text.slice(cut).trim();
      if (left && right) {
        return [
          ...splitLongClause(left, depth + 1, opts),
          ...splitLongClause(right, depth + 1, opts),
        ];
      }
    }
  }
  return [text];
}

function splitSpeechParts(text, { maxParts = 5, maxPartChars } = {}) {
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
  // Protect quoted titles (e.g. 《What's Going On?》, 《Panic!》) so interior punctuation never shatters titles
  safe = protect(safe, /[《「『][^》」』]{1,80}[》」』]/g);
  // Protect multi-dot acronyms / initials (e.g. R.E.M., B.B., N.W.A., U.S., a.m.)
  safe = protect(safe, /(?<![A-Za-z])(?:[A-Za-z]\.){2,}/g);
  safe = protect(safe, /\b(?:Mr|Mrs|Ms|Dr|St|Jr|Sr|Prof|No|vs|feat|ft|vol|pt|op|ep|lp)\./gi);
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
    parts.push(...splitLongClause(seg, 0, { maxPartChars }));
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

  // Cap total breath units to maxParts (default 5) by merging shortest adjacent pairs,
  // while guarding combined length so Doubao TTS max-length is never breached.
  const parsedCap = toFiniteOrNull(maxParts);
  const cap = Math.max(1, parsedCap !== null && parsedCap > 0 ? Math.floor(parsedCap) : 5);
  const isZhText = containsCjk(raw);
  const parsedMaxChars = toFiniteOrNull(maxPartChars);
  const maxCombinedLen =
    parsedMaxChars !== null && parsedMaxChars > 0
      ? Math.floor(parsedMaxChars)
      : isZhText
        ? MAX_PART_CHARS_ZH
        : MAX_PART_CHARS_EN;
  while (merged.length > cap) {
    let bestIdx = -1;
    let bestLen = Infinity;
    for (let i = 0; i < merged.length - 1; i++) {
      const joinedLen = joinPair(merged[i], merged[i + 1]).length;
      if (joinedLen <= maxCombinedLen && joinedLen < bestLen) {
        bestLen = joinedLen;
        bestIdx = i;
      }
    }
    if (bestIdx === -1) break;
    merged.splice(bestIdx, 2, joinPair(merged[bestIdx], merged[bestIdx + 1]));
  }

  return merged.filter(Boolean);
}

async function requestDoubaoAudio({ apiKey, cleanText, speaker, speechRate, additions, resourceId, timeoutMs = 15000 }) {
  const controller = new AbortController();
  const parsedTimeout = toFiniteOrNull(timeoutMs);
  const timer = setTimeout(
    () => controller.abort(),
    Math.max(3000, parsedTimeout !== null && parsedTimeout > 0 ? parsedTimeout : 15000)
  );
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
      const code = toFiniteOrNull(obj.code);
      if (code !== null && code !== 0 && code !== 20000000) {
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

function sanitizeFileNamePrefix(prefix) {
  return String(prefix || '')
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 120);
}

async function synthesizeCore({
  cachePrefix,
  cleanText,
  speaker,
  speechRate,
  stylePrompt,
  prevContextText = '',
  language,
  voiceLabel,
  personaId,
  resourceId,
  timeoutMs = DEFAULT_SINGLE_TIMEOUT_MS,
  targetDir,
  urlPrefix,
  fileNamePrefix,
  skipDefaultCleanup,
}) {
  if (!cleanText) return null;

  const cleanPrevContext = String(prevContextText || '').trim().slice(-240);
  const mergedContextText = buildMergedContextText(stylePrompt, cleanPrevContext, language);
  const useLangDetector = needsLanguageDetector(cleanText, language);
  const hashInput = `${cachePrefix}:${speaker}:${speechRate}:${useLangDetector ? 'auto' : 'zh'}:${mergedContextText}:${cleanText}`;
  const hash = crypto
    .createHash('md5')
    .update(hashInput)
    .digest('hex')
    .slice(0, 16);

  const defaultDir = path.resolve(TTS_DIR);
  const effectiveDir = targetDir ? path.resolve(targetDir) : defaultDir;
  const isDefaultDir = effectiveDir === defaultDir;
  const effectiveUrlPrefix =
    String(urlPrefix || '/api/tts')
      .trim()
      .replace(/\/+$/, '') || '/api/tts';
  const safePrefix = sanitizeFileNamePrefix(fileNamePrefix);
  const fileName = safePrefix ? `${safePrefix}_${hash.slice(0, 8)}.mp3` : `${hash}.mp3`;
  const filePath = path.join(effectiveDir, fileName);
  const inFlightKey = `${effectiveDir}::${fileName}`;
  const shouldSkipCleanup =
    skipDefaultCleanup !== undefined ? Boolean(skipDefaultCleanup) : !isDefaultDir;

  if (fs.existsSync(filePath)) {
    try {
      const stat = fs.statSync(filePath);
      if (stat.size > MIN_TTS_AUDIO_BYTES) {
        try {
          const now = new Date();
          fs.utimesSync(filePath, now, now);
        } catch {
          // ignore mtime touch errors
        }
        return {
          url: `${effectiveUrlPrefix}/${fileName}`,
          file: fileName,
          bytes: stat.size,
          voice: voiceLabel,
          persona: personaId,
          speaker,
          cached: true,
        };
      }
      try {
        fs.unlinkSync(filePath);
      } catch {
        // best-effort unlink of undersized/corrupt cache file
      }
    } catch {
      // fall through to synthesize
    }
  }

  const apiKey = getDoubaoApiKey();
  if (!apiKey) return null;

  if (inFlight.has(inFlightKey)) {
    return inFlight.get(inFlightKey);
  }

  const parsedTimeout = toFiniteOrNull(timeoutMs);
  const effectiveTimeoutMs = Math.max(
    3000,
    Math.min(30000, parsedTimeout !== null && parsedTimeout > 0 ? parsedTimeout : DEFAULT_SINGLE_TIMEOUT_MS)
  );

  const work = (async () => {
    const additions = buildDoubaoAdditions({
      cleanText,
      stylePrompt,
      prevContextText: cleanPrevContext,
      language,
    });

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
        timeoutMs: effectiveTimeoutMs,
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
          timeoutMs: effectiveTimeoutMs,
        });
      } else {
        throw err;
      }
    }

    if (!Buffer.isBuffer(audioBuffer) || audioBuffer.length <= MIN_TTS_AUDIO_BYTES) {
      throw new Error(`豆包语音返回音频过小 (${audioBuffer?.length || 0} bytes)`);
    }

    fs.mkdirSync(effectiveDir, { recursive: true });
    const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    try {
      fs.writeFileSync(tmpPath, audioBuffer);
      let lastErr = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          fs.renameSync(tmpPath, filePath);
          lastErr = null;
          break;
        } catch (err) {
          lastErr = err;
          if (err && (err.code === 'EPERM' || err.code === 'EACCES') && attempt < 2) {
            continue;
          }
          throw err;
        }
      }
      if (lastErr) throw lastErr;
    } catch (writeErr) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // best-effort temp cleanup
      }
      throw writeErr;
    }

    let writtenBytes = audioBuffer.length;
    try {
      writtenBytes = fs.statSync(filePath).size;
    } catch {
      // fallback to buffer length
    }
    if (writtenBytes <= MIN_TTS_AUDIO_BYTES) {
      try {
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      } catch {
        // ignore
      }
      throw new Error(`豆包语音写入音频过小 (${writtenBytes} bytes)`);
    }

    if (!shouldSkipCleanup) {
      try {
        cleanupTtsCache({ protectedPath: filePath });
      } catch {
        // non-fatal cache cleanup error
      }
    }

    return {
      url: `${effectiveUrlPrefix}/${fileName}`,
      file: fileName,
      bytes: writtenBytes,
      voice: voiceLabel,
      persona: personaId,
      speaker,
      cached: false,
    };
  })();

  inFlight.set(inFlightKey, work);
  try {
    return await work;
  } finally {
    inFlight.delete(inFlightKey);
  }
}

async function synthesize(text, personaId = 'hean', options = {}) {
  const cleanText = String(text || '').trim();
  if (!cleanText) return null;

  const preset = getPreset(personaId);
  const deliveryProfile =
    options.delivery && typeof options.delivery === 'object'
      ? resolveDeliveryProfile({ host: preset, ...options.delivery })
      : null;

  const customSpeaker = typeof options.customSpeaker === 'string' ? options.customSpeaker.trim() : '';
  const effectiveSpeaker = customSpeaker || preset.speaker;
  const explicitRate = toFiniteOrNull(options.speechRate);
  const effectiveSpeechRate =
    explicitRate !== null
      ? explicitRate
      : deliveryProfile
        ? deliveryProfile.speechRate
        : preset.speechRate;
  const effectiveStyle =
    typeof options.stylePrompt === 'string' && options.stylePrompt.trim()
      ? options.stylePrompt.trim()
      : deliveryProfile
        ? deliveryProfile.stylePrompt
        : preset.stylePrompt;

  const voiceLabel = customSpeaker ? `${preset.shortLabel} · 自定义音色` : preset.label;

  return synthesizeCore({
    cachePrefix: preset.id,
    cleanText,
    speaker: effectiveSpeaker,
    speechRate: effectiveSpeechRate,
    stylePrompt: effectiveStyle,
    prevContextText: typeof options.prevContextText === 'string' ? options.prevContextText : '',
    language: preset.language,
    voiceLabel,
    personaId: preset.id,
    resourceId: options.resourceId,
    timeoutMs: options.timeoutMs,
    targetDir: options.targetDir,
    urlPrefix: options.urlPrefix,
    fileNamePrefix: options.fileNamePrefix,
    skipDefaultCleanup: options.skipDefaultCleanup,
  });
}

function stripZeroOrPartialAudioParts(parts = []) {
  const list = Array.isArray(parts) ? parts : [];
  if (!list.length) return [];
  const allValid = list.every((p) => Boolean(p?.ttsUrl) && Number(p?.bytes) > MIN_TTS_AUDIO_BYTES);
  if (allValid) return list.map((p) => ({ ...p }));
  return list.map((p) =>
    typeof p === 'object' && p !== null
      ? { ...p, ttsUrl: '', file: '', bytes: 0 }
      : { text: String(p || '').trim(), ttsUrl: '', file: '', bytes: 0 }
  );
}

async function synthesizeParts(partsOrText, hostId = 'hean', opts = {}) {
  const host = getPreset(hostId);
  let partTexts = [];
  if (Array.isArray(partsOrText)) {
    const cleaned = partsOrText.map((p) => String(p || '').trim()).filter(Boolean);
    if (cleaned.length === 1) {
      partTexts = splitSpeechParts(cleaned[0], { maxPartChars: opts.maxPartChars });
    } else {
      partTexts = [];
      for (const item of cleaned) {
        const itemHardCap =
          opts.maxPartChars !== undefined
            ? opts.maxPartChars
            : containsCjk(item)
              ? MAX_PART_CHARS_ZH
              : MAX_PART_CHARS_EN;
        partTexts.push(...splitLongClause(item, 0, { maxPartChars: itemHardCap }));
      }
    }
  } else {
    partTexts = splitSpeechParts(partsOrText, { maxPartChars: opts.maxPartChars });
  }

  if (!partTexts.length) return [];

  const ttsEnabled = opts.ttsEnabled !== false;
  const customSpeaker = typeof opts.customSpeaker === 'string' ? opts.customSpeaker.trim() : '';
  const defaultVoiceLabel = customSpeaker ? `${host.shortLabel} · 自定义音色` : host.label;
  const safeBasePrefix = sanitizeFileNamePrefix(opts.fileNamePrefix);

  if (!ttsEnabled || !getDoubaoApiKey()) {
    return partTexts.map((text) => ({
      text,
      ttsUrl: '',
      file: '',
      bytes: 0,
      voice: defaultVoiceLabel,
      hostId: host.id,
      hostName: host.name,
    }));
  }

  const parsedConc = toFiniteOrNull(opts.concurrency);
  const concurrency = Math.max(1, Math.min(3, parsedConc !== null && parsedConc > 0 ? Math.floor(parsedConc) : 2));
  const parsedPerPart = toFiniteOrNull(opts.timeoutMs);
  const perPartTimeoutMs = Math.max(
    3000,
    Math.min(20000, parsedPerPart !== null && parsedPerPart > 0 ? parsedPerPart : DEFAULT_SINGLE_TIMEOUT_MS)
  );
  const parsedBudget = toFiniteOrNull(opts.totalBudgetMs ?? opts.budgetMs);
  const totalBudgetMs = Math.max(
    perPartTimeoutMs,
    parsedBudget !== null && parsedBudget > 0 ? parsedBudget : DEFAULT_PARTS_BUDGET_MS
  );
  const deadline = Date.now() + totalBudgetMs;

  const deliveryProfile =
    opts.delivery && typeof opts.delivery === 'object'
      ? resolveDeliveryProfile({ host, ...opts.delivery })
      : null;
  const explicitRate = toFiniteOrNull(opts.speechRate);
  const resolvedSpeechRate =
    explicitRate !== null
      ? explicitRate
      : deliveryProfile
        ? deliveryProfile.speechRate
        : undefined;
  const resolvedStylePrompt =
    typeof opts.stylePrompt === 'string' && opts.stylePrompt.trim()
      ? opts.stylePrompt.trim()
      : deliveryProfile
        ? deliveryProfile.stylePrompt
        : undefined;
  const useContextualParts = opts.contextualParts !== false && partTexts.length > 1;
  const initialPrevContext = typeof opts.prevContextText === 'string' ? opts.prevContextText.trim() : '';

  const results = new Array(partTexts.length);
  let cursor = 0;

  async function worker() {
    while (cursor < partTexts.length) {
      const idx = cursor++;
      const text = partTexts[idx];
      const partPrefix = safeBasePrefix ? `${safeBasePrefix}_p${idx}` : '';
      const partPrevContext = useContextualParts && idx > 0 ? partTexts[idx - 1] : idx === 0 ? initialPrevContext : '';
      let synth = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        const remaining = deadline - Date.now();
        if (remaining < 2500) {
          console.warn(`[ChrisFM TTS] 分段合成超总预算，跳过剩余片段 (${host.id})`);
          break;
        }
        try {
          synth = await synthesize(text, host.id, {
            ...opts,
            delivery: undefined,
            ...(resolvedSpeechRate !== undefined ? { speechRate: resolvedSpeechRate } : {}),
            ...(resolvedStylePrompt !== undefined ? { stylePrompt: resolvedStylePrompt } : {}),
            prevContextText: partPrevContext,
            fileNamePrefix: partPrefix,
            timeoutMs: Math.min(perPartTimeoutMs, remaining),
          });
          break;
        } catch (err) {
          const leftAfterErr = deadline - Date.now();
          if (attempt === 0 && leftAfterErr >= 4000) {
            await new Promise((r) => setTimeout(r, 400));
          } else {
            console.warn(`[ChrisFM TTS] 分段合成失败 (${host.id}): ${err?.message || err}`);
            synth = null;
            break;
          }
        }
      }
      const synthBytes = toFiniteOrNull(synth?.bytes) ?? 0;
      const validSynth = Boolean(synth?.url) && synthBytes > MIN_TTS_AUDIO_BYTES;
      results[idx] = {
        text,
        ttsUrl: validSynth ? synth.url : '',
        file: validSynth ? synth?.file || '' : '',
        bytes: validSynth ? synthBytes : 0,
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
  const explicitCallerRate = toFiniteOrNull(options.speechRate);
  const res = await synthesizeCore({
    cachePrefix: profile.id,
    cleanText,
    speaker: options.speaker || profile.speaker,
    speechRate: explicitCallerRate !== null ? explicitCallerRate : profile.speechRate,
    stylePrompt: options.stylePrompt || profile.stylePrompt,
    language: profile.language,
    voiceLabel: profile.label,
    personaId: profile.id,
    resourceId: options.resourceId,
    timeoutMs: options.timeoutMs || DEFAULT_CALLER_TIMEOUT_MS,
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
  MIN_TTS_AUDIO_BYTES,
  MAX_PART_CHARS_ZH,
  MAX_PART_CHARS_EN,
  MAX_TTS_FILES,
  MAX_TTS_BYTES,
  TTS_TTL_MS,
  getPreset,
  listVoicePresets,
  clearEnvCache,
  resolveDeliveryProfile,
  needsLanguageDetector,
  buildMergedContextText,
  buildDoubaoAdditions,
  cleanupTtsCache,
  extractJsonObjects,
  sanitizeFileNamePrefix,
  splitLongClause,
  splitSpeechParts,
  stripZeroOrPartialAudioParts,
  synthesize,
  synthesizeParts,
  synthesizeCaller,
  hasApiKey: () => Boolean(getDoubaoApiKey()),
};
