const NON_MUSIC_PLAYLIST_RE = /英语磨耳朵|英语演讲|BBC|TED|听力|有声书|白噪音|助眠雨声/i;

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
  const ts = Number(song?.publishTime);
  if (!Number.isFinite(ts) || ts <= 0) return null;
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

function classifyLanguage(song) {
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

function buildStratifiedSample({
  uniqueSongs,
  classifiedPlaylists,
  likedPlaylist,
  songsByPlaylist,
  topArtists,
  topOwnArtists,
  userPlaylistNames,
}) {
  const target = Math.min(TARGET_SAMPLE_SIZE, uniqueSongs.length);
  const picked = [];
  const pickedIds = new Set();

  const tryAdd = (song, stratum) => {
    if (!song || picked.length >= target || pickedIds.has(song.id)) return false;
    pickedIds.add(song.id);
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

  // 3. Script / language distribution estimate
  const langCounts = {
    chinese: 0,
    western: 0,
    japanese: 0,
    korean: 0,
    instrumental: 0,
    other: 0,
  };
  for (const s of uniqueSongs) {
    const lang = classifyLanguage(s);
    langCounts[lang]++;
  }
  const totalSongs = uniqueSongs.length;
  const languageDistribution = {
    chinese: { label: '华语', count: langCounts.chinese, pct: roundPct(langCounts.chinese, totalSongs) },
    western: { label: '欧美英文', count: langCounts.western, pct: roundPct(langCounts.western, totalSongs) },
    japanese: { label: '日语', count: langCounts.japanese, pct: roundPct(langCounts.japanese, totalSongs) },
    korean: { label: '韩语', count: langCounts.korean, pct: roundPct(langCounts.korean, totalSongs) },
    instrumental: {
      label: '纯音乐估算',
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

  // 6. Stratified representative sample (~260 songs)
  const representativeSample = buildStratifiedSample({
    uniqueSongs,
    classifiedPlaylists,
    likedPlaylist,
    songsByPlaylist,
    topArtists,
    topOwnArtists,
    userPlaylistNames,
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
    representativeSample,
  };
}

function buildDistillPrompt({ user, profile }) {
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

  const sceneLines = profile.scenePlaylists.length
    ? profile.scenePlaylists
        .map((pl) => {
          const tracksText = pl.representativeTracks.length
            ? pl.representativeTracks.join('；')
            : '（暂未拉取到明细，仅参考歌单命名与曲目数）';
          return `- 「${pl.name}」（共${pl.trackCount}首，已同步${pl.syncedTrackCount}首）：${tracksText}`;
        })
        .join('\n')
    : '（暂无自建场景歌单）';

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

  const headerSection = `你是一位极具审美洞察力与唱片知识储备的资深私人电台策展人（参考高端独立电台与 Claudio-FM 的用户画像架构）。
请基于下面这位听众的完整网易云曲库统计与分层抽样，为他的私人 AI 电台蒸馏出三份高度个性化、有血有肉的 Markdown 档案，并以严格合法 JSON 返回。

【重要策展原则】
1. 听众的「自建歌单」与「喜欢的音乐」权重远高于「收藏的他人歌单」；收藏歌单中的英语学习/演讲/非音乐内容（如有）不可当作音乐审美，反而应列入审美边界或排除项。
2. 所有艺人、歌单、曲目坐标必须严格基于下方真实数据，禁止杜撰不存在的歌单或盲猜曲目。
3. 文字犀利、温润、有听觉画面感，拒绝空洞形容词和客服/鸡汤腔。

【听众基本档案】
- 昵称：${nick}
- 签名：${sig}
- 歌单总览：共 ${profile.totalPlaylists} 个歌单（自建 ${profile.userCreatedCount} 个，收藏 ${profile.collectedCount} 个）；去重曲库 ${profile.totalSongs} 首（自建歌单覆盖 ${profile.userCreatedSongCount} 首，仅收藏歌单 ${profile.collectedOnlySongCount} 首）
- 红心歌单：${profile.likedPlaylist ? `${profile.likedPlaylist.name}（总计 ${profile.likedPlaylist.trackCount} 首，已同步 ${profile.likedPlaylist.syncedTrackCount} 首）` : '未识别'}
- 语种与器乐估算：${langLine}
- 主流度 / 深挖度分布：${popLine}
- 发行年代分布：${eraLine}

【自建场景/情绪歌单基因（最高权重）】
${sceneLines}

【自建曲库高频核心艺人（Top 25）】
${topOwnArtistsLine}

【全曲库高频艺人（Top 40，含跨歌单数）】
${topArtistsLine}

【收藏歌单参考（次级权重，用于观察延展兴趣）】
音乐类收藏：${collectedMusicLines || '无'}
${collectedNonMusicLines ? `非音乐/学习类收藏（勿当音乐品味）：${collectedNonMusicLines}` : ''}`;

  const footerSection = `
【输出要求】
只输出一个严格合法的 JSON 对象（不要在 JSON 外写任何解释、前言或结语；JSON 字符串内换行请使用 \\n 转义，不要使用未转义的英文双引号），包含三个字段：

{
  "taste": "完整的 Markdown 文本（精炼干练，严格控制在 1200~1800 中文字符），按以下标题顺序组织：\\n# 音乐品味档案\\n## 核心标签\\n（紧接标题下一行直接输出 10~14 个精炼风格/场景/听感标签，用中文逗号「，」分隔，单行输出，不加项目符号，用于 Profile Card 渲染）\\n## 审美底色与听歌人格\\n（4~6 句锋利、细腻、接地气的画像，结合真实歌单与艺人揭示他的听觉张力与精神坐标）\\n## 场景歌单基因地图\\n（逐一精炼解码他自建的核心场景/情绪歌单各自承载的氛围、声场与心理状态，每个歌单 1 句话）\\n## 语言、年代与声场质感\\n（结合真实比例简明拆解语种分布、年代跨度、小众深挖度，以及偏好的器乐、编曲与人声质感）\\n## 代表艺人坐标与锚点曲目\\n（精选 10~12 首来自曲库、跨情绪/跨语种/跨年代的标志性曲目，格式「- 歌名 - 歌手：一句话精准定位」）\\n## 审美边界（不放什么）\\n（3~5 条明确列出破坏氛围的雷区与轻微负向关键词，如油腻口水芭乐、短视频套路喊麦、非音乐播客/英语听力等）\\n## 分时段与情绪选曲策略\\n（覆盖 清晨唤醒 / 深度专注 / 午后松弛 / 通勤夜驾 / 傍晚微醺 / 深夜独处 六大时段，每时段 1 句）\\n## 主播播报语气法则\\n（3~4 条具体可执行的电台主播语气指令：温润观察、克制留白、聊具体编曲/年代/歌单记忆，严禁「为您推荐」「希望您喜欢」「接下来为您播放」等 AI 客服腔与空洞鸡汤）",
  "routines": "完整的 Markdown 文本（精炼在 400~650 中文字符），以 # 作息节律 开头，按这位听众的真实歌单与听歌习惯规划 6 个每日时段窗口（清晨唤醒 / 深度专注 / 午后松弛 / 通勤与夜驾 / 傍晚小酌放松 / 深夜独处与宣泄），每个时段简洁写明时间段、能量节奏、优先调用的曲风与自建歌单、以及主播说话频率与风格。",
  "moodRules": "完整的 Markdown 文本（精炼在 400~650 中文字符），以 # 情绪规则 开头，建立 8 组常见情绪/场景关键词映射（例如：累了/疲惫、专注/干活、微醺/小酌/大酌、夜驾/开车、发泄/烦躁/呐喊、下雨天/放空、睡前/失眠、提神/律动），每组简洁映射到这位听众真实的自建歌单、代表艺人/曲风与主播开口方式。"
}`;

  const baseOverhead = headerSection.length + footerSection.length + 120;
  const remainingBudget = Math.max(2500, MAX_PROMPT_CHARS - baseOverhead);

  const sampleLines = [];
  let sampleChars = 0;
  for (const s of profile.representativeSample) {
    const tag = s.fromPlaylist ? ` [${s.fromPlaylist}]` : '';
    const yr = s.year ? ` (${s.year})` : '';
    const line = `${s.name} - ${s.artist}${yr}${tag}`;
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

## 18:00 - 20:30 · 通勤与夜驾
- 能量与节奏：推进感强、贝斯与鼓点扎实的城市行进曲，贴合晚风与车灯。
- 优先来源：${drivePl}、高张力电子、独立摇滚与节奏感说唱。
- 主播策略：自然衔接上一首余韵与下一首速度变化，带出在路上的画面感。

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
独立摇滚，爵士嘻哈，另类R&B，暗潮合成器，迷幻放克，先锋说唱，情绪摇滚，微醺夜驾，器乐氛围，千禧华语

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
- 通勤夜驾：强推进感独立摇滚与暗潮电子铺开路感。
- 傍晚微醺：慢拍爵士、微醺灵魂乐与温润人声卸下疲惫。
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

async function distillDeepTaste({ user, playlists = [], songs = [], callAgy }) {
  if (typeof callAgy !== 'function') {
    throw new Error('distillDeepTaste requires a callAgy function');
  }

  const profile = buildLibraryProfile(playlists, songs, { user });
  const prompt = buildDistillPrompt({ user, profile });
  const raw = await callAgy(prompt, { effort: 'low', timeoutMs: 180000 });
  const { taste, routines, moodRules } = parseDistillResponse(raw, profile, user);

  return {
    taste,
    routines,
    moodRules,
    profile,
  };
}

module.exports = {
  buildLibraryProfile,
  distillDeepTaste,
};
