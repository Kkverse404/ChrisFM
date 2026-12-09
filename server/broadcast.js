/**
 * [INPUT]: server/state.js, server/hosts.js, server/brain.js, server/tts.js, server/router.js, server/netease.js, server/memory.js, server/radio-engine.js, server/stations.js, server/candidates.js, server/selection.js, server/discovery.js, server/feature-service.js
 * [OUTPUT]: Authoritative shared live broadcast controller (listener presence auto-pause, non-preempting FIFO hotline & band-feature queue, outro+intro timed announcements, admin-only transport sync)
 * [POS]: Core server-driven shared FM station runtime for public H5 deployment (fm.kverse.cc)
 */

const state = require('./state');
const hosts = require('./hosts');
const brain = require('./brain');
const tts = require('./tts');
const router = require('./router');
const netease = require('./netease');
const memory = require('./memory');
const radioEngine = require('./radio-engine');
const stations = require('./stations');
const candidates = require('./candidates');
const selection = require('./selection');
const discovery = require('./discovery');

const DEFAULT_TRACK_DURATION_SEC = 215;
const MIN_TRACK_DURATION_SEC = 30;
const MAX_TRACK_DURATION_SEC = 1200;
const DEFAULT_OUTRO_LEAD_SEC = 14;
const MIN_OUTRO_TRACK_SEC = 42;
const DEFAULT_IDLE_GRACE_MS = 8000;
const MAX_HOTLINE_HISTORY = 30;
const MAX_HISTORY_TRACKS = 30;
const BAND_FEATURE_MAX_TRACKS = 4;
const MIN_QUEUE_BUFFER = 3;

function normalizeDurationSec(track) {
  if (!track) return DEFAULT_TRACK_DURATION_SEC;
  const msVal = Number(track.durationMs);
  const raw =
    Number(track.durationSec) ||
    (msVal > 0 ? msVal / 1000 : 0) ||
    (Number(track.duration) > 1000 ? Number(track.duration) / 1000 : Number(track.duration)) ||
    (Number(track.dt) > 1000 ? Number(track.dt) / 1000 : Number(track.dt)) ||
    0;
  if (!Number.isFinite(raw) || raw < MIN_TRACK_DURATION_SEC) return DEFAULT_TRACK_DURATION_SEC;
  return Math.min(MAX_TRACK_DURATION_SEC, Math.round(raw));
}

function normalizeBroadcastPartsAndUrls(rawParts, rawAudioUrls, fallbackText = '') {
  const urlsIn = Array.isArray(rawAudioUrls) ? rawAudioUrls.map((u) => String(u || '').trim()) : [];
  const partsOut = [];
  const urlsOut = [];
  if (Array.isArray(rawParts)) {
    for (let i = 0; i < rawParts.length; i++) {
      const item = rawParts[i];
      if (item && typeof item === 'object') {
        const txt = String(item.text || '').trim();
        if (!txt) continue;
        partsOut.push(txt);
        urlsOut.push(String(item.ttsUrl || urlsIn[i] || '').trim());
      } else {
        const txt = String(item || '').trim();
        if (!txt) continue;
        partsOut.push(txt);
        urlsOut.push(String(urlsIn[i] || '').trim());
      }
    }
  }
  if (!partsOut.length) {
    const clean = String(fallbackText || '').trim();
    if (clean) {
      partsOut.push(clean);
      urlsOut.push(String(urlsIn[0] || '').trim());
    }
  }
  return { parts: partsOut, audioUrls: urlsOut };
}

function normalizeLiveTrack(raw, meta = {}) {
  if (!raw || !raw.id) return null;
  return {
    id: String(raw.id),
    name: String(raw.name || '未知曲目'),
    artist: String(raw.artist || '未知艺人'),
    album: String(raw.album || ''),
    cover: String(raw.cover || ''),
    durationSec: normalizeDurationSec(raw),
    origin: meta.origin || raw.origin || 'station',
    hotlineId: meta.hotlineId ?? raw.hotlineId ?? null,
    requester: meta.requester ?? raw.requester ?? '',
    featureGroupId: meta.featureGroupId ?? raw.featureGroupId ?? null,
    featureLabel: meta.featureLabel ?? raw.featureLabel ?? '',
    featureBand: meta.featureBand ?? raw.featureBand ?? '',
    featureIndex: Number.isFinite(Number(meta.featureIndex ?? raw.featureIndex))
      ? Number(meta.featureIndex ?? raw.featureIndex)
      : null,
    featureTotal: Number.isFinite(Number(meta.featureTotal ?? raw.featureTotal))
      ? Number(meta.featureTotal ?? raw.featureTotal)
      : null,
    pendingOutro: meta.pendingOutro ?? raw.pendingOutro ?? null,
    pendingIntro: meta.pendingIntro ?? raw.pendingIntro ?? null,
  };
}

function toPublicTrack(t) {
  if (!t) return null;
  return {
    id: t.id,
    name: t.name,
    artist: t.artist,
    album: t.album,
    cover: t.cover,
    durationSec: t.durationSec,
    origin: t.origin || 'station',
    hotlineId: t.hotlineId || null,
    requester: t.requester || '',
    featureGroupId: t.featureGroupId || null,
    featureLabel: t.featureLabel || '',
    hasPendingBroadcast: Boolean(t.pendingIntro || t.pendingOutro),
  };
}

function isProtectedQueueItem(item) {
  if (!item) return false;
  return (
    item.origin === 'hotline' ||
    item.origin === 'feature_hotline' ||
    item.origin === 'admin_request' ||
    Boolean(item.hotlineId) ||
    Boolean(item.featureGroupId)
  );
}

/**
 * Pure non-preempting insertion index rule:
 * - Never interrupts currentTrack (this operates strictly on upcoming queue).
 * - If existing protected items (previous hotlines or band features) exist in queue,
 *   insert strictly AFTER the last protected item (never cut ahead of an old hotline
 *   and never split a band feature block).
 * - If no protected items exist yet, insert at index 0 so it airs right after the
 *   currently playing track finishes.
 */
function findHotlineInsertIndex(queue) {
  if (!Array.isArray(queue) || queue.length === 0) return 0;
  let lastProtected = -1;
  for (let i = 0; i < queue.length; i++) {
    if (isProtectedQueueItem(queue[i])) {
      lastProtected = i;
    }
  }
  return lastProtected >= 0 ? lastProtected + 1 : 0;
}

