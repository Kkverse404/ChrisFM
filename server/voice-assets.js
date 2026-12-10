/**
 * [INPUT]: 依赖 server/state.js (VOICE_ASSETS_DIR/VOICE_ASSETS_INDEX_FILE/ensureVoiceAssetDir/writeJsonAtomic/readJson)、server/hosts.js、server/memory.js (splitTrackArtists/normalizeArtistName/isTrackBlocked)、server/tts.js (MIN_TTS_AUDIO_BYTES/sanitizeFileNamePrefix)
 * [OUTPUT]: 提供永久语音资产单例索引状态机、clearEpoch 并发防回写、buildVoiceSig/buildWeatherBucket/buildStingerBucketKey、validateEvergreenText 防穿帮质检、单曲/特辑/引子读写与纯文本补合成、runSingleFlight 单飞并发合并、protectedFiles 保护注入、500MB LRU 淘汰、拉黑清理、管理统计及无损双向同步合并原语
 * [POS]: 永久与短效语音资产 (tracks / features / stingers) 唯一所有者，服务 radio-engine / feature-service / voice-assets-sync / index 管理路由
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const state = require('./state');
const hosts = require('./hosts');
const memory = require('./memory');
const tts = require('./tts');

const DEFAULT_MAX_VOICE_ASSETS_BYTES = 500 * 1024 * 1024;
const STINGER_TTL_MS = 90 * 60 * 1000;
const HOURLY_STINGER_TTL_MS = 55 * 60 * 1000;
const MAX_TRACK_VERSIONS = 3;
const MAX_DISCOVERY_VERSIONS = 1;
const MAX_ROTATION_TRACK_VERSIONS_ACROSS_HOSTS = 3;
const MAX_ROTATION_TRACK_VERSIONS_PER_HOST = 2;
const MAX_STINGERS_PER_BUCKET = 2;
const TRACK_ANGLES = Object.freeze(['arrangement', 'lore', 'quick_touch']);
const MIN_ASSET_AUDIO_BYTES = Number(tts.MIN_TTS_AUDIO_BYTES) || 500;
const STALE_TMP_MS = 5 * 60 * 1000;
const DEBOUNCE_FLUSH_MS = 1500;

const VALID_SCOPES = new Set(['all', 'tracks', 'features', 'stingers']);
const VALID_BUCKETS = new Set(['tracks', 'features', 'stingers']);
const VALID_CONTEXT_KINDS = new Set(['opening', 'transition', 'feature_open', 'hourly']);
const VALID_FX_KINDS = new Set([
  'clear_day',
  'clear_night',
  'cloudy',
  'rain',
  'storm',
  'snow',
  'sleet',
  'fog',
  'wind',
  'unknown',
]);

const SAFE_REL_ASSET_RE = /^(tracks|features|stingers)\/[A-Za-z0-9_-]+\.mp3$/;

// =========================================================================
// Anti-hallucination / Anti-anachronism Evergreen Text Guards (Spec §2)
// =========================================================================

// 1. 实时时间与星期（强锚定报时，彻底杜绝「一点/两点/三点」误杀）
const EVERGREEN_TIME_RE = new RegExp(
  [
    // 明确问候与当日相对时间
    '(?:早安|早上好|上午好|午安|中午好|下午好|晚上好|晚安|今晚|今夜|今早|今天|今日|昨晚|昨夜|明天|明早|此刻|这会儿|刚过零点|夜深了|天黑了|天亮了)',
    // 明确星期与周末指代
    '(?:周[一二三四五六日天]|星期[一二三四五六日天]|礼拜[一二三四五六日天]|周末)',
    // 实时指示词修饰的时段（不误杀裸词「深夜爵士」「午后木吉他」）
    '(?:(?:现在|此刻|今天|今晚|这会儿|刚|已经|快到|临近)\\s*(?:早上|上午|中午|下午|晚上|凌晨|清晨|午后|傍晚|深夜|半夜))',
    // 强锚定钟点（HH:MM、时段+N点、或 N点整/半/钟/多钟）
    '(?:\\b\\d{1,2}:\\d{2}\\b|(?:早上|上午|中午|下午|晚上|凌晨|夜里|清晨|傍晚|现在|刚过|快到|已经)\\s*[0-9一二三四五六七八九十两]{1,2}\\s*点|[0-9一二三四五六七八九十两]{1,2}\\s*点(?:整|半|钟|多钟))',
    // 英文实时时间
    "\\b(?:good\\s+(?:morning|afternoon|evening|night)|tonight|today|yesterday|tomorrow|right\\s+now|this\\s+(?:morning|afternoon|evening|weekend)|late\\s+tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\\d{1,2}\\s*(?:am|pm|o'clock))\\b",
  ].join('|'),
  'i'
);

// 2. 实时窗外气象（仅拦截实况/预报语境，不误杀「前奏雨声采样」「湿冷后朋克」「晚霞般」）
const EVERGREEN_WEATHER_RE = new RegExp(
  [
    '(?:窗外|外面(?:的)?(?:雨|雪|风|天|云|天色)|下(?:起|着)?(?:小|中|大|暴)?(?:雨|雪)|雨(?:快停|刚停|还在下|要停|停了)|飘雨|阵雨|停雨|转晴|放晴|阴天|多云|(?<![像如似])晚霞(?!般|色|感|一样|似的)|雾霾|刮风|起风|回温|降温|气温|体感|湿度|空气质量|日落(?:只剩|还有|快))',
    '(?:(?:此刻|现在|今天|今晚|这会儿|窗外|外面)\\s*(?:阴沉|湿冷|冷雾|微凉|闷热|晴朗|下雨|下雪))',
    '\\b(?:rain(?:ing)?\\s+outside|outside\\s+the\\s+window|overcast\\s+sky|sunset\\s+in|temperature|humidity|drizzle\\s+outside|weather\\s+outside)\\b',
  ].join('|'),
  'i'
);

// 3. 仅单曲介绍卡禁止回溯上一首歌（特辑章节允许内部承接前一章故事）
const EVERGREEN_PREV_TRACK_RE =
  /(?:上一首|上一曲|刚才那首|刚才听完|刚播完|刚听完|刚结束的|从刚才|顺着上一首|前面那(?:首|曲|歌|一首|一曲)|\b(?:that\s+last\s+track|previous\s+(?:song|track)|coming\s+off\s+that\s+last|just\s+finished|after\s+that\s+one)\b)/i;

// 4. 禁止将实时开车/通勤臆测写入永久复用的常青介绍卡
const EVERGREEN_SCENE_ASSUMPTION_RE =
  /(?:夜驾|方向盘|车窗外|关好车窗|把车窗关好|回家路上|通勤路上|下班路上|晚高峰|堵车|\b(?:behind\s+the\s+wheel|evening\s+drive|drive\s+home|on\s+your\s+commute)\b)/i;

// 5. 音乐评论里的惯用语豁免（不构成实时日期）
const EVERGREEN_IDIOM_EXEMPT_RE = /(?:放在今天|放到今天|直到今天|时至今日|如今放在今天)/g;

// =========================================================================
// Singleton In-Memory State Machine
// =========================================================================

let indexState = null;
let loadedIndexPath = '';
let dirty = false;
let flushTimer = null;
let protectedFilesProvider = null;
let onAssetSavedHook = null;
const syncProtectedFiles = new Map();
const SYNC_PROTECT_TTL_MS = 10 * 60 * 1000;
const MAX_SYNC_FILE_BYTES = 5 * 1024 * 1024;

const clearEpochs = {
  all: 0,
  tracks: 0,
  features: 0,
  stingers: 0,
};

const inFlight = new Map();

function getMaxVoiceAssetsBytes() {
  const raw = process.env.CHRISFM_VOICE_ASSETS_MAX_MB;
  if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
    const mb = Number(raw);
    if (Number.isFinite(mb) && mb > 0) {
      return Math.max(1024, Math.floor(mb * 1024 * 1024));
    }
  }
  return DEFAULT_MAX_VOICE_ASSETS_BYTES;
}

const MAX_VOICE_ASSETS_BYTES = getMaxVoiceAssetsBytes();

function getVoiceAssetsDir() {
  if (process.env.CHRISFM_DATA_DIR) {
    return path.join(path.resolve(process.env.CHRISFM_DATA_DIR), 'voice_assets');
  }
  return state.VOICE_ASSETS_DIR;
}

function getVoiceAssetsIndexFile() {
  if (process.env.CHRISFM_DATA_DIR) {
    return path.join(path.resolve(process.env.CHRISFM_DATA_DIR), 'voice-assets-index.json');
  }
  return state.VOICE_ASSETS_INDEX_FILE;
}

function getBucketDir(bucket) {
  return state.ensureVoiceAssetDir(bucket, getVoiceAssetsDir());
}

function getBucketUrlPrefix(bucket) {
  const safe = String(bucket || '').trim();
  if (!VALID_BUCKETS.has(safe)) {
    throw new Error(`Invalid voice asset bucket: ${safe}`);
  }
  return `/api/tts/assets/${safe}`;
}

function md5Hex(input, length = 32) {
  return crypto.createHash('md5').update(String(input ?? '')).digest('hex').slice(0, length);
}

function normalizeRelAssetFile(input, defaultBucket = '') {
  if (!input) return '';
  let s = String(input).trim().replace(/\\/g, '/');
  if (!s) return '';
  s = s.split(/[?#]/)[0];
  if (s.startsWith('/api/tts/assets/')) {
    s = s.slice('/api/tts/assets/'.length);
  } else if (s.startsWith('api/tts/assets/')) {
    s = s.slice('api/tts/assets/'.length);
  }
  s = s.replace(/^\/+/, '');
  if (!s.includes('/') && defaultBucket && VALID_BUCKETS.has(defaultBucket)) {
    s = `${defaultBucket}/${s}`;
  }
  return SAFE_REL_ASSET_RE.test(s) ? s : '';
}

function toAssetUrl(relFile, defaultBucket = '') {
  const norm = normalizeRelAssetFile(relFile, defaultBucket);
  return norm ? `/api/tts/assets/${norm}` : '';
}

function resolveAssetAbsPath(relFile, defaultBucket = '') {
  const norm = normalizeRelAssetFile(relFile, defaultBucket);
  if (!norm) return '';
  const root = path.resolve(getVoiceAssetsDir());
  const abs = path.resolve(root, norm);
  if (!abs.startsWith(root + path.sep)) return '';
  return abs;
}

function buildTrackFilePrefix(voiceSig, trackId, angle) {
  const sigHash = extractVoiceSigHash(voiceSig);
  const safeTrack = tts.sanitizeFileNamePrefix(String(trackId || 'track')).slice(0, 32) || 'track';
  const safeAngle = tts.sanitizeFileNamePrefix(String(angle || 'arrangement')).slice(0, 24) || 'arrangement';
  return `${sigHash}_${safeTrack}_${safeAngle}`;
}

function buildFeatureFilePrefix(voiceSig, featureKey, chapterTag = 0) {
  const sigHash = extractVoiceSigHash(voiceSig);
  const featureHash = md5Hex(String(featureKey || ''), 10);
  const tag =
    chapterTag === 'end' || chapterTag === 'closing'
      ? 'end'
      : tts.sanitizeFileNamePrefix(String(chapterTag)).slice(0, 12) || '0';
  return `${sigHash}_${featureHash}_ch${tag}`;
}

function buildStingerFilePrefix(voiceSig, bucketKey, variantIdx = 0) {
  const sigHash = extractVoiceSigHash(voiceSig);
  const keyHash = md5Hex(String(bucketKey || ''), 10);
  const idx = Math.max(0, Number.isFinite(Number(variantIdx)) ? Math.floor(Number(variantIdx)) : 0);
  return `${sigHash}_${keyHash}_v${idx}`;
}

function createEmptyIndex() {
  return {
    version: 1,
    updatedAt: Date.now(),
    tracks: {},
    features: {},
    stingers: {},
  };
}

function normalizeLoadedIndex(raw) {
  if (!raw || typeof raw !== 'object') return createEmptyIndex();
  return {
    version: 1,
    updatedAt: Number(raw.updatedAt) || Date.now(),
    tracks: raw.tracks && typeof raw.tracks === 'object' && !Array.isArray(raw.tracks) ? raw.tracks : {},
    features:
      raw.features && typeof raw.features === 'object' && !Array.isArray(raw.features) ? raw.features : {},
    stingers:
      raw.stingers && typeof raw.stingers === 'object' && !Array.isArray(raw.stingers) ? raw.stingers : {},
  };
}

function pruneExpiredStingersInMemory(idx, now = Date.now()) {
  if (!idx || !idx.stingers || typeof idx.stingers !== 'object') return false;
  const expiredFiles = [];
  let mutated = false;
  for (const bKey of Object.keys(idx.stingers)) {
    const bucket = idx.stingers[bKey];
    if (!bucket || !Array.isArray(bucket.variants)) {
      delete idx.stingers[bKey];
      mutated = true;
      continue;
    }
    const ttlMs = getStingerTtlMs(bucket.contextKind);
    const keep = [];
    for (const v of bucket.variants) {
      const expired = !v || now - (Number(v.createdAt) || 0) > ttlMs;
      if (expired) {
        if (v?.file || v?.ttsUrl) expiredFiles.push(v.file || v.ttsUrl);
        mutated = true;
      } else {
        keep.push(v);
      }
    }
    if (keep.length === 0) {
      delete idx.stingers[bKey];
      mutated = true;
    } else if (keep.length !== bucket.variants.length) {
      bucket.variants = keep;
      mutated = true;
    }
  }
  if (expiredFiles.length) {
    unlinkFilesNotReferenced(expiredFiles, idx);
  }
  return mutated;
}

function ensureLoaded() {
  const currentPath = path.resolve(getVoiceAssetsIndexFile());
  if (indexState && loadedIndexPath === currentPath) {
    return indexState;
  }
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  dirty = false;
  const raw = state.readJson(currentPath, null);
  indexState = normalizeLoadedIndex(raw);
  loadedIndexPath = currentPath;
  if (pruneExpiredStingersInMemory(indexState, Date.now())) {
    scheduleFlush();
  }
  return indexState;
}

function flushIndex() {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (!indexState || !dirty) return false;
  const targetPath = path.resolve(getVoiceAssetsIndexFile());
  indexState.updatedAt = Date.now();
  state.writeJsonAtomic(targetPath, indexState);
  loadedIndexPath = targetPath;
  dirty = false;
  return true;
}

function flushNow() {
  dirty = true;
  return flushIndex();
}

function scheduleFlush() {
  dirty = true;
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    try {
      flushIndex();
    } catch (err) {
      console.warn(`[ChrisFM VoiceAssets] 防抖写盘失败: ${err?.message || err}`);
    }
  }, DEBOUNCE_FLUSH_MS);
  if (typeof flushTimer.unref === 'function') {
    flushTimer.unref();
  }
}

function resetForTests({ clearEpochsToo = true } = {}) {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  indexState = null;
  loadedIndexPath = '';
  dirty = false;
  inFlight.clear();
  inFlightScopes.clear();
  syncProtectedFiles.clear();
  protectedFilesProvider = null;
  onAssetSavedHook = null;
  if (clearEpochsToo) {
    clearEpochs.all = 0;
    clearEpochs.tracks = 0;
    clearEpochs.features = 0;
    clearEpochs.stingers = 0;
  }
}

function getEpoch(scope = 'all') {
  const s = VALID_SCOPES.has(scope) ? scope : 'all';
  return clearEpochs[s];
}

function getClearEpochs() {
  return { ...clearEpochs };
}

const inFlightScopes = new Map();

function doesInFlightKeyMatchScope(key, scope) {
  const s = VALID_SCOPES.has(scope) ? scope : 'all';
  if (s === 'all') return true;
  const explicitScope = inFlightScopes.get(key);
  if (explicitScope) return explicitScope === s;
  const k = String(key || '').toLowerCase();
  if (!k) return false;
  if (s === 'tracks') return /(?:^|:)tracks?(?:[:\-_]|$)/.test(k);
  if (s === 'features') return /(?:^|:)(?:features?|album|album_vinyl|artist)(?:[:\-_]|$)/.test(k);
  if (s === 'stingers') return /(?:^|:)stingers?(?:[:\-_]|$)/.test(k);
  return false;
}

async function runSingleFlight(key, fn, opts = {}) {
  const k = String(key || '').trim();
  if (!k || typeof fn !== 'function') {
    return typeof fn === 'function' ? fn() : null;
  }
  if (inFlight.has(k)) {
    return inFlight.get(k);
  }
  const work = (async () => fn())();
  inFlight.set(k, work);
  if (opts && VALID_SCOPES.has(opts.scope)) {
    inFlightScopes.set(k, opts.scope);
  }
  try {
    return await work;
  } finally {
    if (inFlight.get(k) === work) {
      inFlight.delete(k);
      inFlightScopes.delete(k);
    }
  }
}

function setProtectedFilesProvider(fn) {
  protectedFilesProvider = typeof fn === 'function' ? fn : null;
}

function setOnAssetSavedHook(fn) {
  onAssetSavedHook = typeof fn === 'function' ? fn : null;
}

function notifyAssetSaved(meta) {
  if (typeof onAssetSavedHook !== 'function') return;
  try {
    onAssetSavedHook(meta);
  } catch {
    // non-fatal sync hook error
  }
}

function markSyncProtectedFile(relPath, ttlMs = SYNC_PROTECT_TTL_MS) {
  const rel = normalizeRelAssetFile(relPath);
  if (!rel) return '';
  syncProtectedFiles.set(rel, Date.now() + Math.max(30 * 1000, Number(ttlMs) || SYNC_PROTECT_TTL_MS));
  return rel;
}

// =========================================================================
// Voice Signature, Weather Bucket & Stinger Bucket Key
// =========================================================================

function buildVoiceSig(host, settings = {}) {
  const h =
    typeof host === 'string'
      ? hosts.getHost(host)
      : host && typeof host === 'object' && host.id
        ? host
        : hosts.getHost(settings?.pinnedHost || settings?.persona || 'hean');

  const customSpeaker = String(settings?.customSpeaker || '').trim();
  const speaker = customSpeaker || h.speaker || hosts.HOSTS[h.id]?.speaker || '';
  const rawRate = h.speechRate !== undefined ? h.speechRate : hosts.HOSTS[h.id]?.speechRate;
  const rate = Number.isFinite(Number(rawRate)) ? Number(rawRate) : 0;
  const stylePrompt =
    h.stylePrompt !== undefined ? String(h.stylePrompt || '') : String(hosts.HOSTS[h.id]?.stylePrompt || '');
  const styleHash = md5Hex(stylePrompt, 6);
  const language = h.language || hosts.HOSTS[h.id]?.language || 'zh';
  const raw = `${h.id}:${language}:${speaker}:${rate}:${styleHash}`;
  const hash = md5Hex(raw, 10);
  return { raw, hash, hostId: h.id, language, speaker, rate };
}

function extractVoiceSigHash(voiceSig) {
  if (!voiceSig) return '';
  if (typeof voiceSig === 'string') return voiceSig.trim();
  if (typeof voiceSig.hash === 'string' && voiceSig.hash.trim()) return voiceSig.hash.trim();
  if (voiceSig.id) return buildVoiceSig(voiceSig).hash;
  return '';
}

function normalizeVoiceSigObj(voiceSig) {
  if (!voiceSig) return null;
  if (typeof voiceSig === 'string') {
    const hash = voiceSig.trim();
    return hash ? { hash, hostId: '', language: '', speaker: '', rate: 0, raw: hash } : null;
  }
  if (typeof voiceSig === 'object') {
    if (voiceSig.hash) {
      return {
        raw: voiceSig.raw || '',
        hash: String(voiceSig.hash).trim(),
        hostId: String(voiceSig.hostId || voiceSig.id || '').trim(),
        language: String(voiceSig.language || '').trim(),
        speaker: String(voiceSig.speaker || '').trim(),
        rate: Number.isFinite(Number(voiceSig.rate)) ? Number(voiceSig.rate) : 0,
      };
    }
    if (voiceSig.id) {
      return buildVoiceSig(voiceSig);
    }
  }
  return null;
}

function normalizeWeatherFxKind(weather, timeContext = null) {
  const rawFx = String(weather?.fxKind || '').trim().toLowerCase();
  if (VALID_FX_KINDS.has(rawFx)) return rawFx;
  if (rawFx === 'clear') {
    const slot = String(timeContext?.slotId || '').trim().toLowerCase();
    const hour = Number(timeContext?.hour);
    const isNight = slot === 'night' || (Number.isFinite(hour) && (hour < 6 || hour >= 19));
    return isNight ? 'clear_night' : 'clear_day';
  }
  const sky = String(weather?.skycon || '').trim().toUpperCase();
  if (sky) {
    if (sky.includes('SLEET') || sky.includes('RAIN_AND_SNOW')) return 'sleet';
    if (sky.includes('STORM_RAIN')) return 'storm';
    if (sky.includes('RAIN')) return 'rain';
    if (sky.includes('SNOW')) return 'snow';
    if (sky.includes('FOG') || sky.includes('HAZE') || sky.includes('DUST') || sky.includes('SAND')) {
      return 'fog';
    }
    if (sky.includes('WIND')) return 'wind';
    if (sky.includes('CLEAR_NIGHT')) return 'clear_night';
    if (sky.includes('CLEAR')) return 'clear_day';
    if (sky.includes('CLOUD')) return 'cloudy';
  }
  return 'unknown';
}

function extractRainFlag(weather) {
  const hint = [weather?.rainHint, weather?.hourlyRainHint, weather?.precipWarning]
    .map((s) => String(s || '').trim())
    .filter(Boolean)
    .join(' ');
  if (!hint) return 'none';
  if (
    /rain_stopping|rain\s+stopp(?:ing|ed)|stop\s+rain(?:ing)?|雨(?:快|将|要)?停|雪(?:快|将|要)?停|停雨|雨止/i.test(
      hint
    )
  ) {
    return 'rain_stopping';
  }
  if (/不会(?:下雨|降雪|降雨)|不下雨|无(?:降雨|降水|雨)|no\s+rain/i.test(hint)) {
    return 'none';
  }
  if (
    /rain_starting|rain\s+start(?:ing|s)?|start\s+rain(?:ing)?|转(?:小|中|大|暴|阵|雷)?(?:雨|雪)|即将(?:下雨|降雨|下雪)|将(?:转|有)(?:小|中|大|暴|阵|雷)?(?:雨|雪)|会有(?:小|中|大|暴)?雨/i.test(
      hint
    )
  ) {
    return 'rain_starting';
  }
  return 'none';
}

function buildWeatherBucket(weather, timeContext = null) {
  if (!weather || typeof weather !== 'object') return 'none';
  const fxKind = normalizeWeatherFxKind(weather, timeContext);
  const rawTemp = weather.temperature;
  const temp = rawTemp === null || rawTemp === undefined || rawTemp === '' ? NaN : Number(rawTemp);
  const tempBand = !Number.isFinite(temp)
    ? 'mild'
    : temp < 10
      ? 'cold'
      : temp < 18
        ? 'cool'
        : temp <= 26
          ? 'mild'
          : 'warm';
  const rainFlag = extractRainFlag(weather);
  return `${fxKind}_${tempBand}_${rainFlag}`;
}

function buildStingerBucketKey({
  voiceSig,
  contextKind = 'transition',
  slotId = 'night',
  hour = null,
  city = '',
  radioName = 'ChrisFM',
  weatherBucket = 'none',
} = {}) {
  const sigHash = extractVoiceSigHash(voiceSig) || 'default';
  const kind = VALID_CONTEXT_KINDS.has(contextKind) ? contextKind : 'transition';
  const safeSlot = String(slotId || 'night').trim().toLowerCase() || 'night';

  let slotPart = safeSlot;
  if (kind === 'hourly') {
    const rawHour =
      hour !== null && hour !== undefined && String(hour).trim() !== '' ? Number(hour) : new Date().getHours();
    const clampedHour = Number.isFinite(rawHour) ? ((Math.floor(rawHour) % 24) + 24) % 24 : 0;
    slotPart = `${safeSlot}_h${String(clampedHour).padStart(2, '0')}`;
  }

  const cityHash6 = md5Hex(String(city || '').trim().toLowerCase(), 6);
  const radioHash4 = md5Hex(String(radioName || 'ChrisFM').trim().toLowerCase(), 4);
  const wBucket = String(weatherBucket || 'none').trim() || 'none';

  return `${sigHash}:${kind}:${slotPart}:${cityHash6}:${radioHash4}:${wBucket}`;
}

// =========================================================================
// Entity Masking & Evergreen Validation (Spec §2)
// =========================================================================

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripTitleEditionSuffix(name) {
  return String(name || '')
    .replace(
      /\s*[\(\[（【][^)\]）】]*(?:live|remaster|ver\.?|version|demo|edit|acoustic|mix|remix|现场|伴奏)[^)\]）】]*[\)\]）】]\s*$/i,
      ''
    )
    .replace(/\s*-\s*(?:\d{4}\s*)?(?:remaster(?:ed)?|live|demo|edit|mix|remix)\s*$/i, '')
    .trim();
}

function splitArtistTermsPreserveCase(artistStr) {
  const raw = String(artistStr || '').trim();
  if (!raw) return [];
  const terms = new Set([raw]);
  const unwrapped = raw
    .replace(/[\(\[（【]\s*(?:feat\.?|ft\.?|featuring)\s+([^)\]）】]+)[\)\]）】]/gi, ' / $1 ')
    .replace(/\s+(?:feat\.?|ft\.?|featuring)\s+/gi, ' / ');
  const primary = unwrapped
    .split(/[\/、;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const part of primary) {
    terms.add(part);
    for (const sub of part.split(/[,，&]+/).map((s) => s.trim()).filter(Boolean)) {
      terms.add(sub);
    }
  }
  for (const norm of memory.splitTrackArtists(raw)) {
    if (norm) terms.add(norm);
  }
  return Array.from(terms);
}

function collectEntityMaskTerms({
  maskedTerms = [],
  track = null,
  featureTitle = '',
  chapterTitles = [],
} = {}) {
  const seen = new Map();
  const add = (val) => {
    const s = String(val || '').trim();
    if (!s) return;
    const key = s.toLowerCase();
    if (!seen.has(key)) seen.set(key, s);
  };

  if (Array.isArray(maskedTerms)) {
    for (const term of maskedTerms) add(term);
  }
  if (track && typeof track === 'object') {
    add(track.name);
    const strippedName = stripTitleEditionSuffix(track.name);
    if (strippedName && strippedName !== track.name) add(strippedName);
    add(track.album);
    const strippedAlbum = stripTitleEditionSuffix(track.album);
    if (strippedAlbum && strippedAlbum !== track.album) add(strippedAlbum);
    for (const ar of splitArtistTermsPreserveCase(track.artist)) add(ar);
    if (Array.isArray(track.artists)) {
      for (const a of track.artists) {
        const name = typeof a === 'object' ? a?.name : a;
        for (const ar of splitArtistTermsPreserveCase(name)) add(ar);
      }
    }
  }
  if (featureTitle) add(featureTitle);
  if (Array.isArray(chapterTitles)) {
    for (const title of chapterTitles) add(title);
  }

  return Array.from(seen.values()).sort((a, b) => b.length - a.length);
}

function maskEntityTerms(text, terms) {
  let masked = String(text || '');
  for (const term of terms) {
    if (!term) continue;
    if (term.length === 1) {
      const esc = escapeRegExp(term);
      masked = masked.replace(new RegExp(`([《「『"'])${esc}([》」』"'])`, 'gi'), '$1__ENTITY__$2');
      continue;
    }
    const esc = escapeRegExp(term);
    const startsAsciiWord = /^[A-Za-z0-9]/.test(term);
    const endsAsciiWord = /[A-Za-z0-9]$/.test(term);
    const pattern = `${startsAsciiWord ? '(?<![A-Za-z0-9])' : ''}${esc}${endsAsciiWord ? '(?![A-Za-z0-9])' : ''}`;
    masked = masked.replace(new RegExp(pattern, 'gi'), '__ENTITY__');
  }
  return masked;
}

function collectRegexViolations(text, regex, type, out) {
  const globalRe = new RegExp(regex.source, 'gi');
  let m;
  while ((m = globalRe.exec(text)) !== null) {
    out.push({ type, match: m[0] });
    if (m.index === globalRe.lastIndex) globalRe.lastIndex += 1;
  }
}

function validateEvergreenText(
  text,
  { forbidPrevTrack = true, maskedTerms = [], track = null, featureTitle = '', chapterTitles = [] } = {}
) {
  const joined = Array.isArray(text)
    ? text.map((item) => (typeof item === 'string' ? item : String(item?.text || ''))).join('\n')
    : String(text || '');

  const terms = collectEntityMaskTerms({ maskedTerms, track, featureTitle, chapterTitles });
  const masked = maskEntityTerms(joined, terms);
  const timeProbe = masked.replace(EVERGREEN_IDIOM_EXEMPT_RE, '__IDIOM__');

  const violations = [];
  collectRegexViolations(timeProbe, EVERGREEN_TIME_RE, 'time', violations);
  collectRegexViolations(masked, EVERGREEN_WEATHER_RE, 'weather', violations);
  collectRegexViolations(masked, EVERGREEN_SCENE_ASSUMPTION_RE, 'scene_assumption', violations);
  if (forbidPrevTrack) {
    collectRegexViolations(masked, EVERGREEN_PREV_TRACK_RE, 'prev_track', violations);
  }

  return {
    ok: violations.length === 0,
    violations,
  };
}

// =========================================================================
// Audio Integrity & Cleanup Helpers
// =========================================================================

function checkAssetFileHealth(relOrUrl, defaultBucket = '') {
  const rel = normalizeRelAssetFile(relOrUrl, defaultBucket);
  if (!rel) return { ok: false, rel: '', absPath: '', bytes: 0 };
  const absPath = resolveAssetAbsPath(rel);
  if (!absPath) return { ok: false, rel, absPath: '', bytes: 0 };
  try {
    const stat = fs.statSync(absPath);
    if (stat.isFile() && stat.size > MIN_ASSET_AUDIO_BYTES) {
      return { ok: true, rel, absPath, bytes: stat.size };
    }
    return { ok: false, rel, absPath, bytes: stat.isFile() ? stat.size : 0 };
  } catch {
    return { ok: false, rel, absPath, bytes: 0 };
  }
}

function cleanupTempAssetFiles(relFiles = [], defaultBucket = '') {
  const list = Array.isArray(relFiles) ? relFiles : [relFiles];
  const protectedSet = collectProtectedRelFiles();
  let removed = 0;
  const seen = new Set();
  for (const item of list) {
    if (!item) continue;
    const raw = typeof item === 'string' ? item : item.file || item.ttsUrl || item.url || item.relPath || '';
    const rel = normalizeRelAssetFile(raw, defaultBucket);
    if (!rel || seen.has(rel) || protectedSet.has(rel)) continue;
    seen.add(rel);
    const absPath = resolveAssetAbsPath(rel);
    if (!absPath) continue;
    try {
      if (fs.existsSync(absPath)) {
        fs.unlinkSync(absPath);
        removed += 1;
      }
    } catch {
      // best-effort unlink
    }
  }
  return removed;
}

function validateAndNormalizeParts(parts, bucket, { requireAudio = true } = {}) {
  if (!Array.isArray(parts) || parts.length === 0) {
    return { ok: false, reason: 'empty_parts', parts: [], hasAudio: false, totalBytes: 0 };
  }

  const normalized = [];
  let totalBytes = 0;
  let audioCount = 0;

  for (const rawPart of parts) {
    const isStr = typeof rawPart === 'string';
    const text = String(isStr ? rawPart : rawPart?.text || '').trim();
    if (!text) {
      return { ok: false, reason: 'empty_part_text', parts: [], hasAudio: false, totalBytes: 0 };
    }

    const rawUrl = isStr ? '' : String(rawPart?.ttsUrl || rawPart?.url || '').trim();
    const rawFile = isStr ? '' : String(rawPart?.file || '').trim();
    const candidateRef = rawFile || rawUrl;

    if (requireAudio) {
      if (!candidateRef) {
        return { ok: false, reason: 'incomplete_audio', parts: [], hasAudio: false, totalBytes: 0 };
      }
      const health = checkAssetFileHealth(candidateRef, bucket);
      if (!health.ok) {
        return { ok: false, reason: 'incomplete_audio', parts: [], hasAudio: false, totalBytes: 0 };
      }
      normalized.push({
        text,
        file: health.rel,
        ttsUrl: toAssetUrl(health.rel),
        bytes: health.bytes,
      });
      totalBytes += health.bytes;
      audioCount += 1;
    } else {
      const health = candidateRef ? checkAssetFileHealth(candidateRef, bucket) : { ok: false };
      if (health.ok) {
        normalized.push({
          text,
          file: health.rel,
          ttsUrl: toAssetUrl(health.rel),
          bytes: health.bytes,
        });
        totalBytes += health.bytes;
        audioCount += 1;
      } else {
        normalized.push({
          text,
          file: '',
          ttsUrl: '',
          bytes: 0,
        });
      }
    }
  }

  if (!requireAudio && audioCount > 0 && audioCount < normalized.length) {
    for (let i = 0; i < normalized.length; i++) {
      normalized[i] = {
        text: normalized[i].text,
        file: '',
        ttsUrl: '',
        bytes: 0,
      };
    }
    totalBytes = 0;
    audioCount = 0;
  }

  return {
    ok: true,
    reason: '',
    parts: normalized,
    hasAudio: normalized.length > 0 && audioCount === normalized.length,
    totalBytes,
  };
}

function collectAllReferencedFiles(idx) {
  const refs = new Set();
  for (const entry of Object.values(idx.tracks || {})) {
    for (const v of Array.isArray(entry?.versions) ? entry.versions : []) {
      for (const p of Array.isArray(v?.parts) ? v.parts : []) {
        const rel = normalizeRelAssetFile(p?.file || p?.ttsUrl, 'tracks');
        if (rel) refs.add(rel);
      }
    }
  }
  for (const entry of Object.values(idx.features || {})) {
    for (const ch of Array.isArray(entry?.chapters) ? entry.chapters : []) {
      for (const p of Array.isArray(ch?.parts) ? ch.parts : []) {
        const rel = normalizeRelAssetFile(p?.file || p?.ttsUrl, 'features');
        if (rel) refs.add(rel);
      }
    }
    for (const p of Array.isArray(entry?.closing?.parts) ? entry.closing.parts : []) {
      const rel = normalizeRelAssetFile(p?.file || p?.ttsUrl, 'features');
      if (rel) refs.add(rel);
    }
  }
  for (const bucket of Object.values(idx.stingers || {})) {
    for (const v of Array.isArray(bucket?.variants) ? bucket.variants : []) {
      const rel = normalizeRelAssetFile(v?.file || v?.ttsUrl, 'stingers');
      if (rel) refs.add(rel);
    }
  }
  return refs;
}

function cleanupUncommittedFiles(items, defaultBucket, idx) {
  const list = Array.isArray(items) ? items : [items];
  const rels = list
    .map((item) => {
      if (!item) return '';
      const raw = typeof item === 'string' ? item : item.file || item.ttsUrl || item.url || '';
      return normalizeRelAssetFile(raw, defaultBucket);
    })
    .filter(Boolean);
  if (!rels.length) return 0;
  return unlinkFilesNotReferenced(rels, idx || ensureLoaded());
}

function unlinkFilesNotReferenced(files, idx) {
  const refs = collectAllReferencedFiles(idx);
  const protectedSet = collectProtectedRelFiles();
  let removed = 0;
  const seen = new Set();
  for (const f of files) {
    const rel = normalizeRelAssetFile(f);
    if (!rel || seen.has(rel) || refs.has(rel) || protectedSet.has(rel)) continue;
    seen.add(rel);
    const absPath = resolveAssetAbsPath(rel);
    if (!absPath) continue;
    try {
      if (fs.existsSync(absPath)) {
        fs.unlinkSync(absPath);
        removed += 1;
      }
    } catch {
      // best-effort unlink
    }
  }
  return removed;
}

// =========================================================================
// Single-Track Liner Assets (tracks/)
// =========================================================================

function makeTrackKey(voiceSig, trackId) {
  const sigHash = extractVoiceSigHash(voiceSig);
  const id = String(trackId ?? '').trim();
  if (!sigHash || !id) return '';
  return `${sigHash}:${id}`;
}

function cloneTrackVersion(v) {
  if (!v) return null;
  return {
    ...v,
    parts: Array.isArray(v.parts) ? v.parts.map((p) => ({ ...p })) : [],
  };
}

function cloneTrackEntry(entry) {
  if (!entry) return null;
  return {
    ...entry,
    versions: Array.isArray(entry.versions) ? entry.versions.map(cloneTrackVersion) : [],
  };
}

function pruneBrokenTrackVersions(idx, key) {
  const entry = idx.tracks[key];
  if (!entry || !Array.isArray(entry.versions)) return false;

  let mutated = false;
  const healthy = [];
  const brokenFiles = [];

  for (const v of entry.versions) {
    if (!v || !Array.isArray(v.parts) || v.parts.length === 0) {
      mutated = true;
      continue;
    }
    const expectsAudio = Boolean(v.hasAudio || v.parts.some((p) => p?.file || p?.ttsUrl));
    if (!expectsAudio) {
      healthy.push(v);
      continue;
    }
    let allOk = true;
    let bytesSum = 0;
    const partFiles = [];
    for (const p of v.parts) {
      const health = checkAssetFileHealth(p?.file || p?.ttsUrl, 'tracks');
      if (health.rel) partFiles.push(health.rel);
      if (!health.ok) {
        allOk = false;
      } else {
        p.file = health.rel;
        p.ttsUrl = toAssetUrl(health.rel);
        p.bytes = health.bytes;
        bytesSum += health.bytes;
      }
    }
    if (allOk) {
      v.hasAudio = true;
      v.totalBytes = bytesSum;
      healthy.push(v);
    } else {
      mutated = true;
      brokenFiles.push(...partFiles);
    }
  }

  if (mutated) {
    entry.versions = healthy;
    if (healthy.length === 0) {
      delete idx.tracks[key];
    }
    if (brokenFiles.length) {
      unlinkFilesNotReferenced(brokenFiles, idx);
    }
    flushNow();
  }
  return mutated;
}

function selectBestVersion(versions) {
  if (!Array.isArray(versions) || !versions.length) return null;
  // Prefer unplayed brand-new variants (playCount === 0) first; once all variants have aired
  // at least once, rotate strictly by earliest lastUsedAt to prevent back-to-back repeats (v0, v1, v0, v1).
  return versions
    .slice()
    .sort((a, b) => {
      const aUnplayed = (Number(a.playCount) || 0) === 0 ? 0 : 1;
      const bUnplayed = (Number(b.playCount) || 0) === 0 ? 0 : 1;
      if (aUnplayed !== bUnplayed) return aUnplayed - bUnplayed;
      return (
        (Number(a.lastUsedAt) || 0) - (Number(b.lastUsedAt) || 0) ||
        (Number(a.playCount) || 0) - (Number(b.playCount) || 0) ||
        (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0)
      );
    })[0];
}

function getTrackEntry(trackId, voiceSig) {
  const idx = ensureLoaded();
  const key = makeTrackKey(voiceSig, trackId);
  if (!key || !idx.tracks[key]) return null;
  pruneBrokenTrackVersions(idx, key);
  return idx.tracks[key] ? cloneTrackEntry(idx.tracks[key]) : null;
}

function getTrackLiner(
  trackId,
  voiceSig,
  { requireAudio = true, allowTextHydration = false, now = Date.now() } = {}
) {
  const idx = ensureLoaded();
  const key = makeTrackKey(voiceSig, trackId);
  if (!key || !idx.tracks[key]) return null;

  pruneBrokenTrackVersions(idx, key);
  const entry = idx.tracks[key];
  if (!entry || !Array.isArray(entry.versions) || entry.versions.length === 0) return null;

  const audioVersions = entry.versions.filter((v) => v.hasAudio);
  const textVersions = entry.versions.filter((v) => !v.hasAudio);

  let chosen = null;
  let needsAudioHydration = false;

  if (requireAudio) {
    if (audioVersions.length > 0) {
      chosen = selectBestVersion(audioVersions);
    } else if (allowTextHydration && textVersions.length > 0) {
      chosen = selectBestVersion(textVersions);
      needsAudioHydration = true;
    } else {
      return null;
    }
  } else {
    chosen = selectBestVersion(entry.versions);
  }

  if (!chosen) return null;

  return {
    key,
    trackId: entry.trackId,
    voiceSigHash: entry.voiceSigHash,
    hostId: entry.hostId,
    language: entry.language,
    speaker: entry.speaker,
    angle: chosen.angle,
    segmentType: chosen.segmentType || 'track_story',
    segmentTitle: chosen.segmentTitle || '',
    say: chosen.say || chosen.parts.map((p) => p.text).join(' '),
    parts: chosen.parts.map((p) => ({ ...p })),
    hasAudio: Boolean(chosen.hasAudio),
    needsAudioHydration,
    playCount: Number(chosen.playCount) || 0,
    lastUsedAt: Number(chosen.lastUsedAt) || 0,
    checkedAt: now,
    entry: cloneTrackEntry(entry),
    version: cloneTrackVersion(chosen),
  };
}

function findCachedTrackHosts(
  trackId,
  { language = 'zh', customSpeaker = '', requireAudio = true, allowTextHydration = false } = {}
) {
  const idStr = String(trackId ?? '').trim();
  if (!idStr) return [];
  const idx = ensureLoaded();
  const pool = hosts.getHostsByLanguage(language);
  const results = [];

  for (const h of pool) {
    const voiceSig = buildVoiceSig(h, { customSpeaker });
    const key = makeTrackKey(voiceSig.hash, idStr);
    if (!idx.tracks[key]) continue;
    pruneBrokenTrackVersions(idx, key);
    const entry = idx.tracks[key];
    if (!entry || !entry.versions.length) continue;

    const audioCount = entry.versions.filter((v) => v.hasAudio).length;
    const eligibleCount = requireAudio
      ? allowTextHydration
        ? entry.versions.length
        : audioCount
      : entry.versions.length;
    if (eligibleCount <= 0) continue;

    const totalPlayCount = entry.versions.reduce((acc, v) => acc + (Number(v.playCount) || 0), 0);
    const lastUsedAt = entry.versions.reduce((max, v) => Math.max(max, Number(v.lastUsedAt) || 0), 0);

    results.push({
      hostId: h.id,
      host: h,
      voiceSig,
      key,
      versionCount: eligibleCount,
      hasAudio: audioCount > 0,
      totalPlayCount,
      lastUsedAt,
    });
  }

  results.sort((a, b) => a.totalPlayCount - b.totalPlayCount || a.lastUsedAt - b.lastUsedAt);
  return results;
}

function countTrackVersionsAcrossHosts(trackId, { language = '', customSpeaker = '' } = {}) {
  const idStr = String(trackId ?? '').trim();
  if (!idStr) return 0;
  const idx = ensureLoaded();
  let total = 0;

  if (language) {
    const pool = hosts.getHostsByLanguage(language);
    for (const h of pool) {
      const voiceSig = buildVoiceSig(h, { customSpeaker });
      const key = makeTrackKey(voiceSig.hash, idStr);
      if (!idx.tracks[key]) continue;
      pruneBrokenTrackVersions(idx, key);
      total += idx.tracks[key]?.versions?.length || 0;
    }
    return total;
  }

  for (const key of Object.keys(idx.tracks)) {
    const entry = idx.tracks[key];
    if (!entry || String(entry.trackId) !== idStr) continue;
    if (customSpeaker && entry.speaker !== String(customSpeaker).trim()) continue;
    pruneBrokenTrackVersions(idx, key);
    total += idx.tracks[key]?.versions?.length || 0;
  }
  return total;
}

function pickNextTrackAngle(entry) {
  const existing = new Set(
    (Array.isArray(entry?.versions) ? entry.versions : []).map((v) => String(v?.angle || '').trim())
  );
  for (const angle of TRACK_ANGLES) {
    if (!existing.has(angle)) return angle;
  }
  return null;
}

function shouldGenerateNextTrackAngle(
  entry,
  { isDiscovery = false, acrossHostsCount = null, isRotationMode = false } = {}
) {
  const effectiveDiscovery = Boolean(isDiscovery || entry?.isDiscovery);
  const maxAcross = effectiveDiscovery
    ? MAX_DISCOVERY_VERSIONS
    : MAX_ROTATION_TRACK_VERSIONS_ACROSS_HOSTS;

  if (acrossHostsCount !== null && acrossHostsCount !== undefined) {
    if (Number(acrossHostsCount) >= maxAcross) return false;
  }

  const versions = Array.isArray(entry?.versions) ? entry.versions : [];
  const maxForHost = effectiveDiscovery
    ? MAX_DISCOVERY_VERSIONS
    : isRotationMode
      ? MAX_ROTATION_TRACK_VERSIONS_PER_HOST
      : MAX_TRACK_VERSIONS;

  if (versions.length >= maxForHost) return false;
  if (versions.length === 0) return true;
  if (!pickNextTrackAngle(entry)) return false;

  return versions.every((v) => (Number(v?.playCount) || 0) >= 2);
}

function saveTrackLiner({
  track,
  angle = 'arrangement',
  voiceSig,
  segmentType = 'track_story',
  segmentTitle = '',
  say = '',
  parts = [],
  startEpoch = undefined,
  requireAudio = true,
  now = Date.now(),
} = {}) {
  const sig = normalizeVoiceSigObj(voiceSig);
  const trackId = String(track?.id ?? track?.trackId ?? '').trim();
  const idx = ensureLoaded();
  if (!sig || !sig.hash || !trackId) {
    cleanupUncommittedFiles(parts, 'tracks', idx);
    return { saved: false, reason: 'invalid_args' };
  }

  if (startEpoch !== undefined && startEpoch !== null && Number(startEpoch) !== getEpoch('tracks')) {
    cleanupUncommittedFiles(parts, 'tracks', idx);
    return { saved: false, reason: 'stale_epoch' };
  }

  const validated = validateAndNormalizeParts(parts, 'tracks', { requireAudio });
  if (!validated.ok) {
    cleanupUncommittedFiles(parts, 'tracks', idx);
    return { saved: false, reason: validated.reason };
  }

  const key = makeTrackKey(sig.hash, trackId);
  const safeAngle = TRACK_ANGLES.includes(angle) ? angle : 'arrangement';
  const cleanSay = String(say || '').trim() || validated.parts.map((p) => p.text).join(' ');

  let entry = idx.tracks[key];
  if (!entry) {
    entry = {
      key,
      trackId,
      trackName: String(track?.name || '').trim(),
      artist: String(track?.artist || '').trim(),
      album: String(track?.album || '').trim(),
      isDiscovery: Boolean(track?.isDiscovery),
      voiceSigHash: sig.hash,
      hostId: sig.hostId,
      language: sig.language,
      speaker: sig.speaker,
      createdAt: now,
      updatedAt: now,
      versions: [],
    };
    idx.tracks[key] = entry;
  } else {
    if (track?.name) entry.trackName = String(track.name).trim();
    if (track?.artist) entry.artist = String(track.artist).trim();
    if (track?.album) entry.album = String(track.album).trim();
    if (track?.isDiscovery !== undefined) entry.isDiscovery = Boolean(track.isDiscovery);
    entry.updatedAt = now;
  }

  const existingIdx = entry.versions.findIndex((v) => v.angle === safeAngle);
  let oldFiles = [];
  let savedVersion;

  if (existingIdx !== -1) {
    const prev = entry.versions[existingIdx];
    oldFiles = (prev.parts || []).map((p) => p.file).filter(Boolean);
    savedVersion = {
      angle: safeAngle,
      segmentType: String(segmentType || prev.segmentType || 'track_story'),
      segmentTitle: String(segmentTitle || prev.segmentTitle || ''),
      say: cleanSay,
      parts: validated.parts,
      hasAudio: validated.hasAudio,
      totalBytes: validated.totalBytes,
      playCount: Number(prev.playCount) || 0,
      createdAt: Number(prev.createdAt) || now,
      lastUsedAt: Number(prev.lastUsedAt) || now,
    };
    entry.versions[existingIdx] = savedVersion;
  } else {
    savedVersion = {
      angle: safeAngle,
      segmentType: String(segmentType || 'track_story'),
      segmentTitle: String(segmentTitle || ''),
      say: cleanSay,
      parts: validated.parts,
      hasAudio: validated.hasAudio,
      totalBytes: validated.totalBytes,
      playCount: 0,
      createdAt: now,
      lastUsedAt: now,
    };
    entry.versions.push(savedVersion);
  }

  if (oldFiles.length) {
    unlinkFilesNotReferenced(oldFiles, idx);
  }

  if (computeTotalIndexedBytes(idx) > getMaxVoiceAssetsBytes()) {
    evictIfNeeded({ now, protectedFiles: validated.parts });
  }
  flushNow();
  if (savedVersion.hasAudio) {
    notifyAssetSaved({ bucket: 'tracks', key });
  }

  return {
    saved: true,
    key,
    entry: cloneTrackEntry(entry),
    version: cloneTrackVersion(savedVersion),
  };
}

function hydrateTrackVersionAudio({
  key = '',
  trackId = '',
  voiceSig = null,
  angle = '',
  parts = [],
  startEpoch = undefined,
  now = Date.now(),
} = {}) {
  const idx = ensureLoaded();
  if (startEpoch !== undefined && startEpoch !== null && Number(startEpoch) !== getEpoch('tracks')) {
    cleanupUncommittedFiles(parts, 'tracks', idx);
    return { saved: false, ok: false, reason: 'stale_epoch' };
  }

  const resolvedKey = String(key || '').trim() || makeTrackKey(voiceSig, trackId);
  const entry = resolvedKey ? idx.tracks[resolvedKey] : null;
  if (!entry || !Array.isArray(entry.versions)) {
    cleanupUncommittedFiles(parts, 'tracks', idx);
    return { saved: false, ok: false, reason: 'not_found' };
  }

  const version = entry.versions.find((v) => v.angle === angle);
  if (!version) {
    cleanupUncommittedFiles(parts, 'tracks', idx);
    return { saved: false, ok: false, reason: 'version_not_found' };
  }

  const validated = validateAndNormalizeParts(parts, 'tracks', { requireAudio: true });
  if (!validated.ok) {
    cleanupUncommittedFiles(parts, 'tracks', idx);
    return { saved: false, ok: false, reason: validated.reason };
  }

  const oldFiles = (version.parts || []).map((p) => p.file).filter(Boolean);
  version.parts = validated.parts;
  version.hasAudio = true;
  version.totalBytes = validated.totalBytes;
  entry.updatedAt = now;

  if (oldFiles.length) {
    unlinkFilesNotReferenced(oldFiles, idx);
  }

  if (computeTotalIndexedBytes(idx) > getMaxVoiceAssetsBytes()) {
    evictIfNeeded({ now, protectedFiles: validated.parts });
  }
  flushNow();
  notifyAssetSaved({ bucket: 'tracks', key: resolvedKey });

  return {
    saved: true,
    ok: true,
    key: resolvedKey,
    version: cloneTrackVersion(version),
    parts: version.parts.map((p) => ({ ...p })),
  };
}

function markTrackVersionPlayed(key, angle, now = Date.now()) {
  const idx = ensureLoaded();
  const resolvedKey =
    typeof key === 'object' && key !== null
      ? makeTrackKey(key.voiceSig, key.trackId)
      : String(key || '').trim();
  const entry = resolvedKey ? idx.tracks[resolvedKey] : null;
  if (!entry || !Array.isArray(entry.versions)) return null;

  const version = entry.versions.find((v) => v.angle === angle);
  if (!version) return null;

  version.playCount = (Number(version.playCount) || 0) + 1;
  version.lastUsedAt = now;
  entry.updatedAt = now;
  scheduleFlush();

  return {
    key: resolvedKey,
    angle: version.angle,
    playCount: version.playCount,
    lastUsedAt: version.lastUsedAt,
  };
}

// =========================================================================
// Feature Assets (features/)
// =========================================================================

function makeFeatureIndexKey(voiceSig, featureKey) {
  const sigHash = extractVoiceSigHash(voiceSig);
  const fKey = String(featureKey || '').trim();
  if (!sigHash || !fKey) return '';
  return `${sigHash}:${fKey}`;
}

function buildFeatureFactFingerprint(chapters = []) {
  const list = Array.isArray(chapters) ? chapters : [];
  const raw = list
    .map((c) => {
      if (Array.isArray(c?.tracks)) {
        return c.tracks
          .map((t) => String(typeof t === 'object' ? (t?.id ?? t?.trackId ?? '') : (t ?? '')))
          .join(',');
      }
      if (Array.isArray(c?.trackIds)) {
        return c.trackIds.map((id) => String(id ?? '')).join(',');
      }
      return '';
    })
    .join('|');
  return md5Hex(raw, 32);
}

function collectFeatureAssetFiles(chapters = [], closing = null) {
  const files = [];
  for (const ch of Array.isArray(chapters) ? chapters : []) {
    for (const p of Array.isArray(ch?.parts) ? ch.parts : []) {
      if (p?.file || p?.ttsUrl || p?.url) files.push(p.file || p.ttsUrl || p.url);
    }
  }
  for (const p of Array.isArray(closing?.parts) ? closing.parts : []) {
    if (p?.file || p?.ttsUrl || p?.url) files.push(p.file || p.ttsUrl || p.url);
  }
  return files;
}

function cloneFeatureEntry(entry) {
  if (!entry) return null;
  return {
    ...entry,
    trackIds: Array.isArray(entry.trackIds) ? entry.trackIds.slice() : [],
    artists: Array.isArray(entry.artists) ? entry.artists.slice() : [],
    chapters: Array.isArray(entry.chapters)
      ? entry.chapters.map((ch) => ({
          ...ch,
          trackIds: Array.isArray(ch.trackIds) ? ch.trackIds.slice() : [],
          parts: Array.isArray(ch.parts) ? ch.parts.map((p) => ({ ...p })) : [],
        }))
      : [],
    closing: entry.closing
      ? {
          ...entry.closing,
          parts: Array.isArray(entry.closing.parts) ? entry.closing.parts.map((p) => ({ ...p })) : [],
        }
      : null,
  };
}

function verifyFeatureEntryHealth(idx, key, { requireAudio = true } = {}) {
  const entry = idx.features[key];
  if (!entry || entry.complete !== true) return false;
  if (!Array.isArray(entry.chapters) || entry.chapters.length === 0 || !entry.closing) {
    delete idx.features[key];
    flushNow();
    return false;
  }

  const allParts = [];
  for (const ch of entry.chapters) {
    if (!Array.isArray(ch?.parts) || ch.parts.length === 0) {
      allParts.push(null);
    } else {
      for (const p of ch.parts) allParts.push(p);
    }
  }
  if (!Array.isArray(entry.closing.parts) || entry.closing.parts.length === 0) {
    allParts.push(null);
  } else {
    for (const p of entry.closing.parts) allParts.push(p);
  }

  let ok = true;
  let bytesSum = 0;
  for (const p of allParts) {
    if (!p || !String(p.text || '').trim()) {
      ok = false;
      break;
    }
    const expectsAudio = requireAudio || Boolean(p.file || p.ttsUrl);
    if (expectsAudio) {
      const health = checkAssetFileHealth(p.file || p.ttsUrl, 'features');
      if (!health.ok) {
        ok = false;
        break;
      }
      p.file = health.rel;
      p.ttsUrl = toAssetUrl(health.rel);
      p.bytes = health.bytes;
      bytesSum += health.bytes;
    }
  }

  if (!ok) {
    const files = collectFeatureAssetFiles(entry.chapters, entry.closing);
    delete idx.features[key];
    if (files.length) unlinkFilesNotReferenced(files, idx);
    flushNow();
    return false;
  }

  entry.totalBytes = bytesSum;
  return true;
}

function getFeatureAsset(
  featureKey,
  voiceSig,
  { factFingerprint = '', requireAudio = true, now = Date.now() } = {}
) {
  const idx = ensureLoaded();
  const key = makeFeatureIndexKey(voiceSig, featureKey);
  if (!key || !idx.features[key]) return null;

  const entry = idx.features[key];
  if (entry.complete !== true) return null;
  if (factFingerprint && entry.factFingerprint !== factFingerprint) return null;

  if (!verifyFeatureEntryHealth(idx, key, { requireAudio })) return null;
  const fresh = idx.features[key];
  if (!fresh) return null;

  return {
    ...cloneFeatureEntry(fresh),
    checkedAt: now,
  };
}

function findCachedFeatureHost(
  featureKey,
  { language = 'zh', customSpeaker = '', factFingerprint = '', requireAudio = true } = {}
) {
  const fKey = String(featureKey || '').trim();
  if (!fKey) return null;
  const pool = hosts.getHostsByLanguage(language);
  const matches = [];

  for (const h of pool) {
    const voiceSig = buildVoiceSig(h, { customSpeaker });
    const feature = getFeatureAsset(fKey, voiceSig, { factFingerprint, requireAudio });
    if (!feature) continue;
    matches.push({
      hostId: h.id,
      host: h,
      voiceSig,
      feature,
      lastUsedAt: Number(feature.lastUsedAt) || 0,
    });
  }

  if (!matches.length) return null;
  matches.sort((a, b) => b.lastUsedAt - a.lastUsedAt);
  const picked = matches[0];
  return {
    hostId: picked.hostId,
    host: picked.host,
    voiceSig: picked.voiceSig,
    feature: picked.feature,
  };
}

function saveFeatureAsset({
  featureKey,
  kind,
  title = '',
  artist = '',
  trackIds = null,
  voiceSig,
  factFingerprint = '',
  chapters = [],
  closing = null,
  complete = true,
  startEpoch = undefined,
  requireAudio = true,
  now = Date.now(),
} = {}) {
  const candidateFiles = collectFeatureAssetFiles(chapters, closing);
  const sig = normalizeVoiceSigObj(voiceSig);
  const fKey = String(featureKey || '').trim();
  const idx = ensureLoaded();

  if (kind !== 'album' && kind !== 'album_vinyl' && kind !== 'artist') {
    cleanupUncommittedFiles(candidateFiles, 'features', idx);
    return { saved: false, reason: 'unsupported_kind' };
  }
  if (!complete) {
    cleanupUncommittedFiles(candidateFiles, 'features', idx);
    return { saved: false, reason: 'incomplete_feature' };
  }
  if (!sig || !sig.hash || !fKey) {
    cleanupUncommittedFiles(candidateFiles, 'features', idx);
    return { saved: false, reason: 'invalid_args' };
  }
  if (startEpoch !== undefined && startEpoch !== null && Number(startEpoch) !== getEpoch('features')) {
    cleanupUncommittedFiles(candidateFiles, 'features', idx);
    return { saved: false, reason: 'stale_epoch' };
  }
  if (!Array.isArray(chapters) || chapters.length === 0 || !closing) {
    cleanupUncommittedFiles(candidateFiles, 'features', idx);
    return { saved: false, reason: 'incomplete_feature' };
  }

  const normalizedChapters = [];
  const trackIdSet = new Set(Array.isArray(trackIds) ? trackIds.map((id) => String(id).trim()).filter(Boolean) : []);
  const artistSet = new Set();
  if (artist) artistSet.add(String(artist).trim());
  let totalBytes = 0;

  for (let i = 0; i < chapters.length; i++) {
    const ch = chapters[i];
    const validated = validateAndNormalizeParts(ch?.parts, 'features', { requireAudio });
    if (!validated.ok) {
      cleanupUncommittedFiles(candidateFiles, 'features', idx);
      return { saved: false, reason: validated.reason };
    }
    const chTrackIds = [];
    if (Array.isArray(ch?.tracks)) {
      for (const tr of ch.tracks) {
        const tid = String(typeof tr === 'object' ? (tr?.id ?? tr?.trackId ?? '') : tr).trim();
        if (tid) {
          chTrackIds.push(tid);
          trackIdSet.add(tid);
        }
        if (tr && typeof tr === 'object' && tr.artist) {
          artistSet.add(String(tr.artist).trim());
        }
      }
    } else if (Array.isArray(ch?.trackIds)) {
      for (const tid of ch.trackIds) {
        const s = String(tid ?? '').trim();
        if (s) {
          chTrackIds.push(s);
          trackIdSet.add(s);
        }
      }
    }

    const chIndex = state.toFiniteOrNull(ch?.index);
    normalizedChapters.push({
      index: chIndex !== null ? chIndex : i,
      title: String(ch?.title || '').trim(),
      segmentType: String(ch?.segmentType || (i === 0 ? 'feature_intro' : 'feature_chapter')),
      segmentTitle: String(ch?.segmentTitle || ch?.title || '').trim(),
      say: String(ch?.say || '').trim() || validated.parts.map((p) => p.text).join(' '),
      parts: validated.parts,
      trackIds: chTrackIds,
    });
    totalBytes += validated.totalBytes;
  }

  const validatedClosing = validateAndNormalizeParts(closing?.parts, 'features', { requireAudio });
  if (!validatedClosing.ok) {
    cleanupUncommittedFiles(candidateFiles, 'features', idx);
    return { saved: false, reason: validatedClosing.reason };
  }
  totalBytes += validatedClosing.totalBytes;

  const normalizedClosing = {
    segmentType: String(closing?.segmentType || 'feature_outro'),
    segmentTitle: String(closing?.segmentTitle || '').trim(),
    say: String(closing?.say || '').trim() || validatedClosing.parts.map((p) => p.text).join(' '),
    parts: validatedClosing.parts,
  };

  const key = makeFeatureIndexKey(sig.hash, fKey);
  const oldEntry = idx.features[key];
  const oldFiles = oldEntry ? collectFeatureAssetFiles(oldEntry.chapters, oldEntry.closing) : [];

  const entry = {
    key,
    featureKey: fKey,
    kind,
    title: String(title || '').trim(),
    artist: String(artist || '').trim(),
    artists: Array.from(artistSet).filter(Boolean),
    trackIds: Array.from(trackIdSet),
    voiceSigHash: sig.hash,
    hostId: sig.hostId,
    language: sig.language,
    speaker: sig.speaker,
    factFingerprint: String(factFingerprint || '').trim() || buildFeatureFactFingerprint(chapters),
    complete: true,
    chapters: normalizedChapters,
    closing: normalizedClosing,
    totalBytes,
    playCount: 0,
    createdAt: now,
    lastUsedAt: now,
  };

  idx.features[key] = entry;
  if (oldFiles.length) {
    unlinkFilesNotReferenced(oldFiles, idx);
  }

  const newFeatureFiles = collectFeatureAssetFiles(entry.chapters, entry.closing);
  if (computeTotalIndexedBytes(idx) > getMaxVoiceAssetsBytes()) {
    evictIfNeeded({ now, protectedFiles: newFeatureFiles });
  }
  flushNow();
  notifyAssetSaved({ bucket: 'features', key });

  return {
    saved: true,
    key,
    feature: cloneFeatureEntry(entry),
  };
}

function markFeaturePlayed(key, now = Date.now()) {
  const idx = ensureLoaded();
  const resolvedKey =
    typeof key === 'object' && key !== null
      ? makeFeatureIndexKey(key.voiceSig, key.featureKey)
      : String(key || '').trim();
  const entry = resolvedKey ? idx.features[resolvedKey] : null;
  if (!entry) return null;

  entry.playCount = (Number(entry.playCount) || 0) + 1;
  entry.lastUsedAt = now;
  scheduleFlush();

  return {
    key: resolvedKey,
    playCount: entry.playCount,
    lastUsedAt: entry.lastUsedAt,
  };
}

// =========================================================================
// Short-Lived Time & Weather Stingers (stingers/)
// =========================================================================

function getStingerTtlMs(contextKind) {
  return contextKind === 'hourly' ? HOURLY_STINGER_TTL_MS : STINGER_TTL_MS;
}

function cloneStingerBucket(bucket) {
  if (!bucket) return null;
  return {
    ...bucket,
    variants: Array.isArray(bucket.variants) ? bucket.variants.map((v) => ({ ...v })) : [],
  };
}

function getStinger(bucketKey, { now = Date.now(), requireAudio = true } = {}) {
  const bKey = String(bucketKey || '').trim();
  if (!bKey) return null;
  const idx = ensureLoaded();
  const bucket = idx.stingers[bKey];
  if (!bucket || !Array.isArray(bucket.variants) || bucket.variants.length === 0) return null;

  const ttlMs = getStingerTtlMs(bucket.contextKind);
  const surviving = [];
  const deadFiles = [];
  let mutated = false;

  for (const v of bucket.variants) {
    if (!v || !String(v.text || '').trim()) {
      mutated = true;
      continue;
    }
    const age = now - (Number(v.createdAt) || 0);
    if (age > ttlMs) {
      if (v.file || v.ttsUrl) deadFiles.push(v.file || v.ttsUrl);
      mutated = true;
      continue;
    }
    if (requireAudio) {
      const health = checkAssetFileHealth(v.file || v.ttsUrl, 'stingers');
      if (!health.ok) {
        if (health.rel) deadFiles.push(health.rel);
        mutated = true;
        continue;
      }
      v.file = health.rel;
      v.ttsUrl = toAssetUrl(health.rel);
      v.bytes = health.bytes;
    }
    surviving.push(v);
  }

  if (mutated) {
    bucket.variants = surviving;
    if (surviving.length === 0) {
      delete idx.stingers[bKey];
    }
    if (deadFiles.length) {
      unlinkFilesNotReferenced(deadFiles, idx);
    }
    flushNow();
  }

  if (!surviving.length) return null;
  const chosen = selectBestVersion(surviving);
  if (!chosen) return null;

  return {
    bucketKey: bKey,
    contextKind: bucket.contextKind,
    slotId: bucket.slotId,
    weatherBucket: bucket.weatherBucket,
    text: chosen.text,
    file: chosen.file,
    ttsUrl: chosen.ttsUrl,
    bytes: Number(chosen.bytes) || 0,
    playCount: Number(chosen.playCount) || 0,
    variant: { ...chosen },
    bucket: cloneStingerBucket(bucket),
    variantsCount: surviving.length,
  };
}

function shouldGenerateNextStinger(bucketEntry, now = Date.now()) {
  const bucket =
    typeof bucketEntry === 'string'
      ? ensureLoaded().stingers[String(bucketEntry).trim()]
      : bucketEntry;
  if (!bucket || !Array.isArray(bucket.variants) || bucket.variants.length === 0) {
    return true;
  }
  const ttlMs = getStingerTtlMs(bucket.contextKind);
  const live = bucket.variants.filter((v) => v && now - (Number(v.createdAt) || 0) <= ttlMs);
  if (live.length === 0) return true;
  if (live.length >= MAX_STINGERS_PER_BUCKET) return false;
  return live.every((v) => (Number(v.playCount) || 0) >= 2);
}

function saveStinger({
  bucketKey,
  contextKind = 'transition',
  slotId = '',
  weatherBucket = 'none',
  voiceSig = null,
  text = '',
  file = '',
  ttsUrl = '',
  bytes = 0,
  startEpoch = undefined,
  requireAudio = true,
  now = Date.now(),
} = {}) {
  const bKey = String(bucketKey || '').trim();
  const cleanText = String(text || '').trim();
  const candidateRef = file || ttsUrl;
  const idx = ensureLoaded();

  if (!bKey || !cleanText) {
    cleanupUncommittedFiles([candidateRef], 'stingers', idx);
    return { saved: false, reason: 'invalid_args' };
  }

  if (!requireAudio) {
    // Spec §1: ttsEnabled: false 期间 stingers 跳过落盘以保持索引轻量
    cleanupUncommittedFiles([candidateRef], 'stingers', idx);
    return { saved: false, reason: 'tts_disabled' };
  }

  if (startEpoch !== undefined && startEpoch !== null && Number(startEpoch) !== getEpoch('stingers')) {
    cleanupUncommittedFiles([candidateRef], 'stingers', idx);
    return { saved: false, reason: 'stale_epoch' };
  }

  if (!String(ttsUrl || '').trim()) {
    cleanupUncommittedFiles([candidateRef], 'stingers', idx);
    return { saved: false, reason: 'incomplete_audio' };
  }

  const health = checkAssetFileHealth(candidateRef, 'stingers');
  if (!health.ok) {
    cleanupUncommittedFiles([candidateRef], 'stingers', idx);
    return { saved: false, reason: 'incomplete_audio' };
  }

  const kind = VALID_CONTEXT_KINDS.has(contextKind) ? contextKind : 'transition';
  const ttlMs = getStingerTtlMs(kind);

  let bucket = idx.stingers[bKey];
  if (!bucket) {
    bucket = {
      bucketKey: bKey,
      voiceSigHash: extractVoiceSigHash(voiceSig) || bKey.split(':')[0] || '',
      contextKind: kind,
      slotId: String(slotId || '').trim(),
      weatherBucket: String(weatherBucket || 'none').trim() || 'none',
      createdAt: now,
      updatedAt: now,
      variants: [],
    };
    idx.stingers[bKey] = bucket;
  } else {
    bucket.updatedAt = now;
  }

  const removedFiles = [];
  bucket.variants = bucket.variants.filter((v) => {
    const alive = v && now - (Number(v.createdAt) || 0) <= ttlMs;
    if (!alive && (v?.file || v?.ttsUrl)) {
      removedFiles.push(v.file || v.ttsUrl);
    }
    return alive;
  });

  const dupIdx = bucket.variants.findIndex(
    (v) => v.file === health.rel || v.text === cleanText
  );
  const variant = {
    text: cleanText,
    file: health.rel,
    ttsUrl: toAssetUrl(health.rel),
    bytes: Number(health.bytes) || Number(bytes) || 0,
    playCount: 0,
    createdAt: now,
    lastUsedAt: now,
  };

  if (dupIdx !== -1) {
    const prev = bucket.variants[dupIdx];
    if (prev.file && prev.file !== health.rel) removedFiles.push(prev.file);
    variant.playCount = Number(prev.playCount) || 0;
    bucket.variants[dupIdx] = variant;
  } else {
    while (bucket.variants.length >= MAX_STINGERS_PER_BUCKET) {
      bucket.variants.sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0));
      const evicted = bucket.variants.shift();
      if (evicted?.file) removedFiles.push(evicted.file);
    }
    bucket.variants.push(variant);
  }

  if (removedFiles.length) {
    unlinkFilesNotReferenced(removedFiles, idx);
  }

  if (computeTotalIndexedBytes(idx) > getMaxVoiceAssetsBytes()) {
    evictIfNeeded({ now, protectedFiles: [variant.file] });
  }
  flushNow();

  return {
    saved: true,
    bucketKey: bKey,
    variant: { ...variant },
    bucket: cloneStingerBucket(bucket),
  };
}

function markStingerPlayed(bucketKey, variantFile, now = Date.now()) {
  const bKey = String(bucketKey || '').trim();
  if (!bKey) return null;
  const idx = ensureLoaded();
  const bucket = idx.stingers[bKey];
  if (!bucket || !Array.isArray(bucket.variants)) return null;

  const targetRel = normalizeRelAssetFile(variantFile, 'stingers');
  const variant = bucket.variants.find(
    (v) => (targetRel && v.file === targetRel) || v.ttsUrl === variantFile || v.file === variantFile
  );
  if (!variant) return null;

  variant.playCount = (Number(variant.playCount) || 0) + 1;
  variant.lastUsedAt = now;
  bucket.updatedAt = now;
  scheduleFlush();

  return {
    bucketKey: bKey,
    file: variant.file,
    playCount: variant.playCount,
    lastUsedAt: variant.lastUsedAt,
  };
}

// =========================================================================
// Protected Files Collection & 500 MB LRU Eviction (Spec §1)
// =========================================================================

function collectProtectedRelFiles(explicitProtected) {
  const out = new Set();
  const add = (val) => {
    if (!val) return;
    if (typeof val === 'string') {
      const rel = normalizeRelAssetFile(val);
      if (rel) out.add(rel);
      return;
    }
    if (Array.isArray(val) || val instanceof Set) {
      for (const item of val) add(item);
      return;
    }
    if (typeof val === 'object') {
      if (val.file) add(val.file);
      if (val.ttsUrl) add(val.ttsUrl);
      if (val.url) add(val.url);
      if (val.relPath) add(val.relPath);
    }
  };
  add(explicitProtected);
  const now = Date.now();
  for (const [rel, exp] of syncProtectedFiles.entries()) {
    if (exp > now) out.add(rel);
    else syncProtectedFiles.delete(rel);
  }
  if (typeof protectedFilesProvider === 'function') {
    try {
      add(protectedFilesProvider());
    } catch (err) {
      console.warn(`[ChrisFM VoiceAssets] protectedFilesProvider 执行失败: ${err?.message || err}`);
    }
  }
  return out;
}

function computeTotalIndexedBytes(idx) {
  let total = 0;
  for (const entry of Object.values(idx.tracks || {})) {
    for (const v of Array.isArray(entry?.versions) ? entry.versions : []) {
      total += Number(v?.totalBytes) || 0;
    }
  }
  for (const entry of Object.values(idx.features || {})) {
    total += Number(entry?.totalBytes) || 0;
  }
  for (const bucket of Object.values(idx.stingers || {})) {
    for (const v of Array.isArray(bucket?.variants) ? bucket.variants : []) {
      total += Number(v?.bytes) || 0;
    }
  }
  return total;
}

function evictIfNeeded({
  maxBytes = getMaxVoiceAssetsBytes(),
  protectedFiles = null,
  now = Date.now(),
} = {}) {
  const idx = ensureLoaded();
  const budget = Math.max(1024, Number(maxBytes) || getMaxVoiceAssetsBytes());
  const protectedSet = collectProtectedRelFiles(protectedFiles);

  const stats = {
    removedExpiredStingers: 0,
    removedOrphans: 0,
    removedTmp: 0,
    removedTrackVersions: 0,
    removedFeatures: 0,
    totalBytes: 0,
    maxBytes: budget,
  };

  let mutated = false;

  // Stage 1: Expired stingers (90m normal / 55m hourly)
  const expiredStingerFiles = [];
  for (const bKey of Object.keys(idx.stingers || {})) {
    const bucket = idx.stingers[bKey];
    if (!bucket || !Array.isArray(bucket.variants)) {
      delete idx.stingers[bKey];
      mutated = true;
      continue;
    }
    const ttlMs = getStingerTtlMs(bucket.contextKind);
    const keep = [];
    for (const v of bucket.variants) {
      const expired = now - (Number(v?.createdAt) || 0) > ttlMs;
      const isProtected = Boolean(v?.file && protectedSet.has(v.file));
      if (expired && !isProtected) {
        if (v?.file) expiredStingerFiles.push(v.file);
        stats.removedExpiredStingers += 1;
        mutated = true;
      } else {
        keep.push(v);
      }
    }
    if (keep.length === 0) {
      delete idx.stingers[bKey];
      mutated = true;
    } else if (keep.length !== bucket.variants.length) {
      bucket.variants = keep;
      mutated = true;
    }
  }
  if (expiredStingerFiles.length) {
    unlinkFilesNotReferenced(expiredStingerFiles, idx);
  }

  // Stage 2: Orphan .mp3 files (unindexed) & stale .tmp files (> 5 min)
  const referenced = collectAllReferencedFiles(idx);
  const assetsRoot = getVoiceAssetsDir();
  for (const bucketName of VALID_BUCKETS) {
    const dir = path.join(assetsRoot, bucketName);
    if (!fs.existsSync(dir)) continue;
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      const fullPath = path.join(dir, name);
      let st;
      try {
        st = fs.statSync(fullPath);
      } catch {
        continue;
      }
      if (!st.isFile()) continue;

      if (name.includes('.tmp')) {
        if (now - st.mtimeMs > STALE_TMP_MS) {
          try {
            fs.unlinkSync(fullPath);
            stats.removedTmp += 1;
          } catch {
            // ignore locked tmp
          }
        }
        continue;
      }

      if (!name.endsWith('.mp3')) continue;
      const rel = `${bucketName}/${name}`;
      if (!referenced.has(rel) && !protectedSet.has(rel) && now - st.mtimeMs > STALE_TMP_MS) {
        try {
          fs.unlinkSync(fullPath);
          stats.removedOrphans += 1;
        } catch {
          // ignore locked file
        }
      }
    }
  }

  let totalBytes = computeTotalIndexedBytes(idx);

  // Stage 3: Non-protected LRU track single versions (oldest lastUsedAt first)
  if (totalBytes > budget) {
    const trackCandidates = [];
    for (const key of Object.keys(idx.tracks || {})) {
      const entry = idx.tracks[key];
      for (const v of Array.isArray(entry?.versions) ? entry.versions : []) {
        const bytes = Number(v?.totalBytes) || 0;
        if (bytes <= 0) continue;
        const files = (v.parts || []).map((p) => p.file).filter(Boolean);
        if (files.some((f) => protectedSet.has(f))) continue;
        trackCandidates.push({
          key,
          angle: v.angle,
          bytes,
          files,
          lastUsedAt: Number(v.lastUsedAt) || 0,
          createdAt: Number(v.createdAt) || 0,
        });
      }
    }

    trackCandidates.sort((a, b) => a.lastUsedAt - b.lastUsedAt || a.createdAt - b.createdAt);

    for (const cand of trackCandidates) {
      if (totalBytes <= budget) break;
      const entry = idx.tracks[cand.key];
      if (!entry || !Array.isArray(entry.versions)) continue;
      const vIdx = entry.versions.findIndex((v) => v.angle === cand.angle);
      if (vIdx === -1) continue;
      entry.versions.splice(vIdx, 1);
      if (entry.versions.length === 0) {
        delete idx.tracks[cand.key];
      }
      unlinkFilesNotReferenced(cand.files, idx);
      totalBytes -= cand.bytes;
      stats.removedTrackVersions += 1;
      mutated = true;
    }
  }

  // Stage 4: Non-protected LRU features (oldest lastUsedAt first)
  if (totalBytes > budget) {
    const featureCandidates = [];
    for (const key of Object.keys(idx.features || {})) {
      const entry = idx.features[key];
      const bytes = Number(entry?.totalBytes) || 0;
      if (bytes <= 0) continue;
      const files = collectFeatureAssetFiles(entry.chapters, entry.closing);
      if (files.some((f) => protectedSet.has(f))) continue;
      featureCandidates.push({
        key,
        bytes,
        files,
        lastUsedAt: Number(entry.lastUsedAt) || 0,
        createdAt: Number(entry.createdAt) || 0,
      });
    }

    featureCandidates.sort((a, b) => a.lastUsedAt - b.lastUsedAt || a.createdAt - b.createdAt);

    for (const cand of featureCandidates) {
      if (totalBytes <= budget) break;
      if (!idx.features[cand.key]) continue;
      delete idx.features[cand.key];
      unlinkFilesNotReferenced(cand.files, idx);
      totalBytes -= cand.bytes;
      stats.removedFeatures += 1;
      mutated = true;
    }
  }

  if (mutated) {
    flushNow();
  }

  stats.totalBytes = Math.max(0, computeTotalIndexedBytes(idx));
  return stats;
}

// =========================================================================
// Blocklist Purge, Stats & Scoped Clearing
// =========================================================================

function removeBlockedAssets(blocklist = null) {
  const bl = blocklist && typeof blocklist === 'object' ? blocklist : memory.getBlocklist(state);
  const blockedIds = Array.isArray(bl?.trackIds) ? bl.trackIds : [];
  const blockedArtists = Array.isArray(bl?.artists) ? bl.artists : [];
  if (!blockedIds.length && !blockedArtists.length) {
    return { removedTracks: 0, removedFeatures: 0, removedFiles: 0 };
  }

  const idx = ensureLoaded();
  const blockedIdSet = new Set(blockedIds.map((id) => String(id).trim()).filter(Boolean));
  const filesToDelete = [];
  let removedTracks = 0;
  let removedFeatures = 0;

  for (const key of Object.keys(idx.tracks || {})) {
    const entry = idx.tracks[key];
    if (!entry) continue;
    if (memory.isTrackBlocked({ id: entry.trackId, artist: entry.artist }, bl)) {
      for (const v of Array.isArray(entry.versions) ? entry.versions : []) {
        for (const p of Array.isArray(v?.parts) ? v.parts : []) {
          if (p?.file) filesToDelete.push(p.file);
        }
      }
      delete idx.tracks[key];
      removedTracks += 1;
    }
  }

  for (const key of Object.keys(idx.features || {})) {
    const entry = idx.features[key];
    if (!entry) continue;
    const entryTrackIds = new Set(Array.isArray(entry.trackIds) ? entry.trackIds.map(String) : []);
    for (const ch of Array.isArray(entry.chapters) ? entry.chapters : []) {
      for (const tid of Array.isArray(ch?.trackIds) ? ch.trackIds : []) {
        entryTrackIds.add(String(tid));
      }
    }
    let blocked = false;
    for (const tid of entryTrackIds) {
      if (blockedIdSet.has(tid)) {
        blocked = true;
        break;
      }
    }
    if (!blocked) {
      const candidateArtists = [entry.artist, ...(Array.isArray(entry.artists) ? entry.artists : [])]
        .filter(Boolean);
      if (entry.kind === 'artist' && entry.title) {
        candidateArtists.push(entry.title);
      }
      for (const ar of candidateArtists) {
        if (memory.isTrackBlocked({ id: '', artist: ar }, bl)) {
          blocked = true;
          break;
        }
      }
    }
    if (blocked) {
      filesToDelete.push(...collectFeatureAssetFiles(entry.chapters, entry.closing));
      delete idx.features[key];
      removedFeatures += 1;
    }
  }

  const removedFiles = filesToDelete.length ? unlinkFilesNotReferenced(filesToDelete, idx) : 0;
  if (removedTracks > 0 || removedFeatures > 0) {
    flushNow();
  }

  return { removedTracks, removedFeatures, removedFiles };
}

function getAssetStats() {
  const idx = ensureLoaded();
  const uniqueTrackIds = new Set();
  let trackVersionCount = 0;

  for (const entry of Object.values(idx.tracks || {})) {
    const versions = Array.isArray(entry?.versions) ? entry.versions : [];
    if (versions.length > 0) {
      uniqueTrackIds.add(String(entry.trackId));
      trackVersionCount += versions.length;
    }
  }

  let featureCount = 0;
  for (const entry of Object.values(idx.features || {})) {
    if (entry && entry.complete === true) featureCount += 1;
  }

  let stingerCount = 0;
  for (const bucket of Object.values(idx.stingers || {})) {
    stingerCount += Array.isArray(bucket?.variants) ? bucket.variants.length : 0;
  }

  return {
    trackCount: uniqueTrackIds.size,
    trackVersionCount,
    featureCount,
    stingerCount,
    totalBytes: computeTotalIndexedBytes(idx),
    maxBytes: getMaxVoiceAssetsBytes(),
  };
}

function clearAssets(scope = 'all') {
  const s = VALID_SCOPES.has(scope) ? scope : 'all';
  const idx = ensureLoaded();

  if (s === 'all') {
    clearEpochs.all += 1;
    clearEpochs.tracks += 1;
    clearEpochs.features += 1;
    clearEpochs.stingers += 1;
    inFlight.clear();
    inFlightScopes.clear();
  } else {
    clearEpochs[s] += 1;
    for (const k of Array.from(inFlight.keys())) {
      if (doesInFlightKeyMatchScope(k, s)) {
        inFlight.delete(k);
        inFlightScopes.delete(k);
      }
    }
  }

  const targetBuckets = s === 'all' ? ['tracks', 'features', 'stingers'] : [s];
  for (const bucket of targetBuckets) {
    idx[bucket] = {};
  }

  let removedFiles = 0;
  const protectedSet = collectProtectedRelFiles();
  const assetsRoot = getVoiceAssetsDir();
  for (const bucket of targetBuckets) {
    const dir = path.join(assetsRoot, bucket);
    if (!fs.existsSync(dir)) continue;
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.endsWith('.mp3') && !name.includes('.tmp')) continue;
      const rel = `${bucket}/${name}`;
      if (protectedSet.has(rel)) continue;
      const fullPath = path.join(dir, name);
      try {
        const st = fs.statSync(fullPath);
        if (st.isFile()) {
          fs.unlinkSync(fullPath);
          removedFiles += 1;
        }
      } catch {
        // best-effort unlink
      }
    }
  }

  flushNow();

  return {
    cleared: s,
    removedFiles,
    epochs: getClearEpochs(),
  };
}

// =========================================================================
// Lossless Bidirectional Sync Primitives (Permanent Tracks & Features Only)
// =========================================================================

const SAFE_SYNC_FILENAME_RE = /^[A-Za-z0-9_-]+\.mp3$/;

function isFeatureCandidateBetter(candidate, existing) {
  if (!candidate || typeof candidate !== 'object') return false;
  if (!existing || typeof existing !== 'object') return true;
  if (candidate.factFingerprint && existing.factFingerprint && candidate.factFingerprint === existing.factFingerprint) {
    return false;
  }
  const candCh = Array.isArray(candidate.chapters) ? candidate.chapters.length : 0;
  const existCh = Array.isArray(existing.chapters) ? existing.chapters.length : 0;
  if (candCh !== existCh) return candCh > existCh;
  const candCreated = Number(candidate.createdAt) || 0;
  const existCreated = Number(existing.createdAt) || 0;
  if (candCreated !== existCreated) return candCreated > existCreated;
  return String(candidate.factFingerprint || '') > String(existing.factFingerprint || '');
}

function writeSyncedAssetFile(bucket, filename, buffer) {
  const b = String(bucket || '').trim();
  const f = String(filename || '').trim();
  if (b !== 'tracks' && b !== 'features') {
    return { ok: false, reason: 'invalid_bucket' };
  }
  if (!SAFE_SYNC_FILENAME_RE.test(f)) {
    return { ok: false, reason: 'invalid_filename' };
  }
  if (!Buffer.isBuffer(buffer) || buffer.length < MIN_ASSET_AUDIO_BYTES) {
    return { ok: false, reason: 'audio_too_small' };
  }
  if (buffer.length > MAX_SYNC_FILE_BYTES) {
    return { ok: false, reason: 'audio_too_large' };
  }
  const rel = `${b}/${f}`;
  const absPath = resolveAssetAbsPath(rel);
  if (!absPath) {
    return { ok: false, reason: 'invalid_path' };
  }
  getBucketDir(b);
  try {
    if (fs.existsSync(absPath)) {
      const st = fs.statSync(absPath);
      if (st.isFile() && st.size >= MIN_ASSET_AUDIO_BYTES) {
        markSyncProtectedFile(rel);
        return { ok: true, existed: true, rel, bytes: st.size };
      }
    }
  } catch {
    // fall through to atomic write
  }
  const tmpPath = `${absPath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmpPath, buffer);
    fs.renameSync(tmpPath, absPath);
    markSyncProtectedFile(rel);
    return { ok: true, existed: false, rel, bytes: buffer.length };
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore
    }
    return { ok: false, reason: err?.message || 'write_failed' };
  }
}

function exportSyncManifest() {
  const idx = ensureLoaded();
  const tracks = {};
  for (const [key, entry] of Object.entries(idx.tracks || {})) {
    if (!entry || !Array.isArray(entry.versions)) continue;
    const healthyVersions = [];
    for (const v of entry.versions) {
      if (!v || !v.hasAudio || !Array.isArray(v.parts) || !v.parts.length) continue;
      const validated = validateAndNormalizeParts(v.parts, 'tracks', { requireAudio: true });
      if (!validated.ok) continue;
      healthyVersions.push({
        ...v,
        parts: validated.parts,
        hasAudio: true,
        totalBytes: validated.totalBytes,
      });
    }
    if (!healthyVersions.length) continue;
    tracks[key] = {
      ...entry,
      versions: healthyVersions,
    };
  }

  const features = {};
  for (const [key, entry] of Object.entries(idx.features || {})) {
    if (!entry || entry.complete !== true) continue;
    if (entry.kind !== 'album' && entry.kind !== 'album_vinyl' && entry.kind !== 'artist') continue;
    if (!Array.isArray(entry.chapters) || !entry.chapters.length || !entry.closing) continue;
    const cloned = cloneFeatureEntry(entry);
    let ok = true;
    let totalBytes = 0;
    for (const ch of cloned.chapters) {
      const validated = validateAndNormalizeParts(ch.parts, 'features', { requireAudio: true });
      if (!validated.ok) {
        ok = false;
        break;
      }
      ch.parts = validated.parts;
      totalBytes += validated.totalBytes;
    }
    if (!ok) continue;
    const closingVal = validateAndNormalizeParts(cloned.closing.parts, 'features', { requireAudio: true });
    if (!closingVal.ok) continue;
    cloned.closing.parts = closingVal.parts;
    totalBytes += closingVal.totalBytes;
    cloned.totalBytes = totalBytes;
    features[key] = cloned;
  }

  return {
    version: 1,
    updatedAt: idx.updatedAt || Date.now(),
    tracks,
    features,
    stats: getAssetStats(),
  };
}

function mergeSyncedAssets({ tracks = {}, features = {} } = {}, { now = Date.now() } = {}) {
  const idx = ensureLoaded();
  let mergedTracks = 0;
  let mergedVersions = 0;
  let mergedFeatures = 0;
  let skippedMissingFiles = 0;
  let mutated = false;
  const newlyProtected = [];

  if (tracks && typeof tracks === 'object') {
    for (const [rawKey, remote] of Object.entries(tracks)) {
      if (!remote || typeof remote !== 'object') continue;
      const trackId = String(remote.trackId ?? '').trim();
      const voiceSigHash = String(remote.voiceSigHash || '').trim();
      const key = makeTrackKey(voiceSigHash, trackId);
      if (!key || (rawKey && rawKey !== key)) continue;

      const remoteVersions = Array.isArray(remote.versions) ? remote.versions : [];
      const validatedVersions = [];
      for (const rv of remoteVersions) {
        const angle = String(rv?.angle || '').trim();
        if (!TRACK_ANGLES.includes(angle)) continue;
        const validated = validateAndNormalizeParts(rv.parts, 'tracks', { requireAudio: true });
        if (!validated.ok) {
          skippedMissingFiles += 1;
          continue;
        }
        const createdAt = state.toFiniteOrNull(rv.createdAt) ?? now;
        const lastUsedAt = state.toFiniteOrNull(rv.lastUsedAt) ?? createdAt;
        const playCount = Math.max(0, Math.floor(state.toFiniteOrNull(rv.playCount) ?? 0));
        validatedVersions.push({
          angle,
          segmentType: String(rv.segmentType || 'track_story'),
          segmentTitle: String(rv.segmentTitle || '').trim(),
          say: String(rv.say || '').trim() || validated.parts.map((p) => p.text).join(' '),
          parts: validated.parts,
          hasAudio: true,
          totalBytes: validated.totalBytes,
          playCount,
          createdAt,
          lastUsedAt,
        });
      }
      if (!validatedVersions.length) continue;

      const existing = idx.tracks[key];
      const maxVersions = remote.isDiscovery ? MAX_DISCOVERY_VERSIONS : MAX_TRACK_VERSIONS;
      if (!existing) {
        const kept = validatedVersions.slice(0, maxVersions);
        const createdAt = state.toFiniteOrNull(remote.createdAt) ?? now;
        idx.tracks[key] = {
          key,
          trackId,
          trackName: String(remote.trackName || '').trim(),
          artist: String(remote.artist || '').trim(),
          album: String(remote.album || '').trim(),
          isDiscovery: Boolean(remote.isDiscovery),
          voiceSigHash,
          hostId: String(remote.hostId || '').trim(),
          language: String(remote.language || '').trim(),
          speaker: String(remote.speaker || '').trim(),
          createdAt,
          updatedAt: now,
          versions: kept,
        };
        for (const v of kept) {
          for (const p of v.parts) newlyProtected.push(p.file);
        }
        mergedTracks += 1;
        mergedVersions += kept.length;
        mutated = true;
      } else {
        if (!Array.isArray(existing.versions)) existing.versions = [];
        let entryChanged = false;
        for (const rv of validatedVersions) {
          const localVer = existing.versions.find((v) => v.angle === rv.angle);
          if (localVer) {
            if (!localVer.hasAudio) {
              localVer.parts = rv.parts;
              localVer.hasAudio = true;
              localVer.totalBytes = rv.totalBytes;
              localVer.say = rv.say || localVer.say;
              localVer.segmentTitle = rv.segmentTitle || localVer.segmentTitle;
              localVer.playCount = Math.max(Number(localVer.playCount) || 0, rv.playCount);
              localVer.lastUsedAt = Math.max(Number(localVer.lastUsedAt) || 0, rv.lastUsedAt);
              for (const p of rv.parts) newlyProtected.push(p.file);
              mergedVersions += 1;
              entryChanged = true;
            } else {
              const nextPlays = Math.max(Number(localVer.playCount) || 0, rv.playCount);
              const nextUsed = Math.max(Number(localVer.lastUsedAt) || 0, rv.lastUsedAt);
              if (nextPlays !== localVer.playCount || nextUsed !== localVer.lastUsedAt) {
                localVer.playCount = nextPlays;
                localVer.lastUsedAt = nextUsed;
                entryChanged = true;
              }
            }
          } else if (existing.versions.length < maxVersions) {
            existing.versions.push(rv);
            for (const p of rv.parts) newlyProtected.push(p.file);
            mergedVersions += 1;
            entryChanged = true;
          }
        }
        if (entryChanged) {
          existing.updatedAt = now;
          mutated = true;
        }
      }
    }
  }

  if (features && typeof features === 'object') {
    for (const [rawKey, remote] of Object.entries(features)) {
      if (!remote || typeof remote !== 'object' || remote.complete !== true) continue;
      if (remote.kind !== 'album' && remote.kind !== 'album_vinyl' && remote.kind !== 'artist') continue;
      const featureKey = String(remote.featureKey || '').trim();
      const voiceSigHash = String(remote.voiceSigHash || '').trim();
      const key = makeFeatureIndexKey(voiceSigHash, featureKey);
      if (!key || (rawKey && rawKey !== key)) continue;
      if (!Array.isArray(remote.chapters) || !remote.chapters.length || !remote.closing) continue;

      const normalizedChapters = [];
      let totalBytes = 0;
      let valid = true;
      for (let i = 0; i < remote.chapters.length; i++) {
        const ch = remote.chapters[i];
        const validated = validateAndNormalizeParts(ch?.parts, 'features', { requireAudio: true });
        if (!validated.ok) {
          valid = false;
          skippedMissingFiles += 1;
          break;
        }
        const chIndex = state.toFiniteOrNull(ch?.index);
        normalizedChapters.push({
          index: chIndex !== null ? chIndex : i,
          title: String(ch?.title || '').trim(),
          segmentType: String(ch?.segmentType || (i === 0 ? 'feature_intro' : 'feature_chapter')),
          segmentTitle: String(ch?.segmentTitle || ch?.title || '').trim(),
          say: String(ch?.say || '').trim() || validated.parts.map((p) => p.text).join(' '),
          parts: validated.parts,
          trackIds: Array.isArray(ch?.trackIds) ? ch.trackIds.map((t) => String(t).trim()).filter(Boolean) : [],
        });
        totalBytes += validated.totalBytes;
      }
      if (!valid) continue;

      const closingVal = validateAndNormalizeParts(remote.closing.parts, 'features', { requireAudio: true });
      if (!closingVal.ok) {
        skippedMissingFiles += 1;
        continue;
      }
      totalBytes += closingVal.totalBytes;

      const createdAt = state.toFiniteOrNull(remote.createdAt) ?? now;
      const lastUsedAt = state.toFiniteOrNull(remote.lastUsedAt) ?? createdAt;
      const playCount = Math.max(0, Math.floor(state.toFiniteOrNull(remote.playCount) ?? 0));
      const factFingerprint =
        String(remote.factFingerprint || '').trim() || buildFeatureFactFingerprint(normalizedChapters);

      const candidate = {
        key,
        featureKey,
        kind: remote.kind,
        title: String(remote.title || '').trim(),
        artist: String(remote.artist || '').trim(),
        artists: Array.isArray(remote.artists) ? remote.artists.map((a) => String(a).trim()).filter(Boolean) : [],
        trackIds: Array.isArray(remote.trackIds) ? remote.trackIds.map((t) => String(t).trim()).filter(Boolean) : [],
        voiceSigHash,
        hostId: String(remote.hostId || '').trim(),
        language: String(remote.language || '').trim(),
        speaker: String(remote.speaker || '').trim(),
        factFingerprint,
        complete: true,
        chapters: normalizedChapters,
        closing: {
          segmentType: String(remote.closing.segmentType || 'feature_outro'),
          segmentTitle: String(remote.closing.segmentTitle || '').trim(),
          say: String(remote.closing.say || '').trim() || closingVal.parts.map((p) => p.text).join(' '),
          parts: closingVal.parts,
        },
        totalBytes,
        playCount,
        createdAt,
        lastUsedAt,
      };

      const existing = idx.features[key];
      if (!existing) {
        idx.features[key] = candidate;
        for (const f of collectFeatureAssetFiles(candidate.chapters, candidate.closing)) {
          newlyProtected.push(f);
        }
        mergedFeatures += 1;
        mutated = true;
      } else if (existing.factFingerprint === candidate.factFingerprint) {
        const nextPlays = Math.max(Number(existing.playCount) || 0, candidate.playCount);
        const nextUsed = Math.max(Number(existing.lastUsedAt) || 0, candidate.lastUsedAt);
        if (nextPlays !== existing.playCount || nextUsed !== existing.lastUsedAt) {
          existing.playCount = nextPlays;
          existing.lastUsedAt = nextUsed;
          mutated = true;
        }
      } else if (isFeatureCandidateBetter(candidate, existing)) {
        const oldFiles = collectFeatureAssetFiles(existing.chapters, existing.closing);
        candidate.playCount = Math.max(Number(existing.playCount) || 0, candidate.playCount);
        candidate.lastUsedAt = Math.max(Number(existing.lastUsedAt) || 0, candidate.lastUsedAt);
        idx.features[key] = candidate;
        if (oldFiles.length) unlinkFilesNotReferenced(oldFiles, idx);
        for (const f of collectFeatureAssetFiles(candidate.chapters, candidate.closing)) {
          newlyProtected.push(f);
        }
        mergedFeatures += 1;
        mutated = true;
      }
    }
  }

  if (mutated) {
    if (computeTotalIndexedBytes(idx) > getMaxVoiceAssetsBytes()) {
      evictIfNeeded({ now, protectedFiles: newlyProtected });
    }
    flushNow();
  }

  return {
    ok: true,
    mergedTracks,
    mergedVersions,
    mergedFeatures,
    skippedMissingFiles,
    stats: getAssetStats(),
  };
}

module.exports = {
  // Constants
  DEFAULT_MAX_VOICE_ASSETS_BYTES,
  MAX_VOICE_ASSETS_BYTES,
  STINGER_TTL_MS,
  HOURLY_STINGER_TTL_MS,
  MAX_TRACK_VERSIONS,
  MAX_DISCOVERY_VERSIONS,
  MAX_ROTATION_TRACK_VERSIONS_ACROSS_HOSTS,
  MAX_ROTATION_TRACK_VERSIONS_PER_HOST,
  MAX_STINGERS_PER_BUCKET,
  TRACK_ANGLES,
  MIN_ASSET_AUDIO_BYTES,
  EVERGREEN_TIME_RE,
  EVERGREEN_WEATHER_RE,
  EVERGREEN_PREV_TRACK_RE,

  // Path & Naming Helpers
  getMaxVoiceAssetsBytes,
  getVoiceAssetsDir,
  getVoiceAssetsIndexFile,
  getBucketDir,
  getBucketUrlPrefix,
  normalizeRelAssetFile,
  toAssetUrl,
  resolveAssetAbsPath,
  buildTrackFilePrefix,
  buildFeatureFilePrefix,
  buildStingerFilePrefix,

  // Signature, Weather Bucket & Validation
  buildVoiceSig,
  buildWeatherBucket,
  buildStingerBucketKey,
  collectEntityMaskTerms,
  validateEvergreenText,

  // State Machine, Epochs & Concurrency
  getEpoch,
  getClearEpochs,
  scheduleFlush,
  flushIndex,
  resetForTests,
  runSingleFlight,
  setProtectedFilesProvider,
  setOnAssetSavedHook,
  markSyncProtectedFile,
  evictIfNeeded,
  isFeatureCandidateBetter,
  writeSyncedAssetFile,
  exportSyncManifest,
  mergeSyncedAssets,

  // Track Assets
  makeTrackKey,
  getTrackEntry,
  getTrackLiner,
  findCachedTrackHosts,
  countTrackVersionsAcrossHosts,
  shouldGenerateNextTrackAngle,
  pickNextTrackAngle,
  saveTrackLiner,
  hydrateTrackVersionAudio,
  markTrackVersionPlayed,

  // Feature Assets
  makeFeatureIndexKey,
  buildFeatureFactFingerprint,
  getFeatureAsset,
  findCachedFeatureHost,
  saveFeatureAsset,
  markFeaturePlayed,
  cleanupTempAssetFiles,

  // Stinger Assets
  getStinger,
  shouldGenerateNextStinger,
  saveStinger,
  markStingerPlayed,

  // Blocklist & Admin
  removeBlockedAssets,
  getAssetStats,
  clearAssets,
};
