const { app, BrowserWindow, Tray, Menu, ipcMain, globalShortcut, nativeImage, shell, dialog, screen } = require('electron');
const { fork } = require('child_process');
const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');

let dotenv = null;
try {
  dotenv = require('dotenv');
} catch {
  dotenv = null;
}

const APP_ROOT = path.resolve(__dirname, '..');
const SERVER_ENTRY = path.join(APP_ROOT, 'server', 'index.js');
const ICON_PNG_PATH = path.join(__dirname, 'icon.png');
const START_PORT = 3791;
const FORBIDDEN_PORTS = new Set([3789, 3790]);

const NORMAL_DEFAULT_WIDTH = 540;
const NORMAL_DEFAULT_HEIGHT = 720;
const NORMAL_MIN_WIDTH = 400;
const NORMAL_MIN_HEIGHT = 580;
const MINI_WIDTH = 360;
const MINI_HEIGHT = 132;
const MINI_MIN_WIDTH = 320;
const MINI_MIN_HEIGHT = 110;
const MINI_EDGE_MARGIN = 20;

let mainWindow = null;
let tray = null;
let serverProcess = null;
let activePort = null;
let isPinned = false;
let isMiniMode = false;
let normalBounds = null;
let preMiniPin = false;
let isQuitting = false;
let exitOnClose = false;
let closeToTrayTipShown = false;

const THEME_BG_COLORS = {
  dark: '#101010',
  light: '#f6f5f0',
};

// Allow global media keys, tray controls, and DJ voice transitions without gesture blocks
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// --- Single-Instance Lock ---
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

app.on('second-instance', () => {
  showMainWindow();
});

// --- Paths & Environment Resolution ---
function isExistingDir(dirPath) {
  try {
    return fs.existsSync(dirPath) && fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function resolveDataDir() {
  if (process.env.CHRISFM_DATA_DIR) {
    const customDir = path.resolve(process.env.CHRISFM_DATA_DIR);
    fs.mkdirSync(customDir, { recursive: true });
    return customDir;
  }

  if (!app.isPackaged) {
    const devDataDir = path.join(APP_ROOT, 'data');
    fs.mkdirSync(devDataDir, { recursive: true });
    return devDataDir;
  }

  const exeDir = path.dirname(app.getPath('exe'));
  const candidates = [
    path.join(exeDir, 'data'),
    path.resolve(exeDir, '..', '..', 'data'),
  ];

  for (const candidate of candidates) {
    if (isExistingDir(candidate)) {
      return candidate;
    }
  }

  const fallbackDir = path.join(app.getPath('userData'), 'data');
  fs.mkdirSync(fallbackDir, { recursive: true });
  return fallbackDir;
}

function readSavedSettings() {
  try {
    const settingsPath = path.join(resolveDataDir(), 'settings.json');
    if (!fs.existsSync(settingsPath)) return {};
    return JSON.parse(fs.readFileSync(settingsPath, 'utf8')) || {};
  } catch {
    return {};
  }
}

function syncDesktopPrefsFromDisk() {
  const saved = readSavedSettings();
  exitOnClose = Boolean(saved.exitOnClose);
  closeToTrayTipShown = Boolean(saved.closeToTrayTipShown);
  return saved;
}

function persistSettingsPatch(patch) {
  const body = JSON.stringify(patch || {});
  if (activePort) {
    try {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: activePort,
          path: '/api/settings',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body),
          },
          timeout: 1500,
        },
        (res) => res.resume()
      );
      req.on('error', () => {});
      req.write(body);
      req.end();
      return;
    } catch {
      // Fallback to disk write below
    }
  }
  try {
    const settingsPath = path.join(resolveDataDir(), 'settings.json');
    const cur = readSavedSettings();
    fs.writeFileSync(settingsPath, JSON.stringify({ ...cur, ...(patch || {}) }, null, 2), 'utf8');
  } catch {
    // Ignore persistence errors during shutdown
  }
}

