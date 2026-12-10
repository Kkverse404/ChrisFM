const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const hosts = require('./hosts');

const DATA_DIR = process.env.CHRISFM_DATA_DIR
  ? path.resolve(process.env.CHRISFM_DATA_DIR)
  : path.join(__dirname, '..', 'data');
const TTS_DIR = path.join(DATA_DIR, 'tts');
const VOICE_ASSETS_DIR = path.join(DATA_DIR, 'voice_assets');
const VOICE_ASSETS_INDEX_FILE = path.join(DATA_DIR, 'voice-assets-index.json');
const VOICE_ASSETS_SUBDIRS = Object.freeze(['tracks', 'features', 'stingers']);

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(TTS_DIR, { recursive: true });
fs.mkdirSync(VOICE_ASSETS_DIR, { recursive: true });

function ensureVoiceAssetDir(bucket = '', baseDir = VOICE_ASSETS_DIR) {
  const root = baseDir ? path.resolve(baseDir) : VOICE_ASSETS_DIR;
  fs.mkdirSync(root, { recursive: true });
  if (!bucket) return root;
  const safeBucket = String(bucket).trim();
  if (!VOICE_ASSETS_SUBDIRS.includes(safeBucket)) {
    throw new Error(`Invalid voice asset bucket: ${safeBucket}`);
  }
  const subDir = path.join(root, safeBucket);
  fs.mkdirSync(subDir, { recursive: true });
  return subDir;
}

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
  trackTags: path.join(DATA_DIR, 'track-tags.json'),
  stations: path.join(DATA_DIR, 'stations.json'),
  enrichProgress: path.join(DATA_DIR, 'enrich-progress.json'),
  memory: path.join(DATA_DIR, 'memory.json'),
  blocklist: path.join(DATA_DIR, 'blocklist.json'),
  favorites: path.join(DATA_DIR, 'favorites.json'),
  voiceAssetsIndex: VOICE_ASSETS_INDEX_FILE,
};

const PLAY_HISTORY_LIMIT = 500;
const VALID_DISCOVERY_MODES = new Set(['library_only', 'balanced', 'explore']);
const VALID_ACCENT_COLORS = new Set(['vermilion', 'cobalt', 'titanium']);
const VALID_FONT_FAMILIES = new Set(['fusion', 'unifont', 'maple']);
const VALID_TALK_FREQUENCIES = new Set(['normal', 'less', 'silent']);

const VALID_WEATHER_FX = new Set([
  'auto',
  'clear',
  'clear_day',
  'clear_night',
  'cloudy',
  'rain',
  'storm',
  'snow',
  'sleet',
  'fog',
  'wind',
  'ocean_tide',
  'ocean_cross',
  'klein_ascii',
  'klein_silk',
  'klein_dual',
  'off',
]);

const VALID_HERO_LAYOUTS = new Set(['split', 'center']);

const DEFAULT_SETTINGS = {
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
  musicVolume: 80,
  djVolume: 92,
  customSpeaker: '',
  theme: 'dark',
  activeStationId: 'now',
  accentColor: 'vermilion',
  fontFamily: 'fusion',
  talkFrequency: 'normal',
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

const jsonCache = new Map();
const backedUpCorruptFiles = new Set();
let songsIndexRef = null;
let songsByIdMap = null;

function backupCorruptJsonFile(filePath, err) {
  const target = path.resolve(filePath);
  let fingerprint = target;
  try {
    const st = fs.statSync(target);
    fingerprint = `${target}:${st.mtimeMs}:${st.size}`;
  } catch {
    // file may no longer exist
  }

  let backupPath = '';
  if (!backedUpCorruptFiles.has(fingerprint)) {
    const nonce = crypto.randomBytes(3).toString('hex');
    backupPath = `${target}.corrupt-${Date.now()}-${nonce}`;
    try {
      fs.copyFileSync(target, backupPath);
      backedUpCorruptFiles.add(fingerprint);
    } catch (copyErr) {
      backupPath = '';
      console.warn(
        `[ChrisFM State] 备份损坏 JSON 文件失败 (${target}): ${copyErr?.message || copyErr}`
      );
    }
  }

  console.warn(
    `[ChrisFM State] 读取/解析 JSON 失败 (${target}): ${err?.message || err}${
      backupPath ? `；已保留损坏备份: ${backupPath}` : ''
    }`
  );
  return backupPath;
}

function readJson(file, fallback) {
  const target = path.resolve(file);
  let raw;
  try {
    raw = fs.readFileSync(target, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return fallback;
    backupCorruptJsonFile(target, err);
    return fallback;
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    backupCorruptJsonFile(target, err);
    return fallback;
  }
}

function readJsonCached(file, fallback) {
  const target = path.resolve(file);
  let stat;
  try {
    stat = fs.statSync(target);
  } catch (err) {
    jsonCache.delete(target);
    if (err && err.code === 'ENOENT') return fallback;
    backupCorruptJsonFile(target, err);
    return fallback;
  }
  const hit = jsonCache.get(target);
  if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) {
    return hit.value;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(target, 'utf8'));
    jsonCache.set(target, { mtimeMs: stat.mtimeMs, size: stat.size, value: parsed });
    return parsed;
  } catch (err) {
    jsonCache.delete(target);
    if (err && err.code === 'ENOENT') return fallback;
    backupCorruptJsonFile(target, err);
    return fallback;
  }
}

