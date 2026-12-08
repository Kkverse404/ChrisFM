// =========================================================================
// ChrisFM Frontend Controller
// Hardware OLED Console + Weather FX + Mini Mode + Claudio-FM Live Mechanics
// =========================================================================

// Live Broadcast Timing Constants
const BREATHING_GAP_MS = 500;
const SEGUE_LEAD_S = 15;
const REFILL_LOW_WATER_TRACKS = 2;
const REFILL_LEAD_S = 120;

// 5x7 dot-matrix glyphs for digits & brand wordmark
const DIGITS = {
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['01110', '10000', '11110', '10001', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00001', '01110'],
};

const ALPHA_GLYPHS = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01111', '10000', '10000', '10000', '10000', '10000', '01111'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01111', '10000', '10000', '10111', '10001', '10001', '01111'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  J: ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  a: ['00000', '00000', '01110', '00001', '01111', '10001', '01111'],
  b: ['10000', '10000', '11110', '10001', '10001', '10001', '11110'],
  c: ['00000', '00000', '01111', '10000', '10000', '10000', '01111'],
  d: ['00001', '00001', '01111', '10001', '10001', '10001', '01111'],
  e: ['00000', '00000', '01110', '10001', '11111', '10000', '01111'],
  f: ['00110', '01001', '01000', '11100', '01000', '01000', '01000'],
  g: ['00000', '01111', '10001', '10001', '01111', '00001', '01110'],
  h: ['10000', '10000', '11110', '10001', '10001', '10001', '10001'],
  i: ['00100', '00000', '01100', '00100', '00100', '00100', '01110'],
  j: ['00010', '00000', '00110', '00010', '00010', '10010', '01100'],
  k: ['10000', '10000', '10010', '10100', '11000', '10100', '10010'],
  l: ['01100', '00100', '00100', '00100', '00100', '00100', '01110'],
  m: ['00000', '00000', '11010', '10101', '10101', '10101', '10001'],
  n: ['00000', '00000', '11110', '10001', '10001', '10001', '10001'],
  o: ['00000', '00000', '01110', '10001', '10001', '10001', '01110'],
  p: ['00000', '11110', '10001', '10001', '11110', '10000', '10000'],
  q: ['00000', '01111', '10001', '10001', '01111', '00001', '00001'],
  r: ['00000', '00000', '10110', '11001', '10000', '10000', '10000'],
  s: ['00000', '00000', '01111', '10000', '01110', '00001', '11110'],
  t: ['01000', '01000', '11100', '01000', '01000', '01001', '00110'],
  u: ['00000', '00000', '10001', '10001', '10001', '10011', '01101'],
  v: ['00000', '00000', '10001', '10001', '10001', '01010', '00100'],
  w: ['00000', '00000', '10001', '10001', '10101', '10101', '01010'],
  x: ['00000', '00000', '10001', '01010', '00100', '01010', '10001'],
  y: ['00000', '10001', '10001', '01111', '00001', '00001', '01110'],
  z: ['00000', '00000', '11111', '00010', '00100', '01000', '11111'],
  '-': ['00000', '00000', '00000', '01110', '00000', '00000', '00000'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  ' ': ['000', '000', '000', '000', '000', '000', '000'],
  ...DIGITS,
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

const WEATHER_ICON_MAP = {
  clear_day: '☀',
  clear_night: '☽',
  cloudy: '☁',
  rain: '☂',
  storm: '⚡',
  snow: '❄',
  fog: '〰',
  wind: '༄',
};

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
    musicVolume: 80,
    djVolume: 92,
    customSpeaker: '',
    theme: 'dark',
    moodCoord: { x: 0, y: 0 },
  },
  hosts: [...FALLBACK_HOSTS],
  voicePresets: [...FALLBACK_HOSTS],
  activeHost: { id: 'luyunzhou', name: '陆云舟', shortLabel: '陆云舟', language: 'zh' },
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
  waveRaf: null,
  globeRaf: null,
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

// --- Weather Particle Canvas Engine ---
const weatherFx =
  typeof window !== 'undefined' && typeof window.WeatherFxEngine === 'function' && $('weatherFxCanvas')
    ? new window.WeatherFxEngine($('weatherFxCanvas'))
    : null;

// --- Hardware Visual Modules (Dot-Matrix Cover, Waveform Scrubber, XY Mood Pad) ---
const coverMatrix =
  typeof window !== 'undefined' && window.ChrisHardware?.DotMatrixCoverEngine && $('coverMatrixCanvas')
    ? new window.ChrisHardware.DotMatrixCoverEngine($('coverMatrixCanvas'), $('miniCoverCanvas'))
    : null;

const waveformScrubber =
  typeof window !== 'undefined' && window.ChrisHardware?.WaveformScrubber && $('waveformCanvas')
    ? new window.ChrisHardware.WaveformScrubber($('waveformCanvas'), {
        onSeek: (ratio) => {
          if (musicAudio.duration && Number.isFinite(musicAudio.duration)) {
            musicAudio.currentTime = Math.max(0, Math.min(musicAudio.duration, ratio * musicAudio.duration));
            syncWaveformUI();
          }
        },
      })
    : null;

const moodPad =
  typeof window !== 'undefined' && window.ChrisHardware?.MoodXYPad && $('moodPadCanvas')
    ? new window.ChrisHardware.MoodXYPad($('moodPadCanvas'), {
        onChange: (mood) => handleMoodPreview(mood),
        onCommit: (mood) => handleMoodCommit(mood),
      })
    : null;

$('coverMatrixFrame')?.addEventListener('click', () => {
  if (appState.activeBroadcast) {
    openBroadcastCard();
  } else {
    $('playPauseBtn')?.click();
  }
});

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

function syncWaveformUI() {
  if (!waveformScrubber) return;
  const { bridgeState, hostName } = getCurrentBridgeStatus();
  const musicPlaying = !musicAudio.paused && !musicAudio.ended && Boolean(musicAudio.src);
  waveformScrubber.setState({
    currentTime: Number.isFinite(musicAudio.currentTime) ? musicAudio.currentTime : 0,
    duration: Number.isFinite(musicAudio.duration) ? musicAudio.duration : 0,
    playing: musicPlaying,
    speaking: isAnyVoicePlaying(),
    theme: appState.settings.theme || 'dark',
    autoDj: appState.settings.autoDj !== false,
    outroLeadSec: SEGUE_LEAD_S,
    bridgeState,
    hostName,
  });
}

function syncHardwareWidgets() {
  const theme = appState.settings.theme || 'dark';
  const musicPlaying = !musicAudio.paused && !musicAudio.ended && Boolean(musicAudio.src);
  const speaking = isAnyVoicePlaying();
  coverMatrix?.setState({ theme, playing: musicPlaying, speaking });
  moodPad?.setTheme(theme);
  syncWaveformUI();
}

function updateMoodAxisHighlights(mood) {
  const stage = $('moodPadStage');
  if (!stage || !mood) return;
  const x = Number(mood.x) || 0;
  const y = Number(mood.y) || 0;
  stage.querySelector('[data-axis="top"]')?.classList.toggle('active', y > 0.22);
  stage.querySelector('[data-axis="bottom"]')?.classList.toggle('active', y < -0.22);
  stage.querySelector('[data-axis="left"]')?.classList.toggle('active', x < -0.22);
  stage.querySelector('[data-axis="right"]')?.classList.toggle('active', x > 0.22);
}

function handleMoodPreview(mood) {
  if (!mood) return;
  if ($('moodPadReadout')) {
    $('moodPadReadout').textContent = mood.title || '此刻平衡';
  }
  updateMoodAxisHighlights(mood);
}

function handleMoodCommit(mood) {
  if (!mood) return;
  handleMoodPreview(mood);
  const coordKey = `${mood.x},${mood.y}`;
  if (coordKey === appState.lastCommittedMoodKey) return;

  if (appState.moodCommitTimer) clearTimeout(appState.moodCommitTimer);
  appState.moodCommitTimer = setTimeout(async () => {
    appState.moodCommitTimer = null;
    const mySeq = ++appState.moodTuneSeq;
    appState.lastCommittedMoodKey = coordKey;
    appState.settings.moodCoord = { x: mood.x, y: mood.y };

    moodPad?.setLoading(true);
    if ($('moodPadReadout')) $('moodPadReadout').textContent = `调频 · ${mood.title}...`;
    setStatus(`MOOD · ${mood.title}`);
    updateLiveTicker(`情绪坐标拨向「${mood.title}」· ${mood.shortHint || ''}，正在切歌...`);

    try {
      const nowPlaying = appState.currentIndex >= 0 ? appState.queue[appState.currentIndex] : null;
      const res = await fetch('/api/radio/mood', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ x: mood.x, y: mood.y, nowPlaying }),
      });
      const data = await res.json();
      if (mySeq !== appState.moodTuneSeq) return;
      if (!res.ok) throw new Error(data.error || '情绪调频失败');

      if (data.readyBridges) ingestBridgesPayload(data.readyBridges);
      if (data.host) setActiveHost(data.host);
      if (data.readyBridges) {
      ingestBridgesPayload(data.readyBridges);
    }
    if (data.weather) {
        appState.weather = data.weather;
        renderWeatherStrip();
        syncWeatherFx();
      }
      if (data.messages) {
        const prevLen = appState.messages.length;
        appState.messages = data.messages;
        if (!appState.historyOpen && data.messages.length > prevLen) {
          appState.unreadHistoryCount += data.messages.length - prevLen;
        }
        renderMessages();
        updateHistoryBadges();
      }

      const tracks = data.tracks?.length ? data.tracks : data.dj?.tracks || [];
      if (tracks.length) {
        enqueueAndPlay(tracks, true);
      }

      if (data.readyBridges) {
      ingestBridgesPayload(data.readyBridges);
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

      if ($('moodPadReadout')) $('moodPadReadout').textContent = mood.title;
      setStatus(`ON AIR · ${mood.title}`);
    } catch (err) {
      if (mySeq !== appState.moodTuneSeq) return;
      if ($('moodPadReadout')) $('moodPadReadout').textContent = mood.title;
      updateLiveTicker(`情绪调频稍有波动：${err.message}`);
      setStatus('MOOD TUNE ERROR');
    } finally {
      if (mySeq === appState.moodTuneSeq) {
        moodPad?.setLoading(false);
        syncHardwareWidgets();
      }
    }
  }, 260);
}

