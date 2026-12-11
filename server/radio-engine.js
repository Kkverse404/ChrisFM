// ChrisFM Live Radio Engine:
// - SSE event hub (bridge-ready, weather-update, hourly-check, prewarm-ready)
// - Active host rotation tracking
// - Short-term cross-host handover state, 45-min weather cooldown, quiet window & sleep timer guards
// - Background opening set pre-warm cache (25-min TTL) with permanent blocklist hard filtering
// - Sequential draft-aware background bridge pre-synthesis cache
// - Top-of-hour (:00) atmosphere & weather check scheduler

const state = require('./state');
const hosts = require('./hosts');
const brain = require('./brain');
const tts = require('./tts');
const rotation = require('./rotation');
const selection = require('./selection');
const candidates = require('./candidates');
const autoDrift = require('./auto-drift');
const memory = require('./memory');
const artistBio = require('./artist-bio');
const access = require('./access');
const voiceAssets = require('./voice-assets');
const musicology = require('./musicology');
const agentMemory = require('./agent-memory');

const PREWARM_TTL_MS = 25 * 60 * 1000;
const WEATHER_MEM_TTL_MS = 35 * 60 * 1000;
const WEATHER_REFRESH_INTERVAL_MS = 25 * 60 * 1000;
const WEATHER_COOLDOWN_MS = 45 * 60 * 1000;
const USER_SCENE_TTL_MS = 90 * 60 * 1000;
const MODULAR_BEFORE_LIVE_RATIO = 4;
const CROSS_ENERGY_TUNE_WINDOW_MS = 5 * 60 * 1000;
const CROSS_ENERGY_DELTA_THRESHOLD = 0.45;
const MAX_BRIDGE_CACHE = 60;
const MAX_RECENT_TOPICS = 6;
const MAX_RECENT_SKIPS = 10;
const SSE_HEARTBEAT_MS = 25 * 1000;
const SSE_MAX_BUFFER_BYTES = 512 * 1024;
const SSE_MAX_STALLED_WRITES = 3;
const ADMIN_ONLY_SSE_EVENTS = new Set([
  'prewarm-ready',
  'enrichment-progress',
  'sleep-timer-updated',
  'blocklist-updated',
  'plan-updated',
  'slot-handover',
  'station-drifted',
  'bridge-ready',
  'station-tuned',
  'playlist-session-started',
  'playlist-session-ended',
]);

const toFiniteOrNull =
  typeof state.toFiniteOrNull === 'function'
    ? state.toFiniteOrNull
    : (val) => {
        if (
          val === null ||
          val === undefined ||
          (typeof val === 'string' && !val.trim()) ||
          typeof val === 'boolean' ||
          Array.isArray(val)
        ) {
          return null;
        }
        const n = Number(val);
        return Number.isFinite(n) ? n : null;
      };

function sanitizeWeatherForListener(weather) {
  if (!weather || typeof weather !== 'object') return weather;
  const { lat: _lat, lon: _lon, ...safe } = weather;
  return safe;
}

function slimStationForListener(st) {
  if (!st || typeof st !== 'object') return st;
  const stationsMod = getStationsModule();
  if (stationsMod && typeof stationsMod.slimStation === 'function') {
    return stationsMod.slimStation(st);
  }
  const trackCount = Array.isArray(st.trackIds)
    ? st.trackIds.length
    : toFiniteOrNull(st.trackCount) ?? 0;
  const rawStrength = toFiniteOrNull(st.strength);
  const strength =
    rawStrength !== null
      ? rawStrength
      : trackCount > 0
        ? Math.max(0.74, Math.min(0.96, 0.74 + Math.min(1, trackCount / 120) * 0.22))
        : 0.85;
  const { trackIds: _trackIds, ...rest } = st;
  return {
    ...rest,
    trackCount,
    strength,
  };
}

function sanitizeEventPayloadForListener(type, payload) {
  if (!payload || typeof payload !== 'object') return payload;
  if (type === 'weather-update') {
    return sanitizeWeatherForListener(payload);
  }
  if (type === 'stations-updated') {
    return {
      ...payload,
      ...(Array.isArray(payload.stations)
        ? { stations: payload.stations.map(slimStationForListener) }
        : {}),
      ...(payload.activeStation
        ? { activeStation: slimStationForListener(payload.activeStation) }
        : {}),
    };
  }
  if (type === 'hourly-check' && payload.weather) {
    return {
      ...payload,
      weather: sanitizeWeatherForListener(payload.weather),
    };
  }
  return payload;
}

const sseClients = new Set();
const prewarmCache = new Map();
const prewarmInFlight = new Map();
const bridgeCache = new Map();
const bridgeInFlight = new Map();

let lastHostId = '';
let currentNowPlaying = null;
let cachedWeather = null;
let cachedWeatherKey = '';
let cachedWeatherTs = 0;
let lastManualTuneAt = 0;

// --- Short-Term Cross-Host Handover, Cooldown, Quiet Window & Sleep Timer State ---
let lastWeatherMentionAt = 0;
let lastWeatherSummary = null;
let recentTopics = [];
let recentSkips = [];
let activeUserScene = null; // { text, updatedAt, expiresAt }
let quietUntilTs = 0;
let timedTalkFrequency = null; // 'less' | 'silent' | null
let timedTalkUntilTs = 0;
let sleepTimerState = {
  active: false,
  mode: null,
  deadlineTs: null,
  songsLeft: null,
  stopped: false,
};

let pacingState = {
  consecutiveSilentTracks: 0,
  consecutiveSpokenTracks: 0,
  lastSegmentType: '',
  lastSpokenLen: 0,
  updatedAt: 0,
};
let modularSinceLiveBridge = 0;
let lastCrossEnergyTuneHandledAt = 0;

let hourlyTimer = null;
let prewarmTimer = null;
let lastHourlyKey = '';
let hourlyInFlight = false;
let playlistActiveProvider = null;
let onHourlyCheckHook = null;
let onFeatureEventHook = null;

function setOnHourlyCheckHook(fn) {
  onHourlyCheckHook = typeof fn === 'function' ? fn : null;
}

function setOnFeatureEventHook(fn) {
  onFeatureEventHook = typeof fn === 'function' ? fn : null;
}

function setPlaylistActiveProvider(fn) {
  playlistActiveProvider = typeof fn === 'function' ? fn : null;
}

function isPlaylistActive() {
  try {
    return Boolean(typeof playlistActiveProvider === 'function' && playlistActiveProvider());
  } catch {
    return false;
  }
}

const WEATHER_MENTION_RE =
  /(?:下雨|小雨|中雨|大雨|暴雨|阵雨|雷雨|停雨|雨停|毛毛雨|雨点|雨水|降雨|午夜的雨|飘雨|夜雨|细雨|雨声|雨幕|雨丝|骤雨|雷声|下雪|降雪|小雪|大雪|雪花|雾气|大雾|起雾|薄雾|冷雾|晨雾|雾霭|雾霾|阴天|阴沉|阴云|冬阴|多云|薄云|放晴|转晴|晴天|晴夜|气温|温度|微风|晚风|秋风|大风|寒风|湿冷|微凉|微冷|凉意|清凉|潮湿|湿气|寒意|春寒|闷热|暑气|降温|回暖|日落|夕阳|晚霞|窗外的雨|窗外.*雪|窗外.*风|天气|\b(?:rain|raining|rainy|drizzle|downpour|storm|thunder|snow|snowing|frost|fog|foggy|mist|misty|overcast|cloudy|sunny|clear\s+sky|windy|breeze|chilly|humid|damp|sunset|twilight|degrees|weather|rainfall)\b)/i;

function getWeatherModule() {
  try {
    return require('./weather');
  } catch {
    return null;
  }
}

function getAudioCacheModule() {
  try {
    return require('./audio-cache');
  } catch {
    return null;
  }
}

function getStationsModule() {
  try {
    return require('./stations');
  } catch {
    return null;
  }
}

function getDiscoveryModule() {
  try {
    return require('./discovery');
  } catch {
    return null;
  }
}

function getHostAgentModule() {
  try {
    return require('./host-agent');
  } catch {
    return null;
  }
}

// --- Weather Mention Detection & 45-Minute Cooldown ---
function detectWeatherMentionInText(text) {
  const cleaned = String(text || '')
    .replace(/《[^》]*》/g, ' ')
    .replace(/「[^」]*」/g, ' ')
    .trim();
  if (!cleaned) return false;
  return WEATHER_MENTION_RE.test(cleaned);
}

function classifyRainGroup(skycon = '', fxKind = '', label = '') {
  const sky = String(skycon || '').trim().toUpperCase();
  const fx = String(fxKind || '').trim().toLowerCase();
  const lbl = String(label || '').trim().toLowerCase();

  if (sky.includes('STORM_RAIN') || fx === 'storm' || /暴雨|雷暴|storm/.test(lbl)) return 'storm';
  if (sky.includes('HEAVY_RAIN') || /大雨|heavy\s*rain/.test(lbl)) return 'heavy_rain';
  if (sky.includes('RAIN') || fx === 'rain' || /小雨|中雨|阵雨|下雨|雨|rain|drizzle/.test(lbl)) return 'rain';
  if (sky.includes('SLEET') || fx === 'sleet' || /雨夹雪|sleet/.test(lbl)) return 'sleet';
  if (sky.includes('SNOW') || fx === 'snow' || /雪|snow/.test(lbl)) return 'snow';
  if (sky.includes('FOG') || sky.includes('HAZE') || sky.includes('DUST') || sky.includes('SAND') || fx === 'fog' || /雾|霾|fog|haze/.test(lbl)) {
    return 'fog';
  }
  if (sky.includes('WIND') || fx === 'wind' || /大风|狂风|wind/.test(lbl)) return 'wind';
  if (sky.includes('CLOUDY') || fx === 'cloudy' || /多云|阴|cloudy|overcast/.test(lbl)) return 'cloudy';
  if (sky.includes('CLEAR') || fx === 'clear_day' || fx === 'clear_night' || /晴|clear|sunny/.test(lbl)) return 'clear';
  return '';
}

function extractRainHintState(text) {
  const s = String(text || '').trim().toLowerCase();
  if (!s) return '';
  if (/雨.*停|停雨|转晴|放晴|ease\s+up|stop\s+raining|clear\s+up/.test(s)) return 'rain_stopping';
  if (/即将.*雨|预计.*雨|转雨|开始.*雨|分钟后.*雨|小时后.*雨|rain\s+(?:soon|expected|starting)/.test(s)) {
    return 'rain_starting';
  }
  if (/持续.*雨|有雨|降雨|rain/.test(s)) return 'rain_continuing';
  return '';
}

function extractWeatherFingerprint(input) {
  if (!input) return null;
  if (typeof input === 'string') {
    const brief = input.trim().slice(0, 120);
    return {
      skycon: '',
      fxKind: '',
      skyconLabel: '',
      rainGroup: classifyRainGroup('', '', brief),
      rainHint: extractRainHintState(brief),
      brief,
    };
  }
  if (typeof input === 'object') {
    const w = input.weather && typeof input.weather === 'object' ? input.weather : input;
    const skycon = String(w.skycon || '').trim().toUpperCase();
    const fxKind = String(w.fxKind || '').trim().toLowerCase();
    const skyconLabel = String(w.skyconLabel || w.label || '').trim();
    const hourlyRainHint = String(w.hourlyRainHint || '').trim();
    const brief = String(input.summary || w.radioBrief || w.brief || `${skyconLabel} ${hourlyRainHint}`).trim().slice(0, 120);
    return {
      skycon,
      fxKind,
      skyconLabel,
      rainGroup: classifyRainGroup(skycon, fxKind, `${skyconLabel} ${brief}`),
      rainHint: extractRainHintState(`${hourlyRainHint} ${brief}`),
      brief,
    };
  }
  return null;
}

function hasMaterialWeatherShift(prevSummary, currentWeather) {
  if (!currentWeather) return false;
  const prevFp = extractWeatherFingerprint(prevSummary);
  const currFp = extractWeatherFingerprint(currentWeather);
  if (!prevFp || !currFp) return false;

  if (prevFp.rainGroup && currFp.rainGroup && prevFp.rainGroup !== currFp.rainGroup) {
    return true;
  }

  // Distinct rain/snow intensity shift (e.g., LIGHT_RAIN -> STORM_RAIN / HEAVY_RAIN)
  if (prevFp.skycon && currFp.skycon && prevFp.skycon !== currFp.skycon) {
    const prevBase = prevFp.skycon.replace(/_(?:DAY|NIGHT)$/, '');
    const currBase = currFp.skycon.replace(/_(?:DAY|NIGHT)$/, '');
    if (prevBase !== currBase && /(?:RAIN|SNOW|STORM|FOG|HAZE|WIND)/.test(`${prevBase} ${currBase}`)) {
      return true;
    }
  }

  // Material hourly rain forecast transition (e.g., dry -> rain starting, or rain -> rain stopping)
  if (currFp.rainHint && currFp.rainHint !== prevFp.rainHint) {
    return true;
  }

  return false;
}

function recordWeatherMention(summary, ts = Date.now()) {
  lastWeatherMentionAt = Number.isFinite(Number(ts)) ? Number(ts) : Date.now();
  lastWeatherSummary = extractWeatherFingerprint(summary || cachedWeather);
  return {
    lastWeatherMentionAt,
    lastWeatherSummary: lastWeatherSummary ? { ...lastWeatherSummary } : null,
  };
}

function shouldSuppressWeather(currentWeather = null, now = Date.now()) {
  if (!lastWeatherMentionAt) return false;
  const nowTs = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  if (nowTs - lastWeatherMentionAt >= WEATHER_COOLDOWN_MS) return false;
  if (currentWeather && hasMaterialWeatherShift(lastWeatherSummary, currentWeather)) {
    return false;
  }
  return true;
}

function hydrateWeatherMentionFromMessages(stateApi = state, now = Date.now()) {
  if (lastWeatherMentionAt > 0) return lastWeatherMentionAt;
  try {
    const messages = typeof stateApi?.getMessages === 'function' ? stateApi.getMessages() : [];
    if (!Array.isArray(messages) || !messages.length) return 0;
    const nowTs = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (!m || m.role !== 'dj') continue;
      const text = String(m.say || m.text || '').trim();
      if (!text) continue;
      const rawTs = m.createdAt ?? m.ts ?? m.timestamp;
      const ts = typeof rawTs === 'number' ? rawTs : Date.parse(String(rawTs || ''));
      if (!Number.isFinite(ts) || ts <= 0) continue;
      if (nowTs - ts > WEATHER_COOLDOWN_MS) break;
      if (ts > nowTs + 60 * 1000) continue;
      if (detectWeatherMentionInText(text)) {
        lastWeatherMentionAt = ts;
        lastWeatherSummary = extractWeatherFingerprint(text);
        return lastWeatherMentionAt;
      }
    }
  } catch {
    // non-fatal cold-start recovery
  }
  return 0;
}

const USER_SCENE_DETECT_RE =
  /(?:喝酒|小酌|大酌|微醺|聚会|聚餐|开趴|蹦迪|夜店|酒吧|朋友|在家|躺着|床上|加班|写代码|干活|工作|学习|看书|复习|健身|跑步|运动|散步|遛弯|做饭|吃饭|洗澡|睡前|失眠|准备睡|开车|夜驾|路上|通勤|坐车|地铁|高铁|出差|酒店|咖啡馆|咖啡店|办公室|下雨|心情不好|很累|好累|疲惫|开心|烦躁|郁闷|发呆|放空|一个人|独处)/;
const STINGER_CONFLICTING_ACTIVITY_RE =
  /(?:夜驾|车窗|方向盘|开车|车流|车灯|公路|回家路上|通勤|下班路上|独处|一个人)/;

function recordUserScene(message, now = Date.now()) {
  const clean = String(message || '')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!clean || !USER_SCENE_DETECT_RE.test(clean)) return getActiveUserScene(now);
  const nowTs = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  activeUserScene = {
    text: clean.slice(0, 80),
    updatedAt: nowTs,
    expiresAt: nowTs + USER_SCENE_TTL_MS,
  };
  if (typeof agentMemory.setActiveScene === 'function') {
    try {
      agentMemory.setActiveScene(activeUserScene.text, { now: nowTs });
    } catch {
      // non-fatal notebook sync
    }
  }
  return { ...activeUserScene };
}

