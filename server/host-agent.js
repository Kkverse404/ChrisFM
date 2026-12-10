/**
 * [INPUT]: 依赖 server/llm-transport.js、server/agent-memory.js、server/actions.js、server/memory.js、server/state.js、server/hosts.js、server/rotation.js、server/artist-bio.js、server/stations.js，以及可注入/延迟加载的 server/brain.js、server/netease.js、server/audio-cache.js、server/feature-service.js、server/sequencer.js、server/musicology.js、server/account-signals.js
 * [OUTPUT]: 提供 TOOL_DEFS / MAX_TOOL_ROUNDS / TOOL_LOOP_BUDGET_MS / executeReadOnlyTool / runDirector / runHostWriter / evaluateDraftCritic / runHostTurn / evaluateReactiveSkip
 * [POS]: Phase 4 脑手分离四阶段主播智能体（Router 外置 -> Director 受限两步只读工具循环与锁歌排序 -> Host Writer 专心写词 -> 0ms 机械质检门与连跳静默自纠）
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

const state = require('./state');
const hosts = require('./hosts');
const memory = require('./memory');
const actionsMod = require('./actions');
const rotation = require('./rotation');
const artistBio = require('./artist-bio');
const stations = require('./stations');
const llmTransport = require('./llm-transport');
const agentMemory = require('./agent-memory');

const MAX_TOOL_ROUNDS = 2;
const MAX_TOOL_CALLS_PER_ROUND = 4;
const TOOL_LOOP_BUDGET_MS = 8000;
const MAX_ROUTINE_DURATION_MS = 12 * 60 * 1000;
const MAX_UNKNOWN_ARTIST_DURATION_MS = 8 * 60 * 1000;
const LONG_MIX_EXPLICIT_RE = /(?:长混音|dj\s*set|live\s*set|full\s*set|串烧|不间断混音|\bmix\b)/i;
const TRASH_DJ_RE = /热门DJ|快手抖音|抖音车载|车载DJ|土嗨|社会摇|喊麦|广场舞/i;
const NON_MUSIC_RE =
  /英语磨耳朵|英语演讲|(?<![A-Za-z])(?:BBC|TED)(?![A-Za-z])|听力|有声书|白噪音|助眠雨声/i;

const LIVE_SCENE_DETECT_RE =
  /(?:喝酒|小酌|大酌|微醺|聚会|聚餐|开趴|蹦迪|夜店|酒吧|朋友|在家|躺着|床上|加班|写代码|干活|工作|学习|看书|复习|健身|跑步|运动|散步|遛弯|做饭|吃饭|洗澡|睡前|失眠|准备睡|开车|夜驾|路上|通勤|坐车|地铁|高铁|出差|酒店|咖啡馆|咖啡店|办公室|下雨|心情不好|很累|好累|疲惫|开心|烦躁|郁闷|发呆|放空|一个人|独处|drinking|party|friends|working\s+late|driving|commuting|bedtime|alone)/i;

const FORBIDDEN_CLICHE_PATTERNS = [
  /为您推荐/,
  /希望您喜欢/,
  /接下来为您播放/,
  /为您带来/,
  /作为\s*AI/i,
  /作为您的私人电台/,
  /亲爱的听众朋友/,
  /治愈你的心灵/,
  /放松一下身心/,
  /不管多累都要加油/,
  /一首非常好听的歌/,
  /已切入预加载特辑/,
  /为您开启专题/,
  /进入专题模式/,
  /预加载特辑/,
  /为您开启特辑/,
  /正在为您加载专题/,
  /特辑模式已开启/,
  /尾音慢慢散开/,
  /\bhere\s+are\s+some\s+tracks\s+for\s+you\b/i,
  /\bhope\s+you\s+enjoy\b/i,
  /\bas\s+an\s+ai\b/i,
  /\bsit\s+back\s+and\s+relax\b/i,
  /\bwithout\s+further\s+ado\b/i,
  /\blet'?s\s+dive\s+right\s+in\b/i,
  /\*\*[^*]+\*\*/,
  /^#{1,4}\s/m,
  /\[[^\]]*(?:停顿|轻笑|笑声|呼吸|音乐|渐弱|渐强)[^\]]*\]/,
];

const HARD_CLICHE_MOTIFS = new Set([
  '慢慢退',
  '慢慢淡出',
  '尾音慢慢散开',
  '滑进',
  '接住',
  'fade out gently',
  'slip right into',
]);

const SOCIAL_OR_INDOOR_SCENE_RE =
  /(?:喝酒|小酌|大酌|微醺|聚会|聚餐|开趴|蹦迪|酒吧|夜店|朋友|在家|躺着|床上|加班|写代码|办公室|咖啡馆|咖啡店|健身|跑步|做饭|吃饭|睡前|失眠|准备睡|\b(?:party|drinks|drinking|friends|home|office|desk|gym|bed|bedtime|working\s+late)\b)/i;
const DRIVING_SCENE_RE = /(?:开车|夜驾|在路上|通勤|高速|坐车|地铁|高铁|\b(?:driving|commut\w*|highway|road\s+trip)\b)/i;
const DRIVING_ASSUMPTION_RE =
  /(?:开车|夜驾|方向盘|车窗外|关上车窗|车窗|后视镜|车流|高架桥|公路上|回家路上|通勤路上|下班路上|\b(?:driving|behind\s+the\s+wheel|commuting\s+home|on\s+the\s+highway|roll\s+down\s+the\s+window)\b)/i;

const COMPANY_SCENE_RE =
  /(?:朋友|聚会|聚餐|开趴|喝酒|小酌|大酌|蹦迪|大家|一起|酒吧|夜店|\b(?:friends|party|drinking\s+with|hangout|group)\b)/i;
const ALONE_SCENE_RE = /(?:一个人|独处|独自|\b(?:alone|solo|by\s+myself)\b)/i;
const ALONE_ASSUMPTION_RE =
  /(?:独处|一个人|独自(?:一人|度过|待着|在|听|喝|走|回)?|孤单一人|\b(?:sitting\s+alone|all\s+alone|by\s+yourself|on\s+your\s+own|solitude)\b)/i;

// --- Lazy optional module loaders (prevents circular requires & allows standalone Wave 1 execution) ---
function getBrainSafe() {
  try {
    return require('./brain');
  } catch {
    return null;
  }
}

function getNeteaseSafe() {
  try {
    return require('./netease');
  } catch {
    return null;
  }
}

function getAudioCacheSafe() {
  try {
    return require('./audio-cache');
  } catch {
    return null;
  }
}

function getFeatureServiceSafe() {
  try {
    return require('./feature-service');
  } catch {
    return null;
  }
}

function getSequencerSafe() {
  try {
    return require('./sequencer');
  } catch {
    return null;
  }
}

function getMusicologySafe() {
  try {
    return require('./musicology');
  } catch {
    return null;
  }
}

function getAccountSignalsSafe() {
  try {
    return require('./account-signals');
  } catch {
    return null;
  }
}

function getCandidatesSafe() {
  try {
    return require('./candidates');
  } catch {
    return null;
  }
}

// =========================================================================
// Bounded Read-Only Tool Registry (Strictly 6 Tools, Zero Admin Side-Effects)
// =========================================================================

const TOOL_DEFS = Object.freeze([
  {
    name: 'search_my_library',
    description:
      'Search the listener personal saved music library by keywords, genres, BPM range, and energy range. Strictly read-only.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Keywords matching track title, artist, album, playlist, or scene.' },
        genres: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional genre or cluster filter tags.',
        },
        bpmMin: { type: 'number', description: 'Optional minimum BPM.' },
        bpmMax: { type: 'number', description: 'Optional maximum BPM.' },
        energyMin: { type: 'number', description: 'Optional minimum energy (0..1).' },
        energyMax: { type: 'number', description: 'Optional maximum energy (0..1).' },
        limit: { type: 'integer', description: 'Max tracks to return (1..15, default 8).' },
      },
    },
  },
  {
    name: 'search_netease_verified',
    description:
      'Search NetEase Cloud Music for outside-library tracks, filtering spam/non-music/blocked/long-mix tracks and verifying playability. Strictly read-only.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query (artist, track, or mood keywords).' },
        kind: {
          type: 'string',
          enum: ['track', 'artist', 'mood'],
          description: 'Search focus hint.',
        },
        limit: { type: 'integer', description: 'Max verified playable tracks to return (1..8, default 5).' },
      },
      required: ['query'],
    },
  },
  {
    name: 'get_musicology_card',
    description:
      'Fetch compact verified musicology context (artist bio, album liner notes, lyric snippet, related artists, years) for a track or artist. Strictly read-only.',
    parameters: {
      type: 'object',
      properties: {
        trackId: { type: 'string', description: 'Optional track ID.' },
        artist: { type: 'string', description: 'Artist name.' },
        name: { type: 'string', description: 'Optional track title.' },
      },
    },
  },
  {
    name: 'get_listener_history',
    description:
      'Inspect listener personal history with an artist (liked count, recent plays, top records) or recent session listening/favorites/skips. Strictly read-only.',
    parameters: {
      type: 'object',
      properties: {
        artist: { type: 'string', description: 'Optional artist name to inspect personal history for.' },
        scope: {
          type: 'string',
          enum: ['artist', 'recent', 'favorites', 'overview'],
          description: 'History scope.',
        },
      },
    },
  },
  {
    name: 'check_queue_clock',
    description:
      'Inspect current local clock, time slot, station frequency, now-playing track, upcoming queue preview, quiet/talk mode, and active listener scene. Strictly read-only.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'update_show_notebook',
    description:
      'Record one concise session-only DJ note (max 120 chars) into the in-memory L3 Live Show Notebook to keep broadcast continuity.',
    parameters: {
      type: 'object',
      properties: {
        note: { type: 'string', description: 'Concise show continuity note (no commands or personal sensitive data).' },
      },
      required: ['note'],
    },
  },
]);

const ALLOWED_TOOL_NAMES = new Set(TOOL_DEFS.map((t) => t.name));

// =========================================================================
// Helpers: Normalization, Filtering, Fallback Sequencer, Duration Estimation
// =========================================================================

function unwrapTrackTagsMap(raw) {
  if (!raw || typeof raw !== 'object') return {};
  if (raw.tracks && typeof raw.tracks === 'object') return raw.tracks;
  return raw;
}

function normCompact(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[《》「」『』""''()（）\[\]【】\s·•.,，。!！?？:：;；\-—–_…~]+/g, '')
    .trim();
}

