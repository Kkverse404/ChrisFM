/**
 * Mechanical regression guards for ChrisFM visual, audio, lyrics & mood-quad contracts:
 *   - OPT-01: Mobile @media (max-width: 580px) scoping vs. Electron 540px desktop `.vol-wrap`
 *   - OPT-05: Removed legacy DOM controls (#quickConsoleBtn, .statusbar, etc.) & DOM/script integrity
 *   - OPT-10: Single write site for `onAirStatus.textContent` & client hygiene
 *   - OPT-18: WeatherFxEngine.normalizeKind never maps cloudy/阴 to rain
 *   - OPT-22: server/state.js persistence for `exitOnClose` & `closeToTrayTipShown`
 *   - Contract parity: Electron IPC channels, chrisDesktop API, and ChrisAudioGraph fallback API
 *   - ASCII-01 / ASCII-02: Unified ASCII typewriter, voice meter, and obsidian/blueprint hygiene
 *   - LYRICS-01: netease.parseLrc chronological parsing, multi-timestamp, credit filtering & instrumental fallback
 *   - MOOD-QUAD-01: distill.deriveMoodQuadsFromLibrary dynamic 4-corner derivation & zero hardcoded personal artists
 *   - OBSIDIAN-01: Dark-only Obsidian cleanup, Maple Mono CN, #fullWeatherCanvas/#heroLyricsList, Electron #0e0e0e bg
 *   - MINI-LAYOUT-01: Scoped mobile .keybank-b, non-collapsing #miniTrackWrap/#miniCover & Mini track display sync
 *   - OBSIDIAN-POLISH-01: Uniform BOX_DIGITS 4/7 baseline, weather canvas behind .chassis-content & restrained .mood-quad.active
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

/**
 * Extracts all `@media ... { ... }` blocks whose header matches `headerRegex`,
 * returning the inner CSS body of each block with balanced brace matching.
 */
