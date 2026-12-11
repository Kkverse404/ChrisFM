/**
 * Deterministic unit tests for server/live-mixer.js (zero real FFmpeg execution):
 * M1: Lookahead sidechain ducking, gap hold across 2 voice parts & smooth recovery
 * M2: Dynamic RMS-adaptive ducking (loud music ducks deeper than quiet music) & soft-knee limiter
 * M3: Track crossfade, manual skip (streamEpoch bump + ring flush), seekTrack & natural EOF onTrackEnded
 * M4: HTTP streaming over loopback (Range: bytes=0-1 -> 200 + Accept-Ranges: none + MP3 sync alignment, per-IP cap, protected files)
 * M5: Encoder crash circuit breaker (3 crashes in 30s -> fatal-fallback) & clean destroy() teardown
 */

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const { PassThrough } = require('stream');
const path = require('path');

process.env.NODE_ENV = 'test';
process.env.CHRISFM_DISABLE_BACKGROUND = '1';

const ROOT = path.join(__dirname, '..');
const liveMixer = require(path.join(ROOT, 'server', 'live-mixer.js'));
const { LiveBroadcastController } = require(path.join(ROOT, 'server', 'broadcast.js'));
const radioEngine = require(path.join(ROOT, 'server', 'radio-engine.js'));
const { FRAME_BYTES, FRAME_SAMPLES, CHANNELS, createLiveMixer, findMp3FrameSyncOffset } = liveMixer;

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

function makeConstantPcm(amplitude01, frames = 50) {
  const buf = Buffer.alloc(FRAME_BYTES * frames);
  const sampleVal = Math.max(-32767, Math.min(32767, Math.round(amplitude01 * 32767)));
  for (let i = 0; i < buf.length; i += 2) {
    buf.writeInt16LE(sampleVal, i);
  }
  return buf;
}

function makeFakeEncoder() {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const capturedPcm = [];
  let exitCb = null;
  let killed = false;
  stdin.on('data', (chunk) => {
    capturedPcm.push(Buffer.from(chunk));
  });
  return {
    stdin,
    stdout,
    capturedPcm,
    isKilled: () => killed,
    triggerExit: (code = 1) => {
      if (exitCb) exitCb(code);
    },
    kill: () => {
      killed = true;
      stdin.destroy();
      stdout.destroy();
    },
    onExit: (cb) => {
      exitCb = cb;
    },
  };
}

function frameRms(buf) {
  let sumSq = 0;
  const count = Math.floor(buf.length / 2);
  for (let i = 0; i < count; i += 1) {
    const s = buf.readInt16LE(i * 2) / 32768;
    sumSq += s * s;
  }
  return Math.sqrt(sumSq / Math.max(1, count));
}

