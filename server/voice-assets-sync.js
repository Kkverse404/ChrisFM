/**
 * [INPUT]: 依赖 server/voice-assets.js 的清单导出/文件写入/无损并集合并原语与环境变量 CHRISFM_VOICE_SYNC_PEER
 * [OUTPUT]: 提供 getSyncPeerUrl、diffMissingEntries、syncWithPeer、scheduleAutoSync、initAutoSync 与 getSyncStatus
 * [POS]: ChrisFM 本机与私有内网云端（vps97）永久语音资产无损双向同步协调器，零外部依赖、单飞防重入、零索引覆写
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
const fs = require('fs');
const crypto = require('crypto');
const voiceAssets = require('./voice-assets');

const INSTANCE_ID = crypto.randomBytes(6).toString('hex');
const DEFAULT_SYNC_TIMEOUT_MS = 20000;
const DEFAULT_FILE_CONCURRENCY = 4;
const AUTO_SYNC_DEBOUNCE_MS = 5000;
const STARTUP_SYNC_DELAY_MS = 4000;
const SYNC_MERGE_BATCH_TRACKS = 150;
const SYNC_MERGE_BATCH_FEATURES = 20;
const VALID_SYNC_DIRECTIONS = new Set(['both', 'pull', 'push']);

let activeSyncPromise = null;
let autoSyncTimer = null;
let startupSyncTimer = null;
let lastSyncState = {
  at: 0,
  ok: null,
  pulledTracks: 0,
  pulledVersions: 0,
  pulledFeatures: 0,
  pulledFiles: 0,
  pushedTracks: 0,
  pushedVersions: 0,
  pushedFeatures: 0,
  pushedFiles: 0,
  error: '',
};

function getInstanceId() {
  return INSTANCE_ID;
}

function normalizePeerUrl(rawUrl) {
  const s = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  try {
    const parsed = new URL(s);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    if (!parsed.hostname) return '';
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function getSyncPeerUrl() {
  if (process.env.CHRISFM_VOICE_SYNC_ENABLED === '0') return '';
  return normalizePeerUrl(process.env.CHRISFM_VOICE_SYNC_PEER);
}

function getSyncStatus() {
  return {
    configured: Boolean(getSyncPeerUrl()),
    inProgress: Boolean(activeSyncPromise),
    instanceId: INSTANCE_ID,
    lastSync: { ...lastSyncState },
  };
}

function collectFilesFromManifestSubset(tracks, features) {
  const files = new Map();
  const addFile = (relPath) => {
    const rel = voiceAssets.normalizeRelAssetFile(relPath);
    if (!rel) return;
    const slash = rel.indexOf('/');
    if (slash <= 0) return;
    const bucket = rel.slice(0, slash);
    const filename = rel.slice(slash + 1);
    if ((bucket !== 'tracks' && bucket !== 'features') || !filename) return;
    if (!files.has(rel)) {
      files.set(rel, { bucket, filename, rel });
    }
  };

  for (const entry of Object.values(tracks || {})) {
    for (const v of Array.isArray(entry?.versions) ? entry.versions : []) {
      for (const p of Array.isArray(v?.parts) ? v.parts : []) {
        addFile(p?.file || p?.ttsUrl);
      }
    }
  }
  for (const entry of Object.values(features || {})) {
    for (const ch of Array.isArray(entry?.chapters) ? entry.chapters : []) {
      for (const p of Array.isArray(ch?.parts) ? ch.parts : []) {
        addFile(p?.file || p?.ttsUrl);
      }
    }
    for (const p of Array.isArray(entry?.closing?.parts) ? entry.closing.parts : []) {
      addFile(p?.file || p?.ttsUrl);
    }
  }
  return Array.from(files.values());
}

/**
 * Pure lossless set difference: items in `source` that `target` is missing or can upgrade.
 */