function getActiveUserScene(now = Date.now()) {
  if (!activeUserScene) return null;
  const nowTs = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  if (nowTs >= Number(activeUserScene.expiresAt || 0)) {
    activeUserScene = null;
    return null;
  }
  return { ...activeUserScene };
}

function clearUserScene() {
  activeUserScene = null;
}

function stingerConflictsWithUserScene(stingerText, userSceneText) {
  const st = String(stingerText || '');
  const sc = String(userSceneText || '');
  if (!st || !sc) return false;
  // If user themselves mentioned driving/alone, no conflict
  if (/(?:开车|夜驾|在路上|通勤|回家|一个人|独处)/.test(sc)) return false;
  return STINGER_CONFLICTING_ACTIVITY_RE.test(st);
}

function recordTopic(topic) {
  const clean = String(topic || '')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, 80);
  if (!clean) return [...recentTopics];
  if (recentTopics.length && recentTopics[recentTopics.length - 1] === clean) {
    return [...recentTopics];
  }
  recentTopics.push(clean);
  if (recentTopics.length > MAX_RECENT_TOPICS) {
    recentTopics = recentTopics.slice(-MAX_RECENT_TOPICS);
  }
  return [...recentTopics];
}

function recordManualSkip(entry) {
  if (!entry || typeof entry !== 'object') return recentSkips.map((s) => ({ ...s }));
  const item = {
    trackId: String(entry.trackId ?? entry.id ?? '').trim(),
    name: String(entry.name || '').trim(),
    artist: String(entry.artist || '').trim(),
    elapsedSec: Math.max(0, Math.round(Number(entry.elapsedSec) || 0)),
    ts: Number.isFinite(Number(entry.ts)) ? Number(entry.ts) : Date.now(),
  };
  if (!item.trackId && !item.name) return recentSkips.map((s) => ({ ...s }));
  recentSkips.push(item);
  if (recentSkips.length > MAX_RECENT_SKIPS) {
    recentSkips = recentSkips.slice(-MAX_RECENT_SKIPS);
  }
  return recentSkips.map((s) => ({ ...s }));
}

function recordAiredBroadcast(entry = {}) {
  if (typeof agentMemory.recordAiredBroadcast !== 'function') return null;
  try {
    return agentMemory.recordAiredBroadcast(entry);
  } catch {
    return null;
  }
}

function recordFavoriteSignal(entry = {}) {
  if (typeof agentMemory.recordFavoriteSignal !== 'function') return null;
  try {
    return agentMemory.recordFavoriteSignal(entry);
  } catch {
    return null;
  }
}

function handleSkipFeedbackWithRebalance({
  skipEntry = null,
  currentQueue = [],
  settings = null,
  trackTagsMap = null,
} = {}) {
  const recentSkipsList = recordManualSkip(skipEntry);
  const hostAgentMod = getHostAgentModule();
  const s = settings || state.getSettings();
  const tags = trackTagsMap || (typeof state.getTrackTags === 'function' ? state.getTrackTags() : {});
  let rebalance = {
    shouldRebalance: false,
    targetDirection: null,
    avoidCluster: '',
    reason: '',
    silent: isQuietActive(s),
    streakCount: 0,
    avgSkippedEnergy: null,
    targetEnergyRange: null,
    reorderedQueue: Array.isArray(currentQueue) ? currentQueue.slice() : [],
  };
  if (hostAgentMod && typeof hostAgentMod.evaluateReactiveSkip === 'function') {
    try {
      rebalance = hostAgentMod.evaluateReactiveSkip({
        skipEntry,
        currentQueue,
        trackTagsMap: tags,
        isQuiet: isQuietActive(s),
        recordSignal: true,
      });
    } catch {
      // non-fatal reactive skip evaluation
    }
  } else if (skipEntry && typeof agentMemory.recordSkipSignal === 'function') {
    try {
      agentMemory.recordSkipSignal(skipEntry);
    } catch {
      // ignore
    }
  }
  return {
    recentSkips: recentSkipsList,
    rebalance,
  };
}

function setTimedTalkMode(frequency, minutes, now = Date.now()) {
  const nowTs = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const freq = String(frequency || '').trim().toLowerCase();
  const num = Number(minutes);
  if (!Number.isFinite(num) || num <= 0 || !freq || freq === 'normal') {
    timedTalkFrequency = null;
    timedTalkUntilTs = 0;
    quietUntilTs = 0;
    return { mode: null, frequency: null, untilTs: 0 };
  }
  const clamped = Math.max(1, Math.min(480, Math.round(num)));
  const untilTs = nowTs + clamped * 60 * 1000;
  if (freq === 'less') {
    timedTalkFrequency = 'less';
    timedTalkUntilTs = untilTs;
    quietUntilTs = 0;
    return { mode: 'less', frequency: 'less', untilTs };
  }
  timedTalkFrequency = 'silent';
  timedTalkUntilTs = untilTs;
  quietUntilTs = untilTs;
  return { mode: 'silent', frequency: 'silent', untilTs };
}

function setQuietWindow(minutes, nowOrMode = Date.now()) {
  if (typeof nowOrMode === 'string') {
    return setTimedTalkMode(nowOrMode, minutes).untilTs;
  }
  if (nowOrMode && typeof nowOrMode === 'object') {
    return setTimedTalkMode(nowOrMode.frequency || 'silent', minutes, nowOrMode.now).untilTs;
  }
  const res = setTimedTalkMode('silent', minutes, nowOrMode);
  return res.untilTs;
}

function getEffectiveTalkFrequency(settings = null, now = Date.now()) {
  const nowTs = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const s = settings || state.getSettings();
  if (s && s.talkFrequency === 'silent') return 'silent';
  if (timedTalkUntilTs > 0) {
    if (nowTs < timedTalkUntilTs) {
      return timedTalkFrequency || 'silent';
    }
    timedTalkFrequency = null;
    timedTalkUntilTs = 0;
    if (quietUntilTs <= nowTs) quietUntilTs = 0;
  }
  if (quietUntilTs > 0) {
    if (nowTs < quietUntilTs) return 'silent';
    quietUntilTs = 0;
  }
  const configured = String(s?.talkFrequency || 'normal').trim().toLowerCase();
  if (configured === 'less' || configured === 'silent') return configured;
  return 'normal';
}

function isQuietActive(settings = null, now = Date.now()) {
  return getEffectiveTalkFrequency(settings, now) === 'silent';
}

function setSleepTimerState(patch = {}) {
  if (!patch || typeof patch !== 'object') {
    return { ...sleepTimerState };
  }
  if (patch.mode === 'cancel' || (patch.active === false && patch.stopped !== true && !patch.preserveStopped)) {
    sleepTimerState = {
      active: false,
      mode: null,
      deadlineTs: null,
      songsLeft: null,
      stopped: Boolean(patch.stopped),
    };
    return { ...sleepTimerState };
  }

  const next = { ...sleepTimerState };
  if (patch.active !== undefined) next.active = Boolean(patch.active);
  if (patch.mode !== undefined) next.mode = patch.mode ? String(patch.mode) : null;
  if (patch.deadlineTs !== undefined) {
    const parsedDeadline = toFiniteOrNull(patch.deadlineTs);
    if (patch.deadlineTs === null || (typeof patch.deadlineTs === 'string' && !patch.deadlineTs.trim())) {
      next.deadlineTs = null;
    } else if (parsedDeadline !== null) {
      next.deadlineTs = parsedDeadline;
    }
  }
  if (patch.songsLeft !== undefined) {
    const parsedSongsLeft = toFiniteOrNull(patch.songsLeft);
    if (patch.songsLeft === null || (typeof patch.songsLeft === 'string' && !patch.songsLeft.trim())) {
      next.songsLeft = null;
    } else if (parsedSongsLeft !== null) {
      next.songsLeft = Math.max(0, Math.floor(parsedSongsLeft));
    }
  }
  if (patch.stopped !== undefined) next.stopped = Boolean(patch.stopped);
  sleepTimerState = next;
  return { ...sleepTimerState };
}

function isSleepStopped(now = Date.now()) {
  if (sleepTimerState.stopped) return true;
  const nowParsed = toFiniteOrNull(now);
  const nowTs = nowParsed !== null ? nowParsed : Date.now();
  const deadline = toFiniteOrNull(sleepTimerState.deadlineTs);
  if (sleepTimerState.active && deadline !== null && deadline > 0 && nowTs >= deadline) {
    return true;
  }
  const songsLeft = toFiniteOrNull(sleepTimerState.songsLeft);
  if (sleepTimerState.active && sleepTimerState.mode === 'songs' && songsLeft !== null && songsLeft <= 0) {
    return true;
  }
  return false;
}

function decrementSleepSongs() {
  const curSongsLeft = toFiniteOrNull(sleepTimerState.songsLeft);
  if (sleepTimerState.active && sleepTimerState.mode === 'songs' && curSongsLeft !== null) {
    const nextLeft = Math.max(0, Math.floor(curSongsLeft) - 1);
    sleepTimerState = {
      ...sleepTimerState,
      songsLeft: nextLeft,
      stopped: nextLeft <= 0 ? true : sleepTimerState.stopped,
      active: nextLeft <= 0 ? false : sleepTimerState.active,
    };
  }
  return { ...sleepTimerState };
}

function getShortTermContext(currentWeather = null, settings = null, now = Date.now()) {
  const nowTs = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const effectiveTalkFrequency = getEffectiveTalkFrequency(settings, nowTs);
  const quietActive = effectiveTalkFrequency === 'silent';
  const activeTimedUntil = timedTalkUntilTs > nowTs ? timedTalkUntilTs : 0;
  return {
    lastWeatherMentionAt,
    lastWeatherSummary: lastWeatherSummary ? { ...lastWeatherSummary } : null,
    suppressWeather: shouldSuppressWeather(currentWeather, nowTs),
    recentTopics: [...recentTopics],
    recentSkips: recentSkips.map((s) => ({ ...s })),
    activeUserScene: getActiveUserScene(nowTs),
    quietUntilTs: quietUntilTs > nowTs ? quietUntilTs : 0,
    quietActive,
    timedTalkFrequency: activeTimedUntil ? timedTalkFrequency : null,
    timedTalkUntilTs: activeTimedUntil,
    effectiveTalkFrequency,
    sleepTimerState: { ...sleepTimerState },
    sleepStopped: isSleepStopped(nowTs),
  };
}

function resetShortTermState() {
  lastWeatherMentionAt = 0;
  lastWeatherSummary = null;
  recentTopics = [];
  recentSkips = [];
  activeUserScene = null;
  quietUntilTs = 0;
  timedTalkFrequency = null;
  timedTalkUntilTs = 0;
  sleepTimerState = {
    active: false,
    mode: null,
    deadlineTs: null,
    songsLeft: null,
    stopped: false,
  };
  if (typeof agentMemory.resetNotebook === 'function') {
    try {
      agentMemory.resetNotebook();
    } catch {
      // non-fatal
    }
  }
}

function invalidateForBlocklist() {
  invalidatePrewarm();
  clearBridges();
  try {
    voiceAssets.removeBlockedAssets(memory.getBlocklist(state));
  } catch (err) {
    console.warn(`[ChrisFM RadioEngine] 清理拉黑语音资产失败: ${err?.message || err}`);
  }
}

// --- SSE Hub ---
function writeSseChunk(client, chunk) {
  const res = client?.res;
  if (!res || res.destroyed || res.writableEnded) {
    return false;
  }
  const buffered = Number(res.writableLength) || 0;
  if (buffered > SSE_MAX_BUFFER_BYTES) {
    return false;
  }
  const ok = res.write(chunk);
  if (ok === false) {
    client.stalledWrites = (client.stalledWrites || 0) + 1;
    if (client.stalledWrites >= SSE_MAX_STALLED_WRITES) {
      return false;
    }
  } else {
    client.stalledWrites = 0;
  }
  return true;
}

function addSseClient(res, { onClose, req, role } = {}) {
  const noop = () => {};
  if (!res || res.destroyed || res.writableEnded) {
    return { ok: false, cleanup: noop };
  }

  const resolvedRole =
    role === 'listener' || role === 'admin'
      ? role
      : req?.clientCtx?.publicMode && req?.clientCtx?.role !== 'admin'
        ? 'listener'
        : 'admin';

  try {
    const sock = req?.socket || res.socket;
    if (sock && typeof sock.setKeepAlive === 'function') {
      sock.setKeepAlive(true, 30000);
    }
  } catch {
    // non-fatal
  }

  try {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') res.flushHeaders();
  } catch {
    return { ok: false, cleanup: noop };
  }

  const client = {
    res,
    role: resolvedRole === 'listener' ? 'listener' : 'admin',
    heartbeat: null,
    cleanup: null,
    stalledWrites: 0,
  };

  try {
    const wrote = res.write(': connected\n\n');
    if (wrote === false) {
      client.stalledWrites = 1;
    }
  } catch {
    return { ok: false, cleanup: noop };
  }

  let closed = false;
  function cleanup() {
    if (closed) return;
    closed = true;
    if (client.heartbeat) clearInterval(client.heartbeat);
    client.heartbeat = null;
    sseClients.delete(client);
    if (typeof res.off === 'function') {
      res.off('close', cleanup);
      res.off('finish', cleanup);
      res.off('error', cleanup);
      res.off('drain', onDrain);
    }
    if (typeof onClose === 'function') {
      try {
        onClose();
      } catch {}
    }
  }
  function onDrain() {
    client.stalledWrites = 0;
  }
  client.cleanup = cleanup;

  client.heartbeat = setInterval(() => {
    try {
      if (!writeSseChunk(client, ': ping\n\n')) {
        cleanup();
      }
    } catch {
      cleanup();
    }
  }, SSE_HEARTBEAT_MS);
  if (typeof client.heartbeat.unref === 'function') client.heartbeat.unref();

  sseClients.add(client);

  res.on('close', cleanup);
  res.on('finish', cleanup);
  res.on('error', cleanup);
  res.on('drain', onDrain);
  return { ok: true, cleanup };
}

function forwardFeatureEventToBroadcast(type, payload) {
  if (!access.isPublicModeEnabled()) return false;
  if (type !== 'feature-chapter-ready' && type !== 'feature-final') return false;
  try {
    if (typeof onFeatureEventHook === 'function') {
      onFeatureEventHook(type, payload);
      return true;
    }
    const broadcastMod = require('./broadcast');
    const defB = broadcastMod?.defaultBroadcast;
    if (!defB || !defB.listeners || defB.listeners.size === 0) return false;
    if (type === 'feature-chapter-ready' && typeof defB.handleFeatureChapterReady === 'function') {
      defB.handleFeatureChapterReady(payload);
      return true;
    }
    if (type === 'feature-final' && typeof defB.handleFeatureFinal === 'function') {
      defB.handleFeatureFinal(payload);
      return true;
    }
  } catch {
    // non-fatal public feature event forward
  }
  return false;
}

function forwardSlotHandoverToBroadcast(ho) {
  if (!ho || ho.action !== 'handed_over' || !access.isPublicModeEnabled()) return false;
  if (!Array.isArray(ho.tracks) || ho.tracks.length === 0) return false;
  try {
    const broadcastMod = require('./broadcast');
    const defB = broadcastMod?.defaultBroadcast;
    if (!defB || !defB.listeners || defB.listeners.size === 0) return false;
    let bc = null;
    if (ho.pendingBridge) {
      const pb = ho.pendingBridge;
      const text = String(pb.text || pb.say || '').trim();
      if (text) {
        const rawParts = Array.isArray(pb.parts) ? pb.parts : [];
        const parts = rawParts.length
          ? rawParts.map((p) => (typeof p === 'string' ? p.trim() : String(p?.text || '').trim())).filter(Boolean)
          : [text];
        const audioUrls = rawParts.length
          ? rawParts.map((p) => (typeof p === 'object' ? String(p?.ttsUrl || '').trim() : ''))
          : [String(pb.ttsUrl || '').trim()];
        const hostObj =
          pb.host ||
          (pb.hostId
            ? hosts.toPublicHost(hosts.getHost(pb.hostId))
            : null);
        bc = {
          kind: 'intro',
          host: hostObj,
          segmentType: pb.segmentType || 'bridge',
          segmentTitle: pb.segmentTitle || '',
          text,
          parts,
          audioUrls,
          skipAppendMessage: false,
        };
      }
    }
    defB.syncFromAdminAction({
      tracks: ho.tracks,
      broadcast: bc,
      replaceCurrent: false,
      preserveHotlines: true,
    });
    return true;
  } catch {
    return false;
  }
}

