/**
 * [INPUT]: 依赖 server/state.js 持久化、server/radio-engine.js SSE 广播、server/rotation.js 艺人分词、曲库 songs/playlists 与单曲档案 track-tags.json
 * [OUTPUT]: 提供 DEFAULT_STATIONS / PERSONAL_STATION_IDS / PERSONAL_FREQS / ALL_STATION_IDS / MAX_ROUTINE_DURATION_MS / TRASH_DJ_PLAYLIST_RE / isValidStationId / isValidStationName / isNonMusicSong / isCloudLongMix / normTitleArtistKey / getLikedSongs / getUserCuratedPool / getDistillationPool / pickColdStartTracks / distillLikedStations / slimStation / normalizeStationsData / getEffectiveStations / findStationById / describeStationForPrompt
 * [POS]: 1D 七站红心频点蒸馏与冷启动选曲唯一引擎（88.5 此刻 + 5 个纯红心 2 字低到高能量站 + 108.0 新声）
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

const state = require('./state');
const rotation = require('./rotation');

const NON_MUSIC_PLAYLIST_RE =
  /英语磨耳朵|英语演讲|(?<![A-Za-z])(?:BBC|TED)(?![A-Za-z])|听力|有声书|白噪音|助眠雨声/i;
const EXTRA_NON_MUSIC_RE = /播客|有声小说|相声|评书|脱口秀|英语学习|四六级|考研|新闻/i;
const TRASH_DJ_PLAYLIST_RE = /热门DJ|快手抖音|抖音车载|车载DJ|土嗨|社会摇/i;
const SPAM_ARTIST_RE =
  /(?:^dj[\u4e00-\u9fff]|[\u4e00-\u9fff]dj$|dj(?:舞曲|版|电音|重低音|嗨曲|串烧|慢摇|硬曲|神曲|合集|专场)|夜店(?:之王|女王|dj|舞曲|嗨曲|蹦迪)|夜店$|酒吧(?:蹦迪|开场|舞曲|嗨曲|dj)|车载(?:低音|重低音|dj|嗨曲|音乐|舞曲)|蹦迪(?:专用|神曲|舞曲|嗨曲)|劲爆(?:嗨曲|舞曲|dj|的士高)|的士高|越南鼓|ea7|180步频|马拉松跑频|广场舞|社会摇|慢摇|串烧|喊麦|土嗨|欧美佬|情歌王)/i;
const LIKED_PLAYLIST_NAME_RE =
  /喜欢的音乐$|^(我喜欢的音乐|红心歌单|红心|liked\s*songs?|my\s*favorites?|favorites?)$/i;
const UNKNOWN_ARTIST_RE = /^(未知歌手|unknown|various\s+artists|群星)$/i;

const MAX_ROUTINE_DURATION_MS = 12 * 60 * 1000;
const UNKNOWN_ARTIST_MAX_DURATION_MS = 8 * 60 * 1000;
const MIN_LIKED_ONLY_COUNT = 30;
const MIN_CLUSTER_TRACKS_LARGE = 15;
const LARGE_LIBRARY_THRESHOLD = 75;
const LARGE_POOL_BALANCE_THRESHOLD = 300;
const MIN_CLUSTER_TRACKS_XL = 48;
const MIN_CLUSTER_RATIO_XL = 0.08;

const PERSONAL_STATION_IDS = ['s1', 's2', 's3', 's4', 's5'];
const PERSONAL_FREQS = ['91.6', '94.8', '98.2', '101.6', '105.0'];
const ALL_STATION_IDS = ['now', ...PERSONAL_STATION_IDS, 'fresh'];
const VALID_STATION_ID_SET = new Set(ALL_STATION_IDS);

const BANNED_NAME_RE = /精选|合集|歌单|合辑|频道|电台|专场|榜单|热歌|推荐|混合|音乐|曲库|风$|类$|曲$|派$/;
const RESERVED_ANCHOR_NAMES = new Set(['此刻', '新声']);

const DEFAULT_PERSONAL_STATIONS = [
  {
    id: 's1',
    freq: '91.6',
    name: '静夜',
    kind: 'personal',
    energy: 0.22,
    strength: 0.82,
    clusterStyle: 'ambient_quiet',
    trackIds: [],
    trackCount: 0,
    topArtists: [],
    genres: ['氛围', '器乐'],
    sourceDesc: '静谧留白与低干扰深夜声场',
  },
  {
    id: 's2',
    freq: '94.8',
    name: '微醺',
    kind: 'personal',
    energy: 0.40,
    strength: 0.88,
    clusterStyle: 'jazz_soul',
    trackIds: [],
    trackCount: 0,
    topArtists: [],
    genres: ['爵士', '灵魂乐'],
    sourceDesc: '慵懒慢拍与温润人声质感',
  },
  {
    id: 's3',
    freq: '98.2',
    name: '律动',
    kind: 'personal',
    energy: 0.58,
    strength: 0.86,
    clusterStyle: 'retro_groove',
    trackIds: [],
    trackCount: 0,
    topArtists: [],
    genres: ['复古流行', '放克'],
    sourceDesc: '明快节拍与都会行进律动',
  },
  {
    id: 's4',
    freq: '101.6',
    name: '现场',
    kind: 'personal',
    energy: 0.76,
    strength: 0.84,
    clusterStyle: 'indie_live',
    trackIds: [],
    trackCount: 0,
    topArtists: [],
    genres: ['独立摇滚', '另类'],
    sourceDesc: '吉他声浪与乐队现场颗粒感',
  },
  {
    id: 's5',
    freq: '105.0',
    name: '呐喊',
    kind: 'personal',
    energy: 0.92,
    strength: 0.82,
    clusterStyle: 'raw_rock',
    trackIds: [],
    trackCount: 0,
    topArtists: [],
    genres: ['摇滚', '朋克'],
    sourceDesc: '高张力失真与情绪释放出口',
  },
];

function makeNowAnchor({ likedCount = 0, poolCount = 0, topArtists = [] } = {}) {
  const countNum = likedCount || poolCount;
  const sourceDesc =
    countNum > 0
      ? `红心 ${countNum} 首全库混合 · 顺应时段与实时天气`
      : '红心全库混合 · 顺应时段与实时天气';
  return {
    id: 'now',
    freq: '88.5',
    name: '此刻',
    kind: 'now',
    energy: 0.45,
    strength: 0.94,
    clusterStyle: 'balanced',
    trackIds: [],
    trackCount: countNum,
    topArtists: topArtists.slice(0, 4),
    genres: [],
    sourceDesc,
  };
}

function makeFreshAnchor() {
  return {
    id: 'fresh',
    freq: '108.0',
    name: '新声',
    kind: 'fresh',
    energy: 0.56,
    strength: 0.80,
    clusterStyle: 'discovery',
    trackIds: [],
    trackCount: 0,
    topArtists: [],
    genres: [],
    sourceDesc: '100% 歌单外全新发现 · 严格排除已收藏与已播曲目',
  };
}

const DEFAULT_STATIONS = [
  makeNowAnchor(),
  ...DEFAULT_PERSONAL_STATIONS.map((s) => ({ ...s, trackIds: [], topArtists: [], genres: [...s.genres] })),
  makeFreshAnchor(),
];

const STYLE_NAME_CANDIDATES = {
  classical_piano: ['琴声', '留白', '静夜', '清流', '素描', '深林'],
  ambient_quiet: ['留白', '静夜', '独处', '漂浮', '雾境', '深潜'],
  acoustic_folk: ['木弦', '微风', '独处', '素描', '晴午', '散步'],
  jazz_soul: ['微醺', '蓝调', '夜色', '慢拍', '丝绒', '微光'],
  mellow_indie: ['独处', '微醺', '潮汐', '夜雨', '松弛', '微光'],
  retro_groove: ['霓虹', '复古', '漫游', '夜驾', '流光', '摇摆'],
  electronic_pulse: ['脉冲', '霓虹', '电流', '夜航', '失重', '跃动'],
  hiphop_rhythm: ['律动', '节拍', '街头', '鼓点', '脉搏', '切分'],
  indie_live: ['现场', '音墙', '炙热', '浪潮', '吉他', '回响'],
  raw_rock: ['呐喊', '音墙', '失真', '燃点', '雷鸣', '炽烈'],
};

const SLOT_DEFAULT_NAMES = ['静夜', '微醺', '律动', '现场', '呐喊'];
const EXTRA_FALLBACK_NAMES = [
  '独处',
  '留白',
  '慢拍',
  '夜色',
  '木弦',
  '霓虹',
  '脉冲',
  '节拍',
  '音墙',
  '炙热',
  '失真',
  '微光',
  '潮汐',
  '夜航',
  '燃点',
];

const STYLE_AXES = [
  {
    key: 'acoustic_ambient',
    style: 'ambient_quiet',
    energyPrior: 0.20,
    re: /古典|纯音乐|器乐|钢琴|民谣|木吉他|原声|氛围|轻音乐|新世纪|睡眠|冥想|治愈|安静|极简|弦乐|后摇|\b(classical|piano|instrumental|ambient|folk|acoustic|minimal|sleep|meditation|healing|new\s*age|soundtrack|score|nocturne|sonata|prelude|cello|violin|chamber)\b/i,
  },
  {
    key: 'mellow_soul_jazz',
    style: 'jazz_soul',
    energyPrior: 0.36,
    re: /爵士|蓝调|灵魂|节奏布鲁斯|慵懒|微醺|梦幻|迷幻|卧室|低保真|慢拍|舒缓|抒情|浪漫|深夜|夜色|雨|\b(jazz|blues|soul|neo[- ]?soul|r&b|rnb|bossa|lounge|dream\s*pop|dreampop|shoegaze|bedroom|lo-?fi|lofi|chill|downtempo|trip[- ]?hop|ballad|slow|mellow|tipsy|midnight)\b/i,
  },
  {
    key: 'pop_retro_groove',
    style: 'retro_groove',
    energyPrior: 0.54,
    re: /城市流行|都会流行|都市流行|复古流行|复古|迪斯科|放克|合成器流行|日本流行|流行|日系|韩流|港风|粤语|华语流行|都市|律动|兜风|夜驾|轻快|\b(city\s*pop|citypop|retro|disco|funk|synthpop|synthwave|retrowave|vaporwave|pop|j-?pop|k-?pop|c-?pop|mandopop|cantopop|groove|boogie|nu[- ]?disco|drive|cruise|upbeat)\b/i,
  },
  {
    key: 'hiphop_rap_urban',
    style: 'hiphop_rhythm',
    energyPrior: 0.66,
    re: /说唱|嘻哈|中文说唱|旋律说唱|爵士嘻哈|爵士说唱|低保真嘻哈|弛放嘻哈|陷阱|街头|节奏|地下说唱|\b(hip[- ]?hop|hiphop|rap|trap|drill|boom\s*bap|jazz\s*rap|cloud\s*rap|grime|urban|cypher|freestyle|mc)\b/i,
  },
  {
    key: 'electronic_dance',
    style: 'electronic_pulse',
    energyPrior: 0.72,
    re: /电子|电音|舞曲|浩室|科技舞曲|迷幻电子|鼓打贝斯|氛围电子|俱乐部|\b(electronic|electronica|edm|house|deep\s*house|techno|trance|drum\s*&?\s*bass|dnb|dubstep|idm|electro|club|dance|breakbeat|uk\s*garage|synth|remix)\b/i,
  },
  {
    key: 'indie_alt_band',
    style: 'indie_live',
    energyPrior: 0.74,
    re: /独立|独立摇滚|另类|另类摇滚|另类流行|独立流行|软摇滚|新迷幻|英伦摇滚|车库|数摇|乐队|现场|华语独立|台湾独立|流行摇滚|动漫摇滚|\b(indie|indie\s*rock|indie\s*pop|alternative|alt[- ]?rock|alt[- ]?pop|soft\s*rock|midwest\s*emo|britpop|garage|math\s*rock|band|live|pop\s*rock|j-?rock|anime|post[- ]?rock)\b/i,
  },
  {
    key: 'heavy_punk_raw',
    style: 'raw_rock',
    energyPrior: 0.90,
    re: /硬摇滚|车库摇滚|垃圾摇滚|情绪摇滚|重型摇滚|工业摇滚|噪音摇滚|哥特摇滚|朋克|后朋|重金属|金属|硬核|噪音|失真|工业|呐喊|宣泄|躁动|狂躁|\b(hard\s*rock|garage\s*rock|noise\s*rock|punk|post[- ]?punk|metal|heavy\s*metal|metalcore|nu[- ]?metal|hardcore|grunge|emo\s*rock|screamo|noise|distortion|industrial|thrash|progressive\s*metal|rage|raw)\b/i,
  },
];

const CLUSTER_HINT_MAP = {
  // Exact 10 buckets emitted by server/enrich.js
  ambient_classical: { energy: 0.18, axis: 0, style: 'classical_piano' },
  folk_acoustic: { energy: 0.32, axis: 0, style: 'acoustic_folk' },
  jazz_soul: { energy: 0.38, axis: 1, style: 'jazz_soul' },
  rnb_chill: { energy: 0.44, axis: 1, style: 'mellow_indie' },
  mandopop_ballad: { energy: 0.48, axis: 2, style: 'mellow_indie' },
  city_pop_retro: { energy: 0.64, axis: 2, style: 'retro_groove' },
  indie_rock: { energy: 0.70, axis: 5, style: 'indie_live' },
  electronic_groove: { energy: 0.76, axis: 4, style: 'electronic_pulse' },
  hiphop_rap: { energy: 0.78, axis: 3, style: 'hiphop_rhythm' },
  rock_punk_metal: { energy: 0.88, axis: 6, style: 'raw_rock' },
  // Fine-grained aliases
  classical: { energy: 0.16, axis: 0, style: 'classical_piano' },
  piano: { energy: 0.18, axis: 0, style: 'classical_piano' },
  ambient: { energy: 0.20, axis: 0, style: 'ambient_quiet' },
  instrumental: { energy: 0.24, axis: 0, style: 'ambient_quiet' },
  acoustic: { energy: 0.28, axis: 0, style: 'acoustic_folk' },
  folk: { energy: 0.30, axis: 0, style: 'acoustic_folk' },
  lofi: { energy: 0.32, axis: 1, style: 'mellow_indie' },
  jazz: { energy: 0.36, axis: 1, style: 'jazz_soul' },
  blues: { energy: 0.38, axis: 1, style: 'jazz_soul' },
  soul: { energy: 0.40, axis: 1, style: 'jazz_soul' },
  rnb: { energy: 0.42, axis: 1, style: 'jazz_soul' },
  dreampop: { energy: 0.34, axis: 1, style: 'mellow_indie' },
  shoegaze: { energy: 0.48, axis: 5, style: 'mellow_indie' },
  ballad: { energy: 0.34, axis: 1, style: 'mellow_indie' },
  citypop: { energy: 0.56, axis: 2, style: 'retro_groove' },
  funk: { energy: 0.62, axis: 2, style: 'retro_groove' },
  disco: { energy: 0.66, axis: 2, style: 'retro_groove' },
  pop: { energy: 0.54, axis: 2, style: 'retro_groove' },
  jpop: { energy: 0.60, axis: 2, style: 'retro_groove' },
  kpop: { energy: 0.64, axis: 2, style: 'retro_groove' },
  hiphop: { energy: 0.66, axis: 3, style: 'hiphop_rhythm' },
  rap: { energy: 0.70, axis: 3, style: 'hiphop_rhythm' },
  electronic: { energy: 0.72, axis: 4, style: 'electronic_pulse' },
  synthwave: { energy: 0.64, axis: 4, style: 'electronic_pulse' },
  indie: { energy: 0.52, axis: 5, style: 'mellow_indie' },
  indie_pop: { energy: 0.50, axis: 5, style: 'mellow_indie' },
  alt_rock: { energy: 0.78, axis: 5, style: 'indie_live' },
  post_rock: { energy: 0.46, axis: 5, style: 'ambient_quiet' },
  rock: { energy: 0.84, axis: 6, style: 'raw_rock' },
  post_punk: { energy: 0.86, axis: 6, style: 'raw_rock' },
  punk: { energy: 0.90, axis: 6, style: 'raw_rock' },
  metal: { energy: 0.94, axis: 6, style: 'raw_rock' },
};

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function round2(v) {
  return Math.round(v * 100) / 100;
}

function isValidStationId(id) {
  return typeof id === 'string' && VALID_STATION_ID_SET.has(id.trim());
}

function isValidStationName(name, usedNames = null) {
  const clean = String(name || '').trim();
  if (!/^[\u4E00-\u9FFF]{2}$/.test(clean)) return false;
  if (RESERVED_ANCHOR_NAMES.has(clean)) return false;
  if (BANNED_NAME_RE.test(clean)) return false;
  if (usedNames && usedNames.has(clean)) return false;
  return true;
}

function getSongPlaylists(song) {
  const list = [];
  if (Array.isArray(song?.fromPlaylists)) {
    for (const p of song.fromPlaylists) {
      if (p && !list.includes(p)) list.push(p);
    }
  }
  if (song?.fromPlaylist && !list.includes(song.fromPlaylist)) {
    list.push(song.fromPlaylist);
  }
  return list;
}

function getArtistBioSafe() {
  try {
    return require('./artist-bio');
  } catch {
    return null;
  }
}

function isNonMusicPlaylistName(name) {
  const s = String(name || '');
  return NON_MUSIC_PLAYLIST_RE.test(s) || EXTRA_NON_MUSIC_RE.test(s) || TRASH_DJ_PLAYLIST_RE.test(s);
}

function isNonMusicSong(song) {
  if (!song) return false;
  const pls = getSongPlaylists(song);
  if (pls.length > 0 && pls.every((p) => isNonMusicPlaylistName(p))) return true;
  const name = String(song.name || '');
  if (name && (NON_MUSIC_PLAYLIST_RE.test(name) || TRASH_DJ_PLAYLIST_RE.test(name))) return true;
  const bioMod = getArtistBioSafe();
  if (bioMod && typeof bioMod.isSpamTrackTitle === 'function') {
    if (bioMod.isSpamTrackTitle(name, song.album || '')) return true;
  }
  const artist = String(song.artist || '').trim();
  if (artist && SPAM_ARTIST_RE.test(artist)) return true;
  return false;
}

function isCloudLongMix(song) {
  if (!song) return false;
  const dur = state.toFiniteOrNull(song.durationMs) ?? 0;
  if (dur > MAX_ROUTINE_DURATION_MS) return true;
  if (dur > UNKNOWN_ARTIST_MAX_DURATION_MS && !splitPrimaryArtist(song.artist)) return true;
  return false;
}

function normTitleArtistKey(track) {
  const name = String(track?.name || '')
    .toLowerCase()
    .replace(/[\(\[（【][^)\]）】]*[\)\]）】]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const artist = rotation.splitArtists(track?.artist).sort().join('|');
  if (!name) return '';
  return `${name}::${artist}`;
}

function isBlocklistedTrack(track, blocklist) {
  if (!track || !blocklist) return false;
  try {
    const memory = require('./memory');
    if (memory && typeof memory.isTrackBlocked === 'function') {
      return memory.isTrackBlocked(track, blocklist);
    }
  } catch {
    // fallback below
  }
  if (Array.isArray(blocklist.trackIds) && blocklist.trackIds.length) {
    const idStr = String(track.id);
    if (blocklist.trackIds.some((bid) => String(bid) === idStr)) return true;
  }
  if (Array.isArray(blocklist.artists) && blocklist.artists.length) {
    const bannedArtists = new Set(
      blocklist.artists.map((a) => String(a || '').trim().toLowerCase()).filter(Boolean)
    );
    const trackArtists = rotation.splitArtists(track.artist);
    if (trackArtists.some((a) => bannedArtists.has(a))) return true;
  }
  return false;
}

function splitPrimaryArtist(artistStr) {
  const parts = String(artistStr || '')
    .split(/\s*\/\s*/)
    .map((s) => s.trim())
    .filter((s) => s && !UNKNOWN_ARTIST_RE.test(s));
  return parts[0] || '';
}

