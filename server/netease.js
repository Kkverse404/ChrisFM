const api = require('@neteasecloudmusicapienhanced/api');
const state = require('./state');

// Short in-memory bounded LRU cache so HTTP Range seeking doesn't spam NetEase API
const urlCache = new Map();
const URL_CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_URL_CACHE = 1000;
const NETEASE_API_TIMEOUT_MS = 12 * 1000;

// 10-minute in-memory LRU cache for synced song lyrics (max 80 entries)
const lyricCache = new Map();
const LYRIC_CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_LYRIC_CACHE = 80;

const LRC_TIME_RE = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const LRC_CREDIT_HEADER_RE =
  /^(?:作词|作曲|编曲|制作人?|制作团队|配唱(?:制作人)?|监制|统筹|企划|出品人?|联合出品|发行|混音(?:师|室|工程)?|母带(?:处理|工程|师|室)?|录音(?:师|棚|室|工程)?|人声编辑|音频编辑|后期(?:制作)?|吉他|贝斯|鼓|键盘|钢琴|弦乐|大提琴|小提琴|萨克斯|打击乐|和声|和音|合声|词\s*[/／]\s*曲(?:\s*[/／]\s*编曲?)?|词曲|词作者|曲作者|编曲人|词|曲|编|演唱|歌手|原唱|翻唱|特别鸣谢|版权|OP|SP|Lyricist|Lyrics?(?:\s+by)?|Composer|Composed\s+by|Arranger|Arranged\s+by|(?:Executive\s+|Co-)?Producer|Produced\s+by|Mix(?:ing)?(?:\s+Engineer)?|Mixed\s+by|Master(?:ing)?(?:\s+Engineer)?|Mastered\s+by|Record(?:ing)?(?:\s+(?:Engineer|Studio))?|Recorded\s+by|(?:Audio|Sound)\s+Engineer|Engineer|Programming|Programmed\s+by|Guitar|Bass|Drums|Keyboard|Piano|Strings|Backing\s+Vocals?|Vocals?|Written\s+by)(?:\s*[/／&＆、,]\s*(?:作词|作曲|编曲|制作人?|配唱|监制|统筹|企划|出品|发行|混音(?:师|室)?|母带(?:处理|工程|师)?|录音(?:师|棚|室)?|吉他|贝斯|鼓|键盘|钢琴|弦乐|和声|和音|词|曲|编|演唱|OP|SP|Lyricist|Lyrics?|Composer|Arranger|Producer|Mix(?:ing)?|Master(?:ing)?|Record(?:ing)?|Engineer|Programming|Guitar|Bass|Drums|Keyboard|Piano|Strings|Vocals?))*\s*[:：]/i;
const LYRIC_SNIPPET_CREDIT_RE =
  /^(作词|作曲|编曲|制作人?|监制|混音|母带|录音|吉他|贝斯|鼓|键盘|和声|出品|发行|统筹|企划|弦乐|词\s*[/／]?\s*曲|词|曲|演唱|歌手|原唱|翻唱|OP|SP|Lyricist|Composer|Arranger|Producer|Mixing|Mastering|Vocals?)\s*[:：]/i;
const RATE_LIMIT_CODES = new Set([405, 429, 503, -460, -462]);
const CJK_GENRE_SPLIT_RE = /^([\u4e00-\u9fff/]+)-(.+)$/;

