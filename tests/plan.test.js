const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const schedule = require(path.join(ROOT, 'server', 'schedule.js'));
const autoDrift = require(path.join(ROOT, 'server', 'auto-drift.js'));

function parseHourMin(hhmm) {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
}

async function run() {
  let passed = 0;
  async function test(name, fn) {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  }

  console.log('Running 24h plan & auto-drift test suite (P1-P7)...');

  // P1: 5 slots chain seamlessly head-to-tail totaling exactly 24 hours
  await test('P1: 5 schedule slots chain head-to-tail covering exactly 24 hours with zero gaps', () => {
    const defs = schedule.SLOT_DEFS;
    assert.strictEqual(defs.length, 5);
    let totalMinutes = 0;
    for (let i = 0; i < defs.length; i++) {
      const cur = defs[i];
      const next = defs[(i + 1) % defs.length];
      assert.strictEqual(cur.end, next.start, `Slot ${cur.id} end (${cur.end}) must match ${next.id} start (${next.start})`);
      const s = parseHourMin(cur.start);
      let e = parseHourMin(cur.end);
      if (e <= s) e += 24 * 60;
      totalMinutes += e - s;
    }
    assert.strictEqual(totalMinutes, 24 * 60, `Expected 1440 minutes, got ${totalMinutes}`);
  });

  // P2: slotAt boundary accuracy & brain.getTimeContext evening title === '傍晚时分'
  await test('P2: slotAt handles 05:59/06:00/21:59/22:00 boundaries & evening slot is 傍晚时分', () => {
    const at = (h, m) => new Date(2026, 11, 8, h, m, 0);
    assert.strictEqual(schedule.slotAt(at(5, 59)).id, 'night');
    assert.strictEqual(schedule.slotAt(at(6, 0)).id, 'morning');
    assert.strictEqual(schedule.slotAt(at(10, 0)).id, 'focus');
    assert.strictEqual(schedule.slotAt(at(13, 0)).id, 'afternoon');
    assert.strictEqual(schedule.slotAt(at(18, 0)).id, 'evening');
    assert.strictEqual(schedule.slotAt(at(21, 59)).id, 'evening');
    assert.strictEqual(schedule.slotAt(at(22, 0)).id, 'night');

    const brain = require(path.join(ROOT, 'server', 'brain.js'));
    const eveningCtx = brain.getTimeContext(at(19, 30));
    assert.strictEqual(eveningCtx.slotId, 'evening');
    assert.strictEqual(eveningCtx.slot, '傍晚时分');
  });

  // P3, P4, P5, P6 in isolated temp data dir
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrisfm-plan-'));
  const prevDataEnv = process.env.CHRISFM_DATA_DIR;
  const prevBgEnv = process.env.CHRISFM_DISABLE_BACKGROUND;
  const modsToReset = [
    'server/state.js',
    'server/radio-engine.js',
    'server/plan-service.js',
  ].map((rel) => require.resolve(path.join(ROOT, rel)));

  try {
    process.env.CHRISFM_DATA_DIR = tmpDir;
    process.env.CHRISFM_DISABLE_BACKGROUND = '1';
    for (const id of modsToReset) delete require.cache[id];

    const state = require(path.join(ROOT, 'server', 'state.js'));
    const planService = require(path.join(ROOT, 'server', 'plan-service.js'));

    const songs = Array.from({ length: 60 }, (_, i) => ({
      id: 2000 + i,
      name: `Plan Song ${i + 1}`,
      artist: `Plan Artist ${i + 1}`,
      fromPlaylists: ['日常'],
    }));
    state.setSongs(songs);
    state.updateSettings({ discoveryMode: 'library_only', ttsEnabled: false });

    // P3: Legacy v1 plan (no version: 2) is invalid; concurrent ensureToday triggers only 1 generation
    await test('P3: invalidates legacy plan without version:2 & deduplicates concurrent ensureToday calls', async () => {
      assert.strictEqual(planService.isPlanValidForToday({ date: '2026-12-08', slots: [] }), false);
      state.setPlan({ date: '2099-01-01', slots: [] }); // no version: 2

      let slotCalls = 0;
      const deps = {
        stateApi: state,
        weather: null,
        discoveryPool: [],
        preloadBios: false,
        isPlayableFn: async () => true,
        netease: { searchSongs: async () => [], searchArtists: async () => [], searchAlbums: async () => [] },
        callModel: async () => {
          slotCalls++;
          await new Promise((r) => setTimeout(r, 8));
          return JSON.stringify({
            title: `定制档期${slotCalls}`,
            vibe: '一句话选曲理由',
            openingSay: `欢迎来到第${slotCalls}档节目。`,
            tracks: [
              { ref: 'L01', reason: '简短理由' },
              { ref: 'L02', reason: '温润推进' },
              { ref: 'L03', reason: '深夜铺陈' },
              { ref: 'L04', reason: '舒缓收束' },
            ],
          });
        },
      };

      const [pA, pB] = await Promise.all([planService.ensureToday({}, deps), planService.ensureToday({}, deps)]);
      assert.strictEqual(pA.version, 2);
      assert.strictEqual(pB.version, 2);
      assert.strictEqual(slotCalls, 5, `Concurrent ensureToday should run 5 slots once total, got ${slotCalls}`);
    });

    // P4 & P5: Zero duplicate tracks across all 5 slots, placeholder text stripped, rerollSlot only edits 1 slot
    await test('P4 & P5: strips template placeholders, guarantees zero cross-slot duplicates & rerollSlot only changes target slot', async () => {
      const plan = state.getPlan();
      assert.strictEqual(plan.slots.length, 5);

      const allIds = [];
      for (const s of plan.slots) {
        assert.strictEqual(planService.isPlaceholderText(s.vibe), false, `Placeholder vibe leaked: ${s.vibe}`);
        assert.ok(s.tracks.length >= 4, `Slot ${s.id} should have >=4 tracks`);
        for (const t of s.tracks) {
          assert.ok(
            !t.reason || !planService.isPlaceholderText(t.reason),
            `Placeholder reason leaked: ${t.reason}`
          );
          allIds.push(String(t.id));
        }
      }
      assert.strictEqual(new Set(allIds).size, allIds.length, '5 slots must have zero duplicate tracks across the day');

      // Snapshot other 4 slots before rerolling 'focus'
      const beforeOther = plan.slots
        .filter((s) => s.id !== 'focus')
        .map((s) => ({ id: s.id, ids: s.tracks.map((t) => t.id) }));

      const rerolled = await planService.rerollSlot('focus', {
        stateApi: state,
        weather: null,
        discoveryPool: [],
        isPlayableFn: async () => true,
        netease: { searchSongs: async () => [] },
        callModel: async () =>
          JSON.stringify({
            title: '专注新排档',
            vibe: '清醒节奏与器乐律动',
            openingSay: '重新整理了一组专注曲目。',
            tracks: [{ ref: 'L01' }, { ref: 'L02' }, { ref: 'L03' }, { ref: 'L04' }],
          }),
      });

      assert.strictEqual(rerolled.slot.title, '专注新排档');
      const afterOther = rerolled.plan.slots
        .filter((s) => s.id !== 'focus')
        .map((s) => ({ id: s.id, ids: s.tracks.map((t) => t.id) }));
      assert.deepStrictEqual(afterOther, beforeOther, 'rerollSlot must not mutate other 4 slots');

      const afterAllIds = rerolled.plan.slots.flatMap((s) => s.tracks.map((t) => String(t.id)));
      assert.strictEqual(new Set(afterAllIds).size, afterAllIds.length, 'rerollSlot must preserve zero cross-slot duplicates');

      // Direct placeholder detector checks
      assert.strictEqual(planService.isPlaceholderText('一句话选曲理由'), true);
      assert.strictEqual(planService.isPlaceholderText('简短理由'), true);
      assert.strictEqual(planService.isPlaceholderText('一句氛围描述'), true);
      assert.strictEqual(planService.isPlaceholderText('夜风配合成器慢拍刚刚好'), false);
    });

    // P6: handoverTick marks pending handover when a feature is active
    await test('P6: handoverTick defers slot handover while a feature is active', async () => {
      planService.resetHandoverState();
      const t1 = new Date(2026, 11, 8, 17, 58, 0).getTime();
      const t2 = new Date(2026, 11, 8, 18, 2, 0).getTime();

      const first = await planService.handoverTick({
        now: t1,
        sseClientsCount: 1,
        featureActive: true,
        lastManualTuneAt: 0,
      });
      assert.strictEqual(first.action, 'init');

      const second = await planService.handoverTick({
        now: t2,
        sseClientsCount: 1,
        featureActive: true,
        lastManualTuneAt: 0,
      });
      assert.strictEqual(second.action, 'deferred');
      assert.strictEqual(planService.getPendingHandoverSlotId(), 'evening');
    });
  } finally {
    for (const id of modsToReset) delete require.cache[id];
    if (prevDataEnv === undefined) delete process.env.CHRISFM_DATA_DIR;
    else process.env.CHRISFM_DATA_DIR = prevDataEnv;
    if (prevBgEnv === undefined) delete process.env.CHRISFM_DISABLE_BACKGROUND;
    else process.env.CHRISFM_DISABLE_BACKGROUND = prevBgEnv;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // P7: 1D linear auto-drift across s1..s5, max +/-1 step, 23:00-07:00 avoids s5, 20m/3-track manual courtesy & feature freeze
  await test('P7: 1D auto-drift steps +/-1 across s1..s5, avoids s5 at night & yields to user/feature', () => {
    const dayNow = new Date(2026, 11, 8, 15, 0, 0).getTime();
    const nightNow = new Date(2026, 11, 8, 23, 30, 0).getTime();

    // Adjacent 1D constraint: from s2, only s1 or s3 are adjacent (NEVER jump to s4/s5)
    const adjDay = autoDrift.getAdjacentStations('s2', { avoidHighEnergy: false });
    assert.deepStrictEqual(adjDay, ['s1', 's3']);

    // Late night 23:00-07:00 excludes s5
    assert.strictEqual(autoDrift.isLateNightHour(new Date(2026, 11, 8, 23, 0, 0)), true);
    assert.strictEqual(autoDrift.isLateNightHour(new Date(2026, 11, 8, 3, 0, 0)), true);
    assert.strictEqual(autoDrift.isLateNightHour(new Date(2026, 11, 8, 14, 0, 0)), false);
    const adjNight = autoDrift.getAdjacentStations('s4', { avoidHighEnergy: true });
    assert.strictEqual(adjNight.includes('s5'), false, 'Late night must exclude high-energy s5');

    // Step through songs from s4 at night -> steps smoothly +/-1 and never enters s5
    const tracker = autoDrift.createDriftTracker();
    let stationId = 's4';
    let steps = 0;
    for (let i = 0; i < 10; i++) {
      const r = tracker.step({
        stationId,
        enabled: true,
        featureActive: false,
        lastManualTuneAt: 0,
        now: nightNow,
        rng: () => 0.5,
      });
      if (r.drifted) {
        steps++;
        assert.strictEqual(Math.abs(r.stepDelta), 1, `Step delta ${r.stepDelta} must be +/-1`);
        assert.notStrictEqual(r.stationId, 's5', 'Late night target must never be s5');
        stationId = r.stationId;
      }
    }
    assert.ok(steps >= 2, `Expected multiple smooth 1D steps, got ${steps}`);

    // Manual courtesy (<20 min) freezes drift
    const manualRes = autoDrift.stepDrift({
      stationId: 's3',
      enabled: true,
      featureActive: false,
      lastManualTuneAt: dayNow - 5 * 60 * 1000,
      now: dayNow,
    });
    assert.strictEqual(manualRes.drifted, false);
    assert.strictEqual(manualRes.reason, 'manual_courtesy_time');

    // Active feature freezes drift
    const featRes = autoDrift.stepDrift({
      stationId: 's3',
      enabled: true,
      featureActive: true,
      lastManualTuneAt: 0,
      now: dayNow,
    });
    assert.strictEqual(featRes.drifted, false);
    assert.strictEqual(featRes.reason, 'feature_active');
  });

  // P8: Target-slot time context, stripping short-horizon rain hints, playlists/trackTags passed, English host branch & concurrent generateDay dedup
  await test('P8: generatePlanSlot uses target slot clock & strips short-horizon rain; concurrent generateDay coalesces via ensureInFlight; supports English host', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrisfm-plan-p8-'));
    const prevDataEnv = process.env.CHRISFM_DATA_DIR;
    const prevBgEnv = process.env.CHRISFM_DISABLE_BACKGROUND;
    process.env.CHRISFM_DATA_DIR = tmpDir;
    process.env.CHRISFM_DISABLE_BACKGROUND = '1';

    const mods = ['../server/state', '../server/plan-service', '../server/brain', '../server/radio-engine'];
    for (const m of mods) delete require.cache[require.resolve(m)];

    try {
      const state = require('../server/state');
      const planService = require('../server/plan-service');
      planService.resetHandoverState();
      state.setPlaylists([
        { id: 1, name: '我喜欢的音乐', isLiked: true, isUserCreated: true },
        { id: 2, name: '英语磨耳朵BBC', isLiked: false, isUserCreated: false },
      ]);
      state.setSongs(
        Array.from({ length: 24 }, (_, i) => ({
          id: 500 + i,
          name: `Clean Track ${i}`,
          artist: `Clean Artist ${i}`,
          isLiked: true,
          fromPlaylists: ['我喜欢的音乐'],
          pop: 80,
        }))
      );
      state.updateSettings({ djLanguage: 'en', pinnedHost: 'tim', discoveryMode: 'library_only', ttsEnabled: false });

      const capturedPrompts = [];
      let callCount = 0;
      const deps = {
        stateApi: state,
        weather: {
          city: '上海',
          skycon: 'CLOUDY',
          skyconLabel: '多云',
          temperature: 20,
          hourlyRainHint: '预计2小时后转小雨',
          radioBrief: '上海多云，预计2小时后转小雨',
        },
        discoveryPool: [],
        preloadBios: false,
        isPlayableFn: async () => true,
        callModel: async (prompt) => {
          callCount += 1;
          capturedPrompts.push(prompt);
          await new Promise((r) => setTimeout(r, 15));
          return JSON.stringify({
            title: `English Show ${callCount}`,
            vibe: 'Warm laid-back indie acoustics for the slot',
            openingSay: 'Welcome back to ChrisFM with a calm set.',
            tracks: [
              { ref: 'L01', reason: 'Crisp acoustic opening' },
              { ref: 'L02', reason: 'Smooth mid-tempo carry' },
              { ref: 'L03', reason: 'Mellow electric texture' },
              { ref: 'L04', reason: 'Warm closing chord' },
            ],
          });
        },
      };

      // Concurrent generateDay calls coalesce into a single 5-slot run (no clobbering writes)
      const [plan1, plan2] = await Promise.all([
        planService.generateDay({ dayTone: 'calm focus' }, deps),
        planService.generateDay({ dayTone: 'calm focus' }, deps),
      ]);
      assert.strictEqual(callCount, 5, `Concurrent generateDay must coalesce via ensureInFlight, got ${callCount}`);
      assert.strictEqual(plan1.slots.length, 5);
      assert.strictEqual(plan2.slots.length, 5);

      // Night slot prompt must reflect target slot clock (23:30 / Late Night), strip "2小时后转小雨", and use English instructions
      const nightPrompt = capturedPrompts[4];
      assert.ok(nightPrompt.includes('23:30') && nightPrompt.includes('Late Night'), 'Night slot must inject target slot time context');
      assert.ok(!nightPrompt.includes('2小时后转小雨'), 'Plan slot prompt must strip short-horizon rain forecast');
      assert.ok(nightPrompt.includes('Output strictly valid JSON only'), 'English host must trigger English generatePlanSlot prompt');

      // #36: rerollSlot forwards stationId: 'now', stations, playlists, rotationCtx, blocklist, audioCacheApi without retired moodKey: 'center'
      state.updateSettings({ discoveryMode: 'balanced', pinnedHost: 'tim', djLanguage: 'en', ttsEnabled: false });
      const discoveryMod = require('../server/discovery');
      const origGetDiscoveryPool = discoveryMod.getDiscoveryPool;
      let capturedDiscOpts = null;
      discoveryMod.getDiscoveryPool = async (opts) => {
        capturedDiscOpts = opts;
        return { tracks: [], stats: {} };
      };
      try {
        const customAudioCache = { isTrackPlayable: async () => true };
        const rerollRes = await planService.rerollSlot('morning', {
          ...deps,
          discoveryPool: undefined,
          audioCacheApi: customAudioCache,
          blocklist: { trackIds: ['500'], artists: [] },
        });
        assert.ok(rerollRes && rerollRes.slot && rerollRes.slot.id === 'morning');
        assert.ok(capturedDiscOpts, 'rerollSlot must call discovery.getDiscoveryPool when discoveryPool is omitted');
        assert.strictEqual(capturedDiscOpts.stationId, 'now');
        assert.strictEqual('moodKey' in capturedDiscOpts, false, 'rerollSlot must not pass retired moodKey: center');
        assert.ok(Array.isArray(capturedDiscOpts.playlists) && capturedDiscOpts.playlists.length > 0);
        assert.ok(capturedDiscOpts.rotationCtx && capturedDiscOpts.blocklist && capturedDiscOpts.audioCacheApi === customAudioCache);
        assert.ok(capturedDiscOpts.stations && Array.isArray(capturedDiscOpts.stations.stations));
      } finally {
        discoveryMod.getDiscoveryPool = origGetDiscoveryPool;
      }
    } finally {
      for (const m of mods) delete require.cache[require.resolve(m)];
      if (prevDataEnv === undefined) delete process.env.CHRISFM_DATA_DIR;
      else process.env.CHRISFM_DATA_DIR = prevDataEnv;
      if (prevBgEnv === undefined) delete process.env.CHRISFM_DISABLE_BACKGROUND;
      else process.env.CHRISFM_DISABLE_BACKGROUND = prevBgEnv;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  // P9 (M2B #19): forwardSlotHandoverToBroadcast pushes handed_over slot tracks + pendingBridge to public broadcast
  await test('P9 (#19): forwardSlotHandoverToBroadcast forwards slot handover into public defaultBroadcast', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrisfm-plan-ho-'));
    const prevDataEnv = process.env.CHRISFM_DATA_DIR;
    const prevBgEnv = process.env.CHRISFM_DISABLE_BACKGROUND;
    const prevPubEnv = process.env.CHRISFM_PUBLIC_MODE;
    process.env.CHRISFM_DATA_DIR = tmpDir;
    process.env.CHRISFM_DISABLE_BACKGROUND = '1';
    process.env.CHRISFM_PUBLIC_MODE = '1';
    const mods = [
      '../server/state',
      '../server/access',
      '../server/radio-engine',
      '../server/broadcast',
    ];
    for (const m of mods) delete require.cache[require.resolve(m)];
    try {
      const radioEngine = require('../server/radio-engine');
      const broadcast = require('../server/broadcast');
      const live = broadcast.defaultBroadcast;
      live.registerListener({ clientId: 'u-plan-ho', role: 'listener', nickname: 'PlanListener' });
      live.syncFromAdminAction({
        tracks: [{ id: 'cur_ho', name: 'Before Handover', artist: 'Band Before', durationSec: 200 }],
        replaceCurrent: true,
      });

      const forwarded = radioEngine.forwardSlotHandoverToBroadcast({
        action: 'handed_over',
        slot: { id: 'evening', title: '傍晚时分' },
        tracks: [
          { id: 'ho_1', name: 'Evening Cut 1', artist: 'Evening Artist', durationSec: 210 },
          { id: 'ho_2', name: 'Evening Cut 2', artist: 'Evening Artist', durationSec: 195 },
        ],
        pendingBridge: {
          key: 'cur_ho->ho_1',
          hostId: 'hean',
          hostName: '何安',
          segmentType: 'slot_handover',
          segmentTitle: '傍晚时分 · 交接播报',
          say: '天色慢慢暗下来了，我们进入傍晚时段。',
          text: '天色慢慢暗下来了，我们进入傍晚时段。',
          parts: [{ text: '天色慢慢暗下来了，我们进入傍晚时段。', ttsUrl: '/api/tts/ho_0.mp3' }],
        },
      });
      assert.strictEqual(forwarded, true);
      assert.strictEqual(live.currentTrack.id, 'cur_ho', 'handover sync must use replaceCurrent:false');
      assert.ok(live.queue.some((t) => String(t.id) === 'ho_1'), 'handover tracks must enter public queue');
      const ho1 = live.queue.find((t) => String(t.id) === 'ho_1');
      assert.ok(ho1 && ho1.pendingIntro && ho1.pendingIntro.text.includes('傍晚时段'), 'pendingBridge must attach to ho_1');
      assert.strictEqual(radioEngine.forwardSlotHandoverToBroadcast({ action: 'noop' }), false);
      live.destroy();
    } finally {
      for (const m of mods) delete require.cache[require.resolve(m)];
      if (prevDataEnv === undefined) delete process.env.CHRISFM_DATA_DIR;
      else process.env.CHRISFM_DATA_DIR = prevDataEnv;
      if (prevBgEnv === undefined) delete process.env.CHRISFM_DISABLE_BACKGROUND;
      else process.env.CHRISFM_DISABLE_BACKGROUND = prevBgEnv;
      if (prevPubEnv === undefined) delete process.env.CHRISFM_PUBLIC_MODE;
      else process.env.CHRISFM_PUBLIC_MODE = prevPubEnv;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  console.log(`\nAll ${passed} plan & auto-drift tests passed!`);
}

run().catch((err) => {
  console.error('\n[FAIL]', err);
  process.exit(1);
});
