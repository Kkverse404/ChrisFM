const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const express = require('express');
const cors = require('cors');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const state = require('./state');
const hosts = require('./hosts');
const netease = require('./netease');
const distill = require('./distill');
const brain = require('./brain');
const tts = require('./tts');
const router = require('./router');
const radioEngine = require('./radio-engine');
const schedule = require('./schedule');
const rotation = require('./rotation');
const candidates = require('./candidates');
const discovery = require('./discovery');
const selection = require('./selection');
const autoDrift = require('./auto-drift');
const stations = require('./stations');
const memory = require('./memory');
const actions = require('./actions');
const featureService = require('./feature-service');
const planService = require('./plan-service');
const access = require('./access');
const broadcast = require('./broadcast');
const liveMixer = require('./live-mixer');
const voiceAssets = require('./voice-assets');
const voiceAssetsSync = require('./voice-assets-sync');
const accountSignals = require('./account-signals');
const musicology = require('./musicology');
const agentMemory = require('./agent-memory');
const hostAgent = require('./host-agent');
const { createFeatureRouter } = require('./routes/feature');
const { createPlanRouter } = require('./routes/plan');

const VALID_HERO_LAYOUTS = new Set(['split', 'center']);
const VALID_ACCENT_COLORS = new Set(['vermilion', 'cobalt', 'titanium']);
const VALID_FONT_FAMILIES = new Set(['fusion', 'unifont', 'maple']);
const VALID_TALK_FREQUENCIES = new Set(['normal', 'less', 'silent']);
const VALID_VOICE_ASSET_SCOPES = new Set(['all', 'tracks', 'features', 'stingers']);
const SAFE_VOICE_ASSET_PATH_RE = /^\/(tracks|features|stingers)\/[A-Za-z0-9_-]+\.mp3$/;
const SAFE_VOICE_SYNC_FILENAME_RE = /^[A-Za-z0-9_-]+\.mp3$/;
const VALID_VOICE_SYNC_DIRECTIONS = new Set(['both', 'pull', 'push']);

const HOST = process.env.CHRISFM_HOST || '127.0.0.1';
const MAX_SSE_PER_IP = 5;
const MAX_SSE_GLOBAL = 200;
const LISTENER_RENAME_WINDOW_MS = 60 * 1000;
const LISTENER_RENAME_MAX_PER_WINDOW = 5;
const STREAM_IDLE_TIMEOUT_MS = 30 * 1000;
const COVER_FETCH_TIMEOUT_MS = 8000;
const MAX_COVER_BYTES = 2 * 1024 * 1024;
const ALLOWED_COVER_UPSTREAM_CONTENT_TYPES = new Set([
  '',
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'application/octet-stream',
  'binary/octet-stream',
]);

function detectCoverImageMime(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return null;
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  // WebP: RIFF....WEBP
  if (
    buf.length >= 12 &&
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return 'image/webp';
  }
  // GIF: GIF87a / GIF89a
  if (
    buf.length >= 6 &&
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38 &&
    (buf[4] === 0x37 || buf[4] === 0x39) &&
    buf[5] === 0x61
  ) {
    return 'image/gif';
  }
  return null;
}

let tuneStationSeq = 0;
let activeTuneAbortController = null;
let activePlaylistSession = null;

function createRequestAbortGuard(req, res) {
  let aborted = false;
  const controller = new AbortController();
  const markAborted = () => {
    if (aborted) return;
    aborted = true;
    controller.abort();
  };
  const onReqAborted = () => markAborted();
  const onResClose = () => {
    if (!res.writableEnded) markAborted();
  };
  if (req && typeof req.on === 'function') req.on('aborted', onReqAborted);
  if (res && typeof res.on === 'function') res.on('close', onResClose);
  return {
    signal: controller.signal,
    isAborted: () => aborted || Boolean(res && res.destroyed && !res.writableEnded),
    cleanup: () => {
      if (req && typeof req.off === 'function') req.off('aborted', onReqAborted);
      else if (req && typeof req.removeListener === 'function') req.removeListener('aborted', onReqAborted);
      if (res && typeof res.off === 'function') res.off('close', onResClose);
      else if (res && typeof res.removeListener === 'function') res.removeListener('close', onResClose);
    },
  };
}
let pendingEnrichmentOnWake = false;
const sseCountsByIp = new Map();
let sseTotalCount = 0;
const listenerRenameBuckets = new Map();

function getEnrichModule() {
  try {
    return require('./enrich');
  } catch {
    return null;
  }
}

function getTrackTagsSafe() {
  return typeof state.getTrackTags === 'function' ? state.getTrackTags() : { version: 1, tracks: {} };
}

function getBlocklistSafe(baseBlocklist = null) {
  if (typeof accountSignals.getEffectiveBlocklist === 'function') {
    return accountSignals.getEffectiveBlocklist({
      stateApi: state,
      ...(baseBlocklist ? { baseBlocklist } : {}),
    });
  }
  const base = baseBlocklist || memory.getBlocklist();
  let dislikedList = [];
  try {
    const rawDisliked = accountSignals.getDislikedTrackIds({ stateApi: state });
    if (rawDisliked instanceof Set) {
      dislikedList = Array.from(rawDisliked);
    } else if (Array.isArray(rawDisliked)) {
      dislikedList = rawDisliked;
    }
  } catch {
    dislikedList = [];
  }
  if (!dislikedList.length) return base;
  const mergedTrackIds = Array.from(
    new Set([...(Array.isArray(base.trackIds) ? base.trackIds : []), ...dislikedList.map(String)])
  );
  return {
    ...base,
    trackIds: mergedTrackIds,
  };
}

function triggerAccountSignalsRefresh({ force = false, allowIdle = false } = {}) {
  if (process.env.CHRISFM_DISABLE_BACKGROUND === '1' || process.env.NODE_ENV === 'test') {
    return;
  }
  if (!state.getCookie()) return;
  if (!allowIdle && radioEngine.isPublicModeIdle()) return;
  try {
    Promise.resolve(accountSignals.refreshAccountSignals({ force, stateApi: state })).catch(() => {});
  } catch {
    // non-fatal background signals refresh
  }
}

function recordSpokenOutcome(djMsg, weather = null) {
  const spoken = String(djMsg?.say || djMsg?.text || '').trim();
  if (!spoken || djMsg?.segmentType === 'silence') return;
  if (radioEngine.detectWeatherMentionInText(spoken)) {
    radioEngine.recordWeatherMention(weather || radioEngine.getCachedWeather());
  }
  const topic = String(djMsg?.segmentTitle || spoken.slice(0, 60)).trim();
  if (topic) {
    radioEngine.recordTopic(topic);
  }
  if (typeof radioEngine.recordAiredBroadcast === 'function') {
    radioEngine.recordAiredBroadcast({
      text: spoken,
      segmentTitle: topic,
      segmentType: djMsg?.segmentType || 'bridge',
    });
  }
}

function getPlaylistSessionSnapshot() {
  if (!activePlaylistSession || !activePlaylistSession.active) return null;
  const bl = getBlocklistSafe();
  const skippedIds = activePlaylistSession.skippedIds || new Set();
  const remainingTracks = activePlaylistSession.tracks.filter(
    (t) =>
      t &&
      t.id != null &&
      !activePlaylistSession.playedIds.has(String(t.id)) &&
      !skippedIds.has(String(t.id)) &&
      !memory.isTrackBlocked(t, bl)
  ).length;
  return {
    active: true,
    playlistId: activePlaylistSession.playlistId,
    playlistName: activePlaylistSession.playlistName,
    source: activePlaylistSession.source,
    totalTracks: activePlaylistSession.tracks.length,
    remainingTracks,
    startedAt: activePlaylistSession.startedAt,
  };
}

function clearAllPendingSpeech({ purgeBroadcast = true } = {}) {
  radioEngine.invalidatePrewarm();
  radioEngine.clearBridges();
  if (purgeBroadcast && typeof broadcast.defaultBroadcast.purgeStationBridges === 'function') {
    broadcast.defaultBroadcast.purgeStationBridges();
  }
}

function clearPlaylistSession(reason = 'cleared') {
  if (!activePlaylistSession || !activePlaylistSession.active) {
    activePlaylistSession = null;
    return { ended: false };
  }
  const prev = activePlaylistSession;
  activePlaylistSession = null;
  radioEngine.emitEvent(
    'playlist-session-ended',
    {
      playlistId: prev.playlistId,
      playlistName: prev.playlistName,
      reason,
    },
    { adminOnly: true }
  );
  return {
    ended: true,
    playlistId: prev.playlistId,
    playlistName: prev.playlistName,
    reason,
  };
}

function getPlaylistSongMatches(playlistName, localSongs) {
  const target = String(playlistName || '').trim();
  if (!target) return [];
  return (Array.isArray(localSongs) ? localSongs : []).filter((s) => {
    if (!s || s.id === undefined || s.id === null) return false;
    if (Array.isArray(s.fromPlaylists) && s.fromPlaylists.includes(target)) return true;
    return s.fromPlaylist === target;
  });
}

async function pullNextPlaylistBatch({ count = 4, excludeIds = [] } = {}) {
  if (!activePlaylistSession || !activePlaylistSession.active) {
    return { tracks: [], exhausted: true, session: null };
  }
  const bl = getBlocklistSafe();
  const excludeSet = new Set((excludeIds || []).map(String));
  if (!activePlaylistSession.skippedIds) activePlaylistSession.skippedIds = new Set();
  const candidatesList = [];

  for (const t of activePlaylistSession.tracks) {
    if (!t || t.id === undefined || t.id === null) continue;
    const idStr = String(t.id);
    if (
      activePlaylistSession.playedIds.has(idStr) ||
      activePlaylistSession.skippedIds.has(idStr) ||
      excludeSet.has(idStr)
    ) {
      continue;
    }
    if (memory.isTrackBlocked(t, bl)) continue;
    candidatesList.push(t);
  }

  const audioCache = radioEngine.getAudioCacheModule();
  const isStubbedResolve =
    radioEngine.resolvePlayableTracksSafe &&
    radioEngine.resolvePlayableTracksSafe.name !== 'resolvePlayableTracksSafe';
  const isPlayableFn =
    !isStubbedResolve && audioCache && typeof audioCache.isTrackPlayable === 'function'
      ? audioCache.isTrackPlayable
      : async () => true;

  const picked = [];
  for (const cand of candidatesList) {
    if (picked.length >= count) break;
    let ok = true;
    try {
      ok = Boolean(await isPlayableFn(cand));
    } catch {
      ok = false;
    }
    if (!ok) {
      activePlaylistSession.skippedIds.add(String(cand.id));
      continue;
    }
    activePlaylistSession.playedIds.add(String(cand.id));
    picked.push(selection.normalizeOutputTrack(cand, { isDiscovery: false }));
  }

  activePlaylistSession.cursor += picked.length;
  const session = getPlaylistSessionSnapshot();
  return {
    tracks: picked,
    exhausted: session ? session.remainingTracks === 0 : true,
    session,
  };
}

async function startPlaylistTakeover({ query = '', playlistId = null, count = 6 } = {}) {
  const playlists = state.getPlaylists();
  let matched = null;
  if (playlistId !== undefined && playlistId !== null && String(playlistId).trim() !== '') {
    const idStr = String(playlistId).trim();
    matched = playlists.find((p) => p && p.id !== undefined && p.id !== null && String(p.id) === idStr) || null;
  }
  if (!matched && query) {
    matched = actions.matchPlaylistByQuery(query, playlists);
  }
  if (!matched) {
    return { ok: false, notFound: true, error: `未找到匹配歌单：${query || playlistId || ''}` };
  }

  const localSongs = state.getSongs();
  const localMatched = getPlaylistSongMatches(matched.name, localSongs);
  const matchedTrackCount = state.toFiniteOrNull(matched.trackCount);
  const minLocalNeeded = Math.min(matchedTrackCount !== null && matchedTrackCount > 0 ? matchedTrackCount : 30, 30);

  let rawTracks = localMatched;
  let source = 'local';
  if (localMatched.length < minLocalNeeded && typeof netease.getPlaylistTracksById === 'function') {
    try {
      const fetched = await netease.getPlaylistTracksById(matched.id, { maxTracks: 250 });
      if (Array.isArray(fetched) && fetched.length > 0) {
        rawTracks = fetched.map((t) => ({
          ...t,
          fromPlaylist: matched.name,
          fromPlaylists: [matched.name],
        }));
        source = 'netease';
      }
    } catch {
      // Fallback cleanly to localMatched if remote playlist fetch fails offline
    }
  }

  // Deduplicate by ID & enforce permanent blocklist
  const dedup = [];
  const seen = new Set();
  for (const t of rawTracks) {
    if (!t || t.id === undefined || t.id === null) continue;
    const idStr = String(t.id);
    if (seen.has(idStr)) continue;
    seen.add(idStr);
    dedup.push(t);
  }
  const unblocked = memory.filterBlockedTracks(dedup, getBlocklistSafe());

  const featureEnded = featureService.endActive('preempted');
  radioEngine.recordManualTune();
  radioEngine.invalidatePrewarm();

  activePlaylistSession = {
    active: true,
    playlistId: matched.id,
    playlistName: String(matched.name || ''),
    source,
    tracks: unblocked,
    cursor: 0,
    playedIds: new Set(),
    skippedIds: new Set(),
    startedAt: Date.now(),
  };

  const requestedCount = state.toFiniteOrNull(count);
  const batch = await pullNextPlaylistBatch({
    count: Math.max(1, Math.min(20, Math.floor(requestedCount !== null && requestedCount > 0 ? requestedCount : 6))),
  });
  if (batch.tracks.length) {
    triggerPreloadSafe(batch.tracks.slice(0, 3));
  }

  radioEngine.emitEvent(
    'playlist-session-started',
    {
      playlistSession: batch.session,
      trackCount: batch.tracks.length,
    },
    { adminOnly: true }
  );

  return {
    ok: true,
    playlist: matched,
    session: batch.session,
    tracks: batch.tracks,
    exhausted: batch.exhausted,
    featureEnded,
  };
}

function syncBlocklistToBroadcast(bl) {
  const effective = getBlocklistSafe(bl);
  if (!effective) return;
  try {
    if (typeof broadcast.defaultBroadcast.removeBlockedTracks === 'function') {
      broadcast.defaultBroadcast.removeBlockedTracks(effective, { skipCurrent: true });
    } else if (typeof broadcast.defaultBroadcast.removeBlockedFromQueue === 'function') {
      broadcast.defaultBroadcast.removeBlockedFromQueue(effective);
    } else if (Array.isArray(broadcast.defaultBroadcast.queue)) {
      broadcast.defaultBroadcast.queue = memory.filterBlockedTracks(broadcast.defaultBroadcast.queue, effective);
    }
  } catch {
    // non-fatal broadcast queue sync
  }
}

function protectActiveAudioCacheTrack(extraId = null) {
  const audioCache = radioEngine.getAudioCacheModule();
  if (!audioCache || typeof audioCache.setProtectedTrackIds !== 'function') return;
  const ids = [];
  if (extraId !== undefined && extraId !== null && String(extraId).trim()) ids.push(String(extraId).trim());
  if (broadcast.defaultBroadcast.currentTrack?.id) ids.push(String(broadcast.defaultBroadcast.currentTrack.id));
  if (typeof liveMixer.defaultMixer?.getProtectedTrackIds === 'function') {
    for (const mid of liveMixer.defaultMixer.getProtectedTrackIds()) {
      if (mid) ids.push(String(mid));
    }
  }
  const np = radioEngine.getNowPlaying();
  if (np?.id) ids.push(String(np.id));
  if (ids.length) {
    try {
      audioCache.setProtectedTrackIds(ids);
    } catch {
      // ignore
    }
  }
}

function buildBroadcastFromDj(djMsg, hostObj, partsOverride = null) {
  if (!djMsg || !djMsg.say) return null;
  const rawParts = Array.isArray(partsOverride) ? partsOverride : djMsg.parts;
  const bcParts =
    Array.isArray(rawParts) && rawParts.length
      ? rawParts.map((p) => (typeof p === 'string' ? p : String(p?.text || '').trim())).filter(Boolean)
      : [String(djMsg.say).trim()].filter(Boolean);
  const bcUrls =
    Array.isArray(rawParts) && rawParts.length
      ? rawParts.map((p) => (typeof p === 'object' ? String(p?.ttsUrl || '').trim() : ''))
      : [String(djMsg.ttsUrl || '').trim()];
  if (!bcParts.length) return null;
  const hostPublic = hostObj ? hosts.toPublicHost(hosts.getHost(hostObj.id || hostObj)) : null;
  const isEn = hostPublic?.language ? hostPublic.language === 'en' : undefined;
  const durationSec =
    typeof brain.estimateSpeechDurationSec === 'function'
      ? brain.estimateSpeechDurationSec(bcParts.length ? bcParts : djMsg.say, { isEn, minSec: 5 })
      : Math.max(5, Math.ceil(String(djMsg.say).length / 4.2));
  return {
    kind: 'intro',
    segmentType: djMsg.segmentType || 'bridge',
    host: hostPublic,
    segmentTitle: djMsg.segmentTitle || '',
    text: String(djMsg.say).trim(),
    parts: bcParts,
    audioUrls: bcUrls,
    skipAppendMessage: true,
    durationSec,
  };
}

function normTrackTitleExact(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanTrackTitleForFuzzy(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[\(\[（【][^)\]）】]*[\)\]）】]/g, '')
    .replace(/\s*[-—–]\s*(?:live|remaster(?:ed)?|acoustic|demo|radio\s*edit|version|ver\.?|feat\.?.*).*$/i, '')
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .trim();
}

function resolveBanTrackId(act, { nowPlaying = null } = {}) {
  const explicitId = String(act?.trackId || '').trim();
  if (explicitId) return explicitId;

  const targetName = String(act?.name || '').trim();
  if (!targetName) return '';

  const exactTarget = normTrackTitleExact(targetName);
  const cleanTarget = cleanTrackTitleForFuzzy(targetName);
  const targetArtist = String(act?.artist || '').trim().toLowerCase();

  // Priority order: current track -> live broadcast queue/history -> recent plays (includes outside-library songs) -> active playlist -> local library
  const pools = [];
  if (nowPlaying && nowPlaying.id != null) pools.push([nowPlaying]);
  const liveTracks = [];
  if (broadcast.defaultBroadcast.currentTrack) liveTracks.push(broadcast.defaultBroadcast.currentTrack);
  if (Array.isArray(broadcast.defaultBroadcast.queue)) liveTracks.push(...broadcast.defaultBroadcast.queue);
  if (Array.isArray(broadcast.defaultBroadcast.history)) liveTracks.push(...broadcast.defaultBroadcast.history);
  if (liveTracks.length) pools.push(liveTracks);
  const plays = state.getPlays();
  if (Array.isArray(plays) && plays.length) pools.push(plays.slice().reverse());
  if (activePlaylistSession?.active && Array.isArray(activePlaylistSession.tracks)) {
    pools.push(activePlaylistSession.tracks);
  }
  const songs = state.getSongs();
  if (Array.isArray(songs) && songs.length) pools.push(songs);

  const flat = [];
  const seen = new Set();
  for (const pool of pools) {
    for (const t of pool) {
      if (!t || t.id === undefined || t.id === null || !t.name) continue;
      const idStr = String(t.id).trim();
      if (!idStr || seen.has(idStr)) continue;
      seen.add(idStr);
      flat.push(t);
    }
  }

  const artistMatches = (t) =>
    !targetArtist || String(t.artist || '').toLowerCase().includes(targetArtist);

  // Pass 1: exact normalized title
  const exactHit =
    flat.find((t) => normTrackTitleExact(t.name) === exactTarget && artistMatches(t)) ||
    flat.find((t) => normTrackTitleExact(t.name) === exactTarget);
  if (exactHit) return String(exactHit.id).trim();

  if (!cleanTarget) return '';

  // Pass 2: subtitle-stripped exact title (e.g. "Song Name (Live)" / "Song Name - Remastered")
  const strippedHit =
    flat.find((t) => cleanTrackTitleForFuzzy(t.name) === cleanTarget && artistMatches(t)) ||
    flat.find((t) => cleanTrackTitleForFuzzy(t.name) === cleanTarget);
  if (strippedHit) return String(strippedHit.id).trim();

  // Pass 3: fuzzy containment (require >= 3 cleaned chars & >= 0.5 length ratio unless artist explicitly matches)
  if (cleanTarget.length >= 2) {
    let best = null;
    let bestScore = Infinity;
    for (const t of flat) {
      const cleanCand = cleanTrackTitleForFuzzy(t.name);
      if (cleanCand.length < 2) continue;
      if (cleanCand.includes(cleanTarget) || cleanTarget.includes(cleanCand)) {
        const hasExplicitArtist = Boolean(targetArtist && artistMatches(t));
        const ratio = Math.min(cleanCand.length, cleanTarget.length) / Math.max(cleanCand.length, cleanTarget.length);
        if (!hasExplicitArtist && (cleanTarget.length < 3 || ratio < 0.5)) continue;
        const delta = Math.abs(cleanCand.length - cleanTarget.length) - (hasExplicitArtist ? 10 : 0);
        if (delta < bestScore) {
          bestScore = delta;
          best = t;
        }
      }
    }
    if (best) return String(best.id).trim();
  }

  return '';
}

function detectSpokenTextLanguage(text) {
  const s = String(text || '').trim();
  if (!s) return '';
  const cjkCount = (s.match(/[\u3400-\u9fff]/g) || []).length;
  const latinWords = (s.match(/[A-Za-z]{2,}/g) || []).length;
  if (cjkCount >= 3 && cjkCount >= latinWords) return 'zh';
  if (latinWords >= 3 && cjkCount === 0) return 'en';
  if (cjkCount > 0) return 'zh';
  if (latinWords > 0) return 'en';
  return '';
}