function emitEvent(type, payload, options = {}) {
  if (type === 'feature-chapter-ready' || type === 'feature-final') {
    forwardFeatureEventToBroadcast(type, payload);
  }
  if (!sseClients.size) return 0;
  const isAdminOnly = Boolean(options?.adminOnly) || ADMIN_ONLY_SSE_EVENTS.has(type);
  const suppressHourlyForListener = type === 'hourly-check' && access.isPublicModeEnabled();
  let adminSerialized = null;
  let listenerSerialized = null;
  let delivered = 0;
  for (const client of Array.from(sseClients)) {
    const isListener = client.role === 'listener';
    if (isListener && (isAdminOnly || suppressHourlyForListener)) {
      continue;
    }
    try {
      let chunk;
      if (isListener) {
        if (listenerSerialized === null) {
          const safePayload = sanitizeEventPayloadForListener(type, payload);
          listenerSerialized = `event: ${type}\ndata: ${JSON.stringify(safePayload ?? {})}\n\n`;
        }
        chunk = listenerSerialized;
      } else {
        if (adminSerialized === null) {
          adminSerialized = `event: ${type}\ndata: ${JSON.stringify(payload ?? {})}\n\n`;
        }
        chunk = adminSerialized;
      }
      if (!writeSseChunk(client, chunk)) {
        if (typeof client.cleanup === 'function') client.cleanup();
        continue;
      }
      delivered++;
    } catch {
      if (typeof client.cleanup === 'function') {
        client.cleanup();
      } else {
        if (client.heartbeat) clearInterval(client.heartbeat);
        sseClients.delete(client);
      }
    }
  }
  return delivered;
}

function getClientCount() {
  return sseClients.size;
}

// --- Active Host Rotation & Now Playing ---
function getLastHostId() {
  if (!lastHostId) {
    const s = state.getSettings();
    lastHostId = hosts.mapLegacyPersona(s.pinnedHost || s.persona) || 'hean';
  }
  return lastHostId;
}

function setLastHostId(id) {
  const mapped = hosts.mapLegacyPersona(id);
  if (mapped) lastHostId = mapped;
  return lastHostId;
}

function getActiveHost(settings = null) {
  const s = settings || state.getSettings();
  if (s.pinnedHost) {
    const pinned = hosts.mapLegacyPersona(s.pinnedHost);
    if (pinned && hosts.HOSTS[pinned]) return hosts.HOSTS[pinned];
  }
  const curId = getLastHostId();
  const curHost = hosts.HOSTS[curId];
  if (curHost && curHost.language === hosts.normalizeLanguage(s.djLanguage)) {
    return curHost;
  }
  const pool = hosts.getHostsByLanguage(s.djLanguage);
  return pool[0] || hosts.HOSTS.hean;
}

function selectNextHost(settings = null, slot = '') {
  const s = settings || state.getSettings();
  const timeSlot = slot || brain.getTimeContext().slotId;
  const host = hosts.pickHost({
    djLanguage: s.djLanguage,
    pinnedHost: s.pinnedHost,
    lastHostId: getLastHostId(),
    slot: timeSlot,
  });
  lastHostId = host.id;
  return host;
}

function setNowPlaying(track) {
  currentNowPlaying = track && track.name ? track : null;
}

function getNowPlaying() {
  return currentNowPlaying;
}

function recordManualTune(ts = Date.now()) {
  lastManualTuneAt = Number(ts) || Date.now();
  if (autoDrift.defaultTracker) {
    autoDrift.defaultTracker.notifyManualTune();
  }
  return lastManualTuneAt;
}

function getLastManualTuneAt() {
  return lastManualTuneAt;
}

// --- Explicit Pacing State (Prevents Silence Deadlock Across Transitions) ---
function getPacingState() {
  return { ...pacingState };
}

function recordPacingOutcome({ spoke = true, segmentType = 'bridge', textLength = 0 } = {}) {
  const didSpeak = Boolean(spoke) && segmentType !== 'silence';
  if (didSpeak) {
    pacingState = {
      consecutiveSilentTracks: 0,
      consecutiveSpokenTracks: pacingState.consecutiveSpokenTracks + 1,
      lastSegmentType: segmentType || 'bridge',
      lastSpokenLen: Math.max(0, Number(textLength) || 0),
      updatedAt: Date.now(),
    };
  } else {
    pacingState = {
      consecutiveSilentTracks: pacingState.consecutiveSilentTracks + 1,
      consecutiveSpokenTracks: 0,
      lastSegmentType: 'silence',
      lastSpokenLen: 0,
      updatedAt: Date.now(),
    };
  }
  return getPacingState();
}

function resetModularPacingForTests() {
  modularSinceLiveBridge = 0;
  lastCrossEnergyTuneHandledAt = 0;
}

function resetPacingState() {
  pacingState = {
    consecutiveSilentTracks: 0,
    consecutiveSpokenTracks: 0,
    lastSegmentType: '',
    lastSpokenLen: 0,
    updatedAt: Date.now(),
  };
  modularSinceLiveBridge = 0;
  lastCrossEnergyTuneHandledAt = 0;
  return getPacingState();
}

// --- Weather & Playable Track Helpers ---
function normalizeCityKey(city) {
  return String(city || '')
    .trim()
    .replace(/市$/, '')
    .toLowerCase();
}

function weatherLocationKey(settings = {}) {
  const cityKey = normalizeCityKey(settings.city);
  if (settings.lat !== null && settings.lat !== undefined && settings.lon !== null && settings.lon !== undefined) {
    return `${Number(settings.lat).toFixed(2)},${Number(settings.lon).toFixed(2)}:${cityKey}`;
  }
  return cityKey;
}

function getCachedWeather(settings = null) {
  const s = settings || state.getSettings();
  const key = weatherLocationKey(s);
  if (!key || !cachedWeather) return null;
  if (Date.now() - cachedWeatherTs > WEATHER_MEM_TTL_MS) return null;
  if (cachedWeatherKey === key) return cachedWeather;
  // Also match normalized city when settings lacks lat/lon while cachedWeather holds geocoded coords
  const reqCity = normalizeCityKey(s.city);
  const cachedCity = normalizeCityKey(cachedWeather.city);
  if (reqCity && cachedCity && reqCity === cachedCity && (s.lat === null || s.lat === undefined)) {
    return cachedWeather;
  }
  return null;
}

function setCachedWeather(weather, settings = null) {
  if (!weather) return null;
  const s = settings || state.getSettings();
  cachedWeather = weather;
  cachedWeatherKey = weatherLocationKey({
    city: weather.city || s.city,
    lat: weather.lat ?? s.lat,
    lon: weather.lon ?? s.lon,
  });
  cachedWeatherTs = Date.now();
  return cachedWeather;
}

async function fetchWeatherSafe(settings = null, { forceRefresh = false, timeoutMs = 4500 } = {}) {
  const s = settings || state.getSettings();
  const hasLocation = Boolean(
    (s.city && s.city.trim()) ||
      (s.lat !== null && s.lat !== undefined && s.lon !== null && s.lon !== undefined)
  );
  if (!hasLocation) return null;

  if (!forceRefresh) {
    const hit = getCachedWeather(s);
    if (hit) return hit;
  }

  const weatherMod = getWeatherModule();
  if (!weatherMod || typeof weatherMod.getWeather !== 'function') {
    return cachedWeather;
  }

  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  let timer = null;
  try {
    const fetchPromise = weatherMod.getWeather({
      city: s.city,
      lat: s.lat,
      lon: s.lon,
      forceRefresh,
      ...(controller ? { signal: controller.signal } : {}),
    });
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        if (controller) {
          try {
            controller.abort();
          } catch {}
        }
        reject(new Error('weather timeout'));
      }, timeoutMs);
    });
    const result = await Promise.race([fetchPromise, timeoutPromise]);
    if (result) {
      setCachedWeather(result, s);
      return result;
    }
  } catch {
    // Fall back to last cached weather if available
  } finally {
    if (timer) clearTimeout(timer);
  }
  return getCachedWeather(s) || null;
}

async function resolvePlayableTracksSafe(rawTracks = [], localSongs = null, optsOrAvoidIds = []) {
  const songs = Array.isArray(localSongs) ? localSongs : state.getSongs();
  const audioCache = getAudioCacheModule();
  if (audioCache && typeof audioCache.resolvePlayableTracks === 'function') {
    return await audioCache.resolvePlayableTracks(rawTracks, songs, optsOrAvoidIds);
  }
  return [];
}

// --- Background Opening Set Pre-Warm Cache ---
function prewarmKey(djLanguage, slotId) {
  return `${hosts.normalizeLanguage(djLanguage)}:${slotId}`;
}

function isBackgroundAllowed() {
  if (process.env.CHRISFM_DISABLE_BACKGROUND === '1') return false;
  if (process.env.NODE_ENV === 'test') return false;
  return true;
}

let streamClientCountProvider = null;

function setStreamClientCountProvider(fn) {
  streamClientCountProvider = typeof fn === 'function' ? fn : null;
}

function getStreamClientCountSafe() {
  if (!streamClientCountProvider) return 0;
  try {
    return Math.max(0, Number(streamClientCountProvider()) || 0);
  } catch {
    return 0;
  }
}

function getActiveAudienceCount() {
  return sseClients.size + getStreamClientCountSafe();
}

function isPublicModeIdle() {
  return access.isPublicModeEnabled() && getActiveAudienceCount() === 0;
}

function isPublicPausedAdmin() {
  try {
    const broadcastMod = require('./broadcast');
    return broadcastMod?.defaultBroadcast?.status === 'paused_admin';
  } catch {
    return false;
  }
}

async function prewarmOpeningSet({ force = false } = {}) {
  const settings = state.getSettings();
  if (!force && (!isBackgroundAllowed() || isSleepStopped() || isPublicModeIdle() || isQuietActive(settings))) return null;
  const songs = state.getSongs();
  const taste = state.getTaste();
  if (!force && !songs.length && !taste) return null;

  const time = brain.getTimeContext();
  const key = prewarmKey(settings.djLanguage, time.slotId);
  const existing = prewarmCache.get(key);
  const pinnedNorm = hosts.mapLegacyPersona(settings.pinnedHost);
  if (
    !force &&
    existing &&
    Date.now() - existing.createdAt < PREWARM_TTL_MS &&
    existing.pinnedHost === pinnedNorm
  ) {
    return existing;
  }

  if (prewarmInFlight.has(key)) {
    return prewarmInFlight.get(key);
  }

  const work = (async () => {
    const weather = await fetchWeatherSafe(settings, { timeoutMs: 4500 });
    const recentPlays = state.getPlays();
    const playStats = state.getPlayStats();
    const blocklist = memory.getBlocklist(state);
    const rotationCtx = rotation.buildRotationContext({
      plays: recentPlays,
      stats: playStats,
      librarySize: songs.length,
    });

    const stationsMod = getStationsModule();
    const stationsData = stationsMod ? stationsMod.getEffectiveStations({ stateApi: state }) : null;
    const activeStationId =
      stationsMod && stationsMod.isValidStationId(settings.activeStationId)
        ? settings.activeStationId
        : 'now';
    const station = stationsMod ? stationsMod.findStationById(stationsData, activeStationId) : null;
    const playlists = state.getPlaylists();

    let discoveryPool = [];
    const needDiscovery = activeStationId === 'fresh' || (settings.discoveryMode || 'balanced') !== 'library_only';
    if (needDiscovery) {
      const discoveryMod = getDiscoveryModule();
      if (discoveryMod && typeof discoveryMod.getDiscoveryPool === 'function') {
        try {
          const disc = await discoveryMod.getDiscoveryPool({
            stationId: activeStationId,
            station,
            stations: stationsData,
            songs,
            playlists,
            plays: recentPlays,
            stateApi: state,
          });
          discoveryPool = memory.filterBlockedTracks(disc?.tracks || [], blocklist);
        } catch {
          discoveryPool = [];
        }
      }
    }

    // Never prewarm 'fresh' when outside-library discovery pool is empty
    if (activeStationId === 'fresh' && discoveryPool.length === 0) {
      return null;
    }

    const candidateSet = candidates.buildCandidateSet({
      songs,
      activeStationId,
      station,
      stations: stationsData,
      playlists,
      plays: recentPlays,
      trackTags: typeof state.getTrackTags === 'function' ? state.getTrackTags() : null,
      timeContext: time,
      weather,
      rotationCtx,
      discoveryPool,
      discoveryMode: activeStationId === 'fresh' ? 'explore' : settings.discoveryMode || 'balanced',
      blocklist,
    });

    if (!force && (isPublicModeIdle() || isSleepStopped())) {
      return null;
    }

    // Zero-LLM deterministic selection + playability verification locks tracks[0..3] before narration
    const deterministicRaw = [
      ...(candidateSet.library || []),
      ...(candidateSet.discovery || []),
    ]
      .map((c) => c.track)
      .filter(Boolean)
      .slice(0, 8);

    const audioCache = getAudioCacheModule();
    const isPlayableFn =
      audioCache && typeof audioCache.isTrackPlayable === 'function'
        ? audioCache.isTrackPlayable
        : async () => true;

    const sel = await selection.resolveSelection({
      rawTracks: deterministicRaw,
      candidateSet,
      songs,
      plays: recentPlays,
      activeStationId,
      station,
      rotationCtx,
      discoveryMode: activeStationId === 'fresh' ? 'explore' : settings.discoveryMode || 'balanced',
      discoveryPool,
      blocklist,
      targetCount: 4,
      isPlayableFn,
    });
    const tracks = memory.filterBlockedTracks(sel.tracks || [], blocklist);
    if (!tracks.length) {
      return null;
    }

    // Secondary Zero-Idle guard before modular opening broadcast composition
    if (!force && (isPublicModeIdle() || isSleepStopped())) {
      return null;
    }

    const composed = await composeOpeningBroadcast({
      track: tracks[0],
      weather,
      station,
      settings,
      time,
      priority: 'background',
    });
    if (!composed || (!composed.parts?.length && !composed.say)) {
      return null;
    }
    if (!force && (isPublicModeIdle() || isSleepStopped())) {
      return null;
    }

    const host = composed.host;
    const parts = composed.parts;
    const ai = {
      segmentTitle: composed.segmentTitle || '',
      segmentType: composed.segmentType || 'cold_open',
      segueStyle: composed.segueStyle || 'intro',
      say: composed.say || '',
      reply: composed.say || '',
      parts: parts.map((p) => p.text),
      tracks,
      assetSource: composed.assetSource,
      mentionedWeather: Boolean(composed.mentionedWeather),
    };

    if (audioCache && typeof audioCache.preloadTracks === 'function' && tracks.length) {
      audioCache.preloadTracks(tracks.slice(0, 3));
    }

    const entry = {
      key,
      djLanguage: hosts.normalizeLanguage(settings.djLanguage),
      pinnedHost: pinnedNorm,
      slotId: time.slotId,
      createdAt: Date.now(),
      host,
      weather,
      ai,
      tracks,
      parts,
    };

    prewarmCache.set(key, entry);
    emitEvent('prewarm-ready', {
      key,
      hostId: host.id,
      hostName: host.name,
      trackCount: tracks.length,
      createdAt: entry.createdAt,
    });
    return entry;
  })();

  prewarmInFlight.set(key, work);
  try {
    return await work;
  } finally {
    prewarmInFlight.delete(key);
  }
}

function schedulePrewarm(delayMs = 8000) {
  if (!isBackgroundAllowed() || isSleepStopped() || isPublicModeIdle()) return;
  if (prewarmTimer) clearTimeout(prewarmTimer);
  prewarmTimer = setTimeout(() => {
    prewarmTimer = null;
    if (isSleepStopped() || isPublicModeIdle()) return;
    prewarmOpeningSet().catch(() => {});
  }, delayMs);
  if (typeof prewarmTimer.unref === 'function') prewarmTimer.unref();
}

