// ChrisFM Live Radio Engine:
// - SSE event hub (bridge-ready, weather-update, hourly-check, prewarm-ready)
// - Active host rotation tracking
// - Background opening set pre-warm cache (25-min TTL)
// - Background 15s outro bridge pre-synthesis cache
// - Top-of-hour (:00) atmosphere & weather check scheduler

const state = require('./state');
const hosts = require('./hosts');
const brain = require('./brain');
const tts = require('./tts');
const rotation = require('./rotation');
const selection = require('./selection');
const candidates = require('./candidates');
const autoDrift = require('./auto-drift');

const PREWARM_TTL_MS = 25 * 60 * 1000;
const WEATHER_MEM_TTL_MS = 10 * 60 * 1000;
const MAX_BRIDGE_CACHE = 60;
const SSE_HEARTBEAT_MS = 25 * 1000;

const sseClients = new Set();
const prewarmCache = new Map();
const prewarmInFlight = new Map();
const bridgeCache = new Map();
const bridgeInFlight = new Map();

let lastHostId = '';
let currentNowPlaying = null;
let cachedWeather = null;
let cachedWeatherKey = '';
let cachedWeatherTs = 0;
let lastManualTuneAt = 0;

let pacingState = {
  consecutiveSilentTracks: 0,
  consecutiveSpokenTracks: 0,
  lastSegmentType: '',
  lastSpokenLen: 0,
  updatedAt: 0,
};

let hourlyTimer = null;
let prewarmTimer = null;
let lastHourlyKey = '';
let hourlyInFlight = false;

function getWeatherModule() {
  try {
    return require('./weather');
  } catch {
    return null;
  }
}

function getAudioCacheModule() {
  try {
    return require('./audio-cache');
  } catch {
    return null;
  }
}

// --- SSE Hub ---
function addSseClient(res) {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  const client = {
    res,
    heartbeat: null,
  };

  try {
    res.write(': connected\n\n');
  } catch {
    return () => {};
  }

  client.heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      cleanup();
    }
  }, SSE_HEARTBEAT_MS);
  if (typeof client.heartbeat.unref === 'function') client.heartbeat.unref();

  sseClients.add(client);

  let closed = false;
  function cleanup() {
    if (closed) return;
    closed = true;
    if (client.heartbeat) clearInterval(client.heartbeat);
    sseClients.delete(client);
  }

  res.on('close', cleanup);
  res.on('error', cleanup);
  return cleanup;
}

function emitEvent(type, payload) {
  if (!sseClients.size) return 0;
  const serialized = `event: ${type}\ndata: ${JSON.stringify(payload ?? {})}\n\n`;
  let delivered = 0;
  for (const client of Array.from(sseClients)) {
    try {
      client.res.write(serialized);
      delivered++;
    } catch {
      if (client.heartbeat) clearInterval(client.heartbeat);
      sseClients.delete(client);
    }
  }
  return delivered;
}

function getClientCount() {
  return sseClients.size;
}

// --- Active Host Rotation & Now Playing ---
function getLastHostId() {
  if (!lastHostId) {
    const s = state.getSettings();
    lastHostId = hosts.mapLegacyPersona(s.pinnedHost || s.persona) || 'luyunzhou';
  }
  return lastHostId;
}

function setLastHostId(id) {
  const mapped = hosts.mapLegacyPersona(id);
  if (mapped) lastHostId = mapped;
  return lastHostId;
}

function getActiveHost(settings = null) {
  const s = settings || state.getSettings();
  if (s.pinnedHost) {
    const pinned = hosts.mapLegacyPersona(s.pinnedHost);
    if (pinned && hosts.HOSTS[pinned]) return hosts.HOSTS[pinned];
  }
  const curId = getLastHostId();
  const curHost = hosts.HOSTS[curId];
  if (curHost && curHost.language === hosts.normalizeLanguage(s.djLanguage)) {
    return curHost;
  }
  const pool = hosts.getHostsByLanguage(s.djLanguage);
  return pool[0] || hosts.HOSTS.luyunzhou;
}

