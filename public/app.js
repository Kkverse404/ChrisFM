// =========================================================================
// ChrisFM Frontend Controller
// Pure Dark Obsidian Console + Synced Lyrics + Dynamic Mood + Weather Overlay
// =========================================================================

// Live Broadcast Timing Constants
const BREATHING_GAP_MS = 500;
const SEGUE_LEAD_S = 15;
const REFILL_LOW_WATER_TRACKS = 2;
const REFILL_LEAD_S = 120;

// ASCII Box-Drawing Digits for 02 CLOCK // MOOD
const BOX_DIGITS = {
  '0': ['┌─┐', '│ │', '└─┘'],
  '1': [' ┐', ' │', ' ┴'],
  '2': ['──┐', '┌─┘', '└──'],
  '3': ['──┐', ' ─┤', '──┘'],
  '4': ['╷ ╷', '└─┤', '  ╵'],
  '5': ['┌──', '└─┐', '──┘'],
  '6': ['┌──', '├─┐', '└─┘'],
  '7': ['──┐', '  │', '  ╵'],
  '8': ['┌─┐', '├─┤', '└─┘'],
  '9': ['┌─┐', '└─┤', '──┘'],
  ':': ['   ', ' : ', '   '],
};

const COVER_STYLE_ORDER = ['braille', 'hyper', 'subblock', 'ascii60'];
const COVER_STYLE_BADGES = {
  braille: '88×88 BRAILLE',
  hyper: 'HYPERSTUDIO',
  subblock: '46×46 BLOCKS',
  ascii60: '52×32 EDGE',
};

const SPECTRUM_GLYPHS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'];

// Universal fallback 4-corner mood quads (overridden by backend dynamic moodQuads)
const DEFAULT_MOOD_QUADS = {
  tl: { key: 'tl', quadrant: 'surge', label: '呐喊', title: '呐喊 · 高能宣泄', hint: '高张力摇滚 / 现场失真 / 释放节拍', playlists: [], artists: [] },
  tr: { key: 'tr', quadrant: 'drive', label: '夜驾', title: '夜驾 · 都会律动', hint: '明快推进 / 复古律动 / 霓虹兜风', playlists: [], artists: [] },
  bl: { key: 'bl', quadrant: 'tipsy', label: '微醺', title: '微醺 · 深夜慢拍', hint: '暖色氛围 / 慵懒迷幻 / 深夜独处', playlists: [], artists: [] },
  br: { key: 'br', quadrant: 'zen', label: '留白', title: '留白 · 清透专注', hint: '器乐心流 / 轻柔人声 / 安静留白', playlists: [], artists: [] },
  personalized: false,
};

// Built-in fallback roster mirroring server/hosts.js (overridden by /api/state)
const FALLBACK_HOSTS = [
  { id: 'linwan', name: '林晚', label: '林晚 · 微醺女声', shortLabel: '林晚', language: 'zh', desc: '午夜清吧主理人，慵懒带气声，聊微醺爵士、城市夜色与旧唱片' },
  { id: 'hean', name: '何安', label: '何安 · 温柔小何', shortLabel: '何安', language: 'zh', desc: '温柔细腻的慢电台主播，擅长把日常细碎情绪和独立民谣轻轻缝在一起' },
  { id: 'shencan', name: '沈灿', label: '沈灿 · 知性灿灿', shortLabel: '沈灿', language: 'zh', desc: '清醒克制的白日主理人，专注时段挑器乐和聊编曲质感干脆利落' },
  { id: 'luyunzhou', name: '陆云舟', label: '陆云舟 · 深夜云舟', shortLabel: '陆云舟', language: 'zh', desc: '低沉松弛的深夜黑胶藏家，话少有分量，最懂摇滚、说唱与情绪暗涌' },
  { id: 'guyichen', name: '顾逸辰', label: '顾逸辰 · 书卷逸辰', shortLabel: '顾逸辰', language: 'zh', desc: '温润带书卷气的音乐专栏编辑，擅长讲年代背景、电影感与古典跨界' },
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
      <rect x="18" y="45" width="9" height="18" rx="4.5" fill="#e59a3c"/>
      <rect x="69" y="45" width="9" height="18" rx="4.5" fill="#e59a3c"/>
    </svg>`
  );

const FAVS_KEY = 'chrisfm_favs_v1';

function loadFavs() {
  try {
    return JSON.parse(localStorage.getItem(FAVS_KEY) || '[]');
  } catch {
    return [];
  }
}

function saveFavs(list) {
  try {
    localStorage.setItem(FAVS_KEY, JSON.stringify(list.slice(0, 200)));
  } catch {}
}

const appState = {
  user: null,
  settings: {
    radioName: 'ChrisFM',
    djLanguage: 'zh',
    pinnedHost: '',
    persona: 'luyunzhou',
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
    coverStyle: 'braille',
    coverTint: true,
    showLyricTranslation: false,
    musicVolume: 80,
    djVolume: 92,
    customSpeaker: '',
    theme: 'dark',
    moodCoord: { x: 0, y: 0 },
    exitOnClose: false,
  },
  moodQuads: DEFAULT_MOOD_QUADS,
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
    lastCenterStripText: '',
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
  favs: loadFavs(),
  drawerMode: 'queue',
  historyOpen: false,
  unreadHistoryCount: 0,
  isMini: false,
  started: false,
  startingStation: false,
  transitioning: false,
  hotlinePending: false,
  refilling: false,
  lastRefillFailAt: 0,
  bridges: {},
  triggeredSegues: new Set(),
  seguePlayedForTrackId: null,
  pendingManualIntroKey: '',
  pendingManualIntroTrackId: '',
  moodTuneSeq: 0,
  moodCommitTimer: null,
  lastCommittedMoodKey: '0,0',
  qrPollTimer: null,
  energyRaf: null,
  globeRaf: null,
  lastVoiceMeterTs: 0,
  lastEqFrameTs: 0,
  eqFrameIdx: 0,
  miniSubtitleResetTimer: null,
  lastClockMinuteKey: '',
  lastClockSecKey: '',
  preMuteVolume: 80,
  baseTickerText: '调频待机中 · 点击「▶ 开播」或给当班主播发一条热线',
  stripFlashTimer: null,
  stripUndoFn: null,
  activeBroadcast: null, // { parts, text, hostId, hostName, voiceLabel, segmentTitle, segmentType }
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
};

const $ = (id) => document.getElementById(id);
const musicAudio = $('musicAudio');
const ttsAudio = $('ttsAudio');
const previewAudio = new Audio();
previewAudio.preload = 'auto';
const callerAudio = new Audio();
callerAudio.preload = 'auto';

// --- Web Audio Graph (gain-node ducking + real music / voice energy) ---
let audioGraph = null;
try {
  audioGraph =
    typeof window !== 'undefined' && window.ChrisAudioGraph && typeof window.ChrisAudioGraph.init === 'function'
      ? window.ChrisAudioGraph.init(musicAudio, ttsAudio)
      : null;
} catch {
  audioGraph = null;
}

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

// --- Full-Chassis Translucent ASCII Weather Overlay Engine ---
const weatherFx =
  typeof window !== 'undefined' && typeof window.WeatherFxEngine === 'function' && $('fullWeatherCanvas')
    ? new window.WeatherFxEngine($('fullWeatherCanvas'))
    : null;

// --- Hardware Visual Modules (4-Mode ASCII Cover, Waveform Scrubber, Dynamic XY Mood Pad) ---
const coverMatrix =
  typeof window !== 'undefined' && window.ChrisHardware?.DotMatrixCoverEngine && $('coverMatrixCanvas')
    ? new window.ChrisHardware.DotMatrixCoverEngine($('coverMatrixCanvas'), $('miniCoverCanvas'), {
        coverStyle: appState.settings.coverStyle,
        filmTint: appState.settings.coverTint,
      })
    : null;

// --- Unified ASCII Slow-Typewriter Instances (Live Strip, Mini Subtitle, Broadcast Card, Active Lyric) ---
function createAsciiTyper(containerEl, mode) {
  if (!containerEl) return null;
  if (typeof window !== 'undefined' && typeof window.ChrisAsciiType?.AsciiTypewriter === 'function') {
    return new window.ChrisAsciiType.AsciiTypewriter(containerEl, {
      mode,
      glyphs: ['░', '▒'],
      reducedMotion: prefersReducedMotion(),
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
const miniTyper = createAsciiTyper($('miniSubtitle'), 'mini');
let cardTyper = null;
let lyricTyper = null;
let heroInstrSpectrumEl = null;

setTyperStatic(stripTyper, $('liveStripTicker'), appState.baseTickerText);
setTyperStatic(miniTyper, $('miniSubtitle'), '队列待续…');

const waveformScrubber =
  typeof window !== 'undefined' && window.ChrisHardware?.WaveformScrubber && $('waveformCanvas')
    ? new window.ChrisHardware.WaveformScrubber($('waveformCanvas'), {
        onScrubPreview: (sec) => {
          if (Number.isFinite(sec) && $('curTime')) $('curTime').textContent = fmtTimePad(sec);
        },
        onSeek: (sec) => {
          if (!musicAudio.duration || !Number.isFinite(musicAudio.duration) || !Number.isFinite(sec)) return;
          musicAudio.currentTime = Math.max(0, Math.min(musicAudio.duration, sec));
          if ($('curTime')) $('curTime').textContent = fmtTimePad(musicAudio.currentTime);
          updateMiniTimeReadout(musicAudio.currentTime, musicAudio.duration);
          appState.lyrics.activeIdx = -1;
          syncLyricsUI({ forceRebuild: true });
          syncWaveformUI();
          syncPrevBtnState();
        },
      })
    : null;

const moodPad =
  typeof window !== 'undefined' && window.ChrisHardware?.MoodXYPad && $('moodPadCanvas')
    ? new window.ChrisHardware.MoodXYPad($('moodPadCanvas'), {
        moodQuads: appState.moodQuads,
        onPreview: (mood) => handleMoodPreview(resolveMood(mood)),
        onCommit: (payload) => handleMoodCommit(payload),
      })
    : null;

function getCurrentBridgeStatus() {
  if (appState.settings.autoDj === false) {
    return { bridgeState: 'off', hostName: '' };
  }
  const curTrack = appState.currentIndex >= 0 ? appState.queue[appState.currentIndex] : null;
  const nextTrack =
    appState.currentIndex >= 0 && appState.currentIndex + 1 < appState.queue.length
      ? appState.queue[appState.currentIndex + 1]
      : null;
  if (!curTrack || !nextTrack) {
    return { bridgeState: 'pending', hostName: '' };
  }
  const key = `${curTrack.id}->${nextTrack.id}`;
  const bridge = appState.bridges[key];
  if (!bridge) {
    return { bridgeState: 'pending', hostName: '' };
  }
  const isSilence =
    bridge.segmentType === 'silence' ||
    (!(bridge.parts && bridge.parts.length) && !String(bridge.say || '').trim());
  if (isSilence) {
    return { bridgeState: 'silence', hostName: '' };
  }
  return { bridgeState: 'ready', hostName: bridge.hostName || '' };
}

const CUE_STATE_BY_BRIDGE = { ready: 'ready', pending: 'pending', silence: 'silent', off: 'silent' };

function syncWaveformUI() {
  if (!waveformScrubber) return;
  const { bridgeState, hostName } = getCurrentBridgeStatus();
  waveformScrubber.setCueState?.(CUE_STATE_BY_BRIDGE[bridgeState] || 'pending');
  const musicPlaying = !musicAudio.paused && !musicAudio.ended && Boolean(musicAudio.src);
  waveformScrubber.setState({
    currentTime: Number.isFinite(musicAudio.currentTime) ? musicAudio.currentTime : 0,
    duration: Number.isFinite(musicAudio.duration) ? musicAudio.duration : 0,
    playing: musicPlaying,
    speaking: isAnyVoicePlaying(),
    theme: 'dark',
    autoDj: appState.settings.autoDj !== false,
    outroLeadSec: SEGUE_LEAD_S,
    bridgeState,
    hostName,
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
    coverStyle: appState.settings.coverStyle || 'braille',
    filmTint: appState.settings.coverTint !== false,
  });
  moodPad?.setTheme?.('dark');
  syncWaveformUI();
  ensureEnergyLoop();
}

function isBroadcastCardOpen() {
  const overlay = $('broadcastOverlay');
  return Boolean(overlay && !overlay.classList.contains('hidden'));
}

// --- ASCII Voice Meter (15fps, [||||||....] or calm [ STANDBY ]) & 3-Char Track Equalizer (`▮▮▯`) ---
function formatMeterHtml(res, speaking) {
  if (!speaking) {
    return '[<span class="meter-standby"> STANDBY </span>]';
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
          activeCount: isSpk ? 4 : 0,
        };
  const html = formatMeterHtml(res, isSpk);
  if ($('liveVoiceMeter')) $('liveVoiceMeter').innerHTML = html;
  if ($('bcVoiceMeter')) $('bcVoiceMeter').innerHTML = html;
}

const ASCII_EQ_FRAMES = ['▮▯▯', '▮▮▯', '▯▮▮', '▮▮▮', '▯▮▯', '▮▯▮'];

function renderAsciiEq(energy01, playing, { force = false } = {}) {
  const el = $('miniEq');
  if (!el) return;
  if (!playing) {
    el.textContent = '▯▯▯';
    return;
  }
  if (prefersReducedMotion()) {
    el.textContent = '▮▮▯';
    return;
  }
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  if (!force && now - appState.lastEqFrameTs < 160) return;
  appState.lastEqFrameTs = now;
  appState.eqFrameIdx = (appState.eqFrameIdx + 1) % ASCII_EQ_FRAMES.length;
  const e = clamp01(energy01);
  if (e > 0.65) {
    el.textContent = appState.eqFrameIdx % 2 === 0 ? '▮▮▮' : '▯▮▮';
  } else if (e > 0.25) {
    el.textContent = ASCII_EQ_FRAMES[appState.eqFrameIdx];
  } else {
    el.textContent = appState.eqFrameIdx % 2 === 0 ? '▮▯▯' : '▯▮▯';
  }
}

function estimatePartDurationSec(text) {
  if (typeof window !== 'undefined' && typeof window.ChrisAsciiType?.computeWeightedProgress === 'function') {
    const metrics = window.ChrisAsciiType.computeWeightedProgress(text || '');
    return Math.max(1.2, metrics.totalWeight / 5.2);
  }
  return Math.max(1.2, Array.from(String(text || '')).length * 0.22);
}

function getSessionTotalDuration(session) {
  if (!session || !Array.isArray(session.partDurations)) return 0;
  const speechSum = session.partDurations.reduce((acc, v) => acc + (Number.isFinite(v) ? v : 0), 0);
  const gaps = Math.max(0, session.partDurations.length - 1) * (BREATHING_GAP_MS / 1000);
  return speechSum + gaps;
}

function syncSpeechTypewritersTick() {
  const session = appState.speechSession;
  if (!session || session.paused || session.gapTimer) return;
  if (ttsAudio.paused || !ttsAudio.src) return;

  const dur = Number(ttsAudio.duration);
  const t = Number(ttsAudio.currentTime) || 0;
  if (!Number.isFinite(dur) || dur <= 0) return;

  session.partDurations[session.partIndex] = dur;
  const calibrated = clamp01(((t - 0.10) / Math.max(0.25, dur - 0.28)) * 1.03);
  if (calibrated > session.maxPartProg) {
    session.maxPartProg = calibrated;
  }
  const p = session.maxPartProg;

  if (!appState.stripFlashTimer) {
    stripTyper?.setProgress(p);
  }
  miniTyper?.setProgress(p);
  if (isBroadcastCardOpen() && cardTyper && session.cardPartIndex === session.partIndex) {
    cardTyper.setProgress(p);
  }

  if ($('bcVoiceTime')) {
    const elapsed = session.elapsedBeforePart + t;
    const totalEst = Math.max(elapsed, getSessionTotalDuration(session));
    $('bcVoiceTime').textContent = `${fmtTimePad(elapsed)} / ${fmtTimePad(totalEst)}`;
  }
}

function ensureEnergyLoop() {
  const wantMusic = isMusicPlaying();
  const wantVoice = isAnyVoicePlaying();
  const shouldRun = !document.hidden && (wantMusic || wantVoice);

  if (!shouldRun) {
    if (appState.energyRaf) {
      cancelAnimationFrame(appState.energyRaf);
      appState.energyRaf = null;
    }
    coverMatrix?.setBeatEnergy?.(0);
    renderAsciiEq(0, wantMusic, { force: true });
    renderVoiceMeters(0, false, { force: true });
    return;
  }

  if (appState.energyRaf) return;

  const tick = () => {
    appState.energyRaf = null;
    const liveMusic = isMusicPlaying();
    const liveVoice = isAnyVoicePlaying();
    if (document.hidden || (!liveMusic && !liveVoice)) {
      coverMatrix?.setBeatEnergy?.(0);
      renderAsciiEq(0, liveMusic, { force: true });
      renderVoiceMeters(0, false, { force: true });
      return;
    }

    if (liveMusic) {
      const energy = audioGraph ? audioGraph.getMusicEnergy() : 0;
      coverMatrix?.setBeatEnergy?.(energy);
      syncLyricsUI();
      if (!appState.isMini) {
        renderAsciiEq(energy, true);
        renderInstrumentalSpectrum(energy, true);
        if (
          audioGraph &&
          typeof audioGraph.isActive === 'function' &&
          audioGraph.isActive() &&
          Number.isFinite(musicAudio.duration) &&
          musicAudio.duration > 0
        ) {
          const prog = clamp01(musicAudio.currentTime / musicAudio.duration);
          waveformScrubber?.setMeasuredEnergy?.(prog, energy);
        }
      }
    } else {
      coverMatrix?.setBeatEnergy?.(0);
      renderAsciiEq(0, false);
      renderInstrumentalSpectrum(0, false, { force: true });
    }

    if (liveVoice) {
      const ttsLive = isTtsPlaying();
      const ve = ttsLive && audioGraph ? audioGraph.getVoiceEnergy() : 0;
      renderVoiceMeters(ve, ttsLive || isCallerPlaying() || isPreviewPlaying());
      if (ttsLive) {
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
    ensureEnergyLoop();
  });
}

// Dynamic 4-Corner Mood Quads (aligned with backend moodQuads & hardware-widgets.js)
function normalizeMoodQuadsLocal(raw) {
  const src = raw && typeof raw === 'object' ? (raw.quads && typeof raw.quads === 'object' ? raw.quads : raw) : {};
  const mapCorner = (pos, legacyKey) => {
    const fb = DEFAULT_MOOD_QUADS[pos];
    const item = src[pos] || src[legacyKey] || {};
    return {
      key: pos,
      quadrant: fb.quadrant,
      label: String(item.label || '').trim() || fb.label,
      title: String(item.title || '').trim() || fb.title,
      hint: String(item.hint || item.shortHint || '').trim() || fb.hint,
      playlists: Array.isArray(item.playlists) ? item.playlists : [],
      artists: Array.isArray(item.artists) ? item.artists : [],
    };
  };
  return {
    tl: mapCorner('tl', 'surge'),
    tr: mapCorner('tr', 'drive'),
    bl: mapCorner('bl', 'tipsy'),
    br: mapCorner('br', 'zen'),
    personalized: Boolean(raw?.personalized),
  };
}

function applyMoodQuadsUI(rawQuads) {
  const quads = normalizeMoodQuadsLocal(rawQuads || appState.moodQuads);
  appState.moodQuads = quads;
  moodPad?.setMoodQuads?.(quads);

  ['tl', 'tr', 'bl', 'br'].forEach((pos) => {
    const el = document.querySelector(`#moodPadStage [data-quad-pos="${pos}"]`);
    if (el && quads[pos]) {
      el.textContent = quads[pos].label;
      el.dataset.quad = quads[pos].quadrant;
    }
  });

  const curCoord = moodPad?.getMood ? moodPad.getMood() : appState.settings.moodCoord || { x: 0, y: 0 };
  handleMoodPreview(resolveMood(curCoord));
}