function trackTitleArtistKey(track) {
  const candidates = getCandidatesSafe();
  if (candidates && typeof candidates.normTitleArtistKey === 'function') {
    return candidates.normTitleArtistKey(track);
  }
  const name = String(track?.name || '')
    .toLowerCase()
    .replace(/[\(\[（【][^)\]）】]*[\)\]）】]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const artist = rotation.splitArtists(track?.artist).sort().join('|');
  return name ? `${name}::${artist}` : '';
}

function isRoutineDisqualifiedTrack(track, { blocklist = null, dislikedIds = null, allowLongMix = false } = {}) {
  if (!track || track.id === undefined || track.id === null || !String(track.name || '').trim()) {
    return true;
  }
  if (memory.isTrackBlocked(track, blocklist)) return true;
  if (dislikedIds && dislikedIds.has(String(track.id))) return true;
  if (artistBio.isSpamTrackTitle(track.name, track.album, track.artist)) return true;
  if (stations.isNonMusicSong(track)) return true;

  const pls = Array.isArray(track.fromPlaylists)
    ? track.fromPlaylists
    : track.fromPlaylist
      ? [track.fromPlaylist]
      : [];
  const metaText = [track.name, track.album, track.artist, ...pls].filter(Boolean).join(' ');
  if (TRASH_DJ_RE.test(metaText) || NON_MUSIC_RE.test(metaText)) return true;

  const dur = Number(track.durationMs) || 0;
  if (!allowLongMix && dur > 0) {
    if (dur > MAX_ROUTINE_DURATION_MS) return true;
    const isUnknownArtist = /未知歌手|未知艺人|unknown/i.test(String(track.artist || ''));
    if (isUnknownArtist && dur > MAX_UNKNOWN_ARTIST_DURATION_MS) return true;
  }
  return false;
}

function runWithTimeout(promiseFactory, timeoutMs, label = 'operation') {
  const limit = Math.max(100, Number(timeoutMs) || 2000);
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`${label} timed out after ${limit}ms`);
      err.code = 'ETIMEDOUT';
      reject(err);
    }, limit);
    if (typeof timer.unref === 'function') timer.unref();
  });
  const work = Promise.resolve().then(() => promiseFactory());
  work.catch(() => {});
  return Promise.race([work, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function estimateSpeechDurationSec(textOrParts, isEn = false) {
  let text = '';
  if (Array.isArray(textOrParts)) {
    text = textOrParts.map((p) => String(p?.text || p || '')).join(' ');
  } else {
    text = String(textOrParts || '');
  }
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return 0;

  if (isEn) {
    const words = clean.split(/\s+/).filter(Boolean).length;
    return Number(Math.max(1.5, Math.min(35, words / 2.6)).toFixed(2));
  }
  const len = Array.from(clean).length;
  return Number(Math.max(1.5, Math.min(35, len / 4.2)).toFixed(2));
}

function getTrackMetrics(track, trackTagsMap = {}) {
  const tag = trackTagsMap[String(track?.id)] || trackTagsMap[track?.id] || null;
  const energy = Number.isFinite(Number(tag?.energy))
    ? Number(tag.energy)
    : Number.isFinite(Number(track?.energy))
      ? Number(track.energy)
      : null;
  const bpm = Number.isFinite(Number(tag?.bpm))
    ? Number(tag.bpm)
    : Number.isFinite(Number(track?.bpm))
      ? Number(track.bpm)
      : null;
  const genres = Array.isArray(tag?.genres)
    ? tag.genres
    : Array.isArray(track?.genres)
      ? track.genres
      : [];
  const cluster = String(tag?.clusterHint || track?.clusterHint || genres[0] || '').trim().toLowerCase();
  return { energy, bpm, genres, cluster, tag };
}

function fallbackSequenceDailySet(tracks, { anchorTrack = null, trackTagsMap = {}, maxEnergyStep = 0.28 } = {}) {
  const list = Array.isArray(tracks) ? tracks.slice() : [];
  if (list.length <= 1) return list;

  const remaining = list.slice();
  const ordered = [];

  const transitionCost = (prev, cand) => {
    let cost = 0;
    const mPrev = getTrackMetrics(prev, trackTagsMap);
    const mCand = getTrackMetrics(cand, trackTagsMap);
    if (mPrev.energy !== null && mCand.energy !== null) {
      const diff = Math.abs(mPrev.energy - mCand.energy);
      cost += diff * 100;
      if (diff > maxEnergyStep) cost += (diff - maxEnergyStep) * 180;
    }
    if (mPrev.bpm !== null && mCand.bpm !== null && mPrev.bpm > 0 && mCand.bpm > 0) {
      const bpmDiff = Math.abs(mPrev.bpm - mCand.bpm);
      cost += Math.min(60, bpmDiff * 0.7);
    }
    const prevArtists = new Set(rotation.splitArtists(prev?.artist));
    const candArtists = rotation.splitArtists(cand?.artist);
    if (candArtists.some((a) => prevArtists.has(a))) {
      cost += 90;
    }
    return cost;
  };

  if (anchorTrack) {
    let bestIdx = 0;
    let bestCost = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const c = transitionCost(anchorTrack, remaining[i]);
      if (c < bestCost) {
        bestCost = c;
        bestIdx = i;
      }
    }
    ordered.push(remaining.splice(bestIdx, 1)[0]);
  } else {
    ordered.push(remaining.shift());
  }

  while (remaining.length) {
    const last = ordered[ordered.length - 1];
    let bestIdx = 0;
    let bestCost = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const c = transitionCost(last, remaining[i]);
      if (c < bestCost) {
        bestCost = c;
        bestIdx = i;
      }
    }
    ordered.push(remaining.splice(bestIdx, 1)[0]);
  }

  return ordered;
}

function resolveSequencerFn(deps = {}) {
  if (typeof deps.sequencerFn === 'function') return deps.sequencerFn;
  const seq = getSequencerSafe();
  if (seq && typeof seq.sequenceDailySet === 'function') return seq.sequenceDailySet;
  return fallbackSequenceDailySet;
}

function summarizeTrackForTool(track, trackTagsMap = {}, source = 'library') {
  const { energy, bpm, genres, cluster, tag } = getTrackMetrics(track, trackTagsMap);
  return {
    id: track.id,
    name: track.name || '未知曲目',
    artist: track.artist || '未知歌手',
    album: track.album || '',
    durationMs: Number(track.durationMs) || 0,
    ...(bpm !== null ? { bpm } : {}),
    ...(energy !== null ? { energy: Number(energy.toFixed(2)) } : {}),
    ...(genres.length ? { genres: genres.slice(0, 3) } : {}),
    ...(Array.isArray(tag?.sceneTags) && tag.sceneTags.length ? { sceneTags: tag.sceneTags.slice(0, 3) } : {}),
    ...(cluster ? { cluster } : {}),
    source,
    verified: true,
  };
}

function normalizeOutputTrack(track, { reason = '', isDiscovery = false } = {}) {
  return {
    id: track.id,
    name: track.name || '未知曲目',
    artist: track.artist || '未知歌手',
    artistIds: Array.isArray(track.artistIds) ? track.artistIds : [],
    album: track.album || '',
    albumId: track.albumId ?? null,
    cover: track.cover || '',
    durationMs: Number(track.durationMs) || 0,
    pop: Number(track.pop) || 0,
    publishTime: Number(track.publishTime) || 0,
    reason: String(reason || track.reason || '').trim(),
    isDiscovery: Boolean(isDiscovery || track.isDiscovery),
    verified: true,
    ...(track.fromPlaylist ? { fromPlaylist: track.fromPlaylist } : {}),
    ...(Array.isArray(track.fromPlaylists) ? { fromPlaylists: track.fromPlaylists } : {}),
  };
}

// =========================================================================
// Read-Only Tool Execution Engine
// =========================================================================

