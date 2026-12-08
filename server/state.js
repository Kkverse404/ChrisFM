const fs = require('fs');
const path = require('path');
const hosts = require('./hosts');

const DATA_DIR = process.env.CHRISFM_DATA_DIR
  ? path.resolve(process.env.CHRISFM_DATA_DIR)
  : path.join(__dirname, '..', 'data');
const TTS_DIR = path.join(DATA_DIR, 'tts');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(TTS_DIR, { recursive: true });

const FILES = {
  cookie: path.join(DATA_DIR, 'netease_cookie.txt'),
  user: path.join(DATA_DIR, 'user.json'),
  playlists: path.join(DATA_DIR, 'playlists.json'),
  songs: path.join(DATA_DIR, 'songs.json'),
  taste: path.join(DATA_DIR, 'taste.md'),
  routines: path.join(DATA_DIR, 'routines.md'),
  moodRules: path.join(DATA_DIR, 'mood-rules.md'),
  moodQuads: path.join(DATA_DIR, 'mood-quads.json'),
  plan: path.join(DATA_DIR, 'plan.json'),
  messages: path.join(DATA_DIR, 'messages.json'),
  settings: path.join(DATA_DIR, 'settings.json'),
  plays: path.join(DATA_DIR, 'plays.json'),
  playStats: path.join(DATA_DIR, 'play-stats.json'),
  discoveryDaily: path.join(DATA_DIR, 'discovery-daily.json'),
  artistBios: path.join(DATA_DIR, 'artist-bios.json'),
};

const PLAY_HISTORY_LIMIT = 500;
const VALID_DISCOVERY_MODES = new Set(['library_only', 'balanced', 'explore']);

const VALID_WEATHER_FX = new Set([
  'auto',
  'clear_day',
  'clear_night',
  'cloudy',
  'rain',
  'storm',
  'snow',
  'sleet',
  'fog',
  'wind',
  'off',
]);

const VALID_HERO_LAYOUTS = new Set(['split', 'center']);

const DEFAULT_SETTINGS = {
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
  showLyricTranslation: false,
  musicVolume: 80,
  djVolume: 92,
  customSpeaker: '',
  theme: 'dark',
  moodCoord: { x: 0, y: 0 },
  discoveryMode: 'balanced',
  autoDriftEnabled: true,
  exitOnClose: false,
  closeToTrayTipShown: false,
};

const DEFAULT_ROUTINES = `# 作息节律

- 07:00–09:30 清晨唤醒：克制松弛、带空气感的独立流行、民谣或轻爵士，不吵闹。
- 09:30–12:30 上午专注：低干扰、脉动稳定的器乐、电子氛围、后摇或轻节奏曲目，帮助进入心流。
- 12:30–14:00 午间小憩：柔和、温暖、呼吸感强的慢拍或原声人声，让耳朵放松。
- 14:00–18:00 午后推进：略带律动感的 City Pop、独立摇滚、R&B 或复古流行，提神而不焦躁。
- 18:00–21:30 傍晚归途 / 夜驾：适合落日与车灯的公路感旋律、华语金曲、流畅律动与轻微情绪释放。
- 21:30 之后 深夜独处：微醺、贴耳、克制深沉的爵士、慢歌、独立抒情或器乐，留足呼吸与留白。
`;

const DEFAULT_MOOD_RULES = `# 情绪规则

- 累了 / 放空 → 降低鼓点存在感，切换到温润慢拍、原声吉他、轻爵士或治愈系低饱和度曲目。
- 专注 / 写代码 / 工作 → 优先器乐、氛围电子、后摇、轻节拍纯音乐，避免抢戏的高密度人声。
- 振奋 / 提神 / 呐喊 → 拉高律动与吉他/鼓点张力，切入独立摇滚、说唱或有力量的高潮段落。
- 微醺 / 小酌 / 深夜 → 选择带暖色调低频、慵懒人声、合成器雾气或蓝调爵士质感的夜色曲目。
- 开车 / 夜驾 / 在路上 → 优先推进感强、视野开阔的 Synthwave、City Pop、公路摇滚与流畅中速节拍。
- 下雨 / 阴天 / 怀旧 → 倾向带有空间混响、钢琴、木吉他与年代记忆感的经典曲目。
`;

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}

function readText(file, fallback = '') {
  if (!fs.existsSync(file)) return fallback;
  return fs.readFileSync(file, 'utf8');
}

function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, String(text ?? ''), 'utf8');
}

function clampVolume(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(100, Math.round(num)));
}

