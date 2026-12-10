const { app, BrowserWindow, Tray, Menu, ipcMain, globalShortcut, nativeImage, shell, dialog, screen, powerMonitor } = require('electron');
const { fork, execFile, spawnSync } = require('child_process');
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
const APP_USER_MODEL_ID = 'cc.kverse.chrisfm';
const LOCAL_HOST = '127.0.0.1';
const START_PORT = 3791;
const FORBIDDEN_PORTS = new Set([3789, 3790]);
const SERVER_MAX_RESTARTS = 3;
const SERVER_RESTART_BACKOFF_MS = [1000, 3000, 6000];
const SERVER_STABLE_RESET_MS = 60000;
const SERVER_GRACEFUL_SHUTDOWN_TIMEOUT_MS = 1500;
const DISPLAY_SEAM_TOLERANCE_PX = 4;
const SUPPORTS_NATIVE_MOVED_EVENT = process.platform === 'win32' || process.platform === 'darwin';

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
const EDGE_SNAP_THRESHOLD_PX = 56;
const EDGE_SNAP_DEBOUNCE_MS = 80;
const MOVE_SNAP_DEBOUNCE_MS = 240;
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
let slimbarRightDocked = false;
let preFloatPin = false;
let isApplyingBounds = false;
let suppressProgrammaticEventUntil = 0;
let topSnapTimer = null;
let suppressTopSnapUntil = 0;
let lastResizeAt = 0;
let isQuitting = false;
let rendererCrashTimestamps = [];
let didCompleteShutdown = false;
let exitOnClose = false;
let closeToTrayTipShown = false;
let serverRestartAttempts = 0;
let serverRestartTimer = null;
let serverRestartInFlight = null;
let serverStartedAt = 0;
let serverDegradedError = '';
let stoppingServerPromise = null;
let activeStoppingPid = null;
const intentionallyStoppedChildren = new WeakSet();

const OBSIDIAN_BG_COLOR = '#0e0e0e';

// Allow global media keys, tray controls, and DJ voice transitions without gesture blocks
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
if (typeof app.setAppUserModelId === 'function') {
  app.setAppUserModelId(APP_USER_MODEL_ID);
}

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

// --- Origin & IPC Security Guards ---
function getActiveLocalOrigin() {
  return activePort ? `http://${LOCAL_HOST}:${activePort}` : '';
}

function isTrustedLocalOriginUrl(rawUrl, expectedOrigin = getActiveLocalOrigin()) {
  if (typeof rawUrl !== 'string' || typeof expectedOrigin !== 'string' || !expectedOrigin) {
    return false;
  }
  try {
    const parsed = new URL(rawUrl);
    const expected = new URL(expectedOrigin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    return parsed.origin === expected.origin;
  } catch {
    return false;
  }
}

function isSafeExternalHttpUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function isTrustedIpcEvent(event, expectedOrigin = getActiveLocalOrigin()) {
  if (!event || !expectedOrigin) return false;
  const frameUrl = event.senderFrame && typeof event.senderFrame.url === 'string'
    ? event.senderFrame.url
    : '';
  if (!frameUrl || !isTrustedLocalOriginUrl(frameUrl, expectedOrigin)) {
    return false;
  }
  if (mainWindow && !mainWindow.isDestroyed() && event.sender && event.sender !== mainWindow.webContents) {
    return false;
  }
  return true;
}

function assertTrustedIpcEvent(event, channel) {
  if (!isTrustedIpcEvent(event)) {
    const senderUrl = event && event.senderFrame ? event.senderFrame.url : 'unknown';
    console.warn(`[ChrisFM-Desktop] Blocked untrusted IPC call "${channel}" from: ${senderUrl}`);
    throw new Error(`Unauthorized IPC origin for ${channel}`);
  }
}

function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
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
    probe.listen(port, LOCAL_HOST);
  });
}

