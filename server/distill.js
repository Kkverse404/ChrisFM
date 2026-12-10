const NON_MUSIC_PLAYLIST_RE =
  /英语磨耳朵|英语演讲|(?<![A-Za-z])(?:BBC|TED)(?![A-Za-z])|听力|有声书|白噪音|助眠雨声/i;

const INSTRUMENTAL_TITLE_RE =
  /\b(instrumental|inst\.?|nocturne|sonata|concerto|symphony|prelude|etude|étude|waltz|suite|op\.\s*\d+|bwv\s*\d+|kv\.?\s*\d+|k\.\s*\d+|piano\s+ver|acoustic\s+ver|lofi\s+beat|lo-fi\s+beat)\b|纯音乐|伴奏|钢琴曲|大提琴|小提琴|交响曲|奏鸣曲|协奏曲|夜曲|前奏曲|变奏曲|器乐版/i;

const CLASSICAL_ARTIST_RE =
  /\b(chopin|debussy|erik\s+satie|satie|bach|mozart|beethoven|tchaikovsky|rachmaninoff|ravel|vivaldi|schubert|brahms|liszt|mahler|shostakovich|prokofiev|handel|haydn|dvorak|dvořák|elgar|holst|stravinsky|ludovico\s+einaudi|max\s+richter|nils\s+frahm|olafur\s+arnalds|ólafur\s+arnalds)\b|肖邦|德彪西|巴赫|莫扎特|贝多芬|萨蒂|拉威尔|久石让|坂本龙一|维瓦尔第|柴可夫斯基|拉赫玛尼诺夫/i;

const INSTRUMENTAL_PLAYLIST_RE = /古典|纯音乐|器乐|锈湖/i;

const KANA_RE = /[\u3040-\u309F\u30A0-\u30FF]/;
const HANGUL_RE = /[\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F]/;
const CJK_RE = /[\u4E00-\u9FFF]/;
const LATIN_RE = /[A-Za-z]/;

const JP_ARTIST_HINT_RE =
  /\b(nujabes|lamp|fishmans|jabberloop|uyama\s+hiroto|haruka\s+nakamura|tatsuro\s+yamashita|mariya\s+takeuchi|miki\s+matsubara|taeko\s+ohnuki|casiopea|ryo\s+fukui|radwimps|yoasobi|aimer|vaundy|king\s+gnu|kenshi\s+yonezu|hikaru\s+utada|sheena\s+ringo|toe|tricot|cornelius|suchmos|nulbarich|tempalay|yogee\s+new\s+waves|cero|dygl|m-flo|mondo\s+grosso|shintaro\s+sakamoto|yura\s+yura\s+teikoku|number\s+girl|hiroyuki\s+sawano|yoko\s+kanno|joe\s+hisaishi|ryuichi\s+sakamoto|fujii\s+kaze|anri)\b|山下达郎|椎名林檎|宇多田光|米津玄师|藤井风|菅野洋子|坂本慎太郎|竹内玛莉亚|松原美纪|大贯妙子/i;

const UNKNOWN_ARTIST_RE = /^(未知歌手|unknown|various\s+artists|群星)$/i;

const DECADE_ORDER = ['1970s及以前', '1980s', '1990s', '2000s', '2010s', '2020s'];
const TARGET_SAMPLE_SIZE = 260;
const MAX_PROMPT_CHARS = 18500;

const QUAD_KEYS = ['tl', 'tr', 'bl', 'br'];

// Clean universal fallback mood quadrants (zero personal artist or playlist names)
const DEFAULT_MOOD_QUADS = {
  tl: {
    key: 'tl',
    quadrant: 'surge',
    label: '呐喊',
    title: '呐喊 · 高能宣泄',
    hint: '高张力摇滚 / 现场失真 / 释放节拍',
    playlists: [],
    artists: [],
    directionText: '高能量、强张力、情绪释放与粗粝律动',
  },
  tr: {
    key: 'tr',
    quadrant: 'drive',
    label: '夜驾',
    title: '夜驾 · 都会律动',
    hint: '明快推进 / 复古律动 / 霓虹兜风',
    playlists: [],
    artists: [],
    directionText: '明亮推进、流畅节拍与都会律动',
  },
  bl: {
    key: 'bl',
    quadrant: 'tipsy',
    label: '微醺',
    title: '微醺 · 深夜慢拍',
    hint: '暖色氛围 / 慵懒迷幻 / 深夜独处',
    playlists: [],
    artists: [],
    directionText: '低能量、温润慵懒、私密浪漫与深夜情绪',
  },
  br: {
    key: 'br',
    quadrant: 'zen',
    label: '留白',
    title: '留白 · 清透专注',
    hint: '器乐心流 / 轻柔人声 / 安静留白',
    playlists: [],
    artists: [],
    directionText: '松弛通透、低干扰器乐声场与安静专注',
  },
};

const LIKED_PLAYLIST_NAME_RE =
  /喜欢的音乐$|^(我喜欢的音乐|红心歌单|红心|liked\s*songs|my\s*favorites?|favorites?)$/i;
const EXTRA_NON_MUSIC_RE = /播客|有声小说|相声|评书|脱口秀|英语学习|四六级|考研|新闻/i;
const LOW_SIGNAL_NOISE_RE = /快手|抖音|土嗨|喊麦|广场舞|DJ热歌/i;

const QUAD_SUBTITLES = {
  tl: '高能宣泄',
  tr: '都会律动',
  bl: '深夜慢拍',
  br: '清透专注',
};

const QUAD_TWO_CHAR_PREFIX = {
  tl: '高能',
  tr: '律动',
  bl: '深夜',
  br: '静心',
};

const QUAD_CUES = {
  tl: {
    moodCore: [
      /呐喊|宣泄|发泄|嘶吼|大酌|燃系|热血|狂躁|躁动|暴躁|硬核/i,
      /\b(surge|scream|shout|rage|angry|riot|raw|intense|hardcore)\b/i,
    ],
    strong: [
      /重金属|金属|朋克|失真|摇滚|说唱|嘻哈|地下|战歌|排位|健身|跑步|运动/i,
      /\b(rock|punk|metal|grunge|post[- ]?punk|rap|hip[- ]?hop|hiphop|trap|drill|hype|workout|gym|beast|noise|distortion)\b/i,
    ],
    medium: [
      /燃|燥|炸|核|现场|情绪/i,
      /\b(emo|heavy|alt[- ]?rock|math[- ]?rock|garage|live|freestyle|cypher)\b/i,
    ],
  },
  tr: {
    moodCore: [
      /夜驾|兜风|开车|公路|通勤|在路上|都会|霓虹|律动/i,
      /\b(drive|driving|roadtrip|cruise|night\s*drive|city\s*pop|citypop|groove|groovy)\b/i,
    ],
    strong: [
      /车载|复古|城市|电音|电子|舞曲|迪斯科|放克|轻快|节奏|动感|动漫|二次元|番剧/i,
      /\b(funk|disco|synthwave|synthpop|retrowave|vaporwave|electronic|edm|house|techno|dance|club|j-?pop|k-?pop|anime|op\s*\/\s*ed|upbeat|neon|retro)\b/i,
    ],
    medium: [
      /流行|提神|活力|晴天|夏日|阳光|日系|欧美|港风|粤语/i,
      /\b(pop|ost|op|ed|bounce|rhythm|vibe|80s|90s|road|turbo|rap|hip[- ]?hop)\b/i,
    ],
  },
  bl: {
    moodCore: [
      /微醺|小酌|微醉|喝酒|深夜|午夜|凌晨|夜色|慵懒|迷幻|树洞/i,
      /\b(tipsy|chill|chillout|midnight|late\s*night|in\s+my\s+mind|after\s+hours|lo-?fi|lofi)\b/i,
    ],
    strong: [
      /梦幻|浪漫|松弛|爵士|蓝调|灵魂|节奏布鲁斯|独立|情绪|忧郁|伤感|孤独|蒸汽|低保真/i,
      /\b(dream|dreamy|dream\s*pop|shoegaze|indie|soul|neo[- ]?soul|r&b|rnb|jazz|blues|melancholy|nostalgia|romantic|bedroom)\b/i,
    ],
    medium: [
      /氛围|夜晚|晚安|夜|下雨|雨|阴天|失恋|想念|回忆|怀旧|温柔|私密|暗调/i,
      /\b(night|rain|rainy|mood|moody|sad|lonely|slow|vapor|emo|vibes?)\b/i,
    ],
  },
  br: {
    moodCore: [
      /留白|安静|静心|平静|平和|宁静|专注|心流|冥想|助眠|睡眠|睡前/i,
      /\b(zen|peace|peaceful|calm|quiet|still|silence|focus|study|meditation|sleep|bedtime|deep\s*work)\b/i,
    ],
    strong: [
      /学习|工作|写代码|自习|阅读|读书|治愈|纯音|纯音乐|器乐|古典|钢琴|大提琴|小提琴|交响|民谣|木吉他|原声|轻音乐/i,
      /\b(ambient|instrumental|classical|piano|violin|cello|orchestra|folk|acoustic|coding|work|reading|healing|minimal|rose)\b/i,
    ],
    medium: [
      /放空|发呆|清晨|晨间|早晨|自然|森林|禅|白日梦|吉他/i,
      /\b(guitar|soft|gentle|post[- ]?rock|new\s*age|bossa|morning|tea|coffee|cafe|bloom)\b/i,
    ],
  },
};

const EXACT_LABEL_MAP = [
  [/^(呐喊|宣泄|发泄|嘶吼)$/i, '呐喊'],
  [/^(小酌|微醺|微醉|喝酒)$/i, '微醺'],
  [/^(drive|driving|夜驾|兜风|开车|公路)$/i, '夜驾'],
  [/^(peace|peaceful|zen|calm|留白|静心|安静|宁静)$/i, '留白'],
  [/^(emo|情绪)$/i, '情绪'],
  [/^(rap|hip[- ]?hop|hiphop|说唱|嘻哈)$/i, '说唱'],
  [/^(op\s*\/?\s*ed|anime|动漫|二次元)$/i, '二次元'],
];