// --- Smooth Audio Mixer, Ducking & Concurrency Guards ---
const volumeRampRafs = new WeakMap();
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

function cancelVolumeRamp(audioEl) {
  if (!audioEl) return;
  const raf = volumeRampRafs.get(audioEl);
  if (raf) {
    cancelAnimationFrame(raf);
    volumeRampRafs.delete(audioEl);
  }
}

function rampVolume(audioEl, targetVol, durationMs = 450) {
  if (!audioEl) return;
  cancelVolumeRamp(audioEl);
  const end = clamp01(targetVol);
  const start = clamp01(audioEl.volume);
  if (durationMs <= 0 || Math.abs(end - start) < 0.004) {
    audioEl.volume = end;
    return;
  }
  const t0 = performance.now();
  function step(now) {
    const p = Math.min(1, (now - t0) / durationMs);
    const eased = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
    audioEl.volume = clamp01(start + (end - start) * eased);
    if (p < 1) {
      volumeRampRafs.set(audioEl, requestAnimationFrame(step));
    } else {
      audioEl.volume = end;
      volumeRampRafs.delete(audioEl);
    }
  }
  volumeRampRafs.set(audioEl, requestAnimationFrame(step));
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

function duckMusicSmooth() {
  const target = getMusicDuckedVol();
  if (!musicAudio.paused && Boolean(musicAudio.src)) {
    rampVolume(musicAudio, target, 450);
  } else {
    cancelVolumeRamp(musicAudio);
    musicAudio.volume = target;
  }
}

function restoreMusicSmooth() {
  if (isAnyVoicePlaying() || appState.previewState.loading) return;
  const target = getMusicTargetVol();
  if (!musicAudio.paused && Boolean(musicAudio.src)) {
    rampVolume(musicAudio, target, 600);
  } else {
    cancelVolumeRamp(musicAudio);
    musicAudio.volume = target;
  }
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

function applyMusicVolume(volPct, { persist = false } = {}) {
  const clamped = clampPct(volPct, 80);
  appState.settings.musicVolume = clamped;
  if ($('volBar')) $('volBar').value = String(clamped);
  if ($('musicVolSlider')) $('musicVolSlider').value = String(clamped);
  if ($('musicVolVal')) $('musicVolVal').textContent = `${clamped}%`;
  cancelVolumeRamp(musicAudio);
  musicAudio.volume = isAnyVoicePlaying() ? getMusicDuckedVol() : getMusicTargetVol();
  if (persist) {
    scheduleSettingsPersist({ musicVolume: clamped });
  }
}

function applyDjVolume(volPct, { persist = false } = {}) {
  const clamped = clampPct(volPct, 92);
  appState.settings.djVolume = clamped;
  if ($('djVolSlider')) $('djVolSlider').value = String(clamped);
  if ($('djVolVal')) $('djVolVal').textContent = `${clamped}%`;
  const target = getDjTargetVol();
  ttsAudio.volume = target;
  previewAudio.volume = target;
  callerAudio.volume = target;
  if (persist) {
    scheduleSettingsPersist({ djVolume: clamped });
  }
}

// --- Helpers ---
function setStatus(text) {
  if ($('footerRight')) {
    $('footerRight').textContent = String(text || 'CONNECTED').toUpperCase();
  }
}

function fmtTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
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
  if ($('activeHostName')) $('activeHostName').textContent = hostName;
  if ($('liveStripHost')) $('liveStripHost').textContent = hostName;
  if ($('miniHostName')) $('miniHostName').textContent = hostName;
}

function updateLiveTicker(text, hostName) {
  const clean = String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean && $('liveStripTicker')) {
    $('liveStripTicker').textContent = clean;
  }
  if (hostName) {
    if ($('liveStripHost')) $('liveStripHost').textContent = hostName;
  }
}

// --- Weather Display & Particle FX Sync ---
function resolveEffectiveFxKind() {
  const override = String(appState.settings.weatherFxOverride || 'auto').trim();
  if (override && override !== 'auto') return override;
  if (appState.weather?.fxKind) return appState.weather.fxKind;
  const h = new Date().getHours();
  return h >= 19 || h < 6 ? 'clear_night' : 'cloudy';
}

function syncWeatherFx() {
  if (!weatherFx) return;
  const enabled = appState.settings.weatherFxEnabled !== false;
  weatherFx.setEnabled(enabled);
  if (enabled) {
    weatherFx.setWeather(resolveEffectiveFxKind(), appState.settings.theme || 'dark');
  }
}

function formatWeatherStripLine(w) {
  if (!w) return '';
  const city = w.city || appState.settings.city || '';
  const sky = w.skyconLabel || '';
  const temp = Number.isFinite(Number(w.temperature)) ? `${Math.round(Number(w.temperature))}°C` : '';
  const hint = (w.hourlyRainHint || w.forecastKeypoint || '').trim();
  const main = [city, [sky, temp].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
  return hint ? `${main} · ${hint}` : main;
}

function renderWeatherStrip() {
  const w = appState.weather;
  const icon = WEATHER_ICON_MAP[w?.fxKind || resolveEffectiveFxKind()] || '◌';
  if ($('weatherStripIcon')) $('weatherStripIcon').textContent = icon;

  if (w) {
    const stripLine = formatWeatherStripLine(w);
    if ($('weatherStripText')) $('weatherStripText').textContent = stripLine || '天气已连接';
    const tempTxt = Number.isFinite(Number(w.temperature)) ? `${Math.round(Number(w.temperature))}°C` : '--°C';
    if ($('miniWeather')) $('miniWeather').textContent = `${icon} ${tempTxt}`;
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
    if ($('weatherStripText')) {
      $('weatherStripText').textContent = fallbackCity
        ? `${fallbackCity} · 点击刷新实时天气与预报`
        : '点击设置城市 · 开启实况天气与雨雪预报';
    }
    if ($('miniWeather')) $('miniWeather').textContent = `${icon} --°C`;
    if ($('consoleWeatherPreview')) {
      $('consoleWeatherPreview').textContent = fallbackCity
        ? `当前城市：${fallbackCity}（点击「更新天气」拉取彩云实况）`
        : '尚未设置城市，点击「更新天气」获取实况';
    }
  }
}

// --- Dot-Matrix Wordmark Renderer ---
function renderWordmark(el, text, color = 'currentColor') {
  if (!el) return;
  const clean = (text || 'ChrisFM').trim() || 'ChrisFM';
  if (/[^\x20-\x7E]/.test(clean)) {
    el.innerHTML = `<span class="brand-fallback-text">${escapeHtml(clean)}</span>`;
    return;
  }

  let xCursor = 0;
  const circles = [];
  for (const ch of clean) {
    const glyph = ALPHA_GLYPHS[ch] || ALPHA_GLYPHS[ch.toUpperCase()] || ALPHA_GLYPHS[' '];
    const cols = glyph[0].length;
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < cols; c++) {
        if (glyph[r][c] === '1') {
          circles.push(`<circle cx="${xCursor + c * 3 + 1.2}" cy="${r * 3 + 1.2}" r="1.08" fill="${color}"/>`);
        }
      }
    }
    xCursor += cols * 3 + 3;
  }
  const width = Math.max(10, xCursor - 2);
  el.innerHTML = `<svg viewBox="0 0 ${width} 21" aria-label="${escapeHtml(clean)}">${circles.join('')}</svg>`;
}

