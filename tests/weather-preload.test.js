const assert = require('assert');
const fs = require('fs');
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

  console.log('Running weather-preload test suite...');

  await test('node --check passes on weather.js, audio-cache.js, and netease.js', () => {
    for (const rel of ['server/weather.js', 'server/audio-cache.js', 'server/netease.js']) {
      execFileSync(process.execPath, ['--check', path.join(ROOT, rel)], { stdio: 'pipe' });
    }
  });

  await test('.env secrets (if present) are never hardcoded in server JS files', () => {
    const envPath = path.join(ROOT, '.env');
    if (!fs.existsSync(envPath)) {
      console.log('    [SKIP] local .env not present');
      return;
    }
    const envRaw = fs.readFileSync(envPath, 'utf8');
    const keys = [];
    for (const keyName of ['CAIYUN_API_KEY', 'DOUBAO_API_KEY']) {
      const m = envRaw.match(new RegExp(`^${keyName}\\s*=\\s*(.+)$`, 'm'));
      if (m && m[1].trim().length >= 8) keys.push([keyName, m[1].trim()]);
    }
    assert.ok(keys.some(([k]) => k === 'CAIYUN_API_KEY'), 'CAIYUN_API_KEY must be present in local .env');

    for (const rel of ['server/weather.js', 'server/audio-cache.js', 'server/netease.js', 'server/tts.js']) {
      const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      for (const [k, secret] of keys) {
        assert.strictEqual(
          content.includes(secret),
          false,
          `${rel} must never hardcode ${k}`
        );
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

    // Currently raining -> stops in 2 hours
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

    // Currently dry -> turns to light rain in 3 hours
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

    // Steady dry -> falls back to minutely/forecast_keypoint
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

  await test('fetchJson retries once after transient network error (300ms backoff)', async () => {
    const { geocodeCity } = require('../server/weather');
    const origFetch = global.fetch;
    let calls = 0;
    const t0 = Date.now();
    global.fetch = async () => {
      calls++;
      if (calls === 1) {
        throw new TypeError('fetch failed');
      }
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
      assert.strictEqual(hit.lon, 120.16);
    } finally {
      global.fetch = origFetch;
    }
  });

  await test('live geocodeCity("上海") and suffix retry ("上海市") return Shanghai CN coordinates', async () => {
    const { geocodeCity } = require('../server/weather');
    const sh = await geocodeCity('上海');
    assert.ok(sh.city.includes('上海'), `unexpected city: ${sh.city}`);
    assert.ok(sh.lat > 30 && sh.lat < 32, `unexpected lat: ${sh.lat}`);
    assert.ok(sh.lon > 120 && sh.lon < 123, `unexpected lon: ${sh.lon}`);
    assert.ok(sh.country, 'country should be populated');

    const shWithSuffix = await geocodeCity('上海市');
    assert.ok(shWithSuffix.lat > 30 && shWithSuffix.lat < 32, `suffix retry lat wrong: ${shWithSuffix.lat}`);
    assert.ok(shWithSuffix.lon > 120 && shWithSuffix.lon < 123, `suffix retry lon wrong: ${shWithSuffix.lon}`);
  });

  await test('live getWeather({ city: "上海" }) returns rich Caiyun forecast and caches for 10min', async () => {
    if (!fs.existsSync(path.join(ROOT, '.env')) && !process.env.CAIYUN_API_KEY) {
      console.log('    [SKIP] CAIYUN_API_KEY not configured');
      return;
    }
    const { getWeather } = require('../server/weather');
    const w = await getWeather({ city: '上海' });

    const validFx = new Set(['clear_day', 'clear_night', 'cloudy', 'rain', 'storm', 'snow', 'fog', 'wind']);
    assert.ok(validFx.has(w.fxKind), `invalid fxKind: ${w.fxKind}`);
    assert.strictEqual(typeof w.temperature, 'number');
    assert.ok(Number.isFinite(w.temperature), 'temperature must be finite number');
    assert.ok(typeof w.sunset === 'string' && /^\d{2}:\d{2}$/.test(w.sunset), `invalid sunset: ${w.sunset}`);
    assert.ok(typeof w.sunrise === 'string' && /^\d{2}:\d{2}$/.test(w.sunrise), `invalid sunrise: ${w.sunrise}`);
    assert.ok(typeof w.radioBrief === 'string' && w.radioBrief.includes('上海'), `unexpected radioBrief: ${w.radioBrief}`);
    assert.ok(w.radioBrief.includes('°C'), `radioBrief should contain temperature: ${w.radioBrief}`);
    assert.ok(w.fetchedAt > 0, 'fetchedAt should be positive timestamp');

    // Immediate second call should hit the 10-minute cache
    const w2 = await getWeather({ city: '上海' });
    assert.strictEqual(w2.fetchedAt, w.fetchedAt, 'second call should return cached weather');

    console.log(`    [INFO] Live Shanghai weather: ${w.skyconLabel} (${w.fxKind}) ${w.temperature}°C, sunset=${w.sunset}`);
    console.log(`    [INFO] radioBrief: ${w.radioBrief}`);
  });

  await test('netease.isTrialOrUnavailable catches gray, freeTrialInfo, and 30s VIP preview clips', () => {
    const netease = require('../server/netease');

    // Gray / unavailable
    assert.strictEqual(netease.isTrialOrUnavailable(null, { durationMs: 240000 }), true);
    assert.strictEqual(netease.isTrialOrUnavailable({ url: '', time: 0, freeTrialInfo: null }, { durationMs: 240000 }), true);

    // Explicit freeTrialInfo
    assert.strictEqual(
      netease.isTrialOrUnavailable(
        { url: 'https://example.com/a.mp3', time: 30000, freeTrialInfo: { start: 0, end: 30 } },
        { durationMs: 240000 }
      ),
      true
    );

    // Implicit 30s VIP preview clip without freeTrialInfo flag (full track > 60s)
    assert.strictEqual(
      netease.isTrialOrUnavailable(
        { url: 'https://example.com/preview.mp3', time: 30000, freeTrialInfo: null },
        { durationMs: 215000 }
      ),
      true
    );

    // Implicit 30s preview clip when song metadata is missing
    assert.strictEqual(
      netease.isTrialOrUnavailable(
        { url: 'https://example.com/preview.mp3', time: 30000, freeTrialInfo: null },
        null
      ),
      true
    );

    // Genuine short interlude track (durationMs <= 60s, time matches) -> playable!
    assert.strictEqual(
      netease.isTrialOrUnavailable(
        { url: 'https://example.com/interlude.mp3', time: 38000, freeTrialInfo: null },
        { durationMs: 38000 }
      ),
      false
    );

    // Normal full track -> playable!
    assert.strictEqual(
      netease.isTrialOrUnavailable(
        { url: 'https://example.com/full.mp3', time: 245000, freeTrialInfo: null },
        { durationMs: 245000 }
      ),
      false
    );
  });

  await test('preloadTrack & getCachedFile download and serve a real playable track from data/songs.json', async () => {
    const songsPath = path.join(ROOT, 'data', 'songs.json');
    if (!fs.existsSync(songsPath)) {
      console.log('    [SKIP] local data/songs.json not present');
      return;
    }
    const netease = require('../server/netease');
    const audioCache = require('../server/audio-cache');
    const songs = JSON.parse(fs.readFileSync(songsPath, 'utf8'));
    assert.ok(Array.isArray(songs) && songs.length > 0, 'data/songs.json must have songs');

    // Pick a real playable track from data/songs.json
    let targetSong = null;
    for (const s of songs.slice(0, 25)) {
      const urlInfo = await netease.getSongUrl(s.id);
      if (!netease.isTrialOrUnavailable(urlInfo, s)) {
        targetSong = s;
        break;
      }
    }
    assert.ok(targetSong, 'Expected at least 1 playable track in first 25 entries of data/songs.json');

    // Concurrent calls should deduplicate cleanly and succeed
    const [res1, res2] = await Promise.all([
      audioCache.preloadTrack(targetSong),
      audioCache.preloadTrack(targetSong),
    ]);

    assert.strictEqual(res1.ok, true, `preloadTrack failed: ${JSON.stringify(res1)}`);
    assert.strictEqual(res1.playable, true);
    assert.strictEqual(res1.isTrial, false);
    assert.ok(res1.cachedPath && fs.existsSync(res1.cachedPath), 'cachedPath must exist on disk');
    assert.strictEqual(res2.ok, true);
    assert.strictEqual(res2.cachedPath, res1.cachedPath);

    const cachedFile = audioCache.getCachedFile(targetSong.id);
    assert.strictEqual(cachedFile, res1.cachedPath, 'getCachedFile should return cached mp3 path');
    const size = fs.statSync(cachedFile).size;
    assert.ok(size > 16 * 1024, `cached audio should exceed 16KB, got ${size}`);

    // Subsequent call should hit cache immediately
    const res3 = await audioCache.preloadTrack(targetSong);
    assert.strictEqual(res3.ok, true);
    assert.strictEqual(res3.reason, 'cached');

    console.log(
      `    [INFO] Cached real track #${targetSong.id} (${targetSong.name} - ${targetSong.artist}): ${(size / 1024 / 1024).toFixed(2)} MB`
    );
  });

  await test('resolvePlayableTracks resolves playable songs and silently substitutes unavailable ones', async () => {
    const songsPath = path.join(ROOT, 'data', 'songs.json');
    if (!fs.existsSync(songsPath)) {
      console.log('    [SKIP] local data/songs.json not present');
      return;
    }
    const audioCache = require('../server/audio-cache');
    const songs = JSON.parse(fs.readFileSync(songsPath, 'utf8'));
    const sample = songs.slice(0, 40);

    // 1. Unresolvable/nonexistent track (no id) -> remote search must reject unrelated fuzzy hits and substitute from localSongs
    const resolved = await audioCache.resolvePlayableTracks(
      [
        { name: 'NonExistentGrayTrack_XYZ_98765', artist: sample[0].artist, reason: 'test sub' },
        { id: 999999999999, name: 'GrayById', artist: sample[0].artist, reason: 'gray id' },
      ],
      sample,
      [sample[0].id]
    );

    assert.strictEqual(resolved.length, 2, 'should substitute 2 playable tracks');
    for (const r of resolved) {
      assert.strictEqual(r.substituted, true, 'substituted flag must be true');
      assert.notStrictEqual(String(r.id), String(sample[0].id), 'must respect avoidIds');
    }
    assert.notStrictEqual(String(resolved[0].id), String(resolved[1].id), 'substitutes must not duplicate');
    assert.strictEqual(resolved[0].reason, 'test sub');

    // Join background preloads kicked off by resolvePlayableTracks so no .tmp file is interrupted
    const preResults = await Promise.all(resolved.map((t) => audioCache.preloadTrack(t)));
    for (const preRes of preResults) {
      assert.strictEqual(preRes.ok, true, `substituted track preload failed: ${JSON.stringify(preRes)}`);
    }
    console.log(
      `    [INFO] Substituted tracks: #${resolved[0].id} (${resolved[0].name}), #${resolved[1].id} (${resolved[1].name})`
    );
  });

  console.log(`\nAll ${passed} tests passed!`);
}

runTests().catch((err) => {
  console.error('\nTEST FAILED:', err);
  process.exit(1);
});
