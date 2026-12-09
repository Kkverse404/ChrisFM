/**
 * ChrisFM Unified ASCII Slow-Typewriter & Voice Meter Engine (`window.ChrisAsciiType`).
 *
 * Drives all five broadcast & lyric surfaces (bottom Live Strip, Broadcast Transcript Card,
 * Mini subtitle, top-docked 540x38 Slimbar single-line ticker, and Hero Synced Lyrics) with:
 * - Zero-reflow pre-layout: every character is wrapped up-front in `<span class="ascii-ch">`
 *   so line breaks and character widths are locked from frame 0 (0.0px horizontal jitter).
 * - Natural host reading pace (~155ms/CJK char) with punctuation & script breathing weights.
 * - Restrained 2-frame settle decode (`░` -> `▒` -> settled) on at most 2 frontier
 *   characters simultaneously, overlaid via CSS `::before` using `data-g`.
 * - `'lyric'` mode: clean active baseline underscore `_` while typing, hidden once complete.
 * - `'slimbar'` mode: single-line horizontal auto-follow ticker for the 540x38 top bar.
 * - Accessible `.sr-only` text mirror updated once per `setText(text)`.
 * - Full `prefers-reduced-motion` degradation & calm ~240ms breathing voice meter smoothing.
 */
(function (globalScope) {
  const DEFAULT_GLYPHS = ['░', '▒'];
  const DEFAULT_CJK_MS = 155;
  const DEFAULT_TIMED_CPS = 1000 / DEFAULT_CJK_MS;
  const DEFAULT_DECODE_STEP_MS = 42;
  const MAX_DECODING_FRONTIER = 2;
  const SENTENCE_END_RE = /[。！？.!?\n]/;
  const SOFT_PAUSE_RE = /[，、；,;：:]/;
  const LONG_PAUSE_RE = /[…—–]/;
  const CJK_RE = /[\u3000-\u303f\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]/;
  const LATIN_RE = /[A-Za-z]/;
  const DIGIT_RE = /[0-9]/;
  const SPACE_RE = /\s/;

  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
  }

  function nowMs() {
    return typeof performance !== 'undefined' ? performance.now() : Date.now();
  }

  function detectReducedMotion() {
    return Boolean(
      typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  }

  function charWeight(chars, index) {
    const ch = chars[index];
    if (SPACE_RE.test(ch)) return 0.3;
    if (LONG_PAUSE_RE.test(ch)) {
      const prevSame = index > 0 && chars[index - 1] === ch;
      const nextSame = index + 1 < chars.length && chars[index + 1] === ch;
      // Pairs like "……" or "——" total 3.8 across both glyphs; a standalone "…" weighs 3.8.
      return prevSame || nextSame ? 1.9 : 3.8;
    }
    if (SENTENCE_END_RE.test(ch)) return 3.35;
    if (SOFT_PAUSE_RE.test(ch)) return 2.3;
    if (DIGIT_RE.test(ch)) return 0.55;
    if (LATIN_RE.test(ch)) return 0.45;
    if (CJK_RE.test(ch)) return 1.0;
    return 0.6;
  }

  /**
   * Compute breathing-weighted reveal metrics for a text string.
   * When `progress01` is supplied, `count` is the revealed character count [0..chars.length].
   */
  function computeWeightedProgress(text, progress01) {
    const chars = Array.from(String(text || ''));
    const len = chars.length;
    const weights = new Array(len);
    const cumulative = new Array(len);
    let totalWeight = 0;

    for (let i = 0; i < len; i++) {
      const w = charWeight(chars, i);
      weights[i] = w;
      totalWeight += w;
      cumulative[i] = totalWeight;
    }

    function countAt(p01) {
      if (len === 0) return 0;
      const p = clamp(Number(p01) || 0, 0, 1);
      if (p <= 0) return 0;
      if (p >= 1) return len;
      const target = p * totalWeight;
      let lo = 0;
      let hi = len - 1;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (cumulative[mid] < target) lo = mid + 1;
        else hi = mid;
      }
      return Math.min(len, lo + 1);
    }

    const hasP = progress01 !== undefined;
    const progress = hasP ? clamp(Number(progress01) || 0, 0, 1) : 0;
    const count = hasP ? countAt(progress) : 0;

    return {
      chars,
      weights,
      cumulative,
      totalWeight,
      progress,
      count,
      countAt,
    };
  }

  function computeSentenceEnds(chars) {
    const ends = [];
    for (let i = 0; i < chars.length; i++) {
      if (SENTENCE_END_RE.test(chars[i])) {
        // Include any trailing closing quote/bracket/ellipsis right after sentence stop.
        let end = i + 1;
        while (end < chars.length && /[”’"'」』）)\]]/.test(chars[end])) end++;
        ends.push(end);
      }
    }
    if (!ends.length || ends[ends.length - 1] !== chars.length) {
      ends.push(chars.length);
    }
    return ends;
  }

  const LYRIC_STYLE_ID = 'chris-ascii-lyric-style';
  const SLIMBAR_STYLE_ID = 'chris-ascii-slimbar-style';

  function ensureLyricModeStyles() {
    if (typeof document === 'undefined' || !document.head || typeof document.createElement !== 'function') {
      return;
    }
    if (document.getElementById(LYRIC_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = LYRIC_STYLE_ID;
    style.textContent = [
      '[data-mode="lyric"] .ascii-type-inner { display: inline; transform: none !important; }',
      '[data-mode="lyric"][data-cursor="typing"] .ascii-ch.is-head::after { content: "_"; top: auto; bottom: 0; line-height: 1; color: var(--sig, #f3f3f3); opacity: 0.88; }',
      '[data-mode="lyric"][data-cursor="done"] .ascii-ch.is-head::after, [data-mode="lyric"][data-cursor="idle"] .ascii-ch.is-head::after, [data-mode="lyric"][data-cursor="pause"] .ascii-ch.is-head::after { content: ""; opacity: 0; display: none; }',
      '[data-mode="lyric"][data-reduced-motion="true"] .ascii-ch.is-head::after { content: ""; opacity: 0; display: none; animation: none !important; }',
    ].join('\n');
    if (document.head.firstChild) {
      document.head.insertBefore(style, document.head.firstChild);
    } else {
      document.head.appendChild(style);
    }
  }

  function ensureSlimbarModeStyles() {
    if (typeof document === 'undefined' || !document.head || typeof document.createElement !== 'function') {
      return;
    }
    if (document.getElementById(SLIMBAR_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = SLIMBAR_STYLE_ID;
    style.textContent = [
      '[data-mode="slimbar"] { display: block; position: relative; white-space: nowrap; overflow: hidden; text-overflow: clip; }',
      '[data-mode="slimbar"] .ascii-type-inner { display: inline-block; position: relative; white-space: nowrap; will-change: transform; transition: transform 0.12s linear; }',
      '[data-mode="slimbar"][data-reduced-motion="true"] .ascii-type-inner { transition: none !important; }',
    ].join('\n');
    if (document.head.firstChild) {
      document.head.insertBefore(style, document.head.firstChild);
    } else {
      document.head.appendChild(style);
    }
  }

  class AsciiTypewriter {
    constructor(containerEl, opts = {}) {
      this.container = containerEl || null;
      this.mode =
        opts.mode === 'card' ||
        opts.mode === 'mini' ||
        opts.mode === 'lyric' ||
        opts.mode === 'slimbar'
          ? opts.mode
          : 'strip';
      if (this.mode === 'lyric') {
        ensureLyricModeStyles();
      } else if (this.mode === 'slimbar') {
        ensureSlimbarModeStyles();
      }
      this.glyphs =
        Array.isArray(opts.glyphs) && opts.glyphs.length >= 2
          ? [String(opts.glyphs[0]), String(opts.glyphs[1])]
          : DEFAULT_GLYPHS.slice();
      this.decodeStepMs = Math.max(16, Number(opts.decodeStepMs) || DEFAULT_DECODE_STEP_MS);
      this.reducedMotion =
        opts.reducedMotion !== undefined ? Boolean(opts.reducedMotion) : detectReducedMotion();

      this.text = '';
      this.metrics = computeWeightedProgress('');
      this.sentenceEnds = [0];
      this.spans = [];
      this.revealedCount = 0;
      this.headIndex = -1;
      this.cursorState = 'idle';
      this.decodeEnabled = true;

      this._decoding = new Map(); // idx -> { startTs, step }
      this._decodeRaf = null;
      this._timedRaf = null;
      this._timedState = null;
      this._destroyed = false;

      this._innerEl = null;
      this._srEl = null;

      this._onDecodeFrame = this._onDecodeFrame.bind(this);
      this._onTimedFrame = this._onTimedFrame.bind(this);

      this._ensureStructure();
      this._syncContainerAttrs();
    }

    _ensureStructure() {
      if (!this.container || typeof document === 'undefined') return;
      if (!this._innerEl || !this.container.contains(this._innerEl)) {
        this.container.textContent = '';
        const inner = document.createElement('span');
        inner.className = 'ascii-type-inner';
        inner.setAttribute('aria-hidden', 'true');

        const sr = document.createElement('span');
        sr.className = 'sr-only';

        this.container.appendChild(inner);
        this.container.appendChild(sr);
        this._innerEl = inner;
        this._srEl = sr;
      }
    }

    _syncContainerAttrs() {
      if (!this.container) return;
      this.container.setAttribute('data-mode', this.mode);
      this.container.setAttribute('data-cursor', this.cursorState);
      if (this.reducedMotion) {
        this.container.setAttribute('data-reduced-motion', 'true');
      } else {
        this.container.removeAttribute('data-reduced-motion');
      }
    }

    setCursorState(state) {
      const normalized =
        state === 'typing' || state === 'pause' || state === 'done' || state === 'idle'
          ? state
          : 'idle';
      const changed = this.cursorState !== normalized;
      this.cursorState = normalized;
      if (
        this.container &&
        (changed ||
          typeof this.container.getAttribute !== 'function' ||
          this.container.getAttribute('data-cursor') !== normalized)
      ) {
        this.container.setAttribute('data-cursor', normalized);
      }
      // Reset scroll transform when strip finishes/idles, mini/slimbar idles, or in fixed-row lyric mode.
      if (
        this._innerEl &&
        (this.mode === 'lyric' ||
          (this.mode === 'strip' && (normalized === 'done' || normalized === 'idle')) ||
          ((this.mode === 'mini' || this.mode === 'slimbar') && normalized === 'idle'))
      ) {
        if (this._innerEl.style.transform) {
          this._innerEl.style.transform = '';
        }
      }
    }

    setReducedMotion(bool) {
      const next = Boolean(bool);
      if (next === this.reducedMotion) return;
      this.reducedMotion = next;
      this._syncContainerAttrs();
      if (this.reducedMotion) {
        this._stopDecodeLoop();
        this._settleAllDecoding();
        if (this._timedState) {
          const cb = this._timedState.onComplete;
          this._stopTimedLoop();
          this.revealAll();
          if (typeof cb === 'function') cb();
        } else if (this.mode === 'lyric' && this.spans.length > 0) {
          this.revealAll();
        } else if (this.revealedCount > 0 && this.revealedCount < this.spans.length) {
          this._applyRevealCount(this._snapToSentence(this.revealedCount), false);
        }
      }
    }

    setText(text) {
      if (this._destroyed) return;
      this._stopTimedLoop();
      this._stopDecodeLoop();
      this._decoding.clear();

      this.text = String(text || '');
      this.metrics = computeWeightedProgress(this.text);
      this.sentenceEnds = computeSentenceEnds(this.metrics.chars);
      this.revealedCount = 0;
      this.headIndex = -1;
      this.spans = [];
      this.decodeEnabled = true;

      this._ensureStructure();
      if (this._srEl) {
        this._srEl.textContent = this.text;
      }
      if (this._innerEl) {
        this._innerEl.style.transform = '';
        this._innerEl.textContent = '';
        const frag = document.createDocumentFragment();
        const chars = this.metrics.chars;
        for (let i = 0; i < chars.length; i++) {
          const sp = document.createElement('span');
          sp.className = 'ascii-ch is-hidden';
          sp.textContent = chars[i];
          frag.appendChild(sp);
          this.spans.push(sp);
        }
        this._innerEl.appendChild(frag);
      }
      if (this.mode === 'lyric' && this.reducedMotion && this.metrics.chars.length > 0) {
        this.revealAll();
        return;
      }
      this.setCursorState(this.metrics.chars.length > 0 ? 'typing' : 'idle');
    }

    setProgress(p01) {
      if (this._destroyed) return;
      const len = this.metrics.chars.length;
      if (len === 0) {
        this.setCursorState('idle');
        return;
      }

      if (this.mode === 'lyric' && this.reducedMotion) {
        if (this.revealedCount !== len || this.cursorState !== 'done') {
          this.revealAll();
        }
        return;
      }

      const p = clamp(Number(p01) || 0, 0, 1);
      let targetCount = this.metrics.countAt(p);
      if (this.reducedMotion) {
        targetCount = this._snapToSentence(targetCount);
      } else if (this.mode === 'lyric' && p >= 0.98) {
        targetCount = len;
      }

      if (p >= 1 || targetCount >= len) {
        this.setCursorState('done');
      } else if (targetCount > 0) {
        this.setCursorState('typing');
      }

      this._applyRevealCount(targetCount, !this.reducedMotion && this.decodeEnabled);
    }

    startTimed(text, cps = DEFAULT_TIMED_CPS, opts = {}) {
      if (this._destroyed) return;
      const rate = Math.max(1, Number(cps) || DEFAULT_TIMED_CPS);
      const decode = opts.decode !== false;
      const onComplete = typeof opts.onComplete === 'function' ? opts.onComplete : null;

      this.setText(text);
      this.decodeEnabled = decode;

      const totalWeight = this.metrics.totalWeight;
      if (!this.metrics.chars.length) {
        this.setCursorState('idle');
        if (onComplete) onComplete();
        return;
      }

      if (this.reducedMotion) {
        this.revealAll();
        if (onComplete) onComplete();
        return;
      }

      const durationMs = Math.max(80, (totalWeight / rate) * 1000);
      this._timedState = {
        startTs: nowMs(),
        durationMs,
        decode,
        onComplete,
      };
      this.setCursorState('typing');
      if (typeof requestAnimationFrame === 'function') {
        this._timedRaf = requestAnimationFrame(this._onTimedFrame);
      } else {
        this.revealAll();
        if (onComplete) onComplete();
      }
    }

    revealAll() {
      if (this._destroyed) return;
      this._stopTimedLoop();
      this._stopDecodeLoop();
      this._decoding.clear();

      const len = this.metrics.chars.length;
      for (let i = 0; i < this.spans.length; i++) {
        const sp = this.spans[i];
        sp.className = i === len - 1 ? 'ascii-ch is-shown is-head' : 'ascii-ch is-shown';
        sp.removeAttribute('data-g');
      }
      this.revealedCount = len;
      this.headIndex = len - 1;
      this.setCursorState(len > 0 ? 'done' : 'idle');
      this._updateScroll();
    }

    refreshScroll() {
      this._updateScroll();
    }

    clear() {
      this._stopTimedLoop();
      this._stopDecodeLoop();
      this._decoding.clear();
      this.text = '';
      this.metrics = computeWeightedProgress('');
      this.sentenceEnds = [0];
      this.spans = [];
      this.revealedCount = 0;
      this.headIndex = -1;
      if (this._innerEl) {
        this._innerEl.style.transform = '';
        this._innerEl.textContent = '';
      }
      if (this._srEl) {
        this._srEl.textContent = '';
      }
      this.setCursorState('idle');
    }

    destroy() {
      this._destroyed = true;
      this._stopTimedLoop();
      this._stopDecodeLoop();
      this._decoding.clear();
      this.spans = [];
      this._innerEl = null;
      this._srEl = null;
      this.container = null;
    }

    _snapToSentence(rawCount) {
      if (rawCount <= 0) return 0;
      for (let i = 0; i < this.sentenceEnds.length; i++) {
        if (rawCount <= this.sentenceEnds[i]) return this.sentenceEnds[i];
      }
      return this.metrics.chars.length;
    }

    _applyRevealCount(nextCount, allowDecode) {
      const len = this.metrics.chars.length;
      const clamped = clamp(Math.round(nextCount), 0, len);
      const prev = this.revealedCount;

      if (clamped === prev) return;

      // Remove previous head class before updating range
      if (this.headIndex >= 0 && this.headIndex < this.spans.length) {
        this.spans[this.headIndex].classList.remove('is-head');
      }

      if (clamped < prev) {
        // Rewinding (e.g. seek back or restart)
        for (let i = clamped; i < prev; i++) {
          this._decoding.delete(i);
          const sp = this.spans[i];
          if (sp) {
            sp.className = 'ascii-ch is-hidden';
            sp.removeAttribute('data-g');
          }
        }
      } else {
        // Advancing forward: settle everything behind the 2-char frontier immediately.
        const frontierStart = allowDecode
          ? Math.max(prev, clamped - MAX_DECODING_FRONTIER)
          : clamped;
        const ts = nowMs();

        for (let i = prev; i < frontierStart; i++) {
          this._decoding.delete(i);
          const sp = this.spans[i];
          if (sp) {
            sp.className = 'ascii-ch is-shown';
            sp.removeAttribute('data-g');
          }
        }

        // Settle any existing decoding chars that fell behind the active 2-char frontier.
        for (const idx of Array.from(this._decoding.keys())) {
          if (idx < clamped - MAX_DECODING_FRONTIER) {
            this._settleChar(idx);
          }
        }

        for (let i = frontierStart; i < clamped; i++) {
          const sp = this.spans[i];
          const ch = this.metrics.chars[i];
          if (!sp) continue;
          if (!allowDecode || SPACE_RE.test(ch)) {
            this._decoding.delete(i);
            sp.className = 'ascii-ch is-shown';
            sp.removeAttribute('data-g');
          } else {
            this._decoding.set(i, { startTs: ts, step: 0 });
            sp.className = 'ascii-ch is-decoding';
            sp.setAttribute('data-g', this.glyphs[0]);
          }
        }

        // Enforce strict max 2 simultaneously decoding chars
        while (this._decoding.size > MAX_DECODING_FRONTIER) {
          const oldestIdx = this._decoding.keys().next().value;
          this._settleChar(oldestIdx);
        }

        if (this._decoding.size > 0) {
          this._ensureDecodeLoop();
        }
      }

      this.revealedCount = clamped;
      this.headIndex = clamped - 1;
      if (this.headIndex >= 0 && this.headIndex < this.spans.length) {
        this.spans[this.headIndex].classList.add('is-head');
      }

      this._updateScroll();
    }

    _settleChar(idx) {
      this._decoding.delete(idx);
      const sp = this.spans[idx];
      if (!sp) return;
      sp.classList.remove('is-decoding', 'is-hidden');
      sp.classList.add('is-shown');
      sp.removeAttribute('data-g');
    }

    _settleAllDecoding() {
      for (const idx of Array.from(this._decoding.keys())) {
        this._settleChar(idx);
      }
    }

    _ensureDecodeLoop() {
      if (this._decodeRaf || this._destroyed || typeof requestAnimationFrame !== 'function') return;
      this._decodeRaf = requestAnimationFrame(this._onDecodeFrame);
    }

    _stopDecodeLoop() {
      if (this._decodeRaf) {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this._decodeRaf);
        this._decodeRaf = null;
      }
    }

    _onDecodeFrame(ts) {
      this._decodeRaf = null;
      if (this._destroyed) return;
      const now = Number.isFinite(ts) ? ts : nowMs();
      const stepMs = this.decodeStepMs;

      for (const [idx, state] of Array.from(this._decoding.entries())) {
        const elapsed = now - state.startTs;
        if (elapsed >= stepMs * 2) {
          this._settleChar(idx);
        } else if (elapsed >= stepMs && state.step === 0) {
          state.step = 1;
          const sp = this.spans[idx];
          if (sp) sp.setAttribute('data-g', this.glyphs[1]);
        }
      }

      if (this._decoding.size > 0 && typeof requestAnimationFrame === 'function') {
        this._decodeRaf = requestAnimationFrame(this._onDecodeFrame);
      }
    }

    _stopTimedLoop() {
      if (this._timedRaf) {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this._timedRaf);
        this._timedRaf = null;
      }
      this._timedState = null;
    }

    _onTimedFrame(ts) {
      this._timedRaf = null;
      const state = this._timedState;
      if (this._destroyed || !state) return;

      const now = Number.isFinite(ts) ? ts : nowMs();
      const p = clamp((now - state.startTs) / state.durationMs, 0, 1);
      this.decodeEnabled = state.decode;
      this.setProgress(p);

      if (p >= 1) {
        const cb = state.onComplete;
        this._timedState = null;
        if (typeof cb === 'function') cb();
      } else if (typeof requestAnimationFrame === 'function') {
        this._timedRaf = requestAnimationFrame(this._onTimedFrame);
      }
    }

    _updateScroll() {
      if (!this._innerEl || !this.container) return;
      if (this.mode === 'lyric') {
        if (this._innerEl.style.transform) this._innerEl.style.transform = '';
        return;
      }
      if (this.headIndex < 0 || this.headIndex >= this.spans.length) {
        this._innerEl.style.transform = '';
        return;
      }
      const head = this.spans[this.headIndex];
      if (!head) return;

      if (this.mode === 'strip') {
        if (this.cursorState === 'done' || this.cursorState === 'idle') {
          this._innerEl.style.transform = '';
          return;
        }
        const lineH = this._measureLineHeight(head);
        const headTop = Number(head.offsetTop) || 0;
        const lineIdx = lineH > 0 ? Math.floor((headTop + 2) / lineH) : 0;
        const shiftLines = Math.max(0, lineIdx - 1);
        this._innerEl.style.transform =
          shiftLines > 0 ? `translateY(-${Math.round(shiftLines * lineH)}px)` : '';
      } else if (this.mode === 'mini' || this.mode === 'slimbar') {
        if (this.cursorState === 'idle' || (this.mode === 'mini' && this.reducedMotion)) {
          this._innerEl.style.transform = '';
          return;
        }
        const viewW = Number(this.container.clientWidth) || 0;
        if (viewW <= 0) return;
        const baseLeft =
          head.offsetParent === this._innerEl ? 0 : Number(this._innerEl.offsetLeft) || 0;
        const headRight = Math.max(
          0,
          (Number(head.offsetLeft) || 0) - baseLeft + (Number(head.offsetWidth) || 0)
        );
        const padFactor = this.mode === 'slimbar' ? 0.06 : 0.1;
        const minPad = this.mode === 'slimbar' ? 10 : 16;
        const maxPad = this.mode === 'slimbar' ? 20 : 28;
        const rightPad = Math.min(maxPad, Math.max(minPad, Math.round(viewW * padFactor)));
        const shiftX = Math.max(0, Math.round(headRight - (viewW - rightPad)));
        this._innerEl.style.transform = shiftX > 0 ? `translateX(-${shiftX}px)` : '';
      }
    }

    _measureLineHeight(sampleSpan) {
      if (typeof getComputedStyle === 'function' && this._innerEl) {
        const raw = parseFloat(getComputedStyle(this._innerEl).lineHeight);
        if (Number.isFinite(raw) && raw > 4) return raw;
      }
      const h = Number(sampleSpan && sampleSpan.offsetHeight) || 0;
      return h > 4 ? h : 20;
    }
  }

  // =========================================================================
  // ASCII Voice Meter (`[||||||....]` + calm ~240ms breathing waveform)
  // =========================================================================
  const METER_SLOTS = 10;
  const METER_ATTACK_SEC = 0.12;
  const METER_DECAY_SEC = 0.24;
  const BREATH_FRAMES = ['▁▂▃▄▂▁', '▁▃▄▅▃▁', '▂▃▅▆▄▂', '▁▃▅▄▃▁', '▁▂▄▃▂▁', '▁▂▃▂▁▁'];
  const BREATH_STEP_MS = 240;
  let meterSmoothed = 0;
  let meterLastTs = 0;

  function formatAsciiVoiceMeter(energy01, speaking, reducedMotion) {
    const isSpeaking = Boolean(speaking);
    const isReduced = Boolean(reducedMotion);

    if (!isSpeaking) {
      meterSmoothed = 0;
      meterLastTs = 0;
      return { text: '[··········]', activeCount: 0, waveText: '[ STANDBY ]' };
    }

    if (isReduced) {
      meterSmoothed = 1;
      return { text: '[ VOICE ON ]', activeCount: METER_SLOTS, waveText: '[ VOICE ON ]' };
    }

    const ts = nowMs();
    const dt = meterLastTs ? clamp((ts - meterLastTs) / 1000, 0.001, 0.25) : 0.066;
    meterLastTs = ts;

    const target = clamp(Number(energy01) || 0, 0, 1);
    const tau = target > meterSmoothed ? METER_ATTACK_SEC : METER_DECAY_SEC;
    meterSmoothed += (target - meterSmoothed) * (1 - Math.exp(-dt / tau));
    if (meterSmoothed < 0.015) meterSmoothed = 0;

    // Gentle ~240ms breathing modulation so voice meter feels calm & human
    const breathPhase = Math.sin(ts / BREATH_STEP_MS) * 0.5 + 0.5;
    const modulated = clamp(meterSmoothed * (0.86 + breathPhase * 0.14), 0, 1);
    const activeCount =
      modulated > 0.03 ? clamp(Math.round(modulated * METER_SLOTS), 1, METER_SLOTS) : 0;
    const text = `[${'|'.repeat(activeCount)}${'.'.repeat(METER_SLOTS - activeCount)}]`;
    const frameIdx = Math.floor(ts / BREATH_STEP_MS) % BREATH_FRAMES.length;
    const waveFrame = modulated > 0.06 ? BREATH_FRAMES[frameIdx] : '▁▁▂▁▁▁';
    return { text, activeCount, waveText: `[ ${waveFrame} ]` };
  }

  const ChrisAsciiType = {
    AsciiTypewriter,
    formatAsciiVoiceMeter,
    computeWeightedProgress,
    DEFAULT_CJK_MS,
    DEFAULT_TIMED_CPS,
    METER_DECAY_SEC,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = ChrisAsciiType;
  }
  if (globalScope) {
    globalScope.ChrisAsciiType = ChrisAsciiType;
  }
})(typeof window !== 'undefined' ? window : globalThis);