function hideToTrayWithTip() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.hide();
  if (!closeToTrayTipShown) {
    closeToTrayTipShown = true;
    persistSettingsPatch({ closeToTrayTipShown: true });
    if (tray && typeof tray.displayBalloon === 'function') {
      try {
        tray.displayBalloon({
          iconType: 'info',
          title: 'ChrisFM',
          content: 'ChrisFM 仍在后台播放 · 右键托盘可退出',
        });
      } catch {
        // Ignore platform balloon errors
      }
    }
  }
}

function handleWindowCloseRequest() {
  if (exitOnClose) {
    quitApp();
  } else {
    hideToTrayWithTip();
  }
}

function resolveEnvPaths() {
  const candidates = [];
  if (!app.isPackaged) {
    candidates.push(
      path.join(APP_ROOT, '.env'),
      path.join(app.getPath('userData'), '.env')
    );
  } else {
    const exeDir = path.dirname(app.getPath('exe'));
    candidates.push(
      path.join(exeDir, '.env'),
      path.resolve(exeDir, '..', '..', '.env'),
      path.join(process.cwd(), '.env'),
      path.join(app.getPath('userData'), '.env')
    );
  }

  const seen = new Set();
  const unique = [];
  for (const candidate of candidates) {
    const normalized = path.resolve(candidate);
    if (!seen.has(normalized)) {
      seen.add(normalized);
      unique.push(normalized);
    }
  }
  return unique;
}

function resolveEnvPath() {
  for (const envPath of resolveEnvPaths()) {
    try {
      if (fs.existsSync(envPath) && fs.statSync(envPath).isFile()) {
        return envPath;
      }
    } catch {
      // Ignore inaccessible candidate
    }
  }
  return null;
}

function parseEnvContent(rawText) {
  const cleaned = String(rawText || '').replace(/^\uFEFF/, '');
  if (dotenv) {
    return dotenv.parse(cleaned);
  }
  const parsed = {};
  for (const line of cleaned.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (key) parsed[key] = val;
  }
  return parsed;
}

function loadOptionalEnv() {
  const extraEnv = {};
  const loadedFrom = [];

  for (const envPath of resolveEnvPaths()) {
    try {
      if (!fs.existsSync(envPath) || !fs.statSync(envPath).isFile()) continue;
      const parsed = parseEnvContent(fs.readFileSync(envPath, 'utf8'));
      let addedCount = 0;
      for (const [k, v] of Object.entries(parsed)) {
        const hasProcessVal = process.env[k] !== undefined && String(process.env[k]).trim() !== '';
        const hasExtraVal = extraEnv[k] !== undefined && String(extraEnv[k]).trim() !== '';
        if (!hasProcessVal && !hasExtraVal && String(v).trim() !== '') {
          extraEnv[k] = v;
          addedCount += 1;
        }
      }
      loadedFrom.push(`${envPath} (+${addedCount})`);
    } catch (err) {
      console.warn(`[ChrisFM-Desktop] Failed to read ${envPath}:`, err.message);
    }
  }

  if (loadedFrom.length > 0) {
    const hasCaiyun = Boolean(
      (process.env.CAIYUN_API_KEY && process.env.CAIYUN_API_KEY.trim()) ||
      (extraEnv.CAIYUN_API_KEY && extraEnv.CAIYUN_API_KEY.trim())
    );
    console.log(
      `[ChrisFM-Desktop] Env resolved from ${loadedFrom.join(', ')} (CAIYUN_API_KEY=${hasCaiyun ? 'present' : 'missing'})`
    );
  }

  return extraEnv;
}

// --- Port Probing & Embedded Express Server ---
function checkPortFree(port) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.unref();
    probe.once('error', () => resolve(false));
    probe.once('listening', () => {
      probe.close(() => resolve(true));
    });
    probe.listen(port, '127.0.0.1');
  });
}