function consumePrewarmed({ djLanguage = 'zh', pinnedHost = '', slotId = '' } = {}) {
  const activeSlot = slotId || brain.getTimeContext().slotId;
  const key = prewarmKey(djLanguage, activeSlot);
  const entry = prewarmCache.get(key);
  if (!entry) return null;

  const pinnedNorm = hosts.mapLegacyPersona(pinnedHost);
  if (Date.now() - entry.createdAt > PREWARM_TTL_MS || entry.pinnedHost !== pinnedNorm) {
    prewarmCache.delete(key);
    return null;
  }

  prewarmCache.delete(key);

  const originalTracks = Array.isArray(entry.tracks) ? entry.tracks : [];
  const blocklist = memory.getBlocklist(state);

  // Hard permanent blocklist & non-empty gate: empty or fully-blocked prewarm sets NEVER survive
  const unblockedTracks = memory.filterBlockedTracks(originalTracks, blocklist);
  if (unblockedTracks.length === 0) {
    schedulePrewarm(4000);
    return null;
  }
  if (originalTracks.length >= 2 && unblockedTracks.length < 2) {
    schedulePrewarm(4000);
    return null;
  }

  // Re-filter surviving unblocked tracks against fresh cooldown (discard stale set if < 2 survive)
  const songs = state.getSongs();
  const rotationCtx = rotation.buildRotationContext({
    plays: state.getPlays(),
    stats: state.getPlayStats(),
    librarySize: songs.length,
  });
  const freshTracks = unblockedTracks.filter(
    (t) => t && !rotation.isBlocked(rotationCtx, t) && rotation.artistFactor(rotationCtx, t) > 0
  );
  if (originalTracks.length >= 2 && freshTracks.length < 2) {
    schedulePrewarm(4000);
    return null;
  }
  entry.tracks = freshTracks.length ? freshTracks : unblockedTracks;

  lastHostId = entry.host.id;
  schedulePrewarm(10000);
  return entry;
}

function getPrewarmStatus() {
  const items = [];
  for (const [key, entry] of prewarmCache.entries()) {
    if (Date.now() - entry.createdAt < PREWARM_TTL_MS) {
      items.push({
        key,
        hostId: entry.host.id,
        hostName: entry.host.name,
        trackCount: entry.tracks.length,
        ageMs: Date.now() - entry.createdAt,
      });
    }
  }
  return items;
}

function invalidatePrewarm() {
  prewarmCache.clear();
}

// --- Background Bridge Pre-Synthesis (Sequential & Draft-Aware) ---
function bridgeKey(prevId, nextId) {
  return `${prevId}->${nextId}`;
}

function storeBridge(key, bridge) {
  if (bridgeCache.has(key)) bridgeCache.delete(key);
  bridgeCache.set(key, bridge);
  while (bridgeCache.size > MAX_BRIDGE_CACHE) {
    const oldest = bridgeCache.keys().next().value;
    bridgeCache.delete(oldest);
  }
}

function getBridge(prevId, nextId) {
  if (!prevId || !nextId) return null;
  return bridgeCache.get(bridgeKey(prevId, nextId)) || null;
}

function getBridgesForTracks(tracks = []) {
  const ready = {};
  for (let i = 0; i < (tracks || []).length - 1; i++) {
    const prev = tracks[i];
    const next = tracks[i + 1];
    if (!prev?.id || !next?.id) continue;
    const key = bridgeKey(prev.id, next.id);
    if (bridgeCache.has(key)) {
      ready[key] = bridgeCache.get(key);
    }
  }
  return ready;
}

function clearBridges() {
  bridgeCache.clear();
}

function deleteBridge(key) {
  if (!key) return false;
  return bridgeCache.delete(key);
}

function removeBridgesByFeatureId(featureId) {
  if (!featureId) return 0;
  let removed = 0;
  for (const [k, b] of Array.from(bridgeCache.entries())) {
    if (b && b.featureId === featureId) {
      bridgeCache.delete(k);
      removed++;
    }
  }
  return removed;
}

function getActiveBridgeAudioUrls() {
  const urls = [];
  const collectParts = (parts) => {
    if (!Array.isArray(parts)) return;
    for (const p of parts) {
      if (!p) continue;
      if (typeof p === 'string') {
        if (p.includes('/api/tts/assets/')) urls.push(p);
      } else if (typeof p === 'object') {
        if (p.file) urls.push(p.file);
        if (p.ttsUrl) urls.push(p.ttsUrl);
      }
    }
  };
  for (const bridge of bridgeCache.values()) {
    if (!bridge) continue;
    if (bridge.ttsUrl) urls.push(bridge.ttsUrl);
    collectParts(bridge.parts);
  }
  for (const entry of prewarmCache.values()) {
    if (!entry) continue;
    collectParts(entry.parts);
  }
  return urls;
}

// =========================================================================
// Modular Voice Assets: 80/20 Transition Strategy, Stingers, Track Liners & Opening Composer
// =========================================================================

function getTrackEnergy(track) {
  if (!track || track.id === undefined || track.id === null) return null;
  try {
    const tags = typeof state.getTrackTags === 'function' ? state.getTrackTags() : null;
    const rec = tags?.tracks?.[String(track.id)] ?? tags?.tracks?.[track.id];
    return toFiniteOrNull(rec?.energy);
  } catch {
    return null;
  }
}

function buildDeliveryMeta({ track = null, segmentType = 'bridge', slotId = '', liveScene = '' } = {}) {
  let resolvedSlot = String(slotId || '').trim();
  if (!resolvedSlot) {
    try {
      resolvedSlot = brain.getTimeContext().slotId || '';
    } catch {
      resolvedSlot = '';
    }
  }
  return {
    trackEnergy: getTrackEnergy(track),
    segmentType: String(segmentType || 'bridge').trim(),
    slotId: resolvedSlot,
    liveScene: String(liveScene || getActiveUserScene()?.text || '').trim(),
  };
}

/**
 * Micro-Set Format Clock:
 * Groups consecutive daily tracks into cohesive 2-3 track micro-sets so intra-set tracks flow
 * silently without interruption and set boundaries deliver rich spoken bridges.
 */
function planMicroSetClock(tracks = [], { trackTagsMap = null, targetSetSize = 2 } = {}) {
  const list = Array.isArray(tracks) ? tracks : [];
  if (list.length < 2) return [];
  const rawTags =
    trackTagsMap ||
    (typeof state.getTrackTags === 'function' ? state.getTrackTags() : null) ||
    {};
  const tagsMap = rawTags && rawTags.tracks && typeof rawTags.tracks === 'object' ? rawTags.tracks : rawTags;
  const maxSetSize = Math.max(2, Math.min(3, Math.floor(Number(targetSetSize) || 2) + 1));
  const minSetSize = Math.max(2, Math.min(3, Math.floor(Number(targetSetSize) || 2)));

  const getTag = (t) => (t && t.id != null ? tagsMap[String(t.id)] || tagsMap[t.id] || null : null);
  const getEnergyVal = (t) => {
    const rec = getTag(t);
    const recEnergy = toFiniteOrNull(rec?.energy);
    const val = recEnergy !== null ? recEnergy : toFiniteOrNull(t?.energy);
    return val !== null && val >= 0 && val <= 1 ? val : null;
  };
  const sharesGenre = (a, b) => {
    const ga = Array.isArray(getTag(a)?.genres) ? getTag(a).genres : [];
    const gb = Array.isArray(getTag(b)?.genres) ? getTag(b).genres : [];
    if (!ga.length || !gb.length) return false;
    const setA = new Set(ga.map((x) => String(x || '').trim().toLowerCase()).filter(Boolean));
    return gb.some((x) => setA.has(String(x || '').trim().toLowerCase()));
  };

  const seams = [];
  let setIndex = 0;
  let currentSetCount = 1;

  for (let i = 0; i < list.length - 1; i++) {
    const prev = list[i];
    const next = list[i + 1];
    if (!prev?.id || !next?.id) continue;

    if (prev.featureId || next.featureId) {
      seams.push({
        index: i,
        prevTrack: prev,
        nextTrack: next,
        role: 'feature_owned',
        setIndex,
        currentSetCount,
        energyDelta: null,
      });
      setIndex += 1;
      currentSetCount = 1;
      continue;
    }

    const ePrev = getEnergyVal(prev);
    const eNext = getEnergyVal(next);
    const energyDelta = ePrev !== null && eNext !== null ? Number(Math.abs(ePrev - eNext).toFixed(2)) : null;
    const sharpShift = energyDelta !== null && energyDelta >= 0.35;
    const cohesive =
      !next.isDiscovery &&
      !sharpShift &&
      (energyDelta === null || energyDelta <= 0.25);
    const canExtendToThree =
      currentSetCount === 2 &&
      maxSetSize >= 3 &&
      cohesive &&
      energyDelta !== null &&
      energyDelta <= 0.22 &&
      sharesGenre(prev, next);

    const stayInSet =
      cohesive && (currentSetCount < minSetSize || canExtendToThree);

    if (stayInSet) {
      currentSetCount += 1;
      seams.push({
        index: i,
        prevTrack: prev,
        nextTrack: next,
        role: 'intra_set',
        setIndex,
        currentSetCount,
        energyDelta,
      });
    } else {
      seams.push({
        index: i,
        prevTrack: prev,
        nextTrack: next,
        role: 'set_boundary',
        setIndex,
        currentSetCount,
        energyDelta,
      });
      setIndex += 1;
      currentSetCount = 1;
    }
  }

  return seams;
}

function getVoiceLabelForHost(host, settings = {}) {
  const customSpeaker = String(settings?.customSpeaker || '').trim();
  return customSpeaker ? `${host.shortLabel} · 自定义音色` : host.label;
}

function enrichAssetParts(parts, host, settings = {}, { stripAudio = false } = {}) {
  const voice = getVoiceLabelForHost(host, settings);
  return (Array.isArray(parts) ? parts : []).map((p) => {
    const text = String(typeof p === 'string' ? p : p?.text || '').trim();
    const ttsUrl = stripAudio ? '' : String(typeof p === 'object' ? p?.ttsUrl || '' : '').trim();
    const file = stripAudio ? '' : String(typeof p === 'object' ? p?.file || '' : '').trim();
    const bytes = stripAudio ? 0 : Number(typeof p === 'object' ? p?.bytes : 0) || 0;
    return {
      text,
      ttsUrl,
      file,
      bytes,
      voice: (typeof p === 'object' && p?.voice) || voice,
      hostId: host.id,
      hostName: host.name,
    };
  });
}

function resolveExplicitHost(host, settings = null) {
  if (host && typeof host === 'object' && host.id) {
    return hosts.HOSTS[host.id] || host;
  }
  if (typeof host === 'string' && host.trim()) {
    return hosts.getHost(host.trim());
  }
  return getActiveHost(settings || state.getSettings());
}

function pickHostWithTrackAffinity({ track = null, settings = null, seedHostId = '', slotId = '' } = {}) {
  const s = settings || state.getSettings();
  const pinnedNorm = hosts.mapLegacyPersona(s.pinnedHost);
  if (pinnedNorm && hosts.HOSTS[pinnedNorm]) {
    return { host: hosts.HOSTS[pinnedNorm], isRotationMode: false, acrossHostsCount: 0 };
  }

  const lang = hosts.normalizeLanguage(s.djLanguage);
  const langPool = hosts.getHostsByLanguage(lang);
  if (langPool.length === 1) {
    return { host: langPool[0], isRotationMode: false, acrossHostsCount: 0 };
  }
  const customSpeaker = String(s.customSpeaker || '').trim();
  const avoidHostId = hosts.mapLegacyPersona(seedHostId || getLastHostId());
  const timeSlot = slotId || brain.getTimeContext().slotId;

  if (track && track.id !== undefined && track.id !== null) {
    const requireAudio = s.ttsEnabled !== false;
    const cachedHosts = voiceAssets.findCachedTrackHosts(track.id, {
      language: lang,
      customSpeaker,
      requireAudio,
      allowTextHydration: true,
    });
    const acrossHostsCount = voiceAssets.countTrackVersionsAcrossHosts(track.id, {
      language: lang,
      customSpeaker,
    });
    const maxAcross = track.isDiscovery
      ? voiceAssets.MAX_DISCOVERY_VERSIONS
      : voiceAssets.MAX_ROTATION_TRACK_VERSIONS_ACROSS_HOSTS;

    const nonLastCached = cachedHosts.filter((c) => c.hostId !== avoidHostId);
    if (nonLastCached.length > 0) {
      return { host: nonLastCached[0].host, isRotationMode: true, acrossHostsCount };
    }
    if (cachedHosts.length > 0 && acrossHostsCount >= maxAcross) {
      return { host: cachedHosts[0].host, isRotationMode: true, acrossHostsCount };
    }

    const freshHost = hosts.pickHost({
      djLanguage: lang,
      pinnedHost: '',
      lastHostId: avoidHostId,
      slot: timeSlot,
    });
    return { host: freshHost, isRotationMode: true, acrossHostsCount };
  }

  const host = hosts.pickHost({
    djLanguage: lang,
    pinnedHost: '',
    lastHostId: avoidHostId,
    slot: timeSlot,
  });
  return { host, isRotationMode: true, acrossHostsCount: 0 };
}

function decideTransitionStrategy({
  prevTrack = null,
  nextTrack = null,
  station = null,
  pacing = null,
  recentMessages = null,
  settings = null,
  draftContext = null,
  featureContext = null,
  modularStreak = undefined,
  microSetRole = null,
  weather = undefined,
  time = null,
  now = Date.now(),
} = {}) {
  const s = settings || state.getSettings();
  const nowTs = Number.isFinite(Number(now)) ? Number(now) : Date.now();

  if (isQuietActive(s, nowTs) || isSleepStopped(nowTs) || s.autoDj === false) {
    return { mode: 'silence', segueStyle: 'tail', attachStinger: false, reason: 'hard_gate' };
  }

  if (featureContext) {
    return { mode: 'feature', segueStyle: 'intro', attachStinger: false, reason: 'feature_context' };
  }

  const effectivePacing = pacing || getPacingState();
  const msgs = Array.isArray(recentMessages)
    ? recentMessages
    : typeof state.getMessages === 'function'
      ? state.getMessages()
      : [];
  const pacingInfo = brain.analyzeRecentPacing(msgs, effectivePacing, s);
  if (pacingInfo.quietMode || pacingInfo.forceSilence) {
    return { mode: 'silence', segueStyle: 'tail', attachStinger: false, reason: 'pacing_silence', pacingInfo };
  }

  // Micro-Set Format Clock: cohesive intra-set seams flow smoothly in silence without breaking immersion
  if (
    microSetRole === 'intra_set' &&
    !nextTrack?.isDiscovery &&
    !effectivePacing?.forceSpeak &&
    (effectivePacing?.consecutiveSilentTracks ?? 0) < 2
  ) {
    return {
      mode: 'silence',
      segueStyle: 'tail',
      attachStinger: false,
      reason: 'micro_set_intra',
      pacingInfo,
    };
  }

  const effectiveStreak = Number.isFinite(Number(modularStreak))
    ? Math.max(0, Math.floor(Number(modularStreak)))
    : modularSinceLiveBridge;
  const tuneAt = getLastManualTuneAt();
  const recentlyTuned =
    tuneAt > 0 &&
    nowTs - tuneAt <= CROSS_ENERGY_TUNE_WINDOW_MS &&
    lastCrossEnergyTuneHandledAt !== tuneAt;
  const prevEnergy = getTrackEnergy(prevTrack);
  const nextEnergy = getTrackEnergy(nextTrack);
  const crossEnergyTrigger = Boolean(
    recentlyTuned &&
      prevEnergy !== null &&
      nextEnergy !== null &&
      Math.abs(prevEnergy - nextEnergy) >= CROSS_ENERGY_DELTA_THRESHOLD
  );

  if (effectiveStreak >= MODULAR_BEFORE_LIVE_RATIO || crossEnergyTrigger) {
    return {
      mode: 'live_bridge',
      segueStyle: 'cross',
      attachStinger: false,
      reason: effectiveStreak >= MODULAR_BEFORE_LIVE_RATIO ? 'ratio_4_to_1' : 'cross_energy_tune',
      crossEnergyTrigger,
      tuneAt,
      pacingInfo,
    };
  }

  const liveWeather = weather !== undefined ? weather : getCachedWeather(s);
  const timeCtx =
    time && typeof time === 'object'
      ? time
      : typeof brain.getTimeContext === 'function'
        ? brain.getTimeContext(new Date(nowTs))
        : null;
  const suppressWeather = Boolean(draftContext?.suppressWeather) || shouldSuppressWeather(liveWeather, nowTs);
  const attachStinger = !suppressWeather && Boolean(liveWeather || timeCtx);

  return {
    mode: 'modular_track',
    segueStyle: 'intro',
    attachStinger,
    reason: 'modular_80_20',
    pacingInfo,
  };
}