async function findFreePort(startPort = START_PORT, maxAttempts = 50) {
  for (let offset = 0; offset < maxAttempts; offset++) {
    const candidate = startPort + offset;
    if (FORBIDDEN_PORTS.has(candidate)) continue;
    // Probe loopback only (127.0.0.1) so desktop startup never binds 0.0.0.0 or triggers Windows Firewall
    const freeLocal = await checkPortFree(candidate);
    if (freeLocal) return candidate;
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

function clearServerRestartTimer() {
  if (serverRestartTimer) {
    clearTimeout(serverRestartTimer);
    serverRestartTimer = null;
  }
}

function isEmbeddedServerRunning() {
  return Boolean(
    serverProcess &&
    !serverProcess.killed &&
    serverProcess.exitCode === null &&
    serverProcess.signalCode === null
  );
}

function killProcessTree(pid, { sync = false } = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return Promise.resolve(false);
  if (process.platform === 'win32') {
    const args = ['/PID', String(pid), '/T', '/F'];
    if (sync) {
      try {
        spawnSync('taskkill', args, { windowsHide: true, stdio: 'ignore', timeout: 3000 });
        return Promise.resolve(true);
      } catch {
        return Promise.resolve(false);
      }
    }
    return new Promise((resolve) => {
      execFile('taskkill', args, { windowsHide: true, timeout: 3000 }, (err) => {
        resolve(!err);
      });
    });
  }
  try {
    process.kill(pid, 'SIGKILL');
    return Promise.resolve(true);
  } catch {
    return Promise.resolve(false);
  }
}

function buildServerErrorPageHtml(reason) {
  const safeReason = escapeHtml(reason || '本地电台服务意外退出');
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>ChrisFM · 本地服务已停止</title>
<style>
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #0e0e0e; color: #e8e6e1; font-family: "Segoe UI", "Microsoft YaHei", sans-serif; display: flex; align-items: center; justify-content: center; -webkit-app-region: drag; }
  .card { max-width: 400px; padding: 28px 24px; border: 1px solid #2a2a2a; background: #141414; -webkit-app-region: no-drag; }
  h1 { margin: 0 0 12px; font-size: 16px; letter-spacing: 0.04em; color: #f05a28; }
  p { margin: 0 0 12px; font-size: 13px; line-height: 1.6; color: #c7c4be; }
  pre { margin: 12px 0 0; padding: 10px; background: #0a0a0a; border: 1px solid #222; color: #9c9891; font-size: 11px; white-space: pre-wrap; word-break: break-word; max-height: 120px; overflow: auto; }
</style>
</head>
<body>
  <div class="card">
    <h1>ChrisFM 本地电台服务未能自动恢复</h1>
    <p>内嵌服务连续自动重启 ${SERVER_MAX_RESTARTS} 次均未成功。请右键系统托盘中的 ChrisFM 图标，选择「重启本地电台服务」，或退出后重新打开应用。</p>
    <pre>${safeReason}</pre>
  </div>
</body>
</html>`;
}

function showServerFailureNotice(reason) {
  serverDegradedError = String(reason || 'Embedded server stopped');
  rebuildTrayMenu();
  if (tray && typeof tray.displayBalloon === 'function') {
    try {
      tray.displayBalloon({
        iconType: 'error',
        title: 'ChrisFM 本地服务异常',
        content: `本地电台服务连续重启 ${SERVER_MAX_RESTARTS} 次失败，请右键托盘重启服务或重新启动应用。`,
      });
    } catch {
      // Ignore platform balloon errors
    }
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      const html = buildServerErrorPageHtml(serverDegradedError);
      mainWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    } catch (err) {
      console.error('[ChrisFM-Desktop] Failed to render error view:', err.message);
    }
  }
}

function handleEmbeddedServerCrash(reason) {
  if (isQuitting || serverRestartInFlight || serverRestartTimer) return;
  if (serverRestartAttempts >= SERVER_MAX_RESTARTS) {
    console.error(`[ChrisFM-Desktop] Embedded server exceeded max restarts (${SERVER_MAX_RESTARTS}): ${reason}`);
    showServerFailureNotice(reason);
    return;
  }
  const backoffMs = SERVER_RESTART_BACKOFF_MS[Math.min(serverRestartAttempts, SERVER_RESTART_BACKOFF_MS.length - 1)];
  serverRestartAttempts += 1;
  const attempt = serverRestartAttempts;
  console.warn(
    `[ChrisFM-Desktop] Embedded server crashed; scheduling auto-restart ${attempt}/${SERVER_MAX_RESTARTS} in ${backoffMs}ms (${reason})`
  );
  serverRestartTimer = setTimeout(() => {
    serverRestartTimer = null;
    attemptEmbeddedServerRecovery(reason).catch((err) => {
      console.error('[ChrisFM-Desktop] Recovery cycle error:', err && err.message ? err.message : err);
    });
  }, backoffMs);
}

function attemptEmbeddedServerRecovery(reason = 'unexpected-exit') {
  if (isQuitting) return Promise.resolve(null);
  if (serverRestartInFlight) return serverRestartInFlight;

  let failedReason = null;
  const run = (async () => {
    try {
      const port = await startEmbeddedServer();
      activePort = port;
      serverDegradedError = '';
      rebuildTrayMenu();
      const targetUrl = `${getActiveLocalOrigin()}/`;
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.loadURL(targetUrl);
      } else if (!isQuitting) {
        createMainWindow(port);
      }
      console.log(`[ChrisFM-Desktop] Embedded server recovered on ${targetUrl} (trigger=${reason})`);
      return port;
    } catch (err) {
      failedReason = err && err.message ? err.message : String(err);
      console.error(`[ChrisFM-Desktop] Embedded server recovery failed (${reason}):`, failedReason);
      return null;
    } finally {
      serverRestartInFlight = null;
    }
  })();

  serverRestartInFlight = run;
  return run.then((port) => {
    if (port === null && failedReason !== null && !isQuitting) {
      handleEmbeddedServerCrash(failedReason);
    }
    return port;
  });
}

async function manualRestartEmbeddedServer() {
  if (isQuitting) return null;
  clearServerRestartTimer();
  serverRestartAttempts = 0;
  serverDegradedError = '';
  await stopEmbeddedServer();
  return attemptEmbeddedServerRecovery('manual-restart');
}

async function ensureEmbeddedServerAliveOnResume() {
  if (isQuitting || serverRestartInFlight) return;
  if (!isEmbeddedServerRunning()) {
    clearServerRestartTimer();
    serverRestartAttempts = 0;
    await attemptEmbeddedServerRecovery('power-resume');
    return;
  }
  const origin = getActiveLocalOrigin();
  if (!origin) return;
  const firstCheck = await httpGetStatus(`${origin}/api/health`, 2500);
  if (firstCheck >= 200 && firstCheck < 300) return;

  await delay(1500);
  if (isQuitting || serverRestartInFlight) return;
  if (!isEmbeddedServerRunning()) {
    clearServerRestartTimer();
    serverRestartAttempts = 0;
    await attemptEmbeddedServerRecovery('power-resume');
    return;
  }
  const secondCheck = await httpGetStatus(`${origin}/api/health`, 2500);
  if (secondCheck >= 200 && secondCheck < 300) return;

  console.warn('[ChrisFM-Desktop] Embedded server unresponsive after resume; restarting...');
  clearServerRestartTimer();
  serverRestartAttempts = 0;
  await stopEmbeddedServer();
  await attemptEmbeddedServerRecovery('power-resume-unresponsive');
}

async function startEmbeddedServer({ healthTimeoutMs = 10000, pollIntervalMs = 180 } = {}) {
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
  childEnv.CHRISFM_HOST = '127.0.0.1';
  childEnv.PORT = String(port);
  childEnv.CHRISFM_DATA_DIR = dataDir;
  if (envPath && !childEnv.CHRISFM_ENV_PATH) {
    childEnv.CHRISFM_ENV_PATH = envPath;
  }

  let earlyExitError = null;
  let childBecameReady = false;
  let handledChildFailure = false;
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

  child.on('error', (err) => {
    const errMsg = err && err.message ? err.message : String(err);
    const reason = `Embedded server process error: ${errMsg}${
      recentStderr.length ? `: ${recentStderr.join(' | ')}` : ''
    }`;
    console.error('[ChrisFM-Desktop]', reason);
    if (serverProcess === child && (child.exitCode !== null || child.signalCode !== null || !child.pid)) {
      serverProcess = null;
    }
    if (isQuitting || intentionallyStoppedChildren.has(child)) {
      return;
    }
    if (!childBecameReady) {
      if (!earlyExitError) earlyExitError = new Error(reason);
      return;
    }
    if (!handledChildFailure && child.exitCode === null && child.signalCode === null && !child.pid) {
      handledChildFailure = true;
      handleEmbeddedServerCrash(reason);
    }
  });

  child.on('exit', (code, signal) => {
    if (serverProcess === child) {
      serverProcess = null;
    }
    if (isQuitting || intentionallyStoppedChildren.has(child)) {
      return;
    }
    const reason = `Embedded server exited unexpectedly (code=${code}, signal=${signal})${
      recentStderr.length ? `: ${recentStderr.join(' | ')}` : ''
    }`;
    console.error('[ChrisFM-Desktop]', reason);
    if (!childBecameReady) {
      if (!earlyExitError) earlyExitError = new Error(reason);
      return;
    }
    if (handledChildFailure) {
      return;
    }
    handledChildFailure = true;
    if (serverStartedAt > 0 && Date.now() - serverStartedAt >= SERVER_STABLE_RESET_MS) {
      serverRestartAttempts = 0;
    }
    handleEmbeddedServerCrash(reason);
  });

  const healthUrl = `http://${LOCAL_HOST}:${port}/api/health`;
  const deadline = Date.now() + healthTimeoutMs;

  while (Date.now() < deadline) {
    if (earlyExitError) {
      throw earlyExitError;
    }
    const status = await httpGetStatus(healthUrl, 1200);
    if (earlyExitError) {
      throw earlyExitError;
    }
    if (status >= 200 && status < 300 && child.exitCode === null && child.signalCode === null) {
      childBecameReady = true;
      serverStartedAt = Date.now();
      serverDegradedError = '';
      console.log(`[ChrisFM-Desktop] Embedded server ready at http://${LOCAL_HOST}:${port}/ (dataDir=${dataDir})`);
      return port;
    }
    await delay(pollIntervalMs);
  }

  await stopEmbeddedServer();
  throw new Error(
    `Timed out waiting for embedded server on port ${port}${
      recentStderr.length ? `: ${recentStderr.join(' | ')}` : ''
    }`
  );
}

function stopEmbeddedServer({ timeoutMs = SERVER_GRACEFUL_SHUTDOWN_TIMEOUT_MS, forceSync = false } = {}) {
  clearServerRestartTimer();
  const child = serverProcess;
  if (!child) {
    if (forceSync && activeStoppingPid) {
      killProcessTree(activeStoppingPid, { sync: true });
      activeStoppingPid = null;
    }
    return stoppingServerPromise || Promise.resolve();
  }

  intentionallyStoppedChildren.add(child);
  serverProcess = null;
  const pid = child.pid;

  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }

  if (forceSync) {
    if (child.connected && typeof child.send === 'function') {
      try {
        child.send({ type: 'chrisfm:shutdown' });
      } catch {
        // Ignore disconnected IPC channel
      }
    }
    if (process.platform !== 'win32') {
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore already exited child
      }
    }
    killProcessTree(pid, { sync: true });
    if (activeStoppingPid === pid) activeStoppingPid = null;
    return Promise.resolve();
  }

  activeStoppingPid = pid;
  stoppingServerPromise = new Promise((resolve) => {
    let settled = false;
    let timer = null;

    const finish = () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (typeof child.removeListener === 'function') {
        child.removeListener('exit', onExit);
      }
      if (activeStoppingPid === pid) activeStoppingPid = null;
      stoppingServerPromise = null;
      resolve();
    };

    const onExit = () => finish();
    if (typeof child.once === 'function') {
      child.once('exit', onExit);
    }

    let sentGraceful = false;
    if (child.connected && typeof child.send === 'function') {
      try {
        child.send({ type: 'chrisfm:shutdown' });
        sentGraceful = true;
      } catch {
        // Ignore broken IPC channel
      }
    }
    // On POSIX, SIGTERM allows graceful server.close(); on Windows child.kill('SIGTERM') is an immediate
    // hard TerminateProcess that skips flush and leaks grandchildren, so Windows waits on IPC then taskkill /T /F.
    if (process.platform !== 'win32') {
      try {
        child.kill('SIGTERM');
        sentGraceful = true;
      } catch {
        // Ignore already exited child
      }
    }

    const waitMs = sentGraceful ? Math.max(0, timeoutMs) : 0;
    timer = setTimeout(() => {
      if (settled) return;
      if (child.exitCode !== null || child.signalCode !== null) {
        finish();
        return;
      }
      killProcessTree(pid, { sync: false }).finally(() => finish());
    }, waitMs);
  });

  return stoppingServerPromise;
}

// --- Window, Tray & Media Keys ---
function sendMediaKey(key) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('media-key', key);
  }
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    if (!isQuitting && activePort) {
      createMainWindow(activePort);
    }
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
}

function toggleWindowVisibility() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    showMainWindow();
    return;
  }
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