async function findFreePort(startPort = START_PORT, maxAttempts = 50) {
  for (let offset = 0; offset < maxAttempts; offset++) {
    const candidate = startPort + offset;
    if (FORBIDDEN_PORTS.has(candidate)) continue;
    // Also probe default dual-stack bind so Express app.listen(port) never collides
    const freeLocal = await checkPortFree(candidate);
    if (!freeLocal) continue;
    const freeAny = await new Promise((resolve) => {
      const probe = net.createServer();
      probe.unref();
      probe.once('error', () => resolve(false));
      probe.once('listening', () => {
        probe.close(() => resolve(true));
      });
      probe.listen(candidate);
    });
    if (freeAny) return candidate;
  }
  throw new Error(`No available local port found starting from ${startPort}`);
}

function httpGetStatus(url, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => {
      res.resume();
      resolve(res.statusCode || 0);
    });
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      resolve(0);
    });
    req.on('error', () => resolve(0));
  });
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function startEmbeddedServer() {
  const port = await findFreePort(START_PORT);
  const dataDir = resolveDataDir();
  const envPath = resolveEnvPath();
  const extraEnv = loadOptionalEnv();

  const childEnv = {
    ...process.env,
  };
  for (const [k, v] of Object.entries(extraEnv)) {
    if (childEnv[k] === undefined || String(childEnv[k]).trim() === '') {
      childEnv[k] = v;
    }
  }
  childEnv.ELECTRON_RUN_AS_NODE = '1';
  childEnv.PORT = String(port);
  childEnv.CHRISFM_DATA_DIR = dataDir;
  if (envPath && !childEnv.CHRISFM_ENV_PATH) {
    childEnv.CHRISFM_ENV_PATH = envPath;
  }

  let earlyExitError = null;
  const recentStderr = [];

  const child = fork(SERVER_ENTRY, [], {
    cwd: APP_ROOT,
    env: childEnv,
    execPath: process.execPath,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
  });

  serverProcess = child;
  activePort = port;

  if (child.stdout) {
    child.stdout.on('data', (chunk) => {
      const text = chunk.toString('utf8').trim();
      if (text) console.log(`[ChrisFM-Server] ${text}`);
    });
  }
  if (child.stderr) {
    child.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8').trim();
      if (text) {
        recentStderr.push(text);
        if (recentStderr.length > 12) recentStderr.shift();
        console.error(`[ChrisFM-Server] ${text}`);
      }
    });
  }

  child.on('exit', (code, signal) => {
    if (serverProcess === child) {
      serverProcess = null;
    }
    if (!isQuitting) {
      earlyExitError = new Error(
        `Embedded server exited unexpectedly (code=${code}, signal=${signal})${
          recentStderr.length ? `: ${recentStderr.join(' | ')}` : ''
        }`
      );
      console.error('[ChrisFM-Desktop]', earlyExitError.message);
    }
  });

  const healthUrl = `http://127.0.0.1:${port}/api/state`;
  const deadline = Date.now() + 10000;

  while (Date.now() < deadline) {
    if (earlyExitError) {
      throw earlyExitError;
    }
    const status = await httpGetStatus(healthUrl, 1200);
    if (status >= 200 && status < 300) {
      console.log(`[ChrisFM-Desktop] Embedded server ready at http://127.0.0.1:${port}/ (dataDir=${dataDir})`);
      return port;
    }
    await delay(180);
  }

  stopEmbeddedServer();
  throw new Error(
    `Timed out waiting for embedded server on port ${port}${
      recentStderr.length ? `: ${recentStderr.join(' | ')}` : ''
    }`
  );
}

function stopEmbeddedServer() {
  const child = serverProcess;
  serverProcess = null;
  if (!child || child.killed) return;
  try {
    child.kill('SIGTERM');
  } catch {
    try {
      child.kill();
    } catch {
      // Ignore already exited child
    }
  }
}

