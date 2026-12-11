/**
 * [INPUT]: 依赖中英文维基百科 API、server/state.js 的 artist-bios.json 持久化与曲库高频歌手统计
 * [OUTPUT]: 提供 extractYears / hasMusicContext / getArtistBio / preloadDaily / listPreloadedArtists
 * [POS]: 艺人百科档案库与每日静默预载服务（命中缓存 30 天、无词条缓存 14 天、现场补查 5 秒超时），支撑艺人特辑事实准确度
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

const state = require('./state');
const rotation = require('./rotation');
const stations = require('./stations');

const HIT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MISS_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_SUMMARY_CHARS = 1200;
const DEFAULT_TIMEOUT_MS = 5000;
const DAILY_PRELOAD_LIMIT = 2;

const inFlightBios = new Map();

const ZH_MUSIC_CONTEXT_RE =
  /乐队|樂隊|樂團|乐团|歌手|音乐人|音樂人|音乐家|音樂家|专辑|專輯|单曲|單曲|唱片|主唱|吉他手|贝斯手|鼓手|词曲|詞曲|摇滚|搖滾|民谣|民謠|说唱|說唱|嘻哈|爵士|流行音乐|流行音樂|演唱|作曲家|钢琴家|鋼琴家|曲风|曲風|巡演|录音室|錄音室/;
const EN_MUSIC_CONTEXT_RE =
  /\b(band|singer|musician|songwriter|album|discography|vocalist|guitarist|rapper|record\s+label|rock|jazz|indie|hip[- ]hop|composer|pianist|producer|debut\s+album|studio\s+album|ep|lp)\b/i;

const NOISY_ARTIST_EXACT_RE =
  /^(?:未知歌手|未知艺人|unknown|various\s+artists|va|群星|华语群星|网络歌手|纯音乐|bgm|dj|夜店之王|夜店女王|欧美佬|情歌王)$/i;
const NOISY_ARTIST_PATTERN_RE =
  /(?:^dj[\u4e00-\u9fff]|[\u4e00-\u9fff]dj$|dj(?:舞曲|版|电音|重低音|嗨曲|串烧|慢摇|硬曲|神曲|合集|专场)|夜店(?:之王|女王|dj|舞曲|嗨曲|蹦迪)|夜店$|酒吧(?:蹦迪|开场|舞曲|嗨曲|dj)|车载(?:低音|重低音|dj|嗨曲|音乐|舞曲)|蹦迪(?:专用|神曲|舞曲|嗨曲)|劲爆(?:嗨曲|舞曲|dj|的士高)|的士高|越南鼓|ea7|180步频|马拉松跑频|广场舞|社会摇|慢摇|串烧|喊麦|土嗨|热歌榜?|抖音|快手|助眠|白噪音|背景音乐|有声书|英语磨耳朵|英语演讲|爵士酒廊|睡眠音乐|欧美时尚|欧美情歌王|(?<![A-Za-z])(?:BBC|TED)(?![A-Za-z]))/i;
const SPAM_TRACK_PATTERN_RE =
  /(?:dj(?:舞曲|版|电音|重低音|嗨曲|串烧|慢摇|硬曲|神曲)|劲爆(?:嗨曲|舞曲|的士高|dj)|车载(?:低音炮?|重低音|dj|嗨曲|舞曲)|酒吧(?:蹦迪|开场气氛|开场|舞曲|嗨曲)|蹦迪专用|开场气氛嗨曲|的士高|越南鼓|ea7硬曲|180步频|马拉松跑频|有氧运动.*步频|广场舞|社会摇|土嗨|喊麦|慢摇串烧|抖音神曲|快手神曲|助眠白噪音)/i;
const NON_MUSIC_FRANCHISE_RE =
  /(?:电子游戏|電子遊戲|独立游戏|獨立遊戲|游戏系列|遊戲系列|解谜游戏|解謎遊戲|动作游戏|角色扮演游戏|电视剧|電視劇|电影系列|漫畫系列|漫画系列|小说系列|\bvideo\s+game\b|\bgame\s+series\b|\btelevision\s+series\b|\bfilm\s+series\b)/i;
const PERSON_MUSICIAN_LEAD_RE =
  /(?:歌手|乐队|樂隊|樂團|乐团|音乐人|音樂人|音乐家|音樂家|作曲家|词曲|唱作人|钢琴家|吉他手|制作人|組合|组合|\b(?:singer|band|musician|composer|songwriter|rapper|pianist|guitarist|duo|trio|quartet|group|producer)\b)/i;
const DISAMBIGUATION_RE = /可以指\s*[：:]|消歧义|\bmay refer to\b|\bdisambiguation\b/i;
const NON_MUSIC_QUALIFIER_RE =
  /(?:演员|actor|actress|politician|footballer|athlete|director|writer|小说家|棒球|政治|电影|电视剧|游戏|漫画|动画|声优|声優|song|single|album|soundtrack|ep|lp|歌曲|单曲|专辑|原声带|迷你专辑|录音室专辑)/i;
const MUSIC_QUALIFIER_RE =
  /(?:歌手|乐队|乐团|音乐|band|singer|musician|rapper|composer|producer|dj|duo|trio|group|vocalist|songwriter)/i;
const SONG_OR_ALBUM_LEAD_ZH_RE =
  /^(?:[〈《"“「『][^。！？]{1,60}|[^。！？]{1,40})(?:是|为)[^。！？]{0,40}(?:的|之)(?:[一首张支]*)(?:歌曲|单曲|专辑|EP|原声带|迷你专辑|录音室专辑)/i;
const SONG_OR_ALBUM_LEAD_EN_RE =
  /^[^.!?\n]{0,80}\bis (?:a|an|the) (?:(?:\d{4}|first|second|third|fourth|fifth|debut|lead|promotional|self-titled|live|compilation|greatest[- ]hits)\s+){0,3}(?:song|single|track|album|studio album|EP|soundtrack)\b/i;
const ALIAS_MARKER_RE =
  /(?:艺名|本名|原名|曾用名|别名|又名|英文名|英文团名|简称|通称|中文名|known\s+professionally\s+as|better\s+known\s+as|professionally\s+(?:known\s+)?as|also\s+known\s+as|stage\s+name|real\s+name|born\s+as|mononymously\s+as)/i;
const CJK_CHAR_RE = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/;

// Lightweight Traditional -> Simplified Chinese normalization pairs covering common
// HK/TW/Mainland artist names, band names, music terms, and Wikipedia titles/summaries.
const ZH_TRAD_SIMP_PAIRS =
  '飛飞車车張张懸悬樂乐團团隊队陳陈許许謝谢趙赵劉刘楊杨黃黄吳吴孫孙馬马萬万東东陽阳華华國国臺台灣湾廣广島岛' +
  '夢梦聲声風风雲云電电點点頭头聽听愛爱離离歸归線线與与無无開开關关這这個个會会時时間间機机場场鐵铁橋桥魚鱼鳥鸟龍龙鳳凤藍蓝紅红綠绿黒黑陰阴熱热凍冻' +
  '鄧邓蘇苏羅罗鄭郑盧卢韋韦蕭萧馮冯譚谭葉叶齊齐鍾钟鐘钟呂吕竇窦嚴严顏颜賴赖龐庞莊庄蔣蒋韓韩溫温喬乔歐欧陸陆費费衛卫麥麦婁娄堯尧畢毕鬱郁賈贾顧顾錢钱賀贺連连' +
  '倫伦學学榮荣嶽岳軒轩傑杰憶忆蓮莲麗丽靜静樹树鋒锋禮礼緯纬騰腾亞亚謙谦瑋玮婭娅維维義义達达駒驹齡龄詠咏艷艳豔艳兒儿蘭兰側侧軟软師师綺绮貞贞昇升嫻娴頑顽碩硕爾尔' +
  '頂顶單单純纯薩萨軼轶筆笔暢畅靚靓穎颖瑩莹順顺曉晓慶庆賢贤傳传鴻鸿恆恒啟启鎮镇濤涛偉伟應应寧宁凱凯韻韵詩诗漢汉書书盡尽興兴彥彦瀧泷蓋盖讓让濱滨' +
  '沒没對对變变癡痴約约滅灭脫脱庫库亂乱彈弹褲裤權权蝟猬盤盘計计劃划貓猫聞闻園园稜棱鏡镜閃闪靈灵濁浊動动縱纵貫贯優优極极膠胶農农觸触執执銀银遞递丟丢廚厨戲戏壞坏鶴鹤輪轮迴回鏽锈' +
  '獨独遊游專专輯辑創创詞词搖摇滾滚謠谣說说組组製制鋼钢貝贝鍵键錄录劇剧謎谜藝艺眾众門门區区邊边遠远長长進进過过還还來来從从為为爲为於于後后裡里裏里發发現现實实體体氣气經经紀纪話话語语' +
  '認认識识記记調调樣样種种類类結结統统續续絕绝總总聯联術术裝装視视覺觉親亲觀观見见轉转輕轻輝辉選选響响願愿顯显飄飘髮发鬧闹鮮鲜鯨鲸鳴鸣雙双雜杂難难歲岁歷历畫画當当號号燈灯環环獎奖簡简' +
  '紙纸終终網网織织繪绘繼继聖圣節节範范藥药蘋苹處处複复評评講讲譜谱譯译讀读讚赞貴贵賞赏贏赢躍跃軌轨軍军辦办辭辞遙遥邁迈鄰邻醜丑針针鈴铃銅铜鎖锁閣阁闊阔險险隱隐頻频顆颗題题養养餘余館馆馳驰駕驾騎骑鬆松鬥斗麵面黨党齋斋齒齿龜龟' +
  '戀恋寫写霧雾塵尘淚泪傷伤舊旧懷怀尋寻條条隻只廳厅濕湿乾干淺浅虛虚滿满卻却雖虽別别帶带閉闭斷断憂忧歡欢擊击屬属嶼屿晝昼' +
  '粵粤賦赋爍烁燦灿爛烂櫻樱嶺岭岡冈樓楼廟庙牆墙鄉乡寬宽覓觅悶闷懼惧驚惊堅坚強强鑰钥攜携擁拥牽牵棄弃將将煙烟燼烬燒烧鄒邹湯汤龔龚蘆芦魯鲁聶聂叢丛項项閔闵駱骆繆缪諸诸鈕钮';

const ZH_TRAD_TO_SIMP = Object.create(null);
for (let i = 0; i + 1 < ZH_TRAD_SIMP_PAIRS.length; i += 2) {
  ZH_TRAD_TO_SIMP[ZH_TRAD_SIMP_PAIRS[i]] = ZH_TRAD_SIMP_PAIRS[i + 1];
}

function toSimplifiedZh(text) {
  const raw = String(text || '');
  if (!raw || !/[^\x00-\x7f]/.test(raw)) return raw;
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    out += ZH_TRAD_TO_SIMP[ch] || ch;
  }
  return out;
}

const WIKI_HEADERS = {
  'User-Agent': 'ChrisFM/1.0 (private personal radio; Node.js)',
  Accept: 'application/json',
};

function normArtistKey(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function stripAccents(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function stripTrailingParens(title) {
  return String(title || '')
    .replace(/\s*[\(（][^)）]*[\)）]\s*$/g, '')
    .trim();
}

function extractTitleQualifier(title) {
  const m = String(title || '').match(/[\(（]([^)）]+)[\)）]\s*$/);
  return m ? String(m[1] || '').trim() : '';
}

function tokenizeLatinEntity(str) {
  return stripAccents(toSimplifiedZh(String(str || '')))
    .toLowerCase()
    .replace(/['’]/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function escapeRegExp(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isDisambiguationText(text) {
  const simp = toSimplifiedZh(String(text || ''));
  return DISAMBIGUATION_RE.test(simp);
}

function isSongOrAlbumLead(text) {
  const clean = String(text || '').trim();
  if (!clean) return false;
  const simp = toSimplifiedZh(clean);
  const firstSentence = simp.split(/[。！？!?\n]/, 1)[0] || simp.slice(0, 220);
  return SONG_OR_ALBUM_LEAD_ZH_RE.test(firstSentence) || SONG_OR_ALBUM_LEAD_EN_RE.test(firstSentence);
}

function normCompactEntity(name) {
  return stripAccents(toSimplifiedZh(String(name || '')))
    .toLowerCase()
    .replace(/\s*[\(（][^)）]*[\)）]\s*$/g, '')
    .replace(/[\s·•.,，、。!！?？:：;；\-—–_'"“”‘’〈〉《》「」『』()（）\[\]【】]+/g, '')
    .trim();
}

function isNoisyArtistName(name) {
  const clean = String(name || '').trim();
  if (!clean) return true;
  if (clean.length < 2) return true;
  if (/^\d+$/.test(clean)) return true;
  if (NOISY_ARTIST_EXACT_RE.test(clean)) return true;
  if (NOISY_ARTIST_PATTERN_RE.test(clean)) return true;
  return false;
}

function isSpamTrackTitle(name, album = '', artist = '') {
  const combined = [name, album].filter(Boolean).join(' ');
  if (combined && SPAM_TRACK_PATTERN_RE.test(combined)) return true;
  if (artist && isNoisyArtistName(artist)) return true;
  return false;
}

function isEntityMatch(artistName, title, summary) {
  if (isNoisyArtistName(artistName)) return false;
  const cleanArtist = String(artistName || '').trim();
  const cleanTitle = String(title || '').trim();
  const cleanSummary = String(summary || '').trim();
  if (!cleanTitle || !cleanSummary) return false;

  const titleSimp = toSimplifiedZh(cleanTitle);
  const summarySimp = toSimplifiedZh(cleanSummary);
  const lead = cleanSummary.slice(0, 220);
  const leadSimp = summarySimp.slice(0, 220);
  const firstSentence = cleanSummary.split(/[。！？!?\n]/, 1)[0] || lead;
  const firstSentenceSimp = summarySimp.split(/[。！？!?\n]/, 1)[0] || leadSimp;

  // 1. Reject Wikipedia disambiguation pages ("可以指：", "may refer to", "disambiguation")
  if (DISAMBIGUATION_RE.test(`${titleSimp}\n${summarySimp.slice(0, 400)}`)) {
    return false;
  }

  // 2. Reject non-music / work parenthetical qualifiers on title unless music qualifier is also present
  const qualifier = toSimplifiedZh(extractTitleQualifier(cleanTitle));
  const hasMusicQualifier = Boolean(qualifier && MUSIC_QUALIFIER_RE.test(qualifier));
  if (qualifier && NON_MUSIC_QUALIFIER_RE.test(qualifier) && !hasMusicQualifier) {
    return false;
  }

  // 3. Reject video game / film / book franchise pages masquerading as musician bios
  const franchiseProbe = `${titleSimp} ${firstSentenceSimp}`;
  if (NON_MUSIC_FRANCHISE_RE.test(franchiseProbe) && !PERSON_MUSICIAN_LEAD_RE.test(franchiseProbe)) {
    return false;
  }

  const artistCompact = normCompactEntity(cleanArtist);
  const titleBase = stripTrailingParens(cleanTitle);
  const titleBaseCompact = normCompactEntity(titleBase);

  if (artistCompact.length < 2) return false;

  // 4. Reject song / single / album / soundtrack articles (when title isn't the artist or lacks music qualifier)
  if ((titleBaseCompact !== artistCompact || !hasMusicQualifier) && isSongOrAlbumLead(firstSentenceSimp)) {
    return false;
  }

  // 5. Exact base-title match (Trad/Simp & accent-insensitive, parentheticals stripped)
  if (titleBaseCompact && titleBaseCompact === artistCompact) {
    return true;
  }

  // 6. Exact primary-token match (only allows optional leading "the", never partial person name like Tyler -> Steven Tyler)
  const artistHasCjk = CJK_CHAR_RE.test(cleanArtist);
  const titleHasCjk = CJK_CHAR_RE.test(titleBase);
  const artistTokens = tokenizeLatinEntity(cleanArtist);
  const titleTokens = tokenizeLatinEntity(titleBase);
  if (!artistHasCjk && !titleHasCjk && artistTokens.length >= 1 && titleTokens.length >= 1) {
    const stripThe = (toks) => (toks.length >= 2 && toks[0] === 'the' ? toks.slice(1) : toks);
    const aCore = stripThe(artistTokens);
    const tCore = stripThe(titleTokens);
    if (
      aCore.length === tCore.length &&
      aCore.every((tok, idx) => tok === tCore[idx])
    ) {
      return true;
    }
  }

  // 7. Lead fallback: strictly require musician/band lead + explicit alias/stage-name/real-name marker
  //    and compare the extracted alias candidate(s) immediately following the marker (exact token sequence for Latin)
  if (PERSON_MUSICIAN_LEAD_RE.test(firstSentenceSimp)) {
    const markerMatches = Array.from(firstSentenceSimp.matchAll(new RegExp(ALIAS_MARKER_RE.source, 'gi')));
    if (markerMatches.length > 0) {
      const stripThe = (toks) => (toks.length >= 2 && toks[0] === 'the' ? toks.slice(1) : toks);
      const aCore = stripThe(artistTokens);
      for (const m of markerMatches) {
        const startIdx = m.index + m[0].length;
        const rawSlice = firstSentence.slice(startIdx, startIdx + 72);
        const simpSlice = firstSentenceSimp.slice(startIdx, startIdx + 72);
        if (!artistHasCjk && artistTokens.length >= 1) {
          if (artistCompact.length >= 3) {
            const trimmedAfter = rawSlice
              .replace(/^[\s:："'“”‘’《》〈〉「」『』()（）]+/, '')
              .replace(/^(?:is|was)\s+/i, '');
            const primaryClause =
              trimmedAfter.split(/[,;.!?()（）【】\[\]：:、]|\s+(?:is|was|are|were|who|which|that)\b/i)[0] || '';
            const aliasCandidates = primaryClause
              .split(/\s+or\s+|\s*\/\s*/i)
              .map((c) => c.replace(/^[\s"'“”‘’《》〈〉「」『』]+|[\s"'“”‘’《》〈〉「」『』]+$/g, '').trim())
              .filter(Boolean);
            for (const cand of aliasCandidates) {
              const candTokens = tokenizeLatinEntity(cand);
              const cCore = stripThe(candTokens);
              if (
                cCore.length >= 1 &&
                cCore.length === aCore.length &&
                cCore.every((tok, idx) => tok === aCore[idx])
              ) {
                return true;
              }
            }
          }
        } else if (artistHasCjk) {
          const leadCompact = normCompactEntity(simpSlice);
          if (leadCompact.includes(artistCompact)) return true;
        }
      }
    }
  }

  return false;
}

