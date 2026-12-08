const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const rotation = require(path.join(ROOT, 'server', 'rotation.js'));

function makeRng(seed = 42) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

async function run() {
  let passed = 0;
  async function test(name, fn) {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  }

  console.log('Running rotation test suite (R1-R6)...');

  // R1: Last 150 played songs + current queue are blocked; 151st is NOT blocked
  await test('R1: blocks last 150 played tracks + queueIds; 151st played track is allowed', () => {
    const now = Date.now();
    const plays = [];
    for (let i = 1; i <= 160; i++) {
      plays.push({ id: i, name: `Song ${i}`, artist: `Artist ${i}`, ts: now - (161 - i) * 60000 });
    }
    const ctx = rotation.buildRotationContext({
      plays,
      queueIds: [999, 1000],
      stats: {},
      librarySize: 1000,
      now,
    });
    assert.strictEqual(ctx.windowSize, 150);
    // Most recent 150 are ids 11..160
    assert.strictEqual(rotation.isBlocked(ctx, { id: 160 }), true);
    assert.strictEqual(rotation.isBlocked(ctx, { id: 11 }), true);
    assert.strictEqual(rotation.isBlocked(ctx, { id: 10 }), false, '151st track (id=10) must NOT be blocked');
    assert.strictEqual(rotation.isBlocked(ctx, { id: 999 }), true, 'queueId must be blocked');
    assert.strictEqual(rotation.isBlocked(ctx, { id: 1000 }), true, 'queueId must be blocked');
  });

  // R2: Multi-artist splitting (`A / B`), last 2 hard blocked, last 10 soft 0.25x
  await test('R2: splits multi-artist strings (A / B), hard-blocks last 2 artists & soft-cools last 10 to 0.25', () => {
    const parts = rotation.splitArtists('Artist A / Artist B & Artist C');
    assert.deepStrictEqual(parts, ['artist a', 'artist b', 'artist c']);

    const now = Date.now();
    const plays = [];
    for (let i = 1; i <= 12; i++) {
      plays.push({
        id: i,
        name: `Track ${i}`,
        artist: i === 12 ? 'Alpha / Beta' : i === 8 ? 'Gamma / Delta' : `Other ${i}`,
        ts: now - (13 - i) * 60000,
      });
    }
    const ctx = rotation.buildRotationContext({
      plays,
      queueIds: [],
      stats: {},
      librarySize: 500,
      now,
    });
    assert.strictEqual(ctx.hardArtists.has('alpha'), true);
    assert.strictEqual(ctx.hardArtists.has('beta'), true);
    assert.strictEqual(ctx.softArtists.has('gamma'), true);
    assert.strictEqual(ctx.softArtists.has('delta'), true);

    const wHard = rotation.weightOf({ id: 500, artist: 'Beta' }, ctx);
    assert.strictEqual(wHard, 0, 'hard-cooled artist weight must be 0');

    const wNormal = rotation.weightOf({ id: 501, artist: 'Fresh Artist' }, ctx);
    const wSoft = rotation.weightOf({ id: 502, artist: 'Gamma' }, ctx);
    assert.ok(Math.abs(wSoft / wNormal - 0.25) < 0.001, `soft artist weight should be 0.25x normal, got ${wSoft}/${wNormal}`);
  });

  // R3: Weight ordering (unplayed > long ago > recently played; same recency -> fewer plays higher)
  await test('R3: weight ordering prefers unplayed > long-ago > recent, and fewer playCount when recency ties', () => {
    const now = Date.now();
    const dayMs = 24 * 3600 * 1000;
    const stats = {
      '2': { c: 1, t: now - 25 * dayMs },
      '3': { c: 1, t: now - 1 * dayMs },
      '4': { c: 10, t: now - 10 * dayMs },
      '5': { c: 1, t: now - 10 * dayMs },
    };
    const ctx = rotation.buildRotationContext({
      plays: [],
      queueIds: [],
      stats,
      librarySize: 500,
      now,
    });
    const wUnplayed = rotation.weightOf({ id: 1, artist: 'A1' }, ctx);
    const wOld = rotation.weightOf({ id: 2, artist: 'A2' }, ctx);
    const wRecent = rotation.weightOf({ id: 3, artist: 'A3' }, ctx);
    const wHighCount = rotation.weightOf({ id: 4, artist: 'A4' }, ctx);
    const wLowCount = rotation.weightOf({ id: 5, artist: 'A5' }, ctx);

    assert.ok(wUnplayed > wOld, `unplayed (${wUnplayed}) should exceed long-ago (${wOld})`);
    assert.ok(wOld > wRecent, `long-ago (${wOld}) should exceed recent (${wRecent})`);
    assert.ok(wLowCount > wHighCount, `lower count (${wLowCount}) should exceed higher count (${wHighCount})`);
  });

  // R4: Fixed-seed weightedSample 2000 trials
  await test('R4: weightedSample yields unique unblocked picks and strongly favors unplayed tracks', () => {
    const now = Date.now();
    const dayMs = 24 * 3600 * 1000;
    const items = [
      { id: 1, artist: 'Blocked' },
      { id: 2, artist: 'Unplayed' },
      { id: 3, artist: 'Recent' },
      { id: 4, artist: 'Mid' },
    ];
    const ctx = rotation.buildRotationContext({
      plays: [{ id: 1, artist: 'Blocked', ts: now - 1000 }],
      queueIds: [],
      stats: {
        '3': { c: 8, t: now - 0.5 * dayMs },
        '4': { c: 2, t: now - 10 * dayMs },
      },
      librarySize: 500,
      now,
    });
    const effWeight = (it) => (rotation.isBlocked(ctx, it) ? 0 : rotation.weightOf(it, ctx));
    const rng = makeRng(20261208);
    let hitsUnplayed = 0;
    let hitsRecent = 0;
    for (let i = 0; i < 2000; i++) {
      const picked = rotation.weightedSample(items, 1, effWeight, rng);
      assert.strictEqual(picked.length, 1);
      assert.notStrictEqual(picked[0].id, 1, 'blocked track must never be sampled');
      if (picked[0].id === 2) hitsUnplayed++;
      if (picked[0].id === 3) hitsRecent++;
    }
    assert.ok(hitsUnplayed > hitsRecent * 2, `unplayed (${hitsUnplayed}) must significantly out-sample recent (${hitsRecent})`);

    const multi = rotation.weightedSample(items, 3, effWeight, makeRng(7));
    const uniqueIds = new Set(multi.map((t) => t.id));
    assert.strictEqual(uniqueIds.size, multi.length, 'weightedSample must not return duplicates');
    assert.strictEqual(uniqueIds.has(1), false);
  });

  // R5: 200-song library shrinks block window automatically to 80
  await test('R5: 200-song library automatically shrinks windowSize to 80', () => {
    const plays = Array.from({ length: 120 }, (_, i) => ({ id: i + 1, artist: `A${i}`, ts: i * 1000 }));
    const ctx = rotation.buildRotationContext({
      plays,
      queueIds: [],
      stats: {},
      librarySize: 200,
    });
    assert.strictEqual(ctx.windowSize, 80);
    assert.strictEqual(ctx.blockedIds.size, 80);
    assert.strictEqual(ctx.blockedIds.has('120'), true);
    assert.strictEqual(ctx.blockedIds.has('41'), true);
    assert.strictEqual(ctx.blockedIds.has('40'), false);
  });

  // R6: state.recordPlay caps plays at 500, maintains play-stats, and bootstraps from legacy 100-entry plays.json
  await test('R6: state.recordPlay caps plays at 500, updates play-stats, and bootstraps legacy 100-entry plays.json', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrisfm-r6-'));
    const stateModPath = require.resolve(path.join(ROOT, 'server', 'state.js'));
    const prevEnv = process.env.CHRISFM_DATA_DIR;
    try {
      // Seed legacy 100-entry plays.json without play-stats.json
      const legacyPlays = Array.from({ length: 100 }, (_, i) => ({
        id: (i % 50) + 1,
        name: `Legacy ${(i % 50) + 1}`,
        artist: `Artist ${(i % 50) + 1}`,
        ts: 1700000000000 + i * 1000,
      }));
      fs.writeFileSync(path.join(tmpDir, 'plays.json'), JSON.stringify(legacyPlays), 'utf8');

      process.env.CHRISFM_DATA_DIR = tmpDir;
      delete require.cache[stateModPath];
      const state = require(stateModPath);

      const bootstrapped = state.getPlayStats();
      assert.strictEqual(bootstrapped.tracks['1'].c, 2, 'legacy plays.json should bootstrap play counts');
      assert.strictEqual(bootstrapped.tracks['1'].t, 1700000000000 + 50 * 1000);

      for (let i = 1; i <= 520; i++) {
        state.recordPlay({ id: i, name: `New ${i}`, artist: `Art ${i}` });
      }
      const allPlays = state.getPlays();
      assert.strictEqual(allPlays.length, 500, 'plays.json must cap at 500 records');
      const stats = state.getPlayStats();
      assert.strictEqual(stats.tracks['1'].c, 3, 'song 1 played twice in legacy + once in new');
      assert.strictEqual(stats.tracks['520'].c, 1);
      assert.ok(stats.tracks['520'].t > 0);
    } finally {
      delete require.cache[stateModPath];
      if (prevEnv === undefined) delete process.env.CHRISFM_DATA_DIR;
      else process.env.CHRISFM_DATA_DIR = prevEnv;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  console.log(`\nAll ${passed} rotation tests passed!`);
}

run().catch((err) => {
  console.error('\n[FAIL]', err);
  process.exit(1);
});
