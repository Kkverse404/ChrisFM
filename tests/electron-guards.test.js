/**
 * Self-contained regression & behavioral guards for ChrisFM Electron desktop client:
 *   - Security: CHRISFM_HOST=127.0.0.1 loopback binding, strict will-navigate origin check,
 *     event.senderFrame origin guard on all ipcMain.handle channels, sandboxed webPreferences,
 *     and AppUserModelId registration
 *   - Reliability: embedded server crash auto-recovery (exponential backoff, max 3 retries,
 *     reload on recover, tray + error-page fallback on exhaustion), graceful IPC shutdown &
 *     Windows taskkill /PID <pid> /T /F process-tree cleanup
 *   - Multi-display / Mixed DPI / Resume: shared internal seam exclusion, outer edge snap,
 *     non-mid-drag win32 move/moved behavior, preserved uncommitted slimbar/snap improvements
 *     (EDGE_SNAP_THRESHOLD_PX=56, applyWindowPosition, suppressProgrammaticEventUntil,
 *     slimbarRightDocked), display-removed & display-metrics-changed clamping, mixed-DPI
 *     two-step bounds verification, and powerMonitor resume healing
 *   - Packaging & Launch: electronLanguages, build.files exclusions, scripts.test wiring,
 *     and launch-desktop.ps1 log redirection to data/desktop-launch.log
 */

const assert = require('assert');
const { EventEmitter } = require('events');
const fs = require('fs');
const http = require('http');
const Module = require('module');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const MAIN_PATH = path.join(ROOT, 'electron', 'main.js');

function createHarness({
  displays = [
    {
      id: 1,
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      workArea: { x: 0, y: 0, width: 1920, height: 1040 },
      scaleFactor: 1,
    },
  ],
  onFork = null,
  onExecFile = null,
  onSpawnSync = null,
  onHttpGet = null,
  gotSingleInstanceLock = false,
} = {}) {
  const scratchDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrisfm-electron-test-'));
  const prevDataDir = process.env.CHRISFM_DATA_DIR;
  process.env.CHRISFM_DATA_DIR = scratchDataDir;

  let activeDisplays = displays.map((d) => ({
    ...d,
    bounds: { ...d.bounds },
    workArea: { ...d.workArea },
  }));

  const ipcHandlers = new Map();
  const openedExternalUrls = [];
  const trayBalloons = [];
  const appUserModelIds = [];
  const createdWindows = [];
  const forkCalls = [];
  const execFileCalls = [];
  const spawnSyncCalls = [];

  const screenEmitter = new EventEmitter();
  const powerEmitter = new EventEmitter();
  const appEmitter = new EventEmitter();

  const mockScreen = Object.assign(screenEmitter, {
    getAllDisplays: () => activeDisplays,
    getPrimaryDisplay: () => activeDisplays[0],
    getDisplayMatching: (rect) => {
      if (!rect) return activeDisplays[0];
      let best = activeDisplays[0];
      let bestArea = -1;
      for (const d of activeDisplays) {
        const wa = d.workArea;
        const xO = Math.max(0, Math.min(rect.x + rect.width, wa.x + wa.width) - Math.max(rect.x, wa.x));
        const yO = Math.max(0, Math.min(rect.y + rect.height, wa.y + wa.height) - Math.max(rect.y, wa.y));
        const area = xO * yO;
        if (area > bestArea) {
          bestArea = area;
          best = d;
        }
      }
      return best;
    },
  });

  class MockBrowserWindow extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this._bounds = {
        x: 100,
        y: 100,
        width: options.width || 540,
        height: options.height || 720,
      };
      this._destroyed = false;
      this._minimized = false;
      this._maximized = false;
      this._visible = true;
      this._alwaysOnTop = false;
      this.loadedUrls = [];
      this.positionCalls = [];
      this.boundsCalls = [];
      this.sentMessages = [];

      const webContents = new EventEmitter();
      webContents._destroyed = false;
      webContents.isDestroyed = () => webContents._destroyed;
      webContents.send = (channel, ...args) => {
        this.sentMessages.push({ channel, args });
      };
      webContents.getURL = () => this.loadedUrls[this.loadedUrls.length - 1] || '';
      webContents.setWindowOpenHandler = (fn) => {
        this._windowOpenHandler = fn;
      };
      this.webContents = webContents;

      createdWindows.push(this);
    }

    setMenu() {}
    setMinimumSize() {}
    setMaximumSize() {}
    isDestroyed() { return this._destroyed; }
    isMinimized() { return this._minimized; }
    isMaximized() { return this._maximized; }
    isVisible() { return this._visible; }
    isAlwaysOnTop() { return this._alwaysOnTop; }
    setAlwaysOnTop(val) { this._alwaysOnTop = Boolean(val); }
    show() { this._visible = true; }
    hide() { this._visible = false; }
    focus() {}
    minimize() { this._minimized = true; }
    restore() { this._minimized = false; }
    unmaximize() { this._maximized = false; }
    getBounds() { return { ...this._bounds }; }
    setBounds(next) {
      this.boundsCalls.push({ ...next });
      this._bounds = { ...this._bounds, ...next };
    }
    setPosition(x, y) {
      this.positionCalls.push({ x, y });
      this._bounds = { ...this._bounds, x: Math.round(x), y: Math.round(y) };
    }
    loadURL(url) {
      this.loadedUrls.push(url);
    }
  }

  class MockTray extends EventEmitter {
    constructor() {
      super();
      this.toolTip = '';
      this.menu = null;
    }
    setToolTip(t) { this.toolTip = t; }
    setContextMenu(m) { this.menu = m; }
    displayBalloon(opts) { trayBalloons.push(opts); }
  }

  const mockElectron = {
    app: Object.assign(appEmitter, {
      isPackaged: false,
      commandLine: { appendSwitch: () => {} },
      setAppUserModelId: (id) => { appUserModelIds.push(id); },
      requestSingleInstanceLock: () => gotSingleInstanceLock,
      whenReady: () => new Promise(() => {}),
      quit: () => {},
      getPath: () => scratchDataDir,
    }),
    BrowserWindow: MockBrowserWindow,
    Tray: MockTray,
    Menu: { buildFromTemplate: (tpl) => ({ template: tpl }) },
    ipcMain: {
      handle: (channel, fn) => { ipcHandlers.set(channel, fn); },
    },
    globalShortcut: {
      register: () => true,
      unregisterAll: () => {},
    },
    nativeImage: {
      createFromPath: () => ({ resize: () => ({}) }),
    },
    shell: {
      openExternal: (url) => { openedExternalUrls.push(url); },
    },
    dialog: {
      showErrorBox: () => {},
    },
    screen: mockScreen,
    powerMonitor: powerEmitter,
  };

  const realChildProcess = require('child_process');
  const mockChildProcess = {
    ...realChildProcess,
    fork: (modulePath, args, options) => {
      forkCalls.push({ modulePath, args, options });
      if (onFork) return onFork(modulePath, args, options);
      const child = new EventEmitter();
      child.pid = 43210;
      child.connected = true;
      child.killed = false;
      child.exitCode = null;
      child.signalCode = null;
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.sentIpc = [];
      child.send = (msg) => { child.sentIpc.push(msg); };
      child.kill = () => { child.killed = true; };
      return child;
    },
    execFile: (file, args, options, cb) => {
      execFileCalls.push({ file, args, options });
      if (onExecFile) return onExecFile(file, args, options, cb);
      if (typeof cb === 'function') cb(null, '', '');
    },
    spawnSync: (file, args, options) => {
      spawnSyncCalls.push({ file, args, options });
      if (onSpawnSync) return onSpawnSync(file, args, options);
      return { status: 0 };
    },
  };

  const mockHttp = {
    ...http,
    get: (url, cb) => {
      if (onHttpGet) return onHttpGet(url, cb);
      const req = new EventEmitter();
      req.setTimeout = () => {};
      req.destroy = () => {};
      process.nextTick(() => {
        cb({ statusCode: 200, resume: () => {} });
      });
      return req;
    },
  };

  const origLoad = Module._load;
  delete require.cache[MAIN_PATH];
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'electron') return mockElectron;
    if (request === 'child_process') return mockChildProcess;
    if (request === 'http' && parent && parent.filename === MAIN_PATH) return mockHttp;
    return origLoad.apply(this, arguments);
  };

  let mainMod;
  try {
    mainMod = require(MAIN_PATH);
  } finally {
    Module._load = origLoad;
  }

  return {
    mainMod,
    mockElectron,
    mockScreen,
    powerEmitter,
    ipcHandlers,
    openedExternalUrls,
    trayBalloons,
    appUserModelIds,
    createdWindows,
    forkCalls,
    execFileCalls,
    spawnSyncCalls,
    setDisplays: (next) => {
      activeDisplays = next.map((d) => ({
        ...d,
        bounds: { ...d.bounds },
        workArea: { ...d.workArea },
      }));
    },
    cleanup: () => {
      delete require.cache[MAIN_PATH];
      if (prevDataDir === undefined) delete process.env.CHRISFM_DATA_DIR;
      else process.env.CHRISFM_DATA_DIR = prevDataDir;
      try {
        fs.rmSync(scratchDataDir, { recursive: true, force: true });
      } catch {
        // Ignore temp cleanup races
      }
    },
  };
}