function isValidCachedBio(artistName, entry) {
  if (!entry || typeof entry !== 'object') return false;
  if (entry.source === 'none') return true;
  if (isNoisyArtistName(artistName)) return false;
  const summary = String(entry.summary || '').trim();
  const title = String(entry.title || '').trim();
  if (!summary || summary.length < 24) return false;
  if (isDisambiguationText(`${title}\n${summary}`)) return false;
  const qualifier = toSimplifiedZh(extractTitleQualifier(title));
  const hasMusicQualifier = Boolean(qualifier && MUSIC_QUALIFIER_RE.test(qualifier));
  if (!hasMusicQualifier && isSongOrAlbumLead(summary)) return false;
  const lang = entry.source === 'enwiki' ? 'en' : 'zh';
  if (!hasMusicContext(summary, lang)) return false;
  if (!isEntityMatch(artistName, title || artistName, summary)) return false;
  return true;
}

function localDateKey(ts = Date.now()) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function extractYears(text) {
  const curYear = new Date().getFullYear() + 1;
  const set = new Set();
  const matches = String(text || '').match(/\b(19|20)\d{2}\b/g) || [];
  for (const m of matches) {
    const y = Number(m);
    if (y >= 1900 && y <= curYear) set.add(y);
  }
  return Array.from(set).sort((a, b) => a - b);
}