function getAllDisplaysSafe() {
  try {
    const displays = screen && typeof screen.getAllDisplays === 'function' ? screen.getAllDisplays() : [];
    if (Array.isArray(displays) && displays.length > 0) return displays;
  } catch {
    // Fall through to primary display
  }
  const primary = screen && typeof screen.getPrimaryDisplay === 'function' ? screen.getPrimaryDisplay() : null;
  return primary ? [primary] : [];
}

function getRectIntersectionArea(a, b) {
  if (!a || !b) return 0;
  const xOverlap = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const yOverlap = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return xOverlap * yOverlap;
}

function findNearestDisplay(bounds, allDisplays, fallbackDisplay = null) {
  const displays = Array.isArray(allDisplays) ? allDisplays.filter(Boolean) : [];
  if (displays.length === 0) return fallbackDisplay;
  if (!isValidBounds(bounds)) return fallbackDisplay || displays[0];

  let bestOverlapDisplay = null;
  let bestOverlapArea = 0;
  for (const display of displays) {
    const rect = display.workArea || display.bounds;
    const area = getRectIntersectionArea(bounds, rect);
    if (area > bestOverlapArea) {
      bestOverlapArea = area;
      bestOverlapDisplay = display;
    }
  }
  if (bestOverlapDisplay) return bestOverlapDisplay;

  const cx = bounds.x + bounds.width / 2;
  const cy = bounds.y + bounds.height / 2;
  let closestDisplay = fallbackDisplay || displays[0];
  let minDistSq = Infinity;
  for (const display of displays) {
    const rect = display.workArea || display.bounds;
    if (!rect) continue;
    const dx = rect.x + rect.width / 2 - cx;
    const dy = rect.y + rect.height / 2 - cy;
    const distSq = dx * dx + dy * dy;
    if (distSq < minDistSq) {
      minDistSq = distSq;
      closestDisplay = display;
    }
  }
  return closestDisplay;
}

