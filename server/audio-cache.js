const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const state = require('./state');
const netease = require('./netease');

const AUDIO_CACHE_DIR = path.join(state.DATA_DIR, 'audio_cache');
const MIN_AUDIO_BYTES = 16 * 1024;
const MAX_CACHE_FILES = 18;
const MAX_CACHE_BYTES = 180 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 45000;
const STALE_TMP_MS = 5 * 60 * 1000;
const UNPLAYABLE_TTL_MS = 5 * 60 * 1000;
const NON_MUSIC_PLAYLIST_RE = /英语磨耳朵|英语演讲|BBC|TED|听力|有声书|白噪音|助眠雨声/i;

const AUDIO_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
};

const inFlight = new Map();
const unplayableMemo = new Map();

function ensureCacheDir() {
  fs.mkdirSync(AUDIO_CACHE_DIR, { recursive: true });
}

function safeTrackId(trackId) {
  return String(trackId ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '');
}

function normalizeTrackIdOut(idStr) {
  const num = Number(idStr);
  return Number.isSafeInteger(num) && String(num) === idStr ? num : idStr;
}

function getCacheFilePath(idStr) {
  return path.join(AUDIO_CACHE_DIR, `${idStr}.mp3`);
}

function getCachedFile(trackId) {
  const idStr = safeTrackId(trackId);
  if (!idStr) return null;

  const filePath = getCacheFilePath(idStr);
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size <= MIN_AUDIO_BYTES) return null;
    try {
      const now = new Date();
      fs.utimesSync(filePath, now, now);
    } catch {
      // Ignore mtime update failures if file is currently being read
    }
    return filePath;
  } catch {
    return null;
  }
}

function evictLruIfNeeded(protectedPath = '') {
  if (!fs.existsSync(AUDIO_CACHE_DIR)) return;
  let names = [];
  try {
    names = fs.readdirSync(AUDIO_CACHE_DIR);
  } catch {
    return;
  }

  const now = Date.now();
  const entries = [];
  let totalBytes = 0;

  for (const name of names) {
    const filePath = path.join(AUDIO_CACHE_DIR, name);
    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;

    if (name.endsWith('.tmp')) {
      if (now - stat.mtimeMs > STALE_TMP_MS) {
        try {
          fs.unlinkSync(filePath);
        } catch {
          // ignore
        }
      }
      continue;
    }

    if (!name.endsWith('.mp3')) continue;
    entries.push({ filePath, size: stat.size, mtimeMs: stat.mtimeMs });
    totalBytes += stat.size;
  }

  if (entries.length <= MAX_CACHE_FILES && totalBytes <= MAX_CACHE_BYTES) {
    return;
  }

  entries.sort((a, b) => a.mtimeMs - b.mtimeMs);

  while ((entries.length > MAX_CACHE_FILES || totalBytes > MAX_CACHE_BYTES) && entries.length > 0) {
    let idx = entries.findIndex((e) => e.filePath !== protectedPath);
    if (idx === -1) idx = 0;
    const [victim] = entries.splice(idx, 1);
    totalBytes -= victim.size;
    try {
      fs.unlinkSync(victim.filePath);
    } catch {
      // ignore locked files
    }
  }
}

function markUnplayable(idStr, reason) {
  unplayableMemo.set(idStr, { ts: Date.now(), reason });
}

function isMemoizedUnplayable(idStr) {
  const hit = unplayableMemo.get(idStr);
  if (!hit) return null;
  if (Date.now() - hit.ts > UNPLAYABLE_TTL_MS) {
    unplayableMemo.delete(idStr);
    return null;
  }
  return hit;
}

async function fetchAudioStream(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: AUDIO_HEADERS,
      signal: controller.signal,
    });
    return { res, cleanup: () => clearTimeout(timer) };
  } catch (err) {
    clearTimeout(timer);
    throw err;
  }
}