function detectBandOrFeatureRequest(message, localSongs = []) {
  const text = String(message || '').trim();
  if (!text) return null;

  // 1. Reuse router feature detection if explicit
  const routed = router.route(text);
  if (routed && (routed.action === 'feature' || routed.type === 'feature') && (routed.kind === 'artist' || routed.featureKind === 'artist') && routed.query) {
    return { kind: 'band_feature', query: routed.query.trim(), explicitFeature: true };
  }

  // 2. Explicit band/artist feature phrasing: "做一期XX特辑" / "想听XX乐队" / "来点XX的歌" / "听听XX"
  // Supports both Chinese names and multi-word English band names with spaces (e.g. "Pink Floyd 乐队特辑").
  const explicitPatterns = [
    /(?:做一期|来一期|播一期|放一期|来个|做个)\s*[《「]?([^，。！？,.!?《》「」\r\n]{2,32}?)[》」]?\s*(?:乐队|歌手|艺人)?(?:的)?(?:特辑|专场|合集|精选)/i,
    /(?:想听|要听|听听|来点|放点|播点|点播|安排(?:一下|点)?)\s*[《「]?([^，。！？,.!?《》「」\r\n]{2,32}?)[》」]?\s*(?:乐队|组合|主唱)(?:的歌|特辑|专场)?/i,
    /[《「]?([^，。！？,.!?《》「」\r\n]{2,28}?)[》」]?\s*乐队(?:特辑|专场|的歌)?/i,
  ];
  for (const re of explicitPatterns) {
    const m = text.match(re);
    if (m && m[1]) {
      const q = m[1]
        .replace(/^(?:想听|要听|听听|来点|放点|播点|点播|做一期|来一期|播一期|放一期|安排(?:一下|点)?)\s*/i, '')
        .replace(/(?:的歌|的曲子|的音乐|吧|啊|呀|呢)$/g, '')
        .trim();
      if (q && q.length >= 2) {
        return { kind: 'band_feature', query: q, explicitFeature: true };
      }
    }
  }

  // 3. Match a known artist/band from the user's library when user asks to listen to them
  if (/(?:想听|要听|点播|来点|放点|放一?首|听听|播点|安排)/.test(text) && Array.isArray(localSongs) && localSongs.length) {
    const artistCounts = new Map();
    for (const s of localSongs) {
      const parts = memory.splitTrackArtists(s.artist || '');
      for (const a of parts) {
        if (a.length < 2) continue;
        artistCounts.set(a, (artistCounts.get(a) || 0) + 1);
      }
    }
    const lowerText = text.toLowerCase();
    // Prefer longest matching artist name to avoid substring collisions
    const matched = [...artistCounts.entries()]
      .filter(([artist]) => lowerText.includes(artist.toLowerCase()))
      .sort((a, b) => b[0].length - a[0].length || b[1] - a[1]);
    if (matched.length > 0) {
      const [artistName, count] = matched[0];
      const wantsFeature =
        /特辑|专场|乐队|多放|几首|连播|来点|放点/.test(text) || count >= 3;
      if (wantsFeature) {
        return { kind: 'band_feature', query: artistName, explicitFeature: /特辑|专场|乐队/.test(text) };
      }
    }
  }

  return null;
}

function splitBroadcastIntoOutroAndIntro(broadcastPayload) {
  if (!broadcastPayload) return { outro: null, intro: null };
  const parts = Array.isArray(broadcastPayload.parts)
    ? broadcastPayload.parts.map((p) => String(p || '').trim()).filter(Boolean)
    : [];
  const audioUrls = Array.isArray(broadcastPayload.audioUrls) ? broadcastPayload.audioUrls : [];
  const fullText = String(broadcastPayload.text || parts.join(' ')).trim();
  if (!fullText && parts.length === 0) return { outro: null, intro: null };

  // Two or more sentences: part[0] airs during previous track's outro (tail cue),
  // remaining parts air cleanly at the start of the next track (intro).
  if (parts.length >= 2) {
    const outroPart = parts[0];
    const introParts = parts.slice(1);
    const outroUrls = audioUrls.length >= 1 ? [audioUrls[0]] : [];
    const introUrls = audioUrls.length >= 2 ? audioUrls.slice(1) : [];
    return {
      outro: {
        ...broadcastPayload,
        kind: 'outro',
        text: outroPart,
        parts: [outroPart],
        audioUrls: outroUrls,
        durationSec: Math.max(4, Math.min(14, Math.ceil(outroPart.length / 4.2))),
      },
      intro: {
        ...broadcastPayload,
        kind: 'intro',
        text: introParts.join(' '),
        parts: introParts,
        audioUrls: introUrls,
        durationSec: Math.max(4, Math.min(28, Math.ceil(introParts.join(' ').length / 4.2))),
        fullFallback: {
          ...broadcastPayload,
          kind: 'intro',
          text: fullText,
          parts,
          audioUrls,
          durationSec: Math.max(5, Math.min(35, Math.ceil(fullText.length / 4.2))),
        },
      },
    };
  }

  // Single short sentence: air at next track intro (and still allow a gentle tail mention if caller present)
  return {
    outro: null,
    intro: {
      ...broadcastPayload,
      kind: 'intro',
      text: fullText,
      parts: parts.length ? parts : [fullText],
      audioUrls,
      durationSec: Math.max(4, Math.min(24, Math.ceil(fullText.length / 4.2))),
      fullFallback: null,
    },
  };
}

class LiveBroadcastController {
  constructor(deps = {}) {
    this.deps = {
      state: deps.state || state,
      hosts: deps.hosts || hosts,
      brain: deps.brain || brain,
      tts: deps.tts || tts,
      netease: deps.netease || netease,
      memory: deps.memory || memory,
      radioEngine: deps.radioEngine || radioEngine,
      stations: deps.stations || stations,
      candidates: deps.candidates || candidates,
      selection: deps.selection || selection,
      discovery: deps.discovery || discovery,
      now: deps.now || (() => Date.now()),
    };

    this.idleGraceMs = Number.isFinite(deps.idleGraceMs) ? deps.idleGraceMs : DEFAULT_IDLE_GRACE_MS;
    this.outroLeadSec = Number.isFinite(deps.outroLeadSec) ? deps.outroLeadSec : DEFAULT_OUTRO_LEAD_SEC;
    this.tickIntervalMs = Number.isFinite(deps.tickIntervalMs) ? deps.tickIntervalMs : 1000;

    this.status = 'paused_idle'; // 'paused_idle' | 'playing' | 'paused_admin'
    this.currentTrack = null;
    this.trackStartedAtMs = 0;
    this.pausedOffsetSec = 0;
    this.currentTrackOutroFired = false;
    this.queue = [];
    this.history = [];
    this.listeners = new Map();
    this.hotlineEntries = [];
    this.activeBroadcast = null;
    this.broadcastSeq = 0;
    this.hotlineSeq = 0;
    this.stateRevision = 0;
    this.featureStoryMemory = new Map();

    this._idleTimer = null;
    this._tickTimer = null;
    this._tickInFlight = false;
    this._advancingPromise = null;
    this._hotlineChain = Promise.resolve();
    this._startingPromise = null;
    this._refillingPromise = null;
    this._preparingBridgeKeys = new Set();
    this._openingInFlight = false;
    this.autoStationDj =
      typeof deps.autoStationDj === 'boolean'
        ? deps.autoStationDj
        : process.env.CHRISFM_DISABLE_BACKGROUND !== '1' && process.env.NODE_ENV !== 'test';
  }

  _now() {
    return this.deps.now();
  }

  _emit(type, payload) {
    try {
      this.deps.radioEngine.emitEvent(type, payload);
    } catch {
      // Ignore SSE emit failures
    }
  }

  getListenerCount() {
    return this.listeners.size;
  }

  getListenersSummary() {
    const list = [];
    for (const l of this.listeners.values()) {
      list.push({
        id: l.id,
        role: l.role,
        nickname: l.nickname || (l.role === 'admin' ? '电台主理人' : '听众'),
      });
    }
    return {
      count: list.length,
      listeners: list.slice(0, 20),
    };
  }

  getCurrentPositionSec(now = this._now()) {
    if (!this.currentTrack) return 0;
    if (this.status !== 'playing') {
      return Math.max(0, Math.min(this.currentTrack.durationSec, this.pausedOffsetSec));
    }
    const elapsed = Math.max(0, (now - this.trackStartedAtMs) / 1000);
    return Math.min(this.currentTrack.durationSec, elapsed);
  }

  getSnapshot(now = this._now()) {
    const activeBroadcast =
      this.activeBroadcast && now - this.activeBroadcast.startedAtMs <= (this.activeBroadcast.durationSec + 8) * 1000
        ? {
            ...this.activeBroadcast,
            elapsedSec: Math.max(0, (now - this.activeBroadcast.startedAtMs) / 1000),
          }
        : null;

    return {
      revision: this.stateRevision,
      serverNowMs: now,
      status: this.status,
      listenerCount: this.listeners.size,
      listeners: this.getListenersSummary().listeners,
      currentTrack: toPublicTrack(this.currentTrack),
      positionSec: Number(this.getCurrentPositionSec(now).toFixed(2)),
      durationSec: this.currentTrack ? this.currentTrack.durationSec : 0,
      queue: this.queue.slice(0, 24).map(toPublicTrack),
      queueLength: this.queue.length,
      hotlineQueue: this.hotlineEntries
        .filter((h) => h.status === 'preparing' || h.status === 'queued' || h.status === 'airing')
        .slice(0, 12),
      recentHotlines: this.hotlineEntries.slice(0, 12),
      activeBroadcast,
    };
  }