function invalidateJsonCache(file) {
  const target = path.resolve(file);
  jsonCache.delete(target);
  if (target === path.resolve(FILES.songs)) {
    songsIndexRef = null;
    songsByIdMap = null;
  }
}

let atomicWriteSeq = 0;

function writeFileAtomic(filePath, payload) {
  const target = path.resolve(filePath);
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true });
  atomicWriteSeq = (atomicWriteSeq + 1) % 1000000;
  const nonce = crypto.randomBytes(4).toString('hex');
  const tmpPath = path.join(dir, `.${path.basename(target)}.${process.pid}.${Date.now()}.${atomicWriteSeq}.${nonce}.tmp`);

  try {
    fs.writeFileSync(tmpPath, payload, 'utf8');
    let lastErr = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        fs.renameSync(tmpPath, target);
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
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Best-effort cleanup of temp file
    }
    throw err;
  }
}

function writeJsonAtomic(filePath, data) {
  const target = path.resolve(filePath);
  const payload = JSON.stringify(data, null, 2);
  writeFileAtomic(target, payload);
  invalidateJsonCache(target);
}

function writeJson(file, data) {
  writeJsonAtomic(file, data);
}

function readText(file, fallback = '') {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return fallback;
    console.warn(`[ChrisFM State] 读取文本失败 (${file}): ${err?.message || err}`);
    return fallback;
  }
}

