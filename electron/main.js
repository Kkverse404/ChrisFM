const { app, BrowserWindow, Tray, Menu, ipcMain, globalShortcut, nativeImage, shell, dialog, screen, powerMonitor } = require('electron');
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

const VALID_WINDOW_MODES = new Set(['normal', 'mini', 'slimbar']);

const NORMAL_DEFAULT_WIDTH = 540;
const NORMAL_DEFAULT_HEIGHT = 720;
const NORMAL_MIN_WIDTH = 440;
const NORMAL_MAX_WIDTH = 680;
const NORMAL_MIN_HEIGHT = Math.round((NORMAL_MIN_WIDTH * 4) / 3);
const NORMAL_MAX_HEIGHT = Math.round((NORMAL_MAX_WIDTH * 4) / 3);

const MINI_WIDTH = 540;
const MINI_HEIGHT = 300;
const MINI_MIN_WIDTH = 440;
const MINI_MAX_WIDTH = 680;
const MINI_EDGE_MARGIN = 20;

const SLIMBAR_DEFAULT_WIDTH = 540;
const SLIMBAR_MIN_WIDTH = 420;
const SLIMBAR_MAX_WIDTH = 860;
const SLIMBAR_HEIGHT = 38;
const SLIMBAR_EXPANDED_HEIGHT = 86;

const TOP_SNAP_THRESHOLD_PX = 8;
const TOP_SNAP_DEBOUNCE_MS = 180;
const EDGE_SNAP_THRESHOLD_PX = 28;
const EDGE_SNAP_DEBOUNCE_MS = 120;
const RESTORE_SNAP_OFFSET_PX = 40;
const RESTORE_SNAP_COOLDOWN_MS = 900;
const RESIZE_MOVE_GUARD_MS = 400;

let mainWindow = null;
let tray = null;
let serverProcess = null;
let activePort = null;
let isPinned = false;
let windowMode = 'normal';
let isMiniMode = false;
let normalBounds = null;
let slimbarWidth = SLIMBAR_DEFAULT_WIDTH;
let slimbarExpanded = false;
let slimbarBottomDocked = false;
let preFloatPin = false;
let isApplyingBounds = false;
let topSnapTimer = null;
let suppressTopSnapUntil = 0;
let lastResizeAt = 0;
let isQuitting = false;
let exitOnClose = false;
let closeToTrayTipShown = false;

const OBSIDIAN_BG_COLOR = '#0e0e0e';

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

function normalizeWindowMode(mode) {
  const normalized = typeof mode === 'string' ? mode.trim().toLowerCase() : '';
  if (!VALID_WINDOW_MODES.has(normalized)) {
    throw new Error(`Invalid window mode: ${String(mode)}. Expected 'normal', 'mini', or 'slimbar'.`);
  }
  return normalized;
}

function isValidBounds(bounds) {
  return Boolean(
    bounds &&
    Number.isFinite(bounds.x) &&
    Number.isFinite(bounds.y) &&
    Number.isFinite(bounds.width) &&
    Number.isFinite(bounds.height) &&
    bounds.width > 0 &&
    bounds.height > 0
  );
}

function boundsEqual(a, b) {
  return (
    Math.round(a.x) === Math.round(b.x) &&
    Math.round(a.y) === Math.round(b.y) &&
    Math.round(a.width) === Math.round(b.width) &&
    Math.round(a.height) === Math.round(b.height)
  );
}

function getDisplayWorkArea(bounds) {
  const display = isValidBounds(bounds)
    ? screen.getDisplayMatching(bounds)
    : screen.getPrimaryDisplay();
  return display.workArea;
}

function clampNormalSizeToWorkArea(desiredWidth, workArea) {
  const maxWidthByWorkArea = Math.max(
    1,
    Math.min(NORMAL_MAX_WIDTH, workArea.width, Math.floor((workArea.height * 3) / 4))
  );
  const minWidthByWorkArea = Math.min(NORMAL_MIN_WIDTH, maxWidthByWorkArea);
  let width = clamp(Math.round(desiredWidth), minWidthByWorkArea, maxWidthByWorkArea);
  let height = Math.round((width * 4) / 3);
  if (height > workArea.height) {
    height = Math.max(1, workArea.height);
    width = Math.max(1, Math.min(workArea.width, Math.round((height * 3) / 4)));
  }
  return { width, height };
}

