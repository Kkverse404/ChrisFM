/**
 * [INPUT]: 依赖 server/rotation.js 的冷却与加权抽样、server/distill.js 的四象限归一化、曲库 songs 与新歌池 discoveryPool
 * [OUTPUT]: 提供 playlistMatchesTarget / filterMoodMatchedSongs / buildCandidateSet
 * [POS]: 选曲候选名单唯一构造器，替换原固定步长抽样，输出带编号 ref（Lxx/Nxx）的双栏洗牌候选表
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

const rotation = require('./rotation');
const distill = require('./distill');
const netease = require('./netease');

const DEFAULT_LIBRARY_LIMIT = 70;
const MOOD_MATCH_RATIO = 0.72;
const MAX_PER_ARTIST = 2;
const MAX_CANDIDATE_TEXT_CHARS = 14000;

function getSongPlaylists(song) {
  const list = [];
  if (Array.isArray(song?.fromPlaylists)) list.push(...song.fromPlaylists);
  if (song?.fromPlaylist && !list.includes(song.fromPlaylist)) list.push(song.fromPlaylist);
  return list.filter(Boolean);
}

function isNonMusicSong(song) {
  const pls = getSongPlaylists(song);
  if (pls.length > 0 && pls.every((p) => netease.NON_MUSIC_PLAYLIST_RE.test(p))) return true;
  if (song?.name && netease.NON_MUSIC_PLAYLIST_RE.test(song.name)) return true;
  return false;
}

function playlistMatchesTarget(playlistName, lowerTargets) {
  const lp = String(playlistName || '').trim().toLowerCase();
  if (!lp) return false;
  return (lowerTargets || []).some((t) => {
    if (!t) return false;
    if (lp === t) return true;
    if (/^[a-z0-9]{1,2}$/.test(t)) return false;
    return lp.includes(t);
  });
}

function resolveEffectiveMood(mood, songs, moodQuads) {
  if (!mood || mood.quadrant === 'center') return null;
  const hasPlaylists = Array.isArray(mood.playlists) && mood.playlists.length > 0;
  const hasArtists = Array.isArray(mood.artists) && mood.artists.length > 0;
  if (hasPlaylists || hasArtists) return mood;

  if (Array.isArray(songs) && songs.length > 0) {
    const derived = moodQuads
      ? distill.normalizeMoodQuads(moodQuads)
      : distill.deriveMoodQuadsFromLibrary({ playlists: [], songs });
    const cornerKey =
      mood.key ||
      (mood.quadrant === 'surge'
        ? 'tl'
        : mood.quadrant === 'drive'
          ? 'tr'
          : mood.quadrant === 'tipsy'
            ? 'bl'
            : mood.quadrant === 'zen'
              ? 'br'
              : null);
    if (cornerKey && derived[cornerKey]) {
      return {
        ...mood,
        playlists: derived[cornerKey].playlists || [],
        artists: derived[cornerKey].artists || [],
      };
    }
  }
  return mood;
}

function filterMoodMatchedSongs(songs, mood) {
  if (!mood || mood.quadrant === 'center') return { matched: [], rest: songs.slice() };
  const lowerTargets = (mood.playlists || []).map((p) => String(p || '').trim().toLowerCase()).filter(Boolean);
  const artistTargets = new Set(
    (mood.artists || []).map((a) => String(a || '').trim().toLowerCase()).filter(Boolean)
  );
  if (!lowerTargets.length && !artistTargets.size) {
    return { matched: [], rest: songs.slice() };
  }

  const matched = [];
  const rest = [];
  for (const s of songs) {
    const pls = getSongPlaylists(s);
    const hitPl = lowerTargets.length > 0 && pls.some((pl) => playlistMatchesTarget(pl, lowerTargets));
    if (hitPl) {
      matched.push(s);
      continue;
    }
    if (artistTargets.size > 0 && s.artist) {
      const songArtists = rotation.splitArtists(s.artist);
      if (songArtists.some((a) => artistTargets.has(a))) {
        matched.push(s);
        continue;
      }
    }
    rest.push(s);
  }
  return { matched, rest };
}

function sampleWithArtistCap(items, targetCount, ctx, artistCounts, pickedIds, rng, maxPerArtist = MAX_PER_ARTIST) {
  if (!items.length || targetCount <= 0) return [];
  const eligible = items.filter((s) => s && s.id !== undefined && !pickedIds.has(String(s.id)));
  if (!eligible.length) return [];

  // Rank entire eligible pool by weighted random key so artist-cap skips never starve targetCount
  const ranked = rotation.weightedSample(
    eligible,
    eligible.length,
    (s) => Math.max(0.01, rotation.weightOf(s, ctx)),
    rng
  );

  const chosen = [];
  for (const s of ranked) {
    if (chosen.length >= targetCount) break;
    const idStr = String(s.id);
    if (pickedIds.has(idStr)) continue;
    const artists = rotation.splitArtists(s.artist);
    const primary = artists[0] || '';
    if (primary && (artistCounts.get(primary) || 0) >= maxPerArtist) continue;

    pickedIds.add(idStr);
    if (primary) artistCounts.set(primary, (artistCounts.get(primary) || 0) + 1);
    chosen.push(s);
  }
  return chosen;
}

function resolveDiscoveryLimit(discoveryMode, limits) {
  if (discoveryMode === 'library_only') return 0;
  if (limits && Number.isFinite(Number(limits.discovery))) {
    return Math.max(0, Math.floor(Number(limits.discovery)));
  }
  if (discoveryMode === 'explore') return 30;
  return 20;
}

function padRef(prefix, idx) {
  return `${prefix}${String(idx).padStart(2, '0')}`;
}

function formatLibraryLine(ref, track, ctx) {
  const pl = (Array.isArray(track.fromPlaylists) && track.fromPlaylists[0]) || track.fromPlaylist || '曲库';
  const rec = ctx?.stats?.[String(track.id)];
  const unplayedTag = !rec || !Number(rec.c) ? ' | 未播' : '';
  return `${ref} | ${track.name} - ${track.artist} | ${pl}${unplayedTag}`;
}

function formatDiscoveryLine(ref, track) {
  const srcMap = {
    similar: '情绪相似',
    daily: '日推新发现',
    fm: '私人漫游',
    search: '全站检索',
  };
  const tag = srcMap[track.discoverySource] || '新发现';
  return `${ref} | ${track.name} - ${track.artist} | ${tag}`;
}

function buildCandidateSet({
  songs = [],
  mood = null,
  moodQuads = null,
  rotationCtx = null,
  discoveryPool = [],
  discoveryMode = 'balanced',
  limits = {},
  rng = Math.random,
} = {}) {
  const ctx = rotationCtx || rotation.buildRotationContext({ plays: [], stats: {}, librarySize: songs.length });
  const libLimit = Math.max(
    0,
    Math.floor(Number.isFinite(Number(limits.library)) ? Number(limits.library) : DEFAULT_LIBRARY_LIMIT)
  );
  const discLimit = resolveDiscoveryLimit(discoveryMode, limits);

  // 1. Filter eligible library songs (exclude blocked IDs, hard-cooled artists, and non-music)
  const eligibleLib = (Array.isArray(songs) ? songs : []).filter((s) => {
    if (!s || s.id === undefined || s.id === null || !s.name) return false;
    if (isNonMusicSong(s)) return false;
    if (rotation.isBlocked(ctx, s)) return false;
    if (rotation.artistFactor(ctx, s) <= 0) return false;
    return true;
  });

  const artistCounts = new Map();
  const pickedIds = new Set();
  const effectiveMood = resolveEffectiveMood(mood, eligibleLib, moodQuads);

  let chosenLib = [];
  if (effectiveMood && effectiveMood.quadrant !== 'center') {
    const { matched, rest } = filterMoodMatchedSongs(eligibleLib, effectiveMood);
    const matchedTarget =
      libLimit <= 4 ? Math.min(matched.length, libLimit) : Math.min(matched.length, Math.round(libLimit * MOOD_MATCH_RATIO));
    const fromMatched = sampleWithArtistCap(matched, matchedTarget, ctx, artistCounts, pickedIds, rng);
    const remaining = Math.max(0, libLimit - fromMatched.length);
    const fromRest = sampleWithArtistCap(rest, remaining, ctx, artistCounts, pickedIds, rng);
    // If rest wasn't enough, top up from leftover matched songs
    const stillNeed = Math.max(0, libLimit - fromMatched.length - fromRest.length);
    const extraMatched = stillNeed > 0 ? sampleWithArtistCap(matched, stillNeed, ctx, artistCounts, pickedIds, rng) : [];
    chosenLib = [...fromMatched, ...fromRest, ...extraMatched];
  } else {
    chosenLib = sampleWithArtistCap(eligibleLib, libLimit, ctx, artistCounts, pickedIds, rng);
  }

  chosenLib = rotation.shuffle(chosenLib, rng);

  // 2. Build discovery lane (skipped in library_only mode)
  let chosenDisc = [];
  if (discLimit > 0 && Array.isArray(discoveryPool) && discoveryPool.length > 0) {
    const discArtistCounts = new Map();
    const discPickedIds = new Set(pickedIds);
    const eligibleDisc = discoveryPool.filter((s) => {
      if (!s || s.id === undefined || s.id === null || !s.name) return false;
      if (discPickedIds.has(String(s.id))) return false;
      if (isNonMusicSong(s)) return false;
      if (rotation.isBlocked(ctx, s)) return false;
      if (rotation.artistFactor(ctx, s) <= 0) return false;
      return true;
    });
    chosenDisc = sampleWithArtistCap(eligibleDisc, discLimit, ctx, discArtistCounts, discPickedIds, rng);
    chosenDisc = rotation.shuffle(chosenDisc, rng);
  }

  // 3. Assign refs & build unified lookup map
  const byRef = new Map();
  const library = chosenLib.map((track, i) => {
    const ref = padRef('L', i + 1);
    const normalized = { ...track, isDiscovery: false };
    byRef.set(ref, normalized);
    return { ref, track: normalized };
  });

  const discovery = chosenDisc.map((track, i) => {
    const ref = padRef('N', i + 1);
    const normalized = { ...track, isDiscovery: true, discoverySource: track.discoverySource || 'similar' };
    byRef.set(ref, normalized);
    return { ref, track: normalized };
  });

  // 4. Render prompt text respecting length ceiling
  const sections = [];
  if (library.length) {
    const lines = library.map(({ ref, track }) => formatLibraryLine(ref, track, ctx));
    sections.push(`## 私藏曲库候选（标有「未播」优先挖掘）\n${lines.join('\n')}`);
  }
  if (discovery.length) {
    const lines = discovery.map(({ ref, track }) => formatDiscoveryLine(ref, track));
    sections.push(`## 歌单外新歌候选（N 编号 · 与听众风格相近）\n${lines.join('\n')}`);
  }

  let text = sections.join('\n\n');
  if (text.length > MAX_CANDIDATE_TEXT_CHARS) {
    text = text.slice(0, MAX_CANDIDATE_TEXT_CHARS);
  }

  return {
    library,
    discovery,
    byRef,
    text,
  };
}

module.exports = {
  DEFAULT_LIBRARY_LIMIT,
  MOOD_MATCH_RATIO,
  MAX_PER_ARTIST,
  playlistMatchesTarget,
  filterMoodMatchedSongs,
  buildCandidateSet,
};