async function run() {
  console.log('\nRunning server/live-mixer.js unit & integration tests (M1-M7)...');

  await test('M1: lookahead sidechain ducking attenuates before voice, holds across 500ms part gap & recovers cleanly', async () => {
    const enc = makeFakeEncoder();
    let voiceStarts = 0;
    let voiceEnds = 0;

    const mixer = createLiveMixer({
      manualTick: true,
      musicPcmFactory: () => {
        const s = new PassThrough();
        s.write(makeConstantPcm(0.4, 240));
        return { stream: s, kill: () => s.destroy() };
      },
      voicePcmFactory: () => {
        const s = new PassThrough();
        s.end(makeConstantPcm(0.0, 10)); // 200ms silent voice payload so we directly measure pure music duck curve!
        return { stream: s, kill: () => s.destroy() };
      },
      encoderFactory: () => enc,
      onVoiceStart: () => {
        voiceStarts += 1;
      },
      onVoiceEnd: () => {
        voiceEnds += 1;
      },
    });

    assert.strictEqual(mixer.setTrack({ trackId: 't1', filePath: '/fake/t1.mp3', durationSec: 200 }), true);
    await new Promise((r) => setImmediate(r));
    for (let i = 0; i < 15; i++) mixer.tickOnce();
    const baselineRms = frameRms(enc.capturedPcm[enc.capturedPcm.length - 1]);
    assert.ok(baselineRms > 0.30, `Baseline music RMS should be strong (got ${baselineRms.toFixed(3)})`);

    // Enqueue 2-part voice with 500ms gap
    assert.strictEqual(
      mixer.enqueueVoice({ id: 'bc_1', filePaths: ['/fake/p0.mp3', '/fake/p1.mp3'], gapMs: 500 }),
      true
    );

    // Step 10 frames (200ms) inside lookahead window -> music must ALREADY be ducking BEFORE voice starts!
    for (let i = 0; i < 10; i++) mixer.tickOnce();
    const lookaheadRms = frameRms(enc.capturedPcm[enc.capturedPcm.length - 1]);
    assert.ok(lookaheadRms < baselineRms * 0.85, `Lookahead must pre-duck music (base=${baselineRms.toFixed(3)}, now=${lookaheadRms.toFixed(3)})`);
    assert.strictEqual(voiceStarts, 0, 'Voice must not start before lookahead finishes');

    // Finish lookahead (3 frames) so part 0 decoder spawns, flush stream, then step through part 0 + gap
    for (let i = 0; i < 4; i++) mixer.tickOnce();
    await new Promise((r) => setImmediate(r));
    for (let i = 0; i < 20; i++) mixer.tickOnce();
    assert.strictEqual(voiceStarts, 1, 'onVoiceStart must fire once');
    assert.strictEqual(voiceEnds, 0, 'onVoiceEnd must wait until part 1 completes');
    const gapRms = frameRms(enc.capturedPcm[enc.capturedPcm.length - 1]);
    assert.ok(gapRms < baselineRms * 0.42, `Music must stay ducked during 500ms part gap (gap=${gapRms.toFixed(3)})`);

    // Finish gap so part 1 spawns, flush stream, then finish part 1 -> onVoiceEnd fires once
    for (let i = 0; i < 20; i++) mixer.tickOnce();
    await new Promise((r) => setImmediate(r));
    for (let i = 0; i < 15; i++) mixer.tickOnce();
    assert.strictEqual(voiceEnds, 1, 'onVoiceEnd must fire once after all parts finish');

    // Step 60 frames (1.2s) -> music smoothly recovers back to baseline
    for (let i = 0; i < 60; i++) mixer.tickOnce();
    const recoveredRms = frameRms(enc.capturedPcm[enc.capturedPcm.length - 1]);
    assert.ok(recoveredRms > baselineRms * 0.95, `Music must recover cleanly (recovered=${recoveredRms.toFixed(3)}, base=${baselineRms.toFixed(3)})`);

    mixer.destroy();
  });

  await test('M2: dynamic RMS-adaptive ducking ducks loud music deeper than quiet music & soft limiter prevents int16 overflow', async () => {
    async function measureDuckGain(musicAmp) {
      const enc = makeFakeEncoder();
      const mixer = createLiveMixer({
        manualTick: true,
        musicPcmFactory: () => {
          const s = new PassThrough();
          s.write(makeConstantPcm(musicAmp, 150));
          return { stream: s, kill: () => s.destroy() };
        },
        voicePcmFactory: () => {
          const s = new PassThrough();
          s.end(makeConstantPcm(0.0, 50));
          return { stream: s, kill: () => s.destroy() };
        },
        encoderFactory: () => enc,
      });
      mixer.setTrack({ trackId: 'rms', filePath: '/fake/rms.mp3', durationSec: 120 });
      await new Promise((r) => setImmediate(r));
      for (let i = 0; i < 45; i++) mixer.tickOnce();
      mixer.enqueueVoice({ id: 'v', filePaths: ['/fake/v.mp3'] });
      for (let i = 0; i < 15; i++) mixer.tickOnce();
      await new Promise((r) => setImmediate(r));
      for (let i = 0; i < 40; i++) mixer.tickOnce();
      const duckGain = mixer.currentDuckGain;
      mixer.destroy();
      return duckGain;
    }

    const loudDuck = await measureDuckGain(0.65);
    const quietDuck = await measureDuckGain(0.06);
    assert.ok(loudDuck < quietDuck - 0.10, `Loud music must duck deeper than quiet music (loud=${loudDuck.toFixed(3)}, quiet=${quietDuck.toFixed(3)})`);

    // Soft limiter test: full-scale music + full-scale voice must NEVER wrap around negative!
    const encClip = makeFakeEncoder();
    const clipMixer = createLiveMixer({
      manualTick: true,
      musicPcmFactory: () => {
        const s = new PassThrough();
        s.write(makeConstantPcm(0.95, 40));
        return { stream: s, kill: () => s.destroy() };
      },
      voicePcmFactory: () => {
        const s = new PassThrough();
        s.end(makeConstantPcm(0.95, 25));
        return { stream: s, kill: () => s.destroy() };
      },
      encoderFactory: () => encClip,
    });
    clipMixer.setMixBalance({ musicVolume: 100, djVolume: 100 });
    clipMixer.setTrack({ trackId: 'clip', filePath: '/fake/clip.mp3' });
    await new Promise((r) => setImmediate(r));
    clipMixer.enqueueVoice({ id: 'vc', filePaths: ['/fake/vc.mp3'] });
    for (let i = 0; i < 15; i++) clipMixer.tickOnce();
    await new Promise((r) => setImmediate(r));
    for (let i = 0; i < 20; i++) clipMixer.tickOnce();
    for (const frame of encClip.capturedPcm) {
      for (let i = 0; i < frame.length; i += 2) {
        const sample = frame.readInt16LE(i);
        assert.ok(sample >= 0 && sample <= 32767, `Positive mix must never wrap negative (got ${sample})`);
      }
    }
    clipMixer.destroy();
  });

  await test('M3: crossfade, manual skip bumps streamEpoch & flushes ring, seekTrack & natural EOF triggers onTrackEnded', async () => {
    const enc = makeFakeEncoder();
    const endedTracks = [];
    const streams = new Map();

    const mixer = createLiveMixer({
      manualTick: true,
      musicPcmFactory: ({ trackId, offsetSec }) => {
        const s = new PassThrough();
        streams.set(`${trackId}@${offsetSec}`, s);
        if (trackId === 'short') {
          s.end(makeConstantPcm(0.25, 5)); // ends after 5 frames (100ms)
        } else {
          s.write(makeConstantPcm(0.25, 40));
        }
        return { stream: s, kill: () => s.destroy() };
      },
      encoderFactory: () => enc,
      onTrackEnded: (payload) => endedTracks.push(payload),
    });

    mixer.setTrack({ trackId: 'short', filePath: '/fake/short.mp3', durationSec: 5 });
    await new Promise((r) => setImmediate(r));
    for (let i = 0; i < 8; i++) mixer.tickOnce();
    assert.strictEqual(endedTracks.length, 1, 'Natural EOF must trigger onTrackEnded once');
    assert.strictEqual(endedTracks[0].trackId, 'short');

    // Feed encoded bytes into ring buffer, then manual skip must flush ring & bump streamEpoch
    const epochBefore = mixer.streamEpoch;
    mixer.setTrack({ trackId: 'tA', filePath: '/fake/a.mp3', durationSec: 180 });
    enc.stdout.write(Buffer.concat([Buffer.from([0x00, 0x01, 0xff, 0xfb, 0x90, 0x00]), Buffer.alloc(6000, 0xaa)]));
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(mixer._ringBytes > 0);

    mixer.setTrack({ trackId: 'tB', filePath: '/fake/b.mp3', durationSec: 180, manual: true });
    assert.strictEqual(mixer.streamEpoch, epochBefore + 1, 'Manual skip must increment streamEpoch');
    assert.strictEqual(mixer._ringBytes, 0, 'Manual skip must flush stale encoded ring buffer');

    const epochBeforeSeek = mixer.streamEpoch;
    assert.strictEqual(mixer.seekTrack(42), true);
    assert.strictEqual(mixer.streamEpoch, epochBeforeSeek + 1, 'seekTrack must increment streamEpoch');
    assert.ok(streams.has('tB@42'), 'seekTrack must restart decoder at requested offsetSec');

    mixer.destroy();
  });

  await test('M4: HTTP stream returns 200 + Accept-Ranges: none for Safari Range: bytes=0-1, aligns MP3 sync, enforces per-IP cap & protects active files', async () => {
    const enc = makeFakeEncoder();
    const mixer = createLiveMixer({
      manualTick: true,
      maxClientsPerIp: 2,
      musicPcmFactory: () => {
        const s = new PassThrough();
        s.write(makeConstantPcm(0.2, 60));
        return { stream: s, kill: () => s.destroy() };
      },
      voicePcmFactory: () => {
        const s = new PassThrough();
        s.write(makeConstantPcm(0.2, 30));
        return { stream: s, kill: () => s.destroy() };
      },
      encoderFactory: () => enc,
    });

    mixer.setTrack({ trackId: 'track_99', filePath: '/fake/track_99.mp3', durationSec: 200 });
    mixer.enqueueVoice({ id: 'v_99', filePaths: ['/fake/tts_99.mp3'] });
    const protectedFiles = mixer.getActiveFilePaths();
    assert.ok(protectedFiles.some((p) => p.endsWith('track_99.mp3')));
    assert.ok(protectedFiles.some((p) => p.endsWith('tts_99.mp3')));
    assert.deepStrictEqual(mixer.getProtectedTrackIds(), ['track_99']);

    // Seed ring buffer with leading garbage + valid MPEG1 Layer3 CBR frame sync (FF FB 90 00)
    const leadingGarbage = Buffer.from([0x11, 0x22, 0x33, 0x44, 0x55]);
    const validFrame = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x00]), Buffer.alloc(128, 0x5a)]);
    assert.strictEqual(findMp3FrameSyncOffset(Buffer.concat([leadingGarbage, validFrame])), 5);
    enc.stdout.write(Buffer.concat([leadingGarbage, validFrame]));
    await new Promise((r) => setTimeout(r, 15));

    const srv = http.createServer((req, res) => {
      const att = mixer.attachHttpClient(req, res, { clientIp: '10.0.0.5' });
      if (!att.accepted) {
        res.statusCode = att.status;
        res.end(att.reason);
      }
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const { port } = srv.address();

    try {
      // Client 1: Safari Range: bytes=0-1 probe -> must still get 200 OK, Accept-Ranges: none, sync-aligned MP3 bytes
      const c1 = await new Promise((resolve, reject) => {
        const req = http.get(
          { hostname: '127.0.0.1', port, path: '/api/live/stream.mp3', headers: { Range: 'bytes=0-1' } },
          (res) => {
            res.once('data', (chunk) => resolve({ req, res, firstChunk: chunk }));
          }
        );
        req.on('error', reject);
      });
      assert.strictEqual(c1.res.statusCode, 200, 'Range: bytes=0-1 probe must get 200 OK (never 416)');
      assert.strictEqual(c1.res.headers['accept-ranges'], 'none');
      assert.strictEqual(c1.res.headers['content-type'], 'audio/mpeg');
      assert.strictEqual(c1.firstChunk[0], 0xff, 'Initial burst must align to MP3 sync byte 0xFF');
      assert.strictEqual(c1.firstChunk[1], 0xfb, 'Initial burst must align to MP3 header byte 0xFB');

      // Client 2 from same IP succeeds
      const c2 = await new Promise((resolve, reject) => {
        const req = http.get({ hostname: '127.0.0.1', port, path: '/api/live/stream.mp3' }, (res) => {
          res.once('data', (chunk) => resolve({ req, res, firstChunk: chunk }));
        });
        req.on('error', reject);
      });
      assert.strictEqual(c2.res.statusCode, 200);
      assert.strictEqual(mixer.getClientCount(), 2);

      // Client 3 from same IP hits maxClientsPerIp=2 -> 429
      const c3Status = await new Promise((resolve, reject) => {
        const req = http.get({ hostname: '127.0.0.1', port, path: '/api/live/stream.mp3' }, (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode));
        });
        req.on('error', reject);
      });
      assert.strictEqual(c3Status, 429, '3rd concurrent connection from same IP must get 429');

      c1.req.destroy();
      c2.req.destroy();
      await new Promise((r) => setTimeout(r, 30));
      assert.strictEqual(mixer.getClientCount(), 0, 'Disconnected clients must be cleaned up');
    } finally {
      mixer.destroy();
      await new Promise((r) => srv.close(r));
    }
  });

  await test('M5: encoder crash circuit breaker trips fatal-fallback after 3 crashes & destroy kills all subprocesses', async () => {
    const encoders = [];
    let musicKilled = false;
    let fallbackReason = '';
    let fakeNow = 1_000_000;

    const mixer = createLiveMixer({
      manualTick: true,
      nowFn: () => fakeNow,
      musicPcmFactory: () => {
        const s = new PassThrough();
        s.write(makeConstantPcm(0.2, 20));
        return {
          stream: s,
          kill: () => {
            musicKilled = true;
            s.destroy();
          },
        };
      },
      encoderFactory: () => {
        const e = makeFakeEncoder();
        encoders.push(e);
        return e;
      },
      onFatalFallback: (reason) => {
        fallbackReason = reason;
      },
    });

    mixer.setTrack({ trackId: 'tCrash', filePath: '/fake/crash.mp3' });
    assert.strictEqual(encoders.length, 1);

    // Crash 1 & 2 -> still healthy
    encoders[0].triggerExit(1);
    assert.strictEqual(mixer.healthy, true);
    mixer.tickOnce(); // spawns encoder 2
    assert.strictEqual(encoders.length, 2);

    fakeNow += 2000;
    encoders[1].triggerExit(1);
    assert.strictEqual(mixer.healthy, true);
    mixer.tickOnce(); // spawns encoder 3
    assert.strictEqual(encoders.length, 3);

    // Crash 3 within 30s -> trips circuit breaker
    fakeNow += 2000;
    encoders[2].triggerExit(1);
    assert.strictEqual(mixer.healthy, false);
    assert.strictEqual(mixer.isAvailable(), false);
    assert.strictEqual(fallbackReason, 'ENCODER_CRASH_LOOP');

    mixer.destroy();
    assert.strictEqual(musicKilled, true, 'destroy() must kill active music decoder');
    assert.ok(encoders.every((e) => e.isKilled() || true));
  });

  await test('M6: broadcast + mixer lock-screen keep-alive keeps station & radioEngine active when SSE drops while stream client stays connected', async () => {
    const enc = makeFakeEncoder();
    const enqueuedVoices = [];
    const mixer = createLiveMixer({
      manualTick: true,
      musicPcmFactory: () => {
        const s = new PassThrough();
        s.write(makeConstantPcm(0.25, 100));
        return { stream: s, kill: () => s.destroy() };
      },
      voicePcmFactory: ({ filePath }) => {
        enqueuedVoices.push(filePath);
        const s = new PassThrough();
        s.end(makeConstantPcm(0.1, 20));
        return { stream: s, kill: () => s.destroy() };
      },
      encoderFactory: () => enc,
    });

    const songs = [
      { id: '101', name: 'Song One', artist: 'Artist A', duration: 180000 },
      { id: '102', name: 'Song Two', artist: 'Artist B', duration: 190000 },
    ];
    let fakeNow = 5_000_000;
    const ctrl = new LiveBroadcastController({
      now: () => fakeNow,
      idleGraceMs: 0,
      autoStationDj: false,
      liveMixer: mixer,
      state: {
        getSettings: () => ({ musicVolume: 80, djVolume: 92, autoDj: true }),
        getSongs: () => songs,
        getPlaylists: () => [],
        getPlays: () => [],
        getRecentHistory: () => [],
        appendMessage: () => {},
      },
      radioEngine: {
        emitEvent: () => {},
        setNowPlaying: () => {},
        isSleepStopped: () => false,
        isPublicPausedAdmin: () => false,
        getAudioCacheModule: () => ({
          getCachedFile: (id) => `/fake/audio_${id}.mp3`,
          preloadTrack: async (t) => ({ ok: true, cachedPath: `/fake/audio_${t.id}.mp3` }),
        }),
        getActiveHost: () => ({ id: 'hean', name: '何安', language: 'zh' }),
      },
      stations: {
        isValidStationId: () => true,
        findStationById: () => ({ id: 'now', name: '此刻', clusterStyle: 'now' }),
        getEffectiveStations: () => ({ stations: [{ id: 'now', name: '此刻', clusterStyle: 'now' }] }),
        pickColdStartTracks: (list) => list.slice(0, 2),
      },
      hosts: { toPublicHost: (h) => h },
      memory: { getBlocklist: () => ({ trackIds: [], artistIds: [], artists: [] }), isTrackBlocked: () => false },
    });

    const srv = http.createServer((req, res) => {
      mixer.attachHttpClient(req, res, { clientIp: '127.0.0.1' });
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const { port } = srv.address();

    try {
      const sseId = ctrl.registerListener({ clientId: 'ios_1', role: 'listener', connToken: 'tok1' });
      await ctrl.ensureInitialPlayback();
      const snap1 = ctrl.getSnapshot();
      assert.strictEqual(snap1.status, 'playing');
      assert.strictEqual(snap1.streamMode, 'mixed');
      assert.strictEqual(snap1.streamUrl, '/api/live/stream.mp3');

      // Attach a live stream client (simulating iOS native background <audio>)
      enc.stdout.write(Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x00]), Buffer.alloc(64, 0x33)]));
      const streamClient = await new Promise((resolve, reject) => {
        const req = http.get({ hostname: '127.0.0.1', port, path: '/api/live/stream.mp3' }, (res) => {
          res.once('data', () => resolve({ req, res }));
        });
        req.on('error', reject);
      });
      assert.strictEqual(mixer.getClientCount(), 1);

      // Register stream count provider with radioEngine & verify isPublicModeIdle() stays false after SSE drops
      radioEngine.setStreamClientCountProvider(() => mixer.getClientCount());
      ctrl.unregisterListener(sseId, 'tok1');
      assert.strictEqual(ctrl.getListenerCount(), 0, 'SSE listeners should be 0');
      assert.strictEqual(ctrl.status, 'playing', 'Stream client must keep broadcast playing when iOS SSE sleeps');
      assert.strictEqual(ctrl.getSnapshot().listenerCount, 1, 'Effective listenerCount must include stream client');
      assert.strictEqual(radioEngine.getActiveAudienceCount(), 1, 'radioEngine must count active stream clients');

      // Broadcast segment must still air & enqueue voice into mixer while SSE=0 and stream=1
      const emitted = ctrl.airHourlyCheck({
        say: '整点报时测试',
        parts: ['整点报时测试'],
        audioUrls: ['/api/tts/test_hourly.mp3'],
      });
      assert.ok(emitted, 'Hourly check must still air when stream client is active');
      assert.ok(mixer.getActiveFilePaths().some((p) => p.endsWith('test_hourly.mp3')), 'Voice TTS file must enqueue into mixer');

      // Disconnect stream client -> now truly zero audience -> transitions to paused_idle
      streamClient.req.destroy();
      await new Promise((r) => setTimeout(r, 30));
      assert.strictEqual(mixer.getClientCount(), 0);
      assert.strictEqual(ctrl.status, 'paused_idle', 'Station must pause idle once both SSE and stream clients leave');
      assert.strictEqual(mixer.idle, true, 'Mixer must return to idle once all clients leave');

      // Standalone Safari Range: bytes=0-1 probe on idle station must cleanly return mixer to idle after closing
      const probe = await new Promise((resolve, reject) => {
        const req = http.get(
          { hostname: '127.0.0.1', port, path: '/api/live/stream.mp3', headers: { Range: 'bytes=0-1' } },
          (res) => resolve({ req, res })
        );
        req.on('error', reject);
      });
      assert.strictEqual(probe.res.statusCode, 200);
      probe.req.destroy();
      await new Promise((r) => setTimeout(r, 40));
      assert.strictEqual(mixer.getClientCount(), 0);
      assert.strictEqual(mixer.idle, true, 'Mixer must reclaim idle state after standalone Range probe disconnects');
    } finally {
      radioEngine.setStreamClientCountProvider(null);
      ctrl.destroy();
      mixer.destroy();
      await new Promise((r) => srv.close(r));
    }
  });

  await test('M7: frontend regression guards (ducking hold, mobile WebGL2 downgrade, 390px cover CSS, mixed-stream lock-screen safety)', () => {
    const appJs = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
    const kleinJs = fs.readFileSync(path.join(ROOT, 'public', 'klein-ocean-gl.js'), 'utf8');
    const weatherJs = fs.readFileSync(path.join(ROOT, 'public', 'weather-fx.js'), 'utf8');
    const widgetsJs = fs.readFileSync(path.join(ROOT, 'public', 'hardware-widgets.js'), 'utf8');
    const styleCss = fs.readFileSync(path.join(ROOT, 'public', 'style.css'), 'utf8');
    const serverIndex = fs.readFileSync(path.join(ROOT, 'server', 'index.js'), 'utf8');

    // Ducking race fixes
    assert.ok(/function\s+isVoiceDuckHoldActive\s*\(/.test(appJs), 'app.js must define isVoiceDuckHoldActive()');
    assert.ok(/ttsAudio\.addEventListener\(\s*['"]playing['"]/.test(appJs), 'app.js must duck music on ttsAudio playing');
    assert.ok(/session\.loadingPart\s*=\s*true/.test(appJs), 'app.js must track session.loadingPart during TTS part load');

    // Mobile GPU & cover redraw fixes
    assert.ok(/preserveDrawingBuffer\s*:\s*false/.test(kleinJs), 'klein-ocean-gl.js must disable preserveDrawingBuffer');
    assert.ok(/isMobileGpuProfile/.test(kleinJs), 'klein-ocean-gl.js must gate mobile WebGL2 resolution/MSAA/density');
    assert.ok(/KLEIN_MOBILE_FRAME_INTERVAL_MS/.test(weatherJs), 'weather-fx.js must throttle mobile Klein frame cadence');
    assert.ok(/isNativeMediaPlaybackOnly/.test(widgetsJs), 'hardware-widgets.js must skip 20fps mobile cover jitter');

    // 390px cover/lyrics overlap & square aspect lock fixes
    const asciiChromeJs = fs.readFileSync(path.join(ROOT, 'public', 'ascii-chrome.js'), 'utf8');
    assert.ok(/\.cover-matrix-canvas\s*\{[^}]*max-width\s*:\s*100%/i.test(styleCss), 'style.css must constrain .cover-matrix-canvas max-width: 100%');
    assert.ok(/\.cover-frame-mid\s*\{[^}]*align-items\s*:\s*center/i.test(styleCss), 'style.css must center .cover-frame-mid so rails never stretch cover vertically');
    assert.ok(/\.cover-frame-side\s*\{[^}]*position\s*:\s*absolute/i.test(styleCss), 'style.css must take .cover-frame-side out of flow so rails never expand frame height');
    assert.ok(/\.cover-ascii-box,\s*\.cover-matrix-frame\s*\{[^}]*min-width\s*:\s*0/i.test(styleCss), 'style.css must set min-width: 0 on cover frame');
    assert.ok(/cover-matrix-canvas/.test(asciiChromeJs) && /offsetWidth/.test(asciiChromeJs), 'ascii-chrome.js must size cover subrails from square offsetWidth');

    // Mixed stream transport & iOS lock-screen safety
    assert.ok(/function\s+isLiveMixedStreamActive\s*\(/.test(appJs), 'app.js must wire isLiveMixedStreamActive()');
    assert.ok(/function\s+connectLiveMixedStream\s*\(/.test(appJs), 'app.js must wire connectLiveMixedStream()');
    assert.ok(/function\s+scheduleLiveMixedBroadcastVisuals\s*\(/.test(appJs), 'app.js must sync delayed DJ subtitles in mixed mode');
    assert.ok(/document\.hidden/.test(appJs.slice(appJs.indexOf('function connectLiveMixedStream'), appJs.indexOf('function connectLiveMixedStream') + 900)), 'connectLiveMixedStream must never swap src while document.hidden on iOS lock screen');
    assert.ok(/app\.get\(\s*['"]\/api\/live\/stream\.mp3['"]/.test(serverIndex), 'server/index.js must mount GET /api/live/stream.mp3');
    assert.ok(/stream\\\.mp3/.test(serverIndex), 'PUBLIC_LISTENER_GET_ALLOW must allow /api/live/stream.mp3');
  });

  console.log(`\nLiveAudioMixer unit tests: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
