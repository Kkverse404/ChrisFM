const assert = require('assert');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const enrich = require(path.join(ROOT, 'server', 'enrich.js'));
const stations = require(path.join(ROOT, 'server', 'stations.js'));
const candidates = require(path.join(ROOT, 'server', 'candidates.js'));
const selection = require(path.join(ROOT, 'server', 'selection.js'));
const rotation = require(path.join(ROOT, 'server', 'rotation.js'));
const distill = require(path.join(ROOT, 'server', 'distill.js'));
const planService = require(path.join(ROOT, 'server', 'plan-service.js'));
const schedule = require(path.join(ROOT, 'server', 'schedule.js'));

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

  console.log('Running Wave 1 curation upgrade test suite (CU1-CU7)...');

  // CU1 & CU2: enrich.js bare rock vague trigger + 25+ NetEase wiki genre rules
  await test('CU1: bare rock/摇滚 triggers Tier-2 review instead of dumping straight to rock_punk_metal (0.88)', () => {
    const bareZh = enrich.classifyTrackRule(
      { id: 1, name: 'Linger', artist: 'The Cranberries', pop: 92 },
      { genres: ['摇滚'], bpm: 95, tags: ['怀旧', '温柔'], language: '英语', similarSongs: [] }
    );
    assert.strictEqual(bareZh.clear, false, 'Bare ["摇滚"] must trigger Tier-2 LLM review even at high pop');
    assert.strictEqual(bareZh.needsReview, true);

    const bareEn = enrich.classifyTrackRule(
      { id: 2, name: 'Mellow Tune', artist: 'Some Band', pop: 88 },
      { genres: ['rock'], bpm: 100, tags: ['深夜'], language: '英语', similarSongs: [] }
    );
    assert.strictEqual(bareEn.clear, false, 'Bare ["rock"] must trigger Tier-2 LLM review');

    // Compound indie rock still resolves cleanly on Tier 1
    const compoundIndie = enrich.classifyTrackRule(
      { id: 3, name: 'Indie Anthem', artist: 'Indie Band', pop: 85 },
      { genres: ['摇滚', '独立摇滚'], bpm: 126, tags: ['现场'], language: '国语', similarSongs: [] }
    );
    assert.strictEqual(compoundIndie.clear, true);
    assert.strictEqual(compoundIndie.tag.clusterHint, 'indie_rock');
  });

  await test('CU2: expanded 25+ NetEase wiki genre rules classify accurately and fix 爵士嘻哈 / 欧美流行 / 雷鬼', () => {
    const cases = [
      { genres: ['中文说唱'], expected: 'hiphop_rap' },
      { genres: ['旋律说唱'], expected: 'hiphop_rap' },
      { genres: ['说唱伴奏'], expected: 'hiphop_rap' },
      { genres: ['爵士嘻哈'], expected: 'hiphop_rap', maxEnergy: 0.65 },
      { genres: ['低保真嘻哈'], expected: 'hiphop_rap', maxEnergy: 0.65 },
      { genres: ['日本流行'], expected: 'city_pop_retro' },
      { genres: ['都会流行'], expected: 'city_pop_retro' },
      { genres: ['欧美流行'], expected: 'city_pop_retro', forbid: 'mandopop_ballad' },
      { genres: ['流行', '欧美流行'], expected: 'city_pop_retro', forbid: 'mandopop_ballad' },
      { genres: ['雷鬼'], expected: 'city_pop_retro', forbid: 'hiphop_rap' },
      { genres: ['另类流行'], expected: 'indie_rock' },
      { genres: ['另类/独立', '另类流行'], expected: 'indie_rock' },
      { genres: ['独立流行'], expected: 'indie_rock' },
      { genres: ['摇滚', '软摇滚'], expected: 'indie_rock' },
      { genres: ['摇滚', '新迷幻'], expected: 'indie_rock' },
      { genres: ['朋克', 'Midwest Emo'], expected: 'indie_rock' },
      { genres: ['原声带'], expected: 'ambient_classical' },
      { genres: ['电影原声'], expected: 'ambient_classical' },
      { genres: ['纯演奏音乐'], expected: 'ambient_classical' },
      { genres: ['原声带', '电影原声', '嘻哈说唱', '日本说唱'], expected: 'hiphop_rap' },
    ];

    for (let i = 0; i < cases.length; i++) {
      const c = cases[i];
      const res = enrich.classifyTrackRule(
        { id: 100 + i, name: `Genre Test ${i}`, artist: `Tester ${i}`, pop: 80 },
        { genres: c.genres, bpm: 96, tags: ['放松'], language: '国语', similarSongs: [] }
      );
      assert.strictEqual(res.clear, true, `Expected Tier-1 clear for ${JSON.stringify(c.genres)}, got reason=${res.reason}`);
      assert.strictEqual(
        res.tag.clusterHint,
        c.expected,
        `Genres ${JSON.stringify(c.genres)}: expected ${c.expected}, got ${res.tag.clusterHint}`
      );
      if (c.forbid) {
        assert.notStrictEqual(res.tag.clusterHint, c.forbid);
      }
      if (c.maxEnergy !== undefined) {
        assert.ok(
          res.tag.energy <= c.maxEnergy,
          `Genres ${JSON.stringify(c.genres)} energy ${res.tag.energy} must be <= ${c.maxEnergy}`
        );
      }
    }
  });

  // CU3: stations.js heavy axis fix, getUserCuratedPool dedup/cloud/spam guards, and balanced >=300 clustering
  await test('CU3: stations.js getUserCuratedPool excludes cloud mixes/trash/collected, dedupes by title+artist, and rebalances large pools', async () => {
    const playlists = [
      { id: 1, name: '我喜欢的音乐', isLiked: true, isUserCreated: true, creatorUid: 10 },
      { id: 2, name: '自建说唱', isLiked: false, isUserCreated: true, creatorUid: 10 },
      { id: 3, name: '热门DJ歌曲快手抖音车载', isLiked: false, isUserCreated: false, creatorUid: 99 },
      { id: 4, name: '他人优质收藏', isLiked: false, isUserCreated: false, creatorUid: 88 },
    ];
    const songs = [
      { id: 1, name: 'Liked Song', artist: 'Artist One', durationMs: 210000, fromPlaylists: ['我喜欢的音乐'], isLiked: true },
      // Same title+artist with different ID inside own playlist -> must dedupe keeping liked ID 1
      { id: 2, name: 'Liked Song (Live)', artist: 'Artist One', durationMs: 215000, fromPlaylists: ['自建说唱'] },
      // Real extra track in user-created playlist -> MUST be included
      { id: 3, name: 'Own Scene Rap', artist: 'MC Real', durationMs: 205000, fromPlaylists: ['自建说唱'] },
      // Normal 9-min known-artist song -> MUST be included (<= 12 min, known artist)
      { id: 4, name: 'Epic Nine Min', artist: 'Prog Band', durationMs: 9 * 60 * 1000, fromPlaylists: ['自建说唱'] },
      // Cloud long mix > 12 min -> MUST be excluded
      { id: 5, name: 'Long Mix 45m', artist: 'Some DJ', durationMs: 45 * 60 * 1000, fromPlaylists: ['自建说唱'] },
      // Unknown artist > 8 min -> MUST be excluded
      { id: 6, name: 'Cloud Unknown 9m', artist: '未知歌手', durationMs: 9 * 60 * 1000, fromPlaylists: ['自建说唱'] },
      // Spam track title in own playlist -> MUST be excluded
      { id: 7, name: '劲爆的士高 DJ舞曲 车载低音炮', artist: '某人', durationMs: 200000, fromPlaylists: ['自建说唱'] },
      // Subscribed trash playlist -> MUST be excluded
      { id: 8, name: 'Normal Title In Trash', artist: 'Clean Name', durationMs: 200000, fromPlaylists: ['热门DJ歌曲快手抖音车载'] },
      // Subscribed non-own playlist -> MUST be excluded
      { id: 9, name: 'Other User Track', artist: 'Other Artist', durationMs: 200000, fromPlaylists: ['他人优质收藏'] },
    ];

    const curated = stations.getUserCuratedPool(songs, playlists, { uid: 10 });
    const ids = curated.map((s) => s.id);
    assert.deepStrictEqual(ids, [1, 3, 4], `Expected [1, 3, 4], got ${JSON.stringify(ids)}`);

    // Rebalanced clustering on 400-track skewed library (small 28-track electronic corner + heavy indie/pop mix)
    const bigPl = [{ id: 1, name: '我喜欢的音乐', isLiked: true, isUserCreated: true }];
    const bigSongs = [];
    const bigTags = { version: 1, tracks: {} };
    const dist = [
      { n: 60, hint: 'ambient_classical', genres: ['古典', '纯演奏音乐'], e: 0.18 },
      { n: 90, hint: 'rnb_chill', genres: ['R&B', '另类R&B'], e: 0.40 },
      { n: 120, hint: 'indie_rock', genres: ['摇滚', '独立摇滚'], e: 0.62 },
      { n: 72, hint: 'hiphop_rap', genres: ['嘻哈说唱', '中文说唱'], e: 0.74 },
      { n: 28, hint: 'electronic_groove', genres: ['电子', '浩室舞曲'], e: 0.80 },
      { n: 30, hint: 'rock_punk_metal', genres: ['朋克', '重金属'], e: 0.90 },
    ];
    let cursor = 10000;
    for (const d of dist) {
      for (let i = 0; i < d.n; i++) {
        const id = cursor++;
        bigSongs.push({
          id,
          name: `${d.hint} ${i}`,
          artist: `${d.hint}_Art_${i % 10}`,
          durationMs: 200000,
          pop: 70,
          isLiked: true,
          fromPlaylists: ['我喜欢的音乐'],
        });
        bigTags.tracks[String(id)] = {
          genres: d.genres,
          energy: Math.min(0.96, Math.max(0.08, d.e + ((i % 5) - 2) * 0.02)),
          bpm: Math.round(65 + d.e * 95),
          clusterHint: d.hint,
          language: 'zh',
        };
      }
    }

    const res = await stations.distillLikedStations({
      songs: bigSongs,
      playlists: bigPl,
      trackTags: bigTags,
      persist: false,
      emitEvent: null,
    });
    const personal = res.stations.slice(1, 6);
    const minFloor = Math.max(48, Math.floor(bigSongs.length * 0.08));
    for (const st of personal) {
      assert.ok(st.trackCount >= minFloor, `Station ${st.id} fell below floor ${minFloor}: ${st.trackCount}`);
      assert.ok(st.trackCount <= bigSongs.length * 0.42, `Station ${st.id} mega-collapsed: ${st.trackCount}/${bigSongs.length}`);
    }
    // Verify indie_rock tracks with bare '摇滚' alongside '独立摇滚' are not double-polluted into heavy s5
    const s5 = personal[4];
    const s5IndieCount = s5.trackIds.filter((id) => bigTags.tracks[String(id)].clusterHint === 'indie_rock').length;
    assert.ok(s5IndieCount < 20, `s5 should not be flooded with indie_rock (got ${s5IndieCount})`);
  });

  // CU4: candidates.js & selection.js trash DJ isolation, duration guard, rich formatLibraryLine, tuned afternoon/evening energy
  await test('CU4: candidates.js & selection.js block subscribed trash DJ & long mixes, enrich formatLibraryLine, and balance afternoon/evening energy', async () => {
    const playlists = [
      { id: 1, name: '我喜欢的音乐', isLiked: true, isUserCreated: true, creatorUid: 1 },
      { id: 2, name: '自建夜跑', isLiked: false, isUserCreated: true, creatorUid: 1 },
      { id: 3, name: '热门DJ歌曲快手抖音车载', isLiked: false, isUserCreated: false, creatorUid: 99 },
      { id: 4, name: '路人电子歌单', isLiked: false, isUserCreated: false, creatorUid: 88 },
    ];
    const songs = [
      { id: 1, name: 'Bound Electronic', artist: 'Legit Synth', durationMs: 210000, publishTime: Date.UTC(2022, 4, 1), isLiked: true, fromPlaylists: ['我喜欢的音乐'] },
      { id: 2, name: 'Own Similar Groove', artist: 'Own Beat', durationMs: 205000, publishTime: Date.UTC(1965, 11, 8), fromPlaylists: ['自建夜跑'] },
      { id: 3, name: 'Trash Car DJ 1', artist: 'DJ小王', durationMs: 210000, fromPlaylists: ['热门DJ歌曲快手抖音车载'] },
      { id: 4, name: 'Clean Name In Subscribed', artist: 'Other Producer', durationMs: 210000, fromPlaylists: ['路人电子歌单'] },
      { id: 5, name: 'Cloud Mix 30min', artist: 'Some Mix', durationMs: 30 * 60 * 1000, isLiked: true, fromPlaylists: ['我喜欢的音乐'] },
      { id: 6, name: 'Unknown 9min', artist: '未知歌手', durationMs: 9 * 60 * 1000, isLiked: true, fromPlaylists: ['我喜欢的音乐'] },
      { id: 7, name: 'Legit DJ Shadow Cut', artist: 'DJ Shadow', durationMs: 240000, isLiked: true, fromPlaylists: ['我喜欢的音乐'] },
    ];
    const trackTags = {
      tracks: {
        '1': { genres: ['电子', '浩室舞曲'], bpm: 124, energy: 0.78, sceneTags: ['夜驾', '律动'] },
        '2': { genres: ['电子', '复古流行'], bpm: 120, energy: 0.76, sceneTags: ['运动', '都市', '多余标签'] },
        '3': { genres: ['电子'], bpm: 128, energy: 0.78, sceneTags: ['派对'] },
        '4': { genres: ['电子'], bpm: 126, energy: 0.78, sceneTags: ['派对'] },
        '5': { genres: ['电子'], bpm: 125, energy: 0.78, sceneTags: ['夜店'] },
        '6': { genres: ['电子'], bpm: 125, energy: 0.78, sceneTags: ['夜店'] },
        '7': { genres: ['电子', '碎拍'], bpm: 118, energy: 0.72, sceneTags: ['深夜'] },
      },
    };

    // filterStationMatchedSongs with playlists metadata must block subscribed trash & other-user tracks from personal station s4
    const s4 = { id: 's4', freq: '101.6', name: '脉冲', kind: 'personal', energy: 0.78, clusterStyle: 'electronic_pulse', trackIds: [1], genres: ['电子'], topArtists: [] };
    const matched = candidates.filterStationMatchedSongs(songs, s4, trackTags, { playlists });
    const simAndRestIds = [...matched.similar, ...matched.rest].map((s) => s.id);
    assert.strictEqual(simAndRestIds.includes(3), false, 'Trash DJ track must NEVER enter personal station similar/rest');
    assert.strictEqual(simAndRestIds.includes(4), false, 'Subscribed non-own playlist track must NEVER enter personal station similar/rest');
    assert.strictEqual(simAndRestIds.includes(5), false, '30-min mix must not enter curated similar/rest');
    assert.strictEqual(simAndRestIds.includes(6), false, 'Unknown 9-min mix must not enter curated similar/rest');
    assert.ok(simAndRestIds.includes(2), 'User-created playlist track MUST be allowed in personal station similar');
    assert.ok(simAndRestIds.includes(7), 'Legit DJ Shadow track MUST survive spam filter');

    // buildCandidateSet enforces duration guard & emits rich formatLibraryLine
    const cand = candidates.buildCandidateSet({
      songs,
      playlists,
      activeStationId: 's4',
      station: s4,
      trackTags,
      discoveryMode: 'library_only',
      rng: makeRng(7),
    });
    const candIds = cand.library.map((e) => e.track.id);
    assert.strictEqual(candIds.includes(3), false);
    assert.strictEqual(candIds.includes(4), false);
    assert.strictEqual(candIds.includes(5), false);
    assert.strictEqual(candIds.includes(6), false);
    assert.ok(candIds.includes(1) && candIds.includes(2) && candIds.includes(7));

    // formatLibraryLine includes bpm, energy, top 2 sceneTags, and year (including 1965!)
    const line2 = candidates.formatLibraryLine('L02', songs[1], { stats: {} }, trackTags.tracks);
    assert.ok(line2.includes('120BPM'), `formatLibraryLine must include bpm: ${line2}`);
    assert.ok(line2.includes('E0.76'), `formatLibraryLine must include energy: ${line2}`);
    assert.ok(line2.includes('运动/都市') && !line2.includes('多余标签'), `formatLibraryLine must include top 2 sceneTags: ${line2}`);
    assert.ok(line2.includes('1965'), `formatLibraryLine must include pre-1970 release year: ${line2}`);

    // selection.resolveSelection blocks >12m & unknown >8m by default, allows when allowLongMix:true or explicitly named
    const selBlocked = await selection.resolveSelection({
      rawTracks: [songs[4], songs[5], songs[0]],
      songs: [songs[0], songs[1], songs[4], songs[5], songs[6]],
      discoveryMode: 'library_only',
      targetCount: 3,
      isPlayableFn: async () => true,
      preload: false,
    });
    assert.strictEqual(selBlocked.tracks.some((t) => t.id === 5 || t.id === 6), false, 'Routine selection must reject long mixes');

    const selAllowedFlag = await selection.resolveSelection({
      rawTracks: [songs[4], songs[0]],
      songs: [songs[0], songs[4]],
      discoveryMode: 'library_only',
      targetCount: 2,
      allowLongMix: true,
      isPlayableFn: async () => true,
      preload: false,
    });
    assert.strictEqual(selAllowedFlag.tracks.some((t) => t.id === 5), true, 'allowLongMix: true must allow long mix');

    const selExplicit = await selection.resolveSelection({
      rawTracks: [songs[4], songs[0]],
      songs: [songs[0], songs[4]],
      discoveryMode: 'library_only',
      targetCount: 2,
      explicitText: '放一下 Cloud Mix 30min',
      isPlayableFn: async () => true,
      preload: false,
    });
    assert.strictEqual(selExplicit.tracks.some((t) => t.id === 5), true, 'Explicitly named long mix must be allowed');

    // Afternoon/evening target energy tuning
    assert.strictEqual(candidates.resolveTargetEnergyForNow({ timeContext: { hour: 15 } }), 0.62);
    assert.strictEqual(candidates.resolveTargetEnergyForNow({ timeContext: { hour: 19 } }), 0.68);
    const hiphopEveningMult = candidates.computeTimeWeatherMultiplier(
      { id: 1 },
      { trackTagsMap: trackTags.tracks, timeContext: { hour: 19 }, weather: null }
    );
    const hiphopAfternoonMult = candidates.computeTimeWeatherMultiplier(
      { id: 1 },
      { trackTagsMap: trackTags.tracks, timeContext: { hour: 15 }, weather: null }
    );
    assert.ok(hiphopEveningMult >= 1.30, `Evening hip-hop/elec multiplier should be high, got ${hiphopEveningMult}`);
    assert.ok(hiphopAfternoonMult >= 1.25, `Afternoon hip-hop/elec multiplier should not be penalized, got ${hiphopAfternoonMult}`);
  });

  // CU5: rotation.js gentle liked-recency & accountAffinityMap weighting
  await test('CU5: rotation.js applies gentle liked-recency (~1.0-1.25x) and accountAffinityMap boosts safely', () => {
    const likedIds = Array.from({ length: 100 }, (_, i) => 1000 + i);
    const ctx = rotation.buildRotationContext({
      plays: [],
      stats: {},
      librarySize: 100,
      likedIds,
      accountAffinityMap: new Map([
        ['1050', 1.2],
        ['hot artist', 0.9],
      ]),
    });

    const wNewest = rotation.weightOf({ id: 1000, artist: 'A1' }, ctx);
    const wMid = rotation.weightOf({ id: 1050, artist: 'A2' }, ctx); // has affinity 1.2
    const wOldest = rotation.weightOf({ id: 1099, artist: 'A3' }, ctx);
    const wOldestHotArtist = rotation.weightOf({ id: 1098, artist: 'Hot Artist' }, ctx);

    const recencyRatio = wNewest / wOldest;
    assert.ok(
      recencyRatio >= 1.20 && recencyRatio <= 1.26,
      `Newest vs oldest liked boost should be ~1.25x, got ${recencyRatio.toFixed(3)}`
    );
    assert.ok(wMid > wOldest * 1.30, 'Track affinity boost should increase weight');
    assert.ok(wOldestHotArtist > wOldest * 1.15, 'Artist affinity boost should increase weight');

    // Hard artist cooldown still zeroes weight even with high affinity
    const ctxHard = rotation.buildRotationContext({
      plays: [{ id: 9999, artist: 'Hot Artist', ts: Date.now() - 1000 }],
      stats: {},
      librarySize: 100,
      accountAffinityMap: { 'hot artist': 5.0 },
    });
    assert.strictEqual(rotation.weightOf({ id: 1098, artist: 'Hot Artist' }, ctxHard), 0);

    // Direct compatibility with account-signals.buildTrackAffinityMap ({ byTrackId: Map, byArtist: Map } in 1.0..1.35)
    const ctxPair = rotation.buildRotationContext({
      plays: [],
      stats: {},
      librarySize: 100,
      accountAffinityMap: {
        byTrackId: new Map([['2001', 1.32]]),
        byArtist: new Map([['fav band', 1.18]]),
      },
    });
    const wBase = rotation.weightOf({ id: 2000, artist: 'Plain' }, ctxPair);
    const wTrackPair = rotation.weightOf({ id: 2001, artist: 'Plain' }, ctxPair);
    const wArtistPair = rotation.weightOf({ id: 2002, artist: 'Fav Band' }, ctxPair);
    assert.ok(Math.abs(wTrackPair / wBase - 1.32) < 0.001, `Expected 1.32x direct track boost, got ${wTrackPair / wBase}`);
    assert.ok(Math.abs(wArtistPair / wBase - 1.18) < 0.001, `Expected 1.18x direct artist boost, got ${wArtistPair / wBase}`);
  });

  // CU6: distill.js likedOnly non-hallucination, trackTags language accuracy, pre-1970 year, and accountSignals injection
  await test('CU6: distill.js fixes likedOnly prompt hallucination, reads trackTags.language, accepts pre-1970 years, and injects accountSignals', async () => {
    assert.strictEqual(distill.getSongYear({ publishTime: Date.UTC(1965, 11, 8) }), 1965);
    assert.strictEqual(distill.getSongYear({ publishTime: Date.UTC(1900, 0, 1) }), 1900);
    assert.strictEqual(distill.getSongYear({ publishTime: 0 }), null);
    assert.strictEqual(distill.getSongYear({ publishTime: -1 }), null);
    assert.strictEqual(distill.getSongYear({ publishTime: Date.UTC(1895, 0, 1) }), null);

    const playlists = [
      { id: 1, name: '我喜欢的音乐', trackCount: 3, isLiked: true, isUserCreated: true, creatorUid: 1 },
      { id: 2, name: 'drive', trackCount: 12, isLiked: false, isUserCreated: true, creatorUid: 1 },
      { id: 3, name: '英语磨耳朵', trackCount: 20, isLiked: false, isUserCreated: true, creatorUid: 1 },
    ];
    const songs = [
      // Plain Latin title that regex would classify as 'western', but trackTags says 'inst'
      { id: 1, name: 'Sunset Drift', artist: 'Synth Maker', publishTime: Date.UTC(1965, 5, 1), isLiked: true, fromPlaylists: ['我喜欢的音乐'] },
      { id: 2, name: 'Midnight Walk', artist: 'Beat Maker', publishTime: Date.UTC(2022, 2, 1), isLiked: true, fromPlaylists: ['我喜欢的音乐'] },
      { id: 3, name: 'Hidden Drive Track', artist: 'Driver', publishTime: Date.UTC(2020, 1, 1), fromPlaylists: ['drive'] },
    ];
    const trackTags = {
      tracks: {
        '1': { language: 'inst', genres: ['纯演奏音乐'], bpm: 78, energy: 0.22 },
        '2': { language: 'zh', genres: ['中文说唱'], bpm: 108, energy: 0.72 },
      },
    };

    let capturedPrompt = '';
    const res = await distill.distillDeepTaste({
      user: { uid: 1, nickname: 'Chris' },
      playlists,
      songs,
      trackTags,
      likedOnly: true,
      accountSignals: '近一周嘻哈说唱占比34%，高频单曲 Belden Towers，午后与深夜活跃。',
      callAgy: async (prompt) => {
        capturedPrompt = prompt;
        return JSON.stringify({
          taste: '# 音乐品味档案\n## 核心标签\n测试\n## 审美底色与听歌人格\n测试。',
          routines: '# 作息节律\n测试。',
          moodRules: '# 情绪规则\n测试。',
        });
      },
    });

    // Real language stats read from trackTags instead of title regex
    assert.strictEqual(res.profile.languageDistribution.instrumental.count, 1);
    assert.strictEqual(res.profile.languageDistribution.chinese.count, 1);
    assert.strictEqual(res.profile.languageDistribution.western.count, 0);

    // Pre-1970 era counted accurately
    const pre70 = res.profile.eraDistribution.buckets.find((b) => b.decade === '1970s及以前');
    assert.strictEqual(pre70.count, 1, '1965 track must count in 1970s及以前');

    // likedOnly prompt NEVER claims "（暂无自建场景歌单）", includes factual scene playlist name 'drive', excludes non-music & non-liked track title
    assert.strictEqual(capturedPrompt.includes('（暂无自建场景歌单）'), false);
    assert.ok(capturedPrompt.includes('「drive」'), 'Must mention factual own scene playlist name');
    assert.strictEqual(capturedPrompt.includes('英语磨耳朵'), false, 'Must exclude non-music playlist from scene summary');
    assert.strictEqual(capturedPrompt.includes('Hidden Drive Track'), false, 'likedOnly must still exclude non-liked song titles');
    assert.ok(capturedPrompt.includes('近一周嘻哈说唱占比34%'), 'Must inject optional accountSignals into prompt');
  });

  // CU7: plan-service.js extractRoutineExcerpt matches focus & night on both bullet & heading formats without 600-char truncation
  await test('CU7: plan-service.js extractRoutineExcerpt matches all 5 slots by aliases and hour ranges without truncating night/focus', () => {
    const bulletRoutines = [
      '# 作息节律',
      '- 清晨唤醒（07:30–09:30）：清亮吉他与 City Pop，轻量问候。' + '填充说明'.repeat(40),
      '- 深度专注（09:30–12:30）：器乐摇滚与爵士嘻哈，极简静默。' + '专注细节'.repeat(40),
      '- 午后松弛（13:30–17:00）：独立流行与华语 R&B，温润随性。' + '午后细节'.repeat(40),
      '- 傍晚时分（17:30–19:30）：能量拉高、扎实低频衔接日落。' + '傍晚细节'.repeat(40),
      '- 傍晚小酌放松（19:30–22:30）：微醺迷幻复古合成器。',
      '- 深夜独处与宣泄（22:30–02:00）：情绪纵深拉满，深夜规则不截断标记XYZ。',
    ].join('\n');

    const focusExcerpt = planService.extractRoutineExcerpt(bulletRoutines, schedule.getSlotById('focus'));
    assert.ok(focusExcerpt.includes('深度专注') && focusExcerpt.includes('器乐摇滚'), `focus missed: ${focusExcerpt}`);
    assert.strictEqual(focusExcerpt.includes('深夜独处与宣泄'), false);

    const nightExcerpt = planService.extractRoutineExcerpt(bulletRoutines, schedule.getSlotById('night'));
    assert.ok(nightExcerpt.includes('深夜独处与宣泄') && nightExcerpt.includes('深夜规则不截断标记XYZ'), `night missed or truncated: ${nightExcerpt}`);
    assert.strictEqual(nightExcerpt.includes('清晨唤醒'), false);

    // Also test Markdown H2 section format + pure hour-range-only line (no Chinese keyword)
    const sectionRoutines = [
      '# 作息节律',
      '## 09:30 - 12:30 · 深度工作流',
      '- 能量：低干扰稳定节拍',
      '- 优先来源：器乐与氛围',
      '## 23:00 - 02:30',
      '- 能量：深夜慢拍留白标记ABC',
    ].join('\n');

    const secFocus = planService.extractRoutineExcerpt(sectionRoutines, schedule.getSlotById('focus'));
    assert.ok(secFocus.includes('深度工作流') && secFocus.includes('器乐与氛围'), 'Must return full H2 section body for focus');

    const secNight = planService.extractRoutineExcerpt(sectionRoutines, schedule.getSlotById('night'));
    assert.ok(secNight.includes('23:00 - 02:30') && secNight.includes('深夜慢拍留白标记ABC'), 'Must match night by hour-range overlap even without title keyword');
  });

  console.log(`\nAll ${passed} curation upgrade tests passed!`);
}

run().catch((err) => {
  console.error('\n[FAIL]', err);
  process.exit(1);
});
