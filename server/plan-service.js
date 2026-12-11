/**
 * [INPUT]: 依赖 server/schedule.js、server/state.js、server/hosts.js、server/brain.js、server/rotation.js、server/candidates.js、server/discovery.js、server/selection.js、server/tts.js、server/netease.js、server/artist-bio.js、server/radio-engine.js、server/memory.js、server/stations.js、server/account-signals.js、server/audio-cache.js
 * [OUTPUT]: 提供 PLAN_VERSION / isPlaceholderText / isPlanValidForToday / extractRoutineExcerpt / ensureToday / generateDay / rerollSlot / listenSlot / handoverTick / getCurrentSlotTracks / getPendingHandoverSlotId
 * [POS]: 24 小时 5 档今日节目表（version 2）唯一服务层，掌管单飞生成、单档重排、延迟合成开场语音与整点时段交接
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

const fs = require('fs');
const path = require('path');
const state = require('./state');
const hosts = require('./hosts');
const schedule = require('./schedule');
const brain = require('./brain');
const tts = require('./tts');
const netease = require('./netease');
const rotation = require('./rotation');
const candidates = require('./candidates');
const discovery = require('./discovery');
const selection = require('./selection');
const artistBio = require('./artist-bio');
const radioEngine = require('./radio-engine');
const memory = require('./memory');
const stationsMod = require('./stations');
const accountSignals = require('./account-signals');
const audioCache = require('./audio-cache');

function resolveEffectiveBlocklist({ stateApi = state, deps = {} } = {}) {
  if (deps.blocklist) return deps.blocklist;
  const base = memory.getBlocklist(stateApi);
  const acctMod = deps.accountSignals || accountSignals;
  if (!acctMod) return base;
  try {
    if (typeof acctMod.getEffectiveBlocklist === 'function') {
      return acctMod.getEffectiveBlocklist({ stateApi, baseBlocklist: base, signals: deps.signals });
    }
    if (typeof acctMod.getDislikedTrackIds === 'function') {
      const rawDisliked = acctMod.getDislikedTrackIds({ stateApi, signals: deps.signals });
      const dislikedArr =
        rawDisliked instanceof Set
          ? Array.from(rawDisliked)
          : Array.isArray(rawDisliked)
            ? rawDisliked
            : [];
      if (dislikedArr.length) {
        return {
          ...base,
          trackIds: Array.from(
            new Set([...(Array.isArray(base?.trackIds) ? base.trackIds : []), ...dislikedArr.map(String)])
          ),
        };
      }
    }
  } catch {
    // non-fatal
  }
  return base;
}

const PLAN_VERSION = 2;
const MANUAL_COURTESY_MS = 20 * 60 * 1000;

const PLACEHOLDER_TEXT_RE =
  /^(一句话选曲理由|简短理由|一句氛围描述|真实的氛围描述|真实具体的选曲理由|本档专属栏目名|歌名|歌手|一句话推荐理由|氛围描述|TBD|placeholder|Evocative Slot Show Title|Real atmospheric description|Concrete one-line curation note)$/i;

let ensureInFlight = null;
let ensureInFlightTone = null;
let lastSeenSlotId = '';
let pendingHandoverSlotId = '';

function emitPlanEvent(type, payload, deps = {}) {
  const fn = typeof deps.emitEvent === 'function' ? deps.emitEvent : radioEngine.emitEvent;
  if (typeof fn === 'function') {
    return fn(type, payload, { adminOnly: true });
  }
  return 0;
}

function localDateStr(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function isPlaceholderText(text) {
  const clean = String(text || '').trim();
  if (!clean) return true;
  if (PLACEHOLDER_TEXT_RE.test(clean)) return true;
  if (/一句话选曲理由|简短理由|一句氛围描述/.test(clean)) return true;
  return false;
}

function isPlanValidForToday(plan, dateStr = localDateStr(), { djLanguage = null } = {}) {
  if (!plan || typeof plan !== 'object') return false;
  if (Number(plan.version) !== PLAN_VERSION) return false;
  if (plan.date !== dateStr) return false;
  if (!Array.isArray(plan.slots) || plan.slots.length !== schedule.SLOT_DEFS.length) return false;
  // Reject incomplete skeletons with pending/failed slots so restarts or aborted runs always recover
  if (!plan.slots.every((s) => s && s.status === 'ready')) return false;
  if (djLanguage && plan.djLanguage) {
    if (hosts.normalizeLanguage(plan.djLanguage) !== hosts.normalizeLanguage(djLanguage)) return false;
  }
  return true;
}

const SLOT_ROUTINE_ALIASES = {
  morning: ['清晨', '晨间', '早晨', '早上', '早间', '唤醒', 'morning', 'wakeup'],
  focus: ['专注', '深度专注', '深度工作', '上午', '工作', '心流', 'focus', 'deep work'],
  afternoon: ['午后', '下午', '午间', 'afternoon', 'drift'],
  evening: ['傍晚', '晚间', '日落', '黄昏', 'evening', 'unwind'],
  night: ['深夜', '凌晨', '午夜', '晚安', '夜间', '夜深', '睡前', 'night', 'late night', 'midnight'],
};

const TIME_RANGE_RE = /(\d{1,2})\s*[:：]\s*(\d{2})\s*[-–—~至到]+\s*(\d{1,2})\s*[:：]\s*(\d{2})/g;

function toMinuteIntervals(startMin, endMin) {
  const s = ((startMin % 1440) + 1440) % 1440;
  const e = ((endMin % 1440) + 1440) % 1440;
  if (s === e) return [[0, 1440]];
  if (s < e) return [[s, e]];
  return [
    [s, 1440],
    [0, e],
  ];
}

function intervalOverlapMinutes(aIntervals, bIntervals) {
  let overlap = 0;
  for (const [a1, a2] of aIntervals) {
    for (const [b1, b2] of bIntervals) {
      const lo = Math.max(a1, b1);
      const hi = Math.min(a2, b2);
      if (hi > lo) overlap += hi - lo;
    }
  }
  return overlap;
}

function splitRoutineBlocks(text) {
  const lines = String(text || '').split(/\r?\n/);
  const hasSectionHeadings = lines.some((l) => /^#{2,4}\s+/.test(l.trim()));
  const blocks = [];

  if (hasSectionHeadings) {
    let current = null;
    for (const line of lines) {
      const trimmed = line.trim();
      if (/^#{2,4}\s+/.test(trimmed)) {
        if (current) blocks.push(current);
        current = { header: trimmed, lines: [line] };
      } else if (current) {
        if (trimmed || current.lines.length > 0) current.lines.push(line);
      }
    }
    if (current) blocks.push(current);
    return blocks
      .map((b) => ({
        header: b.header,
        text: b.lines.join('\n').trim(),
      }))
      .filter((b) => b.text);
  }

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^#\s+/.test(trimmed)) continue;
    if (/^[-*•]\s+/.test(trimmed) || blocks.length === 0) {
      const header = trimmed.split(/[：:]/, 1)[0] || trimmed;
      blocks.push({ header, text: line });
    } else if (/^\s+/.test(line) && blocks.length > 0) {
      blocks[blocks.length - 1].text += `\n${line}`;
    } else {
      const header = trimmed.split(/[：:]/, 1)[0] || trimmed;
      blocks.push({ header, text: line });
    }
  }
  return blocks;
}

function extractRoutineExcerpt(routines, slotDef) {
  const raw = String(routines || '').trim();
  if (!raw || !slotDef) return raw.slice(0, 1200);

  const slotId = String(slotDef.id || '').trim().toLowerCase();
  const aliases = Array.from(
    new Set(
      [
        slotId,
        slotDef.title,
        slotDef.titleEn,
        ...(SLOT_ROUTINE_ALIASES[slotId] || []),
      ]
        .map((s) => String(s || '').trim().toLowerCase())
        .filter(Boolean)
    )
  );

  const slotStartMin = schedule.parseMinutes(slotDef.start);
  const slotEndMin = schedule.parseMinutes(slotDef.end);
  const slotIntervals =
    slotDef.start && slotDef.end ? toMinuteIntervals(slotStartMin, slotEndMin) : [];

  const blocks = splitRoutineBlocks(raw);
  const matched = [];

  for (const block of blocks) {
    const headerLower = String(block.header || '').toLowerCase();
    const textLower = String(block.text || '').toLowerCase();

    const aliasHit = aliases.some((kw) => headerLower.includes(kw));
    const exactStartHit = Boolean(slotDef.start && headerLower.includes(String(slotDef.start).toLowerCase()));

    let hasTimeRange = false;
    let rangeOverlapHit = false;
    if (slotIntervals.length > 0) {
      TIME_RANGE_RE.lastIndex = 0;
      let m;
      while ((m = TIME_RANGE_RE.exec(block.text)) !== null) {
        hasTimeRange = true;
        const sH = Number(m[1]);
        const sM = Number(m[2]);
        const eH = Number(m[3]);
        const eM = Number(m[4]);
        if (sH > 24 || eH > 24 || sM >= 60 || eM >= 60) continue;
        const bIntervals = toMinuteIntervals(sH * 60 + sM, eH * 60 + eM);
        const blockDur = bIntervals.reduce((acc, [a, b]) => acc + (b - a), 0);
        const overlap = intervalOverlapMinutes(slotIntervals, bIntervals);
        if (overlap >= 45 || (blockDur > 0 && overlap / blockDur >= 0.4)) {
          rangeOverlapHit = true;
          break;
        }
      }
      TIME_RANGE_RE.lastIndex = 0;
    }

    const fallbackBodyAlias = !aliasHit && !rangeOverlapHit && !hasTimeRange
      ? aliases.some((kw) => kw.length >= 2 && textLower.includes(kw))
      : false;

    if (aliasHit || exactStartHit || rangeOverlapHit || fallbackBodyAlias) {
      matched.push(block.text);
    }
  }

  return matched.length ? matched.join('\n') : raw.slice(0, 1200);
}

async function verifySpecialProposal(rawSpecial, neteaseApi = netease, { isEn = false } = {}) {
  if (!rawSpecial || typeof rawSpecial !== 'object') return null;
  const kind = String(rawSpecial.kind || 'artist').trim().toLowerCase() === 'album' ? 'album' : 'artist';
  const name = brain.cleanSpokenText(rawSpecial.name || '').trim();
  const pitch = brain.cleanSpokenText(rawSpecial.pitch || '').trim();
  if (!name) return null;

  try {
    if (kind === 'album' && typeof neteaseApi.searchAlbums === 'function') {
      const found = await neteaseApi.searchAlbums(name, 5);
      const hit = (found || [])[0];
      if (!hit || !hit.id) return null;
      const year = hit.publishTime ? new Date(hit.publishTime).getUTCFullYear() : undefined;
      return {
        kind: 'album',
        id: hit.id,
        name: hit.name || name,
        artist: hit.artist || rawSpecial.artist || '',
        year: year && year >= 1900 ? year : undefined,
        pitch: isPlaceholderText(pitch)
          ? isEn
            ? `Tonight's special: full album listening session for "${hit.name || name}".`
            : `今晚特别企划：《${hit.name || name}》整张精听`
          : pitch,
      };
    }
    if (typeof neteaseApi.searchArtists === 'function') {
      const found = await neteaseApi.searchArtists(name, 5);
      const hit = (found || [])[0];
      if (!hit || !hit.id) return null;
      return {
        kind: 'artist',
        id: hit.id,
        name: hit.name || name,
        pitch: isPlaceholderText(pitch)
          ? isEn
            ? `Tonight's special: stepping inside the sonic world of ${hit.name || name}.`
            : `今晚特别企划：走进 ${hit.name || name} 的声音脉络`
          : pitch,
      };
    }
  } catch {
    return null;
  }
  return null;
}

function sanitizeSlotOutput(raw, slotDef, resolvedTracks, { isEn = false } = {}) {
  const fallbackTitle = isEn ? slotDef.titleEn || slotDef.title : slotDef.title;
  const title = isPlaceholderText(raw?.title) ? fallbackTitle : String(raw.title).trim();
  const vibe = isPlaceholderText(raw?.vibe) ? slotDef.defaultVibe : String(raw.vibe).trim();
  const openingSay = isPlaceholderText(raw?.openingSay)
    ? isEn
      ? `You're tuned to ChrisFM for ${slotDef.titleEn || slotDef.title} — easing into this set now.`
      : `这里是 ChrisFM ${slotDef.title}时段，顺着此刻的空气，先听这一组歌。`
    : String(raw.openingSay).trim();
  const tracks = (resolvedTracks || []).map((t) => ({
    ...t,
    reason: isPlaceholderText(t.reason) ? '' : String(t.reason || '').trim(),
  }));
  return { title, vibe, openingSay, tracks };
}

async function buildSingleSlot({
  slotDef,
  host,
  weather,
  dayTone = '',
  date = new Date(),
  excludeIds = [],
  songs = [],
  playlists = null,
  trackTags = null,
  stationsData = null,
  plays = [],
  playStats = {},
  settings = {},
  discoveryPool = [],
  deps = {},
}) {
  const stateApi = deps.stateApi || state;
  const callModel = deps.callModel || brain.callAgy;
  const neteaseApi = deps.netease || netease;
  const isPlayableFn = deps.isPlayableFn;
  const rng = deps.rng || Math.random;
  const blocklist = resolveEffectiveBlocklist({ stateApi, deps });
  const isEn = host?.language === 'en';

  const resolvedPlaylists = Array.isArray(playlists)
    ? playlists
    : typeof stateApi.getPlaylists === 'function'
      ? stateApi.getPlaylists()
      : [];
  const resolvedTrackTags =
    trackTags !== null && trackTags !== undefined
      ? trackTags
      : typeof stateApi.getTrackTags === 'function'
        ? stateApi.getTrackTags()
        : null;
  const resolvedStations =
    stationsData ||
    (typeof stationsMod.getEffectiveStations === 'function'
      ? stationsMod.getEffectiveStations({ stateApi })
      : null);

  const unblockedSongs = memory.filterBlockedTracks(songs, blocklist);
  const unblockedDiscovery = memory.filterBlockedTracks(discoveryPool, blocklist);
  const slotTimeContext =
    typeof brain.buildTimeContextForSlot === 'function' ? brain.buildTimeContextForSlot(slotDef, date) : null;

  const rotationCtx = rotation.buildRotationContext({
    plays,
    stats: playStats,
    queueIds: excludeIds,
    librarySize: unblockedSongs.length,
  });
  const candidateSet = candidates.buildCandidateSet({
    songs: unblockedSongs,
    activeStationId: 'now',
    stations: resolvedStations,
    playlists: resolvedPlaylists,
    plays,
    trackTags: resolvedTrackTags,
    timeContext: slotTimeContext,
    weather,
    rotationCtx,
    discoveryPool: unblockedDiscovery,
    discoveryMode: settings.discoveryMode || 'balanced',
    blocklist,
    rng,
  });

  const specialCandidates =
    slotDef.id === 'evening'
      ? artistBio
          .rankTopArtists(unblockedSongs, 30, { playlists: resolvedPlaylists })
          .filter((ar) => !memory.isTrackBlocked({ artist: ar }, blocklist))
      : [];
  const raw = await brain.generatePlanSlot({
    slotDef,
    host,
    weather,
    taste: stateApi.getTaste(),
    routines: extractRoutineExcerpt(stateApi.getRoutines(), slotDef),
    moodRules: stateApi.getMoodRules(),
    settings,
    dayTone,
    date,
    candidateText: candidateSet.text,
    specialCandidates,
    callModel,
  });

  const sel = await selection.resolveSelection({
    rawTracks: raw.tracks || [],
    candidateSet,
    songs: unblockedSongs,
    trackTags: resolvedTrackTags,
    rotationCtx,
    discoveryMode: settings.discoveryMode || 'balanced',
    discoveryPool: unblockedDiscovery,
    blocklist,
    targetCount: 4,
    isPlayableFn,
    searchSongsFn: neteaseApi.searchSongs,
    rng,
    preload: false,
  });

  const filteredTracks = memory.filterBlockedTracks(sel.tracks || [], blocklist);
  const cleaned = sanitizeSlotOutput(raw, slotDef, filteredTracks, { isEn });
  let special = slotDef.id === 'evening' ? await verifySpecialProposal(raw.special, neteaseApi, { isEn }) : null;
  if (special) {
    const specialArtist = special.kind === 'artist' ? special.name : special.artist || '';
    if (specialArtist && memory.isTrackBlocked({ artist: specialArtist }, blocklist)) {
      special = null;
    }
  }

  return {
    id: slotDef.id,
    start: slotDef.start,
    end: slotDef.end,
    baseTitle: slotDef.title,
    title: cleaned.title,
    vibe: cleaned.vibe,
    hostId: host.id,
    hostName: host.name,
    openingSay: cleaned.openingSay,
    openingParts: null,
    tracks: cleaned.tracks,
    status: 'ready',
    ...(special ? { special } : {}),
  };
}

async function generateDayInternal({ dayTone = '', date = new Date() } = {}, deps = {}) {
  const stateApi = deps.stateApi || state;
  const neteaseApi = deps.netease || netease;
  const settings = stateApi.getSettings();
  const songs = stateApi.getSongs();
  const playlists = typeof stateApi.getPlaylists === 'function' ? stateApi.getPlaylists() : [];
  const trackTags = typeof stateApi.getTrackTags === 'function' ? stateApi.getTrackTags() : null;
  const stationsData =
    typeof stationsMod.getEffectiveStations === 'function' ? stationsMod.getEffectiveStations({ stateApi }) : null;
  const plays = stateApi.getPlays();
  const playStats = stateApi.getPlayStats();
  const weather = deps.weather !== undefined ? deps.weather : await radioEngine.fetchWeatherSafe(settings, { timeoutMs: 3500 });
  const todayStr = localDateStr(date);
  const tone = String(dayTone || '').trim();

  // Pull discovery pool once for the whole day generation
  let discoveryPool = [];
  if (settings.discoveryMode !== 'library_only' && deps.discoveryPool === undefined) {
    try {
      const disc = await discovery.getDiscoveryPool({
        stationId: 'now',
        stations: stationsData,
        playlists,
        songs,
        plays,
        api: neteaseApi,
        stateApi,
      });
      discoveryPool = disc.tracks || [];
    } catch {
      discoveryPool = [];
    }
  } else if (Array.isArray(deps.discoveryPool)) {
    discoveryPool = deps.discoveryPool;
  }

  // Skeleton plan with 5 pending slots so UI renders progressively
  let prevHostId = radioEngine.getLastHostId();
  const slotHosts = schedule.SLOT_DEFS.map((def) => {
    const h = hosts.pickHost({
      djLanguage: settings.djLanguage || 'zh',
      pinnedHost: settings.pinnedHost || '',
      lastHostId: prevHostId,
      slot: def.id,
    });
    prevHostId = h.id;
    return h;
  });

  const plan = {
    version: PLAN_VERSION,
    date: todayStr,
    djLanguage: hosts.normalizeLanguage(settings.djLanguage || 'zh'),
    dayTone: tone,
    generatedAt: Date.now(),
    weatherBrief: weather?.radioBrief || '',
    slots: schedule.SLOT_DEFS.map((def, idx) => ({
      id: def.id,
      start: def.start,
      end: def.end,
      baseTitle: def.title,
      title: slotHosts[idx]?.language === 'en' ? def.titleEn || def.title : def.title,
      vibe: def.defaultVibe,
      hostId: slotHosts[idx].id,
      hostName: slotHosts[idx].name,
      openingSay: '',
      openingParts: null,
      tracks: [],
      status: 'pending',
    })),
  };

  stateApi.setPlan(plan);
  emitPlanEvent('plan-updated', { plan }, deps);

  const usedAcrossSlots = [];
  let eveningSpecialArtist = '';

  for (let i = 0; i < schedule.SLOT_DEFS.length; i++) {
    const def = schedule.SLOT_DEFS[i];
    const slotHost = slotHosts[i];
    const built = await buildSingleSlot({
      slotDef: def,
      host: slotHost,
      weather,
      dayTone: tone,
      date,
      excludeIds: usedAcrossSlots,
      songs,
      playlists,
      trackTags,
      stationsData,
      plays,
      playStats,
      settings,
      discoveryPool,
      deps,
    });

    for (const tr of built.tracks || []) {
      if (tr?.id) usedAcrossSlots.push(String(tr.id));
    }
    if (def.id === 'evening' && built.special) {
      eveningSpecialArtist = built.special.kind === 'artist' ? built.special.name : built.special.artist || '';
    }

    plan.slots[i] = built;
    plan.generatedAt = Date.now();
    stateApi.setPlan(plan);
    emitPlanEvent('plan-updated', { plan, updatedSlotId: def.id }, deps);
  }

  // Silently preload 1-2 artist bios (tonight's special priority + top library artists)
  if (deps.preloadBios !== false && process.env.CHRISFM_DISABLE_BACKGROUND !== '1' && process.env.NODE_ENV !== 'test') {
    artistBio
      .preloadDaily({
        songs,
        specialArtist: eveningSpecialArtist,
        limit: 2,
        stateApi,
      })
      .catch(() => {});
  }

  return plan;
}

async function generateDay({ dayTone = '', date = new Date() } = {}, deps = {}) {
  const tone = String(dayTone || '').trim();
  // Coalesce concurrent plan generation through ensureInFlight to prevent concurrent state overwrites
  if (ensureInFlight) {
    if (!tone || tone === ensureInFlightTone) {
      return ensureInFlight;
    }
    // Different explicit dayTone requested while generation is running: wait for in-flight to settle cleanly first
    try {
      await ensureInFlight;
    } catch {
      // proceed with fresh run
    }
  }

  ensureInFlightTone = tone;
  ensureInFlight = (async () => {
    try {
      return await generateDayInternal({ dayTone: tone, date }, deps);
    } finally {
      ensureInFlight = null;
      ensureInFlightTone = null;
    }
  })();

  return ensureInFlight;
}

async function ensureToday({ date = new Date(), dayTone = '' } = {}, deps = {}) {
  if (ensureInFlight) {
    return ensureInFlight;
  }
  const stateApi = deps.stateApi || state;
  const todayStr = localDateStr(date);
  const settings = stateApi.getSettings();
  const existing = stateApi.getPlan();
  if (isPlanValidForToday(existing, todayStr, { djLanguage: settings.djLanguage })) {
    return existing;
  }

  return generateDay({ dayTone, date }, deps);
}

async function rerollSlot(slotId, deps = {}) {
  const stateApi = deps.stateApi || state;
  const def = schedule.getSlotById(slotId);
  if (!def) throw new Error(`未知节目时段: ${slotId}`);

  const todayStr = localDateStr(deps.date || new Date());
  const settings = stateApi.getSettings();
  let plan = stateApi.getPlan();
  if (!isPlanValidForToday(plan, todayStr, { djLanguage: settings.djLanguage })) {
    plan = await generateDay({}, deps);
  }

  const slotIdx = plan.slots.findIndex((s) => s.id === def.id);
  const otherTrackIds = [];
  for (let i = 0; i < plan.slots.length; i++) {
    if (i === slotIdx) continue;
    for (const tr of plan.slots[i]?.tracks || []) {
      if (tr?.id) otherTrackIds.push(String(tr.id));
    }
  }

  const songs = stateApi.getSongs();
  const playlists = typeof stateApi.getPlaylists === 'function' ? stateApi.getPlaylists() : [];
  const trackTags = typeof stateApi.getTrackTags === 'function' ? stateApi.getTrackTags() : null;
  const stationsData =
    typeof stationsMod.getEffectiveStations === 'function' ? stationsMod.getEffectiveStations({ stateApi }) : null;
  const plays = stateApi.getPlays();
  const playStats = stateApi.getPlayStats();
  const blocklist = resolveEffectiveBlocklist({ stateApi, deps });
  const unblockedSongs = memory.filterBlockedTracks(songs, blocklist);
  const rotationCtx = rotation.buildRotationContext({
    plays,
    stats: playStats,
    queueIds: otherTrackIds,
    librarySize: unblockedSongs.length,
  });
  const weather = deps.weather !== undefined ? deps.weather : await radioEngine.fetchWeatherSafe(settings, { timeoutMs: 3000 });
  const prevSlotHost = slotIdx > 0 ? plan.slots[slotIdx - 1]?.hostId : '';
  const host = hosts.pickHost({
    djLanguage: settings.djLanguage || 'zh',
    pinnedHost: settings.pinnedHost || '',
    lastHostId: prevSlotHost || plan.slots[slotIdx]?.hostId || '',
    slot: def.id,
  });

  let discoveryPool = Array.isArray(deps.discoveryPool) ? deps.discoveryPool : [];
  if (!discoveryPool.length && settings.discoveryMode !== 'library_only' && deps.discoveryPool === undefined) {
    try {
      const disc = await discovery.getDiscoveryPool({
        stationId: 'now',
        stations: stationsData,
        playlists,
        songs: unblockedSongs,
        plays,
        rotationCtx,
        blocklist,
        api: deps.netease || netease,
        stateApi,
        audioCacheApi: deps.audioCacheApi || audioCache,
      });
      discoveryPool = disc.tracks || [];
    } catch {
      discoveryPool = [];
    }
  }

  const rebuilt = await buildSingleSlot({
    slotDef: def,
    host,
    weather,
    dayTone: plan.dayTone || '',
    excludeIds: otherTrackIds,
    songs,
    playlists,
    trackTags,
    stationsData,
    plays,
    playStats,
    settings,
    discoveryPool,
    deps,
  });

  // Re-read fresh persisted plan before committing so concurrent slot rerolls never clobber sibling slots
  const freshPlan = stateApi.getPlan();
  const targetPlan =
    freshPlan &&
    Array.isArray(freshPlan.slots) &&
    freshPlan.date === plan.date &&
    freshPlan.slots[slotIdx]?.id === def.id
      ? freshPlan
      : plan;
  targetPlan.slots[slotIdx] = rebuilt;
  targetPlan.generatedAt = Date.now();
  stateApi.setPlan(targetPlan);
  emitPlanEvent('plan-updated', { plan: targetPlan, updatedSlotId: def.id }, deps);

  return { plan: targetPlan, slot: rebuilt };
}

async function listenSlot(slotId, { queueIds = [] } = {}, deps = {}) {
  const stateApi = deps.stateApi || state;
  const def = schedule.getSlotById(slotId);
  if (!def) throw new Error(`未知节目时段: ${slotId}`);

  const plan = await ensureToday({}, deps);
  const slotIdx = plan.slots.findIndex((s) => s.id === def.id);
  const slot = plan.slots[slotIdx];
  const settings = stateApi.getSettings();
  const blocklist = resolveEffectiveBlocklist({ stateApi, deps });
  const songs = memory.filterBlockedTracks(stateApi.getSongs(), blocklist);
  const plays = stateApi.getPlays();
  const playStats = stateApi.getPlayStats();
  const slotTracks = memory.filterBlockedTracks(slot.tracks || [], blocklist);
  let rawDiscPool = Array.isArray(deps.discoveryPool) ? deps.discoveryPool : [];
  if (
    deps.discoveryPool === undefined &&
    (settings.discoveryMode || 'balanced') !== 'library_only' &&
    typeof stateApi.getCookie === 'function' &&
    stateApi.getCookie()
  ) {
    try {
      const playlists = typeof stateApi.getPlaylists === 'function' ? stateApi.getPlaylists() : [];
      const stationsData =
        typeof stationsMod.getEffectiveStations === 'function' ? stationsMod.getEffectiveStations({ stateApi }) : null;
      const disc = await discovery.getDiscoveryPool({
        stationId: 'now',
        stations: stationsData,
        playlists,
        songs,
        plays,
        api: deps.netease || netease,
        stateApi,
      });
      rawDiscPool = disc?.tracks || [];
    } catch {
      rawDiscPool = [];
    }
  }
  const discPool = memory.filterBlockedTracks(rawDiscPool, blocklist);

  const rotationCtx = rotation.buildRotationContext({
    plays,
    stats: playStats,
    queueIds,
    librarySize: songs.length,
  });

  const sel = await selection.resolveSelection({
    rawTracks: slotTracks,
    songs,
    rotationCtx,
    discoveryMode: settings.discoveryMode || 'balanced',
    discoveryPool: discPool,
    blocklist,
    targetCount: Math.max(4, slotTracks.length),
    isPlayableFn: deps.isPlayableFn,
    preload: deps.preload !== false,
  });
  sel.tracks = memory.filterBlockedTracks(sel.tracks || [], blocklist);

  const host = hosts.getHost(slot.hostId);
  const isQuiet = typeof radioEngine.isQuietActive === 'function' && radioEngine.isQuietActive(settings);
  let openingParts = null;
  let openingSay = '';
  if (!isQuiet) {
    openingSay = slot.openingSay || '';
    const cachedParts = Array.isArray(slot.openingParts) && slot.openingParts.length ? slot.openingParts : null;
    const expectedSpeaker = String(settings.customSpeaker || '').trim();
    const cachedSpeaker = String(slot.openingPartsSpeaker || '').trim();
    const ttsOn = settings.ttsEnabled !== false && tts.hasApiKey();
    const cachedHasHealthyAudio = Boolean(
      cachedParts &&
        cachedSpeaker === expectedSpeaker &&
        (!ttsOn ||
          cachedParts.every((p) => {
            const url = String(p?.ttsUrl || '').trim();
            if (!url) return false;
            const file = path.basename(url.split(/[?#]/)[0]);
            const abs = path.join(state.TTS_DIR, file);
            try {
              return fs.existsSync(abs) && fs.statSync(abs).size > (Number(tts.MIN_TTS_AUDIO_BYTES) || 500);
            } catch {
              return false;
            }
          }))
    );
    if (cachedParts && cachedHasHealthyAudio) {
      openingParts = cachedParts;
    } else if (openingSay) {
      const synth = await tts.synthesizeParts(openingSay, host.id, {
        ttsEnabled: settings.ttsEnabled,
        customSpeaker: settings.customSpeaker,
      });
      openingParts = synth;
      const allHealthy = Boolean(
        Array.isArray(synth) &&
          synth.length > 0 &&
          (!ttsOn || synth.every((p) => Boolean(p?.ttsUrl) && Number(p?.bytes) > (Number(tts.MIN_TTS_AUDIO_BYTES) || 500)))
      );
      if (allHealthy && ttsOn) {
        slot.openingParts = synth;
        slot.openingPartsSpeaker = expectedSpeaker;
        plan.slots[slotIdx] = slot;
        stateApi.setPlan(plan);
      }
    }
  }

  const dj = {
    role: 'dj',
    kind: 'plan_slot',
    segmentTitle: isQuiet ? '' : slot.title || def.title,
    segmentType: isQuiet ? 'silence' : 'cold_open',
    segueStyle: isQuiet ? 'tail' : 'intro',
    hostId: host.id,
    hostName: host.name,
    persona: host.id,
    text: openingSay,
    say: openingSay,
    parts: openingParts || [],
    action: 'play',
    tracks: sel.tracks,
    ttsUrl: openingParts?.[0]?.ttsUrl || '',
    voice: openingParts?.[0]?.voice || host.label,
  };

  return {
    slot,
    dj,
    tracks: sel.tracks,
    host: hosts.toPublicHost(host),
  };
}

function getCurrentSlotTracks(date = new Date(), stateApi = state) {
  const plan = stateApi.getPlan();
  const todayStr = localDateStr(date);
  if (!isPlanValidForToday(plan, todayStr)) return [];
  const targetId = pendingHandoverSlotId || schedule.slotAt(date).id;
  pendingHandoverSlotId = '';
  const slot = plan.slots.find((s) => s.id === targetId);
  const blocklist = resolveEffectiveBlocklist({ stateApi });
  return memory.filterBlockedTracks(Array.isArray(slot?.tracks) ? slot.tracks : [], blocklist);
}

function getPendingHandoverSlotId() {
  return pendingHandoverSlotId;
}

function resetHandoverState() {
  lastSeenSlotId = '';
  pendingHandoverSlotId = '';
  ensureInFlight = null;
  ensureInFlightTone = null;
}

async function handoverTick(
  {
    now = Date.now(),
    sseClientsCount = radioEngine.getClientCount(),
    featureActive = false,
    playlistActive = false,
    lastManualTuneAt = 0,
    nowPlaying = radioEngine.getNowPlaying(),
  } = {},
  deps = {}
) {
  const currentSlotDef = schedule.slotAt(new Date(now));
  if (!lastSeenSlotId) {
    lastSeenSlotId = currentSlotDef.id;
    return { action: 'init', slotId: currentSlotDef.id };
  }

  if (currentSlotDef.id === lastSeenSlotId) {
    return { action: 'unchanged', slotId: currentSlotDef.id };
  }

  lastSeenSlotId = currentSlotDef.id;
  if (!sseClientsCount) {
    return { action: 'no_clients', slotId: currentSlotDef.id };
  }

  if (typeof radioEngine.isSleepStopped === 'function' && radioEngine.isSleepStopped(now)) {
    return { action: 'sleep_stopped', slotId: currentSlotDef.id };
  }

  const stateApi = deps.stateApi || state;
  const settings = typeof stateApi.getSettings === 'function' ? stateApi.getSettings() : state.getSettings();
  if (typeof radioEngine.isQuietActive === 'function' && radioEngine.isQuietActive(settings, now)) {
    return { action: 'skipped_quiet', slotId: currentSlotDef.id };
  }

  // Strict I7 priority: Feature / Playlist / Non-Now Station > Manual tune within 20min > Slot handover
  if (featureActive) {
    pendingHandoverSlotId = currentSlotDef.id;
    return { action: 'deferred', slotId: currentSlotDef.id };
  }
  if (playlistActive) {
    return { action: 'skipped_playlist', slotId: currentSlotDef.id };
  }
  const activeStationId = String(settings?.activeStationId || 'now').trim() || 'now';
  if (activeStationId !== 'now') {
    return { action: 'skipped_station', slotId: currentSlotDef.id, activeStationId };
  }

  if (lastManualTuneAt && now - Number(lastManualTuneAt) < MANUAL_COURTESY_MS) {
    return { action: 'skipped_manual', slotId: currentSlotDef.id };
  }

  try {
    const listened = await listenSlot(currentSlotDef.id, {}, deps);
    const firstTrack = listened.tracks[0];
    let pendingBridge = null;

    if (nowPlaying?.id && firstTrack?.id) {
      const key = `${nowPlaying.id}->${firstTrack.id}`;
      pendingBridge = {
        key,
        prevId: nowPlaying.id,
        nextId: firstTrack.id,
        hostId: listened.host.id,
        hostName: listened.host.name,
        segmentType: 'bridge',
        segmentTitle: listened.slot.title,
        parts: listened.dj.parts,
        text: listened.dj.say,
        say: listened.dj.say,
        ttsUrl: listened.dj.ttsUrl,
        voice: listened.dj.voice,
        segueStyle: 'intro',
        kind: 'slot_handover',
        createdAt: now,
      };
      radioEngine.storeBridge(key, pendingBridge);
    }

    emitPlanEvent(
      'slot-handover',
      {
        slot: listened.slot,
        tracks: listened.tracks,
        pendingBridge,
        host: listened.host,
      },
      deps
    );

    return {
      action: 'handed_over',
      slotId: currentSlotDef.id,
      tracks: listened.tracks,
      pendingBridge,
    };
  } catch (err) {
    return { action: 'error', slotId: currentSlotDef.id, error: err?.message || 'handover_failed' };
  }
}

module.exports = {
  PLAN_VERSION,
  isPlaceholderText,
  isPlanValidForToday,
  extractRoutineExcerpt,
  ensureToday,
  generateDay,
  rerollSlot,
  listenSlot,
  handoverTick,
  getCurrentSlotTracks,
  getPendingHandoverSlotId,
  resetHandoverState,
};