function resolveOwnLikedPlaylistName(playlists = [], user = null) {
  const list = Array.isArray(playlists) ? playlists : [];
  let ownerUid = state.toFiniteOrNull(user?.uid);

  if (ownerUid === null) {
    const explicitOwn = list.find((p) => p && p.isUserCreated === true && state.toFiniteOrNull(p.creatorUid) !== null);
    if (explicitOwn) ownerUid = state.toFiniteOrNull(explicitOwn.creatorUid);
    else {
      const firstLiked = list.find((p) => p && p.isLiked && state.toFiniteOrNull(p.creatorUid) !== null);
      if (firstLiked) ownerUid = state.toFiniteOrNull(firstLiked.creatorUid);
    }
  }

  const ownLiked = list.find((p) => {
    if (!p || !p.isLiked) return false;
    if (typeof p.isUserCreated === 'boolean') return p.isUserCreated;
    const creatorUid = state.toFiniteOrNull(p.creatorUid);
    if (ownerUid !== null && creatorUid !== null) return creatorUid === ownerUid;
    return true;
  });
  if (ownLiked?.name) return { likedName: ownLiked.name, ownerUid };

  const anyLiked = list.find((p) => p && p.isLiked && p.name);
  if (anyLiked?.name) return { likedName: anyLiked.name, ownerUid };

  const byName = list.find((p) => {
    if (!p?.name || !LIKED_PLAYLIST_NAME_RE.test(p.name)) return false;
    if (typeof p.isUserCreated === 'boolean') return p.isUserCreated;
    const creatorUid = state.toFiniteOrNull(p.creatorUid);
    if (ownerUid !== null && creatorUid !== null) return creatorUid === ownerUid;
    return true;
  });
  return { likedName: byName?.name || '', ownerUid };
}