// --- Window, Tray & Media Keys ---
function sendMediaKey(key) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('media-key', key);
  }
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
}

function toggleWindowVisibility() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isVisible() && !mainWindow.isMinimized()) {
    mainWindow.hide();
  } else {
    showMainWindow();
  }
}

function clamp(value, min, max) {
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
}

function computeMiniBounds(baseBounds) {
  const hasBase =
    baseBounds &&
    Number.isFinite(baseBounds.x) &&
    Number.isFinite(baseBounds.y) &&
    Number.isFinite(baseBounds.width) &&
    Number.isFinite(baseBounds.height);

  const display = hasBase
    ? screen.getDisplayMatching(baseBounds)
    : screen.getPrimaryDisplay();
  const workArea = display.workArea;

  const width = Math.min(MINI_WIDTH, workArea.width);
  const height = Math.min(MINI_HEIGHT, workArea.height);

  const minX = workArea.x + MINI_EDGE_MARGIN;
  const maxX = workArea.x + workArea.width - width - MINI_EDGE_MARGIN;
  const minY = workArea.y + MINI_EDGE_MARGIN;
  const maxY = workArea.y + workArea.height - height - MINI_EDGE_MARGIN;

  let x;
  let y;

  if (hasBase) {
    const preferredX = baseBounds.x + baseBounds.width - width;
    const preferredY = baseBounds.y;
    x = maxX >= minX
      ? clamp(preferredX, minX, maxX)
      : clamp(preferredX, workArea.x, workArea.x + Math.max(0, workArea.width - width));
    y = maxY >= minY
      ? clamp(preferredY, minY, maxY)
      : clamp(preferredY, workArea.y, workArea.y + Math.max(0, workArea.height - height));
  } else {
    x = maxX >= minX ? maxX : workArea.x + Math.max(0, workArea.width - width);
    y = maxY >= minY ? minY : workArea.y;
  }

  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
  };
}

function computeRestoredNormalBounds(savedBounds) {
  const hasSaved =
    savedBounds &&
    Number.isFinite(savedBounds.x) &&
    Number.isFinite(savedBounds.y) &&
    Number.isFinite(savedBounds.width) &&
    Number.isFinite(savedBounds.height) &&
    savedBounds.width >= NORMAL_MIN_WIDTH &&
    savedBounds.height >= NORMAL_MIN_HEIGHT;

  const display = hasSaved
    ? screen.getDisplayMatching(savedBounds)
    : screen.getPrimaryDisplay();
  const workArea = display.workArea;

  if (hasSaved) {
    const width = Math.min(Math.max(Math.round(savedBounds.width), NORMAL_MIN_WIDTH), workArea.width);
    const height = Math.min(Math.max(Math.round(savedBounds.height), NORMAL_MIN_HEIGHT), workArea.height);
    const x = clamp(Math.round(savedBounds.x), workArea.x, workArea.x + Math.max(0, workArea.width - width));
    const y = clamp(Math.round(savedBounds.y), workArea.y, workArea.y + Math.max(0, workArea.height - height));
    return { x, y, width, height };
  }

  const width = Math.min(NORMAL_DEFAULT_WIDTH, workArea.width);
  const height = Math.min(NORMAL_DEFAULT_HEIGHT, workArea.height);
  const x = Math.round(workArea.x + Math.max(0, (workArea.width - width) / 2));
  const y = Math.round(workArea.y + Math.max(0, (workArea.height - height) / 2));
  return { x, y, width, height };
}

function setAlwaysOnTop(nextState) {
  const pinned = Boolean(nextState);
  if (!isMiniMode) {
    isPinned = pinned;
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setAlwaysOnTop(pinned, 'floating');
  }
  rebuildTrayMenu();
  return pinned;
}

