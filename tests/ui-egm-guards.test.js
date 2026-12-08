/**
 * Mechanical regression guards for Round 3 EGM visual & interaction optimizations:
 *   - OPT-01: Mobile @media (max-width: 580px) scoping vs. Electron 540px desktop `.vol-wrap`
 *   - OPT-05: Removed legacy DOM controls (#quickConsoleBtn, .statusbar, etc.) & DOM/script integrity
 *   - OPT-10: Single write site for `onAirStatus.textContent` & client hygiene
 *   - OPT-18: WeatherFxEngine.normalizeKind never maps cloudy/阴 to rain
 *   - OPT-22: server/state.js persistence for `exitOnClose` & `closeToTrayTipShown`
 *   - Contract parity: Electron IPC channels, chrisDesktop API, and ChrisAudioGraph fallback API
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