function captureSafeNormalBounds(bounds, { forceOffsetBelowSnap = false } = {}) {
  const workArea = getDisplayWorkArea(bounds);
  const size = clampNormalSizeToWorkArea(bounds.width, workArea);
  const maxX = workArea.x + Math.max(0, workArea.width - size.width);
  const maxY = workArea.y + Math.max(0, workArea.height - size.height);
  const x = clamp(Math.round(bounds.x), workArea.x, maxX);
  let y = clamp(Math.round(bounds.y), workArea.y, maxY);
  const safeSnapY = Math.min(workArea.y + RESTORE_SNAP_OFFSET_PX, maxY);
  if (y <= workArea.y + TOP_SNAP_THRESHOLD_PX || (forceOffsetBelowSnap && y < safeSnapY)) {
    y = safeSnapY;
  }
  return {
    x,
    y: Math.max(workArea.y, y),
    width: size.width,
    height: size.height,
  };
}

function computeMiniBounds(baseBounds) {
  const hasBase = isValidBounds(baseBounds);
  const workArea = getDisplayWorkArea(hasBase ? baseBounds : null);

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

function getTargetSlimbarHeight(workArea) {
  const desired = slimbarExpanded ? SLIMBAR_EXPANDED_HEIGHT : SLIMBAR_HEIGHT;
  return Math.min(desired, workArea.height);
}

function computeSlimbarBounds(baseBounds) {
  const workArea = getDisplayWorkArea(baseBounds);
  const maxWidth = Math.max(1, Math.min(SLIMBAR_MAX_WIDTH, workArea.width));
  const minWidth = Math.min(SLIMBAR_MIN_WIDTH, maxWidth);
  const width = clamp(Math.round(slimbarWidth), minWidth, maxWidth);
  const height = getTargetSlimbarHeight(workArea);
  const x = Math.round(workArea.x + Math.max(0, (workArea.width - width) / 2));
  const y = Math.round(workArea.y);

  return { x, y, width, height };
}

function computeRestoredNormalBounds(savedBounds, fallbackBounds, { avoidTopSnap = false } = {}) {
  if (isValidBounds(savedBounds)) {
    return captureSafeNormalBounds(savedBounds, { forceOffsetBelowSnap: avoidTopSnap });
  }

  const workArea = getDisplayWorkArea(fallbackBounds);
  const size = clampNormalSizeToWorkArea(NORMAL_DEFAULT_WIDTH, workArea);
  const maxY = workArea.y + Math.max(0, workArea.height - size.height);
  const x = Math.round(workArea.x + Math.max(0, (workArea.width - size.width) / 2));
  let y = Math.round(workArea.y + Math.max(0, (workArea.height - size.height) / 2));
  if (avoidTopSnap || y <= workArea.y + TOP_SNAP_THRESHOLD_PX) {
    y = Math.max(y, Math.min(workArea.y + RESTORE_SNAP_OFFSET_PX, maxY));
  }
  return { x, y, width: size.width, height: size.height };
}

function computeConstrainedResizeBounds(mode, curBounds, newBounds, edge, workArea) {
  const isLeftEdge = edge === 'left' || edge === 'top-left' || edge === 'bottom-left';
  const isTopEdge = edge === 'top' || edge === 'top-left' || edge === 'top-right';

  if (mode === 'slimbar') {
    const lockedHeight = getTargetSlimbarHeight(workArea);
    if (edge === 'top' || edge === 'bottom') {
      return {
        x: Math.round(curBounds.x),
        y: Math.round(curBounds.y),
        width: Math.round(curBounds.width),
        height: lockedHeight,
      };
    }
    const maxWidth = Math.max(1, Math.min(SLIMBAR_MAX_WIDTH, workArea.width));
    const minWidth = Math.min(SLIMBAR_MIN_WIDTH, maxWidth);
    const width = clamp(Math.round(newBounds.width), minWidth, maxWidth);
    const x = isLeftEdge ? curBounds.x + curBounds.width - width : curBounds.x;
    return {
      x: Math.round(x),
      y: Math.round(curBounds.y),
      width,
      height: lockedHeight,
    };
  }

  if (mode === 'mini') {
    const lockedHeight = Math.min(MINI_HEIGHT, workArea.height);
    if (edge === 'top' || edge === 'bottom') {
      return {
        x: Math.round(curBounds.x),
        y: Math.round(curBounds.y),
        width: Math.round(curBounds.width),
        height: lockedHeight,
      };
    }
    const maxWidth = Math.max(1, Math.min(MINI_MAX_WIDTH, workArea.width));
    const minWidth = Math.min(MINI_MIN_WIDTH, maxWidth);
    const width = clamp(Math.round(newBounds.width), minWidth, maxWidth);
    const x = isLeftEdge ? curBounds.x + curBounds.width - width : curBounds.x;
    return {
      x: Math.round(x),
      y: Math.round(curBounds.y),
      width,
      height: lockedHeight,
    };
  }

  // 'normal' mode: strict 3:4 aspect ratio (width clamped 440..680, height = round(width * 4 / 3))
  let desiredWidth;
  if (edge === 'top' || edge === 'bottom') {
    desiredWidth = Math.round((newBounds.height * 3) / 4);
  } else if (edge === 'left' || edge === 'right') {
    desiredWidth = newBounds.width;
  } else {
    const dw = Math.abs(newBounds.width - curBounds.width);
    const dhScaled = Math.abs(newBounds.height - curBounds.height) * 0.75;
    desiredWidth = dhScaled > dw
      ? Math.round((newBounds.height * 3) / 4)
      : newBounds.width;
  }

  let effectiveWorkArea = workArea;
  if (isTopEdge) {
    const availableTopHeight = curBounds.y + curBounds.height - workArea.y;
    const minNeededHeight = Math.min(NORMAL_MIN_HEIGHT, workArea.height);
    if (availableTopHeight >= minNeededHeight && availableTopHeight < workArea.height) {
      effectiveWorkArea = { ...workArea, height: availableTopHeight };
    }
  }

  const { width, height } = clampNormalSizeToWorkArea(desiredWidth, effectiveWorkArea);
  const x = isLeftEdge ? curBounds.x + curBounds.width - width : curBounds.x;
  const y = isTopEdge ? curBounds.y + curBounds.height - height : curBounds.y;

  return {
    x: Math.round(x),
    y: Math.round(y),
    width,
    height,
  };
}

function clearTopSnapTimer() {
  if (topSnapTimer) {
    clearTimeout(topSnapTimer);
    topSnapTimer = null;
  }
}

function applyWindowBounds(bounds) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  isApplyingBounds = true;
  try {
    mainWindow.setBounds(bounds);
  } finally {
    isApplyingBounds = false;
  }
}