function getDisplayForBounds(bounds) {
  const allDisplays = getAllDisplaysSafe();
  const primary = screen && typeof screen.getPrimaryDisplay === 'function'
    ? screen.getPrimaryDisplay()
    : allDisplays[0] || null;
  if (!isValidBounds(bounds)) {
    return primary || allDisplays[0];
  }
  if (allDisplays.length > 0) {
    return findNearestDisplay(bounds, allDisplays, primary || allDisplays[0]);
  }
  return screen.getDisplayMatching(bounds);
}

function getDisplayWorkArea(bounds) {
  const display = getDisplayForBounds(bounds);
  return display.workArea;
}

function computeSharedDisplayEdges(currentDisplay, allDisplays, windowBounds = null) {
  const shared = { left: false, right: false, top: false, bottom: false };
  if (!currentDisplay || !Array.isArray(allDisplays) || allDisplays.length <= 1) {
    return shared;
  }
  const curRect = currentDisplay.bounds || currentDisplay.workArea;
  if (!curRect) return shared;

  const curLeft = Math.round(curRect.x);
  const curRight = Math.round(curRect.x + curRect.width);
  const curTop = Math.round(curRect.y);
  const curBottom = Math.round(curRect.y + curRect.height);

  const spanLeft = isValidBounds(windowBounds) ? Math.round(windowBounds.x) : curLeft;
  const spanRight = isValidBounds(windowBounds) ? Math.round(windowBounds.x + windowBounds.width) : curRight;
  const spanTop = isValidBounds(windowBounds) ? Math.round(windowBounds.y) : curTop;
  const spanBottom = isValidBounds(windowBounds) ? Math.round(windowBounds.y + windowBounds.height) : curBottom;

  for (const other of allDisplays) {
    if (!other || other === currentDisplay) continue;
    if (currentDisplay.id !== undefined && other.id !== undefined && other.id === currentDisplay.id) continue;
    const otherRect = other.bounds || other.workArea;
    if (!otherRect) continue;

    const oLeft = Math.round(otherRect.x);
    const oRight = Math.round(otherRect.x + otherRect.width);
    const oTop = Math.round(otherRect.y);
    const oBottom = Math.round(otherRect.y + otherRect.height);

    const verticalOverlap = Math.min(spanBottom, oBottom) - Math.max(spanTop, oTop);
    if (verticalOverlap > 0) {
      if (Math.abs(oRight - curLeft) <= DISPLAY_SEAM_TOLERANCE_PX) shared.left = true;
      if (Math.abs(oLeft - curRight) <= DISPLAY_SEAM_TOLERANCE_PX) shared.right = true;
    }

    const horizontalOverlap = Math.min(spanRight, oRight) - Math.max(spanLeft, oLeft);
    if (horizontalOverlap > 0) {
      if (Math.abs(oBottom - curTop) <= DISPLAY_SEAM_TOLERANCE_PX) shared.top = true;
      if (Math.abs(oTop - curBottom) <= DISPLAY_SEAM_TOLERANCE_PX) shared.bottom = true;
    }
  }

  return shared;
}

function isRectVisibleOnDisplays(rect, allDisplays, minVisiblePx = 40) {
  if (!isValidBounds(rect) || !Array.isArray(allDisplays) || allDisplays.length === 0) return false;
  const minW = Math.min(minVisiblePx, rect.width);
  const minH = Math.min(minVisiblePx, rect.height);
  for (const display of allDisplays) {
    const wa = display && (display.workArea || display.bounds);
    if (!wa) continue;
    const xOverlap = Math.min(rect.x + rect.width, wa.x + wa.width) - Math.max(rect.x, wa.x);
    const yOverlap = Math.min(rect.y + rect.height, wa.y + wa.height) - Math.max(rect.y, wa.y);
    const topReachable = rect.y >= wa.y - 8 && rect.y <= wa.y + wa.height - Math.min(24, rect.height);
    if (xOverlap >= minW && yOverlap >= minH && topReachable) {
      return true;
    }
  }
  return false;
}

function clampBoundsToWorkArea(bounds, workArea, mode = 'normal', { avoidTopSnap = false } = {}) {
  let width;
  let height;
  if (mode === 'slimbar') {
    const maxWidth = Math.max(1, Math.min(SLIMBAR_MAX_WIDTH, workArea.width));
    const minWidth = Math.min(SLIMBAR_MIN_WIDTH, maxWidth);
    width = clamp(Math.round(bounds.width), minWidth, maxWidth);
    height = getTargetSlimbarHeight(workArea);
  } else if (mode === 'mini') {
    const maxWidth = Math.max(1, Math.min(MINI_MAX_WIDTH, workArea.width));
    const minWidth = Math.min(MINI_MIN_WIDTH, maxWidth);
    width = clamp(Math.round(bounds.width), minWidth, maxWidth);
    height = Math.min(MINI_HEIGHT, workArea.height);
  } else {
    const size = clampNormalSizeToWorkArea(bounds.width, workArea);
    width = size.width;
    height = size.height;
  }

  const maxX = workArea.x + Math.max(0, workArea.width - width);
  const maxY = workArea.y + Math.max(0, workArea.height - height);
  const x = clamp(Math.round(bounds.x), workArea.x, maxX);
  let y = clamp(Math.round(bounds.y), workArea.y, maxY);

  if (mode === 'normal' && avoidTopSnap) {
    const safeSnapY = Math.min(workArea.y + RESTORE_SNAP_OFFSET_PX, maxY);
    if (y <= workArea.y + TOP_SNAP_THRESHOLD_PX) {
      y = safeSnapY;
    }
  }

  return {
    x: Math.round(x),
    y: Math.round(Math.max(workArea.y, y)),
    width: Math.round(width),
    height: Math.round(height),
  };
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

function applyBoundsWithDpiCheck(win, targetBounds) {
  const currentBounds = typeof win.getBounds === 'function' ? win.getBounds() : null;
  const currentDisplay = isValidBounds(currentBounds) ? getDisplayForBounds(currentBounds) : null;
  const targetDisplay = getDisplayForBounds(targetBounds);
  const crossesScaleFactor = Boolean(
    currentDisplay &&
    targetDisplay &&
    Number.isFinite(currentDisplay.scaleFactor) &&
    Number.isFinite(targetDisplay.scaleFactor) &&
    currentDisplay.scaleFactor !== targetDisplay.scaleFactor
  );

  if (crossesScaleFactor && typeof win.setPosition === 'function') {
    // Move onto the destination display first so Windows settles WM_DPICHANGED before applying final size
    win.setPosition(Math.round(targetBounds.x), Math.round(targetBounds.y));
  }
  win.setBounds(targetBounds);

  // Verify final DIP bounds to correct single-call mixed-DPI sizing drift on Windows
  if (typeof win.getBounds === 'function') {
    const actual = win.getBounds();
    if (
      isValidBounds(actual) &&
      (Math.abs(actual.x - targetBounds.x) > 2 ||
        Math.abs(actual.y - targetBounds.y) > 2 ||
        Math.abs(actual.width - targetBounds.width) > 2 ||
        Math.abs(actual.height - targetBounds.height) > 2)
    ) {
      win.setBounds(targetBounds);
    }
  }
}

function applyWindowBounds(bounds, { suppressCooldown = true } = {}) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  isApplyingBounds = true;
  if (suppressCooldown) {
    suppressProgrammaticEventUntil = Date.now() + 350;
  }
  try {
    applyBoundsWithDpiCheck(mainWindow, bounds);
  } finally {
    isApplyingBounds = false;
  }
}

