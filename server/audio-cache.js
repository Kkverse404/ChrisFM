const fs = require('fs');
const path = require('path');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');
const state = require('./state');
const netease = require('./netease');
const rotation = require('./rotation');
const memory = require('./memory');
const artistBio = require('./artist-bio');

const AUDIO_CACHE_DIR = path.join(state.DATA_DIR, 'audio_cache');
const MIN_AUDIO_BYTES = 16 * 1024;
const MAX_SINGLE_FILE_BYTES = 40 * 1024 * 1024;
const MAX_CACHE_FILES = 18;
const MAX_CACHE_BYTES = 180 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 45000;
const STALE_TMP_MS = 5 * 60 * 1000;
const UNPLAYABLE_TTL_MS = 5 * 60 * 1000;
const MAX_UNPLAYABLE_MEMO = 1000;
const PLAYABILITY_PROBE_CONCURRENCY = 3;
const NON_MUSIC_PLAYLIST_RE =
  netease.NON_MUSIC_PLAYLIST_RE ||
  /英语磨耳朵|英语演讲|(?<![A-Za-z])(?:BBC|TED)(?![A-Za-z])|听力|有声书|白噪音|助眠雨声/i;

const AUDIO_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
};

const inFlight = new Map();
const unplayableMemo = new Map();
let protectedTrackIds = new Set();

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

function setProtectedTrackIds(ids = []) {
  const next = new Set();
  const list = ids instanceof Set ? Array.from(ids) : Array.isArray(ids) ? ids : [ids];
  for (const id of list) {
    const clean = safeTrackId(id && typeof id === 'object' ? id.id : id);
    if (clean) next.add(clean);
  }
  protectedTrackIds = next;
  return Array.from(protectedTrackIds);
}

function getProtectedTrackIds() {
  return Array.from(protectedTrackIds);
}

function cleanupStaleTempFiles({ cleanForeign = false, now = Date.now() } = {}) {
  if (!fs.existsSync(AUDIO_CACHE_DIR)) return 0;
  let names = [];
  try {
    names = fs.readdirSync(AUDIO_CACHE_DIR);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of names) {
    if (!name.endsWith('.tmp')) continue;
    const filePath = path.join(AUDIO_CACHE_DIR, name);
    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    const isOwnActive = name.includes(`.${process.pid}.`) && now - stat.mtimeMs <= STALE_TMP_MS;
    if ((cleanForeign && !isOwnActive) || now - stat.mtimeMs > STALE_TMP_MS) {
      try {
        fs.unlinkSync(filePath);
        removed += 1;
      } catch {
        // ignore
      }
    }
  }
  return removed;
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

function evictLruIfNeeded(protectedPath = '', extraProtectedIds = null) {
  if (!fs.existsSync(AUDIO_CACHE_DIR)) return;
  let names = [];
  try {
    names = fs.readdirSync(AUDIO_CACHE_DIR);
  } catch {
    return;
  }

  const protectedPaths = new Set();
  if (protectedPath) protectedPaths.add(path.resolve(protectedPath));
  for (const pid of protectedTrackIds) {
    protectedPaths.add(path.resolve(getCacheFilePath(pid)));
  }
  if (extraProtectedIds) {
    const extras = extraProtectedIds instanceof Set ? Array.from(extraProtectedIds) : Array.isArray(extraProtectedIds) ? extraProtectedIds : [extraProtectedIds];
    for (const pid of extras) {
      const clean = safeTrackId(pid && typeof pid === 'object' ? pid.id : pid);
      if (clean) protectedPaths.add(path.resolve(getCacheFilePath(clean)));
    }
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
    entries.push({ filePath: path.resolve(filePath), size: stat.size, mtimeMs: stat.mtimeMs });
    totalBytes += stat.size;
  }

  if (entries.length <= MAX_CACHE_FILES && totalBytes <= MAX_CACHE_BYTES) {
    return;
  }

  entries.sort((a, b) => a.mtimeMs - b.mtimeMs);

  while ((entries.length > MAX_CACHE_FILES || totalBytes > MAX_CACHE_BYTES) && entries.length > 0) {
    const idx = entries.findIndex((e) => !protectedPaths.has(e.filePath));
    if (idx === -1) break;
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
  const clean = safeTrackId(idStr);
  if (!clean) return;
  if (unplayableMemo.has(clean)) unplayableMemo.delete(clean);
  unplayableMemo.set(clean, { ts: Date.now(), reason });
  while (unplayableMemo.size > MAX_UNPLAYABLE_MEMO) {
    const oldest = unplayableMemo.keys().next().value;
    if (oldest === undefined) break;
    unplayableMemo.delete(oldest);
  }
}

function isMemoizedUnplayable(idStr) {
  const clean = safeTrackId(idStr);
  if (!clean) return null;
  const hit = unplayableMemo.get(clean);
  if (!hit) return null;
  if (Date.now() - hit.ts > UNPLAYABLE_TTL_MS) {
    unplayableMemo.delete(clean);
    return null;
  }
  return hit;
}

function clearUnplayableMemo() {
  unplayableMemo.clear();
}

// Startup cleanup of stale/foreign .tmp download files
try {
  cleanupStaleTempFiles({ cleanForeign: true });
} catch {
  // non-fatal startup cleanup
}

async function fetchAudioStream(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: AUDIO_HEADERS,
      signal: controller.signal,
    });
    return { res, controller, cleanup: () => clearTimeout(timer) };
  } catch (err) {
    clearTimeout(timer);
    throw err;
  }
}

