/**
 * [INPUT]: 依赖 server/rotation.js 艺人分词与单曲档案 trackTagsMap（bpm / energy / genres / language）
 * [OUTPUT]: 提供 DEFAULT_MAX_ENERGY_STEP / extractTrackAcoustics / transitionCost / computeSequenceStats / sequenceDailySet / sequenceThemeArc
 * [POS]: Phase 3 纯代码确定性节拍与能量弧线排歌器（零模型调用），为 selection.js 日常连播与 feature-service.js 主题专场锁定顺滑曲序
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

const rotation = require('./rotation');

const DEFAULT_MAX_ENERGY_STEP = 0.28;
const DEFAULT_BPM_CLIFF = 35;
const ARTIST_COLLISION_PENALTY = 25;
const ARTIST_NEAR_PENALTY = 6;
const EXACT_DP_LIMIT = 10;

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function unwrapTrackTagsMap(trackTagsMap) {
  if (!trackTagsMap || typeof trackTagsMap !== 'object') return {};
  if (trackTagsMap.tracks && typeof trackTagsMap.tracks === 'object') {
    return trackTagsMap.tracks;
  }
  return trackTagsMap;
}

function extractTrackAcoustics(track, trackTagsMap = {}) {
  const tagsMap = unwrapTrackTagsMap(trackTagsMap);
  const idKey = track && track.id !== undefined && track.id !== null ? String(track.id) : '';
  const tag = (idKey && (tagsMap[idKey] || tagsMap[track.id])) || null;

  const rawEnergy =
    tag && tag.energy !== undefined && tag.energy !== null
      ? Number(tag.energy)
      : track && track.energy !== undefined && track.energy !== null
        ? Number(track.energy)
        : NaN;
  const hasEnergy = Number.isFinite(rawEnergy) && rawEnergy >= 0 && rawEnergy <= 1;
  const energy = hasEnergy ? clamp(rawEnergy, 0.05, 0.98) : 0.5;

  const rawBpm =
    tag && tag.bpm !== undefined && tag.bpm !== null
      ? Number(tag.bpm)
      : track && track.bpm !== undefined && track.bpm !== null
        ? Number(track.bpm)
        : NaN;
  const hasBpm = Number.isFinite(rawBpm) && rawBpm >= 35 && rawBpm <= 240;
  const bpm = hasBpm ? rawBpm : null;

  const artists = new Set(rotation.splitArtists(track?.artist));
  const rawGenres = Array.isArray(tag?.genres) ? tag.genres : Array.isArray(track?.genres) ? track.genres : [];
  const genres = new Set(rawGenres.map((g) => String(g || '').trim().toLowerCase()).filter(Boolean));
  const language = String(tag?.language || track?.language || '')
    .trim()
    .toLowerCase();

  return {
    energy,
    hasEnergy,
    bpm,
    hasBpm,
    artists,
    genres,
    language,
  };
}

function setsOverlap(a, b) {
  if (!a || !b || a.size === 0 || b.size === 0) return false;
  for (const item of a) {
    if (b.has(item)) return true;
  }
  return false;
}

function transitionCost(featA, featB, { maxEnergyStep = DEFAULT_MAX_ENERGY_STEP } = {}) {
  if (!featA || !featB) return 0;
  let cost = 0;

  if (setsOverlap(featA.artists, featB.artists)) {
    cost += ARTIST_COLLISION_PENALTY;
  }

  if (featA.hasEnergy && featB.hasEnergy) {
    const de = Math.abs(featA.energy - featB.energy);
    cost += de * 2.2;
    if (de > maxEnergyStep) {
      const excess = de - maxEnergyStep;
      cost += excess * 6.0 + excess * excess * 18.0;
    }
  } else if (featA.hasEnergy || featB.hasEnergy) {
    const known = featA.hasEnergy ? featA.energy : featB.energy;
    cost += Math.abs(known - 0.5) * 0.25;
  }

  if (featA.hasBpm && featB.hasBpm) {
    const rawDiff = Math.abs(featA.bpm - featB.bpm);
    cost += (rawDiff / 100) * 1.1;
    if (rawDiff > DEFAULT_BPM_CLIFF) {
      cost += ((rawDiff - DEFAULT_BPM_CLIFF) / 100) * 3.5;
    }
  }

  if (setsOverlap(featA.genres, featB.genres)) {
    cost -= 0.06;
  }
  if (featA.language && featB.language && featA.language === featB.language) {
    cost -= 0.03;
  }

  return Math.max(0, cost);
}

function computeSequenceStats(tracks = [], trackTagsMap = {}) {
  const list = Array.isArray(tracks) ? tracks : [];
  if (list.length <= 1) {
    return { maxEnergyStep: 0, meanEnergyStep: 0, maxBpmStep: 0, artistCollisions: 0 };
  }
  const feats = list.map((t) => extractTrackAcoustics(t, trackTagsMap));
  let maxEnergyStep = 0;
  let energySum = 0;
  let energyPairs = 0;
  let maxBpmStep = 0;
  let artistCollisions = 0;

  for (let i = 0; i < feats.length - 1; i++) {
    const a = feats[i];
    const b = feats[i + 1];
    if (setsOverlap(a.artists, b.artists)) artistCollisions++;
    if (a.hasEnergy && b.hasEnergy) {
      const de = Math.abs(a.energy - b.energy);
      if (de > maxEnergyStep) maxEnergyStep = de;
      energySum += de;
      energyPairs++;
    }
    if (a.hasBpm && b.hasBpm) {
      const db = Math.abs(a.bpm - b.bpm);
      if (db > maxBpmStep) maxBpmStep = db;
    }
  }

  return {
    maxEnergyStep: Math.round(maxEnergyStep * 1000) / 1000,
    meanEnergyStep: energyPairs ? Math.round((energySum / energyPairs) * 1000) / 1000 : 0,
    maxBpmStep: Math.round(maxBpmStep * 10) / 10,
    artistCollisions,
  };
}

/**
 * Exact Held-Karp dynamic programming solver for minimum-cost Hamiltonian path (n <= 10).
 * Deterministic tie-breaking preserves original input order when transition costs tie.
 */