function applyWindowPosition(x, y) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  isApplyingBounds = true;
  suppressProgrammaticEventUntil = Date.now() + 350;
  try {
    mainWindow.setPosition(Math.round(x), Math.round(y));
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
  suppressProgrammaticEventUntil = Date.now() + 350;
  try {
    // Relax constraints before setting bounds so transitioning between 38px/300px/720px never clips
    mainWindow.setMinimumSize(1, 1);
    mainWindow.setMaximumSize(10000, 10000);
    applyBoundsWithDpiCheck(mainWindow, targetBounds);
    mainWindow.setMinimumSize(minWidth, minHeight);
    mainWindow.setMaximumSize(maxWidth, maxHeight);
  } finally {
    isApplyingBounds = false;
  }
}

function ensureWindowOnValidDisplay() {
  const allDisplays = getAllDisplaysSafe();
  if (allDisplays.length === 0) return false;
  let adjusted = false;

  if (isValidBounds(normalBounds)) {
    const nearestNormal = findNearestDisplay(normalBounds, allDisplays, allDisplays[0]);
    const wa = nearestNormal.workArea;
    const normalVisible = isRectVisibleOnDisplays(normalBounds, allDisplays);
    const normalOutOfBounds =
      normalBounds.width > wa.width ||
      normalBounds.height > wa.height ||
      normalBounds.x < wa.x ||
      normalBounds.y < wa.y ||
      normalBounds.x + normalBounds.width > wa.x + wa.width ||
      normalBounds.y + normalBounds.height > wa.y + wa.height;
    if (!normalVisible || normalOutOfBounds) {
      normalBounds = clampBoundsToWorkArea(normalBounds, wa, 'normal', { avoidTopSnap: true });
      adjusted = true;
    }
  }

  if (!mainWindow || mainWindow.isDestroyed()) return adjusted;
  const curBounds = mainWindow.getBounds();
  if (!isValidBounds(curBounds)) return adjusted;

  const nearest = findNearestDisplay(curBounds, allDisplays, allDisplays[0]);
  const wa = nearest.workArea;
  const visible = isRectVisibleOnDisplays(curBounds, allDisplays);
  const intersectingCount = allDisplays.filter((d) => getRectIntersectionArea(curBounds, d.workArea || d.bounds) > 0).length;
  const oversized = curBounds.width > wa.width || curBounds.height > wa.height;
  const overflowsSingleDisplay =
    intersectingCount <= 1 &&
    (curBounds.x < wa.x ||
      curBounds.y < wa.y ||
      curBounds.x + curBounds.width > wa.x + wa.width ||
      curBounds.y + curBounds.height > wa.y + wa.height);

  if (!visible || oversized || overflowsSingleDisplay) {
    const clamped = clampBoundsToWorkArea(curBounds, wa, windowMode, {
      avoidTopSnap: windowMode === 'normal',
    });
    if (!boundsEqual(curBounds, clamped)) {
      applyModeBoundsAndConstraints(windowMode, clamped);
      adjusted = true;
    }
    if (windowMode === 'normal') {
      normalBounds = captureSafeNormalBounds(clamped);
    } else if (windowMode === 'slimbar') {
      slimbarWidth = clamp(Math.round(clamped.width), SLIMBAR_MIN_WIDTH, SLIMBAR_MAX_WIDTH);
      const sharedEdges = computeSharedDisplayEdges(nearest, allDisplays, clamped);
      slimbarBottomDocked = !sharedEdges.bottom && clamped.y + clamped.height >= wa.y + wa.height - 2;
      slimbarRightDocked = !sharedEdges.right && clamped.x + clamped.width >= wa.x + wa.width - 2;
    }
  }

  return adjusted;
}

function registerScreenMonitor() {
  if (!screen || typeof screen.on !== 'function') return;
  const handleDisplayChange = () => {
    clearTopSnapTimer();
    ensureWindowOnValidDisplay();
  };
  screen.on('display-removed', handleDisplayChange);
  screen.on('display-metrics-changed', handleDisplayChange);
}

function emitWindowModeChange() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (!mainWindow.webContents || mainWindow.webContents.isDestroyed()) return;
  mainWindow.webContents.send('window-mode-changed', windowMode);
  mainWindow.webContents.send('mini-mode-changed', windowMode === 'mini');
}