function selectNextHost(settings = null, slot = '') {
  const s = settings || state.getSettings();
  const timeSlot = slot || brain.getTimeContext().slotId;
  const host = hosts.pickHost({
    djLanguage: s.djLanguage,
    pinnedHost: s.pinnedHost,
    lastHostId: getLastHostId(),
    slot: timeSlot,
  });
  lastHostId = host.id;
  return host;
}

function setNowPlaying(track) {
  currentNowPlaying = track && track.name ? track : null;
}

function getNowPlaying() {
  return currentNowPlaying;
}

function recordManualTune(ts = Date.now()) {
  lastManualTuneAt = Number(ts) || Date.now();
  if (autoDrift.defaultTracker) {
    autoDrift.defaultTracker.notifyManualTune();
  }
  return lastManualTuneAt;
}

function getLastManualTuneAt() {
  return lastManualTuneAt;
}

// --- Explicit Pacing State (Prevents Silence Deadlock Across Transitions) ---
function getPacingState() {
  return { ...pacingState };
}

function recordPacingOutcome({ spoke = true, segmentType = 'bridge', textLength = 0 } = {}) {
  const didSpeak = Boolean(spoke) && segmentType !== 'silence';
  if (didSpeak) {
    pacingState = {
      consecutiveSilentTracks: 0,
      consecutiveSpokenTracks: pacingState.consecutiveSpokenTracks + 1,
      lastSegmentType: segmentType || 'bridge',
      lastSpokenLen: Math.max(0, Number(textLength) || 0),
      updatedAt: Date.now(),
    };
  } else {
    pacingState = {
      consecutiveSilentTracks: pacingState.consecutiveSilentTracks + 1,
      consecutiveSpokenTracks: 0,
      lastSegmentType: 'silence',
      lastSpokenLen: 0,
      updatedAt: Date.now(),
    };
  }
  return getPacingState();
}

function resetPacingState() {
  pacingState = {
    consecutiveSilentTracks: 0,
    consecutiveSpokenTracks: 0,
    lastSegmentType: '',
    lastSpokenLen: 0,
    updatedAt: Date.now(),
  };
  return getPacingState();
}

// --- Weather & Playable Track Helpers ---
function weatherLocationKey(settings = {}) {
  if (settings.lat !== null && settings.lat !== undefined && settings.lon !== null && settings.lon !== undefined) {
    return `${Number(settings.lat).toFixed(2)},${Number(settings.lon).toFixed(2)}:${settings.city || ''}`;
  }
  return (settings.city || '').trim();
}

function getCachedWeather(settings = null) {
  const s = settings || state.getSettings();
  const key = weatherLocationKey(s);
  if (!key || !cachedWeather) return null;
  if (cachedWeatherKey !== key) return null;
  if (Date.now() - cachedWeatherTs > WEATHER_MEM_TTL_MS) return null;
  return cachedWeather;
}

function setCachedWeather(weather, settings = null) {
  if (!weather) return null;
  const s = settings || state.getSettings();
  cachedWeather = weather;
  cachedWeatherKey = weatherLocationKey({
    city: weather.city || s.city,
    lat: weather.lat ?? s.lat,
    lon: weather.lon ?? s.lon,
  });
  cachedWeatherTs = Date.now();
  return cachedWeather;
}

async function fetchWeatherSafe(settings = null, { forceRefresh = false, timeoutMs = 4500 } = {}) {
  const s = settings || state.getSettings();
  const hasLocation = Boolean(
    (s.city && s.city.trim()) ||
      (s.lat !== null && s.lat !== undefined && s.lon !== null && s.lon !== undefined)
  );
  if (!hasLocation) return null;

  if (!forceRefresh) {
    const hit = getCachedWeather(s);
    if (hit) return hit;
  }

  const weatherMod = getWeatherModule();
  if (!weatherMod || typeof weatherMod.getWeather !== 'function') {
    return cachedWeather;
  }

  try {
    const fetchPromise = weatherMod.getWeather({
      city: s.city,
      lat: s.lat,
      lon: s.lon,
      forceRefresh,
    });
    const timeoutPromise = new Promise((_, reject) => {
      const t = setTimeout(() => reject(new Error('weather timeout')), timeoutMs);
      if (typeof t.unref === 'function') t.unref();
    });
    const result = await Promise.race([fetchPromise, timeoutPromise]);
    if (result) {
      setCachedWeather(result, s);
      return result;
    }
  } catch {
    // Fall back to last cached weather if available
  }
  return getCachedWeather(s) || null;
}

