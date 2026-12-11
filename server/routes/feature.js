/**
 * [INPUT]: 依赖 Express Router、server/feature-service.js、server/state.js、server/radio-engine.js、server/access.js、server/broadcast.js、server/hosts.js、server/brain.js、server/agent-memory.js
 * [OUTPUT]: 提供 createFeatureRouter({ planService })，挂载 GET /api/feature、POST /api/feature/start、POST /api/feature/exit
 * [POS]: 深度特辑与主题长专场独立路由层，保持 server/index.js 精简，并同步共享直播队列
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

const express = require('express');
const state = require('../state');
const radioEngine = require('../radio-engine');
const featureService = require('../feature-service');
const access = require('../access');
const broadcast = require('../broadcast');
const hosts = require('../hosts');
const brain = require('../brain');
const agentMemory = require('../agent-memory');

function buildFeatureBroadcast(dj, host) {
  if (!dj || !dj.say) return null;
  const partsList = Array.isArray(dj.parts) && dj.parts.length
    ? dj.parts.map((p) => (typeof p === 'string' ? p : String(p?.text || '').trim())).filter(Boolean)
    : [String(dj.say).trim()].filter(Boolean);
  const audioUrls = Array.isArray(dj.parts) && dj.parts.length
    ? dj.parts.map((p) => (typeof p === 'object' ? String(p?.ttsUrl || '').trim() : ''))
    : [String(dj.ttsUrl || '').trim()];
  if (!partsList.length) return null;
  const hostObj = host ? hosts.toPublicHost(hosts.getHost(host.id || host)) : null;
  const isEn = hostObj?.language ? hostObj.language === 'en' : undefined;
  const durationSec =
    typeof brain.estimateSpeechDurationSec === 'function'
      ? brain.estimateSpeechDurationSec(dj.say, { isEn, minSec: 5 })
      : Math.max(5, Math.ceil(String(dj.say).length / 4.2));
  return {
    kind: 'intro',
    segmentType: dj.segmentType || 'cold_open',
    host: hostObj,
    segmentTitle: dj.segmentTitle || '',
    text: String(dj.say).trim(),
    parts: partsList,
    audioUrls,
    skipAppendMessage: true,
    durationSec,
  };
}

function createFeatureRouter({ planService = null } = {}) {
  const router = express.Router();

  router.get('/api/feature', (_req, res) => {
    res.json({ feature: featureService.getActiveSnapshot() });
  });

  router.post('/api/feature/start', async (req, res) => {
    try {
      const body = req.body || {};
      const allowMusicologyNetwork =
        typeof body.allowMusicologyNetwork === 'boolean'
          ? body.allowMusicologyNetwork
          : process.env.NODE_ENV !== 'test' && process.env.CHRISFM_DISABLE_BACKGROUND !== '1';
      const result = await featureService.startFeature(
        {
          random: Boolean(body.random),
          kind: body.kind || '',
          id: body.id ?? null,
          query: body.query || '',
          seriesOption: body.seriesOption || null,
          nowPlaying: body.nowPlaying || radioEngine.getNowPlaying(),
        },
        { planService, allowMusicologyNetwork }
      );

      if (result.notFound) {
        return res.status(404).json({ error: result.message || '未找到对应专题资料', notFound: true });
      }
      if (result.aborted) {
        return res.json({ aborted: true, feature: null, tracks: [] });
      }

      const settings = state.getSettings();
      if (result.host?.id && settings.persona !== result.host.id) {
        state.updateSettings({ persona: result.host.id });
      }
      const hasPublicTracks = access.isPublicModeEnabled() && Array.isArray(result.tracks) && result.tracks.length > 0;
      const liveBroadcast = hasPublicTracks ? buildFeatureBroadcast(result.dj, result.host) : null;
      const handedBroadcastToLive = Boolean(hasPublicTracks && liveBroadcast);

      let messages = state.getMessages();
      if (result.dj) {
        messages = state.appendMessage(result.dj);
        if (!handedBroadcastToLive) {
          radioEngine.recordPacingOutcome({
            spoke: Boolean(result.dj.say),
            segmentType: result.dj.segmentType || 'cold_open',
            textLength: String(result.dj.say || '').length,
          });
          if (
            result.dj.say &&
            result.dj.segmentType !== 'silence' &&
            typeof agentMemory?.recordAiredBroadcast === 'function'
          ) {
            agentMemory.recordAiredBroadcast({
              text: result.dj.say,
              segmentTitle: result.dj.segmentTitle || '',
              segmentType: result.dj.segmentType || 'cold_open',
            });
          }
        }
      }

      if (hasPublicTracks) {
        broadcast.defaultBroadcast.syncFromAdminAction({
          tracks: result.tracks,
          broadcast: liveBroadcast,
          replaceCurrent: true,
          preserveHotlines: true,
        });
      }

      res.json({
        feature: result.feature,
        tracks: result.tracks || [],
        dj: result.dj || null,
        host: result.host || null,
        readyBridges: result.readyBridges || [],
        returnTracks: result.returnTracks || [],
        cachedFeature: Boolean(result.cachedFeature),
        messages,
        ...(access.isPublicModeEnabled()
          ? { live: broadcast.defaultBroadcast.getSnapshot(Date.now(), { isListener: false }) }
          : {}),
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/api/feature/exit', async (req, res) => {
    try {
      const body = req.body || {};
      const result = await featureService.exitFeature({
        queueIds: Array.isArray(body.queueIds) ? body.queueIds : [],
        planService,
      });
      const settings = state.getSettings();
      const weather = radioEngine.getCachedWeather(settings);
      let readyBridges = {};
      if (result.tracks.length && body.nowPlaying?.id) {
        const prep = radioEngine.prepareBridgesForQueue({
          tracks: [body.nowPlaying, ...result.tracks],
          startIndex: 0,
          settings,
          weather,
        });
        readyBridges = prep.ready || {};
      }

      if (access.isPublicModeEnabled() && Array.isArray(result.tracks) && result.tracks.length) {
        broadcast.defaultBroadcast.syncFromAdminAction({
          tracks: result.tracks,
          broadcast: null,
          replaceCurrent: false,
          preserveHotlines: true,
        });
      }

      res.json({
        ended: true,
        featureId: result.featureId,
        tracks: result.tracks,
        readyBridges,
        ...(access.isPublicModeEnabled()
          ? { live: broadcast.defaultBroadcast.getSnapshot(Date.now(), { isListener: false }) }
          : {}),
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  return router;
}

module.exports = { createFeatureRouter };
