/**
 * [INPUT]: 依赖 server/state.js 数值解析、播放记录 plays、累计播放统计 stats、当前队列 queueIds、曲库规模 librarySize，以及可选红心顺序 likedIndexMap/likedIds 与账号亲和映射 accountAffinityMap
 * [OUTPUT]: 提供 splitArtists / buildRotationContext / isBlocked / artistFactor / weightOf / weightedSample / shuffle
 * [POS]: 后端防重与曲库盘活唯一纯函数核心，为 candidates、selection、discovery 与 audio-cache 提供冷却判定与久未播加权抽样
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

const state = require('./state');

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_BLOCK_WINDOW = 150;
const BLOCK_WINDOW_RATIO = 0.4;
const HARD_ARTIST_WINDOW = 2;
const SOFT_ARTIST_WINDOW = 10;
const SOFT_ARTIST_FACTOR = 0.25;
const UNPLAYED_WEIGHT = 1.6;
const MAX_LIKED_RECENCY_BOOST = 0.25;
const MAX_AFFINITY_BOOST = 0.35;

function splitArtists(str) {
  return String(str || '')
    .split(/[\/,&、;]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function readMapOrObj(container, key) {
  if (!container || key === undefined || key === null || key === '') return undefined;
  if (container instanceof Map) return container.get(key);
  if (typeof container === 'object' && Object.prototype.hasOwnProperty.call(container, key)) {
    return container[key];
  }
  return undefined;
}

function normalizeLikedIndexMap(likedIndexMap, likedIds) {
  if (likedIndexMap instanceof Map) {
    return { map: likedIndexMap, total: likedIndexMap.size };
  }
  if (likedIndexMap && typeof likedIndexMap === 'object') {
    const map = new Map();
    for (const [k, v] of Object.entries(likedIndexMap)) {
      const idx = state.toFiniteOrNull(v);
      if (idx !== null && idx >= 0) map.set(String(k), idx);
    }
    return { map, total: map.size };
  }
  if (Array.isArray(likedIds) && likedIds.length > 0) {
    const map = new Map();
    for (let i = 0; i < likedIds.length; i++) {
      const raw = likedIds[i];
      const id = raw && typeof raw === 'object' ? raw.id : raw;
      if (id !== undefined && id !== null && String(id).trim() !== '') {
        const key = String(id);
        if (!map.has(key)) map.set(key, i);
      }
    }
    return { map, total: map.size };
  }
  return { map: null, total: 0 };
}

function computeLikedRecencyMultiplier(track, ctx) {
  const idStr = track?.id !== undefined && track?.id !== null ? String(track.id) : '';
  let idx = undefined;
  let total = state.toFiniteOrNull(ctx?.likedTotal) || 0;

  if (idStr && ctx?.likedIndexMap) {
    const mapped = state.toFiniteOrNull(readMapOrObj(ctx.likedIndexMap, idStr));
    if (mapped !== null && mapped >= 0) {
      idx = mapped;
      if (!total) {
        total = ctx.likedIndexMap instanceof Map ? ctx.likedIndexMap.size : Object.keys(ctx.likedIndexMap).length;
      }
    }
  }
  const trackLikedIdx = state.toFiniteOrNull(track?.likedIndex);
  if (idx === undefined && trackLikedIdx !== null && trackLikedIdx >= 0) {
    idx = trackLikedIdx;
    if (!total) {
      total = state.toFiniteOrNull(track.likedTotal) || Math.max(idx + 1, 100);
    }
  }
  if (idx === undefined) return 1.0;

  const denom = Math.max(1, total - 1);
  const freshness = total <= 1 ? 1 : Math.max(0, Math.min(1, 1 - idx / denom));
  return 1 + MAX_LIKED_RECENCY_BOOST * freshness;
}

function scoreToAffinityMultiplier(rawScore) {
  const val = state.toFiniteOrNull(rawScore);
  if (val === null || val === 0) return 1.0;
  if (val < 0) {
    return Math.max(0.65, Math.min(1.0, 1 + val * 0.25));
  }
  return 1 + MAX_AFFINITY_BOOST * (1 - Math.exp(-val));
}

function computeAccountAffinityMultiplier(track, ctx) {
  const aff = ctx?.accountAffinityMap;
  if (!aff || typeof aff !== 'object') return 1.0;

  const idStr = track?.id !== undefined && track?.id !== null ? String(track.id) : '';
  const isMultiplierPair = Boolean(
    (aff.byTrackId && typeof aff.byTrackId === 'object') ||
      (aff.byArtist && typeof aff.byArtist === 'object')
  );
  const trackStore = isMultiplierPair
    ? aff.byTrackId
    : aff.tracks && typeof aff.tracks === 'object'
      ? aff.tracks
      : aff;
  const artistStore = isMultiplierPair
    ? aff.byArtist
    : aff.artists && typeof aff.artists === 'object'
      ? aff.artists
      : aff;

  let bestScore = null;
  if (idStr && trackStore) {
    const hit = state.toFiniteOrNull(readMapOrObj(trackStore, idStr));
    if (hit !== null) {
      bestScore = hit;
    }
  }

  if (artistStore) {
    for (const ar of splitArtists(track?.artist)) {
      const direct = state.toFiniteOrNull(readMapOrObj(artistStore, ar));
      const prefixed = state.toFiniteOrNull(readMapOrObj(artistStore, `artist:${ar}`));
      const cand = direct !== null ? direct : prefixed;
      if (cand !== null && (bestScore === null || cand > bestScore)) {
        bestScore = cand;
      }
    }
  }

  if (bestScore === null) return 1.0;
  // Direct bounded multiplier format emitted by account-signals.buildTrackAffinityMap ({ byTrackId, byArtist } in 1.0..1.35)
  if (isMultiplierPair) {
    if (bestScore <= 0) return 1.0;
    return Math.max(0.65, Math.min(1.40, bestScore));
  }
  return scoreToAffinityMultiplier(bestScore);
}

function buildRotationContext({
  plays = [],
  stats = null,
  queueIds = [],
  queueTracks = [],
  librarySize = 0,
  likedIndexMap = null,
  likedIds = null,
  accountAffinityMap = null,
  now = Date.now(),
} = {}) {
  const playList = Array.isArray(plays) ? plays : [];
  const libSize = state.toFiniteOrNull(librarySize) || 0;
  const windowSize =
    libSize > 0
      ? Math.max(1, Math.min(MAX_BLOCK_WINDOW, Math.floor(libSize * BLOCK_WINDOW_RATIO)))
      : MAX_BLOCK_WINDOW;

  const blockedIds = new Set();
  const queueIdSet = new Set();
  const recentWindow = playList.slice(-windowSize);
  for (const p of recentWindow) {
    if (p && p.id !== undefined && p.id !== null && String(p.id).trim() !== '') {
      blockedIds.add(String(p.id));
    }
  }
  for (const qid of queueIds || []) {
    if (qid !== undefined && qid !== null && String(qid).trim() !== '') {
      const s = String(qid);
      blockedIds.add(s);
      queueIdSet.add(s);
    }
  }
  for (const qt of Array.isArray(queueTracks) ? queueTracks : []) {
    if (qt && qt.id !== undefined && qt.id !== null && String(qt.id).trim() !== '') {
      const s = String(qt.id);
      blockedIds.add(s);
      queueIdSet.add(s);
    }
  }

  const hardArtists = new Set();
  for (const p of playList.slice(-HARD_ARTIST_WINDOW)) {
    for (const a of splitArtists(p?.artist)) {
      hardArtists.add(a);
    }
  }
  // Include tail of upcoming queue so refill boundaries never put the same artist back-to-back
  for (const qt of (Array.isArray(queueTracks) ? queueTracks : []).slice(-HARD_ARTIST_WINDOW)) {
    for (const a of splitArtists(qt?.artist)) {
      hardArtists.add(a);
    }
  }

  const softArtists = new Set();
  for (const p of playList.slice(-SOFT_ARTIST_WINDOW)) {
    for (const a of splitArtists(p?.artist)) {
      softArtists.add(a);
    }
  }

  const statsMap =
    stats && typeof stats === 'object'
      ? stats.tracks && typeof stats.tracks === 'object'
        ? stats.tracks
        : stats
      : {};

  const { map: normalizedLikedMap, total: likedTotal } = normalizeLikedIndexMap(likedIndexMap, likedIds);

  return {
    blockedIds,
    queueIdSet,
    hardArtists,
    softArtists,
    stats: statsMap,
    likedIndexMap: normalizedLikedMap,
    likedTotal,
    accountAffinityMap: accountAffinityMap && typeof accountAffinityMap === 'object' ? accountAffinityMap : null,
    now: (() => {
      const parsedNow = state.toFiniteOrNull(now);
      return parsedNow !== null && parsedNow > 0 ? parsedNow : Date.now();
    })(),
    windowSize,
  };
}

function isBlocked(ctx, track) {
  if (!ctx || !track || track.id === undefined || track.id === null) return false;
  return ctx.blockedIds instanceof Set && ctx.blockedIds.has(String(track.id));
}

function artistFactor(ctx, track) {
  if (!ctx || !track) return 1;
  const artists = splitArtists(track.artist);
  if (!artists.length) return 1;
  if (ctx.hardArtists instanceof Set && artists.some((a) => ctx.hardArtists.has(a))) {
    return 0;
  }
  if (ctx.softArtists instanceof Set && artists.some((a) => ctx.softArtists.has(a))) {
    return SOFT_ARTIST_FACTOR;
  }
  return 1;
}

function weightOf(track, ctx) {
  if (!track) return 0;
  const factor = artistFactor(ctx, track);
  if (factor <= 0) return 0;

  const idStr = track.id !== undefined && track.id !== null ? String(track.id) : '';
  const rec = idStr && ctx?.stats ? ctx.stats[idStr] : null;

  let baseWeight;
  const recCount = state.toFiniteOrNull(rec?.c);
  if (!rec || recCount === null || recCount <= 0) {
    baseWeight = UNPLAYED_WEIGHT;
  } else {
    const count = Math.max(1, recCount);
    const lastTs = state.toFiniteOrNull(rec.t) ?? 0;
    const now = state.toFiniteOrNull(ctx?.now) || Date.now();
    const daysSince = Math.max(0, (now - lastTs) / DAY_MS);
    const recency = 0.15 + 0.85 * Math.min(1, daysSince / 30);
    const freqPenalty = 1 + 0.35 * Math.log2(1 + count);
    baseWeight = recency / freqPenalty;
  }

  const likedRecencyMult = computeLikedRecencyMultiplier(track, ctx);
  const affinityMult = computeAccountAffinityMultiplier(track, ctx);
  return baseWeight * factor * likedRecencyMult * affinityMult;
}

function weightedSample(items, k, weightFn, rng = Math.random) {
  const list = Array.isArray(items) ? items : [];
  const count = Math.max(0, Math.floor(state.toFiniteOrNull(k) ?? 0));
  if (!list.length || count === 0) return [];

  const scored = [];
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    const w = state.toFiniteOrNull(typeof weightFn === 'function' ? weightFn(item, i) : 1);
    if (w === null || w <= 0) continue;
    const rawU = state.toFiniteOrNull(rng());
    const u = Math.max(1e-12, Math.min(1 - 1e-12, rawU !== null ? rawU : 0.5));
    const key = Math.pow(u, 1 / w);
    scored.push({ item, key });
  }

  scored.sort((a, b) => b.key - a.key);
  return scored.slice(0, count).map((entry) => entry.item);
}

function shuffle(arr, rng = Math.random) {
  const out = Array.isArray(arr) ? arr.slice() : [];
  for (let i = out.length - 1; i > 0; i--) {
    const r = state.toFiniteOrNull(rng());
    const j = Math.floor(Math.max(0, Math.min(0.999999999, r !== null ? r : 0.5)) * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

module.exports = {
  MAX_BLOCK_WINDOW,
  BLOCK_WINDOW_RATIO,
  HARD_ARTIST_WINDOW,
  SOFT_ARTIST_WINDOW,
  SOFT_ARTIST_FACTOR,
  UNPLAYED_WEIGHT,
  splitArtists,
  buildRotationContext,
  isBlocked,
  artistFactor,
  weightOf,
  weightedSample,
  shuffle,
};