async function executeChatActions(
  validatedActions,
  { nowPlaying = null, settings: initialSettings = null, langAlreadyApplied = false } = {}
) {
  const executedActions = [];
  const skippedActions = [];
  const actionResults = [];
  const clientActions = [];
  let settings = initialSettings || state.getSettings();
  let settingsChanged = false;
  let switchedHost = null;
  let blocklist = null;
  let sleepTimer = null;
  let memoryCount = null;
  let playlistSession = null;
  let playlistTracks = null;
  let featureEnded = { ended: false };

  for (const act of Array.isArray(validatedActions) ? validatedActions : []) {
    if (!act || !act.type) continue;

    if (act.type === 'play_playlist') {
      const takeover = await startPlaylistTakeover({
        playlistId: act.playlistId,
        query: act.query || act.playlistName,
        count: 6,
      });
      if (takeover.ok) {
        playlistSession = takeover.session;
        playlistTracks = takeover.tracks;
        if (takeover.featureEnded?.ended) featureEnded = takeover.featureEnded;
        const execEntry = {
          ...act,
          playlistId: takeover.session.playlistId,
          playlistName: takeover.session.playlistName,
          source: takeover.session.source,
          trackCount: takeover.tracks.length,
        };
        executedActions.push(execEntry);
        actionResults.push({ ...execEntry, status: 'executed' });
        clientActions.push({
          type: 'play_playlist',
          playlistId: takeover.session.playlistId,
          playlistName: takeover.session.playlistName,
          tracks: takeover.tracks,
          playlistSession: takeover.session,
        });
      } else {
        const skipped = {
          ...act,
          status: 'skipped',
          reason: takeover.error || 'playlist_not_found',
        };
        skippedActions.push(skipped);
        actionResults.push(skipped);
      }
      continue;
    }

    if (act.type === 'set_sleep_timer') {
      if (act.mode === 'cancel') {
        sleepTimer = radioEngine.setSleepTimerState({ mode: 'cancel', active: false, stopped: false });
      } else if (act.mode === 'duration') {
        const deadlineTs = Date.now() + act.minutes * 60 * 1000;
        sleepTimer = radioEngine.setSleepTimerState({
          active: true,
          mode: 'deadline',
          deadlineTs,
          songsLeft: null,
          stopped: false,
        });
      } else if (act.mode === 'songs') {
        sleepTimer = radioEngine.setSleepTimerState({
          active: true,
          mode: 'songs',
          deadlineTs: null,
          songsLeft: act.songs,
          stopped: false,
        });
      }
      radioEngine.emitEvent('sleep-timer-updated', sleepTimer, { adminOnly: true });
      const execEntry = { ...act, sleepTimer };
      executedActions.push(execEntry);
      actionResults.push({ ...execEntry, status: 'executed' });
      clientActions.push({
        type: 'set_sleep_timer',
        mode: act.mode,
        ...(act.minutes !== undefined ? { minutes: act.minutes } : {}),
        ...(act.songs !== undefined ? { songs: act.songs } : {}),
        deadlineTs: sleepTimer?.deadlineTs ?? null,
        songsLeft: sleepTimer?.songsLeft ?? null,
        sleepTimer,
      });
      continue;
    }

    if (act.type === 'ban_track') {
      const resolvedTrackId = resolveBanTrackId(act, { nowPlaying });
      if (resolvedTrackId) {
        blocklist = memory.addBlockedTrack(resolvedTrackId);
        radioEngine.invalidateForBlocklist();
        syncBlocklistToBroadcast(blocklist);
        radioEngine.emitEvent('blocklist-updated', blocklist, { adminOnly: true });
        const skipCurrent = Boolean(nowPlaying && String(nowPlaying.id) === resolvedTrackId);
        const execEntry = { ...act, trackId: resolvedTrackId };
        executedActions.push(execEntry);
        actionResults.push({ ...execEntry, status: 'executed' });
        clientActions.push({
          type: 'ban_track',
          trackId: resolvedTrackId,
          name: act.name || '',
          skipCurrent,
        });
      } else {
        const skipped = {
          ...act,
          status: 'skipped',
          reason: '未能从当前播放、近期历史或曲库中匹配到该曲目 ID',
        };
        skippedActions.push(skipped);
        actionResults.push(skipped);
      }
      continue;
    }

    if (act.type === 'ban_artist') {
      blocklist = memory.addBlockedArtist(act.artist);
      radioEngine.invalidateForBlocklist();
      syncBlocklistToBroadcast(blocklist);
      radioEngine.emitEvent('blocklist-updated', blocklist, { adminOnly: true });
      const skipCurrent = Boolean(nowPlaying && memory.isTrackBlocked(nowPlaying, blocklist));
      const execEntry = { ...act };
      executedActions.push(execEntry);
      actionResults.push({ ...execEntry, status: 'executed' });
      clientActions.push({
        type: 'ban_artist',
        artist: act.artist,
        skipCurrent,
      });
      continue;
    }

    if (act.type === 'save_memory') {
      const saved = memory.addMemory({ category: act.category, text: act.text });
      if (saved) {
        memoryCount = memory.listMemory().length;
        const execEntry = { ...act, id: saved.id };
        executedActions.push(execEntry);
        actionResults.push({ ...execEntry, status: 'executed' });
        clientActions.push({ type: 'save_memory', item: saved, memoryCount });
      } else {
        const skipped = {
          ...act,
          status: 'skipped',
          reason: '记忆内容无效或触发安全过滤',
        };
        skippedActions.push(skipped);
        actionResults.push(skipped);
      }
      continue;
    }

    if (act.type === 'set_talk_frequency') {
      if (act.quietMinutes) {
        let quietUntilTs = 0;
        const targetFreq = act.frequency === 'silent' ? 'silent' : 'less';
        if (typeof radioEngine.setTimedTalkMode === 'function') {
          const timed = radioEngine.setTimedTalkMode(targetFreq, act.quietMinutes);
          quietUntilTs = state.toFiniteOrNull(timed?.untilTs) ?? 0;
        } else if (typeof radioEngine.setTimedTalkFrequency === 'function') {
          const timed = radioEngine.setTimedTalkFrequency(targetFreq, act.quietMinutes);
          quietUntilTs = state.toFiniteOrNull(timed?.untilTs) ?? 0;
        } else {
          quietUntilTs = radioEngine.setQuietWindow(act.quietMinutes, targetFreq);
        }
        const execEntry = { ...act, frequency: targetFreq, quietUntilTs };
        executedActions.push(execEntry);
        actionResults.push({ ...execEntry, status: 'executed' });
        clearAllPendingSpeech();
        clientActions.push({
          type: 'set_talk_frequency',
          frequency: targetFreq,
          quietMinutes: act.quietMinutes,
          quietUntilTs,
        });
      } else {
        if (typeof radioEngine.setTimedTalkMode === 'function') {
          radioEngine.setTimedTalkMode(null, 0);
        }
        radioEngine.setQuietWindow(0);
        settings = state.updateSettings({ talkFrequency: act.frequency });
        settingsChanged = true;
        clearAllPendingSpeech();
        const execEntry = { ...act };
        executedActions.push(execEntry);
        actionResults.push({ ...execEntry, status: 'executed' });
        clientActions.push({
          type: 'set_talk_frequency',
          frequency: act.frequency,
        });
      }
      continue;
    }

    if (act.type === 'switch_host_lang') {
      const lang = hosts.normalizeLanguage(act.language);
      if (langAlreadyApplied && hosts.normalizeLanguage(settings.djLanguage) === lang) {
        // Already applied before selectNextHost; keep the selected host intact without clobbering lastHostId
        settingsChanged = true;
      } else {
        const pool = hosts.getHostsByLanguage(lang);
        const nextHostId = pool[0]?.id || 'hean';
        settings = state.updateSettings({
          djLanguage: lang,
          pinnedHost: '',
          persona: nextHostId,
        });
        radioEngine.setLastHostId(nextHostId);
        clearAllPendingSpeech();
        switchedHost = hosts.getHost(nextHostId);
        settingsChanged = true;
      }
      const execEntry = { ...act, language: lang };
      executedActions.push(execEntry);
      actionResults.push({ ...execEntry, status: 'executed' });
      clientActions.push({
        type: 'switch_host_lang',
        language: lang,
      });
    }
  }

  return {
    executedActions,
    skippedActions,
    actionResults,
    clientActions,
    settings,
    settingsChanged,
    switchedHost,
    blocklist,
    sleepTimer,
    memoryCount,
    playlistSession,
    playlistTracks,
    featureEnded,
  };
}

function getEnrichStatusSafe() {
  const enrichMod = getEnrichModule();
  if (enrichMod && typeof enrichMod.getEnrichStatus === 'function') {
    return enrichMod.getEnrichStatus();
  }
  if (typeof state.getEnrichProgress === 'function') {
    return state.getEnrichProgress();
  }
  return { version: 1, status: 'idle', total: 0, done: 0, failedIds: {}, updatedAt: 0 };
}

function getEffectiveStations() {
  return stations.getEffectiveStations({ stateApi: state });
}

function triggerEnrichmentAndDistillation({ forceProvisional = false, allowIdle = false } = {}) {
  if (process.env.CHRISFM_DISABLE_BACKGROUND === '1' || process.env.NODE_ENV === 'test') {
    return;
  }
  if (!allowIdle && radioEngine.isPublicModeIdle()) {
    pendingEnrichmentOnWake = true;
    return;
  }
  pendingEnrichmentOnWake = false;
  const songs = state.getSongs();
  if (!songs.length) return;
  const playlists = state.getPlaylists();
  const savedStations = typeof state.getStations === 'function' ? state.getStations() : null;

  if (forceProvisional || !savedStations || !Array.isArray(savedStations.stations) || savedStations.stations.length !== 7) {
    stations
      .distillLikedStations({
        songs,
        playlists,
        trackTags: getTrackTagsSafe(),
        user: state.getUser(),
        callModel: null,
        stateApi: state,
        emitEvent: radioEngine.emitEvent,
      })
      .catch(() => {});
  }

  const enrichMod = getEnrichModule();
  if (!state.getCookie() || !enrichMod || typeof enrichMod.startBackgroundEnrichment !== 'function') {
    return;
  }

  let lastMilestoneDone = 0;
  try {
    Promise.resolve(
      enrichMod.startBackgroundEnrichment({
        distillationPool: true,
        user: state.getUser(),
        callModel: brain.callAgy,
        onProgress(progress) {
          const processed = state.toFiniteOrNull(progress?.processedThisRun) ?? 0;
          if (processed <= 0 || progress?.status === 'done') return;
          const currentSaved = typeof state.getStations === 'function' ? state.getStations() : null;
          if (
            !forceProvisional &&
            currentSaved &&
            !currentSaved.isProvisional &&
            Array.isArray(currentSaved.stations) &&
            currentSaved.stations.length === 7
          ) {
            return;
          }
          const done = state.toFiniteOrNull(progress?.done) ?? 0;
          const shouldRefreshProvisional =
            (done >= 120 && lastMilestoneDone === 0) || done - lastMilestoneDone >= 240;
          if (shouldRefreshProvisional) {
            lastMilestoneDone = done;
            stations
              .distillLikedStations({
                songs: state.getSongs(),
                playlists: state.getPlaylists(),
                trackTags: getTrackTagsSafe(),
                user: state.getUser(),
                callModel: null,
                stateApi: state,
                emitEvent: radioEngine.emitEvent,
              })
              .catch(() => {});
          }
        },
        onComplete(summary) {
          const latestSongs = state.getSongs();
          const latestPlaylists = state.getPlaylists();
          const latestTags = getTrackTagsSafe();
          const latestUser = state.getUser();
          const currentSaved = typeof state.getStations === 'function' ? state.getStations() : null;
          const processed = state.toFiniteOrNull(summary?.processedThisRun) ?? 0;
          const summaryTotal = state.toFiniteOrNull(summary?.total) ?? 0;
          const summaryDone = state.toFiniteOrNull(summary?.done) ?? 0;
          const savedPoolCount = state.toFiniteOrNull(currentSaved?.poolCount);
          const savedLikedCount = state.toFiniteOrNull(currentSaved?.likedCount);
          const savedTaggedCount = state.toFiniteOrNull(currentSaved?.taggedCount) ?? 0;
          const usePoolCount = summary?.distillationPool !== undefined ? Boolean(summary.distillationPool) : true;
          const expectedSavedCount = usePoolCount
            ? savedPoolCount !== null && savedPoolCount > 0
              ? savedPoolCount
              : savedLikedCount
            : savedLikedCount;
          const alreadyFinalStations =
            !forceProvisional &&
            processed === 0 &&
            summaryTotal > 0 &&
            currentSaved &&
            !currentSaved.isProvisional &&
            Array.isArray(currentSaved.stations) &&
            currentSaved.stations.length === 7 &&
            expectedSavedCount === summaryTotal &&
            savedTaggedCount >= summaryDone;

          const finishAfterStations = async () => {
            let tasteUpdated = false;
            if (!String(state.getTaste() || '').trim()) {
              const signalsText = accountSignals.formatSignalsForDistill(
                accountSignals.getCachedSignals({ stateApi: state })
              );
              const res = await distill.distillDeepTaste({
                user: latestUser,
                playlists: latestPlaylists,
                songs: latestSongs,
                trackTags: latestTags,
                callAgy: brain.callAgy,
                likedOnly: true,
                accountSignals: signalsText,
              });
              if (res.taste) {
                state.setTaste(res.taste);
                tasteUpdated = true;
              }
              if (res.routines) {
                state.setRoutines(res.routines);
                tasteUpdated = true;
              }
              if (res.moodRules) {
                state.setMoodRules(res.moodRules);
                tasteUpdated = true;
              }
            }
            if (!alreadyFinalStations || tasteUpdated) {
              radioEngine.invalidatePrewarm();
            }
          };

          if (alreadyFinalStations) {
            finishAfterStations().catch(() => {});
            return;
          }

          stations
            .distillLikedStations({
              songs: latestSongs,
              playlists: latestPlaylists,
              trackTags: latestTags,
              user: latestUser,
              callModel: brain.callAgy,
              stateApi: state,
              emitEvent: radioEngine.emitEvent,
            })
            .then(finishAfterStations)
            .catch(() => {});
        },
      })
    ).catch(() => {});
  } catch {
    // non-fatal background enrichment trigger
  }
}

async function prepareSelectionContext({
  activeStationId = '',
  station = null,
  stationsData = null,
  queueIds = [],
  queueTracks = [],
  settings = null,
  weather = null,
  allowLongMix = false,
} = {}) {
  const s = settings || state.getSettings();
  const songs = state.getSongs();
  const playlists = state.getPlaylists();
  const plays = state.getPlays();
  const stats = state.getPlayStats();
  const trackTags = getTrackTagsSafe();
  const blocklist = getBlocklistSafe();
  const effStationsData = stationsData || getEffectiveStations();
  const rawStationId = activeStationId || station?.id || s.activeStationId || 'now';
  const stationId = stations.isValidStationId(rawStationId) ? rawStationId : 'now';
  const activeStation = station || stations.findStationById(effStationsData, stationId);

  const likedSongs = stations.getLikedSongs(songs, playlists, state.getUser());
  const likedIds = likedSongs.map((item) => item.id);
  let accountAffinityMap = null;
  try {
    const cachedSignals = accountSignals.getCachedSignals({ stateApi: state });
    if (cachedSignals) {
      accountAffinityMap = accountSignals.buildTrackAffinityMap(cachedSignals);
    }
  } catch {
    accountAffinityMap = null;
  }

  const rotationCtx = rotation.buildRotationContext({
    plays,
    stats,
    queueIds,
    queueTracks,
    librarySize: songs.length,
    likedIds,
    accountAffinityMap,
  });

  let discoveryPool = [];
  const needDiscovery = stationId === 'fresh' || (s.discoveryMode || 'balanced') !== 'library_only';
  if (needDiscovery && songs.length > 0 && state.getCookie()) {
    try {
      const disc = await discovery.getDiscoveryPool({
        stationId,
        station: activeStation,
        stations: effStationsData.stations,
        playlists,
        songs,
        plays,
        rotationCtx,
        blocklist,
        audioCacheApi: radioEngine.getAudioCacheModule(),
      });
      discoveryPool = disc.tracks || [];
    } catch {
      discoveryPool = [];
    }
  }

  const candidateSet = candidates.buildCandidateSet({
    songs,
    activeStationId: stationId,
    station: activeStation,
    stations: effStationsData.stations,
    playlists,
    plays,
    trackTags,
    timeContext: brain.getTimeContext(),
    weather: weather || radioEngine.getCachedWeather(s),
    rotationCtx,
    discoveryPool,
    discoveryMode: stationId === 'fresh' ? 'explore' : s.discoveryMode || 'balanced',
    blocklist,
    allowLongMix: Boolean(allowLongMix),
  });

  return {
    songs,
    playlists,
    plays,
    rotationCtx,
    discoveryPool,
    candidateSet,
    stationId,
    station: activeStation,
    stationsData: effStationsData,
    blocklist,
  };
}

async function resolveTracksUnified({
  rawTracks = [],
  candidateSet = null,
  songs = null,
  plays = null,
  activeStationId = 'now',
  station = null,
  rotationCtx = null,
  discoveryMode = 'balanced',
  discoveryPool = [],
  blocklist = null,
  targetCount = 4,
  explicitText = '',
  allowLongMix = false,
} = {}) {
  const audioCache = radioEngine.getAudioCacheModule();
  // Honor test stubs injected on radioEngine.resolvePlayableTracksSafe if mocked without real selection
  if (
    radioEngine.resolvePlayableTracksSafe &&
    radioEngine.resolvePlayableTracksSafe.name !== 'resolvePlayableTracksSafe'
  ) {
    const tracks = await radioEngine.resolvePlayableTracksSafe(rawTracks, songs || state.getSongs(), []);
    return { tracks, discovery: { required: 0, delivered: 0 } };
  }
  const isPlayableFn =
    audioCache && typeof audioCache.isTrackPlayable === 'function'
      ? audioCache.isTrackPlayable
      : async () => true;
  return await selection.resolveSelection({
    rawTracks,
    candidateSet,
    songs: songs || state.getSongs(),
    plays: plays || state.getPlays(),
    activeStationId,
    station,
    rotationCtx,
    discoveryMode,
    discoveryPool,
    blocklist: blocklist || getBlocklistSafe(),
    trackTags: getTrackTagsSafe(),
    targetCount,
    explicitText,
    allowLongMix: Boolean(allowLongMix),
    isPlayableFn,
  });
}

const app = express();
const envPortVal = state.toFiniteOrNull(process.env.PORT);
const PORT = envPortVal !== null && envPortVal > 0 ? envPortVal : 3790;
const coverCache = new Map();
const MAX_COVER_CACHE = 48;
const recentAiredBridgeKeys = new Map();
const firstVocalCache = new Map();
const MAX_FIRST_VOCAL_CACHE = 200;
const FIRST_VOCAL_CACHE_TTL_MS = 30 * 60 * 1000;

async function resolveFirstVocalMeta(trackId, { timeoutMs = 600 } = {}) {
  const key = String(trackId ?? '').trim();
  if (!key) return null;
  const cached = firstVocalCache.get(key);
  if (cached && Date.now() - cached.ts < FIRST_VOCAL_CACHE_TTL_MS) {
    firstVocalCache.delete(key);
    firstVocalCache.set(key, cached);
    return cached.data;
  }

  const lyricFn = netease.getSongLyric;
  if (typeof lyricFn !== 'function') return null;
  const isStubbedLyric = lyricFn.name !== 'getSongLyric';
  if (!isStubbedLyric && (process.env.NODE_ENV === 'test' || process.env.CHRISFM_DISABLE_BACKGROUND === '1')) {
    return null;
  }

  let timer = null;
  try {
    const lyric = await Promise.race([
      Promise.resolve().then(() => lyricFn(trackId)),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('lyric_timeout')), timeoutMs);
        if (typeof timer.unref === 'function') timer.unref();
      }),
    ]);
    if (!lyric || typeof lyric !== 'object') return null;
    if (lyric.transientError) return null;
    const isInstr = Boolean(lyric.instrumental || !Array.isArray(lyric.lines) || !lyric.lines.length);
    const rawFirstSec = !isInstr ? state.toFiniteOrNull(lyric.lines[0]?.t) : null;
    const firstSec = rawFirstSec !== null && rawFirstSec > 0 ? rawFirstSec : 0;
    const data = {
      firstVocalSec: firstSec > 0 ? Number(firstSec.toFixed(2)) : 0,
      nextInstrumental: isInstr,
    };
    firstVocalCache.set(key, { ts: Date.now(), data });
    while (firstVocalCache.size > MAX_FIRST_VOCAL_CACHE) {
      const oldest = firstVocalCache.keys().next().value;
      firstVocalCache.delete(oldest);
    }
    return data;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function enrichBridgesWithFirstVocal(readyMap = {}, { timeoutMs = 600 } = {}) {
  if (!readyMap || typeof readyMap !== 'object') return Array.isArray(readyMap) ? [] : {};
  const enrichOne = async (bridge, keyHint = '') => {
    if (!bridge || typeof bridge !== 'object') return bridge;
    if (
      state.toFiniteOrNull(bridge.firstVocalSec) !== null &&
      bridge.nextInstrumental !== undefined
    ) {
      return bridge;
    }
    const nextId = bridge.nextId ?? String(bridge.key || keyHint).split('->')[1];
    const meta = nextId ? await resolveFirstVocalMeta(nextId, { timeoutMs }) : null;
    if (meta) {
      return {
        ...bridge,
        firstVocalSec: meta.firstVocalSec,
        nextInstrumental: meta.nextInstrumental,
      };
    }
    return bridge;
  };
  if (Array.isArray(readyMap)) {
    if (!readyMap.length) return [];
    return await Promise.all(readyMap.map((bridge) => enrichOne(bridge, bridge?.key || '')));
  }
  const entries = Object.entries(readyMap);
  if (!entries.length) return {};

  const out = {};
  await Promise.all(
    entries.map(async ([key, bridge]) => {
      out[key] = await enrichOne(bridge, key);
    })
  );
  return out;
}

const ALLOWED_COVER_HOST_RE = /^p\d+\.music\.126\.net$/i;

function isAllowedCoverUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    if (parsed.port && parsed.port !== '80' && parsed.port !== '443') return null;
    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_COVER_HOST_RE.test(host)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function getAllowedOriginsSet() {
  return new Set(
    String(process.env.CHRISFM_ALLOWED_ORIGINS || '')
      .split(/[\s,;]+/)
      .map((s) => s.trim().replace(/\/+$/, '').toLowerCase())
      .filter(Boolean)
  );
}

function isOriginAllowed(origin, req) {
  if (!origin) return true;
  const cleanOrigin = String(origin).trim().replace(/\/+$/, '').toLowerCase();
  if (!cleanOrigin) return true;

  // Same-origin match against Host, and X-Forwarded-Host ONLY when socket is a trusted proxy & proxy secret matches
  const hostHeader = String(req?.headers?.host || '').trim().toLowerCase();
  if (hostHeader && (cleanOrigin === `http://${hostHeader}` || cleanOrigin === `https://${hostHeader}`)) {
    return true;
  }
  const socketIp =
    req?.clientCtx?.socketIp || req?.socket?.remoteAddress || req?.connection?.remoteAddress || '';
  if (access.isTrustedProxySocket(socketIp) && access.isProxySecretAuthorized(req)) {
    const fwdHost = String(req?.headers?.['x-forwarded-host'] || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    if (fwdHost && (cleanOrigin === `http://${fwdHost}` || cleanOrigin === `https://${fwdHost}`)) {
      return true;
    }
  }

  // Explicit allowlist from env
  if (getAllowedOriginsSet().has(cleanOrigin)) {
    return true;
  }

  // Local non-public development/desktop mode allows localhost & 127.0.0.1 origins
  if (!access.isPublicModeEnabled()) {
    if (/^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(cleanOrigin)) {
      return true;
    }
  }

  return false;
}

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://*.music.126.net http://*.music.126.net https://*.126.net",
  "media-src 'self' blob: data:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'self'",
].join('; ');

app.use(access.attachAccessContext);
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
  next();
});

app.use(
  cors((req, cb) => {
    const origin = req.headers.origin;
    if (!origin || isOriginAllowed(origin, req)) {
      return cb(null, { origin: true });
    }
    return cb(null, { origin: false });
  })
);
app.use(express.json({ limit: '2mb' }));

// Default-deny public H5 access gate: when CHRISFM_PUBLIC_MODE=1, public listeners
// may only read broadcast/media endpoints and submit rate-limited audience hotlines.
const PUBLIC_LISTENER_GET_ALLOW = [
  /^\/api\/health$/,
  /^\/api\/state$/,
  /^\/api\/live$/,
  /^\/api\/live\/stream\.mp3$/,
  /^\/api\/events$/,
  /^\/api\/hotline\/status$/,
  /^\/api\/stations$/,
  /^\/api\/weather$/,
  /^\/api\/plan$/,
  /^\/api\/feature$/,
  /^\/api\/cover$/,
  /^\/api\/music\/stream\/[^/]+$/,
  /^\/api\/music\/lyric\/[^/]+$/,
  /^\/api\/tts\/(?:assets\/(?:tracks|features|stingers)\/)?[A-Za-z0-9_-]+\.mp3$/,
];

const PUBLIC_LISTENER_POST_ALLOW = [
  /^\/api\/hotline$/,
  /^\/api\/live\/listener-name$/,
];

function isPublicListenerCtx(req) {
  const ctx = req.clientCtx || access.resolveClientContext(req);
  return Boolean(ctx.publicMode && ctx.role !== 'admin');
}

function sanitizeWeatherForListener(weather) {
  if (!weather || typeof weather !== 'object') return weather;
  const { lat: _lat, lon: _lon, ...safe } = weather;
  return safe;
}

function sanitizeListenerList(listeners) {
  if (!Array.isArray(listeners)) return [];
  return listeners.map((l, idx) => ({
    id: l?.id && String(l.id).startsWith('listener_') ? l.id : `listener_${idx + 1}`,
    role: l?.role === 'admin' ? 'admin' : 'listener',
    nickname: String(l?.nickname || (l?.role === 'admin' ? '电台主理人' : '听众')),
  }));
}

function sanitizeLiveSnapshotForListener(snap) {
  if (!snap || typeof snap !== 'object') return snap;
  return {
    ...snap,
    listeners: sanitizeListenerList(snap.listeners),
  };
}

function filterPublicMessages(messages) {
  if (!Array.isArray(messages)) return [];
  return messages.filter((m) => m && m.role !== 'user');
}

function slimStationForListener(st) {
  if (!st || typeof st !== 'object') return st;
  const rawTrackCount = state.toFiniteOrNull(st.trackCount);
  const trackCount = Array.isArray(st.trackIds)
    ? st.trackIds.length
    : rawTrackCount !== null && rawTrackCount >= 0
      ? rawTrackCount
      : 0;
  const rawStrength = state.toFiniteOrNull(st.strength);
  const strength =
    rawStrength !== null
      ? rawStrength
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

function isTrackAllowedForPublicListener(trackId) {
  const idStr = String(trackId ?? '').trim();
  if (!idStr) return false;
  const live = broadcast.defaultBroadcast;
  if (live.currentTrack && String(live.currentTrack.id) === idStr) return true;
  if (Array.isArray(live.queue) && live.queue.some((t) => t && String(t.id) === idStr)) {
    return true;
  }
  if (typeof live.isTrackRecentlyAired === 'function' && live.isTrackRecentlyAired(idStr, 20000)) {
    return true;
  }
  return false;
}

function getListenerMetaSafe(clientId) {
  const id = String(clientId || '').trim();
  if (!id) return null;
  if (typeof broadcast.defaultBroadcast.getListenerMeta === 'function') {
    return broadcast.defaultBroadcast.getListenerMeta(id);
  }
  if (broadcast.defaultBroadcast.listeners instanceof Map) {
    return broadcast.defaultBroadcast.listeners.get(id) || null;
  }
  return null;
}

function checkListenerRenameRateLimit(ip, now = Date.now()) {
  const key = String(ip || 'unknown');
  if (listenerRenameBuckets.size > 1000) {
    for (const [k, stamps] of listenerRenameBuckets.entries()) {
      const fresh = stamps.filter((ts) => now - ts < LISTENER_RENAME_WINDOW_MS);
      if (fresh.length === 0) listenerRenameBuckets.delete(k);
      else listenerRenameBuckets.set(k, fresh);
    }
    while (listenerRenameBuckets.size > 1000) {
      const oldest = listenerRenameBuckets.keys().next().value;
      if (oldest === undefined) break;
      listenerRenameBuckets.delete(oldest);
    }
  }
  const stamps = (listenerRenameBuckets.get(key) || []).filter(
    (ts) => now - ts < LISTENER_RENAME_WINDOW_MS
  );
  if (stamps.length >= LISTENER_RENAME_MAX_PER_WINDOW) {
    const retryAfterSec = Math.max(1, Math.ceil((LISTENER_RENAME_WINDOW_MS - (now - stamps[0])) / 1000));
    listenerRenameBuckets.set(key, stamps);
    return { ok: false, retryAfterSec };
  }
  stamps.push(now);
  listenerRenameBuckets.set(key, stamps);
  return { ok: true, retryAfterSec: 0 };
}

function getLiveSnapshotSafe(isListener) {
  const snap = broadcast.defaultBroadcast.getSnapshot(Date.now(), { isListener });
  return isListener ? sanitizeLiveSnapshotForListener(snap) : snap;
}

app.use('/api', (req, res, next) => {
  if (!access.isPublicModeEnabled()) return next();
  if (req.clientCtx && req.clientCtx.role === 'admin') return next();
  const fullPath = `/api${req.path}`;
  if (req.method === 'GET' || req.method === 'HEAD') {
    if (PUBLIC_LISTENER_GET_ALLOW.some((re) => re.test(fullPath))) return next();
  } else if (req.method === 'POST') {
    if (PUBLIC_LISTENER_POST_ALLOW.some((re) => re.test(fullPath))) return next();
  }
  if (fullPath === '/api/chat') {
    return res.status(403).json({
      error: '公网听众请通过观众热线连线（每 10 秒限发一条）',
      code: 'USE_HOTLINE',
      role: 'listener',
    });
  }
  return access.requireAdmin(req, res, next);
});

app.use(
  '/fonts',
  express.static(path.join(__dirname, '..', 'public', 'fonts'), {
    maxAge: '30d',
    immutable: true,
  })
);
app.use(express.static(path.join(__dirname, '..', 'public')));
app.use('/api/tts/assets', (req, res, next) => {
  if ((req.method !== 'GET' && req.method !== 'HEAD') || !SAFE_VOICE_ASSET_PATH_RE.test(req.path)) {
    return res.status(404).end();
  }
  return next();
});
app.use(
  '/api/tts/assets',
  express.static(state.VOICE_ASSETS_DIR, { maxAge: '30d', immutable: true, dotfiles: 'deny' })
);
app.use('/api/tts/assets', (_req, res) => res.status(404).end());
app.use('/api/tts', express.static(state.TTS_DIR, { maxAge: '7d', immutable: true }));

function parseByteRange(rangeHeader, totalSize) {
  if (!rangeHeader || typeof rangeHeader !== 'string') return null;
  const match = rangeHeader.trim().match(/^bytes=(\d*)-(\d*)$/i);
  if (!match) return { invalid: true };

  let start;
  let end;
  if (match[1] === '' && match[2] === '') {
    return { invalid: true };
  } else if (match[1] === '') {
    // Suffix range: bytes=-500
    const suffix = Number(match[2]);
    if (!Number.isFinite(suffix) || suffix <= 0) return { invalid: true };
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === '' ? totalSize - 1 : Number(match[2]);
  }

  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    start >= totalSize ||
    end < start
  ) {
    return { invalid: true };
  }

  end = Math.min(end, totalSize - 1);
  return { start, end };
}