const KEYWORD_LABEL_MAP = [
  [/古典|classical|交响|奏鸣曲|协奏曲/i, '古典'],
  [/钢琴|piano/i, '钢琴'],
  [/民谣|folk|木吉他|acoustic/i, '民谣'],
  [/二次元/i, '二次元'],
  [/动漫|番剧|anime|op\s*\/?\s*ed/i, '动漫'],
  [/重金属|金属|metal/i, '金属'],
  [/朋克|punk/i, '朋克'],
  [/摇滚|rock|后摇|乐队/i, '摇滚'],
  [/说唱|嘻哈|\brap\b|hip[- ]?hop|hiphop|trap/i, '说唱'],
  [/电音|电子|edm|house|techno|synthwave/i, '电音'],
  [/city\s*pop|citypop|迪斯科|disco|放克|funk|复古/i, '复古'],
  [/爵士|jazz/i, '爵士'],
  [/蓝调|blues|r&b|rnb|灵魂|soul/i, '蓝调'],
  [/lo-?fi|低保真/i, 'Lo-Fi'],
  [/日系|j-?pop|jpop/i, '日系'],
  [/韩语|韩系|k-?pop|kpop/i, '韩流'],
  [/欧美/i, '欧美'],
  [/粤语|港风/i, '港风'],
  [/器乐|纯音|纯音乐|instrumental|原声|\bost\b/i, '器乐'],
  [/专注|自习|学习|写代码|coding|study|focus/i, '专注'],
  [/治愈|healing/i, '治愈'],
  [/呐喊|宣泄|发泄|嘶吼/i, '呐喊'],
  [/燃系|热血|硬核|狂躁|躁动/i, '燃系'],
  [/夜驾|兜风|开车|公路|通勤|\bdrive\b/i, '夜驾'],
  [/微醺|小酌|微醉|喝酒/i, '微醺'],
  [/留白|安静|静心|宁静|\bpeace\b|\bzen\b/i, '留白'],
  [/emo|情绪|忧郁|伤感/i, '情绪'],
  [/迷幻|梦幻|shoegaze|dream/i, '迷幻'],
  [/独立|indie/i, '独立'],
  [/深夜|午夜|凌晨|night|midnight/i, '深夜'],
];

function roundPct(count, total) {
  if (!total) return 0;
  return Math.round((count / total) * 1000) / 10;
}

function getSongPlaylists(song) {
  if (Array.isArray(song?.fromPlaylists) && song.fromPlaylists.length) {
    return song.fromPlaylists.filter(Boolean);
  }
  return song?.fromPlaylist ? [song.fromPlaylist] : [];
}

function splitArtists(artistStr) {
  return String(artistStr || '')
    .split(/\s*\/\s*/)
    .map((s) => s.trim())
    .filter((s) => s && !UNKNOWN_ARTIST_RE.test(s));
}

function getSongYear(song) {
  const raw = song?.publishTime;
  if (raw === null || raw === undefined || raw === '') return null;
  const ts = Number(raw);
  if (!Number.isFinite(ts) || ts === 0 || ts === -1 || ts < -2208988800000) return null;
  const year = new Date(ts).getUTCFullYear();
  const maxYear = new Date().getUTCFullYear() + 1;
  if (year < 1900 || year > maxYear) return null;
  return year;
}

function getDecadeLabel(year) {
  if (year < 1980) return '1970s及以前';
  if (year < 1990) return '1980s';
  if (year < 2000) return '1990s';
  if (year < 2010) return '2000s';
  if (year < 2020) return '2010s';
  return '2020s';
}

function classifyPlaylists(playlists, user) {
  const list = Array.isArray(playlists) ? playlists : [];
  let ownerUid = user?.uid != null ? Number(user.uid) : null;

  if (ownerUid === null) {
    const explicitOwn = list.find((p) => p && p.isUserCreated === true && p.creatorUid != null);
    if (explicitOwn) {
      ownerUid = Number(explicitOwn.creatorUid);
    } else {
      const firstLiked = list.find((p) => p && p.isLiked && p.creatorUid != null);
      if (firstLiked) {
        ownerUid = Number(firstLiked.creatorUid);
      } else if (list[0]?.creatorUid != null) {
        ownerUid = Number(list[0].creatorUid);
      }
    }
  }

  let ownLikedAssigned = false;
  return list.map((p) => {
    let isUserCreated;
    if (typeof p.isUserCreated === 'boolean') {
      isUserCreated = p.isUserCreated;
    } else if (ownerUid !== null && p.creatorUid != null) {
      isUserCreated = Number(p.creatorUid) === ownerUid;
    } else {
      isUserCreated = Boolean(p.isLiked);
    }

    const isLiked = !ownLikedAssigned && Boolean(p.isLiked) && isUserCreated;
    if (isLiked) ownLikedAssigned = true;

    return {
      ...p,
      isUserCreated,
      isLiked,
    };
  });
}

function mapTagLanguageToBucket(rawLang) {
  const s = String(rawLang || '').trim().toLowerCase();
  if (!s) return null;
  if (s === 'zh' || s === 'yue' || /国语|华语|中文|粤语|chinese|mandarin|cantonese/.test(s)) return 'chinese';
  if (s === 'en' || /英语|英文|欧美|english|western/.test(s)) return 'western';
  if (s === 'ja' || s === 'jp' || /日语|日文|日本|japanese/.test(s)) return 'japanese';
  if (s === 'ko' || s === 'kr' || /韩语|韩文|韩国|korean/.test(s)) return 'korean';
  if (s === 'inst' || s === 'instrumental' || /纯音乐|纯器乐|器乐|轻音乐/.test(s)) return 'instrumental';
  return null;
}

function classifyLanguage(song, tag = null) {
  const fromTag = mapTagLanguageToBucket(tag?.language);
  if (fromTag) return fromTag;

  const name = String(song?.name || '');
  const artist = String(song?.artist || '');
  const album = String(song?.album || '');
  const combined = `${name} ${artist}`;
  const full = `${name} ${artist} ${album}`;
  const pls = getSongPlaylists(song);

  if (
    INSTRUMENTAL_TITLE_RE.test(name) ||
    INSTRUMENTAL_TITLE_RE.test(album) ||
    CLASSICAL_ARTIST_RE.test(artist) ||
    (pls.length > 0 && pls.every((pl) => INSTRUMENTAL_PLAYLIST_RE.test(pl)))
  ) {
    return 'instrumental';
  }

  if (KANA_RE.test(full) || JP_ARTIST_HINT_RE.test(artist)) {
    return 'japanese';
  }

  if (HANGUL_RE.test(full)) {
    return 'korean';
  }

  if (CJK_RE.test(combined)) {
    return 'chinese';
  }

  if (LATIN_RE.test(combined)) {
    return 'western';
  }

  if (CJK_RE.test(album)) {
    return 'chinese';
  }

  return 'other';
}

function pickDiverseTracks(tracks, maxCount) {
  if (!tracks.length || maxCount <= 0) return [];
  const chosen = [];
  const chosenIds = new Set();
  const seenPrimaryArtist = new Set();

  // First pass: one track per distinct primary artist
  for (const s of tracks) {
    if (chosen.length >= maxCount) break;
    const primary = splitArtists(s.artist)[0] || s.artist || '';
    if (!seenPrimaryArtist.has(primary)) {
      seenPrimaryArtist.add(primary);
      chosen.push(s);
      chosenIds.add(s.id);
    }
  }

  // Second pass: fill remaining slots preserving playlist order
  if (chosen.length < maxCount) {
    for (const s of tracks) {
      if (chosen.length >= maxCount) break;
      if (!chosenIds.has(s.id)) {
        chosen.push(s);
        chosenIds.add(s.id);
      }
    }
  }

  return chosen;
}

function unwrapTrackTags(trackTags) {
  if (!trackTags || typeof trackTags !== 'object') return null;
  if (trackTags.tracks && typeof trackTags.tracks === 'object') return trackTags.tracks;
  return trackTags;
}

