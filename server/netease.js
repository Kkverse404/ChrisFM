const api = require('@neteasecloudmusicapienhanced/api');
const state = require('./state');

// Short in-memory cache so HTTP Range seeking doesn't spam NetEase API
const urlCache = new Map();
const URL_CACHE_TTL_MS = 10 * 60 * 1000;

function getCookie() {
  return state.getCookie();
}

async function createQrLogin() {
  const keyRes = await api.login_qr_key({ timestamp: Date.now() });
  const unikey = keyRes.body?.data?.unikey;
  if (!unikey) throw new Error('获取网易云二维码 key 失败');
  const qrRes = await api.login_qr_create({ key: unikey, qrimg: true, timestamp: Date.now() });
  return {
    key: unikey,
    qrurl: qrRes.body?.data?.qrurl || '',
    qrimg: qrRes.body?.data?.qrimg || '',
  };
}

async function checkQrLogin(key) {
  const res = await api.login_qr_check({ key, timestamp: Date.now() });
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
    avatarUrl: body.avatarUrl || '',
  };
}

async function fetchLoginStatus(cookieOverride) {
  const cookie = cookieOverride || getCookie();
  if (!cookie) return null;
  const res = await api.login_status({ cookie, timestamp: Date.now() });
  const profile = res.body?.data?.profile;
  if (!profile) return null;
  const user = {
    uid: profile.userId,
    nickname: profile.nickname,
    avatarUrl: profile.avatarUrl,
    signature: profile.signature || '',
    vipType: profile.vipType || 0,
  };
  state.setUser(user);
  return user;
}

function normalizeSong(s) {
  const artists = (s.ar || s.artists || []).map((a) => a.name).filter(Boolean);
  const al = s.al || s.album || {};
  return {
    id: s.id,
    name: s.name || '未知曲目',
    artist: artists.join(' / ') || '未知歌手',
    album: al.name || '',
    cover: (al.picUrl || '').replace(/^http:/, 'https:'),
    durationMs: s.dt || s.duration || 0,
    pop: s.pop ?? 0,
    publishTime: al.publishTime || s.publishTime || 0,
  };
}

const NON_MUSIC_PLAYLIST_RE = /英语磨耳朵|英语演讲|BBC|TED|听力|有声书|白噪音|助眠雨声/i;

async function fetchAllUserPlaylists(uid, cookie) {
  const rawPlaylists = [];
  const seenIds = new Set();
  const limit = 100;

  for (let offset = 0; offset < 300; offset += limit) {
    const plRes = await api.user_playlist({ uid, limit, offset, cookie });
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
      const trRes = await api.playlist_track_all({
        id: pl.id,
        limit,
        offset,
        cookie,
      });
      const tracks = trRes.body?.songs || [];
      if (!tracks.length) break;
      collected.push(...tracks);
      if (tracks.length < limit && (!pl.trackCount || offset + limit >= pl.trackCount)) {
        break;
      }
    } catch {
      // Preserve already fetched pages and skip inaccessible/failed page
      break;
    }
  }

  return collected;
}

async function syncUserLibrary() {
  const cookie = getCookie();
  let user = state.getUser();
  if (!user && cookie) user = await fetchLoginStatus(cookie);
  if (!user) throw new Error('请先扫码登录网易云音乐');

  const rawPlaylists = await fetchAllUserPlaylists(user.uid, cookie);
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
  state.setPlaylists(playlists);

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
  for (let i = 0; i < targetPlaylists.length; i += concurrency) {
    const chunk = targetPlaylists.slice(i, i + concurrency);
    const results = await Promise.all(
      chunk.map((pl) => fetchPlaylistTracks(pl, cookie).catch(() => []))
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
  const res = await api.cloudsearch({ keywords, type: 1, limit, cookie });
  const tracks = res.body?.result?.songs || [];
  return tracks.map(normalizeSong);
}

async function getSongUrl(id, forceRefresh = false) {
  const key = String(id);
  const cached = urlCache.get(key);
  if (!forceRefresh && cached && Date.now() - cached.ts < URL_CACHE_TTL_MS) {
    return cached.data;
  }

  const cookie = getCookie();
  // Use api.song_url (stable eapi) instead of song_url_v1 (which errors with missing xeapi key)
  for (const br of [320000, 128000]) {
    try {
      const res = await api.song_url({ id: key, br, cookie });
      const item = res.body?.data?.[0];
      if (item?.url) {
        const data = {
          id: Number(id),
          url: item.url,
          br: item.br || br,
          time: item.time || 0,
          freeTrialInfo: item.freeTrialInfo || null,
        };
        urlCache.set(key, { ts: Date.now(), data });
        return data;
      }
    } catch {
      // Try lower bitrate fallback
    }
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
  const res = await api.song_detail({ ids: Array.isArray(ids) ? ids.join(',') : String(ids), cookie });
  return (res.body?.songs || []).map(normalizeSong);
}

module.exports = {
  createQrLogin,
  checkQrLogin,
  fetchLoginStatus,
  syncUserLibrary,
  searchSongs,
  getSongUrl,
  isTrialOrUnavailable,
  getSongDetail,
  normalizeSong,
};
