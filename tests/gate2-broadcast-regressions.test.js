const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const suiteTmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrisfm-gate2-reg-'));
process.env.CHRISFM_DATA_DIR = suiteTmpDataDir;
process.env.NODE_ENV = 'test';

const { LiveBroadcastController } = require('../server/broadcast');
const hosts = require('../server/hosts');
const brain = require('../server/brain');
const tts = require('../server/tts');
const memory = require('../server/memory');
const rotation = require('../server/rotation');
const stations = require('../server/stations');
const candidates = require('../server/candidates');
const selection = require('../server/selection');
const discovery = require('../server/discovery');
const agentMemory = require('../server/agent-memory');
const musicology = require('../server/musicology');
const accountSignals = require('../server/account-signals');

async function runTests() {
  let passed = 0;
  const failures = [];
  async function test(name, fn) {
    try {
      await fn();
      passed++;
      console.log(`  [PASS] ${name}`);
    } catch (err) {
      failures.push({ name, err });
      console.error(`  [FAIL] ${name}: ${err.message}`);
    }
  }

  console.log('Running Gate 2 backend regression probes (#21, #27)...');

  // Regression #21: _ensureQueueBuffer must not let an older stale-epoch _refillingPromise block buffering after jump/sync
  await test('#21: jump after syncFromAdminAction still buffers queue despite in-flight stale _ensureQueueBuffer', async () => {
    const songs = [
      { id: '1', name: 'S1', artist: 'A1', durationSec: 180, pop: 90 },
      { id: '2', name: 'S2', artist: 'A2', durationSec: 200, pop: 90 },
      { id: '3', name: 'S3', artist: 'A3', durationSec: 210, pop: 90 },
      { id: '4', name: 'S4', artist: 'A4', durationSec: 220, pop: 90 },
      { id: '5', name: 'S5', artist: 'A5', durationSec: 230, pop: 90 },
    ];
    const fakeState = {
      DATA_DIR: '',
      getSongs: () => songs,
      getPlaylists: () => [],
      getPlays: () => [],
      getPlayStats: () => ({}),
      getTrackTags: () => ({}),
      getSettings: () => ({ activeStationId: 'now', autoDj: true, discoveryMode: 'library_only' }),
      updateSettings: (p) => p,
      getStations: () => null,
      getUser: () => null,
      getCookie: () => '',
      getMessages: () => [],
      appendMessage: () => {},
      recordPlay: () => {},
      getBlocklist: () => ({ version: 1, trackIds: [], artistIds: [], artists: [] }),
    };
    const fakeRe = {
      emitEvent: () => {},
      getAudioCacheModule: () => ({
        isTrackPlayable: async () => {
          await new Promise((r) => setTimeout(r, 25));
          return true;
        },
        preloadTracks: () => {},
      }),
      getCachedWeather: () => null,
      setNowPlaying: () => {},
      getActiveHost: () => hosts.getAllHosts()[0],
      isQuietActive: () => false,
      isSleepStopped: () => false,
      setSleepTimerState: () => ({ active: false, stopped: false }),
      getShortTermContext: () => ({ sleepTimerState: { active: false, stopped: false } }),
      decrementSleepSongs: () => {},
      isPlaylistActive: () => false,
    };
    const ctrl = new LiveBroadcastController({
      state: fakeState,
      hosts,
      brain,
      tts,
      netease: {},
      memory,
      rotation,
      radioEngine: fakeRe,
      stations,
      candidates,
      selection,
      discovery,
      agentMemory,
      accountSignals,
      musicology,
      autoStationDj: false,
      idleGraceMs: 0,
    });

    try {
      ctrl.registerListener({ clientId: 'l1', role: 'listener' });
      ctrl.syncFromAdminAction({
        tracks: [
          { id: '1', name: 'S1', artist: 'A1' },
          { id: '2', name: 'S2', artist: 'A2' },
          { id: '3', name: 'S3', artist: 'A3' },
        ],
      });
      await ctrl.adminControl('pause');
      await ctrl.adminControl('jump', { index: 1 });
      await new Promise((r) => setTimeout(r, 150));
      assert.strictEqual(ctrl.status, 'paused_admin');
      assert.strictEqual(String(ctrl.currentTrack.id), '3');
      assert.ok(
        ctrl.queue.length >= 2,
        `expected queue to be buffered after jump (>= 2 tracks), got ${ctrl.queue.length}`
      );
    } finally {
      ctrl.destroy();
    }
  });

  // Regression #27: non-final songsLeft decrement (3 -> 2) must emit sleep-timer-updated SSE
  await test('#27: intermediate songsLeft decrement emits sleep-timer-updated (adminOnly) SSE', async () => {
    let sleepState = { active: true, mode: 'songs', songsLeft: 3, deadlineTs: null, stopped: false };
    const events = [];
    const fakeRe = {
      emitEvent: (type, payload, meta) => events.push({ type, payload, meta }),
      getAudioCacheModule: () => ({ isTrackPlayable: async () => true, preloadTracks: () => {} }),
      getCachedWeather: () => null,
      setNowPlaying: () => {},
      getActiveHost: () => hosts.getAllHosts()[0],
      isQuietActive: () => false,
      decrementSleepSongs: () => {
        if (sleepState.active && sleepState.mode === 'songs') {
          sleepState.songsLeft = Math.max(0, sleepState.songsLeft - 1);
          if (sleepState.songsLeft === 0) {
            sleepState.active = false;
            sleepState.stopped = true;
          }
        }
        return { ...sleepState };
      },
      isSleepStopped: () => Boolean(sleepState.stopped),
      setSleepTimerState: (patch) => {
        sleepState = { ...sleepState, ...(patch || {}) };
        return sleepState;
      },
      getShortTermContext: () => ({ sleepTimerState: { ...sleepState } }),
      isPlaylistActive: () => false,
    };
    const ctrl = new LiveBroadcastController({
      state: {
        DATA_DIR: '',
        getSongs: () => [],
        getPlaylists: () => [],
        getPlays: () => [],
        getPlayStats: () => ({}),
        getTrackTags: () => ({}),
        getSettings: () => ({ activeStationId: 'now' }),
        getBlocklist: () => ({ version: 1, trackIds: [], artistIds: [], artists: [] }),
        recordPlay: () => {},
      },
      hosts,
      brain,
      tts,
      netease: {},
      memory,
      rotation,
      radioEngine: fakeRe,
      stations,
      candidates,
      selection,
      discovery,
      agentMemory,
      accountSignals,
      musicology,
      autoStationDj: false,
      idleGraceMs: 0,
    });

    try {
      ctrl.registerListener({ clientId: 'l1', role: 'listener' });
      ctrl.syncFromAdminAction({
        tracks: [
          { id: '1', name: 'S1', artist: 'A1', durationSec: 120 },
          { id: '2', name: 'S2', artist: 'A2', durationSec: 120 },
          { id: '3', name: 'S3', artist: 'A3', durationSec: 120 },
          { id: '4', name: 'S4', artist: 'A4', durationSec: 120 },
        ],
      });
      await ctrl.advanceToNextTrack({ reason: 'ended' });
      assert.strictEqual(sleepState.songsLeft, 2);
      const timerEvents = events.filter(
        (e) => e.type === 'sleep-timer-updated' && e.meta?.adminOnly === true
      );
      assert.ok(
        timerEvents.length >= 1,
        'expected sleep-timer-updated SSE on non-final songsLeft decrement (3 -> 2)'
      );
      assert.strictEqual(timerEvents[timerEvents.length - 1].payload.songsLeft, 2);
    } finally {
      ctrl.destroy();
    }
  });

  console.log(`Passed ${passed} tests, Failed ${failures.length} tests.`);
  if (failures.length > 0) {
    throw failures[0].err;
  }
}

runTests()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => {
    try {
      fs.rmSync(suiteTmpDataDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  });