function buildStratifiedSample({
  uniqueSongs,
  classifiedPlaylists,
  likedPlaylist,
  songsByPlaylist,
  topArtists,
  topOwnArtists,
  userPlaylistNames,
  trackTagsMap = null,
}) {
  const target = Math.min(TARGET_SAMPLE_SIZE, uniqueSongs.length);
  const picked = [];
  const pickedIds = new Set();

  const tryAdd = (song, stratum) => {
    if (!song || picked.length >= target || pickedIds.has(song.id)) return false;
    pickedIds.add(song.id);
    const tag = trackTagsMap ? trackTagsMap[String(song.id)] || trackTagsMap[song.id] || null : null;
    const genres = Array.isArray(tag?.genres) ? tag.genres.filter(Boolean).slice(0, 3) : [];
    const bpm = Number.isFinite(Number(tag?.bpm)) && Number(tag.bpm) > 0 ? Math.round(Number(tag.bpm)) : null;
    const artistBrief = typeof tag?.artistBrief === 'string' ? tag.artistBrief.replace(/\s+/g, ' ').trim() : '';
    picked.push({
      id: song.id,
      name: song.name,
      artist: song.artist,
      album: song.album || '',
      fromPlaylist: song.fromPlaylist || getSongPlaylists(song)[0] || '',
      fromPlaylists: getSongPlaylists(song),
      pop: typeof song.pop === 'number' ? song.pop : null,
      year: getSongYear(song),
      stratum,
      ...(genres.length ? { genres } : {}),
      ...(bpm !== null ? { bpm } : {}),
      ...(artistBrief ? { artistBrief } : {}),
    });
    return true;
  };

  // Stratum 1: Every self-created scene/mood playlist (excluding liked)
  const scenePls = classifiedPlaylists.filter((p) => p.isUserCreated && !p.isLiked);
  const perSceneCap = scenePls.length > 0 ? Math.max(5, Math.min(10, Math.floor(105 / scenePls.length))) : 0;
  for (const pl of scenePls) {
    const list = songsByPlaylist.get(pl.name) || [];
    const diverse = pickDiverseTracks(list, perSceneCap);
    for (const s of diverse) {
      tryAdd(s, `scene:${pl.name}`);
    }
  }

  // Stratum 2: Recent additions from Liked playlist (NetEase returns newest likes first)
  const likedSongs = likedPlaylist ? songsByPlaylist.get(likedPlaylist.name) || [] : [];
  if (likedSongs.length) {
    const recentPool = likedSongs.slice(0, Math.min(90, likedSongs.length));
    const recentArtistCount = new Map();
    let recentAdded = 0;
    const recentQuota = Math.min(42, Math.max(15, Math.floor(target * 0.16)));
    for (const s of recentPool) {
      if (recentAdded >= recentQuota) break;
      const primary = splitArtists(s.artist)[0] || s.artist || '';
      const cnt = recentArtistCount.get(primary) || 0;
      if (cnt >= 2) continue;
      if (tryAdd(s, 'liked:recent')) {
        recentArtistCount.set(primary, cnt + 1);
        recentAdded++;
      }
    }
  }

  // Stratum 3: Top artists coverage (own core artists first, then overall top 40)
  const artistBuckets = new Map();
  for (const s of uniqueSongs) {
    for (const a of splitArtists(s.artist)) {
      if (!artistBuckets.has(a)) artistBuckets.set(a, []);
      artistBuckets.get(a).push(s);
    }
  }

  const orderedArtistNames = [];
  const seenArtists = new Set();
  for (const a of [...topOwnArtists, ...topArtists]) {
    if (!seenArtists.has(a.name)) {
      seenArtists.add(a.name);
      orderedArtistNames.push(a.name);
    }
  }

  let artistAdded = 0;
  const artistQuota = Math.min(55, Math.floor(target * 0.22));
  for (const name of orderedArtistNames) {
    if (artistAdded >= artistQuota || picked.length >= target) break;
    const candidates = (artistBuckets.get(name) || []).filter((s) => !pickedIds.has(s.id));
    if (!candidates.length) continue;
    // Prefer tracks that appear in user-created playlists first
    candidates.sort((a, b) => {
      const aOwn = getSongPlaylists(a).some((p) => userPlaylistNames.has(p)) ? 1 : 0;
      const bOwn = getSongPlaylists(b).some((p) => userPlaylistNames.has(p)) ? 1 : 0;
      return bOwn - aOwn;
    });
    const perArtistLimit = artistAdded < 24 ? 2 : 1;
    let addedForThis = 0;
    for (const s of candidates) {
      if (addedForThis >= perArtistLimit || artistAdded >= artistQuota) break;
      if (tryAdd(s, 'top-artist')) {
        addedForThis++;
        artistAdded++;
      }
    }
  }

  // Stratum 4: Liked deep cuts (low-pop niche gems + evenly spaced across deeper history)
  if (likedSongs.length > 0 && picked.length < target) {
    const deepQuota = Math.min(55, target - picked.length);
    let deepAdded = 0;
    const deepArtistCount = new Map();

    // 4a. Low-pop niche gems from liked playlist (pop < 50)
    const nicheLiked = likedSongs
      .filter((s) => !pickedIds.has(s.id) && typeof s.pop === 'number' && s.pop < 50)
      .sort((a, b) => a.pop - b.pop);
    const nicheStep = Math.max(1, Math.floor(nicheLiked.length / 22));
    for (let i = 0; i < nicheLiked.length && deepAdded < Math.floor(deepQuota * 0.45); i += nicheStep) {
      const s = nicheLiked[i];
      const primary = splitArtists(s.artist)[0] || '';
      if ((deepArtistCount.get(primary) || 0) >= 2) continue;
      if (tryAdd(s, 'liked:deep-cut')) {
        deepArtistCount.set(primary, (deepArtistCount.get(primary) || 0) + 1);
        deepAdded++;
      }
    }

    // 4b. Evenly stratified historical span across deeper liked songs (index >= 60 or 25% mark)
    const deepStart = Math.min(Math.max(40, Math.floor(likedSongs.length * 0.25)), Math.max(0, likedSongs.length - 1));
    const deeperLiked = likedSongs.slice(deepStart).filter((s) => !pickedIds.has(s.id));
    if (deeperLiked.length > 0 && deepAdded < deepQuota) {
      const remaining = deepQuota - deepAdded;
      const stride = Math.max(1, deeperLiked.length / remaining);
      for (let k = 0; k < remaining && deepAdded < deepQuota; k++) {
        const idx = Math.min(deeperLiked.length - 1, Math.floor(k * stride));
        const s = deeperLiked[idx];
        const primary = splitArtists(s.artist)[0] || '';
        if ((deepArtistCount.get(primary) || 0) >= 2) continue;
        if (tryAdd(s, 'liked:archive')) {
          deepArtistCount.set(primary, (deepArtistCount.get(primary) || 0) + 1);
          deepAdded++;
        }
      }
    }
  }

  // Stratum 5: Top music collected playlists flavor + even fill to target
  if (picked.length < target) {
    const collectedPls = classifiedPlaylists.filter(
      (p) => !p.isUserCreated && !NON_MUSIC_PLAYLIST_RE.test(p.name || '')
    );
    for (const pl of collectedPls) {
      if (picked.length >= target) break;
      const list = (songsByPlaylist.get(pl.name) || []).filter((s) => !pickedIds.has(s.id));
      for (const s of pickDiverseTracks(list, 3)) {
        tryAdd(s, `collected:${pl.name}`);
      }
    }
  }

  // Final fill: user-created songs first (evenly spaced), then any remaining unique songs
  if (picked.length < target) {
    const remainingOwn = uniqueSongs.filter(
      (s) => !pickedIds.has(s.id) && getSongPlaylists(s).some((p) => userPlaylistNames.has(p))
    );
    const remainingOther = uniqueSongs.filter(
      (s) => !pickedIds.has(s.id) && !getSongPlaylists(s).some((p) => userPlaylistNames.has(p))
    );

    const fillFrom = (pool, label) => {
      if (!pool.length || picked.length >= target) return;
      const need = target - picked.length;
      const stride = Math.max(1, pool.length / need);
      for (let k = 0; k < pool.length && picked.length < target; k++) {
        const idx = Math.min(pool.length - 1, Math.floor(k * stride));
        tryAdd(pool[idx], label);
      }
      // If rounding/duplicates left slots open, scan linearly
      for (const s of pool) {
        if (picked.length >= target) break;
        tryAdd(s, label);
      }
    };

    fillFrom(remainingOwn, 'liked:fill');
    fillFrom(remainingOther, 'library:fill');
  }

  return picked;
}

function buildLibraryProfile(playlists = [], songs = [], options = {}) {
  const classifiedPlaylists = classifyPlaylists(playlists, options?.user);

  // Deduplicate songs defensively by id while preserving order & merging fromPlaylists
  const dedupMap = new Map();
  for (const raw of Array.isArray(songs) ? songs : []) {
    if (!raw || raw.id == null) continue;
    const pls = getSongPlaylists(raw);
    const existing = dedupMap.get(raw.id);
    if (!existing) {
      dedupMap.set(raw.id, {
        ...raw,
        fromPlaylist: raw.fromPlaylist || pls[0] || '',
        fromPlaylists: [...new Set(pls)],
      });
    } else {
      for (const plName of pls) {
        if (!existing.fromPlaylists.includes(plName)) {
          existing.fromPlaylists.push(plName);
        }
      }
    }
  }
  const uniqueSongs = Array.from(dedupMap.values());

  const userCreatedPlaylists = classifiedPlaylists.filter((p) => p.isUserCreated);
  const collectedPlaylistsRaw = classifiedPlaylists.filter((p) => !p.isUserCreated);
  const likedPlRaw = userCreatedPlaylists.find((p) => p.isLiked) || null;

  const userPlaylistNames = new Set(userCreatedPlaylists.map((p) => p.name));

  // Index songs by playlist name
  const songsByPlaylist = new Map();
  for (const s of uniqueSongs) {
    for (const plName of getSongPlaylists(s)) {
      if (!songsByPlaylist.has(plName)) songsByPlaylist.set(plName, []);
      songsByPlaylist.get(plName).push(s);
    }
  }

  let userCreatedSongCount = 0;
  let collectedOnlySongCount = 0;
  for (const s of uniqueSongs) {
    const pls = getSongPlaylists(s);
    if (pls.some((name) => userPlaylistNames.has(name))) {
      userCreatedSongCount++;
    } else {
      collectedOnlySongCount++;
    }
  }

  const likedPlaylist = likedPlRaw
    ? {
        id: likedPlRaw.id,
        name: likedPlRaw.name,
        trackCount: likedPlRaw.trackCount || 0,
        syncedTrackCount: (songsByPlaylist.get(likedPlRaw.name) || []).length,
      }
    : null;

  // 1. User-created scene/mood playlists inventory (excluding liked)
  const scenePlaylists = userCreatedPlaylists
    .filter((p) => !p.isLiked)
    .map((p) => {
      const matched = songsByPlaylist.get(p.name) || [];
      const rep = pickDiverseTracks(matched, 8);
      return {
        id: p.id,
        name: p.name,
        trackCount: p.trackCount || matched.length,
        syncedTrackCount: matched.length,
        playCount: p.playCount || 0,
        representativeTracks: rep.map((s) => `${s.name} - ${s.artist}`),
      };
    });

  const collectedPlaylists = collectedPlaylistsRaw.map((p) => {
    const matched = songsByPlaylist.get(p.name) || [];
    return {
      id: p.id,
      name: p.name,
      trackCount: p.trackCount || matched.length,
      syncedTrackCount: matched.length,
      isNonMusic: NON_MUSIC_PLAYLIST_RE.test(p.name || ''),
    };
  });

  // 2. Top 40 artists by song count & playlist breadth
  const artistStats = new Map();
  for (const s of uniqueSongs) {
    const songPls = getSongPlaylists(s);
    const inUserPl = songPls.some((name) => userPlaylistNames.has(name));
    const artists = splitArtists(s.artist);

    for (const artistName of artists) {
      let entry = artistStats.get(artistName);
      if (!entry) {
        entry = {
          name: artistName,
          songCount: 0,
          userSongCount: 0,
          playlistSet: new Set(),
          userPlaylistSet: new Set(),
        };
        artistStats.set(artistName, entry);
      }
      entry.songCount++;
      if (inUserPl) entry.userSongCount++;
      for (const plName of songPls) {
        entry.playlistSet.add(plName);
        if (userPlaylistNames.has(plName)) {
          entry.userPlaylistSet.add(plName);
        }
      }
    }
  }

  const allArtistEntries = Array.from(artistStats.values()).map((e) => ({
    name: e.name,
    songCount: e.songCount,
    userSongCount: e.userSongCount,
    playlistCount: Math.max(1, e.playlistSet.size),
    userPlaylistCount: e.userPlaylistSet.size,
    playlists: [
      ...Array.from(e.userPlaylistSet),
      ...Array.from(e.playlistSet).filter((p) => !e.userPlaylistSet.has(p)),
    ].slice(0, 5),
  }));

  const topArtists = [...allArtistEntries]
    .sort(
      (a, b) =>
        b.songCount - a.songCount ||
        b.userSongCount - a.userSongCount ||
        b.playlistCount - a.playlistCount ||
        a.name.localeCompare(b.name)
    )
    .slice(0, 40);

  const topOwnArtists = [...allArtistEntries]
    .filter((a) => a.userSongCount > 0)
    .sort(
      (a, b) =>
        b.userSongCount - a.userSongCount ||
        b.userPlaylistCount - a.userPlaylistCount ||
        b.songCount - a.songCount ||
        a.name.localeCompare(b.name)
    )
    .slice(0, 25);

  // Unwrap track-tags early so language stats prefer real trackTags[id].language over title regex fallback
  const trackTagsMap = unwrapTrackTags(options?.trackTags);

  // 3. Language distribution (prefers real trackTags[id].language, falls back to script/title heuristic)
  const langCounts = {
    chinese: 0,
    western: 0,
    japanese: 0,
    korean: 0,
    instrumental: 0,
    other: 0,
  };
  let taggedLanguageCount = 0;
  for (const s of uniqueSongs) {
    const tag = trackTagsMap ? trackTagsMap[String(s.id)] || trackTagsMap[s.id] || null : null;
    if (tag && mapTagLanguageToBucket(tag.language)) taggedLanguageCount++;
    const lang = classifyLanguage(s, tag);
    langCounts[lang]++;
  }
  const totalSongs = uniqueSongs.length;
  const languageDistribution = {
    chinese: { label: '华语', count: langCounts.chinese, pct: roundPct(langCounts.chinese, totalSongs) },
    western: { label: '欧美英文', count: langCounts.western, pct: roundPct(langCounts.western, totalSongs) },
    japanese: { label: '日语', count: langCounts.japanese, pct: roundPct(langCounts.japanese, totalSongs) },
    korean: { label: '韩语', count: langCounts.korean, pct: roundPct(langCounts.korean, totalSongs) },
    instrumental: {
      label: taggedLanguageCount > 0 ? '纯器乐' : '纯音乐估算',
      count: langCounts.instrumental,
      pct: roundPct(langCounts.instrumental, totalSongs),
    },
    other: { label: '其他', count: langCounts.other, pct: roundPct(langCounts.other, totalSongs) },
  };

  // 4. Mainstream vs niche/deep-cut distribution using pop scores
  let withPopCount = 0;
  let popSum = 0;
  let mainstreamCount = 0;
  let midTierCount = 0;
  let nicheCount = 0;
  for (const s of uniqueSongs) {
    if (typeof s.pop === 'number' && Number.isFinite(s.pop)) {
      withPopCount++;
      popSum += s.pop;
      if (s.pop >= 80) mainstreamCount++;
      else if (s.pop >= 40) midTierCount++;
      else nicheCount++;
    }
  }
  const popularityDistribution = {
    available: withPopCount > 0,
    withPopCount,
    unknownCount: totalSongs - withPopCount,
    avgPop: withPopCount > 0 ? Math.round((popSum / withPopCount) * 10) / 10 : null,
    mainstream: {
      label: '主流热曲 (pop >= 80)',
      count: mainstreamCount,
      pct: roundPct(mainstreamCount, withPopCount),
    },
    midTier: {
      label: '口碑中腰部 (pop 40-79)',
      count: midTierCount,
      pct: roundPct(midTierCount, withPopCount),
    },
    niche: {
      label: '小众深挖 (pop < 40)',
      count: nicheCount,
      pct: roundPct(nicheCount, withPopCount),
    },
  };

  // 5. Era / decade distribution where publishTime > 0
  const decadeCounts = new Map(DECADE_ORDER.map((d) => [d, 0]));
  let withEraCount = 0;
  for (const s of uniqueSongs) {
    const year = getSongYear(s);
    if (year !== null) {
      withEraCount++;
      const dec = getDecadeLabel(year);
      decadeCounts.set(dec, (decadeCounts.get(dec) || 0) + 1);
    }
  }
  const eraDistribution = {
    available: withEraCount > 0,
    withEraCount,
    unknownCount: totalSongs - withEraCount,
    buckets: DECADE_ORDER.map((decade) => {
      const count = decadeCounts.get(decade) || 0;
      return { decade, count, pct: roundPct(count, withEraCount) };
    }),
  };

  // 5b. Real genre & BPM statistics from track-tags.json when available
  const genreCounts = new Map();
  let taggedCount = 0;
  if (trackTagsMap) {
    for (const s of uniqueSongs) {
      const tag = trackTagsMap[String(s.id)] || trackTagsMap[s.id];
      if (!tag) continue;
      const gList = Array.isArray(tag.genres) ? tag.genres.filter(Boolean) : [];
      if (gList.length || (Number.isFinite(Number(tag.bpm)) && Number(tag.bpm) > 0) || tag.artistBrief) {
        taggedCount++;
      }
      for (const g of gList) {
        const clean = String(g).trim();
        if (clean) genreCounts.set(clean, (genreCounts.get(clean) || 0) + 1);
      }
    }
  }
  const topGenres = Array.from(genreCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 12)
    .map(([genre, count]) => ({ genre, count, pct: roundPct(count, taggedCount || totalSongs) }));
  const genreDistribution = {
    available: taggedCount > 0 && topGenres.length > 0,
    taggedCount,
    topGenres,
  };

  // 6. Stratified representative sample (~260 songs)
  const representativeSample = buildStratifiedSample({
    uniqueSongs,
    classifiedPlaylists,
    likedPlaylist,
    songsByPlaylist,
    topArtists,
    topOwnArtists,
    userPlaylistNames,
    trackTagsMap,
  });

  return {
    totalPlaylists: classifiedPlaylists.length,
    userCreatedCount: userCreatedPlaylists.length,
    collectedCount: collectedPlaylistsRaw.length,
    totalSongs,
    userCreatedSongCount,
    collectedOnlySongCount,
    likedPlaylist,
    scenePlaylists,
    collectedPlaylists,
    topArtists,
    topOwnArtists,
    languageDistribution,
    popularityDistribution,
    eraDistribution,
    genreDistribution,
    representativeSample,
  };
}