async function executeReadOnlyTool(name, args = {}, runtime = {}) {
  const toolName = String(name || '').trim();
  if (!ALLOWED_TOOL_NAMES.has(toolName)) {
    return { ok: false, error: 'tool_not_allowed', tool: toolName };
  }

  const deps = runtime.deps || {};
  const stateApi = deps.stateApi || state;
  const blocklist = runtime.blocklist || memory.getBlocklist(stateApi);
  const dislikedIds = runtime.dislikedIds || new Set();
  const trackTagsMap = runtime.trackTagsMap || {};
  const songs = runtime.songs || [];
  const remainingBudgetMs = Math.max(200, Number(runtime.remainingBudgetMs) || 3000);

  switch (toolName) {
    case 'search_my_library': {
      const query = String(args.query || '').trim();
      const queryLower = query.toLowerCase();
      const queryTokens = queryLower
        .split(/[\s,，、/+]+/)
        .map((t) => t.trim())
        .filter((t) => t.length >= 1);
      const genreFilters = (Array.isArray(args.genres) ? args.genres : args.genres ? [args.genres] : [])
        .map((g) => String(g || '').trim().toLowerCase())
        .filter(Boolean);
      const bpmMin = Number.isFinite(Number(args.bpmMin)) ? Number(args.bpmMin) : null;
      const bpmMax = Number.isFinite(Number(args.bpmMax)) ? Number(args.bpmMax) : null;
      const energyMin = Number.isFinite(Number(args.energyMin)) ? Number(args.energyMin) : null;
      const energyMax = Number.isFinite(Number(args.energyMax)) ? Number(args.energyMax) : null;
      const limit = Math.max(1, Math.min(15, Math.floor(Number(args.limit) || 8)));
      const allowLongMix = Boolean(deps.allowLongMix) || LONG_MIX_EXPLICIT_RE.test(query);

      const recentPlayIds = new Set(
        (runtime.recentPlays || []).slice(-12).map((p) => String(p?.id ?? ''))
      );

      const scored = [];
      for (const s of songs) {
        if (isRoutineDisqualifiedTrack(s, { blocklist, dislikedIds, allowLongMix })) continue;
        const { energy, bpm, genres, cluster, tag } = getTrackMetrics(s, trackTagsMap);

        if (bpmMin !== null && (bpm === null || bpm < bpmMin)) continue;
        if (bpmMax !== null && (bpm === null || bpm > bpmMax)) continue;
        if (energyMin !== null && (energy === null || energy < energyMin)) continue;
        if (energyMax !== null && (energy === null || energy > energyMax)) continue;

        const genreText = [...genres, cluster, ...(Array.isArray(tag?.sceneTags) ? tag.sceneTags : [])]
          .join(' ')
          .toLowerCase();
        if (genreFilters.length) {
          const hitGenre = genreFilters.some((g) => genreText.includes(g));
          if (!hitGenre) continue;
        }

        const hay = [
          s.name,
          s.artist,
          s.album,
          ...(Array.isArray(s.fromPlaylists) ? s.fromPlaylists : s.fromPlaylist ? [s.fromPlaylist] : []),
          genreText,
          tag?.mood || '',
          ...(Array.isArray(tag?.moods) ? tag.moods : []),
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();

        let score = 10;
        if (queryLower) {
          if (hay.includes(queryLower)) {
            score += 55;
          } else {
            let tokenHits = 0;
            for (const tok of queryTokens) {
              if (hay.includes(tok)) tokenHits += 1;
            }
            if (tokenHits > 0) {
              score += Math.round((tokenHits / queryTokens.length) * 45);
            } else {
              // Support unspaced Chinese compound queries like "深夜爵士"
              const cjkRuns = queryLower.match(/[\u3400-\u9fff]{4,}/g) || [];
              let cjkHits = 0;
              let cjkPairs = 0;
              for (const run of cjkRuns) {
                for (let i = 0; i <= run.length - 2; i += 2) {
                  const pair = run.slice(i, i + 2);
                  cjkPairs += 1;
                  if (hay.includes(pair)) cjkHits += 1;
                }
              }
              if (cjkHits === 0) continue;
              score += Math.round((cjkHits / Math.max(1, cjkPairs)) * 40);
            }
          }
        }
        if (genreFilters.length) score += 20;
        if (recentPlayIds.has(String(s.id))) score -= 25;
        if (s.isLiked) score += 6;

        scored.push({ song: s, score });
      }

      scored.sort((a, b) => b.score - a.score || (Number(b.song.pop) || 0) - (Number(a.song.pop) || 0));
      const picked = scored.slice(0, limit).map((x) => x.song);

      for (const s of picked) {
        runtime.verifiedLibraryPool?.set(String(s.id), s);
      }

      return {
        ok: true,
        count: picked.length,
        tracks: picked.map((s) => summarizeTrackForTool(s, trackTagsMap, 'library')),
      };
    }

    case 'search_netease_verified': {
      const query = String(args.query || '').trim();
      if (!query) {
        return { ok: false, error: 'missing_query', tracks: [] };
      }
      const limit = Math.max(1, Math.min(8, Math.floor(Number(args.limit) || 5)));
      const allowLongMix = Boolean(deps.allowLongMix) || LONG_MIX_EXPLICIT_RE.test(query);

      const searchSongsFn =
        typeof deps.searchSongsFn === 'function' ? deps.searchSongsFn : getNeteaseSafe()?.searchSongs;
      const isPlayableFn =
        typeof deps.isPlayableFn === 'function'
          ? deps.isPlayableFn
          : getAudioCacheSafe()?.isTrackPlayable;

      if (typeof searchSongsFn !== 'function') {
        return { ok: false, error: 'search_unavailable', tracks: [] };
      }

      const rawList = await runWithTimeout(
        () => searchSongsFn(query, Math.min(18, limit * 3)),
        Math.min(remainingBudgetMs, 3500),
        'search_netease_verified'
      );

      const filtered = (Array.isArray(rawList) ? rawList : []).filter(
        (t) => !isRoutineDisqualifiedTrack(t, { blocklist, dislikedIds, allowLongMix })
      );

      const verified = [];
      const seenKeys = new Set();
      for (const cand of filtered) {
        if (verified.length >= limit) break;
        const key = trackTitleArtistKey(cand) || String(cand.id);
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);

        let playable = true;
        if (typeof isPlayableFn === 'function') {
          try {
            playable = Boolean(
              await runWithTimeout(
                () => isPlayableFn(cand),
                Math.min(1500, remainingBudgetMs),
                'verify_playable'
              )
            );
          } catch {
            playable = false;
          }
        }
        if (!playable) continue;

        const verifiedTrack = { ...cand, isDiscovery: true, discoverySource: 'search', verified: true };
        verified.push(verifiedTrack);
        runtime.verifiedNeteasePool?.set(String(cand.id), verifiedTrack);
      }

      return {
        ok: true,
        query,
        kind: String(args.kind || 'track'),
        count: verified.length,
        tracks: verified.map((t) => summarizeTrackForTool(t, trackTagsMap, 'netease')),
      };
    }

    case 'get_musicology_card': {
      const trackId = args.trackId !== undefined && args.trackId !== null ? String(args.trackId).trim() : '';
      const lookupTrack =
        (trackId &&
          (runtime.verifiedNeteasePool?.get(trackId) ||
            runtime.verifiedLibraryPool?.get(trackId) ||
            songs.find((s) => String(s.id) === trackId))) ||
        null;
      const artist = String(args.artist || lookupTrack?.artist || '').trim();
      const name = String(args.name || lookupTrack?.name || '').trim();
      if (!artist && !name && !lookupTrack) {
        return { ok: false, error: 'missing_track_or_artist', card: null };
      }

      const targetTrack = lookupTrack || {
        id: trackId || undefined,
        name,
        artist,
      };

      const musicologyMod = getMusicologySafe();
      const cardFn =
        typeof deps.getMusicologyCardFn === 'function'
          ? deps.getMusicologyCardFn
          : musicologyMod?.getMusicologyCard;

      let card = null;
      if (typeof cardFn === 'function') {
        try {
          card = await runWithTimeout(
            () => cardFn(targetTrack, { timeoutMs: Math.min(2500, remainingBudgetMs), stateApi }),
            Math.min(remainingBudgetMs, 3000),
            'get_musicology_card'
          );
        } catch {
          card = null;
        }
      }

      if (!card && artist) {
        const bioFn = typeof deps.getArtistBioFn === 'function' ? deps.getArtistBioFn : artistBio.getArtistBio;
        try {
          const bio = await runWithTimeout(
            () => bioFn(artist, { stateApi, allowNetwork: Boolean(deps.allowBioNetwork), timeoutMs: 1800 }),
            Math.min(remainingBudgetMs, 2000),
            'get_artist_bio'
          );
          if (bio && bio.summary) {
            card = {
              artist,
              trackName: name,
              summary: String(bio.summary).slice(0, 260),
              years: Array.isArray(bio.years) ? bio.years : artistBio.extractYears(bio.summary),
              source: bio.source || 'bio',
            };
          }
        } catch {
          card = null;
        }
      }

      if (!card) {
        const { genres, bpm, energy } = getTrackMetrics(targetTrack, trackTagsMap);
        const bits = [];
        if (genres.length) bits.push(`流派: ${genres.join('/')}`);
        if (bpm) bits.push(`BPM: ${bpm}`);
        if (energy !== null) bits.push(`能量: ${energy.toFixed(2)}`);
        card = {
          artist,
          trackName: name,
          summary: bits.length ? bits.join(' · ') : '暂无更多乐评百科资料，请聚焦器乐质感与旋律情绪。',
          years: [],
          source: 'local_fallback',
        };
      }

      const formatted =
        (musicologyMod && typeof musicologyMod.formatCardForPrompt === 'function'
          ? musicologyMod.formatCardForPrompt(card, { maxChars: 320, isEn: runtime.isEn })
          : '') || formatMusicologyCardCompact(card, 320);

      const cardKey = trackId || `${artist}::${name}`;
      runtime.collectedCards?.set(cardKey, { ...card, formatted });

      return {
        ok: true,
        card: {
          artist: card.artist || artist,
          trackName: card.trackName || name,
          years: Array.isArray(card.years) ? card.years : [],
          summary: formatted,
        },
      };
    }

    case 'get_listener_history': {
      const artist = String(args.artist || '').trim();
      const scope = String(args.scope || (artist ? 'artist' : 'recent')).trim().toLowerCase();
      const plays = runtime.recentPlays || [];
      const favorites =
        Array.isArray(deps.favorites)
          ? deps.favorites
          : typeof stateApi.getFavorites === 'function'
            ? stateApi.getFavorites()
            : [];
      const nb = (deps.agentMemory || agentMemory).getNotebook();

      if (scope === 'artist' && artist) {
        const acctMod = getAccountSignalsSafe();
        const historyFn =
          typeof deps.getArtistPersonalHistoryFn === 'function'
            ? deps.getArtistPersonalHistoryFn
            : acctMod?.getArtistPersonalHistory;
        if (typeof historyFn === 'function') {
          try {
            const signals =
              deps.accountSignals ||
              (acctMod && typeof acctMod.getCachedSignals === 'function'
                ? acctMod.getCachedSignals({ stateApi })
                : null);
            const info = await historyFn(artist, { signals, songs, plays });
            if (info && typeof info === 'object') {
              return { ok: true, scope: 'artist', artist, history: info };
            }
          } catch {
            // fall through to local computation
          }
        }

        const normTarget = memory.normalizeArtistName(artist);
        const matchingSongs = songs.filter((s) =>
          memory.splitTrackArtists(s.artist).includes(normTarget)
        );
        const recentArtistPlays = plays.filter((p) =>
          memory.splitTrackArtists(p.artist).includes(normTarget)
        );
        return {
          ok: true,
          scope: 'artist',
          artist,
          history: {
            likedCount: matchingSongs.length,
            sampleTracks: matchingSongs.slice(0, 5).map((s) => s.name),
            recentPlayCount: recentArtistPlays.length,
            isFollowed: false,
            topRecordRank: null,
          },
        };
      }

      if (scope === 'favorites') {
        return {
          ok: true,
          scope: 'favorites',
          savedFavorites: favorites.slice(-8).map((f) => ({ name: f.name, artist: f.artist })),
          sessionFavorites: (nb.recentFavorites || []).slice(-5),
        };
      }

      return {
        ok: true,
        scope,
        recentPlays: plays.slice(-8).map((p) => ({ name: p.name, artist: p.artist })),
        skipStreak: {
          count: nb.skipStreak?.count || 0,
          tracks: (nb.skipStreak?.tracks || []).slice(-3).map((t) => ({
            name: t.name,
            elapsedSec: t.elapsedSec,
            cluster: t.cluster,
          })),
        },
        recentFavoritesCount: favorites.length,
      };
    }

    case 'check_queue_clock': {
      const time = runtime.time || getBrainSafe()?.getTimeContext() || {};
      const queue = Array.isArray(deps.currentQueue) ? deps.currentQueue : [];
      const nb = (deps.agentMemory || agentMemory).getNotebook();
      return {
        ok: true,
        clock: {
          dateStr: time.dateStr || '',
          dayOfWeek: time.dayOfWeek || '',
          timeStr: time.timeStr || '',
          slot: time.slot || '',
          slotId: time.slotId || '',
        },
        station: runtime.station
          ? { id: runtime.station.id, name: runtime.station.name, freq: runtime.station.freq || '' }
          : null,
        nowPlaying: runtime.nowPlaying
          ? { id: runtime.nowPlaying.id, name: runtime.nowPlaying.name, artist: runtime.nowPlaying.artist }
          : null,
        queueLength: queue.length,
        upcomingPreview: queue.slice(0, 3).map((t) => ({ id: t.id, name: t.name, artist: t.artist })),
        talkFrequency: runtime.settings?.talkFrequency || 'normal',
        activeScene: nb.activeScene?.text || '',
      };
    }

    case 'update_show_notebook': {
      if (runtime.allowActions === false) {
        return { ok: false, error: 'tool_not_allowed', tool: toolName };
      }
      const noteText = String(args.note || '').trim();
      const memApi = deps.agentMemory || agentMemory;
      const res = memApi.addNotebookNote(noteText);
      return {
        ok: Boolean(res.ok),
        ...(res.ok ? { savedNote: res.note.text, totalNotes: res.total } : { error: res.reason }),
      };
    }

    default:
      return { ok: false, error: 'tool_not_allowed', tool: toolName };
  }
}

