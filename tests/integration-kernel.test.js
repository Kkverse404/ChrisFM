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
const broadcast = require('../server/broadcast');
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
  console.log('Running Wave 2 Kernel Integration test suite (IK1-IK10)...');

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
  const origHasApiKey = tts.hasApiKey;
  const origComplete = llmTransport.complete;
  const origIsConfigured = llmTransport.isDirectGatewayConfigured;
  const origGetArtistMusicology = musicology.getArtistMusicology;
  const origChatWithDJ = brain.chatWithDJ;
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

    // =========================================================================
    // IK8: QA Defect #1 — musicology.getArtistMusicology 3-arg arity, 2-arg normalization & 0 network calls
    // =========================================================================
    await test('IK8: getArtistMusicology honors allowNetwork:false & isolated stateApi in 3-arg and 2-arg calls + feature-service call sites', async () => {
      let networkCalls = 0;
      const failFetch = async () => {
        networkCalls += 1;
        throw new Error('NETWORK_MUST_NOT_BE_CALLED');
      };

      // 1. Direct 3-arg call with allowNetwork: false
      const c3 = await musicology.getArtistMusicology('Isolated QA Band', 55501, {
        stateApi: state,
        allowNetwork: false,
        fetchFn: failFetch,
        neteaseApi: { getArtistDetail: async () => { networkCalls += 1; return null; } },
      });
      assert.strictEqual(networkCalls, 0, '3-arg getArtistMusicology with allowNetwork:false must make 0 network calls');
      assert.ok(c3 && c3.artistId === 55501 && c3.mbStatus === 'skipped' && c3.sources.length === 0);

      // 2. Defensive 2-arg normalization: getArtistMusicology(name, optsObj)
      const c2 = await musicology.getArtistMusicology('Isolated QA Band 2', {
        stateApi: state,
        allowNetwork: false,
        fetchFn: failFetch,
        neteaseApi: { getArtistDetail: async () => { networkCalls += 1; return null; } },
      });
      assert.strictEqual(networkCalls, 0, '2-arg defensive getArtistMusicology(name, opts) must honor allowNetwork:false');
      assert.ok(c2 && c2.mbStatus === 'skipped' && c2.sources.length === 0);

      // 3. Verify feature-service album Show Bible & lineage pass 3 args with allowNetwork:false and isolated stateApi
      const capturedArgs = [];
      musicology.getArtistMusicology = async (artistName, artistId, opts) => {
        capturedArgs.push({ artistName, artistId, opts });
        return {
          artist: artistName,
          artistId: artistId || null,
          origin: 'Taipei',
          beginYear: '2011',
          wikiBio: `${artistName} 2011年在台北组建，2016年发行《Jinji Kikko》。`,
          years: ['2011', '2016'],
        };
      };

      try {
        await featureService.startFeature(
          { kind: 'album', id: 8809, query: 'QA Album' },
          {
            stateApi: state,
            allowMusicologyNetwork: false,
            enableShowBible: true,
            runBackground: false,
            netease: {
              getAlbum: async () => ({
                album: { id: 8809, name: 'QA Album', artist: '落日飞车', artistId: 777888, publishTime: Date.UTC(2016, 2, 1) },
                songs: [
                  { id: 88091, name: 'My Jinji', artist: '落日飞车', album: 'QA Album', albumId: 8809 },
                  { id: 88092, name: 'Burgundy Red', artist: '落日飞车', album: 'QA Album', albumId: 8809 },
                ],
              }),
            },
            isPlayableFn: async () => true,
            callModel: async () =>
              JSON.stringify({
                episodeTheme: '测试 Show Bible',
                chapters: [{ index: 0, angle: '开场角度', keyPoints: [], forbiddenRepeats: [] }],
                segmentTitle: '测试开场',
                parts: ['2016年的《QA Album》，先听《My Jinji》。'],
                say: '2016年的《QA Album》，先听《My Jinji》。',
              }),
          }
        );
        featureService.endActive('cleanup');

        assert.ok(capturedArgs.length >= 1, 'Album Show Bible must invoke musicology.getArtistMusicology');
        assert.strictEqual(capturedArgs[0].artistName, '落日飞车');
        assert.strictEqual(capturedArgs[0].artistId, 777888, 'Album feature must pass artistId as 2nd arg');
        assert.strictEqual(capturedArgs[0].opts.allowNetwork, false, 'Album feature must forward allowNetwork:false in 3rd arg');
        assert.strictEqual(capturedArgs[0].opts.stateApi, state, 'Album feature must forward isolated stateApi in 3rd arg');

        // Lineage feature call site + Defect #5b verification: musicology years/titles flow into session.facts
        capturedArgs.length = 0;
        let linModelCalls = 0;
        const linRes = await featureService.startFeature(
          { kind: 'lineage', query: '从 Radiohead 到草东没有派对的脉络' },
          {
            stateApi: state,
            allowMusicologyNetwork: false,
            runBackground: false,
            netease: { searchSongs: async () => [] },
            isPlayableFn: async () => true,
            callModel: async () => {
              linModelCalls += 1;
              return JSON.stringify({
                segmentTitle: '血脉考据',
                parts: ['2011年组建的脉络延伸到2016年的《Jinji Kikko》，先听这一首。'],
                say: '2011年组建的脉络延伸到2016年的《Jinji Kikko》，先听这一首。',
              });
            },
          }
        );
        assert.ok(capturedArgs.length >= 1, 'Lineage feature must call musicology.getArtistMusicology');
        assert.strictEqual(capturedArgs[0].artistId, null, 'Lineage feature must pass null as 2nd arg (artistId)');
        assert.strictEqual(capturedArgs[0].opts.allowNetwork, false, 'Lineage feature must pass allowNetwork:false in 3rd arg');
        assert.strictEqual(capturedArgs[0].opts.stateApi, state, 'Lineage feature must pass isolated stateApi in 3rd arg');
        assert.strictEqual(linModelCalls, 1, 'Verified musicology year/title in lineage narration must pass factGuard with 0 rewrites');
        assert.ok(linRes.dj.say.includes('2011') && linRes.dj.say.includes('Jinji Kikko'), 'factGuard must NOT falsely reject verified musicology facts');
        featureService.endActive('cleanup');
      } finally {
        musicology.getArtistMusicology = origGetArtistMusicology;
      }
    });

    // =========================================================================
    // IK9: QA Defect #5 — Theme waypoint background TTS (+ abort guard) & fast-tier invokeModel in factGuard
    // =========================================================================
    await test('IK9: theme_set synthesizes waypoint TTS in background (guarded by session abort) & factGuard rewrite uses brain.invokeModel fast tier', async () => {
      state.updateSettings({ ttsEnabled: true, talkFrequency: 'normal', pinnedHost: 'hean' });
      const themeSongs = [
        { id: 9301, name: 'WP Peak A', artist: 'Art 1' },
        { id: 9302, name: 'WP Warmup A', artist: 'Art 2' },
        { id: 9303, name: 'WP Glide A', artist: 'Art 3' },
        { id: 9304, name: 'WP Peak B', artist: 'Art 4' },
        { id: 9305, name: 'WP Mid A', artist: 'Art 5' },
        { id: 9306, name: 'WP Warmup B', artist: 'Art 6' },
      ];
      state.setSongs(themeSongs);
      state.saveTrackTags({
        version: 1,
        tracks: {
          9301: { energy: 0.9, bpm: 130, genres: ['electronic'] },
          9302: { energy: 0.25, bpm: 80, genres: ['ambient'] },
          9303: { energy: 0.3, bpm: 85, genres: ['ambient'] },
          9304: { energy: 0.85, bpm: 126, genres: ['electronic'] },
          9305: { energy: 0.55, bpm: 105, genres: ['indie'] },
          9306: { energy: 0.35, bpm: 92, genres: ['indie'] },
        },
      });

      let ttsSynthCalls = 0;
      tts.hasApiKey = () => true;
      tts.synthesizeParts = async (parts) => {
        ttsSynthCalls += 1;
        const list = Array.isArray(parts) ? parts : [parts];
        return list.map((text, idx) => ({
          text,
          ttsUrl: `/api/tts/wp-${ttsSynthCalls}-${idx}.mp3`,
          file: `wp-${ttsSynthCalls}-${idx}.mp3`,
          bytes: 1024,
          voice: 'stub',
        }));
      };

      try {
        const res = await featureService.startFeature(
          { kind: 'theme_set', query: '午夜电子递进专场' },
          {
            stateApi: state,
            netease: { searchSongs: async () => [] },
            isPlayableFn: async () => true,
            runBackground: true,
            callModel: async () =>
              JSON.stringify({
                title: '午夜电子递进',
                arc: '暖场 -> 推高 -> 回落',
                say: '开启三段律动。',
                tracks: themeSongs.map((s) => ({ name: s.name, artist: s.artist })),
              }),
          }
        );

        // Give microtasks/background waypoint synthesis a brief moment to complete
        await new Promise((r) => setTimeout(r, 80));
        assert.ok(res.waypoints.length === 2);
        const wp0 = radioEngine.getBridge(res.waypoints[0].prevTrackId, res.waypoints[0].nextTrackId);
        const wp1 = radioEngine.getBridge(res.waypoints[1].prevTrackId, res.waypoints[1].nextTrackId);
        assert.ok(wp0 && wp0.parts[0].ttsUrl.startsWith('/api/tts/wp-'), 'Waypoint 1 must have synthesized TTS url');
        assert.ok(wp1 && wp1.parts[0].ttsUrl.startsWith('/api/tts/wp-'), 'Waypoint 2 must have synthesized TTS url');
        featureService.endActive('cleanup');

        // Verify abort guard: if session ends while waypoint TTS is still pending, stale waypoint write is ignored
        const pendingResolvers = [];
        tts.synthesizeParts = (parts, _hostId, opts = {}) => {
          const list = Array.isArray(parts) ? parts : [parts];
          // Opening narration (cold_open) resolves immediately; background waypoint TTS (bridge) waits until after abort
          if (opts?.delivery?.segmentType === 'cold_open') {
            return Promise.resolve(list.map((text) => ({ text, ttsUrl: '/api/tts/open.mp3', file: 'open.mp3', bytes: 1024 })));
          }
          return new Promise((resolve) => {
            pendingResolvers.push(() =>
              resolve(list.map((text) => ({ text, ttsUrl: '/api/tts/stale.mp3', file: 'stale.mp3', bytes: 1024 })))
            );
          });
        };

        const res2 = await featureService.startFeature(
          { kind: 'theme_set', query: '测试中断专场' },
          {
            stateApi: state,
            netease: { searchSongs: async () => [] },
            isPlayableFn: async () => true,
            runBackground: true,
            callModel: async () =>
              JSON.stringify({
                title: '中断测试',
                arc: '暖场 -> 推高 -> 回落',
                say: '准备开始。',
                tracks: themeSongs.map((s) => ({ name: s.name, artist: s.artist })),
              }),
          }
        );
        // Immediately end session BEFORE waypoint TTS resolves
        const wpKeyPrev = res2.waypoints[0].prevTrackId;
        const wpKeyNext = res2.waypoints[0].nextTrackId;
        featureService.endActive('preempt');
        for (const release of pendingResolvers) release();
        await new Promise((r) => setTimeout(r, 40));
        assert.strictEqual(radioEngine.getBridge(wpKeyPrev, wpKeyNext), null, 'Aborted feature must NOT write stale waypoint TTS into radioEngine');
      } finally {
        tts.hasApiKey = origHasApiKey;
        tts.synthesizeParts = origSynthesizeParts;
        state.updateSettings({ ttsEnabled: false });
      }

      // Defect #5c: verify sanitizeWithFactGuard rewrite routes via brain.invokeModel -> llmTransport.complete (tier: 'fast', jsonMode: false)
      const gwCalls = [];
      llmTransport.isDirectGatewayConfigured = () => true;
      llmTransport.complete = async (opts) => {
        gwCalls.push({ tier: opts.tier, jsonMode: opts.jsonMode });
        if (gwCalls.length === 1) {
          // Chapter 0 narration with hallucinated year 1977 to trigger sanitizeWithFactGuard rewrite
          return {
            text: JSON.stringify({
              segmentTitle: '测试开场',
              parts: ['1977年发行了《Gateway Test LP》，先听《Track Alpha》。'],
              say: '1977年发行了《Gateway Test LP》，先听《Track Alpha》。',
            }),
          };
        }
        if (gwCalls.length === 2) {
          // Rewrite response from sanitizeWithFactGuard
          return { text: '2021年发行了《Gateway Test LP》，先听《Track Alpha》。' };
        }
        return { text: JSON.stringify({ segmentTitle: '开场引子', text: '这里是 ChrisFM。' }) };
      };
      try {
        const fgRes = await featureService.startFeature(
          { kind: 'album', id: 8815, query: 'Gateway Test LP' },
          {
            stateApi: state,
            allowMusicologyNetwork: false,
            enableShowBible: false,
            runBackground: false,
            netease: {
              getAlbum: async () => ({
                album: { id: 8815, name: 'Gateway Test LP', artist: 'Test Duo', publishTime: Date.UTC(2021, 5, 1) },
                songs: [{ id: 88151, name: 'Track Alpha', artist: 'Test Duo', album: 'Gateway Test LP', albumId: 8815 }],
              }),
            },
            isPlayableFn: async () => true,
          }
        );
        assert.ok(gwCalls.length >= 2, 'Expected chapter narration + factGuard rewrite through direct gateway');
        assert.strictEqual(gwCalls[1].tier, 'fast', 'sanitizeWithFactGuard rewrite must use fast tier');
        assert.strictEqual(gwCalls[1].jsonMode, false, 'sanitizeWithFactGuard rewrite must set jsonMode: false');
        assert.ok(!fgRes.dj.say.includes('1977') && fgRes.dj.say.includes('2021'), 'Hallucinated year must be corrected by rewrite');
        featureService.endActive('cleanup');
      } finally {
        llmTransport.complete = origComplete;
        llmTransport.isDirectGatewayConfigured = origIsConfigured;
      }
    });

    // =========================================================================
    // IK10: QA Defects #3 & #6 — Single L3 airedLines record on /api/chat,
    //       allowLongMix -> buildCandidateSet, public broadcast queue rebalance preserving hotlines,
    //       and public/app.js reportEarlySkipFeedback wiring
    // =========================================================================
    await test('IK10: /api/chat records L3 airedLines once, forwards allowLongMix to buildCandidateSet, & public skip-feedback rebalances non-protected broadcast queue', async () => {
      agentMemory.resetNotebook();
      state.updateSettings({ ttsEnabled: false });

      // 1. Verify /api/chat passes recordToNotebook: false to hostAgent so L3 airedLines records strictly ONCE
      let capturedDeps = null;
      hostAgent.runHostTurn = async (args) => {
        capturedDeps = args.deps;
        // Mirror real hostAgent.runHostTurn check: only records when allowActions && deps.recordToNotebook !== false
        const say = '今晚这首器乐单曲鼓点稳健，窗外灯影轻轻滑过。';
        if (args.allowActions && args.deps.recordToNotebook !== false) {
          agentMemory.recordAiredBroadcast({ text: say, segmentTitle: '单次记录测试', segmentType: 'bridge' });
        }
        return {
          segmentTitle: '单次记录测试',
          segmentType: 'bridge',
          segueStyle: 'cross',
          parts: [say],
          say,
          reply: say,
          action: 'chat',
          tracks: [],
          seriesOptions: [],
          actions: [],
          hostId: 'hean',
          hostName: '何安',
        };
      };
      const chatRes = await httpJson(port, 'POST', '/api/chat', { message: '聊聊今晚的编曲细节' });
      assert.strictEqual(chatRes.status, 200);
      assert.strictEqual(capturedDeps.recordToNotebook, false, '/api/chat must pass recordToNotebook:false to hostAgent');
      assert.strictEqual(
        agentMemory.getNotebook().airedLines.length,
        1,
        '/api/chat must record aired broadcast strictly ONCE into L3 notebook (no duplicate)'
      );
      hostAgent.runHostTurn = origRunHostTurn;

      // 2. Verify allowLongMix forwards through prepareSelectionContext -> candidates.buildCandidateSet on chatWithDJ fallback
      const mixSongs = [
        { id: 9801, name: 'Normal Cut', artist: 'Mix Artist', durationMs: 210000, fromPlaylist: '我喜欢的音乐', fromPlaylists: ['我喜欢的音乐'] },
        { id: 9802, name: 'Epic 20m DJ Set', artist: 'DJ Marathon', durationMs: 20 * 60 * 1000, fromPlaylist: '我喜欢的音乐', fromPlaylists: ['我喜欢的音乐'] },
      ];
      state.setSongs(mixSongs);
      state.setPlaylists([{ id: 1, name: '我喜欢的音乐', isLiked: true, isUserCreated: true, trackCount: 2 }]);

      let seenCandidateTextLong = '';
      let seenCandidateTextNormal = '';
      brain.chatWithDJ = async (args) => {
        if (args.message.includes('长混音')) seenCandidateTextLong = args.candidateText || '';
        else seenCandidateTextNormal = args.candidateText || '';
        return {
          segmentTitle: '选曲回复',
          segmentType: 'bridge',
          segueStyle: 'cross',
          parts: ['好的。'],
          say: '好的。',
          reply: '好的。',
          action: 'chat',
          tracks: [],
          seriesOptions: [],
          actions: [],
        };
      };
      try {
        await httpJson(port, 'POST', '/api/chat', { message: '帮我选几首歌放一下' });
        await httpJson(port, 'POST', '/api/chat', { message: '今晚来一段长混音 DJ set' });
        assert.ok(!seenCandidateTextNormal.includes('Epic 20m DJ Set'), 'Normal chat must exclude >12m long mixes from candidate set');
        assert.ok(seenCandidateTextLong.includes('Epic 20m DJ Set'), 'Long-mix request must forward allowLongMix:true so >12m mix enters candidate set');
      } finally {
        brain.chatWithDJ = origChatWithDJ;
      }

      // 3. Public broadcast mode: /api/radio/skip-feedback reorders non-protected queue tracks while preserving protected hotline/feature slots
      agentMemory.resetNotebook();
      radioEngine.resetShortTermState();
      state.saveTrackTags({
        version: 1,
        tracks: {
          501: { energy: 0.90, genres: ['rock_punk_metal'] },
          502: { energy: 0.87, genres: ['rock_punk_metal'] },
          503: { energy: 0.89, genres: ['rock_punk_metal'] },
          504: { energy: 0.30, genres: ['jazz_soul'] },
          505: { energy: 0.25, genres: ['ambient'] },
        },
      });
      const prevPubMode = process.env.CHRISFM_PUBLIC_MODE;
      const origQueue = broadcast.defaultBroadcast.queue;
      const origBroadcastState = broadcast.defaultBroadcast._broadcastState;
      let broadcastStateCalls = 0;
      process.env.CHRISFM_PUBLIC_MODE = '1';
      broadcast.defaultBroadcast._broadcastState = () => {
        broadcastStateCalls += 1;
      };
      broadcast.defaultBroadcast.queue = [
        { id: 9001, name: 'Protected Hotline', artist: 'Listener Pick', origin: 'hotline', hotlineId: 'hl_1' },
        { id: 503, name: 'Heavy Station Track', artist: 'Loud', origin: 'station' },
        { id: 9002, name: 'Protected Feature Track', artist: 'Band X', origin: 'feature_hotline', featureGroupId: 'fg_1' },
        { id: 504, name: 'Soft Jazz Station', artist: 'Mellow', origin: 'station' },
        { id: 505, name: 'Ambient Station', artist: 'Calm', origin: 'station' },
      ];
      try {
        const s1 = await httpJson(port, 'POST', '/api/radio/skip-feedback', {
          trackId: 501,
          name: 'Heavy Skip 1',
          artist: 'Loud',
          elapsedSec: 10,
        });
        assert.strictEqual(s1.status, 200);
        assert.strictEqual(s1.json.broadcastRebalanced, false);

        const s2 = await httpJson(port, 'POST', '/api/radio/skip-feedback', {
          trackId: 502,
          name: 'Heavy Skip 2',
          artist: 'Loud',
          elapsedSec: 8,
        });
        assert.strictEqual(s2.status, 200);
        assert.strictEqual(s2.json.rebalance.shouldRebalance, true);
        assert.strictEqual(s2.json.broadcastRebalanced, true, 'Public broadcast queue must be rebalanced on 2-skip streak');
        assert.strictEqual(broadcastStateCalls, 1, '_broadcastState() must emit updated queue to live listeners');
        const qAfter = broadcast.defaultBroadcast.queue;
        assert.strictEqual(qAfter[0].id, 9001, 'Protected hotline at index 0 MUST stay pinned in place');
        assert.strictEqual(qAfter[2].id, 9002, 'Protected feature at index 2 MUST stay pinned in place');
        assert.notStrictEqual(qAfter[1].id, 503, 'Heavy station track at index 1 must be demoted behind calmer station tracks');
        assert.strictEqual(qAfter[4].id, 503, 'Demoted heavy station track must move to tail');
      } finally {
        process.env.CHRISFM_PUBLIC_MODE = prevPubMode;
        broadcast.defaultBroadcast.queue = origQueue;
        broadcast.defaultBroadcast._broadcastState = origBroadcastState;
      }

      // 4. Client contract: public/app.js reportEarlySkipFeedback sends currentQueue and applies rebalancedTracks
      const appJsSrc = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
      const fnIdx = appJsSrc.indexOf('function reportEarlySkipFeedback(');
      assert.ok(fnIdx !== -1, 'reportEarlySkipFeedback must exist in public/app.js');
      const fnEndIdx = appJsSrc.indexOf('function applyChatClientActions(', fnIdx);
      const snippet = appJsSrc.slice(fnIdx, fnEndIdx > fnIdx ? fnEndIdx : fnIdx + 4000);
      assert.ok(snippet.includes('currentQueue: upcomingQueue'), 'reportEarlySkipFeedback must send upcoming currentQueue');
      assert.ok(snippet.includes('data.rebalancedTracks'), 'reportEarlySkipFeedback must apply rebalancedTracks to appState.queue');
      assert.ok(snippet.includes('renderQueue()'), 'reportEarlySkipFeedback must re-render queue after silent rebalance');
    });

    // =========================================================================
    // IK11: Batch 1 (#6, #10, #16) — Cloud long mix exclusion + poolCount alignment,
    //       public-mode SSE role isolation, and /api/health synchronous public probe
    // =========================================================================
    await test('IK11: Batch 1 (#6, #10, #16): distillationPool excludes cloud long mix & aligns poolCount, /api/health works synchronously in public mode, and /api/events isolates listeners', async () => {
      const enrich = require('../server/enrich');
      const stations = require('../server/stations');

      // #6a: orderTracksForEnrichment({ distillationPool: true }) excludes cloud long mixes & aligns poolCount with getDistillationPool
      const poolSongs = [
        { id: 8101, name: 'Quiet Pine', artist: 'A1', durationMs: 220000, isLiked: true, fromPlaylist: '我喜欢的音乐', fromPlaylists: ['我喜欢的音乐'] },
        { id: 8102, name: 'Evening Tide', artist: 'A2', durationMs: 210000, isLiked: true, fromPlaylist: '我喜欢的音乐', fromPlaylists: ['我喜欢的音乐'] },
        { id: 8103, name: 'Morning Fog', artist: 'A3', durationMs: 205000, isLiked: true, fromPlaylist: '我喜欢的音乐', fromPlaylists: ['我喜欢的音乐'] },
        { id: 8104, name: 'Slow Train', artist: 'A4', durationMs: 230000, isLiked: true, fromPlaylist: '我喜欢的音乐', fromPlaylists: ['我喜欢的音乐'] },
        { id: 8105, name: 'Harbor Bell', artist: 'A5', durationMs: 240000, isLiked: true, fromPlaylist: '我喜欢的音乐', fromPlaylists: ['我喜欢的音乐'] },
        // Cloud long mix (>15m or cloud mix) inside liked -> must be excluded from both likedCount & poolCount
        { id: 8106, name: '2-Hour Deep Mix Set', artist: 'DJ Cloud', durationMs: 45 * 60 * 1000, isLiked: true, isCloud: true, fromPlaylist: '我喜欢的音乐', fromPlaylists: ['我喜欢的音乐'] },
        // User-created non-liked playlist track -> included in distillationPool
        { id: 8107, name: 'Curated Loft Cut', artist: 'A7', durationMs: 198000, isLiked: false, fromPlaylist: '自建深夜', fromPlaylists: ['自建深夜'] },
      ];
      const poolPlaylists = [
        { id: 1, name: '我喜欢的音乐', isLiked: true, isUserCreated: true, trackCount: 6 },
        { id: 2, name: '自建深夜', isLiked: false, isUserCreated: true, trackCount: 1 },
      ];

      const distRes = stations.getDistillationPool(poolSongs, poolPlaylists);
      const enrichPool = enrich.orderTracksForEnrichment(poolSongs, poolPlaylists, { distillationPool: true });
      assert.strictEqual(
        enrichPool.ordered.some((s) => s.id === 8106),
        false,
        'Cloud long mix must be excluded from distillationPool enrichment'
      );
      assert.strictEqual(
        enrichPool.ordered.some((s) => s.id === 8107),
        true,
        'User-created non-liked playlist track must be included in distillationPool'
      );
      assert.strictEqual(
        enrichPool.poolCount,
        distRes.pool.length,
        'enrich poolCount must strictly equal stations.getDistillationPool().pool.length'
      );
      assert.strictEqual(enrichPool.likedCount, 5, 'likedCount must exclude cloud long mix');
      assert.strictEqual(enrichPool.poolCount, 6, 'poolCount must include 5 liked + 1 curated track');

      // #6b: distillLikedStations saves poolCount matching enrich summaryTotal so restart/wake sees exact match
      const savedTags = { version: 1, tracks: {} };
      for (const s of distRes.pool) {
        savedTags.tracks[String(s.id)] = { energy: 0.45, genres: ['indie'] };
      }
      state.setSongs(poolSongs);
      state.setPlaylists(poolPlaylists);
      state.saveTrackTags(savedTags);
      const distilled = await stations.distillLikedStations({
        songs: poolSongs,
        playlists: poolPlaylists,
        trackTags: savedTags,
        callModel: null,
        stateApi: state,
        emitEvent: null,
      });
      assert.strictEqual(distilled.poolCount, enrichPool.poolCount, 'Saved stations.json must record poolCount === enrichPool.poolCount');
      assert.strictEqual(distilled.likedCount, 5);
      assert.strictEqual(distilled.taggedCount, enrichPool.poolCount);
      assert.strictEqual(distilled.isProvisional, false);

      // #16 & #10 over HTTP in CHRISFM_PUBLIC_MODE=1
      const prevPubMode = process.env.CHRISFM_PUBLIC_MODE;
      process.env.CHRISFM_PUBLIC_MODE = '1';
      try {
        // #16: /api/health returns 200 synchronously without auth in public mode
        const healthRes = await httpJson(port, 'GET', '/api/health', null, {
          'x-forwarded-for': '203.0.113.77',
        });
        assert.strictEqual(healthRes.status, 200, '/api/health must allow public/unauthenticated probes with 200');
        assert.strictEqual(healthRes.headers['cache-control'], 'private, no-store');
        assert.strictEqual(healthRes.json?.ok, true);
        assert.strictEqual(healthRes.json?.pid, process.pid);
        assert.strictEqual(typeof healthRes.json?.uptimeSec, 'number');

        // #10: Public listener SSE stream at /api/events filters admin-only events & strips lat/lon and trackIds
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            req.destroy();
            reject(new Error('SSE listener isolation probe timed out'));
          }, 4000);
          let raw = '';
          let emitted = false;
          const req = http.request(
            {
              hostname: '127.0.0.1',
              port,
              path: '/api/events?clientId=ik11_listener&name=Tester',
              method: 'GET',
              headers: {
                'x-forwarded-for': '203.0.113.78',
              },
            },
            (res) => {
              assert.strictEqual(res.statusCode, 200);
              res.on('data', (chunk) => {
                raw += chunk.toString('utf8');
                if (!emitted && raw.includes('event: live-state')) {
                  emitted = true;
                  radioEngine.emitEvent('blocklist-updated', { trackIds: ['999'] });
                  radioEngine.emitEvent('sleep-timer-updated', { active: true });
                  radioEngine.emitEvent('weather-update', { city: '上海', lat: 31.23, lon: 121.47, temperature: 19 });
                  radioEngine.emitEvent('stations-updated', {
                    stations: [{ id: 's1', name: '夜航', trackIds: [11, 22], trackCount: 2, strength: 0.9 }],
                  });
                }
                if (raw.includes('event: weather-update') && raw.includes('event: stations-updated')) {
                  clearTimeout(timer);
                  req.destroy();
                  try {
                    assert.ok(!raw.includes('event: blocklist-updated'), 'Listener SSE must filter blocklist-updated');
                    assert.ok(!raw.includes('event: sleep-timer-updated'), 'Listener SSE must filter sleep-timer-updated');
                    const wMatch = /event: weather-update\ndata: ([^\n]+)\n/.exec(raw);
                    assert.ok(wMatch);
                    const wJson = JSON.parse(wMatch[1]);
                    assert.strictEqual('lat' in wJson, false, 'Listener SSE weather-update must strip lat');
                    assert.strictEqual('lon' in wJson, false, 'Listener SSE weather-update must strip lon');
                    const sMatch = /event: stations-updated\ndata: ([^\n]+)\n/.exec(raw);
                    assert.ok(sMatch);
                    const sJson = JSON.parse(sMatch[1]);
                    assert.strictEqual('trackIds' in sJson.stations[0], false, 'Listener SSE stations-updated must strip trackIds');
                    assert.strictEqual(sJson.stations[0].trackCount, 2);
                    resolve();
                  } catch (e) {
                    reject(e);
                  }
                }
              });
            }
          );
          req.on('error', (err) => {
            if (err && err.code === 'ECONNRESET') return;
            clearTimeout(timer);
            reject(err);
          });
          req.end();
        });
      } finally {
        process.env.CHRISFM_PUBLIC_MODE = prevPubMode;
        broadcast.defaultBroadcast.listeners.clear();
        broadcast.defaultBroadcast.destroy();
      }
    });

    // =========================================================================
    // IK12: Batch 2 (#22 & #28) — Musicology production allowNetwork & broadcast preload,
    //       playlist exit syncing public broadcast, and disliked track exclusion across paths
    // =========================================================================
    await test('IK12: Batch 2 (#22 & #28): broadcast _preloadAhead preloads musicology cards, playlist exit syncs public broadcast, and NetEase dislikes are excluded across playlist/plan/feature/chat', async () => {
      const planService = require('../server/plan-service');

      // #22a: LiveBroadcastController._preloadAhead invokes musicology.preloadCardsInBackground
      const preloadedCardTracks = [];
      const ctrl = new broadcast.LiveBroadcastController({
        autoStationDj: false,
        state: {
          getSettings: () => ({}),
          getSongs: () => [],
          getPlaylists: () => [],
          recordPlay: () => {},
          appendMessage: () => [],
        },
        radioEngine: {
          emitEvent: () => {},
          setNowPlaying: () => {},
          getAudioCacheModule: () => null,
          isPublicModeIdle: () => false,
          isSleepStopped: () => false,
        },
        musicology: {
          preloadCardsInBackground: async (tracks) => {
            preloadedCardTracks.push(...tracks.map((t) => t.id));
          },
        },
      });
      ctrl.currentTrack = { id: '2201', name: 'Now Card', artist: 'Band A', durationSec: 180 };
      ctrl.queue = [
        { id: '2202', name: 'Next Card 1', artist: 'Band B', durationSec: 180 },
        { id: '2203', name: 'Next Card 2', artist: 'Band C', durationSec: 180 },
      ];
      ctrl._preloadAhead();
      assert.deepStrictEqual(
        preloadedCardTracks,
        ['2201', '2202', '2203'],
        'Broadcast _preloadAhead must trigger musicology.preloadCardsInBackground for current + upcoming 2'
      );
      ctrl.destroy();

      // #22b: feature route enables allowMusicologyNetwork in production (NODE_ENV !== 'test' && CHRISFM_DISABLE_BACKGROUND !== '1')
      const featRouteSrc = fs.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'feature.js'), 'utf8');
      assert.ok(
        /allowMusicologyNetwork[\s\S]{0,120}NODE_ENV\s*!==\s*['"]test['"][\s\S]{0,60}CHRISFM_DISABLE_BACKGROUND\s*!==\s*['"]1['"]/.test(featRouteSrc),
        'server/routes/feature.js must enable allowMusicologyNetwork in production'
      );

      // #28a: Seed NetEase dislikes in account-signals.json & verify exclusion in playlist, plan, feature, chat
      const signalsPath = path.join(tmpDataDir, 'account-signals.json');
      fs.writeFileSync(
        signalsPath,
        JSON.stringify({
          version: 1,
          uid: 1,
          updatedAt: Date.now(),
          fetchedAt: Date.now(),
          allTimeTop: [],
          weekTop: [],
          recentSongs: [],
          stylePreference: [],
          followedArtists: [],
          recentAlbums: [],
          disliked: { trackIds: ['77701'], artistIds: [] },
        })
      );
      const dislikedTrack = {
        id: 77701,
        name: 'Disliked Cut',
        artist: 'Band Disliked',
        album: 'Test LP',
        durationMs: 200000,
        fromPlaylist: '深夜驾驶',
        fromPlaylists: ['深夜驾驶', '我喜欢的音乐'],
      };
      const cleanTrack1 = {
        id: 77702,
        name: 'Clean Cut One',
        artist: 'Band Alpha',
        album: 'Clean LP',
        durationMs: 210000,
        fromPlaylist: '深夜驾驶',
        fromPlaylists: ['深夜驾驶', '我喜欢的音乐'],
      };
      const cleanTrack2 = {
        id: 77703,
        name: 'Clean Cut Two',
        artist: 'Band Beta',
        album: 'Clean LP 2',
        durationMs: 215000,
        fromPlaylist: '深夜驾驶',
        fromPlaylists: ['深夜驾驶', '我喜欢的音乐'],
      };
      state.setSongs([dislikedTrack, cleanTrack1, cleanTrack2]);
      state.setPlaylists([
        { id: 1, name: '我喜欢的音乐', isLiked: true, isUserCreated: true, trackCount: 3 },
        { id: 20, name: '深夜驾驶', isLiked: false, isUserCreated: true, trackCount: 3 },
      ]);

      // Playlist takeover (/api/playlist/play-by-name) excludes disliked 77701
      const prevPubMode = process.env.CHRISFM_PUBLIC_MODE;
      process.env.CHRISFM_PUBLIC_MODE = '1';
      try {
        broadcast.defaultBroadcast._destroyed = false;
        const plStartRes = await httpJson(port, 'POST', '/api/playlist/play-by-name', { query: '深夜驾驶', count: 5 });
        assert.strictEqual(plStartRes.status, 200);
        assert.strictEqual(
          plStartRes.json.tracks.some((t) => String(t.id) === '77701'),
          false,
          'Playlist takeover must exclude NetEase disliked track 77701'
        );
        assert.ok(plStartRes.json.tracks.some((t) => String(t.id) === '77702'));

        // #28b: /api/playlist/exit in public mode syncs broadcast.defaultBroadcast & returns live snapshot
        const plExitRes = await httpJson(port, 'POST', '/api/playlist/exit', { queueIds: [] });
        assert.strictEqual(plExitRes.status, 200);
        assert.strictEqual(plExitRes.json.ok, true);
        assert.ok(plExitRes.json.live && plExitRes.json.live.currentTrack, '/api/playlist/exit in public mode must return synced live snapshot');
        assert.strictEqual(
          String(broadcast.defaultBroadcast.currentTrack?.id || ''),
          String(plExitRes.json.live.currentTrack.id),
          '/api/playlist/exit must sync broadcast.defaultBroadcast'
        );
        assert.notStrictEqual(String(plExitRes.json.live.currentTrack.id), '77701', 'Exit refill must exclude disliked track 77701');
      } finally {
        process.env.CHRISFM_PUBLIC_MODE = prevPubMode;
        broadcast.defaultBroadcast.listeners.clear();
        broadcast.defaultBroadcast.destroy();
      }

      // Plan generation & listenSlot exclude disliked 77701
      const generatedPlan = await planService.generateDay(
        { dayTone: '' },
        {
          stateApi: state,
          callModel: async () => JSON.stringify({ title: '测试时段', vibe: '放松', openingSay: '继续听歌。', tracks: [] }),
          weather: null,
          discoveryPool: [],
          isPlayableFn: async () => true,
          emitEvent: null,
        }
      );
      const allPlanTracks = (generatedPlan.slots || []).flatMap((sl) => sl.tracks || []);
      assert.strictEqual(
        allPlanTracks.some((t) => String(t.id) === '77701'),
        false,
        'planService.generateDay must exclude NetEase disliked track 77701'
      );
      const listenedSlot = await planService.listenSlot(
        'evening',
        {},
        { stateApi: state, isPlayableFn: async () => true }
      );
      assert.strictEqual(
        (listenedSlot.tracks || []).some((t) => String(t.id) === '77701'),
        false,
        'planService.listenSlot must exclude NetEase disliked track 77701'
      );

      // Theme_set feature excludes disliked 77701
      const themeFeat = await featureService.startFeature(
        { kind: 'theme_set', query: '深夜驾驶' },
        {
          stateApi: state,
          isPlayableFn: async () => true,
          runBackground: false,
          callModel: async () =>
            JSON.stringify({
              segmentTitle: '深夜驾驶',
              parts: ['深夜驾驶开启，先听第一首。'],
              say: '深夜驾驶开启，先听第一首。',
            }),
        }
      );
      assert.strictEqual(
        (themeFeat.tracks || []).some((t) => String(t.id) === '77701'),
        false,
        'featureService theme_set must exclude NetEase disliked track 77701'
      );
      featureService.endActive('cleanup');

      // /api/chat excludes disliked 77701 even if returned in ai.tracks
      hostAgent.runHostTurn = async () => ({
        segmentTitle: '选曲测试',
        segmentType: 'bridge',
        segueStyle: 'cross',
        parts: ['为你选出几首歌。'],
        say: '为你选出几首歌。',
        reply: '为你选出几首歌。',
        action: 'play',
        tracks: [dislikedTrack, cleanTrack1],
        seriesOptions: [],
        actions: [],
        hostId: 'hean',
        hostName: '何安',
      });
      try {
        const chatDislikeRes = await httpJson(port, 'POST', '/api/chat', { message: '放几首深夜适合听的歌' });
        assert.strictEqual(chatDislikeRes.status, 200);
        const returnedIds = (chatDislikeRes.json.dj?.tracks || []).map((t) => String(t.id));
        assert.strictEqual(returnedIds.includes('77701'), false, '/api/chat must exclude NetEase disliked track 77701');
      } finally {
        hostAgent.runHostTurn = origRunHostTurn;
      }
    });

    // =========================================================================
    // IK13: Batch 3 (#23, #27, #37, #45, #46) — station_tune companion actions & feature fallback dedup,
    //       stream Cache-Control + 403/404 trial re-check, pinnedHost->djLanguage sync,
    //       /api/music/played featureEnded, and feature/plan opening recordAiredBroadcast
    // =========================================================================
    await test('IK13: Batch 3 (#23, #27, #37, #45, #46): settings/onboarding djLanguage sync, station_tune/feature fallback actions, stream no-store + trial re-check, played featureEnded & recordAiredBroadcast', async () => {
      // 1) #37: /api/settings & /api/onboarding/complete sync djLanguage to pinnedHost.language
      const setRes = await httpJson(port, 'POST', '/api/settings', { pinnedHost: 'tim', djLanguage: 'zh' });
      assert.strictEqual(setRes.status, 200);
      assert.strictEqual(setRes.json.settings.pinnedHost, 'tim');
      assert.strictEqual(setRes.json.settings.djLanguage, 'en', '/api/settings must sync djLanguage to pinnedHost language');

      const onbRes = await httpJson(port, 'POST', '/api/onboarding/complete', {
        pinnedHost: 'hean',
        djLanguage: 'en',
        userCallName: 'Chris',
      });
      assert.strictEqual(onbRes.status, 200);
      assert.strictEqual(onbRes.json.settings.pinnedHost, 'hean');
      assert.strictEqual(onbRes.json.settings.djLanguage, 'zh', '/api/onboarding/complete must sync djLanguage to pinnedHost language');

      // 2) #23: station_tune executes companion actions (sleep timer); feature notFound fallback preserves play_playlist & deduplicates companion actions
      const s1 = { id: '23001', name: 'Companion Cut 1', artist: 'Band C1', album: 'Alb C1', isLiked: true, pop: 80 };
      const s2 = { id: '23002', name: 'Companion Cut 2', artist: 'Band C2', album: 'Alb C2', isLiked: true, pop: 75 };
      const plTrack = { id: '23003', name: 'Night Playlist Cut', artist: 'Band PL', album: 'Alb PL', duration: 200000 };
      state.setPlaylists([
        { id: 1, name: '我喜欢的音乐', isLiked: true, isUserCreated: true },
        { id: 888, name: '夜行歌单', isLiked: false, isUserCreated: true },
      ]);
      state.setSongs([s1, s2]);
      state.saveTrackTags({
        version: 1,
        tracks: {
          '23001': { energy: 0.35, genres: ['indie'], sceneTags: ['深夜'] },
          '23002': { energy: 0.4, genres: ['folk'], sceneTags: ['微醺'] },
        },
      });
      state.updateSettings({ activeStationId: 'now', djLanguage: 'zh', pinnedHost: 'hean', ttsEnabled: false });

      const origRetune = brain.retuneByMood;
      const origGetPlaylistTracksById = netease.getPlaylistTracksById;
      const origGetSongUrl = netease.getSongUrl;
      const origSearchAlbumsIk = netease.searchAlbums;
      const origGetAlbumIk = netease.getAlbum;
      brain.retuneByMood = async () => ({
        segmentTitle: '微醺调频',
        segmentType: 'bridge',
        say: '切进微醺频段。',
        parts: ['切进微醺频段。'],
        tracks: [{ ref: 'L01', reason: '微醺切歌' }],
      });
      netease.getPlaylistTracksById = async (plId) => (Number(plId) === 888 ? [plTrack] : []);
      try {
        const tuneComboRes = await httpJson(port, 'POST', '/api/chat', {
          message: '切到 108.0，30分钟后自动暂停',
        });
        assert.strictEqual(tuneComboRes.status, 200);
        assert.strictEqual(tuneComboRes.json.activeStationId, 'fresh');
        assert.strictEqual(tuneComboRes.json.sleepTimer?.active, true, 'station_tune must execute companion sleep timer');
        assert.ok(
          (tuneComboRes.json.actions || []).some((a) => a.type === 'set_sleep_timer'),
          'station_tune response must include executed companion action'
        );

        // Feature fallback preserving play_playlist and deduplicating pre-executed set_sleep_timer
        netease.searchAlbums = async () => [];
        hostAgent.runHostTurn = async ({ deterministicActions = [] }) => ({
          segmentTitle: '歌单兜底',
          segmentType: 'bridge',
          segueStyle: 'cross',
          parts: ['没找到这张专辑，先帮你切进夜行歌单。'],
          say: '没找到这张专辑，先帮你切进夜行歌单。',
          reply: '没找到这张专辑，先帮你切进夜行歌单。',
          action: 'play',
          tracks: [],
          seriesOptions: [],
          actions: deterministicActions, // simulate LLM echoing deterministic actions -> must be deduplicated!
          hostId: 'hean',
          hostName: '何安',
        });
        const featFallbackRes = await httpJson(port, 'POST', '/api/chat', {
          message: '来一张《MissingNoSuchAlbum999》的黑胶整专，45分钟后自动暂停并播放我的歌单「夜行歌单」',
        });
        assert.strictEqual(featFallbackRes.status, 200);
        const sleepTimerActions = (featFallbackRes.json.actions || []).filter((a) => a.type === 'set_sleep_timer');
        assert.strictEqual(sleepTimerActions.length, 1, 'Pre-executed companion set_sleep_timer must NOT be duplicated on feature fallback');
        assert.strictEqual(sleepTimerActions[0].minutes, 45);
        assert.strictEqual(featFallbackRes.json.sleepTimer?.active, true);
        assert.ok(featFallbackRes.json.sleepTimer?.deadlineTs > Date.now() + 40 * 60 * 1000);
        assert.strictEqual(featFallbackRes.json.playlistSession?.active, true, 'feature fallback must preserve and execute play_playlist');
        assert.ok(
          (featFallbackRes.json.actions || []).some((a) => a.type === 'play_playlist'),
          'feature fallback must include executed play_playlist action'
        );
      } finally {
        brain.retuneByMood = origRetune;
        netease.getPlaylistTracksById = origGetPlaylistTracksById;
        hostAgent.runHostTurn = origRunHostTurn;
        netease.searchAlbums = origSearchAlbumsIk;
      }

      // 3) #27: /api/music/stream/:id sets Cache-Control: private, no-store in public mode & re-checks isTrialOrUnavailable on 403/404 retry
      const upstreamServer = http.createServer((req, res) => {
        if (req.url === '/expired.mp3') {
          res.writeHead(403);
          return res.end('Forbidden');
        }
        if (req.url === '/fresh.mp3') {
          res.writeHead(200, { 'Content-Type': 'audio/mpeg' });
          return res.end(Buffer.from('ID3_MOCK_AUDIO'));
        }
        res.writeHead(404);
        res.end('Not found');
      });
      await new Promise((resolve) => upstreamServer.listen(0, '127.0.0.1', resolve));
      const upPort = upstreamServer.address().port;
      const prevPub = process.env.CHRISFM_PUBLIC_MODE;
      process.env.CHRISFM_PUBLIC_MODE = '1';
      try {
        let trialMode = false;
        netease.getSongUrl = async (_id, forceRefresh = false) => {
          if (!forceRefresh) {
            return { url: `http://127.0.0.1:${upPort}/expired.mp3`, freeTrialInfo: null, fee: 0 };
          }
          return trialMode
            ? { url: `http://127.0.0.1:${upPort}/fresh.mp3`, freeTrialInfo: { start: 0, end: 30 }, fee: 1 }
            : { url: `http://127.0.0.1:${upPort}/fresh.mp3`, freeTrialInfo: null, fee: 0 };
        };

        const streamOk = await httpJson(port, 'GET', '/api/music/stream/23001');
        assert.strictEqual(streamOk.status, 200, '403 retry to fresh non-trial URL must succeed with 200');
        assert.strictEqual(
          streamOk.headers['cache-control'],
          'private, max-age=1800',
          'Public stream must allow private browser Range caching (private, max-age=1800)'
        );
        assert.strictEqual(
          streamOk.headers['cdn-cache-control'],
          'no-store',
          'Public stream must forbid shared CDN caching via CDN-Cache-Control: no-store'
        );
        assert.strictEqual(
          streamOk.headers['cloudflare-cdn-cache-control'],
          'no-store',
          'Public stream must forbid Cloudflare edge caching via Cloudflare-CDN-Cache-Control: no-store'
        );

        trialMode = true;
        const streamTrial = await httpJson(port, 'GET', '/api/music/stream/23001');
        assert.strictEqual(streamTrial.status, 404, '403 retry returning freeTrialInfo must be rejected as 404 trial');
      } finally {
        process.env.CHRISFM_PUBLIC_MODE = prevPub;
        netease.getSongUrl = origGetSongUrl;
        await new Promise((resolve) => upstreamServer.close(resolve));
      }

      // 4) #46 & #45: /api/feature/start & /api/plan/slots/:id/listen recordAiredBroadcast, and /api/music/played returns featureEnded on completion
      netease.searchAlbums = async () => [{ id: 5511, name: 'Completed Vinyl' }];
      netease.getAlbum = async () => ({
        album: { id: 5511, name: 'Completed Vinyl', artist: { name: 'Vinyl Band' }, publishTime: Date.UTC(2020, 0, 1) },
        songs: [
          { id: 55111, name: 'Side A', artist: 'Vinyl Band', album: 'Completed Vinyl' },
          { id: 55112, name: 'Side B', artist: 'Vinyl Band', album: 'Completed Vinyl' },
        ],
      });
      const origChatWithDjIk = brain.chatWithDJ;
      const origCallAgyIk = brain.callAgy;
      brain.callAgy = async () =>
        JSON.stringify({
          segmentTitle: '黑胶整专',
          parts: ['这一段带你顺着《Completed Vinyl》听完。'],
          say: '这一段带你顺着《Completed Vinyl》听完。',
        });
      brain.chatWithDJ = async () => ({
        segmentTitle: '黑胶整专',
        parts: ['这一段开启黑胶整专。'],
        say: '这一段开启黑胶整专。',
      });
      try {
        agentMemory.resetNotebook();
        const featStartRes = await httpJson(port, 'POST', '/api/feature/start', {
          kind: 'album',
          query: 'Completed Vinyl',
          allowMusicologyNetwork: false,
        });
        assert.strictEqual(featStartRes.status, 200);
        assert.ok(featStartRes.json.feature?.id);
        assert.ok(agentMemory.getNotebook().airedLines.length >= 1, '/api/feature/start must call agentMemory.recordAiredBroadcast');

        // #45: Playing Chapter 0 keeps feature active; advancing to final chapter via /api/music/played triggers lazy closing
        const played1 = await httpJson(port, 'POST', '/api/music/played', featStartRes.json.tracks[0]);
        assert.strictEqual(played1.status, 200);
        assert.ok(played1.json.feature, 'Feature remains active while playing Chapter 0 track');
        assert.strictEqual(played1.json.featureEnded, undefined);

        const playedCh1 = await httpJson(port, 'POST', '/api/music/played', featStartRes.json.tracks[1]);
        assert.strictEqual(playedCh1.status, 200);
        assert.ok(playedCh1.json.feature, 'Feature remains active while playing Chapter 1 track');

        for (let i = 0; i < 60; i++) {
          if (featureService.getActiveSnapshot()?.status === 'closing') break;
          await new Promise((r) => setTimeout(r, 25));
        }
        assert.strictEqual(featureService.getActiveSnapshot()?.status, 'closing', 'Feature should reach closing status');

        const played2 = await httpJson(port, 'POST', '/api/music/played', {
          id: '23001',
          name: 'Companion Cut 1',
          artist: 'Band C1',
        });
        assert.strictEqual(played2.status, 200);
        assert.strictEqual(played2.json.feature, null, 'Feature must finish when transitioning back to daily track after closing');
        assert.strictEqual(played2.json.featureEnded?.ended, true, '/api/music/played must return featureEnded on completion');
        assert.strictEqual(played2.json.featureEnded?.kind, 'album');
        assert.strictEqual(played2.json.featureEnded?.reason, 'completed');

        // #46: /api/plan/slots/:id/listen records opening broadcast to agentMemory.airedLines
        agentMemory.resetNotebook();
        const planService = require('../server/plan-service');
        state.setPlan({
          version: 2,
          date: (() => {
            const d = new Date();
            return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
          })(),
          djLanguage: 'zh',
          slots: [
            {
              id: 'morning',
              title: '晨光序曲',
              hostId: 'hean',
              status: 'ready',
              openingSay: '早安，欢迎接入晨光序曲。',
              tracks: [{ id: '23001', name: 'Companion Cut 1', artist: 'Band C1' }],
            },
          ],
        });
        const listenRes = await httpJson(port, 'POST', '/api/plan/slots/morning/listen', { queueIds: [] });
        assert.strictEqual(listenRes.status, 200);
        assert.ok(
          agentMemory.getNotebook().airedLines.length >= 1,
          '/api/plan/slots/:id/listen must call agentMemory.recordAiredBroadcast'
        );

        // Gate 2 (#23): router.route('切回此刻，15分钟后定时关闭') routes to station_tune + set_sleep_timer(15)
        const routed15 = router.route('切回此刻，15分钟后定时关闭', { stations: [] });
        assert.strictEqual(routed15.action, 'station_tune');
        assert.strictEqual(routed15.stationId, 'now');
        assert.ok(
          Array.isArray(routed15.actions) &&
            routed15.actions.some((a) => a.type === 'set_sleep_timer' && a.minutes === 15),
          'router.route("切回此刻，15分钟后定时关闭") must carry companion set_sleep_timer(minutes: 15)'
        );

        // Gate 2 (#45): POST /api/music/played populates featureEnded.artist accurately for completed album_vinyl
        netease.searchAlbums = async () => [{ id: 5522, name: 'Vinyl Artist Test' }];
        netease.getAlbum = async () => ({
          album: { id: 5522, name: 'Vinyl Artist Test', artist: 'Real Vinyl Artist', publishTime: Date.UTC(2022, 0, 1) },
          songs: [{ id: 55221, name: 'Only Cut', artist: 'Real Vinyl Artist', album: 'Vinyl Artist Test' }],
        });
        const vinylStart = await httpJson(port, 'POST', '/api/feature/start', {
          kind: 'album_vinyl',
          query: 'Vinyl Artist Test',
          allowMusicologyNetwork: false,
        });
        assert.strictEqual(vinylStart.status, 200);
        assert.strictEqual(vinylStart.json.feature?.artist, 'Real Vinyl Artist');
        for (let i = 0; i < 60; i++) {
          if (featureService.getActiveSnapshot()?.status === 'closing') break;
          await new Promise((r) => setTimeout(r, 25));
        }
        const vinylEnded = await httpJson(port, 'POST', '/api/music/played', {
          id: '23001',
          name: 'Companion Cut 1',
          artist: 'Band C1',
        });
        assert.strictEqual(vinylEnded.status, 200);
        assert.strictEqual(vinylEnded.json.featureEnded?.ended, true);
        assert.strictEqual(vinylEnded.json.featureEnded?.kind, 'album_vinyl');
        assert.strictEqual(
          vinylEnded.json.featureEnded?.artist,
          'Real Vinyl Artist',
          'POST /api/music/played featureEnded must populate artist for album_vinyl'
        );
      } finally {
        brain.callAgy = origCallAgyIk;
        brain.chatWithDJ = origChatWithDjIk;
        netease.searchAlbums = origSearchAlbumsIk;
        netease.getAlbum = origGetAlbumIk;
      }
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
    tts.hasApiKey = origHasApiKey;
    llmTransport.complete = origComplete;
    llmTransport.isDirectGatewayConfigured = origIsConfigured;
    musicology.getArtistMusicology = origGetArtistMusicology;
    brain.chatWithDJ = origChatWithDJ;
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