  _broadcastState() {
    this.stateRevision += 1;
    this._emit('live-state', this.getSnapshot());
  }

  _ensureTickLoop() {
    if (this.status !== 'playing' || this.listeners.size === 0) {
      this._stopTickLoop();
      return;
    }
    if (this._tickTimer) return;
    this._tickTimer = setInterval(() => {
      this.tick().catch(() => {});
    }, this.tickIntervalMs);
    if (typeof this._tickTimer.unref === 'function') this._tickTimer.unref();
  }

  _stopTickLoop() {
    if (this._tickTimer) {
      clearInterval(this._tickTimer);
      this._tickTimer = null;
    }
  }

  _clearIdleTimer() {
    if (this._idleTimer) {
      clearTimeout(this._idleTimer);
      this._idleTimer = null;
    }
  }

  registerListener({ clientId, role = 'listener', nickname = '', ip = '', connToken = '' } = {}) {
    const id = String(clientId || `l_${this._now()}_${Math.random().toString(36).slice(2, 7)}`);
    const prevCount = this.listeners.size;
    this.listeners.set(id, {
      id,
      role,
      nickname: nickname || (role === 'admin' ? '电台主理人' : '听众'),
      ip,
      connToken: String(connToken || ''),
      connectedAt: this._now(),
      lastSeen: this._now(),
    });
    this._clearIdleTimer();
    this._emit('listeners-updated', this.getListenersSummary());

    // Auto-resume from idle pause when first listener arrives
    if (prevCount === 0 && this.status === 'paused_idle') {
      if (this.currentTrack) {
        this._resumeInternal('listener_joined');
      } else {
        this.ensureInitialPlayback().catch(() => {});
      }
    } else if (this.status === 'playing') {
      this._ensureTickLoop();
    }

    return id;
  }

  updateListenerNickname(clientId, nickname) {
    const entry = this.listeners.get(clientId);
    if (!entry) return false;
    entry.nickname = nickname || entry.nickname;
    entry.lastSeen = this._now();
    this._emit('listeners-updated', this.getListenersSummary());
    return true;
  }

  unregisterListener(clientId, connToken = '') {
    const existing = this.listeners.get(clientId);
    if (!existing) return;
    if (connToken && existing.connToken && existing.connToken !== String(connToken)) {
      // Stale SSE socket closed after a newer reconnect already replaced this clientId
      return;
    }
    this.listeners.delete(clientId);
    this._emit('listeners-updated', this.getListenersSummary());

    if (this.listeners.size === 0 && this.status === 'playing') {
      this._clearIdleTimer();
      const doIdlePause = () => {
        this._idleTimer = null;
        if (this.listeners.size > 0 || this.status !== 'playing') return;
        this.pausedOffsetSec = this.getCurrentPositionSec();
        this.status = 'paused_idle';
        this.activeBroadcast = null;
        this._stopTickLoop();
        this._broadcastState();
      };
      if (this.idleGraceMs <= 0) {
        doIdlePause();
      } else {
        this._idleTimer = setTimeout(doIdlePause, this.idleGraceMs);
        if (typeof this._idleTimer.unref === 'function') this._idleTimer.unref();
      }
    }
  }

  _resumeInternal() {
    if (!this.currentTrack) return;
    const now = this._now();
    this.status = 'playing';
    this.trackStartedAtMs = now - this.pausedOffsetSec * 1000;
    this._ensureTickLoop();
    this._broadcastState();
    this._prepareNextStationBridge().catch(() => {});
  }

  async _fetchStationTracks(count = 6) {
    const { state: st, stations: stationMod, candidates: candMod, selection: selMod, memory: memMod, discovery: discMod, radioEngine: re } = this.deps;
    const settings = st.getSettings();
    const songs = st.getSongs();
    const playlists = st.getPlaylists();
    const blocklist = memMod.getBlocklist();
    if (!songs.length) return [];

    const activeStationId = stationMod.isValidStationId(settings.activeStationId) ? settings.activeStationId : 'now';
    const stationsData = st.getStations() || stationMod.buildProvisionalStations({ songs, playlists });
    const station = stationMod.findStationById(stationsData, activeStationId);
    const excludeIds = new Set();
    if (this.currentTrack?.id) excludeIds.add(String(this.currentTrack.id));
    for (const q of this.queue) excludeIds.add(String(q.id));

    let discoveryPool = [];
    if (activeStationId === 'fresh' || (settings.discoveryMode || 'balanced') !== 'library_only') {
      if (st.getCookie()) {
        try {
          const disc = await discMod.getDiscoveryPool({
            stationId: activeStationId,
            station,
            songs,
            plays: st.getPlays(),
            audioCacheApi: re.getAudioCacheModule(),
          });
          discoveryPool = disc?.tracks || [];
        } catch {
          discoveryPool = [];
        }
      }
    }

    const candidateSet = candMod.buildCandidateSet({
      songs,
      station,
      stationsData,
      trackTags: st.getTrackTags(),
      discoveryPool,
      discoveryMode: activeStationId === 'fresh' ? 'explore' : settings.discoveryMode || 'balanced',
      blocklist,
      limits: { library: activeStationId === 'fresh' ? 0 : 40, discovery: 20 },
    });

    const pool = [...(candidateSet.library || []), ...(candidateSet.discovery || [])]
      .map((c) => c.track)
      .filter((t) => t && !excludeIds.has(String(t.id)) && !memMod.isTrackBlocked(t, blocklist));

    const audioCache = re.getAudioCacheModule();
    const isPlayableFn =
      audioCache && typeof audioCache.isTrackPlayable === 'function' ? audioCache.isTrackPlayable : async () => true;

    const resolved = await selMod.resolveSelection({
      rawTracks: pool.slice(0, count * 2),
      candidateSet,
      songs,
      discoveryMode: activeStationId === 'fresh' ? 'explore' : settings.discoveryMode || 'balanced',
      discoveryPool,
      targetCount: count,
      isPlayableFn,
      blocklist,
    });

    const picked = (resolved?.tracks || []).map((t) => normalizeLiveTrack(t, { origin: 'station' })).filter(Boolean);
    if (picked.length > 0) return picked;

    // Cold-start high-pop fallback when discovery/station pool is empty
    const cold = stationMod.pickColdStartTracks(songs, {
      playlists,
      count,
      excludeIds,
      blocklist,
    });
    return cold.map((t) => normalizeLiveTrack(t, { origin: 'station' })).filter(Boolean);
  }

  async ensureInitialPlayback() {
    if (this.currentTrack) {
      if (this.status === 'paused_idle' && this.listeners.size > 0) {
        this._resumeInternal();
      }
      return this.getSnapshot();
    }
    if (this._startingPromise) return this._startingPromise;
    this._startingPromise = (async () => {
      const re = this.deps.radioEngine;
      const settings = this.deps.state.getSettings();
      let prewarmed = null;
      let tracks = [];
      if (this.autoStationDj && settings.autoDj !== false && typeof re.consumePrewarmed === 'function') {
        const slotId =
          typeof this.deps.brain?.getTimeContext === 'function' ? this.deps.brain.getTimeContext().slotId : undefined;
        const candidate = re.consumePrewarmed({
          djLanguage: settings.djLanguage || 'zh',
          pinnedHost: settings.pinnedHost || '',
          slotId,
        });
        if (candidate && Array.isArray(candidate.tracks) && candidate.tracks.length) {
          const normalizedPre = candidate.tracks
            .map((t) => normalizeLiveTrack(t, { origin: 'station' }))
            .filter(Boolean);
          if (normalizedPre.length) {
            prewarmed = candidate;
            tracks = normalizedPre;
          }
        }
      }
      if (!tracks.length) {
        tracks = await this._fetchStationTracks(6);
      }
      if (!tracks.length) return this.getSnapshot();
      const first = tracks.shift();
      this.currentTrack = first;
      this.queue = tracks;
      this.pausedOffsetSec = 0;
      this.currentTrackOutroFired = false;
      re.setNowPlaying(first);
      if (this.listeners.size > 0) {
        this.status = 'playing';
        this.trackStartedAtMs = this._now();
        this._ensureTickLoop();
      } else {
        this.status = 'paused_idle';
      }
      this._preloadAhead();
      this._broadcastState();
      this._prepareOpeningBroadcast(first, prewarmed).catch(() => {});
      this._prepareNextStationBridge().catch(() => {});
      return this.getSnapshot();
    })().finally(() => {
      this._startingPromise = null;
    });
    return this._startingPromise;
  }

