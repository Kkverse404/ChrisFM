/**
 * [INPUT]: 依赖 public/audio-graph.js 暴露的双增益控制接口（setMusicFade/rampMusicFade）及定时器原语
 * [OUTPUT]: 提供 window.ChrisPlaybackDirector（含 DUCK_RATIO、DUCK_IN_SEC、DUCK_OUT_SEC、FADE_OUT_SEC、FADE_IN_SEC、planSegue、createTransitionController、estimateSpeechDurationSec），同时支持 Node CommonJS 导入测试
 * [POS]: 前端播控导演纯逻辑模块，负责三模式自然串场决策降级与竞态安全的淡出淡入切歌编排
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
(function (globalScope) {
  const DUCK_RATIO = 0.30;
  const DUCK_IN_SEC = 0.8;
  const DUCK_OUT_SEC = 1.0;
  const FADE_OUT_SEC = 0.65;
  const FADE_IN_SEC = 0.8;
  const SHORT_FADE_IN_SEC = 0.4;
  const CROSS_NEXT_START_FADE = 0.3;

  function clamp(val, min, max) {
    const n = Number(val);
    if (!Number.isFinite(n)) return min;
    return Math.max(min, Math.min(max, n));
  }

  /**
   * Estimate spoken duration in seconds for a bridge text or parts list.
   */
  function estimateSpeechDurationSec(textOrParts) {
    let text = '';
    if (Array.isArray(textOrParts)) {
      text = textOrParts.map((p) => String(p?.text || p || '')).join(' ');
    } else {
      text = String(textOrParts || '');
    }
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean) return 0;
    const len = Array.from(clean).length;
    // Natural radio narration averages ~4.2 CJK chars/sec including breathing pauses
    return clamp(len / 4.2, 2.5, 28);
  }

  /**
   * Pure decision & degradation rules for natural track-to-track segues (D1 + Talk to the Post):
   * - 'intro': valid when next track is instrumental OR nextIntroSec >= speechSec * 0.6;
   *            when !nextInstrumental and nextIntroSec >= speechSec + 1.5, schedules atElapsedSec
   *            so speech finishes ~1.2s before vocals enter ("Talk to the Post");
   *            otherwise keeps atElapsedSec: 0.6 (or degrades to 'cross' if intro is too short).
   * - 'tail':  valid when prevRemainingSec >= speechSec + 1.5;
   *            otherwise degrades to 'cross'.
   * - 'cross': fires on 'prev' at remaining <= min(speechSec * 0.5, 12),
   *            next track enters at 0.3 fade envelope and rises smoothly when voice finishes.
   */
  function planSegue({
    style = 'cross',
    speechSec = 8,
    prevRemainingSec = 60,
    nextIntroSec = 0,
    nextInstrumental = false,
  } = {}) {
    const rawStyle = String(style || 'cross').trim().toLowerCase();
    const sSec = Math.max(1.5, Number(speechSec) || 8);
    const prevRem = Number.isFinite(Number(prevRemainingSec)) ? Math.max(0, Number(prevRemainingSec)) : 60;
    const introSec = Number.isFinite(Number(nextIntroSec)) ? Math.max(0, Number(nextIntroSec)) : 0;
    const isInstr = Boolean(nextInstrumental);

    let effective = rawStyle === 'tail' || rawStyle === 'intro' || rawStyle === 'cross' ? rawStyle : 'cross';

    if (effective === 'intro') {
      const introReady = isInstr || (introSec > 0 && introSec >= sSec * 0.6);
      if (!introReady) {
        effective = 'cross';
      }
    }

    if (effective === 'tail') {
      const minTailRem = Math.min(sSec + 1.5, 23.5);
      if (prevRem < minTailRem) {
        effective = 'cross';
      }
    }

    if (effective === 'intro') {
      const atElapsedSec =
        !isInstr && introSec >= sSec + 1.5
          ? Number(clamp(introSec - sSec - 1.2, 0.6, Math.max(0.6, introSec - 2.0)).toFixed(2))
          : 0.6;
      return {
        style: 'intro',
        trigger: { track: 'next', atElapsedSec },
        nextStartFade: 1,
      };
    }

    if (effective === 'tail') {
      return {
        style: 'tail',
        trigger: { track: 'prev', atRemainingSec: Math.min(Math.max(sSec + 2.0, 4.5), 24) },
        nextStartFade: 1,
      };
    }

    return {
      style: 'cross',
      trigger: { track: 'prev', atRemainingSec: Math.min(Math.max(sSec * 0.5, 3), 12) },
      nextStartFade: CROSS_NEXT_START_FADE,
    };
  }

  /**
   * Race-safe fade-out -> switch -> fade-in controller using `fadeSeq` cancellation token (D2).
   * Operates strictly on the independent `musicFadeGain` envelope stage (never touches `musicGain`).
   */
  function createTransitionController({ graphApi = null, timers = null } = {}) {
    const setTimer =
      timers && typeof timers.setTimeout === 'function'
        ? timers.setTimeout.bind(timers)
        : (fn, ms) => setTimeout(fn, ms);
    const clearTimer =
      timers && typeof timers.clearTimeout === 'function'
        ? timers.clearTimeout.bind(timers)
        : (id) => clearTimeout(id);

    let fadeSeq = 0;
    let activeTimer = null;

    function clearActiveTimer() {
      if (activeTimer !== null) {
        clearTimer(activeTimer);
        activeTimer = null;
      }
    }

    function cancel() {
      fadeSeq += 1;
      clearActiveTimer();
      return fadeSeq;
    }

    function fadeOutThen(cb, { fadeOutSec = FADE_OUT_SEC, immediate = false } = {}) {
      const mySeq = ++fadeSeq;
      clearActiveTimer();

      const dur = immediate ? 0 : Math.max(0, Number(fadeOutSec) || 0);
      if (dur <= 0) {
        graphApi?.setMusicFade?.(0);
        if (typeof cb === 'function') cb(mySeq);
        return mySeq;
      }

      graphApi?.rampMusicFade?.(0, dur);
      activeTimer = setTimer(() => {
        activeTimer = null;
        if (mySeq !== fadeSeq) return;
        if (typeof cb === 'function') cb(mySeq);
      }, Math.round(dur * 1000));
      return mySeq;
    }

    function fadeIn({ startFade = 0, targetFade = 1, fadeInSec = FADE_IN_SEC } = {}) {
      const start = clamp(startFade, 0, 1);
      const target = clamp(targetFade, 0, 1);
      const dur = Math.max(0, Number(fadeInSec) || 0);
      graphApi?.setMusicFade?.(start);
      if (dur <= 0 || Math.abs(target - start) < 0.004) {
        graphApi?.setMusicFade?.(target);
      } else {
        graphApi?.rampMusicFade?.(target, dur);
      }
    }

    return {
      fadeOutThen,
      fadeIn,
      cancel,
      getSeq() {
        return fadeSeq;
      },
    };
  }

  const ChrisPlaybackDirector = {
    DUCK_RATIO,
    DUCK_IN_SEC,
    DUCK_OUT_SEC,
    FADE_OUT_SEC,
    FADE_IN_SEC,
    SHORT_FADE_IN_SEC,
    CROSS_NEXT_START_FADE,
    estimateSpeechDurationSec,
    planSegue,
    createTransitionController,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = ChrisPlaybackDirector;
  }
  if (globalScope) {
    globalScope.ChrisPlaybackDirector = ChrisPlaybackDirector;
  }
})(typeof window !== 'undefined' ? window : globalThis);