function applyModeBoundsAndConstraints(mode, targetBounds) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  let minWidth;
  let minHeight;
  let maxWidth;
  let maxHeight;

  if (mode === 'slimbar') {
    minWidth = Math.min(SLIMBAR_MIN_WIDTH, targetBounds.width);
    maxWidth = Math.max(SLIMBAR_MAX_WIDTH, targetBounds.width);
    minHeight = targetBounds.height;
    maxHeight = targetBounds.height;
  } else if (mode === 'mini') {
    minWidth = Math.min(MINI_MIN_WIDTH, targetBounds.width);
    maxWidth = Math.max(MINI_MAX_WIDTH, targetBounds.width);
    minHeight = targetBounds.height;
    maxHeight = targetBounds.height;
  } else {
    minWidth = Math.min(NORMAL_MIN_WIDTH, targetBounds.width);
    minHeight = Math.min(NORMAL_MIN_HEIGHT, targetBounds.height);
    maxWidth = Math.max(NORMAL_MAX_WIDTH, targetBounds.width);
    maxHeight = Math.max(NORMAL_MAX_HEIGHT, targetBounds.height);
  }

  isApplyingBounds = true;
  try {
    // Relax constraints before setting bounds so transitioning between 38px/300px/720px never clips
    mainWindow.setMinimumSize(1, 1);
    mainWindow.setMaximumSize(10000, 10000);
    mainWindow.setBounds(targetBounds);
    mainWindow.setMinimumSize(minWidth, minHeight);
    mainWindow.setMaximumSize(maxWidth, maxHeight);
  } finally {
    isApplyingBounds = false;
  }
}

