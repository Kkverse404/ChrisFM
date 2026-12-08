/**
 * [INPUT]: 依赖 Express Router、server/feature-service.js、server/state.js、server/radio-engine.js
 * [OUTPUT]: 提供 createFeatureRouter({ planService })，挂载 GET /api/feature、POST /api/feature/start、POST /api/feature/exit
 * [POS]: 深度特辑与主题长专场独立路由层，保持 server/index.js 精简
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

const express = require('express');
const state = require('../state');
const radioEngine = require('../radio-engine');
const featureService = require('../feature-service');

function createFeatureRouter({ planService = null } = {}) {
  const router = express.Router();

  router.get('/api/feature', (_req, res) => {
    res.json({ feature: featureService.getActiveSnapshot() });
  });

  router.post('/api/feature/start', async (req, res) => {
    try {
      const body = req.body || {};
      const result = await featureService.startFeature(
        {
          random: Boolean(body.random),
          kind: body.kind || '',
          id: body.id ?? null,
          query: body.query || '',
          seriesOption: body.seriesOption || null,
          nowPlaying: body.nowPlaying || radioEngine.getNowPlaying(),
        },
        { planService }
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
      let messages = state.getMessages();
      if (result.dj) {
        messages = state.appendMessage(result.dj);
        radioEngine.recordPacingOutcome({
          spoke: Boolean(result.dj.say),
          segmentType: result.dj.segmentType || 'cold_open',
          textLength: String(result.dj.say || '').length,
        });
      }

      res.json({
        feature: result.feature,
        tracks: result.tracks || [],
        dj: result.dj || null,
        host: result.host || null,
        messages,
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
      res.json({
        ended: true,
        featureId: result.featureId,
        tracks: result.tracks,
        readyBridges,
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  return router;
}

module.exports = { createFeatureRouter };
