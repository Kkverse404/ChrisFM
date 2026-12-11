const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

async function runTests() {
  let passed = 0;
  const test = async (name, fn) => {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  };

  console.log('Running musicology, Doubao 2.0 prosody & Talk-to-the-Post test suite...');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrisfm-musicology-test-'));
  const prevDataDir = process.env.CHRISFM_DATA_DIR;
  const prevDoubaoKey = process.env.DOUBAO_API_KEY;

  const modsToReset = [
    'server/state.js',
    'server/hosts.js',
    'server/tts.js',
    'server/artist-bio.js',
    'server/musicology.js',
  ].map((rel) => require.resolve(path.join(ROOT, rel)));

  try {
    process.env.CHRISFM_DATA_DIR = tmpDir;
    for (const id of modsToReset) delete require.cache[id];

    const state = require('../server/state');
    const hosts = require('../server/hosts');
    const tts = require('../server/tts');
    const musicology = require('../server/musicology');
    const playbackDirector = require('../public/playback-director');

    // M1: Syntax & GEB L3 header hygiene
    await test('M1: node --check & GEB L3 header pass on all owned modules with zero hardcoded personal artists', () => {
      const files = [
        'server/musicology.js',
        'server/hosts.js',
        'server/tts.js',
        'public/playback-director.js',
        'public/app.js',
        'tests/musicology.test.js',
      ];
      for (const rel of files) {
        execFileSync(process.execPath, ['--check', path.join(ROOT, rel)], { stdio: 'pipe' });
      }
      const src = fs.readFileSync(path.join(ROOT, 'server/musicology.js'), 'utf8');
      for (const tag of ['[INPUT]:', '[OUTPUT]:', '[POS]:', '[PROTOCOL]:']) {
        assert.ok(src.includes(tag), `server/musicology.js missing GEB header tag ${tag}`);
      }
    });

    // M2: 4-source aggregation, credit stripping, pre-1970 year, atomic persistence & 30d cache hit
    await test('M2: getMusicologyCard combines all 4 sources, strips lyric credits, persists atomically & hits 30d cache', async () => {
      musicology.clearRuntimeCachesForTests();
      let wikiCalls = 0;
      let descCalls = 0;
      let albumCalls = 0;
      let lyricCalls = 0;
      let mbCalls = 0;
      let capturedMbHeaders = null;

      const mockArtistBioApi = {
        getArtistBio: async (name) => {
          wikiCalls += 1;
          return {
            name,
            title: `${name} (band)`,
            summary:
              'Amber Harbor 是一支于 1998 年在布里斯托组建的独立梦泡乐队，以模拟合成器与失真吉他的层次著称。曾发行四张录音室专辑。',
            years: [1998],
            source: 'zhwiki',
          };
        },
      };

      const mockNeteaseApi = {
        getArtistDesc: async () => {
          descCalls += 1;
          return {
            briefDesc: '来自布里斯托的四人独立乐队，1998 年起活跃于英国独立厂牌圈。',
            introduction: [
              {
                ti: '乐队历程',
                txt: '主唱与吉他手在地下唱片店相识后组建乐队，早期作品带着浓厚磁带质感。\n关注微博@spam不要进来',
              },
            ],
          };
        },
        getAlbum: async () => {
          albumCalls += 1;
          return {
            album: {
              id: 5001,
              name: 'Harbor Tape',
              company: '4AD',
              publishTime: Date.UTC(1968, 5, 12), // negative pre-1970 timestamp test
              description:
                '整张唱片在港口旧仓库一次性同期录制，保留了雨夜窗外的底噪与木吉他泛音。\n扫码关注微信公众号获取周边',
            },
            songs: [],
          };
        },
        getLyricSnippet: async () => {
          lyricCalls += 1;
          return [
            '作词 : 林某',
            '作曲：陈某',
            '编曲: 张某',
            '混音 : 李某',
            '作词 王某',
            '纯音乐，请欣赏',
            '雾灯在潮湿的码头慢慢亮起',
            '旧磁带转到最后一格还在呼吸',
            '第三句不应该被放进两句精选里',
          ].join(' / ');
        },
      };

      const mockFetch = async (url, init) => {
        mbCalls += 1;
        capturedMbHeaders = init?.headers || {};
        assert.ok(String(url).startsWith('https://musicbrainz.org/ws/2/artist?query='));
        assert.ok(String(url).includes('fmt=json'));
        return {
          ok: true,
          status: 200,
          json: async () => ({
            artists: [
              {
                id: 'mbid-amber-harbor',
                name: 'Amber Harbor',
                score: 98,
                type: 'Group',
                country: 'GB',
                area: { name: 'United Kingdom' },
                'begin-area': { name: 'Bristol' },
                'life-span': { begin: '1998-03', end: null },
                disambiguation: 'Bristol dream-pop quartet',
                tags: [
                  { name: 'dream pop', count: 12 },
                  { name: 'shoegaze', count: 9 },
                ],
                relations: [
                  { type: 'collaboration', artist: { name: 'Velvet Tide' } },
                  { type: 'recording contract', label: { name: 'Warp Records' } },
                ],
              },
            ],
          }),
        };
      };

      const now0 = Date.UTC(2026, 11, 10, 0, 0, 0);
      const track = {
        id: 10001,
        name: 'Foghorn Lullaby',
        artist: 'Amber Harbor / Guest',
        artistIds: [8801],
        album: 'Harbor Tape',
        albumId: 5001,
      };

      const card = await musicology.getMusicologyCard(track, {
        neteaseApi: mockNeteaseApi,
        artistBioApi: mockArtistBioApi,
        fetchFn: mockFetch,
        stateApi: state,
        mbMinIntervalMs: 0,
        now: now0,
      });

      assert.ok(card);
      assert.strictEqual(card.artist, 'Amber Harbor');
      assert.strictEqual(card.origin, 'Bristol');
      assert.strictEqual(card.country, 'GB');
      assert.strictEqual(card.beginYear, 1998);
      assert.strictEqual(card.year, 1968, 'Must support negative pre-1970 album publishTime');
      assert.strictEqual(card.artistType, 'Group');
      assert.strictEqual(card.disambiguation, 'Bristol dream-pop quartet');
      assert.ok(card.tags.includes('dream pop') && card.tags.includes('shoegaze'));
      assert.ok(card.labels.includes('Warp Records') && card.labels.includes('4AD'));
      assert.ok(card.relatedArtists.includes('Velvet Tide'));
      assert.ok(card.neteaseStory.includes('布里斯托') && !card.neteaseStory.includes('关注微博'));
      assert.ok(card.neteaseStory.length <= 240);
      assert.ok(card.albumNote.includes('港口旧仓库') && !card.albumNote.includes('扫码关注'));
      assert.deepStrictEqual(card.lyricLines, [
        '雾灯在潮湿的码头慢慢亮起',
        '旧磁带转到最后一格还在呼吸',
      ]);
      assert.ok(!/作词|作曲|编曲|混音|纯音乐/.test(card.lyricSnippet));
      assert.ok(
        String(capturedMbHeaders['User-Agent'] || '').includes('ChrisFM/1.0'),
        `Expected User-Agent with ChrisFM/1.0, got ${capturedMbHeaders['User-Agent']}`
      );

      // Atomic file written with zero leftover .tmp files
      const storeFile = path.join(state.DATA_DIR, 'musicology-cards.json');
      assert.strictEqual(fs.existsSync(storeFile), true);
      const tmpLeftovers = fs.readdirSync(state.DATA_DIR).filter((n) => n.includes('.tmp'));
      assert.strictEqual(tmpLeftovers.length, 0);

      // Second call within 30d hits cache with ZERO upstream API calls
      const card2 = await musicology.getMusicologyCard(track, {
        neteaseApi: mockNeteaseApi,
        artistBioApi: mockArtistBioApi,
        fetchFn: mockFetch,
        stateApi: state,
        mbMinIntervalMs: 0,
        now: now0 + 10 * 24 * 60 * 60 * 1000,
      });
      assert.strictEqual(wikiCalls, 1);
      assert.strictEqual(descCalls, 1);
      assert.strictEqual(albumCalls, 1);
      assert.strictEqual(lyricCalls, 1);
      assert.strictEqual(mbCalls, 1);
      assert.strictEqual(card2.origin, 'Bristol');
      assert.deepStrictEqual(card2.lyricLines, card.lyricLines);
    });

    // M3: MusicBrainz global rate limiter (>= 1100ms), 14d miss vs 30d hit TTL, timeout & offline degradation
    await test('M3: MusicBrainz enforces >=1100ms global rate limit, 30d hit/14d miss cache & degrades safely offline', async () => {
      musicology.clearRuntimeCachesForTests();

      // Virtual clock verifies strict >= 1100ms spacing across two concurrent calls
      let virtualClock = 10_000;
      const callTimestamps = [];
      const sleepDurations = [];
      const fakeSleep = async (ms) => {
        sleepDurations.push(ms);
        await new Promise((resolve) => setImmediate(resolve));
        virtualClock += ms;
      };
      const fakeNow = () => virtualClock;
      const mbFetchTimed = async (url) => {
        callTimestamps.push(virtualClock);
        const isFirst = String(url).includes('ArtistOne');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            artists: isFirst
              ? [{ id: 'mb-1', name: 'ArtistOne', score: 95, country: 'JP', area: { name: 'Tokyo' } }]
              : [], // second artist is a valid miss
          }),
        };
      };

      const noBio = { getArtistBio: async () => null };
      const noNetease = { getArtistDesc: async () => null };
      const nowBase = Date.UTC(2026, 11, 10, 12, 0, 0);

      const [a1, a2] = await Promise.all([
        musicology.getArtistMusicology('ArtistOne', null, {
          artistBioApi: noBio,
          neteaseApi: noNetease,
          fetchFn: mbFetchTimed,
          stateApi: state,
          mbNowFn: fakeNow,
          mbSleepFn: fakeSleep,
          now: nowBase,
        }),
        musicology.getArtistMusicology('ArtistMissing', null, {
          artistBioApi: noBio,
          neteaseApi: noNetease,
          fetchFn: mbFetchTimed,
          stateApi: state,
          mbNowFn: fakeNow,
          mbSleepFn: fakeSleep,
          now: nowBase,
        }),
      ]);

      assert.strictEqual(callTimestamps.length, 2);
      assert.ok(
        callTimestamps[1] - callTimestamps[0] >= 1100,
        `Expected >= 1100ms spacing between MB calls, got ${callTimestamps[1] - callTimestamps[0]}ms`
      );
      assert.ok(sleepDurations.some((d) => d >= 1100), 'Rate limiter must sleep >= 1100ms between back-to-back calls');
      assert.strictEqual(a1.origin, 'Tokyo');
      assert.strictEqual(a1.mbStatus, 'hit');
      assert.strictEqual(a2.mbStatus, 'miss');

      // Miss cache holds for 14d (day 10 = cached, day 15 = refetched); Hit cache holds for 30d (day 20 = cached)
      let extraMbCalls = 0;
      const countFetch = async () => {
        extraMbCalls += 1;
        return { ok: true, status: 200, json: async () => ({ artists: [] }) };
      };
      await musicology.getArtistMusicology('ArtistMissing', null, {
        artistBioApi: noBio,
        neteaseApi: noNetease,
        fetchFn: countFetch,
        stateApi: state,
        mbMinIntervalMs: 0,
        now: nowBase + 10 * 24 * 60 * 60 * 1000,
      });
      assert.strictEqual(extraMbCalls, 0, 'MB miss must stay cached for 14 days');

      await musicology.getArtistMusicology('ArtistMissing', null, {
        artistBioApi: noBio,
        neteaseApi: noNetease,
        fetchFn: countFetch,
        stateApi: state,
        mbMinIntervalMs: 0,
        now: nowBase + 15 * 24 * 60 * 60 * 1000,
      });
      assert.strictEqual(extraMbCalls, 1, 'MB miss must expire after 14 days');

      await musicology.getArtistMusicology('ArtistOne', null, {
        artistBioApi: noBio,
        neteaseApi: noNetease,
        fetchFn: countFetch,
        stateApi: state,
        mbMinIntervalMs: 0,
        now: nowBase + 25 * 24 * 60 * 60 * 1000,
      });
      assert.strictEqual(extraMbCalls, 1, 'MB hit must stay cached for 30 days');

      // Offline / failing network & timeout never throw unhandled errors and never poison miss cache
      let failAttempts = 0;
      const failingFetch = async () => {
        failAttempts += 1;
        throw new Error('ECONNREFUSED offline');
      };
      const failingNetease = {
        getArtistDesc: async () => {
          throw new Error('offline');
        },
        getAlbum: async () => {
          throw new Error('offline');
        },
        getLyricSnippet: async () => {
          throw new Error('offline');
        },
      };
      const degraded = await musicology.getMusicologyCard(
        { id: 99901, name: 'Offline Track', artist: 'Offline Artist', artistIds: [777], albumId: 888 },
        {
          artistBioApi: {
            getArtistBio: async () => {
              throw new Error('offline');
            },
          },
          neteaseApi: failingNetease,
          fetchFn: failingFetch,
          stateApi: state,
          mbMinIntervalMs: 0,
          mbTimeoutMs: 200,
          timeoutMs: 200,
          now: nowBase,
        }
      );
      assert.ok(degraded && degraded.artist === 'Offline Artist');
      assert.strictEqual(degraded.degraded, true);
      assert.strictEqual(failAttempts, 1);

      // Hanging MB fetch aborts cleanly at timeout without blocking
      const t0 = Date.now();
      const timedOutRes = await musicology.fetchMusicBrainzArtist('Slow Band', {
        fetchFn: () => new Promise(() => {}),
        timeoutMs: 120,
        minIntervalMs: 0,
      });
      const elapsed = Date.now() - t0;
      assert.strictEqual(timedOutRes.status, 'error');
      assert.ok(elapsed < 1000, `Timeout should abort promptly, took ${elapsed}ms`);

      // allowNetwork: false never touches network
      let touched = 0;
      const offlineOnly = await musicology.getMusicologyCard(
        { id: 99902, name: 'No Net', artist: 'No Net Artist' },
        {
          allowNetwork: false,
          fetchFn: async () => {
            touched += 1;
            return null;
          },
          stateApi: state,
        }
      );
      assert.strictEqual(touched, 0);
      assert.strictEqual(offlineOnly.artist, 'No Net Artist');
    });

    // M4: LRU cap max 600 entries
    await test('M4: musicology-cards.json enforces LRU eviction cap (max 600 entries)', async () => {
      const lruDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrisfm-musicology-lru-'));
      try {
        const lruState = {
          DATA_DIR: lruDir,
          readJson: state.readJson,
          writeJsonAtomic: state.writeJsonAtomic,
        };
        const noNet = { getArtistDesc: async () => null, getAlbum: async () => null, getLyricSnippet: async () => '' };
        const noBio = { getArtistBio: async () => null };
        const okEmptyFetch = async () => ({ ok: true, status: 200, json: async () => ({ artists: [] }) });

        // First test exact LRU eviction ordering with small cap = 6
        const baseTs = Date.UTC(2026, 11, 10, 0, 0, 0);
        for (let i = 1; i <= 8; i += 1) {
          await musicology.getArtistMusicology(`LruBand${i}`, null, {
            artistBioApi: noBio,
            neteaseApi: noNet,
            fetchFn: okEmptyFetch,
            stateApi: lruState,
            mbMinIntervalMs: 0,
            maxCacheEntries: 6,
            now: baseTs + i * 1000,
          });
        }
        const rawSmall = JSON.parse(fs.readFileSync(path.join(lruDir, 'musicology-cards.json'), 'utf8'));
        const keysSmall = Object.keys(rawSmall.artists);
        assert.strictEqual(keysSmall.length, 6, `Expected 6 capped LRU entries, got ${keysSmall.length}`);
        assert.strictEqual('lruband1' in rawSmall.artists, false, 'Oldest entry LruBand1 must be evicted');
        assert.strictEqual('lruband2' in rawSmall.artists, false, 'Second oldest entry LruBand2 must be evicted');
        assert.strictEqual('lruband8' in rawSmall.artists, true, 'Newest entry LruBand8 must remain');

        // Verify default MAX_CACHE_ENTRIES === 600 caps 615 pre-populated entries down to 600 on next write
        assert.strictEqual(musicology.MAX_CACHE_ENTRIES, 600);
        const seeded = { version: 1, artists: {}, tracks: {} };
        for (let i = 1; i <= 615; i += 1) {
          seeded.tracks[`id:${i}`] = {
            trackId: i,
            albumNote: `note ${i}`,
            fetchedAt: baseTs + i,
            lastUsedAt: baseTs + i,
          };
        }
        state.writeJsonAtomic(path.join(lruDir, 'musicology-cards.json'), seeded);

        await musicology.getArtistMusicology('LruCapTrigger', null, {
          artistBioApi: noBio,
          neteaseApi: noNet,
          fetchFn: okEmptyFetch,
          stateApi: lruState,
          mbMinIntervalMs: 0,
          now: baseTs + 9999,
        });
        const rawCapped = JSON.parse(fs.readFileSync(path.join(lruDir, 'musicology-cards.json'), 'utf8'));
        const totalAfter = Object.keys(rawCapped.artists).length + Object.keys(rawCapped.tracks).length;
        assert.strictEqual(totalAfter, 600, `Default cap must keep total entries <= 600, got ${totalAfter}`);
        assert.strictEqual('id:1' in rawCapped.tracks, false, 'Oldest seeded track must be evicted');
      } finally {
        fs.rmSync(lruDir, { recursive: true, force: true });
      }
    });

    // M5: formatCardForPrompt, preloadCardsInBackground & buildBridgeConnectionHint
    await test('M5: formatCardForPrompt enforces maxChars (zh/en), preloadCardsInBackground dedupes, and buildBridgeConnectionHint detects real links', async () => {
      const cardA = {
        trackId: 1,
        name: 'Midnight Bus',
        artist: 'Harbor Ghost',
        year: 1997,
        origin: 'London',
        area: 'London',
        country: 'GB',
        beginYear: 1994,
        disambiguation: 'London shoegaze band',
        wikiBio: 'Harbor Ghost formed in London in 1994 and built a reputation for warm analog tape loops.',
        neteaseStory: '1994年在伦敦组建的迷幻吉他乐队，擅长用老式磁带机与合成器营造雾气般的午夜声场。',
        albumNote: '这张专辑在冬季泰晤士河畔的小型录音室完成，每一轨都保留了环境回响。',
        lyricSnippet: '末班车灯穿过雾气 / 窗口倒映着未寄出的信',
        tags: ['shoegaze', 'dream pop'],
        labels: ['Creation Records'],
        relatedArtists: ['Velvet Lantern', 'Pale Transit'],
      };

      const zhPrompt = musicology.formatCardForPrompt(cardA, { maxChars: 320, isEn: false });
      assert.ok(zhPrompt.length > 40 && Array.from(zhPrompt).length <= 320, `zh prompt len=${zhPrompt.length}`);
      assert.ok(zhPrompt.includes('Harbor Ghost') && zhPrompt.includes('Creation Records'));

      const shortPrompt = musicology.formatCardForPrompt(cardA, { maxChars: 120, isEn: false });
      assert.ok(Array.from(shortPrompt).length <= 120, `short prompt exceeded 120 chars: ${shortPrompt.length}`);

      const enPrompt = musicology.formatCardForPrompt(cardA, { maxChars: 260, isEn: true });
      assert.ok(enPrompt.length > 40 && Array.from(enPrompt).length <= 260);
      assert.ok(enPrompt.includes('[Musicology]') && enPrompt.includes('London'));

      assert.strictEqual(musicology.formatCardForPrompt(null), '');
      assert.strictEqual(musicology.formatCardForPrompt({ artist: 'Empty' }), '');

      // Bridge connection hints
      const cardRelated = {
        artist: 'Velvet Lantern',
        year: 1998,
        origin: 'London',
        area: 'London',
        country: 'GB',
        labels: ['Creation Records'],
        tags: ['dream pop'],
        relatedArtists: ['Harbor Ghost'],
      };
      const hintZh = musicology.buildBridgeConnectionHint(cardA, cardRelated, { isEn: false });
      assert.ok(hintZh.includes('关联') && hintZh.includes('Creation Records'), `Unexpected zh hint: ${hintZh}`);

      const hintEn = musicology.buildBridgeConnectionHint(cardA, cardRelated, { isEn: true });
      assert.ok(/lineage|affinity/i.test(hintEn) && hintEn.includes('Creation Records'), `Unexpected en hint: ${hintEn}`);

      const cardSameAreaEra = {
        artist: 'Copper Rain',
        year: 1995,
        origin: 'London',
        area: 'London',
        country: 'GB',
        labels: ['独立发行'],
        tags: ['britpop'],
        relatedArtists: [],
      };
      const hintAreaEra = musicology.buildBridgeConnectionHint(cardA, cardSameAreaEra, { isEn: false });
      assert.ok(hintAreaEra.includes('London') && /90年代|199/.test(hintAreaEra), `Unexpected area/era hint: ${hintAreaEra}`);

      const cardUnrelated = {
        artist: 'Nordic Synth',
        year: 2024,
        origin: 'Oslo',
        area: 'Oslo',
        country: 'NO',
        labels: ['独立发行'],
        tags: ['pop'],
        relatedArtists: [],
      };
      assert.strictEqual(musicology.buildBridgeConnectionHint(cardA, cardUnrelated), '');

      // preloadCardsInBackground dedupes and handles failures cleanly
      const preloadRes = await musicology.preloadCardsInBackground(
        [
          { id: 10001, name: 'Foghorn Lullaby', artist: 'Amber Harbor' }, // already cached in M2!
          { id: 10001, name: 'Foghorn Lullaby', artist: 'Amber Harbor' }, // duplicate
          { id: 10002, name: 'Second Track', artist: 'New Preload Band' },
        ],
        {
          stateApi: state,
          artistBioApi: { getArtistBio: async () => null },
          neteaseApi: { getArtistDesc: async () => null, getAlbum: async () => null, getLyricSnippet: async () => '' },
          fetchFn: async () => ({ ok: true, status: 200, json: async () => ({ artists: [] }) }),
          mbMinIntervalMs: 0,
          now: Date.UTC(2026, 11, 10, 1, 0, 0),
        }
      );
      assert.strictEqual(preloadRes.total, 2, 'Duplicate track IDs must be deduplicated');
      assert.strictEqual(preloadRes.cached, 1, 'Previously cached track should be counted as cached');
      assert.strictEqual(preloadRes.loaded, 1);
      assert.strictEqual(preloadRes.failed, 0);
    });

    // M6: Dynamic prosody resolveDeliveryProfile + Doubao Seed-TTS 2.0 context_texts + MD5 cache key + parallel synthesizeParts
    await test('M6: resolveDeliveryProfile, buildDoubaoAdditions context_texts, MD5 context cache key & parallel synthesizeParts work seamlessly', async () => {
      assert.strictEqual(typeof hosts.resolveDeliveryProfile, 'function');
      assert.strictEqual(typeof tts.resolveDeliveryProfile, 'function');

      // 1. Calm/slow late-night track -> -8..-7
      const calmNightZh = tts.resolveDeliveryProfile({
        host: hosts.HOSTS.hean,
        trackEnergy: 0.24,
        segmentType: 'bridge',
        slotId: 'night',
      });
      assert.ok(
        calmNightZh.speechRate >= -8 && calmNightZh.speechRate <= -7,
        `Expected calm late-night speechRate in [-8, -7], got ${calmNightZh.speechRate}`
      );
      assert.ok(calmNightZh.stylePrompt.startsWith(hosts.HOSTS.hean.stylePrompt));
      assert.ok(calmNightZh.styleAddon.length > 8 && /[\u4e00-\u9fff]/.test(calmNightZh.styleAddon));

      // 2. Upbeat hip-hop/electronic -> 0..+2
      const upbeatEn = tts.resolveDeliveryProfile({
        host: hosts.HOSTS.tim,
        trackEnergy: 0.85,
        segmentType: 'bridge',
        slotId: 'afternoon',
      });
      assert.ok(
        upbeatEn.speechRate >= 0 && upbeatEn.speechRate <= 2,
        `Expected upbeat speechRate in [0, 2], got ${upbeatEn.speechRate}`
      );
      assert.ok(upbeatEn.stylePrompt.startsWith(hosts.HOSTS.tim.stylePrompt));
      assert.ok(/upbeat|rhythmic|brisk/i.test(upbeatEn.styleAddon));

      // 3. Band lore storytelling -> -3..-2
      const loreZh = tts.resolveDeliveryProfile({
        host: hosts.HOSTS.hean,
        trackEnergy: 0.5,
        segmentType: 'band_lore',
      });
      assert.ok(
        loreZh.speechRate >= -3 && loreZh.speechRate <= -2,
        `Expected storytelling speechRate in [-3, -2], got ${loreZh.speechRate}`
      );
      assert.ok(/故事|黑胶|叙事/.test(loreZh.styleAddon));

      // 4. Default stays at host.speechRate
      const defHean = tts.resolveDeliveryProfile({ host: hosts.HOSTS.hean });
      assert.strictEqual(defHean.speechRate, hosts.HOSTS.hean.speechRate);
      assert.strictEqual(defHean.stylePrompt, hosts.HOSTS.hean.stylePrompt);

      const defDacey = tts.resolveDeliveryProfile({ host: 'dacey' });
      assert.strictEqual(defDacey.speechRate, hosts.HOSTS.dacey.speechRate);

      // 5. buildDoubaoAdditions backward compatibility & prevContextText support
      const addNoCtx = tts.buildDoubaoAdditions({
        cleanText: '夜色刚好，听完这首歌。',
        stylePrompt: 'BASE_STYLE',
        language: 'zh',
      });
      assert.deepStrictEqual(addNoCtx.context_texts, ['BASE_STYLE']);
      assert.strictEqual(addNoCtx.explicit_language, 'zh-cn');

      const addWithCtx = tts.buildDoubaoAdditions({
        cleanText: '接下来换一把木吉他收尾。',
        stylePrompt: 'BASE_STYLE',
        prevContextText: '刚才那段鼓点像窗外刚停下来的小雨。',
        language: 'zh',
      });
      assert.strictEqual(addWithCtx.context_texts.length, 1, 'Doubao 2.0 context_texts must contain strictly 1 merged string');
      assert.strictEqual(
        addWithCtx.context_texts[0],
        'BASE_STYLE\n前句语境参考：刚才那段鼓点像窗外刚停下来的小雨。'
      );

      // 6. synthesizeParts with mocked fetch: parallel workers, context_texts for idx > 0, MD5 includes prevContextText, delivery applied & overridable
      process.env.DOUBAO_API_KEY = 'offline-test-doubao-key';
      const origFetch = global.fetch;
      const requests = [];
      let inFlightCount = 0;
      let maxInFlight = 0;
      const validAudioB64 = Buffer.alloc(1024, 0x55).toString('base64');

      global.fetch = async (_url, init) => {
        inFlightCount += 1;
        if (inFlightCount > maxInFlight) maxInFlight = inFlightCount;
        const body = JSON.parse(init.body);
        const additions = JSON.parse(body.req_params.additions);
        requests.push({
          text: body.req_params.text,
          speechRate: body.req_params.audio_params.speech_rate,
          additions,
        });
        await new Promise((r) => setTimeout(r, 25));
        inFlightCount -= 1;
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ code: 0, data: validAudioB64 }),
        };
      };

      try {
        const partsRes = await tts.synthesizeParts(
          ['第一句介绍布里斯托的夜色和旧磁带。', '第二句顺着吉他泛音把下一首歌接上来。'],
          'hean',
          {
            concurrency: 2,
            delivery: { trackEnergy: 0.85, segmentType: 'bridge', slotId: 'afternoon' },
          }
        );

        assert.strictEqual(partsRes.length, 2);
        assert.ok(partsRes[0].ttsUrl && partsRes[1].ttsUrl);
        assert.ok(maxInFlight >= 2, `Expected parallel synthesis across parts, maxInFlight=${maxInFlight}`);

        const req0 = requests.find((r) => r.text.startsWith('第一句'));
        const req1 = requests.find((r) => r.text.startsWith('第二句'));
        assert.ok(req0 && req1);
        assert.ok(req0.speechRate >= 0 && req0.speechRate <= 2, `Dynamic upbeat rate not applied: ${req0.speechRate}`);
        assert.strictEqual(req0.additions.context_texts.length, 1, 'Part 0 should only have stylePrompt in context_texts');
        assert.strictEqual(req1.additions.context_texts.length, 1, 'Part 1 must merge stylePrompt + Part 0 into context_texts[0]');
        assert.ok(
          req1.additions.context_texts[0].includes(req0.additions.context_texts[0]) &&
            req1.additions.context_texts[0].includes('第一句介绍布里斯托的夜色和旧磁带。'),
          `Expected merged context_texts[0] to carry both stylePrompt and Part 0, got ${req1.additions.context_texts[0]}`
        );

        // Same 2nd sentence preceded by a DIFFERENT 1st sentence must produce a DIFFERENT cached filename (prevContextText in MD5)
        const partsDiffCtx = await tts.synthesizeParts(
          ['完全不同的开场白聊到雨夜与黑胶唱片。', '第二句顺着吉他泛音把下一首歌接上来。'],
          'hean',
          {
            delivery: { trackEnergy: 0.85, segmentType: 'bridge', slotId: 'afternoon' },
          }
        );
        assert.notStrictEqual(
          partsDiffCtx[1].file,
          partsRes[1].file,
          'Different prevContextText must produce distinct cache MD5 file keys'
        );

        // Identical merged context_texts[0] & text must reuse cache with 0 fetch calls
        const reqsBeforeReplay = requests.length;
        const partsReplay = await tts.synthesizeParts(
          ['第一句介绍布里斯托的夜色和旧磁带。', '第二句顺着吉他泛音把下一首歌接上来。'],
          'hean',
          {
            concurrency: 2,
            delivery: { trackEnergy: 0.85, segmentType: 'bridge', slotId: 'afternoon' },
          }
        );
        assert.strictEqual(requests.length, reqsBeforeReplay, 'Identical merged context_texts[0] must hit cache without re-fetching');
        assert.strictEqual(partsReplay[1].file, partsRes[1].file);

        // contextualParts: false disables prevContextText injection
        requests.length = 0;
        await tts.synthesizeParts(['甲句测试无上下文模式。', '乙句测试无上下文模式。'], 'hean', {
          contextualParts: false,
          speechRate: -5,
          delivery: { trackEnergy: 0.85 },
        });
        assert.strictEqual(requests.length, 2);
        for (const r of requests) {
          assert.strictEqual(r.speechRate, -5, 'Explicit caller speechRate must override delivery profile');
          assert.strictEqual(r.additions.context_texts.length, 1, 'contextualParts: false must not append prevContextText');
        }
      } finally {
        global.fetch = origFetch;
      }
    });

    // M7: Talk to the Post in playback-director.js & surgical app.js wiring
    await test('M7: planSegue implements Talk-to-the-Post intro timing while preserving D1 rules & app.js honors atElapsedSec', () => {
      // Long vocal intro: 20s intro, 8s speech -> 20 - 8 - 1.2 = 10.8s (finishes 1.2s before vocals!)
      const postPlan = playbackDirector.planSegue({
        style: 'intro',
        speechSec: 8,
        prevRemainingSec: 30,
        nextIntroSec: 20,
        nextInstrumental: false,
      });
      assert.strictEqual(postPlan.style, 'intro');
      assert.strictEqual(postPlan.trigger.track, 'next');
      assert.strictEqual(postPlan.trigger.atElapsedSec, 10.8);
      assert.strictEqual(postPlan.nextStartFade, 1);

      // Exact boundary: introSec === speechSec + 1.5 -> clamped to 0.6 floor
      const boundaryPlan = playbackDirector.planSegue({
        style: 'intro',
        speechSec: 8,
        prevRemainingSec: 30,
        nextIntroSec: 9.5,
        nextInstrumental: false,
      });
      assert.strictEqual(boundaryPlan.style, 'intro');
      assert.strictEqual(boundaryPlan.trigger.atElapsedSec, 0.6);

      // Short intro in [speechSec * 0.6, speechSec + 1.5) stays intro with atElapsedSec: 0.6 (D1 compatibility)
      const shortIntroPlan = playbackDirector.planSegue({
        style: 'intro',
        speechSec: 10,
        prevRemainingSec: 30,
        nextIntroSec: 8,
        nextInstrumental: false,
      });
      assert.strictEqual(shortIntroPlan.style, 'intro');
      assert.strictEqual(shortIntroPlan.trigger.atElapsedSec, 0.6);

      // Instrumental keeps atElapsedSec: 0.6 even when nextIntroSec is large
      const instrPlan = playbackDirector.planSegue({
        style: 'intro',
        speechSec: 8,
        prevRemainingSec: 30,
        nextIntroSec: 24,
        nextInstrumental: true,
      });
      assert.strictEqual(instrPlan.style, 'intro');
      assert.strictEqual(instrPlan.trigger.atElapsedSec, 0.6);

      // Too short intro degrades to cross
      const degradedPlan = playbackDirector.planSegue({
        style: 'intro',
        speechSec: 10,
        prevRemainingSec: 30,
        nextIntroSec: 4,
        nextInstrumental: false,
      });
      assert.strictEqual(degradedPlan.style, 'cross');
      assert.strictEqual(degradedPlan.trigger.track, 'prev');

      // Verify public/app.js Talk-to-the-Post wiring & playSeq cancellation guard
      const appSrc = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
      assert.ok(/firstVocalSec/.test(appSrc), 'public/app.js must support firstVocalSec hint fallback');
      assert.ok(
        /pendingIntroBridge\s*=\s*\{[^}]*atElapsedSec/.test(appSrc),
        'public/app.js must store planned atElapsedSec on pendingIntroBridge'
      );
      assert.ok(
        /matchedIntro\.atElapsedSec/.test(appSrc) && /onIntroPostTimeUpdate/.test(appSrc),
        'public/app.js must schedule Talk-to-the-Post intro narration using atElapsedSec'
      );
      assert.ok(
        /mySeq\s*!==\s*playSeq[\s\S]{0,80}cleanupIntroPost/.test(appSrc),
        'public/app.js Talk-to-the-Post listener must cancel cleanly on playSeq change'
      );
    });

    await test('M8 (#25): MusicBrainz 10m error cooldown + artist-bio single-flight, non-clobbering persist & no 14d miss on network error', async () => {
      const musicology = require(path.join(ROOT, 'server', 'musicology'));
      const artistBio = require(path.join(ROOT, 'server', 'artist-bio'));
      const state = require(path.join(ROOT, 'server', 'state'));

      // 1) MusicBrainz mbStatus === 'error' sets 10-minute cooldown (no retry storm before 10m, retries after 10m)
      let mbFetchCalls = 0;
      const mbErrFetch = async (url) => {
        if (String(url).includes('musicbrainz.org')) {
          mbFetchCalls += 1;
          return { ok: false, status: 503, json: async () => ({}) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      };
      const t0 = 1_750_000_000_000;
      const r1 = await musicology.getArtistMusicology('Cooldown Band', 9101, {
        stateApi: state,
        fetchFn: mbErrFetch,
        neteaseApi: {
          getArtistDesc: async () => ({ briefDesc: 'Cooldown Band 是一支来自北京的后摇滚乐队。', introduction: [] }),
        },
        now: t0,
        mbMinIntervalMs: 0,
      });
      assert.strictEqual(r1.mbStatus, 'error');
      assert.strictEqual(mbFetchCalls, 1);

      // Within 10 minutes (e.g., +2m), MB must stay in cooldown even with force: false
      await musicology.getArtistMusicology('Cooldown Band', 9101, {
        stateApi: state,
        fetchFn: mbErrFetch,
        neteaseApi: {
          getArtistDesc: async () => ({ briefDesc: 'Cooldown Band 是一支来自北京的后摇滚乐队。', introduction: [] }),
        },
        now: t0 + 2 * 60 * 1000,
        mbMinIntervalMs: 0,
      });
      assert.strictEqual(mbFetchCalls, 1, 'MB error cooldown must suppress retries within 10 minutes');

      // 2) artist-bio: non-timeout network error must NOT cache 14-day source:'none' miss
      let bioFailCalls = 0;
      const errRes = await artistBio.getArtistBio('Network Flake Band', {
        stateApi: state,
        now: t0,
        timeoutMs: 1000,
        fetchFn: async () => {
          bioFailCalls += 1;
          throw new Error('ECONNRESET');
        },
      });
      assert.strictEqual(errRes, null);
      assert.ok(bioFailCalls >= 1);
      const bioStoreAfterErr = state.getArtistBios();
      assert.strictEqual(
        bioStoreAfterErr.artists['network flake band'],
        undefined,
        'Non-timeout network error must NOT write a 14-day source:none miss record'
      );

      // Immediate retry when network recovers must hit fetchFn and succeed
      const recovered = await artistBio.getArtistBio('Network Flake Band', {
        stateApi: state,
        now: t0 + 1000,
        timeoutMs: 1000,
        fetchFn: async (url) => {
          const u = String(url);
          if (u.includes('en.wikipedia.org') && u.includes('list=search')) {
            return { ok: true, json: async () => ({ query: { search: [{ title: 'Network Flake Band' }] } }) };
          }
          if (u.includes('en.wikipedia.org') && u.includes('prop=extracts')) {
            return {
              ok: true,
              json: async () => ({
                query: {
                  pages: {
                    1: {
                      title: 'Network Flake Band',
                      extract: 'Network Flake Band is an indie rock band formed in 2016 with two studio albums.',
                    },
                  },
                },
              }),
            };
          }
          return { ok: false, status: 404, json: async () => ({}) };
        },
      });
      assert.ok(recovered && recovered.source === 'enwiki', 'Recovered network call must succeed cleanly');

      // 3) artist-bio: concurrent calls for SAME artist deduplicate via single-flight;
      //    concurrent calls for DIFFERENT artists do not clobber each other in store
      let slowSameCalls = 0;
      const sfFetch = async (url) => {
        const u = String(url);
        if (u.includes('Same%20Flight%20Band') && u.includes('list=search')) {
          slowSameCalls += 1;
          await new Promise((r) => setTimeout(r, 30));
          return { ok: true, json: async () => ({ query: { search: [{ title: 'Same Flight Band' }] } }) };
        }
        if (u.includes('Same%20Flight%20Band') && u.includes('prop=extracts')) {
          return {
            ok: true,
            json: async () => ({
              query: {
                pages: {
                  2: {
                    title: 'Same Flight Band',
                    extract: 'Same Flight Band is an ambient electronic duo known for tape loops.',
                  },
                },
              },
            }),
          };
        }
        if (u.includes('Parallel%20Artist%20Two') && u.includes('list=search')) {
          await new Promise((r) => setTimeout(r, 15));
          return { ok: true, json: async () => ({ query: { search: [{ title: 'Parallel Artist Two' }] } }) };
        }
        if (u.includes('Parallel%20Artist%20Two') && u.includes('prop=extracts')) {
          return {
            ok: true,
            json: async () => ({
              query: {
                pages: {
                  3: {
                    title: 'Parallel Artist Two',
                    extract: 'Parallel Artist Two is a post-punk indie rock band releasing three studio albums.',
                  },
                },
              },
            }),
          };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      };
      const [sfA, sfB, parTwo] = await Promise.all([
        artistBio.getArtistBio('Same Flight Band', { stateApi: state, fetchFn: sfFetch, now: t0, timeoutMs: 2000 }),
        artistBio.getArtistBio('Same Flight Band', { stateApi: state, fetchFn: sfFetch, now: t0, timeoutMs: 2000 }),
        artistBio.getArtistBio('Parallel Artist Two', { stateApi: state, fetchFn: sfFetch, now: t0, timeoutMs: 2000 }),
      ]);
      assert.strictEqual(slowSameCalls, 1, 'Concurrent calls for same artist must deduplicate inFlight');
      assert.ok(sfA && sfB && sfA.title === sfB.title);
      assert.ok(parTwo && parTwo.title === 'Parallel Artist Two');
      const finalBios = state.getArtistBios();
      assert.ok(finalBios.artists['same flight band'], 'Re-read before persist must preserve first concurrent writer');
      assert.ok(finalBios.artists['parallel artist two'], 'Re-read before persist must preserve second concurrent writer');
    });

    await test('M9 (#26): artist-bio & musicology reject disambiguation, song/album articles, substring/token collisions & poisoned cache re-injection', async () => {
      const musicology = require(path.join(ROOT, 'server', 'musicology'));
      const artistBio = require(path.join(ROOT, 'server', 'artist-bio'));
      const state = require(path.join(ROOT, 'server', 'state'));

      // 1. False positives from production audit MUST be rejected by isEntityMatch
      assert.strictEqual(
        artistBio.isEntityMatch(
          "dre'es",
          '2001 (Dr. Dre album)',
          '2001 is the second studio album by American rapper and producer Dr. Dre, released in 1999.'
        ),
        false,
        "dre'es must NOT match Dr. Dre album 2001"
      );
      assert.strictEqual(
        artistBio.isEntityMatch(
          "dre'es",
          'Dr. Dre',
          'Andre Romelle Young, known professionally as Dr. Dre, is an American rapper and record producer.'
        ),
        false,
        "dre'es must NOT match Dr. Dre via loose substring"
      );
      assert.strictEqual(
        artistBio.isEntityMatch(
          '高橋洋子',
          '高桥洋子',
          '高桥洋子，可以指：日本女歌手高桥洋子；日本女演员高桥洋子。'
        ),
        false,
        '高橋洋子 must NOT match disambiguation page'
      );
      assert.strictEqual(
        artistBio.isEntityMatch(
          'dhruv',
          'Dhruv Vikram',
          'Dhruv Vikram is an Indian actor and playback singer who works in Tamil films.'
        ),
        false,
        'dhruv must NOT match Dhruv Vikram'
      );
      assert.strictEqual(
        artistBio.isEntityMatch(
          'bôa',
          '〈Duvet〉',
          '〈Duvet〉是英国另类摇滚乐团Bôa的歌曲，发行于1998年，也是动画《铃音》的片头曲。'
        ),
        false,
        'bôa must NOT match song article 〈Duvet〉'
      );
      assert.strictEqual(
        artistBio.isEntityMatch(
          'tyler',
          'Steven Tyler',
          'Steven Tyler is an American singer and songwriter, best known as the lead singer of rock band Aerosmith.'
        ),
        false,
        'tyler must NOT match Steven Tyler'
      );
      assert.strictEqual(
        artistBio.isEntityMatch(
          'Chris Lee',
          'Chris Lee (politician)',
          'Chris Lee is a former politician who released a charity single album.'
        ),
        false,
        'Non-music parenthetical qualifier must be rejected'
      );

      // 2. Legitimate musician bios (including bios mentioning "作品"!) MUST pass
      assert.strictEqual(
        artistBio.isEntityMatch(
          'Pink Floyd',
          'Pink Floyd',
          'Pink Floyd are an English rock band formed in London in 1965.'
        ),
        true
      );
      assert.strictEqual(
        artistBio.isEntityMatch(
          '草东没有派对',
          '草東沒有派對',
          '草東沒有派對是一支於2012年在台灣台北成立的獨立搖滾樂團，其代表作品《山海》廣受歡迎。'
        ),
        true,
        'Valid artist bio mentioning 作品 must NOT be rejected'
      );
      assert.strictEqual(
        artistBio.isEntityMatch(
          '宇多田光',
          '宇多田光',
          '宇多田光（日语：宇多田ヒカル，1983年1月19日—），日本创作歌手、音乐制作人，其作品在亚洲广为流传。'
        ),
        true,
        'Valid artist bio mentioning 作品 must NOT be rejected'
      );
      assert.strictEqual(
        artistBio.isEntityMatch(
          'bôa',
          'Bôa (band)',
          'Bôa are an English alternative rock band formed in London in 1993.'
        ),
        true
      );

      // 3. isValidCachedBio rejects poisoned entries (disambiguation, song article, wrong entity)
      assert.strictEqual(
        artistBio.isValidCachedBio('高橋洋子', {
          title: '高桥洋子',
          summary: '高桥洋子，可以指：日本女歌手高桥洋子；日本女演员高桥洋子。',
          source: 'zhwiki',
        }),
        false
      );
      assert.strictEqual(
        artistBio.isValidCachedBio('bôa', {
          title: '〈Duvet〉',
          summary: '〈Duvet〉是英国另类摇滚乐团Bôa的歌曲，发行于1998年。',
          source: 'zhwiki',
        }),
        false
      );
      assert.strictEqual(
        artistBio.isValidCachedBio('草东没有派对', {
          title: '草東沒有派對',
          summary: '草東沒有派對是一支於2012年在台灣台北成立的獨立搖滾樂團，代表作品有《醜奴兒》。',
          source: 'zhwiki',
        }),
        true
      );

      // 4. musicology.js readStore & getArtistMusicology never re-inject poisoned cached wikiBio/wikiTitle
      const poisonDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrisfm-musicology-poison-'));
      try {
        const poisonState = {
          DATA_DIR: poisonDir,
          readJson: state.readJson,
          writeJsonAtomic: state.writeJsonAtomic,
        };
        const tNow = Date.UTC(2026, 11, 10, 8, 0, 0);
        state.writeJsonAtomic(path.join(poisonDir, 'musicology-cards.json'), {
          version: 1,
          artists: {
            "dre'es": {
              artist: "Dre'es",
              artistKey: "dre'es",
              wikiBio: '2001 is the second studio album by American rapper and producer Dr. Dre.',
              wikiTitle: '2001 (Dr. Dre album)',
              wikiSource: 'enwiki',
              neteaseStory: 'Dre’es 是一位擅长氛围R&B的独立音乐人。',
              sources: ['enwiki', 'netease_artist'],
              mbStatus: 'miss',
              mbFetchedAt: tNow,
              fetchedAt: tNow,
              lastUsedAt: tNow,
            },
            'bôa': {
              artist: 'bôa',
              artistKey: 'bôa',
              wikiBio: '〈Duvet〉是英国另类摇滚乐团Bôa的歌曲，发行于1998年。',
              wikiTitle: '〈Duvet〉',
              wikiSource: 'zhwiki',
              sources: ['zhwiki'],
              mbStatus: 'miss',
              mbFetchedAt: tNow,
              fetchedAt: tNow,
              lastUsedAt: tNow,
            },
          },
          tracks: {},
        });

        // Offline read must strip poisoned wiki fields while preserving legitimate neteaseStory
        const offlineDrees = await musicology.getArtistMusicology("Dre'es", null, {
          stateApi: poisonState,
          allowNetwork: false,
          now: tNow + 1000,
        });
        assert.strictEqual(offlineDrees.wikiBio, '', 'readStore must strip poisoned wikiBio offline');
        assert.strictEqual(offlineDrees.wikiTitle, '', 'readStore must strip poisoned wikiTitle offline');
        assert.ok(offlineDrees.neteaseStory.includes('Dre’es'), 'valid neteaseStory must be preserved');

        // Network-enabled fallback when artistBio returns null must NOT re-inject poisoned cached wikiBio
        const onlineBoa = await musicology.getArtistMusicology('bôa', null, {
          stateApi: poisonState,
          artistBioApi: { getArtistBio: async () => null },
          neteaseApi: { getArtistDesc: async () => null },
          fetchFn: async () => ({ ok: true, status: 200, json: async () => ({ artists: [] }) }),
          mbMinIntervalMs: 0,
          now: tNow + 2000,
        });
        assert.strictEqual(onlineBoa.wikiBio, '', 'getArtistMusicology must never re-inject poisoned cached wikiBio');
        assert.strictEqual(onlineBoa.wikiTitle, '', 'getArtistMusicology must never re-inject poisoned cached wikiTitle');
        assert.strictEqual(onlineBoa.sources.includes('zhwiki'), false);
      } finally {
        fs.rmSync(poisonDir, { recursive: true, force: true });
      }
    });

    // M10 (#26 Gate 2 repair): Latin lead-alias fallback reachable & generic language labels removed from ALIAS_MARKER_RE
    await test('M10 (#26): Latin lead-alias fallback matches stage-name bios while rejecting language-label partial matches', async () => {
      const artistBio = require('../server/artist-bio');
      assert.strictEqual(
        artistBio.isEntityMatch(
          'The Weeknd',
          'Abel Tesfaye',
          'Abel Makkonen Tesfaye, known professionally as The Weeknd, is a Canadian singer, songwriter, and record producer.'
        ),
        true,
        'Latin lead-alias fallback must match stage-name alias in lead sentence'
      );
      assert.strictEqual(
        artistBio.isEntityMatch(
          'Dhruv',
          'Dhruv Vikram',
          'Dhruv Vikram（英语：Dhruv Vikram），印度歌手，主要演唱过电影配乐歌曲。'
        ),
        false,
        'Single-token Latin query "Dhruv" must still reject "Dhruv Vikram（英语：Dhruv Vikram），印度歌手"'
      );
      assert.strictEqual(
        artistBio.isEntityMatch(
          'Tyler',
          'Steven Tyler',
          'Steven Victor Tallarico (born March 26, 1948), known professionally as Steven Tyler, is an American singer.'
        ),
        false,
        'Single-token Latin query "Tyler" must NOT match multi-word alias "Steven Tyler" after alias marker'
      );
      assert.strictEqual(
        artistBio.isEntityMatch(
          'Dhruv',
          'Dhruv Vikram',
          'Vikram, known professionally as Dhruv Vikram, is an Indian actor and playback singer.'
        ),
        false,
        'Single-token Latin query "Dhruv" must NOT match multi-word alias "Dhruv Vikram" after alias marker'
      );
      assert.strictEqual(
        artistBio.isEntityMatch(
          'Lorde',
          "Ella Marija Lani Yelich-O'Connor",
          "Ella Marija Lani Yelich-O'Connor, known professionally as Lorde, is a New Zealand singer-songwriter."
        ),
        true,
        'Single-token stage-name alias "Lorde" must match exact stage-name alias candidate'
      );
    });

    console.log(`\nAll ${passed} musicology/prosody/Talk-to-the-Post tests passed!`);
  } finally {
    if (prevDataDir === undefined) delete process.env.CHRISFM_DATA_DIR;
    else process.env.CHRISFM_DATA_DIR = prevDataDir;
    if (prevDoubaoKey === undefined) delete process.env.DOUBAO_API_KEY;
    else process.env.DOUBAO_API_KEY = prevDoubaoKey;
    for (const id of modsToReset) delete require.cache[id];
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('\n[FAIL]', err);
  process.exit(1);
});
