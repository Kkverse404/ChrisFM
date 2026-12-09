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

const PREWARM_TTL_MS = 25 * 60 * 1000;
const WEATHER_MEM_TTL_MS = 10 * 60 * 1000;
const WEATHER_COOLDOWN_MS = 45 * 60 * 1000;
const MAX_BRIDGE_CACHE = 60;
const MAX_RECENT_TOPICS = 6;
const MAX_RECENT_SKIPS = 10;
const SSE_HEARTBEAT_MS = 25 * 1000;
const SSE_MAX_BUFFER_BYTES = 512 * 1024;
const SSE_MAX_STALLED_WRITES = 3;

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

let hourlyTimer = null;
let prewarmTimer = null;
let lastHourlyKey = '';
let hourlyInFlight = false;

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
    next.deadlineTs =
      patch.deadlineTs === null || patch.deadlineTs === ''
        ? null
        : Number.isFinite(Number(patch.deadlineTs))
          ? Number(patch.deadlineTs)
          : next.deadlineTs;
  }
  if (patch.songsLeft !== undefined) {
    next.songsLeft =
      patch.songsLeft === null || patch.songsLeft === ''
        ? null
        : Number.isFinite(Number(patch.songsLeft))
          ? Math.max(0, Math.floor(Number(patch.songsLeft)))
          : next.songsLeft;
  }
  if (patch.stopped !== undefined) next.stopped = Boolean(patch.stopped);
  sleepTimerState = next;
  return { ...sleepTimerState };
}

function isSleepStopped(now = Date.now()) {
  if (sleepTimerState.stopped) return true;
  const nowTs = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  if (
    sleepTimerState.active &&
    sleepTimerState.deadlineTs !== null &&
    Number.isFinite(Number(sleepTimerState.deadlineTs)) &&
    Number(sleepTimerState.deadlineTs) > 0 &&
    nowTs >= Number(sleepTimerState.deadlineTs)
  ) {
    return true;
  }
  if (
    sleepTimerState.active &&
    sleepTimerState.mode === 'songs' &&
    sleepTimerState.songsLeft !== null &&
    Number.isFinite(Number(sleepTimerState.songsLeft)) &&
    Number(sleepTimerState.songsLeft) <= 0
  ) {
    return true;
  }
  return false;
}

