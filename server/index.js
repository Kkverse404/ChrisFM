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
const featureService = require('./feature-service');
const planService = require('./plan-service');
const { createFeatureRouter } = require('./routes/feature');
const { createPlanRouter } = require('./routes/plan');

const VALID_HERO_LAYOUTS = new Set(['split', 'center']);

async function prepareSelectionContext({ mood = null, moodQuads = null, queueIds = [], settings = null } = {}) {
  const s = settings || state.getSettings();
  const songs = state.getSongs();
  const plays = state.getPlays();
  const stats = state.getPlayStats();
  const rotationCtx = rotation.buildRotationContext({
    plays,
    stats,
    queueIds,
    librarySize: songs.length,
  });

  let discoveryPool = [];
  if ((s.discoveryMode || 'balanced') !== 'library_only' && songs.length > 0 && state.getCookie()) {
    try {
      const disc = await discovery.getDiscoveryPool({
        moodKey: mood?.quadrant || 'center',
        mood,
        songs,
        plays,
        rotationCtx,
        audioCacheApi: radioEngine.getAudioCacheModule(),
      });
      discoveryPool = disc.tracks || [];
    } catch {
      discoveryPool = [];
    }
  }

  const candidateSet = candidates.buildCandidateSet({
    songs,
    mood,
    moodQuads,
    rotationCtx,
    discoveryPool,
    discoveryMode: s.discoveryMode || 'balanced',
  });

  return { songs, plays, rotationCtx, discoveryPool, candidateSet };
}

async function resolveTracksUnified({
  rawTracks = [],
  candidateSet = null,
  songs = null,
  rotationCtx = null,
  discoveryMode = 'balanced',
  discoveryPool = [],
  targetCount = 4,
  explicitText = '',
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
    rotationCtx,
    discoveryMode,
    discoveryPool,
    targetCount,
    explicitText,
    isPlayableFn,
  });
}

function getEffectiveMoodQuads({ forceRefresh = false } = {}) {
  const songs = state.getSongs();
  const playlists = state.getPlaylists();

  if (!forceRefresh) {
    const saved = state.getMoodQuads();
    if (saved && saved.tl && saved.tr && saved.bl && saved.br) {
      return distill.normalizeMoodQuads(saved);
    }
  }

  if (songs.length > 0) {
    const derived = distill.deriveMoodQuadsFromLibrary({
      playlists,
      songs,
      user: state.getUser(),
    });
    state.saveMoodQuads(derived);
    return derived;
  }

  return distill.normalizeMoodQuads(null);
}

const app = express();
const PORT = Number(process.env.PORT) || 3790;
const coverCache = new Map();
const MAX_COVER_CACHE = 48;
const recentAiredBridgeKeys = new Map();

function isAllowedCoverUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    if (!host.endsWith('.music.126.net') && !host.endsWith('.126.net')) return null;
    return parsed;
  } catch {
    return null;
  }
}

app.use(cors());
app.use(express.json({ limit: '2mb' }));
app.use(
  '/fonts',
  express.static(path.join(__dirname, '..', 'public', 'fonts'), {
    maxAge: '30d',
    immutable: true,
  })
);
app.use(express.static(path.join(__dirname, '..', 'public')));
app.use('/api/tts', express.static(state.TTS_DIR));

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
  res.setHeader('Content-Type', 'audio/mpeg');
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('X-ChrisFM-Cache', 'HIT');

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
    stream.on('error', () => res.end());
    req.on('close', () => stream.destroy());
    return stream.pipe(res);
  }

  res.status(200);
  res.setHeader('Content-Length', String(total));
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => res.end());
  req.on('close', () => stream.destroy());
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
}