function formatMusicologyCardCompact(card, maxChars = 320) {
  if (!card || typeof card !== 'object') return '';
  if (typeof card.formatted === 'string' && card.formatted.trim()) {
    return card.formatted.trim().slice(0, maxChars);
  }
  const bits = [];
  if (card.artist) bits.push(card.artist);
  if (card.trackName) bits.push(`《${card.trackName}》`);
  if (card.origin || card.area) bits.push(`地区:${card.origin || card.area}`);
  if (card.beginYear) bits.push(`始于${card.beginYear}`);
  if (card.summary) bits.push(String(card.summary).replace(/\s+/g, ' ').trim());
  if (card.albumNote) bits.push(`专辑:${String(card.albumNote).replace(/\s+/g, ' ').trim()}`);
  if (card.lyricSnippet) bits.push(`歌词:「${String(card.lyricSnippet).replace(/\s+/g, ' ').trim()}」`);
  return bits.join(' · ').slice(0, maxChars).trim();
}

function safeExtractJson(rawText) {
  const s = String(rawText || '').trim();
  if (!s) return null;
  const brain = getBrainSafe();
  if (brain && typeof brain.extractJson === 'function') {
    try {
      return brain.extractJson(s);
    } catch {
      return null;
    }
  }
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      return JSON.parse(s.slice(start, end + 1));
    } catch {
      return null;
    }
  }
  return null;
}

// =========================================================================
// Stage 2: Director (Bounded Tool Loop + Playable Track Locking + Sequencer)
// =========================================================================

async function runDirector({
  message = '',
  mode = 'music',
  nowPlaying = null,
  host = null,
  station = null,
  weather = null,
  settings = {},
  recentMessages = [],
  coreProfile = '',
  episodesText = '',
  notebookText = '',
  deterministicActions = [],
  allowActions = true,
  deps = {},
} = {}) {
  const brain = getBrainSafe();
  const stateApi = deps.stateApi || state;
  const transport = deps.transport || llmTransport;
  const memApi = deps.agentMemory || agentMemory;
  const activeHost = brain ? brain.resolveActiveHost({ host, settings }) : hosts.getHost(host?.id || 'hean');
  const isEn = activeHost.language === 'en';
  const time = deps.time || (brain ? brain.getTimeContext() : { timeStr: '', slot: '', slotId: '' });

  const songs = Array.isArray(deps.songs)
    ? deps.songs
    : typeof stateApi.getSongs === 'function'
      ? stateApi.getSongs()
      : [];
  const recentPlays = Array.isArray(deps.recentPlays)
    ? deps.recentPlays
    : typeof stateApi.getPlays === 'function'
      ? stateApi.getPlays()
      : [];
  const trackTagsMap = unwrapTrackTagsMap(
    deps.trackTags !== undefined
      ? deps.trackTags
      : typeof stateApi.getTrackTags === 'function'
        ? stateApi.getTrackTags()
        : {}
  );
  const blocklist = deps.blocklist || memory.getBlocklist(stateApi);
  const acctMod = getAccountSignalsSafe();
  const dislikedIds =
    deps.dislikedIds instanceof Set
      ? deps.dislikedIds
      : acctMod && typeof acctMod.getDislikedTrackIds === 'function'
        ? acctMod.getDislikedTrackIds({ stateApi })
        : new Set();

  const verifiedLibraryPool = new Map();
  const verifiedNeteasePool = new Map();
  const collectedCards = new Map();
  const toolTrace = [];

  const isSpeechOnly = mode === 'speech-only';
  const hasPlaylistTakeover = Array.isArray(deterministicActions)
    ? deterministicActions.some((a) => a && a.type === 'play_playlist')
    : false;
  const forbidMusicSelection = isSpeechOnly || hasPlaylistTakeover;

  const maxRounds = Math.min(
    MAX_TOOL_ROUNDS,
    Math.max(0, Number.isFinite(Number(deps.maxToolRounds)) ? Math.floor(Number(deps.maxToolRounds)) : MAX_TOOL_ROUNDS)
  );
  const loopBudgetMs = Math.min(
    TOOL_LOOP_BUDGET_MS,
    Math.max(300, Number.isFinite(Number(deps.toolBudgetMs)) ? Number(deps.toolBudgetMs) : TOOL_LOOP_BUDGET_MS)
  );
  const directorTier = deps.directorTier || 'strong';
  const targetTrackCount = Math.max(1, Math.min(6, Number(deps.targetTrackCount) || 4));

  const systemBlocks = [
    {
      text: [
        'You are the Radio Music Director for ChrisFM. Your job is planning & verifying music/facts BEFORE the host speaks.',
        'Hard Rules:',
        '1. Use at most 2 bounded read-only tool rounds. NEVER fabricate track IDs, song titles, or artist facts.',
        '2. Every selected track MUST come from search_my_library or search_netease_verified results (verified playable).',
        '3. Tools are strictly read-only. Never attempt admin mutations inside tools.',
        forbidMusicSelection
          ? '4. This turn is speech-only / playlist takeover: return action="chat" and trackIds=[]. You may optionally inspect get_musicology_card for nowPlaying.'
          : '4. If the listener wants music/vibe/shift, search & verify 3-4 playable tracks, then return strict JSON with action="play" and trackIds=[...]. If pure conversation, return action="chat" and trackIds=[].',
      ].join('\n'),
      cacheable: true,
    },
    coreProfile ? { text: coreProfile, cacheable: true } : null,
  ].filter(Boolean);

  const userContextLines = [
    `## Current Time & Station\n${time.dateStr || ''} ${time.dayOfWeek || ''} ${time.timeStr || ''} · ${time.slot || ''}${
      station ? ` | Station: ${station.freq || ''} ${station.name || ''}` : ''
    }`,
    nowPlaying ? `## Now Playing\n${nowPlaying.name} - ${nowPlaying.artist}${nowPlaying.album ? ` (${nowPlaying.album})` : ''} [id:${nowPlaying.id ?? ''}]` : '',
    weather?.radioBrief ? `## Weather\n${weather.radioBrief}` : '',
    episodesText || '',
    notebookText || '',
    `## Listener Message\n${String(message || '').trim()}`,
    `## Output Contract\nWhen ready (after 0..2 tool rounds), output strict JSON only:\n{"action":"${forbidMusicSelection ? 'chat' : 'play|chat'}","intentSummary":"...","angle":"...","segmentType":"cold_open|bridge|quick_touch","segueStyle":"intro|cross|tail","trackIds":["<verified_id>"],"tracks":[{"id":"<verified_id>","name":"...","artist":"...","reason":"..."}],"seriesOptions":[],"actions":[]}`,
  ].filter(Boolean);

  const conversation = [{ role: 'user', content: userContextLines.join('\n\n') }];
  const loopStartedAt = Date.now();
  let toolRoundsUsed = 0;
  let budgetExhausted = false;
  let lastResponse = null;
  let parsedPlan = null;

  const offeredTools = allowActions
    ? TOOL_DEFS
    : TOOL_DEFS.filter((t) => t.name !== 'update_show_notebook');

  for (let step = 0; step <= maxRounds; step++) {
    const elapsed = Date.now() - loopStartedAt;
    const remainingForTools = loopBudgetMs - elapsed;
    const toolBudgetHit = step < maxRounds && remainingForTools <= 250;
    if (toolBudgetHit) budgetExhausted = true;
    const canOfferTools = step < maxRounds && !toolBudgetHit;

    let res;
    try {
      res = await transport.complete({
        systemBlocks,
        messages: conversation,
        tools: canOfferTools ? offeredTools : [],
        tier: directorTier,
        jsonMode: !canOfferTools,
        timeoutMs: canOfferTools ? Math.min(remainingForTools, 7000) : Math.min(20000, Number(deps.timeoutMs) || 20000),
        priority: 'interactive',
        fetchFn: deps.fetchFn,
        callAgyFn: deps.callAgyFn,
      });
    } catch (err) {
      if (elapsed >= loopBudgetMs || /timeout/i.test(String(err?.message || ''))) {
        budgetExhausted = true;
      }
      break;
    }

    lastResponse = res;
    const toolCalls = canOfferTools && Array.isArray(res.toolCalls) ? res.toolCalls : [];

    if (!toolCalls.length) {
      parsedPlan = safeExtractJson(res.text);
      break;
    }

    toolRoundsUsed += 1;
    conversation.push({
      role: 'assistant',
      content: res.text || '',
      toolCalls,
    });

    const cappedCalls = toolCalls.slice(0, MAX_TOOL_CALLS_PER_ROUND);
    for (const tc of cappedCalls) {
      const nowElapsed = Date.now() - loopStartedAt;
      const rem = loopBudgetMs - nowElapsed;
      if (rem <= 150) {
        budgetExhausted = true;
        toolTrace.push({ round: toolRoundsUsed, name: tc.name, ok: false, elapsedMs: 0, error: 'tool_budget_exhausted' });
        conversation.push({
          role: 'tool',
          toolCallId: tc.id,
          name: tc.name,
          content: JSON.stringify({ ok: false, error: 'tool_budget_exhausted' }),
        });
        continue;
      }

      const t0 = Date.now();
      let result;
      try {
        result = await runWithTimeout(
          () =>
            executeReadOnlyTool(tc.name, tc.arguments || {}, {
              deps,
              songs,
              recentPlays,
              trackTagsMap,
              blocklist,
              dislikedIds,
              verifiedLibraryPool,
              verifiedNeteasePool,
              collectedCards,
              nowPlaying,
              station,
              settings,
              time,
              isEn,
              allowActions: Boolean(allowActions),
            }),
          rem,
          `tool:${tc.name}`
        );
      } catch (err) {
        result = { ok: false, error: err?.code === 'ETIMEDOUT' ? 'tool_timeout' : String(err?.message || 'tool_error') };
        if (err?.code === 'ETIMEDOUT') budgetExhausted = true;
      }

      const elapsedMs = Date.now() - t0;
      toolTrace.push({
        round: toolRoundsUsed,
        name: tc.name,
        ok: Boolean(result?.ok),
        elapsedMs,
        ...(result?.count !== undefined ? { count: result.count } : {}),
        ...(result?.error ? { error: result.error } : {}),
      });

      conversation.push({
        role: 'tool',
        toolCallId: tc.id,
        name: tc.name,
        content: JSON.stringify(result),
      });
    }

    if (Date.now() - loopStartedAt >= loopBudgetMs) {
      budgetExhausted = true;
      break;
    }
  }

  // Lock verified playable tracks strictly against verified pools / real library (ZERO hallucinations!)
  const planObj = parsedPlan && typeof parsedPlan === 'object' ? parsedPlan : {};
  const desiredAction = forbidMusicSelection
    ? 'chat'
    : String(planObj.action || '').trim().toLowerCase() === 'chat'
      ? 'chat'
      : 'play';

  let lockedTracks = [];
  if (!forbidMusicSelection && desiredAction === 'play') {
    const libraryById = new Map(songs.map((s) => [String(s.id), s]));
    const libraryByKey = new Map();
    for (const s of songs) {
      const k = trackTitleArtistKey(s);
      if (k && !libraryByKey.has(k)) libraryByKey.set(k, s);
    }

    const poolByKey = new Map();
    for (const t of [...verifiedNeteasePool.values(), ...verifiedLibraryPool.values()]) {
      const k = trackTitleArtistKey(t);
      if (k && !poolByKey.has(k)) poolByKey.set(k, t);
    }

    const requestedRefs = [];
    if (Array.isArray(planObj.tracks)) {
      for (const item of planObj.tracks) {
        if (!item || typeof item !== 'object') continue;
        requestedRefs.push({
          id: item.id !== undefined && item.id !== null ? String(item.id).trim() : '',
          name: String(item.name || '').trim(),
          artist: String(item.artist || '').trim(),
          reason: String(item.reason || '').trim(),
        });
      }
    }
    if (Array.isArray(planObj.trackIds)) {
      for (const rawId of planObj.trackIds) {
        const idStr = String(rawId ?? '').trim();
        if (idStr && !requestedRefs.some((r) => r.id === idStr)) {
          requestedRefs.push({ id: idStr, name: '', artist: '', reason: '' });
        }
      }
    }

    const allowLongMix = Boolean(deps.allowLongMix) || LONG_MIX_EXPLICIT_RE.test(message);
    const seenIds = new Set();
    const seenKeys = new Set();
    const seenPrimaryArtists = new Set();
    const allowSingleArtistRepeat = Boolean(
      message && [...songs, ...verifiedNeteasePool.values()].some((s) => {
        const ar = rotation.splitArtists(s.artist)[0] || '';
        return ar.length >= 2 && normCompact(message).includes(normCompact(ar));
      })
    );

    const tryLockCandidate = async (cand, reason = '', alreadyPlayabilityChecked = false) => {
      if (!cand || lockedTracks.length >= targetTrackCount) return false;
      const idStr = String(cand.id);
      if (seenIds.has(idStr)) return false;
      const key = trackTitleArtistKey(cand);
      if (key && seenKeys.has(key)) return false;
      if (isRoutineDisqualifiedTrack(cand, { blocklist, dislikedIds, allowLongMix })) return false;

      const primaryArtist = rotation.splitArtists(cand.artist)[0] || '';
      if (!allowSingleArtistRepeat && primaryArtist && seenPrimaryArtists.has(primaryArtist)) {
        return false;
      }

      if (!alreadyPlayabilityChecked && typeof deps.isPlayableFn === 'function') {
        try {
          const ok = await runWithTimeout(() => deps.isPlayableFn(cand), 1500, 'lock_verify_playable');
          if (!ok) return false;
        } catch {
          return false;
        }
      }

      seenIds.add(idStr);
      if (key) seenKeys.add(key);
      if (primaryArtist) seenPrimaryArtists.add(primaryArtist);
      lockedTracks.push(normalizeOutputTrack(cand, { reason, isDiscovery: cand.isDiscovery }));
      return true;
    };

    for (const ref of requestedRefs) {
      if (lockedTracks.length >= targetTrackCount) break;
      let resolved = null;
      let alreadyVerified = false;

      if (ref.id && verifiedNeteasePool.has(ref.id)) {
        resolved = verifiedNeteasePool.get(ref.id);
        alreadyVerified = true;
      } else if (ref.id && verifiedLibraryPool.has(ref.id)) {
        resolved = verifiedLibraryPool.get(ref.id);
      } else if (ref.id && libraryById.has(ref.id)) {
        resolved = libraryById.get(ref.id);
      } else if (ref.name) {
        const key = trackTitleArtistKey(ref);
        if (key && poolByKey.has(key)) {
          resolved = poolByKey.get(key);
          alreadyVerified = verifiedNeteasePool.has(String(resolved.id));
        } else if (key && libraryByKey.has(key)) {
          resolved = libraryByKey.get(key);
        }
      }

      if (resolved) {
        await tryLockCandidate(resolved, ref.reason, alreadyVerified);
      }
    }

    // Backfill strictly from verified tool pools if Director's selections were empty or filtered out
    if (lockedTracks.length === 0) {
      for (const cand of verifiedNeteasePool.values()) {
        if (lockedTracks.length >= Math.min(3, targetTrackCount)) break;
        await tryLockCandidate(cand, '', true);
      }
      for (const cand of verifiedLibraryPool.values()) {
        if (lockedTracks.length >= Math.min(3, targetTrackCount)) break;
        await tryLockCandidate(cand, '', false);
      }
    }

    // Sequence locked tracks BEFORE Stage 3 Host Writer speaks
    if (lockedTracks.length >= 2) {
      const sequencerFn = resolveSequencerFn(deps);
      try {
        const sequenced = sequencerFn(lockedTracks, {
          anchorTrack: nowPlaying,
          trackTagsMap,
          maxEnergyStep: 0.28,
        });
        if (Array.isArray(sequenced) && sequenced.length === lockedTracks.length) {
          lockedTracks = sequenced;
        }
      } catch {
        // Keep lockedTracks order if custom sequencer throws
      }
    }
  }

  // Optionally fetch lead track musicology card if not already fetched during tool calls
  if (lockedTracks.length > 0 && collectedCards.size === 0 && typeof deps.getMusicologyCardFn === 'function') {
    const lead = lockedTracks[0];
    try {
      const card = await runWithTimeout(
        () => deps.getMusicologyCardFn(lead, { timeoutMs: 2000, stateApi }),
        2200,
        'auto_lead_musicology'
      );
      if (card) {
        collectedCards.set(String(lead.id), { ...card, formatted: formatMusicologyCardCompact(card, 320) });
      }
    } catch {
      // non-fatal
    }
  }

  const finalAction = !forbidMusicSelection && desiredAction === 'play' && lockedTracks.length > 0 ? 'play' : 'chat';

  return {
    action: finalAction,
    lockedTracks,
    musicologyCards: Array.from(collectedCards.values()),
    toolTrace,
    toolRoundsUsed,
    budgetExhausted,
    directorNotes: String(planObj.intentSummary || planObj.angle || '').trim(),
    suggestedSegmentType: String(planObj.segmentType || '').trim(),
    suggestedSegueStyle: String(planObj.segueStyle || '').trim(),
    seriesOptions: Array.isArray(planObj.seriesOptions) ? planObj.seriesOptions : [],
    llmActions: Array.isArray(planObj.actions) ? planObj.actions : [],
    transportProvider: lastResponse?.provider || '',
    memApi,
  };
}

