/**
 * [INPUT]: 依赖 server/state.js (DATA_DIR / readJson / writeJsonAtomic)、server/artist-bio.js、server/netease.js 与开放 MusicBrainz API
 * [OUTPUT]: 提供 getMusicologyCard / getArtistMusicology / formatCardForPrompt / preloadCardsInBackground / buildBridgeConnectionHint 等结构化乐评资料卡能力
 * [POS]: 音乐史与乐评知识底座，整合四路免费/现成数据源（维基百科、网易云艺人长传、专辑文案+真实歌词、MusicBrainz 开放图谱），按 30 天命中/14 天未命中 TTL 与 LRU 上限 600 条原子持久化至 data/musicology-cards.json
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

const path = require('path');
const state = require('./state');
const artistBio = require('./artist-bio');
const netease = require('./netease');

const STORE_FILENAME = 'musicology-cards.json';
const HIT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MISS_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const MB_ERROR_COOLDOWN_MS = 10 * 60 * 1000;
const MAX_CACHE_ENTRIES = 600;

const DEFAULT_TIMEOUT_MS = 4500;
const MB_TIMEOUT_MS = 4000;
const MB_MIN_INTERVAL_MS = 1100;
const MB_USER_AGENT = 'ChrisFM/1.0 (https://github.com/Kkverse404/ChrisFM; private-personal-radio)';
const MAX_NETEASE_STORY_CHARS = 240;
const MAX_WIKI_EXCERPT_CHARS = 220;
const MAX_ALBUM_NOTE_CHARS = 180;
const MAX_LYRIC_SNIPPET_CHARS = 140;
const MAX_ALBUM_MEMO = 120;

const CREDIT_LINE_RE =
  /^(?:(?:作词|作曲|编曲|制作人?|监制|混音|母带|录音|录制|吉他|电吉他|木吉他|贝斯|鼓|键盘|钢琴|合成器|和声|伴唱|弦乐|管乐|大提琴|小提琴|出品|发行|统筹|企划|策划|宣传|文案|鸣谢|版权|词\s*[/／&]?\s*曲|词|曲|演唱|主唱|歌手|原唱|翻唱|人声|声乐|封面|视觉|OP|SP|Lyrics?\s*by|Written\s*by|Composed\s*by|Arranged\s*by|Produced\s*by|Mixed\s*by|Mastered\s*by|Recorded\s*by|Lyricist|Composer|Arranger|Producer|Mixing|Mastering|Vocals?|Guitar|Bass|Drums|Keyboards?)\s*[:：\-—]|(?:作词|作曲|编曲|制作人?|监制|混音|母带|录音|词\s*[/／]?\s*曲)\s+\S+(?:\s+\S+)?$)/i;
const BOILERPLATE_LYRIC_RE =
  /^(?:纯音乐|此歌曲为没有填词的纯音乐|请欣赏|本作品|未经许可|版权所有|QQ音乐|网易云音乐|Music\s*by|Instrumental)/i;
const LRC_STAMP_RE = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;

const PROMO_SPAM_RE =
  /(?:QQ群|微信公众?号|扫码关注|微博@|关注微博|淘宝|天猫|官方旗舰店|版权声明|未经授权|严禁转载|商业用途|商务合作)/i;

const STORY_SECTION_PRIORITY_RE =
  /乐队简介|乐队历程|成立|演艺经历|早年经历|音乐风格|艺术风格|人物评价|代表作品?|简介|履历|历程|成员|career|history|formation|biography|bio|style|story|band/i;

const GENERIC_LABELS_RE =
  /^(?:独立发行|自发行|未知|暂无|无|none|unknown|self[- ]?released?|independent|n\/a|various)$/i;

const GENERIC_TAGS_SET = new Set([
  'music',
  'pop',
  'rock',
  'chinese',
  'english',
  'japanese',
  'korean',
  'singer',
  'band',
  'artist',
  'male',
  'female',
  'seen live',
  'favorite',
  'favorites',
  '流行',
  '摇滚',
  '音乐',
  '华语',
  '欧美',
]);

const COUNTRY_ZH_MAP = {
  CN: '中国大陆',
  TW: '中国台湾',
  HK: '中国香港',
  JP: '日本',
  KR: '韩国',
  GB: '英国',
  UK: '英国',
  US: '美国',
  CA: '加拿大',
  AU: '澳大利亚',
  FR: '法国',
  DE: '德国',
  SE: '瑞典',
  NO: '挪威',
  IS: '冰岛',
  IE: '爱尔兰',
  IT: '意大利',
  ES: '西班牙',
  BR: '巴西',
  NZ: '新西兰',
};

// Global serialized MusicBrainz rate limiter (>= 1100ms between upstream calls)
let mbLastCallTs = 0;
let mbQueueTail = Promise.resolve();

// In-memory single-flight dedup & bounded album detail memo
const inFlightArtists = new Map();
const inFlightCards = new Map();
const albumDetailMemo = new Map();
const mbErrorCooldowns = new Map();

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resetMusicBrainzRateLimiterForTests() {
  mbLastCallTs = 0;
  mbQueueTail = Promise.resolve();
}

function clearRuntimeCachesForTests() {
  inFlightArtists.clear();
  inFlightCards.clear();
  albumDetailMemo.clear();
  mbErrorCooldowns.clear();
  resetMusicBrainzRateLimiterForTests();
}

function scheduleMusicBrainzSlot({
  minIntervalMs = MB_MIN_INTERVAL_MS,
  nowFn = Date.now,
  sleepFn = defaultSleep,
} = {}) {
  const interval = Math.max(0, Number(minIntervalMs) || 0);
  const slot = mbQueueTail.then(async () => {
    const cur = nowFn();
    const waitMs = mbLastCallTs > 0 ? Math.max(0, interval - (cur - mbLastCallTs)) : 0;
    if (waitMs > 0) {
      await sleepFn(waitMs);
    }
    mbLastCallTs = nowFn();
  });
  mbQueueTail = slot.catch(() => {});
  return slot;
}

function withTimeout(promiseFactory, timeoutMs = DEFAULT_TIMEOUT_MS, label = 'timeout') {
  const limit = Math.max(100, Number(timeoutMs) || DEFAULT_TIMEOUT_MS);
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(label);
      err.code = 'ETIMEDOUT';
      reject(err);
    }, limit);
  });
  let workPromise;
  try {
    workPromise = Promise.resolve().then(() => promiseFactory());
  } catch (err) {
    if (timer) clearTimeout(timer);
    return Promise.reject(err);
  }
  workPromise.catch(() => {});
  return Promise.race([workPromise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function extractPrimaryArtist(rawArtist) {
  const s = String(rawArtist || '').trim();
  if (!s) return '';
  return s
    .split(/\s*(?:\/|、|&|,|feat\.?|ft\.?)\s*/i)[0]
    .trim();
}

function normArtistKey(name) {
  return artistBio.normArtistKey(extractPrimaryArtist(name) || name);
}

function normEntity(name) {
  return artistBio.normCompactEntity(name);
}

function getStorePath(stateApi = state) {
  const dataDir = stateApi?.DATA_DIR || state.DATA_DIR;
  return path.join(dataDir, STORE_FILENAME);
}

function isValidCachedWiki(artistName, rec) {
  if (!rec || typeof rec !== 'object') return false;
  const wikiBio = String(rec.wikiBio || '').trim();
  const wikiTitle = String(rec.wikiTitle || '').trim();
  if (!wikiBio) return false;
  if (typeof artistBio.isDisambiguationText === 'function' && artistBio.isDisambiguationText(`${wikiTitle}\n${wikiBio}`)) {
    return false;
  }
  if (typeof artistBio.isValidCachedBio === 'function') {
    return artistBio.isValidCachedBio(artistName, {
      title: wikiTitle,
      summary: wikiBio,
      source: rec.wikiSource || 'zhwiki',
    });
  }
  return true;
}