function computeEdgeSnapBounds(
  bounds,
  workArea,
  { thresholdPx = EDGE_SNAP_THRESHOLD_PX, snapTop = true, sharedEdges = null } = {}
) {
  if (!bounds || !workArea) return null;
  const width = Math.round(bounds.width);
  const height = Math.round(bounds.height);
  const x = Math.round(bounds.x);
  const y = Math.round(bounds.y);
  const minX = Math.round(workArea.x);
  const maxX = Math.round(workArea.x + Math.max(0, workArea.width - width));
  const minY = Math.round(workArea.y);
  const maxY = Math.round(workArea.y + Math.max(0, workArea.height - height));

  const blockedLeft = Boolean(sharedEdges && sharedEdges.left);
  const blockedRight = Boolean(sharedEdges && sharedEdges.right);
  const blockedTop = Boolean(sharedEdges && sharedEdges.top);
  const blockedBottom = Boolean(sharedEdges && sharedEdges.bottom);

  let targetX = x;
  let targetY = y;
  const edges = [];

  if (!blockedLeft && x <= minX + thresholdPx) {
    targetX = minX;
    edges.push('left');
  } else if (!blockedRight && x >= maxX - thresholdPx) {
    targetX = maxX;
    edges.push('right');
  }

  if (snapTop && !blockedTop && y <= minY + thresholdPx) {
    targetY = minY;
    edges.push('top');
  } else if (!blockedBottom && y >= maxY - thresholdPx) {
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

function scheduleTopSnapCheck(delayOverride, { allowTopCollapse = true } = {}) {
  clearTopSnapTimer();
  if (isApplyingBounds) return;
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMinimized() || !mainWindow.isVisible()) return;
  if (windowMode === 'normal' && Date.now() < suppressTopSnapUntil) return;
  if (Date.now() - lastResizeAt < RESIZE_MOVE_GUARD_MS) return;

  const debounceMs = Number.isFinite(delayOverride)
    ? delayOverride
    : windowMode === 'normal'
      ? TOP_SNAP_DEBOUNCE_MS
      : EDGE_SNAP_DEBOUNCE_MS;
  topSnapTimer = setTimeout(() => {
    topSnapTimer = null;
    if (isApplyingBounds) return;
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMinimized() || !mainWindow.isVisible()) return;
    if (windowMode === 'normal' && Date.now() < suppressTopSnapUntil) return;
    if (Date.now() - lastResizeAt < RESIZE_MOVE_GUARD_MS) return;

    const bounds = mainWindow.getBounds();
    if (!isValidBounds(bounds)) return;
    const display = getDisplayForBounds(bounds);
    const workArea = display.workArea;
    const allDisplays = getAllDisplaysSafe();
    const sharedEdges = computeSharedDisplayEdges(display, allDisplays, bounds);

    if (windowMode === 'normal') {
      if (allowTopCollapse && !sharedEdges.top && bounds.y <= workArea.y + TOP_SNAP_THRESHOLD_PX) {
        normalBounds = captureSafeNormalBounds(bounds, { forceOffsetBelowSnap: true });
        setWindowMode('slimbar', { fromTopSnap: true, anchorBounds: bounds });
      } else {
        const snapped = computeEdgeSnapBounds(bounds, workArea, {
          thresholdPx: EDGE_SNAP_THRESHOLD_PX,
          snapTop: false,
          sharedEdges,
        });
        if (snapped) {
          const snappedRect = { x: snapped.x, y: snapped.y, width: snapped.width, height: snapped.height };
          applyWindowPosition(snapped.x, snapped.y);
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
        sharedEdges,
      });
      if (snapped) {
        applyWindowPosition(snapped.x, snapped.y);
      }
      const effectiveX = snapped ? snapped.x : bounds.x;
      const effectiveY = snapped ? snapped.y : bounds.y;
      slimbarBottomDocked =
        windowMode === 'slimbar' &&
        !sharedEdges.bottom &&
        effectiveY + bounds.height >= workArea.y + workArea.height - 2;
      slimbarRightDocked =
        windowMode === 'slimbar' &&
        !sharedEdges.right &&
        effectiveX + bounds.width >= workArea.x + workArea.width - 2;
    }
  }, debounceMs);
}

function getEffectivePinned() {
  return windowMode !== 'normal'
    ? (mainWindow && !mainWindow.isDestroyed() ? mainWindow.isAlwaysOnTop() : true)
    : isPinned;
}

function emitPinChange(pinned = getEffectivePinned()) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (!mainWindow.webContents || mainWindow.webContents.isDestroyed()) return;
  mainWindow.webContents.send('pin-changed', Boolean(pinned));
}

function setAlwaysOnTop(nextState) {
  const pinned = Boolean(nextState);
  if (windowMode === 'normal') {
    isPinned = pinned;
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setAlwaysOnTop(pinned, 'floating');
    emitPinChange(pinned);
  }
  rebuildTrayMenu();
  return pinned;
}

function toggleAlwaysOnTop() {
  return setAlwaysOnTop(!getEffectivePinned());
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
    emitPinChange();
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
  slimbarRightDocked = false;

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
  emitPinChange();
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
  const nextX = slimbarRightDocked
    ? Math.max(workArea.x, workArea.x + workArea.width - Math.round(curBounds.width))
    : Math.round(curBounds.x);
  let nextY = Math.round(curBounds.y);
  if (want && curBounds.y + nextHeight > workArea.y + workArea.height) {
    slimbarBottomDocked = true;
    nextY = Math.max(workArea.y, workArea.y + workArea.height - nextHeight);
  } else if (!want && slimbarBottomDocked) {
    nextY = Math.max(workArea.y, workArea.y + workArea.height - nextHeight);
  }
  if (
    Math.abs(curBounds.height - nextHeight) <= 1 &&
    Math.abs(curBounds.x - nextX) <= 1 &&
    Math.abs(curBounds.y - nextY) <= 1
  ) {
    return slimbarExpanded;
  }
  applyModeBoundsAndConstraints('slimbar', {
    x: Math.round(nextX),
    y: Math.round(nextY),
    width: Math.round(curBounds.width),
    height: Math.round(nextHeight),
  });
  return slimbarExpanded;
}