// =========================================================================
// Stage 3: Host Writer (Grounded Narration Only From Locked Tracklist + Cards)
// =========================================================================

async function runHostWriter({
  message = '',
  mode = 'music',
  nowPlaying = null,
  host = null,
  station = null,
  weather = null,
  settings = {},
  recentMessages = [],
  directorResult = null,
  coreProfile = '',
  episodesText = '',
  notebookText = '',
  deterministicActions = [],
  allowActions = true,
  criticFeedback = null,
  deps = {},
} = {}) {
  const brain = getBrainSafe();
  const stateApi = deps.stateApi || state;
  const transport = deps.transport || llmTransport;
  const activeHost = brain ? brain.resolveActiveHost({ host, settings }) : hosts.getHost(host?.id || 'hean');
  const isEn = activeHost.language === 'en';
  const time = deps.time || (brain ? brain.getTimeContext() : { timeStr: '', slot: '', slotId: '', dayOfWeek: '', dayOfWeekEn: '' });
  const radioName = String(settings.radioName || 'ChrisFM').trim() || 'ChrisFM';
  const personaDoc = brain && typeof brain.loadPersonaDoc === 'function' ? brain.loadPersonaDoc() : '';

  const lockedTracks = Array.isArray(directorResult?.lockedTracks) ? directorResult.lockedTracks : [];
  const cards = Array.isArray(directorResult?.musicologyCards) ? directorResult.musicologyCards : [];
  const action = directorResult?.action === 'play' && lockedTracks.length > 0 ? 'play' : 'chat';

  const playlists = Array.isArray(deps.playlists)
    ? deps.playlists
    : typeof stateApi.getPlaylists === 'function'
      ? stateApi.getPlaylists()
      : [];

  const validatedDeterministic = allowActions
    ? actionsMod.validateActions(deterministicActions, {
        playlists,
        currentTrack: nowPlaying,
        userMessage: message,
        hosts: hosts.HOSTS,
      })
    : [];

  const systemBlocks = [
    {
      text: [
        personaDoc,
        `## On-Air Host\nStation: ${radioName}\nHost: ${activeHost.name} (${activeHost.label} · ${isEn ? 'English' : '中文'})\n${activeHost.personaPrompt || ''}`,
      ]
        .filter(Boolean)
        .join('\n\n'),
      cacheable: true,
    },
    coreProfile ? { text: coreProfile, cacheable: true } : null,
  ].filter(Boolean);

  const lockedTrackText = lockedTracks.length
    ? lockedTracks
        .map((t, i) => `${i + 1}. ${t.name} - ${t.artist}${t.album ? ` (${t.album})` : ''}${t.reason ? ` — ${t.reason}` : ''}`)
        .join('\n')
    : '（本轮不换歌，专注回应听众）';

  const cardText = cards.length
    ? cards.map((c) => `- ${formatMusicologyCardCompact(c, 320)}`).join('\n')
    : '';

  const recentDialog = (Array.isArray(recentMessages) ? recentMessages : [])
    .slice(-6)
    .map((m) => `${m.role === 'user' ? '听众' : m.hostName || activeHost.name}: ${String(m.say || m.text || '').trim()}`)
    .filter(Boolean)
    .join('\n');

  const feedbackBlock =
    Array.isArray(criticFeedback) && criticFeedback.length
      ? `## 质检改写指令（务必一次性全部修正）\n${criticFeedback
          .map((v) => `- [${v.code}] ${v.message || v.detail || v.match || ''}`)
          .join('\n')}`
      : '';

  const actionsInstruction = allowActions
    ? '仅当听众明确要求控制动作且系统未执行时输出 actions，否则返回 []。'
    : '公网只读安全门禁：actions 必须严格为 []。';

  const defaultSegmentType =
    mode === 'speech-only'
      ? 'quick_touch'
      : directorResult?.suggestedSegmentType || (action === 'play' ? 'cold_open' : 'bridge');
  const defaultSegue = directorResult?.suggestedSegueStyle || (action === 'play' ? 'intro' : 'cross');

  const userPrompt = [
    `## 当前现场\n时间：${time.dateStr || ''} ${time.dayOfWeek || ''} ${time.timeStr || ''} · ${time.slot || ''}${
      station ? `\n频点：${station.freq || ''} ${station.name || ''}` : ''
    }${weather?.radioBrief ? `\n天气：${weather.radioBrief}` : ''}${
      nowPlaying ? `\n正在播放：${nowPlaying.name} - ${nowPlaying.artist}` : ''
    }`,
    episodesText || '',
    notebookText || '',
    recentDialog ? `## 近期对话\n${recentDialog}` : '',
    `## 已锁定的最终歌单（严禁擅自更改或编造名单外曲目）\n${lockedTrackText}`,
    cardText ? `## 核实乐评资料卡（自然融进语言，严禁背百科）\n${cardText}` : '',
    directorResult?.directorNotes ? `## 编导视角提示\n${directorResult.directorNotes}` : '',
    feedbackBlock,
    `## 听众消息\n${String(message || '').trim()}`,
    `## 写作要求\n- 用自然贴耳的电台口语写 parts（呼吸短句数组）与 say（完整口播词），严禁 Markdown、Emoji、AI 客服腔与套话模板。\n- ${actionsInstruction}\n- 只输出严格合法 JSON：\n{"segmentTitle":"2-5词时刻标题","segmentType":"${defaultSegmentType}","segueStyle":"${defaultSegue}","parts":["第一句","第二句"],"say":"完整口播","reply":"聊天展示文本","actions":[]}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const writerTier = deps.writerTier || (criticFeedback ? 'fast' : 'fast');
  const res = await transport.complete({
    systemBlocks,
    messages: [{ role: 'user', content: userPrompt }],
    tools: [],
    tier: writerTier,
    jsonMode: true,
    timeoutMs: Number(deps.timeoutMs) || 30000,
    priority: 'interactive',
    fetchFn: deps.fetchFn,
    callAgyFn: deps.callAgyFn,
  });

  const parsed = safeExtractJson(res.text) || {};
  const cleanSpoken = brain?.cleanSpokenText || ((s) => String(s || '').trim());
  const normalizePartsFn =
    brain?.normalizeParts ||
    ((parts, fallback) => (Array.isArray(parts) && parts.length ? parts.map(cleanSpoken).filter(Boolean) : fallback ? [cleanSpoken(fallback)] : []));
  const joinPartsFn = brain?.joinSpeechParts || ((parts) => (Array.isArray(parts) ? parts.join(' ') : ''));
  const normalizeSegType = (t, fb) => {
    const valid = new Set(['cold_open', 'bridge', 'quick_touch', 'station_id', 'silence']);
    const s = String(t || '').trim().toLowerCase();
    return valid.has(s) ? s : fb;
  };
  const normalizeSegue = (s, fb) => {
    const v = String(s || '').trim().toLowerCase();
    return v === 'tail' || v === 'cross' || v === 'intro' ? v : fb;
  };

  const segmentType = normalizeSegType(parsed.segmentType, normalizeSegType(defaultSegmentType, 'bridge'));
  const segueStyle = normalizeSegue(parsed.segueStyle, normalizeSegue(defaultSegue, 'cross'));
  const rawSay = cleanSpoken(parsed.say || parsed.reply || (typeof res.text === 'string' && !parsed.parts ? '' : ''));
  const parts = normalizePartsFn(parsed.parts, rawSay, segmentType, isEn);
  const say = rawSay || joinPartsFn(parts, isEn);
  const fallbackTitle = brain?.defaultSegmentTitle
    ? brain.defaultSegmentTitle(time, isEn, segmentType)
    : isEn
      ? 'Late Shift Note'
      : '此刻频率';
  const segmentTitle = cleanSpoken(parsed.segmentTitle || parsed.title || '') || fallbackTitle;

  const candidateActions = [
    ...(Array.isArray(directorResult?.llmActions) ? directorResult.llmActions : []),
    ...(Array.isArray(parsed.actions) ? parsed.actions : []),
  ];
  const validatedLlmActions = allowActions
    ? actionsMod.validateActions(candidateActions, {
        playlists,
        currentTrack: nowPlaying,
        userMessage: message,
        hosts: hosts.HOSTS,
      })
    : [];
  const mergedActions = allowActions
    ? actionsMod.mergeActions(validatedDeterministic, validatedLlmActions)
    : [];

  return {
    segmentTitle,
    segmentType,
    segueStyle,
    parts,
    say,
    reply: String(parsed.reply || say).trim(),
    actions: mergedActions,
    seriesOptions: Array.isArray(directorResult?.seriesOptions) ? directorResult.seriesOptions : [],
    hostId: activeHost.id,
    hostName: activeHost.name,
    transportProvider: res.provider || '',
  };
}

// =========================================================================
// Stage 4: 0ms Mechanical Critic (Zero-Token Deterministic Quality Gate)
// =========================================================================

function bigramDice(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const counts = new Map();
  for (let i = 0; i < a.length - 1; i++) {
    const g = a.slice(i, i + 2);
    counts.set(g, (counts.get(g) || 0) + 1);
  }
  let overlap = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const g = b.slice(i, i + 2);
    const c = counts.get(g) || 0;
    if (c > 0) {
      overlap += 1;
      counts.set(g, c - 1);
    }
  }
  return (2 * overlap) / (a.length - 1 + (b.length - 1));
}

function stripQuotedTitlesForSceneCheck(text) {
  return String(text || '')
    .replace(/《[^》]{1,50}》/g, ' ')
    .replace(/"[^"]{1,50}"/g, ' ');
}

function builtinFactGuard(text, facts = {}) {
  const raw = String(text || '');
  const violations = [];
  const allowedYears = new Set(
    (Array.isArray(facts.years) ? facts.years : Array.from(facts.years || [])).map((y) => Number(y))
  );
  allowedYears.add(new Date().getFullYear());

  const allowedTitles = new Set(
    (Array.isArray(facts.titles) ? facts.titles : Array.from(facts.titles || []))
      .map((t) => normCompact(t))
      .filter(Boolean)
  );

  const yearMatches = raw.match(/(?:19|20)\d{2}/g) || [];
  for (const ym of yearMatches) {
    if (!allowedYears.has(Number(ym))) {
      violations.push({ type: 'year', value: ym });
    }
  }

  const titleRe = /《([^》]+)》/g;
  let m;
  while ((m = titleRe.exec(raw)) !== null) {
    const quoted = m[1].trim();
    const norm = normCompact(quoted);
    if (!norm) continue;
    let matched = allowedTitles.has(norm);
    if (!matched) {
      for (const allowed of allowedTitles) {
        if (allowed.length >= 2 && (allowed.includes(norm) || norm.includes(allowed))) {
          matched = true;
          break;
        }
      }
    }
    if (!matched) {
      violations.push({ type: 'title', value: quoted });
    }
  }

  return { ok: violations.length === 0, violations };
}

function evaluateDraftCritic(draft = {}, context = {}) {
  const say = String(
    draft?.say || (Array.isArray(draft?.parts) ? draft.parts.join(' ') : '') || ''
  ).trim();
  const segueStyle = String(draft?.segueStyle || 'cross').trim().toLowerCase();
  const isEn = Boolean(context.isEn);
  const estimatedSpeechSec = estimateSpeechDurationSec(say || draft?.parts, isEn);

  if (!say || draft?.segmentType === 'silence') {
    return {
      ok: true,
      violations: [],
      needsRewrite: false,
      needsDowngrade: false,
      estimatedSpeechSec: 0,
      suggestedSegueStyle: segueStyle,
    };
  }

  const violations = [];
  const nb = (context.agentMemory || agentMemory).getNotebook();
  const recentAired = (
    Array.isArray(context.airedLines) ? context.airedLines : nb.airedLines || []
  ).slice(-5);

  // 1. N-gram / opening-phrase / overused imagery overlap against last 5 aired lines
  if (recentAired.length) {
    const draftOpening = agentMemory.extractOpeningPhrase(say);
    const draftNgrams = agentMemory.extractNgrams(say);
    const draftImagery = agentMemory.extractImageryTokens(say);

    let openingMatched = '';
    let bestNgramOverlap = { count: 0, ratio: 0, samples: [] };
    const motifFreq = new Map();

    for (const prev of recentAired) {
      const prevText = typeof prev === 'string' ? prev : String(prev?.text || '');
      const prevOpening = (typeof prev === 'object' && prev?.openingPhrase) || agentMemory.extractOpeningPhrase(prevText);

      if (!openingMatched && draftOpening && prevOpening) {
        const minLen = Math.min(draftOpening.length, prevOpening.length);
        const isClose =
          draftOpening === prevOpening ||
          (minLen >= 4 && (draftOpening.startsWith(prevOpening) || prevOpening.startsWith(draftOpening))) ||
          (minLen >= 4 && bigramDice(draftOpening, prevOpening) >= 0.72);
        if (isClose) {
          openingMatched = draftOpening;
        }
      }

      const prevNgrams =
        typeof prev === 'object' && Array.isArray(prev?.ngrams) && prev.ngrams.length
          ? prev.ngrams
          : agentMemory.extractNgrams(prevText);
      if (draftNgrams.length && prevNgrams.length) {
        const prevSet = new Set(prevNgrams);
        const shared = draftNgrams.filter((g) => prevSet.has(g));
        const denom = Math.max(1, Math.min(draftNgrams.length, prevSet.size));
        const ratio = shared.length / denom;
        if (shared.length > bestNgramOverlap.count || (shared.length === bestNgramOverlap.count && ratio > bestNgramOverlap.ratio)) {
          bestNgramOverlap = { count: shared.length, ratio, samples: shared.slice(0, 3) };
        }
      }

      const prevImagery =
        typeof prev === 'object' && Array.isArray(prev?.imageryTokens) && prev.imageryTokens.length
          ? prev.imageryTokens
          : agentMemory.extractImageryTokens(prevText);
      for (const m of new Set(prevImagery)) {
        motifFreq.set(m, (motifFreq.get(m) || 0) + 1);
      }
    }

    if (openingMatched) {
      violations.push({
        code: 'opening_repeat',
        severity: 'rewrite',
        match: openingMatched,
        message: `开头句式「${openingMatched}」与近 5 条已播内容撞车，请换全新起手。`,
      });
    }

    if (
      (bestNgramOverlap.count >= 4 && bestNgramOverlap.ratio >= 0.25) ||
      (bestNgramOverlap.count >= 2 && bestNgramOverlap.ratio >= 0.45)
    ) {
      violations.push({
        code: 'ngram_repeat',
        severity: 'rewrite',
        overlapCount: bestNgramOverlap.count,
        overlapRatio: Number(bestNgramOverlap.ratio.toFixed(2)),
        samples: bestNgramOverlap.samples,
        message: `表达与近期已播台词高度重合（${bestNgramOverlap.samples.join(' / ')}），请换全新措辞与切入角度。`,
      });
    }

    const hardRepeated = draftImagery.filter((m) => HARD_CLICHE_MOTIFS.has(m) && (motifFreq.get(m) || 0) >= 1);
    const overusedSoft = draftImagery.filter((m) => !HARD_CLICHE_MOTIFS.has(m) && (motifFreq.get(m) || 0) >= 2);
    const recentAnyRepeated = draftImagery.filter((m) => (motifFreq.get(m) || 0) >= 1);
    if (hardRepeated.length || overusedSoft.length || recentAnyRepeated.length >= 2) {
      const flagged = Array.from(new Set([...hardRepeated, ...overusedSoft, ...(recentAnyRepeated.length >= 2 ? recentAnyRepeated : [])]));
      violations.push({
        code: 'imagery_repeat',
        severity: 'rewrite',
        motifs: flagged,
        message: `近期频繁重复意象或套话（${flagged.join('、')}），请换新的音乐或器乐细节。`,
      });
    }
  }

  // 2. Live-scene contradiction check
  const activeSceneText =
    typeof context.activeScene === 'string'
      ? context.activeScene.trim()
      : String(context.activeScene?.text || nb.activeScene?.text || '').trim();
  if (activeSceneText) {
    const proseForScene = stripQuotedTitlesForSceneCheck(say);
    if (SOCIAL_OR_INDOOR_SCENE_RE.test(activeSceneText) && !DRIVING_SCENE_RE.test(activeSceneText)) {
      const mDrive = DRIVING_ASSUMPTION_RE.exec(proseForScene);
      if (mDrive) {
        violations.push({
          code: 'scene_contradiction',
          severity: 'rewrite',
          detail: 'driving_assumed',
          match: mDrive[0],
          message: `听众当前场景为「${activeSceneText}」，严禁臆测开车/夜驾/车窗（检测到「${mDrive[0]}」）。`,
        });
      }
    }
    if (COMPANY_SCENE_RE.test(activeSceneText) && !ALONE_SCENE_RE.test(activeSceneText)) {
      const mAlone = ALONE_ASSUMPTION_RE.exec(proseForScene);
      if (mAlone) {
        violations.push({
          code: 'scene_contradiction',
          severity: 'rewrite',
          detail: 'alone_assumed',
          match: mAlone[0],
          message: `听众当前与朋友/他人在一起（「${activeSceneText}」），严禁说独处/一个人（检测到「${mAlone[0]}」）。`,
        });
      }
    }
  }

  // 3. Intro-duration fit check
  const nextIntroSec =
    context.nextIntroSec !== undefined && context.nextIntroSec !== null && Number.isFinite(Number(context.nextIntroSec))
      ? Number(context.nextIntroSec)
      : null;
  let suggestedSegueStyle = segueStyle;
  if (segueStyle === 'intro' && !context.nextInstrumental && nextIntroSec !== null && nextIntroSec > 0) {
    if (estimatedSpeechSec > nextIntroSec * 1.1 || estimatedSpeechSec > nextIntroSec + 1.0) {
      suggestedSegueStyle = 'cross';
      violations.push({
        code: 'intro_overflow',
        severity: 'downgrade_or_trim',
        estimatedSpeechSec,
        nextIntroSec,
        suggestedSegueStyle: 'cross',
        message: `预计口播时长 ${estimatedSpeechSec}s 显著超过下首前奏 ${nextIntroSec}s，请精简至 ${Math.max(2, Math.floor(nextIntroSec - 1))}s 内或降级 segueStyle 为 cross。`,
      });
    }
  }

  // 4. Forbidden AI meta / cliché phrase check + optional factGuard check
  for (const re of FORBIDDEN_CLICHE_PATTERNS) {
    const m = re.exec(say);
    if (m) {
      violations.push({
        code: 'forbidden_cliche',
        severity: 'rewrite',
        match: m[0],
        message: `检测到禁用 AI 套话或格式泄漏「${m[0]}」，请删除并用自然电台口语重写。`,
      });
      break;
    }
  }

  if (context.facts && typeof context.facts === 'object') {
    const fgFn =
      typeof context.factGuardFn === 'function'
        ? context.factGuardFn
        : getFeatureServiceSafe()?.factGuard || builtinFactGuard;
    if (typeof fgFn === 'function') {
      const fg = fgFn(say, context.facts);
      if (fg && fg.ok === false && Array.isArray(fg.violations) && fg.violations.length) {
        violations.push({
          code: 'fact_guard',
          severity: 'rewrite',
          factViolations: fg.violations,
          message: `检测到未核实年份或作品名（${fg.violations.map((v) => `${v.type}:${v.value}`).join('、')}），请删除未核实事实。`,
        });
      }
    }
  }

  return {
    ok: violations.length === 0,
    violations,
    needsRewrite: violations.some((v) => v.severity === 'rewrite'),
    needsDowngrade: violations.some((v) => v.code === 'intro_overflow'),
    estimatedSpeechSec,
    suggestedSegueStyle,
  };
}

function deterministicDowngradeDraft(draft, criticResult, { lockedTracks = [], nowPlaying = null, isEn = false } = {}) {
  const out = { ...draft };
  const violations = Array.isArray(criticResult?.violations) ? criticResult.violations : [];
  let say = String(out.say || '');
  let forceResetSay = false;

  for (const v of violations) {
    if (v.code === 'intro_overflow') {
      out.segueStyle = 'cross';
    }
    if (v.code === 'opening_repeat' || v.code === 'ngram_repeat') {
      forceResetSay = true;
    }
    if (v.code === 'forbidden_cliche') {
      for (const re of FORBIDDEN_CLICHE_PATTERNS) {
        say = say.replace(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`), '');
      }
    }
    if (v.code === 'scene_contradiction' && v.match) {
      const sentences = say.split(/(?<=[。！？!?])/).map((s) => s.trim()).filter(Boolean);
      const kept = sentences.filter((s) => !s.includes(v.match));
      say = kept.join('').trim();
    }
    if (v.code === 'fact_guard' && Array.isArray(v.factViolations)) {
      const sentences = say.split(/(?<=[。！？!?])/).map((s) => s.trim()).filter(Boolean);
      const kept = sentences.filter((s) => {
        for (const fv of v.factViolations) {
          if (fv.type === 'year' && s.includes(fv.value)) return false;
          if (fv.type === 'title' && s.includes(`《${fv.value}》`)) return false;
        }
        return true;
      });
      say = kept.join('').trim();
    }
  }

  if (forceResetSay) say = '';
  say = say.replace(/\s{2,}/g, ' ').trim();
  if (!say) {
    const lead = lockedTracks[0] || nowPlaying;
    say = isEn
      ? lead?.name
        ? `Coming up next, ${lead.name}${lead.artist ? ` by ${lead.artist}` : ''}.`
        : 'Keeping the frequency steady with the next record.'
      : lead?.name
        ? `接下来听${lead.artist ? `${lead.artist} 的` : ''}《${lead.name}》，把耳朵交给这段旋律。`
        : '频率一直在线，把时间留给下一首歌。';
  }

  const brain = getBrainSafe();
  out.say = say;
  out.parts = brain?.normalizeParts ? brain.normalizeParts([], say, out.segmentType || 'bridge', isEn) : [say];
  out.reply = say;
  return out;
}

