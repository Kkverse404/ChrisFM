const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const net = require('net');

const ROOT = path.join(__dirname, '..');

function writeMp3(dir, fileName, sizeBytes = 1200, fill = 0x41) {
  fs.mkdirSync(dir, { recursive: true });
  const abs = path.join(dir, fileName);
  fs.writeFileSync(abs, Buffer.alloc(sizeBytes, fill));
  return abs;
}

async function runTests() {
  let passed = 0;
  const test = async (name, fn) => {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  };

  console.log('Running Slice 1 voice-assets & multi-dir TTS offline test suite (VA-01..04, VA-08)...');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrisfm-voice-assets-'));
  const prevDataDir = process.env.CHRISFM_DATA_DIR;
  const prevDoubaoKey = process.env.DOUBAO_API_KEY;
  const prevMaxMb = process.env.CHRISFM_VOICE_ASSETS_MAX_MB;

  const modsToReset = [
    'server/state.js',
    'server/hosts.js',
    'server/memory.js',
    'server/tts.js',
    'server/voice-assets.js',
    'server/voice-assets-sync.js',
  ].map((rel) => require.resolve(path.join(ROOT, rel)));

  try {
    process.env.CHRISFM_DATA_DIR = tmpDir;
    delete process.env.CHRISFM_VOICE_ASSETS_MAX_MB;
    for (const id of modsToReset) delete require.cache[id];

    const state = require('../server/state');
    const hosts = require('../server/hosts');
    const tts = require('../server/tts');
    const voiceAssets = require('../server/voice-assets');
    const voiceAssetsSync = require('../server/voice-assets-sync');

    await test('Syntax check & P10 zero hardcoded personal artist names guard', () => {
      const owned = [
        'server/state.js',
        'server/tts.js',
        'server/voice-assets.js',
        'server/voice-assets-sync.js',
        'tests/voice-assets.test.js',
      ];
      for (const rel of owned) {
        execFileSync(process.execPath, ['--check', path.join(ROOT, rel)], { stdio: 'pipe' });
      }
      const forbidden = [
        '\u843d\u65e5\u98de\u8f66',
        ['deca', 'joins'].join(' '),
        ['Drewkey', '5000'].join(''),
        '\u8349\u4e1c',
        ['Ruben', 'Wan'].join(' '),
      ];
      for (const rel of ['server/voice-assets.js', 'tests/voice-assets.test.js']) {
        const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
        for (const term of forbidden) {
          assert.strictEqual(src.includes(term), false, `${rel} must not contain hardcoded personal artist name`);
        }
      }
    });

    await test('VA-01: physical isolation, index outside static root, content-hashed multi-dir TTS & cross-dir inFlight safety', async () => {
      // 1. Index file strictly in DATA_DIR root, outside VOICE_ASSETS_DIR
      const assetsDir = path.resolve(state.VOICE_ASSETS_DIR);
      const indexFile = path.resolve(state.VOICE_ASSETS_INDEX_FILE);
      assert.strictEqual(path.dirname(indexFile), path.resolve(state.DATA_DIR));
      assert.strictEqual(
        indexFile.startsWith(assetsDir + path.sep),
        false,
        'VOICE_ASSETS_INDEX_FILE must live outside VOICE_ASSETS_DIR'
      );
      assert.strictEqual(fs.existsSync(assetsDir), true, 'VOICE_ASSETS_DIR must be created');

      // Lazy bucket directory creation
      for (const bucket of ['tracks', 'features', 'stingers']) {
        const dir = state.ensureVoiceAssetDir(bucket);
        assert.strictEqual(fs.existsSync(dir), true, `${bucket} subdir must exist after lazy creation`);
      }
      assert.throws(() => state.ensureVoiceAssetDir('../evil'), /Invalid voice asset bucket/);

      // Path normalization strictly blocks traversal, index.json, .tmp and non-.mp3
      assert.strictEqual(voiceAssets.normalizeRelAssetFile('/api/tts/assets/index.json'), '');
      assert.strictEqual(voiceAssets.normalizeRelAssetFile('/api/tts/assets/tracks/foo.mp3.tmp'), '');
      assert.strictEqual(voiceAssets.normalizeRelAssetFile('../voice-assets-index.json'), '');
      assert.strictEqual(voiceAssets.normalizeRelAssetFile('tracks/../stingers/a.mp3'), '');
      assert.strictEqual(voiceAssets.normalizeRelAssetFile('/api/tts/assets/tracks/ok_1_p0_abcd1234.mp3'), 'tracks/ok_1_p0_abcd1234.mp3');

      // 2. Multi-dir TTS content-addressed naming & cross-dir inFlight isolation
      process.env.DOUBAO_API_KEY = 'offline-test-key';
      tts.clearEnvCache();
      const origFetch = global.fetch;
      let fetchCalls = 0;
      const fakeAudioB64 = Buffer.alloc(1400, 0x55).toString('base64');

      global.fetch = async () => {
        fetchCalls += 1;
        await new Promise((r) => setTimeout(r, 15));
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ code: 0, data: fakeAudioB64 }),
        };
      };

      try {
        // Default TTS synthesis -> writes to TTS_DIR, returns /api/tts/<16hex>.mp3 + file + bytes
        const defRes = await tts.synthesize('这是一段默认目录合成测试。', 'hean');
        assert.ok(defRes && /^\/api\/tts\/[a-f0-9]{16}\.mp3$/.test(defRes.url), `unexpected default url: ${defRes?.url}`);
        assert.strictEqual(defRes.file, path.basename(defRes.url));
        assert.strictEqual(defRes.bytes, 1400);
        assert.strictEqual(fs.existsSync(path.join(state.TTS_DIR, defRes.file)), true);

        // Permanent track parts synthesis -> content-addressed ${prefix}_p${idx}_${hash8}.mp3
        const tracksDir = voiceAssets.getBucketDir('tracks');
        const sig = voiceAssets.buildVoiceSig(hosts.HOSTS.hean, {});
        const prefix = voiceAssets.buildTrackFilePrefix(sig, '1001', 'arrangement');
        const partsA = await tts.synthesizeParts(
          ['木吉他扫弦很干净，鼓组收得很克制。', '人声贴近麦克风，尾音留足呼吸感。'],
          'hean',
          {
            targetDir: tracksDir,
            urlPrefix: '/api/tts/assets/tracks',
            fileNamePrefix: prefix,
            skipDefaultCleanup: true,
          }
        );
        assert.strictEqual(partsA.length, 2);
        assert.ok(
          new RegExp(`^/api/tts/assets/tracks/${prefix}_p0_[a-f0-9]{8}\\.mp3$`).test(partsA[0].ttsUrl),
          `unexpected part 0 url: ${partsA[0].ttsUrl}`
        );
        assert.ok(
          new RegExp(`^/api/tts/assets/tracks/${prefix}_p1_[a-f0-9]{8}\\.mp3$`).test(partsA[1].ttsUrl),
          `unexpected part 1 url: ${partsA[1].ttsUrl}`
        );
        assert.strictEqual(partsA[0].bytes, 1400);
        assert.strictEqual(partsA[0].file, path.basename(partsA[0].ttsUrl));

        // Changing text yields a different 8-char content hash (immutable 30d safe!)
        const partsB = await tts.synthesizeParts(
          ['电钢琴和贝斯线交错推进，层次清晰。'],
          'hean',
          {
            targetDir: tracksDir,
            urlPrefix: '/api/tts/assets/tracks',
            fileNamePrefix: prefix,
            skipDefaultCleanup: true,
          }
        );
        assert.notStrictEqual(partsB[0].file, partsA[0].file, 'different text must produce a different content hash');

        // Cross-directory inFlight isolation: same text concurrently into TTS_DIR and voice_assets/stingers
        fetchCalls = 0;
        const stingersDir = voiceAssets.getBucketDir('stingers');
        const sharedText = '并发跨目录去重键隔离测试语句。';
        const [rDefault, rStinger, rStingerDup] = await Promise.all([
          tts.synthesize(sharedText, 'hean'),
          tts.synthesize(sharedText, 'hean', {
            targetDir: stingersDir,
            urlPrefix: '/api/tts/assets/stingers',
            fileNamePrefix: 'iso_v0',
            skipDefaultCleanup: true,
          }),
          tts.synthesize(sharedText, 'hean', {
            targetDir: stingersDir,
            urlPrefix: '/api/tts/assets/stingers',
            fileNamePrefix: 'iso_v0',
            skipDefaultCleanup: true,
          }),
        ]);
        assert.strictEqual(fetchCalls, 2, 'cross-dir calls must not collide while same-dir+file calls must coalesce');
        assert.ok(rDefault.url.startsWith('/api/tts/') && !rDefault.url.includes('/assets/'));
        assert.ok(rStinger.url.startsWith('/api/tts/assets/stingers/iso_v0_'));
        assert.strictEqual(rStinger.url, rStingerDup.url);
        assert.strictEqual(fs.existsSync(path.join(state.TTS_DIR, rDefault.file)), true);
        assert.strictEqual(fs.existsSync(path.join(stingersDir, rStinger.file)), true);

        // cleanupTtsCache() wipes TTS_DIR without touching voice_assets/
        tts.cleanupTtsCache({
          dir: state.TTS_DIR,
          now: Date.now() + 10 * 24 * 60 * 60 * 1000,
          maxFiles: 0,
          maxBytes: 0,
          ttlMs: 1,
        });
        assert.strictEqual(fs.existsSync(path.join(state.TTS_DIR, rDefault.file)), false);
        assert.strictEqual(fs.existsSync(path.join(tracksDir, partsA[0].file)), true, 'cleanupTtsCache must never touch voice_assets');
        assert.strictEqual(fs.existsSync(path.join(stingersDir, rStinger.file)), true, 'cleanupTtsCache must never touch stingers');
      } finally {
        global.fetch = origFetch;
        tts.clearEnvCache();
      }
    });

    await test('VA-02: validateEvergreenText catches live time/weather/prev-track with zero false positives', () => {
      // Zero false positives on safe music commentary & masked titles/artists
      const safeCases = [
        { text: '这首歌有一点温柔，木吉他和人声贴得很近。', opts: {} },
        { text: '从两点细节能听出编曲的克制与空间感。', opts: {} },
        { text: '整首歌带着深夜爵士质感，低音提琴松弛沉稳。', opts: {} },
        { text: '午后木吉他的扫弦像胶片颗粒一样温润。', opts: {} },
        { text: '前奏雨声采样慢慢铺开，紧接着切入电钢琴。', opts: {} },
        { text: '这是一首湿冷后朋克风格的作品，贝斯线条很有张力。', opts: {} },
        { text: '《晴天》的木吉他扫弦一出来就很有画面感。', opts: { maskedTerms: ['晴天'] } },
        { text: '《晚安》里只保留了钢琴与轻声和声。', opts: { maskedTerms: ['晚安'] } },
        { text: '来自 Sunday 的这首作品把合成器层叠得很通透。', opts: { maskedTerms: ['Sunday'] } },
        {
          text: 'Nebula Quartet 和 Sunday 合作的《晴天》出自专辑《Midnight》，吉他音色非常干净。',
          opts: {
            track: {
              name: '晴天 (Live)',
              artist: 'Nebula Quartet / Sunday',
              album: 'Midnight',
            },
          },
        },
        {
          text: '上一首刚听完，这一章继续展开乐队早期的录音室实验。',
          opts: { forbidPrevTrack: false },
        },
      ];
      for (const c of safeCases) {
        const res = voiceAssets.validateEvergreenText(c.text, c.opts);
        assert.strictEqual(
          res.ok,
          true,
          `Expected safe evergreen text to pass: "${c.text}", got violations: ${JSON.stringify(res.violations)}`
        );
      }

      // Real violations MUST be caught
      const rejectCases = [
        { text: '现在三点半，来听这首安静的曲子。', expectedType: 'time' },
        { text: '晚上9点，适合放一首慢歌。', expectedType: 'time' },
        { text: '14:30 的房间里适合听这张黑胶。', expectedType: 'time' },
        { text: '今晚这首歌很适合慢慢听。', expectedType: 'time' },
        { text: '周末来听一首老唱片。', expectedType: 'time' },
        { text: '窗外还在下雨，放一首温和的吉他小品。', expectedType: 'weather' },
        { text: '此刻湿冷，外面刮风降温了。', expectedType: 'weather' },
        { text: 'Good evening, right now it is raining outside.', expectedType: 'time' },
        { text: 'Good evening, right now it is raining outside.', expectedType: 'weather' },
        { text: '上一首刚听完，接着切到这首。', expectedType: 'prev_track' },
        { text: 'Coming off that last track, here is a warm groove.', expectedType: 'prev_track' },
      ];
      for (const c of rejectCases) {
        const res = voiceAssets.validateEvergreenText(c.text, { forbidPrevTrack: true });
        assert.strictEqual(res.ok, false, `Expected violation for "${c.text}"`);
        assert.ok(
          res.violations.some((v) => v.type === c.expectedType),
          `Expected violation type "${c.expectedType}" for "${c.text}", got ${JSON.stringify(res.violations)}`
        );
      }
    });

    await test('buildVoiceSig, buildWeatherBucket (null & all 9 fxKinds incl. sleet) & buildStingerBucketKey', () => {
      // buildVoiceSig strictly uses host.speechRate, never settings.speechRate
      const sig1 = voiceAssets.buildVoiceSig(hosts.HOSTS.hean, {});
      const sig2 = voiceAssets.buildVoiceSig(hosts.HOSTS.hean, { speechRate: 99 });
      assert.strictEqual(sig1.hash, sig2.hash, 'settings.speechRate must be ignored');
      assert.strictEqual(sig1.rate, hosts.HOSTS.hean.speechRate);

      const sigPublic = voiceAssets.buildVoiceSig(hosts.toPublicHost(hosts.HOSTS.hean), {});
      assert.strictEqual(sigPublic.hash, sig1.hash, 'toPublicHost must produce identical voiceSig hash');

      const sigCustom = voiceAssets.buildVoiceSig(hosts.HOSTS.hean, { customSpeaker: 'S_custom_voice_01' });
      assert.notStrictEqual(sigCustom.hash, sig1.hash, 'customSpeaker must change voiceSig hash');

      // buildWeatherBucket: null -> none, all 9 fxKinds + unknown, tempBands, rainFlag, no sunset_soon
      assert.strictEqual(voiceAssets.buildWeatherBucket(null), 'none');
      assert.strictEqual(voiceAssets.buildWeatherBucket(undefined), 'none');
      for (const fx of ['clear_day', 'clear_night', 'cloudy', 'rain', 'storm', 'snow', 'sleet', 'fog', 'wind']) {
        const b = voiceAssets.buildWeatherBucket({ fxKind: fx, temperature: 20, sunset: '17:30' });
        assert.strictEqual(b, `${fx}_mild_none`);
        assert.strictEqual(b.includes('sunset_soon'), false, 'must not contain redundant sunset_soon');
      }
      assert.strictEqual(voiceAssets.buildWeatherBucket({ fxKind: 'alien_fx', temperature: 5 }), 'unknown_cold_none');
      assert.strictEqual(voiceAssets.buildWeatherBucket({ fxKind: 'rain', temperature: 14, hourlyRainHint: '预计约 2 小时后（16:00 前后）雨停' }), 'rain_cool_rain_stopping');
      assert.strictEqual(voiceAssets.buildWeatherBucket({ fxKind: 'cloudy', temperature: 28, rainHint: '预计约 3 小时后转中雨' }), 'cloudy_warm_rain_starting');
      assert.strictEqual(voiceAssets.buildWeatherBucket({ fxKind: 'cloudy', temperature: null, hourlyRainHint: '未来两小时不会下雨，放心出门吧' }), 'cloudy_mild_none');

      // buildStingerBucketKey: cityHash6, radioHash4, hourly-only _h<HH>
      const kTransSh = voiceAssets.buildStingerBucketKey({
        voiceSig: sig1,
        contextKind: 'transition',
        slotId: 'night',
        hour: 22,
        city: '上海',
        radioName: 'ChrisFM',
        weatherBucket: 'rain_cool_none',
      });
      const kTransBj = voiceAssets.buildStingerBucketKey({
        voiceSig: sig1,
        contextKind: 'transition',
        slotId: 'night',
        hour: 22,
        city: '北京',
        radioName: 'ChrisFM',
        weatherBucket: 'rain_cool_none',
      });
      const kTransRename = voiceAssets.buildStingerBucketKey({
        voiceSig: sig1,
        contextKind: 'transition',
        slotId: 'night',
        hour: 22,
        city: '上海',
        radioName: 'MidnightFM',
        weatherBucket: 'rain_cool_none',
      });
      const kHourly22 = voiceAssets.buildStingerBucketKey({
        voiceSig: sig1,
        contextKind: 'hourly',
        slotId: 'night',
        hour: 22,
        city: '上海',
        radioName: 'ChrisFM',
        weatherBucket: 'rain_cool_none',
      });
      const kHourly23 = voiceAssets.buildStingerBucketKey({
        voiceSig: sig1,
        contextKind: 'hourly',
        slotId: 'night',
        hour: 23,
        city: '上海',
        radioName: 'ChrisFM',
        weatherBucket: 'rain_cool_none',
      });
      assert.strictEqual(kTransSh.includes('_h22'), false, 'non-hourly bucket must not append _h<HH>');
      assert.ok(kHourly22.includes(':night_h22:'), `hourly bucket must append _h22, got ${kHourly22}`);
      assert.notStrictEqual(kHourly22, kHourly23);
      assert.notStrictEqual(kTransSh, kTransBj, 'city change must isolate stinger bucket');
      assert.notStrictEqual(kTransSh, kTransRename, 'radioName change must isolate stinger bucket');

      // Stinger pool lifecycle: requireAudio:false skips disk, cap 2, playCount>=2 unlocks 2nd, single broken variant self-heals
      voiceAssets.clearAssets('stingers');
      const stingersDir = voiceAssets.getBucketDir('stingers');
      const skipRes = voiceAssets.saveStinger({
        bucketKey: kTransSh,
        contextKind: 'transition',
        slotId: 'night',
        weatherBucket: 'rain_cool_none',
        text: '纯文本不落盘。',
        requireAudio: false,
      });
      assert.strictEqual(skipRes.saved, false);
      assert.strictEqual(skipRes.reason, 'tts_disabled');

      assert.strictEqual(voiceAssets.shouldGenerateNextStinger(kTransSh, 5000), true);
      const stV0 = 'stinger_life_v0_11111111.mp3';
      const stV1 = 'stinger_life_v1_22222222.mp3';
      writeMp3(stingersDir, stV0, 1200);
      writeMp3(stingersDir, stV1, 1200);
      assert.strictEqual(
        voiceAssets.saveStinger({
          bucketKey: kTransSh,
          contextKind: 'transition',
          slotId: 'night',
          weatherBucket: 'rain_cool_none',
          text: '夜色刚好，听下一首。',
          file: stV0,
          ttsUrl: `/api/tts/assets/stingers/${stV0}`,
          now: 5000,
        }).saved,
        true
      );
      assert.strictEqual(voiceAssets.shouldGenerateNextStinger(kTransSh, 5100), false, 'playCount=0 must reuse 1st stinger');
      voiceAssets.markStingerPlayed(kTransSh, stV0, 5200);
      assert.strictEqual(voiceAssets.shouldGenerateNextStinger(kTransSh, 5300), false, 'playCount=1 must reuse 1st stinger');
      voiceAssets.markStingerPlayed(kTransSh, stV0, 5400);
      assert.strictEqual(voiceAssets.shouldGenerateNextStinger(kTransSh, 5500), true, 'playCount>=2 unlocks 2nd stinger');
      assert.strictEqual(
        voiceAssets.saveStinger({
          bucketKey: kTransSh,
          contextKind: 'transition',
          slotId: 'night',
          weatherBucket: 'rain_cool_none',
          text: '细雨微凉，继续听歌。',
          file: stV1,
          ttsUrl: `/api/tts/assets/stingers/${stV1}`,
          now: 5600,
        }).saved,
        true
      );
      assert.strictEqual(voiceAssets.shouldGenerateNextStinger(kTransSh, 5700), false, 'bucket capped at 2 stingers');
      // Delete stV0 from disk -> single broken variant self-heals while keeping stV1
      fs.unlinkSync(path.join(stingersDir, stV0));
      const healedStinger = voiceAssets.getStinger(kTransSh, { now: 5800, requireAudio: true });
      assert.ok(healedStinger && healedStinger.file === `stingers/${stV1}` && healedStinger.variantsCount === 1);
    });

    await test('VA-03: 3-version progressive accumulation, text-only audio hydration & partial TTS failure cleanup gate', () => {
      voiceAssets.clearAssets('all');
      const sig = voiceAssets.buildVoiceSig(hosts.HOSTS.hean, {});
      const track = { id: 2001, name: 'Harbor Mist', artist: 'Nebula Quartet', album: 'Dockside' };
      const tracksDir = voiceAssets.getBucketDir('tracks');

      // 1. Progressive 3-version accumulation: arrangement -> lore -> quick_touch
      assert.strictEqual(voiceAssets.shouldGenerateNextTrackAngle(null, { isDiscovery: false }), true);
      assert.strictEqual(voiceAssets.pickNextTrackAngle(null), 'arrangement');

      const fArr = 'va03_arr_p0_11111111.mp3';
      writeMp3(tracksDir, fArr, 2000);
      const saved1 = voiceAssets.saveTrackLiner({
        track,
        angle: 'arrangement',
        voiceSig: sig,
        segmentType: 'track_story',
        segmentTitle: '编曲质感',
        say: '木吉他与低音提琴贴得很近。',
        parts: [{ text: '木吉他与低音提琴贴得很近。', file: fArr, ttsUrl: `/api/tts/assets/tracks/${fArr}` }],
        now: 1000,
      });
      assert.strictEqual(saved1.saved, true);

      let entry = voiceAssets.getTrackEntry(track.id, sig);
      assert.strictEqual(voiceAssets.shouldGenerateNextTrackAngle(entry), false, 'playCount=0 must not generate 2nd angle');
      voiceAssets.markTrackVersionPlayed(saved1.key, 'arrangement', 1100);
      entry = voiceAssets.getTrackEntry(track.id, sig);
      assert.strictEqual(voiceAssets.shouldGenerateNextTrackAngle(entry), false, 'playCount=1 must not generate 2nd angle');
      voiceAssets.markTrackVersionPlayed(saved1.key, 'arrangement', 1200);
      entry = voiceAssets.getTrackEntry(track.id, sig);
      assert.strictEqual(voiceAssets.shouldGenerateNextTrackAngle(entry), true, 'playCount>=2 must unlock 2nd angle');
      assert.strictEqual(voiceAssets.pickNextTrackAngle(entry), 'lore');

      const fLore = 'va03_lore_p0_22222222.mp3';
      writeMp3(tracksDir, fLore, 2200);
      voiceAssets.saveTrackLiner({
        track,
        angle: 'lore',
        voiceSig: sig,
        say: '这是乐队在海港录音室一次录完的版本。',
        parts: [{ text: '这是乐队在海港录音室一次录完的版本。', file: fLore, ttsUrl: `/api/tts/assets/tracks/${fLore}` }],
        now: 1300,
      });

      // getTrackLiner picks lowest playCount (lore=0 < arrangement=2)
      const hitLowest = voiceAssets.getTrackLiner(track.id, sig);
      assert.strictEqual(hitLowest.angle, 'lore');
      assert.strictEqual(voiceAssets.shouldGenerateNextTrackAngle(hitLowest.entry), false, 'lore playCount=0 blocks 3rd angle');

      voiceAssets.markTrackVersionPlayed(saved1.key, 'lore', 1400);
      voiceAssets.markTrackVersionPlayed(saved1.key, 'lore', 1500);
      entry = voiceAssets.getTrackEntry(track.id, sig);
      assert.strictEqual(voiceAssets.shouldGenerateNextTrackAngle(entry), true);
      assert.strictEqual(voiceAssets.pickNextTrackAngle(entry), 'quick_touch');

      const fQuick = 'va03_quick_p0_33333333.mp3';
      writeMp3(tracksDir, fQuick, 1600);
      voiceAssets.saveTrackLiner({
        track,
        angle: 'quick_touch',
        voiceSig: sig,
        say: '轻缓推进的一段弦乐小品。',
        parts: [{ text: '轻缓推进的一段弦乐小品。', file: fQuick, ttsUrl: `/api/tts/assets/tracks/${fQuick}` }],
        now: 1600,
      });

      voiceAssets.markTrackVersionPlayed(saved1.key, 'quick_touch', 1700);
      voiceAssets.markTrackVersionPlayed(saved1.key, 'quick_touch', 1800);
      entry = voiceAssets.getTrackEntry(track.id, sig);
      assert.strictEqual(entry.versions.length, 3);
      assert.strictEqual(voiceAssets.shouldGenerateNextTrackAngle(entry), false, 'frozen at 3 versions');
      assert.strictEqual(voiceAssets.pickNextTrackAngle(entry), null);

      // Tie-break when all playCount === 2: picks earliest lastUsedAt (arrangement=1200)
      const tieHit = voiceAssets.getTrackLiner(track.id, sig);
      assert.strictEqual(tieHit.angle, 'arrangement');

      // Single-version self-healing: deleting arrangement MP3 only removes arrangement, keeping lore & quick_touch
      fs.unlinkSync(path.join(tracksDir, fArr));
      const healedHit = voiceAssets.getTrackLiner(track.id, sig);
      assert.ok(healedHit && healedHit.angle === 'lore', 'broken single version must self-heal without hurting sibling versions');
      assert.strictEqual(healedHit.entry.versions.length, 2);

      // 2. Discovery track caps strictly at 1 version
      const discTrack = { id: 2002, name: 'Drifting Echo', artist: 'Studio Band', isDiscovery: true };
      const fDisc = 'va03_disc_p0_44444444.mp3';
      writeMp3(tracksDir, fDisc, 1500);
      const savedDisc = voiceAssets.saveTrackLiner({
        track: discTrack,
        angle: 'arrangement',
        voiceSig: sig,
        say: '干净的合成器铺底。',
        parts: [{ text: '干净的合成器铺底。', file: fDisc, ttsUrl: `/api/tts/assets/tracks/${fDisc}` }],
      });
      voiceAssets.markTrackVersionPlayed(savedDisc.key, 'arrangement');
      voiceAssets.markTrackVersionPlayed(savedDisc.key, 'arrangement');
      assert.strictEqual(
        voiceAssets.shouldGenerateNextTrackAngle(voiceAssets.getTrackEntry(discTrack.id, sig), { isDiscovery: true }),
        false,
        'discovery track must cap at 1 version'
      );

      // 3. Text-only (ttsEnabled: false) -> Audio hydration (ttsEnabled: true) with 0 LLM
      const textTrack = { id: 2003, name: 'Silent Paper', artist: 'Studio Band' };
      const savedText = voiceAssets.saveTrackLiner({
        track: textTrack,
        angle: 'arrangement',
        voiceSig: sig,
        say: '原声钢琴的颗粒感非常温润。',
        parts: [{ text: '原声钢琴的颗粒感非常温润。', ttsUrl: '' }],
        requireAudio: false,
      });
      assert.strictEqual(savedText.saved, true);
      assert.strictEqual(savedText.version.hasAudio, false);

      assert.strictEqual(voiceAssets.getTrackLiner(textTrack.id, sig, { requireAudio: true }), null);
      const needsHydrate = voiceAssets.getTrackLiner(textTrack.id, sig, {
        requireAudio: true,
        allowTextHydration: true,
      });
      assert.ok(needsHydrate && needsHydrate.needsAudioHydration === true);
      assert.strictEqual(needsHydrate.parts[0].text, '原声钢琴的颗粒感非常温润。');

      // Failed hydration with tiny file must unlink temp file and keep text-only version intact
      const fTinyHydrate = 'va03_hydrate_tiny_p0_55555555.mp3';
      const tinyAbs = writeMp3(tracksDir, fTinyHydrate, 300);
      const badHydrate = voiceAssets.hydrateTrackVersionAudio({
        trackId: textTrack.id,
        voiceSig: sig,
        angle: 'arrangement',
        parts: [{ text: '原声钢琴的颗粒感非常温润。', file: fTinyHydrate, ttsUrl: `/api/tts/assets/tracks/${fTinyHydrate}` }],
      });
      assert.strictEqual(badHydrate.saved, false);
      assert.strictEqual(fs.existsSync(tinyAbs), false, 'failed hydration must delete tiny file');
      assert.ok(voiceAssets.getTrackLiner(textTrack.id, sig, { requireAudio: false }), 'text-only version must survive failed hydration');

      // Successful hydration backfills audio in place
      const fGoodHydrate = 'va03_hydrate_ok_p0_66666666.mp3';
      writeMp3(tracksDir, fGoodHydrate, 2400);
      const okHydrate = voiceAssets.hydrateTrackVersionAudio({
        trackId: textTrack.id,
        voiceSig: sig,
        angle: 'arrangement',
        parts: [{ text: '原声钢琴的颗粒感非常温润。', file: fGoodHydrate, ttsUrl: `/api/tts/assets/tracks/${fGoodHydrate}` }],
      });
      assert.strictEqual(okHydrate.saved, true);
      const hydratedHit = voiceAssets.getTrackLiner(textTrack.id, sig, { requireAudio: true });
      assert.ok(hydratedHit && hydratedHit.hasAudio === true && hydratedHit.needsAudioHydration === false);
      assert.strictEqual(hydratedHit.parts[0].bytes, 2400);

      // 4. Partial TTS failure gate: part 0 ok (>500B), part 1 empty ttsUrl -> delete part 0 MP3 & reject save
      const partialTrack = { id: 2004, name: 'Half Broken', artist: 'Studio Band' };
      const fPart0 = 'va03_partial_p0_77777777.mp3';
      const part0Abs = writeMp3(tracksDir, fPart0, 1800);
      const partialRes = voiceAssets.saveTrackLiner({
        track: partialTrack,
        angle: 'arrangement',
        voiceSig: sig,
        parts: [
          { text: '第一句成功落盘。', file: fPart0, ttsUrl: `/api/tts/assets/tracks/${fPart0}` },
          { text: '第二句合成超时为空。', file: '', ttsUrl: '' },
        ],
        requireAudio: true,
      });
      assert.strictEqual(partialRes.saved, false);
      assert.strictEqual(partialRes.reason, 'incomplete_audio');
      assert.strictEqual(fs.existsSync(part0Abs), false, 'partial TTS failure must clean up sibling MP3s');
      assert.strictEqual(voiceAssets.getTrackEntry(partialTrack.id, sig), null);

      // <= 500B file must also be rejected and deleted
      const fSmall = 'va03_small_p0_88888888.mp3';
      const smallAbs = writeMp3(tracksDir, fSmall, 500);
      const smallRes = voiceAssets.saveTrackLiner({
        track: partialTrack,
        angle: 'arrangement',
        voiceSig: sig,
        parts: [{ text: '文件恰好 500B 应拒收。', file: fSmall, ttsUrl: `/api/tts/assets/tracks/${fSmall}` }],
        requireAudio: true,
      });
      assert.strictEqual(smallRes.saved, false);
      assert.strictEqual(fs.existsSync(smallAbs), false, '<=500B audio must be deleted and rejected');
    });

    await test('VA-04: rotation cache affinity, cross-host cap <= 3 & feature host affinity / fingerprint invalidation', () => {
      voiceAssets.clearAssets('all');
      const tracksDir = voiceAssets.getBucketDir('tracks');
      const featuresDir = voiceAssets.getBucketDir('features');
      const track = { id: 3001, name: 'Velvet Horizon', artist: 'Nebula Quartet' };

      const sigTim = voiceAssets.buildVoiceSig(hosts.HOSTS.tim, {});
      const sigStokie = voiceAssets.buildVoiceSig(hosts.HOSTS.stokie, {});

      // Seed 2 versions on tim + 1 version on stokie = 3 across en rotation hosts
      for (const [sig, angle, fname] of [
        [sigTim, 'arrangement', 'va04_tm_arr_p0_11111111.mp3'],
        [sigTim, 'lore', 'va04_tm_lore_p0_22222222.mp3'],
        [sigStokie, 'arrangement', 'va04_sk_arr_p0_33333333.mp3'],
      ]) {
        writeMp3(tracksDir, fname, 1600);
        const r = voiceAssets.saveTrackLiner({
          track,
          angle,
          voiceSig: sig,
          say: `Test ${angle}`,
          parts: [{ text: `Test ${angle}`, file: fname, ttsUrl: `/api/tts/assets/tracks/${fname}` }],
        });
        assert.strictEqual(r.saved, true);
        voiceAssets.markTrackVersionPlayed(r.key, angle);
        voiceAssets.markTrackVersionPlayed(r.key, angle);
      }

      const across = voiceAssets.countTrackVersionsAcrossHosts(track.id, { language: 'en' });
      assert.strictEqual(across, 3);

      // Rotation mode per-host cap (2) and across-host cap (3)
      const timEntry = voiceAssets.getTrackEntry(track.id, sigTim);
      assert.strictEqual(
        voiceAssets.shouldGenerateNextTrackAngle(timEntry, { isRotationMode: true, acrossHostsCount: 2 }),
        false,
        'rotation mode caps single host at 2 versions'
      );
      assert.strictEqual(
        voiceAssets.shouldGenerateNextTrackAngle(null, { isRotationMode: true, acrossHostsCount: 3 }),
        false,
        'rotation mode caps total versions across hosts at 3'
      );

      // findCachedTrackHosts finds both en hosts & enables picking non-lastHostId host
      const cachedHosts = voiceAssets.findCachedTrackHosts(track.id, { language: 'en' });
      assert.strictEqual(cachedHosts.length, 2);
      const nonLast = cachedHosts.find((h) => h.hostId !== 'tim');
      assert.ok(nonLast && nonLast.hostId === 'stokie', 'must be able to reuse non-lastHostId cached host');
      assert.strictEqual(
        voiceAssets.findCachedTrackHosts(track.id, { language: 'en', customSpeaker: 'S_other_99' }).length,
        0,
        'customSpeaker must isolate cached host lookup'
      );

      // Feature persistence, host affinity, fingerprint invalidation & theme_set/incomplete rejection
      const chapters = [
        {
          index: 0,
          title: '序章 · Velvet Horizon',
          tracks: [{ id: 3001, name: 'Velvet Horizon', artist: 'Nebula Quartet' }],
          say: '序章开场。',
          parts: [{ text: '序章开场。', file: 'va04_f_ch0_p0_11111111.mp3', ttsUrl: '/api/tts/assets/features/va04_f_ch0_p0_11111111.mp3' }],
        },
        {
          index: 1,
          title: '第二章 · Starlight Tape',
          tracks: [{ id: 3002, name: 'Starlight Tape', artist: 'Nebula Quartet' }],
          say: '第二章展开。',
          parts: [{ text: '第二章展开。', file: 'va04_f_ch1_p0_22222222.mp3', ttsUrl: '/api/tts/assets/features/va04_f_ch1_p0_22222222.mp3' }],
        },
      ];
      const closing = {
        say: '特辑收尾。',
        parts: [{ text: '特辑收尾。', file: 'va04_f_end_p0_33333333.mp3', ttsUrl: '/api/tts/assets/features/va04_f_end_p0_33333333.mp3' }],
      };
      writeMp3(featuresDir, 'va04_f_ch0_p0_11111111.mp3', 2000);
      writeMp3(featuresDir, 'va04_f_ch1_p0_22222222.mp3', 2000);
      writeMp3(featuresDir, 'va04_f_end_p0_33333333.mp3', 1800);

      // theme_set must be rejected (and NOT saved)
      const themeReject = voiceAssets.saveFeatureAsset({
        featureKey: 'theme:night',
        kind: 'theme_set',
        title: '深夜场景',
        voiceSig: sigTim,
        chapters: [{ index: 0, tracks: [{ id: 3001 }], parts: [{ text: 'a', ttsUrl: '' }] }],
        closing: { parts: [{ text: 'b', ttsUrl: '' }] },
        requireAudio: false,
      });
      assert.strictEqual(themeReject.saved, false);
      assert.strictEqual(themeReject.reason, 'unsupported_kind');

      // Incomplete closing audio deletes all chapter files & rejects save
      const badCh0 = writeMp3(featuresDir, 'va04_bad_ch0_p0_aaaaaaaa.mp3', 1800);
      const badFeat = voiceAssets.saveFeatureAsset({
        featureKey: 'album:9999',
        kind: 'album',
        title: 'Broken Album',
        voiceSig: sigTim,
        chapters: [
          {
            index: 0,
            tracks: [{ id: 3001 }],
            parts: [{ text: '序章', file: 'va04_bad_ch0_p0_aaaaaaaa.mp3', ttsUrl: '/api/tts/assets/features/va04_bad_ch0_p0_aaaaaaaa.mp3' }],
          },
        ],
        closing: { parts: [{ text: '收尾失败', file: '', ttsUrl: '' }] },
        requireAudio: true,
      });
      assert.strictEqual(badFeat.saved, false);
      assert.strictEqual(fs.existsSync(badCh0), false, 'incomplete feature save must clean up chapter MP3s');

      // Valid album feature saves and matches rotation host affinity 100%
      const fp1 = voiceAssets.buildFeatureFactFingerprint(chapters);
      const savedFeat = voiceAssets.saveFeatureAsset({
        featureKey: 'album:9001',
        kind: 'album',
        title: 'Dockside',
        artist: 'Nebula Quartet',
        voiceSig: sigTim,
        factFingerprint: fp1,
        chapters,
        closing,
        requireAudio: true,
      });
      assert.strictEqual(savedFeat.saved, true);

      const affHost = voiceAssets.findCachedFeatureHost('album:9001', {
        language: 'en',
        factFingerprint: fp1,
        requireAudio: true,
      });
      assert.ok(affHost && affHost.hostId === 'tim', 'rotation affinity must pick cached feature host');
      assert.strictEqual(affHost.feature.chapters.length, 2);

      // Fingerprint change (e.g. blocked track removed) invalidates cache hit
      const fpChanged = voiceAssets.buildFeatureFactFingerprint([chapters[0]]);
      assert.notStrictEqual(fp1, fpChanged);
      assert.strictEqual(
        voiceAssets.findCachedFeatureHost('album:9001', { language: 'en', factFingerprint: fpChanged }),
        null,
        'fingerprint mismatch must invalidate feature hit'
      );
    });

    await test('VA-08: clearEpoch anti-writeback, 500MB LRU eviction priority + protectedFiles, blocklist purge, single-flight & stats', async () => {
      voiceAssets.clearAssets('all');
      const tracksDir = voiceAssets.getBucketDir('tracks');
      const featuresDir = voiceAssets.getBucketDir('features');
      const stingersDir = voiceAssets.getBucketDir('stingers');
      const sig = voiceAssets.buildVoiceSig(hosts.HOSTS.hean, {});

      // 1. clearEpoch prevents stale in-flight writeback after clearAssets
      const trackEpochBefore = voiceAssets.getEpoch('tracks');
      const stingerEpochBefore = voiceAssets.getEpoch('stingers');

      // Clearing stingers only must NOT invalidate tracks epoch
      voiceAssets.clearAssets('stingers');
      assert.strictEqual(voiceAssets.getEpoch('tracks'), trackEpochBefore);
      assert.strictEqual(voiceAssets.getEpoch('stingers'), stingerEpochBefore + 1);

      // Clearing tracks invalidates trackEpochBefore
      voiceAssets.clearAssets('tracks');
      const staleFile = 'va08_stale_p0_11111111.mp3';
      const staleAbs = writeMp3(tracksDir, staleFile, 2000);
      const staleSave = voiceAssets.saveTrackLiner({
        track: { id: 4001, name: 'Ghost Song', artist: 'Studio Band' },
        angle: 'arrangement',
        voiceSig: sig,
        parts: [{ text: '幽灵回写应被拒绝。', file: staleFile, ttsUrl: `/api/tts/assets/tracks/${staleFile}` }],
        startEpoch: trackEpochBefore,
      });
      assert.strictEqual(staleSave.saved, false);
      assert.strictEqual(staleSave.reason, 'stale_epoch');
      assert.strictEqual(fs.existsSync(staleAbs), false, 'stale epoch writeback must unlink newly written MP3');
      assert.strictEqual(voiceAssets.getAssetStats().trackVersionCount, 0);

      // clearAssets('all') increments every scope
      const epAllBefore = voiceAssets.getClearEpochs();
      voiceAssets.clearAssets('all');
      const epAllAfter = voiceAssets.getClearEpochs();
      for (const s of ['all', 'tracks', 'features', 'stingers']) {
        assert.strictEqual(epAllAfter[s], epAllBefore[s] + 1, `clearAssets('all') must increment ${s} epoch`);
      }

      // 2. Eviction order: expired stingers -> orphan .mp3 & >5m .tmp -> non-protected LRU tracks -> non-protected LRU features
      const baseNow = Date.now();
      const bucketKey = voiceAssets.buildStingerBucketKey({
        voiceSig: sig,
        contextKind: 'transition',
        slotId: 'evening',
        city: '杭州',
        radioName: 'ChrisFM',
        weatherBucket: 'clear_day_mild_none',
      });
      const fExpStinger = 'va08_exp_stinger_v0_11111111.mp3';
      const expStingerAbs = writeMp3(stingersDir, fExpStinger, 1500);
      voiceAssets.saveStinger({
        bucketKey,
        contextKind: 'transition',
        slotId: 'evening',
        weatherBucket: 'clear_day_mild_none',
        voiceSig: sig,
        text: '傍晚微风刚好。',
        file: fExpStinger,
        ttsUrl: `/api/tts/assets/stingers/${fExpStinger}`,
        now: baseNow - voiceAssets.STINGER_TTL_MS - 60_000, // expired >90m
      });

      // Hourly stinger TTL is strictly 55m
      const hourlyKey = voiceAssets.buildStingerBucketKey({
        voiceSig: sig,
        contextKind: 'hourly',
        slotId: 'evening',
        hour: 19,
        city: '杭州',
        radioName: 'ChrisFM',
        weatherBucket: 'clear_day_mild_none',
      });
      const fHourly = 'va08_hourly_v0_22222222.mp3';
      const hourlyAbs = writeMp3(stingersDir, fHourly, 1500);
      voiceAssets.saveStinger({
        bucketKey: hourlyKey,
        contextKind: 'hourly',
        slotId: 'evening',
        weatherBucket: 'clear_day_mild_none',
        voiceSig: sig,
        text: '七点整，继续听歌。',
        file: fHourly,
        ttsUrl: `/api/tts/assets/stingers/${fHourly}`,
        now: baseNow - voiceAssets.HOURLY_STINGER_TTL_MS - 10_000, // expired >55m
      });

      // Seed stale orphan .mp3 (>5m), fresh in-flight .mp3 (<5m), stale .tmp (>5m), fresh .tmp (<5m)
      const orphanAbs = writeMp3(tracksDir, 'orphan_unindexed_99999999.mp3', 1400);
      const freshOrphanAbs = writeMp3(tracksDir, 'inflight_part0_88888888.mp3', 1400);
      const staleTmpAbs = writeMp3(tracksDir, 'old_leftover.mp3.tmp-1234', 900);
      const freshTmpAbs = writeMp3(tracksDir, 'active_write.mp3.tmp-5678', 900);
      const tenMinAgo = new Date(baseNow - 10 * 60 * 1000);
      const oneMinAgo = new Date(baseNow - 60 * 1000);
      fs.utimesSync(orphanAbs, tenMinAgo, tenMinAgo);
      fs.utimesSync(freshOrphanAbs, oneMinAgo, oneMinAgo);
      fs.utimesSync(staleTmpAbs, tenMinAgo, tenMinAgo);
      fs.utimesSync(freshTmpAbs, oneMinAgo, oneMinAgo);

      // Seed 3 tracks (each 3000B): t1 oldest (PROTECTED!), t2 middle (unprotected), t3 newest (unprotected)
      const fT1 = 'va08_t1_p0_11111111.mp3';
      const fT2 = 'va08_t2_p0_22222222.mp3';
      const fT3 = 'va08_t3_p0_33333333.mp3';
      const t1Abs = writeMp3(tracksDir, fT1, 3000);
      const t2Abs = writeMp3(tracksDir, fT2, 3000);
      const t3Abs = writeMp3(tracksDir, fT3, 3000);

      voiceAssets.saveTrackLiner({
        track: { id: 4101, name: 'Protected Oldest', artist: 'Nebula Quartet' },
        angle: 'arrangement',
        voiceSig: sig,
        parts: [{ text: '正在播放受保护曲目。', file: fT1, ttsUrl: `/api/tts/assets/tracks/${fT1}` }],
        now: baseNow - 5000,
      });
      voiceAssets.saveTrackLiner({
        track: { id: 4102, name: 'Unprotected Mid', artist: 'Nebula Quartet' },
        angle: 'arrangement',
        voiceSig: sig,
        parts: [{ text: '第二老曲目。', file: fT2, ttsUrl: `/api/tts/assets/tracks/${fT2}` }],
        now: baseNow - 4000,
      });
      voiceAssets.saveTrackLiner({
        track: { id: 4103, name: 'Newest Track', artist: 'Studio Band' },
        angle: 'arrangement',
        voiceSig: sig,
        parts: [{ text: '最新曲目。', file: fT3, ttsUrl: `/api/tts/assets/tracks/${fT3}` }],
        now: baseNow - 1000,
      });

      // Seed 1 feature (4000B total)
      const fFeat0 = 'va08_feat_ch0_p0_11111111.mp3';
      const fFeatEnd = 'va08_feat_end_p0_22222222.mp3';
      const feat0Abs = writeMp3(featuresDir, fFeat0, 2000);
      const featEndAbs = writeMp3(featuresDir, fFeatEnd, 2000);
      voiceAssets.saveFeatureAsset({
        featureKey: 'album:4201',
        kind: 'album',
        title: 'Evict Test Album',
        artist: 'Nebula Quartet',
        voiceSig: sig,
        chapters: [
          {
            index: 0,
            tracks: [{ id: 4101, artist: 'Nebula Quartet' }],
            parts: [{ text: '特辑首章', file: fFeat0, ttsUrl: `/api/tts/assets/features/${fFeat0}` }],
          },
        ],
        closing: { parts: [{ text: '特辑收尾', file: fFeatEnd, ttsUrl: `/api/tts/assets/features/${fFeatEnd}` }] },
        now: baseNow - 6000, // even older than t2, yet Stage 3 must evict tracks BEFORE Stage 4 features!
      });

      // Protect t1 via provider returning URL format
      voiceAssets.setProtectedFilesProvider(() => [`/api/tts/assets/tracks/${fT1}`]);

      // Budget = 7500B: after expired stingers (3000B) removed, remaining = t1(3000)+t2(3000)+t3(3000)+feat(4000) = 13000B.
      // Stage 3 evicts t2(3000) -> 10000B, then t3(3000) -> 7000B <= 7500B! Feature survives because Stage 3 runs before Stage 4, and t1 survives because it is protected!
      const ev1 = voiceAssets.evictIfNeeded({ maxBytes: 7500, now: baseNow });
      assert.strictEqual(ev1.removedExpiredStingers, 2, 'both normal (>90m) and hourly (>55m) expired stingers must be removed');
      assert.strictEqual(ev1.removedOrphans, 1, 'stale orphan .mp3 must be removed');
      assert.strictEqual(ev1.removedTmp, 1, 'stale >5m .tmp must be removed');
      assert.strictEqual(fs.existsSync(expStingerAbs), false);
      assert.strictEqual(fs.existsSync(hourlyAbs), false);
      assert.strictEqual(fs.existsSync(orphanAbs), false);
      assert.strictEqual(fs.existsSync(freshOrphanAbs), true, 'fresh <5m in-flight .mp3 must NOT be removed');
      assert.strictEqual(fs.existsSync(staleTmpAbs), false);
      assert.strictEqual(fs.existsSync(freshTmpAbs), true, 'active <5m .tmp must NOT be removed');
      assert.strictEqual(ev1.removedTrackVersions, 2);
      assert.strictEqual(ev1.removedFeatures, 0, 'Stage 3 tracks must evict before Stage 4 features');
      assert.strictEqual(fs.existsSync(t1Abs), true, 'protected oldest track t1 MUST NEVER be evicted');
      assert.strictEqual(fs.existsSync(t2Abs), false);
      assert.strictEqual(fs.existsSync(t3Abs), false);
      assert.strictEqual(fs.existsSync(feat0Abs), true);
      assert.strictEqual(fs.existsSync(featEndAbs), true);

      // Now tighten budget further to 3500B -> Stage 4 evicts unprotected feature while protected t1 STILL survives!
      const ev2 = voiceAssets.evictIfNeeded({ maxBytes: 3500, now: baseNow });
      assert.strictEqual(ev2.removedFeatures, 1);
      assert.strictEqual(fs.existsSync(feat0Abs), false);
      assert.strictEqual(fs.existsSync(featEndAbs), false);
      assert.strictEqual(fs.existsSync(t1Abs), true, 'protected t1 survives Stage 4 eviction');

      voiceAssets.setProtectedFilesProvider(null);

      // 3. removeBlockedAssets purges blocked trackIds & blocked artists (including multi-artist & features)
      const fKeep = 'va08_keep_p0_44444444.mp3';
      const fBanAr = 'va08_banar_p0_55555555.mp3';
      const keepAbs = writeMp3(tracksDir, fKeep, 1500);
      const banArAbs = writeMp3(tracksDir, fBanAr, 1500);
      voiceAssets.saveTrackLiner({
        track: { id: 4200, name: 'Safe Track', artist: 'Solar Echo' },
        angle: 'arrangement',
        voiceSig: sig,
        parts: [{ text: '保留曲目。', file: fKeep, ttsUrl: `/api/tts/assets/tracks/${fKeep}` }],
      });
      voiceAssets.saveTrackLiner({
        track: { id: 4201, name: 'Collab Track', artist: 'Solar Echo / Banned Duo' },
        angle: 'arrangement',
        voiceSig: sig,
        parts: [{ text: '包含拉黑艺人。', file: fBanAr, ttsUrl: `/api/tts/assets/tracks/${fBanAr}` }],
      });
      const purged = voiceAssets.removeBlockedAssets({ trackIds: ['4101'], artists: ['Banned Duo'] });
      assert.strictEqual(purged.removedTracks, 2);
      assert.strictEqual(fs.existsSync(t1Abs), false);
      assert.strictEqual(fs.existsSync(banArAbs), false);
      assert.strictEqual(fs.existsSync(keepAbs), true, 'unblocked track must survive blocklist purge');

      // 4. getAssetStats exact shape (no hitStats) & debounced flush persistence
      const stats = voiceAssets.getAssetStats();
      assert.deepStrictEqual(
        Object.keys(stats).sort(),
        ['featureCount', 'maxBytes', 'stingerCount', 'totalBytes', 'trackCount', 'trackVersionCount']
      );
      assert.strictEqual('hitStats' in stats, false, 'getAssetStats must not include unowned hitStats');
      assert.strictEqual(stats.trackCount, 1);
      assert.strictEqual(stats.trackVersionCount, 1);
      assert.strictEqual(stats.totalBytes, 1500);

      // markTrackVersionPlayed + flushIndex persists cleanly across reload
      const key4200 = voiceAssets.makeTrackKey(sig, 4200);
      voiceAssets.markTrackVersionPlayed(key4200, 'arrangement', baseNow + 100);
      assert.strictEqual(voiceAssets.flushIndex(), true);
      voiceAssets.resetForTests({ clearEpochsToo: false });
      const reloaded = voiceAssets.getTrackLiner(4200, sig);
      assert.ok(reloaded && reloaded.playCount === 1, 'playCount must survive reload after flushIndex');

      // 5. runSingleFlight coalesces concurrent async work
      let sfRuns = 0;
      const sfWork = () =>
        voiceAssets.runSingleFlight('sf:track:4200', async () => {
          sfRuns += 1;
          await new Promise((r) => setTimeout(r, 20));
          return { ok: true, run: sfRuns };
        });
      const [a, b, c] = await Promise.all([sfWork(), sfWork(), sfWork()]);
      assert.strictEqual(sfRuns, 1, 'concurrent runSingleFlight calls must coalesce into 1 execution');
      assert.deepStrictEqual(a, b);
      assert.deepStrictEqual(b, c);
      const d = await sfWork();
      assert.strictEqual(sfRuns, 2, 'subsequent call after settlement must run again');
      assert.strictEqual(d.run, 2);
    });

    await test('VA-09 (#1): album_vinyl cache key separation & protected active audio skips cleanupTempAssetFiles / evictIfNeeded', () => {
      voiceAssets.clearAssets('all');
      const featuresDir = voiceAssets.getBucketDir('features');
      const sig = voiceAssets.buildVoiceSig(hosts.HOSTS.hean, {});

      // 1. album_vinyl accepted by saveFeatureAsset and isolated from album:<id>
      const fAlbum = 'va09_album_ch0_p0_11111111.mp3';
      const fAlbumEnd = 'va09_album_end_p0_22222222.mp3';
      const fVinyl = 'va09_vinyl_ch0_p0_33333333.mp3';
      const fVinylEnd = 'va09_vinyl_end_p0_44444444.mp3';
      writeMp3(featuresDir, fAlbum, 1600);
      writeMp3(featuresDir, fAlbumEnd, 1600);
      writeMp3(featuresDir, fVinyl, 1600);
      writeMp3(featuresDir, fVinylEnd, 1600);

      const resAlbum = voiceAssets.saveFeatureAsset({
        featureKey: 'album:5150',
        kind: 'album',
        title: '《Signal》精听',
        artist: 'Mono Trio',
        voiceSig: sig,
        chapters: [{ index: 0, tracks: [{ id: 51501 }], parts: [{ text: '普通精听。', file: fAlbum, ttsUrl: `/api/tts/assets/features/${fAlbum}` }] }],
        closing: { parts: [{ text: '普通收尾。', file: fAlbumEnd, ttsUrl: `/api/tts/assets/features/${fAlbumEnd}` }] },
        requireAudio: true,
      });
      const resVinyl = voiceAssets.saveFeatureAsset({
        featureKey: 'album_vinyl:5150',
        kind: 'album_vinyl',
        title: '《Signal》黑胶精听',
        artist: 'Mono Trio',
        voiceSig: sig,
        chapters: [{ index: 0, tracks: [{ id: 51501 }], parts: [{ text: '黑胶精听。', file: fVinyl, ttsUrl: `/api/tts/assets/features/${fVinyl}` }] }],
        closing: { parts: [{ text: '黑胶收尾。', file: fVinylEnd, ttsUrl: `/api/tts/assets/features/${fVinylEnd}` }] },
        requireAudio: true,
      });
      assert.strictEqual(resAlbum.saved, true);
      assert.strictEqual(resVinyl.saved, true);

      const gotAlbum = voiceAssets.getFeatureAsset('album:5150', sig, { requireAudio: true });
      const gotVinyl = voiceAssets.getFeatureAsset('album_vinyl:5150', sig, { requireAudio: true });
      assert.ok(gotAlbum && gotAlbum.kind === 'album' && gotAlbum.chapters[0].parts[0].text === '普通精听。');
      assert.ok(gotVinyl && gotVinyl.kind === 'album_vinyl' && gotVinyl.chapters[0].parts[0].text === '黑胶精听。');

      // 2. Protected active unindexed feature MP3 (>5m old) survives cleanupTempAssetFiles, cleanupUncommittedFiles, and evictIfNeeded 5m orphan sweep
      const fActiveTmp = 'va09_active_unindexed_55555555.mp3';
      const fDeadTmp = 'va09_dead_unindexed_66666666.mp3';
      const activeTmpAbs = writeMp3(featuresDir, fActiveTmp, 1800);
      const deadTmpAbs = writeMp3(featuresDir, fDeadTmp, 1800);
      const staleTenMin = new Date(Date.now() - 10 * 60 * 1000);
      fs.utimesSync(activeTmpAbs, staleTenMin, staleTenMin);
      fs.utimesSync(deadTmpAbs, staleTenMin, staleTenMin);

      voiceAssets.setProtectedFilesProvider(() => [`/api/tts/assets/features/${fActiveTmp}`]);
      try {
        const tempRemoved = voiceAssets.cleanupTempAssetFiles([fActiveTmp, fDeadTmp], 'features');
        assert.strictEqual(tempRemoved, 1, 'cleanupTempAssetFiles must delete only unprotected temp file');
        assert.strictEqual(fs.existsSync(activeTmpAbs), true, 'cleanupTempAssetFiles must skip protected file');
        assert.strictEqual(fs.existsSync(deadTmpAbs), false);

        // Recreate dead orphan (>5m) and run evictIfNeeded -> protected unindexed file must survive >5m orphan sweep
        const deadOrphanAbs = writeMp3(featuresDir, fDeadTmp, 1800);
        fs.utimesSync(deadOrphanAbs, staleTenMin, staleTenMin);
        const ev = voiceAssets.evictIfNeeded({ maxBytes: 500 * 1024 * 1024, now: Date.now() });
        assert.strictEqual(ev.removedOrphans, 1, 'evictIfNeeded must sweep unprotected >5m orphan');
        assert.strictEqual(fs.existsSync(deadOrphanAbs), false);
        assert.strictEqual(fs.existsSync(activeTmpAbs), true, 'evictIfNeeded 5m orphan sweep must skip protected active feature file');

        // Also verify incomplete saveFeatureAsset (cleanupUncommittedFiles / unlinkFilesNotReferenced) skips protected active file
        const fUncommitted = 'va09_uncommitted_prot_77777777.mp3';
        const fUncommittedDead = 'va09_uncommitted_dead_88888888.mp3';
        const uncommittedAbs = writeMp3(featuresDir, fUncommitted, 1600);
        const uncommittedDeadAbs = writeMp3(featuresDir, fUncommittedDead, 1600);
        voiceAssets.setProtectedFilesProvider(() => [`/api/tts/assets/features/${fUncommitted}`]);
        const rejectedIncomplete = voiceAssets.saveFeatureAsset({
          featureKey: 'album:5151',
          kind: 'album',
          title: 'Incomplete Protected',
          voiceSig: sig,
          chapters: [
            { index: 0, tracks: [{ id: 51511 }], parts: [{ text: '保护中', file: fUncommitted, ttsUrl: `/api/tts/assets/features/${fUncommitted}` }] },
            { index: 1, tracks: [{ id: 51512 }], parts: [{ text: '未保护', file: fUncommittedDead, ttsUrl: `/api/tts/assets/features/${fUncommittedDead}` }] },
          ],
          closing: null,
          complete: false,
          requireAudio: true,
        });
        assert.strictEqual(rejectedIncomplete.saved, false);
        assert.strictEqual(fs.existsSync(uncommittedAbs), true, 'cleanupUncommittedFiles must skip protected active file');
        assert.strictEqual(fs.existsSync(uncommittedDeadAbs), false, 'cleanupUncommittedFiles must still delete unprotected uncommitted file');
      } finally {
        voiceAssets.setProtectedFilesProvider(null);
      }
    });

    await test('VA-10 (#31): clearAssets(scope) invalidates matching inFlight entries so immediate re-request does not return stale task or hit stale_epoch', async () => {
      voiceAssets.clearAssets('all');
      let resolveFirst = null;
      const firstStarted = new Promise((r) => {
        // immediate sync start check
        setTimeout(r, 5);
      });
      const firstPromise = voiceAssets.runSingleFlight(
        'album_vinyl:3131:hean',
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
        { scope: 'features' }
      );
      await firstStarted;

      const epochBefore = voiceAssets.getEpoch('features');
      voiceAssets.clearAssets('features');
      assert.strictEqual(voiceAssets.getEpoch('features'), epochBefore + 1);

      let secondRuns = 0;
      const secondRes = await voiceAssets.runSingleFlight(
        'album_vinyl:3131:hean',
        async () => {
          secondRuns += 1;
          return { fresh: true, epoch: voiceAssets.getEpoch('features') };
        },
        { scope: 'features' }
      );
      assert.strictEqual(secondRuns, 1, 'Immediate post-clear request must run a fresh task instead of joining pre-clear inFlight');
      assert.strictEqual(secondRes.fresh, true);
      assert.strictEqual(secondRes.epoch, epochBefore + 1);

      // Unrelated tracks inFlight must NOT be cleared by clearAssets('features')
      let resolveTrack = null;
      const trackP1 = voiceAssets.runSingleFlight(
        'tracks:777:hean',
        () =>
          new Promise((resolve) => {
            resolveTrack = resolve;
          }),
        { scope: 'tracks' }
      );
      voiceAssets.clearAssets('features');
      let trackSecondCalls = 0;
      const trackP2 = voiceAssets.runSingleFlight(
        'tracks:777:hean',
        async () => {
          trackSecondCalls += 1;
          return { joined: false };
        },
        { scope: 'tracks' }
      );
      resolveTrack({ joined: true });
      const [t1, t2] = await Promise.all([trackP1, trackP2]);
      assert.strictEqual(trackSecondCalls, 0, 'clearAssets(features) must preserve tracks inFlight single-flight');
      assert.strictEqual(t1.joined, true);
      assert.strictEqual(t2.joined, true);

      resolveFirst({ stale: true });
      await firstPromise;
    });

    await test('VA-11: Lossless sync primitives validate files, protect mid-sync uploads from orphan GC, exclude stingers & converge deterministically', async () => {
      voiceAssets.clearAssets('all');
      const sig = voiceAssets.buildVoiceSig('hean', {});

      // 1) writeSyncedAssetFile validation
      assert.strictEqual(voiceAssets.writeSyncedAssetFile('stingers', 'ok_file.mp3', Buffer.alloc(1600, 0x33)).ok, false);
      assert.strictEqual(voiceAssets.writeSyncedAssetFile('tracks', '../escape.mp3', Buffer.alloc(1600, 0x33)).ok, false);
      assert.strictEqual(voiceAssets.writeSyncedAssetFile('tracks', 'bad.wav', Buffer.alloc(1600, 0x33)).ok, false);
      assert.strictEqual(voiceAssets.writeSyncedAssetFile('tracks', 'tiny.mp3', Buffer.alloc(200, 0x33)).ok, false);

      const syncFileName = `${sig.hash}_9101_lore_sync01.mp3`;
      const firstWrite = voiceAssets.writeSyncedAssetFile('tracks', syncFileName, Buffer.alloc(1800, 0x55));
      assert.strictEqual(firstWrite.ok, true);
      assert.strictEqual(firstWrite.existed, false);

      // Re-writing existing healthy file is idempotent
      const secondWrite = voiceAssets.writeSyncedAssetFile('tracks', syncFileName, Buffer.alloc(1800, 0x55));
      assert.strictEqual(secondWrite.ok, true);
      assert.strictEqual(secondWrite.existed, true);

      // Stage-2 orphan GC must NOT delete a freshly synced file before mergeSyncedAssets runs
      const absSynced = voiceAssets.resolveAssetAbsPath(`tracks/${syncFileName}`);
      const oldMtime = new Date(Date.now() - 10 * 60 * 1000);
      fs.utimesSync(absSynced, oldMtime, oldMtime);
      voiceAssets.evictIfNeeded({ now: Date.now() });
      assert.strictEqual(fs.existsSync(absSynced), true, 'syncProtectedFiles must protect mid-sync uploaded files from orphan GC');

      // 2) Create a local text-only version for track 9101 + an ephemeral stinger
      const trackMeta = { id: '9101', name: 'Sync Song', artist: 'Sync Artist', album: 'Sync Album' };
      voiceAssets.saveTrackLiner({
        track: trackMeta,
        voiceSig: sig,
        angle: 'lore',
        say: '这是无音频的文本占位版本，等待同步补全语音。',
        parts: [{ text: '这是无音频的文本占位版本，等待同步补全语音。', ttsUrl: '' }],
      });
      const stingerFile = writeMp3(voiceAssets.getBucketDir('stingers'), `${sig.hash}_stinger_ephemeral.mp3`, 1500, 0x22);
      voiceAssets.saveStinger({
        voiceSig: sig,
        bucketKey: 'shanghai:night:clear_night:none:21',
        say: '九点整的上海夜空很干净。',
        parts: [{ text: '九点整的上海夜空很干净。', ttsUrl: `/api/tts/assets/stingers/${path.basename(stingerFile)}` }],
      });

      const manifestBefore = voiceAssets.exportSyncManifest();
      assert.strictEqual(Object.keys(manifestBefore.tracks).length, 0, 'Text-only track must not be exported in sync manifest');
      assert.strictEqual('stingers' in manifestBefore, false, 'Ephemeral stingers must never be exported in sync manifest');

      // 3) mergeSyncedAssets hydrates text-only version & skips missing audio entries
      const trackKey = voiceAssets.makeTrackKey(sig.hash, '9101');
      const missingKey = voiceAssets.makeTrackKey(sig.hash, '9102');
      const merged = voiceAssets.mergeSyncedAssets({
        tracks: {
          [trackKey]: {
            key: trackKey,
            trackId: '9101',
            trackName: 'Sync Song',
            artist: 'Sync Artist',
            album: 'Sync Album',
            voiceSigHash: sig.hash,
            hostId: 'hean',
            language: 'zh',
            speaker: sig.speaker,
            versions: [
              {
                angle: 'lore',
                say: '这是从云端合并回来的有声版本。',
                parts: [{ text: '这是从云端合并回来的有声版本。', file: `tracks/${syncFileName}` }],
                hasAudio: true,
                playCount: 3,
                createdAt: Date.now() - 10000,
                lastUsedAt: Date.now() - 5000,
              },
            ],
          },
          [missingKey]: {
            key: missingKey,
            trackId: '9102',
            trackName: 'Missing Audio Song',
            artist: 'Ghost',
            voiceSigHash: sig.hash,
            versions: [
              {
                angle: 'lore',
                say: '缺少本地磁盘音频文件的条目必须跳过。',
                parts: [{ text: '缺少本地磁盘音频文件的条目必须跳过。', file: `tracks/${sig.hash}_9102_missing.mp3` }],
                hasAudio: true,
              },
            ],
          },
        },
      });
      assert.strictEqual(merged.ok, true);
      assert.strictEqual(merged.mergedVersions, 1);
      assert.strictEqual(merged.skippedMissingFiles, 1);

      const hydrated = voiceAssets.getTrackEntry('9101', sig);
      assert.ok(hydrated && hydrated.versions.length === 1 && hydrated.versions[0].hasAudio === true);
      assert.strictEqual(hydrated.versions[0].playCount, 3);
      assert.strictEqual(voiceAssets.getTrackEntry('9102', sig), null, 'Entry with missing audio file must not enter index');

      // 4) Strict total order on feature tie-breaking (antisymmetric, never ping-pongs)
      const featA = { factFingerprint: 'aaa', chapters: [{}, {}, {}], createdAt: 1000 };
      const featB = { factFingerprint: 'bbb', chapters: [{}, {}], createdAt: 2000 };
      assert.strictEqual(voiceAssets.isFeatureCandidateBetter(featA, featB), true, 'More chapters must win even if older');
      assert.strictEqual(voiceAssets.isFeatureCandidateBetter(featB, featA), false, 'Comparator must be strictly antisymmetric');
      const featC = { factFingerprint: 'ccc', chapters: [{}, {}], createdAt: 2000 };
      assert.strictEqual(voiceAssets.isFeatureCandidateBetter(featC, featB), true, 'Deterministic fingerprint tie-break');
      assert.strictEqual(voiceAssets.isFeatureCandidateBetter(featB, featC), false, 'Deterministic fingerprint tie-break antisymmetric');
    });

    await test('VA-12: Full HTTP bidirectional sync merges local & live peer union idempotently and blocks public listeners with 403', async () => {
      voiceAssets.clearAssets('all');
      voiceAssetsSync.resetForTests();

      const peerDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrisfm-sync-peer-'));
      const sig = voiceAssets.buildVoiceSig('hean', {});

      // Seed LOCAL with Track 7001 (angle: arrangement) + Track 7002 (angle: quick_touch)
      const localT1File = `${sig.hash}_7001_arrangement_loc1.mp3`;
      const localT2File = `${sig.hash}_7002_quick_touch_loc2.mp3`;
      writeMp3(voiceAssets.getBucketDir('tracks'), localT1File, 2048, 0x61);
      writeMp3(voiceAssets.getBucketDir('tracks'), localT2File, 2048, 0x62);
      voiceAssets.saveTrackLiner({
        track: { id: '7001', name: 'Shared Track', artist: 'Band X', album: 'Album X' },
        voiceSig: sig,
        angle: 'arrangement',
        say: '本机录制的编曲视角导语，带出电吉他和鼓点层次。',
        parts: [{ text: '本机录制的编曲视角导语，带出电吉他和鼓点层次。', ttsUrl: `/api/tts/assets/tracks/${localT1File}` }],
      });
      voiceAssets.saveTrackLiner({
        track: { id: '7002', name: 'Local Only Track', artist: 'Artist L', album: 'Album L' },
        voiceSig: sig,
        angle: 'quick_touch',
        say: '本机独有的轻触氛围导语，留给云端共享复用。',
        parts: [{ text: '本机独有的轻触氛围导语，留给云端共享复用。', ttsUrl: `/api/tts/assets/tracks/${localT2File}` }],
      });

      // Seed PEER directory directly via an ephemeral peer server helper data layout
      const peerTracksDir = path.join(peerDir, 'voice_assets', 'tracks');
      const peerFeaturesDir = path.join(peerDir, 'voice_assets', 'features');
      const peerT1AltFile = `${sig.hash}_7001_lore_peer1.mp3`;
      const peerT3File = `${sig.hash}_7003_arrangement_peer3.mp3`;
      const peerFeatCh0File = `${sig.hash}_feat77_ch0_p0.mp3`;
      const peerFeatEndFile = `${sig.hash}_feat77_chend_p0.mp3`;
      writeMp3(peerTracksDir, peerT1AltFile, 2200, 0x71);
      writeMp3(peerTracksDir, peerT3File, 2300, 0x73);
      writeMp3(peerFeaturesDir, peerFeatCh0File, 2400, 0x74);
      writeMp3(peerFeaturesDir, peerFeatEndFile, 2500, 0x75);

      const peerIndex = {
        version: 1,
        updatedAt: Date.now(),
        tracks: {
          [voiceAssets.makeTrackKey(sig.hash, '7001')]: {
            key: voiceAssets.makeTrackKey(sig.hash, '7001'),
            trackId: '7001',
            trackName: 'Shared Track',
            artist: 'Band X',
            album: 'Album X',
            isDiscovery: false,
            voiceSigHash: sig.hash,
            hostId: 'hean',
            language: 'zh',
            speaker: sig.speaker,
            createdAt: Date.now() - 20000,
            updatedAt: Date.now() - 20000,
            versions: [
              {
                angle: 'lore',
                segmentType: 'track_story',
                segmentTitle: 'Shared Track',
                say: '云端录制的创作背景故事版本，与本机视角互补。',
                parts: [{ text: '云端录制的创作背景故事版本，与本机视角互补。', file: `tracks/${peerT1AltFile}` }],
                hasAudio: true,
                totalBytes: 2200,
                playCount: 2,
                createdAt: Date.now() - 20000,
                lastUsedAt: Date.now() - 10000,
              },
            ],
          },
          [voiceAssets.makeTrackKey(sig.hash, '7003')]: {
            key: voiceAssets.makeTrackKey(sig.hash, '7003'),
            trackId: '7003',
            trackName: 'Cloud Only Track',
            artist: 'Artist C',
            album: 'Album C',
            isDiscovery: false,
            voiceSigHash: sig.hash,
            hostId: 'hean',
            language: 'zh',
            speaker: sig.speaker,
            createdAt: Date.now() - 15000,
            updatedAt: Date.now() - 15000,
            versions: [
              {
                angle: 'arrangement',
                segmentType: 'track_story',
                segmentTitle: 'Cloud Only Track',
                say: '云端独有的编曲视角导语，等待同步回本机。',
                parts: [{ text: '云端独有的编曲视角导语，等待同步回本机。', file: `tracks/${peerT3File}` }],
                hasAudio: true,
                totalBytes: 2300,
                playCount: 1,
                createdAt: Date.now() - 15000,
                lastUsedAt: Date.now() - 9000,
              },
            ],
          },
        },
        features: {
          [voiceAssets.makeFeatureIndexKey(sig.hash, 'album:77')]: {
            key: voiceAssets.makeFeatureIndexKey(sig.hash, 'album:77'),
            featureKey: 'album:77',
            kind: 'album',
            title: 'Cloud Vinyl Special',
            artist: 'Band C',
            artists: ['Band C'],
            trackIds: ['7003'],
            voiceSigHash: sig.hash,
            hostId: 'hean',
            language: 'zh',
            speaker: sig.speaker,
            factFingerprint: 'fp_cloud_77',
            complete: true,
            chapters: [
              {
                index: 0,
                title: 'Side A',
                segmentType: 'feature_intro',
                segmentTitle: 'Side A',
                say: '翻开这张黑胶特辑的第一面，听见最纯粹的模拟底噪。',
                parts: [{ text: '翻开这张黑胶特辑的第一面，听见最纯粹的模拟底噪。', file: `features/${peerFeatCh0File}` }],
                trackIds: ['7003'],
              },
            ],
            closing: {
              segmentType: 'feature_outro',
              segmentTitle: 'Side B Outro',
              say: '整张专辑到这里缓缓落针，我们回到常规频道。',
              parts: [{ text: '整张专辑到这里缓缓落针，我们回到常规频道。', file: `features/${peerFeatEndFile}` }],
            },
            totalBytes: 4900,
            playCount: 1,
            createdAt: Date.now() - 12000,
            lastUsedAt: Date.now() - 8000,
          },
        },
        stingers: {},
      };
      fs.writeFileSync(path.join(peerDir, 'voice-assets-index.json'), JSON.stringify(peerIndex, null, 2), 'utf8');

      // Find an ephemeral free TCP port
      const peerPort = await new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.once('error', reject);
        srv.listen(0, '127.0.0.1', () => {
          const { port } = srv.address();
          srv.close(() => resolve(port));
        });
      });

      const peerChild = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
        cwd: ROOT,
        env: {
          ...process.env,
          CHRISFM_DATA_DIR: peerDir,
          CHRISFM_HOST: '127.0.0.1',
          PORT: String(peerPort),
          CHRISFM_PUBLIC_MODE: '1',
          CHRISFM_ADMIN_IPS: '127.0.0.1',
          CHRISFM_DISABLE_BACKGROUND: '1',
          CHRISFM_VOICE_SYNC_ENABLED: '0',
          NODE_ENV: 'test',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const peerUrl = `http://127.0.0.1:${peerPort}`;
      try {
        // Wait for peer /api/health
        const deadline = Date.now() + 10000;
        let ready = false;
        while (Date.now() < deadline) {
          try {
            const hRes = await fetch(`${peerUrl}/api/health`);
            if (hRes.ok) {
              ready = true;
              break;
            }
          } catch {
            // retry
          }
          await new Promise((r) => setTimeout(r, 120));
        }
        assert.strictEqual(ready, true, 'Peer ChrisFM server did not become ready in time');

        // 1) Public listener isolation: forged public X-Forwarded-For must receive 403 on ALL sync routes
        const pubHeaders = { 'x-forwarded-for': '203.0.113.99' };
        const pubManifest = await fetch(`${peerUrl}/api/voice-assets/sync/manifest`, { headers: pubHeaders });
        assert.strictEqual(pubManifest.status, 403, 'Public listener must be blocked from GET /api/voice-assets/sync/manifest');
        const pubFileGet = await fetch(`${peerUrl}/api/voice-assets/sync/file/tracks/${peerT3File}`, { headers: pubHeaders });
        assert.strictEqual(pubFileGet.status, 403, 'Public listener must be blocked from GET /api/voice-assets/sync/file');
        const pubFilePut = await fetch(`${peerUrl}/api/voice-assets/sync/file/tracks/hack.mp3`, {
          method: 'PUT',
          headers: { ...pubHeaders, 'Content-Type': 'application/octet-stream' },
          body: Buffer.alloc(1500, 0x11),
        });
        assert.strictEqual(pubFilePut.status, 403, 'Public listener must be blocked from PUT /api/voice-assets/sync/file');
        const pubMerge = await fetch(`${peerUrl}/api/voice-assets/sync/merge`, {
          method: 'POST',
          headers: { ...pubHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ tracks: {}, features: {} }),
        });
        assert.strictEqual(pubMerge.status, 403, 'Public listener must be blocked from POST /api/voice-assets/sync/merge');
        const pubSync = await fetch(`${peerUrl}/api/voice-assets/sync`, {
          method: 'POST',
          headers: { ...pubHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ direction: 'both' }),
        });
        assert.strictEqual(pubSync.status, 403, 'Public listener must be blocked from POST /api/voice-assets/sync');

        // 2) First bidirectional sync: local <-> peer lossless union
        const sync1 = await voiceAssetsSync.syncWithPeer({ peerUrl, direction: 'both' });
        assert.strictEqual(sync1.ok, true, `First sync failed: ${sync1.error || 'unknown'}`);
        assert.strictEqual(sync1.pulledTracks, 1, 'Local must pull 1 new track (7003)');
        assert.strictEqual(sync1.pulledVersions, 2, 'Local must pull 2 versions (7001 story + 7003 lyrics)');
        assert.strictEqual(sync1.pulledFeatures, 1, 'Local must pull 1 feature (album:77)');
        assert.strictEqual(sync1.pulledFiles, 4, 'Local must pull 4 mp3 files');
        assert.strictEqual(sync1.pushedTracks, 1, 'Peer must receive 1 new track (7002)');
        assert.strictEqual(sync1.pushedVersions, 2, 'Peer must receive 2 versions (7001 arrangement + 7002 mood)');
        assert.strictEqual(sync1.pushedFiles, 2, 'Peer must receive 2 mp3 files');

        // Verify local has complete union: 3 tracks (4 versions total: 7001 has 2 angles) + 1 feature
        const localStats = voiceAssets.getAssetStats();
        assert.strictEqual(localStats.trackCount, 3);
        assert.strictEqual(localStats.trackVersionCount, 4);
        assert.strictEqual(localStats.featureCount, 1);
        const local7001 = voiceAssets.getTrackEntry('7001', sig);
        assert.strictEqual(local7001.versions.length, 2);
        assert.deepStrictEqual(
          local7001.versions.map((v) => v.angle).sort(),
          ['arrangement', 'lore']
        );
        assert.ok(voiceAssets.getFeatureAsset('album:77', sig), 'Pulled feature must be queryable locally');

        // Verify remote peer also has identical complete union
        const peerStatsRes = await fetch(`${peerUrl}/api/voice-assets/stats`);
        assert.strictEqual(peerStatsRes.status, 200);
        const peerStats = await peerStatsRes.json();
        assert.strictEqual(peerStats.trackCount, 3);
        assert.strictEqual(peerStats.trackVersionCount, 4);
        assert.strictEqual(peerStats.featureCount, 1);
        assert.strictEqual(peerStats.syncConfigured, false);

        // 3) Second bidirectional sync must be completely idempotent (0 files transferred, 0 mutations)
        const sync2 = await voiceAssetsSync.syncWithPeer({ peerUrl, direction: 'both' });
        assert.strictEqual(sync2.ok, true);
        assert.strictEqual(sync2.pulledFiles, 0);
        assert.strictEqual(sync2.pushedFiles, 0);
        assert.strictEqual(sync2.pulledVersions, 0);
        assert.strictEqual(sync2.pushedVersions, 0);
        assert.strictEqual(sync2.pulledFeatures, 0);
        assert.strictEqual(sync2.pushedFeatures, 0);

        // 4) Loopback self-sync detection rejects matching instanceId
        const loopRes = await voiceAssetsSync.syncWithPeer({
          peerUrl: 'http://127.0.0.1:9999',
          fetchFn: async () => ({
            ok: true,
            status: 200,
            json: async () => ({ ok: true, instanceId: voiceAssetsSync.getInstanceId(), tracks: {}, features: {} }),
          }),
        });
        assert.strictEqual(loopRes.ok, false);
        assert.ok(/回环/.test(loopRes.error), 'Self-sync must be rejected with loop error');
      } finally {
        voiceAssetsSync.resetForTests();
        if (!peerChild.killed) {
          peerChild.kill('SIGTERM');
          await new Promise((r) => {
            const t = setTimeout(() => {
              try {
                peerChild.kill('SIGKILL');
              } catch {
                // ignore
              }
              r();
            }, 2500);
            peerChild.once('exit', () => {
              clearTimeout(t);
              r();
            });
          });
        }
        fs.rmSync(peerDir, { recursive: true, force: true });
      }
    });

    await test('VA-13 (#1 & #2): recursive clause splitting, maxParts length guard, tiny <=500B TTS unlinking & all-or-nothing stripping', async () => {
      voiceAssets.clearAssets('all');
      const tracksDir = voiceAssets.getBucketDir('tracks');
      const sig = voiceAssets.buildVoiceSig('hean', {});

      // 1. Recursive splitLongClause handles multi-clause >68 CJK and >175 EN + hard-cap punctuationless strings
      const longZhClause =
        '这段凌晨两点的电台旁白，其实一直在写那条空旷的高架桥，还有副驾驶座上没有说完的话，以及收音机里偶尔闪过的静电声，和城市边缘慢慢亮起来的路灯微光，加上后排吉他箱里那张已经磨出毛边的旧磁带，最后都慢慢沉进安静的吉他分解和弦里。';
      const splitZh = tts.splitLongClause(longZhClause);
      assert.ok(splitZh.length >= 2, `Expected recursive split >= 2 parts, got ${splitZh.length}`);
      for (const piece of splitZh) {
        assert.ok(piece.length <= 68, `Recursive zh clause exceeded 68 chars (${piece.length}): ${piece}`);
      }

      const longRawNoPunct = '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥'.repeat(6); // 132 CJK chars without commas
      const splitHardCap = tts.splitLongClause(longRawNoPunct);
      assert.ok(splitHardCap.length >= 2, 'Punctuationless >95 CJK string must split under safe cap');
      for (const piece of splitHardCap) {
        assert.ok(piece.length <= tts.MAX_PART_CHARS_ZH, `Piece exceeded hard cap ${tts.MAX_PART_CHARS_ZH}: ${piece.length}`);
      }

      // 2. maxParts merge length guard refuses merging pairs into oversized >120 CJK utterances
      const sevenLongSentences = Array.from(
        { length: 7 },
        (_, i) => `第${i + 1}段关于老式合成器模拟滤波与磁带饱和度的细致观察把午夜房间里的空气质感缓缓推向更远处直到最后那颗和弦慢慢融进城市灯火里面。`
      ).join('');
      const guardedParts = tts.splitSpeechParts(sevenLongSentences, { maxParts: 5 });
      assert.ok(
        guardedParts.length > 5,
        `Expected maxParts length guard to keep >5 parts instead of oversized merge, got ${guardedParts.length}`
      );
      for (const p of guardedParts) {
        assert.ok(p.length <= 120, `Guarded part exceeded 120 chars (${p.length})`);
      }

      // 3. Tiny <=500B TTS cache file unlinked on read & rejected on write
      const prevKey = process.env.DOUBAO_API_KEY;
      const origFetch = global.fetch;
      process.env.DOUBAO_API_KEY = 'offline-va13-key';
      try {
        // Seed a corrupt <=500B mp3 at the exact deterministic hash path by first writing a valid one, then overwriting with 200B
        const validBuf = Buffer.alloc(1200, 0x41).toString('base64');
        let fetchCount = 0;
        global.fetch = async () => {
          fetchCount += 1;
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ code: 0, data: validBuf }),
          };
        };
        const firstSynth = await tts.synthesize('测试微小缓存清理功能。', 'hean', {
          targetDir: tracksDir,
          urlPrefix: '/api/tts/assets/tracks',
          fileNamePrefix: 'va13_tiny',
          skipDefaultCleanup: true,
        });
        assert.ok(firstSynth && firstSynth.file && firstSynth.bytes === 1200);
        const absFile = path.join(tracksDir, firstSynth.file);
        // Corrupt the cached file on disk to 200 bytes (<= 500)
        fs.writeFileSync(absFile, Buffer.alloc(200, 0x11));
        assert.strictEqual(fs.existsSync(absFile), true);

        // Next synthesize call must unlink the <=500B corrupt file and re-fetch!
        const reSynth = await tts.synthesize('测试微小缓存清理功能。', 'hean', {
          targetDir: tracksDir,
          urlPrefix: '/api/tts/assets/tracks',
          fileNamePrefix: 'va13_tiny',
          skipDefaultCleanup: true,
        });
        assert.strictEqual(fetchCount, 2, 'Corrupt <=500B file must be unlinked and re-synthesized');
        assert.strictEqual(reSynth.cached, false);
        assert.strictEqual(reSynth.bytes, 1200);

        // If Doubao returns <=500B audio, synthesizeParts must return ttsUrl: '' / bytes: 0 and never cache it
        const tinyBuf = Buffer.alloc(300, 0x22).toString('base64');
        global.fetch = async () => ({
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ code: 0, data: tinyBuf }),
        });
        const tinyParts = await tts.synthesizeParts(
          ['这句音频返回过小会失败。', '第二句也是过小音频。'],
          'hean',
          {
            targetDir: tracksDir,
            urlPrefix: '/api/tts/assets/tracks',
            fileNamePrefix: 'va13_fail',
            skipDefaultCleanup: true,
          }
        );
        assert.strictEqual(tinyParts.length, 2);
        for (const tp of tinyParts) {
          assert.strictEqual(tp.ttsUrl, '');
          assert.strictEqual(tp.file, '');
          assert.strictEqual(tp.bytes, 0);
        }
      } finally {
        global.fetch = origFetch;
        if (prevKey === undefined) delete process.env.DOUBAO_API_KEY;
        else process.env.DOUBAO_API_KEY = prevKey;
      }

      // 4. All-or-nothing audio stripping in tts.stripZeroOrPartialAudioParts & voiceAssets.validateAndNormalizeParts(requireAudio: false)
      const okFile = 'va13_ok_p0_12345678.mp3';
      writeMp3(tracksDir, okFile, 1600);
      const strippedByTts = tts.stripZeroOrPartialAudioParts([
        { text: '第一句有音频。', ttsUrl: `/api/tts/assets/tracks/${okFile}`, file: okFile, bytes: 1600 },
        { text: '第二句音频失败。', ttsUrl: '', file: '', bytes: 0 },
      ]);
      assert.strictEqual(strippedByTts[0].ttsUrl, '', 'Partial audio must strip ttsUrl from all parts');
      assert.strictEqual(strippedByTts[0].bytes, 0);

      const savedPartial = voiceAssets.saveTrackLiner({
        track: { id: 'va13_partial', name: 'Partial Song', artist: 'Band' },
        angle: 'arrangement',
        voiceSig: sig,
        parts: [
          { text: '第一句有音频。', file: okFile, ttsUrl: `/api/tts/assets/tracks/${okFile}` },
          { text: '第二句无音频。', file: '', ttsUrl: '' },
        ],
        requireAudio: false,
      });
      assert.strictEqual(savedPartial.saved, true);
      assert.strictEqual(savedPartial.version.hasAudio, false);
      assert.strictEqual(savedPartial.version.parts[0].ttsUrl, '', 'saveTrackLiner(requireAudio:false) must strip partial audio');
      assert.strictEqual(savedPartial.version.parts[0].file, '');
      assert.strictEqual(savedPartial.version.parts[0].bytes, 0);
      assert.ok(sig.hash);
    });

    // VA14 (#1, #2, #20): splitSpeechParts maxCombinedLen aligns with MAX_PART_CHARS_ZH/EN & synthesizeParts preserves 1:1 parts for 75-char ZH and 185-char EN
    await test('VA14 (#1, #2, #20): splitSpeechParts -> synthesizeParts preserves 1:1 parts for 75-char ZH and 185-char EN', async () => {
      const prevKey = process.env.DOUBAO_API_KEY;
      const origFetch = global.fetch;
      process.env.DOUBAO_API_KEY = 'offline-va14-key';
      const validBuf = Buffer.alloc(1200, 0x42).toString('base64');
      global.fetch = async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ code: 0, data: validBuf }),
      });
      try {
        // 75-char CJK part (2 merged clauses <=95) + 45-char 2nd part -> splitSpeechParts produces 2 parts (75c + 45c) and synthesizeParts keeps 1:1
        const c1 = '今晚月色刚刚好，微风沿着老街缓缓吹过梧桐树梢，窗边那盏暖黄台灯显得格外温暖安静。';
        const c2 = '黑胶唱盘上的旧旋律像水波在空气里慢慢铺开，让整间屋子都变得很温柔。';
        const c3 = '接下来为你播放这首陪伴过很多深夜的吉他曲，希望你在这个雨夜里能够放松下来听完整张专辑。';
        const zhParts = tts.splitSpeechParts(`${c1}${c2}${c3}`, { maxParts: 2 });
        assert.strictEqual(zhParts.length, 2, `splitSpeechParts should merge into 2 parts, got ${zhParts.length}`);
        assert.ok(zhParts[0].length >= 69 && zhParts[0].length <= tts.MAX_PART_CHARS_ZH, `Expected 69..95 ZH chars, got ${zhParts[0].length}`);
        const zhRes = await tts.synthesizeParts(zhParts, 'hean', { ttsEnabled: true });
        assert.strictEqual(zhRes.length, 2, 'synthesizeParts must keep 75-char ZH part 1:1 without re-splitting');
        assert.ok(zhRes.every((p) => Boolean(p.ttsUrl) && p.bytes > tts.MIN_TTS_AUDIO_BYTES));

        // 185-char EN part + 2nd part -> kept <=220 and synthesized 1:1
        const e1 = 'Late night rain taps gently along the studio glass while warm analog tape hiss fills air.';
        const e2 = 'It carries this dusty midnight brass arrangement slowly into focus for all tuning in now.';
        const e3 = 'Let us stay inside this quiet room while distant city harbor lights shimmer softly across the dark river outside the window.';
        const enParts = tts.splitSpeechParts(`${e1} ${e2} ${e3}`, { maxParts: 2 });
        assert.strictEqual(enParts.length, 2, `splitSpeechParts should merge into 2 EN parts, got ${enParts.length}`);
        assert.ok(enParts[0].length >= 176 && enParts[0].length <= tts.MAX_PART_CHARS_EN, `Expected 176..220 EN chars, got ${enParts[0].length}`);
        const enRes = await tts.synthesizeParts(enParts, 'tim', { ttsEnabled: true });
        assert.strictEqual(enRes.length, 2, 'synthesizeParts must keep 185-char EN part 1:1 without re-splitting');
        assert.ok(enRes.every((p) => Boolean(p.ttsUrl) && p.bytes > tts.MIN_TTS_AUDIO_BYTES));
      } finally {
        global.fetch = origFetch;
        if (prevKey === undefined) delete process.env.DOUBAO_API_KEY;
        else process.env.DOUBAO_API_KEY = prevKey;
      }
    });

    console.log(`\nAll ${passed} Slice 1 voice-assets tests passed!`);
  } finally {
    try {
      const va = require('../server/voice-assets');
      va.resetForTests();
    } catch {
      // ignore
    }
    if (prevDataDir === undefined) delete process.env.CHRISFM_DATA_DIR;
    else process.env.CHRISFM_DATA_DIR = prevDataDir;
    if (prevDoubaoKey === undefined) delete process.env.DOUBAO_API_KEY;
    else process.env.DOUBAO_API_KEY = prevDoubaoKey;
    if (prevMaxMb === undefined) delete process.env.CHRISFM_VOICE_ASSETS_MAX_MB;
    else process.env.CHRISFM_VOICE_ASSETS_MAX_MB = prevMaxMb;
    for (const id of modsToReset) delete require.cache[id];
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('\nTEST FAILED:', err);
  process.exit(1);
});
