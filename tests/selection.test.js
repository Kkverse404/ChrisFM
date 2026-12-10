const assert = require('assert');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const rotation = require(path.join(ROOT, 'server', 'rotation.js'));
const candidates = require(path.join(ROOT, 'server', 'candidates.js'));
const selection = require(path.join(ROOT, 'server', 'selection.js'));
const audioCache = require(path.join(ROOT, 'server', 'audio-cache.js'));

function makeRng(seed = 5) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function makeLib(n = 30) {
  return Array.from({ length: n }, (_, i) => ({
    id: 100 + i,
    name: `LibSong ${i + 1}`,
    artist: `LibArtist ${i + 1}`,
    isDiscovery: false,
  }));
}

function makeDisc(n = 15) {
  return Array.from({ length: n }, (_, i) => ({
    id: 5000 + i,
    name: `DiscSong ${i + 1}`,
    artist: `DiscArtist ${i + 1}`,
    isDiscovery: true,
    discoverySource: 'similar',
  }));
}

async function run() {
  let passed = 0;
  async function test(name, fn) {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  }

  console.log('Running selection test suite (S1-S7)...');

  // S1: ref lookup resolves exact original track
  await test('S1: resolves candidate refs (L01 / N01) directly to exact original tracks', async () => {
    const songs = makeLib(20);
    const discoveryPool = makeDisc(10);
    const ctx = rotation.buildRotationContext({ plays: [], queueIds: [], stats: {}, librarySize: songs.length });
    const cand = candidates.buildCandidateSet({
      songs,
      rotationCtx: ctx,
      discoveryPool,
      discoveryMode: 'balanced',
      rng: makeRng(1),
    });
    const firstLib = cand.byRef.get('L01');
    const firstDisc = cand.byRef.get('N01');

    const res = await selection.resolveSelection({
      rawTracks: [{ ref: 'L01' }, { ref: 'N01' }, { ref: 'L02' }],
      candidateSet: cand,
      songs,
      rotationCtx: ctx,
      discoveryMode: 'balanced',
      discoveryPool,
      targetCount: 3,
      isPlayableFn: async () => true,
      preload: false,
    });
    assert.strictEqual(res.tracks[0].id, firstLib.id);
    assert.strictEqual(res.tracks[1].id, firstDisc.id);
    assert.strictEqual(res.tracks[1].isDiscovery, true);
  });

  // S2: Quota enforcement for balanced / explore / library_only
  await test('S2: enforces discovery quotas (balanced >=1, explore >=2, library_only === 0) without clobbering track 1', async () => {
    const songs = makeLib(30);
    const discoveryPool = makeDisc(12);
    const ctx = rotation.buildRotationContext({ plays: [], queueIds: [], stats: {}, librarySize: songs.length });

    // Balanced (4 tracks, model picked all library) -> must inject >=1 discovery and keep track 0 intact
    const bal4 = await selection.resolveSelection({
      rawTracks: songs.slice(0, 4),
      songs,
      rotationCtx: ctx,
      discoveryMode: 'balanced',
      discoveryPool,
      targetCount: 4,
      isPlayableFn: async () => true,
      preload: false,
    });
    assert.strictEqual(bal4.tracks.length, 4);
    assert.strictEqual(bal4.tracks[0].id, songs[0].id, 'must not overwrite track 1');
    assert.ok(bal4.tracks.filter((t) => t.isDiscovery).length >= 1);

    // Balanced (3 tracks) -> >=1 discovery
    const bal3 = await selection.resolveSelection({
      rawTracks: songs.slice(0, 3),
      songs,
      rotationCtx: ctx,
      discoveryMode: 'balanced',
      discoveryPool,
      targetCount: 3,
      isPlayableFn: async () => true,
      preload: false,
    });
    assert.ok(bal3.tracks.filter((t) => t.isDiscovery).length >= 1);

    // Explore (4 tracks) -> >=2 discovery
    const exp4 = await selection.resolveSelection({
      rawTracks: songs.slice(0, 4),
      songs,
      rotationCtx: ctx,
      discoveryMode: 'explore',
      discoveryPool,
      targetCount: 4,
      isPlayableFn: async () => true,
      preload: false,
    });
    assert.ok(exp4.tracks.filter((t) => t.isDiscovery).length >= 2);

    // library_only (model sneaks in discovery) -> 0 discovery
    const libOnly = await selection.resolveSelection({
      rawTracks: [discoveryPool[0], discoveryPool[1], songs[0], songs[1]],
      songs,
      rotationCtx: ctx,
      discoveryMode: 'library_only',
      discoveryPool,
      targetCount: 4,
      isPlayableFn: async () => true,
      preload: false,
    });
    assert.strictEqual(libOnly.tracks.filter((t) => t.isDiscovery).length, 0);
  });

  // S3: Unplayable discovery track substitutes from discovery pool, NOT library
  await test('S3: unplayable discovery track substitutes from discovery pool instead of library', async () => {
    const songs = makeLib(20);
    const discoveryPool = makeDisc(6);
    const ctx = rotation.buildRotationContext({ plays: [], queueIds: [], stats: {}, librarySize: songs.length });

    const res = await selection.resolveSelection({
      rawTracks: [songs[0], songs[1], discoveryPool[0]],
      songs,
      rotationCtx: ctx,
      discoveryMode: 'balanced',
      discoveryPool,
      targetCount: 3,
      isPlayableFn: async (t) => t.id !== discoveryPool[0].id,
      preload: false,
    });
    const discTracks = res.tracks.filter((t) => t.isDiscovery);
    assert.strictEqual(discTracks.length, 1);
    assert.notStrictEqual(discTracks[0].id, discoveryPool[0].id);
    assert.strictEqual(res.discovery.shortfall, false);
  });

  // S4: Exhausted discovery pool falls back to library and marks discovery.shortfall
  await test('S4: exhausted discovery pool falls back to library and flags discovery.shortfall', async () => {
    const songs = makeLib(20);
    const discoveryPool = makeDisc(2);
    const ctx = rotation.buildRotationContext({ plays: [], queueIds: [], stats: {}, librarySize: songs.length });

    const res = await selection.resolveSelection({
      rawTracks: [songs[0], songs[1], discoveryPool[0]],
      songs,
      rotationCtx: ctx,
      discoveryMode: 'balanced',
      discoveryPool,
      targetCount: 3,
      isPlayableFn: async (t) => !t.isDiscovery,
      preload: false,
    });
    assert.strictEqual(res.tracks.length, 3);
    assert.strictEqual(res.discovery.shortfall, true);
  });

  // S5: Zero duplicate artists in a single batch
  await test('S5: eliminates duplicate artists within a single batch', async () => {
    const songs = [
      { id: 1, name: 'A', artist: 'SameBand' },
      { id: 2, name: 'B', artist: 'SameBand' },
      { id: 3, name: 'C', artist: 'Band2' },
      { id: 4, name: 'D', artist: 'Band3' },
      { id: 5, name: 'E', artist: 'Band4' },
    ];
    const ctx = rotation.buildRotationContext({ plays: [], queueIds: [], stats: {}, librarySize: songs.length });
    const res = await selection.resolveSelection({
      rawTracks: [songs[0], songs[1], songs[2]],
      songs,
      rotationCtx: ctx,
      discoveryMode: 'library_only',
      targetCount: 3,
      isPlayableFn: async () => true,
      preload: false,
    });
    const artists = res.tracks.map((t) => t.artist);
    assert.strictEqual(new Set(artists).size, artists.length, `Duplicate artists in batch: ${artists.join(', ')}`);
  });

  // S6: Explicit user-requested song bypasses cooldown (I3)
  await test('S6: explicit user-requested track bypasses rotation cooldown (I3)', async () => {
    const songs = makeLib(20);
    const blocked = songs[0];
    const ctx = rotation.buildRotationContext({
      plays: [{ id: blocked.id, artist: blocked.artist, ts: Date.now() - 1000 }],
      queueIds: [],
      stats: {},
      librarySize: songs.length,
    });
    assert.strictEqual(ctx.blockedIds.has(String(blocked.id)), true);

    const res = await selection.resolveSelection({
      rawTracks: [blocked, songs[1], songs[2]],
      songs,
      rotationCtx: ctx,
      discoveryMode: 'library_only',
      targetCount: 3,
      explicitText: `想听 ${blocked.name}`,
      isPlayableFn: async () => true,
      preload: false,
    });
    assert.strictEqual(res.tracks[0].id, blocked.id, 'explicitly requested track must bypass cooldown');
  });

  // S7: pickPlayableSubstitute prefers unplayed track over recently-played cached track
  await test('S7: pickPlayableSubstitute picks unplayed track over recently-played track', async () => {
    const now = Date.now();
    const recentSong = { id: 777001, name: 'RecentCached', artist: 'ArtistOld', pop: 100 };
    const unplayedSong = { id: 777002, name: 'NeverPlayed', artist: 'ArtistFresh', pop: 10 };
    const ctx = rotation.buildRotationContext({
      plays: [{ id: 777001, artist: 'ArtistOld', ts: now - 2000 }],
      queueIds: [],
      stats: { '777001': { c: 25, t: now - 2000 } },
      librarySize: 500,
      now,
    });

    const picked = await audioCache.pickPlayableSubstitute({
      localSongs: [recentSong, unplayedSong],
      blockedIds: new Set(),
      rotationCtx: ctx,
      isPlayableFn: async () => true,
    });
    assert.ok(picked);
    assert.strictEqual(picked.id, unplayedSong.id, 'Substitute must pick unplayed track over recently played track');
  });

  await test('S8: substituted tracks clear replaced track reason to prevent mismatched narration', async () => {
    const songs = [
      { id: 1, name: 'Soft Bedroom Ambient', artist: 'Calm Artist', pop: 80 },
      { id: 2, name: 'Hard Rap Anthem', artist: 'Rap Artist', pop: 90 },
      { id: 3, name: 'Mid Track', artist: 'Mid Artist', pop: 75 },
    ];
    const discPool = [
      { id: 8801, name: 'Fresh Discovery Song', artist: 'New Indie', isDiscovery: true, discoverySource: 'similar' },
    ];
    const res = await selection.resolveSelection({
      rawTracks: [
        { id: 1, name: 'Soft Bedroom Ambient', artist: 'Calm Artist', reason: '卧室舒缓纯音乐' },
        { id: 3, name: 'Mid Track', artist: 'Mid Artist', reason: '午后轻柔推进' },
      ],
      songs,
      discoveryPool: discPool,
      discoveryMode: 'balanced',
      targetCount: 2,
      // Track 1 is unplayable -> substituted by Track 2; Track 3 swapped for discovery quota
      isPlayableFn: async (t) => Number(t.id) !== 1,
      preload: false,
    });
    assert.strictEqual(res.tracks.length, 2);
    const subFirst = res.tracks[0];
    assert.strictEqual(subFirst.substituted, true);
    assert.strictEqual(subFirst.reason, '', 'Substituted library track must NOT inherit original track reason');
    const subDisc = res.tracks[1];
    assert.strictEqual(subDisc.isDiscovery, true);
    assert.strictEqual(subDisc.substituted, true);
    assert.strictEqual(subDisc.reason, '', 'Discovery quota substitute must NOT inherit replaced track reason');
  });

  // S9: Batch 3 (#38 & #39): probe matching.slice(0, 4) against queuedBlockedIds/rotation & legacy pickPlayableSubstitute blocklist forwarding
  await test('S9 (#38 & #39): selection probes top 4 search matches past queued/unplayable hits & pickPlayableSubstitute enforces blocklist', async () => {
    const songs = [
      { id: 10, name: 'Local Anchor', artist: 'Local Band', pop: 70 },
    ];
    const searchHits = [
      { id: 901, name: 'Drift Pulse', artist: 'Artist One', duration: 210000 }, // queued!
      { id: 902, name: 'Drift Pulse', artist: 'Artist Two', duration: 210000 }, // unplayable!
      { id: 903, name: 'Drift Pulse', artist: 'Artist Three', duration: 210000 }, // clean & playable!
    ];
    const ctx = rotation.buildRotationContext({
      plays: [],
      queueIds: ['901'],
      stats: {},
      librarySize: 200,
    });
    const selRes = await selection.resolveSelection({
      rawTracks: [{ name: 'Drift Pulse', artist: '' }],
      songs,
      rotationCtx: ctx,
      discoveryMode: 'balanced',
      targetCount: 1,
      searchSongsFn: async () => searchHits,
      isPlayableFn: async (t) => Number(t.id) === 903,
      preload: false,
    });
    assert.strictEqual(selRes.tracks.length, 1);
    assert.strictEqual(String(selRes.tracks[0].id), '903', 'Must skip queued #1 and unplayable #2 to pick playable #3');

    // #39: audio-cache.js pickPlayableSubstitute must forward blocklist
    const pickedSub = await audioCache.pickPlayableSubstitute({
      localSongs: [
        { id: 88001, name: 'Blocked Id Song', artist: 'Allowed Artist', pop: 90 },
        { id: 88002, name: 'Blocked Artist Song', artist: 'BannedSubArtist', pop: 90 },
        { id: 88003, name: 'Clean Substitute', artist: 'CleanSubArtist', pop: 60 },
      ],
      blockedIds: new Set(),
      blocklist: { trackIds: ['88001'], artists: ['BannedSubArtist'] },
      isPlayableFn: async () => true,
    });
    assert.ok(pickedSub);
    assert.strictEqual(String(pickedSub.id), '88003', 'pickPlayableSubstitute must exclude tracks & artists in blocklist');
  });

  // S10 (#5, #6, #11, #12, #23): Trad/Simp + space-insensitive matching, 2-char collision guard,
  // unplayable local fallback to NetEase, and bare-title fallback
  await test('S10 (#5,#6,#11,#12,#23): entity matching, 2-char collision guard, unplayable local bypass & bare-title fallback', async () => {
    const memory = require('../server/memory');

    // #11 & #12: compactArtistKey & artistsOverlap (Trad/Simp, space-insensitive, no 2-char ASCII substring leaks)
    assert.strictEqual(memory.compactArtistKey('張學友'), memory.compactArtistKey('张学友'));
    assert.strictEqual(memory.compactArtistKey('Pink Floyd'), memory.compactArtistKey('pinkfloyd'));
    assert.strictEqual(audioCache.artistsOverlap('張學友', '张学友'), true);
    assert.strictEqual(audioCache.artistsOverlap('Pink Floyd', 'pinkfloyd'), true);
    assert.strictEqual(audioCache.artistsOverlap('落日 飞车', '落日飞车'), true);
    assert.strictEqual(audioCache.artistsOverlap('Ai', 'David'), false);
    assert.strictEqual(audioCache.artistsOverlap('Li', 'Billie'), false);

    // #11: findLocalMatch matches Trad/Simp and ranks liked/higher-pop local candidate first
    const localDupes = [
      { id: 7001, name: '海阔天空', artist: 'Beyond', isLiked: false, pop: 20 },
      { id: 7002, name: '海阔天空', artist: 'Beyond', isLiked: true, pop: 95 },
    ];
    const bestLocal = audioCache.findLocalMatch('海闊天空', 'Beyond', localDupes, new Set());
    assert.ok(bestLocal && bestLocal.id === 7002, 'findLocalMatch must match Trad->Simp and prefer liked/high-pop track');

    // #6: prevent bogus 2-char partial collisions while allowing exact/parenthetical version matches
    assert.strictEqual(audioCache.isReasonableSearchMatch({ name: '晴天娃娃' }, '晴天'), false);
    assert.strictEqual(audioCache.isReasonableSearchMatch({ name: 'Yesterday Once More' }, 'Or'), false);
    assert.strictEqual(audioCache.isReasonableSearchMatch({ name: 'Ago' }, 'Go'), false);
    assert.strictEqual(audioCache.isReasonableSearchMatch({ name: '晴天 (Live)' }, '晴天'), true);

    // #23 & #5: local match unplayable -> still searches remote NetEase; if `${name} ${artist}` misses -> bare-title fallback
    const searchCalls = [];
    const res = await audioCache.resolvePlayableTracks(
      [{ name: '海闊天空', artist: 'Beyond' }],
      [{ id: 7101, name: '海阔天空', artist: 'Beyond', album: '乐与怒', isLiked: true, pop: 90 }],
      {
        searchSongsFn: async (q) => {
          searchCalls.push(q);
          if (q === '海闊天空 Beyond') return [];
          if (q === '海闊天空') {
            return [
              { id: 7102, name: '海阔天空', artist: 'Other Cover', pop: 99 },
              { id: 7103, name: '海阔天空', artist: 'Beyond', pop: 95 },
            ];
          }
          return [];
        },
        isPlayableFn: async (t) => Number(t.id) === 7103,
        preload: false,
      }
    );
    assert.deepStrictEqual(searchCalls, ['海闊天空 Beyond', '海闊天空']);
    assert.strictEqual(res.length, 1);
    assert.strictEqual(Number(res[0].id), 7103, 'Must bypass unplayable local contextSong and resolve via bare-title fallback matching artist');
  });

  // S11 (#24): When blocklist is omitted, resolveSelection enforces accountSignals disliked.trackIds & disliked.artistIds
  await test('S11 (#24): resolveSelection blocks disliked.trackIds and disliked.artistIds via accountSignals.getEffectiveBlocklist', async () => {
    const fs = require('fs');
    const os = require('os');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrisfm-sel-m3a-'));
    const prevDataDir = process.env.CHRISFM_DATA_DIR;
    const mods = ['../server/state', '../server/memory', '../server/account-signals', '../server/candidates', '../server/selection'];
    const resolved = mods.map((m) => require.resolve(m));
    try {
      process.env.CHRISFM_DATA_DIR = tmpDir;
      for (const id of resolved) delete require.cache[id];
      const st = require('../server/state');
      const selMod = require('../server/selection');
      st.writeJsonAtomic(path.join(tmpDir, 'account-signals.json'), {
        version: 1,
        uid: 1,
        updatedAt: Date.now(),
        fetchedAt: Date.now(),
        followedArtists: [{ id: 8801, name: 'Disliked Artist' }],
        allTimeTop: [],
        weekTop: [],
        recentSongs: [],
        stylePreference: [],
        recentAlbums: [],
        disliked: { trackIds: ['401'], artistIds: ['8801'] },
      });

      const songs = [
        { id: 401, name: 'Disliked Track', artist: 'Clean A', artistIds: [10] },
        { id: 402, name: 'Disliked By ArtistId', artist: 'Alias Name', artistIds: [8801] },
        { id: 403, name: 'Disliked By Name', artist: 'Disliked Artist', artistIds: [] },
        { id: 404, name: 'Clean Song 1', artist: 'Clean B', artistIds: [20] },
        { id: 405, name: 'Clean Song 2', artist: 'Clean C', artistIds: [30] },
      ];
      const out = await selMod.resolveSelection({
        rawTracks: [
          { id: 401, name: 'Disliked Track', artist: 'Clean A' },
          { id: 402, name: 'Disliked By ArtistId', artist: 'Alias Name', artistIds: [8801] },
          { id: 403, name: 'Disliked By Name', artist: 'Disliked Artist' },
          { id: 404, name: 'Clean Song 1', artist: 'Clean B' },
        ],
        songs,
        discoveryMode: 'library_only',
        targetCount: 2,
        isPlayableFn: async () => true,
        preload: false,
      });
      const outIds = out.tracks.map((t) => String(t.id));
      assert.ok(!outIds.includes('401'), 'disliked.trackIds must be blocked');
      assert.ok(!outIds.includes('402'), 'disliked.artistIds must be blocked');
      assert.ok(!outIds.includes('403'), 'resolved disliked artist name must be blocked');
      assert.ok(outIds.includes('404') && outIds.includes('405'), 'clean songs must fill selection');
    } finally {
      for (const id of resolved) delete require.cache[id];
      if (prevDataDir === undefined) delete process.env.CHRISFM_DATA_DIR;
      else process.env.CHRISFM_DATA_DIR = prevDataDir;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  console.log(`\nAll ${passed} selection tests passed!`);
}

run().catch((err) => {
  console.error('\n[FAIL]', err);
  process.exit(1);
});
