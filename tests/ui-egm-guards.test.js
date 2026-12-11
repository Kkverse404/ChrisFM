/**
 * Mechanical regression guards for ChrisFM Phase 2 visual, font, 7-station FM tuner,
 * 3-mode Electron window, audio & lyrics contracts:
 *   - OPT-01: Mobile @media (max-width: 580px) scoping vs. Electron 540px desktop `.vol-wrap`
 *   - OPT-05: Removed legacy DOM controls (#quickConsoleBtn, #miniEq, #moodPadCanvas, etc.) & DOM/script integrity
 *   - OPT-10: Single write site for `topStatusText.textContent` & client hygiene (zero alert/console.log)
 *   - OPT-18: WeatherFxEngine.normalizeKind never maps cloudy/阴 to rain
 *   - OPT-22: server/state.js persistence for `exitOnClose`, `closeToTrayTipShown`, `fontFamily`, `accentColor`, `activeStationId`
 *   - Contract parity: Electron preload/main IPC channels (`win:set-mode`, `win:get-mode`, `window-mode-changed`, `power-resume`), 3:4 `will-resize` lock & ChrisAudioGraph fallback API
 *   - ASCII-01 / ASCII-02: Unified ASCII typewriter, voice meter, 95/5 single `--sig` accent, zero legacy green/amber/teal, emergent ASCII chrome wiring
 *   - LYRICS-01: netease.parseLrc chronological parsing, multi-timestamp, credit filtering & instrumental fallback
 *   - STATION-TUNER-01: 7-station MechanicalFmTuner + server/stations.js contract & zero hardcoded personal artists
 *   - OBSIDIAN-01: Dark-only Obsidian cleanup, 3 bundled fonts, #fullWeatherCanvas/#heroLyricsList, Electron #0e0e0e bg
 *   - MINI-SLIMBAR-01: Scoped mobile .keybank-b, compact 540×300 Mini mode & 540×38 Slimbar mode + 0% CPU canvas suspension
 *   - OBSIDIAN-POLISH-01: Emergent ASCII chrome over #fullWeatherCanvas (z-index 1 < 2), transparent `.a-band-inner` with text-shadow, borderless #playPauseBtn
 *   - FONT-BUNDLE-01: All 3 bundled font families (4 WOFF2 files with `wOF2` header), SIL OFL 1.1 licenses, `@font-face`, pixel smoothing & `fonts.ready` redraw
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

  console.log('\n=== ChrisFM Phase 2 EGM Regression Guards ===');

  const styleCss = fs.readFileSync(path.join(ROOT, 'public/style.css'), 'utf8');
  const indexHtml = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
  const asciiChromeJs = fs.readFileSync(path.join(ROOT, 'public/ascii-chrome.js'), 'utf8');
  const asciiTypeJs = fs.readFileSync(path.join(ROOT, 'public/ascii-type.js'), 'utf8');
  const audioGraphJs = fs.readFileSync(path.join(ROOT, 'public/audio-graph.js'), 'utf8');
  const hardwareWidgetsJs = fs.readFileSync(path.join(ROOT, 'public/hardware-widgets.js'), 'utf8');
  const kleinOceanGlJs = fs.readFileSync(path.join(ROOT, 'public/klein-ocean-gl.js'), 'utf8');
  const weatherFxJs = fs.readFileSync(path.join(ROOT, 'public/weather-fx.js'), 'utf8');
  const playbackDirectorJs = fs.readFileSync(path.join(ROOT, 'public/playback-director.js'), 'utf8');
  const programClientJs = fs.readFileSync(path.join(ROOT, 'public/program-client.js'), 'utf8');
  const preloadJs = fs.readFileSync(path.join(ROOT, 'electron/preload.js'), 'utf8');
  const mainJs = fs.readFileSync(path.join(ROOT, 'electron/main.js'), 'utf8');
  const serverIndexJs = fs.readFileSync(path.join(ROOT, 'server/index.js'), 'utf8');
  const brainJsSrc = fs.readFileSync(path.join(ROOT, 'server/brain.js'), 'utf8');
  const stationsJsSrc = fs.readFileSync(path.join(ROOT, 'server/stations.js'), 'utf8');
  const radioEngineJs = fs.readFileSync(path.join(ROOT, 'server/radio-engine.js'), 'utf8');
  const djPersonaMd = fs.readFileSync(path.join(ROOT, 'prompts/dj-persona.md'), 'utf8');

  const extractFnBody = (src, fnName) => {
    const m = new RegExp(`(?:async\\s+)?function\\s+${fnName}\\s*\\([^)]*\\)\\s*\\{`).exec(src);
    assert.ok(m, `Expected function ${fnName}()`);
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
  await test('OPT-05: #quickConsoleBtn, #miniEq, #moodPadCanvas absent, all app.js $() IDs exist, script order valid', () => {
    assert.ok(!/id\s*=\s*["']quickConsoleBtn["']/.test(indexHtml), '#quickConsoleBtn must not exist in public/index.html');
    assert.ok(!/quickConsoleBtn/.test(appJs), 'quickConsoleBtn must not be referenced in public/app.js');

    const removedIds = ['stopBtn', 'queueToggleBtn', 'favToggleBtn', 'activeHostBadge', 'coverMatrixDot', 'miniEq', 'moodPadCanvas'];
    for (const id of removedIds) {
      assert.ok(!new RegExp(`id\\s*=\\s*["']${id}["']`).test(indexHtml), `Legacy #${id} must not exist in public/index.html`);
    }
    assert.ok(!/\bminiEq\b/.test(appJs), 'Removed #miniEq must not be referenced in public/app.js');
    assert.ok(!/class\s*=\s*["'][^"']*\bstatusbar\b/.test(indexHtml), 'Legacy .statusbar must not exist in public/index.html');

    const htmlIds = new Set([...indexHtml.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
    const jsIds = [...new Set([...appJs.matchAll(/\$\(['"]([^'"]+)['"]\)/g)].map((m) => m[1]))];
    const missingIds = jsIds.filter((id) => !htmlIds.has(id));
    assert.deepStrictEqual(missingIds, [], `app.js references missing HTML IDs: ${missingIds.join(', ')}`);

    const progIds = [...new Set([...programClientJs.matchAll(/\$\(['"]([^'"]+)['"]\)/g)].map((m) => m[1]))];
    const missingProgIds = progIds.filter((id) => !htmlIds.has(id));
    assert.deepStrictEqual(missingProgIds, [], `program-client.js references missing HTML IDs: ${missingProgIds.join(', ')}`);

    const scripts = [...indexHtml.matchAll(/<script\s+[^>]*src="([^"]+)"/g)].map((m) => m[1]);
    const idxAudio = scripts.indexOf('/audio-graph.js');
    const idxChrome = scripts.indexOf('/ascii-chrome.js');
    const idxKleinGl = scripts.indexOf('/klein-ocean-gl.js');
    const idxWeather = scripts.indexOf('/weather-fx.js');
    const idxHw = scripts.indexOf('/hardware-widgets.js');
    const idxDirector = scripts.indexOf('/playback-director.js');
    const idxType = scripts.indexOf('/ascii-type.js');
    const idxApp = scripts.indexOf('/app.js');
    const idxProgram = scripts.indexOf('/program-client.js');
    assert.ok(idxAudio !== -1 && idxAudio < idxApp, '/audio-graph.js must load before /app.js');
    assert.ok(idxChrome !== -1 && idxChrome < idxApp, '/ascii-chrome.js must load before /app.js');
    assert.ok(idxKleinGl !== -1 && idxKleinGl < idxWeather, '/klein-ocean-gl.js must load before /weather-fx.js');
    assert.ok(idxWeather !== -1 && idxWeather < idxApp, '/weather-fx.js must load before /app.js');
    assert.ok(idxHw !== -1 && idxHw < idxApp, '/hardware-widgets.js must load before /app.js');
    assert.ok(idxDirector !== -1 && idxDirector < idxApp, '/playback-director.js must load before /app.js');
    assert.ok(idxType !== -1 && idxType < idxApp, '/ascii-type.js must load before /app.js');
    assert.ok(idxProgram !== -1 && idxProgram > idxApp, '/program-client.js must load after /app.js');
  });

  // OPT-10: Single write site for topStatusText.textContent & zero alert/console.log hygiene
  await test('OPT-10: topStatusText.textContent has strictly 1 write site & client files have zero alert/console.log', () => {
    const writes = [];
    const lines = appJs.split(/\r?\n/);
    lines.forEach((line, idx) => {
      if (/topStatusText[^;\n]*\.textContent\s*=/.test(line)) {
        writes.push({ line: idx + 1, text: line.trim() });
      }
    });
    assert.strictEqual(
      writes.length,
      1,
      `Expected strictly 1 topStatusText.textContent write site in public/app.js, found ${writes.length}: ${JSON.stringify(writes)}`
    );

    assert.ok(!/\balert\s*\(/.test(appJs), 'public/app.js must not use blocking alert()');

    const clientFiles = [
      ['public/app.js', appJs],
      ['public/ascii-chrome.js', asciiChromeJs],
      ['public/ascii-type.js', asciiTypeJs],
      ['public/audio-graph.js', audioGraphJs],
      ['public/hardware-widgets.js', hardwareWidgetsJs],
      ['public/klein-ocean-gl.js', kleinOceanGlJs],
      ['public/weather-fx.js', weatherFxJs],
      ['public/playback-director.js', playbackDirectorJs],
      ['public/program-client.js', programClientJs],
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

  // OPT-22: server/state.js persists Phase 2 settings cleanly in an isolated temp dir
  await test('OPT-22: server/state.js persists exitOnClose, fontFamily, accentColor & activeStationId cleanly', () => {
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
      assert.strictEqual(defaults.fontFamily, 'fusion');
      assert.strictEqual(defaults.accentColor, 'cobalt');
      assert.strictEqual(defaults.activeStationId, 'now');

      const updated = state1.updateSettings({
        exitOnClose: true,
        closeToTrayTipShown: true,
        fontFamily: 'maple',
        accentColor: 'vermilion',
        activeStationId: 's3',
      });
      assert.strictEqual(updated.exitOnClose, true);
      assert.strictEqual(updated.closeToTrayTipShown, true);
      assert.strictEqual(updated.fontFamily, 'maple');
      assert.strictEqual(updated.accentColor, 'vermilion');
      assert.strictEqual(updated.activeStationId, 's3');

      const diskRaw = JSON.parse(fs.readFileSync(path.join(tempDir, 'settings.json'), 'utf8'));
      assert.strictEqual(diskRaw.exitOnClose, true);
      assert.strictEqual(diskRaw.closeToTrayTipShown, true);
      assert.strictEqual(diskRaw.fontFamily, 'maple');
      assert.strictEqual(diskRaw.accentColor, 'vermilion');
      assert.strictEqual(diskRaw.activeStationId, 's3');

      // Fresh reload from disk verifies persistence across restarts
      delete require.cache[stateModulePath];
      const state2 = require(stateModulePath);
      const reloaded = state2.getSettings();
      assert.strictEqual(reloaded.exitOnClose, true);
      assert.strictEqual(reloaded.closeToTrayTipShown, true);
      assert.strictEqual(reloaded.fontFamily, 'maple');
      assert.strictEqual(reloaded.accentColor, 'vermilion');
      assert.strictEqual(reloaded.activeStationId, 's3');

      // Partial toggle preserves previous settings
      const partial = state2.updateSettings({ exitOnClose: false });
      assert.strictEqual(partial.exitOnClose, false);
      assert.strictEqual(partial.closeToTrayTipShown, true);
      assert.strictEqual(partial.fontFamily, 'maple');
      assert.strictEqual(partial.accentColor, 'vermilion');
    } finally {
      delete require.cache[stateModulePath];
      if (prevDataDir === undefined) delete process.env.CHRISFM_DATA_DIR;
      else process.env.CHRISFM_DATA_DIR = prevDataDir;
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  // Cross-module contract: Electron IPC (3-mode + power-resume + 3:4 will-resize) & ChrisAudioGraph fallback
  await test('Contracts: Electron preload/main IPC parity (slimbar + power-resume + 3:4 will-resize) & ChrisAudioGraph fallback', () => {
    const invokedChannels = [...preloadJs.matchAll(/ipcRenderer\.invoke\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
    const handledChannels = new Set([...mainJs.matchAll(/ipcMain\.handle\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1]));
    const unhandled = invokedChannels.filter((ch) => !handledChannels.has(ch));
    assert.deepStrictEqual(unhandled, [], `Unhandled IPC channels: ${unhandled.join(', ')}`);

    for (const reqCh of ['win:set-mode', 'win:get-mode', 'win:set-mini', 'win:set-slimbar-expanded', 'win:toggle-pin', 'win:set-exit-on-close']) {
      assert.ok(handledChannels.has(reqCh), `electron/main.js must handle ${reqCh}`);
    }
    assert.ok(/['"]window-mode-changed['"]/.test(mainJs) && /['"]window-mode-changed['"]/.test(preloadJs), 'window-mode-changed event must be wired in main & preload');
    assert.ok(/['"]power-resume['"]/.test(mainJs) && /['"]power-resume['"]/.test(preloadJs), 'power-resume event must be wired in main & preload');
    assert.ok(/powerMonitor\.on\(\s*['"]resume['"]/.test(mainJs), 'electron/main.js must hook powerMonitor resume');
    assert.ok(/\.on\(\s*['"]will-resize['"]/.test(mainJs), 'electron/main.js must enforce 3:4 aspect ratio via will-resize');
    assert.ok(/maximizable\s*:\s*false/.test(mainJs), 'electron/main.js BrowserWindow must disable maximize');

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
    for (const method of ['resume', 'setMusicVolume', 'rampMusicVolume', 'setMusicFade', 'rampMusicFade', 'getMusicFade', 'setVoiceVolume', 'getMusicEnergy', 'getVoiceEnergy', 'isActive']) {
      assert.strictEqual(typeof graph[method], 'function', `ChrisAudioGraph missing method ${method}`);
    }
    graph.setMusicVolume(0.42);
    graph.setMusicFade(0.5);
    graph.setVoiceVolume(0.75);
    assert.strictEqual(mockMusic.volume, 0.21);
    graph.setMusicFade(1);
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
    assert.strictEqual(typeof activeMeter.waveText, 'string');
    assert.strictEqual(asciiType.DEFAULT_CJK_MS, 155);
  });

  // ASCII-02: 95/5 pure monochrome single --sig accent, zero legacy green/amber/teal & emergent ASCII chrome
  await test('ASCII-02: 95/5 single --sig accent (vermilion/cobalt/titanium), zero legacy green/amber/teal & ascii-chrome wiring', () => {
    const scripts = [...indexHtml.matchAll(/<script\s+[^>]*src="([^"]+)"/g)].map((m) => m[1]);
    const idxChrome = scripts.indexOf('/ascii-chrome.js');
    const idxAscii = scripts.indexOf('/ascii-type.js');
    const idxApp = scripts.indexOf('/app.js');
    assert.ok(idxChrome !== -1 && idxChrome < idxApp, '/ascii-chrome.js must load before /app.js');
    assert.ok(idxAscii !== -1 && idxAscii < idxApp, '/ascii-type.js must load before /app.js');

    const cleanCss = stripCssComments(styleCss);
    const grainMatches = [...cleanCss.matchAll(/--grain-opacity\s*:\s*([^;]+);/g)];
    assert.ok(grainMatches.length >= 1, 'Expected --grain-opacity token declaration in public/style.css');
    for (const m of grainMatches) {
      assert.strictEqual(
        Number(m[1].trim()),
        0,
        `--grain-opacity must remain 0 in Obsidian ASCII theme, got "${m[1].trim()}"`
      );
    }

    // Unified single signal accent (--sig / --sig-rgb) with 3 selectable palettes (default: cobalt #3b7cff)
    assert.ok(/:root\s*\{[\s\S]*?--sig\s*:\s*#3b7cff/i.test(cleanCss), 'Default cobalt --sig (#3b7cff) must be declared in :root in public/style.css');
    assert.ok(/\[data-accent=["']vermilion["']\][\s\S]*?--sig\s*:\s*#ff3b1d/i.test(cleanCss), 'Vermilion --sig (#ff3b1d) must be declared in public/style.css');
    assert.ok(/\[data-accent=["']cobalt["']\][\s\S]*?--sig\s*:\s*#3b7cff/i.test(cleanCss), 'Cobalt --sig (#3b7cff) must be declared in public/style.css');
    assert.ok(/\[data-accent=["']titanium["']\][\s\S]*?--sig\s*:\s*#d9ba73/i.test(cleanCss), 'Titanium --sig (#d9ba73) must be declared in public/style.css');
    assert.ok(/<html\b[^>]*data-accent="cobalt"/.test(indexHtml), 'public/index.html must default data-accent to cobalt');

    // Zero legacy green, amber, or teal tokens anywhere in style.css
    const legacyTokens = [
      '--accent',
      '--human',
      '#98ff38',
      '#e59a3c',
      '#f2b765',
      '#3eb89a',
      '#56cfb0',
      '#1f8a70',
      '#16725c',
      '152, 255, 56',
      '229, 154, 60',
      '242, 183, 101',
      '62, 184, 154',
      '31, 138, 112',
    ];
    const lowerCss = cleanCss.toLowerCase();
    for (const tok of legacyTokens) {
      assert.ok(!lowerCss.includes(tok), `Legacy dual-color/teal token "${tok}" must not appear in public/style.css`);
    }

    // Emergent ASCII chrome engine wired cleanly in app.js
    assert.ok(/(?:ChrisAsciiChrome|asciiChrome)\??\.init\s*\(/.test(appJs), 'public/app.js must initialize ChrisAsciiChrome');
    assert.ok(/setBorderRectsProvider/.test(appJs), 'public/app.js must wire weatherFx.setBorderRectsProvider to ChrisAsciiChrome');
    assert.ok(/decorateQueueTree/.test(appJs), 'public/app.js must decorate queue tree branches via ChrisAsciiChrome.decorateQueueTree');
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

  // STATION-TUNER-01: 7-station 1D MechanicalFmTuner + server/stations.js contract & zero personal artist hardcoding
  await test('STATION-TUNER-01: 7-station MechanicalFmTuner, server/stations.js parity & zero hardcoded personal artists', () => {
    const stationsMod = require(path.join(ROOT, 'server/stations.js'));
    const hw = require(path.join(ROOT, 'public/hardware-widgets.js'));

    assert.strictEqual(typeof hw.MechanicalFmTuner, 'function', 'hardware-widgets.js must export MechanicalFmTuner');
    assert.ok(!hw.MoodXYPad, 'Legacy MoodXYPad must be retired from hardware-widgets.js');
    assert.ok(Array.isArray(hw.DEFAULT_STATIONS) && hw.DEFAULT_STATIONS.length === 7, 'hardware-widgets.js DEFAULT_STATIONS must contain 7 stations');
    assert.ok(Array.isArray(stationsMod.DEFAULT_STATIONS) && stationsMod.DEFAULT_STATIONS.length === 7, 'server/stations.js DEFAULT_STATIONS must contain 7 stations');

    const hwIds = hw.DEFAULT_STATIONS.map((s) => s.id);
    const serverIds = stationsMod.DEFAULT_STATIONS.map((s) => s.id);
    assert.deepStrictEqual(hwIds, ['now', 's1', 's2', 's3', 's4', 's5', 'fresh']);
    assert.deepStrictEqual(serverIds, ['now', 's1', 's2', 's3', 's4', 's5', 'fresh']);
    assert.strictEqual(stationsMod.DEFAULT_STATIONS[0].freq, '88.5');
    assert.strictEqual(stationsMod.DEFAULT_STATIONS[6].freq, '108.0');

    // HTML & app.js wiring for 1D tuner & SSE events
    assert.ok(/<canvas\b[^>]*\bid\s*=\s*["']tunerAsciiCanvas["']/.test(indexHtml), '#tunerAsciiCanvas must exist in public/index.html');
    assert.ok(/new\s+window\.ChrisHardware\.MechanicalFmTuner/.test(appJs), 'public/app.js must instantiate MechanicalFmTuner');
    assert.ok(/\/api\/stations/.test(appJs), 'public/app.js must query /api/stations');
    assert.ok(/\/api\/radio\/tune-station/.test(appJs), 'public/app.js must post to /api/radio/tune-station');
    assert.ok(/['"]stations-updated['"]/.test(appJs), 'public/app.js must handle SSE stations-updated');
    assert.ok(/['"]station-tuned['"]/.test(appJs), 'public/app.js must handle SSE station-tuned');
    assert.ok(/['"]station-drifted['"]/.test(appJs), 'public/app.js must handle SSE station-drifted');
    assert.ok(/['"]enrichment-progress['"]/.test(appJs), 'public/app.js must handle SSE enrichment-progress');
    assert.ok(/setStationEnergy/.test(appJs), 'public/app.js must pass station energy to weatherFx.setStationEnergy');
    assert.ok(/triggerTrackChange/.test(appJs), 'public/app.js must trigger coverMatrix.triggerTrackChange on track swap');
    assert.ok(!/MoodXYPad|moodCoord|moodQuads/.test(appJs), 'Legacy 2D mood pad logic must be retired from public/app.js');

    // Zero hardcoded personal artist names across public & server source files
    const personalArtistRe = /落日飞车|deca joins|Drewkey5000|草东|Ruben Wan/i;
    const personalFullRe = /落日飞车|deca joins|Drewkey5000|草东|Ruben Wan|小酌|大酌/i;
    const distillJs = fs.readFileSync(path.join(ROOT, 'server/distill.js'), 'utf8');

    for (const [name, src] of [
      ['server/brain.js', brainJsSrc],
      ['server/distill.js', distillJs],
      ['server/stations.js', stationsJsSrc],
      ['public/hardware-widgets.js', hardwareWidgetsJs],
      ['public/app.js', appJs],
    ]) {
      assert.ok(!personalArtistRe.test(src), `Hardcoded personal artist leaked in ${name}`);
    }

    for (const [name, src] of [
      ['server/brain.js', brainJsSrc],
      ['server/stations.js', stationsJsSrc],
      ['public/hardware-widgets.js', hardwareWidgetsJs],
      ['public/app.js', appJs],
      ['stations.DEFAULT_STATIONS', JSON.stringify(stationsMod.DEFAULT_STATIONS)],
    ]) {
      assert.ok(!personalFullRe.test(src), `Hardcoded personal artist/playlist leaked in ${name}`);
    }
  });

  // OBSIDIAN-01: Dark-only Obsidian cleanup, 3 bundled fonts, weather/lyrics DOM & Electron #0e0e0e bg
  await test('OBSIDIAN-01: Dark-only Obsidian CSS, 3 bundled font families, #fullWeatherCanvas & #heroLyricsList, Electron #0e0e0e bg', () => {
    const cleanCss = stripCssComments(styleCss);
    assert.ok(
      !/\[data-theme\s*=\s*["']light["']\]/i.test(cleanCss),
      '[data-theme="light"] must be completely removed from public/style.css'
    );
    assert.ok(cleanCss.includes('Fusion Pixel 12px'), 'Fusion Pixel 12px must be configured in public/style.css');
    assert.ok(cleanCss.includes('GNU Unifont'), 'GNU Unifont must be configured in public/style.css');
    assert.ok(cleanCss.includes('Maple Mono CN'), 'Maple Mono CN must be configured in public/style.css');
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

  // MINI-SLIMBAR-01: Scoped mobile .keybank-b, compact 540×300 Mini mode & 540×38 Slimbar mode + canvas suspension
  await test('MINI-SLIMBAR-01: Scoped mobile .keybank-b, 540×300 Mini & 540×38 Slimbar layout + 0% CPU canvas suspension', () => {
    const cleanCss = stripCssComments(styleCss);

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

    // Compact 540px Mini mode collapses 01/02 bays
    assert.ok(
      /body\.is-mini\s+\.clock-window\s*\{[^}]*display\s*:\s*none/i.test(cleanCss) ||
        /body\.is-mini\s+#seamHero\b[\s\S]*?display\s*:\s*none/i.test(cleanCss),
      'Compact Mini mode must collapse 01/02 hero & studio sections'
    );
    assert.ok(!/id\s*=\s*["']miniWidget["']/.test(indexHtml), 'Legacy 360px #miniWidget must be removed in favor of compact 540px Mini');
    assert.ok(/\bMINI_WIDTH\s*=\s*540\b/.test(mainJs), 'electron/main.js MINI_WIDTH must be 540');
    const miniHMatch = /\bMINI_HEIGHT\s*=\s*(\d+)/.exec(mainJs);
    assert.ok(miniHMatch && Number(miniHMatch[1]) >= 280 && Number(miniHMatch[1]) <= 320, 'electron/main.js MINI_HEIGHT must be in [280, 320]');

    // Top-docked 540×38 Slimbar mode
    assert.ok(/\bSLIMBAR_HEIGHT\s*=\s*38\b/.test(mainJs), 'electron/main.js SLIMBAR_HEIGHT must be 38');
    assert.ok(/\bSLIMBAR_DEFAULT_WIDTH\s*=\s*540\b/.test(mainJs), 'electron/main.js SLIMBAR_DEFAULT_WIDTH must be 540');
    assert.ok(/\bid\s*=\s*["']slimbarShell["']/.test(indexHtml), '#slimbarShell must exist in public/index.html');
    assert.ok(/\bid\s*=\s*["']slimbarModeBtn["']/.test(indexHtml), '#slimbarModeBtn must exist in public/index.html');
    assert.ok(/body\.is-slimbar\s+\.slimbar-shell\b[\s\S]*?height\s*:\s*38px/i.test(cleanCss), 'body.is-slimbar .slimbar-shell must enforce 38px height');
    assert.ok(/body\.is-slimbar\s+\.slimbar-shell\b[\s\S]*?-webkit-app-region\s*:\s*drag/i.test(cleanCss), 'body.is-slimbar .slimbar-shell must set -webkit-app-region: drag');
    assert.ok(/\.slimbar-controls\b[\s\S]*?-webkit-app-region\s*:\s*no-drag/i.test(cleanCss), 'Slimbar interactive controls must set -webkit-app-region: no-drag');
    assert.ok(/body\.is-slimbar\s+#fullWeatherCanvas\b[\s\S]*?display\s*:\s*none/i.test(cleanCss), 'body.is-slimbar must hide #fullWeatherCanvas');
    assert.ok(/body\.is-slimbar\s+#asciiShell\b[\s\S]*?display\s*:\s*none/i.test(cleanCss), 'body.is-slimbar must hide main #asciiShell');

    // Canvas suspension when hidden or in slimbar mode (0% background CPU)
    assert.ok(/coverMatrix\?\.setSuspended(?:\?\.)?\s*\(/.test(appJs), 'public/app.js must call coverMatrix.setSuspended(...)');
    assert.ok(/weatherFx\?\.setSuspended(?:\?\.)?\s*\(/.test(appJs), 'public/app.js must call weatherFx.setSuspended(...)');
    assert.ok(/fmTuner\?\.setSuspended(?:\?\.)?\s*\(/.test(appJs), 'public/app.js must call fmTuner.setSuspended(...)');
  });

  // OBSIDIAN-POLISH-01: Emergent ASCII chrome layering, transparent .a-band-inner, borderless #playPauseBtn
  await test('OBSIDIAN-POLISH-01: Emergent ASCII chrome over #fullWeatherCanvas (z 1 < 2), transparent .a-band-inner, borderless #playPauseBtn', () => {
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
    assert.ok(weatherZ < contentZ, 'Ambient Field-Fusion canvas must layer strictly behind .chassis-content');

    // .a-band-inner must stay transparent (no solid overlay scrim) with text-shadow for legibility
    const bandInnerDecls = collectDecls(/^\.a-band-inner$/);
    assert.ok(/\bbackground\s*:\s*transparent\b/i.test(bandInnerDecls), '.a-band-inner must remain background: transparent so weather canvas shows through');
    assert.ok(/\btext-shadow\s*:/i.test(bandInnerDecls), '.a-band-inner must provide subtle text-shadow over the weather canvas');

    // #playPauseBtn (.t-key.is-primary) is borderless & transparent at rest
    const primaryKeyDecls = collectDecls(/\.t-key\.is-primary$/);
    assert.ok(/\bborder(?:-color)?\s*:\s*(?:none|transparent)\b/i.test(primaryKeyDecls), '.t-key.is-primary must be borderless/transparent at rest');
    assert.ok(/\bbackground\s*:\s*transparent\b/i.test(primaryKeyDecls), '.t-key.is-primary must have transparent background at rest');

    // Legacy controls absent & .bracket-btn::after closing bracket intact
    assert.ok(!/id\s*=\s*["']clockAsciiDisplay["']/.test(indexHtml), 'Removed #clockAsciiDisplay must not exist');
    assert.ok(!/id\s*=\s*["']coverStyleSelect["']/.test(indexHtml), 'Removed #coverStyleSelect must not exist');
    assert.ok(!/id\s*=\s*["']heroCenterBar["']/.test(indexHtml), 'Removed #heroCenterBar must not exist');
    assert.ok(!/id\s*=\s*["']miniEq["']/.test(indexHtml), 'Removed #miniEq must not exist');
    assert.ok(
      !/\.bracket-btn::after\s*\{[^}]*content\s*:\s*["']["']/i.test(cleanCss),
      'Mobile/responsive CSS must NEVER overwrite .bracket-btn::after closing "]" bracket with empty content'
    );
  });

  // WEATHER-MOTION-01: Field-Fusion WeatherFxEngine animates smoothly & WaveformScrubber omits yellow outro cue
  await test('WEATHER-MOTION-01: WeatherFxEngine animates fog/field smoothly when enabled & WaveformScrubber has no yellow outro cue', () => {
    const WeatherFxEngine = require(path.join(ROOT, 'public/weather-fx.js'));
    const noopGrad = { addColorStop() {} };
    const noopCtx = {
      setTransform() {},
      clearRect() {},
      fillRect() {},
      fillText() {},
      save() {},
      restore() {},
      beginPath() {},
      arc() {},
      rect() {},
      roundRect() {},
      fill() {},
      createRadialGradient: () => noopGrad,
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
      assert.strictEqual(fx._shouldRun(), true, 'WeatherFxEngine must animate smoothly when enabled');
      assert.ok(fx.fogBands.length >= 10, 'Fog mode must seed visible drifting mist ribbons');
      const startXs = fx.fogBands.map((p) => p.x);
      for (let i = 1; i <= 15; i++) {
        fx._renderFrame(0.05);
      }
      const movedCount = fx.fogBands.filter((p, idx) => Math.abs(p.x - startXs[idx]) >= 0.005).length;
      assert.ok(
        movedCount >= Math.floor(fx.fogBands.length * 0.8),
        `Expected >= 80% of fog ribbons to drift steadily, only ${movedCount}/${fx.fogBands.length} moved`
      );
      fx.setWeather('off');
      assert.strictEqual(fx._shouldRun(), false, 'WeatherFxEngine must stop animating when set to off');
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

  // G1–G6 Mechanical Architectural Guards
  await test('G1-G6: Zero -15s hardcode, no early chat ducking, DEFAULT_SETTINGS allowlist, no stride sampling, no recentPlays.slice(-N)', () => {
    // G1: Prompts & brain must not hardcode 15-second outro cue
    for (const [name, src] of [
      ['server/brain.js', brainJsSrc],
      ['prompts/dj-persona.md', djPersonaMd],
    ]) {
      assert.ok(!/15\s*秒|15-second|最后\s*15/i.test(src), `G1 violation: hardcoded 15s cue found in ${name}`);
    }

    // G2: Frontend must not retain SEGUE_LEAD_S, in-outro, or outro cue marker
    assert.ok(!/\bSEGUE_LEAD_S\b/.test(appJs), 'G2 violation: SEGUE_LEAD_S found in public/app.js');
    assert.ok(!/in-outro/.test(appJs), 'G2 violation: in-outro found in public/app.js');
    assert.ok(!/\.in-outro\b/.test(styleCss), 'G2 violation: .in-outro found in public/style.css');
    assert.ok(!/主播串场\s*·\s*尾奏/.test(hardwareWidgetsJs), 'G2 violation: outro cue label found in hardware-widgets.js');

    // G3: sendChat must NOT eagerly duck music or play call-in chime before TTS playback
    const sendChatBody = extractFnBody(appJs, 'sendChat');
    assert.ok(!/\bduckMusicSmooth\s*\(/.test(sendChatBody), 'G3 violation: sendChat must not eagerly call duckMusicSmooth()');
    assert.ok(!/\bplayCallInChime\s*\(/.test(sendChatBody), 'G3 violation: sendChat must not call playCallInChime()');

    // G4: /api/settings derives allowed keys from Object.keys(state.DEFAULT_SETTINGS)
    assert.ok(
      /Object\.keys\(\s*state\.DEFAULT_SETTINGS\s*\)/.test(serverIndexJs),
      'G4 violation: /api/settings must derive allowed keys from Object.keys(state.DEFAULT_SETTINGS)'
    );

    // G5: server/brain.js must not use fixed-stride sampling or sampleSongsForPrompt
    assert.ok(!/\bi\s*\+=\s*stride\b/.test(brainJsSrc), 'G5 violation: fixed stride loop found in server/brain.js');
    assert.ok(!/\bsampleSongsForPrompt\b/.test(brainJsSrc), 'G5 violation: sampleSongsForPrompt found in server/brain.js');

    // G6: server/index.js & server/radio-engine.js must not use recentPlays.slice(-N)
    assert.ok(!/recentPlays\.slice\(\s*-/.test(serverIndexJs), 'G6 violation: recentPlays.slice(-N) found in server/index.js');
    assert.ok(!/recentPlays\.slice\(\s*-/.test(radioEngineJs), 'G6 violation: recentPlays.slice(-N) found in server/radio-engine.js');
  });

  // FONT-BUNDLE-01: All 3 bundled font families (4 WOFF2 files), SIL OFL licenses, @font-face, pixel smoothing & fonts.ready redraw
  await test('FONT-BUNDLE-01: All 3 bundled fonts (Fusion Pixel, GNU Unifont, Maple Mono CN) WOFF2, OFL licenses, @font-face & fonts.ready redraw', () => {
    const fontsDir = path.join(ROOT, 'public', 'fonts');
    const fontFiles = [
      { family: 'Fusion Pixel 12px', file: 'fusion-pixel-12px-monospaced-zh_hans.otf.woff2', weight: '400' },
      { family: 'GNU Unifont', file: 'unifont-18.0.02.woff2', weight: '400' },
      { family: 'Maple Mono CN', file: 'MapleMono-CN-Regular.woff2', weight: '400' },
      { family: 'Maple Mono CN', file: 'MapleMono-CN-Medium.woff2', weight: '500' },
    ];
    for (const { family, file, weight } of fontFiles) {
      const fullPath = path.join(fontsDir, file);
      assert.ok(fs.existsSync(fullPath), `Missing bundled font file: public/fonts/${file}`);
      const buf = fs.readFileSync(fullPath);
      assert.ok(buf.length > 100000, `Bundled font ${file} looks unexpectedly small (${buf.length} bytes)`);
      assert.strictEqual(buf.slice(0, 4).toString('ascii'), 'wOF2', `${file} must have valid WOFF2 magic header`);
      const escapedFile = file.replace(/\./g, '\\.');
      const faceRe = new RegExp(
        `@font-face\\s*\\{[^}]*font-family\\s*:\\s*["']${family}["'][^}]*url\\(["']\\/fonts\\/${escapedFile}["']\\)\\s*format\\(["']woff2["']\\)[^}]*font-weight\\s*:\\s*${weight}[^}]*font-style\\s*:\\s*normal[^}]*font-display\\s*:\\s*swap`,
        'i'
      );
      assert.ok(faceRe.test(styleCss), `public/style.css must declare @font-face for ${family} weight ${weight} (${file})`);
    }

    // Default preload points to Fusion Pixel 12px
    assert.ok(
      /rel\s*=\s*["']preload["'][^>]*href\s*=\s*["']\/fonts\/fusion-pixel-12px-monospaced-zh_hans\.otf\.woff2["']/i.test(indexHtml),
      'public/index.html must preload the default Fusion Pixel 12px font'
    );

    // Pixel rendering smoothing under fusion/unifont
    assert.ok(/-webkit-font-smoothing\s*:\s*none/i.test(styleCss), 'public/style.css must apply crisp pixel font smoothing for fusion/unifont');

    // Both SIL OFL 1.1 license files present
    for (const licenseFile of ['OFL.txt', 'OFL-FusionPixel.txt']) {
      const licPath = path.join(fontsDir, licenseFile);
      assert.ok(fs.existsSync(licPath), `Missing SIL OFL 1.1 license at public/fonts/${licenseFile}`);
      const licText = fs.readFileSync(licPath, 'utf8');
      assert.ok(/SIL OPEN FONT LICENSE Version 1\.1/i.test(licText), `public/fonts/${licenseFile} must contain SIL Open Font License 1.1`);
    }

    // document.fonts.ready redraws all canvases & ASCII chrome
    assert.ok(/document\.fonts\.ready/.test(appJs), 'public/app.js must redraw text canvases after document.fonts.ready');
    assert.ok(/asciiChrome\??\.refresh\s*\(/.test(appJs), 'public/app.js must refresh asciiChrome on font ready');
    assert.ok(/coverMatrix\?\.redraw/.test(appJs), 'public/app.js must invalidate & redraw coverMatrix on font ready');
    assert.ok(/waveformScrubber\?\.render/.test(appJs), 'public/app.js must redraw waveformScrubber on font ready');
    assert.ok(/fmTuner\?\.redraw/.test(appJs), 'public/app.js must redraw fmTuner on font ready');
    assert.ok(/weatherFx\?\.redraw/.test(appJs), 'public/app.js must redraw weatherFx on font ready');

    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assert.ok(
      Array.isArray(pkg.build?.files) && pkg.build.files.includes('public/**/*'),
      'package.json build.files must include public/**/* so bundled fonts ship in Windows builds'
    );
  });

  // PHASE3-UI-01: Sleep timer 7-point anti-revival lock, power-resume, countdown chip,
  // talkFrequency/memory/blocklist settings, playlist takeover exit & <25s skip feedback
  await test('PHASE3-UI-01: Sleep timer 7-point locks, onPowerResume, settings (talkFrequency/memory/blocklist), playlist exit & <25s skip feedback', () => {
    // 1. Sleep timer countdown chip & cancel DOM + slimbar sleep chip
    for (const id of [
      'sleepTimerChip',
      'sleepTimerChipText',
      'sleepTimerCancelBtn',
      'slimbarSleepChip',
      'playlistSessionBar',
      'playlistSessionLabel',
      'playlistExitBtn',
      'talkFrequencySelector',
      'memoryList',
      'memoryCountBadge',
      'clearMemoryBtn',
      'blocklistList',
      'blocklistCountBadge',
    ]) {
      assert.ok(new RegExp(`id\\s*=\\s*["']${id}["']`).test(indexHtml), `Expected Phase 3 DOM #${id} in public/index.html`);
    }

    // 2. 04 QUEUE rule right label must not duplicate the track count
    assert.ok(
      !/id="queueSectionRule"[^>]*data-right="0 首"/.test(indexHtml),
      '#queueSectionRule must not duplicate track count in index.html'
    );

    // 3. 7-point sleepStopped anti-revival lock checks
    const triggerBody = extractFnBody(appJs, 'triggerSleepStop');
    assert.ok(/appState\.sleepStopped\s*=\s*true/.test(triggerBody), 'Lock 1: triggerSleepStop must set appState.sleepStopped = true');
    assert.ok(/playSeq\s*\+=\s*1/.test(triggerBody), 'Lock 1: triggerSleepStop must increment playSeq');
    assert.ok(/rampMusicFade\(\s*0\s*,\s*4\.5\s*\)/.test(triggerBody), 'Lock 2: triggerSleepStop must ramp music fade to 0 over 4.5s');
    assert.ok(/stopped\s*:\s*true/.test(triggerBody), 'Lock 2: triggerSleepStop must notify server { stopped: true }');

    const restoreBody = extractFnBody(appJs, 'restoreMusicSmooth');
    assert.ok(/if\s*\(\s*appState\.sleepStopped\s*\)\s*return/.test(restoreBody), 'Lock 3: restoreMusicSmooth must guard appState.sleepStopped');

    const refillBody = extractFnBody(appJs, 'maybeRefillQueue');
    assert.ok(/if\s*\(\s*appState\.sleepStopped\s*\)\s*return/.test(refillBody), 'Lock 4: maybeRefillQueue must guard appState.sleepStopped');

    const endedBody = extractFnBody(appJs, 'handleTrackEnded');
    assert.ok(/if\s*\(\s*appState\.sleepStopped\s*\)\s*return/.test(endedBody), 'Lock 5: handleTrackEnded must guard appState.sleepStopped');
    assert.ok(/songsLeft/.test(endedBody) && /triggerSleepStop/.test(endedBody), 'Lock 5: handleTrackEnded must decrement songsLeft & trigger sleep stop');

    const playTrackBody = extractFnBody(appJs, 'playTrackAt');
    assert.ok(/if\s*\(\s*appState\.sleepStopped\s*\)\s*return/.test(playTrackBody), 'Lock 5: playTrackAt must guard appState.sleepStopped');

    const nextManualBody = extractFnBody(appJs, 'advanceNextManual');
    assert.ok(/appState\.sleepStopped/.test(nextManualBody), 'Lock 6: advanceNextManual must guard appState.sleepStopped');
    assert.ok(/reportEarlySkipFeedback/.test(nextManualBody), 'advanceNextManual must report <25s early skip feedback');

    const playDjBody = extractFnBody(appJs, 'playDjParts');
    assert.ok(/if\s*\(\s*appState\.sleepStopped\s*\)\s*return/.test(playDjBody), 'Lock 6: playDjParts must guard appState.sleepStopped');

    const connectBody = extractFnBody(appJs, 'connectEvents');
    assert.ok(/['"]hourly-check['"][\s\S]*?if\s*\(\s*appState\.sleepStopped\s*\)\s*return/.test(connectBody), 'Lock 6: hourly-check SSE must guard appState.sleepStopped');
    assert.ok(/['"]sleep-timer-updated['"]/.test(connectBody), 'SSE sleep-timer-updated must be wired');
    assert.ok(/['"]blocklist-updated['"]/.test(connectBody), 'SSE blocklist-updated must be wired');
    assert.ok(/['"]playlist-session-started['"][\s\S]*?data\.playlistSession/.test(connectBody), 'SSE playlist-session-started must unwrap data.playlistSession');
    assert.ok(/['"]playlist-session-ended['"]/.test(connectBody), 'SSE playlist-session-ended must be wired');

    const unlockBody = extractFnBody(appJs, 'armAutoplayUnlock');
    assert.ok(/if\s*\(\s*appState\.sleepStopped\s*\)/.test(unlockBody), 'armAutoplayUnlock unlockHandler must guard appState.sleepStopped');

    const pruneBody = extractFnBody(appJs, 'pruneBlockedFromQueue');
    assert.ok(/nextAfterCurIdx/.test(pruneBody), 'pruneBlockedFromQueue must preserve next unblocked track index after pruning earlier blocked items');

    assert.ok(/['"]slot-handover['"][\s\S]*?isSleepStopped/.test(programClientJs), 'Lock 6: program-client.js slot-handover SSE must guard app.isSleepStopped()');

    // Deadline check via Date.now() >= deadlineTs + onPowerResume + visibilitychange
    const deadlineBody = extractFnBody(appJs, 'checkSleepTimerDeadline');
    assert.ok(/Date\.now\(\)\s*>=\s*Number\(st\.deadlineTs\)|now\s*>=\s*Number\(st\.deadlineTs\)/.test(deadlineBody), 'checkSleepTimerDeadline must evaluate Date.now() >= deadlineTs');
    const desktopBridgeBody = extractFnBody(appJs, 'initDesktopBridge');
    assert.ok(/onPowerResume[\s\S]*?checkSleepTimerDeadline\s*\(/.test(desktopBridgeBody), 'initDesktopBridge onPowerResume must immediately evaluate checkSleepTimerDeadline()');

    // 4. Phase 3 endpoints wired cleanly
    assert.ok(/\/api\/radio\/sleep-timer/.test(appJs), 'public/app.js must sync /api/radio/sleep-timer');
    assert.ok(/\/api\/radio\/skip-feedback/.test(appJs), 'public/app.js must fire /api/radio/skip-feedback');
    assert.ok(/\/api\/playlist\/exit/.test(appJs), 'public/app.js must call /api/playlist/exit');
    assert.ok(/\/api\/memory/.test(appJs), 'public/app.js must fetch & manage /api/memory');
    assert.ok(/\/api\/blocklist\/track\//.test(appJs), 'public/app.js must unban tracks via /api/blocklist/track/:id');
    assert.ok(/\/api\/blocklist\/artist\//.test(appJs), 'public/app.js must unban artists via /api/blocklist/artist/:name');

    // 5. <25s early-skip guard
    const skipBody = extractFnBody(appJs, 'reportEarlySkipFeedback');
    assert.ok(/sec\s*>=\s*25|elapsedSec\s*>=\s*25/.test(skipBody), 'reportEarlySkipFeedback must strictly require elapsedSec > 0 && elapsedSec < 25');
  });

  // PUBLIC-H5-01: Desktop-only slimbar docking isolation & public shared H5 listener mode
  await test('PUBLIC-H5-01: Slimbar is strictly desktop-only on web H5; public listener modal, read-only locks & /api/hotline wired', () => {
    assert.ok(
      /<button\b[^>]*class="[^"]*\bdesktop-only\b[^"]*"[^>]*id="slimbarModeBtn"|<button\b[^>]*id="slimbarModeBtn"[^>]*class="[^"]*\bdesktop-only\b/.test(indexHtml),
      '#slimbarModeBtn must carry class desktop-only so web H5 never shows desktop top-docking slimbar'
    );
    const applyWinBody = extractFnBody(appJs, 'applyWindowModeUI');
    assert.ok(/!isDesktopClient\(\)/.test(applyWinBody), 'applyWindowModeUI must block slimbar when not running in desktop Electron');

    for (const id of ['listenerCountPill', 'listenerNameBtn', 'listenerJoinModal', 'listenerJoinForm', 'listenerJoinInput', 'listenerJoinSubmitBtn']) {
      assert.ok(new RegExp(`id\\s*=\\s*["']${id}["']`).test(indexHtml), `Expected public H5 DOM #${id} in public/index.html`);
    }
    for (const adminId of ['prevBtn', 'nextBtn', 'favBtn', 'authBtn', 'miniModeBtn', 'slimbarModeBtn', 'autoDriftBtn', 'specialBtn', 'retuneBtn', 'featureExitBtn', 'liveStripActionBtn', 'liveStripUndoBtn', 'playlistExitBtn', 'tunerPrevBtn', 'tunerNextBtn', 'generatePlanBtn']) {
      assert.ok(new RegExp(`id\\s*=\\s*["']${adminId}["']`).test(indexHtml), `Expected admin control #${adminId} to exist in public/index.html`);
      assert.ok(new RegExp(`body\\.is-listener\\s+#${adminId}\\b`).test(styleCss), `style.css must hide admin control #${adminId} under body.is-listener`);
    }
    assert.ok(/body\.is-listener\s+\.dock-actions/.test(styleCss) && /body\.is-listener\s+\.dock-sep/.test(styleCss), 'style.css must hide hotline dock admin actions & separator for body.is-listener');
    assert.ok(/body\.is-listener\s+#tunerAsciiCanvas/.test(styleCss), 'style.css must lock tuner canvas for body.is-listener');
    assert.ok(/\/api\/hotline/.test(appJs), 'public/app.js must submit audience hotlines via /api/hotline');
    assert.ok(/\/api\/live\/control/.test(appJs), 'public/app.js must sync admin controls via /api/live/control');
    assert.ok(/['"]live-state['"]/.test(appJs) && /['"]live-broadcast['"]/.test(appJs), 'public/app.js must subscribe to live-state and live-broadcast SSE events');
  });

  // PERF-LIVE-01: Live playback stability, stall recovery, smooth drift sync & on-demand Maple font loading
  await test('PERF-LIVE-01: Zero loadTrackLyrics call, stall recovery & smooth playbackRate sync, preload=auto & no Maple fallback under fusion/unifont', () => {
    assert.strictEqual(/\bloadTrackLyrics\s*\(/.test(appJs), false, 'Undefined loadTrackLyrics() call must never exist in public/app.js');
    assert.ok(/musicAudio\.addEventListener\(['"]waiting['"]/.test(appJs), 'musicAudio must handle waiting stall recovery');
    assert.ok(/musicAudio\.addEventListener\(['"]stalled['"]/.test(appJs), 'musicAudio must handle stalled recovery');
    assert.ok(/musicAudio\.playbackRate\s*=/.test(appJs), 'applyLiveSnapshot must use smooth playbackRate drift catch-up');
    assert.ok(/<audio\b[^>]*id="musicAudio"[^>]*preload="auto"/i.test(indexHtml), '#musicAudio must declare preload="auto"');
    const fusionBlock = styleCss.match(/html\[data-font="fusion"\]\s*\{[^}]+\}/)?.[0] || '';
    const unifontBlock = styleCss.match(/html\[data-font="unifont"\]\s*\{[^}]+\}/)?.[0] || '';
    assert.strictEqual(fusionBlock.includes('Maple Mono CN'), false, 'html[data-font="fusion"] must not trigger 11MB Maple Mono CN fallback download');
    assert.strictEqual(unifontBlock.includes('Maple Mono CN'), false, 'html[data-font="unifont"] must not trigger 11MB Maple Mono CN fallback download');
  });

  // SLIMBAR-HOTLINE-LORE-01: Hover-expanded slimbar drawer, live speech subtitle restore, audience hotline placeholders & band lore helpers
  await test('SLIMBAR-HOTLINE-LORE-01: Slimbar expands on hover with hotline input + special/retune, pops speech subtitles then restores lyrics, and wires band lore', () => {
    assert.ok(/\bSLIMBAR_EXPANDED_HEIGHT\s*=\s*86\b/.test(mainJs), 'electron/main.js must define SLIMBAR_EXPANDED_HEIGHT = 86');
    assert.ok(/setSlimbarExpanded/.test(preloadJs), 'electron/preload.js must expose setSlimbarExpanded');

    for (const id of ['slimbarDrawer', 'slimbarChatForm', 'slimbarChatInput', 'slimbarSendBtn', 'slimbarSpecialBtn', 'slimbarRetuneBtn']) {
      assert.ok(new RegExp(`id\\s*=\\s*["']${id}["']`).test(indexHtml), `Expected slimbar hotline DOM #${id} in public/index.html`);
    }
    assert.ok(/id="chatInput"[\s\S]{0,160}placeholder="[^"]*电台热线/.test(indexHtml), '#chatInput placeholder must evoke radio hotline audience feeling');
    assert.ok(/id="slimbarChatInput"[\s\S]{0,160}placeholder="[^"]*电台热线/.test(indexHtml), '#slimbarChatInput placeholder must evoke radio hotline audience feeling');

    const cleanCss = stripCssComments(styleCss);
    assert.ok(/body\.is-slimbar\.is-slimbar-expanded\s+\.slimbar-shell\b[\s\S]*?height\s*:\s*86px/i.test(cleanCss), 'Expanded slimbar shell must grow to 86px');
    assert.ok(/\.slimbar-drawer\b[\s\S]*?-webkit-app-region\s*:\s*no-drag/i.test(cleanCss), '.slimbar-drawer must set -webkit-app-region: no-drag');
    assert.ok(/body\.is-slimbar\[data-voice=["']speaking["']\]\s+\.slimbar-ticker/.test(cleanCss), 'Speaking slimbar must style popped subtitles');

    assert.ok(/function\s+setSlimbarExpanded\b/.test(appJs), 'public/app.js must implement setSlimbarExpanded');
    assert.ok(/function\s+scheduleSlimbarRestoreToSong\b/.test(appJs), 'public/app.js must restore song+lyrics after slimbar speech ends');
    assert.ok(/addEventListener\(\s*['"]mouseenter['"]/.test(appJs) && /addEventListener\(\s*['"]mouseleave['"]/.test(appJs), 'public/app.js must wire slimbar hover expand/collapse');
    assert.ok(/['"]slimbarChatForm['"]/.test(appJs), 'public/app.js must wire #slimbarChatForm hotline submission');

    const brainMod = require(path.join(ROOT, 'server/brain.js'));
    assert.strictEqual(typeof brainMod.pickRandomLoreCue, 'function', 'server/brain.js must export pickRandomLoreCue');
    assert.strictEqual(typeof brainMod.buildFeatureContinuityBlock, 'function', 'server/brain.js must export buildFeatureContinuityBlock');
  });

  // SLIMBAR-UX-01: Slimbar vertical centering, relative horizontal speech auto-scroll (even under reducedMotion), and magnetic edge snap
  await test('SLIMBAR-UX-01: Slimbar proportions, relative horizontal speech auto-scroll & magnetic edge snap', () => {
    const cleanCss = stripCssComments(styleCss);
    assert.ok(
      /body\.is-desktop\.is-slimbar:not\(\.is-slimbar-expanded\)\s+\.slimbar-shell\b[\s\S]*?height\s*:\s*100vh/i.test(cleanCss),
      'Desktop slimbar shell must fill 100vh to eliminate bottom dead gap under OS min-height'
    );
    assert.ok(
      /\.slimbar-ticker\b[\s\S]*?position\s*:\s*relative[\s\S]*?text-overflow\s*:\s*clip/i.test(cleanCss),
      '.slimbar-ticker must use position: relative and text-overflow: clip so horizontal scroll is not truncated by ellipsis'
    );

    const asciiTypeMod = require(path.join(ROOT, 'public/ascii-type.js'));
    assert.strictEqual(typeof asciiTypeMod.AsciiTypewriter.prototype.refreshScroll, 'function', 'AsciiTypewriter must expose refreshScroll()');

    // Simulate offsetParent !== _innerEl (200px left offset) and verify relative scroll under reducedMotion
    const fakeInner = { offsetLeft: 200, style: { transform: '' } };
    const fakeContainer = { clientWidth: 220 };
    const makeSpan = (relX, w = 14) => ({
      offsetParent: null,
      offsetLeft: 200 + relX,
      offsetWidth: w,
    });
    const typer = Object.create(asciiTypeMod.AsciiTypewriter.prototype);
    typer.mode = 'slimbar';
    typer.reducedMotion = true;
    typer.cursorState = 'typing';
    typer.container = fakeContainer;
    typer._innerEl = fakeInner;
    typer.spans = [makeSpan(40), makeSpan(240)];

    typer.headIndex = 0;
    typer._updateScroll();
    assert.strictEqual(fakeInner.style.transform, '', 'Short text at relX=40 inside 220px viewport must not scroll prematurely');

    typer.headIndex = 1;
    typer._updateScroll();
    assert.ok(
      /^translateX\(-\d+px\)$/.test(fakeInner.style.transform),
      `Long text at relX=240 inside 220px viewport must scroll horizontally even with reducedMotion=true, got "${fakeInner.style.transform}"`
    );

    assert.ok(/\bEDGE_SNAP_THRESHOLD_PX\s*=\s*\d+/.test(mainJs), 'electron/main.js must define EDGE_SNAP_THRESHOLD_PX');
    const snapFnMatch = /function\s+computeEdgeSnapBounds\s*\([\s\S]*?\n\}/.exec(mainJs);
    assert.ok(snapFnMatch, 'electron/main.js must define computeEdgeSnapBounds');
    const thresholdMatch = /const\s+EDGE_SNAP_THRESHOLD_PX\s*=\s*(\d+)/.exec(mainJs);
    const snapSandbox = { EDGE_SNAP_THRESHOLD_PX: Number(thresholdMatch[1]) };
    vm.runInNewContext(`${snapFnMatch[0]}; this.computeEdgeSnapBounds = computeEdgeSnapBounds;`, snapSandbox);
    const computeEdgeSnapBounds = snapSandbox.computeEdgeSnapBounds;

    const workArea = { x: 0, y: 0, width: 1920, height: 1040 };
    const rightSnap = computeEdgeSnapBounds({ x: 1365, y: 120, width: 540, height: 38 }, workArea);
    assert.ok(rightSnap && rightSnap.x === 1380 && rightSnap.y === 120, `Expected right-edge snap to x=1380, got ${JSON.stringify(rightSnap)}`);

    const leftTopSnap = computeEdgeSnapBounds({ x: 10, y: 10, width: 540, height: 38 }, workArea);
    assert.ok(leftTopSnap && leftTopSnap.x === 0 && leftTopSnap.y === 0, `Expected left-top snap to (0,0), got ${JSON.stringify(leftTopSnap)}`);

    const rightBottomSnap = computeEdgeSnapBounds({ x: 1370, y: 995, width: 540, height: 38 }, workArea);
    assert.ok(rightBottomSnap && rightBottomSnap.x === 1380 && rightBottomSnap.y === 1002, `Expected right-bottom snap to (1380,1002), got ${JSON.stringify(rightBottomSnap)}`);

    const midNoSnap = computeEdgeSnapBounds({ x: 500, y: 400, width: 540, height: 38 }, workArea);
    assert.strictEqual(midNoSnap, null, 'Center drag must not snap');

    // Verify reduced-motion never sets transform: none on .slimbar-ticker
    const rmBlocks = extractMediaBlocks(styleCss, /prefers-reduced-motion\s*:\s*reduce/);
    for (const block of rmBlocks) {
      for (const rule of parseCssRules(block.body)) {
        if (rule.selectors.some((s) => /\.slimbar-ticker\b/.test(s))) {
          assert.ok(
            !/\btransform\s*:\s*none\b/i.test(rule.body),
            'prefers-reduced-motion must NOT set transform: none on .slimbar-ticker (breaks horizontal speech scroll)'
          );
        }
      }
    }

    assert.ok(
      /ResizeObserver[\s\S]{0,160}slimbarTicker[\s\S]{0,160}refreshScroll|slimbarTicker[\s\S]{0,240}ResizeObserver[\s\S]{0,160}refreshScroll/.test(appJs),
      'public/app.js must observe #slimbarTicker resize to recalculate horizontal scroll in real time'
    );
    assert.ok(/function\s+applyWindowPosition\b/.test(mainJs) && /setPosition\s*\(/.test(mainJs), 'electron/main.js must use setPosition() for edge snapping');
    assert.ok(/suppressProgrammaticEventUntil/.test(mainJs), 'electron/main.js must guard async programmatic resize/move events');
    assert.ok(/mainWindow\.on\(\s*['"]move['"][\s\S]{0,200}scheduleTopSnapCheck/.test(mainJs), 'electron/main.js must schedule edge-snap fallback on move');
  });

  // MOBILE-IOS-H5-01: iOS/WeChat audio pass-through, MediaSession, safe areas, input zoom, drawer bracket & autoplay unlock
  await test('MOBILE-IOS-H5-01: iOS/WeChat native audio, MediaSession, safe-area 100dvh, >=16px inputs, drawer bracket & silent join', () => {
    assert.ok(/viewport-fit=cover/i.test(indexHtml), 'index.html viewport must include viewport-fit=cover');
    assert.ok(/name=["']theme-color["']/i.test(indexHtml), 'index.html must include meta theme-color');
    assert.ok(/name=["']apple-mobile-web-app-capable["']/i.test(indexHtml), 'index.html must include apple-mobile-web-app-capable');
    assert.ok(
      /<button\b[^>]*class="[^"]*\bdesktop-only\b[^"]*"[^>]*id="miniModeBtn"|<button\b[^>]*id="miniModeBtn"[^>]*class="[^"]*\bdesktop-only\b/.test(indexHtml),
      '#miniModeBtn must carry class desktop-only so non-Electron web browsers hide desktop-only window modes'
    );

    const cleanCss = stripCssComments(styleCss);
    assert.ok(/height\s*:\s*100dvh/i.test(cleanCss), 'style.css must declare height: 100dvh');
    assert.ok(/env\(\s*safe-area-inset-top\b/.test(cleanCss), 'style.css must apply env(safe-area-inset-top)');
    assert.ok(/env\(\s*safe-area-inset-bottom\b/.test(cleanCss), 'style.css must apply env(safe-area-inset-bottom)');

    const mobileBlocks = extractMediaBlocks(styleCss, /max-width\s*:\s*580px/);
    let saw16pxInput = false;
    for (const block of mobileBlocks) {
      for (const rule of parseCssRules(block.body)) {
        if (rule.selectors.some((s) => /\.drawer-tab::after\b/.test(s))) {
          assert.fail('Mobile @media must NOT override .drawer-tab::after (clobbers active "]" bracket)');
        }
        if (
          rule.selectors.some((s) => /\binput\b|#chatInput\b/.test(s)) &&
          /font-size\s*:\s*1[6-9]px/i.test(rule.declarations)
        ) {
          saw16pxInput = true;
        }
      }
    }
    assert.ok(saw16pxInput, '@media (max-width: 580px) must set text input font-size >= 16px to prevent iOS Safari auto-zoom');

    const small460Blocks = extractMediaBlocks(styleCss, /max-width\s*:\s*460px/);
    for (const block of small460Blocks) {
      for (const rule of parseCssRules(block.body)) {
        if (rule.selectors.some((s) => /\.hero-lyrics-pane\b/.test(s))) {
          assert.ok(
            !/max-height\s*:\s*122px/i.test(rule.declarations),
            '<=460px .hero-lyrics-pane must not clip lyrics at max-height: 122px'
          );
        }
      }
    }

    assert.ok(/MicroMessenger/i.test(audioGraphJs) && /iP\(\?:hone\|od\|ad\)|iPhone/i.test(audioGraphJs), 'audio-graph.js must detect iOS/iPadOS & WeChat WKWebView');
    assert.ok(/cancelAndHoldAtTime/.test(audioGraphJs), 'audio-graph.js must prefer cancelAndHoldAtTime');
    assert.ok(/targetVolume/.test(audioGraphJs) && /targetFade/.test(audioGraphJs), 'audio-graph.js must track targetVolume/targetFade for route handoff');

    assert.ok(/navigator\.mediaSession/.test(appJs) && /new\s+MediaMetadata\s*\(/.test(appJs), 'app.js must wire navigator.mediaSession and MediaMetadata');
    const msBody = extractFnBody(appJs, 'syncMediaSessionHandlers');
    assert.ok(/isPublicListener\(\)/.test(msBody) && /nexttrack['"]\s*,\s*null/.test(msBody), 'syncMediaSessionHandlers must clear nexttrack/previoustrack/seekto for public listeners');

    const unlockBody = extractFnBody(appJs, 'armAutoplayUnlock');
    assert.ok(/['"]click['"]/.test(unlockBody) && /['"]touchend['"]/.test(unlockBody) && /WeixinJSBridgeReady/.test(unlockBody), 'armAutoplayUnlock must listen to click, touchend, keydown & WeixinJSBridgeReady');
    assert.ok(/#listenerJoinModal/.test(unlockBody), 'armAutoplayUnlock must ignore clicks inside #listenerJoinModal');
    assert.ok(/applyLiveSnapshot\([\s\S]{0,80}forceAudioSync\s*:\s*true/.test(unlockBody), 'armAutoplayUnlock must re-align public live timeline on unlock');
    assert.ok(/listenerJoinSilentBtn[\s\S]{0,280}disarmAutoplayUnlock[\s\S]{0,200}musicAudio\.pause\(\)[\s\S]{0,120}ttsAudio\.pause\(\)/.test(appJs), '#listenerJoinSilentBtn must pause music & TTS and clear pendingAutoplay');
  });

  // LIVE-SYNC-RECOVERY-01: bootId reset, monotonic drift sync, live-sync SSE, iOS seekable & reconnect self-healing
  await test('LIVE-SYNC-RECOVERY-01: bootId revision reset, 5s drift sync, live-sync SSE, iOS seekable & backoff reconnect recovery', () => {
    const snapBody = extractFnBody(appJs, 'applyLiveSnapshot');
    assert.ok(/live\.bootId/.test(snapBody) && /appState\.liveRevision\s*=\s*-1/.test(snapBody), 'applyLiveSnapshot must reset liveRevision on bootId change');
    assert.ok(/isTimeSeekable\s*\(\s*musicAudio/.test(snapBody), 'applyLiveSnapshot must check seekable ranges before setting didInitialSeek = true (iOS fix)');

    const targetBody = extractFnBody(appJs, 'computeLiveTargetSec');
    assert.ok(/monoNowMs\s*\(/.test(targetBody) && /serverNowMs/.test(targetBody), 'computeLiveTargetSec must calibrate using monotonic clock & serverNowMs');

    const connectBody = extractFnBody(appJs, 'connectEvents');
    assert.ok(/['"]live-sync['"]/.test(connectBody), 'connectEvents must subscribe to SSE live-sync');
    assert.ok(/['"]live-session['"]/.test(connectBody), 'connectEvents must capture connToken from SSE live-session');
    assert.ok(/es\.onopen\s*=/.test(connectBody) && /resyncLiveFromServer/.test(connectBody), 'SSE reconnect onopen must resync /api/live or /api/state');
    assert.ok(/addEventListener\(\s*['"]online['"]/.test(appJs), 'app.js must resync on window online event');
    assert.ok(/scheduleLiveResyncBackoff/.test(appJs), 'Stall/error recovery must perform exponential backoff /api/live resync');
    assert.ok(/reconcileLivePlaybackDrift\s*\(/.test(appJs), 'timeupdate & live-sync must run drift reconciliation');
  });

  // READONLY-BANDWIDTH-01: Read-only isolation, localStorage listener prefs, no 11MB maple force-download & bug fixes
  await test('READONLY-BANDWIDTH-01: Public read-only isolation, local listener prefs, no maple force-download & zero duplicate station-drifted', () => {
    const cleanCss = stripCssComments(styleCss);
    assert.strictEqual(/\.plan-slot-actions\b/.test(cleanCss), false, 'Fake .plan-slot-actions class must be replaced by real plan action classes');
    assert.ok(/body\.is-listener\s+\.slot-action-btn\b/.test(cleanCss) && /body\.is-listener\s+\.slot-special-btn\b/.test(cleanCss), 'style.css must hide .slot-action-btn & .slot-special-btn under body.is-listener');
    for (const sel of ['.plan-track-row', '.queue-peek-item', '.hero-lyric-row', '.track-tile']) {
      assert.ok(new RegExp(`body\\.is-listener\\s+\\${sel}\\b`).test(cleanCss), `style.css must disable interactive state on ${sel} under body.is-listener`);
    }

    assert.ok(/isListenerReadOnly/.test(programClientJs), 'program-client.js must enforce listener read-only guards');
    assert.strictEqual(/['"]station-drifted['"]/.test(programClientJs), false, 'Duplicate station-drifted listener must be removed from program-client.js');

    const persistBody = extractFnBody(appJs, 'scheduleSettingsPersist');
    assert.ok(/if\s*\(\s*isPublicListener\(\)\s*\)[\s\S]{0,120}saveListenerLocalPrefs/.test(persistBody), 'Public listeners must persist volume/layout locally without POST /api/settings');

    assert.ok(/MODAL_Z_ORDER\s*=\s*\[[^\]]*['"]listenerJoinModal['"]/.test(appJs), 'listenerJoinModal must be in MODAL_Z_ORDER for Esc/shortcut blocking');
    const accessBody = extractFnBody(appJs, 'applyAccessModeUI');
    assert.ok(/removeAttribute\(\s*['"]tabindex['"]\s*\)/.test(accessBody), 'applyAccessModeUI must remove tabindex on tuner/scrubber in read-only listener mode');

    const loadBody = extractFnBody(appJs, 'loadState');
    assert.ok(/isPublicListener\(\)[\s\S]{0,200}loadListenerLocalPrefs/.test(loadBody), 'loadState must isolate public listener font/prefs so admin maple font never forces 11MB download');
    assert.strictEqual(/\bappState\.fontFamily\b|\bappState\.accentColor\b/.test(appJs), false, 'Stale appState.fontFamily / appState.accentColor reads must be replaced with appState.settings.*');
  });

  // AUDIO-PERF-READABILITY-01: Ducking race fix, CSS vars, 0% idle tuner CPU, 4fps paused weather, memory caps & QR leak fix
  await test('AUDIO-PERF-READABILITY-01: Ducking race fix, --bg-soft/--line-soft, 0% idle tuner, paused weather 4fps, memory caps & QR guard', () => {
    const cleanCss = stripCssComments(styleCss);
    assert.ok(/--bg-soft\s*:/.test(cleanCss) && /--line-soft\s*:/.test(cleanCss), 'style.css :root must define --bg-soft and --line-soft for memory/blocklist panels');

    const playTrackBody = extractFnBody(appJs, 'playTrackAt');
    assert.ok(/await\s+musicAudio\.play\(\)[\s\S]{0,300}isAnyVoicePlaying\(\)/.test(playTrackBody), 'playTrackAt must check isAnyVoicePlaying() after play() resolves to prevent stuck 30% ducking');

    const playDjBody = extractFnBody(appJs, 'playDjParts');
    assert.ok(/noAudioSeq\s*!==\s*speechSeq\s*\|\|\s*appState\.sleepStopped/.test(playDjBody), 'playDjParts no-TTS onMidpoint timer must guard speechSeq & sleepStopped');

    const finishDjBody = extractFnBody(appJs, 'finishDjSpeech');
    assert.ok(/maybeConsumePendingManualIntro/.test(finishDjBody), 'finishDjSpeech must consume pendingManualIntroKey when voice finishes');

    const qrBody = extractFnBody(appJs, 'startQrLogin');
    assert.ok(/qrLoginSeq/.test(qrBody), 'startQrLogin must use sequence guard against concurrent/closed-modal timer leaks');

    const desktopBody = extractFnBody(appJs, 'initDesktopBridge');
    assert.ok(/onPowerResume[\s\S]{0,260}resumeAudioGraph\s*\(/.test(desktopBody), 'onPowerResume must call resumeAudioGraph() and refresh SSE/weather');

    assert.strictEqual(/\bfunction\s+syncWeatherGeometry\b/.test(appJs), false, 'Dead syncWeatherGeometry() must be removed from public/app.js');
    assert.ok(/function\s+pruneSessionMemory\b/.test(appJs), 'app.js must implement sliding-window pruneSessionMemory()');
    const applyMsgBody = extractFnBody(appJs, 'applyServerMessages');
    assert.ok(
      /nextMessages\.length\s*>\s*prevLen/.test(applyMsgBody) &&
        !/messages\.length\s*-\s*prevLen/.test(applyMsgBody),
      'applyServerMessages must compute unread delta from truncated nextMessages rather than raw messages.length'
    );
    assert.ok(/function\s+isRecentRelevantDjMessage\b/.test(appJs), 'app.js must guard stale historical DJ messages on cold/public wake');

    assert.strictEqual(/BORDER_POLL_INTERVAL_MS/.test(weatherFxJs), false, 'WeatherFxEngine must not poll getBoundingClientRect() inside RAF');
    assert.ok(/PAUSED_FRAME_INTERVAL_MS\s*=\s*250/.test(weatherFxJs), 'WeatherFxEngine must throttle paused idle rendering to ~4 FPS');

    // Runtime check: MechanicalFmTuner stops RAF (0% idle CPU) when stationary & locked
    const hw = require(path.join(ROOT, 'public/hardware-widgets.js'));
    const noopCtx = {
      setTransform() {}, clearRect() {}, fillRect() {}, fillText() {}, save() {}, restore() {},
      beginPath() {}, stroke() {}, fill() {}, measureText: () => ({ width: 40 }),
    };
    const fakeCanvas = {
      width: 472, height: 68, clientWidth: 472, clientHeight: 68, style: {},
      getContext: () => noopCtx,
      getBoundingClientRect: () => ({ width: 472, height: 68 }),
      getClientRects: () => [{ width: 472, height: 68 }],
      addEventListener() {}, removeEventListener() {}, setAttribute() {},
    };
    const tuner = new hw.MechanicalFmTuner(fakeCanvas);
    assert.strictEqual(tuner._shouldRun(), false, 'Stationary locked MechanicalFmTuner must not run RAF loop (0% idle CPU)');
    tuner.setBusy(true);
    assert.strictEqual(tuner._shouldRun(), true, 'Busy MechanicalFmTuner must animate');
    tuner.setBusy(false);
    assert.strictEqual(tuner._shouldRun(), false, 'Settled MechanicalFmTuner must stop RAF again');
    tuner.destroy();
  });

  // LISTENER-UX-HOTFIX-01: Full-width listener tuner grid & crisp full-text ON-AIR reveal in silent/standby mode
  await test('LISTENER-UX-HOTFIX-01: body.is-listener .tuner-aperture uses full-width 1-col grid & silent/standby ON-AIR reveals full text without dim ghosts', () => {
    const cleanCss = stripCssComments(styleCss);

    assert.ok(
      /body\.is-listener\s+\.tuner-aperture\s*\{[^}]*grid-template-columns\s*:\s*(?:minmax\(\s*0\s*,\s*1fr\s*\)|1fr)/i.test(cleanCss),
      'body.is-listener .tuner-aperture must collapse to a single full-width column when prev/next step buttons are hidden'
    );
    assert.ok(
      /#tunerAsciiCanvas\s*,\s*\.tuner-ascii-canvas\s*\{[^}]*min-width\s*:\s*0/i.test(cleanCss),
      '#tunerAsciiCanvas / .tuner-ascii-canvas must declare min-width: 0 for grid/flex safety'
    );
    const accessBody = extractFnBody(appJs, 'applyAccessModeUI');
    assert.ok(
      /fmTuner\?\.redraw\?\.\s*\(/.test(accessBody),
      'applyAccessModeUI must redraw fmTuner after toggling body.is-listener so canvas resizes to full width'
    );

    assert.ok(
      /\.ascii-ch\.is-hidden\s*\{[^}]*text-shadow\s*:\s*none/i.test(cleanCss),
      '.ascii-ch.is-hidden must clear text-shadow so unrevealed chars never cast dark ghost shadows'
    );
    assert.ok(
      /\.ascii-ch\.is-decoding\s*\{[^}]*text-shadow\s*:\s*none/i.test(cleanCss),
      '.ascii-ch.is-decoding must clear text-shadow'
    );

    const stopDjBody = extractFnBody(appJs, 'stopDjSpeech');
    assert.ok(
      /revealText/.test(stopDjBody) && /setTyperStatic\s*\(\s*stripTyper/.test(stopDjBody) && /stripTyper\?\.revealAll\s*\(\s*\)/.test(stopDjBody),
      'stopDjSpeech must reveal full broadcast text instead of leaving ON-AIR frozen half-typed'
    );

    const finishDjBody = extractFnBody(appJs, 'finishDjSpeech');
    assert.ok(
      /else\s*\{[\s\S]{0,180}stripTyper\?\.revealAll\s*\(\s*\)/.test(finishDjBody),
      'finishDjSpeech({ markComplete: false }) must reveal stripTyper instead of freezing partial text'
    );

    const playDjBody = extractFnBody(appJs, 'playDjParts');
    assert.ok(
      /appState\.listenerMuted/.test(playDjBody),
      'playDjParts must render full text statically when listenerMuted is true'
    );
    assert.ok(
      /NotAllowedError[\s\S]{0,240}stripTyper\?\.revealAll\s*\(\s*\)/.test(playDjBody),
      'playDjParts NotAllowedError standby branch must reveal stripTyper cleanly'
    );

    const tickBody = extractFnBody(appJs, 'syncSpeechTypewritersTick');
    assert.ok(
      /appState\.listenerMuted/.test(tickBody) && /pendingAutoplay\?\.dj/.test(tickBody),
      'syncSpeechTypewritersTick must not freeze half-typed text while listenerMuted or waiting for autoplay unlock'
    );
  });

  // OCEAN-FX-01: Full-screen ASCII ocean modes (ocean_tide / ocean_cross) with restrained Klein-blue foam accents
  await test('OCEAN-FX-01: ocean_tide & ocean_cross render full-screen ASCII waves, restrained Klein-blue foam, border splash & option parity', () => {
    const WeatherFxEngine = require(path.join(ROOT, 'public/weather-fx.js'));
    const stateMod = require(path.join(ROOT, 'server/state.js'));

    // Normalization & parity across state, HTML select, and engine (without regressing cloudy or natural weather phrases)
    assert.strictEqual(WeatherFxEngine.normalizeKind('ocean_tide'), 'ocean_tide');
    assert.strictEqual(WeatherFxEngine.normalizeKind('ocean_cross'), 'ocean_cross');
    assert.strictEqual(WeatherFxEngine.normalizeKind('阴'), 'cloudy');
    assert.strictEqual(WeatherFxEngine.normalizeKind('冷暖空气交汇，阴天'), 'cloudy');
    assert.ok(stateMod.VALID_WEATHER_FX.has('ocean_tide'), 'server/state.js VALID_WEATHER_FX must include ocean_tide');
    assert.ok(stateMod.VALID_WEATHER_FX.has('ocean_cross'), 'server/state.js VALID_WEATHER_FX must include ocean_cross');
    assert.ok(stateMod.VALID_WEATHER_FX.has('clear'), 'server/state.js VALID_WEATHER_FX must include clear');
    assert.ok(/<option\s+value="ocean_tide"/.test(indexHtml), 'public/index.html must expose ocean_tide option');
    assert.ok(/<option\s+value="ocean_cross"/.test(indexHtml), 'public/index.html must expose ocean_cross option');

    // openProfileModal must derive select allowlist dynamically from <select> options (no stale hardcoded set)
    const profileModalBody = extractFnBody(appJs, 'openProfileModal');
    assert.ok(
      /fxSelect\.options|weatherFxOverrideSelect[\s\S]{0,200}\.options/.test(profileModalBody),
      'openProfileModal must read valid weatherFxOverride values dynamically from select options'
    );

    const noopGrad = { addColorStop() {} };
    let drawnCells = 0;
    let kleinCells = 0;
    let maxKleinAlpha = 0;
    const mockCtx = {
      fillStyle: '',
      font: '',
      textAlign: '',
      textBaseline: '',
      globalCompositeOperation: 'source-over',
      setTransform() {},
      clearRect() {},
      fillRect() {},
      fillText() {
        drawnCells += 1;
        const m = /^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([\d.]+)/.exec(String(this.fillStyle));
        if (m && Number(m[3]) >= 245 && Number(m[1]) <= 120) {
          kleinCells += 1;
          const a = Number(m[4]);
          if (a > maxKleinAlpha) maxKleinAlpha = a;
        }
      },
      save() {},
      restore() {},
      beginPath() {},
      arc() {},
      fill() {},
      createRadialGradient: () => noopGrad,
    };
    const fakeCanvas = {
      width: 540,
      height: 690,
      clientWidth: 540,
      clientHeight: 690,
      getContext: () => mockCtx,
      getBoundingClientRect: () => ({ width: 540, height: 690 }),
    };

    const prevRaf = global.requestAnimationFrame;
    const prevCancel = global.cancelAnimationFrame;
    global.requestAnimationFrame = () => 1;
    global.cancelAnimationFrame = () => {};
    try {
      const fx = new WeatherFxEngine(fakeCanvas, {
        kind: 'ocean_tide',
        intensity: 2,
        borderRectsProvider: () => [{ x: 16, y: 110, w: 508, h: 420 }],
      });
      fx.setPlaying(true);

      for (const mode of ['ocean_tide', 'ocean_cross']) {
        drawnCells = 0;
        kleinCells = 0;
        maxKleinAlpha = 0;
        fx.setWeather(mode);
        assert.strictEqual(fx._shouldRun(), true, `${mode} must animate when enabled`);
        for (let i = 0; i < 12; i++) fx._renderFrame(0.05);
        assert.ok(drawnCells > 800, `${mode} must draw dense full-screen ASCII waves (got ${drawnCells})`);
        const blueRatio = kleinCells / drawnCells;
        assert.ok(
          kleinCells > 0 && blueRatio <= 0.22,
          `${mode} must render restrained Klein-blue crest accents (got ${kleinCells}/${drawnCells} = ${(blueRatio * 100).toFixed(1)}%)`
        );
        assert.ok(
          maxKleinAlpha <= 0.62,
          `${mode} decorative Klein-blue foam alpha must stay <= 0.62 so foreground UI signals dominate (got ${maxKleinAlpha})`
        );
      }

      // Click ripple spawns ocean spray droplets and leaving ocean mode clears them
      fx.triggerClickRipple(260, 420, 540, 690);
      assert.ok(fx.oceanSprays.length >= 8, 'Clicking ocean canvas must spawn ocean spray droplets');
      fx.setWeather('fog');
      assert.strictEqual(fx.oceanSprays.length, 0, 'Switching away from ocean mode must clear oceanSprays');

      // Switching from active storm + sparks into paused ocean must clear storm/sparks so 4 FPS idle works
      fx.setWeather('storm');
      fx.triggerClickRipple(120, 200, 540, 690);
      assert.ok(fx.sparks.length > 0 && (fx.flashEnergy > 0 || fx.boltTTL > 0));
      fx.setPlaying(false);
      fx.setWeather('ocean_tide');
      fx.ripples.length = 0;
      fx.oceanSprays.length = 0;
      assert.strictEqual(fx.sparks.length, 0, 'Entering ocean mode must clear legacy click sparks');
      assert.strictEqual(fx.flashEnergy, 0, 'Entering ocean mode must reset storm flashEnergy');
      assert.strictEqual(fx.boltTTL, 0, 'Entering ocean mode must reset storm boltTTL');
      for (let i = 0; i < 10; i++) fx._renderFrame(0.25);
      assert.strictEqual(fx.oceanSprays.length, 0, 'Paused ocean must not spontaneously spawn sprays');
      assert.strictEqual(fx._isActiveCadence(), false, 'Paused ocean without interaction must stay at 4 FPS cadence');

      fx.setSuspended(true);
      assert.strictEqual(fx._shouldRun(), false, 'Suspended ocean must halt animation (0% background CPU)');
      fx.destroy();
    } finally {
      global.requestAnimationFrame = prevRaf;
      global.cancelAnimationFrame = prevCancel;
    }
  });

  // VOICE-ASSETS-UI-01: Voice assets cache card DOM, !isPublicListener() guard, two-stage clear confirmation & zero alert/confirm
  await test('VOICE-ASSETS-UI-01: Voice assets cache panel DOM, !isPublicListener() stats guard, two-stage 4s armed clear & zero alert/confirm', () => {
    const requiredIds = [
      'voiceAssetsPanel',
      'voiceAssetsSizeBadge',
      'voiceAssetsSummary',
      'voiceAssetsNote',
      'clearStingersBtn',
      'clearVoiceAssetsBtn',
    ];
    for (const id of requiredIds) {
      assert.ok(new RegExp(`id\\s*=\\s*["']${id}["']`).test(indexHtml), `Expected #${id} in public/index.html`);
    }

    const manageGridIdx = indexHtml.indexOf('class="p3-manage-grid"');
    const panelIdx = indexHtml.indexOf('id="voiceAssetsPanel"');
    assert.ok(manageGridIdx !== -1 && panelIdx > manageGridIdx, '#voiceAssetsPanel must sit below .p3-manage-grid in settings modal');
    assert.ok(
      /<section\b[^>]*class="[^"]*\bp3-manage-panel\b[^"]*"[^>]*id="voiceAssetsPanel"|<section\b[^>]*id="voiceAssetsPanel"[^>]*class="[^"]*\bp3-manage-panel\b/.test(indexHtml),
      '#voiceAssetsPanel must reuse .p3-manage-panel Obsidian styling'
    );

    const openProfileBody = extractFnBody(appJs, 'openProfileModal');
    assert.ok(
      /if\s*\(\s*!isPublicListener\(\)\s*\)\s*(?:\{[\s\S]{0,160})?loadVoiceAssetsStats\s*\(/.test(openProfileBody),
      'openProfileModal must guard loadVoiceAssetsStats() with !isPublicListener()'
    );

    const loadStatsBody = extractFnBody(appJs, 'loadVoiceAssetsStats');
    assert.ok(/if\s*\(\s*isPublicListener\(\)\s*\)\s*return/.test(loadStatsBody), 'loadVoiceAssetsStats must guard isPublicListener()');
    assert.ok(/\/api\/voice-assets\/stats/.test(loadStatsBody), 'loadVoiceAssetsStats must fetch /api/voice-assets/stats');

    const renderStatsBody = extractFnBody(appJs, 'renderVoiceAssetsStats');
    assert.ok(/voiceAssetsSizeBadge/.test(renderStatsBody), 'renderVoiceAssetsStats must update #voiceAssetsSizeBadge');
    assert.ok(/voiceAssetsSummary/.test(renderStatsBody), 'renderVoiceAssetsStats must update #voiceAssetsSummary');

    const clearAssetsBody = extractFnBody(appJs, 'clearVoiceAssets');
    assert.ok(/isPublicListener\(\)/.test(clearAssetsBody), 'clearVoiceAssets must guard isPublicListener()');
    assert.ok(/\/api\/voice-assets\?scope=/.test(clearAssetsBody), 'clearVoiceAssets must call DELETE /api/voice-assets?scope=');
    assert.ok(/method\s*:\s*['"]DELETE['"]/.test(clearAssetsBody), 'clearVoiceAssets must use HTTP DELETE');

    assert.ok(
      /\$\(['"]clearStingersBtn['"]\)\?\.addEventListener\(\s*['"]click['"][\s\S]{0,260}clearVoiceAssets\(\s*['"]stingers['"]\s*\)/.test(appJs),
      '#clearStingersBtn must trigger clearVoiceAssets("stingers")'
    );
    assert.ok(
      /\$\(['"]clearVoiceAssetsBtn['"]\)\?\.addEventListener\(\s*['"]click['"][\s\S]{0,360}dataset\.armed[\s\S]{0,240}clearVoiceAssets\(\s*['"]all['"]\s*\)/.test(appJs),
      '#clearVoiceAssetsBtn must enforce two-stage dataset.armed check before calling clearVoiceAssets("all")'
    );

    const armBody = extractFnBody(appJs, 'armClearVoiceAssetsBtn');
    assert.ok(/dataset\.armed\s*=\s*['"]1['"]/.test(armBody), 'armClearVoiceAssetsBtn must set dataset.armed = "1"');
    assert.ok(/再次点击确认清空/.test(armBody), 'armClearVoiceAssetsBtn must switch label to 再次点击确认清空');
    assert.ok(/setTimeout\s*\([\s\S]{0,200}(?:VOICE_ASSETS_CONFIRM_MS|4000)/.test(armBody), 'armClearVoiceAssetsBtn must auto-reset after 4000ms');
    assert.ok(/\bVOICE_ASSETS_CONFIRM_MS\s*=\s*4000\b/.test(appJs), 'VOICE_ASSETS_CONFIRM_MS must be 4000ms');

    const closeModalBody = extractFnBody(appJs, 'closeModal');
    assert.ok(
      /id\s*===\s*['"]profileModal['"][\s\S]{0,240}resetClearVoiceAssetsArm\s*\(/.test(closeModalBody),
      'closeModal("profileModal") must clean up and reset armed clear state'
    );

    assert.strictEqual(/\b(?:alert|confirm)\s*\(/.test(appJs), false, 'public/app.js must not use blocking alert() or confirm()');

    const cleanCss = stripCssComments(styleCss);
    assert.ok(/#voiceAssetsPanel\b/.test(cleanCss), 'public/style.css must style #voiceAssetsPanel');
    assert.ok(/#clearVoiceAssetsBtn\[data-armed=["']1["']\]/.test(cleanCss), 'public/style.css must style armed #clearVoiceAssetsBtn state');
    assert.ok(/body\.is-listener\s+#voiceAssetsPanel\b/.test(cleanCss), 'public/style.css must hide #voiceAssetsPanel for body.is-listener');
  });

  // VOICE-ASSETS-SYNC-UI-01: Private cloud sync button DOM, syncConfigured gating & !isPublicListener() guard
  await test('VOICE-ASSETS-SYNC-UI-01: #syncVoiceAssetsBtn DOM presence, syncConfigured visibility gate & POST /api/voice-assets/sync wiring', () => {
    assert.ok(/id\s*=\s*["']syncVoiceAssetsBtn["']/.test(indexHtml), 'Expected #syncVoiceAssetsBtn in public/index.html');
    const renderStatsBody = extractFnBody(appJs, 'renderVoiceAssetsStats');
    assert.ok(/syncVoiceAssetsBtn/.test(renderStatsBody), 'renderVoiceAssetsStats must update #syncVoiceAssetsBtn');
    assert.ok(/syncConfigured/.test(renderStatsBody), 'renderVoiceAssetsStats must gate #syncVoiceAssetsBtn on data.syncConfigured');

    const syncFnBody = extractFnBody(appJs, 'syncVoiceAssetsWithCloud');
    assert.ok(/isPublicListener\(\)/.test(syncFnBody), 'syncVoiceAssetsWithCloud must guard isPublicListener()');
    assert.ok(/\/api\/voice-assets\/sync/.test(syncFnBody), 'syncVoiceAssetsWithCloud must call POST /api/voice-assets/sync');
    assert.ok(/method\s*:\s*['"]POST['"]/.test(syncFnBody), 'syncVoiceAssetsWithCloud must use HTTP POST');

    assert.ok(
      /\$\(['"]syncVoiceAssetsBtn['"]\)\?\.addEventListener\(\s*['"]click['"][\s\S]{0,240}syncVoiceAssetsWithCloud\s*\(/.test(appJs),
      '#syncVoiceAssetsBtn click listener must call syncVoiceAssetsWithCloud()'
    );
  });

  // BATCH1-UI-GUARDS-01 (#2, #5, #10, #11, #13, #14, #15): Client-side Batch 1 regression & isolation guards
  await test('BATCH1-UI-GUARDS-01 (#2, #5, #10, #11, #13, #14, #15): anchored bridges, toFiniteOrNull, SSE listener guards, clientId/connToken, caller deadlock fix, trackActionEpoch & single live playback', () => {
    // #2: requestBridges sends anchored { tracks: list, startIndex: mappedStart }
    const reqStart = appJs.indexOf('function requestBridges(');
    const reqEnd = appJs.indexOf('function reportBridgeAired(', reqStart);
    assert.ok(reqStart !== -1 && reqEnd > reqStart, 'public/app.js must define requestBridges()');
    const reqBridgesBody = appJs.slice(reqStart, reqEnd);
    assert.ok(
      /body\s*:\s*JSON\.stringify\(\s*\{\s*tracks\s*:\s*list\s*,\s*startIndex\s*:\s*mappedStart\s*\}\s*\)/.test(reqBridgesBody),
      'requestBridges must send full tracks list with anchored startIndex'
    );

    // #5: Execute toFiniteOrNull from public/app.js in VM & verify nullable coercion traps return null
    const toFiniteBodyMatch = /function\s+toFiniteOrNull\s*\([^)]*\)\s*\{[\s\S]*?\n\}/.exec(appJs);
    assert.ok(toFiniteBodyMatch, 'public/app.js must define toFiniteOrNull()');
    const fnBox = vm.runInNewContext(`(${toFiniteBodyMatch[0]})`, {});
    for (const bad of [null, undefined, '', false, true, [], [1], NaN, 'abc']) {
      assert.strictEqual(fnBox(bad), null, `toFiniteOrNull(${JSON.stringify(bad)}) must return null`);
    }
    assert.strictEqual(fnBox(0), 0);
    assert.strictEqual(fnBox('0'), 0);
    assert.strictEqual(fnBox(-5.5), -5.5);

    // #10: Client-side defense-in-depth guards on blocklist-updated & program-client SSE handlers
    const connectBody = extractFnBody(appJs, 'connectEvents');
    assert.ok(
      /['"]blocklist-updated['"][\s\S]{0,120}if\s*\(\s*isPublicListener\(\)\s*\)\s*return/.test(connectBody),
      'blocklist-updated listener must guard with if (isPublicListener()) return;'
    );
    assert.ok(
      /['"]feature-chapter-ready['"][\s\S]{0,360}if\s*\(\s*isListenerReadOnly\(\)\s*\|\|\s*app\.isPublicSharedMode\?\.\(\)\s*\)\s*return/.test(programClientJs) &&
        /['"]feature-final['"][\s\S]{0,360}if\s*\(\s*isListenerReadOnly\(\)\s*\|\|\s*app\.isPublicSharedMode\?\.\(\)\s*\)\s*return/.test(programClientJs),
      'program-client.js must guard feature-chapter-ready & feature-final against mutating queue in listener/shared mode'
    );

    // #11: live-session updates appState.listenerClientId & sendPublicHotline forwards connToken
    assert.ok(
      /['"]live-session['"][\s\S]{0,200}appState\.listenerClientId\s*=\s*data\.clientId/.test(connectBody),
      'live-session SSE listener must update appState.listenerClientId when server disambiguates colliding clientId'
    );
    const hotlineBody = extractFnBody(appJs, 'sendPublicHotline');
    assert.ok(
      /clientId\s*:\s*appState\.listenerClientId[\s\S]{0,80}connToken\s*:\s*appState\.listenerConnToken/.test(hotlineBody),
      'sendPublicHotline must forward both clientId and connToken'
    );

    // #13: Caller voice interruption resolves activeCallerResolve & sendChat uses chatSeq + chatPendingCount
    const stopCallerBody = extractFnBody(appJs, 'stopCallerAudio');
    assert.ok(/resolveActiveCaller\s*\(\s*false\s*\)/.test(stopCallerBody), 'stopCallerAudio must settle pending caller promise');
    const resolveCallerBody = extractFnBody(appJs, 'resolveActiveCaller');
    assert.ok(/activeCallerResolve/.test(resolveCallerBody), 'resolveActiveCaller must settle and clear activeCallerResolve');
    const sendChatBody = extractFnBody(appJs, 'sendChat');
    assert.ok(
      /myChatSeq\s*=\s*\+\+chatSeq/.test(sendChatBody) &&
        /chatPendingCount\s*\+=\s*1/.test(sendChatBody) &&
        /myChatSeq\s*!==\s*chatSeq/.test(sendChatBody) &&
        /chatPendingCount\s*=\s*Math\.max\(\s*0\s*,\s*chatPendingCount\s*-\s*1\s*\)/.test(sendChatBody),
      'sendChat must guard stale responses via chatSeq and reference-count hotlinePending via chatPendingCount'
    );

    // #14: trackActionEpoch stale-sequence guards on handleTrackEnded & startRadioStation
    assert.ok(/function\s+bumpTrackActionEpoch\b/.test(appJs), 'public/app.js must define bumpTrackActionEpoch()');
    const trackEndedBody = extractFnBody(appJs, 'handleTrackEnded');
    assert.ok(
      /myEpoch\s*=\s*trackActionEpoch/.test(trackEndedBody) &&
        /myEpoch\s*!==\s*trackActionEpoch/.test(trackEndedBody),
      'handleTrackEnded must abort if trackActionEpoch advanced during async awaits'
    );
    const startStationBody = extractFnBody(appJs, 'startRadioStation');
    assert.ok(
      /myEpoch\s*=\s*bumpTrackActionEpoch\(\)/.test(startStationBody) &&
        /myEpoch\s*!==\s*trackActionEpoch/.test(startStationBody),
      'startRadioStation must bump trackActionEpoch and abort if superseded during /api/radio/start'
    );

    // #15: Admin in isPublicSharedMode() uses single authoritative server live playback (no duplicate local playTrackAt)
    assert.ok(/function\s+isAdminPublicShared\b/.test(appJs), 'public/app.js must define isAdminPublicShared()');
    assert.ok(/function\s+applyAdminLiveOrResync\b/.test(appJs), 'public/app.js must define applyAdminLiveOrResync()');
    assert.ok(
      /isAdminPublicShared\(\)[\s\S]{0,160}applyAdminLiveOrResync/.test(startStationBody),
      'startRadioStation must delegate to applyAdminLiveOrResync in isAdminPublicShared()'
    );
    const takeoverBody = extractFnBody(appJs, 'applyPlaylistTakeover');
    assert.ok(
      /isAdminPublicShared\(\)[\s\S]{0,160}applyAdminLiveOrResync/.test(takeoverBody),
      'applyPlaylistTakeover must delegate to applyAdminLiveOrResync in isAdminPublicShared()'
    );
    const instantBody = extractFnBody(appJs, 'handleInstantControl');
    assert.ok(
      /isAdminPublicShared\(\)[\s\S]{0,80}sendAdminLiveControl\(\s*['"]next['"]/.test(instantBody) &&
        /isAdminPublicShared\(\)[\s\S]{0,80}sendAdminLiveControl\(\s*['"]pause['"]/.test(instantBody) &&
        /isAdminPublicShared\(\)[\s\S]{0,80}sendAdminLiveControl\(\s*['"]resume['"]/.test(instantBody),
      'handleInstantControl must forward next/pause/resume to sendAdminLiveControl in isAdminPublicShared()'
    );
    const playOrJumpBody = extractFnBody(appJs, 'playOrJumpTrack');
    assert.ok(
      /isAdminPublicShared\(\)[\s\S]{0,400}sendAdminLiveControl\(\s*['"]sync['"]/.test(playOrJumpBody),
      'playOrJumpTrack must sync non-queued tracks to server live controller in isAdminPublicShared()'
    );
    assert.ok(
      /isAdminPublicShared\?\.\(\)[\s\S]{0,180}applyAdminLiveOrResync/.test(programClientJs),
      'program-client.js must delegate feature/plan start to applyAdminLiveOrResync when isAdminPublicShared()'
    );
  });

  // ---------------------------------------------------------------------------
  // BATCH2-UI-GUARDS-01: Batch 2 UI regressions (#7, #18, #20)
  // ---------------------------------------------------------------------------
  await test('BATCH2-UI-GUARDS-01: Early-skip Math.floor + completed:true (#7), transientError lyric cache guard + prefetch (#18), and program-client feature event buffering/progress (#20)', () => {
    // #7: reportEarlySkipFeedback uses Math.floor(<25s) & handleTrackEnded sends completed:true
    const reportSkipBody = extractFnBody(appJs, 'reportEarlySkipFeedback');
    assert.ok(
      /sec\s*<\s*=\s*0\s*\|\|\s*sec\s*>=\s*25|sec\s*<=\s*0\s*\|\|\s*sec\s*>=\s*25/.test(reportSkipBody) &&
        /elapsedSec:\s*Math\.min\(\s*24\s*,\s*Math\.floor\(\s*sec\s*\)\s*\)/.test(reportSkipBody),
      'reportEarlySkipFeedback must clamp < 25s using Math.floor(sec)'
    );
    const endedBody = extractFnBody(appJs, 'handleTrackEnded');
    assert.ok(
      /\/api\/radio\/skip-feedback[\s\S]{0,260}completed:\s*true/.test(endedBody),
      'handleTrackEnded must report completed: true to /api/radio/skip-feedback on natural completion'
    );

    // #18: transientError/error must NOT be cached as instrumental in either prefetch or fetch
    const prefetchBody = extractFnBody(appJs, 'prefetchNextTrackLyrics');
    assert.ok(
      /if\s*\(\s*!data\s*\|\|\s*data\.transientError\s*\|\|\s*data\.error\s*\)\s*return/.test(prefetchBody),
      'prefetchNextTrackLyrics must skip caching on data.transientError / data.error'
    );
    const fetchLyricsBody = extractFnBody(appJs, 'fetchLyricsForTrack');
    assert.ok(
      /if\s*\(\s*data\.transientError\s*\|\|\s*data\.error\s*\)/.test(fetchLyricsBody),
      'fetchLyricsForTrack must bail out without caching instrumental on data.transientError / data.error'
    );
    const replaceUpcomingBody = extractFnBody(appJs, 'replaceUpcoming');
    const appendUpcomingBody = extractFnBody(appJs, 'appendUpcomingUnique');
    assert.ok(
      /prefetchNextTrackLyrics\s*\(/.test(replaceUpcomingBody),
      'replaceUpcoming must trigger prefetchNextTrackLyrics'
    );
    assert.ok(
      /prefetchNextTrackLyrics\s*\(/.test(appendUpcomingBody),
      'appendUpcomingUnique must trigger prefetchNextTrackLyrics'
    );

    // #20: Execute public/program-client.js in a minimal vm sandbox to test real event buffering, replay, and track chapter pill sync
    const listeners = new Map();
    const fakeEventSource = {
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      emit(type, payload) {
        for (const fn of listeners.get(type) || []) {
          fn({ data: JSON.stringify(payload) });
        }
      },
    };
    const specialBtn = {
      disabled: false,
      textContent: '',
      title: '',
      classList: { toggle() {}, add() {}, remove() {} },
      setAttribute() {},
      addEventListener() {},
    };
    const pillClasses = new Set(['hidden']);
    const featureStatusPill = {
      classList: {
        add(c) { pillClasses.add(c); },
        remove(c) { pillClasses.delete(c); },
        contains(c) { return pillClasses.has(c); },
      },
    };
    const featureStatusText = { textContent: '' };
    const ingestedBridges = [];
    const appendedTracks = [];
    let syncBadgeCalls = 0;
    const vmSandbox = {
      console,
      Map,
      Set,
      Array,
      JSON,
      String,
      Number,
      Boolean,
      Math,
      Date,
      fetch: async () => ({ ok: true, json: async () => ({}) }),
      document: {
        body: { classList: { contains: () => false } },
        getElementById(id) {
          if (id === 'specialBtn') return specialBtn;
          if (id === 'featureStatusPill') return featureStatusPill;
          if (id === 'featureStatusText') return featureStatusText;
          return null;
        },
        createElement() {
          return { classList: { add() {}, remove() {} }, style: {}, dataset: {}, addEventListener() {}, appendChild() {} };
        },
      },
      ChrisApp: {
        state: { settings: {}, radio: {}, plan: null, feature: null },
        isPublicListener: () => false,
        isPublicSharedMode: () => false,
        isAdminPublicShared: () => false,
        getEventSource: () => fakeEventSource,
        registerProgramClient(hooks) {
          this._hooks = hooks;
        },
        ingestBridgesPayload(items) {
          ingestedBridges.push(...items);
        },
        appendUpcomingUnique(tracks) {
          appendedTracks.push(...tracks);
        },
        replaceUpcoming() {
          return { cut: 0 };
        },
        transitionToTrack() {},
        setActiveHost() {},
        applyServerMessages() {},
        setStatus() {},
        flashStrip() {},
        clearSleepStop() {},
        bumpTrackActionEpoch() {},
        getCurrentTrack: () => null,
        getQueueIds: () => [],
      },
    };
    vmSandbox.window = vmSandbox;
    vm.runInNewContext(programClientJs, vmSandbox, { filename: 'program-client.js' });
    const pc = vmSandbox.ChrisProgramClient;
    assert.ok(pc && typeof pc.syncFeatureProgressForTrack === 'function');

    // Emit feature-chapter-ready and feature-final BEFORE activeFeature is set!
    fakeEventSource.emit('feature-chapter-ready', {
      featureId: 'feat_20',
      feature: {
        id: 'feat_20',
        kind: 'topic',
        title: 'Early Buffer',
        status: 'active',
        currentChapter: 0,
        totalChapters: 2,
        chapters: [
          { title: 'Ch1', trackIds: ['t1'] },
          { title: 'Ch2', trackIds: ['t2'] },
        ],
      },
      bridge: { key: 't1->t2', say: 'Ch2 bridge' },
      tracks: [{ id: 't2', name: 'Track 2' }],
    });
    assert.strictEqual(ingestedBridges.length, 0, 'Buffered event should wait until activeFeature is attached');

    // Now applyFeatureStartResponse sets activeFeature and replays pendingFeatureEvents!
    pc.applyFeatureStartResponse(
      {
        ok: true,
        feature: {
          id: 'feat_20',
          kind: 'topic',
          title: 'Early Buffer',
          status: 'active',
          currentChapter: 0,
          totalChapters: 2,
          chapters: [
            { title: 'Ch1', trackIds: ['t1'] },
            { title: 'Ch2', trackIds: ['t2'] },
          ],
        },
        tracks: [{ id: 't1', name: 'Track 1' }],
      },
      { autoPlay: false }
    );
    assert.strictEqual(ingestedBridges.length, 1, 'Replay must deliver buffered feature-chapter-ready bridge');
    assert.strictEqual(ingestedBridges[0].key, 't1->t2');
    assert.strictEqual(appendedTracks.length, 1, 'Replay must append buffered feature-chapter-ready tracks');
    assert.strictEqual(appendedTracks[0].id, 't2');

    // Track switch to t2 must update currentChapter from 0 -> 1 and re-render featureStatusPill/featureStatusText
    pc.syncFeatureProgressForTrack({ id: 't2' });
    assert.strictEqual(pc.getActiveFeature().currentChapter, 1, 'syncFeatureProgressForTrack must update currentChapter');
    assert.strictEqual(pillClasses.has('hidden'), false, 'featureStatusPill must be visible');
    assert.ok(
      featureStatusText.textContent.includes('2/2'),
      `Expected pill 2/2 in featureStatusText, got: ${featureStatusText.textContent}`
    );
  });

  // ---------------------------------------------------------------------------
  // BATCH3-UI-GUARDS-01: Batch 3 UI regressions (#33, #34, #40, #41, #42, #43, #45)
  // ---------------------------------------------------------------------------
  await test('BATCH3-UI-GUARDS-01: prune refill force (#33), live near-end guard (#34), SSE reconnect timer (#40), transcript/modal z-index (#41), tuner pointercancel (#42), weather ResizeObserver (#43) & albumCompleted favorite (#45)', () => {
    // #33: pruneBlockedFromQueue empties queue -> calls maybeRefillQueue({ force: true }) and maybeRefillQueue allows force when queue is empty
    const pruneBody = extractFnBody(appJs, 'pruneBlockedFromQueue');
    assert.ok(
      /maybeRefillQueue\(\s*\{\s*force:\s*true\s*\}\s*\)/.test(pruneBody),
      'pruneBlockedFromQueue must invoke maybeRefillQueue({ force: true }) when queue empties'
    );
    const refillStart = appJs.indexOf('async function maybeRefillQueue');
    assert.ok(refillStart >= 0);
    const refillHead = appJs.slice(refillStart, refillStart + 420);
    assert.ok(
      /if\s*\(\s*!force\s*&&\s*!appState\.queue\.length\s*\)\s*return\s+false/.test(refillHead),
      'maybeRefillQueue must permit empty queue when force: true'
    );

    // #34: applyLiveSnapshot checks nearEndEnded (musicAudio.ended near end of track) before calling musicAudio.play()
    const applyLiveBody = extractFnBody(appJs, 'applyLiveSnapshot');
    assert.ok(
      /nearEndEnded[\s\S]{0,160}Boolean\(\s*musicAudio\.ended\s*\)/.test(applyLiveBody) &&
        /if\s*\(\s*nearEndEnded\s*\)/.test(applyLiveBody),
      'applyLiveSnapshot must guard against replaying a track that ended slightly early (nearEndEnded)'
    );

    // #40: clearSseReconnectTimer clears sseReconnectTimer in connectEvents, es.onopen, and online handler
    const connectBody = extractFnBody(appJs, 'connectEvents');
    assert.ok(
      /clearSseReconnectTimer\s*\(\s*\)/.test(connectBody),
      'connectEvents must clear pending sseReconnectTimer'
    );
    assert.ok(
      /addEventListener\(\s*['"]online['"][\s\S]{0,200}clearSseReconnectTimer\s*\(\s*\)/.test(appJs),
      'online listener must clear pending sseReconnectTimer'
    );

    // #41: .transcript-layer z-index strictly < .modal-backdrop z-index (95 < 100) & openModal() calls closeBroadcastCard()
    const transcriptLayerBlock = /\.transcript-layer\s*\{[\s\S]*?\}/.exec(styleCss);
    const modalBackdropBlock = /\.modal-backdrop\s*\{[\s\S]*?\}/.exec(styleCss);
    assert.ok(transcriptLayerBlock && modalBackdropBlock);
    const tlZ = Number(/z-index:\s*(\d+)/.exec(transcriptLayerBlock[0])?.[1]);
    const mbZ = Number(/z-index:\s*(\d+)/.exec(modalBackdropBlock[0])?.[1]);
    assert.ok(Number.isFinite(tlZ) && Number.isFinite(mbZ) && tlZ < mbZ, `.transcript-layer z-index (${tlZ}) must be < .modal-backdrop (${mbZ})`);
    const openModalBody = extractFnBody(appJs, 'openModal');
    assert.ok(/closeBroadcastCard\s*\(\s*\)/.test(openModalBody), 'openModal() must call closeBroadcastCard()');

    // #42: Execute MechanicalFmTuner pointercancel in sandbox and verify it restores _committedIdx without calling onCommit
    const hwListeners = new Map();
    const fakeCanvas = {
      width: 300,
      height: 80,
      clientWidth: 300,
      clientHeight: 80,
      style: {},
      classList: { add() {}, remove() {}, toggle() {} },
      getContext: () => ({
        setTransform() {},
        clearRect() {},
        fillRect() {},
        fillText() {},
        measureText: () => ({ width: 20 }),
        beginPath() {},
        closePath() {},
        moveTo() {},
        lineTo() {},
        quadraticCurveTo() {},
        arc() {},
        roundRect() {},
        stroke() {},
        fill() {},
        save() {},
        restore() {},
      }),
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 300, height: 80 }),
      setAttribute() {},
      addEventListener(t, fn) {
        if (!hwListeners.has(t)) hwListeners.set(t, []);
        hwListeners.get(t).push(fn);
      },
      removeEventListener() {},
      setPointerCapture() {},
      releasePointerCapture() {},
    };
    const hwSandbox = {
      console,
      Math,
      Number,
      String,
      Array,
      Boolean,
      Date,
      Set,
      Map,
      devicePixelRatio: 1,
      matchMedia: () => ({ matches: false }),
      getComputedStyle: () => ({ getPropertyValue: () => '#ff4d00' }),
      ResizeObserver: class {
        observe() {}
        disconnect() {}
      },
      document: {
        hidden: false,
        documentElement: { getAttribute: () => 'vermilion' },
        body: { classList: { contains: () => false } },
        addEventListener() {},
        removeEventListener() {},
      },
    };
    hwSandbox.window = hwSandbox;
    vm.runInNewContext(hardwareWidgetsJs, hwSandbox, { filename: 'hardware-widgets.js' });
    let commitCount = 0;
    const tuner = new hwSandbox.ChrisHardware.MechanicalFmTuner(fakeCanvas, {
      stations: [
        { id: 'now', name: '此刻', freq: '88.5' },
        { id: 's1', name: '静夜', freq: '91.6' },
        { id: 's2', name: '微醺', freq: '94.8' },
      ],
      activeId: 'now',
      onCommit: () => {
        commitCount += 1;
      },
    });
    // Start drag on pointerdown, move pointer, then fire pointercancel -> must NOT commit & must revert activeIdx to 0
    for (const fn of hwListeners.get('pointerdown') || []) {
      fn({ button: 0, clientX: 150, clientY: 40, pointerId: 1 });
    }
    for (const fn of hwListeners.get('pointermove') || []) {
      fn({ clientX: 50, clientY: 40, pointerId: 1 });
    }
    for (const fn of hwListeners.get('pointercancel') || []) {
      fn({ pointerId: 1 });
    }
    assert.strictEqual(commitCount, 0, 'pointercancel on MechanicalFmTuner must never commit station change');
    assert.strictEqual(tuner.activeIdx, 0, 'pointercancel must revert activeIdx back to _committedIdx');

    // #43: Execute WeatherFxEngine ResizeObserver callback when paused/disabled -> clears to obsidian without calling _renderFrame
    let roCallback = null;
    let fillRectCount = 0;
    const wCanvas = {
      width: 400,
      height: 300,
      clientWidth: 400,
      clientHeight: 300,
      getBoundingClientRect: () => ({ width: 400, height: 300 }),
      getContext: () => ({
        setTransform() {},
        clearRect() {},
        fillRect() {
          fillRectCount += 1;
        },
        fillText() {},
      }),
    };
    const wSandbox = {
      console,
      Math,
      Number,
      String,
      Array,
      Boolean,
      Date,
      Set,
      Map,
      devicePixelRatio: 1,
      matchMedia: () => ({ matches: false }),
      getComputedStyle: () => ({ getPropertyValue: () => '' }),
      ResizeObserver: class {
        constructor(cb) {
          roCallback = cb;
        }
        observe() {}
        disconnect() {}
      },
      document: {
        hidden: false,
        documentElement: { getAttribute: () => 'vermilion' },
        body: { classList: { contains: () => false } },
        addEventListener() {},
        removeEventListener() {},
      },
    };
    wSandbox.window = wSandbox;
    vm.runInNewContext(weatherFxJs, wSandbox, { filename: 'weather-fx.js' });
    const fx = new wSandbox.WeatherFxEngine(wCanvas, { enabled: true });
    fx.setWeather('rain');
    fx.setPaused(true);
    let renderCallsWhenPaused = 0;
    let clearCallsWhenPaused = 0;
    fx._renderFrame = () => {
      renderCallsWhenPaused += 1;
    };
    fx._clearToObsidian = () => {
      clearCallsWhenPaused += 1;
    };
    assert.ok(typeof roCallback === 'function', 'WeatherFxEngine must register ResizeObserver callback');
    roCallback();
    assert.strictEqual(renderCallsWhenPaused, 0, 'Paused WeatherFxEngine ResizeObserver must NOT call _renderFrame');
    assert.ok(clearCallsWhenPaused >= 1, 'Paused WeatherFxEngine ResizeObserver must call _clearToObsidian');

    // #45: playTrackAt /api/music/played response handles featureEnded for album/album_vinyl by POSTing /api/favorites with albumCompleted
    const playTrackBody = extractFnBody(appJs, 'playTrackAt');
    assert.ok(
      /playedRes\?\.featureEnded\?\.ended[\s\S]{0,600}\/api\/favorites[\s\S]{0,300}albumCompleted/.test(playTrackBody),
      'playTrackAt must POST /api/favorites with albumCompleted when album/album_vinyl featureEnded fires'
    );
  });

  // ---------------------------------------------------------------------------
  // GATE2-UI-GUARDS-01: Gate 2 UI repair guards (#5, #14, #15)
  // ---------------------------------------------------------------------------
  await test('GATE2-UI-GUARDS-01: app.js toFiniteOrNull("  ") === null (#5), runStationTune epoch guard (#14) & pruneBlockedFromQueue admin resync (#15)', () => {
    // #5: Execute real toFiniteOrNull from public/app.js in vm
    const fnMatch = /function toFiniteOrNull\([\s\S]*?\n\}/.exec(appJs);
    assert.ok(fnMatch, 'public/app.js must define toFiniteOrNull');
    const sb = {};
    vm.runInNewContext(`${fnMatch[0]}\nthis.toFiniteOrNull = toFiniteOrNull;`, sb);
    assert.strictEqual(sb.toFiniteOrNull('  '), null);
    assert.strictEqual(sb.toFiniteOrNull('\t'), null);
    assert.strictEqual(sb.toFiniteOrNull(null), null);
    assert.strictEqual(sb.toFiniteOrNull(false), null);
    assert.strictEqual(sb.toFiniteOrNull([]), null);
    assert.strictEqual(sb.toFiniteOrNull('12.5'), 12.5);

    // #14: runStationTune captures myEpoch = bumpTrackActionEpoch() and checks myEpoch !== trackActionEpoch after awaits
    const tuneBody = extractFnBody(appJs, 'runStationTune');
    assert.ok(
      /const\s+myEpoch\s*=\s*bumpTrackActionEpoch\(\)/.test(tuneBody) &&
        /myEpoch\s*!==\s*trackActionEpoch/.test(tuneBody),
      'runStationTune must capture myEpoch = bumpTrackActionEpoch() and abort on myEpoch !== trackActionEpoch'
    );

    // #15: pruneBlockedFromQueue in isAdminPublicShared() calls resyncLiveFromServer instead of local transitionToTrack
    const pruneBody = extractFnBody(appJs, 'pruneBlockedFromQueue');
    assert.ok(
      /if\s*\(\s*isAdminPublicShared\(\)\s*\)\s*\{[\s\S]{0,200}resyncLiveFromServer\([\s\S]{0,120}return\s+true/.test(pruneBody),
      'pruneBlockedFromQueue must delegate current-blocked recovery to resyncLiveFromServer under isAdminPublicShared()'
    );
  });

  // ---------------------------------------------------------------------------
  // KLEIN-OCEAN-FX-01: 3 WebGL2 Klein-Blue tide selectable backgrounds + 2D fallback
  // ---------------------------------------------------------------------------
  await test('KLEIN-OCEAN-FX-01: klein_ascii, klein_silk & klein_dual option parity, 50-glyph atlas, no click ripple & graceful 2D fallback', () => {
    const KleinOceanGlRenderer = require(path.join(ROOT, 'public/klein-ocean-gl.js'));
    const WeatherFxEngine = require(path.join(ROOT, 'public/weather-fx.js'));
    const stateMod = require(path.join(ROOT, 'server/state.js'));

    const kleinModes = ['klein_ascii', 'klein_silk', 'klein_dual'];
    for (const mode of kleinModes) {
      assert.strictEqual(WeatherFxEngine.normalizeKind(mode), mode, `normalizeKind must preserve ${mode}`);
      assert.ok(stateMod.VALID_WEATHER_FX.has(mode), `server/state.js VALID_WEATHER_FX must include ${mode}`);
      assert.ok(new RegExp(`<option\\s+value="${mode}"`).test(indexHtml), `public/index.html must expose ${mode} option`);
      assert.ok(KleinOceanGlRenderer.PRESETS[mode], `KleinOceanGlRenderer.PRESETS must define ${mode}`);
    }

    const atlasMeta = KleinOceanGlRenderer.getSharedAtlasMeta();
    assert.strictEqual(atlasMeta.count, 50, 'Shared 5x7 atlas must contain 50 glyphs (10 ramp + 32 strokes + 8 seafoam)');
    assert.strictEqual(atlasMeta.strokes, 10, 'Shared 5x7 atlas strokes offset must be 10');
    assert.strictEqual(atlasMeta.foamBase, 42, 'Shared 5x7 atlas foamBase offset must be 42');
    assert.strictEqual(KleinOceanGlRenderer.PRESETS.klein_ascii.renderMode, 0);
    assert.strictEqual(KleinOceanGlRenderer.PRESETS.klein_silk.renderMode, 1);
    assert.strictEqual(KleinOceanGlRenderer.PRESETS.klein_dual.renderMode, 2);

    const cleanCss = stripCssComments(styleCss);
    assert.ok(
      /body\.is-slimbar\s+#fullWeatherCanvas[\s\S]{0,120}\.full-weather-gl-canvas[\s\S]*?display\s*:\s*none/i.test(cleanCss),
      'body.is-slimbar must hide .full-weather-gl-canvas'
    );
    assert.ok(
      /body\.is-mini[\s\S]{0,120}\.full-weather-gl-canvas[\s\S]*?opacity\s*:\s*0\.45/i.test(cleanCss),
      'body.is-mini must dim .full-weather-gl-canvas to 0.45'
    );

    let drawnCells = 0;
    const noopGrad = { addColorStop() {} };
    const mockCtx = {
      fillStyle: '',
      font: '',
      textAlign: '',
      textBaseline: '',
      globalCompositeOperation: 'source-over',
      setTransform() {},
      clearRect() {},
      fillRect() {},
      fillText() {
        drawnCells += 1;
      },
      save() {},
      restore() {},
      createRadialGradient: () => noopGrad,
    };
    const fakeCanvas = {
      width: 540,
      height: 690,
      clientWidth: 540,
      clientHeight: 690,
      style: {},
      getContext: () => mockCtx,
      getBoundingClientRect: () => ({ width: 540, height: 690 }),
    };

    const prevRaf = global.requestAnimationFrame;
    const prevCancel = global.cancelAnimationFrame;
    global.requestAnimationFrame = () => 1;
    global.cancelAnimationFrame = () => {};
    try {
      const fx = new WeatherFxEngine(fakeCanvas, { kind: 'klein_ascii', intensity: 2 });
      fx.setPlaying(true);
      for (const mode of kleinModes) {
        drawnCells = 0;
        fx.setWeather(mode);
        const spraysBeforeClick = fx.oceanSprays.length;
        // Click ripples must be disabled in Klein tide modes
        fx.triggerClickRipple(240, 320, 540, 690);
        fx.triggerRipple(0, 0, { strength: 0.85, speed: 0.55 });
        assert.strictEqual(fx.ripples.length, 0, `${mode} must suppress click/track ripples`);
        assert.strictEqual(fx.oceanSprays.length, spraysBeforeClick, `${mode} must not spawn click spray droplets`);
        for (let i = 0; i < 6; i++) fx._renderFrame(0.05);
        assert.ok(drawnCells > 500, `${mode} must fall back cleanly to 2D ocean rendering without WebGL2 (got ${drawnCells})`);
      }
      fx.setSuspended(true);
      assert.strictEqual(fx._shouldRun(), false, 'Suspended Klein tide mode must halt animation');
      fx.destroy();
    } finally {
      global.requestAnimationFrame = prevRaf;
      global.cancelAnimationFrame = prevCancel;
    }
  });

  // LIVE-UNLOCK-PREFETCH-01: Autoplay unlock recovery/ticker restore, admin local play unlock (no clock reset) & next-track private prefetch
  await test('LIVE-UNLOCK-PREFETCH-01: Autoplay unlock ticker restore & timeout valve, admin local play unlock, non-destructive stall recovery & next-track prefetch', () => {
    const disarmBody = extractFnBody(appJs, 'disarmAutoplayUnlock');
    assert.ok(/restoreTickerAfterUnlock\s*\(/.test(disarmBody), 'disarmAutoplayUnlock must restore ticker text after unlocking');

    const unlockBody = extractFnBody(appJs, 'armAutoplayUnlock');
    assert.ok(/unlockInFlightTimer/.test(unlockBody), 'armAutoplayUnlock must guard unlockInFlight with a safety release timeout');
    assert.ok(/musicAudio\.error/.test(unlockBody), 'armAutoplayUnlock must recover errored/empty musicAudio.src before play()');

    // Admin play button must unlock locally when live is already playing without sending server resume
    assert.ok(
      /localNeedsUnlock\s*=[\s\S]{0,220}appState\.live\?\.status\s*===\s*['"]playing['"][\s\S]{0,420}applyLiveSnapshot\(\s*appState\.live\s*,\s*\{\s*forceAudioSync\s*:\s*true\s*\}\s*\)/.test(appJs),
      'Admin #playPauseBtn must unlock locally without calling sendAdminLiveControl("resume") when live broadcast is already playing'
    );

    const applyLiveBody = extractFnBody(appJs, 'applyLiveSnapshot');
    assert.ok(
      /forceAudioSync\s*&&\s*absDrift\s*>\s*1\.5/.test(applyLiveBody),
      'applyLiveSnapshot must avoid redundant hard-seek when drift is <=1.5s'
    );
    assert.ok(
      /Boolean\(musicAudio\.error\)/.test(applyLiveBody),
      'applyLiveSnapshot needsLoad must detect errored musicAudio and cleanly reload'
    );

    const prefetchBody = extractFnBody(appJs, 'maybePrefetchNextLiveTrack');
    assert.ok(/nextLivePreloadAudio\.crossOrigin\s*=\s*['"]anonymous['"]/.test(appJs), 'nextLivePreloadAudio must match musicAudio crossOrigin="anonymous" for HTTP cache hits');
    assert.ok(/appState\.listenerMuted/.test(prefetchBody), 'maybePrefetchNextLiveTrack must skip & clear prefetch when listenerMuted');
    assert.ok(/\/api\/music\/stream\//.test(prefetchBody), 'maybePrefetchNextLiveTrack must warm upcoming track stream URL');

    const stallBody = extractFnBody(appJs, 'scheduleMusicStallRecovery');
    assert.ok(/getBufferedAheadSec/.test(stallBody), 'scheduleMusicStallRecovery must check buffered progress before destroying active audio buffer');
  });

  // ---------------------------------------------------------------------------
  // M2C-FRONTEND-GUARDS-01: Batch 2 M2C regressions (#9, #10, #14, #27, #30)
  // ---------------------------------------------------------------------------
  await test('M2C-FRONTEND-GUARDS-01 (#9, #10, #14, #27, #30): fast-skip pendingIntro, parallel tune abort, feature Chapter 0/1 race guard, shared sleep timer & #prevBtn', async () => {
    const extractFullFn = (src, fnName) => {
      const m = new RegExp(`(?:async\\s+)?function\\s+${fnName}\\s*\\(`).exec(src);
      assert.ok(m, `Expected function ${fnName}()`);
      let pDepth = 1;
      let p = m.index + m[0].length;
      while (p < src.length && pDepth > 0) {
        if (src[p] === '(') pDepth++;
        else if (src[p] === ')') pDepth--;
        p++;
      }
      assert.strictEqual(pDepth, 0, `Unbalanced params in ${fnName}()`);
      const braceStart = src.indexOf('{', p);
      assert.ok(braceStart !== -1, `Expected body brace in ${fnName}()`);
      let depth = 1;
      let i = braceStart + 1;
      while (i < src.length && depth > 0) {
        if (src[i] === '{') depth++;
        else if (src[i] === '}') depth--;
        i++;
      }
      assert.strictEqual(depth, 0, `Unbalanced braces in ${fnName}()`);
      return src.slice(m.index, i);
    };

    // --- #9: Stale pendingIntroBridge clearing & epoch check ---
    const transitionBody = extractFnBody(appJs, 'transitionToTrack');
    const playTrackBody = extractFnBody(appJs, 'playTrackAt');
    assert.ok(
      /appState\.pendingIntroBridge\s*=\s*matchedPendingIntro/.test(transitionBody),
      'transitionToTrack must clear/match appState.pendingIntroBridge immediately at top'
    );
    const pendingClearIdx = playTrackBody.indexOf('appState.pendingIntroBridge = null');
    const fetchUrlIdx = playTrackBody.indexOf('fetch(`/api/music/url/');
    assert.ok(
      pendingClearIdx !== -1 && fetchUrlIdx !== -1 && pendingClearIdx < fetchUrlIdx,
      'playTrackAt must clear appState.pendingIntroBridge = null BEFORE await fetch(/api/music/url/...)'
    );
    assert.ok(
      /rawPendingIntro\.epoch\s*===\s*myEpoch/.test(playTrackBody),
      'playTrackAt must require pendingIntro.epoch === myEpoch'
    );
    assert.ok(
      /pendingIntroBridge\s*=\s*\{[^}]*atElapsedSec[^}]*epoch:\s*trackActionEpoch/.test(appJs),
      'timeupdate must store epoch: trackActionEpoch on pendingIntroBridge'
    );
    assert.ok(
      /function\s+onIntroPostTimeUpdate\s*\(\)\s*\{[\s\S]{0,160}mySeq\s*!==\s*playSeq\s*\|\|\s*myEpoch\s*!==\s*trackActionEpoch[\s\S]{0,80}cleanupIntroPost\s*\(\)/.test(
        playTrackBody
      ),
      'cleanupIntroPost / onIntroPostTimeUpdate must abort whenever mySeq !== playSeq or myEpoch !== trackActionEpoch'
    );

    // --- #10: Parallel tune-station AbortController cancellation (runtime VM test) ---
    const runTuneSrc = extractFullFn(appJs, 'runStationTune');
    const tuneErrors = [];
    const statusCalls = [];
    const busyCalls = [];
    const fetchCalls = [];
    const tuneSandbox = {
      console,
      AbortController,
      JSON,
      Boolean,
      Math,
      Date,
      trackActionEpoch: 0,
      bumpTrackActionEpoch() {
        return ++this.trackActionEpoch;
      },
      isPublicListener: () => false,
      getActiveStation: () => ({ id: 'now', name: '此刻', freq: '88.5' }),
      clearSleepStop: () => {},
      renderPlaylistSessionBar: () => {},
      renderTunerLockPill: () => {},
      syncHardwareWidgets: () => {},
      getQueueIds: () => [],
      applyStationsUI: () => {},
      handleStationPreview: () => {},
      setActiveHost: () => {},
      ingestBridgesPayload: () => {},
      renderWeatherStrip: () => {},
      syncWeatherFx: () => {},
      applyServerMessages: () => {},
      replaceUpcoming: () => ({ cut: 0 }),
      transitionToTrack: () => {},
      playDjFromObj: () => {},
      flashStrip: () => {},
      isAdminPublicShared: () => false,
      applyAdminLiveOrResync: () => {},
      weatherFx: { triggerRipple() {} },
      musicAudio: { src: '' },
      fmTuner: {
        setBusy(v) {
          busyCalls.push(v);
        },
        setError(msg) {
          if (msg) tuneErrors.push(msg);
        },
      },
      setStatus(msg, opts) {
        statusCalls.push({ msg, opts });
      },
      appState: {
        stationTuneSeq: 0,
        stationTuneAbortCtrl: null,
        activeStationId: 'now',
        settings: { activeStationId: 'now' },
        activePlaylistSession: null,
        currentIndex: -1,
        queue: [],
        bridges: {},
      },
      fetch(url, init = {}) {
        return new Promise((resolve, reject) => {
          const entry = { url, signal: init.signal, aborted: false };
          fetchCalls.push(entry);
          if (init.signal) {
            init.signal.addEventListener('abort', () => {
              entry.aborted = true;
              const err = new Error('The operation was aborted.');
              err.name = 'AbortError';
              reject(err);
            });
          }
          if (fetchCalls.length === 2) {
            resolve({
              ok: true,
              json: async () => ({ stationId: 's2', tracks: [], station: { id: 's2', name: '微醺', freq: '94.8' } }),
            });
          }
        });
      },
    };
    vm.runInNewContext(`${runTuneSrc}\nthis.runStationTune = runStationTune;`, tuneSandbox);
    const p1 = tuneSandbox.runStationTune({ id: 's1', name: '静夜', freq: '91.6' });
    const p2 = tuneSandbox.runStationTune({ id: 's2', name: '微醺', freq: '94.8' });
    await Promise.all([p1, p2]);
    assert.strictEqual(fetchCalls.length, 2);
    assert.strictEqual(fetchCalls[0].aborted, true, 'Second runStationTune must abort first fetch AbortController');
    assert.strictEqual(fetchCalls[1].aborted, false, 'Latest runStationTune must not be aborted');
    assert.strictEqual(tuneErrors.length, 0, 'Aborted tune-station must never trigger fmTuner.setError');
    assert.strictEqual(statusCalls.filter((s) => s.opts?.error).length, 0, 'Aborted tune-station must never show error status toast');
    assert.deepStrictEqual(
      busyCalls.filter((v) => v === false),
      [false],
      'fmTuner.setBusy(false) in finally must only run for latest stationTuneSeq'
    );

    // --- #14: requestBridges skips featureId pairs, playDjFromObj/playDjParts guard feature_start, program-client sets activeFeature before replay ---
    const reqBridgesSrc = extractFullFn(appJs, 'requestBridges');
    const bridgeFetchUrls = [];
    const bridgeSandbox = {
      console,
      Math,
      JSON,
      Array,
      isFrontendQuietActive: () => false,
      toFiniteOrNull: (v) => (v === null || v === undefined ? null : Number(v)),
      appState: {
        queue: [
          { id: 'f1', featureId: 'feat_1' },
          { id: 'f2', featureId: 'feat_1' },
          { id: 'd1' },
        ],
        currentIndex: 0,
        bridges: {},
      },
      fetch(url) {
        bridgeFetchUrls.push(url);
        return Promise.resolve({ ok: true, json: async () => ({}) });
      },
    };
    vm.runInNewContext(`${reqBridgesSrc}\nthis.requestBridges = requestBridges;`, bridgeSandbox);
    bridgeSandbox.requestBridges(bridgeSandbox.appState.queue, 0);
    assert.strictEqual(
      bridgeFetchUrls.length,
      0,
      'requestBridges must NOT POST /api/radio/bridges when candidate pairs carry featureId'
    );

    // Runtime check: playDjFromObj / playDjParts drop stale station bridge while feature_start is speaking
    const isFeatStartSrc = extractFullFn(appJs, 'isFeatureStartBroadcastActive');
    const isStaleBridgeSrc = extractFullFn(appJs, 'isStaleStationBridgeType');
    const normPartsSrc = extractFullFn(appJs, 'normalizeDjParts');
    const playDjPartsSrc = extractFullFn(appJs, 'playDjParts');
    const playDjFromObjSrc = extractFullFn(appJs, 'playDjFromObj');
    let stoppedActiveSpeech = 0;
    const djGuardSandbox = {
      console,
      Math,
      String,
      Boolean,
      Array,
      appState: {
        sleepStopped: false,
        currentIndex: 0,
        queue: [{ id: 'f1', featureId: 'feat_1' }],
        activeBroadcast: { segmentType: 'cold_open', isFeatureStart: true, featureId: 'feat_1' },
        speechSession: { seq: 1 },
        activeHost: { id: 'hean', name: '何安' },
        settings: { ttsEnabled: false },
        listenerMuted: false,
        stripFlashTimer: null,
      },
      programClientHooks: { getActiveFeature: () => ({ id: 'feat_1', status: 'active' }) },
      isAnyVoicePlaying: () => true,
      stopCallerAudio: () => {},
      stopVoicePreview: () => {},
      stopDjSpeech: () => {
        stoppedActiveSpeech += 1;
      },
      resolveHostById: () => ({ id: 'hean', name: '何安' }),
      isHostMatchingCurrentSettings: () => true,
      setActiveHost: () => {},
      updateBroadcastMeta: () => {},
      renderVoiceMeters: () => {},
      $: () => null,
      updateLiveTicker: () => {},
      openBroadcastCard: () => {},
      pulseBroadcastCardPill: () => {},
      isBroadcastCardOpen: () => false,
      renderBroadcastTranscript: () => {},
      restoreMusicSmooth: () => {},
      renderStation: () => {},
      splitIntoLines: (t) => [t],
      speechSeq: 1,
    };
    vm.runInNewContext(
      `${isFeatStartSrc}\n${isStaleBridgeSrc}\n${normPartsSrc}\n${playDjPartsSrc}\n${playDjFromObjSrc}\nthis.playDjParts = playDjParts;\nthis.playDjFromObj = playDjFromObj;`,
      djGuardSandbox
    );
    djGuardSandbox.playDjFromObj({ say: 'stale station bridge', segmentType: 'bridge' });
    djGuardSandbox.playDjParts([{ text: 'stale station bridge' }], { segmentType: 'bridge' });
    assert.strictEqual(
      stoppedActiveSpeech,
      0,
      'Stale station bridge must NOT interrupt active feature_start broadcast'
    );
    assert.strictEqual(
      djGuardSandbox.appState.activeBroadcast.isFeatureStart,
      true,
      'activeBroadcast must remain feature_start'
    );

    // program-client.js check: applyFeatureStartResponse sets activeFeature BEFORE replayBufferedFeatureEvents & tags isFeatureStart
    const applyFeatStartBody = extractFnBody(programClientJs, 'applyFeatureStartResponse');
    const setActiveIdx = applyFeatStartBody.indexOf('setActiveFeature(');
    const replaceIdx = applyFeatStartBody.indexOf('replaceUpcoming(');
    const replayIdx = applyFeatStartBody.indexOf('replayBufferedFeatureEvents(');
    assert.ok(setActiveIdx !== -1 && replaceIdx !== -1 && setActiveIdx < replaceIdx, 'applyFeatureStartResponse must set activeFeature before replaceUpcoming');
    assert.ok(setActiveIdx < replayIdx, 'applyFeatureStartResponse must set activeFeature before replayBufferedFeatureEvents');
    assert.ok(/isFeatureStart:\s*true/.test(applyFeatStartBody), 'applyFeatureStartResponse must mark dj with isFeatureStart: true');
    const chReadyBody = extractFnBody(programClientJs, 'applyFeatureChapterReadyData');
    const featFinalBody = extractFnBody(programClientJs, 'applyFeatureFinalData');
    assert.ok(
      /clientState\.activeFeature\.id\s*!==\s*data\.featureId/.test(chReadyBody) &&
        /clientState\.activeFeature\.id\s*!==\s*data\.featureId/.test(featFinalBody),
      'applyFeatureChapterReadyData and applyFeatureFinalData must verify activeFeature.id === data.featureId'
    );

    // --- #27: Public shared mode sleep timer UI (runtime VM test) ---
    const triggerSleepSrc = extractFullFn(appJs, 'triggerSleepStop');
    const clearSleepSrc = extractFullFn(appJs, 'clearSleepStop');
    const applySleepSrc = extractFullFn(appJs, 'applySleepTimerState');
    const ensureSleepIntSrc = extractFullFn(appJs, 'ensureSleepTimerInterval');
    const checkDeadlineSrc = extractFullFn(appJs, 'checkSleepTimerDeadline');
    const sleepPosts = [];
    const sleepIntervals = [];
    const sleepSandbox = {
      console,
      Math,
      Number,
      Boolean,
      Date,
      setTimeout,
      clearTimeout,
      setInterval(fn, ms) {
        sleepIntervals.push({ fn, ms });
        return sleepIntervals.length;
      },
      clearInterval() {},
      playSeq: 1,
      speechSeq: 1,
      bumpTrackActionEpoch: () => 2,
      stopSleepTimerInterval: () => {
        sleepSandbox.appState.sleepIntervalId = null;
      },
      transitionCtrl: { cancel() {} },
      activeIntroPostCleanup: null,
      disarmAutoplayUnlock: () => {},
      renderSleepTimerChip: () => {},
      musicAudio: { paused: false, pause() { this.paused = true; } },
      ttsAudio: { paused: true, pause() {} },
      stopDjSpeech: () => {},
      stopCallerAudio: () => {},
      stopVoicePreview: () => {},
      setMusicFade: () => {},
      rampMusicFade: () => {},
      setMusicLevel: () => {},
      currentMusicLevel: () => 0.8,
      updateLiveTicker: () => {},
      setStatus: () => {},
      renderStation: () => {},
      syncSlimbarUI: () => {},
      toFiniteOrNull: (v) => (v === null || v === undefined || typeof v === 'boolean' || Array.isArray(v) || (typeof v === 'string' && !v.trim()) ? null : Number.isFinite(Number(v)) ? Number(v) : null),
      syncSleepTimerToServer(patch) {
        sleepPosts.push(patch);
      },
      appState: {
        sleepStopped: false,
        lastLocalSleepStopAt: 0,
        sleepIntervalId: null,
        sleepFadeTimerId: null,
        pendingIntroBridge: null,
        pendingManualIntroKey: '',
        pendingManualIntroTrackId: '',
        sleepTimer: { active: false, mode: null, deadlineTs: null, songsLeft: null, triggered: false },
      },
    };
    vm.runInNewContext(
      `${triggerSleepSrc}\n${clearSleepSrc}\n${applySleepSrc}\n${ensureSleepIntSrc}\n${checkDeadlineSrc}\nthis.triggerSleepStop = triggerSleepStop;\nthis.clearSleepStop = clearSleepStop;\nthis.applySleepTimerState = applySleepTimerState;\nthis.ensureSleepTimerInterval = ensureSleepTimerInterval;`,
      sleepSandbox
    );
    // 1) Deadline in future keeps 1s interval ticking
    sleepSandbox.applySleepTimerState(
      { active: true, mode: 'deadline', deadlineTs: Date.now() + 60000, stopped: false },
      { fromServer: true }
    );
    assert.strictEqual(sleepIntervals.length, 1, 'ensureSleepTimerInterval must start 1s tick in shared/server mode');
    assert.strictEqual(sleepIntervals[0].ms, 1000);
    // 2) Server-driven stop (fromServer: true, stopped: true) must NOT re-POST syncSleepTimerToServer
    sleepSandbox.applySleepTimerState({ active: false, stopped: true }, { fromServer: true });
    assert.strictEqual(sleepSandbox.appState.sleepStopped, true);
    assert.strictEqual(sleepPosts.length, 0, 'Server-driven sleep stop must NOT re-POST syncSleepTimerToServer');
    // 3) Server-driven resume/clear clears sleepStopped without re-POSTing
    sleepSandbox.applySleepTimerState({ active: false, stopped: false }, { fromServer: true });
    assert.strictEqual(sleepSandbox.appState.sleepStopped, false);
    assert.strictEqual(sleepPosts.length, 0);

    const endedBody = extractFnBody(appJs, 'handleTrackEnded');
    assert.ok(
      /!isAdminPublicShared\(\)/.test(endedBody),
      'handleTrackEnded must not locally decrement songsLeft under isAdminPublicShared()'
    );
    const applyLiveBody = extractFnBody(appJs, 'applyLiveSnapshot');
    assert.ok(
      /clearSleepStop\(\{\s*syncServer:\s*false\s*\}\)/.test(applyLiveBody),
      'applyLiveSnapshot must clear sleepStopped via clearSleepStop({ syncServer: false }) when server clears sleepStopped'
    );

    // --- #30: #prevBtn & shortcuts in admin public shared mode ---
    const syncPrevSrc = extractFullFn(appJs, 'syncPrevBtnState');
    const prevBtnEl = { disabled: true };
    const prevSandbox = {
      isAdminPublicShared: () => true,
      appState: {
        currentIndex: 0,
        live: { history: [] },
      },
      musicAudio: { currentTime: 0 },
      $: (id) => (id === 'prevBtn' ? prevBtnEl : null),
    };
    vm.runInNewContext(`${syncPrevSrc}\nthis.syncPrevBtnState = syncPrevBtnState;`, prevSandbox);
    prevSandbox.syncPrevBtnState();
    assert.strictEqual(prevBtnEl.disabled, true, 'Empty live.history & currentTime <= 3 must disable #prevBtn');
    prevSandbox.musicAudio.currentTime = 4;
    prevSandbox.syncPrevBtnState();
    assert.strictEqual(prevBtnEl.disabled, false, 'currentTime > 3 must enable #prevBtn in admin public shared mode');
    prevSandbox.musicAudio.currentTime = 0;
    prevSandbox.appState.live.history = [{ id: 'prev1' }];
    prevSandbox.syncPrevBtnState();
    assert.strictEqual(prevBtnEl.disabled, false, 'Non-empty live.history must enable #prevBtn even at currentTime <= 3');

    assert.ok(
      /syncPrevBtnState\s*\(\s*\)/.test(applyLiveBody),
      'applyLiveSnapshot must call syncPrevBtnState()'
    );
    assert.ok(
      /addEventListener\(\s*['"]timeupdate['"][\s\S]{0,240}syncPrevBtnState\s*\(\s*\)/.test(appJs),
      'musicAudio timeupdate must call syncPrevBtnState() on <=3 vs >3 threshold crossings'
    );
    assert.ok(
      /setHandler\(\s*['"]previoustrack['"]\s*,\s*\(\)\s*=>\s*\$\(\s*['"]prevBtn['"]\s*\)\?\.click\(\)\s*\)/.test(appJs),
      'MediaSession previoustrack must delegate to #prevBtn.click()'
    );
    assert.ok(
      /key\s*===\s*['"]prev['"]\)\s*\$\(\s*['"]prevBtn['"]\s*\)\?\.click\(\)/.test(appJs),
      'onMediaKey prev must delegate to #prevBtn.click()'
    );
    assert.ok(
      /e\.key\s*===\s*['"]ArrowLeft['"][\s\S]{0,160}e\.shiftKey[\s\S]{0,60}\$\(\s*['"]prevBtn['"]\s*\)\?\.click\(\)/.test(appJs),
      'Shift+ArrowLeft shortcut must delegate to #prevBtn.click()'
    );
  });

  // ---------------------------------------------------------------------------
  // M3B-FRONTEND-GUARDS-01: Batch 3 M3B regressions (#28, #22, #31, #32, #3)
  // ---------------------------------------------------------------------------
  await test('M3B-FRONTEND-GUARDS-01 (#28, #22, #31, #32, #3): WebGL context restore rebuild, admin DJ message dedup, NEW badge, NotAllowedError duck recovery & bridge-aired', async () => {
    const extractFullFn = (src, fnName) => {
      const m = new RegExp(`(?:async\\s+)?function\\s+${fnName}\\s*\\(`).exec(src);
      assert.ok(m, `Expected function ${fnName}()`);
      let pDepth = 1;
      let p = m.index + m[0].length;
      while (p < src.length && pDepth > 0) {
        if (src[p] === '(') pDepth++;
        else if (src[p] === ')') pDepth--;
        p++;
      }
      assert.strictEqual(pDepth, 0, `Unbalanced params in ${fnName}()`);
      const braceStart = src.indexOf('{', p);
      assert.ok(braceStart !== -1, `Expected body brace in ${fnName}()`);
      let depth = 1;
      let i = braceStart + 1;
      while (i < src.length && depth > 0) {
        if (src[i] === '{') depth++;
        else if (src[i] === '}') depth--;
        i++;
      }
      assert.strictEqual(depth, 0, `Unbalanced braces in ${fnName}()`);
      return src.slice(m.index, i);
    };

    // --- #28: KleinOceanGlRenderer _onContextRestored full GPU resource rebuild ---
    let idSeq = 1;
    let drawCalls = 0;
    const uploadedSources = [];
    const glMock = {
      VERTEX_SHADER: 35633,
      FRAGMENT_SHADER: 35632,
      COMPILE_STATUS: 35713,
      LINK_STATUS: 35714,
      MAX_SAMPLES: 36183,
      TEXTURE_2D: 3553,
      TEXTURE0: 33984,
      TEXTURE1: 33985,
      TEXTURE2: 33986,
      TEXTURE3: 33987,
      UNPACK_FLIP_Y_WEBGL: 37440,
      TEXTURE_MIN_FILTER: 10241,
      TEXTURE_MAG_FILTER: 10240,
      TEXTURE_WRAP_S: 10242,
      TEXTURE_WRAP_T: 10243,
      NEAREST: 9728,
      LINEAR: 9729,
      LINEAR_MIPMAP_LINEAR: 9987,
      CLAMP_TO_EDGE: 33071,
      RGBA: 6408,
      RGBA8: 32856,
      RGBA16F: 34842,
      UNSIGNED_BYTE: 5121,
      HALF_FLOAT: 5131,
      FRAMEBUFFER: 36160,
      READ_FRAMEBUFFER: 36008,
      DRAW_FRAMEBUFFER: 36009,
      COLOR_ATTACHMENT0: 36064,
      COLOR_ATTACHMENT1: 36065,
      DEPTH_ATTACHMENT: 36096,
      DEPTH_COMPONENT16: 33189,
      FRAMEBUFFER_COMPLETE: 36053,
      ARRAY_BUFFER: 34962,
      ELEMENT_ARRAY_BUFFER: 34963,
      STATIC_DRAW: 35044,
      FLOAT: 5126,
      DEPTH_TEST: 2929,
      LEQUAL: 515,
      COLOR_BUFFER_BIT: 16384,
      DEPTH_BUFFER_BIT: 256,
      TRIANGLE_STRIP: 5,
      TRIANGLES: 4,
      UNSIGNED_SHORT: 5123,
      getExtension: () => ({}),
      getParameter: () => 4,
      createTexture: () => ({ kind: 'tex', id: idSeq++ }),
      deleteTexture() {},
      bindTexture() {},
      pixelStorei() {},
      texParameteri() {},
      texImage2D() {
        const data = arguments.length === 6 ? arguments[5] : arguments[8];
        if (data && data.__customMarker) uploadedSources.push(data.__customMarker);
      },
      generateMipmap() {},
      createFramebuffer: () => ({ kind: 'fbo', id: idSeq++ }),
      deleteFramebuffer() {},
      bindFramebuffer() {},
      framebufferTexture2D() {},
      framebufferRenderbuffer() {},
      checkFramebufferStatus: () => 36053,
      createRenderbuffer: () => ({ kind: 'rb', id: idSeq++ }),
      deleteRenderbuffer() {},
      bindRenderbuffer() {},
      renderbufferStorage() {},
      renderbufferStorageMultisample() {},
      drawBuffers() {},
      createShader: (type) => ({ kind: 'shader', type, id: idSeq++ }),
      shaderSource() {},
      compileShader() {},
      getShaderParameter: () => true,
      getShaderInfoLog: () => '',
      deleteShader() {},
      createProgram: () => ({ kind: 'prog', id: idSeq++ }),
      attachShader() {},
      linkProgram() {},
      getProgramParameter: () => true,
      getProgramInfoLog: () => '',
      deleteProgram() {},
      useProgram() {},
      getUniformLocation: (_prog, name) => ({ name, id: idSeq++ }),
      activeTexture() {},
      uniform1i() {},
      uniform1f() {},
      uniform1fv() {},
      uniform2f() {},
      createVertexArray: () => ({ kind: 'vao', id: idSeq++ }),
      deleteVertexArray() {},
      bindVertexArray() {},
      createBuffer: () => ({ kind: 'buf', id: idSeq++ }),
      deleteBuffer() {},
      bindBuffer() {},
      bufferData() {},
      enableVertexAttribArray() {},
      vertexAttribPointer() {},
      vertexAttribDivisor() {},
      viewport() {},
      enable() {},
      disable() {},
      depthFunc() {},
      depthMask() {},
      clearColor() {},
      clear() {},
      drawArrays() {
        drawCalls += 1;
      },
      drawElementsInstanced() {
        drawCalls += 1;
      },
      blitFramebuffer() {},
    };
    const glListeners = new Map();
    const fakeGlCanvas = {
      width: 540,
      height: 700,
      clientWidth: 540,
      clientHeight: 700,
      getContext(type) {
        return type === 'webgl2' ? glMock : null;
      },
      addEventListener(evt, fn) {
        if (!glListeners.has(evt)) glListeners.set(evt, []);
        glListeners.get(evt).push(fn);
      },
      removeEventListener() {},
    };
    const fake2dCanvas = {
      width: 520,
      height: 700,
      getContext: () => ({
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        lineCap: '',
        fillRect() {},
        beginPath() {},
        moveTo() {},
        quadraticCurveTo() {},
        stroke() {},
        drawImage() {},
        getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      }),
    };
    const glSandbox = {
      console,
      Math,
      Number,
      String,
      Boolean,
      Array,
      Uint8Array,
      Uint16Array,
      Float32Array,
      Map,
      WeakMap,
      document: {
        createElement: () => fake2dCanvas,
      },
    };
    glSandbox.window = glSandbox;
    vm.runInNewContext(kleinOceanGlJs, glSandbox, { filename: 'klein-ocean-gl.js' });
    const renderer = new glSandbox.KleinOceanGlRenderer(fakeGlCanvas, { width: 320, height: 420 });
    const firstProgDraw = renderer.progDraw;
    const firstQuadVao = renderer.quadVao;
    const firstTexAtlas = renderer.texAtlas;
    const customCanvas = { width: 320, height: 420, __customMarker: 'custom-cover' };
    renderer._uploadSource(customCanvas, { width: 64, height: 64, data: new Uint8Array(64 * 64 * 4) });

    // Lose context -> render() must be skipped
    drawCalls = 0;
    for (const fn of glListeners.get('webglcontextlost') || []) fn({ preventDefault() {} });
    assert.strictEqual(renderer.lost, true);
    renderer.render({ t: 0, ptrX: 0, ptrY: 0, ptrVx: 0, ptrVy: 0, swell: 1, foamAmt: 1, kleinSat: 1, ptrStr: 0, beat: 0, schemeStyle: 0, waveMode: 0, exposure: 0.5, quietStrength: 0.5, duck: 1, lumaCap: 0.46, frame: 1, renderMode: 0 });
    assert.strictEqual(drawCalls, 0, 'Lost WebGL2 context must skip rendering');

    // Restore context -> GPU resources rebuilt with fresh handles & custom source re-uploaded
    uploadedSources.length = 0;
    for (const fn of glListeners.get('webglcontextrestored') || []) fn();
    assert.strictEqual(renderer.lost, false);
    assert.notStrictEqual(renderer.progDraw, firstProgDraw, '_onContextRestored must rebuild shader programs');
    assert.notStrictEqual(renderer.quadVao, firstQuadVao, '_onContextRestored must rebuild quadVao');
    assert.notStrictEqual(renderer.texAtlas, firstTexAtlas, '_onContextRestored must rebuild texAtlas');
    assert.ok(uploadedSources.includes('custom-cover'), '_onContextRestored must re-upload _lastSource');
    renderer.render({ t: 0.1, ptrX: 0, ptrY: 0, ptrVx: 0, ptrVy: 0, swell: 1, foamAmt: 1, kleinSat: 1, ptrStr: 0, beat: 0, schemeStyle: 0, waveMode: 0, exposure: 0.5, quietStrength: 0.5, duck: 1, lumaCap: 0.46, frame: 2, renderMode: 0 });
    assert.ok(drawCalls > 0, 'Restored WebGL2 renderer must resume drawing cleanly');
    renderer.destroy();

    // --- #22: Admin public shared mode DJ message & unread badge deduplication ---
    const normCmpSrc = extractFullFn(appJs, 'normalizeBroadcastCompareText');
    const rememberIdSrc = extractFullFn(appJs, 'rememberBroadcastId');
    const isDupBcSrc = extractFullFn(appJs, 'isDuplicateBroadcastMessage');
    const handleBcSrc = extractFullFn(appJs, 'handleLiveBroadcast');
    const applyMsgsSrc = extractFullFn(appJs, 'applyServerMessages');
    const normPartsSrc = extractFullFn(appJs, 'normalizeDjParts');
    const sendChatSrc = extractFullFn(appJs, 'sendChat');
    const spokenCalls = [];
    const initialMessages = [
      { role: 'user', text: '来首歌', ts: Date.now() - 2000 },
      { role: 'dj', say: '好的，接下来这首歌送给你！', text: '好的，接下来这首歌送给你！', trackId: 't1', ts: Date.now() - 1000 },
    ];
    const bcSandbox = {
      console,
      Math,
      Number,
      String,
      Boolean,
      Array,
      Set,
      Date,
      JSON,
      Promise,
      MAX_MESSAGES_WINDOW: 60,
      chatSeq: 0,
      chatPendingCount: 0,
      isPublicListener: () => false,
      isAdminPublicShared: () => true,
      isAnyVoicePlaying: () => true,
      setActiveHost: () => {},
      pruneSessionMemory: () => {},
      renderMessages: () => {},
      updateHistoryBadges: () => {},
      updateLiveTicker: () => {},
      splitIntoLines: (t) => [t],
      $: () => null,
      syncSendBtnState: () => {},
      programClientHooks: { hideSeriesOptions() {}, setActiveFeature() {}, showSeriesOptions() {} },
      resumeAudioGraph: () => {},
      renderStation: () => {},
      isLikelyInstantControlText: () => false,
      playCallerVoiceAsync: async () => false,
      stopCallerAudio: () => {},
      restoreMusicSmooth: () => {},
      handleInstantControl: () => {},
      applyChatClientActions: () => ({ playlistTakeover: null }),
      ingestBridgesPayload: () => {},
      clearSleepStop: () => {},
      renderPlaylistSessionBar: () => {},
      applyAdminLiveOrResync: () => {},
      enqueueAndPlay: () => {},
      getQueueIds: () => ['t1'],
      setStatus: () => {},
      playDjParts(parts, meta) {
        spokenCalls.push({ parts, meta });
      },
      appState: {
        lastBroadcastId: '',
        seenBroadcastIds: new Set(),
        lastSpokenBroadcastId: '',
        lastSpokenBroadcastText: '',
        lastSpokenBroadcastAt: 0,
        activeBroadcast: { text: '好的，接下来这首歌送给你。', id: 'bc_http' },
        speechSession: { seq: 1 },
        historyOpen: false,
        unreadHistoryCount: 0,
        listenerMuted: false,
        activeHost: { id: 'hean', name: '何安' },
        settings: { callerVoiceEnabled: false, ttsEnabled: true },
        stations: [],
        currentIndex: 0,
        queue: [{ id: 't1', name: 'Song 1' }],
        live: { currentTrack: { id: 't1' } },
        messages: [...initialMessages],
      },
      fetch: async () => ({
        ok: true,
        json: async () => ({
          messages: [
            ...initialMessages,
            { role: 'user', text: '点一首夜曲', ts: Date.now() },
            { role: 'dj', say: '这就为你安排夜曲', text: '这就为你安排夜曲', ts: Date.now() },
          ],
          dj: { say: '这就为你安排夜曲', parts: [{ text: '这就为你安排夜曲', ttsUrl: '/tts/1.mp3' }], action: 'play', tracks: [{ id: 't2' }] },
        }),
      }),
    };
    vm.runInNewContext(
      `${normCmpSrc}\n${rememberIdSrc}\n${isDupBcSrc}\n${normPartsSrc}\n${handleBcSrc}\n${applyMsgsSrc}\n${sendChatSrc}\nthis.rememberBroadcastId = rememberBroadcastId;\nthis.isDuplicateBroadcastMessage = isDuplicateBroadcastMessage;\nthis.handleLiveBroadcast = handleLiveBroadcast;\nthis.sendChat = sendChat;`,
      bcSandbox
    );

    // Bounded Set of 40 IDs
    for (let i = 0; i < 45; i++) bcSandbox.rememberBroadcastId(`id_${i}`);
    assert.strictEqual(bcSandbox.appState.seenBroadcastIds.size, 40, 'seenBroadcastIds must stay bounded to 40 entries');
    assert.strictEqual(bcSandbox.isDuplicateBroadcastMessage({ id: 'id_44' }), true);
    assert.strictEqual(bcSandbox.isDuplicateBroadcastMessage({ id: 'id_0' }), false);

    // Matching recent DJ message in admin public shared mode must be flagged as duplicate & not pushed or spoken again
    const dupBc = {
      id: 'bc_sse_1',
      text: '好的 接下来这首歌送给你',
      parts: [{ text: '好的，接下来这首歌送给你。', ttsUrl: '/tts/dup.mp3' }],
    };
    assert.strictEqual(bcSandbox.isDuplicateBroadcastMessage(dupBc), true);
    const msgCountBefore = bcSandbox.appState.messages.length;
    bcSandbox.handleLiveBroadcast(dupBc);
    assert.strictEqual(bcSandbox.appState.messages.length, msgCountBefore, 'Duplicate admin SSE broadcast must not append duplicate message');
    assert.strictEqual(bcSandbox.appState.unreadHistoryCount, 0, 'Duplicate admin SSE broadcast must not increment unreadHistoryCount');
    assert.strictEqual(spokenCalls.length, 0, 'Duplicate admin SSE broadcast must not re-speak activeBroadcast text');

    // sendChat with data.messages already containing DJ reply increments unreadHistoryCount strictly once
    await bcSandbox.sendChat('点一首夜曲');
    assert.strictEqual(bcSandbox.appState.unreadHistoryCount, 1, 'sendChat must compute unread delta once via applyServerMessages');

    // --- #31: NEW badge renders for isDiscovery || source === 'discovery' ---
    const renderBadgesSrc = extractFullFn(appJs, 'renderTrackBadges');
    const badgeSb = { escapeHtml: (s) => String(s || '') };
    vm.runInNewContext(`${renderBadgesSrc}\nthis.renderTrackBadges = renderTrackBadges;`, badgeSb);
    assert.ok(badgeSb.renderTrackBadges({ id: 'd1', isDiscovery: true }).includes('NEW'), 'app.js renderTrackBadges must render NEW for isDiscovery: true');
    assert.ok(badgeSb.renderTrackBadges({ id: 'd2', source: 'discovery' }).includes('NEW'), 'app.js renderTrackBadges must render NEW for source === "discovery"');
    assert.strictEqual(badgeSb.renderTrackBadges({ id: 'l1', source: 'library' }).includes('NEW'), false);
    assert.ok(/track\s*&&\s*\(\s*track\.isDiscovery\s*\|\|\s*track\.source\s*===\s*['"]discovery['"]\s*\)/.test(programClientJs), 'program-client.js must render NEW for track.isDiscovery || track.source === "discovery"');

    // --- #32: NotAllowedError on ttsAudio.play() restores music level & paused_admin pauses/restores ---
    const playDjPartsSrc = extractFullFn(appJs, 'playDjParts');
    const disarmSrc = extractFullFn(appJs, 'disarmAutoplayUnlock');
    let restoreCalls = 0;
    const setMusicLevels = [];
    const duckSb = {
      console,
      Math,
      Number,
      String,
      Boolean,
      Array,
      Date,
      Promise,
      setTimeout,
      speechSeq: 0,
      appState: {
        sleepStopped: false,
        currentIndex: 0,
        queue: [{ id: 't1' }],
        activeBroadcast: null,
        speechSession: null,
        activeHost: { id: 'hean', name: '何安' },
        settings: { ttsEnabled: true },
        listenerMuted: false,
        stripFlashTimer: null,
        isSlimbar: false,
        autoplayUnlockArmed: true,
        pendingAutoplay: { music: false, dj: true },
        lastSpokenBroadcastId: '',
        lastSpokenBroadcastText: '',
        lastSpokenBroadcastAt: 0,
      },
      programClientHooks: { getActiveFeature: () => null },
      isFeatureStartBroadcastActive: () => false,
      isStaleStationBridgeType: () => false,
      isAnyVoicePlaying: () => false,
      stopCallerAudio: () => {},
      stopVoicePreview: () => {},
      stopDjSpeech: () => {},
      resolveHostById: () => ({ id: 'hean', name: '何安' }),
      isHostMatchingCurrentSettings: () => true,
      setActiveHost: () => {},
      updateBroadcastMeta: () => {},
      renderVoiceMeters: () => {},
      $: () => null,
      updateLiveTicker: () => {},
      openBroadcastCard: () => {},
      pulseBroadcastCardPill: () => {},
      isBroadcastCardOpen: () => false,
      renderBroadcastTranscript: () => {},
      estimatePartDurationSec: () => 4,
      getSessionTotalDuration: () => 4,
      fmtTimePad: () => '00:04',
      clearStripFlash: () => {},
      syncSlimbarUI: () => {},
      ensureEnergyLoop: () => {},
      syncBroadcastTranscriptCard: () => {},
      resumeAudioGraph: () => {},
      setVoiceLevel: () => {},
      getDjTargetVol: () => 0.9,
      armAutoplayUnlock: () => {},
      stripTyper: { revealAll() {}, setCursorState() {} },
      slimbarTyper: { revealAll() {}, setCursorState() {} },
      renderStation: () => {},
      renderMessages: () => {},
      restoreTickerAfterUnlock: () => {},
      AUTOPLAY_UNLOCK_TICKER: '浏览器需要一次点击即可出声 · 点任意处立刻开播',
      autoplayUnlockCleanup: null,
      getMusicTargetVol: () => 0.8,
      getMusicDuckedVol: () => 0.24,
      currentMusicLevel: () => 0.8,
      restoreMusicSmooth() {
        restoreCalls += 1;
      },
      setMusicLevel(v) {
        setMusicLevels.push(v);
      },
      ttsAudio: {
        src: '',
        paused: true,
        play() {
          const err = new Error('Autoplay blocked');
          err.name = 'NotAllowedError';
          return Promise.reject(err);
        },
      },
      splitIntoLines: (t) => [t],
    };
    vm.runInNewContext(
      `${normCmpSrc}\n${normPartsSrc}\n${playDjPartsSrc}\n${disarmSrc}\nthis.playDjParts = playDjParts;\nthis.disarmAutoplayUnlock = disarmAutoplayUnlock;`,
      duckSb
    );
    duckSb.playDjParts([{ text: '测试自动播放被拒恢复音量', ttsUrl: '/tts/blocked.mp3' }], { segmentType: 'bridge' });
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(restoreCalls >= 1, 'ttsAudio.play() NotAllowedError must call restoreMusicSmooth()');
    assert.ok(setMusicLevels.includes(0.8), 'ttsAudio.play() NotAllowedError must restore full music level (0.8)');

    setMusicLevels.length = 0;
    duckSb.disarmAutoplayUnlock({ restoreTicker: false });
    assert.ok(setMusicLevels.includes(0.8), 'disarmAutoplayUnlock must re-sync music level to getMusicTargetVol() when voice is idle');

    // paused_admin guard in applyLiveSnapshot
    const applyLiveBody = extractFnBody(appJs, 'applyLiveSnapshot');
    assert.ok(
      /live\.status\s*===\s*['"]paused_admin['"][\s\S]{0,220}musicAudio\.pause\(\)[\s\S]{0,160}restoreMusicSmooth\(\)/.test(applyLiveBody),
      'applyLiveSnapshot paused_admin must pause musicAudio and call restoreMusicSmooth()'
    );

    // #3: runStationTune local mode: 'next' preserves/aliases pendingBridge key & wires reportBridgeAired
    const tuneBody = extractFnBody(appJs, 'runStationTune');
    assert.ok(
      /reportBridgeAired\(\s*pendingBridge\s*,\s*pendingBridge\.key/.test(tuneBody) &&
        /pairKey/.test(tuneBody),
      'runStationTune mode: next must populate pairKey bridge and call reportBridgeAired -> /api/radio/bridge-aired'
    );
  });

  // ---------------------------------------------------------------------------
  // GATE2-WEATHER-GL-RESTORE-01 (#28): WeatherFxEngine preserves _kleinGl & _glCanvas across WebGL2 context loss/restore
  // ---------------------------------------------------------------------------
  await test('GATE2-WEATHER-GL-RESTORE-01 (#28): WeatherFxEngine keeps _kleinGl/_glCanvas across webglcontextlost and resumes after webglcontextrestored', () => {
    let contextLost = false;
    let drawCalls = 0;
    let ctorCalls = 0;
    let idSeq = 1;
    const glListeners = new Map();

    const makeGlMock = () => ({
      VERTEX_SHADER: 35633,
      FRAGMENT_SHADER: 35632,
      COMPILE_STATUS: 35713,
      LINK_STATUS: 35714,
      MAX_SAMPLES: 36183,
      TEXTURE_2D: 3553,
      TEXTURE0: 33984,
      TEXTURE1: 33985,
      TEXTURE2: 33986,
      TEXTURE3: 33987,
      UNPACK_FLIP_Y_WEBGL: 37440,
      TEXTURE_MIN_FILTER: 10241,
      TEXTURE_MAG_FILTER: 10240,
      TEXTURE_WRAP_S: 10242,
      TEXTURE_WRAP_T: 10243,
      NEAREST: 9728,
      LINEAR: 9729,
      LINEAR_MIPMAP_LINEAR: 9987,
      CLAMP_TO_EDGE: 33071,
      RGBA: 6408,
      RGBA8: 32856,
      RGBA16F: 34842,
      UNSIGNED_BYTE: 5121,
      HALF_FLOAT: 5131,
      FRAMEBUFFER: 36160,
      READ_FRAMEBUFFER: 36008,
      DRAW_FRAMEBUFFER: 36009,
      COLOR_ATTACHMENT0: 36064,
      COLOR_ATTACHMENT1: 36065,
      DEPTH_ATTACHMENT: 36096,
      DEPTH_COMPONENT16: 33189,
      FRAMEBUFFER_COMPLETE: 36053,
      ARRAY_BUFFER: 34962,
      ELEMENT_ARRAY_BUFFER: 34963,
      STATIC_DRAW: 35044,
      FLOAT: 5126,
      DEPTH_TEST: 2929,
      LEQUAL: 515,
      COLOR_BUFFER_BIT: 16384,
      DEPTH_BUFFER_BIT: 256,
      TRIANGLE_STRIP: 5,
      TRIANGLES: 4,
      UNSIGNED_SHORT: 5123,
      isContextLost: () => contextLost,
      getExtension: () => ({}),
      getParameter: () => 4,
      createTexture: () => ({ kind: 'tex', id: idSeq++ }),
      deleteTexture() {},
      bindTexture() {},
      pixelStorei() {},
      texParameteri() {},
      texImage2D() {},
      generateMipmap() {},
      createFramebuffer: () => ({ kind: 'fbo', id: idSeq++ }),
      deleteFramebuffer() {},
      bindFramebuffer() {},
      framebufferTexture2D() {},
      framebufferRenderbuffer() {},
      checkFramebufferStatus: () => 36053,
      createRenderbuffer: () => ({ kind: 'rb', id: idSeq++ }),
      deleteRenderbuffer() {},
      bindRenderbuffer() {},
      renderbufferStorage() {},
      renderbufferStorageMultisample() {},
      drawBuffers() {},
      createShader: (type) => ({ kind: 'shader', type, id: idSeq++ }),
      shaderSource() {},
      compileShader() {},
      getShaderParameter: () => !contextLost,
      getShaderInfoLog: () => (contextLost ? 'context lost' : ''),
      deleteShader() {},
      createProgram: () => ({ kind: 'prog', id: idSeq++ }),
      attachShader() {},
      linkProgram() {},
      getProgramParameter: () => !contextLost,
      getProgramInfoLog: () => (contextLost ? 'context lost' : ''),
      deleteProgram() {},
      useProgram() {},
      getUniformLocation: (_p, name) => ({ name, id: idSeq++ }),
      activeTexture() {},
      uniform1i() {},
      uniform1f() {},
      uniform1fv() {},
      uniform2f() {},
      createVertexArray: () => ({ kind: 'vao', id: idSeq++ }),
      deleteVertexArray() {},
      bindVertexArray() {},
      createBuffer: () => ({ kind: 'buf', id: idSeq++ }),
      deleteBuffer() {},
      bindBuffer() {},
      bufferData() {},
      enableVertexAttribArray() {},
      vertexAttribPointer() {},
      vertexAttribDivisor() {},
      viewport() {},
      enable() {},
      disable() {},
      depthFunc() {},
      depthMask() {},
      clearColor() {},
      clear() {},
      drawArrays() {
        drawCalls += 1;
      },
      drawElementsInstanced() {
        drawCalls += 1;
      },
      blitFramebuffer() {},
    });

    const parentNode = {
      children: [],
      insertBefore(node, ref) {
        if (!this.children.includes(node)) {
          const idx = ref ? this.children.indexOf(ref) : -1;
          if (idx >= 0) this.children.splice(idx, 0, node);
          else this.children.push(node);
        }
        node.parentNode = this;
      },
      appendChild(node) {
        if (!this.children.includes(node)) this.children.push(node);
        node.parentNode = this;
      },
      removeChild(node) {
        const idx = this.children.indexOf(node);
        if (idx >= 0) this.children.splice(idx, 1);
        node.parentNode = null;
      },
    };

    const make2dCtx = () => ({
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineCap: '',
      setTransform() {},
      clearRect() {},
      fillRect() {},
      fillText() {},
      save() {},
      restore() {},
      beginPath() {},
      moveTo() {},
      quadraticCurveTo() {},
      stroke() {},
      drawImage() {},
      getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    });

    const makeCanvasEl = () => ({
      width: 540,
      height: 690,
      clientWidth: 540,
      clientHeight: 690,
      className: '',
      style: {},
      parentNode: null,
      nextSibling: null,
      setAttribute() {},
      getBoundingClientRect: () => ({ width: 540, height: 690 }),
      getContext(type) {
        if (type === '2d') return make2dCtx();
        if (type === 'webgl2') return makeGlMock();
        return null;
      },
      addEventListener(evt, fn) {
        if (!glListeners.has(evt)) glListeners.set(evt, []);
        glListeners.get(evt).push(fn);
      },
      removeEventListener() {},
    });

    const mainCanvas = makeCanvasEl();
    parentNode.appendChild(mainCanvas);

    const createdCanvases = [];
    const wxSandbox = {
      console,
      Math,
      Number,
      String,
      Boolean,
      Array,
      Uint8Array,
      Uint16Array,
      Float32Array,
      Map,
      WeakMap,
      Set,
      devicePixelRatio: 1,
      requestAnimationFrame: () => 1,
      cancelAnimationFrame: () => {},
      matchMedia: () => ({ matches: false }),
      getComputedStyle: () => ({ getPropertyValue: () => '' }),
      ResizeObserver: class {
        observe() {}
        disconnect() {}
      },
      document: {
        hidden: false,
        documentElement: { getAttribute: () => 'cobalt' },
        body: { classList: { contains: () => false } },
        addEventListener() {},
        removeEventListener() {},
        createElement() {
          const el = makeCanvasEl();
          createdCanvases.push(el);
          return el;
        },
      },
    };
    wxSandbox.window = wxSandbox;
    wxSandbox.globalThis = wxSandbox;

    vm.runInNewContext(kleinOceanGlJs, wxSandbox, { filename: 'klein-ocean-gl.js' });
    const RealKleinCtor = wxSandbox.KleinOceanGlRenderer;
    wxSandbox.KleinOceanGlRenderer = class extends RealKleinCtor {
      constructor(canvas, opts) {
        ctorCalls += 1;
        super(canvas, opts);
      }
    };
    wxSandbox.KleinOceanGlRenderer.getPreset = RealKleinCtor.getPreset;
    wxSandbox.KleinOceanGlRenderer.PRESETS = RealKleinCtor.PRESETS;
    wxSandbox.KleinOceanGlRenderer.getSharedAtlasMeta = RealKleinCtor.getSharedAtlasMeta;

    vm.runInNewContext(weatherFxJs, wxSandbox, { filename: 'weather-fx.js' });

    const fx = new wxSandbox.WeatherFxEngine(mainCanvas, { kind: 'klein_ascii', intensity: 2 });
    fx.setPlaying(true);

    // Frame 1 initializes GL renderer and draws
    fx._renderKleinGlFrame(0.016, 0.1, { speed: 1, alpha: 1 });
    assert.strictEqual(ctorCalls, 1);
    assert.strictEqual(fx._kleinGlFailed, false);
    assert.ok(fx._glCanvas && fx._glCanvas.parentNode === parentNode, '_glCanvas must be attached to parentNode');
    assert.ok(drawCalls > 0, 'Initial Klein WebGL2 frame must draw');
    const initialProg = fx._kleinGl.progDraw;

    // Simulate WebGL context loss and render multiple frames while lost
    contextLost = true;
    drawCalls = 0;
    for (const fn of glListeners.get('webglcontextlost') || []) fn({ preventDefault() {} });
    assert.strictEqual(fx._kleinGl.lost, true);

    for (let i = 0; i < 4; i++) {
      fx._renderKleinGlFrame(0.016, 0.2 + i * 0.016, { speed: 1, alpha: 1 });
    }
    assert.strictEqual(ctorCalls, 1, 'WeatherFxEngine must reuse lost renderer without re-instantiating while lost');
    assert.strictEqual(fx._kleinGlFailed, false, '_kleinGlFailed must remain false during context loss');
    assert.ok(fx._kleinGl && !fx._kleinGl.destroyed, '_kleinGl must stay intact while waiting for webglcontextrestored');
    assert.strictEqual(fx._glCanvas.parentNode, parentNode, '_glCanvas must remain attached in DOM during context loss');
    assert.strictEqual(drawCalls, 0, 'Lost context must skip WebGL draw calls cleanly');

    // Simulate WebGL context restoration and render subsequent frame
    contextLost = false;
    for (const fn of glListeners.get('webglcontextrestored') || []) fn();
    assert.strictEqual(fx._kleinGl.lost, false);
    assert.notStrictEqual(fx._kleinGl.progDraw, initialProg, 'Restored renderer must rebuild shader programs');

    fx._renderKleinGlFrame(0.016, 0.4, { speed: 1, alpha: 1 });
    assert.strictEqual(fx._kleinGlFailed, false);
    assert.strictEqual(fx._glCanvas.parentNode, parentNode);
    assert.ok(drawCalls > 0, 'Rendering must resume cleanly after webglcontextrestored');
    fx.destroy();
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