function renderAllWordmarks() {
  const name = appState.settings.radioName || 'ChrisFM';
  renderWordmark($('brandWordmark'), name);
  renderWordmark($('profileWordmark'), name);
  renderWordmark($('bcWordmark'), name, '#f5f7fa');
}

// --- Dot-Matrix Clock (Main + Mini Bar) ---
function buildDotClockHtml(hh, mm, blinkOn, prefix = 'dot') {
  const makeDigit = (ch) => {
    const grid = DIGITS[ch] || DIGITS['0'];
    return `<div class="${prefix}-digit">${grid
      .map((row) =>
        row
          .split('')
          .map((c) => `<span class="${prefix}-cell ${c === '1' ? 'on' : ''}"></span>`)
          .join('')
      )
      .join('')}</div>`;
  };

  const colon = `<div class="${prefix}-colon">${[0, 0, 1, 0, 1, 0, 0]
    .map((c) => `<span class="${prefix}-cell ${c ? `colon-dot ${blinkOn ? '' : 'dim'}` : ''}"></span>`)
    .join('')}</div>`;

  return makeDigit(hh[0]) + makeDigit(hh[1]) + colon + makeDigit(mm[0]) + makeDigit(mm[1]);
}

function renderDotClock() {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const blinkOn = now.getSeconds() % 2 === 0;

  if ($('dotClock')) {
    $('dotClock').innerHTML = buildDotClockHtml(hh, mm, blinkOn, 'dot');
  }
  if ($('miniDotClock')) {
    $('miniDotClock').innerHTML = buildDotClockHtml(hh, mm, blinkOn, 'mini-dot');
  }

  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  if ($('clockWeekday')) $('clockWeekday').textContent = weekdays[now.getDay()];
  if ($('clockDate')) {
    $('clockDate').textContent = `${String(now.getDate()).padStart(2, '0')} ${months[now.getMonth()]} ${now.getFullYear()}`;
  }
}

setInterval(renderDotClock, 1000);
renderDotClock();

// --- Theme ---
function applyTheme(theme) {
  const next = theme === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  document.querySelectorAll('.theme-opt').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.themeSet === next);
  });
  syncWeatherFx();
  syncHardwareWidgets();
}

document.querySelectorAll('.theme-opt').forEach((btn) => {
  btn.addEventListener('click', () => {
    const t = btn.dataset.themeSet;
    appState.settings.theme = t;
    applyTheme(t);
    fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ theme: t }),
    }).catch(() => {});
  });
});

// --- Modals ---
function openModal(id) {
  const el = $(id);
  if (el) el.classList.remove('hidden');
}

function closeModal(id) {
  const el = $(id);
  if (el) el.classList.add('hidden');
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
    stopVoicePreview({ restoreMusic: true });
  }
}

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

// --- Collapsible Chat History Drawer ---
function updateHistoryBadges() {
  const badge = $('historyBadge');
  const unread = appState.unreadHistoryCount;
  const total = appState.messages.length;

  if (!appState.historyOpen && unread > 0) {
    if (badge) {
      badge.textContent = unread > 99 ? '99+' : String(unread);
      badge.classList.remove('hidden');
    }
  } else if (total > 0) {
    if (badge) {
      badge.textContent = total > 99 ? '99+' : String(total);
      badge.classList.remove('hidden');
    }
  } else {
    if (badge) badge.classList.add('hidden');
  }
}

function setHistoryOpen(open) {
  appState.historyOpen = Boolean(open);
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

  setTimeout(() => {
    weatherFx?.resize();
    coverMatrix?.resize();
    coverMatrix?.renderOnce();
    waveformScrubber?.resize();
    waveformScrubber?.render();
    moodPad?.resize();
    moodPad?.renderOnce();
  }, 280);
}

$('historyToggleBtn')?.addEventListener('click', () => setHistoryOpen(!appState.historyOpen));
$('collapseHistoryBtn')?.addEventListener('click', () => setHistoryOpen(false));
$('liveTickerBtn')?.addEventListener('click', () => {
  if (appState.activeBroadcast) {
    openBroadcastCard();
  } else {
    setHistoryOpen(!appState.historyOpen);
  }
});

