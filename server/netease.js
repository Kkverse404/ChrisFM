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
const LRC_CREDIT_HEADER_RE = /^(作词|作曲|编曲|制作人|混音|录音|吉他|贝斯|鼓|词|曲)\s*[:：]/;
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
  const rawArtists = Array.isArray(s.ar || s.artists) ? s.ar || s.artists : [];
  const artists = rawArtists.map((a) => a?.name).filter(Boolean);
  const artistIds = rawArtists
    .map((a) => a?.id)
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
      return emptyResult;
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
  } catch {
    return emptyResult;
  }
}

async function getLyricSnippet(songId, maxChars = 180) {
  const parsed = maxChars === undefined ? 180 : Number(maxChars);
  const limit = Number.isFinite(parsed) ? Math.max(0, Math.floor(parsed)) : 180;
  if (limit <= 0) return '';
  const lyric = await getSongLyric(songId);
  if (!lyric || lyric.instrumental || !Array.isArray(lyric.lines) || !lyric.lines.length) {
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
};