function sanitizeArtistRecord(artistKey, rec) {
  if (!rec || typeof rec !== 'object') return rec;
  if (!rec.wikiBio && !rec.wikiTitle) return rec;
  const targetName = String(rec.artist || artistKey || '').trim();
  if (isValidCachedWiki(targetName, rec)) return rec;
  const filteredSources = Array.isArray(rec.sources)
    ? rec.sources.filter((s) => s !== 'zhwiki' && s !== 'enwiki')
    : [];
  return {
    ...rec,
    wikiBio: '',
    wikiTitle: '',
    wikiSource: '',
    sources: filteredSources,
    fetchedAt: 0,
  };
}

function readStore(stateApi = state) {
  const storePath = getStorePath(stateApi);
  const reader = typeof stateApi?.readJson === 'function' ? stateApi.readJson : state.readJson;
  const raw = reader(storePath, null);
  if (raw && typeof raw === 'object') {
    const cleanArtists = {};
    if (raw.artists && typeof raw.artists === 'object') {
      for (const [k, rec] of Object.entries(raw.artists)) {
        cleanArtists[k] = sanitizeArtistRecord(k, rec);
      }
    }
    return {
      version: 1,
      artists: cleanArtists,
      tracks: raw.tracks && typeof raw.tracks === 'object' ? { ...raw.tracks } : {},
    };
  }
  return { version: 1, artists: {}, tracks: {} };
}

function pruneStoreLru(store, maxEntries = MAX_CACHE_ENTRIES) {
  const cap = Math.max(2, Math.floor(Number(maxEntries) || MAX_CACHE_ENTRIES));
  const artistKeys = Object.keys(store.artists);
  const trackKeys = Object.keys(store.tracks);
  const total = artistKeys.length + trackKeys.length;
  if (total <= cap) return store;

  const combined = [];
  for (const k of trackKeys) {
    const rec = store.tracks[k];
    combined.push({
      bucket: 'tracks',
      key: k,
      ts: Number(rec?.lastUsedAt || rec?.fetchedAt || 0),
      // Prefer evicting tracks before artists on equal timestamps so shared artist knowledge stays warm
      tieRank: 0,
    });
  }
  for (const k of artistKeys) {
    const rec = store.artists[k];
    combined.push({
      bucket: 'artists',
      key: k,
      ts: Number(rec?.lastUsedAt || rec?.fetchedAt || 0),
      tieRank: 1,
    });
  }

  combined.sort((a, b) => (a.ts !== b.ts ? a.ts - b.ts : a.tieRank - b.tieRank));
  let toRemove = total - cap;
  for (const victim of combined) {
    if (toRemove <= 0) break;
    delete store[victim.bucket][victim.key];
    toRemove -= 1;
  }
  return store;
}

function writeStore(store, stateApi = state, maxEntries = MAX_CACHE_ENTRIES) {
  pruneStoreLru(store, maxEntries);
  const storePath = getStorePath(stateApi);
  const writer =
    typeof stateApi?.writeJsonAtomic === 'function' ? stateApi.writeJsonAtomic : state.writeJsonAtomic;
  try {
    writer(storePath, store);
  } catch {
    // Non-fatal persistence failure; keep runtime non-throwing
  }
}

function isFreshEntry(entry, now, { isMiss = false } = {}) {
  if (!entry || !entry.fetchedAt) return false;
  const age = now - Number(entry.fetchedAt);
  const ttl = isMiss ? MISS_TTL_MS : HIT_TTL_MS;
  return age >= 0 && age < ttl;
}

function parseYearFromTimestamp(ts) {
  if (ts === null || ts === undefined || ts === '') return null;
  const n = Number(ts);
  if (!Number.isFinite(n) || n === 0) return null;
  // Support valid negative pre-1970 timestamps back to 1900-01-01 (-2208988800000)
  if (n < -2208988800000 || n > 4102444800000) return null;
  const year = new Date(n).getUTCFullYear();
  const maxYear = new Date().getFullYear() + 1;
  return year >= 1900 && year <= maxYear ? year : null;
}

function parseYearFromString(val) {
  if (val === null || val === undefined) return null;
  const m = String(val).match(/\b(19\d{2}|20\d{2})\b/);
  if (!m) return null;
  const y = Number(m[1]);
  const maxYear = new Date().getFullYear() + 1;
  return y >= 1900 && y <= maxYear ? y : null;
}

function toDecadeLabel(year, isEn = false) {
  const y = Number(year);
  if (!Number.isFinite(y) || y < 1900 || y > 2100) return '';
  const decade = Math.floor(y / 10) * 10;
  if (isEn) return `${decade}s`;
  if (decade >= 1900 && decade < 2000) return `${String(decade).slice(2)}年代`;
  return `${decade}年代`;
}

function cleanTextBlock(raw) {
  return String(raw || '')
    .replace(/\r\n/g, '\n')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

function trimConcise(text, maxChars) {
  const clean = cleanTextBlock(text).replace(/\n+/g, ' ');
  if (!clean) return '';
  const chars = Array.from(clean);
  if (chars.length <= maxChars) return clean;

  const sliced = chars.slice(0, maxChars).join('');
  // Prefer ending cleanly at terminal punctuation near the back half
  const minCut = Math.floor(maxChars * 0.55);
  let bestCut = -1;
  for (let i = sliced.length - 1; i >= minCut; i -= 1) {
    if (/[。！？.!?；;]/.test(sliced[i])) {
      bestCut = i + 1;
      break;
    }
  }
  if (bestCut > 0) {
    return sliced.slice(0, bestCut).trim();
  }
  const softCut = Array.from(clean).slice(0, Math.max(1, maxChars - 1)).join('').trim();
  return `${softCut}…`;
}

function extractNeteaseArtistStory(descObj, maxChars = MAX_NETEASE_STORY_CHARS) {
  if (!descObj || typeof descObj !== 'object') return '';
  const brief = cleanTextBlock(descObj.briefDesc || '');
  const intros = Array.isArray(descObj.introduction) ? descObj.introduction : [];

  const prioritizedIntros = intros
    .filter((item) => item && String(item.txt || '').trim())
    .sort((a, b) => {
      const aMatch = STORY_SECTION_PRIORITY_RE.test(String(a.ti || '')) ? 1 : 0;
      const bMatch = STORY_SECTION_PRIORITY_RE.test(String(b.ti || '')) ? 1 : 0;
      return bMatch - aMatch;
    });

  const chunks = [];
  if (brief && !PROMO_SPAM_RE.test(brief)) {
    chunks.push(brief);
  }
  for (const sec of prioritizedIntros) {
    const body = cleanTextBlock(sec.txt)
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !PROMO_SPAM_RE.test(line))
      .join(' ');
    if (!body) continue;
    // Skip duplicate text already covered in briefDesc
    if (chunks.length && chunks[0].includes(body.slice(0, 32))) continue;
    chunks.push(body);
    if (chunks.join(' ').length >= maxChars) break;
  }

  if (!chunks.length) return '';
  return trimConcise(chunks.join(' '), maxChars);
}

function extractAlbumLinerNote(description, maxChars = MAX_ALBUM_NOTE_CHARS) {
  const clean = cleanTextBlock(description);
  if (!clean) return '';
  const lines = clean
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !PROMO_SPAM_RE.test(l) && !CREDIT_LINE_RE.test(l));
  if (!lines.length) return '';
  return trimConcise(lines.join(' '), maxChars);
}

