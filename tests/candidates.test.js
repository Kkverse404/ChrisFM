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
    const group = i % 4;
    const pl = group === 0 ? '深夜微醺' : group === 1 ? '摇滚现场' : group === 2 ? '午后清流' : '都会夜驾';
    list.push({
      id: i,
      name: `Track ${i}`,
      artist: `Artist ${Math.ceil(i / 4)}`,
      album: `Album ${i}`,
      fromPlaylists: [pl],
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

  console.log('Running candidates test suite (C1-C4)...');

  // C1: No blocked songs, max 2 per artist, unique refs
  await test('C1: excludes blocked songs, caps max 2 tracks per artist, and assigns unique refs', () => {
    const songs = makeSongs(200);
    const plays = Array.from({ length: 15 }, (_, i) => ({ id: i + 1, artist: `BlockedA${i}`, ts: Date.now() - i * 1000 }));
    const ctx = rotation.buildRotationContext({ plays, queueIds: [16, 17], stats: {}, librarySize: songs.length });

    const set = candidates.buildCandidateSet({
      songs,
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
    const a = candidates.buildCandidateSet({ songs, rotationCtx: ctx, discoveryMode: 'library_only', rng: makeRng(11) });
    const b = candidates.buildCandidateSet({ songs, rotationCtx: ctx, discoveryMode: 'library_only', rng: makeRng(999) });
    const firstA = a.text.split('\n').find((l) => l.startsWith('L01'));
    const firstB = b.text.split('\n').find((l) => l.startsWith('L01'));
    assert.ok(firstA && firstB);
    assert.notStrictEqual(firstA, firstB, 'Different RNG seeds should produce different first candidate lines');
  });

  // C3: With a mood quadrant, matching tracks account for ~72% of library lane
  await test('C3: active mood quadrant fills roughly 72% of library lane with mood-matched songs', () => {
    const songs = makeSongs(320);
    const ctx = rotation.buildRotationContext({ plays: [], queueIds: [], stats: {}, librarySize: songs.length });
    const mood = {
      quadrant: 'tipsy',
      playlists: ['深夜微醺'],
      artists: [],
    };
    const set = candidates.buildCandidateSet({
      songs,
      mood,
      rotationCtx: ctx,
      discoveryMode: 'library_only',
      limits: { library: 70 },
      rng: makeRng(77),
    });
    const matched = set.library.filter((e) => (e.track.fromPlaylists || []).includes('深夜微醺')).length;
    const ratio = matched / set.library.length;
    assert.ok(ratio >= 0.65 && ratio <= 0.80, `Expected ~72% mood match ratio, got ${(ratio * 100).toFixed(1)}% (${matched}/${set.library.length})`);
  });

  // C4: library_only omits discovery lane; explore includes up to 30 discovery candidates
  await test('C4: library_only has 0 discovery candidates; explore includes 30 discovery candidates', () => {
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
      rotationCtx: ctx,
      discoveryPool,
      discoveryMode: 'library_only',
      rng: makeRng(3),
    });
    assert.strictEqual(onlyLib.discovery.length, 0);
    assert.ok(!onlyLib.text.includes('N01'), 'library_only prompt text must omit N-lane');

    const explore = candidates.buildCandidateSet({
      songs,
      rotationCtx: ctx,
      discoveryPool,
      discoveryMode: 'explore',
      rng: makeRng(3),
    });
    assert.strictEqual(explore.discovery.length, 30);
    assert.ok(explore.text.includes('N01') && explore.text.includes('N30'));
  });

  console.log(`\nAll ${passed} candidates tests passed!`);
}

run().catch((err) => {
  console.error('\n[FAIL]', err);
  process.exit(1);
});