function dedupeSongsById(songs) {
  const map = new Map();
  for (const s of Array.isArray(songs) ? songs : []) {
    if (!s || s.id === undefined || s.id === null) continue;
    const key = String(s.id);
    if (!map.has(key)) {
      map.set(key, s);
    }
  }
  return Array.from(map.values());
}

/**
 * Strictly extracts songs belonging to the user's own Liked Songs playlist (or tagged isLiked).
 */
function getLikedSongs(songs = [], playlists = [], user = null) {
  const unique = dedupeSongsById(songs);
  const { likedName } = resolveOwnLikedPlaylistName(playlists, user);

  return unique.filter((s) => {
    if (isNonMusicSong(s)) return false;
    if (s.isLiked === true) return true;
    const pls = getSongPlaylists(s);
    if (likedName) {
      return pls.includes(likedName);
    }
    if (!playlists || playlists.length === 0) {
      return pls.some((p) => LIKED_PLAYLIST_NAME_RE.test(p));
    }
    return false;
  });
}

/**
 * Returns user's curated music pool:
 * liked tracks + real tracks from user-created (`isUserCreated === true`) music playlists,
 * strictly excluding cloud-drive long mixes (>12 min, or 未知歌手 >8 min) and spam/non-music tracks,
 * deduplicated by ID and normTitleArtistKey (liked version always wins).
 */
function getUserCuratedPool(songs = [], playlists = [], user = null) {
  const unique = dedupeSongsById(songs);
  const { likedName, ownerUid } = resolveOwnLikedPlaylistName(playlists, user);
  const likedSongs = getLikedSongs(unique, playlists, user);

  const ownMusicPlaylistNames = new Set();
  for (const pl of Array.isArray(playlists) ? playlists : []) {
    if (!pl?.name) continue;
    if (pl.isLiked || (likedName && pl.name === likedName)) continue;
    if (isNonMusicPlaylistName(pl.name)) continue;
    const creatorUid = state.toFiniteOrNull(pl.creatorUid);
    const isOwn =
      typeof pl.isUserCreated === 'boolean'
        ? pl.isUserCreated
        : ownerUid !== null && creatorUid !== null
          ? creatorUid === ownerUid
          : false;
    if (isOwn) {
      ownMusicPlaylistNames.add(pl.name);
    }
  }

  const out = [];
  const seenIds = new Set();
  const seenKeys = new Set();

  const tryPush = (s) => {
    if (!s || s.id === undefined || s.id === null) return false;
    const idStr = String(s.id);
    if (seenIds.has(idStr)) return false;
    if (isNonMusicSong(s) || isCloudLongMix(s)) return false;
    const naKey = normTitleArtistKey(s);
    if (naKey && seenKeys.has(naKey)) return false;
    seenIds.add(idStr);
    if (naKey) seenKeys.add(naKey);
    out.push(s);
    return true;
  };

  for (const s of likedSongs) {
    tryPush(s);
  }

  if (ownMusicPlaylistNames.size > 0) {
    for (const s of unique) {
      const pls = getSongPlaylists(s);
      if (pls.some((p) => ownMusicPlaylistNames.has(p))) {
        tryPush(s);
      }
    }
  }

  return out;
}

/**
 * Returns the distillation source pool:
 * - Uses getUserCuratedPool (liked tracks + user-created non-cloud music playlists)
 * - Seamlessly reports 'liked_only' when no extra own non-liked playlist tracks exist
 * - Falls back to filtered library only if curated pool < 5 tracks
 */
