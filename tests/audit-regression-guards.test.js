/**
 * Regression guards for the 34 real-user audit fixes (Batches 1-4):
 *   - A1: Theme/scene/genre vs artist feature routing & hotline single-song protection
 *   - A2: Spam artist / spam track rejection & zero-score artist fallback ban
 *   - A3: Neutral evening slot (傍晚时分) & short-term live listener scene awareness
 *   - A4: Stinger alternation (no v1,v1), evergreen guards, protected clearAssets, TTS split & feature Track 0 isolation
 *   - A5: Quiet mode enforcement, incomplete/wrong-lang plan rejection & weather city-key matching
 *   - A6: Personal station tier ordering, queue-tail artist cooldown, 1个半小时/ban/station_tune router, Trad/Simp memory & reachable tail segue
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');

async function run() {
  let passed = 0;
  async function test(name, fn) {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  }

  console.log('Running 34-item real-user audit regression guard suite (A1-A6)...');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrisfm-audit-guards-'));
  const prevDataDir = process.env.CHRISFM_DATA_DIR;
  const prevBgEnv = process.env.CHRISFM_DISABLE_BACKGROUND;
  const modsToReset = [
    'server/state.js',
    'server/router.js',
    'server/artist-bio.js',
    'server/schedule.js',
    'server/tts.js',
    'server/voice-assets.js',
    'server/radio-engine.js',
    'server/brain.js',
    'server/feature-service.js',
    'server/plan-service.js',
    'server/candidates.js',
    'server/rotation.js',
    'server/memory.js',
    'server/broadcast.js',
  ].map((rel) => require.resolve(path.join(ROOT, rel)));

  try {
    process.env.CHRISFM_DATA_DIR = tmpDir;
    process.env.CHRISFM_DISABLE_BACKGROUND = '1';
    for (const id of modsToReset) delete require.cache[id];

    const state = require('../server/state');
    const router = require('../server/router');
    const artistBio = require('../server/artist-bio');
    const schedule = require('../server/schedule');
    const tts = require('../server/tts');
    const voiceAssets = require('../server/voice-assets');
    const radioEngine = require('../server/radio-engine');
    const brain = require('../server/brain');
    const featureService = require('../server/feature-service');
    const planService = require('../server/plan-service');
    const candidates = require('../server/candidates');
    const rotation = require('../server/rotation');
    const memory = require('../server/memory');
    const broadcast = require('../server/broadcast');
    const hosts = require('../server/hosts');
    const director = require('../public/playback-director');

    await test('A1: theme/scene/genre feature requests route to theme_set while real artists stay artist; single-song hotline not hijacked', () => {
      const rClub = router.route('我现在和朋友一起喝酒 给我来一期夜店hiphop加欧美的特辑');
      assert.strictEqual(rClub.action, 'feature');
      assert.strictEqual(rClub.kind, 'theme_set', 'club hiphop + western drinking special MUST route to theme_set');

      const r90s = router.route('来一期90年代港乐特辑');
      assert.strictEqual(r90s.action, 'feature');
      assert.strictEqual(r90s.kind, 'theme_set');

      const rJazz = router.route('做一期深夜微醺爵士专题');
      assert.strictEqual(rJazz.action, 'feature');
      assert.strictEqual(rJazz.kind, 'theme_set');

      // Real artists/bands (including names containing genre/word substrings like Punk or Shadow) stay artist
      const rDaft = router.route('来一期 Daft Punk 特辑');
      assert.strictEqual(rDaft.action, 'feature');
      assert.strictEqual(rDaft.kind, 'artist');
      assert.strictEqual(rDaft.query, 'Daft Punk');

      const rBandTag = router.route('来一期 Pink Floyd 乐队特辑');
      assert.strictEqual(rBandTag.action, 'feature');
      assert.strictEqual(rBandTag.kind, 'artist');

      // Public hotline detector also respects theme_set exclusion & single-song protection
      assert.strictEqual(
        broadcast.detectBandOrFeatureRequest('我现在和朋友一起喝酒 给我来一期夜店hiphop加欧美的特辑', []),
        null
      );
      const localSongs = Array.from({ length: 5 }, (_, i) => ({
        id: 700 + i,
        name: i === 0 ? 'Blue Sky' : `Song ${i}`,
        artist: 'Lunar Band',
      }));
      assert.strictEqual(
        broadcast.detectBandOrFeatureRequest('点一首 Lunar Band 的《Blue Sky》', localSongs),
        null,
        'explicit single-song request must not be hijacked into multi-song band feature'
      );
    });

    await test('A2: spam compilation artists & DJ fitness tracks are rejected while legit DJ artists pass; zero-score search never picks results[0]', async () => {
      for (const spamArtist of ['夜店之王', '夜店女王', '欧美佬', 'EA7 欧美时尚', '巴黎爵士夜店', '欧美情歌王']) {
        assert.strictEqual(artistBio.isNoisyArtistName(spamArtist), true, `must reject spam artist: ${spamArtist}`);
      }
      for (const legitArtist of ['DJ Shadow', 'DJ Premier', 'DJ Okawari', 'Nujabes', 'Radiohead']) {
        assert.strictEqual(artistBio.isNoisyArtistName(legitArtist), false, `must allow legit artist: ${legitArtist}`);
      }
      for (const spamTrack of [
        '劲爆的士高 DJ舞曲',
        'EA7硬曲DJ 车载低音炮',
        '夜舞 越南鼓神曲',
        '马拉松跑频有氧运动 180步频',
      ]) {
        assert.strictEqual(artistBio.isSpamTrackTitle(spamTrack), true, `must reject spam track: ${spamTrack}`);
      }
      assert.strictEqual(artistBio.isSpamTrackTitle('Midnight Groove', 'Late Sessions', 'DJ Shadow'), false);

      // Zero-score artist search must NOT silently fall back to results[0]
      const res = await featureService.startFeature(
        { kind: 'artist', query: '完全虚构的非匹配查询词XYZ' },
        {
          netease: {
            searchArtists: async () => [
              { id: 9991, name: '毫不相干甲' },
              { id: 9992, name: '夜店之王' },
            ],
          },
          runBackground: false,
        }
      );
      assert.strictEqual(res.notFound, true, 'zero-score artist search must return notFound instead of results[0]');
    });

    await test('A3: neutral evening slot (傍晚时分) + live listener scene recorded and bypasses conflicting driving stingers', async () => {
      const evSlot = schedule.getSlotById('evening');
      assert.strictEqual(evSlot.title, '傍晚时分');
      assert.strictEqual(evSlot.titleEn, 'Evening Unwind');
      assert.strictEqual(/夜驾|车流|方向盘/.test(evSlot.defaultVibe), false);

      radioEngine.resetShortTermState();
      radioEngine.recordUserScene('我现在和朋友一起喝酒');
      const stCtx = radioEngine.getShortTermContext(null, state.getSettings());
      assert.ok(stCtx.activeUserScene && stCtx.activeUserScene.text.includes('喝酒'));

      const { contextText } = brain.buildSharedContext({
        host: hosts.HOSTS.hean,
        settings: state.getSettings(),
        shortTermContext: stCtx,
      });
      assert.ok(contextText.includes('听众当下实时场景') && contextText.includes('喝酒'));

      // Seed a polluted driving stinger in bucket and verify getOrCreateStinger bypasses it for a drinking scene
      voiceAssets.clearAssets('all');
      const sig = voiceAssets.buildVoiceSig(hosts.HOSTS.hean, {});
      const timeCtx = { slotId: 'evening', slot: '傍晚时分', slotEn: 'Evening Unwind', hour: 19, timeStr: '19:00', dayOfWeek: '周三', dayOfWeekEn: 'Wednesday' };
      const bKey = voiceAssets.buildStingerBucketKey({
        voiceSig: sig,
        contextKind: 'opening',
        slotId: 'evening',
        hour: 19,
        city: '上海',
        radioName: 'ChrisFM',
        weatherBucket: 'none',
      });
      const stingerDir = voiceAssets.getBucketDir('stingers');
      const pollutedFile = 'audit_polluted_v0_11111111.mp3';
      fs.writeFileSync(path.join(stingerDir, pollutedFile), Buffer.alloc(1200, 0x33));
      voiceAssets.saveStinger({
        bucketKey: bKey,
        contextKind: 'opening',
        slotId: 'evening',
        weatherBucket: 'none',
        voiceSig: sig,
        text: '把车窗关好，陪你在周三夜里慢开夜驾。',
        file: pollutedFile,
        ttsUrl: `/api/tts/assets/stingers/${pollutedFile}`,
        bytes: 1200,
        requireAudio: true,
      });

      let llmCalled = 0;
      const stinger = await radioEngine.getOrCreateStinger({
        contextKind: 'opening',
        host: hosts.HOSTS.hean,
        time: timeCtx,
        settings: { city: '上海', radioName: 'ChrisFM', ttsEnabled: false },
        callModel: async () => {
          llmCalled += 1;
          return JSON.stringify({
            segmentTitle: '微醺晚风',
            text: '周三晚上七点，和朋友碰杯的时光正好，我是何安。',
          });
        },
      });
      assert.strictEqual(llmCalled, 1, 'conflicting cached driving stinger must be bypassed when user is drinking with friends');
      assert.ok(stinger && !/夜驾|车窗/.test(stinger.text));
      radioEngine.resetShortTermState();
    });

    await test('A4: stinger rotation avoids back-to-back repeats, evergreen guards refine FP/FN, protected clearAssets & TTS split', () => {
      voiceAssets.clearAssets('all');
      const sig = voiceAssets.buildVoiceSig(hosts.HOSTS.hean, {});
      const stDir = voiceAssets.getBucketDir('stingers');
      const f0 = 'rot_v0_11111111.mp3';
      const f1 = 'rot_v1_22222222.mp3';
      fs.writeFileSync(path.join(stDir, f0), Buffer.alloc(1400, 0x41));
      fs.writeFileSync(path.join(stDir, f1), Buffer.alloc(1400, 0x42));
      const bKey = voiceAssets.buildStingerBucketKey({
        voiceSig: sig,
        contextKind: 'transition',
        slotId: 'evening',
        hour: 20,
        city: '上海',
        radioName: 'ChrisFM',
        weatherBucket: 'clear_night',
      });
      voiceAssets.saveStinger({
        bucketKey: bKey,
        contextKind: 'transition',
        slotId: 'evening',
        weatherBucket: 'clear_night',
        voiceSig: sig,
        text: '变体零。',
        file: f0,
        ttsUrl: `/api/tts/assets/stingers/${f0}`,
        bytes: 1400,
        now: 1000,
      });
      voiceAssets.markStingerPlayed(bKey, `stingers/${f0}`, 1100);
      voiceAssets.markStingerPlayed(bKey, `stingers/${f0}`, 1200);

      voiceAssets.saveStinger({
        bucketKey: bKey,
        contextKind: 'transition',
        slotId: 'evening',
        weatherBucket: 'clear_night',
        voiceSig: sig,
        text: '变体一。',
        file: f1,
        ttsUrl: `/api/tts/assets/stingers/${f1}`,
        bytes: 1400,
        now: 1300,
      });
      // First pick after saving brand new v1 picks v1 (playCount=0)
      const p1 = voiceAssets.getStinger(bKey, { now: 1350 });
      assert.strictEqual(p1.file, `stingers/${f1}`);
      voiceAssets.markStingerPlayed(bKey, p1.file, 1400);
      // Next pick MUST alternate back to v0 (lastUsedAt 1200 < 1400), NOT repeat v1 back-to-back!
      const p2 = voiceAssets.getStinger(bKey, { now: 1450 });
      assert.strictEqual(p2.file, `stingers/${f0}`, 'must alternate back to v0 instead of repeating v1');

      // Evergreen FP/FN refinements
      assert.strictEqual(voiceAssets.validateEvergreenText('这首老歌放在今天听依然耐人寻味。').ok, true);
      assert.strictEqual(voiceAssets.validateEvergreenText('前面那段吉他编曲非常克制。').ok, true);
      assert.strictEqual(voiceAssets.validateEvergreenText('合成器铺开像晚霞般的暖色调。').ok, true);
      assert.strictEqual(voiceAssets.validateEvergreenText('把车窗关好，在回家路上慢慢听。').ok, false);

      // clearAssets respects protectedFilesProvider
      voiceAssets.setProtectedFilesProvider(() => [`/api/tts/assets/stingers/${f0}`]);
      voiceAssets.clearAssets('stingers');
      assert.strictEqual(fs.existsSync(path.join(stDir, f0)), true, 'protected active audio file must survive clearAssets');
      assert.strictEqual(fs.existsSync(path.join(stDir, f1)), false, 'unprotected file must be deleted by clearAssets');
      voiceAssets.setProtectedFilesProvider(null);

      // TTS splitSpeechParts keeps acronyms, feat., and quoted titles intact
      const parts = tts.splitSpeechParts('Listen to R.E.M. feat. B.B. King on 《What\'s Going On?》 tonight. Second sentence here.');
      assert.ok(parts.some((p) => p.includes('R.E.M.') && p.includes('feat.') && p.includes('B.B. King') && p.includes("《What's Going On?》")), `Unexpected split: ${JSON.stringify(parts)}`);

      // Feature Track 0 isolation in prepareBridgesForQueue
      const prep = radioEngine.prepareBridgesForQueue({
        tracks: [
          { id: 101, name: 'Daily Song', artist: 'A' },
          { id: 202, name: 'Feature Opener', artist: 'B', featureId: 'feat_artist_1' },
        ],
        settings: { talkFrequency: 'normal', ttsEnabled: false },
      });
      assert.deepStrictEqual(prep.pending, [], 'daily->feature Track 0 seam must never queue daily track liner generation');
    });

    await test('A5: quiet mode silences cold_open/retune; incomplete/wrong-lang plan rejected; weather cache matches normalized city', async () => {
      const silentOpen = await radioEngine.composeOpeningBroadcast({
        track: { id: 301, name: 'Test', artist: 'Artist' },
        settings: { talkFrequency: 'silent', djLanguage: 'zh' },
      });
      assert.strictEqual(silentOpen.segmentType, 'silence');
      assert.deepStrictEqual(silentOpen.parts, []);

      const today = planService.localDateStr ? planService.localDateStr() : brain.getTimeContext().dateStr;
      const incompletePlan = {
        version: 2,
        date: today,
        djLanguage: 'zh',
        slots: schedule.SLOT_DEFS.map((d, i) => ({ id: d.id, status: i === 3 ? 'pending' : 'ready' })),
      };
      assert.strictEqual(planService.isPlanValidForToday(incompletePlan, today, { djLanguage: 'zh' }), false);

      const readyZhPlan = {
        version: 2,
        date: today,
        djLanguage: 'zh',
        slots: schedule.SLOT_DEFS.map((d) => ({ id: d.id, status: 'ready' })),
      };
      assert.strictEqual(planService.isPlanValidForToday(readyZhPlan, today, { djLanguage: 'zh' }), true);
      assert.strictEqual(planService.isPlanValidForToday(readyZhPlan, today, { djLanguage: 'en' }), false);

      // Weather cache normalized city fallback ("上海市" vs "上海" without lat/lon)
      radioEngine.setCachedWeather(
        { city: '上海市', lat: 31.23, lon: 121.47, skycon: 'CLOUDY', skyconLabel: '多云' },
        { city: '上海市', lat: 31.23, lon: 121.47 }
      );
      const hit = radioEngine.getCachedWeather({ city: '上海', lat: null, lon: null });
      assert.ok(hit && hit.skycon === 'CLOUDY', 'getCachedWeather must match normalized city when settings lacks lat/lon');
    });

    await test('A6: personal station keeps bound ahead of rest, queue-tail artist cooldown, 1个半小时/ban/station_tune, Trad/Simp & reachable tail segue', () => {
      // Personal station tier ordering
      const songs = Array.from({ length: 80 }, (_, i) => ({
        id: i + 1,
        name: `Track ${i + 1}`,
        artist: `Artist ${i + 1}`,
        isLiked: true,
        fromPlaylists: ['我喜欢的音乐'],
      }));
      const boundIds = songs.slice(0, 18).map((s) => s.id);
      const boundSet = new Set(boundIds);
      const stObj = { id: 's1', freq: '91.4', name: '静谧', kind: 'personal', energy: 0.25, trackIds: boundIds, genres: [], topArtists: [] };
      const ctx = rotation.buildRotationContext({
        plays: [],
        queueIds: [79],
        queueTracks: [{ id: 80, artist: 'Tail Artist' }],
        librarySize: songs.length,
      });
      assert.strictEqual(ctx.hardArtists.has('tail artist'), true, 'queue tail artist must enter hardArtists');
      assert.strictEqual(ctx.queueIdSet.has('79') && ctx.queueIdSet.has('80'), true, 'queueIdSet must hold queued IDs');

      const cand = candidates.buildCandidateSet({
        songs,
        activeStationId: 's1',
        station: stObj,
        rotationCtx: ctx,
        discoveryMode: 'library_only',
        limits: { library: 40 },
      });
      // Every bound track must appear strictly BEFORE any rest track
      let seenNonBound = false;
      for (const e of cand.library) {
        if (!boundSet.has(e.track.id)) seenNonBound = true;
        else assert.strictEqual(seenNonBound, false, 'bound tracks must stay ahead of rest tracks');
      }

      // Router: 1个半小时, trailing particle stripping, current artist pronoun, station_tune
      const t90 = router.extractCompositeActions('1个半小时后自动暂停');
      assert.deepStrictEqual(t90.actions[0], { type: 'set_sleep_timer', mode: 'duration', minutes: 90 });

      const banParticle = router.extractCompositeActions('以后别放Coldplay的歌了', { currentTrack: { id: 1, name: 'X', artist: 'Y' } });
      assert.strictEqual(banParticle.actions[0].type, 'ban_artist');
      assert.strictEqual(banParticle.actions[0].artist, 'Coldplay');

      const banPronoun = router.extractCompositeActions('以后别再放他们的歌了', { currentTrack: { id: 1, name: 'X', artist: 'Target Band' } });
      assert.strictEqual(banPronoun.actions[0].type, 'ban_artist');
      assert.strictEqual(banPronoun.actions[0].artist, 'Target Band');

      const stTune = router.route('切回此刻', { stations: [{ id: 'now', freq: '88.5', name: '此刻' }] });
      assert.strictEqual(stTune.action, 'station_tune');
      assert.strictEqual(stTune.stationId, 'now');

      // Memory cross-category bedtime conflict + Trad/Simp artist blocklist
      assert.strictEqual(
        memory.isConflictingMemory(
          { category: 'schedule', text: '平时一般12点睡' },
          { category: 'habit', text: '最近改为两点才睡' }
        ),
        true
      );
      assert.strictEqual(memory.normalizeArtistName('張懸'), memory.normalizeArtistName('张悬'));
      assert.strictEqual(
        memory.isTrackBlocked({ id: 1, artist: 'Luna Trio' }, { trackIds: [], artists: ['Luna Trio / Kenji'] }),
        true,
        'multi-artist collab ban must match component artists'
      );

      // Reachable tail segue window in playbackDirector
      const tailPlan1 = director.planSegue({ style: 'tail', speechSec: 8, prevRemainingSec: 9.8 });
      assert.strictEqual(tailPlan1.style, 'tail');
      assert.ok(9.8 <= tailPlan1.trigger.atRemainingSec, `tail segue must be triggerable at remaining=9.8 (atRemainingSec=${tailPlan1.trigger.atRemainingSec})`);
    });

    console.log(`\nAll ${passed} real-user audit regression guard tests passed!`);
  } finally {
    if (prevDataDir === undefined) delete process.env.CHRISFM_DATA_DIR;
    else process.env.CHRISFM_DATA_DIR = prevDataDir;
    if (prevBgEnv === undefined) delete process.env.CHRISFM_DISABLE_BACKGROUND;
    else process.env.CHRISFM_DISABLE_BACKGROUND = prevBgEnv;
    for (const id of modsToReset) delete require.cache[id];
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('\n[FAIL]', err);
  process.exit(1);
});