function createMaxBytesLimiter(maxBytes) {
  let received = 0;
  return new Transform({
    transform(chunk, _enc, cb) {
      received += chunk.length;
      if (received > maxBytes) {
        cb(new Error(`Downloaded file exceeds max size (${maxBytes} bytes)`));
        return;
      }
      cb(null, chunk);
    },
  });
}

async function downloadToCache(idStr, urlInfo, trackObj, attempt = 0) {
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
      try {
        await fetched.res.body?.cancel?.();
      } catch {
        // ignore body cancel errors
      }
      fetched.cleanup();
      fetched = null;
      activeUrlInfo = await netease.getSongUrl(idStr, true);
      if (netease.isTrialOrUnavailable(activeUrlInfo, trackObj)) {
        const isTrial = Boolean(activeUrlInfo?.url);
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
      fetched = await fetchAudioStream(activeUrlInfo.url);
    }

    const { res } = fetched;
    if (!res.ok || !res.body) {
      try {
        await res.body?.cancel?.();
      } catch {}
      throw new Error(`Upstream HTTP ${res.status}`);
    }

    const contentType = String(res.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('text/html') || contentType.includes('application/json')) {
      try {
        await res.body?.cancel?.();
      } catch {}
      throw new Error(`Unexpected content-type: ${contentType}`);
    }

    const declaredLen = Number(res.headers.get('content-length'));
    if (Number.isFinite(declaredLen) && declaredLen > MAX_SINGLE_FILE_BYTES) {
      try {
        await res.body?.cancel?.();
      } catch {}
      throw new Error(`Upstream audio too large (${declaredLen} bytes)`);
    }

    const ws = fs.createWriteStream(tmpPath);
    const limiter = createMaxBytesLimiter(MAX_SINGLE_FILE_BYTES);
    await pipeline(Readable.fromWeb(res.body), limiter, ws);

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
    const msg = String(err?.message || '');
    const isTransientStreamDrop =
      attempt < 1 &&
      /terminated|aborted|ECONNRESET|ETIMEDOUT|socket|network|fetch failed/i.test(msg);
    if (isTransientStreamDrop) {
      if (fetched) {
        try {
          await fetched.res?.body?.cancel?.();
        } catch {}
        fetched.cleanup();
        fetched = null;
      }
      try {
        const refreshed = await netease.getSongUrl(idStr, true);
        if (refreshed?.url && !netease.isTrialOrUnavailable(refreshed, trackObj)) {
          return await downloadToCache(idStr, refreshed, trackObj, attempt + 1);
        }
        if (netease.isTrialOrUnavailable(refreshed, trackObj)) {
          const isTrial = Boolean(refreshed?.url);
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
      } catch {
        // fall through to failure result
      }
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

  const memo = isMemoizedUnplayable(idStr);
  if (memo) {
    return {
      ok: false,
      trackId: normalizeTrackIdOut(idStr),
      playable: false,
      isTrial: memo.reason === 'trial_clip',
      cachedPath: null,
      reason: memo.reason || 'unplayable_cached',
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
  let str = String(s || '');
  if (str && /[^\x00-\x7f]/.test(str)) {
    str = artistBio.toSimplifiedZh(str);
  }
  return str
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function compactStr(s) {
  return normStr(s).replace(/[\s\p{P}\p{S}_]+/gu, '');
}

function splitArtistTokens(artist) {
  return normStr(artist)
    .split(/(?:\s+(?:feat\.?|ft\.?|featuring|with|vs\.?)\s+|[\/,&、;·•]+)/i)
    .map((x) => x.trim())
    .filter((x) => x.length >= 1);
}

function stripParenAlias(s) {
  return normStr(s).replace(/[\(\[（【][^)\]）】]*[\)\]）】]/g, ' ').replace(/\s+/g, ' ').trim();
}

function isPureAscii(s) {
  return /^[a-z0-9\s._'-]+$/i.test(s);
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasSafeSubstringMatch(longer, shorter) {
  if (!longer || !shorter) return false;
  if (isPureAscii(shorter) && isPureAscii(longer)) {
    const re = new RegExp(`(?<![a-z0-9])${escapeRegExp(shorter)}(?![a-z0-9])`, 'i');
    return re.test(longer);
  }
  return longer.includes(shorter);
}

function expandArtistTokens(rawTokens) {
  const out = [];
  for (const tok of rawTokens) {
    out.push(tok);
    const stripped = stripParenAlias(tok);
    if (stripped && stripped !== tok) out.push(stripped);
  }
  return out;
}

function artistsOverlap(a, b) {
  const na = normStr(a);
  const nb = normStr(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const ca = compactStr(na);
  const cb = compactStr(nb);
  if (ca && cb && ca === cb) return true;

  const tokA = expandArtistTokens(splitArtistTokens(na));
  const tokB = expandArtistTokens(splitArtistTokens(nb));
  const setB = new Set(tokB);
  const compactSetB = new Set(tokB.map((t) => compactStr(t)).filter(Boolean));

  for (const ta of tokA) {
    if (setB.has(ta)) return true;
    const cta = compactStr(ta);
    if (cta && compactSetB.has(cta)) return true;
  }

  for (const ta of tokA) {
    for (const tb of tokB) {
      const minLen = Math.min(ta.length, tb.length);
      const maxLen = Math.max(ta.length, tb.length);
      if (minLen < 3 || maxLen === 0) continue;
      if (minLen / maxLen < 0.55) continue;
      const longer = ta.length >= tb.length ? ta : tb;
      const shorter = ta.length >= tb.length ? tb : ta;
      if (hasSafeSubstringMatch(longer, shorter)) return true;
    }
  }
  return false;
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
  if (cTitle === tTitle) return true;

  const minLen = Math.min(cTitle.length, tTitle.length);
  const maxLen = Math.max(cTitle.length, tTitle.length);
  const ratio = maxLen > 0 ? minLen / maxLen : 0;

  if (minLen >= 3 && ratio >= 0.45 && (cTitle.includes(tTitle) || tTitle.includes(cTitle))) {
    return true;
  }
  if (minLen === 2 && ratio >= 0.65 && (cTitle.includes(tTitle) || tTitle.includes(cTitle))) {
    const rawC = normStr(cand.name).replace(/[\(\[（【][^)\]）】]*[\)\]）】]/g, ' ').trim();
    const rawQ = normStr(qName).replace(/[\(\[（【][^)\]）】]*[\)\]）】]/g, ' ').trim();
    const longerRaw = rawC.length >= rawQ.length ? rawC : rawQ;
    const shorterRaw = rawC.length >= rawQ.length ? rawQ : rawC;
    if (hasSafeSubstringMatch(longerRaw, shorterRaw)) return true;
  }

  const words = normStr(qName)
    .split(/[\s\-_\/·:：,，.。]+/)
    .filter((w) => w.length >= 2);
  if (words.length >= 2) {
    const lowerCand = normStr(cand.name);
    const hits = words.filter((w) =>
      w.length === 2 && isPureAscii(w) ? hasSafeSubstringMatch(lowerCand, w) : lowerCand.includes(w)
    ).length;
    if (hits >= Math.ceil(words.length / 2)) return true;
  }
  return false;
}

function scoreLocalSongCandidate(song) {
  let score = 0;
  try {
    if (getCachedFile(song.id)) score += 10000;
  } catch {
    // ignore
  }
  if (song.isLiked) score += 1000;
  score += Math.min(500, Math.max(0, Number(song.pop) || 0));
  return score;
}

function findLocalMatches(qName, qArtist, localSongs, blockedIds = new Set()) {
  const lowerName = normStr(qName);
  const noSpaceName = lowerName.replace(/\s+/g, '');
  const lowerArtist = normStr(qArtist);
  if (!lowerName || !Array.isArray(localSongs) || localSongs.length === 0) return [];

  const titleMatches = (song) => {
    const sn = normStr(song.name);
    return sn === lowerName || (noSpaceName.length >= 2 && sn.replace(/\s+/g, '') === noSpaceName);
  };

  const blocked = blockedIds instanceof Set ? blockedIds : new Set();
  const both = [];
  const nameOnly = [];

  for (const s of localSongs) {
    if (!s || !s.id || blocked.has(String(s.id))) continue;
    if (!titleMatches(s)) continue;
    if (!lowerArtist || artistsOverlap(s.artist, lowerArtist)) {
      both.push(s);
    } else if (!lowerArtist) {
      nameOnly.push(s);
    }
  }

  const pool = both.length > 0 ? both : !lowerArtist ? nameOnly : [];
  if (pool.length <= 1) return pool;
  return pool
    .slice()
    .sort((a, b) => scoreLocalSongCandidate(b) - scoreLocalSongCandidate(a));
}

function findLocalMatch(qName, qArtist, localSongs, blockedIds) {
  const matches = findLocalMatches(qName, qArtist, localSongs, blockedIds);
  return matches[0] || null;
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

function hasArtistCollision(track, blockedArtists) {
  if (!blockedArtists || !(blockedArtists instanceof Set) || !blockedArtists.size) return false;
  const tokens = rotation.splitArtists(track?.artist);
  return tokens.some((a) => blockedArtists.has(a));
}

async function findFirstPlayable(candidates, isPlayableFn, concurrency = PLAYABILITY_PROBE_CONCURRENCY) {
  const list = Array.isArray(candidates) ? candidates : [];
  if (!list.length) return null;
  const batchSize = Math.max(1, Math.min(6, Math.floor(Number(concurrency) || PLAYABILITY_PROBE_CONCURRENCY)));

  for (let i = 0; i < list.length; i += batchSize) {
    const batch = list.slice(i, i + batchSize);
    const checks = await Promise.all(
      batch.map((cand) =>
        Promise.resolve()
          .then(() => isPlayableFn(cand))
          .then((ok) => Boolean(ok))
          .catch(() => false)
      )
    );
    for (let j = 0; j < checks.length; j++) {
      if (checks[j]) return batch[j];
    }
  }
  return null;
}

async function pickPlayableSubstitute({
  localSongs,
  candidatePool = null,
  blockedIds = new Set(),
  blockedArtists = null,
  blocklist = null,
  targetArtist = '',
  contextSong = null,
  ownNames = null,
  likedNames = null,
  rotationCtx = null,
  pool = 'library',
  rng = Math.random,
  isPlayableFn = isTrackPlayable,
  concurrency = PLAYABILITY_PROBE_CONCURRENCY,
}) {
  const effectiveBlocked = blockedIds instanceof Set ? blockedIds : new Set(Array.from(blockedIds || []).map(String));
  const effectiveBlocklist =
    blocklist && typeof blocklist === 'object' ? blocklist : memory.getBlocklist();

  // Discovery-only substitution pool (never leaks library tracks into discovery quota)
  if (pool === 'discovery') {
    const discList = Array.isArray(candidatePool) ? candidatePool : [];
    const scored = [];
    for (const s of discList) {
      if (!s || !s.id) continue;
      const idStr = String(s.id);
      if (
        effectiveBlocked.has(idStr) ||
        isMemoizedUnplayable(idStr) ||
        isNonMusicSong(s) ||
        memory.isTrackBlocked(s, effectiveBlocklist)
      ) {
        continue;
      }
      if (hasArtistCollision(s, blockedArtists)) continue;
      if (rotationCtx) {
        if (rotation.isBlocked(rotationCtx, s)) continue;
        if (rotation.artistFactor(rotationCtx, s) <= 0) continue;
      }
      const w = rotationCtx ? rotation.weightOf(s, rotationCtx) : 1.6;
      scored.push({ song: s, score: w + rng() * 0.15 });
    }
    scored.sort((a, b) => b.score - a.score);
    return await findFirstPlayable(
      scored.slice(0, 20).map((x) => x.song),
      isPlayableFn,
      concurrency
    );
  }

  const library = Array.isArray(localSongs) ? localSongs : [];
  const names = ownNames && likedNames ? { ownNames, likedNames } : getOwnPlaylistNames();
  const contextPlaylists = new Set(getSongPlaylists(contextSong));
  const contextScenePlaylists = new Set(
    [...contextPlaylists].filter((p) => names.ownNames.has(p) && !names.likedNames.has(p))
  );

  // Two-tier rotation-weighted substitute selection (ZERO cached/popularity/multi-playlist bias):
  // Tier 1: same mood/scene playlist, not cooled; Tier 2: full library, not cooled.
  const tier1 = [];
  const tier2 = [];
  const fallbackTier = [];

  for (const s of library) {
    if (!s || !s.id) continue;
    const idStr = String(s.id);
    if (
      effectiveBlocked.has(idStr) ||
      (rotationCtx?.queueIdSet instanceof Set && rotationCtx.queueIdSet.has(idStr)) ||
      isMemoizedUnplayable(idStr) ||
      isNonMusicSong(s) ||
      memory.isTrackBlocked(s, effectiveBlocklist)
    ) {
      continue;
    }

    const artistBlocked = hasArtistCollision(s, blockedArtists);
    const cooled = rotationCtx && (rotation.isBlocked(rotationCtx, s) || rotation.artistFactor(rotationCtx, s) <= 0);
    const weight = rotationCtx ? rotation.weightOf(s, rotationCtx) : 1.0;
    const score = weight + rng() * 0.15;

    if (cooled || artistBlocked) {
      if (!artistBlocked) fallbackTier.push({ song: s, score });
      continue;
    }

    const songPlaylists = getSongPlaylists(s);
    const sameScene =
      contextScenePlaylists.size > 0 && songPlaylists.some((p) => contextScenePlaylists.has(p));
    const sameContext =
      !sameScene && contextPlaylists.size > 0 && songPlaylists.some((p) => contextPlaylists.has(p));

    if (sameScene || sameContext) {
      tier1.push({ song: s, score: score + (sameScene ? 0.5 : 0.2) });
    } else {
      tier2.push({ song: s, score });
    }
  }

  tier1.sort((a, b) => b.score - a.score);
  tier2.sort((a, b) => b.score - a.score);
  fallbackTier.sort((a, b) => b.score - a.score);

  const ordered = [...tier1.slice(0, 10), ...tier2.slice(0, 14), ...fallbackTier.slice(0, 6)];
  const tried = new Set();
  const deduped = [];
  for (const entry of ordered) {
    const cand = entry.song;
    const idStr = String(cand.id);
    if (tried.has(idStr)) continue;
    tried.add(idStr);
    deduped.push(cand);
  }

  return await findFirstPlayable(deduped, isPlayableFn, concurrency);
}

async function resolvePlayableTracks(rawTracks, localSongsArg, optsOrAvoidIds = []) {
  const localSongs = Array.isArray(localSongsArg) ? localSongsArg : state.getSongs();
  const isOpts = optsOrAvoidIds && !Array.isArray(optsOrAvoidIds) && typeof optsOrAvoidIds === 'object';
  const opts = isOpts ? optsOrAvoidIds : { avoidIds: optsOrAvoidIds };

  const rotationCtx = opts.rotationCtx || null;
  const refMap = opts.refMap instanceof Map ? opts.refMap : null;
  const pool = opts.pool === 'discovery' ? 'discovery' : 'library';
  const candidatePool = Array.isArray(opts.candidatePool) ? opts.candidatePool : null;
  const isPlayableFn = typeof opts.isPlayableFn === 'function' ? opts.isPlayableFn : isTrackPlayable;
  const searchSongsFn = typeof opts.searchSongsFn === 'function' ? opts.searchSongsFn : netease.searchSongs;
  const rng = typeof opts.rng === 'function' ? opts.rng : Math.random;
  const preload = opts.preload !== false;

  const effectiveBlocklist =
    opts.blocklist && typeof opts.blocklist === 'object'
      ? opts.blocklist
      : memory.getBlocklist(opts.stateApi);

  const avoidSet = new Set(Array.from(opts.avoidIds || []).map((id) => String(id)));
  if (rotationCtx?.blockedIds instanceof Set) {
    for (const id of rotationCtx.blockedIds) avoidSet.add(String(id));
  }
  const usedIds = new Set();
  const blockedIds = () => new Set([...avoidSet, ...usedIds]);
  const { ownNames, likedNames } = getOwnPlaylistNames();

  const resolved = [];

  for (const item of rawTracks || []) {
    const refCode = item?.ref ? String(item.ref).trim().toUpperCase() : '';
    const refHit = refCode && refMap ? refMap.get(refCode) : null;
    const qName = String(item?.name || refHit?.name || '').trim();
    const qArtist = String(item?.artist || refHit?.artist || '').trim();
    const rawId = item?.id ? String(item.id).trim() : refHit?.id ? String(refHit.id).trim() : '';
    if (!qName && !rawId && !refHit) continue;

    const currentBlocked = blockedIds();
    let chosen = null;
    let contextSong = refHit || null;

    // 0. Direct candidate ref resolution (exact track from buildCandidateSet)
    if (refHit && !currentBlocked.has(String(refHit.id)) && !memory.isTrackBlocked(refHit, effectiveBlocklist)) {
      if (await isPlayableFn(refHit)) {
        chosen = refHit;
      }
    }

    // 1. Direct ID or local library match
    if (!chosen && rawId) {
      const localById = localSongs.find((s) => String(s.id) === rawId);
      contextSong = contextSong || localById || null;
      if (!currentBlocked.has(rawId)) {
        const directCand = localById || {
          id: normalizeTrackIdOut(rawId),
          name: qName || '未知曲目',
          artist: qArtist || '未知歌手',
          durationMs: Number(item?.durationMs || 0),
        };
        if (!memory.isTrackBlocked(directCand, effectiveBlocklist) && (await isPlayableFn(directCand))) {
          chosen = directCand;
        }
      }
    }

    if (!chosen && qName) {
      const localMatches = findLocalMatches(qName, qArtist, localSongs, new Set());
      if (localMatches.length > 0) {
        contextSong = contextSong || localMatches[0];
        const probeLocal = localMatches
          .filter(
            (cand) =>
              cand &&
              cand.id &&
              !currentBlocked.has(String(cand.id)) &&
              !memory.isTrackBlocked(cand, effectiveBlocklist)
          )
          .slice(0, 3);
        chosen = await findFirstPlayable(probeLocal, isPlayableFn, PLAYABILITY_PROBE_CONCURRENCY);
      }
    }

    // 2. Remote NetEase search when no playable local match was found (and no explicit rawId failed)
    if (!chosen && !rawId && qName) {
      try {
        const probeRemoteMatches = async (foundList, strictArtistWhenNonAmbiguous = false) => {
          const matching = (Array.isArray(foundList) ? foundList : []).filter((cand) =>
            isReasonableSearchMatch(cand, qName)
          );
          if (qArtist) {
            matching.sort(
              (a, b) =>
                Number(artistsOverlap(b.artist, qArtist)) - Number(artistsOverlap(a.artist, qArtist))
            );
          }
          const isAmbiguousArtist =
            !qArtist || /^(?:unknown|various|various artists|群星|未知|佚名|va)$/i.test(qArtist.trim());
          const scoped =
            strictArtistWhenNonAmbiguous && !isAmbiguousArtist
              ? matching.filter((cand) => artistsOverlap(cand.artist, qArtist))
              : matching;
          const topMatches = scoped
            .filter(
              (cand) =>
                cand &&
                cand.id &&
                !currentBlocked.has(String(cand.id)) &&
                !memory.isTrackBlocked(cand, effectiveBlocklist)
            )
            .slice(0, 3);
          return await findFirstPlayable(topMatches, isPlayableFn, PLAYABILITY_PROBE_CONCURRENCY);
        };

        const primaryQuery = `${qName} ${qArtist}`.trim();
        const foundPrimary = await searchSongsFn(primaryQuery, 5);
        chosen = await probeRemoteMatches(foundPrimary, false);

        if (!chosen && qArtist) {
          const foundBare = await searchSongsFn(qName, 8);
          chosen = await probeRemoteMatches(foundBare, true);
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

    // 3. Silent substitution from pool when gray, 30s trial, or avoided
    const substitute = await pickPlayableSubstitute({
      localSongs,
      candidatePool,
      blockedIds: blockedIds(),
      blocklist: effectiveBlocklist,
      targetArtist: qArtist,
      contextSong,
      ownNames,
      likedNames,
      rotationCtx,
      pool,
      rng,
      isPlayableFn,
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
  if (preload && resolved.length) {
    preloadTracks(resolved.slice(0, 3), 2);
  }

  return resolved;
}

module.exports = {
  AUDIO_CACHE_DIR,
  MAX_SINGLE_FILE_BYTES,
  MAX_CACHE_FILES,
  MAX_CACHE_BYTES,
  getCachedFile,
  setProtectedTrackIds,
  getProtectedTrackIds,
  evictLruIfNeeded,
  cleanupStaleTempFiles,
  markUnplayable,
  isMemoizedUnplayable,
  clearUnplayableMemo,
  preloadTrack,
  preloadTracks,
  isTrackPlayable,
  isNonMusicSong,
  artistsOverlap,
  findLocalMatch,
  findLocalMatches,
  isReasonableSearchMatch,
  findFirstPlayable,
  pickPlayableSubstitute,
  resolvePlayableTracks,
};