function getDistillationPool(songs = [], playlists = [], user = null) {
  const unique = dedupeSongsById(songs);
  const likedSongs = getLikedSongs(unique, playlists, user).filter((s) => !isCloudLongMix(s));
  const curatedPool = getUserCuratedPool(unique, playlists, user);

  if (curatedPool.length > likedSongs.length) {
    return {
      pool: curatedPool,
      likedCount: likedSongs.length,
      fallbackUsed: likedSongs.length < MIN_LIKED_ONLY_COUNT,
      sourceKind: 'liked_plus_own_playlists',
    };
  }

  if (curatedPool.length >= 5) {
    return {
      pool: curatedPool,
      likedCount: likedSongs.length,
      fallbackUsed: false,
      sourceKind: 'liked_only',
    };
  }

  // Last resort if user has neither >=5 liked songs nor user-created playlists
  const merged = [...curatedPool];
  const seenIds = new Set(merged.map((s) => String(s.id)));
  const seenKeys = new Set(merged.map((s) => normTitleArtistKey(s)).filter(Boolean));
  if (merged.length < 5 && unique.length > merged.length) {
    for (const s of unique) {
      if (seenIds.has(String(s.id)) || isNonMusicSong(s) || isCloudLongMix(s)) continue;
      const naKey = normTitleArtistKey(s);
      if (naKey && seenKeys.has(naKey)) continue;
      seenIds.add(String(s.id));
      if (naKey) seenKeys.add(naKey);
      merged.push(s);
    }
    return {
      pool: merged,
      likedCount: likedSongs.length,
      fallbackUsed: true,
      sourceKind: merged.length ? 'fallback_library' : 'empty',
    };
  }

  return {
    pool: merged,
    likedCount: likedSongs.length,
    fallbackUsed: false,
    sourceKind: merged.length ? 'liked_only' : 'empty',
  };
}

/**
 * Cold-start instant playback picker:
 * Selects high-popularity well-known liked tracks with artist diversity before enrichment tags exist.
 */
function pickColdStartTracks(
  songs = [],
  { playlists = [], count = 6, excludeIds = [], blocklist = null, user = null } = {}
) {
  const parsedCount = state.toFiniteOrNull(count);
  const target = Math.max(1, Math.floor(parsedCount !== null && parsedCount > 0 ? parsedCount : 6));
  const excluded = new Set((excludeIds || []).map(String));
  const unique = dedupeSongsById(songs).filter(
    (s) => s.name && !excluded.has(String(s.id)) && !isNonMusicSong(s) && !isBlocklistedTrack(s, blocklist)
  );
  if (!unique.length) return [];

  const liked = getLikedSongs(unique, playlists, user);
  const likedIdSet = new Set(liked.map((s) => String(s.id)));
  const primaryPool = liked.length >= target ? liked : unique;

  const scoreTrack = (s) => {
    const popVal = state.toFiniteOrNull(s.pop);
    const pop = popVal !== null ? clamp(popVal, 0, 100) : 45;
    const dur = state.toFiniteOrNull(s.durationMs) ?? 0;
    const shortPenalty = dur > 0 && dur < 90000 ? -25 : 0;
    const unknownArtistPenalty = splitPrimaryArtist(s.artist) ? 0 : -15;
    const likedBonus = likedIdSet.has(String(s.id)) ? 12 : 0;
    return pop + likedBonus + shortPenalty + unknownArtistPenalty;
  };

  const ranked = primaryPool
    .map((song, idx) => ({ song, score: scoreTrack(song), idx }))
    .sort((a, b) => b.score - a.score || (state.toFiniteOrNull(b.song.pop) ?? 0) - (state.toFiniteOrNull(a.song.pop) ?? 0) || a.idx - b.idx);

  const picked = [];
  const pickedIds = new Set();
  const seenArtists = new Set();

  // Pass 1: high-pop with strictly unique primary artists
  for (const entry of ranked) {
    if (picked.length >= target) break;
    const primary = splitPrimaryArtist(entry.song.artist).toLowerCase();
    if (primary && seenArtists.has(primary)) continue;
    picked.push(entry.song);
    pickedIds.add(String(entry.song.id));
    if (primary) seenArtists.add(primary);
  }

  // Pass 2: fill remaining slots if distinct artists < target
  if (picked.length < target) {
    for (const entry of ranked) {
      if (picked.length >= target) break;
      const idStr = String(entry.song.id);
      if (pickedIds.has(idStr)) continue;
      picked.push(entry.song);
      pickedIds.add(idStr);
    }
  }

  return picked;
}

function unwrapTrackTagsMap(trackTags) {
  if (!trackTags || typeof trackTags !== 'object') return {};
  if (trackTags.tracks && typeof trackTags.tracks === 'object') {
    return trackTags.tracks;
  }
  return trackTags;
}

function inferLanguageBucket(song, tag) {
  const rawLang = String(tag?.language || '').trim().toLowerCase();
  if (rawLang === 'zh' || rawLang === 'yue' || rawLang === 'chinese') return 'zh';
  if (rawLang === 'ja' || rawLang === 'jp' || rawLang === 'japanese') return 'ja';
  if (rawLang === 'ko' || rawLang === 'kr' || rawLang === 'korean') return 'ko';
  if (rawLang === 'en' || rawLang === 'western' || rawLang === 'english') return 'en';
  if (rawLang === 'instrumental' || rawLang === 'inst') return 'instrumental';

  const combined = `${song?.name || ''} ${song?.artist || ''}`;
  if (/[\u3040-\u30FF]/.test(combined)) return 'ja';
  if (/[\uAC00-\uD7AF]/.test(combined)) return 'ko';
  if (/[\u4E00-\u9FFF]/.test(combined)) return 'zh';
  if (/[A-Za-z]/.test(combined)) return 'en';
  return 'other';
}

