/**
 * [INPUT]: 依赖中英文维基百科 API、server/state.js 的 artist-bios.json 持久化与曲库高频歌手统计
 * [OUTPUT]: 提供 extractYears / hasMusicContext / getArtistBio / preloadDaily / listPreloadedArtists
 * [POS]: 艺人百科档案库与每日静默预载服务（命中缓存 30 天、无词条缓存 14 天、现场补查 5 秒超时），支撑艺人特辑事实准确度
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

const state = require('./state');
const rotation = require('./rotation');

const HIT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MISS_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_SUMMARY_CHARS = 1200;
const DEFAULT_TIMEOUT_MS = 5000;
const DAILY_PRELOAD_LIMIT = 2;

const ZH_MUSIC_CONTEXT_RE =
  /乐队|樂隊|樂團|乐团|歌手|音乐人|音樂人|专辑|專輯|单曲|單曲|唱片|主唱|吉他手|词曲|詞曲|摇滚|搖滾|民谣|民謠|说唱|說唱|嘻哈|爵士|流行音乐|發行|发行|演唱|作曲家|钢琴家|鋼琴家/;
const EN_MUSIC_CONTEXT_RE =
  /\b(band|singer|musician|songwriter|album|discography|vocalist|guitarist|rapper|record\s+label|rock|jazz|indie|hip[- ]hop|composer|pianist|producer|debut\s+album|studio\s+album|ep|lp)\b/i;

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
  if (lang === 'en') return EN_MUSIC_CONTEXT_RE.test(raw) || ZH_MUSIC_CONTEXT_RE.test(raw);
  return ZH_MUSIC_CONTEXT_RE.test(raw) || EN_MUSIC_CONTEXT_RE.test(raw);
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
    if (typeof timer.unref === 'function') timer.unref();
  });

  try {
    const reqPromise = fetchFn(url, {
      headers: WIKI_HEADERS,
      ...(controller ? { signal: controller.signal } : {}),
    });
    const res = await Promise.race([reqPromise, timeoutPromise]);
    if (!res || !res.ok) return null;
    return await res.json();
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function queryWikipedia(artistName, lang, fetchFn, timeoutMs) {
  const host = lang === 'en' ? 'en.wikipedia.org' : 'zh.wikipedia.org';
  const searchUrl =
    `https://${host}/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(artistName)}` +
    `&srlimit=3&format=json&utf8=1`;
  const searchData = await fetchJsonWithTimeout(searchUrl, fetchFn, timeoutMs);
  const hits = searchData?.query?.search || [];
  if (!hits.length) return null;

  // Prefer title closely matching artistName or snippet carrying music terms
  const lowerQuery = normArtistKey(artistName);
  const ordered = hits.slice().sort((a, b) => {
    const aExact = normArtistKey(a.title) === lowerQuery ? 2 : normArtistKey(a.title).includes(lowerQuery) ? 1 : 0;
    const bExact = normArtistKey(b.title) === lowerQuery ? 2 : normArtistKey(b.title).includes(lowerQuery) ? 1 : 0;
    const aMusic = hasMusicContext(`${a.title} ${a.snippet}`, lang) ? 1 : 0;
    const bMusic = hasMusicContext(`${b.title} ${b.snippet}`, lang) ? 1 : 0;
    return bExact + bMusic - (aExact + aMusic);
  });

  for (const hit of ordered.slice(0, 2)) {
    const title = hit?.title;
    if (!title) continue;
    const extractUrl =
      `https://${host}/w/api.php?action=query&prop=extracts&exintro=1&explaintext=1&redirects=1` +
      `&titles=${encodeURIComponent(title)}&format=json&utf8=1`;
    const extractData = await fetchJsonWithTimeout(extractUrl, fetchFn, timeoutMs);
    const pages = extractData?.query?.pages || {};
    const page = Object.values(pages)[0];
    const summary = cleanWikiExtract(page?.extract || '');
    if (!summary || summary.length < 24) continue;
    if (!hasMusicContext(summary, lang)) continue;

    return {
      title: page?.title || title,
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
  if (!key) return null;

  const store = readBioStore(stateApi);
  const cached = store.artists[key];
  if (cached && isCacheFresh(cached, now)) {
    return cached.source === 'none' ? null : cached;
  }

  if (!allowNetwork || typeof fetchFn !== 'function') {
    return null;
  }

  const deadline = Date.now() + Math.max(200, Number(timeoutMs) || DEFAULT_TIMEOUT_MS);
  const isPureLatin = /^[a-z0-9\s.'&\-]+$/i.test(cleanName);
  const langs = isPureLatin ? ['en', 'zh'] : ['zh', 'en'];

  let found = null;
  let timedOut = false;

  for (const lang of langs) {
    const remaining = deadline - Date.now();
    if (remaining <= 100) {
      timedOut = true;
      break;
    }
    try {
      const hit = await queryWikipedia(cleanName, lang, fetchFn, remaining);
      if (hit) {
        found = hit;
        break;
      }
    } catch (err) {
      if (err && (err.message === 'wiki_timeout' || err.name === 'AbortError')) {
        timedOut = true;
        break;
      }
    }
  }

  if (timedOut && !found) {
    // Do NOT cache transient timeouts as permanent misses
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

  store.artists[key] = record;
  if (typeof stateApi?.setArtistBios === 'function') {
    stateApi.setArtistBios(store);
  }

  return record.source === 'none' ? null : record;
}

function rankTopArtists(songs = [], maxCount = 50) {
  const freq = new Map();
  const displayNames = new Map();
  for (const s of Array.isArray(songs) ? songs : []) {
    const primary = String(s?.artist || '')
      .split(/\s*\/\s*/)[0]
      .trim();
    const key = normArtistKey(primary);
    if (!key || key === '未知歌手' || key === 'unknown' || key === '群星') continue;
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

  if (specialArtist) pushCandidate(specialArtist);
  for (const ar of rankTopArtists(songs, 50)) {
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
  for (const entry of Object.values(store.artists)) {
    if (entry && entry.source && entry.source !== 'none' && entry.summary && isCacheFresh(entry, now)) {
      list.push(entry);
    }
  }
  return list;
}

module.exports = {
  HIT_TTL_MS,
  MISS_TTL_MS,
  MAX_SUMMARY_CHARS,
  DAILY_PRELOAD_LIMIT,
  normArtistKey,
  extractYears,
  hasMusicContext,
  rankTopArtists,
  getArtistBio,
  preloadDaily,
  listPreloadedArtists,
};
