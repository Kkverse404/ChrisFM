/**
 * [INPUT]: 依赖 server/netease.js 只读行为采集接口、server/state.js 原子持久化 (DATA_DIR/readJson/writeJsonAtomic/getUser) 与 server/memory.js 艺人名归一/拆分/防注入校验
 * [OUTPUT]: 提供 REFRESH_TTL_MS / AFFINITY_MIN / AFFINITY_MAX / hasReportData / getCachedSignals / refreshAccountSignals / getDislikedTrackIds / getDislikedArtistIds / getEffectiveBlocklist / buildTrackAffinityMap / getArtistPersonalHistory / formatSignalsForDistill / formatSignalsForAgent
 * [POS]: Phase 3 网易云实时行为信号单一数据源（6h TTL、单飞去重、部分失败容错、亲和度加权、个人听歌史与画像/智能体摘要）
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

const path = require('path');
const state = require('./state');
const netease = require('./netease');
const memory = require('./memory');

const ACCOUNT_SIGNALS_FILENAME = 'account-signals.json';
const SCHEMA_VERSION = 1;
const REFRESH_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const AFFINITY_MIN = 1.0;
const AFFINITY_MAX = 1.35;

const MAX_ALL_TIME_TOP = 100;
const MAX_WEEK_TOP = 100;
const MAX_RECENT_SONGS = 300;
const MAX_STYLE_PREF = 30;
const MAX_FOLLOWED_ARTISTS = 200;
const MAX_RECENT_ALBUMS = 50;

const LIKED_PLAYLIST_RE = /喜欢的音乐|我喜欢|liked\s*songs/i;
const UNKNOWN_ARTIST_NORM_SET = new Set(['未知歌手', 'unknown', 'various artists', '群星']);

// Single-flight deduplication keyed by `<resolvedFilePath>::<uid>`
const inFlightRefreshes = new Map();

function resolveStateApi(stateApi) {
  return stateApi && typeof stateApi === 'object' ? stateApi : state;
}

function resolveNeteaseApi(neteaseApi) {
  return neteaseApi && typeof neteaseApi === 'object' ? neteaseApi : netease;
}

function resolveSignalsFilePath(stateApi) {
  const s = resolveStateApi(stateApi);
  const dataDir = s.DATA_DIR || state.DATA_DIR;
  return path.join(dataDir, ACCOUNT_SIGNALS_FILENAME);
}

function readJsonSafe(stateApi, filePath, fallback) {
  const s = resolveStateApi(stateApi);
  if (typeof s.readJson === 'function') return s.readJson(filePath, fallback);
  return state.readJson(filePath, fallback);
}

function writeJsonAtomicSafe(stateApi, filePath, payload) {
  const s = resolveStateApi(stateApi);
  if (typeof s.writeJsonAtomic === 'function') return s.writeJsonAtomic(filePath, payload);
  return state.writeJsonAtomic(filePath, payload);
}

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function round1(val) {
  return Math.round(val * 10) / 10;
}

function round3(val) {
  return Math.round(val * 1000) / 1000;
}

function sanitizeLabel(raw, maxLen = 40) {
  const clean = String(raw || '')
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\r?\n+/g, ' ')
    .replace(/[<>]+/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!clean) return '';
  if (typeof memory.containsPromptInjection === 'function' && memory.containsPromptInjection(clean)) {
    return '';
  }
  return clean.length > maxLen ? `${clean.slice(0, Math.max(1, maxLen - 1)).trim()}…` : clean;
}

function normalizeArtistKey(name) {
  return typeof memory.normalizeArtistName === 'function'
    ? memory.normalizeArtistName(name)
    : String(name || '').trim().toLowerCase();
}

function extractIndividualArtists(artistStr) {
  const raw = String(artistStr || '').trim();
  if (!raw) return [];
  const unwrapped = raw
    .replace(/[\(\[（【]\s*(?:feat\.?|ft\.?|featuring)\s+([^)\]）】]+)[\)\]）】]/gi, ' / $1 ')
    .replace(/\s+(?:feat\.?|ft\.?|featuring)\s+/gi, ' / ');
  const parts = unwrapped
    .split(/[\/、;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const seen = new Set();
  const out = [];
  for (const part of parts) {
    const norm = normalizeArtistKey(part);
    if (!norm || UNKNOWN_ARTIST_NORM_SET.has(norm) || seen.has(norm)) continue;
    seen.add(norm);
    out.push({ display: part, norm });
  }
  return out;
}

function artistFieldMatches(candidateArtist, targetNorm) {
  if (!targetNorm || !candidateArtist) return false;
  if (normalizeArtistKey(candidateArtist) === targetNorm) return true;
  if (extractIndividualArtists(candidateArtist).some((a) => a.norm === targetNorm)) return true;
  if (typeof memory.splitTrackArtists === 'function') {
    return memory.splitTrackArtists(candidateArtist).includes(targetNorm);
  }
  return false;
}

function normalizeStringIdArray(list) {
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(list) ? list : []) {
    const str = String(item ?? '').trim();
    if (!str || seen.has(str)) continue;
    seen.add(str);
    out.push(str);
  }
  return out;
}

function normalizeDisliked(raw) {
  if (!raw || typeof raw !== 'object') return { trackIds: [], artistIds: [] };
  return {
    trackIds: normalizeStringIdArray(raw.trackIds ?? raw.songIdList),
    artistIds: normalizeStringIdArray(raw.artistIds ?? raw.artistIdList),
  };
}

const REPORT_WRAPPER_KEY_RE =
  /^(?:playduration|listendays|blocktype|sections|songid|songitems|songname|picurl|genreid|genrename|secondgenrename|genreenglishname|type|title|subtitle|buttontext)$/i;

function hasReportData(rep) {
  if (!rep || typeof rep !== 'object') return false;
  const listenDays = Number(rep.listenDays) || 0;
  const totalHours = Number(rep.totalHours) || 0;
  const playCount = Number(rep.playCount) || 0;
  const validTimeSlots =
    Array.isArray(rep.timeSlots) &&
    rep.timeSlots.some(
      (s) =>
        s &&
        typeof s === 'object' &&
        String(s.slot || '').trim() &&
        !REPORT_WRAPPER_KEY_RE.test(String(s.slot).trim()) &&
        ((Number(s.ratio) || 0) > 0 || (Number(s.hours) || 0) > 0)
    );
  const validTopGenres =
    Array.isArray(rep.topGenres) &&
    rep.topGenres.some(
      (g) =>
        g &&
        typeof g === 'object' &&
        String(g.name || '').trim() &&
        !REPORT_WRAPPER_KEY_RE.test(String(g.name).trim()) &&
        (Number(g.ratio) || 0) > 0
    );
  const validTopLangs =
    Array.isArray(rep.topLanguages) &&
    rep.topLanguages.some(
      (l) =>
        l &&
        typeof l === 'object' &&
        String(l.name || '').trim() &&
        !REPORT_WRAPPER_KEY_RE.test(String(l.name).trim()) &&
        (Number(l.ratio) || 0) > 0
    );
  const hasTopSong = Boolean(
    rep.topSong && typeof rep.topSong === 'object' && String(rep.topSong.name || '').trim()
  );
  return (
    listenDays > 0 ||
    totalHours > 0 ||
    (playCount > 0 && (validTimeSlots || validTopGenres || validTopLangs || hasTopSong))
  );
}

function createEmptySnapshot(uid = null, now = 0) {
  return {
    version: SCHEMA_VERSION,
    uid: uid ?? null,
    updatedAt: Number(now) || 0,
    fetchedAt: Number(now) || 0,
    allTimeTop: [],
    weekTop: [],
    recentSongs: [],
    stylePreference: [],
    monthReport: null,
    weekReport: null,
    followedArtists: [],
    recentAlbums: [],
    disliked: { trackIds: [], artistIds: [] },
    endpointStatus: {},
  };
}

function normalizeSnapshot(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const updatedAt = Number(raw.updatedAt ?? raw.fetchedAt ?? 0) || 0;
  return {
    version: Number(raw.version) || SCHEMA_VERSION,
    uid: raw.uid ?? null,
    updatedAt,
    fetchedAt: Number(raw.fetchedAt ?? updatedAt) || updatedAt,
    allTimeTop: Array.isArray(raw.allTimeTop) ? raw.allTimeTop.slice(0, MAX_ALL_TIME_TOP) : [],
    weekTop: Array.isArray(raw.weekTop) ? raw.weekTop.slice(0, MAX_WEEK_TOP) : [],
    recentSongs: Array.isArray(raw.recentSongs) ? raw.recentSongs.slice(0, MAX_RECENT_SONGS) : [],
    stylePreference: Array.isArray(raw.stylePreference) ? raw.stylePreference.slice(0, MAX_STYLE_PREF) : [],
    monthReport: raw.monthReport && typeof raw.monthReport === 'object' ? raw.monthReport : null,
    weekReport: raw.weekReport && typeof raw.weekReport === 'object' ? raw.weekReport : null,
    followedArtists: Array.isArray(raw.followedArtists) ? raw.followedArtists.slice(0, MAX_FOLLOWED_ARTISTS) : [],
    recentAlbums: Array.isArray(raw.recentAlbums) ? raw.recentAlbums.slice(0, MAX_RECENT_ALBUMS) : [],
    disliked: normalizeDisliked(raw.disliked),
    endpointStatus:
      raw.endpointStatus && typeof raw.endpointStatus === 'object' ? { ...raw.endpointStatus } : {},
  };
}

function getCachedSignals({ stateApi } = {}) {
  const filePath = resolveSignalsFilePath(stateApi);
  const raw = readJsonSafe(stateApi, filePath, null);
  return normalizeSnapshot(raw);
}

function isSameUid(a, b) {
  if (a === undefined || a === null || String(a).trim() === '') return true;
  if (b === undefined || b === null || String(b).trim() === '') return true;
  return String(a).trim() === String(b).trim();
}

async function runSafeEndpoint(key, fn, fallbackValue, prevStatus, now) {
  if (typeof fn !== 'function') {
    return {
      key,
      succeeded: false,
      skipped: true,
      value: fallbackValue,
      status: { ok: false, skipped: true, updatedAt: prevStatus?.updatedAt || 0 },
    };
  }
  try {
    const value = await fn();
    return {
      key,
      succeeded: true,
      skipped: false,
      value,
      status: { ok: true, updatedAt: now },
    };
  } catch (err) {
    return {
      key,
      succeeded: false,
      skipped: false,
      value: fallbackValue,
      status: {
        ok: false,
        error: String(err?.message || err || 'unknown error').slice(0, 160),
        updatedAt: prevStatus?.updatedAt || 0,
      },
    };
  }
}

async function refreshAccountSignals({
  uid,
  force = false,
  neteaseApi,
  stateApi,
  now = Date.now(),
} = {}) {
  const s = resolveStateApi(stateApi);
  const n = resolveNeteaseApi(neteaseApi);
  const filePath = resolveSignalsFilePath(s);
  const cached = getCachedSignals({ stateApi: s });

  let targetUid = uid;
  if (targetUid === undefined || targetUid === null || String(targetUid).trim() === '') {
    const user = typeof s.getUser === 'function' ? s.getUser() : null;
    targetUid = user?.uid ?? cached?.uid ?? null;
  }

  const tsNow = Number(now) || Date.now();
  const canReuseCache =
    !force &&
    cached &&
    cached.updatedAt > 0 &&
    tsNow - cached.updatedAt < REFRESH_TTL_MS &&
    isSameUid(cached.uid, targetUid);

  if (canReuseCache) {
    return cached;
  }

  const flightKey = `${path.resolve(filePath)}::${targetUid ?? ''}`;
  const existingFlight = inFlightRefreshes.get(flightKey);
  if (existingFlight) {
    return existingFlight;
  }

  const task = (async () => {
    const sameUidPrev = cached && isSameUid(cached.uid, targetUid) ? cached : null;
    const prev = sameUidPrev || createEmptySnapshot(targetUid, 0);
    const prevStatus = prev.endpointStatus || {};
    const hasUid = targetUid !== undefined && targetUid !== null && String(targetUid).trim() !== '';

    const wave1 = await Promise.all([
      runSafeEndpoint(
        'allTimeTop',
        hasUid && typeof n.getUserRecord === 'function' ? () => n.getUserRecord(targetUid, 0) : null,
        prev.allTimeTop,
        prevStatus.allTimeTop,
        tsNow
      ),
      runSafeEndpoint(
        'weekTop',
        hasUid && typeof n.getUserRecord === 'function' ? () => n.getUserRecord(targetUid, 1) : null,
        prev.weekTop,
        prevStatus.weekTop,
        tsNow
      ),
      runSafeEndpoint(
        'recentSongs',
        typeof n.getRecentSongs === 'function' ? () => n.getRecentSongs(MAX_RECENT_SONGS) : null,
        prev.recentSongs,
        prevStatus.recentSongs,
        tsNow
      ),
      runSafeEndpoint(
        'stylePreference',
        typeof n.getStylePreference === 'function' ? () => n.getStylePreference() : null,
        prev.stylePreference,
        prevStatus.stylePreference,
        tsNow
      ),
    ]);

    const wave2 = await Promise.all([
      runSafeEndpoint(
        'monthReport',
        typeof n.getListenReport === 'function' ? () => n.getListenReport('month') : null,
        prev.monthReport,
        prevStatus.monthReport,
        tsNow
      ),
      runSafeEndpoint(
        'weekReport',
        typeof n.getListenReport === 'function' ? () => n.getListenReport('week') : null,
        prev.weekReport,
        prevStatus.weekReport,
        tsNow
      ),
      runSafeEndpoint(
        'followedArtists',
        typeof n.getFollowedArtists === 'function' ? () => n.getFollowedArtists(100) : null,
        prev.followedArtists,
        prevStatus.followedArtists,
        tsNow
      ),
      runSafeEndpoint(
        'recentAlbums',
        typeof n.getRecentAlbums === 'function' ? () => n.getRecentAlbums(30) : null,
        prev.recentAlbums,
        prevStatus.recentAlbums,
        tsNow
      ),
      runSafeEndpoint(
        'disliked',
        typeof n.getDislikeList === 'function' ? () => n.getDislikeList() : null,
        prev.disliked,
        prevStatus.disliked,
        tsNow
      ),
    ]);

    const allResults = [...wave1, ...wave2];
    const byKey = {};
    const endpointStatus = {};
    let succeededCount = 0;

    for (const r of allResults) {
      byKey[r.key] = r.value;
      endpointStatus[r.key] = r.status;
      if (r.succeeded) succeededCount += 1;
    }

    // If every attempted endpoint threw and we already have a healthy cache for this user,
    // keep the on-disk snapshot untouched rather than overwriting it with empty/stale data.
    if (succeededCount === 0 && sameUidPrev) {
      return sameUidPrev;
    }

    const snapshot = normalizeSnapshot({
      version: SCHEMA_VERSION,
      uid: targetUid ?? null,
      updatedAt: succeededCount > 0 ? tsNow : prev.updatedAt,
      fetchedAt: succeededCount > 0 ? tsNow : prev.fetchedAt,
      allTimeTop: Array.isArray(byKey.allTimeTop) ? byKey.allTimeTop.slice(0, MAX_ALL_TIME_TOP) : prev.allTimeTop,
      weekTop: Array.isArray(byKey.weekTop) ? byKey.weekTop.slice(0, MAX_WEEK_TOP) : prev.weekTop,
      recentSongs: Array.isArray(byKey.recentSongs) ? byKey.recentSongs.slice(0, MAX_RECENT_SONGS) : prev.recentSongs,
      stylePreference: Array.isArray(byKey.stylePreference)
        ? byKey.stylePreference.slice(0, MAX_STYLE_PREF)
        : prev.stylePreference,
      monthReport: hasReportData(byKey.monthReport)
        ? byKey.monthReport
        : hasReportData(prev.monthReport)
          ? prev.monthReport
          : null,
      weekReport: hasReportData(byKey.weekReport)
        ? byKey.weekReport
        : hasReportData(prev.weekReport)
          ? prev.weekReport
          : null,
      followedArtists: Array.isArray(byKey.followedArtists)
        ? byKey.followedArtists.slice(0, MAX_FOLLOWED_ARTISTS)
        : prev.followedArtists,
      recentAlbums: Array.isArray(byKey.recentAlbums)
        ? byKey.recentAlbums.slice(0, MAX_RECENT_ALBUMS)
        : prev.recentAlbums,
      disliked: normalizeDisliked(byKey.disliked),
      endpointStatus,
    });

    if (succeededCount > 0) {
      writeJsonAtomicSafe(s, filePath, snapshot);
    }

    return snapshot;
  })();

  inFlightRefreshes.set(flightKey, task);
  try {
    return await task;
  } finally {
    inFlightRefreshes.delete(flightKey);
  }
}

function getDislikedTrackIds({ stateApi, signals } = {}) {
  const snap = signals !== undefined ? normalizeSnapshot(signals) : getCachedSignals({ stateApi });
  if (!snap || !snap.disliked || !Array.isArray(snap.disliked.trackIds)) {
    return new Set();
  }
  return new Set(normalizeStringIdArray(snap.disliked.trackIds));
}

function getDislikedArtistIds({ stateApi, signals } = {}) {
  const snap = signals !== undefined ? normalizeSnapshot(signals) : getCachedSignals({ stateApi });
  if (!snap || !snap.disliked || !Array.isArray(snap.disliked.artistIds)) {
    return new Set();
  }
  return new Set(normalizeStringIdArray(snap.disliked.artistIds));
}

function getEffectiveBlocklist({ stateApi, baseBlocklist, signals } = {}) {
  const s = resolveStateApi(stateApi);
  const base =
    baseBlocklist && typeof baseBlocklist === 'object'
      ? {
          version: Number(baseBlocklist.version) || 1,
          trackIds: normalizeStringIdArray(baseBlocklist.trackIds),
          artistIds: normalizeStringIdArray(baseBlocklist.artistIds),
          artists: Array.isArray(baseBlocklist.artists) ? baseBlocklist.artists.slice() : [],
        }
      : memory.getBlocklist(s);

  const snap = signals !== undefined ? normalizeSnapshot(signals) : getCachedSignals({ stateApi: s });
  const dislikedTrackIds = getDislikedTrackIds({ stateApi: s, signals: snap });
  const dislikedArtistIds = getDislikedArtistIds({ stateApi: s, signals: snap });

  if (dislikedTrackIds.size === 0 && dislikedArtistIds.size === 0) {
    return base;
  }

  const resolvedArtistNames = [];
  const seenArtistNorms = new Set(
    (Array.isArray(base.artists) ? base.artists : [])
      .map((a) => normalizeArtistKey(a))
      .filter(Boolean)
  );
  const addArtistName = (rawName) => {
    const clean = String(rawName || '').trim();
    const norm = normalizeArtistKey(clean);
    if (!clean || !norm || UNKNOWN_ARTIST_NORM_SET.has(norm) || seenArtistNorms.has(norm)) return;
    seenArtistNorms.add(norm);
    resolvedArtistNames.push(clean);
  };

  if (dislikedArtistIds.size > 0) {
    if (snap) {
      for (const a of Array.isArray(snap.followedArtists) ? snap.followedArtists : []) {
        if (a && a.id != null && dislikedArtistIds.has(String(a.id).trim())) {
          addArtistName(a.name);
        }
      }
      const collectFromRanked = (entries) => {
        for (const entry of Array.isArray(entries) ? entries : []) {
          const song = entry?.song;
          if (!song || !Array.isArray(song.artistIds) || !song.artistIds.length) continue;
          const parts = extractIndividualArtists(song.artist);
          for (let i = 0; i < song.artistIds.length; i++) {
            if (!dislikedArtistIds.has(String(song.artistIds[i]).trim())) continue;
            if (parts.length === song.artistIds.length && parts[i]) {
              addArtistName(parts[i].display);
            } else if (parts.length === 1) {
              addArtistName(parts[0].display);
            }
          }
        }
      };
      collectFromRanked(snap.allTimeTop);
      collectFromRanked(snap.weekTop);
      collectFromRanked(snap.recentSongs);
    }
    const localSongs = typeof s.getSongs === 'function' ? s.getSongs() : [];
    for (const song of Array.isArray(localSongs) ? localSongs : []) {
      if (!song || !Array.isArray(song.artistIds) || !song.artistIds.length) continue;
      const parts = extractIndividualArtists(song.artist);
      for (let i = 0; i < song.artistIds.length; i++) {
        if (!dislikedArtistIds.has(String(song.artistIds[i]).trim())) continue;
        if (parts.length === song.artistIds.length && parts[i]) {
          addArtistName(parts[i].display);
        } else if (parts.length === 1) {
          addArtistName(parts[0].display);
        }
      }
    }
  }

  return {
    ...base,
    version: Number(base.version) || 1,
    trackIds: normalizeStringIdArray([
      ...(Array.isArray(base.trackIds) ? base.trackIds : []),
      ...dislikedTrackIds,
    ]),
    artistIds: normalizeStringIdArray([
      ...(Array.isArray(base.artistIds) ? base.artistIds : []),
      ...dislikedArtistIds,
    ]),
    artists: Array.isArray(base.artists) ? base.artists.slice() : [],
    ...(resolvedArtistNames.length ? { dislikedArtists: resolvedArtistNames } : {}),
  };
}

function buildTrackAffinityMap(signals) {
  const byTrackId = new Map();
  const byArtist = new Map();
  const snap = normalizeSnapshot(signals);
  if (!snap) return { byTrackId, byArtist };

  const dislikedTrackSet = new Set(snap.disliked.trackIds);
  const dislikedArtistIdSet = new Set(snap.disliked.artistIds);
  const dislikedArtistNormSet = new Set();

  // Collect normalized names for disliked artist IDs if known from followed or track metadata
  for (const a of snap.followedArtists) {
    if (a && a.id != null && dislikedArtistIdSet.has(String(a.id))) {
      const norm = normalizeArtistKey(a.name);
      if (norm) dislikedArtistNormSet.add(norm);
    }
  }
  const collectDislikedArtistsFromSongs = (entries) => {
    for (const entry of entries) {
      const song = entry?.song;
      if (!song || !Array.isArray(song.artistIds) || !song.artistIds.length) continue;
      const parts = extractIndividualArtists(song.artist);
      for (let i = 0; i < song.artistIds.length; i++) {
        if (!dislikedArtistIdSet.has(String(song.artistIds[i]))) continue;
        if (parts.length === song.artistIds.length && parts[i]) {
          dislikedArtistNormSet.add(parts[i].norm);
        } else if (parts.length === 1) {
          dislikedArtistNormSet.add(parts[0].norm);
        }
      }
    }
  };
  collectDislikedArtistsFromSongs(snap.allTimeTop);
  collectDislikedArtistsFromSongs(snap.weekTop);
  collectDislikedArtistsFromSongs(snap.recentSongs);

  const trackDelta = new Map();
  const artistStats = new Map();

  const addTrackDelta = (trackId, delta) => {
    const idStr = String(trackId ?? '').trim();
    if (!idStr || dislikedTrackSet.has(idStr) || delta <= 0) return;
    trackDelta.set(idStr, (trackDelta.get(idStr) || 0) + delta);
  };

  const ensureArtistStat = (norm) => {
    let st = artistStats.get(norm);
    if (!st) {
      st = {
        followed: false,
        allTimeCount: 0,
        bestAllTimeRank: Infinity,
        weekCount: 0,
        recentCount: 0,
        recentAlbumCount: 0,
      };
      artistStats.set(norm, st);
    }
    return st;
  };

  const followedNormSet = new Set();
  for (const a of snap.followedArtists) {
    const norm = normalizeArtistKey(a?.name);
    if (!norm || UNKNOWN_ARTIST_NORM_SET.has(norm) || dislikedArtistNormSet.has(norm)) continue;
    followedNormSet.add(norm);
    ensureArtistStat(norm).followed = true;
  }

  // 1. All-time Top 100
  for (let i = 0; i < snap.allTimeTop.length; i++) {
    const item = snap.allTimeTop[i];
    const song = item?.song;
    if (!song || song.id == null) continue;
    const rankFactor = 1 - Math.min(i, 99) / 100;
    addTrackDelta(song.id, 0.08 + 0.12 * rankFactor);
    for (const ar of extractIndividualArtists(song.artist)) {
      if (dislikedArtistNormSet.has(ar.norm)) continue;
      const st = ensureArtistStat(ar.norm);
      st.allTimeCount += 1;
      if (i + 1 < st.bestAllTimeRank) st.bestAllTimeRank = i + 1;
    }
  }

  // 2. Weekly Top
  for (let i = 0; i < snap.weekTop.length; i++) {
    const item = snap.weekTop[i];
    const song = item?.song;
    if (!song || song.id == null) continue;
    const rankFactor = 1 - Math.min(i, 99) / 100;
    addTrackDelta(song.id, 0.06 + 0.1 * rankFactor);
    for (const ar of extractIndividualArtists(song.artist)) {
      if (dislikedArtistNormSet.has(ar.norm)) continue;
      ensureArtistStat(ar.norm).weekCount += 1;
    }
  }

  // 3. Recent 300 Songs (sorted newest first if timestamps exist)
  const recentOrdered = snap.recentSongs.slice().sort((a, b) => (Number(b?.playTime) || 0) - (Number(a?.playTime) || 0));
  const recentRepeatCounts = new Map();
  for (let i = 0; i < recentOrdered.length; i++) {
    const item = recentOrdered[i];
    const song = item?.song;
    if (!song || song.id == null) continue;
    const idStr = String(song.id);
    const seenCnt = recentRepeatCounts.get(idStr) || 0;
    recentRepeatCounts.set(idStr, seenCnt + 1);
    if (seenCnt === 0) {
      const recencyFactor = 1 - Math.min(i, 299) / 300;
      addTrackDelta(idStr, 0.04 + 0.08 * recencyFactor);
    } else if (seenCnt <= 3) {
      addTrackDelta(idStr, 0.02);
    }
    for (const ar of extractIndividualArtists(song.artist)) {
      if (dislikedArtistNormSet.has(ar.norm)) continue;
      ensureArtistStat(ar.norm).recentCount += 1;
    }
  }

  // 4. Recent full albums (artist-level signal)
  for (const al of snap.recentAlbums) {
    for (const ar of extractIndividualArtists(al?.artist)) {
      if (dislikedArtistNormSet.has(ar.norm)) continue;
      ensureArtistStat(ar.norm).recentAlbumCount += 1;
    }
  }

  // 5. Gentle followed-artist bonus for tracks already present in trackDelta
  const songArtistsById = new Map();
  for (const list of [snap.allTimeTop, snap.weekTop, snap.recentSongs]) {
    for (const entry of list) {
      const song = entry?.song;
      if (song && song.id != null && !songArtistsById.has(String(song.id))) {
        songArtistsById.set(String(song.id), song.artist);
      }
    }
  }
  for (const [idStr, baseDelta] of trackDelta.entries()) {
    let total = baseDelta;
    const arStr = songArtistsById.get(idStr);
    if (arStr) {
      const parts = extractIndividualArtists(arStr);
      if (parts.some((p) => dislikedArtistNormSet.has(p.norm))) {
        continue;
      }
      if (parts.some((p) => followedNormSet.has(p.norm))) {
        total += 0.04;
      }
    }
    byTrackId.set(idStr, round3(clamp(AFFINITY_MIN + total, AFFINITY_MIN, AFFINITY_MAX)));
  }

  for (const [norm, st] of artistStats.entries()) {
    if (dislikedArtistNormSet.has(norm)) continue;
    let delta = 0;
    if (st.followed) delta += 0.1;
    if (st.allTimeCount > 0) {
      delta += Math.min(0.14, 0.05 + (st.allTimeCount - 1) * 0.025);
      if (st.bestAllTimeRank <= 10) delta += 0.03;
    }
    if (st.weekCount > 0) {
      delta += Math.min(0.14, 0.06 + (st.weekCount - 1) * 0.025);
    }
    if (st.recentCount > 0) {
      delta += Math.min(0.12, st.recentCount * 0.03);
    }
    if (st.recentAlbumCount > 0) {
      delta += Math.min(0.1, st.recentAlbumCount * 0.05);
    }
    if (delta > 0) {
      byArtist.set(norm, round3(clamp(AFFINITY_MIN + delta, AFFINITY_MIN, AFFINITY_MAX)));
    }
  }

  return { byTrackId, byArtist };
}

function resolveLikedSongsSubset(songs, playlists) {
  const list = Array.isArray(songs) ? songs : [];
  if (!list.length) return [];

  let likedPlaylistName = '';
  if (Array.isArray(playlists)) {
    const likedPl = playlists.find((p) => p && p.isLiked);
    if (likedPl?.name) likedPlaylistName = String(likedPl.name).trim();
  }

  const isMarkedLiked = (s) => {
    if (!s || typeof s !== 'object') return false;
    if (s.isLiked === true) return true;
    const pls = [];
    if (Array.isArray(s.fromPlaylists)) pls.push(...s.fromPlaylists);
    if (s.fromPlaylist) pls.push(s.fromPlaylist);
    if (likedPlaylistName && pls.includes(likedPlaylistName)) return true;
    return pls.some((p) => LIKED_PLAYLIST_RE.test(String(p || '')));
  };

  const hasPlaylistMarkers = list.some(
    (s) => s && (s.isLiked !== undefined || s.fromPlaylist || (Array.isArray(s.fromPlaylists) && s.fromPlaylists.length))
  );
  if (!hasPlaylistMarkers) {
    return list;
  }

  const likedOnly = list.filter(isMarkedLiked);
  // If caller passed songs with playlist names that don't include a liked playlist (e.g. a scene subset),
  // avoid silently returning empty unless liked markers were explicitly present elsewhere.
  if (likedOnly.length > 0 || likedPlaylistName || list.some((s) => s && s.isLiked === false)) {
    return likedOnly;
  }
  return list;
}

function getArtistPersonalHistory(artistName, { signals, songs, plays, playlists, stateApi } = {}) {
  const cleanName = String(artistName || '').trim();
  const targetNorm = normalizeArtistKey(cleanName);
  const empty = {
    likedCount: 0,
    earliestLikedRank: null,
    topRecordRank: null,
    recentPlayCount: 0,
    isFollowed: false,
    recentAlbums: [],
  };
  if (!targetNorm) return empty;

  const snap =
    signals !== undefined
      ? normalizeSnapshot(signals)
      : stateApi
        ? getCachedSignals({ stateApi })
        : null;

  const resolvedSongs =
    songs !== undefined
      ? songs
      : stateApi && typeof stateApi.getSongs === 'function'
        ? stateApi.getSongs()
        : [];
  const resolvedPlays =
    plays !== undefined
      ? plays
      : stateApi && typeof stateApi.getPlays === 'function'
        ? stateApi.getPlays()
        : [];
  const resolvedPlaylists =
    playlists !== undefined
      ? playlists
      : stateApi && typeof stateApi.getPlaylists === 'function'
        ? stateApi.getPlaylists()
        : null;

  // 1. Liked songs count & earliest liked rank (NetEase liked playlist is newest-first:
  // rank 1 = newest liked song, largest 1-based rank = earliest liked song).
  const likedSongs = resolveLikedSongsSubset(resolvedSongs, resolvedPlaylists);
  let likedCount = 0;
  let earliestLikedRank = null;
  for (let i = 0; i < likedSongs.length; i++) {
    const s = likedSongs[i];
    if (!s || !artistFieldMatches(s.artist, targetNorm)) continue;
    likedCount += 1;
    earliestLikedRank = i + 1;
  }

  // 2. Best 1-based rank in historical Top 100 (allTimeTop)
  let topRecordRank = null;
  if (snap && Array.isArray(snap.allTimeTop)) {
    for (let i = 0; i < snap.allTimeTop.length; i++) {
      const song = snap.allTimeTop[i]?.song;
      if (song && artistFieldMatches(song.artist, targetNorm)) {
        topRecordRank = i + 1;
        break;
      }
    }
  }

  // 3. Recent play count across NetEase recentSongs + local plays (deduplicating same song within 60s)
  const matchedRecent = [];
  if (snap && Array.isArray(snap.recentSongs)) {
    for (const item of snap.recentSongs) {
      const song = item?.song;
      if (!song || !artistFieldMatches(song.artist, targetNorm)) continue;
      matchedRecent.push({
        id: song.id != null ? String(song.id) : '',
        ts: Number(item?.playTime) || 0,
      });
    }
  }
  let recentPlayCount = matchedRecent.length;
  for (const p of Array.isArray(resolvedPlays) ? resolvedPlays : []) {
    if (!p || !artistFieldMatches(p.artist, targetNorm)) continue;
    const pId = p.id != null ? String(p.id) : '';
    const pTs = Number(p.ts) || 0;
    const isDuplicate =
      pId !== '' &&
      pTs > 0 &&
      matchedRecent.some((r) => r.id === pId && r.ts > 0 && Math.abs(r.ts - pTs) <= 60 * 1000);
    if (!isDuplicate) {
      recentPlayCount += 1;
    }
  }

  // 4. Followed artist check
  const isFollowed = Boolean(
    snap &&
      Array.isArray(snap.followedArtists) &&
      snap.followedArtists.some((a) => artistFieldMatches(a?.name, targetNorm))
  );

  // 5. Recent albums by this artist
  const recentAlbums = [];
  if (snap && Array.isArray(snap.recentAlbums)) {
    for (const al of snap.recentAlbums) {
      if (!al || !artistFieldMatches(al.artist, targetNorm)) continue;
      recentAlbums.push({
        id: al.id ?? null,
        name: String(al.name || '').trim() || '未知专辑',
        artist: String(al.artist || '').trim(),
        playTime: Number(al.playTime) || 0,
      });
    }
    recentAlbums.sort((a, b) => b.playTime - a.playTime);
  }

  return {
    likedCount,
    earliestLikedRank,
    topRecordRank,
    recentPlayCount,
    isFollowed,
    recentAlbums,
  };
}

function summarizeTopArtistsFromEntries(entries, { limit = 8, includeRank = false } = {}) {
  const map = new Map();
  for (let i = 0; i < (Array.isArray(entries) ? entries.length : 0); i++) {
    const song = entries[i]?.song;
    if (!song) continue;
    for (const ar of extractIndividualArtists(song.artist)) {
      const display = sanitizeLabel(ar.display, 28);
      if (!display) continue;
      let rec = map.get(ar.norm);
      if (!rec) {
        rec = { norm: ar.norm, display, count: 0, bestRank: i + 1 };
        map.set(ar.norm, rec);
      }
      rec.count += 1;
      if (i + 1 < rec.bestRank) rec.bestRank = i + 1;
    }
  }
  return Array.from(map.values())
    .sort((a, b) => b.count - a.count || a.bestRank - b.bestRank || a.norm.localeCompare(b.norm))
    .slice(0, limit)
    .map((r) => (includeRank ? { ...r } : { norm: r.norm, display: r.display, count: r.count }));
}

function formatRatioPercent(ratio, isFractionList = false) {
  const num = Number(ratio);
  if (!Number.isFinite(num) || num <= 0) return '';
  const pct = isFractionList ? round1(num * 100) : round1(num);
  return Number.isInteger(pct) ? `${pct}%` : `${pct}%`;
}

function isFractionSeries(items) {
  const vals = (Array.isArray(items) ? items : [])
    .map((x) => Number(x?.ratio))
    .filter((v) => Number.isFinite(v) && v > 0);
  if (!vals.length) return false;
  const maxVal = Math.max(...vals);
  const sumVal = vals.reduce((a, b) => a + b, 0);
  return maxVal <= 1 && sumVal <= 1.15;
}

function formatStylePreferenceCompact(stylePreference, { maxItems = 5, withSubTags = true } = {}) {
  const list = Array.isArray(stylePreference) ? stylePreference.slice(0, maxItems) : [];
  if (!list.length) return '';
  const frac = isFractionSeries(list);
  const parts = [];
  for (const item of list) {
    const name = sanitizeLabel(item?.tagName, 20);
    if (!name) continue;
    const pct = formatRatioPercent(item?.ratio, frac);
    let text = pct ? `${name} ${pct}` : name;
    if (withSubTags && Array.isArray(item?.subTags) && item.subTags.length) {
      const subs = item.subTags
        .map((s) => sanitizeLabel(typeof s === 'string' ? s : s?.tagName, 16))
        .filter(Boolean)
        .slice(0, 3);
      if (subs.length) text += `（${subs.join('、')}）`;
    }
    parts.push(text);
  }
  return parts.join('、');
}

function formatNamedRatiosCompact(items, maxItems = 4) {
  const list = Array.isArray(items) ? items.slice(0, maxItems) : [];
  if (!list.length) return '';
  const frac = isFractionSeries(list);
  return list
    .map((item) => {
      const name = sanitizeLabel(item?.name || item?.label, 20);
      if (!name) return '';
      const pct = formatRatioPercent(item?.ratio, frac);
      return pct ? `${name} ${pct}` : name;
    })
    .filter(Boolean)
    .join('、');
}

function formatSignalsForDistill(signals) {
  const snap = normalizeSnapshot(signals);
  if (!snap) return '';

  const bullets = [];

  // 1. Historical Top Artists (all-time Top 100)
  const histArtists = summarizeTopArtistsFromEntries(snap.allTimeTop, { limit: 8, includeRank: true });
  if (histArtists.length) {
    const text = histArtists
      .map((a) => `${a.display}(${a.count}首/#${a.bestRank})`)
      .join('、');
    bullets.push(`- **历史高频艺人（总榜 Top 100）**：${text}`);
  }

  // 2. Recent Listening Trend (weekTop + recentSongs + weekReport)
  const recentCombined = [...snap.weekTop, ...snap.recentSongs];
  const recentArtists = summarizeTopArtistsFromEntries(recentCombined, { limit: 8 });
  const recentParts = [];
  if (recentArtists.length) {
    recentParts.push(
      `近期集中收听 ${recentArtists.map((a) => `${a.display}(${a.count}次)`).join('、')}`
    );
  }
  if (snap.weekTop.length) {
    const topTracks = snap.weekTop
      .slice(0, 3)
      .map((item) => {
        const title = sanitizeLabel(item?.song?.name, 26);
        const artist = sanitizeLabel(item?.song?.artist, 22);
        return title ? (artist ? `《${title}》-${artist}` : `《${title}》`) : '';
      })
      .filter(Boolean);
    if (topTracks.length) recentParts.push(`周榜前列：${topTracks.join('、')}`);
  }
  if (hasReportData(snap.weekReport)) {
    const wkGenres = formatNamedRatiosCompact(snap.weekReport.topGenres, 3);
    const wkLangs = formatNamedRatiosCompact(snap.weekReport.topLanguages, 3);
    if (wkGenres) recentParts.push(`近一周曲风：${wkGenres}`);
    if (wkLangs) recentParts.push(`近一周语种：${wkLangs}`);
  }
  if (recentParts.length) {
    bullets.push(`- **近期实听趋势（周榜 & 近300首）**：${recentParts.join('；')}`);
  }

  // 3. Official NetEase Style Preference
  const styleText = formatStylePreferenceCompact(snap.stylePreference, { maxItems: 5, withSubTags: true });
  if (styleText) {
    bullets.push(`- **网易云官方曲风偏好**：${styleText}`);
  }

  // 4. Real Listening Clock & Report (prefer monthReport, fallback to weekReport)
  const report = hasReportData(snap.monthReport)
    ? snap.monthReport
    : hasReportData(snap.weekReport)
      ? snap.weekReport
      : null;
  if (report) {
    const clockParts = [];
    const scopeLabel = report.type === 'week' ? '近一周' : '月度';
    if (report.totalHours > 0) {
      let hrStr = `${scopeLabel}累计 ${report.totalHours}h`;
      const details = [];
      if (report.avgDailyHours > 0) details.push(`日均 ${report.avgDailyHours}h`);
      if (report.listenDays > 0) details.push(`活跃 ${report.listenDays} 天`);
      if (details.length) hrStr += `（${details.join(' / ')}）`;
      clockParts.push(hrStr);
    }
    const slotsText = formatNamedRatiosCompact(report.timeSlots, 4);
    if (slotsText) clockParts.push(`高峰时段：${slotsText}`);
    const repGenres = formatNamedRatiosCompact(report.topGenres, 4);
    if (repGenres) clockParts.push(`${scopeLabel}主导曲风：${repGenres}`);
    const repLangs = formatNamedRatiosCompact(report.topLanguages, 3);
    if (repLangs) clockParts.push(`${scopeLabel}语种：${repLangs}`);
    if (report.topSong && report.topSong.name) {
      const tName = sanitizeLabel(report.topSong.name, 28);
      const tArtist = sanitizeLabel(report.topSong.artist, 22);
      const cnt = report.topSong.playCount > 0 ? `（${report.topSong.playCount}次）` : '';
      if (tName) {
        clockParts.push(`高频循环单曲：${tArtist ? `《${tName}》-${tArtist}` : `《${tName}》`}${cnt}`);
      }
    }
    if (clockParts.length) {
      bullets.push(`- **真实收听作息与报告**：${clockParts.join('；')}`);
    }
  }

  // 5. Recent Full Albums
  if (snap.recentAlbums.length) {
    const albumItems = snap.recentAlbums
      .slice(0, 6)
      .map((al) => {
        const name = sanitizeLabel(al?.name, 26);
        const artist = sanitizeLabel(al?.artist, 22);
        return name ? (artist && artist !== '未知歌手' ? `《${name}》-${artist}` : `《${name}》`) : '';
      })
      .filter(Boolean);
    if (albumItems.length) {
      bullets.push(`- **近期整专收听**：${albumItems.join('、')}`);
    }
  }

  // 6. Followed Artists (compact sample)
  if (snap.followedArtists.length) {
    const sample = snap.followedArtists
      .slice(0, 10)
      .map((a) => sanitizeLabel(a?.name, 24))
      .filter(Boolean);
    if (sample.length) {
      bullets.push(`- **关注音乐人（共 ${snap.followedArtists.length} 位）**：${sample.join('、')}`);
    }
  }

  if (!bullets.length) return '';
  return `## 网易云实时行为画像（历史底盘 × 近期增量 × 真实作息）\n${bullets.join('\n')}`;
}

function formatSignalsForAgent(signals) {
  const snap = normalizeSnapshot(signals);
  if (!snap) return '';

  const lines = [];

  // Line 1: Dynamic style preference + recent language shift
  const validWeekReport = hasReportData(snap.weekReport) ? snap.weekReport : null;
  const validMonthReport = hasReportData(snap.monthReport) ? snap.monthReport : null;
  const styleCompact =
    formatStylePreferenceCompact(snap.stylePreference, { maxItems: 4, withSubTags: false }) ||
    formatNamedRatiosCompact(validWeekReport?.topGenres, 4) ||
    formatNamedRatiosCompact(validMonthReport?.topGenres, 4);
  const langCompact =
    formatNamedRatiosCompact(validWeekReport?.topLanguages, 3) ||
    formatNamedRatiosCompact(validMonthReport?.topLanguages, 3);
  if (styleCompact || langCompact) {
    const parts = [];
    if (styleCompact) parts.push(`曲风 ${styleCompact}`);
    if (langCompact) parts.push(`语种 ${langCompact}`);
    lines.push(`近期动态偏好：${parts.join('｜')}`);
  }

  // Line 2: Recent rising / hot artists (weekTop + recentSongs)
  const histArtists = summarizeTopArtistsFromEntries(snap.allTimeTop, { limit: 6 });
  const histSet = new Set(histArtists.map((a) => a.norm));
  const recentArtists = summarizeTopArtistsFromEntries([...snap.weekTop, ...snap.recentSongs], { limit: 6 });
  if (recentArtists.length) {
    const names = recentArtists.map((a) => a.display);
    const rising = recentArtists.filter((a) => !histSet.has(a.norm)).slice(0, 2).map((a) => a.display);
    const deltaHint = rising.length && histArtists.length ? `（新升温：${rising.join('、')}）` : '';
    lines.push(`近期高频艺人：${names.join('、')}${deltaHint}`);
  }

  // Line 3: Historical all-time anchors
  if (histArtists.length) {
    lines.push(`历史总榜常青：${histArtists.slice(0, 5).map((a) => a.display).join('、')}`);
  }

  // Line 4: Real listening clock
  const report = validMonthReport || validWeekReport;
  if (report) {
    const clockParts = [];
    if (report.avgDailyHours > 0) clockParts.push(`日均 ${report.avgDailyHours}h`);
    else if (report.totalHours > 0) clockParts.push(`累计 ${report.totalHours}h`);
    const slots = formatNamedRatiosCompact(report.timeSlots, 4);
    if (slots) clockParts.push(`高峰 ${slots}`);
    if (clockParts.length) {
      lines.push(`真实听歌作息：${clockParts.join('，')}`);
    }
  }

  // Line 5: Recent full-album listens
  if (snap.recentAlbums.length) {
    const albums = snap.recentAlbums
      .slice(0, 3)
      .map((al) => {
        const name = sanitizeLabel(al?.name, 22);
        const artist = sanitizeLabel(al?.artist, 18);
        return name ? (artist && artist !== '未知歌手' ? `《${name}》(${artist})` : `《${name}》`) : '';
      })
      .filter(Boolean);
    if (albums.length) {
      lines.push(`近期整专收听：${albums.join('、')}`);
    }
  }

  return lines.slice(0, 5).join('\n');
}

module.exports = {
  ACCOUNT_SIGNALS_FILENAME,
  SCHEMA_VERSION,
  REFRESH_TTL_MS,
  AFFINITY_MIN,
  AFFINITY_MAX,
  hasReportData,
  getCachedSignals,
  refreshAccountSignals,
  getDislikedTrackIds,
  getDislikedArtistIds,
  getEffectiveBlocklist,
  buildTrackAffinityMap,
  getArtistPersonalHistory,
  formatSignalsForDistill,
  formatSignalsForAgent,
};
