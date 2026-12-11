const assert = require('assert');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const rotation = require(path.join(ROOT, 'server', 'rotation.js'));
const candidates = require(path.join(ROOT, 'server', 'candidates.js'));

function makeRng(seed = 1) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function makeSongs(count = 240) {
  const list = [];
  for (let i = 1; i <= count; i++) {
    list.push({
      id: i,
      name: `Track ${i}`,
      artist: `Artist ${Math.ceil(i / 4)}`,
      album: `Album ${i}`,
      fromPlaylists: ['我喜欢的音乐'],
      isLiked: true,
    });
  }
  return list;
}

async function run() {
  let passed = 0;
  async function test(name, fn) {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  }

  console.log('Running candidates test suite (C1-C5)...');

  // C1: No blocked songs, max 2 per artist, unique refs
  await test('C1: excludes blocked songs, caps max 2 tracks per artist, and assigns unique refs', () => {
    const songs = makeSongs(200);
    const plays = Array.from({ length: 15 }, (_, i) => ({ id: i + 1, artist: `BlockedA${i}`, ts: Date.now() - i * 1000 }));
    const ctx = rotation.buildRotationContext({ plays, queueIds: [16, 17], stats: {}, librarySize: songs.length });

    const set = candidates.buildCandidateSet({
      songs,
      activeStationId: 'now',
      rotationCtx: ctx,
      discoveryPool: [],
      discoveryMode: 'library_only',
      limits: { library: 60 },
      rng: makeRng(101),
    });

    const refs = new Set();
    const artistCounts = new Map();
    assert.ok(set.library.length >= 40, `Expected substantial library candidates, got ${set.library.length}`);
    for (const entry of set.library) {
      const { ref, track } = entry;
      assert.strictEqual(ctx.blockedIds.has(String(track.id)), false, `Blocked song ${track.id} leaked into candidates`);
      assert.strictEqual(refs.has(ref), false, `Duplicate ref ${ref}`);
      refs.add(ref);
      const primary = rotation.splitArtists(track.artist)[0];
      artistCounts.set(primary, (artistCounts.get(primary) || 0) + 1);
      assert.ok(artistCounts.get(primary) <= 2, `Artist ${primary} exceeded cap of 2 (${artistCounts.get(primary)})`);
    }
    assert.strictEqual(set.byRef.size, set.library.length);
  });

  // C2: Two different seeds produce different first lines (not fixed stride)
  await test('C2: two different RNG seeds produce different candidate order / first line', () => {
    const songs = makeSongs(200);
    const ctx = rotation.buildRotationContext({ plays: [], queueIds: [], stats: {}, librarySize: songs.length });
    const a = candidates.buildCandidateSet({ songs, activeStationId: 'now', rotationCtx: ctx, discoveryMode: 'library_only', rng: makeRng(11) });
    const b = candidates.buildCandidateSet({ songs, activeStationId: 'now', rotationCtx: ctx, discoveryMode: 'library_only', rng: makeRng(999) });
    const firstA = a.text.split('\n').find((l) => l.startsWith('L01'));
    const firstB = b.text.split('\n').find((l) => l.startsWith('L01'));
    assert.ok(firstA && firstB);
    assert.notStrictEqual(firstA, firstB, 'Different RNG seeds should produce different first candidate lines');
  });

  // C3: Active personal station (s1..s5) fills ~82% of library lane with station-bound tracks
  await test('C3: active personal station fills roughly 82% of library lane with station-bound tracks', () => {
    const songs = makeSongs(320);
    const ctx = rotation.buildRotationContext({ plays: [], queueIds: [], stats: {}, librarySize: songs.length });
    const boundIds = songs.filter((s) => s.id % 3 === 0).map((s) => s.id);
    const boundSet = new Set(boundIds);
    const station = {
      id: 's2',
      freq: '94.8',
      name: '微醺',
      kind: 'personal',
      energy: 0.38,
      clusterStyle: 'jazz_soul',
      trackIds: boundIds,
      topArtists: [],
      genres: ['爵士'],
      sourceDesc: '红心蒸馏',
    };
    const set = candidates.buildCandidateSet({
      songs,
      activeStationId: 's2',
      station,
      rotationCtx: ctx,
      discoveryMode: 'library_only',
      limits: { library: 70 },
      rng: makeRng(77),
    });
    const matched = set.library.filter((e) => boundSet.has(e.track.id)).length;
    const ratio = matched / set.library.length;
    assert.ok(
      ratio >= 0.75 && ratio <= 0.88,
      `Expected ~82% station-bound match ratio, got ${(ratio * 100).toFixed(1)}% (${matched}/${set.library.length})`
    );
  });

  // C4: library_only omits discovery lane on 'now'; explore includes up to 30 discovery candidates
  await test('C4: library_only has 0 discovery candidates on now; explore includes 30 discovery candidates', () => {
    const songs = makeSongs(120);
    const discoveryPool = Array.from({ length: 45 }, (_, i) => ({
      id: 9000 + i,
      name: `New Song ${i + 1}`,
      artist: `New Artist ${i + 1}`,
      isDiscovery: true,
      discoverySource: 'similar',
    }));
    const ctx = rotation.buildRotationContext({ plays: [], queueIds: [], stats: {}, librarySize: songs.length });

    const onlyLib = candidates.buildCandidateSet({
      songs,
      activeStationId: 'now',
      rotationCtx: ctx,
      discoveryPool,
      discoveryMode: 'library_only',
      rng: makeRng(3),
    });
    assert.strictEqual(onlyLib.discovery.length, 0);
    assert.ok(!onlyLib.text.includes('N01'), 'library_only prompt text must omit N-lane');

    const explore = candidates.buildCandidateSet({
      songs,
      activeStationId: 'now',
      rotationCtx: ctx,
      discoveryPool,
      discoveryMode: 'explore',
      rng: makeRng(3),
    });
    assert.strictEqual(explore.discovery.length, 30);
    assert.ok(explore.text.includes('N01') && explore.text.includes('N30'));
  });

  // C5: 108.0 fresh station forces libraryLimit=0 and strictly excludes library & played tracks
  await test('C5: activeStationId fresh forces library=0 and 100% outside-library unplayed discovery', () => {
    const songs = makeSongs(40);
    const plays = [{ id: 9001, name: 'Played Disc', artist: 'Old Disc', ts: Date.now() - 86400000 }];
    const ctx = rotation.buildRotationContext({ plays, stats: { '9002': { c: 2, t: Date.now() - 10000 } }, librarySize: songs.length });
    const discoveryPool = [
      { id: 1, name: 'Track 1', artist: 'Artist 1', isDiscovery: true }, // in library
      { id: 9001, name: 'Played Disc', artist: 'Old Disc', isDiscovery: true }, // in plays
      { id: 9002, name: 'Stats Played', artist: 'Old Disc 2', isDiscovery: true }, // in play stats
      ...Array.from({ length: 15 }, (_, i) => ({
        id: 9100 + i,
        name: `Pure Fresh ${i}`,
        artist: `Fresh Artist ${i}`,
        isDiscovery: true,
        discoverySource: 'similar',
      })),
    ];

    const freshSet = candidates.buildCandidateSet({
      songs,
      plays,
      activeStationId: 'fresh',
      rotationCtx: ctx,
      discoveryPool,
      discoveryMode: 'library_only',
      rng: makeRng(9),
    });

    assert.strictEqual(freshSet.library.length, 0);
    assert.strictEqual(freshSet.discovery.length, 15);
    assert.ok(!freshSet.text.includes('L01'));
    assert.ok(freshSet.discovery.every((e) => e.track.id >= 9100));
  });

  await test('C6: keeps Intoxicated, obeys suppressWeather, and omits duplicate ## 当前频点 header by default', () => {
    const songs = [
      { id: 1, name: 'Intoxicated', artist: 'Martin Solveig', pop: 90, isLiked: true },
      { id: 2, name: 'TED Talk English', artist: 'TED', pop: 50, isLiked: true },
    ];
    const setDefault = candidates.buildCandidateSet({
      songs,
      activeStationId: 'now',
      weather: { radioBrief: '窗外下着小雨' },
      suppressWeather: true,
      discoveryMode: 'library_only',
      rng: makeRng(3),
    });
    assert.strictEqual(setDefault.library.length, 1);
    assert.strictEqual(setDefault.library[0].track.name, 'Intoxicated');
    assert.ok(!setDefault.text.includes('## 当前频点'), 'Default candidate text should not duplicate ## 当前频点 header');
    assert.ok(!setDefault.text.includes('窗外下着小雨'), 'suppressWeather must suppress weather text');

    const setWithHeader = candidates.buildCandidateSet({
      songs,
      activeStationId: 'now',
      weather: { radioBrief: '窗外下着小雨' },
      suppressWeather: true,
      includeStationHeader: true,
      discoveryMode: 'library_only',
      rng: makeRng(3),
    });
    assert.ok(setWithHeader.text.includes('## 当前频点'));
    assert.ok(!setWithHeader.text.includes('窗外下着小雨'), 'includeStationHeader must still honor suppressWeather');
  });

  // C7 (#24): When blocklist is omitted, buildCandidateSet merges accountSignals disliked.trackIds & disliked.artistIds
  await test('C7 (#24): buildCandidateSet excludes disliked.trackIds and disliked.artistIds via accountSignals.getEffectiveBlocklist', () => {
    const fs = require('fs');
    const os = require('os');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrisfm-cand-m3a-'));
    const prevDataDir = process.env.CHRISFM_DATA_DIR;
    const mods = ['../server/state', '../server/memory', '../server/account-signals', '../server/candidates'];
    const resolved = mods.map((m) => require.resolve(m));
    try {
      process.env.CHRISFM_DATA_DIR = tmpDir;
      for (const id of resolved) delete require.cache[id];
      const st = require('../server/state');
      const candMod = require('../server/candidates');
      st.writeJsonAtomic(path.join(tmpDir, 'account-signals.json'), {
        version: 1,
        uid: 1,
        updatedAt: Date.now(),
        fetchedAt: Date.now(),
        followedArtists: [{ id: 7701, name: 'Disliked Band' }],
        allTimeTop: [],
        weekTop: [],
        recentSongs: [],
        stylePreference: [],
        recentAlbums: [],
        disliked: { trackIds: ['11'], artistIds: ['7701'] },
      });

      const songs = [
        { id: 11, name: 'Disliked Cut', artist: 'Clean 1', artistIds: [1], fromPlaylists: ['我喜欢的音乐'], isLiked: true },
        { id: 12, name: 'Disliked ArtistId Cut', artist: 'Alias', artistIds: [7701], fromPlaylists: ['我喜欢的音乐'], isLiked: true },
        { id: 13, name: 'Disliked Name Cut', artist: 'Disliked Band', fromPlaylists: ['我喜欢的音乐'], isLiked: true },
        { id: 14, name: 'Allowed Cut', artist: 'Clean 2', artistIds: [2], fromPlaylists: ['我喜欢的音乐'], isLiked: true },
      ];
      const set = candMod.buildCandidateSet({
        songs,
        activeStationId: 'now',
        discoveryMode: 'library_only',
        rng: makeRng(2),
      });
      const ids = set.library.map((e) => String(e.track.id));
      assert.deepStrictEqual(ids, ['14'], 'buildCandidateSet must exclude disliked trackIds and artistIds');
    } finally {
      for (const id of resolved) delete require.cache[id];
      if (prevDataDir === undefined) delete process.env.CHRISFM_DATA_DIR;
      else process.env.CHRISFM_DATA_DIR = prevDataDir;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  console.log(`\nAll ${passed} candidates tests passed!`);
}

run().catch((err) => {
  console.error('\n[FAIL]', err);
  process.exit(1);
});