  _preloadAhead() {
    const audioCache = this.deps.radioEngine.getAudioCacheModule();
    if (!audioCache || typeof audioCache.preloadTracks !== 'function') return;
    const toPreload = [this.currentTrack, ...this.queue.slice(0, 2)].filter(Boolean);
    if (toPreload.length) {
      try {
        audioCache.preloadTracks(toPreload);
      } catch {
        // non-fatal
      }
    }
  }

  async _ensureQueueBuffer() {
    if (this.queue.length >= MIN_QUEUE_BUFFER || this._refillingPromise) return;
    this._refillingPromise = (async () => {
      const more = await this._fetchStationTracks(5);
      const existing = new Set([this.currentTrack?.id, ...this.queue.map((t) => t.id)].filter(Boolean).map(String));
      for (const t of more) {
        if (!existing.has(String(t.id))) {
          this.queue.push(t);
          existing.add(String(t.id));
        }
      }
      this._preloadAhead();
      this._prepareNextStationBridge().catch(() => {});
    })()
      .catch(() => {})
      .finally(() => {
        this._refillingPromise = null;
      });
    return this._refillingPromise;
  }

  _emitBroadcastSegment(segment, trackId = null) {
    if (!segment) return null;
    const { parts, audioUrls } = normalizeBroadcastPartsAndUrls(segment.parts, segment.audioUrls, segment.text);
    const cleanText = String(segment.text || parts.join(' ')).trim();
    if (!cleanText && !parts.length) return null;

    this.broadcastSeq += 1;
    const payload = {
      id: `bc_${this.broadcastSeq}_${this._now()}`,
      kind: segment.kind || 'intro',
      host: segment.host || null,
      segmentTitle: segment.segmentTitle || '',
      text: cleanText,
      parts,
      audioUrls,
      callerName: segment.callerName || '',
      isHotline: Boolean(segment.isHotline),
      hotlineId: segment.hotlineId || null,
      featureLabel: segment.featureLabel || '',
      forTrackId: trackId || null,
      startedAtMs: this._now(),
      durationSec: Number(segment.durationSec) || Math.max(5, Math.ceil(cleanText.length / 4.2)),
    };
    this.activeBroadcast = payload;
    this._emit('live-broadcast', payload);
    if (payload.text && !segment.skipAppendMessage) {
      try {
        const structuredParts = payload.parts.map((text, idx) => ({
          text,
          ttsUrl: payload.audioUrls[idx] || '',
          voice: payload.host?.label || payload.host?.name || '',
          hostId: payload.host?.id || '',
          hostName: payload.host?.name || '',
        }));
        this.deps.state.appendMessage({
          role: 'dj',
          say: payload.text,
          parts: structuredParts,
          audioUrls: payload.audioUrls,
          ttsUrl: payload.audioUrls[0] || '',
          segmentTitle: payload.segmentTitle,
          segmentType: payload.isHotline ? 'hotline' : 'bridge',
          hostId: payload.host?.id || '',
          hostName: payload.host?.name || '',
          callerName: payload.callerName || '',
          createdAt: this._now(),
        });
      } catch {
        // non-fatal
      }
    }
    return payload;
  }

  async _prepareOpeningBroadcast(firstTrack, prewarmed = null) {
    if (!this.autoStationDj || !firstTrack || this._openingInFlight) return;
    if (this.listeners.size === 0 || this.status !== 'playing' || this.activeBroadcast) return;
    const re = this.deps.radioEngine;
    const st = this.deps.state;
    const hostMod = this.deps.hosts;
    const settings = st.getSettings();
    if (settings.autoDj === false) return;
    if (typeof re.isQuietActive === 'function' && re.isQuietActive(settings)) return;
    if (typeof re.isSleepStopped === 'function' && re.isSleepStopped()) return;

    this._openingInFlight = true;
    try {
      const host = (prewarmed?.host && prewarmed.host.id ? prewarmed.host : null) || re.getActiveHost(settings);
      const publicHost = hostMod.toPublicHost(host);
      let parts = [];
      let audioUrls = [];
      let segmentTitle = '';
      let sayText = '';

      if (prewarmed?.ai && (prewarmed.ai.say || (Array.isArray(prewarmed.parts) && prewarmed.parts.length))) {
        const norm = normalizeBroadcastPartsAndUrls(
          prewarmed.parts,
          [],
          prewarmed.ai.say || prewarmed.ai.reply || ''
        );
        parts = norm.parts;
        audioUrls = norm.audioUrls;
        sayText = String(prewarmed.ai.say || parts.join(' ')).trim();
        segmentTitle = prewarmed.ai.segmentTitle || '';
      }

      if (!parts.length && typeof this.deps.brain?.openStation === 'function') {
        const weather = re.getCachedWeather(settings);
        const ai = await this.deps.brain.openStation({
          host,
          weather,
          songs: [firstTrack, ...this.queue.slice(0, 4)],
          playlists: st.getPlaylists(),
          taste: typeof st.getTaste === 'function' ? st.getTaste() : '',
          routines: typeof st.getRoutines === 'function' ? st.getRoutines() : '',
          moodRules: typeof st.getMoodRules === 'function' ? st.getMoodRules() : '',
          settings,
          recentMessages: typeof st.getMessages === 'function' ? st.getMessages() : [],
        });
        if (ai && ai.segmentType !== 'silence' && ((Array.isArray(ai.parts) && ai.parts.length) || ai.say)) {
          const rawList = Array.isArray(ai.parts) && ai.parts.length ? ai.parts : [ai.say];
          parts = rawList.map((p) => String(p || '').trim()).filter(Boolean);
          sayText = String(ai.say || parts.join(' ')).trim();
          segmentTitle = ai.segmentTitle || '';
          if (this.listeners.size === 0 || this.status !== 'playing') return;
          audioUrls = await this._synthesizePartsSafe(parts, host, settings);
        }
      }

      if (!parts.length) return;
      if (this.listeners.size === 0 || this.status !== 'playing') return;
      // Only air if we are still on the opening track within the first 25s and no broadcast aired yet
      if (!this.currentTrack || String(this.currentTrack.id) !== String(firstTrack.id)) return;
      if (this.activeBroadcast || this.getCurrentPositionSec() > 25) return;

      this._emitBroadcastSegment(
        {
          kind: 'intro',
          host: publicHost,
          segmentTitle,
          text: sayText,
          parts,
          audioUrls,
          durationSec: Math.max(5, Math.min(35, Math.ceil(sayText.length / 4.2))),
        },
        firstTrack.id
      );
      if (typeof re.recordPacingOutcome === 'function') {
        re.recordPacingOutcome({ spoke: true, segmentType: 'cold_open', textLength: sayText.length });
      }
      this._broadcastState();
    } catch (err) {
      console.warn(`[ChrisFM Broadcast] 开场播报准备失败: ${err?.message || err}`);
    } finally {
      this._openingInFlight = false;
    }
  }

