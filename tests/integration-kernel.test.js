const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

// Isolate ALL state writes strictly into a temp dir BEFORE loading any server module
const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrisfm-ik-'));
process.env.CHRISFM_DATA_DIR = tmpDataDir;
process.env.NODE_ENV = 'test';
process.env.CHRISFM_DISABLE_BACKGROUND = '1';
process.env.CHRISFM_PUBLIC_MODE = '0';

const state = require('../server/state');
const brain = require('../server/brain');
const router = require('../server/router');
const tts = require('../server/tts');
const hosts = require('../server/hosts');
const netease = require('../server/netease');
const radioEngine = require('../server/radio-engine');
const featureService = require('../server/feature-service');
const musicology = require('../server/musicology');
const accountSignals = require('../server/account-signals');
const agentMemory = require('../server/agent-memory');
const hostAgent = require('../server/host-agent');
const llmTransport = require('../server/llm-transport');
const audioCache = require('../server/audio-cache');
const { app, startServer, getBlocklistSafe, resetRuntimeLimitsForTests } = require('../server/index');

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  [FAIL] ${name}`);
    console.error(err);
  }
}

function httpJson(port, method, reqPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers,
        },
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk.toString('utf8');
        });
        res.on('end', () => {
          let json = null;
          try {
            json = data ? JSON.parse(data) : null;
          } catch {
            json = { raw: data };
          }
          resolve({ status: res.statusCode, headers: res.headers, json });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function run() {
  console.log('Running Wave 2 Kernel Integration test suite (IK1-IK7)...');

  const server = startServer(0, '127.0.0.1');
  await new Promise((resolve) => {
    if (server.listening) return resolve();
    server.once('listening', resolve);
  });
  const port = server.address().port;

  // Save originals so we restore cleanly
  const origSyncUserLibrary = netease.syncUserLibrary;
  const origGetSongLyric = netease.getSongLyric;
  const origGetAlbum = netease.getAlbum;
  const origSearchAlbums = netease.searchAlbums;
  const origSearchSongs = netease.searchSongs;
  const origRunHostTurn = hostAgent.runHostTurn;
  const origSynthesizeParts = tts.synthesizeParts;
  const origSynthesize = tts.synthesize;
  const origComplete = llmTransport.complete;
  const origIsConfigured = llmTransport.isDirectGatewayConfigured;
  const origPreloadTracks = audioCache.preloadTracks;
  const origPreloadTrack = audioCache.preloadTrack;
  const origIsTrackPlayable = audioCache.isTrackPlayable;
  audioCache.preloadTracks = () => {};
  audioCache.preloadTrack = async () => null;
  audioCache.isTrackPlayable = async () => true;

  try {
    // =========================================================================
    // IK1: P0 fix — POST /api/library/sync preserves finalized LLM station names
    // =========================================================================
    await test('IK1: POST /api/library/sync preserves finalized LLM station names instead of overwriting via callModel:null', async () => {
      const songs = [
        { id: 1001, name: 'Track One', artist: 'Artist A', fromPlaylist: '我喜欢的音乐', fromPlaylists: ['我喜欢的音乐'] },
        { id: 1002, name: 'Track Two', artist: 'Artist B', fromPlaylist: '我喜欢的音乐', fromPlaylists: ['我喜欢的音乐'] },
        { id: 1003, name: 'Track Three', artist: 'Artist C', fromPlaylist: '我喜欢的音乐', fromPlaylists: ['我喜欢的音乐'] },
        { id: 1004, name: 'Track Four', artist: 'Artist D', fromPlaylist: '我喜欢的音乐', fromPlaylists: ['我喜欢的音乐'] },
        { id: 1005, name: 'Track Five', artist: 'Artist E', fromPlaylist: '我喜欢的音乐', fromPlaylists: ['我喜欢的音乐'] },
      ];
      const playlists = [{ id: 9001, name: '我喜欢的音乐', isLiked: true, isUserCreated: true, trackCount: 5 }];
      state.setSongs(songs);
      state.setPlaylists(playlists);
      state.setUser({ userId: 42, nickname: 'Chris' });
      state.saveTrackTags({
        version: 1,
        tracks: Object.fromEntries(songs.map((s) => [String(s.id), { genres: ['indie_rock'], energy: 0.55, bpm: 108 }])),
      });

      const finalizedStations = {
        version: 1,
        isProvisional: false,
        sourceKind: 'liked_plus_own_playlists',
        likedCount: 5,
        taggedCount: 5,
        distilledAt: Date.now(),
        stations: [
          { id: 'now', freq: '88.5', name: '此刻', kind: 'dynamic', trackIds: [] },
          { id: 's1', freq: '90.3', name: '微醺', kind: 'personal', trackIds: ['1001'] },
          { id: 's2', freq: '94.7', name: '霓虹', kind: 'personal', trackIds: ['1002'] },
          { id: 's3', freq: '98.1', name: '胶片', kind: 'personal', trackIds: ['1003'] },
          { id: 's4', freq: '101.9', name: '疾驰', kind: 'personal', trackIds: ['1004'] },
          { id: 's5', freq: '105.5', name: '轰鸣', kind: 'personal', trackIds: ['1005'] },
          { id: 'fresh', freq: '108.0', name: '新声', kind: 'discovery', trackIds: [] },
        ],
      };
      state.saveStations(finalizedStations);

      netease.syncUserLibrary = async () => ({
        user: { userId: 42, nickname: 'Chris' },
        playlists: 1,
        songs: 5,
      });

      const res = await httpJson(port, 'POST', '/api/library/sync', {});
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.json.stationsPreserved, true);
      const personalNames = res.json.stations.filter((s) => s.kind === 'personal').map((s) => s.name);
      assert.deepStrictEqual(personalNames, ['微醺', '霓虹', '胶片', '疾驰', '轰鸣']);

      const persisted = state.getStations();
      assert.strictEqual(persisted.isProvisional, false);
      assert.deepStrictEqual(
        persisted.stations.filter((s) => s.kind === 'personal').map((s) => s.name),
        ['微醺', '霓虹', '胶片', '疾驰', '轰鸣']
      );

      // Even if a new untagged song arrives during sync, finalized names MUST NOT be clobbered by callModel:null
      state.setSongs([
        ...songs,
        { id: 1006, name: 'Fresh Liked Cut', artist: 'Artist F', fromPlaylist: '我喜欢的音乐', fromPlaylists: ['我喜欢的音乐'] },
      ]);
      const res2 = await httpJson(port, 'POST', '/api/library/sync', {});
      assert.strictEqual(res2.status, 200);
      assert.strictEqual(res2.json.stationsPreserved, true);
      assert.deepStrictEqual(
        state.getStations().stations.filter((s) => s.kind === 'personal').map((s) => s.name),
        ['微醺', '霓虹', '胶片', '疾驰', '轰鸣']
      );
    });

    // =========================================================================
    // IK2: formatTrackTagCompact, sampleThemeRelevantLibrary & llm-transport routing
    // =========================================================================
    await test('IK2: formatTrackTagCompact & sampleThemeRelevantLibrary read real bpm/sceneTags/artistBrief/simiArtists and brain routes direct gateway tiers', async () => {
      const compact = brain.formatTrackTagCompact({
        genres: ['city_pop', 'jazz_soul'],
        bpm: 104,
        energy: 0.44,
        sceneTags: ['深夜', '微醺', '窗边'],
        simiArtists: ['落日飞车', '橘子海'],
        artistBrief: '台北浪漫迷幻复古流行乐队，合成器与萨克斯极具画面感。',
      });
      assert.ok(compact.includes('BPM:104'), `Expected BPM in "${compact}"`);
      assert.ok(compact.includes('能量:0.44'), `Expected energy in "${compact}"`);
      assert.ok(compact.includes('场景:深夜/微醺/窗边'), `Expected sceneTags in "${compact}"`);
      assert.ok(compact.includes('关联艺人:落日飞车/橘子海'), `Expected simiArtists in "${compact}"`);
      assert.ok(compact.includes('艺人速写:台北浪漫迷幻复古流行'), `Expected artistBrief in "${compact}"`);

      // sampleThemeRelevantLibrary prioritizes tracks matching real sceneTags + bpm/energy
      const pool = Array.from({ length: 70 }, (_, i) => ({
        id: 2000 + i,
        name: `Song ${i}`,
        artist: `Band ${i}`,
        album: 'Album',
      }));
      const tags = {};
      for (const s of pool) {
        tags[String(s.id)] = {
          genres: ['mandopop'],
          bpm: 72,
          energy: 0.25,
          sceneTags: ['助眠'],
        };
      }
      // Mark 3 specific tracks with real sceneTags + high BPM/energy for workout/party theme
      tags['2065'] = { genres: ['hiphop_rap'], bpm: 128, energy: 0.88, sceneTags: ['夜店派对', '蹦迪'] };
      tags['2066'] = { genres: ['electronic_dance'], bpm: 130, energy: 0.91, sceneTags: ['派对', '开趴'] };
      tags['2067'] = { genres: ['hiphop_rap'], bpm: 124, energy: 0.84, sceneTags: ['蹦迪', '微醺'] };
      state.saveTrackTags({ version: 1, tracks: tags });

      const sampled = featureService.sampleThemeRelevantLibrary(pool, '周末夜店派对蹦迪高能专场', state, 20);
      const topIds = sampled.slice(0, 10).map((s) => s.id);
      assert.ok(topIds.includes(2065) && topIds.includes(2066) && topIds.includes(2067), `Expected high-energy sceneTag tracks in top 10, got ${topIds.join(',')}`);

      // Verify brain.invokeModel routes through llm-transport when callModel === brain.callAgy & gateway configured
      const capturedTiers = [];
      llmTransport.isDirectGatewayConfigured = () => true;
      llmTransport.complete = async (opts) => {
        capturedTiers.push(opts.tier);
        return {
          text: JSON.stringify({
            segmentTitle: '直连测试',
            segmentType: 'track_story',
            parts: ['吉他音色温暖克制。'],
            say: '吉他音色温暖克制。',
            reply: '吉他音色温暖克制。',
            action: 'chat',
            tracks: [],
            seriesOptions: [],
            actions: [],
          }),
        };
      };
      await brain.generateEvergreenTrackLiner({
        track: { id: 2065, name: 'Test Cut', artist: 'Test Artist' },
        host: hosts.HOSTS.hean,
        musicologyCard: { artist: 'Test Artist', summary: '休斯顿迷幻放克三人组。' },
      });
      await brain.chatWithDJ({
        message: '聊聊这首歌的混响质感',
        mode: 'speech-only',
        host: hosts.HOSTS.hean,
        episodicContext: '昨晚偏爱慢拍器乐',
        notebookContext: '本场避免重复雨景意象',
      });
      assert.deepStrictEqual(capturedTiers, ['fast', 'strong'], 'Evergreen liner must use fast tier and chatWithDJ must use strong tier');

      // Test-injected callModel mock bypasses direct gateway cleanly
      let mockCalled = 0;
      const linerFromMock = await brain.generateEvergreenTrackLiner({
        track: { id: 2065, name: 'Test Cut', artist: 'Test Artist' },
        host: hosts.HOSTS.hean,
        musicologyCard: { artist: 'Test Artist', neteaseStory: '早期在地下排练房录制的磁带质地。' },
        callModel: async (prompt) => {
          mockCalled += 1;
          assert.ok(prompt.includes('地下排练房'), 'musicologyCard must be injected into liner prompt');
          return JSON.stringify({ segmentTitle: '磁带质地', parts: ['听听磁带味十足的鼓组。'], say: '听听磁带味十足的鼓组。' });
        },
      });
      assert.strictEqual(mockCalled, 1);
      assert.ok(linerFromMock.say.includes('磁带味'));

      llmTransport.complete = origComplete;
      llmTransport.isDirectGatewayConfigured = origIsConfigured;
    });

    // =========================================================================
    // IK3: Two-Stage Show Bible + Theme Set Sequencer Curve & 2 Mid-Set Waypoints
    // =========================================================================
    await test('IK3: Two-Stage Show Bible injects exclusive chapter beats & theme_set sequences arc with 2 waypoints', async () => {
      state.updateSettings({ ttsEnabled: false });
      const albumDetail = {
        album: {
          id: 8801,
          name: 'Midnight Vinyl',
          artist: 'Velvet Echo',
          publishTime: Date.UTC(2021, 4, 1),
          company: 'Subtle Records',
          description: '在老木屋用模拟磁带同期录制完成的八轨唱片。',
        },
        songs: [
          { id: 88101, name: 'Track One', artist: 'Velvet Echo', album: 'Midnight Vinyl', albumId: 8801 },
          { id: 88102, name: 'Track Two', artist: 'Velvet Echo', album: 'Midnight Vinyl', albumId: 8801 },
          { id: 88103, name: 'Track Three', artist: 'Velvet Echo', album: 'Midnight Vinyl', albumId: 8801 },
        ],
      };

      const promptsSeen = [];
      let callCount = 0;
      const featRes = await featureService.startFeature(
        { kind: 'album', id: 8801, query: 'Midnight Vinyl' },
        {
          stateApi: state,
          netease: { getAlbum: async () => albumDetail },
          isPlayableFn: async () => true,
          runBackground: false,
          enableShowBible: true,
          callModel: async (prompt) => {
            callCount += 1;
            promptsSeen.push(prompt);
            if (callCount === 1) {
              // Stage 1: Show Bible planner call
              return JSON.stringify({
                episodeTheme: '从模拟磁带空间走进 Velvet Echo 的夜间声音建筑',
                chapters: [
                  {
                    index: 0,
                    angle: '老木屋同期录音与磁带底噪质感',
                    keyPoints: ['模拟磁带饱和度', '首曲开篇定调'],
                    forbiddenRepeats: ['不要提前剧透终章的弦乐收尾'],
                  },
                  {
                    index: 1,
                    angle: '律动展开与中段贝斯线条',
                    keyPoints: ['鼓组留白'],
                    forbiddenRepeats: ['不要再重复老木屋录音背景'],
                  },
                ],
                closingNote: '以唱针抬起的余温收束整张专辑',
              });
            }
            if (callCount === 2) {
              // Stage 2: Chapter 0 narration
              return JSON.stringify({
                segmentTitle: '磁带开篇',
                parts: ['2021年这张《Midnight Vinyl》，从《Track One》的磁带质感听起。'],
                say: '2021年这张《Midnight Vinyl》，从《Track One》的磁带质感听起。',
              });
            }
            // Stage 3: dynamic feature_open stinger
            return JSON.stringify({
              segmentTitle: '特辑开场引子',
              text: '这里是 ChrisFM，这一段留给一场完整的专辑精听。',
            });
          },
        }
      );

      assert.ok(callCount >= 2, 'Show Bible + Chapter 0 must run before opening completes');
      assert.ok(featRes.showBible && featRes.showBible.episodeTheme.includes('模拟磁带'));
      assert.ok(promptsSeen[0].includes('Show Bible'), 'Stage 1 prompt must be the Show Bible planner');
      assert.ok(promptsSeen[1].includes('老木屋同期录音与磁带底噪质感'), 'Chapter 0 narration prompt must receive Show Bible exclusive angle');
      assert.ok(promptsSeen[1].includes('不要提前剧透终章的弦乐收尾'), 'Chapter 0 narration prompt must receive Show Bible forbiddenRepeats');
      featureService.endActive('cleanup');

      // Theme Set: numerical warmup -> peak -> glide curve + 2 mid-set waypoints
      const themeSongs = [
        { id: 9101, name: 'Peak A', artist: 'Art 1' },
        { id: 9102, name: 'Warmup A', artist: 'Art 2' },
        { id: 9103, name: 'Glide A', artist: 'Art 3' },
        { id: 9104, name: 'Peak B', artist: 'Art 4' },
        { id: 9105, name: 'Mid A', artist: 'Art 5' },
        { id: 9106, name: 'Warmup B', artist: 'Art 6' },
      ];
      state.setSongs(themeSongs);
      state.saveTrackTags({
        version: 1,
        tracks: {
          9101: { energy: 0.92, bpm: 132, genres: ['electronic'] },
          9102: { energy: 0.22, bpm: 78, genres: ['ambient'] },
          9103: { energy: 0.28, bpm: 84, genres: ['ambient'] },
          9104: { energy: 0.88, bpm: 128, genres: ['electronic'] },
          9105: { energy: 0.56, bpm: 105, genres: ['indie'] },
          9106: { energy: 0.34, bpm: 90, genres: ['indie'] },
        },
      });
      const themeStart = await featureService.startFeature(
        { kind: 'theme_set', query: '周五夜色律动专场' },
        {
          stateApi: state,
          netease: { searchSongs: async () => [] },
          isPlayableFn: async () => true,
          runBackground: false,
          callModel: async () =>
            JSON.stringify({
              title: '夜色律动专场',
              arc: '暖场 -> 推高 -> 回落',
              say: '铺开今晚的三段式律动。',
              tracks: themeSongs.map((s) => ({ name: s.name, artist: s.artist })),
            }),
        }
      );
      assert.strictEqual(themeStart.tracks.length, 6);
      assert.strictEqual(themeStart.waypoints.length, 2, 'Theme set must schedule 2 mid-set waypoints');
      assert.strictEqual(themeStart.waypoints[0].id, 'warmup_to_peak');
      assert.strictEqual(themeStart.waypoints[1].id, 'peak_to_glide');
      const wp1Bridge = radioEngine.getBridge(
        themeStart.waypoints[0].prevTrackId,
        themeStart.waypoints[0].nextTrackId
      );
      assert.ok(wp1Bridge && wp1Bridge.kind === 'theme_waypoint', 'Waypoint 1 bridge must be stored in radioEngine');
      // Verify peak middle tracks have higher average energy than opening/closing
      const tagsMap = state.getTrackTags().tracks;
      const energies = themeStart.tracks.map((t) => tagsMap[String(t.id)].energy);
      const midAvg = (energies[2] + energies[3]) / 2;
      const edgeAvg = (energies[0] + energies[5]) / 2;
      assert.ok(midAvg > edgeAvg, `Expected sequenced peak middle (${midAvg.toFixed(2)}) > edges (${edgeAvg.toFixed(2)})`);
      featureService.endActive('cleanup');
    });

    // =========================================================================
    // IK4: 3 New Personal Feature Formats (time_machine, lineage, album_vinyl) + router.js routes
    // =========================================================================
    await test('IK4: router.js routes time_machine / lineage / allowLongMix and startFeature runs time_machine, lineage & album_vinyl', async () => {
      // Router checks
      const rTm = router.route('帮我开启红心时光机回顾我的红心');
      assert.strictEqual(rTm.action, 'feature');
      assert.strictEqual(rTm.kind, 'time_machine');

      const rLin1 = router.route('来一期从 Radiohead 到草东没有派对的脉络');
      assert.strictEqual(rLin1.action, 'feature');
      assert.strictEqual(rLin1.kind, 'lineage');

      const rLin2 = router.route('做一期音乐血脉对照特辑');
      assert.strictEqual(rLin2.action, 'feature');
      assert.strictEqual(rLin2.kind, 'lineage');

      const rMix = router.route('今晚给我放点长混音 DJ set');
      assert.strictEqual(rMix.allowLongMix, true, 'Long mix request must set allowLongMix: true');

      const rVinyl = router.route('来一场黑胶整专精听');
      assert.strictEqual(rVinyl.action, 'feature');
      assert.strictEqual(rVinyl.kind, 'album_vinyl');

      // Seed library + account signals + track-tags for time_machine, lineage, album_vinyl
      const likedTracks = Array.from({ length: 12 }, (_, i) => ({
        id: 7100 + i,
        name: `Liked Cut ${i + 1}`,
        artist: i < 4 ? 'Radiohead' : i < 8 ? '落日飞车' : '草东没有派对',
        album: `Album ${i + 1}`,
        fromPlaylist: '我喜欢的音乐',
        fromPlaylists: ['我喜欢的音乐'],
      }));
      state.setSongs(likedTracks);
      state.setPlaylists([{ id: 1, name: '我喜欢的音乐', isLiked: true, isUserCreated: true, trackCount: 12 }]);
      state.setUser({ userId: 42, nickname: 'Chris' });
      state.saveTrackTags({
        version: 1,
        tracks: {
          7100: { genres: ['art_rock'], simiArtists: ['草东没有派对', '落日飞车'] },
          7104: { genres: ['city_pop'], simiArtists: ['橘子海', '落日飞车'] },
          7108: { genres: ['indie_rock'], simiArtists: ['Radiohead'] },
        },
      });
      state.writeJsonAtomic(path.join(state.DATA_DIR, 'account-signals.json'), {
        version: 1,
        uid: 42,
        updatedAt: Date.now(),
        fetchedAt: Date.now(),
        allTimeTop: [{ score: 100, song: likedTracks[5] }, { score: 90, song: likedTracks[6] }],
        weekTop: [],
        recentSongs: [],
        stylePreference: [],
        followedArtists: [],
        recentAlbums: [{ id: 9955, name: 'Recent Vinyl LP', artist: '落日飞车' }],
        disliked: { trackIds: ['999999'], artistIds: [] },
        endpointStatus: {},
      });

      // 1. time_machine (4 chronological chapters spanning earliest -> middle -> Top 100 -> newest)
      const tmRes = await featureService.startFeature(
        { kind: 'time_machine', query: '红心时光机' },
        {
          stateApi: state,
          isPlayableFn: async () => true,
          runBackground: false,
          callModel: async () =>
            JSON.stringify({
              segmentTitle: '红心原点',
              parts: ['打开红心时光机，先回到最早收藏的那首歌。'],
              say: '打开红心时光机，先回到最早收藏的那首歌。',
            }),
        }
      );
      assert.strictEqual(tmRes.feature.kind, 'time_machine');
      assert.strictEqual(tmRes.feature.chapters.length, 4, 'time_machine should build 4 chronological chapters');
      assert.strictEqual(tmRes.feature.chapters[0].trackIds[0], 7111, 'Ch 0 must start from earliest liked track (reversed newest-first)');
      featureService.endActive('cleanup');

      // 2. lineage (connects Radiohead -> 落日飞车 (simiArtists) -> 草东没有派对)
      const linRes = await featureService.startFeature(
        { kind: 'lineage', query: '从 Radiohead 到草东没有派对的脉络' },
        {
          stateApi: state,
          netease: { searchSongs: async () => [] },
          isPlayableFn: async () => true,
          runBackground: false,
          callModel: async () =>
            JSON.stringify({
              segmentTitle: '血脉起点',
              parts: ['从 Radiohead 的吉他张力出发，顺着脉络听下去。'],
              say: '从 Radiohead 的吉他张力出发，顺着脉络听下去。',
            }),
        }
      );
      assert.strictEqual(linRes.feature.kind, 'lineage');
      assert.ok(linRes.feature.chapters.length >= 2, `Expected >=2 lineage chapters, got ${linRes.feature.chapters.length}`);
      assert.ok(linRes.tracks.some((t) => t.artist === 'Radiohead'));
      assert.ok(linRes.tracks.some((t) => t.artist === '草东没有派对'));
      featureService.endActive('cleanup');

      // 3. album_vinyl with no album query -> resolves from accountSignals.recentAlbums!
      let fetchedAlbumId = null;
      const vinylRes = await featureService.startFeature(
        { kind: 'album_vinyl', query: '' },
        {
          stateApi: state,
          netease: {
            getAlbum: async (id) => {
              fetchedAlbumId = id;
              return {
                album: { id: 9955, name: 'Recent Vinyl LP', artist: '落日飞车', publishTime: Date.UTC(2020, 9, 1) },
                songs: [
                  { id: 99551, name: 'Side A1', artist: '落日飞车', album: 'Recent Vinyl LP', albumId: 9955 },
                  { id: 99552, name: 'Side A2', artist: '落日飞车', album: 'Recent Vinyl LP', albumId: 9955 },
                ],
              };
            },
          },
          isPlayableFn: async () => true,
          runBackground: false,
          callModel: async () =>
            JSON.stringify({
              segmentTitle: '黑胶落针',
              parts: ['2020年的《Recent Vinyl LP》，从《Side A1》慢慢放起。'],
              say: '2020年的《Recent Vinyl LP》，从《Side A1》慢慢放起。',
            }),
        }
      );
      assert.strictEqual(fetchedAlbumId, 9955, 'album_vinyl with empty query must pick recentAlbums[0]');
      assert.strictEqual(vinylRes.feature.kind, 'album_vinyl');
      assert.strictEqual(vinylRes.tracks[0].id, 99551);
      featureService.endActive('cleanup');
    });

    // =========================================================================
    // IK5: Micro-Set Format Clock & Doubao 2.0 dynamic prosody delivery passing
    // =========================================================================
    await test('IK5: radio-engine Micro-Set Format Clock silences intra-set seams, speaks at set boundaries & passes delivery to TTS', async () => {
      const qTracks = [
        { id: 501, name: 'Calm 1', artist: 'A1' },
        { id: 502, name: 'Calm 2', artist: 'A2' },
        { id: 503, name: 'Calm 3', artist: 'A3' },
        { id: 504, name: 'Upbeat 4', artist: 'A4' },
      ];
      const tagsMap = {
        501: { energy: 0.32, genres: ['ambient'] },
        502: { energy: 0.36, genres: ['ambient'] },
        503: { energy: 0.40, genres: ['ambient'] },
        504: { energy: 0.85, genres: ['electronic'] },
      };
      const seams = radioEngine.planMicroSetClock(qTracks, { trackTagsMap: tagsMap });
      assert.strictEqual(seams.length, 3);
      assert.strictEqual(seams[0].role, 'intra_set', 'Track 1->2 cohesive pair should flow intra-set');
      assert.strictEqual(seams[1].role, 'intra_set', 'Track 2->3 same genre & low ΔE extends cohesive micro-set to 3');
      assert.strictEqual(seams[2].role, 'set_boundary', 'Sharp energy jump to Track 4 must open a set_boundary');

      const intraStrat = radioEngine.decideTransitionStrategy({
        prevTrack: qTracks[0],
        nextTrack: qTracks[1],
        microSetRole: 'intra_set',
        pacing: { consecutiveSilentTracks: 0, consecutiveSpokenTracks: 1 },
        settings: { autoDj: true, talkFrequency: 'normal' },
      });
      assert.strictEqual(intraStrat.mode, 'silence');
      assert.strictEqual(intraStrat.reason, 'micro_set_intra');

      // Verify TTS receives delivery object with trackEnergy, segmentType, slotId
      state.saveTrackTags({ version: 1, tracks: tagsMap });
      const capturedDeliveries = [];
      tts.synthesizeParts = async (parts, _hostId, opts = {}) => {
        capturedDeliveries.push(opts.delivery || null);
        const list = Array.isArray(parts) ? parts : [parts];
        return list.map((text) => ({ text, ttsUrl: '/api/tts/test.mp3', file: 'test.mp3', bytes: 2048, voice: 'stub' }));
      };
      radioEngine.clearBridges();
      radioEngine.resetModularPacingForTests();
      await radioEngine.generateAndStoreSingleBridge({
        prevTrack: qTracks[2],
        nextTrack: qTracks[3],
        settings: { djLanguage: 'zh', pinnedHost: 'hean', ttsEnabled: true, talkFrequency: 'normal', autoDj: true },
        pacing: { consecutiveSilentTracks: 1, consecutiveSpokenTracks: 0 },
        modularStreak: 4, // force live_bridge path
        callModel: async () =>
          JSON.stringify({
            segmentType: 'bridge',
            segueStyle: 'cross',
            segmentTitle: '节奏切入',
            parts: ['把能量轻轻往上提一格。'],
            say: '把能量轻轻往上提一格。',
          }),
      });
      assert.ok(capturedDeliveries.length >= 1 && capturedDeliveries[0], 'tts.synthesizeParts must receive delivery metadata');
      assert.strictEqual(capturedDeliveries[0].trackEnergy, 0.85);
      assert.strictEqual(capturedDeliveries[0].segmentType, 'bridge');
      assert.ok(capturedDeliveries[0].slotId);
      tts.synthesizeParts = origSynthesizeParts;
    });

    // =========================================================================
    // IK6: host-agent wired in POST /api/chat + public read-only boundary + POST /api/favorites -> L3 notebook
    // =========================================================================
    await test('IK6: POST /api/chat invokes hostAgent.runHostTurn, blocks public listeners with 403, and POST /api/favorites records to L3 notebook', async () => {
      agentMemory.resetNotebook();
      state.updateSettings({ ttsEnabled: false });

      let hostTurnCalledWith = null;
      hostAgent.runHostTurn = async (args) => {
        hostTurnCalledWith = args;
        return {
          segmentTitle: '智能体点播',
          segmentType: 'bridge',
          segueStyle: 'intro',
          parts: ['顺着你的点播，切进这首《Liked Cut 1》。'],
          say: '顺着你的点播，切进这首《Liked Cut 1》。',
          reply: '顺着你的点播，切进这首《Liked Cut 1》。',
          action: 'play',
          tracks: [{ id: 7100, name: 'Liked Cut 1', artist: 'Radiohead', album: 'Album 1' }],
          seriesOptions: [],
          actions: [],
          hostId: 'hean',
          hostName: '何安',
        };
      };

      const chatRes = await httpJson(port, 'POST', '/api/chat', {
        message: '今晚想听点迷幻吉他摇滚，最好带长混音',
      });
      assert.strictEqual(chatRes.status, 200);
      assert.ok(hostTurnCalledWith, 'POST /api/chat must invoke hostAgent.runHostTurn for interactive music turns');
      assert.strictEqual(hostTurnCalledWith.allowActions, true);
      assert.strictEqual(hostTurnCalledWith.deps.allowLongMix, true, 'router allowLongMix flag must reach hostAgent');
      assert.strictEqual(chatRes.json.dj.tracks[0].id, 7100);
      assert.ok(
        agentMemory.getNotebook().airedLines.some((l) => l.text.includes('Liked Cut 1')),
        'Aired chat broadcast must be recorded into L3 Live Show Notebook'
      );

      // Public mode read-only security boundary: public listener gets 403 USE_HOTLINE on /api/chat
      process.env.CHRISFM_PUBLIC_MODE = '1';
      process.env.CHRISFM_ADMIN_IPS = '10.0.0.99';
      process.env.CHRISFM_TRUSTED_PROXIES = '127.0.0.1';
      process.env.CHRISFM_PROXY_SECRET = 'ik-test-proxy-secret';
      try {
        const pubRes = await httpJson(
          port,
          'POST',
          '/api/chat',
          { message: '永久拉黑 Radiohead' },
          {
            'X-Forwarded-For': '203.0.113.55',
            'X-ChrisFM-Proxy-Secret': 'ik-test-proxy-secret',
          }
        );
        assert.strictEqual(pubRes.status, 403, 'Public listener MUST be blocked from /api/chat');
        assert.strictEqual(pubRes.json.code, 'USE_HOTLINE');
      } finally {
        process.env.CHRISFM_PUBLIC_MODE = '0';
        delete process.env.CHRISFM_ADMIN_IPS;
        delete process.env.CHRISFM_TRUSTED_PROXIES;
        delete process.env.CHRISFM_PROXY_SECRET;
      }

      // POST /api/favorites records newly favorited track into L3 notebook
      const favRes = await httpJson(port, 'POST', '/api/favorites', {
        favorites: [{ id: 7100, name: 'Liked Cut 1', artist: 'Radiohead', album: 'Album 1' }],
      });
      assert.strictEqual(favRes.status, 200);
      const nb = agentMemory.getNotebook();
      assert.ok(
        nb.recentFavorites.some((f) => String(f.trackId) === '7100'),
        'POST /api/favorites must record new favorite signal into L3 notebook'
      );

      hostAgent.runHostTurn = origRunHostTurn;
    });

    // =========================================================================
    // IK7: Reactive 2-skip rebalance + firstVocalSec on /api/radio/bridges + disliked blocklist merge
    // =========================================================================
    await test('IK7: /api/radio/skip-feedback triggers 2-skip rebalance, /api/radio/bridges attaches firstVocalSec & disliked IDs merge into blocklist', async () => {
      // 1. Disliked track IDs from account-signals.json merged into effective blocklist
      const effBl = getBlocklistSafe();
      assert.ok(effBl.trackIds.includes('999999'), 'accountSignals disliked trackIds must merge into effective blocklist');

      // 2. Reactive 2-skip self-correction on /api/radio/skip-feedback
      agentMemory.resetNotebook();
      radioEngine.resetShortTermState();
      state.updateSettings({ talkFrequency: 'normal' });
      state.saveTrackTags({
        version: 1,
        tracks: {
          301: { energy: 0.88, genres: ['rock_punk_metal'] },
          302: { energy: 0.85, genres: ['rock_punk_metal'] },
          303: { energy: 0.86, genres: ['rock_punk_metal'] },
          304: { energy: 0.35, genres: ['jazz_soul'] },
        },
      });
      const upcomingQueue = [
        { id: 303, name: 'Still Heavy', artist: 'Loud Band' },
        { id: 304, name: 'Soft Jazz', artist: 'Mellow Quartet' },
      ];

      const skip1 = await httpJson(port, 'POST', '/api/radio/skip-feedback', {
        trackId: 301,
        name: 'Heavy 1',
        artist: 'Band H1',
        elapsedSec: 12,
        currentQueue: upcomingQueue,
      });
      assert.strictEqual(skip1.status, 200);
      assert.strictEqual(skip1.json.rebalance.shouldRebalance, false);

      const skip2 = await httpJson(port, 'POST', '/api/radio/skip-feedback', {
        trackId: 302,
        name: 'Heavy 2',
        artist: 'Band H2',
        elapsedSec: 9,
        currentQueue: upcomingQueue,
      });
      assert.strictEqual(skip2.status, 200);
      assert.strictEqual(skip2.json.rebalance.shouldRebalance, true, '2 consecutive <25s similar skips must trigger rebalance');
      assert.strictEqual(skip2.json.rebalance.targetDirection, 'lower_energy');
      assert.ok(Array.isArray(skip2.json.rebalancedTracks) && skip2.json.rebalancedTracks[0].id === 304, 'Rebalanced queue must promote lower-energy non-avoided track first');

      // 3. POST /api/radio/bridges enriches ready bridges with firstVocalSec from cached LRC parse
      resetRuntimeLimitsForTests();
      radioEngine.clearBridges();
      radioEngine.storeBridge('401->402', {
        key: '401->402',
        prevId: 401,
        nextId: 402,
        hostId: 'hean',
        hostName: '何安',
        segmentType: 'bridge',
        segmentTitle: '测试串场',
        segueStyle: 'intro',
        parts: [{ text: '接下来听这首歌。', ttsUrl: '' }],
        say: '接下来听这首歌。',
        createdAt: Date.now(),
      });
      netease.getSongLyric = async (id) => {
        if (String(id) === '402') {
          return {
            id: 402,
            instrumental: false,
            hasTranslation: false,
            lines: [
              { t: 18.4, text: 'First sung line after 18.4s intro' },
              { t: 24.0, text: 'Second line' },
            ],
          };
        }
        return { id, instrumental: true, hasTranslation: false, lines: [] };
      };

      const brRes = await httpJson(port, 'POST', '/api/radio/bridges', {
        tracks: [
          { id: 401, name: 'Prev Song', artist: 'A' },
          { id: 402, name: 'Long Intro Song', artist: 'B' },
        ],
        startIndex: 0,
      });
      assert.strictEqual(brRes.status, 200);
      assert.ok(brRes.json.ready['401->402'], 'Bridge 401->402 must be returned');
      assert.strictEqual(brRes.json.ready['401->402'].firstVocalSec, 18.4, 'Bridge must carry firstVocalSec from parsed LRC');
      assert.strictEqual(brRes.json.ready['401->402'].nextInstrumental, false);
    });
  } finally {
    // Restore all patched functions & shutdown test server cleanly
    netease.syncUserLibrary = origSyncUserLibrary;
    netease.getSongLyric = origGetSongLyric;
    netease.getAlbum = origGetAlbum;
    netease.searchAlbums = origSearchAlbums;
    netease.searchSongs = origSearchSongs;
    hostAgent.runHostTurn = origRunHostTurn;
    tts.synthesizeParts = origSynthesizeParts;
    tts.synthesize = origSynthesize;
    llmTransport.complete = origComplete;
    llmTransport.isDirectGatewayConfigured = origIsConfigured;
    audioCache.preloadTracks = origPreloadTracks;
    audioCache.preloadTrack = origPreloadTrack;
    audioCache.isTrackPlayable = origIsTrackPlayable;
    featureService.endActive('cleanup');
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  }

  console.log(`\nWave 2 Kernel Integration results: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
