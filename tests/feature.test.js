const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const vm = require('vm');
const express = require('express');

const ROOT = path.join(__dirname, '..');

async function run() {
  let passed = 0;
  async function test(name, fn) {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  }

  console.log('Running feature, artist-bio, theme_set & persistent cache test suite (F1-F16)...');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrisfm-feat-'));
  const prevDataEnv = process.env.CHRISFM_DATA_DIR;
  const prevBgEnv = process.env.CHRISFM_DISABLE_BACKGROUND;

  const modsToReset = [
    'server/state.js',
    'server/tts.js',
    'server/voice-assets.js',
    'server/audio-cache.js',
    'server/radio-engine.js',
    'server/feature-service.js',
    'server/routes/feature.js',
    'server/artist-bio.js',
    'server/router.js',
    'server/brain.js',
  ].map((rel) => require.resolve(path.join(ROOT, rel)));

  let voiceAssets = null;
  let audioCache = null;
  let origPreloadTracks = null;
  let radioEngine = null;
  let hadOrigGetOrCreateStinger = false;
  let origGetOrCreateStinger = undefined;

  try {
    process.env.CHRISFM_DATA_DIR = tmpDir;
    process.env.CHRISFM_DISABLE_BACKGROUND = '1';
    for (const id of modsToReset) delete require.cache[id];

    const state = require(path.join(ROOT, 'server', 'state.js'));
    const tts = require(path.join(ROOT, 'server', 'tts.js'));
    voiceAssets = require(path.join(ROOT, 'server', 'voice-assets.js'));
    audioCache = require(path.join(ROOT, 'server', 'audio-cache.js'));
    origPreloadTracks = audioCache.preloadTracks;
    audioCache.preloadTracks = () => {};
    radioEngine = require(path.join(ROOT, 'server', 'radio-engine.js'));
    hadOrigGetOrCreateStinger = Object.prototype.hasOwnProperty.call(radioEngine, 'getOrCreateStinger');
    origGetOrCreateStinger = radioEngine.getOrCreateStinger;
    // Keep offline chapter tests deterministic when radioEngine.getOrCreateStinger is present (F13 overrides with explicit spy)
    radioEngine.getOrCreateStinger = async () => null;
    const featureService = require(path.join(ROOT, 'server', 'feature-service.js'));
    const { createFeatureRouter } = require(path.join(ROOT, 'server', 'routes', 'feature.js'));
    const artistBio = require(path.join(ROOT, 'server', 'artist-bio.js'));
    const router = require(path.join(ROOT, 'server', 'router.js'));
    const brain = require(path.join(ROOT, 'server', 'brain.js'));
    const memory = require(path.join(ROOT, 'server', 'memory.js'));
    const hosts = require(path.join(ROOT, 'server', 'hosts.js'));

    // F1: buildAlbumChapters preserves original order & puts strictly 1 track in Chapter 1; startFeature filters unplayable
    await test('F1: buildAlbumChapters keeps track order, puts strictly 1 track in Chapter 1 & album startFeature filters unplayable', async () => {
      const albumTracks = Array.from({ length: 12 }, (_, i) => ({
        id: 100 + i,
        name: `Track ${i + 1}`,
        artist: 'Test Artist',
        album: 'Test Album',
      }));
      const chapters = featureService.buildAlbumChapters(albumTracks);
      assert.ok(chapters.length >= 2 && chapters.length <= 6);
      assert.strictEqual(chapters[0].tracks.length, 1, 'Chapter 1 must have strictly 1 track for fast start');
      assert.strictEqual(chapters[0].tracks[0].id, 100);
      const flatIds = chapters.flatMap((c) => c.tracks.map((t) => t.id));
      assert.strictEqual(flatIds.length, 11, 'must cap album feature at 11 tracks');
      for (let i = 1; i < flatIds.length; i++) {
        assert.ok(flatIds[i] > flatIds[i - 1], 'track order must remain strictly chronological');
      }

      // Verify startFeature({ kind: 'album' }) skips unplayable tracks 101 & 104 while preserving order
      state.updateSettings({ ttsEnabled: false });
      const res = await featureService.startFeature(
        { kind: 'album', id: 777, query: 'Test Album' },
        {
          netease: {
            getAlbum: async () => ({
              album: { id: 777, name: 'Test Album', artist: 'Test Artist', publishTime: Date.UTC(2020, 0, 1) },
              songs: albumTracks,
            }),
          },
          isPlayableFn: async (t) => t.id !== 101 && t.id !== 104,
          runBackground: false,
          callModel: async () =>
            JSON.stringify({
              segmentTitle: 'Test Album · 序章',
              parts: ['2020年的《Test Album》，从第一首《Track 1》开始。'],
            }),
        }
      );
      const resIds = res.tracks.map((t) => t.id);
      assert.strictEqual(resIds.includes(101), false, 'unplayable id 101 must be skipped');
      assert.strictEqual(resIds.includes(104), false, 'unplayable id 104 must be skipped');
      assert.strictEqual(resIds[0], 100);
      featureService.endActive('cleanup');
    });

    // F2: buildArtistChapters groups albums chronologically into 4-5 eras, picking era-appropriate tracks
    await test('F2: buildArtistChapters splits albums into 4-5 chronological eras with matching era tracks', async () => {
      const albums = [2008, 2010, 2013, 2016, 2019, 2022, 2024].map((yr, idx) => ({
        id: 500 + idx,
        name: `Album ${yr}`,
        publishTime: Date.UTC(yr, 5, 1),
      }));
      const topSongs = albums.map((al, idx) => ({
        id: 900 + idx,
        name: `Hit ${al.name}`,
        artist: 'Era Band',
        album: al.name,
        albumId: al.id,
        pop: 80 + idx,
      }));
      const chapters = await featureService.buildArtistChapters({
        albums,
        topSongs,
        isPlayableFn: async () => true,
        getAlbumFn: async () => ({ songs: [] }),
      });
      assert.ok(chapters.length >= 4 && chapters.length <= 5, `Expected 4-5 eras, got ${chapters.length}`);
      let prevAlbumId = -1;
      for (const ch of chapters) {
        assert.strictEqual(ch.tracks.length, 1);
        assert.ok(ch.tracks[0].albumId > prevAlbumId, 'eras must advance strictly chronologically');
        prevAlbumId = ch.tracks[0].albumId;
      }
    });

    // F3: factGuard catches fabricated years & fabricated 《titles》, sanitize strips offending sentences
    await test('F3: factGuard catches hallucinated 4-digit years and 《titles》', async () => {
      const facts = {
        years: [2016, 2020],
        titles: ['真实专辑', '真实单曲'],
      };
      const badText = '这张2016年的《真实专辑》非常动人。其实他们1998年还发过《编造歌曲》。现在先听《真实单曲》。';
      const check = featureService.factGuard(badText, facts);
      assert.strictEqual(check.ok, false);
      assert.ok(check.violations.some((v) => v.type === 'year' && v.value === '1998'), 'must flag fabricated year 1998');
      assert.ok(check.violations.some((v) => v.type === 'title' && v.value === '编造歌曲'), 'must flag fabricated title 《编造歌曲》');

      const sanitized = await featureService.sanitizeWithFactGuard(badText, facts);
      assert.strictEqual(sanitized.passed, true);
      assert.ok(!sanitized.text.includes('1998') && !sanitized.text.includes('编造歌曲'));
      assert.ok(sanitized.text.includes('真实单曲'));

      const goodCheck = featureService.factGuard('2016年发行的《真实专辑》里，这首《真实单曲》很耐听。', facts);
      assert.strictEqual(goodCheck.ok, true);
    });

    // F4 & F6: Intra-chapter silent bridges + abort guard prevents background write after exit
    await test('F4 & F6: stores intra-chapter silent bridges and blocks background writes after feature exit', async () => {
      const mockAlbum = {
        album: {
          id: 888,
          name: '测试专辑',
          artist: '测试艺人',
          publishTime: Date.UTC(2020, 1, 1),
          company: '独立厂牌',
          description: '测试专辑企划',
        },
        songs: [
          { id: 8001, name: 'Ch1-1', artist: '测试艺人', album: '测试专辑', albumId: 888 },
          { id: 8002, name: 'Ch2-1', artist: '测试艺人', album: '测试专辑', albumId: 888 },
          { id: 8003, name: 'Ch2-2', artist: '测试艺人', album: '测试专辑', albumId: 888 },
          { id: 8004, name: 'Ch3-1', artist: '测试艺人', album: '测试专辑', albumId: 888 },
        ],
      };

      let resolveSlowBg;
      const slowBgPromise = new Promise((r) => {
        resolveSlowBg = r;
      });
      let modelCalls = 0;

      state.updateSettings({ ttsEnabled: false });
      state.setSongs(mockAlbum.songs);

      const started = await featureService.startFeature(
        { kind: 'album', id: 888, query: '测试专辑' },
        {
          netease: {
            searchAlbums: async () => [mockAlbum.album],
            getAlbum: async () => mockAlbum,
          },
          isPlayableFn: async () => true,
          runBackground: true,
          callModel: async () => {
            modelCalls++;
            if (modelCalls === 1) {
              return JSON.stringify({
                segmentTitle: '测试专辑 · 开篇',
                parts: ['2020年这张《测试专辑》，我们先从《Ch1-1》听起。'],
              });
            }
            await slowBgPromise;
            return JSON.stringify({
              segmentTitle: '后续章节',
              parts: ['2020年接着听《Ch2-1》。'],
            });
          },
        }
      );

      assert.ok(started.feature && started.feature.id);
      // F6: Chapter 2 has [8002, 8003] -> intra-chapter silent bridge 8002->8003 must exist!
      const intraBridge = radioEngine.getBridge(8002, 8003);
      assert.ok(intraBridge && intraBridge.segmentType === 'silence', 'intra-chapter pair 8002->8003 must have silent bridge');

      // F4: Exit immediately while background narration is still pending
      const ended = featureService.endActive('exited');
      assert.strictEqual(ended.ended, true);
      assert.strictEqual(radioEngine.getBridge(8002, 8003), null, 'exiting feature must purge its bridges');

      // Release the slow background call and verify it does NOT write 8001->8002 into bridge cache
      resolveSlowBg();
      await new Promise((r) => setTimeout(r, 40));
      assert.strictEqual(radioEngine.getBridge(8001, 8002), null, 'aborted background task must never write stale bridge');
    });

    // F5: endActive preemption cleanly clears active feature state
    await test('F5: preemption ends active feature cleanly and returns ended=true', async () => {
      const started = await featureService.startFeature(
        { kind: 'theme_set', query: '深夜写代码氛围纯音乐专场' },
        {
          netease: { searchSongs: async () => [] },
          isPlayableFn: async () => true,
          runBackground: false,
          callModel: async () =>
            JSON.stringify({
              title: '深夜写代码专场',
              arc: '暖场 -> 专注 -> 收尾',
              say: '今夜先铺开一组沉静的氛围电子。',
              tracks: [
                { id: 8001, name: 'Ch1-1', artist: '测试艺人' },
                { id: 8002, name: 'Ch2-1', artist: '测试艺人' },
              ],
            }),
        }
      );
      assert.ok(started.feature && featureService.isFeatureActive());
      const preempted = featureService.endActive('preempted');
      assert.strictEqual(preempted.ended, true);
      assert.strictEqual(featureService.isFeatureActive(), false);
      assert.strictEqual(featureService.getThemeAnchor(), null);
    });

    // F7: router intent matching (album, artist, theme_set, feature_exit, suggestSeries, normal music chat)
    await test('F7: router classifies album/artist/theme_set/feature_exit/suggestSeries while keeping normal music chat intact', () => {
      const rAlbum = router.route('放一张《万能青年旅店》专辑细讲幕后');
      assert.strictEqual(rAlbum.action, 'feature');
      assert.strictEqual(rAlbum.kind, 'album');

      const rArtist = router.route('来一期王菲的艺人特辑');
      assert.strictEqual(rArtist.action, 'feature');
      assert.strictEqual(rArtist.kind, 'artist');

      const rTheme = router.route('今晚和朋友喝酒，规划一系列微醺夜店风长歌单');
      assert.strictEqual(rTheme.action, 'feature');
      assert.strictEqual(rTheme.kind, 'theme_set');

      const rExit = router.route('换回日常频道');
      assert.strictEqual(rExit.action, 'feature_exit');

      const rVague = router.route('不知道听什么，推荐几个系列吧');
      assert.strictEqual(rVague.suggestSeries, true);

      const rNormal = router.route('来点深夜爵士');
      assert.strictEqual(rNormal.mode, 'music');
      assert.notStrictEqual(rNormal.action, 'feature');
      assert.ok(!rNormal.suggestSeries, '"来点深夜爵士" must stay normal music chat');

      // Natural colloquial classifiers (个/场/套/放/播/裸特辑) + compound verbs + bilingual alias artist matching
      const sampleSongs = [
        { id: 901, name: 'Cut 1', artist: '鱼条 Fish Stick' },
        { id: 902, name: 'Cut 2', artist: '橘子海 (Orange Ocean)' },
        { id: 903, name: 'Cut 3', artist: 'SoulFa 灵魂沙发' },
        { id: 904, name: 'Cut 4', artist: 'Fish Stick 鱼条' },
      ];
      for (const [phrase, expectedQuery] of [
        ['来个鱼条特辑', '鱼条'],
        ['放鱼条特辑', '鱼条'],
        ['播个鱼条特辑', '鱼条'],
        ['播放鱼条特辑', '鱼条'],
        ['播放鱼条专场', '鱼条'],
        ['来做一期周杰伦特辑', '周杰伦'],
        ['来听一期周杰伦特辑', '周杰伦'],
        ['播放一期周杰伦特辑', '周杰伦'],
        ['鱼条特辑', '鱼条'],
        ['来场鱼条专场', '鱼条'],
        ['橘子海专场', '橘子海'],
        ['放一个灵魂沙发专场', '灵魂沙发'],
        ['来个 Fish Stick 专场', 'Fish Stick'],
      ]) {
        const rr = router.route(phrase, { songs: sampleSongs });
        assert.strictEqual(rr.action, 'feature', `"${phrase}" must route to feature`);
        assert.strictEqual(rr.kind, 'artist', `"${phrase}" must route to artist feature (got ${rr.kind})`);
        assert.strictEqual(rr.query, expectedQuery, `"${phrase}" must extract query "${expectedQuery}" (got "${rr.query}")`);
      }
      for (const negPhrase of ['不要放特辑', '不要放鱼条特辑', '我不想听鱼条特辑', '今天不要放鱼条专场']) {
        assert.strictEqual(router.route(negPhrase, { songs: sampleSongs }).action, 'dj', `Negated "${negPhrase}" must NOT start feature`);
      }
      assert.strictEqual(router.route('帮我挑个专场', { songs: sampleSongs }).suggestSeries, true, '"帮我挑个专场" must stay suggestSeries');
      assert.strictEqual(router.route('器乐慢拍专场', { songs: sampleSongs }).kind, 'theme_set', 'Mood/genre 专场 must stay theme_set');
      assert.strictEqual(
        router.route('我现在和朋友一起喝酒 给我来一期夜店hiphop加欧美的特辑', { songs: sampleSongs }).kind,
        'theme_set',
        'Multi-genre drinking特辑 must stay theme_set'
      );
    });

    // F8: artist-bio preload limit <=2/day, specialArtist priority, homonym filter, 30d cache, 5s timeout degradation
    await test('F8: artist-bio enforces <=2/day preload, special priority, music-context filter, 30d cache & timeout fallback', async () => {
      const wikiCalls = [];
      const mockFetch = async (url) => {
        wikiCalls.push(url);
        const u = String(url);
        if (u.includes('list=search')) {
          if (u.includes(encodeURIComponent('苹果'))) {
            return {
              ok: true,
              json: async () => ({ query: { search: [{ title: '苹果' }] } }),
            };
          }
          const m = /srsearch=([^&]+)/.exec(u);
          const q = m ? decodeURIComponent(m[1]).trim() : 'Unknown';
          return {
            ok: true,
            json: async () => ({ query: { search: [{ title: q }] } }),
          };
        }
        if (u.includes(encodeURIComponent('苹果'))) {
          return {
            ok: true,
            json: async () => ({
              query: {
                pages: {
                  '1': { title: '苹果', extract: '苹果是一种常见水果，广泛种植于温带地区，富含维生素与膳食纤维。' },
                },
              },
            }),
          };
        }
        const mTitle = /titles=([^&]+)/.exec(u);
        const reqTitle = mTitle ? decodeURIComponent(mTitle[1]).trim() : 'TestArtist';
        return {
          ok: true,
          json: async () => ({
            query: {
              pages: {
                '2': {
                  title: reqTitle,
                  extract: `${reqTitle} 是一支成立于2014年的独立乐队，2018年推出首张专辑并广受乐迷喜爱。`,
                },
              },
            },
          }),
        };
      };

      // Non-music homonym rejected
      const fruitBio = await artistBio.getArtistBio('苹果', { fetchFn: mockFetch, stateApi: state });
      assert.strictEqual(fruitBio, null, 'Non-music homonym must be rejected by context filter');

      // Preload max 2/day prioritizing tonight's specialArtist
      const songs = [
        { id: 1, artist: 'FreqOne' },
        { id: 2, artist: 'FreqOne' },
        { id: 3, artist: 'FreqTwo' },
        { id: 4, artist: 'FreqThree' },
      ];
      const preload1 = await artistBio.preloadDaily({
        songs,
        specialArtist: 'TonightSpecial',
        limit: 2,
        fetchFn: mockFetch,
        stateApi: state,
      });
      assert.strictEqual(preload1.preloaded.length, 2);
      assert.strictEqual(preload1.preloaded[0].name, 'TonightSpecial', 'specialArtist must be preloaded first');

      // Same day second preload does 0 extra fetches
      const preload2 = await artistBio.preloadDaily({
        songs,
        specialArtist: 'AnotherOne',
        limit: 2,
        fetchFn: mockFetch,
        stateApi: state,
      });
      assert.strictEqual(preload2.preloaded.length, 0, 'Daily preload cap of 2 must prevent extra fetches same day');

      // Cached hit makes 0 network calls within 30 days
      const callsBefore = wikiCalls.length;
      const cached = await artistBio.getArtistBio('TonightSpecial', { fetchFn: mockFetch, stateApi: state });
      assert.ok(cached && cached.years.includes(2014));
      assert.strictEqual(wikiCalls.length, callsBefore, 'Cached artist bio within 30d must not refetch');

      // Timeout degrades cleanly to null without throwing
      const slowFetch = (_url, opts) =>
        new Promise((_resolve, reject) => {
          opts?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        });
      const timedOut = await artistBio.getArtistBio('SlowArtist', {
        fetchFn: slowFetch,
        stateApi: state,
        timeoutMs: 220,
      });
      assert.strictEqual(timedOut, null, 'Timeout must degrade cleanly to null');
    });

    // F9: theme_set fast 6-track start, themeAnchor refill lock, mid-session nudge & clean exit
    await test('F9: theme_set returns fast 6 tracks, locks themeAnchor on refill, supports nudge & clean exit', async () => {
      const lib = Array.from({ length: 16 }, (_, i) => ({
        id: 3000 + i,
        name: `Club Track ${i + 1}`,
        artist: `Club Artist ${i + 1}`,
        fromPlaylists: ['夜店派对'],
      }));
      state.setSongs(lib);

      const started = await featureService.startFeature(
        { kind: 'theme_set', query: '朋友聚会夜店风长专场' },
        {
          netease: { searchSongs: async () => [] },
          isPlayableFn: async () => true,
          runBackground: true,
          callModel: async () =>
            JSON.stringify({
              title: '夜店微醺聚会专场',
              arc: '暖场 -> 高能 -> 回落',
              say: '今晚和朋友小酌，先从律动感满满的节拍铺开。',
              tracks: lib.slice(0, 12).map((s) => ({ id: s.id, name: s.name, artist: s.artist })),
            }),
        }
      );

      assert.strictEqual(started.tracks.length, 6, 'theme_set fast initial launch should return 6 tracks');
      assert.ok(featureService.getThemeAnchor(), 'themeAnchor must remain locked during theme_set');

      // Allow background resolveRemaining to settle into pendingPool
      await new Promise((r) => setTimeout(r, 30));

      const refilled = await featureService.refillThemeSet(
        { queueIds: started.tracks.map((t) => t.id) },
        {
          isPlayableFn: async () => true,
          callModel: async () =>
            JSON.stringify({
              title: '夜店微醺聚会专场',
              say: '继续延续节拍。',
              tracks: lib.slice(6, 12).map((s) => ({ id: s.id, name: s.name, artist: s.artist })),
            }),
        }
      );
      assert.ok(refilled && refilled.tracks.length > 0, 'theme_set refill must pull remaining tracks along themeAnchor');

      const nudged = await featureService.nudgeThemeSet(
        '再嗨一点，多放中文说唱',
        { queueIds: started.tracks.map((t) => t.id) },
        {
          netease: { searchSongs: async () => [] },
          isPlayableFn: async () => true,
          callModel: async () =>
            JSON.stringify({
              title: '夜店微醺聚会专场',
              say: '收到，接下来把节奏往上推一档。',
              tracks: lib.slice(10, 16).map((s) => ({ id: s.id, name: s.name, artist: s.artist })),
            }),
        }
      );
      assert.ok(nudged && nudged.tracks.length > 0, 'nudgeThemeSet must update upcoming tracks');
      assert.ok(featureService.getThemeAnchor().query.includes('中文说唱'));

      await featureService.exitFeature();
      assert.strictEqual(featureService.getThemeAnchor(), null, 'exitFeature must clear themeAnchor');
    });

    // F10: chatWithDJ with suggestSeries returns strictly 3 clickable series options
    await test('F10: chatWithDJ suggestSeries returns strictly 3 structured seriesOptions', async () => {
      const res = await brain.chatWithDJ({
        userMessage: '不知道听什么，给我推荐几个系列吧',
        host: 'hean',
        suggestSeries: true,
        callModel: async () =>
          JSON.stringify({
            say: '先按今晚气氛给你挑了三个长专场，点一个直接开播，或者下面继续告诉我。',
            parts: ['先按今晚气氛给你挑了三个长专场，点一个直接开播，或者下面继续告诉我。'],
            action: 'chat',
            tracks: [],
            seriesOptions: [
              { id: 's1', title: '深夜微醺爵士', subtitle: '慵懒萨克斯与低保真节拍', query: '深夜微醺爵士长专场', arc: '暖场->沉醉' },
              { id: 's2', title: '复古都会夜驾', subtitle: '80s 合成器与清脆贝斯线', query: '复古都会夜驾长专场', arc: '起速->巡航' },
              { id: 's3', title: '安静器乐留白', subtitle: '吉他与钢琴心流纯音乐', query: '安静器乐留白长专场', arc: '平缓->深潜' },
              { id: 's4', title: '多余第四项应被截断', subtitle: 'extra', query: 'extra', arc: '' },
            ],
          }),
      });
      assert.ok(Array.isArray(res.seriesOptions));
      assert.strictEqual(res.seriesOptions.length, 3, 'seriesOptions must be capped strictly at 3 items');
      assert.ok(res.seriesOptions.every((o) => o.title && o.query));
    });

    // F11: Random band lore cue & serialized multi-chapter feature story continuity
    await test('F11: Random band lore cue respects cooldown/probability & feature chapters continue prior story beats', async () => {
      const loreHit = brain.pickRandomLoreCue({
        nextTrack: { name: 'Neon Drift', artist: 'Midnight Echoes' },
        recentMessages: [],
        artistBioSummary: 'Midnight Echoes formed in an attic studio in 2016.',
        rng: () => 0.1,
      });
      assert.strictEqual(loreHit.active, true, 'Low rng roll with no recent lore should trigger random band lore');
      assert.ok(loreHit.promptBlock.includes('Midnight Echoes') && loreHit.promptBlock.includes('attic studio'));

      const loreMiss = brain.pickRandomLoreCue({
        nextTrack: { name: 'Neon Drift', artist: 'Midnight Echoes' },
        recentMessages: [],
        rng: () => 0.9,
      });
      assert.strictEqual(loreMiss.active, false, 'High rng roll should skip random lore to keep pacing natural');

      const loreCooldown = brain.pickRandomLoreCue({
        nextTrack: { name: 'Neon Drift', artist: 'Midnight Echoes' },
        recentMessages: [{ role: 'dj', say: '刚才聊到这支乐队当年在录音室里的趣闻。' }],
        rng: () => 0.05,
      });
      assert.strictEqual(loreCooldown.active, false, 'Recent lore break must prevent back-to-back lore repetition');

      // Multi-chapter album feature: chapter 2 prompt must include chapter 1 narrated story beat
      const capturedPrompts = [];
      const mockNetease = {
        getAlbum: async () => ({
          album: { id: 8801, name: 'Silver Horizon', artist: 'Echo Band', publishTime: Date.UTC(2020, 4, 1), company: 'Indie' },
          songs: [
            { id: 901, name: 'Track One', artist: 'Echo Band', album: 'Silver Horizon' },
            { id: 902, name: 'Track Two', artist: 'Echo Band', album: 'Silver Horizon' },
            { id: 903, name: 'Track Three', artist: 'Echo Band', album: 'Silver Horizon' },
          ],
        }),
      };
      const started = await featureService.startFeature(
        { kind: 'album', id: 8801, query: 'Silver Horizon' },
        {
          netease: mockNetease,
          isPlayableFn: async () => true,
          runBackground: true,
          callModel: async (prompt) => {
            capturedPrompts.push(prompt);
            if (capturedPrompts.length === 1) {
              return JSON.stringify({
                segmentTitle: '车库起步',
                parts: ['2020年 Echo Band 在地下排练室录下了《Silver Horizon》的第一轨《Track One》。'],
                say: '2020年 Echo Band 在地下排练室录下了《Silver Horizon》的第一轨《Track One》。',
              });
            }
            return JSON.stringify({
              segmentTitle: '故事续篇',
              parts: ['顺着刚才那间地下排练室的往事往下聊，接着听《Track Two》。'],
              say: '顺着刚才那间地下排练室的往事往下聊，接着听《Track Two》。',
            });
          },
        }
      );
      assert.ok(started && started.feature && started.tracks.length >= 2);
      await new Promise((r) => setTimeout(r, 80));
      assert.ok(capturedPrompts.length >= 2, 'Background chapter 2 narration should have been generated');
      assert.ok(
        capturedPrompts[1].includes('前序章节已经讲过的故事线') && capturedPrompts[1].includes('地下排练室'),
        'Chapter 2 prompt must carry Chapter 1 story beat so the host continues the same narrative arc'
      );
      await featureService.exitFeature();
    });

    // F11: artist-bio strong entity validation, dirty cache eviction, noise filter & feature-service live clock + English prompt branch
    await test('F11: artist-bio blocks noisy/dirty bios (在->BTS, victor butzelaar->锈湖系列) & feature-service injects live clock + English narration', async () => {
      // 1. rankTopArtists filters <2 char, numeric, DJ noise, and prefers liked/user-created music playlists
      const ranked = artistBio.rankTopArtists(
        [
          { id: 1, artist: '在', isLiked: true, fromPlaylists: ['我喜欢的音乐'] },
          { id: 2, artist: '12345', isLiked: true, fromPlaylists: ['我喜欢的音乐'] },
          { id: 3, artist: 'DJ慢摇串烧', isLiked: true, fromPlaylists: ['我喜欢的音乐'] },
          { id: 4, artist: 'Collected Pop Star', isLiked: false, fromPlaylists: ['路人收藏歌单'] },
          { id: 5, artist: 'Collected Pop Star', isLiked: false, fromPlaylists: ['路人收藏歌单'] },
          { id: 6, artist: '落日飞车', isLiked: true, fromPlaylists: ['我喜欢的音乐'] },
        ],
        10,
        {
          playlists: [
            { id: 1, name: '我喜欢的音乐', isLiked: true, isUserCreated: true },
            { id: 2, name: '路人收藏歌单', isLiked: false, isUserCreated: false },
          ],
        }
      );
      assert.deepStrictEqual(ranked, ['落日飞车'], 'rankTopArtists must filter noisy artists and non-liked collected playlists');

      // 2. ZH_MUSIC_CONTEXT_RE no longer accepts bare "发行", and isEntityMatch blocks game-franchise / unrelated pages
      assert.strictEqual(artistBio.hasMusicContext('这是一款2015年发行的解谜游戏系列。', 'zh'), false);
      assert.strictEqual(
        artistBio.isEntityMatch('Victor Butzelaar', '锈湖系列', '《锈湖》是由荷兰独立游戏工作室开发的解谜游戏系列，2015年推出。'),
        false
      );
      assert.strictEqual(artistBio.isEntityMatch('在', '防弹少年团', '防弹少年团（BTS）是韩国男子乐队。'), false);

      // 3. Dirty pre-existing entries in artist-bios.json are automatically rejected on read & omitted from listPreloadedArtists
      const nowTs = Date.now();
      state.setArtistBios({
        version: 1,
        lastPreloadDate: '',
        dailyCount: 0,
        artists: {
          '在': { name: '在', title: '防弹少年团', summary: '防弹少年团是韩国男子流行乐队。', years: [2013], source: 'zhwiki', fetchedAt: nowTs },
          'victor butzelaar': {
            name: 'Victor Butzelaar',
            title: '锈湖系列',
            summary: '《锈湖》是荷兰独立游戏工作室推出的解谜游戏系列，包含游戏原声音乐专辑。',
            years: [2015],
            source: 'zhwiki',
            fetchedAt: nowTs,
          },
          'clean band': {
            name: 'Clean Band',
            title: 'Clean Band',
            summary: 'Clean Band is an indie rock band formed in 2016 releasing their debut album in 2018.',
            years: [2016, 2018],
            source: 'enwiki',
            fetchedAt: nowTs,
          },
        },
      });
      assert.strictEqual(await artistBio.getArtistBio('在', { stateApi: state, allowNetwork: false }), null);
      assert.strictEqual(await artistBio.getArtistBio('Victor Butzelaar', { stateApi: state, allowNetwork: false }), null);
      const cleanList = artistBio.listPreloadedArtists({ stateApi: state, now: nowTs });
      assert.deepStrictEqual(cleanList.map((e) => e.name), ['Clean Band']);

      // 4. feature-service evergreen:true strips Live Studio Clock for persistent album features,
      //    while evergreen:false preserves Live Studio Clock + dynamic nextDailyTrack on English branch
      state.updateSettings({ djLanguage: 'en', pinnedHost: 'tim', ttsEnabled: false });
      let capturedEvergreenEnPrompt = '';
      const enRes = await featureService.startFeature(
        { kind: 'album', id: 77701, query: 'Morning Glass' },
        {
          stateApi: state,
          runBackground: false,
          isPlayableFn: async () => true,
          netease: {
            getAlbum: async () => ({
              album: { id: 77701, name: 'Morning Glass', artist: 'Clean Band', publishTime: Date.UTC(2018, 4, 1) },
              songs: [{ id: 77711, name: 'Daylight', artist: 'Clean Band', album: 'Morning Glass', publishTime: Date.UTC(2018, 4, 1) }],
            }),
          },
          callModel: async (prompt) => {
            capturedEvergreenEnPrompt = prompt;
            return JSON.stringify({
              segmentTitle: 'Morning Glass Opening',
              parts: ['Recorded in 2018, Clean Band opened Morning Glass with Daylight.'],
              say: 'Recorded in 2018, Clean Band opened Morning Glass with Daylight.',
            });
          },
        }
      );
      assert.ok(enRes && enRes.feature);
      assert.strictEqual(
        capturedEvergreenEnPrompt.includes('Live Studio Clock'),
        false,
        'Evergreen persistent album feature prompt must omit Live Studio Clock'
      );
      assert.ok(
        capturedEvergreenEnPrompt.includes('Timeless Replay Rule'),
        'Evergreen English feature prompt must inject Timeless Replay Rule forbidding live time/weather words'
      );
      assert.ok(
        capturedEvergreenEnPrompt.includes('Output strictly valid JSON only'),
        'English host must use English feature prompt branch'
      );
      await featureService.exitFeature();

      // Verify evergreen:false live branch retains Live Studio Clock & dynamic nextDailyTrack
      const enHost = hosts.getHost('tim');
      const liveSession = {
        id: 'feat_live_clock_check',
        kind: 'album',
        title: 'Morning Glass',
        host: enHost,
        settings: { djLanguage: 'en', ttsEnabled: false },
        albumDetail: {
          album: { id: 77701, name: 'Morning Glass', artist: 'Clean Band', publishTime: Date.UTC(2018, 4, 1) },
        },
        facts: { years: [2018], titles: ['Morning Glass', 'Daylight'] },
        storyBeats: [],
        chapters: [
          {
            index: 0,
            title: 'Opening · Daylight',
            tracks: [{ id: 77711, name: 'Daylight', artist: 'Clean Band', album: 'Morning Glass' }],
          },
        ],
      };
      let capturedLiveEnPrompt = '';
      await featureService.generateChapterNarration({
        session: liveSession,
        chapterIndex: 0,
        isOpening: true,
        evergreen: false,
        callModel: async (prompt) => {
          capturedLiveEnPrompt = prompt;
          return JSON.stringify({
            segmentTitle: 'Live Opening',
            parts: ['Recorded in 2018, Clean Band opened Morning Glass with Daylight.'],
            say: 'Recorded in 2018, Clean Band opened Morning Glass with Daylight.',
          });
        },
      });
      assert.ok(
        capturedLiveEnPrompt.includes('Live Studio Clock'),
        'evergreen:false English feature prompt must still inject Live Studio Clock'
      );
      assert.ok(
        capturedLiveEnPrompt.includes('Output strictly valid JSON only'),
        'evergreen:false English host must use English feature prompt branch'
      );

      let capturedEvergreenClosingPrompt = '';
      await featureService.generateChapterNarration({
        session: liveSession,
        chapterIndex: 0,
        isClosing: true,
        nextDailyTrack: { id: 77799, name: 'Next Dynamic Song' },
        evergreen: true,
        callModel: async (prompt) => {
          capturedEvergreenClosingPrompt = prompt;
          return JSON.stringify({
            segmentTitle: 'Timeless Outro',
            parts: ['That wraps up Clean Band on Morning Glass as we ease back into the daily flow.'],
            say: 'That wraps up Clean Band on Morning Glass as we ease back into the daily flow.',
          });
        },
      });
      assert.strictEqual(
        capturedEvergreenClosingPrompt.includes('Next Dynamic Song'),
        false,
        'evergreen:true closing prompt must NOT reference dynamic nextDailyTrack'
      );

      state.updateSettings({ djLanguage: 'zh', pinnedHost: '', ttsEnabled: false });
    });

    // F12: artist-bio Traditional/Simplified Chinese equivalence & zh.wikipedia.org &variant=zh-cn
    await test('F12: artist-bio matches Trad/Simp Chinese entities (落日飞车/落日飛車, 张悬/安溥·張懸), sends variant=zh-cn & still blocks dirty bios', async () => {
      // 1. Direct Traditional/Simplified entity matching
      assert.strictEqual(
        artistBio.isEntityMatch(
          '落日飞车',
          '落日飛車',
          '落日飛車（英文團名：Sunset Rollercoaster）是於2009年成立的台灣樂團，由主唱兼吉他手國國等五人組成。'
        ),
        true,
        'Simplified 落日飞车 must match Traditional title 落日飛車'
      );
      assert.strictEqual(
        artistBio.isEntityMatch(
          '落日飛車',
          '落日飞车',
          '落日飞车是2009年成立的台湾乐团，以都会迷幻曲风著称。'
        ),
        true,
        'Traditional 落日飛車 must also match Simplified title 落日飞车'
      );
      assert.strictEqual(
        artistBio.isEntityMatch(
          '张悬',
          '安溥',
          '焦安溥（1981年5月30日—），藝名安溥、張懸，臺灣創作女歌手。'
        ),
        true,
        'Simplified 张悬 must match alias 張懸 in Traditional lead sentence of 安溥'
      );
      assert.strictEqual(
        artistBio.isEntityMatch(
          '陈奕迅',
          '陳奕迅',
          '陳奕迅是香港著名男歌手，曾多次獲得金曲獎最佳國語男歌手。'
        ),
        true,
        'Common HK/TW Traditional surnames like 陳 must match Simplified 陈'
      );

      // 2. Dirty entries stay strictly blocked even in Traditional Chinese
      assert.strictEqual(
        artistBio.isEntityMatch(
          '在',
          '防彈少年團',
          '防彈少年團（BTS）是一支成立於2010年的韓國男子音樂團體。'
        ),
        false,
        '1-char noisy artist 在 must remain blocked against 防彈少年團'
      );
      assert.strictEqual(
        artistBio.isEntityMatch(
          'Victor Butzelaar',
          '鏽湖系列',
          '「鏽湖系列」（英語：Rusty Lake），是位於荷蘭阿姆斯特丹的鏽湖工作室製作並發行的密室逃脫類系列獨立遊戲。'
        ),
        false,
        'Victor Butzelaar must remain blocked against Traditional 鏽湖系列 game franchise'
      );

      // 3. Cached Traditional entries (落日飛車, 安溥/張懸) pass listPreloadedArtists while dirty cache entries are filtered out
      const nowTs = Date.now();
      state.setArtistBios({
        version: 1,
        lastPreloadDate: '',
        dailyCount: 0,
        artists: {
          '落日飞车': {
            name: '落日飞车',
            title: '落日飛車',
            summary: '落日飛車（英文團名：Sunset Rollercoaster）是於2009年成立的台灣樂團，由主唱兼吉他手國國等五人組成。',
            years: [2009],
            source: 'zhwiki',
            fetchedAt: nowTs,
          },
          'victor butzelaar': {
            name: 'Victor Butzelaar',
            title: '鏽湖系列',
            summary: '「鏽湖系列」（英語：Rusty Lake），是位於荷蘭阿姆斯特丹的鏽湖工作室製作並發行的密室逃脫類系列獨立遊戲。',
            years: [2013],
            source: 'zhwiki',
            fetchedAt: nowTs,
          },
          '张悬': {
            name: '张悬',
            title: '安溥',
            summary: '焦安溥（1981年5月30日—），藝名安溥、張懸，臺灣創作女歌手。',
            years: [1981],
            source: 'zhwiki',
            fetchedAt: nowTs,
          },
          '在': {
            name: '在',
            title: '防彈少年團',
            summary: '防彈少年團是一支成立於2010年的韓國男子音樂團體。',
            years: [2010],
            source: 'zhwiki',
            fetchedAt: nowTs,
          },
        },
      });
      const preloadedNames = artistBio.listPreloadedArtists({ stateApi: state, now: nowTs }).map((x) => x.name);
      assert.deepStrictEqual(
        preloadedNames,
        ['落日飞车', '张悬'],
        'listPreloadedArtists must retain valid Trad-cached 落日飞车 & 张悬 and filter out 在 & Victor Butzelaar'
      );

      // 4. queryWikipedia appends &variant=zh-cn on both zh.wikipedia.org URLs, and omits it on en.wikipedia.org
      const zhUrls = [];
      const zhHit = await artistBio.queryWikipedia(
        '落日飞车',
        'zh',
        async (url) => {
          zhUrls.push(String(url));
          if (String(url).includes('list=search')) {
            return {
              ok: true,
              json: async () => ({
                query: {
                  search: [
                    { title: '落日相关条目', snippet: '普通介绍' },
                    { title: '落日飛車', snippet: '台灣樂團' },
                  ],
                },
              }),
            };
          }
          return {
            ok: true,
            json: async () => ({
              query: {
                pages: {
                  '99': {
                    title: '落日飞车',
                    extract: '落日飞车是于2009年成立的台湾乐团，由主唱兼吉他手国国等五人组成。',
                  },
                },
              },
            }),
          };
        },
        3000
      );
      assert.ok(zhHit && zhHit.title === '落日飞车', 'queryWikipedia zh must match and prioritize Traditional title hit');
      assert.strictEqual(zhUrls.length, 2, 'queryWikipedia must perform search + extract requests');
      assert.ok(
        zhUrls.every((u) => u.includes('zh.wikipedia.org') && u.includes('&variant=zh-cn')),
        `Both zh.wikipedia.org URLs must carry &variant=zh-cn, got: ${JSON.stringify(zhUrls)}`
      );

      const enUrls = [];
      const enHit = await artistBio.queryWikipedia(
        'Sunset Rollercoaster',
        'en',
        async (url) => {
          enUrls.push(String(url));
          if (String(url).includes('list=search')) {
            return {
              ok: true,
              json: async () => ({ query: { search: [{ title: 'Sunset Rollercoaster', snippet: 'Taiwanese band' }] } }),
            };
          }
          return {
            ok: true,
            json: async () => ({
              query: {
                pages: {
                  '100': {
                    title: 'Sunset Rollercoaster',
                    extract: 'Sunset Rollercoaster is a Taiwanese jazz-inflected synth-pop band formed in 2009.',
                  },
                },
              },
            }),
          };
        },
        3000
      );
      assert.ok(enHit && enHit.source === 'enwiki');
      assert.ok(
        enUrls.every((u) => u.includes('en.wikipedia.org') && !u.includes('variant=')),
        `en.wikipedia.org URLs must not include variant=zh-cn, got: ${JSON.stringify(enUrls)}`
      );
    });

    // Helper: create deterministic fake MP3 buffer (>500B) in targetDir for offline TTS asset tests
    function createFakeMp3Synthesizer(counterRef = { count: 0 }, failPredicate = null) {
      return async (partsOrText, hostId, opts = {}) => {
        const list = Array.isArray(partsOrText) ? partsOrText : [String(partsOrText || '')];
        const targetDir = opts.targetDir || state.TTS_DIR;
        const urlPrefix = String(opts.urlPrefix || '/api/tts').replace(/\/+$/, '');
        const prefix = opts.fileNamePrefix || `tts_${Date.now()}`;
        fs.mkdirSync(targetDir, { recursive: true });
        return list.map((text, idx) => {
          counterRef.count += 1;
          if (typeof failPredicate === 'function' && failPredicate({ text, idx, prefix, count: counterRef.count })) {
            return {
              text,
              ttsUrl: '',
              file: '',
              bytes: 0,
              voice: hostId,
              hostId,
              hostName: hostId,
            };
          }
          const hash8 = Buffer.from(`${prefix}_${idx}_${text}`).toString('hex').slice(0, 8).padEnd(8, '0');
          const fileName = `${prefix}_p${idx}_${hash8}.mp3`;
          const abs = path.join(targetDir, fileName);
          const buf = Buffer.alloc(1024, 0x49);
          fs.writeFileSync(abs, buf);
          return {
            text,
            ttsUrl: `${urlPrefix}/${fileName}`,
            file: fileName,
            bytes: buf.length,
            voice: hostId,
            hostId,
            hostName: hostId,
          };
        });
      };
    }

    function listFeatureAssetMp3s() {
      const dir = voiceAssets.getBucketDir('features');
      if (!fs.existsSync(dir)) return [];
      return fs.readdirSync(dir).filter((f) => f.endsWith('.mp3'));
    }

    async function waitUntil(pred, timeoutMs = 1200) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (pred()) return true;
        await new Promise((r) => setTimeout(r, 15));
      }
      return pred();
    }

    // F13: Album & Artist persistent caching, dynamic feature_open stinger prepend, 0-LLM cache hit,
    //      HTTP POST /api/feature/start passthrough, feature-final dual payload & program-client direct consumption
    await test('F13: album/artist features archive evergreen chapters, hit cache with 0 chapter LLM/TTS, prepend feature_open stinger & deliver readyBridges/returnTracks over HTTP', async () => {
      voiceAssets.clearAssets('all');
      state.updateSettings({ djLanguage: 'zh', pinnedHost: 'hean', ttsEnabled: true });

      const dailySongs = [
        { id: 51001, name: 'Daily Breeze', artist: 'Velvet Quartet', album: 'Daily Tape' },
        { id: 51002, name: 'Quiet Lamp', artist: 'Velvet Quartet', album: 'Daily Tape' },
        { id: 51003, name: 'Stone Harbor', artist: 'Velvet Quartet', album: 'Daily Tape' },
      ];
      state.setSongs(dailySongs);

      const albumDetail = {
        album: {
          id: 9101,
          name: 'Glass Harbor',
          artist: 'Amber Trio',
          publishTime: Date.UTC(2021, 3, 1),
          company: 'Harbor Records',
          description: '2021年 Amber Trio 在木屋录音室完成的概念专辑。',
        },
        songs: [
          { id: 61001, name: 'Opening Tide', artist: 'Amber Trio', album: 'Glass Harbor', albumId: 9101 },
          { id: 61002, name: 'Brass Lantern', artist: 'Amber Trio', album: 'Glass Harbor', albumId: 9101 },
          { id: 61003, name: 'Paper Pier', artist: 'Amber Trio', album: 'Glass Harbor', albumId: 9101 },
        ],
      };

      const origSynthParts = tts.synthesizeParts;
      const origHasApiKey = tts.hasApiKey;
      const origGetStinger = radioEngine.getOrCreateStinger;
      const origEmitEvent = radioEngine.emitEvent;

      const ttsCounter = { count: 0 };
      const stingerCalls = [];
      const emittedEvents = [];
      let stingerSeq = 0;

      tts.hasApiKey = () => true;
      tts.synthesizeParts = createFakeMp3Synthesizer(ttsCounter);
      radioEngine.getOrCreateStinger = async (opts) => {
        stingerCalls.push(opts);
        stingerSeq += 1;
        return {
          text: stingerSeq === 1 ? '晚风刚好，先进入这一期专辑精听。' : '雨后初晴，重新打开这张唱片。',
          ttsUrl: `/api/tts/assets/stingers/stinger_${stingerSeq}.mp3`,
          file: `stingers/stinger_${stingerSeq}.mp3`,
          bytes: 900,
          voice: '何安',
          hostId: opts.host?.id || 'hean',
          hostName: opts.host?.name || '何安',
          cached: false,
        };
      };
      radioEngine.emitEvent = (type, payload) => {
        emittedEvents.push({ type, payload });
        return origEmitEvent(type, payload);
      };

      try {
        let modelCalls = 0;
        const callModel = async () => {
          modelCalls += 1;
          if (modelCalls === 1) {
            return JSON.stringify({
              segmentTitle: 'Glass Harbor 序章',
              parts: ['2021年 Amber Trio 在木屋录音室录下了《Glass Harbor》的序曲《Opening Tide》。'],
              say: '2021年 Amber Trio 在木屋录音室录下了《Glass Harbor》的序曲《Opening Tide》。',
            });
          }
          if (modelCalls === 2) {
            return JSON.stringify({
              segmentTitle: '木屋律动',
              parts: ['顺着木屋里的鼓组质感，接着听《Brass Lantern》与《Paper Pier》。'],
              say: '顺着木屋里的鼓组质感，接着听《Brass Lantern》与《Paper Pier》。',
            });
          }
          return JSON.stringify({
            segmentTitle: '专辑余韵',
            parts: ['《Glass Harbor》的故事告一段落，顺着余韵慢慢回到日常频段。'],
            say: '《Glass Harbor》的故事告一段落，顺着余韵慢慢回到日常频段。',
          });
        };

        const run1 = await featureService.startFeature(
          { kind: 'album', id: 9101, query: 'Glass Harbor' },
          {
            stateApi: state,
            netease: { getAlbum: async () => albumDetail },
            isPlayableFn: async () => true,
            runBackground: true,
            callModel,
          }
        );

        assert.strictEqual(run1.cachedFeature, false, 'First run must be cache miss');
        assert.strictEqual(stingerCalls.length, 1);
        assert.strictEqual(stingerCalls[0].contextKind, 'feature_open');
        assert.strictEqual(stingerCalls[0].priority, 'interactive');
        assert.strictEqual(run1.dj.parts[0].text, '晚风刚好，先进入这一期专辑精听。', 'Opening playback must prepend dynamic feature_open stinger');

        const hostObj = hosts.getHost('hean');
        const voiceSig = voiceAssets.buildVoiceSig(hostObj, state.getSettings());
        const ch1ReadyRun1 = await waitUntil(() => Boolean(radioEngine.getBridge(61001, 61002)), 1500);
        assert.strictEqual(ch1ReadyRun1, true, 'Chapter 1 must prepare automatically in background');
        assert.strictEqual(modelCalls, 2, 'Before entering Chapter 1, closing must NOT be synthesized eagerly');
        const ch1TrackRun1 = run1.tracks.find((t) => t.chapterIndex === 1);
        featureService.onTrackPlayed(ch1TrackRun1);
        const savedOk = await waitUntil(
          () => Boolean(voiceAssets.getFeatureAsset('album:9101', voiceSig, { requireAudio: true })),
          1500
        );
        assert.strictEqual(savedOk, true, 'Completed album feature must persist to voice_assets');
        assert.strictEqual(modelCalls, 3, 'First run should call LLM for ch0 + ch1 + closing');

        // Verify stored Chapter 0 NEVER contains the dynamic feature_open stinger
        const stored = voiceAssets.getFeatureAsset('album:9101', voiceSig, { requireAudio: true });
        assert.strictEqual(stored.chapters.length, 2);
        assert.ok(stored.closing && stored.closing.parts.length >= 1);
        assert.strictEqual(
          stored.chapters[0].parts.some((p) => p.text.includes('晚风刚好')),
          false,
          'Archived Chapter 0 must NEVER include the dynamic feature_open stinger'
        );

        // Verify feature-final SSE carries both bridge and outroBridge
        const finalEvt = emittedEvents.find((e) => e.type === 'feature-final');
        assert.ok(finalEvt && finalEvt.payload.bridge && finalEvt.payload.outroBridge, 'feature-final must include both bridge and outroBridge');
        assert.strictEqual(finalEvt.payload.bridge.key, finalEvt.payload.outroBridge.key);

        // Second run: MUST hit cache with 0 chapter LLM & 0 chapter TTS calls!
        const ttsBeforeRun2 = ttsCounter.count;
        let run2ModelCalls = 0;
        const run2 = await featureService.startFeature(
          { kind: 'album', id: 9101, query: 'Glass Harbor' },
          {
            stateApi: state,
            netease: { getAlbum: async () => albumDetail },
            isPlayableFn: async () => true,
            runBackground: true,
            callModel: async () => {
              run2ModelCalls += 1;
              throw new Error('Cache hit must NEVER call chapter LLM');
            },
          }
        );

        assert.strictEqual(run2.cachedFeature, true, 'Second run must hit persistent feature cache');
        assert.strictEqual(run2ModelCalls, 0, 'Cache hit must invoke 0 chapter LLM calls');
        assert.strictEqual(ttsCounter.count, ttsBeforeRun2, 'Cache hit must invoke 0 chapter TTS calls');
        assert.strictEqual(stingerCalls.length, 2, 'Cache hit must fetch fresh dynamic feature_open stinger');
        assert.strictEqual(run2.dj.parts[0].text, '雨后初晴，重新打开这张唱片。');
        assert.ok(run2.dj.parts.length >= 2 && run2.dj.parts[1].text.includes('Opening Tide'));

        // Verify readyBridges & returnTracks are returned synchronously & stored in radioEngine
        assert.ok(Array.isArray(run2.returnTracks) && run2.returnTracks.length >= 1, 'Cache hit must return returnTracks');
        assert.ok(Array.isArray(run2.readyBridges) && run2.readyBridges.length >= 3, 'Cache hit must return intra-chapter, chapter 1 & closing readyBridges');
        assert.ok(run2.readyBridges.some((b) => b.key === '61002->61003' && b.segmentType === 'silence'));
        assert.ok(run2.readyBridges.some((b) => b.key === '61001->61002' && b.say.includes('Brass Lantern')));
        const closingKey = `61003->${run2.returnTracks[0].id}`;
        assert.ok(run2.readyBridges.some((b) => b.key === closingKey && b.segueStyle === 'cross'));
        assert.ok(radioEngine.getBridge(61001, 61002), 'Chapter 1 bridge must be stored in radioEngine');
        assert.ok(radioEngine.getBridge(61003, run2.returnTracks[0].id), 'Closing bridge must be stored in radioEngine');

        const afterPlay = voiceAssets.getFeatureAsset('album:9101', voiceSig, { requireAudio: true });
        assert.ok(afterPlay.playCount >= 1, 'Cache hit must increment feature playCount via markFeaturePlayed');

        // Verify artist feature also caches & hits with 0 chapter LLM calls
        let artistModelCalls = 0;
        const artistNetease = {
          getArtistDesc: async () => ({ briefDesc: 'Echo Ensemble 是一支器乐三人组。', introduction: [] }),
          getArtistAlbums: async () => [
            { id: 9211, name: 'First Light', publishTime: Date.UTC(2019, 0, 1) },
            { id: 9212, name: 'Second Arc', publishTime: Date.UTC(2022, 0, 1) },
          ],
          getArtistTopSongs: async () => [
            { id: 62001, name: 'Arc One', artist: 'Echo Ensemble', album: 'First Light', albumId: 9211, pop: 90 },
            { id: 62002, name: 'Arc Two', artist: 'Echo Ensemble', album: 'Second Arc', albumId: 9212, pop: 95 },
          ],
          getAlbum: async () => ({ songs: [] }),
        };
        const artistRun1 = await featureService.startFeature(
          { kind: 'artist', id: 9201, query: 'Echo Ensemble' },
          {
            stateApi: state,
            netease: artistNetease,
            isPlayableFn: async () => true,
            runBackground: true,
            callModel: async () => {
              artistModelCalls += 1;
              if (artistModelCalls === 1) {
                return JSON.stringify({
                  segmentTitle: 'Echo 起点',
                  parts: ['2019年 Echo Ensemble 用《First Light》里的《Arc One》写下开篇。'],
                  say: '2019年 Echo Ensemble 用《First Light》里的《Arc One》写下开篇。',
                });
              }
              if (artistModelCalls === 2) {
                return JSON.stringify({
                  segmentTitle: '进阶篇章',
                  parts: ['到了2022年《Second Arc》，《Arc Two》把编曲线条拉得更开阔。'],
                  say: '到了2022年《Second Arc》，《Arc Two》把编曲线条拉得更开阔。',
                });
              }
              return JSON.stringify({
                segmentTitle: '人物志收尾',
                parts: ['Echo Ensemble 的声音旅程先停在这里，回到日常音乐流。'],
                say: 'Echo Ensemble 的声音旅程先停在这里，回到日常音乐流。',
              });
            },
          }
        );
        assert.strictEqual(artistRun1.cachedFeature, false);
        const artistCh1Done = await waitUntil(() => artistModelCalls >= 2, 1500);
        assert.strictEqual(artistCh1Done, true, 'Artist Chapter 1 must prepare in background');
        const artistCh1Track = artistRun1.tracks.find((t) => t.chapterIndex === 1);
        if (artistCh1Track) featureService.onTrackPlayed(artistCh1Track);
        const artistSaved = await waitUntil(
          () => Boolean(voiceAssets.getFeatureAsset('artist:9201', voiceSig, { requireAudio: true })),
          1500
        );
        assert.strictEqual(artistSaved, true, 'Artist feature must persist to voice_assets');

        let artistRun2Calls = 0;
        const artistRun2 = await featureService.startFeature(
          { kind: 'artist', id: 9201, query: 'Echo Ensemble' },
          {
            stateApi: state,
            netease: artistNetease,
            isPlayableFn: async () => true,
            runBackground: true,
            callModel: async () => {
              artistRun2Calls += 1;
              throw new Error('Artist cache hit must invoke 0 chapter LLM calls');
            },
          }
        );
        assert.strictEqual(artistRun2.cachedFeature, true);
        assert.strictEqual(artistRun2Calls, 0);
        assert.ok(artistRun2.readyBridges.length >= 2);
        assert.ok(artistRun2.returnTracks.length >= 1);

        // Verify HTTP POST /api/feature/start directly exposes readyBridges, returnTracks & cachedFeature
        const origStartFeature = featureService.startFeature;
        featureService.startFeature = async () => run2;
        const app = express();
        app.use(express.json());
        app.use(createFeatureRouter());
        const server = await new Promise((resolve) => {
          const s = app.listen(0, '127.0.0.1', () => resolve(s));
        });
        try {
          const { port } = server.address();
          const httpRes = await new Promise((resolve, reject) => {
            const payload = JSON.stringify({ kind: 'album', id: 9101, query: 'Glass Harbor' });
            const req = http.request(
              {
                hostname: '127.0.0.1',
                port,
                path: '/api/feature/start',
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'Content-Length': Buffer.byteLength(payload),
                  Connection: 'close',
                },
              },
              (res) => {
                let raw = '';
                res.on('data', (c) => (raw += c));
                res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(raw) }));
              }
            );
            req.on('error', reject);
            req.write(payload);
            req.end();
          });
          assert.strictEqual(httpRes.status, 200);
          assert.strictEqual(httpRes.body.cachedFeature, true);
          assert.ok(Array.isArray(httpRes.body.readyBridges) && httpRes.body.readyBridges.length === run2.readyBridges.length);
          assert.ok(Array.isArray(httpRes.body.returnTracks) && httpRes.body.returnTracks.length === run2.returnTracks.length);

          // Verify public/program-client.js consumes readyBridges + returnTracks cleanly with 0 SSE
          const clientSrc = fs.readFileSync(path.join(ROOT, 'public', 'program-client.js'), 'utf8');
          const bridgeCache = {};
          const appendedQueue = [];
          const replacedTracks = [];
          const sseHandlers = {};
          const mockEventSource = {
            addEventListener(type, fn) {
              sseHandlers[type] = fn;
            },
          };
          const mockChrisApp = {
            state: { bridges: bridgeCache, schedule: null, plan: null, access: {} },
            clearSleepStop: () => {},
            setActiveHost: () => {},
            applyServerMessages: () => {},
            ingestBridgesPayload: (payload) => {
              if (Array.isArray(payload)) {
                for (const b of payload) if (b?.key) bridgeCache[b.key] = b;
              } else if (payload && typeof payload === 'object') {
                Object.assign(bridgeCache, payload);
              }
            },
            replaceUpcoming: (tracks) => {
              replacedTracks.push(...tracks);
              return { cut: 0, previous: [] };
            },
            appendUpcomingUnique: (tracks) => {
              appendedQueue.push(...tracks);
              return tracks;
            },
            transitionToTrack: () => {},
            flashStrip: () => {},
            registerProgramClient: () => {},
            getEventSource: () => mockEventSource,
          };
          const sandbox = {
            window: null,
            document: { getElementById: () => null, body: { classList: { contains: () => false } } },
            ChrisApp: mockChrisApp,
            console,
            JSON,
            Date,
            Array,
            Object,
            String,
            Number,
            Boolean,
            Math,
          };
          sandbox.window = sandbox;
          vm.runInNewContext(clientSrc, sandbox);
          sandbox.ChrisProgramClient.applyFeatureStartResponse(httpRes.body, { replaceCurrent: true });
          assert.strictEqual(sandbox.ChrisProgramClient.getActiveFeature().id, httpRes.body.feature.id);
          assert.ok(bridgeCache['61001->61002'], 'program-client must ingest readyBridges into bridgeCache');
          assert.ok(bridgeCache[closingKey], 'program-client must ingest closing bridge into bridgeCache');
          assert.strictEqual(replacedTracks.length, 3);
          assert.strictEqual(appendedQueue.length, httpRes.body.returnTracks.length, 'program-client must append returnTracks without SSE');

          // Also verify feature-final SSE handler accepts legacy `bridge` field as well as `outroBridge`
          sseHandlers['feature-final']({
            data: JSON.stringify({
              featureId: httpRes.body.feature.id,
              bridge: { key: '61003->99999', prevId: 61003, nextId: 99999, say: 'Fallback outro' },
              returnTracks: [{ id: 99999, name: 'SSE Daily Track' }],
            }),
          });
          assert.ok(bridgeCache['61003->99999'], 'feature-final listener must accept both outroBridge and bridge');
        } finally {
          featureService.startFeature = origStartFeature;
          await new Promise((resolve) => server.close(resolve));
        }

        featureService.endActive('cleanup');
      } finally {
        tts.synthesizeParts = origSynthParts;
        tts.hasApiKey = origHasApiKey;
        radioEngine.getOrCreateStinger = origGetStinger;
        radioEngine.emitEvent = origEmitEvent;
      }
    });

    // F14: pinnedHost === '' auto-rotation cache affinity reuses cached host on second launch (and theme_set never caches)
    await test('F14: pinnedHost="" auto-rotation cache affinity reuses cached host & theme_set skips permanent cache', async () => {
      voiceAssets.clearAssets('all');
      state.updateSettings({ djLanguage: 'zh', pinnedHost: '', ttsEnabled: false });
      state.setSongs([
        { id: 52001, name: 'Daily Song A', artist: 'Velvet Quartet' },
        { id: 52002, name: 'Daily Song B', artist: 'Velvet Quartet' },
      ]);

      const copperAlbum = {
        album: {
          id: 9301,
          name: 'Copper Wave',
          artist: 'Amber Trio',
          publishTime: Date.UTC(2020, 6, 1),
          company: 'Indie',
        },
        songs: [
          { id: 63001, name: 'Wave One', artist: 'Amber Trio', album: 'Copper Wave', albumId: 9301 },
          { id: 63002, name: 'Wave Two', artist: 'Amber Trio', album: 'Copper Wave', albumId: 9301 },
          { id: 63003, name: 'Wave Three', artist: 'Amber Trio', album: 'Copper Wave', albumId: 9301 },
        ],
      };

      let callsRun1 = 0;
      const run1 = await featureService.startFeature(
        { kind: 'album', id: 9301, query: 'Copper Wave' },
        {
          stateApi: state,
          netease: { getAlbum: async () => copperAlbum },
          isPlayableFn: async () => true,
          runBackground: true,
          callModel: async () => {
            callsRun1 += 1;
            if (callsRun1 === 1) {
              return JSON.stringify({
                segmentTitle: '起潮',
                parts: ['2020年 Amber Trio 的《Copper Wave》由《Wave One》开场。'],
                say: '2020年 Amber Trio 的《Copper Wave》由《Wave One》开场。',
              });
            }
            if (callsRun1 === 2) {
              return JSON.stringify({
                segmentTitle: '中段推进',
                parts: ['接着是《Wave Two》和《Wave Three》的律动呼应。'],
                say: '接着是《Wave Two》和《Wave Three》的律动呼应。',
              });
            }
            return JSON.stringify({
              segmentTitle: '潮落收尾',
              parts: ['《Copper Wave》播完，慢慢把频道带回日常。'],
              say: '《Copper Wave》播完，慢慢把频道带回日常。',
            });
          },
        }
      );

      assert.strictEqual(run1.cachedFeature, false);
      const firstHostId = run1.host.id;
      const run1Ch1Ready = await waitUntil(() => callsRun1 >= 2, 1500);
      assert.strictEqual(run1Ch1Ready, true);
      featureService.onTrackPlayed(run1.tracks.find((t) => t.chapterIndex === 1));
      const saved = await waitUntil(() => voiceAssets.getAssetStats().featureCount === 1, 1500);
      assert.strictEqual(saved, true, 'First album run must persist');

      // Second launch with pinnedHost === '': MUST reuse firstHostId via findCachedFeatureHost affinity!
      let callsRun2 = 0;
      const run2 = await featureService.startFeature(
        { kind: 'album', id: 9301, query: 'Copper Wave' },
        {
          stateApi: state,
          netease: { getAlbum: async () => copperAlbum },
          isPlayableFn: async () => true,
          runBackground: true,
          callModel: async () => {
            callsRun2 += 1;
            throw new Error('Affinity cache hit must invoke 0 chapter LLM calls');
          },
        }
      );

      assert.strictEqual(run2.cachedFeature, true, 'Second run with pinnedHost="" must hit cache via host affinity');
      assert.strictEqual(run2.host.id, firstHostId, 'Cache affinity must reuse the cached host instead of rotating away');
      assert.strictEqual(callsRun2, 0);

      // theme_set remains dynamic and never increments featureCount
      await featureService.startFeature(
        { kind: 'theme_set', query: '器乐慢拍专场' },
        {
          stateApi: state,
          netease: { searchSongs: async () => [] },
          isPlayableFn: async () => true,
          runBackground: false,
          callModel: async () =>
            JSON.stringify({
              title: '器乐慢拍专场',
              arc: '暖场 -> 漫游 -> 收尾',
              say: '铺开一组轻松的器乐慢拍。',
              tracks: [{ id: 52001, name: 'Daily Song A', artist: 'Velvet Quartet' }],
            }),
        }
      );
      assert.strictEqual(voiceAssets.getAssetStats().featureCount, 1, 'theme_set must NOT persist into voice_assets');
      featureService.endActive('cleanup');
    });

    // F15: Blocklisting a track mutates factFingerprint, invalidating cache and triggering regeneration
    await test('F15: blocklisting a track mutates factFingerprint, invalidates feature cache & triggers regeneration', async () => {
      state.updateSettings({ djLanguage: 'zh', pinnedHost: '', ttsEnabled: false });
      const copperAlbum = {
        album: {
          id: 9301,
          name: 'Copper Wave',
          artist: 'Amber Trio',
          publishTime: Date.UTC(2020, 6, 1),
          company: 'Indie',
        },
        songs: [
          { id: 63001, name: 'Wave One', artist: 'Amber Trio', album: 'Copper Wave', albumId: 9301 },
          { id: 63002, name: 'Wave Two', artist: 'Amber Trio', album: 'Copper Wave', albumId: 9301 },
          { id: 63003, name: 'Wave Three', artist: 'Amber Trio', album: 'Copper Wave', albumId: 9301 },
        ],
      };

      // Block track 63002 -> chapter composition changes from [63001],[63002,63003] to [63001],[63003]
      memory.addBlockedTrack({ id: 63002, name: 'Wave Two', artist: 'Amber Trio' }, state);
      try {
        let regenCalls = 0;
        const regen = await featureService.startFeature(
          { kind: 'album', id: 9301, query: 'Copper Wave' },
          {
            stateApi: state,
            netease: { getAlbum: async () => copperAlbum },
            isPlayableFn: async () => true,
            runBackground: true,
            callModel: async () => {
              regenCalls += 1;
              if (regenCalls === 1) {
                return JSON.stringify({
                  segmentTitle: '重录序章',
                  parts: ['2020年《Copper Wave》的开篇从《Wave One》缓缓展开。'],
                  say: '2020年《Copper Wave》的开篇从《Wave One》缓缓展开。',
                });
              }
              if (regenCalls === 2) {
                return JSON.stringify({
                  segmentTitle: '新版二章',
                  parts: ['顺着吉他音色直接听《Wave Three》。'],
                  say: '顺着吉他音色直接听《Wave Three》。',
                });
              }
              return JSON.stringify({
                segmentTitle: '新版收尾',
                parts: ['这段精听暂告一段落，回到日常歌单。'],
                say: '这段精听暂告一段落，回到日常歌单。',
              });
            },
          }
        );

        assert.strictEqual(regen.cachedFeature, false, 'Changed factFingerprint after blocklist must invalidate cache');
        assert.deepStrictEqual(regen.tracks.map((t) => t.id), [63001, 63003], 'Blocked track must be excluded');
        const regenCh1Done = await waitUntil(() => regenCalls >= 2, 1500);
        assert.strictEqual(regenCh1Done, true);
        featureService.onTrackPlayed(regen.tracks.find((t) => t.chapterIndex === 1));
        const doneRegen = await waitUntil(() => regenCalls === 3, 1500);
        assert.strictEqual(doneRegen, true, 'Regeneration must run all chapters and closing');
        featureService.endActive('cleanup');
      } finally {
        memory.removeBlockedTrack(63002, state);
      }
    });

    // F16: Evergreen rewrite guard, Chapter 2 failure rollback, isPublicModeIdle() interruption & partial TTS cleanup
    await test('F16: rejects persistence and cleans up all leftover MP3s on Chapter 2 failure, isPublicModeIdle() interruption, evergreen violation or partial TTS failure', async () => {
      voiceAssets.clearAssets('all');
      state.updateSettings({ djLanguage: 'zh', pinnedHost: 'hean', ttsEnabled: true });
      state.setSongs([
        { id: 54001, name: 'Return Song 1', artist: 'Velvet Quartet' },
        { id: 54002, name: 'Return Song 2', artist: 'Velvet Quartet' },
      ]);

      const origSynthParts = tts.synthesizeParts;
      const origHasApiKey = tts.hasApiKey;
      const origIsPublicIdle = radioEngine.isPublicModeIdle;
      const hostObj = hosts.getHost('hean');
      const voiceSig = voiceAssets.buildVoiceSig(hostObj, state.getSettings());

      try {
        tts.hasApiKey = () => true;

        // 16A: Evergreen 1-shot rewrite succeeds once, and persistent violation marks evergreenValid=false without writing asset MP3s
        tts.synthesizeParts = createFakeMp3Synthesizer({ count: 0 });
        const maskedSession = {
          id: 'feat_ev_guard',
          kind: 'album',
          title: '《晴天》精听',
          host: hostObj,
          settings: state.getSettings(),
          albumDetail: { album: { id: 9401, name: '晴天', artist: 'Sunday Trio', publishTime: Date.UTC(2020, 0, 1) } },
          facts: { years: [2020], titles: ['晴天', '晚安'] },
          storyBeats: [],
          chapters: [
            {
              index: 0,
              title: '序章 · 晚安',
              tracks: [{ id: 64001, name: '晚安', artist: 'Sunday Trio', album: '晴天' }],
            },
          ],
        };
        const maskedPass = await featureService.generateChapterNarration({
          session: maskedSession,
          chapterIndex: 0,
          isOpening: true,
          evergreen: true,
          assetFilePrefix: voiceAssets.buildFeatureFilePrefix(voiceSig, 'album:9401', 0),
          assetBucketDir: voiceAssets.getBucketDir('features'),
          assetUrlPrefix: voiceAssets.getBucketUrlPrefix('features'),
          callModel: async () =>
            JSON.stringify({
              segmentTitle: '晴天序章',
              parts: ['2020年 Sunday Trio 推出的《晴天》里，《晚安》的木吉他非常克制。'],
              say: '2020年 Sunday Trio 推出的《晴天》里，《晚安》的木吉他非常克制。',
            }),
        });
        assert.strictEqual(maskedPass.evergreenValid, true, 'Masked album/track/artist names (晴天/晚安/Sunday Trio) must not false-positive');
        assert.strictEqual(maskedPass.audioComplete, true);
        voiceAssets.cleanupTempAssetFiles(maskedPass.createdFiles, 'features');

        let persistBadCalls = 0;
        const persistBad = await featureService.generateChapterNarration({
          session: maskedSession,
          chapterIndex: 0,
          isOpening: true,
          evergreen: true,
          assetFilePrefix: voiceAssets.buildFeatureFilePrefix(voiceSig, 'album:9401', 0),
          assetBucketDir: voiceAssets.getBucketDir('features'),
          assetUrlPrefix: voiceAssets.getBucketUrlPrefix('features'),
          callModel: async () => {
            persistBadCalls += 1;
            if (persistBadCalls === 1) {
              return JSON.stringify({
                segmentTitle: '违规初稿',
                parts: ['今晚窗外还在下雨，我们先听这首器乐曲。'],
                say: '今晚窗外还在下雨，我们先听这首器乐曲。',
              });
            }
            return '今天窗外依然在下雨，我们继续听这首器乐曲。';
          },
        });
        assert.strictEqual(persistBadCalls, 2, 'Evergreen violation must call at most 1 targeted rewrite');
        assert.strictEqual(persistBad.evergreenValid, false, 'Still-violating rewrite must set evergreenValid=false');
        assert.deepStrictEqual(persistBad.createdFiles, [], 'evergreenValid=false must NOT write MP3s into voice_assets/features');
        assert.deepStrictEqual(listFeatureAssetMp3s(), [], 'voice_assets/features must stay empty after evergreen rejection');

        // 16B: Partial TTS failure inside a chapter immediately cleans up sibling MP3s
        tts.synthesizeParts = createFakeMp3Synthesizer({ count: 0 }, ({ idx }) => idx === 1);
        const partialTtsRes = await featureService.generateChapterNarration({
          session: maskedSession,
          chapterIndex: 0,
          isOpening: true,
          evergreen: true,
          assetFilePrefix: voiceAssets.buildFeatureFilePrefix(voiceSig, 'album:9401', 0),
          assetBucketDir: voiceAssets.getBucketDir('features'),
          assetUrlPrefix: voiceAssets.getBucketUrlPrefix('features'),
          callModel: async () =>
            JSON.stringify({
              segmentTitle: '两句测试',
              parts: ['第一句介绍木吉他音色层次。', '第二句介绍鼓组进入方式。'],
              say: '第一句介绍木吉他音色层次。第二句介绍鼓组进入方式。',
            }),
        });
        assert.strictEqual(partialTtsRes.audioComplete, false, 'Missing ttsUrl on part 1 must set audioComplete=false');
        assert.deepStrictEqual(partialTtsRes.createdFiles, []);
        assert.deepStrictEqual(listFeatureAssetMp3s(), [], 'Partial TTS failure must immediately remove sibling MP3s');

        // 16C: Chapter 2 throws -> reject persistence & clean up Chapter 0 + Chapter 1 MP3s
        tts.synthesizeParts = createFakeMp3Synthesizer({ count: 0 });
        const threeChapterAlbum = {
          album: {
            id: 9402,
            name: 'Timber Echo',
            artist: 'Amber Trio',
            publishTime: Date.UTC(2022, 2, 1),
          },
          songs: [
            { id: 64101, name: 'Part A', artist: 'Amber Trio', album: 'Timber Echo', albumId: 9402 },
            { id: 64102, name: 'Part B', artist: 'Amber Trio', album: 'Timber Echo', albumId: 9402 },
            { id: 64103, name: 'Part C', artist: 'Amber Trio', album: 'Timber Echo', albumId: 9402 },
            { id: 64104, name: 'Part D', artist: 'Amber Trio', album: 'Timber Echo', albumId: 9402 },
          ],
        };
        let failCh2Calls = 0;
        const ch2Start = await featureService.startFeature(
          { kind: 'album', id: 9402, query: 'Timber Echo' },
          {
            stateApi: state,
            netease: { getAlbum: async () => threeChapterAlbum },
            isPlayableFn: async () => true,
            runBackground: true,
            callModel: async () => {
              failCh2Calls += 1;
              if (failCh2Calls === 1) {
                return JSON.stringify({
                  segmentTitle: '开篇',
                  parts: ['2022年《Timber Echo》由《Part A》切入。'],
                  say: '2022年《Timber Echo》由《Part A》切入。',
                });
              }
              if (failCh2Calls === 2) {
                return JSON.stringify({
                  segmentTitle: '二章',
                  parts: ['接着听《Part B》和《Part C》。'],
                  say: '接着听《Part B》和《Part C》。',
                });
              }
              if (failCh2Calls === 3) {
                throw new Error('Simulated Chapter 2 LLM failure');
              }
              return JSON.stringify({
                segmentTitle: '收尾',
                parts: ['收束旅程回到日常。'],
                say: '收束旅程回到日常。',
              });
            },
          }
        );

        const ch1Ready = await waitUntil(() => failCh2Calls >= 2, 1500);
        assert.strictEqual(ch1Ready, true);
        const ch1Track = ch2Start.tracks.find((t) => t.chapterIndex === 1);
        const ch2Track = ch2Start.tracks.find((t) => t.chapterIndex === 2);
        if (ch1Track) featureService.onTrackPlayed(ch1Track);
        const ch2Failed = await waitUntil(() => failCh2Calls >= 3, 1500);
        assert.strictEqual(ch2Failed, true);
        if (ch2Track) featureService.onTrackPlayed(ch2Track);
        const ch2Settled = await waitUntil(() => failCh2Calls >= 4, 1500);
        assert.strictEqual(ch2Settled, true);
        await new Promise((r) => setTimeout(r, 40));
        assert.strictEqual(
          voiceAssets.getFeatureAsset('album:9402', voiceSig, { requireAudio: true }),
          null,
          'Chapter 2 failure must prevent saving incomplete feature to voice_assets'
        );
        const activeCh2Mp3s = listFeatureAssetMp3s();
        assert.ok(
          activeCh2Mp3s.length >= 2,
          `While feature session is active, Chapter 0 + Chapter 1 MP3s must remain protected (got ${JSON.stringify(activeCh2Mp3s)})`
        );
        featureService.endActive('cleanup');
        assert.strictEqual(
          voiceAssets.getFeatureAsset('album:9402', voiceSig, { requireAudio: true }),
          null,
          'Incomplete feature must stay absent from voice-assets-index.json after endActive'
        );
        assert.deepStrictEqual(
          listFeatureAssetMp3s(),
          [],
          'Immediately after featureService.endActive("cleanup"), uncommitted Ch 0 + Ch 1 MP3s must be cleaned up'
        );

        // 16D: isPublicModeIdle() triggers right after Ch 1 LLM before Ch 1 TTS -> aborts TTS, protects Ch 0 while active, cleans up after endActive
        let idleNow = false;
        radioEngine.isPublicModeIdle = () => idleNow;
        const idleTtsCounter = { count: 0 };
        tts.synthesizeParts = createFakeMp3Synthesizer(idleTtsCounter);
        let idleModelCalls = 0;

        await featureService.startFeature(
          { kind: 'album', id: 9403, query: 'Quiet Pier' },
          {
            stateApi: state,
            netease: {
              getAlbum: async () => ({
                album: { id: 9403, name: 'Quiet Pier', artist: 'Echo Ensemble', publishTime: Date.UTC(2023, 0, 1) },
                songs: [
                  { id: 64201, name: 'Pier One', artist: 'Echo Ensemble', album: 'Quiet Pier', albumId: 9403 },
                  { id: 64202, name: 'Pier Two', artist: 'Echo Ensemble', album: 'Quiet Pier', albumId: 9403 },
                  { id: 64203, name: 'Pier Three', artist: 'Echo Ensemble', album: 'Quiet Pier', albumId: 9403 },
                  { id: 64204, name: 'Pier Four', artist: 'Echo Ensemble', album: 'Quiet Pier', albumId: 9403 },
                ],
              }),
            },
            isPlayableFn: async () => true,
            runBackground: true,
            callModel: async () => {
              idleModelCalls += 1;
              if (idleModelCalls === 1) {
                return JSON.stringify({
                  segmentTitle: '序章',
                  parts: ['2023年 Echo Ensemble 的《Quiet Pier》从《Pier One》起笔。'],
                  say: '2023年 Echo Ensemble 的《Quiet Pier》从《Pier One》起笔。',
                });
              }
              // Flip public mode idle RIGHT during Chapter 1 LLM (before Chapter 1 TTS!)
              idleNow = true;
              return JSON.stringify({
                segmentTitle: '二章',
                parts: ['接着听《Pier Two》和《Pier Three》。'],
                say: '接着听《Pier Two》和《Pier Three》。',
              });
            },
          }
        );

        const idleDone = await waitUntil(() => idleModelCalls >= 2, 1500);
        assert.strictEqual(idleDone, true);
        await new Promise((r) => setTimeout(r, 60));
        assert.strictEqual(idleModelCalls, 2, 'isPublicModeIdle() must stop further background chapter LLM calls');
        assert.strictEqual(idleTtsCounter.count, 1, 'isPublicModeIdle() after Ch 1 LLM must block Ch 1 TTS call');
        assert.strictEqual(
          voiceAssets.getFeatureAsset('album:9403', voiceSig, { requireAudio: true }),
          null,
          'isPublicModeIdle() interruption must reject saving to voice_assets'
        );
        const activeIdleMp3s = listFeatureAssetMp3s();
        assert.ok(
          activeIdleMp3s.length >= 1,
          `While feature session is active, Chapter 0 MP3 must remain protected on idle abort (got ${JSON.stringify(activeIdleMp3s)})`
        );
        featureService.endActive('cleanup');
        assert.strictEqual(
          voiceAssets.getFeatureAsset('album:9403', voiceSig, { requireAudio: true }),
          null,
          'Idle-interrupted feature must not be saved in voice-assets-index.json after endActive'
        );
        assert.deepStrictEqual(
          listFeatureAssetMp3s(),
          [],
          'Immediately after featureService.endActive("cleanup"), uncommitted Chapter 0 MP3 must be cleaned up'
        );

        // 16E (#1): album_vinyl uses separate featureKey (album_vinyl:${id} vs album:${id}) & persists without overwriting album cache
        idleNow = false;
        const vinylAlbum = {
          album: { id: 9404, name: 'Velvet Press', artist: 'Mono Press', publishTime: Date.UTC(2021, 5, 1) },
          songs: [
            { id: 64301, name: 'Side A1', artist: 'Mono Press', album: 'Velvet Press', albumId: 9404 },
            { id: 64302, name: 'Side A2', artist: 'Mono Press', album: 'Velvet Press', albumId: 9404 },
          ],
        };
        const vinylCounter = { count: 0 };
        tts.synthesizeParts = createFakeMp3Synthesizer(vinylCounter);
        let vinylCalls = 0;
        const vinylStart = await featureService.startFeature(
          { kind: 'album_vinyl', id: 9404, query: 'Velvet Press' },
          {
            stateApi: state,
            netease: { getAlbum: async () => vinylAlbum },
            isPlayableFn: async () => true,
            runBackground: true,
            callModel: async () => {
              vinylCalls += 1;
              if (vinylCalls === 1) {
                return JSON.stringify({
                  segmentTitle: '黑胶A面',
                  parts: ['2021年 Mono Press 的黑胶《Velvet Press》从《Side A1》开转。'],
                  say: '2021年 Mono Press 的黑胶《Velvet Press》从《Side A1》开转。',
                });
              }
              return JSON.stringify({
                segmentTitle: '黑胶B面',
                parts: ['接着听《Side A2》，整张黑胶慢慢收尾。'],
                say: '接着听《Side A2》，整张黑胶慢慢收尾。',
              });
            },
          }
        );
        assert.strictEqual(vinylStart.feature?.kind, 'album_vinyl');
        const vinylCh1Done = await waitUntil(() => vinylCalls >= 2, 1500);
        assert.strictEqual(vinylCh1Done, true);
        const vinylCh1Track = vinylStart.tracks.find((t) => t.chapterIndex === 1);
        if (vinylCh1Track) featureService.onTrackPlayed(vinylCh1Track);
        const vinylSaved = await waitUntil(
          () => Boolean(voiceAssets.getFeatureAsset('album_vinyl:9404', voiceSig, { requireAudio: true })),
          1500
        );
        assert.strictEqual(vinylSaved, true, 'album_vinyl must archive under album_vinyl:<id> in voice_assets');
        assert.strictEqual(
          voiceAssets.getFeatureAsset('album:9404', voiceSig, { requireAudio: true }),
          null,
          'album_vinyl:<id> must not collide with or populate album:<id>'
        );
        assert.ok(listFeatureAssetMp3s().length >= 2, 'Saved album_vinyl MP3s must survive on disk');
        featureService.endActive('cleanup');
        assert.ok(listFeatureAssetMp3s().length >= 2, 'Committed album_vinyl MP3s must remain on disk after endActive');
      } finally {
        tts.synthesizeParts = origSynthParts;
        tts.hasApiKey = origHasApiKey;
        radioEngine.isPublicModeIdle = origIsPublicIdle;
        state.updateSettings({ djLanguage: 'zh', pinnedHost: '', ttsEnabled: false });
      }
    });

    // F17 (#20, #21, #22): feature-chapter-ready/feature-final snapshot, album_vinyl + lineage parsing, & empty musicology scarcity reminder
    await test('F17 (#20, #21, #22): chapter/final SSE carries feature snapshot, album_vinyl & lineage strip trailing 的, and empty musicology skeleton preserves scarcity reminder', async () => {
      // #21a: router.route("来一张《黑旗》的黑胶整专") -> kind: 'album_vinyl', query: '黑旗'
      const vinylRoute = router.route('来一张《黑旗》的黑胶整专');
      assert.strictEqual(vinylRoute.action, 'feature');
      assert.strictEqual(vinylRoute.kind, 'album_vinyl');
      assert.strictEqual(vinylRoute.query, '黑旗');

      // #21b: lineage feature strips trailing 的 / 的音乐 when querying searchSongs
      const searchedTerms = [];
      state.setSongs([]);
      const linRes = await featureService.startFeature(
        { kind: 'lineage', query: '从周杰伦到陶喆的血脉对照' },
        {
          stateApi: state,
          netease: {
            searchSongs: async (term) => {
              searchedTerms.push(term);
              return [
                { id: term === '周杰伦' ? 9101 : 9102, name: `Cut ${term}`, artist: term, album: 'LP' },
              ];
            },
          },
          isPlayableFn: async () => true,
          runBackground: false,
          callModel: async () =>
            JSON.stringify({
              segmentTitle: '血脉对照',
              parts: ['从周杰伦到陶喆的编曲脉络。'],
              say: '从周杰伦到陶喆的编曲脉络。',
            }),
        }
      );
      assert.strictEqual(linRes.feature?.kind, 'lineage');
      assert.deepStrictEqual(searchedTerms, ['周杰伦', '陶喆'], 'Lineage anchor parser must strip trailing 的 from 陶喆的');
      featureService.endActive('cleanup');

      // #22: empty musicology skeleton preserves 【资料稀缺提醒】 in artist prompt
      const musicology = require('../server/musicology');
      const origGetArtistMusicology = musicology.getArtistMusicology;
      const origEmit = radioEngine.emitEvent;
      const emittedEvents = [];
      radioEngine.emitEvent = (type, payload) => {
        emittedEvents.push({ type, payload });
        return origEmit(type, payload);
      };
      musicology.getArtistMusicology = async (name) => ({
        artist: name,
        wikiBio: '',
        neteaseStory: '',
        summary: '',
        origin: '',
        beginYear: null,
        tags: [],
      });

      const promptsSeen = [];
      state.setSongs([
        { id: 75001, name: 'Daily Return', artist: 'Daily Band', album: 'Daily LP' },
        { id: 75002, name: 'Daily Return 2', artist: 'Daily Band', album: 'Daily LP' },
      ]);
      try {
        let modelCallCount = 0;
        const startRes = await featureService.startFeature(
          { kind: 'artist', id: 8801, query: 'Sparse Band' },
          {
            stateApi: state,
            enableShowBible: false,
            fetchFn: async () => ({ ok: false, status: 404, json: async () => ({}) }),
            netease: {
              getArtistDesc: async () => ({ briefDesc: '', introduction: [] }),
              getArtistAlbums: async () => [
                { id: 9801, name: 'Early Sparse LP', publishTime: Date.UTC(2016, 0, 1) },
                { id: 9802, name: 'Late Sparse LP', publishTime: Date.UTC(2023, 0, 1) },
              ],
              getArtistTopSongs: async () => [
                { id: 75101, name: 'Cut One', artist: 'Sparse Band', album: 'Early Sparse LP', albumId: 9801, publishTime: Date.UTC(2016, 0, 1) },
                { id: 75102, name: 'Cut Two', artist: 'Sparse Band', album: 'Early Sparse LP', albumId: 9801, publishTime: Date.UTC(2016, 0, 1) },
                { id: 75103, name: 'Cut Three', artist: 'Sparse Band', album: 'Late Sparse LP', albumId: 9802, publishTime: Date.UTC(2023, 0, 1) },
                { id: 75104, name: 'Cut Four', artist: 'Sparse Band', album: 'Late Sparse LP', albumId: 9802, publishTime: Date.UTC(2023, 0, 1) },
              ],
              getAlbum: async (id) =>
                id === 9801
                  ? {
                      album: { id: 9801, name: 'Early Sparse LP', artist: 'Sparse Band', publishTime: Date.UTC(2016, 0, 1) },
                      songs: [
                        { id: 75101, name: 'Cut One', artist: 'Sparse Band', album: 'Early Sparse LP', albumId: 9801 },
                        { id: 75102, name: 'Cut Two', artist: 'Sparse Band', album: 'Early Sparse LP', albumId: 9801 },
                      ],
                    }
                  : {
                      album: { id: 9802, name: 'Late Sparse LP', artist: 'Sparse Band', publishTime: Date.UTC(2023, 0, 1) },
                      songs: [
                        { id: 75103, name: 'Cut Three', artist: 'Sparse Band', album: 'Late Sparse LP', albumId: 9802 },
                        { id: 75104, name: 'Cut Four', artist: 'Sparse Band', album: 'Late Sparse LP', albumId: 9802 },
                      ],
                    },
            },
            isPlayableFn: async () => true,
            runBackground: true,
            callModel: async (prompt) => {
              promptsSeen.push(prompt);
              modelCallCount += 1;
              return JSON.stringify({
                segmentTitle: `第${modelCallCount}段`,
                parts: [`围绕器乐质感聊聊第${modelCallCount}段。`],
                say: `围绕器乐质感聊聊第${modelCallCount}段。`,
              });
            },
          }
        );

        assert.ok(promptsSeen[0].includes('【资料稀缺提醒】'), 'Empty musicology skeleton must NOT suppress 【资料稀缺提醒】');

        // #20: wait for background chapter-ready, then advance to last chapter & verify feature-final carries feature snapshot
        const ch1EvtOk = await waitUntil(
          () => emittedEvents.some((e) => e.type === 'feature-chapter-ready'),
          1500
        );
        assert.strictEqual(ch1EvtOk, true, 'Expected feature-chapter-ready event');
        const lastChIdx = Math.max(0, (startRes.feature?.totalChapters || 1) - 1);
        const lastChTrack = startRes.tracks.find((t) => t.chapterIndex === lastChIdx);
        if (lastChTrack) featureService.onTrackPlayed(lastChTrack);
        const doneAll = await waitUntil(
          () => emittedEvents.some((e) => e.type === 'feature-final'),
          1500
        );
        assert.strictEqual(doneAll, true, 'Expected feature-final event');
        const chReady = emittedEvents.find((e) => e.type === 'feature-chapter-ready');
        const chFinal = emittedEvents.find((e) => e.type === 'feature-final');
        assert.ok(chReady && chReady.payload.feature && chReady.payload.feature.id === startRes.feature.id, 'feature-chapter-ready must carry feature snapshot');
        assert.ok(chReady.payload.feature.totalChapters >= 2);
        assert.ok(chFinal && chFinal.payload.feature && chFinal.payload.feature.id === startRes.feature.id, 'feature-final must carry feature snapshot');
        featureService.endActive('cleanup');
      } finally {
        musicology.getArtistMusicology = origGetArtistMusicology;
        radioEngine.emitEvent = origEmit;
      }
    });

    await test('F18 (#24): scheduleThemeWaypoints replaces stale waypoints on refill & 1-chapter dynamic feature emits feature-final with returnTracks', async () => {
      const featureService = require(path.join(ROOT, 'server', 'feature-service.js'));
      const radioEngine = require(path.join(ROOT, 'server', 'radio-engine.js'));

      // 1) scheduleThemeWaypoints deduplication across 6 -> 12 track refill
      const storedBridges = new Map();
      const deletedKeys = [];
      const origStoreBridge = radioEngine.storeBridge;
      const origDeleteBridge = radioEngine.deleteBridge;
      radioEngine.storeBridge = (k, b) => storedBridges.set(k, b);
      radioEngine.deleteBridge = (k) => {
        deletedKeys.push(k);
        storedBridges.delete(k);
      };
      try {
        const fakeSession = {
          id: 'feat_wp_24',
          title: '夜行漫游',
          host: { id: 'hean', name: '何安', language: 'zh', label: '何安' },
          settings: { ttsEnabled: false },
          themeAnchor: { playedIds: [], waypoints: [] },
        };
        const tracks6 = Array.from({ length: 6 }, (_, i) => ({
          id: String(7100 + i),
          name: `Cut ${i + 1}`,
          artist: `Artist ${i + 1}`,
        }));
        const wps6 = featureService.scheduleThemeWaypoints(fakeSession, tracks6, {
          host: fakeSession.host,
          settings: fakeSession.settings,
          runBackground: false,
        });
        assert.strictEqual(wps6.length, 2);
        fakeSession.themeAnchor.waypoints = wps6;
        const oldKeys = wps6.map((w) => w.bridgeKey);

        const tracks12 = Array.from({ length: 12 }, (_, i) => ({
          id: String(7100 + i),
          name: `Cut ${i + 1}`,
          artist: `Artist ${i + 1}`,
        }));
        const wps12 = featureService.scheduleThemeWaypoints(fakeSession, tracks12, {
          host: fakeSession.host,
          settings: fakeSession.settings,
          runBackground: false,
        });
        assert.strictEqual(wps12.length, 2, 'Refill must yield strictly 2 waypoints');
        const newKeys = new Set(wps12.map((w) => w.bridgeKey));
        for (const ok of oldKeys) {
          if (!newKeys.has(ok)) {
            assert.ok(deletedKeys.includes(ok), `Stale theme_waypoint ${ok} must be deleted on refill`);
            assert.strictEqual(storedBridges.has(ok), false);
          }
        }
        assert.strictEqual(storedBridges.size, 2, 'Store must contain only the 2 current theme_waypoint bridges');
      } finally {
        radioEngine.storeBridge = origStoreBridge;
        radioEngine.deleteBridge = origDeleteBridge;
      }

      // 2) 1-chapter dynamic feature (lineage with 1 chapter) still executes closing + emits feature-final with returnTracks
      const emitted = [];
      const origEmit = radioEngine.emitEvent;
      radioEngine.emitEvent = (type, payload) => emitted.push({ type, payload });
      try {
        const fakeState = {
          ...state,
          getSongs: () => [
            { id: '8101', name: 'Sole Anchor Song', artist: 'SoloAnchorBand', album: 'SoloAlb' },
            { id: '8102', name: 'Daily Return Cut A', artist: 'ReturnArtistA', album: 'RetAlb' },
            { id: '8103', name: 'Daily Return Cut B', artist: 'ReturnArtistB', album: 'RetAlb' },
          ],
          getSettings: () => ({ host: 'hean', ttsEnabled: false }),
          getBlocklist: () => ({ trackIds: [], artists: [] }),
        };
        const res = await featureService.startFeature(
          { kind: 'lineage', query: 'SoloAnchorBand' },
          {
            stateApi: fakeState,
            enableShowBible: false,
            allowMusicologyNetwork: false,
            isPlayableFn: async () => true,
            netease: { searchSongs: async () => [] },
            callModel: async () =>
              JSON.stringify({
                segmentTitle: '单章收尾',
                parts: ['这段单章旅程收束后，回到日常电台的夜色。'],
                say: '这段单章旅程收束后，回到日常电台的夜色。',
              }),
          }
        );
        assert.strictEqual(res.feature.totalChapters, 1, 'Expected 1-chapter dynamic feature');
        const gotFinal = await waitUntil(
          () => emitted.some((e) => e.type === 'feature-final'),
          1500
        );
        assert.strictEqual(gotFinal, true, '1-chapter dynamic feature must still emit feature-final');
        const finalEvt = emitted.find((e) => e.type === 'feature-final');
        assert.ok(
          Array.isArray(finalEvt.payload.returnTracks) && finalEvt.payload.returnTracks.length >= 1,
          '1-chapter dynamic feature-final must include returnTracks'
        );
        featureService.endActive('cleanup');
      } finally {
        radioEngine.emitEvent = origEmit;
      }
    });

    await test('F19 (Gate 2): #5 null chapterIndex/beginYear guard, #28 exitFeature excludes NetEase dislikes, #45 album_vinyl snapshot carries artist', async () => {
      const featureService = require(path.join(ROOT, 'server', 'feature-service.js'));
      const netease = require(path.join(ROOT, 'server', 'netease.js'));
      const musicology = require(path.join(ROOT, 'server', 'musicology.js'));

      // 1) #5: buildFactSheet guards beginYear/year/years via state.toFiniteOrNull(...) > 0
      const fsSrc = fs.readFileSync(path.join(ROOT, 'server', 'feature-service.js'), 'utf8');
      assert.ok(
        /function buildFactSheet[\s\S]{0,650}state\.toFiniteOrNull\(\s*card\.beginYear\s*\)[\s\S]{0,200}beginYear\s*!==\s*null\s*&&\s*beginYear\s*>\s*0/.test(
          fsSrc
        ),
        'buildFactSheet must guard card.beginYear with state.toFiniteOrNull and > 0'
      );

      // 2) #45 & #5 & #28: start album_vinyl feature -> snapshot includes artist, chapterIndex:null does NOT reset currentChapter, and exitFeature excludes NetEase disliked tracks
      const origSearchAlbums = netease.searchAlbums;
      const origGetAlbum = netease.getAlbum;
      const origChatWithDj = brain.chatWithDJ;
      const origGetMusicology = musicology.getArtistMusicology;
      netease.searchAlbums = async () => [{ id: 9912, name: 'Gate2 Vinyl' }];
      netease.getAlbum = async () => ({
        album: { id: 9912, name: 'Gate2 Vinyl', artist: 'Gate2 Vinyl Artist', publishTime: null },
        songs: [
          { id: 99121, name: 'Track One', artist: 'Gate2 Vinyl Artist', album: 'Gate2 Vinyl' },
          { id: 99122, name: 'Track Two', artist: 'Gate2 Vinyl Artist', album: 'Gate2 Vinyl' },
        ],
      });
      musicology.getArtistMusicology = async () => ({
        artist: 'Gate2 Vinyl Artist',
        beginYear: null,
        year: null,
        years: [null, 2021],
        tags: [],
        relatedArtists: [],
      });
      brain.chatWithDJ = async () => ({
        segmentTitle: '黑胶专辑',
        parts: ['这一段走进黑胶专辑。'],
        say: '这一段走进黑胶专辑。',
      });
      const prevDislikedSongs = state.getSongs();
      const signalsFile = path.join(state.DATA_DIR, 'account-signals.json');
      const prevSignalsRaw = fs.existsSync(signalsFile) ? fs.readFileSync(signalsFile, 'utf8') : null;
      try {
        state.setSongs([
          { id: 99201, name: 'Disliked Return', artist: 'Skip Artist', isLiked: false, pop: 95 },
          { id: 99202, name: 'Clean Return', artist: 'Good Artist', isLiked: true, pop: 80 },
        ]);
        fs.writeFileSync(
          signalsFile,
          JSON.stringify({
            version: 1,
            uid: null,
            updatedAt: Date.now(),
            fetchedAt: Date.now(),
            disliked: { trackIds: ['99201'], artistIds: [] },
          })
        );
        const startRes = await featureService.startFeature(
          { kind: 'album_vinyl', query: 'Gate2 Vinyl' },
          {
            stateApi: state,
            enableShowBible: false,
            allowMusicologyNetwork: false,
            isPlayableFn: async () => true,
            runBackground: false,
          }
        );
        assert.strictEqual(startRes.feature.artist, 'Gate2 Vinyl Artist', 'buildPublicSnapshot must expose album_vinyl artist');

        // Advance to chapter 1 then pass chapterIndex: null -> must NOT coerce null -> 0
        featureService.onTrackPlayed({ id: 99122, featureId: startRes.feature.id, chapterIndex: 1 });
        assert.strictEqual(featureService.getActiveSnapshot().currentChapter, 1);
        featureService.onTrackPlayed({ id: 99122, featureId: startRes.feature.id, chapterIndex: null });
        assert.strictEqual(
          featureService.getActiveSnapshot().currentChapter,
          1,
          'onTrackPlayed({ chapterIndex: null }) must NOT coerce null -> 0'
        );

        // #28: exitFeature must exclude NetEase disliked track 99201 from return tracks
        const exitRes = await featureService.exitFeature({ stateApi: state });
        assert.strictEqual(exitRes.ended, true);
        assert.strictEqual(
          exitRes.tracks.some((t) => String(t.id) === '99201'),
          false,
          'exitFeature return tracks must exclude NetEase disliked track 99201'
        );
      } finally {
        musicology.getArtistMusicology = origGetMusicology;
        netease.searchAlbums = origSearchAlbums;
        netease.getAlbum = origGetAlbum;
        brain.chatWithDJ = origChatWithDj;
        state.setSongs(prevDislikedSongs);
        if (prevSignalsRaw !== null) {
          fs.writeFileSync(signalsFile, prevSignalsRaw);
        } else if (fs.existsSync(signalsFile)) {
          fs.unlinkSync(signalsFile);
        }
        featureService.endActive('cleanup');
      }
    });

    // F20 (#11, #12, #13, #14): local-first artist chapters, >=2 track backfill & 1-track rejection without poisoning voice_assets,
    // plus featureId/chapterIndex tagging & abort guard on background emissions
    await test('F20 (#11,#12,#13,#14): local-first artist backfill, 1-track rejection, chapter tagging & abort emission guard', async () => {
      // 1. #11 & #13: buildArtistChapters prioritizes local library track for matching era & backfills >=2 playable tracks
      const localTrack = {
        id: 61001,
        name: '本地早年代表作',
        artist: '回声乐队',
        album: 'Debut Era',
        albumId: 610,
        isLiked: true,
        pop: 88,
      };
      const remoteTop = {
        id: 61002,
        name: '线上新代表作',
        artist: '回声乐队',
        album: 'Late Era',
        albumId: 611,
        pop: 92,
      };
      const chBackfilled = await featureService.buildArtistChapters({
        albums: [{ id: 610, name: 'Debut Era', publishTime: Date.UTC(2015, 0, 1) }],
        topSongs: [remoteTop],
        localSongs: [localTrack],
        artistName: '回声乐队',
        getAlbumFn: async () => ({ songs: [localTrack] }),
        isPlayableFn: async () => true,
      });
      assert.ok(chBackfilled.length >= 2, `Expected >= 2 chapters after backfill, got ${chBackfilled.length}`);
      assert.strictEqual(chBackfilled[0].tracks[0].id, 61001, 'Local library track must take priority in matching era');
      assert.strictEqual(chBackfilled[1].tracks[0].id, 61002, 'Backfill must supplement >= 2 playable tracks');

      // 2. #13: true 1-track artist fails cleanly with playable_tracks_insufficient and leaves voice_assets untouched
      const prevFeaturesCount = (voiceAssets.listCachedFeatures?.() || []).length;
      const singleRes = await featureService.startFeature(
        { kind: 'artist', query: 'SoloOneTrackBand' },
        {
          netease: {
            searchArtists: async () => [{ id: 61999, name: 'SoloOneTrackBand' }],
            getArtistDesc: async () => ({ briefDesc: '独立乐队简介。', introduction: [] }),
            getArtistAlbums: async () => [{ id: 620, name: 'Only EP', publishTime: Date.UTC(2022, 0, 1) }],
            getArtistTopSongs: async () => [
              { id: 62001, name: 'Only Playable Cut', artist: 'SoloOneTrackBand', album: 'Only EP', albumId: 620 },
            ],
            getAlbum: async () => ({ songs: [] }),
            searchSongs: async () => [],
          },
          isPlayableFn: async () => true,
          runBackground: false,
          allowMusicologyNetwork: false,
        }
      );
      assert.strictEqual(singleRes.notFound, true, '1-track artist feature must fail cleanly');
      assert.strictEqual(singleRes.error, 'playable_tracks_insufficient');
      assert.strictEqual(
        (voiceAssets.listCachedFeatures?.() || []).length,
        prevFeaturesCount,
        'Rejected 1-track artist must NOT save anything to voice_assets'
      );

      // 3. #14: all chapters carry { featureId, chapterIndex } and preempted session cancels background emissions
      const emittedEvents = [];
      const origEmitEvent = radioEngine.emitEvent;
      let bgGateResolve = null;
      const bgGate = new Promise((resolve) => {
        bgGateResolve = resolve;
      });
      radioEngine.emitEvent = (name, payload) => {
        emittedEvents.push({ name, payload });
        if (typeof origEmitEvent === 'function') return origEmitEvent(name, payload);
      };
      try {
        let callIdx = 0;
        const twoTrackRes = await featureService.startFeature(
          { kind: 'album', id: 63000, query: 'Two Track Album' },
          {
            netease: {
              getAlbum: async () => ({
                album: { id: 63000, name: 'Two Track Album', artist: 'Tag Band', publishTime: Date.UTC(2023, 0, 1) },
                songs: [
                  { id: 63001, name: 'Cut One', artist: 'Tag Band', album: 'Two Track Album', albumId: 63000 },
                  { id: 63002, name: 'Cut Two', artist: 'Tag Band', album: 'Two Track Album', albumId: 63000 },
                ],
              }),
            },
            isPlayableFn: async () => true,
            runBackground: true,
            enableShowBible: false,
            allowMusicologyNetwork: false,
            callModel: async () => {
              callIdx += 1;
              if (callIdx >= 3) {
                await bgGate;
              }
              return JSON.stringify({
                segmentTitle: `第 ${callIdx} 句`,
                parts: ['2023年的《Two Track Album》，沿着专辑顺序往前听。'],
              });
            },
          }
        );
        assert.ok(twoTrackRes.feature && twoTrackRes.feature.id);
        assert.strictEqual(twoTrackRes.tracks.length, 2);
        assert.strictEqual(twoTrackRes.tracks[0].featureId, twoTrackRes.feature.id);
        assert.strictEqual(twoTrackRes.tracks[0].chapterIndex, 0);
        assert.strictEqual(twoTrackRes.tracks[1].featureId, twoTrackRes.feature.id);
        assert.strictEqual(twoTrackRes.tracks[1].chapterIndex, 1);
        // Preempt while Chapter 2 background LLM is blocked, then unblock background promise
        featureService.endActive('preempted');
        if (bgGateResolve) bgGateResolve();
        await new Promise((r) => setTimeout(r, 30));
        const leaked = emittedEvents.filter(
          (e) =>
            (e.name === 'feature-chapter-ready' || e.name === 'feature-final') &&
            e.payload?.featureId === twoTrackRes.feature.id
        );
        assert.strictEqual(leaked.length, 0, 'Aborted/preempted feature must not emit background chapter/final events');
      } finally {
        radioEngine.emitEvent = origEmitEvent;
        featureService.endActive('cleanup');
      }
    });
  } finally {
    if (radioEngine) {
      if (hadOrigGetOrCreateStinger) {
        radioEngine.getOrCreateStinger = origGetOrCreateStinger;
      } else {
        delete radioEngine.getOrCreateStinger;
      }
    }
    if (audioCache && origPreloadTracks) {
      audioCache.preloadTracks = origPreloadTracks;
    }
    if (voiceAssets && typeof voiceAssets.resetForTests === 'function') {
      voiceAssets.resetForTests();
    }
    for (const id of modsToReset) delete require.cache[id];
    if (prevDataEnv === undefined) delete process.env.CHRISFM_DATA_DIR;
    else process.env.CHRISFM_DATA_DIR = prevDataEnv;
    if (prevBgEnv === undefined) delete process.env.CHRISFM_DISABLE_BACKGROUND;
    else process.env.CHRISFM_DISABLE_BACKGROUND = prevBgEnv;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(`\nAll ${passed} feature tests passed!`);
}

run().catch((err) => {
  console.error('\n[FAIL]', err);
  process.exit(1);
});