function solveExactPath(n, startCosts, edgeCost) {
  const fullMask = (1 << n) - 1;
  const totalStates = 1 << n;
  const dp = new Float64Array(totalStates * n);
  const parent = new Int8Array(totalStates * n);
  dp.fill(Infinity);
  parent.fill(-1);

  for (let i = 0; i < n; i++) {
    const c = startCosts[i];
    if (Number.isFinite(c)) {
      const idx = (1 << i) * n + i;
      dp[idx] = c + i * 1e-6;
    }
  }

  for (let mask = 1; mask <= fullMask; mask++) {
    for (let last = 0; last < n; last++) {
      if (!(mask & (1 << last))) continue;
      const curCost = dp[mask * n + last];
      if (!Number.isFinite(curCost)) continue;

      for (let next = 0; next < n; next++) {
        if (mask & (1 << next)) continue;
        const nextMask = mask | (1 << next);
        const orderBias = next > last ? 0 : 1e-5;
        const candCost = curCost + edgeCost[last][next] + orderBias;
        const nextStateIdx = nextMask * n + next;
        if (candCost + 1e-12 < dp[nextStateIdx]) {
          dp[nextStateIdx] = candCost;
          parent[nextStateIdx] = last;
        }
      }
    }
  }

  let bestEnd = 0;
  let bestTotal = Infinity;
  for (let last = 0; last < n; last++) {
    const val = dp[fullMask * n + last];
    if (val + 1e-12 < bestTotal) {
      bestTotal = val;
      bestEnd = last;
    }
  }

  const order = new Array(n);
  let curMask = fullMask;
  let cur = bestEnd;
  for (let pos = n - 1; pos >= 0; pos--) {
    order[pos] = cur;
    const prev = parent[curMask * n + cur];
    curMask ^= 1 << cur;
    cur = prev;
  }
  return order;
}

/**
 * Greedy nearest-neighbor + deterministic 2-opt refinement for larger daily sets (n > 10).
 */