  async _prepareNextStationBridge() {
    if (!this.autoStationDj || !this.currentTrack || !this.queue.length) return;
    if (this.listeners.size === 0 || this.status !== 'playing') return;
    const prevTrack = this.currentTrack;
    const nextTrack = this.queue[0];
    if (!prevTrack?.id || !nextTrack?.id) return;
    // Never overwrite already-prepared broadcasts
    if (nextTrack.pendingOutro || nextTrack.pendingIntro) return;

    // Detect ongoing band-feature continuation or closing transition
    const isFeatureContinuation = Boolean(
      nextTrack.featureGroupId &&
      nextTrack.origin === 'feature_hotline' &&
      Number(nextTrack.featureIndex) > 0
    );
    const isFeatureClosing = Boolean(
      !isProtectedQueueItem(nextTrack) &&
      prevTrack.featureGroupId &&
      prevTrack.featureGroupId !== nextTrack.featureGroupId
    );
    if (isProtectedQueueItem(nextTrack) && !isFeatureContinuation) return;

    const re = this.deps.radioEngine;
    if (typeof re.generateAndStoreSingleBridge !== 'function') return;

    const st = this.deps.state;
    const settings = st.getSettings();
    if (settings.autoDj === false) return;
    if (typeof re.isQuietActive === 'function' && re.isQuietActive(settings)) return;
    if (typeof re.isSleepStopped === 'function' && re.isSleepStopped()) return;

    const key = `${prevTrack.id}->${nextTrack.id}`;
    if (this._preparingBridgeKeys.has(key)) return;
    this._preparingBridgeKeys.add(key);

    let featureContext = null;
    let activeFeatureGroupId = null;
    if (isFeatureContinuation) {
      activeFeatureGroupId = nextTrack.featureGroupId;
      const mem = this.featureStoryMemory.get(activeFeatureGroupId);
      featureContext = {
        bandName: nextTrack.featureBand || mem?.bandName || nextTrack.artist || '',
        chapterIndex: Number(nextTrack.featureIndex) || 1,
        totalTracks: Number(nextTrack.featureTotal) || mem?.totalTracks || 0,
        previousBeats: mem ? [...mem.beats] : [],
        isClosing: false,
      };
    } else if (isFeatureClosing) {
      activeFeatureGroupId = prevTrack.featureGroupId;
      const mem = this.featureStoryMemory.get(activeFeatureGroupId);
      if (mem) {
        featureContext = {
          bandName: prevTrack.featureBand || mem.bandName || prevTrack.artist || '',
          chapterIndex: mem.totalTracks || 1,
          totalTracks: mem.totalTracks || 0,
          previousBeats: [...mem.beats],
          isClosing: true,
        };
      }
    }

    try {
      const weather = re.getCachedWeather(settings);
      const bridge = await re.generateAndStoreSingleBridge({
        prevTrack,
        nextTrack,
        settings,
        weather,
        ...(featureContext ? { featureContext } : {}),
      });
      if (!bridge) return;
      const isSilence =
        bridge.segmentType === 'silence' ||
        (!(bridge.parts && bridge.parts.length) && !String(bridge.say || '').trim());
      if (isSilence) {
        if (typeof re.recordPacingOutcome === 'function') {
          re.recordPacingOutcome({ spoke: false, segmentType: 'silence', textLength: 0 });
        }
        return;
      }

      // Re-verify nextTrack is still upcoming and untouched
      const liveNext = this.queue.find((t) => String(t.id) === String(nextTrack.id));
      if (!liveNext || liveNext.pendingOutro || liveNext.pendingIntro) return;

      const { parts, audioUrls } = normalizeBroadcastPartsAndUrls(bridge.parts, [], bridge.say);
      if (!parts.length) return;

      if (activeFeatureGroupId && this.featureStoryMemory.has(activeFeatureGroupId)) {
        const mem = this.featureStoryMemory.get(activeFeatureGroupId);
        if (isFeatureClosing) {
          this.featureStoryMemory.delete(activeFeatureGroupId);
        } else {
          mem.beats.push(String(bridge.say || parts.join(' ')).slice(0, 160));
          if (mem.beats.length > 6) mem.beats.shift();
        }
      }

      const hostObj =
        (bridge.hostId && typeof this.deps.hosts?.getHost === 'function'
          ? this.deps.hosts.toPublicHost(this.deps.hosts.getHost(bridge.hostId))
          : null) || this.deps.hosts.toPublicHost(re.getActiveHost(settings));

      const { outro, intro } = splitBroadcastIntoOutroAndIntro({
        host: hostObj,
        segmentTitle: bridge.segmentTitle || (featureContext ? `特辑续讲 · ${featureContext.bandName}` : ''),
        text: bridge.say || parts.join(' '),
        parts,
        audioUrls,
        isHotline: false,
        featureLabel: isFeatureContinuation ? liveNext.featureLabel || '' : '',
      });
      liveNext.pendingOutro = outro;
      liveNext.pendingIntro = intro;
      if (typeof re.recordPacingOutcome === 'function') {
        re.recordPacingOutcome({
          spoke: true,
          segmentType: bridge.segmentType || 'bridge',
          textLength: String(bridge.say || parts.join(' ')).length,
        });
      }
      this._broadcastState();
    } catch (err) {
      console.warn(`[ChrisFM Broadcast] 常规串场生成失败 (${key}): ${err?.message || err}`);
    } finally {
      this._preparingBridgeKeys.delete(key);
    }
  }

  async tick() {
    if (this._tickInFlight) return;
    if (this.status !== 'playing' || !this.currentTrack) return;
    if (this.listeners.size === 0) return;

    this._tickInFlight = true;
    try {
      const now = this._now();
      const pos = this.getCurrentPositionSec(now);
      const remaining = this.currentTrack.durationSec - pos;
      const nextTrack = this.queue[0] || null;

      // Phase 1: Outro cue near the end of current track (if track is long enough and next track has a queued outro broadcast)
      if (
        !this.currentTrackOutroFired &&
        nextTrack &&
        nextTrack.pendingOutro &&
        this.currentTrack.durationSec >= MIN_OUTRO_TRACK_SEC &&
        remaining <= this.outroLeadSec &&
        remaining > 2.5
      ) {
        this.currentTrackOutroFired = true;
        const outroSeg = nextTrack.pendingOutro;
        nextTrack.pendingOutro = null;
        if (nextTrack.hotlineId) {
          this._updateHotlineStatus(nextTrack.hotlineId, 'airing');
        }
        this._emitBroadcastSegment(outroSeg, nextTrack.id);
        this._broadcastState();
        return;
      }

      // Phase 2: Current track finished -> switch track and deliver intro broadcast
      if (remaining <= 0.35) {
        await this.advanceToNextTrack({ reason: 'ended' });
      }
    } finally {
      this._tickInFlight = false;
    }
  }

  _updateHotlineStatus(hotlineId, nextStatus) {
    if (!hotlineId) return;
    const entry = this.hotlineEntries.find((h) => h.id === hotlineId);
    if (!entry) return;
    entry.status = nextStatus;
    entry.updatedAt = this._now();
    this._emit('hotline-updated', {
      hotline: entry,
      hotlineQueue: this.hotlineEntries.filter((h) => h.status !== 'aired').slice(0, 12),
    });
  }

  async advanceToNextTrack({ reason = 'ended' } = {}) {
    if (this._advancingPromise) return this._advancingPromise;
    this._advancingPromise = this._advanceToNextTrackInternal({ reason }).finally(() => {
      this._advancingPromise = null;
    });
    return this._advancingPromise;
  }