function toggleAlwaysOnTop() {
  const currentPinned = isMiniMode && mainWindow && !mainWindow.isDestroyed()
    ? mainWindow.isAlwaysOnTop()
    : isPinned;
  return setAlwaysOnTop(!currentPinned);
}

function setMiniMode(enabled) {
  const nextMini = Boolean(enabled);
  if (!mainWindow || mainWindow.isDestroyed()) {
    isMiniMode = nextMini;
    rebuildTrayMenu();
    return isMiniMode;
  }

  if (nextMini === isMiniMode) {
    rebuildTrayMenu();
    mainWindow.webContents.send('mini-mode-changed', isMiniMode);
    return isMiniMode;
  }

  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  if (mainWindow.isMaximized()) {
    mainWindow.unmaximize();
  }

  if (nextMini) {
    const currentBounds = mainWindow.getBounds();
    if (
      currentBounds &&
      currentBounds.width >= NORMAL_MIN_WIDTH &&
      currentBounds.height >= NORMAL_MIN_HEIGHT
    ) {
      normalBounds = { ...currentBounds };
    }
    preMiniPin = isPinned;
    isMiniMode = true;

    const miniBounds = computeMiniBounds(normalBounds || currentBounds);
    mainWindow.setMinimumSize(MINI_MIN_WIDTH, MINI_MIN_HEIGHT);
    mainWindow.setBounds(miniBounds, true);
    mainWindow.setAlwaysOnTop(true, 'floating');
    if (!mainWindow.isVisible()) {
      mainWindow.show();
    }
  } else {
    isMiniMode = false;
    isPinned = preMiniPin;

    const restoredBounds = computeRestoredNormalBounds(normalBounds);
    mainWindow.setMinimumSize(NORMAL_MIN_WIDTH, NORMAL_MIN_HEIGHT);
    mainWindow.setBounds(restoredBounds, true);
    mainWindow.setAlwaysOnTop(isPinned, 'floating');
    if (!mainWindow.isVisible()) {
      mainWindow.show();
    }
  }

  rebuildTrayMenu();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('mini-mode-changed', isMiniMode);
  }
  return isMiniMode;
}

function quitApp() {
  isQuitting = true;
  stopEmbeddedServer();
  app.quit();
}

function rebuildTrayMenu() {
  if (!tray) return;
  const effectivePinned = isMiniMode
    ? (mainWindow && !mainWindow.isDestroyed() ? mainWindow.isAlwaysOnTop() : true)
    : isPinned;

  const menu = Menu.buildFromTemplate([
    {
      label: '显示 / 隐藏 ChrisFM',
      click: () => toggleWindowVisibility(),
    },
    {
      label: '悬浮迷你小窗 (Mini Mode)',
      type: 'checkbox',
      checked: isMiniMode,
      click: (menuItem) => setMiniMode(menuItem.checked),
    },
    {
      label: '窗口置顶 (Always on Top)',
      type: 'checkbox',
      checked: effectivePinned,
      click: (menuItem) => setAlwaysOnTop(menuItem.checked),
    },
    { type: 'separator' },
    {
      label: '播放 / 暂停',
      click: () => sendMediaKey('playpause'),
    },
    {
      label: '下一首',
      click: () => sendMediaKey('next'),
    },
    {
      label: '上一首',
      click: () => sendMediaKey('prev'),
    },
    { type: 'separator' },
    {
      label: '完全退出 ChrisFM',
      click: () => quitApp(),
    },
  ]);
  tray.setContextMenu(menu);
}

function createTray() {
  const trayIcon = nativeImage
    .createFromPath(ICON_PNG_PATH)
    .resize({ width: 16, height: 16 });

  tray = new Tray(trayIcon);
  tray.setToolTip('ChrisFM · 私人 AI 电台');
  tray.on('click', () => toggleWindowVisibility());
  rebuildTrayMenu();
}

