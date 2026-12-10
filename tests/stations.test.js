const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const ROOT = path.join(__dirname, '..');
const stations = require(path.join(ROOT, 'server', 'stations.js'));
const autoDrift = require(path.join(ROOT, 'server', 'auto-drift.js'));
const candidates = require(path.join(ROOT, 'server', 'candidates.js'));
const selection = require(path.join(ROOT, 'server', 'selection.js'));
const rotation = require(path.join(ROOT, 'server', 'rotation.js'));
const distill = require(path.join(ROOT, 'server', 'distill.js'));

function buildFiveClusterLikedLibrary() {
  const playlists = [
    { id: 1, name: '听众喜欢的音乐', trackCount: 100, isLiked: true, isUserCreated: true, creatorUid: 50001 },
    { id: 2, name: '工作歌单', trackCount: 20, isLiked: false, isUserCreated: true, creatorUid: 50001 },
    { id: 3, name: 'TED英语演讲', trackCount: 10, isLiked: false, isUserCreated: false, creatorUid: 99999 },
  ];

  const clusterDefs = [
    { clusterHint: 'ambient_classical', genres: ['古典', '钢琴'], sceneTags: ['安静', '助眠'], energy: 0.16, bpm: 64, lang: 'inst', prefix: 'Quiet' },
    { clusterHint: 'jazz_soul', genres: ['爵士', '灵魂'], sceneTags: ['深夜', '微醺'], energy: 0.36, bpm: 84, lang: 'en', prefix: 'Soul' },
    { clusterHint: 'city_pop_retro', genres: ['城市流行', '复古'], sceneTags: ['夜驾', '都市'], energy: 0.56, bpm: 112, lang: 'ja', prefix: 'Retro' },
    { clusterHint: 'indie_rock', genres: ['独立摇滚', '另类'], sceneTags: ['现场', '乐队'], energy: 0.74, bpm: 132, lang: 'zh', prefix: 'Indie' },
    { clusterHint: 'rock_punk_metal', genres: ['朋克', '重金属'], sceneTags: ['宣泄', '高能'], energy: 0.92, bpm: 164, lang: 'en', prefix: 'Heavy' },
  ];

  const songs = [];
  const trackTags = { version: 1, tracks: {} };
  let idCounter = 1000;

  for (let c = 0; c < clusterDefs.length; c++) {
    const def = clusterDefs[c];
    for (let i = 0; i < 20; i++) {
      const id = ++idCounter;
      const artistIdx = (i % 5) + 1;
      songs.push({
        id,
        name: `${def.prefix} Track ${i + 1}`,
        artist: `${def.prefix} Artist ${artistIdx}`,
        album: `${def.prefix} Album ${artistIdx}`,
        durationMs: 215000,
        pop: 50 + ((i * 7) % 50),
        publishTime: Date.UTC(2016 + (i % 8), 4, 1),
        fromPlaylist: '听众喜欢的音乐',
        fromPlaylists: ['听众喜欢的音乐'],
      });
      trackTags.tracks[String(id)] = {
        genres: def.genres,
        bpm: def.bpm + (i % 6),
        sceneTags: def.sceneTags,
        language: def.lang,
        simiArtists: [],
        artistBrief: `${def.prefix} 风格代表独立音乐人。`,
        lyricHint: '',
        energy: Math.min(0.98, Math.max(0.08, def.energy + ((i % 3) - 1) * 0.02)),
        clusterHint: def.clusterHint,
        taggedBy: 'wiki',
        updatedAt: Date.now(),
      };
    }
  }

  // Non-liked songs: own music playlist (included in curated pool), collected playlist & TED (strictly excluded)
  for (let i = 0; i < 20; i++) {
    songs.push({
      id: 9000 + i,
      name: `Work Song ${i + 1}`,
      artist: `Work Artist ${i + 1}`,
      durationMs: 200000,
      pop: 70,
      fromPlaylist: '工作歌单',
      fromPlaylists: ['工作歌单'],
    });
  }
  for (let i = 0; i < 10; i++) {
    songs.push({
      id: 9500 + i,
      name: `TED Talk ${i + 1}`,
      artist: `Speaker ${i + 1}`,
      durationMs: 400000,
      pop: 80,
      fromPlaylist: 'TED英语演讲',
      fromPlaylists: ['TED英语演讲'],
    });
  }
  playlists.push({ id: 4, name: '他人收藏合集', trackCount: 10, isLiked: false, isUserCreated: false, creatorUid: 88888 });
  for (let i = 0; i < 10; i++) {
    songs.push({
      id: 9800 + i,
      name: `Collected Song ${i + 1}`,
      artist: `Collected Artist ${i + 1}`,
      durationMs: 210000,
      pop: 80,
      fromPlaylist: '他人收藏合集',
      fromPlaylists: ['他人收藏合集'],
    });
  }

  return { playlists, songs, trackTags, user: { uid: 50001, nickname: 'Tester' } };
}