  async _advanceToNextTrackInternal({ reason = 'ended' } = {}) {
    if (this.currentTrack) {
      this.history.unshift(this.currentTrack);
      if (this.history.length > MAX_HISTORY_TRACKS) this.history.length = MAX_HISTORY_TRACKS;
      try {
        this.deps.state.recordPlay(this.currentTrack);
      } catch {
        // non-fatal
      }
    }

    if (this.queue.length === 0) {
      await this._ensureQueueBuffer();
    }

    const next = this.queue.shift() || null;
    if (!next) {
      this.currentTrack = null;
      this.pausedOffsetSec = 0;
      this.status = 'paused_idle';
      this._stopTickLoop();
      this._broadcastState();
      return this.getSnapshot();
    }

    const outroWasAlreadyFired = this.currentTrackOutroFired;
    this.currentTrack = next;
    this.pausedOffsetSec = 0;
    this.currentTrackOutroFired = false;
    this.deps.radioEngine.setNowPlaying(next);

    if (this.listeners.size > 0 && this.status !== 'paused_admin') {
      this.status = 'playing';
      this.trackStartedAtMs = this._now();
      this._ensureTickLoop();
    }

    // Deliver queued intro broadcast at the start of the new track.
    // If outro did NOT fire (e.g. admin skipped early or short song), deliver fullFallback so nothing is lost.
    let introToAir = null;
    if (next.pendingIntro) {
      introToAir = !outroWasAlreadyFired && next.pendingIntro.fullFallback ? next.pendingIntro.fullFallback : next.pendingIntro;
      next.pendingIntro = null;
      next.pendingOutro = null;
    } else if (next.pendingOutro && !outroWasAlreadyFired) {
      introToAir = { ...next.pendingOutro, kind: 'intro' };
      next.pendingOutro = null;
    }

    if (next.hotlineId) {
      this._updateHotlineStatus(next.hotlineId, 'aired');
    }

    if (introToAir) {
      this._emitBroadcastSegment(introToAir, next.id);
    } else if (reason === 'admin_next' || reason === 'admin_jump') {
      this.activeBroadcast = null;
    }

    this._preloadAhead();
    this._broadcastState();
    this._ensureQueueBuffer().catch(() => {});
    this._prepareNextStationBridge().catch(() => {});
    return this.getSnapshot();
  }

  // --- Admin-Only Transport Controls ---
  async adminControl(action, payload = {}) {
    switch (action) {
      case 'play':
      case 'resume': {
        if (!this.currentTrack) {
          await this.ensureInitialPlayback();
        }
        if (this.currentTrack) {
          this.status = 'playing';
          this.trackStartedAtMs = this._now() - this.pausedOffsetSec * 1000;
          this._ensureTickLoop();
          this._broadcastState();
        }
        return this.getSnapshot();
      }
      case 'pause': {
        if (this.currentTrack) {
          this.pausedOffsetSec = this.getCurrentPositionSec();
        }
        this.status = 'paused_admin';
        this.activeBroadcast = null;
        this._stopTickLoop();
        this._broadcastState();
        return this.getSnapshot();
      }
      case 'next': {
        return await this.advanceToNextTrack({ reason: 'admin_next' });
      }
      case 'prev': {
        const prev = this.history.shift();
        if (!prev) {
          // Restart current track from 0
          this.pausedOffsetSec = 0;
          if (this.status === 'playing') this.trackStartedAtMs = this._now();
          this._broadcastState();
          return this.getSnapshot();
        }
        if (this.currentTrack) {
          this.queue.unshift(this.currentTrack);
        }
        this.currentTrack = prev;
        this.pausedOffsetSec = 0;
        this.currentTrackOutroFired = false;
        this.activeBroadcast = null;
        this.deps.radioEngine.setNowPlaying(prev);
        if (this.status === 'playing') this.trackStartedAtMs = this._now();
        this._broadcastState();
        return this.getSnapshot();
      }
      case 'jump': {
        const idx = Number(payload.index);
        if (!Number.isInteger(idx) || idx < 0 || idx >= this.queue.length) {
          return this.getSnapshot();
        }
        const [picked] = this.queue.splice(idx, 1);
        if (this.currentTrack) {
          this.history.unshift(this.currentTrack);
          if (this.history.length > MAX_HISTORY_TRACKS) this.history.length = MAX_HISTORY_TRACKS;
        }
        this.currentTrack = picked;
        this.pausedOffsetSec = 0;
        this.currentTrackOutroFired = false;
        this.deps.radioEngine.setNowPlaying(picked);
        if (this.status !== 'paused_admin' && this.listeners.size > 0) {
          this.status = 'playing';
          this.trackStartedAtMs = this._now();
          this._ensureTickLoop();
        }
        if (picked.pendingIntro || picked.pendingOutro) {
          const seg = picked.pendingIntro?.fullFallback || picked.pendingIntro || { ...picked.pendingOutro, kind: 'intro' };
          picked.pendingIntro = null;
          picked.pendingOutro = null;
          if (picked.hotlineId) this._updateHotlineStatus(picked.hotlineId, 'aired');
          this._emitBroadcastSegment(seg, picked.id);
        } else {
          this.activeBroadcast = null;
        }
        this._preloadAhead();
        this._broadcastState();
        return this.getSnapshot();
      }
      case 'seek': {
        if (!this.currentTrack) return this.getSnapshot();
        const targetSec = Math.max(0, Math.min(this.currentTrack.durationSec - 1, Number(payload.seconds) || 0));
        this.pausedOffsetSec = targetSec;
        if (this.status === 'playing') {
          this.trackStartedAtMs = this._now() - targetSec * 1000;
        }
        if (this.currentTrack.durationSec - targetSec > this.outroLeadSec + 2) {
          this.currentTrackOutroFired = false;
        }
        this._broadcastState();
        return this.getSnapshot();
      }
      default:
        return this.getSnapshot();
    }
  }

  /**
   * Sync admin-initiated start/tune/playlist/feature into the authoritative shared queue.
   * Preserves already-queued listener hotlines unless `replaceAll` is explicitly true.
   */
  syncFromAdminAction({ tracks = [], broadcast = null, replaceCurrent = true, preserveHotlines = true } = {}) {
    const normalized = (Array.isArray(tracks) ? tracks : [])
      .map((t) => normalizeLiveTrack(t, { origin: t?.origin || 'station' }))
      .filter(Boolean);
    if (!normalized.length) return this.getSnapshot();

    const preservedHotlines = preserveHotlines ? this.queue.filter(isProtectedQueueItem) : [];
    const seen = new Set(preservedHotlines.map((t) => String(t.id)));

    if (replaceCurrent) {
      if (this.currentTrack) {
        this.history.unshift(this.currentTrack);
        if (this.history.length > MAX_HISTORY_TRACKS) this.history.length = MAX_HISTORY_TRACKS;
      }
      const first = normalized.shift();
      this.currentTrack = first;
      this.pausedOffsetSec = 0;
      this.currentTrackOutroFired = false;
      this.deps.radioEngine.setNowPlaying(first);
      seen.add(String(first.id));
    }

    const tail = normalized.filter((t) => !seen.has(String(t.id)));
    this.queue = [...preservedHotlines, ...tail];

    if (this.listeners.size > 0 && this.status !== 'paused_admin') {
      const wasPlaying = this.status === 'playing';
      this.status = 'playing';
      if (replaceCurrent || !wasPlaying) {
        this.trackStartedAtMs = replaceCurrent ? this._now() : this._now() - this.pausedOffsetSec * 1000;
      }
      this._ensureTickLoop();
    }

    if (broadcast && broadcast.text) {
      if (replaceCurrent) {
        this._emitBroadcastSegment(broadcast, this.currentTrack?.id || null);
      } else if (tail.length > 0) {
        const nextTarget = this.queue.find((t) => String(t.id) === String(tail[0].id));
        if (nextTarget && !nextTarget.pendingIntro) {
          nextTarget.pendingIntro = { ...broadcast, kind: 'intro' };
        }
      }
    }

    this._preloadAhead();
    this._broadcastState();
    this._prepareNextStationBridge().catch(() => {});
    return this.getSnapshot();
  }

