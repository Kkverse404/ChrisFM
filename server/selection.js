/**
 * [INPUT]: 依赖 server/rotation.js 冷却、server/audio-cache.js 可播性与替补、server/netease.js 检索与候选集 candidateSet
 * [OUTPUT]: 提供 computeDiscoveryQuota / isExplicitlyRequested / normalizeOutputTrack / resolveSelection
 * [POS]: 全站 6 个出歌接口唯一收口入口，统一完成 ref 解析、冷却校验、单批同歌手去重、新歌配额保底与分池替补
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

const state = require('./state');
const netease = require('./netease');
const rotation = require('./rotation');
const audioCache = require('./audio-cache');

function computeDiscoveryQuota(targetCount, discoveryMode = 'balanced') {
  const count = Math.max(0, Math.floor(Number(targetCount) || 0));
  if (!count) return 0;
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
    reason: String(reason || track.reason || '').trim(),
    substituted: Boolean(substituted),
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

async function resolveSelection({
  rawTracks = [],
  candidateSet = null,
  songs = null,
  rotationCtx = null,
  discoveryMode = 'balanced',
  discoveryPool = [],
  targetCount = 4,
  explicitText = '',
  bypassCooldown = false,
  allowDuplicateArtists = false,
  isPlayableFn = audioCache.isTrackPlayable,
  searchSongsFn = netease.searchSongs,
  rng = Math.random,
  preload = true,
} = {}) {
  const localSongs = Array.isArray(songs) ? songs : state.getSongs();
  const mode = String(discoveryMode || 'balanced').trim().toLowerCase();
  const discPool = Array.isArray(discoveryPool) ? discoveryPool : [];
  const localIdSet = new Set(localSongs.map((s) => String(s?.id)).filter(Boolean));
  const ctx =
    rotationCtx ||
    rotation.buildRotationContext({
      plays: [],
      stats: {},
      librarySize: localSongs.length,
    });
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
      const localById = localSongs.find((s) => String(s.id) === rawId);
      if (localById) return { track: localById, isDiscovery: false, discoverySource: '' };
      const discById = discPool.find((s) => String(s.id) === rawId);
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
      const localMatch = audioCache.findLocalMatch(qName, qArtist, localSongs, new Set());
      if (localMatch) return { track: localMatch, isDiscovery: false, discoverySource: '' };
      const discMatch = audioCache.findLocalMatch(qName, qArtist, discPool, new Set());
      if (discMatch) {
        return {
          track: discMatch,
          isDiscovery: true,
          discoverySource: discMatch.discoverySource || 'similar',
        };
      }
      try {
        const found = await searchSongsFn(`${qName} ${qArtist}`.trim(), 5);
        const matching = (found || []).filter((c) => audioCache.isReasonableSearchMatch(c, qName));
        if (qArtist) {
          matching.sort(
            (a, b) =>
              Number(audioCache.artistsOverlap(b.artist, qArtist)) -
              Number(audioCache.artistsOverlap(a.artist, qArtist))
          );
        }
        const best = matching[0];
        if (best && best.id) {
          const inLib = localIdSet.has(String(best.id));
          return {
            track: best,
            isDiscovery: !inLib,
            discoverySource: inLib ? '' : 'search',
          };
        }
      } catch {
        // fall through to substitute
      }
    }
    return null;
  };

  // Process model-requested items in order
  const itemsToProcess = Array.isArray(rawTracks) ? rawTracks.slice(0, desiredCount) : [];
  for (const item of itemsToProcess) {
    const refCode = item?.ref ? String(item.ref).trim().toUpperCase() : '';
    const requestedDiscovery =
      mode !== 'library_only' && (refCode.startsWith('N') || Boolean(item?.isDiscovery));
    const hit = await resolveRawItem(item);
    const cand = hit?.track || null;
    const explicit = isExplicitlyRequested(cand || item, explicitText);

    let isDisc = Boolean(hit?.isDiscovery || requestedDiscovery);
    let chosen = null;
    let substituted = false;

    if (cand && cand.id !== undefined && cand.id !== null) {
      const idStr = String(cand.id);
      const rejectByMode = mode === 'library_only' && isDisc && !explicit;
      const dupId = usedIds.has(idStr);
      const dupArtist = !allowDuplicateArtists && artistsCollide(usedArtists, cand);
      const cooled = isCoolingViolation(cand, explicit);

      if (!rejectByMode && !dupId && !dupArtist && !cooled) {
        if (await isPlayableFn(cand)) {
          chosen = cand;
        }
      }
    }

    if (!chosen) {
      const blocked = new Set(usedIds);
      const artistGuard = allowDuplicateArtists ? null : usedArtists;

      if (isDisc && mode !== 'library_only') {
        // S3: Unplayable discovery track must substitute from discovery pool first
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
          // S4: Discovery pool exhausted -> fall back to library and flag shortfall
          shortfall = true;
          const libSub = await audioCache.pickPlayableSubstitute({
            localSongs,
            blockedIds: blocked,
            blockedArtists: artistGuard,
            contextSong: cand,
            rotationCtx: ctx,
            pool: 'library',
            rng,
            isPlayableFn,
          });
          if (libSub) {
            chosen = libSub;
            isDisc = false;
            substituted = true;
          }
        }
      } else {
        const libSub = await audioCache.pickPlayableSubstitute({
          localSongs,
          blockedIds: blocked,
          blockedArtists: artistGuard,
          contextSong: cand,
          rotationCtx: ctx,
          pool: 'library',
          rng,
          isPlayableFn,
        });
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
          reason: item?.reason || '',
          substituted,
          isDiscovery: isDisc,
          discoverySource: isDisc ? chosen.discoverySource || hit?.discoverySource || 'similar' : '',
        })
      );
    }
  }

  // Top up to desiredCount from library if model returned fewer tracks than requested
  while (resolved.length < desiredCount) {
    const artistGuard = allowDuplicateArtists ? null : usedArtists;
    const sub = await audioCache.pickPlayableSubstitute({
      localSongs,
      blockedIds: usedIds,
      blockedArtists: artistGuard,
      rotationCtx: ctx,
      pool: 'library',
      rng,
      isPlayableFn,
    });
    if (!sub) break;
    usedIds.add(String(sub.id));
    if (!allowDuplicateArtists) addArtistsToSet(usedArtists, sub);
    resolved.push(normalizeOutputTrack(sub, { substituted: true, isDiscovery: false }));
  }

  // Enforce library_only mode strictly (unless explicitly named by user)
  if (mode === 'library_only') {
    for (let i = 0; i < resolved.length; i++) {
      if (!resolved[i].isDiscovery) continue;
      if (isExplicitlyRequested(resolved[i], explicitText)) continue;
      const artistGuard = allowDuplicateArtists ? null : rebuildArtistSet(resolved, i);
      const libSub = await audioCache.pickPlayableSubstitute({
        localSongs,
        blockedIds: usedIds,
        blockedArtists: artistGuard,
        rotationCtx: ctx,
        pool: 'library',
        rng,
        isPlayableFn,
      });
      if (libSub) {
        usedIds.add(String(libSub.id));
        resolved[i] = normalizeOutputTrack(libSub, { substituted: true, isDiscovery: false });
      }
    }
  }

  // Enforce discovery quota (from back to index 1, preserving slot 0 for DJ cold-open intro)
  const required = computeDiscoveryQuota(resolved.length || desiredCount, mode);
  let delivered = resolved.filter((t) => t.isDiscovery).length;

  if (required > 0 && delivered < required) {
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
        reason: resolved[i].reason || '',
        substituted: true,
        isDiscovery: true,
        discoverySource: discSub.discoverySource || 'similar',
      });
      delivered++;
    }
    if (delivered < required) {
      shortfall = true;
    }
  }

  if (preload && resolved.length) {
    audioCache.preloadTracks(resolved.slice(0, 3), 2);
  }

  const discoveryMeta = { required, delivered, shortfall: Boolean(shortfall) };

  return {
    tracks: resolved,
    discovery: discoveryMeta,
  };
}

module.exports = {
  computeDiscoveryQuota,
  isExplicitlyRequested,
  normalizeOutputTrack,
  resolveSelection,
};
