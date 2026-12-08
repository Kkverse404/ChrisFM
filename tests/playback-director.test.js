const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const director = require(path.join(ROOT, 'public', 'playback-director.js'));

async function run() {
  let passed = 0;
  async function test(name, fn) {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  }

  console.log('Running playback-director & dual-gain test suite (D1-D4)...');

  // D1: All 3 planSegue degradation rules
  await test('D1: planSegue enforces intro, tail, and cross degradation rules accurately', () => {
    // intro stays intro when nextIntroSec >= speechSec * 0.6
    const introOk = director.planSegue({
      style: 'intro',
      speechSec: 10,
      prevRemainingSec: 30,
      nextIntroSec: 8,
      nextInstrumental: false,
    });
    assert.strictEqual(introOk.style, 'intro');
    assert.strictEqual(introOk.trigger.track, 'next');

    // intro stays intro when next track is instrumental even with nextIntroSec = 0
    const introInstr = director.planSegue({
      style: 'intro',
      speechSec: 10,
      prevRemainingSec: 30,
      nextIntroSec: 0,
      nextInstrumental: true,
    });
    assert.strictEqual(introInstr.style, 'intro');
    assert.strictEqual(introInstr.trigger.track, 'next');

    // intro degrades to cross when intro is too short and not instrumental
    const introDegraded = director.planSegue({
      style: 'intro',
      speechSec: 10,
      prevRemainingSec: 30,
      nextIntroSec: 3,
      nextInstrumental: false,
    });
    assert.strictEqual(introDegraded.style, 'cross');
    assert.strictEqual(introDegraded.trigger.track, 'prev');
    assert.strictEqual(introDegraded.nextStartFade, 0.3);

    // tail stays tail when prevRemainingSec >= speechSec + 1.5
    const tailOk = director.planSegue({
      style: 'tail',
      speechSec: 8,
      prevRemainingSec: 20,
      nextIntroSec: 0,
      nextInstrumental: false,
    });
    assert.strictEqual(tailOk.style, 'tail');
    assert.strictEqual(tailOk.trigger.track, 'prev');

    // tail degrades to cross when remaining time < speechSec + 1.5
    const tailDegraded = director.planSegue({
      style: 'tail',
      speechSec: 10,
      prevRemainingSec: 9,
      nextIntroSec: 0,
      nextInstrumental: false,
    });
    assert.strictEqual(tailDegraded.style, 'cross');
    assert.strictEqual(tailDegraded.nextStartFade, 0.3);

    // cross triggers at min(speechSec * 0.5, 12)
    const crossLong = director.planSegue({ style: 'cross', speechSec: 30, prevRemainingSec: 40 });
    assert.strictEqual(crossLong.trigger.atRemainingSec, 12);
    const crossMid = director.planSegue({ style: 'cross', speechSec: 14, prevRemainingSec: 40 });
    assert.strictEqual(crossMid.trigger.atRemainingSec, 7);
  });

  // D2: Fake timers verify fadeOut -> switch -> fadeIn order & fadeSeq cancels stale cut
  await test('D2: transitionController executes fadeOut -> switch -> fadeIn and cancels superseded cuts via fadeSeq', () => {
    const events = [];
    const scheduled = new Map();
    let nextTimerId = 1;
    const fakeTimers = {
      setTimeout(fn, ms) {
        const id = nextTimerId++;
        scheduled.set(id, { fn, ms });
        return id;
      },
      clearTimeout(id) {
        scheduled.delete(id);
      },
    };
    const fakeGraph = {
      setMusicFade(v) {
        events.push(`setFade:${v}`);
      },
      rampMusicFade(v, sec) {
        events.push(`rampFade:${v}@${sec}`);
      },
    };

    const ctrl = director.createTransitionController({ graphApi: fakeGraph, timers: fakeTimers });

    // Start cut 1 (should be cancelled by cut 2 before firing)
    ctrl.fadeOutThen(() => events.push('switch:track1'), { fadeOutSec: 0.65 });
    assert.strictEqual(scheduled.size, 1);

    // Rapid second cut cancels cut 1
    ctrl.fadeOutThen(() => {
      events.push('switch:track2');
      ctrl.fadeIn({ startFade: 0, targetFade: 1, fadeInSec: 0.8 });
    }, { fadeOutSec: 0.65 });
    assert.strictEqual(scheduled.size, 1, 'second cut must cancel first timer');

    for (const entry of Array.from(scheduled.values())) {
      entry.fn();
    }

    assert.strictEqual(events.includes('switch:track1'), false, 'cancelled track1 switch must never run');
    assert.deepStrictEqual(events.slice(-4), [
      'rampFade:0@0.65',
      'switch:track2',
      'setFade:0',
      'rampFade:1@0.8',
    ]);
  });

  // D3: DUCK_RATIO === 0.30
  await test('D3: DUCK_RATIO is locked to 0.30 with 0.8s in / 1.0s out ramps', () => {
    assert.strictEqual(director.DUCK_RATIO, 0.30);
    assert.strictEqual(director.DUCK_IN_SEC, 0.8);
    assert.strictEqual(director.DUCK_OUT_SEC, 1.0);
  });

  // D4: Headless audio-graph fallback (no Web Audio) multiplies volume * fade independently
  await test('D4: audio-graph.js without Web Audio multiplies independent volume and fade factors cleanly', () => {
    const audioGraphSrc = fs.readFileSync(path.join(ROOT, 'public', 'audio-graph.js'), 'utf8');
    const sandbox = { window: {}, globalThis: {}, console, setInterval, clearInterval };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.runInNewContext(audioGraphSrc, sandbox);

    const mockMusic = { volume: 1 };
    const mockTts = { volume: 1 };
    const graph = sandbox.ChrisAudioGraph.init(mockMusic, mockTts);

    // User volume 0.8 * ducking 0.3 = 0.24 on musicGain; fade envelope 0.5 on musicFadeGain -> 0.12 on el.volume
    graph.setMusicVolume(0.8 * 0.3);
    graph.setMusicFade(0.5);
    assert.ok(Math.abs(mockMusic.volume - 0.12) < 0.0001, `Expected 0.12, got ${mockMusic.volume}`);

    // Changing volume back to 0.8 must preserve fade=0.5 -> 0.40
    graph.setMusicVolume(0.8);
    assert.ok(Math.abs(mockMusic.volume - 0.40) < 0.0001, `Expected 0.40, got ${mockMusic.volume}`);

    // Restoring fade to 1.0 yields full 0.80
    graph.setMusicFade(1.0);
    assert.ok(Math.abs(mockMusic.volume - 0.80) < 0.0001, `Expected 0.80, got ${mockMusic.volume}`);
    graph.destroy();
  });

  console.log(`\nAll ${passed} playback-director tests passed!`);
}

run().catch((err) => {
  console.error('\n[FAIL]', err);
  process.exit(1);
});