function formatAccountSignalsText(accountSignals) {
  if (!accountSignals) return '';
  let raw = '';
  if (typeof accountSignals === 'string') {
    raw = accountSignals;
  } else if (typeof accountSignals === 'object') {
    raw = String(accountSignals.summary || accountSignals.promptSummary || accountSignals.text || '');
  }
  return raw.trim().slice(0, 1800);
}

function buildDistillPrompt({
  user,
  profile,
  likedOnlyApplied = false,
  ownScenePlaylistsMeta = [],
  accountSignals = '',
}) {
  const nick = user?.nickname || '听众';
  const sig = (user?.signature || '').replace(/\s+/g, ' ').trim() || '无';

  const lang = profile.languageDistribution;
  const langLine = [
    lang.chinese,
    lang.western,
    lang.japanese,
    lang.korean,
    lang.instrumental,
  ]
    .map((b) => `${b.label} ${b.count}首(${b.pct}%)`)
    .join(' / ');

  const pop = profile.popularityDistribution;
  const popLine = pop.available
    ? `主流(pop>=80) ${pop.mainstream.count}首(${pop.mainstream.pct}%) / 中腰部(40-79) ${pop.midTier.count}首(${pop.midTier.pct}%) / 小众深挖(<40) ${pop.niche.count}首(${pop.niche.pct}%)，平均热度 ${pop.avgPop}`
    : '当前快照暂无 pop 热度字段（请在重新完整同步后进一步细化）';

  const era = profile.eraDistribution;
  const eraLine = era.available
    ? era.buckets
        .filter((b) => b.count > 0)
        .map((b) => `${b.decade} ${b.count}首(${b.pct}%)`)
        .join(' / ')
    : '当前快照暂无 publishTime 年代字段';

  const extraSceneMeta = Array.isArray(ownScenePlaylistsMeta) ? ownScenePlaylistsMeta.filter((p) => p && p.name) : [];
  let sceneLines;
  if (profile.scenePlaylists.length) {
    sceneLines = profile.scenePlaylists
      .map((pl) => {
        const tracksText = pl.representativeTracks.length
          ? pl.representativeTracks.join('；')
          : '（暂未拉取到明细，仅参考歌单命名与曲目数）';
        return `- 「${pl.name}」（共${pl.trackCount}首，已同步${pl.syncedTrackCount}首）：${tracksText}`;
      })
      .join('\n');
  } else if (likedOnlyApplied && extraSceneMeta.length > 0) {
    const namesSummary = extraSceneMeta.map((p) => `「${p.name}」(${p.trackCount || 0}首)`).join('、');
    sceneLines = `（本次曲目统计仅抽样红心歌单，未展开其他歌单单曲明细；听众另自建 ${extraSceneMeta.length} 个场景歌单：${namesSummary}——请如实参照这些歌单命名语境，严禁断言「暂无自建场景歌单」或「没有自建歌单」。）`;
  } else if (likedOnlyApplied) {
    sceneLines = '（本次仅对红心歌单范围进行抽样，未纳入其他自建或收藏歌单；请聚焦红心品味，切勿据此断言听众「暂无自建场景歌单」或「没有收藏歌单」。）';
  } else {
    sceneLines = '（当前账号以红心歌单为主，未建独立分场景歌单）';
  }

  const collectedMusicLines = profile.collectedPlaylists
    .filter((p) => !p.isNonMusic)
    .slice(0, 14)
    .map((p) => `${p.name}(${p.trackCount}首)`)
    .join('、');

  const collectedNonMusicLines = profile.collectedPlaylists
    .filter((p) => p.isNonMusic)
    .map((p) => `${p.name}(${p.trackCount}首)`)
    .join('、');

  const topOwnArtistsLine = profile.topOwnArtists.length
    ? profile.topOwnArtists
        .slice(0, 25)
        .map((a) => `${a.name}(自建${a.userSongCount}首/${a.userPlaylistCount}歌单)`)
        .join('、')
    : '（无）';

  const topArtistsLine = profile.topArtists
    .slice(0, 40)
    .map((a) => `${a.name}(${a.songCount}首/${a.playlistCount}单)`)
    .join('、');

  const genreDist = profile.genreDistribution;
  const genreLine =
    genreDist && genreDist.available && genreDist.topGenres.length
      ? `\n- 单曲实测曲风（已建档 ${genreDist.taggedCount} 首）：${genreDist.topGenres
          .slice(0, 10)
          .map((g) => `${g.genre} ${g.count}首(${g.pct}%)`)
          .join(' / ')}`
      : '';

  const accountSignalsText = formatAccountSignalsText(accountSignals);
  const accountSignalsSection = accountSignalsText
    ? `\n\n【网易云实时行为与近期偏好信号（历史底盘 × 近期增量 × 官方偏好 × 真实作息）】\n${accountSignalsText}`
    : '';

  const scopeNote = likedOnlyApplied
    ? '（注意：本次仅对红心歌单子集抽样统计，未统计非红心收藏歌单，切勿把未采样内容误写成「没有自建/收藏歌单」）'
    : '';

  const headerSection = `你是一位极具审美洞察力与唱片知识储备的资深私人电台策展人（参考高端独立电台与 Claudio-FM 的用户画像架构）。
请基于下面这位听众的完整网易云曲库统计与分层抽样，为他的私人 AI 电台蒸馏出三份高度个性化、有血有肉的 Markdown 档案，并以严格合法 JSON 返回。

【重要策展原则】
1. 听众的「自建歌单」与「喜欢的音乐」权重远高于「收藏的他人歌单」；收藏歌单中的英语学习/演讲/非音乐内容（如有）不可当作音乐审美，反而应列入审美边界或排除项。
2. 所有艺人、歌单、曲目坐标必须严格基于下方真实数据，禁止杜撰不存在的歌单或盲猜曲目。
3. 文字犀利、温润、有听觉画面感，拒绝空洞形容词和客服/鸡汤腔。

【听众基本档案】
- 昵称：${nick}
- 签名：${sig}
- 歌单总览：共 ${profile.totalPlaylists} 个歌单（自建 ${profile.userCreatedCount} 个，收藏 ${profile.collectedCount} 个）；去重曲库 ${profile.totalSongs} 首（自建歌单覆盖 ${profile.userCreatedSongCount} 首，仅收藏歌单 ${profile.collectedOnlySongCount} 首）${scopeNote}
- 红心歌单：${profile.likedPlaylist ? `${profile.likedPlaylist.name}（总计 ${profile.likedPlaylist.trackCount} 首，已同步 ${profile.likedPlaylist.syncedTrackCount} 首）` : '未识别'}
- 语种与器乐分布：${langLine}
- 主流度 / 深挖度分布：${popLine}
- 发行年代分布：${eraLine}${genreLine}

【自建场景/情绪歌单基因（最高权重）】
${sceneLines}

【自建曲库高频核心艺人（Top 25）】
${topOwnArtistsLine}

【全曲库高频艺人（Top 40，含跨歌单数）】
${topArtistsLine}

【收藏歌单参考（次级权重，用于观察延展兴趣）】
音乐类收藏：${collectedMusicLines || (likedOnlyApplied ? '（本次仅采样红心歌单，未展开收藏歌单）' : '无')}
${collectedNonMusicLines ? `非音乐/学习类收藏（勿当音乐品味）：${collectedNonMusicLines}` : ''}${accountSignalsSection}`;

  const footerSection = `
【输出要求】
只输出一个严格合法的 JSON 对象（不要在 JSON 外写任何解释、前言或结语；JSON 字符串内换行请使用 \\n 转义，不要使用未转义的英文双引号），包含三个字段：

{
  "taste": "完整的 Markdown 文本（精炼干练，严格控制在 1200~1800 中文字符），按以下标题顺序组织：\\n# 音乐品味档案\\n## 核心标签\\n（紧接标题下一行直接输出 10~14 个精炼风格/场景/听感标签，用中文逗号「，」分隔，单行输出，不加项目符号，用于 Profile Card 渲染）\\n## 审美底色与听歌人格\\n（4~6 句锋利、细腻、接地气的画像，结合真实歌单与艺人揭示他的听觉张力与精神坐标）\\n## 场景歌单基因地图\\n（逐一精炼解码他自建的核心场景/情绪歌单各自承载的氛围、声场与心理状态，每个歌单 1 句话）\\n## 语言、年代与声场质感\\n（结合真实比例简明拆解语种分布、年代跨度、小众深挖度，以及偏好的器乐、编曲与人声质感）\\n## 代表艺人坐标与锚点曲目\\n（精选 10~12 首来自曲库、跨情绪/跨语种/跨年代的标志性曲目，格式「- 歌名 - 歌手：一句话精准定位」）\\n## 审美边界（不放什么）\\n（3~5 条明确列出破坏氛围的雷区与轻微负向关键词，如油腻口水芭乐、短视频套路喊麦、非音乐播客/英语听力等）\\n## 分时段与情绪选曲策略\\n（覆盖 清晨唤醒 / 深度专注 / 午后松弛 / 傍晚时分 / 晚间微醺 / 深夜独处 六大时段，每时段 1 句，不要把傍晚写死为开车）\\n## 主播播报语气法则\\n（3~4 条具体可执行的电台主播语气指令：温润观察、克制留白、聊具体编曲/年代/歌单记忆，不擅自臆测听众正在开车或独处，严禁「为您推荐」「希望您喜欢」「接下来为您播放」等 AI 客服腔与空洞鸡汤）",
  "routines": "完整的 Markdown 文本（精炼在 400~650 中文字符），以 # 作息节律 开头，按这位听众的真实歌单与听歌习惯规划 6 个每日时段窗口（清晨唤醒 / 深度专注 / 午后松弛 / 傍晚时分 / 晚间小酌放松 / 深夜独处与宣泄），每个时段简洁写明时间段、能量节奏、优先调用的曲风与自建歌单、以及主播说话频率与风格（不要假定听众傍晚一定在开车）。",
  "moodRules": "完整的 Markdown 文本（精炼在 400~650 中文字符），以 # 情绪规则 开头，建立 8 组常见情绪/场景关键词映射（例如：累了/疲惫、专注/干活、微醺/小酌/大酌、夜驾/开车、发泄/烦躁/呐喊、下雨天/放空、睡前/失眠、提神/律动），每组简洁映射到这位听众真实的自建歌单、代表艺人/曲风与主播开口方式。"
}`;

  const baseOverhead = headerSection.length + footerSection.length + 120;
  const remainingBudget = Math.max(2500, MAX_PROMPT_CHARS - baseOverhead);

  const sampleLines = [];
  const seenBriefArtists = new Set();
  let sampleChars = 0;
  for (const s of profile.representativeSample) {
    const tag = s.fromPlaylist ? ` [${s.fromPlaylist}]` : '';
    const yr = s.year ? ` (${s.year})` : '';
    const metaParts = [];
    if (Array.isArray(s.genres) && s.genres.length) {
      metaParts.push(s.genres.slice(0, 2).join('/'));
    }
    if (Number.isFinite(Number(s.bpm)) && Number(s.bpm) > 0) {
      metaParts.push(`${Math.round(Number(s.bpm))}BPM`);
    }
    const primaryArtist = splitArtists(s.artist)[0] || '';
    if (s.artistBrief && (!primaryArtist || !seenBriefArtists.has(primaryArtist))) {
      if (primaryArtist) seenBriefArtists.add(primaryArtist);
      metaParts.push(s.artistBrief.slice(0, 36));
    }
    const extraMeta = metaParts.length ? ` | ${metaParts.join(' · ')}` : '';
    const line = `${s.name} - ${s.artist}${yr}${tag}${extraMeta}`;
    if (sampleChars + line.length + 1 > remainingBudget) break;
    sampleLines.push(line);
    sampleChars += line.length + 1;
  }

  return `${headerSection}

【全曲库分层代表抽样（共 ${sampleLines.length} 首，覆盖全部自建歌单、近期红心、核心艺人、深挖曲目与收藏风味）】
${sampleLines.join('\n')}
${footerSection}`;
}

