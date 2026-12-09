/**
 * [INPUT]: 依赖当前频点 activeStationId（s1..s5）、启用开关、专题状态、上次手动调频时间与本地小时
 * [OUTPUT]: 提供 DRIFT_STATIONS / HIGH_ENERGY_STATION / MANUAL_COURTESY_MS / MANUAL_COURTESY_SONGS / MAX_STEP_DELTA / isLateNightHour / isDriftableStation / getAdjacentStations / stepDrift / createDriftTracker / defaultTracker
 * [POS]: 1D 线性频点慢漂漫游纯函数与运行时跟踪器（s1..s5 每次最多 ±1 站、23:00–07:00 避开高能站 s5、手动调频后礼让 20 分钟或 3 首）
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

const DRIFT_STATIONS = ['s1', 's2', 's3', 's4', 's5'];
const HIGH_ENERGY_STATION = 's5';

const MANUAL_COURTESY_MS = 20 * 60 * 1000;
const MANUAL_COURTESY_SONGS = 3;
const MAX_STEP_DELTA = 1;

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function isLateNightHour(dateOrTs = Date.now()) {
  const d = dateOrTs instanceof Date ? dateOrTs : new Date(dateOrTs);
  const h = d.getHours();
  return h >= 23 || h < 7;
}

function isDriftableStation(stationId) {
  return DRIFT_STATIONS.includes(String(stationId || '').trim());
}

/**
 * Returns immediately adjacent 1D stations (max +/- 1 step along s1..s5).
 * When avoidHighEnergy is true (23:00-07:00), s5 is excluded as a destination.
 */
function getAdjacentStations(stationId, { avoidHighEnergy = false, stations = DRIFT_STATIONS } = {}) {
  const list = Array.isArray(stations) && stations.length ? stations : DRIFT_STATIONS;
  const idx = list.indexOf(String(stationId || '').trim());
  if (idx === -1) return [];

  const neighbors = [];
  if (idx - 1 >= 0) neighbors.push(list[idx - 1]);
  if (idx + 1 < list.length) neighbors.push(list[idx + 1]);

  if (avoidHighEnergy) {
    return neighbors.filter((id) => id !== HIGH_ENERGY_STATION);
  }
  return neighbors;
}

function pickNextAdjacentStation(currentStationId, prevStationId, { avoidHighEnergy = false, rng = Math.random } = {}) {
  const neighbors = getAdjacentStations(currentStationId, { avoidHighEnergy });
  if (!neighbors.length) return currentStationId;

  const preferred = neighbors.filter((id) => id !== prevStationId);
  const pool = preferred.length ? preferred : neighbors;
  const idx = Math.floor(clamp(Number(rng()), 0, 0.999999) * pool.length);
  return pool[idx] || pool[0];
}

/**
 * Pure single-step 1D station drift computation (called once per refill cycle).
 */
function stepDrift({
  stationId = 'now',
  driftState = {},
  enabled = true,
  featureActive = false,
  lastManualTuneAt = 0,
  now = Date.now(),
  rng = Math.random,
} = {}) {
  const currentId = String(stationId || 'now').trim();
  const st = {
    prevStationId: driftState?.prevStationId || null,
    direction: Number.isFinite(Number(driftState?.direction)) ? Number(driftState.direction) : 0,
    dwellLeft: Number.isFinite(Number(driftState?.dwellLeft)) ? Number(driftState.dwellLeft) : 0,
    manualSongsLeft: Number.isFinite(Number(driftState?.manualSongsLeft))
      ? Number(driftState.manualSongsLeft)
      : 0,
  };

  if (!enabled) {
    return { drifted: false, reason: 'disabled', stationId: currentId, stepDelta: 0, driftState: st };
  }
  if (featureActive) {
    return { drifted: false, reason: 'feature_active', stationId: currentId, stepDelta: 0, driftState: st };
  }
  if (!isDriftableStation(currentId)) {
    return { drifted: false, reason: 'anchor_station', stationId: currentId, stepDelta: 0, driftState: st };
  }

  // Manual courtesy: yield for 20 minutes OR 3 tracks after manual tune (once 20 min elapses, do not stack extra song courtesy)
  if (lastManualTuneAt) {
    if (now - Number(lastManualTuneAt) < MANUAL_COURTESY_MS) {
      if (st.manualSongsLeft > 0) st.manualSongsLeft -= 1;
      return {
        drifted: false,
        reason: 'manual_courtesy_time',
        stationId: currentId,
        stepDelta: 0,
        driftState: st,
      };
    }
    st.manualSongsLeft = 0;
  }
  if (st.manualSongsLeft > 0) {
    st.manualSongsLeft -= 1;
    return {
      drifted: false,
      reason: 'manual_courtesy_songs',
      stationId: currentId,
      stepDelta: 0,
      driftState: st,
    };
  }

  const avoidHighEnergy = isLateNightHour(now);

  // If already parked on s5 when late night starts, gently step down to s4 without extra dwell
  if (st.dwellLeft > 0 && !(avoidHighEnergy && currentId === HIGH_ENERGY_STATION)) {
    st.dwellLeft -= 1;
    return {
      drifted: false,
      reason: 'dwelling',
      stationId: currentId,
      stepDelta: 0,
      driftState: st,
    };
  }

  const nextStationId = pickNextAdjacentStation(currentId, st.prevStationId, { avoidHighEnergy, rng });
  if (!nextStationId || nextStationId === currentId) {
    return {
      drifted: false,
      reason: 'no_neighbor',
      stationId: currentId,
      stepDelta: 0,
      driftState: st,
    };
  }

  const fromIdx = DRIFT_STATIONS.indexOf(currentId);
  const toIdx = DRIFT_STATIONS.indexOf(nextStationId);
  const stepDelta = toIdx - fromIdx;

  st.prevStationId = currentId;
  st.direction = stepDelta;
  st.dwellLeft = Number(rng()) < 0.5 ? 1 : 2;

  return {
    drifted: true,
    reason: 'stepped',
    fromStationId: currentId,
    stationId: nextStationId,
    stepDelta,
    driftState: st,
  };
}

function createDriftTracker() {
  let driftState = {
    prevStationId: null,
    direction: 0,
    dwellLeft: 1,
    manualSongsLeft: 0,
  };

  return {
    notifyManualTune() {
      driftState = {
        prevStationId: null,
        direction: 0,
        dwellLeft: 0,
        manualSongsLeft: MANUAL_COURTESY_SONGS,
      };
    },
    step({ stationId, enabled, featureActive, lastManualTuneAt, now = Date.now(), rng = Math.random } = {}) {
      const res = stepDrift({
        stationId,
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
      driftState = {
        prevStationId: null,
        direction: 0,
        dwellLeft: 0,
        manualSongsLeft: 0,
      };
    },
  };
}

const defaultTracker = createDriftTracker();

module.exports = {
  DRIFT_STATIONS,
  HIGH_ENERGY_STATION,
  MANUAL_COURTESY_MS,
  MANUAL_COURTESY_SONGS,
  MAX_STEP_DELTA,
  isLateNightHour,
  isDriftableStation,
  getAdjacentStations,
  stepDrift,
  createDriftTracker,
  defaultTracker,
};