  // --- Public Audience Hotline Queue (Non-Preempting, Strictly FIFO, Outro+Intro Timed) ---
  submitHotline({ username, message, clientIp = '' }) {
    this.hotlineSeq += 1;
    const hotlineId = `hl_${this.hotlineSeq}_${this._now()}`;
    const entry = {
      id: hotlineId,
      username,
      message,
      kind: 'request',
      status: 'preparing',
      targetBand: '',
      trackCount: 0,
      createdAt: this._now(),
      updatedAt: this._now(),
    };
    this.hotlineEntries.unshift(entry);
    if (this.hotlineEntries.length > MAX_HOTLINE_HISTORY) {
      this.hotlineEntries.length = MAX_HOTLINE_HISTORY;
    }

    this._emit('hotline-updated', {
      hotline: entry,
      hotlineQueue: this.hotlineEntries.filter((h) => h.status !== 'aired').slice(0, 12),
    });

    // Strictly serialize preparation & queue insertion so concurrent hotlines NEVER reorder or cut in line
    const job = this._hotlineChain.then(() =>
      this._prepareAndEnqueueHotline(entry, { clientIp }).catch((err) => {
        entry.status = 'aired';
        entry.error = err?.message || 'prepare_failed';
        entry.updatedAt = this._now();
        this._emit('hotline-updated', {
          hotline: entry,
          hotlineQueue: this.hotlineEntries.filter((h) => h.status !== 'aired').slice(0, 12),
        });
      })
    );
    this._hotlineChain = job;

    const pendingAhead = this.hotlineEntries.filter(
      (h) => h.id !== hotlineId && (h.status === 'preparing' || h.status === 'queued' || h.status === 'airing')
    ).length;

    return {
      hotline: entry,
      position: pendingAhead + 1,
      readyPromise: job,
    };
  }

  async _findBandFeatureTracks(bandQuery) {
    const { state: st, memory: memMod, netease: neMod, radioEngine: re } = this.deps;
    const blocklist = memMod.getBlocklist();
    const songs = st.getSongs();
    const qLower = String(bandQuery || '').trim().toLowerCase();
    if (!qLower) return [];

    // 1. Search local library first
    const localMatches = songs.filter((s) => {
      if (memMod.isTrackBlocked(s, blocklist)) return false;
      const artist = String(s.artist || '').toLowerCase();
      return artist.includes(qLower) || memory.splitTrackArtists(s.artist || '').some((a) => a.toLowerCase() === qLower);
    });

    const pool = [...localMatches];
    // 2. Supplement from NetEase search if local has fewer than BAND_FEATURE_MAX_TRACKS
    if (pool.length < BAND_FEATURE_MAX_TRACKS && typeof neMod.searchSongs === 'function') {
      try {
        const remote = await neMod.searchSongs(bandQuery, 12);
        const seen = new Set(pool.map((s) => String(s.id)));
        for (const r of Array.isArray(remote) ? remote : []) {
          if (!r || !r.id || seen.has(String(r.id)) || memMod.isTrackBlocked(r, blocklist)) continue;
          const artist = String(r.artist || '').toLowerCase();
          if (artist.includes(qLower) || qLower.includes(artist)) {
            pool.push(r);
            seen.add(String(r.id));
          }
        }
      } catch {
        // Fallback to local matches
      }
    }

    // Dedupe by normalized track name & filter playability
    const audioCache = re.getAudioCacheModule();
    const isPlayableFn =
      audioCache && typeof audioCache.isTrackPlayable === 'function' ? audioCache.isTrackPlayable : async () => true;
    const picked = [];
    const seenNames = new Set();
    for (const track of pool) {
      if (picked.length >= BAND_FEATURE_MAX_TRACKS) break;
      const normName = String(track.name || '').trim().toLowerCase();
      if (seenNames.has(normName)) continue;
      let playable = true;
      try {
        playable = await isPlayableFn(track);
      } catch {
        playable = true;
      }
      if (!playable) continue;
      seenNames.add(normName);
      picked.push(track);
    }
    return picked;
  }

  async _findRequestTracks(message) {
    const { state: st, memory: memMod, netease: neMod, radioEngine: re } = this.deps;
    const blocklist = memMod.getBlocklist();
    const songs = st.getSongs();
    const clean = String(message || '').trim();
    const lower = clean.toLowerCase();

    // Try matching quoted or direct song/artist name from local library
    const quoted = clean.match(/[《「]([^》」]{1,40})[》」]/);
    const needle = (quoted ? quoted[1] : clean.replace(/^(?:想听|点一?首|放一?首|播一?首|来一?首|点播|我想听)\s*/i, '')).trim().toLowerCase();

    const matches = [];
    if (needle.length >= 2) {
      for (const s of songs) {
        if (memMod.isTrackBlocked(s, blocklist)) continue;
        const nameL = String(s.name || '').toLowerCase();
        const artistL = String(s.artist || '').toLowerCase();
        if (nameL.includes(needle) || artistL.includes(needle) || (nameL.length >= 2 && lower.includes(nameL))) {
          matches.push(s);
          if (matches.length >= 2) break;
        }
      }
    }

    if (matches.length === 0 && needle.length >= 2 && /点|听|放|播|首|歌/.test(clean) && typeof neMod.searchSongs === 'function') {
      try {
        const remote = await neMod.searchSongs(needle.slice(0, 30), 5);
        for (const r of Array.isArray(remote) ? remote : []) {
          if (r && r.id && !memMod.isTrackBlocked(r, blocklist)) {
            matches.push(r);
            break;
          }
        }
      } catch {
        // ignore search failure
      }
    }

    const audioCache = re.getAudioCacheModule();
    const isPlayableFn =
      audioCache && typeof audioCache.isTrackPlayable === 'function' ? audioCache.isTrackPlayable : async () => true;
    const playable = [];
    for (const t of matches) {
      let ok = true;
      try {
        ok = await isPlayableFn(t);
      } catch {
        ok = true;
      }
      if (ok) playable.push(t);
      if (playable.length >= 1) break;
    }
    return playable;
  }

  async _synthesizePartsSafe(parts, host, settings) {
    if (!this.deps.tts.hasApiKey() || !settings.ttsEnabled || !parts.length) return [];
    try {
      const hostId = host?.id || settings.pinnedHost || settings.persona || 'hean';
      const res = await this.deps.tts.synthesizeParts(parts, hostId, {
        customSpeaker: settings.customSpeaker || '',
        ttsEnabled: settings.ttsEnabled !== false,
      });
      if (Array.isArray(res)) {
        return res.map((item) => (typeof item === 'string' ? item : String(item?.ttsUrl || '').trim()));
      }
      if (Array.isArray(res?.audioUrls)) {
        return res.audioUrls.map((u) => String(u || '').trim());
      }
      return [];
    } catch (err) {
      console.warn(`[ChrisFM Broadcast] 播报语音合成失败: ${err?.message || err}`);
      return [];
    }
  }