function extractEvocativeLyricLines(rawSnippet, { maxLines = 2, maxChars = MAX_LYRIC_SNIPPET_CHARS } = {}) {
  const raw = String(rawSnippet || '').trim();
  if (!raw) return { lyricLines: [], lyricSnippet: '' };

  const candidates = raw
    .split(/\s*\/\s*|\r?\n+/)
    .map((part) =>
      String(part || '')
        .replace(LRC_STAMP_RE, '')
        .replace(/\s+/g, ' ')
        .trim()
    )
    .filter(Boolean);

  const kept = [];
  const seen = new Set();
  for (const line of candidates) {
    if (CREDIT_LINE_RE.test(line)) continue;
    if (BOILERPLATE_LYRIC_RE.test(line)) continue;
    // Reject "Title - Artist" header lines or lines with credit colons
    if (/^[^：:]{1,12}\s*[:：]\s*\S+$/.test(line) && /词|曲|编|混|制|录|唱|演|器|音|合|监|出|发/.test(line.split(/[:：]/)[0])) {
      continue;
    }
    // Strip punctuation to verify line has real lyrical substance
    const core = line.replace(/[\s.,!?;:'"“”‘’()（）【】[\]—\-…，。！？、；：·~♪♫]+/g, '');
    if (core.length < 4) continue;
    if (/^(?:o+h+|a+h+|y+e+a+h+|l+a+|n+a+|d+a+|m+m+|h+m+|u+h+|w+o+a+h+)+$/i.test(core)) continue;
    const key = core.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(line);
    if (kept.length >= maxLines) break;
  }

  if (!kept.length) return { lyricLines: [], lyricSnippet: '' };
  const joined = kept.join(' / ');
  const lyricSnippet = Array.from(joined).length > maxChars ? trimConcise(joined, maxChars) : joined;
  return { lyricLines: kept, lyricSnippet };
}

function isMusicBrainzArtistMatch(queryName, mbArtist) {
  if (!mbArtist || typeof mbArtist !== 'object') return false;
  const score = mbArtist.score !== undefined ? Number(mbArtist.score) : 100;
  if (Number.isFinite(score) && score < 70) return false;

  const qCompact = normEntity(queryName);
  if (qCompact.length < 2) return false;

  const candidateNames = [mbArtist.name, mbArtist['sort-name']];
  if (Array.isArray(mbArtist.aliases)) {
    for (const al of mbArtist.aliases) {
      if (al && typeof al === 'object' && al.name) candidateNames.push(al.name);
      else if (typeof al === 'string') candidateNames.push(al);
    }
  }

  for (const name of candidateNames) {
    const cCompact = normEntity(name);
    if (!cCompact) continue;
    if (cCompact === qCompact) return true;
    if (cCompact.length >= 2 && (cCompact.includes(qCompact) || qCompact.includes(cCompact))) {
      // Avoid matching tiny 2-char substring inside a very long unrelated name
      const ratio = Math.min(cCompact.length, qCompact.length) / Math.max(cCompact.length, qCompact.length);
      if (ratio >= 0.45) return true;
    }
  }
  return false;
}

function parseMusicBrainzArtist(mbArtist) {
  if (!mbArtist || typeof mbArtist !== 'object') return null;
  const area = String(mbArtist.area?.name || '').trim();
  const beginArea = String(mbArtist['begin-area']?.name || '').trim();
  const country = String(mbArtist.country || '').trim().toUpperCase();
  const origin = beginArea || area || country || '';
  const beginYear = parseYearFromString(mbArtist['life-span']?.begin);
  const endYear = parseYearFromString(mbArtist['life-span']?.end);
  const type = String(mbArtist.type || '').trim();
  const disambiguation = String(mbArtist.disambiguation || '').trim();

  const rawTags = Array.isArray(mbArtist.tags) ? mbArtist.tags : [];
  const tags = rawTags
    .slice()
    .sort((a, b) => (Number(b?.count) || 0) - (Number(a?.count) || 0))
    .map((t) => String(typeof t === 'string' ? t : t?.name || '').trim())
    .filter(Boolean)
    .slice(0, 6);

  const labelSet = new Set();
  const relatedSet = new Set();

  const pushLabel = (name) => {
    const clean = String(name || '').trim();
    if (clean && !GENERIC_LABELS_RE.test(clean)) labelSet.add(clean);
  };
  const pushRelated = (name) => {
    const clean = String(name || '').trim();
    if (clean && normEntity(clean) !== normEntity(mbArtist.name)) relatedSet.add(clean);
  };

  for (const lbl of Array.isArray(mbArtist.labels) ? mbArtist.labels : []) {
    pushLabel(typeof lbl === 'string' ? lbl : lbl?.name || lbl?.label?.name);
  }
  for (const li of Array.isArray(mbArtist['label-info']) ? mbArtist['label-info'] : []) {
    pushLabel(li?.label?.name || li?.name);
  }
  for (const relAr of Array.isArray(mbArtist.relatedArtists) ? mbArtist.relatedArtists : []) {
    pushRelated(typeof relAr === 'string' ? relAr : relAr?.name);
  }
  for (const relAr of Array.isArray(mbArtist['related-artists']) ? mbArtist['related-artists'] : []) {
    pushRelated(typeof relAr === 'string' ? relAr : relAr?.name);
  }
  for (const rel of Array.isArray(mbArtist.relations) ? mbArtist.relations : []) {
    if (!rel || typeof rel !== 'object') continue;
    if (rel.artist?.name) pushRelated(rel.artist.name);
    if (rel.label?.name) pushLabel(rel.label.name);
  }

  return {
    mbid: String(mbArtist.id || '').trim(),
    mbName: String(mbArtist.name || '').trim(),
    origin,
    area,
    beginArea,
    country,
    beginYear,
    endYear,
    type,
    disambiguation,
    tags,
    labels: Array.from(labelSet).slice(0, 6),
    relatedArtists: Array.from(relatedSet).slice(0, 8),
  };
}

async function fetchMusicBrainzArtist(
  artistName,
  {
    fetchFn = globalThis.fetch,
    timeoutMs = MB_TIMEOUT_MS,
    minIntervalMs = MB_MIN_INTERVAL_MS,
    nowFn = Date.now,
    sleepFn = defaultSleep,
    fetchRelations = false,
  } = {}
) {
  if (typeof fetchFn !== 'function') return { status: 'error', data: null };
  const cleanName = String(artistName || '').trim();
  if (!cleanName || artistBio.isNoisyArtistName(cleanName)) {
    return { status: 'miss', data: null };
  }

  const runRequest = async (url) => {
    await scheduleMusicBrainzSlot({ minIntervalMs, nowFn, sleepFn });
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    try {
      const res = await withTimeout(
        () =>
          fetchFn(url, {
            headers: {
              'User-Agent': MB_USER_AGENT,
              Accept: 'application/json',
            },
            ...(controller ? { signal: controller.signal } : {}),
          }),
        timeoutMs,
        'musicbrainz_timeout'
      );
      if (!res) return { ok: false, status: 0, json: null };
      if (!res.ok) return { ok: false, status: Number(res.status) || 500, json: null };
      const json = await withTimeout(() => res.json(), Math.max(500, Math.floor(timeoutMs / 2)), 'musicbrainz_json_timeout');
      return { ok: true, status: Number(res.status) || 200, json };
    } catch {
      if (controller) {
        try {
          controller.abort();
        } catch {
          // ignore abort errors
        }
      }
      return { ok: false, status: 0, json: null };
    }
  };

  const escaped = cleanName.replace(/["\\]/g, ' ').trim();
  const searchUrl = `https://musicbrainz.org/ws/2/artist?query=${encodeURIComponent(`artist:"${escaped}"`)}&limit=5&fmt=json`;
  const searchRes = await runRequest(searchUrl);
  if (!searchRes.ok || !searchRes.json || typeof searchRes.json !== 'object') {
    return { status: 'error', data: null };
  }

  const list = Array.isArray(searchRes.json.artists) ? searchRes.json.artists : [];
  const matched = list.find((item) => isMusicBrainzArtistMatch(cleanName, item));
  if (!matched) {
    return { status: 'miss', data: null };
  }

  let parsed = parseMusicBrainzArtist(matched);
  if (
    fetchRelations &&
    parsed?.mbid &&
    !parsed.relatedArtists.length &&
    !parsed.labels.length
  ) {
    const relUrl = `https://musicbrainz.org/ws/2/artist/${encodeURIComponent(parsed.mbid)}?inc=artist-rels+label-rels+tags&fmt=json`;
    const relRes = await runRequest(relUrl);
    if (relRes.ok && relRes.json && typeof relRes.json === 'object') {
      const enriched = parseMusicBrainzArtist({ ...matched, ...relRes.json });
      if (enriched) {
        parsed = {
          ...parsed,
          tags: dedupeStrings([...parsed.tags, ...enriched.tags], 6),
          labels: dedupeStrings([...parsed.labels, ...enriched.labels], 6),
          relatedArtists: dedupeStrings([...parsed.relatedArtists, ...enriched.relatedArtists], 8),
        };
      }
    }
  }

  return { status: 'hit', data: parsed };
}

function dedupeStrings(items, limit = 10) {
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(items) ? items : []) {
    const clean = String(item || '').trim();
    if (!clean) continue;
    const key = normEntity(clean) || clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= limit) break;
  }
  return out;
}

function mergeYears(...lists) {
  const curYear = new Date().getFullYear() + 1;
  const set = new Set();
  for (const list of lists) {
    for (const val of Array.isArray(list) ? list : [list]) {
      const y = Number(val);
      if (Number.isFinite(y) && y >= 1900 && y <= curYear) {
        set.add(Math.floor(y));
      }
    }
  }
  return Array.from(set).sort((a, b) => a - b);
}

function makeEmptyArtistMusicology(artistName, artistId = null, { degraded = false } = {}) {
  const primary = extractPrimaryArtist(artistName) || String(artistName || '').trim();
  return {
    artist: primary,
    artistId: Number(artistId) > 0 ? Number(artistId) : null,
    artistKey: normArtistKey(primary),
    wikiBio: '',
    wikiTitle: '',
    wikiSource: '',
    neteaseStory: '',
    origin: '',
    area: '',
    beginArea: '',
    country: '',
    beginYear: null,
    endYear: null,
    type: '',
    disambiguation: '',
    tags: [],
    labels: [],
    relatedArtists: [],
    years: [],
    sources: [],
    mbStatus: 'skipped',
    mbFetchedAt: 0,
    fetchedAt: 0,
    lastUsedAt: 0,
    degraded,
  };
}

function isArtistCacheFresh(entry, now) {
  if (!entry || !entry.fetchedAt) return false;
  const hasRealContent = Boolean(
    entry.wikiBio ||
      entry.neteaseStory ||
      entry.origin ||
      entry.beginYear ||
      (Array.isArray(entry.tags) && entry.tags.length) ||
      (Array.isArray(entry.labels) && entry.labels.length) ||
      (Array.isArray(entry.relatedArtists) && entry.relatedArtists.length)
  );
  return isFreshEntry(entry, now, { isMiss: !hasRealContent });
}

function isMbSubCacheFresh(entry, now) {
  if (!entry || !entry.mbFetchedAt) return false;
  const age = now - Number(entry.mbFetchedAt);
  if (age < 0) return false;
  if (entry.mbStatus === 'error') {
    return age < MB_ERROR_COOLDOWN_MS;
  }
  if (entry.mbStatus !== 'hit' && entry.mbStatus !== 'miss') return false;
  const ttl = entry.mbStatus === 'miss' ? MISS_TTL_MS : HIT_TTL_MS;
  return age < ttl;
}

async function getArtistMusicology(artistName, artistId = null, opts = {}) {
  let resolvedArtistId = artistId;
  let resolvedOpts = opts;
  if (artistId && typeof artistId === 'object') {
    resolvedOpts = artistId;
    resolvedArtistId = artistId.artistId ?? null;
  }
  const {
    neteaseApi = netease,
    artistBioApi = artistBio,
    fetchFn = globalThis.fetch,
    stateApi = state,
    allowNetwork = true,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    mbTimeoutMs = MB_TIMEOUT_MS,
    mbMinIntervalMs = MB_MIN_INTERVAL_MS,
    mbSleepFn = defaultSleep,
    mbNowFn = Date.now,
    fetchRelations = false,
    now = Date.now(),
    force = false,
    maxCacheEntries = MAX_CACHE_ENTRIES,
  } = resolvedOpts || {};

  const primary = extractPrimaryArtist(artistName);
  const key = normArtistKey(primary);
  if (!key) return null;

  const numArtistId = Number(resolvedArtistId) > 0 ? Number(resolvedArtistId) : null;

  // Guard noisy/spam artist names without hitting upstream networks
  if (artistBio.isNoisyArtistName(primary)) {
    return makeEmptyArtistMusicology(primary, numArtistId, { degraded: false });
  }

  const store = readStore(stateApi);
  const cached = store.artists[key];

  // Check if cached artist record is fresh (and if we now have an artistId that wasn't fetched before, allow augmenting when allowNetwork is true)
  const needsNeteaseBackfill = Boolean(
    allowNetwork &&
      numArtistId &&
      cached &&
      !cached.neteaseStory &&
      !cached.artistId &&
      typeof neteaseApi?.getArtistDesc === 'function'
  );
  const mbCooldownKey = `${getStorePath(stateApi)}::${key}`;
  const mbErrorTs = mbErrorCooldowns.get(mbCooldownKey);
  const mbInErrorCooldown =
    !force &&
    Number.isFinite(mbErrorTs) &&
    now >= mbErrorTs &&
    now - mbErrorTs < MB_ERROR_COOLDOWN_MS;
  const mbFresh = (cached ? isMbSubCacheFresh(cached, now) : false) || mbInErrorCooldown;

  if (cached && !force && isArtistCacheFresh(cached, now) && !needsNeteaseBackfill && (mbFresh || !allowNetwork)) {
    const touched = { ...cached, lastUsedAt: now };
    store.artists[key] = touched;
    writeStore(store, stateApi, maxCacheEntries);
    return touched;
  }

  if (!allowNetwork) {
    return cached || makeEmptyArtistMusicology(primary, numArtistId, { degraded: false });
  }

  const flightKey = `${getStorePath(stateApi)}::${key}::${numArtistId || 0}`;
  if (!force && inFlightArtists.has(flightKey)) {
    return inFlightArtists.get(flightKey);
  }

  const work = (async () => {
    try {
      // Fetch Sources 1 (Wikipedia), 2 (NetEase Artist Desc), and 4 (MusicBrainz) concurrently
      const wikiPromise =
        typeof artistBioApi?.getArtistBio === 'function'
          ? withTimeout(
              () =>
                artistBioApi.getArtistBio(primary, {
                  fetchFn,
                  stateApi,
                  timeoutMs,
                  now,
                  allowNetwork: true,
                }),
              timeoutMs + 300,
              'wiki_timeout'
            ).catch(() => null)
          : Promise.resolve(null);

      const neteaseDescPromise =
        numArtistId && typeof neteaseApi?.getArtistDesc === 'function'
          ? withTimeout(() => neteaseApi.getArtistDesc(numArtistId), Math.min(timeoutMs, 4000), 'netease_desc_timeout').catch(
              () => null
            )
          : Promise.resolve(null);

      const mbSubCached = !force && cached && isMbSubCacheFresh(cached, now);
      const mbPromise =
        mbSubCached || mbInErrorCooldown
          ? Promise.resolve({
              status: mbSubCached ? cached.mbStatus : 'error',
              data:
                mbSubCached && cached.mbStatus === 'hit'
                  ? {
                      origin: cached.origin || '',
                      area: cached.area || '',
                      beginArea: cached.beginArea || '',
                      country: cached.country || '',
                      beginYear: cached.beginYear ?? null,
                      endYear: cached.endYear ?? null,
                      type: cached.type || '',
                      disambiguation: cached.disambiguation || '',
                      tags: Array.isArray(cached.tags) ? cached.tags : [],
                      labels: Array.isArray(cached.labels) ? cached.labels : [],
                      relatedArtists: Array.isArray(cached.relatedArtists) ? cached.relatedArtists : [],
                    }
                  : null,
              fromCache: true,
            })
          : fetchMusicBrainzArtist(primary, {
              fetchFn,
              timeoutMs: mbTimeoutMs,
              minIntervalMs: mbMinIntervalMs,
              nowFn: mbNowFn,
              sleepFn: mbSleepFn,
              fetchRelations,
            })
              .catch(() => ({ status: 'error', data: null }))
              .then((res) => {
                if (res?.status === 'error') {
                  mbErrorCooldowns.set(mbCooldownKey, now);
                } else if (res?.status === 'hit' || res?.status === 'miss') {
                  mbErrorCooldowns.delete(mbCooldownKey);
                }
                return res;
              });

      const [wikiRes, descRes, mbRes] = await Promise.all([wikiPromise, neteaseDescPromise, mbPromise]);

      const cachedWikiValid = isValidCachedWiki(primary, cached);
      const wikiBio = wikiRes?.summary
        ? trimConcise(wikiRes.summary, MAX_WIKI_EXCERPT_CHARS)
        : cachedWikiValid
          ? cached?.wikiBio || ''
          : '';
      const wikiTitle = wikiRes?.title || (cachedWikiValid ? cached?.wikiTitle || '' : '');
      const wikiSource = wikiRes?.source || (cachedWikiValid ? cached?.wikiSource || '' : '');
      const neteaseStory = extractNeteaseArtistStory(descRes, MAX_NETEASE_STORY_CHARS) || cached?.neteaseStory || '';

      const mbData = mbRes?.data || null;
      const mbStatus = mbRes?.status || 'error';

      const origin = mbData?.origin || cached?.origin || '';
      const area = mbData?.area || cached?.area || '';
      const beginArea = mbData?.beginArea || cached?.beginArea || '';
      const country = mbData?.country || cached?.country || '';
      const beginYear = mbData?.beginYear ?? cached?.beginYear ?? null;
      const endYear = mbData?.endYear ?? cached?.endYear ?? null;
      const type = mbData?.type || cached?.type || '';
      const disambiguation = mbData?.disambiguation || cached?.disambiguation || '';
      const tags = dedupeStrings([...(mbData?.tags || []), ...(cached?.tags || [])], 8);
      const labels = dedupeStrings([...(mbData?.labels || []), ...(cached?.labels || [])], 8);
      const relatedArtists = dedupeStrings([...(mbData?.relatedArtists || []), ...(cached?.relatedArtists || [])], 10);

      const years = mergeYears(
        wikiRes?.years || [],
        artistBio.extractYears(neteaseStory),
        beginYear,
        endYear,
        cached?.years || []
      );

      const sources = dedupeStrings([
        ...(wikiSource ? [wikiSource] : []),
        ...(neteaseStory ? ['netease_artist'] : []),
        ...(mbStatus === 'hit' ? ['musicbrainz'] : []),
      ]);

      const hasAnyData = sources.length > 0;
      const allTransientFailed = !hasAnyData && mbStatus === 'error' && !wikiRes && !descRes;

      const record = {
        artist: primary,
        artistId: numArtistId || cached?.artistId || null,
        artistKey: key,
        wikiBio,
        wikiTitle,
        wikiSource,
        neteaseStory,
        origin,
        area,
        beginArea,
        country,
        beginYear,
        endYear,
        type,
        disambiguation,
        tags,
        labels,
        relatedArtists,
        years,
        sources,
        mbStatus: mbStatus === 'hit' || mbStatus === 'miss' ? mbStatus : 'error',
        mbFetchedAt: mbRes?.fromCache ? cached?.mbFetchedAt || now : now,
        fetchedAt: now,
        lastUsedAt: now,
        degraded: allTransientFailed,
      };

      // Do not poison the 14-day miss cache if every upstream call failed transiently
      if (!allTransientFailed) {
        const latestStore = readStore(stateApi);
        latestStore.artists[key] = record;
        writeStore(latestStore, stateApi, maxCacheEntries);
      }

      return record;
    } catch {
      return cached || makeEmptyArtistMusicology(primary, numArtistId, { degraded: true });
    }
  })();

  inFlightArtists.set(flightKey, work);
  try {
    return await work;
  } finally {
    inFlightArtists.delete(flightKey);
  }
}

async function fetchAlbumCached(albumId, neteaseApi, timeoutMs) {
  if (!albumId || typeof neteaseApi?.getAlbum !== 'function') return null;
  const key = String(albumId);
  if (albumDetailMemo.has(key)) {
    const val = albumDetailMemo.get(key);
    albumDetailMemo.delete(key);
    albumDetailMemo.set(key, val);
    return val;
  }
  const detail = await withTimeout(
    () => neteaseApi.getAlbum(albumId),
    Math.min(timeoutMs, 4000),
    'netease_album_timeout'
  ).catch(() => null);
  if (detail && typeof detail === 'object') {
    albumDetailMemo.set(key, detail);
    while (albumDetailMemo.size > MAX_ALBUM_MEMO) {
      const oldest = albumDetailMemo.keys().next().value;
      if (oldest === undefined) break;
      albumDetailMemo.delete(oldest);
    }
  }
  return detail;
}

function makeTrackKey(track) {
  if (!track || typeof track !== 'object') return '';
  if (track.id !== undefined && track.id !== null && String(track.id).trim()) {
    return `id:${String(track.id).trim()}`;
  }
  const artist = normEntity(extractPrimaryArtist(track.artist || ''));
  const name = normEntity(track.name || '');
  if (!artist && !name) return '';
  return `name:${artist}::${name}`;
}

function resolveTrackArtistId(track) {
  if (!track || typeof track !== 'object') return null;
  if (Number(track.artistId) > 0) return Number(track.artistId);
  if (Array.isArray(track.artistIds) && Number(track.artistIds[0]) > 0) return Number(track.artistIds[0]);
  if (Array.isArray(track.ar) && Number(track.ar[0]?.id) > 0) return Number(track.ar[0].id);
  if (Array.isArray(track.artists) && Number(track.artists[0]?.id) > 0) return Number(track.artists[0].id);
  return null;
}

function resolveTrackAlbumId(track) {
  if (!track || typeof track !== 'object') return null;
  if (Number(track.albumId) > 0) return Number(track.albumId);
  if (Number(track.al?.id) > 0) return Number(track.al.id);
  if (Number(track.album?.id) > 0) return Number(track.album.id);
  return null;
}

function composeMusicologyCard(track, artistInfo, trackInfo, trackTag = null, now = Date.now()) {
  const primaryArtist = extractPrimaryArtist(track.artist || artistInfo?.artist || '');
  const albumName =
    typeof track.album === 'string'
      ? track.album
      : String(track.album?.name || track.al?.name || trackInfo?.album || '').trim();
  const trackYear =
    parseYearFromString(track.year) ||
    parseYearFromTimestamp(track.publishTime ?? track.al?.publishTime) ||
    trackInfo?.albumYear ||
    null;

  const tagGenres = Array.isArray(trackTag?.genres)
    ? trackTag.genres
    : Array.isArray(track.genres)
      ? track.genres
      : [];
  const tagSimi = Array.isArray(trackTag?.simiArtists)
    ? trackTag.simiArtists
    : Array.isArray(track.simiArtists)
      ? track.simiArtists
      : [];

  const labels = dedupeStrings(
    [
      ...(artistInfo?.labels || []),
      ...(trackInfo?.albumCompany && !GENERIC_LABELS_RE.test(trackInfo.albumCompany) ? [trackInfo.albumCompany] : []),
    ],
    8
  );
  const relatedArtists = dedupeStrings([...(artistInfo?.relatedArtists || []), ...tagSimi], 10);
  const tags = dedupeStrings([...(artistInfo?.tags || []), ...tagGenres], 8);
  const years = mergeYears(trackYear, artistInfo?.years || []);
  const eraYear = trackYear || artistInfo?.beginYear || years[0] || null;

  const sources = dedupeStrings([
    ...(artistInfo?.sources || []),
    ...(trackInfo?.albumNote ? ['netease_album'] : []),
    ...(trackInfo?.lyricSnippet ? ['netease_lyric'] : []),
  ]);

  const neteaseStory = artistInfo?.neteaseStory || cleanTextBlock(trackTag?.artistBrief || '') || '';

  return {
    trackId: track.id ?? null,
    name: String(track.name || '').trim(),
    artist: primaryArtist,
    allArtists: String(track.artist || primaryArtist).trim(),
    artistId: resolveTrackArtistId(track) || artistInfo?.artistId || null,
    album: albumName,
    albumId: resolveTrackAlbumId(track) || trackInfo?.albumId || null,
    year: trackYear,
    era: eraYear ? toDecadeLabel(eraYear, true) : '',
    origin: artistInfo?.origin || '',
    area: artistInfo?.area || '',
    beginArea: artistInfo?.beginArea || '',
    country: artistInfo?.country || '',
    beginYear: artistInfo?.beginYear ?? null,
    endYear: artistInfo?.endYear ?? null,
    artistType: artistInfo?.type || '',
    disambiguation: artistInfo?.disambiguation || '',
    wikiBio: artistInfo?.wikiBio || '',
    wikiSource: artistInfo?.wikiSource || '',
    neteaseStory,
    albumNote: trackInfo?.albumNote || '',
    albumCompany: trackInfo?.albumCompany || '',
    lyricLines: Array.isArray(trackInfo?.lyricLines) ? trackInfo.lyricLines.slice() : [],
    lyricSnippet: trackInfo?.lyricSnippet || '',
    tags,
    labels,
    relatedArtists,
    years,
    sources,
    degraded: Boolean(artistInfo?.degraded && !trackInfo?.albumNote && !trackInfo?.lyricSnippet),
    fetchedAt: Math.max(Number(artistInfo?.fetchedAt) || 0, Number(trackInfo?.fetchedAt) || 0) || now,
  };
}

async function getMusicologyCard(track, opts = {}) {
  if (!track || typeof track !== 'object') return null;
  const trackKey = makeTrackKey(track);
  const primaryArtist = extractPrimaryArtist(track.artist || '');
  if (!trackKey && !primaryArtist) return null;

  const {
    neteaseApi = netease,
    artistBioApi = artistBio,
    fetchFn = globalThis.fetch,
    stateApi = state,
    allowNetwork = true,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    mbTimeoutMs = MB_TIMEOUT_MS,
    mbMinIntervalMs = MB_MIN_INTERVAL_MS,
    mbSleepFn = defaultSleep,
    mbNowFn = Date.now,
    fetchRelations = false,
    now = Date.now(),
    force = false,
    trackTag = null,
    maxCacheEntries = MAX_CACHE_ENTRIES,
  } = opts || {};

  const flightKey = `${getStorePath(stateApi)}::${trackKey}`;
  if (allowNetwork && !force && inFlightCards.has(flightKey)) {
    return inFlightCards.get(flightKey);
  }

  const work = (async () => {
    try {
      const artistId = resolveTrackArtistId(track);
      const albumId = resolveTrackAlbumId(track);
      const trackId = track.id ?? null;

      // Check cached track-level record
      const store = readStore(stateApi);
      const cachedTrack = trackKey ? store.tracks[trackKey] : null;
      const trackHasData = Boolean(cachedTrack && (cachedTrack.albumNote || cachedTrack.lyricSnippet || cachedTrack.albumCompany));
      const trackCacheFresh = Boolean(
        cachedTrack && !force && isFreshEntry(cachedTrack, now, { isMiss: !trackHasData })
      );

      // Run artist musicology & track-level (album + lyric) concurrently
      const artistPromise = primaryArtist
        ? getArtistMusicology(primaryArtist, artistId, {
            neteaseApi,
            artistBioApi,
            fetchFn,
            stateApi,
            allowNetwork,
            timeoutMs,
            mbTimeoutMs,
            mbMinIntervalMs,
            mbSleepFn,
            mbNowFn,
            fetchRelations,
            now,
            force,
            maxCacheEntries,
          }).catch(() => makeEmptyArtistMusicology(primaryArtist, artistId, { degraded: true }))
        : Promise.resolve(makeEmptyArtistMusicology('', null));

      const trackPromise = (async () => {
        if (trackCacheFresh) {
          const touched = { ...cachedTrack, lastUsedAt: now };
          const latest = readStore(stateApi);
          if (trackKey) {
            latest.tracks[trackKey] = touched;
            writeStore(latest, stateApi, maxCacheEntries);
          }
          return touched;
        }
        if (!allowNetwork) {
          return (
            cachedTrack || {
              trackId,
              albumId,
              albumNote: '',
              albumCompany: '',
              albumYear: null,
              lyricLines: [],
              lyricSnippet: '',
              fetchedAt: 0,
              lastUsedAt: 0,
            }
          );
        }

        let albumFailed = false;
        let lyricFailed = false;

        const albumFetchPromise =
          albumId && typeof neteaseApi?.getAlbum === 'function'
            ? fetchAlbumCached(albumId, neteaseApi, timeoutMs).then((res) => {
                if (res === null) albumFailed = true;
                return res;
              })
            : Promise.resolve(undefined);

        const lyricFetchPromise =
          trackId !== null && trackId !== undefined && typeof neteaseApi?.getLyricSnippet === 'function'
            ? withTimeout(
                () => neteaseApi.getLyricSnippet(trackId, MAX_LYRIC_SNIPPET_CHARS),
                Math.min(timeoutMs, 4000),
                'netease_lyric_timeout'
              ).catch(() => {
                lyricFailed = true;
                return null;
              })
            : Promise.resolve(undefined);

        const [albumDetail, rawLyric] = await Promise.all([albumFetchPromise, lyricFetchPromise]);

        const albumObj = albumDetail?.album || {};
        const albumNote = extractAlbumLinerNote(albumObj.description || '', MAX_ALBUM_NOTE_CHARS);
        const albumCompany = String(albumObj.company || '').trim();
        const albumYear = parseYearFromTimestamp(albumObj.publishTime);
        const { lyricLines, lyricSnippet } = extractEvocativeLyricLines(rawLyric || '', {
          maxLines: 2,
          maxChars: MAX_LYRIC_SNIPPET_CHARS,
        });

        const trackRec = {
          trackId,
          name: String(track.name || '').trim(),
          artist: primaryArtist,
          album: String(albumObj.name || track.album || '').trim(),
          albumId,
          albumNote,
          albumCompany,
          albumYear,
          lyricLines,
          lyricSnippet,
          fetchedAt: now,
          lastUsedAt: now,
        };

        const attemptedAlbum = Boolean(albumId && typeof neteaseApi?.getAlbum === 'function');
        const attemptedLyric = Boolean(trackId !== null && trackId !== undefined && typeof neteaseApi?.getLyricSnippet === 'function');
        const allFailed =
          !albumNote &&
          !lyricSnippet &&
          !albumCompany &&
          ((attemptedAlbum && albumFailed) || (attemptedLyric && lyricFailed)) &&
          (!attemptedAlbum || albumFailed) &&
          (!attemptedLyric || lyricFailed);

        if (trackKey && !allFailed) {
          const latest = readStore(stateApi);
          latest.tracks[trackKey] = trackRec;
          writeStore(latest, stateApi, maxCacheEntries);
        }
        return trackRec;
      })();

      const [artistInfo, trackInfo] = await Promise.all([artistPromise, trackPromise]);
      return composeMusicologyCard(track, artistInfo, trackInfo, trackTag, now);
    } catch {
      return composeMusicologyCard(
        track,
        makeEmptyArtistMusicology(primaryArtist, resolveTrackArtistId(track), { degraded: true }),
        null,
        trackTag,
        now
      );
    }
  })();

  if (allowNetwork) {
    inFlightCards.set(flightKey, work);
  }
  try {
    return await work;
  } finally {
    if (allowNetwork) {
      inFlightCards.delete(flightKey);
    }
  }
}

function formatOriginLabel(card, isEn = false) {
  const origin = String(card?.origin || card?.beginArea || card?.area || '').trim();
  const country = String(card?.country || '').trim().toUpperCase();
  if (origin && !/^[A-Z]{2}$/.test(origin)) {
    return origin;
  }
  const code = /^[A-Z]{2}$/.test(origin) ? origin : country;
  if (!code) return '';
  return isEn ? code : COUNTRY_ZH_MAP[code] || code;
}

function formatCardForPrompt(card, { maxChars = 320, isEn = false } = {}) {
  if (!card || typeof card !== 'object') return '';
  const limit = Math.max(40, Math.floor(Number(maxChars) || 320));

  const hasContent = Boolean(
    card.wikiBio ||
      card.neteaseStory ||
      card.summary ||
      card.albumNote ||
      card.lyricSnippet ||
      card.origin ||
      card.area ||
      card.country ||
      card.beginYear ||
      (Array.isArray(card.labels) && card.labels.length) ||
      (Array.isArray(card.tags) && card.tags.length) ||
      (Array.isArray(card.relatedArtists) && card.relatedArtists.length)
  );
  if (!hasContent) return '';

  const segments = [];

  // 1. Compact identity facts (origin, beginYear/year, label, top tags)
  const metaParts = [];
  const originLabel = formatOriginLabel(card, isEn);
  if (originLabel) metaParts.push(originLabel);
  if (card.beginYear) {
    metaParts.push(isEn ? `since ${card.beginYear}` : `${card.beginYear}年起`);
  } else if (card.year) {
    metaParts.push(isEn ? `${card.year}` : `${card.year}年`);
  }
  if (card.disambiguation) {
    metaParts.push(trimConcise(card.disambiguation, 36));
  }
  if (Array.isArray(card.labels) && card.labels.length) {
    metaParts.push(isEn ? `Label: ${card.labels[0]}` : `厂牌:${card.labels[0]}`);
  }
  if (Array.isArray(card.tags) && card.tags.length) {
    metaParts.push(card.tags.slice(0, 3).join('/'));
  }

  const headPrefix = isEn
    ? `[Musicology] ${card.artist || 'Artist'}`
    : `【乐评卡】${card.artist || '艺人'}`;
  if (metaParts.length) {
    segments.push(
      isEn ? `${headPrefix} (${metaParts.join(' · ')})` : `${headPrefix}（${metaParts.join(' · ')}）`
    );
  } else if (card.artist) {
    segments.push(headPrefix);
  }

  // 2. Concise biography / formation story (prefer NetEase story for zh, Wiki for en, or whichever is richer)
  const primaryStory = isEn
    ? card.wikiBio || card.neteaseStory || card.summary
    : card.neteaseStory || card.wikiBio || card.summary;
  const secondaryStory = isEn
    ? card.wikiBio ? card.neteaseStory : ''
    : card.neteaseStory ? card.wikiBio : '';

  if (primaryStory) {
    segments.push(trimConcise(primaryStory, Math.min(130, Math.floor(limit * 0.45))));
  }

  // 3. Album liner note
  if (card.albumNote) {
    const label = isEn ? 'Album note: ' : '专辑文案：';
    segments.push(`${label}${trimConcise(card.albumNote, Math.min(85, Math.floor(limit * 0.28)))}`);
  }

  // 4. Evocative lyric lines
  if (card.lyricSnippet) {
    const label = isEn ? 'Lyric: ' : '歌词：';
    segments.push(`${label}「${trimConcise(card.lyricSnippet, Math.min(72, Math.floor(limit * 0.25)))}」`);
  }

  // 5. Related artists / secondary bio if budget remains
  if (Array.isArray(card.relatedArtists) && card.relatedArtists.length) {
    const label = isEn ? 'Related: ' : '关联：';
    segments.push(`${label}${card.relatedArtists.slice(0, 3).join(' / ')}`);
  } else if (secondaryStory && segments.join(' ').length < limit * 0.6) {
    segments.push(trimConcise(secondaryStory, 70));
  }

  const sep = isEn ? ' | ' : '；';
  let out = '';
  for (const seg of segments) {
    if (!seg) continue;
    const candidate = out ? `${out}${sep}${seg}` : seg;
    if (Array.from(candidate).length <= limit) {
      out = candidate;
    } else if (!out) {
      out = trimConcise(seg, limit);
      break;
    } else {
      const remaining = limit - Array.from(out).length - Array.from(sep).length;
      if (remaining >= 18) {
        out = `${out}${sep}${trimConcise(seg, remaining)}`;
      }
      break;
    }
  }

  return Array.from(out).length > limit ? trimConcise(out, limit) : out;
}

async function preloadCardsInBackground(tracks = [], opts = {}) {
  const list = Array.isArray(tracks) ? tracks.filter((t) => t && typeof t === 'object') : [];
  const limit = Math.max(1, Math.min(50, Math.floor(Number(opts.limit) || 6)));
  const concurrency = Math.max(1, Math.min(3, Math.floor(Number(opts.concurrency) || 1)));
  const stateApi = opts.stateApi || state;
  const now = Number(opts.now) || Date.now();

  const deduped = [];
  const seen = new Set();
  for (const t of list) {
    const k = makeTrackKey(t);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    deduped.push(t);
    if (deduped.length >= limit) break;
  }

  const store = readStore(stateApi);
  const cards = [];
  let loaded = 0;
  let cached = 0;
  let failed = 0;
  let cursor = 0;

  async function worker() {
    while (cursor < deduped.length) {
      const idx = cursor++;
      const track = deduped[idx];
      const tk = makeTrackKey(track);
      const ak = normArtistKey(track.artist || '');
      const wasCached = Boolean(
        store.tracks[tk] &&
          isFreshEntry(store.tracks[tk], now, { isMiss: !(store.tracks[tk].albumNote || store.tracks[tk].lyricSnippet) }) &&
          (!ak || (store.artists[ak] && isArtistCacheFresh(store.artists[ak], now)))
      );
      try {
        const card = await getMusicologyCard(track, { ...opts, now });
        if (card) {
          cards.push(card);
          if (wasCached) cached += 1;
          else loaded += 1;
        } else {
          failed += 1;
        }
      } catch {
        failed += 1;
      }
    }
  }

  const workers = [];
  for (let i = 0; i < Math.min(concurrency, deduped.length); i += 1) {
    workers.push(worker());
  }
  await Promise.all(workers);

  return {
    total: deduped.length,
    loaded,
    cached,
    failed,
    cards,
  };
}

function intersectNormalized(listA = [], listB = [], { excludeSet = null, excludeRe = null } = {}) {
  const mapA = new Map();
  for (const item of Array.isArray(listA) ? listA : []) {
    const clean = String(item || '').trim();
    if (!clean) continue;
    const norm = normEntity(clean) || clean.toLowerCase();
    if (excludeSet && excludeSet.has(clean.toLowerCase())) continue;
    if (excludeRe && excludeRe.test(clean)) continue;
    if (!mapA.has(norm)) mapA.set(norm, clean);
  }
  const matches = [];
  const seen = new Set();
  for (const item of Array.isArray(listB) ? listB : []) {
    const clean = String(item || '').trim();
    if (!clean) continue;
    const norm = normEntity(clean) || clean.toLowerCase();
    if (seen.has(norm)) continue;
    if (mapA.has(norm)) {
      seen.add(norm);
      matches.push(mapA.get(norm));
    }
  }
  return matches;
}

function buildBridgeConnectionHint(prevCard, nextCard, { isEn = false } = {}) {
  if (!prevCard || !nextCard || typeof prevCard !== 'object' || typeof nextCard !== 'object') {
    return '';
  }

  const prevArtist = String(prevCard.artist || '').trim();
  const nextArtist = String(nextCard.artist || '').trim();
  const prevArtistNorm = normEntity(prevArtist);
  const nextArtistNorm = normEntity(nextArtist);

  const hints = [];

  // 1. Same artist
  if (prevArtistNorm && prevArtistNorm === nextArtistNorm) {
    const yA = prevCard.year;
    const yB = nextCard.year;
    if (yA && yB && Math.abs(yA - yB) >= 3) {
      hints.push(
        isEn
          ? `Same artist (${prevArtist}) across two eras (${yA} -> ${yB})`
          : `同属 ${prevArtist} 不同时期的两段声音（${yA} → ${yB}）`
      );
    } else {
      hints.push(isEn ? `Back-to-back cuts from ${prevArtist}` : `连续两首都出自 ${prevArtist}`);
    }
  } else {
    // 2. Direct related / similar-artist link
    const prevRelNorms = new Set((prevCard.relatedArtists || []).map((a) => normEntity(a)).filter(Boolean));
    const nextRelNorms = new Set((nextCard.relatedArtists || []).map((a) => normEntity(a)).filter(Boolean));
    if ((nextArtistNorm && prevRelNorms.has(nextArtistNorm)) || (prevArtistNorm && nextRelNorms.has(prevArtistNorm))) {
      hints.push(
        isEn
          ? `Direct musical lineage/affinity between ${prevArtist} and ${nextArtist}`
          : `${prevArtist} 与 ${nextArtist} 在听感与音乐脉络上直接关联`
      );
    } else {
      const sharedRelated = intersectNormalized(prevCard.relatedArtists, nextCard.relatedArtists);
      if (sharedRelated.length) {
        hints.push(
          isEn
            ? `Both connect through the orbit of ${sharedRelated[0]}`
            : `两首歌的脉络都绕不开 ${sharedRelated[0]}`
        );
      }
    }
  }

  // 3. Shared record label
  const sharedLabels = intersectNormalized(prevCard.labels, nextCard.labels, { excludeRe: GENERIC_LABELS_RE });
  if (sharedLabels.length) {
    hints.push(
      isEn
        ? `Shared label roots (${sharedLabels[0]})`
        : `同出自厂牌「${sharedLabels[0]}」的审美脉络`
    );
  }

  // 4. Shared origin / area / country
  const prevAreaCandidates = [prevCard.beginArea, prevCard.area, prevCard.origin].filter(Boolean);
  const nextAreaCandidates = [nextCard.beginArea, nextCard.area, nextCard.origin].filter(Boolean);
  const sharedArea = intersectNormalized(prevAreaCandidates, nextAreaCandidates);
  if (sharedArea.length && hints.length < 2) {
    const loc = /^[A-Z]{2}$/.test(sharedArea[0])
      ? isEn
        ? sharedArea[0]
        : COUNTRY_ZH_MAP[sharedArea[0]] || sharedArea[0]
      : sharedArea[0];
    hints.push(isEn ? `Both rooted in ${loc}` : `两位音乐人都带着「${loc}」的地域气质`);
  } else if (
    prevCard.country &&
    nextCard.country &&
    String(prevCard.country).toUpperCase() === String(nextCard.country).toUpperCase() &&
    hints.length < 2
  ) {
    const code = String(prevCard.country).toUpperCase();
    const loc = isEn ? code : COUNTRY_ZH_MAP[code] || code;
    hints.push(isEn ? `Both come out of the ${loc} scene` : `同样来自${loc}音乐场景`);
  }

  // 5. Shared era / close release years
  const y1 = prevCard.year || prevCard.beginYear;
  const y2 = nextCard.year || nextCard.beginYear;
  if (y1 && y2 && hints.length < 2) {
    const diff = Math.abs(y1 - y2);
    const dec1 = Math.floor(y1 / 10) * 10;
    const dec2 = Math.floor(y2 / 10) * 10;
    if (diff <= 2) {
      hints.push(
        isEn
          ? `Released right around the same time (${y1}/${y2})`
          : `两首歌几乎诞生在同一时期（${y1 === y2 ? `${y1}年` : `${y1}/${y2}年`}）`
      );
    } else if (dec1 === dec2) {
      const decStr = toDecadeLabel(y1, isEn);
      hints.push(isEn ? `Both carry a ${decStr} sonic imprint` : `都带着鲜明的 ${decStr} 声响质感`);
    }
  }

  // 6. Shared distinctive tags (only if fewer than 2 signals so far)
  if (hints.length < 2) {
    const sharedTags = intersectNormalized(prevCard.tags, nextCard.tags, { excludeSet: GENERIC_TAGS_SET });
    if (sharedTags.length) {
      const topTags = sharedTags.slice(0, 2).join(' / ');
      hints.push(isEn ? `Shared sonic thread: ${topTags}` : `共同的声响线索：${topTags}`);
    }
  }

  if (!hints.length) return '';
  return hints.slice(0, 2).join(isEn ? '; ' : '，');
}

module.exports = {
  STORE_FILENAME,
  HIT_TTL_MS,
  MISS_TTL_MS,
  MAX_CACHE_ENTRIES,
  MB_MIN_INTERVAL_MS,
  MB_TIMEOUT_MS,
  MB_USER_AGENT,
  extractPrimaryArtist,
  extractNeteaseArtistStory,
  extractAlbumLinerNote,
  extractEvocativeLyricLines,
  fetchMusicBrainzArtist,
  getArtistMusicology,
  getMusicologyCard,
  formatCardForPrompt,
  preloadCardsInBackground,
  buildBridgeConnectionHint,
  resetMusicBrainzRateLimiterForTests,
  clearRuntimeCachesForTests,
};
