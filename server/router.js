/**
 * [INPUT]: 依赖听众热线输入文本 message
 * [OUTPUT]: 提供 route / isTransportCommand / isFeatureCommand
 * [POS]: 零延迟本地意图路由器，识别播控、只说话、退出特辑、艺人/专辑特辑、主题长专场与模糊系列推荐
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

const NEXT_PATTERNS = /^(下一首|切歌|跳过|换一首|next|skip|next\s+track|next\s+song)[。！!？?\s]*$/i;
const PAUSE_PATTERNS = /^(暂停|先暂停|停一下|暂停播放|pause|stop)[。！!？?\s]*$/i;
const RESUME_PATTERNS = /^(继续|继续播放|恢复播放|播放|resume|play)[。！!？?\s]*$/i;
const VOL_UP_PATTERNS = /^(大声|大声点|大声一点|音量大|音量大点|调大音量|声音大点|louder|vol(?:ume)?\s*up)[。！!？?\s]*$/i;
const VOL_DOWN_PATTERNS = /^(小声|小声点|小声一点|音量小|音量小点|调小音量|声音小点|quieter|softer|vol(?:ume)?\s*down)[。！!？?\s]*$/i;

const SPEECH_ONLY_PATTERNS =
  /(不要换歌|别换歌|不换歌|不用换歌|只说话|介绍这首歌|介绍一下这首歌|介绍一下当前|介绍当前|介绍下当前|说说这首歌|聊聊这首歌|随便聊两句|随便说两句|测试声音|测试一下声音|测试.*声音|what'?s\s+playing|whats\s+playing|no\s*music|speech[\s-]*only|don'?t\s+change\s+(?:the\s+)?(?:song|track|music))/i;

const FEATURE_EXIT_PATTERNS =
  /(换回|回到|切回)日常|退出(专题|特辑|专场)|结束(特辑|专题|专场)/;

const ALBUM_FEATURE_RE =
  /(?:放|来|听)(?:一?张)?[《「]?([^《》「」\s，。！？?!]+?)[》」]?(?:这张)?专辑.*?(?:细讲|幕后|精听|聊聊|讲讲)/;
const ALBUM_FEATURE_ALT_RE =
  /(?:细讲|精听|聊聊|讲讲)(?:一下)?[《「]?([^《》「」\s，。！？?!]+?)[》」]?(?:这张)?专辑/;

const ARTIST_FEATURE_RE =
  /(?:来|做|开|听)一?期\s*(.+?)\s*(?:的)?(?:艺人|歌手|乐队)?(?:特辑|专题|人物志)/;

const SERIES_SUGGEST_RE =
  /(不知道听什么|不知道放什么|推荐几个系列|推荐几个专场|帮我挑个专场|今晚听什么氛围好|给几个专场|给几个系列|有什么系列推荐|帮我选个系列)/;

const THEME_SET_RE =
  /(专场|长歌单|一系列|一整套|一整晚|通宵|连播|和朋友喝酒|跟朋友喝酒|朋友聚会|聚会喝酒|夜店风|开趴|派对歌单|规划一?(?:套|组|系列))/i;

const TRANSPORT_ACTIONS = new Set(['next', 'pause', 'resume', 'volume']);

function cleanExtractedQuery(raw) {
  return String(raw || '')
    .replace(/^[《「『"'\s]+|[》」』"'\s]+$/g, '')
    .replace(/^(一张|这张|的)/, '')
    .trim();
}

function route(message) {
  const msg = String(message || '').trim();
  if (!msg) {
    return { action: 'dj', message: '', mode: 'music' };
  }

  if (NEXT_PATTERNS.test(msg)) return { action: 'next' };
  if (PAUSE_PATTERNS.test(msg)) return { action: 'pause' };
  if (RESUME_PATTERNS.test(msg)) return { action: 'resume' };
  if (VOL_UP_PATTERNS.test(msg)) return { action: 'volume', delta: 10 };
  if (VOL_DOWN_PATTERNS.test(msg)) return { action: 'volume', delta: -10 };

  if (FEATURE_EXIT_PATTERNS.test(msg)) {
    return { action: 'feature_exit' };
  }

  const albumMatch = ALBUM_FEATURE_RE.exec(msg) || ALBUM_FEATURE_ALT_RE.exec(msg);
  if (albumMatch && albumMatch[1]) {
    const query = cleanExtractedQuery(albumMatch[1]);
    if (query) return { action: 'feature', kind: 'album', query, message: msg };
  }

  const artistMatch = ARTIST_FEATURE_RE.exec(msg);
  if (artistMatch && artistMatch[1]) {
    const query = cleanExtractedQuery(artistMatch[1]);
    if (query) return { action: 'feature', kind: 'artist', query, message: msg };
  }

  if (SERIES_SUGGEST_RE.test(msg)) {
    return { action: 'dj', message: msg, mode: 'music', suggestSeries: true };
  }

  if (SPEECH_ONLY_PATTERNS.test(msg)) {
    return { action: 'dj', message: msg, mode: 'speech-only' };
  }

  if (THEME_SET_RE.test(msg)) {
    return { action: 'feature', kind: 'theme_set', query: msg, message: msg };
  }

  return { action: 'dj', message: msg, mode: 'music' };
}

function isTransportCommand(routed) {
  return Boolean(routed && TRANSPORT_ACTIONS.has(routed.action));
}

function isFeatureCommand(routed) {
  return Boolean(routed && (routed.action === 'feature' || routed.action === 'feature_exit'));
}

module.exports = {
  route,
  isTransportCommand,
  isFeatureCommand,
};