function normalizeCoord(value) {
  if (value === undefined || value === null || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function normalizeMoodCoord(raw) {
  if (!raw || typeof raw !== 'object') return { x: 0, y: 0 };
  const rx = Number(raw.x);
  const ry = Number(raw.y);
  const x = Number.isFinite(rx) ? Math.max(-1, Math.min(1, Math.round(rx * 100) / 100)) : 0;
  const y = Number.isFinite(ry) ? Math.max(-1, Math.min(1, Math.round(ry * 100) / 100)) : 0;
  return { x, y };
}

function normalizeSettings(raw = {}) {
  const radioName =
    typeof raw.radioName === 'string' && raw.radioName.trim()
      ? raw.radioName.trim()
      : DEFAULT_SETTINGS.radioName;

  const mappedPersona =
    typeof raw.persona === 'string' && raw.persona.trim()
      ? hosts.mapLegacyPersona(raw.persona.trim()) || DEFAULT_SETTINGS.persona
      : DEFAULT_SETTINGS.persona;

  const mappedPinned =
    typeof raw.pinnedHost === 'string' && raw.pinnedHost.trim()
      ? hosts.mapLegacyPersona(raw.pinnedHost.trim())
      : '';

  let djLanguage = DEFAULT_SETTINGS.djLanguage;
  if (raw.djLanguage !== undefined && raw.djLanguage !== null && raw.djLanguage !== '') {
    djLanguage = hosts.normalizeLanguage(raw.djLanguage);
  } else if (raw.persona && hosts.HOSTS[mappedPersona]) {
    djLanguage = hosts.HOSTS[mappedPersona].language;
  }

  const customSpeaker =
    typeof raw.customSpeaker === 'string'
      ? raw.customSpeaker.trim()
      : DEFAULT_SETTINGS.customSpeaker;

  const city = typeof raw.city === 'string' ? raw.city.trim() : DEFAULT_SETTINGS.city;
  const userCallName =
    typeof raw.userCallName === 'string' ? raw.userCallName.trim() : DEFAULT_SETTINGS.userCallName;

  const fxRaw = typeof raw.weatherFxOverride === 'string' ? raw.weatherFxOverride.trim().toLowerCase() : 'auto';
  const weatherFxOverride = VALID_WEATHER_FX.has(fxRaw) ? fxRaw : DEFAULT_SETTINGS.weatherFxOverride;

  const heroLayoutRaw =
    typeof raw.heroLayout === 'string' ? raw.heroLayout.trim().toLowerCase() : DEFAULT_SETTINGS.heroLayout;
  const heroLayout = VALID_HERO_LAYOUTS.has(heroLayoutRaw) ? heroLayoutRaw : DEFAULT_SETTINGS.heroLayout;

  const discoveryRaw =
    typeof raw.discoveryMode === 'string' ? raw.discoveryMode.trim().toLowerCase() : DEFAULT_SETTINGS.discoveryMode;
  const discoveryMode = VALID_DISCOVERY_MODES.has(discoveryRaw)
    ? discoveryRaw
    : DEFAULT_SETTINGS.discoveryMode;

  const rawWeatherIntensity =
    raw.weatherIntensity !== undefined && raw.weatherIntensity !== null && raw.weatherIntensity !== ''
      ? Number(raw.weatherIntensity)
      : NaN;
  const weatherIntensity = Number.isFinite(rawWeatherIntensity)
    ? Math.max(1, Math.min(3, Math.round(rawWeatherIntensity)))
    : DEFAULT_SETTINGS.weatherIntensity;

  return {
    radioName,
    djLanguage,
    pinnedHost: mappedPinned,
    persona: mappedPersona,
    city,
    lat: normalizeCoord(raw.lat),
    lon: normalizeCoord(raw.lon),
    userCallName,
    onboarded: raw.onboarded !== undefined ? Boolean(raw.onboarded) : DEFAULT_SETTINGS.onboarded,
    autoPlayOnStart:
      raw.autoPlayOnStart !== undefined
        ? Boolean(raw.autoPlayOnStart)
        : DEFAULT_SETTINGS.autoPlayOnStart,
    ttsEnabled: raw.ttsEnabled !== undefined ? Boolean(raw.ttsEnabled) : DEFAULT_SETTINGS.ttsEnabled,
    autoDj: raw.autoDj !== undefined ? Boolean(raw.autoDj) : DEFAULT_SETTINGS.autoDj,
    callerVoiceEnabled:
      raw.callerVoiceEnabled !== undefined
        ? Boolean(raw.callerVoiceEnabled)
        : DEFAULT_SETTINGS.callerVoiceEnabled,
    weatherFxEnabled:
      raw.weatherFxEnabled !== undefined
        ? Boolean(raw.weatherFxEnabled)
        : DEFAULT_SETTINGS.weatherFxEnabled,
    weatherFxOverride,
    weatherIntensity,
    heroLayout,
    showLyricTranslation:
      raw.showLyricTranslation !== undefined
        ? Boolean(raw.showLyricTranslation)
        : DEFAULT_SETTINGS.showLyricTranslation,
    musicVolume: clampVolume(raw.musicVolume, DEFAULT_SETTINGS.musicVolume),
    djVolume: clampVolume(raw.djVolume, DEFAULT_SETTINGS.djVolume),
    customSpeaker,
    theme: raw.theme === 'light' ? 'light' : 'dark',
    moodCoord: normalizeMoodCoord(raw.moodCoord),
    discoveryMode,
    autoDriftEnabled:
      raw.autoDriftEnabled !== undefined
        ? Boolean(raw.autoDriftEnabled)
        : DEFAULT_SETTINGS.autoDriftEnabled,
    exitOnClose:
      raw.exitOnClose !== undefined ? Boolean(raw.exitOnClose) : DEFAULT_SETTINGS.exitOnClose,
    closeToTrayTipShown:
      raw.closeToTrayTipShown !== undefined
        ? Boolean(raw.closeToTrayTipShown)
        : DEFAULT_SETTINGS.closeToTrayTipShown,
  };
}

function bootstrapPlayStatsFromPlays(plays) {
  const tracks = {};
  for (const p of Array.isArray(plays) ? plays : []) {
    if (!p || p.id === undefined || p.id === null) continue;
    const idStr = String(p.id);
    const ts = Number(p.ts) || Date.now();
    if (!tracks[idStr]) {
      tracks[idStr] = { c: 1, t: ts };
    } else {
      tracks[idStr].c += 1;
      if (ts > tracks[idStr].t) tracks[idStr].t = ts;
    }
  }
  return { version: 1, tracks };
}

function getPlayStats() {
  if (fs.existsSync(FILES.playStats)) {
    const data = readJson(FILES.playStats, null);
    if (data && typeof data === 'object' && data.tracks && typeof data.tracks === 'object') {
      return { version: 1, tracks: data.tracks };
    }
  }
  const initial = bootstrapPlayStatsFromPlays(readJson(FILES.plays, []));
  writeJson(FILES.playStats, initial);
  return initial;
}

module.exports = {
  DATA_DIR,
  TTS_DIR,
  FILES,
  PLAY_HISTORY_LIMIT,
  VALID_DISCOVERY_MODES,
  DEFAULT_SETTINGS,
  DEFAULT_ROUTINES,
  DEFAULT_MOOD_RULES,
  normalizeSettings,

  getCookie: () => readText(FILES.cookie, '').trim(),
  setCookie: (c) => writeText(FILES.cookie, (c || '').trim()),
  clearAuth: () => {
    for (const f of [FILES.cookie, FILES.user]) {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }
  },

  getUser: () => readJson(FILES.user, null),
  setUser: (u) => writeJson(FILES.user, u),

  getPlaylists: () => readJson(FILES.playlists, []),
  setPlaylists: (p) => writeJson(FILES.playlists, p),

  getSongs: () => readJson(FILES.songs, []),
  setSongs: (s) => writeJson(FILES.songs, s),

  getTaste: () => readText(FILES.taste, ''),
  setTaste: (t) => writeText(FILES.taste, t),

  getRoutines: () => {
    if (!fs.existsSync(FILES.routines)) return DEFAULT_ROUTINES;
    return fs.readFileSync(FILES.routines, 'utf8');
  },
  setRoutines: (r) => writeText(FILES.routines, r),

  getMoodRules: () => {
    if (!fs.existsSync(FILES.moodRules)) return DEFAULT_MOOD_RULES;
    return fs.readFileSync(FILES.moodRules, 'utf8');
  },
  setMoodRules: (m) => writeText(FILES.moodRules, m),

  getMoodQuads: () => readJson(FILES.moodQuads, null),
  saveMoodQuads: (quads) => writeJson(FILES.moodQuads, quads),

  getPlan: () => readJson(FILES.plan, null),
  setPlan: (p) => writeJson(FILES.plan, p),

  getMessages: () => readJson(FILES.messages, []),
  appendMessage: (msg) => {
    const list = readJson(FILES.messages, []);
    list.push({ ...msg, ts: Date.now() });
    const trimmed = list.slice(-60);
    writeJson(FILES.messages, trimmed);
    return trimmed;
  },
  clearMessages: () => writeJson(FILES.messages, []),

  getPlays: () => readJson(FILES.plays, []),
  getPlayStats,
  recordPlay: (track) => {
    if (!track || track.id === undefined || track.id === null) return;
    const now = Number(track.ts) || Date.now();
    const stats = getPlayStats();
    const list = readJson(FILES.plays, []);
    list.push({ id: track.id, name: track.name, artist: track.artist, ts: now });
    writeJson(FILES.plays, list.slice(-PLAY_HISTORY_LIMIT));

    const idStr = String(track.id);
    const prev = stats.tracks[idStr];
    stats.tracks[idStr] = {
      c: (Number(prev?.c) || 0) + 1,
      t: Math.max(Number(prev?.t) || 0, now),
    };
    writeJson(FILES.playStats, stats);
  },

  getDiscoveryDaily: () => readJson(FILES.discoveryDaily, null),
  setDiscoveryDaily: (data) => writeJson(FILES.discoveryDaily, data),

  getArtistBios: () => readJson(FILES.artistBios, { version: 1, artists: {} }),
  setArtistBios: (data) => writeJson(FILES.artistBios, data),

  getSettings: () => {
    const raw = readJson(FILES.settings, {});
    return normalizeSettings(raw);
  },
  updateSettings: (patch) => {
    const cur = module.exports.getSettings();
    const next = normalizeSettings({ ...cur, ...(patch || {}) });
    writeJson(FILES.settings, next);
    return next;
  },
};
