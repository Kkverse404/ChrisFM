const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

const EXPECTED_HOSTS = [
  ['hean', '何安', '何安 · 温柔小何', '何安', 'zh', 'zh_female_xiaohe_uranus_bigtts', -6, ['morning', 'focus', 'afternoon', 'evening', 'night']],
  ['tim', 'Tim', 'Tim · 伦敦深夜', 'Tim', 'en', 'en_male_tim_uranus_bigtts', -6, ['evening', 'night']],
  ['stokie', 'Stokie', 'Stokie · 纽约唱片店', 'Stokie', 'en', 'en_female_stokie_uranus_bigtts', -6, ['focus', 'evening', 'night']],
  ['dacey', 'Dacey', 'Dacey · 加州午后', 'Dacey', 'en', 'en_female_dacey_uranus_bigtts', -4, ['morning', 'afternoon']],
];

const EXPECTED_LEGACY_MAP = [
  ['linwan', 'hean'],
  ['shencan', 'hean'],
  ['luyunzhou', 'hean'],
  ['guyichen', 'hean'],
  ['late_night_female', 'hean'],
  ['yunzhou_night', 'hean'],
  ['meili_tipsy', 'hean'],
  ['cancan_focus', 'hean'],
  ['ruya_yichen', 'hean'],
  ['warm_male', 'hean'],
  ['dayi_podcast', 'hean'],
  ['mizai_story', 'hean'],
  ['yizhipian_cinema', 'hean'],
  ['tvb_retro', 'hean'],
  ['bilingual_fm', 'tim'],
  ['stokie_indie', 'stokie'],
  ['dacey_breeze', 'dacey'],
];