function serveLocalAudioWithRange(req, res, filePath) {
  const stat = fs.statSync(filePath);
  const total = stat.size;
  const etag = `W/"${total}-${Math.floor(stat.mtimeMs)}"`;
  res.setHeader('Content-Type', 'audio/mpeg');
  res.setHeader('Accept-Ranges', 'bytes');
  if (access.isPublicModeEnabled()) {
    // Allow each listener's own browser to cache Range chunks locally while strictly forbidding shared CDN/proxy caching
    res.setHeader('Cache-Control', 'private, max-age=1800');
    res.setHeader('CDN-Cache-Control', 'no-store');
    res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store');
  } else {
    res.setHeader('Cache-Control', 'public, max-age=86400');
  }
  res.setHeader('ETag', etag);
  res.setHeader('X-ChrisFM-Cache', 'HIT');

  if (!req.headers.range && req.headers['if-none-match'] === etag) {
    return res.status(304).end();
  }

  if (req.headers.range) {
    const parsed = parseByteRange(req.headers.range, total);
    if (!parsed || parsed.invalid) {
      res.status(416);
      res.setHeader('Content-Range', `bytes */${total}`);
      return res.end();
    }
    const { start, end } = parsed;
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
    res.setHeader('Content-Length', String(end - start + 1));
    const stream = fs.createReadStream(filePath, { start, end });
    stream.on('error', () => {
      if (!res.writableEnded) res.end();
    });
    res.once('close', () => {
      if (!res.writableEnded) stream.destroy();
    });
    return stream.pipe(res);
  }

  res.status(200);
  res.setHeader('Content-Length', String(total));
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    if (!res.writableEnded) res.end();
  });
  res.once('close', () => {
    if (!res.writableEnded) stream.destroy();
  });
  return stream.pipe(res);
}

function triggerPreloadSafe(tracks) {
  const audioCache = radioEngine.getAudioCacheModule();
  if (audioCache && typeof audioCache.preloadTracks === 'function' && Array.isArray(tracks) && tracks.length) {
    try {
      audioCache.preloadTracks(tracks);
    } catch {
      // Non-fatal background preload error
    }
  }
  if (
    Array.isArray(tracks) &&
    tracks.length &&
    process.env.CHRISFM_DISABLE_BACKGROUND !== '1' &&
    process.env.NODE_ENV !== 'test' &&
    !radioEngine.isPublicModeIdle() &&
    typeof musicology.preloadCardsInBackground === 'function'
  ) {
    try {
      Promise.resolve(musicology.preloadCardsInBackground(tracks.slice(0, 4), { limit: 4 })).catch(() => {});
    } catch {
      // Non-fatal background musicology preload
    }
  }
}

// --- Fast Synchronous Health Probe (Zero external/disk I/O) ---
app.get('/api/health', (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const rawLocalPort = state.toFiniteOrNull(req.socket?.localPort);
  const port = rawLocalPort !== null && rawLocalPort > 0 ? rawLocalPort : PORT;
  res.status(200).json({
    ok: true,
    pid: process.pid,
    port,
    uptimeSec: Math.round(process.uptime()),
  });
});

