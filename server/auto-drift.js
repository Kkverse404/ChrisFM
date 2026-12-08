/**
 * [INPUT]: 依赖当前情绪坐标 moodCoord、启用开关、专题状态、上次手动操作时间与本地小时
 * [OUTPUT]: 提供 DRIFT_RING / QUAD_CENTERS / getQuadForCoord / getAdjacentQuads / stepDrift / createDriftTracker
 * [POS]: 相邻象限分步慢漂跨频纯函数与运行时跟踪器（绝不对角硬跳、23:00–07:00 避开呐喊、手动调频后礼让 20 分钟或 3 首）
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

const DRIFT_RING = ['bl', 'br', 'tr', 'tl'];

const QUAD_CENTERS = {
  bl: { x: -0.62, y: -0.38 },
  br: { x: 0.62, y: -0.38 },
  tr: { x: 0.62, y: 0.42 },
  tl: { x: -0.62, y: 0.42 },
};

const MANUAL_COURTESY_MS = 20 * 60 * 1000;
const MANUAL_COURTESY_SONGS = 3;
const MAX_STEP_DISPLACEMENT = 0.42;
const STEP_FRACTION = 0.34;
const ARRIVAL_EPSILON = 0.14;

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function round2(v) {
  return Math.round(v * 100) / 100;
}

function getQuadForCoord(x = 0, y = 0) {
  const cx = Number(x) || 0;
  const cy = Number(y) || 0;
  if (cx <= 0 && cy >= 0) return 'tl';
  if (cx > 0 && cy >= 0) return 'tr';
  if (cx <= 0 && cy < 0) return 'bl';
  return 'br';
}

function isLateNightHour(dateOrTs = Date.now()) {
  const d = dateOrTs instanceof Date ? dateOrTs : new Date(dateOrTs);
  const h = d.getHours();
  return h >= 23 || h < 7;
}

function getAdjacentQuads(quadKey, { avoidSurge = false } = {}) {
  const idx = DRIFT_RING.indexOf(quadKey);
  if (idx === -1) return avoidSurge ? ['bl', 'br'] : ['bl', 'br', 'tr', 'tl'];
  const cw = DRIFT_RING[(idx + 1) % DRIFT_RING.length];
  const ccw = DRIFT_RING[(idx + DRIFT_RING.length - 1) % DRIFT_RING.length];
  const list = [cw, ccw].filter((q) => !(avoidSurge && q === 'tl'));
  return list.length ? list : ['br'];
}

function pickNextTargetQuad(currentQuad, prevQuad, { avoidSurge = false, rng = Math.random } = {}) {
  const neighbors = getAdjacentQuads(currentQuad, { avoidSurge });
  const preferred = neighbors.filter((q) => q !== prevQuad);
  const pool = preferred.length ? preferred : neighbors;
  const idx = Math.floor(clamp(Number(rng()), 0, 0.999999) * pool.length);
  return pool[idx] || pool[0];
}

function makeTargetCoord(quadKey, rng = Math.random) {
  const base = QUAD_CENTERS[quadKey] || QUAD_CENTERS.bl;
  const jitterX = (Number(rng()) - 0.5) * 0.18;
  const jitterY = (Number(rng()) - 0.5) * 0.16;
  return {
    quad: quadKey,
    x: round2(clamp(base.x + jitterX, -0.92, 0.92)),
    y: round2(clamp(base.y + jitterY, -0.92, 0.92)),
  };
}

/**
 * Pure single-step drift computation (called once per song transition / refill).
 */