function extractTrackFeature(song, tag) {
  const axes = new Array(STYLE_AXES.length).fill(0);
  const genres = Array.isArray(tag?.genres) ? tag.genres.filter(Boolean) : [];
  const sceneTags = Array.isArray(tag?.sceneTags) ? tag.sceneTags.filter(Boolean) : [];
  const clusterHint = String(tag?.clusterHint || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');

  const metaText = [
    genres.join(' '),
    sceneTags.join(' '),
    clusterHint,
    tag?.artistBrief || '',
  ].join(' ');
  const songText = `${song?.name || ''} ${song?.artist || ''} ${song?.album || ''}`;

  let energyPriorSum = 0;
  let energyPriorWeight = 0;

  const hintInfo = CLUSTER_HINT_MAP[clusterHint];
  const tagEnergyRaw = state.toFiniteOrNull(tag?.energy);
  const hasTagEnergy = tagEnergyRaw !== null && tagEnergyRaw >= 0 && tagEnergyRaw <= 1;
  const hasStructuredTag = Boolean(hintInfo && hasTagEnergy);
  const hasStrongMeta = Boolean(hintInfo || genres.length > 0 || hasTagEnergy);

  // 1. Apply clusterHint prior
  if (hintInfo) {
    axes[hintInfo.axis] += 1.25;
    energyPriorSum += hintInfo.energy * 1.5;
    energyPriorWeight += 1.5;
  }

  // 2. Match tag genres / sceneTags / artistBrief (strongest signal)
  // When track already carries structured track-tags (clusterHint + energy), heavily downweight
  // broad song-title regexes (e.g., "rage" in a classical piano title) and reject energy-clashing title hits.
  const songTextWeight = hasStructuredTag ? 0.06 : hasStrongMeta ? 0.14 : 0.45;
  const refEnergy = hasTagEnergy ? tagEnergyRaw : hintInfo ? hintInfo.energy : null;

  for (let i = 0; i < STYLE_AXES.length; i++) {
    const ax = STYLE_AXES[i];
    if (metaText.trim() && ax.re.test(metaText)) {
      axes[i] += 1.1;
      energyPriorSum += ax.energyPrior * 1.1;
      energyPriorWeight += 1.1;
    }
    if (ax.re.test(songText)) {
      const energyConflict = refEnergy !== null && Math.abs(ax.energyPrior - refEnergy) > 0.35;
      if (!(hasStrongMeta && energyConflict)) {
        axes[i] += songTextWeight;
        energyPriorSum += ax.energyPrior * songTextWeight;
        energyPriorWeight += songTextWeight;
      }
    }
  }

  // Normalize style axes to [0, 1]
  const maxAxis = Math.max(...axes, 0);
  if (maxAxis > 0) {
    for (let i = 0; i < axes.length; i++) {
      axes[i] = clamp(axes[i] / maxAxis, 0, 1);
    }
  }

  // 3. Determine track energy (0..1)
  let energy;
  const tagEnergy = tagEnergyRaw;
  const bpm = state.toFiniteOrNull(tag?.bpm);
  const bpmEnergy = bpm !== null && bpm > 30 && bpm < 240 ? clamp((bpm - 58) / 112, 0.10, 0.96) : null;

  if (hasTagEnergy) {
    energy = bpmEnergy !== null ? tagEnergy * 0.85 + bpmEnergy * 0.15 : tagEnergy;
  } else if (energyPriorWeight > 0) {
    const prior = energyPriorSum / energyPriorWeight;
    energy = bpmEnergy !== null ? prior * 0.65 + bpmEnergy * 0.35 : prior;
  } else if (bpmEnergy !== null) {
    energy = bpmEnergy;
  } else {
    // Deterministic acoustic proxy when untagged (pop + era + title cues)
    const songPop = state.toFiniteOrNull(song?.pop);
    const pop = songPop !== null ? clamp(songPop, 0, 100) / 100 : 0.5;
    let base = 0.42 + (pop - 0.5) * 0.24;
    if (/remix|club|dance|live|现场|摇滚|燃/i.test(songText)) base += 0.22;
    if (/piano|acoustic|night|rain|moon|slow|nocturne|夜|雨|眠|静|慢/i.test(songText)) base -= 0.18;
    energy = clamp(base, 0.14, 0.94);
  }

  energy = clamp(energy, 0.08, 0.98);

  const lang = inferLanguageBucket(song, tag);
  const langEast = lang === 'zh' ? 1 : lang === 'ja' || lang === 'ko' ? 0.65 : 0;
  const langWest = lang === 'en' ? 1 : 0;

  // Weighted feature vector: strong energy stratification (prevents mixed 0.05..0.96 catch-all bins) + 7 style axes
  const vec = [
    energy * 3.4,
    axes[0] * 1.35, // acoustic_ambient
    axes[1] * 1.35, // mellow_soul_jazz
    axes[2] * 1.25, // pop_retro_groove
    axes[3] * 1.45, // hiphop_rap_urban
    axes[4] * 1.35, // electronic_dance
    axes[5] * 1.25, // indie_alt_band
    axes[6] * 1.45, // heavy_punk_raw
    langEast * 0.3,
    langWest * 0.3,
  ];

  return {
    song,
    tag: tag || null,
    primaryArtist: splitPrimaryArtist(song.artist),
    energy,
    axes,
    genres,
    sceneTags,
    clusterHint,
    lang,
    vec,
    hasRealTag: Boolean(tag && (genres.length || tagEnergyRaw !== null || clusterHint)),
  };
}

function sqDist(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return sum;
}

function averageVec(vectors, dim) {
  const out = new Array(dim).fill(0);
  if (!vectors.length) return out;
  for (const v of vectors) {
    for (let i = 0; i < dim; i++) out[i] += v[i];
  }
  for (let i = 0; i < dim; i++) out[i] /= vectors.length;
  return out;
}

function smoothFeaturesByArtistCohesion(items) {
  if (!items.length) return items;
  const dim = items[0].vec.length;
  const byArtist = new Map();

  for (const item of items) {
    const key = item.primaryArtist.toLowerCase();
    if (!key) continue;
    if (!byArtist.has(key)) byArtist.set(key, []);
    byArtist.get(key).push(item.vec);
  }

  const artistMeans = new Map();
  for (const [key, vecs] of byArtist.entries()) {
    artistMeans.set(key, averageVec(vecs, dim));
  }

  for (const item of items) {
    const key = item.primaryArtist.toLowerCase();
    const ownMean = key ? artistMeans.get(key) : null;
    const simiMeans = [];
    if (Array.isArray(item.tag?.simiArtists)) {
      for (const sa of item.tag.simiArtists) {
        const hit = artistMeans.get(String(sa || '').trim().toLowerCase());
        if (hit) simiMeans.push(hit);
      }
    }
    const simiMean = simiMeans.length ? averageVec(simiMeans, dim) : null;

    if (ownMean || simiMean) {
      const next = new Array(dim);
      for (let i = 0; i < dim; i++) {
        let val = item.vec[i];
        if (ownMean && simiMean) {
          val = val * 0.72 + ownMean[i] * 0.18 + simiMean[i] * 0.10;
        } else if (ownMean) {
          val = val * 0.78 + ownMean[i] * 0.22;
        } else if (simiMean) {
          val = val * 0.88 + simiMean[i] * 0.12;
        }
        next[i] = val;
      }
      item.vec = next;
    }
  }
  return items;
}

function buildFarthestFirstSeeds(items, k, startIdx) {
  const chosenIdx = [startIdx];
  const used = new Set([startIdx]);

  while (chosenIdx.length < k && chosenIdx.length < items.length) {
    let bestIdx = -1;
    let bestMinDist = -1;
    for (let i = 0; i < items.length; i++) {
      if (used.has(i)) continue;
      let minD = Infinity;
      for (const cIdx of chosenIdx) {
        const d = sqDist(items[i].vec, items[cIdx].vec);
        if (d < minD) minD = d;
      }
      if (minD > bestMinDist) {
        bestMinDist = minD;
        bestIdx = i;
      }
    }
    if (bestIdx === -1) break;
    used.add(bestIdx);
    chosenIdx.push(bestIdx);
  }
  return chosenIdx.map((idx) => items[idx].vec.slice());
}

function buildQuintileSeeds(items, k) {
  const sorted = items
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => a.item.energy - b.item.energy || a.idx - b.idx);
  const seeds = [];
  for (let i = 0; i < k; i++) {
    const pos = Math.min(sorted.length - 1, Math.floor(((i + 0.5) / k) * sorted.length));
    seeds.push(sorted[pos].item.vec.slice());
  }
  return seeds;
}

function buildQuintileMeanSeeds(items, k) {
  const sorted = items
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => a.item.energy - b.item.energy || a.idx - b.idx);
  const dim = items[0].vec.length;
  const seeds = [];
  for (let i = 0; i < k; i++) {
    const start = Math.floor((i / k) * sorted.length);
    const end = Math.max(start + 1, Math.floor(((i + 1) / k) * sorted.length));
    const slice = sorted.slice(start, end).map((e) => e.item.vec);
    seeds.push(averageVec(slice, dim));
  }
  return seeds;
}

function buildEnergyBandSeeds(items, k) {
  const bands = [
    [0, 0.30],
    [0.30, 0.48],
    [0.48, 0.64],
    [0.64, 0.78],
    [0.78, 1.01],
  ];
  const dim = items[0].vec.length;
  const fallback = buildQuintileMeanSeeds(items, k);
  const seeds = [];
  for (let i = 0; i < k; i++) {
    const [lo, hi] = bands[i] || [i / k, (i + 1) / k];
    const inBand = items.filter((it) => it.energy >= lo && it.energy < hi).map((it) => it.vec);
    seeds.push(inBand.length >= 3 ? averageVec(inBand, dim) : fallback[i]);
  }
  return seeds;
}