async function downloadToCache(idStr, urlInfo, trackObj) {
  ensureCacheDir();
  const finalPath = getCacheFilePath(idStr);
  const tmpPath = path.join(
    AUDIO_CACHE_DIR,
    `${idStr}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}.tmp`
  );

  let activeUrlInfo = urlInfo;
  let fetched = null;

  try {
    fetched = await fetchAudioStream(activeUrlInfo.url);
    if (fetched.res.status === 403 || fetched.res.status === 404) {
      fetched.cleanup();
      activeUrlInfo = await netease.getSongUrl(idStr, true);
      if (netease.isTrialOrUnavailable(activeUrlInfo, trackObj)) {
        const isTrial = Boolean(activeUrlInfo?.url);
        return {
          ok: false,
          trackId: normalizeTrackIdOut(idStr),
          playable: false,
          isTrial,
          cachedPath: null,
          reason: isTrial ? 'trial_clip' : 'unavailable',
        };
      }
      fetched = await fetchAudioStream(activeUrlInfo.url);
    }

    const { res } = fetched;
    if (!res.ok || !res.body) {
      throw new Error(`Upstream HTTP ${res.status}`);
    }

    const contentType = String(res.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('text/html') || contentType.includes('application/json')) {
      throw new Error(`Unexpected content-type: ${contentType}`);
    }

    const ws = fs.createWriteStream(tmpPath);
    await pipeline(Readable.fromWeb(res.body), ws);

    const stat = fs.statSync(tmpPath);
    if (stat.size <= MIN_AUDIO_BYTES) {
      throw new Error(`Downloaded file too small (${stat.size} bytes)`);
    }

    try {
      fs.renameSync(tmpPath, finalPath);
    } catch (renameErr) {
      // On Windows, if an existing small/corrupt file blocks rename, try unlinking first
      const alreadyValid = getCachedFile(idStr);
      if (alreadyValid) {
        try {
          fs.unlinkSync(tmpPath);
        } catch {
          // ignore
        }
        return {
          ok: true,
          trackId: normalizeTrackIdOut(idStr),
          playable: true,
          isTrial: false,
          cachedPath: alreadyValid,
          reason: 'cached',
        };
      }
      try {
        if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath);
        fs.renameSync(tmpPath, finalPath);
      } catch {
        throw renameErr;
      }
    }

    evictLruIfNeeded(finalPath);
    return {
      ok: true,
      trackId: normalizeTrackIdOut(idStr),
      playable: true,
      isTrial: false,
      cachedPath: finalPath,
      reason: 'downloaded',
    };
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    return {
      ok: false,
      trackId: normalizeTrackIdOut(idStr),
      playable: false,
      isTrial: false,
      cachedPath: null,
      reason: err?.message || 'download_failed',
    };
  } finally {
    if (fetched) fetched.cleanup();
  }
}

async function preloadTrack(track) {
  const trackObj = track && typeof track === 'object' ? track : { id: track };
  const idStr = safeTrackId(trackObj.id);
  if (!idStr) {
    return {
      ok: false,
      trackId: '',
      playable: false,
      isTrial: false,
      cachedPath: null,
      reason: 'invalid_track_id',
    };
  }

  const cachedPath = getCachedFile(idStr);
  if (cachedPath) {
    return {
      ok: true,
      trackId: normalizeTrackIdOut(idStr),
      playable: true,
      isTrial: false,
      cachedPath,
      reason: 'cached',
    };
  }

  if (inFlight.has(idStr)) {
    return inFlight.get(idStr);
  }

  const job = (async () => {
    try {
      const urlInfo = await netease.getSongUrl(idStr);
      if (netease.isTrialOrUnavailable(urlInfo, trackObj)) {
        const isTrial = Boolean(urlInfo?.url);
        const reason = isTrial ? 'trial_clip' : 'unavailable';
        markUnplayable(idStr, reason);
        return {
          ok: false,
          trackId: normalizeTrackIdOut(idStr),
          playable: false,
          isTrial,
          cachedPath: null,
          reason,
        };
      }
      return await downloadToCache(idStr, urlInfo, trackObj);
    } catch (err) {
      return {
        ok: false,
        trackId: normalizeTrackIdOut(idStr),
        playable: false,
        isTrial: false,
        cachedPath: null,
        reason: err?.message || 'preload_error',
      };
    } finally {
      inFlight.delete(idStr);
    }
  })();

  inFlight.set(idStr, job);
  return job;
}

function preloadTracks(tracks, concurrency = 2) {
  const list = Array.isArray(tracks) ? tracks : [];
  const deduped = [];
  const seen = new Set();

  for (const t of list) {
    const idStr = safeTrackId(t && typeof t === 'object' ? t.id : t);
    if (!idStr || seen.has(idStr)) continue;
    seen.add(idStr);
    deduped.push(t);
  }

  if (!deduped.length) return Promise.resolve([]);

  const limit = Math.max(1, Math.min(Number(concurrency) || 2, deduped.length));
  const results = new Array(deduped.length);
  let cursor = 0;

  async function worker() {
    while (cursor < deduped.length) {
      const idx = cursor++;
      try {
        results[idx] = await preloadTrack(deduped[idx]);
      } catch (err) {
        results[idx] = {
          ok: false,
          trackId: safeTrackId(deduped[idx]?.id ?? deduped[idx]),
          playable: false,
          isTrial: false,
          cachedPath: null,
          reason: err?.message || 'preload_error',
        };
      }
    }
  }

  const workers = Array.from({ length: limit }, () => worker());
  return Promise.all(workers)
    .then(() => results)
    .catch(() => results);
}