function emitWindowModeChange() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (!mainWindow.webContents || mainWindow.webContents.isDestroyed()) return;
  mainWindow.webContents.send('window-mode-changed', windowMode);
  mainWindow.webContents.send('mini-mode-changed', windowMode === 'mini');
}

function computeEdgeSnapBounds(bounds, workArea, { thresholdPx = EDGE_SNAP_THRESHOLD_PX, snapTop = true } = {}) {
  if (!bounds || !workArea) return null;
  const width = Math.round(bounds.width);
  const height = Math.round(bounds.height);
  const x = Math.round(bounds.x);
  const y = Math.round(bounds.y);
  const minX = Math.round(workArea.x);
  const maxX = Math.round(workArea.x + Math.max(0, workArea.width - width));
  const minY = Math.round(workArea.y);
  const maxY = Math.round(workArea.y + Math.max(0, workArea.height - height));

  let targetX = x;
  let targetY = y;
  const edges = [];

  if (x <= minX + thresholdPx) {
    targetX = minX;
    edges.push('left');
  } else if (x >= maxX - thresholdPx) {
    targetX = maxX;
    edges.push('right');
  }

  if (snapTop && y <= minY + thresholdPx) {
    targetY = minY;
    edges.push('top');
  } else if (y >= maxY - thresholdPx) {
    targetY = maxY;
    edges.push('bottom');
  }

  if (targetX === x && targetY === y) return null;
  return {
    x: targetX,
    y: targetY,
    width,
    height,
    snappedEdge: edges.join('-'),
  };
}

function scheduleTopSnapCheck() {
  clearTopSnapTimer();
  if (isApplyingBounds) return;
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMinimized() || !mainWindow.isVisible()) return;
  if (windowMode === 'normal' && Date.now() < suppressTopSnapUntil) return;
  if (Date.now() - lastResizeAt < RESIZE_MOVE_GUARD_MS) return;

  const debounceMs = windowMode === 'normal' ? TOP_SNAP_DEBOUNCE_MS : EDGE_SNAP_DEBOUNCE_MS;
  topSnapTimer = setTimeout(() => {
    topSnapTimer = null;
    if (isApplyingBounds) return;
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMinimized() || !mainWindow.isVisible()) return;
    if (windowMode === 'normal' && Date.now() < suppressTopSnapUntil) return;
    if (Date.now() - lastResizeAt < RESIZE_MOVE_GUARD_MS) return;

    const bounds = mainWindow.getBounds();
    if (!isValidBounds(bounds)) return;
    const workArea = getDisplayWorkArea(bounds);

    if (windowMode === 'normal') {
      if (bounds.y <= workArea.y + TOP_SNAP_THRESHOLD_PX) {
        normalBounds = captureSafeNormalBounds(bounds, { forceOffsetBelowSnap: true });
        setWindowMode('slimbar', { fromTopSnap: true, anchorBounds: bounds });
      } else {
        const snapped = computeEdgeSnapBounds(bounds, workArea, {
          thresholdPx: EDGE_SNAP_THRESHOLD_PX,
          snapTop: false,
        });
        if (snapped) {
          const snappedRect = { x: snapped.x, y: snapped.y, width: snapped.width, height: snapped.height };
          applyWindowBounds(snappedRect);
          normalBounds = captureSafeNormalBounds(snappedRect);
        } else {
          normalBounds = captureSafeNormalBounds(bounds);
        }
      }
      return;
    }

    if (windowMode === 'slimbar' || windowMode === 'mini') {
      const snapped = computeEdgeSnapBounds(bounds, workArea, {
        thresholdPx: EDGE_SNAP_THRESHOLD_PX,
        snapTop: true,
      });
      if (snapped) {
        applyWindowBounds({ x: snapped.x, y: snapped.y, width: snapped.width, height: snapped.height });
      }
      const effectiveY = snapped ? snapped.y : bounds.y;
      slimbarBottomDocked =
        windowMode === 'slimbar' && effectiveY + bounds.height >= workArea.y + workArea.height - 2;
    }
  }, debounceMs);
}