function runKMeansWithFloor(items, initialCentroids, minSize) {
  const k = initialCentroids.length;
  const dim = items[0].vec.length;
  let centroids = initialCentroids.map((c) => c.slice());
  let assignments = new Array(items.length).fill(0);

  for (let iter = 0; iter < 25; iter++) {
    let changed = false;
    for (let i = 0; i < items.length; i++) {
      let bestC = 0;
      let bestD = Infinity;
      for (let c = 0; c < k; c++) {
        const d = sqDist(items[i].vec, centroids[c]);
        if (d < bestD) {
          bestD = d;
          bestC = c;
        }
      }
      if (assignments[i] !== bestC) {
        assignments[i] = bestC;
        changed = true;
      }
    }

    // Recompute centroids (re-seed any empty cluster with farthest point)
    const buckets = Array.from({ length: k }, () => []);
    for (let i = 0; i < items.length; i++) buckets[assignments[i]].push(i);

    for (let c = 0; c < k; c++) {
      if (buckets[c].length > 0) {
        centroids[c] = averageVec(
          buckets[c].map((idx) => items[idx].vec),
          dim
        );
      } else {
        // Pick point farthest from its assigned centroid from largest cluster
        let donorC = 0;
        for (let j = 1; j < k; j++) {
          if (buckets[j].length > buckets[donorC].length) donorC = j;
        }
        if (buckets[donorC].length > 1) {
          let farIdx = buckets[donorC][0];
          let farDist = -1;
          for (const idx of buckets[donorC]) {
            const d = sqDist(items[idx].vec, centroids[donorC]);
            if (d > farDist) {
              farDist = d;
              farIdx = idx;
            }
          }
          assignments[farIdx] = c;
          buckets[c].push(farIdx);
          buckets[donorC] = buckets[donorC].filter((x) => x !== farIdx);
          centroids[c] = items[farIdx].vec.slice();
          changed = true;
        }
      }
    }
    if (!changed) break;
  }

  // Enforce minimum tracks per cluster floor by minimum-cost boundary transfers
  const buckets = Array.from({ length: k }, () => []);
  for (let i = 0; i < items.length; i++) buckets[assignments[i]].push(i);

  const effectiveFloor = Math.min(minSize, Math.floor(items.length / k));
  let guard = items.length * 2;
  while (guard-- > 0) {
    let needyC = -1;
    let smallestLen = Infinity;
    for (let c = 0; c < k; c++) {
      if (buckets[c].length < effectiveFloor && buckets[c].length < smallestLen) {
        smallestLen = buckets[c].length;
        needyC = c;
      }
    }
    if (needyC === -1) break;

    let bestItemIdx = -1;
    let bestDonorC = -1;
    let bestCost = Infinity;

    const needyMeanE = buckets[needyC].length
      ? buckets[needyC].reduce((s, idx) => s + items[idx].energy, 0) / buckets[needyC].length
      : centroids[needyC][0] / 3.4;

    for (let donorC = 0; donorC < k; donorC++) {
      if (donorC === needyC || buckets[donorC].length <= effectiveFloor) continue;
      for (const idx of buckets[donorC]) {
        const energyPenalty = Math.abs(items[idx].energy - needyMeanE) * 2.0;
        const cost =
          sqDist(items[idx].vec, centroids[needyC]) +
          energyPenalty -
          sqDist(items[idx].vec, centroids[donorC]) * 0.5;
        if (cost < bestCost) {
          bestCost = cost;
          bestItemIdx = idx;
          bestDonorC = donorC;
        }
      }
    }

    if (bestItemIdx === -1) break;
    assignments[bestItemIdx] = needyC;
    buckets[needyC].push(bestItemIdx);
    buckets[bestDonorC] = buckets[bestDonorC].filter((x) => x !== bestItemIdx);
    centroids[needyC] = averageVec(
      buckets[needyC].map((idx) => items[idx].vec),
      dim
    );
    centroids[bestDonorC] = averageVec(
      buckets[bestDonorC].map((idx) => items[idx].vec),
      dim
    );
  }

  // Compute quality score: maximize inter-centroid separation while keeping clusters tight and energy-stratified
  let interDistSum = 0;
  let pairCount = 0;
  for (let a = 0; a < k; a++) {
    for (let b = a + 1; b < k; b++) {
      interDistSum += Math.sqrt(sqDist(centroids[a], centroids[b]));
      pairCount++;
    }
  }
  const meanInter = pairCount ? interDistSum / pairCount : 0;

  let intraDistSum = 0;
  for (let i = 0; i < items.length; i++) {
    intraDistSum += Math.sqrt(sqDist(items[i].vec, centroids[assignments[i]]));
  }
  const meanIntra = items.length ? intraDistSum / items.length : 0;

  let energySpreadSum = 0;
  for (let c = 0; c < k; c++) {
    if (!buckets[c].length) continue;
    let minE = 1;
    let maxE = 0;
    for (const idx of buckets[c]) {
      if (items[idx].energy < minE) minE = items[idx].energy;
      if (items[idx].energy > maxE) maxE = items[idx].energy;
    }
    energySpreadSum += maxE - minE;
  }
  const meanEnergySpread = energySpreadSum / k;

  // Penalize severely lopsided mega-clusters (e.g., 361-track bin + 32-track outlier island) on larger libraries
  const maxShare = items.length ? Math.max(...buckets.map((b) => b.length)) / items.length : 0;
  const minShare = items.length ? Math.min(...buckets.map((b) => b.length)) / items.length : 0;
  const balancePenalty =
    items.length >= 100
      ? Math.max(0, maxShare - 0.30) * 3.8 + Math.max(0, 0.11 - minShare) * 2.2
      : 0;

  return {
    buckets,
    centroids,
    score: meanInter - 0.45 * meanIntra - 0.85 * meanEnergySpread - balancePenalty,
  };
}

function clusterItemsIntoFive(items) {
  const k = 5;
  if (items.length < k) {
    const sorted = [...items].sort((a, b) => a.energy - b.energy);
    return Array.from({ length: k }, (_, i) => (sorted[i] ? [sorted[i]] : []));
  }

  smoothFeaturesByArtistCohesion(items);

  let minEnergyIdx = 0;
  let maxEnergyIdx = 0;
  for (let i = 1; i < items.length; i++) {
    if (items[i].energy < items[minEnergyIdx].energy) minEnergyIdx = i;
    if (items[i].energy > items[maxEnergyIdx].energy) maxEnergyIdx = i;
  }

  const minSize =
    items.length >= LARGE_POOL_BALANCE_THRESHOLD
      ? Math.max(MIN_CLUSTER_TRACKS_XL, Math.floor(items.length * MIN_CLUSTER_RATIO_XL))
      : items.length >= LARGE_LIBRARY_THRESHOLD
        ? MIN_CLUSTER_TRACKS_LARGE
        : Math.max(3, Math.floor(items.length / 8));

  const candidateSeedSets = [
    buildQuintileMeanSeeds(items, k),
    buildEnergyBandSeeds(items, k),
    buildQuintileSeeds(items, k),
    buildFarthestFirstSeeds(items, k, minEnergyIdx),
    buildFarthestFirstSeeds(items, k, maxEnergyIdx),
  ];

  let best = null;
  for (const seeds of candidateSeedSets) {
    if (seeds.length < k) continue;
    const res = runKMeansWithFloor(items, seeds, minSize);
    if (!best || res.score > best.score) {
      best = res;
    }
  }

  const clusters = best.buckets.map((indices) => indices.map((idx) => items[idx]));
  // Order strictly low-to-high average energy
  clusters.sort((a, b) => {
    const eA = a.length ? a.reduce((s, x) => s + x.energy, 0) / a.length : 0.5;
    const eB = b.length ? b.reduce((s, x) => s + x.energy, 0) / b.length : 0.5;
    return eA - eB;
  });

  // Post-pass outlier energy guard: relocate extreme-energy misfits into energy-nearest cluster
  // without breaking the minimum cluster floor (prevents s2 from holding 0.05..0.96 mixes)
  const effectiveFloor = Math.min(minSize, Math.floor(items.length / k));
  const clusterMeans = () =>
    clusters.map((cl, idx) =>
      cl.length ? cl.reduce((s, x) => s + x.energy, 0) / cl.length : DEFAULT_PERSONAL_STATIONS[idx].energy
    );
  for (let pass = 0; pass < 2; pass++) {
    const means = clusterMeans();
    let moved = false;
    for (let c = 0; c < k; c++) {
      if (clusters[c].length <= effectiveFloor) continue;
      for (let j = clusters[c].length - 1; j >= 0; j--) {
        if (clusters[c].length <= effectiveFloor) break;
        const item = clusters[c][j];
        const curDiff = Math.abs(item.energy - means[c]);
        if (curDiff <= 0.28) continue;
        let targetC = c;
        let bestDiff = curDiff;
        for (let t = 0; t < k; t++) {
          const d = Math.abs(item.energy - means[t]);
          if (d + 0.14 < bestDiff) {
            bestDiff = d;
            targetC = t;
          }
        }
        if (targetC !== c) {
          clusters[c].splice(j, 1);
          clusters[targetC].push(item);
          moved = true;
        }
      }
    }
    if (!moved) break;
  }

  // Re-sort low-to-high after outlier cleanup
  clusters.sort((a, b) => {
    const eA = a.length ? a.reduce((s, x) => s + x.energy, 0) / a.length : 0.5;
    const eB = b.length ? b.reduce((s, x) => s + x.energy, 0) / b.length : 0.5;
    return eA - eB;
  });

  return clusters;
}