async function getOrCreateStinger({
  contextKind = 'opening',
  host = null,
  weather = null,
  time = null,
  settings = null,
  priority = 'background',
  activeUserScene: explicitUserScene = '',
  callModel = undefined,
} = {}) {
  const s = settings || state.getSettings();
  const timeCtx = time && typeof time === 'object' ? time : brain.getTimeContext();
  const resolvedHost = resolveExplicitHost(host, s);
  const isEn = resolvedHost.language === 'en';
  const voiceSig = voiceAssets.buildVoiceSig(resolvedHost, s);
  const voiceLabel = getVoiceLabelForHost(resolvedHost, s);
  const weatherBucket = voiceAssets.buildWeatherBucket(weather, timeCtx);
  const bucketKey = voiceAssets.buildStingerBucketKey({
    voiceSig,
    contextKind,
    slotId: timeCtx.slotId,
    hour: timeCtx.hour,
    city: s.city || weather?.city || '',
    radioName: s.radioName || 'ChrisFM',
    weatherBucket,
  });

  const liveSceneText = String(explicitUserScene || getActiveUserScene()?.text || '').trim();
  const requireAudio = s.ttsEnabled !== false;
  const defaultTitle = brain.defaultSegmentTitle(
    timeCtx,
    isEn,
    contextKind === 'hourly' ? 'station_id' : contextKind === 'opening' ? 'cold_open' : 'quick_touch'
  );

  const hit = voiceAssets.getStinger(bucketKey, { requireAudio });
  const hitConflictsScene = Boolean(hit && stingerConflictsWithUserScene(hit.text, liveSceneText));
  if (hit && !hitConflictsScene) {
    const shouldGenNext = requireAudio && voiceAssets.shouldGenerateNextStinger(hit.bucket);
    if (!shouldGenNext) {
      voiceAssets.markStingerPlayed(bucketKey, hit.file);
      return {
        text: hit.text,
        ttsUrl: requireAudio ? hit.ttsUrl : '',
        file: requireAudio ? hit.file : '',
        bytes: requireAudio ? hit.bytes : 0,
        voice: voiceLabel,
        hostId: resolvedHost.id,
        hostName: resolvedHost.name,
        segmentTitle: defaultTitle,
        cached: true,
        bucketKey,
      };
    }
  }

  if (isPublicModeIdle() || isSleepStopped()) {
    return null;
  }

  return voiceAssets.runSingleFlight(`stinger:${bucketKey}`, async () => {
    const reHitRaw = voiceAssets.getStinger(bucketKey, { requireAudio });
    const reHit =
      reHitRaw && !stingerConflictsWithUserScene(reHitRaw.text, liveSceneText) ? reHitRaw : null;
    if (reHit && !(requireAudio && voiceAssets.shouldGenerateNextStinger(reHit.bucket))) {
      voiceAssets.markStingerPlayed(bucketKey, reHit.file);
      return {
        text: reHit.text,
        ttsUrl: requireAudio ? reHit.ttsUrl : '',
        file: requireAudio ? reHit.file : '',
        bytes: requireAudio ? reHit.bytes : 0,
        voice: voiceLabel,
        hostId: resolvedHost.id,
        hostName: resolvedHost.name,
        segmentTitle: defaultTitle,
        cached: true,
        bucketKey,
      };
    }

    if (isPublicModeIdle() || isSleepStopped()) {
      return null;
    }

    const startEpoch = voiceAssets.getEpoch('stingers');
    const existingVariants = (reHitRaw?.bucket?.variants || []).map((v) => v.text).filter(Boolean);

    let gen = null;
    try {
      gen = await brain.generateTimeWeatherStinger({
        host: resolvedHost,
        time: timeCtx,
        weather,
        contextKind,
        settings: s,
        existingVariants,
        activeUserScene: liveSceneText,
        priority,
        ...(typeof callModel === 'function' ? { callModel } : {}),
      });
    } catch {
      gen = null;
    }

    if (isPublicModeIdle() || isSleepStopped()) {
      return null;
    }

    if (!gen || !String(gen.text || '').trim()) {
      if (reHit) {
        voiceAssets.markStingerPlayed(bucketKey, reHit.file);
        return {
          text: reHit.text,
          ttsUrl: requireAudio ? reHit.ttsUrl : '',
          file: requireAudio ? reHit.file : '',
          bytes: requireAudio ? reHit.bytes : 0,
          voice: voiceLabel,
          hostId: resolvedHost.id,
          hostName: resolvedHost.name,
          segmentTitle: defaultTitle,
          cached: true,
          bucketKey,
        };
      }
      return null;
    }

    const cleanText = String(gen.text).trim();
    const segmentTitle = String(gen.segmentTitle || '').trim() || defaultTitle;

    // Spec §1: skip disk persistence for stingers when ttsEnabled === false
    if (!requireAudio) {
      return {
        text: cleanText,
        ttsUrl: '',
        file: '',
        bytes: 0,
        voice: voiceLabel,
        hostId: resolvedHost.id,
        hostName: resolvedHost.name,
        segmentTitle,
        cached: false,
        bucketKey,
      };
    }

    const variantIdx = reHitRaw?.bucket?.variants?.length || 0;
    const fileNamePrefix = voiceAssets.buildStingerFilePrefix(voiceSig, bucketKey, variantIdx);
    const persistToBucket = !liveSceneText || !hitConflictsScene;
    let synth = null;
    const stingerDelivery = buildDeliveryMeta({
      segmentType: contextKind === 'hourly' ? 'station_id' : contextKind === 'opening' ? 'cold_open' : 'quick_touch',
      slotId: timeCtx.slotId,
      liveScene: liveSceneText,
    });
    try {
      synth = await tts.synthesize(
        cleanText,
        resolvedHost.id,
        persistToBucket
          ? {
              customSpeaker: s.customSpeaker,
              delivery: stingerDelivery,
              targetDir: voiceAssets.getBucketDir('stingers'),
              urlPrefix: voiceAssets.getBucketUrlPrefix('stingers'),
              fileNamePrefix,
              skipDefaultCleanup: true,
            }
          : {
              customSpeaker: s.customSpeaker,
              delivery: stingerDelivery,
            }
      );
    } catch {
      synth = null;
    }

    if (isPublicModeIdle() || isSleepStopped()) {
      if (persistToBucket && (synth?.file || synth?.url)) {
        voiceAssets.cleanupTempAssetFiles([synth.file || synth.url], 'stingers');
      }
      return null;
    }

    if (synth && synth.url) {
      if (!persistToBucket) {
        return {
          text: cleanText,
          ttsUrl: synth.url,
          file: synth.file || '',
          bytes: Number(synth.bytes) || 0,
          voice: synth.voice || voiceLabel,
          hostId: resolvedHost.id,
          hostName: resolvedHost.name,
          segmentTitle,
          cached: false,
          bucketKey,
        };
      }
      const saved = voiceAssets.saveStinger({
        bucketKey,
        contextKind,
        slotId: timeCtx.slotId,
        weatherBucket,
        voiceSig,
        text: cleanText,
        file: synth.file,
        ttsUrl: synth.url,
        bytes: synth.bytes,
        startEpoch,
        requireAudio: true,
      });
      if (saved.saved && saved.variant) {
        voiceAssets.markStingerPlayed(bucketKey, saved.variant.file);
        return {
          text: saved.variant.text,
          ttsUrl: saved.variant.ttsUrl,
          file: saved.variant.file,
          bytes: saved.variant.bytes,
          voice: synth.voice || voiceLabel,
          hostId: resolvedHost.id,
          hostName: resolvedHost.name,
          segmentTitle,
          cached: false,
          bucketKey,
        };
      }
    }

    // TTS or save failed during next-variant generation -> preserve healthy cached audio if available
    if (reHit && reHit.ttsUrl) {
      voiceAssets.markStingerPlayed(bucketKey, reHit.file);
      return {
        text: reHit.text,
        ttsUrl: reHit.ttsUrl,
        file: reHit.file,
        bytes: reHit.bytes,
        voice: voiceLabel,
        hostId: resolvedHost.id,
        hostName: resolvedHost.name,
        segmentTitle: defaultTitle,
        cached: true,
        bucketKey,
      };
    }

    return {
      text: cleanText,
      ttsUrl: '',
      file: '',
      bytes: 0,
      voice: synth?.voice || voiceLabel,
      hostId: resolvedHost.id,
      hostName: resolvedHost.name,
      segmentTitle,
      cached: false,
      bucketKey,
    };
  });
}