function solveGreedyPath(n, startCosts, edgeCost, keepFirst) {
  let startIdx = 0;
  if (!keepFirst) {
    let bestStartCost = Infinity;
    for (let i = 0; i < n; i++) {
      if (startCosts[i] < bestStartCost) {
        bestStartCost = startCosts[i];
        startIdx = i;
      }
    }
  }

  const used = new Uint8Array(n);
  const order = [startIdx];
  used[startIdx] = 1;

  while (order.length < n) {
    const last = order[order.length - 1];
    let bestNext = -1;
    let bestCost = Infinity;
    for (let j = 0; j < n; j++) {
      if (used[j]) continue;
      const c = edgeCost[last][j] + j * 1e-6;
      if (c < bestCost) {
        bestCost = c;
        bestNext = j;
      }
    }
    if (bestNext === -1) break;
    used[bestNext] = 1;
    order.push(bestNext);
  }

  // Deterministic 2-opt improvement (respecting keepFirst lock on index 0)
  const minSwapIdx = keepFirst ? 1 : 0;
  const pathCost = (seq) => {
    let total = startCosts[seq[0]];
    for (let i = 0; i < seq.length - 1; i++) {
      total += edgeCost[seq[i]][seq[i + 1]];
    }
    return total;
  };

  let curTotal = pathCost(order);
  for (let pass = 0; pass < 4; pass++) {
    let improved = false;
    for (let i = minSwapIdx; i < n - 1; i++) {
      for (let j = i + 1; j < n; j++) {
        const cand = order.slice();
        for (let l = i, r = j; l < r; l++, r--) {
          const tmp = cand[l];
          cand[l] = cand[r];
          cand[r] = tmp;
        }
        const candTotal = pathCost(cand);
        if (candTotal + 1e-9 < curTotal) {
          for (let k = 0; k < n; k++) order[k] = cand[k];
          curTotal = candTotal;
          improved = true;
        }
      }
    }
    if (!improved) break;
  }

  return order;
}

/**
 * Orders a daily set (typically 2-8 tracks) to minimize harsh adjacent energy (|ΔE|) and BPM jumps
 * while preventing adjacent same-artist collisions. Preserves index 0 when keepFirst === true.
 */
function sequenceDailySet(
  tracks = [],
  { anchorTrack = null, trackTagsMap = {}, maxEnergyStep = DEFAULT_MAX_ENERGY_STEP, keepFirst = false } = {}
) {
  const list = Array.isArray(tracks) ? tracks.slice() : [];
  const n = list.length;
  if (n <= 1) return list;

  const tagsMap = unwrapTrackTagsMap(trackTagsMap);
  const feats = list.map((t) => extractTrackAcoustics(t, tagsMap));
  const anchorFeat = anchorTrack ? extractTrackAcoustics(anchorTrack, tagsMap) : null;

  // Fast stability check: if no tracks carry acoustic metadata AND there are no artist collisions, keep original order
  const hasAnyAcoustic = feats.some((f) => f.hasEnergy || f.hasBpm);
  let hasArtistCollision = false;
  for (let i = 0; i < n - 1; i++) {
    if (setsOverlap(feats[i].artists, feats[i + 1].artists)) {
      hasArtistCollision = true;
      break;
    }
  }
  if (!hasAnyAcoustic && !hasArtistCollision && !anchorFeat) {
    return list;
  }

  const edgeCost = Array.from({ length: n }, () => new Float64Array(n));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      edgeCost[i][j] = transitionCost(feats[i], feats[j], { maxEnergyStep });
    }
  }

  const startCosts = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    if (keepFirst && i !== 0) {
      startCosts[i] = Infinity;
    } else if (anchorFeat) {
      startCosts[i] = transitionCost(anchorFeat, feats[i], { maxEnergyStep });
    } else {
      startCosts[i] = 0;
    }
  }

  const order =
    n <= EXACT_DP_LIMIT
      ? solveExactPath(n, startCosts, edgeCost)
      : solveGreedyPath(n, startCosts, edgeCost, keepFirst);

  return order.map((idx) => list[idx]);
}

function targetArcIntensity(u, arc = 'warmup_peak_glide') {
  const pos = clamp(u, 0, 1);
  const kind = String(arc || 'warmup_peak_glide').trim().toLowerCase();

  if (kind === 'rising' || kind === 'crescendo') {
    return 0.12 + pos * 0.82;
  }
  if (kind === 'cooldown' || kind === 'wind_down') {
    return 0.90 - pos * 0.78;
  }
  if (kind === 'steady') {
    return 0.52;
  }

  // Default 3-act curve: warmup rising (0..0.32) -> peak plateau (0.32..0.68) -> smooth glide-down (0.68..1.0)
  if (pos <= 0.32) {
    return 0.15 + (pos / 0.32) * 0.70;
  }
  if (pos <= 0.68) {
    return 0.85 + 0.15 * Math.sin(((pos - 0.32) / 0.36) * Math.PI);
  }
  return 0.85 - ((pos - 0.68) / 0.32) * 0.75;
}

function computeCompositeIntensity(feat) {
  const bpmNorm = feat.hasBpm ? clamp((feat.bpm - 60) / 110, 0, 1) : null;
  if (feat.hasEnergy && bpmNorm !== null) {
    return feat.energy * 0.75 + bpmNorm * 0.25;
  }
  if (feat.hasEnergy) return feat.energy;
  if (bpmNorm !== null) return bpmNorm;
  return 0.5;
}