function sanitizeJsonStringNewlines(jsonText) {
  let out = '';
  let inString = false;
  let escaped = false;

  for (let i = 0; i < jsonText.length; i++) {
    const ch = jsonText[i];
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
      } else if (ch === '\\') {
        out += ch;
        escaped = true;
      } else if (ch === '"') {
        out += ch;
        inString = false;
      } else if (ch === '\n') {
        out += '\\n';
      } else if (ch === '\r') {
        // strip raw CR inside JSON string
      } else if (ch === '\t') {
        out += '\\t';
      } else {
        out += ch;
      }
    } else {
      if (ch === '"') inString = true;
      out += ch;
    }
  }
  return out;
}

function normalizeMarkdownText(text) {
  let s = String(text || '').trim();
  if (!s) return '';
  s = s.replace(/\r\n/g, '\n');
  if (!s.includes('\n') && s.includes('\\n')) {
    s = s.replace(/\\n/g, '\n');
  }
  return s.trim();
}

function tryParseJsonObject(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;

  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) return null;

  const slice = candidate.slice(start, end + 1);
  try {
    const obj = JSON.parse(slice);
    return obj && typeof obj === 'object' ? obj : null;
  } catch {
    try {
      const repaired = sanitizeJsonStringNewlines(slice).replace(/,\s*([}\]])/g, '$1');
      const obj = JSON.parse(repaired);
      return obj && typeof obj === 'object' ? obj : null;
    } catch {
      return null;
    }
  }
}

function pickSceneName(profile, pattern, fallback) {
  const hit = (profile.scenePlaylists || []).find((p) => pattern.test(p.name));
  return hit ? `「${hit.name}」` : fallback;
}

function buildFallbackRoutines(profile, user) {
  const nick = user?.nickname || '听众';
  const topNames = (profile.topOwnArtists?.length ? profile.topOwnArtists : profile.topArtists || [])
    .slice(0, 6)
    .map((a) => a.name)
    .join('、');
  const drivePl = pickSceneName(profile, /drive|车|路/i, '律动感清晰的公路/摇滚选曲');
  const tipsyPl = pickSceneName(profile, /小酌|大酌|酒|醉/i, '微醺爵士与深夜 R&B');
  const focusPl = pickSceneName(profile, /peace|古典|in my mind|lofi/i, '器乐、古典与低打扰氛围曲目');
  const ventPl = pickSceneName(profile, /呐喊|情绪|rap/i, '另类摇滚与先锋说唱');

  return `# 作息节律

为 ${nick} 定制的每日六个电台时段节律${topNames ? `（核心坐标艺人：${topNames}）` : ''}：

## 07:30 - 10:00 · 清晨唤醒
- 能量与节奏：轻盈中速（85-108 BPM），暖调吉他、复古流行与清透人声，温和把听觉拉开。
- 优先来源：红心歌单中明亮通透的曲目与轻节奏独立音乐。
- 主播策略：简短报时与一句清晨问候，点到为止，不喋喋不休。

## 10:00 - 13:30 · 深度专注
- 能量与节奏：稳定、低人声干扰的器乐律动或绵长合成器铺底。
- 优先来源：${focusPl}、器乐摇滚、爵士放克与纯音乐。
- 主播策略：克制沉默为主（优先 silence 或极短 quick_touch），保护心流。

## 13:30 - 18:00 · 午后松弛
- 能量与节奏：慵懒摇摆的中低速律动，带一点阳光颗粒感或复古温度。
- 优先来源：爵士嘻哈、另类 R&B、City Pop 及自建日常歌单。
- 主播策略：适度穿插歌曲年代与编曲小细节，像老朋友随口分享唱片。

## 18:00 - 20:30 · 傍晚时分
- 能量与节奏：日落后的松弛过渡，贝斯与鼓点清晰推进，贴合渐暗的天色与城市晚风。
- 优先来源：${drivePl}、高张力电子、独立摇滚与节奏感说唱。
- 主播策略：自然衔接上一首余韵与下一首速度变化，只聊音乐与暮色空气，不擅自假定听众在开车。

## 20:30 - 23:00 · 傍晚小酌放松
- 能量与节奏：松弛、微醺、有呼吸感的慢拍与温暖铜管/合成器声场。
- 优先来源：${tipsyPl} 与高共鸣红心曲目。
- 主播策略：语速放缓，语气松弛贴耳，聊情绪质感而非说教。

## 23:00 - 02:30 · 深夜独处与宣泄
- 能量与节奏：深邃内省与情绪释放并行，允许暗色电子、情绪摇滚与私密慢歌交替。
- 优先来源：${ventPl}、深夜暗潮 R&B 及红心深挖遗珠。
- 主播策略：低声克制、留白充足，必要时让音乐自己说话。`;
}

function buildFallbackMoodRules(profile) {
  const drivePl = pickSceneName(profile, /drive/i, '动感推进曲库');
  const tipsyPl = pickSceneName(profile, /小酌|大酌/i, '微醺爵士/R&B');
  const ventPl = pickSceneName(profile, /呐喊/i, '高张力摇滚');
  const moodPl = pickSceneName(profile, /情绪|in my mind/i, '内省情绪曲库');
  const peacePl = pickSceneName(profile, /peace|古典/i, '古典与器乐');
  const rapPl = pickSceneName(profile, /rap/i, '说唱与律动');

  return `# 情绪规则

当听众说出以下情绪或场景关键词时，优先按对应策略切换选曲与播报：

- **累了 / 疲惫 / 电量见底**：降速减压，避开尖锐高频与密集鼓点；优先调用 ${peacePl} 与温柔低保真/氛围人声，主播轻声陪伴、少说两句。
- **专注 / 干活 / 写代码**：减少中文强叙事歌词干扰；切到器乐、迷幻放克、${peacePl} 或稳定节拍电子，串场极短甚至留白。
- **微醺 / 小酌 / 大酌 / 喝一杯**：切入 ${tipsyPl}、爵士嘻哈与慵懒暗调 R&B，注重贝斯厚度与气声质感，主播语速放慢、带午夜微醺松弛感。
- **夜驾 / 开车 / 在路上**：切入 ${drivePl} 与合成器流行/独立摇滚，强调向前推进的律动与开阔声场，串场带入夜色与街道画面。
- **发泄 / 烦躁 / 呐喊 / 堵得慌**：不强行安抚，直接给出口；调用 ${ventPl}、情绪摇滚与硬核 ${rapPl}，释放后再用一首温润曲目缓降着陆。
- **下雨天 / 阴天 / 放空 / 发呆**：调用 ${moodPl}、卧室独立、冷冽合成器与慢拍华语另类，保留忧郁与美感，不做廉价鼓励。
- **睡前 / 失眠 / 安静**：音量与动态收敛，选用 ${peacePl}、极简钢琴/弦乐与低语式独立民谣，主播低声收尾后进入静默连播。
- **提神 / 开心 / 律动 / 动起来**：切入 ${rapPl}、迷幻放克、复古迪斯科与明亮独立摇滚，鼓点清脆利落，主播语气轻快自然。`;
}