async function runTests() {
  let passed = 0;
  const test = async (name, fn) => {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  };

  console.log('Running radio-core test suite...');

  await test('node --check passes on all owned JS modules', () => {
    const files = [
      'server/hosts.js',
      'server/tts.js',
      'server/brain.js',
      'server/state.js',
      'server/voice-assets.js',
      'server/voice-assets-sync.js',
      'server/netease.js',
      'server/enrich.js',
      'server/stations.js',
      'server/router.js',
      'server/radio-engine.js',
      'server/rotation.js',
      'server/candidates.js',
      'server/discovery.js',
      'server/selection.js',
      'server/artist-bio.js',
      'server/feature-service.js',
      'server/schedule.js',
      'server/auto-drift.js',
      'server/plan-service.js',
      'server/routes/feature.js',
      'server/routes/plan.js',
      'server/index.js',
      'public/audio-graph.js',
      'public/klein-ocean-gl.js',
      'public/weather-fx.js',
      'public/ascii-type.js',
      'public/hardware-widgets.js',
      'public/playback-director.js',
      'public/program-client.js',
      'public/app.js',
      'electron/main.js',
      'tests/radio-core.test.js',
    ];
    for (const rel of files) {
      execFileSync(process.execPath, ['--check', path.join(ROOT, rel)], { stdio: 'pipe' });
    }
  });

  await test('hosts.js defines exact 4 curated hosts (1 zh: hean + 3 en) with complete metadata', () => {
    const hosts = require('../server/hosts');
    const allIds = Object.keys(hosts.HOSTS);
    assert.strictEqual(allIds.length, 4, 'HOSTS must contain exactly 4 hosts');
    assert.strictEqual(hosts.HOST_LIST.length, 4, 'HOST_LIST must contain exactly 4 hosts');

    const zhHosts = hosts.getHostsByLanguage('zh');
    const enHosts = hosts.getHostsByLanguage('en');
    assert.strictEqual(zhHosts.length, 1, 'Chinese pool must have strictly 1 host (hean)');
    assert.strictEqual(zhHosts[0].id, 'hean');
    assert.strictEqual(enHosts.length, 3, 'English pool must have 3 hosts');

    for (const [id, name, label, shortLabel, language, speaker, speechRate, preferredSlots] of EXPECTED_HOSTS) {
      const h = hosts.HOSTS[id];
      assert.ok(h, `Missing host ${id}`);
      assert.strictEqual(h.id, id);
      assert.strictEqual(h.name, name);
      assert.strictEqual(h.label, label);
      assert.strictEqual(h.shortLabel, shortLabel);
      assert.strictEqual(h.language, language);
      assert.strictEqual(h.speaker, speaker);
      assert.strictEqual(h.speechRate, speechRate);
      assert.deepStrictEqual(h.preferredSlots, preferredSlots);
      assert.ok(h.desc && h.desc.length >= 10, `${id} desc too short`);
      assert.ok(h.personaPrompt && h.personaPrompt.includes(name), `${id} personaPrompt must mention ${name}`);
      assert.ok(h.stylePrompt && h.stylePrompt.length >= 20, `${id} missing stylePrompt`);
      assert.ok(
        h.sampleText && h.sampleText.includes('ChrisFM') && h.sampleText.includes(name),
        `${id} sampleText must mention ChrisFM and ${name}`
      );
    }
  });

  await test('hosts.js mapLegacyPersona & getHost migrate all legacy IDs cleanly', () => {
    const hosts = require('../server/hosts');
    for (const [legacy, modern] of EXPECTED_LEGACY_MAP) {
      assert.strictEqual(hosts.mapLegacyPersona(legacy), modern, `Legacy ${legacy} -> ${modern}`);
      assert.strictEqual(hosts.getHost(legacy).id, modern);
    }
    for (const [id] of EXPECTED_HOSTS) {
      assert.strictEqual(hosts.mapLegacyPersona(id), id);
      assert.strictEqual(hosts.getHost(id).id, id);
    }
    assert.strictEqual(hosts.mapLegacyPersona(''), '');
    assert.strictEqual(hosts.mapLegacyPersona('nonexistent_id'), '');
    assert.strictEqual(hosts.getHost('nonexistent_id').id, 'hean');
  });

  await test('hosts.js pickHost keeps zh exclusively on hean and rotates en without repeating lastHostId', () => {
    const hosts = require('../server/hosts');

    // Pinned host always wins (including retired Chinese host alias -> hean)
    assert.strictEqual(hosts.pickHost({ djLanguage: 'zh', pinnedHost: 'linwan', lastHostId: 'hean' }).id, 'hean');
    assert.strictEqual(hosts.pickHost({ djLanguage: 'en', pinnedHost: 'bilingual_fm', lastHostId: 'tim' }).id, 'tim');

    // Chinese sole host: always returns hean regardless of slot/lastHostId
    for (const slot of ['morning', 'focus', 'afternoon', 'evening', 'night']) {
      const picked = hosts.pickHost({ djLanguage: 'zh', pinnedHost: '', lastHostId: 'hean', slot });
      assert.strictEqual(picked.language, 'zh');
      assert.strictEqual(picked.id, 'hean');
    }

    // English rotation: 40 consecutive picks must stay in en pool and NEVER repeat back-to-back
    let lastEn = '';
    const seenEn = new Set();
    for (let i = 0; i < 40; i++) {
      const picked = hosts.pickHost({ djLanguage: 'en', pinnedHost: '', lastHostId: lastEn, slot: 'evening' });
      assert.strictEqual(picked.language, 'en');
      assert.notStrictEqual(picked.id, lastEn, `en host repeated back-to-back: ${picked.id}`);
      seenEn.add(picked.id);
      lastEn = picked.id;
    }
    assert.strictEqual(seenEn.size, 3, `Expected all 3 en hosts to appear, got ${Array.from(seenEn).join(',')}`);
  });

  await test('tts.js wires VOICE_PRESETS from hosts.js, splits speech parts cleanly, and exposes caller/parts APIs', async () => {
    const tts = require('../server/tts');
    const hosts = require('../server/hosts');

    assert.strictEqual(tts.VOICE_PRESETS, hosts.HOSTS);
    assert.strictEqual(tts.listVoicePresets().length, 4);
    assert.strictEqual(tts.getPreset('meili_tipsy').id, 'hean');
    assert.strictEqual(typeof tts.synthesizeParts, 'function');
    assert.strictEqual(typeof tts.synthesizeCaller, 'function');
    assert.strictEqual(tts.CALLER_VOICES.zh.speaker, 'zh_male_taocheng_uranus_bigtts');
    assert.strictEqual(tts.CALLER_VOICES.en.speaker, 'en_male_tim_uranus_bigtts');

    // Empty text -> []
    assert.deepStrictEqual(tts.splitSpeechParts('   '), []);

    // Multi-sentence Chinese with tiny 2-char fragments merged cleanly
    const zhNarration =
      '好。夜深了，这里是 ChrisFM，我是何安。窗外上海的小雨大概还有一小时就会停下来，空气凉得很舒服。把灯光调暗一点，先听这张 1998 年的旧唱片。嗯。';
    const zhParts = tts.splitSpeechParts(zhNarration);
    assert.ok(zhParts.length >= 2 && zhParts.length <= 5, `Expected 2-5 zh parts, got ${zhParts.length}`);
    for (const p of zhParts) {
      assert.ok(p.length >= 6, `Found tiny zh fragment: "${p}"`);
    }

    // English with decimal temperature and abbreviations must NOT break inside 16.6 or p.m.
    const enNarration =
      "It's 16.6 degrees outside in Shanghai right now. Rain should taper off around 9 p.m. tonight. This dusty 1997 record still carries the whole room. Let's roll right into it.";
    const enParts = tts.splitSpeechParts(enNarration);
    assert.ok(enParts.length >= 2 && enParts.length <= 5, `Expected 2-5 en parts, got ${enParts.length}`);
    assert.ok(enParts.some((p) => p.includes('16.6')), 'Decimal 16.6 must stay intact');
    assert.ok(enParts.some((p) => p.includes('9 p.m.')), 'Abbreviation p.m. must stay intact');

    // Very many sentences cap at 5 breath units
    const manySentences = Array.from(
      { length: 9 },
      (_, i) => `第${i + 1}句关于午夜黑胶和城市霓虹的电台旁白。`
    ).join('');
    const capped = tts.splitSpeechParts(manySentences);
    assert.ok(capped.length <= 5 && capped.length >= 2, `Expected capped 2-5 parts, got ${capped.length}`);

    // synthesizeParts with ttsEnabled: false returns structured part objects with host info
    const silentParts = await tts.synthesizeParts(zhNarration, 'hean', { ttsEnabled: false });
    assert.strictEqual(silentParts.length, zhParts.length);
    for (const item of silentParts) {
      assert.strictEqual(item.hostId, 'hean');
      assert.strictEqual(item.hostName, '何安');
      assert.strictEqual(item.ttsUrl, '');
      assert.ok(item.text.length >= 6);
      assert.ok(item.voice.includes('何安'));
    }
  });

  await test('prompts/dj-persona.md and brain.js expose weather/host awareness and new generators', () => {
    const brain = require('../server/brain');
    const personaDoc = brain.loadPersonaDoc();
    assert.ok(personaDoc.length > 700, 'prompts/dj-persona.md should be detailed');
    for (const token of [
      'Anchor',
      'Heart',
      'Turn',
      'Image',
      'Invitation',
      'cold_open',
      'bridge',
      'quick_touch',
      'station_id',
      'silence',
      '为您推荐',
      'Weather',
      'parts',
    ]) {
      assert.ok(personaDoc.includes(token), `prompts/dj-persona.md missing token "${token}"`);
    }

    for (const fn of [
      'openStation',
      'chatWithDJ',
      'generateTransition',
      'generateBridge',
      'generateRefill',
      'generateHourlyCheck',
      'generateEvergreenTrackLiner',
      'generateTimeWeatherStinger',
      'rewriteEvergreenLiner',
      'generateDailyPlan',
      'normalizeParts',
      'getTimeContext',
    ]) {
      assert.strictEqual(typeof brain[fn], 'function', `brain.${fn} must be a function`);
    }

    assert.strictEqual(brain.resolvePersonaId('bilingual_fm'), 'tim');
    assert.strictEqual(brain.isEnglishPersona('tim'), true);
    assert.strictEqual(brain.isEnglishPersona('bilingual_fm'), true);
    assert.strictEqual(brain.isEnglishPersona('hean'), false);

    const time = brain.getTimeContext(new Date(2026, 11, 7, 23, 15));
    assert.strictEqual(time.slotId, 'night');
    assert.strictEqual(brain.getTimeContext(new Date(2026, 11, 7, 8, 0)).slotId, 'morning');
    assert.strictEqual(brain.getTimeContext(new Date(2026, 11, 7, 11, 0)).slotId, 'focus');
    assert.strictEqual(brain.getTimeContext(new Date(2026, 11, 7, 15, 0)).slotId, 'afternoon');
    assert.strictEqual(brain.getTimeContext(new Date(2026, 11, 7, 19, 30)).slotId, 'evening');

    assert.deepStrictEqual(brain.normalizeParts(['一句话'], '一句话', 'silence', false), []);
    const norm = brain.normalizeParts([], '这里是 ChrisFM。今晚风刚好。', 'bridge', false);
    assert.ok(norm.length >= 1 && norm.length <= 2);
  });

  await test('router.js instant transport & speech-only intents remain intact', () => {
    const router = require('../server/router');
    assert.deepStrictEqual(router.route('下一首'), { action: 'next' });
    assert.deepStrictEqual(router.route('暂停'), { action: 'pause' });
    assert.deepStrictEqual(router.route('继续'), { action: 'resume' });
    assert.deepStrictEqual(router.route('大声点'), { action: 'volume', delta: 10 });
    assert.deepStrictEqual(router.route('quieter'), { action: 'volume', delta: -10 });
    assert.strictEqual(router.isTransportCommand(router.route('next')), true);
    assert.strictEqual(router.route('不要换歌，介绍一下这首歌').mode, 'speech-only');
    assert.strictEqual(router.route('来点深夜爵士').mode, 'music');
  });

  await test('state.js new DEFAULT_SETTINGS fields, normalization, and legacy migration', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrisfm-core-state-'));
    const prevEnv = process.env.CHRISFM_DATA_DIR;
    process.env.CHRISFM_DATA_DIR = tmpDir;

    const statePath = require.resolve('../server/state');
    const prevCached = require.cache[statePath];
    delete require.cache[statePath];

    try {
      const freshState = require('../server/state');
      const d = freshState.getSettings();
      assert.strictEqual(d.radioName, 'ChrisFM');
      assert.strictEqual(d.djLanguage, 'zh');
      assert.strictEqual(d.pinnedHost, '');
      assert.strictEqual(d.persona, 'hean');
      assert.strictEqual(d.city, '');
      assert.strictEqual(d.lat, null);
      assert.strictEqual(d.lon, null);
      assert.strictEqual(d.userCallName, '');
      assert.strictEqual(d.onboarded, false);
      assert.strictEqual(d.autoPlayOnStart, true);
      assert.strictEqual(d.ttsEnabled, true);
      assert.strictEqual(d.autoDj, true);
      assert.strictEqual(d.callerVoiceEnabled, false);
      assert.strictEqual(d.weatherFxEnabled, true);
      assert.strictEqual(d.weatherFxOverride, 'auto');
      assert.strictEqual(d.musicVolume, 80);
      assert.strictEqual(d.djVolume, 92);
      assert.strictEqual(d.customSpeaker, '');
      assert.strictEqual(d.theme, 'dark');
      assert.strictEqual(d.activeStationId, 'now');
      assert.strictEqual(d.accentColor, 'cobalt');
      assert.strictEqual(d.fontFamily, 'fusion');
      assert.strictEqual(d.talkFrequency, 'normal');
      assert.strictEqual('moodCoord' in freshState.DEFAULT_SETTINGS, false);

      // Legacy persona auto-migrates in normalizeSettings
      const migrated = freshState.normalizeSettings({ persona: 'bilingual_fm' });
      assert.strictEqual(migrated.persona, 'tim');
      assert.strictEqual(migrated.djLanguage, 'en');

      const updated = freshState.updateSettings({
        djLanguage: 'en',
        pinnedHost: 'stokie_indie',
        city: '上海',
        lat: 31.23,
        lon: 121.47,
        userCallName: 'Chris',
        onboarded: true,
        callerVoiceEnabled: true,
        weatherFxOverride: 'rain',
        musicVolume: 150,
        djVolume: -10,
      });
      assert.strictEqual(updated.djLanguage, 'en');
      assert.strictEqual(updated.pinnedHost, 'stokie');
      assert.strictEqual(updated.city, '上海');
      assert.strictEqual(updated.lat, 31.23);
      assert.strictEqual(updated.lon, 121.47);
      assert.strictEqual(updated.userCallName, 'Chris');
      assert.strictEqual(updated.onboarded, true);
      assert.strictEqual(updated.callerVoiceEnabled, true);
      assert.strictEqual(updated.weatherFxOverride, 'rain');
      assert.strictEqual(updated.musicVolume, 100);
      assert.strictEqual(updated.djVolume, 0);

      // Persist newly added ASCII ocean & WebGL2 Klein tide modes & clear without falling back to auto
      for (const fxMode of ['ocean_tide', 'ocean_cross', 'klein_ascii', 'klein_silk', 'klein_dual', 'clear']) {
        const savedFx = freshState.updateSettings({ weatherFxOverride: fxMode });
        assert.strictEqual(savedFx.weatherFxOverride, fxMode);
        assert.strictEqual(freshState.getSettings().weatherFxOverride, fxMode);
      }
    } finally {
      delete require.cache[statePath];
      if (prevCached) require.cache[statePath] = prevCached;
      if (prevEnv === undefined) delete process.env.CHRISFM_DATA_DIR;
      else process.env.CHRISFM_DATA_DIR = prevEnv;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await test('server/index.js serves /api/state, /api/settings, /api/events SSE, /api/onboarding/complete, /api/music/preload, /api/radio/bridges, and cached MP3 Range 206', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrisfm-core-http-'));
    const prevDataEnv = process.env.CHRISFM_DATA_DIR;
    const prevBgEnv = process.env.CHRISFM_DISABLE_BACKGROUND;
    process.env.CHRISFM_DATA_DIR = tmpDir;
    process.env.CHRISFM_DISABLE_BACKGROUND = '1';

    const modPaths = [
      '../server/state',
      '../server/tts',
      '../server/brain',
      '../server/radio-engine',
      '../server/index',
    ].map((m) => require.resolve(m));
    const savedCache = new Map();
    for (const id of modPaths) {
      savedCache.set(id, require.cache[id]);
      delete require.cache[id];
    }

    // Create a mock cached MP3 file to test HTTP 206 Range serving
    const mockMp3Path = path.join(tmpDir, 'mock_999001.mp3');
    const mockBytes = Buffer.alloc(4096, 0x41);
    for (let i = 0; i < 64; i++) mockBytes[i] = i;
    fs.writeFileSync(mockMp3Path, mockBytes);

    // Inject mock audio-cache in require.cache if not present or temporarily stub getCachedFile
    let audioCacheResolvePath = null;
    try {
      audioCacheResolvePath = require.resolve('../server/audio-cache');
    } catch {
      audioCacheResolvePath = null;
    }
    const prevAudioCacheMod = audioCacheResolvePath ? require.cache[audioCacheResolvePath] : undefined;

    let server;
    try {
      const radioEngine = require('../server/radio-engine');
      const origGetAudioCache = radioEngine.getAudioCacheModule;
      const preloadedIds = [];
      radioEngine.getAudioCacheModule = () => ({
        getCachedFile: (id) => (String(id) === '999001' ? mockMp3Path : null),
        preloadTrack: async (t) => {
          preloadedIds.push(t.id);
          return { ok: true };
        },
        preloadTracks: (tracks) => {
          for (const t of tracks || []) preloadedIds.push(t.id || t);
        },
        resolvePlayableTracks: async (raw) => raw,
      });

      const { app, startServer } = require('../server/index');
      assert.ok(app && typeof startServer === 'function');

      server = await new Promise((resolve) => {
        const srv = startServer(0);
        srv.on('listening', () => resolve(srv));
      });
      const port = server.address().port;
      const base = `http://127.0.0.1:${port}`;

      // 1. GET /api/state
      const stateRes = await fetch(`${base}/api/state`).then((r) => r.json());
      assert.strictEqual(stateRes.hosts.length, 4);
      assert.strictEqual(stateRes.voicePresets.length, 4);
      assert.ok(stateRes.activeHost && stateRes.activeHost.id);
      assert.strictEqual(stateRes.settings.djLanguage, 'zh');
      assert.strictEqual(stateRes.settings.onboarded, false);

      // 2. POST /api/settings (retired zh host migrates to hean; language switch clears cross-language pin)
      const s1 = await fetch(`${base}/api/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pinnedHost: 'linwan', callerVoiceEnabled: true, weatherFxOverride: 'snow' }),
      }).then((r) => r.json());
      assert.strictEqual(s1.settings.pinnedHost, 'hean');
      assert.strictEqual(s1.settings.callerVoiceEnabled, true);
      assert.strictEqual(s1.settings.weatherFxOverride, 'snow');
      assert.strictEqual(s1.activeHost.id, 'hean');

      const s2 = await fetch(`${base}/api/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ djLanguage: 'en' }),
      }).then((r) => r.json());
      assert.strictEqual(s2.settings.djLanguage, 'en');
      assert.strictEqual(s2.settings.pinnedHost, '');
      assert.strictEqual(s2.activeHost.language, 'en');

      // 3. POST /api/onboarding/complete
      const ob = await fetch(`${base}/api/onboarding/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userCallName: 'Chris', djLanguage: 'zh', pinnedHost: 'hean' }),
      }).then((r) => r.json());
      assert.strictEqual(ob.settings.onboarded, true);
      assert.strictEqual(ob.settings.userCallName, 'Chris');
      assert.strictEqual(ob.settings.pinnedHost, 'hean');

      // 4. POST /api/music/preload
      const pre = await fetch(`${base}/api/music/preload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tracks: [{ id: 101 }, { id: 102 }] }),
      }).then((r) => r.json());
      assert.strictEqual(pre.ok, true);
      assert.strictEqual(pre.queued, 2);
      assert.ok(preloadedIds.includes(101) && preloadedIds.includes(102));

      // 5. POST /api/radio/bridges
      const br = await fetch(`${base}/api/radio/bridges`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tracks: [
            { id: 101, name: 'Song A', artist: 'Artist A' },
            { id: 102, name: 'Song B', artist: 'Artist B' },
          ],
        }),
      }).then((r) => r.json());
      assert.strictEqual(br.ok, true);
      assert.ok(Array.isArray(br.pending) && br.pending.includes('101->102'));

      // 6. GET /api/music/stream/999001 with HTTP Range 206
      const rangeRes = await fetch(`${base}/api/music/stream/999001`, {
        headers: { Range: 'bytes=10-29' },
      });
      assert.strictEqual(rangeRes.status, 206);
      assert.strictEqual(rangeRes.headers.get('content-range'), 'bytes 10-29/4096');
      assert.strictEqual(rangeRes.headers.get('x-chrisfm-cache'), 'HIT');
      const chunkBuf = Buffer.from(await rangeRes.arrayBuffer());
      assert.strictEqual(chunkBuf.length, 20);
      assert.strictEqual(chunkBuf[0], 10);
      assert.strictEqual(chunkBuf[19], 29);

      // 6b. Bundled Maple Mono CN WOFF2 fonts served with font/woff2 and immutable cache
      for (const fontFile of ['MapleMono-CN-Regular.woff2', 'MapleMono-CN-Medium.woff2']) {
        const fontRes = await fetch(`${base}/fonts/${fontFile}`, { method: 'HEAD' });
        assert.strictEqual(fontRes.status, 200, `/fonts/${fontFile} should return 200`);
        assert.ok(String(fontRes.headers.get('content-type') || '').includes('font/woff2'));
        assert.ok(String(fontRes.headers.get('cache-control') || '').includes('immutable'));
      }

      // 7. GET /api/events SSE stream receives emitted events
      const sseReceived = await new Promise((resolve, reject) => {
        const req = http.get(`${base}/api/events`, (res) => {
          assert.strictEqual(res.statusCode, 200);
          assert.ok(String(res.headers['content-type']).includes('text/event-stream'));
          let buf = '';
          res.on('data', (chunk) => {
            buf += chunk.toString('utf8');
            if (buf.includes(': connected') && !buf.includes('bridge-ready')) {
              radioEngine.emitEvent('bridge-ready', { key: '101->102', hostId: 'hean' });
            }
            if (buf.includes('event: bridge-ready') && buf.includes('"101->102"')) {
              req.destroy();
              resolve(buf);
            }
          });
        });
        req.on('error', (err) => {
          if (err.code !== 'ECONNRESET') reject(err);
        });
        setTimeout(() => {
          req.destroy();
          reject(new Error('SSE timeout'));
        }, 3000);
      });
      assert.ok(sseReceived.includes('event: bridge-ready'));

      // 8. Instant router on POST /api/chat
      const chatCtrl = await fetch(`${base}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: '下一首' }),
      }).then((r) => r.json());
      assert.deepStrictEqual(chatCtrl.control, { action: 'next' });

      // 9. POST /api/location & GET /api/weather integration (mocked offline so tests never hang on external API)
      const weatherMod = require('../server/weather');
      const origGeocode = weatherMod.geocodeCity;
      const origGetWeather = weatherMod.getWeather;
      weatherMod.geocodeCity = async (city) => ({
        city: city || '上海',
        lat: 31.2304,
        lon: 121.4737,
        displayName: '上海',
      });
      weatherMod.getWeather = async () => ({
        city: '上海',
        lat: 31.2304,
        lon: 121.4737,
        skycon: 'CLOUDY',
        skyconLabel: '多云',
        temperature: 18,
        fxKind: 'cloudy',
        radioBrief: '上海此刻微凉多云',
        fetchedAt: Date.now(),
      });
      let locRes;
      try {
        locRes = await fetch(`${base}/api/location`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ city: '上海' }),
        }).then((r) => r.json());
        assert.ok(locRes.location && Number.isFinite(locRes.location.lat));
        assert.ok(locRes.weather && locRes.weather.radioBrief && locRes.weather.fxKind);
        assert.strictEqual(locRes.settings.city, locRes.location.city);

        const weatherRes = await fetch(`${base}/api/weather`).then((r) => r.json());
        assert.strictEqual(weatherRes.configured, true);
        assert.ok(weatherRes.weather && weatherRes.weather.radioBrief);
      } finally {
        weatherMod.geocodeCity = origGeocode;
        weatherMod.getWeather = origGetWeather;
      }

      // 10. Pre-warm fast-path on POST /api/radio/start (< 200ms)
      const brainMod = require('../server/brain');
      const hostsMod = require('../server/hosts');
      const slotId = brainMod.getTimeContext().slotId;
      const origConsume = radioEngine.consumePrewarmed;
      radioEngine.consumePrewarmed = ({ djLanguage, pinnedHost, slotId: reqSlot }) => {
        if (djLanguage === 'zh' && pinnedHost === 'hean' && reqSlot === slotId) {
          return {
            host: hostsMod.HOSTS.hean,
            weather: locRes.weather,
            ai: {
              segmentTitle: '预热测试夜色',
              segmentType: 'cold_open',
              say: '晚上好，这里是 ChrisFM，我是何安。先听这首歌。',
              reply: '晚上好，这里是 ChrisFM，我是何安。先听这首歌。',
              parts: ['晚上好，这里是 ChrisFM，我是何安。', '先听这首歌。'],
            },
            tracks: [{ id: 999001, name: 'Mock Song', artist: 'Mock Artist' }],
            parts: [
              { text: '晚上好，这里是 ChrisFM，我是何安。', ttsUrl: '', voice: hostsMod.HOSTS.hean.label, hostId: 'hean', hostName: '何安' },
              { text: '先听这首歌。', ttsUrl: '', voice: hostsMod.HOSTS.hean.label, hostId: 'hean', hostName: '何安' },
            ],
          };
        }
        return null;
      };

      const t0 = Date.now();
      const startRes = await fetch(`${base}/api/radio/start`, { method: 'POST' }).then((r) => r.json());
      const elapsed = Date.now() - t0;
      radioEngine.consumePrewarmed = origConsume;

      assert.strictEqual(startRes.prewarmed, true);
      assert.ok(elapsed < 200, `Expected prewarmed start < 200ms, took ${elapsed}ms`);
      assert.strictEqual(startRes.host.id, 'hean');
      assert.strictEqual(startRes.dj.hostName, '何安');
      assert.strictEqual(startRes.dj.parts.length, 2);
      assert.strictEqual(startRes.tracks.length, 1);

      // 11. Active-host stability regression: background bridge pre-synthesis & auto-rotation settings save must NOT desync activeHost
      await fetch(`${base}/api/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ djLanguage: 'en', pinnedHost: '' }),
      });
      radioEngine.setLastHostId('tim');
      assert.strictEqual(radioEngine.getActiveHost().id, 'tim');

      // Saving unrelated settings (with stale persona) while in auto-rotation must keep activeHost === tim
      const saveFx = await fetch(`${base}/api/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          djLanguage: 'en',
          pinnedHost: '',
          persona: 'stokie',
          weatherFxOverride: 'rain',
        }),
      }).then((r) => r.json());
      assert.strictEqual(saveFx.settings.weatherFxOverride, 'rain');
      assert.strictEqual(saveFx.activeHost.id, 'tim');
      assert.strictEqual(radioEngine.getLastHostId(), 'tim');

      // Background bridge pre-synthesis picks a rotating future host WITHOUT mutating global lastHostId
      // Covers BOTH 80% modular_track branch and 20% live_bridge branch
      const origGenerateBridge = brainMod.generateBridge;
      const origGenLiner = brainMod.generateEvergreenTrackLiner;
      const origGenStinger = brainMod.generateTimeWeatherStinger;
      radioEngine.resetModularPacingForTests();
      let linerCalls = 0;
      let stingerCalls = 0;
      let liveBridgeCalls = 0;
      brainMod.generateEvergreenTrackLiner = async ({ host, track }) => {
        linerCalls += 1;
        return {
          segmentType: 'track_story',
          segmentTitle: '单曲札记',
          angle: 'arrangement',
          parts: [`接下来听 ${track.name}，留意吉他与鼓点的空间感。`],
          say: `接下来听 ${track.name}，留意吉他与鼓点的空间感。`,
          hostId: host.id,
          hostName: host.name,
        };
      };
      brainMod.generateTimeWeatherStinger = async ({ host }) => {
        stingerCalls += 1;
        return {
          text: '此刻风声刚好停在窗边。',
          segmentTitle: '此刻微风',
          contextKind: 'transition',
          hostId: host.id,
          hostName: host.name,
        };
      };
      brainMod.generateBridge = async ({ host }) => {
        liveBridgeCalls += 1;
        return {
          segmentType: 'bridge',
          segueStyle: 'cross',
          segmentTitle: '尾奏过渡',
          parts: ['下一首来了。'],
          say: '下一首来了。',
          hostId: host.id,
          hostName: host.name,
        };
      };
      try {
        // 11a. Modular branch (default streak = 0)
        const b1 = await radioEngine.generateAndStoreSingleBridge({
          prevTrack: { id: 7001, name: 'Track 1', artist: 'Amber Trio' },
          nextTrack: { id: 7002, name: 'Track 2', artist: 'Echo Ensemble' },
          settings: { ...saveFx.settings, ttsEnabled: false },
          seedHostId: 'tim',
        });
        assert.strictEqual(b1.segueStyle, 'intro', 'Modular bridge must use segueStyle intro');
        assert.ok(
          ['generated_track', 'stitched', 'cached_track'].includes(b1.assetSource),
          `Expected modular assetSource, got ${b1.assetSource}`
        );
        assert.ok(linerCalls >= 1, 'Modular branch must invoke generateEvergreenTrackLiner');
        assert.notStrictEqual(b1.hostId, 'tim', 'Future modular bridge should rotate away from current host');
        assert.strictEqual(
          radioEngine.getLastHostId(),
          'tim',
          'Background bridge pre-synthesis must NOT mutate global lastHostId'
        );

        // 11b. Live bridge branch (modularStreak >= 4)
        const bLive = await radioEngine.generateAndStoreSingleBridge({
          prevTrack: { id: 7003, name: 'Track 3', artist: 'Velvet Fog' },
          nextTrack: { id: 7004, name: 'Track 4', artist: 'Solar Echo' },
          settings: { ...saveFx.settings, ttsEnabled: false },
          seedHostId: 'tim',
          modularStreak: 4,
        });
        assert.strictEqual(bLive.assetSource, 'live_bridge', 'Streak >= 4 must trigger live_bridge');
        assert.strictEqual(liveBridgeCalls, 1, 'Live bridge branch must invoke brain.generateBridge');
        assert.notStrictEqual(bLive.hostId, 'tim', 'Future live bridge should rotate away from current host');
        assert.strictEqual(
          radioEngine.getLastHostId(),
          'tim',
          'Background live bridge pre-synthesis must NOT mutate global lastHostId'
        );

        const stateAfterBridge = await fetch(`${base}/api/state`).then((r) => r.json());
        assert.strictEqual(stateAfterBridge.activeHost.id, 'tim');

        // 12. Bridge payload contract guard: cached bridge is returned in BOTH ready and bridges
        const cachedBr = await fetch(`${base}/api/radio/bridges`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tracks: [
              { id: 7001, name: 'Track 1', artist: 'Amber Trio' },
              { id: 7002, name: 'Track 2', artist: 'Echo Ensemble' },
            ],
          }),
        }).then((r) => r.json());
        assert.ok(cachedBr.ready && cachedBr.ready['7001->7002'], 'POST /api/radio/bridges must return ready map');
        assert.ok(cachedBr.bridges && cachedBr.bridges['7001->7002'], 'POST /api/radio/bridges must expose bridges alias');
      } finally {
        brainMod.generateBridge = origGenerateBridge;
        brainMod.generateEvergreenTrackLiner = origGenLiner;
        brainMod.generateTimeWeatherStinger = origGenStinger;
        assert.ok(stingerCalls >= 0);
      }

      // 13. Silence pacing deadlock regression guard:
      // Recording a silent bridge advances consecutiveSilentTracks, forcing the next transition to speak even if a cached silence exists
      radioEngine.resetPacingState();
      const silentAired = await fetch(`${base}/api/radio/bridge-aired`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          key: '8001->8002',
          prevId: 8001,
          nextId: 8002,
          segmentType: 'silence',
          silent: true,
        }),
      }).then((r) => r.json());
      assert.strictEqual(silentAired.ok, true);
      assert.strictEqual(silentAired.pacing.consecutiveSilentTracks, 1);

      const origGenLiner13 = brainMod.generateEvergreenTrackLiner;
      const origGenStinger13 = brainMod.generateTimeWeatherStinger;
      const origGenBridge13 = brainMod.generateBridge;
      let capturedBridgePacing = null;
      brainMod.generateEvergreenTrackLiner = async ({ host, track }) => ({
        segmentType: 'track_story',
        segmentTitle: '编曲札记',
        angle: 'arrangement',
        parts: [`听听 ${track.name} 的合成器铺底。`],
        say: `听听 ${track.name} 的合成器铺底。`,
        hostId: host.id,
        hostName: host.name,
      });
      brainMod.generateTimeWeatherStinger = async ({ host }) => ({
        text: '此刻微风轻轻吹过窗台。',
        segmentTitle: '此刻微风',
        contextKind: 'transition',
        hostId: host.id,
        hostName: host.name,
      });
      brainMod.generateBridge = async (opts) => {
        capturedBridgePacing = opts.pacing;
        return origGenBridge13({
          ...opts,
          callModel: async () => JSON.stringify({ segmentType: 'silence', segmentTitle: '', parts: [], say: '' }),
        });
      };
      try {
        // Unified /api/dj/transition (needMoreTracks: false) delegates to generateAndStoreSingleBridge and must never chain two silences
        const forcedTrans = await fetch(`${base}/api/dj/transition`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prevTrack: { id: 8002, name: 'Harbor Evening', artist: 'Amber Trio' },
            nextTrack: { id: 8003, name: 'Candlelight', artist: 'Solar Echo' },
            needMoreTracks: false,
          }),
        }).then((r) => r.json());
        assert.notStrictEqual(
          forcedTrans.transition.segmentType,
          'silence',
          'Must NEVER emit two consecutive silences after a silent track'
        );
        assert.ok(forcedTrans.transition.say && forcedTrans.transition.say.includes('Candlelight'));
        assert.strictEqual(radioEngine.getPacingState().consecutiveSilentTracks, 0);

        // Also verify live_bridge fallback guard directly when model attempts silence under consecutiveSilentTracks >= 1
        const forcedLive = await radioEngine.generateAndStoreSingleBridge({
          prevTrack: { id: 8004, name: 'Track X', artist: 'Misty Harbor' },
          nextTrack: { id: 8005, name: 'Candlelight Echo', artist: 'Cloud Loom' },
          settings: { ...saveFx.settings, ttsEnabled: false },
          pacing: { consecutiveSilentTracks: 1, consecutiveSpokenTracks: 0 },
          modularStreak: 4,
        });
        assert.ok(capturedBridgePacing && capturedBridgePacing.consecutiveSilentTracks >= 1);
        assert.notStrictEqual(forcedLive.segmentType, 'silence');
        assert.ok(forcedLive.say && forcedLive.say.includes('Candlelight Echo'));
      } finally {
        brainMod.generateEvergreenTrackLiner = origGenLiner13;
        brainMod.generateTimeWeatherStinger = origGenStinger13;
        brainMod.generateBridge = origGenBridge13;
      }

      // Spoken bridge-aired appends to messages and deduplicates same key within 60s
      const msgCountBefore = (await fetch(`${base}/api/state`).then((r) => r.json())).messages.length;
      const spokenAired1 = await fetch(`${base}/api/radio/bridge-aired`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          key: '8003->8004',
          prevId: 8003,
          nextId: 8004,
          hostId: 'hean',
          hostName: '何安',
          segmentType: 'bridge',
          segmentTitle: '微醺换碟',
          say: '尾音刚好散开，换下一首。',
          parts: [{ text: '尾音刚好散开，换下一首。', ttsUrl: '' }],
        }),
      }).then((r) => r.json());
      assert.strictEqual(spokenAired1.ok, true);
      assert.strictEqual(spokenAired1.pacing.consecutiveSilentTracks, 0);
      assert.strictEqual(spokenAired1.messages.length, msgCountBefore + 1);

      const spokenAiredDup = await fetch(`${base}/api/radio/bridge-aired`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          key: '8003->8004',
          hostId: 'hean',
          hostName: '何安',
          segmentType: 'bridge',
          say: '尾音刚好散开，换下一首。',
        }),
      }).then((r) => r.json());
      assert.strictEqual(spokenAiredDup.messages.length, msgCountBefore + 1, 'Duplicate bridge-aired key must be deduped');

      // 14. GET /api/cover SSRF allowlist guard
      const coverMissing = await fetch(`${base}/api/cover`);
      assert.strictEqual(coverMissing.status, 400);
      const coverForbidden = await fetch(`${base}/api/cover?url=${encodeURIComponent('http://127.0.0.1:3789/secret')}`);
      assert.strictEqual(coverForbidden.status, 403);
      const coverExtForbidden = await fetch(`${base}/api/cover?url=${encodeURIComponent('https://example.com/a.jpg')}`);
      assert.strictEqual(coverExtForbidden.status, 403);

      // 15. POST /api/radio/tune-station persists activeStationId and returns station-curated tracks & DJ intro
      await fetch(`${base}/api/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ttsEnabled: false }),
      });
      const stationsRes = await fetch(`${base}/api/stations`).then((r) => r.json());
      assert.strictEqual(stationsRes.stations.length, 7);
      assert.strictEqual(stationsRes.activeStationId, 'now');

      const enrichRes = await fetch(`${base}/api/library/enrich-status`).then((r) => r.json());
      assert.strictEqual(typeof enrichRes.status, 'string');

      const origRetuneByMood = brainMod.retuneByMood;
      const origResolvePlayable = radioEngine.resolvePlayableTracksSafe;
      brainMod.retuneByMood = async ({ host }) => ({
        segmentTitle: '深夜微醺',
        segmentType: 'bridge',
        parts: ['灯光调暗一点，切换到 94.8 慢拍频点。'],
        say: '灯光调暗一点，切换到 94.8 慢拍频点。',
        tracks: [{ id: 999001, name: 'Candlelight', artist: 'Test Band', reason: '微醺频点' }],
        hostId: host.id,
        hostName: host.name,
      });
      radioEngine.resolvePlayableTracksSafe = async (raw) => raw;
      try {
        const tuneRes = await fetch(`${base}/api/radio/tune-station`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ stationId: 's2', mode: 'now' }),
        }).then((r) => r.json());
        assert.strictEqual(tuneRes.stationId, 's2');
        assert.strictEqual(tuneRes.station.id, 's2');
        assert.strictEqual(tuneRes.tracks.length, 1);
        assert.ok(tuneRes.dj && tuneRes.dj.say.includes('94.8'));
        const afterTuneState = await fetch(`${base}/api/state`).then((r) => r.json());
        assert.strictEqual(afterTuneState.settings.activeStationId, 's2');
        assert.strictEqual(afterTuneState.activeStationId, 's2');
      } finally {
        brainMod.retuneByMood = origRetuneByMood;
        radioEngine.resolvePlayableTracksSafe = origResolvePlayable;
      }

      // H1: POST /api/radio/tune-station with mode='next' returns pendingBridge without appending to messages until /api/radio/bridge-aired
      const origRetuneForH1 = brainMod.retuneByMood;
      const origResolveForH1 = radioEngine.resolvePlayableTracksSafe;
      brainMod.retuneByMood = async ({ host }) => ({
        segmentTitle: '下首切频',
        segmentType: 'bridge',
        parts: ['下一首我们切到 101.6 频点，准备接住。'],
        say: '下一首我们切到 101.6 频点，准备接住。',
        tracks: [{ id: 999111, name: 'Next Station Track', artist: 'Test Artist', reason: '测试' }],
        hostId: host.id,
        hostName: host.name,
      });
      radioEngine.resolvePlayableTracksSafe = async (raw) => raw;
      try {
        const msgCountBeforeH1 = (await fetch(`${base}/api/state`).then((r) => r.json())).messages.length;
        const nextTuneRes = await fetch(`${base}/api/radio/tune-station`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ stationId: 's4', mode: 'next', nowPlaying: { id: 8003, name: 'Current Track', artist: 'Test Band' } }),
        }).then((r) => r.json());
        assert.ok(nextTuneRes.pendingBridge && nextTuneRes.pendingBridge.say.includes('101.6'), 'H1: mode=next must return pendingBridge');
        assert.strictEqual(nextTuneRes.pendingBridge.key, '8003->999111', 'H1: pendingBridge.key must match nowPlaying.id->nextTrackId');
        const msgCountAfterTune = (await fetch(`${base}/api/state`).then((r) => r.json())).messages.length;
        assert.strictEqual(msgCountAfterTune, msgCountBeforeH1, 'H1: mode=next must NOT immediately append DJ message');

        const airedRes = await fetch(`${base}/api/radio/bridge-aired`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            key: nextTuneRes.pendingBridge.key,
            prevId: 8003,
            nextId: 999111,
            hostId: nextTuneRes.pendingBridge.hostId,
            hostName: nextTuneRes.pendingBridge.hostName,
            segmentType: nextTuneRes.pendingBridge.segmentType,
            segmentTitle: nextTuneRes.pendingBridge.segmentTitle,
            say: nextTuneRes.pendingBridge.say,
            parts: nextTuneRes.pendingBridge.parts,
          }),
        }).then((r) => r.json());
        assert.strictEqual(airedRes.ok, true);
        assert.strictEqual(airedRes.messages.length, msgCountBeforeH1 + 1, 'H1: bridge-aired must append exactly 1 message');
      } finally {
        brainMod.retuneByMood = origRetuneForH1;
        radioEngine.resolvePlayableTracksSafe = origResolveForH1;
      }

      // H2: POST /api/settings accepts every key declared in state.DEFAULT_SETTINGS (including discoveryMode & autoDriftEnabled)
      const stateMod = require('../server/state');
      const h2Res = await fetch(`${base}/api/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          discoveryMode: 'explore',
          autoDriftEnabled: false,
          weatherIntensity: 3,
          showLyricTranslation: false,
        }),
      }).then((r) => r.json());
      assert.strictEqual(h2Res.settings.discoveryMode, 'explore', 'H2: discoveryMode must persist');
      assert.strictEqual(h2Res.settings.autoDriftEnabled, false, 'H2: autoDriftEnabled must persist');
      assert.strictEqual(h2Res.settings.weatherIntensity, 3, 'H2: weatherIntensity must persist');
      assert.strictEqual(h2Res.settings.showLyricTranslation, false, 'H2: showLyricTranslation must persist');
      for (const defaultKey of Object.keys(stateMod.DEFAULT_SETTINGS)) {
        assert.ok(defaultKey in h2Res.settings, `H2: settings response must expose DEFAULT_SETTINGS key "${defaultKey}"`);
      }

      // Switching djLanguage while unpinned DOES transition activeHost into the new language pool
      const switchEn = await fetch(`${base}/api/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ djLanguage: 'en', pinnedHost: '' }),
      }).then((r) => r.json());
      assert.strictEqual(switchEn.activeHost.language, 'en');

      radioEngine.getAudioCacheModule = origGetAudioCache;
    } finally {
      if (server) {
        await new Promise((resolve) => server.close(resolve));
      }
      if (audioCacheResolvePath) {
        if (prevAudioCacheMod) require.cache[audioCacheResolvePath] = prevAudioCacheMod;
        else delete require.cache[audioCacheResolvePath];
      }
      for (const id of modPaths) {
        delete require.cache[id];
        if (savedCache.get(id)) require.cache[id] = savedCache.get(id);
      }
      if (prevDataEnv === undefined) delete process.env.CHRISFM_DATA_DIR;
      else process.env.CHRISFM_DATA_DIR = prevDataEnv;
      if (prevBgEnv === undefined) delete process.env.CHRISFM_DISABLE_BACKGROUND;
      else process.env.CHRISFM_DISABLE_BACKGROUND = prevBgEnv;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await test('brain pacing anti-deadlock & 1D 7-station candidate sampling', async () => {
    const brain = require('../server/brain');
    const candidates = require('../server/candidates');

    // Even after a long cold_open, once consecutiveSilentTracks >= 1, mustSpeak MUST be true
    const longColdOpen = [{ role: 'dj', segmentType: 'cold_open', say: '一段超过一百字的深夜电台开播词'.repeat(12) }];
    const pacingMust = brain.analyzeRecentPacing(longColdOpen, { consecutiveSilentTracks: 1, consecutiveSpokenTracks: 0 });
    assert.strictEqual(pacingMust.mustSpeak, true);
    assert.ok(pacingMust.hint.includes('严禁返回 "silence"'));

    // Hard guard in generateBridge enforces spoken fallback when mustSpeak is true
    const forcedBridge = await brain.generateBridge({
      prevTrack: { id: 1, name: 'Ladyfingers', artist: 'Herb Alpert' },
      nextTrack: { id: 2, name: 'Night Breeze', artist: 'Indie Ensemble' },
      host: 'hean',
      recentMessages: longColdOpen,
      pacing: { consecutiveSilentTracks: 1, consecutiveSpokenTracks: 0 },
      callModel: async () => JSON.stringify({ segmentType: 'silence', segmentTitle: '', parts: [], say: '' }),
    });
    assert.notStrictEqual(forcedBridge.segmentType, 'silence');
    assert.ok(forcedBridge.parts.length >= 1 && forcedBridge.say.includes('Night Breeze'));

    // candidates.buildCandidateSet prioritizes station-bound trackIds on 1D personal stations
    const mockSongs = [
      { id: 1, name: 'Heavy A', artist: 'Punk Band A', fromPlaylists: ['我喜欢的音乐'] },
      { id: 2, name: 'Heavy B', artist: 'Punk Band B', fromPlaylists: ['我喜欢的音乐'] },
      { id: 3, name: 'Quiet A', artist: 'Piano Solo A', fromPlaylists: ['我喜欢的音乐'] },
      { id: 4, name: 'Quiet B', artist: 'Ambient Trio B', fromPlaylists: ['我喜欢的音乐'] },
    ];
    const mockStations = [
      { id: 'now', freq: '88.5', name: '此刻', kind: 'now', energy: 0.45, trackIds: [] },
      { id: 's1', freq: '91.6', name: '静夜', kind: 'personal', energy: 0.2, clusterStyle: 'ambient_quiet', trackIds: [3, 4], topArtists: ['Piano Solo A'] },
      { id: 's5', freq: '105.0', name: '呐喊', kind: 'personal', energy: 0.92, clusterStyle: 'raw_rock', trackIds: [1, 2], topArtists: ['Punk Band A'] },
      { id: 'fresh', freq: '108.0', name: '新声', kind: 'fresh', energy: 0.56, trackIds: [] },
    ];
    const heavySet = candidates.buildCandidateSet({
      songs: mockSongs,
      activeStationId: 's5',
      stations: mockStations,
      limits: { library: 2 },
    });
    const heavyArtists = heavySet.library.map((c) => c.track.artist);
    assert.ok(heavyArtists.includes('Punk Band A') && heavyArtists.includes('Punk Band B'));

    const quietSet = candidates.buildCandidateSet({
      songs: mockSongs,
      activeStationId: 's1',
      stations: mockStations,
      limits: { library: 2 },
    });
    const quietArtists = quietSet.library.map((c) => c.track.artist);
    assert.ok(quietArtists.includes('Piano Solo A') && quietArtists.includes('Ambient Trio B'));
  });

  await test('brain hardening: tolerant extractJson, stripAnchorSection, budgeted prompt, generateRefill lean prompt, deterministic silence, forceSpeak & callAgy semaphore', async () => {
    const EventEmitter = require('events');
    const brain = require('../server/brain');
    const radioEngine = require('../server/radio-engine');

    // 1. Tolerant extractJson repairs raw unescaped newlines inside strings & trailing commas
    const messyJson = '```json\n{"segmentTitle": "夜色",\n"say": "第一行\n第二行",\n"parts": ["一句",],\n}\n```';
    const parsed = brain.extractJson(messyJson);
    assert.strictEqual(parsed.segmentTitle, '夜色');
    assert.ok(parsed.say.includes('第一行') && parsed.say.includes('第二行'));
    assert.deepStrictEqual(parsed.parts, ['一句']);

    // 2. stripAnchorSection matches both old & new anchor headings and preserves trailing 主播播报语气法则
    const tasteDoc = [
      '# 音乐品味档案',
      '## 核心标签',
      '独立摇滚, 爵士',
      '## 代表艺人坐标与锚点曲目',
      '- 某乐队 - 锚点歌',
      '## 主播播报语气法则',
      '保持克制温暖，深夜降低语速。',
    ].join('\n');
    const stripped = brain.stripAnchorSection(tasteDoc);
    assert.ok(!stripped.includes('锚点歌'), 'Anchor section must be stripped');
    assert.ok(stripped.includes('主播播报语气法则') && stripped.includes('深夜降低语速'), 'Tail voice rules must be preserved');

    // 3. Budgeted prompt assembler NEVER chops pinned tail instructions / JSON schema when context exceeds 28KB
    const hugeCandidates = Array.from({ length: 600 }, (_, i) => `L${i} | Track Title ${i} - Artist ${i} | 独立摇滚`).join('\n');
    const tailSchema = '## 本次任务：必须保留\n{"tracks":[]}';
    const assembled = brain.assembleBudgetedPrompt({
      sections: [
        { key: 'head', text: '## Host\n何安', pinned: true },
        { key: 'candidates', text: hugeCandidates, pinned: false, trimOrder: 10, minChars: 200, mode: 'candidates' },
        { key: 'task', text: tailSchema, pinned: true },
      ],
      maxChars: 3000,
    });
    assert.ok(assembled.length <= 3000, `Assembled prompt must respect budget, got ${assembled.length}`);
    assert.ok(assembled.endsWith(tailSchema), 'Pinned task instruction and JSON schema at tail must NEVER be truncated');

    // 4. generateRefill omits full prompts/dj-persona.md
    let refillPrompt = '';
    await brain.generateRefill({
      songs: [{ id: 1, name: 'A', artist: 'B' }],
      callModel: async (p) => {
        refillPrompt = p;
        return JSON.stringify({ vibeNote: 'ok', tracks: [] });
      },
    });
    assert.ok(!refillPrompt.includes('The Five-Part Story Arc'), 'Pure selection generateRefill must not inject full dj-persona.md');

    // 5. Deterministic silence skips LLM after 3 consecutive spoken breaks in normal mode (and after 1 in less mode)
    let llmCalls = 0;
    const silentNormal = await brain.generateBridge({
      prevTrack: { id: 1, name: 'A', artist: 'X' },
      nextTrack: { id: 2, name: 'B', artist: 'Y' },
      host: 'hean',
      pacing: { consecutiveSpokenTracks: 3, consecutiveSilentTracks: 0 },
      settings: { talkFrequency: 'normal' },
      callModel: async () => {
        llmCalls += 1;
        return '{}';
      },
    });
    assert.strictEqual(silentNormal.segmentType, 'silence');
    assert.strictEqual(llmCalls, 0, 'Deterministic silence must skip LLM call');

    // Feature continuity sets forceSpeak: true so it ALWAYS speaks even after 3 spoken tracks
    let featurePrompt = '';
    const featBridge = await brain.generateBridge({
      prevTrack: { id: 1, name: 'A', artist: 'X' },
      nextTrack: { id: 2, name: 'B', artist: 'Y' },
      host: 'hean',
      pacing: { consecutiveSpokenTracks: 3, consecutiveSilentTracks: 0 },
      featureContext: { bandName: 'Test Band', chapterIndex: 1, totalTracks: 3, previousBeats: ['early days'] },
      callModel: async (p) => {
        featurePrompt = p;
        return JSON.stringify({ segmentType: 'silence', parts: [], say: '' });
      },
    });
    assert.notStrictEqual(featBridge.segmentType, 'silence', 'featureContext must forceSpeak: true');
    assert.ok(featurePrompt.includes('严禁返回 "silence"'));

    // 6. chatWithDJ renders skipped vs executed actionResults truthfully & obeys allowActions: false
    let actionPrompt = '';
    const chatRes = await brain.chatWithDJ({
      message: '帮我拉黑这首歌',
      host: 'hean',
      allowActions: true,
      actionResults: [
        { type: 'ban_track', name: 'Bad Song', status: 'skipped', reason: '未匹配到可拉黑曲目' },
      ],
      callModel: async (p) => {
        actionPrompt = p;
        return JSON.stringify({ segmentTitle: '说明', segmentType: 'quick_touch', parts: ['没找到这首歌。'], say: '没找到这首歌。', action: 'chat', tracks: [] });
      },
    });
    assert.ok(actionPrompt.includes('未能执行') && actionPrompt.includes('未匹配到可拉黑曲目'));
    assert.strictEqual(chatRes.action, 'chat');

    // 7. callAgy concurrency semaphore (max 2) + interactive priority + 1 retry + 2MB output cap
    const order = [];
    let running = 0;
    let peak = 0;
    const makeFakeSpawn = (behavior) => (_cmd, _args) => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.killed = false;
      child.pid = 99999;
      child.kill = () => {
        child.killed = true;
      };
      behavior(child);
      return child;
    };

    const prevMax = brain.getAgyConcurrencyState().max;
    brain.setAgyMaxConcurrency(2);
    try {
      const tasks = ['bg1', 'bg2', 'bg3', 'interactive1'].map((tag) =>
        brain.callAgy(tag, {
          priority: tag === 'interactive1' ? 'interactive' : 'background',
          retries: 0,
          spawnFn: makeFakeSpawn((child) => {
            running += 1;
            peak = Math.max(peak, running);
            order.push(tag);
            setTimeout(() => {
              running -= 1;
              child.stdout.emit('data', Buffer.from(JSON.stringify({ response: tag })));
              child.emit('close', 0);
            }, 30);
          }),
        })
      );
      await Promise.all(tasks);
      assert.ok(peak <= 2, `callAgy concurrency must not exceed 2, saw ${peak}`);
      assert.strictEqual(order[2], 'interactive1', 'Interactive callAgy request must preempt queued background task');

      // 2MB output cap rejects immediately and clears main timeout handle
      let capFailed = false;
      try {
        await brain.callAgy('big', {
          retries: 0,
          maxOutputBytes: 128,
          killEscalationMs: 10,
          spawnFn: makeFakeSpawn((child) => {
            setImmediate(() => {
              child.stdout.emit('data', Buffer.alloc(256, 'a'));
            });
          }),
        });
      } catch (err) {
        capFailed = /2MB/.test(err.message);
      }
      assert.strictEqual(capFailed, true, 'callAgy must abort when output exceeds byte limit');

      // Timeout timer stays ref'd while awaited so Node does not silently exit before rejection
      let timeoutFailed = false;
      try {
        await brain.callAgy('slow', {
          retries: 0,
          timeoutMs: 30,
          killEscalationMs: 10,
          spawnFn: makeFakeSpawn(() => {}),
        });
      } catch (err) {
        timeoutFailed = /超时/.test(err.message);
      }
      assert.strictEqual(timeoutFailed, true, 'callAgy timeout must reject cleanly without silent exit');
    } finally {
      brain.setAgyMaxConcurrency(prevMax);
    }

    // 8. radio-engine: addSseClient first-write error returns { ok: false, cleanup }, timed 'less' != silent, expanded weather regex + cold-start hydration, AbortSignal on weather timeout
    const badRes = new EventEmitter();
    badRes.setHeader = () => {};
    badRes.flushHeaders = () => {};
    badRes.write = () => {
      throw new Error('EPIPE');
    };
    let closedCalled = false;
    const failedSse = radioEngine.addSseClient(badRes, {
      onClose: () => {
        closedCalled = true;
      },
    });
    assert.strictEqual(failedSse.ok, false);
    assert.strictEqual(typeof failedSse.cleanup, 'function');
    assert.strictEqual(closedCalled, false, 'Failed initial SSE write must not register client or fire onClose');

    radioEngine.resetShortTermState();
    const lessRes = radioEngine.setTimedTalkMode('less', 60);
    assert.strictEqual(lessRes.mode, 'less');
    assert.strictEqual(radioEngine.isQuietActive({ talkFrequency: 'normal' }), false, 'Timed less mode must NOT silence the host');
    assert.strictEqual(radioEngine.getEffectiveTalkFrequency({ talkFrequency: 'normal' }), 'less');
    radioEngine.setTimedTalkMode('normal', 0);

    assert.strictEqual(radioEngine.detectWeatherMentionInText('午夜的雨轻轻敲在玻璃上'), true);
    assert.strictEqual(radioEngine.detectWeatherMentionInText('空气有点微凉又潮湿'), true);
    assert.strictEqual(radioEngine.detectWeatherMentionInText('冬阴天的冷雾散得很慢'), true);

    radioEngine.resetShortTermState();
    const nowTs = Date.now();
    radioEngine.hydrateWeatherMentionFromMessages(
      {
        getMessages: () => [
          { role: 'dj', say: '傍晚日落前的光线刚好。', createdAt: nowTs - 10 * 60 * 1000 },
        ],
      },
      nowTs
    );
    assert.strictEqual(radioEngine.shouldSuppressWeather(null, nowTs), true, 'Cold-start must hydrate weather cooldown from messages.json');
    radioEngine.resetShortTermState();

    // AbortController cancels weather fetch on timeout
    const weatherMod = require('../server/weather');
    const origGetWeather = weatherMod.getWeather;
    let signalAborted = false;
    weatherMod.getWeather = ({ signal }) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => {
          signalAborted = true;
          reject(new Error('aborted'));
        });
      });
    try {
      await radioEngine.fetchWeatherSafe({ city: '杭州' }, { forceRefresh: true, timeoutMs: 40 });
      assert.strictEqual(signalAborted, true, 'fetchWeatherSafe timeout must abort AbortSignal');
    } finally {
      weatherMod.getWeather = origGetWeather;
    }
  });

  await test('modular voice engine: lightweight prompts, 80/20 deterministic 4:1, cross-energy tune, rewrite rejection, text->TTS hydration, stingers & Zero-Idle', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrisfm-modular-engine-'));
    const prevDataEnv = process.env.CHRISFM_DATA_DIR;
    const prevPubEnv = process.env.CHRISFM_PUBLIC_MODE;
    process.env.CHRISFM_DATA_DIR = tmpDir;
    delete process.env.CHRISFM_PUBLIC_MODE;

    const voiceAssets = require('../server/voice-assets');
    const brain = require('../server/brain');
    const radioEngine = require('../server/radio-engine');
    const tts = require('../server/tts');
    const state = require('../server/state');
    const hosts = require('../server/hosts');

    voiceAssets.resetForTests();
    radioEngine.resetShortTermState();
    radioEngine.resetPacingState();
    radioEngine.resetModularPacingForTests();
    radioEngine.clearBridges();

    const origSynth = tts.synthesize;
    const origSynthParts = tts.synthesizeParts;
    const origGetTags = state.getTrackTags;

    const writeFakeMp3 = (dir, prefix, idx = null) => {
      fs.mkdirSync(dir, { recursive: true });
      const suffix = idx !== null ? `_p${idx}_12345678.mp3` : '_12345678.mp3';
      const fileName = `${prefix}${suffix}`;
      const abs = path.join(dir, fileName);
      const buf = Buffer.alloc(1024, 0x33);
      fs.writeFileSync(abs, buf);
      return { fileName, bytes: buf.length };
    };

    try {
      // 1. Lightweight brain generators omit full dj-persona.md (huge token savings) & forward priority
      let capturedLinerPrompt = '';
      let capturedLinerOpts = null;
      const linerOut = await brain.generateEvergreenTrackLiner({
        track: { id: 4001, name: 'Harbor Mist', artist: 'Velvet Fog', album: 'Dockside' },
        angle: 'arrangement',
        host: hosts.HOSTS.hean,
        settings: { radioName: 'ChrisFM' },
        priority: 'interactive',
        callModel: async (prompt, opts) => {
          capturedLinerPrompt = prompt;
          capturedLinerOpts = opts;
          return JSON.stringify({
            segmentTitle: '海港器乐',
            segmentType: 'track_story',
            parts: ['听听《Harbor Mist》里的清音吉他与低音提琴，留白拉得很开。'],
            say: '听听《Harbor Mist》里的清音吉他与低音提琴，留白拉得很开。',
          });
        },
      });
      assert.strictEqual(capturedLinerOpts.priority, 'interactive');
      assert.ok(!capturedLinerPrompt.includes('The Five-Part Story Arc'), 'Evergreen track liner must NOT inject full dj-persona.md');
      assert.ok(capturedLinerPrompt.length < 1800, `Expected compact prompt < 1800 chars, got ${capturedLinerPrompt.length}`);
      assert.strictEqual(linerOut.parts.length, 1);

      let capturedStingerPrompt = '';
      const stingerOut = await brain.generateTimeWeatherStinger({
        host: hosts.HOSTS.hean,
        weather: { city: '杭州', skyconLabel: '多云', temperature: 19, fxKind: 'cloudy' },
        contextKind: 'opening',
        existingVariants: ['杭州这会儿多云，先把耳朵交给电台。'],
        priority: 'interactive',
        callModel: async (prompt) => {
          capturedStingerPrompt = prompt;
          return JSON.stringify({
            segmentTitle: '多云开播',
            text: '这里是 ChrisFM，我是何安，杭州此刻云层很轻',
          });
        },
      });
      assert.ok(!capturedStingerPrompt.includes('The Five-Part Story Arc'));
      assert.ok(capturedStingerPrompt.includes('杭州这会儿多云'), 'Existing variants must be passed to avoid repetition');
      assert.ok(stingerOut.text.endsWith('。'), 'Stinger must enforce complete sentence terminal punctuation');

      // 2. VA-05: 10 consecutive non-silent transitions -> exact deterministic 8 modular + 2 live_bridge
      radioEngine.resetModularPacingForTests();
      radioEngine.clearBridges();
      const modes = [];
      for (let i = 0; i < 10; i++) {
        const br = await radioEngine.generateAndStoreSingleBridge({
          prevTrack: { id: 5100 + i, name: `Prev ${i}`, artist: `Band P${i}` },
          nextTrack: { id: 5200 + i, name: `Next ${i}`, artist: `Band N${i}` },
          settings: { djLanguage: 'zh', pinnedHost: 'hean', ttsEnabled: false, talkFrequency: 'normal', autoDj: true },
          pacing: { consecutiveSilentTracks: 1, consecutiveSpokenTracks: 0 },
          callModel: async () =>
            JSON.stringify({
              segmentType: 'bridge',
              segueStyle: 'cross',
              segmentTitle: `切歌${i}`,
              parts: [`欣赏第 ${i} 首曲目的贝斯与鼓点层次。`],
              say: `欣赏第 ${i} 首曲目的贝斯与鼓点层次。`,
              text: '此刻频率稳稳亮着。',
            }),
        });
        modes.push(br.assetSource === 'live_bridge' ? 'live' : 'modular');
        if (br.assetSource !== 'live_bridge') {
          assert.strictEqual(br.segueStyle, 'intro', 'Modular transitions must use segueStyle intro');
        }
      }
      assert.strictEqual(modes.filter((m) => m === 'modular').length, 8, `Expected 8 modular in 10 transitions, got ${modes.join(',')}`);
      assert.strictEqual(modes.filter((m) => m === 'live').length, 2, `Expected 2 live_bridge in 10 transitions, got ${modes.join(',')}`);

      // Cross-energy manual tune (>= 0.45 delta within 5m) triggers live_bridge once
      radioEngine.resetModularPacingForTests();
      state.getTrackTags = () => ({
        version: 1,
        tracks: {
          '6001': { energy: 0.15 },
          '6002': { energy: 0.85 },
        },
      });
      radioEngine.recordManualTune(Date.now());
      const crossStrat = radioEngine.decideTransitionStrategy({
        prevTrack: { id: 6001, name: 'Quiet Song', artist: 'Calm Duo' },
        nextTrack: { id: 6002, name: 'Loud Song', artist: 'Rock Trio' },
        settings: { autoDj: true, talkFrequency: 'normal' },
        pacing: { consecutiveSilentTracks: 1, consecutiveSpokenTracks: 0 },
      });
      assert.strictEqual(crossStrat.mode, 'live_bridge');
      assert.strictEqual(crossStrat.reason, 'cross_energy_tune');
      state.getTrackTags = origGetTags;

      // generateBridgeBatch starting at initialModularStreak=4 never chains 3 live_bridges & propagates batchSuppressWeather
      radioEngine.resetShortTermState();
      radioEngine.resetModularPacingForTests();
      radioEngine.clearBridges();
      const batch = await radioEngine.generateBridgeBatch({
        pairs: [
          { prevTrack: { id: 6101, name: 'B1', artist: 'A1' }, nextTrack: { id: 6102, name: 'B2', artist: 'A2' } },
          { prevTrack: { id: 6102, name: 'B2', artist: 'A2' }, nextTrack: { id: 6103, name: 'B3', artist: 'A3' } },
          { prevTrack: { id: 6103, name: 'B3', artist: 'A3' }, nextTrack: { id: 6104, name: 'B4', artist: 'A4' } },
        ],
        settings: { djLanguage: 'zh', pinnedHost: 'hean', ttsEnabled: false, talkFrequency: 'normal', autoDj: true },
        weather: { city: '上海', skyconLabel: '小雨', fxKind: 'rain', temperature: 16 },
        initialPacing: { consecutiveSilentTracks: 1, consecutiveSpokenTracks: 0 },
        initialModularStreak: 4,
        callModel: async (prompt) => {
          if (prompt.includes('时间/天气引子')) {
            return JSON.stringify({ segmentTitle: '雨声引子', text: '上海此刻飘着小雨，继续听歌。' });
          }
          return JSON.stringify({
            segmentType: 'bridge',
            segueStyle: 'cross',
            segmentTitle: '节奏过渡',
            parts: ['吉他音色干净利落，继续往下听。'],
            say: '吉他音色干净利落，继续往下听。',
          });
        },
      });
      assert.strictEqual(batch.length, 3);
      assert.strictEqual(batch[0].assetSource, 'live_bridge');
      assert.notStrictEqual(batch[1].assetSource, 'live_bridge');
      assert.strictEqual(batch[1].assetSource, 'stitched', 'Bridge #2 should attach weather stinger');
      assert.strictEqual(batch[1].mentionedWeather, true);
      assert.notStrictEqual(batch[2].assetSource, 'stitched', 'Bridge #3 must suppress weather stinger via batchSuppressWeather');
      assert.strictEqual(
        radioEngine.shouldSuppressWeather({ fxKind: 'rain' }),
        false,
        'Batch pre-generation must NOT prematurely mutate global 45m weather cooldown'
      );

      // 3. VA-02: Persistent evergreen violation after 1 rewrite returns temp liner but refuses permanent store
      let rewriteAttempts = 0;
      const badLiner = await radioEngine.getOrCreateTrackLiner({
        track: { id: 6201, name: 'Static Room', artist: 'Glass Loom' },
        host: hosts.HOSTS.hean,
        settings: { pinnedHost: 'hean', ttsEnabled: false },
        callModel: async (prompt) => {
          if (prompt.includes('定向清洗重写')) {
            rewriteAttempts += 1;
            return JSON.stringify({
              parts: ['今晚窗外还在下雨，先听这首歌。'],
              say: '今晚窗外还在下雨，先听这首歌。',
            });
          }
          return JSON.stringify({
            segmentTitle: '违规测试',
            parts: ['晚上好，现在三点半，窗外在下雨。'],
            say: '晚上好，现在三点半，窗外在下雨。',
          });
        },
      });
      assert.strictEqual(rewriteAttempts, 1, 'Must attempt targeted rewrite at most once');
      assert.strictEqual(badLiner.evergreenValid, false);
      assert.strictEqual(badLiner.savedToAssets, false);
      assert.strictEqual(
        voiceAssets.getTrackEntry(6201, voiceAssets.buildVoiceSig(hosts.HOSTS.hean, {})),
        null,
        'Unfixable dynamic liner must NEVER enter permanent voice assets'
      );

      // 4. VA-03: Text-only version -> TTS enabled hydrates audio with ZERO LLM calls
      let hydLlmCalls = 0;
      const textOnlyLiner = await radioEngine.getOrCreateTrackLiner({
        track: { id: 6301, name: 'Analog Dust', artist: 'Tape Loop' },
        host: hosts.HOSTS.hean,
        settings: { pinnedHost: 'hean', ttsEnabled: false },
        callModel: async () => {
          hydLlmCalls += 1;
          return JSON.stringify({
            segmentTitle: '磁带颗粒',
            parts: ['《Analog Dust》里的磁带底噪与鼓组非常贴耳。'],
            say: '《Analog Dust》里的磁带底噪与鼓组非常贴耳。',
          });
        },
      });
      assert.strictEqual(hydLlmCalls, 1);
      assert.strictEqual(textOnlyLiner.hasAudio, false);

      tts.synthesizeParts = async (partsOrText, hostId, opts = {}) => {
        const list = Array.isArray(partsOrText) ? partsOrText : [partsOrText];
        return list.map((text, idx) => {
          const w = writeFakeMp3(opts.targetDir, opts.fileNamePrefix || 'hyd', idx);
          return {
            text,
            ttsUrl: `${opts.urlPrefix}/${w.fileName}`,
            file: w.fileName,
            bytes: w.bytes,
            voice: hosts.getHost(hostId).label,
            hostId,
            hostName: hosts.getHost(hostId).name,
          };
        });
      };
      const hydrated = await radioEngine.getOrCreateTrackLiner({
        track: { id: 6301, name: 'Analog Dust', artist: 'Tape Loop' },
        host: hosts.HOSTS.hean,
        settings: { pinnedHost: 'hean', ttsEnabled: true },
        callModel: async () => {
          hydLlmCalls += 1;
          throw new Error('Must not call LLM during audio hydration');
        },
      });
      assert.strictEqual(hydLlmCalls, 1, 'Audio hydration of text-only track liner must use 0 LLM calls');
      assert.strictEqual(hydrated.hasAudio, true);
      assert.strictEqual(hydrated.hydrated, true);
      assert.ok(hydrated.parts[0].ttsUrl.startsWith('/api/tts/assets/tracks/'));

      // 5. Partial TTS failure cleans up written files and refuses permanent index entry
      const partialTrackDir = voiceAssets.getBucketDir('tracks');
      tts.synthesizeParts = async (partsOrText, hostId, opts = {}) => {
        const list = Array.isArray(partsOrText) ? partsOrText : [partsOrText];
        const w0 = writeFakeMp3(opts.targetDir, opts.fileNamePrefix || 'partfail', 0);
        return [
          {
            text: list[0],
            ttsUrl: `${opts.urlPrefix}/${w0.fileName}`,
            file: w0.fileName,
            bytes: w0.bytes,
            voice: hosts.getHost(hostId).label,
          },
          {
            text: list[1] || '第二句。',
            ttsUrl: '',
            file: '',
            bytes: 0,
            voice: hosts.getHost(hostId).label,
          },
        ];
      };
      const partialRes = await radioEngine.getOrCreateTrackLiner({
        track: { id: 6302, name: 'Half Synth', artist: 'Split Signal' },
        host: hosts.HOSTS.hean,
        settings: { pinnedHost: 'hean', ttsEnabled: true },
        callModel: async () =>
          JSON.stringify({
            segmentTitle: '分段测试',
            parts: ['第一段编曲扎实。', '第二段人声克制。'],
            say: '第一段编曲扎实。第二段人声克制。',
          }),
      });
      assert.strictEqual(partialRes.savedToAssets, false);
      assert.strictEqual(
        voiceAssets.getTrackEntry(6302, voiceAssets.buildVoiceSig(hosts.HOSTS.hean, {})),
        null,
        'Partial TTS failure must not enter permanent index'
      );
      const leakedPartial = fs.readdirSync(partialTrackDir).filter((f) => f.includes('6302'));
      assert.strictEqual(leakedPartial.length, 0, 'Partial TTS failure must unlink already-written MP3');

      // 6. getOrCreateStinger persists on ttsEnabled:true, reuses on cache hit, and Zero-Idle returns null
      tts.synthesize = async (_text, hostId, opts = {}) => {
        const w = writeFakeMp3(opts.targetDir, opts.fileNamePrefix || 'st');
        return {
          url: `${opts.urlPrefix}/${w.fileName}`,
          file: w.fileName,
          bytes: w.bytes,
          voice: hosts.getHost(hostId).label,
        };
      };
      let stingerLlmCount = 0;
      const st1 = await radioEngine.getOrCreateStinger({
        contextKind: 'opening',
        host: hosts.HOSTS.hean,
        weather: { city: '上海', skyconLabel: '晴', fxKind: 'clear_night', temperature: 20 },
        settings: { city: '上海', radioName: 'ChrisFM', ttsEnabled: true },
        callModel: async () => {
          stingerLlmCount += 1;
          return JSON.stringify({ segmentTitle: '晴夜开播', text: '这里是 ChrisFM，我是何安，上海夜色很静。' });
        },
      });
      assert.strictEqual(stingerLlmCount, 1);
      assert.strictEqual(st1.cached, false);
      assert.ok(st1.ttsUrl.startsWith('/api/tts/assets/stingers/'));

      const st2 = await radioEngine.getOrCreateStinger({
        contextKind: 'opening',
        host: hosts.HOSTS.hean,
        weather: { city: '上海', skyconLabel: '晴', fxKind: 'clear_night', temperature: 20 },
        settings: { city: '上海', radioName: 'ChrisFM', ttsEnabled: true },
        callModel: async () => {
          stingerLlmCount += 1;
          throw new Error('Stinger hit should not call LLM');
        },
      });
      assert.strictEqual(stingerLlmCount, 1);
      assert.strictEqual(st2.cached, true);
      assert.strictEqual(st2.ttsUrl, st1.ttsUrl);

      // 6b. runHourlyCheck reuses hourly stinger pool (segmentType: 'station_id', shouldShift: false) & getActiveBridgeAudioUrls collects active asset URLs
      const origGenStingerHourly = brain.generateTimeWeatherStinger;
      const origGenHourly = brain.generateHourlyCheck;
      let hourlyStingerCalls = 0;
      let legacyHourlyCalls = 0;
      brain.generateTimeWeatherStinger = async ({ host, contextKind }) => {
        hourlyStingerCalls += 1;
        return {
          text: '现在是整点，这里是 ChrisFM，频率稳稳亮着。',
          segmentTitle: '整点频率',
          contextKind,
          hostId: host.id,
          hostName: host.name,
        };
      };
      brain.generateHourlyCheck = async () => {
        legacyHourlyCalls += 1;
        throw new Error('runHourlyCheck should use hourly stinger instead of legacy generateHourlyCheck');
      };
      try {
        const hr1 = await radioEngine.runHourlyCheck({ force: true });
        assert.ok(hr1, 'runHourlyCheck({ force: true }) must produce a station_id payload');
        assert.strictEqual(hr1.segmentType, 'station_id');
        assert.strictEqual(hr1.shouldShift, false);
        assert.ok(hr1.segmentTitle);
        assert.strictEqual(hourlyStingerCalls, 1);
        assert.strictEqual(legacyHourlyCalls, 0);
      } finally {
        brain.generateTimeWeatherStinger = origGenStingerHourly;
        brain.generateHourlyCheck = origGenHourly;
      }

      // 6c. getActiveBridgeAudioUrls collects bridgeCache asset URLs & invalidateForBlocklist purges blocked track assets
      radioEngine.storeBridge('6301->6302', {
        key: '6301->6302',
        parts: [{ text: 'cached', ttsUrl: hydrated.parts[0].ttsUrl, file: hydrated.parts[0].file }],
      });
      const activeUrls = radioEngine.getActiveBridgeAudioUrls();
      assert.ok(
        activeUrls.includes(hydrated.parts[0].ttsUrl),
        'getActiveBridgeAudioUrls must report active bridgeCache asset URLs'
      );

      const memoryMod = require('../server/memory');
      memoryMod.addBlockedTrack('6301', state);
      try {
        radioEngine.invalidateForBlocklist();
        assert.strictEqual(
          voiceAssets.getTrackEntry(6301, voiceAssets.buildVoiceSig(hosts.HOSTS.hean, {})),
          null,
          'invalidateForBlocklist must remove blocked track voice assets'
        );
      } finally {
        memoryMod.removeBlockedTrack('6301', state);
      }

      // Zero-Idle guard in public mode with 0 SSE clients skips LLM & TTS
      process.env.CHRISFM_PUBLIC_MODE = '1';
      let idleCalls = 0;
      const idleStinger = await radioEngine.getOrCreateStinger({
        contextKind: 'hourly',
        host: hosts.HOSTS.hean,
        settings: { city: '北京', radioName: 'ChrisFM', ttsEnabled: true },
        callModel: async () => {
          idleCalls += 1;
          return JSON.stringify({ text: '不应该被调用。' });
        },
      });
      const idleLiner = await radioEngine.getOrCreateTrackLiner({
        track: { id: 6999, name: 'Idle Track', artist: 'Silent Band' },
        host: hosts.HOSTS.hean,
        settings: { pinnedHost: 'hean', ttsEnabled: true },
        callModel: async () => {
          idleCalls += 1;
          return JSON.stringify({ parts: ['不应该被调用。'], say: '不应该被调用。' });
        },
      });
      assert.strictEqual(idleStinger, null);
      assert.strictEqual(idleLiner, null);
      assert.strictEqual(idleCalls, 0, 'Public idle mode must invoke 0 LLM calls');
    } finally {
      tts.synthesize = origSynth;
      tts.synthesizeParts = origSynthParts;
      state.getTrackTags = origGetTags;
      voiceAssets.resetForTests();
      radioEngine.resetShortTermState();
      radioEngine.resetPacingState();
      radioEngine.resetModularPacingForTests();
      radioEngine.clearBridges();
      if (prevDataEnv === undefined) delete process.env.CHRISFM_DATA_DIR;
      else process.env.CHRISFM_DATA_DIR = prevDataEnv;
      if (prevPubEnv === undefined) delete process.env.CHRISFM_PUBLIC_MODE;
      else process.env.CHRISFM_PUBLIC_MODE = prevPubEnv;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await test('Batch 1 (#2 & #10): less quiet mode not bypassed by set_boundary, anchored startIndex preserves intra_set silence, and SSE role isolation sanitizes listener events', async () => {
    const EventEmitter = require('events');
    const radioEngine = require('../server/radio-engine');
    const state = require('../server/state');
    const prevPubEnv = process.env.CHRISFM_PUBLIC_MODE;
    const prevBgEnv = process.env.CHRISFM_DISABLE_BACKGROUND;
    const prevDataEnv = process.env.CHRISFM_DATA_DIR;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrisfm-rc-b1-'));
    const origGetTags = state.getTrackTags;

    const makeMockSseRes = () => {
      const res = new EventEmitter();
      res.destroyed = false;
      res.writableEnded = false;
      res.writableLength = 0;
      res.headers = {};
      res.chunks = [];
      res.setHeader = (k, v) => {
        res.headers[String(k).toLowerCase()] = v;
      };
      res.flushHeaders = () => {};
      res.write = (chunk) => {
        res.chunks.push(String(chunk));
        return true;
      };
      return res;
    };

    try {
      process.env.CHRISFM_DATA_DIR = tmpDir;
      process.env.CHRISFM_DISABLE_BACKGROUND = '1';
      radioEngine.resetShortTermState();
      radioEngine.resetPacingState();
      radioEngine.resetModularPacingForTests();
      radioEngine.clearBridges();

      // #2a: talkFrequency === 'less' must NOT be bypassed by microSetRole === 'set_boundary'
      const lessDecision = radioEngine.decideTransitionStrategy({
        prevTrack: { id: 7001, name: 'Quiet A', artist: 'A1' },
        nextTrack: { id: 7002, name: 'Quiet B', artist: 'B1' },
        pacing: { consecutiveSilentTracks: 1, consecutiveSpokenTracks: 0, lastSegmentType: 'silence' },
        recentMessages: [],
        settings: { talkFrequency: 'less', autoDj: true },
        microSetRole: 'set_boundary',
      });
      assert.strictEqual(
        lessDecision.mode,
        'silence',
        'talkFrequency="less" quietMode must NOT be bypassed by microSetRole="set_boundary"'
      );

      // #2b: prepareBridgesForQueue runs planMicroSetClock across full tracks with startIndex, preserving cached intra_set silence
      state.getTrackTags = () => ({
        version: 1,
        tracks: {
          7101: { energy: 0.5, genres: ['indie'] },
          7102: { energy: 0.5, genres: ['jazz'] },
          7103: { energy: 0.5, genres: ['folk'] },
          7104: { energy: 0.5, genres: ['electronic'] },
          7105: { energy: 0.5, genres: ['ambient'] },
        },
      });
      const qTracks = [
        { id: 7101, name: 'T1', artist: 'Art1' },
        { id: 7102, name: 'T2', artist: 'Art2' },
        { id: 7103, name: 'T3', artist: 'Art3' },
        { id: 7104, name: 'T4', artist: 'Art4' },
        { id: 7105, name: 'T5', artist: 'Art5' },
      ];
      const fullSeams = radioEngine.planMicroSetClock(qTracks);
      assert.strictEqual(fullSeams[0].role, 'intra_set');
      assert.strictEqual(fullSeams[1].role, 'set_boundary');
      assert.strictEqual(fullSeams[2].role, 'intra_set');

      // Seed cached silence at seam 2 (7103->7104, intra_set in full array; would look like set_boundary if sliced at startIndex=1)
      radioEngine.storeBridge('7103->7104', {
        key: '7103->7104',
        segmentType: 'silence',
        parts: [],
        say: '',
      });
      radioEngine.recordPacingOutcome({ spoke: false, segmentType: 'silence', textLength: 0 });
      const prepAt1 = radioEngine.prepareBridgesForQueue({
        tracks: qTracks,
        startIndex: 1,
        settings: { talkFrequency: 'normal', autoDj: true },
      });
      assert.ok(
        prepAt1.ready['7103->7104'] && prepAt1.ready['7103->7104'].segmentType === 'silence',
        'prepareBridgesForQueue with anchored startIndex=1 must keep seam 2 as intra_set and preserve cached silence'
      );

      // #10: SSE role isolation & sanitization
      process.env.CHRISFM_PUBLIC_MODE = '1';
      const adminRes = makeMockSseRes();
      const listenerRes = makeMockSseRes();
      const adminClient = radioEngine.addSseClient(adminRes, { role: 'admin' });
      const listenerClient = radioEngine.addSseClient(listenerRes, { role: 'listener' });
      assert.strictEqual(adminClient.ok, true);
      assert.strictEqual(listenerClient.ok, true);

      try {
        const adminOnlyEvents = [
          'prewarm-ready',
          'enrichment-progress',
          'sleep-timer-updated',
          'blocklist-updated',
          'plan-updated',
          'slot-handover',
          'station-drifted',
          'bridge-ready',
          'station-tuned',
          'playlist-session-started',
          'playlist-session-ended',
        ];
        for (const evType of adminOnlyEvents) {
          radioEngine.emitEvent(evType, { secret: true, evType });
        }
        radioEngine.emitEvent('hourly-check', { queue: [{ id: 1 }], lat: 30.1, lon: 120.2 });
        radioEngine.emitEvent('weather-update', {
          city: '杭州',
          skyconLabel: '晴',
          fxKind: 'clear_day',
          temperature: 22,
          lat: 30.2741,
          lon: 120.1551,
        });
        radioEngine.emitEvent('stations-updated', {
          stations: [
            { id: 's1', name: '夜航', trackIds: [101, 102, 103], trackCount: 3, strength: 0.88 },
          ],
        });

        const adminJoined = adminRes.chunks.join('');
        const listenerJoined = listenerRes.chunks.join('');

        for (const evType of adminOnlyEvents) {
          assert.ok(adminJoined.includes(`event: ${evType}\n`), `Admin SSE must receive ${evType}`);
          assert.ok(!listenerJoined.includes(`event: ${evType}\n`), `Listener SSE must NOT receive admin-only ${evType}`);
        }
        assert.ok(adminJoined.includes('event: hourly-check\n'), 'Admin SSE must receive hourly-check');
        assert.ok(!listenerJoined.includes('event: hourly-check\n'), 'Public listener SSE must NOT receive raw hourly-check');

        const weatherMatch = /event: weather-update\ndata: ([^\n]+)\n/.exec(listenerJoined);
        assert.ok(weatherMatch, 'Listener SSE must receive weather-update');
        const listenerWeather = JSON.parse(weatherMatch[1]);
        assert.strictEqual(listenerWeather.city, '杭州');
        assert.strictEqual('lat' in listenerWeather, false, 'Listener weather-update must strip lat');
        assert.strictEqual('lon' in listenerWeather, false, 'Listener weather-update must strip lon');

        const adminWeatherMatch = /event: weather-update\ndata: ([^\n]+)\n/.exec(adminJoined);
        assert.ok(adminWeatherMatch && JSON.parse(adminWeatherMatch[1]).lat === 30.2741, 'Admin weather-update must keep lat');

        const stationsMatch = /event: stations-updated\ndata: ([^\n]+)\n/.exec(listenerJoined);
        assert.ok(stationsMatch, 'Listener SSE must receive stations-updated');
        const listenerStations = JSON.parse(stationsMatch[1]);
        assert.strictEqual('trackIds' in listenerStations.stations[0], false, 'Listener stations-updated must strip trackIds');
        assert.strictEqual(listenerStations.stations[0].trackCount, 3, 'Listener stations-updated must preserve trackCount');
        assert.strictEqual(listenerStations.stations[0].strength, 0.88, 'Listener stations-updated must preserve strength');
      } finally {
        adminClient.cleanup();
        listenerClient.cleanup();
      }
    } finally {
      state.getTrackTags = origGetTags;
      radioEngine.resetShortTermState();
      radioEngine.resetPacingState();
      radioEngine.resetModularPacingForTests();
      radioEngine.clearBridges();
      if (prevPubEnv === undefined) delete process.env.CHRISFM_PUBLIC_MODE;
      else process.env.CHRISFM_PUBLIC_MODE = prevPubEnv;
      if (prevBgEnv === undefined) delete process.env.CHRISFM_DISABLE_BACKGROUND;
      else process.env.CHRISFM_DISABLE_BACKGROUND = prevBgEnv;
      if (prevDataEnv === undefined) delete process.env.CHRISFM_DATA_DIR;
      else process.env.CHRISFM_DATA_DIR = prevDataEnv;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await test('Gate 2 (#5): state.toFiniteOrNull rejects whitespace and radioEngine.setSleepTimerState ignores whitespace/null safely', () => {
    const state = require('../server/state');
    const radioEngine = require('../server/radio-engine');

    assert.strictEqual(state.toFiniteOrNull('  '), null);
    assert.strictEqual(state.toFiniteOrNull('\t\n'), null);
    assert.strictEqual(state.toFiniteOrNull(null), null);
    assert.strictEqual(state.toFiniteOrNull(false), null);
    assert.strictEqual(state.toFiniteOrNull([]), null);
    assert.strictEqual(state.toFiniteOrNull(' 42.5 '), 42.5);

    const prevTimer = radioEngine.setSleepTimerState();
    try {
      const st = radioEngine.setSleepTimerState({
        active: true,
        mode: 'duration',
        deadlineTs: '  ',
        songsLeft: null,
      });
      assert.strictEqual(st.deadlineTs, null, 'Whitespace deadlineTs must normalize to null, not 0');
      assert.strictEqual(st.songsLeft, null, 'Null songsLeft must remain null, not 0');
    } finally {
      radioEngine.setSleepTimerState({ mode: 'cancel', active: false, stopped: Boolean(prevTimer?.stopped) });
    }
  });

  await test('M1B (#1, #2, #4, #17): zero-audio bridge not cached, composeOpeningBroadcast all-or-nothing, liner pre-split, public hourly chime & pacing parity', async () => {
    const state = require('../server/state');
    const hosts = require('../server/hosts');
    const brain = require('../server/brain');
    const tts = require('../server/tts');
    const voiceAssets = require('../server/voice-assets');
    const radioEngine = require('../server/radio-engine');
    const broadcastMod = require('../server/broadcast');

    const prevDataEnv = process.env.CHRISFM_DATA_DIR;
    const prevPubEnv = process.env.CHRISFM_PUBLIC_MODE;
    const prevKeyEnv = process.env.DOUBAO_API_KEY;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrisfm-rc-m1b-'));
    const origSynth = tts.synthesize;
    const origSynthParts = tts.synthesizeParts;
    const origHasApiKey = tts.hasApiKey;
    const origGenBridge = brain.generateBridge;
    const origGenLiner = brain.generateEvergreenTrackLiner;
    const origGenStinger = brain.generateTimeWeatherStinger;

    try {
      process.env.CHRISFM_DATA_DIR = tmpDir;
      process.env.CHRISFM_PUBLIC_MODE = '1';
      process.env.DOUBAO_API_KEY = 'offline-m1b-key';
      voiceAssets.resetForTests();
      radioEngine.resetShortTermState();
      radioEngine.resetPacingState();
      radioEngine.resetModularPacingForTests();
      radioEngine.clearBridges();

      // Attach an active SSE listener so Zero-Idle guard allows bridge/liner generation in public mode
      const sseDummy = new (require('events'))();
      sseDummy.destroyed = false;
      sseDummy.writableEnded = false;
      sseDummy.writableLength = 0;
      sseDummy.setHeader = () => {};
      sseDummy.flushHeaders = () => {};
      sseDummy.write = () => true;
      const sseHandle = radioEngine.addSseClient(sseDummy, { role: 'listener' });
      try {
        // 1. #1: Partial/zero-audio live_bridge when ttsEnabled: true must strip audio AND must NOT call storeBridge
        tts.hasApiKey = () => true;
        tts.synthesizeParts = async (partsOrText) => {
          const list = Array.isArray(partsOrText) ? partsOrText : [partsOrText];
          return list.map((text, idx) =>
            idx === 0
              ? { text, ttsUrl: '/api/tts/ok.mp3', file: 'ok.mp3', bytes: 1200, voice: '何安' }
              : { text, ttsUrl: '', file: '', bytes: 0, voice: '何安' }
          );
        };
        brain.generateBridge = async () => ({
          segmentType: 'bridge',
          segueStyle: 'cross',
          segmentTitle: '半静音测试',
          parts: ['第一句成功。', '第二句失败。'],
          say: '第一句成功。第二句失败。',
        });

        const failedBridge = await radioEngine.generateAndStoreSingleBridge({
          prevTrack: { id: 8801, name: 'Prev', artist: 'A' },
          nextTrack: { id: 8802, name: 'Next', artist: 'B' },
          settings: { djLanguage: 'zh', pinnedHost: 'hean', ttsEnabled: true, talkFrequency: 'normal', autoDj: true },
          pacing: { consecutiveSilentTracks: 1, consecutiveSpokenTracks: 0 },
          modularStreak: 4,
        });
        assert.ok(failedBridge && failedBridge.parts.length === 2);
        assert.strictEqual(failedBridge.parts[0].ttsUrl, '', 'Partial audio bridge must strip ttsUrl from all parts');
        assert.strictEqual(failedBridge.ttsUrl, '');
        assert.strictEqual(
          radioEngine.getBridge(8801, 8802),
          null,
          'Zero/partial-audio bridge must NOT be cached in bridgeCache when ttsEnabled is true'
        );

        // 2. #2: getOrCreateTrackLiner pre-splits long clause & accepts synthParts.length >= finalPartsText.length without unlinking valid audio
        let synthReceivedParts = null;
        tts.synthesizeParts = async (partsOrText, hostId, opts = {}) => {
          const list = Array.isArray(partsOrText) ? partsOrText : tts.splitSpeechParts(partsOrText);
          synthReceivedParts = list;
          const dir = opts.targetDir || voiceAssets.getBucketDir('tracks');
          fs.mkdirSync(dir, { recursive: true });
          return list.map((text, idx) => {
            const fname = `${opts.fileNamePrefix || 'presplit'}_p${idx}_12345678.mp3`;
            const abs = path.join(dir, fname);
            fs.writeFileSync(abs, Buffer.alloc(1200, 0x33));
            return {
              text,
              ttsUrl: `${opts.urlPrefix}/${fname}`,
              file: fname,
              bytes: 1200,
              voice: hosts.getHost(hostId).label,
              hostId,
              hostName: hosts.getHost(hostId).name,
            };
          });
        };
        const longClause =
          '这段吉他在前奏里用了很轻的弹簧混响，然后顺着副歌慢慢推高了贝斯线条和合成器铺底，接着鼓组在后半段悄悄打开了一点空间混响，听起来就像午夜电台里刚好亮起来的一盏暖黄台灯。';
        const linerRes = await radioEngine.getOrCreateTrackLiner({
          track: { id: 8803, name: 'Long Clause Song', artist: 'Band X' },
          host: hosts.HOSTS.hean,
          settings: { pinnedHost: 'hean', ttsEnabled: true },
          callModel: async () =>
            JSON.stringify({
              segmentTitle: '长句测试',
              parts: [longClause],
              say: longClause,
            }),
        });
        assert.ok(Array.isArray(synthReceivedParts) && synthReceivedParts.length >= 2, 'getOrCreateTrackLiner must pre-split long clause before synthesizeParts');
        assert.strictEqual(linerRes.hasAudio, true, 'Pre-split liner must retain synthesized audio');
        assert.strictEqual(linerRes.savedToAssets, true, 'Pre-split liner must save to permanent voice assets');

        // 3. #1: composeOpeningBroadcast avoids partial silent gaps if stinger succeeds and liner lacks audio
        brain.generateTimeWeatherStinger = async ({ host }) => ({
          text: '这里是 ChrisFM，夜色很轻。',
          segmentTitle: '夜色开场',
          contextKind: 'opening',
          hostId: host.id,
          hostName: host.name,
        });
        tts.synthesize = async (text, _hostId, opts = {}) => {
          const dir = opts.targetDir || voiceAssets.getBucketDir('stingers');
          fs.mkdirSync(dir, { recursive: true });
          const fname = `${opts.fileNamePrefix || 'st'}_11111111.mp3`;
          fs.writeFileSync(path.join(dir, fname), Buffer.alloc(1200, 0x22));
          return {
            url: `${opts.urlPrefix || '/api/tts/assets/stingers'}/${fname}`,
            file: fname,
            bytes: 1200,
            voice: '何安',
          };
        };
        // Next track has NO liner audio (synthesizeParts fails)
        tts.synthesizeParts = async (partsOrText) => {
          const list = Array.isArray(partsOrText) ? partsOrText : [partsOrText];
          return list.map((text) => ({ text, ttsUrl: '', file: '', bytes: 0, voice: '何安' }));
        };
        const opening = await radioEngine.composeOpeningBroadcast({
          track: { id: 8804, name: 'Silent Gap Test', artist: 'Band Y' },
          host: hosts.HOSTS.hean,
          settings: { city: '上海', radioName: 'ChrisFM', pinnedHost: 'hean', ttsEnabled: true },
          callModel: async () =>
            JSON.stringify({
              segmentTitle: '开场片段',
              parts: ['这首吉他的尾音很清透。'],
              say: '这首吉他的尾音很清透。',
            }),
        });
        assert.ok(opening.parts.length >= 2);
        assert.ok(
          opening.parts.every((p) => !p.ttsUrl && p.bytes === 0),
          'composeOpeningBroadcast must strip partial audio so stitched opening never mixes spoken + silent gaps'
        );

        // 4. #17: runHourlyCheck routes chime to public broadcast without double-counting pacing
        const airedHourlyPayloads = [];
        radioEngine.setOnHourlyCheckHook((payload) => {
          airedHourlyPayloads.push(payload);
        });
        radioEngine.resetPacingState();
        const hourlyPayload = await radioEngine.runHourlyCheck({ force: true });
        assert.ok(hourlyPayload && hourlyPayload.say);
        assert.strictEqual(airedHourlyPayloads.length, 1, 'runHourlyCheck in public mode must forward payload to hourly hook');
        assert.strictEqual(radioEngine.getPacingState().consecutiveSpokenTracks, 1, 'Hourly chime pacing counted once');
      } finally {
        radioEngine.setOnHourlyCheckHook(null);
        sseHandle.cleanup();
      }

      // 5. #4: analyzeRecentPacing less vs normal parity + prepareBridgesForQueue cachedSilence invalidation
      const lessSpoken = brain.analyzeRecentPacing([], { consecutiveSilentTracks: 1, consecutiveSpokenTracks: 1 }, { talkFrequency: 'less' });
      assert.strictEqual(lessSpoken.forceSilence, true, 'less mode must forceSilence after 1 spoken');
      const lessMust = brain.analyzeRecentPacing([], { consecutiveSilentTracks: 3, consecutiveSpokenTracks: 0 }, { talkFrequency: 'less' });
      assert.strictEqual(lessMust.mustSpeak, true, 'less mode must speak after 3 silent tracks');
      const normLong = brain.analyzeRecentPacing([], { consecutiveSilentTracks: 0, consecutiveSpokenTracks: 2, lastSpokenLen: 95 }, { talkFrequency: 'normal' });
      assert.strictEqual(normLong.forceSilence, true, 'normal mode must forceSilence after 2 long spoken tracks (>=90 chars)');
      const normShort = brain.analyzeRecentPacing([], { consecutiveSilentTracks: 0, consecutiveSpokenTracks: 2, lastSpokenLen: 40 }, { talkFrequency: 'normal' });
      assert.strictEqual(normShort.forceSilence, false, 'normal mode must NOT prematurely forceSilence on 2 short spoken tracks');

      // prepareBridgesForQueue invalidates stale cached silence at set_boundary (1 silent) & intra_set (>=2 silent)
      delete process.env.CHRISFM_PUBLIC_MODE;
      radioEngine.clearBridges();
      radioEngine.resetPacingState();
      radioEngine.storeBridge('8811->8812', { key: '8811->8812', segmentType: 'silence', parts: [], say: '' });
      radioEngine.storeBridge('8812->8813', { key: '8812->8813', segmentType: 'silence', parts: [], say: '' });
      radioEngine.recordPacingOutcome({ spoke: false, segmentType: 'silence', textLength: 0 });
      const prevBg = process.env.CHRISFM_DISABLE_BACKGROUND;
      process.env.CHRISFM_DISABLE_BACKGROUND = '1';
      try {
        const prepRes = radioEngine.prepareBridgesForQueue({
          tracks: [
            { id: 8811, name: 'S1', artist: 'A1' },
            { id: 8812, name: 'S2', artist: 'A2' },
            { id: 8813, name: 'S3', artist: 'A3' },
          ],
          startIndex: 0,
          lookahead: 2,
          settings: { talkFrequency: 'normal', autoDj: true },
        });
        assert.ok(
          prepRes.pending.includes('8812->8813'),
          'Stale cached silence at set_boundary must be invalidated and queued for speaking when consecutiveSilentTracks >= 1'
        );
      } finally {
        if (prevBg === undefined) delete process.env.CHRISFM_DISABLE_BACKGROUND;
        else process.env.CHRISFM_DISABLE_BACKGROUND = prevBg;
      }

      assert.ok(broadcastMod.defaultBroadcast);
    } finally {
      tts.synthesize = origSynth;
      tts.synthesizeParts = origSynthParts;
      tts.hasApiKey = origHasApiKey;
      brain.generateBridge = origGenBridge;
      brain.generateEvergreenTrackLiner = origGenLiner;
      brain.generateTimeWeatherStinger = origGenStinger;
      voiceAssets.resetForTests();
      radioEngine.resetShortTermState();
      radioEngine.resetPacingState();
      radioEngine.resetModularPacingForTests();
      radioEngine.clearBridges();
      if (prevDataEnv === undefined) delete process.env.CHRISFM_DATA_DIR;
      else process.env.CHRISFM_DATA_DIR = prevDataEnv;
      if (prevPubEnv === undefined) delete process.env.CHRISFM_PUBLIC_MODE;
      else process.env.CHRISFM_PUBLIC_MODE = prevPubEnv;
      if (prevKeyEnv === undefined) delete process.env.DOUBAO_API_KEY;
      else process.env.DOUBAO_API_KEY = prevKeyEnv;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  console.log(`\nAll ${passed} radio-core tests passed!`);

  const { runEgmGuards } = require('./ui-egm-guards.test.js');
  await runEgmGuards();
}

runTests().catch((err) => {
  console.error('\n[FAIL]', err);
  process.exit(1);
});