function summarizeCluster(clusterItems, { slotIndex, fallbackUsed, totalPoolCount }) {
  const count = clusterItems.length;
  const meanEnergy = count
    ? round2(clamp(clusterItems.reduce((s, x) => s + x.energy, 0) / count, 0.10, 0.96))
    : DEFAULT_PERSONAL_STATIONS[slotIndex].energy;

  // Dominant style axis
  const axisSums = new Array(STYLE_AXES.length).fill(0);
  const genreCounts = new Map();
  const sceneCounts = new Map();
  const artistCounts = new Map();
  const hintCounts = new Map();

  for (const item of clusterItems) {
    for (let i = 0; i < STYLE_AXES.length; i++) axisSums[i] += item.axes[i];
    for (const g of item.genres) {
      const clean = String(g || '').trim();
      if (clean) genreCounts.set(clean, (genreCounts.get(clean) || 0) + 1);
    }
    for (const sc of item.sceneTags) {
      const clean = String(sc || '').trim();
      if (clean) sceneCounts.set(clean, (sceneCounts.get(clean) || 0) + 1);
    }
    if (item.clusterHint) {
      hintCounts.set(item.clusterHint, (hintCounts.get(item.clusterHint) || 0) + 1);
    }
    if (item.primaryArtist) {
      artistCounts.set(item.primaryArtist, (artistCounts.get(item.primaryArtist) || 0) + 1);
    }
  }

  let bestAxisIdx = -1;
  let bestAxisVal = Math.max(0.5, count * 0.08);
  for (let i = 0; i < axisSums.length; i++) {
    if (axisSums[i] > bestAxisVal) {
      bestAxisVal = axisSums[i];
      bestAxisIdx = i;
    }
  }

  let clusterStyle;
  if (bestAxisIdx >= 0) {
    clusterStyle = STYLE_AXES[bestAxisIdx].style;
  } else if (meanEnergy < 0.30) {
    clusterStyle = 'ambient_quiet';
  } else if (meanEnergy < 0.46) {
    clusterStyle = 'mellow_indie';
  } else if (meanEnergy < 0.62) {
    clusterStyle = 'retro_groove';
  } else if (meanEnergy < 0.78) {
    clusterStyle = 'indie_live';
  } else {
    clusterStyle = 'raw_rock';
  }

  // Refine sub-styles cleanly from hints/genres
  const topHint = Array.from(hintCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] || '';
  if (topHint && CLUSTER_HINT_MAP[topHint] && bestAxisVal > 0) {
    const hintStyle = CLUSTER_HINT_MAP[topHint].style;
    if (CLUSTER_HINT_MAP[topHint].axis === bestAxisIdx) {
      clusterStyle = hintStyle;
    }
  } else if (clusterStyle === 'ambient_quiet') {
    const gAll = Array.from(genreCounts.keys()).join(' ');
    if (/古典|钢琴|classical|piano/i.test(gAll)) clusterStyle = 'classical_piano';
    else if (/民谣|原声|folk|acoustic/i.test(gAll)) clusterStyle = 'acoustic_folk';
  } else if (clusterStyle === 'jazz_soul' && meanEnergy < 0.34) {
    const gAll = Array.from(genreCounts.keys()).join(' ');
    if (/独立|梦幻|indie|dream/i.test(gAll)) clusterStyle = 'mellow_indie';
  }

  const rankedArtists = Array.from(artistCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 4);
  const topArtists = rankedArtists.map(([name]) => name);

  const topGenres = Array.from(genreCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([g]) => g);

  const topScenes = Array.from(sceneCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([s]) => s);

  const prefix = fallbackUsed ? '自建曲库蒸馏' : '红心蒸馏';
  let sourceDesc;
  if (rankedArtists.length) {
    const artistPart = rankedArtists
      .map(([name, cnt]) => (cnt > 1 ? `${name}(${cnt})` : name))
      .join(' / ');
    sourceDesc = `${prefix} · ${artistPart}`;
  } else if (topGenres.length) {
    sourceDesc = `${prefix} · ${topGenres.join(' / ')}`;
  } else {
    sourceDesc = DEFAULT_PERSONAL_STATIONS[slotIndex].sourceDesc;
  }

  const share = totalPoolCount > 0 ? count / totalPoolCount : 0.2;
  const strength = round2(clamp(0.74 + Math.min(0.22, share * 0.85), 0.74, 0.96));

  return {
    id: PERSONAL_STATION_IDS[slotIndex],
    freq: PERSONAL_FREQS[slotIndex],
    kind: 'personal',
    energy: meanEnergy,
    strength,
    clusterStyle,
    trackIds: clusterItems.map((x) => x.song.id),
    trackCount: count,
    topArtists,
    genres: topGenres,
    sceneTags: topScenes,
    sampleTitles: clusterItems.slice(0, 4).map((x) => `${x.song.name} - ${x.song.artist}`),
    sourceDesc,
  };
}

function pickDeterministicStationName(summary, slotIndex, usedNames) {
  const styleList = STYLE_NAME_CANDIDATES[summary.clusterStyle] || [];
  const slotDefault = SLOT_DEFAULT_NAMES[slotIndex];
  const candidates = [...styleList, slotDefault, ...SLOT_DEFAULT_NAMES, ...EXTRA_FALLBACK_NAMES];
  for (const name of candidates) {
    if (isValidStationName(name, usedNames)) {
      usedNames.add(name);
      return name;
    }
  }
  const emergency = ['静夜', '微醺', '律动', '现场', '呐喊'][slotIndex] || '频段';
  usedNames.add(emergency);
  return emergency;
}

function parseModelStationNames(rawText) {
  const raw = String(rawText || '').trim();
  if (!raw) return [];
  try {
    let parsed = null;
    try {
      const brainMod = require('./brain');
      if (typeof brainMod?.extractJson === 'function') {
        parsed = brainMod.extractJson(raw);
      }
    } catch {
      parsed = null;
    }
    if (!parsed) {
      const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
      const candidate = fenced ? fenced[1].trim() : raw;
      const start = candidate.indexOf('{');
      const end = candidate.lastIndexOf('}');
      if (start === -1 || end <= start) return [];
      parsed = JSON.parse(candidate.slice(start, end + 1));
    }
    if (Array.isArray(parsed.names)) {
      return parsed.names.map((n) => String(n || '').trim());
    }
    if (Array.isArray(parsed.stations)) {
      return parsed.stations.map((s) => String(typeof s === 'string' ? s : s?.name || '').trim());
    }
    return PERSONAL_STATION_IDS.map((id) => String(parsed[id] || '').trim());
  } catch {
    return [];
  }
}

function buildStationNamingPrompt(summaries) {
  const lines = summaries.map((s, idx) => {
    const genreStr = s.genres.length ? s.genres.join('、') : s.clusterStyle;
    const sceneStr = s.sceneTags.length ? `；场景：${s.sceneTags.join('、')}` : '';
    const artistStr = s.topArtists.length ? `；代表艺人：${s.topArtists.join(' / ')}` : '';
    const sampleStr = s.sampleTitles.length ? `；示例曲目：${s.sampleTitles.slice(0, 3).join('；')}` : '';
    return `${idx + 1}. ${s.freq} MHz（共 ${s.trackCount} 首，能量 ${s.energy}，曲风：${genreStr}${sceneStr}${artistStr}${sampleStr}）`;
  });

  return `你是一位极具审美品味的硬件收音机频道命名策展人。
下面是从一位听众的红心曲库中按真实曲风与能量（从静到燃）聚出的 5 个私人音乐聚落：
${lines.join('\n')}

请为这 5 个聚落分别提炼一个【克制工整、一眼能懂的 2 字中文频道名】。
硬性规则：
1. 必须严格是 2 个中文汉字（例如：独处、微醺、律动、现场、呐喊、留白、雨夜、木弦、霓虹、音墙、慢拍、松弛、脉冲等），5 个名称互不重复。
2. 严禁使用「精选」「合集」「歌单」「频道」「电台」「某某风」「说唱风」「摇滚风」等分类腔或后缀。
3. 严禁使用已被左右固定锚点占用的名字「此刻」「新声」。

只输出严格合法的 JSON，不要任何额外文字：
{
  "names": ["两字名1", "两字名2", "两字名3", "两字名4", "两字名5"]
}`;
}

function getRadioEngineSafe() {
  try {
    return require('./radio-engine');
  } catch {
    return null;
  }
}

/**
 * Pure Liked-Songs 5-station distillation + 7-station assembly, persistence, and SSE notification.
 */
