const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');

async function run() {
  let passed = 0;
  async function test(name, fn) {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  }

  console.log('Running discovery test suite (N1-N4)...');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrisfm-disc-'));
  const prevEnv = process.env.CHRISFM_DATA_DIR;
  const prevBg = process.env.CHRISFM_DISABLE_BACKGROUND;
  const statePath = require.resolve(path.join(ROOT, 'server', 'state.js'));
  const discPath = require.resolve(path.join(ROOT, 'server', 'discovery.js'));

  try {
    process.env.CHRISFM_DATA_DIR = tmpDir;
    process.env.CHRISFM_DISABLE_BACKGROUND = '1';
    delete require.cache[statePath];
    delete require.cache[discPath];
    const state = require(statePath);
    const discovery = require(discPath);

    // N1: Excludes library IDs AND normalized `name::artist` duplicates
    await test('N1: excludes library IDs and normalized name+artist duplicates', async () => {
      discovery.clearDiscoveryCaches();
      const songs = [
        { id: 101, name: 'Duvet', artist: 'Bôa', fromPlaylists: ['微醺'], durationMs: 200000 },
        { id: 102, name: 'Night Song', artist: 'Alpha', fromPlaylists: ['微醺'], durationMs: 210000 },
      ];
      const mockNetease = {
        getSimilarSongs: async () => [
          { id: 101, name: 'Duvet', artist: 'Bôa', durationMs: 200000 }, // same ID
          { id: 999, name: 'duvet (live)', artist: 'Bôa', durationMs: 200000 }, // same normalized name+artist
          { id: 201, name: 'Fresh One', artist: 'NewBand', durationMs: 195000 },
          { id: 202, name: 'Tiny Interlude', artist: 'Short', durationMs: 30000 }, // <=60s filtered out
        ],
        getRecommendSongs: async () => [{ id: 203, name: 'Daily Gem', artist: 'GemBand', durationMs: 220000 }],
        getPersonalFm: async () => [{ id: 204, name: 'FM Gem', artist: 'FmBand', durationMs: 205000 }],
      };

      const res = await discovery.getDiscoveryPool({
        moodKey: 'tipsy',
        mood: { quadrant: 'tipsy', playlists: ['微醺'] },
        songs,
        api: mockNetease,
        stateApi: state,
      });

      const ids = res.tracks.map((t) => t.id);
      assert.strictEqual(ids.includes(101), false, 'library ID must be excluded');
      assert.strictEqual(ids.includes(999), false, 'duplicate name+artist must be excluded');
      assert.strictEqual(ids.includes(202), false, '<=60s interlude must be excluded');
      assert.strictEqual(ids.includes(201), true);
      assert.strictEqual(ids.includes(203), true);
      assert.strictEqual(ids.includes(204), true);
      assert.ok(res.tracks.every((t) => t.isDiscovery === true));
    });

    // N2: Daily recommend caches per day (second call same day does NOT call API again)
    await test('N2: daily recommend is cached per day and skips second API request on same day', async () => {
      discovery.clearDiscoveryCaches();
      // Reset discovery daily disk file for isolated count
      const dailyFile = state.FILES.discoveryDaily;
      if (fs.existsSync(dailyFile)) fs.unlinkSync(dailyFile);

      let recommendCalls = 0;
      const mockNetease = {
        getSimilarSongs: async () => [],
        getRecommendSongs: async () => {
          recommendCalls++;
          return [{ id: 301, name: 'Daily 1', artist: 'DailyArt', durationMs: 200000 }];
        },
        getPersonalFm: async () => [],
      };
      const songs = [{ id: 1, name: 'Seed', artist: 'SeedArt', durationMs: 200000 }];
      await discovery.getDiscoveryPool({ moodKey: 'zen', mood: { quadrant: 'zen' }, songs, api: mockNetease, stateApi: state });
      await discovery.getDiscoveryPool({ moodKey: 'drive', mood: { quadrant: 'drive' }, songs, api: mockNetease, stateApi: state });
      assert.strictEqual(recommendCalls, 1, `Expected getRecommendSongs to be called once per day, got ${recommendCalls}`);
    });

    // N3: Per-source fault isolation (one source throws, others succeed, reasons populated)
    await test('N3: isolates per-source failure and records failure reason while other two sources return tracks', async () => {
      discovery.clearDiscoveryCaches();
      const mockNetease = {
        getSimilarSongs: async () => [{ id: 401, name: 'Sim Track', artist: 'SimArt', durationMs: 200000 }],
        getRecommendSongs: async () => [{ id: 402, name: 'Daily Track', artist: 'DailyArt', durationMs: 200000 }],
        getPersonalFm: async () => {
          throw new Error('HTTP 403 cookie expired');
        },
      };
      const songs = [{ id: 10, name: 'Seed', artist: 'SeedArt', durationMs: 200000 }];
      const res = await discovery.getDiscoveryPool({
        moodKey: 'surge',
        mood: { quadrant: 'surge' },
        songs,
        api: mockNetease,
        stateApi: state,
      });
      assert.ok(res.tracks.some((t) => t.id === 401), 'similar source must still succeed');
      assert.ok(
        Array.isArray(res.reasons) && res.reasons.some((r) => r.includes('fm:') && r.includes('cookie')),
        `must record failed fm reason, got ${JSON.stringify(res.reasons)}`
      );
    });

    // N4: Seeds drawn from mood-matched playlists
    await test('N4: picks similarity seeds from mood-matched playlists', async () => {
      discovery.clearDiscoveryCaches();
      const requestedSeedIds = [];
      const songs = [
        { id: 1001, name: 'Jazz 1', artist: 'J1', fromPlaylists: ['深夜爵士'], durationMs: 200000 },
        { id: 1002, name: 'Jazz 2', artist: 'J2', fromPlaylists: ['深夜爵士'], durationMs: 200000 },
        { id: 2001, name: 'Metal 1', artist: 'M1', fromPlaylists: ['重金属'], durationMs: 200000 },
        { id: 2002, name: 'Metal 2', artist: 'M2', fromPlaylists: ['重金属'], durationMs: 200000 },
      ];
      const mockNetease = {
        getSimilarSongs: async (seedId) => {
          requestedSeedIds.push(seedId);
          return [{ id: 8000 + seedId, name: `Sim ${seedId}`, artist: `Art ${seedId}`, durationMs: 200000 }];
        },
        getRecommendSongs: async () => [],
        getPersonalFm: async () => [],
      };
      await discovery.getDiscoveryPool({
        moodKey: 'tipsy_jazz',
        mood: { quadrant: 'tipsy', playlists: ['深夜爵士'] },
        songs,
        api: mockNetease,
        stateApi: state,
      });
      assert.ok(requestedSeedIds.length >= 1, 'should request similar songs for mood seeds');
      assert.ok(
        requestedSeedIds.every((id) => id === 1001 || id === 1002),
        `Expected seeds from 深夜爵士 (1001/1002), got ${requestedSeedIds.join(',')}`
      );
    });
  } finally {
    delete require.cache[statePath];
    delete require.cache[discPath];
    if (prevEnv === undefined) delete process.env.CHRISFM_DATA_DIR;
    else process.env.CHRISFM_DATA_DIR = prevEnv;
    if (prevBg === undefined) delete process.env.CHRISFM_DISABLE_BACKGROUND;
    else process.env.CHRISFM_DISABLE_BACKGROUND = prevBg;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(`\nAll ${passed} discovery tests passed!`);
}

run().catch((err) => {
  console.error('\n[FAIL]', err);
  process.exit(1);
});