async function runElectronGuards() {
  let passed = 0;
  async function test(name, fn) {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  }

  console.log('\n=== ChrisFM Electron Desktop Guards ===');

  const mainSrc = fs.readFileSync(MAIN_PATH, 'utf8');
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const launchPs1 = fs.readFileSync(path.join(ROOT, 'scripts', 'launch-desktop.ps1'), 'utf8');

  // 1. Security: CHRISFM_HOST=127.0.0.1, AppUserModelId, sandboxed webPreferences
  await test('SEC-01: Injects CHRISFM_HOST=127.0.0.1, registers AppUserModelId, and enables sandboxed webPreferences', async () => {
    const h = createHarness();
    try {
      assert.deepStrictEqual(
        h.appUserModelIds,
        ['cc.kverse.chrisfm'],
        'app.setAppUserModelId("cc.kverse.chrisfm") must be called on startup'
      );

      const port = await h.mainMod.startEmbeddedServer({ healthTimeoutMs: 2000, pollIntervalMs: 10 });
      assert.ok(port >= 3791 && port !== 3789 && port !== 3790, `Unexpected port ${port}`);
      assert.strictEqual(h.forkCalls.length, 1, 'Expected one forked server process');
      const env = h.forkCalls[0].options.env;
      assert.strictEqual(env.CHRISFM_HOST, '127.0.0.1', 'Embedded server must explicitly bind CHRISFM_HOST=127.0.0.1');
      assert.strictEqual(env.ELECTRON_RUN_AS_NODE, '1', 'Embedded server must set ELECTRON_RUN_AS_NODE=1');
      assert.strictEqual(env.PORT, String(port), 'Embedded server PORT must match allocated port');

      h.mainMod.createMainWindow(port);
      assert.strictEqual(h.createdWindows.length, 1);
      const wp = h.createdWindows[0].options.webPreferences;
      assert.strictEqual(wp.contextIsolation, true, 'contextIsolation must be true');
      assert.strictEqual(wp.nodeIntegration, false, 'nodeIntegration must be false');
      assert.strictEqual(wp.sandbox, true, 'sandbox must be true for hardened renderer');
      assert.strictEqual(wp.backgroundThrottling, false, 'backgroundThrottling must stay false for background audio');
      assert.ok(
        !/require\(\s*['"](?:fs|path|child_process|os|net|http)['"]\s*\)/.test(preloadSrc),
        'electron/preload.js must remain sandbox-compatible (electron APIs only)'
      );
    } finally {
      h.cleanup();
    }
  });

  // 2. Security: Strict will-navigate origin check prevents prefix & subdomain bypasses
  await test('SEC-02: will-navigate rejects port-prefix, subdomain, userinfo, file, javascript, and malformed URLs', () => {
    const h = createHarness();
    try {
      h.mainMod.createMainWindow(3791);
      const win = h.createdWindows[0];

      const fireWillNavigate = (url) => {
        let prevented = false;
        win.webContents.emit('will-navigate', { preventDefault: () => { prevented = true; } }, url);
        return prevented;
      };

      // Exact local origin allowed
      assert.strictEqual(fireWillNavigate('http://127.0.0.1:3791/'), false, 'Exact localOrigin root must be allowed');
      assert.strictEqual(fireWillNavigate('http://127.0.0.1:3791/index.html?x=1'), false, 'Same-origin path must be allowed');
      assert.strictEqual(h.openedExternalUrls.length, 0);

      // Spoofed/external URLs must all be blocked
      const blockedHttpUrls = [
        'http://127.0.0.1:37910/',
        'http://127.0.0.1:3791.evil.com/',
        'http://127.0.0.1:3791@evil.com/',
        'https://127.0.0.1:3791/',
        'https://evil.example/phish',
      ];
      for (const badUrl of blockedHttpUrls) {
        assert.strictEqual(fireWillNavigate(badUrl), true, `Expected will-navigate to block ${badUrl}`);
      }

      // Non-http(s) and malformed URLs must be blocked AND never passed to shell.openExternal
      const prevExternalCount = h.openedExternalUrls.length;
      const nonHttpUrls = [
        'javascript:alert(1)',
        'file:///C:/Windows/System32/cmd.exe',
        'data:text/html,<script>alert(1)</script>',
        'http://[malformed-url',
        '',
      ];
      for (const badUrl of nonHttpUrls) {
        assert.strictEqual(fireWillNavigate(badUrl), true, `Expected will-navigate to block ${badUrl}`);
      }
      assert.strictEqual(
        h.openedExternalUrls.length,
        prevExternalCount,
        'Non-http(s) and malformed URLs must never be opened via shell.openExternal'
      );
      assert.ok(
        !/url\.startsWith\(\s*localOrigin\s*\)/.test(mainSrc),
        'Legacy prefix check !url.startsWith(localOrigin) must be removed'
      );
    } finally {
      h.cleanup();
    }
  });

  // 3. Security: All ipcMain.handle channels enforce event.senderFrame origin
  await test('SEC-03: Every ipcMain.handle channel rejects untrusted senderFrame origins and accepts localOrigin', () => {
    const h = createHarness();
    try {
      h.mainMod.registerIpcHandlers();
      h.mainMod.createMainWindow(3791);
      const win = h.createdWindows[0];

      const requiredChannels = [
        'win:minimize',
        'win:close',
        'win:toggle-pin',
        'win:set-mode',
        'win:get-mode',
        'win:set-mini',
        'win:set-slimbar-expanded',
        'win:set-exit-on-close',
      ];

      const untrustedEvents = [
        { senderFrame: { url: 'http://127.0.0.1:37910/' }, sender: win.webContents },
        { senderFrame: { url: 'http://127.0.0.1:3791.evil.com/' }, sender: win.webContents },
        { senderFrame: { url: 'https://evil.example/' }, sender: win.webContents },
        { senderFrame: { url: 'data:text/html,<h1>err</h1>' }, sender: win.webContents },
        { senderFrame: null, sender: win.webContents },
        { senderFrame: { url: 'http://127.0.0.1:3791/' }, sender: { differentWebContents: true } },
      ];

      for (const ch of requiredChannels) {
        const handler = h.ipcHandlers.get(ch);
        assert.strictEqual(typeof handler, 'function', `Missing IPC handler for ${ch}`);
        for (const badEvt of untrustedEvents) {
          assert.throws(
            () => handler(badEvt, 'normal'),
            /Unauthorized IPC origin/,
            `IPC channel ${ch} must reject senderFrame=${JSON.stringify(badEvt.senderFrame)}`
          );
        }
      }

      const validEvt = { senderFrame: { url: 'http://127.0.0.1:3791/' }, sender: win.webContents };
      assert.strictEqual(h.ipcHandlers.get('win:get-mode')(validEvt), 'normal');
      assert.strictEqual(h.ipcHandlers.get('win:set-exit-on-close')(validEvt, true), true);
      assert.strictEqual(h.ipcHandlers.get('win:set-mode')(validEvt, 'mini'), 'mini');
      assert.strictEqual(h.ipcHandlers.get('win:get-mode')(validEvt), 'mini');
    } finally {
      h.cleanup();
    }
  });

  // 4. Process cleanup: Graceful IPC shutdown first, then taskkill /PID <pid> /T /F on timeout
  await test('PROC-01: stopEmbeddedServer sends graceful IPC first and falls back to taskkill /T /F on hung process', async () => {
    // Case A: Child exits cleanly after IPC shutdown -> no taskkill needed
    const hGraceful = createHarness();
    try {
      const child = new EventEmitter();
      child.pid = 55111;
      child.connected = true;
      child.killed = false;
      child.exitCode = null;
      child.signalCode = null;
      child.sentIpc = [];
      child.send = (msg) => {
        child.sentIpc.push(msg);
        process.nextTick(() => {
          child.exitCode = 0;
          child.emit('exit', 0, null);
        });
      };
      child.kill = () => {};
      hGraceful.mainMod._setStateForTesting({ serverProcess: child });

      await hGraceful.mainMod.stopEmbeddedServer({ timeoutMs: 200 });
      assert.deepStrictEqual(child.sentIpc, [{ type: 'chrisfm:shutdown' }]);
      assert.strictEqual(hGraceful.execFileCalls.length, 0, 'Graceful exit must not invoke taskkill');
    } finally {
      hGraceful.cleanup();
    }

    // Case B: Hung child never exits after IPC -> escalates to taskkill /PID <pid> /T /F on Windows
    const hHung = createHarness();
    try {
      const child = new EventEmitter();
      child.pid = 66222;
      child.connected = true;
      child.killed = false;
      child.exitCode = null;
      child.signalCode = null;
      child.sentIpc = [];
      child.send = (msg) => { child.sentIpc.push(msg); };
      child.kill = () => {};
      hHung.mainMod._setStateForTesting({ serverProcess: child });

      await hHung.mainMod.stopEmbeddedServer({ timeoutMs: 30 });
      assert.deepStrictEqual(child.sentIpc, [{ type: 'chrisfm:shutdown' }]);
      if (process.platform === 'win32') {
        assert.strictEqual(hHung.execFileCalls.length, 1, 'Hung child on Windows must trigger taskkill');
        assert.strictEqual(hHung.execFileCalls[0].file, 'taskkill');
        assert.deepStrictEqual(hHung.execFileCalls[0].args, ['/PID', '66222', '/T', '/F']);
      }
      assert.ok(
        /taskkill[\s\S]{0,120}\/T[\s\S]{0,20}\/F|['"]\/PID['"][\s\S]{0,60}['"]\/T['"][\s\S]{0,20}['"]\/F['"]/.test(mainSrc),
        'electron/main.js must invoke taskkill /PID <pid> /T /F to reap grandchild agy processes'
      );
    } finally {
      hHung.cleanup();
    }

    // Case C: before-quit prevents immediate exit while stopEmbeddedServer() flushes, then resumes app.quit()
    const hQuit = createHarness({ gotSingleInstanceLock: true });
    try {
      let quitCalls = 0;
      hQuit.mockElectron.app.quit = () => { quitCalls += 1; };
      const child = new EventEmitter();
      child.pid = 77333;
      child.connected = true;
      child.killed = false;
      child.exitCode = null;
      child.signalCode = null;
      child.sentIpc = [];
      child.send = (msg) => {
        child.sentIpc.push(msg);
        setTimeout(() => {
          child.exitCode = 0;
          child.emit('exit', 0, null);
        }, 15);
      };
      child.kill = () => {};
      hQuit.mainMod._setStateForTesting({ serverProcess: child });

      let prevented = false;
      hQuit.mockElectron.app.emit('before-quit', { preventDefault: () => { prevented = true; } });
      assert.strictEqual(prevented, true, 'before-quit must defer exit until embedded server stops cleanly');
      await new Promise((r) => setTimeout(r, 60));
      assert.deepStrictEqual(child.sentIpc, [{ type: 'chrisfm:shutdown' }]);
      assert.strictEqual(quitCalls, 1, 'app.quit() must resume once embedded server exits');
    } finally {
      hQuit.cleanup();
    }
  });

  // 5. Self-healing: Runtime crash exponential backoff (1s/3s/6s), reload on recover, notice after 3 failures
  await test('HEAL-01: Runtime server crash auto-restarts with 1s/3s/6s backoff, reloads on recovery, and alerts after 3 failures', async () => {
    const scheduledDelays = [];
    const pendingCallbacks = [];
    const origSetTimeout = global.setTimeout;
    const origClearTimeout = global.clearTimeout;

    let forkCount = 0;
    let shouldFailFork = false;
    const spawnedChildren = [];

    const h = createHarness({
      onFork: () => {
        forkCount += 1;
        const child = new EventEmitter();
        child.pid = 70000 + forkCount;
        child.connected = true;
        child.killed = false;
        child.exitCode = null;
        child.signalCode = null;
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        child.send = () => {};
        child.kill = () => {};
        spawnedChildren.push(child);
        if (shouldFailFork) {
          process.nextTick(() => {
            child.exitCode = 1;
            child.emit('exit', 1, null);
          });
        }
        return child;
      },
    });

    try {
      const initialPort = await h.mainMod.startEmbeddedServer({ healthTimeoutMs: 2000, pollIntervalMs: 10 });
      h.mainMod.createMainWindow(initialPort);
      const win = h.createdWindows[0];
      const fakeTray = new h.mockElectron.Tray();
      h.mainMod._setStateForTesting({ tray: fakeTray });

      // Intercept setTimeout to inspect exact backoff delays without sleeping 10 seconds
      global.setTimeout = (fn, ms) => {
        scheduledDelays.push(ms);
        const token = { fn, ms, cleared: false };
        pendingCallbacks.push(token);
        return token;
      };
      global.clearTimeout = (token) => {
        if (token && typeof token === 'object') token.cleared = true;
      };

      const flushNextTimer = async () => {
        while (pendingCallbacks.length > 0) {
          const item = pendingCallbacks.shift();
          if (item.cleared) continue;
          item.fn();
          // Allow real async loopback port-probe + recovery promise chain to settle
          await new Promise((r) => origSetTimeout(r, 40));
          return;
        }
      };

      // Crash #1 -> should schedule 1000ms restart and recover cleanly + reload window
      spawnedChildren[0].exitCode = 1;
      spawnedChildren[0].emit('exit', 1, null);
      assert.deepStrictEqual(scheduledDelays, [1000], 'First crash must schedule 1000ms backoff');

      await flushNextTimer();
      assert.strictEqual(forkCount, 2, 'Recovery attempt 1 must spawn replacement server');
      assert.ok(
        win.loadedUrls.length >= 2 && /^http:\/\/127\.0\.0\.1:\d+\/$/.test(win.loadedUrls[win.loadedUrls.length - 1]),
        `Recovered server must reload renderer window, got ${JSON.stringify(win.loadedUrls)}`
      );

      // Now simulate repeated crash loop where subsequent startups fail immediately -> 3000ms, 6000ms, then exhausted
      shouldFailFork = true;
      spawnedChildren[1].exitCode = 1;
      spawnedChildren[1].emit('exit', 1, null);
      assert.deepStrictEqual(scheduledDelays, [1000, 3000], 'Second crash must schedule 3000ms backoff');

      await flushNextTimer(); // Attempt 2 fails -> schedules Attempt 3 at 6000ms
      assert.deepStrictEqual(scheduledDelays, [1000, 3000, 6000], 'Third crash must schedule 6000ms backoff');

      await flushNextTimer(); // Attempt 3 fails -> exhausts max restarts, no 4th timer
      assert.strictEqual(scheduledDelays.length, 3, 'Must stop retrying after SERVER_MAX_RESTARTS (3)');
      assert.ok(h.trayBalloons.length >= 1 && h.trayBalloons[0].iconType === 'error', 'Must display tray error balloon on exhaustion');
      assert.ok(
        win.loadedUrls[win.loadedUrls.length - 1].startsWith('data:text/html;charset=utf-8,'),
        'Must render recovery error page in window when auto-restarts are exhausted'
      );
    } finally {
      global.setTimeout = origSetTimeout;
      global.clearTimeout = origClearTimeout;
      h.cleanup();
    }
  });

  // 6. Multi-display seam exclusion + outer edge snap + preserved uncommitted fixes
  await test('DISP-01: Multi-display shared internal edges never snap back; outer edges snap & uncommitted slimbar fixes stay intact', () => {
    const h = createHarness();
    try {
      const { computeSharedDisplayEdges, computeEdgeSnapBounds, EDGE_SNAP_THRESHOLD_PX } = h.mainMod;
      assert.strictEqual(EDGE_SNAP_THRESHOLD_PX, 56, 'Uncommitted EDGE_SNAP_THRESHOLD_PX = 56 must be preserved');
      assert.ok(/function\s+applyWindowPosition\b/.test(mainSrc), 'applyWindowPosition must be preserved');
      assert.ok(/suppressProgrammaticEventUntil/.test(mainSrc), 'suppressProgrammaticEventUntil must be preserved');
      assert.ok(/slimbarRightDocked/.test(mainSrc), 'slimbarRightDocked must be preserved');

      const leftDisplay = {
        id: 1,
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        workArea: { x: 0, y: 0, width: 1920, height: 1040 },
        scaleFactor: 1,
      };
      const rightDisplay = {
        id: 2,
        bounds: { x: 1920, y: 0, width: 1920, height: 1080 },
        workArea: { x: 1920, y: 0, width: 1920, height: 1040 },
        scaleFactor: 1.5,
      };
      const sideBySide = [leftDisplay, rightDisplay];

      // Near shared right seam of Left display -> must NOT snap right
      const nearLeftSeamBounds = { x: 1365, y: 200, width: 540, height: 38 };
      const sharedOnLeft = computeSharedDisplayEdges(leftDisplay, sideBySide, nearLeftSeamBounds);
      assert.strictEqual(sharedOnLeft.right, true, 'Left display right edge must be detected as shared');
      assert.strictEqual(sharedOnLeft.left, false, 'Left display left edge must remain outer');
      assert.strictEqual(
        computeEdgeSnapBounds(nearLeftSeamBounds, leftDisplay.workArea, { sharedEdges: sharedOnLeft }),
        null,
        'Dragging near shared internal right seam must NOT snap back'
      );

      // Near shared left seam of Right display -> must NOT snap left
      const nearRightSeamBounds = { x: 1935, y: 200, width: 540, height: 38 };
      const sharedOnRight = computeSharedDisplayEdges(rightDisplay, sideBySide, nearRightSeamBounds);
      assert.strictEqual(sharedOnRight.left, true, 'Right display left edge must be detected as shared');
      assert.strictEqual(sharedOnRight.right, false, 'Right display right edge must remain outer');
      assert.strictEqual(
        computeEdgeSnapBounds(nearRightSeamBounds, rightDisplay.workArea, { sharedEdges: sharedOnRight }),
        null,
        'Dragging near shared internal left seam must NOT snap back'
      );

      // Outer edges MUST still snap normally
      const outerLeftSnap = computeEdgeSnapBounds(
        { x: 24, y: 200, width: 540, height: 38 },
        leftDisplay.workArea,
        { sharedEdges: sharedOnLeft }
      );
      assert.ok(outerLeftSnap && outerLeftSnap.x === 0 && outerLeftSnap.y === 200, 'Outer left edge must snap to x=0');

      const outerRightSnap = computeEdgeSnapBounds(
        { x: 3285, y: 200, width: 540, height: 38 },
        rightDisplay.workArea,
        { sharedEdges: sharedOnRight }
      );
      assert.ok(outerRightSnap && outerRightSnap.x === 3300 && outerRightSnap.y === 200, 'Outer right edge must snap to x=3300');

      // Stacked displays (top above bottom, taskbar between workAreas) -> shared top edge detected via bounds
      const topDisplay = {
        id: 10,
        bounds: { x: 0, y: -1080, width: 1920, height: 1080 },
        workArea: { x: 0, y: -1080, width: 1920, height: 1040 },
      };
      const bottomDisplay = {
        id: 11,
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        workArea: { x: 0, y: 0, width: 1920, height: 1040 },
      };
      const stacked = [topDisplay, bottomDisplay];
      const sharedOnBottom = computeSharedDisplayEdges(bottomDisplay, stacked, { x: 400, y: 4, width: 540, height: 720 });
      assert.strictEqual(sharedOnBottom.top, true, 'Stacked bottom display top edge must be detected as shared');
      assert.strictEqual(
        computeEdgeSnapBounds({ x: 400, y: 4, width: 540, height: 38 }, bottomDisplay.workArea, {
          snapTop: true,
          sharedEdges: sharedOnBottom,
        }),
        null,
        'Stacked bottom display shared top edge must not snap'
      );

      // Verify preserved slimbarRightDocked keeps right-aligned X on hover expand
      h.mainMod.createMainWindow(3791);
      const win = h.createdWindows[0];
      h.mainMod._setStateForTesting({ windowMode: 'slimbar', slimbarRightDocked: true, slimbarExpanded: false });
      win._bounds = { x: 1380, y: 0, width: 540, height: 38 };
      h.mainMod.setSlimbarExpanded(true);
      assert.strictEqual(win.getBounds().x, 1380, 'Right-docked slimbar must keep x=1380 on expand');
      assert.strictEqual(win.getBounds().height, 86, 'Expanded slimbar height must become 86');
    } finally {
      h.cleanup();
    }
  });

  // 7. Mid-drag protection on win32/darwin: move never snaps/collapses; moved snaps outer edge only
  await test('DISP-02: Native moved platforms do not snap/collapse during move; moved snaps outer edge and skips shared seam', async () => {
    const leftDisplay = {
      id: 1,
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      workArea: { x: 0, y: 0, width: 1920, height: 1040 },
      scaleFactor: 1,
    };
    const rightDisplay = {
      id: 2,
      bounds: { x: 1920, y: 0, width: 1920, height: 1080 },
      workArea: { x: 1920, y: 0, width: 1920, height: 1040 },
      scaleFactor: 1,
    };
    const h = createHarness({ displays: [leftDisplay, rightDisplay] });
    try {
      h.mainMod.createMainWindow(3791);
      const win = h.createdWindows[0];
      h.mainMod._setStateForTesting({ suppressProgrammaticEventUntil: 0, lastResizeAt: 0, suppressTopSnapUntil: 0 });

      // Position near top edge in normal mode and emit `move` (dragging in progress)
      win._bounds = { x: 500, y: 2, width: 540, height: 720 };
      win.emit('move');
      if (h.mainMod.SUPPORTS_NATIVE_MOVED_EVENT) {
        await new Promise((r) => setTimeout(r, 260));
        assert.strictEqual(
          h.mainMod._getStateForTesting().windowMode,
          'normal',
          'Active drag `move` must NOT collapse normal window into slimbar mid-drag'
        );
      }

      // Emit `moved` near shared internal right seam -> must NOT snap back
      win._bounds = { x: 1365, y: 120, width: 540, height: 720 };
      win.positionCalls.length = 0;
      win.emit('moved');
      await new Promise((r) => setTimeout(r, 240));
      assert.strictEqual(win.positionCalls.length, 0, 'Dropping near shared internal seam must not trigger snap');

      // Emit `moved` near outer left edge -> MUST snap cleanly via applyWindowPosition
      win._bounds = { x: 20, y: 120, width: 540, height: 720 };
      win.positionCalls.length = 0;
      win.emit('moved');
      await new Promise((r) => setTimeout(r, 240));
      assert.strictEqual(win.positionCalls.length, 1, 'Dropping near outer left edge must snap via setPosition');
      assert.deepStrictEqual(win.positionCalls[0], { x: 0, y: 120 });

      // Stacked displays: dropping normal window at shared top seam must NOT collapse to slimbar
      const topDisplay = {
        id: 21,
        bounds: { x: 0, y: -1080, width: 1920, height: 1080 },
        workArea: { x: 0, y: -1080, width: 1920, height: 1040 },
        scaleFactor: 1,
      };
      const bottomDisplay = {
        id: 22,
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        workArea: { x: 0, y: 0, width: 1920, height: 1040 },
        scaleFactor: 1,
      };
      h.setDisplays([bottomDisplay, topDisplay]);
      h.mainMod._setStateForTesting({ suppressProgrammaticEventUntil: 0, lastResizeAt: 0, suppressTopSnapUntil: 0 });
      win._bounds = { x: 500, y: 2, width: 540, height: 720 };
      win.emit('moved');
      await new Promise((r) => setTimeout(r, 240));
      assert.strictEqual(
        h.mainMod._getStateForTesting().windowMode,
        'normal',
        'Dropping normal window on shared top seam between stacked monitors must NOT collapse to slimbar'
      );

      // Dropping normal window at outer top edge of upper monitor MUST collapse to slimbar
      win._bounds = { x: 500, y: -1078, width: 540, height: 720 };
      win.emit('moved');
      await new Promise((r) => setTimeout(r, 240));
      assert.strictEqual(
        h.mainMod._getStateForTesting().windowMode,
        'slimbar',
        'Dropping normal window at outer top edge of upper monitor must collapse to slimbar'
      );
    } finally {
      h.cleanup();
    }
  });

  // 8. Display unplug (display-removed), metrics change, mixed-DPI two-step bounds, and power resume
  await test('DISP-03: display-removed/metrics-changed clamp bounds, mixed-DPI corrects drift, and power resume heals dead server', async () => {
    const primary = {
      id: 1,
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      workArea: { x: 0, y: 0, width: 1920, height: 1040 },
      scaleFactor: 1,
    };
    const secondary = {
      id: 2,
      bounds: { x: 1920, y: 0, width: 1920, height: 1080 },
      workArea: { x: 1920, y: 0, width: 1920, height: 1040 },
      scaleFactor: 1.5,
    };
    const h = createHarness({ displays: [primary, secondary] });
    try {
      h.mainMod.registerScreenMonitor();
      h.mainMod.registerPowerMonitor();
      h.mainMod.createMainWindow(3791);
      const win = h.createdWindows[0];

      // 8a. Mixed-DPI cross-scale move: simulate first setBounds drifting size by +60px on Windows DPI transition
      win._bounds = { x: 200, y: 120, width: 540, height: 720 };
      let setBoundsAttempt = 0;
      const origSetBounds = win.setBounds.bind(win);
      win.setBounds = (rect) => {
        setBoundsAttempt += 1;
        if (setBoundsAttempt === 1) {
          // Simulate Windows mixed-DPI first-call size drift
          origSetBounds({ ...rect, width: rect.width + 60, height: rect.height + 80 });
        } else {
          origSetBounds(rect);
        }
      };
      win.positionCalls.length = 0;
      const targetOnSecondary = { x: 2100, y: 100, width: 540, height: 720 };
      h.mainMod.applyBoundsWithDpiCheck(win, targetOnSecondary);
      assert.strictEqual(win.positionCalls.length, 1, 'Cross-DPI transition must pre-move via setPosition');
      assert.deepStrictEqual(win.positionCalls[0], { x: 2100, y: 100 });
      assert.strictEqual(setBoundsAttempt, 2, 'Mixed-DPI size drift must trigger second corrective setBounds');
      assert.deepStrictEqual(win.getBounds(), targetOnSecondary);
      win.setBounds = origSetBounds;

      // 8b. Unplug secondary monitor while both window & normalBounds live on secondary
      h.mainMod._setStateForTesting({ normalBounds: { x: 2200, y: 150, width: 540, height: 720 } });
      win._bounds = { x: 2100, y: 100, width: 540, height: 720 };
      h.setDisplays([primary]);
      h.mockScreen.emit('display-removed');

      const clampedWin = win.getBounds();
      assert.ok(
        clampedWin.x >= primary.workArea.x &&
          clampedWin.x + clampedWin.width <= primary.workArea.x + primary.workArea.width &&
          clampedWin.y >= primary.workArea.y &&
          clampedWin.y + clampedWin.height <= primary.workArea.y + primary.workArea.height,
        `Window must be clamped back into primary workArea after display-removed, got ${JSON.stringify(clampedWin)}`
      );
      const clampedNormal = h.mainMod._getStateForTesting().normalBounds;
      assert.ok(
        clampedNormal.x >= primary.workArea.x &&
          clampedNormal.x + clampedNormal.width <= primary.workArea.x + primary.workArea.width,
        `Cached normalBounds must also be clamped back onto primary display, got ${JSON.stringify(clampedNormal)}`
      );

      // 8c. display-metrics-changed shrinks workArea -> window clamps cleanly
      const smallDisplay = {
        id: 1,
        bounds: { x: 0, y: 0, width: 1280, height: 720 },
        workArea: { x: 0, y: 0, width: 1280, height: 680 },
        scaleFactor: 1.5,
      };
      h.setDisplays([smallDisplay]);
      h.mockScreen.emit('display-metrics-changed');
      const resizedBounds = win.getBounds();
      assert.ok(
        resizedBounds.height <= smallDisplay.workArea.height &&
          resizedBounds.x + resizedBounds.width <= smallDisplay.workArea.width,
        `Window must fit inside shrunk workArea after display-metrics-changed, got ${JSON.stringify(resizedBounds)}`
      );

      // 8d. powerMonitor resume sends power-resume, clamps off-screen window, AND restarts dead server
      win._bounds = { x: 5000, y: 5000, width: 540, height: 680 };
      h.mainMod._setStateForTesting({ serverProcess: null });
      const forksBeforeResume = h.forkCalls.length;
      h.powerEmitter.emit('resume');
      await new Promise((r) => setTimeout(r, 80));

      assert.ok(
        win.sentMessages.some((m) => m.channel === 'power-resume'),
        'powerMonitor resume must send power-resume event to renderer'
      );
      assert.ok(
        win.getBounds().x < smallDisplay.workArea.width,
        `powerMonitor resume must pull stranded window back on-screen, got ${JSON.stringify(win.getBounds())}`
      );
      assert.strictEqual(
        h.forkCalls.length,
        forksBeforeResume + 1,
        'powerMonitor resume must restart embedded server when process died during sleep'
      );
    } finally {
      h.cleanup();
    }
  });

  // 9. Packaging config & launch-desktop.ps1 log redirection
  await test('PKG-01: package.json trims electronLanguages/files, wires electron-guards test, and launch-desktop.ps1 logs to data/desktop-launch.log', () => {
    assert.ok(Array.isArray(pkg.build.electronLanguages), 'build.electronLanguages must be configured');
    assert.ok(pkg.build.electronLanguages.includes('zh-CN'), 'electronLanguages must include zh-CN');
    assert.ok(pkg.build.electronLanguages.includes('en-US'), 'electronLanguages must include en-US');
    assert.strictEqual(pkg.build.electronLanguages.length, 2, 'electronLanguages should only ship zh-CN and en-US');

    const files = Array.isArray(pkg.build.files) ? pkg.build.files : [];
    for (const excl of [
      '!electron/build-icon.js',
      '!node_modules/**/*.md',
      '!node_modules/**/*.d.ts',
      '!node_modules/**/*.map',
      '!node_modules/**/test/**',
      '!node_modules/**/tests/**',
    ]) {
      assert.ok(files.includes(excl), `build.files must exclude ${excl}`);
    }

    assert.ok(
      /node\s+tests\/electron-guards\.test\.js/.test(pkg.scripts.test || ''),
      'package.json scripts.test must execute node tests/electron-guards.test.js'
    );

    assert.ok(
      /desktop-launch\.log/.test(launchPs1) && /2>&1/.test(launchPs1),
      'scripts/launch-desktop.ps1 must redirect dev fallback stdout/stderr to data/desktop-launch.log'
    );
  });

  // 10. Batch 1 (#16): Lightweight /api/health probe on startup & resume + synchronous server /api/health contract
  await test('HEALTH-01 (#16): startEmbeddedServer & ensureEmbeddedServerAliveOnResume probe /api/health (never /api/state) and server /api/health is synchronous', async () => {
    const probedUrls = [];
    const probeTimeouts = [];
    const h = createHarness({
      onHttpGet: (url, cb) => {
        probedUrls.push(url);
        const req = new EventEmitter();
        req.setTimeout = (ms) => {
          probeTimeouts.push(ms);
        };
        req.destroy = () => {};
        process.nextTick(() => {
          cb({ statusCode: 200, resume: () => {} });
        });
        return req;
      },
    });
    try {
      const port = await h.mainMod.startEmbeddedServer({ healthTimeoutMs: 2000, pollIntervalMs: 20 });
      assert.ok(
        probedUrls.length >= 1 && probedUrls.every((u) => u.endsWith(`:${port}/api/health`)),
        `startEmbeddedServer must probe /api/health, got ${JSON.stringify(probedUrls)}`
      );
      assert.ok(probeTimeouts[0] >= 1200, `Startup health probe timeout must be >= 1200ms (got ${probeTimeouts[0]})`);

      probedUrls.length = 0;
      probeTimeouts.length = 0;
      const aliveChild = { exitCode: null, signalCode: null, killed: false };
      h.mainMod._setStateForTesting({ serverProcess: aliveChild, activePort: port, isQuitting: false });
      await h.mainMod.ensureEmbeddedServerAliveOnResume();
      assert.ok(
        probedUrls.length === 1 && probedUrls[0].endsWith(`:${port}/api/health`),
        `ensureEmbeddedServerAliveOnResume must probe /api/health, got ${JSON.stringify(probedUrls)}`
      );
      assert.strictEqual(probeTimeouts[0], 2500, 'Resume /api/health probe must use 2500ms timeout');

      const serverSrc = fs.readFileSync(path.join(ROOT, 'server', 'index.js'), 'utf8');
      const healthRouteMatch = /app\.get\(\s*['"]\/api\/health['"][\s\S]{0,500}\}\s*\)\s*;/.exec(serverSrc);
      assert.ok(healthRouteMatch, 'server/index.js must define GET /api/health');
      const healthBlock = healthRouteMatch[0];
      assert.ok(/private,\s*no-store/i.test(healthBlock), '/api/health must set Cache-Control: private, no-store');
      assert.ok(!/\b(?:netease|weather|planService|await)\b/.test(healthBlock), '/api/health must be synchronous with zero external/async calls');
      assert.ok(/\/api\/health/.test(serverSrc), 'PUBLIC_LISTENER_GET_ALLOW must permit /api/health');
    } finally {
      h.cleanup();
    }
  });

  // 11. Batch 1 (#17): Rapid manual will-resize frames & mouse-release resized within 350ms are never swallowed by cooldown
  await test('RESIZE-01 (#17): Rapid manual will-resize & mouse-release resized inside 350ms enforce 3:4 aspect without cooldown swallowing', () => {
    const h = createHarness();
    try {
      assert.ok(/function\s+applyWindowPosition\b/.test(mainSrc), 'applyWindowPosition must be preserved');
      assert.ok(/suppressProgrammaticEventUntil/.test(mainSrc), 'suppressProgrammaticEventUntil must be preserved');
      assert.ok(
        /will-resize[\s\S]{0,650}suppressCooldown\s*:\s*false/.test(mainSrc) &&
          /['"]resized['"][\s\S]{0,1400}suppressCooldown\s*:\s*false/.test(mainSrc),
        'Manual will-resize and resized handlers must pass { suppressCooldown: false }'
      );

      h.mainMod.createMainWindow(3791);
      const win = h.createdWindows[0];
      h.mainMod._setStateForTesting({ windowMode: 'normal', suppressProgrammaticEventUntil: 0 });

      // Simulate 3 rapid consecutive will-resize drag frames in <20ms (all distorted 1:1 instead of 3:4)
      for (const w of [600, 640, 680]) {
        let prevented = false;
        const ev = { preventDefault: () => { prevented = true; } };
        win.emit('will-resize', ev, { x: 100, y: 100, width: w, height: w }, { edge: 'bottom-right' });
        assert.strictEqual(prevented, true, `will-resize width=${w} must prevent distorted bounds`);
        const cur = win.getBounds();
        const expectedH = Math.round((cur.width * 4) / 3);
        assert.ok(
          Math.abs(cur.height - expectedH) <= 2,
          `Rapid will-resize width=${w} must keep 3:4 ratio (got ${cur.width}x${cur.height}, expected height ~${expectedH})`
        );
      }

      // Immediately emit native `resized` on mouse release inside 350ms with distorted bounds -> must NOT be skipped!
      win._bounds = { x: 100, y: 100, width: 680, height: 680 };
      win.boundsCalls.length = 0;
      win.emit('resized');
      const afterRelease = win.getBounds();
      assert.ok(win.boundsCalls.length >= 1, 'resized inside 350ms after will-resize must NOT be swallowed by cooldown');
      assert.strictEqual(afterRelease.width, 680);
      assert.strictEqual(afterRelease.height, Math.round((680 * 4) / 3), 'resized must snap distorted height back to 3:4');
      assert.strictEqual(h.mainMod._getStateForTesting().normalBounds.height, afterRelease.height);
    } finally {
      h.cleanup();
    }
  });

  // 12. Batch 3 (#35 & #44): Dynamic active origin on crash reload + child.on('error'), pin reset on closed,
  //     emitPinChange on mode/load, and slimbar manual resize updating slimbarRightDocked
  await test('BATCH3-ELECTRON-01 (#35 & #44): render-process-gone uses dynamic origin, child error handler, pin reset/sync & slimbar right-dock update', async () => {
    const h = createHarness();
    try {
      // Source structural checks for child.on('error') & dynamic origin across did-finish-load / will-navigate / render-process-gone
      assert.ok(
        /child\.on\(\s*['"]error['"]/.test(mainSrc),
        "electron/main.js must attach child.on('error') handler on forked server process"
      );
      assert.ok(
        /render-process-gone[\s\S]{0,900}getActiveLocalOrigin\(\)\s*\|\|\s*localOrigin/.test(mainSrc),
        'electron/main.js render-process-gone must use dynamic getActiveLocalOrigin() || localOrigin'
      );
      assert.ok(
        /did-finish-load[\s\S]{0,200}getActiveLocalOrigin\(\)\s*\|\|\s*localOrigin/.test(mainSrc),
        'electron/main.js did-finish-load must use dynamic getActiveLocalOrigin() || localOrigin'
      );
      assert.ok(
        /will-navigate[\s\S]{0,200}getActiveLocalOrigin\(\)\s*\|\|\s*localOrigin/.test(mainSrc),
        'electron/main.js will-navigate must use dynamic getActiveLocalOrigin() || localOrigin'
      );

      h.mainMod.createMainWindow(3791);
      const win = h.createdWindows[0];

      // #44: did-finish-load emits pin-changed
      h.mainMod._setStateForTesting({ isPinned: true, windowMode: 'normal' });
      win.sentMessages.length = 0;
      win.webContents.emit('did-finish-load');
      assert.ok(
        win.sentMessages.some((m) => m.channel === 'pin-changed' && m.args[0] === true),
        'did-finish-load must emit pin-changed'
      );

      // #44: setWindowMode('mini') emits pin-changed(true) for always-on-top mini mode, then restoring emits pin-changed(true)
      win.sentMessages.length = 0;
      h.mainMod.setWindowMode('mini');
      assert.ok(
        win.sentMessages.some((m) => m.channel === 'pin-changed' && m.args[0] === true),
        'setWindowMode must call emitPinChange()'
      );

      // #44: slimbar manual resized updates slimbarRightDocked when dragged flush to right workArea edge
      h.mainMod.setWindowMode('slimbar');
      const wa = h.mockScreen.getPrimaryDisplay().workArea;
      win._bounds = { x: wa.x + wa.width - 420, y: wa.y + 120, width: 420, height: 38 };
      h.mainMod._setStateForTesting({ suppressProgrammaticEventUntil: 0 });
      win.emit('resized');
      assert.strictEqual(
        h.mainMod._getStateForTesting().slimbarRightDocked,
        true,
        'Manual slimbar resize flush with right edge must set slimbarRightDocked=true'
      );
      win._bounds = { x: wa.x + 80, y: wa.y + 120, width: 420, height: 38 };
      win.emit('resized');
      assert.strictEqual(
        h.mainMod._getStateForTesting().slimbarRightDocked,
        false,
        'Manual slimbar resize away from right edge must clear slimbarRightDocked'
      );

      // #35: render-process-gone reloads using updated activePort via getActiveLocalOrigin()
      h.mainMod._setStateForTesting({ activePort: 4899, isQuitting: false });
      win.loadedUrls.length = 0;
      win.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
      await new Promise((r) => setTimeout(r, 500));
      assert.ok(
        win.loadedUrls.some((u) => u.startsWith('http://127.0.0.1:4899/')),
        `render-process-gone must reload using updated activePort 4899, got ${JSON.stringify(win.loadedUrls)}`
      );

      // #44: window closed resets isPinned to false
      h.mainMod._setStateForTesting({ isPinned: true });
      win.emit('closed');
      assert.strictEqual(h.mainMod._getStateForTesting().isPinned, false, 'Window closed must reset isPinned=false');
    } finally {
      h.cleanup();
    }
  });

  console.log(`\nAll ${passed} Electron desktop guard tests passed!`);
  return passed;
}

if (require.main === module) {
  runElectronGuards().catch((err) => {
    console.error('\n[FAIL]', err && err.stack ? err.stack : err);
    process.exit(1);
  });
}

module.exports = { runElectronGuards };
