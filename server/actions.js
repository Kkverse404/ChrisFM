/**
 * [INPUT]: 依赖 server/memory.js 注入检测与艺人分词、server/hosts.js 主播语言池及上下文 { playlists, currentTrack, userMessage, hosts }
 * [OUTPUT]: 提供 VALID_ACTION_TYPES / matchPlaylistByQuery / isTargetMentionedInUserMessage / hasUserBanIntent / validateAction / validateActions / mergeActions
 * [POS]: Phase 3 白名单动作校验与防提示词注入收口器，同时为 router.js 与 brain.js 提供歌单模糊匹配和动作归一化
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

const hostsMod = require('./hosts');
const memory = require('./memory');

const VALID_ACTION_TYPES = new Set([
  'set_sleep_timer',
  'play_playlist',
  'ban_track',
  'ban_artist',
  'save_memory',
  'set_talk_frequency',
  'switch_host_lang',
]);

const SLEEP_MINUTES_MIN = 1;
const SLEEP_MINUTES_MAX = 480;
const SLEEP_SONGS_MIN = 1;
const SLEEP_SONGS_MAX = 30;

const VALID_TALK_FREQUENCIES = new Set(['normal', 'less', 'silent']);
const VALID_HOST_LANGUAGES = new Set(['zh', 'en']);

const USER_BAN_INTENT_RE =
  /(?:拉黑|屏蔽|避雷|永久移除|加入黑名单|黑名单|以后别再?放|以后不要再?放|别再?放|不要再?放|再也别|再也不要|永远别|永远不要|不想再听|别让我再听|never\s+play|ban\s+|block\s+|blacklist|don'?t\s+(?:ever\s+)?play)/i;

const CURRENT_TRACK_REF_RE =
  /(?:这首(?:歌|曲)?|这曲子?|这首歌|当前这首|当前曲目|正在播(?:放)?的(?:这首|歌|曲)|this\s+(?:song|track)|current\s+(?:song|track))/i;

const CURRENT_ARTIST_REF_RE =
  /(?:这位|这个|这名|当前)?(?:歌手|艺人|乐队|组合|主唱|唱作人)|(?:他|她|他们)的歌|this\s+(?:artist|singer|band)|current\s+(?:artist|singer|band)/i;

const GENERIC_BAN_WORDS = new Set([
  '这首',
  '这首歌',
  '这曲',
  '歌曲',
  '歌手',
  '艺人',
  '乐队',
  '组合',
  '这位歌手',
  '这个歌手',
  'song',
  'track',
  'artist',
  'singer',
  'band',
  'music',
]);

function collapseText(str) {
  return String(str || '')
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function normCompact(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[《》「」『』""''()（）\[\]【】\s·•.,，。!！?？:：;；\-—–_]+/g, '')
    .trim();
}

function cleanPlaylistToken(str) {
  return normCompact(
    String(str || '')
      .replace(/^(?:我的|我收藏的|收藏的|自建的|那个|这个|my\s+)/i, '')
      .replace(/(?:的)?(?:这个)?(?:歌单|playlist)$/i, '')
  );
}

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
      overlap++;
      counts.set(g, c - 1);
    }
  }
  return (2 * overlap) / (a.length - 1 + (b.length - 1));
}

function matchPlaylistByQuery(query, playlists = []) {
  const list = Array.isArray(playlists) ? playlists : [];
  if (!list.length) return null;

  const rawQuery = collapseText(query);
  const qNorm = cleanPlaylistToken(rawQuery);
  if (!qNorm || qNorm.length < 2) return null;

  let best = null;
  let bestScore = 0;

  for (const pl of list) {
    if (!pl || pl.id === undefined || pl.id === null || !pl.name) continue;
    const pNorm = cleanPlaylistToken(pl.name);
    if (!pNorm) continue;

    let score = 0;
    if (pNorm === qNorm) {
      score = 100;
    } else if (pNorm.startsWith(qNorm)) {
      score = 88 - Math.min(10, pNorm.length - qNorm.length);
    } else if (pNorm.includes(qNorm)) {
      score = 78 - Math.min(14, (pNorm.length - qNorm.length) * 0.5);
    } else if (pNorm.length >= 2 && qNorm.includes(pNorm)) {
      score = 68 - Math.min(12, (qNorm.length - pNorm.length) * 0.5);
    } else {
      const dice = bigramDice(qNorm, pNorm);
      if (dice >= 0.52) {
        score = 45 + Math.round(dice * 30);
      }
    }

    if (score > bestScore) {
      bestScore = score;
      best = pl;
    }
  }

  return bestScore >= 52 ? best : null;
}

function hasUserBanIntent(userMessage) {
  const msg = collapseText(userMessage);
  if (!msg) return false;
  return USER_BAN_INTENT_RE.test(msg);
}

function isTargetMentionedInUserMessage(target, userMessage) {
  const tNorm = normCompact(target);
  const mNorm = normCompact(userMessage);
  if (!tNorm || !mNorm) return false;
  if (GENERIC_BAN_WORDS.has(tNorm)) return false;

  const hasCjk = /[\u3400-\u9fff]/.test(tNorm);
  if (!hasCjk && tNorm.length < 2) return false;
  if (hasCjk && tNorm.length < 1) return false;

  return mNorm.includes(tNorm);
}

function isStrictIntInRange(val, min, max) {
  return typeof val === 'number' && Number.isInteger(val) && val >= min && val <= max;
}

function hasHostForLanguage(lang, contextHosts) {
  if (!contextHosts) return true;
  const list = Array.isArray(contextHosts)
    ? contextHosts
    : typeof contextHosts === 'object'
      ? Object.values(contextHosts)
      : [];
  if (!list.length) return true;
  return list.some((h) => h && String(h.language || '').toLowerCase() === lang);
}

function validateSleepTimer(raw) {
  const mode = String(raw.mode || '').trim().toLowerCase();
  if (mode === 'cancel') {
    return { ok: true, action: { type: 'set_sleep_timer', mode: 'cancel' } };
  }
  if (mode === 'duration') {
    if (!isStrictIntInRange(raw.minutes, SLEEP_MINUTES_MIN, SLEEP_MINUTES_MAX)) {
      return { ok: false, reason: 'invalid_sleep_minutes' };
    }
    return {
      ok: true,
      action: {
        type: 'set_sleep_timer',
        mode: 'duration',
        minutes: raw.minutes,
      },
    };
  }
  if (mode === 'songs') {
    if (!isStrictIntInRange(raw.songs, SLEEP_SONGS_MIN, SLEEP_SONGS_MAX)) {
      return { ok: false, reason: 'invalid_sleep_songs' };
    }
    return {
      ok: true,
      action: {
        type: 'set_sleep_timer',
        mode: 'songs',
        songs: raw.songs,
      },
    };
  }
  return { ok: false, reason: 'invalid_sleep_mode' };
}

function validatePlayPlaylist(raw, context) {
  const playlists = Array.isArray(context.playlists) ? context.playlists : [];
  if (!playlists.length) {
    return { ok: false, reason: 'no_playlists_available' };
  }

  const hasExplicitId =
    raw.playlistId !== undefined && raw.playlistId !== null && String(raw.playlistId).trim() !== '';

  if (hasExplicitId) {
    const idStr = String(raw.playlistId).trim();
    const matched = playlists.find((p) => p && p.id !== undefined && p.id !== null && String(p.id) === idStr);
    if (!matched) {
      return { ok: false, reason: 'playlist_id_not_found' };
    }
    const query = collapseText(raw.query || raw.playlistName || matched.name);
    return {
      ok: true,
      action: {
        type: 'play_playlist',
        playlistId: matched.id,
        playlistName: String(matched.name || ''),
        query,
      },
    };
  }

  const query = collapseText(raw.query || raw.playlistName || raw.name || '');
  if (!query) {
    return { ok: false, reason: 'missing_playlist_query' };
  }
  const matched = matchPlaylistByQuery(query, playlists);
  if (!matched) {
    return { ok: false, reason: 'playlist_query_not_found' };
  }
  return {
    ok: true,
    action: {
      type: 'play_playlist',
      playlistId: matched.id,
      playlistName: String(matched.name || ''),
      query,
    },
  };
}

function validateBanTrack(raw, context) {
  const userMessage = collapseText(context.userMessage || '');
  // Security gate 1: user message MUST express explicit ban/block/never-play intent
  if (!hasUserBanIntent(userMessage)) {
    return { ok: false, reason: 'missing_user_ban_intent' };
  }

  const currentTrack = context.currentTrack && typeof context.currentTrack === 'object' ? context.currentTrack : null;
  const rawTrackId =
    raw.trackId !== undefined && raw.trackId !== null ? String(raw.trackId).trim() : '';
  const rawName = collapseText(raw.name || raw.trackName || '');
  const curId =
    currentTrack && currentTrack.id !== undefined && currentTrack.id !== null
      ? String(currentTrack.id).trim()
      : '';
  const curName = collapseText(currentTrack?.name || '');
  const curArtist = collapseText(currentTrack?.artist || '');

  const refersCurrentInMsg =
    CURRENT_TRACK_REF_RE.test(userMessage) ||
    (curName && isTargetMentionedInUserMessage(curName, userMessage));

  const pointsToCurrent =
    Boolean(currentTrack && (curId || curName)) &&
    (raw.target === 'current' ||
      (rawTrackId && curId && rawTrackId === curId) ||
      (!rawTrackId && !rawName) ||
      (rawName && curName && normCompact(rawName) === normCompact(curName)));

  if (pointsToCurrent && refersCurrentInMsg) {
    return {
      ok: true,
      action: {
        type: 'ban_track',
        target: 'current',
        trackId: curId,
        name: curName,
        artist: curArtist,
      },
    };
  }

  // Named track ban: track name MUST be explicitly mentioned in userMessage (never solely from song metadata)
  if (rawName && !memory.containsPromptInjection(rawName) && isTargetMentionedInUserMessage(rawName, userMessage)) {
    // Prevent arbitrary forged trackId mismatch
    const safeTrackId = rawTrackId && curId && rawTrackId === curId ? curId : '';
    return {
      ok: true,
      action: {
        type: 'ban_track',
        target: safeTrackId ? 'current' : 'named',
        trackId: safeTrackId,
        name: rawName,
        artist: safeTrackId ? curArtist : '',
      },
    };
  }

  return { ok: false, reason: 'unverified_ban_track_target' };
}

function validateBanArtist(raw, context) {
  const userMessage = collapseText(context.userMessage || '');
  // Security gate 1: user message MUST express explicit ban/block/never-play intent
  if (!hasUserBanIntent(userMessage)) {
    return { ok: false, reason: 'missing_user_ban_intent' };
  }

  const currentTrack = context.currentTrack && typeof context.currentTrack === 'object' ? context.currentTrack : null;
  const rawArtist = collapseText(raw.artist || raw.artistName || '');
  const curArtist = collapseText(currentTrack?.artist || '');
  const curTokens = curArtist ? memory.splitTrackArtists(curArtist) : [];

  const rawArtistNorm = memory.normalizeArtistName(rawArtist);
  const matchesCurrentArtist =
    Boolean(curArtist) &&
    (raw.target === 'current' ||
      !rawArtist ||
      (rawArtistNorm && curTokens.includes(rawArtistNorm)));

  const refersCurrentArtistInMsg =
    CURRENT_ARTIST_REF_RE.test(userMessage) ||
    (curArtist &&
      curTokens.some((tok) => tok.length >= 2 && isTargetMentionedInUserMessage(tok, userMessage)));

  if (matchesCurrentArtist && refersCurrentArtistInMsg) {
    const resolvedArtist = rawArtist && rawArtistNorm && curTokens.includes(rawArtistNorm) ? rawArtist : curArtist;
    if (resolvedArtist) {
      return {
        ok: true,
        action: {
          type: 'ban_artist',
          target: 'current',
          artist: resolvedArtist,
        },
      };
    }
  }

  // Named artist ban: artist MUST be explicitly mentioned in userMessage
  if (
    rawArtist &&
    !memory.containsPromptInjection(rawArtist) &&
    isTargetMentionedInUserMessage(rawArtist, userMessage)
  ) {
    return {
      ok: true,
      action: {
        type: 'ban_artist',
        target: 'named',
        artist: rawArtist,
      },
    };
  }

  return { ok: false, reason: 'unverified_ban_artist_target' };
}

function validateSaveMemory(raw) {
  const category = String(raw.category || '').trim().toLowerCase();
  if (!memory.VALID_MEMORY_CATEGORIES.has(category)) {
    return { ok: false, reason: 'invalid_memory_category' };
  }
  if (typeof raw.text !== 'string') {
    return { ok: false, reason: 'invalid_memory_text' };
  }
  // Check injection on full raw text before any truncation
  if (memory.containsPromptInjection(raw.text)) {
    return { ok: false, reason: 'prompt_injection_rejected' };
  }
  const trimmed = collapseText(raw.text).slice(0, memory.MAX_MEMORY_TEXT_CHARS).trim();
  if (!trimmed) {
    return { ok: false, reason: 'empty_memory_text' };
  }
  return {
    ok: true,
    action: {
      type: 'save_memory',
      category,
      text: trimmed,
    },
  };
}

function validateTalkFrequency(raw) {
  const frequency = String(raw.frequency ?? raw.value ?? raw.mode ?? '')
    .trim()
    .toLowerCase();
  if (!VALID_TALK_FREQUENCIES.has(frequency)) {
    return { ok: false, reason: 'invalid_talk_frequency' };
  }
  const out = { type: 'set_talk_frequency', frequency };
  if (raw.quietMinutes !== undefined && raw.quietMinutes !== null) {
    if (!isStrictIntInRange(raw.quietMinutes, SLEEP_MINUTES_MIN, SLEEP_MINUTES_MAX)) {
      return { ok: false, reason: 'invalid_quiet_minutes' };
    }
    out.quietMinutes = raw.quietMinutes;
  }
  return { ok: true, action: out };
}

function validateSwitchHostLang(raw, context) {
  const language = String(raw.language ?? raw.lang ?? '')
    .trim()
    .toLowerCase();
  if (!VALID_HOST_LANGUAGES.has(language)) {
    return { ok: false, reason: 'invalid_host_language' };
  }
  const contextHosts = context.hosts !== undefined ? context.hosts : hostsMod.HOSTS;
  if (!hasHostForLanguage(language, contextHosts)) {
    return { ok: false, reason: 'host_language_unavailable' };
  }
  return {
    ok: true,
    action: {
      type: 'switch_host_lang',
      language,
    },
  };
}

function validateAction(rawAction, context = {}) {
  if (!rawAction || typeof rawAction !== 'object' || Array.isArray(rawAction)) {
    return { ok: false, reason: 'invalid_action_object' };
  }
  const type = String(rawAction.type || '').trim().toLowerCase();
  if (!VALID_ACTION_TYPES.has(type)) {
    return { ok: false, reason: 'unknown_action_type' };
  }

  switch (type) {
    case 'set_sleep_timer':
      return validateSleepTimer(rawAction);
    case 'play_playlist':
      return validatePlayPlaylist(rawAction, context);
    case 'ban_track':
      return validateBanTrack(rawAction, context);
    case 'ban_artist':
      return validateBanArtist(rawAction, context);
    case 'save_memory':
      return validateSaveMemory(rawAction);
    case 'set_talk_frequency':
      return validateTalkFrequency(rawAction);
    case 'switch_host_lang':
      return validateSwitchHostLang(rawAction, context);
    default:
      return { ok: false, reason: 'unknown_action_type' };
  }
}

const SINGLETON_ACTION_TYPES = new Set([
  'set_sleep_timer',
  'play_playlist',
  'set_talk_frequency',
  'switch_host_lang',
]);

function actionDedupKey(action) {
  if (!action || !action.type) return '';
  if (SINGLETON_ACTION_TYPES.has(action.type)) return action.type;
  if (action.type === 'ban_track') {
    return `ban_track:${action.trackId || normCompact(action.name)}`;
  }
  if (action.type === 'ban_artist') {
    return `ban_artist:${memory.normalizeArtistName(action.artist)}`;
  }
  if (action.type === 'save_memory') {
    return `save_memory:${action.category}:${normCompact(action.text)}`;
  }
  return JSON.stringify(action);
}

function validateActions(rawActions, context = {}) {
  if (!Array.isArray(rawActions) || !rawActions.length) return [];
  const valid = [];
  const seen = new Set();

  for (const raw of rawActions) {
    const res = validateAction(raw, context);
    if (!res.ok || !res.action) continue;
    const key = actionDedupKey(res.action);
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    valid.push(res.action);
  }
  return valid;
}

function mergeActions(deterministicActions = [], fallbackActions = []) {
  const merged = [];
  const seen = new Set();
  for (const list of [deterministicActions, fallbackActions]) {
    if (!Array.isArray(list)) continue;
    for (const act of list) {
      if (!act || !act.type) continue;
      const key = actionDedupKey(act);
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      merged.push(act);
    }
  }
  return merged;
}

module.exports = {
  VALID_ACTION_TYPES,
  SLEEP_MINUTES_MIN,
  SLEEP_MINUTES_MAX,
  SLEEP_SONGS_MIN,
  SLEEP_SONGS_MAX,
  VALID_TALK_FREQUENCIES,
  VALID_HOST_LANGUAGES,
  matchPlaylistByQuery,
  hasUserBanIntent,
  isTargetMentionedInUserMessage,
  validateAction,
  validateActions,
  mergeActions,
};