  async _prepareAndEnqueueHotline(entry) {
    const { state: st, hosts: hostMod, brain: brainMod, radioEngine: re } = this.deps;
    const settings = st.getSettings();
    const songs = st.getSongs();
    const weather = re.getCachedWeather(settings);
    const activeHost = re.getActiveHost(settings);
    const publicHost = hostMod.toPublicHost(activeHost);

    // Ensure broadcast has at least started if listeners exist and nothing is playing
    if (!this.currentTrack && this.listeners.size > 0) {
      await this.ensureInitialPlayback();
    }

    // 1. Check if listener asked for a band / artist feature
    const bandIntent = detectBandOrFeatureRequest(entry.message, songs);
    let bandTracks = [];
    if (bandIntent && bandIntent.query) {
      bandTracks = await this._findBandFeatureTracks(bandIntent.query);
    }

    if (bandIntent && bandTracks.length >= 2) {
      entry.kind = 'band_feature';
      entry.targetBand = bandIntent.query;
      entry.trackCount = bandTracks.length;
      const featureGroupId = `hf_${entry.id}`;
      const featureLabel = `特辑 · ${bandIntent.query}`;

      const firstTrack = bandTracks[0];
      const trackTitles = bandTracks.map((t) => `《${t.name}》`).join('、');
      let parts = [
        `刚才听众「${entry.username}」打进热线想听 ${bandIntent.query}，我们等这首播完就切进一场专属特辑。`,
        `接下来的 ${bandTracks.length} 首歌连播 ${bandIntent.query} 的 ${trackTitles}，先从这首《${firstTrack.name}》开场。`,
      ];

      // Optional LLM polish with fast timeout fallback
      try {
        if (typeof brainMod.chatWithDJ === 'function' && process.env.CHRISFM_DISABLE_HOTLINE_LLM !== '1') {
          const ai = await brainMod.chatWithDJ({
            message: `听众「${entry.username}」发来电台热线：「${entry.message}」。请用 2 句自然电台口播回应这位听众（第 1 句在上一首尾奏里点名问候，第 2 句在特辑开场顺手抛出一个关于 ${bandIntent.query} 的真实乐队故事或幕后趣闻，为后面连续 ${bandTracks.length} 首特辑埋下故事线并引出《${firstTrack.name}》；严禁编造虚假年份或绯闻）。`,
            songs: bandTracks,
            settings,
            weather,
            host: activeHost,
            playlists: [],
          });
          if (ai && Array.isArray(ai.parts) && ai.parts.length >= 2) {
            parts = ai.parts.slice(0, 3);
          } else if (ai && ai.say && ai.say.length >= 10) {
            parts = this.deps.tts.splitSpeechParts(ai.say, { maxParts: 3 });
            if (parts.length < 2) {
              parts = [`收到听众「${entry.username}」的 ${bandIntent.query} 特辑点播。`, ai.say];
            }
          }
        }
      } catch {
        // Keep clean deterministic host copy above
      }

      const audioUrls = await this._synthesizePartsSafe(parts, activeHost, settings);
      const { outro, intro } = splitBroadcastIntoOutroAndIntro({
        host: publicHost,
        segmentTitle: `${featureLabel} · ${entry.username} 点播`,
        text: parts.join(' '),
        parts,
        audioUrls,
        callerName: entry.username,
        isHotline: true,
        hotlineId: entry.id,
        featureLabel,
      });

      const preparedTracks = bandTracks
        .map((t, idx) =>
          normalizeLiveTrack(t, {
            origin: 'feature_hotline',
            hotlineId: idx === 0 ? entry.id : null,
            requester: entry.username,
            featureGroupId,
            featureLabel,
            featureBand: bandIntent.query,
            featureIndex: idx,
            featureTotal: bandTracks.length,
            pendingOutro: idx === 0 ? outro : null,
            pendingIntro: idx === 0 ? intro : null,
          })
        )
        .filter(Boolean);

      this.featureStoryMemory.set(featureGroupId, {
        bandName: bandIntent.query,
        totalTracks: bandTracks.length,
        beats: [parts.join(' ').slice(0, 160)],
      });
      if (this.featureStoryMemory.size > 12) {
        const oldestKey = this.featureStoryMemory.keys().next().value;
        if (oldestKey) this.featureStoryMemory.delete(oldestKey);
      }

      // Strictly append AFTER any existing protected hotlines / band features
      const insertAt = findHotlineInsertIndex(this.queue);
      this.queue.splice(insertAt, 0, ...preparedTracks);
      entry.status = 'queued';
      entry.updatedAt = this._now();
      this._preloadAhead();
      this._emit('hotline-updated', {
        hotline: entry,
        hotlineQueue: this.hotlineEntries.filter((h) => h.status !== 'aired').slice(0, 12),
      });
      this._broadcastState();
      return entry;
    }

    // 2. Standard hotline (song request or listener chat) -> non-preempting queue insertion
    let reqTracks = await this._findRequestTracks(entry.message);
    let aiSay = '';
    let aiParts = [];

    try {
      if (typeof brainMod.chatWithDJ === 'function' && process.env.CHRISFM_DISABLE_HOTLINE_LLM !== '1') {
        const ai = await brainMod.chatWithDJ({
          message: `电台公网听众「${entry.username}」打进热线说：「${entry.message}」。请用 2 句温润简短的电台口播回应这位听众（第 1 句在上一首尾奏点名回应，第 2 句顺畅引出接下来的曲目）。`,
          songs: reqTracks.length ? reqTracks : songs.slice(0, 40),
          settings,
          weather,
          host: activeHost,
          playlists: [],
        });
        if (ai) {
          aiSay = String(ai.say || '').trim();
          aiParts = Array.isArray(ai.parts) ? ai.parts.filter(Boolean) : [];
          if (!reqTracks.length && Array.isArray(ai.tracks) && ai.tracks.length) {
            const blocklist = this.deps.memory.getBlocklist();
            reqTracks = ai.tracks.filter((t) => t && t.id && !this.deps.memory.isTrackBlocked(t, blocklist)).slice(0, 1);
          }
        }
      }
    } catch {
      // Fallback below
    }

    // Ensure a track is attached so the hotline always gets aired at a track transition boundary
    if (!reqTracks.length) {
      const stationPick = await this._fetchStationTracks(1);
      if (stationPick.length) reqTracks = [stationPick[0]];
    }

    const chosenTrack = reqTracks[0] || null;
    if (aiParts.length < 2) {
      if (aiSay) {
        const split = this.deps.tts.splitSpeechParts(aiSay, 3);
        aiParts =
          split.length >= 2
            ? split
            : [
                `收到听众「${entry.username}」发来的热线留言。`,
                aiSay,
              ];
      } else {
        aiParts = chosenTrack
          ? [
              `刚才听众「${entry.username}」打进热线留言说「${entry.message.slice(0, 32)}」。`,
              `谢谢你的陪伴，接下来把这首 ${chosenTrack.artist} 的《${chosenTrack.name}》送给你。`,
            ]
          : [
              `刚才听众「${entry.username}」打进热线留言说「${entry.message.slice(0, 32)}」。`,
              `谢谢你在电波里的留言，我们继续把今晚的音乐播下去。`,
            ];
      }
    }

    const audioUrls = await this._synthesizePartsSafe(aiParts, activeHost, settings);
    const { outro, intro } = splitBroadcastIntoOutroAndIntro({
      host: publicHost,
      segmentTitle: `观众热线 · ${entry.username}`,
      text: aiParts.join(' '),
      parts: aiParts,
      audioUrls,
      callerName: entry.username,
      isHotline: true,
      hotlineId: entry.id,
    });

    const insertAt = findHotlineInsertIndex(this.queue);
    if (chosenTrack) {
      entry.kind = 'request';
      entry.trackCount = 1;
      const liveTrack = normalizeLiveTrack(chosenTrack, {
        origin: 'hotline',
        hotlineId: entry.id,
        requester: entry.username,
        pendingOutro: outro,
        pendingIntro: intro,
      });
      this.queue.splice(insertAt, 0, liveTrack);
    } else if (this.queue[insertAt]) {
      entry.kind = 'chat';
      entry.trackCount = 0;
      this.queue[insertAt].origin = 'hotline';
      this.queue[insertAt].hotlineId = entry.id;
      this.queue[insertAt].requester = entry.username;
      this.queue[insertAt].pendingOutro = outro;
      this.queue[insertAt].pendingIntro = intro;
    }

    entry.status = 'queued';
    entry.updatedAt = this._now();
    this._preloadAhead();
    this._emit('hotline-updated', {
      hotline: entry,
      hotlineQueue: this.hotlineEntries.filter((h) => h.status !== 'aired').slice(0, 12),
    });
    this._broadcastState();
    return entry;
  }

  destroy() {
    this._clearIdleTimer();
    this._stopTickLoop();
    this.listeners.clear();
  }
}

const defaultBroadcast = new LiveBroadcastController();

module.exports = {
  LiveBroadcastController,
  defaultBroadcast,
  findHotlineInsertIndex,
  detectBandOrFeatureRequest,
  splitBroadcastIntoOutroAndIntro,
  isProtectedQueueItem,
  normalizeDurationSec,
};