async function resolvePlayableTracksSafe(rawTracks = [], localSongs = null, optsOrAvoidIds = []) {
  const songs = Array.isArray(localSongs) ? localSongs : state.getSongs();
  const audioCache = getAudioCacheModule();
  if (audioCache && typeof audioCache.resolvePlayableTracks === 'function') {
    return await audioCache.resolvePlayableTracks(rawTracks, songs, optsOrAvoidIds);
  }
  return [];
}

// --- Background Opening Set Pre-Warm Cache ---
function prewarmKey(djLanguage, slotId) {
  return `${hosts.normalizeLanguage(djLanguage)}:${slotId}`;
}

function isBackgroundAllowed() {
  if (process.env.CHRISFM_DISABLE_BACKGROUND === '1') return false;
  if (process.env.NODE_ENV === 'test') return false;
  return true;
}

async function prewarmOpeningSet({ force = false } = {}) {
  if (!force && !isBackgroundAllowed()) return null;

  const settings = state.getSettings();
  const songs = state.getSongs();
  const taste = state.getTaste();
  if (!force && !songs.length && !taste) return null;

  const time = brain.getTimeContext();
  const key = prewarmKey(settings.djLanguage, time.slotId);
  const existing = prewarmCache.get(key);
  const pinnedNorm = hosts.mapLegacyPersona(settings.pinnedHost);
  if (
    !force &&
    existing &&
    Date.now() - existing.createdAt < PREWARM_TTL_MS &&
    existing.pinnedHost === pinnedNorm
  ) {
    return existing;
  }

  if (prewarmInFlight.has(key)) {
    return prewarmInFlight.get(key);
  }

  const work = (async () => {
    const host = hosts.pickHost({
      djLanguage: settings.djLanguage,
      pinnedHost: settings.pinnedHost,
      lastHostId: getLastHostId(),
      slot: time.slotId,
    });
    const weather = await fetchWeatherSafe(settings, { timeoutMs: 4500 });
    const recentPlays = state.getPlays();
    const playStats = state.getPlayStats();
    const rotationCtx = rotation.buildRotationContext({
      plays: recentPlays,
      stats: playStats,
      librarySize: songs.length,
    });
    const moodQuads = state.getMoodQuads();
    const mood = brain.describeMoodCoord(settings?.moodCoord?.x, settings?.moodCoord?.y, moodQuads);
    const candidateSet = candidates.buildCandidateSet({
      songs,
      mood,
      moodQuads,
      rotationCtx,
      discoveryMode: settings.discoveryMode || 'balanced',
    });

    const ai = await brain.openStation({
      host,
      weather,
      taste,
      routines: state.getRoutines(),
      moodRules: state.getMoodRules(),
      moodQuads,
      songs,
      settings,
      recentPlays,
      recentMessages: state.getMessages(),
      candidateText: candidateSet.text,
    });

    const sel = await selection.resolveSelection({
      rawTracks: ai.tracks || [],
      candidateSet,
      songs,
      rotationCtx,
      discoveryMode: settings.discoveryMode || 'balanced',
      targetCount: 4,
    });
    const tracks = sel.tracks;
    const parts = await tts.synthesizeParts(
      ai.parts && ai.parts.length ? ai.parts : ai.say,
      host.id,
      {
        ttsEnabled: settings.ttsEnabled,
        customSpeaker: settings.customSpeaker,
      }
    );

    const audioCache = getAudioCacheModule();
    if (audioCache && typeof audioCache.preloadTracks === 'function' && tracks.length) {
      audioCache.preloadTracks(tracks.slice(0, 3));
    }

    const entry = {
      key,
      djLanguage: hosts.normalizeLanguage(settings.djLanguage),
      pinnedHost: pinnedNorm,
      slotId: time.slotId,
      createdAt: Date.now(),
      host,
      weather,
      ai,
      tracks,
      parts,
    };

    prewarmCache.set(key, entry);
    emitEvent('prewarm-ready', {
      key,
      hostId: host.id,
      hostName: host.name,
      trackCount: tracks.length,
      createdAt: entry.createdAt,
    });
    return entry;
  })();

  prewarmInFlight.set(key, work);
  try {
    return await work;
  } finally {
    prewarmInFlight.delete(key);
  }
}

