const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');

async function run() {
  let passed = 0;
  async function test(name, fn) {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  }

  console.log('Running feature, artist-bio & theme_set test suite (F1-F10)...');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrisfm-feat-'));
  const prevDataEnv = process.env.CHRISFM_DATA_DIR;
  const prevBgEnv = process.env.CHRISFM_DISABLE_BACKGROUND;

  const modsToReset = [
    'server/state.js',
    'server/radio-engine.js',
    'server/feature-service.js',
    'server/artist-bio.js',
    'server/router.js',
    'server/brain.js',
  ].map((rel) => require.resolve(path.join(ROOT, rel)));

  try {
    process.env.CHRISFM_DATA_DIR = tmpDir;
    process.env.CHRISFM_DISABLE_BACKGROUND = '1';
    for (const id of modsToReset) delete require.cache[id];

    const state = require(path.join(ROOT, 'server', 'state.js'));
    const radioEngine = require(path.join(ROOT, 'server', 'radio-engine.js'));
    const featureService = require(path.join(ROOT, 'server', 'feature-service.js'));
    const artistBio = require(path.join(ROOT, 'server', 'artist-bio.js'));
    const router = require(path.join(ROOT, 'server', 'router.js'));
    const brain = require(path.join(ROOT, 'server', 'brain.js'));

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

      // 4. feature-service injects live studio clock AND uses English prompt branch for English hosts
      state.updateSettings({ djLanguage: 'en', pinnedHost: 'tim', ttsEnabled: false });
      let capturedEnPrompt = '';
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
            capturedEnPrompt = prompt;
            return JSON.stringify({
              segmentTitle: 'Morning Glass Opening',
              parts: ['Recorded in 2018, Clean Band opened Morning Glass with Daylight.'],
              say: 'Recorded in 2018, Clean Band opened Morning Glass with Daylight.',
            });
          },
        }
      );
      assert.ok(enRes && enRes.feature);
      assert.ok(capturedEnPrompt.includes('Live Studio Clock'), 'English feature prompt must inject live studio clock');
      assert.ok(capturedEnPrompt.includes('Output strictly valid JSON only'), 'English host must use English feature prompt branch');
      await featureService.exitFeature();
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
  } finally {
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