function resolveMood(raw) {
  const x = Math.max(-1, Math.min(1, Number(raw?.x) || 0));
  const y = Math.max(-1, Math.min(1, Number(raw?.y) || 0));
  if (typeof window !== 'undefined' && typeof window.ChrisHardware?.describeMoodCoordClient === 'function') {
    return window.ChrisHardware.describeMoodCoordClient(x, y, appState.moodQuads);
  }
  const dist = Math.hypot(x, y);
  const base = { x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 };
  if (dist < 0.22) {
    return { ...base, key: 'center', quadrant: 'center', label: '平衡', title: '此刻平衡', hint: '顺应时段与天气', shortHint: '顺应时段与天气' };
  }
  const pos = y >= 0 ? (x <= 0 ? 'tl' : 'tr') : (x <= 0 ? 'bl' : 'br');
  const quad = (appState.moodQuads && appState.moodQuads[pos]) || DEFAULT_MOOD_QUADS[pos];
  return {
    ...base,
    key: pos,
    quadrant: quad.quadrant,
    label: quad.label,
    title: raw?.title || quad.title,
    hint: raw?.hint || raw?.shortHint || quad.hint,
    shortHint: raw?.shortHint || raw?.hint || quad.hint,
  };
}

function renderMoodReadout(text) {
  if ($('moodPadReadout')) $('moodPadReadout').textContent = text;
  if ($('historyMoodReadout')) $('historyMoodReadout').textContent = text;
}

function formatMoodCoords(mood) {
  const x = Number(mood?.x) || 0;
  const y = Number(mood?.y) || 0;
  return `X:${x >= 0 ? '+' : ''}${x.toFixed(2)} Y:${y >= 0 ? '+' : ''}${y.toFixed(2)}`;
}

function formatMoodCaption(mood) {
  const raw = String(mood?.hint || mood?.shortHint || '顺应时段与天气').trim();
  if (!raw) return '顺应时段与天气 · 松手下一首生效';
  return raw.includes('松手') ? raw : `${raw} · 松手下一首生效`;
}

function handleMoodPreview(mood) {
  if (!mood) return;
  renderMoodReadout(mood.title || '此刻平衡');
  if ($('moodCoordReadout')) $('moodCoordReadout').textContent = formatMoodCoords(mood);
  if ($('moodPadCaption')) $('moodPadCaption').textContent = formatMoodCaption(mood);
  document.querySelectorAll('#moodPadStage [data-quad]').forEach((el) => {
    const matched = el.dataset.quad === mood.quadrant;
    el.classList.toggle('active', matched);
    el.classList.toggle('is-active', matched);
  });
}

function handleMoodCommit(payload) {
  if (!payload) return;
  const mood = resolveMood(payload);
  const mode = payload.mode === 'now' ? 'now' : 'next';
  handleMoodPreview(mood);
  const coordKey = `${mood.x},${mood.y}`;
  if (coordKey === appState.lastCommittedMoodKey && mode !== 'now') return;
  runMoodTune(mood, mode);
}

function setMoodBusy(busy) {
  if (!moodPad) return;
  if (typeof moodPad.setBusy === 'function') moodPad.setBusy(busy);
  else moodPad.setLoading?.(busy);
}

function applyServerMessages(messages) {
  if (!Array.isArray(messages)) return;
  const prevLen = appState.messages.length;
  appState.messages = messages;
  if (!appState.historyOpen && messages.length > prevLen) {
    appState.unreadHistoryCount += messages.length - prevLen;
  }
  renderMessages();
  updateHistoryBadges();
}

// Swap everything after the current track for a fresh batch; the current song keeps playing.
function replaceUpcoming(tracks) {
  const cut = appState.currentIndex >= 0 ? appState.currentIndex + 1 : 0;
  const previous = appState.queue.slice(cut);
  appState.queue.splice(cut, appState.queue.length - cut, ...tracks);
  renderQueue();
  requestPreload(tracks.slice(0, 3));
  requestBridges(appState.queue.slice(Math.max(0, cut - 1), cut + 3));
  syncWaveformUI();
  return { cut, previous };
}

function undoMoodTune(swap, prevCoord, prevKey) {
  if (appState.currentIndex + 1 !== swap.cut) {
    setStatus('已经换到新歌了，这次撤销不了');
    return;
  }
  appState.moodTuneSeq += 1;
  appState.queue.splice(swap.cut, appState.queue.length - swap.cut, ...swap.previous);
  appState.lastCommittedMoodKey = prevKey;
  appState.settings.moodCoord = { ...prevCoord };
  moodPad?.setCoord?.(prevCoord.x, prevCoord.y, { silent: true });
  moodPad?.setError?.(null);
  handleMoodPreview(resolveMood(prevCoord));
  scheduleSettingsPersist({ moodCoord: prevCoord });
  renderQueue();
  requestBridges(appState.queue.slice(Math.max(0, swap.cut - 1), swap.cut + 3));
  syncWaveformUI();
  setStatus('已撤销，接着放原来的歌单');
}

async function runMoodTune(mood, mode = 'next') {
  const mySeq = ++appState.moodTuneSeq;
  const coordKey = `${mood.x},${mood.y}`;
  const prevCoord = { x: 0, y: 0, ...(appState.settings.moodCoord || {}) };
  const prevKey = appState.lastCommittedMoodKey;

  setMoodBusy(true);
  moodPad?.setError?.(null);
  renderMoodReadout(`调频中 · ${mood.title}`);

  try {
    const nowPlaying = appState.currentIndex >= 0 ? appState.queue[appState.currentIndex] : null;
    const res = await fetch('/api/radio/mood', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ x: mood.x, y: mood.y, nowPlaying }),
    });
    const data = await res.json().catch(() => ({}));
    if (mySeq !== appState.moodTuneSeq) return;
    if (!res.ok) throw new Error(data.error || '情绪调频失败');

    appState.lastCommittedMoodKey = coordKey;
    appState.settings.moodCoord = { x: mood.x, y: mood.y };

    if (data.host) setActiveHost(data.host);
    if (data.moodQuads) applyMoodQuadsUI(data.moodQuads);
    if (data.readyBridges) ingestBridgesPayload(data.readyBridges);
    if (data.weather) {
      appState.weather = data.weather;
      renderWeatherStrip();
      syncWeatherFx();
    }
    if (data.messages) applyServerMessages(data.messages);

    const tracks = data.tracks?.length ? data.tracks : data.dj?.tracks || [];
    const wasLive = Boolean(musicAudio.src);
    let swap = null;
    if (tracks.length) {
      swap = replaceUpcoming(tracks);
      if (mode === 'now' || !wasLive) {
        playTrackAt(swap.cut);
      }
    }

    const dj = data.dj;
    const parts = normalizeDjParts(dj?.parts, dj?.say || dj?.text, dj?.ttsUrl);
    if (parts.length && dj?.segmentType !== 'silence') {
      playDjParts(parts, {
        text: dj?.say || dj?.text,
        ttsUrl: dj?.ttsUrl,
        voiceLabel: dj?.voice,
        hostId: dj?.hostId || data.host?.id,
        hostName: dj?.hostName || data.host?.name,
        segmentTitle: dj?.segmentTitle || mood.title,
        segmentType: dj?.segmentType || 'bridge',
        openOverlay: false,
      });
    }

    renderMoodReadout(mood.title);
    if (swap && mode === 'next' && wasLive) {
      flashStrip(`已调到「${mood.title}」· 下一首生效`, {
        duration: 5000,
        undo: () => undoMoodTune(swap, prevCoord, prevKey),
      });
    } else {
      flashStrip(`已调到「${mood.title}」`);
    }
  } catch (err) {
    if (mySeq !== appState.moodTuneSeq) return;
    renderMoodReadout(mood.title);
    moodPad?.setError?.('没调上 · 点此重试', () => runMoodTune(mood, mode));
    setStatus(`情绪没调上：${err.message}`, { error: true });
  } finally {
    if (mySeq === appState.moodTuneSeq) {
      setMoodBusy(false);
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
let consecutiveMusicErrors = 0;
let chimeAudioCtx = null;

function clamp01(val) {
  return Math.max(0, Math.min(1, Number.isFinite(val) ? val : 0));
}

function clampPct(val, fallback = 80) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(100, Math.round(n)));
}