function diffMissingEntries(sourceManifest, targetManifest) {
  const srcTracks = (sourceManifest && sourceManifest.tracks) || {};
  const dstTracks = (targetManifest && targetManifest.tracks) || {};
  const srcFeatures = (sourceManifest && sourceManifest.features) || {};
  const dstFeatures = (targetManifest && targetManifest.features) || {};

  const tracks = {};
  for (const [key, srcEntry] of Object.entries(srcTracks)) {
    if (!srcEntry || !Array.isArray(srcEntry.versions) || !srcEntry.versions.length) continue;
    const dstEntry = dstTracks[key];
    if (!dstEntry || !Array.isArray(dstEntry.versions) || !dstEntry.versions.length) {
      tracks[key] = srcEntry;
      continue;
    }
    const maxVersions = srcEntry.isDiscovery ? voiceAssets.MAX_DISCOVERY_VERSIONS : voiceAssets.MAX_TRACK_VERSIONS;
    const missingVersions = [];
    for (const sv of srcEntry.versions) {
      if (!sv || !sv.hasAudio) continue;
      const dv = dstEntry.versions.find((v) => v && v.angle === sv.angle);
      if (dv) {
        if (!dv.hasAudio) missingVersions.push(sv);
      } else if (dstEntry.versions.length + missingVersions.length < maxVersions) {
        missingVersions.push(sv);
      }
    }
    if (missingVersions.length) {
      tracks[key] = { ...srcEntry, versions: missingVersions };
    }
  }

  const features = {};
  for (const [key, srcEntry] of Object.entries(srcFeatures)) {
    if (!srcEntry || srcEntry.complete !== true) continue;
    const dstEntry = dstFeatures[key];
    if (voiceAssets.isFeatureCandidateBetter(srcEntry, dstEntry)) {
      features[key] = srcEntry;
    }
  }

  const files = collectFilesFromManifestSubset(tracks, features);
  return { tracks, features, files };
}