function buildFallbackTaste(profile, user) {
  const nick = user?.nickname || '听众';
  const artists = (profile.topOwnArtists?.length ? profile.topOwnArtists : profile.topArtists || []).slice(0, 10);
  const anchorTracks = (profile.representativeSample || []).slice(0, 10);
  const sceneText = (profile.scenePlaylists || [])
    .map((p) => `- **${p.name}**（${p.trackCount}首）：${p.representativeTracks.slice(0, 3).join('、') || '私人场景收藏'}`)
    .join('\n');

  return `# 音乐品味档案

## 核心标签
独立摇滚，爵士嘻哈，另类R&B，暗潮合成器，迷幻放克，先锋说唱，情绪摇滚，傍晚微醺，器乐氛围，千禧华语

## 审美底色与听歌人格
${nick} 的曲库共沉淀了 ${profile.totalSongs} 首曲目与 ${profile.userCreatedCount} 个自建歌单，呈现出鲜明的私人策展意识。他在街头律动与内省诗意之间游走自如，既需要扎实的贝斯与鼓点支撑行进感，也在深夜为情绪留出真实出口。高频核心艺人涵盖 ${artists.slice(0, 6).map((a) => a.name).join('、') || '多元独立音乐人'}，整体偏好有器乐质感、编曲层次与独立个性的作品。

## 场景歌单基因地图
${sceneText || '- 以红心曲库为核心延展至日常多场景听歌。'}

## 语言、年代与声场质感
- 语种分布：华语 ${profile.languageDistribution.chinese.pct}%、欧美英文 ${profile.languageDistribution.western.pct}%、日语 ${profile.languageDistribution.japanese.pct}%、韩语 ${profile.languageDistribution.korean.pct}%、纯音乐估算 ${profile.languageDistribution.instrumental.pct}%。
- 声场偏好兼具清亮吉他、复古合成器、温润铜管与颗粒感人声，既保留经典耐听锚点，也持续深挖非流水线小众曲目。

## 代表艺人坐标与锚点曲目
${anchorTracks.map((s) => `- ${s.name} - ${s.artist}：来自「${s.fromPlaylist || '个人曲库'}」的代表坐标。`).join('\n')}

## 审美边界（不放什么）
- 远离流水线甜腻口水芭乐、短视频套路化喊麦/土嗨 remix、空洞说教式励志神曲。
- 避免在音乐电台时段混入英语听力、演讲或纯口播音频。

## 分时段与情绪选曲策略
- 清晨唤醒：轻快独立流行与暖调律动温和开机。
- 深度专注：器乐摇滚、古典小品与低干扰合成器稳住心流。
- 午后松弛：爵士嘻哈、另类 R&B 与复古城市流行舒缓节奏。
- 傍晚时分：松弛推进的独立摇滚、City Pop 与暗潮电子衔接暮色节奏。
- 晚间微醺：慢拍爵士、微醺灵魂乐与温润人声卸下疲惫。
- 深夜独处：情绪摇滚、意识流说唱与私密冷调曲目安放思绪。

## 主播播报语气法则
- 保持温润、克制、不急不躁的老友电台感，从具体编曲、年代或歌单记忆切入。
- 严禁出现「为您推荐」「希望您喜欢」「接下来为您播放」等机械客服话术与空洞鸡汤。`;
}