function normStr(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function splitArtistTokens(artist) {
  return normStr(artist)
    .split(/[\/,&、;]+/)
    .map((x) => x.trim())
    .filter((x) => x.length >= 1);
}

function artistsOverlap(a, b) {
  const na = normStr(a);
  const nb = normStr(b);
  if (!na || !nb) return false;
  if (na.includes(nb) || nb.includes(na)) return true;
  const tokA = splitArtistTokens(na);
  const tokB = new Set(splitArtistTokens(nb));
  return tokA.some((t) => tokB.has(t));
}

function cleanTitleForMatch(s) {
  return normStr(s)
    .replace(/[\(\[（【][^)\]）】]*[\)\]）】]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

function isReasonableSearchMatch(cand, qName) {
  if (!cand || !cand.name) return false;
  const cTitle = cleanTitleForMatch(cand.name);
  const tTitle = cleanTitleForMatch(qName);
  if (!cTitle || !tTitle) return false;
  if (cTitle.includes(tTitle) || tTitle.includes(cTitle)) return true;

  const words = normStr(qName)
    .split(/[\s\-_\/·:：,，.。]+/)
    .filter((w) => w.length >= 2);
  if (words.length >= 2) {
    const lowerCand = normStr(cand.name);
    const hits = words.filter((w) => lowerCand.includes(w)).length;
    if (hits >= Math.ceil(words.length / 2)) return true;
  }
  return false;
}

function findLocalMatch(qName, qArtist, localSongs, blockedIds) {
  const lowerName = normStr(qName);
  const lowerArtist = normStr(qArtist);
  if (!lowerName) return null;

  const exactBoth = localSongs.find(
    (s) =>
      !blockedIds.has(String(s.id)) &&
      normStr(s.name) === lowerName &&
      (!lowerArtist || artistsOverlap(s.artist, lowerArtist))
  );
  if (exactBoth) return exactBoth;

  if (!lowerArtist) {
    const exactName = localSongs.find(
      (s) => !blockedIds.has(String(s.id)) && normStr(s.name) === lowerName
    );
    return exactName || null;
  }

  return null;
}

async function isTrackPlayable(track) {
  if (!track || !track.id) return false;
  const idStr = safeTrackId(track.id);
  if (!idStr) return false;
  if (getCachedFile(idStr)) return true;
  if (isMemoizedUnplayable(idStr)) return false;

  try {
    const urlInfo = await netease.getSongUrl(idStr);
    if (netease.isTrialOrUnavailable(urlInfo, track)) {
      markUnplayable(idStr, urlInfo?.url ? 'trial_clip' : 'unavailable');
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function getOwnPlaylistNames() {
  const ownNames = new Set();
  const likedNames = new Set();
  try {
    const playlists = state.getPlaylists();
    for (const pl of playlists || []) {
      if (!pl?.name) continue;
      if (pl.isLiked) likedNames.add(pl.name);
      if (pl.isUserCreated || pl.isLiked) ownNames.add(pl.name);
    }
  } catch {
    // ignore
  }
  return { ownNames, likedNames };
}

function getSongPlaylists(song) {
  const list = [];
  if (Array.isArray(song?.fromPlaylists)) list.push(...song.fromPlaylists);
  if (song?.fromPlaylist && !list.includes(song.fromPlaylist)) list.push(song.fromPlaylist);
  return list.filter(Boolean);
}

function isNonMusicSong(song) {
  const pls = getSongPlaylists(song);
  return pls.length > 0 && pls.every((p) => NON_MUSIC_PLAYLIST_RE.test(p));
}

async function pickPlayableSubstitute({
  localSongs,
  blockedIds,
  targetArtist,
  contextSong,
  ownNames,
  likedNames,
}) {
  const contextPlaylists = new Set(getSongPlaylists(contextSong));
  const contextScenePlaylists = new Set(
    [...contextPlaylists].filter((p) => ownNames.has(p) && !likedNames.has(p))
  );
  const artistHint = targetArtist || contextSong?.artist || '';

  const scored = [];
  for (const s of localSongs) {
    if (!s || !s.id) continue;
    const idStr = String(s.id);
    if (blockedIds.has(idStr) || isMemoizedUnplayable(idStr) || isNonMusicSong(s)) continue;

    let score = 0;
    if (artistHint && artistsOverlap(s.artist, artistHint)) {
      score += 100;
    }

    const songPlaylists = getSongPlaylists(s);
    if (songPlaylists.some((p) => contextScenePlaylists.has(p))) {
      score += 65;
    } else if (songPlaylists.some((p) => contextPlaylists.has(p))) {
      score += 25;
    }

    if (songPlaylists.some((p) => ownNames.has(p))) {
      score += 20;
    }
    if (songPlaylists.length >= 2) {
      score += 14;
    }
    const pop = Number(s.pop || 0);
    if (pop >= 85) score += 10;
    else if (pop >= 65) score += 5;

    if (getCachedFile(idStr)) {
      score += 8;
    }

    // Gentle jitter so substitutions feel fresh across adjacent slots
    score += Math.random() * 6;
    scored.push({ song: s, score });
  }

  scored.sort((a, b) => b.score - a.score);

  const maxAttempts = Math.min(18, scored.length);
  for (let i = 0; i < maxAttempts; i++) {
    const candidate = scored[i].song;
    if (await isTrackPlayable(candidate)) {
      return candidate;
    }
  }

  return null;
}

async function resolvePlayableTracks(rawTracks, localSongsArg, avoidIds = []) {
  const localSongs = Array.isArray(localSongsArg) ? localSongsArg : state.getSongs();
  const avoidSet = new Set(Array.from(avoidIds || []).map((id) => String(id)));
  const usedIds = new Set();
  const blockedIds = () => new Set([...avoidSet, ...usedIds]);
  const { ownNames, likedNames } = getOwnPlaylistNames();

  const resolved = [];

  for (const item of rawTracks || []) {
    const qName = String(item?.name || '').trim();
    const qArtist = String(item?.artist || '').trim();
    const rawId = item?.id ? String(item.id).trim() : '';
    if (!qName && !rawId) continue;

    const currentBlocked = blockedIds();
    let chosen = null;
    let contextSong = null;

    // 1. Direct ID or local library match
    if (rawId) {
      const localById = localSongs.find((s) => String(s.id) === rawId);
      contextSong = localById || null;
      if (!currentBlocked.has(rawId)) {
        const directCand = localById || {
          id: normalizeTrackIdOut(rawId),
          name: qName || '未知曲目',
          artist: qArtist || '未知歌手',
          durationMs: Number(item?.durationMs || 0),
        };
        if (await isTrackPlayable(directCand)) {
          chosen = directCand;
        }
      }
    }

    if (!chosen && qName) {
      const localMatch = findLocalMatch(qName, qArtist, localSongs, new Set());
      if (localMatch) {
        contextSong = localMatch;
        if (!currentBlocked.has(String(localMatch.id)) && (await isTrackPlayable(localMatch))) {
          chosen = localMatch;
        }
      }
    }

    // 2. Remote NetEase search when not matched locally (and no explicit rawId failed)
    if (!chosen && !rawId && qName && !contextSong) {
      try {
        const found = await netease.searchSongs(`${qName} ${qArtist}`.trim(), 5);
        const matching = (found || []).filter((cand) => isReasonableSearchMatch(cand, qName));
        if (qArtist) {
          matching.sort(
            (a, b) =>
              Number(artistsOverlap(b.artist, qArtist)) - Number(artistsOverlap(a.artist, qArtist))
          );
        }
        for (const cand of matching.slice(0, 3)) {
          if (!cand || !cand.id || currentBlocked.has(String(cand.id))) continue;
          if (await isTrackPlayable(cand)) {
            chosen = cand;
            break;
          }
        }
      } catch {
        // Fall through to local substitution
      }
    }

    if (chosen) {
      usedIds.add(String(chosen.id));
      resolved.push({
        ...chosen,
        reason: item?.reason || '',
        substituted: false,
      });
      continue;
    }

    // 3. Silent substitution from local library when gray, 30s trial, or avoided
    const substitute = await pickPlayableSubstitute({
      localSongs,
      blockedIds: blockedIds(),
      targetArtist: qArtist,
      contextSong,
      ownNames,
      likedNames,
    });

    if (substitute) {
      usedIds.add(String(substitute.id));
      resolved.push({
        ...substitute,
        reason: item?.reason || '',
        substituted: true,
      });
    }
  }

  // Kick off background preloading for the first 3 resolved tracks without blocking return
  if (resolved.length) {
    preloadTracks(resolved.slice(0, 3), 2);
  }

  return resolved;
}

module.exports = {
  AUDIO_CACHE_DIR,
  getCachedFile,
  preloadTrack,
  preloadTracks,
  resolvePlayableTracks,
};