function schedulePrewarm(delayMs = 8000) {
  if (!isBackgroundAllowed()) return;
  if (prewarmTimer) clearTimeout(prewarmTimer);
  prewarmTimer = setTimeout(() => {
    prewarmTimer = null;
    prewarmOpeningSet().catch(() => {});
  }, delayMs);
  if (typeof prewarmTimer.unref === 'function') prewarmTimer.unref();
}

function consumePrewarmed({ djLanguage = 'zh', pinnedHost = '', slotId = '' } = {}) {
  const activeSlot = slotId || brain.getTimeContext().slotId;
  const key = prewarmKey(djLanguage, activeSlot);
  const entry = prewarmCache.get(key);
  if (!entry) return null;

  const pinnedNorm = hosts.mapLegacyPersona(pinnedHost);
  if (Date.now() - entry.createdAt > PREWARM_TTL_MS || entry.pinnedHost !== pinnedNorm) {
    prewarmCache.delete(key);
    return null;
  }

  prewarmCache.delete(key);

  // Re-filter prewarmed tracks against fresh cooldown (discard stale set if < 2 tracks survive)
  const songs = state.getSongs();
  const rotationCtx = rotation.buildRotationContext({
    plays: state.getPlays(),
    stats: state.getPlayStats(),
    librarySize: songs.length,
  });
  const freshTracks = (entry.tracks || []).filter(
    (t) => t && !rotation.isBlocked(rotationCtx, t) && rotation.artistFactor(rotationCtx, t) > 0
  );
  if ((entry.tracks || []).length >= 2 && freshTracks.length < 2) {
    schedulePrewarm(4000);
    return null;
  }
  entry.tracks = freshTracks.length ? freshTracks : entry.tracks;

  lastHostId = entry.host.id;
  schedulePrewarm(10000);
  return entry;
}

function getPrewarmStatus() {
  const items = [];
  for (const [key, entry] of prewarmCache.entries()) {
    if (Date.now() - entry.createdAt < PREWARM_TTL_MS) {
      items.push({
        key,
        hostId: entry.host.id,
        hostName: entry.host.name,
        trackCount: entry.tracks.length,
        ageMs: Date.now() - entry.createdAt,
      });
    }
  }
  return items;
}

function invalidatePrewarm() {
  prewarmCache.clear();
}

// --- Background Bridge Pre-Synthesis (15s Outro Segue) ---
function bridgeKey(prevId, nextId) {
  return `${prevId}->${nextId}`;
}

function storeBridge(key, bridge) {
  if (bridgeCache.has(key)) bridgeCache.delete(key);
  bridgeCache.set(key, bridge);
  while (bridgeCache.size > MAX_BRIDGE_CACHE) {
    const oldest = bridgeCache.keys().next().value;
    bridgeCache.delete(oldest);
  }
}

function getBridge(prevId, nextId) {
  if (!prevId || !nextId) return null;
  return bridgeCache.get(bridgeKey(prevId, nextId)) || null;
}

function getBridgesForTracks(tracks = []) {
  const ready = {};
  for (let i = 0; i < (tracks || []).length - 1; i++) {
    const prev = tracks[i];
    const next = tracks[i + 1];
    if (!prev?.id || !next?.id) continue;
    const key = bridgeKey(prev.id, next.id);
    if (bridgeCache.has(key)) {
      ready[key] = bridgeCache.get(key);
    }
  }
  return ready;
}

function clearBridges() {
  bridgeCache.clear();
}

function deleteBridge(key) {
  if (!key) return false;
  return bridgeCache.delete(key);
}

function removeBridgesByFeatureId(featureId) {
  if (!featureId) return 0;
  let removed = 0;
  for (const [k, b] of Array.from(bridgeCache.entries())) {
    if (b && b.featureId === featureId) {
      bridgeCache.delete(k);
      removed++;
    }
  }
  return removed;
}

