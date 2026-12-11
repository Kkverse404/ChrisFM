// =========================================================================
// ChrisFM Frontend Controller
// Full ASCII Emergent Console + 7-Station FM Tuner + 3 Fonts / 3 Signal Accents + Slimbar
// =========================================================================

// Live Broadcast Timing Constants
const BREATHING_GAP_MS = 500;
const REFILL_LOW_WATER_TRACKS = 2;
const REFILL_LEAD_S = 120;

const SPECTRUM_GLYPHS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'];

const VALID_FONT_FAMILIES = new Set(['fusion', 'unifont', 'maple']);
const VALID_ACCENT_COLORS = new Set(['vermilion', 'cobalt', 'titanium']);

// Universal 7-station fallback list (overridden by GET /api/stations & /api/state; zero personal artists)
const DEFAULT_STATIONS = [
  { id: 'now', freq: '88.5', name: '此刻', kind: 'now', strength: 0.94, energy: 0.45, clusterStyle: 'now', topArtists: [], sourceDesc: '全红心智能混合 · 顺应时段与天气' },
  { id: 's1', freq: '91.6', name: '留白', kind: 'personal', strength: 0.82, energy: 0.22, clusterStyle: 'calm', topArtists: [], sourceDesc: '低能静谧聚落' },
  { id: 's2', freq: '94.8', name: '微醺', kind: 'personal', strength: 0.90, energy: 0.40, clusterStyle: 'tipsy', topArtists: [], sourceDesc: '暖调慢拍聚落' },
  { id: 's3', freq: '98.2', name: '律动', kind: 'personal', strength: 0.84, energy: 0.62, clusterStyle: 'groove', topArtists: [], sourceDesc: '节拍推进聚落' },
  { id: 's4', freq: '101.6', name: '现场', kind: 'personal', strength: 0.88, energy: 0.78, clusterStyle: 'live', topArtists: [], sourceDesc: '明快张力聚落' },
  { id: 's5', freq: '105.0', name: '呐喊', kind: 'personal', strength: 0.86, energy: 0.94, clusterStyle: 'catharsis', topArtists: [], sourceDesc: '高能释放聚落' },
  { id: 'fresh', freq: '108.0', name: '新声', kind: 'fresh', strength: 0.80, energy: 0.56, clusterStyle: 'fresh', topArtists: [], sourceDesc: '100% 歌单外全新发现 · 严格排除已收藏与已播' },
];

// Built-in fallback roster mirroring server/hosts.js (overridden by /api/state)
const FALLBACK_HOSTS = [
  { id: 'hean', name: '何安', label: '何安 · 温柔小何', shortLabel: '何安', language: 'zh', desc: '温柔细腻的慢电台主播，擅长把日常细碎情绪和独立民谣轻轻缝在一起' },
  { id: 'tim', name: 'Tim', label: 'Tim · 伦敦深夜', shortLabel: 'Tim', language: 'en', desc: '伦敦深夜独立电台男主播，低沉克制、带一点英伦冷幽默' },
  { id: 'stokie', name: 'Stokie', label: 'Stokie · 纽约唱片店', shortLabel: 'Stokie', language: 'en', desc: '纽约布鲁克林唱片店女声，颗粒感强、松弛洒脱，专攻独立与迷幻放克' },
  { id: 'dacey', name: 'Dacey', label: 'Dacey · 加州午后', shortLabel: 'Dacey', language: 'en', desc: '加州公路午后电台女主播，温暖明朗、自带微风与日落氛围' },
];

const WEATHER_SVG_PATHS = {
  clear_day: '<circle cx="8" cy="8" r="3"/><path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M12.4 3.6l-1.1 1.1M4.7 11.3l-1.1 1.1"/>',
  clear_night: '<path d="M12.6 10.2A4.8 4.8 0 0 1 5.8 3.4a5.2 5.2 0 1 0 6.8 6.8Z"/>',
  cloudy: '<path d="M4.5 12.2h7.3a2.7 2.7 0 0 0 .4-5.36A4 4 0 0 0 4.6 5.9a2.8 2.8 0 0 0-.1 6.3Z"/>',
  rain: '<path d="M4.5 10.2h7.1a2.4 2.4 0 0 0 .4-4.76A3.6 3.6 0 0 0 4.8 4.6a2.5 2.5 0 0 0-.3 5.6Z"/><path d="M5.6 12.2l-.9 2.2M8.6 12.2l-.9 2.2M11.4 12.2l-.9 2.2"/>',
  storm: '<path d="M4.3 9.8h7.3a2.4 2.4 0 0 0 .4-4.76A3.6 3.6 0 0 0 4.8 4.2a2.5 2.5 0 0 0-.5 5.6Z"/><path d="M8.6 9.8 6.8 12.4h2.1L7.5 14.8"/>',
  snow: '<path d="M8 2.2v11.6M2.9 5.1l10.2 5.8M13.1 5.1 2.9 10.9"/>',
  sleet: '<path d="M4.5 9.8h7.1a2.4 2.4 0 0 0 .4-4.76A3.6 3.6 0 0 0 4.8 4.2a2.5 2.5 0 0 0-.3 5.6Z"/><path d="M5.8 11.8l-.8 2.2M10.4 11.8v2.4M9.3 13h2.2"/>',
  fog: '<path d="M2.5 5.2h11M3.8 8.2h9.4M2.5 11.2h8.5"/>',
  wind: '<path d="M2.5 6.4h7.8a1.8 1.8 0 1 0-1.6-2.6M2.5 9.6h9.6a1.8 1.8 0 1 1-1.6 2.6"/>',
};

function renderWeatherIconSvg(kind) {
  const paths = WEATHER_SVG_PATHS[kind] || WEATHER_SVG_PATHS.cloudy;
  return `<svg class="mini-weather-svg" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}

// Warm inline SVG avatar (headphone vinyl DJ icon, zero external dependencies)
const DJ_AVATAR_URI =
  'data:image/svg+xml,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96">
      <defs>
        <radialGradient id="g" cx="35%" cy="30%" r="75%">
          <stop offset="0%" stop-color="#3a332c"/>
          <stop offset="100%" stop-color="#14161b"/>
        </radialGradient>
      </defs>
      <rect width="96" height="96" fill="url(#g)"/>
      <circle cx="48" cy="54" r="22" fill="#e6b88a"/>
      <path d="M30 42 L35 28 L44 37 Z" fill="#e6b88a"/>
      <path d="M66 42 L61 28 L52 37 Z" fill="#e6b88a"/>
      <circle cx="41" cy="53" r="2.4" fill="#17171b"/>
      <circle cx="55" cy="53" r="2.4" fill="#17171b"/>
      <path d="M45 59 Q48 62 51 59" stroke="#17171b" stroke-width="2" fill="none" stroke-linecap="round"/>
      <path d="M23 52 A25 25 0 0 1 73 52" fill="none" stroke="#f3f4f6" stroke-width="4.5" stroke-linecap="round"/>
      <rect x="18" y="45" width="9" height="18" rx="4.5" fill="#3b7cff"/>
      <rect x="69" y="45" width="9" height="18" rx="4.5" fill="#3b7cff"/>
    </svg>`
  );

const FAVS_KEY = 'chrisfm_favs_v1';
const LISTENER_NAME_KEY = 'chrisfm_listener_name_v1';
const LISTENER_CLIENT_ID_KEY = 'chrisfm_client_id_v1';
const LISTENER_PREFS_KEY = 'chrisfm_listener_prefs_v1';
const MAX_QUEUE_BEHIND = 30;
const MAX_BRIDGES_CACHE = 40;
const MAX_TRIGGERED_SEGUES = 80;
const MAX_MESSAGES_WINDOW = 120;

function monoNowMs() {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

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

function loadListenerLocalPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(LISTENER_PREFS_KEY) || '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

function saveListenerLocalPrefs(partial) {
  if (!partial || typeof partial !== 'object') return;
  try {
    const cur = loadListenerLocalPrefs();
    const next = { ...cur };
    if (partial.musicVolume !== undefined) next.musicVolume = clampPct(partial.musicVolume, 80);
    if (partial.djVolume !== undefined) next.djVolume = clampPct(partial.djVolume, 92);
    if (partial.heroLayout !== undefined) next.heroLayout = partial.heroLayout === 'center' ? 'center' : 'split';
    if (partial.fontFamily !== undefined) next.fontFamily = normalizeFontFamilyKey(partial.fontFamily);
    if (partial.accentColor !== undefined) next.accentColor = normalizeAccentColorKey(partial.accentColor);
    localStorage.setItem(LISTENER_PREFS_KEY, JSON.stringify(next));
  } catch {}
}

function loadListenerName() {
  try {
    return String(localStorage.getItem(LISTENER_NAME_KEY) || '').trim().slice(0, 20);
  } catch {
    return '';
  }
}

function saveListenerName(name) {
  try {
    localStorage.setItem(LISTENER_NAME_KEY, String(name || '').trim().slice(0, 20));
  } catch {}
}

function getOrCreateClientId() {
  try {
    let id = sessionStorage.getItem(LISTENER_CLIENT_ID_KEY);
    if (!id) {
      id = `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      sessionStorage.setItem(LISTENER_CLIENT_ID_KEY, id);
    }
    return id;
  } catch {
    return `c_${Date.now().toString(36)}`;
  }
}

function loadFavs() {
  try {
    return JSON.parse(localStorage.getItem(FAVS_KEY) || '[]');
  } catch {
    return [];
  }
}

const FAVS_SYNCED_KEY = 'chris_fm_favs_synced_v1';
let favsInitialSyncDone = false;
let favsDirtyBeforeSync = false;
const favsPendingAdds = new Map();
const favsPendingRemovals = new Set();

function saveFavs(list, { forceSync = false } = {}) {
  const capped = (Array.isArray(list) ? list : []).slice(0, 200);
  try {
    localStorage.setItem(FAVS_KEY, JSON.stringify(capped));
  } catch {}
  if (typeof fetch === 'function' && !isPublicListener()) {
    if (!favsInitialSyncDone && !forceSync) {
      favsDirtyBeforeSync = true;
      return;
    }
    fetch('/api/favorites', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ favorites: capped }),
    }).catch(() => {});
  }
}

async function syncFavsFromServer() {
  if (isPublicListener()) {
    favsInitialSyncDone = true;
    return;
  }
  try {
    const res = await fetch('/api/favorites');
    if (!res.ok) return;
    const data = await res.json().catch(() => null);
    const serverFavs = Array.isArray(data?.favorites) ? data.favorites : [];
    let alreadyMigrated = false;
    try {
      alreadyMigrated = localStorage.getItem(FAVS_SYNCED_KEY) === '1';
    } catch {}

    const baseList = alreadyMigrated
      ? [...favsPendingAdds.values(), ...serverFavs]
      : [...favsPendingAdds.values(), ...loadFavs(), ...serverFavs];
    const merged = [];
    const seen = new Set();
    for (const item of baseList) {
      if (!item || item.id == null) continue;
      const key = String(item.id);
      if (favsPendingRemovals.has(key) || seen.has(key)) continue;
      seen.add(key);
      merged.push(item);
      if (merged.length >= 200) break;
    }

    const serverIds = serverFavs.map((f) => String(f?.id || '')).join(',');
    const mergedIds = merged.map((f) => String(f?.id || '')).join(',');
    const appIds = appState.favs.map((f) => String(f?.id || '')).join(',');
    favsInitialSyncDone = true;
    favsPendingAdds.clear();
    favsPendingRemovals.clear();
    try {
      localStorage.setItem(FAVS_SYNCED_KEY, '1');
    } catch {}
    if (mergedIds !== appIds || mergedIds !== serverIds || favsDirtyBeforeSync) {
      favsDirtyBeforeSync = false;
      appState.favs = merged;
      saveFavs(merged, { forceSync: true });
      renderQueue();
    }
  } catch {
    favsInitialSyncDone = true;
    if (favsDirtyBeforeSync) {
      favsDirtyBeforeSync = false;
      saveFavs(appState.favs, { forceSync: true });
    }
  }
}

const appState = {
  user: null,
  access: {
    role: 'admin',
    canControl: true,
    publicMode: false,
    hotlineCooldownMs: 10000,
    cooldownRemainingMs: 0,
  },
  live: null,
  liveBootId: '',
  liveRevision: -1,
  liveClockOffsetMs: 0,
  lastLiveDriftCheckTs: 0,
  sseConnectedCount: 0,
  listenerClientId: getOrCreateClientId(),
  listenerConnToken: '',
  listenerName: loadListenerName(),
  listenerMuted: false,
  pendingHotlineText: '',
  hotlineCooldownUntil: 0,
  hotlineCooldownTimer: null,
  lastBroadcastId: '',
  liveSyncTrackId: '',
  liveStreamEpoch: 0,
  liveStreamConnected: false,
  mixedStreamFailures: 0,
  mixedStreamFallback: false,
  mixedBroadcastDelayTimer: null,
  mixedBroadcastEndTimer: null,
  mixedStreamSpeakingUntilMs: 0,
  mixedStreamLocalMutedForAux: false,
  settings: {
    radioName: 'ChrisFM',
    djLanguage: 'zh',
    pinnedHost: '',
    persona: 'hean',
    city: '',
    lat: null,
    lon: null,
    userCallName: '',
    onboarded: false,
    autoPlayOnStart: true,
    ttsEnabled: true,
    autoDj: true,
    callerVoiceEnabled: false,
    weatherFxEnabled: true,
    weatherFxOverride: 'auto',
    weatherIntensity: 2,
    heroLayout: 'split',
    showLyricTranslation: false,
    discoveryMode: 'balanced',
    autoDriftEnabled: true,
    musicVolume: 80,
    djVolume: 92,
    customSpeaker: '',
    theme: 'dark',
    activeStationId: 'now',
    fontFamily: 'fusion',
    accentColor: 'cobalt',
    talkFrequency: 'normal',
    exitOnClose: false,
  },
  stations: DEFAULT_STATIONS.map((s) => ({ ...s })),
  stationsMeta: { distilledAt: null, isProvisional: true, likedCount: 0, sourceKind: 'empty' },
  activeStationId: 'now',
  enrichStatus: { status: 'idle', phase: 'idle', running: false, done: 0, total: 0, percent: 0 },
  schedule: null,
  feature: null,
  lyrics: {
    trackId: '',
    loading: false,
    instrumental: false,
    hasTranslation: false,
    lines: [],
    activeIdx: -1,
    visibleCount: 5,
    seq: 0,
    abortCtrl: null,
    cache: new Map(),
    lastSpectrumTs: 0,
  },
  hosts: [...FALLBACK_HOSTS],
  voicePresets: [...FALLBACK_HOSTS],
  activeHost: { id: 'hean', name: '何安', shortLabel: '何安', language: 'zh' },
  weather: null,
  stats: { playlists: 0, songs: 0, hasTaste: false },
  taste: '',
  routines: '',
  moodRules: '',
  activeDnaTab: 'taste',
  dnaDrafts: { taste: '', routines: '', moodRules: '' },
  plan: null,
  messages: [],
  queue: [],
  currentIndex: -1,
  lastTrackId: '',
  favs: loadFavs(),
  drawerMode: 'queue',
  historyOpen: false,
  unreadHistoryCount: 0,
  windowMode: 'normal',
  isMini: false,
  isSlimbar: false,
  slimbarExpanded: false,
  slimbarHovering: false,
  slimbarComposing: false,
  slimbarCollapseTimer: null,
  slimbarRestoreTimer: null,
  slimbarTimedSpeech: null,
  slimbarFlashText: '',
  slimbarFlashTimer: null,
  lastSlimbarText: '',
  lastSlimbarSpeechPart: '',
  started: false,
  startingStation: false,
  transitioning: false,
  hotlinePending: false,
  refilling: false,
  lastRefillFailAt: 0,
  bridges: {},
  triggeredSegues: new Set(),
  seguePlayedForTrackId: null,
  activeSegueStyle: '',
  segueNextStartFade: 1,
  pendingIntroBridge: null,
  pendingManualIntroKey: '',
  pendingManualIntroTrackId: '',
  stationTuneSeq: 0,
  stationTuneAbortCtrl: null,
  qrPollTimer: null,
  energyRaf: null,
  globeRaf: null,
  lastVoiceMeterTs: 0,
  preMuteVolume: 80,
  baseTickerText: '调频待机中 · 点击「↻ 换台」或给当班主播发一条热线',
  stripFlashTimer: null,
  stripUndoFn: null,
  stripActionFn: null,
  activeBroadcast: null, // { parts, text, hostId, hostName, voiceLabel, segmentTitle, segmentType }
  seenBroadcastIds: new Set(),
  lastSpokenBroadcastId: '',
  lastSpokenBroadcastText: '',
  lastSpokenBroadcastAt: 0,
  speechSession: null,
  previewState: { target: null, loading: false, playing: false },
  consoleLang: 'zh',
  consolePinnedHost: '',
  onboarding: {
    step: 1,
    userCallName: '',
    city: '',
    djLanguage: 'zh',
    pinnedHost: '',
    weather: null,
  },
  autoplayUnlockArmed: false,
  pendingAutoplay: { music: false, dj: false },
  eventSource: null,
  sleepTimer: {
    active: false,
    mode: null,
    deadlineTs: null,
    songsLeft: null,
    triggered: false,
  },
  sleepStopped: false,
  sleepIntervalId: null,
  sleepFadeTimerId: null,
  lastLocalSleepStopAt: 0,
  activePlaylistSession: null,
  shortTerm: {
    effectiveTalkFrequency: 'normal',
    quietActive: false,
    quietUntilTs: 0,
    timedTalkFrequency: null,
    timedTalkUntilTs: 0,
  },
  memoryItems: [],
  memoryCount: 0,
  blocklist: { version: 1, trackIds: [], artists: [] },
  voiceAssetsStats: null,
  voiceAssetsBusy: false,
  voiceAssetsArmTimer: null,
};

const $ = (id) => document.getElementById(id);
const musicAudio = $('musicAudio');
const ttsAudio = $('ttsAudio');
const previewAudio = new Audio();
previewAudio.preload = 'auto';
const callerAudio = new Audio();
callerAudio.preload = 'auto';
const nextLivePreloadAudio = new Audio();
nextLivePreloadAudio.preload = 'auto';
nextLivePreloadAudio.muted = true;
nextLivePreloadAudio.crossOrigin = 'anonymous';
let nextLivePreloadedTrackId = '';

function clearNextLivePreload() {
  if (!nextLivePreloadedTrackId && !nextLivePreloadAudio.src) return;
  nextLivePreloadedTrackId = '';
  try {
    nextLivePreloadAudio.removeAttribute('src');
    nextLivePreloadAudio.load();
  } catch {}
}

function maybePrefetchNextLiveTrack() {
  if (
    !isPublicSharedMode() ||
    appState.listenerMuted ||
    appState.sleepStopped ||
    Boolean(audioGraph?.isNativeOnly?.()) ||
    isLiveMixedStreamActive()
  ) {
    clearNextLivePreload();
    return;
  }
  if (appState.live?.status !== 'playing' || musicAudio.paused) return;
  const nextTrack = Array.isArray(appState.live?.queue) ? appState.live.queue[0] : null;
  const nextId = nextTrack && nextTrack.id ? String(nextTrack.id) : '';
  if (!nextId || nextId === String(appState.liveSyncTrackId || '')) {
    clearNextLivePreload();
    return;
  }
  if (nextLivePreloadedTrackId === nextId) return;
  const curTime = Number(musicAudio.currentTime) || 0;
  const dur = Number(musicAudio.duration) || 0;
  const remaining = Number.isFinite(dur) && dur > 0 ? dur - curTime : Infinity;
  // Wait until current track has started smoothly (>=12s) or is within 60s of ending so prefetch never competes with initial buffer
  if (curTime < 12 && remaining > 60) return;
  nextLivePreloadedTrackId = nextId;
  nextLivePreloadAudio.src = `/api/music/stream/${encodeURIComponent(nextId)}`;
}

// --- Web Audio Graph (dual-gain envelope + ducking + real music / voice energy) ---
let audioGraph = null;
try {
  audioGraph =
    typeof window !== 'undefined' && window.ChrisAudioGraph && typeof window.ChrisAudioGraph.init === 'function'
      ? window.ChrisAudioGraph.init(musicAudio, ttsAudio)
      : null;
} catch {
  audioGraph = null;
}

const playbackDirector =
  typeof window !== 'undefined' && window.ChrisPlaybackDirector ? window.ChrisPlaybackDirector : null;
const transitionCtrl =
  playbackDirector && typeof playbackDirector.createTransitionController === 'function'
    ? playbackDirector.createTransitionController({ graphApi: audioGraph })
    : null;
let programClientHooks = null;

function resumeAudioGraph() {
  try {
    audioGraph?.resume?.();
  } catch {}
}

const reducedMotionMQ =
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null;

function prefersReducedMotion() {
  return Boolean(reducedMotionMQ && reducedMotionMQ.matches);
}

// --- Dynamic ASCII Frame Chrome Engine (`window.ChrisAsciiChrome`) ---
const asciiChrome =
  typeof window !== 'undefined' && window.ChrisAsciiChrome ? window.ChrisAsciiChrome : null;

// --- Full-Chassis Pure Monochrome Sculptural ASCII Weather Engine ---
const weatherFx =
  typeof window !== 'undefined' && typeof window.WeatherFxEngine === 'function' && $('fullWeatherCanvas')
    ? new window.WeatherFxEngine($('fullWeatherCanvas'))
    : null;

if (asciiChrome && typeof asciiChrome.init === 'function') {
  asciiChrome.init({
    root: $('chassis'),
    shell: $('asciiShell'),
    font: appState.settings.fontFamily || 'fusion',
    borderMode: 'box',
    onRefresh: (rects) => {
      weatherFx?.setBorderRects?.(rects);
    },
  });
}

if (
  weatherFx &&
  typeof weatherFx.setBorderRectsProvider === 'function' &&
  asciiChrome &&
  typeof asciiChrome.measureBorderRects === 'function'
) {
  weatherFx.setBorderRectsProvider(() => asciiChrome.measureBorderRects());
}

function refreshAsciiChrome() {
  if (!asciiChrome || typeof asciiChrome.refresh !== 'function' || appState.isSlimbar) return;
  const rects = asciiChrome.refresh();
  if (Array.isArray(rects)) {
    weatherFx?.setBorderRects?.(rects);
  }
}

// --- Hardware Visual Modules (100x100 Living Cover, Chalk Scrubber, 7-Station Mechanical FM Tuner) ---
const coverMatrix =
  typeof window !== 'undefined' && window.ChrisHardware?.DotMatrixCoverEngine && $('coverMatrixCanvas')
    ? new window.ChrisHardware.DotMatrixCoverEngine($('coverMatrixCanvas'))
    : null;

// --- Unified ASCII Slow-Typewriter Instances (Live Strip, Broadcast Card, Active Lyric, Slimbar) ---
function createAsciiTyper(containerEl, mode) {
  if (!containerEl) return null;
  if (typeof window !== 'undefined' && typeof window.ChrisAsciiType?.AsciiTypewriter === 'function') {
    const useReduced = mode === 'lyric' ? prefersReducedMotion() : false;
    return new window.ChrisAsciiType.AsciiTypewriter(containerEl, {
      mode,
      glyphs: ['░', '▒'],
      reducedMotion: useReduced,
    });
  }
  return null;
}

function setTyperStatic(typer, containerEl, text) {
  const clean = String(text || '');
  if (typer) {
    typer.setText(clean);
    typer.revealAll();
    typer.setCursorState('idle');
  } else if (containerEl) {
    containerEl.textContent = clean;
  }
}

const stripTyper = createAsciiTyper($('liveStripTicker'), 'strip');
const slimbarTyper = createAsciiTyper($('slimbarTicker'), 'slimbar');
let cardTyper = null;
let lyricTyper = null;
let heroInstrSpectrumEl = null;

setTyperStatic(stripTyper, $('liveStripTicker'), appState.baseTickerText);
setTyperStatic(slimbarTyper, $('slimbarTicker'), '调频待机中 · 双击展开主窗');

const waveformScrubber =
  typeof window !== 'undefined' && window.ChrisHardware?.WaveformScrubber && $('waveformCanvas')
    ? new window.ChrisHardware.WaveformScrubber($('waveformCanvas'), {
        accentColor: appState.settings.accentColor || 'cobalt',
        onScrubPreview: (sec) => {
          if (Number.isFinite(sec) && $('curTime')) $('curTime').textContent = fmtTimePad(sec);
        },
        onSeek: (sec) => {
          if (isPublicListener()) return;
          const effDur = getEffectivePlaybackDurationSec();
          if (!effDur || !Number.isFinite(effDur) || !Number.isFinite(sec)) return;
          const targetSec = Math.max(0, Math.min(effDur, sec));
          if (isPublicSharedMode() && appState.access.canControl) {
            sendAdminLiveControl('seek', { seconds: targetSec });
            if (isLiveMixedStreamActive()) {
              if ($('curTime')) $('curTime').textContent = fmtTimePad(targetSec);
              appState.lyrics.activeIdx = -1;
              syncLyricsUI({ forceRebuild: true });
              syncWaveformUI();
              return;
            }
          }
          musicAudio.currentTime = targetSec;
          if ($('curTime')) $('curTime').textContent = fmtTimePad(musicAudio.currentTime);
          appState.lyrics.activeIdx = -1;
          syncLyricsUI({ forceRebuild: true });
          syncWaveformUI();
          syncPrevBtnState();
        },
      })
    : null;

const fmTuner =
  typeof window !== 'undefined' && window.ChrisHardware?.MechanicalFmTuner && $('tunerAsciiCanvas')
    ? new window.ChrisHardware.MechanicalFmTuner($('tunerAsciiCanvas'), {
        stations: appState.stations,
        activeStationId: appState.activeStationId,
        prevBtn: $('tunerPrevBtn'),
        nextBtn: $('tunerNextBtn'),
        accentColor: appState.settings.accentColor || 'cobalt',
        onPreview: (station, info) => handleStationPreview(station, info),
        onCommit: (station, info) => handleStationCommit(station, info),
        onLockChange: (locked, station) => renderTunerLockPill(locked, station),
      })
    : null;

function redrawCanvasesForFonts() {
  refreshAsciiChrome();
  coverMatrix?.redraw?.();
  waveformScrubber?.redraw?.();
  waveformScrubber?.render?.();
  fmTuner?.redraw?.();
  weatherFx?.redraw?.();
}

if (typeof document !== 'undefined' && document.fonts) {
  if (document.fonts.ready && typeof document.fonts.ready.then === 'function') {
    document.fonts.ready.then(redrawCanvasesForFonts);
  }
  if (typeof document.fonts.addEventListener === 'function') {
    document.fonts.addEventListener('loadingdone', redrawCanvasesForFonts);
  }
}

function syncCanvasSuspension() {
  const suspended = Boolean(document.hidden || appState.isSlimbar);
  coverMatrix?.setSuspended?.(suspended);
  weatherFx?.setSuspended?.(suspended);
  fmTuner?.setSuspended?.(suspended);
}

function normalizeFontFamilyKey(key) {
  const clean = String(key || '').trim().toLowerCase();
  return VALID_FONT_FAMILIES.has(clean) ? clean : 'fusion';
}

function normalizeAccentColorKey(key) {
  const clean = String(key || '').trim().toLowerCase();
  return VALID_ACCENT_COLORS.has(clean) ? clean : 'cobalt';
}

function applyFontFamily(fontKey, { persist = false } = {}) {
  const next = normalizeFontFamilyKey(fontKey);
  appState.settings.fontFamily = next;
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.setAttribute('data-font', next);
  }
  document.querySelectorAll('#fontFamilySelector [data-font-opt]').forEach((btn) => {
    const active = btn.dataset.fontOpt === next;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-checked', String(active));
  });
  asciiChrome?.setFont?.(next);
  weatherFx?.setFont?.(next);
  redrawCanvasesForFonts();
  if (typeof document !== 'undefined' && document.fonts?.ready) {
    document.fonts.ready.then(redrawCanvasesForFonts);
  }
  if (persist) {
    scheduleSettingsPersist({ fontFamily: next });
  }
}

function applyAccentColor(accentKey, { persist = false } = {}) {
  const next = normalizeAccentColorKey(accentKey);
  appState.settings.accentColor = next;
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.setAttribute('data-accent', next);
  }
  document.querySelectorAll('#accentColorSelector [data-accent-opt]').forEach((btn) => {
    const active = btn.dataset.accentOpt === next;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-checked', String(active));
  });
  fmTuner?.setAccentColor?.(next);
  waveformScrubber?.setAccentColor?.(next);
  if (persist) {
    scheduleSettingsPersist({ accentColor: next });
  }
}

document.querySelectorAll('#fontFamilySelector [data-font-opt]').forEach((btn) => {
  btn.addEventListener('click', () => {
    applyFontFamily(btn.dataset.fontOpt, { persist: true });
  });
});

document.querySelectorAll('#accentColorSelector [data-accent-opt]').forEach((btn) => {
  btn.addEventListener('click', () => {
    applyAccentColor(btn.dataset.accentOpt, { persist: true });
  });
});

function syncWaveformUI() {
  if (!waveformScrubber) return;
  const musicPlaying = !musicAudio.paused && !musicAudio.ended && Boolean(musicAudio.src);
  const effCur = getEffectivePlaybackTimeSec();
  const effDur = getEffectivePlaybackDurationSec();
  waveformScrubber.setState({
    currentTime: Number.isFinite(effCur) ? effCur : 0,
    duration: Number.isFinite(effDur) ? effDur : 0,
    playing: musicPlaying,
    speaking: isAnyVoicePlaying() || isMixedStreamSpeaking(),
    accentColor: appState.settings.accentColor || 'cobalt',
  });
}

function isMusicPlaying() {
  return !musicAudio.paused && !musicAudio.ended && Boolean(musicAudio.src);
}

function isMobileNarrow() {
  return (
    typeof window !== 'undefined' &&
    window.innerWidth <= 580 &&
    !document.body.classList.contains('is-desktop')
  );
}

function syncHardwareWidgets() {
  const musicPlaying = isMusicPlaying();
  const speaking = isAnyVoicePlaying();
  coverMatrix?.setState({
    theme: 'dark',
    playing: musicPlaying,
    speaking,
    reducedMotion: prefersReducedMotion(),
  });
  syncWaveformUI();
  ensureEnergyLoop();
}

function isBroadcastCardOpen() {
  const overlay = $('broadcastOverlay');
  return Boolean(overlay && !overlay.classList.contains('hidden'));
}

// --- ASCII Voice Meter (soft breathing wave when speaking, calm [ STANDBY ] at rest) ---
function formatMeterHtml(res, speaking) {
  if (!speaking) {
    return '[<span class="meter-standby"> STANDBY </span>]';
  }
  if (res?.waveText && res.waveText !== '[ STANDBY ]') {
    const inner = res.waveText.slice(1, -1);
    return `[<span class="meter-bar">${escapeHtml(inner)}</span>]`;
  }
  const text = res?.text || '[··········]';
  if (text === '[ VOICE ON ]') {
    return '[<span class="meter-label"> VOICE ON </span>]';
  }
  const activeCount = Math.max(0, Math.min(10, Number(res?.activeCount) || 0));
  if (activeCount <= 0) return escapeHtml(text);
  const inner = text.slice(1, -1);
  const activePart = inner.slice(0, activeCount);
  const idlePart = inner.slice(activeCount);
  return `[<span class="meter-bar">${escapeHtml(activePart)}</span>${escapeHtml(idlePart)}]`;
}

function renderVoiceMeters(energy01, speaking, { force = false } = {}) {
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  if (!force && now - appState.lastVoiceMeterTs < 66) return;
  appState.lastVoiceMeterTs = now;

  const isSpk = Boolean(speaking);
  const rm = prefersReducedMotion();
  const res =
    typeof window !== 'undefined' && typeof window.ChrisAsciiType?.formatAsciiVoiceMeter === 'function'
      ? window.ChrisAsciiType.formatAsciiVoiceMeter(energy01, isSpk, rm)
      : {
          text: isSpk ? (rm ? '[ VOICE ON ]' : '[||||......]') : '[ STANDBY ]',
          waveText: isSpk ? (rm ? '[ VOICE ON ]' : '[ ▁▂▃▄▂▁ ]') : '[ STANDBY ]',
          activeCount: isSpk ? 4 : 0,
        };
  const html = formatMeterHtml(res, isSpk);
  if ($('liveVoiceMeter')) $('liveVoiceMeter').innerHTML = html;
  if ($('bcVoiceMeter')) $('bcVoiceMeter').innerHTML = html;
  const slimWave = $('slimbarVoiceWave');
  if (slimWave) {
    slimWave.classList.toggle('hidden', !isSpk);
    if (isSpk) {
      if (rm) {
        slimWave.textContent = '[AIR]';
      } else {
        const inner = String(res?.waveText || '').replace(/[\[\]\s]/g, '');
        slimWave.textContent = inner ? `[${inner.slice(0, 4)}]` : '[▁▂▃▄]';
      }
    }
  }
}

function estimatePartDurationSec(text) {
  if (typeof window !== 'undefined' && typeof window.ChrisAsciiType?.computeWeightedProgress === 'function') {
    const metrics = window.ChrisAsciiType.computeWeightedProgress(text || '');
    const cps = window.ChrisAsciiType.DEFAULT_TIMED_CPS || 6.45;
    return Math.max(1.2, metrics.totalWeight / cps);
  }
  return Math.max(1.2, Array.from(String(text || '')).length * 0.22);
}

function getSessionTotalDuration(session) {
  if (!session || !Array.isArray(session.partDurations)) return 0;
  const speechSum = session.partDurations.reduce((acc, v) => acc + (Number.isFinite(v) ? v : 0), 0);
  const gaps = Math.max(0, session.partDurations.length - 1) * (BREATHING_GAP_MS / 1000);
  return speechSum + gaps;
}

function isSlimbarTimedSpeechActive() {
  return Boolean(appState.slimbarTimedSpeech && appState.slimbarTimedSpeech.text && Date.now() < appState.slimbarTimedSpeech.until);
}

function clearSlimbarRestoreTimer() {
  if (appState.slimbarRestoreTimer) {
    clearTimeout(appState.slimbarRestoreTimer);
    appState.slimbarRestoreTimer = null;
  }
}

function scheduleSlimbarRestoreToSong(delayMs = 550) {
  clearSlimbarRestoreTimer();
  appState.slimbarRestoreTimer = setTimeout(() => {
    appState.slimbarRestoreTimer = null;
    appState.slimbarTimedSpeech = null;
    appState.lastSlimbarSpeechPart = '';
    renderVoiceMeters(0, false, { force: true });
    renderStation();
    syncSlimbarUI({ force: true });
  }, Math.max(0, Number(delayMs) || 0));
}

function flashSlimbarStatus(text, durationMs = 2400) {
  const clean = String(text || '').trim();
  if (!clean) return;
  if (appState.slimbarFlashTimer) {
    clearTimeout(appState.slimbarFlashTimer);
    appState.slimbarFlashTimer = null;
  }
  appState.slimbarFlashText = clean;
  syncSlimbarUI({ force: true });
  appState.slimbarFlashTimer = setTimeout(() => {
    appState.slimbarFlashTimer = null;
    appState.slimbarFlashText = '';
    syncSlimbarUI({ force: true });
  }, Math.max(600, Number(durationMs) || 2400));
}

function syncSlimbarUI({ force = false } = {}) {
  const curTrack = appState.currentIndex >= 0 ? appState.queue[appState.currentIndex] : null;
  const timedSpeaking = isSlimbarTimedSpeechActive();
  const speaking = isSpeechSessionActive() || isAnyVoicePlaying() || timedSpeaking;
  const hostName = appState.activeHost?.shortLabel || appState.activeHost?.name || '何安';
  const isEnHost = appState.activeHost?.language === 'en';

  const trackEl = $('slimbarTrack');
  if (trackEl) {
    if (speaking) {
      trackEl.textContent = hostName;
      trackEl.title = `${hostName} 正在口播`;
    } else {
      trackEl.textContent = curTrack?.name || appState.settings.radioName || 'CHRIS.FM';
      trackEl.title = curTrack ? `${curTrack.name || ''}${curTrack.artist ? ` — ${curTrack.artist}` : ''}` : 'ChrisFM';
    }
  }
  if ($('slimbarPlayGlyph')) {
    $('slimbarPlayGlyph').textContent = isMusicPlaying() ? '❚❚' : '▶';
  }
  if (!appState.isSlimbar) return;

  // During active DJ speech (TTS audio or timed subtitle), keep speech subtitles locked in slimbar
  if (speaking) {
    if (timedSpeaking && !isSpeechSessionActive()) {
      const timedText = appState.slimbarTimedSpeech.text;
      if (timedText && appState.lastSlimbarSpeechPart !== timedText) {
        appState.lastSlimbarSpeechPart = timedText;
        appState.lastSlimbarText = timedText;
        slimbarTyper?.startTimed(timedText, window.ChrisAsciiType?.DEFAULT_TIMED_CPS || 6.45, { decode: true });
        requestAnimationFrame(() => slimbarTyper?.refreshScroll?.());
      }
      return;
    }
    clearSlimbarRestoreTimer();
    const session = appState.speechSession;
    const activePart = session?.parts?.[session.partIndex];
    const partText = String(activePart?.text || appState.baseTickerText || '').replace(/\s+/g, ' ').trim();
    if (partText && (force || appState.lastSlimbarSpeechPart !== partText)) {
      appState.lastSlimbarSpeechPart = partText;
      appState.lastSlimbarText = partText;
      if (slimbarTyper) {
        slimbarTyper.setText(partText);
        slimbarTyper.setProgress(toFiniteOrNull(session?.maxPartProg) ?? 0);
        requestAnimationFrame(() => slimbarTyper?.refreshScroll?.());
      } else if ($('slimbarTicker')) {
        $('slimbarTicker').textContent = partText;
      }
    }
    return;
  }

  // Brief hold right after a speech completes so the last subtitle words stay readable before returning to song + lyrics
  if (appState.slimbarRestoreTimer && !force) {
    return;
  }

  let nextText = appState.baseTickerText || '调频待机中 · 双击展开主窗';
  if (appState.slimbarFlashText) {
    nextText = appState.slimbarFlashText;
  } else {
    const snap = getActiveLyricSnapshot();
    if (snap && snap.line && snap.line.text) {
      nextText = snap.line.text;
    } else if (curTrack) {
      if (appState.lyrics?.instrumental) {
        nextText = `${curTrack.artist || '纯音乐'} · 器乐伴奏`;
      } else if (curTrack.artist) {
        nextText = curTrack.album ? `${curTrack.artist} · 《${curTrack.album}》` : curTrack.artist;
      } else {
        nextText = curTrack.name || '未知曲目';
      }
    }
  }

  if (force || nextText !== appState.lastSlimbarText) {
    appState.lastSlimbarText = nextText;
    setTyperStatic(slimbarTyper, $('slimbarTicker'), nextText);
  }
}

function syncSpeechTypewritersTick() {
  const session = appState.speechSession;
  if (!session || session.paused || session.gapTimer) return;
  if (appState.listenerMuted) {
    stopDjSpeech({ restoreMusic: false });
    return;
  }
  if (appState.autoplayUnlockArmed && appState.pendingAutoplay?.dj && ttsAudio.paused) {
    if (!session.standbyRevealed) {
      session.standbyRevealed = true;
      if (!appState.stripFlashTimer) {
        stripTyper?.revealAll();
        stripTyper?.setCursorState('idle');
        slimbarTyper?.revealAll();
        slimbarTyper?.setCursorState('idle');
      }
    }
    return;
  }
  session.standbyRevealed = false;

  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const dur = Number(ttsAudio.duration);
  const t = Number(ttsAudio.currentTime) || 0;
  const audioLive = !ttsAudio.paused && Boolean(ttsAudio.src) && Number.isFinite(dur) && dur > 0;

  let calibrated = session.maxPartProg || 0;
  let partElapsed = 0;

  if (audioLive) {
    session.partDurations[session.partIndex] = dur;
    calibrated = clamp01(((t - 0.04) / Math.max(0.25, dur - 0.16)) * 1.03);
    partElapsed = t;
  } else if (session.partStartedAt) {
    const estDur = Math.max(1.2, session.partDurations[session.partIndex] || 3.5);
    const elapsedSec = Math.max(0, (now - session.partStartedAt) / 1000);
    partElapsed = elapsedSec;
    calibrated = clamp01(Math.min(0.88, elapsedSec / estDur));
  }

  if (calibrated > session.maxPartProg) {
    session.maxPartProg = calibrated;
  }
  const p = session.maxPartProg;

  if (!appState.stripFlashTimer) {
    stripTyper?.setProgress(p);
  }
  if (appState.isSlimbar) {
    slimbarTyper?.setProgress(p);
  }
  if (isBroadcastCardOpen() && cardTyper && session.cardPartIndex === session.partIndex) {
    cardTyper.setProgress(p);
  }

  const totalEst = Math.max(0.5, getSessionTotalDuration(session));
  const elapsed = session.elapsedBeforePart + partElapsed;
  if (!session.midpointFired && typeof session.meta?.onMidpoint === 'function') {
    if (elapsed / totalEst >= 0.45) {
      session.midpointFired = true;
      try {
        session.meta.onMidpoint();
      } catch {}
    }
  }

  if ($('bcVoiceTime')) {
    $('bcVoiceTime').textContent = `${fmtTimePad(elapsed)} / ${fmtTimePad(Math.max(elapsed, totalEst))}`;
  }
}

function pruneSessionMemory() {
  if (!isPublicSharedMode() && appState.currentIndex > MAX_QUEUE_BEHIND) {
    const drop = appState.currentIndex - 20;
    if (drop > 0) {
      appState.queue.splice(0, drop);
      appState.currentIndex -= drop;
    }
  }
  const bridgeKeys = Object.keys(appState.bridges || {});
  if (bridgeKeys.length > MAX_BRIDGES_CACHE) {
    const keepKeys = new Set();
    const startIdx = Math.max(0, appState.currentIndex - 1);
    for (let i = startIdx; i < Math.min(appState.queue.length - 1, startIdx + 12); i++) {
      const a = appState.queue[i];
      const b = appState.queue[i + 1];
      if (a?.id && b?.id) keepKeys.add(`${a.id}->${b.id}`);
    }
    if (appState.pendingManualIntroKey) keepKeys.add(appState.pendingManualIntroKey);
    if (appState.pendingIntroBridge?.key) keepKeys.add(appState.pendingIntroBridge.key);
    let excess = bridgeKeys.length - MAX_BRIDGES_CACHE;
    for (const k of bridgeKeys) {
      if (excess <= 0) break;
      if (keepKeys.has(k)) continue;
      delete appState.bridges[k];
      excess -= 1;
    }
  }
  if (appState.triggeredSegues && appState.triggeredSegues.size > MAX_TRIGGERED_SEGUES) {
    let dropCount = appState.triggeredSegues.size - MAX_TRIGGERED_SEGUES;
    for (const k of appState.triggeredSegues) {
      if (dropCount <= 0) break;
      appState.triggeredSegues.delete(k);
      dropCount -= 1;
    }
  }
  if (Array.isArray(appState.messages) && appState.messages.length > MAX_MESSAGES_WINDOW) {
    appState.messages = appState.messages.slice(-MAX_MESSAGES_WINDOW);
  }
}

function isSpeechSessionActive() {
  return Boolean(appState.speechSession && !appState.speechSession.paused);
}

function isHeroVisualHidden() {
  return Boolean(
    appState.isSlimbar ||
      appState.isMini ||
      appState.historyOpen ||
      isQueueDrawerOpen()
  );
}

function ensureEnergyLoop() {
  const wantMusic = isMusicPlaying();
  const wantVoice = isAnyVoicePlaying() || isSpeechSessionActive();
  const heroHidden = isHeroVisualHidden();
  const needMusicLoop = wantMusic && (!heroHidden || appState.isSlimbar);
  const shouldRun = !document.hidden && (needMusicLoop || wantVoice);

  if (!shouldRun) {
    if (appState.energyRaf) {
      cancelAnimationFrame(appState.energyRaf);
      appState.energyRaf = null;
    }
    coverMatrix?.setBeatEnergy?.(0);
    renderVoiceMeters(0, false, { force: true });
    return;
  }

  if (appState.energyRaf) return;

  let lastEnergyTickMs = 0;
  const ENERGY_TICK_INTERVAL_MS = 33; // ~30Hz cap instead of 60Hz to keep audio & main thread smooth

  const tick = (nowTs) => {
    appState.energyRaf = null;
    const liveMusic = isMusicPlaying();
    const liveVoice = isAnyVoicePlaying() || isSpeechSessionActive();
    const hiddenHero = isHeroVisualHidden();
    const keepMusicLoop = liveMusic && (!hiddenHero || appState.isSlimbar);
    if (document.hidden || (!keepMusicLoop && !liveVoice)) {
      coverMatrix?.setBeatEnergy?.(0);
      renderVoiceMeters(0, false, { force: true });
      return;
    }

    const ts = Number.isFinite(nowTs) ? nowTs : performance.now();
    if (ts - lastEnergyTickMs < ENERGY_TICK_INTERVAL_MS) {
      appState.energyRaf = requestAnimationFrame(tick);
      return;
    }
    lastEnergyTickMs = ts;

    if (liveMusic) {
      if (!hiddenHero) {
        const energy = audioGraph ? audioGraph.getMusicEnergy() : 0;
        coverMatrix?.setBeatEnergy?.(energy);
        renderInstrumentalSpectrum(energy, true);
        syncLyricsUI();
      } else {
        coverMatrix?.setBeatEnergy?.(0);
        if (appState.isSlimbar) {
          syncLyricsUI();
          syncSlimbarUI();
        }
      }
    } else {
      coverMatrix?.setBeatEnergy?.(0);
      if (!hiddenHero) renderInstrumentalSpectrum(0, false, { force: true });
    }

    if (liveVoice) {
      const ttsLive = isTtsPlaying();
      const ve = ttsLive && audioGraph ? audioGraph.getVoiceEnergy() : 0;
      renderVoiceMeters(ve, ttsLive || isCallerPlaying() || isPreviewPlaying());
      if (isSpeechSessionActive()) {
        syncSpeechTypewritersTick();
      }
    } else {
      renderVoiceMeters(0, false);
    }

    appState.energyRaf = requestAnimationFrame(tick);
  };

  appState.energyRaf = requestAnimationFrame(tick);
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    syncCanvasSuspension();
    ensureEnergyLoop();
    if (!document.hidden) {
      checkSleepTimerDeadline();
      if (isLiveMixedStreamActive() && appState.live?.status === 'playing' && !appState.listenerMuted && !appState.sleepStopped) {
        const epochAhead = Number(appState.live.streamEpoch || 0) > Number(appState.liveStreamEpoch || 0);
        if (musicAudio.paused || Boolean(musicAudio.error) || !musicAudio.src || epochAhead) {
          connectLiveMixedStream({ forceReconnect: true });
        }
      }
    }
  });
}

// =========================================================================
// 1D 7-Station Mechanical FM Tuner State & API Wiring
// =========================================================================
function normalizeStationsLocal(rawList) {
  if (!Array.isArray(rawList) || !rawList.length) {
    return DEFAULT_STATIONS.map((s) => ({ ...s }));
  }
  return rawList.map((st, idx) => {
    const fb = DEFAULT_STATIONS[idx] || DEFAULT_STATIONS[0];
    const energy = toFiniteOrNull(st?.energy);
    const strength = toFiniteOrNull(st?.strength);
    const trackCount = toFiniteOrNull(st?.trackCount);
    return {
      id: String(st?.id || fb.id),
      freq: String(st?.freq || fb.freq),
      name: String(st?.name || fb.name),
      kind: String(st?.kind || fb.kind),
      energy: energy !== null ? Math.max(0, Math.min(1, energy)) : fb.energy,
      strength: strength !== null ? Math.max(0.5, Math.min(1, strength)) : fb.strength,
      clusterStyle: String(st?.clusterStyle || fb.clusterStyle || st?.id || 'now'),
      topArtists: Array.isArray(st?.topArtists) ? st.topArtists.slice(0, 4) : [],
      genres: Array.isArray(st?.genres) ? st.genres.slice(0, 4) : [],
      sourceDesc: String(st?.sourceDesc || fb.sourceDesc || ''),
      trackCount: trackCount !== null ? Math.max(0, Math.round(trackCount)) : 0,
    };
  });
}

function getActiveStation(stationId = appState.activeStationId) {
  const list = appState.stations && appState.stations.length ? appState.stations : DEFAULT_STATIONS;
  return list.find((s) => s.id === stationId) || list[0] || DEFAULT_STATIONS[0];
}

function formatStationSourceLine(station) {
  if (!station) return '全红心智能混合 · 顺应时段与天气';
  if (station.sourceDesc) return station.sourceDesc;
  if (Array.isArray(station.topArtists) && station.topArtists.length) {
    return `红心蒸馏 · ${station.topArtists.join(' / ')}`;
  }
  return `${station.freq} MHz · ${station.name}`;
}

function renderTunerLockPill(locked, station, explicitState = '') {
  const pill = $('tunerLockPill');
  if (!pill) return;
  if (explicitState === 'TUNING') {
    pill.textContent = '◌ TUNING';
    pill.classList.add('is-tuning');
    return;
  }
  if (locked) {
    pill.textContent = '● LOCKED';
    pill.classList.remove('is-tuning');
  } else {
    pill.textContent = '◌ TUNING';
    pill.classList.add('is-tuning');
  }
}

function renderAutoDriftBtn() {
  const btn = $('autoDriftBtn');
  if (!btn) return;
  const enabled = appState.settings.autoDriftEnabled !== false;
  btn.textContent = enabled ? 'AUTO:ON' : 'AUTO:OFF';
  btn.classList.toggle('is-on', enabled);
  btn.setAttribute('aria-pressed', String(enabled));
}

function handleStationPreview(station, { locked = true, dragging = false } = {}) {
  if (!station) return;
  const ruleTitle = `02 TUNER // ${station.freq} MHz · ${station.name}`;
  if (asciiChrome && typeof asciiChrome.setRuleMeta === 'function') {
    asciiChrome.setRuleMeta('#tunerSectionRule', { title: ruleTitle });
  } else if ($('tunerSectionRule')) {
    $('tunerSectionRule').dataset.title = ruleTitle;
  }
  if ($('tunerSourceText')) {
    $('tunerSourceText').textContent = formatStationSourceLine(station);
  }
  if ($('historyMoodReadout')) {
    $('historyMoodReadout').textContent = `${station.freq} ${station.name}`;
  }
  renderTunerLockPill(!dragging && locked, station);
  weatherFx?.setStationEnergy?.(station.energy, station.clusterStyle || station.id);
}

function applyStationsUI(rawStations, activeId, meta = null) {
  appState.stations = normalizeStationsLocal(rawStations);
  if (meta && typeof meta === 'object') {
    appState.stationsMeta = { ...appState.stationsMeta, ...meta };
  }
  const targetId = activeId || appState.activeStationId || appState.settings.activeStationId || 'now';
  const matched = getActiveStation(targetId);
  appState.activeStationId = matched.id;
  appState.settings.activeStationId = matched.id;
  fmTuner?.setStations?.(appState.stations, matched.id);
  handleStationPreview(matched, { locked: true, dragging: false });
}

async function refreshStationsFromServer() {
  try {
    const res = await fetch('/api/stations');
    if (!res.ok) return;
    const data = await res.json().catch(() => null);
    if (!data) return;
    if (Array.isArray(data.stations) && data.stations.length) {
      applyStationsUI(data.stations, data.activeStationId || appState.activeStationId, {
        distilledAt: data.distilledAt ?? null,
        sourceKind: data.sourceKind || 'empty',
        isProvisional: Boolean(data.isProvisional),
        likedCount: Number(data.likedCount) || 0,
      });
    }
    if (data.enrichStatus) {
      appState.enrichStatus = { ...appState.enrichStatus, ...data.enrichStatus };
      renderEnrichStatusUI();
    }
  } catch {}
}

function renderEnrichStatusUI() {
  const st = appState.enrichStatus || {};
  const total = Math.max(0, toFiniteOrNull(st.total) ?? 0);
  const done = Math.max(0, toFiniteOrNull(st.done) ?? 0);
  const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : Math.max(0, toFiniteOrNull(st.percent) ?? 0);
  const isRunning = Boolean(st.running);
  const isDone = st.status === 'done' && total > 0;

  let text = '';
  if (isRunning && total > 0) {
    text = `后台红心档案补全中 · ${done}/${total} (${pct}%)`;
  } else if (isDone) {
    text = `红心曲库档案已就绪 · ${done} 首已打标`;
  } else if (appState.stationsMeta?.isProvisional && appState.stats.songs > 0) {
    text = '红心频点将在后台打标完成后自动优化';
  }

  for (const id of ['consoleEnrichStatus', 'obEnrichStatus']) {
    const el = $(id);
    if (!el) continue;
    if (text) {
      el.textContent = text;
      el.classList.remove('hidden');
      el.classList.toggle('is-active', isRunning);
    } else {
      el.textContent = '';
      el.classList.add('hidden');
      el.classList.remove('is-active');
    }
  }
}

function applyStationDrift(data) {
  if (!data || !data.stationId) return;
  const targetId = String(data.stationId).trim();
  const matched = getActiveStation(targetId);
  if (!matched) return;
  appState.activeStationId = matched.id;
  appState.settings.activeStationId = matched.id;
  fmTuner?.setActiveStation?.(matched.id, { silent: false });
  handleStationPreview(matched, { locked: true, dragging: false });
  weatherFx?.triggerRipple?.(0, 0, { strength: 0.65, speed: 0.42, local: false });
}

$('autoDriftBtn')?.addEventListener('click', () => {
  const next = appState.settings.autoDriftEnabled === false;
  appState.settings.autoDriftEnabled = next;
  renderAutoDriftBtn();
  scheduleSettingsPersist({ autoDriftEnabled: next });
});

const STATION_TUNE_DEBOUNCE_MS = 400;
let stationTuneDebounceTimer = null;

function cancelPendingStationTune() {
  let cancelled = false;
  if (stationTuneDebounceTimer) {
    clearTimeout(stationTuneDebounceTimer);
    stationTuneDebounceTimer = null;
    cancelled = true;
  }
  if (appState.stationTuneAbortCtrl) {
    try {
      appState.stationTuneAbortCtrl.abort();
    } catch {
      // ignore abort errors
    }
    appState.stationTuneAbortCtrl = null;
    cancelled = true;
  }
  return cancelled;
}

function handleStationCommit(station, info = {}) {
  if (isPublicListener()) {
    setStatus('观众模式仅可收听与发热线，主控可调频');
    return;
  }
  if (!station || !station.id) return;
  const hadPendingTune = cancelPendingStationTune();
  handleStationPreview(station, { locked: true, dragging: false });
  const hasTakeover = Boolean(
    appState.activePlaylistSession?.active || programClientHooks?.getActiveFeature?.()
  );
  if (
    !hasTakeover &&
    (!info.changed || hadPendingTune) &&
    station.id === appState.activeStationId &&
    appState.started
  ) {
    if (hadPendingTune) {
      fmTuner?.setBusy?.(false);
      fmTuner?.setError?.(null);
      renderTunerLockPill(true, getActiveStation());
    }
    return;
  }
  fmTuner?.setBusy?.(true);
  fmTuner?.setError?.(null);
  renderTunerLockPill(false, station, 'TUNING');
  stationTuneDebounceTimer = setTimeout(() => {
    stationTuneDebounceTimer = null;
    runStationTune(station, { mode: 'next' });
  }, STATION_TUNE_DEBOUNCE_MS);
}

function applyServerMessages(messages) {
  if (!Array.isArray(messages)) return;
  const prevLen = appState.messages.length;
  const prevTail = prevLen > 0 ? appState.messages[prevLen - 1] : null;
  const nextMessages =
    messages.length > MAX_MESSAGES_WINDOW ? messages.slice(-MAX_MESSAGES_WINDOW) : [...messages];
  appState.messages = nextMessages;
  if (!appState.historyOpen) {
    if (nextMessages.length > prevLen) {
      appState.unreadHistoryCount += nextMessages.length - prevLen;
    } else if (prevTail && nextMessages.length === MAX_MESSAGES_WINDOW && prevLen === MAX_MESSAGES_WINDOW) {
      const prevTs = Number(prevTail.ts) || 0;
      const prevText = String(prevTail.text || '');
      let delta = 0;
      let matched = false;
      for (let i = nextMessages.length - 1; i >= 0; i -= 1) {
        const m = nextMessages[i];
        if ((Number(m?.ts) || 0) === prevTs && String(m?.text || '') === prevText) {
          matched = true;
          break;
        }
        delta += 1;
      }
      if (matched && delta > 0) {
        appState.unreadHistoryCount += delta;
      }
    }
  }
  renderMessages();
  updateHistoryBadges();
}

// Swap everything after the current track for a fresh batch; the current song keeps playing.
function replaceUpcoming(tracks) {
  bumpTrackActionEpoch();
  const cut = appState.currentIndex >= 0 ? appState.currentIndex + 1 : 0;
  const previous = appState.queue.slice(cut);
  pendingTrackTargetIdx = -1;
  appState.queue.splice(cut, appState.queue.length - cut, ...tracks);
  appState.pendingIntroBridge = null;
  appState.pendingManualIntroKey = '';
  appState.pendingManualIntroTrackId = '';
  renderQueue();
  requestPreload(tracks.slice(0, 3));
  requestBridges(appState.queue, Math.max(0, cut - 1));
  prefetchNextTrackLyrics(cut);
  syncWaveformUI();
  return { cut, previous };
}

function undoStationTune(swap, prevStationId, pendingBridgeKey = '') {
  if (
    appState.currentIndex + 1 !== swap.cut ||
    (swap.curTrackId && String(appState.queue[appState.currentIndex]?.id || '') !== String(swap.curTrackId))
  ) {
    setStatus('已经换到新歌了，这次撤销不了');
    return;
  }
  bumpTrackActionEpoch();
  cancelPendingStationTune();
  fmTuner?.setBusy?.(false);
  appState.stationTuneSeq += 1;
  if (appState.stationTuneAbortCtrl) {
    try {
      appState.stationTuneAbortCtrl.abort();
    } catch {}
    appState.stationTuneAbortCtrl = null;
  }
  fmTuner?.setBusy?.(false);
  if (pendingBridgeKey) {
    delete appState.bridges[pendingBridgeKey];
  }
  const prevSt = getActiveStation(prevStationId);
  appState.activeStationId = prevSt.id;
  appState.settings.activeStationId = prevSt.id;
  fmTuner?.setActiveStation?.(prevSt.id, { silent: true });
  fmTuner?.setError?.(null);
  handleStationPreview(prevSt, { locked: true, dragging: false });
  scheduleSettingsPersist({ activeStationId: prevSt.id });
  if (isAdminPublicShared()) {
    if (Array.isArray(swap.previous) && swap.previous.length) {
      sendAdminLiveControl('sync', {
        tracks: swap.previous,
        replaceCurrent: false,
        preserveHotlines: true,
      });
    } else {
      resyncLiveFromServer({ forceAudioSync: false, silent: true });
    }
    setStatus('已撤销，接着放原来的频点');
    return;
  }
  appState.queue.splice(swap.cut, appState.queue.length - swap.cut, ...swap.previous);
  renderQueue();
  requestBridges(appState.queue, Math.max(0, swap.cut - 1));
  prefetchNextTrackLyrics(swap.cut);
  syncWaveformUI();
  setStatus('已撤销，接着放原来的频点');
}

async function runStationTune(station, { mode = 'next' } = {}) {
  if (isPublicListener()) return;
  const targetStation = station || getActiveStation();
  if (!targetStation) return;

  const myEpoch = bumpTrackActionEpoch();
  clearSleepStop({ syncServer: true });
  if (appState.activePlaylistSession?.active) {
    appState.activePlaylistSession = null;
    renderPlaylistSessionBar();
  }

  if (typeof cancelPendingStationTune === 'function') {
    cancelPendingStationTune();
  }
  const mySeq = ++appState.stationTuneSeq;
  if (appState.stationTuneAbortCtrl) {
    try {
      appState.stationTuneAbortCtrl.abort();
    } catch {}
    appState.stationTuneAbortCtrl = null;
  }
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  appState.stationTuneAbortCtrl = ctrl;
  const prevStationId = appState.activeStationId || 'now';
  const stationLabel = `${targetStation.freq} ${targetStation.name}`;

  fmTuner?.setBusy?.(true);
  fmTuner?.setError?.(null);
  renderTunerLockPill(false, targetStation, 'TUNING');

  try {
    const nowPlaying = appState.currentIndex >= 0 ? appState.queue[appState.currentIndex] : null;
    const res = await fetch('/api/radio/tune-station', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: ctrl?.signal,
      body: JSON.stringify({
        stationId: targetStation.id,
        seq: mySeq,
        mode,
        nowPlaying,
        queueIds: getQueueIds(),
      }),
    });
    if (mySeq !== appState.stationTuneSeq || myEpoch !== trackActionEpoch) return;
    const data = await res.json().catch(() => ({}));
    if (mySeq !== appState.stationTuneSeq || myEpoch !== trackActionEpoch || data.stale || data.ignored) return;
    if (!res.ok) throw new Error(data.error || '调频失败');

    const confirmedId = data.stationId || targetStation.id;
    appState.activeStationId = confirmedId;
    appState.settings.activeStationId = confirmedId;

    if (Array.isArray(data.stations) && data.stations.length) {
      applyStationsUI(data.stations, confirmedId);
    } else {
      const confirmedSt = data.station || getActiveStation(confirmedId);
      handleStationPreview(confirmedSt, { locked: true, dragging: false });
    }

    if (data.featureEnded?.ended) programClientHooks?.setActiveFeature?.(null);
    if (data.host) setActiveHost(data.host);
    if (data.readyBridges) ingestBridgesPayload(data.readyBridges);
    if (data.weather) {
      appState.weather = data.weather;
      renderWeatherStrip();
      syncWeatherFx();
    }
    if (data.messages) applyServerMessages(data.messages);

    weatherFx?.triggerRipple?.(0, 0, { strength: 0.85, speed: 0.55, local: false });

    const tracks = data.tracks?.length ? data.tracks : data.dj?.tracks || [];
    const wasLive = Boolean(musicAudio.src);
    const pendingBridge = data.pendingBridge || null;
    if (pendingBridge && pendingBridge.key) {
      appState.bridges[pendingBridge.key] = pendingBridge;
    }

    if (isAdminPublicShared()) {
      const prevCut = appState.currentIndex >= 0 ? appState.currentIndex + 1 : 0;
      const prevSwap = {
        cut: prevCut,
        previous: appState.queue.slice(prevCut),
        curTrackId: appState.currentIndex >= 0 ? String(appState.queue[appState.currentIndex]?.id || '') : '',
      };
      const isImmediateTune = mode !== 'next' || !wasLive;
      if (tracks.length || data.live) {
        applyAdminLiveOrResync(data, { forceAudioSync: isImmediateTune });
      } else {
        const immediateNarration = data.dj || pendingBridge || null;
        if (immediateNarration) {
          playDjFromObj(immediateNarration, { segmentTitle: stationLabel });
        }
      }
      if (tracks.length && mode === 'next' && wasLive) {
        flashStrip(`已锁定「${stationLabel}」· 下一首生效`, {
          duration: 7000,
          actionLabel: '立即淡出切歌',
          action: () => sendAdminLiveControl('next'),
          undo: () => undoStationTune(prevSwap, prevStationId, pendingBridge?.key || ''),
        });
      } else {
        flashStrip(`已锁定「${stationLabel}」`);
      }
      return;
    }

    let swap = null;
    if (tracks.length) {
      swap = replaceUpcoming(tracks);
      if (pendingBridge && swap.cut > 0) {
        const prevT = appState.queue[swap.cut - 1];
        const nextT = appState.queue[swap.cut];
        if (prevT?.id && nextT?.id) {
          const pairKey = `${prevT.id}->${nextT.id}`;
          if (!appState.bridges[pairKey]) {
            appState.bridges[pairKey] = {
              ...pendingBridge,
              key: pairKey,
              prevId: prevT.id,
              nextId: nextT.id,
            };
          }
        }
      }
    }

    if (swap && mode === 'next' && wasLive) {
      flashStrip(`已锁定「${stationLabel}」· 下一首生效`, {
        duration: 7000,
        actionLabel: '立即淡出切歌',
        action: () => {
          if (pendingBridge?.key) {
            appState.triggeredSegues.add(pendingBridge.key);
            reportBridgeAired(pendingBridge, pendingBridge.key, { silent: false });
          }
          transitionToTrack(swap.cut, {
            narration: pendingBridge || data.dj || null,
            style: 'intro',
          });
        },
        undo: () => undoStationTune(swap, prevStationId, pendingBridge?.key || ''),
      });
    } else {
      const immediateNarration = data.dj || pendingBridge || null;
      if (swap) {
        transitionToTrack(swap.cut, {
          narration: immediateNarration,
          style: 'intro',
        });
      } else if (immediateNarration) {
        playDjFromObj(immediateNarration, { segmentTitle: stationLabel });
      }
      flashStrip(`已锁定「${stationLabel}」`);
    }
  } catch (err) {
    if (err && err.name === 'AbortError') return;
    if (mySeq !== appState.stationTuneSeq || myEpoch !== trackActionEpoch) return;
    fmTuner?.setError?.('没调上 · 点此重试', () => runStationTune(targetStation, { mode }));
    setStatus(`频点没调上：${err.message}`, { error: true });
  } finally {
    if (appState.stationTuneAbortCtrl === ctrl) {
      appState.stationTuneAbortCtrl = null;
    }
    const hasPendingDebounce = typeof stationTuneDebounceTimer !== 'undefined' && Boolean(stationTuneDebounceTimer);
    if (mySeq === appState.stationTuneSeq && !hasPendingDebounce) {
      fmTuner?.setBusy?.(false);
      renderTunerLockPill(true, getActiveStation());
      syncHardwareWidgets();
    }
  }
}

// --- Smooth Audio Mixer, Ducking & Concurrency Guards ---
let pendingSettingsPatch = {};
let settingsSaveTimer = null;
let previewRequestSeq = 0;
let speechSeq = 0;
let playSeq = 0;
let callerSeq = 0;
let trackActionEpoch = 0;
let chatSeq = 0;
let chatPendingCount = 0;
let activeCallerResolve = null;
let callerPlaybackTimer = null;
let consecutiveMusicErrors = 0;

function bumpTrackActionEpoch() {
  trackActionEpoch += 1;
  return trackActionEpoch;
}

function clamp01(val) {
  return Math.max(0, Math.min(1, Number.isFinite(val) ? val : 0));
}

function clampPct(val, fallback = 80) {
  const n = toFiniteOrNull(val);
  if (n === null) return fallback;
  return Math.max(0, Math.min(100, Math.round(n)));
}

// Every music / voice level write goes through the dual-gain audio graph controller
// (musicFadeGain handles fade envelopes; musicGain handles user volume + ducking).
function setMusicLevel(vol) {
  const v = clamp01(vol);
  if (audioGraph) audioGraph.setMusicVolume(v);
  else musicAudio.volume = v;
}

function rampMusicLevel(vol, durationMs) {
  const v = clamp01(vol);
  if (audioGraph) audioGraph.rampMusicVolume(v, Math.max(0, durationMs) / 1000);
  else musicAudio.volume = v;
}

function setMusicFade(fade) {
  const v = clamp01(fade);
  if (audioGraph && typeof audioGraph.setMusicFade === 'function') {
    audioGraph.setMusicFade(v);
  }
}

function rampMusicFade(fade, durationSec) {
  const v = clamp01(fade);
  if (audioGraph && typeof audioGraph.rampMusicFade === 'function') {
    audioGraph.rampMusicFade(v, Math.max(0, Number(durationSec) || 0));
  }
}

function setVoiceLevel(vol) {
  const v = clamp01(vol);
  if (audioGraph) audioGraph.setVoiceVolume(v);
  else ttsAudio.volume = v;
  previewAudio.volume = v;
  callerAudio.volume = v;
}

function getMusicTargetVol() {
  return clamp01(clampPct(appState.settings.musicVolume, 80) / 100);
}

function getMusicDuckedVol() {
  const ratio = playbackDirector?.DUCK_RATIO ?? 0.3;
  return clamp01(getMusicTargetVol() * ratio);
}

function getDjTargetVol() {
  return clamp01(clampPct(appState.settings.djVolume, 92) / 100);
}

function isTtsPlaying() {
  return (
    (!ttsAudio.paused && !ttsAudio.ended && Boolean(ttsAudio.src)) ||
    Boolean(appState.speechSession && !appState.speechSession.paused && appState.speechSession.gapTimer)
  );
}

function isPreviewPlaying() {
  return !previewAudio.paused && !previewAudio.ended && Boolean(previewAudio.src);
}

function isCallerPlaying() {
  return !callerAudio.paused && !callerAudio.ended && Boolean(callerAudio.src);
}

function isLiveMixedStreamActive() {
  return Boolean(
    appState.live &&
      appState.live.streamMode === 'mixed' &&
      appState.live.streamUrl &&
      !appState.mixedStreamFallback
  );
}

function getLiveStreamLatencySec() {
  const raw = Number(appState.live?.streamLatencySec);
  if (Number.isFinite(raw) && raw > 0) return Math.max(0.8, Math.min(4.5, raw));
  return 2.0;
}

function getEffectivePlaybackDurationSec() {
  if (isLiveMixedStreamActive() && appState.live) {
    const dur = Number(appState.live.durationSec || appState.live.currentTrack?.durationSec) || 0;
    if (Number.isFinite(dur) && dur > 0) return dur;
  }
  return Number.isFinite(musicAudio.duration) && musicAudio.duration > 0 ? musicAudio.duration : 0;
}

function getEffectivePlaybackTimeSec() {
  if (isLiveMixedStreamActive() && appState.live) {
    const dur = getEffectivePlaybackDurationSec();
    const raw = computeLiveTargetSec(appState.live) - getLiveStreamLatencySec();
    const clamped = Math.max(0, raw);
    return dur > 0 ? Math.min(dur, clamped) : clamped;
  }
  return Number.isFinite(musicAudio.currentTime) ? musicAudio.currentTime : 0;
}

function isMixedStreamSpeaking() {
  return Boolean(isLiveMixedStreamActive() && Date.now() < (Number(appState.mixedStreamSpeakingUntilMs) || 0));
}

function clearMixedBroadcastTimers() {
  if (appState.mixedBroadcastDelayTimer) {
    clearTimeout(appState.mixedBroadcastDelayTimer);
    appState.mixedBroadcastDelayTimer = null;
  }
  if (appState.mixedBroadcastEndTimer) {
    clearTimeout(appState.mixedBroadcastEndTimer);
    appState.mixedBroadcastEndTimer = null;
  }
  appState.mixedStreamSpeakingUntilMs = 0;
}

function disconnectLiveMixedStream() {
  clearMixedBroadcastTimers();
  muteMixedStreamForLocalAux(false);
  appState.liveStreamConnected = false;
  try {
    if (!musicAudio.paused) musicAudio.pause();
    if (musicAudio.src && musicAudio.src.includes('/api/live/stream')) {
      musicAudio.removeAttribute('src');
      musicAudio.load();
    }
  } catch {}
}

function connectLiveMixedStream({ forceReconnect = false } = {}) {
  if (!isLiveMixedStreamActive() || appState.listenerMuted || appState.sleepStopped) return;
  const streamUrl = String(appState.live?.streamUrl || '/api/live/stream.mp3').trim();
  const epoch = Number(appState.live?.streamEpoch) || 1;
  const alreadyOnMixed = Boolean(musicAudio.src && musicAudio.src.includes('/api/live/stream'));

  // On locked/hidden iOS Safari, NEVER swap musicAudio.src on admin skip or background playback drops
  if (alreadyOnMixed && !musicAudio.paused && !musicAudio.error && !forceReconnect) {
    if (epoch === appState.liveStreamEpoch || (typeof document !== 'undefined' && document.hidden)) {
      return;
    }
  }

  clearMusicStallTimer();
  clearLiveResyncTimer();
  appState.liveStreamEpoch = epoch;
  appState.liveStreamConnected = true;
  musicAudio.playbackRate = 1;
  const sep = streamUrl.includes('?') ? '&' : '?';
  musicAudio.src = `${streamUrl}${sep}ep=${encodeURIComponent(epoch)}&sid=${Date.now()}`;
  setMusicLevel(getMusicTargetVol());
  setMusicFade(1);
  musicAudio
    .play()
    .then(() => {
      appState.mixedStreamFailures = 0;
      renderStation();
    })
    .catch((err) => {
      if (err && err.name === 'NotAllowedError') {
        armAutoplayUnlock({ music: true });
      }
    });
}

function scheduleLiveMixedBroadcastVisuals(bc, parts) {
  clearMixedBroadcastTimers();
  const matchedHost = resolveHostById(bc.host?.id);
  const hostId = bc.host?.id || matchedHost?.id || appState.activeHost?.id || 'hean';
  const hostName = bc.host?.name || matchedHost?.name || appState.activeHost?.name || '何安';
  const fullText = parts.map((p) => p.text).join(' ').trim() || String(bc.text || '').trim();
  const segmentTitle = String(bc.segmentTitle || '').trim();
  const segmentType = bc.isHotline ? 'hotline' : bc.segmentType || 'bridge';
  const estPartsSec =
    parts.reduce((acc, p) => acc + estimatePartDurationSec(p.text), 0) +
    Math.max(0, parts.length - 1) * (BREATHING_GAP_MS / 1000);
  const totalDurSec = Math.max(2.5, Number(bc.durationSec) || estPartsSec || 5);

  appState.lastSpokenBroadcastText = normalizeBroadcastCompareText(fullText);
  appState.lastSpokenBroadcastAt = Date.now();
  if (bc.id) appState.lastSpokenBroadcastId = String(bc.id);

  appState.activeBroadcast = {
    id: bc.id ? String(bc.id) : '',
    parts,
    text: fullText,
    hostId,
    hostName,
    voiceLabel: hostName,
    segmentTitle,
    segmentType,
    isFeatureStart: segmentType === 'feature_start',
    featureId: bc.featureId ? String(bc.featureId) : '',
    totalDurationSec: totalDurSec,
  };
  updateBroadcastMeta();
  $('reopenCardBtn')?.classList.remove('hidden');

  const elapsedSec = Math.max(0, Number(bc.elapsedSec) || 0);
  const delayMs = Math.max(0, Math.round((getLiveStreamLatencySec() - elapsedSec) * 1000));
  const remSpeakMs = Math.max(1800, Math.round((totalDurSec - Math.max(0, elapsedSec - getLiveStreamLatencySec())) * 1000));

  const startVisuals = () => {
    appState.mixedBroadcastDelayTimer = null;
    if (appState.listenerMuted || appState.sleepStopped || !isLiveMixedStreamActive()) return;
    appState.mixedStreamSpeakingUntilMs = Date.now() + remSpeakMs;
    if (appState.stripFlashTimer && !appState.stripUndoFn && !appState.stripActionFn) {
      clearStripFlash({ restore: false });
    }
    updateLiveTicker(fullText, hostName, {
      preserveBase: true,
      timedCps: window.ChrisAsciiType?.DEFAULT_TIMED_CPS || 6.45,
    });
    pulseBroadcastCardPill();
    if (isBroadcastCardOpen()) {
      renderBroadcastTranscript(parts, parts.length, { allComplete: true });
    }
    renderStation();
    if (appState.isSlimbar) syncSlimbarUI();

    appState.mixedBroadcastEndTimer = setTimeout(() => {
      appState.mixedBroadcastEndTimer = null;
      appState.mixedStreamSpeakingUntilMs = 0;
      renderStation();
      if (appState.isSlimbar) syncSlimbarUI({ force: true });
    }, remSpeakMs);
  };

  if (delayMs <= 40) {
    startVisuals();
  } else {
    appState.mixedBroadcastDelayTimer = setTimeout(startVisuals, delayMs);
  }
}

function muteMixedStreamForLocalAux(muted) {
  if (muted) {
    if (!isLiveMixedStreamActive()) return;
    if (!musicAudio.muted) {
      musicAudio.muted = true;
      appState.mixedStreamLocalMutedForAux = true;
    }
  } else if (appState.mixedStreamLocalMutedForAux) {
    musicAudio.muted = false;
    appState.mixedStreamLocalMutedForAux = false;
  }
}

function isVoiceDuckHoldActive() {
  if (isTtsPlaying() || isPreviewPlaying() || isCallerPlaying()) return true;
  const s = appState.speechSession;
  return Boolean(s && !s.paused && (s.loadingPart || s.gapTimer));
}

function isAnyVoicePlaying() {
  return isTtsPlaying() || isPreviewPlaying() || isCallerPlaying();
}

function currentMusicLevel() {
  return isVoiceDuckHoldActive() ? getMusicDuckedVol() : getMusicTargetVol();
}

function duckMusicSmooth() {
  if (isLiveMixedStreamActive() && (isPreviewPlaying() || isTtsPlaying() || isCallerPlaying())) {
    muteMixedStreamForLocalAux(true);
    return;
  }
  const target = getMusicDuckedVol();
  const inMs = (playbackDirector?.DUCK_IN_SEC ?? 0.8) * 1000;
  if (isMusicPlaying()) rampMusicLevel(target, inMs);
  else setMusicLevel(target);
}

function restoreMusicSmooth() {
  if (appState.sleepStopped) return;
  if (isVoiceDuckHoldActive() || appState.previewState.loading) return;
  muteMixedStreamForLocalAux(false);
  const target = getMusicTargetVol();
  const outSec = playbackDirector?.DUCK_OUT_SEC ?? 1.0;
  if (isMusicPlaying()) {
    rampMusicLevel(target, outSec * 1000);
    if (audioGraph && typeof audioGraph.getMusicFade === 'function' && audioGraph.getMusicFade() < 0.99) {
      rampMusicFade(1, outSec);
    }
  } else {
    setMusicLevel(target);
    setMusicFade(1);
  }
}

// =========================================================================
// Phase 3: Sleep Timer (7-Point Anti-Revival Lock), Talk Frequency,
// Long-Term Memory Book, Permanent Blocklist & Playlist Takeover
// =========================================================================
const VALID_TALK_FREQUENCIES = new Set(['normal', 'less', 'silent']);
const MEMORY_CATEGORY_LABELS = {
  habit: '习惯',
  vibe: '偏好',
  host: '主播',
  schedule: '作息',
};

function normalizeTalkFrequency(raw) {
  const clean = String(raw || '').trim().toLowerCase();
  return VALID_TALK_FREQUENCIES.has(clean) ? clean : 'normal';
}

function isFrontendQuietActive() {
  if (appState.settings.autoDj === false) return true;
  const now = Date.now();
  const st = appState.shortTerm || {};
  if (Number(st.quietUntilTs) > now) return true;
  if (Number(st.timedTalkUntilTs) > now && st.timedTalkFrequency) {
    return normalizeTalkFrequency(st.timedTalkFrequency) === 'silent';
  }
  return normalizeTalkFrequency(appState.settings.talkFrequency) === 'silent';
}

function isHostMatchingCurrentSettings(hostId) {
  if (!hostId) return true;
  const pinned = String(appState.settings.pinnedHost || '').trim();
  if (pinned && String(hostId) !== pinned) return false;
  const wantLang = normalizeHostLang(appState.settings.djLanguage || 'zh');
  const h = resolveHostById(hostId);
  if (h && normalizeHostLang(h.language) !== wantLang) return false;
  return true;
}

function clearClientBridges({ stopSpeaking = false } = {}) {
  appState.bridges = {};
  appState.pendingIntroBridge = null;
  appState.pendingManualIntroKey = '';
  appState.pendingManualIntroTrackId = '';
  if (stopSpeaking) {
    stopDjSpeech({ restoreMusic: true });
  }
  syncWaveformUI();
}

function refreshBridgesForCurrentQueue() {
  if (isFrontendQuietActive() || !appState.queue.length) return;
  const start = Math.max(0, appState.currentIndex);
  if (appState.queue.length - start >= 2) requestBridges(appState.queue, start);
}

function applyTalkFrequencyUI(freq, { persist = false } = {}) {
  const next = normalizeTalkFrequency(freq);
  appState.settings.talkFrequency = next;
  document.querySelectorAll('#talkFrequencySelector [data-talk-freq]').forEach((btn) => {
    const active = btn.dataset.talkFreq === next;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-checked', String(active));
  });
  if (persist) {
    appState.shortTerm = {
      ...appState.shortTerm,
      effectiveTalkFrequency: next,
      quietActive: next === 'silent',
      quietUntilTs: 0,
      timedTalkFrequency: null,
      timedTalkUntilTs: 0,
    };
    clearClientBridges({ stopSpeaking: next === 'silent' });
    scheduleSettingsPersist(
      { talkFrequency: next },
      {
        onSaved: () => {
          if (next !== 'silent') refreshBridgesForCurrentQueue();
        },
      }
    );
    const labels = { normal: '正常串场', less: '少说点', silent: '安静陪伴' };
    setStatus(`开口频率已切换 · ${labels[next] || next}`);
  }
}

document.querySelectorAll('#talkFrequencySelector [data-talk-freq]').forEach((btn) => {
  btn.addEventListener('click', () => {
    applyTalkFrequencyUI(btn.dataset.talkFreq, { persist: true });
  });
});

function formatSleepCountdown(remSec) {
  const total = Math.max(0, Math.ceil(Number(remSec) || 0));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function syncSleepTimerToServer(patch) {
  fetch('/api/radio/sleep-timer', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch || {}),
  }).catch(() => {});
}

function stopSleepTimerInterval() {
  if (appState.sleepIntervalId) {
    clearInterval(appState.sleepIntervalId);
    appState.sleepIntervalId = null;
  }
}

function renderSleepTimerChip() {
  const chip = $('sleepTimerChip');
  const chipText = $('sleepTimerChipText');
  const slimChip = $('slimbarSleepChip');
  const st = appState.sleepTimer;

  if (!st || !st.active || st.triggered) {
    chip?.classList.add('hidden');
    slimChip?.classList.add('hidden');
    return;
  }

  let label = '';
  let slimLabel = '';
  const songsLeftVal = toFiniteOrNull(st.songsLeft);
  const deadlineVal = toFiniteOrNull(st.deadlineTs);
  if (st.mode === 'songs' && songsLeftVal !== null) {
    const n = Math.max(0, Math.round(songsLeftVal));
    label = `☾ 余${n}首`;
    slimLabel = `☾${n}首`;
  } else if (deadlineVal !== null && deadlineVal > 0) {
    const remSec = Math.max(0, (deadlineVal - Date.now()) / 1000);
    const fmt = formatSleepCountdown(remSec);
    label = `☾ ${fmt}`;
    slimLabel = `☾${fmt}`;
  } else {
    chip?.classList.add('hidden');
    slimChip?.classList.add('hidden');
    return;
  }

  if (chipText) chipText.textContent = label;
  chip?.classList.remove('hidden');
  if (slimChip) {
    slimChip.textContent = slimLabel;
    slimChip.classList.remove('hidden');
  }
}

function triggerSleepStop({ immediate = false, syncServer = true } = {}) {
  // Lock 1: engage sleepStopped immediately & invalidate all in-flight async loads/speeches
  appState.sleepStopped = true;
  appState.lastLocalSleepStopAt = syncServer ? Date.now() : 0;
  appState.sleepTimer = {
    active: false,
    mode: null,
    deadlineTs: null,
    songsLeft: null,
    triggered: true,
  };
  playSeq += 1;
  speechSeq += 1;
  bumpTrackActionEpoch();
  stopSleepTimerInterval();
  transitionCtrl?.cancel?.();
  activeIntroPostCleanup?.();
  appState.pendingIntroBridge = null;
  appState.pendingManualIntroKey = '';
  appState.pendingManualIntroTrackId = '';
  disarmAutoplayUnlock();
  if (appState.sleepFadeTimerId) {
    clearTimeout(appState.sleepFadeTimerId);
    appState.sleepFadeTimerId = null;
  }

  renderSleepTimerChip();

  const finalizeSleepPause = () => {
    appState.sleepFadeTimerId = null;
    if (!appState.sleepStopped) return;
    if (
      typeof disconnectLiveMixedStream === 'function' &&
      ((typeof isLiveMixedStreamActive === 'function' && isLiveMixedStreamActive()) ||
        (musicAudio.src && musicAudio.src.includes('/api/live/stream')))
    ) {
      disconnectLiveMixedStream();
    } else if (!musicAudio.paused) {
      musicAudio.pause();
    }
    if (!ttsAudio.paused) ttsAudio.pause();
    stopDjSpeech({ restoreMusic: false });
    stopCallerAudio();
    stopVoicePreview({ restoreMusic: false });
    setMusicFade(0);
    if (syncServer) {
      syncSleepTimerToServer({ active: false, stopped: true });
    }
    updateLiveTicker('晚安 · 睡眠定时已温柔暂停，点击播放即可恢复电台', undefined, { preserveBase: false });
    setStatus('晚安 · 睡眠定时已暂停');
    renderStation();
    syncSlimbarUI({ force: true });
  };

  // Lock 2: smooth 4.5s fade via audioGraph.rampMusicFade(0, 4.5) (or immediate on late wake)
  if (immediate || musicAudio.paused) {
    finalizeSleepPause();
    return;
  }

  if (audioGraph && typeof audioGraph.rampMusicFade === 'function') {
    audioGraph.rampMusicFade(0, 4.5);
  } else {
    rampMusicFade(0, 4.5);
  }
  setStatus('睡眠定时到达 · 正在 4.5 秒温柔淡出…');
  appState.sleepFadeTimerId = setTimeout(finalizeSleepPause, 4500);
}

function clearSleepStop({ syncServer = true } = {}) {
  if (appState.sleepFadeTimerId) {
    clearTimeout(appState.sleepFadeTimerId);
    appState.sleepFadeTimerId = null;
  }
  appState.lastLocalSleepStopAt = 0;
  if (!appState.sleepStopped && !appState.sleepTimer.triggered) return;
  appState.sleepStopped = false;
  appState.sleepTimer.triggered = false;
  rampMusicFade(1, 0.2);
  setMusicLevel(currentMusicLevel());
  if (syncServer) {
    syncSleepTimerToServer({ stopped: false });
  }
}

function checkSleepTimerDeadline() {
  const st = appState.sleepTimer;
  if (!st || !st.active || st.triggered || appState.sleepStopped) return false;
  if (st.mode === 'songs') {
    renderSleepTimerChip();
    return false;
  }
  const deadlineVal = toFiniteOrNull(st.deadlineTs);
  if (deadlineVal !== null && deadlineVal > 0) {
    const now = Date.now();
    if (now >= Number(st.deadlineTs)) {
      const overdueMs = now - Number(st.deadlineTs);
      triggerSleepStop({ immediate: overdueMs > 15000 });
      return true;
    }
    renderSleepTimerChip();
  }
  return false;
}

function ensureSleepTimerInterval() {
  stopSleepTimerInterval();
  if (!appState.sleepTimer.active || appState.sleepTimer.triggered) return;
  if (appState.sleepTimer.mode !== 'songs') {
    appState.sleepIntervalId = setInterval(() => {
      checkSleepTimerDeadline();
    }, 1000);
  }
}

function applySleepTimerState(raw, { fromServer = false } = {}) {
  if (!raw || typeof raw !== 'object') return;

  if (raw.stopped === true && !raw.active) {
    appState.sleepTimer = {
      active: false,
      mode: null,
      deadlineTs: null,
      songsLeft: null,
      triggered: true,
    };
    if (!appState.sleepStopped) {
      triggerSleepStop({ immediate: true, syncServer: !fromServer });
    } else {
      stopSleepTimerInterval();
      renderSleepTimerChip();
    }
    return;
  }

  if (raw.mode === 'cancel' || raw.active === false) {
    stopSleepTimerInterval();
    appState.sleepTimer = {
      active: false,
      mode: null,
      deadlineTs: null,
      songsLeft: null,
      triggered: false,
    };
    if (raw.stopped === false && appState.sleepStopped) {
      clearSleepStop({ syncServer: false });
    }
    renderSleepTimerChip();
    return;
  }

  let mode = raw.mode === 'songs' ? 'songs' : 'deadline';
  const rawDeadline = toFiniteOrNull(raw.deadlineTs);
  let deadlineTs = rawDeadline !== null && rawDeadline > 0 ? rawDeadline : null;
  const rawSongsLeft = toFiniteOrNull(raw.songsLeft);
  const rawSongs = toFiniteOrNull(raw.songs);
  let songsLeft = rawSongsLeft !== null
    ? Math.max(0, Math.round(rawSongsLeft))
    : rawSongs !== null
      ? Math.max(0, Math.round(rawSongs))
      : null;

  const rawMinutes = toFiniteOrNull(raw.minutes);
  if (mode === 'deadline' && !deadlineTs && rawMinutes !== null && rawMinutes > 0) {
    deadlineTs = Date.now() + Math.max(1, Math.min(480, Math.round(rawMinutes))) * 60 * 1000;
  }

  const isActive = mode === 'songs' ? songsLeft !== null && songsLeft > 0 : Boolean(deadlineTs);
  if (!isActive) {
    stopSleepTimerInterval();
    appState.sleepTimer = { active: false, mode: null, deadlineTs: null, songsLeft: null, triggered: false };
    if (raw.stopped === false && appState.sleepStopped) {
      clearSleepStop({ syncServer: false });
    }
    renderSleepTimerChip();
    return;
  }

  if (appState.sleepStopped) {
    clearSleepStop({ syncServer: false });
  }

  appState.sleepTimer = {
    active: true,
    mode,
    deadlineTs: mode === 'deadline' ? deadlineTs : null,
    songsLeft: mode === 'songs' ? songsLeft : null,
    triggered: false,
  };

  if (!fromServer) {
    syncSleepTimerToServer({
      active: true,
      mode: appState.sleepTimer.mode,
      deadlineTs: appState.sleepTimer.deadlineTs,
      songsLeft: appState.sleepTimer.songsLeft,
      stopped: false,
    });
  }

  renderSleepTimerChip();
  if (!checkSleepTimerDeadline()) {
    ensureSleepTimerInterval();
  }
}

function cancelSleepTimer() {
  stopSleepTimerInterval();
  appState.sleepTimer = {
    active: false,
    mode: null,
    deadlineTs: null,
    songsLeft: null,
    triggered: false,
  };
  renderSleepTimerChip();
  syncSleepTimerToServer({ mode: 'cancel', active: false, stopped: false });
  setStatus('已取消睡眠定时器');
}

$('sleepTimerCancelBtn')?.addEventListener('click', (e) => {
  e.stopPropagation();
  cancelSleepTimer();
});

// --- Phase 3: Permanent Blocklist & Queue Pruning ---
function normalizeBlocklistLocal(raw) {
  const src = raw && typeof raw === 'object' ? raw.blocklist || raw : {};
  const trackIds = Array.isArray(src.trackIds)
    ? [...new Set(src.trackIds.map((id) => String(id || '').trim()).filter(Boolean))]
    : [];
  const artists = Array.isArray(src.artists)
    ? [...new Set(src.artists.map((a) => String(a || '').trim()).filter(Boolean))]
    : [];
  return { version: 1, trackIds, artists };
}

function splitTrackArtistsLocal(artistStr) {
  return String(artistStr || '')
    .split(/\s*(?:\/|、|,|，|&|;|\bfeat\.?\b|\bft\.?\b)\s*/i)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function isTrackBlockedLocal(track, bl = appState.blocklist) {
  if (!track || !bl) return false;
  const tid = String(track.id ?? track.trackId ?? '').trim();
  if (tid && Array.isArray(bl.trackIds) && bl.trackIds.includes(tid)) return true;
  if (Array.isArray(bl.artists) && bl.artists.length) {
    const blockedSet = new Set(bl.artists.map((a) => String(a || '').trim().toLowerCase()).filter(Boolean));
    const trackArtists = splitTrackArtistsLocal(track.artist);
    for (const a of trackArtists) {
      if (blockedSet.has(a)) return true;
    }
    const whole = String(track.artist || '').trim().toLowerCase();
    if (whole && blockedSet.has(whole)) return true;
  }
  return false;
}

function pruneBlockedFromQueue(bl = appState.blocklist, { skipCurrentIfBlocked = false } = {}) {
  const normalized = normalizeBlocklistLocal(bl);
  appState.blocklist = normalized;
  if (!appState.queue.length) return false;

  const curIdx = appState.currentIndex;
  const curTrack = curIdx >= 0 ? appState.queue[curIdx] : null;
  const currentBlocked = Boolean(curTrack && isTrackBlockedLocal(curTrack, normalized));

  const nextQueue = [];
  let newCurIdx = -1;
  let nextAfterCurIdx = -1;
  for (let i = 0; i < appState.queue.length; i += 1) {
    const item = appState.queue[i];
    const blocked = isTrackBlockedLocal(item, normalized);
    if (blocked && (i !== curIdx || skipCurrentIfBlocked)) {
      continue;
    }
    if (i === curIdx && !blocked) {
      newCurIdx = nextQueue.length;
    }
    if (i > curIdx && nextAfterCurIdx < 0) {
      nextAfterCurIdx = nextQueue.length;
    }
    nextQueue.push(item);
  }

  pendingTrackTargetIdx = -1;
  appState.queue = nextQueue;
  if (currentBlocked && skipCurrentIfBlocked) {
    if (isAdminPublicShared()) {
      appState.currentIndex = -1;
      renderQueue();
      resyncLiveFromServer({ forceAudioSync: true, silent: true });
      return true;
    }
    const targetIdx = nextAfterCurIdx >= 0 ? nextAfterCurIdx : 0;
    appState.currentIndex = -1;
    renderQueue();
    if (nextQueue.length > 0 && !appState.sleepStopped) {
      transitionToTrack(targetIdx, { immediate: true });
    } else {
      if (!musicAudio.paused) musicAudio.pause();
      if (!appState.sleepStopped) {
        maybeRefillQueue({ force: true }).then((ok) => {
          if (ok && appState.queue.length > 0 && !appState.sleepStopped) {
            transitionToTrack(0, { immediate: true });
          }
        });
      }
    }
    return true;
  }

  appState.currentIndex = newCurIdx >= 0 ? newCurIdx : curIdx >= 0 && nextQueue.length ? Math.min(curIdx, nextQueue.length - 1) : -1;
  renderQueue();
  return false;
}

// --- Phase 3: Long-Term Memory Book & Permanent Blocklist Settings UI ---
function renderMemoryList() {
  const listEl = $('memoryList');
  const emptyEl = $('memoryEmptyNote');
  const countEl = $('memoryCountBadge');
  const clearBtn = $('clearMemoryBtn');
  const items = Array.isArray(appState.memoryItems) ? appState.memoryItems : [];
  appState.memoryCount = items.length;

  if (countEl) countEl.textContent = String(items.length);
  if (clearBtn) clearBtn.disabled = items.length === 0;
  emptyEl?.classList.toggle('hidden', items.length > 0);
  if (!listEl) return;

  listEl.innerHTML = items
    .map((item) => {
      const cat = MEMORY_CATEGORY_LABELS[item.category] || item.category || '记忆';
      return `<li class="p3-item-row">
        <span class="p3-item-body">
          <span class="p3-item-tag">[${escapeHtml(cat)}]</span>
          <span class="p3-item-text">${escapeHtml(item.text || '')}</span>
        </span>
        <button type="button" class="p3-item-del" data-del-mem="${escapeHtml(item.id || '')}" title="删除这条记忆" aria-label="删除记忆">×</button>
      </li>`;
    })
    .join('');

  listEl.querySelectorAll('[data-del-mem]').forEach((btn) => {
    btn.addEventListener('click', () => deleteMemoryItem(btn.dataset.delMem));
  });
}

async function loadMemoryList() {
  try {
    const res = await fetch('/api/memory');
    if (!res.ok) return;
    const data = await res.json();
    appState.memoryItems = Array.isArray(data?.items) ? data.items : [];
    appState.memoryCount = Number(data?.count ?? appState.memoryItems.length) || 0;
    renderMemoryList();
  } catch {}
}

async function deleteMemoryItem(id) {
  if (!id) return;
  try {
    const res = await fetch(`/api/memory/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!res.ok) return;
    const data = await res.json();
    appState.memoryItems = Array.isArray(data?.items) ? data.items : [];
    renderMemoryList();
    setStatus('已删除该条记忆');
  } catch {}
}

$('clearMemoryBtn')?.addEventListener('click', async () => {
  try {
    const res = await fetch('/api/memory', { method: 'DELETE' });
    if (!res.ok) return;
    appState.memoryItems = [];
    renderMemoryList();
    setStatus('已清空长期记忆本');
  } catch {}
});

function renderBlocklist() {
  const listEl = $('blocklistList');
  const emptyEl = $('blocklistEmptyNote');
  const countEl = $('blocklistCountBadge');
  const bl = normalizeBlocklistLocal(appState.blocklist);
  const total = bl.artists.length + bl.trackIds.length;

  if (countEl) countEl.textContent = String(total);
  emptyEl?.classList.toggle('hidden', total > 0);
  if (!listEl) return;

  const rows = [];
  for (const artist of bl.artists) {
    rows.push(`<li class="p3-item-row">
      <span class="p3-item-body">
        <span class="p3-item-tag">[艺人]</span>
        <span class="p3-item-text">${escapeHtml(artist)}</span>
      </span>
      <button type="button" class="p3-item-del" data-unban-artist="${escapeHtml(artist)}" title="移出永久避雷名单" aria-label="解封艺人">解封</button>
    </li>`);
  }
  for (const trackId of bl.trackIds) {
    rows.push(`<li class="p3-item-row">
      <span class="p3-item-body">
        <span class="p3-item-tag">[曲目]</span>
        <span class="p3-item-text">#${escapeHtml(trackId)}</span>
      </span>
      <button type="button" class="p3-item-del" data-unban-track="${escapeHtml(trackId)}" title="移出永久避雷名单" aria-label="解封曲目">解封</button>
    </li>`);
  }

  listEl.innerHTML = rows.join('');

  listEl.querySelectorAll('[data-unban-artist]').forEach((btn) => {
    btn.addEventListener('click', () => unbanArtist(btn.dataset.unbanArtist));
  });
  listEl.querySelectorAll('[data-unban-track]').forEach((btn) => {
    btn.addEventListener('click', () => unbanTrack(btn.dataset.unbanTrack));
  });
}

async function loadBlocklist() {
  try {
    const res = await fetch('/api/blocklist');
    if (!res.ok) return;
    const data = await res.json();
    appState.blocklist = normalizeBlocklistLocal(data);
    renderBlocklist();
  } catch {}
}

async function unbanTrack(trackId) {
  if (!trackId) return;
  try {
    const res = await fetch(`/api/blocklist/track/${encodeURIComponent(trackId)}`, { method: 'DELETE' });
    if (!res.ok) return;
    const data = await res.json();
    appState.blocklist = normalizeBlocklistLocal(data);
    renderBlocklist();
    setStatus(`已移出避雷曲目 #${trackId}`);
  } catch {}
}

async function unbanArtist(artist) {
  if (!artist) return;
  try {
    const res = await fetch(`/api/blocklist/artist/${encodeURIComponent(artist)}`, { method: 'DELETE' });
    if (!res.ok) return;
    const data = await res.json();
    appState.blocklist = normalizeBlocklistLocal(data);
    renderBlocklist();
    setStatus(`已移出避雷艺人 · ${artist}`);
  } catch {}
}

// --- Voice Assets Cache Management Settings UI ---
const VOICE_ASSETS_CONFIRM_MS = 4000;
const DEFAULT_VOICE_ASSETS_MAX_BYTES = 500 * 1024 * 1024;
const VALID_VOICE_ASSET_SCOPES = new Set(['all', 'tracks', 'features', 'stingers']);
let voiceAssetsReqSeq = 0;

function setVoiceAssetsNote(text = '', { signal = false } = {}) {
  const noteEl = $('voiceAssetsNote');
  if (!noteEl) return;
  const clean = String(text || '').trim();
  noteEl.textContent = clean;
  noteEl.classList.toggle('hidden', !clean);
  noteEl.classList.toggle('is-signal', Boolean(clean && signal));
}

function resetClearVoiceAssetsArm({ clearNote = false } = {}) {
  if (appState.voiceAssetsArmTimer) {
    clearTimeout(appState.voiceAssetsArmTimer);
    appState.voiceAssetsArmTimer = null;
  }
  const btn = $('clearVoiceAssetsBtn');
  if (btn) {
    delete btn.dataset.armed;
    btn.textContent = '清空语音库';
    btn.setAttribute('aria-pressed', 'false');
  }
  if (clearNote) setVoiceAssetsNote('');
}

function armClearVoiceAssetsBtn() {
  const btn = $('clearVoiceAssetsBtn');
  if (!btn) return;
  if (appState.voiceAssetsArmTimer) {
    clearTimeout(appState.voiceAssetsArmTimer);
    appState.voiceAssetsArmTimer = null;
  }
  btn.dataset.armed = '1';
  btn.textContent = '再次点击确认清空';
  btn.setAttribute('aria-pressed', 'true');
  setVoiceAssetsNote('4 秒内再次点击确认清空', { signal: true });
  appState.voiceAssetsArmTimer = setTimeout(() => {
    appState.voiceAssetsArmTimer = null;
    resetClearVoiceAssetsArm({ clearNote: true });
  }, VOICE_ASSETS_CONFIRM_MS);
}

function renderVoiceAssetsStats(stats) {
  const data = stats && typeof stats === 'object' ? stats : appState.voiceAssetsStats;
  const trackCount = Math.max(0, Number(data?.trackCount) || 0);
  const trackVersionCount = Math.max(0, Number(data?.trackVersionCount) || 0);
  const featureCount = Math.max(0, Number(data?.featureCount) || 0);
  const stingerCount = Math.max(0, Number(data?.stingerCount) || 0);
  const totalBytes = Math.max(0, Number(data?.totalBytes) || 0);
  const rawMax = toFiniteOrNull(data?.maxBytes);
  const maxBytes = rawMax !== null && rawMax > 0 ? rawMax : DEFAULT_VOICE_ASSETS_MAX_BYTES;

  const usedMb = (totalBytes / (1024 * 1024)).toFixed(1);
  const maxMbNum = maxBytes / (1024 * 1024);
  const maxMb = Number.isInteger(maxMbNum) ? String(maxMbNum) : maxMbNum.toFixed(1);

  const badgeEl = $('voiceAssetsSizeBadge');
  const summaryEl = $('voiceAssetsSummary');
  const syncBtn = $('syncVoiceAssetsBtn');
  const clearStingersBtn = $('clearStingersBtn');
  const clearAllBtn = $('clearVoiceAssetsBtn');

  if (badgeEl) badgeEl.textContent = `${usedMb} MB / ${maxMb} MB`;
  if (summaryEl) {
    summaryEl.textContent = `单曲 ${trackCount} 首 (${trackVersionCount} 版) · 特辑 ${featureCount} 场 · 引子 ${stingerCount} 条`;
  }

  const knownStats = Boolean(data && typeof data === 'object');
  const hasAny = trackCount > 0 || trackVersionCount > 0 || featureCount > 0 || stingerCount > 0 || totalBytes > 0;
  if (syncBtn) {
    const syncReady = Boolean(data?.syncConfigured) && !isPublicListener();
    syncBtn.classList.toggle('hidden', !syncReady);
    syncBtn.disabled = appState.voiceAssetsBusy || !syncReady;
  }
  if (clearStingersBtn) clearStingersBtn.disabled = appState.voiceAssetsBusy || (knownStats && stingerCount === 0);
  if (clearAllBtn) {
    clearAllBtn.disabled = appState.voiceAssetsBusy || (knownStats && !hasAny);
    if (knownStats && !hasAny && clearAllBtn.dataset.armed === '1') {
      resetClearVoiceAssetsArm();
    }
  }
}

async function loadVoiceAssetsStats() {
  if (isPublicListener()) return null;
  const seq = ++voiceAssetsReqSeq;
  try {
    const res = await fetch('/api/voice-assets/stats');
    if (!res.ok) return null;
    const data = await res.json();
    if (seq !== voiceAssetsReqSeq || !data || data.ok === false) return null;
    appState.voiceAssetsStats = data;
    renderVoiceAssetsStats(data);
    return data;
  } catch {
    return null;
  }
}

async function clearVoiceAssets(scope = 'all') {
  if (isPublicListener() || appState.voiceAssetsBusy) return false;
  const normalizedScope = VALID_VOICE_ASSET_SCOPES.has(scope) ? scope : 'all';
  const seq = ++voiceAssetsReqSeq;
  appState.voiceAssetsBusy = true;
  renderVoiceAssetsStats(appState.voiceAssetsStats);
  setVoiceAssetsNote(normalizedScope === 'stingers' ? '正在清理短效引子…' : '正在清空语音库…');
  try {
    const res = await fetch(`/api/voice-assets?scope=${encodeURIComponent(normalizedScope)}`, {
      method: 'DELETE',
    });
    if (!res.ok) {
      setVoiceAssetsNote('清理失败，请稍后重试', { signal: true });
      return false;
    }
    const data = await res.json();
    if (data && data.ok === false) {
      setVoiceAssetsNote('清理失败，请稍后重试', { signal: true });
      return false;
    }
    if (
      seq === voiceAssetsReqSeq &&
      data &&
      typeof data === 'object' &&
      typeof data.totalBytes === 'number'
    ) {
      appState.voiceAssetsStats = data;
      renderVoiceAssetsStats(data);
    } else {
      await loadVoiceAssetsStats();
    }
    const msg = normalizedScope === 'stingers' ? '已清理短效引子' : '已清空语音库';
    setVoiceAssetsNote(msg);
    setStatus(msg);
    return true;
  } catch {
    setVoiceAssetsNote('网络异常，清理未完成', { signal: true });
    return false;
  } finally {
    appState.voiceAssetsBusy = false;
    renderVoiceAssetsStats(appState.voiceAssetsStats);
  }
}

async function syncVoiceAssetsWithCloud() {
  if (isPublicListener() || appState.voiceAssetsBusy) return false;
  const seq = ++voiceAssetsReqSeq;
  appState.voiceAssetsBusy = true;
  renderVoiceAssetsStats(appState.voiceAssetsStats);
  setVoiceAssetsNote('正在与云端无损双向合并…');
  try {
    const res = await fetch('/api/voice-assets/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ direction: 'both' }),
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!res.ok || !data || data.ok === false) {
      const errText = data?.error ? `同步未完成：${data.error}` : '云端暂不可达，请稍后重试';
      setVoiceAssetsNote(errText, { signal: true });
      return false;
    }
    if (seq === voiceAssetsReqSeq && data.stats && typeof data.stats === 'object') {
      appState.voiceAssetsStats = {
        ...data.stats,
        syncConfigured: data.syncConfigured !== false,
        lastSync: data.lastSync || null,
      };
      renderVoiceAssetsStats(appState.voiceAssetsStats);
    } else {
      await loadVoiceAssetsStats();
    }
    const pulled = (Number(data.pulledTracks) || 0) + (Number(data.pulledVersions) || 0) + (Number(data.pulledFeatures) || 0);
    const pushed = (Number(data.pushedTracks) || 0) + (Number(data.pushedVersions) || 0) + (Number(data.pushedFeatures) || 0);
    const msg =
      pulled === 0 && pushed === 0
        ? '本机与云端永久语音库已完全一致'
        : `同步完成 · 拉回 ${Number(data.pulledVersions) || 0} 版/${Number(data.pulledFeatures) || 0} 场，推送 ${Number(data.pushedVersions) || 0} 版/${Number(data.pushedFeatures) || 0} 场`;
    setVoiceAssetsNote(msg);
    setStatus(msg);
    return true;
  } catch {
    setVoiceAssetsNote('网络异常，云端同步未完成', { signal: true });
    return false;
  } finally {
    appState.voiceAssetsBusy = false;
    renderVoiceAssetsStats(appState.voiceAssetsStats);
  }
}

$('syncVoiceAssetsBtn')?.addEventListener('click', () => {
  if (isPublicListener() || appState.voiceAssetsBusy) return;
  resetClearVoiceAssetsArm();
  syncVoiceAssetsWithCloud();
});

$('clearStingersBtn')?.addEventListener('click', () => {
  if (isPublicListener() || appState.voiceAssetsBusy) return;
  resetClearVoiceAssetsArm();
  clearVoiceAssets('stingers');
});

$('clearVoiceAssetsBtn')?.addEventListener('click', () => {
  if (isPublicListener() || appState.voiceAssetsBusy) return;
  const btn = $('clearVoiceAssetsBtn');
  if (!btn) return;
  if (btn.dataset.armed !== '1') {
    armClearVoiceAssetsBtn();
    return;
  }
  resetClearVoiceAssetsArm();
  clearVoiceAssets('all');
});

// --- Phase 3: Active Playlist Takeover Badge & Exit ---
function renderPlaylistSessionBar() {
  const bar = $('playlistSessionBar');
  const label = $('playlistSessionLabel');
  const sess = appState.activePlaylistSession;
  const active = Boolean(sess && sess.active && sess.playlistName);
  bar?.classList.toggle('hidden', !active);
  if (active && label) {
    const total = Number(sess.totalTracks) || appState.queue.length;
    label.textContent = total ? `歌单接管 · ${sess.playlistName} (${total}首)` : `歌单接管 · ${sess.playlistName}`;
  }
  asciiChrome?.setRuleMeta?.('#queueSectionRule', { right: active ? 'PLAYLIST' : 'UP NEXT' });
  requestAnimationFrame(() => refreshAsciiChrome());
}

function applyPlaylistTakeover(session, tracks, { narration = null, live = null } = {}) {
  bumpTrackActionEpoch();
  clearSleepStop({ syncServer: true });
  programClientHooks?.setActiveFeature?.(null);
  appState.activePlaylistSession = session && session.active !== false ? { ...session, active: true } : null;
  renderPlaylistSessionBar();
  const list = Array.isArray(tracks) ? tracks.filter((t) => t && t.id) : [];
  if (isAdminPublicShared()) {
    if (list.length || live) {
      applyAdminLiveOrResync({ live }, { forceAudioSync: true });
    }
    return;
  }
  if (!list.length) return;
  appState.queue = [...list];
  appState.currentIndex = -1;
  renderQueue();
  requestPreload(list.slice(0, 3));
  requestBridges(appState.queue, 0);
  prefetchNextTrackLyrics(0);
  transitionToTrack(0, { narration, immediate: !isMusicPlaying() });
}

$('playlistExitBtn')?.addEventListener('click', async () => {
  bumpTrackActionEpoch();
  let exitData = null;
  try {
    const curTrack = appState.currentIndex >= 0 ? appState.queue[appState.currentIndex] : null;
    const res = await fetch('/api/playlist/exit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        queueIds: getQueueIds(),
        nowPlaying: curTrack,
      }),
    });
    if (res.ok) exitData = await res.json().catch(() => null);
  } catch {}
  bumpTrackActionEpoch();
  appState.activePlaylistSession = null;
  renderPlaylistSessionBar();
  const nextTracks = Array.isArray(exitData?.tracks) ? exitData.tracks.filter((t) => t && t.id) : [];
  if (exitData?.readyBridges) ingestBridgesPayload(exitData.readyBridges);
  if (isAdminPublicShared()) {
    const needStart = !isMusicPlaying() || appState.currentIndex < 0;
    if (exitData?.live) {
      applyLiveSnapshot(exitData.live, { forceAudioSync: needStart });
    } else if (nextTracks.length) {
      await sendAdminLiveControl('sync', {
        tracks: nextTracks,
        replaceCurrent: needStart,
        preserveHotlines: true,
      });
    } else {
      resyncLiveFromServer({ forceAudioSync: needStart, silent: true });
    }
    setStatus('已退出歌单接管，恢复日常电台');
    return;
  }
  if (nextTracks.length) {
    pendingTrackTargetIdx = -1;
    if (!isMusicPlaying() || appState.currentIndex < 0) {
      appState.queue = [...nextTracks];
      appState.currentIndex = -1;
      renderQueue();
      requestPreload(nextTracks.slice(0, 3));
      requestBridges(appState.queue, 0);
      prefetchNextTrackLyrics(0);
      transitionToTrack(0, { immediate: true });
    } else {
      const curId = String(appState.queue[appState.currentIndex]?.id || '');
      const fresh = nextTracks.filter((t) => String(t.id) !== curId);
      if (fresh.length) {
        appState.queue.splice(appState.currentIndex + 1, appState.queue.length - appState.currentIndex - 1, ...fresh);
        appState.pendingIntroBridge = null;
        renderQueue();
        requestPreload(fresh.slice(0, 3));
        requestBridges(appState.queue, Math.max(0, appState.currentIndex));
        prefetchNextTrackLyrics(appState.currentIndex + 1);
      }
    }
  }
  setStatus('已退出歌单接管，恢复日常电台');
});

// --- Phase 3: Manual Early-Skip Feedback (< 25s) + Silent Reactive Rebalance ---
function reportEarlySkipFeedback(track, elapsedSec) {
  if (!track || !track.id) return;
  const sec = toFiniteOrNull(elapsedSec);
  if (sec === null || sec <= 0 || sec >= 25) return;
  const baseIdx = pendingTrackTargetIdx >= 0 ? pendingTrackTargetIdx : appState.currentIndex;
  const upcomingStart = Math.max(0, baseIdx + 2);
  const upcomingQueue = Array.isArray(appState.queue)
    ? appState.queue.slice(upcomingStart, upcomingStart + 8).map((t) => ({
        id: String(t.id),
        name: t.name || '',
        artist: t.artist || '',
        album: t.album || '',
      }))
    : [];
  fetch('/api/radio/skip-feedback', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      trackId: String(track.id),
      name: track.name || '',
      artist: track.artist || '',
      elapsedSec: Math.min(24, Math.floor(sec)),
      currentQueue: upcomingQueue,
    }),
  })
    .then((res) => (res && res.ok ? res.json() : null))
    .then((data) => {
      if (
        !data ||
        !data.rebalance ||
        !data.rebalance.shouldRebalance ||
        !Array.isArray(data.rebalancedTracks) ||
        data.rebalancedTracks.length < 2 ||
        isPublicListener() ||
        appState.activePlaylistSession?.active ||
        programClientHooks?.getActiveFeature?.()
      ) {
        return;
      }
      const safeStart =
        Math.max(appState.currentIndex, pendingTrackTargetIdx >= 0 ? pendingTrackTargetIdx : appState.currentIndex) + 1;
      if (!Array.isArray(appState.queue) || safeStart >= appState.queue.length - 1) return;
      const tail = appState.queue.slice(safeStart);
      const tailById = new Map();
      for (const item of tail) {
        if (item && item.id !== undefined) tailById.set(String(item.id), item);
      }
      const reorderedWindow = [];
      const usedIds = new Set();
      for (const t of data.rebalancedTracks) {
        const idStr = String(t?.id ?? '');
        if (!idStr || usedIds.has(idStr)) continue;
        const existing = tailById.get(idStr);
        if (existing) {
          reorderedWindow.push(existing);
          usedIds.add(idStr);
        }
      }
      if (reorderedWindow.length < 2) return;
      const untouchedRest = tail.filter((item) => !usedIds.has(String(item?.id ?? '')));
      const nextTail = [...reorderedWindow, ...untouchedRest];
      const changed = nextTail.some((item, idx) => String(item?.id) !== String(tail[idx]?.id));
      if (!changed) return;
      appState.queue.splice(safeStart, tail.length, ...nextTail);
      renderQueue();
      requestPreload(appState.queue.slice(safeStart, safeStart + 3));
      requestBridges(appState.queue, Math.max(0, safeStart - 1));
      prefetchNextTrackLyrics(safeStart);
    })
    .catch(() => {});
}

// --- Phase 3: Composite /api/chat Client Actions Handler ---
function applyChatClientActions(data) {
  const result = { playlistTakeover: null, skipCurrentBlocked: false };
  if (!data || typeof data !== 'object') return result;

  if (data.shortTerm && typeof data.shortTerm === 'object') {
    appState.shortTerm = { ...appState.shortTerm, ...data.shortTerm };
  }

  if (data.settings && typeof data.settings === 'object') {
    appState.settings = { ...appState.settings, ...data.settings };
    if (data.settings.talkFrequency) {
      applyTalkFrequencyUI(data.settings.talkFrequency, { persist: false });
    }
    if (data.settings.djLanguage) {
      appState.consoleLang = normalizeHostLang(data.settings.djLanguage);
      renderConsoleLanguageAndHosts();
    }
  }

  if (data.blocklist && typeof data.blocklist === 'object') {
    appState.blocklist = normalizeBlocklistLocal(data.blocklist);
    renderBlocklist();
  }

  if (data.sleepTimer && typeof data.sleepTimer === 'object') {
    applySleepTimerState(data.sleepTimer, { fromServer: true });
  }

  const memCount = toFiniteOrNull(data.memoryCount);
  if (memCount !== null && memCount >= 0) {
    appState.memoryCount = memCount;
    if ($('memoryCountBadge')) $('memoryCountBadge').textContent = String(appState.memoryCount);
  }

  if (data.playlistSession && Array.isArray(data.playlistTracks) && data.playlistTracks.length) {
    result.playlistTakeover = { session: data.playlistSession, tracks: data.playlistTracks };
  }

  const acts = Array.isArray(data.clientActions) ? data.clientActions : [];
  for (const act of acts) {
    if (!act || !act.type) continue;
    if (act.type === 'play_playlist' || act.type === 'replace_queue_playlist') {
      const tracks = Array.isArray(act.tracks) && act.tracks.length ? act.tracks : data.playlistTracks;
      const session = act.playlistSession || data.playlistSession || {
        active: true,
        playlistId: act.playlistId,
        playlistName: act.playlistName || '自选歌单',
        totalTracks: Array.isArray(tracks) ? tracks.length : 0,
      };
      if (Array.isArray(tracks) && tracks.length) {
        result.playlistTakeover = { session, tracks };
      }
    } else if (act.type === 'set_sleep_timer') {
      applySleepTimerState(act.sleepTimer || act, { fromServer: true });
    } else if (act.type === 'ban_track' || act.type === 'ban_artist' || act.type === 'skip_current_if_blocked') {
      if (act.type === 'ban_track' && act.trackId) {
        appState.blocklist = normalizeBlocklistLocal({
          ...appState.blocklist,
          trackIds: [...appState.blocklist.trackIds, String(act.trackId)],
        });
      }
      if (act.type === 'ban_artist' && act.artist) {
        appState.blocklist = normalizeBlocklistLocal({
          ...appState.blocklist,
          artists: [...appState.blocklist.artists, String(act.artist)],
        });
      }
      if (act.skipCurrent || act.type === 'skip_current_if_blocked') {
        result.skipCurrentBlocked = true;
      }
    } else if (act.type === 'save_memory' || act.type === 'memory_updated') {
      const actMemCount = toFiniteOrNull(act.memoryCount);
      if (actMemCount !== null && actMemCount >= 0) {
        appState.memoryCount = actMemCount;
        if ($('memoryCountBadge')) $('memoryCountBadge').textContent = String(appState.memoryCount);
      }
      if (!$('profileModal')?.classList.contains('hidden')) {
        loadMemoryList();
      }
    } else if (act.type === 'set_talk_frequency') {
      const quietMin = toFiniteOrNull(act.quietMinutes);
      if (quietMin !== null && quietMin > 0) {
        const targetFreq = normalizeTalkFrequency(act.frequency || 'silent');
        const rawUntil = toFiniteOrNull(act.quietUntilTs);
        const untilTs =
          rawUntil !== null && rawUntil > Date.now()
            ? rawUntil
            : Date.now() + quietMin * 60000;
        if (targetFreq === 'silent') {
          appState.shortTerm = {
            ...appState.shortTerm,
            quietActive: true,
            quietUntilTs: untilTs,
            timedTalkFrequency: 'silent',
            timedTalkUntilTs: untilTs,
            effectiveTalkFrequency: 'silent',
          };
        } else {
          appState.shortTerm = {
            ...appState.shortTerm,
            quietActive: false,
            quietUntilTs: 0,
            timedTalkFrequency: targetFreq,
            timedTalkUntilTs: untilTs,
            effectiveTalkFrequency: targetFreq,
          };
        }
        clearClientBridges({ stopSpeaking: false });
        if (targetFreq !== 'silent') refreshBridgesForCurrentQueue();
      } else if (act.frequency) {
        const nextFreq = normalizeTalkFrequency(act.frequency);
        appState.shortTerm = {
          ...appState.shortTerm,
          effectiveTalkFrequency: nextFreq,
          quietActive: nextFreq === 'silent',
          quietUntilTs: 0,
          timedTalkFrequency: null,
          timedTalkUntilTs: 0,
        };
        applyTalkFrequencyUI(nextFreq, { persist: false });
        clearClientBridges({ stopSpeaking: false });
        if (nextFreq !== 'silent') refreshBridgesForCurrentQueue();
      }
    } else if (act.type === 'switch_host_lang') {
      if (act.language) {
        const lang = normalizeHostLang(act.language);
        appState.settings.djLanguage = lang;
        appState.consoleLang = lang;
        renderConsoleLanguageAndHosts();
        clearClientBridges({ stopSpeaking: false });
        refreshBridgesForCurrentQueue();
      }
    } else if (act.type === 'settings_updated') {
      if (act.talkFrequency) {
        applyTalkFrequencyUI(act.talkFrequency, { persist: false });
        clearClientBridges({ stopSpeaking: false });
      }
      if (act.djLanguage) {
        appState.settings.djLanguage = normalizeHostLang(act.djLanguage);
        appState.consoleLang = appState.settings.djLanguage;
        renderConsoleLanguageAndHosts();
        clearClientBridges({ stopSpeaking: false });
      }
    } else if (act.type === 'blocklist_updated' && act.blocklist) {
      appState.blocklist = normalizeBlocklistLocal(act.blocklist);
      renderBlocklist();
    }
  }

  if (result.skipCurrentBlocked || data.blocklist) {
    pruneBlockedFromQueue(appState.blocklist, {
      skipCurrentIfBlocked: result.skipCurrentBlocked && !result.playlistTakeover,
    });
    renderBlocklist();
  }

  return result;
}

let pendingSettingsSavedCallbacks = [];

function scheduleSettingsPersist(partial, { onSaved = null } = {}) {
  if (isPublicListener()) {
    saveListenerLocalPrefs(partial);
    if (typeof onSaved === 'function') onSaved();
    return;
  }
  pendingSettingsPatch = { ...pendingSettingsPatch, ...partial };
  if (typeof onSaved === 'function') pendingSettingsSavedCallbacks.push(onSaved);
  if (settingsSaveTimer) clearTimeout(settingsSaveTimer);
  settingsSaveTimer = setTimeout(() => {
    const body = { ...pendingSettingsPatch };
    const cbs = pendingSettingsSavedCallbacks.splice(0);
    pendingSettingsPatch = {};
    settingsSaveTimer = null;
    fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
      .then(() => {
        for (const fn of cbs) {
          try {
            fn();
          } catch {}
        }
      })
      .catch(() => {});
  }, 320);
}

function clearPendingSettingsPersist() {
  if (settingsSaveTimer) {
    clearTimeout(settingsSaveTimer);
    settingsSaveTimer = null;
  }
  pendingSettingsPatch = {};
}

function renderAsciiVolBlocks(volPct) {
  const el = $('volBlocks');
  if (el) {
    const filled = Math.max(0, Math.min(6, Math.round((clampPct(volPct, 80) / 100) * 6)));
    let html = '';
    for (let i = 0; i < 6; i += 1) {
      html += `<span class="vb-seg${i < filled ? ' is-on' : ''}"></span>`;
    }
    el.innerHTML = html;
  }
  const muteBtn = $('volMuteBtn');
  if (muteBtn) {
    const muted = volPct <= 0;
    muteBtn.classList.toggle('is-muted', muted);
    muteBtn.title = muted ? '恢复音量 (M)' : '静音 (M)';
  }
}

function applyMusicVolume(volPct, { persist = false } = {}) {
  const clamped = clampPct(volPct, 80);
  appState.settings.musicVolume = clamped;
  if ($('volBar')) $('volBar').value = String(clamped);
  renderAsciiVolBlocks(clamped);
  if ($('musicVolSlider')) $('musicVolSlider').value = String(clamped);
  if ($('musicVolVal')) $('musicVolVal').textContent = `${clamped}%`;
  setMusicLevel(currentMusicLevel());
  if (persist) {
    scheduleSettingsPersist({ musicVolume: clamped });
  }
}

$('volMuteBtn')?.addEventListener('click', () => {
  toggleMuteShortcut();
});

function applyDjVolume(volPct, { persist = false } = {}) {
  const clamped = clampPct(volPct, 92);
  appState.settings.djVolume = clamped;
  if ($('djVolSlider')) $('djVolSlider').value = String(clamped);
  if ($('djVolVal')) $('djVolVal').textContent = `${clamped}%`;
  setVoiceLevel(getDjTargetVol());
  if (persist) {
    scheduleSettingsPersist({ djVolume: clamped });
  }
}

// --- Transient Live Strip Notifications, Helpers & Host Presence ---
function clearStripFlash({ restore = true } = {}) {
  if (appState.stripFlashTimer) {
    clearTimeout(appState.stripFlashTimer);
    appState.stripFlashTimer = null;
  }
  appState.stripUndoFn = null;
  appState.stripActionFn = null;
  $('liveStripUndoBtn')?.classList.add('hidden');
  $('liveStripActionBtn')?.classList.add('hidden');
  $('liveOnAirStrip')?.classList.remove('is-system', 'is-error');
  if ($('liveStripHost')) {
    $('liveStripHost').textContent = appState.activeHost?.shortLabel || appState.activeHost?.name || '何安';
  }
  if (restore) {
    if (isSpeechSessionActive() && appState.speechSession) {
      const part = appState.speechSession.parts[appState.speechSession.partIndex];
      const line = String(part?.text || appState.baseTickerText || '').replace(/\s+/g, ' ').trim();
      if (stripTyper) {
        stripTyper.setText(line);
        stripTyper.setProgress(appState.speechSession.maxPartProg || 0);
        if (appState.speechSession.gapTimer || appState.speechSession.paused) {
          stripTyper.setCursorState('pause');
        }
      } else if ($('liveStripTicker')) {
        $('liveStripTicker').textContent = line;
      }
    } else {
      setTyperStatic(stripTyper, $('liveStripTicker'), appState.baseTickerText);
    }
  }
}

function flashStrip(
  text,
  { duration = 4000, undo = null, action = null, actionLabel = '', error = false, force = false } = {}
) {
  const clean = String(text || '')
    .replace(/^\[(?:SYS|ERR)\]\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return;
  // Lock 05 ON-AIR during active speech sessions (including loading & 500ms gaps) against non-error status noise
  if ((isTtsPlaying() || isSpeechSessionActive()) && !error && !undo && !action && !force) return;

  if (appState.stripFlashTimer) {
    clearTimeout(appState.stripFlashTimer);
    appState.stripFlashTimer = null;
  }
  appState.stripUndoFn = typeof undo === 'function' ? undo : null;
  appState.stripActionFn = typeof action === 'function' ? action : null;
  $('liveStripUndoBtn')?.classList.toggle('hidden', !appState.stripUndoFn);
  const actBtn = $('liveStripActionBtn');
  if (actBtn) {
    actBtn.textContent = actionLabel || '立即切歌';
    actBtn.classList.toggle('hidden', !appState.stripActionFn);
  }
  $('liveOnAirStrip')?.classList.add('is-system');
  $('liveOnAirStrip')?.classList.toggle('is-error', Boolean(error));
  if ($('liveStripHost')) {
    $('liveStripHost').textContent = error ? 'ERROR' : 'SYSTEM';
  }

  if (stripTyper) {
    stripTyper.startTimed(clean, 40, {
      decode: false,
      onComplete: () => stripTyper?.setCursorState('idle'),
    });
  } else if ($('liveStripTicker')) {
    $('liveStripTicker').textContent = clean;
  }

  appState.stripFlashTimer = setTimeout(() => {
    clearStripFlash({ restore: true });
  }, Math.max(1200, Number(duration) || 4000));
}

$('liveStripUndoBtn')?.addEventListener('click', () => {
  const fn = appState.stripUndoFn;
  clearStripFlash({ restore: false });
  if (typeof fn === 'function') fn();
});

$('liveStripActionBtn')?.addEventListener('click', () => {
  const fn = appState.stripActionFn;
  clearStripFlash({ restore: false });
  if (typeof fn === 'function') fn();
});

function setStatus(text, opts = {}) {
  const clean = String(text || '').trim();
  if (!clean) return;
  flashStrip(clean, { duration: 4000, ...opts });
}

function fmtTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function fmtTimePad(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '00:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeHostLang(lang) {
  return lang === 'en' || lang === 'bilingual' ? 'en' : 'zh';
}

function getAllHosts() {
  return appState.hosts && appState.hosts.length ? appState.hosts : FALLBACK_HOSTS;
}

function getHostsByLanguage(lang) {
  const want = normalizeHostLang(lang);
  return getAllHosts().filter((h) => normalizeHostLang(h.language) === want);
}

function resolveHostById(id) {
  if (!id) return null;
  return getAllHosts().find((h) => h.id === id) || null;
}

function setActiveHost(hostInfo) {
  if (!hostInfo) return;
  const matched = resolveHostById(hostInfo.id || hostInfo.hostId);
  const nextName = hostInfo.name || hostInfo.hostName || matched?.name || matched?.shortLabel || appState.activeHost?.name || '何安';
  const nextId = hostInfo.id || hostInfo.hostId || matched?.id || appState.activeHost?.id || 'hean';
  appState.activeHost = {
    id: nextId,
    name: nextName,
    shortLabel: matched?.shortLabel || nextName,
    language: matched?.language || appState.settings.djLanguage || 'zh',
  };
  renderActiveHostUI();
}

function renderActiveHostUI() {
  const hostName = appState.activeHost?.shortLabel || appState.activeHost?.name || '何安';
  if ($('liveStripHost') && !appState.stripFlashTimer) $('liveStripHost').textContent = hostName;
  if (isPublicListener()) {
    renderListenerNameUI();
  } else {
    if ($('chatInput')) {
      $('chatInput').placeholder = `拨入电台热线：点首歌、听乐队特辑，或给${hostName}递张纸条…`;
    }
    if ($('slimbarChatInput')) {
      $('slimbarChatInput').placeholder = `拨入${hostName}的电台热线：点歌、聊乐队八卦或点特辑…`;
    }
  }
  const hostTag = `HOST // ${hostName}`;
  if (asciiChrome && typeof asciiChrome.setRuleMeta === 'function') {
    asciiChrome.setRuleMeta('#onAirSectionRule', { right: hostTag });
  } else if ($('onAirSectionRule')) {
    $('onAirSectionRule').dataset.right = hostTag;
  }
}

function updateLiveTicker(text, hostName, { preserveBase = true, liveType = false, timedCps = 0 } = {}) {
  const clean = String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean) {
    if (preserveBase) {
      appState.baseTickerText = clean;
      if (!appState.stripUndoFn) clearStripFlash({ restore: false });
    }
    if (!appState.stripFlashTimer) {
      if (stripTyper) {
        if (liveType) {
          stripTyper.setText(clean);
          stripTyper.setProgress(0);
        } else if (timedCps > 0) {
          stripTyper.startTimed(clean, timedCps, { decode: true });
        } else {
          setTyperStatic(stripTyper, $('liveStripTicker'), clean);
        }
      } else if ($('liveStripTicker')) {
        $('liveStripTicker').textContent = clean;
      }
    }
    if (appState.isSlimbar && (liveType || timedCps > 0)) {
      clearSlimbarRestoreTimer();
      appState.lastSlimbarSpeechPart = clean;
      appState.lastSlimbarText = clean;
      if (liveType) {
        appState.slimbarTimedSpeech = null;
        if (slimbarTyper) {
          slimbarTyper.setText(clean);
          slimbarTyper.setProgress(0);
        } else if ($('slimbarTicker')) {
          $('slimbarTicker').textContent = clean;
        }
      } else {
        const estMs = Math.max(2200, Math.min(18000, Math.round((Array.from(clean).length / Math.max(2, timedCps)) * 1000) + 900));
        appState.slimbarTimedSpeech = { text: clean, until: Date.now() + estMs };
        if (slimbarTyper) {
          slimbarTyper.startTimed(clean, timedCps, { decode: true });
        } else if ($('slimbarTicker')) {
          $('slimbarTicker').textContent = clean;
        }
        renderVoiceMeters(0.55, true, { force: true });
        scheduleSlimbarRestoreToSong(estMs);
      }
    }
  }
  if (hostName && $('liveStripHost') && !appState.stripFlashTimer) {
    $('liveStripHost').textContent = hostName;
  }
}

function pulseBroadcastCardPill() {
  const btn = $('reopenCardBtn');
  if (!btn || prefersReducedMotion()) return;
  btn.classList.remove('pulse-twice');
  void btn.offsetWidth;
  btn.classList.add('pulse-twice');
}

function getActiveLyricSnapshot() {
  const lyr = appState.lyrics;
  if (!lyr || lyr.loading || lyr.instrumental || !Array.isArray(lyr.lines) || !lyr.lines.length) {
    return null;
  }
  const curSec = getEffectivePlaybackTimeSec();
  const effDur = getEffectivePlaybackDurationSec();
  const lines = lyr.lines;
  let idx = 0;
  for (let i = 0; i < lines.length; i++) {
    if (curSec >= lines[i].t) idx = i;
    else break;
  }
  const line = lines[idx];
  const nextT =
    idx + 1 < lines.length
      ? lines[idx + 1].t
      : effDur > line.t
        ? effDur
        : line.t + 4;
  const span = Math.max(1.2, (nextT - line.t) * 0.85);
  const prog = curSec < line.t ? 0 : clamp01((curSec - line.t) / span);
  return { idx, line, nextT, prog };
}

// --- 01 NOW PLAYING: Synced Lyrics, Instrumental 12-Bar Spectrum & Direct Click-Cover Gallery Toggle ---
function destroyLyricTyper() {
  if (lyricTyper) {
    lyricTyper.destroy();
    lyricTyper = null;
  }
}

function renderInstrumentalSpectrum(energy01, playing, { force = false } = {}) {
  const el = heroInstrSpectrumEl;
  if (!el || !el.isConnected) return;
  if (!playing || prefersReducedMotion()) {
    el.textContent = '▁▁▁▁▁▁▁▁▁▁▁▁';
    return;
  }
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  if (!force && now - appState.lyrics.lastSpectrumTs < 85) return;
  appState.lyrics.lastSpectrumTs = now;

  const baseE = clamp01(energy01);
  const t = now * 0.0055;
  let bars = '';
  for (let i = 0; i < 12; i++) {
    const arch = 1 - Math.abs(i - 5.5) / 6.2;
    const wave = 0.5 + 0.5 * Math.sin(t + i * 0.72) * Math.cos(t * 0.63 - i * 0.41);
    const level = clamp01(baseE * (0.45 + arch * 0.75) * (0.55 + wave * 0.65) + wave * 0.14 * arch);
    const idx = Math.min(SPECTRUM_GLYPHS.length - 1, Math.floor(level * SPECTRUM_GLYPHS.length));
    bars += SPECTRUM_GLYPHS[idx];
  }
  el.textContent = bars;
}

function renderHeroFallbackPanel(badgeText, subText, { showSpectrum = false } = {}) {
  destroyLyricTyper();
  const listEl = $('heroLyricsList');
  if (!listEl) return;
  listEl.innerHTML = '';
  const box = document.createElement('div');
  box.className = 'hero-instrumental';

  const badge = document.createElement('div');
  badge.className = 'hero-instr-badge';
  badge.textContent = badgeText;
  box.appendChild(badge);

  if (subText) {
    const album = document.createElement('div');
    album.className = 'hero-instr-album';
    album.textContent = subText;
    box.appendChild(album);
  }

  if (showSpectrum) {
    const spec = document.createElement('div');
    spec.className = 'hero-instr-spectrum';
    spec.setAttribute('aria-hidden', 'true');
    spec.textContent = '▁▁▁▁▁▁▁▁▁▁▁▁';
    box.appendChild(spec);
    heroInstrSpectrumEl = spec;
    renderInstrumentalSpectrum(audioGraph ? audioGraph.getMusicEnergy() : 0, isMusicPlaying(), { force: true });
  } else {
    heroInstrSpectrumEl = null;
  }

  listEl.appendChild(box);
}

function syncLyricsUI({ forceRebuild = false } = {}) {
  const listEl = $('heroLyricsList');
  const curTrack =
    appState.currentIndex >= 0
      ? appState.queue[appState.currentIndex]
      : appState.queue.length
        ? appState.queue[0]
        : null;
  const lyr = appState.lyrics;

  if (!curTrack) {
    if ($('lyricCodeTag')) $('lyricCodeTag').textContent = 'LRC:--/--';
    if (isAnyVoicePlaying()) {
      if (forceRebuild || lyr.activeIdx !== -5) {
        lyr.activeIdx = -5;
        renderHeroFallbackPanel('[ ON AIR // 主播播报中 ]', `${appState.activeHost?.name || '主播'} 正在开场`, {
          showSpectrum: false,
        });
      }
      return;
    }
    if (forceRebuild || lyr.activeIdx !== -2) {
      lyr.activeIdx = -2;
      renderHeroFallbackPanel('[ STANDBY // 等待调频 ]', '滑动调频窗或点击「↻ 换台」', { showSpectrum: false });
    }
    return;
  }

  if (lyr.loading || String(lyr.trackId) !== String(curTrack.id)) {
    if ($('lyricCodeTag')) $('lyricCodeTag').textContent = 'LRC:SYNC';
    if (String(lyr.trackId) !== String(curTrack.id) && !lyr.loading) {
      fetchLyricsForTrack(curTrack);
    }
    if (forceRebuild || lyr.activeIdx !== -3) {
      lyr.activeIdx = -3;
      const badge = isAnyVoicePlaying() ? '[ ON AIR // 主播开场中 ]' : '[ LYRICS // SYNCING ]';
      renderHeroFallbackPanel(badge, `${curTrack.name || ''}${curTrack.artist ? ' · ' + curTrack.artist : ''}`, {
        showSpectrum: false,
      });
    }
    return;
  }

  if (lyr.instrumental || !lyr.lines.length) {
    if ($('lyricCodeTag')) $('lyricCodeTag').textContent = 'LRC:INST';
    if (forceRebuild || lyr.activeIdx !== -4) {
      lyr.activeIdx = -4;
      const sub = curTrack.album || curTrack.artist || curTrack.name || '';
      renderHeroFallbackPanel('[ INSTRUMENTAL // 纯音乐 ]', sub, { showSpectrum: true });
    }
    return;
  }

  const snap = getActiveLyricSnapshot();
  if (!snap) return;

  if ($('lyricCodeTag')) {
    $('lyricCodeTag').textContent = `LRC:${String(snap.idx + 1).padStart(2, '0')}/${String(lyr.lines.length).padStart(2, '0')}`;
  }

  const visibleCount = isMobileNarrow() ? 3 : 5;
  const needRebuild =
    forceRebuild ||
    snap.idx !== lyr.activeIdx ||
    visibleCount !== lyr.visibleCount ||
    !lyricTyper;

  if (needRebuild && listEl) {
    destroyLyricTyper();
    heroInstrSpectrumEl = null;
    lyr.activeIdx = snap.idx;
    lyr.visibleCount = visibleCount;
    listEl.innerHTML = '';

    const lines = lyr.lines;
    const half = Math.floor(visibleCount / 2);
    const start = Math.max(0, Math.min(Math.max(0, lines.length - visibleCount), snap.idx - half));
    const end = Math.min(lines.length, start + visibleCount);
    const showTrans = Boolean(appState.settings.showLyricTranslation);

    let activeTextEl = null;
    for (let i = start; i < end; i++) {
      const item = lines[i];
      const isActive = i === snap.idx;
      const row = document.createElement('button');
      row.type = 'button';
      row.className = `hero-lyric-row ${isActive ? 'is-active' : i < snap.idx ? 'is-past' : 'is-future'}`;
      if (isPublicListener()) {
        row.setAttribute('aria-disabled', 'true');
        row.setAttribute('tabindex', '-1');
      } else {
        row.title = `跳转到 ${fmtTimePad(item.t)}`;
      }
      row.addEventListener('click', () => {
        if (isPublicListener()) return;
        if (!musicAudio.src || !Number.isFinite(musicAudio.duration)) return;
        const targetSec = Math.max(0, Math.min(musicAudio.duration, item.t + 0.05));
        if (isPublicSharedMode() && appState.access.canControl) {
          sendAdminLiveControl('seek', { seconds: targetSec });
        }
        musicAudio.currentTime = targetSec;
        if ($('curTime')) $('curTime').textContent = fmtTimePad(targetSec);
        lyr.activeIdx = -1;
        syncLyricsUI({ forceRebuild: true });
        syncWaveformUI();
        syncPrevBtnState();
      });

      const prefix = document.createElement('span');
      prefix.className = 'hero-lyric-prefix';
      prefix.setAttribute('aria-hidden', 'true');
      prefix.textContent = isActive ? '▸' : '';

      const body = document.createElement('span');
      body.className = 'hero-lyric-body';

      const textEl = document.createElement('span');
      textEl.className = 'hero-lyric-text';
      if (isActive) {
        activeTextEl = textEl;
      } else {
        textEl.textContent = item.text;
      }
      body.appendChild(textEl);

      if (showTrans && item.trans) {
        const transEl = document.createElement('span');
        transEl.className = 'hero-lyric-trans';
        transEl.textContent = item.trans;
        body.appendChild(transEl);
      }

      row.appendChild(prefix);
      row.appendChild(body);
      listEl.appendChild(row);
    }

    if (activeTextEl) {
      lyricTyper = createAsciiTyper(activeTextEl, 'lyric');
      if (lyricTyper) {
        lyricTyper.setText(snap.line.text);
      } else {
        activeTextEl.textContent = snap.line.text;
      }
    }

    if (appState.isSlimbar) {
      syncSlimbarUI();
    }
  }

  const playing = isMusicPlaying();
  const curSec = Number.isFinite(musicAudio.currentTime) ? musicAudio.currentTime : 0;
  if (lyricTyper) {
    if (!playing && curSec < 0.05) {
      lyricTyper.revealAll();
      lyricTyper.setCursorState('done');
    } else {
      lyricTyper.setProgress(snap.prog);
      if (!playing) {
        lyricTyper.setCursorState(snap.prog >= 0.98 ? 'done' : 'idle');
      } else if (snap.prog >= 0.98) {
        lyricTyper.setCursorState('done');
      }
    }
  }
}

function prefetchNextTrackLyrics(nextIndex) {
  if (nextIndex < 0 || nextIndex >= appState.queue.length) return;
  const track = appState.queue[nextIndex];
  const trackId = track && track.id ? String(track.id) : '';
  if (!trackId || appState.lyrics.cache.has(trackId)) return;
  fetch(`/api/music/lyric/${encodeURIComponent(trackId)}`)
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      if (!data || data.transientError || data.error) return;
      const rawLines = Array.isArray(data.lines) ? data.lines : [];
      const cleaned = rawLines
        .map((item) => {
          const tVal = toFiniteOrNull(item?.t);
          return {
            t: tVal !== null ? Math.max(0, tVal) : 0,
            text: String(item?.text || '').trim(),
            trans: String(item?.trans || '').trim(),
          };
        })
        .filter((item) => item.text)
        .sort((a, b) => a.t - b.t);
      const payload = {
        instrumental: Boolean(data.instrumental) || cleaned.length === 0,
        hasTranslation: Boolean(data.hasTranslation) || cleaned.some((l) => Boolean(l.trans)),
        lines: cleaned,
      };
      if (appState.lyrics.cache.size >= 60) {
        const oldestKey = appState.lyrics.cache.keys().next().value;
        if (oldestKey !== undefined) appState.lyrics.cache.delete(oldestKey);
      }
      appState.lyrics.cache.set(trackId, payload);
    })
    .catch(() => {});
}

async function fetchLyricsForTrack(track) {
  const lyr = appState.lyrics;
  const trackId = track && track.id ? String(track.id) : '';
  if (!trackId) {
    if (lyr.abortCtrl) {
      try { lyr.abortCtrl.abort(); } catch {}
      lyr.abortCtrl = null;
    }
    lyr.trackId = '';
    lyr.loading = false;
    lyr.instrumental = false;
    lyr.hasTranslation = false;
    lyr.lines = [];
    lyr.activeIdx = -1;
    syncLyricsUI({ forceRebuild: true });
    return;
  }

  if (trackId === lyr.trackId && !lyr.loading) {
    syncLyricsUI({ forceRebuild: true });
    return;
  }

  if (lyr.abortCtrl) {
    try { lyr.abortCtrl.abort(); } catch {}
    lyr.abortCtrl = null;
  }

  const mySeq = ++lyr.seq;
  lyr.trackId = trackId;
  lyr.activeIdx = -1;

  const cached = lyr.cache.get(trackId);
  if (cached) {
    lyr.loading = false;
    lyr.instrumental = cached.instrumental;
    lyr.hasTranslation = cached.hasTranslation;
    lyr.lines = cached.lines;
    syncLyricsUI({ forceRebuild: true });
    return;
  }

  lyr.loading = true;
  lyr.instrumental = false;
  lyr.hasTranslation = false;
  lyr.lines = [];
  syncLyricsUI({ forceRebuild: true });

  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  lyr.abortCtrl = ctrl;

  try {
    const res = await fetch(`/api/music/lyric/${encodeURIComponent(trackId)}`, ctrl ? { signal: ctrl.signal } : undefined);
    if (!res.ok) {
      if (mySeq !== lyr.seq) return;
      lyr.loading = false;
      lyr.instrumental = false;
      lyr.hasTranslation = false;
      lyr.lines = [];
      lyr.activeIdx = -1;
      syncLyricsUI({ forceRebuild: true });
      return;
    }
    const data = await res.json().catch(() => ({}));
    if (mySeq !== lyr.seq) return;
    if (data.transientError || data.error) {
      lyr.loading = false;
      lyr.instrumental = false;
      lyr.hasTranslation = false;
      lyr.lines = [];
      lyr.activeIdx = -1;
      syncLyricsUI({ forceRebuild: true });
      return;
    }

    const rawLines = Array.isArray(data.lines) ? data.lines : [];
    const cleaned = rawLines
      .map((item) => {
        const tVal = toFiniteOrNull(item?.t);
        return {
          t: tVal !== null ? Math.max(0, tVal) : 0,
          text: String(item?.text || '').trim(),
          trans: String(item?.trans || '').trim(),
        };
      })
      .filter((item) => item.text)
      .sort((a, b) => a.t - b.t);

    const payload = {
      instrumental: Boolean(data.instrumental) || cleaned.length === 0,
      hasTranslation: Boolean(data.hasTranslation) || cleaned.some((l) => Boolean(l.trans)),
      lines: cleaned,
    };

    if (lyr.cache.size >= 60) {
      const oldestKey = lyr.cache.keys().next().value;
      if (oldestKey !== undefined) lyr.cache.delete(oldestKey);
    }
    lyr.cache.set(trackId, payload);

    lyr.loading = false;
    lyr.instrumental = payload.instrumental;
    lyr.hasTranslation = payload.hasTranslation;
    lyr.lines = payload.lines;
    lyr.activeIdx = -1;
    syncLyricsUI({ forceRebuild: true });
  } catch (err) {
    if (err && err.name === 'AbortError') return;
    if (mySeq !== lyr.seq) return;
    lyr.loading = false;
    lyr.instrumental = false;
    lyr.hasTranslation = false;
    lyr.lines = [];
    lyr.activeIdx = -1;
    syncLyricsUI({ forceRebuild: true });
  } finally {
    if (lyr.abortCtrl === ctrl) lyr.abortCtrl = null;
  }
}

function applyHeroLayout(layout, { persist = false } = {}) {
  const next = layout === 'center' ? 'center' : 'split';
  appState.settings.heroLayout = next;

  const hero = $('seamHero');
  const titleText = next === 'center' ? '01 COVER // GALLERY' : '01 NOW PLAYING // COVER + LYRICS';
  if (hero) {
    hero.dataset.heroLayout = next;
  }
  if (asciiChrome && typeof asciiChrome.setRuleMeta === 'function') {
    asciiChrome.setRuleMeta('#heroSectionRule', { title: titleText });
  } else if ($('heroSectionRule')) {
    $('heroSectionRule').dataset.title = titleText;
  }

  const frame = $('coverMatrixFrame');
  if (frame) {
    frame.title = next === 'center' ? '点击切回封面与同步歌词' : '点击切换为纯净居中大封面';
    frame.setAttribute('aria-pressed', String(next === 'center'));
  }

  requestAnimationFrame(() => {
    refreshAsciiChrome();
    coverMatrix?.resize?.();
    coverMatrix?.renderOnce?.();
  });

  if (persist) {
    scheduleSettingsPersist({ heroLayout: next });
  }
}

function toggleHeroLayout() {
  const next = appState.settings.heroLayout === 'center' ? 'split' : 'center';
  applyHeroLayout(next, { persist: true });
}

$('coverMatrixFrame')?.addEventListener('click', toggleHeroLayout);
$('coverMatrixFrame')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    toggleHeroLayout();
  }
});

// Field-Fusion hover glow wake & click ripples on hero blank space
$('chassis')?.addEventListener('pointermove', (e) => {
  if (!weatherFx || typeof weatherFx.setHover !== 'function') return;
  const r = $('chassis').getBoundingClientRect();
  weatherFx.setHover(e.clientX - r.left, e.clientY - r.top, true);
});
$('chassis')?.addEventListener('pointerleave', () => {
  weatherFx?.setHover?.(-999, -999, false);
});
$('seamHero')?.addEventListener('pointerdown', (e) => {
  if (e.target.closest('.cover-matrix-frame') || e.target.closest('button')) return;
  const chassisEl = $('chassis');
  if (!chassisEl || !weatherFx?.triggerClickRipple) return;
  const r = chassisEl.getBoundingClientRect();
  weatherFx.triggerClickRipple(e.clientX - r.left, e.clientY - r.top, r.width, r.height);
});

// --- Full-Chassis Translucent ASCII Weather Overlay Sync ---
function clampWeatherIntensity(val) {
  const raw = toFiniteOrNull(val);
  const n = raw !== null ? Math.round(raw) : 2;
  return n === 1 || n === 3 ? n : 2;
}

function normalizeFxKind(kindOrText) {
  if (typeof window.WeatherFxEngine?.normalizeKind === 'function') {
    return window.WeatherFxEngine.normalizeKind(kindOrText);
  }
  return String(kindOrText || '').trim().toLowerCase() || 'fog';
}

function resolveEffectiveFxKind() {
  const override = String(appState.settings.weatherFxOverride || 'auto').trim().toLowerCase();
  if (override && override !== 'auto') return normalizeFxKind(override);
  const w = appState.weather;
  if (w) {
    const direct = w.fxKind || w.skycon || w.condition || w.skyconLabel;
    if (direct) return normalizeFxKind(direct);
  }
  return 'fog';
}

function isQueueDrawerOpen() {
  const drawer = $('queueDrawer');
  return Boolean(drawer && !drawer.classList.contains('hidden'));
}

function syncWeatherFx() {
  if (!weatherFx) return;
  const override = String(appState.settings.weatherFxOverride || 'auto').trim().toLowerCase();
  const isOff = override === 'off' || appState.settings.weatherFxEnabled === false;
  const intensity = clampWeatherIntensity(appState.settings.weatherIntensity);
  appState.settings.weatherIntensity = intensity;

  weatherFx.setIntensity?.(intensity);
  weatherFx.setEnabled?.(!isOff);
  weatherFx.setPaused?.(isOff);
  const st = getActiveStation();
  weatherFx.setStationEnergy?.(st.energy, st.clusterStyle || st.id);
  weatherFx.setPlaying?.(isMusicPlaying());
  weatherFx.setSpeaking?.(isAnyVoicePlaying());
  syncCanvasSuspension();
  if (!isOff && !appState.isSlimbar) {
    weatherFx.setWeather?.(resolveEffectiveFxKind());
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('resize', () => {
    if (appState.lyrics.lines.length) {
      const wantCount = isMobileNarrow() ? 3 : 5;
      if (wantCount !== appState.lyrics.visibleCount) {
        syncLyricsUI({ forceRebuild: true });
      }
    }
    if (appState.isSlimbar) {
      slimbarTyper?.refreshScroll?.();
    }
  });
}
if (reducedMotionMQ && typeof reducedMotionMQ.addEventListener === 'function') {
  reducedMotionMQ.addEventListener('change', () => {
    const rm = prefersReducedMotion();
    syncWeatherFx();
    lyricTyper?.setReducedMotion?.(rm);
    coverMatrix?.setReducedMotion?.(rm);
    renderVoiceMeters(0, isAnyVoicePlaying(), { force: true });
    renderInstrumentalSpectrum(0, isMusicPlaying(), { force: true });
    if (isBroadcastCardOpen() && appState.activeBroadcast) {
      syncBroadcastTranscriptCard();
    }
  });
}

function renderWeatherStrip() {
  const w = appState.weather;
  if (w) {
    const tempVal = toFiniteOrNull(w.temperature);
    const tempTxt = tempVal !== null ? `${Math.round(tempVal)}°C` : '--°C';
    const heroRight = [w.city, tempTxt, w.skyconLabel].filter(Boolean).join(' ');
    if (asciiChrome && typeof asciiChrome.setRuleMeta === 'function') {
      asciiChrome.setRuleMeta('#heroSectionRule', { right: heroRight });
    } else if ($('heroSectionRule')) {
      $('heroSectionRule').dataset.right = heroRight;
    }
    if ($('consoleWeatherPreview')) {
      const apparentVal = toFiniteOrNull(w.apparentTemperature);
      const apparent = apparentVal !== null ? `体感 ${Math.round(apparentVal)}°C` : '';
      const sunset = w.sunset ? `日落 ${w.sunset}` : '';
      const detail = [w.city, `${w.skyconLabel || ''} ${tempTxt}`, apparent, sunset, w.hourlyRainHint || w.forecastKeypoint]
        .filter(Boolean)
        .join(' · ');
      $('consoleWeatherPreview').textContent = detail;
    }
  } else {
    const fallbackCity = (appState.settings.city || '').trim();
    if (asciiChrome && typeof asciiChrome.setRuleMeta === 'function') {
      asciiChrome.setRuleMeta('#heroSectionRule', { right: fallbackCity });
    }
    if ($('consoleWeatherPreview')) {
      $('consoleWeatherPreview').textContent = fallbackCity
        ? `当前城市：${fallbackCity}（点击「更新天气」拉取彩云实况）`
        : '尚未设置城市，点击「更新天气」获取实况';
    }
  }
}

// --- Monospace Brand Wordmark Renderer ---
function renderWordmark(el, text) {
  if (!el) return;
  const clean = (text || 'ChrisFM').trim() || 'ChrisFM';
  const display = /^chrisfm$/i.test(clean) ? 'CHRIS.FM' : clean.toUpperCase();
  el.textContent = display;
  el.setAttribute('aria-label', clean);
}

function renderAllWordmarks() {
  const name = appState.settings.radioName || 'ChrisFM';
  renderWordmark($('brandWordmark'), name);
  renderWordmark($('profileWordmark'), name);
}

// --- Modals, Focus Trap, Focus Restore & Global Keyboard Dispatcher (OPT-04 & OPT-21) ---
const MODAL_Z_ORDER = ['listenerJoinModal', 'qrModal', 'onboardingModal', 'shortcutModal', 'planModal', 'profileModal'];
const modalOpeners = new Map();
let qrLoginSeq = 0;

function getFocusableElements(container) {
  if (!container) return [];
  const selector =
    'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';
  return Array.from(container.querySelectorAll(selector)).filter((el) => {
    if (el.closest('.hidden')) return false;
    const style = window.getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden' && el.getClientRects().length > 0;
  });
}

function getTopmostOpenModal() {
  for (const id of MODAL_Z_ORDER) {
    const el = $(id);
    if (el && !el.classList.contains('hidden')) return el;
  }
  return null;
}

function openModal(id, { focusId = '' } = {}) {
  const el = $(id);
  if (!el) return;
  closeBroadcastCard();
  const wasHidden = el.classList.contains('hidden');
  if (wasHidden && document.activeElement && document.activeElement !== document.body) {
    modalOpeners.set(id, document.activeElement);
  }
  if (id === 'onboardingModal') {
    $('obCloseConfirm')?.classList.add('hidden');
  }
  el.classList.remove('hidden');
  requestAnimationFrame(() => {
    const explicit = focusId && $(focusId) ? $(focusId) : null;
    if (explicit && typeof explicit.focus === 'function') {
      explicit.focus();
      return;
    }
    const card = el.querySelector('.modal-card') || el;
    if (card && typeof card.focus === 'function') {
      if (!card.hasAttribute('tabindex')) card.setAttribute('tabindex', '-1');
      card.focus({ preventScroll: true });
    }
  });
}

function closeModal(id) {
  const el = $(id);
  if (!el || el.classList.contains('hidden')) return;
  el.classList.add('hidden');
  if (id === 'qrModal') {
    qrLoginSeq += 1;
    if (appState.qrPollTimer) {
      clearInterval(appState.qrPollTimer);
      appState.qrPollTimer = null;
    }
  }
  if (id === 'profileModal') {
    if (appState.globeRaf) {
      cancelAnimationFrame(appState.globeRaf);
      appState.globeRaf = null;
    }
    resetClearVoiceAssetsArm({ clearNote: true });
    stopVoicePreview({ restoreMusic: true });
  }
  if (id === 'onboardingModal') {
    $('obCloseConfirm')?.classList.add('hidden');
    stopVoicePreview({ restoreMusic: true });
  }
  const opener = modalOpeners.get(id);
  modalOpeners.delete(id);
  if (opener && opener.isConnected && typeof opener.focus === 'function' && !opener.closest('.hidden')) {
    opener.focus();
  }
}

function requestCloseOnboarding() {
  const confirmBar = $('obCloseConfirm');
  if (!confirmBar) {
    closeModal('onboardingModal');
    return;
  }
  if (confirmBar.classList.contains('hidden')) {
    confirmBar.classList.remove('hidden');
    $('obConfirmExitBtn')?.focus();
  } else {
    closeModal('onboardingModal');
  }
}

$('obConfirmCancelBtn')?.addEventListener('click', () => {
  $('obCloseConfirm')?.classList.add('hidden');
  $('obCloseBtn')?.focus();
});

$('obConfirmExitBtn')?.addEventListener('click', () => {
  closeModal('onboardingModal');
});

document.querySelectorAll('[data-close-modal]').forEach((btn) => {
  btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
});

document.querySelectorAll('.modal-backdrop').forEach((bg) => {
  bg.addEventListener('click', (e) => {
    if (e.target === bg && bg.id !== 'onboardingModal') {
      closeModal(bg.id);
    }
  });
});

function isEditableTarget(el) {
  if (!el || el === document.body) return false;
  const tag = String(el.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return Boolean(el.isContentEditable);
}

function isInteractiveActivationTarget(el) {
  if (!el || el === document.body) return false;
  return Boolean(el.closest('button, a[href], summary, [role="button"], [role="tab"], [role="slider"]'));
}

function seekByDelta(deltaSec) {
  if (isPublicListener()) return;
  const effDur = getEffectivePlaybackDurationSec();
  if (!musicAudio.src || !Number.isFinite(effDur) || effDur <= 0) return;
  const next = Math.max(0, Math.min(effDur, getEffectivePlaybackTimeSec() + deltaSec));
  if (isPublicSharedMode() && appState.access.canControl) {
    sendAdminLiveControl('seek', { seconds: next });
  }
  if (!isLiveMixedStreamActive()) {
    musicAudio.currentTime = next;
  }
  if ($('curTime')) $('curTime').textContent = fmtTimePad(next);
  appState.lyrics.activeIdx = -1;
  syncLyricsUI({ forceRebuild: true });
  syncWaveformUI();
  syncPrevBtnState();
}

function toggleMuteShortcut() {
  const cur = clampPct(appState.settings.musicVolume, 80);
  if (cur > 0) {
    appState.preMuteVolume = cur;
    applyMusicVolume(0, { persist: true });
    flashStrip('已静音');
  } else {
    const restored = clampPct(appState.preMuteVolume || 80, 80) || 80;
    applyMusicVolume(restored, { persist: true });
    flashStrip(`已恢复音量 · ${restored}%`);
  }
}

document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented) return;

  const topModal = getTopmostOpenModal();

  // Tab focus trap inside modal dialogs (OPT-04)
  if (e.key === 'Tab' && topModal) {
    const focusables = getFocusableElements(topModal);
    if (!focusables.length) {
      e.preventDefault();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    if (e.shiftKey) {
      if (!topModal.contains(active) || active === first) {
        e.preventDefault();
        last.focus();
      }
    } else if (!topModal.contains(active) || active === last) {
      e.preventDefault();
      first.focus();
    }
    return;
  }

  // Esc closes topmost overlay (onboarding confirms first) (OPT-04)
  if (e.key === 'Escape') {
    if (topModal) {
      e.preventDefault();
      if (topModal.id === 'onboardingModal') {
        requestCloseOnboarding();
      } else {
        closeModal(topModal.id);
      }
      return;
    }
    if (isBroadcastCardOpen()) {
      e.preventDefault();
      closeBroadcastCard();
      return;
    }
    return;
  }

  // Toggle shortcut cheat-sheet with `?` (OPT-21)
  const isQuestionMark = e.key === '?' || (e.key === '/' && e.shiftKey);
  if (isQuestionMark && !isEditableTarget(e.target) && !(e.ctrlKey || e.metaKey || e.altKey)) {
    if (!topModal) {
      e.preventDefault();
      openModal('shortcutModal');
      return;
    }
    if (topModal.id === 'shortcutModal') {
      e.preventDefault();
      closeModal('shortcutModal');
      return;
    }
  }

  // Block player shortcuts while any modal is open or user is typing
  if (topModal) return;
  if (isEditableTarget(e.target)) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;

  if (e.code === 'Space' || e.key === ' ') {
    if (isInteractiveActivationTarget(e.target)) return;
    e.preventDefault();
    $('playPauseBtn')?.click();
    return;
  }

  if (e.key === 'ArrowRight') {
    if (isPublicListener()) return;
    e.preventDefault();
    if (e.shiftKey) $('nextBtn')?.click();
    else seekByDelta(5);
    return;
  }

  if (e.key === 'ArrowLeft') {
    if (isPublicListener()) return;
    e.preventDefault();
    if (e.shiftKey) $('prevBtn')?.click();
    else seekByDelta(-5);
    return;
  }

  if (e.key === 'ArrowUp') {
    e.preventDefault();
    const next = clampPct((appState.settings.musicVolume ?? 80) + 5, 80);
    applyMusicVolume(next, { persist: true });
    flashStrip(`音量 ${next}%`, { duration: 1600 });
    return;
  }

  if (e.key === 'ArrowDown') {
    e.preventDefault();
    const next = clampPct((appState.settings.musicVolume ?? 80) - 5, 80);
    applyMusicVolume(next, { persist: true });
    flashStrip(`音量 ${next}%`, { duration: 1600 });
    return;
  }

  if (e.key === 'm' || e.key === 'M') {
    e.preventDefault();
    toggleMuteShortcut();
    return;
  }

  if (e.key === 'h' || e.key === 'H') {
    e.preventDefault();
    setHistoryOpen(!appState.historyOpen);
  }
});

// --- Collapsible Chat History Drawer (OPT-09, OPT-20) ---
function updateHistoryBadges() {
  const badge = $('historyBadge');
  const headLabel = $('historyHeadLabel');
  const unread = appState.unreadHistoryCount;
  const total = appState.messages.length;

  if (headLabel) {
    headLabel.textContent = `对话 ${total} 条`;
  }

  if (badge) {
    if (!appState.historyOpen && unread > 0) {
      badge.textContent = unread > 99 ? '99+' : String(unread);
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
  }
}

function setHistoryOpen(open) {
  const next = Boolean(open);
  if (next && isQueueDrawerOpen()) {
    setQueueDrawerOpen(false);
  }
  appState.historyOpen = next;
  document.body.classList.toggle('history-open', appState.historyOpen);

  const drawer = $('chatHistoryDrawer');
  if (drawer) {
    drawer.classList.toggle('collapsed', !appState.historyOpen);
    drawer.setAttribute('aria-hidden', String(!appState.historyOpen));
  }

  const toggleBtn = $('historyToggleBtn');
  if (toggleBtn) {
    toggleBtn.classList.toggle('active', appState.historyOpen);
    toggleBtn.setAttribute('aria-expanded', String(appState.historyOpen));
  }
  if ($('historyToggleLabel')) {
    $('historyToggleLabel').textContent = '历史';
  }
  $('liveTickerBtn')?.setAttribute('aria-expanded', String(appState.historyOpen));

  if (appState.historyOpen) {
    appState.unreadHistoryCount = 0;
    updateHistoryBadges();
    const stream = $('chatMessages');
    if (stream) {
      requestAnimationFrame(() => {
        stream.scrollTop = stream.scrollHeight;
      });
    }
  } else {
    updateHistoryBadges();
  }

  syncWeatherFx();
  ensureEnergyLoop();
  requestAnimationFrame(() => {
    refreshAsciiChrome();
    if (!appState.historyOpen && !isQueueDrawerOpen()) {
      syncHardwareWidgets();
    }
  });
}

$('historyToggleBtn')?.addEventListener('click', () => setHistoryOpen(!appState.historyOpen));
$('collapseHistoryBtn')?.addEventListener('click', () => setHistoryOpen(false));
// OPT-09: clicking the live strip ONLY toggles chat history (播报卡 pill opens the transcript card)
$('liveTickerBtn')?.addEventListener('click', () => setHistoryOpen(!appState.historyOpen));
$('liveStripTicker')?.addEventListener('click', () => setHistoryOpen(!appState.historyOpen));
$('liveStripTicker')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    setHistoryOpen(!appState.historyOpen);
  }
});

// --- 3-Mode Desktop & Web Window Controller ('normal' | 'mini' | 'slimbar') ---
// Top-edge slimbar docking is strictly a desktop (Electron) feature; web H5 stays normal/mini.
function isDesktopClient() {
  return Boolean(typeof window !== 'undefined' && window.chrisDesktop && window.chrisDesktop.isDesktop);
}

function applyWindowModeUI(mode) {
  let nextMode = mode === 'mini' || mode === 'slimbar' ? mode : 'normal';
  if ((nextMode === 'slimbar' || nextMode === 'mini') && !isDesktopClient()) {
    nextMode = 'normal';
  }
  appState.windowMode = nextMode;
  appState.isMini = nextMode === 'mini';
  appState.isSlimbar = nextMode === 'slimbar';

  document.body.classList.toggle('is-mini', appState.isMini);
  document.body.classList.toggle('is-slimbar', appState.isSlimbar);
  $('chassis')?.classList.toggle('is-mini', appState.isMini);
  $('chassis')?.classList.toggle('is-slimbar', appState.isSlimbar);

  const miniBtn = $('miniModeBtn');
  if (miniBtn) {
    miniBtn.textContent = appState.isMini ? 'FULL' : 'MINI';
    miniBtn.classList.toggle('accent', appState.isMini);
    miniBtn.title = appState.isMini ? '展开完整电台视图' : '切换紧凑迷你模式';
  }
  const slimBtn = $('slimbarModeBtn');
  if (slimBtn) {
    slimBtn.textContent = appState.isSlimbar ? 'FULL' : 'SLIM';
    slimBtn.classList.toggle('accent', appState.isSlimbar);
    slimBtn.title = appState.isSlimbar ? '展开完整电台视图' : '切换顶部吸顶超窄条 (540×38)';
  }

  if (!appState.isSlimbar) {
    setSlimbarExpanded(false, { syncNative: false });
  }
  syncCanvasSuspension();
  syncWeatherFx();
  syncSlimbarUI({ force: true });
  ensureEnergyLoop();

  if (!appState.isSlimbar) {
    requestAnimationFrame(() => {
      refreshAsciiChrome();
      syncHardwareWidgets();
      if (!appState.isMini) {
        coverMatrix?.resize?.();
        coverMatrix?.renderOnce?.();
        fmTuner?.resize?.();
        fmTuner?.redraw?.();
      }
    });
  } else {
    requestAnimationFrame(() => {
      slimbarTyper?.refreshScroll?.();
    });
  }
}

function applyMiniModeUI(enabled) {
  applyWindowModeUI(enabled ? 'mini' : 'normal');
}

async function setWindowMode(targetMode) {
  let next = targetMode === 'mini' || targetMode === 'slimbar' ? targetMode : 'normal';
  if ((next === 'slimbar' || next === 'mini') && !isDesktopClient()) {
    next = 'normal';
  }
  if (window.chrisDesktop && typeof window.chrisDesktop.setWindowMode === 'function') {
    try {
      const actual = await window.chrisDesktop.setWindowMode(next);
      applyWindowModeUI(actual || next);
      return;
    } catch {}
  } else if (next !== 'slimbar' && window.chrisDesktop && typeof window.chrisDesktop.setMiniMode === 'function') {
    try {
      const actualMini = await window.chrisDesktop.setMiniMode(next === 'mini');
      applyWindowModeUI(actualMini ? 'mini' : 'normal');
      return;
    } catch {}
  }
  applyWindowModeUI(next);
}

async function toggleMiniMode(target) {
  const wantMini = typeof target === 'boolean' ? target : !appState.isMini;
  await setWindowMode(wantMini ? 'mini' : 'normal');
}

function clearSlimbarCollapseTimer() {
  if (appState.slimbarCollapseTimer) {
    clearTimeout(appState.slimbarCollapseTimer);
    appState.slimbarCollapseTimer = null;
  }
}

function setSlimbarExpanded(expanded, { syncNative = true } = {}) {
  const want = Boolean(expanded && appState.isSlimbar && isDesktopClient());
  clearSlimbarCollapseTimer();
  const changed = appState.slimbarExpanded !== want;
  appState.slimbarExpanded = want;
  document.body.classList.toggle('is-slimbar-expanded', want);
  if (syncNative && changed && window.chrisDesktop && typeof window.chrisDesktop.setSlimbarExpanded === 'function') {
    window.chrisDesktop.setSlimbarExpanded(want).catch(() => {});
  }
}

function scheduleSlimbarCollapse(delayMs = 260) {
  clearSlimbarCollapseTimer();
  appState.slimbarCollapseTimer = setTimeout(() => {
    appState.slimbarCollapseTimer = null;
    if (!appState.isSlimbar) return;
    const input = $('slimbarChatInput');
    const drawer = $('slimbarDrawer');
    const activeEl = document.activeElement;
    const focusInsideDrawer = Boolean(activeEl && (activeEl === input || drawer?.contains(activeEl)));
    if (appState.slimbarHovering || appState.slimbarComposing || focusInsideDrawer) return;
    setSlimbarExpanded(false);
  }, delayMs);
}

$('miniModeBtn')?.addEventListener('click', () => setWindowMode(appState.isMini ? 'normal' : 'mini'));
$('slimbarModeBtn')?.addEventListener('click', () => setWindowMode(appState.isSlimbar ? 'normal' : 'slimbar'));
$('slimbarPlayBtn')?.addEventListener('click', () => $('playPauseBtn')?.click());
$('slimbarNextBtn')?.addEventListener('click', () => $('nextBtn')?.click());
$('slimbarExpandBtn')?.addEventListener('click', () => setWindowMode('normal'));
$('slimbarSpecialBtn')?.addEventListener('click', () => $('specialBtn')?.click());
$('slimbarRetuneBtn')?.addEventListener('click', () => $('retuneBtn')?.click());

$('slimbarShell')?.addEventListener('mouseenter', () => {
  if (!appState.isSlimbar) return;
  appState.slimbarHovering = true;
  clearSlimbarCollapseTimer();
  setSlimbarExpanded(true);
});

$('slimbarShell')?.addEventListener('mouseleave', () => {
  appState.slimbarHovering = false;
  if (!appState.isSlimbar) return;
  scheduleSlimbarCollapse(260);
});

$('slimbarDrawer')?.addEventListener('focusin', () => {
  if (!appState.isSlimbar) return;
  clearSlimbarCollapseTimer();
  setSlimbarExpanded(true);
});

$('slimbarDrawer')?.addEventListener('focusout', () => {
  if (!appState.isSlimbar) return;
  scheduleSlimbarCollapse(220);
});

$('slimbarChatInput')?.addEventListener('compositionstart', () => {
  appState.slimbarComposing = true;
});

$('slimbarChatInput')?.addEventListener('compositionend', () => {
  appState.slimbarComposing = false;
});

$('slimbarChatInput')?.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    $('slimbarChatInput')?.blur();
    appState.slimbarHovering = false;
    setSlimbarExpanded(false);
  }
});

$('slimbarChatForm')?.addEventListener('submit', (e) => {
  e.preventDefault();
  const input = $('slimbarChatInput');
  const text = String(input?.value || '').trim();
  if (!text) return;
  input.value = '';
  flashSlimbarStatus('电台热线已接通…', 2600);
  sendChat(text);
});

$('slimbarShell')?.addEventListener('dblclick', (e) => {
  if (e.target && typeof e.target.closest === 'function' && e.target.closest('button, input, form, .slimbar-controls, .slimbar-drawer')) {
    return;
  }
  setWindowMode('normal');
});

if (typeof ResizeObserver === 'function' && $('slimbarTicker')) {
  const slimbarResizeObserver = new ResizeObserver(() => {
    if (appState.isSlimbar) {
      slimbarTyper?.refreshScroll?.();
    }
  });
  slimbarResizeObserver.observe($('slimbarTicker'));
}

window.addEventListener('blur', () => {
  if (!appState.isSlimbar) return;
  appState.slimbarHovering = false;
  appState.slimbarComposing = false;
  if (document.activeElement === $('slimbarChatInput')) {
    $('slimbarChatInput')?.blur();
  }
  scheduleSlimbarCollapse(120);
});

// --- Browser Autoplay Unlock Helper (iOS Safari / WeChat / Public Live Safe) ---
const AUTOPLAY_UNLOCK_TICKER = '浏览器需要一次点击即可出声 · 点任意处立刻开播';
let autoplayUnlockCleanup = null;

function restoreTickerAfterUnlock() {
  if (isAnyVoicePlaying() || appState.stripFlashTimer) return;
  if (isPublicSharedMode() && appState.live) {
    updateLiveTicker(
      formatIdleLiveTickerText(appState.live.currentTrack || null, appState.live.status),
      appState.activeHost?.name,
      { preserveBase: true }
    );
    return;
  }
  if (appState.baseTickerText) {
    updateLiveTicker(appState.baseTickerText, appState.activeHost?.name, { preserveBase: false });
  }
}

function disarmAutoplayUnlock({ restoreTicker = false } = {}) {
  const wasArmed = Boolean(appState.autoplayUnlockArmed);
  appState.autoplayUnlockArmed = false;
  appState.pendingAutoplay = { music: false, dj: false };
  if (typeof autoplayUnlockCleanup === 'function') {
    try {
      autoplayUnlockCleanup();
    } catch {}
    autoplayUnlockCleanup = null;
  }
  if (wasArmed && !appState.sleepStopped) {
    setMusicLevel(isAnyVoicePlaying() ? getMusicDuckedVol() : getMusicTargetVol());
  }
  if (restoreTicker || (wasArmed && $('liveStripTicker')?.textContent?.trim() === AUTOPLAY_UNLOCK_TICKER)) {
    restoreTickerAfterUnlock();
  }
}

function armAutoplayUnlock({ music = false, dj = false } = {}) {
  if (appState.sleepStopped || appState.listenerMuted) return;
  if (music) appState.pendingAutoplay.music = true;
  if (dj) appState.pendingAutoplay.dj = true;
  if (appState.autoplayUnlockArmed) {
    renderStation();
    return;
  }
  appState.autoplayUnlockArmed = true;
  renderStation();
  updateLiveTicker(AUTOPLAY_UNLOCK_TICKER, undefined, { preserveBase: false });

  let unlockInFlight = false;
  let unlockInFlightTimer = null;
  let unlockAttemptSeq = 0;

  const clearUnlockInFlight = () => {
    unlockInFlight = false;
    if (unlockInFlightTimer) {
      clearTimeout(unlockInFlightTimer);
      unlockInFlightTimer = null;
    }
  };

  const removeUnlockListeners = () => {
    unlockAttemptSeq += 1;
    clearUnlockInFlight();
    window.removeEventListener('click', unlockHandler, true);
    window.removeEventListener('touchend', unlockHandler, true);
    window.removeEventListener('keydown', unlockHandler, true);
    if (typeof document !== 'undefined') {
      document.removeEventListener('WeixinJSBridgeReady', unlockHandler, false);
    }
  };

  autoplayUnlockCleanup = removeUnlockListeners;

  const finishIfResolved = (attemptSeq) => {
    if (attemptSeq !== unlockAttemptSeq) return;
    clearUnlockInFlight();
    if (!appState.pendingAutoplay.music && !appState.pendingAutoplay.dj) {
      disarmAutoplayUnlock({ restoreTicker: true });
    }
    if (!appState.sleepStopped) {
      setMusicLevel(isVoiceDuckHoldActive() ? getMusicDuckedVol() : getMusicTargetVol());
    }
    renderStation();
  };

  const unlockHandler = (ev) => {
    if (appState.sleepStopped) {
      disarmAutoplayUnlock({ restoreTicker: true });
      renderStation();
      return;
    }
    if (appState.listenerMuted) {
      disarmAutoplayUnlock({ restoreTicker: true });
      renderStation();
      return;
    }
    const target = ev && ev.target && typeof ev.target.closest === 'function' ? ev.target : null;
    if (target && target.closest('#listenerJoinModal')) {
      return;
    }
    if (unlockInFlight) return;

    resumeAudioGraph();

    const hitPlayToggle = Boolean(target && target.closest('#playPauseBtn'));
    const hitVoiceToggle = Boolean(target && target.closest('#bcVoicePlayBtn'));
    if (hitPlayToggle) {
      appState.pendingAutoplay.music = false;
    }
    if (hitVoiceToggle) {
      appState.pendingAutoplay.dj = false;
    }

    // Recover from missing/errored media element before attempting play()
    if (
      appState.pendingAutoplay.music &&
      isPublicSharedMode() &&
      appState.live?.status === 'playing' &&
      appState.live?.currentTrack?.id &&
      (!musicAudio.src || musicAudio.error || musicAudio.networkState === 3)
    ) {
      if (isLiveMixedStreamActive()) {
        const base = String(appState.live.streamUrl || '/api/live/stream.mp3').trim();
        const ep = Number(appState.live.streamEpoch) || 1;
        const sep = base.includes('?') ? '&' : '?';
        appState.liveStreamEpoch = ep;
        appState.liveStreamConnected = true;
        musicAudio.src = `${base}${sep}ep=${encodeURIComponent(ep)}&sid=${Date.now()}`;
      } else {
        musicAudio.src = `/api/music/stream/${encodeURIComponent(appState.live.currentTrack.id)}`;
      }
    }

    const wantMusic = Boolean(appState.pendingAutoplay.music && musicAudio.src && musicAudio.paused);
    const wantDj = Boolean(appState.pendingAutoplay.dj && appState.speechSession && ttsAudio.src && ttsAudio.paused);

    if (!wantMusic && !wantDj) {
      if (!appState.pendingAutoplay.music && !appState.pendingAutoplay.dj) {
        disarmAutoplayUnlock({ restoreTicker: !hitPlayToggle });
      } else if (!musicAudio.paused || !musicAudio.src) {
        appState.pendingAutoplay.music = false;
        if (!ttsAudio.paused || !ttsAudio.src) appState.pendingAutoplay.dj = false;
        if (!appState.pendingAutoplay.music && !appState.pendingAutoplay.dj) {
          disarmAutoplayUnlock({ restoreTicker: true });
        }
      }
      renderStation();
      return;
    }

    const myAttempt = ++unlockAttemptSeq;
    unlockInFlight = true;
    // Safety valve: never stay wedged in unlockInFlight if slow buffering delays play() Promise settlement
    unlockInFlightTimer = setTimeout(() => {
      if (myAttempt !== unlockAttemptSeq) return;
      unlockInFlightTimer = null;
      unlockInFlight = false;
    }, 3500);

    const tasks = [];

    if (wantMusic) {
      setStatus('正在接入同步直播…');
      setMusicLevel(isAnyVoicePlaying() || wantDj ? getMusicDuckedVol() : getMusicTargetVol());
      setMusicFade(1);
      if (isPublicSharedMode() && appState.live?.status === 'playing' && Number.isFinite(musicAudio.duration) && musicAudio.duration > 2) {
        const liveSec = computeLiveTargetSec(appState.live);
        const drift = Math.abs((musicAudio.currentTime || 0) - liveSec);
        if (drift > 1.5 && liveSec > 1 && liveSec < musicAudio.duration - 1 && isTimeSeekable(musicAudio, liveSec)) {
          try {
            musicAudio.playbackRate = 1;
            musicAudio.currentTime = liveSec;
          } catch {}
        }
      }
      tasks.push(
        Promise.resolve(musicAudio.play())
          .then(() => {
            appState.pendingAutoplay.music = false;
            if (isPublicSharedMode() && appState.live && !appState.listenerMuted) {
              applyLiveSnapshot(appState.live, { forceAudioSync: true });
              setStatus('已接入电台同步直播');
            }
          })
          .catch((err) => {
            if (err && err.name === 'NotAllowedError') {
              setStatus('请再轻点一次页面解锁浏览器声音');
            } else if (err && err.name !== 'AbortError') {
              setStatus('音频缓冲受阻，轻点页面重试');
            }
          })
      );
    }

    if (wantDj) {
      setVoiceLevel(getDjTargetVol());
      tasks.push(
        Promise.resolve(ttsAudio.play())
          .then(() => {
            appState.pendingAutoplay.dj = false;
            duckMusicSmooth();
          })
          .catch(() => {
            restoreMusicSmooth();
            setMusicLevel(currentMusicLevel());
          })
      );
    }

    Promise.all(tasks).finally(() => finishIfResolved(myAttempt));
  };

  window.addEventListener('click', unlockHandler, true);
  window.addEventListener('touchend', unlockHandler, true);
  window.addEventListener('keydown', unlockHandler, true);
  if (typeof document !== 'undefined') {
    document.addEventListener('WeixinJSBridgeReady', unlockHandler, false);
  }
  if (typeof window !== 'undefined' && window.WeixinJSBridge && typeof window.WeixinJSBridge.invoke === 'function') {
    try {
      window.WeixinJSBridge.invoke('getNetworkType', {}, () => {
        if (appState.autoplayUnlockArmed && !appState.listenerMuted && !appState.sleepStopped) {
          unlockHandler();
        }
      });
    } catch {}
  }
}

// --- Lock-Screen & OS Hardware Media Controls (`navigator.mediaSession`) ---
function buildMediaArtworkUrl(coverUrl) {
  const clean = String(coverUrl || '').trim();
  if (!clean) return '';
  const pathUrl =
    clean.startsWith('/api/cover') || clean.startsWith('data:')
      ? clean
      : `/api/cover?url=${encodeURIComponent(clean)}`;
  try {
    return typeof location !== 'undefined' && location.origin
      ? new URL(pathUrl, location.origin).href
      : pathUrl;
  } catch {
    return pathUrl;
  }
}

function updateMediaSessionMetadata(track) {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator) || !navigator.mediaSession) return;
  if (!track) {
    try {
      navigator.mediaSession.metadata = null;
    } catch {}
    return;
  }
  if (typeof MediaMetadata !== 'function') return;
  try {
    const artHref = buildMediaArtworkUrl(track.cover);
    const artwork = artHref ? [{ src: artHref, sizes: '512x512', type: 'image/jpeg' }] : [];
    navigator.mediaSession.metadata = new MediaMetadata({
      title: String(track.name || 'ChrisFM'),
      artist: String(track.artist || appState.activeHost?.name || 'ChrisFM'),
      album: String(track.album || appState.settings.radioName || 'ChrisFM'),
      artwork,
    });
  } catch {}
}

function updateMediaSessionPlaybackState() {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator) || !navigator.mediaSession) return;
  try {
    navigator.mediaSession.playbackState = isMusicPlaying()
      ? 'playing'
      : musicAudio.src
        ? 'paused'
        : 'none';
    const effDur = getEffectivePlaybackDurationSec();
    if (typeof navigator.mediaSession.setPositionState === 'function' && effDur > 0) {
      const pos = Math.max(0, Math.min(effDur, getEffectivePlaybackTimeSec()));
      navigator.mediaSession.setPositionState({
        duration: effDur,
        playbackRate: Number(musicAudio.playbackRate) || 1,
        position: pos,
      });
    }
  } catch {}
}

function syncMediaSessionHandlers() {
  if (
    typeof navigator === 'undefined' ||
    !('mediaSession' in navigator) ||
    !navigator.mediaSession ||
    typeof navigator.mediaSession.setActionHandler !== 'function'
  ) {
    return;
  }
  const setHandler = (action, fn) => {
    try {
      navigator.mediaSession.setActionHandler(action, fn);
    } catch {}
  };

  setHandler('play', () => {
    resumeAudioGraph();
    if (isPublicListener()) {
      appState.listenerMuted = false;
      if (appState.live) applyLiveSnapshot(appState.live, { forceAudioSync: true });
      renderStation();
      return;
    }
    if (isPublicSharedMode() && appState.access.canControl) {
      if (appState.live?.status === 'playing' && (appState.autoplayUnlockArmed || musicAudio.paused)) {
        disarmAutoplayUnlock({ restoreTicker: true });
        applyLiveSnapshot(appState.live, { forceAudioSync: true });
        renderStation();
        return;
      }
      sendAdminLiveControl('resume');
      return;
    }
    if (musicAudio.paused) $('playPauseBtn')?.click();
  });

  setHandler('pause', () => {
    if (isPublicListener()) {
      appState.listenerMuted = true;
      disarmAutoplayUnlock();
      if (isLiveMixedStreamActive() || (musicAudio.src && musicAudio.src.includes('/api/live/stream'))) {
        disconnectLiveMixedStream();
      } else if (!musicAudio.paused) {
        musicAudio.pause();
      }
      if (!ttsAudio.paused) ttsAudio.pause();
      stopDjSpeech({ restoreMusic: false });
      renderStation();
      return;
    }
    if (isPublicSharedMode() && appState.access.canControl) {
      sendAdminLiveControl('pause');
      return;
    }
    if (!musicAudio.paused) {
      musicAudio.pause();
      renderStation();
    }
  });

  if (isPublicListener()) {
    setHandler('nexttrack', null);
    setHandler('previoustrack', null);
    setHandler('seekto', null);
    setHandler('seekbackward', null);
    setHandler('seekforward', null);
  } else {
    setHandler('nexttrack', () => $('nextBtn')?.click());
    setHandler('previoustrack', () => $('prevBtn')?.click());
    setHandler('seekto', (details) => {
      if (!details || !Number.isFinite(details.seekTime)) return;
      const effDur = getEffectivePlaybackDurationSec();
      if (!effDur || !Number.isFinite(effDur)) return;
      const target = Math.max(0, Math.min(effDur, details.seekTime));
      if (isPublicSharedMode() && appState.access.canControl) {
        sendAdminLiveControl('seek', { seconds: target });
      }
      if (!isLiveMixedStreamActive()) {
        musicAudio.currentTime = target;
      }
      if ($('curTime')) $('curTime').textContent = fmtTimePad(target);
      appState.lyrics.activeIdx = -1;
      syncLyricsUI({ forceRebuild: true });
      syncWaveformUI();
      updateMediaSessionPlaybackState();
    });
    setHandler('seekbackward', (details) => seekByDelta(-(details?.seekOffset || 10)));
    setHandler('seekforward', (details) => seekByDelta(details?.seekOffset || 10));
  }
}

// --- Single Station State Writer (OPT-10: strictly one write site for station status) ---
const STATION_PHASE_COPY = {
  unlock: 'CLICK TO PLAY',
  speaking: 'DJ SPEAKING',
  tuning: 'TUNING…',
  playing: 'ON AIR',
  paused: 'PAUSED',
};

function syncPrevBtnState() {
  const hasHistory = isAdminPublicShared()
    ? Array.isArray(appState.live?.history) && appState.live.history.length > 0
    : appState.currentIndex > 0;
  const curPos = typeof getEffectivePlaybackTimeSec === 'function' ? getEffectivePlaybackTimeSec() : musicAudio.currentTime || 0;
  const disabled = !hasHistory && curPos <= 3;
  if ($('prevBtn')) $('prevBtn').disabled = disabled;
}

function renderStation() {
  const musicPlaying = isMusicPlaying();
  const voiceSpeaking = isAnyVoicePlaying() || isSlimbarTimedSpeechActive() || isMixedStreamSpeaking();
  const ttsPlaying = isTtsPlaying();

  let phase = 'paused';
  if (appState.autoplayUnlockArmed) phase = 'unlock';
  else if (voiceSpeaking) phase = 'speaking';
  else if (appState.startingStation || appState.transitioning || appState.hotlinePending) phase = 'tuning';
  else if (musicPlaying) phase = 'playing';

  document.body.dataset.music = musicPlaying ? 'playing' : 'paused';
  document.body.dataset.voice = voiceSpeaking ? 'speaking' : 'idle';
  document.body.dataset.phase = phase;
  document.body.classList.toggle('dj-speaking', voiceSpeaking);

  if ($('topStatusText')) {
    $('topStatusText').textContent = STATION_PHASE_COPY[phase] || 'PAUSED';
  }
  $('liveStripDot')?.classList.toggle('speaking', voiceSpeaking);
  $('seamOnAir')?.classList.toggle('is-voice-lit', voiceSpeaking);

  $('playIcon')?.classList.toggle('hidden', musicPlaying);
  $('pauseIcon')?.classList.toggle('hidden', !musicPlaying);

  const retuneBtn = $('retuneBtn');
  if (retuneBtn) {
    retuneBtn.disabled = Boolean(appState.startingStation);
    retuneBtn.textContent = appState.startingStation ? '↻ 调频中…' : '↻ 换台';
    retuneBtn.title = appState.startingStation ? '正在为你调频选歌' : '按当前频点重新选台';
  }
  const slimRetuneBtn = $('slimbarRetuneBtn');
  if (slimRetuneBtn) {
    slimRetuneBtn.disabled = Boolean(appState.startingStation);
    slimRetuneBtn.title = appState.startingStation ? '正在为你调频选歌' : '重新选台 / 换个频道';
  }
  if ($('slimbarRetuneLabel')) {
    $('slimbarRetuneLabel').textContent = appState.startingStation ? '↻ 调频中' : '↻ 换台';
  }
  if ($('slimbarSendBtn')) {
    $('slimbarSendBtn').disabled = Boolean(appState.hotlinePending);
  }

  const voiceLabel = ttsPlaying ? '暂停主播' : appState.speechSession ? '继续主播' : '重播本段';
  if ($('bcVoiceGlyph')) $('bcVoiceGlyph').textContent = ttsPlaying ? '❚❚' : '▶';
  if ($('bcVoicePlayLabel')) $('bcVoicePlayLabel').textContent = voiceLabel;
  if ($('bcVoicePlayBtn')) $('bcVoicePlayBtn').setAttribute('aria-label', voiceLabel);
  $('reopenCardBtn')?.setAttribute('aria-expanded', String(isBroadcastCardOpen()));

  weatherFx?.setPlaying?.(musicPlaying);
  weatherFx?.setSpeaking?.(voiceSpeaking);
  renderVoiceMeters(0, voiceSpeaking, { force: !voiceSpeaking });
  syncSlimbarUI();
  syncPrevBtnState();
  syncHardwareWidgets();
  updateMediaSessionPlaybackState();
}

// --- On-Demand ASCII Broadcast Transcript Card & Typewriter-Synced Playback ---
function splitIntoLines(text) {
  const raw = String(text || '').trim();
  if (!raw) return [''];
  const parts = raw.match(/[^。！？.!?\n]+[。！？.!?\n]?/g) || [raw];
  return parts.map((s) => s.trim()).filter(Boolean);
}

function destroyCardTyper() {
  if (cardTyper) {
    cardTyper.destroy();
    cardTyper = null;
  }
}

function buildGutterHtml(idx, isActive, reducedMotion) {
  const num = String(idx + 1).padStart(2, '0');
  const mark = isActive ? (reducedMotion ? '■' : '▸') : '';
  return `<span class="tr-gutter-mark">${mark}</span><span class="tr-gutter-num">${num}</span>`;
}

function buildFuturePlaceholder(text) {
  const len = Array.from(String(text || '').trim()).length;
  const count = Math.max(8, Math.min(48, Math.round(len * 0.85)));
  return '░'.repeat(count);
}

function renderBroadcastTranscript(
  parts,
  activeIdx,
  { allComplete = false, progress01 = 0, cursorState = 'typing', timedCps = 0 } = {}
) {
  destroyCardTyper();
  const container = $('djTranscript');
  if (!container) return;
  container.innerHTML = '';

  const rm = prefersReducedMotion();
  const safeParts = Array.isArray(parts) ? parts : [];
  let activeTextEl = null;
  let activeLineEl = null;

  safeParts.forEach((part, idx) => {
    const lineEl = document.createElement('div');
    const isPast = allComplete || idx < activeIdx;
    const isCurrent = !allComplete && idx === activeIdx;
    const stateClass = isPast ? 'past' : isCurrent ? 'current' : 'future';
    lineEl.className = `tr-line ${stateClass}`;
    lineEl.dataset.li = String(idx);

    const gutter = document.createElement('span');
    gutter.className = 'tr-gutter';
    gutter.setAttribute('aria-hidden', 'true');
    gutter.innerHTML = buildGutterHtml(idx, isCurrent, rm);

    const textEl = document.createElement('div');
    textEl.className = 'tr-line-text';
    if (isPast) {
      textEl.textContent = part.text || '';
    } else if (isCurrent) {
      activeTextEl = textEl;
      activeLineEl = lineEl;
    } else {
      textEl.textContent = rm ? part.text || '' : buildFuturePlaceholder(part.text);
    }

    lineEl.appendChild(gutter);
    lineEl.appendChild(textEl);
    container.appendChild(lineEl);
  });

  if (activeTextEl && safeParts[activeIdx]) {
    const activeText = safeParts[activeIdx].text || '';
    cardTyper = createAsciiTyper(activeTextEl, 'card');
    if (cardTyper) {
      if (timedCps > 0) {
        cardTyper.startTimed(activeText, timedCps, { decode: true });
      } else {
        cardTyper.setText(activeText);
        cardTyper.setProgress(progress01);
        cardTyper.setCursorState(cursorState);
      }
    } else {
      activeTextEl.textContent = activeText;
    }
    if (activeLineEl && isBroadcastCardOpen()) {
      activeLineEl.scrollIntoView({ block: 'nearest', behavior: rm ? 'auto' : 'smooth' });
    }
  }
}

function syncBroadcastTranscriptCard() {
  const bc = appState.activeBroadcast;
  if (!bc) return;
  const session = appState.speechSession;
  if (session) {
    session.cardPartIndex = session.partIndex;
    const cState = session.paused || session.gapTimer ? 'pause' : session.maxPartProg >= 1 ? 'done' : 'typing';
    renderBroadcastTranscript(session.parts, session.partIndex, {
      allComplete: false,
      progress01: session.maxPartProg || 0,
      cursorState: cState,
    });
    if ($('bcVoiceTime')) {
      const curT = Number.isFinite(ttsAudio.currentTime) ? ttsAudio.currentTime : 0;
      const elapsed = session.elapsedBeforePart + curT;
      const totalEst = Math.max(elapsed, getSessionTotalDuration(session));
      $('bcVoiceTime').textContent = `${fmtTimePad(elapsed)} / ${fmtTimePad(totalEst)}`;
    }
  } else {
    renderBroadcastTranscript(bc.parts, bc.parts.length, { allComplete: true });
    if ($('bcVoiceTime')) {
      if (Number.isFinite(bc.totalDurationSec) && bc.totalDurationSec > 0) {
        const totalTxt = fmtTimePad(bc.totalDurationSec);
        $('bcVoiceTime').textContent = `${totalTxt} / ${totalTxt}`;
      } else {
        $('bcVoiceTime').textContent = '00:00';
      }
    }
  }
}

function formatSegmentBadge(segmentType) {
  const clean = String(segmentType || '').trim().toLowerCase();
  if (!clean || clean === 'silence') return '';
  const map = {
    cold_open: '开场',
    bridge: '串场',
    quick_touch: '轻报幕',
    station_id: '台呼',
    hourly: '整点',
    call_in: '热线',
  };
  return map[clean] || '串场';
}

function updateBroadcastMeta() {
  let fallbackHeadline = '深夜微醺';
  const sched = appState.schedule;
  if (sched && Array.isArray(sched.slots) && sched.currentSlotId) {
    const matchedSlot = sched.slots.find((s) => s.id === sched.currentSlotId);
    if (matchedSlot && matchedSlot.title) fallbackHeadline = matchedSlot.title;
  } else {
    const h = new Date().getHours();
    if (h >= 6 && h < 10) fallbackHeadline = '清晨唤醒';
    else if (h >= 10 && h < 13) fallbackHeadline = '上午专注';
    else if (h >= 13 && h < 18) fallbackHeadline = '午后松弛';
    else if (h >= 18 && h < 22) fallbackHeadline = '傍晚时分';
  }

  const hostName = appState.activeBroadcast?.hostName || appState.activeHost?.name || '何安';
  const customTitle = String(appState.activeBroadcast?.segmentTitle || '').trim();

  if ($('bcHeadline')) $('bcHeadline').textContent = customTitle || fallbackHeadline;
  if ($('bcSubline')) $('bcSubline').textContent = hostName;

  const badgeEl = $('bcSegmentBadge');
  if (badgeEl) {
    const badgeLabel = formatSegmentBadge(appState.activeBroadcast?.segmentType) || '串场';
    badgeEl.textContent = badgeLabel;
    badgeEl.classList.remove('hidden');
  }
}

function openBroadcastCard() {
  if (!appState.activeBroadcast) return;
  const overlay = $('broadcastOverlay');
  if (!overlay) return;
  if (overlay.classList.contains('hidden') && document.activeElement && document.activeElement !== document.body) {
    modalOpeners.set('broadcastOverlay', document.activeElement);
  }
  updateBroadcastMeta();
  overlay.classList.remove('hidden');
  syncBroadcastTranscriptCard();
  renderVoiceMeters(isTtsPlaying() && audioGraph ? audioGraph.getVoiceEnergy() : 0, isAnyVoicePlaying(), { force: true });
  renderStation();
  requestAnimationFrame(() => {
    const card = $('broadcastCard');
    if (card && typeof card.focus === 'function') {
      card.focus({ preventScroll: true });
    }
  });
}

function closeBroadcastCard() {
  const overlay = $('broadcastOverlay');
  if (!overlay || overlay.classList.contains('hidden')) return;
  overlay.classList.add('hidden');
  destroyCardTyper();
  if (appState.speechSession) {
    appState.speechSession.cardPartIndex = -1;
  }
  if (appState.activeBroadcast) {
    $('reopenCardBtn')?.classList.remove('hidden');
  }
  renderStation();
  const opener = modalOpeners.get('broadcastOverlay');
  modalOpeners.delete('broadcastOverlay');
  if (opener && opener.isConnected && typeof opener.focus === 'function' && !opener.closest('.hidden')) {
    opener.focus();
  }
}

function stopDjSpeech({ restoreMusic = true, revealText = true } = {}) {
  speechSeq += 1;
  const hadSession = Boolean(appState.speechSession);
  if (appState.speechSession?.gapTimer) {
    clearTimeout(appState.speechSession.gapTimer);
  }
  appState.speechSession = null;
  ttsAudio.ontimeupdate = null;
  ttsAudio.onended = null;
  ttsAudio.onerror = null;
  if (!ttsAudio.paused) {
    ttsAudio.pause();
  }
  destroyCardTyper();
  if (revealText && hadSession && appState.activeBroadcast?.text) {
    appState.baseTickerText = String(appState.activeBroadcast.text).replace(/\s+/g, ' ').trim();
  }
  if (!appState.stripFlashTimer) {
    if (revealText) {
      const staticText = appState.baseTickerText;
      if (staticText && (hadSession || (stripTyper && stripTyper.text !== staticText))) {
        setTyperStatic(stripTyper, $('liveStripTicker'), staticText);
        if (appState.isSlimbar) {
          setTyperStatic(slimbarTyper, $('slimbarTicker'), staticText);
        }
      } else {
        stripTyper?.revealAll();
        stripTyper?.setCursorState('idle');
        slimbarTyper?.revealAll();
        slimbarTyper?.setCursorState('idle');
      }
    } else {
      stripTyper?.setCursorState('idle');
      slimbarTyper?.setCursorState('idle');
    }
  }
  renderVoiceMeters(0, false, { force: true });
  clearSlimbarRestoreTimer();
  appState.slimbarTimedSpeech = null;
  appState.lastSlimbarSpeechPart = '';
  if (restoreMusic) {
    restoreMusicSmooth();
  }
  renderStation();
  syncSlimbarUI({ force: true });
}

function isFeatureStartBroadcastActive() {
  const bc = appState.activeBroadcast;
  if (!bc) return false;
  const isStart = Boolean(bc.isFeatureStart || bc.segmentType === 'feature_start');
  return isStart && (isAnyVoicePlaying() || Boolean(appState.speechSession));
}

function isStaleStationBridgeType(segmentType) {
  const st = String(segmentType || '').trim().toLowerCase();
  return !st || st === 'bridge' || st === 'station_bridge' || st === 'segue' || st === 'hourly';
}

function maybeConsumePendingManualIntro({ maxElapsedSec = 20 } = {}) {
  if (appState.sleepStopped || isFrontendQuietActive() || isPublicSharedMode()) return false;
  if (isFeatureStartBroadcastActive()) return false;
  const key = appState.pendingManualIntroKey;
  if (!key || isAnyVoicePlaying()) return false;
  const curTrack = appState.currentIndex >= 0 ? appState.queue[appState.currentIndex] : null;
  if (!curTrack || String(curTrack.id) !== String(appState.pendingManualIntroTrackId)) {
    appState.pendingManualIntroKey = '';
    appState.pendingManualIntroTrackId = '';
    return false;
  }
  const bridge = appState.bridges[key];
  if (!bridge) return false;
  if (curTrack.featureId && !bridge.featureId && bridge.kind !== 'feature_chapter') {
    appState.pendingManualIntroKey = '';
    appState.pendingManualIntroTrackId = '';
    return false;
  }
  if (appState.triggeredSegues.has(key) || (musicAudio.currentTime || 0) >= maxElapsedSec) {
    appState.pendingManualIntroKey = '';
    appState.pendingManualIntroTrackId = '';
    return false;
  }
  appState.triggeredSegues.add(key);
  appState.pendingManualIntroKey = '';
  appState.pendingManualIntroTrackId = '';
  const isSilence =
    bridge.segmentType === 'silence' ||
    (!(bridge.parts && bridge.parts.length) && !String(bridge.say || '').trim()) ||
    !isHostMatchingCurrentSettings(bridge.hostId);
  reportBridgeAired(bridge, key, { silent: isSilence });
  if (!isSilence) {
    playDjParts(bridge.parts, {
      text: bridge.say,
      ttsUrl: bridge.ttsUrl,
      hostId: bridge.hostId,
      hostName: bridge.hostName,
      segmentTitle: bridge.segmentTitle || '',
      segmentType: bridge.segmentType || 'bridge',
      openOverlay: false,
    });
  }
  pruneSessionMemory();
  return true;
}

function finishDjSpeech({ markComplete = false } = {}) {
  const finishedSession = appState.speechSession;
  if (finishedSession?.gapTimer) {
    clearTimeout(finishedSession.gapTimer);
  }
  if (finishedSession && !finishedSession.midpointFired && typeof finishedSession.meta?.onMidpoint === 'function') {
    finishedSession.midpointFired = true;
    try {
      finishedSession.meta.onMidpoint();
    } catch {}
  }
  appState.speechSession = null;
  ttsAudio.ontimeupdate = null;
  ttsAudio.onended = null;
  ttsAudio.onerror = null;

  if (markComplete) {
    if (!appState.stripFlashTimer) {
      stripTyper?.revealAll();
      stripTyper?.setCursorState('done');
      slimbarTyper?.revealAll();
      slimbarTyper?.setCursorState('done');
    }

    if (appState.activeBroadcast && finishedSession) {
      appState.activeBroadcast.totalDurationSec = finishedSession.elapsedBeforePart;
    }
    if (isBroadcastCardOpen() && appState.activeBroadcast) {
      renderBroadcastTranscript(appState.activeBroadcast.parts, appState.activeBroadcast.parts.length, {
        allComplete: true,
      });
      if ($('bcVoiceTime') && appState.activeBroadcast.totalDurationSec > 0) {
        const totalTxt = fmtTimePad(appState.activeBroadcast.totalDurationSec);
        $('bcVoiceTime').textContent = `${totalTxt} / ${totalTxt}`;
      }
    } else {
      destroyCardTyper();
    }
  } else {
    if (!appState.stripFlashTimer) {
      stripTyper?.revealAll();
      stripTyper?.setCursorState('idle');
      slimbarTyper?.revealAll();
      slimbarTyper?.setCursorState('idle');
    }
    destroyCardTyper();
  }

  renderVoiceMeters(0, false, { force: true });
  restoreMusicSmooth();
  renderStation();
  renderMessages();
  if (markComplete && appState.isSlimbar) {
    scheduleSlimbarRestoreToSong(550);
  } else {
    clearSlimbarRestoreTimer();
    appState.lastSlimbarSpeechPart = '';
    syncSlimbarUI({ force: true });
  }
  if (markComplete && appState.pendingManualIntroKey) {
    maybeConsumePendingManualIntro();
  }
}

function normalizeDjParts(rawParts, fallbackText, fallbackUrl) {
  if (Array.isArray(rawParts) && rawParts.length) {
    const cleaned = rawParts
      .map((p) => ({
        text: String(p?.text || '').trim(),
        ttsUrl: String(p?.ttsUrl || '').trim(),
      }))
      .filter((p) => p.text);
    if (cleaned.length) return cleaned;
  }
  const cleanText = String(fallbackText || '').trim();
  if (!cleanText) return [];
  if (fallbackUrl) {
    return [{ text: cleanText, ttsUrl: String(fallbackUrl).trim() }];
  }
  return splitIntoLines(cleanText).map((line) => ({ text: line, ttsUrl: '' }));
}

function playDjParts(rawParts, meta = {}) {
  if (appState.sleepStopped) return;
  const segmentType = String(meta.segmentType || '').trim().toLowerCase();
  const isFeatureNarration = Boolean(
    meta.isFeatureStart ||
      meta.featureId ||
      meta.kind === 'feature_chapter' ||
      segmentType === 'feature_start' ||
      segmentType === 'feature_chapter' ||
      segmentType === 'feature_outro'
  );
  const curTrack = appState.currentIndex >= 0 ? appState.queue[appState.currentIndex] : null;
  const activeFeat = programClientHooks?.getActiveFeature?.();
  const inActiveFeatureContext = Boolean(
    isFeatureStartBroadcastActive() ||
      (activeFeat && activeFeat.id && activeFeat.status !== 'idle' && curTrack?.featureId)
  );
  if (inActiveFeatureContext && !isFeatureNarration && isStaleStationBridgeType(segmentType) && !meta.isReplay) {
    if (typeof meta.onMidpoint === 'function') {
      try {
        meta.onMidpoint();
      } catch {}
    }
    return;
  }
  const parts = normalizeDjParts(rawParts, meta.text || meta.say, meta.ttsUrl);
  if (!parts.length || segmentType === 'silence') {
    if (typeof meta.onMidpoint === 'function') {
      try {
        meta.onMidpoint();
      } catch {}
    }
    return;
  }

  stopCallerAudio();
  stopVoicePreview({ restoreMusic: false });
  stopDjSpeech({ restoreMusic: false, revealText: false });

  const matchedHost = resolveHostById(meta.hostId);
  const hostId = meta.hostId || matchedHost?.id || appState.activeHost?.id || 'hean';
  const hostName = meta.hostName || matchedHost?.name || appState.activeHost?.name || '何安';
  if (!meta.isReplay && isHostMatchingCurrentSettings(hostId)) {
    setActiveHost({ id: hostId, name: hostName });
  }

  const fullText = parts.map((p) => p.text).join(' ');
  const segmentTitle = String(meta.segmentTitle || '').trim();
  if (!meta.isReplay) {
    appState.lastSpokenBroadcastText = normalizeBroadcastCompareText(fullText);
    appState.lastSpokenBroadcastAt = Date.now();
    if (meta.broadcastId) {
      appState.lastSpokenBroadcastId = String(meta.broadcastId);
    }
  }
  appState.activeBroadcast = {
    id: meta.broadcastId ? String(meta.broadcastId) : '',
    parts,
    text: fullText,
    hostId,
    hostName,
    voiceLabel: meta.voiceLabel || meta.voice || hostName,
    segmentTitle,
    segmentType,
    isFeatureStart: Boolean(meta.isFeatureStart || segmentType === 'feature_start'),
    featureId: meta.featureId ? String(meta.featureId) : '',
    totalDurationSec: 0,
  };

  updateBroadcastMeta();
  renderVoiceMeters(0, false, { force: true });
  $('reopenCardBtn')?.classList.remove('hidden');

  const hasAnyAudio = parts.some((p) => Boolean(p.ttsUrl));
  if (!hasAnyAudio || !appState.settings.ttsEnabled || appState.listenerMuted) {
    updateLiveTicker(fullText, hostName, {
      preserveBase: true,
      timedCps: appState.listenerMuted ? 0 : window.ChrisAsciiType?.DEFAULT_TIMED_CPS || 6.45,
    });
    if ($('bcVoiceTime')) $('bcVoiceTime').textContent = '00:00';
    if (meta.openOverlay) {
      openBroadcastCard();
    } else {
      pulseBroadcastCardPill();
      if (isBroadcastCardOpen()) {
        renderBroadcastTranscript(parts, parts.length, { allComplete: true });
      }
    }
    if (typeof meta.onMidpoint === 'function') {
      const noAudioSeq = speechSeq;
      setTimeout(() => {
        if (noAudioSeq !== speechSeq || appState.sleepStopped) return;
        try {
          meta.onMidpoint();
        } catch {}
      }, 600);
    }
    restoreMusicSmooth();
    renderStation();
    return;
  }

  const partDurations = parts.map((p) => estimatePartDurationSec(p.text));
  const mySeq = ++speechSeq;
  const session = {
    seq: mySeq,
    parts,
    partIndex: 0,
    cardPartIndex: -1,
    partDurations,
    partStartedAt: 0,
    maxPartProg: 0,
    paused: false,
    elapsedBeforePart: 0,
    gapTimer: null,
    midpointFired: false,
    meta,
  };
  appState.speechSession = session;

  if ($('bcVoiceTime')) {
    $('bcVoiceTime').textContent = `00:00 / ${fmtTimePad(getSessionTotalDuration(session))}`;
  }
  if (meta.openOverlay) {
    openBroadcastCard();
  } else {
    pulseBroadcastCardPill();
  }

  // Do NOT duck music upfront before voice actually starts playing (P2 invariant)
  renderStation();

  function advanceAfterPart(idx, partDuration) {
    if (mySeq !== speechSeq) return;
    const realDur = Number.isFinite(partDuration) && partDuration > 0 ? partDuration : session.partDurations[idx] || 0;
    session.partDurations[idx] = realDur;
    session.elapsedBeforePart += realDur;
    session.maxPartProg = 1;

    if (!appState.stripFlashTimer) {
      stripTyper?.revealAll();
      slimbarTyper?.revealAll();
    }
    if (isBroadcastCardOpen() && cardTyper && session.cardPartIndex === idx) {
      cardTyper.revealAll();
    }

    if (idx + 1 < parts.length) {
      session.partIndex = idx + 1;
      if (!appState.stripFlashTimer) {
        stripTyper?.setCursorState('pause');
        slimbarTyper?.setCursorState('pause');
      }
      cardTyper?.setCursorState('pause');
      session.gapTimer = setTimeout(() => {
        session.gapTimer = null;
        if (mySeq !== speechSeq || session.paused) return;
        playPart(idx + 1);
      }, BREATHING_GAP_MS);
    } else {
      finishDjSpeech({ markComplete: true });
    }
  }

  function playPart(idx) {
    if (mySeq !== speechSeq) return;
    if (idx >= parts.length) {
      finishDjSpeech({ markComplete: true });
      return;
    }

    session.partIndex = idx;
    session.maxPartProg = 0;
    session.partStartedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const part = parts[idx];

    // Lock 05 ON-AIR for live DJ broadcast & kick off smooth character-by-character typing immediately
    if (appState.stripFlashTimer && !appState.stripUndoFn && !appState.stripActionFn) {
      clearStripFlash({ restore: false });
    }
    updateLiveTicker(part.text, hostName, { preserveBase: true, liveType: true });
    if (appState.isSlimbar) {
      syncSlimbarUI();
    }
    ensureEnergyLoop();

    if (isBroadcastCardOpen()) {
      syncBroadcastTranscriptCard();
    }

    if (!part.ttsUrl) {
      advanceAfterPart(idx, 0);
      return;
    }

    resumeAudioGraph();
    setVoiceLevel(getDjTargetVol());
    session.loadingPart = true;
    ttsAudio.src = part.ttsUrl;

    let partSettled = false;
    const settleOnce = (dur) => {
      if (partSettled) return;
      partSettled = true;
      session.loadingPart = false;
      ttsAudio.onended = null;
      ttsAudio.onerror = null;
      advanceAfterPart(idx, dur);
    };

    ttsAudio.ontimeupdate = () => {
      if (mySeq !== speechSeq) return;
      syncSpeechTypewritersTick();
    };

    ttsAudio.onended = () => settleOnce(ttsAudio.duration || 0);
    ttsAudio.onerror = () => settleOnce(0);

    ttsAudio
      .play()
      .then(() => {
        if (mySeq !== speechSeq) return;
        session.loadingPart = false;
        session.partStartedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
        duckMusicSmooth();
        renderStation();
        renderMessages();
      })
      .catch((err) => {
        if (mySeq !== speechSeq) return;
        session.loadingPart = false;
        if (err && err.name === 'NotAllowedError') {
          armAutoplayUnlock({ dj: true });
          if (!appState.stripFlashTimer) {
            stripTyper?.revealAll();
            stripTyper?.setCursorState('idle');
            slimbarTyper?.revealAll();
            slimbarTyper?.setCursorState('idle');
          }
          restoreMusicSmooth();
          setMusicLevel(currentMusicLevel());
          renderStation();
        } else {
          settleOnce(0);
        }
      });
  }

  session.playPart = playPart;
  playPart(0);
}

function playDjFromObj(djObj, extraMeta = {}) {
  if (!djObj) return;
  const incomingType = String(djObj.segmentType || extraMeta.segmentType || 'bridge').trim().toLowerCase();
  const isFeatureNarration = Boolean(
    djObj.isFeatureStart ||
      extraMeta.isFeatureStart ||
      djObj.featureId ||
      extraMeta.featureId ||
      djObj.kind === 'feature_chapter' ||
      extraMeta.kind === 'feature_chapter' ||
      incomingType === 'feature_start' ||
      incomingType === 'feature_chapter' ||
      incomingType === 'feature_outro'
  );
  const curTrack = appState.currentIndex >= 0 ? appState.queue[appState.currentIndex] : null;
  const activeFeat = programClientHooks?.getActiveFeature?.();
  const inActiveFeatureContext = Boolean(
    isFeatureStartBroadcastActive() ||
      (activeFeat && activeFeat.id && activeFeat.status !== 'idle' && curTrack?.featureId)
  );
  if (inActiveFeatureContext && !isFeatureNarration && isStaleStationBridgeType(incomingType) && !extraMeta.isReplay) {
    if (typeof extraMeta.onMidpoint === 'function') {
      try {
        extraMeta.onMidpoint();
      } catch {}
    }
    return;
  }
  const parts = normalizeDjParts(djObj.parts, djObj.say || djObj.text, djObj.ttsUrl);
  if (!parts.length || djObj.segmentType === 'silence') {
    if (typeof extraMeta.onMidpoint === 'function') {
      try {
        extraMeta.onMidpoint();
      } catch {}
    }
    return;
  }
  playDjParts(parts, {
    text: djObj.say || djObj.text,
    ttsUrl: djObj.ttsUrl,
    voiceLabel: djObj.voice,
    hostId: djObj.hostId || extraMeta.hostId,
    hostName: djObj.hostName || extraMeta.hostName,
    segmentTitle: djObj.segmentTitle || extraMeta.segmentTitle || '',
    segmentType: djObj.segmentType || extraMeta.segmentType || 'bridge',
    isFeatureStart: Boolean(djObj.isFeatureStart || extraMeta.isFeatureStart || incomingType === 'feature_start'),
    featureId: djObj.featureId || extraMeta.featureId || '',
    kind: djObj.kind || extraMeta.kind || '',
    openOverlay: Boolean(extraMeta.openOverlay),
    onMidpoint: extraMeta.onMidpoint,
  });
}

function playDjVoice(ttsUrl, text, voiceLabel, opts = {}) {
  playDjParts(
    [{ text: String(text || '').trim(), ttsUrl: ttsUrl || '' }],
    {
      ...opts,
      text,
      ttsUrl,
      voiceLabel,
    }
  );
}

ttsAudio.addEventListener('playing', () => {
  if (!appState.sleepStopped) {
    duckMusicSmooth();
  }
});

ttsAudio.addEventListener('pause', () => {
  if (!ttsAudio.ended && !isVoiceDuckHoldActive() && !appState.previewState.loading) {
    restoreMusicSmooth();
    renderStation();
  }
});

$('closeBroadcastBtn')?.addEventListener('click', closeBroadcastCard);
$('broadcastOverlay')?.addEventListener('click', (e) => {
  if (e.target === $('broadcastOverlay')) closeBroadcastCard();
});
$('reopenCardBtn')?.addEventListener('click', () => {
  if (isBroadcastCardOpen()) closeBroadcastCard();
  else openBroadcastCard();
});

$('bcVoicePlayBtn')?.addEventListener('click', () => {
  const session = appState.speechSession;
  if (session) {
    if (isTtsPlaying()) {
      session.paused = true;
      if (session.gapTimer) {
        clearTimeout(session.gapTimer);
        session.gapTimer = null;
      }
      if (!ttsAudio.paused) ttsAudio.pause();
      if (!appState.stripFlashTimer) stripTyper?.setCursorState('pause');
      cardTyper?.setCursorState('pause');
      renderVoiceMeters(0, false, { force: true });
      restoreMusicSmooth();
      renderStation();
      renderMessages();
    } else {
      stopVoicePreview({ restoreMusic: false });
      session.paused = false;
      resumeAudioGraph();
      setVoiceLevel(getDjTargetVol());
      if (!appState.stripFlashTimer) stripTyper?.setCursorState('typing');
      cardTyper?.setCursorState('typing');
      if (ttsAudio.src && !ttsAudio.ended) {
        ttsAudio
          .play()
          .then(() => {
            duckMusicSmooth();
            renderStation();
            renderMessages();
          })
          .catch(() => finishDjSpeech({ markComplete: false }));
      } else if (typeof session.playPart === 'function') {
        session.playPart(session.partIndex);
      }
    }
    return;
  }

  if (appState.activeBroadcast) {
    playDjParts(appState.activeBroadcast.parts, {
      ...appState.activeBroadcast,
      openOverlay: true,
    });
  }
});

// --- Favorites, Queue Strip, Mobile Peek & Drawer (OPT-08, OPT-20) ---
function isFav(trackId) {
  return appState.favs.some((f) => String(f.id) === String(trackId));
}

function updateFavBtn() {
  const track = appState.currentIndex >= 0 ? appState.queue[appState.currentIndex] : null;
  const faved = Boolean(track && isFav(track.id));
  const btn = $('favBtn');
  if (btn) {
    btn.classList.toggle('faved', faved);
    btn.classList.toggle('is-fav', faved);
    btn.setAttribute('aria-pressed', String(faved));
    btn.title = faved ? '取消收藏当前曲目' : '收藏当前曲目';
  }
  if ($('favGlyph')) {
    $('favGlyph').textContent = faved ? '♥' : '♡';
  }
}

function renderTrackBadges(track) {
  if (!track) return '';
  const badges = [];
  if (track.origin === 'feature_hotline' && track.featureLabel) {
    badges.push(`<span class="track-feature-badge">${escapeHtml(track.featureLabel)}</span>`);
  } else if (track.origin === 'hotline' && track.requester) {
    badges.push(`<span class="track-hotline-badge">热线·${escapeHtml(track.requester)}</span>`);
  }
  if (track.isDiscovery || track.source === 'discovery') {
    badges.push('<span class="track-new-badge" aria-label="歌单外新发现">NEW</span>');
  }
  return badges.join('');
}

function getQueueIds() {
  return appState.queue.slice(Math.max(0, appState.currentIndex)).map((t) => t.id).filter(Boolean);
}

function appendUpcomingUnique(tracks) {
  const incoming = Array.isArray(tracks) ? tracks : [];
  if (!incoming.length) return [];
  const existing = new Set(appState.queue.slice(Math.max(0, appState.currentIndex)).map((t) => String(t.id)));
  const fresh = incoming.filter((t) => t && t.id && !existing.has(String(t.id)));
  if (!fresh.length) return [];
  appState.queue.push(...fresh);
  renderQueue();
  requestPreload(fresh.slice(0, 3));
  requestBridges(appState.queue, Math.max(0, appState.currentIndex));
  prefetchNextTrackLyrics(appState.currentIndex >= 0 ? appState.currentIndex + 1 : 0);
  return fresh;
}

function playOrJumpTrack(track) {
  if (isPublicListener()) return;
  if (!track || !track.id) return;
  clearSleepStop({ syncServer: true });
  const existingIdx = appState.queue.findIndex((q) => String(q.id) === String(track.id));
  if (isAdminPublicShared()) {
    if (existingIdx === 0 && appState.currentIndex === 0) {
      sendAdminLiveControl('seek', { seconds: 0 });
      return;
    }
    if (existingIdx > 0) {
      const liveIdx = appState.currentIndex === 0 ? existingIdx - 1 : existingIdx;
      if (liveIdx >= 0) {
        sendAdminLiveControl('jump', { index: liveIdx });
        return;
      }
    }
    sendAdminLiveControl('sync', { tracks: [track], replaceCurrent: true, preserveHotlines: true });
    return;
  }
  if (existingIdx >= 0) {
    transitionToTrack(existingIdx);
  } else {
    enqueueAndPlay([track], true);
  }
}

function renderQueuePeek() {
  const peek = $('queuePeek');
  if (!peek) return;
  const drawerOpen = $('queueDrawer') && !$('queueDrawer').classList.contains('hidden');
  const start = appState.currentIndex >= 0 ? appState.currentIndex + 1 : 0;
  const upcoming = appState.queue.slice(start, start + 3);
  if (drawerOpen || !upcoming.length) {
    peek.classList.add('hidden');
    peek.innerHTML = '';
    return;
  }
  const readOnly = isPublicListener();
  peek.classList.remove('hidden');
  peek.innerHTML = upcoming
    .map(
      (t, offset) => `
      <li>
        <button type="button" class="queue-peek-item" data-peek-idx="${start + offset}"${readOnly ? ' tabindex="-1" aria-disabled="true"' : ''}>
          <span class="queue-peek-left">
            <span class="q-idx">${String(start + offset + 1).padStart(2, '0')}</span>
            <span class="queue-peek-name">${escapeHtml(t.name)}${renderTrackBadges(t)}</span>
          </span>
          <span class="q-leader" aria-hidden="true"></span>
          <span class="queue-peek-artist">${escapeHtml(t.artist || '')}</span>
        </button>
      </li>`
    )
    .join('');
  peek.querySelectorAll('[data-peek-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (isPublicListener()) {
        setStatus('观众模式暂不可切歌，发热线点歌不插队');
        return;
      }
      const idx = Number(btn.dataset.peekIdx);
      if (isPublicSharedMode() && appState.access.canControl) {
        const liveIdx = appState.currentIndex === 0 ? idx - 1 : idx;
        if (liveIdx >= 0) sendAdminLiveControl('jump', { index: liveIdx });
        return;
      }
      transitionToTrack(idx);
    });
  });
}

function renderQueue() {
  const isFavMode = appState.drawerMode === 'fav';
  const list = isFavMode ? appState.favs : appState.queue;
  if ($('queueCount')) $('queueCount').textContent = String(appState.queue.length);
  asciiChrome?.setRuleMeta?.('#queueSectionRule', {
    right: appState.activePlaylistSession?.active ? 'PLAYLIST' : 'UP NEXT',
  });

  if ($('queueStripSummary')) {
    const nextIdx = appState.currentIndex >= 0 ? appState.currentIndex + 1 : 0;
    const nextTrack = nextIdx < appState.queue.length ? appState.queue[nextIdx] : null;
    if (nextTrack) {
      $('queueStripSummary').textContent = `队列 · 下一首：${nextTrack.name}${nextTrack.artist ? ` — ${nextTrack.artist}` : ''}`;
    } else if (appState.queue.length > 0) {
      $('queueStripSummary').textContent = '队列 · 即将自动续播';
    } else {
      $('queueStripSummary').textContent = '队列 · 等待调频';
    }
  }

  document.querySelectorAll('[data-drawer-tab]').forEach((btn) => {
    const active = btn.dataset.drawerTab === appState.drawerMode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  if ($('queueEmpty')) {
    $('queueEmpty').textContent = isFavMode
      ? '还没有收藏曲目，点击播放器上的 ♡ 即可收藏'
      : '队列为空，点击「↻ 换台」或跟主播说一句想听什么';
    $('queueEmpty').classList.toggle('hidden', list.length > 0);
  }

  const curTrack = appState.currentIndex >= 0 ? appState.queue[appState.currentIndex] : null;
  const readOnlyQueue = isPublicListener();
  if ($('queueList')) {
    $('queueList').innerHTML = list
      .map((t, idx) => {
        const isCurrent = isFavMode
          ? Boolean(curTrack && String(curTrack.id) === String(t.id))
          : idx === appState.currentIndex;
        return `
        <li class="queue-item q-item ${isCurrent ? 'current is-playing' : ''}" data-queue-item="true">
          <button type="button" class="queue-item-btn" data-qidx="${idx}"${readOnlyQueue ? ' tabindex="-1" aria-disabled="true"' : ''}>
            <span class="q-left">
              <span class="branch" data-queue-branch="true" aria-hidden="true">├─</span>
              <span class="q-idx">${isCurrent ? '▸' : String(idx + 1).padStart(2, '0')}</span>
              <span class="q-name">${escapeHtml(t.name)}${renderTrackBadges(t)}</span>
            </span>
            <span class="q-leader" aria-hidden="true"></span>
            <span class="q-artist">${escapeHtml(t.artist || '')}</span>
          </button>
        </li>`;
      })
      .join('');

    asciiChrome?.decorateQueueTree?.($('queueList'));

    $('queueList').querySelectorAll('[data-qidx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (isPublicListener()) {
          setStatus('观众模式暂不可切歌，发热线点歌不插队');
          return;
        }
        const idx = Number(btn.dataset.qidx);
        if (isFavMode) {
          const picked = appState.favs[idx];
          if (picked) playOrJumpTrack(picked);
        } else if (isPublicSharedMode() && appState.access.canControl) {
          const liveIdx = appState.currentIndex === 0 ? idx - 1 : idx;
          if (liveIdx >= 0) sendAdminLiveControl('jump', { index: liveIdx });
        } else {
          transitionToTrack(idx);
        }
      });
    });
  }

  const footer = $('queueFooter');
  if (footer) {
    footer.textContent = `── END OF ${isFavMode ? 'FAVORITES' : 'QUEUE'} · ${list.length} ──`;
    footer.classList.toggle('hidden', list.length === 0);
  }

  renderQueuePeek();
  updateFavBtn();
  syncPrevBtnState();
}

function setQueueDrawerOpen(open) {
  const drawer = $('queueDrawer');
  if (!drawer) return;
  const next = Boolean(open);
  if (next && appState.historyOpen) {
    setHistoryOpen(false);
  }
  drawer.classList.toggle('hidden', !next);
  document.body.classList.toggle('queue-open', next);
  $('queueStripBtn')?.setAttribute('aria-expanded', String(next));
  if ($('queueExpandHint')) $('queueExpandHint').textContent = next ? ' · 收起' : ' · 全部';
  if (next) renderQueue();
  else renderQueuePeek();
  syncWeatherFx();
  ensureEnergyLoop();
  requestAnimationFrame(() => {
    refreshAsciiChrome();
    if (!next && !appState.historyOpen) {
      syncHardwareWidgets();
    }
  });
}

$('queueStripBtn')?.addEventListener('click', () => {
  const open = $('queueDrawer') && !$('queueDrawer').classList.contains('hidden');
  setQueueDrawerOpen(!open);
});

document.querySelectorAll('[data-drawer-tab]').forEach((tabBtn) => {
  tabBtn.addEventListener('click', () => {
    const mode = tabBtn.dataset.drawerTab === 'fav' ? 'fav' : 'queue';
    appState.drawerMode = mode;
    renderQueue();
  });
});

$('favBtn')?.addEventListener('click', () => {
  const track = appState.currentIndex >= 0 ? appState.queue[appState.currentIndex] : null;
  if (!track) return;
  const tid = String(track.id);
  if (isFav(track.id)) {
    appState.favs = appState.favs.filter((f) => String(f.id) !== tid);
    if (!favsInitialSyncDone) {
      favsPendingAdds.delete(tid);
      favsPendingRemovals.add(tid);
    }
    setStatus(`已取消收藏 · ${track.name}`);
  } else {
    appState.favs.unshift(track);
    if (!favsInitialSyncDone) {
      favsPendingRemovals.delete(tid);
      favsPendingAdds.set(tid, track);
    }
    setStatus(`已收藏 · ${track.name}`);
  }
  saveFavs(appState.favs);
  renderQueue();
});

// --- Preloading, Bridge Prefetching & Endless Watermark Refill ---
function requestPreload(tracks) {
  const valid = (tracks || []).filter((t) => t && t.id).slice(0, 3);
  if (!valid.length) return;
  fetch('/api/music/preload', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tracks: valid }),
  }).catch(() => {});
}

function ingestBridgesPayload(payload) {
  if (!payload) return;
  if (Array.isArray(payload)) {
    for (const b of payload) {
      const k = b?.key || (b?.prevId && b?.nextId ? `${b.prevId}->${b.nextId}` : '');
      if (k) appState.bridges[k] = b;
    }
  } else if (typeof payload === 'object') {
    for (const [k, v] of Object.entries(payload)) {
      if (v && (v.parts || v.say || v.segmentType)) {
        appState.bridges[k] = v;
      }
    }
  }
}

function requestBridges(tracksSlice = appState.queue, startIndex = Math.max(0, appState.currentIndex)) {
  if (isFrontendQuietActive()) return;
  const rawList = Array.isArray(tracksSlice) ? tracksSlice : [];
  const rawStart = Math.max(0, toFiniteOrNull(startIndex) ?? 0);
  const list = [];
  let mappedStart = 0;
  for (let i = 0; i < rawList.length; i += 1) {
    const t = rawList[i];
    if (!t || !t.id) continue;
    if (i < rawStart) mappedStart += 1;
    list.push(t);
  }
  if (list.length < 2 || mappedStart >= list.length - 1) return;

  const end = Math.min(list.length - 2, mappedStart);
  let needsPrep = false;
  for (let i = mappedStart; i <= end; i += 1) {
    const prevTrack = list[i];
    const nextTrack = list[i + 1];
    if (prevTrack?.featureId || nextTrack?.featureId) continue;
    const key = `${prevTrack.id}->${nextTrack.id}`;
    if (!appState.bridges[key]) {
      needsPrep = true;
      break;
    }
  }
  if (!needsPrep) return;

  fetch('/api/radio/bridges', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tracks: list, startIndex: mappedStart }),
  })
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      const readyPayload = data?.ready || data?.bridges;
      if (readyPayload) {
        ingestBridgesPayload(readyPayload);
        syncWaveformUI();
      }
    })
    .catch(() => {});
}

function reportBridgeAired(bridge, key, { silent = false } = {}) {
  const payload = {
    key,
    prevId: bridge?.prevId || '',
    nextId: bridge?.nextId || '',
    hostId: bridge?.hostId || appState.activeHost?.id || '',
    hostName: bridge?.hostName || appState.activeHost?.name || '',
    segmentType: silent ? 'silence' : bridge?.segmentType || 'bridge',
    segmentTitle: silent ? '' : bridge?.segmentTitle || '',
    say: silent ? '' : bridge?.say || '',
    parts: silent ? [] : bridge?.parts || [],
    ttsUrl: silent ? '' : bridge?.ttsUrl || '',
    voice: silent ? '' : bridge?.voice || '',
    silent: Boolean(silent),
  };

  fetch('/api/radio/bridge-aired', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      if (data?.messages) {
        applyServerMessages(data.messages);
      }
    })
    .catch(() => {});
}

function triggerBridgeOnManualNext(prevTrack, nextTrack) {
  if (isFrontendQuietActive() || !prevTrack?.id || !nextTrack?.id) return;
  const key = `${prevTrack.id}->${nextTrack.id}`;
  const bridge = appState.bridges[key];
  if (prevTrack.featureId || nextTrack.featureId) {
    if (!bridge || (!bridge.featureId && bridge.kind !== 'feature_chapter')) return;
  }

  if (bridge && !appState.triggeredSegues.has(key)) {
    const isSilence =
      bridge.segmentType === 'silence' ||
      (!(bridge.parts && bridge.parts.length) && !String(bridge.say || '').trim()) ||
      !isHostMatchingCurrentSettings(bridge.hostId);
    if (!isSilence && isAnyVoicePlaying()) {
      // Wait for current voice to settle instead of permanently consuming the bridge
      appState.pendingManualIntroKey = key;
      appState.pendingManualIntroTrackId = String(nextTrack.id);
      return;
    }
    appState.triggeredSegues.add(key);
    appState.pendingManualIntroKey = '';
    appState.pendingManualIntroTrackId = '';
    reportBridgeAired(bridge, key, { silent: isSilence });
    if (!isSilence) {
      playDjParts(bridge.parts, {
        text: bridge.say,
        ttsUrl: bridge.ttsUrl,
        hostId: bridge.hostId,
        hostName: bridge.hostName,
        segmentTitle: bridge.segmentTitle || '',
        segmentType: bridge.segmentType || 'bridge',
        featureId: bridge.featureId || '',
        kind: bridge.kind || '',
        openOverlay: false,
      });
    }
    return;
  }

  // Bridge still synthesizing in background: allow it to glide in if ready within intro window
  if (!bridge && !prevTrack.featureId && !nextTrack.featureId) {
    appState.pendingManualIntroKey = key;
    appState.pendingManualIntroTrackId = String(nextTrack.id);
  }
}

async function advanceNextManual({ userResume = false } = {}) {
  if (appState.sleepStopped && !userResume) return false;
  if (userResume) clearSleepStop({ syncServer: true });
  const baseIdx = pendingTrackTargetIdx >= 0 ? pendingTrackTargetIdx : appState.currentIndex;
  const prevTrack = baseIdx >= 0 ? appState.queue[baseIdx] : null;
  if (prevTrack && baseIdx === appState.currentIndex) {
    reportEarlySkipFeedback(prevTrack, musicAudio.currentTime || 0);
  }
  if (baseIdx + 1 < appState.queue.length) {
    const nextTrack = appState.queue[baseIdx + 1];
    transitionToTrack(baseIdx + 1, {
      onSwitched: () => triggerBridgeOnManualNext(prevTrack, nextTrack),
    });
    return true;
  }
  if (appState.queue.length) {
    const ok = await maybeRefillQueue();
    const freshBase = pendingTrackTargetIdx >= 0 ? pendingTrackTargetIdx : appState.currentIndex;
    if (ok && freshBase + 1 < appState.queue.length) {
      const nextTrack = appState.queue[freshBase + 1];
      transitionToTrack(freshBase + 1, {
        onSwitched: () => triggerBridgeOnManualNext(prevTrack, nextTrack),
      });
      return true;
    }
  }
  return false;
}

async function maybeRefillQueue({ force = false } = {}) {
  if (isPublicSharedMode()) return false;
  if (appState.sleepStopped) return false;
  if (appState.refilling) return false;
  if (!force && !appState.queue.length) return false;
  const tracksLeft = appState.queue.length - 1 - appState.currentIndex;
  if (!force && tracksLeft > REFILL_LOW_WATER_TRACKS) return false;
  if (!force && Date.now() - appState.lastRefillFailAt < 15000) return false;

  appState.refilling = true;
  try {
    const currentQueue = appState.queue.slice(Math.max(0, appState.currentIndex));
    const avoidIds = appState.queue.slice(-30).map((t) => t.id);
    const res = await fetch('/api/radio/refill', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currentQueue, avoidIds, queueIds: getQueueIds() }),
    });
    const data = await res.json();
    if (!res.ok || !Array.isArray(data.tracks) || !data.tracks.length) {
      appState.lastRefillFailAt = Date.now();
      return false;
    }

    if (data.stationDrifted) {
      applyStationDrift(data.stationDrifted);
    }
    if (data.playlistSession !== undefined) {
      appState.activePlaylistSession = data.playlistSession?.active ? data.playlistSession : null;
      renderPlaylistSessionBar();
    }

    const existingUpcoming = new Set(
      appState.queue.slice(Math.max(0, appState.currentIndex)).map((t) => String(t.id))
    );
    const fresh = data.tracks.filter((t) => t && t.id && !existingUpcoming.has(String(t.id)));
    if (!fresh.length) return false;

    appState.queue.push(...fresh);
    if (data.readyBridges) ingestBridgesPayload(data.readyBridges);
    renderQueue();
    requestPreload(fresh.slice(0, 3));
    requestBridges(appState.queue, Math.max(0, appState.currentIndex));
    prefetchNextTrackLyrics(appState.currentIndex >= 0 ? appState.currentIndex + 1 : 0);
    syncWaveformUI();
    return true;
  } catch {
    appState.lastRefillFailAt = Date.now();
    return false;
  } finally {
    appState.refilling = false;
  }
}

function getTrackMetaDurationSec(track) {
  const raw = Number(track?.duration ?? track?.dt ?? track?.durationMs ?? 0);
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return raw > 1000 ? raw / 1000 : raw;
}

// --- Race-Safe Music Player (`playSeq` + `fadeSeq`) + Dual-Gain Fade + Preloading ---
function updateTrackDisplay(track) {
  if (!track) return;
  const metaDurSec = getTrackMetaDurationSec(track);
  const trackKey = String(track.id || `${track.name || ''}::${track.artist || ''}`);
  const trackChanged = Boolean(appState.lastTrackId && appState.lastTrackId !== trackKey);
  appState.lastTrackId = trackKey;

  if ($('trackTitle')) $('trackTitle').textContent = track.name || '未知曲目';
  if ($('trackArtist')) $('trackArtist').textContent = track.artist || '网易云';
  if ($('albumLine')) {
    const albumLabel = String(track.album || track.artist || '').trim();
    $('albumLine').textContent = albumLabel ? `ALBUM // ${albumLabel}` : 'ALBUM // --';
  }
  if ($('curTime')) $('curTime').textContent = '00:00';
  if ($('durTime')) $('durTime').textContent = fmtTimePad(metaDurSec);
  asciiChrome?.setRuleMeta?.('#deckSectionRule', {
    right: `SEQ // ${String(Math.max(1, appState.currentIndex + 1)).padStart(2, '0')}`,
  });
  coverMatrix?.setCoverUrl(track.cover || '');
  if (trackChanged) {
    coverMatrix?.triggerTrackChange?.();
  }
  waveformScrubber?.setTrack(track);
  syncWaveformUI();
  if ($('systemStrip')) {
    $('systemStrip').textContent = `NOW PLAYING // ${track.name} · ${track.artist || '网易云'}`;
  }
  fetchLyricsForTrack(track);
  programClientHooks?.syncFeatureProgressForTrack?.(track);
  updateBroadcastMeta();
  syncPrevBtnState();
  syncSlimbarUI({ force: true });
  updateMediaSessionMetadata(track);
  updateMediaSessionPlaybackState();
}

let pendingTrackTargetIdx = -1;
let activeIntroPostCleanup = null;

function transitionToTrack(
  index,
  { narration = null, style = 'intro', voiceFirst = false, immediate = false, onSwitched = null, pendingIntroBridge = null } = {}
) {
  if (isPublicListener()) return;
  if (index < 0 || index >= appState.queue.length) return;
  const myEpoch = bumpTrackActionEpoch();
  activeIntroPostCleanup?.();
  const targetTrack = appState.queue[index];
  const matchedPendingIntro =
    pendingIntroBridge &&
    targetTrack &&
    String(pendingIntroBridge.trackId) === String(targetTrack.id) &&
    pendingIntroBridge.epoch === myEpoch
      ? pendingIntroBridge
      : null;
  appState.pendingIntroBridge = matchedPendingIntro;
  pendingTrackTargetIdx = index;
  const hasNarration = Boolean(
    narration &&
      narration.segmentType !== 'silence' &&
      (String(narration.say || narration.text || '').trim() || (Array.isArray(narration.parts) && narration.parts.length))
  );

  const performSwitch = () => {
    if (myEpoch !== trackActionEpoch || appState.sleepStopped) {
      if (pendingTrackTargetIdx === index) pendingTrackTargetIdx = -1;
      return;
    }
    if (voiceFirst && hasNarration) {
      let musicStarted = false;
      const vfPlaySeq = playSeq;
      const startBed = () => {
        if (musicStarted || vfPlaySeq !== playSeq || myEpoch !== trackActionEpoch || appState.sleepStopped) {
          if (pendingTrackTargetIdx === index) pendingTrackTargetIdx = -1;
          return;
        }
        musicStarted = true;
        playTrackAt(index, {
          fadeIn: true,
          startFade: 0,
          targetFade: playbackDirector?.CROSS_NEXT_START_FADE ?? 0.3,
          fadeInSec: 0.9,
          bumpEpoch: false,
          pendingIntroBridge: matchedPendingIntro,
        });
        if (typeof onSwitched === 'function') onSwitched();
      };
      // Pause outgoing music cleanly so voice enters first, pre-display track & lyrics, then fade track softly at ~45% speech
      if (!musicAudio.paused) musicAudio.pause();
      if (appState.queue[index]) {
        updateTrackDisplay(appState.queue[index]);
      }
      playDjFromObj(narration, { onMidpoint: startBed });
      return;
    }

    playTrackAt(index, {
      fadeIn: true,
      fadeInSec: playbackDirector?.FADE_IN_SEC ?? 0.8,
      introNarration: hasNarration ? narration : null,
      introStyle: style,
      bumpEpoch: false,
      pendingIntroBridge: matchedPendingIntro,
    });
    if (typeof onSwitched === 'function') onSwitched();
  };

  if (transitionCtrl && isMusicPlaying() && !immediate) {
    transitionCtrl.fadeOutThen(performSwitch, {
      fadeOutSec: playbackDirector?.FADE_OUT_SEC ?? 0.65,
    });
  } else {
    transitionCtrl?.cancel?.();
    performSwitch();
  }
}

async function playTrackAt(
  index,
  {
    retryCount = 0,
    fadeIn = false,
    startFade = null,
    targetFade = 1,
    fadeInSec = null,
    introNarration = null,
    bumpEpoch = true,
    pendingIntroBridge = null,
  } = {}
) {
  if (isPublicListener()) return;
  pendingTrackTargetIdx = -1;
  activeIntroPostCleanup?.();
  if (bumpEpoch) bumpTrackActionEpoch();
  const myEpoch = trackActionEpoch;
  const targetTrack = index >= 0 && index < appState.queue.length ? appState.queue[index] : null;
  const rawPendingIntro = pendingIntroBridge || appState.pendingIntroBridge;
  const matchedIntro =
    rawPendingIntro &&
    targetTrack &&
    String(rawPendingIntro.trackId) === String(targetTrack.id) &&
    rawPendingIntro.epoch === myEpoch
      ? rawPendingIntro
      : null;
  appState.pendingIntroBridge = null;
  if (appState.sleepStopped) return;
  if (index < 0 || index >= appState.queue.length) return;
  const mySeq = ++playSeq;
  if (!musicAudio.paused) musicAudio.pause();
  appState.currentIndex = index;
  pruneSessionMemory();
  index = appState.currentIndex;
  const track = appState.queue[index];
  if (!track) return;

  renderQueue();
  renderMessages();
  updateTrackDisplay(track);

  // Immediately kick off lookahead preload, next-track lyrics prefetch & bridge synthesis
  const upcomingPreload = appState.queue.slice(index + 1, index + 3);
  if (upcomingPreload.length) requestPreload(upcomingPreload);
  if (appState.queue.length - index >= 2) requestBridges(appState.queue, index);
  prefetchNextTrackLyrics(index + 1);

  // Trigger silent refill if near end of queue
  if (appState.queue.length - 1 - index <= REFILL_LOW_WATER_TRACKS) {
    maybeRefillQueue();
  }

  try {
    const res = await fetch(`/api/music/url/${encodeURIComponent(track.id)}`);
    if (mySeq !== playSeq || myEpoch !== trackActionEpoch) return;
    const data = await res.json();
    if (mySeq !== playSeq || myEpoch !== trackActionEpoch) return;

    const audioUrl = data.streamUrl || data.url;
    if (!res.ok || !audioUrl || data.isTrial) {
      if (appState.sleepStopped) return;
      setStatus(data.error || '曲目受限 · 自动切下一首');
      if (retryCount < 5) {
        if (index + 1 < appState.queue.length) {
          setTimeout(() => {
            if (mySeq === playSeq && myEpoch === trackActionEpoch && !appState.sleepStopped) {
              playTrackAt(index + 1, { retryCount: retryCount + 1, fadeIn: true });
            }
          }, 700);
        } else {
          const refilled = await maybeRefillQueue();
          if (refilled && mySeq === playSeq && myEpoch === trackActionEpoch && !appState.sleepStopped && index + 1 < appState.queue.length) {
            playTrackAt(index + 1, { retryCount: retryCount + 1, fadeIn: true });
          }
        }
      }
      return;
    }

    resumeAudioGraph();
    musicAudio.src = audioUrl;
    setMusicLevel(currentMusicLevel());

    const initFade = startFade !== null ? clamp01(startFade) : fadeIn ? 0 : 1;
    setMusicFade(initFade);

    await musicAudio.play();
    if (mySeq !== playSeq || myEpoch !== trackActionEpoch) return;

    const voiceStillActive = isAnyVoicePlaying() || isVoiceDuckHoldActive();
    const rawEndFade = clamp01(targetFade);
    const endFade = !voiceStillActive && rawEndFade < 0.99 ? 1 : rawEndFade;
    const durSec = fadeInSec !== null ? Number(fadeInSec) : playbackDirector?.FADE_IN_SEC ?? 0.8;
    if (!voiceStillActive) {
      setMusicLevel(getMusicTargetVol());
    }
    if ((fadeIn || endFade > initFade) && Math.abs(endFade - initFade) >= 0.004) {
      rampMusicFade(endFade, durSec);
    } else if (initFade !== endFade) {
      setMusicFade(endFade);
    }

    consecutiveMusicErrors = 0;
    renderStation();

    // Schedule intro narration (~0.6s into new track) if supplied or queued as an `intro` segue
    if (introNarration) {
      setTimeout(() => {
        if (mySeq !== playSeq || myEpoch !== trackActionEpoch || appState.sleepStopped) return;
        playDjFromObj(introNarration);
      }, 600);
    } else if (
      matchedIntro &&
      !isFrontendQuietActive() &&
      !appState.triggeredSegues.has(matchedIntro.key) &&
      !isAnyVoicePlaying()
    ) {
      appState.triggeredSegues.add(matchedIntro.key);
      const b = matchedIntro.bridge;
      const isSilence =
        b.segmentType === 'silence' ||
        (!(b.parts && b.parts.length) && !String(b.say || '').trim()) ||
        !isHostMatchingCurrentSettings(b.hostId);
      const rawAtElapsed = toFiniteOrNull(matchedIntro.atElapsedSec);
      const targetElapsedSec = rawAtElapsed !== null ? Math.max(0.6, rawAtElapsed) : 0.6;
      if (isSilence) {
        reportBridgeAired(b, matchedIntro.key, { silent: true });
      } else if (targetElapsedSec <= 0.6) {
        reportBridgeAired(b, matchedIntro.key, { silent: false });
        setTimeout(() => {
          if (mySeq !== playSeq || myEpoch !== trackActionEpoch || appState.sleepStopped || isFrontendQuietActive() || isAnyVoicePlaying()) return;
          playDjFromObj(b);
        }, 600);
      } else {
        // Talk-to-the-Post: wait until playback reaches planned intro elapsed time, honoring pause/seek/playSeq/epoch cancellation
        function cleanupIntroPost() {
          musicAudio.removeEventListener('timeupdate', onIntroPostTimeUpdate);
          musicAudio.removeEventListener('ended', cleanupIntroPost);
          musicAudio.removeEventListener('emptied', cleanupIntroPost);
          if (activeIntroPostCleanup === cleanupIntroPost) {
            activeIntroPostCleanup = null;
          }
        }
        function onIntroPostTimeUpdate() {
          if (mySeq !== playSeq || myEpoch !== trackActionEpoch) {
            cleanupIntroPost();
            return;
          }
          if (appState.sleepStopped || musicAudio.ended) {
            cleanupIntroPost();
            return;
          }
          if (musicAudio.paused) return;
          const elapsed = Number(musicAudio.currentTime) || 0;
          if (elapsed > targetElapsedSec + 3.0) {
            cleanupIntroPost();
            return;
          }
          if (elapsed >= targetElapsedSec - 0.15) {
            cleanupIntroPost();
            if (mySeq !== playSeq || myEpoch !== trackActionEpoch || appState.sleepStopped || isFrontendQuietActive() || isAnyVoicePlaying()) return;
            reportBridgeAired(b, matchedIntro.key, { silent: false });
            playDjFromObj(b);
          }
        }
        activeIntroPostCleanup = cleanupIntroPost;
        musicAudio.addEventListener('timeupdate', onIntroPostTimeUpdate);
        musicAudio.addEventListener('ended', cleanupIntroPost);
        musicAudio.addEventListener('emptied', cleanupIntroPost);
      }
    }

    fetch('/api/music/played', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(track),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((playedRes) => {
        if (playedRes?.featureEnded?.ended) {
          const fe = playedRes.featureEnded;
          programClientHooks?.setActiveFeature?.(null);
          if (
            !isPublicListener() &&
            (fe.kind === 'album' || fe.kind === 'album_vinyl') &&
            fe.reason !== 'preempted' &&
            fe.reason !== 'exited'
          ) {
            const albumName = String(fe.title || '').trim();
            if (albumName) {
              fetch('/api/favorites', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  favorites: Array.isArray(appState.favs) ? appState.favs.slice(0, 200) : [],
                  albumCompleted: {
                    name: albumName,
                    album: albumName,
                    artist: String(fe.artist || '').trim(),
                    kind: fe.kind,
                  },
                }),
              }).catch(() => {});
            }
          }
        } else if (playedRes?.feature) {
          programClientHooks?.setActiveFeature?.(playedRes.feature);
        }
      })
      .catch(() => {});
  } catch (err) {
    if (mySeq !== playSeq) return;
    if (err && err.name === 'NotAllowedError') {
      armAutoplayUnlock({ music: true });
      renderStation();
      return;
    }
    setStatus('播放遇到波动，正在切下一首…', { error: true });
    renderStation();
    if (retryCount < 4 && !appState.sleepStopped) {
      if (index + 1 < appState.queue.length) {
        setTimeout(() => {
          if (mySeq === playSeq && !appState.sleepStopped) {
            playTrackAt(index + 1, { retryCount: retryCount + 1, fadeIn: true });
          }
        }, 800);
      } else {
        maybeRefillQueue().then((ok) => {
          if (ok && mySeq === playSeq && !appState.sleepStopped && index + 1 < appState.queue.length) {
            playTrackAt(index + 1, { retryCount: retryCount + 1, fadeIn: true });
          }
        });
      }
    }
  }
}

function enqueueAndPlay(tracks, autoplayFirst = true, { narration = null } = {}) {
  const incoming = (Array.isArray(tracks) ? tracks : []).filter((t) => t && t.id);
  if (!incoming.length) return;
  bumpTrackActionEpoch();
  const insertAt = appState.currentIndex >= 0 ? appState.currentIndex + 1 : 0;
  const incomingIds = new Set(incoming.map((t) => String(t.id)));
  // Dedupe any upcoming duplicates before inserting right after currentIndex
  for (let i = appState.queue.length - 1; i >= insertAt; i -= 1) {
    if (incomingIds.has(String(appState.queue[i]?.id || ''))) {
      appState.queue.splice(i, 1);
    }
  }
  appState.queue.splice(insertAt, 0, ...incoming);
  appState.pendingIntroBridge = null;
  renderQueue();
  requestPreload(incoming.slice(0, 3));
  requestBridges(appState.queue, Math.max(0, insertAt - 1));
  prefetchNextTrackLyrics(insertAt);
  if (autoplayFirst) {
    transitionToTrack(insertAt, { narration });
  }
}

$('playPauseBtn')?.addEventListener('click', () => {
  resumeAudioGraph();
  if (isPublicListener()) {
    const needsUnlockOrResume =
      !appState.listenerMuted &&
      (appState.autoplayUnlockArmed ||
        appState.pendingAutoplay.music ||
        appState.pendingAutoplay.dj ||
        (appState.live?.status === 'playing' && musicAudio.paused));
    if (needsUnlockOrResume) {
      appState.pendingAutoplay.music = false;
      appState.pendingAutoplay.dj = false;
      disarmAutoplayUnlock({ restoreTicker: true });
      appState.listenerMuted = false;
      if (appState.live) {
        applyLiveSnapshot(appState.live, { forceAudioSync: true });
      } else {
        resyncLiveFromServer({ forceAudioSync: true });
      }
      setStatus('已接入电台同步直播');
      renderStation();
      return;
    }
    appState.listenerMuted = !appState.listenerMuted;
    if (appState.listenerMuted) {
      disarmAutoplayUnlock();
      clearMusicStallTimer();
      clearLiveResyncTimer();
      clearNextLivePreload();
      if (isLiveMixedStreamActive() || (musicAudio.src && musicAudio.src.includes('/api/live/stream'))) {
        disconnectLiveMixedStream();
      } else {
        musicAudio.pause();
      }
      ttsAudio.pause();
      stopDjSpeech({ restoreMusic: false });
      setStatus('已静音（直播仍在继续，再点恢复收听）');
    } else if (appState.live) {
      applyLiveSnapshot(appState.live, { forceAudioSync: true });
      setStatus('已接入电台同步直播');
    }
    renderStation();
    return;
  }
  if (isPublicSharedMode() && appState.access.canControl) {
    // When live broadcast is ALREADY playing and only this browser tab is blocked/paused,
    // unlock & sync locally inside the click gesture without sending server 'resume' (never disrupt other listeners).
    const localNeedsUnlock =
      appState.live?.status === 'playing' &&
      (appState.autoplayUnlockArmed || appState.pendingAutoplay.music || musicAudio.paused);
    if (localNeedsUnlock) {
      appState.pendingAutoplay.music = false;
      appState.pendingAutoplay.dj = false;
      disarmAutoplayUnlock({ restoreTicker: true });
      applyLiveSnapshot(appState.live, { forceAudioSync: true });
      setStatus('已接入电台同步直播');
      renderStation();
      return;
    }
    const wantPlay = appState.live?.status !== 'playing';
    if (wantPlay) {
      if (appState.sleepStopped) {
        clearSleepStop({ syncServer: false });
      }
      disarmAutoplayUnlock({ restoreTicker: true });
      if (isLiveMixedStreamActive()) {
        connectLiveMixedStream({ forceReconnect: false });
      } else if (musicAudio.src && musicAudio.paused) {
        setMusicLevel(currentMusicLevel());
        setMusicFade(1);
        musicAudio.play().catch(() => {});
      }
    }
    sendAdminLiveControl(wantPlay ? 'resume' : 'pause');
    return;
  }
  if (!musicAudio.src) {
    clearSleepStop({ syncServer: true });
    if (appState.queue.length) {
      playTrackAt(Math.max(0, appState.currentIndex), { fadeIn: true, fadeInSec: 0.4 });
    } else {
      startRadioStation({ auto: false });
    }
    return;
  }
  if (appState.sleepStopped) {
    clearSleepStop({ syncServer: true });
    setMusicLevel(currentMusicLevel());
    setMusicFade(1);
    if (musicAudio.paused) {
      musicAudio.play().then(renderStation).catch(() => renderStation());
    } else {
      renderStation();
    }
    return;
  }
  if (musicAudio.paused) {
    setMusicLevel(currentMusicLevel());
    setMusicFade(1);
    musicAudio.play().then(renderStation).catch(() => renderStation());
  } else {
    musicAudio.pause();
    renderStation();
  }
});

// OPT-29: restart current song when >3s in, otherwise step to previous track
$('prevBtn')?.addEventListener('click', () => {
  if (isPublicListener()) return;
  if (isPublicSharedMode() && appState.access.canControl) {
    if (musicAudio.src && getEffectivePlaybackTimeSec() > 3) {
      sendAdminLiveControl('seek', { seconds: 0 });
    } else {
      sendAdminLiveControl('prev');
    }
    return;
  }
  appState.pendingManualIntroKey = '';
  appState.pendingManualIntroTrackId = '';
  clearSleepStop({ syncServer: true });
  if (musicAudio.src && (musicAudio.currentTime || 0) > 3 && pendingTrackTargetIdx < 0) {
    musicAudio.currentTime = 0;
    if ($('curTime')) $('curTime').textContent = '00:00';
    appState.lyrics.activeIdx = -1;
    syncLyricsUI({ forceRebuild: true });
    syncWaveformUI();
    syncPrevBtnState();
    return;
  }
  const prevBase = pendingTrackTargetIdx >= 0 ? pendingTrackTargetIdx : appState.currentIndex;
  if (prevBase > 0) transitionToTrack(prevBase - 1);
});

$('nextBtn')?.addEventListener('click', () => {
  if (isPublicListener()) return;
  if (isPublicSharedMode() && appState.access.canControl) {
    sendAdminLiveControl('next');
    return;
  }
  advanceNextManual({ userResume: true });
});

let musicStallTimer = null;
let musicStallRetries = 0;
let liveLoadSeq = 0;
let liveResyncTimer = null;
let liveResyncAttempts = 0;
let liveResyncInFlight = false;

function clearMusicStallTimer() {
  if (musicStallTimer) {
    clearTimeout(musicStallTimer);
    musicStallTimer = null;
  }
}

function clearLiveResyncTimer() {
  if (liveResyncTimer) {
    clearTimeout(liveResyncTimer);
    liveResyncTimer = null;
  }
}

async function resyncLiveFromServer({ forceAudioSync = true, silent = false } = {}) {
  if (!isPublicSharedMode() || liveResyncInFlight) return false;
  liveResyncInFlight = true;
  try {
    const res = await fetch('/api/live', { cache: 'no-store' });
    if (!res.ok) return false;
    const data = await res.json().catch(() => null);
    if (!data) return false;
    if (data.access) applyAccessModeUI(data.access);
    if (data.live) {
      liveResyncAttempts = 0;
      consecutiveMusicErrors = 0;
      musicStallRetries = 0;
      applyLiveSnapshot(data.live, { forceAudioSync });
      return true;
    }
    return false;
  } catch {
    if (!silent) setStatus('直播重连中，稍后自动重试…', { error: true });
    return false;
  } finally {
    liveResyncInFlight = false;
  }
}

function scheduleLiveResyncBackoff() {
  if (!isPublicSharedMode() || appState.sleepStopped || appState.listenerMuted) return;
  if (liveResyncTimer) return;
  liveResyncAttempts += 1;
  const delayMs = Math.min(30000, 3000 * Math.pow(2, Math.min(4, liveResyncAttempts - 1)));
  liveResyncTimer = setTimeout(async () => {
    liveResyncTimer = null;
    if (!isPublicSharedMode() || appState.sleepStopped || appState.listenerMuted) return;
    const ok = await resyncLiveFromServer({ forceAudioSync: true, silent: true });
    if (!ok && isPublicSharedMode() && !appState.sleepStopped && !appState.listenerMuted) {
      scheduleLiveResyncBackoff();
    }
  }, delayMs);
}

function getBufferedAheadSec(audioEl) {
  if (!audioEl || !audioEl.buffered || audioEl.buffered.length === 0) return 0;
  const cur = Number(audioEl.currentTime) || 0;
  for (let i = 0; i < audioEl.buffered.length; i += 1) {
    const start = audioEl.buffered.start(i);
    const end = audioEl.buffered.end(i);
    if (cur >= start - 0.5 && cur <= end + 0.5) {
      return Math.max(0, end - cur);
    }
  }
  return 0;
}

function scheduleMusicStallRecovery() {
  if (appState.sleepStopped || appState.listenerMuted || musicAudio.paused || !musicAudio.src) return;
  if (musicStallTimer) return;
  const capturedTrackId = String(appState.liveSyncTrackId || '');
  const startPos = Number.isFinite(musicAudio.currentTime) ? musicAudio.currentTime : 0;
  const startBufAhead = getBufferedAheadSec(musicAudio);
  musicStallTimer = setTimeout(() => {
    musicStallTimer = null;
    if (appState.sleepStopped || appState.listenerMuted || musicAudio.paused || !musicAudio.src) return;
    if (isPublicSharedMode() && String(appState.liveSyncTrackId || '') !== capturedTrackId) return;
    if (musicAudio.readyState >= 3 && !musicAudio.seeking) return;
    // If playback or buffer advanced over the last 10s, the stream is downloading steadily—do NOT discard buffer
    const nowPos = Number.isFinite(musicAudio.currentTime) ? musicAudio.currentTime : 0;
    const nowBufAhead = getBufferedAheadSec(musicAudio);
    if (nowPos > startPos + 0.5 || nowBufAhead > startBufAhead + 1.0) {
      scheduleMusicStallRecovery();
      return;
    }
    if (musicStallRetries >= 3) {
      if (isPublicSharedMode()) {
        setStatus('缓冲较慢，正在重新同步直播…');
        scheduleLiveResyncBackoff();
      }
      return;
    }
    musicStallRetries += 1;
    if (isLiveMixedStreamActive()) {
      if (typeof document !== 'undefined' && document.hidden) return;
      connectLiveMixedStream({ forceReconnect: true });
      return;
    }
    const myLoadSeq = ++liveLoadSeq;
    const curPos = nowPos;
    const baseSrc = musicAudio.src.replace(/([?&])_r=\d+&?/g, '$1').replace(/[?&]$/, '');
    const sep = baseSrc.includes('?') ? '&' : '?';
    // Retry 1 reuses clean URL so browser private HTTP cache chunks stay reusable; retry 2+ busts stuck connection
    const retrySrc = musicStallRetries === 1 ? baseSrc : `${baseSrc}${sep}_r=${Date.now()}`;
    musicAudio.src = retrySrc;
    const restorePos = () => {
      if (myLoadSeq !== liveLoadSeq) return;
      try {
        const target = isPublicSharedMode() && appState.live?.status === 'playing'
          ? computeLiveTargetSec(appState.live)
          : curPos;
        if (target > 1 && Number.isFinite(musicAudio.duration) && target < musicAudio.duration - 2 && isTimeSeekable(musicAudio, target)) {
          musicAudio.currentTime = target;
        }
      } catch {}
    };
    musicAudio.addEventListener('loadedmetadata', restorePos, { once: true });
    musicAudio.play().catch(() => {});
  }, 10000);
}

musicAudio.addEventListener('playing', () => {
  consecutiveMusicErrors = 0;
  appState.mixedStreamFailures = 0;
  musicStallRetries = 0;
  liveResyncAttempts = 0;
  clearMusicStallTimer();
  clearLiveResyncTimer();
  if (appState.autoplayUnlockArmed && !appState.pendingAutoplay.dj) {
    disarmAutoplayUnlock({ restoreTicker: true });
  } else if ($('liveStripTicker')?.textContent?.trim() === AUTOPLAY_UNLOCK_TICKER) {
    restoreTickerAfterUnlock();
  }
  renderStation();
});

musicAudio.addEventListener('waiting', () => {
  scheduleMusicStallRecovery();
});

musicAudio.addEventListener('stalled', () => {
  scheduleMusicStallRecovery();
});

musicAudio.addEventListener('pause', () => {
  clearMusicStallTimer();
  if (!musicAudio.ended) renderStation();
});

musicAudio.addEventListener('error', () => {
  clearMusicStallTimer();
  if (appState.sleepStopped) return;
  if (!musicAudio.src || (!isLiveMixedStreamActive() && appState.currentIndex < 0)) return;
  const mySeq = playSeq;
  consecutiveMusicErrors += 1;
  renderStation();

  if (isLiveMixedStreamActive()) {
    appState.mixedStreamFailures += 1;
    if (appState.mixedStreamFailures >= 3) {
      appState.mixedStreamFallback = true;
      appState.liveStreamConnected = false;
      clearMixedBroadcastTimers();
      setStatus('直播单流受阻，已自动切回标准同步模式');
      if (appState.live && appState.live.status === 'playing' && !appState.listenerMuted) {
        applyLiveSnapshot(appState.live, { forceAudioSync: true });
      }
      return;
    }
    if (typeof document !== 'undefined' && document.hidden) {
      return;
    }
    const delayMs = 1000 * appState.mixedStreamFailures;
    setTimeout(() => {
      if (appState.sleepStopped || appState.listenerMuted || !isLiveMixedStreamActive()) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      connectLiveMixedStream({ forceReconnect: true });
    }, delayMs);
    return;
  }

  if (isPublicSharedMode()) {
    if (consecutiveMusicErrors > 3) {
      setStatus('直播音频缓冲异常，正在退避重连同步…', { error: true });
      scheduleLiveResyncBackoff();
      return;
    }
    const curId = appState.liveSyncTrackId;
    setTimeout(() => {
      if (appState.sleepStopped || appState.listenerMuted) return;
      if (!curId || String(appState.liveSyncTrackId) !== String(curId)) return;
      const myLoadSeq = ++liveLoadSeq;
      const retryUrl = `/api/music/stream/${encodeURIComponent(curId)}?_r=${Date.now()}`;
      musicAudio.src = retryUrl;
      const onRetryMeta = () => {
        if (myLoadSeq !== liveLoadSeq) return;
        try {
          const target = appState.live ? computeLiveTargetSec(appState.live) : 0;
          if (target > 1 && Number.isFinite(musicAudio.duration) && target < musicAudio.duration - 2 && isTimeSeekable(musicAudio, target)) {
            musicAudio.currentTime = target;
          }
        } catch {}
      };
      musicAudio.addEventListener('loadedmetadata', onRetryMeta, { once: true });
      musicAudio.play().catch(() => {});
    }, 1000 * consecutiveMusicErrors);
    return;
  }

  if (consecutiveMusicErrors > 5) {
    setStatus('音频流连续中断，请稍后重试', { error: true });
    return;
  }

  setStatus('信号中断，自动切到下一首…');
  setTimeout(async () => {
    if (mySeq !== playSeq || appState.sleepStopped) return;
    if (appState.currentIndex + 1 < appState.queue.length) {
      playTrackAt(appState.currentIndex + 1, { retryCount: consecutiveMusicErrors });
    } else {
      const refilled = await maybeRefillQueue();
      if (refilled && mySeq === playSeq && !appState.sleepStopped && appState.currentIndex + 1 < appState.queue.length) {
        playTrackAt(appState.currentIndex + 1, { retryCount: consecutiveMusicErrors });
      }
    }
  }, 650);
});

// Timeupdate: scrub UI + Dynamic 3-Mode Natural Segue (`tail` / `cross` / `intro`) + Watermark Refill
let lastPrevThresholdPast3s = null;
musicAudio.addEventListener('timeupdate', () => {
  const effTime = getEffectivePlaybackTimeSec();
  const effDur = getEffectivePlaybackDurationSec();
  const past3s = effTime > 3;
  if (past3s !== lastPrevThresholdPast3s) {
    lastPrevThresholdPast3s = past3s;
    syncPrevBtnState();
  }
  if (isLiveMixedStreamActive()) {
    clearMusicStallTimer();
    if (effDur > 0) {
      if ($('curTime')) $('curTime').textContent = fmtTimePad(effTime);
      if ($('durTime')) $('durTime').textContent = fmtTimePad(effDur);
    }
    syncLyricsUI();
    syncWaveformUI();
    syncPrevBtnState();
    updateMediaSessionPlaybackState();
    return;
  }
  if (!musicAudio.duration || !Number.isFinite(musicAudio.duration)) return;
  const cur = fmtTimePad(musicAudio.currentTime);
  const dur = fmtTimePad(musicAudio.duration);
  const remaining = musicAudio.duration - musicAudio.currentTime;

  if ($('curTime')) $('curTime').textContent = cur;
  if ($('durTime')) $('durTime').textContent = dur;
  syncLyricsUI();
  syncWaveformUI();
  syncPrevBtnState();

  if (musicAudio.duration <= 20 || !Number.isFinite(remaining)) return;
  clearMusicStallTimer();

  if (isPublicSharedMode()) {
    // Public shared broadcast is strictly server-driven; periodic 5s drift reconciliation + quick catch-up reset
    if (appState.live?.status === 'playing') {
      if (musicAudio.playbackRate !== 1) {
        const drift = (musicAudio.currentTime || 0) - computeLiveTargetSec(appState.live);
        if (Math.abs(drift) <= 0.45) {
          musicAudio.playbackRate = 1;
        }
      }
      const nowMono = monoNowMs();
      if (nowMono - appState.lastLiveDriftCheckTs >= 5000) {
        appState.lastLiveDriftCheckTs = nowMono;
        reconcileLivePlaybackDrift();
      }
      maybePrefetchNextLiveTrack();
    }
    return;
  }

  // Endless Watermark Refill
  if (
    appState.queue.length - 1 - appState.currentIndex <= REFILL_LOW_WATER_TRACKS &&
    remaining <= REFILL_LEAD_S
  ) {
    maybeRefillQueue();
  }

  // Dynamic Natural Segue Scheduler (planSegue: tail / cross / intro)
  const sleepSongsLeft = toFiniteOrNull(appState.sleepTimer.songsLeft);
  const isFinalSleepSong =
    appState.sleepTimer.active &&
    !appState.sleepTimer.triggered &&
    appState.sleepTimer.mode === 'songs' &&
    sleepSongsLeft !== null &&
    sleepSongsLeft <= 1;
  if (
    !appState.sleepStopped &&
    !isFinalSleepSong &&
    !isFrontendQuietActive() &&
    remaining > 1.2 &&
    !isAnyVoicePlaying() &&
    appState.currentIndex >= 0 &&
    appState.currentIndex + 1 < appState.queue.length
  ) {
    const curTrack = appState.queue[appState.currentIndex];
    const nextTrack = appState.queue[appState.currentIndex + 1];
    const key = `${curTrack.id}->${nextTrack.id}`;
    const bridge = appState.bridges[key];
    const isBlockedFeatureBridge =
      bridge && (curTrack?.featureId || nextTrack?.featureId) && !bridge.featureId && bridge.kind !== 'feature_chapter';
    if (bridge && !isBlockedFeatureBridge && !appState.triggeredSegues.has(key)) {
      const nextLyr = appState.lyrics.cache.get(String(nextTrack.id));
      const lyricFirstVocalSec = nextLyr && nextLyr.lines && nextLyr.lines.length ? Number(nextLyr.lines[0].t) : 0;
      const bridgeVocalSec = toFiniteOrNull(bridge.firstVocalSec);
      const trackVocalSec = toFiniteOrNull(nextTrack.firstVocalSec);
      const hintVocalSec =
        bridgeVocalSec !== null && bridgeVocalSec > 0
          ? bridgeVocalSec
          : trackVocalSec !== null && trackVocalSec > 0
            ? trackVocalSec
            : 0;
      const nextIntroSec = lyricFirstVocalSec > 0 ? lyricFirstVocalSec : hintVocalSec;
      const nextInstrumental = nextLyr
        ? Boolean(nextLyr.instrumental)
        : Boolean(bridge.nextInstrumental ?? nextTrack.instrumental);
      const speechSec = playbackDirector
        ? playbackDirector.estimateSpeechDurationSec(bridge.parts && bridge.parts.length ? bridge.parts : bridge.say)
        : 8;
      const plan = playbackDirector
        ? playbackDirector.planSegue({
            style: bridge.segueStyle || 'cross',
            speechSec,
            prevRemainingSec: remaining,
            nextIntroSec,
            nextInstrumental,
          })
        : { style: 'cross', trigger: { track: 'prev', atRemainingSec: 10 }, nextStartFade: 0.3 };

      if (plan.trigger.track === 'next') {
        const rawPlanAt = toFiniteOrNull(plan.trigger.atElapsedSec);
        const atElapsedSec = rawPlanAt !== null ? Math.max(0.6, rawPlanAt) : 0.6;
        appState.pendingIntroBridge = { key, trackId: String(nextTrack.id), bridge, atElapsedSec, epoch: trackActionEpoch };
      } else if (remaining <= plan.trigger.atRemainingSec) {
        appState.triggeredSegues.add(key);
        appState.seguePlayedForTrackId = String(curTrack.id);
        appState.activeSegueStyle = plan.style;
        appState.segueNextStartFade = plan.nextStartFade;
        const isSilence =
          bridge.segmentType === 'silence' ||
          (!(bridge.parts && bridge.parts.length) && !String(bridge.say || '').trim()) ||
          !isHostMatchingCurrentSettings(bridge.hostId);
        reportBridgeAired(bridge, key, { silent: isSilence });
        if (!isSilence) {
          playDjParts(bridge.parts, {
            text: bridge.say,
            ttsUrl: bridge.ttsUrl,
            hostId: bridge.hostId,
            hostName: bridge.hostName,
            segmentTitle: bridge.segmentTitle || '',
            segmentType: bridge.segmentType || 'bridge',
            featureId: bridge.featureId || '',
            kind: bridge.kind || '',
            openOverlay: false,
          });
        }
      }
    }
  }
});

async function handleTrackEnded() {
  if (isPublicSharedMode()) {
    if (isLiveMixedStreamActive() && appState.live?.status === 'playing' && !appState.listenerMuted && !appState.sleepStopped) {
      if (!(typeof document !== 'undefined' && document.hidden)) {
        setTimeout(() => {
          if (
            isLiveMixedStreamActive() &&
            appState.live?.status === 'playing' &&
            !appState.listenerMuted &&
            !appState.sleepStopped &&
            !(typeof document !== 'undefined' && document.hidden)
          ) {
            connectLiveMixedStream({ forceReconnect: true });
          }
        }, 1200);
      }
    }
    // In shared live broadcast mode, server authoritative live-state drives track switches
    return;
  }
  // Lock 5: hard-block track-end advance & transition while sleepStopped
  if (appState.sleepStopped) return;
  const myEpoch = trackActionEpoch;

  const prevTrack = appState.currentIndex >= 0 ? appState.queue[appState.currentIndex] : null;
  if (prevTrack && prevTrack.id && (musicAudio.ended || (toFiniteOrNull(musicAudio.currentTime) ?? 0) >= 25)) {
    const durSec = toFiniteOrNull(musicAudio.duration) ?? toFiniteOrNull(musicAudio.currentTime) ?? 0;
    fetch('/api/radio/skip-feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        trackId: String(prevTrack.id),
        name: prevTrack.name || '',
        artist: prevTrack.artist || '',
        completed: true,
        elapsedSec: Math.max(25, Math.round(durSec)),
      }),
    }).catch(() => {});
  }

  // Songs-mode sleep timer: decrement on track finish and trigger sleep stop at 0 (server SSE drives shared mode)
  if (
    !isAdminPublicShared() &&
    appState.sleepTimer.active &&
    !appState.sleepTimer.triggered &&
    appState.sleepTimer.mode === 'songs'
  ) {
    const curSongsLeft = toFiniteOrNull(appState.sleepTimer.songsLeft);
    const nextLeft = Math.max(0, (curSongsLeft !== null ? curSongsLeft : 1) - 1);
    appState.sleepTimer.songsLeft = nextLeft;
    renderSleepTimerChip();
    if (nextLeft <= 0) {
      triggerSleepStop({ immediate: true });
      return;
    }
    syncSleepTimerToServer({
      active: true,
      mode: 'songs',
      songsLeft: nextLeft,
      stopped: false,
    });
  }

  let hasNext = appState.currentIndex + 1 < appState.queue.length;
  const crossStillSpeaking = isAnyVoicePlaying() && appState.activeSegueStyle === 'cross';
  const crossFade = appState.segueNextStartFade || 0.3;

  // If segue already fired or intro segue is queued for next song, advance smoothly!
  if (
    (prevTrack && appState.seguePlayedForTrackId === String(prevTrack.id)) ||
    appState.pendingIntroBridge
  ) {
    appState.seguePlayedForTrackId = null;
    appState.activeSegueStyle = '';
    appState.segueNextStartFade = 1;
    if (!hasNext) {
      await maybeRefillQueue();
      if (myEpoch !== trackActionEpoch || appState.sleepStopped) return;
      hasNext = appState.currentIndex + 1 < appState.queue.length;
    }
    if (hasNext) {
      if (crossStillSpeaking) {
        playTrackAt(appState.currentIndex + 1, { fadeIn: false, startFade: crossFade, targetFade: crossFade, bumpEpoch: false });
      } else {
        playTrackAt(appState.currentIndex + 1, {
          fadeIn: true,
          fadeInSec: playbackDirector?.SHORT_FADE_IN_SEC ?? 0.4,
          bumpEpoch: false,
        });
      }
    } else {
      renderStation();
    }
    return;
  }

  if (isFrontendQuietActive()) {
    if (!hasNext) {
      await maybeRefillQueue();
      if (myEpoch !== trackActionEpoch || appState.sleepStopped) return;
      hasNext = appState.currentIndex + 1 < appState.queue.length;
    }
    if (hasNext) {
      playTrackAt(appState.currentIndex + 1, {
        fadeIn: true,
        fadeInSec: playbackDirector?.SHORT_FADE_IN_SEC ?? 0.4,
        bumpEpoch: false,
      });
    } else {
      renderStation();
    }
    return;
  }

  const nextTrack = hasNext ? appState.queue[appState.currentIndex + 1] : null;
  if (appState.transitioning) return;
  appState.transitioning = true;
  renderStation();

  try {
    const res = await fetch('/api/dj/transition', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prevTrack,
        nextTrack,
        needMoreTracks: !nextTrack,
        queueIds: getQueueIds(),
      }),
    });
    if (myEpoch !== trackActionEpoch || appState.sleepStopped) return;
    const data = await res.json();
    if (myEpoch !== trackActionEpoch || appState.sleepStopped) return;
    if (res.ok && data.transition) {
      if (!nextTrack && data.nextTracks?.length) {
        appState.queue.push(...data.nextTracks);
        renderQueue();
      }
      const tr = data.transition;
      const quietOrHostMismatch =
        isFrontendQuietActive() || (tr.hostId && !isHostMatchingCurrentSettings(tr.hostId));
      if (data.messages && !quietOrHostMismatch) applyServerMessages(data.messages);
      const isSilence =
        quietOrHostMismatch ||
        tr.segmentType === 'silence' ||
        (!(tr.parts && tr.parts.length) && !String(tr.say || '').trim());
      if (appState.currentIndex + 1 < appState.queue.length) {
        await playTrackAt(appState.currentIndex + 1, {
          fadeIn: true,
          fadeInSec: playbackDirector?.SHORT_FADE_IN_SEC ?? 0.4,
          introNarration: isSilence ? null : tr,
          bumpEpoch: false,
        });
      }
      return;
    }
  } catch {
    // Fallback directly to next track
  } finally {
    appState.transitioning = false;
    renderStation();
  }

  if (myEpoch !== trackActionEpoch || appState.sleepStopped) return;
  if (appState.currentIndex + 1 < appState.queue.length) {
    playTrackAt(appState.currentIndex + 1, {
      fadeIn: true,
      fadeInSec: playbackDirector?.SHORT_FADE_IN_SEC ?? 0.4,
      bumpEpoch: false,
    });
  } else {
    renderStation();
  }
}

musicAudio.addEventListener('ended', handleTrackEnded);

musicAudio.addEventListener('loadedmetadata', () => {
  if (musicAudio.duration && Number.isFinite(musicAudio.duration)) {
    if ($('durTime')) $('durTime').textContent = fmtTimePad(musicAudio.duration);
  }
  syncLyricsUI();
  syncWaveformUI();
  updateMediaSessionPlaybackState();
});

$('volBar')?.addEventListener('input', () => {
  applyMusicVolume(Number($('volBar').value), { persist: true });
});

$('musicVolSlider')?.addEventListener('input', () => {
  applyMusicVolume(Number($('musicVolSlider').value), { persist: true });
});

$('djVolSlider')?.addEventListener('input', () => {
  applyDjVolume(Number($('djVolSlider').value), { persist: true });
});

// --- Chat History Rendering, Hotline Call-In & Instant Controls ---
function renderMessages() {
  const container = $('chatMessages');
  if (!container) return;
  const sysStrip = $('systemStrip');
  const welcome = $('welcomeBlock');
  const activeTrack = appState.currentIndex >= 0 ? appState.queue[appState.currentIndex] : null;
  const activeTrackId = activeTrack ? String(activeTrack.id) : null;

  container.innerHTML = '';
  if (sysStrip) container.appendChild(sysStrip);

  if (!appState.messages.length) {
    if (welcome) {
      container.appendChild(welcome);
      welcome.classList.remove('hidden');
    }
    return;
  }

  const userName = appState.settings.userCallName || appState.user?.nickname || 'YOU';
  const radioName = appState.settings.radioName || 'ChrisFM';

  for (const m of appState.messages) {
    if (m.role === 'dj' && !String(m.text || '').trim() && !(m.tracks && m.tracks.length)) {
      continue;
    }
    const isDj = m.role === 'dj';
    const entry = document.createElement('article');
    entry.className = `log-entry ${isDj ? 'dj' : 'user'}`;
    const time = m.ts ? new Date(m.ts).toTimeString().slice(0, 5) : '--:--';

    let tracksHtml = '';
    if (m.tracks && m.tracks.length) {
      tracksHtml = `<div class="msg-tracks">${m.tracks
        .map((t) => {
          const isCurrent = Boolean(activeTrackId && String(t.id) === activeTrackId);
          return `
          <button type="button" class="track-tile ${isCurrent ? 'is-playing' : ''}" data-track-json='${escapeHtml(JSON.stringify(t))}'>
            <span class="tile-icon" aria-hidden="true">${isCurrent ? '▸' : '·'}</span>
            <span class="tile-info">
              <span class="tile-name">${escapeHtml(t.name)}${renderTrackBadges(t)}</span>
              <span class="tile-artist">${escapeHtml(t.artist || '')}</span>
            </span>
            <span class="tile-cue" aria-hidden="true">${isCurrent ? '[ON]' : '[▸]'}</span>
          </button>`;
        })
        .join('')}</div>`;
    }

    const msgSpoken = m.say || m.text || '';
    const normSpokenCmp = (s) => String(s || '').replace(/\s+/g, '');
    const isSpeakingThis =
      isDj &&
      isTtsPlaying() &&
      Boolean(msgSpoken) &&
      normSpokenCmp(appState.activeBroadcast?.text) === normSpokenCmp(msgSpoken);
    const speakerLabel = isDj ? m.hostName || radioName : userName;
    const bodyText = String(m.text || '').trim();

    if (isDj) {
      const partsJson = m.parts && m.parts.length ? escapeHtml(JSON.stringify(m.parts)) : '';
      const replayHtml =
        m.say || m.ttsUrl || partsJson
          ? `<button type="button" class="replay-pill ${isSpeakingThis ? 'playing' : ''}"
              data-tts="${escapeHtml(m.ttsUrl || '')}"
              data-parts='${partsJson}'
              data-say="${escapeHtml(msgSpoken)}"
              data-voice="${escapeHtml(m.voice || '')}"
              data-host-id="${escapeHtml(m.hostId || m.persona || '')}"
              data-host-name="${escapeHtml(m.hostName || '')}"
              data-segment-title="${escapeHtml(m.segmentTitle || '')}"
              data-segment-type="${escapeHtml(m.segmentType || '')}">
              ${isSpeakingThis ? '● 正在说' : '▶ 重播'}
             </button>`
          : '';
      entry.innerHTML = `
        <div class="log-head">
          <span class="log-ts">${escapeHtml(time)}</span>
          <span class="log-speaker">${escapeHtml(speakerLabel)}</span>
          ${replayHtml}
        </div>
        ${bodyText ? `<div class="log-body">${escapeHtml(bodyText)}</div>` : ''}
        ${tracksHtml}`;
    } else {
      entry.innerHTML = `
        <div class="log-head">
          <span class="log-ts">${escapeHtml(time)}</span>
          <span class="log-speaker">${escapeHtml(speakerLabel)}</span>
        </div>
        ${bodyText ? `<div class="log-body">${escapeHtml(bodyText)}</div>` : ''}`;
    }
    container.appendChild(entry);
  }

  container.querySelectorAll('.track-tile').forEach((tile) => {
    if (isPublicListener()) {
      tile.setAttribute('aria-disabled', 'true');
      tile.setAttribute('tabindex', '-1');
    }
    tile.addEventListener('click', () => {
      if (isPublicListener()) return;
      try {
        const track = JSON.parse(tile.dataset.trackJson);
        playOrJumpTrack(track);
      } catch {}
    });
  });

  container.querySelectorAll('.replay-pill').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (isPublicListener()) return;
      const say = btn.dataset.say;
      const hostId = btn.dataset.hostId || appState.activeHost?.id || appState.settings.persona;
      const hostName = btn.dataset.hostName || resolveHostById(hostId)?.name || appState.activeHost?.name || '';
      const segmentTitle = btn.dataset.segmentTitle || '';
      const segmentType = btn.dataset.segmentType || '';
      const customSpeaker = (appState.settings.customSpeaker || '').trim();

      let parsedParts = null;
      if (btn.dataset.parts) {
        try {
          parsedParts = JSON.parse(btn.dataset.parts);
        } catch {}
      }

      if (parsedParts && parsedParts.length && parsedParts.some((p) => p.ttsUrl)) {
        playDjParts(parsedParts, {
          text: say,
          hostId,
          hostName,
          segmentTitle,
          segmentType,
          openOverlay: false,
          isReplay: true,
        });
        return;
      }

      let ttsUrl = btn.dataset.tts;
      let voice = btn.dataset.voice;

      if (!ttsUrl) {
        setStatus('正在合成语音…');
        try {
          const res = await fetch('/api/tts/speak', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: say, persona: hostId, customSpeaker }),
          });
          const data = await res.json();
          if (res.ok && data.url) {
            ttsUrl = data.url;
            voice = data.voice || voice;
            btn.dataset.tts = ttsUrl;
          }
        } catch {}
      }

      playDjVoice(ttsUrl, say, voice, {
        openOverlay: false,
        isReplay: true,
        hostId,
        hostName,
        segmentTitle,
        segmentType,
      });
    });
  });

  container.scrollTop = container.scrollHeight;
}

function handleInstantControl(control) {
  if (!control || !control.action) return;
  const action = String(control.action).toLowerCase();

  if (action === 'next') {
    if (isAdminPublicShared()) {
      sendAdminLiveControl('next');
      flashStrip('已为你切到下一首');
      return;
    }
    if (appState.currentIndex + 1 < appState.queue.length) {
      advanceNextManual();
      flashStrip('已为你切到下一首');
    } else if (appState.queue.length) {
      flashStrip('已是队列最后一首，正在为你续播…');
      handleTrackEnded();
    } else {
      flashStrip('队列为空，点击「▶ 开播」启动电台');
    }
    return;
  }

  if (action === 'pause') {
    if (isAdminPublicShared()) {
      sendAdminLiveControl('pause');
      flashStrip('已暂停音乐播放');
      return;
    }
    if (!musicAudio.paused) musicAudio.pause();
    renderStation();
    flashStrip('已暂停音乐播放');
    return;
  }

  if (action === 'resume') {
    clearSleepStop({ syncServer: true });
    resumeAudioGraph();
    if (isAdminPublicShared()) {
      sendAdminLiveControl('resume');
      flashStrip('已恢复播放');
      return;
    }
    if (!musicAudio.src) {
      if (appState.queue.length) {
        playTrackAt(Math.max(0, appState.currentIndex));
        flashStrip('已开始播放');
      } else {
        startRadioStation({ auto: false });
      }
      return;
    }
    setMusicLevel(currentMusicLevel());
    setMusicFade(1);
    musicAudio.play().then(renderStation).catch(() => renderStation());
    flashStrip('已恢复播放');
    return;
  }

  if (action === 'volume') {
    let delta = toFiniteOrNull(control.delta);
    if (delta === null || delta === 0) delta = 10;
    if (Math.abs(delta) <= 1) delta = Math.round(delta * 100);
    const current = clampPct(appState.settings.musicVolume, 80);
    const nextVol = clampPct(current + delta, current);
    applyMusicVolume(nextVol, { persist: true });
    flashStrip(`音乐音量已调至 ${nextVol}%`);
  }
}

function isLikelyInstantControlText(text) {
  return /^(下一首|切歌|换一首|skip|next|暂停|pause|继续|播放|resume|大声一点|小声一点|声音大点|声音小点|音量大|音量小)$/i.test(
    String(text || '').trim()
  );
}

function resolveActiveCaller(result = false) {
  if (callerPlaybackTimer) {
    clearTimeout(callerPlaybackTimer);
    callerPlaybackTimer = null;
  }
  const res = activeCallerResolve;
  activeCallerResolve = null;
  if (typeof res === 'function') {
    try {
      res(result);
    } catch {}
  }
}

function stopCallerAudio() {
  callerSeq += 1;
  callerAudio.onended = null;
  callerAudio.onerror = null;
  if (!callerAudio.paused) callerAudio.pause();
  callerAudio.removeAttribute('src');
  resolveActiveCaller(false);
}

function playCallerVoiceAsync(text) {
  stopCallerAudio();
  const mySeq = ++callerSeq;
  return new Promise((resolve) => {
    let settled = false;
    const settle = (ok) => {
      if (settled) return;
      settled = true;
      if (activeCallerResolve === settle) {
        activeCallerResolve = null;
      }
      if (callerPlaybackTimer) {
        clearTimeout(callerPlaybackTimer);
        callerPlaybackTimer = null;
      }
      resolve(ok);
    };
    activeCallerResolve = settle;

    (async () => {
      try {
        const res = await fetch('/api/tts/caller', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text }),
        });
        if (mySeq !== callerSeq) return settle(false);
        const data = await res.json();
        if (!res.ok || !data.url || mySeq !== callerSeq) return settle(false);

        callerAudio.volume = getDjTargetVol();
        callerAudio.src = data.url;

        callerAudio.onended = () => {
          if (mySeq !== callerSeq) return settle(false);
          callerPlaybackTimer = setTimeout(() => {
            callerPlaybackTimer = null;
            settle(mySeq === callerSeq);
          }, 320);
        };
        callerAudio.onerror = () => settle(false);

        await callerAudio.play();
        if (mySeq !== callerSeq) return settle(false);
        duckMusicSmooth();
      } catch {
        settle(false);
      }
    })();
  });
}

async function startRadioStation({ auto = false } = {}) {
  if (isPublicListener()) return;
  if (auto && appState.sleepStopped) return;
  if (!auto) {
    clearSleepStop({ syncServer: true });
  }
  if (appState.startingStation) return;
  const myEpoch = bumpTrackActionEpoch();
  if (appState.activePlaylistSession?.active) {
    appState.activePlaylistSession = null;
    renderPlaylistSessionBar();
  }
  appState.startingStation = true;
  appState.started = true;
  programClientHooks?.hideSeriesOptions?.();
  renderStation();
  updateLiveTicker('正在为你调频、接入天气与策展曲目…', undefined, { preserveBase: false });

  try {
    const res = await fetch('/api/radio/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ auto, queueIds: getQueueIds() }),
    });
    if (myEpoch !== trackActionEpoch) return;
    const data = await res.json();
    if (myEpoch !== trackActionEpoch) return;
    if (!res.ok) throw new Error(data.error || '开播失败');

    if (data.featureEnded?.ended) {
      programClientHooks?.setActiveFeature?.(null);
    }
    if (data.activeStationId) {
      appState.activeStationId = data.activeStationId;
      appState.settings.activeStationId = data.activeStationId;
      fmTuner?.setActiveStation?.(data.activeStationId, { silent: true });
      const matchedSt = appState.stations.find((s) => s.id === data.activeStationId);
      if (matchedSt) handleStationPreview(matchedSt, { locked: true, dragging: false });
    }
    if (data.readyBridges) {
      ingestBridgesPayload(data.readyBridges);
    }
    if (data.weather) {
      appState.weather = data.weather;
      renderWeatherStrip();
      syncWeatherFx();
    }
    if (data.host) {
      setActiveHost(data.host);
    }
    if (Array.isArray(data.stations) && data.stations.length) {
      applyStationsUI(data.stations, data.stationId || appState.activeStationId);
    }
    if (data.messages) {
      applyServerMessages(data.messages);
    }

    const dj = data.dj;
    const tracks = data.tracks?.length ? data.tracks : dj?.tracks || [];
    const parts = normalizeDjParts(dj?.parts, dj?.say || dj?.text, dj?.ttsUrl);
    const hasSpokenOpening = parts.length > 0 && dj?.segmentType !== 'silence' && appState.settings.ttsEnabled !== false;

    if (isAdminPublicShared()) {
      if (tracks.length || data.live) {
        applyAdminLiveOrResync(data, { forceAudioSync: true });
      } else if (parts.length && dj?.segmentType !== 'silence') {
        playDjFromObj(dj, {
          hostId: dj?.hostId || data.host?.id,
          hostName: dj?.hostName || data.host?.name,
          segmentType: dj?.segmentType || 'cold_open',
        });
      }
      renderMessages();
      return;
    }

    if (tracks.length) {
      appState.queue = [...tracks];
      appState.currentIndex = -1;
      renderQueue();
      requestPreload(tracks.slice(0, 3));
      requestBridges(appState.queue, 0);
      prefetchNextTrackLyrics(0);
      if (hasSpokenOpening) {
        transitionToTrack(0, { narration: dj, voiceFirst: true, immediate: !isMusicPlaying() });
      } else {
        transitionToTrack(0, { narration: parts.length ? dj : null, immediate: !isMusicPlaying() });
      }
    } else if (parts.length && dj?.segmentType !== 'silence') {
      playDjFromObj(dj, {
        hostId: dj?.hostId || data.host?.id,
        hostName: dj?.hostName || data.host?.name,
        segmentType: dj?.segmentType || 'cold_open',
      });
    }

    renderMessages();
  } catch (err) {
    if (myEpoch !== trackActionEpoch) return;
    setStatus(`开播失败：${err.message}`, { error: true });
  } finally {
    appState.startingStation = false;
    renderStation();
  }
}

$('retuneBtn')?.addEventListener('click', () => {
  if (isPublicListener()) return;
  startRadioStation({ auto: false });
});

function syncSendBtnState() {
  const hasText = Boolean(($('chatInput')?.value || '').trim());
  $('sendBtn')?.classList.toggle('has-text', hasText);
}

$('chatInput')?.addEventListener('input', syncSendBtnState);

// OPT-03 + P2/G3: keep #chatInput enabled & focused; NEVER play chime or duck music before voice speaks
async function sendChat(text) {
  const clean = (text || '').trim();
  if (!clean) return;
  if (isPublicListener()) {
    return await sendPublicHotline(clean);
  }
  const input = $('chatInput');
  if (input) {
    input.value = '';
    syncSendBtnState();
    input.focus();
  }

  programClientHooks?.hideSeriesOptions?.();
  resumeAudioGraph();

  appState.messages.push({ role: 'user', text: clean, ts: Date.now() });
  renderMessages();
  updateHistoryBadges();

  const hostName = appState.activeHost?.shortLabel || appState.activeHost?.name || '主播';
  const shortEcho = clean.length > 20 ? `${clean.slice(0, 20)}…` : clean;
  const myChatSeq = ++chatSeq;
  chatPendingCount += 1;
  appState.hotlinePending = chatPendingCount > 0;
  renderStation();
  updateLiveTicker(`${hostName} 正在看留言… · 「${shortEcho}」`, hostName, { preserveBase: false });

  // Optional parallel caller TTS (ducks ONLY once callerAudio.play() begins)
  const shouldPlayCaller =
    appState.settings.callerVoiceEnabled === true &&
    appState.settings.ttsEnabled !== false &&
    clean.length <= 140 &&
    !isLikelyInstantControlText(clean);

  const callerPromise = shouldPlayCaller ? playCallerVoiceAsync(clean) : Promise.resolve(false);

  try {
    const nowPlaying = appState.currentIndex >= 0 ? appState.queue[appState.currentIndex] : null;
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: clean, nowPlaying, queueIds: getQueueIds() }),
    });
    const data = await res.json();
    if (myChatSeq !== chatSeq) return;
    if (!res.ok) throw new Error(data.error || '请求失败');

    const unreadBefore = appState.unreadHistoryCount;
    if (Array.isArray(data.messages)) {
      applyServerMessages(data.messages);
    }

    if (data.control) {
      stopCallerAudio();
      restoreMusicSmooth();
      renderMessages();
      updateHistoryBadges();
      handleInstantControl(data.control);
      return;
    }

    if (data.featureEnded?.ended) {
      programClientHooks?.setActiveFeature?.(null);
    }
    if (data.activeStationId) {
      appState.activeStationId = data.activeStationId;
      appState.settings.activeStationId = data.activeStationId;
      fmTuner?.setActiveStation?.(data.activeStationId, { silent: true });
      const matchedSt = appState.stations.find((s) => s.id === data.activeStationId);
      if (matchedSt) handleStationPreview(matchedSt, { locked: true, dragging: false });
    }

    const unreadDeltaFromServer = appState.unreadHistoryCount - unreadBefore;
    const djNorm = normalizeBroadcastCompareText(data.dj?.say || data.dj?.text);
    const serverMsgsContainDj = Boolean(
      Array.isArray(data.messages) &&
        djNorm &&
        data.messages.slice(-4).some((m) => m && m.role === 'dj' && normalizeBroadcastCompareText(m.say || m.text) === djNorm)
    );

    // Feature or themed long set started directly via hotline message
    if (data.feature && programClientHooks?.applyFeatureStartResponse) {
      applyChatClientActions(data);
      await callerPromise;
      if (myChatSeq !== chatSeq) return;
      programClientHooks.applyFeatureStartResponse(data, { replaceCurrent: true });
      if (!appState.historyOpen && unreadDeltaFromServer <= 0 && !serverMsgsContainDj) {
        appState.unreadHistoryCount += 1;
      }
      renderMessages();
      updateHistoryBadges();
      return;
    }

    const actionResult = applyChatClientActions(data);

    if (data.readyBridges) {
      ingestBridgesPayload(data.readyBridges);
    }

    const dj = data.dj;
    if (dj?.hostId || dj?.hostName) {
      setActiveHost({ id: dj.hostId, name: dj.hostName });
    }

    if (Array.isArray(data.seriesOptions) && data.seriesOptions.length) {
      programClientHooks?.showSeriesOptions?.(data.seriesOptions);
    }

    if (!appState.historyOpen && unreadDeltaFromServer <= 0 && !serverMsgsContainDj && (dj?.say || dj?.text)) {
      appState.unreadHistoryCount += 1;
    }
    renderMessages();
    updateHistoryBadges();

    // Wait for optional caller voice to complete before DJ replies
    await callerPromise;
    if (myChatSeq !== chatSeq) return;

    const parts = normalizeDjParts(dj?.parts, dj?.say || dj?.text, dj?.ttsUrl);
    const hasSpokenReply = parts.length > 0 && dj?.segmentType !== 'silence';

    if (actionResult.playlistTakeover) {
      applyPlaylistTakeover(actionResult.playlistTakeover.session, actionResult.playlistTakeover.tracks, {
        narration: hasSpokenReply ? dj : null,
        live: data.live || null,
      });
    } else if (dj?.tracks?.length && dj.action === 'play') {
      clearSleepStop({ syncServer: true });
      if (appState.activePlaylistSession?.active) {
        appState.activePlaylistSession = null;
        renderPlaylistSessionBar();
      }
      if (isAdminPublicShared()) {
        applyAdminLiveOrResync(data, { forceAudioSync: true });
      } else {
        enqueueAndPlay(dj.tracks, true, {
          narration: hasSpokenReply ? dj : null,
        });
      }
    } else if (hasSpokenReply) {
      playDjParts(parts, {
        text: dj?.say || dj?.text,
        ttsUrl: dj?.ttsUrl,
        voiceLabel: dj?.voice,
        hostId: dj?.hostId,
        hostName: dj?.hostName,
        segmentTitle: dj?.segmentTitle || '',
        segmentType: dj?.segmentType || 'call_in',
        openOverlay: false,
      });
    } else {
      restoreMusicSmooth();
    }
  } catch (err) {
    if (myChatSeq !== chatSeq) return;
    stopCallerAudio();
    restoreMusicSmooth();
    appState.messages.push({ role: 'dj', text: `刚刚信号断了一下：${err.message}`, ts: Date.now() });
    renderMessages();
    setStatus(`信号波动：${err.message}`, { error: true });
  } finally {
    chatPendingCount = Math.max(0, chatPendingCount - 1);
    appState.hotlinePending = chatPendingCount > 0;
    renderStation();
  }
}

$('chatForm')?.addEventListener('submit', (e) => {
  e.preventDefault();
  sendChat($('chatInput')?.value || '');
});

document.querySelectorAll('.chip-btn[data-prompt]').forEach((chip) => {
  chip.addEventListener('click', () => sendChat(chip.dataset.prompt));
});

// --- SSE Live Events Client (`/api/events`) ---
let sseReconnectTimer = null;

function clearSseReconnectTimer() {
  if (sseReconnectTimer) {
    clearTimeout(sseReconnectTimer);
    sseReconnectTimer = null;
  }
}

function connectEvents() {
  if (typeof EventSource === 'undefined') return;
  clearSseReconnectTimer();
  if (appState.eventSource) {
    try {
      appState.eventSource.close();
    } catch {}
    appState.eventSource = null;
  }

  try {
    const qs = new URLSearchParams();
    if (appState.listenerClientId) qs.set('clientId', appState.listenerClientId);
    if (appState.listenerName) qs.set('name', appState.listenerName);
    const es = new EventSource(`/api/events?${qs.toString()}`);
    appState.eventSource = es;

    es.onopen = () => {
      clearSseReconnectTimer();
      const isReconnect = appState.sseConnectedCount > 0;
      appState.sseConnectedCount += 1;
      if (isReconnect) {
        if (isPublicSharedMode()) {
          resyncLiveFromServer({ forceAudioSync: true, silent: true });
        } else {
          loadState({ bootAutoStart: false });
        }
      }
    };

    es.addEventListener('live-session', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        if (data && typeof data.clientId === 'string' && data.clientId) {
          appState.listenerClientId = data.clientId;
        }
        if (data && typeof data.connToken === 'string' && data.connToken) {
          appState.listenerConnToken = data.connToken;
          // If listener already submitted a nickname before SSE connToken arrived, sync it now
          if (isPublicListener() && appState.listenerName && appState.listenerClientId) {
            fetch('/api/live/listener-name', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                clientId: appState.listenerClientId,
                connToken: appState.listenerConnToken,
                username: appState.listenerName,
              }),
            }).catch(() => {});
          }
        }
      } catch {}
    });

    es.addEventListener('live-state', (ev) => {
      try {
        const snap = JSON.parse(ev.data);
        if (snap && typeof snap === 'object') {
          applyLiveSnapshot(snap);
        }
      } catch {}
    });

    es.addEventListener('live-sync', (ev) => {
      try {
        const sync = JSON.parse(ev.data);
        if (sync && typeof sync === 'object') {
          handleLiveSync(sync);
        }
      } catch {}
    });

    es.addEventListener('live-broadcast', (ev) => {
      try {
        const bc = JSON.parse(ev.data);
        if (bc && typeof bc === 'object') {
          handleLiveBroadcast(bc);
        }
      } catch {}
    });

    es.addEventListener('listeners-updated', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        const cnt = toFiniteOrNull(data?.count);
        if (cnt !== null && cnt >= 0) {
          renderListenerCount(cnt);
        }
      } catch {}
    });

    es.addEventListener('hotline-updated', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        if (data?.hotline && isPublicSharedMode()) {
          const hl = data.hotline;
          if (hl.status === 'queued') {
            const label = hl.kind === 'band_feature' && hl.targetBand ? `「${hl.targetBand}」特辑` : '点播热线';
            setStatus(`听众「${hl.username}」的${label}已排播`);
          }
        }
      } catch {}
    });

    es.addEventListener('bridge-ready', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        const key = data?.key || (data?.prevId && data?.nextId ? `${data.prevId}->${data.nextId}` : '');
        if (key) {
          appState.bridges[key] = data;
          pruneSessionMemory();
          syncWaveformUI();

          // If user recently manually clicked Next and this bridge just arrived in the intro window, air it softly
          if (isPublicSharedMode()) return;
          if (appState.pendingManualIntroKey === key) {
            maybeConsumePendingManualIntro({ maxElapsedSec: 16 });
          }
        }
      } catch {}
    });

    es.addEventListener('weather-update', (ev) => {
      try {
        const weather = JSON.parse(ev.data);
        if (weather && typeof weather === 'object') {
          appState.weather = weather;
          renderWeatherStrip();
          syncWeatherFx();
        }
      } catch {}
    });

    es.addEventListener('stations-updated', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        if (Array.isArray(data?.stations) && data.stations.length) {
          applyStationsUI(data.stations, appState.activeStationId, data);
        }
        renderEnrichStatusUI();
      } catch {}
    });

    es.addEventListener('station-tuned', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        if (!data) return;
        if (Array.isArray(data.stations) && data.stations.length) {
          applyStationsUI(data.stations, data.stationId || appState.activeStationId, data);
        } else if (data.stationId) {
          const st = data.station || getActiveStation(data.stationId);
          appState.activeStationId = st.id;
          appState.settings.activeStationId = st.id;
          fmTuner?.setActiveStation?.(st.id, { silent: true });
          handleStationPreview(st);
        }
      } catch {}
    });

    es.addEventListener('station-drifted', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        if (data) applyStationDrift(data);
      } catch {}
    });

    es.addEventListener('enrichment-progress', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        if (data && typeof data === 'object') {
          appState.enrichStatus = { ...appState.enrichStatus, ...data };
          renderEnrichStatusUI();
        }
      } catch {}
    });

    es.addEventListener('sleep-timer-updated', (ev) => {
      try {
        if (isPublicListener()) return;
        const data = JSON.parse(ev.data);
        if (data && typeof data === 'object') {
          applySleepTimerState(data, { fromServer: true });
        }
      } catch {}
    });

    es.addEventListener('blocklist-updated', (ev) => {
      try {
        if (isPublicListener()) return;
        const data = JSON.parse(ev.data);
        if (data && typeof data === 'object') {
          appState.blocklist = normalizeBlocklistLocal(data);
          pruneBlockedFromQueue(appState.blocklist, { skipCurrentIfBlocked: false });
          renderBlocklist();
        }
      } catch {}
    });

    es.addEventListener('playlist-session-started', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        const sess = data && typeof data === 'object' ? data.playlistSession || data : null;
        if (sess && sess.playlistName) {
          appState.activePlaylistSession = { ...sess, active: true };
          renderPlaylistSessionBar();
        }
      } catch {}
    });

    es.addEventListener('playlist-session-ended', () => {
      appState.activePlaylistSession = null;
      renderPlaylistSessionBar();
    });

    es.addEventListener('hourly-check', (ev) => {
      try {
        if (appState.sleepStopped) return;
        if (isPublicSharedMode()) return;
        const data = JSON.parse(ev.data);
        if (!data) return;
        if (data.host) setActiveHost(data.host);
        if (data.weather) {
          appState.weather = data.weather;
          renderWeatherStrip();
          syncWeatherFx();
        }

        if (Array.isArray(data.tracks) && data.tracks.length) {
          const insertAt = appState.currentIndex >= 0 ? appState.currentIndex + 1 : appState.queue.length;
          if (data.shouldShift && appState.queue.length > insertAt) {
            appState.queue.splice(insertAt, 0, ...data.tracks);
          } else {
            appState.queue.push(...data.tracks);
          }
          renderQueue();
          requestPreload(data.tracks.slice(0, 3));
          requestBridges(appState.queue, Math.max(0, appState.currentIndex));
          prefetchNextTrackLyrics(appState.currentIndex >= 0 ? appState.currentIndex + 1 : 0);
        }

        const dj = data.dj;
        if (dj && !isAnyVoicePlaying()) {
          const parts = normalizeDjParts(dj.parts, dj.say || dj.text, dj.ttsUrl);
          if (parts.length && dj.segmentType !== 'silence') {
            appState.messages.push({
              role: 'dj',
              text: dj.text || dj.say || parts.map((p) => p.text).join(' '),
              say: dj.say || dj.text,
              parts,
              hostId: dj.hostId || data.host?.id,
              hostName: dj.hostName || data.host?.name,
              segmentTitle: dj.segmentTitle || '整点气象播报',
              segmentType: dj.segmentType || 'hourly',
              tracks: data.tracks || [],
              ts: Date.now(),
            });
            if (!appState.historyOpen) appState.unreadHistoryCount += 1;
            pruneSessionMemory();
            renderMessages();
            updateHistoryBadges();

            playDjParts(parts, {
              text: dj.say || dj.text,
              ttsUrl: dj.ttsUrl,
              hostId: dj.hostId || data.host?.id,
              hostName: dj.hostName || data.host?.name,
              segmentTitle: dj.segmentTitle || '整点气象播报',
              segmentType: dj.segmentType || 'hourly',
              openOverlay: false,
            });
          }
        }
      } catch {}
    });

    es.onerror = () => {
      if (es.readyState === EventSource.CLOSED) {
        clearSseReconnectTimer();
        sseReconnectTimer = setTimeout(() => {
          sseReconnectTimer = null;
          connectEvents();
        }, 5000);
      }
    };
    programClientHooks?.bindSseHandlers?.(es);
  } catch {}
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    clearSseReconnectTimer();
    if (!appState.eventSource || appState.eventSource.readyState === EventSource.CLOSED) {
      connectEvents();
    }
    if (isPublicSharedMode()) {
      resyncLiveFromServer({ forceAudioSync: true, silent: true });
    } else {
      loadState({ bootAutoStart: false });
    }
  });
}

// --- NetEase QR Login ---
async function startQrLogin() {
  const myQrSeq = ++qrLoginSeq;
  openModal('qrModal');
  if ($('qrStatusText')) $('qrStatusText').textContent = '正在生成网易云二维码...';
  if ($('qrImg')) $('qrImg').src = '';

  if (appState.qrPollTimer) {
    clearInterval(appState.qrPollTimer);
    appState.qrPollTimer = null;
  }

  try {
    const res = await fetch('/api/auth/qr/create');
    const data = await res.json();
    if (myQrSeq !== qrLoginSeq || $('qrModal')?.classList.contains('hidden')) return;
    if (!res.ok) throw new Error(data.error || '生成失败');

    if ($('qrImg')) $('qrImg').src = data.qrimg;
    if ($('qrStatusText')) $('qrStatusText').textContent = '请使用网易云音乐 App 扫码';

    let pollBusy = false;
    appState.qrPollTimer = setInterval(async () => {
      if (myQrSeq !== qrLoginSeq || $('qrModal')?.classList.contains('hidden')) {
        if (appState.qrPollTimer) {
          clearInterval(appState.qrPollTimer);
          appState.qrPollTimer = null;
        }
        return;
      }
      if (pollBusy) return;
      pollBusy = true;
      try {
        const chk = await fetch(`/api/auth/qr/check?key=${encodeURIComponent(data.key)}`);
        const st = await chk.json();
        if (myQrSeq !== qrLoginSeq) return;
        if (st.code === 800) {
          if ($('qrStatusText')) $('qrStatusText').textContent = '二维码已过期，请点击刷新';
          clearInterval(appState.qrPollTimer);
          appState.qrPollTimer = null;
        } else if (st.code === 802) {
          if ($('qrStatusText')) {
            $('qrStatusText').textContent = `已扫码（${st.nickname || ''}），请在手机上点击确认登录`;
          }
        } else if (st.code === 803) {
          clearInterval(appState.qrPollTimer);
          appState.qrPollTimer = null;
          if ($('qrStatusText')) $('qrStatusText').textContent = '登录成功！正在同步你的网易云歌单...';
          await loadState({ bootAutoStart: false });
          await syncLibrary();
          refreshOnboardingLibraryUI();
          setTimeout(() => closeModal('qrModal'), 700);
        }
      } catch {} finally {
        pollBusy = false;
      }
    }, 2000);
  } catch (err) {
    if (myQrSeq !== qrLoginSeq) return;
    if ($('qrStatusText')) $('qrStatusText').textContent = `二维码加载失败：${err.message}`;
  }
}

// OPT-05: top-bar auth chip is the single explicit Settings entry (with ⚙ badge)
$('authBtn')?.addEventListener('click', () => openProfileModal('console'));
$('consoleLoginBtn')?.addEventListener('click', () => startQrLogin());

$('refreshQrBtn')?.addEventListener('click', startQrLogin);

// --- Library Sync & Distill ---
async function syncLibrary() {
  const btn = $('syncLibBtn');
  const obBtn = $('obSyncLibBtn');
  if (btn) btn.disabled = true;
  if (obBtn) obBtn.disabled = true;
  setStatus('正在同步网易云歌单…');
  try {
    const res = await fetch('/api/library/sync', { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '同步失败');
    if (Array.isArray(data.stations) && data.stations.length) {
      applyStationsUI(data.stations, appState.activeStationId);
    }
    if (data.enrichStatus && typeof data.enrichStatus === 'object') {
      appState.enrichStatus = { ...appState.enrichStatus, ...data.enrichStatus };
      renderEnrichStatusUI();
    }
    await loadState({ bootAutoStart: false });
    refreshOnboardingLibraryUI();
    setStatus(`已同步 ${data.songCount} 首曲目`);
  } catch {
    setStatus('歌单同步失败', { error: true });
  } finally {
    if (btn) btn.disabled = false;
    if (obBtn) obBtn.disabled = false;
  }
}

async function distillTaste() {
  const btn = $('distillBtn');
  if (btn) {
    btn.disabled = true;
    btn.textContent = '蒸馏中…';
  }
  setStatus('正在蒸馏品味档案…');
  try {
    const res = await fetch('/api/library/distill', { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '蒸馏失败');

    if (typeof data.taste === 'string') {
      appState.taste = data.taste;
      appState.dnaDrafts.taste = data.taste;
    }
    if (typeof data.routines === 'string') {
      appState.routines = data.routines;
      appState.dnaDrafts.routines = data.routines;
    }
    if (typeof data.moodRules === 'string') {
      appState.moodRules = data.moodRules;
      appState.dnaDrafts.moodRules = data.moodRules;
    }
    if (Array.isArray(data.stations) && data.stations.length) {
      applyStationsUI(data.stations, appState.activeStationId);
    }

    await loadState({ bootAutoStart: false });
    appState.dnaDrafts = {
      taste: appState.taste || '',
      routines: appState.routines || '',
      moodRules: appState.moodRules || '',
    };
    switchDnaTab(appState.activeDnaTab, { saveCurrent: false });
    refreshProfileCardView();

    const songCount = data.songCount ?? appState.stats.songs;
    const playlistCount = data.playlistCount ?? appState.stats.playlists;
    if (appState.user && songCount && $('modalLibSummary')) {
      $('modalLibSummary').textContent = `当前账号：${appState.user.nickname}（已蒸馏 ${playlistCount} 个歌单 / ${songCount} 首歌）`;
    }
    setStatus(songCount ? `品味档案已更新 · ${songCount} 首歌` : '品味档案已更新');
  } catch (err) {
    setStatus(`蒸馏失败：${err.message}`, { error: true });
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = '蒸馏品味';
    }
  }
}

$('syncLibBtn')?.addEventListener('click', syncLibrary);
$('distillBtn')?.addEventListener('click', distillTaste);

$('logoutBtn')?.addEventListener('click', async () => {
  await fetch('/api/auth/logout', { method: 'POST' });
  await loadState({ bootAutoStart: false });
  closeModal('profileModal');
});

// --- Profile Card 3D Rotating Dot-Matrix Sphere & Genre Tags ---
function parseTasteTags(md) {
  if (!md) return ['JAZZ-HIPHOP', 'INDIE ROCK', 'AMBIENT', 'MATH ROCK', 'LATE NIGHT R&B'];
  const sectionMatch = md.match(/##\s*核心标签[^\r\n]*[\r\n]+([\s\S]*?)(?=\r?\n##\s|$)/);
  if (!sectionMatch) return ['JAZZ-HIPHOP', 'INDIE', 'ELECTRONIC', 'LATE NIGHT'];

  const rawTokens = sectionMatch[1]
    .split(/[\r\n，,、/|·•]+/)
    .map((s) =>
      s
        .replace(/^[\s\-*#`>]+/, '')
        .replace(/[`*_]+/g, '')
        .trim()
    )
    .filter((s) => s && s.length <= 28);

  const unique = [];
  const seen = new Set();
  for (const tag of rawTokens) {
    const key = tag.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(tag);
    }
    if (unique.length >= 10) break;
  }
  return unique.length ? unique : ['JAZZ-HIPHOP', 'INDIE', 'ELECTRONIC', 'LATE NIGHT'];
}

function refreshProfileCardView() {
  const nick = appState.settings.userCallName || appState.user?.nickname || 'Chris';
  if ($('profileOwnerLine')) $('profileOwnerLine').textContent = `${nick} 的私人 DJ，会打碟的品味档案 🎧`;
  if ($('profileTracksStat')) $('profileTracksStat').textContent = appState.stats.songs ? String(appState.stats.songs) : '∞';
  if ($('profileSignature')) {
    $('profileSignature').textContent = `${(appState.settings.radioName || 'CHRISFM').toUpperCase()} × ${nick.toUpperCase()}`;
  }
  if ($('profileGenreTags')) {
    $('profileGenreTags').innerHTML = parseTasteTags(appState.taste)
      .map((tag) => `<span class="genre-chip">${escapeHtml(tag.toUpperCase())}</span>`)
      .join('');
  }
}

function startGlobeAnim() {
  const canvas = $('globeCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  const pts = [];
  const rings = 12;

  for (let i = 1; i < rings; i++) {
    const phi = (i / rings) * Math.PI;
    const count = Math.max(8, Math.round(24 * Math.sin(phi)));
    for (let j = 0; j < count; j++) {
      const theta = (j / count) * Math.PI * 2;
      pts.push({
        x: Math.sin(phi) * Math.cos(theta),
        y: Math.cos(phi),
        z: Math.sin(phi) * Math.sin(theta),
      });
    }
  }

  let angle = 0;
  function draw() {
    if ($('profileModal')?.classList.contains('hidden') || $('profileTabView')?.classList.contains('hidden')) {
      appState.globeRaf = null;
      return;
    }
    ctx.clearRect(0, 0, w, h);
    angle += 0.006;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    const tilt = 0.35;
    const cosT = Math.cos(tilt);
    const sinT = Math.sin(tilt);
    const R = 148;
    const cx = w * 0.54;
    const cy = h * 0.56;

    const dotRgb = '243, 243, 243';
    for (const p of pts) {
      const rx = p.x * cosA - p.z * sinA;
      const rz = p.x * sinA + p.z * cosA;
      const ry = p.y * cosT - rz * sinT;
      const fz = p.y * sinT + rz * cosT;
      const alpha = Math.max(0.04, (fz + 1) * 0.22);
      const radius = 1.0 + (fz + 1) * 0.5;
      ctx.fillStyle = `rgba(${dotRgb}, ${alpha.toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(cx + rx * R, cy + ry * R, radius, 0, Math.PI * 2);
      ctx.fill();
    }
    appState.globeRaf = requestAnimationFrame(draw);
  }
  cancelAnimationFrame(appState.globeRaf);
  draw();
}

// --- Voice Live Audition (`POST /api/tts/preview`) ---
function updatePreviewButtonsUI() {
  const { target, loading, playing } = appState.previewState;
  document.querySelectorAll('.voice-preview-btn').forEach((btn) => {
    const pid = btn.dataset.previewPid;
    const isTarget = target === pid;
    btn.classList.toggle('playing', isTarget && playing);
    btn.classList.toggle('loading', isTarget && loading);
    if (isTarget && playing) {
      btn.textContent = '■ 试听中';
    } else if (isTarget && loading) {
      btn.textContent = '… 加载中';
    } else {
      btn.textContent = '▶ 试听';
    }
  });

  const customBtn = $('previewCustomSpeakerBtn');
  if (customBtn) {
    const isCustom = target === '__custom__';
    customBtn.classList.toggle('accent', isCustom && playing);
    if (isCustom && playing) {
      customBtn.textContent = '■ 试听中';
    } else if (isCustom && loading) {
      customBtn.textContent = '… 加载中';
    } else {
      customBtn.textContent = '▶ 试听';
    }
  }
}

function stopVoicePreview({ restoreMusic = true } = {}) {
  previewRequestSeq += 1;
  previewAudio.onended = null;
  previewAudio.onerror = null;
  if (!previewAudio.paused) {
    previewAudio.pause();
  }
  previewAudio.removeAttribute('src');
  try {
    previewAudio.load();
  } catch {}
  appState.previewState = { target: null, loading: false, playing: false };
  updatePreviewButtonsUI();
  if (restoreMusic) {
    restoreMusicSmooth();
  }
}

async function auditionVoice(target, { customSpeaker = '' } = {}) {
  const sameActive =
    appState.previewState.target === target &&
    (appState.previewState.loading || appState.previewState.playing);
  if (sameActive) {
    stopVoicePreview({ restoreMusic: true });
    return;
  }

  stopVoicePreview({ restoreMusic: false });
  if (isTtsPlaying()) {
    stopDjSpeech({ restoreMusic: false });
  }

  const reqSeq = previewRequestSeq;
  appState.previewState = { target, loading: true, playing: false };
  updatePreviewButtonsUI();

  const hostId = target === '__custom__' ? appState.activeHost?.id || 'hean' : target;

  try {
    const payload = { persona: hostId };
    if (customSpeaker) payload.customSpeaker = customSpeaker;
    const res = await fetch('/api/tts/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (reqSeq !== previewRequestSeq) return;
    if (!res.ok || !data.url) throw new Error(data.error || '试听音频生成失败');

    previewAudio.volume = getDjTargetVol();
    previewAudio.src = data.url;
    previewAudio.onended = () => {
      if (reqSeq !== previewRequestSeq) return;
      stopVoicePreview({ restoreMusic: true });
    };
    previewAudio.onerror = () => {
      if (reqSeq !== previewRequestSeq) return;
      stopVoicePreview({ restoreMusic: true });
      setStatus('音色试听失败', { error: true });
    };

    duckMusicSmooth();
    await previewAudio.play();
    if (reqSeq !== previewRequestSeq) return;

    appState.previewState = { target, loading: false, playing: true };
    updatePreviewButtonsUI();
  } catch {
    if (reqSeq !== previewRequestSeq) return;
    stopVoicePreview({ restoreMusic: true });
    setStatus('音色试听失败', { error: true });
  }
}

// --- Shared Host Roster Grid Builder (used by both CONSOLE & Onboarding Step 2) ---
function renderHostRosterGrid(container, { language, pinnedHost, onSelectPinned }) {
  if (!container) return;
  const lang = normalizeHostLang(language);
  const hosts = getHostsByLanguage(lang);
  const isSingleHost = hosts.length === 1;
  const isAuto = !isSingleHost && (!pinnedHost || !hosts.some((h) => h.id === pinnedHost));

  const autoCardHtml = isSingleHost
    ? ''
    : `
    <div class="persona-card full-span ${isAuto ? 'selected' : ''}" role="button" tabindex="0" data-host-pick="">
      <div class="persona-card-head">
        <div class="persona-card-title">自动随机轮班（推荐）</div>
        <span class="persona-pin-tag">${isAuto ? '● 自动轮班' : '点击切回轮班'}</span>
      </div>
      <div class="persona-card-sub">
        ${
          lang === 'en'
            ? '3 位欧美双语主播（Tim / Stokie / Dacey）按时段自然轮班，不会连续重复'
            : `${hosts.length} 位中文电台主播按时段自然轮班`
        }
      </div>
    </div>`;

  const hostCardsHtml = hosts
    .map((h) => {
      const pinned = isSingleHost || (!isAuto && pinnedHost === h.id);
      const roleSuffix = isSingleHost ? ' · 专属当班' : pinned ? ' · 已固定当班' : '';
      return `
      <div class="persona-card ${isSingleHost ? 'full-span ' : ''}${pinned ? 'selected' : ''}" role="button" tabindex="0" data-host-pick="${escapeHtml(h.id)}">
        <div class="persona-card-head">
          <div class="persona-card-title">${escapeHtml(h.label || h.name)}</div>
          <button type="button" class="voice-preview-btn" data-preview-pid="${escapeHtml(h.id)}" title="试听 ${escapeHtml(h.name)}">▶ 试听</button>
        </div>
        <div class="persona-card-sub">${escapeHtml(h.desc || '')}${roleSuffix}</div>
      </div>`;
    })
    .join('');

  container.innerHTML = autoCardHtml + hostCardsHtml;

  container.querySelectorAll('[data-host-pick]').forEach((card) => {
    const handlePick = () => {
      if (isSingleHost) {
        onSelectPinned(hosts[0].id);
        return;
      }
      const picked = card.dataset.hostPick || '';
      const nextPinned = picked && picked === pinnedHost ? '' : picked;
      onSelectPinned(nextPinned);
    };
    card.addEventListener('click', handlePick);
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        handlePick();
      }
    });
  });

  container.querySelectorAll('.voice-preview-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      auditionVoice(btn.dataset.previewPid);
    });
  });

  updatePreviewButtonsUI();
}

// --- 3-Tab Listener DNA Editor & Streamlined CONSOLE ---
const DNA_TAB_META = {
  taste: {
    label: '品味档案（可直接微调）',
    placeholder: '扫码登录并点击「蒸馏品味」，AI 会自动分析你的网易云红心与歌单生成品味档案。',
  },
  routines: {
    label: '作息节律（分时段选曲与播报节奏）',
    placeholder: '定义清晨 / 专注 / 午后 / 通勤 / 夜晚 / 深夜的音乐偏好与电台氛围。',
  },
  moodRules: {
    label: '情绪规则（情绪与场景映射规则）',
    placeholder: '定义「累了」「专注」「微醺」「夜驾」「下雨天」等关键词对应的风格与边界。',
  },
};

function switchDnaTab(tab, { saveCurrent = true } = {}) {
  const nextTab = DNA_TAB_META[tab] ? tab : 'taste';
  const textarea = $('tasteTextarea');
  if (saveCurrent && textarea) {
    appState.dnaDrafts[appState.activeDnaTab] = textarea.value;
  }
  appState.activeDnaTab = nextTab;
  document.querySelectorAll('[data-dna-tab]').forEach((btn) => {
    const active = btn.dataset.dnaTab === nextTab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  const meta = DNA_TAB_META[nextTab];
  if ($('dnaEditorLabel')) $('dnaEditorLabel').textContent = meta.label;
  if (textarea) {
    textarea.placeholder = meta.placeholder;
    textarea.value = appState.dnaDrafts[nextTab] || '';
  }
}

document.querySelectorAll('[data-dna-tab]').forEach((btn) => {
  btn.addEventListener('click', () => switchDnaTab(btn.dataset.dnaTab, { saveCurrent: true }));
});

function renderConsoleLanguageAndHosts() {
  document.querySelectorAll('#djLangSelector [data-lang-opt]').forEach((btn) => {
    const active = btn.dataset.langOpt === appState.consoleLang;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  renderHostRosterGrid($('personaGrid'), {
    language: appState.consoleLang,
    pinnedHost: appState.consolePinnedHost,
    onSelectPinned: (nextPinned) => {
      appState.consolePinnedHost = nextPinned;
      appState.settings.djLanguage = appState.consoleLang;
      appState.settings.pinnedHost = nextPinned;
      if (nextPinned) {
        const h = resolveHostById(nextPinned);
        if (h) setActiveHost(h);
      }
      renderConsoleLanguageAndHosts();
      const patch = {
        djLanguage: appState.consoleLang,
        pinnedHost: nextPinned,
      };
      if (nextPinned) {
        patch.persona = nextPinned;
      }
      clearClientBridges({ stopSpeaking: false });
      scheduleSettingsPersist(patch, { onSaved: () => refreshBridgesForCurrentQueue() });
      setStatus(nextPinned ? `已固定主播 · ${resolveHostById(nextPinned)?.shortLabel || nextPinned}` : '已切换为自动轮班');
    },
  });
}

document.querySelectorAll('#djLangSelector [data-lang-opt]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const nextLang = normalizeHostLang(btn.dataset.langOpt);
    if (nextLang === appState.consoleLang) return;
    appState.consoleLang = nextLang;
    // Clear pinnedHost if it doesn't belong to the newly chosen language pool
    const validInPool = getHostsByLanguage(nextLang).some((h) => h.id === appState.consolePinnedHost);
    if (!validInPool) appState.consolePinnedHost = '';
    appState.settings.djLanguage = nextLang;
    appState.settings.pinnedHost = appState.consolePinnedHost;
    const fallbackHost = getHostsByLanguage(nextLang)[0];
    if (fallbackHost) setActiveHost(fallbackHost);
    renderConsoleLanguageAndHosts();
    clearClientBridges({ stopSpeaking: false });
    scheduleSettingsPersist(
      {
        djLanguage: nextLang,
        pinnedHost: appState.consolePinnedHost,
      },
      { onSaved: () => refreshBridgesForCurrentQueue() }
    );
  });
});

$('previewCustomSpeakerBtn')?.addEventListener('click', (e) => {
  e.stopPropagation();
  const customId = ($('customSpeakerInput')?.value || '').trim();
  if (!customId) {
    $('customSpeakerInput')?.focus();
    setStatus('请先填写自定义音色 ID');
    return;
  }
  auditionVoice('__custom__', { customSpeaker: customId });
});

async function updateCityWeather(city, { statusEl = null, buttonEl = null } = {}) {
  const cleanCity = String(city || '').trim();
  if (!cleanCity) {
    if (statusEl) statusEl.textContent = '请先输入城市名（如 上海、杭州、北京）';
    return null;
  }
  const origLabel = buttonEl ? buttonEl.textContent : '';
  if (buttonEl) {
    buttonEl.disabled = true;
    buttonEl.textContent = '获取中…';
  }

  try {
    const res = await fetch('/api/location', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ city: cleanCity }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '定位或天气获取失败');

    if (data.location) {
      appState.settings.city = data.location.city || cleanCity;
      appState.settings.lat = data.location.lat ?? appState.settings.lat;
      appState.settings.lon = data.location.lon ?? appState.settings.lon;
    } else {
      appState.settings.city = cleanCity;
    }
    if (data.weather) {
      appState.weather = data.weather;
    }

    renderWeatherStrip();
    syncWeatherFx();
    setStatus(`已更新 ${appState.settings.city} 实况天气`);
    return data;
  } catch (err) {
    if (statusEl) statusEl.textContent = `获取失败：${err.message}`;
    setStatus(`天气获取失败：${err.message}`, { error: true });
    return null;
  } finally {
    if (buttonEl) {
      buttonEl.disabled = false;
      buttonEl.textContent = origLabel;
    }
  }
}

$('updateWeatherBtn')?.addEventListener('click', async () => {
  await updateCityWeather($('cityInput')?.value, {
    statusEl: $('consoleWeatherPreview'),
    buttonEl: $('updateWeatherBtn'),
  });
});

$('cityInput')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    $('updateWeatherBtn')?.click();
  }
});

$('weatherFxOverrideSelect')?.addEventListener('change', () => {
  const val = $('weatherFxOverrideSelect').value || 'auto';
  appState.settings.weatherFxOverride = val;
  appState.settings.weatherFxEnabled = val !== 'off';
  syncWeatherFx();
  scheduleSettingsPersist({ weatherFxOverride: val, weatherFxEnabled: val !== 'off' });
});

$('weatherIntensitySelect')?.addEventListener('change', () => {
  const intensity = clampWeatherIntensity($('weatherIntensitySelect').value);
  appState.settings.weatherIntensity = intensity;
  syncWeatherFx();
  scheduleSettingsPersist({ weatherIntensity: intensity });
});

$('discoveryModeSelect')?.addEventListener('change', () => {
  const raw = String($('discoveryModeSelect').value || 'balanced').trim();
  const mode = raw === 'library_only' || raw === 'explore' ? raw : 'balanced';
  appState.settings.discoveryMode = mode;
  scheduleSettingsPersist({ discoveryMode: mode });
});

$('showLyricTranslationToggle')?.addEventListener('change', () => {
  const show = Boolean($('showLyricTranslationToggle').checked);
  appState.settings.showLyricTranslation = show;
  appState.lyrics.activeIdx = -1;
  syncLyricsUI({ forceRebuild: true });
  scheduleSettingsPersist({ showLyricTranslation: show });
});

function syncDesktopClosePrefs() {
  const exit = Boolean(appState.settings.exitOnClose);
  window.chrisDesktop?.setExitOnClose?.(exit);
  const closeBtn = $('winCloseBtn');
  if (closeBtn) {
    const label = exit ? '退出 ChrisFM' : '收起到系统托盘';
    closeBtn.title = label;
    closeBtn.setAttribute('aria-label', label);
  }
}

$('exitOnCloseToggle')?.addEventListener('change', () => {
  const exitOnClose = Boolean($('exitOnCloseToggle').checked);
  appState.settings.exitOnClose = exitOnClose;
  syncDesktopClosePrefs();
  scheduleSettingsPersist({ exitOnClose });
});

function switchProfileTab(tab) {
  const isProfile = tab === 'profile';
  document.querySelectorAll('[data-profile-tab]').forEach((b) => {
    const active = b.dataset.profileTab === tab;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', String(active));
  });
  $('profileTabView')?.classList.toggle('hidden', !isProfile);
  $('consoleTabView')?.classList.toggle('hidden', isProfile);
  $('profileModalCard')?.classList.toggle('modal-wide', !isProfile);
  if (isProfile) {
    resetClearVoiceAssetsArm();
    refreshProfileCardView();
    startGlobeAnim();
  } else {
    cancelAnimationFrame(appState.globeRaf);
    if (!isPublicListener() && !$('profileModal')?.classList.contains('hidden')) {
      loadVoiceAssetsStats();
    }
  }
}

function openProfileModal(defaultTab = 'profile', { focusId = '' } = {}) {
  if ($('radioNameInput')) $('radioNameInput').value = appState.settings.radioName || 'ChrisFM';
  if ($('userCallNameInput')) $('userCallNameInput').value = appState.settings.userCallName || '';
  if ($('cityInput')) $('cityInput').value = appState.settings.city || '';
  if ($('customSpeakerInput')) $('customSpeakerInput').value = appState.settings.customSpeaker || '';
  const fxSelect = $('weatherFxOverrideSelect');
  if (fxSelect) {
    const rawFx = appState.settings.weatherFxEnabled === false ? 'off' : appState.settings.weatherFxOverride || 'auto';
    const validSelectVals = new Set(Array.from(fxSelect.options, (opt) => opt.value));
    fxSelect.value = validSelectVals.has(rawFx) ? rawFx : 'auto';
  }
  if ($('weatherIntensitySelect')) {
    $('weatherIntensitySelect').value = String(clampWeatherIntensity(appState.settings.weatherIntensity));
  }
  if ($('discoveryModeSelect')) {
    const dm = appState.settings.discoveryMode;
    $('discoveryModeSelect').value = dm === 'library_only' || dm === 'explore' ? dm : 'balanced';
  }

  if ($('autoPlayOnStartToggle')) $('autoPlayOnStartToggle').checked = appState.settings.autoPlayOnStart !== false;
  if ($('autoDjToggle')) $('autoDjToggle').checked = appState.settings.autoDj !== false;
  if ($('ttsToggle')) $('ttsToggle').checked = appState.settings.ttsEnabled !== false;
  if ($('callerVoiceToggle')) $('callerVoiceToggle').checked = Boolean(appState.settings.callerVoiceEnabled);
  if ($('showLyricTranslationToggle')) {
    $('showLyricTranslationToggle').checked = Boolean(appState.settings.showLyricTranslation);
  }
  if ($('exitOnCloseToggle')) $('exitOnCloseToggle').checked = Boolean(appState.settings.exitOnClose);

  appState.consoleLang = normalizeHostLang(appState.settings.djLanguage || 'zh');
  appState.consolePinnedHost = appState.settings.pinnedHost || '';
  renderConsoleLanguageAndHosts();
  renderWeatherStrip();
  applyFontFamily(appState.settings.fontFamily || 'fusion', { persist: false });
  applyAccentColor(appState.settings.accentColor || 'cobalt', { persist: false });
  applyTalkFrequencyUI(appState.settings.talkFrequency || 'normal', { persist: false });
  renderEnrichStatusUI();
  loadMemoryList();
  loadBlocklist();
  resetClearVoiceAssetsArm({ clearNote: true });
  if (appState.voiceAssetsStats) renderVoiceAssetsStats(appState.voiceAssetsStats);
  if (!isPublicListener()) loadVoiceAssetsStats();

  applyMusicVolume(appState.settings.musicVolume ?? 80, { persist: false });
  applyDjVolume(appState.settings.djVolume ?? 92, { persist: false });

  appState.dnaDrafts = {
    taste: appState.taste || '',
    routines: appState.routines || '',
    moodRules: appState.moodRules || '',
  };
  switchDnaTab(appState.activeDnaTab, { saveCurrent: false });
  refreshProfileCardView();

  switchProfileTab(defaultTab);
  openModal('profileModal', { focusId });
}

document.querySelectorAll('[data-profile-tab]').forEach((btn) => {
  btn.addEventListener('click', () => switchProfileTab(btn.dataset.profileTab));
});

$('openProfileBtn')?.addEventListener('click', () => {
  if (isPublicListener()) {
    openListenerJoinModal();
    return;
  }
  openProfileModal('profile');
});

// --- Public Shared Live Broadcast & Audience Hotline Subsystem ---
function isPublicSharedMode() {
  return Boolean(appState.access && appState.access.publicMode);
}

function isPublicListener() {
  return Boolean(appState.access && appState.access.publicMode && !appState.access.canControl);
}

function isAdminPublicShared() {
  return Boolean(isPublicSharedMode() && appState.access?.canControl);
}

function applyAdminLiveOrResync(data, { forceAudioSync = true } = {}) {
  if (data && data.live && typeof data.live === 'object') {
    applyLiveSnapshot(data.live, { forceAudioSync });
    return;
  }
  resyncLiveFromServer({ forceAudioSync, silent: true });
}

function renderListenerCount(count) {
  const pill = $('listenerCountPill');
  if (!pill) return;
  if (!isPublicSharedMode()) {
    pill.classList.add('hidden');
    return;
  }
  let n = Math.max(0, Number(count) || 0);
  if (n === 0 && appState.live?.status === 'playing' && !appState.listenerMuted && isMusicPlaying()) {
    n = 1;
  }
  pill.textContent = n > 0 ? `${n} 在听` : '待机暂停';
  pill.classList.remove('hidden');
}

function renderListenerNameUI() {
  const btn = $('listenerNameBtn');
  if (btn) {
    if (isPublicListener()) {
      btn.textContent = appState.listenerName ? `@${appState.listenerName}` : '设昵称';
      btn.classList.remove('hidden');
    } else {
      btn.classList.add('hidden');
    }
  }
  const input = $('chatInput');
  if (input && isPublicListener()) {
    const tag = appState.listenerName ? `以「${appState.listenerName}」拨入电台热线` : '输入用户名后拨入电台热线';
    input.placeholder = `${tag}（可点歌/点乐队特辑，切歌时播报，10秒限1条）`;
  }
}

function openListenerJoinModal() {
  const inp = $('listenerJoinInput');
  if (inp) inp.value = appState.listenerName || '';
  openModal('listenerJoinModal', { focusId: 'listenerJoinInput' });
}

function syncHotlineCooldownUI() {
  const sendBtn = $('sendBtn');
  if (!sendBtn || !isPublicListener()) return;
  const remMs = Math.max(0, appState.hotlineCooldownUntil - Date.now());
  if (remMs > 0) {
    const sec = Math.ceil(remMs / 1000);
    sendBtn.disabled = true;
    sendBtn.textContent = `${sec}s`;
    if (!appState.hotlineCooldownTimer) {
      appState.hotlineCooldownTimer = setInterval(() => {
        if (Date.now() >= appState.hotlineCooldownUntil) {
          clearInterval(appState.hotlineCooldownTimer);
          appState.hotlineCooldownTimer = null;
          sendBtn.disabled = false;
          sendBtn.textContent = '↑';
          syncSendBtnState();
          return;
        }
        const left = Math.ceil((appState.hotlineCooldownUntil - Date.now()) / 1000);
        sendBtn.disabled = true;
        sendBtn.textContent = `${left}s`;
      }, 250);
    }
  } else {
    if (appState.hotlineCooldownTimer) {
      clearInterval(appState.hotlineCooldownTimer);
      appState.hotlineCooldownTimer = null;
    }
    sendBtn.disabled = false;
    sendBtn.textContent = '↑';
    syncSendBtnState();
  }
}

function startHotlineCooldown(ms) {
  const dur = Math.max(0, Number(ms) || 0);
  if (dur <= 0) return;
  appState.hotlineCooldownUntil = Math.max(appState.hotlineCooldownUntil, Date.now() + dur);
  syncHotlineCooldownUI();
}

function applyAccessModeUI(accessObj) {
  if (!accessObj || typeof accessObj !== 'object') return;
  appState.access = {
    role: accessObj.role || 'admin',
    canControl: accessObj.canControl !== false,
    publicMode: Boolean(accessObj.publicMode),
    hotlineCooldownMs: Number(accessObj.hotlineCooldownMs) || 10000,
    cooldownRemainingMs: Number(accessObj.cooldownRemainingMs) || 0,
  };
  const listenerOnly = isPublicListener();
  document.body.classList.toggle('is-listener', listenerOnly);
  document.body.classList.toggle('is-public-shared', isPublicSharedMode());
  for (const id of ['tunerAsciiCanvas', 'waveformCanvas']) {
    const el = $(id);
    if (!el) continue;
    if (listenerOnly) {
      el.removeAttribute('tabindex');
      el.setAttribute('aria-disabled', 'true');
    } else {
      el.setAttribute('tabindex', '0');
      el.removeAttribute('aria-disabled');
    }
  }
  renderListenerNameUI();
  syncMediaSessionHandlers();
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => fmTuner?.redraw?.());
  } else {
    fmTuner?.redraw?.();
  }
  if (appState.access.cooldownRemainingMs > 0) {
    startHotlineCooldown(appState.access.cooldownRemainingMs);
  }
}

async function sendAdminLiveControl(action, payload = {}) {
  if (action === 'play' || action === 'resume' || action === 'next' || action === 'prev' || action === 'sync') {
    appState.lastLocalSleepStopAt = 0;
  }
  try {
    const res = await fetch('/api/live/control', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ...payload }),
    });
    const data = await res.json();
    if (res.ok && data.live) {
      applyLiveSnapshot(data.live, { forceAudioSync: true });
    }
  } catch {}
}

let publicHotlineInFlight = false;

async function sendPublicHotline(cleanText) {
  if (publicHotlineInFlight) return;
  if (!appState.listenerName) {
    appState.pendingHotlineText = cleanText;
    openListenerJoinModal();
    setStatus('请先输入你的听众用户名再发热线');
    return;
  }
  const remMs = Math.max(0, appState.hotlineCooldownUntil - Date.now());
  if (remMs > 0) {
    const sec = Math.ceil(remMs / 1000);
    setStatus(`热线冷却中，请 ${sec} 秒后再试`);
    syncHotlineCooldownUI();
    return;
  }
  publicHotlineInFlight = true;
  const input = $('chatInput');
  try {
    const res = await fetch('/api/hotline', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: appState.listenerName,
        message: cleanText,
        clientId: appState.listenerClientId,
        connToken: appState.listenerConnToken,
      }),
    });
    const data = await res.json();
    if (res.status === 429) {
      const waitMs = Number(data.retryAfterMs) || (Number(data.retryAfterSec) || 10) * 1000;
      startHotlineCooldown(waitMs);
      setStatus(data.error || '热线 10 秒内限发一条', { error: true });
      return;
    }
    if (!res.ok) {
      throw new Error(data.error || '热线发送失败');
    }
    if (input) {
      input.value = '';
      syncSendBtnState();
    }
    startHotlineCooldown((Number(data.cooldownSec) || 10) * 1000);
    appState.messages.push({ role: 'user', text: `${appState.listenerName}：${cleanText}`, ts: Date.now() });
    pruneSessionMemory();
    renderMessages();
    updateHistoryBadges();
    const posText = data.position > 1 ? `排在第 ${data.position} 位` : '将在本首切歌时播报';
    setStatus(`热线已连线（${posText}，绝不插队）`);
    updateLiveTicker(`收到「${appState.listenerName}」热线 · ${posText}`, appState.activeHost?.name || '主播', {
      preserveBase: false,
    });
  } catch (err) {
    setStatus(`热线发送失败：${err.message}`, { error: true });
  } finally {
    publicHotlineInFlight = false;
  }
}

function isTimeSeekable(audioEl, sec) {
  if (!audioEl || !Number.isFinite(sec) || sec < 0) return false;
  try {
    const ranges = audioEl.seekable;
    if (!ranges || ranges.length === 0) return false;
    for (let i = 0; i < ranges.length; i += 1) {
      if (sec >= ranges.start(i) - 0.5 && sec <= ranges.end(i) + 0.5) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

function updateLiveClockCalibration(serverNowMs) {
  const sNow = toFiniteOrNull(serverNowMs);
  if (sNow === null || sNow <= 0) return;
  const sampleOffset = sNow - Date.now();
  if (!Number.isFinite(appState.liveClockOffsetMs) || appState.liveClockOffsetMs === 0) {
    appState.liveClockOffsetMs = sampleOffset;
  } else {
    appState.liveClockOffsetMs = appState.liveClockOffsetMs * 0.7 + sampleOffset * 0.3;
  }
}

function computeLiveTargetSec(live) {
  if (!live || typeof live !== 'object') return 0;
  const base = Math.max(0, Number(live.positionSec) || 0);
  if (live.status !== 'playing') return base;
  let extra = 0;
  const rxMono = Number(live._receivedMonoMs) || 0;
  const rxAt = Number(live._receivedAtMs) || 0;
  const srvNow = Number(live.serverNowMs) || 0;
  if (rxMono > 0) {
    extra = Math.max(0, (monoNowMs() - rxMono) / 1000);
  } else if (rxAt > 0) {
    extra = Math.max(0, (Date.now() - rxAt) / 1000);
  } else if (srvNow > 0) {
    const estServerNow = Date.now() + (Number(appState.liveClockOffsetMs) || 0);
    extra = Math.max(0, (estServerNow - srvNow) / 1000);
  }
  const maxDur = Number(live.durationSec || live.currentTrack?.durationSec) || 0;
  return maxDur > 2 ? Math.min(maxDur - 1, base + extra) : base + extra;
}

function reconcileLivePlaybackDrift({ forceSeek = false } = {}) {
  if (!isPublicSharedMode() || appState.listenerMuted || !appState.live) return;
  if (isLiveMixedStreamActive()) return;
  if (appState.live.status !== 'playing') return;
  if (!musicAudio.src || musicAudio.paused || musicAudio.seeking) return;
  if (!Number.isFinite(musicAudio.duration) || musicAudio.duration <= 2) return;
  const targetSec = computeLiveTargetSec(appState.live);
  if (targetSec >= musicAudio.duration - 1) return;
  const signedDrift = (musicAudio.currentTime || 0) - targetSec;
  const absDrift = Math.abs(signedDrift);
  const isNativeIos = Boolean(audioGraph?.isNativeOnly?.());
  const hardThreshold = isNativeIos ? 5.5 : 4.0;
  const softThreshold = isNativeIos ? 2.8 : 0.8;
  const settleThreshold = isNativeIos ? 1.0 : 0.45;
  if (forceSeek || absDrift > hardThreshold) {
    if (isTimeSeekable(musicAudio, targetSec)) {
      try {
        musicAudio.playbackRate = 1;
        musicAudio.currentTime = targetSec;
      } catch {}
    }
  } else if (absDrift > softThreshold) {
    musicAudio.playbackRate = signedDrift > 0 ? 0.96 : 1.04;
  } else if (musicAudio.playbackRate !== 1 && absDrift <= settleThreshold) {
    musicAudio.playbackRate = 1;
  }
}

function handleLiveSync(sync) {
  if (!sync || typeof sync !== 'object') return;
  const incomingBootId = String(sync.bootId || '').trim();
  if (incomingBootId && appState.liveBootId && incomingBootId !== appState.liveBootId) {
    appState.liveBootId = incomingBootId;
    appState.liveRevision = -1;
    appState.liveSyncTrackId = '';
    appState.lastBroadcastId = '';
    appState.liveStreamEpoch = 0;
    appState.mixedStreamFailures = 0;
    appState.mixedStreamFallback = false;
    resyncLiveFromServer({ forceAudioSync: true, silent: true });
    return;
  }
  if (incomingBootId) appState.liveBootId = incomingBootId;

  const syncTrackId = String(sync.trackId || '').trim();
  if (
    !appState.live ||
    (syncTrackId && syncTrackId !== String(appState.liveSyncTrackId || '')) ||
    (sync.status && sync.status !== appState.live.status)
  ) {
    resyncLiveFromServer({ forceAudioSync: true, silent: true });
    return;
  }

  updateLiveClockCalibration(sync.serverNowMs);
  const rev = toFiniteOrNull(sync.revision);
  if (rev !== null && rev >= appState.liveRevision) {
    appState.liveRevision = rev;
  }
  const syncPos = toFiniteOrNull(sync.positionSec);
  const syncDur = toFiniteOrNull(sync.durationSec);
  const syncSrvNow = toFiniteOrNull(sync.serverNowMs);
  const syncEpoch = toFiniteOrNull(sync.streamEpoch);
  const syncLatency = toFiniteOrNull(sync.streamLatencySec);
  appState.live = {
    ...appState.live,
    bootId: incomingBootId || appState.live.bootId,
    status: sync.status || appState.live.status,
    positionSec: syncPos !== null && syncPos >= 0 ? syncPos : appState.live.positionSec,
    durationSec: syncDur !== null && syncDur > 0 ? syncDur : appState.live.durationSec,
    serverNowMs: syncSrvNow !== null && syncSrvNow > 0 ? syncSrvNow : Date.now(),
    streamMode: sync.streamMode || appState.live.streamMode,
    streamUrl: sync.streamUrl !== undefined ? sync.streamUrl : appState.live.streamUrl,
    streamEpoch: syncEpoch !== null ? syncEpoch : appState.live.streamEpoch,
    streamLatencySec: syncLatency !== null ? syncLatency : appState.live.streamLatencySec,
    _receivedMonoMs: monoNowMs(),
    _receivedAtMs: Date.now(),
  };
  appState.lastLiveDriftCheckTs = monoNowMs();
  if (isLiveMixedStreamActive()) {
    if (
      !appState.listenerMuted &&
      !appState.sleepStopped &&
      appState.live.status === 'playing' &&
      !(typeof document !== 'undefined' && document.hidden) &&
      Number(appState.live.streamEpoch || 0) > Number(appState.liveStreamEpoch || 0)
    ) {
      connectLiveMixedStream({ forceReconnect: false });
    }
    return;
  }
  reconcileLivePlaybackDrift();
}

function isRecentRelevantDjMessage(msg, curTrack, maxAgeMs = 15 * 60 * 1000) {
  if (!msg || msg.role !== 'dj' || !String(msg.text || '').trim()) return false;
  const ts = Number(msg.ts) || 0;
  if (ts > 0 && Date.now() - ts > maxAgeMs) return false;
  if (curTrack && curTrack.id) {
    const curId = String(curTrack.id);
    if (msg.trackId && String(msg.trackId) !== curId) return false;
    if (msg.nextTrackId && String(msg.nextTrackId) !== curId) return false;
    if (Array.isArray(msg.tracks) && msg.tracks.length > 0) {
      const hitsCur = msg.tracks.some((t) => t && String(t.id) === curId);
      if (!hitsCur) return false;
    }
  }
  return true;
}

function formatIdleLiveTickerText(curTrack, status) {
  const radioName = appState.settings.radioName || 'ChrisFM';
  if (status === 'paused_admin') return `${radioName} 主控暂停中 · 稍后继续同频广播`;
  if (status === 'paused_idle') return `${radioName} 调频待机中 · 接入即刻恢复直播`;
  if (curTrack && curTrack.name) {
    return `正在同频直播 · ${curTrack.name}${curTrack.artist ? ` — ${curTrack.artist}` : ''}`;
  }
  return `正在收听 ${radioName} · 切歌时当班主播将为你串场`;
}

function normalizeBroadcastCompareText(raw) {
  return String(raw || '')
    .replace(/[\s\u3000.,!?;:'"()[\]{}，。！？、；：“”‘’（）【】《》—…·\-~～]+/g, '')
    .toLowerCase();
}

function rememberBroadcastId(id) {
  const cleanId = String(id || '').trim();
  if (!cleanId) return;
  if (!(appState.seenBroadcastIds instanceof Set)) {
    appState.seenBroadcastIds = new Set();
  }
  appState.seenBroadcastIds.delete(cleanId);
  appState.seenBroadcastIds.add(cleanId);
  while (appState.seenBroadcastIds.size > 40) {
    const oldest = appState.seenBroadcastIds.values().next().value;
    if (oldest === undefined) break;
    appState.seenBroadcastIds.delete(oldest);
  }
}

function isDuplicateBroadcastMessage(bc) {
  if (!bc || typeof bc !== 'object') return false;
  const bcId = String(bc.id || '').trim();
  if (bcId && appState.seenBroadcastIds instanceof Set && appState.seenBroadcastIds.has(bcId)) {
    return true;
  }
  if (isAdminPublicShared()) {
    const normBc = normalizeBroadcastCompareText(bc.text || bc.say);
    if (normBc) {
      const now = Date.now();
      const curTrackId = appState.live?.currentTrack?.id ? String(appState.live.currentTrack.id) : '';
      const recent = Array.isArray(appState.messages) ? appState.messages.slice(-6) : [];
      for (const msg of recent) {
        if (!msg || msg.role !== 'dj') continue;
        const normMsg = normalizeBroadcastCompareText(msg.say || msg.text);
        if (!normMsg || normMsg !== normBc) continue;
        const msgTs = Number(msg.ts) || 0;
        const within30s = msgTs > 0 && now - msgTs <= 30000;
        const sameTrack =
          Boolean(curTrackId && msg.trackId && String(msg.trackId) === curTrackId) ||
          Boolean(
            curTrackId &&
              Array.isArray(msg.tracks) &&
              msg.tracks.some((t) => t && String(t.id) === curTrackId)
          );
        if (within30s || sameTrack) {
          return true;
        }
      }
    }
  }
  return false;
}

function handleLiveBroadcast(bc) {
  if (!bc || !bc.id || bc.id === appState.lastBroadcastId) return;
  const bcId = String(bc.id).trim();
  appState.lastBroadcastId = bc.id;
  const wasSeenId = Boolean(bcId && appState.seenBroadcastIds instanceof Set && appState.seenBroadcastIds.has(bcId));
  const isDupMsg = isDuplicateBroadcastMessage(bc);
  rememberBroadcastId(bcId);
  if (wasSeenId) return;

  if (bc.host) setActiveHost(bc.host);
  const rawParts = Array.isArray(bc.parts)
    ? bc.parts.map((item, idx) => {
        if (item && typeof item === 'object') {
          return {
            text: String(item.text || '').trim(),
            ttsUrl: String(item.ttsUrl || bc.audioUrls?.[idx] || '').trim(),
          };
        }
        return { text: String(item || '').trim(), ttsUrl: String(bc.audioUrls?.[idx] || '').trim() };
      })
    : [];
  const parts = normalizeDjParts(rawParts, bc.text, bc.audioUrls?.[0] || rawParts[0]?.ttsUrl || '');
  if (!parts.length) return;
  if (!isDupMsg) {
    appState.messages.push({
      role: 'dj',
      text: bc.text,
      say: bc.text,
      parts,
      hostId: bc.host?.id || '',
      hostName: bc.host?.name || '',
      segmentTitle: bc.segmentTitle || '',
      segmentType: bc.isHotline ? 'hotline' : 'bridge',
      trackId: appState.live?.currentTrack?.id ? String(appState.live.currentTrack.id) : '',
      ts: Date.now(),
    });
    pruneSessionMemory();
    if (!appState.historyOpen) appState.unreadHistoryCount += 1;
    renderMessages();
    updateHistoryBadges();
  }

  const normBcText = normalizeBroadcastCompareText(bc.text || bc.say);
  const alreadySpokenRecently = Boolean(
    (appState.activeBroadcast?.id && String(appState.activeBroadcast.id) === bcId) ||
      (appState.lastSpokenBroadcastId && String(appState.lastSpokenBroadcastId) === bcId) ||
      (normBcText &&
        ((normalizeBroadcastCompareText(appState.activeBroadcast?.text) === normBcText &&
          (isAnyVoicePlaying() || Boolean(appState.speechSession))) ||
          (appState.lastSpokenBroadcastText === normBcText &&
            Date.now() - (appState.lastSpokenBroadcastAt || 0) <= 10000)))
  );
  if (alreadySpokenRecently) {
    return;
  }

  if (appState.listenerMuted) {
    updateLiveTicker(bc.text, bc.host?.name || appState.activeHost?.name);
    return;
  }
  if (isLiveMixedStreamActive()) {
    scheduleLiveMixedBroadcastVisuals(bc, parts);
    return;
  }
  playDjParts(parts, {
    broadcastId: bcId,
    text: bc.text,
    ttsUrl: parts[0]?.ttsUrl || bc.audioUrls?.[0] || '',
    hostId: bc.host?.id || '',
    hostName: bc.host?.name || '',
    segmentTitle: bc.segmentTitle || '',
    segmentType: bc.isHotline ? 'hotline' : 'bridge',
    openOverlay: false,
  });
}

function applyLiveSnapshot(live, { forceAudioSync = false } = {}) {
  if (!live || typeof live !== 'object') return;
  const incomingBootId = String(live.bootId || '').trim();
  if (incomingBootId && appState.liveBootId && incomingBootId !== appState.liveBootId) {
    // Server restarted with a fresh bootId: reset revision watermark so new snapshots are never discarded
    appState.liveRevision = -1;
    appState.liveSyncTrackId = '';
    appState.lastBroadcastId = '';
    appState.liveStreamEpoch = 0;
    appState.mixedStreamFailures = 0;
    appState.mixedStreamFallback = false;
  }
  if (incomingBootId) {
    appState.liveBootId = incomingBootId;
  }

  const rev = toFiniteOrNull(live.revision);
  if (
    rev !== null &&
    Number.isFinite(appState.liveRevision) &&
    appState.liveRevision >= 0 &&
    rev < appState.liveRevision
  ) {
    // Ignore stale out-of-order snapshot (e.g., slow /api/state arriving after live SSE)
    return;
  }
  if (rev !== null) {
    appState.liveRevision = rev;
  }
  const isCachedSelfSnapshot = live === appState.live && Number(live._receivedMonoMs) > 0;
  if (!isCachedSelfSnapshot) {
    updateLiveClockCalibration(live.serverNowMs);
  }
  const stampedLive = isCachedSelfSnapshot
    ? live
    : {
        ...live,
        _receivedMonoMs: monoNowMs(),
        _receivedAtMs: Date.now(),
      };
  appState.live = stampedLive;
  renderListenerCount(live.listenerCount);

  if (!isPublicListener()) {
    if (live.sleepTimer && typeof live.sleepTimer === 'object') {
      applySleepTimerState(live.sleepTimer, { fromServer: true });
    } else if (
      appState.sleepStopped &&
      (live.sleepStopped === false ||
        (live.status === 'playing' &&
          !appState.sleepFadeTimerId &&
          Date.now() - (appState.lastLocalSleepStopAt || 0) > 2000))
    ) {
      clearSleepStop({ syncServer: false });
    }
  }

  const cur = live.currentTrack || null;
  const upcoming = Array.isArray(live.queue) ? live.queue : [];
  appState.queue = cur ? [cur, ...upcoming] : [...upcoming];
  appState.currentIndex = cur ? 0 : -1;
  renderQueue();
  syncPrevBtnState();

  if (live.status === 'paused_idle') {
    clearLiveResyncTimer();
    clearNextLivePreload();
    if (!musicAudio.paused) musicAudio.pause();
    musicAudio.playbackRate = 1;
    if (appState.autoplayUnlockArmed) {
      disarmAutoplayUnlock({ restoreTicker: false });
    }
    restoreMusicSmooth();
    if (isLiveMixedStreamActive() || musicAudio.src?.includes('/api/live/stream')) disconnectLiveMixedStream();
    if (cur) updateTrackDisplay(cur);
    if (!isAnyVoicePlaying()) {
      updateLiveTicker(formatIdleLiveTickerText(cur, live.status), appState.activeHost?.name);
    }
    renderStation();
    return;
  }

  if (live.status === 'paused_admin') {
    clearLiveResyncTimer();
    clearNextLivePreload();
    if (!musicAudio.paused) musicAudio.pause();
    musicAudio.playbackRate = 1;
    if (appState.autoplayUnlockArmed) {
      disarmAutoplayUnlock({ restoreTicker: false });
    }
    restoreMusicSmooth();
    if (isLiveMixedStreamActive() || musicAudio.src?.includes('/api/live/stream')) disconnectLiveMixedStream();
    if (cur) updateTrackDisplay(cur);
    if (!isAnyVoicePlaying()) {
      updateLiveTicker(formatIdleLiveTickerText(cur, live.status), appState.activeHost?.name);
    }
    renderStation();
    return;
  }

  if (cur && live.status === 'playing') {
    const trackChanged = String(cur.id) !== String(appState.liveSyncTrackId);
    if (trackChanged) {
      appState.liveSyncTrackId = String(cur.id);
      clearNextLivePreload();
      updateTrackDisplay(cur);
      coverMatrix?.triggerTrackChange?.();
      if (!live.activeBroadcast && !isAnyVoicePlaying() && !appState.speechSession && !isMixedStreamSpeaking()) {
        updateLiveTicker(formatIdleLiveTickerText(cur, live.status), appState.activeHost?.name);
      }
    }
    if (!appState.listenerMuted) {
      if (isLiveMixedStreamActive()) {
        const epochAhead = Number(stampedLive.streamEpoch || 0) > Number(appState.liveStreamEpoch || 0);
        const notOnMixed =
          !musicAudio.src ||
          !musicAudio.src.includes('/api/live/stream') ||
          Boolean(musicAudio.error) ||
          musicAudio.networkState === 3;
        if (notOnMixed || musicAudio.paused || epochAhead || forceAudioSync) {
          connectLiveMixedStream({
            forceReconnect: notOnMixed || (forceAudioSync && (musicAudio.paused || !musicAudio.src || Boolean(musicAudio.error))),
          });
        }
        const effDur = getEffectivePlaybackDurationSec();
        if (effDur > 0) {
          if ($('curTime')) $('curTime').textContent = fmtTimePad(getEffectivePlaybackTimeSec());
          if ($('durTime')) $('durTime').textContent = fmtTimePad(effDur);
        }
      } else {
        const streamUrl = `/api/music/stream/${encodeURIComponent(cur.id)}`;
        const needsLoad =
          trackChanged ||
          !musicAudio.src ||
          Boolean(musicAudio.error) ||
          musicAudio.networkState === 3 ||
          !musicAudio.src.includes(`/api/music/stream/${encodeURIComponent(cur.id)}`);
        if (needsLoad) {
          clearMusicStallTimer();
          clearLiveResyncTimer();
          musicStallRetries = 0;
          const myLoadSeq = ++liveLoadSeq;
          musicAudio.playbackRate = 1;
          musicAudio.src = streamUrl;
          let didInitialSeek = false;
          const detachSeekListeners = () => {
            musicAudio.removeEventListener('loadedmetadata', seekOnce);
            musicAudio.removeEventListener('canplay', seekOnce);
            musicAudio.removeEventListener('progress', seekOnce);
          };
          const seekOnce = () => {
            if (didInitialSeek || myLoadSeq !== liveLoadSeq) {
              detachSeekListeners();
              return;
            }
            if (!Number.isFinite(musicAudio.duration) || musicAudio.duration <= 0) return;
            const compensated = computeLiveTargetSec(appState.live || stampedLive);
            if (compensated <= 1 || compensated >= musicAudio.duration - 2) {
              didInitialSeek = true;
              detachSeekListeners();
              return;
            }
            // On iOS Safari, loadedmetadata often fires before `seekable` ranges populate;
            // do NOT mark didInitialSeek until the target time is actually seekable.
            if (!isTimeSeekable(musicAudio, compensated)) return;
            try {
              musicAudio.currentTime = compensated;
              didInitialSeek = true;
              detachSeekListeners();
            } catch {}
          };
          musicAudio.addEventListener('loadedmetadata', seekOnce);
          musicAudio.addEventListener('canplay', seekOnce);
          musicAudio.addEventListener('progress', seekOnce);
          setMusicLevel(currentMusicLevel());
          setMusicFade(1);
          musicAudio
            .play()
            .then(() => {
              if (!didInitialSeek) seekOnce();
              if (!appState.sleepStopped) {
                setMusicLevel(isVoiceDuckHoldActive() ? getMusicDuckedVol() : getMusicTargetVol());
              }
              renderStation();
            })
            .catch((err) => {
              if (err && err.name === 'NotAllowedError') {
                armAutoplayUnlock({ music: true });
              }
            });
        } else {
          const targetSec = computeLiveTargetSec(stampedLive);
          const signedDrift = (musicAudio.currentTime || 0) - targetSec;
          const absDrift = Math.abs(signedDrift);
          const dur = musicAudio.duration;
          const nearEndEnded =
            Boolean(musicAudio.ended) &&
            (!Number.isFinite(dur) || dur <= 0 || targetSec >= Math.max(0, dur - 8));
          if (nearEndEnded) {
            musicAudio.playbackRate = 1;
          } else {
            const isNativeIosSnap = Boolean(audioGraph?.isNativeOnly?.());
            const hardDriftLimit = isNativeIosSnap ? 5.5 : 4.0;
            const softDriftLimit = isNativeIosSnap ? 2.8 : 0.8;
            if (((forceAudioSync && absDrift > 1.5) || absDrift > hardDriftLimit) && Number.isFinite(dur) && targetSec < dur - 1) {
              if (isTimeSeekable(musicAudio, targetSec)) {
                try {
                  musicAudio.playbackRate = 1;
                  musicAudio.currentTime = targetSec;
                } catch {}
              }
            } else if (absDrift > softDriftLimit && Number.isFinite(dur)) {
              // Smooth inaudible playbackRate catch-up instead of harsh hard-seek stutter
              musicAudio.playbackRate = signedDrift > 0 ? 0.96 : 1.04;
            } else if (musicAudio.playbackRate !== 1) {
              musicAudio.playbackRate = 1;
            }
            if (musicAudio.paused && !musicAudio.ended) {
              setMusicLevel(currentMusicLevel());
              setMusicFade(1);
              musicAudio
                .play()
                .then(() => {
                  if (forceAudioSync) reconcileLivePlaybackDrift({ forceSeek: false });
                  if (!appState.sleepStopped) {
                    setMusicLevel(isVoiceDuckHoldActive() ? getMusicDuckedVol() : getMusicTargetVol());
                  }
                  renderStation();
                })
                .catch((err) => {
                  if (err && err.name === 'NotAllowedError') {
                    armAutoplayUnlock({ music: true });
                  }
                });
            }
          }
        }
        // If a DJ broadcast was queued before autoplay unlocked, resume ttsAudio now
        if (forceAudioSync && appState.speechSession && ttsAudio.src && ttsAudio.paused) {
          ttsAudio
            .play()
            .then(() => {
              duckMusicSmooth();
            })
            .catch(() => {
              restoreMusicSmooth();
              setMusicLevel(currentMusicLevel());
            });
        }
      }
    }
    if (live.activeBroadcast && live.activeBroadcast.id && live.activeBroadcast.id !== appState.lastBroadcastId) {
      if ((Number(live.activeBroadcast.elapsedSec) || 0) < 8) {
        handleLiveBroadcast(live.activeBroadcast);
      } else {
        appState.lastBroadcastId = live.activeBroadcast.id;
        updateLiveTicker(live.activeBroadcast.text, live.activeBroadcast.host?.name || appState.activeHost?.name);
      }
    }
    syncWaveformUI();
    renderStation();
  }
}

$('listenerNameBtn')?.addEventListener('click', () => openListenerJoinModal());
$('listenerJoinCloseBtn')?.addEventListener('click', () => {
  appState.pendingHotlineText = '';
  closeModal('listenerJoinModal');
  if (!appState.listenerMuted && isPublicSharedMode() && appState.live?.status === 'playing' && musicAudio.paused) {
    resumeAudioGraph();
    disarmAutoplayUnlock({ restoreTicker: true });
    applyLiveSnapshot(appState.live, { forceAudioSync: true });
  }
});
$('listenerJoinSilentBtn')?.addEventListener('click', () => {
  appState.pendingHotlineText = '';
  appState.listenerMuted = true;
  disarmAutoplayUnlock();
  clearMusicStallTimer();
  clearLiveResyncTimer();
  clearNextLivePreload();
  if (!musicAudio.paused) musicAudio.pause();
  if (!ttsAudio.paused) ttsAudio.pause();
  if (isLiveMixedStreamActive() || (musicAudio.src && musicAudio.src.includes('/api/live/stream'))) {
    disconnectLiveMixedStream();
  }
  stopDjSpeech({ restoreMusic: false });
  closeModal('listenerJoinModal');
  renderStation();
});
$('listenerJoinForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const raw = ($('listenerJoinInput')?.value || '').trim().slice(0, 20);
  if (!raw) {
    $('listenerJoinInput')?.focus();
    setStatus('请输入 1–20 字听众昵称');
    return;
  }
  appState.listenerName = raw;
  saveListenerName(raw);
  appState.listenerMuted = false;
  disarmAutoplayUnlock();
  renderListenerNameUI();
  closeModal('listenerJoinModal');
  resumeAudioGraph();
  const namePayload = { clientId: appState.listenerClientId, username: raw };
  if (appState.listenerConnToken) {
    namePayload.connToken = appState.listenerConnToken;
  }
  fetch('/api/live/listener-name', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(namePayload),
  }).catch(() => {});
  if (appState.live) {
    applyLiveSnapshot(appState.live, { forceAudioSync: true });
  }
  if (appState.pendingHotlineText) {
    const queuedText = appState.pendingHotlineText;
    appState.pendingHotlineText = '';
    sendPublicHotline(queuedText);
  }
});

$('saveSettingsBtn')?.addEventListener('click', async () => {
  clearPendingSettingsPersist();
  if ($('tasteTextarea')) {
    appState.dnaDrafts[appState.activeDnaTab] = $('tasteTextarea').value;
  }

  const radioName = ($('radioNameInput')?.value || '').trim() || 'ChrisFM';
  const userCallName = ($('userCallNameInput')?.value || '').trim();
  const city = ($('cityInput')?.value || '').trim();
  const prevLang = normalizeHostLang(appState.settings.djLanguage || 'zh');
  const djLanguage = appState.consoleLang;
  const pinnedHost = appState.consolePinnedHost;
  const autoPlayOnStart = $('autoPlayOnStartToggle')?.checked !== false;
  const autoDj = $('autoDjToggle')?.checked !== false;
  const ttsEnabled = $('ttsToggle')?.checked !== false;
  const callerVoiceEnabled = Boolean($('callerVoiceToggle')?.checked);
  const showLyricTranslation = Boolean($('showLyricTranslationToggle')?.checked);
  const weatherFxOverride = $('weatherFxOverrideSelect')?.value || 'auto';
  const weatherFxEnabled = weatherFxOverride !== 'off';
  const weatherIntensity = clampWeatherIntensity($('weatherIntensitySelect')?.value);
  const discoveryModeRaw = $('discoveryModeSelect')?.value || appState.settings.discoveryMode || 'balanced';
  const discoveryMode =
    discoveryModeRaw === 'library_only' || discoveryModeRaw === 'explore' ? discoveryModeRaw : 'balanced';
  const exitOnClose = Boolean($('exitOnCloseToggle')?.checked);
  const musicVolume = clampPct($('musicVolSlider')?.value ?? appState.settings.musicVolume, 80);
  const djVolume = clampPct($('djVolSlider')?.value ?? appState.settings.djVolume, 92);
  const customSpeaker = ($('customSpeakerInput')?.value || '').trim();

  const { taste, routines, moodRules } = appState.dnaDrafts;
  const cityChanged = city && city !== (appState.settings.city || '').trim();

  const settingsPayload = {
    radioName,
    userCallName,
    djLanguage,
    pinnedHost,
    autoPlayOnStart,
    autoDj,
    ttsEnabled,
    callerVoiceEnabled,
    showLyricTranslation,
    weatherFxEnabled,
    weatherFxOverride,
    weatherIntensity,
    discoveryMode,
    autoDriftEnabled: appState.settings.autoDriftEnabled !== false,
    heroLayout: appState.settings.heroLayout === 'center' ? 'center' : 'split',
    fontFamily: normalizeFontFamilyKey(appState.settings.fontFamily || 'fusion'),
    accentColor: normalizeAccentColorKey(appState.settings.accentColor || 'cobalt'),
    talkFrequency: normalizeTalkFrequency(appState.settings.talkFrequency),
    activeStationId: appState.activeStationId || 'now',
    exitOnClose,
    musicVolume,
    djVolume,
    customSpeaker,
    theme: 'dark',
  };
  if (pinnedHost) {
    settingsPayload.persona = pinnedHost;
  } else if (djLanguage !== prevLang) {
    settingsPayload.persona = getHostsByLanguage(djLanguage)[0]?.id || appState.settings.persona || 'hean';
  }

  const tasks = [
    fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settingsPayload),
    }),
    fetch('/api/taste', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taste }),
    }),
    fetch('/api/routines', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ routines }),
    }),
    fetch('/api/mood-rules', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ moodRules }),
    }),
  ];

  await Promise.all(tasks);
  if (cityChanged) {
    await fetch('/api/location', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ city }),
    }).catch(() => {});
  }
  await loadState({ bootAutoStart: false });
  closeModal('profileModal');
  setStatus('设置已保存');
});

$('clearChatBtn')?.addEventListener('click', async () => {
  await fetch('/api/chat/clear', { method: 'POST' });
  appState.messages = [];
  appState.unreadHistoryCount = 0;
  renderMessages();
  updateHistoryBadges();
  closeModal('profileModal');
});

// --- First-Launch 3-Step Onboarding Wizard (`#onboardingModal`) ---
function renderOnboardingWeatherCard(weather) {
  const card = $('obWeatherCard');
  if (!card) return;
  if (!weather) {
    card.classList.remove('ready');
    card.innerHTML =
      '<div class="ob-weather-empty">输入城市并点击「获取实况天气」，实时点亮背景天气粒子与播报气象</div>';
    return;
  }
  const icon = renderWeatherIconSvg(weather.fxKind);
  const tempVal = toFiniteOrNull(weather.temperature);
  const apparentVal = toFiniteOrNull(weather.apparentTemperature);
  const temp = tempVal !== null ? `${Math.round(tempVal)}°C` : '';
  const apparent = apparentVal !== null ? `体感 ${Math.round(apparentVal)}°C` : '';
  const sunset = weather.sunset ? `日落 ${weather.sunset}` : '';
  const forecast = weather.hourlyRainHint || weather.forecastKeypoint || weather.radioBrief || '';
  card.classList.add('ready');
  card.innerHTML = `
    <div class="ob-weather-main">
      <span class="ob-weather-title">${icon} ${escapeHtml(weather.city || appState.onboarding.city)} · ${escapeHtml(weather.skyconLabel || '')}</span>
      <span class="ob-weather-temp">${escapeHtml(temp)}</span>
    </div>
    <div class="ob-weather-sub">${escapeHtml([apparent, sunset, forecast].filter(Boolean).join(' · '))}</div>
  `;
}

function renderOnboardingStep2() {
  document.querySelectorAll('[data-ob-lang]').forEach((card) => {
    card.classList.toggle('active', card.dataset.obLang === appState.onboarding.djLanguage);
  });
  renderHostRosterGrid($('obHostGrid'), {
    language: appState.onboarding.djLanguage,
    pinnedHost: appState.onboarding.pinnedHost,
    onSelectPinned: (nextPinned) => {
      appState.onboarding.pinnedHost = nextPinned;
      renderOnboardingStep2();
    },
  });
}

function refreshOnboardingLibraryUI() {
  const statusEl = $('obNeteaseStatus');
  const qrBtn = $('obQrLoginBtn');
  const syncBtn = $('obSyncLibBtn');
  const dot = $('obLibDot');
  if (!statusEl) return;

  if (appState.user && appState.stats.songs > 0) {
    statusEl.textContent = `${appState.user.nickname} · ${appState.stats.songs.toLocaleString()} 首歌已就绪`;
    qrBtn?.classList.add('hidden');
    syncBtn?.classList.remove('hidden');
    if (dot) dot.style.opacity = '1';
  } else if (appState.user) {
    statusEl.textContent = `${appState.user.nickname} 已登录 · 点击同步歌单获取完整曲库`;
    qrBtn?.classList.add('hidden');
    syncBtn?.classList.remove('hidden');
  } else {
    statusEl.textContent = '尚未登录网易云（可立即扫码，也可先体验公开曲库）';
    qrBtn?.classList.remove('hidden');
    syncBtn?.classList.add('hidden');
  }
  renderEnrichStatusUI();
}

function renderOnboardingSummary() {
  const box = $('obSummaryBox');
  if (!box) return;
  const callName = appState.onboarding.userCallName || appState.user?.nickname || '朋友';
  const city = appState.onboarding.city || '未指定城市';
  const obTempVal = toFiniteOrNull(appState.onboarding.weather?.temperature);
  const weatherTxt = appState.onboarding.weather
    ? [appState.onboarding.weather.skyconLabel || '', obTempVal !== null ? `${Math.round(obTempVal)}°C` : '']
        .filter(Boolean)
        .join(' ') || '待获取实况'
    : '待获取实况';
  const langHosts = getHostsByLanguage(appState.onboarding.djLanguage);
  const langTxt = appState.onboarding.djLanguage === 'en' ? '欧美双语电台 (Tim / Stokie / Dacey)' : '中文电台 (何安)';
  const hostTxt =
    langHosts.length === 1
      ? `专属主播：${langHosts[0].name}`
      : appState.onboarding.pinnedHost
        ? `固定主播：${resolveHostById(appState.onboarding.pinnedHost)?.name || appState.onboarding.pinnedHost}`
        : '轮班模式：自动随机轮班';

  box.innerHTML = `
    <div>称呼：${escapeHtml(callName)}</div>
    <div>城市：${escapeHtml(city)}（${escapeHtml(weatherTxt)}）</div>
    <div>频道：${escapeHtml(langTxt)}</div>
    <div>主播：${escapeHtml(hostTxt)}</div>
  `;
}

function setOnboardingStep(step) {
  const clamped = Math.max(1, Math.min(3, Number(step) || 1));
  appState.onboarding.step = clamped;

  // Capture Step 1 inputs when leaving step 1
  if ($('obCallNameInput')) appState.onboarding.userCallName = $('obCallNameInput').value.trim();
  if ($('obCityInput')) appState.onboarding.city = $('obCityInput').value.trim();

  [1, 2, 3].forEach((n) => {
    $(`obStep${n}`)?.classList.toggle('hidden', n !== clamped);
  });

  document.querySelectorAll('[data-ob-step-dot]').forEach((pill) => {
    const n = Number(pill.dataset.obStepDot);
    pill.classList.toggle('active', n === clamped);
    pill.classList.toggle('done', n < clamped);
  });

  if (clamped === 1) {
    renderOnboardingWeatherCard(appState.onboarding.weather || appState.weather);
  } else if (clamped === 2) {
    renderOnboardingStep2();
  } else if (clamped === 3) {
    refreshOnboardingLibraryUI();
    renderOnboardingSummary();
  }
}

function openOnboardingWizard() {
  appState.onboarding = {
    step: 1,
    userCallName: appState.settings.userCallName || appState.user?.nickname || '',
    city: appState.settings.city || '',
    djLanguage: normalizeHostLang(appState.settings.djLanguage || 'zh'),
    pinnedHost: appState.settings.pinnedHost || '',
    weather: appState.weather || null,
  };
  if ($('obCallNameInput')) $('obCallNameInput').value = appState.onboarding.userCallName;
  if ($('obCityInput')) $('obCityInput').value = appState.onboarding.city;

  setOnboardingStep(1);
  openModal('onboardingModal');
}

$('reopenOnboardingBtn')?.addEventListener('click', () => {
  closeModal('profileModal');
  openOnboardingWizard();
});

$('obCloseBtn')?.addEventListener('click', () => closeModal('onboardingModal'));

document.querySelectorAll('[data-ob-step-dot]').forEach((pill) => {
  pill.addEventListener('click', () => setOnboardingStep(Number(pill.dataset.obStepDot)));
});

document.querySelectorAll('[data-ob-city]').forEach((chip) => {
  chip.addEventListener('click', async () => {
    const city = chip.dataset.obCity || '';
    if ($('obCityInput')) $('obCityInput').value = city;
    appState.onboarding.city = city;
    const data = await updateCityWeather(city, { buttonEl: $('obFetchWeatherBtn') });
    if (data?.weather) {
      appState.onboarding.weather = data.weather;
      renderOnboardingWeatherCard(data.weather);
    }
  });
});

$('obFetchWeatherBtn')?.addEventListener('click', async () => {
  const city = ($('obCityInput')?.value || '').trim();
  appState.onboarding.city = city;
  const data = await updateCityWeather(city, { buttonEl: $('obFetchWeatherBtn') });
  if (data?.weather) {
    appState.onboarding.weather = data.weather;
    renderOnboardingWeatherCard(data.weather);
  } else if ($('obWeatherCard')) {
    $('obWeatherCard').classList.remove('ready');
    $('obWeatherCard').innerHTML =
      '<div class="ob-weather-empty">未能匹配到该城市或网络暂不可达，请核对城市名后重试</div>';
  }
});

$('obCityInput')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    $('obFetchWeatherBtn')?.click();
  }
});

$('obStep1NextBtn')?.addEventListener('click', () => setOnboardingStep(2));
$('obStep2BackBtn')?.addEventListener('click', () => setOnboardingStep(1));
$('obStep2NextBtn')?.addEventListener('click', () => setOnboardingStep(3));
$('obStep3BackBtn')?.addEventListener('click', () => setOnboardingStep(2));

document.querySelectorAll('[data-ob-lang]').forEach((card) => {
  card.addEventListener('click', () => {
    const nextLang = normalizeHostLang(card.dataset.obLang);
    appState.onboarding.djLanguage = nextLang;
    const valid = getHostsByLanguage(nextLang).some((h) => h.id === appState.onboarding.pinnedHost);
    if (!valid) appState.onboarding.pinnedHost = '';
    renderOnboardingStep2();
  });
});

$('obQrLoginBtn')?.addEventListener('click', () => startQrLogin());
$('obSyncLibBtn')?.addEventListener('click', () => syncLibrary());

$('obCompleteBtn')?.addEventListener('click', async () => {
  const btn = $('obCompleteBtn');
  if (btn) {
    btn.disabled = true;
    btn.textContent = '正在启动电台...';
  }
  stopVoicePreview({ restoreMusic: false });

  const payload = {
    userCallName: ($('obCallNameInput')?.value || appState.onboarding.userCallName || '').trim(),
    city: ($('obCityInput')?.value || appState.onboarding.city || '').trim(),
    djLanguage: appState.onboarding.djLanguage || 'zh',
    pinnedHost: appState.onboarding.pinnedHost || '',
  };

  try {
    const res = await fetch('/api/onboarding/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '完成引导失败');

    if (data.settings) {
      appState.settings = { ...appState.settings, ...data.settings, onboarded: true };
    } else {
      appState.settings.onboarded = true;
    }
    if (data.weather) {
      appState.weather = data.weather;
    }
    renderWeatherStrip();
    syncWeatherFx();
    closeModal('onboardingModal');
    await loadState({ bootAutoStart: false });
    await startRadioStation({ auto: false });
  } catch (err) {
    setStatus(`初始化失败：${err.message}`, { error: true });
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = '▶ 完成并立即开播';
    }
  }
});

// --- Daily Plan (rendered & managed by public/program-client.js) ---
function renderPlan() {
  if (typeof programClientHooks?.renderPlan === 'function') {
    programClientHooks.renderPlan();
  }
}

// --- Electron Native Desktop Bridge ---
function initDesktopBridge() {
  if (!window.chrisDesktop || !window.chrisDesktop.isDesktop) return;
  document.body.classList.add('is-desktop');

  $('winMinBtn')?.addEventListener('click', () => {
    window.chrisDesktop.minimize?.();
  });

  $('winCloseBtn')?.addEventListener('click', () => {
    window.chrisDesktop.close?.();
  });

  const pinBtn = $('winPinBtn');
  if (pinBtn) {
    const syncPinBtnUI = (pinned) => {
      pinBtn.classList.toggle('pinned', Boolean(pinned));
      pinBtn.setAttribute('aria-pressed', String(Boolean(pinned)));
    };
    pinBtn.addEventListener('click', async () => {
      try {
        const pinned = await window.chrisDesktop.togglePin?.();
        syncPinBtnUI(pinned);
        setStatus(pinned ? '已置顶窗口' : '已取消置顶');
      } catch {}
    });
    if (typeof window.chrisDesktop.onPinChanged === 'function') {
      window.chrisDesktop.onPinChanged((pinned) => {
        syncPinBtnUI(pinned);
      });
    }
  }

  if (typeof window.chrisDesktop.onWindowModeChanged === 'function') {
    window.chrisDesktop.onWindowModeChanged((mode) => {
      applyWindowModeUI(mode);
    });
  } else if (typeof window.chrisDesktop.onMiniModeChanged === 'function') {
    window.chrisDesktop.onMiniModeChanged((enabled) => {
      applyMiniModeUI(Boolean(enabled));
    });
  }

  if (typeof window.chrisDesktop.getWindowMode === 'function') {
    window.chrisDesktop
      .getWindowMode()
      .then((mode) => {
        if (mode) applyWindowModeUI(mode);
      })
      .catch(() => {});
  }

  if (typeof window.chrisDesktop.onPowerResume === 'function') {
    window.chrisDesktop.onPowerResume(() => {
      checkSleepTimerDeadline();
      resumeAudioGraph();
      syncCanvasSuspension();
      ensureEnergyLoop();
      refreshAsciiChrome();
      if (!appState.eventSource || appState.eventSource.readyState === EventSource.CLOSED) {
        connectEvents();
      }
      if (isPublicSharedMode()) {
        resyncLiveFromServer({ forceAudioSync: true, silent: true });
      } else {
        fetch('/api/weather')
          .then((r) => (r.ok ? r.json() : null))
          .then((w) => {
            if (w && !w.error && w.city) {
              appState.weather = w;
              renderWeatherStrip();
              syncWeatherFx();
            }
          })
          .catch(() => {});
      }
    });
  }

  if (typeof window.chrisDesktop.onMediaKey === 'function') {
    window.chrisDesktop.onMediaKey((key) => {
      if (key === 'playpause') $('playPauseBtn')?.click();
      else if (key === 'next') $('nextBtn')?.click();
      else if (key === 'prev') $('prevBtn')?.click();
    });
  }
}

// --- Bootstrap ---
function initAvatars() {
  if ($('profileDjAvatar')) $('profileDjAvatar').src = DJ_AVATAR_URI;
}

async function loadState({ bootAutoStart = true } = {}) {
  try {
    const res = await fetch('/api/state');
    const data = await res.json();

    if (data.access) {
      applyAccessModeUI(data.access);
    }

    appState.user = data.user || null;
    appState.settings = {
      ...appState.settings,
      ...(data.settings || {}),
    };
    if (data.shortTerm && typeof data.shortTerm === 'object') {
      appState.shortTerm = { ...appState.shortTerm, ...data.shortTerm };
    }

    if (Array.isArray(data.hosts) && data.hosts.length) {
      appState.hosts = data.hosts;
    } else if (Array.isArray(data.voicePresets) && data.voicePresets.length) {
      appState.hosts = data.voicePresets;
    }
    appState.voicePresets = data.voicePresets?.length ? data.voicePresets : appState.hosts;

    if (data.weather) {
      appState.weather = data.weather;
    }

    appState.stats = data.stats || appState.stats;
    appState.taste = data.taste || '';
    appState.routines = data.routines || '';
    appState.moodRules = data.moodRules || '';
    appState.plan = data.plan || null;
    appState.schedule = data.schedule || null;
    appState.feature = data.feature || null;
    appState.messages = data.messages || [];
    programClientHooks?.setActiveFeature?.(appState.feature);
    programClientHooks?.renderPlan?.();

    // Resolve active host without clobbering an actively broadcasting host during auto-rotation
    const wantLang = normalizeHostLang(appState.settings.djLanguage || 'zh');
    const pinned = resolveHostById(appState.settings.pinnedHost);
    const activeBroadcastHost = resolveHostById(appState.activeBroadcast?.hostId);
    const preserveBroadcastHost =
      !pinned &&
      activeBroadcastHost &&
      normalizeHostLang(activeBroadcastHost.language) === wantLang;

    if (pinned) {
      setActiveHost(pinned);
    } else if (preserveBroadcastHost) {
      setActiveHost(activeBroadcastHost);
    } else if (
      data.activeHost &&
      normalizeHostLang(data.activeHost.language || resolveHostById(data.activeHost.id)?.language) === wantLang
    ) {
      setActiveHost(data.activeHost);
    } else {
      const byPersona = resolveHostById(appState.settings.persona);
      const poolFirst = getHostsByLanguage(wantLang)[0];
      setActiveHost(
        (byPersona && normalizeHostLang(byPersona.language) === wantLang ? byPersona : null) ||
          poolFirst ||
          FALLBACK_HOSTS[3]
      );
    }

    const radioName = appState.settings.radioName || 'ChrisFM';
    const localPrefs = isPublicListener() ? loadListenerLocalPrefs() : null;
    const effectiveFontFamily = isPublicListener()
      ? normalizeFontFamilyKey(localPrefs?.fontFamily || 'fusion')
      : normalizeFontFamilyKey(appState.settings.fontFamily || 'fusion');
    const effectiveHeroLayout = isPublicListener()
      ? (localPrefs?.heroLayout === 'center' ? 'center' : 'split')
      : (appState.settings.heroLayout || 'split');
    const effectiveMusicVol = isPublicListener()
      ? (localPrefs?.musicVolume ?? 80)
      : (appState.settings.musicVolume ?? 80);
    const effectiveDjVol = isPublicListener()
      ? (localPrefs?.djVolume ?? 92)
      : (appState.settings.djVolume ?? 92);

    document.documentElement.setAttribute('data-theme', 'dark');
    applyFontFamily(effectiveFontFamily, { persist: false });
    applyAccentColor(appState.settings.accentColor || 'cobalt', { persist: false });
    applyTalkFrequencyUI(appState.settings.talkFrequency || 'normal', { persist: false });
    applyHeroLayout(effectiveHeroLayout, { persist: false });
    applyMusicVolume(effectiveMusicVol, { persist: false });
    applyDjVolume(effectiveDjVol, { persist: false });
    renderAutoDriftBtn();
    syncDesktopClosePrefs();
    renderAllWordmarks();
    renderWeatherStrip();
    syncWeatherFx();

    if (data.enrichStatus && typeof data.enrichStatus === 'object') {
      appState.enrichStatus = { ...appState.enrichStatus, ...data.enrichStatus };
    }
    renderEnrichStatusUI();

    if (data.blocklist && typeof data.blocklist === 'object') {
      appState.blocklist = normalizeBlocklistLocal(data.blocklist);
      renderBlocklist();
    }
    const loadMemCount = toFiniteOrNull(data.memoryCount);
    if (loadMemCount !== null && loadMemCount >= 0) {
      appState.memoryCount = loadMemCount;
      if ($('memoryCountBadge')) $('memoryCountBadge').textContent = String(appState.memoryCount);
    }
    if (data.activePlaylistSession !== undefined) {
      appState.activePlaylistSession = data.activePlaylistSession?.active ? data.activePlaylistSession : null;
      renderPlaylistSessionBar();
    }
    if (data.sleepTimer && typeof data.sleepTimer === 'object') {
      applySleepTimerState(data.sleepTimer, { fromServer: true });
    }

    const targetStationId =
      data.activeStationId || appState.settings.activeStationId || appState.activeStationId || 'now';
    if (Array.isArray(data.stations) && data.stations.length) {
      applyStationsUI(data.stations, targetStationId, data.stationsMeta || {});
    } else {
      applyStationsUI(appState.stations, targetStationId, appState.stationsMeta || {});
      refreshStationsFromServer();
    }

    document.title = `${radioName} · 私人 AI 网易云电台`;

    if (appState.user) {
      const authLabel = `已登录 · ${appState.user.nickname} · 点击打开设置`;
      if ($('authBtnText')) $('authBtnText').textContent = appState.user.nickname;
      if ($('authBtn')) {
        $('authBtn').title = authLabel;
        $('authBtn').setAttribute('aria-label', authLabel);
      }
      const authAvatar = $('authAvatar');
      if (authAvatar) {
        if (appState.user.avatarUrl) {
          authAvatar.onerror = () => authAvatar.classList.add('hidden');
          authAvatar.src = appState.user.avatarUrl;
          authAvatar.classList.remove('hidden');
        } else {
          authAvatar.classList.add('hidden');
        }
      }
      $('consoleLoginBtn')?.classList.add('hidden');
      $('logoutBtn')?.classList.remove('hidden');
      if ($('systemStrip')) {
        $('systemStrip').textContent = `${(/^chrisfm$/i.test(radioName) ? 'CHRIS.FM' : radioName.toUpperCase())} // ${appState.user.nickname}（${appState.stats.songs} 首歌）`;
      }
      if ($('modalLibSummary')) {
        $('modalLibSummary').textContent = `当前账号：${appState.user.nickname}（${appState.stats.playlists} 个歌单 / ${appState.stats.songs} 首歌）`;
      }
    } else {
      const authLabel = '未登录 · 点击打开设置';
      if ($('authBtnText')) $('authBtnText').textContent = '未登录';
      if ($('authBtn')) {
        $('authBtn').title = authLabel;
        $('authBtn').setAttribute('aria-label', authLabel);
      }
      $('authAvatar')?.classList.add('hidden');
      $('consoleLoginBtn')?.classList.remove('hidden');
      $('logoutBtn')?.classList.add('hidden');
      if ($('systemStrip')) $('systemStrip').textContent = `${(/^chrisfm$/i.test(radioName) ? 'CHRIS.FM' : radioName.toUpperCase())} // 未登录网易云`;
      if ($('modalLibSummary')) {
        $('modalLibSummary').textContent = '尚未登录网易云音乐，可点击右侧按钮扫码同步歌单';
      }
    }

    pruneSessionMemory();
    const lastDjMsg = [...appState.messages].reverse().find((m) => m.role === 'dj' && String(m.text || '').trim());

    if (isPublicSharedMode()) {
      const liveCurTrack = data.live?.currentTrack || null;
      if (data.live?.activeBroadcast?.text) {
        updateLiveTicker(
          data.live.activeBroadcast.text,
          data.live.activeBroadcast.host?.name || appState.activeHost?.name
        );
      } else if (isRecentRelevantDjMessage(lastDjMsg, liveCurTrack)) {
        updateLiveTicker(lastDjMsg.text, lastDjMsg.hostName || appState.activeHost?.name);
      } else {
        updateLiveTicker(formatIdleLiveTickerText(liveCurTrack, data.live?.status), appState.activeHost?.name);
      }
    } else {
      // Pre-seed queue from latest DJ message tracks if queue is empty (local mode only)
      if (!appState.queue.length && appState.messages.length) {
        const lastTracksMsg = [...appState.messages].reverse().find((m) => m.tracks && m.tracks.length);
        if (lastTracksMsg) {
          appState.queue = [...lastTracksMsg.tracks];
          appState.currentIndex = 0;
          updateTrackDisplay(appState.queue[0]);
        }
      }
      const curTrack = appState.currentIndex >= 0 ? appState.queue[appState.currentIndex] : null;
      if (isRecentRelevantDjMessage(lastDjMsg, curTrack)) {
        updateLiveTicker(lastDjMsg.text, lastDjMsg.hostName || appState.activeHost?.name);
      } else if (!isAnyVoicePlaying() && !isMusicPlaying() && !appState.started) {
        updateLiveTicker('调频待机中 · 点击「↻ 换台」或给当班主播发一条热线', appState.activeHost?.name);
      }
    }

    syncFavsFromServer();

    refreshProfileCardView();
    renderQueue();
    renderMessages();
    updateHistoryBadges();
    renderStation();
    refreshAsciiChrome();
    syncSlimbarUI({ force: true });

    if (isPublicSharedMode()) {
      if (data.live) {
        applyLiveSnapshot(data.live);
      }
      if (isPublicListener() && !appState.listenerName) {
        openListenerJoinModal();
      }
      return;
    }

    // First-launch onboarding OR auto-start on enter (respecting sleepStopped lock)
    if (bootAutoStart && !appState.sleepStopped) {
      if (!appState.settings.onboarded) {
        openOnboardingWizard();
      } else if (appState.settings.autoPlayOnStart !== false && !appState.started) {
        startRadioStation({ auto: true });
      }
    }
  } catch {
    setStatus('连接断开，正在重连…', { error: true });
  }
}

// --- Public Bridge for Modular Program / Feature Client (`public/program-client.js`) ---
if (typeof window !== 'undefined') {
  window.ChrisApp = {
    state: appState,
    escapeHtml,
    renderTrackBadges,
    getQueueIds,
    getCurrentTrack: () => (appState.currentIndex >= 0 ? appState.queue[appState.currentIndex] : null),
    getEventSource: () => appState.eventSource,
    replaceUpcoming,
    appendUpcomingUnique,
    transitionToTrack,
    playTrackAt,
    playOrJumpTrack,
    playDjParts,
    playDjFromObj,
    setActiveHost,
    applyServerMessages,
    ingestBridgesPayload,
    applyStationDrift,
    setWindowMode,
    applyFontFamily,
    applyAccentColor,
    isPublicListener,
    isPublicSharedMode,
    isAdminPublicShared,
    applyLiveSnapshot,
    applyAdminLiveOrResync,
    resyncLiveFromServer,
    bumpTrackActionEpoch,
    sendAdminLiveControl,
    isSleepStopped: () => Boolean(appState.sleepStopped),
    clearSleepStop,
    flashStrip,
    setStatus,
    openModal,
    closeModal,
    registerProgramClient(hooks) {
      programClientHooks = hooks || null;
      if (appState.eventSource && typeof hooks?.bindSseHandlers === 'function') {
        hooks.bindSseHandlers(appState.eventSource);
      }
      if (appState.feature && typeof hooks?.setActiveFeature === 'function') {
        hooks.setActiveFeature(appState.feature);
      }
      if (typeof hooks?.renderPlan === 'function') {
        hooks.renderPlan();
      }
    },
  };
}

initDesktopBridge();
initAvatars();
syncMediaSessionHandlers();
applyFontFamily(appState.settings.fontFamily || 'fusion', { persist: false });
applyAccentColor(appState.settings.accentColor || 'cobalt', { persist: false });
applyStationsUI(DEFAULT_STATIONS, appState.activeStationId);
applyHeroLayout('split', { persist: false });
renderAutoDriftBtn();
renderAsciiVolBlocks(appState.settings.musicVolume ?? 80);
syncLyricsUI({ forceRebuild: true });
setHistoryOpen(false);
renderStation();
refreshAsciiChrome();
syncCanvasSuspension();
syncSlimbarUI({ force: true });
connectEvents();
loadState({ bootAutoStart: true });
