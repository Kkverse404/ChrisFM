const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err.stack || err.message}`);
  }
}

function withIsolatedState(fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrisfm-enrich-test-'));
  const prevEnv = process.env.CHRISFM_DATA_DIR;
  process.env.CHRISFM_DATA_DIR = tmpDir;

  const statePath = require.resolve(path.join(ROOT, 'server', 'state.js'));
  const prevCached = require.cache[statePath];
  delete require.cache[statePath];

  const cleanup = () => {
    delete require.cache[statePath];
    if (prevCached) require.cache[statePath] = prevCached;
    if (prevEnv === undefined) delete process.env.CHRISFM_DATA_DIR;
    else process.env.CHRISFM_DATA_DIR = prevEnv;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  };

  try {
    const freshState = require(path.join(ROOT, 'server', 'state.js'));
    const res = fn(freshState, tmpDir);
    if (res && typeof res.then === 'function') {
      return res.finally(cleanup);
    }
    cleanup();
    return res;
  } catch (err) {
    cleanup();
    throw err;
  }
}

async function run() {
  console.log('Running ChrisFM Phase 1 enrichment & state offline test suite...\n');

  await test('node --check passes on state.js, netease.js, enrich.js, and enrich.test.js', () => {
    for (const rel of ['server/state.js', 'server/netease.js', 'server/enrich.js', 'tests/enrich.test.js']) {
      execFileSync(process.execPath, ['--check', path.join(ROOT, rel)], { stdio: 'pipe' });
    }
  });

  await test('state.js writeJsonAtomic writes cleanly with zero orphan temp files and supports new Phase 1-3 stores', () => {
    withIsolatedState((st, tmpDir) => {
      for (const key of ['trackTags', 'stations', 'enrichProgress', 'memory', 'blocklist']) {
        assert.ok(st.FILES[key], `FILES.${key} must exist`);
      }

      // Default shapes
      assert.deepStrictEqual(st.getTrackTags(), { version: 1, tracks: {} });
      assert.strictEqual(st.getStations(), null);
      assert.deepStrictEqual(st.getEnrichProgress(), {
        version: 1,
        status: 'idle',
        total: 0,
        done: 0,
        failedIds: {},
        updatedAt: 0,
      });
      assert.deepStrictEqual(st.getMemory(), { version: 1, items: [] });
      assert.deepStrictEqual(st.getBlocklist(), { version: 1, trackIds: [], artists: [] });

      // Atomic save & overwrite
      const customFile = path.join(tmpDir, 'atomic-check.json');
      st.writeJsonAtomic(customFile, { step: 1, items: ['a'] });
      st.writeJsonAtomic(customFile, { step: 2, items: ['a', 'b'] });
      assert.deepStrictEqual(JSON.parse(fs.readFileSync(customFile, 'utf8')), { step: 2, items: ['a', 'b'] });

      // Round-trip all new atomic stores
      st.saveTrackTags({ version: 1, tracks: { '101': { clusterHint: 'indie_rock', energy: 0.72 } } });
      assert.strictEqual(st.getTrackTags().tracks['101'].clusterHint, 'indie_rock');

      st.saveStations({ version: 1, stations: [{ id: 'now', freq: '88.5', name: '此刻' }] });
      assert.strictEqual(st.getStations().stations[0].id, 'now');

      st.saveEnrichProgress({ version: 1, status: 'running', total: 10, done: 5, failedIds: { '9': 1 }, updatedAt: 1234 });
      assert.strictEqual(st.getEnrichProgress().done, 5);
      assert.strictEqual(st.getEnrichProgress().failedIds['9'], 1);

      st.saveMemory({ version: 1, items: [{ id: 'm1', category: 'habit', text: '晚上安静点' }] });
      assert.strictEqual(st.getMemory().items.length, 1);

      st.saveBlocklist({ version: 1, trackIds: ['888'], artists: ['Demo'] });
      assert.deepStrictEqual(st.getBlocklist(), { version: 1, trackIds: ['888'], artists: ['Demo'] });

      // No leftover .tmp files
      const leftovers = fs.readdirSync(tmpDir).filter((f) => f.endsWith('.tmp'));
      assert.deepStrictEqual(leftovers, [], `Expected no orphan .tmp files, found: ${leftovers.join(', ')}`);
    });
  });

  await test('state.js DEFAULT_SETTINGS & normalizeSettings add 1D station/theme/font/talk fields and drop legacy moodCoord', () => {
    withIsolatedState((st) => {
      assert.strictEqual(st.DEFAULT_SETTINGS.activeStationId, 'now');
      assert.strictEqual(st.DEFAULT_SETTINGS.accentColor, 'vermilion');
      assert.strictEqual(st.DEFAULT_SETTINGS.fontFamily, 'fusion');
      assert.strictEqual(st.DEFAULT_SETTINGS.talkFrequency, 'normal');
      assert.strictEqual('moodCoord' in st.DEFAULT_SETTINGS, false, 'Legacy moodCoord must be removed from DEFAULT_SETTINGS');

      // Stale moodCoord on disk is safely ignored
      fs.writeFileSync(
        st.FILES.settings,
        JSON.stringify({
          moodCoord: { x: 0.9, y: -0.5 },
          accentColor: 'COBALT',
          fontFamily: 'maple',
          talkFrequency: 'less',
          activeStationId: 's3',
        }),
        'utf8'
      );
      const loaded = st.getSettings();
      assert.strictEqual('moodCoord' in loaded, false, 'Stale moodCoord should not be emitted');
      assert.strictEqual(loaded.activeStationId, 's3');
      assert.strictEqual(loaded.accentColor, 'cobalt');
      assert.strictEqual(loaded.fontFamily, 'maple');
      assert.strictEqual(loaded.talkFrequency, 'less');

      // Invalid enum values fall back cleanly to defaults
      const sanitized = st.normalizeSettings({
        activeStationId: '   ',
        accentColor: 'neon_green',
        fontFamily: 'comic_sans',
        talkFrequency: 'loud',
        moodCoord: { x: 1, y: 1 },
      });
      assert.strictEqual(sanitized.activeStationId, 'now');
      assert.strictEqual(sanitized.accentColor, 'vermilion');
      assert.strictEqual(sanitized.fontFamily, 'fusion');
      assert.strictEqual(sanitized.talkFrequency, 'normal');
      assert.strictEqual('moodCoord' in sanitized, false);
    });
  });

  await test('netease.js parseSongWikiSummary, getSongWikiSummary, getPlaylistTracksById, and getLyricSnippet work offline', async () => {
    const netease = require(path.join(ROOT, 'server', 'netease.js'));
    const api = require('@neteasecloudmusicapienhanced/api');

    // 1. parseSongWikiSummary parses real NetEase block structure & preserves English hyphenated genres
    const parsed = netease.parseSongWikiSummary({
      code: 200,
      data: {
        blocks: [
          {
            code: 'SONG_PLAY_ABOUT_SONG_BASIC',
            creatives: [
              {
                creativeType: 'songTag',
                uiElement: { mainTitle: { title: '曲风' } },
                resources: [
                  { uiElement: { mainTitle: { title: '摇滚-独立摇滚' } } },
                  { uiElement: { mainTitle: { title: 'Lo-Fi' } } },
                ],
              },
              {
                creativeType: 'songBizTag',
                uiElement: { mainTitle: { title: '推荐标签' } },
                resources: [
                  { uiElement: { mainTitle: { title: '深夜' } } },
                  { uiElement: { mainTitle: { title: '情绪' } } },
                ],
              },
              {
                creativeType: 'language',
                uiElement: { mainTitle: { title: '语种' }, textLinks: [{ text: '国语' }] },
                resources: [],
              },
              {
                creativeType: 'bpm',
                uiElement: { mainTitle: { title: 'BPM' }, textLinks: [{ text: '75' }] },
                resources: [],
              },
            ],
          },
          {
            code: 'SONG_PLAY_ABOUT_SIMILAR_SONG',
            creatives: [
              {
                resources: [
                  {
                    resourceType: 'SONG',
                    resourceId: '5001',
                    uiElement: { mainTitle: { title: '烂泥' }, subTitles: [{ title: '草东没有派对' }] },
                  },
                  {
                    resourceType: 'SONG',
                    resourceId: '5002',
                    uiElement: { mainTitle: { title: '大风吹' }, subTitles: [{ title: '草东没有派对' }] },
                  },
                ],
              },
            ],
          },
        ],
      },
    });
    assert.deepStrictEqual(parsed.genres, ['摇滚', '独立摇滚', 'Lo-Fi']);
    assert.strictEqual(parsed.bpm, 75);
    assert.deepStrictEqual(parsed.tags, ['深夜', '情绪']);
    assert.strictEqual(parsed.language, '国语');
    assert.strictEqual(parsed.similarSongs.length, 2);
    assert.deepStrictEqual(parsed.similarSongs[0], { id: 5001, name: '烂泥', artist: '草东没有派对' });

    // 2. Mock api methods for getSongWikiSummary, getPlaylistTracksById, getLyricSnippet
    const origWiki = api.song_wiki_summary;
    const origPlAll = api.playlist_track_all;
    const origLyric = api.lyric;

    try {
      // Graceful empty object on failure
      api.song_wiki_summary = async () => {
        throw new Error('network down');
      };
      const emptyWiki = await netease.getSongWikiSummary(12345);
      assert.deepStrictEqual(emptyWiki, { genres: [], bpm: null, tags: [], language: '', similarSongs: [] });

      // Rate-limit throws only when throwOnRateLimit: true
      api.song_wiki_summary = async () => ({ body: { code: 429 } });
      assert.deepStrictEqual(await netease.getSongWikiSummary(12345), {
        genres: [],
        bpm: null,
        tags: [],
        language: '',
        similarSongs: [],
      });
      await assert.rejects(
        () => netease.getSongWikiSummary(12345, { throwOnRateLimit: true }),
        (err) => Boolean(err && err.isRateLimit)
      );

      // getPlaylistTracksById pagination + dedup + normalizeSong
      const pageOffsets = [];
      api.playlist_track_all = async ({ limit, offset }) => {
        pageOffsets.push({ limit, offset });
        const songs = [];
        const totalAvail = 530;
        for (let i = offset; i < Math.min(offset + limit, totalAvail); i++) {
          songs.push({
            id: 9000 + i,
            name: `Track ${i}`,
            ar: [{ id: 100 + (i % 5), name: `Artist ${i % 5}` }],
            al: { id: 200, name: 'Album', picUrl: 'http://img.test/a.jpg' },
            dt: 210000,
            pop: 80,
          });
        }
        return { body: { songs } };
      };
      const fetched = await netease.getPlaylistTracksById(777, { maxTracks: 520 });
      assert.strictEqual(fetched.length, 520);
      assert.strictEqual(pageOffsets.length, 2, 'Should paginate in 2 calls for 520 tracks');
      assert.strictEqual(fetched[0].cover, 'https://img.test/a.jpg');
      assert.deepStrictEqual(fetched[0].artistIds, [100]);

      // getLyricSnippet strips timestamps and credit headers cleanly
      api.lyric = async ({ id }) => {
        if (String(id) === '999001') {
          return {
            body: {
              lrc: {
                lyric: [
                  '[00:00.00]作词：张三',
                  '[00:01.20]作曲：李四',
                  '[00:05.50]制作人：王五',
                  '[00:12.00]夜风吹过寂静的街头',
                  '[00:18.40]远处的霓虹在雨里闪烁',
                  '[00:25.00]我们把心事留在凌晨三点',
                ].join('\n'),
              },
            },
          };
        }
        return { body: { nolyric: true } };
      };
      const snippet = await netease.getLyricSnippet(999001, 40);
      assert.ok(!snippet.includes('作词') && !snippet.includes('制作人'), `Credits must be stripped: ${snippet}`);
      assert.ok(!snippet.includes('[00:'), `Timestamps must be stripped: ${snippet}`);
      assert.ok(snippet.includes('夜风吹过寂静的街头'), `Plain lyrics must remain: ${snippet}`);
      assert.ok(snippet.length <= 40, `Snippet must honor maxChars: ${snippet.length}`);

      const instSnippet = await netease.getLyricSnippet(999002, 120);
      assert.strictEqual(instSnippet, '');
    } finally {
      api.song_wiki_summary = origWiki;
      api.playlist_track_all = origPlAll;
      api.lyric = origLyric;
    }
  });

  await test('Tier 1 classifyTrackRule handles clear genres directly and flags blank/conflicting/niche tracks for Tier 2', () => {
    const enrich = require(path.join(ROOT, 'server', 'enrich.js'));

    // 1. Clear indie rock track -> direct wiki output
    const r1 = enrich.classifyTrackRule(
      { id: 1, name: '山海', artist: '乐队A', pop: 85 },
      { genres: ['摇滚', '独立摇滚'], bpm: 132, tags: ['现场', '热血'], language: '国语', similarSongs: [{ id: 2, name: 'X', artist: '乐队B' }] },
      '一支来自台北的独立摇滚乐队。'
    );
    assert.strictEqual(r1.clear, true);
    assert.strictEqual(r1.tag.taggedBy, 'wiki');
    assert.strictEqual(r1.tag.clusterHint, 'indie_rock');
    assert.strictEqual(r1.tag.language, 'zh');
    assert.deepStrictEqual(r1.tag.simiArtists, ['乐队B']);
    assert.ok(r1.tag.energy >= 0.65 && r1.tag.energy <= 0.95, `Unexpected energy ${r1.tag.energy}`);

    // 2. Compound genres resolve accurately without false conflict
    const rJazzRap = enrich.classifyTrackRule(
      { id: 2, name: 'Jazz Beat', artist: 'MC', pop: 70 },
      { genres: ['嘻哈说唱', '爵士说唱'], bpm: 92, tags: ['放松'], language: '英语', similarSongs: [] }
    );
    assert.strictEqual(rJazzRap.clear, true);
    assert.strictEqual(rJazzRap.tag.clusterHint, 'hiphop_rap');

    const rAmbElec = enrich.classifyTrackRule(
      { id: 3, name: 'Drift', artist: 'Synth', pop: 60 },
      { genres: ['电子', '氛围'], bpm: 70, tags: ['助眠', '安静'], language: '纯音乐', similarSongs: [] }
    );
    assert.strictEqual(rAmbElec.clear, true);
    assert.strictEqual(rAmbElec.tag.clusterHint, 'ambient_classical');
    assert.strictEqual(rAmbElec.tag.language, 'inst');
    assert.ok(rAmbElec.tag.energy < 0.35, `Expected low energy for ambient, got ${rAmbElec.tag.energy}`);

    // 3. Blank wiki genres -> needs Tier 2
    const rBlank = enrich.classifyTrackRule(
      { id: 4, name: 'Unknown Gem', artist: 'Niche Band', pop: 25 },
      { genres: [], bpm: null, tags: [], language: '', similarSongs: [] }
    );
    assert.strictEqual(rBlank.clear, false);
    assert.strictEqual(rBlank.reason, 'missing_wiki_genres');

    // 4. Conflicting multi-genres -> needs Tier 2
    const rConflict = enrich.classifyTrackRule(
      { id: 5, name: 'Crossover', artist: 'Duo', pop: 70 },
      { genres: ['民谣', '重金属'], bpm: 120, tags: ['深夜'], language: '英语', similarSongs: [] }
    );
    assert.strictEqual(rConflict.clear, false);
    assert.strictEqual(rConflict.reason, 'conflicting_genres');

    // 5. Niche indie band with vague catch-all genre -> needs Tier 2
    const rNiche = enrich.classifyTrackRule(
      { id: 6, name: '迷雾', artist: '冷门乐队', pop: 18 },
      { genres: ['另类/独立'], bpm: 98, tags: ['夜晚'], language: '国语', similarSongs: [] }
    );
    assert.strictEqual(rNiche.clear, false);
    assert.strictEqual(rNiche.reason, 'niche_indie_loose');
  });

  await test('Tier 2 reviewAmbiguousBatch processes strictly in batches of 35 and falls back gracefully on errors', async () => {
    const enrich = require(path.join(ROOT, 'server', 'enrich.js'));
    assert.strictEqual(enrich.LLM_BATCH_SIZE, 35);

    const items = Array.from({ length: 72 }, (_, i) => ({
      track: { id: 2000 + i, name: `Niche ${i}`, artist: `Indie ${i}`, pop: 20 },
      wiki: { genres: [], bpm: null, tags: [], language: '国语', similarSongs: [] },
      artistBrief: '地下独立乐队',
      lyricHint: '在雨夜里奔跑',
    }));

    const batchSizesSeen = [];
    const res = await enrich.reviewAmbiguousBatch(items, {
      callModel: async (_prompt, meta) => {
        batchSizesSeen.push(meta.items.length);
        // Fail batch #2 intentionally to test partial fallback resilience
        if (meta.batchIndex === 1) {
          throw new Error('simulated transient model error');
        }
        const out = {};
        for (const it of meta.items) {
          out[it.idStr] = {
            genres: ['独立摇滚', '后摇'],
            sceneTags: ['深夜', '情绪'],
            language: 'zh',
            energy: 0.74,
            clusterHint: 'indie_rock',
          };
        }
        return JSON.stringify({ tracks: out });
      },
    });

    assert.deepStrictEqual(batchSizesSeen, [35, 35, 2], 'Must chunk strictly in batches of 35');
    assert.strictEqual(res.llmCalls, 3);
    assert.strictEqual(res.reviewedCount, 37);
    assert.strictEqual(res.fallbackCount, 35);
    assert.strictEqual(res.errors.length, 1);
    assert.strictEqual(res.results['2000'].taggedBy, 'llm');
    assert.strictEqual(res.results['2000'].clusterHint, 'indie_rock');
    assert.strictEqual(res.results['2000'].energy, 0.74);
    assert.strictEqual(res.results['2000'].lyricHint, '在雨夜里奔跑');
    assert.strictEqual(res.results['2035'].taggedBy, 'review_failed');
    assert.strictEqual(res.results['2035'].reviewRetryable, true);
    assert.strictEqual(res.retryableIds.length, 35);
  });

  await test('startBackgroundEnrichment: liked-only default excludes non-liked tracks (preserving existing tags), clear Tier 1 skips artist_desc, and lyrics sample only when wiki+bio blank', async () => {
    const enrich = require(path.join(ROOT, 'server', 'enrich.js'));

    await withIsolatedState(async (st) => {
      const playlists = [
        { id: 1, name: '我喜欢的音乐', isLiked: true, isUserCreated: true },
        { id: 2, name: '收藏歌单', isLiked: false, isUserCreated: false },
      ];
      // Pre-populate a non-liked track tag to verify liked-only never deletes existing data
      st.saveTrackTags({
        version: 1,
        tracks: {
          '501': { genres: ['电子'], energy: 0.7, clusterHint: 'electronic_groove', taggedBy: 'wiki', updatedAt: 1 },
        },
      });
      // Put non-liked first in songs array to verify liked-only excludes it
      const songs = [
        { id: 501, name: 'Collected Track', artist: 'Artist A', artistIds: [10], pop: 80, fromPlaylists: ['收藏歌单'] },
        { id: 502, name: 'Unenriched Collected Track', artist: 'Artist Z', artistIds: [88], pop: 80, fromPlaylists: ['收藏歌单'] },
        { id: 101, name: 'Liked Clear 1', artist: 'Artist A', artistIds: [10], pop: 90, fromPlaylists: ['我喜欢的音乐'] },
        { id: 102, name: 'Liked Clear 2', artist: 'Artist A', artistIds: [10], pop: 85, fromPlaylists: ['我喜欢的音乐'] },
        { id: 103, name: 'Liked Clear 3', artist: 'Artist B', artistIds: [20], pop: 88, fromPlaylists: ['我喜欢的音乐'] },
      ];
      st.setPlaylists(playlists);
      st.setSongs(songs);

      const wikiOrder = [];
      const artistDescCalls = [];
      const lyricCalls = [];
      let inFlight = 0;
      let maxInFlight = 0;
      const sseEvents = [];

      const mockNetease = {
        getSongWikiSummary: async (id) => {
          inFlight++;
          maxInFlight = Math.max(maxInFlight, inFlight);
          wikiOrder.push(Number(id));
          await Promise.resolve();
          inFlight--;
          return {
            genres: ['流行', '华语流行'],
            bpm: 78,
            tags: ['治愈', '放松'],
            language: '国语',
            similarSongs: [{ id: 999, name: 'Simi', artist: 'Other Singer' }],
          };
        },
        getArtistDesc: async (artistId) => {
          inFlight++;
          maxInFlight = Math.max(maxInFlight, inFlight);
          artistDescCalls.push(String(artistId));
          await Promise.resolve();
          inFlight--;
          return { briefDesc: `Artist ${artistId} brief description.` };
        },
        getLyricSnippet: async (id) => {
          lyricCalls.push(Number(id));
          return 'should not be called';
        },
      };

      const summary = await enrich.startBackgroundEnrichment({
        stateApi: st,
        neteaseApi: mockNetease,
        concurrency: 1,
        delayRangeMs: [0, 0],
        sleepFn: async () => {},
        emitEvent: (type, payload) => sseEvents.push({ type, payload }),
        callModel: async () => {
          throw new Error('Tier 1 clear tracks must invoke 0 LLM calls');
        },
      });

      assert.strictEqual(summary.status, 'done');
      assert.strictEqual(summary.total, 3, 'Liked-only default must scope total strictly to the 3 liked tracks');
      assert.strictEqual(summary.tier1Count, 3);
      assert.strictEqual(summary.tier2Count, 0);
      assert.strictEqual(summary.llmCalls, 0);
      assert.strictEqual(maxInFlight, 1, 'Explicit concurrency: 1 must be respected');
      assert.deepStrictEqual(wikiOrder, [101, 102, 103], 'Non-liked tracks 501/502 must NOT be queued');
      assert.deepStrictEqual(artistDescCalls, [], 'Clear Tier-1 tracks must skip artist_desc completely');
      assert.deepStrictEqual(lyricCalls, [], 'Lyrics must NOT be fetched when wiki is clear');
      assert.ok(st.getTrackTags().tracks['501'], 'Existing non-liked track tag must be preserved, never deleted');
      assert.ok(sseEvents.some((e) => e.type === 'enrichment-progress' && e.payload.status === 'done'));

      // Now verify ambiguous tracks DO fetch artist_desc (deduped by artistId) and sample lyrics ONLY when wiki+bio blank
      const songs2 = [
        ...songs,
        { id: 104, name: 'Blank Wiki With Bio', artist: 'Artist A', artistIds: [10], pop: 20, fromPlaylists: ['我喜欢的音乐'] },
        { id: 105, name: 'Blank Wiki And Blank Bio', artist: 'Ghost Artist', artistIds: [99], pop: 10, fromPlaylists: ['我喜欢的音乐'] },
        { id: 106, name: 'Blank Wiki Same Artist A', artist: 'Artist A', artistIds: [10], pop: 20, fromPlaylists: ['我喜欢的音乐'] },
      ];
      st.setSongs(songs2);

      let llmBatchSeen = null;
      const summary2 = await enrich.startBackgroundEnrichment({
        stateApi: st,
        neteaseApi: {
          getSongWikiSummary: async () => ({ genres: [], bpm: null, tags: [], language: '', similarSongs: [] }),
          getArtistDesc: async (aid) => {
            artistDescCalls.push(String(aid));
            return String(aid) === '10' ? { briefDesc: 'Artist 10 indie bio' } : { briefDesc: '' };
          },
          getLyricSnippet: async (id) => {
            lyricCalls.push(Number(id));
            return '深夜独自走在雨后的街角';
          },
        },
        concurrency: 1,
        delayRangeMs: [0, 0],
        sleepFn: async () => {},
        emitEvent: () => {},
        callModel: async (_prompt, meta) => {
          llmBatchSeen = meta.items.map((x) => x.idStr);
          return JSON.stringify({
            tracks: {
              '104': { genres: ['独立民谣'], sceneTags: ['安静'], language: 'zh', energy: 0.31, clusterHint: 'folk_acoustic' },
              '105': { genres: ['后摇'], sceneTags: ['深夜'], language: 'zh', energy: 0.66, clusterHint: 'indie_rock' },
              '106': { genres: ['独立民谣'], sceneTags: ['安静'], language: 'zh', energy: 0.35, clusterHint: 'folk_acoustic' },
            },
          });
        },
      });

      assert.strictEqual(summary2.tier2Count, 3);
      assert.strictEqual(summary2.llmCalls, 1);
      assert.deepStrictEqual(llmBatchSeen, ['104', '105', '106']);
      // artistId 10 fetched ONCE across 104 & 106; artistId 99 fetched once for 105
      assert.deepStrictEqual(artistDescCalls, ['10', '99']);
      // Lyric snippet fetched ONLY for 105 (blank wiki + blank bio), NOT 104/106 (artist 10 has bio)
      assert.deepStrictEqual(lyricCalls, [105]);
      const saved = st.getTrackTags().tracks;
      assert.strictEqual(saved['105'].lyricHint, '深夜独自走在雨后的街角');
      assert.strictEqual(saved['104'].lyricHint, '');
      assert.strictEqual(saved['105'].taggedBy, 'llm');
    });
  });

  await test('startBackgroundEnrichment: artist_desc 405 circuit breaker prevents retry storms, skips permanently failed tracks, and never reports stale running status', async () => {
    const enrich = require(path.join(ROOT, 'server', 'enrich.js'));

    await withIsolatedState(async (st) => {
      const playlists = [{ id: 1, name: '我喜欢的音乐', isLiked: true, isUserCreated: true }];
      const songs = [
        { id: 7001, name: 'Ambig A1', artist: 'Band X', artistIds: [801], pop: 20, fromPlaylists: ['我喜欢的音乐'] },
        { id: 7002, name: 'Ambig A2', artist: 'Band X', artistIds: [801], pop: 20, fromPlaylists: ['我喜欢的音乐'] },
        { id: 7003, name: 'Ambig B1', artist: 'Band Y', artistIds: [802], pop: 20, fromPlaylists: ['我喜欢的音乐'] },
        { id: 7004, name: 'Ambig C1', artist: 'Band Z', artistIds: [803], pop: 20, fromPlaylists: ['我喜欢的音乐'] },
      ];
      st.setPlaylists(playlists);
      st.setSongs(songs);

      let fakeNow = 1_700_000_000_000;
      let artistDescCalls = 0;
      const sleepReasons = [];

      const summary = await enrich.startBackgroundEnrichment({
        stateApi: st,
        concurrency: 1,
        delayRangeMs: [0, 0],
        nowFn: () => fakeNow,
        sleepFn: async (_ms, reason) => {
          sleepReasons.push(reason);
        },
        emitEvent: () => {},
        neteaseApi: {
          getSongWikiSummary: async () => ({ genres: [], bpm: null, tags: [], language: '', similarSongs: [] }),
          getArtistDesc: async () => {
            artistDescCalls++;
            const err = new Error('操作频繁，请稍候再试');
            err.status = 405;
            err.isRateLimit = true;
            throw err;
          },
          getLyricSnippet: async () => '',
        },
        callModel: async (_p, meta) => {
          const out = {};
          for (const it of meta.items) {
            out[it.idStr] = { genres: ['独立摇滚'], sceneTags: ['深夜'], language: 'zh', energy: 0.6, clusterHint: 'indie_rock' };
          }
          return JSON.stringify({ tracks: out });
        },
      });

      assert.strictEqual(summary.status, 'done');
      assert.strictEqual(summary.done, 4);
      // First 405 immediately trips 60s cooldown with 0 retries -> ONLY 1 artist_desc call total (not 4x4=16!)
      assert.strictEqual(artistDescCalls, 1, `Circuit breaker must stop 405 retry storm (got ${artistDescCalls} calls)`);
      assert.strictEqual(sleepReasons.includes('backoff'), false, 'Optional artist_desc 405 must NOT burn exponential backoff sleeps');

      // Stale status: 'running' on disk when no activeJob is running must report running: false, status: 'idle'
      st.saveEnrichProgress({ version: 1, status: 'running', total: 10, done: 2, failedIds: {}, updatedAt: fakeNow });
      st.setSongs([
        ...songs,
        { id: 7099, name: 'Still Pending', artist: 'Band W', artistIds: [804], pop: 80, fromPlaylists: ['我喜欢的音乐'] },
      ]);
      const staleSnap = enrich.getEnrichStatus(st);
      assert.strictEqual(staleSnap.running, false);
      assert.strictEqual(staleSnap.status, 'idle');
    });
  });

  await test('startBackgroundEnrichment: jitter, exponential backoff capped at 8s, checkpoint every 15, resume & incremental-only', async () => {
    const enrich = require(path.join(ROOT, 'server', 'enrich.js'));

    await withIsolatedState(async (st, tmpDir) => {
      const playlists = [{ id: 1, name: '我喜欢的音乐', isLiked: true, isUserCreated: true }];
      const songs = Array.from({ length: 32 }, (_, i) => ({
        id: 3000 + i,
        name: `Song ${i}`,
        artist: `Artist ${i % 8}`,
        artistIds: [500 + (i % 8)],
        pop: 85,
        fromPlaylists: ['我喜欢的音乐'],
      }));
      st.setPlaylists(playlists);
      st.setSongs(songs);

      // Part A: Verify jitter bounds (220-350ms) & exponential backoff up to 8s cap
      const sleepLog = [];
      let failAttemptsLeft = 5; // Force 5 consecutive rate limits to test 1s, 2s, 4s, 8s, 8s cap
      let checkpointsWritten = 0;
      let stoppedAfterFirstCheckpoint = false;

      const origSaveTrackTags = st.saveTrackTags.bind(st);
      const trackedState = {
        ...st,
        saveTrackTags: (data) => {
          checkpointsWritten++;
          return origSaveTrackTags(data);
        },
      };

      const wikiFetchedRun1 = [];
      const artistFetchedRun1 = [];

      const run1 = await enrich.startBackgroundEnrichment({
        stateApi: trackedState,
        concurrency: 1,
        delayRangeMs: [220, 350],
        neteaseApi: {
          getSongWikiSummary: async (id) => {
            if (Number(id) === 3000 && failAttemptsLeft > 0) {
              failAttemptsLeft--;
              const err = new Error('HTTP 429 rate limit');
              err.isRateLimit = true;
              throw err;
            }
            wikiFetchedRun1.push(Number(id));
            return { genres: ['摇滚', '独立摇滚'], bpm: 128, tags: ['现场'], language: '国语', similarSongs: [] };
          },
          getArtistDesc: async (aid) => {
            artistFetchedRun1.push(String(aid));
            return { briefDesc: `Bio for ${aid}` };
          },
          getLyricSnippet: async () => '',
        },
        maxRetries: 5,
        checkpointEvery: 15,
        sleepFn: async (ms, reason) => {
          sleepLog.push({ ms, reason });
        },
        emitEvent: () => {},
        onProgress: (snap) => {
          // Stop right after the 15-track checkpoint is written
          if (snap.done >= 15 && !stoppedAfterFirstCheckpoint) {
            stoppedAfterFirstCheckpoint = true;
            enrich.stopBackgroundEnrichment();
          }
        },
      });

      assert.strictEqual(run1.status, 'stopped');
      assert.strictEqual(run1.done, 15, 'Should stop cleanly right at the 15-track checkpoint');
      assert.ok(checkpointsWritten >= 1, 'Must write atomic checkpoint at 15 tracks');

      // Check jitter bounds (220..350ms) and exponential backoff sequence capped at 8000ms
      const jitters = sleepLog.filter((s) => s.reason === 'jitter').map((s) => s.ms);
      const backoffs = sleepLog.filter((s) => s.reason === 'backoff').map((s) => s.ms);
      assert.ok(jitters.length >= 10, 'Expected jitter delays between network calls');
      for (const j of jitters) {
        assert.ok(j >= 220 && j <= 350, `Jitter ${j}ms outside [220, 350]ms`);
      }
      assert.deepStrictEqual(backoffs, [1000, 2000, 4000, 8000, 8000], 'Exponential backoff must cap at 8000ms');

      // Verify zero orphan temp files on disk
      const tmpLeftovers = fs.readdirSync(tmpDir).filter((f) => f.endsWith('.tmp'));
      assert.deepStrictEqual(tmpLeftovers, []);

      // Part B: Resume from checkpoint -> skips first 15 tracks
      const wikiFetchedRun2 = [];
      const artistFetchedRun2 = [];
      const run2 = await enrich.startBackgroundEnrichment({
        stateApi: st,
        concurrency: 3,
        neteaseApi: {
          getSongWikiSummary: async (id) => {
            wikiFetchedRun2.push(Number(id));
            return { genres: ['摇滚', '独立摇滚'], bpm: 128, tags: ['现场'], language: '国语', similarSongs: [] };
          },
          getArtistDesc: async (aid) => {
            artistFetchedRun2.push(String(aid));
            return { briefDesc: `Bio for ${aid}` };
          },
          getLyricSnippet: async () => '',
        },
        delayRangeMs: [0, 0],
        sleepFn: async () => {},
        emitEvent: () => {},
      });

      assert.strictEqual(run2.status, 'done');
      assert.strictEqual(run2.done, 32);
      assert.strictEqual(wikiFetchedRun2.length, 17, 'Resume must process ONLY the remaining 17 tracks');
      for (const id of wikiFetchedRun1) {
        assert.strictEqual(wikiFetchedRun2.includes(id), false, `Track ${id} must not be re-fetched after checkpoint`);
      }
      // Clear Tier-1 tracks skipped artist_desc completely in both runs!
      assert.deepStrictEqual(artistFetchedRun1, []);
      assert.deepStrictEqual(artistFetchedRun2, []);

      // Part C: Incremental-only run when no new songs -> 0 calls; when 3 new songs added -> ONLY 3 calls
      let run3WikiCalls = 0;
      const run3 = await enrich.startBackgroundEnrichment({
        stateApi: st,
        neteaseApi: {
          getSongWikiSummary: async () => {
            run3WikiCalls++;
            return { genres: ['爵士'], bpm: 90, tags: ['深夜'], language: '英语', similarSongs: [] };
          },
          getArtistDesc: async () => ({ briefDesc: '' }),
          getLyricSnippet: async () => '',
        },
        delayRangeMs: [0, 0],
        sleepFn: async () => {},
        emitEvent: () => {},
      });
      assert.strictEqual(run3.status, 'done');
      assert.strictEqual(run3WikiCalls, 0, 'No-op incremental run must make 0 network calls');

      const addedSongs = [
        ...songs,
        { id: 4001, name: 'New 1', artist: 'Artist 0', artistIds: [500], pop: 80, fromPlaylists: ['我喜欢的音乐'] },
        { id: 4002, name: 'New 2', artist: 'Fresh Band', artistIds: [901], pop: 75, fromPlaylists: ['我喜欢的音乐'] },
        { id: 4003, name: 'New 3', artist: 'Fresh Band', artistIds: [901], pop: 70, fromPlaylists: ['我喜欢的音乐'] },
      ];
      st.setSongs(addedSongs);

      const incWikiIds = [];
      const incArtistIds = [];
      const run4 = await enrich.startBackgroundEnrichment({
        stateApi: st,
        concurrency: 1,
        neteaseApi: {
          getSongWikiSummary: async (id) => {
            incWikiIds.push(Number(id));
            return { genres: ['爵士'], bpm: 92, tags: ['放松'], language: '英语', similarSongs: [] };
          },
          getArtistDesc: async (aid) => {
            incArtistIds.push(String(aid));
            return { briefDesc: 'New jazz outfit' };
          },
          getLyricSnippet: async () => '',
        },
        delayRangeMs: [0, 0],
        sleepFn: async () => {},
        emitEvent: () => {},
      });

      assert.strictEqual(run4.status, 'done');
      assert.strictEqual(run4.total, 35);
      assert.strictEqual(run4.done, 35);
      assert.deepStrictEqual(incWikiIds, [4001, 4002, 4003], 'Incremental run must ONLY fetch newly added songs');
      assert.deepStrictEqual(incArtistIds, [], 'Clear Tier-1 incremental tracks skip artist_desc');

      const statusSnap = enrich.getEnrichStatus(st);
      assert.strictEqual(statusSnap.status, 'done');
      assert.strictEqual(statusSnap.done, 35);
      assert.strictEqual(statusSnap.percent, 100);
    });
  });

  await test('startBackgroundEnrichment: backfills missing artistIds via getSongDetail for artistBrief & retries failed LLM batches', async () => {
    const enrich = require(path.join(ROOT, 'server', 'enrich.js'));

    await withIsolatedState(async (st) => {
      st.setPlaylists([{ id: 1, name: '我喜欢的音乐', isLiked: true, isUserCreated: true }]);
      // Songs intentionally lack artistIds!
      st.setSongs([
        { id: 8001, name: 'Mystery Indie', artist: 'Hidden Band', pop: 30, fromPlaylists: ['我喜欢的音乐'] },
      ]);

      let detailCalls = 0;
      let artistDescCalls = 0;
      let llmAttempt = 0;

      const neteaseMock = {
        getSongDetail: async (ids) => {
          detailCalls += 1;
          return ids.map((id) => ({ id, artistIds: [777], albumId: 888 }));
        },
        getSongWikiSummary: async () => ({ genres: [], bpm: null, tags: [], language: '英语', similarSongs: [] }),
        getArtistDesc: async (aid) => {
          artistDescCalls += 1;
          return { briefDesc: `Artist #${aid} shoegaze dream band.` };
        },
        getLyricSnippet: async () => '',
      };

      // Run 1: LLM batch fails -> marks review_failed (retryable), NOT permanently done!
      const run1 = await enrich.startBackgroundEnrichment({
        stateApi: st,
        neteaseApi: neteaseMock,
        delayRangeMs: [0, 0],
        sleepFn: async () => {},
        emitEvent: () => {},
        callModel: async () => {
          llmAttempt += 1;
          throw new Error('transient LLM outage');
        },
      });
      assert.strictEqual(detailCalls, 1, 'Missing artistIds must be backfilled via getSongDetail');
      assert.strictEqual(artistDescCalls, 1, 'Backfilled artistIds must activate artistBrief fetch');
      assert.strictEqual(st.getTrackTags().tracks['8001'].taggedBy, 'review_failed');
      assert.strictEqual(st.getTrackTags().tracks['8001'].artistBrief, 'Artist #777 shoegaze dream band.');
      assert.strictEqual(run1.done, 0, 'Failed LLM batch must not count as finalized done');

      // Run 2: automatically retries the review_failed track and succeeds with tolerant JSON!
      const run2 = await enrich.startBackgroundEnrichment({
        stateApi: st,
        neteaseApi: neteaseMock,
        delayRangeMs: [0, 0],
        sleepFn: async () => {},
        emitEvent: () => {},
        callModel: async () => {
          llmAttempt += 1;
          return '{"tracks":{"8001":{"genres":["自赏",],"sceneTags":["深夜"],"language":"en","energy":0.42,"clusterHint":"rnb_chill",}}}';
        },
      });
      assert.strictEqual(llmAttempt, 2, 'Next enrichment run must automatically retry review_failed track');
      assert.strictEqual(st.getTrackTags().tracks['8001'].taggedBy, 'llm');
      assert.strictEqual(run2.done, 1);
    });
  });

  await test('startBackgroundEnrichment (#32): stopBackgroundEnrichment aborts ambiguous LLM flush & cancels scheduled rerunTimer', async () => {
    const enrich = require(path.join(ROOT, 'server', 'enrich.js'));

    await withIsolatedState(async (st) => {
      st.setPlaylists([{ id: 1, name: '我喜欢的音乐', isLiked: true, isUserCreated: true }]);
      st.setSongs(
        Array.from({ length: 4 }, (_, i) => ({
          id: 9001 + i,
          name: `Ambig Stop ${i + 1}`,
          artist: `StopBand ${i + 1}`,
          artistIds: [901 + i],
          pop: 30,
          fromPlaylists: ['我喜欢的音乐'],
        }))
      );

      let llmCalls = 0;
      let runCount = 0;

      // 1) Request stopBackgroundEnrichment right after first track finishes wiki fetch -> remaining ambiguous tracks & flushAmbiguousSlice must bail out cleanly
      const summary = await enrich.startBackgroundEnrichment({
        stateApi: st,
        concurrency: 1,
        delayRangeMs: [0, 0],
        sleepFn: async () => {},
        emitEvent: () => {},
        neteaseApi: {
          getSongWikiSummary: async (id) => {
            if (Number(id) === 9002) {
              enrich.stopBackgroundEnrichment();
            }
            return { genres: [], bpm: null, tags: [], language: '', similarSongs: [] };
          },
          getArtistDesc: async () => ({ briefDesc: '' }),
          getLyricSnippet: async () => '',
        },
        callModel: async (_p, meta) => {
          llmCalls += 1;
          const out = {};
          for (const it of meta.items) {
            out[it.idStr] = { genres: ['独立'], sceneTags: ['夜'], language: 'zh', energy: 0.5, clusterHint: 'indie' };
          }
          return JSON.stringify({ tracks: out });
        },
      });
      assert.strictEqual(summary.status, 'stopped', 'Enrichment must stop when stopRequested is set');
      assert.strictEqual(llmCalls, 0, 'Queued ambiguous tracks must NOT trigger flushAmbiguousSlice LLM call after stopRequested');

      // 2) stopBackgroundEnrichment cancels pending rerunTimer scheduled via overlapping startBackgroundEnrichment
      st.setSongs([
        { id: 9051, name: 'Rerun Track', artist: 'Rerun Band', artistIds: [951], pop: 50, fromPlaylists: ['我喜欢的音乐'] },
      ]);
      let resolveWikiGate = null;
      const wikiGate = new Promise((r) => {
        resolveWikiGate = r;
      });
      const pFirst = enrich.startBackgroundEnrichment({
        stateApi: st,
        concurrency: 1,
        delayRangeMs: [0, 0],
        sleepFn: async () => {},
        emitEvent: () => {},
        neteaseApi: {
          getSongWikiSummary: async () => {
            runCount += 1;
            if (runCount === 1) await wikiGate;
            return { genres: ['Indie Pop'], bpm: 120, tags: [], language: '英语', similarSongs: [] };
          },
          getArtistDesc: async () => ({ briefDesc: '' }),
          getLyricSnippet: async () => '',
        },
      });
      await new Promise((r) => setTimeout(r, 15));
      // Trigger overlapping request to set job.rerunRequested = true
      const pSecond = enrich.startBackgroundEnrichment({
        stateApi: st,
        concurrency: 1,
        delayRangeMs: [0, 0],
        sleepFn: async () => {},
        emitEvent: () => {},
        neteaseApi: {
          getSongWikiSummary: async () => {
            runCount += 1;
            return { genres: ['Indie Pop'], bpm: 120, tags: [], language: '英语', similarSongs: [] };
          },
          getArtistDesc: async () => ({ briefDesc: '' }),
          getLyricSnippet: async () => '',
        },
      });
      assert.strictEqual(pSecond, pFirst, 'Overlapping call must share in-flight promise and schedule rerun');
      resolveWikiGate();
      await pFirst;
      // Stop right away while 50ms rerunTimer is armed -> rerunTimer must be cancelled!
      const stopRes = enrich.stopBackgroundEnrichment();
      assert.strictEqual(stopRes.stopped, true, 'stopBackgroundEnrichment must report stopped: true when clearing rerunTimer');
      await new Promise((r) => setTimeout(r, 90));
      assert.strictEqual(runCount, 1, 'Cancelled rerunTimer must NOT launch a second background enrichment run');
    });
  });

  console.log(`\nResults: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