async function generateAndStoreSingleBridge({
  prevTrack,
  nextTrack,
  settings,
  weather,
  seedHostId = '',
  pacing = null,
}) {
  const key = bridgeKey(prevTrack.id, nextTrack.id);
  const effectivePacing = pacing || getPacingState();
  const mustSpeak = Boolean(
    effectivePacing?.forceSpeak || (effectivePacing?.consecutiveSilentTracks ?? 0) >= 1
  );

  if (bridgeCache.has(key)) {
    const existing = bridgeCache.get(key);
    const existingSilent =
      existing.segmentType === 'silence' ||
      (!(existing.parts && existing.parts.length) && !String(existing.say || '').trim());
    // Never reuse a stale cached silence when pacing requires speaking
    if (!mustSpeak || !existingSilent) {
      emitEvent('bridge-ready', existing);
      return existing;
    }
    bridgeCache.delete(key);
  }
  if (bridgeInFlight.has(key)) {
    return bridgeInFlight.get(key);
  }

  const work = (async () => {
    const s = settings || state.getSettings();
    const time = brain.getTimeContext();
    // Pick future bridge host without mutating global lastHostId (current on-air host)
    const host = hosts.pickHost({
      djLanguage: s.djLanguage,
      pinnedHost: s.pinnedHost,
      lastHostId: seedHostId || getLastHostId(),
      slot: time.slotId,
    });
    const liveWeather = weather || getCachedWeather(s);
    const ai = await brain.generateBridge({
      prevTrack,
      nextTrack,
      host,
      weather: liveWeather,
      taste: state.getTaste(),
      routines: state.getRoutines(),
      moodRules: state.getMoodRules(),
      settings: s,
      recentMessages: state.getMessages(),
      pacing: effectivePacing,
    });

    let parts = [];
    if (ai.segmentType !== 'silence' && ((ai.parts && ai.parts.length) || ai.say)) {
      parts = await tts.synthesizeParts(
        ai.parts && ai.parts.length ? ai.parts : ai.say,
        host.id,
        {
          ttsEnabled: s.ttsEnabled,
          customSpeaker: s.customSpeaker,
        }
      );
    }

    const bridge = {
      key,
      prevId: prevTrack.id,
      nextId: nextTrack.id,
      hostId: host.id,
      hostName: host.name,
      segmentType: ai.segmentType || 'bridge',
      segmentTitle: ai.segmentTitle || '',
      segueStyle: ai.segueStyle || (nextTrack?.isDiscovery ? 'intro' : 'cross'),
      kind: 'bridge',
      parts,
      say: ai.say || '',
      ttsUrl: parts[0]?.ttsUrl || '',
      voice: parts[0]?.voice || host.label,
      createdAt: Date.now(),
    };

    storeBridge(key, bridge);
    emitEvent('bridge-ready', bridge);
    return bridge;
  })();

  bridgeInFlight.set(key, work);
  try {
    return await work;
  } finally {
    bridgeInFlight.delete(key);
  }
}

