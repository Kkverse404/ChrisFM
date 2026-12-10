/**
 * [INPUT]: 依赖 server/rotation.js 冷却、server/audio-cache.js 可播性与替补、server/netease.js 检索、server/stations.js 站点模型、server/candidates.js 过滤护栏、server/sequencer.js 确定性排歌器与候选集 candidateSet
 * [OUTPUT]: 提供 computeDiscoveryQuota / isExplicitlyRequested / normalizeOutputTrack / resolveSelection
 * [POS]: 全站出歌接口唯一收口入口，统一完成 ref 解析、冷却/永久拉黑/时长/土嗨硬拦截、108.0 新声 100% 排除红心/曲库/已播、单批同歌手去重、分池替补与节拍/能量平顺排歌
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

const state = require('./state');
const netease = require('./netease');
const rotation = require('./rotation');
const audioCache = require('./audio-cache');
const stations = require('./stations');
const candidates = require('./candidates');
const memory = require('./memory');
const sequencer = require('./sequencer');
const accountSignals = require('./account-signals');

function resolveDefaultBlocklist() {
  if (typeof accountSignals.getEffectiveBlocklist === 'function') {
    return accountSignals.getEffectiveBlocklist({ stateApi: state });
  }
  return memory.getBlocklist();
}

const EXPLICIT_LONG_MIX_RE = /长混音|dj\s*set|串烧|mix\s*tape/i;

function computeDiscoveryQuota(targetCount, discoveryMode = 'balanced', activeStationId = 'now') {
  const count = Math.max(0, Math.floor(Number(targetCount) || 0));
  if (!count) return 0;
  if (String(activeStationId || '').trim().toLowerCase() === 'fresh') return count;
  const mode = String(discoveryMode || 'balanced').trim().toLowerCase();
  if (mode === 'library_only') return 0;
  if (mode === 'explore') return Math.max(1, Math.round(count * 0.6));
  return Math.max(1, Math.round(count * 0.3));
}

function normCompact(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[《》「」『』""''()（）\[\]【】\s·•.,，。!！?？]+/g, '')
    .trim();
}

function isExplicitlyRequested(track, explicitText) {
  const raw = String(explicitText || '').trim();
  if (!raw || !track) return false;
  const normMsg = normCompact(raw);
  if (normMsg.length < 2) return false;

  const titleNorm = normCompact(track.name);
  if (titleNorm.length >= 2 && normMsg.includes(titleNorm)) return true;

  for (const ar of rotation.splitArtists(track.artist)) {
    const arNorm = normCompact(ar);
    if (arNorm.length >= 2 && normMsg.includes(arNorm)) return true;
  }
  return false;
}

function normalizeOutputTrack(track, { reason = '', substituted = false, isDiscovery = false, discoverySource = '' } = {}) {
  const isSub = Boolean(substituted);
  // Substituted tracks must NEVER inherit the original replaced track's reason (prevents mismatched reasons)
  const resolvedReason = isSub ? String(reason || '').trim() : String(reason || track.reason || '').trim();
  const out = {
    id: track.id,
    name: track.name || '未知曲目',
    artist: track.artist || '未知歌手',
    artistIds: Array.isArray(track.artistIds) ? track.artistIds : [],
    album: track.album || '',
    albumId: track.albumId ?? null,
    cover: track.cover || '',
    durationMs: Number(track.durationMs) || 0,
    pop: Number(track.pop) || 0,
    publishTime: Number(track.publishTime) || 0,
    reason: resolvedReason,
    substituted: isSub,
    isDiscovery: Boolean(isDiscovery),
  };
  if (out.isDiscovery) {
    out.discoverySource = discoverySource || track.discoverySource || 'similar';
  }
  if (track.fromPlaylist) out.fromPlaylist = track.fromPlaylist;
  if (Array.isArray(track.fromPlaylists)) out.fromPlaylists = track.fromPlaylists;
  if (track.featureId) out.featureId = track.featureId;
  if (track.chapterIndex !== undefined) out.chapterIndex = track.chapterIndex;
  return out;
}

function addArtistsToSet(set, track) {
  for (const a of rotation.splitArtists(track?.artist)) {
    set.add(a);
  }
}

function artistsCollide(set, track) {
  const tokens = rotation.splitArtists(track?.artist);
  return tokens.some((a) => set.has(a));
}

function rebuildArtistSet(tracks, skipIndex = -1) {
  const s = new Set();
  for (let i = 0; i < tracks.length; i++) {
    if (i === skipIndex) continue;
    addArtistsToSet(s, tracks[i]);
  }
  return s;
}

function collectPlayedIdSet(ctx, plays = []) {
  const set = new Set();
  if (ctx?.blockedIds instanceof Set) {
    for (const id of ctx.blockedIds) set.add(String(id));
  }
  if (ctx?.stats && typeof ctx.stats === 'object') {
    for (const [id, rec] of Object.entries(ctx.stats)) {
      if (rec && Number(rec.c) > 0) set.add(String(id));
    }
  }
  for (const p of Array.isArray(plays) ? plays : []) {
    if (p && p.id !== undefined && p.id !== null) set.add(String(p.id));
  }
  return set;
}

async function resolveSelection({
  rawTracks = [],
  candidateSet = null,
  songs = null,
  plays = null,
  activeStationId = '',
  station = null,
  rotationCtx = null,
  discoveryMode = 'balanced',
  discoveryPool = [],
  blocklist = null,
  targetCount = 4,
  explicitText = '',
  bypassCooldown = false,
  allowDuplicateArtists = false,
  allowLongMix = false,
  trackTags = null,
  preserveFirst = true,
  anchorTrack = null,
  sequence = true,
  isPlayableFn = audioCache.isTrackPlayable,
  searchSongsFn = netease.searchSongs,
  rng = Math.random,
  preload = true,
} = {}) {
  const allLocalSongs = Array.isArray(songs) ? songs : state.getSongs();
  const effectiveStationId = String(activeStationId || station?.id || candidateSet?.stationId || 'now').trim().toLowerCase();
  const isFresh = effectiveStationId === 'fresh';
  const mode = isFresh ? 'fresh' : String(discoveryMode || 'balanced').trim().toLowerCase();
  const userAskedLongMix = Boolean(allowLongMix) || EXPLICIT_LONG_MIX_RE.test(String(explicitText || ''));

  const effectiveBlocklist =
    blocklist && typeof blocklist === 'object' ? blocklist : resolveDefaultBlocklist();
  const localSongs = memory.filterBlockedTracks(allLocalSongs, effectiveBlocklist).filter((s) => {
    if (!s || s.id === undefined || s.id === null) return false;
    if (candidates.isNonMusicSong(s)) return false;
    if (!userAskedLongMix && candidates.isExceedingRoutineDuration(s)) return false;
    return true;
  });
  const localIdSet = new Set(allLocalSongs.map((s) => String(s?.id)).filter(Boolean));
  const localNameArtistSet = new Set(
    allLocalSongs.map((s) => candidates.normTitleArtistKey(s)).filter(Boolean)
  );

  const ctx =
    rotationCtx ||
    rotation.buildRotationContext({
      plays: Array.isArray(plays) ? plays : [],
      stats: {},
      librarySize: allLocalSongs.length,
    });
  const allPlayedIds = isFresh ? collectPlayedIdSet(ctx, plays) : new Set();

  const rawDiscPool = Array.isArray(discoveryPool) ? discoveryPool : [];
  const discPool = memory.filterBlockedTracks(rawDiscPool, effectiveBlocklist).filter((t) => {
    if (!t || t.id === undefined || t.id === null) return false;
    if (candidates.isNonMusicSong(t)) return false;
    if (!userAskedLongMix && candidates.isExceedingRoutineDuration(t)) return false;
    if (isFresh) {
      const idStr = String(t.id);
      if (localIdSet.has(idStr) || allPlayedIds.has(idStr)) return false;
      const naKey = candidates.normTitleArtistKey(t);
      if (naKey && localNameArtistSet.has(naKey)) return false;
    }
    return true;
  });

  // For s1..s5 stations, prefer substituting from station-bound tracks before falling back to full library
  const stationBoundIds =
    !isFresh && station && station.kind === 'personal' && Array.isArray(station.trackIds) && station.trackIds.length
      ? new Set(station.trackIds.map(String))
      : null;
  const stationLocalSongs = stationBoundIds
    ? localSongs.filter((s) => stationBoundIds.has(String(s.id)))
    : [];

  const refMap = candidateSet?.byRef instanceof Map ? candidateSet.byRef : null;

  const desiredCount = Math.max(
    1,
    Math.floor(Number(targetCount) || (Array.isArray(rawTracks) && rawTracks.length ? rawTracks.length : 4))
  );
  const usedIds = new Set();
  const usedArtists = new Set();
  const resolved = [];
  let shortfall = false;

  const isCoolingViolation = (track, explicit) => {
    if (bypassCooldown || explicit) return false;
    return rotation.isBlocked(ctx, track) || rotation.artistFactor(ctx, track) <= 0;
  };

  const violatesFresh = (track, isDisc) => {
    if (!isFresh) return false;
    if (!isDisc) return true;
    const idStr = String(track.id);
    if (localIdSet.has(idStr) || allPlayedIds.has(idStr)) return true;
    const naKey = candidates.normTitleArtistKey(track);
    if (naKey && localNameArtistSet.has(naKey)) return true;
    return false;
  };

  // Never allow currently queued/playing tracks to be re-picked even via remote search or substitute fallbackTier
  const queuedBlockedIds = ctx?.queueIdSet instanceof Set ? ctx.queueIdSet : new Set();

  const pickLibSubstitute = async ({ blocked, artistGuard, contextSong = null }) => {
    if (stationLocalSongs.length > 0) {
      const stSub = await audioCache.pickPlayableSubstitute({
        localSongs: stationLocalSongs,
        blockedIds: blocked,
        blockedArtists: artistGuard,
        contextSong,
        rotationCtx: ctx,
        pool: 'library',
        rng,
        isPlayableFn,
      });
      if (stSub) return stSub;
    }
    return await audioCache.pickPlayableSubstitute({
      localSongs,
      blockedIds: blocked,
      blockedArtists: artistGuard,
      contextSong,
      rotationCtx: ctx,
      pool: 'library',
      rng,
      isPlayableFn,
    });
  };

  const resolveRawItem = async (item) => {
    const refCode = item?.ref ? String(item.ref).trim().toUpperCase() : '';
    const refHit = refCode && refMap ? refMap.get(refCode) : null;
    if (refHit) {
      return {
        track: refHit,
        isDiscovery: Boolean(refHit.isDiscovery || refCode.startsWith('N')),
        discoverySource: refHit.discoverySource || (refCode.startsWith('N') ? 'similar' : ''),
      };
    }

    const qName = String(item?.name || '').trim();
    const qArtist = String(item?.artist || '').trim();
    const rawId = item?.id !== undefined && item?.id !== null ? String(item.id).trim() : '';

    if (rawId) {
      if (!isFresh) {
        const localById = allLocalSongs.find((s) => String(s.id) === rawId);
        if (localById) return { track: localById, isDiscovery: false, discoverySource: '' };
      } else if (localIdSet.has(rawId)) {
        return { track: { id: rawId, name: qName, artist: qArtist }, isDiscovery: false, discoverySource: '' };
      }
      const discById = rawDiscPool.find((s) => String(s.id) === rawId);
      if (discById) {
        return {
          track: discById,
          isDiscovery: true,
          discoverySource: discById.discoverySource || 'similar',
        };
      }
      return {
        track: {
          id: Number.isSafeInteger(Number(rawId)) ? Number(rawId) : rawId,
          name: qName || '未知曲目',
          artist: qArtist || '未知歌手',
          durationMs: Number(item?.durationMs) || 0,
        },
        isDiscovery: !localIdSet.has(rawId),
        discoverySource: 'search',
      };
    }

    if (qName) {
      if (!isFresh) {
        const localMatch = audioCache.findLocalMatch(qName, qArtist, allLocalSongs, new Set());
        if (localMatch) return { track: localMatch, isDiscovery: false, discoverySource: '' };
      }
      const discMatch = audioCache.findLocalMatch(qName, qArtist, rawDiscPool, new Set());
      if (discMatch) {
        return {
          track: discMatch,
          isDiscovery: true,
          discoverySource: discMatch.discoverySource || 'similar',
        };
      }
      try {
        const found = await searchSongsFn(`${qName} ${qArtist}`.trim(), 5);
        const matching = (found || []).filter(
          (c) =>
            c &&
            c.id &&
            audioCache.isReasonableSearchMatch(c, qName) &&
            !candidates.isNonMusicSong(c) &&
            (userAskedLongMix || isExplicitlyRequested(c, explicitText) || !candidates.isExceedingRoutineDuration(c)) &&
            !memory.isTrackBlocked(c, effectiveBlocklist)
        );
        if (qArtist) {
          matching.sort(
            (a, b) =>
              Number(audioCache.artistsOverlap(b.artist, qArtist)) -
              Number(audioCache.artistsOverlap(a.artist, qArtist))
          );
        }
        // Probe top matching hits so a VIP/trial, queued, blocked, duplicate-artist, or cooled #1 result seamlessly falls through to #2/#3/#4
        let best = null;
        for (const cand of matching.slice(0, 4)) {
          const idStr = String(cand.id);
          if (usedIds.has(idStr) || queuedBlockedIds.has(idStr)) continue;
          if (memory.isTrackBlocked(cand, effectiveBlocklist)) continue;
          const candExplicit = isExplicitlyRequested(cand, explicitText) || isExplicitlyRequested(item, explicitText);
          const candInLib = localIdSet.has(idStr);
          if (mode === 'library_only' && !candInLib && !candExplicit) continue;
          if (violatesFresh(cand, !candInLib)) continue;
          if (!allowDuplicateArtists && artistsCollide(usedArtists, cand)) continue;
          if (isCoolingViolation(cand, candExplicit)) continue;
          if (await isPlayableFn(cand)) {
            best = cand;
            break;
          }
        }
        if (best && best.id) {
          const inLib = localIdSet.has(String(best.id));
          return {
            track: best,
            isDiscovery: !inLib,
            discoverySource: inLib ? '' : 'search',
            alreadyVerifiedPlayable: true,
          };
        }
      } catch {
        // fall through to substitute
      }
    }
    return null;
  };

  const buildSubstituteBlockedSet = () => {
    if (!queuedBlockedIds.size) return new Set(usedIds);
    const merged = new Set(usedIds);
    for (const qid of queuedBlockedIds) merged.add(qid);
    return merged;
  };

  // Process model-requested items in order (do not pre-truncate before playability/dedup filtering)
  const itemsToProcess = Array.isArray(rawTracks) ? rawTracks : [];
  for (const item of itemsToProcess) {
    if (resolved.length >= desiredCount) break;
    const refCode = item?.ref ? String(item.ref).trim().toUpperCase() : '';
    const requestedDiscovery =
      mode !== 'library_only' && (refCode.startsWith('N') || Boolean(item?.isDiscovery) || isFresh);
    const hit = await resolveRawItem(item);
    const cand = hit?.track || null;
    const explicit = isExplicitlyRequested(cand || item, explicitText);

    let isDisc = isFresh ? Boolean(hit?.isDiscovery) : Boolean(hit?.isDiscovery || requestedDiscovery);
    let chosen = null;
    let substituted = false;

    if (cand && cand.id !== undefined && cand.id !== null) {
      const idStr = String(cand.id);
      const banned = memory.isTrackBlocked(cand, effectiveBlocklist);
      const nonMusic = candidates.isNonMusicSong(cand);
      const exceedsDuration = !userAskedLongMix && !explicit && candidates.isExceedingRoutineDuration(cand);
      const rejectByMode = mode === 'library_only' && isDisc && !explicit;
      const rejectByFresh = violatesFresh(cand, isDisc);
      const dupId = usedIds.has(idStr) || queuedBlockedIds.has(idStr);
      const dupArtist = !allowDuplicateArtists && artistsCollide(usedArtists, cand);
      const cooled = isCoolingViolation(cand, explicit);

      if (!banned && !nonMusic && !exceedsDuration && !rejectByMode && !rejectByFresh && !dupId && !dupArtist && !cooled) {
        if (hit?.alreadyVerifiedPlayable || (await isPlayableFn(cand))) {
          chosen = cand;
        }
      }
    }

    if (!chosen) {
      const blocked = buildSubstituteBlockedSet();
      const artistGuard = allowDuplicateArtists ? null : usedArtists;

      if (isFresh) {
        // 108.0 新声: STRICTLY substitute from outside-library unplayed discovery pool only (NEVER library)
        const discSub = await audioCache.pickPlayableSubstitute({
          candidatePool: discPool,
          blockedIds: blocked,
          blockedArtists: artistGuard,
          rotationCtx: ctx,
          pool: 'discovery',
          rng,
          isPlayableFn,
        });
        if (discSub) {
          chosen = discSub;
          isDisc = true;
          substituted = true;
        } else {
          shortfall = true;
        }
      } else if (isDisc && mode !== 'library_only') {
        const discSub = await audioCache.pickPlayableSubstitute({
          candidatePool: discPool,
          blockedIds: blocked,
          blockedArtists: artistGuard,
          rotationCtx: ctx,
          pool: 'discovery',
          rng,
          isPlayableFn,
        });
        if (discSub) {
          chosen = discSub;
          isDisc = true;
          substituted = true;
        } else {
          shortfall = true;
          const libSub = await pickLibSubstitute({ blocked, artistGuard, contextSong: cand });
          if (libSub) {
            chosen = libSub;
            isDisc = false;
            substituted = true;
          }
        }
      } else {
        const libSub = await pickLibSubstitute({ blocked, artistGuard, contextSong: cand });
        if (libSub) {
          chosen = libSub;
          isDisc = false;
          substituted = true;
        }
      }
    }

    if (chosen) {
      usedIds.add(String(chosen.id));
      if (!allowDuplicateArtists) addArtistsToSet(usedArtists, chosen);
      resolved.push(
        normalizeOutputTrack(chosen, {
          reason: substituted ? '' : item?.reason || '',
          substituted,
          isDiscovery: isDisc,
          discoverySource: isDisc ? chosen.discoverySource || hit?.discoverySource || 'similar' : '',
        })
      );
    }
  }

  // Top up to desiredCount
  while (resolved.length < desiredCount) {
    const artistGuard = allowDuplicateArtists ? null : usedArtists;
    if (isFresh) {
      const discSub = await audioCache.pickPlayableSubstitute({
        candidatePool: discPool,
        blockedIds: usedIds,
        blockedArtists: artistGuard,
        rotationCtx: ctx,
        pool: 'discovery',
        rng,
        isPlayableFn,
      });
      if (!discSub) {
        shortfall = true;
        break;
      }
      usedIds.add(String(discSub.id));
      if (!allowDuplicateArtists) addArtistsToSet(usedArtists, discSub);
      resolved.push(
        normalizeOutputTrack(discSub, {
          substituted: true,
          isDiscovery: true,
          discoverySource: discSub.discoverySource || 'similar',
        })
      );
    } else {
      const sub = await pickLibSubstitute({ blocked: buildSubstituteBlockedSet(), artistGuard });
      if (!sub) break;
      usedIds.add(String(sub.id));
      if (!allowDuplicateArtists) addArtistsToSet(usedArtists, sub);
      resolved.push(normalizeOutputTrack(sub, { substituted: true, isDiscovery: false }));
    }
  }

  // Enforce library_only mode strictly (unless explicitly named by user)
  if (!isFresh && mode === 'library_only') {
    for (let i = 0; i < resolved.length; i++) {
      if (!resolved[i].isDiscovery) continue;
      if (isExplicitlyRequested(resolved[i], explicitText)) continue;
      const artistGuard = allowDuplicateArtists ? null : rebuildArtistSet(resolved, i);
      const libSub = await pickLibSubstitute({ blocked: usedIds, artistGuard });
      if (libSub) {
        usedIds.add(String(libSub.id));
        resolved[i] = normalizeOutputTrack(libSub, { substituted: true, isDiscovery: false });
      }
    }
  }

  // Enforce discovery quota (from back to index 1, preserving slot 0 for DJ cold-open intro)
  const required = computeDiscoveryQuota(isFresh ? desiredCount : resolved.length || desiredCount, mode, effectiveStationId);
  let delivered = resolved.filter((t) => t.isDiscovery).length;

  if (!isFresh && required > 0 && delivered < required) {
    for (let i = resolved.length - 1; i >= 1 && delivered < required; i--) {
      if (resolved[i].isDiscovery) continue;
      if (isExplicitlyRequested(resolved[i], explicitText)) continue;

      const artistGuard = allowDuplicateArtists ? null : rebuildArtistSet(resolved, i);
      const discSub = await audioCache.pickPlayableSubstitute({
        candidatePool: discPool,
        blockedIds: usedIds,
        blockedArtists: artistGuard,
        rotationCtx: ctx,
        pool: 'discovery',
        rng,
        isPlayableFn,
      });
      if (!discSub) {
        shortfall = true;
        break;
      }
      usedIds.add(String(discSub.id));
      resolved[i] = normalizeOutputTrack(discSub, {
        reason: '',
        substituted: true,
        isDiscovery: true,
        discoverySource: discSub.discoverySource || 'similar',
      });
      delivered++;
    }
    if (delivered < required) {
      shortfall = true;
    }
  } else if (isFresh && delivered < required) {
    shortfall = true;
  }

  const effectiveTrackTags =
    trackTags !== null && trackTags !== undefined
      ? trackTags
      : typeof state.getTrackTags === 'function'
        ? state.getTrackTags()
        : {};
  const finalTracks =
    sequence !== false && resolved.length >= 2
      ? sequencer.sequenceDailySet(resolved, {
          anchorTrack,
          trackTagsMap: effectiveTrackTags,
          keepFirst: preserveFirst !== false,
        })
      : resolved;

  if (preload && finalTracks.length) {
    audioCache.preloadTracks(finalTracks.slice(0, 3), 2);
  }

  const discoveryMeta = { required, delivered, shortfall: Boolean(shortfall) };

  return {
    tracks: finalTracks,
    discovery: discoveryMeta,
  };
}

module.exports = {
  computeDiscoveryQuota,
  isExplicitlyRequested,
  normalizeOutputTrack,
  resolveSelection,
};