// --- Live SSE Event Stream ---
app.get('/api/events', (req, res) => {
  const ctx = req.clientCtx || access.resolveClientContext(req);
  const ipKey = String(ctx.clientIp || 'unknown');
  const currentIpCount = sseCountsByIp.get(ipKey) || 0;
  if (sseTotalCount >= MAX_SSE_GLOBAL || currentIpCount >= MAX_SSE_PER_IP) {
    return res.status(429).json({
      error: '当前 SSE 连接数已达上限，请稍后再试',
      code: 'SSE_LIMIT_EXCEEDED',
    });
  }

  const clientId =
    String(req.query.clientId || '').trim().slice(0, 64) ||
    `sse_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  let effectiveId = clientId;
  const nickname = access.sanitizeListenerName(req.query.name || '');
  const isPub = access.isPublicModeEnabled();
  const isListener = isPub && ctx.role !== 'admin';
  const connToken = isPub ? `conn_${Date.now()}_${Math.random().toString(36).slice(2, 8)}` : '';

  let counted = false;
  let listenerRegistered = false;
  let cleanedUp = false;

  const onDisconnect = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    if (counted) {
      counted = false;
      sseTotalCount = Math.max(0, sseTotalCount - 1);
      const nextCnt = (sseCountsByIp.get(ipKey) || 1) - 1;
      if (nextCnt <= 0) sseCountsByIp.delete(ipKey);
      else sseCountsByIp.set(ipKey, nextCnt);
    }
    if (listenerRegistered) {
      listenerRegistered = false;
      broadcast.defaultBroadcast.unregisterListener(effectiveId, connToken);
    }
  };

  const sseRes = radioEngine.addSseClient(res, {
    onClose: onDisconnect,
    req,
    role: isListener ? 'listener' : 'admin',
  });
  const sseOk =
    typeof sseRes === 'function'
      ? !res.destroyed && !res.writableEnded
      : Boolean(sseRes && sseRes.ok);
  const cleanupSse =
    typeof sseRes === 'function'
      ? sseRes
      : typeof sseRes?.cleanup === 'function'
        ? sseRes.cleanup
        : () => {};

  if (!sseOk) {
    return;
  }

  counted = true;
  sseTotalCount += 1;
  sseCountsByIp.set(ipKey, currentIpCount + 1);

  if (isPub) {
    const blockedWake =
      (typeof radioEngine.isPublicPausedAdmin === 'function' && radioEngine.isPublicPausedAdmin()) ||
      (typeof radioEngine.isSleepStopped === 'function' && radioEngine.isSleepStopped());
    effectiveId =
      broadcast.defaultBroadcast.registerListener({
        clientId,
        role: ctx.role,
        nickname: nickname || (ctx.role === 'admin' ? state.getSettings().userCallName || '电台主理人' : '听众'),
        ip: ctx.clientIp,
        connToken,
      }) || clientId;
    listenerRegistered = true;

    if (!blockedWake) {
      if (pendingEnrichmentOnWake) {
        triggerEnrichmentAndDistillation({ allowIdle: true });
      }
      triggerAccountSignalsRefresh({ allowIdle: true });
    }

    try {
      res.write(`event: live-session\ndata: ${JSON.stringify({ clientId: effectiveId, connToken })}\n\n`);
      res.write(`event: live-state\ndata: ${JSON.stringify(getLiveSnapshotSafe(isListener))}\n\n`);
    } catch {
      cleanupSse();
      onDisconnect();
    }
  }
});

// --- Shared Live Broadcast & Public Audience Hotline ---
app.get('/api/live', (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const ctx = req.clientCtx || access.resolveClientContext(req);
  const isListener = ctx.publicMode && ctx.role !== 'admin';
  const cooldownMs =
    ctx.role === 'listener' ? access.defaultHotlineLimiter.getRemainingMs(ctx.clientIp) : 0;
  res.json({
    access: {
      role: ctx.role,
      canControl: ctx.canControl,
      publicMode: ctx.publicMode,
      hotlineCooldownMs: access.HOTLINE_COOLDOWN_MS,
      cooldownRemainingMs: cooldownMs,
    },
    live: getLiveSnapshotSafe(isListener),
  });
});

app.get('/api/live/stream.mp3', (req, res) => {
  const ctx = req.clientCtx || access.resolveClientContext(req);
  const mixer = broadcast.defaultBroadcast.mixer || liveMixer.defaultMixer;
  if (!mixer || typeof mixer.isAvailable !== 'function' || !mixer.isAvailable()) {
    res.setHeader('Cache-Control', 'private, no-store');
    return res.status(503).json({ ok: false, error: '混音直播流暂不可用，请回退双轨播放' });
  }
  const attached = mixer.attachHttpClient(req, res, { clientIp: ctx.clientIp || req.ip || '' });
  if (!attached.accepted && !res.headersSent) {
    res.setHeader('Cache-Control', 'private, no-store');
    return res.status(attached.status || 503).json({ ok: false, error: attached.reason || 'STREAM_UNAVAILABLE' });
  }
});

app.post('/api/live/listener-name', (req, res) => {
  const ctx = req.clientCtx || access.resolveClientContext(req);
  const isListener = ctx.publicMode && ctx.role !== 'admin';

  if (isListener) {
    const limit = checkListenerRenameRateLimit(ctx.clientIp);
    if (!limit.ok) {
      res.setHeader('Retry-After', String(limit.retryAfterSec));
      return res.status(429).json({
        error: `修改昵称过于频繁，请 ${limit.retryAfterSec} 秒后再试`,
        code: 'RENAME_RATE_LIMITED',
        retryAfterSec: limit.retryAfterSec,
      });
    }
  }

  const clientId = String(req.body?.clientId || '').trim();
  const connToken = String(req.body?.connToken || '').trim();
  const nickname = access.sanitizeListenerName(req.body?.username || req.body?.name || '');
  if (!nickname) return res.status(400).json({ error: '请输入有效的用户名（1–20字）' });
  if (memory.containsPromptInjection(nickname)) {
    return res.status(400).json({ error: '用户名包含不允许的指令内容', code: 'PROMPT_INJECTION_REJECTED' });
  }

  if (clientId) {
    const existing = getListenerMetaSafe(clientId);
    if (existing && isListener) {
      const tokenMatches = Boolean(connToken && existing.connToken && existing.connToken === connToken);
      const ipMatches = Boolean(existing.ip && ctx.clientIp && existing.ip === ctx.clientIp);
      if (existing.connToken ? !tokenMatches : !ipMatches) {
        return res.status(403).json({
          error: '无权修改其他听众的昵称',
          code: 'LISTENER_AUTH_MISMATCH',
        });
      }
    }
    if (existing) {
      const updated = broadcast.defaultBroadcast.updateListenerNickname(clientId, nickname, {
        ip: ctx.clientIp,
        connToken,
        requireMatch: isListener,
      });
      if (!updated) {
        return res.status(403).json({
          error: '无权修改其他听众的昵称',
          code: 'LISTENER_AUTH_MISMATCH',
        });
      }
    }
  }

  const summary = broadcast.defaultBroadcast.getListenersSummary();
  res.json({
    ok: true,
    nickname,
    listeners: isListener
      ? { count: summary.count, listeners: sanitizeListenerList(summary.listeners) }
      : summary,
  });
});

app.post('/api/live/control', access.requireAdmin, async (req, res) => {
  try {
    const action = String(req.body?.action || '').trim().toLowerCase();
    if (!action) return res.status(400).json({ error: '缺少控制指令 action' });
    if (action === 'sync') {
      const snap = broadcast.defaultBroadcast.syncFromAdminAction({
        tracks: Array.isArray(req.body?.tracks) ? req.body.tracks : [],
        broadcast: req.body?.broadcast || null,
        replaceCurrent: req.body?.replaceCurrent !== false,
        preserveHotlines: req.body?.preserveHotlines !== false,
      });
      return res.json({ ok: true, live: snap });
    }
    const snap = await broadcast.defaultBroadcast.adminControl(action, req.body || {});
    return res.json({ ok: true, live: snap });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

app.get('/api/hotline/status', (req, res) => {
  const ctx = req.clientCtx || access.resolveClientContext(req);
  const isListener = ctx.publicMode && ctx.role !== 'admin';
  const remainingMs =
    ctx.role === 'listener' ? access.defaultHotlineLimiter.getRemainingMs(ctx.clientIp) : 0;
  const snap = getLiveSnapshotSafe(isListener);
  res.json({
    role: ctx.role,
    cooldownMs: access.HOTLINE_COOLDOWN_MS,
    cooldownRemainingMs: remainingMs,
    cooldownRemainingSec: remainingMs > 0 ? Math.ceil(remainingMs / 1000) : 0,
    hotlineQueue: snap.hotlineQueue,
    recentHotlines: snap.recentHotlines,
  });
});

app.post('/api/hotline', (req, res) => {
  const ctx = req.clientCtx || access.resolveClientContext(req);
  const isListener = ctx.publicMode && ctx.role !== 'admin';

  if (access.isPublicModeEnabled()) {
    if (broadcast.defaultBroadcast.status === 'paused_admin') {
      return res.status(409).json({
        error: '电台当前由主理人暂停中，暂不接收听众热线',
        code: 'STATION_PAUSED',
      });
    }
    if (broadcast.defaultBroadcast.getListenerCount() <= 0) {
      return res.status(409).json({
        error: '当前暂无活跃听众在线，请先接入电台直播后再发送热线',
        code: 'NO_ACTIVE_LISTENERS',
      });
    }
  }

  const rawName = req.body?.username ?? req.body?.name ?? '';
  const username =
    access.sanitizeListenerName(rawName) ||
    (ctx.role === 'admin' ? access.sanitizeListenerName(state.getSettings().userCallName || '电台主理人') : '');
  if (!username) {
    return res.status(400).json({ error: '请先输入你的用户名再连线热线', code: 'USERNAME_REQUIRED' });
  }

  const message = access.sanitizeHotlineMessage(req.body?.message || '');
  if (!message) {
    return res.status(400).json({ error: '热线留言不能为空', code: 'MESSAGE_REQUIRED' });
  }

  if (memory.containsPromptInjection(message) || memory.containsPromptInjection(username)) {
    return res.status(400).json({
      error: '热线留言包含不允许的指令内容，请正常点歌或留言',
      code: 'PROMPT_INJECTION_REJECTED',
    });
  }

  let lease = null;
  if (ctx.role !== 'admin') {
    lease = access.defaultHotlineLimiter.tryAcquire(ctx.clientIp);
    if (!lease.ok) {
      res.setHeader('Retry-After', String(lease.retryAfterSec));
      return res.status(429).json({
        error: `热线冷却中，请 ${lease.retryAfterSec} 秒后再发送`,
        code: 'RATE_LIMITED',
        retryAfterSec: lease.retryAfterSec,
        retryAfterMs: lease.retryAfterMs,
      });
    }
  }

  try {
    const clientId = String(req.body?.clientId || '').trim();
    const connToken = String(req.body?.connToken || '').trim();
    if (clientId) {
      const existing = getListenerMetaSafe(clientId);
      const canRename =
        existing &&
        (!isListener ||
          (existing.connToken
            ? Boolean(connToken && existing.connToken === connToken)
            : Boolean(existing.ip && ctx.clientIp && existing.ip === ctx.clientIp)));
      if (canRename) {
        broadcast.defaultBroadcast.updateListenerNickname(clientId, username, {
          ip: ctx.clientIp,
          connToken,
          requireMatch: isListener,
        });
      }
    }

    const submitted = broadcast.defaultBroadcast.submitHotline({
      username,
      message,
      clientIp: ctx.clientIp,
    });

    if (lease) {
      if (submitted?.readyPromise && typeof submitted.readyPromise.finally === 'function') {
        let released = false;
        const releaseOnce = () => {
          if (released) return;
          released = true;
          clearTimeout(safetyTimer);
          lease.release();
        };
        const safetyTimer = setTimeout(releaseOnce, 45 * 1000);
        if (typeof safetyTimer.unref === 'function') safetyTimer.unref();
        submitted.readyPromise.finally(releaseOnce);
      } else {
        lease.release();
      }
    }

    return res.status(202).json({
      ok: true,
      queued: true,
      hotline: submitted.hotline,
      position: submitted.position,
      cooldownSec: Math.ceil(access.HOTLINE_COOLDOWN_MS / 1000),
      notice: '热线已接入排播，将在当前曲目切歌时播报',
    });
  } catch (err) {
    if (lease) lease.release();
    const rawStatus = state.toFiniteOrNull(err?.statusCode);
    const status = rawStatus !== null && rawStatus > 0 ? rawStatus : err?.code === 'HOTLINE_QUEUE_FULL' ? 429 : 500;
    return res.status(status).json({
      error: err.message,
      ...(err?.code ? { code: err.code } : {}),
    });
  }
});

// --- Same-Origin NetEase Album Cover Proxy (CORS-safe for Dot-Matrix Canvas) ---
app.get('/api/cover', async (req, res) => {
  const rawUrl = String(req.query.url || '').trim();
  if (!rawUrl) return res.status(400).json({ error: '缺少封面链接' });

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return res.status(400).json({ error: '封面链接格式无效' });
  }
  const allowed = isAllowedCoverUrl(parsed.toString());
  if (!allowed) {
    return res.status(403).json({ error: '仅允许代理网易云专辑封面域名' });
  }

  if (!allowed.searchParams.has('param')) {
    allowed.searchParams.set('param', '240y240');
  }
  const cacheKey = allowed.toString();

  if (coverCache.has(cacheKey)) {
    const hit = coverCache.get(cacheKey);
    coverCache.delete(cacheKey);
    coverCache.set(cacheKey, hit);
    res.setHeader('Content-Type', hit.contentType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('X-ChrisFM-Cover-Cache', 'HIT');
    return res.send(hit.buffer);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), COVER_FETCH_TIMEOUT_MS);
  if (typeof timer.unref === 'function') timer.unref();
  try {
    const upstream = await fetch(cacheKey, {
      redirect: 'manual',
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
        Referer: 'https://music.163.com/',
      },
    });
    if (upstream.status >= 300 && upstream.status < 400) {
      try {
        await upstream.body?.cancel?.();
      } catch {}
      return res.status(403).json({ error: '拒绝封面代理重定向' });
    }
    if (!upstream.ok) {
      try {
        await upstream.body?.cancel?.();
      } catch {}
      return res.status(502).json({ error: `封面拉取失败 (${upstream.status})` });
    }

    const rawCt = String(upstream.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!ALLOWED_COVER_UPSTREAM_CONTENT_TYPES.has(rawCt)) {
      try {
        await upstream.body?.cancel?.();
      } catch {}
      return res.status(415).json({ error: `不支持的封面 MIME 类型: ${rawCt || 'unknown'}` });
    }

    const declaredLen = state.toFiniteOrNull(upstream.headers.get('content-length'));
    if (declaredLen !== null && declaredLen > MAX_COVER_BYTES) {
      try {
        await upstream.body?.cancel?.();
      } catch {}
      return res.status(413).json({ error: '封面图片体积超过 2MB 限制' });
    }

    let buffer;
    if (upstream.body && typeof upstream.body.getReader === 'function') {
      const reader = upstream.body.getReader();
      const chunks = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const buf = Buffer.from(value);
        total += buf.length;
        if (total > MAX_COVER_BYTES) {
          try {
            await reader.cancel();
          } catch {}
          return res.status(413).json({ error: '封面图片体积超过 2MB 限制' });
        }
        chunks.push(buf);
      }
      buffer = Buffer.concat(chunks, total);
    } else {
      buffer = Buffer.from(await upstream.arrayBuffer());
      if (buffer.length > MAX_COVER_BYTES) {
        return res.status(413).json({ error: '封面图片体积超过 2MB 限制' });
      }
    }

    const detectedMime = detectCoverImageMime(buffer);
    if (!detectedMime) {
      return res.status(415).json({ error: `不支持的封面图片内容（魔数校验失败: ${rawCt || 'unknown'}）` });
    }

    coverCache.set(cacheKey, { buffer, contentType: detectedMime });
    while (coverCache.size > MAX_COVER_CACHE) {
      const oldest = coverCache.keys().next().value;
      coverCache.delete(oldest);
    }
    res.setHeader('Content-Type', detectedMime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('X-ChrisFM-Cover-Cache', 'MISS');
    return res.send(buffer);
  } catch (err) {
    if (err?.name === 'AbortError') {
      return res.status(504).json({ error: '封面拉取超时' });
    }
    return res.status(502).json({ error: err.message });
  } finally {
    clearTimeout(timer);
  }
});

// --- State & Settings ---
app.get('/api/state', async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const ctx = req.clientCtx || access.resolveClientContext(req);
    const isListener = ctx.publicMode && ctx.role !== 'admin';
    const settings = state.getSettings();
    const activeHost = radioEngine.getActiveHost(settings);
    const stationsData = getEffectiveStations();
    const activeStationId = stations.isValidStationId(settings.activeStationId)
      ? settings.activeStationId
      : 'now';
    const activeStation = stations.findStationById(stationsData, activeStationId);
    const currentPlan = state.getPlan();
    const liveSnap = getLiveSnapshotSafe(isListener);
    const accessInfo = {
      role: ctx.role,
      canControl: ctx.canControl,
      publicMode: ctx.publicMode,
      hotlineCooldownMs: access.HOTLINE_COOLDOWN_MS,
      cooldownRemainingMs: isListener ? access.defaultHotlineLimiter.getRemainingMs(ctx.clientIp) : 0,
    };

    if (isListener) {
      // Strictly read-only cache for public listeners: zero external weather fetch, zero planService.ensureToday, zero NetEase status fetch
      const cachedUser = state.getUser();
      const cachedWeather = sanitizeWeatherForListener(radioEngine.getCachedWeather(settings));
      const slimStations = Array.isArray(stationsData.stations)
        ? stationsData.stations.map(slimStationForListener)
        : [];
      const slimActiveStation = slimStationForListener(activeStation);
      return res.json({
        access: accessInfo,
        live: liveSnap,
        user: cachedUser ? { nickname: settings.radioName || 'ChrisFM', loggedIn: true } : null,
        settings: {
          radioName: settings.radioName,
          djLanguage: settings.djLanguage,
          city: settings.city,
          onboarded: true,
          ttsEnabled: settings.ttsEnabled,
          weatherFxEnabled: settings.weatherFxEnabled,
          weatherFxOverride: settings.weatherFxOverride,
          weatherIntensity: settings.weatherIntensity,
          heroLayout: settings.heroLayout,
          showLyricTranslation: settings.showLyricTranslation,
          accentColor: settings.accentColor,
          fontFamily: settings.fontFamily,
          activeStationId,
          talkFrequency: settings.talkFrequency,
        },
        hosts: hosts.HOST_LIST,
        activeHost: hosts.toPublicHost(activeHost),
        pacing: radioEngine.getPacingState(),
        ttsAvailable: tts.hasApiKey(),
        weather: cachedWeather,
        schedule: {
          slots: schedule.SLOT_DEFS,
          currentSlot: schedule.slotAt(),
        },
        feature: featureService.getActiveSnapshot(),
        stats: {
          playlists: state.getPlaylists().length,
          songs: state.getSongs().length,
          hasTaste: Boolean(state.getTaste()),
        },
        stations: slimStations,
        stationsMeta: {
          distilledAt: stationsData.distilledAt,
          sourceKind: stationsData.sourceKind,
          fallbackUsed: stationsData.fallbackUsed,
          isProvisional: stationsData.isProvisional,
          likedCount: stationsData.likedCount,
        },
        activeStationId,
        activeStation: slimActiveStation,
        activePlaylistSession: getPlaylistSessionSnapshot(),
        plan: currentPlan,
        messages: filterPublicMessages(state.getMessages()).slice(-30),
        playlists: [],
      });
    }

    let user = state.getUser();
    if (!user && state.getCookie()) {
      user = await netease.fetchLoginStatus().catch(() => null);
    }
    const weather = await radioEngine.fetchWeatherSafe(settings, { timeoutMs: 3500 });
    const enrichStatus = getEnrichStatusSafe();
    if (
      state.getSongs().length > 0 &&
      !planService.isPlanValidForToday(currentPlan, undefined, { djLanguage: settings.djLanguage }) &&
      !radioEngine.isPublicModeIdle() &&
      process.env.CHRISFM_DISABLE_BACKGROUND !== '1' &&
      process.env.NODE_ENV !== 'test'
    ) {
      planService.ensureToday().catch(() => {});
    }

    res.json({
      access: accessInfo,
      live: liveSnap,
      user,
      settings,
      hosts: hosts.HOST_LIST,
      voicePresets: hosts.HOST_LIST,
      activeHost: hosts.toPublicHost(activeHost),
      pacing: radioEngine.getPacingState(),
      ttsAvailable: tts.hasApiKey(),
      weather,
      schedule: {
        slots: schedule.SLOT_DEFS,
        currentSlot: schedule.slotAt(),
      },
      feature: featureService.getActiveSnapshot(),
      stats: {
        playlists: state.getPlaylists().length,
        songs: state.getSongs().length,
        hasTaste: Boolean(state.getTaste()),
      },
      taste: state.getTaste(),
      routines: state.getRoutines(),
      moodRules: state.getMoodRules(),
      stations: stationsData.stations,
      stationsMeta: {
        distilledAt: stationsData.distilledAt,
        sourceKind: stationsData.sourceKind,
        fallbackUsed: stationsData.fallbackUsed,
        isProvisional: stationsData.isProvisional,
        likedCount: stationsData.likedCount,
      },
      activeStationId,
      activeStation,
      enrichStatus,
      memoryCount: memory.listMemory().length,
      blocklist: memory.getBlocklist(),
      activePlaylistSession: getPlaylistSessionSnapshot(),
      sleepTimer: radioEngine.getShortTermContext(weather, settings).sleepTimerState,
      shortTerm: (() => {
        const st = radioEngine.getShortTermContext(weather, settings);
        return {
          effectiveTalkFrequency: st.effectiveTalkFrequency,
          quietActive: st.quietActive,
          quietUntilTs: st.quietUntilTs,
          timedTalkFrequency: st.timedTalkFrequency,
          timedTalkUntilTs: st.timedTalkUntilTs,
        };
      })(),
      plan: currentPlan,
      messages: state.getMessages(),
      playlists: state.getPlaylists().slice(0, 12),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Phase 3: Long-Term Memory, Permanent Blocklist, Sleep Timer, Skip Feedback & Playlist Takeover ---
app.get('/api/memory', (_req, res) => {
  try {
    const items = memory.listMemory();
    res.json({ items, count: items.length });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/memory', (req, res) => {
  try {
    const category = req.body?.category;
    const text = req.body?.text;
    const item = memory.addMemory({ category, text });
    if (!item) {
      return res.status(400).json({ error: '无效的记忆内容、分类或触发安全拦截' });
    }
    const items = memory.listMemory();
    res.json({ ok: true, item, items, count: items.length });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/memory/:id', (req, res) => {
  try {
    const deleted = memory.deleteMemory(req.params.id);
    if (!deleted) {
      return res.status(404).json({ error: '未找到指定记忆条目' });
    }
    const items = memory.listMemory();
    res.json({ ok: true, id: req.params.id, items, count: items.length });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/memory', (_req, res) => {
  try {
    memory.clearMemory();
    res.json({ ok: true, items: [], count: 0 });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/blocklist', (_req, res) => {
  try {
    const bl = memory.getBlocklist();
    res.json({ ...bl, blocklist: bl });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/blocklist', (req, res) => {
  try {
    const body = req.body || {};
    const hasTrack =
      (body.trackId !== undefined && body.trackId !== null && String(body.trackId).trim() !== '') ||
      (body.track && typeof body.track === 'object' && (body.track.id !== undefined || body.track.trackId !== undefined));
    const hasArtist = typeof body.artist === 'string' && body.artist.trim().length > 0;
    if (!hasTrack && !hasArtist) {
      return res.status(400).json({ error: '请提供要永久拉黑的 trackId / track 或 artist' });
    }

    let bl = memory.getBlocklist();
    if (hasTrack) {
      bl = memory.addBlockedTrack(body.track || body.trackId);
    }
    if (hasArtist) {
      bl = memory.addBlockedArtist(body.artist);
    }
    radioEngine.invalidateForBlocklist();
    syncBlocklistToBroadcast(bl);
    radioEngine.emitEvent('blocklist-updated', bl, { adminOnly: true });
    res.json({ ok: true, ...bl, blocklist: bl });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/blocklist/track/:id', (req, res) => {
  try {
    const bl = memory.removeBlockedTrack(req.params.id);
    radioEngine.emitEvent('blocklist-updated', bl, { adminOnly: true });
    res.json({ ok: true, ...bl, blocklist: bl });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/blocklist/artist/:name', (req, res) => {
  try {
    const artistName = String(req.params.name || '');
    const bl = memory.removeBlockedArtist(artistName);
    radioEngine.emitEvent('blocklist-updated', bl, { adminOnly: true });
    res.json({ ok: true, ...bl, blocklist: bl });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Modular Voice Assets Admin Management (Default-Denied for Public Listeners) ---
app.get('/api/favorites', (_req, res) => {
  res.json({ favorites: state.getFavorites() });
});

app.post('/api/favorites', access.requireAdmin, (req, res) => {
  const prevFavs = state.getFavorites();
  const prevIds = new Set(
    (Array.isArray(prevFavs) ? prevFavs : []).map((f) => String(f?.id ?? f?.trackId ?? '')).filter(Boolean)
  );
  const list = Array.isArray(req.body?.favorites) ? req.body.favorites : [];
  const saved = state.saveFavorites(list);
  try {
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const idStr = String(item.id ?? item.trackId ?? '').trim();
      if (idStr && !prevIds.has(idStr)) {
        agentMemory.recordFavoriteSignal({
          trackId: idStr,
          name: item.name || '',
          artist: item.artist || '',
          album: item.album || '',
          kind: 'favorite',
        });
      }
    }
    if (req.body?.albumCompleted && typeof req.body.albumCompleted === 'object') {
      const ac = req.body.albumCompleted;
      agentMemory.recordFavoriteSignal({
        name: ac.name || ac.album || '',
        album: ac.album || ac.name || '',
        artist: ac.artist || '',
        kind: 'album_completed',
      });
    }
  } catch {
    // non-fatal favorite signal recording
  }
  res.json({ ok: true, favorites: saved });
});

app.get('/api/voice-assets/stats', access.requireAdmin, (_req, res) => {
  try {
    const syncStatus = voiceAssetsSync.getSyncStatus();
    res.json({
      ok: true,
      ...voiceAssets.getAssetStats(),
      ttsUsage: tts.getUsageStats(),
      syncConfigured: syncStatus.configured,
      lastSync: syncStatus.lastSync,
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/tts/usage', access.requireAdmin, (_req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      usage: tts.getUsageStats(),
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/voice-assets/sync/manifest', access.requireAdmin, (_req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      instanceId: voiceAssetsSync.getInstanceId(),
      ...voiceAssets.exportSyncManifest(),
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/voice-assets/sync/file/:bucket/:filename', access.requireAdmin, (req, res) => {
  try {
    const bucket = String(req.params.bucket || '').trim();
    const filename = String(req.params.filename || '').trim();
    if ((bucket !== 'tracks' && bucket !== 'features') || !SAFE_VOICE_SYNC_FILENAME_RE.test(filename)) {
      return res.status(400).json({ ok: false, error: '无效语音资产路径' });
    }
    const absPath = voiceAssets.resolveAssetAbsPath(`${bucket}/${filename}`);
    if (!absPath || !fs.existsSync(absPath)) {
      return res.status(404).json({ ok: false, error: '语音资产文件不存在' });
    }
    const stat = fs.statSync(absPath);
    if (!stat.isFile()) {
      return res.status(404).json({ ok: false, error: '语音资产文件不存在' });
    }
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Cache-Control', 'no-store');
    return res.sendFile(path.basename(absPath), {
      root: path.dirname(absPath),
      dotfiles: 'deny',
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

app.put(
  '/api/voice-assets/sync/file/:bucket/:filename',
  access.requireAdmin,
  express.raw({ type: ['application/octet-stream', 'audio/mpeg'], limit: '5mb' }),
  (req, res) => {
    try {
      const bucket = String(req.params.bucket || '').trim();
      const filename = String(req.params.filename || '').trim();
      if (!Buffer.isBuffer(req.body)) {
        return res.status(400).json({ ok: false, error: '缺少二进制音频内容' });
      }
      const saved = voiceAssets.writeSyncedAssetFile(bucket, filename, req.body);
      if (!saved.ok) {
        const status =
          saved.reason === 'invalid_bucket' ||
          saved.reason === 'invalid_filename' ||
          saved.reason === 'audio_too_small' ||
          saved.reason === 'audio_too_large' ||
          saved.reason === 'invalid_path'
            ? 400
            : 500;
        return res.status(status).json({ ok: false, error: saved.reason });
      }
      return res.json(saved);
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message });
    }
  }
);

app.post('/api/voice-assets/sync/merge', access.requireAdmin, (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const tracks = body.tracks && typeof body.tracks === 'object' && !Array.isArray(body.tracks) ? body.tracks : {};
    const features =
      body.features && typeof body.features === 'object' && !Array.isArray(body.features) ? body.features : {};
    const merged = voiceAssets.mergeSyncedAssets({ tracks, features });
    return res.json({
      ...merged,
      syncConfigured: Boolean(voiceAssetsSync.getSyncPeerUrl()),
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/voice-assets/sync', access.requireAdmin, async (req, res) => {
  try {
    const rawDir = req.body && req.body.direction !== undefined ? String(req.body.direction).trim().toLowerCase() : 'both';
    if (!VALID_VOICE_SYNC_DIRECTIONS.has(rawDir)) {
      return res.status(400).json({ ok: false, error: '无效同步方向（仅支持 both / pull / push）' });
    }
    const result = await voiceAssetsSync.syncWithPeer({ direction: rawDir });
    const syncStatus = voiceAssetsSync.getSyncStatus();
    if (!result.configured) {
      return res.status(400).json({
        ...result,
        syncConfigured: false,
        lastSync: syncStatus.lastSync,
      });
    }
    if (!result.ok) {
      return res.status(502).json({
        ...result,
        syncConfigured: true,
        lastSync: syncStatus.lastSync,
      });
    }
    return res.json({
      ...result,
      syncConfigured: true,
      lastSync: syncStatus.lastSync,
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

app.delete('/api/voice-assets', access.requireAdmin, (req, res) => {
  try {
    const rawScope =
      req.query && req.query.scope !== undefined
        ? req.query.scope
        : req.body && req.body.scope !== undefined
          ? req.body.scope
          : 'all';
    const scope = String(rawScope === '' ? 'all' : rawScope).trim().toLowerCase();
    if (!VALID_VOICE_ASSET_SCOPES.has(scope)) {
      return res.status(400).json({
        ok: false,
        error: `无效清理范围 scope: ${scope}（仅支持 all / tracks / features / stingers）`,
      });
    }
    voiceAssets.clearAssets(scope);
    if (scope === 'all' || scope === 'tracks' || scope === 'stingers') {
      clearAllPendingSpeech();
    }
    const syncStatus = voiceAssetsSync.getSyncStatus();
    return res.json({
      ok: true,
      scope,
      ...voiceAssets.getAssetStats(),
      syncConfigured: syncStatus.configured,
      lastSync: syncStatus.lastSync,
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/radio/sleep-timer', async (req, res) => {
  try {
    const body = req.body || {};
    const patch = {};
    if (body.mode !== undefined) patch.mode = body.mode;
    if (body.active !== undefined) patch.active = Boolean(body.active);
    if (body.stopped !== undefined) patch.stopped = Boolean(body.stopped);
    if (body.deadlineTs !== undefined) patch.deadlineTs = body.deadlineTs;
    if (body.songsLeft !== undefined) patch.songsLeft = body.songsLeft;

    const minutesVal = state.toFiniteOrNull(body.minutes);
    const songsVal = state.toFiniteOrNull(body.songs);
    if (
      (body.mode === 'duration' || body.mode === 'deadline') &&
      minutesVal !== null &&
      minutesVal > 0 &&
      body.deadlineTs === undefined
    ) {
      const mins = Math.max(1, Math.min(480, Math.round(minutesVal)));
      patch.active = true;
      patch.mode = 'deadline';
      patch.deadlineTs = Date.now() + mins * 60 * 1000;
      patch.songsLeft = null;
      patch.stopped = false;
    } else if (
      body.mode === 'songs' &&
      songsVal !== null &&
      songsVal > 0 &&
      body.songsLeft === undefined
    ) {
      const songs = Math.max(1, Math.min(30, Math.round(songsVal)));
      patch.active = true;
      patch.mode = 'songs';
      patch.deadlineTs = null;
      patch.songsLeft = songs;
      patch.stopped = false;
    }

    const sleepTimer = radioEngine.setSleepTimerState(patch);
    radioEngine.emitEvent('sleep-timer-updated', sleepTimer, { adminOnly: true });
    if (sleepTimer.stopped === true && access.isPublicModeEnabled()) {
      await broadcast.defaultBroadcast.adminControl('pause');
    }
    res.json({
      ok: true,
      sleepTimer,
      sleepStopped: radioEngine.isSleepStopped(),
      ...(access.isPublicModeEnabled() ? { live: getLiveSnapshotSafe(false) } : {}),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/radio/skip-feedback', (req, res) => {
  try {
    const body = req.body || {};
    if (body.completed === true) {
      if (typeof agentMemory.recordTrackCompleted === 'function') {
        agentMemory.recordTrackCompleted();
      } else if (typeof agentMemory.resetSkipStreak === 'function') {
        agentMemory.resetSkipStreak();
      }
      return res.json({ ok: true, reset: true });
    }
    const settings = state.getSettings();
    const trackTagsMap = getTrackTagsSafe();
    const isPubBroadcast = access.isPublicModeEnabled();
    const liveQueue =
      isPubBroadcast && Array.isArray(broadcast.defaultBroadcast?.queue)
        ? broadcast.defaultBroadcast.queue
        : [];
    const reorderableLiveTracks = liveQueue.filter((item) => !broadcast.isProtectedQueueItem(item));
    const hasClientQueue = Array.isArray(body.currentQueue) && body.currentQueue.length > 0;
    const currentQueue = hasClientQueue ? body.currentQueue : reorderableLiveTracks;
    const skipEntry = {
      trackId: body.trackId ?? body.id ?? '',
      name: body.name || '',
      artist: body.artist || '',
      elapsedSec: body.elapsedSec ?? 0,
    };
    const { recentSkips, rebalance } = radioEngine.handleSkipFeedbackWithRebalance({
      skipEntry,
      currentQueue,
      settings,
      trackTagsMap,
    });

    // In shared public broadcast mode, apply rebalance back to non-protected live station queue items
    // while strictly preserving every protected hotline / feature / admin_request slot in place.
    let broadcastRebalanced = false;
    if (
      isPubBroadcast &&
      rebalance &&
      rebalance.shouldRebalance &&
      reorderableLiveTracks.length > 1 &&
      broadcast.defaultBroadcast
    ) {
      let liveReordered = hasClientQueue ? null : rebalance.reorderedQueue;
      if (!Array.isArray(liveReordered) && typeof hostAgent.evaluateReactiveSkip === 'function') {
        try {
          const liveEval = hostAgent.evaluateReactiveSkip({
            skipEntry: null,
            currentQueue: reorderableLiveTracks,
            trackTagsMap,
            isQuiet: radioEngine.isQuietActive(settings),
            recordSignal: false,
          });
          liveReordered = liveEval?.reorderedQueue || null;
        } catch {
          liveReordered = null;
        }
      }
      if (Array.isArray(liveReordered) && liveReordered.length === reorderableLiveTracks.length) {
        let cursor = 0;
        const nextLiveQueue = liveQueue.map((item) => {
          if (broadcast.isProtectedQueueItem(item)) return item;
          return liveReordered[cursor++];
        });
        const changed = nextLiveQueue.some(
          (item, idx) => String(item?.id ?? '') !== String(liveQueue[idx]?.id ?? '')
        );
        if (changed) {
          const prevQueue = liveQueue.slice();
          broadcast.defaultBroadcast.queue = nextLiveQueue;
          if (typeof broadcast.defaultBroadcast.clearStalePendingBridges === 'function') {
            broadcast.defaultBroadcast.clearStalePendingBridges(
              prevQueue,
              broadcast.defaultBroadcast.currentTrack
            );
          }
          broadcastRebalanced = true;
          if (typeof broadcast.defaultBroadcast._broadcastState === 'function') {
            broadcast.defaultBroadcast._broadcastState();
          }
        }
      }
    }

    const clientRebalanced = Boolean(
      rebalance &&
        rebalance.shouldRebalance &&
        Array.isArray(rebalance.reorderedQueue) &&
        rebalance.reorderedQueue.length > 1
    );
    if ((broadcastRebalanced || clientRebalanced) && typeof agentMemory.resetSkipStreak === 'function') {
      agentMemory.resetSkipStreak();
    }

    res.json({
      ok: true,
      recentSkips,
      rebalance,
      broadcastRebalanced,
      ...(rebalance && rebalance.shouldRebalance ? { rebalancedTracks: rebalance.reorderedQueue } : {}),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/playlist/play-by-name', async (req, res) => {
  try {
    const query = String(req.body?.query || '').trim();
    const playlistId = req.body?.playlistId ?? null;
    if (!query && (playlistId === null || String(playlistId).trim() === '')) {
      return res.status(400).json({ error: '请提供歌单名称 query 或 playlistId' });
    }
    const result = await startPlaylistTakeover({
      query,
      playlistId,
      count: req.body?.count || 6,
    });
    if (!result.ok) {
      return res.status(404).json({ error: result.error, notFound: true });
    }
    if (access.isPublicModeEnabled() && Array.isArray(result.tracks) && result.tracks.length) {
      broadcast.defaultBroadcast.syncFromAdminAction({
        tracks: result.tracks,
        replaceCurrent: true,
        preserveHotlines: true,
      });
    }
    res.json({
      ok: true,
      playlist: result.playlist,
      playlistSession: result.session,
      tracks: result.tracks,
      exhausted: Boolean(result.exhausted),
      ...(result.featureEnded?.ended ? { featureEnded: result.featureEnded } : {}),
      ...(access.isPublicModeEnabled() ? { live: getLiveSnapshotSafe(false) } : {}),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/playlist/exit', async (req, res) => {
  try {
    const cleared = clearPlaylistSession('exited');
    const queueIds = Array.isArray(req.body?.queueIds) ? req.body.queueIds : [];
    const settings = state.getSettings();
    const weather = radioEngine.getCachedWeather(settings);
    let tracks = [];
    let readyBridges = {};
    try {
      const ctx = await prepareSelectionContext({
        activeStationId: settings.activeStationId || 'now',
        queueIds,
        settings,
        weather,
      });
      const deterministicRaw = [
        ...(ctx.candidateSet.library || []),
        ...(ctx.candidateSet.discovery || []),
      ]
        .map((c) => c.track)
        .filter(Boolean)
        .slice(0, 8);
      if (deterministicRaw.length) {
        const sel = await resolveTracksUnified({
          rawTracks: deterministicRaw,
          candidateSet: ctx.candidateSet,
          songs: ctx.songs,
          plays: ctx.plays,
          activeStationId: ctx.stationId,
          station: ctx.station,
          rotationCtx: ctx.rotationCtx,
          discoveryMode: ctx.stationId === 'fresh' ? 'explore' : settings.discoveryMode || 'balanced',
          discoveryPool: ctx.discoveryPool,
          blocklist: ctx.blocklist,
          targetCount: 4,
        });
        tracks = sel.tracks || [];
        if (tracks.length) {
          triggerPreloadSafe(tracks.slice(0, 3));
          const nowPlaying = req.body?.nowPlaying || radioEngine.getNowPlaying();
          const bridgeSeq = nowPlaying?.id ? [nowPlaying, ...tracks] : tracks;
          const prep = radioEngine.prepareBridgesForQueue({
            tracks: bridgeSeq,
            startIndex: 0,
            settings,
            weather,
            station: ctx.station,
          });
          readyBridges = await enrichBridgesWithFirstVocal(prep.ready || {});
        }
      }
    } catch {
      tracks = [];
    }
    if (access.isPublicModeEnabled() && tracks.length > 0) {
      broadcast.defaultBroadcast.syncFromAdminAction({
        tracks,
        broadcast: null,
        replaceCurrent: !broadcast.defaultBroadcast.currentTrack,
        preserveHotlines: true,
      });
    }
    res.json({
      ok: true,
      ...cleared,
      playlistSession: null,
      tracks,
      readyBridges,
      ...(access.isPublicModeEnabled() ? { live: getLiveSnapshotSafe(false) } : {}),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- 1D 7-Station Dial & Library Enrichment Status ---
app.get('/api/stations', (req, res) => {
  try {
    const isListener = isPublicListenerCtx(req);
    const settings = state.getSettings();
    const stationsData = getEffectiveStations();
    const activeStationId = stations.isValidStationId(settings.activeStationId)
      ? settings.activeStationId
      : 'now';
    const activeStation = stations.findStationById(stationsData, activeStationId);
    if (isListener) {
      return res.json({
        ...stationsData,
        stations: Array.isArray(stationsData.stations)
          ? stationsData.stations.map(slimStationForListener)
          : [],
        activeStationId,
        activeStation: slimStationForListener(activeStation),
      });
    }
    res.json({
      ...stationsData,
      activeStationId,
      activeStation,
      enrichStatus: getEnrichStatusSafe(),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/library/enrich-status', (_req, res) => {
  try {
    const status = getEnrichStatusSafe();
    const savedStations = typeof state.getStations === 'function' ? state.getStations() : null;
    const stationsData = getEffectiveStations();
    res.json({
      ...status,
      stationsReady: Boolean(savedStations && Array.isArray(savedStations.stations) && savedStations.stations.length === 7),
      isProvisional: stationsData.isProvisional,
      distilledAt: stationsData.distilledAt,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/settings', (req, res) => {
  const allowed = Object.keys(state.DEFAULT_SETTINGS);
  const prev = state.getSettings();
  const patch = {};
  for (const k of allowed) {
    if (req.body && req.body[k] !== undefined) patch[k] = req.body[k];
  }

  if (patch.heroLayout !== undefined) {
    const val = typeof patch.heroLayout === 'string' ? patch.heroLayout.trim().toLowerCase() : '';
    if (VALID_HERO_LAYOUTS.has(val)) patch.heroLayout = val;
    else delete patch.heroLayout;
  }
  if (patch.discoveryMode !== undefined) {
    const val = typeof patch.discoveryMode === 'string' ? patch.discoveryMode.trim().toLowerCase() : '';
    if (state.VALID_DISCOVERY_MODES.has(val)) patch.discoveryMode = val;
    else delete patch.discoveryMode;
  }
  if (patch.autoDriftEnabled !== undefined) {
    patch.autoDriftEnabled = Boolean(patch.autoDriftEnabled);
  }
  if (patch.showLyricTranslation !== undefined) {
    patch.showLyricTranslation = Boolean(patch.showLyricTranslation);
  }
  if (patch.weatherIntensity !== undefined) {
    const num = state.toFiniteOrNull(patch.weatherIntensity);
    if (num !== null) {
      patch.weatherIntensity = Math.max(1, Math.min(3, Math.round(num)));
    } else {
      delete patch.weatherIntensity;
    }
  }
  if (patch.activeStationId !== undefined) {
    const val = typeof patch.activeStationId === 'string' ? patch.activeStationId.trim() : '';
    if (stations.isValidStationId(val)) patch.activeStationId = val;
    else delete patch.activeStationId;
  }
  if (patch.accentColor !== undefined) {
    const val = typeof patch.accentColor === 'string' ? patch.accentColor.trim().toLowerCase() : '';
    if (VALID_ACCENT_COLORS.has(val)) patch.accentColor = val;
    else delete patch.accentColor;
  }
  if (patch.fontFamily !== undefined) {
    const val = typeof patch.fontFamily === 'string' ? patch.fontFamily.trim().toLowerCase() : '';
    if (VALID_FONT_FAMILIES.has(val)) patch.fontFamily = val;
    else delete patch.fontFamily;
  }
  if (patch.talkFrequency !== undefined) {
    const val = typeof patch.talkFrequency === 'string' ? patch.talkFrequency.trim().toLowerCase() : '';
    if (VALID_TALK_FREQUENCIES.has(val)) patch.talkFrequency = val;
    else delete patch.talkFrequency;
  }

  const nextLang =
    patch.djLanguage !== undefined
      ? hosts.normalizeLanguage(patch.djLanguage)
      : hosts.normalizeLanguage(prev.djLanguage);
  const languageChanged = nextLang !== hosts.normalizeLanguage(prev.djLanguage);

  // If language switched without an explicit pinnedHost, clear a cross-language pin
  if (languageChanged && patch.pinnedHost === undefined) {
    if (prev.pinnedHost) {
      const prevPinned = hosts.getHost(prev.pinnedHost);
      if (prevPinned && prevPinned.language !== nextLang) {
        patch.pinnedHost = '';
      }
    }
    if (patch.persona === undefined) {
      const pool = hosts.getHostsByLanguage(nextLang);
      if (pool.length && hosts.getHost(prev.persona).language !== nextLang) {
        patch.persona = pool[0].id;
      }
    }
  }

  if (patch.pinnedHost) {
    const mappedPinned = hosts.mapLegacyPersona(patch.pinnedHost);
    if (mappedPinned) {
      patch.pinnedHost = mappedPinned;
      patch.persona = mappedPinned;
      const pinnedHostObj = hosts.getHost(mappedPinned);
      if (pinnedHostObj?.language) {
        patch.djLanguage = hosts.normalizeLanguage(pinnedHostObj.language);
      }
      radioEngine.setLastHostId(mappedPinned);
    }
  } else if (languageChanged) {
    const curHost = hosts.getHost(radioEngine.getLastHostId());
    if (!curHost || curHost.language !== nextLang) {
      const pool = hosts.getHostsByLanguage(nextLang);
      const candId = patch.persona ? hosts.mapLegacyPersona(patch.persona) : '';
      const candHost = candId ? hosts.HOSTS[candId] : null;
      const nextHostId =
        candHost && candHost.language === nextLang
          ? candHost.id
          : pool[0]?.id || 'hean';
      radioEngine.setLastHostId(nextHostId);
      patch.persona = nextHostId;
    }
  } else if (patch.persona !== undefined) {
    // In auto-rotation with unchanged language, avoid letting stale UI persona overwrite on-air host
    const effectivePinned = patch.pinnedHost !== undefined ? patch.pinnedHost : prev.pinnedHost;
    if (!effectivePinned) {
      delete patch.persona;
    }
  }

  if (
    patch.city !== undefined &&
    String(patch.city || '').trim() !== String(prev.city || '').trim() &&
    patch.lat === undefined &&
    patch.lon === undefined
  ) {
    patch.lat = null;
    patch.lon = null;
  }

  const next = state.updateSettings(patch);
  if (patch.musicVolume !== undefined || patch.djVolume !== undefined) {
    if (typeof broadcast.defaultBroadcast?._syncMixerBalanceFromSettings === 'function') {
      broadcast.defaultBroadcast._syncMixerBalanceFromSettings();
    }
  }
  if (patch.talkFrequency !== undefined) {
    if (typeof radioEngine.setTimedTalkMode === 'function') {
      radioEngine.setTimedTalkMode(null, 0);
    }
    radioEngine.setQuietWindow(0);
  }
  if (prev.djLanguage !== next.djLanguage && state.getSongs().length > 0 && process.env.CHRISFM_DISABLE_BACKGROUND !== '1' && process.env.NODE_ENV !== 'test') {
    planService.ensureToday().catch(() => {});
  }
  if (
    prev.djLanguage !== next.djLanguage ||
    prev.pinnedHost !== next.pinnedHost ||
    prev.city !== next.city ||
    prev.radioName !== next.radioName ||
    prev.activeStationId !== next.activeStationId ||
    prev.customSpeaker !== next.customSpeaker ||
    prev.ttsEnabled !== next.ttsEnabled ||
    prev.talkFrequency !== next.talkFrequency ||
    patch.talkFrequency !== undefined
  ) {
    clearAllPendingSpeech();
  }
  if (prev.city !== next.city || prev.radioName !== next.radioName) {
    try {
      voiceAssets.clearAssets('stingers');
    } catch {
      // non-fatal stinger clear
    }
  }

  const activeHost = radioEngine.getActiveHost(next);
  res.json({ settings: next, activeHost: hosts.toPublicHost(activeHost) });
});

// --- Weather, Location & Onboarding ---
app.get('/api/weather', async (req, res) => {
  try {
    const isListener = isPublicListenerCtx(req);
    const settings = state.getSettings();
    const queryCity = typeof req.query.city === 'string' ? req.query.city.trim() : '';
    const forceRefresh = req.query.force === '1' || req.query.force === 'true';

    if (isListener) {
      if (queryCity || forceRefresh) {
        return res.status(403).json({
          error: '公网听众仅可读取已缓存天气，禁止指定城市或强制刷新',
          code: 'WEATHER_PARAMS_FORBIDDEN',
        });
      }
      const hasLocation = Boolean(
        settings.city || (settings.lat !== null && settings.lon !== null)
      );
      return res.json({
        weather: sanitizeWeatherForListener(radioEngine.getCachedWeather(settings)),
        configured: hasLocation,
        cachedOnly: true,
      });
    }

    const weatherMod = radioEngine.getWeatherModule();

    if (!weatherMod || typeof weatherMod.getWeather !== 'function') {
      return res.json({ weather: radioEngine.getCachedWeather(settings), configured: false });
    }

    if (queryCity) {
      const weather = await weatherMod.getWeather({ city: queryCity, forceRefresh });
      if (weather && queryCity === settings.city) {
        radioEngine.setCachedWeather(weather, settings);
        radioEngine.emitEvent('weather-update', weather);
      }
      return res.json({ weather, configured: true });
    }

    const hasLocation = Boolean(
      settings.city || (settings.lat !== null && settings.lon !== null)
    );
    if (!hasLocation) {
      return res.json({ weather: null, configured: false });
    }

    const weather = await weatherMod.getWeather({
      city: settings.city,
      lat: settings.lat,
      lon: settings.lon,
      forceRefresh,
    });
    if (weather) {
      radioEngine.setCachedWeather(weather, settings);
      radioEngine.emitEvent('weather-update', weather);
    }
    res.json({ weather, configured: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/location', async (req, res) => {
  try {
    const cityInput = String(req.body?.city || '').trim();
    if (!cityInput) {
      return res.status(400).json({ error: '请输入城市名称' });
    }

    const weatherMod = radioEngine.getWeatherModule();
    if (!weatherMod || typeof weatherMod.geocodeCity !== 'function') {
      return res.status(503).json({ error: '天气服务模块暂不可用' });
    }

    const location = await weatherMod.geocodeCity(cityInput);
    const resolvedCity = location?.city || cityInput;
    const weather = await weatherMod.getWeather({
      city: resolvedCity,
      lat: location.lat,
      lon: location.lon,
      forceRefresh: true,
    });

    const prevCity = state.getSettings().city;
    const settings = state.updateSettings({
      city: resolvedCity,
      lat: location.lat,
      lon: location.lon,
    });

    if (weather) {
      radioEngine.setCachedWeather(weather, settings);
      radioEngine.emitEvent('weather-update', weather);
    }
    radioEngine.invalidatePrewarm();
    if (prevCity !== settings.city) {
      try {
        voiceAssets.clearAssets('stingers');
      } catch {
        // non-fatal stinger clear
      }
    }

    res.json({ location, weather, settings });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/onboarding/complete', async (req, res) => {
  try {
    const body = req.body || {};
    const patch = { onboarded: true };

    if (body.userCallName !== undefined) {
      patch.userCallName = String(body.userCallName || '').trim();
    }
    if (body.djLanguage !== undefined) {
      patch.djLanguage = hosts.normalizeLanguage(body.djLanguage);
    }
    if (body.pinnedHost !== undefined) {
      const mapped = hosts.mapLegacyPersona(body.pinnedHost);
      patch.pinnedHost = mapped;
      if (mapped) {
        patch.persona = mapped;
        const pinnedHostObj = hosts.getHost(mapped);
        if (pinnedHostObj?.language) {
          patch.djLanguage = hosts.normalizeLanguage(pinnedHostObj.language);
        }
        radioEngine.setLastHostId(mapped);
      }
    }

    // Ensure persona matches language if no pinnedHost provided
    if (!patch.persona && patch.djLanguage) {
      const pool = hosts.getHostsByLanguage(patch.djLanguage);
      if (pool.length) {
        patch.persona = pool[0].id;
        radioEngine.setLastHostId(pool[0].id);
      }
    }

    const curSettings = state.getSettings();
    let weather = null;
    const cityInput = typeof body.city === 'string' ? body.city.trim() : '';
    if (cityInput) {
      patch.city = cityInput;
      const weatherMod = radioEngine.getWeatherModule();
      if (
        cityInput === curSettings.city &&
        curSettings.lat !== null &&
        curSettings.lon !== null
      ) {
        patch.lat = curSettings.lat;
        patch.lon = curSettings.lon;
        weather =
          radioEngine.getCachedWeather(curSettings) ||
          (await radioEngine.fetchWeatherSafe(curSettings, { timeoutMs: 3500 }));
      } else {
        // Clear stale coordinates whenever city changes before geocoding
        patch.lat = null;
        patch.lon = null;
        if (weatherMod && typeof weatherMod.geocodeCity === 'function') {
          try {
            const loc = await weatherMod.geocodeCity(cityInput);
            if (loc) {
              patch.city = loc.city || cityInput;
              patch.lat = loc.lat;
              patch.lon = loc.lon;
              weather = await weatherMod
                .getWeather({
                  city: patch.city,
                  lat: loc.lat,
                  lon: loc.lon,
                  forceRefresh: true,
                })
                .catch(() => null);
            }
          } catch {
            // Allow onboarding to succeed even if weather geocode fails offline
          }
        }
      }
    }

    const settings = state.updateSettings(patch);
    if (weather) {
      radioEngine.setCachedWeather(weather, settings);
      radioEngine.emitEvent('weather-update', weather);
    } else if (settings.city) {
      weather = radioEngine.getCachedWeather(settings);
    }

    radioEngine.invalidatePrewarm();
    radioEngine.schedulePrewarm(1500);

    const activeHost = radioEngine.getActiveHost(settings);
    res.json({
      settings,
      weather,
      activeHost: hosts.toPublicHost(activeHost),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/taste', (req, res) => {
  const taste = String(req.body?.taste || '');
  state.setTaste(taste);
  radioEngine.invalidatePrewarm();
  res.json({ ok: true, taste });
});

app.post('/api/routines', (req, res) => {
  const routines = String(req.body?.routines || '');
  state.setRoutines(routines);
  res.json({ ok: true, routines });
});

app.post('/api/mood-rules', (req, res) => {
  const moodRules = String(req.body?.moodRules || '');
  state.setMoodRules(moodRules);
  res.json({ ok: true, moodRules });
});

// --- NetEase QR Login ---
app.get('/api/auth/qr/create', async (req, res) => {
  try {
    const data = await netease.createQrLogin();
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/auth/qr/check', async (req, res) => {
  try {
    const key = String(req.query.key || '');
    if (!key) return res.status(400).json({ error: '缺少 key' });
    const data = await netease.checkQrLogin(key);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/auth/logout', (req, res) => {
  state.clearAuth();
  res.json({ ok: true });
});

// --- NetEase Library Sync & Deep Distillation ---
app.post('/api/library/sync', async (req, res) => {
  try {
    const result = await netease.syncUserLibrary();
    const songs = state.getSongs();
    const playlists = state.getPlaylists();
    const user = result.user || state.getUser();
    const trackTags = getTrackTagsSafe();
    const prevSaved = typeof state.getStations === 'function' ? state.getStations() : null;
    const hasFinalizedStations = Boolean(
      prevSaved &&
        !prevSaved.isProvisional &&
        Array.isArray(prevSaved.stations) &&
        prevSaved.stations.length === 7
    );
    const { pool } = stations.getDistillationPool(songs, playlists, user);
    const tagsMap = trackTags?.tracks || {};
    const untaggedCuratedCount = pool.filter((s) => s && s.id != null && !tagsMap[String(s.id)]).length;

    let stationsData;
    if (hasFinalizedStations) {
      // P0 fix: never clobber existing finalized LLM station names via callModel: null on sync!
      stationsData = prevSaved;
    } else {
      stationsData = await stations.distillLikedStations({
        songs,
        playlists,
        trackTags,
        user,
        callModel: null,
        stateApi: state,
        emitEvent: radioEngine.emitEvent,
      });
    }
    if (!hasFinalizedStations || untaggedCuratedCount > 0) {
      triggerEnrichmentAndDistillation({ allowIdle: true });
    }
    triggerAccountSignalsRefresh({ force: true, allowIdle: true });
    radioEngine.invalidatePrewarm();
    res.json({
      ...result,
      stations: stationsData.stations,
      stationsPreserved: hasFinalizedStations,
      enrichStatus: getEnrichStatusSafe(),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/library/distill', async (req, res) => {
  try {
    let songs = state.getSongs();
    let playlists = state.getPlaylists();
    let user = state.getUser();
    if (!songs.length) {
      const synced = await netease.syncUserLibrary();
      songs = state.getSongs();
      playlists = state.getPlaylists();
      user = synced.user || state.getUser();
    }
    const trackTags = getTrackTagsSafe();
    const signalsForDistill = accountSignals.formatSignalsForDistill(
      accountSignals.getCachedSignals({ stateApi: state })
    );
    const result = await distill.distillDeepTaste({
      user,
      playlists,
      songs,
      trackTags,
      callAgy: brain.callAgy,
      likedOnly: true,
      accountSignals: signalsForDistill,
    });
    if (result.taste) state.setTaste(result.taste);
    if (result.routines) state.setRoutines(result.routines);
    if (result.moodRules) state.setMoodRules(result.moodRules);
    const stationsData = await stations.distillLikedStations({
      songs,
      playlists,
      trackTags,
      user,
      callModel: brain.callAgy,
      stateApi: state,
      emitEvent: radioEngine.emitEvent,
    });
    radioEngine.invalidatePrewarm();
    res.json({
      taste: result.taste,
      routines: result.routines,
      moodRules: result.moodRules,
      stations: stationsData.stations,
      profile: result.profile,
      songCount: songs.length,
      playlistCount: playlists.length,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/music/search', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    if (!q) return res.json({ songs: [] });
    const songs = await netease.searchSongs(q, 10);
    res.json({ songs });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/music/url/:id', async (req, res) => {
  try {
    const data = await netease.getSongUrl(req.params.id);
    const localSong =
      typeof state.findSongById === 'function'
        ? state.findSongById(req.params.id)
        : state.getSongs().find((s) => String(s.id) === String(req.params.id));
    if (!data.url || netease.isTrialOrUnavailable(data, localSong)) {
      const audioCache = radioEngine.getAudioCacheModule();
      if (audioCache && typeof audioCache.markUnplayable === 'function') {
        audioCache.markUnplayable(req.params.id, data.url ? 'vip_trial' : 'no_url');
      }
      return res.status(404).json({
        error: data.url
          ? '该曲目仅为 VIP 30 秒试听片段，已自动跳过'
          : '该曲目暂无法获取播放链接（可能需要网易云黑胶会员或版权受限）',
        isTrial: Boolean(data.url),
      });
    }
    res.json({ ...data, streamUrl: `/api/music/stream/${req.params.id}` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/music/lyric/:id', async (req, res) => {
  try {
    if (isPublicListenerCtx(req) && !isTrackAllowedForPublicListener(req.params.id)) {
      return res.status(403).json({
        error: '公网听众仅可获取当前直播或队列曲目的歌词',
        code: 'TRACK_NOT_IN_LIVE_QUEUE',
      });
    }
    const data = await netease.getSongLyric(req.params.id);
    if (data && data.transientError) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(503).json({
        id: data.id ?? req.params.id,
        instrumental: false,
        hasTranslation: false,
        lines: [],
        transientError: true,
        error: data.error || '歌词服务暂时不可用，请稍后重试',
        ...(data.code !== undefined ? { code: data.code } : {}),
      });
    }
    res.json(data);
  } catch (err) {
    res.setHeader('Cache-Control', 'no-store');
    const parsedId = state.toFiniteOrNull(req.params.id);
    const id = parsedId !== null ? parsedId : req.params.id;
    res.status(503).json({
      id,
      instrumental: false,
      hasTranslation: false,
      lines: [],
      transientError: true,
      error: err?.message || '歌词服务暂时不可用，请稍后重试',
    });
  }
});

app.post('/api/music/preload', (req, res) => {
  const tracks = Array.isArray(req.body?.tracks) ? req.body.tracks : [];
  triggerPreloadSafe(tracks);
  res.json({ ok: true, queued: tracks.length });
});

// Local SSD audio cache FIRST (with full HTTP 206 Range), falling back cleanly to NetEase proxy stream
app.get('/api/music/stream/:id', async (req, res) => {
  try {
    const trackId = req.params.id;
    if (isPublicListenerCtx(req) && !isTrackAllowedForPublicListener(trackId)) {
      return res.status(403).json({
        error: '公网听众仅可收听当前直播或队列中的曲目',
        code: 'TRACK_NOT_IN_LIVE_QUEUE',
      });
    }
    protectActiveAudioCacheTrack(trackId);
    const audioCache = radioEngine.getAudioCacheModule();
    if (audioCache && typeof audioCache.getCachedFile === 'function') {
      const cachedPath = audioCache.getCachedFile(trackId);
      if (cachedPath && fs.existsSync(cachedPath)) {
        try {
          return serveLocalAudioWithRange(req, res, cachedPath);
        } catch (err) {
          if (err?.code !== 'ENOENT') throw err;
          // File was evicted between existsSync and statSync; fall through cleanly to NetEase proxy
        }
      }
      // Cache miss: warm into local SSD cache in background
      if (typeof audioCache.preloadTrack === 'function') {
        const numericId = state.toFiniteOrNull(trackId);
        const localSong =
          typeof state.findSongById === 'function'
            ? state.findSongById(trackId)
            : state.getSongs().find((s) => String(s.id) === String(trackId));
        Promise.resolve(
          audioCache.preloadTrack(
            localSong || { id: numericId !== null ? numericId : trackId }
          )
        ).catch(() => {});
      }
    }

    let data = await netease.getSongUrl(trackId);
    if (res.destroyed || res.writableEnded) return;
    const localSongForStream =
      typeof state.findSongById === 'function'
        ? state.findSongById(trackId)
        : state.getSongs().find((s) => String(s.id) === String(trackId));
    if (!data.url || netease.isTrialOrUnavailable(data, localSongForStream)) {
      return res.status(404).send('Track unavailable or trial only');
    }

    const headers = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
    };
    if (req.headers.range) headers.Range = req.headers.range;

    const controller = new AbortController();
    const connectTimeout = setTimeout(() => controller.abort(), 20000);
    if (typeof connectTimeout.unref === 'function') connectTimeout.unref();
    let idleTimeout = null;
    const clearIdleTimeout = () => {
      if (idleTimeout) {
        clearTimeout(idleTimeout);
        idleTimeout = null;
      }
    };
    const onResClose = () => {
      clearTimeout(connectTimeout);
      clearIdleTimeout();
      if (!res.writableEnded) controller.abort();
    };
    res.once('close', onResClose);

    let upstream;
    try {
      upstream = await fetch(data.url, { headers, signal: controller.signal });
      if (upstream.status === 403 || upstream.status === 404) {
        try {
          await upstream.body?.cancel?.();
        } catch {}
        data = await netease.getSongUrl(trackId, true);
        if (res.destroyed || res.writableEnded) return;
        if (!data.url || netease.isTrialOrUnavailable(data, localSongForStream)) {
          return res.status(404).send('Track unavailable or trial only');
        }
        upstream = await fetch(data.url, { headers, signal: controller.signal });
      }
    } finally {
      clearTimeout(connectTimeout);
    }

    if (!upstream.ok && upstream.status !== 206) {
      try {
        await upstream.body?.cancel?.();
      } catch {}
      return res.status(upstream.status).send('Upstream audio error');
    }

    res.status(upstream.status);
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'audio/mpeg');
    res.setHeader('Accept-Ranges', 'bytes');
    if (access.isPublicModeEnabled()) {
      res.setHeader('Cache-Control', 'private, max-age=1800');
      res.setHeader('CDN-Cache-Control', 'no-store');
      res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store');
    } else {
      res.setHeader('Cache-Control', 'public, max-age=3600');
    }
    res.setHeader('X-ChrisFM-Cache', 'MISS');
    const len = upstream.headers.get('content-length');
    if (len) res.setHeader('Content-Length', len);
    const range = upstream.headers.get('content-range');
    if (range) res.setHeader('Content-Range', range);

    if (upstream.body) {
      const nodeStream = Readable.fromWeb(upstream.body);
      const resetIdleTimeout = () => {
        clearIdleTimeout();
        idleTimeout = setTimeout(() => {
          controller.abort();
          nodeStream.destroy(new Error('Upstream stream idle timeout'));
          if (!res.writableEnded) res.end();
        }, STREAM_IDLE_TIMEOUT_MS);
        if (typeof idleTimeout.unref === 'function') idleTimeout.unref();
      };
      resetIdleTimeout();
      nodeStream.on('data', resetIdleTimeout);
      nodeStream.on('end', clearIdleTimeout);
      nodeStream.on('error', () => {
        clearIdleTimeout();
        if (!res.writableEnded) res.end();
      });
      res.once('close', () => {
        clearIdleTimeout();
        if (!res.writableEnded) nodeStream.destroy();
      });
      nodeStream.pipe(res);
    } else {
      res.end();
    }
  } catch (err) {
    if (err?.name === 'AbortError') {
      if (!res.headersSent) res.status(504).send('Upstream audio timeout');
      return;
    }
    if (!res.headersSent) res.status(500).send(err.message);
  }
});

app.post('/api/music/played', (req, res) => {
  const beforeFeat = featureService.getActiveSnapshot();
  if (req.body?.id && req.body?.name) {
    state.recordPlay(req.body);
    radioEngine.setNowPlaying(req.body);
    protectActiveAudioCacheTrack(req.body.id);
    featureService.onTrackPlayed(req.body);
    if (activePlaylistSession && activePlaylistSession.active) {
      activePlaylistSession.playedIds.add(String(req.body.id));
    }
  }
  const afterFeat = featureService.getActiveSnapshot();
  const featureEnded =
    beforeFeat && !afterFeat
      ? {
          ended: true,
          featureId: beforeFeat.id,
          kind: beforeFeat.kind,
          title: beforeFeat.title,
          artist: beforeFeat.artist || '',
          reason: 'completed',
        }
      : null;
  res.json({
    ok: true,
    feature: afterFeat,
    ...(featureEnded ? { featureEnded } : {}),
    playlistSession: getPlaylistSessionSnapshot(),
  });
});

// --- One-Click Open the Station (Cold Open with Pre-Warm Fast Path) ---
app.post('/api/radio/start', async (req, res) => {
  const abortGuard = createRequestAbortGuard(req, res);
  try {
    const featureEnded = featureService.endActive('preempted');
    clearPlaylistSession('radio_start');
    const queueIds = Array.isArray(req.body?.queueIds) ? req.body.queueIds : [];
    const settings = state.getSettings();
    const time = brain.getTimeContext();

    const isQuiet = radioEngine.isQuietActive(settings);
    const prewarmedEntry = isQuiet
      ? null
      : radioEngine.consumePrewarmed({
          djLanguage: settings.djLanguage,
          pinnedHost: settings.pinnedHost,
          slotId: time.slotId,
        });

    let host;
    let weather;
    let ai;
    let tracks;
    let parts;
    let prewarmed = false;
    let coldStart = false;
    let discoveryMeta = null;

    if (prewarmedEntry) {
      prewarmed = true;
      host = prewarmedEntry.host;
      weather = prewarmedEntry.weather || radioEngine.getCachedWeather(settings);
      ai = prewarmedEntry.ai;
      tracks = prewarmedEntry.tracks;
      parts = prewarmedEntry.parts;
    } else {
      weather = await radioEngine.fetchWeatherSafe(settings, { timeoutMs: 4000 });
      const activeStationId = stations.isValidStationId(settings.activeStationId)
        ? settings.activeStationId
        : 'now';
      const allSongs = state.getSongs();
      const allPlays = state.getPlays();
      const trackTagsMap = getTrackTagsSafe().tracks || {};
      const isColdStart =
        allSongs.length > 0 &&
        Object.keys(trackTagsMap).length === 0 &&
        !state.getTaste() &&
        allPlays.length === 0 &&
        activeStationId !== 'fresh';

      if (isColdStart) {
        coldStart = true;
        host = radioEngine.selectNextHost(settings, time.slotId);
        const blocklist = getBlocklistSafe();
        const coldPicks = stations.pickColdStartTracks(allSongs, {
          playlists: state.getPlaylists(),
          count: 6,
          excludeIds: queueIds,
          blocklist,
          user: state.getUser(),
        });
        const rotationCtx = rotation.buildRotationContext({
          plays: allPlays,
          stats: state.getPlayStats(),
          queueIds,
          librarySize: allSongs.length,
        });
        const sel = await resolveTracksUnified({
          rawTracks: coldPicks,
          songs: allSongs,
          plays: allPlays,
          activeStationId,
          rotationCtx,
          discoveryMode: 'library_only',
          blocklist,
          targetCount: 4,
        });
        tracks = sel.tracks;
        discoveryMeta = sel.discovery;
        const firstTrack = tracks[0];
        const greeting = isQuiet
          ? ''
          : host.language === 'en'
            ? `Welcome to ${settings.radioName || 'ChrisFM'}, I'm ${host.name}. Starting right from your favorites with ${firstTrack?.name || 'a familiar track'}.`
            : `这里是 ${settings.radioName || 'ChrisFM'}，我是${host.name}。刚接通你的红心曲库，先从熟悉的${firstTrack?.name ? `《${firstTrack.name}》` : '旋律'}开播。`;
        ai = {
          segmentTitle: isQuiet ? '' : host.language === 'en' ? 'First Signal' : '初见频率',
          segmentType: isQuiet ? 'silence' : 'cold_open',
          parts: greeting ? [greeting] : [],
          say: greeting,
          reply: greeting,
          tracks,
        };
        parts = greeting && !abortGuard.isAborted()
          ? await tts.synthesizeParts(ai.parts, host.id, {
              ttsEnabled: settings.ttsEnabled,
              customSpeaker: settings.customSpeaker,
              signal: abortGuard.signal,
              shouldAbort: abortGuard.isAborted,
            })
          : [];
        if (abortGuard.isAborted()) return;
        triggerEnrichmentAndDistillation({ allowIdle: true });
        radioEngine.schedulePrewarm(8000);
      } else {
        const {
          songs,
          plays,
          rotationCtx,
          discoveryPool,
          candidateSet,
          stationId,
          station,
          blocklist,
        } = await prepareSelectionContext({
          activeStationId,
          queueIds,
          settings,
          weather,
        });

        // Spec B5: Zero-LLM deterministic selection + playability verification locks tracks[0..3] before narration
        const deterministicRaw = [
          ...(candidateSet.library || []),
          ...(candidateSet.discovery || []),
        ]
          .map((c) => c.track)
          .filter(Boolean)
          .slice(0, 8);

        const sel = await resolveTracksUnified({
          rawTracks: deterministicRaw,
          candidateSet,
          songs,
          plays,
          activeStationId: stationId,
          station,
          rotationCtx,
          discoveryMode: stationId === 'fresh' ? 'explore' : settings.discoveryMode || 'balanced',
          discoveryPool,
          blocklist,
          targetCount: 4,
        });
        tracks = sel.tracks;
        discoveryMeta = sel.discovery;

        if (abortGuard.isAborted()) return;

        const composed = await radioEngine.composeOpeningBroadcast({
          track: tracks[0] || null,
          weather,
          station,
          settings,
          time,
          priority: 'interactive',
        });
        if (abortGuard.isAborted()) return;
        host = composed.host || radioEngine.selectNextHost(settings, time.slotId);
        radioEngine.setLastHostId(host.id);
        ai = {
          segmentTitle: composed.segmentTitle || '',
          segmentType: composed.segmentType || 'cold_open',
          segueStyle: composed.segueStyle || 'intro',
          say: composed.say || '',
          reply: composed.say || '',
          parts: composed.parts.map((p) => p.text),
          tracks,
          assetSource: composed.assetSource,
        };
        parts = composed.parts;

        radioEngine.schedulePrewarm(12000);
      }
    }

    if (settings.persona !== host.id) {
      state.updateSettings({ persona: host.id });
    }

    const djMsg = {
      role: 'dj',
      kind: 'cold_open',
      segmentTitle: ai.segmentTitle || '',
      segmentType: ai.segmentType || 'cold_open',
      hostId: host.id,
      hostName: host.name,
      persona: host.id,
      text: ai.reply || ai.say || '',
      say: ai.say || ai.reply || '',
      parts,
      action: tracks.length ? 'play' : 'chat',
      tracks,
      ttsUrl: parts[0]?.ttsUrl || '',
      voice: parts[0]?.voice || host.label,
    };
    const hasPublicTracks = access.isPublicModeEnabled() && tracks.length > 0;
    const liveBroadcast = hasPublicTracks ? buildBroadcastFromDj(djMsg, host, parts) : null;
    const handedBroadcastToLive = Boolean(hasPublicTracks && liveBroadcast);

    const messages = state.appendMessage(djMsg);
    if (!handedBroadcastToLive) {
      radioEngine.recordPacingOutcome({
        spoke: Boolean(djMsg.say),
        segmentType: djMsg.segmentType,
        textLength: String(djMsg.say || '').length,
      });
      recordSpokenOutcome(djMsg, weather);
    }

    if (hasPublicTracks) {
      broadcast.defaultBroadcast.syncFromAdminAction({
        tracks,
        broadcast: liveBroadcast,
        replaceCurrent: true,
        preserveHotlines: true,
      });
    }

    let readyBridges = {};
    if (tracks.length) {
      triggerPreloadSafe(tracks.slice(0, 3));
      const prep = radioEngine.prepareBridgesForQueue({
        tracks,
        startIndex: 0,
        settings,
        weather,
      });
      readyBridges = await enrichBridgesWithFirstVocal(prep.ready || {});
    }

    res.json({
      dj: djMsg,
      tracks,
      host: hosts.toPublicHost(host),
      weather,
      messages,
      readyBridges,
      prewarmed,
      ...(coldStart ? { coldStart: true } : {}),
      ...(discoveryMeta ? { discovery: discoveryMeta } : {}),
      ...(featureEnded.ended ? { featureEnded } : {}),
      ...(access.isPublicModeEnabled() ? { live: getLiveSnapshotSafe(false) } : {}),
    });
  } catch (err) {
    if (!res.headersSent && !abortGuard.isAborted()) {
      res.status(500).json({ error: err.message });
    }
  } finally {
    abortGuard.cleanup();
  }
});