function decrementSleepSongs() {
  if (
    sleepTimerState.active &&
    sleepTimerState.mode === 'songs' &&
    sleepTimerState.songsLeft !== null &&
    Number.isFinite(Number(sleepTimerState.songsLeft))
  ) {
    const nextLeft = Math.max(0, Math.floor(Number(sleepTimerState.songsLeft)) - 1);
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
}

function invalidateForBlocklist() {
  invalidatePrewarm();
  clearBridges();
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

function addSseClient(res, { onClose, req } = {}) {
  const noop = () => {};
  if (!res || res.destroyed || res.writableEnded) {
    return { ok: false, cleanup: noop };
  }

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

function emitEvent(type, payload) {
  if (!sseClients.size) return 0;
  const serialized = `event: ${type}\ndata: ${JSON.stringify(payload ?? {})}\n\n`;
  let delivered = 0;
  for (const client of Array.from(sseClients)) {
    try {
      if (!writeSseChunk(client, serialized)) {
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
    lastHostId = hosts.mapLegacyPersona(s.pinnedHost || s.persona) || 'luyunzhou';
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
  return pool[0] || hosts.HOSTS.luyunzhou;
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

function resetPacingState() {
  pacingState = {
    consecutiveSilentTracks: 0,
    consecutiveSpokenTracks: 0,
    lastSegmentType: '',
    lastSpokenLen: 0,
    updatedAt: Date.now(),
  };
  return getPacingState();
}

// --- Weather & Playable Track Helpers ---
function weatherLocationKey(settings = {}) {
  if (settings.lat !== null && settings.lat !== undefined && settings.lon !== null && settings.lon !== undefined) {
    return `${Number(settings.lat).toFixed(2)},${Number(settings.lon).toFixed(2)}:${settings.city || ''}`;
  }
  return (settings.city || '').trim();
}

function getCachedWeather(settings = null) {
  const s = settings || state.getSettings();
  const key = weatherLocationKey(s);
  if (!key || !cachedWeather) return null;
  if (cachedWeatherKey !== key) return null;
  if (Date.now() - cachedWeatherTs > WEATHER_MEM_TTL_MS) return null;
  return cachedWeather;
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
      if (typeof timer.unref === 'function') timer.unref();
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

function isPublicModeIdle() {
  return access.isPublicModeEnabled() && sseClients.size === 0;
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
  if (!force && (!isBackgroundAllowed() || isSleepStopped() || isPublicModeIdle())) return null;

  const settings = state.getSettings();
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
    const host = hosts.pickHost({
      djLanguage: settings.djLanguage,
      pinnedHost: settings.pinnedHost,
      lastHostId: getLastHostId(),
      slot: time.slotId,
    });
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
      discoveryMode: settings.discoveryMode || 'balanced',
      blocklist,
    });

    if (!force && (isPublicModeIdle() || isSleepStopped())) {
      return null;
    }

    const ai = await brain.openStation({
      host,
      weather,
      station,
      taste,
      routines: state.getRoutines(),
      moodRules: state.getMoodRules(),
      songs,
      settings,
      recentPlays,
      recentMessages: state.getMessages(),
      candidateText: candidateSet.text,
      discoveryPool,
    });

    const sel = await selection.resolveSelection({
      rawTracks: ai.tracks || [],
      candidateSet,
      songs,
      plays: recentPlays,
      activeStationId,
      station,
      rotationCtx,
      discoveryMode: settings.discoveryMode || 'balanced',
      discoveryPool,
      blocklist,
      targetCount: 4,
    });
    const tracks = memory.filterBlockedTracks(sel.tracks || [], blocklist);
    if (!tracks.length) {
      return null;
    }

    // Secondary Zero-Idle guard: abort before paid TTS if all public listeners disconnected during LLM
    if (!force && (isPublicModeIdle() || isSleepStopped())) {
      return null;
    }

    const parts = await tts.synthesizeParts(
      ai.parts && ai.parts.length ? ai.parts : ai.say,
      host.id,
      {
        ttsEnabled: settings.ttsEnabled,
        customSpeaker: settings.customSpeaker,
      }
    );

    const audioCache = getAudioCacheModule();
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
  callModel = undefined,
}) {
  const s = settings || state.getSettings();
  const key = bridgeKey(prevTrack.id, nextTrack.id);

  // Silent / quiet window: never synthesize spoken background bridges
  if (isQuietActive(s)) {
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
  const mustSpeak = Boolean(featureContext)
    ? true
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
    // Pick future bridge host without mutating global lastHostId (current on-air host)
    const host = hosts.pickHost({
      djLanguage: s.djLanguage,
      pinnedHost: s.pinnedHost,
      lastHostId: seedHostId || getLastHostId(),
      slot: time.slotId,
    });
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
        }
      );
    }

    const spokenSay = ai.say || '';
    const mentionedWeather = ai.segmentType !== 'silence' && detectWeatherMentionInText(spokenSay);
    if (spokenSay && activeThemeAnchor && Array.isArray(activeThemeAnchor.storyBeats)) {
      activeThemeAnchor.storyBeats.push(spokenSay.slice(0, 140));
      if (activeThemeAnchor.storyBeats.length > 5) activeThemeAnchor.storyBeats.shift();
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
      kind: 'bridge',
      parts,
      say: spokenSay,
      ttsUrl: parts[0]?.ttsUrl || '',
      voice: parts[0]?.voice || host.label,
      mentionedWeather,
      createdAt: Date.now(),
    };

    storeBridge(key, bridge);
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
  callModel = undefined,
} = {}) {
  const s = settings || state.getSettings();
  if (!Array.isArray(pairs) || !pairs.length) return [];
  if (isQuietActive(s) || isSleepStopped() || isPublicModeIdle()) return [];

  const liveWeather = weather || getCachedWeather(s);
  let chainHostId = seedHostId || getLastHostId();
  let chainPacing = initialPacing ? { ...initialPacing } : getPacingState();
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

function prepareBridgesForQueue({ tracks = [], startIndex = 0, settings = null, weather = null, station = null } = {}) {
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
  const end = Math.min(tracks.length - 2, start + 2); // Prepare up to 3 upcoming seams
  let simPacing = getPacingState();
  const isLess = getEffectiveTalkFrequency(s) === 'less';

  for (let i = start; i <= end; i++) {
    const prevTrack = tracks[i];
    const nextTrack = tracks[i + 1];
    if (!prevTrack?.id || !nextTrack?.id) continue;
    // Feature chapters own their own inter-chapter & intra-chapter bridges
    if (prevTrack.featureId && prevTrack.featureId === nextTrack.featureId) {
      const fKey = bridgeKey(prevTrack.id, nextTrack.id);
      if (bridgeCache.has(fKey)) ready[fKey] = bridgeCache.get(fKey);
      continue;
    }
    const key = bridgeKey(prevTrack.id, nextTrack.id);
    if (bridgeCache.has(key)) {
      const cached = bridgeCache.get(key);
      const cachedSilent =
        cached.segmentType === 'silence' ||
        (!(cached.parts && cached.parts.length) && !String(cached.say || '').trim());
      if (cachedSilent && simPacing.consecutiveSilentTracks >= 1 && !isLess) {
        bridgeCache.delete(key);
        if (s.autoDj !== false) {
          pendingPairs.push({ key, prevTrack, nextTrack, pacing: { ...simPacing, forceSpeak: true } });
          simPacing = {
            ...simPacing,
            consecutiveSilentTracks: 0,
            consecutiveSpokenTracks: simPacing.consecutiveSpokenTracks + 1,
          };
        }
      } else {
        ready[key] = cached;
        simPacing = cachedSilent
          ? { ...simPacing, consecutiveSilentTracks: simPacing.consecutiveSilentTracks + 1, consecutiveSpokenTracks: 0 }
          : { ...simPacing, consecutiveSilentTracks: 0, consecutiveSpokenTracks: simPacing.consecutiveSpokenTracks + 1 };
      }
    } else if (s.autoDj !== false) {
      pendingPairs.push({ key, prevTrack, nextTrack });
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
      initialPacing: simPacing,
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
  if (!force && (!sseClients.size || isPublicModeIdle() || isPublicPausedAdmin())) return null;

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
    if (!force && (!sseClients.size || isPublicModeIdle() || isPublicPausedAdmin())) {
      return null;
    }

    const time = brain.getTimeContext();
    const host = selectNextHost(settings, time.slotId);
    const recentPlays = state.getPlays();

    // Hourly check is strictly station-ID & weather shift (slot music handover is owned by plan-service, I7)
    const ai = await brain.generateHourlyCheck({
      nowPlaying: currentNowPlaying,
      host,
      weather,
      taste: state.getTaste(),
      routines: state.getRoutines(),
      moodRules: state.getMoodRules(),
      settings,
      recentPlays,
    });

    // Secondary Zero-Idle guard before paid TTS synthesis
    if (isSleepStopped() || isQuietActive(state.getSettings())) {
      return null;
    }
    if (!force && (!sseClients.size || isPublicModeIdle() || isPublicPausedAdmin())) {
      return null;
    }

    let parts = [];
    if (ai.segmentType !== 'silence' && ((ai.parts && ai.parts.length) || ai.say)) {
      parts = await tts.synthesizeParts(
        ai.parts && ai.parts.length ? ai.parts : ai.say,
        host.id,
        {
          ttsEnabled: settings.ttsEnabled,
          customSpeaker: settings.customSpeaker,
        }
      );
    }

    const tracks = [];
    const djMsg =
      ai.segmentType === 'silence' && !tracks.length
        ? null
        : {
            role: 'dj',
            kind: 'hourly_check',
            segmentType: ai.segmentType || 'station_id',
            segmentTitle: ai.segmentTitle || '',
            hostId: host.id,
            hostName: host.name,
            persona: host.id,
            text: ai.say || '',
            say: ai.say || '',
            parts,
            tracks,
            ttsUrl: parts[0]?.ttsUrl || '',
            voice: parts[0]?.voice || host.label,
          };

    if (djMsg && djMsg.say) {
      state.appendMessage(djMsg);
      recordPacingOutcome({
        spoke: true,
        segmentType: djMsg.segmentType || 'station_id',
        textLength: djMsg.say.length,
      });
      if (detectWeatherMentionInText(djMsg.say)) {
        recordWeatherMention(weather || djMsg.say);
      }
      recordTopic(djMsg.segmentTitle || djMsg.say.slice(0, 48));
    }

    const payload = {
      shouldShift: Boolean(ai.shouldShift),
      segmentType: ai.segmentType,
      segmentTitle: ai.segmentTitle,
      parts,
      say: ai.say,
      dj: djMsg,
      tracks,
      host: hosts.toPublicHost(host),
      weather,
    };

    emitEvent('hourly-check', payload);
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
                lastManualTuneAt,
                nowPlaying: currentNowPlaying,
              })
              .catch(() => null);
            if (ho && ho.action === 'handed_over') {
              handoverAiredThisTick = true;
            }
          }
          if (state.getSongs().length > 0 && !isPublicModeIdle() && !planService.isPlanValidForToday(state.getPlan())) {
            planService.ensureToday().catch(() => {});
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
  detectWeatherMentionInText,
  recordWeatherMention,
  shouldSuppressWeather,
  hydrateWeatherMentionFromMessages,
  recordTopic,
  recordManualSkip,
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
  startBackgroundLoops,
  stopBackgroundLoops,
};
