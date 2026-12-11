/**
 * Regression guards for Doubao Seed-TTS 2.0 billing transparency and zero-waste synthesis:
 * 1. Official `X-Control-Require-Usage-Tokens-Return: *` header + real `usage.text_words` ledger persistence
 * 2. Caller AbortSignal / shouldAbort skips paid synthesis & avoids timeout double-billing retries
 * 3. `POST /api/radio/tune-station` aborts stale sequences BEFORE LLM & BEFORE paid TTS (0 wasted calls)
 * 4. Client socket disconnect mid-request aborts paid TTS cleanly
 * 5. `prepareBridgesForQueue` defaults to 1-seam lookahead while preserving cached ready lookups
 * 6. `feature-service` prepares chapters lazily 1 ahead on `onTrackPlayed` and skips remaining chapters on early exit
 * 7. Frontend `public/app.js` debounces FM tuner commits and aborts superseded tune fetches
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const ROOT = path.join(__dirname, '..');
const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'chrisfm-tts-billing-'));
process.env.CHRISFM_DATA_DIR = TMP_DATA;
process.env.CHRISFM_DISABLE_BACKGROUND = '1';
process.env.NODE_ENV = 'test';

const state = require(path.join(ROOT, 'server', 'state.js'));
const tts = require(path.join(ROOT, 'server', 'tts.js'));
const radioEngine = require(path.join(ROOT, 'server', 'radio-engine.js'));
const featureService = require(path.join(ROOT, 'server', 'feature-service.js'));
const voiceAssets = require(path.join(ROOT, 'server', 'voice-assets.js'));
const brain = require(path.join(ROOT, 'server', 'brain.js'));
const netease = require(path.join(ROOT, 'server', 'netease.js'));
const audioCache = require(path.join(ROOT, 'server', 'audio-cache.js'));
const { app } = require(path.join(ROOT, 'server', 'index.js'));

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

async function waitUntil(pred, timeoutMs = 1500, stepMs = 15) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (pred()) return true;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  return Boolean(pred());
}

function httpRequest(port, method, reqPath, body = null) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          Connection: 'close',
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, body: JSON.parse(raw) });
          } catch {
            resolve({ status: res.statusCode, body: raw });
          }
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function run() {
  console.log('\nRunning TTS billing & zero-waste regression guards...');
  const origFetch = global.fetch;
  const prevKey = process.env.DOUBAO_API_KEY;

  try {
    await test('B1: tts.js requests official usage header, persists real text_words, tracks cache hits & skips aborted/timeout retries', async () => {
      tts.resetUsageCacheForTest();
      process.env.DOUBAO_API_KEY = 'test-billing-key';
      const fakeAudioB64 = Buffer.alloc(1400, 0x33).toString('base64');
      const capturedHeaders = [];
      let fetchCalls = 0;

      global.fetch = async (_url, opts) => {
        fetchCalls += 1;
        capturedHeaders.push(opts.headers);
        return {
          ok: true,
          status: 200,
          text: async () =>
            `${JSON.stringify({ code: 0, message: '', data: fakeAudioB64 })}\n${JSON.stringify({
              code: 20000000,
              message: 'OK',
              data: null,
              usage: { text_words: 42 },
            })}\n`,
        };
      };

      const targetDir = path.join(TMP_DATA, 'tts');
      const res1 = await tts.synthesize('这一句测试文字只用于校验回执。', 'hean', { targetDir });
      assert.ok(res1 && !res1.cached, 'First synthesis must hit API');
      assert.strictEqual(res1.usageWords, 42, 'Must return server-reported usage.text_words');
      assert.strictEqual(
        capturedHeaders[0]['X-Control-Require-Usage-Tokens-Return'],
        '*',
        'Must send X-Control-Require-Usage-Tokens-Return: * header'
      );

      // Second identical call hits disk cache: 0 new API calls, 0 new billed chars
      const res2 = await tts.synthesize('这一句测试文字只用于校验回执。', 'hean', { targetDir });
      assert.ok(res2 && res2.cached && res2.usageWords === 0);
      assert.strictEqual(fetchCalls, 1);

      // Aborted caller signal skips API completely
      const ac = new AbortController();
      ac.abort();
      const resAborted = await tts.synthesize('已取消的句子绝不扣费。', 'hean', {
        targetDir,
        signal: ac.signal,
      });
      assert.strictEqual(resAborted, null);
      assert.strictEqual(fetchCalls, 1, 'Aborted signal must invoke 0 Doubao calls');

      // shouldAbort callback inside synthesizeParts skips remaining parts once flipped mid-flight
      let abortedAfterFirstPart = false;
      const baseFetch = global.fetch;
      global.fetch = async (url, opts) => {
        const resp = await baseFetch(url, opts);
        abortedAfterFirstPart = true;
        return resp;
      };
      const partsAborted = await tts.synthesizeParts(['第一段正常。', '第二段已被取代。'], 'hean', {
        targetDir,
        concurrency: 1,
        shouldAbort: () => abortedAfterFirstPart,
      });
      global.fetch = baseFetch;
      assert.strictEqual(fetchCalls, 2, 'Only first part should invoke Doubao when shouldAbort flips true');
      assert.ok(partsAborted[0].ttsUrl);
      assert.strictEqual(partsAborted[1].ttsUrl, '');

      // Timeout must NOT double-bill via retry
      let timeoutAttempts = 0;
      global.fetch = async (_url, opts) => {
        timeoutAttempts += 1;
        return new Promise((_resolve, reject) => {
          opts.signal.addEventListener('abort', () => {
            const e = new Error('aborted');
            e.name = 'AbortError';
            reject(e);
          });
        });
      };
      const timedOut = await tts.synthesizeParts(['超时不重发防重复扣费。'], 'hean', {
        targetDir,
        timeoutMs: 3000,
        totalBudgetMs: 12000,
      });
      assert.strictEqual(timeoutAttempts, 1, 'TTS timeout must NOT trigger duplicate retry billing');
      assert.strictEqual(timedOut[0].ttsUrl, '');

      // Flush and verify persistent tts-usage.json matches
      assert.strictEqual(tts.flushUsageLedger(), true);
      const usagePath = path.join(TMP_DATA, 'tts-usage.json');
      assert.strictEqual(fs.existsSync(usagePath), true);
      const stats = tts.getUsageStats();
      assert.strictEqual(stats.totals.apiCalls, 2);
      assert.strictEqual(stats.totals.billedChars, 84);
      assert.strictEqual(stats.totals.cacheHits, 1);
      assert.ok(stats.totals.abortedSkips >= 2);
      assert.strictEqual(stats.totals.retryCalls, 0);
      assert.strictEqual(stats.today.billedChars, 84);
    });

    await test('B2: /api/radio/tune-station aborts stale tunes BEFORE retuneByMood & BEFORE paid TTS, and exposes /api/tts/usage', async () => {
      const origFetchWeather = radioEngine.fetchWeatherSafe;
      const origRetune = brain.retuneByMood;
      const origSynthParts = tts.synthesizeParts;
      const origGetSongUrl = netease.getSongUrl;
      const origPreloadTracks = audioCache.preloadTracks;
      const origPreloadTrack = audioCache.preloadTrack;
      const origIsPlayable = audioCache.isTrackPlayable;
      const origSchedulePrewarm = radioEngine.schedulePrewarm;
      const origPrepareBridges = radioEngine.prepareBridgesForQueue;

      audioCache.preloadTracks = () => {};
      audioCache.preloadTrack = async () => null;
      audioCache.isTrackPlayable = async () => true;
      radioEngine.schedulePrewarm = () => {};
      radioEngine.prepareBridgesForQueue = () => ({ ready: {}, pending: [] });

      state.setSongs([
        { id: 81001, name: 'Track One', artist: 'Artist A', album: 'Alb' },
        { id: 81002, name: 'Track Two', artist: 'Artist B', album: 'Alb' },
        { id: 81003, name: 'Track Three', artist: 'Artist C', album: 'Alb' },
        { id: 81004, name: 'Track Four', artist: 'Artist D', album: 'Alb' },
      ]);
      state.updateSettings({ ttsEnabled: true, djLanguage: 'zh', pinnedHost: 'hean' });

      let releaseFirstWeather = null;
      let weatherCount = 0;
      let llmCalls = 0;
      let ttsCalls = 0;

      radioEngine.fetchWeatherSafe = async () => {
        weatherCount += 1;
        if (weatherCount === 1) {
          await new Promise((r) => {
            releaseFirstWeather = r;
          });
        }
        return null;
      };
      brain.retuneByMood = async ({ station }) => {
        llmCalls += 1;
        return {
          segmentTitle: station?.name || '切台',
          segmentType: 'bridge',
          parts: [`切到 ${station?.id || 'now'} 频点。`],
          say: `切到 ${station?.id || 'now'} 频点。`,
          tracks: [
            { id: 81001, name: 'Track One', artist: 'Artist A' },
            { id: 81002, name: 'Track Two', artist: 'Artist B' },
          ],
        };
      };
      netease.getSongUrl = async () => ({ url: 'https://example.com/ok.mp3' });
      tts.synthesizeParts = async (parts, _hostId, opts = {}) => {
        if (opts.shouldAbort && opts.shouldAbort()) return [];
        ttsCalls += 1;
        const list = Array.isArray(parts) ? parts : [parts];
        return list.map((text, idx) => ({
          text,
          ttsUrl: `/api/tts/tune_${ttsCalls}_${idx}.mp3`,
          file: `tune_${ttsCalls}_${idx}.mp3`,
          bytes: 1200,
        }));
      };

      const server = await new Promise((resolve) => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
      });
      try {
        const { port } = server.address();
        // Fire tune #1 (pauses inside weather), then immediately fire tune #2
        const req1Promise = httpRequest(port, 'POST', '/api/radio/tune-station', { stationId: 's1', seq: 1 });
        await waitUntil(() => typeof releaseFirstWeather === 'function', 1000);

        const req2 = await httpRequest(port, 'POST', '/api/radio/tune-station', { stationId: 's2', seq: 2 });
        assert.strictEqual(req2.status, 200);
        assert.strictEqual(req2.body.stale, undefined);
        assert.strictEqual(req2.body.stationId, 's2');

        // Now release tune #1 -> MUST exit stale BEFORE LLM and BEFORE TTS!
        releaseFirstWeather();
        const req1 = await req1Promise;
        assert.strictEqual(req1.status, 200);
        assert.strictEqual(req1.body.stale, true);
        assert.strictEqual(req1.body.ignored, true);
        assert.strictEqual(llmCalls, 1, 'Stale tune #1 must NEVER call brain.retuneByMood');
        assert.strictEqual(ttsCalls, 1, 'Stale tune #1 must NEVER call tts.synthesizeParts');

        // Also verify client disconnect mid-request aborts BEFORE paid TTS
        let releaseDisconnectLlm = null;
        brain.retuneByMood = async () => {
          await new Promise((r) => {
            releaseDisconnectLlm = r;
          });
          return {
            segmentTitle: '已断连',
            segmentType: 'bridge',
            parts: ['客户端早就刷新断开了。'],
            say: '客户端早就刷新断开了。',
            tracks: [{ id: 81003, name: 'Track Three', artist: 'Artist C' }],
          };
        };
        const rawPayload = JSON.stringify({ stationId: 's3', seq: 3 });
        const clientReq = http.request({
          hostname: '127.0.0.1',
          port,
          path: '/api/radio/tune-station',
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(rawPayload) },
        });
        clientReq.on('error', () => {});
        clientReq.write(rawPayload);
        clientReq.end();

        await waitUntil(() => typeof releaseDisconnectLlm === 'function', 1000);
        clientReq.destroy();
        await new Promise((r) => setTimeout(r, 40));
        releaseDisconnectLlm();
        await new Promise((r) => setTimeout(r, 80));
        assert.strictEqual(ttsCalls, 1, 'Disconnected client request must NEVER invoke paid TTS');

        // Verify /api/tts/usage and /api/voice-assets/stats expose ttsUsage
        const usageRes = await httpRequest(port, 'GET', '/api/tts/usage');
        assert.strictEqual(usageRes.status, 200);
        assert.strictEqual(usageRes.body.ok, true);
        assert.ok(usageRes.body.usage && typeof usageRes.body.usage.totals.billedChars === 'number');

        const statsRes = await httpRequest(port, 'GET', '/api/voice-assets/stats');
        assert.strictEqual(statsRes.status, 200);
        assert.ok(statsRes.body.ttsUsage && typeof statsRes.body.ttsUsage.totals.billedChars === 'number');
      } finally {
        radioEngine.fetchWeatherSafe = origFetchWeather;
        brain.retuneByMood = origRetune;
        tts.synthesizeParts = origSynthParts;
        netease.getSongUrl = origGetSongUrl;
        audioCache.preloadTracks = origPreloadTracks;
        audioCache.preloadTrack = origPreloadTrack;
        audioCache.isTrackPlayable = origIsPlayable;
        radioEngine.schedulePrewarm = origSchedulePrewarm;
        radioEngine.prepareBridgesForQueue = origPrepareBridges;
        radioEngine.invalidatePrewarm();
        await new Promise((r) => server.close(r));
      }
    });

    await test('B3: prepareBridgesForQueue defaults to 1-seam lookahead (never eagerly queues 3 uncached seams)', async () => {
      const origGenBridge = brain.generateBridge;
      const origSynthParts = tts.synthesizeParts;
      brain.generateBridge = async () => ({ segmentType: 'silence', parts: [], say: '' });
      tts.synthesizeParts = async () => [];
      try {
        assert.strictEqual(radioEngine.DEFAULT_BRIDGE_LOOKAHEAD, 1);
        const tracks = [
          { id: 95001, name: 'Song 1', artist: 'A1' },
          { id: 95002, name: 'Song 2', artist: 'A2' },
          { id: 95003, name: 'Song 3', artist: 'A3' },
          { id: 95004, name: 'Song 4', artist: 'A4' },
        ];
        // Pre-seed seam 2 in memory cache to ensure memory-only ready scan still returns cached later bridges
        radioEngine.storeBridge('95002->95003', {
          key: '95002->95003',
          segmentType: 'bridge',
          say: 'Cached later bridge',
          parts: [],
        });
        const prep = radioEngine.prepareBridgesForQueue({
          tracks,
          startIndex: 0,
          settings: { talkFrequency: 'normal', autoDj: true },
        });
        assert.deepStrictEqual(prep.pending, ['95001->95002'], 'Must only queue immediate next 1 seam for synthesis');
        assert.ok(prep.ready['95002->95003'], 'Already-cached later seam must still be returned in ready at 0 cost');
        await new Promise((r) => setTimeout(r, 40));
      } finally {
        brain.generateBridge = origGenBridge;
        tts.synthesizeParts = origSynthParts;
      }
    });

    await test('B4: feature-service prepares chapters lazily 1 ahead on onTrackPlayed and saves 0 wasted chapters on early exit', async () => {
      const origPreloadTracksB4 = audioCache.preloadTracks;
      audioCache.preloadTracks = () => {};
      try {
        voiceAssets.clearAssets('all');
        state.updateSettings({ djLanguage: 'zh', pinnedHost: 'hean', ttsEnabled: false });
        state.setSongs([
          { id: 96001, name: 'Return Song', artist: 'Daily Artist' },
          { id: 96002, name: 'Return Song 2', artist: 'Daily Artist' },
        ]);
        const album3 = {
          album: { id: 9699, name: 'Three Arc LP', artist: 'Lazy Band', publishTime: Date.UTC(2024, 0, 1) },
          songs: [
            { id: 96101, name: 'Cut 1', artist: 'Lazy Band', album: 'Three Arc LP', albumId: 9699 },
            { id: 96102, name: 'Cut 2', artist: 'Lazy Band', album: 'Three Arc LP', albumId: 9699 },
            { id: 96103, name: 'Cut 3', artist: 'Lazy Band', album: 'Three Arc LP', albumId: 9699 },
            { id: 96104, name: 'Cut 4', artist: 'Lazy Band', album: 'Three Arc LP', albumId: 9699 },
          ],
        };

        let calls = 0;
        const started = await featureService.startFeature(
          { kind: 'album', id: 9699, query: 'Three Arc LP' },
          {
            stateApi: state,
            netease: { getAlbum: async () => album3 },
            isPlayableFn: async () => true,
            runBackground: true,
            callModel: async () => {
              calls += 1;
              return JSON.stringify({
                segmentTitle: `第${calls}段`,
                parts: [`2024年 Lazy Band 的第${calls}段乐评。`],
                say: `2024年 Lazy Band 的第${calls}段乐评。`,
              });
            },
          }
        );

        assert.strictEqual(started.feature.totalChapters, 3);
        await waitUntil(
          () => featureService.getActiveSnapshot()?.chapters?.[1]?.status === 'ready',
          1500
        );
        await new Promise((r) => setTimeout(r, 80));
        const snapOnCh0 = featureService.getActiveSnapshot();
        assert.strictEqual(snapOnCh0.chapters[0].status, 'ready', 'Ch0 must be ready immediately');
        assert.strictEqual(snapOnCh0.chapters[1].status, 'ready', 'Ch1 must be lazily pre-prepared 1 chapter ahead');
        assert.strictEqual(snapOnCh0.chapters[2].status, 'pending', 'Ch2 must stay pending until playback enters Ch1');
        assert.strictEqual(snapOnCh0.status, 'playing', 'Closing must stay deferred while still on Ch0');
        const callsBeforeExit = calls;
        assert.ok(callsBeforeExit <= 3, `Only Ch0 + optional opening stinger + Ch1 may run on start (got ${callsBeforeExit})`);

        // Early exit on Chapter 0 -> Chapter 2 and closing are NEVER synthesized!
        featureService.endActive('exited');
        await new Promise((r) => setTimeout(r, 60));
        assert.strictEqual(calls, callsBeforeExit, 'Early exit must incur 0 LLM/TTS calls for untouched chapters');
      } finally {
        audioCache.preloadTracks = origPreloadTracksB4;
      }
    });

    await test('B5: public/app.js wires FM tuner debounce, AbortController cancellation & 1-seam requestBridges', () => {
      const appJs = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
      assert.ok(/const\s+STATION_TUNE_DEBOUNCE_MS\s*=\s*400/.test(appJs), 'app.js must define 400ms FM tuner debounce');
      assert.ok(/stationTuneAbortController\.abort\(\)/.test(appJs), 'app.js must abort superseded tune-station fetch');
      assert.ok(/signal:\s*controller\s*\?\s*controller\.signal\s*:\s*undefined/.test(appJs), 'tune-station fetch must pass AbortSignal');
      assert.ok(/const\s+end\s*=\s*Math\.min\(list\.length\s*-\s*2,\s*mappedStart\);/.test(appJs), 'requestBridges must check only 1 upcoming seam');
    });
  } finally {
    global.fetch = origFetch;
    if (prevKey === undefined) delete process.env.DOUBAO_API_KEY;
    else process.env.DOUBAO_API_KEY = prevKey;
    tts.resetUsageCacheForTest();
    try {
      fs.rmSync(TMP_DATA, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup errors
    }
  }

  console.log(`\nTTS billing guard tests: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