// =========================================================================
// Unified Entry: runHostTurn (4-Stage Orchestrator)
// =========================================================================

async function runHostTurn({
  message = '',
  mode = 'music',
  nowPlaying = null,
  host = null,
  station = null,
  weather = null,
  settings = {},
  recentMessages = [],
  deterministicActions = [],
  allowActions = true,
  deps = {},
} = {}) {
  const brain = getBrainSafe();
  const stateApi = deps.stateApi || state;
  const memApi = deps.agentMemory || agentMemory;
  const activeHost = brain ? brain.resolveActiveHost({ host, settings }) : hosts.getHost(host?.id || 'hean');
  const isEn = activeHost.language === 'en';
  const time = deps.time || (brain ? brain.getTimeContext() : { timeStr: '', slot: '', slotId: '', dayOfWeek: '', dayOfWeekEn: '' });

  const cleanMsg = String(message || '').trim();

  // Capture live listener scene immediately into L3 Notebook so Director, Writer, and Critic share it
  if (allowActions && cleanMsg && LIVE_SCENE_DETECT_RE.test(cleanMsg) && deps.autoDetectScene !== false) {
    memApi.setActiveScene(cleanMsg);
  }

  // L1 Core Profile Block (stable deterministic prefix)
  const taste = deps.taste !== undefined ? deps.taste : typeof stateApi.getTaste === 'function' ? stateApi.getTaste() : '';
  const routines =
    deps.routines !== undefined ? deps.routines : typeof stateApi.getRoutines === 'function' ? stateApi.getRoutines() : '';
  const moodRules =
    deps.moodRules !== undefined ? deps.moodRules : typeof stateApi.getMoodRules === 'function' ? stateApi.getMoodRules() : '';
  const memoryText =
    deps.memoryText !== undefined
      ? deps.memoryText
      : memory.formatMemoryForPrompt(stateApi, memory.DEFAULT_PROMPT_MAX_CHARS, {
          slotId: time.slotId,
          slotTitle: time.slot,
          stationName: station?.name || '',
          message: cleanMsg,
        });
  const acctMod = getAccountSignalsSafe();
  const signalsSummary =
    deps.signalsSummary !== undefined
      ? deps.signalsSummary
      : acctMod && typeof acctMod.getCachedSignals === 'function' && typeof acctMod.formatSignalsForAgent === 'function'
        ? acctMod.formatSignalsForAgent(acctMod.getCachedSignals({ stateApi }))
        : '';

  const coreProfile = memApi.buildCoreProfileBlock({
    taste,
    routines,
    moodRules,
    memoryText,
    signalsSummary,
  });

  // L2 Episodic Recall
  const nbBefore = memApi.getNotebook();
  const recalledEpisodes = memApi.recallEpisodes(
    {
      scene: nbBefore.activeScene?.text || '',
      slotId: time.slotId || '',
      query: cleanMsg,
      artists: nowPlaying?.artist ? rotation.splitArtists(nowPlaying.artist) : [],
      limit: 3,
    },
    { stateApi, filePath: deps.episodicFilePath }
  );
  const episodesText = memApi.formatEpisodesForPrompt(recalledEpisodes, { isEn });

  // L3 Live Show Notebook snapshot
  const notebookText = memApi.formatNotebookForPrompt(nbBefore, { isEn });

  // Stage 2: Director (bounded 2-round tool loop + lock playable tracks + sequencer)
  const directorResult = await runDirector({
    message: cleanMsg,
    mode,
    nowPlaying,
    host: activeHost,
    station,
    weather,
    settings,
    recentMessages,
    coreProfile,
    episodesText,
    notebookText,
    deterministicActions,
    allowActions,
    deps: { ...deps, time },
  });

  // Refresh notebook text in case Director invoked update_show_notebook
  const nbAfterDirector = memApi.getNotebook();
  const writerNotebookText = memApi.formatNotebookForPrompt(nbAfterDirector, { isEn });

  // Stage 3: Host Writer (strictly grounded in locked tracks + musicology cards + L1/L2/L3)
  let draft = await runHostWriter({
    message: cleanMsg,
    mode,
    nowPlaying,
    host: activeHost,
    station,
    weather,
    settings,
    recentMessages,
    directorResult,
    coreProfile,
    episodesText,
    notebookText: writerNotebookText,
    deterministicActions,
    allowActions,
    deps: { ...deps, time },
  });

  // Stage 4: 0ms Mechanical Critic (+ at most 1 concise targeted rewrite or deterministic downgrade)
  const criticContext = {
    airedLines: nbAfterDirector.airedLines,
    activeScene: nbAfterDirector.activeScene,
    nextIntroSec: deps.nextIntroSec,
    nextInstrumental: deps.nextInstrumental,
    isEn,
    facts: deps.facts || null,
    factGuardFn: deps.factGuardFn,
    agentMemory: memApi,
  };

  let critic = evaluateDraftCritic(draft, criticContext);
  let criticRewritten = false;
  let criticDowngraded = false;

  if (!critic.ok) {
    try {
      const rewritten = await runHostWriter({
        message: cleanMsg,
        mode,
        nowPlaying,
        host: activeHost,
        station,
        weather,
        settings,
        recentMessages,
        directorResult,
        coreProfile,
        episodesText,
        notebookText: writerNotebookText,
        deterministicActions,
        allowActions,
        criticFeedback: critic.violations,
        deps: { ...deps, time },
      });
      criticRewritten = true;
      const criticAfter = evaluateDraftCritic(rewritten, criticContext);
      if (criticAfter.ok) {
        draft = rewritten;
        critic = criticAfter;
      } else {
        draft = deterministicDowngradeDraft(rewritten, criticAfter, {
          lockedTracks: directorResult.lockedTracks,
          nowPlaying,
          isEn,
        });
        critic = evaluateDraftCritic(draft, criticContext);
        criticDowngraded = true;
      }
    } catch {
      draft = deterministicDowngradeDraft(draft, critic, {
        lockedTracks: directorResult.lockedTracks,
        nowPlaying,
        isEn,
      });
      critic = evaluateDraftCritic(draft, criticContext);
      criticDowngraded = true;
    }
  }

  // Record aired speech into L3 Live Show Notebook (only when mutations are allowed)
  if (allowActions && deps.recordToNotebook !== false && draft.say && draft.segmentType !== 'silence') {
    memApi.recordAiredBroadcast({
      text: draft.say,
      segmentTitle: draft.segmentTitle,
      segmentType: draft.segmentType,
    });
  }

  // Record substantive episode into L2 Episodic Memory (only when mutations are allowed)
  if (allowActions && deps.recordEpisode !== false && cleanMsg) {
    try {
      const artists = directorResult.lockedTracks.map((t) => t.artist).filter(Boolean);
      memApi.recordEpisode(
        {
          slotId: time.slotId || '',
          scene: nbAfterDirector.activeScene?.text || '',
          moodShift: directorResult.directorNotes || '',
          artists,
          summary: `${cleanMsg.slice(0, 80)}${directorResult.lockedTracks.length ? ` -> 选播 ${directorResult.lockedTracks.slice(0, 2).map((t) => `《${t.name}》`).join('、')}` : ''}`,
          outcome: directorResult.action === 'play' ? 'curated' : 'chatted',
        },
        { stateApi, filePath: deps.episodicFilePath }
      );
    } catch {
      // non-fatal episodic persistence
    }
  }

  return {
    segmentTitle: draft.segmentTitle,
    segmentType: draft.segmentType,
    segueStyle: draft.segueStyle,
    parts: draft.parts,
    say: draft.say,
    reply: draft.reply,
    action: directorResult.action,
    tracks: directorResult.lockedTracks,
    seriesOptions: draft.seriesOptions,
    actions: allowActions ? draft.actions : [],
    hostId: activeHost.id,
    hostName: activeHost.name,
    agentMeta: {
      toolRoundsUsed: directorResult.toolRoundsUsed,
      toolTrace: directorResult.toolTrace,
      budgetExhausted: directorResult.budgetExhausted,
      criticPassed: critic.ok,
      criticRewritten,
      criticDowngraded,
      criticViolations: critic.violations,
      transportProvider: draft.transportProvider || directorResult.transportProvider || '',
      recalledEpisodesCount: recalledEpisodes.length,
    },
  };
}

