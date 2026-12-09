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
    passed++;
    console.log(`  [PASS] ${name}`);
  };

  console.log('Running offline weather, media-cache, netease, state & TTS test suite...');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrisfm-weather-preload-'));
  const prevDataDir = process.env.CHRISFM_DATA_DIR;
  const prevCaiyunKey = process.env.CAIYUN_API_KEY;
  const prevDoubaoKey = process.env.DOUBAO_API_KEY;
  const prevEnvPath = process.env.CHRISFM_ENV_PATH;

  const modsToReset = [
    'server/state.js',
    'server/access.js',
    'server/weather.js',
    'server/netease.js',
    'server/audio-cache.js',
    'server/tts.js',
  ].map((rel) => require.resolve(path.join(ROOT, rel)));

  try {
    process.env.CHRISFM_DATA_DIR = tmpDir;
    for (const id of modsToReset) delete require.cache[id];

    await test('node --check passes on all security-ops owned server modules', () => {
      for (const rel of [
        'server/access.js',
        'server/weather.js',
        'server/audio-cache.js',
        'server/netease.js',
        'server/tts.js',
        'server/state.js',
        'server/routes/plan.js',
        'server/routes/feature.js',
        'server/index.js',
      ]) {
        execFileSync(process.execPath, ['--check', path.join(ROOT, rel)], { stdio: 'pipe' });
      }
    });

    await test('.env secrets and personal public IPs are never hardcoded in server JS files', () => {
      const access = require('../server/access');
      assert.deepStrictEqual(access.DEFAULT_ADMIN_IPS, [], 'DEFAULT_ADMIN_IPS must be empty by default');

      const accessSrc = fs.readFileSync(path.join(ROOT, 'server/access.js'), 'utf8');
      for (const leakedIp of ['179.255.126.9', '4.217.197.77', '117.184.79.90']) {
        assert.strictEqual(accessSrc.includes(leakedIp), false, `server/access.js must not hardcode ${leakedIp}`);
      }

      const envPath = path.join(ROOT, '.env');
      if (!fs.existsSync(envPath)) {
        return;
      }
      const envRaw = fs.readFileSync(envPath, 'utf8');
      const keys = [];
      for (const keyName of ['CAIYUN_API_KEY', 'DOUBAO_API_KEY']) {
        const m = envRaw.match(new RegExp(`^${keyName}\\s*=\\s*(.+)$`, 'm'));
        if (m && m[1].trim().length >= 8) keys.push([keyName, m[1].trim()]);
      }
      for (const rel of ['server/weather.js', 'server/audio-cache.js', 'server/netease.js', 'server/tts.js']) {
        const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
        for (const [k, secret] of keys) {
          assert.strictEqual(content.includes(secret), false, `${rel} must never hardcode ${k}`);
        }
      }
    });

    await test('normalizeSkyconToFx maps all Caiyun skycons to valid fxKind and Chinese labels', () => {
      const { normalizeSkyconToFx } = require('../server/weather');

      const cases = [
        ['CLEAR_DAY', 'clear_day', '晴'],
        ['CLEAR_NIGHT', 'clear_night', '晴夜'],
        ['PARTLY_CLOUDY_DAY', 'cloudy', '多云'],
        ['PARTLY_CLOUDY_NIGHT', 'cloudy', '多云'],
        ['CLOUDY', 'cloudy', '阴'],
        ['LIGHT_HAZE', 'fog', '霾'],
        ['MODERATE_HAZE', 'fog', '霾'],
        ['HEAVY_HAZE', 'fog', '霾'],
        ['LIGHT_RAIN', 'rain', '小雨'],
        ['MODERATE_RAIN', 'rain', '中雨'],
        ['HEAVY_RAIN', 'rain', '大雨'],
        ['STORM_RAIN', 'storm', '暴雨'],
        ['FOG', 'fog', '雾'],
        ['LIGHT_SNOW', 'snow', '小雪'],
        ['MODERATE_SNOW', 'snow', '中雪'],
        ['HEAVY_SNOW', 'snow', '大雪'],
        ['STORM_SNOW', 'snow', '大雪'],
        ['DUST', 'fog', '霾'],
        ['SAND', 'fog', '霾'],
        ['WIND', 'wind', '大风'],
      ];

      for (const [skycon, expectedFx, expectedLabel] of cases) {
        const got = normalizeSkyconToFx(skycon);
        assert.deepStrictEqual(
          got,
          { fxKind: expectedFx, label: expectedLabel },
          `normalizeSkyconToFx(${skycon}) mismatch`
        );
      }
    });

    await test('computeHourlyRainHint produces rain-stop, rain-start, and fallback hints', () => {
      const { computeHourlyRainHint } = require('../server/weather');

      const stopHint = computeHourlyRainHint(
        {
          realtime: { precipitation: { local: { intensity: 0.4 } } },
          hourly: {
            skycon: [
              { datetime: '2026-12-07T14:00+08:00', value: 'LIGHT_RAIN' },
              { datetime: '2026-12-07T15:00+08:00', value: 'LIGHT_RAIN' },
              { datetime: '2026-12-07T16:00+08:00', value: 'CLOUDY' },
            ],
            precipitation: [
              { datetime: '2026-12-07T14:00+08:00', value: 0.4 },
              { datetime: '2026-12-07T15:00+08:00', value: 0.2 },
              { datetime: '2026-12-07T16:00+08:00', value: 0 },
            ],
          },
        },
        'LIGHT_RAIN',
        Date.parse('2026-12-07T14:00+08:00')
      );
      assert.ok(stopHint.includes('2 小时后') && stopHint.includes('16:00') && stopHint.includes('雨停'), `got: ${stopHint}`);

      const startHint = computeHourlyRainHint(
        {
          realtime: { precipitation: { local: { intensity: 0 } } },
          hourly: {
            skycon: [
              { datetime: '2026-12-07T14:00+08:00', value: 'CLOUDY' },
              { datetime: '2026-12-07T15:00+08:00', value: 'CLOUDY' },
              { datetime: '2026-12-07T16:00+08:00', value: 'CLOUDY' },
              { datetime: '2026-12-07T17:00+08:00', value: 'MODERATE_RAIN' },
            ],
            precipitation: [
              { datetime: '2026-12-07T14:00+08:00', value: 0 },
              { datetime: '2026-12-07T15:00+08:00', value: 0 },
              { datetime: '2026-12-07T16:00+08:00', value: 0 },
              { datetime: '2026-12-07T17:00+08:00', value: 1.5 },
            ],
          },
        },
        'CLOUDY',
        Date.parse('2026-12-07T14:00+08:00')
      );
      assert.ok(startHint.includes('3 小时后') && startHint.includes('17:00') && startHint.includes('转中雨'), `got: ${startHint}`);

      const steadyHint = computeHourlyRainHint(
        {
          minutely: { description: '未来两小时不会下雨，放心出门吧' },
          forecast_keypoint: '未来24小时阴',
          hourly: {
            skycon: [
              { datetime: '2026-12-07T14:00+08:00', value: 'CLOUDY' },
              { datetime: '2026-12-07T15:00+08:00', value: 'CLOUDY' },
            ],
            precipitation: [
              { datetime: '2026-12-07T14:00+08:00', value: 0 },
              { datetime: '2026-12-07T15:00+08:00', value: 0 },
            ],
          },
        },
        'CLOUDY',
        Date.parse('2026-12-07T14:00+08:00')
      );
      assert.strictEqual(steadyHint, '未来两小时不会下雨，放心出门吧');
    });

    await test('weather fetch retries once on transient error & honors external AbortSignal without retry', async () => {
      const { geocodeCity } = require('../server/weather');
      const origFetch = global.fetch;
      let calls = 0;
      const t0 = Date.now();
      global.fetch = async () => {
        calls++;
        if (calls === 1) throw new TypeError('fetch failed');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            results: [
              {
                name: 'RetryCityTest',
                admin1: 'TestAdmin',
                country: '中国',
                country_code: 'CN',
                population: 1000000,
                latitude: 30.25,
                longitude: 120.16,
              },
            ],
          }),
        };
      };
      try {
        const hit = await geocodeCity('RetryCityTest');
        const elapsed = Date.now() - t0;
        assert.strictEqual(calls, 2, 'should retry exactly once after transient fetch error');
        assert.ok(elapsed >= 250, `expected ~300ms retry delay, got ${elapsed}ms`);
        assert.strictEqual(hit.city, 'RetryCityTest');
        assert.strictEqual(hit.lat, 30.25);

        // External AbortSignal aborts cleanly without invoking fetch or retrying
        calls = 0;
        const ac = new AbortController();
        ac.abort('cancelled_by_caller');
        let abortedErr = null;
        try {
          await geocodeCity('AbortedCityTest', { signal: ac.signal });
        } catch (err) {
          abortedErr = err;
        }
        assert.ok(abortedErr && abortedErr.name === 'AbortError', 'aborted signal must reject with AbortError');
        assert.strictEqual(calls, 0, 'pre-aborted signal must never call fetch');

        // Abort during retry backoff stops immediately before attempt #2
        const acMid = new AbortController();
        global.fetch = async (_url, init) => {
          calls++;
          assert.ok(init && init.signal, 'fetch must receive AbortSignal');
          setTimeout(() => acMid.abort(), 30);
          throw new TypeError('transient fail');
        };
        let midErr = null;
        try {
          await geocodeCity('AbortDuringRetryCity', { signal: acMid.signal });
        } catch (err) {
          midErr = err;
        }
        assert.ok(midErr && midErr.name === 'AbortError');
        assert.strictEqual(calls, 1, 'aborting during retry delay must prevent second fetch attempt');
      } finally {
        global.fetch = origFetch;
      }
    });

    await test('offline geocodeCity suffix retry & getWeather caching work deterministically with bounded caches', async () => {
      const { geocodeCity, getWeather, MAX_WEATHER_CACHE, MAX_GEOCODE_CACHE } = require('../server/weather');
      assert.ok(MAX_WEATHER_CACHE <= 128 && MAX_GEOCODE_CACHE <= 256, 'weather/geocode caches must be bounded');
      process.env.CAIYUN_API_KEY = 'offline-test-caiyun-key';

      const origFetch = global.fetch;
      let weatherFetchCount = 0;
      global.fetch = async (url) => {
        if (String(url).includes('geocoding-api.open-meteo.com')) {
          const parsed = new URL(url);
          const q = parsed.searchParams.get('name');
          if (q === '上海市') {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                results: [{ name: 'Shanghai Hamlet', country: 'US', country_code: 'US', population: 0, latitude: 39, longitude: -89 }],
              }),
            };
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({
              results: [{ name: '上海', admin1: '上海市', country: '中国', country_code: 'CN', population: 24000000, latitude: 31.23, longitude: 121.47 }],
            }),
          };
        }
        weatherFetchCount += 1;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: 'ok',
            result: {
              realtime: {
                skycon: 'LIGHT_RAIN',
                temperature: 16.4,
                apparent_temperature: 15.1,
                humidity: 0.78,
                wind: { speed: 12.3 },
                air_quality: { description: { chn: '优' } },
              },
              daily: {
                astro: [{ sunrise: { time: '06:42' }, sunset: { time: '17:01' } }],
              },
              forecast_keypoint: '未来两小时有小雨',
              hourly: { skycon: [], precipitation: [] },
            },
          }),
        };
      };
      try {
        const sh = await geocodeCity('上海市');
        assert.strictEqual(sh.city, '上海');
        assert.ok(sh.lat > 30 && sh.lat < 32);

        const w1 = await getWeather({ city: '上海' });
        assert.strictEqual(w1.fxKind, 'rain');
        assert.strictEqual(w1.temperature, 16.4);
        assert.strictEqual(w1.sunset, '17:01');
        assert.ok(w1.radioBrief.includes('上海') && w1.radioBrief.includes('16.4°C'));
        assert.strictEqual(weatherFetchCount, 1);

        const w2 = await getWeather({ city: '上海' });
        assert.strictEqual(w2.fetchedAt, w1.fetchedAt, 'second call must hit cache');
        assert.strictEqual(weatherFetchCount, 1);
      } finally {
        global.fetch = origFetch;
      }
    });

    await test('netease.NON_MUSIC_PLAYLIST_RE & audioCache.isNonMusicSong do not kill "Intoxicated" while catching BBC/TED', () => {
      const netease = require('../server/netease');
      const audioCache = require('../server/audio-cache');

      // Normal English music titles containing "ted" / "bbc" substring must NOT be flagged
      for (const safeTitle of ['Intoxicated', 'Animated Dreams', 'Unexpected Echo', 'Dedicated to You', 'Limited Edition']) {
        assert.strictEqual(netease.NON_MUSIC_PLAYLIST_RE.test(safeTitle), false, `must NOT flag "${safeTitle}"`);
        assert.strictEqual(
          audioCache.isNonMusicSong({ id: 1, name: safeTitle, fromPlaylist: safeTitle, fromPlaylists: [safeTitle] }),
          false,
          `audioCache.isNonMusicSong must NOT flag "${safeTitle}"`
        );
      }

      // True non-music spoken-word playlists MUST still be caught
      for (const nonMusic of ['BBC Radio Learning', 'BBC英语新闻', 'TED演讲精选', '每日TED', '英语磨耳朵', '白噪音助眠']) {
        assert.strictEqual(netease.NON_MUSIC_PLAYLIST_RE.test(nonMusic), true, `must flag "${nonMusic}"`);
        assert.strictEqual(
          audioCache.isNonMusicSong({ id: 2, name: 'Ep 1', fromPlaylist: nonMusic, fromPlaylists: [nonMusic] }),
          true,
          `audioCache.isNonMusicSong must flag "${nonMusic}"`
        );
      }
    });

    await test('netease.isTrialOrUnavailable & callApiWithTimeout work cleanly', async () => {
      const netease = require('../server/netease');

      assert.strictEqual(netease.isTrialOrUnavailable(null, { durationMs: 240000 }), true);
      assert.strictEqual(netease.isTrialOrUnavailable({ url: '', time: 0, freeTrialInfo: null }, { durationMs: 240000 }), true);
      assert.strictEqual(
        netease.isTrialOrUnavailable({ url: 'https://example.com/a.mp3', time: 30000, freeTrialInfo: { start: 0, end: 30 } }, { durationMs: 240000 }),
        true
      );
      assert.strictEqual(
        netease.isTrialOrUnavailable({ url: 'https://example.com/preview.mp3', time: 30000, freeTrialInfo: null }, { durationMs: 215000 }),
        true
      );
      assert.strictEqual(
        netease.isTrialOrUnavailable({ url: 'https://example.com/interlude.mp3', time: 38000, freeTrialInfo: null }, { durationMs: 38000 }),
        false
      );
      assert.strictEqual(
        netease.isTrialOrUnavailable({ url: 'https://example.com/full.mp3', time: 245000, freeTrialInfo: null }, { durationMs: 245000 }),
        false
      );

      // callApiWithTimeout rejects slow hanging calls with ETIMEDOUT
      let timedOut = null;
      try {
        await netease.callApiWithTimeout(() => new Promise(() => {}), {}, 1000);
      } catch (err) {
        timedOut = err;
      }
      assert.ok(timedOut && timedOut.code === 'ETIMEDOUT', 'hanging NetEase API call must time out with ETIMEDOUT');
    });

    await test('tts.js enables language detector for Japanese kana / Korean / mixed foreign titles, validates >500B, cleans cache & caches .env reads', async () => {
      const tts = require('../server/tts');
      const state = require('../server/state');

      // 1. Language detector for Kana / Hangul / mixed English vs pure Chinese
      const addKatakana = tts.buildDoubaoAdditions({
        cleanText: '接下来放一首米津玄師的《アイネクライネ》。',
        stylePrompt: 'test',
        language: 'zh',
      });
      assert.strictEqual(addKatakana.enable_language_detector, true);
      assert.strictEqual(addKatakana.explicit_language, undefined);

      const addHiragana = tts.buildDoubaoAdditions({
        cleanText: '夜色刚好，听一首《きらり》吧。',
        stylePrompt: 'test',
        language: 'zh',
      });
      assert.strictEqual(addHiragana.enable_language_detector, true);
      assert.strictEqual(addHiragana.explicit_language, undefined);

      const addHangul = tts.buildDoubaoAdditions({
        cleanText: '这首《봄날》很有春天的感觉。',
        stylePrompt: 'test',
        language: 'zh',
      });
      assert.strictEqual(addHangul.enable_language_detector, true);

      const addMixedEn = tts.buildDoubaoAdditions({
        cleanText: '接着放一首《Plastic Love》。',
        stylePrompt: 'test',
        language: 'zh',
      });
      assert.strictEqual(addMixedEn.enable_language_detector, true);

      const addPureZh = tts.buildDoubaoAdditions({
        cleanText: '窗外微凉，慢慢听完这一首歌。',
        stylePrompt: 'test',
        language: 'zh',
      });
      assert.strictEqual(addPureZh.explicit_language, 'zh-cn');
      assert.strictEqual(addPureZh.enable_language_detector, undefined);

      // 2. TTS directory LRU + TTL + .tmp cleanup
      const ttsSubDir = path.join(tmpDir, 'tts_cleanup_test');
      fs.mkdirSync(ttsSubDir, { recursive: true });
      const now = Date.now();
      const staleTmp = path.join(ttsSubDir, 'orphan.mp3.tmp-99999-1000');
      const expiredMp3 = path.join(ttsSubDir, 'expired.mp3');
      const oldMp3 = path.join(ttsSubDir, 'old.mp3');
      const midMp3 = path.join(ttsSubDir, 'mid.mp3');
      const protectedMp3 = path.join(ttsSubDir, 'protected.mp3');

      fs.writeFileSync(staleTmp, Buffer.alloc(600, 1));
      fs.writeFileSync(expiredMp3, Buffer.alloc(1000, 2));
      fs.writeFileSync(oldMp3, Buffer.alloc(1000, 3));
      fs.writeFileSync(midMp3, Buffer.alloc(1000, 4));
      fs.writeFileSync(protectedMp3, Buffer.alloc(1000, 5));

      const tenDaysAgo = new Date(now - 10 * 24 * 60 * 60 * 1000);
      const twoHoursAgo = new Date(now - 2 * 60 * 60 * 1000);
      const oneHourAgo = new Date(now - 1 * 60 * 60 * 1000);
      const fiveMinAgo = new Date(now - 5 * 60 * 1000);
      fs.utimesSync(staleTmp, twoHoursAgo, twoHoursAgo);
      fs.utimesSync(expiredMp3, tenDaysAgo, tenDaysAgo);
      fs.utimesSync(oldMp3, twoHoursAgo, twoHoursAgo);
      fs.utimesSync(midMp3, oneHourAgo, oneHourAgo);
      fs.utimesSync(protectedMp3, fiveMinAgo, fiveMinAgo);

      const cleanStats = tts.cleanupTtsCache({
        dir: ttsSubDir,
        protectedPath: protectedMp3,
        now,
        maxFiles: 2,
        maxBytes: 10 * 1024,
        ttlMs: 7 * 24 * 60 * 60 * 1000,
      });
      assert.strictEqual(cleanStats.removedTmp, 1, 'stale .tmp must be cleaned');
      assert.strictEqual(cleanStats.removedExpired, 1, 'expired >7d mp3 must be cleaned');
      assert.strictEqual(cleanStats.removedLru, 1, 'oldest over-limit mp3 must be evicted');
      assert.strictEqual(fs.existsSync(staleTmp), false);
      assert.strictEqual(fs.existsSync(expiredMp3), false);
      assert.strictEqual(fs.existsSync(oldMp3), false);
      assert.strictEqual(fs.existsSync(midMp3), true);
      assert.strictEqual(fs.existsSync(protectedMp3), true);

      // 3. Rejects tiny <=500B TTS buffer cleanly and leaves zero .tmp files
      delete process.env.DOUBAO_API_KEY;
      const fakeEnvFile = path.join(tmpDir, 'fake.env');
      fs.writeFileSync(fakeEnvFile, 'DOUBAO_API_KEY=test-cached-doubao-key\n', 'utf8');
      process.env.CHRISFM_ENV_PATH = fakeEnvFile;
      tts.clearEnvCache();
      assert.strictEqual(tts.hasApiKey(), true, 'reads key from CHRISFM_ENV_PATH');
      // Overwrite env file on disk; cached result must avoid synchronous re-read during TTL window
      fs.writeFileSync(fakeEnvFile, 'DOUBAO_API_KEY=\n', 'utf8');
      assert.strictEqual(tts.hasApiKey(), true, 'cached .env lookup must not synchronously re-read disk');

      const origFetch = global.fetch;
      let capturedAdditions = null;
      global.fetch = async (_url, init) => {
        const body = JSON.parse(init.body);
        capturedAdditions = JSON.parse(body.req_params.additions);
        const tiny = Buffer.alloc(120, 0x41).toString('base64');
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ code: 0, data: tiny }),
        };
      };
      try {
        let tinyErr = null;
        try {
          await tts.synthesize('听一首《アイネクライネ》吧', 'luyunzhou');
        } catch (err) {
          tinyErr = err;
        }
        assert.ok(tinyErr && /过小/.test(tinyErr.message), 'audioBuffer <= 500B must throw');
        assert.strictEqual(capturedAdditions.enable_language_detector, true, 'kana text sent enable_language_detector=true');
        const leftoverTmps = fs.readdirSync(state.TTS_DIR).filter((n) => n.includes('.tmp'));
        assert.strictEqual(leftoverTmps.length, 0, 'failed TTS write must leave zero .tmp files');
      } finally {
        global.fetch = origFetch;
        tts.clearEnvCache();
      }
    });

    await test('state.js: atomic writeText, ENOENT vs corrupt JSON backup, and defensive getStations() copy', () => {
      const state = require('../server/state');

      // 1. Atomic writeText
      state.setTaste('# My Taste\nIndie & Jazz');
      assert.strictEqual(state.getTaste(), '# My Taste\nIndie & Jazz');
      const leftover = fs.readdirSync(state.DATA_DIR).filter((n) => n.endsWith('.tmp'));
      assert.strictEqual(leftover.length, 0, 'atomic writeText must leave zero .tmp files');

      // 2. ENOENT returns fallback cleanly without backup or warning
      const missingFile = path.join(state.DATA_DIR, 'does-not-exist.json');
      assert.deepStrictEqual(state.readJson(missingFile, []), []);
      assert.strictEqual(
        fs.readdirSync(state.DATA_DIR).some((n) => n.startsWith('does-not-exist.json.corrupt-')),
        false
      );

      // 3. Corrupt JSON backs up the bad file and logs a warning instead of silently dropping it
      const corruptFile = path.join(state.DATA_DIR, 'corrupt-sample.json');
      const rawBroken = '{"broken": [1, 2, ';
      fs.writeFileSync(corruptFile, rawBroken, 'utf8');
      const warns = [];
      const origWarn = console.warn;
      console.warn = (...args) => warns.push(args.join(' '));
      try {
        const res = state.readJson(corruptFile, []);
        assert.deepStrictEqual(res, []);
      } finally {
        console.warn = origWarn;
      }
      const backups = fs.readdirSync(state.DATA_DIR).filter((n) => n.startsWith('corrupt-sample.json.corrupt-'));
      assert.strictEqual(backups.length, 1, 'corrupt JSON must create a .corrupt-* backup file');
      assert.strictEqual(fs.readFileSync(path.join(state.DATA_DIR, backups[0]), 'utf8'), rawBroken);
      assert.ok(warns.some((w) => w.includes('JSON')), 'corrupt JSON must log warning');

      // 4. getStations() returns defensive copy preventing jsonCache pollution
      state.saveStations({
        version: 1,
        stations: [{ id: 'now', name: '此刻', trackIds: [1, 2, 3], topArtists: ['Artist A'] }],
      });
      const s1 = state.getStations();
      s1.stations[0].name = 'MUTATED';
      s1.stations[0].trackIds.push(999);
      s1.stations.push({ id: 'evil' });
      const s2 = state.getStations();
      assert.strictEqual(s2.stations.length, 1);
      assert.strictEqual(s2.stations[0].name, '此刻');
      assert.deepStrictEqual(s2.stations[0].trackIds, [1, 2, 3]);
    });

    await test('audio-cache.js: unplayableMemo short-circuit, 403 cancel+markUnplayable, size cap, protected LRU & concurrency-3 substitute probe', async () => {
      const audioCache = require('../server/audio-cache');
      const netease = require('../server/netease');

      audioCache.clearUnplayableMemo();

      // 1. unplayableMemo short-circuit in preloadTrack
      const origGetSongUrl = netease.getSongUrl;
      let urlCalls = 0;
      netease.getSongUrl = async () => {
        urlCalls++;
        return { id: 88001, url: '', br: 0, time: 0, freeTrialInfo: null };
      };
      try {
        const r1 = await audioCache.preloadTrack({ id: 88001, durationMs: 200000 });
        assert.strictEqual(r1.ok, false);
        assert.strictEqual(urlCalls, 1);
        const r2 = await audioCache.preloadTrack({ id: 88001, durationMs: 200000 });
        assert.strictEqual(r2.ok, false);
        assert.strictEqual(urlCalls, 1, 'second preloadTrack must short-circuit via unplayableMemo');
      } finally {
        netease.getSongUrl = origGetSongUrl;
      }

      // 2. 403 retry cancels old body & marks unplayable when refreshed URL is a trial clip
      let cancelledFirstBody = false;
      let retryCount = 0;
      const origFetch = global.fetch;
      netease.getSongUrl = async (_id, force) => {
        retryCount += 1;
        if (!force) {
          return { id: 88002, url: 'https://cdn.example/expired.mp3', br: 192000, time: 200000, freeTrialInfo: null };
        }
        return { id: 88002, url: 'https://cdn.example/trial.mp3', br: 128000, time: 30000, freeTrialInfo: { start: 0, end: 30 } };
      };
      global.fetch = async () => ({
        ok: false,
        status: 403,
        headers: new Headers({ 'content-type': 'audio/mpeg' }),
        body: {
          cancel: async () => {
            cancelledFirstBody = true;
          },
        },
      });
      try {
        const r403 = await audioCache.preloadTrack({ id: 88002, durationMs: 200000 });
        assert.strictEqual(r403.ok, false);
        assert.strictEqual(r403.reason, 'trial_clip');
        assert.strictEqual(cancelledFirstBody, true, '403 retry must cancel upstream body');
        assert.ok(audioCache.isMemoizedUnplayable('88002'), 'trial clip after 403 retry must be memoized unplayable');
        assert.strictEqual(retryCount, 2);
      } finally {
        global.fetch = origFetch;
        netease.getSongUrl = origGetSongUrl;
      }

      // 3. Single file size limit (> MAX_SINGLE_FILE_BYTES) rejected cleanly
      netease.getSongUrl = async () => ({
        id: 88003,
        url: 'https://cdn.example/huge.mp3',
        br: 320000,
        time: 240000,
        freeTrialInfo: null,
      });
      let hugeCancelled = false;
      global.fetch = async () => ({
        ok: true,
        status: 200,
        headers: new Headers({
          'content-type': 'audio/mpeg',
          'content-length': String(audioCache.MAX_SINGLE_FILE_BYTES + 1024),
        }),
        body: {
          cancel: async () => {
            hugeCancelled = true;
          },
        },
      });
      try {
        const rHuge = await audioCache.preloadTrack({ id: 88003, durationMs: 240000 });
        assert.strictEqual(rHuge.ok, false);
        assert.strictEqual(hugeCancelled, true, 'oversized file must cancel body immediately');
      } finally {
        global.fetch = origFetch;
        netease.getSongUrl = origGetSongUrl;
      }

      // 4. Protected track ID survives LRU eviction even if it has the oldest mtime
      fs.mkdirSync(audioCache.AUDIO_CACHE_DIR, { recursive: true });
      const baseTime = Date.now() - 100000;
      for (let i = 0; i < audioCache.MAX_CACHE_FILES + 2; i++) {
        const p = path.join(audioCache.AUDIO_CACHE_DIR, `lru_${i}.mp3`);
        fs.writeFileSync(p, Buffer.alloc(20 * 1024, i));
        const t = new Date(baseTime + i * 1000);
        fs.utimesSync(p, t, t);
      }
      audioCache.setProtectedTrackIds(['lru_0']);
      audioCache.evictLruIfNeeded();
      assert.strictEqual(
        fs.existsSync(path.join(audioCache.AUDIO_CACHE_DIR, 'lru_0.mp3')),
        true,
        'protected currently-playing track lru_0 must NEVER be evicted'
      );
      assert.strictEqual(
        fs.existsSync(path.join(audioCache.AUDIO_CACHE_DIR, 'lru_1.mp3')),
        false,
        'unprotected oldest track lru_1 must be evicted'
      );
      audioCache.setProtectedTrackIds([]);

      // 5. pickPlayableSubstitute probes candidates concurrently (concurrency = 3) while keeping priority order
      let activeProbes = 0;
      let maxConcurrentProbes = 0;
      const sampleSongs = Array.from({ length: 6 }, (_, i) => ({
        id: 700 + i,
        name: `Track ${i}`,
        artist: `Artist ${i}`,
        fromPlaylist: '我喜欢的音乐',
        fromPlaylists: ['我喜欢的音乐'],
      }));
      const picked = await audioCache.pickPlayableSubstitute({
        localSongs: sampleSongs,
        rng: () => 0,
        isPlayableFn: async (cand) => {
          activeProbes++;
          if (activeProbes > maxConcurrentProbes) maxConcurrentProbes = activeProbes;
          await new Promise((r) => setTimeout(r, 25));
          activeProbes--;
          return cand.id === 704 || cand.id === 705;
        },
      });
      assert.ok(picked && picked.id === 704, `expected priority-ordered playable candidate 704, got ${picked?.id}`);
      assert.ok(maxConcurrentProbes >= 2 && maxConcurrentProbes <= 3, `expected concurrency up to 3, got ${maxConcurrentProbes}`);
    });

    console.log(`\nAll ${passed} offline tests passed!`);
  } finally {
    if (prevDataDir === undefined) delete process.env.CHRISFM_DATA_DIR;
    else process.env.CHRISFM_DATA_DIR = prevDataDir;
    if (prevCaiyunKey === undefined) delete process.env.CAIYUN_API_KEY;
    else process.env.CAIYUN_API_KEY = prevCaiyunKey;
    if (prevDoubaoKey === undefined) delete process.env.DOUBAO_API_KEY;
    else process.env.DOUBAO_API_KEY = prevDoubaoKey;
    if (prevEnvPath === undefined) delete process.env.CHRISFM_ENV_PATH;
    else process.env.CHRISFM_ENV_PATH = prevEnvPath;
    for (const id of modsToReset) delete require.cache[id];
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('\nTEST FAILED:', err);
  process.exit(1);
});