function prepareBridgesForQueue({ tracks = [], startIndex = 0, settings = null, weather = null } = {}) {
  const s = settings || state.getSettings();
  const ready = {};
  const pendingPairs = [];

  if (!Array.isArray(tracks) || tracks.length < 2) {
    return { ready, pending: [] };
  }

  const start = Math.max(0, Number(startIndex) || 0);
  const end = Math.min(tracks.length - 2, start + 2); // Prepare up to 3 upcoming seams
  let simPacing = getPacingState();

  for (let i = start; i <= end; i++) {
    const prevTrack = tracks[i];
    const nextTrack = tracks[i + 1];
    if (!prevTrack?.id || !nextTrack?.id) continue;
    // Feature chapters own their own inter-chapter & intra-chapter bridges
    if (prevTrack.featureId && prevTrack.featureId === nextTrack.featureId) {
      const fKey = bridgeKey(prevTrack.id, nextTrack.id);
      if (bridgeCache.has(fKey)) ready[fKey] = bridgeCache.get(fKey);
      continue;
    }
    const key = bridgeKey(prevTrack.id, nextTrack.id);
    if (bridgeCache.has(key)) {
      const cached = bridgeCache.get(key);
      const cachedSilent =
        cached.segmentType === 'silence' ||
        (!(cached.parts && cached.parts.length) && !String(cached.say || '').trim());
      if (cachedSilent && simPacing.consecutiveSilentTracks >= 1) {
        bridgeCache.delete(key);
        if (s.autoDj !== false) {
          pendingPairs.push({ key, prevTrack, nextTrack, pacing: { ...simPacing, forceSpeak: true } });
          simPacing = {
            ...simPacing,
            consecutiveSilentTracks: 0,
            consecutiveSpokenTracks: simPacing.consecutiveSpokenTracks + 1,
          };
        }
      } else {
        ready[key] = cached;
        simPacing = cachedSilent
          ? { ...simPacing, consecutiveSilentTracks: simPacing.consecutiveSilentTracks + 1, consecutiveSpokenTracks: 0 }
          : { ...simPacing, consecutiveSilentTracks: 0, consecutiveSpokenTracks: simPacing.consecutiveSpokenTracks + 1 };
      }
    } else if (s.autoDj !== false) {
      pendingPairs.push({ key, prevTrack, nextTrack });
    }
  }

  if (pendingPairs.length && isBackgroundAllowed()) {
    // Run sequentially in background with simulated chain pacing + host rotation (never mutating global lastHostId/pacingState)
    (async () => {
      let chainHostId = getLastHostId();
      let chainPacing = { ...simPacing };
      for (const pair of pendingPairs) {
        try {
          const effectivePairPacing = pair.pacing || { ...chainPacing };
          const bridge = await generateAndStoreSingleBridge({
            prevTrack: pair.prevTrack,
            nextTrack: pair.nextTrack,
            settings: s,
            weather,
            seedHostId: chainHostId,
            pacing: effectivePairPacing,
          });
          if (bridge?.hostId) chainHostId = bridge.hostId;
          const spoke =
            bridge &&
            bridge.segmentType !== 'silence' &&
            Boolean((bridge.parts && bridge.parts.length) || String(bridge.say || '').trim());
          if (spoke) {
            chainPacing = {
              ...chainPacing,
              consecutiveSilentTracks: 0,
              consecutiveSpokenTracks: chainPacing.consecutiveSpokenTracks + 1,
              lastSegmentType: bridge.segmentType || 'bridge',
              lastSpokenLen: String(bridge.say || '').length,
            };
          } else {
            chainPacing = {
              ...chainPacing,
              consecutiveSilentTracks: chainPacing.consecutiveSilentTracks + 1,
              consecutiveSpokenTracks: 0,
              lastSegmentType: 'silence',
              lastSpokenLen: 0,
            };
          }
        } catch {
          // Non-fatal background bridge failure
        }
      }
    })();
  }

  return {
    ready,
    pending: pendingPairs.map((p) => p.key),
  };
}