async function run() {
  let passed = 0;
  async function test(name, fn) {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  }

  console.log('Running stations & 1D 7-station test suite...');

  // T1: Curated 5-station distillation (2-char names, energy order, min 15 tracks, includes own music playlists, excludes collected/TED, zero personal hardcoding)
  await test('T1: curated 5-station distillation creates 7 stations, >=15 tracks each, low-to-high energy, 2-char names, SSE + persistence', async () => {
    const { playlists, songs, trackTags, user } = buildFiveClusterLikedLibrary();
    let savedPayload = null;
    const sseEvents = [];

    const result = await stations.distillLikedStations({
      songs,
      playlists,
      trackTags,
      user,
      callModel: null,
      stateApi: {
        saveStations: (data) => {
          savedPayload = data;
        },
      },
      emitEvent: (type, payload) => sseEvents.push({ type, payload }),
    });

    assert.strictEqual(result.sourceKind, 'liked_plus_own_playlists');
    assert.strictEqual(result.fallbackUsed, false);
    assert.strictEqual(result.likedCount, 100);
    assert.strictEqual(result.poolCount, 120);
    assert.strictEqual(result.stations.length, 7);

    // Anchors
    assert.strictEqual(result.stations[0].id, 'now');
    assert.strictEqual(result.stations[0].freq, '88.5');
    assert.strictEqual(result.stations[0].name, '此刻');
    assert.strictEqual(result.stations[0].kind, 'now');

    assert.strictEqual(result.stations[6].id, 'fresh');
    assert.strictEqual(result.stations[6].freq, '108.0');
    assert.strictEqual(result.stations[6].name, '新声');
    assert.strictEqual(result.stations[6].kind, 'fresh');

    // 5 Personal stations
    const personal = result.stations.slice(1, 6);
    const expectedIds = ['s1', 's2', 's3', 's4', 's5'];
    const expectedFreqs = ['91.6', '94.8', '98.2', '101.6', '105.0'];
    const seenNames = new Set();
    const allBoundIds = new Set();

    for (let i = 0; i < 5; i++) {
      const st = personal[i];
      assert.strictEqual(st.id, expectedIds[i]);
      assert.strictEqual(st.freq, expectedFreqs[i]);
      assert.strictEqual(st.kind, 'personal');
      assert.ok(stations.isValidStationName(st.name), `Invalid 2-char Chinese station name: "${st.name}"`);
      assert.strictEqual(seenNames.has(st.name), false, `Duplicate station name: "${st.name}"`);
      seenNames.add(st.name);
      assert.ok(st.trackIds.length >= 15, `Station ${st.id} has ${st.trackIds.length} tracks (< 15 floor)`);
      assert.ok(Array.isArray(st.topArtists) && st.topArtists.length >= 1 && st.topArtists.length <= 4);
      assert.ok(typeof st.sourceDesc === 'string' && st.sourceDesc.length > 0);
      assert.ok(typeof st.clusterStyle === 'string' && st.clusterStyle.length > 0);
      if (i > 0) {
        assert.ok(
          st.energy >= personal[i - 1].energy,
          `Stations must be ordered low-to-high energy: ${personal[i - 1].energy} -> ${st.energy}`
        );
      }
      for (const id of st.trackIds) {
        assert.ok(Number(id) < 9500, `Collected or non-music track ${id} leaked into curated distillation`);
        allBoundIds.add(String(id));
      }
    }
    assert.strictEqual(allBoundIds.size, 120, 'All 100 liked + 20 own playlist tracks must be partitioned cleanly across s1..s5');

    // Seamlessly defaults back to liked_only when no own non-liked playlists exist
    const likedOnlyPlaylists = playlists.filter((p) => p.id !== 2);
    const likedOnlyRes = await stations.distillLikedStations({
      songs,
      playlists: likedOnlyPlaylists,
      trackTags,
      user,
      callModel: null,
      persist: false,
      emitEvent: null,
    });
    assert.strictEqual(likedOnlyRes.sourceKind, 'liked_only');
    assert.strictEqual(likedOnlyRes.poolCount, 100);
    const likedOnlyIds = likedOnlyRes.stations.slice(1, 6).flatMap((s) => s.trackIds);
    assert.strictEqual(likedOnlyIds.length, 100);
    assert.ok(likedOnlyIds.every((id) => Number(id) < 9000), 'Without own scene playlists, only liked songs enter');

    // Persistence & SSE
    assert.ok(savedPayload && savedPayload.stations.length === 7, 'Must save stations via stateApi.saveStations');
    assert.strictEqual(sseEvents.length, 1);
    assert.strictEqual(sseEvents[0].type, 'stations-updated');
    assert.strictEqual(sseEvents[0].payload.stations.length, 7);

    // Zero hardcoded personal artists in server/stations.js
    const src = fs.readFileSync(path.join(ROOT, 'server', 'stations.js'), 'utf8');
    const personalArtistRe = /落日飞车|deca joins|Drewkey5000|草东|Ruben Wan|椅子乐团|鱼条|花墙|法老|小酌|大酌/i;
    assert.ok(!personalArtistRe.test(src), 'server/stations.js must contain zero hardcoded personal artists/playlists');
  });

  // T2: Model naming call happens once and rejects banned/invalid names cleanly
  await test('T2: callModel invoked once; invalid/cliche names (精选/合集/说唱风/此刻) fall back to crisp 2-char Chinese names', async () => {
    const { playlists, songs, trackTags, user } = buildFiveClusterLikedLibrary();
    let modelCalls = 0;

    const result = await stations.distillLikedStations({
      songs,
      playlists,
      trackTags,
      user,
      callModel: async () => {
        modelCalls++;
        return JSON.stringify({
          names: ['摇滚精选', '音乐合集', '说唱风', '此刻', '雷鸣'],
        });
      },
      persist: false,
      emitEvent: null,
    });

    assert.strictEqual(modelCalls, 1, 'Must call model strictly once');
    const personal = result.stations.slice(1, 6);
    assert.strictEqual(personal[4].name, '雷鸣', 'Valid 2-char model name must be preserved');
    const seen = new Set();
    for (const st of personal) {
      assert.ok(stations.isValidStationName(st.name), `Station ${st.id} got invalid name: ${st.name}`);
      assert.ok(!/精选|合集|说唱风/.test(st.name), `Banned cliche leaked: ${st.name}`);
      assert.strictEqual(seen.has(st.name), false, `Duplicate station name: ${st.name}`);
      seen.add(st.name);
    }
  });

  // T3: < 30 liked songs triggers user-created non-study playlist fallback
  await test('T3: when liked < 30, merges user-created non-study music playlists while excluding study/collected playlists', async () => {
    const playlists = [
      { id: 1, name: '我喜欢的音乐', trackCount: 12, isLiked: true, isUserCreated: true, creatorUid: 7001 },
      { id: 2, name: '夜跑节拍', trackCount: 25, isLiked: false, isUserCreated: true, creatorUid: 7001 },
      { id: 3, name: '英语磨耳朵', trackCount: 15, isLiked: false, isUserCreated: true, creatorUid: 7001 },
      { id: 4, name: '他人收藏合集', trackCount: 20, isLiked: false, isUserCreated: false, creatorUid: 9999 },
    ];
    const songs = [];
    for (let i = 1; i <= 12; i++) {
      songs.push({ id: i, name: `Liked ${i}`, artist: `LArt ${i}`, pop: 80, fromPlaylists: ['我喜欢的音乐'] });
    }
    for (let i = 101; i <= 125; i++) {
      songs.push({ id: i, name: `Run ${i}`, artist: `RArt ${i}`, pop: 75, fromPlaylists: ['夜跑节拍'] });
    }
    for (let i = 201; i <= 215; i++) {
      songs.push({ id: i, name: `English Listening ${i}`, artist: `Teacher ${i}`, pop: 60, fromPlaylists: ['英语磨耳朵'] });
    }
    for (let i = 301; i <= 320; i++) {
      songs.push({ id: i, name: `Collected ${i}`, artist: `CArt ${i}`, pop: 60, fromPlaylists: ['他人收藏合集'] });
    }

    const res = await stations.distillLikedStations({
      songs,
      playlists,
      user: { uid: 7001 },
      callModel: null,
      persist: false,
      emitEvent: null,
    });

    assert.strictEqual(res.fallbackUsed, true);
    assert.strictEqual(res.sourceKind, 'liked_plus_own_playlists');
    assert.strictEqual(res.likedCount, 12);
    assert.strictEqual(res.poolCount, 37);

    const personal = res.stations.slice(1, 6);
    const allIds = personal.flatMap((s) => s.trackIds);
    assert.strictEqual(allIds.length, 37);
    for (const id of allIds) {
      assert.ok(id < 200, `Study/collected song ${id} must not enter fallback distillation`);
    }
    const smallFloor = Math.max(3, Math.floor(res.poolCount / 8));
    for (const st of personal) {
      assert.ok(st.trackIds.length >= smallFloor, `Small library floor (>=${smallFloor}) violated on ${st.id}: ${st.trackIds.length}`);
      assert.ok(stations.isValidStationName(st.name));
    }
  });

  // T4: Cold-start high-pop picker
  await test('T4: pickColdStartTracks selects high-pop well-known liked tracks with artist diversity and excludes blocklisted/non-music', () => {
    const playlists = [{ id: 1, name: '我喜欢的音乐', isLiked: true, isUserCreated: true }];
    const songs = [
      { id: 1, name: 'Hit A1', artist: 'PopStar A', pop: 100, durationMs: 220000, fromPlaylists: ['我喜欢的音乐'] },
      { id: 2, name: 'Hit A2', artist: 'PopStar A', pop: 99, durationMs: 220000, fromPlaylists: ['我喜欢的音乐'] },
      { id: 3, name: 'Hit B', artist: 'PopStar B', pop: 96, durationMs: 210000, fromPlaylists: ['我喜欢的音乐'] },
      { id: 4, name: 'Hit C', artist: 'PopStar C', pop: 92, durationMs: 205000, fromPlaylists: ['我喜欢的音乐'] },
      { id: 5, name: 'Hit D', artist: 'PopStar D', pop: 88, durationMs: 200000, fromPlaylists: ['我喜欢的音乐'] },
      { id: 6, name: 'Hit E', artist: 'PopStar E', pop: 85, durationMs: 198000, fromPlaylists: ['我喜欢的音乐'] },
      { id: 7, name: 'Hit F', artist: 'PopStar F', pop: 82, durationMs: 195000, fromPlaylists: ['我喜欢的音乐'] },
      { id: 8, name: 'Deep Niche', artist: 'Obscure Z', pop: 12, durationMs: 230000, fromPlaylists: ['我喜欢的音乐'] },
      { id: 9, name: 'Banned Hit', artist: 'Banned Star', pop: 100, durationMs: 210000, fromPlaylists: ['我喜欢的音乐'] },
      { id: 10, name: 'TED Talk', artist: 'Speaker', pop: 100, durationMs: 300000, fromPlaylists: ['TED英语演讲'] },
    ];

    const picked = stations.pickColdStartTracks(songs, {
      playlists,
      count: 6,
      blocklist: { trackIds: ['9'], artists: [] },
    });

    assert.strictEqual(picked.length, 6);
    const ids = picked.map((t) => t.id);
    assert.strictEqual(ids.includes(9), false, 'Blocklisted track must be excluded');
    assert.strictEqual(ids.includes(10), false, 'Non-music track must be excluded');
    assert.strictEqual(ids.includes(8), false, 'Low-pop obscure track should lose to high-pop hits');
    assert.strictEqual(new Set(picked.map((t) => t.artist)).size, 6, 'Cold-start batch must prefer distinct primary artists');
    assert.ok(picked.every((t) => t.pop >= 82), 'All cold-start picks must be high-pop tracks');
  });

  // T5: 108.0 新声 ('fresh') 100% outside-library & unplayed exclusion in both candidates and selection
  await test('T5: 108.0 fresh strictly excludes all liked/library/played tracks and never falls back to library', async () => {
    const librarySongs = [
      { id: 101, name: 'Owned Track', artist: 'Owned Artist', fromPlaylists: ['我喜欢的音乐'] },
      { id: 102, name: 'Second Owned', artist: 'Owned Two', fromPlaylists: ['自建歌单'] },
    ];
    const plays = [{ id: 5001, name: 'Previously Played Disc', artist: 'Old Disc', ts: Date.now() - 86400000 * 10 }];
    const stats = { '5002': { c: 1, t: Date.now() - 86400000 * 20 } };
    const ctx = rotation.buildRotationContext({ plays, stats, librarySize: librarySongs.length });

    const discoveryPool = [
      { id: 101, name: 'Owned Track', artist: 'Owned Artist', isDiscovery: true, discoverySource: 'similar' },
      { id: 9991, name: 'Owned Track (Live)', artist: 'Owned Artist', isDiscovery: true, discoverySource: 'similar' },
      { id: 5001, name: 'Previously Played Disc', artist: 'Old Disc', isDiscovery: true, discoverySource: 'daily' },
      { id: 5002, name: 'Played Long Ago', artist: 'Old Disc 2', isDiscovery: true, discoverySource: 'fm' },
      { id: 6001, name: 'Brand New 1', artist: 'Fresh Band 1', isDiscovery: true, discoverySource: 'similar' },
      { id: 6002, name: 'Brand New 2', artist: 'Fresh Band 2', isDiscovery: true, discoverySource: 'daily' },
    ];

    const cand = candidates.buildCandidateSet({
      songs: librarySongs,
      plays,
      activeStationId: 'fresh',
      rotationCtx: ctx,
      discoveryPool,
      discoveryMode: 'library_only', // 108.0 fresh must override library_only!
    });

    assert.strictEqual(cand.library.length, 0, 'fresh must force libraryLimit=0');
    assert.ok(!cand.text.includes('L01'), 'fresh prompt text must contain zero L-lane library tracks');
    assert.deepStrictEqual(
      cand.discovery.map((e) => e.track.id).sort((a, b) => a - b),
      [6001, 6002],
      'fresh candidates must exclude library IDs, normalized dupes, and all played IDs'
    );

    // Selection must NEVER leak library or played tracks even if model requests them or discovery pool runs dry
    const sel = await selection.resolveSelection({
      rawTracks: [
        { id: 101, name: 'Owned Track', artist: 'Owned Artist' },
        { id: 5001, name: 'Previously Played Disc', artist: 'Old Disc' },
        { ref: 'N01' },
      ],
      candidateSet: cand,
      songs: librarySongs,
      plays,
      activeStationId: 'fresh',
      rotationCtx: ctx,
      discoveryPool,
      discoveryMode: 'library_only',
      targetCount: 4, // Only 2 valid fresh tracks exist -> must return 2 + shortfall:true, NEVER leak library!
      isPlayableFn: async () => true,
      preload: false,
    });

    assert.strictEqual(sel.tracks.length, 2, 'fresh must stop at available unplayed discovery tracks rather than leaking library');
    assert.strictEqual(sel.discovery.shortfall, true);
    assert.ok(sel.tracks.every((t) => t.isDiscovery === true && (t.id === 6001 || t.id === 6002)));
  });

  // T6: 1D auto-drift linear +/-1 step, late night 23:00-07:00 avoids s5, 20min or 3-track manual yield
  await test('T6: 1D auto-drift steps +/-1 across s1..s5, avoids s5 at 23:00-07:00, locks anchors & yields 20m/3 tracks after manual tune', () => {
    const dayNow = new Date(2026, 11, 8, 15, 0, 0).getTime();
    const nightNow = new Date(2026, 11, 8, 23, 30, 0).getTime();
    const earlyMorning = new Date(2026, 11, 9, 3, 15, 0).getTime();

    assert.deepStrictEqual(autoDrift.getAdjacentStations('s1'), ['s2']);
    assert.deepStrictEqual(autoDrift.getAdjacentStations('s3'), ['s2', 's4']);
    assert.deepStrictEqual(autoDrift.getAdjacentStations('s4', { avoidHighEnergy: true }), ['s3']);
    assert.deepStrictEqual(autoDrift.getAdjacentStations('s5', { avoidHighEnergy: true }), ['s4']);

    // Anchor stations never drift
    assert.strictEqual(autoDrift.stepDrift({ stationId: 'now', now: dayNow }).reason, 'anchor_station');
    assert.strictEqual(autoDrift.stepDrift({ stationId: 'fresh', now: dayNow }).reason, 'anchor_station');

    // Late night starting from s5 steps down immediately to s4, and never returns to s5
    const tracker = autoDrift.createDriftTracker();
    let cur = 's5';
    for (let i = 0; i < 12; i++) {
      const r = tracker.step({
        stationId: cur,
        enabled: true,
        featureActive: false,
        lastManualTuneAt: 0,
        now: i % 2 === 0 ? nightNow : earlyMorning,
        rng: () => 0.8,
      });
      if (r.drifted) {
        assert.strictEqual(Math.abs(r.stepDelta), 1, `Step delta must be +/-1, got ${r.stepDelta}`);
        assert.notStrictEqual(r.stationId, 's5', 'Late night 23:00-07:00 must never drift into s5');
        cur = r.stationId;
      }
    }
    assert.notStrictEqual(cur, 's5');

    // Manual courtesy: 3 tracks yield after notifyManualTune()
    const yieldTracker = autoDrift.createDriftTracker();
    yieldTracker.notifyManualTune();
    for (let k = 0; k < 3; k++) {
      const r = yieldTracker.step({ stationId: 's2', enabled: true, lastManualTuneAt: 0, now: dayNow });
      assert.strictEqual(r.drifted, false);
      assert.strictEqual(r.reason, 'manual_courtesy_songs');
    }
    const after3 = yieldTracker.step({ stationId: 's2', enabled: true, lastManualTuneAt: 0, now: dayNow, rng: () => 0.9 });
    assert.strictEqual(after3.drifted, true);
    assert.strictEqual(Math.abs(after3.stepDelta), 1);

    // Manual courtesy: < 20 min yield
    const timeYield = autoDrift.stepDrift({
      stationId: 's3',
      enabled: true,
      lastManualTuneAt: dayNow - 10 * 60 * 1000,
      now: dayNow,
    });
    assert.strictEqual(timeYield.drifted, false);
    assert.strictEqual(timeYield.reason, 'manual_courtesy_time');
  });

  // T7: distill.distillDeepTaste incorporates real genres / BPM / artistBrief from track-tags.json
  await test('T7: distill.distillDeepTaste includes real genres, BPM & artistBrief from trackTags in prompt', async () => {
    const { playlists, songs, trackTags, user } = buildFiveClusterLikedLibrary();
    let capturedPrompt = '';
    const res = await distill.distillDeepTaste({
      user,
      playlists,
      songs,
      trackTags,
      callAgy: async (prompt) => {
        capturedPrompt = prompt;
        return JSON.stringify({
          taste: '# 音乐品味档案\n## 核心标签\n独立摇滚，爵士，复古流行\n## 审美底色与听歌人格\n测试。',
          routines: '# 作息节律\n测试。',
          moodRules: '# 情绪规则\n测试。',
        });
      },
    });
    assert.ok(capturedPrompt.includes('独立摇滚'), 'Prompt must include real genre from trackTags');
    assert.ok(capturedPrompt.includes('BPM'), 'Prompt must include real BPM from trackTags');
    assert.ok(capturedPrompt.includes('风格代表独立音乐人'), 'Prompt must include real artistBrief from trackTags');
    assert.ok(capturedPrompt.length < 20000, `Prompt must remain < 20KB, got ${capturedPrompt.length}`);
    assert.strictEqual(res.profile.genreDistribution.available, true);
    assert.strictEqual(res.profile.genreDistribution.taggedCount, 100);
  });

  // T8: HTTP routes (/api/stations, /api/library/enrich-status, sequence-guarded /api/radio/tune-station, cold-start /api/radio/start)
  await test('T8: HTTP station routes, sequence-guarded tune-station anti-stale overwrite & cold-start /api/radio/start', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrisfm-stations-http-'));
    const prevDataEnv = process.env.CHRISFM_DATA_DIR;
    const prevBgEnv = process.env.CHRISFM_DISABLE_BACKGROUND;
    process.env.CHRISFM_DATA_DIR = tmpDir;
    process.env.CHRISFM_DISABLE_BACKGROUND = '1';

    const modPaths = [
      '../server/state',
      '../server/brain',
      '../server/radio-engine',
      '../server/stations',
      '../server/index',
    ].map((m) => require.resolve(m));
    const savedCache = new Map();
    for (const id of modPaths) {
      savedCache.set(id, require.cache[id]);
      delete require.cache[id];
    }

    let server;
    try {
      const stateMod = require('../server/state');
      const brainMod = require('../server/brain');
      const radioEngine = require('../server/radio-engine');
      const { startServer } = require('../server/index');

      const { playlists, songs } = buildFiveClusterLikedLibrary();
      stateMod.setPlaylists(playlists);
      stateMod.setSongs(songs);
      stateMod.updateSettings({ ttsEnabled: false });

      radioEngine.getAudioCacheModule = () => ({
        isTrackPlayable: async () => true,
        preloadTracks: () => {},
        preloadTrack: async () => ({ ok: true }),
      });

      server = await new Promise((resolve) => {
        const srv = startServer(0);
        srv.on('listening', () => resolve(srv));
      });
      const base = `http://127.0.0.1:${server.address().port}`;

      // 1. GET /api/stations & GET /api/library/enrich-status
      const stRes = await fetch(`${base}/api/stations`).then((r) => r.json());
      assert.strictEqual(stRes.stations.length, 7);
      assert.strictEqual(stRes.activeStationId, 'now');

      const enrRes = await fetch(`${base}/api/library/enrich-status`).then((r) => r.json());
      assert.strictEqual(typeof enrRes.status, 'string');
      assert.strictEqual(typeof enrRes.stationsReady, 'boolean');

      // 2. Cold-start POST /api/radio/start (empty trackTags, empty taste, empty plays -> instant high-pop)
      const coldRes = await fetch(`${base}/api/radio/start`, { method: 'POST' }).then((r) => r.json());
      assert.strictEqual(coldRes.coldStart, true);
      assert.strictEqual(coldRes.tracks.length, 4);
      assert.ok(coldRes.tracks.every((t) => Number(t.pop) >= 75), 'Cold-start tracks should be high-pop');

      // 3. Invalid stationId -> 400
      const badRes = await fetch(`${base}/api/radio/tune-station`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stationId: 'invalid_99' }),
      });
      assert.strictEqual(badRes.status, 400);

      // 4. Sequence-guarded concurrent POST /api/radio/tune-station
      const origRetune = brainMod.retuneByMood;
      brainMod.retuneByMood = async ({ station, moodQuads, host }) => {
        const isSlow = (station?.id || moodQuads?.bl?.quadrant) === 's2';
        await new Promise((r) => setTimeout(r, isSlow ? 140 : 15));
        return {
          segmentTitle: isSlow ? '慢响应s2' : '最新s4',
          segmentType: 'bridge',
          parts: [isSlow ? '这是过期的s2响应。' : '已锁定s4现场频点。'],
          say: isSlow ? '这是过期的s2响应。' : '已锁定s4现场频点。',
          tracks: [{ id: isSlow ? 1021 : 1061, name: 'T', artist: 'A' }],
          hostId: host.id,
          hostName: host.name,
        };
      };

      try {
        const sseEvents = [];
        const sseReq = http.get(`${base}/api/events`, (res) => {
          res.on('data', (chunk) => sseEvents.push(chunk.toString('utf8')));
        });
        await new Promise((r) => setTimeout(r, 40));

        const p1 = fetch(`${base}/api/radio/tune-station`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ stationId: 's2', mode: 'now', seq: 1 }),
        }).then((r) => r.json());

        await new Promise((r) => setTimeout(r, 20));

        const p2 = fetch(`${base}/api/radio/tune-station`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ stationId: 's4', mode: 'now', seq: 2 }),
        }).then((r) => r.json());

        const [r1, r2] = await Promise.all([p1, p2]);
        sseReq.destroy();

        assert.strictEqual(r1.stale, true, 'Slow earlier tune-station must be marked stale');
        assert.strictEqual(r1.ignored, true);
        assert.strictEqual(r2.stationId, 's4');
        assert.ok(!r2.stale);

        const afterState = await fetch(`${base}/api/state`).then((r) => r.json());
        assert.strictEqual(afterState.activeStationId, 's4', 'Persisted stationId must remain s4');
        assert.strictEqual(afterState.settings.activeStationId, 's4');
        const sseBlob = sseEvents.join('');
        assert.ok(sseBlob.includes('event: station-tuned') && sseBlob.includes('"stationId":"s4"'));
        assert.ok(!sseBlob.includes('"stationId":"s2"'), 'Stale s2 must not emit station-tuned SSE');
      } finally {
        brainMod.retuneByMood = origRetune;
      }
    } finally {
      if (server) await new Promise((resolve) => server.close(resolve));
      for (const id of modPaths) {
        delete require.cache[id];
        if (savedCache.get(id)) require.cache[id] = savedCache.get(id);
      }
      if (prevDataEnv === undefined) delete process.env.CHRISFM_DATA_DIR;
      else process.env.CHRISFM_DATA_DIR = prevDataEnv;
      if (prevBgEnv === undefined) delete process.env.CHRISFM_DISABLE_BACKGROUND;
      else process.env.CHRISFM_DISABLE_BACKGROUND = prevBgEnv;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  // T9: Word-boundary NON_MUSIC regex, tagged classical piano not pulled into s5 by "rage", energy stratification & small-library floor
  await test('T9: Intoxicated survives NON_MUSIC filter, tagged piano ignores title "rage", s2 avoids 0.05-0.96 mix, small library uses floor n/8', async () => {
    assert.strictEqual(stations.isNonMusicSong({ name: 'Intoxicated', artist: 'Martin Solveig' }), false, 'Intoxicated must NOT match TED');
    assert.strictEqual(stations.isNonMusicSong({ name: 'Dedicated To You', artist: 'John Coltrane' }), false);
    assert.strictEqual(stations.isNonMusicSong({ name: 'TED Talk Ep 1', artist: 'Speaker' }), true);
    assert.strictEqual(stations.isNonMusicSong({ name: 'BBC News Daily', artist: 'BBC' }), true);

    // Pure classical piano track with "Rage" in title MUST land in low-energy s1/s2, NEVER s5
    const songs = [];
    const trackTags = { version: 1, tracks: {} };
    const playlists = [{ id: 1, name: '我喜欢的音乐', isLiked: true, isUserCreated: true }];
    const pianoRageId = 99001;
    songs.push({ id: pianoRageId, name: 'Rage Over a Lost Penny (Piano)', artist: 'Beethoven', isLiked: true, fromPlaylists: ['我喜欢的音乐'] });
    trackTags.tracks[String(pianoRageId)] = { genres: ['古典', '钢琴'], energy: 0.16, clusterHint: 'ambient_classical' };

    const archetypes = [
      { clusterHint: 'ambient_classical', genres: ['古典', '钢琴'], energy: 0.16, artist: 'CalmPiano' },
      { clusterHint: 'jazz_soul', genres: ['爵士'], energy: 0.36, artist: 'WarmJazz' },
      { clusterHint: 'city_pop_retro', genres: ['城市流行'], energy: 0.56, artist: 'CityGroove' },
      { clusterHint: 'indie_rock', genres: ['独立摇滚'], energy: 0.74, artist: 'IndieLive' },
      { clusterHint: 'rock_punk_metal', genres: ['朋克', '摇滚'], energy: 0.91, artist: 'PunkWall' },
    ];
    let idCursor = 99100;
    for (let aIdx = 0; aIdx < archetypes.length; aIdx++) {
      const arch = archetypes[aIdx];
      // Deliberately skewed counts for a small 40-song library (<75) so floor = max(3, floor(40/8)) = 5 allows natural sizes!
      const countForArch = aIdx === 0 ? 5 : aIdx === 4 ? 12 : 8;
      for (let k = 0; k < countForArch; k++) {
        const id = idCursor++;
        songs.push({ id, name: `${arch.artist} Track ${k}`, artist: `${arch.artist} ${k % 3}`, isLiked: true, fromPlaylists: ['我喜欢的音乐'] });
        trackTags.tracks[String(id)] = { genres: arch.genres, energy: arch.energy, clusterHint: arch.clusterHint };
      }
    }

    const res = await stations.distillLikedStations({ songs, playlists, trackTags, persist: false, emitEvent: null });
    const s1 = res.stations.find((s) => s.id === 's1');
    const s2 = res.stations.find((s) => s.id === 's2');
    const s5 = res.stations.find((s) => s.id === 's5');
    assert.ok(!s5.trackIds.includes(pianoRageId), 'Classical piano piece with "Rage" in title must NOT land in s5');
    assert.ok(s1.trackIds.includes(pianoRageId) || s2.trackIds.includes(pianoRageId), 'Piano piece should land in s1/s2');

    // Verify s2 does not mix extreme 0.16 and 0.91 energy tracks together
    const s2Energies = s2.trackIds.map((id) => trackTags.tracks[String(id)]?.energy).filter(Number.isFinite);
    const s2Spread = Math.max(...s2Energies) - Math.min(...s2Energies);
    assert.ok(s2Spread < 0.5, `s2 energy spread should stay stratified, got ${s2Spread.toFixed(2)}`);
  });

  console.log(`\nAll ${passed} stations tests passed!`);
}

run().catch((err) => {
  console.error('\n[FAIL]', err);
  process.exit(1);
});
