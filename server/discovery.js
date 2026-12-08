/**
 * [INPUT]: 依赖 server/netease.js 相似/日推/漫游接口、server/rotation.js 冷却与加权抽样、server/candidates.js 象限匹配与 server/state.js 日缓存
 * [OUTPUT]: 提供 getDiscoveryPool / clearDiscoveryCaches
 * [POS]: 歌单外三路新歌拓展池（情绪相似 60% + 每日推荐 30% + 私人漫游 10%），带分池缓存与公共过滤
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

const state = require('./state');
const netease = require('./netease');
const rotation = require('./rotation');
const candidates = require('./candidates');

const MOOD_SIMI_TTL_MS = 30 * 60 * 1000;
const MOOD_SIMI_MAX = 40;
const FM_TTL_MS = 20 * 60 * 1000;
const FM_MAX = 12;
const MIN_DURATION_MS = 60 * 1000;
const TARGET_POOL_SIZE = 36;
const API_CONCURRENCY = 2;

const moodSimilarCache = new Map(); // moodKey -> { ts, tracks }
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

function selectSeeds({ mood, songs, plays, rotationCtx, rng }) {
  const songList = Array.isArray(songs) ? songs : [];
  if (!songList.length) return [];

  let pool = [];
  if (mood && mood.quadrant && mood.quadrant !== 'center') {
    const { matched } = candidates.filterMoodMatchedSongs(songList, mood);
    pool = matched.length >= 3 ? matched : matched.length > 0 ? matched : songList;
  } else {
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
    pool = recentMatched.length >= 3 ? recentMatched : songList;
  }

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

async function fetchSimilarPool({ moodKey, mood, songs, plays, rotationCtx, api, rng, now, reasons }) {
  const cacheKey = String(moodKey || mood?.quadrant || 'center');
  const cached = moodSimilarCache.get(cacheKey);
  if (cached && now - cached.ts < MOOD_SIMI_TTL_MS && Array.isArray(cached.tracks)) {
    return cached.tracks;
  }

  const seeds = await enrichSeedArtistIds(selectSeeds({ mood, songs, plays, rotationCtx, rng }), api);
  if (!seeds.length) return [];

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

  const capped = collected.slice(0, MOOD_SIMI_MAX);
  if (capped.length) {
    moodSimilarCache.set(cacheKey, { ts: now, tracks: capped });
  } else if (hadError) {
    reasons.push(`similar:${hadError}`);
  }
  return capped;
}

async function fetchDailyPool({ api, stateApi, now, reasons }) {
  const today = localDateKey(now);
  try {
    const saved = typeof stateApi?.getDiscoveryDaily === 'function' ? stateApi.getDiscoveryDaily() : null;
    if (saved && saved.date === today && Array.isArray(saved.tracks)) {
      return saved.tracks.map((t) => ({ ...t, isDiscovery: true, discoverySource: 'daily' }));
    }
  } catch {
    // ignore corrupt disk cache
  }

  if (typeof api.getRecommendSongs !== 'function') return [];
  try {
    const fresh = (await api.getRecommendSongs()) || [];
    const tagged = fresh.map((t) => ({ ...t, isDiscovery: true, discoverySource: 'daily' }));
    if (typeof stateApi?.setDiscoveryDaily === 'function') {
      stateApi.setDiscoveryDaily({ date: today, tracks: tagged, updatedAt: now });
    }
    return tagged;
  } catch (err) {
    reasons.push(`daily:${err?.message || 'recommend_songs_failed'}`);
    return [];
  }
}

async function fetchFmPool({ api, now, reasons }) {
  if (fmCache.tracks.length && now - fmCache.ts < FM_TTL_MS) {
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

function filterDiscoveryTracks(list, { libraryIds, libraryNameArtists, rotationCtx, seenIds, seenKeys }) {
  const out = [];
  for (const t of list || []) {
    if (!t || t.id === undefined || t.id === null || !t.name) continue;
    const idStr = String(t.id);
    if (libraryIds.has(idStr) || seenIds.has(idStr)) continue;

    const naKey = normTitleArtistKey(t);
    if (naKey && (libraryNameArtists.has(naKey) || seenKeys.has(naKey))) continue;

    if (rotationCtx) {
      if (rotation.isBlocked(rotationCtx, t)) continue;
      if (rotation.artistFactor(rotationCtx, t) <= 0) continue;
    }

    if (netease.NON_MUSIC_PLAYLIST_RE.test(`${t.name || ''} ${t.album || ''} ${t.fromPlaylist || ''}`)) {
      continue;
    }

    const dur = Number(t.durationMs || 0);
    if (dur > 0 && dur <= MIN_DURATION_MS) continue;

    seenIds.add(idStr);
    if (naKey) seenKeys.add(naKey);
    out.push({ ...t, isDiscovery: true });
  }
  return out;
}

function mixWeightedPools(simi, daily, fm, targetTotal, rng) {
  const sPool = rotation.shuffle(simi, rng);
  const dPool = rotation.shuffle(daily, rng);
  const fPool = rotation.shuffle(fm, rng);

  const qSimi = Math.round(targetTotal * 0.6);
  const qDaily = Math.round(targetTotal * 0.3);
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
  moodKey = '',
  mood = null,
  songs = [],
  plays = [],
  rotationCtx = null,
  api = netease,
  stateApi = state,
  rng = Math.random,
  audioCacheApi = null,
  now = Date.now(),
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

  const [rawSimi, rawDaily, rawFm] = await Promise.all([
    fetchSimilarPool({ moodKey, mood, songs: songList, plays, rotationCtx: ctx, api, rng, now, reasons }),
    fetchDailyPool({ api, stateApi, now, reasons }),
    fetchFmPool({ api, now, reasons }),
  ]);

  const libraryIds = new Set(songList.map((s) => String(s?.id)).filter(Boolean));
  const libraryNameArtists = new Set(songList.map((s) => normTitleArtistKey(s)).filter(Boolean));
  const seenIds = new Set();
  const seenKeys = new Set();

  const filterOpts = { libraryIds, libraryNameArtists, rotationCtx: ctx, seenIds, seenKeys };
  const simi = filterDiscoveryTracks(rawSimi, filterOpts);
  const daily = filterDiscoveryTracks(rawDaily, filterOpts);
  const fm = filterDiscoveryTracks(rawFm, filterOpts);

  const tracks = mixWeightedPools(simi, daily, fm, TARGET_POOL_SIZE, rng);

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

  return { tracks, reasons };
}

function clearDiscoveryCaches() {
  moodSimilarCache.clear();
  fmCache = { ts: 0, tracks: [] };
}

module.exports = {
  MOOD_SIMI_TTL_MS,
  FM_TTL_MS,
  TARGET_POOL_SIZE,
  normTitleArtistKey,
  getDiscoveryPool,
  clearDiscoveryCaches,
};
