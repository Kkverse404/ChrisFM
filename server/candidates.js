/**
 * [INPUT]: 依赖 server/state.js 数值解析、server/rotation.js 冷却与加权抽样、server/stations.js 七站模型、server/artist-bio.js 垃圾曲目过滤、曲库 songs/playlists、trackTags 与新歌池 discoveryPool
 * [OUTPUT]: 提供 DEFAULT_LIBRARY_LIMIT / STATION_MATCH_RATIO / FRESH_DISCOVERY_LIMIT / MAX_PER_ARTIST / MAX_ROUTINE_DURATION_MS / TRASH_DJ_PLAYLIST_RE / isNonMusicSong / isExceedingRoutineDuration / normTitleArtistKey / formatLibraryLine / resolveTargetEnergyForNow / filterStationMatchedSongs / computeTimeWeatherMultiplier / buildCandidateSet
 * [POS]: 1D 七站选曲候选名单唯一构造器（88.5 此刻时段天气加权 / s1..s5 82% 频点绑定且隔离收藏土嗨 / 108.0 新声 100% 歌单外零重复 / 常规 12 分钟时长护栏）
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

const state = require('./state');
const rotation = require('./rotation');
const netease = require('./netease');
const stations = require('./stations');
const memory = require('./memory');
const artistBio = require('./artist-bio');
const accountSignals = require('./account-signals');

function resolveDefaultBlocklist() {
  if (typeof accountSignals.getEffectiveBlocklist === 'function') {
    return accountSignals.getEffectiveBlocklist({ stateApi: state });
  }
  return memory.getBlocklist();
}

const DEFAULT_LIBRARY_LIMIT = 70;
const STATION_MATCH_RATIO = 0.82;
const FRESH_DISCOVERY_LIMIT = 36;
const MAX_PER_ARTIST = 2;
const MAX_CANDIDATE_TEXT_CHARS = 14000;
const MAX_ROUTINE_DURATION_MS = stations.MAX_ROUTINE_DURATION_MS || 12 * 60 * 1000;
const UNKNOWN_ARTIST_MAX_DURATION_MS = stations.UNKNOWN_ARTIST_MAX_DURATION_MS || 8 * 60 * 1000;

const NON_MUSIC_PLAYLIST_RE =
  /英语磨耳朵|英语演讲|(?<![A-Za-z])(?:BBC|TED)(?![A-Za-z])|听力|有声书|白噪音|助眠雨声/i;
const TRASH_DJ_PLAYLIST_RE = stations.TRASH_DJ_PLAYLIST_RE || /热门DJ|快手抖音|抖音车载|车载DJ|土嗨|社会摇/i;

function getSongPlaylists(song) {
  const list = [];
  if (Array.isArray(song?.fromPlaylists)) list.push(...song.fromPlaylists);
  if (song?.fromPlaylist && !list.includes(song.fromPlaylist)) list.push(song.fromPlaylist);
  return list.filter(Boolean);
}

function isNonMusicSong(song) {
  if (!song) return false;
  const pls = getSongPlaylists(song);
  if (pls.length > 0 && pls.every((p) => NON_MUSIC_PLAYLIST_RE.test(p) || TRASH_DJ_PLAYLIST_RE.test(p))) return true;
  const name = String(song.name || '');
  if (name && (NON_MUSIC_PLAYLIST_RE.test(name) || TRASH_DJ_PLAYLIST_RE.test(name))) return true;
  if (typeof artistBio.isSpamTrackTitle === 'function' && artistBio.isSpamTrackTitle(name, song.album || '')) {
    return true;
  }
  if (typeof stations.isNonMusicSong === 'function') return stations.isNonMusicSong(song);
  return false;
}

function isExceedingRoutineDuration(song) {
  if (!song) return false;
  if (typeof stations.isCloudLongMix === 'function') return stations.isCloudLongMix(song);
  const dur = state.toFiniteOrNull(song.durationMs) ?? 0;
  if (dur > MAX_ROUTINE_DURATION_MS) return true;
  const unknownArtist = /^(未知歌手|unknown|various\s+artists|群星)$/i.test(String(song.artist || '').trim());
  if (dur > UNKNOWN_ARTIST_MAX_DURATION_MS && (!song.artist || unknownArtist)) return true;
  return false;
}

function normTitleArtistKey(track) {
  const name = String(track?.name || '')
    .toLowerCase()
    .replace(/[\(\[（【][^)\]）】]*[\)\]）】]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const artist = rotation.splitArtists(track?.artist).sort().join('|');
  if (!name) return '';
  return `${name}::${artist}`;
}

function unwrapTrackTagsMap(trackTags) {
  if (!trackTags || typeof trackTags !== 'object') return {};
  if (trackTags.tracks && typeof trackTags.tracks === 'object') return trackTags.tracks;
  return trackTags;
}

function resolveTargetEnergyForNow({ timeContext = null, weather = null } = {}) {
  const parsedHour = state.toFiniteOrNull(timeContext?.hour);
  const hour = parsedHour !== null ? parsedHour : new Date().getHours();
  let target = 0.54;
  if (hour >= 22 || hour < 6) target = 0.30;
  else if (hour < 10) target = 0.48;
  else if (hour < 13) target = 0.40;
  else if (hour < 18) target = 0.62;
  else target = 0.68;

  const fx = String(weather?.fxKind || weather?.skycon || weather?.skyconLabel || '').toLowerCase();
  if (/rain|storm|fog|snow|sleet|雨|雾|雪/.test(fx)) {
    target = Math.max(0.20, target - 0.08);
  } else if (/clear_day|晴/.test(fx)) {
    target = Math.min(0.84, target + 0.06);
  }
  return target;
}

function computeTimeWeatherMultiplier(song, { trackTagsMap = {}, timeContext = null, weather = null } = {}) {
  const tag = trackTagsMap[String(song?.id)] || trackTagsMap[song?.id] || null;
  const tagEnergy = state.toFiniteOrNull(tag?.energy);
  if (tagEnergy === null) return 1.0;
  const target = resolveTargetEnergyForNow({ timeContext, weather });
  const diff = Math.abs(tagEnergy - target);
  // Broader Gaussian slope (sigma=0.34, floor=0.72) so high-energy hip-hop/electronic isn't crushed in afternoon/evening
  const sigma = 0.34;
  return Math.max(0.72, Math.min(1.42, 0.72 + 0.68 * Math.exp(-(diff * diff) / (2 * sigma * sigma))));
}

function filterStationMatchedSongs(songs, station, trackTags = null, options = {}) {
  const list = Array.isArray(songs) ? songs : [];
  if (!station || station.id === 'now' || station.id === 'fresh') {
    return { bound: [], similar: [], rest: list.slice() };
  }

  const boundIdSet = new Set((station.trackIds || []).map((id) => String(id)));
  const stationArtistSet = new Set(
    (station.topArtists || []).map((a) => String(a || '').trim().toLowerCase()).filter(Boolean)
  );
  const stationGenreSet = new Set(
    (station.genres || []).map((g) => String(g || '').trim().toLowerCase()).filter(Boolean)
  );
  const stationStyle = String(station.clusterStyle || '').trim().toLowerCase();
  const stationEnergy = state.toFiniteOrNull(station.energy);
  const tagsMap = unwrapTrackTagsMap(trackTags);

  // When playlists metadata is provided, strictly restrict similar & rest to user's curated pool
  // (liked + user-created non-cloud tracks) so subscribed trash playlists never leak into personal stations.
  let curatedIdSet = null;
  if (options?.curatedIdSet instanceof Set) {
    curatedIdSet = options.curatedIdSet;
  } else if (Array.isArray(options?.playlists) && options.playlists.length > 0 && typeof stations.getUserCuratedPool === 'function') {
    const curatedPool = stations.getUserCuratedPool(list, options.playlists, options.user || null);
    curatedIdSet = new Set(curatedPool.map((s) => String(s.id)));
  }

  const bound = [];
  const similar = [];
  const rest = [];

  for (const s of list) {
    const idStr = String(s.id);
    if (boundIdSet.has(idStr)) {
      bound.push(s);
      continue;
    }

    if (curatedIdSet !== null && !curatedIdSet.has(idStr)) {
      continue;
    }

    let isSimilar = false;
    const tag = tagsMap[idStr] || tagsMap[s.id] || null;
    if (tag) {
      const hint = String(tag.clusterHint || '').trim().toLowerCase();
      if (stationStyle && hint && (hint === stationStyle || stationStyle.includes(hint) || hint.includes(stationStyle))) {
        isSimilar = true;
      }
      if (!isSimilar && stationGenreSet.size > 0 && Array.isArray(tag.genres)) {
        if (tag.genres.some((g) => stationGenreSet.has(String(g || '').trim().toLowerCase()))) {
          isSimilar = true;
        }
      }
      const tagEnergy = state.toFiniteOrNull(tag.energy);
      if (!isSimilar && stationEnergy !== null && tagEnergy !== null) {
        if (Math.abs(tagEnergy - stationEnergy) <= 0.16) {
          isSimilar = true;
        }
      }
    }

    if (!isSimilar && stationArtistSet.size > 0 && s.artist) {
      const songArtists = rotation.splitArtists(s.artist);
      if (songArtists.some((a) => stationArtistSet.has(a))) {
        isSimilar = true;
      }
    }

    if (isSimilar) similar.push(s);
    else rest.push(s);
  }

  return { bound, similar, rest };
}

function sampleWithArtistCap(
  items,
  targetCount,
  ctx,
  artistCounts,
  pickedIds,
  rng,
  { maxPerArtist = MAX_PER_ARTIST, weightMultiplierFn = null } = {}
) {
  if (!items.length || targetCount <= 0) return [];
  const eligible = items.filter((s) => s && s.id !== undefined && !pickedIds.has(String(s.id)));
  if (!eligible.length) return [];

  const ranked = rotation.weightedSample(
    eligible,
    eligible.length,
    (s) => {
      const base = Math.max(0.01, rotation.weightOf(s, ctx));
      const rawMult = typeof weightMultiplierFn === 'function' ? state.toFiniteOrNull(weightMultiplierFn(s)) : null;
      const mult = Math.max(0.1, rawMult !== null && rawMult > 0 ? rawMult : 1);
      return base * mult;
    },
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

function resolveDiscoveryLimit(discoveryMode, limits, isFresh = false) {
  const limitDisc = state.toFiniteOrNull(limits?.discovery);
  if (isFresh) {
    if (limitDisc !== null) {
      return Math.max(1, Math.floor(limitDisc));
    }
    return FRESH_DISCOVERY_LIMIT;
  }
  if (discoveryMode === 'library_only') return 0;
  if (limitDisc !== null) {
    return Math.max(0, Math.floor(limitDisc));
  }
  if (discoveryMode === 'explore') return 30;
  return 20;
}

function padRef(prefix, idx) {
  return `${prefix}${String(idx).padStart(2, '0')}`;
}

function extractTrackYear(track) {
  const ts = state.toFiniteOrNull(track?.publishTime);
  if (ts === null || ts === 0 || ts < -2208988800000) return null;
  const year = new Date(ts).getUTCFullYear();
  const maxYear = new Date().getUTCFullYear() + 1;
  if (year < 1900 || year > maxYear) return null;
  return year;
}

function formatLibraryLine(ref, track, ctx, trackTagsMap = {}) {
  const tag = trackTagsMap[String(track.id)] || trackTagsMap[track.id] || null;
  const genreLabel = Array.isArray(tag?.genres) && tag.genres.length ? tag.genres.slice(0, 2).join('/') : '';
  const pl = genreLabel || (Array.isArray(track.fromPlaylists) && track.fromPlaylists[0]) || track.fromPlaylist || '红心曲库';

  const parts = [`${ref}`, `${track.name} - ${track.artist}`, pl];

  const acousticBits = [];
  const bpm = state.toFiniteOrNull(tag?.bpm);
  if (bpm !== null && bpm > 0) acousticBits.push(`${Math.round(bpm)}BPM`);
  const energy = state.toFiniteOrNull(tag?.energy);
  if (energy !== null && energy >= 0 && energy <= 1) acousticBits.push(`E${energy.toFixed(2)}`);
  if (acousticBits.length) parts.push(acousticBits.join(' '));

  const scenes = Array.isArray(tag?.sceneTags)
    ? tag.sceneTags.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 2)
    : [];
  if (scenes.length) parts.push(scenes.join('/'));

  const yr = extractTrackYear(track);
  if (yr !== null) parts.push(String(yr));

  const rec = ctx?.stats?.[String(track.id)];
  const playCount = state.toFiniteOrNull(rec?.c);
  if (!rec || !playCount) parts.push('未播');

  return parts.join(' | ');
}

function formatDiscoveryLine(ref, track) {
  const srcMap = {
    similar: '频点相似',
    daily: '日推新发现',
    fm: '私人漫游',
    search: '全站检索',
  };
  const tag = srcMap[track.discoverySource] || '新发现';
  return `${ref} | ${track.name} - ${track.artist} | ${tag}`;
}

function collectAllPlayedIds(rotationCtx, plays = []) {
  const set = new Set();
  if (rotationCtx?.blockedIds instanceof Set) {
    for (const id of rotationCtx.blockedIds) set.add(String(id));
  }
  if (rotationCtx?.stats && typeof rotationCtx.stats === 'object') {
    for (const [id, rec] of Object.entries(rotationCtx.stats)) {
      const cVal = state.toFiniteOrNull(rec?.c);
      if (rec && cVal !== null && cVal > 0) set.add(String(id));
    }
  }
  for (const p of Array.isArray(plays) ? plays : []) {
    if (p && p.id !== undefined && p.id !== null) set.add(String(p.id));
  }
  return set;
}

function buildCandidateSet({
  songs = [],
  activeStationId = 'now',
  station = null,
  stations: stationsArg = null,
  playlists = [],
  plays = [],
  trackTags = null,
  timeContext = null,
  weather = null,
  suppressWeather = false,
  includeStationHeader = false,
  rotationCtx = null,
  discoveryPool = [],
  discoveryMode = 'balanced',
  blocklist = null,
  limits = {},
  allowLongMix = false,
  accountAffinityMap = null,
  rng = Math.random,
} = {}) {
  const songList = Array.isArray(songs) ? songs : [];
  const baseCtx = rotationCtx || rotation.buildRotationContext({ plays, stats: {}, librarySize: songList.length });
  // Attach gentle liked-recency & optional accountAffinityMap without mutating caller's rotationCtx
  let ctx = baseCtx;
  const needLikedIndex = !baseCtx.likedIndexMap;
  const needAffinity = !baseCtx.accountAffinityMap && accountAffinityMap && typeof accountAffinityMap === 'object';
  if (needLikedIndex || needAffinity) {
    const likedList =
      needLikedIndex && ((Array.isArray(playlists) && playlists.length > 0) || songList.some((s) => s?.isLiked === true))
        ? stations.getLikedSongs(songList, playlists)
        : [];
    const likedIndexMap =
      likedList.length > 0 ? new Map(likedList.map((s, idx) => [String(s.id), idx])) : baseCtx.likedIndexMap || null;
    ctx = {
      ...baseCtx,
      likedIndexMap,
      likedTotal: likedIndexMap ? likedIndexMap.size : baseCtx.likedTotal || 0,
      accountAffinityMap: needAffinity ? accountAffinityMap : baseCtx.accountAffinityMap || null,
    };
  }
  const trackTagsMap = unwrapTrackTagsMap(trackTags);
  const effectiveBlocklist =
    blocklist && typeof blocklist === 'object' ? blocklist : resolveDefaultBlocklist();

  const rawStationId = station?.id || activeStationId || 'now';
  const effectiveStationId = stations.isValidStationId(rawStationId) ? rawStationId.trim() : 'now';
  const effectiveStation = station || stations.findStationById(stationsArg, effectiveStationId);
  const isFresh = effectiveStationId === 'fresh';

  const limitLib = state.toFiniteOrNull(limits?.library);
  const libLimit = isFresh
    ? 0
    : Math.max(
        0,
        Math.floor(limitLib !== null ? limitLib : DEFAULT_LIBRARY_LIMIT)
      );
  const discLimit = resolveDiscoveryLimit(discoveryMode, limits, isFresh);

  // Full library lookup sets for strict outside-library exclusion in discovery/fresh lanes
  const allLibraryIds = new Set(songList.map((s) => (s && s.id !== undefined && s.id !== null ? String(s.id) : '')).filter(Boolean));
  const allLibraryNameArtists = new Set(songList.map((s) => normTitleArtistKey(s)).filter(Boolean));

  const artistCounts = new Map();
  const pickedIds = new Set();
  let chosenLib = [];

  // 1. Build library lane (strictly empty when activeStationId === 'fresh')
  if (!isFresh && libLimit > 0) {
    const eligibleLib = songList.filter((s) => {
      if (!s || s.id === undefined || s.id === null || !s.name) return false;
      if (isNonMusicSong(s)) return false;
      if (!allowLongMix && isExceedingRoutineDuration(s)) return false;
      if (memory.isTrackBlocked(s, effectiveBlocklist)) return false;
      if (rotation.isBlocked(ctx, s)) return false;
      if (rotation.artistFactor(ctx, s) <= 0) return false;
      return true;
    });

    if (effectiveStationId !== 'now' && effectiveStation && effectiveStation.kind === 'personal') {
      // Personal distilled station (s1..s5): 82% station-bound tracks, then curated similar, then curated rest
      const { bound, similar, rest } = filterStationMatchedSongs(eligibleLib, effectiveStation, trackTagsMap, {
        playlists,
      });
      const boundTarget =
        libLimit <= 4
          ? Math.min(bound.length, libLimit)
          : Math.min(bound.length, Math.round(libLimit * STATION_MATCH_RATIO));
      const fromBound = sampleWithArtistCap(bound, boundTarget, ctx, artistCounts, pickedIds, rng);

      const needAfterBound = Math.max(0, libLimit - fromBound.length);
      const stationEnergy = state.toFiniteOrNull(effectiveStation.energy);
      const similarWeightFn =
        stationEnergy !== null
          ? (s) => {
              const t = trackTagsMap[String(s.id)] || trackTagsMap[s.id];
              const tEnergy = state.toFiniteOrNull(t?.energy);
              if (tEnergy === null) return 1.0;
              return Math.max(0.5, 1.35 - Math.abs(tEnergy - stationEnergy));
            }
          : null;
      const fromSimilar =
        needAfterBound > 0
          ? sampleWithArtistCap(similar, needAfterBound, ctx, artistCounts, pickedIds, rng, {
              weightMultiplierFn: similarWeightFn,
            })
          : [];

      const needAfterSimilar = Math.max(0, libLimit - fromBound.length - fromSimilar.length);
      // Cap off-station `rest` backfill on small personal stations so off-vibe songs never swamp the dial;
      // keep full libLimit backfill when bound alone already reached boundTarget (~82%).
      const matchedCount = fromBound.length + fromSimilar.length;
      const restAllowance =
        fromBound.length >= boundTarget
          ? needAfterSimilar
          : matchedCount >= Math.min(libLimit, 16)
            ? Math.min(needAfterSimilar, Math.max(2, Math.ceil(matchedCount * 0.25)))
            : needAfterSimilar;
      const fromRest =
        restAllowance > 0
          ? sampleWithArtistCap(rest, restAllowance, ctx, artistCounts, pickedIds, rng)
          : [];

      const stillNeed = Math.max(0, libLimit - fromBound.length - fromSimilar.length - fromRest.length);
      const extraBound =
        stillNeed > 0 ? sampleWithArtistCap(bound, stillNeed, ctx, artistCounts, pickedIds, rng) : [];

      // Shuffle WITHIN tiers so bound & similar tracks always appear ahead of any `rest` backfill
      chosenLib = [
        ...rotation.shuffle([...fromBound, ...extraBound], rng),
        ...rotation.shuffle(fromSimilar, rng),
        ...rotation.shuffle(fromRest, rng),
      ];
    } else {
      // 88.5 此刻 ('now'): prioritize full liked pool weighted by time-of-day & weather
      const likedEligible =
        (Array.isArray(playlists) && playlists.length > 0) || eligibleLib.some((s) => s.isLiked === true)
          ? stations.getLikedSongs(eligibleLib, playlists)
          : [];
      const weightMultiplierFn = (s) =>
        computeTimeWeatherMultiplier(s, { trackTagsMap, timeContext, weather });

      if (likedEligible.length > 0) {
        const fromLiked = sampleWithArtistCap(likedEligible, libLimit, ctx, artistCounts, pickedIds, rng, {
          weightMultiplierFn,
        });
        const needAfterLiked = Math.max(0, libLimit - fromLiked.length);
        let fromCurated = [];
        if (needAfterLiked > 0 && Array.isArray(playlists) && playlists.length > 0 && typeof stations.getUserCuratedPool === 'function') {
          const curatedEligible = stations.getUserCuratedPool(eligibleLib, playlists);
          fromCurated = sampleWithArtistCap(curatedEligible, needAfterLiked, ctx, artistCounts, pickedIds, rng, {
            weightMultiplierFn,
          });
        }
        const needMore = Math.max(0, libLimit - fromLiked.length - fromCurated.length);
        const fromOther =
          needMore > 0
            ? sampleWithArtistCap(eligibleLib, needMore, ctx, artistCounts, pickedIds, rng, {
                weightMultiplierFn,
              })
            : [];
        chosenLib = rotation.shuffle([...fromLiked, ...fromCurated, ...fromOther], rng);
      } else {
        chosenLib = rotation.shuffle(
          sampleWithArtistCap(eligibleLib, libLimit, ctx, artistCounts, pickedIds, rng, {
            weightMultiplierFn,
          }),
          rng
        );
      }
    }
  }

  // 2. Build discovery lane (100% strict outside-library & unplayed exclusion on 'fresh')
  let chosenDisc = [];
  if (discLimit > 0 && Array.isArray(discoveryPool) && discoveryPool.length > 0) {
    const discArtistCounts = new Map();
    const discPickedIds = new Set(pickedIds);
    const allPlayedIds = isFresh ? collectAllPlayedIds(ctx, plays) : null;

    const eligibleDisc = discoveryPool.filter((s) => {
      if (!s || s.id === undefined || s.id === null || !s.name) return false;
      const idStr = String(s.id);
      if (discPickedIds.has(idStr)) return false;
      if (allLibraryIds.has(idStr)) return false;
      const naKey = normTitleArtistKey(s);
      if (naKey && allLibraryNameArtists.has(naKey)) return false;
      if (isFresh && allPlayedIds.has(idStr)) return false;
      if (isNonMusicSong(s)) return false;
      if (!allowLongMix && isExceedingRoutineDuration(s)) return false;
      if (memory.isTrackBlocked(s, effectiveBlocklist)) return false;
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

  // 4. Render prompt text respecting length ceiling (suppress duplicate ## 当前频点 header by default; obey suppressWeather)
  const sections = [];
  if (includeStationHeader && effectiveStation) {
    sections.push(
      `## 当前频点\n${stations.describeStationForPrompt(effectiveStation, {
        timeContext,
        weather: suppressWeather ? null : weather,
      })}`
    );
  }
  if (library.length) {
    const lines = library.map(({ ref, track }) => formatLibraryLine(ref, track, ctx, trackTagsMap));
    sections.push(`## 私藏曲库候选（标有「未播」优先挖掘）\n${lines.join('\n')}`);
  }
  if (discovery.length) {
    const lines = discovery.map(({ ref, track }) => formatDiscoveryLine(ref, track));
    const discTitle = isFresh
      ? '## 108.0 新声 · 100% 歌单外全新发现候选（仅允许从 N 编号中选曲）'
      : '## 歌单外新歌候选（N 编号 · 与听众风格相近）';
    sections.push(`${discTitle}\n${lines.join('\n')}`);
  }

  let text = sections.join('\n\n');
  if (text.length > MAX_CANDIDATE_TEXT_CHARS) {
    text = text.slice(0, MAX_CANDIDATE_TEXT_CHARS);
  }

  return {
    stationId: effectiveStationId,
    library,
    discovery,
    byRef,
    text,
  };
}

module.exports = {
  DEFAULT_LIBRARY_LIMIT,
  STATION_MATCH_RATIO,
  FRESH_DISCOVERY_LIMIT,
  MAX_PER_ARTIST,
  MAX_ROUTINE_DURATION_MS,
  UNKNOWN_ARTIST_MAX_DURATION_MS,
  TRASH_DJ_PLAYLIST_RE,
  isNonMusicSong,
  isExceedingRoutineDuration,
  normTitleArtistKey,
  formatLibraryLine,
  resolveTargetEnergyForNow,
  filterStationMatchedSongs,
  computeTimeWeatherMultiplier,
  buildCandidateSet,
};