function extractMediaBlocks(css, headerRegex) {
  const clean = stripCssComments(css);
  const blocks = [];
  const rx = /@media\s*([^{]+)\{/g;
  let match;
  while ((match = rx.exec(clean))) {
    const header = match[1].trim();
    if (!headerRegex.test(header)) continue;
    let depth = 1;
    let i = rx.lastIndex;
    while (i < clean.length && depth > 0) {
      const ch = clean[i];
      if (ch === '{') depth++;
      else if (ch === '}') depth--;
      i++;
    }
    assert.strictEqual(depth, 0, `Unbalanced braces inside @media ${header}`);
    blocks.push({
      header,
      body: clean.slice(rx.lastIndex, i - 1),
    });
    rx.lastIndex = i;
  }
  return blocks;
}

/**
 * Parses top-level `selector { declarations }` rules inside a CSS block body.
 */
function parseCssRules(blockBody) {
  const rules = [];
  let i = 0;
  while (i < blockBody.length) {
    while (i < blockBody.length && /\s/.test(blockBody[i])) i++;
    if (i >= blockBody.length) break;
    const braceOpen = blockBody.indexOf('{', i);
    if (braceOpen === -1) break;
    const selectorText = blockBody.slice(i, braceOpen).trim();
    let depth = 1;
    let j = braceOpen + 1;
    while (j < blockBody.length && depth > 0) {
      if (blockBody[j] === '{') depth++;
      else if (blockBody[j] === '}') depth--;
      j++;
    }
    const declarations = blockBody.slice(braceOpen + 1, j - 1).trim();
    const selectors = selectorText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    rules.push({ selectors, declarations });
    i = j;
  }
  return rules;
}

async function runEgmGuards() {
  let passed = 0;
  async function test(name, fn) {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  }

  console.log('\n=== ChrisFM Round 3 EGM Regression Guards ===');

  const styleCss = fs.readFileSync(path.join(ROOT, 'public/style.css'), 'utf8');
  const indexHtml = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
  const asciiTypeJs = fs.readFileSync(path.join(ROOT, 'public/ascii-type.js'), 'utf8');
  const audioGraphJs = fs.readFileSync(path.join(ROOT, 'public/audio-graph.js'), 'utf8');
  const hardwareWidgetsJs = fs.readFileSync(path.join(ROOT, 'public/hardware-widgets.js'), 'utf8');
  const weatherFxJs = fs.readFileSync(path.join(ROOT, 'public/weather-fx.js'), 'utf8');
  const preloadJs = fs.readFileSync(path.join(ROOT, 'electron/preload.js'), 'utf8');
  const mainJs = fs.readFileSync(path.join(ROOT, 'electron/main.js'), 'utf8');

  // OPT-01: Mobile media query scoping so Electron 540px desktop never hides .vol-wrap
  await test('OPT-01: @media (max-width: 580px) scopes mobile rules with body:not(.is-desktop) & protects .vol-wrap', () => {
    const cleanCss = stripCssComments(styleCss);
    const openCount = (cleanCss.match(/\{/g) || []).length;
    const closeCount = (cleanCss.match(/\}/g) || []).length;
    assert.strictEqual(openCount, closeCount, 'public/style.css braces must be balanced');

    const blocks = extractMediaBlocks(styleCss, /max-width\s*:\s*580px/);
    assert.ok(blocks.length >= 1, 'Expected at least one @media (max-width: 580px) block');

    let sawScopedVolHide = false;
    for (const block of blocks) {
      const rules = parseCssRules(block.body);
      assert.ok(rules.length > 0, `@media (${block.header}) should contain rules`);

      for (const rule of rules) {
        const hidesVolWrap =
          /display\s*:\s*none/i.test(rule.declarations) &&
          rule.selectors.some((s) => /\.vol-wrap\b/.test(s));

        for (const sel of rule.selectors) {
          const isMobileScoped = sel.startsWith('body:not(.is-desktop)');
          const isDesktopScoped = sel.startsWith('body.is-desktop');
          assert.ok(
            isMobileScoped || isDesktopScoped,
            `Unscoped selector inside @media (${block.header}): "${sel}"`
          );
          if (hidesVolWrap && /\.vol-wrap\b/.test(sel)) {
            assert.ok(
              isMobileScoped && !isDesktopScoped,
              `Rule hiding .vol-wrap at <=580px must only apply to body:not(.is-desktop), got: "${sel}"`
            );
            sawScopedVolHide = true;
          }
        }
      }
    }

    assert.ok(
      sawScopedVolHide,
      'Expected mobile-only body:not(.is-desktop) .vol-wrap { display: none } rule inside @media (max-width: 580px)'
    );
  });

  // OPT-05: Removed legacy controls & HTML/JS DOM ID integrity + script load order
  await test('OPT-05: #quickConsoleBtn & removed chrome absent, all app.js $() IDs exist, script order valid', () => {
    assert.ok(!/id\s*=\s*["']quickConsoleBtn["']/.test(indexHtml), '#quickConsoleBtn must not exist in public/index.html');
    assert.ok(!/quickConsoleBtn/.test(appJs), 'quickConsoleBtn must not be referenced in public/app.js');

    const removedIds = ['stopBtn', 'queueToggleBtn', 'favToggleBtn', 'activeHostBadge', 'coverMatrixDot'];
    for (const id of removedIds) {
      assert.ok(!new RegExp(`id\\s*=\\s*["']${id}["']`).test(indexHtml), `Legacy #${id} must not exist in public/index.html`);
    }
    assert.ok(!/class\s*=\s*["'][^"']*\bstatusbar\b/.test(indexHtml), 'Legacy .statusbar must not exist in public/index.html');

    const htmlIds = new Set([...indexHtml.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
    const jsIds = [...new Set([...appJs.matchAll(/\$\(['"]([^'"]+)['"]\)/g)].map((m) => m[1]))];
    const missingIds = jsIds.filter((id) => !htmlIds.has(id));
    assert.deepStrictEqual(missingIds, [], `app.js references missing HTML IDs: ${missingIds.join(', ')}`);

    const scripts = [...indexHtml.matchAll(/<script\s+[^>]*src="([^"]+)"/g)].map((m) => m[1]);
    const idxAudio = scripts.indexOf('/audio-graph.js');
    const idxWeather = scripts.indexOf('/weather-fx.js');
    const idxHw = scripts.indexOf('/hardware-widgets.js');
    const idxApp = scripts.indexOf('/app.js');
    assert.ok(idxAudio !== -1 && idxAudio < idxApp, '/audio-graph.js must load before /app.js');
    assert.ok(idxWeather !== -1 && idxWeather < idxApp, '/weather-fx.js must load before /app.js');
    assert.ok(idxHw !== -1 && idxHw < idxApp, '/hardware-widgets.js must load before /app.js');
  });

  // OPT-10: Single write site for onAirStatus.textContent & zero alert/console.log hygiene
  await test('OPT-10: onAirStatus.textContent has strictly 1 write site & client files have zero alert/console.log', () => {
    const writes = [];
    const lines = appJs.split(/\r?\n/);
    lines.forEach((line, idx) => {
      if (/onAirStatus[^;\n]*\.textContent\s*=/.test(line)) {
        writes.push({ line: idx + 1, text: line.trim() });
      }
    });
    assert.strictEqual(
      writes.length,
      1,
      `Expected strictly 1 onAirStatus.textContent write site in public/app.js, found ${writes.length}: ${JSON.stringify(writes)}`
    );

    assert.ok(!/\balert\s*\(/.test(appJs), 'public/app.js must not use blocking alert()');

    const clientFiles = [
      ['public/app.js', appJs],
      ['public/ascii-type.js', asciiTypeJs],
      ['public/audio-graph.js', audioGraphJs],
      ['public/hardware-widgets.js', hardwareWidgetsJs],
      ['public/weather-fx.js', weatherFxJs],
    ];
    for (const [name, src] of clientFiles) {
      assert.ok(!/\bconsole\.log\s*\(/.test(src), `Stray console.log() found in ${name}`);
    }
  });

  // OPT-18: WeatherFxEngine.normalizeKind maps cloudy/阴 safely (never rain)
  await test('OPT-18: WeatherFxEngine.normalizeKind maps 阴 / CLOUDY / 多云 to cloudy (never rain)', () => {
    const WeatherFxEngine = require(path.join(ROOT, 'public/weather-fx.js'));
    assert.strictEqual(typeof WeatherFxEngine.normalizeKind, 'function');

    const cloudyInputs = [
      '阴',
      '阴天',
      'CLOUDY',
      'cloudy',
      'PARTLY_CLOUDY_DAY',
      'PARTLY_CLOUDY_NIGHT',
      'partly_cloudy',
      '多云',
      'overcast',
      'auto',
      '',
      null,
      undefined,
    ];
    for (const input of cloudyInputs) {
      const normalized = WeatherFxEngine.normalizeKind(input);
      assert.notStrictEqual(normalized, 'rain', `normalizeKind(${JSON.stringify(input)}) must never return rain`);
      assert.notStrictEqual(normalized, 'storm', `normalizeKind(${JSON.stringify(input)}) must never return storm`);
      assert.strictEqual(normalized, 'cloudy', `normalizeKind(${JSON.stringify(input)}) expected cloudy, got ${normalized}`);
    }

    assert.strictEqual(WeatherFxEngine.normalizeKind('LIGHT_RAIN'), 'rain');
    assert.strictEqual(WeatherFxEngine.normalizeKind('小雨'), 'rain');
    assert.strictEqual(WeatherFxEngine.normalizeKind('小雨转阴'), 'rain');
    assert.strictEqual(WeatherFxEngine.normalizeKind('STORM_RAIN'), 'storm');
    assert.strictEqual(WeatherFxEngine.normalizeKind('暴雨'), 'storm');
    assert.strictEqual(WeatherFxEngine.normalizeKind('SNOW'), 'snow');
    assert.strictEqual(WeatherFxEngine.normalizeKind('小雪'), 'snow');
    assert.strictEqual(WeatherFxEngine.normalizeKind('FOG'), 'fog');
    assert.strictEqual(WeatherFxEngine.normalizeKind('雾'), 'fog');
    assert.strictEqual(WeatherFxEngine.normalizeKind('WIND'), 'wind');
    assert.strictEqual(WeatherFxEngine.normalizeKind('CLEAR_DAY'), 'clear_day');
    assert.strictEqual(WeatherFxEngine.normalizeKind('晴'), 'clear_day');
    assert.strictEqual(WeatherFxEngine.normalizeKind('晴，明晚有雷阵雨'), 'clear_day');
    assert.strictEqual(WeatherFxEngine.normalizeKind('CLEAR_NIGHT'), 'clear_night');

    // Forecast / transition strings must classify by leading current condition, not future rain
    const cloudyForecasts = [
      '阴，明天午夜0点钟后转小雨',
      '阴转小雨',
      '多云，今晚有小雨',
      '上海 · 阴 18°C · 明天午夜0点钟后转小雨',
      'Overcast, rain expected after midnight',
    ];
    for (const forecast of cloudyForecasts) {
      assert.strictEqual(
        WeatherFxEngine.normalizeKind(forecast),
        'cloudy',
        `Forecast string ${JSON.stringify(forecast)} must stay cloudy`
      );
    }
  });

  // OPT-22: server/state.js persists exitOnClose & closeToTrayTipShown in an isolated temp dir
  await test('OPT-22: server/state.js persists exitOnClose & closeToTrayTipShown cleanly in isolated temp dir', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrisfm-opt22-'));
    const stateModulePath = require.resolve(path.join(ROOT, 'server/state.js'));
    const prevDataDir = process.env.CHRISFM_DATA_DIR;

    try {
      process.env.CHRISFM_DATA_DIR = tempDir;
      delete require.cache[stateModulePath];
      const state1 = require(stateModulePath);

      const defaults = state1.getSettings();
      assert.strictEqual(defaults.exitOnClose, false);
      assert.strictEqual(defaults.closeToTrayTipShown, false);

      const updated = state1.updateSettings({
        exitOnClose: true,
        closeToTrayTipShown: true,
      });
      assert.strictEqual(updated.exitOnClose, true);
      assert.strictEqual(updated.closeToTrayTipShown, true);

      const diskRaw = JSON.parse(fs.readFileSync(path.join(tempDir, 'settings.json'), 'utf8'));
      assert.strictEqual(diskRaw.exitOnClose, true);
      assert.strictEqual(diskRaw.closeToTrayTipShown, true);

      // Fresh reload from disk verifies persistence across restarts
      delete require.cache[stateModulePath];
      const state2 = require(stateModulePath);
      const reloaded = state2.getSettings();
      assert.strictEqual(reloaded.exitOnClose, true);
      assert.strictEqual(reloaded.closeToTrayTipShown, true);

      // Partial toggle preserves closeToTrayTipShown
      const partial = state2.updateSettings({ exitOnClose: false });
      assert.strictEqual(partial.exitOnClose, false);
      assert.strictEqual(partial.closeToTrayTipShown, true);
    } finally {
      delete require.cache[stateModulePath];
      if (prevDataDir === undefined) delete process.env.CHRISFM_DATA_DIR;
      else process.env.CHRISFM_DATA_DIR = prevDataDir;
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  // Cross-module contract: Electron IPC + ChrisAudioGraph fallback contract
  await test('Contracts: Electron preload/main IPC parity & ChrisAudioGraph fallback API', () => {
    const invokedChannels = [...preloadJs.matchAll(/ipcRenderer\.invoke\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
    const handledChannels = new Set([...mainJs.matchAll(/ipcMain\.handle\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1]));
    const unhandled = invokedChannels.filter((ch) => !handledChannels.has(ch));
    assert.deepStrictEqual(unhandled, [], `Unhandled IPC channels: ${unhandled.join(', ')}`);

    const preloadKeys = new Set([
      'isDesktop',
      'platform',
      ...[...preloadJs.matchAll(/(\w+)\s*:\s*\(/g)].map((m) => m[1]),
    ]);
    const desktopCalls = [...new Set([...appJs.matchAll(/chrisDesktop\??\.(\w+)/g)].map((m) => m[1]))];
    const missingApi = desktopCalls.filter((k) => !preloadKeys.has(k));
    assert.deepStrictEqual(missingApi, [], `Missing window.chrisDesktop properties: ${missingApi.join(', ')}`);

    // ChrisAudioGraph headless fallback (no Web Audio API) must still expose full safe contract
    const sandbox = { window: {}, globalThis: {}, console };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.runInNewContext(audioGraphJs, sandbox);
    assert.strictEqual(typeof sandbox.ChrisAudioGraph?.init, 'function');

    const mockMusic = { volume: 1 };
    const mockTts = { volume: 1 };
    const graph = sandbox.ChrisAudioGraph.init(mockMusic, mockTts);
    for (const method of ['resume', 'setMusicVolume', 'rampMusicVolume', 'setVoiceVolume', 'getMusicEnergy', 'getVoiceEnergy', 'isActive']) {
      assert.strictEqual(typeof graph[method], 'function', `ChrisAudioGraph missing method ${method}`);
    }
    graph.setMusicVolume(0.42);
    graph.setVoiceVolume(0.75);
    assert.strictEqual(mockMusic.volume, 0.42);
    assert.strictEqual(mockTts.volume, 0.75);
    assert.strictEqual(graph.isActive(), false);
    assert.strictEqual(graph.getMusicEnergy(), 0);
    assert.strictEqual(graph.getVoiceEnergy(), 0);
  });

  // Visual-critique layout guards: queue-open collapse parity & circular dialog close buttons
  await test('Polish guards: body.queue-open collapses hero/studio & .icon-mini-btn is circular', () => {
    const cleanCss = stripCssComments(styleCss);
    assert.ok(
      /body\.queue-open\s+\.clock-window\s*\{[^}]*display\s*:\s*none/i.test(cleanCss),
      'body.queue-open must collapse .clock-window'
    );
    assert.ok(
      /body\.queue-open\s+\.studio-bay\s*\{[^}]*display\s*:\s*none/i.test(cleanCss),
      'body.queue-open must collapse .studio-bay'
    );
    assert.ok(
      /body\.queue-open\s+\.topbar-clock\s*\{[^}]*display\s*:\s*inline-flex/i.test(cleanCss),
      'body.queue-open must reveal .topbar-clock'
    );
    assert.ok(
      /document\.body\.classList\.toggle\(\s*['"]queue-open['"]/.test(appJs),
      'public/app.js must toggle body.queue-open'
    );
    assert.ok(
      /\.icon-mini-btn\s*\{[^}]*border-radius\s*:\s*50%/i.test(cleanCss),
      '.icon-mini-btn must use border-radius: 50% for circular dialog close buttons'
    );
  });

  // ASCII-01: public/ascii-type.js exports, punctuation weighting & monotonic progress
  await test('ASCII-01: public/ascii-type.js exports, punctuation weighting (。 > char), monotonic progress & meter', () => {
    const asciiType = require(path.join(ROOT, 'public/ascii-type.js'));
    assert.strictEqual(typeof asciiType.AsciiTypewriter, 'function');
    assert.strictEqual(typeof asciiType.formatAsciiVoiceMeter, 'function');
    assert.strictEqual(typeof asciiType.computeWeightedProgress, 'function');

    const sample = '晚安，上海。今夜微风，适合听歌！';
    const metrics = asciiType.computeWeightedProgress(sample);
    const idxChar = metrics.chars.indexOf('晚');
    const idxComma = metrics.chars.indexOf('，');
    const idxStop = metrics.chars.indexOf('。');
    assert.ok(idxChar >= 0 && idxComma >= 0 && idxStop >= 0);
    assert.ok(
      metrics.weights[idxStop] > metrics.weights[idxChar],
      `Expected '。' weight (${metrics.weights[idxStop]}) > regular char (${metrics.weights[idxChar]})`
    );
    assert.ok(
      metrics.weights[idxComma] > metrics.weights[idxChar],
      `Expected '，' weight (${metrics.weights[idxComma]}) > regular char (${metrics.weights[idxChar]})`
    );

    assert.strictEqual(metrics.countAt(0), 0);
    assert.strictEqual(metrics.countAt(1), metrics.chars.length);
    let prev = 0;
    for (let step = 0; step <= 100; step++) {
      const p = step / 100;
      const count = metrics.countAt(p);
      assert.ok(
        count >= prev && count <= metrics.chars.length,
        `Progress must be monotonic: at p=${p}, got ${count} < prev ${prev}`
      );
      prev = count;
    }

    const idleMeter = asciiType.formatAsciiVoiceMeter(0, false, false);
    assert.strictEqual(idleMeter.text, '[··········]');
    assert.strictEqual(idleMeter.activeCount, 0);

    const rmMeter = asciiType.formatAsciiVoiceMeter(0.8, true, true);
    assert.strictEqual(rmMeter.text, '[ VOICE ON ]');

    const activeMeter = asciiType.formatAsciiVoiceMeter(0.9, true, false);
    assert.ok(/^\[[|.]{10}\]$/.test(activeMeter.text), `Unexpected meter format: ${activeMeter.text}`);
    assert.ok(activeMeter.activeCount >= 1 && activeMeter.activeCount <= 10);
  });

  // ASCII-02: Hyperstudio HTML wiring & CSS obsidian/blueprint hygiene
  await test('ASCII-02: /ascii-type.js loads before /app.js, #miniCoverCanvas exists, --grain-opacity: 0 & zero teal tokens', () => {
    const scripts = [...indexHtml.matchAll(/<script\s+[^>]*src="([^"]+)"/g)].map((m) => m[1]);
    const idxAscii = scripts.indexOf('/ascii-type.js');
    const idxApp = scripts.indexOf('/app.js');
    assert.ok(idxAscii !== -1 && idxAscii < idxApp, '/ascii-type.js must load before /app.js');
    assert.ok(/id\s*=\s*["']miniCoverCanvas["']/.test(indexHtml), '#miniCoverCanvas must exist in public/index.html');

    const cleanCss = stripCssComments(styleCss);
    const grainMatches = [...cleanCss.matchAll(/--grain-opacity\s*:\s*([^;]+);/g)];
    assert.ok(grainMatches.length >= 1, 'Expected --grain-opacity token declaration in public/style.css');
    for (const m of grainMatches) {
      assert.strictEqual(
        Number(m[1].trim()),
        0,
        `--grain-opacity must remain 0 in Hyperstudio ASCII theme, got "${m[1].trim()}"`
      );
    }

    const legacyTealTokens = ['#3eb89a', '#56cfb0', '#1f8a70', '#16725c', 'rgba(62, 184, 154', 'rgba(31, 138, 112'];
    const lowerCss = cleanCss.toLowerCase();
    for (const tok of legacyTealTokens) {
      assert.ok(!lowerCss.includes(tok), `Legacy teal token "${tok}" must not appear in public/style.css`);
    }
  });

  // LYRICS-01: netease.parseLrc chronological parsing, multi-timestamp, credit filtering & instrumental fallback
  await test('LYRICS-01: netease.parseLrc parses [mm:ss.xx]/multi-timestamp chronologically, filters t<=3s credits & handles empty/instrumental', async () => {
    const netease = require(path.join(ROOT, 'server/netease.js'));
    assert.strictEqual(typeof netease.parseLrc, 'function');
    assert.strictEqual(typeof netease.getSongLyric, 'function');

    const rawLrc = [
      '[00:00.00] 作词 : 林夕',
      '[00:01.25]作曲：陈辉阳',
      '[00:03.00]编曲: 张亚东',
      '[00:02.10]前奏后的第一句真实歌词',
      '[00:04.50]制作人：超过三秒正文里出现不误杀',
      '[00:08.00]-',
      '[00:15.00] — ',
      '[00:18.00]   ',
      '[01:05.250]第三句较晚出现',
      '[00:24.20][01:00.18]副歌重复两遍',
      '[00:12.50]第二句按时间应排在前面',
    ].join('\n');

    const parsed = netease.parseLrc(rawLrc);
    assert.deepStrictEqual(parsed, [
      { t: 2.1, text: '前奏后的第一句真实歌词' },
      { t: 4.5, text: '制作人：超过三秒正文里出现不误杀' },
      { t: 12.5, text: '第二句按时间应排在前面' },
      { t: 24.2, text: '副歌重复两遍' },
      { t: 60.18, text: '副歌重复两遍' },
      { t: 65.25, text: '第三句较晚出现' },
    ]);

    for (let i = 1; i < parsed.length; i++) {
      assert.ok(parsed[i].t >= parsed[i - 1].t, 'Parsed LRC lines must be sorted chronologically');
    }

    // Empty / invalid / non-timestamped instrumental inputs degrade to []
    assert.deepStrictEqual(netease.parseLrc(''), []);
    assert.deepStrictEqual(netease.parseLrc(null), []);
    assert.deepStrictEqual(netease.parseLrc(undefined), []);
    assert.deepStrictEqual(netease.parseLrc('纯音乐，请欣赏'), []);
    assert.deepStrictEqual(netease.parseLrc('[00:00.00] 作词：测试\n[00:01.00]   '), []);

    // Empty ID short-circuits gracefully as instrumental without network call
    const emptyRes = await netease.getSongLyric('');
    assert.strictEqual(emptyRes.instrumental, true);
    assert.strictEqual(emptyRes.hasTranslation, false);
    assert.deepStrictEqual(emptyRes.lines, []);
  });

  // MOOD-QUAD-01: Dynamic per-user 4-corner quad distillation & zero personal artist hardcoding
  await test('MOOD-QUAD-01: distill.deriveMoodQuadsFromLibrary derives distinct personalized 4-corner quads with zero hardcoded personal artists', () => {
    const distill = require(path.join(ROOT, 'server/distill.js'));
    const brain = require(path.join(ROOT, 'server/brain.js'));
    const hw = require(path.join(ROOT, 'public/hardware-widgets.js'));

    assert.strictEqual(typeof distill.deriveMoodQuadsFromLibrary, 'function');
    assert.ok(distill.DEFAULT_MOOD_QUADS && brain.DEFAULT_MOOD_QUADS && hw.DEFAULT_MOOD_QUADS);

    const syntheticPlaylists = [
      { id: 1, name: '我喜欢的音乐', trackCount: 20, isLiked: true, isUserCreated: true, creatorUid: 88888 },
      { id: 2, name: '摇滚现场', trackCount: 6, isLiked: false, isUserCreated: true, creatorUid: 88888 },
      { id: 3, name: '动漫OP/ED', trackCount: 6, isLiked: false, isUserCreated: true, creatorUid: 88888 },
      { id: 4, name: '深夜Lo-Fi', trackCount: 6, isLiked: false, isUserCreated: true, creatorUid: 88888 },
      { id: 5, name: '古典钢琴', trackCount: 6, isLiked: false, isUserCreated: true, creatorUid: 88888 },
      { id: 6, name: 'TED英语演讲', trackCount: 10, isLiked: false, isUserCreated: false, creatorUid: 99999 },
    ];
    const syntheticSongs = [
      { id: 101, name: 'Faint', artist: 'Linkin Park', fromPlaylists: ['摇滚现场', '我喜欢的音乐'] },
      { id: 102, name: 'Numb', artist: 'Linkin Park', fromPlaylists: ['摇滚现场'] },
      { id: 103, name: 'Hysteria', artist: 'Muse', fromPlaylists: ['摇滚现场'] },
      { id: 104, name: 'Killing in the Name', artist: 'Rage Against The Machine', fromPlaylists: ['摇滚现场'] },

      { id: 201, name: 'アイドル', artist: 'YOASOBI', fromPlaylists: ['动漫OP/ED', '我喜欢的音乐'] },
      { id: 202, name: '群青', artist: 'YOASOBI', fromPlaylists: ['动漫OP/ED'] },
      { id: 203, name: '紅蓮華', artist: 'LiSA', fromPlaylists: ['动漫OP/ED'] },
      { id: 204, name: '残響散歌', artist: 'Aimer', fromPlaylists: ['动漫OP/ED'] },

      { id: 301, name: 'Donuts (Outro)', artist: 'J Dilla', fromPlaylists: ['深夜Lo-Fi', '我喜欢的音乐'] },
      { id: 302, name: 'Aruarian Dance', artist: 'Nujabes', fromPlaylists: ['深夜Lo-Fi'] },
      { id: 303, name: 'Feather', artist: 'Nujabes', fromPlaylists: ['深夜Lo-Fi'] },
      { id: 304, name: 'Nightrider', artist: 'Tom Misch', fromPlaylists: ['深夜Lo-Fi'] },

      { id: 401, name: 'Nocturne Op.9 No.2', artist: 'Frédéric Chopin', fromPlaylists: ['古典钢琴', '我喜欢的音乐'] },
      { id: 402, name: 'Clair de Lune', artist: 'Claude Debussy', fromPlaylists: ['古典钢琴'] },
      { id: 403, name: 'Gymnopédie No.1', artist: 'Erik Satie', fromPlaylists: ['古典钢琴'] },
      { id: 404, name: 'Ballade No.1', artist: 'Frédéric Chopin', fromPlaylists: ['古典钢琴'] },

      { id: 501, name: 'How Great Leaders Inspire', artist: 'TED Speaker', fromPlaylists: ['TED英语演讲'] },
    ];

    const quads = distill.deriveMoodQuadsFromLibrary({
      playlists: syntheticPlaylists,
      songs: syntheticSongs,
      user: { uid: 88888 },
    });

    assert.strictEqual(quads.personalized, true, 'Synthetic library must yield personalized mood quads');
    const keys = ['tl', 'tr', 'bl', 'br'];
    const expectedQuadrants = { tl: 'surge', tr: 'drive', bl: 'tipsy', br: 'zen' };
    const seenLabels = new Set();
    const seenPrimaryPlaylists = new Set();

    for (const k of keys) {
      const q = quads[k];
      assert.ok(q, `Missing quad ${k}`);
      assert.strictEqual(q.key, k);
      assert.strictEqual(q.quadrant, expectedQuadrants[k]);
      assert.ok(typeof q.label === 'string' && q.label.trim().length > 0, `${k} label must be non-empty`);
      assert.ok(typeof q.title === 'string' && q.title.trim().length > 0, `${k} title must be non-empty`);
      assert.ok(typeof q.hint === 'string' && q.hint.trim().length > 0, `${k} hint must be non-empty`);
      assert.ok(Array.isArray(q.playlists) && q.playlists.length >= 1, `${k} must map to a playlist`);
      assert.ok(Array.isArray(q.artists) && q.artists.length >= 2, `${k} must derive real artists`);
      assert.ok(!q.playlists.includes('我喜欢的音乐'), `${k} must not assign Liked Songs as a corner playlist`);
      assert.ok(!q.playlists.includes('TED英语演讲'), `${k} must skip non-music podcast playlists`);
      seenLabels.add(q.label);
      seenPrimaryPlaylists.add(q.playlists[0]);
    }

    assert.strictEqual(seenLabels.size, 4, `Expected 4 distinct corner labels, got: ${[...seenLabels].join(', ')}`);
    assert.strictEqual(seenPrimaryPlaylists.size, 4, 'All 4 corners must map to distinct primary playlists');

    assert.strictEqual(quads.tl.playlists[0], '摇滚现场');
    assert.ok(quads.tl.artists.includes('Linkin Park'));
    assert.strictEqual(quads.tr.playlists[0], '动漫OP/ED');
    assert.ok(quads.tr.artists.includes('YOASOBI'));
    assert.strictEqual(quads.bl.playlists[0], '深夜Lo-Fi');
    assert.ok(quads.bl.artists.includes('Nujabes'));
    assert.strictEqual(quads.br.playlists[0], '古典钢琴');
    assert.ok(quads.br.artists.includes('Frédéric Chopin'));

    // Backend brain.describeMoodCoord & client hw.describeMoodCoordClient parity with dynamic quads
    const cornerCoords = [
      [-0.8, 0.8, 'tl'],
      [0.8, 0.8, 'tr'],
      [-0.8, -0.8, 'bl'],
      [0.8, -0.8, 'br'],
    ];
    for (const [x, y, pos] of cornerCoords) {
      const serverMood = brain.describeMoodCoord(x, y, quads);
      const clientMood = hw.describeMoodCoordClient(x, y, quads);
      assert.strictEqual(serverMood.label, quads[pos].label);
      assert.strictEqual(clientMood.label, quads[pos].label);
      assert.strictEqual(serverMood.title, quads[pos].title);
      assert.strictEqual(clientMood.title, quads[pos].title);
      assert.strictEqual(serverMood.hint, quads[pos].hint);
      assert.strictEqual(clientMood.hint, quads[pos].hint);
    }

    // Empty library degrades to universal non-personalized defaults
    const emptyQuads = distill.deriveMoodQuadsFromLibrary({ playlists: [], songs: [] });
    assert.strictEqual(emptyQuads.personalized, false);

    // Zero hardcoded personal artist names across public source files
    const personalArtistRe = /落日飞车|deca joins|Drewkey5000|草东|Ruben Wan/i;
    const personalFullRe = /落日飞车|deca joins|Drewkey5000|草东|Ruben Wan|小酌|大酌/i;
    const brainJs = fs.readFileSync(path.join(ROOT, 'server/brain.js'), 'utf8');
    const distillJs = fs.readFileSync(path.join(ROOT, 'server/distill.js'), 'utf8');

    for (const [name, src] of [
      ['server/brain.js', brainJs],
      ['server/distill.js', distillJs],
      ['public/hardware-widgets.js', hardwareWidgetsJs],
      ['public/app.js', appJs],
    ]) {
      assert.ok(!personalArtistRe.test(src), `Hardcoded personal artist leaked in ${name}`);
    }

    for (const [name, src] of [
      ['server/brain.js', brainJs],
      ['public/hardware-widgets.js', hardwareWidgetsJs],
      ['public/app.js', appJs],
      ['distill.DEFAULT_MOOD_QUADS', JSON.stringify(distill.DEFAULT_MOOD_QUADS)],
    ]) {
      assert.ok(!personalFullRe.test(src), `Hardcoded personal artist/playlist leaked in ${name}`);
    }
  });

  // OBSIDIAN-01: Dark-only Obsidian cleanup, Maple Mono CN, weather/lyrics DOM & Electron #0e0e0e bg
  await test('OBSIDIAN-01: Dark-only Obsidian CSS, Maple Mono CN, #fullWeatherCanvas & #heroLyricsList, Electron #0e0e0e backgroundColor', () => {
    const cleanCss = stripCssComments(styleCss);
    assert.ok(
      !/\[data-theme\s*=\s*["']light["']\]/i.test(cleanCss),
      '[data-theme="light"] must be completely removed from public/style.css'
    );
    assert.ok(
      cleanCss.includes('Maple Mono CN'),
      'Maple Mono CN must be configured in public/style.css'
    );
    assert.ok(
      /<canvas\b[^>]*\bid\s*=\s*["']fullWeatherCanvas["']/.test(indexHtml),
      '#fullWeatherCanvas <canvas> must exist in public/index.html'
    );
    assert.ok(
      /\bid\s*=\s*["']heroLyricsList["']/.test(indexHtml),
      '#heroLyricsList must exist in public/index.html'
    );
    assert.ok(
      /OBSIDIAN_BG_COLOR\s*=\s*['"]#0e0e0e['"]/i.test(mainJs) ||
        /backgroundColor\s*:\s*['"]#0e0e0e['"]/i.test(mainJs),
      'electron/main.js must lock BrowserWindow backgroundColor to #0e0e0e'
    );
    assert.ok(
      /backgroundColor\s*:\s*(OBSIDIAN_BG_COLOR|['"]#0e0e0e['"])/i.test(mainJs),
      'electron/main.js BrowserWindow options must pass #0e0e0e backgroundColor'
    );
    assert.ok(!/#f6f5f0/i.test(mainJs), 'Legacy light-theme #f6f5f0 must be removed from electron/main.js');
    assert.ok(!/win:set-theme/.test(mainJs) && !/win:set-theme/.test(preloadJs), 'Dead win:set-theme IPC must be removed');
  });

  // MINI-LAYOUT-01: Scoped mobile .keybank-b, non-collapsing #miniTrackWrap/#miniCover & Mini track sync
  await test('MINI-LAYOUT-01: mobile .keybank-b stays scoped, #miniTrackWrap/#miniCover flex layout holds & app.js syncs Mini track meta', () => {
    const cleanCss = stripCssComments(styleCss);

    // Must never contain an unscoped `body:not(.is-desktop) .keybank-b` rule that collides with Mini controls
    assert.ok(
      !/body:not\(\.is-desktop\)\s+\.keybank-b\b/.test(cleanCss),
      'Unscoped `body:not(.is-desktop) .keybank-b` rule must not exist (must be scoped to `.transport-deck .keybank-b`)'
    );

    const mobileBlocks = extractMediaBlocks(styleCss, /max-width\s*:\s*580px/);
    let sawScopedDeckKeybank = false;
    for (const block of mobileBlocks) {
      for (const rule of parseCssRules(block.body)) {
        for (const sel of rule.selectors) {
          if (/\.keybank-b\b/.test(sel)) {
            assert.ok(
              /\.transport-deck\s+\.keybank-b\b/.test(sel),
              `Mobile .keybank-b selector must be scoped to .transport-deck: "${sel}"`
            );
            sawScopedDeckKeybank = true;
          }
        }
      }
    }
    assert.ok(
      sawScopedDeckKeybank,
      'Expected scoped `body:not(.is-desktop) .transport-deck .keybank-b` rule inside @media (max-width: 580px)'
    );

    const collectDecls = (selectorRe) => {
      const chunks = [];
      const rx = /([^{}@]+)\{([^{}]+)\}/g;
      let m;
      while ((m = rx.exec(cleanCss))) {
        const sels = m[1].split(',').map((s) => s.trim());
        if (sels.some((s) => selectorRe.test(s))) {
          chunks.push(m[2]);
        }
      }
      return chunks.join('\n');
    };

    const miniTrackDecls = collectDecls(/^(?:#miniTrackWrap|\.mini-track-wrap)$/);
    assert.ok(
      /\bmin-width\s*:\s*0\b/i.test(miniTrackDecls),
      '#miniTrackWrap / .mini-track-wrap must declare `min-width: 0` so it never collapses or overflows'
    );
    assert.ok(
      /\bflex\s*:\s*1\b|\bflex-grow\s*:\s*1\b/i.test(miniTrackDecls),
      '#miniTrackWrap / .mini-track-wrap must declare flex grow (`flex: 1 ...` or `flex-grow: 1`)'
    );

    const miniCoverDecls = collectDecls(/^(?:#miniCover|\.mini-cover)$/);
    assert.ok(
      /\bflex\s*:\s*0\s+0\s+36px\b|\bflex-shrink\s*:\s*0\b/i.test(miniCoverDecls),
      '#miniCover / .mini-cover must stay non-shrinking (`flex: 0 0 36px` or `flex-shrink: 0`)'
    );

    // Verify app.js updates #miniTrackTitle, #miniTrackArtist & #miniTimeReadout on track display
    const extractFnBody = (src, fnName) => {
      const m = new RegExp(`function\\s+${fnName}\\s*\\([^)]*\\)\\s*\\{`).exec(src);
      assert.ok(m, `Expected function ${fnName}() in public/app.js`);
      let depth = 1;
      let i = m.index + m[0].length;
      while (i < src.length && depth > 0) {
        if (src[i] === '{') depth++;
        else if (src[i] === '}') depth--;
        i++;
      }
      assert.strictEqual(depth, 0, `Unbalanced braces in ${fnName}()`);
      return src.slice(m.index + m[0].length, i - 1);
    };

    const updateTrackBody = extractFnBody(appJs, 'updateTrackDisplay');
    const syncMiniBody = extractFnBody(appJs, 'syncMiniTrackDisplay');
    const updateMiniTimeBody = extractFnBody(appJs, 'updateMiniTimeReadout');

    assert.ok(
      /\bsyncMiniTrackDisplay\s*\(/.test(updateTrackBody),
      'updateTrackDisplay() must invoke syncMiniTrackDisplay() to populate Mini track metadata'
    );
    assert.ok(
      /\$\(['"]miniTrackTitle['"]\)[^;\n]*\.textContent\s*=/.test(syncMiniBody),
      'syncMiniTrackDisplay() must update #miniTrackTitle textContent'
    );
    assert.ok(
      /\$\(['"]miniTrackArtist['"]\)[^;\n]*\.textContent\s*=/.test(syncMiniBody),
      'syncMiniTrackDisplay() must update #miniTrackArtist textContent'
    );
    assert.ok(
      /\bupdateMiniTimeReadout\s*\(/.test(syncMiniBody) &&
        /\$\(['"]miniTimeReadout['"]\)[^;\n]*\.textContent\s*=/.test(updateMiniTimeBody),
      'syncMiniTrackDisplay() must update #miniTimeReadout via updateMiniTimeReadout()'
    );
  });

  // OBSIDIAN-POLISH-01: Uniform BOX_DIGITS 4/7 baseline, weather z-index layering & restrained .mood-quad.active
  await test('OBSIDIAN-POLISH-01: BOX_DIGITS 4/7 end row 2 with ╵, weather canvas sits behind .chassis-content & .mood-quad.active avoids solid white bg', () => {
    // 1. Parse BOX_DIGITS literal from public/app.js and verify uniform bottom baseline on '4' and '7'
    const boxMatch = /const\s+BOX_DIGITS\s*=\s*(\{[\s\S]*?\});/.exec(appJs);
    assert.ok(boxMatch, 'Expected const BOX_DIGITS = { ... } in public/app.js');
    const boxDigits = vm.runInNewContext(`(${boxMatch[1]})`);
    for (const digit of ['4', '7']) {
      assert.ok(Array.isArray(boxDigits[digit]) && boxDigits[digit].length === 3, `BOX_DIGITS['${digit}'] must have 3 rows`);
      const row2 = String(boxDigits[digit][2]);
      assert.ok(
        row2.trimEnd().endsWith('╵'),
        `BOX_DIGITS['${digit}'][2] must end with '╵' for uniform baseline, got ${JSON.stringify(row2)}`
      );
      assert.ok(
        !row2.includes('│'),
        `BOX_DIGITS['${digit}'][2] must never use protruding full-height '│', got ${JSON.stringify(row2)}`
      );
    }

    // 2. Verify #fullWeatherCanvas (.full-weather-canvas, z-index: 1) sits strictly behind .chassis-content (z-index: 2)
    assert.ok(
      /<canvas\b[^>]*\bid\s*=\s*["']fullWeatherCanvas["'][^>]*\bclass\s*=\s*["'][^"']*\bfull-weather-canvas\b/.test(indexHtml),
      '#fullWeatherCanvas must carry class .full-weather-canvas in public/index.html'
    );
    const cleanCss = stripCssComments(styleCss);
    const collectDecls = (selectorRe) => {
      const chunks = [];
      const rx = /([^{}@]+)\{([^{}]+)\}/g;
      let m;
      while ((m = rx.exec(cleanCss))) {
        const sels = m[1].split(',').map((s) => s.trim());
        if (sels.some((s) => selectorRe.test(s))) {
          chunks.push(m[2]);
        }
      }
      return chunks.join('\n');
    };

    const weatherDecls = collectDecls(/^(?:#fullWeatherCanvas|\.full-weather-canvas)$/);
    const contentDecls = collectDecls(/^\.chassis-content$/);
    const weatherZMatch = /\bz-index\s*:\s*(-?\d+)/i.exec(weatherDecls);
    const contentZMatch = /\bz-index\s*:\s*(-?\d+)/i.exec(contentDecls);
    assert.ok(weatherZMatch, '.full-weather-canvas / #fullWeatherCanvas must declare z-index');
    assert.ok(contentZMatch, '.chassis-content must declare z-index');
    const weatherZ = Number(weatherZMatch[1]);
    const contentZ = Number(contentZMatch[1]);
    assert.strictEqual(weatherZ, 1, `Expected #fullWeatherCanvas z-index: 1, got ${weatherZ}`);
    assert.strictEqual(contentZ, 2, `Expected .chassis-content z-index: 2, got ${contentZ}`);
    assert.ok(weatherZ < contentZ, 'Ambient weather canvas must layer strictly behind .chassis-content');

    // 3. Verify .mood-quad.active does NOT use solid white background (preserving [ ❚❚ ] as sole solid-white CTA)
    const activeQuadDecls = collectDecls(/^\.mood-quad\.(?:active|is-active)$/);
    assert.ok(activeQuadDecls.length > 0, 'Expected .mood-quad.active rule in public/style.css');
    assert.ok(
      !/\bbackground(?:-color)?\s*:\s*(?:var\(--text\)|#f3f3f3|#fff(?:fff)?|white)\b/i.test(activeQuadDecls),
      `.mood-quad.active must not use solid white background (reserved for primary [ ❚❚ ] CTA), got: ${activeQuadDecls}`
    );

    // 4. Verify .ascii-box-clock keeps line-height <= 1.0 (continuous vertical box-drawing strokes)
    const clockDecls = collectDecls(/\.ascii-box-clock\b/);
    const clockLineHeights = [...clockDecls.matchAll(/\bline-height\s*:\s*([0-9.]+)\s*;/gi)].map((m) => Number(m[1]));
    assert.ok(clockLineHeights.length >= 1, 'Expected explicit line-height on .ascii-box-clock in public/style.css');
    for (const lh of clockLineHeights) {
      assert.ok(
        Number.isFinite(lh) && lh > 0 && lh <= 1.0,
        `.ascii-box-clock line-height must be <= 1.0 for continuous vertical strokes, got ${lh}`
      );
    }

    // 5. Verify public/hardware-widgets.js keeps _miniDrawnKey staleness tracking for #miniCoverCanvas
    assert.ok(
      /\bthis\._miniDrawnKey\s*=\s*['"]['"]/.test(hardwareWidgetsJs),
      'DotMatrixCoverEngine must initialize & invalidate this._miniDrawnKey'
    );
    assert.ok(
      /\bthis\._miniDrawnKey\s*!==/.test(hardwareWidgetsJs),
      'DotMatrixCoverEngine must check this._miniDrawnKey staleness on resize/visibility'
    );
    assert.ok(
      /\bthis\._miniDrawnKey\s*=\s*(?!['"]['"])\w+/.test(hardwareWidgetsJs),
      'DotMatrixCoverEngine must record this._miniDrawnKey after blitting #miniCoverCanvas'
    );
  });

  // WEATHER-MOTION-01: WeatherFxEngine animates smoothly (never frozen by OS reduced-motion when enabled) & WaveformScrubber omits yellow outro cue
  await test('WEATHER-MOTION-01: WeatherFxEngine animates fog/rain smoothly when enabled & WaveformScrubber has no yellow outro cue', () => {
    const WeatherFxEngine = require(path.join(ROOT, 'public/weather-fx.js'));
    const noopCtx = {
      setTransform() {},
      clearRect() {},
      fillText() {},
      save() {},
      restore() {},
      beginPath() {},
      rect() {},
      roundRect() {},
      fill() {},
    };
    const fakeCanvas = {
      width: 540,
      height: 690,
      clientWidth: 540,
      clientHeight: 690,
      getContext: () => noopCtx,
      getBoundingClientRect: () => ({ width: 540, height: 690 }),
    };
    const prevRaf = global.requestAnimationFrame;
    const prevCancel = global.cancelAnimationFrame;
    let rafCount = 0;
    global.requestAnimationFrame = () => ++rafCount;
    global.cancelAnimationFrame = () => {};
    try {
      const fx = new WeatherFxEngine(fakeCanvas);
      fx.setWeather('fog');
      fx.setReducedMotion(true);
      assert.strictEqual(
        fx._shouldAnimate(),
        true,
        'WeatherFxEngine must keep animating when explicitly enabled even if OS reduced-motion is set'
      );
      assert.ok(fx.particles.length >= 10, 'Fog mode must seed visible drifting mist ribbons');
      const startXs = fx.particles.map((p) => p.x);
      for (let i = 1; i <= 15; i++) {
        fx._drawFrame(0.05, i * 50);
      }
      const movedCount = fx.particles.filter((p, idx) => Math.abs(p.x - startXs[idx]) >= 6).length;
      assert.ok(
        movedCount >= Math.floor(fx.particles.length * 0.8),
        `Expected >= 80% of fog ribbons to drift steadily, only ${movedCount}/${fx.particles.length} moved`
      );
      fx.setWeather('off');
      assert.strictEqual(fx._shouldAnimate(), false, 'WeatherFxEngine must stop animating when set to off');
      fx.destroy();
    } finally {
      global.requestAnimationFrame = prevRaf;
      global.cancelAnimationFrame = prevCancel;
    }

    assert.ok(
      !/主播串场|OUTRO_MIN_AMP|_drawCueLabel|outroUnplayedInk/.test(hardwareWidgetsJs),
      'WaveformScrubber must not render the removed yellow outro cue marker'
    );
  });

  console.log(`\nAll ${passed} EGM regression guard tests passed!`);
  return passed;
}

if (require.main === module) {
  runEgmGuards().catch((err) => {
    console.error('\n[FAIL]', err);
    process.exit(1);
  });
}

module.exports = { runEgmGuards };