async function distillLikedStations({
  songs = [],
  playlists = [],
  trackTags = null,
  user = null,
  callModel = null,
  stateApi = state,
  emitEvent = undefined,
  persist = true,
} = {}) {
  const { pool, likedCount, fallbackUsed, sourceKind } = getDistillationPool(songs, playlists, user);
  const tagsMap = unwrapTrackTagsMap(trackTags);

  let stationsList;
  let taggedCount = 0;

  if (!pool.length) {
    stationsList = DEFAULT_STATIONS.map((s) => ({
      ...s,
      trackIds: [...s.trackIds],
      topArtists: [...s.topArtists],
      genres: [...(s.genres || [])],
    }));
  } else {
    const features = pool.map((song) => {
      const tag = tagsMap[String(song.id)] || tagsMap[song.id] || null;
      return extractTrackFeature(song, tag);
    });
    taggedCount = features.filter((f) => f.hasRealTag).length;

    const clusters = clusterItemsIntoFive(features);
    const summaries = clusters.map((clusterItems, idx) =>
      summarizeCluster(clusterItems, { slotIndex: idx, fallbackUsed, totalPoolCount: pool.length })
    );

    // Optional single model call for crisp 2-char Chinese naming
    let modelNames = [];
    if (typeof callModel === 'function') {
      try {
        const prompt = buildStationNamingPrompt(summaries);
        const raw = await callModel(prompt, { effort: 'low', timeoutMs: 45000 });
        modelNames = parseModelStationNames(raw);
      } catch {
        modelNames = [];
      }
    }

    const usedNames = new Set();
    const personalStations = summaries.map((summary, idx) => {
      const proposed = modelNames[idx];
      let name;
      if (isValidStationName(proposed, usedNames)) {
        name = proposed.trim();
        usedNames.add(name);
      } else {
        name = pickDeterministicStationName(summary, idx, usedNames);
      }

      return {
        id: summary.id,
        freq: summary.freq,
        name,
        kind: 'personal',
        energy: summary.energy,
        strength: summary.strength,
        clusterStyle: summary.clusterStyle,
        trackIds: summary.trackIds,
        trackCount: summary.trackCount,
        topArtists: summary.topArtists,
        genres: summary.genres,
        sourceDesc: summary.sourceDesc,
      };
    });

    // Overall top 4 artists for 88.5 此刻
    const overallArtists = new Map();
    for (const f of features) {
      if (f.primaryArtist) {
        overallArtists.set(f.primaryArtist, (overallArtists.get(f.primaryArtist) || 0) + 1);
      }
    }
    const nowTopArtists = Array.from(overallArtists.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 4)
      .map(([n]) => n);

    stationsList = [
      makeNowAnchor({ likedCount, poolCount: pool.length, topArtists: nowTopArtists }),
      ...personalStations,
      makeFreshAnchor(),
    ];
  }

  const result = {
    version: 1,
    distilledAt: Date.now(),
    sourceKind,
    fallbackUsed,
    likedCount,
    poolCount: pool.length,
    taggedCount,
    isProvisional: pool.length > 0 && taggedCount < Math.ceil(pool.length * 0.5),
    stations: stationsList,
  };

  if (persist !== false && stateApi && typeof stateApi.saveStations === 'function') {
    stateApi.saveStations(result);
  }

  const emitter =
    emitEvent === undefined
      ? getRadioEngineSafe()?.emitEvent
      : typeof emitEvent === 'function'
        ? emitEvent
        : null;
  if (typeof emitter === 'function') {
    emitter('stations-updated', {
      stations: result.stations,
      distilledAt: result.distilledAt,
      sourceKind: result.sourceKind,
      fallbackUsed: result.fallbackUsed,
      isProvisional: result.isProvisional,
    });
  }

  return result;
}

function slimStation(st) {
  if (!st || typeof st !== 'object') return st;
  const trackCountVal = state.toFiniteOrNull(st.trackCount);
  const trackCount =
    Array.isArray(st.trackIds) && st.trackIds.length > 0
      ? st.trackIds.length
      : trackCountVal !== null && trackCountVal >= 0
        ? Math.floor(trackCountVal)
        : 0;
  const strengthVal = state.toFiniteOrNull(st.strength);
  const strength =
    strengthVal !== null
      ? strengthVal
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

function normalizeStationsData(raw) {
  if (!raw || !Array.isArray(raw.stations) || raw.stations.length !== 7) {
    return {
      version: 1,
      distilledAt: null,
      sourceKind: 'empty',
      fallbackUsed: false,
      likedCount: 0,
      poolCount: 0,
      taggedCount: 0,
      isProvisional: true,
      stations: DEFAULT_STATIONS.map((s) => ({
        ...s,
        trackIds: [...s.trackIds],
        topArtists: [...s.topArtists],
        genres: [...(s.genres || [])],
      })),
    };
  }

  const byId = new Map(raw.stations.filter((s) => s && s.id).map((s) => [String(s.id), s]));
  const normalized = DEFAULT_STATIONS.map((def) => {
    const hit = byId.get(def.id);
    if (!hit) {
      return { ...def, trackIds: [...def.trackIds], topArtists: [...def.topArtists], genres: [...(def.genres || [])] };
    }
    const hitEnergy = state.toFiniteOrNull(hit.energy);
    const hitStrength = state.toFiniteOrNull(hit.strength);
    const hitTrackCount = state.toFiniteOrNull(hit.trackCount);
    return {
      id: def.id,
      freq: String(hit.freq || def.freq),
      name: String(hit.name || def.name),
      kind: def.kind,
      energy: hitEnergy !== null ? round2(clamp(hitEnergy, 0, 1)) : def.energy,
      strength: hitStrength !== null ? round2(clamp(hitStrength, 0.5, 1)) : def.strength,
      clusterStyle: String(hit.clusterStyle || def.clusterStyle),
      trackIds: Array.isArray(hit.trackIds) ? hit.trackIds : [],
      trackCount:
        hitTrackCount !== null && hitTrackCount >= 0
          ? Math.floor(hitTrackCount)
          : Array.isArray(hit.trackIds)
            ? hit.trackIds.length
            : 0,
      topArtists: Array.isArray(hit.topArtists) ? hit.topArtists.slice(0, 4) : [],
      genres: Array.isArray(hit.genres) ? hit.genres.slice(0, 4) : [],
      sourceDesc: String(hit.sourceDesc || def.sourceDesc),
    };
  });

  const rawVer = state.toFiniteOrNull(raw.version);
  const rawLiked = state.toFiniteOrNull(raw.likedCount);
  const rawPool = state.toFiniteOrNull(raw.poolCount);
  const rawTagged = state.toFiniteOrNull(raw.taggedCount);
  return {
    version: rawVer !== null && rawVer > 0 ? rawVer : 1,
    distilledAt: raw.distilledAt ?? null,
    sourceKind: String(raw.sourceKind || 'liked_only'),
    fallbackUsed: Boolean(raw.fallbackUsed),
    likedCount: rawLiked !== null && rawLiked >= 0 ? rawLiked : 0,
    poolCount: rawPool !== null && rawPool >= 0 ? rawPool : 0,
    taggedCount: rawTagged !== null && rawTagged >= 0 ? rawTagged : 0,
    isProvisional: Boolean(raw.isProvisional),
    stations: normalized,
  };
}

function findStationById(stationsDataOrList, stationId = 'now') {
  const list = Array.isArray(stationsDataOrList)
    ? stationsDataOrList
    : Array.isArray(stationsDataOrList?.stations)
      ? stationsDataOrList.stations
      : DEFAULT_STATIONS;
  const target = isValidStationId(stationId) ? stationId.trim() : 'now';
  return list.find((s) => s.id === target) || list[0] || DEFAULT_STATIONS[0];
}

function getEffectiveStations({ stateApi = state } = {}) {
  const saved = typeof stateApi?.getStations === 'function' ? stateApi.getStations() : null;
  if (saved && Array.isArray(saved.stations) && saved.stations.length === 7) {
    return normalizeStationsData(saved);
  }
  return normalizeStationsData(null);
}

function describeStationForPrompt(station, { timeContext = null, weather = null } = {}) {
  const st = station || DEFAULT_STATIONS[0];
  if (st.id === 'fresh') {
    return `108.0 新声（100% 歌单外全新发现专台）：严禁选择任何红心或本地歌单已有曲目，只从 N 编号全新发现候选中挑选契合听众品味的新鲜好声音。`;
  }
  if (st.id === 'now') {
    const slotStr = timeContext?.slot ? `当前时段「${timeContext.slot}」` : '此刻';
    const weatherStr = weather?.radioBrief ? `与窗外天气（${weather.radioBrief}）` : '';
    return `88.5 此刻（全红心智能混合主台）：顺应${slotStr}${weatherStr}自然混播红心曲库与适量新发现。`;
  }
  const parts = [`${st.freq} ${st.name}（红心蒸馏专属频点，能量 ${st.energy}）`];
  if (st.genres && st.genres.length) parts.push(`核心质感：${st.genres.join(' / ')}`);
  if (st.topArtists && st.topArtists.length) parts.push(`代表艺人：${st.topArtists.join('、')}`);
  if (st.sourceDesc) parts.push(`来源：${st.sourceDesc}`);
  return parts.join('；');
}

module.exports = {
  NON_MUSIC_PLAYLIST_RE,
  TRASH_DJ_PLAYLIST_RE,
  MAX_ROUTINE_DURATION_MS,
  UNKNOWN_ARTIST_MAX_DURATION_MS,
  MIN_LIKED_ONLY_COUNT,
  MIN_CLUSTER_TRACKS_LARGE,
  PERSONAL_STATION_IDS,
  PERSONAL_FREQS,
  ALL_STATION_IDS,
  DEFAULT_STATIONS,
  isValidStationId,
  isValidStationName,
  isNonMusicSong,
  isCloudLongMix,
  isBlocklistedTrack,
  normTitleArtistKey,
  getLikedSongs,
  getUserCuratedPool,
  getDistillationPool,
  pickColdStartTracks,
  distillLikedStations,
  slimStation,
  normalizeStationsData,
  getEffectiveStations,
  findStationById,
  describeStationForPrompt,
};