// --- Background Bridge Pre-Synthesis Trigger ---
app.post('/api/radio/bridges', async (req, res) => {
  try {
    const tracks = Array.isArray(req.body?.tracks) ? req.body.tracks : [];
    const rawStartIdx = state.toFiniteOrNull(req.body?.startIndex);
    const startIndex = rawStartIdx !== null && rawStartIdx >= 0 ? Math.floor(rawStartIdx) : 0;
    const settings = state.getSettings();
    const weather = radioEngine.getCachedWeather(settings);
    const result = radioEngine.prepareBridgesForQueue({
      tracks,
      startIndex,
      settings,
      weather,
    });
    const enrichedReady = await enrichBridgesWithFirstVocal(result.ready || {});
    res.json({
      ok: true,
      ready: enrichedReady,
      bridges: enrichedReady,
      pending: result.pending,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Record Aired Pre-Synthesized Bridge (Syncs Server Pacing & Message History) ---
app.post('/api/radio/bridge-aired', (req, res) => {
  try {
    const body = req.body || {};
    const key = String(body.key || (body.prevId && body.nextId ? `${body.prevId}->${body.nextId}` : '')).trim();
    const say = String(body.say || body.text || '').trim();
    const parts = Array.isArray(body.parts) ? body.parts : [];
    const isSilent =
      Boolean(body.silent) ||
      body.segmentType === 'silence' ||
      (!say && !parts.length);

    if (isSilent) {
      const pacing = radioEngine.recordPacingOutcome({
        spoke: false,
        segmentType: 'silence',
        textLength: 0,
      });
      return res.json({
        ok: true,
        pacing,
        messages: state.getMessages(),
      });
    }

    const settings = state.getSettings();
    const host = hosts.getHost(body.hostId || settings.persona);
    const activeLang = hosts.normalizeLanguage(settings.djLanguage);
    const pinnedId = hosts.mapLegacyPersona(settings.pinnedHost);
    const hostAllowed = host.language === activeLang && (!pinnedId || host.id === pinnedId);
    if (hostAllowed) {
      radioEngine.setLastHostId(host.id);
      if (settings.persona !== host.id) {
        state.updateSettings({ persona: host.id });
      }
    }

    const segmentType = body.segmentType || 'bridge';
    const spokenText = say || parts.map((p) => p?.text || '').filter(Boolean).join(' ');
    const pacing = radioEngine.recordPacingOutcome({
      spoke: true,
      segmentType,
      textLength: spokenText.length,
    });
    recordSpokenOutcome(
      { say: spokenText, segmentType, segmentTitle: String(body.segmentTitle || '').trim() },
      radioEngine.getCachedWeather(settings)
    );

    const now = Date.now();
    const prevLoggedAt = key ? recentAiredBridgeKeys.get(key) || 0 : 0;
    let messages = state.getMessages();
    if (!key || now - prevLoggedAt > 60000) {
      if (key) {
        recentAiredBridgeKeys.set(key, now);
        if (recentAiredBridgeKeys.size > 100) {
          const oldest = recentAiredBridgeKeys.keys().next().value;
          recentAiredBridgeKeys.delete(oldest);
        }
      }
      messages = state.appendMessage({
        role: 'dj',
        kind: 'outro_bridge',
        bridgeKey: key,
        segmentType,
        segmentTitle: String(body.segmentTitle || '').trim(),
        hostId: host.id,
        hostName: host.name,
        persona: host.id,
        text: spokenText,
        say: spokenText,
        parts,
        tracks: [],
        ttsUrl: body.ttsUrl || parts[0]?.ttsUrl || '',
        voice: body.voice || host.label,
      });
    }

    res.json({
      ok: true,
      pacing,
      host: hosts.toPublicHost(host),
      messages,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- 1D 7-Station Mechanical FM Tuner Retune (Replaces Retired 2D Mood Pad) ---
app.post('/api/radio/tune-station', async (req, res) => {
  const abortGuard = createRequestAbortGuard(req, res);
  let myTuneController = null;
  let onReqGuardAbort = null;
  try {
    const rawStationId = String(req.body?.stationId || '').trim();
    if (!stations.isValidStationId(rawStationId)) {
      return res.status(400).json({
        error: `无效频点 ID: ${rawStationId || '(empty)'}`,
        validStationIds: stations.ALL_STATION_IDS,
      });
    }

    const clientSeq = state.toFiniteOrNull(req.body?.seq);

    tuneStationSeq += 1;
    const mySeq = tuneStationSeq;
    if (activeTuneAbortController) {
      try {
        activeTuneAbortController.abort();
      } catch {
        // ignore abort errors
      }
    }
    myTuneController = new AbortController();
    activeTuneAbortController = myTuneController;
    onReqGuardAbort = () => myTuneController.abort();
    abortGuard.signal.addEventListener('abort', onReqGuardAbort, { once: true });
    const isStaleOrAborted = () => mySeq !== tuneStationSeq || abortGuard.isAborted();
    const replyStaleIfNeeded = () => {
      if (!isStaleOrAborted()) return false;
      if (!res.headersSent && !abortGuard.isAborted()) {
        res.json({
          stale: true,
          ignored: true,
          seq: mySeq,
          ...(clientSeq !== null ? { clientSeq } : {}),
          activeStationId: state.getSettings().activeStationId || 'now',
        });
      }
      return true;
    };
    const mode = req.body?.mode === 'now' ? 'now' : 'next';
    const queueIds = Array.isArray(req.body?.queueIds) ? req.body.queueIds : [];
    const nowPlaying = req.body?.nowPlaying || radioEngine.getNowPlaying();

    const featureEnded = featureService.endActive('preempted');
    clearPlaylistSession('tune_station');
    radioEngine.recordManualTune();

    const settings = state.updateSettings({ activeStationId: rawStationId });
    radioEngine.invalidatePrewarm();

    const time = brain.getTimeContext();
    const host = radioEngine.selectNextHost(settings, time.slotId);
    const weather = await radioEngine.fetchWeatherSafe(settings, { timeoutMs: 3500 });
    if (replyStaleIfNeeded()) return;

    const {
      songs,
      plays,
      rotationCtx,
      discoveryPool,
      candidateSet,
      stationId,
      station,
      stationsData,
      blocklist,
    } = await prepareSelectionContext({
      activeStationId: rawStationId,
      queueIds,
      settings,
      weather,
    });
    if (replyStaleIfNeeded()) return;

    const ai = await brain.retuneByMood({
      host,
      weather,
      station,
      taste: state.getTaste(),
      routines: state.getRoutines(),
      moodRules: state.getMoodRules(),
      songs,
      settings,
      recentPlays: plays,
      recentMessages: state.getMessages(),
      nowPlaying,
      candidateText: candidateSet.text,
      discoveryPool,
      shortTermContext: radioEngine.getShortTermContext(weather, settings),
    });
    if (replyStaleIfNeeded()) return;

    const sel = await resolveTracksUnified({
      rawTracks: ai.tracks || [],
      candidateSet,
      songs,
      plays,
      activeStationId: stationId,
      station,
      rotationCtx,
      discoveryMode: settings.discoveryMode || 'balanced',
      discoveryPool,
      blocklist,
      targetCount: 4,
    });
    if (replyStaleIfNeeded()) return;
    const tracks = sel.tracks;

    const parts =
      ai.segmentType === 'silence' || !String(ai.say || '').trim()
        ? []
        : await tts.synthesizeParts(ai.parts && ai.parts.length ? ai.parts : ai.say, host.id, {
            ttsEnabled: settings.ttsEnabled,
            customSpeaker: settings.customSpeaker,
            signal: myTuneController.signal,
            shouldAbort: isStaleOrAborted,
          });

    // Sequence guard: discard stale async completion without overwriting newer station state
    if (replyStaleIfNeeded()) return;

    if (settings.persona !== host.id) {
      state.updateSettings({ persona: host.id });
    }

    const djMsg = {
      role: 'dj',
      kind: 'station_tune',
      segmentTitle: ai.segmentTitle || `${station.freq} ${station.name}`,
      segmentType: ai.segmentType || 'bridge',
      segueStyle: ai.segueStyle || 'intro',
      hostId: host.id,
      hostName: host.name,
      persona: host.id,
      text: ai.say || '',
      say: ai.say || '',
      parts,
      action: tracks.length ? 'play' : 'chat',
      tracks,
      ttsUrl: parts[0]?.ttsUrl || '',
      voice: parts[0]?.voice || host.label,
      stationId,
    };

    let messages = state.getMessages();
    let pendingBridge = null;
    const hasPublicTracks = access.isPublicModeEnabled() && tracks.length > 0;
    const liveBroadcast = hasPublicTracks ? buildBroadcastFromDj(djMsg, host, parts) : null;
    const handedBroadcastToLive = Boolean(hasPublicTracks && liveBroadcast);

    if (mode === 'next') {
      const prevId =
        nowPlaying?.id ||
        (access.isPublicModeEnabled() ? broadcast.defaultBroadcast.currentTrack?.id : null) ||
        'current';
      const nextId = tracks[0]?.id || 'next';
      const key = `${prevId}->${nextId}`;
      pendingBridge = {
        key,
        prevId,
        nextId,
        hostId: host.id,
        hostName: host.name,
        segmentType: djMsg.segmentType,
        segmentTitle: djMsg.segmentTitle,
        segueStyle: djMsg.segueStyle,
        kind: 'station_tune',
        stationId,
        parts,
        say: djMsg.say,
        ttsUrl: djMsg.ttsUrl,
        voice: djMsg.voice,
        createdAt: Date.now(),
      };
      radioEngine.storeBridge(key, pendingBridge);
    } else {
      messages = state.appendMessage(djMsg);
      if (!handedBroadcastToLive) {
        radioEngine.recordPacingOutcome({
          spoke: Boolean(djMsg.say),
          segmentType: djMsg.segmentType,
          textLength: String(djMsg.say || '').length,
        });
        recordSpokenOutcome(djMsg, weather);
      }
    }

    if (hasPublicTracks) {
      const broadcastPayload = liveBroadcast
        ? { ...liveBroadcast, skipAppendMessage: mode !== 'next' }
        : null;
      broadcast.defaultBroadcast.syncFromAdminAction({
        tracks,
        broadcast: broadcastPayload,
        replaceCurrent: mode === 'now' || mode === 'immediate',
        preserveHotlines: true,
      });
    }

    let readyBridges = {};
    if (tracks.length) {
      triggerPreloadSafe(tracks.slice(0, 3));
      const prep = radioEngine.prepareBridgesForQueue({
        tracks,
        startIndex: 0,
        settings,
        weather,
      });
      const rawReady = { ...(prep.ready || {}) };
      if (pendingBridge) {
        rawReady[pendingBridge.key] = pendingBridge;
      }
      readyBridges = await enrichBridgesWithFirstVocal(rawReady);
      if (mySeq !== tuneStationSeq) {
        return res.json(makeStaleResponse());
      }
      if (pendingBridge && readyBridges[pendingBridge.key]) {
        pendingBridge = readyBridges[pendingBridge.key];
      }
    }

    radioEngine.invalidatePrewarm();
    radioEngine.schedulePrewarm(4000);
    radioEngine.emitEvent(
      'station-tuned',
      {
        stationId,
        station,
        seq: mySeq,
        mode,
      },
      { adminOnly: true }
    );

    res.json({
      mode,
      seq: mySeq,
      ...(clientSeq !== null ? { clientSeq } : {}),
      stationId,
      station,
      stations: stationsData.stations,
      dj: djMsg,
      pendingBridge,
      tracks,
      discovery: sel.discovery,
      host: hosts.toPublicHost(host),
      weather,
      readyBridges,
      messages,
      ...(featureEnded.ended ? { featureEnded } : {}),
      ...(access.isPublicModeEnabled() ? { live: getLiveSnapshotSafe(false) } : {}),
    });
  } catch (err) {
    if (!res.headersSent && !abortGuard.isAborted()) {
      res.status(500).json({ error: err.message });
    }
  } finally {
    if (onReqGuardAbort) {
      abortGuard.signal.removeEventListener('abort', onReqGuardAbort);
    }
    if (myTuneController && activeTuneAbortController === myTuneController) {
      activeTuneAbortController = null;
    }
    abortGuard.cleanup();
  }
});

// --- Endless Queue Watermark Refill ---
app.post('/api/radio/refill', async (req, res) => {
  try {
    const currentQueue = Array.isArray(req.body?.currentQueue) ? req.body.currentQueue : [];
    const bodyQueueIds = Array.isArray(req.body?.queueIds) ? req.body.queueIds : [];
    const bodyAvoidIds = Array.isArray(req.body?.avoidIds) ? req.body.avoidIds : [];
    const allQueueIds = [
      ...bodyQueueIds,
      ...bodyAvoidIds,
      ...currentQueue.map((t) => t?.id).filter(Boolean),
    ];

    let settings = state.getSettings();
    const host = radioEngine.getActiveHost(settings);
    const weather = await radioEngine.fetchWeatherSafe(settings, { timeoutMs: 3000 });

    // Priority 1 (I7): If active theme_set, stay locked on themeAnchor
    const themeAnchor = featureService.getThemeAnchor();
    if (themeAnchor) {
      const refilled = await featureService.refillThemeSet({ queueIds: allQueueIds, count: 4 });
      if (refilled && refilled.tracks.length) {
        triggerPreloadSafe(refilled.tracks.slice(0, 3));
        const bridgeSeq = currentQueue.length
          ? [currentQueue[currentQueue.length - 1], ...refilled.tracks]
          : refilled.tracks;
        const prep = radioEngine.prepareBridgesForQueue({
          tracks: bridgeSeq,
          startIndex: 0,
          settings,
          weather,
        });
        const readyBridges = await enrichBridgesWithFirstVocal(prep.ready || {});
        return res.json({
          tracks: refilled.tracks,
          vibeNote: `主题专场延续：${themeAnchor.title}`,
          themeAnchor: refilled.themeAnchor,
          host: hosts.toPublicHost(host),
          readyBridges,
        });
      }
    }

    // Priority 2: Active on-demand playlist takeover lock (auto-exit seamlessly when exhausted)
    if (activePlaylistSession && activePlaylistSession.active) {
      const playlistName = activePlaylistSession.playlistName;
      const batch = await pullNextPlaylistBatch({ count: 4, excludeIds: allQueueIds });
      if (batch.exhausted) {
        clearPlaylistSession('exhausted');
      }
      if (batch.tracks.length) {
        let readyBridges = {};
        triggerPreloadSafe(batch.tracks.slice(0, 3));
        const bridgeSeq = currentQueue.length
          ? [currentQueue[currentQueue.length - 1], ...batch.tracks]
          : batch.tracks;
        const prep = radioEngine.prepareBridgesForQueue({
          tracks: bridgeSeq,
          startIndex: 0,
          settings,
          weather,
        });
        readyBridges = await enrichBridgesWithFirstVocal(prep.ready || {});
        return res.json({
          tracks: batch.tracks,
          vibeNote: `歌单延续：《${playlistName}》`,
          playlistSession: batch.exhausted ? null : batch.session,
          exhausted: batch.exhausted,
          host: hosts.toPublicHost(host),
          readyBridges,
        });
      }
      // Playlist yielded 0 playable tracks -> already cleared above, fall through to normal station refill!
    }

    // Priority 4 (I7): 1D linear auto-drift roaming across s1..s5
    let stationDrifted = null;
    const driftRes = autoDrift.defaultTracker.step({
      stationId: settings.activeStationId || 'now',
      enabled: settings.autoDriftEnabled !== false,
      featureActive: featureService.isFeatureActive(),
      lastManualTuneAt: radioEngine.getLastManualTuneAt(),
    });
    if (driftRes.drifted && driftRes.stationId) {
      settings = state.updateSettings({ activeStationId: driftRes.stationId });
      const stationsData = getEffectiveStations();
      const driftedStation = stations.findStationById(stationsData, driftRes.stationId);
      stationDrifted = {
        fromStationId: driftRes.fromStationId,
        stationId: driftRes.stationId,
        stepDelta: driftRes.stepDelta,
        station: driftedStation,
      };
      radioEngine.emitEvent('station-drifted', stationDrifted, { adminOnly: true });
    }

    const {
      songs,
      plays,
      rotationCtx,
      discoveryPool,
      candidateSet,
      stationId,
      station,
      blocklist,
    } = await prepareSelectionContext({
      activeStationId: settings.activeStationId || 'now',
      queueIds: allQueueIds,
      queueTracks: currentQueue,
      settings,
      weather,
    });

    const ai = await brain.generateRefill({
      currentQueue,
      recentPlays: plays,
      host,
      weather,
      station,
      taste: state.getTaste(),
      routines: state.getRoutines(),
      moodRules: state.getMoodRules(),
      settings,
      songs,
      candidateText: candidateSet.text,
      discoveryPool,
      shortTermContext: radioEngine.getShortTermContext(weather, settings),
    });

    const sel = await resolveTracksUnified({
      rawTracks: ai.tracks || [],
      candidateSet,
      songs,
      plays,
      activeStationId: stationId,
      station,
      rotationCtx,
      discoveryMode: settings.discoveryMode || 'balanced',
      discoveryPool,
      blocklist,
      targetCount: 4,
    });
    const tracks = sel.tracks;

    let readyBridges = {};
    if (tracks.length) {
      triggerPreloadSafe(tracks.slice(0, 3));
      const bridgeSeq = currentQueue.length
        ? [currentQueue[currentQueue.length - 1], ...tracks]
        : tracks;
      const prep = radioEngine.prepareBridgesForQueue({
        tracks: bridgeSeq,
        startIndex: 0,
        settings,
        weather,
      });
      readyBridges = await enrichBridgesWithFirstVocal(prep.ready || {});
    }

    res.json({
      tracks,
      discovery: sel.discovery,
      vibeNote: ai.vibeNote || '',
      stationId,
      stationDrifted,
      host: hosts.toPublicHost(host),
      readyBridges,
      playlistSession: getPlaylistSessionSnapshot(),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Mounted Modular Routers (Daily Plan v2 & Deep Features / Theme Sets) ---
app.post('/api/plan/switch-slot', (_req, _res, next) => {
  clearPlaylistSession('slot_switched');
  next();
});
app.use(
  createPlanRouter({
    planService,
    featureService,
    onSlotListen: () => clearPlaylistSession('slot_switched'),
  })
);
app.post('/api/feature/start', (_req, _res, next) => {
  clearPlaylistSession('feature_preempted');
  next();
});
app.use(createFeatureRouter({ planService }));

// --- AI DJ Auto Transition Between Tracks ---
app.post('/api/dj/transition', async (req, res) => {
  const abortGuard = createRequestAbortGuard(req, res);
  try {
    const prevTrack = req.body?.prevTrack || null;
    const nextTrack = req.body?.nextTrack || null;
    const needMoreTracks = Boolean(req.body?.needMoreTracks || !nextTrack);
    const settings = state.getSettings();
    const currentPacing = radioEngine.getPacingState();

    // Serve pre-synthesized bridge instantaneously if available and no extra tracks needed
    if (!needMoreTracks && prevTrack?.id && nextTrack?.id) {
      const isQuietNow = radioEngine.isQuietActive(settings);
      if (isQuietNow) {
        const quietHost = radioEngine.getActiveHost(settings);
        radioEngine.recordPacingOutcome({
          spoke: false,
          segmentType: 'silence',
          textLength: 0,
        });
        return res.json({
          transition: {
            segmentType: 'silence',
            segmentTitle: '',
            hostId: quietHost.id,
            hostName: quietHost.name,
            persona: quietHost.id,
            parts: [],
            say: '',
            ttsUrl: '',
            voice: '',
          },
          nextTracks: [],
          host: hosts.toPublicHost(quietHost),
          messages: state.getMessages(),
        });
      }
      const cachedBridge = radioEngine.getBridge(prevTrack.id, nextTrack.id);
      if (cachedBridge) {
        const host = hosts.getHost(cachedBridge.hostId);
        const activeLang = hosts.normalizeLanguage(settings.djLanguage);
        const pinnedId = hosts.mapLegacyPersona(settings.pinnedHost);
        const cachedHostValid =
          cachedBridge.kind === 'feature_chapter' ||
          (host.language === activeLang && (!pinnedId || host.id === pinnedId));
        if (!cachedHostValid) {
          radioEngine.deleteBridge(cachedBridge.key || `${prevTrack.id}->${nextTrack.id}`);
        } else {
          const cachedIsSilent = cachedBridge.segmentType === 'silence' || !cachedBridge.say;
          if (cachedIsSilent) {
            // Preserve intra-chapter silent feature bridges unconditionally; otherwise avoid chaining two daily silences
            if (cachedBridge.kind === 'feature_chapter' || currentPacing.consecutiveSilentTracks < 1) {
              radioEngine.recordPacingOutcome({
                spoke: false,
                segmentType: 'silence',
                textLength: 0,
              });
              return res.json({
                transition: {
                  segmentType: 'silence',
                  segmentTitle: '',
                  hostId: host.id,
                  hostName: host.name,
                  persona: host.id,
                  parts: [],
                  say: '',
                  ttsUrl: '',
                  voice: '',
                },
                nextTracks: [],
                host: hosts.toPublicHost(host),
                messages: state.getMessages(),
              });
            }
          } else {
            radioEngine.setLastHostId(host.id);
            if (settings.persona !== host.id) {
              state.updateSettings({ persona: host.id });
            }
            const djMsg = {
              role: 'dj',
              kind: 'transition',
              segmentType: cachedBridge.segmentType,
              segmentTitle: cachedBridge.segmentTitle,
              hostId: host.id,
              hostName: host.name,
              persona: host.id,
              text: cachedBridge.say,
              say: cachedBridge.say,
              parts: cachedBridge.parts || [],
              tracks: [],
              ttsUrl: cachedBridge.ttsUrl || cachedBridge.parts?.[0]?.ttsUrl || '',
              voice: cachedBridge.voice || host.label,
            };
            const messages = state.appendMessage(djMsg);
            radioEngine.recordPacingOutcome({
              spoke: true,
              segmentType: djMsg.segmentType,
              textLength: String(djMsg.say || '').length,
            });
            recordSpokenOutcome(djMsg, radioEngine.getCachedWeather(settings));
            return res.json({
              transition: djMsg,
              nextTracks: [],
              host: hosts.toPublicHost(host),
              messages,
            });
          }
        }
      }

      // Unified 80/20 modular bridge fallback on cache miss when no track refill is needed
      const weather = await radioEngine.fetchWeatherSafe(settings, { timeoutMs: 3500 });
      const activeStation = stations.findStationById(
        getEffectiveStations(),
        settings.activeStationId || 'now'
      );
      const generatedBridge = await radioEngine.generateAndStoreSingleBridge({
        prevTrack,
        nextTrack,
        settings,
        weather,
        station: activeStation,
        pacing: currentPacing,
        priority: 'interactive',
      });
      const host = hosts.getHost(generatedBridge?.hostId || radioEngine.getActiveHost(settings).id);
      const bridgeIsSilent =
        !generatedBridge ||
        generatedBridge.segmentType === 'silence' ||
        (!(generatedBridge.parts && generatedBridge.parts.length) && !String(generatedBridge.say || '').trim());
      if (bridgeIsSilent) {
        radioEngine.recordPacingOutcome({
          spoke: false,
          segmentType: 'silence',
          textLength: 0,
        });
        return res.json({
          transition: {
            segmentType: 'silence',
            segmentTitle: '',
            hostId: host.id,
            hostName: host.name,
            persona: host.id,
            parts: [],
            say: '',
            ttsUrl: '',
            voice: '',
          },
          nextTracks: [],
          host: hosts.toPublicHost(host),
          messages: state.getMessages(),
        });
      }

      radioEngine.setLastHostId(host.id);
      if (settings.persona !== host.id) {
        state.updateSettings({ persona: host.id });
      }
      const djMsg = {
        role: 'dj',
        kind: 'transition',
        segmentType: generatedBridge.segmentType || 'bridge',
        segmentTitle: generatedBridge.segmentTitle || '',
        segueStyle: generatedBridge.segueStyle || 'intro',
        assetSource: generatedBridge.assetSource || 'generated_track',
        hostId: host.id,
        hostName: host.name,
        persona: host.id,
        text: generatedBridge.say || '',
        say: generatedBridge.say || '',
        parts: generatedBridge.parts || [],
        tracks: [],
        ttsUrl: generatedBridge.ttsUrl || generatedBridge.parts?.[0]?.ttsUrl || '',
        voice: generatedBridge.voice || host.label,
      };
      const messages = state.appendMessage(djMsg);
      radioEngine.recordPacingOutcome({
        spoke: true,
        segmentType: djMsg.segmentType,
        textLength: String(djMsg.say || '').length,
      });
      recordSpokenOutcome(djMsg, weather);
      return res.json({
        transition: djMsg,
        nextTracks: [],
        host: hosts.toPublicHost(host),
        messages,
      });
    }

    const time = brain.getTimeContext();
    const host = radioEngine.selectNextHost(settings, time.slotId);
    const weather = await radioEngine.fetchWeatherSafe(settings, { timeoutMs: 3500 });
    const queueIds = Array.isArray(req.body?.queueIds) ? req.body.queueIds : [];
    const playlistLocked = Boolean(activePlaylistSession && activePlaylistSession.active);

    const {
      songs,
      plays,
      rotationCtx,
      discoveryPool,
      candidateSet,
      stationId,
      station,
      blocklist,
    } =
      needMoreTracks && !playlistLocked
        ? await prepareSelectionContext({
            activeStationId: settings.activeStationId || 'now',
            queueIds,
            settings,
            weather,
          })
        : {
            songs: state.getSongs(),
            plays: state.getPlays(),
            rotationCtx: null,
            discoveryPool: [],
            candidateSet: null,
            stationId: settings.activeStationId || 'now',
            station: stations.findStationById(getEffectiveStations(), settings.activeStationId || 'now'),
            blocklist: getBlocklistSafe(),
          };

    const ai = await brain.generateTransition({
      prevTrack,
      nextTrack,
      host,
      weather,
      station,
      taste: state.getTaste(),
      routines: state.getRoutines(),
      moodRules: state.getMoodRules(),
      songs,
      settings,
      recentPlays: plays,
      recentMessages: state.getMessages(),
      needMoreTracks: needMoreTracks && !playlistLocked,
      pacing: currentPacing,
      candidateText: candidateSet?.text || '',
      discoveryPool,
      shortTermContext: radioEngine.getShortTermContext(weather, settings),
    });

    let nextTracks = [];
    if (needMoreTracks) {
      if (playlistLocked) {
        const batch = await pullNextPlaylistBatch({ count: 3, excludeIds: queueIds });
        if (batch.exhausted) {
          clearPlaylistSession('exhausted');
        }
        nextTracks = batch.tracks;
        if (!nextTracks.length) {
          const fallbackCtx = await prepareSelectionContext({
            activeStationId: settings.activeStationId || 'now',
            queueIds,
            settings,
            weather,
          });
          const fallbackRaw = [
            ...(fallbackCtx.candidateSet.library || []),
            ...(fallbackCtx.candidateSet.discovery || []),
          ]
            .map((c) => c.track)
            .filter(Boolean)
            .slice(0, 6);
          nextTracks = (
            await resolveTracksUnified({
              rawTracks: fallbackRaw,
              candidateSet: fallbackCtx.candidateSet,
              songs: fallbackCtx.songs,
              plays: fallbackCtx.plays,
              activeStationId: fallbackCtx.stationId,
              station: fallbackCtx.station,
              rotationCtx: fallbackCtx.rotationCtx,
              discoveryMode: settings.discoveryMode || 'balanced',
              discoveryPool: fallbackCtx.discoveryPool,
              blocklist: fallbackCtx.blocklist,
              targetCount: 3,
            })
          ).tracks;
        }
      } else {
        nextTracks = (
          await resolveTracksUnified({
            rawTracks: ai.nextTracks || [],
            candidateSet,
            songs,
            plays,
            activeStationId: stationId,
            station,
            rotationCtx,
            discoveryMode: settings.discoveryMode || 'balanced',
            discoveryPool,
            blocklist,
            targetCount: 3,
          })
        ).tracks;
      }
    }

    if (ai.segmentType === 'silence' || !ai.say) {
      radioEngine.recordPacingOutcome({
        spoke: false,
        segmentType: 'silence',
        textLength: 0,
      });
      if (nextTracks.length) {
        triggerPreloadSafe(nextTracks.slice(0, 3));
        radioEngine.prepareBridgesForQueue({
          tracks: nextTracks,
          startIndex: 0,
          settings,
          weather,
        });
      }
      return res.json({
        transition: {
          segmentType: 'silence',
          segmentTitle: '',
          hostId: host.id,
          hostName: host.name,
          persona: host.id,
          parts: [],
          say: '',
          ttsUrl: '',
          voice: '',
        },
        nextTracks,
        ...(playlistLocked ? { playlistSession: getPlaylistSessionSnapshot() } : {}),
        host: hosts.toPublicHost(host),
        messages: state.getMessages(),
      });
    }

    if (abortGuard.isAborted()) return;

    const parts =
      ai.segmentType === 'silence' || !String(ai.say || '').trim()
        ? []
        : await tts.synthesizeParts(ai.parts && ai.parts.length ? ai.parts : ai.say, host.id, {
            ttsEnabled: settings.ttsEnabled,
            customSpeaker: settings.customSpeaker,
            signal: abortGuard.signal,
            shouldAbort: abortGuard.isAborted,
          });
    if (abortGuard.isAborted()) return;

    if (settings.persona !== host.id) {
      state.updateSettings({ persona: host.id });
    }

    const djMsg = {
      role: 'dj',
      kind: 'transition',
      segmentType: ai.segmentType || 'bridge',
      segmentTitle: ai.segmentTitle || '',
      hostId: host.id,
      hostName: host.name,
      persona: host.id,
      text: ai.say || '',
      say: ai.say || '',
      parts,
      tracks: nextTracks,
      ttsUrl: parts[0]?.ttsUrl || '',
      voice: parts[0]?.voice || host.label,
    };
    const messages = state.appendMessage(djMsg);
    radioEngine.recordPacingOutcome({
      spoke: true,
      segmentType: djMsg.segmentType,
      textLength: String(djMsg.say || '').length,
    });
    recordSpokenOutcome(djMsg, weather);

    if (nextTracks.length) {
      triggerPreloadSafe(nextTracks.slice(0, 3));
      radioEngine.prepareBridgesForQueue({
        tracks: nextTracks,
        startIndex: 0,
        settings,
        weather,
      });
    }

    res.json({
      transition: djMsg,
      nextTracks,
      ...(playlistLocked ? { playlistSession: getPlaylistSessionSnapshot() } : {}),
      host: hosts.toPublicHost(host),
      messages,
    });
  } catch (err) {
    if (!res.headersSent && !abortGuard.isAborted()) {
      res.status(500).json({ error: err.message });
    }
  } finally {
    abortGuard.cleanup();
  }
});

function getActionKeyForDedup(act) {
  if (!act || !act.type) return '';
  if (
    act.type === 'set_sleep_timer' ||
    act.type === 'play_playlist' ||
    act.type === 'set_talk_frequency' ||
    act.type === 'switch_host_lang'
  ) {
    return act.type;
  }
  if (act.type === 'ban_track') {
    return `ban_track:${act.trackId || cleanTrackTitleForFuzzy(act.name)}`;
  }
  if (act.type === 'ban_artist') {
    return `ban_artist:${memory.normalizeArtistName(act.artist)}`;
  }
  if (act.type === 'save_memory') {
    return `save_memory:${act.category}:${cleanTrackTitleForFuzzy(act.text)}`;
  }
  return JSON.stringify(act);
}

// --- AI DJ Chat & Zero-Latency Local Router + Phase 3 Composite Action Loop ---
app.post('/api/chat', async (req, res) => {
  const abortGuard = createRequestAbortGuard(req, res);
  try {
    const message = String(req.body?.message || '').trim();
    const nowPlaying = req.body?.nowPlaying || radioEngine.getNowPlaying() || null;
    if (!message) return res.status(400).json({ error: '请输入想对电台主播说的话' });

    if (nowPlaying && nowPlaying.name) {
      radioEngine.setNowPlaying(nowPlaying);
    }
    radioEngine.recordUserScene(message);

    const playlists = state.getPlaylists();
    const effStations = getEffectiveStations();
    const routed = router.route(message, {
      playlists,
      currentTrack: nowPlaying,
      songs: state.getSongs(),
      stations: effStations.stations || [],
    });
    if (router.isTransportCommand(routed)) {
      return res.json({
        control: routed,
        messages: state.getMessages(),
      });
    }

    const queueIds = Array.isArray(req.body?.queueIds) ? req.body.queueIds : [];
    const deterministicActions = Array.isArray(routed.actions) ? routed.actions : [];

    // Zero-latency chat station switch ("切回此刻", "换到微醺", "切到 108.0")
    if (routed.action === 'station_tune' && stations.isValidStationId(routed.stationId)) {
      const featureEnded = featureService.endActive('preempted');
      clearPlaylistSession('station_tune');
      radioEngine.recordManualTune();
      autoDrift.defaultTracker.notifyManualTune();
      clearAllPendingSpeech();
      const targetStationId = routed.stationId;
      let settings = state.updateSettings({ activeStationId: targetStationId });

      const companionActions = actions.validateActions(
        deterministicActions.filter((a) => a && a.type !== 'play_playlist'),
        { playlists, currentTrack: nowPlaying, userMessage: message, hosts: hosts.HOSTS }
      );
      const tuneLangAct = companionActions.find((a) => a.type === 'switch_host_lang');
      if (tuneLangAct) {
        const lang = hosts.normalizeLanguage(tuneLangAct.language);
        const pool = hosts.getHostsByLanguage(lang);
        const nextHostId = pool[0]?.id || 'hean';
        settings = state.updateSettings({
          djLanguage: lang,
          pinnedHost: '',
          persona: nextHostId,
        });
        radioEngine.setLastHostId(nextHostId);
      }
      const companionExec = companionActions.length
        ? await executeChatActions(companionActions, {
            nowPlaying,
            settings,
            langAlreadyApplied: Boolean(tuneLangAct),
          })
        : null;
      if (companionExec?.settingsChanged || tuneLangAct) {
        settings = companionExec?.settings || settings;
      }

      const time = brain.getTimeContext();
      const host = companionExec?.switchedHost || radioEngine.selectNextHost(settings, time.slotId);
      const weather = await radioEngine.fetchWeatherSafe(settings, { timeoutMs: 3500 });
      const {
        songs,
        plays,
        rotationCtx,
        discoveryPool,
        candidateSet,
        stationId,
        station,
        blocklist,
      } = await prepareSelectionContext({
        activeStationId: targetStationId,
        queueIds,
        settings,
        weather,
      });
      const ai = await brain.retuneByMood({
        host,
        weather,
        station,
        taste: state.getTaste(),
        routines: state.getRoutines(),
        moodRules: state.getMoodRules(),
        songs,
        settings,
        recentPlays: plays,
        recentMessages: state.getMessages(),
        nowPlaying,
        candidateText: candidateSet.text,
        discoveryPool,
        shortTermContext: radioEngine.getShortTermContext(weather, settings),
      });
      const sel = await resolveTracksUnified({
        rawTracks: ai.tracks || [],
        candidateSet,
        songs,
        plays,
        activeStationId: stationId,
        station,
        rotationCtx,
        discoveryMode: settings.discoveryMode || 'balanced',
        discoveryPool,
        blocklist,
        targetCount: 4,
      });
      const tracks = sel.tracks;
      if (abortGuard.isAborted()) return;
      const parts =
        ai.segmentType === 'silence' || !String(ai.say || '').trim()
          ? []
          : await tts.synthesizeParts(ai.parts && ai.parts.length ? ai.parts : ai.say, host.id, {
              ttsEnabled: settings.ttsEnabled,
              customSpeaker: settings.customSpeaker,
              signal: abortGuard.signal,
              shouldAbort: abortGuard.isAborted,
            });
      if (abortGuard.isAborted()) return;
      const djMsg = {
        role: 'dj',
        kind: 'retune',
        segmentType: ai.segmentType || (parts.length ? 'quick_touch' : 'silence'),
        segmentTitle: ai.segmentTitle || `${station.freq} ${station.name}`,
        hostId: host.id,
        hostName: host.name,
        persona: host.id,
        text: ai.say || '',
        say: ai.say || '',
        parts,
        action: tracks.length ? 'play' : 'chat',
        tracks,
        ...(companionExec?.executedActions?.length ? { actions: companionExec.executedActions } : {}),
        ttsUrl: parts[0]?.ttsUrl || '',
        voice: parts[0]?.voice || host.label,
      };
      const hasPublicTracks = access.isPublicModeEnabled() && tracks.length > 0;
      const liveBroadcast = hasPublicTracks ? buildBroadcastFromDj(djMsg, host, parts) : null;
      const handedBroadcastToLive = Boolean(hasPublicTracks && liveBroadcast);

      state.appendMessage({ role: 'user', text: message });
      const messages = state.appendMessage(djMsg);
      if (!handedBroadcastToLive) {
        recordSpokenOutcome(djMsg, weather);
      }
      if (hasPublicTracks) {
        broadcast.defaultBroadcast.syncFromAdminAction({
          tracks,
          broadcast: liveBroadcast,
          replaceCurrent: true,
          preserveHotlines: true,
        });
      }
      let readyBridges = {};
      if (tracks.length) {
        triggerPreloadSafe(tracks.slice(0, 3));
        const prep = radioEngine.prepareBridgesForQueue({
          tracks,
          startIndex: 0,
          settings,
          weather,
          station,
        });
        readyBridges = await enrichBridgesWithFirstVocal(prep.ready || {});
      }
      return res.json({
        dj: djMsg,
        tracks,
        host: hosts.toPublicHost(host),
        activeStationId: stationId,
        station,
        readyBridges,
        ...(featureEnded?.ended ? { featureEnded } : {}),
        ...(access.isPublicModeEnabled() ? { live: getLiveSnapshotSafe(false) } : {}),
        ...(companionExec && (companionExec.executedActions.length || companionExec.clientActions.length)
          ? {
              actions: companionExec.executedActions,
              actionResults: companionExec.actionResults,
              clientActions: companionExec.clientActions,
              ...(companionExec.sleepTimer ? { sleepTimer: companionExec.sleepTimer } : {}),
              ...(companionExec.blocklist ? { blocklist: companionExec.blocklist } : {}),
              ...(companionExec.settingsChanged || tuneLangAct ? { settings } : {}),
              ...(companionExec.memoryCount !== null ? { memoryCount: companionExec.memoryCount } : {}),
            }
          : {}),
        messages,
      });
    }

    // Zero-latency exit from active feature / theme_set (also clears any active playlist takeover)
    if (routed.action === 'feature_exit') {
      clearPlaylistSession('feature_exit');
      const exited = await featureService.exitFeature({ queueIds, planService });
      const settings = state.getSettings();
      const host = radioEngine.getActiveHost(settings);
      const say = '好，这一段专场先收尾，我们顺着余韵回到日常电台频段。';
      if (abortGuard.isAborted()) return;
      const parts = await tts.synthesizeParts(say, host.id, {
        ttsEnabled: settings.ttsEnabled,
        customSpeaker: settings.customSpeaker,
        signal: abortGuard.signal,
        shouldAbort: abortGuard.isAborted,
      });
      if (abortGuard.isAborted()) return;
      const djMsg = {
        role: 'dj',
        kind: 'feature_exit',
        segmentTitle: '回到日常频段',
        segmentType: 'quick_touch',
        hostId: host.id,
        hostName: host.name,
        persona: host.id,
        text: say,
        say,
        parts,
        action: exited.tracks.length ? 'play' : 'chat',
        tracks: exited.tracks,
        ttsUrl: parts[0]?.ttsUrl || '',
        voice: parts[0]?.voice || host.label,
      };
      state.appendMessage({ role: 'user', text: message });
      const messages = state.appendMessage(djMsg);
      if (access.isPublicModeEnabled() && Array.isArray(exited.tracks) && exited.tracks.length) {
        broadcast.defaultBroadcast.syncFromAdminAction({
          tracks: exited.tracks,
          broadcast: buildBroadcastFromDj(djMsg, host, parts),
          replaceCurrent: false,
          preserveHotlines: true,
        });
      }
      return res.json({
        dj: djMsg,
        host: hosts.toPublicHost(host),
        featureEnded: { ended: true, featureId: exited.featureId, reason: 'exited' },
        ...(access.isPublicModeEnabled() ? { live: getLiveSnapshotSafe(false) } : {}),
        messages,
      });
    }

    // Explicit artist / album feature or themed long set
    let preExecutedCompanion = null;
    let preExecutedCompanionActions = [];
    if (routed.action === 'feature') {
      clearPlaylistSession('feature_preempted');
      state.appendMessage({ role: 'user', text: message });
      // Execute companion actions (especially ban_track / ban_artist / sleep_timer) BEFORE building feature
      // so newly banned tracks/artists are immediately excluded from the feature set.
      const companionActions = actions.validateActions(
        deterministicActions.filter((a) => a.type !== 'play_playlist'),
        { playlists, currentTrack: nowPlaying, userMessage: message, hosts: hosts.HOSTS }
      );
      preExecutedCompanionActions = companionActions;
      preExecutedCompanion = companionActions.length
        ? await executeChatActions(companionActions, { nowPlaying, settings: state.getSettings() })
        : null;
      const allowMusicologyNetwork =
        typeof req.body?.allowMusicologyNetwork === 'boolean'
          ? req.body.allowMusicologyNetwork
          : process.env.NODE_ENV !== 'test' && process.env.CHRISFM_DISABLE_BACKGROUND !== '1';
      const featRes = await featureService.startFeature(
        { kind: routed.kind, query: routed.query, nowPlaying },
        { planService, allowMusicologyNetwork }
      );
      if (!featRes.notFound && !featRes.aborted && featRes.dj) {
        const enrichedFeatureBridges = await enrichBridgesWithFirstVocal(featRes.readyBridges || []);
        const hasPublicTracks = access.isPublicModeEnabled() && Array.isArray(featRes.tracks) && featRes.tracks.length > 0;
        const liveBroadcast = hasPublicTracks ? buildBroadcastFromDj(featRes.dj, featRes.host) : null;
        const handedBroadcastToLive = Boolean(hasPublicTracks && liveBroadcast);

        const messages = state.appendMessage(featRes.dj);
        if (!handedBroadcastToLive) {
          radioEngine.recordPacingOutcome({
            spoke: Boolean(featRes.dj.say),
            segmentType: featRes.dj.segmentType || 'cold_open',
            textLength: String(featRes.dj.say || '').length,
          });
          recordSpokenOutcome(featRes.dj, radioEngine.getCachedWeather());
        }
        if (hasPublicTracks) {
          broadcast.defaultBroadcast.syncFromAdminAction({
            tracks: featRes.tracks,
            broadcast: liveBroadcast,
            replaceCurrent: true,
            preserveHotlines: true,
          });
        }
        return res.json({
          feature: featRes.feature,
          dj: featRes.dj,
          tracks: featRes.tracks,
          host: featRes.host,
          readyBridges: enrichedFeatureBridges,
          returnTracks: featRes.returnTracks || [],
          messages,
          ...(access.isPublicModeEnabled() ? { live: getLiveSnapshotSafe(false) } : {}),
          ...(preExecutedCompanion
            ? {
                actions: preExecutedCompanion.executedActions,
                clientActions: preExecutedCompanion.clientActions,
                ...(preExecutedCompanion.sleepTimer ? { sleepTimer: preExecutedCompanion.sleepTimer } : {}),
                ...(preExecutedCompanion.blocklist ? { blocklist: preExecutedCompanion.blocklist } : {}),
                ...(preExecutedCompanion.settingsChanged ? { settings: preExecutedCompanion.settings } : {}),
              }
            : {}),
        });
      }
      // If artist/album wasn't found, fall through to DJ chat so host explains gracefully
    }

    const preExecutedKeys = new Set(
      preExecutedCompanionActions.map(getActionKeyForDedup).filter(Boolean)
    );
    const validatedDetActions = actions
      .validateActions(deterministicActions, {
        playlists,
        currentTrack: nowPlaying,
        userMessage: message,
        hosts: hosts.HOSTS,
      })
      .filter((act) => {
        const key = getActionKeyForDedup(act);
        return !key || !preExecutedKeys.has(key);
      });

    let settings = state.getSettings();
    const langAct = validatedDetActions.find((a) => a.type === 'switch_host_lang');
    if (langAct) {
      const lang = hosts.normalizeLanguage(langAct.language);
      const pool = hosts.getHostsByLanguage(lang);
      const nextHostId = pool[0]?.id || 'hean';
      settings = state.updateSettings({
        djLanguage: lang,
        pinnedHost: '',
        persona: nextHostId,
      });
      radioEngine.setLastHostId(nextHostId);
      clearAllPendingSpeech();
    }

    const time = brain.getTimeContext();
    let host = radioEngine.selectNextHost(settings, time.slotId);
    const weather = await radioEngine.fetchWeatherSafe(settings, { timeoutMs: 3500 });

    if (routed.action !== 'feature') {
      state.appendMessage({ role: 'user', text: message });
    }

    const hasDeterministicPlaylist =
      validatedDetActions.some((a) => a.type === 'play_playlist') ||
      Boolean(preExecutedCompanion?.playlistTracks);
    const meaningfulRemaining = String(routed.remainingMessage || '')
      .replace(/^[了啊吧呢哦嘛呀啦，,。！!？?\s]+|[了啊吧呢哦嘛呀啦，,。！!？?\s]+$/g, '')
      .trim();
    const isPureControlOnly =
      (preExecutedCompanionActions.length > 0 || validatedDetActions.length > 0) && !meaningfulRemaining;

    // Execute deterministic actions FIRST so brain.chatWithDJ receives accurate execution outcomes
    const remainingDetExec = validatedDetActions.length
      ? await executeChatActions(validatedDetActions, {
          nowPlaying,
          settings,
          langAlreadyApplied: Boolean(langAct),
        })
      : null;

    const detExec =
      preExecutedCompanion && remainingDetExec
        ? {
            executedActions: [...preExecutedCompanion.executedActions, ...remainingDetExec.executedActions],
            skippedActions: [...preExecutedCompanion.skippedActions, ...remainingDetExec.skippedActions],
            actionResults: [...preExecutedCompanion.actionResults, ...remainingDetExec.actionResults],
            clientActions: [...preExecutedCompanion.clientActions, ...remainingDetExec.clientActions],
            settings: remainingDetExec.settingsChanged ? remainingDetExec.settings : preExecutedCompanion.settings,
            settingsChanged: preExecutedCompanion.settingsChanged || remainingDetExec.settingsChanged,
            switchedHost: remainingDetExec.switchedHost || preExecutedCompanion.switchedHost,
            blocklist: remainingDetExec.blocklist || preExecutedCompanion.blocklist,
            sleepTimer: remainingDetExec.sleepTimer || preExecutedCompanion.sleepTimer,
            memoryCount:
              remainingDetExec.memoryCount !== null ? remainingDetExec.memoryCount : preExecutedCompanion.memoryCount,
            playlistSession: remainingDetExec.playlistSession || preExecutedCompanion.playlistSession,
            playlistTracks: remainingDetExec.playlistTracks || preExecutedCompanion.playlistTracks,
            featureEnded: remainingDetExec.featureEnded?.ended
              ? remainingDetExec.featureEnded
              : preExecutedCompanion.featureEnded,
          }
        : preExecutedCompanion ||
          remainingDetExec || {
            executedActions: [],
            skippedActions: [],
            actionResults: [],
            clientActions: [],
            settings,
            settingsChanged: false,
            switchedHost: null,
            blocklist: null,
            sleepTimer: null,
            memoryCount: null,
            playlistSession: null,
            playlistTracks: null,
            featureEnded: { ended: false },
          };

    if (detExec.settingsChanged || langAct) {
      settings = detExec.settings;
    }
    if (detExec.switchedHost) {
      host = detExec.switchedHost;
    }

    // Mid-session tweak while inside a themed long set updates themeAnchor without exiting
    const activeTheme = featureService.getThemeAnchor();
    if (
      activeTheme &&
      routed.mode === 'music' &&
      !routed.suggestSeries &&
      routed.action !== 'feature' &&
      !hasDeterministicPlaylist &&
      !isPureControlOnly
    ) {
      const nudged = await featureService.nudgeThemeSet(message, { queueIds });
      if (nudged && nudged.tracks.length) {
        const effectiveNudgeBlocklist = getBlocklistSafe(detExec.blocklist);
        const safeTracks = memory.filterBlockedTracks(nudged.tracks, effectiveNudgeBlocklist);
        if (abortGuard.isAborted()) return;
        const parts = await tts.synthesizeParts(nudged.partsText || nudged.say, host.id, {
          ttsEnabled: settings.ttsEnabled,
          customSpeaker: settings.customSpeaker,
          signal: abortGuard.signal,
          shouldAbort: abortGuard.isAborted,
        });
        if (abortGuard.isAborted()) return;
        const djMsg = {
          role: 'dj',
          kind: 'theme_nudge',
          featureId: nudged.feature.id,
          segmentTitle: nudged.feature.title,
          segmentType: 'bridge',
          segueStyle: 'intro',
          hostId: host.id,
          hostName: host.name,
          persona: host.id,
          text: nudged.say,
          say: nudged.say,
          parts,
          action: 'play',
          tracks: safeTracks,
          ...(detExec.executedActions.length ? { actions: detExec.executedActions } : {}),
          ttsUrl: parts[0]?.ttsUrl || '',
          voice: parts[0]?.voice || host.label,
        };
        const hasPublicTracks = access.isPublicModeEnabled() && safeTracks.length > 0;
        const liveBroadcast = hasPublicTracks ? buildBroadcastFromDj(djMsg, host, parts) : null;
        const handedBroadcastToLive = Boolean(hasPublicTracks && liveBroadcast);
        const messages = state.appendMessage(djMsg);
        if (!handedBroadcastToLive) {
          recordSpokenOutcome(djMsg, weather);
        }
        if (hasPublicTracks) {
          broadcast.defaultBroadcast.syncFromAdminAction({
            tracks: safeTracks,
            broadcast: liveBroadcast,
            replaceCurrent: false,
            preserveHotlines: true,
          });
        }
        return res.json({
          feature: nudged.feature,
          dj: djMsg,
          tracks: safeTracks,
          host: hosts.toPublicHost(host),
          weather,
          messages,
          ...(access.isPublicModeEnabled() ? { live: getLiveSnapshotSafe(false) } : {}),
          ...(detExec.executedActions.length || detExec.clientActions.length
            ? {
                actions: detExec.executedActions,
                clientActions: detExec.clientActions,
                ...(detExec.sleepTimer ? { sleepTimer: detExec.sleepTimer } : {}),
                ...(detExec.blocklist ? { blocklist: detExec.blocklist } : {}),
                ...(detExec.settingsChanged || langAct ? { settings } : {}),
                ...(detExec.memoryCount !== null ? { memoryCount: detExec.memoryCount } : {}),
              }
            : {}),
        });
      }
    }

    let featureEnded = detExec.featureEnded?.ended ? detExec.featureEnded : { ended: false };

    const skipCandidateBuild =
      routed.mode === 'speech-only' ||
      routed.suggestSeries ||
      Boolean(detExec.playlistTracks) ||
      isPureControlOnly;

    const {
      songs,
      plays,
      rotationCtx,
      discoveryPool,
      candidateSet,
      stationId,
      station,
      blocklist: initialBlocklist,
    } = skipCandidateBuild
      ? {
          songs: state.getSongs(),
          plays: state.getPlays(),
          rotationCtx: null,
          discoveryPool: [],
          candidateSet: null,
          stationId: settings.activeStationId || 'now',
          station: stations.findStationById(getEffectiveStations(), settings.activeStationId || 'now'),
          blocklist: getBlocklistSafe(),
        }
      : await prepareSelectionContext({
          activeStationId: settings.activeStationId || 'now',
          queueIds,
          settings,
          weather,
          allowLongMix: Boolean(routed.allowLongMix),
        });

    const speechHostBeforeFallback = host;
    const allowChatActions = !isPublicListenerCtx(req);
    const isChatStubbed = Boolean(brain.chatWithDJ && brain.chatWithDJ.name !== 'chatWithDJ');
    const shouldUseHostAgent =
      !isChatStubbed &&
      typeof hostAgent.runHostTurn === 'function' &&
      !routed.suggestSeries &&
      !detExec.playlistTracks &&
      !isPureControlOnly;

    let ai;
    if (shouldUseHostAgent) {
      const audioCacheForAgent = radioEngine.getAudioCacheModule();
      const songByIdForQueue = queueIds.length ? new Map(songs.map((s) => [String(s?.id), s])) : null;
      const currentQueueForAgent = Array.isArray(req.body?.currentQueue)
        ? req.body.currentQueue
        : access.isPublicModeEnabled() && Array.isArray(broadcast.defaultBroadcast?.queue)
          ? broadcast.defaultBroadcast.queue
          : songByIdForQueue
            ? queueIds.map((id) => songByIdForQueue.get(String(id))).filter(Boolean)
            : [];
      ai = await hostAgent.runHostTurn({
        message,
        mode: routed.mode,
        nowPlaying,
        host,
        station,
        weather,
        settings,
        recentMessages: state.getMessages(),
        deterministicActions: allowChatActions ? detExec.actionResults : [],
        allowActions: allowChatActions,
        deps: {
          stateApi: state,
          songs,
          playlists,
          recentPlays: plays,
          trackTags: getTrackTagsSafe(),
          trackTagsMap: getTrackTagsSafe().tracks || {},
          blocklist: initialBlocklist,
          allowLongMix: Boolean(routed.allowLongMix),
          recordToNotebook: false,
          isPlayableFn: audioCacheForAgent?.isTrackPlayable,
          searchSongsFn: netease?.searchSongs,
          getMusicologyCardFn: musicology?.getMusicologyCard,
          getArtistPersonalHistoryFn: accountSignals?.getArtistPersonalHistory,
          currentQueue: currentQueueForAgent,
          factGuardFn: featureService?.factGuard,
          allowMusicologyNetwork:
            typeof req.body?.allowMusicologyNetwork === 'boolean'
              ? req.body.allowMusicologyNetwork
              : process.env.NODE_ENV !== 'test' && process.env.CHRISFM_DISABLE_BACKGROUND !== '1',
        },
      });
    } else {
      ai = await brain.chatWithDJ({
        message,
        host,
        weather,
        station,
        taste: state.getTaste(),
        routines: state.getRoutines(),
        moodRules: state.getMoodRules(),
        songs,
        playlists,
        settings,
        nowPlaying,
        recentMessages: state.getMessages(),
        recentPlays: plays,
        mode: routed.mode,
        suggestSeries: Boolean(routed.suggestSeries),
        themeAnchor: activeTheme,
        candidateText: candidateSet?.text || '',
        discoveryPool,
        deterministicActions: allowChatActions ? detExec.actionResults : [],
        actionResults: allowChatActions ? detExec.actionResults : [],
        allowActions: allowChatActions,
        shortTermContext: radioEngine.getShortTermContext(weather, settings),
      });
    }

    // Execute only genuinely NEW LLM-emitted fallback actions (never double-execute deterministic actions; strictly blocked for public listeners)
    const handledDetKeys = new Set(
      [...preExecutedCompanionActions, ...validatedDetActions]
        .map(getActionKeyForDedup)
        .filter(Boolean)
    );
    const llmValidatedActions = allowChatActions
      ? actions
          .validateActions(Array.isArray(ai.actions) ? ai.actions : [], {
            playlists,
            currentTrack: nowPlaying,
            userMessage: message,
            hosts: hosts.HOSTS,
          })
          .filter((act) => {
            const key = getActionKeyForDedup(act);
            return !key || !handledDetKeys.has(key);
          })
      : [];

    const fallbackExec = llmValidatedActions.length
      ? await executeChatActions(llmValidatedActions, {
          nowPlaying,
          settings,
          langAlreadyApplied: Boolean(langAct),
        })
      : {
          executedActions: [],
          skippedActions: [],
          actionResults: [],
          clientActions: [],
          settings,
          settingsChanged: false,
          switchedHost: null,
          blocklist: null,
          sleepTimer: null,
          memoryCount: null,
          playlistSession: null,
          playlistTracks: null,
          featureEnded: { ended: false },
        };

    const execRes = {
      executedActions: [...detExec.executedActions, ...fallbackExec.executedActions],
      skippedActions: [...detExec.skippedActions, ...fallbackExec.skippedActions],
      actionResults: [...detExec.actionResults, ...fallbackExec.actionResults],
      clientActions: [...detExec.clientActions, ...fallbackExec.clientActions],
      settings: fallbackExec.settingsChanged ? fallbackExec.settings : detExec.settings,
      settingsChanged: detExec.settingsChanged || fallbackExec.settingsChanged,
      switchedHost: fallbackExec.switchedHost || detExec.switchedHost,
      blocklist: fallbackExec.blocklist || detExec.blocklist,
      sleepTimer: fallbackExec.sleepTimer || detExec.sleepTimer,
      memoryCount: fallbackExec.memoryCount !== null ? fallbackExec.memoryCount : detExec.memoryCount,
      playlistSession: fallbackExec.playlistSession || detExec.playlistSession,
      playlistTracks: fallbackExec.playlistTracks || detExec.playlistTracks,
      featureEnded: fallbackExec.featureEnded?.ended ? fallbackExec.featureEnded : detExec.featureEnded,
    };

    if (execRes.settingsChanged || langAct) {
      settings = execRes.settings;
    }
    if (execRes.switchedHost) {
      host = execRes.switchedHost;
    }
    if (execRes.featureEnded?.ended) {
      featureEnded = execRes.featureEnded;
    }

    const effectiveBlocklist = execRes.blocklist ? getBlocklistSafe(execRes.blocklist) : initialBlocklist;
    let tracks = [];
    let discoveryMeta = null;
    if (execRes.playlistTracks) {
      tracks = execRes.playlistTracks;
    } else if (
      routed.mode !== 'speech-only' &&
      !routed.suggestSeries &&
      !isPureControlOnly &&
      ai.action === 'play' &&
      (ai.tracks || []).length
    ) {
      const agentTracks = Array.isArray(ai.tracks) ? ai.tracks : [];
      const agentLockedVerified =
        shouldUseHostAgent &&
        agentTracks.length > 0 &&
        agentTracks.every((t) => t && t.id !== undefined && t.id !== null && t.verified === true);
      if (agentLockedVerified) {
        tracks = memory
          .filterBlockedTracks(agentTracks, effectiveBlocklist)
          .map((t) => selection.normalizeOutputTrack(t, { isDiscovery: Boolean(t.isDiscovery) }));
      } else {
        const sel = await resolveTracksUnified({
          rawTracks: ai.tracks || [],
          candidateSet,
          songs,
          plays,
          activeStationId: stationId,
          station,
          rotationCtx,
          discoveryMode: settings.discoveryMode || 'balanced',
          discoveryPool,
          blocklist: effectiveBlocklist,
          targetCount: Math.max(3, Math.min(4, (ai.tracks || []).length)),
          explicitText: message,
          allowLongMix: Boolean(routed.allowLongMix),
        });
        tracks = sel.tracks;
        discoveryMeta = sel.discovery;
      }
      if (tracks.length > 0) {
        clearPlaylistSession('chat_music_preempted');
        if (routed.mode === 'music' && !routed.suggestSeries && !isPureControlOnly && !execRes.playlistTracks) {
          const preempted = featureService.endActive('preempted');
          if (preempted.ended) featureEnded = preempted;
          radioEngine.recordManualTune();
        }
      }
    }

    // If switch_host_lang came from LLM fallback after text was already generated in the old language,
    // keep the old language's TTS voice for THIS reply instead of feeding Chinese text to an English voice (or vice versa).
    const spokenInputForTts = ai.parts && ai.parts.length ? ai.parts : ai.say;
    const spokenSampleText = Array.isArray(spokenInputForTts)
      ? spokenInputForTts.join(' ')
      : String(spokenInputForTts || '');
    const detectedSpokenLang = detectSpokenTextLanguage(spokenSampleText);
    const ttsHost =
      fallbackExec.switchedHost &&
      detectedSpokenLang &&
      detectedSpokenLang !== host.language &&
      detectedSpokenLang === speechHostBeforeFallback.language
        ? speechHostBeforeFallback
        : host;

    if (abortGuard.isAborted()) return;

    const parts = await tts.synthesizeParts(spokenInputForTts, ttsHost.id, {
      ttsEnabled: settings.ttsEnabled,
      customSpeaker: settings.customSpeaker,
      signal: abortGuard.signal,
      shouldAbort: abortGuard.isAborted,
      delivery: radioEngine.buildDeliveryMeta({
        track: tracks[0] || nowPlaying,
        segmentType: ai.segmentType || (routed.mode === 'speech-only' ? 'quick_touch' : 'bridge'),
        slotId: time.slotId,
      }),
    });
    if (abortGuard.isAborted()) return;

    const activeLang = hosts.normalizeLanguage(settings.djLanguage);
    if (settings.persona !== host.id && host.language === activeLang) {
      settings = state.updateSettings({ persona: host.id });
    }

    const seriesOptions = Array.isArray(ai.seriesOptions) ? ai.seriesOptions : [];
    const djAction = execRes.playlistTracks
      ? 'play'
      : routed.mode === 'speech-only' || seriesOptions.length || isPureControlOnly
        ? 'chat'
        : ai.action || 'chat';
    const djMsg = {
      role: 'dj',
      segmentTitle: ai.segmentTitle || '',
      segmentType: ai.segmentType || (routed.mode === 'speech-only' ? 'quick_touch' : 'bridge'),
      hostId: host.id,
      hostName: host.name,
      persona: host.id,
      text: ai.reply || ai.say || '',
      say: ai.say || ai.reply || '',
      parts,
      action: djAction,
      tracks,
      seriesOptions,
      actions: execRes.executedActions,
      ttsUrl: parts[0]?.ttsUrl || '',
      voice: parts[0]?.voice || ttsHost.label,
    };
    const hasPublicTracks = access.isPublicModeEnabled() && tracks.length > 0;
    const liveBroadcast = hasPublicTracks ? buildBroadcastFromDj(djMsg, host, parts) : null;
    const handedBroadcastToLive = Boolean(hasPublicTracks && liveBroadcast);

    const messages = state.appendMessage(djMsg);
    if (!handedBroadcastToLive) {
      radioEngine.recordPacingOutcome({
        spoke: Boolean(djMsg.say),
        segmentType: djMsg.segmentType,
        textLength: String(djMsg.say || '').length,
      });
      recordSpokenOutcome(djMsg, weather);
    }

    if (hasPublicTracks) {
      broadcast.defaultBroadcast.syncFromAdminAction({
        tracks,
        broadcast: liveBroadcast,
        replaceCurrent: true,
        preserveHotlines: true,
        preserveUpcoming: !execRes.playlistTracks && tracks.length === 1,
      });
    }

    let readyBridges = {};
    if (tracks.length) {
      triggerPreloadSafe(tracks.slice(0, 3));
      const prep = radioEngine.prepareBridgesForQueue({
        tracks,
        startIndex: 0,
        settings,
        weather,
      });
      readyBridges = await enrichBridgesWithFirstVocal(prep.ready || {});
    }

    res.json({
      dj: djMsg,
      seriesOptions,
      host: hosts.toPublicHost(host),
      weather,
      readyBridges,
      messages,
      actions: execRes.executedActions,
      actionResults: execRes.actionResults,
      clientActions: execRes.clientActions,
      ...(access.isPublicModeEnabled() ? { live: getLiveSnapshotSafe(false) } : {}),
      ...(execRes.playlistSession
        ? { playlistSession: execRes.playlistSession, playlistTracks: execRes.playlistTracks }
        : {}),
      ...(execRes.settingsChanged || langAct ? { settings } : {}),
      ...(execRes.blocklist ? { blocklist: execRes.blocklist } : {}),
      ...(execRes.sleepTimer ? { sleepTimer: execRes.sleepTimer } : {}),
      ...(execRes.memoryCount !== null ? { memoryCount: execRes.memoryCount } : {}),
      ...(discoveryMeta ? { discovery: discoveryMeta } : {}),
      ...(featureEnded.ended ? { featureEnded } : {}),
    });
  } catch (err) {
    if (!res.headersSent && !abortGuard.isAborted()) {
      res.status(500).json({ error: err.message });
    }
  } finally {
    abortGuard.cleanup();
  }
});

app.post('/api/chat/clear', (req, res) => {
  state.clearMessages();
  radioEngine.resetPacingState();
  agentMemory.resetNotebook();
  res.json({ ok: true });
});

// --- TTS Audition Preview, Caller Hotline & Direct Speak ---
app.post('/api/tts/preview', async (req, res) => {
  const abortGuard = createRequestAbortGuard(req, res);
  try {
    const settings = state.getSettings();
    const targetId = req.body?.hostId || req.body?.persona || settings.pinnedHost || settings.persona;
    const customSpeaker =
      typeof req.body?.customSpeaker === 'string' ? req.body.customSpeaker.trim() : '';
    const host = hosts.getHost(targetId);

    const result = await tts.synthesize(host.sampleText, host.id, {
      customSpeaker,
      signal: abortGuard.signal,
      shouldAbort: abortGuard.isAborted,
    });
    if (abortGuard.isAborted()) return;
    if (!result) return res.status(400).json({ error: '语音合成未配置或 API Key 缺失' });

    res.json({
      url: result.url,
      voice: result.voice,
      persona: host.id,
      hostId: host.id,
      hostName: host.name,
      text: host.sampleText,
      cached: Boolean(result.cached),
    });
  } catch (err) {
    if (!res.headersSent && !abortGuard.isAborted()) {
      res.status(500).json({ error: err.message });
    }
  } finally {
    abortGuard.cleanup();
  }
});

app.post('/api/tts/caller', async (req, res) => {
  const abortGuard = createRequestAbortGuard(req, res);
  try {
    const text = String(req.body?.text || '').trim();
    if (!text) return res.status(400).json({ error: '文本为空' });
    const settings = state.getSettings();
    const lang = req.body?.djLanguage || settings.djLanguage || 'zh';
    const result = await tts.synthesizeCaller(text, lang, {
      signal: abortGuard.signal,
      shouldAbort: abortGuard.isAborted,
    });
    if (abortGuard.isAborted()) return;
    if (!result) return res.status(400).json({ error: '语音合成未配置或 API Key 缺失' });
    res.json({
      url: result.url,
      voice: result.voice,
      speaker: result.speaker,
      language: result.language,
      text: result.text,
      cached: Boolean(result.cached),
    });
  } catch (err) {
    if (!res.headersSent && !abortGuard.isAborted()) {
      res.status(500).json({ error: err.message });
    }
  } finally {
    abortGuard.cleanup();
  }
});

app.post('/api/tts/speak', async (req, res) => {
  const abortGuard = createRequestAbortGuard(req, res);
  try {
    const text = String(req.body?.text || '').trim();
    const settings = state.getSettings();
    const targetId = req.body?.hostId || req.body?.persona || settings.pinnedHost || settings.persona;
    const customSpeaker =
      req.body?.customSpeaker !== undefined
        ? String(req.body.customSpeaker || '').trim()
        : settings.customSpeaker;
    const result = await tts.synthesize(text, targetId, {
      customSpeaker,
      signal: abortGuard.signal,
      shouldAbort: abortGuard.isAborted,
    });
    if (abortGuard.isAborted()) return;
    if (!result) return res.status(400).json({ error: '语音合成未配置或文本为空' });
    res.json(result);
  } catch (err) {
    if (!res.headersSent && !abortGuard.isAborted()) {
      res.status(500).json({ error: err.message });
    }
  } finally {
    abortGuard.cleanup();
  }
});

function collectProtectedVoiceAssetFiles() {
  const files = [];
  const addSegment = (seg) => {
    if (!seg || typeof seg !== 'object') return;
    if (Array.isArray(seg.audioUrls)) {
      for (const u of seg.audioUrls) {
        if (u) files.push(u);
      }
    }
    if (Array.isArray(seg.parts)) {
      for (const p of seg.parts) {
        if (!p) continue;
        if (typeof p === 'string') {
          if (p.includes('/api/tts/assets/')) files.push(p);
        } else if (typeof p === 'object') {
          if (p.file) files.push(p.file);
          if (p.ttsUrl) files.push(p.ttsUrl);
        }
      }
    }
    if (seg.fullFallback) addSegment(seg.fullFallback);
  };

  const live = broadcast.defaultBroadcast;
  if (live) {
    addSegment(live.activeBroadcast);
    if (Array.isArray(live.queue)) {
      for (const item of live.queue) {
        if (!item) continue;
        addSegment(item.pendingIntro);
        addSegment(item.pendingOutro);
      }
    }
  }
  if (typeof radioEngine.getActiveBridgeAudioUrls === 'function') {
    for (const u of radioEngine.getActiveBridgeAudioUrls()) {
      if (u) files.push(u);
    }
  }
  if (typeof featureService.getActiveProtectedAssetFiles === 'function') {
    for (const f of featureService.getActiveProtectedAssetFiles()) {
      if (f) files.push(f);
    }
  }
  if (typeof liveMixer.defaultMixer?.getActiveFilePaths === 'function') {
    for (const f of liveMixer.defaultMixer.getActiveFilePaths()) {
      if (f) files.push(f);
    }
  }
  return files;
}

function syncLivePlaylistProvider() {
  if (typeof broadcast.defaultBroadcast?.setActivePlaylistTracksProvider !== 'function') return;
  broadcast.defaultBroadcast.setActivePlaylistTracksProvider(async ({ count = 4, excludeIds = [] } = {}) => {
    if (!activePlaylistSession || !activePlaylistSession.active) return [];
    const batch = await pullNextPlaylistBatch({ count, excludeIds });
    if (batch.exhausted) {
      clearPlaylistSession('exhausted');
    }
    return Array.isArray(batch.tracks) ? batch.tracks : [];
  });
}

voiceAssets.setProtectedFilesProvider(collectProtectedVoiceAssetFiles);
radioEngine.setPlaylistActiveProvider(() => Boolean(activePlaylistSession && activePlaylistSession.active));
radioEngine.setStreamClientCountProvider(() => liveMixer.defaultMixer.getClientCount());
syncLivePlaylistProvider();

function resetRuntimeLimitsForTests() {
  sseCountsByIp.clear();
  sseTotalCount = 0;
  listenerRenameBuckets.clear();
  coverCache.clear();
  firstVocalCache.clear();
  pendingEnrichmentOnWake = false;
}

function startServer(port = PORT, host = HOST) {
  voiceAssets.setProtectedFilesProvider(collectProtectedVoiceAssetFiles);
  radioEngine.setPlaylistActiveProvider(() => Boolean(activePlaylistSession && activePlaylistSession.active));
  radioEngine.setStreamClientCountProvider(() => liveMixer.defaultMixer.getClientCount());
  syncLivePlaylistProvider();
  const bindHost = String(host || process.env.CHRISFM_HOST || HOST || '127.0.0.1').trim();
  const server = app.listen(port, bindHost, () => {
    const addr = server.address();
    const displayHost = bindHost === '0.0.0.0' || bindHost === '::' ? 'localhost' : bindHost;
    console.log(`[ChrisFM] 已启动: http://${displayHost}:${addr && typeof addr === 'object' ? addr.port : port}`);
  });
  radioEngine.startBackgroundLoops();
  voiceAssetsSync.initAutoSync();
  if (!radioEngine.isPublicModeIdle()) {
    triggerEnrichmentAndDistillation();
    triggerAccountSignalsRefresh();
  } else {
    pendingEnrichmentOnWake = true;
  }

  let shuttingDown = false;
  let cleanedUpRuntime = false;
  const cleanupRuntimeOnce = () => {
    if (cleanedUpRuntime) return;
    cleanedUpRuntime = true;
    process.removeListener('message', onIpcMessage);
    process.removeListener('SIGTERM', onSigTerm);
    broadcast.defaultBroadcast.destroy();
    try {
      liveMixer.defaultMixer.destroy();
    } catch {
      // non-fatal mixer teardown
    }
    radioEngine.stopBackgroundLoops();
    voiceAssetsSync.stopAutoSync();
    try {
      voiceAssets.flushIndex();
    } catch {
      // non-fatal voice assets index flush
    }
    try {
      tts.flushUsageLedger();
    } catch {
      // non-fatal TTS usage ledger flush
    }
    const enrichMod = getEnrichModule();
    if (enrichMod && typeof enrichMod.stopBackgroundEnrichment === 'function') {
      enrichMod.stopBackgroundEnrichment();
    }
  };

  const gracefulShutdown = (exitAfterClose = false) => {
    if (shuttingDown) return;
    shuttingDown = true;
    // Stop background loops & end active SSE streams before closing HTTP server so long-lived SSE doesn't stall exit
    cleanupRuntimeOnce();
    let fallbackExitTimer = null;
    if (exitAfterClose) {
      fallbackExitTimer = setTimeout(() => process.exit(0), 1000);
      if (typeof fallbackExitTimer.unref === 'function') fallbackExitTimer.unref();
    }
    try {
      server.close(() => {
        if (fallbackExitTimer) clearTimeout(fallbackExitTimer);
        if (exitAfterClose) process.exit(0);
      });
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
    } catch {
      if (fallbackExitTimer) clearTimeout(fallbackExitTimer);
      if (exitAfterClose) process.exit(0);
    }
  };

  const onIpcMessage = (msg) => {
    if (msg && typeof msg === 'object' && msg.type === 'chrisfm:shutdown') {
      gracefulShutdown(true);
    }
  };
  const onSigTerm = () => gracefulShutdown(require.main === module);

  process.on('message', onIpcMessage);
  process.on('SIGTERM', onSigTerm);

  server.on('close', () => {
    cleanupRuntimeOnce();
  });
  return server;
}

if (require.main === module) {
  startServer();
}

module.exports = {
  app,
  HOST,
  MAX_SSE_PER_IP,
  MAX_SSE_GLOBAL,
  startServer,
  isOriginAllowed,
  isAllowedCoverUrl,
  detectCoverImageMime,
  resolveBanTrackId,
  detectSpokenTextLanguage,
  isTrackAllowedForPublicListener,
  getBlocklistSafe,
  enrichBridgesWithFirstVocal,
  resetRuntimeLimitsForTests,
};