function quitApp() {
  isQuitting = true;
  clearTopSnapTimer();
  clearServerRestartTimer();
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
      label: serverDegradedError ? '重启本地电台服务 (服务异常)' : '重启本地电台服务',
      click: () => {
        manualRestartEmbeddedServer().catch((err) => {
          console.error('[ChrisFM-Desktop] Manual server restart failed:', err && err.message ? err.message : err);
        });
      },
    },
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
  activePort = port;
  const localOrigin = `http://${LOCAL_HOST}:${port}`;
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
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      backgroundThrottling: false,
    },
  });

  mainWindow.setMenu(null);

  // Manual resize constraint lock (strict 3:4 in normal, locked height in mini/slimbar).
  // Intentionally avoids native OS aspect-ratio lock which glitches on frameless Windows windows.
  mainWindow.on('will-resize', (event, newBounds, details) => {
    if (isApplyingBounds || !mainWindow || mainWindow.isDestroyed()) return;
    suppressProgrammaticEventUntil = 0;
    lastResizeAt = Date.now();
    clearTopSnapTimer();

    const curBounds = mainWindow.getBounds();
    const workArea = getDisplayWorkArea(curBounds);
    const edge = details && details.edge ? details.edge : '';
    const target = computeConstrainedResizeBounds(windowMode, curBounds, newBounds, edge, workArea);

    if (boundsEqual(newBounds, target)) return;

    event.preventDefault();
    if (!boundsEqual(curBounds, target)) {
      applyWindowBounds(target, { suppressCooldown: false });
    }
  });

  mainWindow.on('resized', () => {
    if (isApplyingBounds || Date.now() < suppressProgrammaticEventUntil || !mainWindow || mainWindow.isDestroyed()) return;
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
      let finalSlimbarBounds = curBounds;
      if (
        Math.abs(curBounds.height - lockedHeight) > 2 ||
        curBounds.width < minWidth - 2 ||
        curBounds.width > maxWidth + 2
      ) {
        const nextX = slimbarRightDocked
          ? Math.max(workArea.x, workArea.x + workArea.width - clampedWidth)
          : curBounds.x;
        finalSlimbarBounds = { ...curBounds, x: Math.round(nextX), width: clampedWidth, height: lockedHeight };
        applyWindowBounds(finalSlimbarBounds, { suppressCooldown: false });
      }
      const display = getDisplayForBounds(finalSlimbarBounds);
      const allDisplays = getAllDisplaysSafe();
      const sharedEdges = computeSharedDisplayEdges(display, allDisplays, finalSlimbarBounds);
      slimbarBottomDocked =
        !sharedEdges.bottom &&
        finalSlimbarBounds.y + finalSlimbarBounds.height >= workArea.y + workArea.height - 2;
      slimbarRightDocked =
        !sharedEdges.right &&
        finalSlimbarBounds.x + finalSlimbarBounds.width >= workArea.x + workArea.width - 2;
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
        applyWindowBounds({ ...curBounds, width: clampedWidth, height: lockedHeight }, { suppressCooldown: false });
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
      applyWindowBounds(finalBounds, { suppressCooldown: false });
    }

    if (finalBounds.y > workArea.y + TOP_SNAP_THRESHOLD_PX) {
      normalBounds = captureSafeNormalBounds(finalBounds);
    }
  });

  // On Windows/macOS, native `moved` fires on drag release, so `move` clears any pending snap
  // and never yanks/collapses mid-drag; keep conservative fallback only where native `moved` is absent.
  mainWindow.on('move', () => {
    if (isApplyingBounds || Date.now() < suppressProgrammaticEventUntil) return;
    clearTopSnapTimer();
    if (!SUPPORTS_NATIVE_MOVED_EVENT) {
      scheduleTopSnapCheck(MOVE_SNAP_DEBOUNCE_MS, { allowTopCollapse: false });
    }
  });

  mainWindow.on('moved', () => {
    if (isApplyingBounds || Date.now() < suppressProgrammaticEventUntil) return;
    scheduleTopSnapCheck(windowMode === 'normal' ? TOP_SNAP_DEBOUNCE_MS : EDGE_SNAP_DEBOUNCE_MS, {
      allowTopCollapse: true,
    });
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
    const trustedOrigin = getActiveLocalOrigin() || localOrigin;
    const loadedUrl = typeof mainWindow.webContents.getURL === 'function'
      ? mainWindow.webContents.getURL()
      : `${trustedOrigin}/`;
    if (!isTrustedLocalOriginUrl(loadedUrl, trustedOrigin)) {
      return;
    }
    console.log(`[ChrisFM-Desktop] Window loaded: ${trustedOrigin}/`);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('window-mode-changed', windowMode);
      if (windowMode === 'mini') {
        mainWindow.webContents.send('mini-mode-changed', true);
      }
      emitPinChange();
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalHttpUrl(url)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    const trustedOrigin = getActiveLocalOrigin() || localOrigin;
    if (!isTrustedLocalOriginUrl(url, trustedOrigin)) {
      event.preventDefault();
      if (isSafeExternalHttpUrl(url)) {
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
    isPinned = false;
    windowMode = 'normal';
    isMiniMode = false;
    slimbarExpanded = false;
    slimbarBottomDocked = false;
    slimbarRightDocked = false;
    normalBounds = null;
    preFloatPin = false;
    isApplyingBounds = false;
    suppressProgrammaticEventUntil = 0;
    suppressTopSnapUntil = 0;
    lastResizeAt = 0;
  });

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    console.error('[ChrisFM-Desktop] Renderer process gone:', details?.reason || 'unknown');
    if (isQuitting) return;
    const now = Date.now();
    rendererCrashTimestamps = rendererCrashTimestamps.filter((ts) => now - ts < 60_000);
    rendererCrashTimestamps.push(now);
    if (rendererCrashTimestamps.length > 3) {
      console.error('[ChrisFM-Desktop] Renderer crashed >3 times in 60s; stopping auto-reload.');
      return;
    }
    const delayMs = 400 * rendererCrashTimestamps.length;
    setTimeout(() => {
      if (isQuitting) return;
      if (mainWindow && !mainWindow.isDestroyed()) {
        const targetOrigin = getActiveLocalOrigin() || localOrigin;
        mainWindow.loadURL(`${targetOrigin}/`);
      } else if (activePort) {
        createMainWindow(activePort);
      }
    }, delayMs);
  });

  mainWindow.loadURL(`${getActiveLocalOrigin() || localOrigin}/`);
}