async function fetchWithTimeout(fetchFn, url, options = {}, timeoutMs = DEFAULT_SYNC_TIMEOUT_MS) {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  if (timer && typeof timer.unref === 'function') timer.unref();
  try {
    return await fetchFn(url, {
      ...options,
      ...(controller ? { signal: controller.signal } : {}),
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function runPool(items, concurrency, worker) {
  if (!items.length) return [];
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return results;
}

async function runSyncOnce({
  peerUrl = '',
  direction = 'both',
  fetchFn = globalThis.fetch,
  timeoutMs = DEFAULT_SYNC_TIMEOUT_MS,
  concurrency = DEFAULT_FILE_CONCURRENCY,
} = {}) {
  const dir = VALID_SYNC_DIRECTIONS.has(direction) ? direction : 'both';
  const targetPeer = normalizePeerUrl(peerUrl) || getSyncPeerUrl();
  if (!targetPeer) {
    return {
      ok: false,
      configured: false,
      error: '未配置云端同步地址 CHRISFM_VOICE_SYNC_PEER',
      stats: voiceAssets.getAssetStats(),
    };
  }
  if (typeof fetchFn !== 'function') {
    throw new Error('fetch 不可用');
  }

  // 1) Fetch remote manifest
  const manifestRes = await fetchWithTimeout(
    fetchFn,
    `${targetPeer}/api/voice-assets/sync/manifest`,
    {
      method: 'GET',
      headers: { 'X-ChrisFM-Sync-Origin': INSTANCE_ID },
    },
    timeoutMs
  );
  if (!manifestRes.ok) {
    throw new Error(`远端清单拉取失败 (HTTP ${manifestRes.status})`);
  }
  const remoteManifest = await manifestRes.json();
  if (!remoteManifest || remoteManifest.ok === false) {
    throw new Error(remoteManifest?.error || '远端清单响应无效');
  }
  if (remoteManifest.instanceId && remoteManifest.instanceId === INSTANCE_ID) {
    throw new Error('检测到同步目标指向本机实例，已拦截回环同步');
  }

  const localManifest = voiceAssets.exportSyncManifest();

  let pulledTracks = 0;
  let pulledVersions = 0;
  let pulledFeatures = 0;
  let pulledFiles = 0;
  let pushedTracks = 0;
  let pushedVersions = 0;
  let pushedFeatures = 0;
  let pushedFiles = 0;
  let remoteStats = remoteManifest.stats || null;

  // 2) Pull missing entries from remote -> local
  if (dir === 'both' || dir === 'pull') {
    const pullDiff = diffMissingEntries(remoteManifest, localManifest);
    if (pullDiff.files.length) {
      await runPool(pullDiff.files, concurrency, async (item) => {
        const res = await fetchWithTimeout(
          fetchFn,
          `${targetPeer}/api/voice-assets/sync/file/${encodeURIComponent(item.bucket)}/${encodeURIComponent(item.filename)}`,
          {
            method: 'GET',
            headers: { 'X-ChrisFM-Sync-Origin': INSTANCE_ID },
          },
          timeoutMs
        );
        if (!res.ok) return;
        const arrBuf = await res.arrayBuffer();
        const saved = voiceAssets.writeSyncedAssetFile(item.bucket, item.filename, Buffer.from(arrBuf));
        if (saved.ok && !saved.existed) pulledFiles += 1;
      });
    }
    if (Object.keys(pullDiff.tracks).length || Object.keys(pullDiff.features).length) {
      const merged = voiceAssets.mergeSyncedAssets({
        tracks: pullDiff.tracks,
        features: pullDiff.features,
      });
      pulledTracks = merged.mergedTracks;
      pulledVersions = merged.mergedVersions;
      pulledFeatures = merged.mergedFeatures;
    }
  }

  // 3) Push missing entries from local -> remote
  if (dir === 'both' || dir === 'push') {
    const pushDiff = diffMissingEntries(localManifest, remoteManifest);
    if (pushDiff.files.length) {
      await runPool(pushDiff.files, concurrency, async (item) => {
        const absPath = voiceAssets.resolveAssetAbsPath(item.rel);
        if (!absPath || !fs.existsSync(absPath)) return;
        const buf = fs.readFileSync(absPath);
        const res = await fetchWithTimeout(
          fetchFn,
          `${targetPeer}/api/voice-assets/sync/file/${encodeURIComponent(item.bucket)}/${encodeURIComponent(item.filename)}`,
          {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/octet-stream',
              'X-ChrisFM-Sync-Origin': INSTANCE_ID,
            },
            body: buf,
          },
          timeoutMs
        );
        if (!res.ok) return;
        let data = null;
        try {
          data = await res.json();
        } catch {
          // ignore
        }
        if (!data || data.ok !== false) {
          if (!data?.existed) pushedFiles += 1;
        }
      });
    }
    const trackEntries = Object.entries(pushDiff.tracks);
    const featureEntries = Object.entries(pushDiff.features);
    if (trackEntries.length || featureEntries.length) {
      const batches = [];
      for (let i = 0; i < trackEntries.length; i += SYNC_MERGE_BATCH_TRACKS) {
        batches.push({ tracks: Object.fromEntries(trackEntries.slice(i, i + SYNC_MERGE_BATCH_TRACKS)), features: {} });
      }
      for (let i = 0; i < featureEntries.length; i += SYNC_MERGE_BATCH_FEATURES) {
        const featChunk = Object.fromEntries(featureEntries.slice(i, i + SYNC_MERGE_BATCH_FEATURES));
        if (i === 0 && batches.length === 1 && trackEntries.length <= SYNC_MERGE_BATCH_TRACKS) {
          batches[0].features = featChunk;
        } else {
          batches.push({ tracks: {}, features: featChunk });
        }
      }
      for (const batch of batches) {
        const mergeRes = await fetchWithTimeout(
          fetchFn,
          `${targetPeer}/api/voice-assets/sync/merge`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-ChrisFM-Sync-Origin': INSTANCE_ID,
            },
            body: JSON.stringify(batch),
          },
          timeoutMs
        );
        if (!mergeRes.ok) {
          throw new Error(`远端合并提交失败 (HTTP ${mergeRes.status})`);
        }
        const mergedRemote = await mergeRes.json();
        if (!mergedRemote || mergedRemote.ok === false) {
          throw new Error(mergedRemote?.error || '远端合并响应无效');
        }
        pushedTracks += Number(mergedRemote.mergedTracks) || 0;
        pushedVersions += Number(mergedRemote.mergedVersions) || 0;
        pushedFeatures += Number(mergedRemote.mergedFeatures) || 0;
        if (mergedRemote.stats) remoteStats = mergedRemote.stats;
      }
    }
  }

  const localStats = voiceAssets.getAssetStats();
  lastSyncState = {
    at: Date.now(),
    ok: true,
    pulledTracks,
    pulledVersions,
    pulledFeatures,
    pulledFiles,
    pushedTracks,
    pushedVersions,
    pushedFeatures,
    pushedFiles,
    error: '',
  };

  return {
    ok: true,
    configured: true,
    ...lastSyncState,
    stats: localStats,
    remoteStats,
  };
}

function syncWithPeer(opts = {}) {
  if (activeSyncPromise) return activeSyncPromise;
  const run = (async () => {
    try {
      return await runSyncOnce(opts);
    } catch (err) {
      const message = err?.name === 'AbortError' ? '连接云端超时' : String(err?.message || err || '同步失败');
      lastSyncState = {
        ...lastSyncState,
        at: Date.now(),
        ok: false,
        error: message,
      };
      return {
        ok: false,
        configured: Boolean(normalizePeerUrl(opts.peerUrl) || getSyncPeerUrl()),
        error: message,
        stats: voiceAssets.getAssetStats(),
      };
    }
  })();
  activeSyncPromise = run;
  run.finally(() => {
    if (activeSyncPromise === run) activeSyncPromise = null;
  });
  return run;
}

function isAutoSyncAllowed() {
  if (!getSyncPeerUrl()) return false;
  if (process.env.CHRISFM_DISABLE_BACKGROUND === '1') return false;
  if (process.env.NODE_ENV === 'test') return false;
  return true;
}

function scheduleAutoSync(reason = 'asset_saved', delayMs = AUTO_SYNC_DEBOUNCE_MS) {
  if (!isAutoSyncAllowed()) return false;
  if (autoSyncTimer) clearTimeout(autoSyncTimer);
  autoSyncTimer = setTimeout(() => {
    autoSyncTimer = null;
    if (!isAutoSyncAllowed()) return;
    syncWithPeer({ direction: 'both' }).then((res) => {
      if (res && res.ok && (res.pulledFiles || res.pushedFiles || res.pulledTracks || res.pushedTracks || res.pulledFeatures || res.pushedFeatures)) {
        console.log(
          `[ChrisFM VoiceSync] (${reason}) 完成: 拉回 ${res.pulledTracks}曲/${res.pulledFeatures}特辑(${res.pulledFiles}文件), 推送 ${res.pushedTracks}曲/${res.pushedFeatures}特辑(${res.pushedFiles}文件)`
        );
      }
    }).catch(() => {});
  }, Math.max(250, Number(delayMs) || AUTO_SYNC_DEBOUNCE_MS));
  if (typeof autoSyncTimer.unref === 'function') autoSyncTimer.unref();
  return true;
}

function initAutoSync() {
  voiceAssets.setOnAssetSavedHook(() => {
    scheduleAutoSync('asset_saved', AUTO_SYNC_DEBOUNCE_MS);
  });
  if (!isAutoSyncAllowed()) return false;
  if (startupSyncTimer) clearTimeout(startupSyncTimer);
  startupSyncTimer = setTimeout(() => {
    startupSyncTimer = null;
    if (!isAutoSyncAllowed()) return;
    syncWithPeer({ direction: 'both' }).then((res) => {
      if (res && res.ok) {
        if (res.pulledFiles || res.pushedFiles || res.pulledTracks || res.pushedTracks || res.pulledFeatures || res.pushedFeatures) {
          console.log(
            `[ChrisFM VoiceSync] 启动同步完成: 拉回 ${res.pulledTracks}曲/${res.pulledFeatures}特辑, 推送 ${res.pushedTracks}曲/${res.pushedFeatures}特辑`
          );
        }
      } else if (res && res.error) {
        console.warn(`[ChrisFM VoiceSync] 启动同步跳过: ${res.error}`);
      }
    }).catch(() => {});
  }, STARTUP_SYNC_DELAY_MS);
  if (typeof startupSyncTimer.unref === 'function') startupSyncTimer.unref();
  return true;
}

function stopAutoSync() {
  if (autoSyncTimer) {
    clearTimeout(autoSyncTimer);
    autoSyncTimer = null;
  }
  if (startupSyncTimer) {
    clearTimeout(startupSyncTimer);
    startupSyncTimer = null;
  }
}

function resetForTests() {
  stopAutoSync();
  activeSyncPromise = null;
  lastSyncState = {
    at: 0,
    ok: null,
    pulledTracks: 0,
    pulledVersions: 0,
    pulledFeatures: 0,
    pulledFiles: 0,
    pushedTracks: 0,
    pushedVersions: 0,
    pushedFeatures: 0,
    pushedFiles: 0,
    error: '',
  };
}

module.exports = {
  getInstanceId,
  normalizePeerUrl,
  getSyncPeerUrl,
  getSyncStatus,
  diffMissingEntries,
  syncWithPeer,
  scheduleAutoSync,
  initAutoSync,
  stopAutoSync,
  resetForTests,
};
