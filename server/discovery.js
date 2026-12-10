/**
 * [INPUT]: 依赖 server/netease.js 相似/日推/漫游接口、server/rotation.js 冷却与加权抽样、server/stations.js 站点模型与 server/state.js 日缓存
 * [OUTPUT]: 提供 STATION_SIMI_TTL_MS / FM_TTL_MS / FRESH_MIN_REMAINING / TARGET_POOL_SIZE / normTitleArtistKey / getDiscoveryPool / clearDiscoveryCaches
 * [POS]: 歌单外三路新歌拓展池（频点相似 60% + 每日推荐 30% + 私人漫游 10%），按 stationId 缓存并支持 108.0 新声红心种子动态轮换
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

const state = require('./state');
const netease = require('./netease');
const rotation = require('./rotation');
const stations = require('./stations');

const STATION_SIMI_TTL_MS = 30 * 60 * 1000;
const STATION_SIMI_MAX = 48;
const FM_TTL_MS = 20 * 60 * 1000;
const FM_MAX = 12;
const FRESH_MIN_REMAINING = 12;
const MIN_DURATION_MS = 60 * 1000;
const TARGET_POOL_SIZE = 36;
const API_CONCURRENCY = 2;

const NON_MUSIC_PLAYLIST_RE =
  /英语磨耳朵|英语演讲|(?<![A-Za-z])(?:BBC|TED)(?![A-Za-z])|听力|有声书|白噪音|助眠雨声/i;
const HIGH_ENERGY_POLLUTANT_RE =
  /重金属|金属|朋克|硬核|说唱|嘻哈|蹦迪|夜店|电音|狂躁|战歌|炸裂|摇滚现场|土嗨|DJ版|\b(metal|heavy\s*metal|punk|hardcore|rap|hip[- ]?hop|trap|drill|edm|dubstep|techno|hardstyle|club|rave|remix|rage|screamo|rock)\b/i;
const LOW_ENERGY_CALM_RE =
  /助眠|纯音乐|冥想|催眠|古典钢琴|轻音乐|摇篮曲|白噪音|\b(sleep|meditation|lullaby|nocturne|ambient|minimal|classical|piano\s+solo)\b/i;

function isPersonalStationId(stationId, stationObj = null) {
  if (stationObj?.kind === 'personal') return true;
  return /^s[1-5]$/.test(String(stationId || '').trim().toLowerCase());
}

function estimateDiscoveryTrackEnergy(track, trackTagsMap = null) {
  const tag = trackTagsMap && (trackTagsMap[String(track?.id)] || trackTagsMap[track?.id]);
  const tagEnergy = state.toFiniteOrNull(tag?.energy);
  if (tagEnergy !== null) {
    return tagEnergy;
  }
  const text = `${track?.name || ''} ${track?.artist || ''} ${track?.album || ''}`;
  if (HIGH_ENERGY_POLLUTANT_RE.test(text)) return 0.86;
  if (LOW_ENERGY_CALM_RE.test(text)) return 0.20;
  return null;
}

function passesStationVibeGate(track, stationObj, trackTagsMap = null) {
  if (!stationObj || stationObj.kind !== 'personal') return true;
  const stationEnergy = state.toFiniteOrNull(stationObj.energy);
  if (stationEnergy === null) return true;

  const text = `${track?.name || ''} ${track?.artist || ''} ${track?.album || ''}`;
  const tag = trackTagsMap && (trackTagsMap[String(track?.id)] || trackTagsMap[track?.id]);
  const estEnergy = estimateDiscoveryTrackEnergy(track, trackTagsMap);

  // Protect low-energy calm stations (s1/s2, energy <= 0.45) from high-energy pollutants
  if (stationEnergy <= 0.45) {
    if (estEnergy !== null && estEnergy - stationEnergy > 0.30) return false;
    if (HIGH_ENERGY_POLLUTANT_RE.test(text)) return false;
    if (
      /\b(?:hip[\s-]?hop|rap|trap|edm|dj|club|metal|punk|hardcore|techno|dubstep)\b|说唱|嘻哈|电音|舞曲|重金属|朋克|蹦迪|夜店|车载/i.test(
        text
      )
    ) {
      return false;
    }
    if (tag && /^(rock_punk_metal|hiphop_rap|electronic_groove)$/.test(String(tag.clusterHint || ''))) return false;
  }

  // Protect high-energy stations (s5, energy >= 0.80) from sleep/classical lullabies
  if (stationEnergy >= 0.80) {
    if (estEnergy !== null && stationEnergy - estEnergy > 0.45) return false;
    if (LOW_ENERGY_CALM_RE.test(text)) return false;
  }

  // General energy band check when explicit energy tag is known
  const tagEnergy = state.toFiniteOrNull(tag?.energy);
  if (tagEnergy !== null && Math.abs(tagEnergy - stationEnergy) > 0.35) {
    return false;
  }

  return true;
}

const stationSimilarCache = new Map(); // stationId -> { ts, tracks }
const freshUsedSeedIds = new Set();
let fmCache = { ts: 0, tracks: [] };

function localDateKey(ts = Date.now()) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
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

async function runWithConcurrency(items, concurrency, workerFn) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return [];
  const limit = Math.max(1, Math.min(concurrency, list.length));
  const results = new Array(list.length);
  let cursor = 0;

  async function run() {
    while (cursor < list.length) {
      const i = cursor++;
      results[i] = await workerFn(list[i], i);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => run()));
  return results;
}

function resolveStationsArray(stationsArg) {
  if (Array.isArray(stationsArg)) return stationsArg;
  if (Array.isArray(stationsArg?.stations)) return stationsArg.stations;
  return [];
}

function selectSeeds({
  stationId = 'now',
  station = null,
  stations: stationsArg = null,
  playlists = [],
  songs = [],
  plays = [],
  rotationCtx = null,
  excludeSeedIds = null,
  rng = Math.random,
}) {
  const songList = Array.isArray(songs) ? songs : [];
  if (!songList.length) return [];

  const stationsList = resolveStationsArray(stationsArg);
  const stationObj = station || stationsList.find((s) => s && s.id === stationId) || null;

  // 1. Personal station (s1..s5): draw seeds directly from station-bound tracks
  if (stationId !== 'now' && stationId !== 'fresh' && stationObj?.trackIds?.length) {
    const boundIds = new Set(stationObj.trackIds.map(String));
    const boundSongs = songList.filter((s) => boundIds.has(String(s.id)));
    const pool = boundSongs.length ? boundSongs : songList;
    return rotation.weightedSample(
      pool,
      Math.min(3, pool.length),
      (s) => Math.max(0.2, rotation.weightOf(s, rotationCtx)),
      rng
    );
  }

  // 2. 108.0 新声 ('fresh'): dynamic liked-seed rotation across distinct personal clusters
  if (stationId === 'fresh') {
    const liked = stations.getLikedSongs(songList, playlists);
    const likedPool = liked.length ? liked : songList;
    const excluded = excludeSeedIds instanceof Set ? excludeSeedIds : new Set();

    let available = likedPool.filter((s) => !excluded.has(String(s.id)));
    if (available.length < 3 && excluded.size > 0) {
      excluded.clear();
      available = likedPool;
    }

    const picked = [];
    const pickedIds = new Set();
    const usedArtists = new Set();
    const byId = new Map(available.map((s) => [String(s.id), s]));

    // Prefer drawing 1 seed per distinct personal cluster for wide aesthetic coverage
    const personalClusters = rotation.shuffle(
      stationsList.filter((st) => st && st.kind === 'personal' && Array.isArray(st.trackIds) && st.trackIds.length),
      rng
    );
    for (const cluster of personalClusters) {
      if (picked.length >= 3) break;
      const clusterAvail = cluster.trackIds
        .map((id) => byId.get(String(id)))
        .filter((s) => s && !pickedIds.has(String(s.id)));
      if (!clusterAvail.length) continue;
      const [chosen] = rotation.weightedSample(
        clusterAvail,
        1,
        (s) => {
          const popVal = state.toFiniteOrNull(s.pop);
          return Math.max(0.25, ((popVal !== null && popVal > 0 ? popVal : 50) / 50) * rotation.weightOf(s, rotationCtx));
        },
        rng
      );
      if (chosen) {
        picked.push(chosen);
        pickedIds.add(String(chosen.id));
        const primary = rotation.splitArtists(chosen.artist)[0];
        if (primary) usedArtists.add(primary);
      }
    }

    // Fill remaining seed slots from available liked pool with artist diversity
    if (picked.length < Math.min(3, available.length)) {
      const rest = available.filter((s) => {
        if (pickedIds.has(String(s.id))) return false;
        const primary = rotation.splitArtists(s.artist)[0];
        return !primary || !usedArtists.has(primary);
      });
      const fillSource = rest.length ? rest : available.filter((s) => !pickedIds.has(String(s.id)));
      const extra = rotation.weightedSample(
        fillSource,
        Math.min(3 - picked.length, fillSource.length),
        (s) => {
          const popVal = state.toFiniteOrNull(s.pop);
          return Math.max(0.25, ((popVal !== null && popVal > 0 ? popVal : 50) / 50) * rotation.weightOf(s, rotationCtx));
        },
        rng
      );
      picked.push(...extra);
    }

    return picked;
  }

  // 3. 88.5 此刻 ('now'): prefer recent plays matching library, else liked / full songs
  const byId = new Map(songList.map((s) => [String(s.id), s]));
  const recentMatched = [];
  const seen = new Set();
  for (const p of (plays || []).slice(-50).reverse()) {
    const hit = byId.get(String(p?.id));
    if (hit && !seen.has(String(hit.id))) {
      seen.add(String(hit.id));
      recentMatched.push(hit);
    }
  }
  const liked = stations.getLikedSongs(songList, playlists);
  const pool = recentMatched.length >= 3 ? recentMatched : liked.length >= 3 ? liked : songList;

  return rotation.weightedSample(
    pool,
    Math.min(3, pool.length),
    (s) => Math.max(0.2, rotation.weightOf(s, rotationCtx)),
    rng
  );
}

async function enrichSeedArtistIds(seeds, api) {
  const needDetail = seeds.filter((s) => !Array.isArray(s.artistIds) || !s.artistIds.length);
  if (!needDetail.length || typeof api.getSongDetail !== 'function') return seeds;

  try {
    const detailed = await api.getSongDetail(needDetail.map((s) => s.id));
    const detailMap = new Map((detailed || []).map((d) => [String(d.id), d]));
    return seeds.map((s) => {
      const hit = detailMap.get(String(s.id));
      if (hit && Array.isArray(hit.artistIds) && hit.artistIds.length) {
        return { ...s, artistIds: hit.artistIds, albumId: s.albumId || hit.albumId || null };
      }
      return s;
    });
  } catch {
    return seeds;
  }
}

async function fetchSimilarPool({
  stationId,
  station,
  stations: stationsArg,
  playlists,
  songs,
  plays,
  rotationCtx,
  api,
  rng,
  now,
  reasons,
  forceRefresh = false,
  excludeSeedIds = null,
}) {
  const cacheKey = String(stationId || 'now');
  const cached = stationSimilarCache.get(cacheKey);
  if (!forceRefresh && cached && now - cached.ts < STATION_SIMI_TTL_MS && Array.isArray(cached.tracks)) {
    return cached.tracks;
  }

  const chosenSeeds = selectSeeds({
    stationId: cacheKey,
    station,
    stations: stationsArg,
    playlists,
    songs,
    plays,
    rotationCtx,
    excludeSeedIds,
    rng,
  });
  if (!chosenSeeds.length) return [];

  if (excludeSeedIds instanceof Set) {
    for (const s of chosenSeeds) {
      if (s?.id !== undefined && s?.id !== null) excludeSeedIds.add(String(s.id));
    }
  }

  const seeds = await enrichSeedArtistIds(chosenSeeds, api);
  const collected = [];
  const seenIds = new Set();
  const pushUnique = (list) => {
    for (const t of list || []) {
      if (!t || !t.id || seenIds.has(String(t.id))) continue;
      seenIds.add(String(t.id));
      collected.push({ ...t, isDiscovery: true, discoverySource: 'similar' });
    }
  };

  let hadError = null;

  // 1. Similar songs per seed (concurrency 2)
  if (typeof api.getSimilarSongs === 'function') {
    await runWithConcurrency(seeds, API_CONCURRENCY, async (seed) => {
      try {
        const res = await api.getSimilarSongs(seed.id);
        pushUnique(res);
      } catch (err) {
        hadError = err?.message || 'simi_song_failed';
      }
    });
  }

  // 2. Similar artists -> top 3 artists -> top songs (concurrency 2)
  const seedArtistIds = [];
  const seenAr = new Set();
  for (const s of seeds) {
    for (const aid of s.artistIds || []) {
      if (!aid || seenAr.has(aid)) continue;
      seenAr.add(aid);
      seedArtistIds.push(aid);
    }
  }

  if (seedArtistIds.length && typeof api.getSimilarArtists === 'function' && typeof api.getArtistTopSongs === 'function') {
    const simArtists = [];
    const seenSimAr = new Set(seedArtistIds);
    await runWithConcurrency(seedArtistIds.slice(0, 2), API_CONCURRENCY, async (aid) => {
      try {
        const list = await api.getSimilarArtists(aid);
        for (const a of list || []) {
          if (a && a.id && !seenSimAr.has(a.id)) {
            seenSimAr.add(a.id);
            simArtists.push(a);
          }
        }
      } catch (err) {
        hadError = hadError || err?.message || 'simi_artist_failed';
      }
    });

    await runWithConcurrency(simArtists.slice(0, 3), API_CONCURRENCY, async (artist) => {
      try {
        const top = await api.getArtistTopSongs(artist.id);
        pushUnique((top || []).slice(0, 5));
      } catch (err) {
        hadError = hadError || err?.message || 'artist_top_song_failed';
      }
    });
  }

  // On fresh rotation refresh, keep newly discovered tracks first and preserve older cached items up to cap
  if (forceRefresh && cached && Array.isArray(cached.tracks)) {
    pushUnique(cached.tracks);
  }

  const capped = collected.slice(0, STATION_SIMI_MAX);
  if (capped.length) {
    stationSimilarCache.set(cacheKey, { ts: now, tracks: capped });
  } else if (hadError) {
    reasons.push(`similar:${hadError}`);
  }
  return capped;
}

async function fetchDailyPool({ api, stateApi, now, reasons }) {
  const today = localDateKey(now);
  try {
    const saved = typeof stateApi?.getDiscoveryDaily === 'function' ? stateApi.getDiscoveryDaily() : null;
    if (saved && saved.date === today && Array.isArray(saved.tracks) && saved.tracks.length > 0) {
      return saved.tracks.map((t) => ({ ...t, isDiscovery: true, discoverySource: 'daily' }));
    }
  } catch {
    // ignore corrupt disk cache
  }

  if (typeof api.getRecommendSongs !== 'function') return [];
  try {
    const fresh = (await api.getRecommendSongs()) || [];
    const tagged = fresh.map((t) => ({ ...t, isDiscovery: true, discoverySource: 'daily' }));
    if (tagged.length > 0 && typeof stateApi?.setDiscoveryDaily === 'function') {
      stateApi.setDiscoveryDaily({ date: today, tracks: tagged, updatedAt: now });
    }
    return tagged;
  } catch (err) {
    reasons.push(`daily:${err?.message || 'recommend_songs_failed'}`);
    return [];
  }
}

async function fetchFmPool({ api, now, reasons, forceRefresh = false }) {
  if (!forceRefresh && fmCache.tracks.length && now - fmCache.ts < FM_TTL_MS) {
    return fmCache.tracks;
  }
  if (typeof api.getPersonalFm !== 'function') return [];
  try {
    const collected = [];
    const seen = new Set();
    const pull = async () => {
      const batch = (await api.getPersonalFm()) || [];
      for (const t of batch) {
        if (!t || !t.id || seen.has(String(t.id))) continue;
        seen.add(String(t.id));
        collected.push({ ...t, isDiscovery: true, discoverySource: 'fm' });
      }
    };
    await pull();
    if (collected.length < 6) {
      await pull().catch(() => {});
    }
    const capped = collected.slice(0, FM_MAX);
    if (capped.length) {
      fmCache = { ts: now, tracks: capped };
    }
    return capped;
  } catch (err) {
    reasons.push(`fm:${err?.message || 'personal_fm_failed'}`);
    return [];
  }
}

function collectAllPlayedIds(rotationCtx, plays = []) {
  const set = new Set();
  if (rotationCtx?.blockedIds instanceof Set) {
    for (const id of rotationCtx.blockedIds) set.add(String(id));
  }
  if (rotationCtx?.stats && typeof rotationCtx.stats === 'object') {
    for (const [id, rec] of Object.entries(rotationCtx.stats)) {
      const cVal = state.toFiniteOrNull(rec?.c);
      if (rec && cVal !== null && cVal > 0) set.add(String(id));
    }
  }
  for (const p of Array.isArray(plays) ? plays : []) {
    if (p && p.id !== undefined && p.id !== null) set.add(String(p.id));
  }
  return set;
}

function filterDiscoveryTracks(
  list,
  { libraryIds, libraryNameArtists, allPlayedIds = null, blocklist = null, rotationCtx, seenIds, seenKeys, audioCacheApi = null }
) {
  const out = [];
  for (const t of list || []) {
    if (!t || t.id === undefined || t.id === null || !t.name) continue;
    const idStr = String(t.id);
    if (libraryIds.has(idStr) || seenIds.has(idStr)) continue;
    if (allPlayedIds && allPlayedIds.has(idStr)) continue;
    if (audioCacheApi && typeof audioCacheApi.isMemoizedUnplayable === 'function' && audioCacheApi.isMemoizedUnplayable(idStr)) {
      continue;
    }

    const naKey = normTitleArtistKey(t);
    if (naKey && (libraryNameArtists.has(naKey) || seenKeys.has(naKey))) continue;

    if (stations.isBlocklistedTrack(t, blocklist)) continue;

    if (rotationCtx) {
      if (rotation.isBlocked(rotationCtx, t)) continue;
      if (rotation.artistFactor(rotationCtx, t) <= 0) continue;
    }

    if (stations.isNonMusicSong(t) || NON_MUSIC_PLAYLIST_RE.test(`${t.name || ''} ${t.album || ''} ${t.fromPlaylist || ''}`)) {
      continue;
    }

    const dur = state.toFiniteOrNull(t.durationMs) ?? 0;
    if (dur > 0 && dur <= MIN_DURATION_MS) continue;

    seenIds.add(idStr);
    if (naKey) seenKeys.add(naKey);
    out.push({ ...t, isDiscovery: true });
  }
  return out;
}

function mixWeightedPools(simi, daily, fm, targetTotal, rng, { isPersonalStation = false } = {}) {
  const sPool = rotation.shuffle(simi, rng);
  const dPool = rotation.shuffle(daily, rng);
  const fPool = rotation.shuffle(fm, rng);

  const qSimi = Math.round(targetTotal * (isPersonalStation ? 0.80 : 0.60));
  const qDaily = Math.round(targetTotal * (isPersonalStation ? 0.15 : 0.30));
  const qFm = Math.max(1, targetTotal - qSimi - qDaily);

  const picked = [
    ...sPool.slice(0, qSimi),
    ...dPool.slice(0, qDaily),
    ...fPool.slice(0, qFm),
  ];

  if (picked.length < targetTotal) {
    const leftovers = [
      ...sPool.slice(qSimi),
      ...dPool.slice(qDaily),
      ...fPool.slice(qFm),
    ];
    picked.push(...leftovers.slice(0, targetTotal - picked.length));
  }

  return rotation.shuffle(picked, rng);
}

async function getDiscoveryPool({
  stationId = '',
  station = null,
  stations: stationsArg = null,
  playlists = [],
  songs = [],
  plays = [],
  rotationCtx = null,
  blocklist = null,
  api = netease,
  stateApi = state,
  rng = Math.random,
  audioCacheApi = null,
  now = Date.now(),
  moodKey = '',
} = {}) {
  const reasons = [];
  const songList = Array.isArray(songs) ? songs : [];
  const ctx =
    rotationCtx ||
    rotation.buildRotationContext({
      plays: plays || [],
      stats: {},
      librarySize: songList.length,
      now,
    });

  const rawId = String(stationId || station?.id || (moodKey && moodKey !== 'center' ? moodKey : 'now')).trim();
  const effectiveStationId = rawId || 'now';
  const isFresh = effectiveStationId === 'fresh';

  const [rawSimi, rawDaily, rawFm] = await Promise.all([
    fetchSimilarPool({
      stationId: effectiveStationId,
      station,
      stations: stationsArg,
      playlists,
      songs: songList,
      plays,
      rotationCtx: ctx,
      api,
      rng,
      now,
      reasons,
      excludeSeedIds: isFresh ? freshUsedSeedIds : null,
    }),
    fetchDailyPool({ api, stateApi, now, reasons }),
    fetchFmPool({ api, now, reasons }),
  ]);

  const libraryIds = new Set(songList.map((s) => String(s?.id)).filter(Boolean));
  const libraryNameArtists = new Set(songList.map((s) => normTitleArtistKey(s)).filter(Boolean));
  const allPlayedIds = isFresh ? collectAllPlayedIds(ctx, plays) : null;
  const seenIds = new Set();
  const seenKeys = new Set();

  const filterOpts = {
    libraryIds,
    libraryNameArtists,
    allPlayedIds,
    blocklist,
    rotationCtx: ctx,
    seenIds,
    seenKeys,
    audioCacheApi,
  };
  const resolvedStationObj =
    station || resolveStationsArray(stationsArg).find((s) => s && s.id === effectiveStationId) || null;
  const personalStation = isPersonalStationId(effectiveStationId, resolvedStationObj);
  const rawTrackTags = typeof stateApi?.getTrackTags === 'function' ? stateApi.getTrackTags() : null;
  const trackTagsMap = rawTrackTags?.tracks && typeof rawTrackTags.tracks === 'object' ? rawTrackTags.tracks : rawTrackTags;

  let simi = filterDiscoveryTracks(rawSimi, filterOpts);
  let daily = filterDiscoveryTracks(rawDaily, filterOpts);
  let fm = filterDiscoveryTracks(rawFm, filterOpts);

  // On personal stations (s1..s5), gate generic daily/fm recommendations by energy & style so
  // high-energy pollutants never contaminate calm stations
  if (personalStation && resolvedStationObj) {
    daily = daily.filter((t) => passesStationVibeGate(t, resolvedStationObj, trackTagsMap));
    fm = fm.filter((t) => passesStationVibeGate(t, resolvedStationObj, trackTagsMap));
  }

  // Dynamic liked-seed rotation for 108.0 新声 when remaining unplayed discovery pool < 12
  let rotated = false;
  if (isFresh && simi.length + daily.length + fm.length < FRESH_MIN_REMAINING && songList.length > 0) {
    rotated = true;
    const [extraRawSimi, extraRawFm] = await Promise.all([
      fetchSimilarPool({
        stationId: effectiveStationId,
        station,
        stations: stationsArg,
        playlists,
        songs: songList,
        plays,
        rotationCtx: ctx,
        api,
        rng,
        now,
        reasons,
        forceRefresh: true,
        excludeSeedIds: freshUsedSeedIds,
      }),
      fetchFmPool({ api, now, reasons, forceRefresh: true }),
    ]);
    simi = [...simi, ...filterDiscoveryTracks(extraRawSimi, filterOpts)];
    fm = [...fm, ...filterDiscoveryTracks(extraRawFm, filterOpts)];
  }

  const tracks = mixWeightedPools(simi, daily, fm, TARGET_POOL_SIZE, rng, {
    isPersonalStation: personalStation,
  });

  // Non-blocking background playability pre-check on top 8 candidates
  if (
    audioCacheApi &&
    typeof audioCacheApi.isTrackPlayable === 'function' &&
    tracks.length > 0 &&
    process.env.CHRISFM_DISABLE_BACKGROUND !== '1' &&
    process.env.NODE_ENV !== 'test'
  ) {
    runWithConcurrency(tracks.slice(0, 8), API_CONCURRENCY, (t) =>
      Promise.resolve(audioCacheApi.isTrackPlayable(t)).catch(() => false)
    ).catch(() => {});
  }

  return { tracks, reasons, stationId: effectiveStationId, rotated };
}

function clearDiscoveryCaches() {
  stationSimilarCache.clear();
  freshUsedSeedIds.clear();
  fmCache = { ts: 0, tracks: [] };
}

module.exports = {
  STATION_SIMI_TTL_MS,
  MOOD_SIMI_TTL_MS: STATION_SIMI_TTL_MS,
  FM_TTL_MS,
  FRESH_MIN_REMAINING,
  TARGET_POOL_SIZE,
  normTitleArtistKey,
  selectSeeds,
  getDiscoveryPool,
  clearDiscoveryCaches,
};
