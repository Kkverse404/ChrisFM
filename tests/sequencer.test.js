const assert = require('assert');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const sequencer = require(path.join(ROOT, 'server', 'sequencer.js'));
const selection = require(path.join(ROOT, 'server', 'selection.js'));
const rotation = require(path.join(ROOT, 'server', 'rotation.js'));

async function run() {
  let passed = 0;
  async function test(name, fn) {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  }

  console.log('Running deterministic sequencer test suite (SQ1-SQ8)...');

  await test('SQ1: node --check passes and sequenceDailySet eliminates harsh energy/BPM cliffs deterministically', () => {
    execFileSync(process.execPath, ['--check', path.join(ROOT, 'server', 'sequencer.js')], { stdio: 'pipe' });

    const tracks = [
      { id: 1, name: 'Quiet Piano', artist: 'Artist A' },
      { id: 2, name: 'Hyper Rave', artist: 'Artist B' },
      { id: 3, name: 'Mid Groove', artist: 'Artist C' },
      { id: 4, name: 'Calm Folk', artist: 'Artist D' },
      { id: 5, name: 'Drive Rock', artist: 'Artist E' },
      { id: 6, name: 'Warm Soul', artist: 'Artist F' },
    ];
    const trackTagsMap = {
      '1': { energy: 0.16, bpm: 66, genres: ['古典'], language: 'inst' },
      '2': { energy: 0.90, bpm: 148, genres: ['电子'], language: 'en' },
      '3': { energy: 0.56, bpm: 110, genres: ['复古'], language: 'en' },
      '4': { energy: 0.30, bpm: 78, genres: ['民谣'], language: 'zh' },
      '5': { energy: 0.74, bpm: 132, genres: ['独立摇滚'], language: 'zh' },
      '6': { energy: 0.42, bpm: 92, genres: ['爵士'], language: 'en' },
    };

    const rawStats = sequencer.computeSequenceStats(tracks, trackTagsMap);
    assert.ok(rawStats.maxEnergyStep > 0.5, `Expected scrambled input cliff, got ${rawStats.maxEnergyStep}`);

    const ordered1 = sequencer.sequenceDailySet(tracks, { trackTagsMap });
    const ordered2 = sequencer.sequenceDailySet(tracks, { trackTagsMap });
    assert.deepStrictEqual(
      ordered1.map((t) => t.id),
      ordered2.map((t) => t.id),
      'sequenceDailySet must be 100% deterministic'
    );
    assert.strictEqual(ordered1.length, tracks.length);
    assert.deepStrictEqual(
      ordered1.map((t) => t.id).sort((a, b) => a - b),
      tracks.map((t) => t.id).sort((a, b) => a - b),
      'Must preserve exact set of tracks'
    );

    const seqStats = sequencer.computeSequenceStats(ordered1, trackTagsMap);
    assert.ok(
      seqStats.maxEnergyStep <= 0.20,
      `Expected smooth maxEnergyStep <= 0.20, got ${seqStats.maxEnergyStep}`
    );
    assert.ok(
      seqStats.maxBpmStep < rawStats.maxBpmStep,
      `Expected smaller maxBpmStep (${seqStats.maxBpmStep} < ${rawStats.maxBpmStep})`
    );
    assert.strictEqual(seqStats.artistCollisions, 0);
  });

  await test('SQ2: sequenceDailySet locks index 0 when keepFirst is true while smoothing remaining tracks', () => {
    const tracks = [
      { id: 10, name: 'Opener Chill', artist: 'A1' },
      { id: 11, name: 'Peak Track', artist: 'A2' },
      { id: 12, name: 'Warm Bridge', artist: 'A3' },
      { id: 13, name: 'High Drive', artist: 'A4' },
    ];
    const trackTagsMap = {
      '10': { energy: 0.25, bpm: 78 },
      '11': { energy: 0.88, bpm: 146 },
      '12': { energy: 0.46, bpm: 98 },
      '13': { energy: 0.68, bpm: 122 },
    };

    const out = sequencer.sequenceDailySet(tracks, { trackTagsMap, keepFirst: true });
    assert.strictEqual(out[0].id, 10, 'keepFirst: true must preserve index 0');
    assert.deepStrictEqual(
      out.map((t) => t.id),
      [10, 12, 13, 11],
      'Remaining tracks should form smooth progression from index 0'
    );
    const stats = sequencer.computeSequenceStats(out, trackTagsMap);
    assert.ok(stats.maxEnergyStep <= 0.25, `Expected smooth steps <= 0.25, got ${stats.maxEnergyStep}`);
  });

  await test('SQ3: sequenceDailySet bridges smoothly from anchorTrack when keepFirst is false', () => {
    const anchorTrack = { id: 999, name: 'Now Playing', artist: 'Anchor Band' };
    const tracks = [
      { id: 20, name: 'Quiet Ambient', artist: 'B1' },
      { id: 21, name: 'High Groove', artist: 'B2' },
      { id: 22, name: 'Mid Funk', artist: 'B3' },
      { id: 23, name: 'Near Anchor', artist: 'B4' },
    ];
    const trackTagsMap = {
      '999': { energy: 0.80, bpm: 134 },
      '20': { energy: 0.22, bpm: 72 },
      '21': { energy: 0.62, bpm: 116 },
      '22': { energy: 0.42, bpm: 94 },
      '23': { energy: 0.78, bpm: 130 },
    };

    const out = sequencer.sequenceDailySet(tracks, { anchorTrack, trackTagsMap, keepFirst: false });
    assert.strictEqual(out[0].id, 23, 'Should pick track acoustically closest to anchorTrack first');
    assert.deepStrictEqual(out.map((t) => t.id), [23, 21, 22, 20]);
  });

  await test('SQ4: sequenceDailySet prevents adjacent same-artist collisions even when energies match', () => {
    const tracks = [
      { id: 30, name: 'Band A Song 1', artist: 'Band A' },
      { id: 31, name: 'Band A Song 2', artist: 'Band A / Guest' },
      { id: 32, name: 'Band B Song 1', artist: 'Band B' },
      { id: 33, name: 'Band C Song 1', artist: 'Band C' },
    ];
    const trackTagsMap = {
      '30': { energy: 0.50, bpm: 100 },
      '31': { energy: 0.50, bpm: 100 },
      '32': { energy: 0.52, bpm: 102 },
      '33': { energy: 0.54, bpm: 104 },
    };

    const out = sequencer.sequenceDailySet(tracks, { trackTagsMap, keepFirst: true });
    assert.strictEqual(out[0].id, 30);
    const stats = sequencer.computeSequenceStats(out, trackTagsMap);
    assert.strictEqual(stats.artistCollisions, 0, 'Same-artist tracks must not sit back-to-back');
  });

  await test('SQ5: untagged sets preserve original order stably and greedy+2-opt handles >10 tracks cleanly', () => {
    const untagged = [
      { id: 1, name: 'First', artist: 'X1' },
      { id: 2, name: 'Second', artist: 'X2' },
      { id: 3, name: 'Third', artist: 'X3' },
    ];
    const kept = sequencer.sequenceDailySet(untagged, { trackTagsMap: {}, keepFirst: true });
    assert.deepStrictEqual(kept.map((t) => t.id), [1, 2, 3]);

    // 14 tracks exercises greedy + 2-opt path cleanly
    const big = Array.from({ length: 14 }, (_, i) => ({
      id: 400 + i,
      name: `Big ${i}`,
      artist: `Art ${i}`,
      energy: i % 2 === 0 ? 0.2 + i * 0.05 : 0.92 - i * 0.04,
      bpm: i % 2 === 0 ? 75 + i * 5 : 150 - i * 4,
    }));
    const rawBig = sequencer.computeSequenceStats(big);
    const seqBig = sequencer.sequenceDailySet(big, { keepFirst: false });
    assert.strictEqual(seqBig.length, 14);
    const outBig = sequencer.computeSequenceStats(seqBig);
    assert.ok(outBig.maxEnergyStep < rawBig.maxEnergyStep, 'Greedy+2-opt must dramatically reduce max energy step');
    assert.strictEqual(outBig.artistCollisions, 0);
  });

  await test('SQ6: sequenceThemeArc shapes 14 tracks into warmup -> peak plateau -> glide-down with artist spacing', () => {
    const energies = [0.88, 0.20, 0.72, 0.94, 0.32, 0.58, 0.16, 0.84, 0.44, 0.91, 0.26, 0.66, 0.78, 0.36];
    const bpms = [142, 70, 124, 152, 82, 108, 64, 136, 94, 148, 76, 118, 130, 86];
    const tracks = energies.map((e, i) => ({
      id: 500 + i,
      name: `Theme ${i + 1}`,
      artist: `ThemeArtist ${(i % 5) + 1}`, // repeated artists to verify spacing!
    }));
    const trackTagsMap = {};
    energies.forEach((e, i) => {
      trackTagsMap[String(500 + i)] = { energy: e, bpm: bpms[i], genres: ['独立摇滚'] };
    });

    const arced = sequencer.sequenceThemeArc(tracks, { arc: 'warmup_peak_glide', trackTagsMap });
    assert.strictEqual(arced.length, 14);
    assert.deepStrictEqual(
      arced.map((t) => t.id).sort((a, b) => a - b),
      tracks.map((t) => t.id).sort((a, b) => a - b)
    );

    const eSeq = arced.map((t) => trackTagsMap[String(t.id)].energy);
    const avg = (arr) => arr.reduce((s, v) => s + v, 0) / arr.length;
    const warmupMean = avg(eSeq.slice(0, 4));
    const peakMean = avg(eSeq.slice(5, 9));
    const glideMean = avg(eSeq.slice(10, 14));

    assert.ok(peakMean > warmupMean + 0.20, `Peak (${peakMean.toFixed(2)}) must clearly exceed warmup (${warmupMean.toFixed(2)})`);
    assert.ok(peakMean > glideMean + 0.20, `Peak (${peakMean.toFixed(2)}) must clearly exceed glide (${glideMean.toFixed(2)})`);
    assert.ok(eSeq[0] < eSeq[4], `Warmup must rise from opening (${eSeq[0]}) toward peak (${eSeq[4]})`);
    assert.ok(eSeq[eSeq.length - 1] < peakMean - 0.30, `Ending (${eSeq[eSeq.length - 1]}) must glide down cleanly`);

    const stats = sequencer.computeSequenceStats(arced, trackTagsMap);
    assert.strictEqual(stats.artistCollisions, 0, 'Theme arc must avoid adjacent same-artist collisions');
  });

  await test('SQ7: sequenceThemeArc supports rising and cooldown arc presets', () => {
    const tracks = [0.85, 0.25, 0.65, 0.45, 0.92, 0.18, 0.55, 0.75].map((e, i) => ({
      id: 600 + i,
      name: `Preset ${i}`,
      artist: `PArtist ${i}`,
      energy: e,
      bpm: Math.round(65 + e * 90),
    }));

    const rising = sequencer.sequenceThemeArc(tracks, { arc: 'rising' });
    assert.ok(rising[0].energy < rising[rising.length - 1].energy, 'rising arc must climb start -> end');

    const cooldown = sequencer.sequenceThemeArc(tracks, { arc: 'cooldown' });
    assert.ok(cooldown[0].energy > cooldown[cooldown.length - 1].energy, 'cooldown arc must descend start -> end');
  });

  await test('SQ8: selection.resolveSelection hooks sequenceDailySet while preserving slot 0 for cold-open alignment', async () => {
    const songs = [
      { id: 701, name: 'Opener Calm', artist: 'S1', durationMs: 200000 },
      { id: 702, name: 'Wild Peak', artist: 'S2', durationMs: 210000 },
      { id: 703, name: 'Gentle Mid', artist: 'S3', durationMs: 205000 },
      { id: 704, name: 'Upbeat Bridge', artist: 'S4', durationMs: 198000 },
    ];
    const trackTags = {
      version: 1,
      tracks: {
        '701': { energy: 0.24, bpm: 76 },
        '702': { energy: 0.88, bpm: 148 },
        '703': { energy: 0.44, bpm: 96 },
        '704': { energy: 0.66, bpm: 122 },
      },
    };
    const ctx = rotation.buildRotationContext({ plays: [], queueIds: [], stats: {}, librarySize: songs.length });

    const res = await selection.resolveSelection({
      rawTracks: songs,
      songs,
      trackTags,
      rotationCtx: ctx,
      discoveryMode: 'library_only',
      targetCount: 4,
      isPlayableFn: async () => true,
      preload: false,
    });

    assert.strictEqual(res.tracks[0].id, 701, 'Index 0 must stay locked by default for cold-open alignment');
    assert.deepStrictEqual(
      res.tracks.map((t) => t.id),
      [701, 703, 704, 702],
      'resolveSelection must sequence tracks 1..N smoothly via sequencer.sequenceDailySet'
    );
  });

  console.log(`\nAll ${passed} sequencer tests passed!`);
}

run().catch((err) => {
  console.error('\n[FAIL]', err);
  process.exit(1);
});