function registerMediaShortcuts() {
  const bindings = [
    ['MediaPlayPause', 'playpause'],
    ['MediaNextTrack', 'next'],
    ['MediaPreviousTrack', 'prev'],
  ];

  for (const [accelerator, key] of bindings) {
    try {
      const ok = globalShortcut.register(accelerator, () => sendMediaKey(key));
      if (!ok) {
        console.warn(`[ChrisFM-Desktop] Global shortcut not acquired (likely in use): ${accelerator}`);
      }
    } catch (err) {
      console.warn(`[ChrisFM-Desktop] Failed to register ${accelerator}:`, err.message);
    }
  }
}

function createMainWindow(port) {
  const localOrigin = `http://127.0.0.1:${port}`;
  const savedSettings = syncDesktopPrefsFromDisk();
  const initialTheme = savedSettings.theme === 'light' ? 'light' : 'dark';
  const initialBg = THEME_BG_COLORS[initialTheme] || THEME_BG_COLORS.dark;

  mainWindow = new BrowserWindow({
    width: NORMAL_DEFAULT_WIDTH,
    height: NORMAL_DEFAULT_HEIGHT,
    minWidth: NORMAL_MIN_WIDTH,
    minHeight: NORMAL_MIN_HEIGHT,
    frame: false,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: initialBg,
    icon: ICON_PNG_PATH,
    title: 'ChrisFM',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  mainWindow.setMenu(null);

  mainWindow.once('ready-to-show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
    }
  });

  mainWindow.webContents.on('did-finish-load', () => {
    console.log(`[ChrisFM-Desktop] Window loaded: ${localOrigin}/`);
    if (isMiniMode && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('mini-mode-changed', true);
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(localOrigin)) {
      event.preventDefault();
      if (/^https?:\/\//i.test(url)) {
        shell.openExternal(url);
      }
    }
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      if (exitOnClose) {
        quitApp();
        return;
      }
      event.preventDefault();
      hideToTrayWithTip();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
    isMiniMode = false;
    normalBounds = null;
    preMiniPin = false;
  });

  mainWindow.loadURL(`${localOrigin}/`);
}

function registerIpcHandlers() {
  ipcMain.handle('win:minimize', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.minimize();
    }
  });

  ipcMain.handle('win:close', () => {
    handleWindowCloseRequest();
  });

  ipcMain.handle('win:toggle-pin', () => toggleAlwaysOnTop());

  ipcMain.handle('win:set-mini', (_e, enabled) => setMiniMode(Boolean(enabled)));

  ipcMain.handle('win:set-exit-on-close', (_e, enabled) => {
    exitOnClose = Boolean(enabled);
    return exitOnClose;
  });

  ipcMain.handle('win:set-theme', (_e, theme) => {
    const bg = theme === 'light' ? THEME_BG_COLORS.light : THEME_BG_COLORS.dark;
    if (mainWindow && !mainWindow.isDestroyed() && typeof mainWindow.setBackgroundColor === 'function') {
      mainWindow.setBackgroundColor(bg);
    }
    return bg;
  });
}

// --- Application Lifecycle ---
if (gotSingleInstanceLock) {
  app.whenReady().then(async () => {
    registerIpcHandlers();
    createTray();
    registerMediaShortcuts();

    try {
      const port = await startEmbeddedServer();
      createMainWindow(port);
    } catch (err) {
      console.error('[ChrisFM-Desktop] Startup failed:', err);
      dialog.showErrorBox(
        'ChrisFM 启动失败',
        `无法启动本地电台服务：\n${err.message}`
      );
      quitApp();
    }
  });

  app.on('activate', () => {
    showMainWindow();
  });

  app.on('window-all-closed', (event) => {
    if (!isQuitting) {
      event.preventDefault();
    }
  });

  app.on('before-quit', () => {
    isQuitting = true;
    stopEmbeddedServer();
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    stopEmbeddedServer();
  });

  process.on('exit', () => {
    stopEmbeddedServer();
  });

  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => {
      quitApp();
    });
  }
}
