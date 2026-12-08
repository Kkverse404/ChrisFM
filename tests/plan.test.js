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

  // P2: slotAt boundary accuracy & brain.getTimeContext evening title === '傍晚夜驾'
  await test('P2: slotAt handles 05:59/06:00/21:59/22:00 boundaries & evening slot is 傍晚夜驾', () => {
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
    assert.strictEqual(eveningCtx.slot, '傍晚夜驾');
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

  // P7: auto-drift adjacent ring, <=0.45 step size, 23:00-07:00 avoids tl, 20m manual courtesy & feature freeze
  await test('P7: auto-drift moves along adjacent ring only, caps displacement <=0.45, avoids tl at night & yields to user/feature', () => {
    const dayNow = new Date(2026, 11, 8, 15, 0, 0).getTime();
    const nightNow = new Date(2026, 11, 8, 23, 30, 0).getTime();

    // Adjacent constraint: from bl, only br or tl are adjacent (NEVER diagonal tr)
    const adjDay = autoDrift.getAdjacentQuads('bl', { avoidSurge: false });
    assert.strictEqual(adjDay.includes('tr'), false, 'bl must never jump diagonally to tr');
    assert.strictEqual(adjDay.includes('br'), true);

    // Late night 23:00-07:00 excludes tl
    assert.strictEqual(autoDrift.isLateNightHour(new Date(2026, 11, 8, 23, 0, 0)), true);
    assert.strictEqual(autoDrift.isLateNightHour(new Date(2026, 11, 8, 3, 0, 0)), true);
    assert.strictEqual(autoDrift.isLateNightHour(new Date(2026, 11, 8, 14, 0, 0)), false);
    const adjNight = autoDrift.getAdjacentQuads('bl', { avoidSurge: true });
    assert.strictEqual(adjNight.includes('tl'), false, 'Late night must exclude tl surge');

    // Step through songs from bl -> reaches adjacent quad smoothly with displacement <= 0.45
    const tracker = autoDrift.createDriftTracker();
    let coord = { x: -0.62, y: -0.36 };
    let steps = 0;
    let reachedTarget = false;
    for (let i = 0; i < 6; i++) {
      const r = tracker.step({
        coord,
        enabled: true,
        featureActive: false,
        lastManualTuneAt: 0,
        now: nightNow,
        rng: () => 0.5,
      });
      if (r.drifted) {
        steps++;
        assert.ok(r.displacement <= 0.45, `Step displacement ${r.displacement} exceeded 0.45`);
        assert.notStrictEqual(r.targetQuad, 'tl', 'Late night target must never be tl');
        assert.notStrictEqual(r.targetQuad, 'tr', 'From bl must never target diagonal tr');
        coord = r.coord;
        if (autoDrift.getQuadForCoord(coord.x, coord.y) === r.targetQuad) {
          reachedTarget = true;
          break;
        }
      }
    }
    assert.ok(reachedTarget && steps >= 2 && steps <= 5, `Expected smooth 2-5 step crossing, got steps=${steps}, reached=${reachedTarget}`);

    // Manual courtesy (<20 min) freezes drift
    const manualRes = autoDrift.stepDrift({
      coord: { x: -0.5, y: -0.5 },
      enabled: true,
      featureActive: false,
      lastManualTuneAt: dayNow - 5 * 60 * 1000,
      now: dayNow,
    });
    assert.strictEqual(manualRes.drifted, false);
    assert.strictEqual(manualRes.reason, 'manual_courtesy_time');

    // Active feature freezes drift
    const featRes = autoDrift.stepDrift({
      coord: { x: -0.5, y: -0.5 },
      enabled: true,
      featureActive: true,
      lastManualTuneAt: 0,
      now: dayNow,
    });
    assert.strictEqual(featRes.drifted, false);
    assert.strictEqual(featRes.reason, 'feature_active');
  });

  console.log(`\nAll ${passed} plan & auto-drift tests passed!`);
}

run().catch((err) => {
  console.error('\n[FAIL]', err);
  process.exit(1);
});