function writeText(file, text) {
  writeFileAtomic(file, String(text ?? ''));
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

function clampVolume(value, fallback) {
  const num = toFiniteOrNull(value);
  if (num === null) return fallback;
  return Math.max(0, Math.min(100, Math.round(num)));
}

function normalizeCoord(value) {
  return toFiniteOrNull(value);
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

  const activeStationId =
    typeof raw.activeStationId === 'string' && raw.activeStationId.trim()
      ? raw.activeStationId.trim()
      : DEFAULT_SETTINGS.activeStationId;

  const accentRaw =
    typeof raw.accentColor === 'string' ? raw.accentColor.trim().toLowerCase() : DEFAULT_SETTINGS.accentColor;
  const accentColor = VALID_ACCENT_COLORS.has(accentRaw) ? accentRaw : DEFAULT_SETTINGS.accentColor;

  const fontRaw =
    typeof raw.fontFamily === 'string' ? raw.fontFamily.trim().toLowerCase() : DEFAULT_SETTINGS.fontFamily;
  const fontFamily = VALID_FONT_FAMILIES.has(fontRaw) ? fontRaw : DEFAULT_SETTINGS.fontFamily;

  const talkRaw =
    typeof raw.talkFrequency === 'string' ? raw.talkFrequency.trim().toLowerCase() : DEFAULT_SETTINGS.talkFrequency;
  const talkFrequency = VALID_TALK_FREQUENCIES.has(talkRaw) ? talkRaw : DEFAULT_SETTINGS.talkFrequency;

  const rawWeatherIntensity = toFiniteOrNull(raw.weatherIntensity);
  const weatherIntensity =
    rawWeatherIntensity !== null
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
    activeStationId,
    accentColor,
    fontFamily,
    talkFrequency,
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
    const parsedTs = toFiniteOrNull(p.ts);
    const ts = parsedTs !== null && parsedTs > 0 ? parsedTs : Date.now();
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
  VOICE_ASSETS_DIR,
  VOICE_ASSETS_INDEX_FILE,
  VOICE_ASSETS_SUBDIRS,
  ensureVoiceAssetDir,
  FILES,
  PLAY_HISTORY_LIMIT,
  VALID_DISCOVERY_MODES,
  VALID_ACCENT_COLORS,
  VALID_FONT_FAMILIES,
  VALID_TALK_FREQUENCIES,
  VALID_WEATHER_FX,
  DEFAULT_SETTINGS,
  DEFAULT_ROUTINES,
  DEFAULT_MOOD_RULES,
  writeJsonAtomic,
  readJson,
  readText,
  writeText,
  toFiniteOrNull,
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

  getPlaylists: () => {
    const list = readJsonCached(FILES.playlists, []);
    return Array.isArray(list) ? list.slice() : [];
  },
  setPlaylists: (p) => writeJson(FILES.playlists, p),

  getSongs: () => {
    const list = readJsonCached(FILES.songs, []);
    return Array.isArray(list) ? list.slice() : [];
  },
  findSongById: (id) => {
    if (id === undefined || id === null) return null;
    const raw = readJsonCached(FILES.songs, []);
    if (!Array.isArray(raw) || raw.length === 0) return null;
    if (songsIndexRef !== raw || !songsByIdMap) {
      const map = new Map();
      for (const s of raw) {
        if (s && s.id !== undefined && s.id !== null) {
          map.set(String(s.id), s);
        }
      }
      songsIndexRef = raw;
      songsByIdMap = map;
    }
    return songsByIdMap.get(String(id)) || null;
  },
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
    const parsedTs = toFiniteOrNull(track.ts);
    const now = parsedTs !== null && parsedTs > 0 ? parsedTs : Date.now();
    const stats = getPlayStats();
    const list = readJson(FILES.plays, []);
    list.push({ id: track.id, name: track.name, artist: track.artist, ts: now });
    writeJson(FILES.plays, list.slice(-PLAY_HISTORY_LIMIT));

    const idStr = String(track.id);
    const prev = stats.tracks[idStr];
    stats.tracks[idStr] = {
      c: (toFiniteOrNull(prev?.c) ?? 0) + 1,
      t: Math.max(toFiniteOrNull(prev?.t) ?? 0, now),
    };
    writeJson(FILES.playStats, stats);
  },

  getDiscoveryDaily: () => readJson(FILES.discoveryDaily, null),
  setDiscoveryDaily: (data) => writeJson(FILES.discoveryDaily, data),

  getArtistBios: () => readJson(FILES.artistBios, { version: 1, artists: {} }),
  setArtistBios: (data) => writeJson(FILES.artistBios, data),

  getTrackTags: () => {
    const raw = readJsonCached(FILES.trackTags, null);
    if (raw && typeof raw === 'object' && raw.tracks && typeof raw.tracks === 'object') {
      return { ...raw, version: toFiniteOrNull(raw.version) || 1, tracks: { ...raw.tracks } };
    }
    return { version: 1, tracks: {} };
  },
  saveTrackTags: (data) => writeJsonAtomic(FILES.trackTags, data),

  getStations: () => {
    const raw = readJsonCached(FILES.stations, null);
    if (!raw || typeof raw !== 'object') return null;
    return {
      ...raw,
      ...(Array.isArray(raw.stations)
        ? {
            stations: raw.stations.map((st) =>
              st && typeof st === 'object'
                ? {
                    ...st,
                    ...(Array.isArray(st.trackIds) ? { trackIds: st.trackIds.slice() } : {}),
                    ...(Array.isArray(st.topArtists) ? { topArtists: st.topArtists.slice() } : {}),
                  }
                : st
            ),
          }
        : {}),
    };
  },
  saveStations: (data) => writeJsonAtomic(FILES.stations, data),

  getEnrichProgress: () => {
    const raw = readJson(FILES.enrichProgress, null);
    if (raw && typeof raw === 'object') {
      return {
        ...raw,
        version: toFiniteOrNull(raw.version) || 1,
        status: typeof raw.status === 'string' ? raw.status : 'idle',
        total: toFiniteOrNull(raw.total) ?? 0,
        done: toFiniteOrNull(raw.done) ?? 0,
        failedIds: raw.failedIds && typeof raw.failedIds === 'object' ? raw.failedIds : {},
        updatedAt: toFiniteOrNull(raw.updatedAt) ?? 0,
      };
    }
    return { version: 1, status: 'idle', total: 0, done: 0, failedIds: {}, updatedAt: 0 };
  },
  saveEnrichProgress: (data) => writeJsonAtomic(FILES.enrichProgress, data),

  getMemory: () => {
    const raw = readJson(FILES.memory, null);
    if (raw && typeof raw === 'object' && Array.isArray(raw.items)) {
      return { version: toFiniteOrNull(raw.version) || 1, items: raw.items };
    }
    return { version: 1, items: [] };
  },
  saveMemory: (data) => writeJsonAtomic(FILES.memory, data),

  getBlocklist: () => {
    const raw = readJson(FILES.blocklist, null);
    if (raw && typeof raw === 'object') {
      return {
        version: toFiniteOrNull(raw.version) || 1,
        trackIds: Array.isArray(raw.trackIds) ? raw.trackIds : [],
        artists: Array.isArray(raw.artists) ? raw.artists : [],
      };
    }
    return { version: 1, trackIds: [], artists: [] };
  },
  saveBlocklist: (data) => writeJsonAtomic(FILES.blocklist, data),

  getFavorites: () => {
    const raw = readJson(FILES.favorites, []);
    return Array.isArray(raw) ? raw.slice(0, 200) : [];
  },
  saveFavorites: (list) => {
    const clean = Array.isArray(list) ? list.filter((t) => t && t.id != null).slice(0, 200) : [];
    writeJsonAtomic(FILES.favorites, clean);
    return clean;
  },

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