// Every music / voice level write goes through the audio graph controller (gain nodes,
// audio-clock ramps that keep running while rAF is paused). Without Web Audio the
// controller-less fallback writes el.volume directly.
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
  return clamp01(getMusicTargetVol() * 0.22);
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

function isAnyVoicePlaying() {
  return isTtsPlaying() || isPreviewPlaying() || isCallerPlaying();
}

function currentMusicLevel() {
  return isAnyVoicePlaying() ? getMusicDuckedVol() : getMusicTargetVol();
}

function duckMusicSmooth() {
  const target = getMusicDuckedVol();
  if (isMusicPlaying()) rampMusicLevel(target, 450);
  else setMusicLevel(target);
}

function restoreMusicSmooth() {
  if (isAnyVoicePlaying() || appState.previewState.loading) return;
  const target = getMusicTargetVol();
  if (isMusicPlaying()) rampMusicLevel(target, 600);
  else setMusicLevel(target);
}

// --- Web Audio API FM Hotline Connect Chime ---
function playCallInChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!chimeAudioCtx) chimeAudioCtx = new AudioCtx();
    if (chimeAudioCtx.state === 'suspended') {
      chimeAudioCtx.resume().catch(() => {});
    }
    const now = chimeAudioCtx.currentTime;
    const notes = [
      { freq: 784, start: 0, dur: 0.11, gain: 0.055 },
      { freq: 1174.66, start: 0.085, dur: 0.17, gain: 0.05 },
    ];
    for (const n of notes) {
      const osc = chimeAudioCtx.createOscillator();
      const g = chimeAudioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(n.freq, now + n.start);
      g.gain.setValueAtTime(0.0001, now + n.start);
      g.gain.linearRampToValueAtTime(n.gain, now + n.start + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, now + n.start + n.dur);
      osc.connect(g);
      g.connect(chimeAudioCtx.destination);
      osc.start(now + n.start);
      osc.stop(now + n.start + n.dur + 0.02);
    }
  } catch {}
}

