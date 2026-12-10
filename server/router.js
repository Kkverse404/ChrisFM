/**
 * [INPUT]: 依赖听众热线输入文本 message 及可选上下文 { playlists, currentTrack }，并复用 server/actions.js 歌单模糊匹配与白名单校验
 * [OUTPUT]: 提供 route / extractCompositeActions / isTransportCommand / isFeatureCommand / parseZhNumber
 * [POS]: 零延迟本地意图与复合控制子句路由器，优先确定性拆解睡眠定时、歌单点播、永久拉黑、播报密度与主播语种切换，保留播控与专场路由
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

const actionsMod = require('./actions');

const NEXT_PATTERNS = /^(下一首|切歌|跳过|换一首|next|skip|next\s+track|next\s+song)[。！!？?\s]*$/i;
const PAUSE_PATTERNS = /^(暂停|先暂停|停一下|暂停播放|pause|stop)[。！!？?\s]*$/i;
const RESUME_PATTERNS = /^(继续|继续播放|恢复播放|播放|resume|play)[。！!？?\s]*$/i;
const VOL_UP_PATTERNS = /^(大声|大声点|大声一点|音量大|音量大点|调大音量|声音大点|louder|vol(?:ume)?\s*up)[。！!？?\s]*$/i;
const VOL_DOWN_PATTERNS = /^(小声|小声点|小声一点|音量小|音量小点|调小音量|声音小点|quieter|softer|vol(?:ume)?\s*down)[。！!？?\s]*$/i;

const SPEECH_ONLY_PATTERNS =
  /(不要换歌|别换歌|不换歌|不用换歌|只说话|介绍这首歌|介绍一下这首歌|介绍一下当前|介绍当前|介绍下当前|说说这首歌|聊聊这首歌|随便聊两句|随便说两句|测试声音|测试一下声音|测试.*声音|what'?s\s+playing|whats\s+playing|no\s*music|speech[\s-]*only|don'?t\s+change\s+(?:the\s+)?(?:song|track|music))/i;

const FEATURE_EXIT_PATTERNS =
  /(换回|回到|切回)日常|退出(专题|特辑|专场)|结束(特辑|专题|专场)/;

const STATION_TUNE_RE =
  /(?:切(?:换)?(?:到|回)|换(?:到|回)|调(?:到|回)|听)\s*(?:一下)?\s*(?:频点|频道|电台)?\s*([0-9]{2,3}(?:\.[0-9])?|此刻|新声|[^\s，。,！!？?；;《》「」]{2,8}?)(?:\s*(?:频点|频道|台|电台))?(?:吧|啊|呀|啦|了)?[。！!？?\s]*$/;

function matchStationFromContext(rawTarget, stationsList = []) {
  const clean = String(rawTarget || '')
    .replace(/^(?:一下|那个|这个|电台|频道|频点)+/, '')
    .replace(/(?:频点|频道|电台|台)$/, '')
    .trim();
  if (!clean || /歌单|特辑|专题|专场|专辑|主播/.test(clean)) return null;
  if (/^(?:88\.?5|此刻)$/.test(clean)) return { id: 'now', name: '此刻', freq: '88.5' };
  if (/^(?:108\.?0?|新声)$/.test(clean)) return { id: 'fresh', name: '新声', freq: '108.0' };
  const list = Array.isArray(stationsList) ? stationsList : [];
  for (const st of list) {
    if (!st || !st.id) continue;
    const freq = String(st.freq || '').trim();
    const name = String(st.name || '').trim();
    if (freq && (clean === freq || clean === freq.replace(/\.0$/, ''))) {
      return { id: st.id, name: name || st.id, freq };
    }
    if (name && (clean === name || (name.length >= 2 && clean.includes(name)))) {
      return { id: st.id, name, freq };
    }
  }
  return null;
}

const ALBUM_FEATURE_RE =
  /(?:放|来|听|播)(?:一?张)?\s*(?:[《「]([^《》「」，。！？?!]{1,60})[》」]|(?!一?张)([^《》「」\s，。！？?!]+?))\s*(?:这张)?专辑.*?(?:细讲|幕后|精听|聊聊|讲讲)/;
const ALBUM_FEATURE_ALT_RE =
  /(?:细讲|精听|聊聊|讲讲)(?:一下)?\s*(?:[《「]([^《》「」，。！？?!]{1,60})[》」]|([^《》「」\s，。！？?!]+?))\s*(?:这张)?专辑/;
const ALBUM_VINYL_QUOTED_RE =
  /[《「]([^《》「」，。！？?!]{1,60})[》」]\s*(?:这张)?(?:的)?(?:专辑)?(?:的)?(?:黑胶整专|整专精听|黑胶精听)/i;
const ALBUM_VINYL_AFTER_RE =
  /(?:黑胶整专|整专精听|黑胶精听)\s*(?:一下)?\s*[《「]([^《》「」，。！？?!]{1,60})[》」]/i;
const ALBUM_VINYL_UNQUOTED_RE =
  /(?:放|来|听|播)(?:一?张)?\s*(?!一?张|黑胶|整专|最近常听|近期常听)([^《》「」\s，。！？?!]+?)\s*(?:这张)?(?:的)?(?:黑胶整专|整专精听|黑胶精听)/i;
const ALBUM_VINYL_GENERIC_RE =
  /(?:黑胶整专|整专精听|黑胶精听|听(?:一?张)?(?:最近常听|近期常听)的专辑)/i;

const TIME_MACHINE_FEATURE_RE =
  /(?:红心时光机|听歌编年史|回顾(?:一下)?(?:我的)?红心|红心编年史|我的听歌时光机)/i;

const LINEAGE_FEATURE_RE =
  /(?:(?:音乐)?血脉(?:对照|特辑|专场)?|对照特辑|从\s*[^，。！？\s]{1,24}\s*到\s*[^，。！？\s]{1,24}\s*的(?:音乐)?脉络)/i;

const LONG_MIX_INTENT_RE =
  /(?:长混音|dj\s*set|live\s*set|full\s*set|串烧合集|不间断混音)/i;

const ARTIST_FEATURE_RE =
  /(?:播放|点播|开播|来做|来听|来放|来播|安排|听听|来|做|开|听|放|播|排|整|点)(?:一?[期个场套份段])?\s*(?!一?[期个场套份段])([^，。！？,.!?\r\n]+?)\s*(?:的)?(艺人|歌手|乐队)?(特辑|专题|专场|(人物志))/;

const ARTIST_FEATURE_BARE_RE =
  /^[《「]?([^，。！？,.!?\r\n]{2,28}?)[》」]?\s*(?:的)?(艺人|歌手|乐队)?(特辑|专题|专场|(人物志))$/;

const FEATURE_NEGATION_RE =
  /(?:^|[，,。！？!?\s])(?:我|咱|今天|今晚|现在|暂时|先|最近|能不能|可以)?(?:不要|别|不想|停止|关闭|取消|不用|暂停|少放|少播)/;

const SERIES_SUGGEST_RE =
  /(不知道听什么|不知道放什么|推荐几个系列|推荐几个专场|帮我挑个专场|今晚听什么氛围好|给几个专场|给几个系列|有什么系列推荐|帮我选个系列)/;

const THEME_SET_RE =
  /(专场|长歌单|一系列|一整套|一整晚|通宵|连播|和朋友(?:一起)?喝酒|跟朋友(?:一起)?喝酒|朋友聚会|聚会喝酒|夜店风|开趴|派对歌单|规划一?(?:套|组|系列))/i;

const THEME_SCENE_CTX_RE =
  /(?:和朋友|跟朋友|聚会|喝酒|蹦迪|开趴|夜店|酒吧|加班|写代码|健身|跑步|运动|助眠|睡前|开车|通勤|下午茶|散步|失恋|发泄|聚餐|露营|微醺|小酌|大酌)/;

const THEME_MULTI_JOIN_RE =
  /(?:加|和|与|跟|配|混搭|\+|\/|&)\s*(?:欧美|华语|国语|粤语|港乐|日系|日语|韩语|英伦|法语|拉丁|嘻哈|说唱|电音|电子|爵士|摇滚|民谣|古典|放克|灵魂|蓝调|朋克|后摇|金属|独立|流行|舞曲|迪斯科|抒情|慢歌|快歌|嗨曲|纯音乐|器乐|夜店|酒吧|复古|怀旧|经典|微醺|r&b|rnb|hip[\s-]?hop|rap|pop|rock|jazz|edm|house|techno|funk|soul|indie|folk|disco|lofi|lo-fi|chill|city\s*pop)/i;

const THEME_TOKEN_STRIP_RE = new RegExp(
  [
    '(?:19|20)?\\d{2}年代',
    '\\b(?:19|20)?\\d0s\\b',
    '(?:八九十|七八十|千禧)年代?',
    '夜店|酒吧|蹦迪|派对|开趴|聚会|喝酒|微醺|小酌|大酌|夜驾|开车|通勤|健身|跑步|运动|助眠|睡前|学习|工作|专注|下雨天?|雨天|阴天|夏日|冬夜|秋夜|深夜|午后|清晨|傍晚|怀旧|复古|经典|治愈|放松|提神|解压|伤感|慵懒|氛围|节奏|律动|浪漫|清醒|暗黑|迷幻',
    '欧美|华语|国语|粤语|港乐|台湾|台语|日系|日语|日音|韩语|韩流|英伦|法语|拉丁|非洲|东方|国风|古风',
    '嘻哈|说唱|电音|电子|爵士|摇滚|民谣|古典|放克|灵魂乐?|蓝调|节奏布鲁斯|雷鬼|朋克|后摇|金属|独立|流行|舞曲|迪斯科|抒情|慢歌|快歌|嗨曲|纯音乐|器乐|配乐|电影配乐|动漫|原声|神曲|金曲|老歌|新歌|热歌',
    '\\b(?:hip[\\s-]?hop|rap|r&b|rnb|jazz|rock|pop|edm|house|techno|trance|club|party|funk|soul|blues|indie|folk|metal|punk|disco|lofi|lo-fi|chill|ambient|bossa|city\\s*pop|k-?pop|j-?pop|synthwave|post-?rock|trap|drill|afrobeat|reggae|classical|ost|bgm|clubbing)\\b',
    '适合听的|适合|风格?|类型?|系列|合集|歌单|曲风|音乐|歌曲|专场|特辑|专题|混搭|拼接|一点|一些|偏|带点|加|和|与|跟|配|的|风|系|向|类',
  ].join('|'),
  'gi'
);

function extractArtistAliasSegments(artistStr) {
  const exact = new Set();
  const segments = new Set();
  const raw = String(artistStr || '').trim();
  if (!raw) return { exact, segments };
  exact.add(raw.toLowerCase());
  for (const part of raw.split(/\s*[\/、,&]\s*/)) {
    const p = part.trim().toLowerCase();
    if (!p) continue;
    exact.add(p);
    const noParen = p.replace(/\s*[\(（\[【][^\)）\]】]*[\)）\]】]/g, '').trim();
    if (noParen.length >= 2) segments.add(noParen);
    const inParen = p.match(/[\(（]([^\)）]{2,})[\)）]/);
    if (inParen && inParen[1]) segments.add(inParen[1].trim());
    const cjkHead = p.match(/^([\u3400-\u9fff]{2,12})\s+([a-z0-9][a-z0-9\s.'-]{1,24})$/i);
    if (cjkHead) {
      segments.add(cjkHead[1]);
      segments.add(cjkHead[2].trim());
    }
    const latinHead = p.match(/^([a-z0-9][a-z0-9\s.'-]{1,24}?)\s+([\u3400-\u9fff]{2,12})$/i);
    if (latinHead) {
      segments.add(latinHead[1].trim());
      segments.add(latinHead[2]);
    }
  }
  return { exact, segments };
}

function buildKnownArtistIndex(songs = []) {
  const exact = new Set();
  const segments = new Set();
  for (const s of Array.isArray(songs) ? songs : []) {
    const parsed = extractArtistAliasSegments(s?.artist);
    for (const v of parsed.exact) exact.add(v);
    for (const v of parsed.segments) segments.add(v);
  }
  return { exact, segments };
}

function matchesKnownArtist(query, knownIndexOrSongs) {
  const q = cleanExtractedQuery(query).toLowerCase();
  if (!q || q.length < 2) return false;
  if (!knownIndexOrSongs) return false;
  if (knownIndexOrSongs instanceof Set) {
    return knownIndexOrSongs.has(q);
  }
  if (Array.isArray(knownIndexOrSongs)) {
    const idx = buildKnownArtistIndex(knownIndexOrSongs);
    return idx.exact.has(q) || idx.segments.has(q);
  }
  return Boolean(knownIndexOrSongs.exact?.has(q) || knownIndexOrSongs.segments?.has(q));
}

function looksLikeThemeQuery(query, fullMessage = '', { knownArtists = null } = {}) {
  const q = cleanExtractedQuery(query);
  if (!q) return false;
  if (matchesKnownArtist(q, knownArtists)) {
    return false;
  }
  const full = String(fullMessage || q);
  if (THEME_MULTI_JOIN_RE.test(q)) return true;
  const stripped = q
    .replace(THEME_TOKEN_STRIP_RE, '')
    .replace(/[\s,，、.。!！?？+\/&·\-_—–()（）\[\]【】《》「」'"]+/g, '');
  if (stripped.length <= 1) return true;
  if (q.length > 18) return true;
  if (/(?:风|系|向|类|舞曲|合集|歌单|金曲|老歌|慢歌|快歌|嗨曲|音乐|年代)$/.test(q)) return true;
  if (THEME_SCENE_CTX_RE.test(full) && stripped.length < q.replace(/\s+/g, '').length) {
    return true;
  }
  return false;
}

const TRANSPORT_ACTIONS = new Set(['next', 'pause', 'resume', 'volume']);

const GENERIC_PLAYLIST_WORDS = new Set([
  '长',
  '派对',
  '推荐',
  '一个',
  '这个',
  '那个',
  '新',
  '日常',
  '随机',
]);

// --- Chinese / Arabic Numeral Parser ---
const ZH_DIGITS = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  俩: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

function parseZhNumber(raw) {
  const s = String(raw || '').trim();
  if (!s) return NaN;
  if (/^\d+(?:\.\d+)?$/.test(s)) return Number(s);
  if (s === '半' || s === '半个') return 0.5;

  // e.g. "一个半", "两个半", "1个半"
  const halfMatch = /^([0-9一二两三四五六七八九十]+)\s*个?半$/.exec(s);
  if (halfMatch) {
    const base = parseZhNumber(halfMatch[1]);
    return Number.isFinite(base) ? base + 0.5 : NaN;
  }

  let total = 0;
  let rest = s.replace(/个$/, '');

  const hundredIdx = rest.indexOf('百');
  if (hundredIdx !== -1) {
    const left = rest.slice(0, hundredIdx);
    const d = left ? ZH_DIGITS[left] : 1;
    if (d === undefined) return NaN;
    total += d * 100;
    rest = rest.slice(hundredIdx + 1);
    if (rest.startsWith('零')) rest = rest.slice(1);
    // e.g. "一百二" -> 120
    if (rest.length === 1 && ZH_DIGITS[rest] !== undefined && !s.includes('零')) {
      return total + ZH_DIGITS[rest] * 10;
    }
  }

  const tenIdx = rest.indexOf('十');
  if (tenIdx !== -1) {
    const left = rest.slice(0, tenIdx);
    const d = left ? ZH_DIGITS[left] : 1;
    if (d === undefined) return NaN;
    total += d * 10;
    rest = rest.slice(tenIdx + 1);
  }

  if (rest) {
    if (rest.length === 1 && ZH_DIGITS[rest] !== undefined) {
      total += ZH_DIGITS[rest];
    } else {
      return NaN;
    }
  }

  return total > 0 ? total : NaN;
}

function cleanExtractedQuery(raw) {
  return String(raw || '')
    .replace(/^[《「『"'\s]+|[》」』"'\s]+$/g, '')
    .replace(/^(一张|这张|的)/, '')
    .trim();
}

function cleanRemainingText(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .replace(/^[，,、。；;！!？?\s]+/, '')
    .replace(/^(?:并且|而且|然后|顺便|还有|以及|另外|再|并|和|给我|帮我|请)+[，,、\s]*/, '')
    .replace(/[，,、；;\s]*(?:并且|而且|然后|顺便|还有|以及|另外|并|和)+$/, '')
    .replace(/[，,、；;]{2,}/g, '，')
    .replace(/^[，,、。；;！!？?\s]+|[，,、；;\s]+$/g, '')
    .trim();
}

function maskSpan(str, start, end) {
  return str.slice(0, start) + ' '.repeat(Math.max(0, end - start)) + str.slice(end);
}

// --- Composite Deterministic Control Clause Patterns ---
const NUM_TOK = '(?:\\d+\\s*个?半|\\d+(?:\\.\\d+)?|[一二两三四五六七八九十百]+个?半|半个?|[一二两三四五六七八九十百]+)';

// 1. Timed quiet / talk frequency (MUST run before sleep timer so "接下来一小时少说话" isn't confused)
const TIMED_TALK_ZH_RE = new RegExp(
  `(?:接下来|未来|这|后面)?\\s*(${NUM_TOK})\\s*(?:个)?(小时|钟头|分钟|分)(?:钟)?\\s*(?:内|里|之内|里面)?\\s*(?:都)?\\s*(少说话|少聊(?:两句|点|一点|几句)?|少开口|少插话|别说话|不要说话|只放歌(?:别说话|不要说话)?|安静(?:点|一点|模式|陪伴)?|静音播报|免打扰)`
);
const TIMED_TALK_EN_RE =
  /(?:for\s+the\s+next\s+|next\s+)?(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m)\s*(?:of\s+)?(silent|quiet|less\s+talk|talk\s+less|music\s+only|no\s+talking)/i;

// 2. Sleep timer clauses
const SLEEP_CANCEL_RE =
  /(?:取消|关闭|解除|不要)(?:睡眠)?定时(?:暂停|停播|关闭|器)?|cancel\s+(?:the\s+)?(?:sleep\s+)?timer/i;

const SLEEP_SONGS_ZH_RE = new RegExp(
  `(?:播完|放完|听完|播放完|再放|再播|再听)\\s*(?:这|接下来(?:的)?|后面(?:的)?|最后)?\\s*(${NUM_TOK})?\\s*首(?:歌|曲)?(?:之?后|以后|就)?\\s*(?:自动)?(?:暂停|停播|停止(?:播放)?|关掉|关闭|休眠|停(?:一下)?)`
);
const SLEEP_SONGS_ALT_ZH_RE =
  /(?:这首(?:歌|曲)?|当前这首(?:歌|曲)?)\s*(?:播完|放完|听完|播放完)\s*(?:之?后|以后|就)?\s*(?:自动)?(?:暂停|停播|停止(?:播放)?|关掉|关闭|休眠|停)/;
const SLEEP_SONGS_EN_RE =
  /(?:pause|stop)(?:\s+playing)?\s+after\s+(?:this\s+(?:song|track)|(\d+)\s+(?:more\s+)?(?:songs?|tracks?))/i;

const SLEEP_DURATION_HM_ZH_RE = new RegExp(
  `(${NUM_TOK})\\s*(?:个)?(?:小时|钟头)\\s*(?:零|又)?\\s*(${NUM_TOK})\\s*(?:分钟|分)(?:钟)?\\s*(?:之?后|以后|就)?\\s*(?:自动)?(?:定时)?(?:暂停|停播|停止(?:播放)?|关掉|关闭|休眠|停)`
);
const SLEEP_DURATION_ZH_RE = new RegExp(
  `(${NUM_TOK})\\s*(?:个)?(小时|钟头|分钟|分)(?:钟)?\\s*(?:之?后|以后|就)?\\s*(?:自动)?(?:定时)?(?:暂停|停播|停止(?:播放)?|关掉|关闭|休眠|停)`
);
const SLEEP_DURATION_PREFIX_ZH_RE = new RegExp(
  `(?:睡眠定时|定时(?:暂停|停播|关闭)?|设置(?:睡眠)?定时(?:为)?|定(?:个|一个)?(?:睡眠)?定时)\\s*(${NUM_TOK})\\s*(?:个)?(小时|钟头|分钟|分)(?:钟)?(?:\\s*(?:之?后|以后)?(?:自动)?(?:暂停|停播|关闭|关掉))?`
);
const SLEEP_DURATION_EN_RE =
  /(?:(?:set\s+)?(?:a\s+)?sleep\s+timer\s+(?:for\s+)?|(?:auto\s+)?(?:pause|stop)(?:\s+playing)?\s+(?:in|after)\s+)(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m)\b/i;

// 3. Playlist by name
const PLAYLIST_ZH_RE =
  /(?:播放|放|切到?|切换到?|听|打开|点播)\s*(?:一下|一首)?\s*(?:我的|我收藏的|收藏的|自建的)?\s*[《「『"']?([^《》「」『』"'，。,！!？?\n]{1,40}?)[》」』"']?\s*(?:的)?(?:这个)?歌单/;
const PLAYLIST_ALT_ZH_RE =
  /(?:播放|放|切到?|切换到?|听|打开|点播)\s*(?:一下)?\s*(?:我的|我收藏的|收藏的|自建的)?歌单\s*[《「『"']([^《》「」『』"'，。,！!？?\n]{1,40}?)[》」』"']/;
const PLAYLIST_PUT_ZH_RE =
  /(?:把)?\s*(?:我的|我收藏的|收藏的|自建的)?\s*[《「『"']?([^《》「」『』"'，。,！!？?\n]{1,40}?)[》」』"']?\s*歌单(?:放一下|播一下|播放|放出来|切出来|打开)/;
const PLAYLIST_EN_RE =
  /(?:play|switch\s+to|put\s+on)\s+(?:my\s+)?(?:playlist\s+["'《]?([^"'《》,.!?\n]{2,40}?)["'》]?|["'《]?([^"'《》,.!?\n]{2,40}?)["'》]?\s+playlist)/i;

// 4. Permanent ban (current track/artist FIRST, then named — named bans require explicit permanence verb)
const BAN_CURRENT_TRACK_RE =
  /(?:(?:以后|之后|再也|永远)?\s*(?:别再?|不要再?|别让我再?)(?:放|播|推)(?:这首(?:歌|曲)?|当前这首(?:歌|曲)?|这曲子?)(?:了|吧|啊)?|(?:永久)?(?:拉黑|屏蔽|避雷)(?:这首(?:歌|曲)?|当前这首(?:歌|曲)?|当前曲目)(?:了|吧|啊)?|(?:never\s+play|ban|block|blacklist)\s+this\s+(?:song|track))/i;

const BAN_SPLIT_CURRENT_TRACK_RE =
  /(?:这首(?:歌|曲)?|这曲子?|这歌|当前这首(?:歌|曲)?|当前曲目)[^，。,！!？?；;\n]{0,24}[，,、；;\s]+(?:(?:以后|之后|再也|永远)\s*(?:别再?|不要再?|别让我再?)(?:放|播|推)|(?:永久)?(?:拉黑|屏蔽|避雷))(?:了|吧|啊|啦|呀)?(?=$|[，。,！!？?；;\s])/;

const BAN_CURRENT_ARTIST_RE =
  /(?:(?:以后|之后|再也|永远)?\s*(?:别再?|不要再?|别让我再?)(?:放|播|推)(?:(?:这位|这个|这名|当前)(?:歌手|艺人|乐队|组合)|他|她|他们|她们)(?:的(?:全部|所有)?歌)?(?:了|吧|啊|啦|呀)?|(?:永久)?(?:拉黑|屏蔽|避雷)(?:(?:这位|这个|这名|当前)(?:歌手|艺人|乐队|组合)|他|她|他们|她们)(?:了|吧|啊|啦|呀)?|(?:never\s+play|ban|block|blacklist)\s+this\s+(?:artist|singer|band))/i;

const BAN_SPLIT_CURRENT_ARTIST_RE =
  /(?:这位|这个|这名|当前)(?:歌手|艺人|乐队|组合)[^，。,！!？?；;\n]{0,24}[，,、；;\s]+(?:(?:以后|之后|再也|永远)\s*(?:别再?|不要再?|别让我再?)(?:放|播|推)|(?:永久)?(?:拉黑|屏蔽|避雷))(?:了|吧|啊|啦|呀)?(?=$|[，。,！!？?；;\s])/;

const BAN_NAMED_TRACK_RE =
  /(?:(?:以后|之后|再也|永远)\s*(?:别再?|不要再?|别让我再?)(?:放|播|推)|(?:永久)?(?:拉黑|屏蔽|避雷))\s*[《「]([^》」\n]{1,40})[》」]/;

const BAN_NAMED_ARTIST_RE =
  /(?:(?:以后|之后|再也|永远)\s*(?:别再?|不要再?|别让我再?)(?:放|播|推)|(?:永久)?(?:拉黑|屏蔽|避雷))\s*(?:歌手|艺人|乐队|组合)?\s*([A-Za-z0-9][A-Za-z0-9 .&'-]{0,34}?|[^，。,！!？?《》「」\s\n]{1,30}?)(?:(?:的(?:全部|所有)?歌|这个歌手|这位歌手|这支乐队|这乐队)(?:了|吧|啊|啦|呀|哦|呢)*|[了吧啊啦呀哦呢]+)?(?=$|[，。,！!？?；;]|\s+(?=[\u3400-\u9fff]))/;

const BAN_NAMED_ARTIST_EN_RE =
  /(?:never\s+play|ban|block|blacklist)\s+(?:artist\s+)?([A-Za-z0-9][A-Za-z0-9\s.'&-]{1,36}?)(?:\s+again|\s+songs?|$|[,.;!?])/i;

const FILLER_PARTICLE_ONLY_RE = /^[了的吧啊呢嘛呀啦哦哈吗哇哟它他她这那歌首]+$/;

const NON_ARTIST_EXCLUSION_RE =
  /^(?:太吵|吵|吵闹|噪|躁|悲伤|伤感|难过|丧|抑郁|忧郁|低落|欢快|开心|热闹|快|慢|轻|重|舒缓|抒情|安静|温柔|激昂|炸裂|口水|土嗨|网络|网红|电音|电子|摇滚|重金属|金属|朋克|说唱|嘻哈|爵士|民谣|古典|纯音乐|器乐|流行|古风|二次元|动漫|舞曲|蓝调|灵魂|乡村|雷鬼|后摇|英伦|欧美|日系|韩流|粤语|华语|国语|中文|英文|英语|外文|日语|韩语|快歌|慢歌|情歌|老歌|新歌|热歌|儿歌|神曲|歌|曲|曲目|歌曲|音乐|歌手|艺人|乐队|组合|这首|这首歌|这曲|这位|这个|当前|当前曲目|当前这首|当前歌手|他|她|它|他们|她们|它们|这种|这类|这样的|类似的|这种风格|这类歌|这种歌|别的|其他|所有|全部|任何|noise|noisy|loud|sad|happy|metal|heavy\s+metal|rock|pop|jazz|rap|hiphop|electronic|classical|folk)$/i;

const NON_ARTIST_PREFIX_OR_SUFFIX_RE =
  /^(?:太|很|这么|那么|这种|这类|那些|这些|有点|过于|特别|非常|任何)|(?:风格|类型|曲风|类歌|类音乐|曲目|的歌)$/;

function isPlausibleNamedArtistTarget(candidate) {
  const clean = String(candidate || '').trim();
  if (!clean) return false;
  if (FILLER_PARTICLE_ONLY_RE.test(clean)) return false;
  if (NON_ARTIST_EXCLUSION_RE.test(clean)) return false;
  if (NON_ARTIST_PREFIX_OR_SUFFIX_RE.test(clean)) return false;
  return true;
}

// 5. Untimed talk frequency / quiet mode
const TALK_NORMAL_RE =
  /(?:恢复正常播报|正常播报|恢复播报|恢复说话|退出安静模式|取消安静模式|关闭安静模式|可以说话了|normal\s+talk|resume\s+talking)/i;
const TALK_SILENT_RE =
  /(?:只放歌(?:别说话|不要说话)?|别说话了?|不要说话了?|闭嘴|开启?安静模式|进入安静模式|安静模式|纯享模式|静音模式|安静陪伴|silent\s+mode|music\s+only|stop\s+talking)/i;
const TALK_LESS_RE =
  /(?:少说话|话少点|少聊点|少聊两句|少开口|少插话|精简播报|talk\s+less|less\s+talk)/i;

// 6. Host language switch
const HOST_LANG_EN_RE =
  /(?:(?:换(?:个|成|回)?|切(?:换)?(?:到|成|回)?|来(?:个|位))\s*(?:欧美|英文|英语|外文|双语)\s*(?:主播|DJ|电台)|switch\s+to\s+english\s+(?:host|dj)|english\s+(?:host|dj))/i;
const HOST_LANG_ZH_RE =
  /(?:(?:换(?:个|成|回)?|切(?:换)?(?:到|成|回)?|来(?:个|位))\s*(?:中文|汉语|华语|国语)\s*(?:主播|DJ|电台)|switch\s+to\s+chinese\s+(?:host|dj)|chinese\s+(?:host|dj))/i;

function toMinutes(numVal, unitStr) {
  if (!Number.isFinite(numVal) || numVal <= 0) return NaN;
  const u = String(unitStr || '').toLowerCase();
  const mult = u.startsWith('小时') || u.startsWith('钟头') || u.startsWith('h') ? 60 : 1;
  return Math.round(numVal * mult);
}

function extractCompositeActions(message, { playlists = [], currentTrack = null } = {}) {
  const original = String(message || '').trim();
  if (!original) {
    return {
      actions: [],
      remainingText: '',
      matchedClauses: [],
      hasActions: false,
    };
  }

  let working = original;
  const hits = []; // { index, clause, action }

  const recordHit = (match, action) => {
    const start = match.index;
    const end = start + match[0].length;
    hits.push({ index: start, clause: match[0].trim(), action });
    working = maskSpan(working, start, end);
  };

  // --- 1. Timed quiet / less talk ---
  let m = TIMED_TALK_ZH_RE.exec(working);
  if (m) {
    const num = parseZhNumber(m[1]);
    const mins = toMinutes(num, m[2]);
    if (Number.isInteger(mins) && mins >= 1 && mins <= 480) {
      const modePhrase = m[3] || '';
      const freq = /别说话|不要说话|只放歌|静音|免打扰|安静模式/.test(modePhrase) ? 'silent' : 'less';
      recordHit(m, { type: 'set_talk_frequency', frequency: freq, quietMinutes: mins });
    }
  } else {
    m = TIMED_TALK_EN_RE.exec(working);
    if (m) {
      const mins = toMinutes(Number(m[1]), m[2]);
      if (Number.isInteger(mins) && mins >= 1 && mins <= 480) {
        const phrase = String(m[3] || '').toLowerCase();
        const freq = /silent|music\s+only|no\s+talking/.test(phrase) ? 'silent' : 'less';
        recordHit(m, { type: 'set_talk_frequency', frequency: freq, quietMinutes: mins });
      }
    }
  }

  // --- 2. Sleep timer ---
  if ((m = SLEEP_CANCEL_RE.exec(working))) {
    recordHit(m, { type: 'set_sleep_timer', mode: 'cancel' });
  } else if ((m = SLEEP_SONGS_ALT_ZH_RE.exec(working))) {
    recordHit(m, { type: 'set_sleep_timer', mode: 'songs', songs: 1 });
  } else if ((m = SLEEP_SONGS_ZH_RE.exec(working))) {
    const rawCount = m[1];
    const songs = rawCount ? Math.round(parseZhNumber(rawCount)) : 1;
    if (Number.isInteger(songs) && songs >= 1 && songs <= 30) {
      recordHit(m, { type: 'set_sleep_timer', mode: 'songs', songs });
    }
  } else if ((m = SLEEP_SONGS_EN_RE.exec(working))) {
    const songs = m[1] ? Number(m[1]) : 1;
    if (Number.isInteger(songs) && songs >= 1 && songs <= 30) {
      recordHit(m, { type: 'set_sleep_timer', mode: 'songs', songs });
    }
  } else if ((m = SLEEP_DURATION_HM_ZH_RE.exec(working))) {
    const h = parseZhNumber(m[1]);
    const min = parseZhNumber(m[2]);
    const total = Math.round(h * 60 + min);
    if (Number.isInteger(total) && total >= 1 && total <= 480) {
      recordHit(m, { type: 'set_sleep_timer', mode: 'duration', minutes: total });
    }
  } else if ((m = SLEEP_DURATION_ZH_RE.exec(working))) {
    const mins = toMinutes(parseZhNumber(m[1]), m[2]);
    if (Number.isInteger(mins) && mins >= 1 && mins <= 480) {
      recordHit(m, { type: 'set_sleep_timer', mode: 'duration', minutes: mins });
    }
  } else if ((m = SLEEP_DURATION_PREFIX_ZH_RE.exec(working))) {
    const mins = toMinutes(parseZhNumber(m[1]), m[2]);
    if (Number.isInteger(mins) && mins >= 1 && mins <= 480) {
      recordHit(m, { type: 'set_sleep_timer', mode: 'duration', minutes: mins });
    }
  } else if ((m = SLEEP_DURATION_EN_RE.exec(working))) {
    const mins = toMinutes(Number(m[1]), m[2]);
    if (Number.isInteger(mins) && mins >= 1 && mins <= 480) {
      recordHit(m, { type: 'set_sleep_timer', mode: 'duration', minutes: mins });
    }
  }

  // --- 3. Playlist by name (strictly matched against playlists) ---
  if (Array.isArray(playlists) && playlists.length > 0) {
    const plPatterns = [PLAYLIST_ALT_ZH_RE, PLAYLIST_ZH_RE, PLAYLIST_PUT_ZH_RE, PLAYLIST_EN_RE];
    for (const re of plPatterns) {
      const pm = re.exec(working);
      if (!pm) continue;
      const rawQuery = cleanExtractedQuery(pm[1] || pm[2] || '').replace(/^(?:我的|收藏的|自建的)/, '').trim();
      if (!rawQuery || GENERIC_PLAYLIST_WORDS.has(rawQuery)) continue;
      const matched = actionsMod.matchPlaylistByQuery(rawQuery, playlists);
      if (matched) {
        recordHit(pm, {
          type: 'play_playlist',
          playlistId: matched.id,
          playlistName: String(matched.name || ''),
          query: rawQuery,
        });
        break;
      }
    }
  }

  // --- 4. Permanent ban (current track -> current artist -> named track -> named artist) ---
  // Track spans matched by current-track/artist rules even when currentTrack is null so they never fall through into named ban
  let banScan = working;
  if ((m = BAN_CURRENT_TRACK_RE.exec(banScan) || BAN_SPLIT_CURRENT_TRACK_RE.exec(banScan))) {
    banScan = maskSpan(banScan, m.index, m.index + m[0].length);
    if (currentTrack && (currentTrack.id !== undefined || currentTrack.name)) {
      recordHit(m, {
        type: 'ban_track',
        target: 'current',
        trackId: currentTrack.id !== undefined && currentTrack.id !== null ? String(currentTrack.id) : '',
        name: String(currentTrack.name || '').trim(),
        artist: String(currentTrack.artist || '').trim(),
      });
    }
  }

  if ((m = BAN_CURRENT_ARTIST_RE.exec(banScan) || BAN_SPLIT_CURRENT_ARTIST_RE.exec(banScan))) {
    banScan = maskSpan(banScan, m.index, m.index + m[0].length);
    if (currentTrack && currentTrack.artist) {
      recordHit(m, {
        type: 'ban_artist',
        target: 'current',
        artist: String(currentTrack.artist).trim(),
      });
    }
  }

  if ((m = BAN_NAMED_TRACK_RE.exec(banScan))) {
    banScan = maskSpan(banScan, m.index, m.index + m[0].length);
    const trackName = cleanExtractedQuery(m[1]);
    if (trackName) {
      const isCur =
        currentTrack &&
        currentTrack.name &&
        String(currentTrack.name).trim().toLowerCase() === trackName.toLowerCase();
      recordHit(m, {
        type: 'ban_track',
        target: isCur ? 'current' : 'named',
        trackId: isCur && currentTrack.id !== undefined && currentTrack.id !== null ? String(currentTrack.id) : '',
        name: trackName,
        artist: isCur ? String(currentTrack.artist || '').trim() : '',
      });
    }
  }

  if ((m = BAN_NAMED_ARTIST_RE.exec(banScan))) {
    const candidate = cleanExtractedQuery(m[1])
      .replace(/^(?:这首|这首歌|这位|这个|当前)/, '')
      .replace(/(?:的(?:全部|所有)?歌)?[了吧啊啦呀哦呢]+$/, '')
      .trim();
    if (isPlausibleNamedArtistTarget(candidate)) {
      recordHit(m, {
        type: 'ban_artist',
        target: 'named',
        artist: candidate,
      });
    }
  } else if ((m = BAN_NAMED_ARTIST_EN_RE.exec(banScan))) {
    const candidate = String(m[1] || '').trim();
    if (
      candidate &&
      !/^this\s+(?:song|track|artist|singer|band)$/i.test(candidate) &&
      isPlausibleNamedArtistTarget(candidate)
    ) {
      recordHit(m, {
        type: 'ban_artist',
        target: 'named',
        artist: candidate,
      });
    }
  }

  // --- 5. Untimed talk frequency ---
  const hasTalkAlready = hits.some((h) => h.action.type === 'set_talk_frequency');
  if (!hasTalkAlready) {
    if ((m = TALK_NORMAL_RE.exec(working))) {
      recordHit(m, { type: 'set_talk_frequency', frequency: 'normal' });
    } else if ((m = TALK_SILENT_RE.exec(working))) {
      recordHit(m, { type: 'set_talk_frequency', frequency: 'silent' });
    } else if ((m = TALK_LESS_RE.exec(working))) {
      recordHit(m, { type: 'set_talk_frequency', frequency: 'less' });
    }
  }

  // --- 6. Host language switch ---
  if ((m = HOST_LANG_EN_RE.exec(working))) {
    recordHit(m, { type: 'switch_host_lang', language: 'en' });
  } else if ((m = HOST_LANG_ZH_RE.exec(working))) {
    recordHit(m, { type: 'switch_host_lang', language: 'zh' });
  }

  // Sort by original appearance order and validate strictly through whitelist
  hits.sort((a, b) => a.index - b.index);
  const rawActions = hits.map((h) => h.action);
  const validated = actionsMod.validateActions(rawActions, {
    playlists,
    currentTrack,
    userMessage: original,
  });

  const remainingText = cleanRemainingText(working);
  return {
    actions: validated,
    remainingText,
    matchedClauses: hits.map((h) => h.clause),
    hasActions: validated.length > 0,
  };
}

function route(message, context = null) {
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

  // Extract deterministic composite control clauses (sleep timer, playlist, ban, talk frequency, host lang)
  const composite = extractCompositeActions(msg, context || {});
  const evalText = composite.hasActions ? composite.remainingText : msg;
  const allowLongMix = LONG_MIX_INTENT_RE.test(msg);
  const attachActions = (res) => {
    let out = composite.hasActions
      ? {
          ...res,
          actions: composite.actions,
          remainingMessage: composite.remainingText,
        }
      : res;
    if (allowLongMix) {
      out = { ...out, allowLongMix: true };
    }
    return out;
  };

  if (evalText) {
    // Natural station-tune commands ("切回此刻", "换到微醺", "切到 108.0")
    if (!/歌单|特辑|专题|专场|专辑/.test(evalText) && evalText.length <= 24) {
      const stMatch = STATION_TUNE_RE.exec(evalText);
      if (stMatch && stMatch[1]) {
        const matchedStation = matchStationFromContext(stMatch[1], context?.stations || []);
        if (matchedStation) {
          return attachActions({
            action: 'station_tune',
            stationId: matchedStation.id,
            stationName: matchedStation.name,
            message: msg,
          });
        }
      }
    }

    if (TIME_MACHINE_FEATURE_RE.test(evalText)) {
      return attachActions({ action: 'feature', kind: 'time_machine', query: evalText, message: msg });
    }

    if (LINEAGE_FEATURE_RE.test(evalText)) {
      return attachActions({ action: 'feature', kind: 'lineage', query: evalText, message: msg });
    }

    const hasVinylCue = ALBUM_VINYL_GENERIC_RE.test(evalText);
    const vinylNamedMatch =
      ALBUM_VINYL_QUOTED_RE.exec(evalText) ||
      ALBUM_VINYL_AFTER_RE.exec(evalText) ||
      ALBUM_VINYL_UNQUOTED_RE.exec(evalText);
    const albumMatch = ALBUM_FEATURE_RE.exec(evalText) || ALBUM_FEATURE_ALT_RE.exec(evalText);

    if (hasVinylCue) {
      const rawVinylQuery =
        (vinylNamedMatch && (vinylNamedMatch[1] || vinylNamedMatch[2])) ||
        (albumMatch && (albumMatch[1] || albumMatch[2])) ||
        '';
      const strippedVinyl = cleanExtractedQuery(
        String(rawVinylQuery || '')
          .replace(/^(?:来一张|放一张|听一张|播一张|来张|放张|听张|一张|这首|这张)/, '')
          .trim()
      );
      const query = /^(?:最近常听|近期常听|常听|黑胶|整专)?$/.test(strippedVinyl) ? '' : strippedVinyl;
      return attachActions({ action: 'feature', kind: 'album_vinyl', query, message: msg });
    }

    if (albumMatch) {
      const query = cleanExtractedQuery(albumMatch[1] || albumMatch[2] || '');
      if (query) return attachActions({ action: 'feature', kind: 'album', query, message: msg });
    }

    if (SERIES_SUGGEST_RE.test(evalText)) {
      return attachActions({ action: 'dj', message: msg, mode: 'music', suggestSeries: true });
    }

    if (!FEATURE_NEGATION_RE.test(evalText)) {
      const artistMatch = ARTIST_FEATURE_RE.exec(evalText) || ARTIST_FEATURE_BARE_RE.exec(evalText);
      if (artistMatch && artistMatch[1]) {
        const cleanedRaw = String(artistMatch[1])
          .replace(/^(?:给我|帮我|麻烦|请|我想|我要|能不能|可以|今天|今晚|现在|再|先)\s*/, '')
          .trim();
        const query = cleanExtractedQuery(cleanedRaw);
        const explicitArtistTag = Boolean(artistMatch[2] || artistMatch[4]);
        const suffixKind = String(artistMatch[3] || '');
        if (query && !/^(?:一?[期个场套份段]|这个|那个|一个)$/.test(query)) {
          const knownArtists =
            context && Array.isArray(context.songs) ? buildKnownArtistIndex(context.songs) : null;
          const isKnownArtist = matchesKnownArtist(query, knownArtists);
          if (suffixKind === '专场' && !explicitArtistTag && !isKnownArtist) {
            return attachActions({ action: 'feature', kind: 'theme_set', query: evalText, message: msg });
          }
          if (!explicitArtistTag && !isKnownArtist && looksLikeThemeQuery(query, evalText, { knownArtists })) {
            return attachActions({ action: 'feature', kind: 'theme_set', query: evalText, message: msg });
          }
          return attachActions({ action: 'feature', kind: 'artist', query, message: msg });
        }
      }
    }

    if (SPEECH_ONLY_PATTERNS.test(evalText)) {
      return attachActions({ action: 'dj', message: msg, mode: 'speech-only' });
    }

    if (!FEATURE_NEGATION_RE.test(evalText) && THEME_SET_RE.test(evalText)) {
      return attachActions({ action: 'feature', kind: 'theme_set', query: evalText, message: msg });
    }
  }

  return attachActions({ action: 'dj', message: msg, mode: 'music' });
}

function isTransportCommand(routed) {
  return Boolean(routed && TRANSPORT_ACTIONS.has(routed.action));
}

function isFeatureCommand(routed) {
  return Boolean(routed && (routed.action === 'feature' || routed.action === 'feature_exit'));
}

module.exports = {
  route,
  extractCompositeActions,
  parseZhNumber,
  isTransportCommand,
  isFeatureCommand,
  looksLikeThemeQuery,
  extractArtistAliasSegments,
  buildKnownArtistIndex,
  matchesKnownArtist,
  FEATURE_NEGATION_RE,
};
