/**
 * [INPUT]: 依赖浏览器 Web Audio API（AudioContext/GainNode/AnalyserNode/BiquadFilterNode）与 HTMLMediaElement（musicEl/ttsEl）
 * [OUTPUT]: 提供 window.ChrisAudioGraph.init(musicEl, ttsEl)，暴露独立双增益链路（musicFadeGain -> musicGain）及音量/包络/能量读取接口
 * [POS]: 前端音频图谱底层，隔离淡入淡出包络与人声压低通道，确保两者永不相互覆盖
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 *
 *   musicEl -> musicFadeGain -> musicGain -> musicAnalyser -> destination
 *                                               \-> lowpass(160Hz) -> bass analyser -> silent sink
 *   ttsEl   -> voiceGain -> voiceAnalyser -> destination
 *                              \-> bandpass(voice) -> voice-band analyser -> silent sink
 */
(function (globalScope) {
  const SOURCE_CACHE = new WeakMap();
  const ENERGY_ATTACK_SEC = 0.045;
  const ENERGY_RELEASE_SEC = 0.22;
  const ENERGY_STOP_RELEASE_SEC = 0.08;

  let graph = null; // Long-lived routing state (survives controller.destroy()).
  let controller = null;

  function clamp01(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return 0;
    return Math.max(0, Math.min(1, n));
  }

  function nowMs() {
    return typeof performance !== 'undefined' ? performance.now() : Date.now();
  }

  function isSameOriginSrc(el) {
    const src = el && (el.currentSrc || el.src);
    if (!src) return true;
    try {
      const base = globalScope.location ? globalScope.location.href : undefined;
      const url = new URL(src, base);
      if (url.protocol === 'blob:' || url.protocol === 'data:') return true;
      return !globalScope.location || url.origin === globalScope.location.origin || Boolean(el.crossOrigin);
    } catch {
      return true;
    }
  }

  function isNativeMediaPlaybackOnly() {
    const nav = globalScope && globalScope.navigator;
    if (!nav) return false;
    const ua = String(nav.userAgent || '');
    const platform = String(nav.platform || '');
    const maxTouch = Number(nav.maxTouchPoints) || 0;
    const isIOS = /iP(?:hone|od|ad)/i.test(ua) || (platform === 'MacIntel' && maxTouch > 1);
    const isWeChat = /MicroMessenger/i.test(ua);
    const isIOSWKWebView = Boolean(
      isIOS && globalScope && globalScope.webkit && globalScope.webkit.messageHandlers
    );
    return isIOS || isWeChat || isIOSWKWebView;
  }

  function holdParamAtTime(param, t) {
    if (!param) return;
    if (typeof param.cancelAndHoldAtTime === 'function') {
      try {
        param.cancelAndHoldAtTime(t);
        return;
      } catch {}
    }
    const current = param.value;
    param.cancelScheduledValues(t);
    param.setValueAtTime(current, t);
  }

  function createAudioContext() {
    if (isNativeMediaPlaybackOnly()) return null;
    const AC = globalScope.AudioContext || globalScope.webkitAudioContext;
    if (typeof AC !== 'function') return null;
    try {
      return new AC({ latencyHint: 'playback' });
    } catch {
      try {
        return new AC();
      } catch {
        return null;
      }
    }
  }

  function makeChannel(el, filterSetup, { hasFadeStage = false, nativeOnly = false } = {}) {
    const initVol = clamp01(el ? el.volume : 1);
    return {
      el,
      volume: initVol,
      targetVolume: initVol,
      targetVolumeEndMs: 0,
      fade: 1,
      targetFade: 1,
      targetFadeEndMs: 0,
      hasFadeStage: Boolean(hasFadeStage),
      nativeOnly: Boolean(nativeOnly),
      expectedElVolume: el ? el.volume : 1,
      routed: false,
      fadeGain: null,
      gain: null,
      analyser: null,
      bandAnalyser: null,
      buf: null,
      smoothed: 0,
      lastSampleTs: 0,
      fallbackRamp: null,
      fallbackFadeRamp: null,
      filterSetup,
    };
  }

  function effectiveFallbackVolume(ch) {
    return clamp01(ch.volume * (ch.hasFadeStage ? ch.fade : 1));
  }

  // Every write we make is remembered so the volumechange shim can tell our own writes
  // (and `muted` toggles, which leave volume untouched) apart from legacy direct writes.
  function writeElVolume(ch, v) {
    if (!ch.el) return;
    ch.expectedElVolume = v;
    if (ch.el.volume === v) return;
    try {
      ch.el.volume = v;
      ch.expectedElVolume = ch.el.volume;
    } catch {}
  }

  function cancelFallbackRamp(ch) {
    if (ch.fallbackRamp) {
      clearInterval(ch.fallbackRamp);
      ch.fallbackRamp = null;
    }
  }

  function cancelFallbackFadeRamp(ch) {
    if (ch.fallbackFadeRamp) {
      clearInterval(ch.fallbackFadeRamp);
      ch.fallbackFadeRamp = null;
    }
  }

  function routeChannel(g, ch) {
    if (!ch.el || ch.routed || ch.nativeOnly || g.nativeOnly || !g.ctx || g.ctx.state !== 'running') return false;
    if (!isSameOriginSrc(ch.el)) return false;
    try {
      let source = SOURCE_CACHE.get(ch.el);
      if (source && source.context && source.context !== g.ctx) {
        source = null;
      }
      if (!source) {
        source = g.ctx.createMediaElementSource(ch.el);
        SOURCE_CACHE.set(ch.el, source);
      }
      const fadeGain = ch.hasFadeStage ? g.ctx.createGain() : null;
      const gain = g.ctx.createGain();
      const analyser = g.ctx.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.55;

      const filter = g.ctx.createBiquadFilter();
      ch.filterSetup(filter);
      const bandAnalyser = g.ctx.createAnalyser();
      bandAnalyser.fftSize = 1024;
      bandAnalyser.smoothingTimeConstant = 0;

      if (fadeGain) {
        source.connect(fadeGain);
        fadeGain.connect(gain);
      } else {
        source.connect(gain);
      }
      gain.connect(analyser);
      analyser.connect(g.ctx.destination);
      analyser.connect(filter);
      filter.connect(bandAnalyser);
      bandAnalyser.connect(g.sink);

      const now = nowMs();
      const remainingFadeSec = ch.targetFadeEndMs > now ? (ch.targetFadeEndMs - now) / 1000 : 0;
      const remainingVolSec = ch.targetVolumeEndMs > now ? (ch.targetVolumeEndMs - now) / 1000 : 0;
      cancelFallbackRamp(ch);
      cancelFallbackFadeRamp(ch);

      const t = g.ctx.currentTime;
      if (fadeGain) {
        const curFade = clamp01(ch.fade);
        const goalFade = clamp01(ch.targetFade);
        fadeGain.gain.value = curFade;
        fadeGain.gain.setValueAtTime(curFade, t);
        if (remainingFadeSec > 0.01 && Math.abs(goalFade - curFade) >= 0.004) {
          fadeGain.gain.linearRampToValueAtTime(goalFade, t + remainingFadeSec);
          ch.fade = goalFade;
        } else {
          fadeGain.gain.value = goalFade;
          fadeGain.gain.setValueAtTime(goalFade, t);
          ch.fade = goalFade;
          ch.targetFadeEndMs = 0;
        }
      }
      const curVol = clamp01(ch.volume);
      const goalVol = clamp01(ch.targetVolume);
      gain.gain.value = curVol;
      gain.gain.setValueAtTime(curVol, t);
      if (remainingVolSec > 0.01 && Math.abs(goalVol - curVol) >= 0.004) {
        gain.gain.setTargetAtTime(goalVol, t, Math.max(0.02, remainingVolSec / 3));
        ch.volume = goalVol;
      } else {
        gain.gain.value = goalVol;
        gain.gain.setValueAtTime(goalVol, t);
        ch.volume = goalVol;
        ch.targetVolumeEndMs = 0;
      }

      ch.fadeGain = fadeGain;
      ch.gain = gain;
      ch.analyser = analyser;
      ch.bandAnalyser = bandAnalyser;
      ch.buf = new Float32Array(bandAnalyser.fftSize);
      ch.routed = true;
      writeElVolume(ch, 1);
      return true;
    } catch (err) {
      if (typeof console !== 'undefined') console.warn('[ChrisAudioGraph] routing failed, using el.volume', err);
      return false;
    }
  }

  function setChannelVolume(g, ch, v) {
    const vol = clamp01(v);
    ch.volume = vol;
    ch.targetVolume = vol;
    ch.targetVolumeEndMs = 0;
    cancelFallbackRamp(ch);
    if (ch.routed) {
      const t = g.ctx.currentTime;
      holdParamAtTime(ch.gain.gain, t);
      ch.gain.gain.setValueAtTime(vol, t);
      writeElVolume(ch, 1);
    } else {
      writeElVolume(ch, effectiveFallbackVolume(ch));
    }
  }

  function rampChannelVolume(g, ch, target, durationSec) {
    const vol = clamp01(target);
    const dur = Math.max(0, Number(durationSec) || 0);
    const startVol = ch.volume;
    ch.targetVolume = vol;
    ch.targetVolumeEndMs = dur > 0 ? nowMs() + dur * 1000 : 0;
    cancelFallbackRamp(ch);
    if (ch.routed) {
      ch.volume = vol;
      const t = g.ctx.currentTime;
      const param = ch.gain.gain;
      holdParamAtTime(param, t);
      if (dur <= 0) {
        param.setValueAtTime(vol, t);
        ch.targetVolumeEndMs = 0;
      } else {
        // Audio-clock driven: recovers even when rAF is paused or the window is hidden.
        param.setTargetAtTime(vol, t, Math.max(0.02, dur / 3));
      }
      writeElVolume(ch, 1);
      return;
    }
    if (!ch.el) {
      ch.volume = vol;
      ch.targetVolumeEndMs = 0;
      return;
    }
    // Fallback: timer-driven ramp mutating only `ch.volume`, preserving `ch.fade` independently.
    if (dur <= 0 || Math.abs(startVol - vol) < 0.004) {
      ch.volume = vol;
      ch.targetVolumeEndMs = 0;
      writeElVolume(ch, effectiveFallbackVolume(ch));
      return;
    }
    const t0 = nowMs();
    const durMs = dur * 1000;
    ch.volume = startVol;
    ch.fallbackRamp = setInterval(() => {
      const p = Math.min(1, (nowMs() - t0) / durMs);
      const eased = 1 - Math.pow(1 - p, 3);
      ch.volume = clamp01(startVol + (vol - startVol) * eased);
      writeElVolume(ch, effectiveFallbackVolume(ch));
      if (p >= 1) {
        ch.volume = vol;
        ch.targetVolume = vol;
        ch.targetVolumeEndMs = 0;
        writeElVolume(ch, effectiveFallbackVolume(ch));
        cancelFallbackRamp(ch);
      }
    }, 30);
  }

  function setChannelFade(g, ch, v) {
    const fade = clamp01(v);
    ch.fade = fade;
    ch.targetFade = fade;
    ch.targetFadeEndMs = 0;
    cancelFallbackFadeRamp(ch);
    if (ch.routed && ch.fadeGain) {
      const t = g.ctx.currentTime;
      holdParamAtTime(ch.fadeGain.gain, t);
      ch.fadeGain.gain.setValueAtTime(fade, t);
      writeElVolume(ch, 1);
    } else if (!ch.routed) {
      writeElVolume(ch, effectiveFallbackVolume(ch));
    }
  }

  function rampChannelFade(g, ch, target, durationSec) {
    const fade = clamp01(target);
    const dur = Math.max(0, Number(durationSec) || 0);
    const startFade = ch.fade;
    ch.targetFade = fade;
    ch.targetFadeEndMs = dur > 0 ? nowMs() + dur * 1000 : 0;
    cancelFallbackFadeRamp(ch);
    if (ch.routed && ch.fadeGain) {
      ch.fade = fade;
      const t = g.ctx.currentTime;
      const param = ch.fadeGain.gain;
      holdParamAtTime(param, t);
      if (dur <= 0) {
        param.setValueAtTime(fade, t);
        ch.targetFadeEndMs = 0;
      } else {
        param.linearRampToValueAtTime(fade, t + dur);
      }
      writeElVolume(ch, 1);
      return;
    }
    if (!ch.el) {
      ch.fade = fade;
      ch.targetFadeEndMs = 0;
      return;
    }
    if (dur <= 0 || Math.abs(startFade - fade) < 0.004) {
      ch.fade = fade;
      ch.targetFadeEndMs = 0;
      writeElVolume(ch, effectiveFallbackVolume(ch));
      return;
    }
    const t0 = nowMs();
    const durMs = dur * 1000;
    ch.fade = startFade;
    ch.fallbackFadeRamp = setInterval(() => {
      const p = Math.min(1, (nowMs() - t0) / durMs);
      ch.fade = clamp01(startFade + (fade - startFade) * p);
      writeElVolume(ch, effectiveFallbackVolume(ch));
      if (p >= 1) {
        ch.fade = fade;
        ch.targetFade = fade;
        ch.targetFadeEndMs = 0;
        writeElVolume(ch, effectiveFallbackVolume(ch));
        cancelFallbackFadeRamp(ch);
      }
    }, 30);
  }

  function readEnergy(g, ch, gainK) {
    const el = ch.el;
    const ts = nowMs();
    const dt = ch.lastSampleTs ? Math.min(0.5, Math.max(0.001, (ts - ch.lastSampleTs) / 1000)) : 0.016;
    ch.lastSampleTs = ts;

    let level = 0;
    const ctxRunning = Boolean(g.ctx && g.ctx.state === 'running');
    const live = ctxRunning && ch.routed && el && !el.paused && !el.ended && !el.muted;
    if (live) {
      const buf = ch.buf;
      if (typeof ch.bandAnalyser.getFloatTimeDomainData === 'function') {
        ch.bandAnalyser.getFloatTimeDomainData(buf);
      } else {
        const bytes = new Uint8Array(buf.length);
        ch.bandAnalyser.getByteTimeDomainData(bytes);
        for (let i = 0; i < bytes.length; i++) buf[i] = (bytes[i] - 128) / 128;
      }
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      const rms = Math.sqrt(sum / buf.length);
      level = rms < 0.0015 ? 0 : 1 - Math.exp(-rms * gainK);
    }

    const tau = level > ch.smoothed ? ENERGY_ATTACK_SEC : live ? ENERGY_RELEASE_SEC : ENERGY_STOP_RELEASE_SEC;
    ch.smoothed += (level - ch.smoothed) * (1 - Math.exp(-dt / tau));
    if (ch.smoothed < 0.002) ch.smoothed = 0;
    return clamp01(ch.smoothed);
  }

  function buildGraph(musicEl, ttsEl) {
    const nativeOnly = isNativeMediaPlaybackOnly();
    const g = {
      nativeOnly,
      ctx: nativeOnly ? null : createAudioContext(),
      sink: null,
      music: makeChannel(
        musicEl,
        (f) => {
          f.type = 'lowpass';
          f.frequency.value = 160;
          f.Q.value = 0.7;
        },
        { hasFadeStage: true, nativeOnly }
      ),
      voice: makeChannel(
        ttsEl,
        (f) => {
          f.type = 'bandpass';
          f.frequency.value = 1100;
          f.Q.value = 0.6;
        },
        { nativeOnly }
      ),
    };
    if (g.ctx) {
      try {
        // Analyser side-taps must be pulled by the graph; a muted sink keeps them alive.
        g.sink = g.ctx.createGain();
        g.sink.gain.value = 0;
        g.sink.connect(g.ctx.destination);
      } catch {
        g.ctx = null;
      }
    }
    return g;
  }

  function isChannelRoutingComplete(ch) {
    return !ch.el || ch.routed || ch.nativeOnly;
  }

  function isAllRouted(g) {
    return isChannelRoutingComplete(g.music) && isChannelRoutingComplete(g.voice);
  }

  function tryRouteAll(g) {
    if (!g.ctx || g.ctx.state !== 'running') return false;
    routeChannel(g, g.music);
    routeChannel(g, g.voice);
    return isAllRouted(g);
  }

  function createController(g) {
    let destroyed = false;
    const listeners = [];
    const gestureListeners = [];

    function listen(target, type, fn, opts) {
      if (!target || typeof target.addEventListener !== 'function') return;
      target.addEventListener(type, fn, opts);
      listeners.push(() => target.removeEventListener(type, fn, opts));
    }

    function listenGesture(target, type, fn, opts) {
      if (!target || typeof target.addEventListener !== 'function') return;
      target.addEventListener(type, fn, opts);
      gestureListeners.push(() => target.removeEventListener(type, fn, opts));
    }

    function clearGestureListeners() {
      while (gestureListeners.length) gestureListeners.pop()();
    }

    function routeAndCleanup() {
      if (tryRouteAll(g)) {
        clearGestureListeners();
      }
    }

    function resume() {
      if (destroyed || g.nativeOnly || !g.ctx) return Promise.resolve(false);
      if (g.ctx.state === 'running') {
        routeAndCleanup();
        return Promise.resolve(true);
      }
      if (g.ctx.state === 'closed') return Promise.resolve(false);
      let pending;
      try {
        pending = g.ctx.resume();
      } catch {
        return Promise.resolve(false);
      }
      return Promise.resolve(pending)
        .then(() => {
          routeAndCleanup();
          return g.ctx.state === 'running';
        })
        .catch(() => false);
    }

    const onGesture = () => {
      resume();
    };
    const onVolumeChange = (ch) => () => {
      const v = clamp01(ch.el.volume);
      if (v === ch.expectedElVolume) return; // our own write, or a `muted` toggle
      // Legacy code wrote el.volume directly: honour it on the gain node.
      if (ch.routed) {
        setChannelVolume(g, ch, v);
      } else {
        cancelFallbackRamp(ch);
        ch.volume = v;
        ch.targetVolume = v;
        ch.targetVolumeEndMs = 0;
        ch.expectedElVolume = v;
      }
    };

    if (typeof document !== 'undefined' && !g.nativeOnly && g.ctx && !isAllRouted(g)) {
      listenGesture(document, 'pointerdown', onGesture, { capture: true, passive: true });
      listenGesture(document, 'keydown', onGesture, { capture: true, passive: true });
      listenGesture(document, 'touchend', onGesture, { capture: true, passive: true });
    }
    for (const ch of [g.music, g.voice]) {
      if (!ch.el) continue;
      if (!g.nativeOnly && g.ctx) {
        listen(ch.el, 'play', onGesture);
        listen(ch.el, 'playing', onGesture);
      }
      listen(ch.el, 'volumechange', onVolumeChange(ch));
    }
    if (g.ctx) {
      listen(g.ctx, 'statechange', () => {
        if (g.ctx.state === 'running') {
          routeAndCleanup();
          return;
        }
        // Interrupted while audio plays (device change, OS sleep): try to recover right away.
        const playing = [g.music, g.voice].some((ch) => ch.routed && ch.el && !ch.el.paused);
        if (playing && g.ctx.state !== 'closed') resume();
      });
      if (typeof document !== 'undefined') {
        listen(document, 'visibilitychange', () => {
          if (document.hidden || g.ctx.state === 'running' || g.ctx.state === 'closed') return;
          const playing = [g.music, g.voice].some((ch) => ch.el && !ch.el.paused && !ch.el.ended);
          if (playing) resume();
        });
      }
    }

    routeAndCleanup();

    const api = {
      get musicFadeGain() {
        return g.music.fadeGain;
      },
      get musicGain() {
        return g.music.gain;
      },
      get voiceGain() {
        return g.voice.gain;
      },
      get musicAnalyser() {
        return g.music.analyser;
      },
      get voiceAnalyser() {
        return g.voice.analyser;
      },
      resume,
      setMusicVolume(v) {
        setChannelVolume(g, g.music, v);
      },
      setMusicFade(v) {
        setChannelFade(g, g.music, v);
      },
      setVoiceVolume(v) {
        setChannelVolume(g, g.voice, v);
      },
      rampMusicVolume(target, durationSec) {
        rampChannelVolume(g, g.music, target, durationSec);
      },
      rampMusicFade(target, durationSec) {
        rampChannelFade(g, g.music, target, durationSec);
      },
      rampVoiceVolume(target, durationSec) {
        rampChannelVolume(g, g.voice, target, durationSec);
      },
      getMusicVolume() {
        return g.music.volume;
      },
      getMusicFade() {
        return g.music.fade;
      },
      getVoiceVolume() {
        return g.voice.volume;
      },
      getMusicEnergy() {
        return readEnergy(g, g.music, 5.5);
      },
      getVoiceEnergy() {
        return readEnergy(g, g.voice, 7);
      },
      isNativeOnly() {
        return Boolean(g.nativeOnly);
      },
      isActive() {
        return Boolean(g.ctx && g.ctx.state === 'running' && (g.music.routed || g.voice.routed));
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        clearGestureListeners();
        while (listeners.length) listeners.pop()();
        cancelFallbackRamp(g.music);
        cancelFallbackFadeRamp(g.music);
        cancelFallbackRamp(g.voice);
        cancelFallbackFadeRamp(g.voice);
        // Routing stays alive: an element bound to a MediaElementSource can never be
        // unbound, so closing the context would silence it permanently.
        if (controller === api) controller = null;
      },
    };
    return api;
  }

  function init(musicEl, ttsEl) {
    if (controller) return controller;
    const sameEls =
      graph &&
      (!musicEl || graph.music.el === musicEl) &&
      (!ttsEl || graph.voice.el === ttsEl);
    if (!sameEls) graph = buildGraph(musicEl || null, ttsEl || null);
    controller = createController(graph);
    return controller;
  }

  const ChrisAudioGraph = { init, isNativeMediaPlaybackOnly };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = ChrisAudioGraph;
  }
  if (globalScope) {
    globalScope.ChrisAudioGraph = ChrisAudioGraph;
  }
})(typeof window !== 'undefined' ? window : globalThis);