function callApiWithTimeout(apiFn, params, timeoutMs = NETEASE_API_TIMEOUT_MS) {
  const limit = Math.max(1000, Number(timeoutMs) || NETEASE_API_TIMEOUT_MS);
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`NetEase API timeout after ${limit}ms`);
      err.code = 'ETIMEDOUT';
      reject(err);
    }, limit);
  });
  const callPromise = Promise.resolve().then(() => apiFn(params));
  // Avoid unhandled rejection if the slow upstream promise rejects after timeout wins
  callPromise.catch(() => {});
  return Promise.race([callPromise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function pruneUrlCache(now = Date.now()) {
  for (const [k, entry] of urlCache.entries()) {
    if (now - entry.ts >= URL_CACHE_TTL_MS) {
      urlCache.delete(k);
    } else if (urlCache.size <= MAX_URL_CACHE) {
      break;
    }
  }
  while (urlCache.size > MAX_URL_CACHE) {
    const oldest = urlCache.keys().next().value;
    if (oldest === undefined) break;
    urlCache.delete(oldest);
  }
}

function setUrlCacheEntry(key, data, now = Date.now()) {
  if (urlCache.has(key)) urlCache.delete(key);
  urlCache.set(key, { ts: now, data });
  if (urlCache.size > MAX_URL_CACHE) {
    pruneUrlCache(now);
  }
}

function getCookie() {
  return state.getCookie();
}

async function createQrLogin() {
  const keyRes = await callApiWithTimeout(api.login_qr_key, { timestamp: Date.now() });
  const unikey = keyRes.body?.data?.unikey;
  if (!unikey) throw new Error('获取网易云二维码 key 失败');
  const qrRes = await callApiWithTimeout(api.login_qr_create, {
    key: unikey,
    qrimg: true,
    timestamp: Date.now(),
  });
  return {
    key: unikey,
    qrurl: qrRes.body?.data?.qrurl || '',
    qrimg: qrRes.body?.data?.qrimg || '',
  };
}

async function checkQrLogin(key) {
  const res = await callApiWithTimeout(api.login_qr_check, { key, timestamp: Date.now() });
  const body = res.body || {};
  if (body.code === 803 && body.cookie) {
    state.setCookie(body.cookie);
    urlCache.clear();
    const user = await fetchLoginStatus(body.cookie);
    return { code: 803, message: '登录成功', user };
  }
  return {
    code: body.code,
    message: body.message || '',
    nickname: body.nickname || '',
    avatarUrl: String(body.avatarUrl || '').replace(/^http:/, 'https:'),
  };
}

async function fetchLoginStatus(cookieOverride) {
  const cookie = cookieOverride || getCookie();
  if (!cookie) return null;
  const res = await callApiWithTimeout(api.login_status, { cookie, timestamp: Date.now() });
  const profile = res.body?.data?.profile;
  if (!profile) return null;
  const user = {
    uid: profile.userId,
    nickname: profile.nickname,
    avatarUrl: String(profile.avatarUrl || '').replace(/^http:/, 'https:'),
    signature: profile.signature || '',
    vipType: profile.vipType || 0,
  };
  state.setUser(user);
  return user;
}

function normalizeSong(s) {
  const rawArtists = Array.isArray(s.ar || s.artists || s.artistList) ? s.ar || s.artists || s.artistList : [];
  const artists = rawArtists.map((a) => (typeof a === 'string' ? a : a?.name ?? a?.artistName)).filter(Boolean);
  const artistIds = rawArtists
    .map((a) => a?.id ?? a?.artistId)
    .filter((id) => id !== undefined && id !== null && Number.isFinite(Number(id)) && Number(id) > 0)
    .map((id) => Number(id));
  const al = s.al || s.album || {};
  const rawAlbumId = al.id ?? s.albumId ?? null;
  const albumId =
    rawAlbumId !== null && rawAlbumId !== undefined && Number.isFinite(Number(rawAlbumId)) && Number(rawAlbumId) > 0
      ? Number(rawAlbumId)
      : null;
  return {
    id: s.id,
    name: s.name || '未知曲目',
    artist: artists.join(' / ') || '未知歌手',
    artistIds,
    album: al.name || '',
    albumId,
    cover: (al.picUrl || '').replace(/^http:/, 'https:'),
    durationMs: s.dt || s.duration || 0,
    pop: s.pop ?? 0,
    publishTime: al.publishTime || s.publishTime || 0,
  };
}

const NON_MUSIC_PLAYLIST_RE =
  /英语磨耳朵|英语演讲|(?<![A-Za-z])(?:BBC|TED)(?![A-Za-z])|听力|有声书|白噪音|助眠雨声/i;

async function fetchAllUserPlaylists(uid, cookie) {
  const rawPlaylists = [];
  const seenIds = new Set();
  const limit = 100;

  for (let offset = 0; offset < 300; offset += limit) {
    const plRes = await callApiWithTimeout(api.user_playlist, { uid, limit, offset, cookie });
    const code = plRes?.body?.code;
    if (code !== undefined && code !== 200) {
      throw new Error(`拉取网易云歌单失败（状态码 ${code}），请检查登录状态后重试`);
    }
    const batch = plRes.body?.playlist || [];
    for (const p of batch) {
      if (p && p.id && !seenIds.has(p.id)) {
        seenIds.add(p.id);
        rawPlaylists.push(p);
      }
    }
    if (!plRes.body?.more || batch.length < limit) break;
  }

  return rawPlaylists;
}

async function fetchPlaylistTracks(pl, cookie) {
  const maxTracks = pl.isLiked ? 1500 : pl.isUserCreated ? 200 : 80;
  const pageSize = pl.isLiked ? 500 : maxTracks;
  const collected = [];

  for (let offset = 0; offset < maxTracks; offset += pageSize) {
    const limit = Math.min(pageSize, maxTracks - offset);
    try {
      const trRes = await callApiWithTimeout(api.playlist_track_all, {
        id: pl.id,
        limit,
        offset,
        cookie,
      });
      const code = trRes?.body?.code;
      if (code !== undefined && code !== 200) {
        if (offset === 0) {
          throw new Error(`拉取歌单曲目失败（状态码 ${code}）`);
        }
        break;
      }
      const tracks = trRes.body?.songs || [];
      if (!tracks.length) break;
      collected.push(...tracks);
      if (tracks.length < limit && (!pl.trackCount || offset + limit >= pl.trackCount)) {
        break;
      }
    } catch (err) {
      if (offset === 0 && pl.isLiked) throw err;
      // Preserve already fetched pages and skip inaccessible/failed page
      break;
    }
  }

  return collected;
}

async function getPlaylistTracksById(playlistId, { maxTracks = 250 } = {}) {
  const idStr = String(playlistId ?? '').trim();
  if (!idStr) return [];
  const cookie = getCookie();
  const cap = Math.max(1, Math.floor(Number(maxTracks) || 250));
  const pageSize = Math.min(500, cap);
  const collected = [];
  const seenIds = new Set();

  for (let offset = 0; offset < cap; offset += pageSize) {
    const limit = Math.min(pageSize, cap - offset);
    let trRes;
    try {
      trRes = await callApiWithTimeout(api.playlist_track_all, {
        id: idStr,
        limit,
        offset,
        cookie,
      });
    } catch (err) {
      if (offset === 0) throw err;
      break;
    }
    const tracks = trRes.body?.songs || [];
    if (!tracks.length) break;
    for (const t of tracks) {
      if (!t || t.id === undefined || t.id === null) continue;
      const key = String(t.id);
      if (seenIds.has(key)) continue;
      seenIds.add(key);
      collected.push(normalizeSong(t));
      if (collected.length >= cap) break;
    }
    if (tracks.length < limit || collected.length >= cap) break;
  }

  return collected;
}

async function syncUserLibrary() {
  const cookie = getCookie();
  if (!cookie) throw new Error('请先扫码登录网易云音乐');
  const existingSongs = state.getSongs();
  const existingPlaylists = state.getPlaylists();

  let user = state.getUser();
  try {
    const freshUser = await fetchLoginStatus(cookie);
    if (freshUser) {
      user = freshUser;
    } else if (existingSongs.length > 0 || !user) {
      throw new Error('网易云登录状态已失效，请重新扫码登录（已保留原有本地曲库）');
    }
  } catch (err) {
    if (/登录状态已失效|重新扫码/.test(String(err?.message || ''))) throw err;
    if (!user) throw new Error('请先扫码登录网易云音乐');
  }

  const rawPlaylists = await fetchAllUserPlaylists(user.uid, cookie);
  if (!rawPlaylists.length && existingPlaylists.length > 0) {
    throw new Error('未能获取到网易云歌单（可能登录已失效或触发风控），已保留本地曲库');
  }
  let ownLikedFound = false;

  const playlists = rawPlaylists.map((p) => {
    const creatorUid = p.creator?.userId ?? null;
    // NetEase sets specialType === 5 on other users' subscribed "Liked" playlists too,
    // so check creator ownership before marking isLiked / isUserCreated.
    const isOwnCreator =
      creatorUid !== null ? Number(creatorUid) === Number(user.uid) : !p.subscribed;
    const isLiked = !ownLikedFound && p.specialType === 5 && isOwnCreator;
    if (isLiked) ownLikedFound = true;
    const isUserCreated = isOwnCreator || isLiked;

    return {
      id: p.id,
      name: p.name,
      trackCount: p.trackCount || 0,
      playCount: p.playCount || 0,
      cover: (p.coverImgUrl || '').replace(/^http:/, 'https:'),
      isLiked,
      isUserCreated,
      creatorUid,
    };
  });

  const userCreated = [
    ...playlists.filter((p) => p.isLiked),
    ...playlists.filter((p) => p.isUserCreated && !p.isLiked),
  ];
  const collectedAll = playlists.filter((p) => !p.isUserCreated);
  // Prioritize music playlists over spoken-word/English-study playlists when capping at 28
  const collectedOrdered = [
    ...collectedAll.filter((p) => !NON_MUSIC_PLAYLIST_RE.test(p.name || '')),
    ...collectedAll.filter((p) => NON_MUSIC_PLAYLIST_RE.test(p.name || '')),
  ];
  const collectedQuota = Math.max(0, 28 - userCreated.length);
  const targetPlaylists = [...userCreated, ...collectedOrdered.slice(0, collectedQuota)];

  // Fetch tracks in gentle batches of 3, then merge in strict targetPlaylists order
  const fetchedByPlaylist = new Array(targetPlaylists.length);
  const concurrency = 3;
  let likedFetchError = null;
  for (let i = 0; i < targetPlaylists.length; i += concurrency) {
    const chunk = targetPlaylists.slice(i, i + concurrency);
    const results = await Promise.all(
      chunk.map((pl) =>
        fetchPlaylistTracks(pl, cookie).catch((err) => {
          if (pl.isLiked) likedFetchError = err;
          return [];
        })
      )
    );
    for (let j = 0; j < results.length; j++) {
      fetchedByPlaylist[i + j] = results[j];
    }
  }

  const songMap = new Map();
  for (let i = 0; i < targetPlaylists.length; i++) {
    const pl = targetPlaylists[i];
    const tracks = fetchedByPlaylist[i] || [];
    for (const t of tracks) {
      if (!t || !t.id) continue;
      const existing = songMap.get(t.id);
      if (!existing) {
        songMap.set(t.id, {
          ...normalizeSong(t),
          fromPlaylist: pl.name,
          fromPlaylists: [pl.name],
        });
      } else if (!existing.fromPlaylists.includes(pl.name)) {
        existing.fromPlaylists.push(pl.name);
      }
    }
  }

  const songs = Array.from(songMap.values());
  if (likedFetchError && songs.length === 0 && existingSongs.length > 0) {
    throw new Error('红心歌单拉取失败（可能登录已失效或触发风控），已保留本地曲库');
  }
  if (songs.length === 0 && existingSongs.length > 0) {
    throw new Error('本次同步未获取到有效曲目，已保留原有本地曲库与频道');
  }
  const likedPl = targetPlaylists.find((p) => p.isLiked);
  if (likedPl && likedPl.trackCount >= 30) {
    const likedFetchedCount = (fetchedByPlaylist[targetPlaylists.indexOf(likedPl)] || []).length;
    if (likedFetchedCount <= 15 && existingSongs.length >= 30) {
      throw new Error('红心歌单仅返回极少预览曲目（登录可能已过期），已保留原有本地曲库');
    }
  }

  state.setPlaylists(playlists);
  state.setSongs(songs);
  return {
    user,
    playlistCount: playlists.length,
    syncedPlaylistCount: targetPlaylists.length,
    userCreatedCount: userCreated.length,
    collectedCount: collectedAll.length,
    songCount: songs.length,
    playlists,
    sampleSongs: songs.slice(0, 20),
  };
}

async function searchSongs(keywords, limit = 8) {
  const cookie = getCookie();
  const res = await callApiWithTimeout(api.cloudsearch, { keywords, type: 1, limit, cookie });
  const tracks = res.body?.result?.songs || [];
  return tracks.map(normalizeSong);
}

async function getSongUrl(id, forceRefresh = false) {
  const key = String(id);
  const now = Date.now();
  const cached = urlCache.get(key);
  if (!forceRefresh && cached) {
    if (now - cached.ts < URL_CACHE_TTL_MS) {
      urlCache.delete(key);
      urlCache.set(key, cached);
      return cached.data;
    }
    urlCache.delete(key);
  }

  const cookie = getCookie();
  // Public WAN mode prefers 192/128kbps (~40-60% smaller payloads) for fast browser buffering; local desktop keeps 320kbps
  const bitrates =
    process.env.CHRISFM_PUBLIC_MODE === '1' ? [192000, 128000, 320000] : [320000, 128000];
  // Use api.song_url (stable eapi) instead of song_url_v1 (which errors with missing xeapi key)
  let trialFallback = null;
  for (const br of bitrates) {
    try {
      const res = await callApiWithTimeout(api.song_url, { id: key, br, cookie });
      const item = res.body?.data?.[0];
      if (item?.url) {
        const data = {
          id: Number(id),
          url: item.url,
          br: item.br || br,
          time: item.time || 0,
          freeTrialInfo: item.freeTrialInfo || null,
        };
        if (Boolean(data.freeTrialInfo)) {
          if (!trialFallback) trialFallback = data;
          continue;
        }
        setUrlCacheEntry(key, data);
        return data;
      }
    } catch {
      // Try lower bitrate fallback
    }
  }

  if (trialFallback) {
    setUrlCacheEntry(key, trialFallback);
    return trialFallback;
  }

  return { id: Number(id), url: '', br: 0, time: 0, freeTrialInfo: null };
}

function isTrialOrUnavailable(urlInfo, song) {
  if (!urlInfo || !urlInfo.url || !String(urlInfo.url).trim()) return true;
  if (Boolean(urlInfo.freeTrialInfo)) return true;
  const time = Number(urlInfo.time || 0);
  const durationMs = Number(song?.durationMs || 0);
  if (time > 0 && time <= 45000 && (!durationMs || durationMs > 60000)) {
    return true;
  }
  return false;
}

async function getSongDetail(ids) {
  const cookie = getCookie();
  const res = await callApiWithTimeout(api.song_detail, {
    ids: Array.isArray(ids) ? ids.join(',') : String(ids),
    cookie,
  });
  return (res.body?.songs || []).map(normalizeSong);
}

// --- Discovery & Artist/Album Encyclopedia APIs (concurrency <= 2 managed by callers) ---
async function getSimilarSongs(id) {
  const cookie = getCookie();
  const res = await callApiWithTimeout(api.simi_song, { id: String(id), cookie });
  return (res.body?.songs || []).map(normalizeSong);
}

async function getSimilarArtists(artistId) {
  const cookie = getCookie();
  const res = await callApiWithTimeout(api.simi_artist, { id: String(artistId), cookie });
  return (res.body?.artists || []).map((a) => ({
    id: a.id,
    name: a.name || '',
    alias: Array.isArray(a.alias) ? a.alias : [],
    picUrl: (a.picUrl || a.img1v1Url || '').replace(/^http:/, 'https:'),
  }));
}

async function getArtistTopSongs(artistId) {
  const cookie = getCookie();
  const res = await callApiWithTimeout(api.artist_top_song, { id: String(artistId), cookie });
  return (res.body?.songs || []).map(normalizeSong);
}

async function getRecommendSongs() {
  const cookie = getCookie();
  const res = await callApiWithTimeout(api.recommend_songs, { cookie });
  const code = res?.body?.code;
  if (code !== undefined && code !== 200) {
    throw new Error(`获取每日推荐失败（状态码 ${code}）`);
  }
  const list = res.body?.data?.dailySongs || res.body?.recommend || [];
  return list.map(normalizeSong);
}

async function getPersonalFm() {
  const cookie = getCookie();
  const res = await callApiWithTimeout(api.personal_fm, { cookie });
  return (res.body?.data || []).map(normalizeSong);
}

function emptySongWikiSummary() {
  return {
    genres: [],
    bpm: null,
    tags: [],
    language: '',
    similarSongs: [],
  };
}

function collectCreativeTexts(creative) {
  const out = [];
  for (const res of Array.isArray(creative?.resources) ? creative.resources : []) {
    const t = String(res?.uiElement?.mainTitle?.title || '').trim();
    if (t) out.push(t);
  }
  for (const tl of Array.isArray(creative?.uiElement?.textLinks) ? creative.uiElement.textLinks : []) {
    const t = String(tl?.text || '').trim();
    if (t) out.push(t);
  }
  return out;
}

function parseSongWikiSummary(body) {
  const result = emptySongWikiSummary();
  const blocks = body?.data?.blocks;
  if (!Array.isArray(blocks)) return result;

  const genreSet = new Set();
  const tagSet = new Set();
  const langParts = [];
  const simiSeen = new Set();

  for (const block of blocks) {
    if (!block || !Array.isArray(block.creatives)) continue;
    const isBasic =
      block.code === 'SONG_PLAY_ABOUT_SONG_BASIC' ||
      block.showType === 'SONG_PLAY_ABOUT_TAB_SONG_BASIC';
    const isSimi =
      block.code === 'SONG_PLAY_ABOUT_SIMILAR_SONG' ||
      block.showType === 'LIST_SONG';

    if (isBasic) {
      for (const creative of block.creatives) {
        if (!creative) continue;
        const cType = String(creative.creativeType || '').trim();
        const cTitle = String(creative.uiElement?.mainTitle?.title || '').trim();
        const texts = collectCreativeTexts(creative);
        if (!texts.length) continue;

        if (cType === 'songTag' || cTitle === '曲风') {
          for (const raw of texts) {
            const m = raw.match(CJK_GENRE_SPLIT_RE);
            if (m) {
              if (m[1].trim()) genreSet.add(m[1].trim());
              if (m[2].trim()) genreSet.add(m[2].trim());
            } else {
              genreSet.add(raw);
            }
          }
        } else if (cType === 'songBizTag' || cTitle === '推荐标签' || cTitle === '场景' || cTitle === '情绪') {
          for (const raw of texts) tagSet.add(raw);
        } else if (cType === 'language' || cTitle === '语种') {
          for (const raw of texts) {
            if (!langParts.includes(raw)) langParts.push(raw);
          }
        } else if (cType === 'bpm' || cTitle.toUpperCase() === 'BPM') {
          for (const raw of texts) {
            const match = raw.match(/\d+(?:\.\d+)?/);
            if (match) {
              const num = Math.round(Number(match[0]));
              if (Number.isFinite(num) && num >= 20 && num <= 350) {
                result.bpm = num;
                break;
              }
            }
          }
        }
      }
    } else if (isSimi) {
      for (const creative of block.creatives) {
        for (const res of Array.isArray(creative?.resources) ? creative.resources : []) {
          const rid = res?.resourceId;
          const name = String(res?.uiElement?.mainTitle?.title || '').trim();
          if (!rid || !name) continue;
          const idKey = String(rid);
          if (simiSeen.has(idKey)) continue;
          simiSeen.add(idKey);
          const artist = (Array.isArray(res?.uiElement?.subTitles) ? res.uiElement.subTitles : [])
            .map((st) => String(st?.title || '').trim())
            .filter(Boolean)
            .join(' / ');
          const numId = Number(rid);
          result.similarSongs.push({
            id: Number.isFinite(numId) && numId > 0 ? numId : idKey,
            name,
            artist,
          });
        }
      }
    }
  }

  result.genres = Array.from(genreSet);
  result.tags = Array.from(tagSet);
  result.language = langParts.join('/');
  return result;
}

async function getSongWikiSummary(songId, { throwOnRateLimit = false } = {}) {
  const idStr = String(songId ?? '').trim();
  if (!idStr) return emptySongWikiSummary();
  const cookie = getCookie();
  try {
    const res = await callApiWithTimeout(api.song_wiki_summary, { id: idStr, cookie });
    const body = res?.body || {};
    if (RATE_LIMIT_CODES.has(Number(body.code))) {
      if (throwOnRateLimit) {
        const err = new Error(`NetEase song_wiki_summary rate-limited (code=${body.code})`);
        err.isRateLimit = true;
        err.code = body.code;
        throw err;
      }
      return emptySongWikiSummary();
    }
    return parseSongWikiSummary(body);
  } catch (err) {
    if (throwOnRateLimit) {
      const status = Number(err?.status || err?.body?.code || err?.code);
      const msg = String(err?.message || '');
      if (
        err?.isRateLimit ||
        RATE_LIMIT_CODES.has(status) ||
        /timeout|ETIMEDOUT|ECONNRESET|ECONNABORTED|429|405|503|rate.?limit|频繁|风控/i.test(msg)
      ) {
        err.isRateLimit = true;
        throw err;
      }
    }
    return emptySongWikiSummary();
  }
}

async function getArtistDesc(id) {
  const cookie = getCookie();
  const res = await callApiWithTimeout(api.artist_desc, { id: String(id), cookie });
  return {
    briefDesc: String(res.body?.briefDesc || '').trim(),
    introduction: Array.isArray(res.body?.introduction)
      ? res.body.introduction.map((item) => ({
          ti: String(item?.ti || '').trim(),
          txt: String(item?.txt || '').trim(),
        }))
      : [],
  };
}

async function getArtistAlbums(id, { limit = 50, maxTotal = 100 } = {}) {
  const cookie = getCookie();
  const albums = [];
  const seen = new Set();
  for (let offset = 0; offset < maxTotal; offset += limit) {
    const pageLimit = Math.min(limit, maxTotal - offset);
    const res = await callApiWithTimeout(api.artist_album, {
      id: String(id),
      limit: pageLimit,
      offset,
      cookie,
    });
    const batch = res.body?.hotAlbums || [];
    for (const al of batch) {
      if (!al || !al.id || seen.has(al.id)) continue;
      seen.add(al.id);
      albums.push({
        id: al.id,
        name: al.name || '',
        publishTime: Number(al.publishTime) || 0,
        company: al.company || '',
        size: Number(al.size) || 0,
        type: al.type || '',
        subType: al.subType || '',
        picUrl: (al.picUrl || '').replace(/^http:/, 'https:'),
      });
    }
    if (!res.body?.more || batch.length < pageLimit) break;
  }
  return albums;
}

async function getAlbum(id) {
  const cookie = getCookie();
  const res = await callApiWithTimeout(api.album, { id: String(id), cookie });
  const al = res.body?.album || {};
  return {
    album: {
      id: al.id ?? Number(id),
      name: al.name || '',
      artist: al.artist?.name || (al.artists || []).map((a) => a.name).filter(Boolean).join(' / '),
      artistId: al.artist?.id ?? null,
      publishTime: Number(al.publishTime) || 0,
      company: String(al.company || '').trim(),
      description: String(al.description || '').trim(),
      picUrl: (al.picUrl || '').replace(/^http:/, 'https:'),
    },
    songs: (res.body?.songs || []).map(normalizeSong),
  };
}

async function searchAlbums(keywords, limit = 8) {
  const cookie = getCookie();
  const res = await callApiWithTimeout(api.cloudsearch, { keywords, type: 10, limit, cookie });
  return (res.body?.result?.albums || []).map((al) => ({
    id: al.id,
    name: al.name || '',
    artist: al.artist?.name || (al.artists || []).map((a) => a.name).filter(Boolean).join(' / '),
    artistId: al.artist?.id ?? null,
    publishTime: Number(al.publishTime) || 0,
    company: al.company || '',
    size: Number(al.size) || 0,
    picUrl: (al.picUrl || '').replace(/^http:/, 'https:'),
  }));
}

async function searchArtists(keywords, limit = 8) {
  const cookie = getCookie();
  const res = await callApiWithTimeout(api.cloudsearch, { keywords, type: 100, limit, cookie });
  return (res.body?.result?.artists || []).map((a) => ({
    id: a.id,
    name: a.name || '',
    alias: Array.isArray(a.alias) ? a.alias : [],
    albumSize: Number(a.albumSize) || 0,
    musicSize: Number(a.musicSize) || 0,
    picUrl: (a.picUrl || a.img1v1Url || '').replace(/^http:/, 'https:'),
  }));
}

function parseLrc(lrcText) {
  if (!lrcText || typeof lrcText !== 'string') return [];
  const entries = [];
  const rawLines = lrcText.split(/\r?\n/);

  for (const rawLine of rawLines) {
    if (!rawLine || !rawLine.includes('[')) continue;
    LRC_TIME_RE.lastIndex = 0;
    const timestamps = [];
    let match;
    while ((match = LRC_TIME_RE.exec(rawLine)) !== null) {
      const mins = Number(match[1]);
      const secs = Number(match[2]);
      const fracStr = match[3] || '';
      const frac = fracStr ? Number(fracStr) / Math.pow(10, fracStr.length) : 0;
      if (Number.isFinite(mins) && Number.isFinite(secs) && Number.isFinite(frac)) {
        timestamps.push(Math.round((mins * 60 + secs + frac) * 1000) / 1000);
      }
    }
    if (!timestamps.length) continue;

    const text = rawLine.replace(LRC_TIME_RE, '').trim();
    if (!text || /^[-–—~·•.\s]+$/.test(text)) continue;

    for (const t of timestamps) {
      if (t <= 3 && LRC_CREDIT_HEADER_RE.test(text)) continue;
      entries.push({ t, text });
    }
  }

  entries.sort((a, b) => a.t - b.t);
  return entries;
}

async function getSongLyric(id) {
  const normalizedId = Number(id) || id;
  const cacheKey = String(normalizedId ?? '').trim();
  const emptyResult = {
    id: normalizedId,
    instrumental: true,
    hasTranslation: false,
    lines: [],
  };
  if (!cacheKey) return emptyResult;

  const cached = lyricCache.get(cacheKey);
  if (cached) {
    if (Date.now() - cached.ts < LYRIC_CACHE_TTL_MS) {
      lyricCache.delete(cacheKey);
      lyricCache.set(cacheKey, cached);
      return cached.data;
    }
    lyricCache.delete(cacheKey);
  }

  try {
    const cookie = getCookie();
    const res = await callApiWithTimeout(api.lyric, { id: cacheKey, cookie });
    const body = res?.body || {};
    if (body.code !== undefined && body.code !== 200) {
      return {
        id: normalizedId,
        instrumental: false,
        hasTranslation: false,
        lines: [],
        transientError: true,
        error: String(body.message || body.msg || `NetEase lyric API returned code ${body.code}`),
        code: body.code,
      };
    }
    const mainLines = parseLrc(body.lrc?.lyric || '');
    const isInstrumental =
      body.nolyric === true ||
      mainLines.length === 0 ||
      (mainLines.length === 1 && /纯音乐/.test(mainLines[0].text));

    let data;
    if (isInstrumental) {
      data = {
        id: normalizedId,
        instrumental: true,
        hasTranslation: false,
        lines: [],
      };
    } else {
      const transLines = parseLrc(body.tlyric?.lyric || '');
      let hasTranslation = false;

      const lines = mainLines.map((line) => {
        if (!transLines.length) return { t: line.t, text: line.text };
        let best = null;
        let bestDiff = Infinity;
        for (const tr of transLines) {
          const diff = Math.abs(tr.t - line.t);
          if (diff <= 0.5 && diff < bestDiff) {
            bestDiff = diff;
            best = tr;
          }
          if (tr.t - line.t > 0.5) break;
        }
        if (best && best.text) {
          hasTranslation = true;
          return { t: line.t, text: line.text, trans: best.text };
        }
        return { t: line.t, text: line.text };
      });

      data = {
        id: normalizedId,
        instrumental: false,
        hasTranslation,
        lines,
      };
    }

    lyricCache.set(cacheKey, { ts: Date.now(), data });
    while (lyricCache.size > MAX_LYRIC_CACHE) {
      const oldest = lyricCache.keys().next().value;
      lyricCache.delete(oldest);
    }
    return data;
  } catch (err) {
    return {
      id: normalizedId,
      instrumental: false,
      hasTranslation: false,
      lines: [],
      transientError: true,
      error: String(err?.message || err || 'NetEase lyric API error'),
    };
  }
}

async function getLyricSnippet(songId, maxChars = 180) {
  const parsed = maxChars === undefined ? 180 : Number(maxChars);
  const limit = Number.isFinite(parsed) ? Math.max(0, Math.floor(parsed)) : 180;
  if (limit <= 0) return '';
  const lyric = await getSongLyric(songId);
  if (!lyric || lyric.transientError || lyric.instrumental || !Array.isArray(lyric.lines) || !lyric.lines.length) {
    return '';
  }

  const parts = [];
  let charCount = 0;
  for (const line of lyric.lines) {
    const cleaned = String(line?.text || '')
      .replace(LRC_TIME_RE, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned) continue;
    if (LYRIC_SNIPPET_CREDIT_RE.test(cleaned)) continue;
    if (/纯音乐|请欣赏/.test(cleaned)) continue;
    parts.push(cleaned);
    charCount += cleaned.length + 3;
    if (charCount >= limit + 40) break;
  }

  if (!parts.length) return '';
  return parts.join(' / ').slice(0, limit).trim();
}

// --- Read-Only Account Signals APIs (Phase 3) ---

let cachedRequestHelper = null;

function getNeteaseRequestHelper() {
  if (!cachedRequestHelper) {
    const request = require('@neteasecloudmusicapienhanced/api/util/request');
    const createOption = require('@neteasecloudmusicapienhanced/api/util/option');
    const { cookieToJson } = require('@neteasecloudmusicapienhanced/api/util');
    cachedRequestHelper = { request, createOption, cookieToJson };
  }
  return cachedRequestHelper;
}

function isOkBody(body) {
  return Boolean(body && typeof body === 'object' && Number(body.code) === 200);
}

function round1(num) {
  return Math.round(num * 10) / 10;
}

function parseRatioValue(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? { value: raw, hasPercent: false } : null;
  }
  const str = String(raw).trim();
  if (!str) return null;
  const hasPercent = str.endsWith('%');
  const num = Number(hasPercent ? str.slice(0, -1).trim() : str);
  return Number.isFinite(num) ? { value: num, hasPercent } : null;
}

function normalizePercentRatios(entries, { forceFraction = null } = {}) {
  if (!Array.isArray(entries) || !entries.length) return [];
  const validRatios = entries.filter((e) => e._ratio && e._ratio.value >= 0);
  if (validRatios.length > 0) {
    const maxVal = Math.max(...validRatios.map((e) => e._ratio.value));
    const anyPercentSign = validRatios.some((e) => e._ratio.hasPercent);
    const isFraction =
      forceFraction !== null
        ? Boolean(forceFraction) && !anyPercentSign && maxVal <= 1
        : !anyPercentSign && maxVal > 0 && maxVal <= 1;
    return entries.map((e) => {
      const rawVal = e._ratio ? e._ratio.value : 0;
      const pct = isFraction ? rawVal * 100 : rawVal;
      return { ...e, ratio: Math.max(0, round1(pct)) };
    });
  }
  const totalWeight = entries.reduce((acc, e) => acc + (e._weight > 0 ? e._weight : 0), 0);
  return entries.map((e) => ({
    ...e,
    ratio: totalWeight > 0 && e._weight > 0 ? round1((e._weight / totalWeight) * 100) : 0,
  }));
}

function durationToHours(raw) {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return 0;
  // NetEase listen_data_report returns duration in seconds (values > 1 year in seconds are treated as ms)
  const hours = num > 31622400 ? num / 3600000 : num / 3600;
  return round1(hours);
}

function minutesToHours(raw) {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return round1(num / 60);
}

const TIME_SLOT_DEFS = [
  { slot: 'dawn', label: '清晨', re: /清晨|早晨|早间|黎明|dawn|early[_\s-]?morning/i },
  { slot: 'morning', label: '上午', re: /上午|早上|morning/i },
  { slot: 'noon', label: '午间', re: /中午|午间|正午|noon|midday/i },
  { slot: 'afternoon', label: '午后', re: /午后|下午|afternoon/i },
  { slot: 'night', label: '深夜', re: /深夜|凌晨|半夜|午夜|夜晚|夜里|deep[_\s-]?night|late[_\s-]?night|midnight/i },
  { slot: 'evening', label: '晚间', re: /傍晚|晚间|晚上|黄昏|evening|\bnight\b/i },
];

function canonicalTimeSlot(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  for (const def of TIME_SLOT_DEFS) {
    if (def.re.test(text)) return { slot: def.slot, label: def.label };
  }
  return { slot: text.toLowerCase(), label: text };
}

function hourToTimeSlot(hour) {
  const h = ((Math.floor(Number(hour)) % 24) + 24) % 24;
  if (h >= 5 && h < 8) return { slot: 'dawn', label: '清晨' };
  if (h >= 8 && h < 12) return { slot: 'morning', label: '上午' };
  if (h >= 12 && h < 14) return { slot: 'noon', label: '午间' };
  if (h >= 14 && h < 18) return { slot: 'afternoon', label: '午后' };
  if (h >= 18 && h < 22) return { slot: 'evening', label: '晚间' };
  return { slot: 'night', label: '深夜' };
}

const NAMED_RATIO_METADATA_KEYS = new Set([
  'songid',
  'sections',
  'songitems',
  'songname',
  'picurl',
  'blocktype',
  'genreid',
  'genrename',
  'secondgenrename',
  'genreenglishname',
  'type',
  'title',
  'subtitle',
  'buttontext',
  'id',
  'userid',
  'styleid',
  'languageid',
  'langid',
  'starttime',
  'endtime',
  'text',
  'url',
]);

const TIME_SLOT_METADATA_KEYS = new Set([
  'playduration',
  'listendays',
  'blocktype',
  'sections',
  'playcount',
  'songcount',
  'listensongcount',
  'totalcount',
  'totaltime',
  'avgtime',
  'starttime',
  'endtime',
  'type',
  'title',
  'subtitle',
  'buttontext',
  'picurl',
  'userid',
  'circletimeperioddurations',
]);

function extractNamedRatioName(item) {
  if (!item || typeof item !== 'object') return '';
  const nestedTag =
    typeof item.tag === 'string'
      ? item.tag
      : item.tag && typeof item.tag === 'object'
        ? item.tag.tagName ?? item.tag.name
        : '';
  const nestedStyle =
    typeof item.style === 'string'
      ? item.style
      : item.style && typeof item.style === 'object'
        ? item.style.styleName ?? item.style.tagName ?? item.style.name
        : '';
  const nestedLang =
    typeof item.lang === 'string'
      ? item.lang
      : item.lang && typeof item.lang === 'object'
        ? item.lang.langName ?? item.lang.name
        : '';
  const candidates = [
    item.name,
    item.tagName,
    item.styleName,
    item.genreName,
    item.secondGenreName,
    item.genreEnglishName,
    item.langName,
    item.languageName,
    item.language,
    item.genre,
    item.label,
    item.title,
    nestedTag,
    nestedStyle,
    nestedLang,
  ];
  for (const cand of candidates) {
    if (cand === undefined || cand === null) continue;
    const text = String(cand).trim();
    if (text) return text;
  }
  return '';
}

function normalizeNamedRatioList(rawList) {
  if (!rawList) return [];
  let source = rawList;
  if (source && typeof source === 'object' && !Array.isArray(source)) {
    const unwrapped =
      source.sections ??
      source.list ??
      source.items ??
      source.styleList ??
      source.styles ??
      source.topStyles ??
      source.genres ??
      source.topGenres ??
      source.tagList ??
      source.langList ??
      source.languageList ??
      source.languages ??
      source.topLanguages ??
      source.data;
    if (Array.isArray(unwrapped)) {
      source = unwrapped;
    } else if (
      !('sections' in source) &&
      !('blockType' in source) &&
      extractNamedRatioName(source)
    ) {
      source = [source];
    }
  }
  const rows = [];
  if (Array.isArray(source)) {
    for (const item of source) {
      if (!item || typeof item !== 'object') continue;
      const name = extractNamedRatioName(item);
      if (!name) continue;
      const ratio = parseRatioValue(
        item.ratio ?? item.percent ?? item.percentage ?? item.rate ?? item.proportion ?? item.scale
      );
      const weight =
        Number(
          item.duration ??
            item.listenDuration ??
            item.listenTime ??
            item.time ??
            item.count ??
            item.playCount ??
            item.songCount ??
            item.value ??
            0
        ) || 0;
      if (ratio === null && weight <= 0) continue;
      rows.push({ name, _ratio: ratio, _weight: weight });
    }
  } else if (typeof source === 'object') {
    const plainVals = Object.values(source).filter((v) => typeof v === 'number' && Number.isFinite(v));
    const maxPlain = plainVals.length ? Math.max(...plainVals) : 0;
    for (const [key, val] of Object.entries(source)) {
      const name = String(key || '').trim();
      if (!name || NAMED_RATIO_METADATA_KEYS.has(name.toLowerCase())) continue;
      if (val === null || val === undefined || Array.isArray(val)) continue;
      if (typeof val === 'object') {
        const ratio = parseRatioValue(
          val.ratio ?? val.percent ?? val.percentage ?? val.rate ?? val.proportion ?? val.scale
        );
        const weight =
          Number(
            val.duration ??
              val.listenDuration ??
              val.listenTime ??
              val.time ??
              val.count ??
              val.playCount ??
              val.songCount ??
              val.value ??
              0
          ) || 0;
        if (ratio === null && weight <= 0) continue;
        rows.push({ name, _ratio: ratio, _weight: weight });
      } else if (typeof val === 'number' || typeof val === 'string') {
        const ratio = maxPlain > 100 && typeof val === 'number' ? null : parseRatioValue(val);
        const weight = Number(val) || 0;
        if (ratio === null && weight <= 0) continue;
        rows.push({ name, _ratio: ratio, _weight: weight });
      }
    }
  }
  return normalizePercentRatios(rows)
    .map(({ name, ratio }) => ({ name, ratio }))
    .filter((item) => item.name)
    .sort((a, b) => b.ratio - a.ratio);
}

function normalizeTimeSlots(rawSlots, totalHours = 0, { durationUnit = 'auto' } = {}) {
  if (!rawSlots) return [];
  let source = rawSlots;
  let effectiveUnit = durationUnit;
  if (source && typeof source === 'object' && !Array.isArray(source)) {
    if (Array.isArray(source.circleTimePeriodDurations) && source.circleTimePeriodDurations.length > 0) {
      source = source.circleTimePeriodDurations;
      if (effectiveUnit === 'auto') effectiveUnit = 'minutes';
    } else {
      const unwrapped =
        source.listenTimeDistribution ??
        source.timeDistribution ??
        source.distribution ??
        source.timeSlots ??
        source.slots ??
        source.periodList ??
        source.hourDistribution ??
        source.list ??
        source.items ??
        source.data;
      if (unwrapped && (Array.isArray(unwrapped) || typeof unwrapped === 'object')) {
        source = unwrapped;
      }
    }
  }
  const entries = [];

  if (Array.isArray(source)) {
    // Handle 24-hour bucket arrays like [{ hour: 14, duration: 3600 }, ...]
    const looksHourly =
      source.length > 0 &&
      source.every(
        (item) =>
          item &&
          typeof item === 'object' &&
          item.hour !== undefined &&
          item.slot === undefined &&
          item.period === undefined &&
          item.name === undefined
      );

    if (looksHourly) {
      const grouped = new Map();
      for (const item of source) {
        const mapped = hourToTimeSlot(item.hour);
        const rawMin = item.listenTime ?? item.minutes ?? item.listenMinutes;
        const val =
          Number(
            item.duration ?? item.listenDuration ?? rawMin ?? item.count ?? item.value ?? item.ratio ?? 0
          ) || 0;
        if (val <= 0) continue;
        const prev = grouped.get(mapped.slot) || { ...mapped, weight: 0, seconds: 0, minutes: 0 };
        prev.weight += val;
        if (item.duration !== undefined || item.listenDuration !== undefined) {
          if (effectiveUnit === 'minutes') prev.minutes += Number(item.duration ?? item.listenDuration) || 0;
          else prev.seconds += Number(item.duration ?? item.listenDuration) || 0;
        } else if (rawMin !== undefined) {
          prev.minutes += Number(rawMin) || 0;
        }
        grouped.set(mapped.slot, prev);
      }
      for (const g of grouped.values()) {
        entries.push({
          slot: g.slot,
          label: g.label,
          hours: g.seconds > 0 ? durationToHours(g.seconds) : g.minutes > 0 ? minutesToHours(g.minutes) : 0,
          _ratio: null,
          _weight: g.weight,
        });
      }
    } else {
      const groupedBySlot = new Map();
      for (const item of source) {
        if (!item || typeof item !== 'object') continue;
        const rawSlotName = String(
          item.label ??
            item.name ??
            item.period ??
            item.slot ??
            item.timeSlot ??
            item.timePeriod ??
            item.desc ??
            item.type ??
            item.key ??
            item.timeType ??
            item.bucket ??
            item.code ??
            item.title ??
            ''
        ).trim();
        if (!rawSlotName || TIME_SLOT_METADATA_KEYS.has(rawSlotName.toLowerCase())) continue;
        const mapped = canonicalTimeSlot(rawSlotName);
        if (!mapped) continue;
        const ratio = parseRatioValue(
          item.ratio ?? item.percent ?? item.percentage ?? item.rate ?? item.proportion ?? item.scale
        );
        const rawDur = item.duration ?? item.listenDuration ?? item.time;
        const rawMin = item.listenTime ?? item.minutes ?? item.listenMinutes;
        const explicitHours = Number(item.hours);
        const durHours =
          Number.isFinite(explicitHours) && explicitHours > 0
            ? round1(explicitHours)
            : rawDur !== undefined
              ? effectiveUnit === 'minutes'
                ? minutesToHours(rawDur)
                : durationToHours(rawDur)
              : minutesToHours(rawMin);
        const weight = Number(rawDur ?? rawMin ?? item.hours ?? item.value ?? item.count ?? 0) || 0;
        if (ratio === null && weight <= 0 && durHours <= 0) continue;
        const existing = groupedBySlot.get(mapped.slot);
        if (existing) {
          existing._weight += weight;
          existing._rawMinutes += effectiveUnit === 'minutes' && rawDur !== undefined ? Number(rawDur) || 0 : Number(rawMin) || 0;
          existing._rawSeconds += effectiveUnit !== 'minutes' && rawDur !== undefined ? Number(rawDur) || 0 : 0;
          if (existing._ratio && ratio) {
            existing._ratio = {
              value: existing._ratio.value + ratio.value,
              hasPercent: existing._ratio.hasPercent || ratio.hasPercent,
            };
          } else if (!existing._ratio && ratio) {
            existing._ratio = ratio;
          }
          existing.hours =
            existing._rawSeconds > 0
              ? durationToHours(existing._rawSeconds)
              : existing._rawMinutes > 0
                ? minutesToHours(existing._rawMinutes)
                : round1(existing.hours + durHours);
        } else {
          groupedBySlot.set(mapped.slot, {
            slot: mapped.slot,
            label: mapped.label,
            hours: durHours,
            _ratio: ratio,
            _weight: weight,
            _rawMinutes: effectiveUnit === 'minutes' && rawDur !== undefined ? Number(rawDur) || 0 : Number(rawMin) || 0,
            _rawSeconds: effectiveUnit !== 'minutes' && rawDur !== undefined ? Number(rawDur) || 0 : 0,
          });
        }
      }
      for (const g of groupedBySlot.values()) {
        entries.push({
          slot: g.slot,
          label: g.label,
          hours: g.hours,
          _ratio: g._ratio,
          _weight: g._weight,
        });
      }
    }
  } else if (typeof source === 'object') {
    const keys = Object.keys(source);
    const looksHourlyMap =
      keys.length > 0 &&
      keys.every((k) => /^\d{1,2}$/.test(k) && Number(k) >= 0 && Number(k) <= 23);

    if (looksHourlyMap) {
      const grouped = new Map();
      for (const [k, rawVal] of Object.entries(source)) {
        const mapped = hourToTimeSlot(Number(k));
        const rawMin =
          rawVal && typeof rawVal === 'object'
            ? rawVal.listenTime ?? rawVal.minutes ?? rawVal.listenMinutes
            : undefined;
        const val =
          rawVal && typeof rawVal === 'object'
            ? Number(
                rawVal.duration ??
                  rawVal.listenDuration ??
                  rawMin ??
                  rawVal.count ??
                  rawVal.value ??
                  rawVal.ratio ??
                  0
              ) || 0
            : Number(rawVal) || 0;
        if (val <= 0) continue;
        const prev = grouped.get(mapped.slot) || { ...mapped, weight: 0, seconds: 0, minutes: 0 };
        prev.weight += val;
        if (rawVal && typeof rawVal === 'object' && (rawVal.duration !== undefined || rawVal.listenDuration !== undefined)) {
          if (effectiveUnit === 'minutes') prev.minutes += Number(rawVal.duration ?? rawVal.listenDuration) || 0;
          else prev.seconds += Number(rawVal.duration ?? rawVal.listenDuration) || 0;
        } else if (rawMin !== undefined) {
          prev.minutes += Number(rawMin) || 0;
        }
        grouped.set(mapped.slot, prev);
      }
      for (const g of grouped.values()) {
        entries.push({
          slot: g.slot,
          label: g.label,
          hours: g.seconds > 0 ? durationToHours(g.seconds) : g.minutes > 0 ? minutesToHours(g.minutes) : 0,
          _ratio: null,
          _weight: g.weight,
        });
      }
    } else {
      const plainNums = Object.values(source).filter((v) => typeof v === 'number' && Number.isFinite(v));
      const maxPlain = plainNums.length ? Math.max(...plainNums) : 0;
      for (const [key, val] of Object.entries(source)) {
        const cleanKey = String(key || '').trim();
        if (!cleanKey || TIME_SLOT_METADATA_KEYS.has(cleanKey.toLowerCase())) continue;
        if (val === null || val === undefined || Array.isArray(val)) continue;
        const mapped = canonicalTimeSlot(cleanKey);
        if (!mapped) continue;
        if (typeof val === 'object') {
          const ratio = parseRatioValue(
            val.ratio ?? val.percent ?? val.percentage ?? val.rate ?? val.proportion ?? val.scale
          );
          const rawDur = val.duration ?? val.listenDuration ?? val.time;
          const rawMin = val.listenTime ?? val.minutes ?? val.listenMinutes;
          const explicitHours = Number(val.hours);
          const hours =
            Number.isFinite(explicitHours) && explicitHours > 0
              ? round1(explicitHours)
              : rawDur !== undefined
                ? effectiveUnit === 'minutes'
                  ? minutesToHours(rawDur)
                  : durationToHours(rawDur)
                : minutesToHours(rawMin);
          const weight = Number(rawDur ?? rawMin ?? val.hours ?? val.value ?? val.count ?? 0) || 0;
          if (ratio === null && weight <= 0 && hours <= 0) continue;
          entries.push({ slot: mapped.slot, label: mapped.label, hours, _ratio: ratio, _weight: weight });
        } else if (typeof val === 'number' || typeof val === 'string') {
          const ratio = maxPlain > 100 && typeof val === 'number' ? null : parseRatioValue(val);
          const weight = Number(val) || 0;
          if (ratio === null && weight <= 0) continue;
          entries.push({ slot: mapped.slot, label: mapped.label, hours: 0, _ratio: ratio, _weight: weight });
        }
      }
    }
  }

  return normalizePercentRatios(entries)
    .map(({ slot, label, ratio, hours }) => ({
      slot,
      label,
      ratio,
      hours: hours > 0 ? hours : totalHours > 0 && ratio > 0 ? round1((totalHours * ratio) / 100) : 0,
    }))
    .filter((item) => item.ratio > 0 || item.hours > 0)
    .sort((a, b) => b.ratio - a.ratio);
}

function extractArtistText(rawVal) {
  if (!rawVal) return '';
  if (typeof rawVal === 'string') return rawVal.trim();
  if (Array.isArray(rawVal)) {
    return rawVal
      .map((item) => extractArtistText(item))
      .filter(Boolean)
      .join(' / ');
  }
  if (typeof rawVal === 'object') {
    return String(rawVal.artistName ?? rawVal.name ?? rawVal.nickName ?? '').trim();
  }
  return '';
}

function normalizeTopSong(rawTop) {
  if (!rawTop || typeof rawTop !== 'object') return null;
  let target = rawTop;
  if (Array.isArray(target.sections)) {
    const favSection =
      target.sections.find((s) => s && String(s.type || '').trim().toLowerCase() === 'favoritesong') ||
      target.sections.find((s) => s && (s.songName || s.name || s.songId || s.song || s.songInfo || s.music));
    if (!favSection || typeof favSection !== 'object') return null;
    target = favSection;
  } else if (
    target.songName == null &&
    target.name == null &&
    !target.song &&
    !target.songInfo &&
    !target.music
  ) {
    const inner =
      target.topSong ||
      target.mostPlayedSong ||
      target.favoriteSong ||
      target.info ||
      (Array.isArray(target.songList) && target.songList[0]) ||
      (Array.isArray(target.list) && target.list[0]) ||
      (Array.isArray(target.songs) && target.songs[0]);
    if (!inner || typeof inner !== 'object') return null;
    target = inner;
  }
  const songObj = target.song || target.songInfo || target.music || null;
  let playCount =
    Number(
      target.playCount ??
        target.count ??
        target.times ??
        target.listenCount ??
        target.listenTimes ??
        target.playTimes ??
        songObj?.playCount ??
        songObj?.listenCount ??
        0
    ) || 0;
  if (!(playCount > 0) && typeof target.text === 'string') {
    const countMatch = target.text.match(/(\d+)\s*次/) || target.text.match(/^\s*(\d+)\s*$/);
    if (countMatch) {
      playCount = Number(countMatch[1]) || 0;
    }
  }
  if (songObj && typeof songObj === 'object' && (songObj.id != null || songObj.name || songObj.songName)) {
    const norm = normalizeSong({
      ...songObj,
      name: songObj.name ?? songObj.songName,
    });
    return {
      id: norm.id ?? null,
      name: norm.name,
      artist: norm.artist,
      playCount,
    };
  }
  const name = String(target.songName ?? target.name ?? target.title ?? '').trim();
  if (!name) return null;
  const artist =
    extractArtistText(target.artistName) ||
    extractArtistText(target.artist) ||
    extractArtistText(target.artists) ||
    extractArtistText(target.artistList) ||
    extractArtistText(target.ar) ||
    extractArtistText(target.singerName) ||
    '未知歌手';
  return {
    id: target.songId ?? target.id ?? null,
    name,
    artist,
    playCount,
  };
}

function parseListenReport(body, type = 'month') {
  if (!isOkBody(body)) return null;
  const data = body.data;
  if (!data || typeof data !== 'object') return null;

  const normalizedType = type === 'week' ? 'week' : type === 'year' ? 'year' : 'month';
  const base = data.baseInfo || data.summary || data.listenInfo || {};
  const pref = data.preference || data.styleInfo || {};
  const habit = data.habit || data.timeInfo || {};
  const timeBlock = data.listenTimeBlock && typeof data.listenTimeBlock === 'object' ? data.listenTimeBlock : {};
  const wallpaperBlock = data.wallpaperBlock && typeof data.wallpaperBlock === 'object' ? data.wallpaperBlock : {};
  const distBlock = data.listenTimeDistributionBlock ?? null;
  const distObj = distBlock && typeof distBlock === 'object' ? distBlock : {};
  const styleBlock = data.topStyleBlock ?? null;
  const langBlock = data.topLanguageBlock ?? null;
  const songBlock = data.topSongBlock ?? null;

  const explicitHours = Number(
    data.totalHours ??
      data.listenHours ??
      timeBlock.totalHours ??
      timeBlock.listenHours ??
      wallpaperBlock.totalHours ??
      wallpaperBlock.listenHours ??
      base.totalHours ??
      base.listenHours
  );
  const blockMinutes =
    timeBlock.playDuration ??
    timeBlock.listenTime ??
    timeBlock.totalListenTime ??
    timeBlock.totalTime ??
    timeBlock.time ??
    timeBlock.minutes ??
    timeBlock.listenMinutes ??
    wallpaperBlock.playDuration ??
    wallpaperBlock.listenTime ??
    wallpaperBlock.totalListenTime ??
    wallpaperBlock.totalTime ??
    wallpaperBlock.minutes;
  const durationHours = durationToHours(
    data.listenDuration ??
      data.totalListenDuration ??
      data.totalDuration ??
      data.duration ??
      data.listenTime ??
      timeBlock.listenDuration ??
      timeBlock.totalDuration ??
      base.listenDuration ??
      base.totalDuration
  );
  const totalHours =
    Number.isFinite(explicitHours) && explicitHours > 0
      ? round1(explicitHours)
      : durationHours > 0
        ? durationHours
        : minutesToHours(blockMinutes);

  const listenDays = Math.max(
    0,
    Math.floor(
      Number(
        data.listenDays ??
          data.activeDays ??
          data.days ??
          data.listenDayCount ??
          distObj.listenDays ??
          distObj.activeDays ??
          distObj.days ??
          distObj.listenDayCount ??
          timeBlock.listenDays ??
          timeBlock.activeDays ??
          timeBlock.days ??
          timeBlock.listenDayCount ??
          wallpaperBlock.listenDays ??
          wallpaperBlock.activeDays ??
          wallpaperBlock.days ??
          base.listenDays ??
          0
      ) || 0
    )
  );
  const explicitAvg = Number(
    data.avgDailyHours ?? timeBlock.avgDailyHours ?? wallpaperBlock.avgDailyHours ?? base.avgDailyHours
  );
  const avgMinutes = Number(
    timeBlock.avgListenTime ?? timeBlock.avgDailyTime ?? timeBlock.avgTime ?? wallpaperBlock.avgListenTime
  );
  const avgDailyHours =
    Number.isFinite(explicitAvg) && explicitAvg > 0
      ? round1(explicitAvg)
      : Number.isFinite(avgMinutes) && avgMinutes > 0
        ? minutesToHours(avgMinutes)
        : totalHours > 0 && listenDays > 0
          ? round1(totalHours / listenDays)
          : 0;

  const playCount = Math.max(
    0,
    Math.floor(
      Number(
        data.playCount ??
          data.listenSongCount ??
          data.songCount ??
          data.totalCount ??
          timeBlock.playCount ??
          timeBlock.listenSongCount ??
          timeBlock.songCount ??
          timeBlock.totalCount ??
          wallpaperBlock.playCount ??
          wallpaperBlock.listenSongCount ??
          wallpaperBlock.songCount ??
          wallpaperBlock.listenCount ??
          base.playCount ??
          base.songCount ??
          0
      ) || 0
    )
  );

  const explicitTopTimeSlots =
    data.timeSlots ??
    data.timeSlot ??
    data.timeDistribution ??
    data.periodList ??
    data.periodStat ??
    data.listenPeriod ??
    data.listenTimeDistribution ??
    data.listenTimeSlot ??
    data.dayTimeDistribution ??
    data.hourDistribution ??
    null;

  const circleSlots =
    Array.isArray(timeBlock.circleTimePeriodDurations) && timeBlock.circleTimePeriodDurations.length > 0
      ? timeBlock.circleTimePeriodDurations
      : null;

  let timeSlots = [];
  if (explicitTopTimeSlots) {
    timeSlots = normalizeTimeSlots(explicitTopTimeSlots, totalHours);
  } else if (circleSlots) {
    timeSlots = normalizeTimeSlots(circleSlots, totalHours, { durationUnit: 'minutes' });
  }
  if (!timeSlots.length) {
    const fallbackSlots = distBlock ?? habit.timeSlots ?? habit.timeDistribution ?? habit.periodList ?? null;
    if (fallbackSlots) {
      timeSlots = normalizeTimeSlots(fallbackSlots, totalHours);
    }
  }

  const rawGenres =
    data.topGenres ??
    data.genres ??
    data.styleList ??
    data.styles ??
    data.genreList ??
    data.styleStat ??
    data.musicStyle ??
    data.tagList ??
    styleBlock ??
    pref.topGenres ??
    pref.genres ??
    pref.styleList ??
    wallpaperBlock.topStyles ??
    wallpaperBlock.styleList ??
    [];

  const rawLanguages =
    data.topLanguages ??
    data.languages ??
    data.langList ??
    data.languageList ??
    data.languageStat ??
    data.langs ??
    langBlock ??
    pref.topLanguages ??
    pref.languages ??
    pref.langList ??
    wallpaperBlock.topLanguages ??
    wallpaperBlock.langList ??
    [];

  const rawTopSong =
    data.topSong ??
    data.mostPlayedSong ??
    data.favoriteSong ??
    data.maxPlaySong ??
    data.repeatSong ??
    data.songStat?.topSong ??
    songBlock ??
    wallpaperBlock.topSong ??
    null;

  return {
    type: normalizedType,
    startTime: Number(data.startTime ?? base.startTime ?? 0) || 0,
    endTime: Number(data.endTime ?? base.endTime ?? 0) || 0,
    listenDays,
    totalHours,
    avgDailyHours,
    playCount,
    timeSlots,
    topGenres: normalizeNamedRatioList(rawGenres),
    topLanguages: normalizeNamedRatioList(rawLanguages),
    topSong: normalizeTopSong(rawTopSong),
  };
}

async function getUserRecord(uid, type = 0) {
  const targetUid = uid ?? state.getUser()?.uid;
  if (targetUid === undefined || targetUid === null || String(targetUid).trim() === '') {
    return [];
  }
  const normalizedType = Number(type) === 1 ? 1 : 0;
  try {
    const cookie = getCookie();
    const res = await callApiWithTimeout(api.user_record, {
      uid: targetUid,
      type: normalizedType,
      cookie,
    });
    const body = res?.body;
    if (!isOkBody(body)) return [];
    const rawList = normalizedType === 1 ? body.weekData : body.allData;
    if (!Array.isArray(rawList)) return [];
    const results = [];
    for (const item of rawList) {
      if (!item || !item.song || item.song.id === undefined || item.song.id === null) continue;
      results.push({
        song: normalizeSong(item.song),
        score: Number(item.score) || 0,
        playCount: Number(item.playCount) || 0,
      });
    }
    return results;
  } catch {
    return [];
  }
}

async function getRecentSongs(limit = 300) {
  const cap = Math.max(1, Math.min(300, Math.floor(Number(limit) || 300)));
  try {
    const cookie = getCookie();
    const res = await callApiWithTimeout(api.record_recent_song, { limit: cap, cookie });
    const body = res?.body;
    if (!isOkBody(body)) return [];
    const rawList = Array.isArray(body.data?.list) ? body.data.list : [];
    const results = [];
    for (const item of rawList) {
      const rawSong = item?.data || item?.song || (item?.id != null ? item : null);
      if (!rawSong || rawSong.id === undefined || rawSong.id === null) continue;
      results.push({
        song: normalizeSong(rawSong),
        playTime: Number(item?.playTime) || 0,
      });
      if (results.length >= cap) break;
    }
    return results;
  } catch {
    return [];
  }
}

async function getStylePreference() {
  try {
    const cookie = getCookie();
    const res = await callApiWithTimeout(api.style_preference, { cookie });
    const body = res?.body;
    if (!isOkBody(body)) return [];
    const rawList =
      (Array.isArray(body.data?.tagPreferenceVos) && body.data.tagPreferenceVos) ||
      (Array.isArray(body.data?.tags) && body.data.tags) ||
      (Array.isArray(body.data?.list) && body.data.list) ||
      [];
    if (!rawList.length) return [];

    const parentParsedRatios = rawList
      .map((item) => parseRatioValue(item?.ratio ?? item?.percent ?? item?.rate))
      .filter((r) => r && r.value >= 0);
    const parentMax = parentParsedRatios.length ? Math.max(...parentParsedRatios.map((r) => r.value)) : 0;
    const parentAnyPct = parentParsedRatios.some((r) => r.hasPercent);
    const parentIsFraction = !parentAnyPct && parentMax > 0 && parentMax <= 1;

    const draft = [];
    for (const item of rawList) {
      if (!item || typeof item !== 'object') continue;
      const tagName = String(item.tagName ?? item.name ?? '').trim();
      if (!tagName) continue;
      const tagId = Number(item.tagId ?? item.id) || 0;
      const explicitSubs = item.childrenTags || item.subTags || item.childTags || item.children;
      const tagCatalog = Array.isArray(body.data?.tags) ? body.data.tags : null;
      const matchedCatalogTag =
        tagCatalog && Array.isArray(body.data?.tagPreferenceVos)
          ? tagCatalog.find(
              (t) =>
                t &&
                ((tagId > 0 && Number(t.tagId ?? t.id) === tagId) ||
                  (tagName && String(t.tagName ?? t.name ?? '').trim() === tagName))
            )
          : null;
      const catalogChildren = matchedCatalogTag
        ? matchedCatalogTag.childrenTags ||
          matchedCatalogTag.subTags ||
          matchedCatalogTag.childTags ||
          matchedCatalogTag.children
        : null;
      const flatCatalogChildren =
        tagCatalog && Array.isArray(body.data?.tagPreferenceVos) && tagId > 0
          ? tagCatalog.filter((t) => t && Number(t.parentTagId ?? t.parentId) === tagId)
          : [];
      const rawSubs =
        Array.isArray(explicitSubs) && explicitSubs.length
          ? explicitSubs
          : Array.isArray(catalogChildren) && catalogChildren.length
            ? catalogChildren
            : flatCatalogChildren;
      const subDraft = [];
      for (const sub of Array.isArray(rawSubs) ? rawSubs : []) {
        if (typeof sub === 'string') {
          const clean = sub.trim();
          if (clean) subDraft.push({ tagId: 0, tagName: clean, _ratio: null, _weight: 0 });
        } else if (sub && typeof sub === 'object') {
          const subName = String(sub.tagName ?? sub.name ?? sub.styleName ?? '').trim();
          if (!subName) continue;
          subDraft.push({
            tagId: Number(sub.tagId ?? sub.id) || 0,
            tagName: subName,
            _ratio: parseRatioValue(sub.ratio ?? sub.percent ?? sub.rate),
            _weight: Number(sub.count ?? sub.value ?? 0) || 0,
          });
        }
      }
      const subTags = normalizePercentRatios(subDraft, { forceFraction: parentIsFraction }).map(
        ({ tagId: sid, tagName: sname, ratio }) => ({
          tagId: sid,
          tagName: sname,
          ratio,
        })
      );
      draft.push({
        tagId,
        tagName,
        subTags,
        _ratio: parseRatioValue(item.ratio ?? item.percent ?? item.rate),
        _weight: Number(item.count ?? item.value ?? 0) || 0,
      });
    }

    return normalizePercentRatios(draft, { forceFraction: parentIsFraction })
      .map(({ tagId, tagName, ratio, subTags }) => ({ tagId, tagName, ratio, subTags }))
      .sort((a, b) => b.ratio - a.ratio);
  } catch {
    return [];
  }
}

async function getListenReport(type = 'month') {
  const normalizedType = type === 'week' ? 'week' : type === 'year' ? 'year' : 'month';
  try {
    const cookie = getCookie();
    const res = await callApiWithTimeout(api.listen_data_report, { type: normalizedType, cookie });
    return parseListenReport(res?.body, normalizedType);
  } catch {
    return null;
  }
}

async function getFollowedArtists(limit = 100) {
  const cap = Math.max(1, Math.min(500, Math.floor(Number(limit) || 100)));
  const cookie = getCookie();
  const collected = [];
  const seen = new Set();
  const pageSize = Math.min(100, cap);
  let offset = 0;

  for (let page = 0; page < 10 && collected.length < cap; page++) {
    const reqLimit = Math.min(pageSize, cap - collected.length);
    try {
      const res = await callApiWithTimeout(api.artist_sublist, {
        limit: reqLimit,
        offset,
        cookie,
      });
      const body = res?.body;
      if (!isOkBody(body)) {
        if (page === 0) return [];
        break;
      }
      const batch = Array.isArray(body.data) ? body.data : [];
      if (!batch.length) break;
      offset += batch.length;
      for (const a of batch) {
        if (!a || a.id === undefined || a.id === null) continue;
        const idKey = String(a.id);
        if (seen.has(idKey)) continue;
        const name = String(a.name || '').trim();
        if (!name) continue;
        seen.add(idKey);
        collected.push({
          id: Number.isFinite(Number(a.id)) ? Number(a.id) : a.id,
          name,
          albumSize: Number(a.albumSize) || 0,
          mvSize: Number(a.mvSize) || 0,
        });
        if (collected.length >= cap) break;
      }
      if (!body.hasMore) break;
    } catch {
      if (page === 0) return [];
      break;
    }
  }

  return collected;
}

async function getRecentAlbums(limit = 30) {
  const cap = Math.max(1, Math.min(100, Math.floor(Number(limit) || 30)));
  try {
    const cookie = getCookie();
    const res = await callApiWithTimeout(api.record_recent_album, { limit: cap, cookie });
    const body = res?.body;
    if (!isOkBody(body)) return [];
    const rawList = Array.isArray(body.data?.list) ? body.data.list : [];
    const results = [];
    for (const item of rawList) {
      const al = item?.data || item?.album || (item?.id != null ? item : null);
      if (!al || al.id === undefined || al.id === null) continue;
      const artist =
        String(al.artist?.name || '').trim() ||
        (Array.isArray(al.artists) ? al.artists.map((a) => a?.name).filter(Boolean).join(' / ') : '') ||
        (typeof al.artist === 'string' ? al.artist.trim() : '') ||
        '未知歌手';
      results.push({
        id: Number.isFinite(Number(al.id)) ? Number(al.id) : al.id,
        name: String(al.name || '').trim() || '未知专辑',
        artist,
        playTime: Number(item?.playTime) || 0,
      });
      if (results.length >= cap) break;
    }
    return results;
  } catch {
    return [];
  }
}

function normalizeIdList(rawList) {
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(rawList) ? rawList : []) {
    const rawId = item && typeof item === 'object' ? item.id ?? item.songId ?? item.artistId : item;
    if (rawId === undefined || rawId === null) continue;
    const str = String(rawId).trim();
    if (!str || seen.has(str)) continue;
    seen.add(str);
    out.push(str);
  }
  return out;
}