function stepDrift({
  coord = { x: 0, y: 0 },
  driftState = {},
  enabled = true,
  featureActive = false,
  lastManualTuneAt = 0,
  now = Date.now(),
  rng = Math.random,
} = {}) {
  const curX = round2(clamp(Number(coord?.x) || 0, -1, 1));
  const curY = round2(clamp(Number(coord?.y) || 0, -1, 1));
  const st = {
    target: driftState?.target ? { ...driftState.target } : null,
    prevQuad: driftState?.prevQuad || null,
    dwellLeft: Number.isFinite(Number(driftState?.dwellLeft)) ? Number(driftState.dwellLeft) : 0,
    manualSongsLeft: Number.isFinite(Number(driftState?.manualSongsLeft))
      ? Number(driftState.manualSongsLeft)
      : 0,
  };

  if (!enabled) {
    return { drifted: false, reason: 'disabled', coord: { x: curX, y: curY }, driftState: st };
  }
  if (featureActive) {
    return { drifted: false, reason: 'feature_active', coord: { x: curX, y: curY }, driftState: st };
  }
  if (lastManualTuneAt && now - Number(lastManualTuneAt) < MANUAL_COURTESY_MS) {
    if (st.manualSongsLeft > 0) st.manualSongsLeft -= 1;
    return { drifted: false, reason: 'manual_courtesy_time', coord: { x: curX, y: curY }, driftState: st };
  }
  if (st.manualSongsLeft > 0) {
    st.manualSongsLeft -= 1;
    return { drifted: false, reason: 'manual_courtesy_songs', coord: { x: curX, y: curY }, driftState: st };
  }

  const avoidSurge = isLateNightHour(now);
  const currentQuad = getQuadForCoord(curX, curY);

  // Dwell 1-2 tracks after reaching target quadrant
  if (st.dwellLeft > 0) {
    st.dwellLeft -= 1;
    return {
      drifted: false,
      reason: 'dwelling',
      coord: { x: curX, y: curY },
      targetQuad: st.target?.quad || currentQuad,
      driftState: st,
    };
  }

  // Pick a valid adjacent target if none exists, if target is late-night tl, or if non-adjacent
  const validNeighbors = getAdjacentQuads(currentQuad, { avoidSurge });
  const targetInvalid =
    !st.target ||
    (avoidSurge && st.target.quad === 'tl') ||
    (st.target.quad !== currentQuad && !validNeighbors.includes(st.target.quad));

  if (targetInvalid) {
    const nextQuad = pickNextTargetQuad(currentQuad, st.prevQuad, { avoidSurge, rng });
    st.prevQuad = currentQuad;
    st.target = makeTargetCoord(nextQuad, rng);
  }

  const dx = st.target.x - curX;
  const dy = st.target.y - curY;
  const dist = Math.hypot(dx, dy);

  if (dist <= ARRIVAL_EPSILON) {
    const nextQuad = pickNextTargetQuad(st.target.quad, st.prevQuad, { avoidSurge, rng });
    st.prevQuad = st.target.quad;
    st.target = makeTargetCoord(nextQuad, rng);
    st.dwellLeft = Number(rng()) < 0.5 ? 1 : 2;
    return {
      drifted: false,
      reason: 'arrived_dwell',
      coord: { x: curX, y: curY },
      targetQuad: st.target.quad,
      driftState: st,
    };
  }

  // Compute gentle step (1/3 of remaining distance, capped at MAX_STEP_DISPLACEMENT so 3-4 steps cross cleanly)
  let stepDx = dx * STEP_FRACTION;
  let stepDy = dy * STEP_FRACTION;
  const rawStep = Math.hypot(stepDx, stepDy);
  const minProgress = Math.min(dist, 0.24);
  if (rawStep < minProgress && dist > 0) {
    const scale = minProgress / rawStep;
    stepDx *= scale;
    stepDy *= scale;
  }
  const scaledLen = Math.hypot(stepDx, stepDy);
  if (scaledLen > MAX_STEP_DISPLACEMENT) {
    const cap = MAX_STEP_DISPLACEMENT / scaledLen;
    stepDx *= cap;
    stepDy *= cap;
  }

  const nextX = round2(clamp(curX + stepDx, -0.95, 0.95));
  const nextY = round2(clamp(curY + stepDy, -0.95, 0.95));
  const remainingAfter = Math.hypot(st.target.x - nextX, st.target.y - nextY);
  if (remainingAfter <= ARRIVAL_EPSILON) {
    st.dwellLeft = Number(rng()) < 0.5 ? 1 : 2;
  }

  return {
    drifted: true,
    reason: 'stepped',
    coord: { x: nextX, y: nextY },
    displacement: round2(Math.hypot(nextX - curX, nextY - curY)),
    targetQuad: st.target.quad,
    driftState: st,
  };
}

function createDriftTracker() {
  let driftState = {
    target: null,
    prevQuad: null,
    dwellLeft: 0,
    manualSongsLeft: 0,
  };

  return {
    notifyManualTune() {
      driftState = {
        target: null,
        prevQuad: null,
        dwellLeft: 0,
        manualSongsLeft: MANUAL_COURTESY_SONGS,
      };
    },
    step({ coord, enabled, featureActive, lastManualTuneAt, now = Date.now(), rng = Math.random }) {
      const res = stepDrift({
        coord,
        driftState,
        enabled,
        featureActive,
        lastManualTuneAt,
        now,
        rng,
      });
      driftState = res.driftState;
      return res;
    },
    getState() {
      return { ...driftState };
    },
    reset() {
      driftState = { target: null, prevQuad: null, dwellLeft: 0, manualSongsLeft: 0 };
    },
  };
}

const defaultTracker = createDriftTracker();

module.exports = {
  DRIFT_RING,
  QUAD_CENTERS,
  MANUAL_COURTESY_MS,
  MANUAL_COURTESY_SONGS,
  MAX_STEP_DISPLACEMENT,
  getQuadForCoord,
  isLateNightHour,
  getAdjacentQuads,
  stepDrift,
  createDriftTracker,
  defaultTracker,
};
