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

  console.log('Running discovery test suite (N1-N5)...');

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
        { id: 101, name: 'Duvet', artist: 'Bôa', fromPlaylists: ['我喜欢的音乐'], durationMs: 200000 },
        { id: 102, name: 'Night Song', artist: 'Alpha', fromPlaylists: ['我喜欢的音乐'], durationMs: 210000 },
      ];
      const mockNetease = {
        getSimilarSongs: async () => [
          { id: 101, name: 'Duvet', artist: 'Bôa', durationMs: 200000 },
          { id: 999, name: 'duvet (live)', artist: 'Bôa', durationMs: 200000 },
          { id: 201, name: 'Fresh One', artist: 'NewBand', durationMs: 195000 },
          { id: 202, name: 'Tiny Interlude', artist: 'Short', durationMs: 30000 },
        ],
        getRecommendSongs: async () => [{ id: 203, name: 'Daily Gem', artist: 'GemBand', durationMs: 220000 }],
        getPersonalFm: async () => [{ id: 204, name: 'FM Gem', artist: 'FmBand', durationMs: 205000 }],
      };

      const res = await discovery.getDiscoveryPool({
        stationId: 's2',
        station: { id: 's2', kind: 'personal', trackIds: [101, 102] },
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
      assert.strictEqual(res.stationId, 's2');
      assert.ok(res.tracks.every((t) => t.isDiscovery === true));
    });

    // N2: Daily recommend caches per day & similar pool caches per stationId
    await test('N2: daily recommend caches per day & similar cache is keyed by stationId', async () => {
      discovery.clearDiscoveryCaches();
      const dailyFile = state.FILES.discoveryDaily;
      if (fs.existsSync(dailyFile)) fs.unlinkSync(dailyFile);

      let recommendCalls = 0;
      let simiCalls = 0;
      const mockNetease = {
        getSimilarSongs: async (seedId) => {
          simiCalls++;
          return [{ id: 500 + simiCalls, name: `Sim ${seedId}`, artist: `SimArt ${simiCalls}`, durationMs: 200000 }];
        },
        getRecommendSongs: async () => {
          recommendCalls++;
          return [{ id: 301, name: 'Daily 1', artist: 'DailyArt', durationMs: 200000 }];
        },
        getPersonalFm: async () => [],
      };
      const songs = [{ id: 1, name: 'Seed', artist: 'SeedArt', durationMs: 200000 }];
      await discovery.getDiscoveryPool({ stationId: 's1', songs, api: mockNetease, stateApi: state });
      await discovery.getDiscoveryPool({ stationId: 's1', songs, api: mockNetease, stateApi: state }); // cache hit for s1
      assert.strictEqual(simiCalls, 1, 'Second call for same stationId s1 should hit stationId cache');

      await discovery.getDiscoveryPool({ stationId: 's3', songs, api: mockNetease, stateApi: state }); // cache miss for s3
      assert.strictEqual(simiCalls, 2, 'Different stationId s3 must fetch fresh station similar pool');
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
        stationId: 's5',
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

    // N4: Seeds drawn from station-bound tracks on personal stations (s1..s5)
    await test('N4: picks similarity seeds strictly from station-bound trackIds on s1..s5', async () => {
      discovery.clearDiscoveryCaches();
      const requestedSeedIds = [];
      const songs = [
        { id: 1001, name: 'Jazz 1', artist: 'J1', durationMs: 200000 },
        { id: 1002, name: 'Jazz 2', artist: 'J2', durationMs: 200000 },
        { id: 2001, name: 'Metal 1', artist: 'M1', durationMs: 200000 },
        { id: 2002, name: 'Metal 2', artist: 'M2', durationMs: 200000 },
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
        stationId: 's2',
        station: { id: 's2', kind: 'personal', trackIds: [1001, 1002] },
        songs,
        api: mockNetease,
        stateApi: state,
      });
      assert.ok(requestedSeedIds.length >= 1, 'should request similar songs for station seeds');
      assert.ok(
        requestedSeedIds.every((id) => id === 1001 || id === 1002),
        `Expected seeds from s2 bound trackIds (1001/1002), got ${requestedSeedIds.join(',')}`
      );
    });

    // N5: 108.0 fresh triggers dynamic liked-seed rotation when remaining unplayed discovery pool < 12
    await test('N5: fresh rotates liked seeds dynamically when remaining unplayed discovery pool drops below 12', async () => {
      discovery.clearDiscoveryCaches();
      const dailyFile = state.FILES.discoveryDaily;
      if (fs.existsSync(dailyFile)) fs.unlinkSync(dailyFile);

      const playlists = [{ id: 1, name: '我喜欢的音乐', isLiked: true, isUserCreated: true }];
      const songs = Array.from({ length: 12 }, (_, i) => ({
        id: 100 + i,
        name: `Liked ${i + 1}`,
        artist: `LikedArt ${i + 1}`,
        pop: 85,
        durationMs: 210000,
        fromPlaylists: ['我喜欢的音乐'],
      }));

      const seedWaves = [];
      let nextDiscId = 7000;
      const mockNetease = {
        getSimilarSongs: async (seedId) => {
          seedWaves.push(seedId);
          return Array.from({ length: 5 }, () => {
            const id = ++nextDiscId;
            return { id, name: `FreshSim ${id}`, artist: `FreshSimArt ${id}`, durationMs: 205000 };
          });
        },
        getRecommendSongs: async () => [],
        getPersonalFm: async () => {
          const id = ++nextDiscId;
          return [{ id, name: `FreshFm ${id}`, artist: `FreshFmArt ${id}`, durationMs: 200000 }];
        },
      };

      // First call gets >= 12 tracks (3 seeds * 5 + fm >= 16) -> no rotation needed
      const first = await discovery.getDiscoveryPool({
        stationId: 'fresh',
        playlists,
        songs,
        plays: [],
        api: mockNetease,
        stateApi: state,
      });
      const firstWaveSeeds = [...seedWaves];
      assert.strictEqual(first.rotated, false);
      assert.ok(first.tracks.length >= 12);

      // Mark most of first pool as played so remaining unplayed < 12 -> MUST trigger dynamic seed rotation!
      const playedList = first.tracks.slice(0, Math.max(0, first.tracks.length - 4)).map((t) => ({
        id: t.id,
        name: t.name,
        artist: t.artist,
        ts: Date.now() - 5000,
      }));
      const second = await discovery.getDiscoveryPool({
        stationId: 'fresh',
        playlists,
        songs,
        plays: playedList,
        api: mockNetease,
        stateApi: state,
      });

      assert.strictEqual(second.rotated, true, 'Must trigger dynamic seed rotation when remaining unplayed < 12');
      const newSeeds = seedWaves.slice(firstWaveSeeds.length);
      assert.ok(newSeeds.length >= 1, 'Must pick new liked seeds on rotation');
      assert.ok(
        newSeeds.every((id) => !firstWaveSeeds.includes(id)),
        `Rotated seeds (${newSeeds.join(',')}) must differ from prior wave (${firstWaveSeeds.join(',')})`
      );
      const playedIdSet = new Set(playedList.map((p) => p.id));
      assert.ok(second.tracks.every((t) => !playedIdSet.has(t.id)), 'Rotated fresh pool must exclude all played tracks');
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