/**
 * Orders a theme-set (typically 6-20 tracks) along a numerical 3-act energy/BPM curve
 * (warmup rising -> peak plateau -> smooth glide-down) with artist spacing.
 */
function sequenceThemeArc(tracks = [], { arc = 'warmup_peak_glide', trackTagsMap = {} } = {}) {
  const list = Array.isArray(tracks) ? tracks.slice() : [];
  const n = list.length;
  if (n <= 2) {
    return sequenceDailySet(list, { trackTagsMap, keepFirst: false });
  }

  const tagsMap = unwrapTrackTagsMap(trackTagsMap);
  const feats = list.map((t) => extractTrackAcoustics(t, tagsMap));
  const rawIntensities = feats.map((f) => computeCompositeIntensity(f));

  const minI = Math.min(...rawIntensities);
  const maxI = Math.max(...rawIntensities);
  const spanI = maxI - minI;

  // Blend raw normalized intensity with rank quantile so skewed pools still trace a true 3-act arc
  const rankOrder = rawIntensities
    .map((val, idx) => ({ val, idx }))
    .sort((a, b) => a.val - b.val || a.idx - b.idx);
  const rankNorm = new Float64Array(n);
  for (let r = 0; r < n; r++) {
    rankNorm[rankOrder[r].idx] = n > 1 ? r / (n - 1) : 0.5;
  }

  const normIntensities = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const rawNorm = spanI > 1e-6 ? (rawIntensities[i] - minI) / spanI : 0.5;
    normIntensities[i] = rawNorm * 0.65 + rankNorm[i] * 0.35;
  }

  const targets = new Float64Array(n);
  for (let pos = 0; pos < n; pos++) {
    targets[pos] = targetArcIntensity(pos / (n - 1), arc);
  }

  const edgeCost = Array.from({ length: n }, () => new Float64Array(n));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      edgeCost[i][j] = transitionCost(feats[i], feats[j], { maxEnergyStep: DEFAULT_MAX_ENERGY_STEP });
    }
  }

  // Greedy curve-guided initial construction with artist spacing
  const used = new Uint8Array(n);
  const order = [];
  for (let pos = 0; pos < n; pos++) {
    const target = targets[pos];
    const prev1 = pos >= 1 ? order[pos - 1] : -1;
    const prev2 = pos >= 2 ? order[pos - 2] : -1;
    let bestIdx = -1;
    let bestScore = Infinity;

    for (let i = 0; i < n; i++) {
      if (used[i]) continue;
      let score = Math.abs(normIntensities[i] - target) * 4.8;
      if (prev1 !== -1) {
        score += edgeCost[prev1][i] * 0.45;
      }
      if (prev2 !== -1 && setsOverlap(feats[prev2].artists, feats[i].artists)) {
        score += ARTIST_NEAR_PENALTY;
      }
      score += i * 1e-6;
      if (score < bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }

    if (bestIdx === -1) break;
    used[bestIdx] = 1;
    order.push(bestIdx);
  }

  const totalObjective = (seq) => {
    let sum = 0;
    for (let pos = 0; pos < seq.length; pos++) {
      const idx = seq[pos];
      sum += Math.abs(normIntensities[idx] - targets[pos]) * 4.8;
      if (pos > 0) {
        sum += edgeCost[seq[pos - 1]][idx] * 0.45;
      }
      if (pos > 1 && setsOverlap(feats[seq[pos - 2]].artists, feats[idx].artists)) {
        sum += ARTIST_NEAR_PENALTY;
      }
    }
    return sum;
  };

  // Deterministic pairwise swap refinement
  let curObj = totalObjective(order);
  for (let pass = 0; pass < 4; pass++) {
    let improved = false;
    for (let i = 0; i < n - 1; i++) {
      for (let j = i + 1; j < n; j++) {
        const tmp = order[i];
        order[i] = order[j];
        order[j] = tmp;
        const nextObj = totalObjective(order);
        if (nextObj + 1e-9 < curObj) {
          curObj = nextObj;
          improved = true;
        } else {
          order[j] = order[i];
          order[i] = tmp;
        }
      }
    }
    if (!improved) break;
  }

  return order.map((idx) => list[idx]);
}

module.exports = {
  DEFAULT_MAX_ENERGY_STEP,
  DEFAULT_BPM_CLIFF,
  extractTrackAcoustics,
  transitionCost,
  computeSequenceStats,
  sequenceDailySet,
  sequenceThemeArc,
};