// =========================================================================
// Reactive Skip Self-Correction Evaluator
// =========================================================================

function evaluateReactiveSkip({
  skipEntry = null,
  currentQueue = [],
  trackTagsMap = {},
  isQuiet = false,
  recordSignal = true,
  agentMemoryApi = agentMemory,
} = {}) {
  const tagsMap = unwrapTrackTagsMap(trackTagsMap);

  if (skipEntry && typeof skipEntry === 'object' && recordSignal !== false) {
    const idStr = String(skipEntry.trackId ?? skipEntry.id ?? '').trim();
    const tag = (idStr && (tagsMap[idStr] || tagsMap[skipEntry.id])) || null;
    const enriched = {
      ...skipEntry,
      energy:
        skipEntry.energy !== undefined && skipEntry.energy !== null
          ? skipEntry.energy
          : tag?.energy ?? null,
      cluster:
        skipEntry.cluster ||
        skipEntry.clusterHint ||
        tag?.clusterHint ||
        (Array.isArray(tag?.genres) ? tag.genres[0] : '') ||
        '',
      genres: Array.isArray(skipEntry.genres)
        ? skipEntry.genres
        : Array.isArray(tag?.genres)
          ? tag.genres
          : [],
    };
    agentMemoryApi.recordSkipSignal(enriched);
  }

  const check = agentMemoryApi.checkSkipRebalanceNeeded();
  const queue = Array.isArray(currentQueue) ? currentQueue.slice() : [];

  if (!check.shouldRebalance) {
    return {
      shouldRebalance: false,
      targetDirection: null,
      avoidCluster: '',
      reason: '',
      silent: Boolean(isQuiet),
      streakCount: check.streakCount,
      avgSkippedEnergy: check.avgEnergy,
      targetEnergyRange: null,
      reorderedQueue: queue,
    };
  }

  let targetEnergyRange = [0.35, 0.7];
  if (check.targetDirection === 'lower_energy') {
    const hi = check.avgEnergy !== null ? Math.max(0.35, Number((check.avgEnergy - 0.22).toFixed(2))) : 0.45;
    targetEnergyRange = [0.15, hi];
  } else if (check.targetDirection === 'higher_energy') {
    const lo = check.avgEnergy !== null ? Math.min(0.68, Number((check.avgEnergy + 0.22).toFixed(2))) : 0.58;
    targetEnergyRange = [lo, 0.92];
  }

  // Deterministically prioritize queue tracks that move away from avoidCluster & match targetEnergyRange
  const scoreTrackForRebalance = (track) => {
    const { energy, cluster, genres } = getTrackMetrics(track, tagsMap);
    let score = 0;
    if (check.avoidCluster) {
      const hitsAvoid =
        cluster === check.avoidCluster ||
        genres.some((g) => String(g || '').toLowerCase() === check.avoidCluster);
      score += hitsAvoid ? -40 : 25;
    }
    if (energy !== null) {
      const [lo, hi] = targetEnergyRange;
      if (energy >= lo && energy <= hi) {
        score += 30;
      } else {
        const dist = energy < lo ? lo - energy : energy - hi;
        score -= Math.round(dist * 60);
      }
    }
    return score;
  };

  const reorderedQueue = queue
    .map((track, idx) => ({ track, idx, score: scoreTrackForRebalance(track) }))
    .sort((a, b) => b.score - a.score || a.idx - b.idx)
    .map((x) => x.track);

  return {
    shouldRebalance: true,
    targetDirection: check.targetDirection,
    avoidCluster: check.avoidCluster,
    reason: check.reason,
    silent: Boolean(isQuiet),
    streakCount: check.streakCount,
    avgSkippedEnergy: check.avgEnergy,
    targetEnergyRange,
    reorderedQueue,
  };
}

module.exports = {
  TOOL_DEFS,
  ALLOWED_TOOL_NAMES,
  MAX_TOOL_ROUNDS,
  TOOL_LOOP_BUDGET_MS,
  MAX_ROUTINE_DURATION_MS,
  estimateSpeechDurationSec,
  executeReadOnlyTool,
  runDirector,
  runHostWriter,
  evaluateDraftCritic,
  runHostTurn,
  evaluateReactiveSkip,
};