// --- Mini Floating Always-on-Top Hardware Bar ---
function updateMiniTrackMarquee() {
  const titleEl = $('miniTrackTitle');
  if (!titleEl || !titleEl.parentElement) return;
  titleEl.classList.remove('marquee');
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
  if (appState.isMini) {
    requestAnimationFrame(() => {
      updateMiniTrackMarquee();
      coverMatrix?.resize();
      coverMatrix?.renderOnce();
    });
  } else {
    setTimeout(() => {
      weatherFx?.resize();
      coverMatrix?.resize();
      coverMatrix?.renderOnce();
      waveformScrubber?.resize();
      waveformScrubber?.render();
      moodPad?.resize();
      moodPad?.renderOnce();
    }, 60);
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
$('miniPrevBtn')?.addEventListener('click', () => $('prevBtn')?.click());
$('miniPlayPauseBtn')?.addEventListener('click', () => $('playPauseBtn')?.click());
$('miniNextBtn')?.addEventListener('click', () => $('nextBtn')?.click());

// --- Browser Autoplay Unlock Helper ---
function armAutoplayUnlock({ music = false, dj = false } = {}) {
  if (music) appState.pendingAutoplay.music = true;
  if (dj) appState.pendingAutoplay.dj = true;
  if (appState.autoplayUnlockArmed) return;
  appState.autoplayUnlockArmed = true;

  setStatus('TAP ANYWHERE TO UNMUTE');
  updateLiveTicker('浏览器需要一次点击即可出声 · 点任意处或「▶」立刻开播');

  const unlockHandler = (ev) => {
    appState.autoplayUnlockArmed = false;
    window.removeEventListener('pointerdown', unlockHandler, true);
    window.removeEventListener('keydown', unlockHandler, true);

    const target = ev && ev.target && typeof ev.target.closest === 'function' ? ev.target : null;
    const hitPlayToggle = Boolean(target && target.closest('#playPauseBtn, #miniPlayPauseBtn, #bcMusicPlayBtn'));
    const hitVoiceToggle = Boolean(target && target.closest('#bcVoicePlayBtn'));

    const wantMusic = appState.pendingAutoplay.music && !hitPlayToggle;
    const wantDj = appState.pendingAutoplay.dj && !hitVoiceToggle;
    appState.pendingAutoplay = { music: false, dj: false };

    if (wantMusic && musicAudio.src && musicAudio.paused) {
      cancelVolumeRamp(musicAudio);
      musicAudio.volume = isAnyVoicePlaying() || wantDj ? getMusicDuckedVol() : getMusicTargetVol();
      musicAudio.play().then(syncBroadcastPlayIcons).catch(() => {});
    }
    if (wantDj && appState.speechSession && ttsAudio.src && ttsAudio.paused) {
      ttsAudio.volume = getDjTargetVol();
      duckMusicSmooth();
      ttsAudio
        .play()
        .then(() => {
          startWaveAnim();
          syncBroadcastPlayIcons();
          setStatus('ON AIR · LIVE');
        })
        .catch(() => {});
    } else if (wantMusic) {
      setStatus('ON AIR · LIVE');
    }
  };

  window.addEventListener('pointerdown', unlockHandler, true);
  window.addEventListener('keydown', unlockHandler, true);
}

// --- Signature Two-Tone DJ Broadcast Card & Sentence-Split Voice Playback ---
function splitIntoLines(text) {
  const raw = String(text || '').trim();
  if (!raw) return [''];
  const parts = raw.match(/[^。！？.!?\n]+[。！？.!?\n]?/g) || [raw];
  return parts.map((s) => s.trim()).filter(Boolean);
}

function tokenizeLine(line) {
  return line.match(/[A-Za-z0-9'-]+\s*|\S/g) || [line];
}

function getSpeechProgress() {
  const session = appState.speechSession;
  if (session && session.parts.length > 0) {
    const partDur = ttsAudio.duration || 0;
    const partProg = partDur > 0 ? Math.min(1, ttsAudio.currentTime / partDur) : 0;
    return Math.min(1, (session.partIndex + partProg) / session.parts.length);
  }
  const dur = ttsAudio.duration || 0;
  return dur > 0 ? Math.min(1, ttsAudio.currentTime / dur) : 0;
}

function drawBroadcastWaves(progress = 0) {
  const waveCanvas = $('waveCanvas');
  if (waveCanvas) {
    const ctx = waveCanvas.getContext('2d');
    const w = waveCanvas.width;
    const h = waveCanvas.height;
    ctx.clearRect(0, 0, w, h);

    const active = !ttsAudio.paused && !ttsAudio.ended;
    const t = performance.now() * 0.005;
    const bars = 68;
    const step = w / bars;

    for (let i = 0; i < bars; i++) {
      const env = Math.sin((i / bars) * Math.PI);
      const wave = active
        ? Math.abs(Math.sin(t + i * 0.31) * Math.cos(t * 0.63 + i * 0.17))
        : 0.14 + 0.12 * Math.abs(Math.sin(i * 0.45));
      const barH = Math.max(8, (0.14 + wave * 0.86) * (0.45 + 0.55 * env) * (h - 10));
      const x = i * step + step * 0.25;
      const barW = Math.max(2.5, step * 0.46);
      ctx.fillStyle = active ? 'rgba(242, 180, 94, 0.90)' : 'rgba(242, 180, 94, 0.30)';
      ctx.fillRect(x, h - barH, barW, barH);
    }
  }

  const mini = $('bcMiniWave');
  if (mini) {
    const mctx = mini.getContext('2d');
    const mw = mini.width;
    const mh = mini.height;
    mctx.clearRect(0, 0, mw, mh);
    const mbars = 44;
    const mstep = mw / mbars;
    for (let i = 0; i < mbars; i++) {
      const shape = 0.28 + 0.72 * Math.abs(Math.sin(i * 0.42) * Math.cos(i * 0.19));
      const bh = Math.max(5, shape * (mh - 4));
      const played = i / mbars <= progress;
      mctx.fillStyle = played ? '#c27018' : '#d6d4ce';
      mctx.beginPath();
      if (typeof mctx.roundRect === 'function') {
        mctx.roundRect(i * mstep + 2, (mh - bh) / 2, Math.max(3, mstep - 5), bh, 2);
      } else {
        mctx.rect(i * mstep + 2, (mh - bh) / 2, Math.max(3, mstep - 5), bh);
      }
      mctx.fill();
    }
  }
}

function startWaveAnim() {
  function loop() {
    drawBroadcastWaves(getSpeechProgress());
    if (isTtsPlaying()) {
      appState.waveRaf = requestAnimationFrame(loop);
    }
  }
  cancelAnimationFrame(appState.waveRaf);
  loop();
}

function setSpeakingIndicators(speaking) {
  document.body.classList.toggle('dj-speaking', Boolean(speaking));
  if ($('onAirStatus')) $('onAirStatus').textContent = speaking ? 'SPEAKING' : 'ON AIR';
  ['liveDot', 'liveStripDot', 'miniLiveDot', 'bcDot'].forEach((id) => {
    $(id)?.classList.toggle('speaking', speaking);
  });
  syncHardwareWidgets();
}

function syncBroadcastPlayIcons() {
  const ttsPlaying = isTtsPlaying();
  $('bcVoicePlayIcon')?.classList.toggle('hidden', ttsPlaying);
  $('bcVoicePauseIcon')?.classList.toggle('hidden', !ttsPlaying);
  const hostName = appState.activeBroadcast?.hostName || appState.activeHost?.name || 'DJ';
  if ($('bcSpeakingLabel')) {
    $('bcSpeakingLabel').textContent = ttsPlaying ? `${hostName} Speaking...` : `${hostName} · Ready`;
  }
  $('bcDot')?.classList.toggle('speaking', ttsPlaying);

  const musicPlaying = !musicAudio.paused && !musicAudio.ended && Boolean(musicAudio.src);
  $('bcMusicPlayIcon')?.classList.toggle('hidden', musicPlaying);
  $('bcMusicPauseIcon')?.classList.toggle('hidden', !musicPlaying);
  $('playIcon')?.classList.toggle('hidden', musicPlaying);
  $('pauseIcon')?.classList.toggle('hidden', !musicPlaying);
  $('miniPlayIcon')?.classList.toggle('hidden', musicPlaying);
  $('miniPauseIcon')?.classList.toggle('hidden', !musicPlaying);
  $('miniEq')?.classList.toggle('active', musicPlaying);
  $('miniWidgetEq')?.classList.toggle('active', musicPlaying);
  if ($('startStationBtn') && !appState.startingStation) {
    $('startStationBtn').textContent = musicPlaying || appState.started ? '↻ 换台' : '▶ 开播';
  }
  syncHardwareWidgets();
}

function populateBroadcastPartsTranscript(parts, hostName) {
  const label = hostName || appState.activeHost?.name || appState.settings.radioName || 'ChrisFM';
  const partTokenMeta = [];
  let html = '';
  let estSec = 0;

  parts.forEach((part, lIdx) => {
    const toks = tokenizeLine(part.text || '');
    const secLabel = fmtTime(estSec);
    estSec += Math.max(2, Math.round(toks.length * 0.22));
    partTokenMeta.push(toks.length);
    const tokHtml = toks
      .map((tok, tIdx) => `<span class="tr-tok" data-li="${lIdx}" data-ti="${tIdx}">${escapeHtml(tok)}</span>`)
      .join('');
    html += `
      <div class="tr-line ${lIdx === 0 ? 'current' : ''}" data-li="${lIdx}">
        <div class="tr-line-meta">${escapeHtml(label)} · ${secLabel}</div>
        <div class="tr-line-text">${tokHtml}</div>
      </div>`;
  });

  if ($('djTranscript')) $('djTranscript').innerHTML = html;
  return partTokenMeta;
}

function formatSegmentBadge(segmentType) {
  const clean = String(segmentType || '').trim().toLowerCase();
  if (!clean || clean === 'silence') return '';
  const map = {
    cold_open: 'COLD OPEN',
    bridge: 'BRIDGE',
    quick_touch: 'QUICK TOUCH',
    station_id: 'STATION ID',
    hourly: 'HOURLY',
    call_in: 'HOTLINE',
  };
  return map[clean] || clean.replace(/[_-]+/g, ' ').toUpperCase();
}

function updateBroadcastMeta() {
  const track = appState.currentIndex >= 0 ? appState.queue[appState.currentIndex] : null;
  const now = new Date();
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const dayName = days[now.getDay()];
  const slots = [
    [6, 10, `${dayName} Morning Brew`],
    [10, 13, `${dayName} Deep Focus`],
    [13, 18, `${dayName} Afternoon Drift`],
    [18, 22, `${dayName} Evening Commute`],
  ];
  let fallbackHeadline = `${dayName} Night Exhale`;
  const h = now.getHours();
  for (const [s, e, label] of slots) {
    if (h >= s && h < e) {
      fallbackHeadline = label;
      break;
    }
  }
  const radioName = appState.settings.radioName || 'ChrisFM';
  const hostName = appState.activeBroadcast?.hostName || appState.activeHost?.name || '陆云舟';
  const customTitle = String(appState.activeBroadcast?.segmentTitle || '').trim();

  if ($('bcHeadline')) $('bcHeadline').textContent = customTitle || fallbackHeadline;
  if ($('bcSubline')) {
    $('bcSubline').textContent = track
      ? `${hostName} · ${radioName} — ${track.name}`
      : `${hostName} · ${radioName}`;
  }

  const badgeEl = $('bcSegmentBadge');
  if (badgeEl) {
    const badgeLabel = formatSegmentBadge(appState.activeBroadcast?.segmentType);
    badgeEl.textContent = badgeLabel;
    badgeEl.classList.toggle('hidden', !badgeLabel);
  }
}

function openBroadcastCard() {
  if (!appState.activeBroadcast) return;
  updateBroadcastMeta();
  $('broadcastOverlay')?.classList.remove('hidden');
  $('reopenCardBtn')?.classList.add('hidden');
  drawBroadcastWaves(getSpeechProgress());
  syncBroadcastPlayIcons();
}

function closeBroadcastCard() {
  $('broadcastOverlay')?.classList.add('hidden');
  if (appState.activeBroadcast) {
    $('reopenCardBtn')?.classList.remove('hidden');
  }
}

function stopDjSpeech({ restoreMusic = true } = {}) {
  speechSeq += 1;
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
  cancelAnimationFrame(appState.waveRaf);
  if (!isAnyVoicePlaying()) {
    setSpeakingIndicators(false);
  }
  if (restoreMusic) {
    restoreMusicSmooth();
  }
  syncBroadcastPlayIcons();
}

function finishDjSpeech({ markComplete = false } = {}) {
  if (appState.speechSession?.gapTimer) {
    clearTimeout(appState.speechSession.gapTimer);
  }
  appState.speechSession = null;
  ttsAudio.ontimeupdate = null;
  ttsAudio.onended = null;
  ttsAudio.onerror = null;

  if (markComplete && $('djTranscript')) {
    $('djTranscript').querySelectorAll('.tr-tok').forEach((el) => el.classList.remove('active'));
    $('djTranscript').querySelectorAll('.tr-line').forEach((el) => {
      el.classList.remove('current');
      el.classList.add('past');
    });
  }
  if (!isAnyVoicePlaying()) {
    setSpeakingIndicators(false);
  }
  cancelAnimationFrame(appState.waveRaf);
  drawBroadcastWaves(markComplete ? 1 : 0);
  restoreMusicSmooth();
  syncBroadcastPlayIcons();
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
  };

  const partTokenCounts = populateBroadcastPartsTranscript(parts, hostName);
  updateBroadcastMeta();
  if ($('bcElapsed')) $('bcElapsed').textContent = '0:00';
  if ($('bcVoiceTime')) $('bcVoiceTime').textContent = '0:00';
  updateLiveTicker(parts[0].text, hostName);

  if (meta.openOverlay) {
    openBroadcastCard();
  } else {
    $('reopenCardBtn')?.classList.remove('hidden');
  }

  const hasAnyAudio = parts.some((p) => Boolean(p.ttsUrl));
  if (!hasAnyAudio || !appState.settings.ttsEnabled) {
    $('djTranscript')?.querySelectorAll('.tr-line').forEach((el) => el.classList.add('past'));
    updateLiveTicker(fullText, hostName);
    restoreMusicSmooth();
    drawBroadcastWaves(1);
    syncBroadcastPlayIcons();
    return;
  }

  const mySeq = ++speechSeq;
  const session = {
    seq: mySeq,
    parts,
    partIndex: 0,
    paused: false,
    elapsedBeforePart: 0,
    gapTimer: null,
    meta,
  };
  appState.speechSession = session;

  setSpeakingIndicators(true);
  duckMusicSmooth();

  function highlightLine(idx) {
    const tr = $('djTranscript');
    if (!tr) return;
    tr.querySelectorAll('.tr-tok.active').forEach((el) => el.classList.remove('active'));
    tr.querySelectorAll('.tr-line').forEach((lineEl, lIdx) => {
      lineEl.classList.toggle('past', lIdx < idx);
      lineEl.classList.toggle('current', lIdx === idx);
    });
    const curLineEl = tr.querySelector(`.tr-line[data-li="${idx}"]`);
    if (curLineEl) {
      curLineEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }

  function advanceAfterPart(idx, partDuration) {
    if (mySeq !== speechSeq) return;
    session.elapsedBeforePart += Number.isFinite(partDuration) ? partDuration : 0;
    const tr = $('djTranscript');
    if (tr) {
      tr.querySelectorAll(`.tr-tok[data-li="${idx}"].active`).forEach((el) => el.classList.remove('active'));
      const lineEl = tr.querySelector(`.tr-line[data-li="${idx}"]`);
      if (lineEl) {
        lineEl.classList.remove('current');
        lineEl.classList.add('past');
      }
    }

    if (idx + 1 < parts.length) {
      session.partIndex = idx + 1;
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
    const part = parts[idx];
    highlightLine(idx);
    updateLiveTicker(part.text, hostName);

    if (!part.ttsUrl) {
      advanceAfterPart(idx, 0);
      return;
    }

    ttsAudio.volume = getDjTargetVol();
    ttsAudio.src = part.ttsUrl;

    ttsAudio.ontimeupdate = () => {
      if (mySeq !== speechSeq || !ttsAudio.duration) return;
      const partProg = Math.min(1, ttsAudio.currentTime / ttsAudio.duration);
      const totalElapsed = session.elapsedBeforePart + ttsAudio.currentTime;
      const elapsedLabel = fmtTime(totalElapsed);
      if ($('bcElapsed')) $('bcElapsed').textContent = elapsedLabel;
      if ($('bcVoiceTime')) $('bcVoiceTime').textContent = elapsedLabel;

      const tokCount = partTokenCounts[idx] || 1;
      const activeTokIdx = Math.min(tokCount - 1, Math.floor(partProg * tokCount));
      const tr = $('djTranscript');
      if (tr) {
        tr.querySelectorAll(`.tr-tok[data-li="${idx}"]`).forEach((el, tIdx) => {
          el.classList.toggle('active', tIdx === activeTokIdx);
        });
      }
    };

    ttsAudio.onended = () => advanceAfterPart(idx, ttsAudio.duration || 0);
    ttsAudio.onerror = () => advanceAfterPart(idx, 0);

    ttsAudio
      .play()
      .then(() => {
        if (mySeq !== speechSeq) return;
        startWaveAnim();
        syncBroadcastPlayIcons();
        renderMessages();
      })
      .catch((err) => {
        if (mySeq !== speechSeq) return;
        if (err && err.name === 'NotAllowedError') {
          armAutoplayUnlock({ dj: true });
          syncBroadcastPlayIcons();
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
    setSpeakingIndicators(false);
    cancelAnimationFrame(appState.waveRaf);
    restoreMusicSmooth();
    syncBroadcastPlayIcons();
  }
});

$('closeBroadcastBtn')?.addEventListener('click', closeBroadcastCard);
$('broadcastOverlay')?.addEventListener('click', (e) => {
  if (e.target === $('broadcastOverlay')) closeBroadcastCard();
});
$('reopenCardBtn')?.addEventListener('click', openBroadcastCard);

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
      setSpeakingIndicators(false);
      restoreMusicSmooth();
      syncBroadcastPlayIcons();
      renderMessages();
    } else {
      stopVoicePreview({ restoreMusic: false });
      session.paused = false;
      ttsAudio.volume = getDjTargetVol();
      setSpeakingIndicators(true);
      duckMusicSmooth();
      if (ttsAudio.src && !ttsAudio.ended) {
        ttsAudio
          .play()
          .then(() => {
            startWaveAnim();
            syncBroadcastPlayIcons();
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

$('bcMusicPlayBtn')?.addEventListener('click', () => $('playPauseBtn')?.click());

// --- Favorites & Queue Drawer ---
function isFav(trackId) {
  return appState.favs.some((f) => String(f.id) === String(trackId));
}

function updateFavBtn() {
  const track = appState.currentIndex >= 0 ? appState.queue[appState.currentIndex] : null;
  $('favBtn')?.classList.toggle('faved', Boolean(track && isFav(track.id)));
}

function renderQueue() {
  const isFavMode = appState.drawerMode === 'fav';
  const list = isFavMode ? appState.favs : appState.queue;
  if ($('queueCount')) $('queueCount').textContent = String(list.length);
  if ($('queueDrawerTitle')) $('queueDrawerTitle').textContent = isFavMode ? 'FAVORITES' : 'QUEUE';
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
          ? curTrack && String(curTrack.id) === String(t.id)
          : idx === appState.currentIndex;
        return `
        <li class="queue-item ${isCurrent ? 'current' : ''}" data-qidx="${idx}">
          <span class="q-left">
            <span class="q-idx">${isCurrent ? '▶' : idx + 1}</span>
            <span class="q-name">${escapeHtml(t.name)}</span>
          </span>
          <span class="q-artist">${escapeHtml(t.artist)}</span>
        </li>`;
      })
      .join('');

    $('queueList').querySelectorAll('.queue-item').forEach((li) => {
      li.addEventListener('click', () => {
        const idx = Number(li.dataset.qidx);
        if (isFavMode) {
          const picked = appState.favs[idx];
          if (picked) enqueueAndPlay([picked], true);
        } else {
          playTrackAt(idx);
        }
      });
    });
  }

  updateFavBtn();
}

function toggleDrawer(mode) {
  const drawer = $('queueDrawer');
  if (!drawer) return;
  const open = !drawer.classList.contains('hidden');
  if (open && appState.drawerMode === mode) {
    drawer.classList.add('hidden');
    if ($('queueToggleBtn')) $('queueToggleBtn').textContent = 'LIST';
  } else {
    appState.drawerMode = mode;
    renderQueue();
    drawer.classList.remove('hidden');
    if ($('queueToggleBtn')) $('queueToggleBtn').textContent = mode === 'queue' ? 'HIDE' : 'LIST';
  }
}

$('queueToggleBtn')?.addEventListener('click', () => toggleDrawer('queue'));
$('queueStripBtn')?.addEventListener('click', () => toggleDrawer(appState.drawerMode));
$('favToggleBtn')?.addEventListener('click', () => toggleDrawer('fav'));

$('favBtn')?.addEventListener('click', () => {
  const track = appState.currentIndex >= 0 ? appState.queue[appState.currentIndex] : null;
  if (!track) return;
  if (isFav(track.id)) {
    appState.favs = appState.favs.filter((f) => String(f.id) !== String(track.id));
    setStatus(`UNFAV · ${track.name}`);
  } else {
    appState.favs.unshift(track);
    setStatus(`FAVED · ${track.name}`);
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

// --- Race-Safe Music Player (`playSeq`) + Preloading + Auto-Recovery ---
function updateTrackDisplay(track) {
  if (!track) return;
  if ($('trackTitle')) $('trackTitle').textContent = track.name || '未知曲目';
  if ($('trackArtist')) $('trackArtist').textContent = track.artist || 'NETEASE';
  if ($('miniTrackTitle')) $('miniTrackTitle').textContent = track.name || '未知曲目';
  if ($('miniTrackArtist')) $('miniTrackArtist').textContent = track.artist || 'NETEASE';
  coverMatrix?.setCoverUrl(track.cover || '');
  waveformScrubber?.setTrack(track);
  syncWaveformUI();
  if ($('systemStrip')) {
    $('systemStrip').textContent = `Now playing: ${track.name} - ${track.artist}`;
  }
  updateMiniTrackMarquee();
  updateBroadcastMeta();
}

async function playTrackAt(index, { retryCount = 0 } = {}) {
  if (index < 0 || index >= appState.queue.length) return;
  const mySeq = ++playSeq;
  const track = appState.queue[index];
  appState.currentIndex = index;

  renderQueue();
  renderMessages();
  updateTrackDisplay(track);
  setStatus(`LOADING · ${track.name}`);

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

    musicAudio.src = audioUrl;
    cancelVolumeRamp(musicAudio);
    musicAudio.volume = isAnyVoicePlaying() ? getMusicDuckedVol() : getMusicTargetVol();

    await musicAudio.play();
    if (mySeq !== playSeq) return;

    consecutiveMusicErrors = 0;
    syncBroadcastPlayIcons();
    setStatus(`PLAYING · ${track.name}`);

    fetch('/api/music/played', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(track),
    }).catch(() => {});
  } catch (err) {
    if (mySeq !== playSeq) return;
    if (err && err.name === 'NotAllowedError') {
      armAutoplayUnlock({ music: true });
      syncBroadcastPlayIcons();
      return;
    }
    setStatus('PLAYBACK RECOVERING');
    syncBroadcastPlayIcons();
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
  if (!musicAudio.src) {
    if (appState.queue.length) {
      playTrackAt(Math.max(0, appState.currentIndex));
    } else {
      startRadioStation();
    }
    return;
  }
  if (musicAudio.paused) {
    cancelVolumeRamp(musicAudio);
    musicAudio.volume = isAnyVoicePlaying() ? getMusicDuckedVol() : getMusicTargetVol();
    musicAudio.play().then(syncBroadcastPlayIcons).catch(() => {});
    setStatus('PLAYING');
  } else {
    musicAudio.pause();
    syncBroadcastPlayIcons();
    setStatus('PAUSED');
  }
});

$('stopBtn')?.addEventListener('click', () => {
  musicAudio.pause();
  if (musicAudio.duration) musicAudio.currentTime = 0;
  if ($('curTime')) $('curTime').textContent = '0:00';
  if ($('bcMusicFill')) $('bcMusicFill').style.width = '0%';
  if ($('miniScrubFill')) $('miniScrubFill').style.width = '0%';
  syncBroadcastPlayIcons();
  syncWaveformUI();
  setStatus('STOPPED');
});

$('prevBtn')?.addEventListener('click', () => {
  appState.pendingManualIntroKey = '';
  appState.pendingManualIntroTrackId = '';
  if (appState.currentIndex > 0) playTrackAt(appState.currentIndex - 1);
});

$('nextBtn')?.addEventListener('click', () => {
  advanceNextManual();
});

musicAudio.addEventListener('playing', () => {
  consecutiveMusicErrors = 0;
  syncBroadcastPlayIcons();
});

musicAudio.addEventListener('error', () => {
  if (!musicAudio.src || appState.currentIndex < 0) return;
  const mySeq = playSeq;
  consecutiveMusicErrors += 1;
  syncBroadcastPlayIcons();

  if (consecutiveMusicErrors > 5) {
    setStatus('STREAM INTERRUPTED');
    return;
  }

  setStatus('AUTO RECOVERY · NEXT TRACK');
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
  const cur = fmtTime(musicAudio.currentTime);
  const dur = fmtTime(musicAudio.duration);
  const pct = Math.min(100, Math.max(0, (musicAudio.currentTime / musicAudio.duration) * 100));

  if ($('curTime')) $('curTime').textContent = cur;
  if ($('durTime')) $('durTime').textContent = dur;
  if ($('bcMusicFill')) $('bcMusicFill').style.width = `${pct}%`;
  if ($('bcMusicTime')) $('bcMusicTime').textContent = `${cur} / ${dur}`;
  if ($('miniScrubFill')) $('miniScrubFill').style.width = `${pct}%`;
  syncWaveformUI();

  const remaining = musicAudio.duration - musicAudio.currentTime;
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
      syncBroadcastPlayIcons();
    }
    return;
  }

  if (appState.settings.autoDj === false) {
    if (!hasNext) {
      await maybeRefillQueue();
      hasNext = appState.currentIndex + 1 < appState.queue.length;
    }
    if (hasNext) playTrackAt(appState.currentIndex + 1);
    else syncBroadcastPlayIcons();
    return;
  }

  const nextTrack = hasNext ? appState.queue[appState.currentIndex + 1] : null;
  if (appState.transitioning) return;
  appState.transitioning = true;
  setStatus('DJ TRANSITION');
  if ($('onAirStatus')) $('onAirStatus').textContent = 'TUNING';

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
      if (data.messages) {
        const prevCount = appState.messages.length;
        appState.messages = data.messages;
        if (!appState.historyOpen && data.messages.length > prevCount) {
          appState.unreadHistoryCount += data.messages.length - prevCount;
        }
        renderMessages();
        updateHistoryBadges();
      }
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
    if (!isAnyVoicePlaying() && $('onAirStatus')) {
      $('onAirStatus').textContent = 'ON AIR';
    }
  }

  if (appState.currentIndex + 1 < appState.queue.length) {
    playTrackAt(appState.currentIndex + 1);
  } else {
    syncBroadcastPlayIcons();
  }
}

musicAudio.addEventListener('ended', handleTrackEnded);

musicAudio.addEventListener('loadedmetadata', () => {
  if (musicAudio.duration && Number.isFinite(musicAudio.duration) && $('durTime')) {
    $('durTime').textContent = fmtTime(musicAudio.duration);
  }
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
  const userAvatar = appState.user?.avatarUrl || '';
  const radioName = appState.settings.radioName || 'ChrisFM';

  for (const m of appState.messages) {
    if (m.role === 'dj' && !String(m.text || '').trim() && !(m.tracks && m.tracks.length)) {
      continue;
    }
    const row = document.createElement('div');
    row.className = `msg-row ${m.role}`;
    const time = m.ts ? new Date(m.ts).toTimeString().slice(0, 5) : '';

    let tracksHtml = '';
    if (m.tracks && m.tracks.length) {
      tracksHtml = `<div class="msg-tracks">${m.tracks
        .map((t, idx) => {
          const isCurrent = activeTrackId ? String(t.id) === activeTrackId : idx === 0;
          return `
          <div class="track-tile ${isCurrent ? 'active' : ''}" data-track-json='${escapeHtml(JSON.stringify(t))}'>
            <span class="tile-icon">${isCurrent ? '★' : '▶'}</span>
            <div class="tile-info">
              <div class="tile-name">${escapeHtml(t.name)}</div>
              <div class="tile-artist">${escapeHtml(t.artist)}</div>
            </div>
          </div>`;
        })
        .join('')}</div>`;
    }

    const msgSpoken = m.say || m.text || '';
    const isSpeakingThis =
      m.role === 'dj' &&
      isTtsPlaying() &&
      appState.activeBroadcast?.text === msgSpoken;
    const senderLabel = m.hostName ? `${m.hostName} · ${radioName}` : radioName;

    if (m.role === 'dj') {
      const partsJson = m.parts && m.parts.length ? escapeHtml(JSON.stringify(m.parts)) : '';
      row.innerHTML = `
        <img class="msg-avatar" src="${DJ_AVATAR_URI}" alt="${escapeHtml(senderLabel)}" />
        <div class="msg-col">
          <span class="msg-sender">${escapeHtml(senderLabel)}</span>
          <div class="msg-bubble">${escapeHtml(m.text)}</div>
          <div class="msg-actions">
            <span class="msg-ts">${time}</span>
            ${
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
                    ${isSpeakingThis ? '● PLAYING' : '▶ REPLAY'}
                   </button>`
                : ''
            }
          </div>
          ${tracksHtml}
        </div>`;
    } else {
      const avatarEl = userAvatar
        ? `<img class="msg-avatar" src="${escapeHtml(userAvatar)}" alt="${escapeHtml(userName)}" />`
        : `<div class="msg-avatar-fallback">${escapeHtml(userName.slice(0, 1).toUpperCase())}</div>`;
      row.innerHTML = `
        <div class="msg-col">
          <span class="msg-sender">${escapeHtml(userName)}</span>
          <div class="msg-bubble">${escapeHtml(m.text)}</div>
          <div class="msg-actions"><span class="msg-ts">${time}</span></div>
        </div>
        ${avatarEl}`;
    }
    container.appendChild(row);
  }

  container.querySelectorAll('.track-tile').forEach((tile) => {
    tile.addEventListener('click', () => {
      try {
        const track = JSON.parse(tile.dataset.trackJson);
        enqueueAndPlay([track], true);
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
          openOverlay: true,
        });
        return;
      }

      let ttsUrl = btn.dataset.tts;
      let voice = btn.dataset.voice;

      if (!ttsUrl) {
        setStatus('SYNTHESIZING VOICE');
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
        setStatus('ON AIR');
      }

      playDjVoice(ttsUrl, say, voice, {
        openOverlay: true,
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
      setStatus('CONTROL · NEXT');
      updateLiveTicker('已为你切到下一首');
    } else if (appState.queue.length) {
      setStatus('CONTROL · NEXT');
      updateLiveTicker('已是队列最后一首，正在为你续播...');
      handleTrackEnded();
    } else {
      setStatus('QUEUE EMPTY');
      updateLiveTicker('队列为空，点击「▶ 开播」启动电台');
    }
    return;
  }

  if (action === 'pause') {
    if (!musicAudio.paused) musicAudio.pause();
    syncBroadcastPlayIcons();
    setStatus('CONTROL · PAUSED');
    updateLiveTicker('已暂停音乐播放');
    return;
  }

  if (action === 'resume') {
    if (!musicAudio.src) {
      if (appState.queue.length) {
        playTrackAt(Math.max(0, appState.currentIndex));
        setStatus('CONTROL · PLAYING');
        updateLiveTicker('已开始播放');
      } else {
        startRadioStation();
      }
      return;
    }
    cancelVolumeRamp(musicAudio);
    musicAudio.volume = isAnyVoicePlaying() ? getMusicDuckedVol() : getMusicTargetVol();
    musicAudio.play().then(syncBroadcastPlayIcons).catch(() => {});
    setStatus('CONTROL · RESUMED');
    updateLiveTicker('已恢复播放');
    return;
  }

  if (action === 'volume') {
    let delta = Number(control.delta);
    if (!Number.isFinite(delta) || delta === 0) delta = 10;
    if (Math.abs(delta) <= 1) delta = Math.round(delta * 100);
    const current = clampPct(appState.settings.musicVolume, 80);
    const nextVol = clampPct(current + delta, current);
    applyMusicVolume(nextVol, { persist: true });
    setStatus(`CONTROL · VOL ${nextVol}%`);
    updateLiveTicker(`音乐音量已调至 ${nextVol}%`);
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
      setStatus('CALL-IN · LISTENER');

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
  const btn = $('startStationBtn');
  appState.startingStation = true;
  appState.started = true;

  if (btn) {
    btn.disabled = true;
    btn.textContent = '调频中...';
  }
  setStatus('正在调频开播...');
  if ($('onAirStatus')) $('onAirStatus').textContent = 'TUNING...';
  updateLiveTicker('正在为你调频、接入天气与策展曲目...');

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
      const prevLen = appState.messages.length;
      appState.messages = data.messages;
      if (!appState.historyOpen && data.messages.length > prevLen) {
        appState.unreadHistoryCount += data.messages.length - prevLen;
      }
      updateHistoryBadges();
    }

    const dj = data.dj;
    const tracks = data.tracks?.length ? data.tracks : dj?.tracks || [];
    if (tracks.length) {
      enqueueAndPlay(tracks, true);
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
        openOverlay: !auto && !appState.isMini,
      });
    }

    setStatus('ON AIR · LIVE');
  } catch (err) {
    setStatus('START ERROR');
    updateLiveTicker(`开播失败：${err.message}`);
  } finally {
    appState.startingStation = false;
    if (btn) {
      btn.disabled = false;
      btn.textContent = appState.queue.length ? '↻ 换台' : '▶ 开播';
    }
    if (!isAnyVoicePlaying() && $('onAirStatus')) {
      $('onAirStatus').textContent = 'ON AIR';
    }
  }
}

$('startStationBtn')?.addEventListener('click', () => startRadioStation({ auto: false }));

async function sendChat(text) {
  const clean = (text || '').trim();
  if (!clean) return;
  const input = $('chatInput');
  const btn = $('sendBtn');
  if (input) {
    input.value = '';
    input.disabled = true;
  }
  if (btn) btn.disabled = true;

  // FM Hotline Connect Chime + Smooth Music Duck
  playCallInChime();
  duckMusicSmooth();

  appState.messages.push({ role: 'user', text: clean, ts: Date.now() });
  renderMessages();
  updateHistoryBadges();
  setStatus('HOTLINE · TUNING');
  if ($('onAirStatus')) $('onAirStatus').textContent = 'TUNING...';
  updateLiveTicker(`热线已接通：「${clean}」`);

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
        openOverlay: !appState.isMini,
      });
    } else {
      restoreMusicSmooth();
    }
    setStatus('CONNECTED');
  } catch (err) {
    stopCallerAudio();
    restoreMusicSmooth();
    appState.messages.push({ role: 'dj', text: `刚刚信号断了一下：${err.message}`, ts: Date.now() });
    renderMessages();
    updateLiveTicker(`信号波动：${err.message}`);
    setStatus('ERROR');
  } finally {
    if (!isAnyVoicePlaying() && $('onAirStatus')) {
      $('onAirStatus').textContent = 'ON AIR';
    }
    if (input) {
      input.disabled = false;
      input.focus();
    }
    if (btn) btn.disabled = false;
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

$('authBtn')?.addEventListener('click', () => {
  if (appState.user) {
    openProfileModal('console');
  } else {
    startQrLogin();
  }
});

$('refreshQrBtn')?.addEventListener('click', startQrLogin);

// --- Library Sync & Distill ---
async function syncLibrary() {
  const btn = $('syncLibBtn');
  const obBtn = $('obSyncLibBtn');
  if (btn) btn.disabled = true;
  if (obBtn) obBtn.disabled = true;
  setStatus('SYNCING LIBRARY');
  try {
    const res = await fetch('/api/library/sync', { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '同步失败');
    await loadState({ bootAutoStart: false });
    refreshOnboardingLibraryUI();
    setStatus(`SYNCED · ${data.songCount} TRACKS`);
  } catch {
    setStatus('SYNC ERROR');
  } finally {
    if (btn) btn.disabled = false;
    if (obBtn) obBtn.disabled = false;
  }
}

async function distillTaste() {
  const btn = $('distillBtn');
  if (btn) {
    btn.disabled = true;
    btn.textContent = '蒸馏中...';
  }
  setStatus('DISTILLING TASTE');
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
    setStatus(songCount ? `DISTILLED · ${songCount} TRACKS` : 'TASTE UPDATED');
  } catch (err) {
    setStatus('DISTILL ERROR');
    alert(`蒸馏失败：${err.message}`);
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
  if ($('profileOwnerLine')) $('profileOwnerLine').textContent = `${nick} 的私人 DJ，会打碟的 taste.md 🎧`;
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

    for (const p of pts) {
      const rx = p.x * cosA - p.z * sinA;
      const rz = p.x * sinA + p.z * cosA;
      const ry = p.y * cosT - rz * sinT;
      const fz = p.y * sinT + rz * cosT;
      const alpha = Math.max(0.04, (fz + 1) * 0.24);
      const radius = 1.0 + (fz + 1) * 0.55;
      ctx.fillStyle = `rgba(86, 207, 176, ${alpha.toFixed(2)})`;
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
    setStatus('AUDITION STOPPED');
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
  const hostObj = resolveHostById(hostId);
  setStatus(`AUDITION · ${target === '__custom__' ? 'CUSTOM' : hostObj?.shortLabel || hostId}`);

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
      setStatus('ON AIR');
    };
    previewAudio.onerror = () => {
      if (reqSeq !== previewRequestSeq) return;
      stopVoicePreview({ restoreMusic: true });
      setStatus('PREVIEW ERROR');
    };

    duckMusicSmooth();
    await previewAudio.play();
    if (reqSeq !== previewRequestSeq) return;

    appState.previewState = { target, loading: false, playing: true };
    updatePreviewButtonsUI();
  } catch {
    if (reqSeq !== previewRequestSeq) return;
    stopVoicePreview({ restoreMusic: true });
    setStatus('PREVIEW ERROR');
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
        <span class="persona-pin-tag">${isAuto ? '● AUTO ROTATION' : '点击切回轮班'}</span>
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
    label: '音乐品味档案（taste.md · 可直接微调）',
    placeholder: '扫码登录并点击「蒸馏品味」，AI 会自动分析你的网易云红心与歌单生成品味档案。',
  },
  routines: {
    label: '作息节律档案（routines.md · 分时段选曲与播报节奏）',
    placeholder: '定义清晨 / 专注 / 午后 / 通勤 / 夜晚 / 深夜的音乐偏好与电台氛围。',
  },
  moodRules: {
    label: '情绪规则档案（mood-rules.md · 情绪与场景映射规则）',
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
      setStatus(nextPinned ? `PINNED · ${resolveHostById(nextPinned)?.shortLabel || nextPinned}` : 'HOST · AUTO ROTATION');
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
    setStatus('ENTER CUSTOM SPEAKER ID');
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
    buttonEl.textContent = '获取中...';
  }
  setStatus(`WEATHER · ${cleanCity}`);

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
    setStatus('WEATHER UPDATED');
    return data;
  } catch (err) {
    if (statusEl) statusEl.textContent = `获取失败：${err.message}`;
    setStatus('WEATHER ERROR');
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
  syncWeatherFx();
  scheduleSettingsPersist({ weatherFxOverride: val });
});

$('weatherFxToggle')?.addEventListener('change', () => {
  const enabled = $('weatherFxToggle').checked;
  appState.settings.weatherFxEnabled = enabled;
  syncWeatherFx();
  scheduleSettingsPersist({ weatherFxEnabled: enabled });
});

function switchProfileTab(tab) {
  const isProfile = tab === 'profile';
  document.querySelectorAll('[data-profile-tab]').forEach((b) => {
    b.classList.toggle('active', b.dataset.profileTab === tab);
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
    $('weatherFxOverrideSelect').value = appState.settings.weatherFxOverride || 'auto';
  }

  if ($('autoPlayOnStartToggle')) $('autoPlayOnStartToggle').checked = appState.settings.autoPlayOnStart !== false;
  if ($('autoDjToggle')) $('autoDjToggle').checked = appState.settings.autoDj !== false;
  if ($('ttsToggle')) $('ttsToggle').checked = appState.settings.ttsEnabled !== false;
  if ($('callerVoiceToggle')) $('callerVoiceToggle').checked = Boolean(appState.settings.callerVoiceEnabled);
  if ($('weatherFxToggle')) $('weatherFxToggle').checked = appState.settings.weatherFxEnabled !== false;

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

  openModal('profileModal');
  switchProfileTab(defaultTab);
  if (focusId && $(focusId)) {
    setTimeout(() => $(focusId)?.focus(), 60);
  }
}

document.querySelectorAll('[data-profile-tab]').forEach((btn) => {
  btn.addEventListener('click', () => switchProfileTab(btn.dataset.profileTab));
});

$('openProfileBtn')?.addEventListener('click', () => openProfileModal('profile'));
$('activeHostBadge')?.addEventListener('click', () => openProfileModal('console'));
$('weatherStrip')?.addEventListener('click', () => openProfileModal('console', { focusId: 'cityInput' }));
$('quickConsoleBtn')?.addEventListener('click', () => openProfileModal('console'));
$('goConsoleBtn')?.addEventListener('click', () => switchProfileTab('console'));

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
  const weatherFxEnabled = $('weatherFxToggle')?.checked !== false;
  const weatherFxOverride = $('weatherFxOverrideSelect')?.value || 'auto';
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
    weatherFxEnabled,
    weatherFxOverride,
    musicVolume,
    djVolume,
    customSpeaker,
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
  setStatus('SETTINGS SAVED');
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
  const icon = WEATHER_ICON_MAP[weather.fxKind] || '◌';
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
    <div>LISTENER : ${escapeHtml(callName)}</div>
    <div>LOCATION : ${escapeHtml(city)} (${escapeHtml(weatherTxt)})</div>
    <div>CHANNEL  : ${escapeHtml(langTxt)}</div>
    <div>ON DUTY  : ${escapeHtml(hostTxt)}</div>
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
    setStatus('ONBOARDING ERROR');
    alert(`初始化失败：${err.message}`);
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
  if ($('planDateLabel')) $('planDateLabel').textContent = `${plan.date} · ${plan.slots.length} SLOTS`;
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
              <div class="track-tile" data-plan-track='${escapeHtml(JSON.stringify(t))}'>
                <span class="tile-icon">▶</span>
                <div class="tile-info">
                  <div class="tile-name">${escapeHtml(t.name)}</div>
                  <div class="tile-artist">${escapeHtml(t.artist)}${t.reason ? ' · ' + escapeHtml(t.reason) : ''}</div>
                </div>
              </div>`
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
        enqueueAndPlay([track], true);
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
    btn.textContent = '策展中...';
  }
  setStatus('CURATING PLAN');
  try {
    const res = await fetch('/api/plan/generate', { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '生成失败');
    appState.plan = data.plan;
    renderPlan();
    if (data.plan?.greeting) {
      playDjVoice(data.plan.ttsUrl, data.plan.greeting, '今日策展开场', {
        openOverlay: true,
        segmentTitle: '今日电台节目单',
        segmentType: 'station_id',
      });
    }
    setStatus('PLAN READY');
  } catch (err) {
    setStatus('PLAN ERROR');
    alert(`策展失败：${err.message}`);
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
        setStatus(pinned ? 'PINNED ON TOP' : 'UNPINNED');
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
  if ($('headerDjAvatar')) $('headerDjAvatar').src = DJ_AVATAR_URI;
  if ($('bcAvatar')) $('bcAvatar').src = DJ_AVATAR_URI;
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
    applyTheme(appState.settings.theme || 'dark');
    applyMusicVolume(appState.settings.musicVolume ?? 80, { persist: false });
    applyDjVolume(appState.settings.djVolume ?? 92, { persist: false });
    renderAllWordmarks();
    renderWeatherStrip();
    syncWeatherFx();

    if (moodPad && appState.settings.moodCoord) {
      const mx = Number(appState.settings.moodCoord.x) || 0;
      const my = Number(appState.settings.moodCoord.y) || 0;
      appState.lastCommittedMoodKey = `${mx},${my}`;
      moodPad.setCoord(mx, my, { silent: true });
      handleMoodPreview(moodPad.getMood());
    }
    syncHardwareWidgets();

    if ($('footerLeft')) $('footerLeft').textContent = `${radioName.toUpperCase()} · NETEASE`;
    document.title = `${radioName} · 私人 AI 网易云电台`;

    if (appState.user) {
      if ($('authBtnText')) $('authBtnText').textContent = appState.user.nickname;
      $('authDot')?.classList.remove('hidden');
      $('logoutBtn')?.classList.remove('hidden');
      if ($('systemStrip')) {
        $('systemStrip').textContent = `Connected to ${radioName} · ${appState.user.nickname}（${appState.stats.songs} 首歌）`;
      }
      if ($('modalLibSummary')) {
        $('modalLibSummary').textContent = `当前账号：${appState.user.nickname}（${appState.stats.playlists} 个歌单 / ${appState.stats.songs} 首歌）`;
      }
    } else {
      if ($('authBtnText')) $('authBtnText').textContent = 'LOGIN';
      $('authDot')?.classList.add('hidden');
      $('logoutBtn')?.classList.add('hidden');
      if ($('systemStrip')) $('systemStrip').textContent = `Connected to ${radioName} · 未登录网易云`;
      if ($('modalLibSummary')) {
        $('modalLibSummary').textContent = '尚未登录网易云音乐，点击右上角「LOGIN」同步歌单';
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

    // First-launch onboarding OR auto-start on enter
    if (bootAutoStart) {
      if (!appState.settings.onboarded) {
        openOnboardingWizard();
      } else if (appState.settings.autoPlayOnStart !== false && !appState.started) {
        startRadioStation({ auto: true });
      }
    }
  } catch {
    setStatus('OFFLINE · RETRYING');
  }
}

initDesktopBridge();
initAvatars();
setHistoryOpen(false);
connectEvents();
loadState({ bootAutoStart: true });
