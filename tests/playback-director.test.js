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

  console.log('Running playback-director & dual-gain test suite (D1-D6)...');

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

  // D5: iOS / iPadOS / WeChat WKWebView never calls createMediaElementSource on musicEl (lock-screen safe)
  await test('D5: audio-graph.js bypasses createMediaElementSource on iOS, iPadOS & WeChat while routing desktop', () => {
    const audioGraphSrc = fs.readFileSync(path.join(ROOT, 'public', 'audio-graph.js'), 'utf8');

    function runWithEnv(navigatorObj) {
      let createMediaCalls = 0;
      let createCtxCalls = 0;
      const makeParam = () => ({
        value: 1,
        cancelAndHoldAtTime() {},
        cancelScheduledValues() {},
        setValueAtTime(v) { this.value = v; },
        linearRampToValueAtTime() {},
        setTargetAtTime() {},
      });
      class FakeAudioContext {
        constructor() {
          createCtxCalls += 1;
          this.state = 'running';
          this.currentTime = 1.0;
          this.destination = {};
        }
        createMediaElementSource() {
          createMediaCalls += 1;
          return { context: this, connect() {} };
        }
        createGain() { return { gain: makeParam(), connect() {} }; }
        createAnalyser() { return { fftSize: 1024, smoothingTimeConstant: 0, connect() {} }; }
        createBiquadFilter() { return { type: '', frequency: { value: 0 }, Q: { value: 0 }, connect() {} }; }
        addEventListener() {}
        removeEventListener() {}
        resume() { return Promise.resolve(); }
      }
      const sandbox = {
        window: {},
        globalThis: {},
        navigator: navigatorObj,
        AudioContext: FakeAudioContext,
        Float32Array,
        console,
        setInterval,
        clearInterval,
      };
      sandbox.window = sandbox;
      sandbox.globalThis = sandbox;
      vm.runInNewContext(audioGraphSrc, sandbox);
      const mockMusic = { volume: 0.8, addEventListener() {}, removeEventListener() {} };
      const mockTts = { volume: 0.9, addEventListener() {}, removeEventListener() {} };
      const g = sandbox.ChrisAudioGraph.init(mockMusic, mockTts);
      const result = {
        createCtxCalls,
        createMediaCalls,
        isNativeOnly: g.isNativeOnly(),
        isActive: g.isActive(),
      };
      g.destroy();
      return result;
    }

    const ios = runWithEnv({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15', platform: 'iPhone', maxTouchPoints: 5 });
    assert.strictEqual(ios.isNativeOnly, true);
    assert.strictEqual(ios.createMediaCalls, 0, 'iPhone Safari must never call createMediaElementSource');
    assert.strictEqual(ios.createCtxCalls, 0, 'iPhone Safari must stay native-only');

    const ipad = runWithEnv({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15', platform: 'MacIntel', maxTouchPoints: 5 });
    assert.strictEqual(ipad.isNativeOnly, true);
    assert.strictEqual(ipad.createMediaCalls, 0, 'iPadOS desktop-UA must never call createMediaElementSource');

    const wechat = runWithEnv({ userAgent: 'Mozilla/5.0 (Linux; Android 14) MicroMessenger/8.0.48', platform: 'Linux armv8l', maxTouchPoints: 5 });
    assert.strictEqual(wechat.isNativeOnly, true);
    assert.strictEqual(wechat.createMediaCalls, 0, 'WeChat WKWebView/WebView must never call createMediaElementSource');

    const desktop = runWithEnv({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/124.0.0.0', platform: 'Win32', maxTouchPoints: 0 });
    assert.strictEqual(desktop.isNativeOnly, false);
    assert.strictEqual(desktop.createMediaCalls, 2, 'Desktop browser must route both music and voice channels');
    assert.strictEqual(desktop.isActive, true);
  });

  // D6: audio-graph.js smooth ramp handoff on routeChannel(), cancelAndHoldAtTime & gesture listener removal
  await test('D6: audio-graph.js hands off pending ramps on routeChannel(), uses cancelAndHoldAtTime & cleans document gesture listeners', async () => {
    const audioGraphSrc = fs.readFileSync(path.join(ROOT, 'public', 'audio-graph.js'), 'utf8');
    const ops = [];
    const docListeners = new Map();
    const fakeDocument = {
      hidden: false,
      addEventListener(type, fn) {
        if (!docListeners.has(type)) docListeners.set(type, new Set());
        docListeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        docListeners.get(type)?.delete(fn);
      },
    };
    const makeParam = (name) => ({
      value: 1,
      cancelAndHoldAtTime(t) { ops.push(`${name}:hold@${t}`); },
      cancelScheduledValues(t) { ops.push(`${name}:cancel@${t}`); },
      setValueAtTime(v, t) { this.value = v; ops.push(`${name}:set=${v.toFixed(2)}@${t}`); },
      linearRampToValueAtTime(v, t) { ops.push(`${name}:linear=${v.toFixed(2)}@${t.toFixed(2)}`); },
      setTargetAtTime(v, t) { ops.push(`${name}:target=${v.toFixed(2)}@${t.toFixed(2)}`); },
    });
    let gainIdx = 0;
    const gainNames = ['sink', 'musicFade', 'musicVol', 'voiceVol'];
    class SuspendedThenRunningCtx {
      constructor() {
        this.state = 'suspended';
        this.currentTime = 2.0;
        this.destination = {};
      }
      createMediaElementSource() { return { context: this, connect() {} }; }
      createGain() {
        const name = gainNames[gainIdx++] || `g${gainIdx}`;
        return { gain: makeParam(name), connect() {} };
      }
      createAnalyser() { return { fftSize: 1024, smoothingTimeConstant: 0, connect() {} }; }
      createBiquadFilter() { return { type: '', frequency: { value: 0 }, Q: { value: 0 }, connect() {} }; }
      addEventListener() {}
      removeEventListener() {}
      resume() {
        this.state = 'running';
        return Promise.resolve();
      }
    }
    const sandbox = {
      window: {},
      globalThis: {},
      document: fakeDocument,
      navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/124', platform: 'Win32', maxTouchPoints: 0 },
      AudioContext: SuspendedThenRunningCtx,
      Float32Array,
      console,
      setInterval,
      clearInterval,
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.runInNewContext(audioGraphSrc, sandbox);

    const mockMusic = { volume: 0.8, addEventListener() {}, removeEventListener() {} };
    const mockTts = { volume: 0.9, addEventListener() {}, removeEventListener() {} };
    const g = sandbox.ChrisAudioGraph.init(mockMusic, mockTts);

    assert.strictEqual(docListeners.get('pointerdown')?.size, 1, 'Document gesture listener must be registered before routing');

    // Start fallback ramps BEFORE routing completes
    g.setMusicFade(0);
    g.rampMusicFade(1, 0.8);
    g.rampMusicVolume(0.24, 0.8);

    // Resume triggers routeChannel(), which must smoothly hand off the in-flight fade & volume ramps
    await g.resume();
    assert.strictEqual(g.isActive(), true);
    assert.ok(
      ops.some((o) => o.startsWith('musicFade:linear=1.00@')),
      `Expected pending fade ramp to continue smoothly on AudioParam, got ${JSON.stringify(ops)}`
    );
    assert.ok(
      ops.some((o) => o.startsWith('musicVol:target=0.24@')),
      `Expected pending volume ramp to continue smoothly on AudioParam, got ${JSON.stringify(ops)}`
    );

    // Document gesture listeners must be removed once both channels are routed
    assert.strictEqual(docListeners.get('pointerdown')?.size || 0, 0, 'pointerdown listener must be removed after routing completes');
    assert.strictEqual(docListeners.get('keydown')?.size || 0, 0, 'keydown listener must be removed after routing completes');
    assert.strictEqual(docListeners.get('touchend')?.size || 0, 0, 'touchend listener must be removed after routing completes');

    // Subsequent ramp must prefer cancelAndHoldAtTime over cancelScheduledValues
    ops.length = 0;
    g.rampMusicVolume(0.8, 0.5);
    assert.ok(ops.includes('musicVol:hold@2'), `Expected cancelAndHoldAtTime to be called, got ${JSON.stringify(ops)}`);
    assert.strictEqual(ops.some((o) => o.includes(':cancel@')), false, 'Should not fall back to cancelScheduledValues when cancelAndHoldAtTime exists');

    g.destroy();
  });

  await test('#19: estimateSpeechDurationSec uses words/2.6 for English and chars/4.2 for Chinese across playback-director & brain', () => {
    const brain = require('../server/brain');
    const en20Words =
      'Late night rain falls softly outside the studio window while warm analog guitars carry us gently into this midnight track';
    assert.strictEqual(en20Words.trim().split(/\s+/).length, 20);

    // 20 / 2.6 = 7.69s (must NEVER estimate ~28s using chars / 4.2)
    const pdEn = director.estimateSpeechDurationSec(en20Words);
    const brEn = brain.estimateSpeechDurationSec(en20Words);
    assert.ok(pdEn >= 7.0 && pdEn <= 8.5, `playbackDirector EN estimate must be ~7.7s (words/2.6), got ${pdEn}`);
    assert.ok(brEn >= 7.0 && brEn <= 8.5, `brain EN estimate must be ~7.7s (words/2.6), got ${brEn}`);

    // Parts array auto-detects EN
    const pdPartsEn = director.estimateSpeechDurationSec([
      { text: 'Ten words in the first sentence right here on air.' },
      { text: 'Ten more words in the second sentence right here now.' },
    ]);
    assert.ok(pdPartsEn >= 7.0 && pdPartsEn <= 8.5, `Expected ~7.7s for 20 EN words in parts, got ${pdPartsEn}`);

    // Chinese text: 21 chars / 4.2 = 5.0s
    const zh21Chars = '今夜窗外飘着微凉的细雨，我们先听这一段温柔木吉他。';
    const pdZh = director.estimateSpeechDurationSec(zh21Chars);
    const brZh = brain.estimateSpeechDurationSec(zh21Chars);
    assert.ok(pdZh >= 5.0 && pdZh <= 7.0, `playbackDirector ZH estimate must use chars/4.2, got ${pdZh}`);
    assert.ok(brZh >= 5.0 && brZh <= 7.0, `brain ZH estimate must use chars/4.2, got ${brZh}`);
  });

  await test('#5 (Gate 2): estimateSpeechDurationSec and planSegue ignore null and whitespace without coercing to 0', () => {
    const estNullBounds = director.estimateSpeechDurationSec('这是一句测试文本用来验证空边界不会归零。', {
      minSec: null,
      maxSec: null,
    });
    assert.ok(estNullBounds >= 2.5, `Expected default minSec>=2.5 instead of 0, got ${estNullBounds}`);

    const estBlankBounds = director.estimateSpeechDurationSec('A normal English sentence right here on air.', {
      minSec: '  ',
      maxSec: '',
    });
    assert.ok(estBlankBounds >= 2.5, `Expected blank min/max bounds to fall back to defaults, got ${estBlankBounds}`);

    // planSegue with speechSec: '' / '  ', prevRemainingSec: null, nextIntroSec: null -> must fall back to defaults (speech=8, prevRem=60, intro=0)
    const segTail = director.planSegue({
      style: 'tail',
      speechSec: '  ',
      prevRemainingSec: null,
      nextIntroSec: null,
      nextInstrumental: false,
    });
    assert.strictEqual(segTail.style, 'tail', 'prevRemainingSec: null must default to 60 (valid tail), not 0');
    assert.strictEqual(segTail.trigger.atRemainingSec, 10);

    const segCross = director.planSegue({
      style: 'cross',
      speechSec: '',
      prevRemainingSec: '  ',
      nextIntroSec: '  ',
    });
    assert.strictEqual(segCross.style, 'cross');
    assert.strictEqual(segCross.trigger.atRemainingSec, 4);
  });

  // M2C #9: Rapid skip cancellation via transitionController.cancel() prevents superseded fade-out callback from firing
  await test('M2C #9: transitionController.cancel() aborts pending fadeOutThen switch during rapid skip', () => {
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
    ctrl.fadeOutThen(() => events.push('stale-switch'), { fadeOutSec: 0.65 });
    assert.strictEqual(scheduled.size, 1);
    const seqAfterCancel = ctrl.cancel();
    assert.strictEqual(scheduled.size, 0, 'cancel() must clear pending fade-out timer');
    assert.ok(seqAfterCancel > 1);
    assert.strictEqual(events.includes('stale-switch'), false);
  });

  // M3B #32: TransitionController fade envelope stays independent from ducking recovery
  await test('M3B #32: transitionController fadeIn reaches full targetFade cleanly even if voice ducking recovers', () => {
    const ops = [];
    const fakeGraph = {
      setMusicFade(v) {
        ops.push(`setFade:${v}`);
      },
      rampMusicFade(v, sec) {
        ops.push(`rampFade:${v}@${sec}`);
      },
    };
    const ctrl = director.createTransitionController({ graphApi: fakeGraph });
    ctrl.fadeIn({ startFade: 0, targetFade: 1, fadeInSec: 0.4 });
    assert.deepStrictEqual(ops, ['setFade:0', 'rampFade:1@0.4']);
  });

  console.log(`\nAll ${passed} playback-director tests passed!`);
}

run().catch((err) => {
  console.error('\n[FAIL]', err);
  process.exit(1);
});
