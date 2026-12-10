const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const netease = require(path.join(ROOT, 'server', 'netease.js'));
const distill = require(path.join(ROOT, 'server', 'distill.js'));

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err.stack || err.message}`);
  }
}

async function run() {
  console.log('Running ChrisFM distill & netease test suite...\n');

  await test('node --check passes on server/netease.js and server/distill.js', () => {
    for (const rel of ['server/netease.js', 'server/distill.js']) {
      const fullPath = path.join(ROOT, rel);
      execFileSync(process.execPath, ['--check', fullPath], { stdio: 'pipe' });
    }
  });

  await test('server/netease.js keeps all required exported functions intact', () => {
    const expected = [
      'createQrLogin',
      'checkQrLogin',
      'fetchLoginStatus',
      'syncUserLibrary',
      'searchSongs',
      'getSongUrl',
      'getSongDetail',
      'normalizeSong',
    ];
    for (const fnName of expected) {
      assert.strictEqual(typeof netease[fnName], 'function', `netease.${fnName} should be a function`);
    }
  });

  await test('server/distill.js exports buildLibraryProfile and distillDeepTaste', () => {
    assert.strictEqual(typeof distill.buildLibraryProfile, 'function');
    assert.strictEqual(typeof distill.distillDeepTaste, 'function');
  });

  await test('normalizeSong preserves existing fields and adds pop, publishTime, artistIds & albumId', () => {
    const s1 = netease.normalizeSong({
      id: 191316,
      name: '我爱你',
      ar: [{ name: '王菲' }],
      al: { name: '潜流', picUrl: 'http://p3.music.126.net/a.jpg', publishTime: 1233417600000 },
      dt: 310160,
      pop: 95,
    });
    assert.deepStrictEqual(s1, {
      id: 191316,
      name: '我爱你',
      artist: '王菲',
      artistIds: [],
      album: '潜流',
      albumId: null,
      cover: 'https://p3.music.126.net/a.jpg',
      durationMs: 310160,
      pop: 95,
      publishTime: 1233417600000,
    });

    const s1WithIds = netease.normalizeSong({
      id: 191317,
      name: '带ID测试',
      ar: [{ id: 9621, name: '王菲' }],
      al: { id: 19232, name: '潜流', picUrl: 'http://p3.music.126.net/a.jpg' },
      dt: 200000,
    });
    assert.deepStrictEqual(s1WithIds.artistIds, [9621]);
    assert.strictEqual(s1WithIds.albumId, 19232);

    const s2 = netease.normalizeSong({
      id: 2,
      name: 'Fallback Song',
      artists: [{ name: 'A' }, { name: 'B' }],
      album: { name: 'Alb', picUrl: '' },
      duration: 180000,
      pop: 0,
      publishTime: 1577836800000,
    });
    assert.strictEqual(s2.artist, 'A / B');
    assert.strictEqual(s2.pop, 0);
    assert.strictEqual(s2.publishTime, 1577836800000);

    const s3 = netease.normalizeSong({ id: 3 });
    assert.strictEqual(s3.name, '未知曲目');
    assert.strictEqual(s3.artist, '未知歌手');
    assert.strictEqual(s3.pop, 0);
    assert.strictEqual(s3.publishTime, 0);
  });

  await test('buildLibraryProfile handles real data/playlists.json and data/songs.json accurately', () => {
    const plPath = path.join(ROOT, 'data', 'playlists.json');
    const songsPath = path.join(ROOT, 'data', 'songs.json');
    const userPath = path.join(ROOT, 'data', 'user.json');

    if (!fs.existsSync(plPath) || !fs.existsSync(songsPath)) {
      console.log('        [SKIP] local data/playlists.json or data/songs.json not present');
      return;
    }

    const playlists = JSON.parse(fs.readFileSync(plPath, 'utf8'));
    const songs = JSON.parse(fs.readFileSync(songsPath, 'utf8'));
    const user = fs.existsSync(userPath) ? JSON.parse(fs.readFileSync(userPath, 'utf8')) : null;

    const profile = distill.buildLibraryProfile(playlists, songs);
    assert.strictEqual(profile.totalPlaylists, playlists.length);
    assert.strictEqual(profile.userCreatedCount + profile.collectedCount, playlists.length);
    assert.ok(profile.userCreatedCount >= 1, 'should detect user-created playlists');
    assert.ok(profile.likedPlaylist, 'should detect own liked playlist');

    // Verify subscribed other-user liked playlists are NOT classified as user-created
    if (user?.uid) {
      const expectedOwn = playlists.filter((p) => Number(p.creatorUid) === Number(user.uid)).length;
      assert.strictEqual(
        profile.userCreatedCount,
        expectedOwn,
        `userCreatedCount should match creatorUid === ${user.uid} (${expectedOwn})`
      );
      assert.strictEqual(
        profile.scenePlaylists.length,
        expectedOwn - 1,
        'scenePlaylists should exclude only the user own liked playlist'
      );
    }

    // Verify scene playlists structure
    for (const sp of profile.scenePlaylists) {
      assert.ok(sp.name && typeof sp.name === 'string');
      assert.ok(typeof sp.trackCount === 'number');
      assert.ok(Array.isArray(sp.representativeTracks));
      assert.ok(sp.representativeTracks.length <= 8, `scene playlist ${sp.name} should have <= 8 rep tracks`);
      for (const t of sp.representativeTracks) {
        assert.ok(t.includes(' - '), `rep track should be formatted "name - artist", got: ${t}`);
      }
    }

    // Verify unique song count
    const uniqueIdCount = new Set(songs.filter((s) => s && s.id != null).map((s) => s.id)).size;
    assert.strictEqual(profile.totalSongs, uniqueIdCount);

    // Verify top 40 artists sorted descending
    assert.ok(profile.topArtists.length > 0 && profile.topArtists.length <= 40);
    for (let i = 1; i < profile.topArtists.length; i++) {
      assert.ok(
        profile.topArtists[i - 1].songCount >= profile.topArtists[i].songCount,
        'topArtists must be sorted descending by songCount'
      );
    }
    for (const a of profile.topArtists) {
      assert.ok(a.playlistCount >= 1, `artist ${a.name} should have playlistCount >= 1`);
    }

    // Verify language distribution covers all 5 core buckets and sums to totalSongs
    const ld = profile.languageDistribution;
    for (const key of ['chinese', 'western', 'japanese', 'korean', 'instrumental']) {
      assert.ok(ld[key] && typeof ld[key].count === 'number' && typeof ld[key].pct === 'number');
    }
    const langTotal =
      ld.chinese.count + ld.western.count + ld.japanese.count + ld.korean.count + ld.instrumental.count + ld.other.count;
    assert.strictEqual(langTotal, profile.totalSongs, 'language distribution counts should sum to totalSongs');

    // Verify stratified sample (~260 songs, unique IDs, not just songs.slice(0, N))
    const expectedSampleLen = Math.min(260, profile.totalSongs);
    assert.strictEqual(profile.representativeSample.length, expectedSampleLen);
    const sampleIds = new Set(profile.representativeSample.map((s) => s.id));
    assert.strictEqual(sampleIds.size, expectedSampleLen, 'representativeSample IDs must be unique');

    if (profile.totalSongs > 150) {
      const firstNIds = songs.slice(0, expectedSampleLen).map((s) => s.id);
      const exactPrefixMatch = profile.representativeSample.every((s, idx) => s.id === firstNIds[idx]);
      assert.strictEqual(exactPrefixMatch, false, 'representativeSample must be stratified, not a naive slice(0, N)');

      const distinctSamplePlaylists = new Set(
        profile.representativeSample.flatMap((s) => s.fromPlaylists || [s.fromPlaylist]).filter(Boolean)
      );
      assert.ok(distinctSamplePlaylists.size >= 2, 'representativeSample should span multiple playlists');
    }

    console.log(
      `        Snapshot stats: ${profile.totalPlaylists} playlists (${profile.userCreatedCount} own / ${profile.collectedCount} collected), ` +
        `${profile.totalSongs} unique songs, ${profile.scenePlaylists.length} scene playlists, ` +
        `${profile.representativeSample.length} stratified sample tracks`
    );
  });

  await test('buildLibraryProfile accurately computes pop, era, language, and multi-playlist stats on enriched data', () => {
    const playlists = [
      { id: 1, name: 'My喜欢的音乐', trackCount: 10, isLiked: true, isUserCreated: true, creatorUid: 100 },
      { id: 2, name: 'drive', trackCount: 3, isLiked: false, isUserCreated: true, creatorUid: 100 },
      { id: 3, name: '古典', trackCount: 2, isLiked: false, isUserCreated: true, creatorUid: 100 },
      { id: 4, name: '路人喜欢的音乐', trackCount: 5000, isLiked: false, isUserCreated: false, creatorUid: 999 },
    ];
    const songs = [
      {
        id: 101,
        name: '漂流人间',
        artist: 'Chinese Football',
        album: 'Here Comes A New Challenger',
        fromPlaylist: 'My喜欢的音乐',
        fromPlaylists: ['My喜欢的音乐', 'drive'],
        pop: 85,
        publishTime: Date.UTC(2015, 5, 1),
      },
      {
        id: 102,
        name: 'After Hours',
        artist: 'The Weeknd',
        album: 'After Hours',
        fromPlaylist: 'drive',
        fromPlaylists: ['drive'],
        pop: 95,
        publishTime: Date.UTC(2020, 2, 20),
      },
      {
        id: 103,
        name: '夜に駆ける',
        artist: 'YOASOBI',
        album: 'THE BOOK',
        fromPlaylist: 'My喜欢的音乐',
        fromPlaylists: ['My喜欢的音乐'],
        pop: 65,
        publishTime: Date.UTC(2019, 11, 15),
      },
      {
        id: 104,
        name: '밤편지',
        artist: 'IU',
        album: 'Palette',
        fromPlaylist: 'My喜欢的音乐',
        fromPlaylists: ['My喜欢的音乐'],
        pop: 55,
        publishTime: Date.UTC(2017, 2, 24),
      },
      {
        id: 105,
        name: 'Nocturne Op.9 No.2',
        artist: 'Chopin',
        album: 'Nocturnes',
        fromPlaylist: '古典',
        fromPlaylists: ['古典'],
        pop: 30,
        publishTime: Date.UTC(1975, 0, 1),
      },
      {
        id: 106,
        name: 'Deep Cut Indie',
        artist: 'Chinese Football / Guest',
        album: 'EP',
        fromPlaylist: '路人喜欢的音乐',
        fromPlaylists: ['路人喜欢的音乐'],
        pop: 20,
        publishTime: Date.UTC(1998, 6, 1),
      },
    ];

    const profile = distill.buildLibraryProfile(playlists, songs);
    assert.strictEqual(profile.userCreatedCount, 3);
    assert.strictEqual(profile.collectedCount, 1);
    assert.strictEqual(profile.scenePlaylists.length, 2);

    const drivePl = profile.scenePlaylists.find((p) => p.name === 'drive');
    assert.strictEqual(drivePl.syncedTrackCount, 2, 'fromPlaylists membership should include cross-listed tracks');

    const cf = profile.topArtists.find((a) => a.name === 'Chinese Football');
    assert.strictEqual(cf.songCount, 2);
    assert.strictEqual(cf.playlistCount, 3, 'Chinese Football appears across 3 distinct playlists');

    assert.strictEqual(profile.languageDistribution.chinese.count, 1);
    assert.strictEqual(profile.languageDistribution.western.count, 2);
    assert.strictEqual(profile.languageDistribution.japanese.count, 1);
    assert.strictEqual(profile.languageDistribution.korean.count, 1);
    assert.strictEqual(profile.languageDistribution.instrumental.count, 1);

    assert.strictEqual(profile.popularityDistribution.available, true);
    assert.strictEqual(profile.popularityDistribution.mainstream.count, 2);
    assert.strictEqual(profile.popularityDistribution.midTier.count, 2);
    assert.strictEqual(profile.popularityDistribution.niche.count, 2);

    assert.strictEqual(profile.eraDistribution.available, true);
    const byDec = Object.fromEntries(profile.eraDistribution.buckets.map((b) => [b.decade, b.count]));
    assert.strictEqual(byDec['1970s及以前'], 1);
    assert.strictEqual(byDec['1990s'], 1);
    assert.strictEqual(byDec['2010s'], 3);
    assert.strictEqual(byDec['2020s'], 1);
  });

  await test('distillDeepTaste invokes callAgy with low effort, 180s timeout, safe Windows argv prompt size, and parses JSON', async () => {
    const plPath = path.join(ROOT, 'data', 'playlists.json');
    const songsPath = path.join(ROOT, 'data', 'songs.json');
    const playlists = fs.existsSync(plPath)
      ? JSON.parse(fs.readFileSync(plPath, 'utf8'))
      : [
          { id: 1, name: '我喜欢的音乐', trackCount: 3, isLiked: true, isUserCreated: true, creatorUid: 10001 },
          { id: 2, name: 'drive', trackCount: 2, isLiked: false, isUserCreated: true, creatorUid: 10001 },
        ];
    const songs = fs.existsSync(songsPath)
      ? JSON.parse(fs.readFileSync(songsPath, 'utf8'))
      : [
          { id: 101, name: 'Candlelight', artist: '落日飞车', fromPlaylist: '我喜欢的音乐', fromPlaylists: ['我喜欢的音乐'], pop: 85, publishTime: Date.UTC(2020, 9, 1) },
          { id: 102, name: 'After Hours', artist: 'The Weeknd', fromPlaylist: 'drive', fromPlaylists: ['drive'], pop: 95, publishTime: Date.UTC(2020, 2, 20) },
        ];
    const user = { uid: 10001, nickname: 'Listener', signature: 'n/a' };

    let capturedPrompt = '';
    let capturedOpts = null;

    const mockCallAgy = async (prompt, opts) => {
      capturedPrompt = prompt;
      capturedOpts = opts;
      return '```json\n' + JSON.stringify({
        taste: '# 音乐品味档案\n## 核心标签\n独立摇滚，爵士嘻哈，另类R&B，暗潮合成器，迷幻放克，先锋说唱，情绪摇滚，微醺夜驾，器乐氛围，千禧华语\n## 审美底色与听歌人格\n测试画像。',
        routines: '# 作息节律\n## 清晨唤醒\n轻盈开机。',
        moodRules: '# 情绪规则\n- **夜驾**：切入 drive 歌单。',
      }) + '\n```';
    };

    const res = await distill.distillDeepTaste({ user, playlists, songs, callAgy: mockCallAgy });
    assert.deepStrictEqual(capturedOpts, { effort: 'low', timeoutMs: 180000 });
    assert.ok(capturedPrompt.length > 1000, 'prompt should include rich library stats & sample');
    assert.ok(
      capturedPrompt.length < 20000,
      `prompt (${capturedPrompt.length} chars) must stay compact (< 20KB) for Windows CreateProcess argv safety`
    );
    assert.ok(capturedPrompt.includes('drive'), 'prompt should include self-created scene playlists');
    assert.ok(res.taste.startsWith('# 音乐品味档案'));
    assert.ok(res.routines.startsWith('# 作息节律'));
    assert.ok(res.moodRules.startsWith('# 情绪规则'));
    assert.ok(res.profile && res.profile.totalSongs > 0);
  });

  await test('distillDeepTaste gracefully falls back when LLM returns raw Markdown instead of JSON', async () => {
    const playlists = [
      { id: 1, name: 'Chris喜欢的音乐', trackCount: 2, isLiked: true, isUserCreated: true, creatorUid: 1 },
      { id: 2, name: 'drive', trackCount: 1, isLiked: false, isUserCreated: true, creatorUid: 1 },
    ];
    const songs = [
      { id: 10, name: '我爱你', artist: '王菲', fromPlaylist: 'Chris喜欢的音乐', pop: 90, publishTime: Date.UTC(2009, 1, 1) },
      { id: 11, name: 'After Hours', artist: 'The Weeknd', fromPlaylist: 'drive', pop: 95, publishTime: Date.UTC(2020, 2, 20) },
    ];

    const res = await distill.distillDeepTaste({
      user: { uid: 1, nickname: 'Chris' },
      playlists,
      songs,
      callAgy: async () => '# 音乐品味档案\n## 核心标签\n独立摇滚，夜驾合成器，千禧华语\n## 审美底色与听歌人格\n纯 Markdown 回退测试。',
    });

    assert.ok(res.taste.includes('# 音乐品味档案'));
    assert.ok(res.routines.startsWith('# 作息节律'));
    assert.ok(res.routines.includes('「drive」'), 'fallback routines should adapt to user scene playlists');
    assert.ok(res.moodRules.startsWith('# 情绪规则'));
    assert.ok(res.moodRules.includes('「drive」'), 'fallback moodRules should adapt to user scene playlists');
    assert.strictEqual(res.profile.totalSongs, 2);
  });

  await test('distillDeepTaste with likedOnly: true strictly scopes profile & prompt to liked playlist', async () => {
    const playlists = [
      { id: 1, name: 'Chris喜欢的音乐', trackCount: 2, isLiked: true, isUserCreated: true, creatorUid: 1 },
      { id: 2, name: 'drive', trackCount: 1, isLiked: false, isUserCreated: true, creatorUid: 1 },
      { id: 3, name: '健身房燃脂', trackCount: 1, isLiked: false, isUserCreated: false, creatorUid: 99 },
    ];
    const songs = [
      { id: 10, name: '我爱你', artist: '王菲', fromPlaylist: 'Chris喜欢的音乐', fromPlaylists: ['Chris喜欢的音乐'], pop: 90 },
      { id: 11, name: 'Candlelight', artist: '落日飞车', fromPlaylist: 'Chris喜欢的音乐', fromPlaylists: ['Chris喜欢的音乐'], pop: 85 },
      { id: 12, name: 'After Hours', artist: 'The Weeknd', fromPlaylist: 'drive', fromPlaylists: ['drive'], pop: 95 },
      { id: 13, name: 'Pump It', artist: 'Gym DJ', fromPlaylist: '健身房燃脂', fromPlaylists: ['健身房燃脂'], pop: 88 },
    ];
    let seenPrompt = '';
    const res = await distill.distillDeepTaste({
      user: { uid: 1, nickname: 'Chris' },
      playlists,
      songs,
      likedOnly: true,
      callAgy: async (prompt) => {
        seenPrompt = prompt;
        return JSON.stringify({
          taste: '# 音乐品味档案\n## 核心标签\n千禧华语，浪漫独立\n## 审美底色与听歌人格\n仅红心蒸馏测试。',
          routines: '# 作息节律\n## 清晨唤醒\n轻盈。',
          moodRules: '# 情绪规则\n- 放松：红心曲目。',
        });
      },
    });
    assert.strictEqual(res.likedOnlyApplied, true);
    assert.strictEqual(res.profile.totalSongs, 2, 'likedOnly must exclude non-liked songs from profile');
    assert.strictEqual(seenPrompt.includes('Gym DJ'), false, 'Non-liked collected artist must not appear in prompt');
    assert.strictEqual(seenPrompt.includes('After Hours'), false, 'Non-liked scene playlist track must not appear in prompt');
  });

  await test('#30: NON_MUSIC_PLAYLIST_RE preserves Selected/Curated/United/Haunted while filtering BBC/TED', () => {
    const playlists = [
      { id: 1, name: 'Selected Indie', trackCount: 1, isLiked: false, isUserCreated: false },
      { id: 2, name: 'Curated Electronic', trackCount: 1, isLiked: false, isUserCreated: false },
      { id: 3, name: 'United Groove', trackCount: 1, isLiked: false, isUserCreated: false },
      { id: 4, name: 'Haunted Folk', trackCount: 1, isLiked: false, isUserCreated: false },
      { id: 5, name: 'TED Talks Daily', trackCount: 1, isLiked: false, isUserCreated: false },
      { id: 6, name: 'BBC Radio 4', trackCount: 1, isLiked: false, isUserCreated: false },
    ];
    const songs = [
      { id: 3001, name: 'Selected Cut', artist: 'Band S', fromPlaylist: 'Selected Indie', fromPlaylists: ['Selected Indie'], pop: 80 },
      { id: 3002, name: 'Curated Cut', artist: 'Band C', fromPlaylist: 'Curated Electronic', fromPlaylists: ['Curated Electronic'], pop: 80 },
      { id: 3003, name: 'United Cut', artist: 'Band U', fromPlaylist: 'United Groove', fromPlaylists: ['United Groove'], pop: 80 },
      { id: 3004, name: 'Haunted Cut', artist: 'Band H', fromPlaylist: 'Haunted Folk', fromPlaylists: ['Haunted Folk'], pop: 80 },
      { id: 3005, name: 'Speech Episode', artist: 'Speaker T', fromPlaylist: 'TED Talks Daily', fromPlaylists: ['TED Talks Daily'], pop: 40 },
      { id: 3006, name: 'News Hour', artist: 'Anchor B', fromPlaylist: 'BBC Radio 4', fromPlaylists: ['BBC Radio 4'], pop: 40 },
    ];
    const profile = distill.buildLibraryProfile(playlists, songs, { user: { uid: 1 } });
    const byName = new Map(profile.collectedPlaylists.map((p) => [p.name, p]));
    for (const expectedMusic of ['Selected Indie', 'Curated Electronic', 'United Groove', 'Haunted Folk']) {
      assert.strictEqual(
        byName.get(expectedMusic)?.isNonMusic,
        false,
        `Music playlist "${expectedMusic}" must NOT be marked non-music as TED/BBC`
      );
    }
    assert.strictEqual(byName.get('TED Talks Daily')?.isNonMusic, true, 'TED Talks Daily must be flagged non-music');
    assert.strictEqual(byName.get('BBC Radio 4')?.isNonMusic, true, 'BBC Radio 4 must be flagged non-music');

    const sampleStrata = profile.representativeSample.map((s) => s.stratum);
    for (const expectedMusic of ['Selected Indie', 'Curated Electronic', 'United Groove', 'Haunted Folk']) {
      assert.ok(
        sampleStrata.includes(`collected:${expectedMusic}`),
        `Collected music playlist "${expectedMusic}" must be sampled`
      );
    }
    assert.strictEqual(sampleStrata.includes('collected:TED Talks Daily'), false, 'TED Talks Daily must not be sampled');
    assert.strictEqual(sampleStrata.includes('collected:BBC Radio 4'), false, 'BBC Radio 4 must not be sampled');
  });

  console.log(`\nDone: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
