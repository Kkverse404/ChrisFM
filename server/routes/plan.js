/**
 * [INPUT]: 依赖 Express Router、server/plan-service.js、server/feature-service.js、server/state.js、server/radio-engine.js
 * [OUTPUT]: 提供 createPlanRouter({ planService, featureService })，挂载 GET /api/plan、POST /api/plan/generate、POST /api/plan/slots/:id/reroll、POST /api/plan/slots/:id/listen
 * [POS]: 24 小时今日节目表独立路由层，保持 server/index.js 精简
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

const express = require('express');
const state = require('../state');
const radioEngine = require('../radio-engine');

function createPlanRouter({ planService, featureService = null } = {}) {
  const router = express.Router();

  router.get('/api/plan', async (_req, res) => {
    try {
      const existing = state.getPlan();
      if (planService.isPlanValidForToday(existing)) {
        return res.json({ plan: existing, status: 'ready' });
      }
      // Kick off silent background generation if not already running and songs exist
      if (state.getSongs().length > 0 && process.env.CHRISFM_DISABLE_BACKGROUND !== '1') {
        planService.ensureToday().catch(() => {});
        return res.json({ plan: existing, status: 'generating' });
      }
      return res.json({ plan: existing, status: 'empty' });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/api/plan/generate', async (req, res) => {
    try {
      const dayTone = String(req.body?.dayTone || '').trim();
      const plan = await planService.generateDay({ dayTone });
      res.json({ plan });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/api/plan/slots/:id/reroll', async (req, res) => {
    try {
      const result = await planService.rerollSlot(req.params.id);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/api/plan/slots/:id/listen', async (req, res) => {
    try {
      const body = req.body || {};
      const featureEnded = featureService ? featureService.endActive('preempted') : { ended: false };
      radioEngine.recordManualTune();

      const result = await planService.listenSlot(req.params.id, {
        queueIds: Array.isArray(body.queueIds) ? body.queueIds : [],
      });

      const settings = state.getSettings();
      if (result.host?.id && settings.persona !== result.host.id) {
        state.updateSettings({ persona: result.host.id });
      }

      const messages = state.appendMessage(result.dj);
      radioEngine.recordPacingOutcome({
        spoke: Boolean(result.dj.say),
        segmentType: result.dj.segmentType,
        textLength: String(result.dj.say || '').length,
      });

      let readyBridges = {};
      if (result.tracks.length) {
        const weather = radioEngine.getCachedWeather(settings);
        const prep = radioEngine.prepareBridgesForQueue({
          tracks: result.tracks,
          startIndex: 0,
          settings,
          weather,
        });
        readyBridges = prep.ready || {};
      }

      res.json({
        slot: result.slot,
        dj: result.dj,
        tracks: result.tracks,
        host: result.host,
        readyBridges,
        messages,
        ...(featureEnded.ended ? { featureEnded } : {}),
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  return router;
}

module.exports = { createPlanRouter };