function hasMusicContext(text, lang = 'zh') {
  const raw = String(text || '');
  if (!raw.trim()) return false;
  const simp = toSimplifiedZh(raw);
  if (lang === 'en') return EN_MUSIC_CONTEXT_RE.test(raw) || ZH_MUSIC_CONTEXT_RE.test(simp);
  return ZH_MUSIC_CONTEXT_RE.test(simp) || EN_MUSIC_CONTEXT_RE.test(raw);
}

function cleanWikiExtract(text) {
  return String(text || '')
    .replace(/={2,}[^=]+=+/g, ' ')
    .replace(/\r?\n+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
    .slice(0, MAX_SUMMARY_CHARS);
}

async function fetchJsonWithTimeout(url, fetchFn, timeoutMs) {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      if (controller) controller.abort();
      reject(new Error('wiki_timeout'));
    }, timeoutMs);
  });

  try {
    const reqPromise = fetchFn(url, {
      headers: WIKI_HEADERS,
      ...(controller ? { signal: controller.signal } : {}),
    });
    const res = await Promise.race([reqPromise, timeoutPromise]);
    if (!res) {
      const err = new Error('wiki_network_error');
      err.isNetworkError = true;
      throw err;
    }
    if (!res.ok) {
      const err = new Error(`wiki_http_${res.status || 0}`);
      err.status = res.status || 0;
      err.isNetworkError = true;
      throw err;
    }
    return await res.json();
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function queryWikipedia(artistName, lang, fetchFn, timeoutMs) {
  const host = lang === 'en' ? 'en.wikipedia.org' : 'zh.wikipedia.org';
  const variantParam = lang === 'en' ? '' : '&variant=zh-cn';
  const searchUrl =
    `https://${host}/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(artistName)}` +
    `&srlimit=3&format=json&utf8=1${variantParam}`;
  const searchData = await fetchJsonWithTimeout(searchUrl, fetchFn, timeoutMs);
  const hits = searchData?.query?.search || [];
  if (!hits.length) return null;

  // Prefer title closely matching artistName (Simplified/Traditional equivalent) or snippet carrying music terms
  const queryCompact = normCompactEntity(artistName);
  const ordered = hits.slice().sort((a, b) => {
    const aCompact = normCompactEntity(a.title);
    const bCompact = normCompactEntity(b.title);
    const aExact = queryCompact
      ? aCompact === queryCompact
        ? 2
        : aCompact.includes(queryCompact)
          ? 1
          : 0
      : 0;
    const bExact = queryCompact
      ? bCompact === queryCompact
        ? 2
        : bCompact.includes(queryCompact)
          ? 1
          : 0
      : 0;
    const aMusic = hasMusicContext(`${a.title} ${a.snippet}`, lang) ? 1 : 0;
    const bMusic = hasMusicContext(`${b.title} ${b.snippet}`, lang) ? 1 : 0;
    return bExact + bMusic - (aExact + aMusic);
  });

  for (const hit of ordered.slice(0, 3)) {
    const title = hit?.title;
    if (!title) continue;
    const extractUrl =
      `https://${host}/w/api.php?action=query&prop=extracts&exintro=1&explaintext=1&redirects=1` +
      `&titles=${encodeURIComponent(title)}&format=json&utf8=1${variantParam}`;
    const extractData = await fetchJsonWithTimeout(extractUrl, fetchFn, timeoutMs);
    const pages = extractData?.query?.pages || {};
    const page = Object.values(pages)[0];
    const pageTitle = page?.title || title;
    const summary = cleanWikiExtract(page?.extract || '');
    if (!summary || summary.length < 24) continue;
    if (!hasMusicContext(summary, lang)) continue;
    if (!isEntityMatch(artistName, pageTitle, summary)) continue;

    return {
      title: pageTitle,
      summary,
      years: extractYears(summary),
      source: lang === 'en' ? 'enwiki' : 'zhwiki',
    };
  }
  return null;
}

function readBioStore(stateApi) {
  const raw = typeof stateApi?.getArtistBios === 'function' ? stateApi.getArtistBios() : null;
  if (raw && typeof raw === 'object' && raw.artists && typeof raw.artists === 'object') {
    return {
      version: 1,
      lastPreloadDate: raw.lastPreloadDate || '',
      dailyCount: Number(raw.dailyCount) || 0,
      artists: { ...raw.artists },
    };
  }
  return { version: 1, lastPreloadDate: '', dailyCount: 0, artists: {} };
}

function isCacheFresh(entry, now) {
  if (!entry || !entry.fetchedAt) return false;
  const age = now - Number(entry.fetchedAt);
  const ttl = entry.source === 'none' ? MISS_TTL_MS : HIT_TTL_MS;
  return age >= 0 && age < ttl;
}

async function getArtistBio(
  artistName,
  { fetchFn = globalThis.fetch, stateApi = state, timeoutMs = DEFAULT_TIMEOUT_MS, now = Date.now(), allowNetwork = true } = {}
) {
  const cleanName = String(artistName || '').trim();
  const key = normArtistKey(cleanName);
  if (!key || isNoisyArtistName(cleanName)) return null;

  const store = readBioStore(stateApi);
  const cached = store.artists[key];
  if (cached && isCacheFresh(cached, now)) {
    if (cached.source === 'none') return null;
    if (isValidCachedBio(cleanName, cached)) {
      return cached;
    }
    // Dirty legacy cache entry detected (e.g. wrong entity or non-music franchise): invalidate & fall through
    delete store.artists[key];
    if (typeof stateApi?.setArtistBios === 'function') {
      stateApi.setArtistBios(store);
    }
  }

  if (!allowNetwork || typeof fetchFn !== 'function') {
    return null;
  }

  const flightKey = `${String(stateApi?.DATA_DIR || 'default')}::${key}`;
  if (inFlightBios.has(flightKey)) {
    return inFlightBios.get(flightKey);
  }

  const work = (async () => {
    const deadline = Date.now() + Math.max(200, Number(timeoutMs) || DEFAULT_TIMEOUT_MS);
    const isPureLatin = /^[a-z0-9\s.'&\-]+$/i.test(cleanName);
    const langs = isPureLatin ? ['en', 'zh'] : ['zh', 'en'];

    let found = null;
    let transientError = false;

    for (const lang of langs) {
      const remaining = deadline - Date.now();
      if (remaining <= 100) {
        transientError = true;
        break;
      }
      try {
        const hit = await queryWikipedia(cleanName, lang, fetchFn, remaining);
        if (hit) {
          found = hit;
          break;
        }
      } catch (err) {
        transientError = true;
        if (err && (err.message === 'wiki_timeout' || err.name === 'AbortError')) {
          break;
        }
      }
    }

    if (transientError && !found) {
      // Do NOT cache transient timeouts or network/HTTP errors as 14-day misses
      return null;
    }

    const record = found
      ? {
          name: cleanName,
          title: found.title,
          summary: found.summary,
          years: found.years,
          source: found.source,
          fetchedAt: now,
        }
      : {
          name: cleanName,
          title: '',
          summary: '',
          years: [],
          source: 'none',
          fetchedAt: now,
        };

    // Re-read store right before persisting so concurrent writers never clobber each other
    const latestStore = readBioStore(stateApi);
    latestStore.artists[key] = record;
    if (typeof stateApi?.setArtistBios === 'function') {
      stateApi.setArtistBios(latestStore);
    }

    return record.source === 'none' ? null : record;
  })();

  inFlightBios.set(flightKey, work);
  try {
    return await work;
  } finally {
    if (inFlightBios.get(flightKey) === work) {
      inFlightBios.delete(flightKey);
    }
  }
}

function rankTopArtists(songs = [], maxCount = 50, { playlists = null, user = null } = {}) {
  const list = Array.isArray(songs) ? songs : [];
  if (!list.length) return [];

  // Restrict to liked + user-created music playlists when playlist/liked metadata is present
  let pool = list.filter((s) => s && !stations.isNonMusicSong(s));
  const hasLikedFlag = pool.some((s) => s.isLiked === true);
  const hasPlaylists = Array.isArray(playlists) && playlists.length > 0;
  if (hasPlaylists || hasLikedFlag) {
    const liked = stations.getLikedSongs(pool, playlists || [], user);
    const ownPlaylistNames = new Set(
      (Array.isArray(playlists) ? playlists : [])
        .filter((p) => p && p.name && p.isUserCreated === true && !stations.isNonMusicSong({ fromPlaylists: [p.name] }))
        .map((p) => p.name)
    );
    const seenIds = new Set(liked.map((s) => String(s.id)));
    const curated = [...liked];
    if (ownPlaylistNames.size > 0) {
      for (const s of pool) {
        if (seenIds.has(String(s.id))) continue;
        const pls = Array.isArray(s.fromPlaylists) ? s.fromPlaylists : s.fromPlaylist ? [s.fromPlaylist] : [];
        if (pls.some((p) => ownPlaylistNames.has(p))) {
          seenIds.add(String(s.id));
          curated.push(s);
        }
      }
    }
    if (curated.length > 0) {
      pool = curated;
    }
  }

  const freq = new Map();
  const displayNames = new Map();
  for (const s of pool) {
    const primary = String(s?.artist || '')
      .split(/\s*\/\s*/)[0]
      .trim();
    if (isNoisyArtistName(primary)) continue;
    const key = normArtistKey(primary);
    if (!key) continue;
    freq.set(key, (freq.get(key) || 0) + 1);
    if (!displayNames.has(key)) displayNames.set(key, primary);
  }
  return Array.from(freq.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxCount)
    .map(([key]) => displayNames.get(key));
}

async function preloadDaily({
  songs = [],
  specialArtist = '',
  limit = DAILY_PRELOAD_LIMIT,
  fetchFn = globalThis.fetch,
  stateApi = state,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  now = Date.now(),
} = {}) {
  const today = localDateKey(now);
  const store = readBioStore(stateApi);
  const maxPerDay = Math.max(0, Math.floor(Number(limit) || DAILY_PRELOAD_LIMIT));

  if (store.lastPreloadDate !== today) {
    store.lastPreloadDate = today;
    store.dailyCount = 0;
  }

  const remainingQuota = Math.max(0, maxPerDay - store.dailyCount);
  if (remainingQuota === 0) {
    return { date: today, preloaded: [], skipped: 'daily_limit_reached' };
  }

  const queue = [];
  const seen = new Set();
  const pushCandidate = (name) => {
    const clean = String(name || '').trim();
    const key = normArtistKey(clean);
    if (!key || seen.has(key)) return;
    const existing = store.artists[key];
    if (existing && isCacheFresh(existing, now)) return;
    seen.add(key);
    queue.push(clean);
  };

  if (specialArtist && !isNoisyArtistName(specialArtist)) pushCandidate(specialArtist);
  const playlists = typeof stateApi?.getPlaylists === 'function' ? stateApi.getPlaylists() : null;
  for (const ar of rankTopArtists(songs, 50, { playlists })) {
    pushCandidate(ar);
  }

  const targets = queue.slice(0, remainingQuota);
  const preloaded = [];
  for (const name of targets) {
    const bio = await getArtistBio(name, { fetchFn, stateApi, timeoutMs, now, allowNetwork: true });
    const latestStore = readBioStore(stateApi);
    const prevDate = latestStore.lastPreloadDate;
    latestStore.lastPreloadDate = today;
    latestStore.dailyCount = (prevDate === today ? latestStore.dailyCount : 0) + 1;
    if (typeof stateApi?.setArtistBios === 'function') {
      stateApi.setArtistBios(latestStore);
    }
    preloaded.push({ name, hit: Boolean(bio), source: bio?.source || 'none' });
  }

  return { date: today, preloaded };
}

function listPreloadedArtists({ stateApi = state, now = Date.now() } = {}) {
  const store = readBioStore(stateApi);
  const list = [];
  for (const [key, entry] of Object.entries(store.artists)) {
    if (!entry || !entry.source || entry.source === 'none' || !entry.summary || !isCacheFresh(entry, now)) {
      continue;
    }
    const artistName = entry.name || key;
    if (!isValidCachedBio(artistName, entry)) continue;
    list.push(entry);
  }
  return list;
}

module.exports = {
  HIT_TTL_MS,
  MISS_TTL_MS,
  MAX_SUMMARY_CHARS,
  DAILY_PRELOAD_LIMIT,
  toSimplifiedZh,
  normArtistKey,
  normCompactEntity,
  isNoisyArtistName,
  isSpamTrackTitle,
  isEntityMatch,
  isValidCachedBio,
  isDisambiguationText,
  isSongOrAlbumLead,
  extractYears,
  hasMusicContext,
  queryWikipedia,
  rankTopArtists,
  getArtistBio,
  preloadDaily,
  listPreloadedArtists,
};