function registerPowerMonitor() {
  if (!powerMonitor || typeof powerMonitor.on !== 'function') return;
  powerMonitor.on('resume', () => {
    const payload = { resumedAt: Date.now() };
    ensureWindowOnValidDisplay();
    if (
      mainWindow &&
      !mainWindow.isDestroyed() &&
      mainWindow.webContents &&
      !mainWindow.webContents.isDestroyed()
    ) {
      mainWindow.webContents.send('power-resume', payload);
    }
    ensureEmbeddedServerAliveOnResume().catch((err) => {
      console.error('[ChrisFM-Desktop] Post-resume server check failed:', err && err.message ? err.message : err);
    });
  });
}

function registerIpcHandlers() {
  ipcMain.handle('win:minimize', (event) => {
    assertTrustedIpcEvent(event, 'win:minimize');
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.minimize();
    }
  });

  ipcMain.handle('win:close', (event) => {
    assertTrustedIpcEvent(event, 'win:close');
    handleWindowCloseRequest();
  });

  ipcMain.handle('win:toggle-pin', (event) => {
    assertTrustedIpcEvent(event, 'win:toggle-pin');
    return toggleAlwaysOnTop();
  });

  ipcMain.handle('win:set-mode', (event, mode) => {
    assertTrustedIpcEvent(event, 'win:set-mode');
    return setWindowMode(mode);
  });

  ipcMain.handle('win:get-mode', (event) => {
    assertTrustedIpcEvent(event, 'win:get-mode');
    return windowMode;
  });

  ipcMain.handle('win:set-mini', (event, enabled) => {
    assertTrustedIpcEvent(event, 'win:set-mini');
    return setMiniMode(Boolean(enabled));
  });

  ipcMain.handle('win:set-slimbar-expanded', (event, expanded) => {
    assertTrustedIpcEvent(event, 'win:set-slimbar-expanded');
    return setSlimbarExpanded(Boolean(expanded));
  });

  ipcMain.handle('win:set-exit-on-close', (event, enabled) => {
    assertTrustedIpcEvent(event, 'win:set-exit-on-close');
    exitOnClose = Boolean(enabled);
    return exitOnClose;
  });
}

// --- Application Lifecycle ---
if (gotSingleInstanceLock) {
  app.whenReady().then(async () => {
    registerIpcHandlers();
    registerPowerMonitor();
    registerScreenMonitor();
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

  app.on('before-quit', (event) => {
    isQuitting = true;
    clearTopSnapTimer();
    clearServerRestartTimer();
    if (!didCompleteShutdown && (serverProcess || stoppingServerPromise)) {
      event.preventDefault();
      Promise.resolve(stopEmbeddedServer())
        .catch(() => {})
        .finally(() => {
          didCompleteShutdown = true;
          app.quit();
        });
    }
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    if (serverProcess || activeStoppingPid) {
      stopEmbeddedServer({ forceSync: true });
    }
  });

  process.on('exit', () => {
    if (serverProcess || activeStoppingPid) {
      stopEmbeddedServer({ forceSync: true });
    }
  });

  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => {
      quitApp();
    });
  }
}

module.exports = {
  APP_USER_MODEL_ID,
  LOCAL_HOST,
  EDGE_SNAP_THRESHOLD_PX,
  SERVER_MAX_RESTARTS,
  SERVER_RESTART_BACKOFF_MS,
  SERVER_GRACEFUL_SHUTDOWN_TIMEOUT_MS,
  SUPPORTS_NATIVE_MOVED_EVENT,
  getActiveLocalOrigin,
  isTrustedLocalOriginUrl,
  isSafeExternalHttpUrl,
  isTrustedIpcEvent,
  computeSharedDisplayEdges,
  computeEdgeSnapBounds,
  findNearestDisplay,
  isRectVisibleOnDisplays,
  clampBoundsToWorkArea,
  applyBoundsWithDpiCheck,
  ensureWindowOnValidDisplay,
  startEmbeddedServer,
  stopEmbeddedServer,
  killProcessTree,
  handleEmbeddedServerCrash,
  attemptEmbeddedServerRecovery,
  ensureEmbeddedServerAliveOnResume,
  createMainWindow,
  registerIpcHandlers,
  registerPowerMonitor,
  registerScreenMonitor,
  scheduleTopSnapCheck,
  setWindowMode,
  setSlimbarExpanded,
  _getStateForTesting: () => ({
    activePort,
    isPinned,
    windowMode,
    normalBounds,
    slimbarExpanded,
    slimbarBottomDocked,
    slimbarRightDocked,
    isApplyingBounds,
    suppressProgrammaticEventUntil,
    serverRestartAttempts,
    serverDegradedError,
    isQuitting,
    exitOnClose,
    mainWindow,
    serverProcess,
  }),
  _setStateForTesting: (patch = {}) => {
    if ('activePort' in patch) activePort = patch.activePort;
    if ('isPinned' in patch) isPinned = patch.isPinned;
    if ('windowMode' in patch) windowMode = patch.windowMode;
    if ('normalBounds' in patch) normalBounds = patch.normalBounds;
    if ('slimbarExpanded' in patch) slimbarExpanded = patch.slimbarExpanded;
    if ('slimbarBottomDocked' in patch) slimbarBottomDocked = patch.slimbarBottomDocked;
    if ('slimbarRightDocked' in patch) slimbarRightDocked = patch.slimbarRightDocked;
    if ('serverRestartAttempts' in patch) serverRestartAttempts = patch.serverRestartAttempts;
    if ('serverStartedAt' in patch) serverStartedAt = patch.serverStartedAt;
    if ('serverDegradedError' in patch) serverDegradedError = patch.serverDegradedError;
    if ('isQuitting' in patch) isQuitting = patch.isQuitting;
    if ('mainWindow' in patch) mainWindow = patch.mainWindow;
    if ('serverProcess' in patch) serverProcess = patch.serverProcess;
    if ('tray' in patch) tray = patch.tray;
    if ('lastResizeAt' in patch) lastResizeAt = patch.lastResizeAt;
    if ('suppressTopSnapUntil' in patch) suppressTopSnapUntil = patch.suppressTopSnapUntil;
    if ('suppressProgrammaticEventUntil' in patch) suppressProgrammaticEventUntil = patch.suppressProgrammaticEventUntil;
  },
};