// --- Live SSE Event Stream ---
app.get('/api/events', (req, res) => {
  radioEngine.addSseClient(res);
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
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('X-ChrisFM-Cover-Cache', 'HIT');
    return res.send(hit.buffer);
  }

  try {
    const upstream = await fetch(cacheKey, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
        Referer: 'https://music.163.com/',
      },
    });
    if (!upstream.ok) {
      return res.status(502).json({ error: `封面拉取失败 (${upstream.status})` });
    }
    const contentType = upstream.headers.get('content-type') || 'image/jpeg';
    const buffer = Buffer.from(await upstream.arrayBuffer());
    coverCache.set(cacheKey, { buffer, contentType });
    while (coverCache.size > MAX_COVER_CACHE) {
      const oldest = coverCache.keys().next().value;
      coverCache.delete(oldest);
    }
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('X-ChrisFM-Cover-Cache', 'MISS');
    return res.send(buffer);
  } catch (err) {
    return res.status(502).json({ error: err.message });
  }
});

// --- State & Settings ---
app.get('/api/state', async (req, res) => {
  try {
    let user = state.getUser();
    if (!user && state.getCookie()) {
      user = await netease.fetchLoginStatus().catch(() => null);
    }
    const settings = state.getSettings();
    const activeHost = radioEngine.getActiveHost(settings);
    const weather = await radioEngine.fetchWeatherSafe(settings, { timeoutMs: 3500 });
    const moodQuads = getEffectiveMoodQuads();
    const currentPlan = state.getPlan();
    if (
      state.getSongs().length > 0 &&
      !planService.isPlanValidForToday(currentPlan) &&
      process.env.CHRISFM_DISABLE_BACKGROUND !== '1' &&
      process.env.NODE_ENV !== 'test'
    ) {
      planService.ensureToday().catch(() => {});
    }

    res.json({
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
      moodQuads,
      plan: currentPlan,
      messages: state.getMessages(),
      playlists: state.getPlaylists().slice(0, 12),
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
    const num = Number(patch.weatherIntensity);
    if (Number.isFinite(num)) {
      patch.weatherIntensity = Math.max(1, Math.min(3, Math.round(num)));
    } else {
      delete patch.weatherIntensity;
    }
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
          : pool[0]?.id || 'luyunzhou';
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

  const next = state.updateSettings(patch);
  if (
    prev.djLanguage !== next.djLanguage ||
    prev.pinnedHost !== next.pinnedHost ||
    prev.city !== next.city
  ) {
    radioEngine.invalidatePrewarm();
  }

  const activeHost = radioEngine.getActiveHost(next);
  res.json({ settings: next, activeHost: hosts.toPublicHost(activeHost) });
});

// --- Weather, Location & Onboarding ---
app.get('/api/weather', async (req, res) => {
  try {
    const settings = state.getSettings();
    const queryCity = typeof req.query.city === 'string' ? req.query.city.trim() : '';
    const forceRefresh = req.query.force === '1' || req.query.force === 'true';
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
      } else if (weatherMod && typeof weatherMod.geocodeCity === 'function') {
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
    const moodQuads = getEffectiveMoodQuads({ forceRefresh: true });
    radioEngine.invalidatePrewarm();
    res.json({ ...result, moodQuads });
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
    const result = await distill.distillDeepTaste({
      user,
      playlists,
      songs,
      callAgy: brain.callAgy,
    });
    if (result.taste) state.setTaste(result.taste);
    if (result.routines) state.setRoutines(result.routines);
    if (result.moodRules) state.setMoodRules(result.moodRules);
    const moodQuads = result.moodQuads || getEffectiveMoodQuads({ forceRefresh: true });
    if (songs.length > 0) state.saveMoodQuads(moodQuads);
    radioEngine.invalidatePrewarm();
    res.json({
      taste: result.taste,
      routines: result.routines,
      moodRules: result.moodRules,
      moodQuads,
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
    if (!data.url) {
      return res
        .status(404)
        .json({ error: '该曲目暂无法获取播放链接（可能需要网易云黑胶会员或版权受限）' });
    }
    res.json({ ...data, streamUrl: `/api/music/stream/${req.params.id}` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/music/lyric/:id', async (req, res) => {
  try {
    const data = await netease.getSongLyric(req.params.id);
    res.json(data);
  } catch {
    const id = Number(req.params.id) || req.params.id;
    res.json({ id, instrumental: true, hasTranslation: false, lines: [] });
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
    const audioCache = radioEngine.getAudioCacheModule();
    if (audioCache && typeof audioCache.getCachedFile === 'function') {
      const cachedPath = audioCache.getCachedFile(trackId);
      if (cachedPath && fs.existsSync(cachedPath)) {
        return serveLocalAudioWithRange(req, res, cachedPath);
      }
      // Cache miss: warm into local SSD cache in background
      if (typeof audioCache.preloadTrack === 'function') {
        const numericId = Number(trackId);
        const localSong = state.getSongs().find((s) => String(s.id) === String(trackId));
        Promise.resolve(
          audioCache.preloadTrack(
            localSong || { id: Number.isFinite(numericId) ? numericId : trackId }
          )
        ).catch(() => {});
      }
    }

    let data = await netease.getSongUrl(trackId);
    if (!data.url) return res.status(404).send('Track unavailable');

    const headers = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
    };
    if (req.headers.range) headers.Range = req.headers.range;

    let upstream = await fetch(data.url, { headers });
    if (upstream.status === 403 || upstream.status === 404) {
      data = await netease.getSongUrl(trackId, true);
      if (!data.url) return res.status(404).send('Track unavailable');
      upstream = await fetch(data.url, { headers });
    }

    if (!upstream.ok && upstream.status !== 206) {
      return res.status(upstream.status).send('Upstream audio error');
    }

    res.status(upstream.status);
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'audio/mpeg');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('X-ChrisFM-Cache', 'MISS');
    const len = upstream.headers.get('content-length');
    if (len) res.setHeader('Content-Length', len);
    const range = upstream.headers.get('content-range');
    if (range) res.setHeader('Content-Range', range);

    if (upstream.body) {
      const nodeStream = Readable.fromWeb(upstream.body);
      nodeStream.on('error', () => res.end());
      req.on('close', () => nodeStream.destroy());
      nodeStream.pipe(res);
    } else {
      res.end();
    }
  } catch (err) {
    if (!res.headersSent) res.status(500).send(err.message);
  }
});

app.post('/api/music/played', (req, res) => {
  if (req.body?.id && req.body?.name) {
    state.recordPlay(req.body);
    radioEngine.setNowPlaying(req.body);
    featureService.onTrackPlayed(req.body);
  }
  res.json({ ok: true, feature: featureService.getActiveSnapshot() });
});

// --- One-Click Open the Station (Cold Open with Pre-Warm Fast Path) ---
app.post('/api/radio/start', async (req, res) => {
  try {
    const featureEnded = featureService.endActive('preempted');
    const queueIds = Array.isArray(req.body?.queueIds) ? req.body.queueIds : [];
    const settings = state.getSettings();
    const time = brain.getTimeContext();

    const prewarmedEntry = radioEngine.consumePrewarmed({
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
    let discoveryMeta = null;

    if (prewarmedEntry) {
      prewarmed = true;
      host = prewarmedEntry.host;
      weather = prewarmedEntry.weather || radioEngine.getCachedWeather(settings);
      ai = prewarmedEntry.ai;
      tracks = prewarmedEntry.tracks;
      parts = prewarmedEntry.parts;
    } else {
      host = radioEngine.selectNextHost(settings, time.slotId);
      weather = await radioEngine.fetchWeatherSafe(settings, { timeoutMs: 4000 });
      const moodQuads = getEffectiveMoodQuads();
      const mood = brain.describeMoodCoord(settings?.moodCoord?.x, settings?.moodCoord?.y, moodQuads);
      const { songs, plays, rotationCtx, discoveryPool, candidateSet } = await prepareSelectionContext({
        mood,
        moodQuads,
        queueIds,
        settings,
      });

      ai = await brain.openStation({
        host,
        weather,
        taste: state.getTaste(),
        routines: state.getRoutines(),
        moodRules: state.getMoodRules(),
        moodQuads,
        songs,
        settings,
        recentPlays: plays,
        recentMessages: state.getMessages(),
        candidateText: candidateSet.text,
        discoveryPool,
      });

      const sel = await resolveTracksUnified({
        rawTracks: ai.tracks || [],
        candidateSet,
        songs,
        rotationCtx,
        discoveryMode: settings.discoveryMode || 'balanced',
        discoveryPool,
        targetCount: 4,
      });
      tracks = sel.tracks;
      discoveryMeta = sel.discovery;

      parts = await tts.synthesizeParts(
        ai.parts && ai.parts.length ? ai.parts : ai.say,
        host.id,
        {
          ttsEnabled: settings.ttsEnabled,
          customSpeaker: settings.customSpeaker,
        }
      );

      radioEngine.schedulePrewarm(12000);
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
    const messages = state.appendMessage(djMsg);
    radioEngine.recordPacingOutcome({
      spoke: Boolean(djMsg.say),
      segmentType: djMsg.segmentType,
      textLength: String(djMsg.say || '').length,
    });

    let readyBridges = {};
    if (tracks.length) {
      triggerPreloadSafe(tracks.slice(0, 3));
      const prep = radioEngine.prepareBridgesForQueue({
        tracks,
        startIndex: 0,
        settings,
        weather,
      });
      readyBridges = prep.ready || {};
    }

    res.json({
      dj: djMsg,
      tracks,
      host: hosts.toPublicHost(host),
      weather,
      messages,
      readyBridges,
      prewarmed,
      ...(discoveryMeta ? { discovery: discoveryMeta } : {}),
      ...(featureEnded.ended ? { featureEnded } : {}),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Background Bridge Pre-Synthesis Trigger ---
app.post('/api/radio/bridges', (req, res) => {
  try {
    const tracks = Array.isArray(req.body?.tracks) ? req.body.tracks : [];
    const startIndex = Number(req.body?.startIndex) || 0;
    const settings = state.getSettings();
    const weather = radioEngine.getCachedWeather(settings);
    const result = radioEngine.prepareBridgesForQueue({
      tracks,
      startIndex,
      settings,
      weather,
    });
    res.json({
      ok: true,
      ready: result.ready,
      bridges: result.ready,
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
    radioEngine.setLastHostId(host.id);
    if (settings.persona !== host.id) {
      state.updateSettings({ persona: host.id });
    }

    const segmentType = body.segmentType || 'bridge';
    const spokenText = say || parts.map((p) => p?.text || '').filter(Boolean).join(' ');
    const pacing = radioEngine.recordPacingOutcome({
      spoke: true,
      segmentType,
      textLength: spokenText.length,
    });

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

// --- 2D Dot-Matrix Mood Coordinate Pad Retune ---
app.post('/api/radio/mood', async (req, res) => {
  try {
    const rawX = Number(req.body?.x);
    const rawY = Number(req.body?.y);
    const x = Number.isFinite(rawX) ? Math.max(-1, Math.min(1, Math.round(rawX * 100) / 100)) : 0;
    const y = Number.isFinite(rawY) ? Math.max(-1, Math.min(1, Math.round(rawY * 100) / 100)) : 0;
    const mode = req.body?.mode === 'now' ? 'now' : 'next';
    const queueIds = Array.isArray(req.body?.queueIds) ? req.body.queueIds : [];
    const nowPlaying = req.body?.nowPlaying || radioEngine.getNowPlaying();

    const featureEnded = featureService.endActive('preempted');
    radioEngine.recordManualTune();

    const settings = state.updateSettings({ moodCoord: { x, y } });
    radioEngine.invalidatePrewarm();

    const time = brain.getTimeContext();
    const host = radioEngine.selectNextHost(settings, time.slotId);
    const weather = await radioEngine.fetchWeatherSafe(settings, { timeoutMs: 3500 });
    const moodQuads = getEffectiveMoodQuads();
    const moodObj = brain.describeMoodCoord(x, y, moodQuads);

    const { songs, plays, rotationCtx, discoveryPool, candidateSet } = await prepareSelectionContext({
      mood: moodObj,
      moodQuads,
      queueIds,
      settings,
    });

    const ai = await brain.retuneByMood({
      x,
      y,
      host,
      weather,
      taste: state.getTaste(),
      routines: state.getRoutines(),
      moodRules: state.getMoodRules(),
      moodQuads,
      songs,
      settings,
      recentPlays: plays,
      recentMessages: state.getMessages(),
      nowPlaying,
      candidateText: candidateSet.text,
      discoveryPool,
    });

    const sel = await resolveTracksUnified({
      rawTracks: ai.tracks || [],
      candidateSet,
      songs,
      rotationCtx,
      discoveryMode: settings.discoveryMode || 'balanced',
      discoveryPool,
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

    if (settings.persona !== host.id) {
      state.updateSettings({ persona: host.id });
    }

    const djMsg = {
      role: 'dj',
      kind: 'mood_shift',
      segmentTitle: ai.segmentTitle || ai.mood?.title || '',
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
      moodCoord: { x, y },
    };

    let messages = state.getMessages();
    let pendingBridge = null;

    if (mode === 'next') {
      // I5 / H1: Deferred mood shift stores bridge in bridgeCache without writing messages or pacing yet
      const prevId = nowPlaying?.id || 'current';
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
        kind: 'mood_shift',
        parts,
        say: djMsg.say,
        ttsUrl: djMsg.ttsUrl,
        voice: djMsg.voice,
        createdAt: Date.now(),
      };
      radioEngine.storeBridge(key, pendingBridge);
    } else {
      messages = state.appendMessage(djMsg);
      radioEngine.recordPacingOutcome({
        spoke: Boolean(djMsg.say),
        segmentType: djMsg.segmentType,
        textLength: String(djMsg.say || '').length,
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
      readyBridges = prep.ready || {};
      if (pendingBridge) {
        readyBridges[pendingBridge.key] = pendingBridge;
      }
    }

    res.json({
      mode,
      dj: djMsg,
      pendingBridge,
      tracks,
      discovery: sel.discovery,
      host: hosts.toPublicHost(host),
      weather,
      moodCoord: { x, y },
      mood: ai.mood || moodObj,
      moodQuads,
      readyBridges,
      messages,
      ...(featureEnded.ended ? { featureEnded } : {}),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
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
        return res.json({
          tracks: refilled.tracks,
          vibeNote: `主题专场延续：${themeAnchor.title}`,
          themeAnchor: refilled.themeAnchor,
          host: hosts.toPublicHost(host),
          readyBridges: prep.ready || {},
        });
      }
    }

    // Priority 4 (I7): Adjacent-quadrant slow auto-drift roaming
    let moodDrifted = null;
    const driftRes = autoDrift.defaultTracker.step({
      coord: settings.moodCoord,
      enabled: settings.autoDriftEnabled !== false,
      featureActive: featureService.isFeatureActive(),
      lastManualTuneAt: radioEngine.getLastManualTuneAt(),
    });
    if (driftRes.drifted && driftRes.coord) {
      settings = state.updateSettings({ moodCoord: driftRes.coord });
      const moodQuads = getEffectiveMoodQuads();
      const driftedMood = brain.describeMoodCoord(driftRes.coord.x, driftRes.coord.y, moodQuads);
      moodDrifted = {
        x: driftRes.coord.x,
        y: driftRes.coord.y,
        mood: driftedMood,
        targetQuad: driftRes.targetQuad,
      };
      radioEngine.emitEvent('mood-drifted', moodDrifted);
    }

    const moodQuads = getEffectiveMoodQuads();
    const mood = brain.describeMoodCoord(settings?.moodCoord?.x, settings?.moodCoord?.y, moodQuads);
    const { songs, plays, rotationCtx, discoveryPool, candidateSet } = await prepareSelectionContext({
      mood,
      moodQuads,
      queueIds: allQueueIds,
      settings,
    });

    const ai = await brain.generateRefill({
      currentQueue,
      recentPlays: plays,
      host,
      weather,
      taste: state.getTaste(),
      routines: state.getRoutines(),
      moodRules: state.getMoodRules(),
      moodQuads,
      settings,
      songs,
      candidateText: candidateSet.text,
      discoveryPool,
    });

    const sel = await resolveTracksUnified({
      rawTracks: ai.tracks || [],
      candidateSet,
      songs,
      rotationCtx,
      discoveryMode: settings.discoveryMode || 'balanced',
      discoveryPool,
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
      readyBridges = prep.ready || {};
    }

    res.json({
      tracks,
      discovery: sel.discovery,
      vibeNote: ai.vibeNote || '',
      moodDrifted,
      host: hosts.toPublicHost(host),
      readyBridges,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Mounted Modular Routers (Daily Plan v2 & Deep Features / Theme Sets) ---
app.use(createPlanRouter({ planService, featureService }));
app.use(createFeatureRouter({ planService }));

// --- AI DJ Auto Transition Between Tracks ---
app.post('/api/dj/transition', async (req, res) => {
  try {
    const prevTrack = req.body?.prevTrack || null;
    const nextTrack = req.body?.nextTrack || null;
    const needMoreTracks = Boolean(req.body?.needMoreTracks || !nextTrack);
    const settings = state.getSettings();
    const currentPacing = radioEngine.getPacingState();

    // Serve pre-synthesized bridge instantaneously if available and no extra tracks needed
    if (!needMoreTracks && prevTrack?.id && nextTrack?.id) {
      const cachedBridge = radioEngine.getBridge(prevTrack.id, nextTrack.id);
      if (cachedBridge) {
        const host = hosts.getHost(cachedBridge.hostId);
        const cachedIsSilent = cachedBridge.segmentType === 'silence' || !cachedBridge.say;
        if (cachedIsSilent) {
          // Never chain two consecutive silences from a stale cached bridge
          if (currentPacing.consecutiveSilentTracks < 1) {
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
          return res.json({
            transition: djMsg,
            nextTracks: [],
            host: hosts.toPublicHost(host),
            messages,
          });
        }
      }
    }

    const time = brain.getTimeContext();
    const host = radioEngine.selectNextHost(settings, time.slotId);
    const weather = await radioEngine.fetchWeatherSafe(settings, { timeoutMs: 3500 });
    const queueIds = Array.isArray(req.body?.queueIds) ? req.body.queueIds : [];
    const moodQuads = getEffectiveMoodQuads();
    const mood = brain.describeMoodCoord(settings?.moodCoord?.x, settings?.moodCoord?.y, moodQuads);

    const { songs, plays, rotationCtx, discoveryPool, candidateSet } = needMoreTracks
      ? await prepareSelectionContext({ mood, moodQuads, queueIds, settings })
      : { songs: state.getSongs(), plays: state.getPlays(), rotationCtx: null, discoveryPool: [], candidateSet: null };

    const ai = await brain.generateTransition({
      prevTrack,
      nextTrack,
      host,
      weather,
      taste: state.getTaste(),
      routines: state.getRoutines(),
      moodRules: state.getMoodRules(),
      moodQuads,
      songs,
      settings,
      recentPlays: plays,
      recentMessages: state.getMessages(),
      needMoreTracks,
      pacing: currentPacing,
      candidateText: candidateSet?.text || '',
      discoveryPool,
    });

    const nextTracks = needMoreTracks
      ? (
          await resolveTracksUnified({
            rawTracks: ai.nextTracks || [],
            candidateSet,
            songs,
            rotationCtx,
            discoveryMode: settings.discoveryMode || 'balanced',
            discoveryPool,
            targetCount: 3,
          })
        ).tracks
      : [];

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
        host: hosts.toPublicHost(host),
        messages: state.getMessages(),
      });
    }

    const parts = await tts.synthesizeParts(
      ai.parts && ai.parts.length ? ai.parts : ai.say,
      host.id,
      {
        ttsEnabled: settings.ttsEnabled,
        customSpeaker: settings.customSpeaker,
      }
    );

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
      host: hosts.toPublicHost(host),
      messages,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- AI DJ Chat & Zero-Latency Local Router ---
app.post('/api/chat', async (req, res) => {
  try {
    const message = String(req.body?.message || '').trim();
    const nowPlaying = req.body?.nowPlaying || null;
    if (!message) return res.status(400).json({ error: '请输入想对电台主播说的话' });

    if (nowPlaying && nowPlaying.name) {
      radioEngine.setNowPlaying(nowPlaying);
    }

    const routed = router.route(message);
    if (router.isTransportCommand(routed)) {
      return res.json({
        control: routed,
        messages: state.getMessages(),
      });
    }

    const queueIds = Array.isArray(req.body?.queueIds) ? req.body.queueIds : [];

    // Zero-latency exit from active feature / theme_set
    if (routed.action === 'feature_exit') {
      const exited = await featureService.exitFeature({ queueIds, planService });
      const settings = state.getSettings();
      const host = radioEngine.getActiveHost(settings);
      const say = '好，这一段专场先收尾，我们顺着余韵回到日常电台频段。';
      const parts = await tts.synthesizeParts(say, host.id, {
        ttsEnabled: settings.ttsEnabled,
        customSpeaker: settings.customSpeaker,
      });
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
      return res.json({
        dj: djMsg,
        host: hosts.toPublicHost(host),
        featureEnded: { ended: true, featureId: exited.featureId, reason: 'exited' },
        messages,
      });
    }

    // Explicit artist / album feature or themed long set
    if (routed.action === 'feature') {
      state.appendMessage({ role: 'user', text: message });
      const featRes = await featureService.startFeature(
        { kind: routed.kind, query: routed.query, nowPlaying },
        { planService }
      );
      if (!featRes.notFound && !featRes.aborted && featRes.dj) {
        const messages = state.appendMessage(featRes.dj);
        radioEngine.recordPacingOutcome({
          spoke: Boolean(featRes.dj.say),
          segmentType: featRes.dj.segmentType || 'cold_open',
          textLength: String(featRes.dj.say || '').length,
        });
        return res.json({
          feature: featRes.feature,
          dj: featRes.dj,
          tracks: featRes.tracks,
          host: featRes.host,
          messages,
        });
      }
      // If artist/album wasn't found, fall through to DJ chat so host explains gracefully
    }

    const settings = state.getSettings();
    const time = brain.getTimeContext();
    const host = radioEngine.selectNextHost(settings, time.slotId);
    const weather = await radioEngine.fetchWeatherSafe(settings, { timeoutMs: 3500 });

    if (routed.action !== 'feature') {
      state.appendMessage({ role: 'user', text: message });
    }

    // Mid-session tweak while inside a themed long set updates themeAnchor without exiting
    const activeTheme = featureService.getThemeAnchor();
    if (activeTheme && routed.mode === 'music' && !routed.suggestSeries && routed.action !== 'feature') {
      const nudged = await featureService.nudgeThemeSet(message, { queueIds });
      if (nudged && nudged.tracks.length) {
        const parts = await tts.synthesizeParts(nudged.partsText || nudged.say, host.id, {
          ttsEnabled: settings.ttsEnabled,
          customSpeaker: settings.customSpeaker,
        });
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
          tracks: nudged.tracks,
          ttsUrl: parts[0]?.ttsUrl || '',
          voice: parts[0]?.voice || host.label,
        };
        const messages = state.appendMessage(djMsg);
        return res.json({
          feature: nudged.feature,
          dj: djMsg,
          tracks: nudged.tracks,
          host: hosts.toPublicHost(host),
          weather,
          messages,
        });
      }
    }

    let featureEnded = { ended: false };
    if (routed.mode === 'music' && !routed.suggestSeries) {
      featureEnded = featureService.endActive('preempted');
      radioEngine.recordManualTune();
    }

    const moodQuads = getEffectiveMoodQuads();
    const mood = brain.describeMoodCoord(settings?.moodCoord?.x, settings?.moodCoord?.y, moodQuads);
    const { songs, plays, rotationCtx, discoveryPool, candidateSet } =
      routed.mode === 'speech-only' || routed.suggestSeries
        ? { songs: state.getSongs(), plays: state.getPlays(), rotationCtx: null, discoveryPool: [], candidateSet: null }
        : await prepareSelectionContext({ mood, moodQuads, queueIds, settings });

    const ai = await brain.chatWithDJ({
      message,
      host,
      weather,
      taste: state.getTaste(),
      routines: state.getRoutines(),
      moodRules: state.getMoodRules(),
      moodQuads,
      songs,
      settings,
      nowPlaying,
      recentMessages: state.getMessages(),
      recentPlays: plays,
      mode: routed.mode,
      suggestSeries: Boolean(routed.suggestSeries),
      themeAnchor: activeTheme,
      candidateText: candidateSet?.text || '',
      discoveryPool,
    });

    let tracks = [];
    let discoveryMeta = null;
    if (routed.mode !== 'speech-only' && !routed.suggestSeries && ai.action === 'play' && (ai.tracks || []).length) {
      const sel = await resolveTracksUnified({
        rawTracks: ai.tracks || [],
        candidateSet,
        songs,
        rotationCtx,
        discoveryMode: settings.discoveryMode || 'balanced',
        discoveryPool,
        targetCount: Math.max(3, Math.min(4, (ai.tracks || []).length)),
        explicitText: message,
      });
      tracks = sel.tracks;
      discoveryMeta = sel.discovery;
    }

    const parts = await tts.synthesizeParts(
      ai.parts && ai.parts.length ? ai.parts : ai.say,
      host.id,
      {
        ttsEnabled: settings.ttsEnabled,
        customSpeaker: settings.customSpeaker,
      }
    );

    if (settings.persona !== host.id) {
      state.updateSettings({ persona: host.id });
    }

    const seriesOptions = Array.isArray(ai.seriesOptions) ? ai.seriesOptions : [];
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
      action: routed.mode === 'speech-only' || seriesOptions.length ? 'chat' : ai.action || 'chat',
      tracks,
      seriesOptions,
      ttsUrl: parts[0]?.ttsUrl || '',
      voice: parts[0]?.voice || host.label,
    };
    const messages = state.appendMessage(djMsg);
    radioEngine.recordPacingOutcome({
      spoke: Boolean(djMsg.say),
      segmentType: djMsg.segmentType,
      textLength: String(djMsg.say || '').length,
    });

    let readyBridges = {};
    if (tracks.length) {
      triggerPreloadSafe(tracks.slice(0, 3));
      const prep = radioEngine.prepareBridgesForQueue({
        tracks,
        startIndex: 0,
        settings,
        weather,
      });
      readyBridges = prep.ready || {};
    }

    res.json({
      dj: djMsg,
      seriesOptions,
      host: hosts.toPublicHost(host),
      weather,
      readyBridges,
      messages,
      ...(discoveryMeta ? { discovery: discoveryMeta } : {}),
      ...(featureEnded.ended ? { featureEnded } : {}),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/chat/clear', (req, res) => {
  state.clearMessages();
  radioEngine.resetPacingState();
  res.json({ ok: true });
});

// --- TTS Audition Preview, Caller Hotline & Direct Speak ---
app.post('/api/tts/preview', async (req, res) => {
  try {
    const settings = state.getSettings();
    const targetId = req.body?.hostId || req.body?.persona || settings.pinnedHost || settings.persona;
    const customSpeaker =
      typeof req.body?.customSpeaker === 'string' ? req.body.customSpeaker.trim() : '';
    const host = hosts.getHost(targetId);

    const result = await tts.synthesize(host.sampleText, host.id, { customSpeaker });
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
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/tts/caller', async (req, res) => {
  try {
    const text = String(req.body?.text || '').trim();
    if (!text) return res.status(400).json({ error: '文本为空' });
    const settings = state.getSettings();
    const lang = req.body?.djLanguage || settings.djLanguage || 'zh';
    const result = await tts.synthesizeCaller(text, lang);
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
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/tts/speak', async (req, res) => {
  try {
    const text = String(req.body?.text || '').trim();
    const settings = state.getSettings();
    const targetId = req.body?.hostId || req.body?.persona || settings.pinnedHost || settings.persona;
    const customSpeaker =
      req.body?.customSpeaker !== undefined
        ? String(req.body.customSpeaker || '').trim()
        : settings.customSpeaker;
    const result = await tts.synthesize(text, targetId, { customSpeaker });
    if (!result) return res.status(400).json({ error: '语音合成未配置或文本为空' });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

function startServer(port = PORT) {
  const server = app.listen(port, () => {
    console.log(`[ChrisFM] 已启动: http://localhost:${server.address().port}`);
  });
  radioEngine.startBackgroundLoops();
  server.on('close', () => {
    radioEngine.stopBackgroundLoops();
  });
  return server;
}

if (require.main === module) {
  startServer();
}

module.exports = {
  app,
  startServer,
};
