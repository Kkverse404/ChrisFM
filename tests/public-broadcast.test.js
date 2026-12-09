const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const access = require('../server/access');
const {
  LiveBroadcastController,
  findHotlineInsertIndex,
  detectBandOrFeatureRequest,
  splitBroadcastIntoOutroAndIntro,
} = require('../server/broadcast');

async function runTests() {
  let passed = 0;
  async function test(name, fn) {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  }

  console.log('Running public-broadcast & access control test suite (B1-B6)...');

  // B1: Role resolution & anti-spoof header checks
  await test('B1: Admin IP allowlist (lax + internal) vs public listener + anti-spoof untrusted socket', () => {
    const prevMode = process.env.CHRISFM_PUBLIC_MODE;
    process.env.CHRISFM_PUBLIC_MODE = '1';
    try {
      // Direct Tailscale / internal loopback -> admin
      assert.strictEqual(
        access.resolveClientContext({ socket: { remoteAddress: '127.0.0.1' }, headers: {} }).role,
        'admin'
      );
      assert.strictEqual(
        access.resolveClientContext({ socket: { remoteAddress: '100.109.167.22' }, headers: {} }).role,
        'admin'
      );
      // Via trusted lax proxy (100.102.77.82) from lax exit IP -> admin
      assert.strictEqual(
        access.resolveClientContext({
          socket: { remoteAddress: '100.102.77.82' },
          headers: { 'x-chrisfm-client-ip': '179.255.126.9', 'x-chrisfm-admin-gate': '1' },
        }).role,
        'admin'
      );
      // Via trusted lax proxy from public internet IP -> listener
      const pubCtx = access.resolveClientContext({
        socket: { remoteAddress: '100.102.77.82' },
        headers: { 'x-chrisfm-client-ip': '203.0.113.45', 'x-chrisfm-admin-gate': '0' },
      });
      assert.strictEqual(pubCtx.role, 'listener');
      assert.strictEqual(pubCtx.canControl, false);
      assert.strictEqual(pubCtx.clientIp, '203.0.113.45');

      // Direct spoof attempt from untrusted public IP sending fake admin headers -> strictly listener
      const spoofCtx = access.resolveClientContext({
        socket: { remoteAddress: '198.51.100.88' },
        headers: {
          'x-chrisfm-client-ip': '127.0.0.1',
          'x-chrisfm-admin-gate': '1',
          'x-forwarded-for': '179.255.126.9',
        },
      });
      assert.strictEqual(spoofCtx.role, 'listener');
      assert.strictEqual(spoofCtx.canControl, false);
      assert.strictEqual(spoofCtx.clientIp, '198.51.100.88');
    } finally {
      if (prevMode === undefined) delete process.env.CHRISFM_PUBLIC_MODE;
      else process.env.CHRISFM_PUBLIC_MODE = prevMode;
    }
  });

  // B2: 10-second per-IP anti-flood hotline rate limiter
  await test('B2: HotlineRateLimiter enforces 10s per-IP cooldown, concurrency lock, and independent IPs', () => {
    const limiter = new access.HotlineRateLimiter({ cooldownMs: 10000 });
    const t0 = 1_700_000_000_000;

    const first = limiter.tryAcquire('203.0.113.10', t0);
    assert.strictEqual(first.ok, true);

    // Concurrent same-ms attempt blocked while in-flight
    const inflightBlocked = limiter.tryAcquire('203.0.113.10', t0);
    assert.strictEqual(inflightBlocked.ok, false);
    assert.strictEqual(inflightBlocked.reason, 'inflight');
    first.release();

    // 3 seconds later -> still blocked with retryAfterSec = 7
    const tooSoon = limiter.tryAcquire('203.0.113.10', t0 + 3000);
    assert.strictEqual(tooSoon.ok, false);
    assert.strictEqual(tooSoon.retryAfterSec, 7);

    // Different public IP -> unaffected
    const otherIp = limiter.tryAcquire('203.0.113.11', t0 + 3000);
    assert.strictEqual(otherIp.ok, true);
    otherIp.release();

    // After 10 seconds -> allowed again
    const allowedAgain = limiter.tryAcquire('203.0.113.10', t0 + 10000);
    assert.strictEqual(allowedAgain.ok, true);
    allowedAgain.release();
  });

  // B3: Non-preempting FIFO hotline & band feature insertion order
  await test('B3: Hotlines and band features append strictly after existing hotlines/features without cutting in line', async () => {
    let fakeNow = 1_700_000_000_000;
    const mockSongs = [
      { id: '1', name: 'Now Playing', artist: 'Init Band', duration: 200000 },
      { id: '2', name: 'Station Fill 1', artist: 'Fill Artist 1', duration: 190000 },
      { id: '3', name: 'Station Fill 2', artist: 'Fill Artist 2', duration: 190000 },
      { id: '10', name: '晴天', artist: '周杰伦', duration: 240000 },
      { id: '11', name: '夜曲', artist: '周杰伦', duration: 230000 },
      { id: '20', name: 'My Jinji', artist: '落日飞车', duration: 360000 },
      { id: '21', name: 'Burgundy Red', artist: '落日飞车', duration: 280000 },
      { id: '22', name: 'Slow', artist: '落日飞车', duration: 250000 },
      { id: '30', name: '大风吹', artist: '草东没有派对', duration: 230000 },
    ];
    const emitted = [];
    const ctrl = new LiveBroadcastController({
      now: () => fakeNow,
      idleGraceMs: 0,
      deps: {},
      state: {
        getSettings: () => ({ ttsEnabled: false, activeStationId: 'now', djLanguage: 'zh' }),
        getSongs: () => mockSongs,
        getPlaylists: () => [],
        getStations: () => null,
        getTrackTags: () => ({ version: 1, tracks: {} }),
        getPlays: () => [],
        getCookie: () => '',
        recordPlay: () => {},
        appendMessage: () => [],
      },
      memory: {
        getBlocklist: () => ({ version: 1, trackIds: [], artists: [] }),
        isTrackBlocked: () => false,
        filterBlockedTracks: (arr) => arr,
        splitTrackArtists: (s) => String(s || '').split('/').map((x) => x.trim()).filter(Boolean),
      },
      radioEngine: {
        emitEvent: (t, p) => emitted.push({ t, p }),
        getCachedWeather: () => null,
        getActiveHost: () => ({ id: 'luyunzhou', name: '陆云舟', speaker: 'zh' }),
        setNowPlaying: () => {},
        getAudioCacheModule: () => null,
      },
      brain: { chatWithDJ: null },
      tts: { hasApiKey: () => false, splitSpeechParts: (s) => [s] },
      netease: { searchSongs: async () => [] },
    });

    ctrl.currentTrack = { id: '1', name: 'Now Playing', artist: 'Init Band', durationSec: 200, origin: 'station' };
    ctrl.queue = [
      { id: '2', name: 'Station Fill 1', artist: 'Fill Artist 1', durationSec: 190, origin: 'station' },
      { id: '3', name: 'Station Fill 2', artist: 'Fill Artist 2', durationSec: 190, origin: 'station' },
    ];
    ctrl.status = 'playing';
    ctrl.trackStartedAtMs = fakeNow;
    ctrl.registerListener({ clientId: 'u1', role: 'listener', nickname: 'Alice' });

    const prevDisableLlm = process.env.CHRISFM_DISABLE_HOTLINE_LLM;
    process.env.CHRISFM_DISABLE_HOTLINE_LLM = '1';
    try {
      // Hotline 1: Alice requests 《晴天》 -> placed at index 0 (after currentTrack, never interrupts currentTrack)
      const h1 = ctrl.submitHotline({ username: 'Alice', message: '想听《晴天》', clientIp: '203.0.113.1' });
      await h1.readyPromise;
      assert.strictEqual(ctrl.currentTrack.id, '1', 'Hotline must NEVER interrupt currently playing song');
      assert.strictEqual(ctrl.queue[0].id, '10', 'First hotline queued right after current track');
      assert.strictEqual(ctrl.queue[0].requester, 'Alice');

      // Hotline 2: Bob requests band feature 「落日飞车乐队」 -> placed strictly AFTER Alice's song (index 1..3)
      const h2 = ctrl.submitHotline({ username: 'Bob', message: '想听落日飞车乐队特辑', clientIp: '203.0.113.2' });
      await h2.readyPromise;
      assert.strictEqual(ctrl.queue[0].id, '10', 'Alice stays at front');
      assert.deepStrictEqual(
        ctrl.queue.slice(1, 4).map((t) => t.id),
        ['20', '21', '22'],
        'Band feature block queued contiguously after previous hotline'
      );
      assert.strictEqual(ctrl.queue[1].origin, 'feature_hotline');
      assert.strictEqual(ctrl.queue[1].featureGroupId, ctrl.queue[3].featureGroupId);

      // Hotline 3: Carol requests 《大风吹》 -> placed strictly AFTER entire band feature (index 4), never cutting inside
      const h3 = ctrl.submitHotline({ username: 'Carol', message: '想听《大风吹》', clientIp: '203.0.113.3' });
      await h3.readyPromise;
      assert.deepStrictEqual(
        ctrl.queue.slice(0, 5).map((t) => t.id),
        ['10', '20', '21', '22', '30'],
        'Subsequent hotline song placed strictly after entire band feature block'
      );
      assert.strictEqual(ctrl.queue[4].requester, 'Carol');
      assert.strictEqual(ctrl.queue[5].id, '2', 'Default station filler tracks remain behind protected hotlines');
    } finally {
      if (prevDisableLlm === undefined) delete process.env.CHRISFM_DISABLE_HOTLINE_LLM;
      else process.env.CHRISFM_DISABLE_HOTLINE_LLM = prevDisableLlm;
      ctrl.destroy();
    }
  });

  // B4: Outro (end of current song) + Intro (start of next song) timed broadcast
  await test('B4: Broadcast fires outro near track end and intro right when next track starts', async () => {
    let fakeNow = 1_700_000_000_000;
    const broadcasts = [];
    const ctrl = new LiveBroadcastController({
      now: () => fakeNow,
      outroLeadSec: 14,
      state: {
        getSettings: () => ({ ttsEnabled: false }),
        getSongs: () => [],
        getPlaylists: () => [],
        getStations: () => null,
        getTrackTags: () => ({ version: 1, tracks: {} }),
        getPlays: () => [],
        getCookie: () => '',
        recordPlay: () => {},
        appendMessage: () => [],
      },
      radioEngine: {
        emitEvent: (t, p) => {
          if (t === 'live-broadcast') broadcasts.push(p);
        },
        setNowPlaying: () => {},
        getAudioCacheModule: () => null,
      },
    });

    const split = splitBroadcastIntoOutroAndIntro({
      host: { id: 'luyunzhou', name: '陆云舟' },
      segmentTitle: '观众热线 · Alice',
      text: '刚才听众 Alice 打进热线点歌。 接下来送出《晴天》。',
      parts: ['刚才听众 Alice 打进热线点歌。', '接下来送出《晴天》。'],
      audioUrls: ['/api/tts/a.mp3', '/api/tts/b.mp3'],
      callerName: 'Alice',
      isHotline: true,
      hotlineId: 'hl_1',
    });

    ctrl.currentTrack = { id: '1', name: 'Song 1', artist: 'A', durationSec: 120, origin: 'station' };
    ctrl.queue = [
      {
        id: '10',
        name: '晴天',
        artist: '周杰伦',
        durationSec: 200,
        origin: 'hotline',
        hotlineId: 'hl_1',
        requester: 'Alice',
        pendingOutro: split.outro,
        pendingIntro: split.intro,
      },
    ];
    ctrl.status = 'playing';
    ctrl.trackStartedAtMs = fakeNow;
    ctrl.registerListener({ clientId: 'u1', role: 'listener', nickname: 'Alice' });

    // Mid-song (t = 60s): ZERO broadcast fired (never interrupts mid-song)
    fakeNow += 60_000;
    await ctrl.tick();
    assert.strictEqual(broadcasts.length, 0, 'Must NOT broadcast mid-song');

    // End of song (t = 110s, 10s remaining <= 14s lead): outro fires!
    fakeNow += 50_000;
    await ctrl.tick();
    assert.strictEqual(broadcasts.length, 1);
    assert.strictEqual(broadcasts[0].kind, 'outro');
    assert.ok(broadcasts[0].text.includes('Alice'));
    assert.strictEqual(ctrl.currentTrack.id, '1', 'Still finishing Song 1 during outro');

    // Track ends (t = 120s): switches to track 10 and fires intro!
    fakeNow += 10_000;
    await ctrl.tick();
    assert.strictEqual(ctrl.currentTrack.id, '10');
    assert.strictEqual(broadcasts.length, 2);
    assert.strictEqual(broadcasts[1].kind, 'intro');
    assert.ok(broadcasts[1].text.includes('晴天'));
    ctrl.destroy();
  });

  // B5: Auto-pause when nobody listens & auto-resume on listener join (respecting admin pause)
  await test('B5: Auto-pauses when listener count drops to 0 and resumes when someone joins; respects admin pause', async () => {
    let fakeNow = 1_700_000_000_000;
    const ctrl = new LiveBroadcastController({
      now: () => fakeNow,
      idleGraceMs: 0,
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
      },
    });
    ctrl.currentTrack = { id: '1', name: 'Song 1', artist: 'A', durationSec: 200, origin: 'station' };
    ctrl.status = 'playing';
    ctrl.trackStartedAtMs = fakeNow;

    ctrl.registerListener({ clientId: 'c1', role: 'listener', nickname: 'Listener1' });
    fakeNow += 45_000;
    assert.strictEqual(Math.round(ctrl.getCurrentPositionSec()), 45);

    // Last listener leaves -> auto-pause at 45s
    ctrl.unregisterListener('c1');
    assert.strictEqual(ctrl.status, 'paused_idle');
    assert.strictEqual(Math.round(ctrl.pausedOffsetSec), 45);

    // 5 minutes pass with nobody listening -> playback position stays frozen at 45s
    fakeNow += 300_000;
    assert.strictEqual(Math.round(ctrl.getCurrentPositionSec()), 45);

    // New listener joins -> auto-resumes from 45s
    ctrl.registerListener({ clientId: 'c2', role: 'listener', nickname: 'Listener2' });
    assert.strictEqual(ctrl.status, 'playing');
    assert.strictEqual(Math.round(ctrl.getCurrentPositionSec()), 45);
    fakeNow += 10_000;
    assert.strictEqual(Math.round(ctrl.getCurrentPositionSec()), 55);

    // Admin pauses -> remains paused even when another listener joins
    await ctrl.adminControl('pause');
    assert.strictEqual(ctrl.status, 'paused_admin');
    ctrl.registerListener({ clientId: 'c3', role: 'listener', nickname: 'Listener3' });
    assert.strictEqual(ctrl.status, 'paused_admin', 'Admin pause must not be overridden by joining listener');
    ctrl.destroy();
  });

  // B6: Live HTTP integration test for public mode access gate & 429 hotline rate limit
  await test('B6: HTTP integration enforces 403 on admin routes for public IP, 202/429 on /api/hotline, and 200 for lax admin IP', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrisfm-pub-http-'));
    const prevDataDir = process.env.CHRISFM_DATA_DIR;
    const prevPublic = process.env.CHRISFM_PUBLIC_MODE;
    const prevDisableBg = process.env.CHRISFM_DISABLE_BACKGROUND;
    const prevDisableLlm = process.env.CHRISFM_DISABLE_HOTLINE_LLM;

    process.env.CHRISFM_DATA_DIR = tempDir;
    process.env.CHRISFM_PUBLIC_MODE = '1';
    process.env.CHRISFM_DISABLE_BACKGROUND = '1';
    process.env.CHRISFM_DISABLE_HOTLINE_LLM = '1';

    let server = null;
    try {
      access.defaultHotlineLimiter.reset();
      const { app } = require('../server/index');
      server = await new Promise((resolve) => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
      });
      const base = `http://127.0.0.1:${server.address().port}`;

      const publicHeaders = {
        'Content-Type': 'application/json',
        'X-ChrisFM-Client-IP': '203.0.113.77',
        'X-ChrisFM-Admin-Gate': '0',
      };
      const laxAdminHeaders = {
        'Content-Type': 'application/json',
        'X-ChrisFM-Client-IP': '179.255.126.9',
        'X-ChrisFM-Admin-Gate': '1',
      };

      // Public listener GET /api/state -> 200 with listener role & sanitized fields
      const pubState = await fetch(`${base}/api/state`, { headers: publicHeaders }).then((r) => r.json());
      assert.strictEqual(pubState.access.role, 'listener');
      assert.strictEqual(pubState.access.canControl, false);
      assert.strictEqual(pubState.taste, undefined, 'Listener state must not expose private taste markdown');

      // Public listener blocked (403) on admin-only routes
      for (const [method, url, body] of [
        ['POST', '/api/live/control', { action: 'next' }],
        ['POST', '/api/radio/tune-station', { stationId: 'fresh' }],
        ['POST', '/api/settings', { fontFamily: 'maple' }],
        ['POST', '/api/chat', { message: '下一首' }],
        ['GET', '/api/memory', null],
        ['GET', '/api/blocklist', null],
      ]) {
        const res = await fetch(`${base}${url}`, {
          method,
          headers: publicHeaders,
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        assert.strictEqual(res.status, 403, `Public listener ${method} ${url} must be 403, got ${res.status}`);
      }

      // Public listener hotline: missing username -> 400
      const noName = await fetch(`${base}/api/hotline`, {
        method: 'POST',
        headers: publicHeaders,
        body: JSON.stringify({ message: '你好' }),
      });
      assert.strictEqual(noName.status, 400);

      // Public listener hotline #1 -> 202 accepted
      const hl1 = await fetch(`${base}/api/hotline`, {
        method: 'POST',
        headers: publicHeaders,
        body: JSON.stringify({ username: '夜航听众', message: '今晚好安静呀' }),
      });
      assert.strictEqual(hl1.status, 202);
      const hl1Body = await hl1.json();
      assert.strictEqual(hl1Body.ok, true);
      assert.strictEqual(hl1Body.queued, true);

      // Public listener hotline #2 immediately -> 429 rate limited
      const hl2 = await fetch(`${base}/api/hotline`, {
        method: 'POST',
        headers: publicHeaders,
        body: JSON.stringify({ username: '夜航听众', message: '连发一条' }),
      });
      assert.strictEqual(hl2.status, 429);
      const hl2Body = await hl2.json();
      assert.strictEqual(hl2Body.code, 'RATE_LIMITED');
      assert.ok(hl2Body.retryAfterSec >= 1 && hl2Body.retryAfterSec <= 10);

      // Lax admin GET /api/state -> role admin, POST /api/live/control -> 200
      const adminState = await fetch(`${base}/api/state`, { headers: laxAdminHeaders }).then((r) => r.json());
      assert.strictEqual(adminState.access.role, 'admin');
      assert.strictEqual(adminState.access.canControl, true);
      const adminCtrl = await fetch(`${base}/api/live/control`, {
        method: 'POST',
        headers: laxAdminHeaders,
        body: JSON.stringify({ action: 'pause' }),
      });
      assert.strictEqual(adminCtrl.status, 200);
    } finally {
      if (server) await new Promise((r) => server.close(r));
      access.defaultHotlineLimiter.reset();
      if (prevDataDir === undefined) delete process.env.CHRISFM_DATA_DIR;
      else process.env.CHRISFM_DATA_DIR = prevDataDir;
      if (prevPublic === undefined) delete process.env.CHRISFM_PUBLIC_MODE;
      else process.env.CHRISFM_PUBLIC_MODE = prevPublic;
      if (prevDisableBg === undefined) delete process.env.CHRISFM_DISABLE_BACKGROUND;
      else process.env.CHRISFM_DISABLE_BACKGROUND = prevDisableBg;
      if (prevDisableLlm === undefined) delete process.env.CHRISFM_DISABLE_HOTLINE_LLM;
      else process.env.CHRISFM_DISABLE_HOTLINE_LLM = prevDisableLlm;
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  // B7: normalizeDurationSec reads durationMs accurately (never hardcoding 215s), and tick() prevents async re-entrancy
  await test('B7: durationMs is respected accurately & tick() guards against async re-entrancy double-advance', async () => {
    let fakeNow = 1_700_000_000_000;
    const ctrl = new LiveBroadcastController({
      now: () => fakeNow,
      autoStationDj: false,
      state: {
        getSettings: () => ({ ttsEnabled: false, activeStationId: 'now', djLanguage: 'zh' }),
        getSongs: () => [
          { id: '901', name: 'Long Song', artist: 'Band A', durationMs: 310160 },
          { id: '902', name: 'Short Song', artist: 'Band B', durationMs: 145200 },
          { id: '903', name: 'Mid Song', artist: 'Band C', durationMs: 240000 },
        ],
        getPlaylists: () => [],
        getStations: () => null,
        getTrackTags: () => ({ version: 1, tracks: {} }),
        getPlays: () => [],
        getCookie: () => '',
        recordPlay: () => {},
        appendMessage: () => [],
      },
      memory: {
        getBlocklist: () => ({ version: 1, trackIds: [], artists: [] }),
        isTrackBlocked: () => false,
        filterBlockedTracks: (arr) => arr,
      },
      radioEngine: {
        emitEvent: () => {},
        getCachedWeather: () => null,
        getActiveHost: () => ({ id: 'hean', name: '何安' }),
        setNowPlaying: () => {},
        getAudioCacheModule: () => null,
      },
    });

    ctrl.registerListener({ clientId: 'u-dur', role: 'listener', nickname: 'DurTester' });
    ctrl.syncFromAdminAction({
      tracks: [
        { id: '901', name: 'Long Song', artist: 'Band A', durationMs: 310160 },
        { id: '902', name: 'Short Song', artist: 'Band B', durationMs: 145200 },
      ],
      replaceCurrent: true,
    });
    assert.strictEqual(ctrl.currentTrack.durationSec, 310, '310160ms must normalize to 310s, not 215s');
    assert.strictEqual(ctrl.queue[0].durationSec, 145, '145200ms must normalize to 145s, not 215s');

    // Simulate slow queue refill during advanceToNextTrack & fire concurrent tick() calls -> must advance only ONCE
    ctrl.queue = [];
    let advanceCalls = 0;
    const origAdvance = ctrl.advanceToNextTrack.bind(ctrl);
    ctrl.advanceToNextTrack = async (opts) => {
      advanceCalls++;
      return origAdvance(opts);
    };
    ctrl._ensureQueueBuffer = async () => {
      await new Promise((r) => setTimeout(r, 40));
      if (ctrl.queue.length === 0) {
        ctrl.queue.push(
          { id: '902', name: 'Short Song', artist: 'Band B', durationSec: 145, origin: 'station' },
          { id: '903', name: 'Mid Song', artist: 'Band C', durationSec: 240, origin: 'station' },
          { id: '904', name: 'Fourth Song', artist: 'Band D', durationSec: 200, origin: 'station' },
          { id: '905', name: 'Fifth Song', artist: 'Band E', durationSec: 210, origin: 'station' }
        );
      }
    };
    fakeNow += 310_000;
    await Promise.all([ctrl.tick(), ctrl.tick(), ctrl.tick()]);
    assert.strictEqual(advanceCalls, 1, 'Re-entrant ticks must NOT trigger duplicate advanceToNextTrack');
    assert.strictEqual(ctrl.currentTrack.id, '902');
  });

  // B8: _synthesizePartsSafe matches real tts.synthesizeParts(parts, hostId, opts) signature & returns real audioUrls
  await test('B8: _synthesizePartsSafe invokes tts.synthesizeParts(parts, hostId, opts) & preserves audioUrls', async () => {
    let capturedArgs = null;
    const ctrl = new LiveBroadcastController({
      autoStationDj: false,
      tts: {
        hasApiKey: () => true,
        synthesizeParts: async (parts, hostId, opts) => {
          capturedArgs = { parts, hostId, opts };
          return parts.map((text, idx) => ({
            text,
            ttsUrl: `/api/tts/mock_${idx}.mp3`,
            voice: '何安 · 温柔小何',
            hostId,
            hostName: '何安',
          }));
        },
      },
    });

    const urls = await ctrl._synthesizePartsSafe(['第一句。', '第二句。'], { id: 'hean', name: '何安' }, { ttsEnabled: true });
    assert.strictEqual(capturedArgs.hostId, 'hean', 'Second argument to tts.synthesizeParts must be string hostId');
    assert.deepStrictEqual(urls, ['/api/tts/mock_0.mp3', '/api/tts/mock_1.mp3']);
  });

  // B9: Auto station DJ generates & attaches regular inter-track broadcasts with real audioUrls & object parts normalize cleanly
  await test('B9: autoStationDj prepares regular station bridges with TTS audioUrls and object parts normalize cleanly', async () => {
    const fakeNow = 1_700_000_000_000;
    const emitted = [];
    const savedMessages = [];
    const ctrl = new LiveBroadcastController({
      now: () => fakeNow,
      autoStationDj: true,
      state: {
        getSettings: () => ({ ttsEnabled: true, autoDj: true, activeStationId: 'now', djLanguage: 'zh' }),
        getSongs: () => [],
        getPlaylists: () => [],
        getStations: () => null,
        getTrackTags: () => ({ version: 1, tracks: {} }),
        getPlays: () => [],
        getCookie: () => '',
        recordPlay: () => {},
        appendMessage: (m) => {
          savedMessages.push(m);
          return savedMessages;
        },
      },
      radioEngine: {
        emitEvent: (t, p) => emitted.push({ t, p }),
        getCachedWeather: () => null,
        getActiveHost: () => ({ id: 'hean', name: '何安', label: '何安 · 温柔小何' }),
        setNowPlaying: () => {},
        getAudioCacheModule: () => null,
        isQuietActive: () => false,
        isSleepStopped: () => false,
        recordPacingOutcome: () => {},
        generateAndStoreSingleBridge: async ({ prevTrack, nextTrack }) => ({
          key: `${prevTrack.id}->${nextTrack.id}`,
          hostId: 'hean',
          hostName: '何安',
          segmentType: 'bridge',
          segmentTitle: '清晨过渡',
          say: '刚听完上一首，接着听下一首。',
          parts: [
            { text: '刚听完上一首，', ttsUrl: '/api/tts/outro_1.mp3', voice: '何安', hostId: 'hean', hostName: '何安' },
            { text: '接着听下一首。', ttsUrl: '/api/tts/intro_2.mp3', voice: '何安', hostId: 'hean', hostName: '何安' },
          ],
        }),
      },
      hosts: {
        getHost: () => ({ id: 'hean', name: '何安', label: '何安 · 温柔小何' }),
        toPublicHost: (h) => ({ id: h.id, name: h.name, label: h.label || h.name }),
      },
    });

    ctrl.registerListener({ clientId: 'u-dj', role: 'listener', nickname: 'DJTester' });
    ctrl.syncFromAdminAction({
      tracks: [
        { id: '1001', name: 'Track One', artist: 'Artist 1', durationMs: 210000 },
        { id: '1002', name: 'Track Two', artist: 'Artist 2', durationMs: 220000 },
      ],
      broadcast: {
        kind: 'intro',
        host: { id: 'hean', name: '何安' },
        text: '开场白。',
        parts: [{ text: '开场白。', ttsUrl: '/api/tts/open_0.mp3' }],
        audioUrls: [],
      },
      replaceCurrent: true,
    });

    // Verify object parts in syncFromAdminAction normalized into clean string parts + audioUrls
    const openBc = emitted.find((e) => e.t === 'live-broadcast');
    assert.ok(openBc, 'Opening broadcast must emit');
    assert.deepStrictEqual(openBc.p.parts, ['开场白。']);
    assert.deepStrictEqual(openBc.p.audioUrls, ['/api/tts/open_0.mp3']);

    // Wait briefly for async _prepareNextStationBridge to attach pendingOutro & pendingIntro to Track Two
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(ctrl.queue[0].pendingOutro, 'Regular station track must receive auto-generated pendingOutro');
    assert.ok(ctrl.queue[0].pendingIntro, 'Regular station track must receive auto-generated pendingIntro');
    assert.deepStrictEqual(ctrl.queue[0].pendingOutro.audioUrls, ['/api/tts/outro_1.mp3']);
    assert.deepStrictEqual(ctrl.queue[0].pendingIntro.audioUrls, ['/api/tts/intro_2.mp3']);
  });

  // B10: Stale SSE reconnect connToken does not evict active listener & replaceCurrent:false preserves playback clock
  await test('B10: SSE connToken prevents stale disconnect eviction & syncFromAdminAction(replaceCurrent:false) preserves current clock', () => {
    let fakeNow = 1_700_000_000_000;
    const ctrl = new LiveBroadcastController({
      now: () => fakeNow,
      idleGraceMs: 0,
      autoStationDj: false,
      state: {
        getSettings: () => ({ ttsEnabled: false, activeStationId: 'now', djLanguage: 'zh' }),
        getSongs: () => [],
        getPlaylists: () => [],
        getStations: () => null,
        getTrackTags: () => ({ version: 1, tracks: {} }),
        getPlays: () => [],
        getCookie: () => '',
        recordPlay: () => {},
        appendMessage: () => [],
      },
      radioEngine: {
        emitEvent: () => {},
        getCachedWeather: () => null,
        getActiveHost: () => ({ id: 'hean', name: '何安' }),
        setNowPlaying: () => {},
        getAudioCacheModule: () => null,
      },
    });

    ctrl.registerListener({ clientId: 'same-id', role: 'listener', nickname: 'A', connToken: 'tok-old' });
    ctrl.syncFromAdminAction({
      tracks: [{ id: '1', name: 'Current', artist: 'X', durationMs: 240000 }],
      replaceCurrent: true,
    });
    // Advance 90s into Current
    fakeNow += 90_000;
    assert.strictEqual(ctrl.getCurrentPositionSec(fakeNow), 90);

    // Reconnect with same clientId + new connToken, then stale socket closes
    ctrl.registerListener({ clientId: 'same-id', role: 'listener', nickname: 'A', connToken: 'tok-new' });
    ctrl.unregisterListener('same-id', 'tok-old');
    assert.strictEqual(ctrl.getListenerCount(), 1, 'Stale socket close must NOT evict newer connection with same clientId');
    assert.strictEqual(ctrl.status, 'playing');

    // Admin queues next station without replacing current track -> clock MUST stay at 90s (not rewind to 0s!)
    ctrl.syncFromAdminAction({
      tracks: [{ id: '2', name: 'Next Station Song', artist: 'Y', durationMs: 200000 }],
      broadcast: { kind: 'intro', text: '下一首换台', parts: ['下一首换台'], audioUrls: ['/api/tts/next.mp3'] },
      replaceCurrent: false,
    });
    assert.strictEqual(ctrl.getCurrentPositionSec(fakeNow), 90, 'replaceCurrent:false must preserve live track position');
    assert.ok(ctrl.queue[0].pendingIntro, 'Next-mode broadcast must queue on upcoming track instead of airing mid-song');
    ctrl.destroy();
  });

  // B11: Public audience band feature continues storytelling across subsequent tracks via featureContext
  await test('B11: Public band feature continuation tracks pass previous story beats into generateAndStoreSingleBridge', async () => {
    let fakeNow = 1_700_000_000_000;
    const bridgeCalls = [];
    const bandTracks = [
      { id: '501', name: 'First Light', artist: 'Nebula Quartet', durationMs: 200000 },
      { id: '502', name: 'Second Wave', artist: 'Nebula Quartet', durationMs: 210000 },
      { id: '503', name: 'Third Echo', artist: 'Nebula Quartet', durationMs: 190000 },
    ];
    const ctrl = new LiveBroadcastController({
      now: () => fakeNow,
      idleGraceMs: 0,
      autoStationDj: true,
      netease: {
        searchSongs: async () => [],
      },
      state: {
        getSettings: () => ({ ttsEnabled: false, autoDj: true, activeStationId: 'now', djLanguage: 'zh' }),
        getSongs: () => bandTracks,
        getPlaylists: () => [],
        getStations: () => null,
        getTrackTags: () => ({ version: 1, tracks: {} }),
        getPlays: () => [],
        getCookie: () => '',
        recordPlay: () => {},
        appendMessage: () => [],
      },
      radioEngine: {
        emitEvent: () => {},
        getCachedWeather: () => null,
        getActiveHost: () => ({ id: 'hean', name: '何安' }),
        setNowPlaying: () => {},
        getAudioCacheModule: () => ({ isTrackPlayable: async () => true }),
        isQuietActive: () => false,
        isSleepStopped: () => false,
        recordPacingOutcome: () => {},
        generateAndStoreSingleBridge: async (opts) => {
          bridgeCalls.push(opts);
          return {
            hostId: 'hean',
            hostName: '何安',
            segmentType: 'bridge',
            segmentTitle: '特辑续讲',
            say: '顺着刚才聊到的 Nebula Quartet 早期故事，下一首《Second Wave》把吉他音墙彻底推开了。',
            parts: [{ text: '顺着刚才聊到的 Nebula Quartet 早期故事，下一首《Second Wave》把吉他音墙彻底推开了。', ttsUrl: '' }],
          };
        },
      },
    });

    const prevDisableLlm = process.env.CHRISFM_DISABLE_HOTLINE_LLM;
    process.env.CHRISFM_DISABLE_HOTLINE_LLM = '1';
    try {
      ctrl.registerListener({ clientId: 'u-feat', role: 'listener', nickname: '阿星' });
      ctrl.currentTrack = { id: '1', name: 'Warmup', artist: 'Host', durationSec: 180, origin: 'station' };
      ctrl.status = 'playing';
      ctrl.trackStartedAtMs = fakeNow;

      const sub = ctrl.submitHotline({ username: '阿星', message: '想听 Nebula Quartet 乐队特辑' });
      await sub.readyPromise;
      assert.strictEqual(ctrl.queue.length, 3);
      assert.strictEqual(ctrl.queue[0].featureIndex, 0);
      assert.strictEqual(ctrl.queue[1].featureIndex, 1);
      assert.ok(ctrl.featureStoryMemory.has(ctrl.queue[0].featureGroupId), 'Opening story beat must be recorded in featureStoryMemory');

      // Advance from Warmup -> Band Track 0; this triggers _prepareNextStationBridge for Band Track 1!
      await ctrl.advanceToNextTrack({ reason: 'ended' });
      await new Promise((r) => setTimeout(r, 40));

      assert.strictEqual(ctrl.currentTrack.id, '501');
      assert.strictEqual(bridgeCalls.length, 1, 'Band feature track 1 must generate a continuation bridge');
      assert.ok(bridgeCalls[0].featureContext, 'Bridge call must receive featureContext');
      assert.strictEqual(bridgeCalls[0].featureContext.bandName, 'Nebula Quartet');
      assert.strictEqual(bridgeCalls[0].featureContext.chapterIndex, 1);
      assert.strictEqual(bridgeCalls[0].featureContext.previousBeats.length, 1);
      assert.ok(ctrl.queue[0].pendingIntro, 'Continuation narration must be attached onto track 2');
    } finally {
      if (prevDisableLlm === undefined) delete process.env.CHRISFM_DISABLE_HOTLINE_LLM;
      else process.env.CHRISFM_DISABLE_HOTLINE_LLM = prevDisableLlm;
      ctrl.destroy();
    }
  });

  // B12: Zero-idle LLM/TTS spend when paused_idle & dead-SSE cleanup unregisters listener
  await test('B12: Zero-idle LLM/TTS spend when paused_idle & dead-SSE cleanup unregisters listener', async () => {
    const EventEmitter = require('events');
    const radioEngineMod = require('../server/radio-engine');
    let bridgeCalls = 0;
    const ctrl = new LiveBroadcastController({
      idleGraceMs: 0,
      autoStationDj: true,
      state: {
        getSettings: () => ({ ttsEnabled: true, autoDj: true, activeStationId: 'now', djLanguage: 'zh' }),
        getSongs: () => [],
        getPlaylists: () => [],
        getStations: () => null,
        getTrackTags: () => ({ version: 1, tracks: {} }),
        getPlays: () => [],
        getCookie: () => '',
        recordPlay: () => {},
        appendMessage: () => [],
      },
      radioEngine: {
        emitEvent: () => {},
        getCachedWeather: () => null,
        getActiveHost: () => ({ id: 'hean', name: '何安' }),
        setNowPlaying: () => {},
        getAudioCacheModule: () => null,
        isQuietActive: () => false,
        isSleepStopped: () => false,
        recordPacingOutcome: () => {},
        generateAndStoreSingleBridge: async () => {
          bridgeCalls += 1;
          return null;
        },
      },
      hosts: {
        getHost: () => ({ id: 'hean', name: '何安', label: '何安 · 温柔小何' }),
        toPublicHost: (h) => ({ id: h.id, name: h.name, label: h.label || h.name }),
      },
    });

    ctrl.currentTrack = { id: '701', name: 'Idle Track', artist: 'A', durationSec: 200, origin: 'station' };
    ctrl.queue = [{ id: '702', name: 'Next Track', artist: 'B', durationSec: 200, origin: 'station' }];
    ctrl.status = 'paused_idle';

    // 1) Idle -> _prepareNextStationBridge must skip without calling generateAndStoreSingleBridge
    await ctrl._prepareNextStationBridge();
    assert.strictEqual(bridgeCalls, 0, 'Must not generate station bridge while paused_idle with 0 listeners');

    // 2) Listener joins via SSE -> auto-resumes to playing & triggers _prepareNextStationBridge on demand
    const fakeRes = new EventEmitter();
    fakeRes.setHeader = () => {};
    fakeRes.flushHeaders = () => {};
    fakeRes.write = () => {};
    fakeRes.end = () => {};

    let registered = false;
    const cleanup = radioEngineMod.addSseClient(fakeRes, {
      onClose: () => {
        if (registered) ctrl.unregisterListener('u-sse', 'tok-1');
      },
    });
    ctrl.registerListener({ clientId: 'u-sse', role: 'listener', nickname: '阿星', connToken: 'tok-1' });
    registered = true;
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(ctrl.status, 'playing');
    assert.strictEqual(bridgeCalls, 1, 'Resuming from paused_idle must trigger _prepareNextStationBridge on demand');

    // 3) Dead SSE socket throws on emitEvent -> onClose fires immediately and transitions back to paused_idle
    fakeRes.write = () => {
      throw new Error('broken pipe');
    };
    radioEngineMod.emitEvent('live-state', { ping: true });
    assert.strictEqual(ctrl.getListenerCount(), 0, 'Dead SSE write failure must unregister listener immediately');
    assert.strictEqual(ctrl.status, 'paused_idle', 'Controller must auto-pause to paused_idle when dead SSE is evicted');
    cleanup();

    // 4) Public mode with 0 SSE clients -> isPublicModeIdle() is true & prewarmOpeningSet() skips LLM/TTS
    const prevPub = process.env.CHRISFM_PUBLIC_MODE;
    const prevDisableBg = process.env.CHRISFM_DISABLE_BACKGROUND;
    const prevNodeEnv = process.env.NODE_ENV;
    process.env.CHRISFM_PUBLIC_MODE = '1';
    delete process.env.CHRISFM_DISABLE_BACKGROUND;
    process.env.NODE_ENV = 'production';
    try {
      assert.strictEqual(radioEngineMod.isPublicModeIdle(), true);
      const prewarmed = await radioEngineMod.prewarmOpeningSet();
      assert.strictEqual(prewarmed, null, 'prewarmOpeningSet must return null in public mode when 0 SSE clients are connected');
    } finally {
      if (prevPub === undefined) delete process.env.CHRISFM_PUBLIC_MODE;
      else process.env.CHRISFM_PUBLIC_MODE = prevPub;
      if (prevDisableBg === undefined) delete process.env.CHRISFM_DISABLE_BACKGROUND;
      else process.env.CHRISFM_DISABLE_BACKGROUND = prevDisableBg;
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      ctrl.destroy();
    }
  });

  console.log(`\nAll ${passed} public-broadcast tests passed!`);
}

runTests().catch((err) => {
  console.error('\n[FAIL]', err);
  process.exit(1);
});