function setAlwaysOnTop(nextState) {
  const pinned = Boolean(nextState);
  if (windowMode === 'normal') {
    isPinned = pinned;
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setAlwaysOnTop(pinned, 'floating');
  }
  rebuildTrayMenu();
  return pinned;
}

function toggleAlwaysOnTop() {
  const currentPinned = windowMode !== 'normal' && mainWindow && !mainWindow.isDestroyed()
    ? mainWindow.isAlwaysOnTop()
    : isPinned;
  return setAlwaysOnTop(!currentPinned);
}

function setWindowMode(mode, options = {}) {
  const nextMode = normalizeWindowMode(mode);
  clearTopSnapTimer();

  if (!mainWindow || mainWindow.isDestroyed()) {
    windowMode = nextMode;
    isMiniMode = windowMode === 'mini';
    rebuildTrayMenu();
    return windowMode;
  }

  if (nextMode === windowMode) {
    rebuildTrayMenu();
    emitWindowModeChange();
    return windowMode;
  }

  const prevMode = windowMode;

  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  if (mainWindow.isMaximized()) {
    mainWindow.unmaximize();
  }

  const currentBounds = mainWindow.getBounds();

  if (prevMode === 'normal') {
    if (!options.fromTopSnap && isValidBounds(currentBounds)) {
      normalBounds = captureSafeNormalBounds(currentBounds);
    }
    preFloatPin = isPinned;
  } else if (prevMode === 'slimbar' && isValidBounds(currentBounds)) {
    slimbarWidth = clamp(Math.round(currentBounds.width), SLIMBAR_MIN_WIDTH, SLIMBAR_MAX_WIDTH);
  }

  windowMode = nextMode;
  isMiniMode = windowMode === 'mini';
  slimbarBottomDocked = false;

  if (nextMode === 'mini') {
    const miniBounds = computeMiniBounds(normalBounds || currentBounds);
    applyModeBoundsAndConstraints('mini', miniBounds);
    mainWindow.setAlwaysOnTop(true, 'floating');
  } else if (nextMode === 'slimbar') {
    slimbarExpanded = false;
    slimbarBottomDocked = false;
    const anchorBounds = isValidBounds(options.anchorBounds) ? options.anchorBounds : currentBounds;
    const slimbarBounds = computeSlimbarBounds(anchorBounds);
    applyModeBoundsAndConstraints('slimbar', slimbarBounds);
    mainWindow.setAlwaysOnTop(true, 'floating');
  } else {
    slimbarExpanded = false;
    slimbarBottomDocked = false;
    isPinned = preFloatPin;
    suppressTopSnapUntil = Date.now() + RESTORE_SNAP_COOLDOWN_MS;
    const restoredBounds = computeRestoredNormalBounds(normalBounds, currentBounds, {
      avoidTopSnap: prevMode === 'slimbar',
    });
    applyModeBoundsAndConstraints('normal', restoredBounds);
    mainWindow.setAlwaysOnTop(isPinned, 'floating');
  }

  if (!mainWindow.isVisible()) {
    mainWindow.show();
  }

  rebuildTrayMenu();
  emitWindowModeChange();
  return windowMode;
}

function setMiniMode(enabled) {
  slimbarExpanded = false;
  setWindowMode(Boolean(enabled) ? 'mini' : 'normal');
  return windowMode === 'mini';
}

function setSlimbarExpanded(expanded) {
  const want = Boolean(expanded);
  if (windowMode !== 'slimbar') {
    slimbarExpanded = false;
    slimbarBottomDocked = false;
    return false;
  }
  if (!mainWindow || mainWindow.isDestroyed()) {
    slimbarExpanded = want;
    return slimbarExpanded;
  }
  const curBounds = mainWindow.getBounds();
  if (!isValidBounds(curBounds)) {
    slimbarExpanded = want;
    return slimbarExpanded;
  }
  const workArea = getDisplayWorkArea(curBounds);
  slimbarExpanded = want;
  const nextHeight = getTargetSlimbarHeight(workArea);
  let nextY = Math.round(curBounds.y);
  if (want && curBounds.y + nextHeight > workArea.y + workArea.height) {
    slimbarBottomDocked = true;
    nextY = Math.max(workArea.y, workArea.y + workArea.height - nextHeight);
  } else if (!want && slimbarBottomDocked) {
    nextY = Math.max(workArea.y, workArea.y + workArea.height - nextHeight);
  }
  if (Math.abs(curBounds.height - nextHeight) <= 1 && Math.abs(curBounds.y - nextY) <= 1) {
    return slimbarExpanded;
  }
  applyModeBoundsAndConstraints('slimbar', {
    x: Math.round(curBounds.x),
    y: Math.round(nextY),
    width: Math.round(curBounds.width),
    height: Math.round(nextHeight),
  });
  return slimbarExpanded;
}