function parseDistillResponse(rawText, profile, user) {
  const raw = String(rawText || '').trim();
  const parsed = tryParseJsonObject(raw);

  if (parsed) {
    const taste = normalizeMarkdownText(parsed.taste) || buildFallbackTaste(profile, user);
    const routines = normalizeMarkdownText(parsed.routines) || buildFallbackRoutines(profile, user);
    const moodRules = normalizeMarkdownText(parsed.moodRules || parsed.mood_rules) || buildFallbackMoodRules(profile);
    return { taste, routines, moodRules };
  }

  // Graceful fallback if the model returned plain Markdown instead of JSON
  const cleanedMd = raw.replace(/^```(?:markdown|md)?\s*/i, '').replace(/```\s*$/i, '').trim();
  if (cleanedMd) {
    // Check if all three documents were emitted sequentially with H1 headers
    const routinesMatch = cleanedMd.match(/(^|\n)(#\s*作息节律[\s\S]*?)(?=\n#\s*情绪规则|\s*$)/);
    const moodMatch = cleanedMd.match(/(^|\n)(#\s*情绪规则[\s\S]*$)/);
    let tastePart = cleanedMd;
    if (routinesMatch) {
      tastePart = tastePart.slice(0, routinesMatch.index).trim();
    } else if (moodMatch) {
      tastePart = tastePart.slice(0, moodMatch.index).trim();
    }

    const taste = normalizeMarkdownText(tastePart) || buildFallbackTaste(profile, user);
    const routines = routinesMatch
      ? normalizeMarkdownText(routinesMatch[2])
      : buildFallbackRoutines(profile, user);
    const moodRules = moodMatch
      ? normalizeMarkdownText(moodMatch[2])
      : buildFallbackMoodRules(profile);
    return { taste, routines, moodRules };
  }

  return {
    taste: buildFallbackTaste(profile, user),
    routines: buildFallbackRoutines(profile, user),
    moodRules: buildFallbackMoodRules(profile),
  };
}

function cloneQuadCorner(corner, key) {
  const base = DEFAULT_MOOD_QUADS[key];
  const src = corner && typeof corner === 'object' ? corner : {};
  const label = typeof src.label === 'string' && src.label.trim() ? src.label.trim() : base.label;
  const title = typeof src.title === 'string' && src.title.trim() ? src.title.trim() : base.title;
  const hint = typeof src.hint === 'string' && src.hint.trim() ? src.hint.trim() : base.hint;
  const directionText =
    typeof src.directionText === 'string' && src.directionText.trim()
      ? src.directionText.trim()
      : base.directionText;
  const playlists = Array.isArray(src.playlists)
    ? [...new Set(src.playlists.map((p) => String(p || '').trim()).filter(Boolean))]
    : [];
  const artists = Array.isArray(src.artists)
    ? [...new Set(src.artists.map((a) => String(a || '').trim()).filter(Boolean))]
    : [];

  return {
    key: base.key,
    quadrant: base.quadrant,
    label,
    title,
    hint,
    playlists,
    artists,
    directionText,
  };
}

function normalizeMoodQuads(raw) {
  const root = raw && typeof raw === 'object' ? raw : null;
  const quadSource = root && root.quads && typeof root.quads === 'object' ? root.quads : root;

  const tl = cloneQuadCorner(quadSource?.tl, 'tl');
  const tr = cloneQuadCorner(quadSource?.tr, 'tr');
  const bl = cloneQuadCorner(quadSource?.bl, 'bl');
  const br = cloneQuadCorner(quadSource?.br, 'br');

  const inferredPersonalized =
    typeof root?.personalized === 'boolean'
      ? root.personalized
      : [tl, tr, bl, br].some((q) => q.playlists.length > 0 || q.artists.length > 0);

  return {
    version: Number(root?.version) || 1,
    derivedAt: root?.derivedAt ?? null,
    sourcePlaylistsCount: Number(root?.sourcePlaylistsCount) || 0,
    personalized: inferredPersonalized,
    tl,
    tr,
    bl,
    br,
  };
}

function countPatternHits(text, patterns) {
  if (!text) return 0;
  let hits = 0;
  for (const re of patterns) {
    const globalRe = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
    const matches = text.match(globalRe);
    if (matches) hits += matches.length;
  }
  return hits;
}

function scoreTextForQuadrants(text) {
  const scores = { tl: 0, tr: 0, bl: 0, br: 0 };
  if (!text) return scores;
  for (const q of QUAD_KEYS) {
    const coreHits = countPatternHits(text, QUAD_CUES[q].moodCore);
    const strongHits = countPatternHits(text, QUAD_CUES[q].strong);
    const mediumHits = countPatternHits(text, QUAD_CUES[q].medium);
    // Diminishing returns prevent keyword-stuffed collected playlist titles from overpowering concise titles
    const coreVal = coreHits > 0 ? 5.2 + Math.min(1.5, (coreHits - 1) * 0.75) : 0;
    const strongVal = strongHits > 0 ? 3.8 + Math.min(1.4, (strongHits - 1) * 0.7) : 0;
    const mediumVal = mediumHits > 0 ? 1.8 + Math.min(0.8, (mediumHits - 1) * 0.4) : 0;
    scores[q] = Math.min(7.8, coreVal + strongVal * (coreHits > 0 ? 0.45 : 1) + mediumVal * 0.65);
  }
  return scores;
}

function scoreSongForQuadrants(song, { includePopTiebreaker = false } = {}) {
  const scores = { tl: 0, tr: 0, bl: 0, br: 0 };
  if (!song) return scores;
  const name = String(song.name || '');
  const artist = String(song.artist || '');
  const album = String(song.album || '');
  const combined = `${name} ${artist} ${album}`;

  const textScores = scoreTextForQuadrants(combined);
  for (const q of QUAD_KEYS) {
    scores[q] += textScores[q] * 0.32;
  }

  const lang = classifyLanguage(song);
  if (lang === 'instrumental') {
    scores.br += 2.6;
  } else if (lang === 'japanese') {
    scores.tr += 0.9;
  } else if (lang === 'korean') {
    scores.tr += 0.7;
  }

  if (/\b(remix|club|dance|ver\.?|tv\s*size|opening|ending)\b/i.test(name)) {
    scores.tr += 1.4;
  }
  if (/\b(live|freestyle|cypher|pt\.\d)\b|现场/i.test(name)) {
    scores.tl += 1.2;
  }
  if (/\b(acoustic|unplugged|piano|lullaby|prelude|nocturne|sonata)\b|钢琴|吉他|木吉他|纯音乐/i.test(combined)) {
    scores.br += 1.8;
  }
  if (/\b(night|midnight|rain|moon|blue|slow|dream|jazz|lofi|lo-fi|chill|wine)\b|夜|雨|月|梦|酒|醉|蓝调|爵士/i.test(combined)) {
    scores.bl += 1.4;
  }

  if (includePopTiebreaker && typeof song.pop === 'number' && Number.isFinite(song.pop)) {
    if (song.pop >= 85) scores.tr += 0.35;
    else if (song.pop > 0 && song.pop <= 35) scores.br += 0.25;
  }

  return scores;
}

function cleanPlaylistLabelText(name) {
  return String(name || '')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
    .replace(/[「」『』【】\[\]()（）<>《》|｜·•\\\/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function deriveCornerLabel(primaryName, qKey, usedLabels) {
  const fallback = DEFAULT_MOOD_QUADS[qKey].label;
  if (!primaryName) return fallback;

  const rawTrimmed = String(primaryName).trim();
  const cleaned = cleanPlaylistLabelText(rawTrimmed);
  let chosen = '';

  for (const [re, label] of EXACT_LABEL_MAP) {
    if (re.test(rawTrimmed) || re.test(cleaned)) {
      chosen = label;
      break;
    }
  }

  if (!chosen) {
    for (const [re, label] of KEYWORD_LABEL_MAP) {
      if (re.test(rawTrimmed) || re.test(cleaned)) {
        chosen = label;
        break;
      }
    }
  }

  if (!chosen && cleaned) {
    const compactCjk = cleaned.replace(/\s+/g, '');
    if (/^[\u4E00-\u9FFF]{2,4}$/.test(compactCjk)) {
      chosen = compactCjk;
    } else if (/^[A-Za-z0-9-]{2,5}$/.test(cleaned)) {
      chosen = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
    }
  }

  if (!chosen) chosen = fallback;
  if (usedLabels.has(chosen)) {
    chosen = usedLabels.has(fallback) ? chosen : fallback;
  }
  usedLabels.add(chosen);
  return chosen;
}

function buildCornerTitle(label, primaryName, qKey) {
  const defaultSub = QUAD_SUBTITLES[qKey] || '';
  if (!primaryName) return `${label} · ${defaultSub}`;

  const cleaned = cleanPlaylistLabelText(primaryName).replace(/\s+/g, ' ').trim();
  const compactCjk = cleaned.replace(/\s+/g, '');

  if (
    !cleaned ||
    cleaned.toLowerCase() === label.toLowerCase() ||
    compactCjk === label ||
    /^[A-Za-z0-9\s\-_&/.]+$/.test(cleaned) ||
    compactCjk.length > 8
  ) {
    return `${label} · ${defaultSub}`;
  }

  if (/^[\u4E00-\u9FFF]{2}$/.test(compactCjk)) {
    const prefix = QUAD_TWO_CHAR_PREFIX[qKey] || '';
    const sub = prefix && !compactCjk.startsWith(prefix) ? `${prefix}${compactCjk}` : compactCjk;
    return `${label} · ${sub}`;
  }

  if (/^[\u4E00-\u9FFF]{3,6}$/.test(compactCjk)) {
    return `${label} · ${compactCjk}`;
  }

  return `${label} · ${defaultSub}`;
}

function deriveMoodQuadsFromLibrary({ playlists = [], songs = [], user = null } = {}) {
  const classifiedPlaylists = classifyPlaylists(playlists, user);

  // Deduplicate songs while preserving multi-playlist membership
  const dedupMap = new Map();
  for (const raw of Array.isArray(songs) ? songs : []) {
    if (!raw || (!raw.name && raw.id == null)) continue;
    const key = raw.id != null ? `id:${raw.id}` : `na:${raw.name}::${raw.artist || ''}`;
    const pls = getSongPlaylists(raw);
    const existing = dedupMap.get(key);
    if (!existing) {
      dedupMap.set(key, {
        ...raw,
        fromPlaylist: raw.fromPlaylist || pls[0] || '',
        fromPlaylists: [...new Set(pls)],
      });
    } else {
      for (const plName of pls) {
        if (!existing.fromPlaylists.includes(plName)) {
          existing.fromPlaylists.push(plName);
        }
      }
    }
  }
  const uniqueSongs = Array.from(dedupMap.values());

  if (!uniqueSongs.length && !classifiedPlaylists.length) {
    return normalizeMoodQuads(null);
  }

  // Index songs by playlist name
  const songsByPlaylist = new Map();
  for (const s of uniqueSongs) {
    for (const plName of getSongPlaylists(s)) {
      if (!songsByPlaylist.has(plName)) songsByPlaylist.set(plName, []);
      songsByPlaylist.get(plName).push(s);
    }
  }

  // Combine explicit playlists with any playlist names referenced only inside songs
  const knownNames = new Set(classifiedPlaylists.map((p) => p.name));
  const combinedPlaylists = [...classifiedPlaylists];
  for (const [plName, plSongs] of songsByPlaylist.entries()) {
    if (!knownNames.has(plName)) {
      knownNames.add(plName);
      combinedPlaylists.push({
        id: null,
        name: plName,
        trackCount: plSongs.length,
        isLiked: LIKED_PLAYLIST_NAME_RE.test(plName),
        isUserCreated: true,
      });
    }
  }

  // Build candidate corner playlists (exclude non-music and broad liked pools)
  const candidates = [];
  for (const pl of combinedPlaylists) {
    const name = String(pl?.name || '').trim();
    if (!name) continue;
    if (NON_MUSIC_PLAYLIST_RE.test(name) || EXTRA_NON_MUSIC_RE.test(name)) continue;
    if (pl.isLiked || LIKED_PLAYLIST_NAME_RE.test(name)) continue;

    const plSongs = songsByPlaylist.get(name) || [];
    if (!plSongs.length && !(pl.trackCount > 0)) continue;

    const nameScores = scoreTextForQuadrants(name);
    const tagsText = Array.isArray(pl.tags) ? pl.tags.join(' ') : String(pl.tags || '');
    const descText = String(pl.description || '');
    const tagScores = scoreTextForQuadrants(tagsText);
    const descScores = scoreTextForQuadrants(descText);

    const songScoreSum = { tl: 0, tr: 0, bl: 0, br: 0 };
    let validArtistTracks = 0;
    for (const s of plSongs) {
      if (splitArtists(s.artist).length > 0) validArtistTracks++;
      const ss = scoreSongForQuadrants(s);
      for (const q of QUAD_KEYS) songScoreSum[q] += ss[q];
    }

    const isUserCreated = Boolean(pl.isUserCreated);
    const isLowSignalNoise = !isUserCreated && LOW_SIGNAL_NOISE_RE.test(name);
    const ownerMult = isUserCreated ? 3.2 : 1.0;
    const noisePenalty = isLowSignalNoise ? 0.2 : 1.0;
    // Reward playlists with a meaningful number of known-artist tracks while keeping small test fixtures viable
    const trackRichness =
      validArtistTracks >= 6
        ? 1.18 + Math.min(0.28, Math.log2(validArtistTracks) * 0.05)
        : validArtistTracks >= 4
          ? 1.05
          : validArtistTracks >= 2
            ? 0.88
            : plSongs.length > 0
              ? 0.72
              : 0.5;
    const cleanLen = cleanPlaylistLabelText(name).length;
    const conciseBonus = cleanLen >= 2 && cleanLen <= 6 ? 1.5 : 0;

    const rawMetaScores = { tl: 0, tr: 0, bl: 0, br: 0 };
    for (const q of QUAD_KEYS) {
      rawMetaScores[q] = nameScores[q] * 1.35 + tagScores[q] * 0.8 + descScores[q] * 0.35;
    }

    const scores = { tl: 0, tr: 0, bl: 0, br: 0 };
    for (const q of QUAD_KEYS) {
      const avgSongScore = plSongs.length ? Math.min(1.8, songScoreSum[q] / plSongs.length) : 0;
      const otherMaxMeta = Math.max(
        ...QUAD_KEYS.filter((k) => k !== q).map((k) => rawMetaScores[k])
      );
      const exclusivityBonus = rawMetaScores[q] > 0 && otherMaxMeta === 0 ? 1.4 : 0;
      const directMeta =
        rawMetaScores[q] +
        (nameScores[q] > 0 ? conciseBonus : 0) +
        exclusivityBonus;
      // Only allow song-level cues to qualify a playlist if meaningful (>= 0.45)
      const songComponent = directMeta > 0 ? avgSongScore * 0.45 : avgSongScore >= 0.45 ? avgSongScore : 0;
      const rawScore = directMeta + songComponent;
      scores[q] = rawScore > 0 ? rawScore * ownerMult * trackRichness * noisePenalty : 0;
    }

    candidates.push({
      name,
      isUserCreated,
      isLowSignalNoise,
      songs: plSongs,
      validArtistTracks,
      scores,
      directMetaScores: {
        tl: nameScores.tl + tagScores.tl,
        tr: nameScores.tr + tagScores.tr,
        bl: nameScores.bl + tagScores.bl,
        br: nameScores.br + tagScores.br,
      },
    });
  }

  // Exact globally optimal non-overlapping primary playlist assignment across top 6 per quadrant
  const topPerQuad = {};
  for (const q of QUAD_KEYS) {
    topPerQuad[q] = candidates
      .filter((c) => c.scores[q] > 0 && !c.isLowSignalNoise)
      .sort((a, b) => {
        const aOwnDirect = a.isUserCreated && a.directMetaScores[q] > 0 ? 1 : 0;
        const bOwnDirect = b.isUserCreated && b.directMetaScores[q] > 0 ? 1 : 0;
        if (bOwnDirect !== aOwnDirect) return bOwnDirect - aOwnDirect;
        const aDirect = a.directMetaScores[q] > 0 ? 1 : 0;
        const bDirect = b.directMetaScores[q] > 0 ? 1 : 0;
        if (bDirect !== aDirect) return bDirect - aDirect;
        return b.scores[q] - a.scores[q] || b.validArtistTracks - a.validArtistTracks;
      })
      .slice(0, 6);
    topPerQuad[q].push(null); // Allow leaving a quadrant unassigned if no distinct candidate fits
  }

  let bestComboScore = -1;
  let bestPrimary = { tl: null, tr: null, bl: null, br: null };

  const searchPrimary = (idx, chosen, usedNames, totalScore, matchedCount) => {
    if (idx === QUAD_KEYS.length) {
      // Slightly reward covering more quadrants so no corner is needlessly starved
      const effective = totalScore + matchedCount * 2.5;
      if (effective > bestComboScore) {
        bestComboScore = effective;
        bestPrimary = { ...chosen };
      }
      return;
    }
    const q = QUAD_KEYS[idx];
    for (const cand of topPerQuad[q]) {
      if (cand && usedNames.has(cand.name)) continue;
      if (cand) usedNames.add(cand.name);
      chosen[q] = cand;
      const ownDirectBonus = cand && cand.isUserCreated && cand.directMetaScores[q] > 0 ? 8.0 : 0;
      const directBonus = cand && cand.directMetaScores[q] > 0 ? 2.5 : 0;
      const addScore = cand ? cand.scores[q] + ownDirectBonus + directBonus : 0;
      searchPrimary(idx + 1, chosen, usedNames, totalScore + addScore, matchedCount + (cand ? 1 : 0));
      if (cand) usedNames.delete(cand.name);
    }
  };
  searchPrimary(0, {}, new Set(), 0, 0);

  // Assign up to 3 additional non-overlapping secondary playlists per quadrant (max 4 total)
  const quadPlaylists = { tl: [], tr: [], bl: [], br: [] };
  const assignedPlaylistNames = new Set();

  for (const q of QUAD_KEYS) {
    if (bestPrimary[q]) {
      quadPlaylists[q].push(bestPrimary[q]);
      assignedPlaylistNames.add(bestPrimary[q].name);
    }
  }

  const remainingCandidates = candidates
    .filter((c) => !assignedPlaylistNames.has(c.name) && !c.isLowSignalNoise)
    .map((c) => {
      let bestQ = null;
      let bestVal = 0;
      for (const q of QUAD_KEYS) {
        if (c.scores[q] > bestVal) {
          bestVal = c.scores[q];
          bestQ = q;
        }
      }
      return { cand: c, bestQ, bestVal };
    })
    .filter((item) => item.bestQ && item.bestVal >= 1.2)
    .sort((a, b) => {
      if (b.cand.isUserCreated !== a.cand.isUserCreated) {
        return b.cand.isUserCreated ? 1 : -1;
      }
      return b.bestVal - a.bestVal;
    });

  for (const { cand, bestQ } of remainingCandidates) {
    if (quadPlaylists[bestQ].length < 4) {
      // Skip collected playlists when this quadrant already has 3+ user-created playlists
      const ownCount = quadPlaylists[bestQ].filter((p) => p.isUserCreated).length;
      if (!cand.isUserCreated && ownCount >= 3) continue;
      quadPlaylists[bestQ].push(cand);
      assignedPlaylistNames.add(cand.name);
    }
  }

  // Fallback song-level clustering for quadrants with no matched playlists/songs (e.g. users with only Liked Songs)
  const musicSongs = uniqueSongs.filter((s) => {
    const pls = getSongPlaylists(s);
    return !pls.length || pls.some((p) => !NON_MUSIC_PLAYLIST_RE.test(p) && !EXTRA_NON_MUSIC_RE.test(p));
  });
  const fallbackSongsByQuad = { tl: [], tr: [], bl: [], br: [] };
  const needsSongFallback = QUAD_KEYS.some((q) => {
    const cnt = quadPlaylists[q].reduce((acc, c) => acc + c.validArtistTracks, 0);
    return cnt < 2;
  });

  if (needsSongFallback && musicSongs.length) {
    const assignedSongIds = new Set();
    for (const q of QUAD_KEYS) {
      for (const c of quadPlaylists[q]) {
        for (const s of c.songs) {
          if (s.id != null) assignedSongIds.add(s.id);
        }
      }
    }

    const poolSongs = musicSongs.filter((s) => s.id == null || !assignedSongIds.has(s.id));
    const scoredPool = (poolSongs.length ? poolSongs : musicSongs).map((s) => {
      const sc = scoreSongForQuadrants(s, { includePopTiebreaker: true });
      let bestQ = null;
      let bestVal = 0;
      for (const q of QUAD_KEYS) {
        if (sc[q] > bestVal) {
          bestVal = sc[q];
          bestQ = q;
        }
      }
      return { song: s, scores: sc, bestQ, bestVal };
    });

    for (const item of scoredPool) {
      if (item.bestQ && item.bestVal > 0) {
        fallbackSongsByQuad[item.bestQ].push(item.song);
      }
    }

    // If some quadrant still has 0 songs (e.g., all generic pop songs in 1 Liked playlist),
    // deterministically distribute remaining distinct-artist songs across uncovered quadrants
    const uncoveredQuads = QUAD_KEYS.filter(
      (q) =>
        quadPlaylists[q].reduce((acc, c) => acc + c.validArtistTracks, 0) === 0 &&
        fallbackSongsByQuad[q].length === 0
    );
    if (uncoveredQuads.length) {
      const unassigned = scoredPool
        .filter((item) => !item.bestQ || item.bestVal === 0)
        .map((item) => item.song);
      const source = unassigned.length ? unassigned : musicSongs;
      source.forEach((song, idx) => {
        const targetQ = uncoveredQuads[idx % uncoveredQuads.length];
        fallbackSongsByQuad[targetQ].push(song);
      });
    }
  }

  // Build final 4 corners
  const usedLabels = new Set();
  const usedHintArtists = new Set();
  const quads = {};
  let hasAnyPersonalizedData = false;

  for (const q of QUAD_KEYS) {
    const matchedPls = quadPlaylists[q];
    const primary = matchedPls[0] || null;
    const artistWeights = new Map();

    matchedPls.forEach((cand, idx) => {
      const tierWeight =
        idx === 0
          ? cand.isUserCreated
            ? 3.8
            : 1.6
          : cand.isUserCreated
            ? 1.5
            : 0.55;
      // Count per-artist frequency within this playlist using diminishing log weight
      // so one huge single-artist or collected playlist never drowns out the primary scene playlist
      const perPlFreq = new Map();
      for (const s of cand.songs) {
        for (const artistName of splitArtists(s.artist)) {
          perPlFreq.set(artistName, (perPlFreq.get(artistName) || 0) + 1);
        }
      }
      for (const [artistName, count] of perPlFreq.entries()) {
        const damped = 1 + Math.log2(count);
        artistWeights.set(artistName, (artistWeights.get(artistName) || 0) + damped * tierWeight);
      }
    });

    if (artistWeights.size < 4 && fallbackSongsByQuad[q].length) {
      const fbFreq = new Map();
      for (const s of fallbackSongsByQuad[q]) {
        for (const artistName of splitArtists(s.artist)) {
          fbFreq.set(artistName, (fbFreq.get(artistName) || 0) + 1);
        }
      }
      for (const [artistName, count] of fbFreq.entries()) {
        const damped = 1 + Math.log2(count);
        artistWeights.set(artistName, (artistWeights.get(artistName) || 0) + damped * 0.75);
      }
    }

    const sortedArtists = Array.from(artistWeights.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([name]) => name);

    const topArtists = sortedArtists.slice(0, 8);
    const playlistNames = matchedPls.map((c) => c.name).slice(0, 4);

    if (playlistNames.length > 0 || topArtists.length > 0) {
      hasAnyPersonalizedData = true;
    }

    const label = deriveCornerLabel(primary?.name || '', q, usedLabels);
    const title = buildCornerTitle(label, primary?.name || '', q);

    // Choose up to 3 hint artists, gently preferring distinct artists across corners when plenty exist
    let hintArtists = topArtists.slice(0, 3);
    if (topArtists.length >= 4) {
      const fresh = topArtists.filter((a) => !usedHintArtists.has(a));
      if (fresh.length >= 2) {
        hintArtists = [...fresh, ...topArtists.filter((a) => !fresh.includes(a))].slice(0, 3);
      }
    }
    for (const a of hintArtists) usedHintArtists.add(a);

    let hint;
    if (hintArtists.length >= 2) {
      hint = hintArtists.join(' / ');
    } else if (hintArtists.length === 1 && playlistNames.length) {
      hint = `${playlistNames[0]} / ${hintArtists[0]}`;
    } else if (hintArtists.length === 1) {
      hint = hintArtists[0];
    } else if (playlistNames.length) {
      hint = playlistNames.slice(0, 3).join(' / ');
    } else {
      hint = DEFAULT_MOOD_QUADS[q].hint;
    }

    const baseDir = DEFAULT_MOOD_QUADS[q].directionText;
    const dirClauses = [];
    if (playlistNames.length) {
      dirClauses.push(
        `参考歌单：${playlistNames
          .slice(0, 3)
          .map((p) => (p.startsWith('「') && p.endsWith('」') ? p : `「${p}」`))
          .join('')}`
      );
    }
    if (topArtists.length) {
      dirClauses.push(`代表艺人：${topArtists.slice(0, 4).join('、')}`);
    }
    const directionText = dirClauses.length ? `${baseDir}（${dirClauses.join('；')}）` : baseDir;

    quads[q] = {
      key: q,
      quadrant: DEFAULT_MOOD_QUADS[q].quadrant,
      label,
      title,
      hint,
      playlists: playlistNames,
      artists: topArtists,
      directionText,
    };
  }

  return {
    version: 1,
    derivedAt: Date.now(),
    sourcePlaylistsCount: candidates.length,
    personalized: hasAnyPersonalizedData,
    tl: quads.tl,
    tr: quads.tr,
    bl: quads.bl,
    br: quads.br,
  };
}

function filterLikedOnlyLibrary(playlists = [], songs = [], user = null) {
  const classified = classifyPlaylists(playlists, user);
  const likedPlaylists = classified.filter((p) => p && p.isLiked);
  if (!likedPlaylists.length) {
    return { playlists, songs, likedOnlyApplied: false };
  }
  const likedNames = new Set(likedPlaylists.map((p) => p.name).filter(Boolean));
  const likedSongs = (Array.isArray(songs) ? songs : []).filter((s) => {
    if (!s) return false;
    if (s.isLiked) return true;
    const pls = Array.isArray(s.fromPlaylists)
      ? s.fromPlaylists
      : s.fromPlaylist
        ? [s.fromPlaylist]
        : [];
    return pls.some((name) => likedNames.has(name));
  });
  if (!likedSongs.length) {
    return { playlists, songs, likedOnlyApplied: false };
  }
  return {
    playlists: likedPlaylists,
    songs: likedSongs,
    likedOnlyApplied: true,
  };
}

function extractOwnScenePlaylistsMeta(playlists = [], user = null) {
  const classified = classifyPlaylists(playlists, user);
  return classified
    .filter(
      (p) =>
        p &&
        p.isUserCreated &&
        !p.isLiked &&
        p.name &&
        !NON_MUSIC_PLAYLIST_RE.test(p.name) &&
        !EXTRA_NON_MUSIC_RE.test(p.name) &&
        !LOW_SIGNAL_NOISE_RE.test(p.name)
    )
    .map((p) => ({
      id: p.id,
      name: p.name,
      trackCount: Number(p.trackCount) || 0,
    }));
}

async function distillDeepTaste({
  user,
  playlists = [],
  songs = [],
  trackTags = null,
  callAgy,
  likedOnly = false,
  accountSignals = '',
}) {
  if (typeof callAgy !== 'function') {
    throw new Error('distillDeepTaste requires a callAgy function');
  }

  const scoped = likedOnly ? filterLikedOnlyLibrary(playlists, songs, user) : { playlists, songs, likedOnlyApplied: false };
  const ownScenePlaylistsMeta = scoped.likedOnlyApplied ? extractOwnScenePlaylistsMeta(playlists, user) : [];
  const profile = buildLibraryProfile(scoped.playlists, scoped.songs, { user, trackTags });
  const moodQuads = deriveMoodQuadsFromLibrary({ playlists: scoped.playlists, songs: scoped.songs, user });
  const prompt = buildDistillPrompt({
    user,
    profile,
    likedOnlyApplied: scoped.likedOnlyApplied,
    ownScenePlaylistsMeta,
    accountSignals,
  });
  const raw = await callAgy(prompt, { effort: 'low', timeoutMs: 180000 });
  const { taste, routines, moodRules } = parseDistillResponse(raw, profile, user);

  return {
    taste,
    routines,
    moodRules,
    moodQuads,
    profile,
    likedOnlyApplied: scoped.likedOnlyApplied,
  };
}

module.exports = {
  DEFAULT_MOOD_QUADS,
  getSongYear,
  normalizeMoodQuads,
  deriveMoodQuadsFromLibrary,
  buildLibraryProfile,
  buildDistillPrompt,
  filterLikedOnlyLibrary,
  distillDeepTaste,
};