async function getOrCreateTrackLiner({
  track,
  host = null,
  settings = null,
  seedHostId = '',
  priority = 'background',
  callModel = undefined,
} = {}) {
  if (!track || track.id === undefined || track.id === null) return null;

  const s = settings || state.getSettings();
  const pinnedNorm = hosts.mapLegacyPersona(s.pinnedHost);
  const langPool = hosts.getHostsByLanguage(s.djLanguage);
  const isRotationMode = !pinnedNorm && langPool.length > 1;
  const requireAudio = s.ttsEnabled !== false;
  const customSpeaker = String(s.customSpeaker || '').trim();

  const resolvedHost = host
    ? resolveExplicitHost(host, s)
    : pickHostWithTrackAffinity({
        track,
        settings: s,
        seedHostId,
      }).host;

  const voiceSig = voiceAssets.buildVoiceSig(resolvedHost, s);
  const voiceLabel = getVoiceLabelForHost(resolvedHost, s);
  const acrossHostsCount = isRotationMode
    ? voiceAssets.countTrackVersionsAcrossHosts(track.id, {
        language: resolvedHost.language,
        customSpeaker,
      })
    : null;

  const formatHit = (hit, { stripAudio = false, hydrated = false } = {}) => ({
    key: hit.key,
    trackId: String(hit.trackId),
    angle: hit.angle,
    segmentType: hit.segmentType || 'track_story',
    segmentTitle: hit.segmentTitle || '',
    say: hit.say,
    parts: enrichAssetParts(hit.parts, resolvedHost, s, { stripAudio }),
    hasAudio: stripAudio ? false : Boolean(hit.hasAudio),
    cached: true,
    hydrated,
    savedToAssets: true,
    evergreenValid: true,
    hostId: resolvedHost.id,
    hostName: resolvedHost.name,
    voice: voiceLabel,
    assetSource: 'cached_track',
  });

  const hit = voiceAssets.getTrackLiner(track.id, voiceSig, {
    requireAudio,
    allowTextHydration: requireAudio,
  });

  // Case 1: Hit text-only version while TTS is now enabled -> 0 LLM direct audio hydration
  if (hit && hit.needsAudioHydration && requireAudio) {
    return voiceAssets.runSingleFlight(`track-hydrate:${voiceSig.hash}:${track.id}:${hit.angle}`, async () => {
      if (isPublicModeIdle() || isSleepStopped()) return null;

      const freshCheck = voiceAssets.getTrackLiner(track.id, voiceSig, {
        requireAudio: true,
        allowTextHydration: true,
      });
      if (freshCheck && !freshCheck.needsAudioHydration && freshCheck.hasAudio) {
        voiceAssets.markTrackVersionPlayed(freshCheck.key, freshCheck.angle);
        return formatHit(freshCheck);
      }

      const targetHit = freshCheck || hit;
      const startEpoch = voiceAssets.getEpoch('tracks');
      const partTexts = targetHit.parts.map((p) => p.text).filter(Boolean);
      const fileNamePrefix = voiceAssets.buildTrackFilePrefix(voiceSig, track.id, targetHit.angle);

      const synthParts = await tts.synthesizeParts(partTexts, resolvedHost.id, {
        ttsEnabled: true,
        customSpeaker: s.customSpeaker,
        delivery: buildDeliveryMeta({ track, segmentType: targetHit.segmentType || 'track_story' }),
        targetDir: voiceAssets.getBucketDir('tracks'),
        urlPrefix: voiceAssets.getBucketUrlPrefix('tracks'),
        fileNamePrefix,
        skipDefaultCleanup: true,
      });

      if (isPublicModeIdle() || isSleepStopped()) {
        voiceAssets.cleanupTempAssetFiles(synthParts, 'tracks');
        return null;
      }

      const allComplete =
        synthParts.length >= partTexts.length &&
        synthParts.length > 0 &&
        synthParts.every((p) => Boolean(p?.ttsUrl) && Number(p?.bytes) > voiceAssets.MIN_ASSET_AUDIO_BYTES);

      if (allComplete) {
        const hydrated = voiceAssets.hydrateTrackVersionAudio({
          key: targetHit.key,
          trackId: track.id,
          voiceSig,
          angle: targetHit.angle,
          parts: synthParts,
          startEpoch,
        });
        if (hydrated.saved && hydrated.version) {
          voiceAssets.markTrackVersionPlayed(targetHit.key, targetHit.angle);
          return formatHit(
            { ...targetHit, parts: hydrated.parts, hasAudio: true },
            { hydrated: true }
          );
        }
        return formatHit(targetHit, { stripAudio: true });
      }

      voiceAssets.cleanupTempAssetFiles(synthParts, 'tracks');
      return formatHit(targetHit, { stripAudio: true });
    });
  }

  // Case 2: Hit healthy version and no opportunistic next angle needed -> 0 LLM / 0 TTS
  if (hit && !hit.needsAudioHydration) {
    const shouldGenNext = voiceAssets.shouldGenerateNextTrackAngle(hit.entry, {
      isDiscovery: Boolean(track.isDiscovery),
      acrossHostsCount,
      isRotationMode,
    });
    if (!shouldGenNext) {
      voiceAssets.markTrackVersionPlayed(hit.key, hit.angle);
      return formatHit(hit, { stripAudio: !requireAudio });
    }
  }

  // Case 3: Cache miss or opportunistic next angle accumulation
  if (isPublicModeIdle() || isSleepStopped()) {
    return null;
  }

  return voiceAssets.runSingleFlight(`track-gen:${voiceSig.hash}:${track.id}`, async () => {
    const freshEntry = voiceAssets.getTrackEntry(track.id, voiceSig);
    const freshAcross = isRotationMode
      ? voiceAssets.countTrackVersionsAcrossHosts(track.id, {
          language: resolvedHost.language,
          customSpeaker,
        })
      : null;
    const nextAngle = voiceAssets.pickNextTrackAngle(freshEntry);
    const stillShouldGen =
      Boolean(nextAngle) &&
      voiceAssets.shouldGenerateNextTrackAngle(freshEntry, {
        isDiscovery: Boolean(track.isDiscovery),
        acrossHostsCount: freshAcross,
        isRotationMode,
      });

    if (!stillShouldGen) {
      const latestHit = voiceAssets.getTrackLiner(track.id, voiceSig, {
        requireAudio,
        allowTextHydration: false,
      });
      if (latestHit) {
        voiceAssets.markTrackVersionPlayed(latestHit.key, latestHit.angle);
        return formatHit(latestHit, { stripAudio: !requireAudio });
      }
    }

    if (isPublicModeIdle() || isSleepStopped()) return null;

    const startEpoch = voiceAssets.getEpoch('tracks');
    const angle = nextAngle || 'arrangement';

    let artistBioSummary = '';
    if (track.artist && typeof artistBio.getArtistBio === 'function') {
      try {
        const primaryArtist = String(track.artist).split(/[/、,&]/)[0].trim();
        const bioRec = await artistBio.getArtistBio(primaryArtist, { allowNetwork: false });
        if (bioRec?.summary) artistBioSummary = bioRec.summary;
      } catch {
        artistBioSummary = '';
      }
    }

    let musicologyCard = null;
    if (typeof musicology.getMusicologyCard === 'function') {
      const allowMusicologyNet = isBackgroundAllowed() && !isPublicModeIdle();
      try {
        musicologyCard = await musicology.getMusicologyCard(track, {
          allowNetwork: allowMusicologyNet,
          timeoutMs: allowMusicologyNet ? 2000 : 1200,
        });
      } catch {
        musicologyCard = null;
      }
    }

    const trackTag =
      typeof state.getTrackTags === 'function'
        ? state.getTrackTags()?.tracks?.[String(track.id)] || null
        : null;

    let ai = null;
    try {
      ai = await brain.generateEvergreenTrackLiner({
        track,
        angle,
        host: resolvedHost,
        artistBioSummary,
        trackTag,
        musicologyCard,
        settings: s,
        priority,
        ...(typeof callModel === 'function' ? { callModel } : {}),
      });
    } catch {
      ai = null;
    }

    if (!ai || (!ai.parts?.length && !ai.say)) {
      if (hit && !hit.needsAudioHydration) {
        voiceAssets.markTrackVersionPlayed(hit.key, hit.angle);
        return formatHit(hit, { stripAudio: !requireAudio });
      }
      return null;
    }

    let finalPartsText = Array.isArray(ai.parts) && ai.parts.length ? ai.parts.slice() : [ai.say];
    let finalSay = String(ai.say || '').trim() || brain.joinSpeechParts(finalPartsText, resolvedHost.language === 'en');

    // Evergreen anti-anachronism validation (entity-masked) + at most 1 targeted rewrite
    let validation = voiceAssets.validateEvergreenText(finalPartsText, {
      forbidPrevTrack: true,
      track,
    });
    if (!validation.ok && typeof brain.rewriteEvergreenLiner === 'function') {
      try {
        const rewritten = await brain.rewriteEvergreenLiner({
          draftText: finalSay,
          violations: validation.violations,
          track,
          host: resolvedHost,
          forbidPrevTrack: true,
          priority,
          ...(typeof callModel === 'function' ? { callModel } : {}),
        });
        if (rewritten && ((Array.isArray(rewritten.parts) && rewritten.parts.length) || rewritten.say)) {
          finalPartsText =
            Array.isArray(rewritten.parts) && rewritten.parts.length ? rewritten.parts : [rewritten.say];
          finalSay =
            String(rewritten.say || '').trim() ||
            brain.joinSpeechParts(finalPartsText, resolvedHost.language === 'en');
          validation = voiceAssets.validateEvergreenText(finalPartsText, {
            forbidPrevTrack: true,
            track,
          });
        }
      } catch {
        // Keep original draft for temporary playback; evergreenValid stays false
      }
    }

    const evergreenValid = Boolean(validation.ok);

    if (finalPartsText.length === 1 && typeof tts.splitSpeechParts === 'function') {
      const split = tts.splitSpeechParts(finalPartsText[0]);
      if (split.length) finalPartsText = split;
    } else if (finalPartsText.length > 1 && typeof tts.splitLongClause === 'function') {
      const split = finalPartsText.flatMap((part) => tts.splitLongClause(part));
      if (split.length) finalPartsText = split;
    }
    if (!finalPartsText.length && finalSay) {
      finalPartsText = [finalSay];
    }

    // Secondary Zero-Idle guard after LLM and before paid TTS
    if (isPublicModeIdle() || isSleepStopped()) {
      return null;
    }

    const segmentType = ai.segmentType || (angle === 'quick_touch' ? 'quick_touch' : 'track_story');
    const segmentTitle = String(ai.segmentTitle || '').trim();

    // Still violating evergreen rules after 1 rewrite: allow temporary playback ONLY, never store in permanent assets
    if (!evergreenValid) {
      const tempParts = await tts.synthesizeParts(finalPartsText, resolvedHost.id, {
        ttsEnabled: s.ttsEnabled,
        customSpeaker: s.customSpeaker,
        delivery: buildDeliveryMeta({ track, segmentType }),
      });
      return {
        key: voiceAssets.makeTrackKey(voiceSig, track.id),
        trackId: String(track.id),
        angle,
        segmentType,
        segmentTitle,
        say: finalSay,
        parts: enrichAssetParts(tempParts, resolvedHost, s, { stripAudio: !requireAudio }),
        hasAudio: Boolean(requireAudio && tempParts.length && tempParts.every((p) => Boolean(p?.ttsUrl))),
        cached: false,
        savedToAssets: false,
        evergreenValid: false,
        hostId: resolvedHost.id,
        hostName: resolvedHost.name,
        voice: tempParts[0]?.voice || voiceLabel,
        assetSource: 'generated_track',
      };
    }

    // Text-only mode (ttsEnabled === false): persist validated text version for later zero-LLM audio hydration
    if (!requireAudio) {
      const textParts = await tts.synthesizeParts(finalPartsText, resolvedHost.id, {
        ttsEnabled: false,
        customSpeaker: s.customSpeaker,
      });
      const saved = voiceAssets.saveTrackLiner({
        track,
        angle,
        voiceSig,
        segmentType,
        segmentTitle,
        say: finalSay,
        parts: textParts,
        startEpoch,
        requireAudio: false,
      });
      if (saved.saved) {
        voiceAssets.markTrackVersionPlayed(saved.key, angle);
      }
      return {
        key: saved.key || voiceAssets.makeTrackKey(voiceSig, track.id),
        trackId: String(track.id),
        angle,
        segmentType,
        segmentTitle,
        say: finalSay,
        parts: enrichAssetParts(textParts, resolvedHost, s, { stripAudio: true }),
        hasAudio: false,
        cached: false,
        savedToAssets: Boolean(saved.saved),
        evergreenValid: true,
        hostId: resolvedHost.id,
        hostName: resolvedHost.name,
        voice: voiceLabel,
        assetSource: 'generated_track',
      };
    }

    // Full TTS mode: synthesize into voice_assets/tracks with all-or-nothing completeness gate
    const fileNamePrefix = voiceAssets.buildTrackFilePrefix(voiceSig, track.id, angle);
    const synthParts = await tts.synthesizeParts(finalPartsText, resolvedHost.id, {
      ttsEnabled: true,
      customSpeaker: s.customSpeaker,
      delivery: buildDeliveryMeta({ track, segmentType }),
      targetDir: voiceAssets.getBucketDir('tracks'),
      urlPrefix: voiceAssets.getBucketUrlPrefix('tracks'),
      fileNamePrefix,
      skipDefaultCleanup: true,
    });

    if (isPublicModeIdle() || isSleepStopped()) {
      voiceAssets.cleanupTempAssetFiles(synthParts, 'tracks');
      return null;
    }

    const allComplete =
      synthParts.length >= finalPartsText.length &&
      synthParts.length > 0 &&
      synthParts.every((p) => Boolean(p?.ttsUrl) && Number(p?.bytes) > voiceAssets.MIN_ASSET_AUDIO_BYTES);

    if (allComplete) {
      const saved = voiceAssets.saveTrackLiner({
        track,
        angle,
        voiceSig,
        segmentType,
        segmentTitle,
        say: finalSay,
        parts: synthParts,
        startEpoch,
        requireAudio: true,
      });
      if (saved.saved && saved.version) {
        voiceAssets.markTrackVersionPlayed(saved.key, angle);
        return {
          key: saved.key,
          trackId: String(track.id),
          angle,
          segmentType,
          segmentTitle,
          say: finalSay,
          parts: enrichAssetParts(saved.version.parts, resolvedHost, s),
          hasAudio: true,
          cached: false,
          savedToAssets: true,
          evergreenValid: true,
          hostId: resolvedHost.id,
          hostName: resolvedHost.name,
          voice: synthParts[0]?.voice || voiceLabel,
          assetSource: 'generated_track',
        };
      }
      // saveTrackLiner rejected (e.g. stale_epoch) and unlinked temp files -> return text-only safely
      return {
        key: voiceAssets.makeTrackKey(voiceSig, track.id),
        trackId: String(track.id),
        angle,
        segmentType,
        segmentTitle,
        say: finalSay,
        parts: enrichAssetParts(synthParts, resolvedHost, s, { stripAudio: true }),
        hasAudio: false,
        cached: false,
        savedToAssets: false,
        evergreenValid: true,
        hostId: resolvedHost.id,
        hostName: resolvedHost.name,
        voice: synthParts[0]?.voice || voiceLabel,
        assetSource: 'generated_track',
      };
    }

    // Partial/failed TTS: immediately unlink any written parts and never pollute permanent index;
    // fall back to an existing healthy cached angle if available so audio keeps playing seamlessly.
    voiceAssets.cleanupTempAssetFiles(synthParts, 'tracks');
    if (hit && !hit.needsAudioHydration && hit.hasAudio) {
      voiceAssets.markTrackVersionPlayed(hit.key, hit.angle);
      return formatHit(hit, { stripAudio: false });
    }
    return {
      key: voiceAssets.makeTrackKey(voiceSig, track.id),
      trackId: String(track.id),
      angle,
      segmentType,
      segmentTitle,
      say: finalSay,
      parts: enrichAssetParts(synthParts, resolvedHost, s, { stripAudio: true }),
      hasAudio: false,
      cached: false,
      savedToAssets: false,
      evergreenValid: true,
      hostId: resolvedHost.id,
      hostName: resolvedHost.name,
      voice: synthParts[0]?.voice || voiceLabel,
      assetSource: 'generated_track',
    };
  });
}

async function composeOpeningBroadcast({
  track = null,
  host = null,
  weather = null,
  station = null,
  settings = null,
  time = null,
  priority = 'interactive',
  callModel = undefined,
} = {}) {
  const s = settings || state.getSettings();
  const timeCtx = time && typeof time === 'object' ? time : brain.getTimeContext();
  const resolvedHost = host
    ? resolveExplicitHost(host, s)
    : pickHostWithTrackAffinity({
        track,
        settings: s,
        seedHostId: getLastHostId(),
        slotId: timeCtx.slotId,
      }).host;

  const isEn = resolvedHost.language === 'en';
  const voiceLabel = getVoiceLabelForHost(resolvedHost, s);

  if (isQuietActive(s)) {
    return {
      host: resolvedHost,
      hostId: resolvedHost.id,
      hostName: resolvedHost.name,
      parts: [],
      say: '',
      reply: '',
      segmentTitle: '',
      segmentType: 'silence',
      segueStyle: 'tail',
      mentionedWeather: false,
      assetSource: 'silence',
      stingerCached: false,
      linerCached: false,
    };
  }

  const stingerPromise = getOrCreateStinger({
    contextKind: 'opening',
    host: resolvedHost,
    weather,
    time: timeCtx,
    settings: s,
    priority,
    callModel,
  }).catch(() => null);

  const linerPromise =
    track && track.id !== undefined && track.id !== null
      ? getOrCreateTrackLiner({
          track,
          host: resolvedHost,
          settings: s,
          priority,
          callModel,
        }).catch(() => null)
      : Promise.resolve(null);

  const [stinger, liner] = await Promise.all([stingerPromise, linerPromise]);

  const parts = [];
  let mentionedWeather = false;

  if (stinger && String(stinger.text || '').trim()) {
    parts.push({
      text: stinger.text,
      ttsUrl: stinger.ttsUrl || '',
      file: stinger.file || '',
      bytes: Number(stinger.bytes) || 0,
      voice: stinger.voice || voiceLabel,
      hostId: resolvedHost.id,
      hostName: resolvedHost.name,
    });
    mentionedWeather = Boolean(detectWeatherMentionInText(stinger.text) || weather);
  }

  if (liner && Array.isArray(liner.parts) && liner.parts.length) {
    for (const p of liner.parts) {
      parts.push({
        text: p.text,
        ttsUrl: p.ttsUrl || '',
        file: p.file || '',
        bytes: Number(p.bytes) || 0,
        voice: p.voice || voiceLabel,
        hostId: resolvedHost.id,
        hostName: resolvedHost.name,
      });
    }
  }

  if (track && track.name && (!liner || !Array.isArray(liner.parts) || !liner.parts.length) && parts.length > 0) {
    const artistSuffix = track.artist ? (isEn ? ` by ${track.artist}` : `，来自${track.artist}`) : '';
    const introText = isEn
      ? `First up on the dial is "${track.name}"${artistSuffix}.`
      : `第一首歌，先听这首《${track.name}》${artistSuffix}。`;
    let introSynth = null;
    if (s.ttsEnabled !== false && !isPublicModeIdle() && !isSleepStopped()) {
      try {
        introSynth = await tts.synthesize(introText, resolvedHost.id, {
          customSpeaker: s.customSpeaker,
          delivery: buildDeliveryMeta({ track, segmentType: 'cold_open', slotId: timeCtx.slotId }),
        });
      } catch {
        introSynth = null;
      }
    }
    parts.push({
      text: introText,
      ttsUrl: introSynth?.url || '',
      file: introSynth?.file || '',
      bytes: Number(introSynth?.bytes) || 0,
      voice: introSynth?.voice || voiceLabel,
      hostId: resolvedHost.id,
      hostName: resolvedHost.name,
    });
  }

  if (!parts.length) {
    const radioName = String(s.radioName || 'ChrisFM').trim() || 'ChrisFM';
    const fallbackText = isEn
      ? `Welcome to ${radioName}, ${resolvedHost.name} with you${track?.name ? ` — starting off with ${track.name}` : ''}.`
      : `这里是 ${radioName}，我是${resolvedHost.name}${track?.name ? `，先从《${track.name}》开始` : ''}。`;
    parts.push({
      text: fallbackText,
      ttsUrl: '',
      file: '',
      bytes: 0,
      voice: voiceLabel,
      hostId: resolvedHost.id,
      hostName: resolvedHost.name,
    });
  }

  const allHaveAudio =
    parts.length > 0 &&
    parts.every((p) => Boolean(p?.ttsUrl) && Number(p?.bytes) > voiceAssets.MIN_ASSET_AUDIO_BYTES);
  if (s.ttsEnabled === false || !allHaveAudio) {
    for (const p of parts) {
      p.ttsUrl = '';
      p.file = '';
      p.bytes = 0;
    }
  }

  const say = brain.joinSpeechParts(
    parts.map((p) => p.text),
    isEn
  );
  const segmentTitle =
    liner?.segmentTitle ||
    stinger?.segmentTitle ||
    (station?.name ? `${station.freq ? `${station.freq} ` : ''}${station.name}` : '') ||
    brain.defaultSegmentTitle(timeCtx, isEn, 'cold_open');

  const assetSource =
    stinger && liner
      ? 'stitched'
      : liner
        ? liner.cached
          ? 'cached_track'
          : 'generated_track'
        : stinger
          ? stinger.cached
            ? 'cached_stinger'
            : 'generated_stinger'
          : 'fallback';

  return {
    host: resolvedHost,
    hostId: resolvedHost.id,
    hostName: resolvedHost.name,
    parts,
    say,
    reply: say,
    segmentTitle,
    segmentType: 'cold_open',
    segueStyle: 'intro',
    mentionedWeather,
    assetSource,
    stingerCached: Boolean(stinger?.cached),
    linerCached: Boolean(liner?.cached),
  };
}