async function getDislikeList({ requestFn } = {}) {
  const empty = { trackIds: [], artistIds: [] };
  const cookieStr = getCookie();
  let req;
  let createOption;
  let cookieToJson;
  try {
    const helper = getNeteaseRequestHelper();
    req = typeof requestFn === 'function' ? requestFn : helper.request;
    createOption = helper.createOption;
    cookieToJson = helper.cookieToJson;
  } catch {
    return empty;
  }

  const parsedCookie = typeof cookieStr === 'string' && cookieStr ? cookieToJson(cookieStr) : cookieStr || {};
  // Use eapi first and fall back to weapi; never invoke broken xeapi ("xeapi public key is missing").
  for (const cryptoMode of ['eapi', 'weapi']) {
    try {
      const options = createOption({ cookie: parsedCookie }, cryptoMode);
      const res = await callApiWithTimeout(
        (opts) => req('/api/music/dislike/get', {}, opts),
        options
      );
      const body = res?.body;
      if (!isOkBody(body)) continue;
      const data = body.data && typeof body.data === 'object' ? body.data : {};
      return {
        trackIds: normalizeIdList(data.songIdList ?? data.trackIds ?? data.songIds),
        artistIds: normalizeIdList(data.artistIdList ?? data.artistIds),
      };
    } catch {
      // Try next crypto mode
    }
  }

  return empty;
}

module.exports = {
  NON_MUSIC_PLAYLIST_RE,
  NETEASE_API_TIMEOUT_MS,
  MAX_URL_CACHE,
  callApiWithTimeout,
  createQrLogin,
  checkQrLogin,
  fetchLoginStatus,
  syncUserLibrary,
  getPlaylistTracksById,
  searchSongs,
  getSongUrl,
  isTrialOrUnavailable,
  getSongDetail,
  getSimilarSongs,
  getSimilarArtists,
  getArtistTopSongs,
  getRecommendSongs,
  getPersonalFm,
  getSongWikiSummary,
  parseSongWikiSummary,
  getArtistDesc,
  getArtistAlbums,
  getAlbum,
  searchAlbums,
  searchArtists,
  getSongLyric,
  getLyricSnippet,
  parseLrc,
  normalizeSong,
  getUserRecord,
  getRecentSongs,
  getStylePreference,
  getListenReport,
  parseListenReport,
  getFollowedArtists,
  getRecentAlbums,
  getDislikeList,
};