// --- Hourly Atmosphere Check (:00) ---
async function runHourlyCheck({ force = false } = {}) {
  if (hourlyInFlight) return null;
  if (!force && !sseClients.size) return null;

  hourlyInFlight = true;
  try {
    const settings = state.getSettings();
    const weather = await fetchWeatherSafe(settings, { forceRefresh: true, timeoutMs: 6000 });
    if (weather) {
      emitEvent('weather-update', weather);
    }

    const time = brain.getTimeContext();
    const host = selectNextHost(settings, time.slotId);
    const recentPlays = state.getPlays();

    // Hourly check is strictly station-ID & weather shift (slot music handover is owned by plan-service, I7)
    const ai = await brain.generateHourlyCheck({
      nowPlaying: currentNowPlaying,
      host,
      weather,
      taste: state.getTaste(),
      routines: state.getRoutines(),
      moodRules: state.getMoodRules(),
      settings,
      recentPlays,
    });

    const tracks = [];

    let parts = [];
    if (ai.segmentType !== 'silence' && ((ai.parts && ai.parts.length) || ai.say)) {
      parts = await tts.synthesizeParts(
        ai.parts && ai.parts.length ? ai.parts : ai.say,
        host.id,
        {
          ttsEnabled: settings.ttsEnabled,
          customSpeaker: settings.customSpeaker,
        }
      );
    }

    const djMsg =
      ai.segmentType === 'silence' && !tracks.length
        ? null
        : {
            role: 'dj',
            kind: 'hourly_check',
            segmentType: ai.segmentType || 'station_id',
            segmentTitle: ai.segmentTitle || '',
            hostId: host.id,
            hostName: host.name,
            persona: host.id,
            text: ai.say || '',
            say: ai.say || '',
            parts,
            tracks,
            ttsUrl: parts[0]?.ttsUrl || '',
            voice: parts[0]?.voice || host.label,
          };

    if (djMsg && djMsg.say) {
      state.appendMessage(djMsg);
      recordPacingOutcome({
        spoke: true,
        segmentType: djMsg.segmentType || 'station_id',
        textLength: djMsg.say.length,
      });
    }

    const payload = {
      shouldShift: Boolean(ai.shouldShift),
      segmentType: ai.segmentType,
      segmentTitle: ai.segmentTitle,
      parts,
      say: ai.say,
      dj: djMsg,
      tracks,
      host: hosts.toPublicHost(host),
      weather,
    };

    emitEvent('hourly-check', payload);
    return payload;
  } catch {
    return null;
  } finally {
    hourlyInFlight = false;
  }
}

function startBackgroundLoops() {
  if (!isBackgroundAllowed()) return;

  if (!hourlyTimer) {
    hourlyTimer = setInterval(() => {
      const now = new Date();
      // Check 24h daily plan slot handover every 30s (lazy require avoids circular dependency)
      try {
        const planService = require('./plan-service');
        const featureService = require('./feature-service');
        if (sseClients.size) {
          planService
            .handoverTick({
              now: now.getTime(),
              sseClientsCount: sseClients.size,
              featureActive: featureService.isFeatureActive(),
              lastManualTuneAt,
              nowPlaying: currentNowPlaying,
            })
            .catch(() => {});
        }
        if (state.getSongs().length > 0 && !planService.isPlanValidForToday(state.getPlan())) {
          planService.ensureToday().catch(() => {});
        }
      } catch {
        // non-fatal
      }

      if (now.getMinutes() !== 0) return;
      const key = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}-${now.getHours()}`;
      if (lastHourlyKey === key) return;
      if (!sseClients.size) return;
      lastHourlyKey = key;
      runHourlyCheck().catch(() => {});
    }, 30 * 1000);
    if (typeof hourlyTimer.unref === 'function') hourlyTimer.unref();
  }

  // Quietly pre-warm opening set shortly after startup if library is ready
  schedulePrewarm(4500);
}

function stopBackgroundLoops() {
  if (hourlyTimer) {
    clearInterval(hourlyTimer);
    hourlyTimer = null;
  }
  if (prewarmTimer) {
    clearTimeout(prewarmTimer);
    prewarmTimer = null;
  }
  for (const client of Array.from(sseClients)) {
    if (client.heartbeat) clearInterval(client.heartbeat);
    try {
      client.res.end();
    } catch {
      // ignore
    }
    sseClients.delete(client);
  }
}

module.exports = {
  PREWARM_TTL_MS,
  addSseClient,
  emitEvent,
  getClientCount,
  getLastHostId,
  setLastHostId,
  getActiveHost,
  selectNextHost,
  setNowPlaying,
  getNowPlaying,
  recordManualTune,
  getLastManualTuneAt,
  getPacingState,
  recordPacingOutcome,
  resetPacingState,
  getWeatherModule,
  getAudioCacheModule,
  getCachedWeather,
  setCachedWeather,
  fetchWeatherSafe,
  resolvePlayableTracksSafe,
  prewarmOpeningSet,
  schedulePrewarm,
  consumePrewarmed,
  getPrewarmStatus,
  invalidatePrewarm,
  prepareBridgesForQueue,
  generateAndStoreSingleBridge,
  storeBridge,
  deleteBridge,
  removeBridgesByFeatureId,
  getBridge,
  getBridgesForTracks,
  clearBridges,
  runHourlyCheck,
  startBackgroundLoops,
  stopBackgroundLoops,
};