async function generateAndStoreSingleBridge({
  prevTrack,
  nextTrack,
  settings,
  weather,
  station = null,
  seedHostId = '',
  pacing = null,
  draftContext = null,
  featureContext = null,
  forceLore = undefined,
  modularStreak = undefined,
  microSetRole = null,
  priority = 'background',
  callModel = undefined,
}) {
  const s = settings || state.getSettings();
  const key = bridgeKey(prevTrack.id, nextTrack.id);

  // Silent / quiet window / sleep-stopped / autoDj off: never synthesize spoken background bridges
  if (isQuietActive(s) || isSleepStopped() || s.autoDj === false) {
    const quietHost = getActiveHost(s);
    return {
      key,
      prevId: prevTrack.id,
      nextId: nextTrack.id,
      hostId: quietHost.id,
      hostName: quietHost.name,
      segmentType: 'silence',
      segmentTitle: '',
      segueStyle: 'tail',
      assetSource: 'silence',
      kind: 'bridge',
      parts: [],
      say: '',
      ttsUrl: '',
      voice: '',
      mentionedWeather: false,
      createdAt: Date.now(),
    };
  }

  const effectivePacing = pacing || getPacingState();
  const effectiveFreq = getEffectiveTalkFrequency(s);
  const lessMode = effectiveFreq === 'less';
  const intraSetSilenced =
    microSetRole === 'intra_set' &&
    !nextTrack?.isDiscovery &&
    !effectivePacing?.forceSpeak &&
    (effectivePacing?.consecutiveSilentTracks ?? 0) < 2;
  const mustSpeak = Boolean(featureContext)
    ? true
    : intraSetSilenced
      ? false
      : lessMode
        ? Boolean(effectivePacing?.forceSpeak || (effectivePacing?.consecutiveSilentTracks ?? 0) >= 3)
        : Boolean(effectivePacing?.forceSpeak || (effectivePacing?.consecutiveSilentTracks ?? 0) >= 1);

  if (bridgeCache.has(key)) {
    const existing = bridgeCache.get(key);
    const existingSilent =
      existing.segmentType === 'silence' ||
      (!(existing.parts && existing.parts.length) && !String(existing.say || '').trim());
    // Never reuse a stale cached silence when pacing requires speaking
    if (!mustSpeak || !existingSilent) {
      emitEvent('bridge-ready', existing);
      return existing;
    }
    bridgeCache.delete(key);
  }
  if (bridgeInFlight.has(key)) {
    return bridgeInFlight.get(key);
  }

  const work = (async () => {
    const time = brain.getTimeContext();
    const liveWeather = weather || getCachedWeather(s);
    const mergedDraftContext = draftContext
      ? {
          suppressWeather: Boolean(draftContext.suppressWeather || shouldSuppressWeather(liveWeather)),
          recentTopics: Array.isArray(draftContext.recentTopics) ? [...draftContext.recentTopics] : [...recentTopics],
          earlierDrafts: Array.isArray(draftContext.earlierDrafts) ? [...draftContext.earlierDrafts] : [],
        }
      : {
          suppressWeather: shouldSuppressWeather(liveWeather),
          recentTopics: [...recentTopics],
          earlierDrafts: [],
        };

    let resolvedStation = station || null;
    if (!resolvedStation) {
      const stationsMod = getStationsModule();
      if (stationsMod && typeof stationsMod.getEffectiveStations === 'function') {
        try {
          const stId = stationsMod.isValidStationId(s.activeStationId) ? s.activeStationId : 'now';
          resolvedStation = stationsMod.findStationById(stationsMod.getEffectiveStations({ stateApi: state }), stId);
        } catch {
          resolvedStation = null;
        }
      }
    }

    const strategy = decideTransitionStrategy({
      prevTrack,
      nextTrack,
      station: resolvedStation,
      pacing: effectivePacing,
      recentMessages: state.getMessages(),
      settings: s,
      draftContext: mergedDraftContext,
      featureContext,
      modularStreak,
      microSetRole,
      weather: liveWeather,
      time,
    });

    // Strategy 1: Deterministic silence (0 LLM / 0 TTS)
    if (strategy.mode === 'silence') {
      const quietHost = getActiveHost(s);
      const silentBridge = {
        key,
        prevId: prevTrack.id,
        nextId: nextTrack.id,
        hostId: quietHost.id,
        hostName: quietHost.name,
        segmentType: 'silence',
        segmentTitle: '',
        segueStyle: 'tail',
        assetSource: 'silence',
        kind: 'bridge',
        parts: [],
        say: '',
        ttsUrl: '',
        voice: '',
        mentionedWeather: false,
        createdAt: Date.now(),
      };
      storeBridge(key, silentBridge);
      emitEvent('bridge-ready', silentBridge);
      return silentBridge;
    }

    // Strategy 2: 80% Modular Track Liner (+ optional short-lived transition stinger)
    if (strategy.mode === 'modular_track') {
      // Pick future host with cache affinity WITHOUT mutating global lastHostId
      const { host } = pickHostWithTrackAffinity({
        track: nextTrack,
        settings: s,
        seedHostId: seedHostId || getLastHostId(),
        slotId: time.slotId,
      });
      const voiceLabel = getVoiceLabelForHost(host, s);

      const liner = await getOrCreateTrackLiner({
        track: nextTrack,
        host,
        settings: s,
        priority,
        callModel,
      });

      if (isPublicModeIdle() || isSleepStopped() || isQuietActive(state.getSettings())) {
        return null;
      }

      if (liner && Array.isArray(liner.parts) && liner.parts.length) {
        let stinger = null;
        if (strategy.attachStinger) {
          stinger = await getOrCreateStinger({
            contextKind: 'transition',
            host,
            weather: liveWeather,
            time,
            settings: s,
            priority,
            callModel,
          }).catch(() => null);
        }

        if (isPublicModeIdle() || isSleepStopped() || isQuietActive(state.getSettings())) {
          return null;
        }

        const combinedParts = [];
        if (stinger && String(stinger.text || '').trim()) {
          combinedParts.push({
            text: stinger.text,
            ttsUrl: stinger.ttsUrl || '',
            file: stinger.file || '',
            bytes: Number(stinger.bytes) || 0,
            voice: stinger.voice || voiceLabel,
            hostId: host.id,
            hostName: host.name,
          });
        }
        for (const p of liner.parts) {
          combinedParts.push({
            text: p.text,
            ttsUrl: p.ttsUrl || '',
            file: p.file || '',
            bytes: Number(p.bytes) || 0,
            voice: p.voice || voiceLabel,
            hostId: host.id,
            hostName: host.name,
          });
        }

        const requireModularAudio = s.ttsEnabled !== false && tts.hasApiKey();
        const hasFullModularAudio =
          combinedParts.length > 0 &&
          combinedParts.every((p) => Boolean(p?.ttsUrl) && Number(p?.bytes) > voiceAssets.MIN_ASSET_AUDIO_BYTES);
        if (requireModularAudio && !hasFullModularAudio) {
          for (const p of combinedParts) {
            p.ttsUrl = '';
            p.file = '';
            p.bytes = 0;
          }
        }

        const spokenSay = brain.joinSpeechParts(
          combinedParts.map((p) => p.text),
          host.language === 'en'
        );
        const mentionedWeather = Boolean(
          stinger && (detectWeatherMentionInText(stinger.text) || liveWeather)
        );
        const assetSource = stinger
          ? 'stitched'
          : liner.cached
            ? 'cached_track'
            : 'generated_track';

        modularSinceLiveBridge = Number.isFinite(Number(modularStreak))
          ? Math.max(0, Math.floor(Number(modularStreak))) + 1
          : modularSinceLiveBridge + 1;

        const bridge = {
          key,
          prevId: prevTrack.id,
          nextId: nextTrack.id,
          hostId: host.id,
          hostName: host.name,
          segmentType: liner.segmentType || 'track_story',
          segmentTitle: liner.segmentTitle || '',
          segueStyle: 'intro',
          assetSource,
          kind: 'bridge',
          parts: combinedParts,
          say: spokenSay,
          ttsUrl: combinedParts[0]?.ttsUrl || '',
          voice: combinedParts[0]?.voice || voiceLabel,
          mentionedWeather,
          createdAt: Date.now(),
        };

        if (!requireModularAudio || hasFullModularAudio) {
          storeBridge(key, bridge);
        }
        emitEvent('bridge-ready', bridge);
        return bridge;
      }
      // Fall through to live bridge only if modular liner unexpectedly failed while active
    }

    // Strategy 3: 20% Live Bridge OR Feature Continuation
    // Pick future bridge host without mutating global lastHostId (current on-air host)
    const host = hosts.pickHost({
      djLanguage: s.djLanguage,
      pinnedHost: s.pinnedHost,
      lastHostId: seedHostId || getLastHostId(),
      slot: time.slotId,
    });

    let artistBioSummary = '';
    const lookupArtist = featureContext?.bandName || nextTrack?.artist || prevTrack?.artist || '';
    if (lookupArtist && typeof artistBio.getArtistBio === 'function') {
      try {
        const primaryArtist = String(lookupArtist).split(/[/、,&]/)[0].trim();
        const bioRec = await artistBio.getArtistBio(primaryArtist, { allowNetwork: false });
        if (bioRec?.summary) artistBioSummary = bioRec.summary;
      } catch {
        artistBioSummary = '';
      }
    }

    let activeThemeAnchor = null;
    try {
      const featureSvc = require('./feature-service');
      if (typeof featureSvc.getThemeAnchor === 'function') {
        activeThemeAnchor = featureSvc.getThemeAnchor();
      }
    } catch {
      activeThemeAnchor = null;
    }

    let prevCard = null;
    let nextCard = null;
    let bridgeConnectionHint = '';
    if (typeof musicology.getMusicologyCard === 'function') {
      const allowMusicologyNet = isBackgroundAllowed() && !isPublicModeIdle();
      const cardTimeoutMs = allowMusicologyNet ? 1800 : 1000;
      try {
        [prevCard, nextCard] = await Promise.all([
          prevTrack ? musicology.getMusicologyCard(prevTrack, { allowNetwork: allowMusicologyNet, timeoutMs: cardTimeoutMs }).catch(() => null) : null,
          nextTrack ? musicology.getMusicologyCard(nextTrack, { allowNetwork: allowMusicologyNet, timeoutMs: cardTimeoutMs }).catch(() => null) : null,
        ]);
        if (prevCard && nextCard && typeof musicology.buildBridgeConnectionHint === 'function') {
          bridgeConnectionHint = musicology.buildBridgeConnectionHint(prevCard, nextCard, {
            isEn: host.language === 'en',
          });
        }
      } catch {
        bridgeConnectionHint = '';
      }
    }

    const notebookContext =
      typeof agentMemory.formatNotebookForPrompt === 'function'
        ? agentMemory.formatNotebookForPrompt(null, { isEn: host.language === 'en' })
        : '';

    const ai = await brain.generateBridge({
      prevTrack,
      nextTrack,
      host,
      weather: liveWeather,
      station: resolvedStation,
      taste: state.getTaste(),
      routines: state.getRoutines(),
      moodRules: state.getMoodRules(),
      settings: s,
      recentMessages: state.getMessages(),
      pacing: effectivePacing,
      themeAnchor: activeThemeAnchor,
      featureContext,
      artistBioSummary,
      musicologyCard: nextCard || prevCard,
      bridgeConnectionHint,
      notebookContext,
      forceLore,
      draftContext: mergedDraftContext,
      ...(typeof callModel === 'function' ? { callModel } : {}),
    });

    // Secondary Zero-Idle / quiet guard before paid TTS synthesis
    if (isPublicModeIdle() || isSleepStopped() || isQuietActive(state.getSettings())) {
      return null;
    }

    let parts = [];
    if (ai.segmentType !== 'silence' && ((ai.parts && ai.parts.length) || ai.say)) {
      parts = await tts.synthesizeParts(
        ai.parts && ai.parts.length ? ai.parts : ai.say,
        host.id,
        {
          ttsEnabled: s.ttsEnabled,
          customSpeaker: s.customSpeaker,
          delivery: buildDeliveryMeta({
            track: nextTrack || prevTrack,
            segmentType: ai.segmentType || 'bridge',
            slotId: time.slotId,
          }),
        }
      );
    }

    const requireBridgeAudio = s.ttsEnabled !== false && tts.hasApiKey();
    let hasFullBridgeAudio = true;
    if (requireBridgeAudio && parts.length > 0) {
      hasFullBridgeAudio = parts.every(
        (p) => Boolean(p?.ttsUrl) && Number(p?.bytes) > voiceAssets.MIN_ASSET_AUDIO_BYTES
      );
      if (!hasFullBridgeAudio) {
        parts = parts.map((p) => ({ ...p, ttsUrl: '', file: '', bytes: 0 }));
      }
    }

    const spokenSay = ai.say || '';
    const mentionedWeather = ai.segmentType !== 'silence' && detectWeatherMentionInText(spokenSay);
    if (spokenSay && activeThemeAnchor && Array.isArray(activeThemeAnchor.storyBeats)) {
      activeThemeAnchor.storyBeats.push(spokenSay.slice(0, 140));
      if (activeThemeAnchor.storyBeats.length > 5) activeThemeAnchor.storyBeats.shift();
    }

    if (strategy.mode === 'live_bridge' && ai.segmentType !== 'silence' && spokenSay) {
      modularSinceLiveBridge = 0;
      if (strategy.crossEnergyTrigger && strategy.tuneAt) {
        lastCrossEnergyTuneHandledAt = strategy.tuneAt;
      }
    }

    const bridge = {
      key,
      prevId: prevTrack.id,
      nextId: nextTrack.id,
      hostId: host.id,
      hostName: host.name,
      segmentType: ai.segmentType || 'bridge',
      segmentTitle: ai.segmentTitle || '',
      segueStyle: ai.segueStyle || (nextTrack?.isDiscovery ? 'intro' : 'cross'),
      assetSource: strategy.mode === 'feature' ? 'feature' : 'live_bridge',
      kind: 'bridge',
      parts,
      say: spokenSay,
      ttsUrl: parts[0]?.ttsUrl || '',
      voice: parts[0]?.voice || host.label,
      mentionedWeather,
      createdAt: Date.now(),
    };

    if (!requireBridgeAudio || parts.length === 0 || hasFullBridgeAudio) {
      storeBridge(key, bridge);
    }
    emitEvent('bridge-ready', bridge);
    return bridge;
  })();

  bridgeInFlight.set(key, work);
  try {
    return await work;
  } finally {
    bridgeInFlight.delete(key);
  }
}

async function generateBridgeBatch({
  pairs = [],
  settings = null,
  weather = null,
  station = null,
  seedHostId = '',
  initialPacing = null,
  initialModularStreak = undefined,
  callModel = undefined,
} = {}) {
  const s = settings || state.getSettings();
  if (!Array.isArray(pairs) || !pairs.length) return [];
  if (isQuietActive(s) || isSleepStopped() || isPublicModeIdle()) return [];

  const liveWeather = weather || getCachedWeather(s);
  let chainHostId = seedHostId || getLastHostId();
  let chainPacing = initialPacing ? { ...initialPacing } : getPacingState();
  let batchModularStreak = Number.isFinite(Number(initialModularStreak))
    ? Math.max(0, Math.floor(Number(initialModularStreak)))
    : modularSinceLiveBridge;
  let batchSuppressWeather = shouldSuppressWeather(liveWeather);
  const batchTopics = [...recentTopics];
  const earlierDrafts = [];
  const results = [];

  for (const pair of pairs) {
    if (!pair?.prevTrack?.id || !pair?.nextTrack?.id) continue;
    if (isQuietActive(s) || isSleepStopped() || isPublicModeIdle()) break;
    try {
      const effectivePairPacing = pair.pacing || { ...chainPacing };
      const bridge = await generateAndStoreSingleBridge({
        prevTrack: pair.prevTrack,
        nextTrack: pair.nextTrack,
        settings: s,
        weather: liveWeather,
        station: pair.station || station,
        seedHostId: chainHostId,
        pacing: effectivePairPacing,
        modularStreak: batchModularStreak,
        microSetRole: pair.microSetRole || null,
        draftContext: {
          suppressWeather: batchSuppressWeather,
          recentTopics: batchTopics.slice(-MAX_RECENT_TOPICS),
          earlierDrafts: earlierDrafts.slice(-4),
        },
        callModel,
      });
      if (!bridge) continue;

      results.push(bridge);
      if (bridge?.hostId) chainHostId = bridge.hostId;

      const spoke =
        bridge &&
        bridge.segmentType !== 'silence' &&
        Boolean((bridge.parts && bridge.parts.length) || String(bridge.say || '').trim());

      if (spoke) {
        if (bridge.assetSource === 'live_bridge') {
          batchModularStreak = 0;
        } else if (['cached_track', 'generated_track', 'stitched'].includes(bridge.assetSource)) {
          batchModularStreak += 1;
        }
        if (bridge.mentionedWeather || detectWeatherMentionInText(bridge.say)) {
          batchSuppressWeather = true;
        }
        const topicLabel = String(bridge.segmentTitle || bridge.say || '').trim().slice(0, 60);
        if (topicLabel) {
          batchTopics.push(topicLabel);
        }
        earlierDrafts.push({
          key: bridge.key,
          segmentTitle: bridge.segmentTitle || '',
          snippet: String(bridge.say || '').trim().slice(0, 80),
          mentionedWeather: Boolean(bridge.mentionedWeather),
        });
        chainPacing = {
          ...chainPacing,
          consecutiveSilentTracks: 0,
          consecutiveSpokenTracks: chainPacing.consecutiveSpokenTracks + 1,
          lastSegmentType: bridge.segmentType || 'bridge',
          lastSpokenLen: String(bridge.say || '').length,
        };
      } else {
        chainPacing = {
          ...chainPacing,
          consecutiveSilentTracks: chainPacing.consecutiveSilentTracks + 1,
          consecutiveSpokenTracks: 0,
          lastSegmentType: 'silence',
          lastSpokenLen: 0,
        };
      }
    } catch {
      // Non-fatal background bridge failure
    }
  }

  return results;
}

const DEFAULT_BRIDGE_LOOKAHEAD = 1;
const MAX_BRIDGE_READY_SCAN = 3;

