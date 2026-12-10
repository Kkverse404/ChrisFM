/**
 * [INPUT]: 依赖 Express Router、server/plan-service.js、server/feature-service.js、server/state.js、server/radio-engine.js、server/access.js、server/broadcast.js、server/hosts.js、server/brain.js、server/agent-memory.js
 * [OUTPUT]: 提供 createPlanRouter({ planService, featureService, onSlotListen })，挂载 GET /api/plan、POST /api/plan/generate、POST /api/plan/slots/:id/reroll、POST /api/plan/slots/:id/listen
 * [POS]: 24 小时今日节目表独立路由层，保持 server/index.js 精简，严格遵守公网只读缓存与共享直播同步
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

const express = require('express');
const state = require('../state');
const radioEngine = require('../radio-engine');
const access = require('../access');
const broadcast = require('../broadcast');
const hosts = require('../hosts');
const brain = require('../brain');
const agentMemory = require('../agent-memory');

function buildBroadcastFromDj(dj, host) {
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

function createPlanRouter({ planService, featureService = null, onSlotListen = null } = {}) {
  const router = express.Router();

  router.get('/api/plan', async (req, res) => {
    try {
      const existing = state.getPlan();
      const settings = state.getSettings();
      if (planService.isPlanValidForToday(existing, undefined, { djLanguage: settings.djLanguage })) {
        return res.json({ plan: existing, status: 'ready' });
      }
      const ctx = req.clientCtx || access.resolveClientContext(req);
      const isListener = ctx.publicMode && ctx.role !== 'admin';
      // Public listeners and zero-idle public mode strictly read cache only (zero background LLM/weather spend)
      if (isListener || radioEngine.isPublicModeIdle()) {
        return res.json({ plan: existing, status: existing ? 'stale' : 'empty' });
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
      if (typeof onSlotListen === 'function') {
        onSlotListen(req.params.id);
      }
      const featureEnded = featureService ? featureService.endActive('preempted') : { ended: false };
      radioEngine.recordManualTune();

      const result = await planService.listenSlot(req.params.id, {
        queueIds: Array.isArray(body.queueIds) ? body.queueIds : [],
      });

      const settings = state.getSettings();
      const activeLang = hosts.normalizeLanguage(settings.djLanguage);
      const resHostObj = result.host?.id ? hosts.getHost(result.host.id) : null;
      if (
        resHostObj &&
        hosts.normalizeLanguage(resHostObj.language) === activeLang &&
        settings.persona !== resHostObj.id
      ) {
        state.updateSettings({ persona: resHostObj.id });
      }

      const hasPublicTracks = access.isPublicModeEnabled() && Array.isArray(result.tracks) && result.tracks.length > 0;
      const liveBroadcast = hasPublicTracks ? buildBroadcastFromDj(result.dj, result.host) : null;
      const handedBroadcastToLive = Boolean(hasPublicTracks && liveBroadcast);

      const messages = state.appendMessage(result.dj);
      if (!handedBroadcastToLive) {
        radioEngine.recordPacingOutcome({
          spoke: Boolean(result.dj.say),
          segmentType: result.dj.segmentType,
          textLength: String(result.dj.say || '').length,
        });
        if (
          result.dj?.say &&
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

      if (hasPublicTracks) {
        broadcast.defaultBroadcast.syncFromAdminAction({
          tracks: result.tracks,
          broadcast: liveBroadcast,
          replaceCurrent: true,
          preserveHotlines: true,
        });
      }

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

module.exports = { createPlanRouter };