function quitApp() {
  isQuitting = true;
  clearTopSnapTimer();
  stopEmbeddedServer();
  app.quit();
}

function rebuildTrayMenu() {
  if (!tray) return;
  const effectivePinned = windowMode !== 'normal'
    ? (mainWindow && !mainWindow.isDestroyed() ? mainWindow.isAlwaysOnTop() : true)
    : isPinned;

  const menu = Menu.buildFromTemplate([
    {
      label: '显示 / 隐藏 ChrisFM',
      click: () => toggleWindowVisibility(),
    },
    { type: 'separator' },
    {
      label: '标准主窗 (Normal 3:4)',
      type: 'radio',
      checked: windowMode === 'normal',
      click: () => {
        setWindowMode('normal');
        showMainWindow();
      },
    },
    {
      label: '悬浮迷你小窗 (Mini Mode)',
      type: 'radio',
      checked: windowMode === 'mini',
      click: () => {
        setWindowMode('mini');
        showMainWindow();
      },
    },
    {
      label: '顶部吸顶窄条 (Slimbar)',
      type: 'radio',
      checked: windowMode === 'slimbar',
      click: () => {
        setWindowMode('slimbar');
        showMainWindow();
      },
    },
    { type: 'separator' },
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
  syncDesktopPrefsFromDisk();

  const primaryWorkArea = screen.getPrimaryDisplay().workArea;
  const initialSize = clampNormalSizeToWorkArea(NORMAL_DEFAULT_WIDTH, primaryWorkArea);
  const initialMinWidth = Math.min(NORMAL_MIN_WIDTH, initialSize.width);
  const initialMinHeight = Math.min(NORMAL_MIN_HEIGHT, initialSize.height);

  mainWindow = new BrowserWindow({
    width: initialSize.width,
    height: initialSize.height,
    minWidth: initialMinWidth,
    minHeight: initialMinHeight,
    maxWidth: Math.max(NORMAL_MAX_WIDTH, initialSize.width),
    maxHeight: Math.max(NORMAL_MAX_HEIGHT, initialSize.height),
    resizable: true,
    maximizable: false,
    fullscreenable: false,
    frame: false,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: OBSIDIAN_BG_COLOR,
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

  // Manual resize constraint lock (strict 3:4 in normal, locked height in mini/slimbar).
  // Intentionally avoids native OS aspect-ratio lock which glitches on frameless Windows windows.
  mainWindow.on('will-resize', (event, newBounds, details) => {
    if (isApplyingBounds || !mainWindow || mainWindow.isDestroyed()) return;
    lastResizeAt = Date.now();
    clearTopSnapTimer();

    const curBounds = mainWindow.getBounds();
    const workArea = getDisplayWorkArea(curBounds);
    const edge = details && details.edge ? details.edge : '';
    const target = computeConstrainedResizeBounds(windowMode, curBounds, newBounds, edge, workArea);

    if (boundsEqual(newBounds, target)) return;

    event.preventDefault();
    if (!boundsEqual(curBounds, target)) {
      applyWindowBounds(target);
    }
  });

  mainWindow.on('resized', () => {
    if (isApplyingBounds || !mainWindow || mainWindow.isDestroyed()) return;
    lastResizeAt = Date.now();
    clearTopSnapTimer();

    const curBounds = mainWindow.getBounds();
    if (!isValidBounds(curBounds)) return;
    const workArea = getDisplayWorkArea(curBounds);

    if (windowMode === 'slimbar') {
      const lockedHeight = getTargetSlimbarHeight(workArea);
      const maxWidth = Math.max(1, Math.min(SLIMBAR_MAX_WIDTH, workArea.width));
      const minWidth = Math.min(SLIMBAR_MIN_WIDTH, maxWidth);
      const clampedWidth = clamp(Math.round(curBounds.width), minWidth, maxWidth);
      slimbarWidth = clampedWidth;
      if (
        Math.abs(curBounds.height - lockedHeight) > 2 ||
        curBounds.width < minWidth - 2 ||
        curBounds.width > maxWidth + 2
      ) {
        applyWindowBounds({ ...curBounds, width: clampedWidth, height: lockedHeight });
      }
      return;
    }

    if (windowMode === 'mini') {
      const lockedHeight = Math.min(MINI_HEIGHT, workArea.height);
      const maxWidth = Math.max(1, Math.min(MINI_MAX_WIDTH, workArea.width));
      const minWidth = Math.min(MINI_MIN_WIDTH, maxWidth);
      const clampedWidth = clamp(Math.round(curBounds.width), minWidth, maxWidth);
      if (
        Math.abs(curBounds.height - lockedHeight) > 2 ||
        curBounds.width < minWidth - 2 ||
        curBounds.width > maxWidth + 2
      ) {
        applyWindowBounds({ ...curBounds, width: clampedWidth, height: lockedHeight });
      }
      return;
    }

    const lockedSize = clampNormalSizeToWorkArea(curBounds.width, workArea);
    let finalBounds = curBounds;
    if (
      Math.abs(curBounds.width - lockedSize.width) > 2 ||
      Math.abs(curBounds.height - lockedSize.height) > 2
    ) {
      finalBounds = { ...curBounds, width: lockedSize.width, height: lockedSize.height };
      applyWindowBounds(finalBounds);
    }

    if (finalBounds.y > workArea.y + TOP_SNAP_THRESHOLD_PX) {
      normalBounds = captureSafeNormalBounds(finalBounds);
    }
  });

  mainWindow.on('move', () => {
    clearTopSnapTimer();
  });

  mainWindow.on('moved', () => {
    scheduleTopSnapCheck();
  });

  mainWindow.on('hide', () => {
    clearTopSnapTimer();
  });

  mainWindow.on('minimize', () => {
    clearTopSnapTimer();
  });

  mainWindow.once('ready-to-show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
    }
  });

  mainWindow.webContents.on('did-finish-load', () => {
    console.log(`[ChrisFM-Desktop] Window loaded: ${localOrigin}/`);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('window-mode-changed', windowMode);
      if (windowMode === 'mini') {
        mainWindow.webContents.send('mini-mode-changed', true);
      }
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
    clearTopSnapTimer();
    mainWindow = null;
    windowMode = 'normal';
    isMiniMode = false;
    slimbarExpanded = false;
    slimbarBottomDocked = false;
    normalBounds = null;
    preFloatPin = false;
    isApplyingBounds = false;
    suppressTopSnapUntil = 0;
    lastResizeAt = 0;
  });

  mainWindow.loadURL(`${localOrigin}/`);
}

function registerPowerMonitor() {
  if (!powerMonitor || typeof powerMonitor.on !== 'function') return;
  powerMonitor.on('resume', () => {
    const payload = { resumedAt: Date.now() };
    if (
      mainWindow &&
      !mainWindow.isDestroyed() &&
      mainWindow.webContents &&
      !mainWindow.webContents.isDestroyed()
    ) {
      mainWindow.webContents.send('power-resume', payload);
    }
  });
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

  ipcMain.handle('win:set-mode', (_e, mode) => setWindowMode(mode));

  ipcMain.handle('win:get-mode', () => windowMode);

  ipcMain.handle('win:set-mini', (_e, enabled) => setMiniMode(Boolean(enabled)));

  ipcMain.handle('win:set-slimbar-expanded', (_e, expanded) => setSlimbarExpanded(Boolean(expanded)));

  ipcMain.handle('win:set-exit-on-close', (_e, enabled) => {
    exitOnClose = Boolean(enabled);
    return exitOnClose;
  });
}

// --- Application Lifecycle ---
if (gotSingleInstanceLock) {
  app.whenReady().then(async () => {
    registerIpcHandlers();
    registerPowerMonitor();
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