function prepareBridgesForQueue({
  tracks = [],
  startIndex = 0,
  settings = null,
  weather = null,
  station = null,
  lookahead = DEFAULT_BRIDGE_LOOKAHEAD,
} = {}) {
  const s = settings || state.getSettings();
  const ready = {};
  const pendingPairs = [];

  if (!Array.isArray(tracks) || tracks.length < 2) {
    return { ready, pending: [] };
  }

  // Quiet / silent mode or sleep-stopped: skip all background bridge pre-generation
  if (isQuietActive(s) || isSleepStopped() || isPublicModeIdle()) {
    return { ready, pending: [] };
  }

  const start = Math.max(0, Number(startIndex) || 0);
  const parsedLookahead = Number(lookahead);
  const effectiveLookahead = Math.max(
    1,
    Math.min(
      MAX_BRIDGE_READY_SCAN,
      Number.isFinite(parsedLookahead) && parsedLookahead > 0 ? Math.floor(parsedLookahead) : DEFAULT_BRIDGE_LOOKAHEAD
    )
  );
  const synthEnd = Math.min(tracks.length - 2, start + effectiveLookahead - 1); // Active TTS/LLM synthesis: default 1 upcoming seam
  const scanEnd = Math.min(tracks.length - 2, start + MAX_BRIDGE_READY_SCAN - 1); // Memory-only ready lookup
  let simPacing = getPacingState();
  const initialBatchPacing = { ...simPacing };
  const isLess = getEffectiveTalkFrequency(s) === 'less';
  const microSeams = planMicroSetClock(tracks);
  const seamRoleByOffset = new Map(microSeams.map((sm) => [sm.index, sm.role]));

  for (let i = start; i <= scanEnd; i++) {
    const prevTrack = tracks[i];
    const nextTrack = tracks[i + 1];
    if (!prevTrack?.id || !nextTrack?.id) continue;
    // Feature tracks own their own opening, inter-chapter & intra-chapter bridges —
    // never let daily track-liner generator touch feature Track 0 or pollute permanent voice_assets/tracks.
    if (prevTrack.featureId || nextTrack.featureId) {
      const fKey = bridgeKey(prevTrack.id, nextTrack.id);
      if (bridgeCache.has(fKey)) ready[fKey] = bridgeCache.get(fKey);
      continue;
    }
    const microSetRole = seamRoleByOffset.get(i) || null;
    const key = bridgeKey(prevTrack.id, nextTrack.id);
    const withinSynthWindow = i <= synthEnd;
    if (bridgeCache.has(key)) {
      const cached = bridgeCache.get(key);
      const cachedSilent =
        cached.segmentType === 'silence' ||
        (!(cached.parts && cached.parts.length) && !String(cached.say || '').trim());
      const shouldInvalidateCachedSilence =
        cachedSilent &&
        (isLess
          ? simPacing.consecutiveSilentTracks >= 3
          : (microSetRole === 'set_boundary' && simPacing.consecutiveSilentTracks >= 1) ||
            (microSetRole !== 'intra_set' && simPacing.consecutiveSilentTracks >= 1) ||
            (microSetRole === 'intra_set' && simPacing.consecutiveSilentTracks >= 2));
      if (shouldInvalidateCachedSilence) {
        bridgeCache.delete(key);
        if (withinSynthWindow && s.autoDj !== false) {
          pendingPairs.push({
            key,
            prevTrack,
            nextTrack,
            microSetRole: microSetRole || 'set_boundary',
            pacing: { ...simPacing, forceSpeak: true },
          });
          simPacing = {
            ...simPacing,
            consecutiveSilentTracks: 0,
            consecutiveSpokenTracks: simPacing.consecutiveSpokenTracks + 1,
            lastSpokenLen: 0,
          };
        }
      } else {
        ready[key] = cached;
        simPacing = cachedSilent
          ? {
              ...simPacing,
              consecutiveSilentTracks: simPacing.consecutiveSilentTracks + 1,
              consecutiveSpokenTracks: 0,
              lastSpokenLen: 0,
            }
          : {
              ...simPacing,
              consecutiveSilentTracks: 0,
              consecutiveSpokenTracks: simPacing.consecutiveSpokenTracks + 1,
              lastSpokenLen: String(cached.say || '').length,
            };
      }
    } else if (withinSynthWindow && s.autoDj !== false) {
      const elevateSetBoundary =
        !isLess && microSetRole === 'set_boundary' && simPacing.consecutiveSilentTracks >= 1;
      pendingPairs.push({
        key,
        prevTrack,
        nextTrack,
        microSetRole,
        pacing: elevateSetBoundary ? { ...simPacing, forceSpeak: true } : { ...simPacing },
      });
      const predictedSilent = isLess
        ? simPacing.consecutiveSilentTracks < 3 &&
          (simPacing.consecutiveSpokenTracks >= 1 ||
            simPacing.consecutiveSilentTracks < 2 ||
            (microSetRole === 'intra_set' && !nextTrack?.isDiscovery))
        : (microSetRole === 'intra_set' &&
            !nextTrack?.isDiscovery &&
            (simPacing.consecutiveSilentTracks ?? 0) < 2) ||
          (!elevateSetBoundary &&
            simPacing.consecutiveSilentTracks === 0 &&
            (simPacing.consecutiveSpokenTracks >= 3 ||
              (simPacing.consecutiveSpokenTracks >= 2 && (simPacing.lastSpokenLen || 0) >= 90)));
      simPacing = predictedSilent
        ? {
            ...simPacing,
            consecutiveSilentTracks: simPacing.consecutiveSilentTracks + 1,
            consecutiveSpokenTracks: 0,
            lastSpokenLen: 0,
          }
        : {
            ...simPacing,
            consecutiveSilentTracks: 0,
            consecutiveSpokenTracks: simPacing.consecutiveSpokenTracks + 1,
            lastSpokenLen: 0,
          };
    }
  }

  if (pendingPairs.length && isBackgroundAllowed()) {
    // Sequential draft-aware batch generation so queued bridges never repeat weather or topics
    generateBridgeBatch({
      pairs: pendingPairs,
      settings: s,
      weather,
      station,
      seedHostId: getLastHostId(),
      initialPacing: initialBatchPacing,
    }).catch(() => {});
  }

  return {
    ready,
    pending: pendingPairs.map((p) => p.key),
  };
}

// --- Hourly Atmosphere Check (:00) ---
async function runHourlyCheck({ force = false } = {}) {
  if (hourlyInFlight) return null;

  const settings = state.getSettings();
  if (isSleepStopped() || isQuietActive(settings)) return null;
  if (!force && (!getActiveAudienceCount() || isPublicModeIdle() || isPublicPausedAdmin())) return null;

  hourlyInFlight = true;
  try {
    const weather = await fetchWeatherSafe(settings, { forceRefresh: true, timeoutMs: 6000 });
    if (weather) {
      emitEvent('weather-update', weather);
    }

    // Re-check sleep/quiet/idle/admin-pause guards after async weather fetch
    if (isSleepStopped() || isQuietActive(state.getSettings())) {
      return null;
    }
    if (!force && (!getActiveAudienceCount() || isPublicModeIdle() || isPublicPausedAdmin())) {
      return null;
    }

    const time = brain.getTimeContext();
    const host = selectNextHost(settings, time.slotId);

    // Hourly check reuses short-lived hourly stinger pool (TTL 55m, strictly station_id, no song swap)
    const stinger = await getOrCreateStinger({
      contextKind: 'hourly',
      host,
      weather,
      time,
      settings,
      priority: 'background',
    });

    // Secondary Zero-Idle guard after async stinger fetch/synthesis
    if (isSleepStopped() || isQuietActive(state.getSettings())) {
      return null;
    }
    if (!force && (!getActiveAudienceCount() || isPublicModeIdle() || isPublicPausedAdmin())) {
      return null;
    }

    if (!stinger || !String(stinger.text || '').trim()) {
      return null;
    }

    const say = String(stinger.text).trim();
    const segmentType = 'station_id';
    const segmentTitle =
      String(stinger.segmentTitle || '').trim() ||
      brain.defaultSegmentTitle(time, host.language === 'en', 'station_id');
    const parts = [
      {
        text: say,
        ttsUrl: stinger.ttsUrl || '',
        file: stinger.file || '',
        bytes: Number(stinger.bytes) || 0,
        voice: stinger.voice || getVoiceLabelForHost(host, settings),
        hostId: host.id,
        hostName: host.name,
      },
    ];

    const tracks = [];
    const djMsg = {
      role: 'dj',
      kind: 'hourly_check',
      segmentType,
      segmentTitle,
      hostId: host.id,
      hostName: host.name,
      persona: host.id,
      text: say,
      say,
      parts,
      tracks,
      ttsUrl: parts[0]?.ttsUrl || '',
      voice: parts[0]?.voice || host.label,
    };

    if (djMsg.say) {
      state.appendMessage(djMsg);
      recordPacingOutcome({
        spoke: true,
        segmentType,
        textLength: djMsg.say.length,
      });
      if (detectWeatherMentionInText(djMsg.say)) {
        recordWeatherMention(weather || djMsg.say);
      }
      recordTopic(djMsg.segmentTitle || djMsg.say.slice(0, 48));
      recordAiredBroadcast({
        text: djMsg.say,
        segmentTitle: djMsg.segmentTitle,
        segmentType,
      });
    }

    const payload = {
      shouldShift: false,
      segmentType,
      segmentTitle,
      parts,
      say,
      dj: djMsg,
      tracks,
      host: hosts.toPublicHost(host),
      weather,
    };

    emitEvent('hourly-check', payload);
    if (
      access.isPublicModeEnabled() &&
      payload &&
      payload.dj &&
      (payload.say || (Array.isArray(payload.parts) && payload.parts.length > 0))
    ) {
      try {
        if (typeof onHourlyCheckHook === 'function') {
          onHourlyCheckHook(payload);
        } else {
          const broadcastMod = require('./broadcast');
          if (
            broadcastMod?.defaultBroadcast &&
            typeof broadcastMod.defaultBroadcast.airHourlyCheck === 'function'
          ) {
            broadcastMod.defaultBroadcast.airHourlyCheck(payload);
          }
        }
      } catch {
        // non-fatal public hourly broadcast handoff
      }
    }
    return payload;
  } catch {
    return null;
  } finally {
    hourlyInFlight = false;
  }
}

function startBackgroundLoops() {
  if (!isBackgroundAllowed()) return;

  // Cold-start recovery of recent weather mention cooldown from persisted messages.json
  hydrateWeatherMentionFromMessages(state);

  if (!hourlyTimer) {
    let loopTickInFlight = false;
    hourlyTimer = setInterval(() => {
      if (loopTickInFlight) return;
      loopTickInFlight = true;
      (async () => {
        if (isSleepStopped() || isPublicPausedAdmin()) return;

        const now = new Date();
        const hourKey = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}-${now.getHours()}`;
        let handoverAiredThisTick = false;

        // Check 24h daily plan slot handover every 30s (lazy require avoids circular dependency)
        try {
          const planService = require('./plan-service');
          const featureService = require('./feature-service');
          if (sseClients.size && !isSleepStopped(now.getTime()) && !isPublicPausedAdmin()) {
            const ho = await planService
              .handoverTick({
                now: now.getTime(),
                sseClientsCount: sseClients.size,
                featureActive: featureService.isFeatureActive(),
                playlistActive: isPlaylistActive(),
                lastManualTuneAt,
                nowPlaying: currentNowPlaying,
              })
              .catch(() => null);
            if (ho && ho.action === 'handed_over') {
              handoverAiredThisTick = true;
              forwardSlotHandoverToBroadcast(ho);
            }
          }
          const curSettings = state.getSettings();
          if (
            state.getSongs().length > 0 &&
            !isPublicModeIdle() &&
            !planService.isPlanValidForToday(state.getPlan(), undefined, { djLanguage: curSettings.djLanguage })
          ) {
            planService.ensureToday().catch(() => {});
          }
          // Periodic background weather refresh (every 25m while active) so 35m cache never experiences blackouts
          if (
            sseClients.size > 0 &&
            !isPublicModeIdle() &&
            !isSleepStopped(now.getTime()) &&
            curSettings.city &&
            now.getTime() - cachedWeatherTs >= WEATHER_REFRESH_INTERVAL_MS
          ) {
            fetchWeatherSafe(curSettings, { forceRefresh: true, timeoutMs: 5000 })
              .then((w) => {
                if (w) emitEvent('weather-update', w);
              })
              .catch(() => {});
          }
        } catch {
          // non-fatal
        }

        if (now.getMinutes() !== 0) return;
        if (handoverAiredThisTick) {
          // Slot handover already announced the new hour boundary; skip duplicate top-of-hour check
          lastHourlyKey = hourKey;
          return;
        }
        if (lastHourlyKey === hourKey) return;
        if (!sseClients.size || isPublicPausedAdmin()) return;
        if (isSleepStopped(now.getTime()) || isQuietActive(state.getSettings(), now.getTime())) return;
        lastHourlyKey = hourKey;
        runHourlyCheck().catch(() => {});
      })()
        .catch(() => {})
        .finally(() => {
          loopTickInFlight = false;
        });
    }, 30 * 1000);
    if (typeof hourlyTimer.unref === 'function') hourlyTimer.unref();
  }

  // Quietly pre-warm opening set shortly after startup if library is ready
  if (!isSleepStopped()) {
    schedulePrewarm(4500);
  }
}

function stopBackgroundLoops() {
  if (hourlyTimer) {
    clearInterval(hourlyTimer);
    hourlyTimer = null;
  }
  if (prewarmTimer) {
    clearTimeout(prewarmTimer);
    prewarmTimer = null;
  }
  for (const client of Array.from(sseClients)) {
    if (client.heartbeat) clearInterval(client.heartbeat);
    try {
      client.res.end();
    } catch {
      // ignore
    }
    sseClients.delete(client);
  }
}

// Attempt cold-start weather cooldown recovery from messages.json when not in test env
if (process.env.NODE_ENV !== 'test') {
  hydrateWeatherMentionFromMessages(state);
}

module.exports = {
  PREWARM_TTL_MS,
  WEATHER_COOLDOWN_MS,
  MAX_RECENT_TOPICS,
  MAX_RECENT_SKIPS,
  addSseClient,
  emitEvent,
  getClientCount,
  setStreamClientCountProvider,
  getActiveAudienceCount,
  isPublicModeIdle,
  isPublicPausedAdmin,
  getLastHostId,
  setLastHostId,
  getActiveHost,
  selectNextHost,
  setNowPlaying,
  getNowPlaying,
  recordManualTune,
  getLastManualTuneAt,
  getPacingState,
  recordPacingOutcome,
  resetPacingState,
  resetModularPacingForTests,
  getTrackEnergy,
  buildDeliveryMeta,
  planMicroSetClock,
  decideTransitionStrategy,
  getOrCreateStinger,
  getOrCreateTrackLiner,
  composeOpeningBroadcast,
  getActiveBridgeAudioUrls,
  detectWeatherMentionInText,
  recordWeatherMention,
  shouldSuppressWeather,
  hydrateWeatherMentionFromMessages,
  recordTopic,
  recordManualSkip,
  recordAiredBroadcast,
  recordFavoriteSignal,
  handleSkipFeedbackWithRebalance,
  recordUserScene,
  getActiveUserScene,
  clearUserScene,
  setQuietWindow,
  setTimedTalkMode,
  setTimedTalkFrequency: setTimedTalkMode,
  getEffectiveTalkFrequency,
  isQuietActive,
  setSleepTimerState,
  decrementSleepSongs,
  isSleepStopped,
  getShortTermContext,
  resetShortTermState,
  invalidateForBlocklist,
  getWeatherModule,
  getAudioCacheModule,
  getCachedWeather,
  setCachedWeather,
  fetchWeatherSafe,
  resolvePlayableTracksSafe,
  prewarmOpeningSet,
  schedulePrewarm,
  consumePrewarmed,
  getPrewarmStatus,
  invalidatePrewarm,
  DEFAULT_BRIDGE_LOOKAHEAD,
  prepareBridgesForQueue,
  generateBridgeBatch,
  generateAndStoreSingleBridge,
  storeBridge,
  deleteBridge,
  removeBridgesByFeatureId,
  getBridge,
  getBridgesForTracks,
  clearBridges,
  runHourlyCheck,
  setOnHourlyCheckHook,
  setOnFeatureEventHook,
  forwardSlotHandoverToBroadcast,
  startBackgroundLoops,
  stopBackgroundLoops,
  setPlaylistActiveProvider,
  isPlaylistActive,
};