function scheduleSettingsPersist(partial) {
  pendingSettingsPatch = { ...pendingSettingsPatch, ...partial };
  if (settingsSaveTimer) clearTimeout(settingsSaveTimer);
  settingsSaveTimer = setTimeout(() => {
    const body = { ...pendingSettingsPatch };
    pendingSettingsPatch = {};
    settingsSaveTimer = null;
    fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).catch(() => {});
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
function clearMiniSubtitleResetTimer() {
  if (appState.miniSubtitleResetTimer) {
    clearTimeout(appState.miniSubtitleResetTimer);
    appState.miniSubtitleResetTimer = null;
  }
}

function scheduleMiniSubtitleReset(delayMs = 1200) {
  clearMiniSubtitleResetTimer();
  appState.miniSubtitleResetTimer = setTimeout(() => {
    appState.miniSubtitleResetTimer = null;
    if (!isTtsPlaying()) {
      renderMiniSubtitle({ forceStatic: true });
    }
  }, delayMs);
}

function clearStripFlash({ restore = true } = {}) {
  if (appState.stripFlashTimer) {
    clearTimeout(appState.stripFlashTimer);
    appState.stripFlashTimer = null;
  }
  appState.stripUndoFn = null;
  $('liveStripUndoBtn')?.classList.add('hidden');
  $('liveOnAirStrip')?.classList.remove('is-system', 'is-error');
  if ($('liveStripHost')) {
    $('liveStripHost').textContent = appState.activeHost?.shortLabel || appState.activeHost?.name || '陆云舟';
  }
  if (restore) {
    if (isTtsPlaying() && appState.speechSession) {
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
    } else if (appState.settings.heroLayout === 'center') {
      appState.lyrics.lastCenterStripText = '';
      const snap = getActiveLyricSnapshot();
      if (snap && snap.line && snap.line.text) {
        syncCenterStripLyric(snap);
      } else {
        setTyperStatic(stripTyper, $('liveStripTicker'), appState.baseTickerText);
      }
    } else {
      appState.lyrics.lastCenterStripText = '';
      setTyperStatic(stripTyper, $('liveStripTicker'), appState.baseTickerText);
    }
  }
}

function flashStrip(text, { duration = 4000, undo = null, error = false, force = false } = {}) {
  const clean = String(text || '')
    .replace(/^\[(?:SYS|ERR)\]\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return;
  if (isTtsPlaying() && !error && !undo && !force) return;

  if (appState.stripFlashTimer) {
    clearTimeout(appState.stripFlashTimer);
    appState.stripFlashTimer = null;
  }
  appState.stripUndoFn = typeof undo === 'function' ? undo : null;
  $('liveStripUndoBtn')?.classList.toggle('hidden', !appState.stripUndoFn);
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
  const nextName = hostInfo.name || hostInfo.hostName || matched?.name || matched?.shortLabel || appState.activeHost?.name || '陆云舟';
  const nextId = hostInfo.id || hostInfo.hostId || matched?.id || appState.activeHost?.id || 'luyunzhou';
  appState.activeHost = {
    id: nextId,
    name: nextName,
    shortLabel: matched?.shortLabel || nextName,
    language: matched?.language || appState.settings.djLanguage || 'zh',
  };
  renderActiveHostUI();
}

function renderActiveHostUI() {
  const hostName = appState.activeHost?.shortLabel || appState.activeHost?.name || '陆云舟';
  if ($('liveStripHost') && !appState.stripFlashTimer) $('liveStripHost').textContent = hostName;
  if ($('miniHostName')) $('miniHostName').textContent = hostName;
  if ($('chatInput')) {
    $('chatInput').placeholder = `跟${hostName}说点什么，或点一首歌…`;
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
  const curSec = Number.isFinite(musicAudio.currentTime) ? musicAudio.currentTime : 0;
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
      : Number.isFinite(musicAudio.duration) && musicAudio.duration > line.t
        ? musicAudio.duration
        : line.t + 4;
  const span = Math.max(1.2, (nextT - line.t) * 0.85);
  const prog = curSec < line.t ? 0 : clamp01((curSec - line.t) / span);
  return { idx, line, nextT, prog };
}

function renderMiniSubtitle({ forceStatic = false } = {}) {
  const outerEl = $('miniSubtitle');
  if (!outerEl) return;

  if (!forceStatic && isTtsPlaying() && appState.speechSession) {
    clearMiniSubtitleResetTimer();
    const session = appState.speechSession;
    const part = session.parts[session.partIndex];
    const hostName = appState.activeBroadcast?.hostName || appState.activeHost?.shortLabel || appState.activeHost?.name || '主播';
    if ($('miniSubPrefix')) $('miniSubPrefix').textContent = `${hostName} ›`;
    const line = String(part?.text || appState.activeBroadcast?.text || '').replace(/\s+/g, ' ').trim();
    if (line) {
      if (miniTyper) {
        if (miniTyper.text !== line) {
          miniTyper.setText(line);
          miniTyper.setProgress(session.maxPartProg || 0);
        }
        if (session.gapTimer || session.paused) {
          miniTyper.setCursorState('pause');
        }
      } else {
        outerEl.textContent = line;
      }
    }
    return;
  }

  if (!forceStatic && appState.miniSubtitleResetTimer) {
    return;
  }

  // When DJ is silent and current track has synced lyrics, show current lyric line
  const activeLyr = getActiveLyricSnapshot();
  if (activeLyr && activeLyr.line && activeLyr.line.text && appState.currentIndex >= 0) {
    if ($('miniSubPrefix')) $('miniSubPrefix').textContent = '♪';
    const lyrText = activeLyr.line.text;
    if (!miniTyper || miniTyper.text !== lyrText || miniTyper.cursorState !== 'idle') {
      setTyperStatic(miniTyper, outerEl, lyrText);
    }
    return;
  }

  if ($('miniSubPrefix')) $('miniSubPrefix').textContent = 'NEXT //';
  const nextTrack =
    appState.currentIndex >= 0 && appState.currentIndex + 1 < appState.queue.length
      ? appState.queue[appState.currentIndex + 1]
      : null;
  const nextText = nextTrack
    ? `${nextTrack.name}${nextTrack.artist ? ` — ${nextTrack.artist}` : ''}`
    : '队列待续…';
  if (!miniTyper || miniTyper.text !== nextText || miniTyper.cursorState !== 'idle') {
    setTyperStatic(miniTyper, outerEl, nextText);
  }
}

// --- 01 NOW PLAYING: Synced Lyrics, Instrumental 12-Bar Spectrum, Cover Style & Layout ---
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

function syncCenterStripLyric(snap) {
  if (isAnyVoicePlaying() || appState.stripFlashTimer) return;
  if (appState.settings.heroLayout !== 'center') {
    if (appState.lyrics.lastCenterStripText) {
      appState.lyrics.lastCenterStripText = '';
      setTyperStatic(stripTyper, $('liveStripTicker'), appState.baseTickerText);
    }
    return;
  }
  if (snap && snap.line && snap.line.text) {
    const display = `♪ ${snap.line.text}`;
    if (display !== appState.lyrics.lastCenterStripText) {
      appState.lyrics.lastCenterStripText = display;
      setTyperStatic(stripTyper, $('liveStripTicker'), display);
    }
  } else if (appState.lyrics.lastCenterStripText) {
    appState.lyrics.lastCenterStripText = '';
    setTyperStatic(stripTyper, $('liveStripTicker'), appState.baseTickerText);
  }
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
  requestAnimationFrame(syncWeatherGeometry);
}

function syncLyricsUI({ forceRebuild = false } = {}) {
  const listEl = $('heroLyricsList');
  const centerEl = $('centerSingleLyric');
  const curTrack = appState.currentIndex >= 0 ? appState.queue[appState.currentIndex] : null;
  const lyr = appState.lyrics;

  if (!curTrack) {
    if (forceRebuild || lyr.activeIdx !== -2) {
      lyr.activeIdx = -2;
      renderHeroFallbackPanel('[ STANDBY // 等待调频 ]', '点击「▶ 开播」或给主播留言点歌', { showSpectrum: false });
      if (centerEl) centerEl.textContent = '等待调频或点击「▶ 开播」';
      syncCenterStripLyric(null);
    }
    return;
  }

  if (lyr.loading) {
    if (forceRebuild || lyr.activeIdx !== -3) {
      lyr.activeIdx = -3;
      renderHeroFallbackPanel('[ LYRICS // SYNCING ]', curTrack.album || curTrack.artist || curTrack.name || '', {
        showSpectrum: false,
      });
      if (centerEl) centerEl.textContent = `${curTrack.name}${curTrack.artist ? ` — ${curTrack.artist}` : ''}`;
    }
    return;
  }

  if (lyr.instrumental || !lyr.lines.length) {
    if (forceRebuild || lyr.activeIdx !== -4) {
      lyr.activeIdx = -4;
      const sub = curTrack.album || curTrack.artist || curTrack.name || '';
      renderHeroFallbackPanel('[ INSTRUMENTAL // 纯音乐 ]', sub, { showSpectrum: true });
      if (centerEl) centerEl.textContent = `${curTrack.name}${curTrack.artist ? ` — ${curTrack.artist}` : ''} · 纯音乐`;
      syncCenterStripLyric(null);
      if (!isTtsPlaying()) renderMiniSubtitle();
    }
    return;
  }

  const snap = getActiveLyricSnapshot();
  if (!snap) return;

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
      row.title = `跳转到 ${fmtTimePad(item.t)}`;
      row.addEventListener('click', () => {
        if (!musicAudio.src || !Number.isFinite(musicAudio.duration)) return;
        const targetSec = Math.max(0, Math.min(musicAudio.duration, item.t + 0.05));
        musicAudio.currentTime = targetSec;
        if ($('curTime')) $('curTime').textContent = fmtTimePad(targetSec);
        updateMiniTimeReadout(targetSec, musicAudio.duration);
        lyr.activeIdx = -1;
        syncLyricsUI({ forceRebuild: true });
        syncWaveformUI();
        syncPrevBtnState();
      });

      const ts = document.createElement('span');
      ts.className = 'hero-lyric-ts';
      ts.textContent = `${fmtTimePad(item.t)} │ ${isActive ? '▸' : ' '}`;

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

      row.appendChild(ts);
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

    requestAnimationFrame(syncWeatherGeometry);
    if (!isTtsPlaying()) renderMiniSubtitle();
    syncCenterStripLyric(snap);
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

  if (centerEl) {
    if (prefersReducedMotion() || !playing) {
      centerEl.textContent = snap.line.text;
    } else {
      const chars = Array.from(snap.line.text || '');
      const revealed = lyricTyper ? Math.max(1, lyricTyper.revealedCount) : chars.length;
      const sliced = chars.slice(0, revealed).join('');
      const cursor = snap.prog < 0.98 ? '_' : '';
      centerEl.textContent = `${sliced}${cursor}`;
    }
  }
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
    const data = await res.json().catch(() => ({}));
    if (mySeq !== lyr.seq) return;

    const rawLines = Array.isArray(data.lines) ? data.lines : [];
    const cleaned = rawLines
      .map((item) => ({
        t: Number.isFinite(Number(item?.t)) ? Math.max(0, Number(item.t)) : 0,
        text: String(item?.text || '').trim(),
        trans: String(item?.trans || '').trim(),
      }))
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
    lyr.instrumental = true;
    lyr.hasTranslation = false;
    lyr.lines = [];
    lyr.activeIdx = -1;
    syncLyricsUI({ forceRebuild: true });
  } finally {
    if (lyr.abortCtrl === ctrl) lyr.abortCtrl = null;
  }
}

function applyCoverVisuals({ persist = false } = {}) {
  const rawStyle = String(appState.settings.coverStyle || 'braille').trim().toLowerCase();
  const style = COVER_STYLE_ORDER.includes(rawStyle) ? rawStyle : 'braille';
  const tint = appState.settings.coverTint !== false;
  appState.settings.coverStyle = style;
  appState.settings.coverTint = tint;

  const badgeText = COVER_STYLE_BADGES[style] || COVER_STYLE_BADGES.braille;
  if ($('coverStyleCycleBtn')) $('coverStyleCycleBtn').textContent = badgeText;
  if ($('coverStyleCycleCenterBtn')) $('coverStyleCycleCenterBtn').textContent = badgeText;
  if ($('coverStyleSelect')) $('coverStyleSelect').value = style;
  if ($('coverTintSelect')) $('coverTintSelect').value = String(tint);

  coverMatrix?.setCoverStyle?.(style);
  coverMatrix?.setFilmTint?.(tint);

  if (persist) {
    scheduleSettingsPersist({ coverStyle: style, coverTint: tint });
  }
}

function cycleCoverStyle() {
  const cur = String(appState.settings.coverStyle || 'braille').trim().toLowerCase();
  const idx = COVER_STYLE_ORDER.indexOf(cur);
  const next = COVER_STYLE_ORDER[(idx + 1) % COVER_STYLE_ORDER.length];
  appState.settings.coverStyle = next;
  applyCoverVisuals({ persist: true });
}

function applyHeroLayout(layout, { persist = false } = {}) {
  const next = layout === 'center' ? 'center' : 'split';
  appState.settings.heroLayout = next;

  const hero = $('seamHero');
  if (hero) {
    hero.dataset.heroLayout = next;
    hero.dataset.section = next === 'center' ? '01 COVER // GALLERY' : '01 NOW PLAYING // COVER + LYRICS';
  }
  if ($('heroLayoutSelect')) $('heroLayoutSelect').value = next;

  syncCenterStripLyric(getActiveLyricSnapshot());
  requestAnimationFrame(() => {
    coverMatrix?.resize?.();
    coverMatrix?.renderOnce?.();
    syncWeatherGeometry();
  });

  if (persist) {
    scheduleSettingsPersist({ heroLayout: next });
  }
}

$('heroLayoutToggleBtn')?.addEventListener('click', () => applyHeroLayout('center', { persist: true }));
$('heroBackToSplitBtn')?.addEventListener('click', () => applyHeroLayout('split', { persist: true }));
$('coverStyleCycleBtn')?.addEventListener('click', cycleCoverStyle);
$('coverStyleCycleCenterBtn')?.addEventListener('click', cycleCoverStyle);

// --- Full-Chassis Translucent ASCII Weather Overlay Sync ---
function clampWeatherIntensity(val) {
  const n = Math.round(Number(val));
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

function syncWeatherGeometry() {
  if (!weatherFx) return;
  const chassisEl = $('chassis');
  if (!chassisEl || appState.isMini) {
    weatherFx.setSeamYs?.([]);
    weatherFx.setSoftMaskRects?.([]);
    return;
  }
  const baseRect = chassisEl.getBoundingClientRect();
  if (baseRect.width <= 0 || baseRect.height <= 0) return;

  const seamIds = ['seamHero', 'seamStudio', 'seamDeck', 'seamQueue', 'seamOnAir'];
  const seamYs = seamIds
    .map((id) => {
      const el = $(id);
      if (!el) return -1;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return -1;
      return Math.round(r.top - baseRect.top);
    })
    .filter((y) => y > 20);
  weatherFx.setSeamYs?.(seamYs);

  const maskPad = 8;
  const maskTargets = [
    $('heroLyricsList'),
    appState.settings.heroLayout === 'center' ? $('heroCenterBar') : null,
    chassisEl.querySelector('.clock-bay'),
    $('asciiBoxClock'),
    $('moodPadStage'),
    chassisEl.querySelector('.mood-pad-bay .bay-head'),
    $('moodPadCaption'),
    chassisEl.querySelector('.deck-row'),
    chassisEl.querySelector('.scrub-row'),
    $('queueStripBtn'),
    isQueueDrawerOpen() ? $('queueDrawer') : null,
    chassisEl.querySelector('.live-strip-header'),
    $('liveStripTicker'),
    appState.historyOpen ? $('chatMessages') : null,
  ];
  const seenEls = new Set();
  const rects = [];
  for (const el of maskTargets) {
    if (!el || seenEls.has(el)) continue;
    seenEls.add(el);
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    const x0 = Math.max(0, Math.round(r.left - baseRect.left - maskPad));
    const y0 = Math.max(0, Math.round(r.top - baseRect.top - maskPad));
    const x1 = Math.min(Math.round(baseRect.width), Math.round(r.right - baseRect.left + maskPad));
    const y1 = Math.min(Math.round(baseRect.height), Math.round(r.bottom - baseRect.top + maskPad));
    if (x1 > x0 && y1 > y0) {
      rects.push({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
    }
  }
  weatherFx.setSoftMaskRects?.(rects);
}

const updateWeatherSoftMask = syncWeatherGeometry;

function syncWeatherFx() {
  if (!weatherFx) return;
  const override = String(appState.settings.weatherFxOverride || 'auto').trim().toLowerCase();
  const isOff = override === 'off' || appState.settings.weatherFxEnabled === false;
  const intensity = clampWeatherIntensity(appState.settings.weatherIntensity);
  appState.settings.weatherIntensity = intensity;

  weatherFx.setReducedMotion?.(prefersReducedMotion());
  weatherFx.setIntensity?.(intensity);
  weatherFx.setEnabled?.(!isOff);
  weatherFx.setPaused?.(appState.isMini || isOff);
  if (!isOff) {
    weatherFx.setWeather?.(resolveEffectiveFxKind());
    requestAnimationFrame(syncWeatherGeometry);
  }
}

if (typeof ResizeObserver !== 'undefined' && $('chassis')) {
  new ResizeObserver(() => {
    syncWeatherGeometry();
    if (appState.lyrics.lines.length) {
      const wantCount = isMobileNarrow() ? 3 : 5;
      if (wantCount !== appState.lyrics.visibleCount) {
        syncLyricsUI({ forceRebuild: true });
      }
    }
  }).observe($('chassis'));
}
if (typeof window !== 'undefined') {
  window.addEventListener('resize', () => {
    syncWeatherGeometry();
    if (appState.lyrics.lines.length) {
      const wantCount = isMobileNarrow() ? 3 : 5;
      if (wantCount !== appState.lyrics.visibleCount) {
        syncLyricsUI({ forceRebuild: true });
      }
    }
  });
}
if (reducedMotionMQ && typeof reducedMotionMQ.addEventListener === 'function') {
  reducedMotionMQ.addEventListener('change', () => {
    const rm = prefersReducedMotion();
    syncWeatherFx();
    stripTyper?.setReducedMotion?.(rm);
    miniTyper?.setReducedMotion?.(rm);
    cardTyper?.setReducedMotion?.(rm);
    lyricTyper?.setReducedMotion?.(rm);
    coverMatrix?.setReducedMotion?.(rm);
    renderVoiceMeters(0, isAnyVoicePlaying(), { force: true });
    renderAsciiEq(0, isMusicPlaying(), { force: true });
    renderInstrumentalSpectrum(0, isMusicPlaying(), { force: true });
    if (isBroadcastCardOpen() && appState.activeBroadcast) {
      syncBroadcastTranscriptCard();
    }
  });
}

function renderWeatherStrip() {
  const w = appState.weather;
  const fxKind = w?.fxKind || resolveEffectiveFxKind();
  const iconSvg = renderWeatherIconSvg(fxKind);

  if (w) {
    const tempTxt = Number.isFinite(Number(w.temperature)) ? `${Math.round(Number(w.temperature))}°C` : '--°C';
    if ($('miniWeather')) $('miniWeather').innerHTML = `${iconSvg}<span>${tempTxt}</span>`;
    if ($('consoleWeatherPreview')) {
      const apparent = Number.isFinite(Number(w.apparentTemperature)) ? `体感 ${Math.round(Number(w.apparentTemperature))}°C` : '';
      const sunset = w.sunset ? `日落 ${w.sunset}` : '';
      const detail = [w.city, `${w.skyconLabel || ''} ${tempTxt}`, apparent, sunset, w.hourlyRainHint || w.forecastKeypoint]
        .filter(Boolean)
        .join(' · ');
      $('consoleWeatherPreview').textContent = detail;
    }
  } else {
    const fallbackCity = (appState.settings.city || '').trim();
    if ($('miniWeather')) $('miniWeather').innerHTML = `${iconSvg}<span>--°C</span>`;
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

// --- ASCII Box-Drawing Clock (02 CLOCK // MOOD) + Mini & Topbar Clocks ---
function buildBoxClockText(hh, mm) {
  const chars = [hh[0], hh[1], ':', mm[0], mm[1]];
  return [0, 1, 2]
    .map((row) => chars.map((c) => (BOX_DIGITS[c] || BOX_DIGITS['0'])[row]).join(' '))
    .join('\n');
}

function renderBoxClock() {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  const secKey = `${hh}:${mm}:${ss}`;
  if (secKey === appState.lastClockSecKey) return;
  appState.lastClockSecKey = secKey;

  if ($('clockSecText')) $('clockSecText').textContent = `:${ss}`;
  if ($('clockSecRail')) {
    const railCols = 14;
    const lit = Math.max(1, Math.round((now.getSeconds() / 60) * railCols));
    $('clockSecRail').innerHTML = `<span class="sec-rail-on">${'━'.repeat(lit)}</span><span class="sec-rail-off">${'─'.repeat(railCols - lit)}</span>`;
  }

  const minuteKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}-${hh}:${mm}`;
  if (minuteKey !== appState.lastClockMinuteKey) {
    appState.lastClockMinuteKey = minuteKey;
    if ($('asciiBoxClock')) {
      $('asciiBoxClock').textContent = buildBoxClockText(hh, mm);
    }
    if ($('miniDotClock')) {
      $('miniDotClock').textContent = `${hh}:${mm}`;
    }
    if ($('topbarClock')) {
      $('topbarClock').textContent = `${hh}:${mm}`;
    }

    const days = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
    const mon = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    if ($('clockDateCompact')) {
      $('clockDateCompact').textContent = `${days[now.getDay()]} · ${mon}/${day}`;
    }
  }
}

setInterval(renderBoxClock, 1000);
renderBoxClock();

// --- Modals, Focus Trap, Focus Restore & Global Keyboard Dispatcher (OPT-04 & OPT-21) ---
const MODAL_Z_ORDER = ['qrModal', 'onboardingModal', 'shortcutModal', 'planModal', 'profileModal'];
const modalOpeners = new Map();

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
  if (id === 'qrModal' && appState.qrPollTimer) {
    clearInterval(appState.qrPollTimer);
    appState.qrPollTimer = null;
  }
  if (id === 'profileModal') {
    if (appState.globeRaf) {
      cancelAnimationFrame(appState.globeRaf);
      appState.globeRaf = null;
    }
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
  if (!musicAudio.src || !Number.isFinite(musicAudio.duration) || musicAudio.duration <= 0) return;
  const next = Math.max(0, Math.min(musicAudio.duration, (musicAudio.currentTime || 0) + deltaSec));
  musicAudio.currentTime = next;
  if ($('curTime')) $('curTime').textContent = fmtTimePad(next);
  updateMiniTimeReadout(next, musicAudio.duration);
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
    e.preventDefault();
    if (e.shiftKey) advanceNextManual();
    else seekByDelta(5);
    return;
  }

  if (e.key === 'ArrowLeft') {
    e.preventDefault();
    seekByDelta(-5);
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
  requestAnimationFrame(() => {
    syncWeatherGeometry();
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

// --- Mini Floating Always-on-Top Hardware Bar (OPT-18, OPT-19) ---
function updateMiniTrackMarquee() {
  const titleEl = $('miniTrackTitle');
  if (!titleEl || !titleEl.parentElement) return;
  titleEl.classList.remove('marquee');
  if (prefersReducedMotion()) return;
  const overflow = titleEl.scrollWidth - titleEl.parentElement.clientWidth;
  if (overflow > 6) {
    titleEl.style.setProperty('--marquee-shift', `-${overflow + 12}px`);
    titleEl.classList.add('marquee');
  }
}

function applyMiniModeUI(enabled) {
  appState.isMini = Boolean(enabled);
  document.body.classList.toggle('is-mini', appState.isMini);
  if ($('miniModeBtn')) {
    $('miniModeBtn').classList.toggle('accent', appState.isMini);
  }
  syncWeatherFx();
  if (appState.isMini) {
    syncMiniTrackDisplay();
  }
  renderMiniSubtitle();
  ensureEnergyLoop();
  if (appState.isMini) {
    requestAnimationFrame(() => {
      syncMiniTrackDisplay();
      coverMatrix?.resize?.();
      coverMatrix?.renderOnce?.();
    });
  } else {
    requestAnimationFrame(() => {
      syncWeatherGeometry();
      syncHardwareWidgets();
    });
  }
}

async function toggleMiniMode(target) {
  const next = typeof target === 'boolean' ? target : !appState.isMini;
  if (window.chrisDesktop && typeof window.chrisDesktop.setMiniMode === 'function') {
    try {
      const actual = await window.chrisDesktop.setMiniMode(next);
      applyMiniModeUI(actual);
      return;
    } catch {}
  }
  applyMiniModeUI(next);
}

$('miniModeBtn')?.addEventListener('click', () => toggleMiniMode(!appState.isMini));
$('miniExpandBtn')?.addEventListener('click', () => toggleMiniMode(false));
$('miniCover')?.addEventListener('dblclick', () => toggleMiniMode(false));
$('miniTrackWrap')?.addEventListener('dblclick', () => toggleMiniMode(false));
$('miniPrevBtn')?.addEventListener('click', () => $('prevBtn')?.click());
$('miniPlayPauseBtn')?.addEventListener('click', () => $('playPauseBtn')?.click());
$('miniNextBtn')?.addEventListener('click', () => $('nextBtn')?.click());

// --- Browser Autoplay Unlock Helper (OPT-10, OPT-13, OPT-29) ---
function armAutoplayUnlock({ music = false, dj = false } = {}) {
  if (music) appState.pendingAutoplay.music = true;
  if (dj) appState.pendingAutoplay.dj = true;
  if (appState.autoplayUnlockArmed) {
    renderStation();
    return;
  }
  appState.autoplayUnlockArmed = true;
  renderStation();
  updateLiveTicker('浏览器需要一次点击即可出声 · 点任意处立刻开播', undefined, { preserveBase: false });

  const unlockHandler = (ev) => {
    appState.autoplayUnlockArmed = false;
    window.removeEventListener('pointerdown', unlockHandler, true);
    window.removeEventListener('keydown', unlockHandler, true);
    resumeAudioGraph();

    const target = ev && ev.target && typeof ev.target.closest === 'function' ? ev.target : null;
    const hitPlayToggle = Boolean(target && target.closest('#playPauseBtn, #miniPlayPauseBtn'));
    const hitVoiceToggle = Boolean(target && target.closest('#bcVoicePlayBtn'));

    const wantMusic = appState.pendingAutoplay.music && !hitPlayToggle;
    const wantDj = appState.pendingAutoplay.dj && !hitVoiceToggle;
    appState.pendingAutoplay = { music: false, dj: false };

    if (wantMusic && musicAudio.src && musicAudio.paused) {
      setMusicLevel(isAnyVoicePlaying() || wantDj ? getMusicDuckedVol() : getMusicTargetVol());
      musicAudio.play().then(renderStation).catch(() => renderStation());
    }
    if (wantDj && appState.speechSession && ttsAudio.src && ttsAudio.paused) {
      setVoiceLevel(getDjTargetVol());
      duckMusicSmooth();
      ttsAudio.play().then(renderStation).catch(() => renderStation());
    } else {
      renderStation();
    }
  };

  window.addEventListener('pointerdown', unlockHandler, true);
  window.addEventListener('keydown', unlockHandler, true);
}

// --- Single Station State Writer (OPT-10: strictly one write site for station status) ---
const STATION_PHASE_COPY = {
  unlock: '点击任意处开启声音',
  speaking: '主播说话中',
  tuning: '正在接听…',
  playing: '播放中',
  paused: '已暂停',
};

function syncPrevBtnState() {
  const disabled = appState.currentIndex <= 0 && (musicAudio.currentTime || 0) <= 3;
  if ($('prevBtn')) $('prevBtn').disabled = disabled;
  if ($('miniPrevBtn')) $('miniPrevBtn').disabled = disabled;
}

function renderStation() {
  const musicPlaying = isMusicPlaying();
  const voiceSpeaking = isAnyVoicePlaying();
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

  if ($('onAirStatus')) $('onAirStatus').textContent = STATION_PHASE_COPY[phase] || '已暂停';

  ['liveStripDot', 'miniLiveDot'].forEach((id) => {
    $(id)?.classList.toggle('speaking', voiceSpeaking);
  });

  $('playIcon')?.classList.toggle('hidden', musicPlaying);
  $('pauseIcon')?.classList.toggle('hidden', !musicPlaying);
  $('miniPlayIcon')?.classList.toggle('hidden', musicPlaying);
  $('miniPauseIcon')?.classList.toggle('hidden', !musicPlaying);
  $('miniEq')?.classList.toggle('active', musicPlaying);

  const startBtn = $('startStationBtn');
  if (startBtn) {
    startBtn.disabled = Boolean(appState.startingStation);
    if (appState.startingStation) {
      startBtn.textContent = '调频中…';
      startBtn.title = '正在为你调频选歌';
    } else if (musicPlaying || appState.started || appState.queue.length) {
      startBtn.textContent = '↻ 重新选台';
      startBtn.title = '按当前时段/天气/情绪重排整组歌单';
    } else {
      startBtn.textContent = '▶ 开播';
      startBtn.title = '一键调频开播私人电台';
    }
  }

  const voiceLabel = ttsPlaying ? '暂停主播' : appState.speechSession ? '继续主播' : '重播本段';
  if ($('bcVoiceGlyph')) $('bcVoiceGlyph').textContent = ttsPlaying ? '❚❚' : '▶';
  if ($('bcVoicePlayLabel')) $('bcVoicePlayLabel').textContent = voiceLabel;
  if ($('bcVoicePlayBtn')) $('bcVoicePlayBtn').setAttribute('aria-label', voiceLabel);
  $('reopenCardBtn')?.setAttribute('aria-expanded', String(isBroadcastCardOpen()));

  renderAsciiEq(0, musicPlaying, { force: !musicPlaying });
  renderVoiceMeters(0, voiceSpeaking, { force: !voiceSpeaking });
  syncPrevBtnState();
  renderMiniSubtitle();
  syncHardwareWidgets();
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
  const now = new Date();
  const h = now.getHours();
  let fallbackHeadline = '深夜独白';
  if (h >= 6 && h < 10) fallbackHeadline = '晨间微风';
  else if (h >= 10 && h < 13) fallbackHeadline = '上午专注';
  else if (h >= 13 && h < 18) fallbackHeadline = '午后漫游';
  else if (h >= 18 && h < 22) fallbackHeadline = '傍晚归途';

  const hostName = appState.activeBroadcast?.hostName || appState.activeHost?.name || '陆云舟';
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

function stopDjSpeech({ restoreMusic = true } = {}) {
  speechSeq += 1;
  clearMiniSubtitleResetTimer();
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
  if (!appState.stripFlashTimer) {
    stripTyper?.setCursorState('idle');
  }
  miniTyper?.setCursorState('idle');
  renderVoiceMeters(0, false, { force: true });
  if (restoreMusic) {
    restoreMusicSmooth();
  }
  renderStation();
}

function finishDjSpeech({ markComplete = false } = {}) {
  const finishedSession = appState.speechSession;
  if (finishedSession?.gapTimer) {
    clearTimeout(finishedSession.gapTimer);
  }
  appState.speechSession = null;
  ttsAudio.ontimeupdate = null;
  ttsAudio.onended = null;
  ttsAudio.onerror = null;

  if (markComplete) {
    if (!appState.stripFlashTimer) {
      stripTyper?.revealAll();
      stripTyper?.setCursorState('done');
    }
    miniTyper?.revealAll();
    miniTyper?.setCursorState('done');
    scheduleMiniSubtitleReset(1200);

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
      stripTyper?.setCursorState('idle');
    }
    miniTyper?.setCursorState('idle');
    destroyCardTyper();
  }

  renderVoiceMeters(0, false, { force: true });
  restoreMusicSmooth();
  renderStation();
  renderMessages();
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
  const segmentType = String(meta.segmentType || '').trim().toLowerCase();
  const parts = normalizeDjParts(rawParts, meta.text || meta.say, meta.ttsUrl);
  if (!parts.length || segmentType === 'silence') return;

  stopVoicePreview({ restoreMusic: false });
  stopDjSpeech({ restoreMusic: false });
  clearMiniSubtitleResetTimer();

  const matchedHost = resolveHostById(meta.hostId);
  const hostId = meta.hostId || matchedHost?.id || appState.activeHost?.id || 'luyunzhou';
  const hostName = meta.hostName || matchedHost?.name || appState.activeHost?.name || '陆云舟';
  setActiveHost({ id: hostId, name: hostName });

  const fullText = parts.map((p) => p.text).join(' ');
  const segmentTitle = String(meta.segmentTitle || '').trim();
  appState.activeBroadcast = {
    parts,
    text: fullText,
    hostId,
    hostName,
    voiceLabel: meta.voiceLabel || meta.voice || hostName,
    segmentTitle,
    segmentType,
    totalDurationSec: 0,
  };

  updateBroadcastMeta();
  renderVoiceMeters(0, false, { force: true });

  $('reopenCardBtn')?.classList.remove('hidden');

  const hasAnyAudio = parts.some((p) => Boolean(p.ttsUrl));
  if (!hasAnyAudio || !appState.settings.ttsEnabled) {
    updateLiveTicker(fullText, hostName, { preserveBase: true, timedCps: 12 });
    if ($('miniSubPrefix')) $('miniSubPrefix').textContent = `${hostName} ›`;
    if (miniTyper) {
      miniTyper.startTimed(fullText, 12, {
        decode: true,
        onComplete: () => scheduleMiniSubtitleReset(1200),
      });
    } else if ($('miniSubtitle')) {
      $('miniSubtitle').textContent = fullText;
    }
    if ($('bcVoiceTime')) $('bcVoiceTime').textContent = '00:00';
    if (meta.openOverlay) {
      openBroadcastCard();
    } else {
      pulseBroadcastCardPill();
      if (isBroadcastCardOpen()) {
        renderBroadcastTranscript(parts, parts.length, { allComplete: true });
      }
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
    maxPartProg: 0,
    paused: false,
    elapsedBeforePart: 0,
    gapTimer: null,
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

  duckMusicSmooth();
  renderStation();

  function advanceAfterPart(idx, partDuration) {
    if (mySeq !== speechSeq) return;
    const realDur = Number.isFinite(partDuration) && partDuration > 0 ? partDuration : session.partDurations[idx] || 0;
    session.partDurations[idx] = realDur;
    session.elapsedBeforePart += realDur;
    session.maxPartProg = 1;

    if (!appState.stripFlashTimer) {
      stripTyper?.revealAll();
    }
    miniTyper?.revealAll();
    if (isBroadcastCardOpen() && cardTyper && session.cardPartIndex === idx) {
      cardTyper.revealAll();
    }

    if (idx + 1 < parts.length) {
      session.partIndex = idx + 1;
      if (!appState.stripFlashTimer) stripTyper?.setCursorState('pause');
      miniTyper?.setCursorState('pause');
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
    const part = parts[idx];

    updateLiveTicker(part.text, hostName, { preserveBase: true, liveType: true });
    if ($('miniSubPrefix')) $('miniSubPrefix').textContent = `${hostName} ›`;
    if (miniTyper) {
      miniTyper.setText(part.text);
      miniTyper.setProgress(0);
    } else if ($('miniSubtitle')) {
      $('miniSubtitle').textContent = part.text;
    }

    if (isBroadcastCardOpen()) {
      syncBroadcastTranscriptCard();
    }

    if (!part.ttsUrl) {
      advanceAfterPart(idx, 0);
      return;
    }

    resumeAudioGraph();
    setVoiceLevel(getDjTargetVol());
    ttsAudio.src = part.ttsUrl;

    ttsAudio.ontimeupdate = () => {
      if (mySeq !== speechSeq) return;
      syncSpeechTypewritersTick();
    };

    ttsAudio.onended = () => advanceAfterPart(idx, ttsAudio.duration || 0);
    ttsAudio.onerror = () => advanceAfterPart(idx, 0);

    ttsAudio
      .play()
      .then(() => {
        if (mySeq !== speechSeq) return;
        renderStation();
        renderMessages();
      })
      .catch((err) => {
        if (mySeq !== speechSeq) return;
        if (err && err.name === 'NotAllowedError') {
          armAutoplayUnlock({ dj: true });
          renderStation();
        } else {
          advanceAfterPart(idx, 0);
        }
      });
  }

  session.playPart = playPart;
  playPart(0);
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

ttsAudio.addEventListener('pause', () => {
  if (!ttsAudio.ended && !isAnyVoicePlaying() && !appState.previewState.loading) {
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
      miniTyper?.setCursorState('pause');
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
      duckMusicSmooth();
      if (!appState.stripFlashTimer) stripTyper?.setCursorState('typing');
      miniTyper?.setCursorState('typing');
      cardTyper?.setCursorState('typing');
      if (ttsAudio.src && !ttsAudio.ended) {
        ttsAudio
          .play()
          .then(() => {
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

function playOrJumpTrack(track) {
  if (!track || !track.id) return;
  const existingIdx = appState.queue.findIndex((q) => String(q.id) === String(track.id));
  if (existingIdx >= 0) {
    playTrackAt(existingIdx);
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
  peek.classList.remove('hidden');
  peek.innerHTML = upcoming
    .map(
      (t, offset) => `
      <li>
        <button type="button" class="queue-peek-item" data-peek-idx="${start + offset}">
          <span class="queue-peek-left">
            <span class="q-idx">${String(start + offset + 1).padStart(2, '0')}</span>
            <span class="queue-peek-name">${escapeHtml(t.name)}</span>
          </span>
          <span class="q-leader" aria-hidden="true"></span>
          <span class="queue-peek-artist">${escapeHtml(t.artist || '')}</span>
        </button>
      </li>`
    )
    .join('');
  peek.querySelectorAll('[data-peek-idx]').forEach((btn) => {
    btn.addEventListener('click', () => playTrackAt(Number(btn.dataset.peekIdx)));
  });
}

function renderQueue() {
  const isFavMode = appState.drawerMode === 'fav';
  const list = isFavMode ? appState.favs : appState.queue;
  if ($('queueCount')) $('queueCount').textContent = String(appState.queue.length);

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
      : '队列为空，点击「▶ 开播」或跟主播说一句想听什么';
    $('queueEmpty').classList.toggle('hidden', list.length > 0);
  }

  const curTrack = appState.currentIndex >= 0 ? appState.queue[appState.currentIndex] : null;
  if ($('queueList')) {
    $('queueList').innerHTML = list
      .map((t, idx) => {
        const isCurrent = isFavMode
          ? Boolean(curTrack && String(curTrack.id) === String(t.id))
          : idx === appState.currentIndex;
        return `
        <li class="queue-item ${isCurrent ? 'current' : ''}">
          <button type="button" class="queue-item-btn" data-qidx="${idx}">
            <span class="q-left">
              <span class="q-idx">${isCurrent ? '▸' : String(idx + 1).padStart(2, '0')}</span>
              <span class="q-name">${escapeHtml(t.name)}</span>
            </span>
            <span class="q-leader" aria-hidden="true"></span>
            <span class="q-artist">${escapeHtml(t.artist || '')}</span>
          </button>
        </li>`;
      })
      .join('');

    $('queueList').querySelectorAll('[data-qidx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.qidx);
        if (isFavMode) {
          const picked = appState.favs[idx];
          if (picked) playOrJumpTrack(picked);
        } else {
          playTrackAt(idx);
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
  renderMiniSubtitle();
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
  requestAnimationFrame(() => {
    syncWeatherGeometry();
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
  if (isFav(track.id)) {
    appState.favs = appState.favs.filter((f) => String(f.id) !== String(track.id));
    setStatus(`已取消收藏 · ${track.name}`);
  } else {
    appState.favs.unshift(track);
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

function requestBridges(tracksSlice) {
  if (appState.settings.autoDj === false) return;
  const list = (tracksSlice || []).filter((t) => t && t.id);
  if (list.length < 2) return;

  let needsPrep = false;
  for (let i = 0; i < list.length - 1; i++) {
    const key = `${list[i].id}->${list[i + 1].id}`;
    if (!appState.bridges[key]) {
      needsPrep = true;
      break;
    }
  }
  if (!needsPrep) return;

  fetch('/api/radio/bridges', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tracks: list }),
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
        const prevLen = appState.messages.length;
        appState.messages = data.messages;
        if (!appState.historyOpen && data.messages.length > prevLen) {
          appState.unreadHistoryCount += data.messages.length - prevLen;
        }
        renderMessages();
        updateHistoryBadges();
      }
    })
    .catch(() => {});
}

function triggerBridgeOnManualNext(prevTrack, nextTrack) {
  if (appState.settings.autoDj === false || !prevTrack?.id || !nextTrack?.id) return;
  const key = `${prevTrack.id}->${nextTrack.id}`;
  const bridge = appState.bridges[key];

  if (bridge && !appState.triggeredSegues.has(key)) {
    appState.triggeredSegues.add(key);
    appState.pendingManualIntroKey = '';
    appState.pendingManualIntroTrackId = '';
    const isSilence =
      bridge.segmentType === 'silence' ||
      (!(bridge.parts && bridge.parts.length) && !String(bridge.say || '').trim());
    reportBridgeAired(bridge, key, { silent: isSilence });
    if (!isSilence && !isAnyVoicePlaying()) {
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
    return;
  }

  // Bridge still synthesizing in background: allow it to glide in if ready within intro window
  if (!bridge) {
    appState.pendingManualIntroKey = key;
    appState.pendingManualIntroTrackId = String(nextTrack.id);
  }
}

async function advanceNextManual() {
  const prevTrack = appState.currentIndex >= 0 ? appState.queue[appState.currentIndex] : null;
  if (appState.currentIndex + 1 < appState.queue.length) {
    const nextTrack = appState.queue[appState.currentIndex + 1];
    playTrackAt(appState.currentIndex + 1);
    triggerBridgeOnManualNext(prevTrack, nextTrack);
    return true;
  }
  if (appState.queue.length) {
    const ok = await maybeRefillQueue();
    if (ok && appState.currentIndex + 1 < appState.queue.length) {
      const nextTrack = appState.queue[appState.currentIndex + 1];
      playTrackAt(appState.currentIndex + 1);
      triggerBridgeOnManualNext(prevTrack, nextTrack);
      return true;
    }
  }
  return false;
}

async function maybeRefillQueue() {
  if (appState.refilling) return false;
  if (!appState.queue.length) return false;
  const tracksLeft = appState.queue.length - 1 - appState.currentIndex;
  if (tracksLeft > REFILL_LOW_WATER_TRACKS) return false;
  if (Date.now() - appState.lastRefillFailAt < 15000) return false;

  appState.refilling = true;
  try {
    const currentQueue = appState.queue.slice(Math.max(0, appState.currentIndex));
    const avoidIds = appState.queue.slice(-30).map((t) => t.id);
    const res = await fetch('/api/radio/refill', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currentQueue, avoidIds }),
    });
    const data = await res.json();
    if (!res.ok || !Array.isArray(data.tracks) || !data.tracks.length) {
      appState.lastRefillFailAt = Date.now();
      return false;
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
    requestBridges(appState.queue.slice(Math.max(0, appState.currentIndex), appState.currentIndex + 5));
    syncWaveformUI();
    return true;
  } catch {
    appState.lastRefillFailAt = Date.now();
    return false;
  } finally {
    appState.refilling = false;
  }
}

function updateMiniTimeReadout(curSec = 0, durSec = 0) {
  if ($('miniTimeReadout')) {
    $('miniTimeReadout').textContent = `${fmtTimePad(curSec)}/${fmtTimePad(durSec)}`;
  }
}

function getTrackMetaDurationSec(track) {
  const raw = Number(track?.duration ?? track?.dt ?? track?.durationMs ?? 0);
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return raw > 1000 ? raw / 1000 : raw;
}

function syncMiniTrackDisplay(track, { freshTrack = false } = {}) {
  const target =
    track ||
    (appState.currentIndex >= 0 ? appState.queue[appState.currentIndex] : appState.queue[0]) ||
    null;
  if (target) {
    if ($('miniTrackTitle')) $('miniTrackTitle').textContent = target.name || '未知曲目';
    if ($('miniTrackArtist')) $('miniTrackArtist').textContent = target.artist || '网易云';
    const curSec = freshTrack
      ? 0
      : Number.isFinite(musicAudio.currentTime) && musicAudio.currentTime > 0
        ? musicAudio.currentTime
        : 0;
    const durSec = freshTrack
      ? getTrackMetaDurationSec(target)
      : Number.isFinite(musicAudio.duration) && musicAudio.duration > 0
        ? musicAudio.duration
        : getTrackMetaDurationSec(target);
    updateMiniTimeReadout(curSec, durSec);
  } else {
    if ($('miniTrackTitle') && !$('miniTrackTitle').textContent.trim()) {
      $('miniTrackTitle').textContent = 'ChrisFM · 等待开播';
    }
    if ($('miniTrackArtist') && !$('miniTrackArtist').textContent.trim()) {
      $('miniTrackArtist').textContent = '网易云 · 待机';
    }
    if ($('miniTimeReadout') && !$('miniTimeReadout').textContent.trim()) {
      updateMiniTimeReadout(0, 0);
    }
  }
  updateMiniTrackMarquee();
}

// --- Race-Safe Music Player (`playSeq`) + Preloading + Auto-Recovery ---
function updateTrackDisplay(track) {
  if (!track) return;
  const metaDurSec = getTrackMetaDurationSec(track);
  if ($('trackTitle')) $('trackTitle').textContent = track.name || '未知曲目';
  if ($('trackArtist')) $('trackArtist').textContent = track.artist || '网易云';
  if ($('curTime')) $('curTime').textContent = '00:00';
  if ($('durTime')) $('durTime').textContent = fmtTimePad(metaDurSec);
  coverMatrix?.setCoverUrl(track.cover || '');
  waveformScrubber?.resetMeasured?.();
  waveformScrubber?.setTrack(track);
  syncMiniTrackDisplay(track, { freshTrack: true });
  if ($('miniScrubFill')) {
    $('miniScrubFill').style.width = '0%';
    $('miniScrubFill').classList.remove('in-outro');
  }
  syncWaveformUI();
  if ($('systemStrip')) {
    $('systemStrip').textContent = `NOW PLAYING // ${track.name} · ${track.artist || '网易云'}`;
  }
  fetchLyricsForTrack(track);
  if (!isTtsPlaying()) {
    clearMiniSubtitleResetTimer();
    renderMiniSubtitle({ forceStatic: true });
  }
  updateBroadcastMeta();
  syncPrevBtnState();
}

async function playTrackAt(index, { retryCount = 0 } = {}) {
  if (index < 0 || index >= appState.queue.length) return;
  const mySeq = ++playSeq;
  const track = appState.queue[index];
  appState.currentIndex = index;

  renderQueue();
  renderMessages();
  updateTrackDisplay(track);

  // Immediately kick off lookahead preload & bridge synthesis for upcoming songs
  const upcomingPreload = appState.queue.slice(index + 1, index + 3);
  if (upcomingPreload.length) requestPreload(upcomingPreload);
  const bridgeWindow = appState.queue.slice(index, index + 4);
  if (bridgeWindow.length >= 2) requestBridges(bridgeWindow);

  // Trigger silent refill if near end of queue
  if (appState.queue.length - 1 - index <= REFILL_LOW_WATER_TRACKS) {
    maybeRefillQueue();
  }

  try {
    const res = await fetch(`/api/music/url/${encodeURIComponent(track.id)}`);
    if (mySeq !== playSeq) return;
    const data = await res.json();
    if (mySeq !== playSeq) return;

    const audioUrl = data.streamUrl || data.url;
    if (!res.ok || !audioUrl || data.isTrial) {
      setStatus(data.error || '曲目受限 · 自动切下一首');
      if (retryCount < 5) {
        if (index + 1 < appState.queue.length) {
          setTimeout(() => {
            if (mySeq === playSeq) playTrackAt(index + 1, { retryCount: retryCount + 1 });
          }, 700);
        } else {
          const refilled = await maybeRefillQueue();
          if (refilled && mySeq === playSeq && index + 1 < appState.queue.length) {
            playTrackAt(index + 1, { retryCount: retryCount + 1 });
          }
        }
      }
      return;
    }

    resumeAudioGraph();
    musicAudio.src = audioUrl;
    setMusicLevel(currentMusicLevel());

    await musicAudio.play();
    if (mySeq !== playSeq) return;

    consecutiveMusicErrors = 0;
    renderStation();

    fetch('/api/music/played', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(track),
    }).catch(() => {});
  } catch (err) {
    if (mySeq !== playSeq) return;
    if (err && err.name === 'NotAllowedError') {
      armAutoplayUnlock({ music: true });
      renderStation();
      return;
    }
    setStatus('播放遇到波动，正在切下一首…', { error: true });
    renderStation();
    if (retryCount < 4 && index + 1 < appState.queue.length) {
      setTimeout(() => {
        if (mySeq === playSeq) playTrackAt(index + 1, { retryCount: retryCount + 1 });
      }, 800);
    }
  }
}

function enqueueAndPlay(tracks, autoplayFirst = true) {
  if (!tracks || !tracks.length) return;
  const startIdx = appState.queue.length;
  appState.queue.push(...tracks);
  renderQueue();
  requestPreload(tracks.slice(0, 3));
  requestBridges(tracks.slice(0, 4));
  if (autoplayFirst) {
    playTrackAt(startIdx);
  }
}

$('playPauseBtn')?.addEventListener('click', () => {
  resumeAudioGraph();
  if (!musicAudio.src) {
    if (appState.queue.length) {
      playTrackAt(Math.max(0, appState.currentIndex));
    } else {
      startRadioStation();
    }
    return;
  }
  if (musicAudio.paused) {
    setMusicLevel(currentMusicLevel());
    musicAudio.play().then(renderStation).catch(() => renderStation());
  } else {
    musicAudio.pause();
    renderStation();
  }
});

// OPT-29: restart current song when >3s in, otherwise step to previous track
$('prevBtn')?.addEventListener('click', () => {
  appState.pendingManualIntroKey = '';
  appState.pendingManualIntroTrackId = '';
  if (musicAudio.src && (musicAudio.currentTime || 0) > 3) {
    musicAudio.currentTime = 0;
    if ($('curTime')) $('curTime').textContent = '00:00';
    updateMiniTimeReadout(0, musicAudio.duration || 0);
    appState.lyrics.activeIdx = -1;
    syncLyricsUI({ forceRebuild: true });
    syncWaveformUI();
    syncPrevBtnState();
    return;
  }
  if (appState.currentIndex > 0) playTrackAt(appState.currentIndex - 1);
});

$('nextBtn')?.addEventListener('click', () => {
  advanceNextManual();
});

musicAudio.addEventListener('playing', () => {
  consecutiveMusicErrors = 0;
  renderStation();
});

musicAudio.addEventListener('pause', () => {
  if (!musicAudio.ended) renderStation();
});

musicAudio.addEventListener('error', () => {
  if (!musicAudio.src || appState.currentIndex < 0) return;
  const mySeq = playSeq;
  consecutiveMusicErrors += 1;
  renderStation();

  if (consecutiveMusicErrors > 5) {
    setStatus('音频流连续中断，请稍后重试', { error: true });
    return;
  }

  setStatus('信号中断，自动切到下一首…');
  setTimeout(async () => {
    if (mySeq !== playSeq) return;
    if (appState.currentIndex + 1 < appState.queue.length) {
      playTrackAt(appState.currentIndex + 1, { retryCount: consecutiveMusicErrors });
    } else {
      const refilled = await maybeRefillQueue();
      if (refilled && mySeq === playSeq && appState.currentIndex + 1 < appState.queue.length) {
        playTrackAt(appState.currentIndex + 1, { retryCount: consecutiveMusicErrors });
      }
    }
  }, 650);
});

// Timeupdate: scrub UI + 15-Second Outro Segue + 120s Watermark Refill
musicAudio.addEventListener('timeupdate', () => {
  if (!musicAudio.duration || !Number.isFinite(musicAudio.duration)) return;
  const cur = fmtTimePad(musicAudio.currentTime);
  const dur = fmtTimePad(musicAudio.duration);
  const pct = Math.min(100, Math.max(0, (musicAudio.currentTime / musicAudio.duration) * 100));

  const remaining = musicAudio.duration - musicAudio.currentTime;
  if ($('curTime')) $('curTime').textContent = cur;
  if ($('durTime')) $('durTime').textContent = dur;
  updateMiniTimeReadout(musicAudio.currentTime, musicAudio.duration);
  if ($('miniScrubFill')) {
    $('miniScrubFill').style.width = pct > 0 ? `${Math.max(1, pct)}%` : '0%';
    const inOutro =
      appState.settings.autoDj !== false &&
      musicAudio.duration > SEGUE_LEAD_S &&
      Number.isFinite(remaining) &&
      remaining <= SEGUE_LEAD_S;
    $('miniScrubFill').classList.toggle('in-outro', inOutro);
  }
  syncLyricsUI();
  syncWaveformUI();
  syncPrevBtnState();

  if (musicAudio.duration <= 20 || !Number.isFinite(remaining)) return;

  // Endless Watermark Refill
  if (
    appState.queue.length - 1 - appState.currentIndex <= REFILL_LOW_WATER_TRACKS &&
    remaining <= REFILL_LEAD_S
  ) {
    maybeRefillQueue();
  }

  // 15-Second Outro Segue over fade-out into next song
  if (
    appState.settings.autoDj !== false &&
    remaining <= SEGUE_LEAD_S &&
    remaining > 1.2 &&
    !isAnyVoicePlaying() &&
    appState.currentIndex >= 0 &&
    appState.currentIndex + 1 < appState.queue.length
  ) {
    const curTrack = appState.queue[appState.currentIndex];
    const nextTrack = appState.queue[appState.currentIndex + 1];
    const key = `${curTrack.id}->${nextTrack.id}`;
    const bridge = appState.bridges[key];
    if (bridge && !appState.triggeredSegues.has(key)) {
      appState.triggeredSegues.add(key);
      appState.seguePlayedForTrackId = String(curTrack.id);
      const isSilence =
        bridge.segmentType === 'silence' ||
        (!(bridge.parts && bridge.parts.length) && !String(bridge.say || '').trim());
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
    }
  }
});

async function handleTrackEnded() {
  const prevTrack = appState.currentIndex >= 0 ? appState.queue[appState.currentIndex] : null;
  let hasNext = appState.currentIndex + 1 < appState.queue.length;

  // If 15-second outro segue already fired for this track, crossfade straight into next song!
  if (prevTrack && appState.seguePlayedForTrackId === String(prevTrack.id)) {
    appState.seguePlayedForTrackId = null;
    if (!hasNext) {
      await maybeRefillQueue();
      hasNext = appState.currentIndex + 1 < appState.queue.length;
    }
    if (hasNext) {
      playTrackAt(appState.currentIndex + 1);
    } else {
      renderStation();
    }
    return;
  }

  if (appState.settings.autoDj === false) {
    if (!hasNext) {
      await maybeRefillQueue();
      hasNext = appState.currentIndex + 1 < appState.queue.length;
    }
    if (hasNext) playTrackAt(appState.currentIndex + 1);
    else renderStation();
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
      }),
    });
    const data = await res.json();
    if (res.ok && data.transition) {
      if (data.messages) applyServerMessages(data.messages);
      if (!nextTrack && data.nextTracks?.length) {
        appState.queue.push(...data.nextTracks);
        renderQueue();
      }
      if (appState.currentIndex + 1 < appState.queue.length) {
        await playTrackAt(appState.currentIndex + 1);
      }
      const tr = data.transition;
      const isSilence =
        tr.segmentType === 'silence' ||
        (!(tr.parts && tr.parts.length) && !String(tr.say || '').trim());
      if (!isSilence) {
        playDjParts(tr.parts, {
          text: tr.say,
          ttsUrl: tr.ttsUrl,
          voiceLabel: tr.voice,
          hostId: tr.hostId,
          hostName: tr.hostName,
          segmentTitle: tr.segmentTitle || '',
          segmentType: tr.segmentType || 'bridge',
          openOverlay: false,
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

  if (appState.currentIndex + 1 < appState.queue.length) {
    playTrackAt(appState.currentIndex + 1);
  } else {
    renderStation();
  }
}

musicAudio.addEventListener('ended', handleTrackEnded);

musicAudio.addEventListener('loadedmetadata', () => {
  if (musicAudio.duration && Number.isFinite(musicAudio.duration)) {
    if ($('durTime')) $('durTime').textContent = fmtTimePad(musicAudio.duration);
    updateMiniTimeReadout(musicAudio.currentTime || 0, musicAudio.duration);
  }
  syncLyricsUI();
  syncWaveformUI();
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
              <span class="tile-name">${escapeHtml(t.name)}</span>
              <span class="tile-artist">${escapeHtml(t.artist || '')}</span>
            </span>
            <span class="tile-cue" aria-hidden="true">${isCurrent ? '[ON]' : '[▸]'}</span>
          </button>`;
        })
        .join('')}</div>`;
    }

    const msgSpoken = m.say || m.text || '';
    const isSpeakingThis =
      isDj &&
      isTtsPlaying() &&
      appState.activeBroadcast?.text === msgSpoken;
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
    tile.addEventListener('click', () => {
      try {
        const track = JSON.parse(tile.dataset.trackJson);
        playOrJumpTrack(track);
      } catch {}
    });
  });

  container.querySelectorAll('.replay-pill').forEach((btn) => {
    btn.addEventListener('click', async () => {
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
    if (!musicAudio.paused) musicAudio.pause();
    renderStation();
    flashStrip('已暂停音乐播放');
    return;
  }

  if (action === 'resume') {
    resumeAudioGraph();
    if (!musicAudio.src) {
      if (appState.queue.length) {
        playTrackAt(Math.max(0, appState.currentIndex));
        flashStrip('已开始播放');
      } else {
        startRadioStation();
      }
      return;
    }
    setMusicLevel(currentMusicLevel());
    musicAudio.play().then(renderStation).catch(() => renderStation());
    flashStrip('已恢复播放');
    return;
  }

  if (action === 'volume') {
    let delta = Number(control.delta);
    if (!Number.isFinite(delta) || delta === 0) delta = 10;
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

function stopCallerAudio() {
  callerSeq += 1;
  callerAudio.onended = null;
  callerAudio.onerror = null;
  if (!callerAudio.paused) callerAudio.pause();
  callerAudio.removeAttribute('src');
}

function playCallerVoiceAsync(text) {
  const mySeq = ++callerSeq;
  return new Promise(async (resolve) => {
    try {
      const res = await fetch('/api/tts/caller', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      if (mySeq !== callerSeq) return resolve(false);
      const data = await res.json();
      if (!res.ok || !data.url || mySeq !== callerSeq) return resolve(false);

      callerAudio.volume = getDjTargetVol();
      callerAudio.src = data.url;
      duckMusicSmooth();

      callerAudio.onended = () => {
        if (mySeq !== callerSeq) return resolve(false);
        setTimeout(() => resolve(true), 320);
      };
      callerAudio.onerror = () => resolve(false);

      await callerAudio.play();
    } catch {
      resolve(false);
    }
  });
}

async function startRadioStation({ auto = false } = {}) {
  if (appState.startingStation) return;
  appState.startingStation = true;
  appState.started = true;
  renderStation();
  updateLiveTicker('正在为你调频、接入天气与策展曲目…', undefined, { preserveBase: false });

  try {
    const res = await fetch('/api/radio/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ auto }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '开播失败');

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
    if (data.messages) {
      applyServerMessages(data.messages);
    }

    const dj = data.dj;
    const tracks = data.tracks?.length ? data.tracks : dj?.tracks || [];
    if (tracks.length) {
      appState.queue = [...tracks];
      appState.currentIndex = -1;
      renderQueue();
      requestPreload(tracks.slice(0, 3));
      requestBridges(tracks.slice(0, 4));
      playTrackAt(0);
    }

    renderMessages();

    const parts = normalizeDjParts(dj?.parts, dj?.say || dj?.text, dj?.ttsUrl);
    if (parts.length && dj?.segmentType !== 'silence') {
      playDjParts(parts, {
        text: dj?.say || dj?.text,
        ttsUrl: dj?.ttsUrl,
        voiceLabel: dj?.voice,
        hostId: dj?.hostId || data.host?.id,
        hostName: dj?.hostName || data.host?.name,
        segmentTitle: dj?.segmentTitle || '',
        segmentType: dj?.segmentType || 'cold_open',
        openOverlay: false,
      });
    }
  } catch (err) {
    setStatus(`开播失败：${err.message}`, { error: true });
  } finally {
    appState.startingStation = false;
    renderStation();
  }
}

$('startStationBtn')?.addEventListener('click', () => startRadioStation({ auto: false }));

function syncSendBtnState() {
  const hasText = Boolean(($('chatInput')?.value || '').trim());
  $('sendBtn')?.classList.toggle('has-text', hasText);
}

$('chatInput')?.addEventListener('input', syncSendBtnState);

// OPT-03: keep #chatInput enabled & focused; show "<Host> 正在想…" + brief user echo; openOverlay: false
async function sendChat(text) {
  const clean = (text || '').trim();
  if (!clean) return;
  const input = $('chatInput');
  if (input) {
    input.value = '';
    syncSendBtnState();
    input.focus();
  }

  // FM Hotline Connect Chime + Smooth Music Duck
  resumeAudioGraph();
  playCallInChime();
  duckMusicSmooth();

  appState.messages.push({ role: 'user', text: clean, ts: Date.now() });
  renderMessages();
  updateHistoryBadges();

  const hostName = appState.activeHost?.shortLabel || appState.activeHost?.name || '主播';
  const shortEcho = clean.length > 20 ? `${clean.slice(0, 20)}…` : clean;
  appState.hotlinePending = true;
  renderStation();
  updateLiveTicker(`${hostName} 正在想… · 「${shortEcho}」`, hostName, { preserveBase: false });

  // Optional parallel caller TTS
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
      body: JSON.stringify({ message: clean, nowPlaying }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '请求失败');

    if (data.messages) {
      appState.messages = data.messages;
    }

    if (data.control) {
      stopCallerAudio();
      restoreMusicSmooth();
      renderMessages();
      updateHistoryBadges();
      handleInstantControl(data.control);
      return;
    }

    if (data.readyBridges) {
      ingestBridgesPayload(data.readyBridges);
    }

    const dj = data.dj;
    if (dj?.hostId || dj?.hostName) {
      setActiveHost({ id: dj.hostId, name: dj.hostName });
    }
    if (dj?.tracks?.length && dj.action === 'play') {
      enqueueAndPlay(dj.tracks, true);
    }

    if (!appState.historyOpen) {
      appState.unreadHistoryCount += 1;
    }
    renderMessages();
    updateHistoryBadges();

    // Wait for optional caller voice to complete before DJ replies
    await callerPromise;

    const parts = normalizeDjParts(dj?.parts, dj?.say || dj?.text, dj?.ttsUrl);
    if (parts.length && dj?.segmentType !== 'silence') {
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
    stopCallerAudio();
    restoreMusicSmooth();
    appState.messages.push({ role: 'dj', text: `刚刚信号断了一下：${err.message}`, ts: Date.now() });
    renderMessages();
    setStatus(`信号波动：${err.message}`, { error: true });
  } finally {
    appState.hotlinePending = false;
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
function connectEvents() {
  if (typeof EventSource === 'undefined') return;
  if (appState.eventSource) {
    try {
      appState.eventSource.close();
    } catch {}
    appState.eventSource = null;
  }

  try {
    const es = new EventSource('/api/events');
    appState.eventSource = es;

    es.addEventListener('bridge-ready', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        const key = data?.key || (data?.prevId && data?.nextId ? `${data.prevId}->${data.nextId}` : '');
        if (key) {
          appState.bridges[key] = data;
          syncWaveformUI();

          // If user recently manually clicked Next and this bridge just arrived in the intro window, air it softly
          const curTrack = appState.currentIndex >= 0 ? appState.queue[appState.currentIndex] : null;
          if (
            appState.settings.autoDj !== false &&
            appState.pendingManualIntroKey === key &&
            curTrack &&
            String(curTrack.id) === appState.pendingManualIntroTrackId &&
            !appState.triggeredSegues.has(key) &&
            !isAnyVoicePlaying() &&
            (musicAudio.currentTime || 0) < 16
          ) {
            appState.triggeredSegues.add(key);
            appState.pendingManualIntroKey = '';
            appState.pendingManualIntroTrackId = '';
            const isSilence =
              data.segmentType === 'silence' ||
              (!(data.parts && data.parts.length) && !String(data.say || '').trim());
            reportBridgeAired(data, key, { silent: isSilence });
            if (!isSilence) {
              playDjParts(data.parts, {
                text: data.say,
                ttsUrl: data.ttsUrl,
                hostId: data.hostId,
                hostName: data.hostName,
                segmentTitle: data.segmentTitle || '',
                segmentType: data.segmentType || 'bridge',
                openOverlay: false,
              });
            }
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

    es.addEventListener('hourly-check', (ev) => {
      try {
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
          requestBridges(appState.queue.slice(Math.max(0, appState.currentIndex), appState.currentIndex + 4));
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
        setTimeout(connectEvents, 5000);
      }
    };
  } catch {}
}

// --- NetEase QR Login ---
async function startQrLogin() {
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
    if (!res.ok) throw new Error(data.error || '生成失败');

    if ($('qrImg')) $('qrImg').src = data.qrimg;
    if ($('qrStatusText')) $('qrStatusText').textContent = '请使用网易云音乐 App 扫码';

    appState.qrPollTimer = setInterval(async () => {
      try {
        const chk = await fetch(`/api/auth/qr/check?key=${encodeURIComponent(data.key)}`);
        const st = await chk.json();
        if (st.code === 800) {
          if ($('qrStatusText')) $('qrStatusText').textContent = '二维码已过期，请点击刷新';
          clearInterval(appState.qrPollTimer);
        } else if (st.code === 802) {
          if ($('qrStatusText')) {
            $('qrStatusText').textContent = `已扫码（${st.nickname || ''}），请在手机上点击确认登录`;
          }
        } else if (st.code === 803) {
          clearInterval(appState.qrPollTimer);
          if ($('qrStatusText')) $('qrStatusText').textContent = '登录成功！正在同步你的网易云歌单...';
          await loadState({ bootAutoStart: false });
          await syncLibrary();
          refreshOnboardingLibraryUI();
          setTimeout(() => closeModal('qrModal'), 700);
        }
      } catch {}
    }, 2000);
  } catch (err) {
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
    if (data.moodQuads) applyMoodQuadsUI(data.moodQuads);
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
    if (data.moodQuads) {
      applyMoodQuadsUI(data.moodQuads);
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

  const hostId = target === '__custom__' ? appState.activeHost?.id || 'luyunzhou' : target;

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
  const isAuto = !pinnedHost || !hosts.some((h) => h.id === pinnedHost);

  const autoCardHtml = `
    <div class="persona-card full-span ${isAuto ? 'selected' : ''}" role="button" tabindex="0" data-host-pick="">
      <div class="persona-card-head">
        <div class="persona-card-title">自动随机轮班（推荐）</div>
        <span class="persona-pin-tag">${isAuto ? '● 自动轮班' : '点击切回轮班'}</span>
      </div>
      <div class="persona-card-sub">
        ${
          lang === 'en'
            ? '3 位欧美双语主播（Tim / Stokie / Dacey）按时段自然轮班，不会连续重复'
            : '5 位中文电台主播（林晚 / 何安 / 沈灿 / 陆云舟 / 顾逸辰）按时段自然轮班'
        }
      </div>
    </div>`;

  const hostCardsHtml = hosts
    .map((h) => {
      const pinned = !isAuto && pinnedHost === h.id;
      return `
      <div class="persona-card ${pinned ? 'selected' : ''}" role="button" tabindex="0" data-host-pick="${escapeHtml(h.id)}">
        <div class="persona-card-head">
          <div class="persona-card-title">${escapeHtml(h.label || h.name)}</div>
          <button type="button" class="voice-preview-btn" data-preview-pid="${escapeHtml(h.id)}" title="试听 ${escapeHtml(h.name)}">▶ 试听</button>
        </div>
        <div class="persona-card-sub">${escapeHtml(h.desc || '')}${pinned ? ' · 已固定当班' : ''}</div>
      </div>`;
    })
    .join('');

  container.innerHTML = autoCardHtml + hostCardsHtml;

  container.querySelectorAll('[data-host-pick]').forEach((card) => {
    const handlePick = () => {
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
      scheduleSettingsPersist(patch);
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
    scheduleSettingsPersist({
      djLanguage: nextLang,
      pinnedHost: appState.consolePinnedHost,
    });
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

$('coverStyleSelect')?.addEventListener('change', () => {
  appState.settings.coverStyle = $('coverStyleSelect').value || 'braille';
  applyCoverVisuals({ persist: true });
});

$('coverTintSelect')?.addEventListener('change', () => {
  appState.settings.coverTint = $('coverTintSelect').value !== 'false';
  applyCoverVisuals({ persist: true });
});

$('heroLayoutSelect')?.addEventListener('change', () => {
  applyHeroLayout($('heroLayoutSelect').value, { persist: true });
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
    refreshProfileCardView();
    startGlobeAnim();
  } else {
    cancelAnimationFrame(appState.globeRaf);
  }
}

function openProfileModal(defaultTab = 'profile', { focusId = '' } = {}) {
  if ($('radioNameInput')) $('radioNameInput').value = appState.settings.radioName || 'ChrisFM';
  if ($('userCallNameInput')) $('userCallNameInput').value = appState.settings.userCallName || '';
  if ($('cityInput')) $('cityInput').value = appState.settings.city || '';
  if ($('customSpeakerInput')) $('customSpeakerInput').value = appState.settings.customSpeaker || '';
  if ($('weatherFxOverrideSelect')) {
    const rawFx = appState.settings.weatherFxEnabled === false ? 'off' : appState.settings.weatherFxOverride || 'auto';
    const validSelectVals = new Set(['auto', 'fog', 'rain', 'snow', 'sleet', 'off']);
    $('weatherFxOverrideSelect').value = validSelectVals.has(rawFx) ? rawFx : 'auto';
  }
  if ($('weatherIntensitySelect')) {
    $('weatherIntensitySelect').value = String(clampWeatherIntensity(appState.settings.weatherIntensity));
  }
  if ($('coverStyleSelect')) {
    $('coverStyleSelect').value = COVER_STYLE_ORDER.includes(appState.settings.coverStyle)
      ? appState.settings.coverStyle
      : 'braille';
  }
  if ($('coverTintSelect')) {
    $('coverTintSelect').value = String(appState.settings.coverTint !== false);
  }
  if ($('heroLayoutSelect')) {
    $('heroLayoutSelect').value = appState.settings.heroLayout === 'center' ? 'center' : 'split';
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

$('openProfileBtn')?.addEventListener('click', () => openProfileModal('profile'));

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
  const coverStyle = $('coverStyleSelect')?.value || 'braille';
  const coverTint = $('coverTintSelect')?.value !== 'false';
  const heroLayout = $('heroLayoutSelect')?.value === 'center' ? 'center' : 'split';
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
    coverStyle,
    coverTint,
    heroLayout,
    exitOnClose,
    musicVolume,
    djVolume,
    customSpeaker,
    theme: 'dark',
  };
  if (pinnedHost) {
    settingsPayload.persona = pinnedHost;
  } else if (djLanguage !== prevLang) {
    settingsPayload.persona = getHostsByLanguage(djLanguage)[0]?.id || appState.settings.persona || 'luyunzhou';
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
  const temp = Number.isFinite(Number(weather.temperature)) ? `${Math.round(Number(weather.temperature))}°C` : '';
  const apparent = Number.isFinite(Number(weather.apparentTemperature))
    ? `体感 ${Math.round(Number(weather.apparentTemperature))}°C`
    : '';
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
}

function renderOnboardingSummary() {
  const box = $('obSummaryBox');
  if (!box) return;
  const callName = appState.onboarding.userCallName || appState.user?.nickname || '朋友';
  const city = appState.onboarding.city || '未指定城市';
  const weatherTxt = appState.onboarding.weather
    ? `${appState.onboarding.weather.skyconLabel || ''} ${Math.round(Number(appState.onboarding.weather.temperature))}°C`
    : '待获取实况';
  const langTxt = appState.onboarding.djLanguage === 'en' ? '欧美双语电台 (Tim / Stokie / Dacey)' : '中文电台 (5 位主播)';
  const hostTxt = appState.onboarding.pinnedHost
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

// --- Daily Plan ---
function renderPlan() {
  const content = $('planContent');
  if (!content) return;
  const plan = appState.plan;
  if (!plan || !plan.slots) {
    if ($('planDateLabel')) $('planDateLabel').textContent = '尚未生成今日电台节目单';
    content.innerHTML =
      '<p class="qr-hint">点击右上角按钮，AI 会按你今天的时段（清晨/工作/午后/深夜）排出一整天的歌单与开场词。</p>';
    return;
  }
  if ($('planDateLabel')) $('planDateLabel').textContent = `${plan.date} · ${plan.slots.length} 个时段`;
  content.innerHTML = plan.slots
    .map(
      (slot) => `
      <div class="slot-card">
        <div class="slot-head">
          <span class="slot-title">${escapeHtml(slot.title)}</span>
          <span class="slot-time">${escapeHtml(slot.time)}</span>
        </div>
        <div class="slot-vibe">${escapeHtml(slot.vibe || '')}</div>
        <div class="slot-tracks">
          ${(slot.tracks || [])
            .map(
              (t) => `
              <button type="button" class="track-tile" data-plan-track='${escapeHtml(JSON.stringify(t))}'>
                <span class="tile-icon" aria-hidden="true">·</span>
                <span class="tile-info">
                  <span class="tile-name">${escapeHtml(t.name)}</span>
                  <span class="tile-artist">${escapeHtml(t.artist)}${t.reason ? ' · ' + escapeHtml(t.reason) : ''}</span>
                </span>
                <span class="tile-cue" aria-hidden="true">[▸]</span>
              </button>`
            )
            .join('')}
        </div>
      </div>`
    )
    .join('');

  content.querySelectorAll('[data-plan-track]').forEach((el) => {
    el.addEventListener('click', () => {
      try {
        const track = JSON.parse(el.dataset.planTrack);
        playOrJumpTrack(track);
        closeModal('planModal');
      } catch {}
    });
  });
}

$('planBtn')?.addEventListener('click', () => {
  renderPlan();
  openModal('planModal');
});

$('generatePlanBtn')?.addEventListener('click', async () => {
  const btn = $('generatePlanBtn');
  if (btn) {
    btn.disabled = true;
    btn.textContent = '策展中…';
  }
  setStatus('正在生成今日节目单…');
  try {
    const res = await fetch('/api/plan/generate', { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '生成失败');
    appState.plan = data.plan;
    renderPlan();
    if (data.plan?.greeting) {
      playDjVoice(data.plan.ttsUrl, data.plan.greeting, '今日策展开场', {
        openOverlay: false,
        segmentTitle: '今日电台节目单',
        segmentType: 'station_id',
      });
    }
    setStatus('今日节目单已就绪');
  } catch (err) {
    setStatus(`策展失败：${err.message}`, { error: true });
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = '生成 / 刷新节目单';
    }
  }
});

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
    pinBtn.addEventListener('click', async () => {
      try {
        const pinned = await window.chrisDesktop.togglePin?.();
        pinBtn.classList.toggle('pinned', Boolean(pinned));
        pinBtn.setAttribute('aria-pressed', String(Boolean(pinned)));
        setStatus(pinned ? '已置顶窗口' : '已取消置顶');
      } catch {}
    });
  }

  if (typeof window.chrisDesktop.onMiniModeChanged === 'function') {
    window.chrisDesktop.onMiniModeChanged((enabled) => {
      applyMiniModeUI(Boolean(enabled));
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

    appState.user = data.user || null;
    appState.settings = {
      ...appState.settings,
      ...(data.settings || {}),
    };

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
    appState.messages = data.messages || [];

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
    document.documentElement.setAttribute('data-theme', 'dark');
    applyCoverVisuals({ persist: false });
    applyHeroLayout(appState.settings.heroLayout || 'split', { persist: false });
    applyMusicVolume(appState.settings.musicVolume ?? 80, { persist: false });
    applyDjVolume(appState.settings.djVolume ?? 92, { persist: false });
    syncDesktopClosePrefs();
    renderAllWordmarks();
    renderWeatherStrip();
    syncWeatherFx();

    if (data.moodQuads) {
      applyMoodQuadsUI(data.moodQuads);
    } else {
      applyMoodQuadsUI(appState.moodQuads);
    }

    if (moodPad && appState.settings.moodCoord) {
      const mx = Number(appState.settings.moodCoord.x) || 0;
      const my = Number(appState.settings.moodCoord.y) || 0;
      appState.lastCommittedMoodKey = `${mx},${my}`;
      moodPad.setCoord(mx, my, { silent: true });
      handleMoodPreview(resolveMood({ x: mx, y: my }));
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

    // Seed live ticker with latest DJ message if available
    const lastDjMsg = [...appState.messages].reverse().find((m) => m.role === 'dj' && String(m.text || '').trim());
    if (lastDjMsg) {
      updateLiveTicker(lastDjMsg.text, lastDjMsg.hostName || appState.activeHost?.name);
    }

    // Pre-seed queue from latest DJ message tracks if queue is empty
    if (!appState.queue.length && appState.messages.length) {
      const lastTracksMsg = [...appState.messages].reverse().find((m) => m.tracks && m.tracks.length);
      if (lastTracksMsg) {
        appState.queue = [...lastTracksMsg.tracks];
        appState.currentIndex = 0;
        updateTrackDisplay(appState.queue[0]);
      }
    }

    refreshProfileCardView();
    renderQueue();
    renderMessages();
    updateHistoryBadges();
    renderStation();

    // First-launch onboarding OR auto-start on enter
    if (bootAutoStart) {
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

initDesktopBridge();
initAvatars();
applyMoodQuadsUI(DEFAULT_MOOD_QUADS);
applyCoverVisuals({ persist: false });
applyHeroLayout('split', { persist: false });
renderAsciiVolBlocks(appState.settings.musicVolume ?? 80);
syncLyricsUI({ forceRebuild: true });
setHistoryOpen(false);
renderStation();
connectEvents();
loadState({ bootAutoStart: true });
