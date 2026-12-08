/**
 * ChrisFM Hyperstudio ASCII Hardware Visual Modules:
 * 1. DotMatrixCoverEngine: 10-level monochrome ASCII character-matrix album artwork
 *    (full 28x18 desktop grid + compact 9x6 mini grid), real measured beat-energy lift,
 *    subtle 1.2s shimmer, and a restrained 4s amber scanline while the host speaks.
 * 2. WaveformScrubber: razor-sharp vertical stacked 2px ASCII micro-block meter in
 *    Chalk / Ghost / Warm Amber (zero teal fill), 30s tick ruler, playhead with 5px cap,
 *    bracketed [MM:SS] preview tooltip, and -15s dashed outro marker (duration > 15s only).
 * 3. MoodXYPad: monospace `·` character field with faint ─│┼ center axes, Compass Gold
 *    edge ticks strictly inside the safe central band, amber (+)/[╬] reticle with 6-point
 *    fading character trail, and rectangular 500ms press-and-hold charge perimeter.
 */
(function (globalScope) {
  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
  }

  function fmtTimeShort(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '0:00';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  function fmtTimeBracket(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '[00:00]';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `[${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}]`;
  }

  function nowMs() {
    return typeof performance !== 'undefined' ? performance.now() : Date.now();
  }

  function getDpr() {
    return Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
  }

  function isDocHidden() {
    return typeof document !== 'undefined' && Boolean(document.hidden);
  }

  function detectReducedMotion() {
    return Boolean(
      typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  }

  function rgba(rgb, a) {
    return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${clamp(a, 0, 1).toFixed(3)})`;
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    ctx.beginPath();
    if (r > 0 && typeof ctx.roundRect === 'function') {
      ctx.roundRect(x, y, w, h, r);
    } else {
      ctx.rect(x, y, w, h);
    }
  }

  function cellHash(seed, x, y) {
    let h = ((seed * 374761393) ^ (x * 668265263) ^ (y * 2147483647)) >>> 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
    return (h ^ (h >>> 16)) / 4294967295;
  }

  // Hyperstudio Obsidian Console (Dark) & Archival Blueprint (Light) palette tokens.
  const PALETTE = {
    dark: {
      human: [229, 154, 60],       // --human #e59a3c
      humanBright: [242, 183, 101], // --human-ink #f2b765
      text: [243, 243, 243],       // --text #f3f3f3 Chalk
      muted: [156, 156, 156],      // --text-meta #9c9c9c
      ghost: [71, 71, 71],         // --ghost #474747
      unplayed: [92, 92, 92],      // #5c5c5c (>= 3.1:1 on #101010)
      compass: [111, 103, 89],     // --compass #6f6759
      lineStrong: [59, 61, 69],    // --line-strong #3b3d45
      screenBg: '#0b0b0b',
      cursor: '#f3f3f3',
      bubbleBg: 'rgba(16, 16, 16, 0.96)',
      bubbleBorder: '#3b3d45',
      bubbleText: '#f3f3f3',
      pillBg: 'rgba(16, 16, 16, 0.96)',
    },
    light: {
      human: [184, 97, 15],        // --human #b8610f
      humanBright: [148, 75, 8],   // --human-ink #944b08
      text: [18, 18, 18],          // --text #121212 Ink
      muted: [94, 91, 84],         // --text-meta #5e5b54
      ghost: [185, 181, 169],      // --ghost #b9b5a9
      unplayed: [142, 138, 128],   // #8e8a80 (>= 3.2:1 on #f6f5f0)
      compass: [133, 122, 101],    // --compass #857a65
      lineStrong: [159, 155, 143], // --line-strong #9f9b8f
      screenBg: '#eeece5',
      cursor: '#121212',
      bubbleBg: 'rgba(246, 245, 240, 0.96)',
      bubbleBorder: '#9f9b8f',
      bubbleText: '#121212',
      pillBg: 'rgba(246, 245, 240, 0.96)',
    },
  };

  function paletteFor(theme) {
    return theme === 'light' ? PALETTE.light : PALETTE.dark;
  }

  const CJK_FONT = '"Microsoft YaHei", "PingFang SC", sans-serif';
  // Pure monospace stack (no CJK fallback inside mono so ASCII glyphs keep exact cell widths).
  const MONO_FONT = '"JetBrains Mono", "Cascadia Code", "SFMono-Regular", Consolas, monospace';

  // Shared 2D Mood Coordinate Metadata (aligned with server/brain.js describeMoodCoord)
  // Quadrants: top-left surge 暗涌宣泄, top-right drive 律动夜驾,
  //            bottom-left tipsy 深夜微醺, bottom-right zen 清透留白.
  function describeMoodCoordClient(x = 0, y = 0) {
    const cx = Number.isFinite(Number(x)) ? clamp(Number(x), -1, 1) : 0;
    const cy = Number.isFinite(Number(y)) ? clamp(Number(y), -1, 1) : 0;
    const dist = Math.hypot(cx, cy);
    const intensity = Math.min(100, Math.round(dist * 100));
    const base = {
      x: Math.round(cx * 100) / 100,
      y: Math.round(cy * 100) / 100,
      dist,
      intensity,
    };

    if (dist < 0.22) {
      return { ...base, quadrant: 'center', title: '此刻平衡', shortHint: '顺应时段与天气' };
    }
    if (cx <= 0 && cy >= 0) {
      return { ...base, quadrant: 'surge', title: '暗涌宣泄', shortHint: '呐喊 / 大酌 · 草东与失真' };
    }
    if (cx > 0 && cy >= 0) {
      return { ...base, quadrant: 'drive', title: '律动夜驾', shortHint: 'drive / rap · City Pop 节拍' };
    }
    if (cx <= 0 && cy < 0) {
      return { ...base, quadrant: 'tipsy', title: '深夜微醺', shortHint: '小酌 / 情绪 · 落日飞车' };
    }
    return { ...base, quadrant: 'zen', title: '清透留白', shortHint: 'peace / Rose · 专注器乐' };
  }

  // =========================================================================
  // 1. Monochrome ASCII Character-Matrix Album Cover Engine
  // =========================================================================
  const BEAT_STALE_MS = 400;
  const ASCII_RAMP_FULL = ' .:-=+*#%@';
  const ASCII_RAMP_COMPACT = ' ·:+#';
  const COVER_COLS_FULL = 28;
  const COVER_ROWS_FULL = 18;
  const COVER_COLS_MINI = 6;
  const COVER_ROWS_MINI = 5;
  const SHIMMER_PERIOD_MS = 1200;
  const SHIMMER_ACTIVE_MS = 220;
  const SCANLINE_PERIOD_MS = 4000;
  const COVER_IDLE_FRAME_MS = 42; // ~24fps cap when only shimmer or scanline runs

  class DotMatrixCoverEngine {
    constructor(canvas, miniCanvas = null) {
      this.canvas = canvas;
      this.ctx = canvas ? canvas.getContext('2d') : null;
      this.miniCanvas = miniCanvas;
      this.miniCtx = miniCanvas ? miniCanvas.getContext('2d') : null;

      this.grid = COVER_COLS_FULL;
      this.cols = COVER_COLS_FULL;
      this.rows = COVER_ROWS_FULL;
      this.miniCols = COVER_COLS_MINI;
      this.miniRows = COVER_ROWS_MINI;
      this.miniGrid = COVER_COLS_MINI;

      this.cells = null; // [{ lum }] (cols * rows)
      this.miniCells = null; // [{ lum }] (miniCols * miniRows)
      this.coverUrl = '';
      this.loadSeq = 0;

      this.theme = 'dark';
      this.playing = false;
      this.speaking = false;
      this.beatEnergy = 0;
      this.beatTs = 0;
      this.reducedMotion = detectReducedMotion();

      this.pointer = { x: -1, y: -1, active: false, smoothAlpha: 0 };
      this.smoothBeat = 0;
      this.rafId = null;
      this.lastTs = 0;
      this.lastDrawTs = 0;
      this.width = 132;
      this.height = 132;
      this.miniSize = 34;
      this.dpr = 1;
      this.destroyed = false;

      this._onFrame = this._onFrame.bind(this);
      this._onVisibility = this._onVisibility.bind(this);
      this._onPointerMove = (e) => {
        const rect = this.canvas.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        this.pointer.x = clamp((e.clientX - rect.left) / rect.width, 0, 1);
        this.pointer.y = clamp((e.clientY - rect.top) / rect.height, 0, 1);
        this.pointer.active = true;
        this._ensureLoop();
      };
      this._onPointerLeave = () => {
        this.pointer.active = false;
        this._ensureLoop();
      };

      if (this.canvas) {
        this.canvas.addEventListener('pointermove', this._onPointerMove);
        this.canvas.addEventListener('pointerleave', this._onPointerLeave);
      }
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', this._onVisibility);
      }
      if (typeof ResizeObserver !== 'undefined' && this.canvas) {
        this._ro = new ResizeObserver(() => {
          this.resize();
          this._refresh();
        });
        this._ro.observe(this.canvas);
        if (this.miniCanvas) this._ro.observe(this.miniCanvas);
      }

      this.resize();
      this.renderOnce(nowMs());
    }

    resize() {
      const dpr = getDpr();
      if (this.canvas && this.ctx) {
        const rect = typeof this.canvas.getBoundingClientRect === 'function'
          ? this.canvas.getBoundingClientRect()
          : { width: this.canvas.width, height: this.canvas.height };
        const rawW = rect.width || this.canvas.clientWidth || this.canvas.width || 132;
        const rawH = rect.height || this.canvas.clientHeight || this.canvas.height || 132;
        const w = Math.max(24, Math.round(rawW));
        const h = Math.max(24, Math.round(rawH));
        if (w !== this.width || h !== this.height || dpr !== this.dpr) {
          this.width = w;
          this.height = h;
          this.dpr = dpr;
          this.canvas.width = Math.round(w * dpr);
          this.canvas.height = Math.round(h * dpr);
          this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        }
      }
      if (this.miniCanvas && this.miniCtx) {
        const mRect = typeof this.miniCanvas.getBoundingClientRect === 'function'
          ? this.miniCanvas.getBoundingClientRect()
          : { width: this.miniCanvas.width, height: this.miniCanvas.height };
        const side = Math.max(24, Math.round(mRect.width || this.miniCanvas.clientWidth || 34));
        if (side !== this.miniSize || this.miniCanvas.width !== Math.round(side * dpr)) {
          this.miniSize = side;
          this.miniCanvas.width = Math.round(side * dpr);
          this.miniCanvas.height = Math.round(side * dpr);
          this.miniCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        }
      }
    }

    setState({ theme, playing, speaking, beatEnergy, reducedMotion } = {}) {
      if (theme !== undefined) this.theme = theme === 'light' ? 'light' : 'dark';
      if (playing !== undefined) this.playing = Boolean(playing);
      if (speaking !== undefined) this.speaking = Boolean(speaking);
      if (reducedMotion !== undefined) this.reducedMotion = Boolean(reducedMotion);
      if (beatEnergy !== undefined) this._storeBeat(beatEnergy);
      this._refresh();
    }

    setTheme(theme) {
      this.setState({ theme });
    }

    setPlaying(bool) {
      this.setState({ playing: bool });
    }

    setSpeaking(bool) {
      this.speaking = Boolean(bool);
      this._refresh();
    }

    setReducedMotion(bool) {
      this.reducedMotion = Boolean(bool);
      if (this.reducedMotion && this.rafId) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      this.renderOnce(nowMs());
    }

    /** Real measured low-frequency energy 0..1 (from ChrisAudioGraph.getMusicEnergy()). */
    setBeatEnergy(val) {
      if (!this._storeBeat(val)) return;
      if (!this.reducedMotion && this.beatEnergy > 0.01 && this._needsAnimation()) {
        this._ensureLoop();
      }
    }

    _storeBeat(val) {
      const n = Number(val);
      if (!Number.isFinite(n)) return false;
      this.beatEnergy = clamp(n, 0, 1);
      this.beatTs = nowMs();
      return true;
    }

    _liveBeat(ts) {
      if (!this.playing || this.reducedMotion || this.beatEnergy <= 0.01) return 0;
      if (ts - this.beatTs > BEAT_STALE_MS) return 0;
      return this.beatEnergy;
    }

    setImage(url) {
      this.setCoverUrl(url);
    }

    setCoverUrl(url) {
      const clean = String(url || '').trim();
      if (clean === this.coverUrl && this.cells) return;
      this.coverUrl = clean;
      const mySeq = ++this.loadSeq;

      if (!clean) {
        this.cells = null;
        this.miniCells = null;
        this._refresh();
        return;
      }

      const src = /^https?:\/\//i.test(clean) ? `/api/cover?url=${encodeURIComponent(clean)}` : clean;

      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        if (mySeq !== this.loadSeq || this.destroyed) return;
        try {
          this.cells = this._sampleImage(img, this.cols, this.rows);
          this.miniCells = this._sampleImage(img, this.miniCols, this.miniRows);
        } catch {
          this.cells = null;
          this.miniCells = null;
        }
        this._refresh();
      };
      img.onerror = () => {
        if (mySeq !== this.loadSeq || this.destroyed) return;
        this.cells = null;
        this.miniCells = null;
        this._refresh();
      };
      img.src = src;
    }

    destroy() {
      this.destroyed = true;
      if (this.rafId) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      if (this.canvas) {
        this.canvas.removeEventListener('pointermove', this._onPointerMove);
        this.canvas.removeEventListener('pointerleave', this._onPointerLeave);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', this._onVisibility);
      }
      if (this._ro) {
        this._ro.disconnect();
        this._ro = null;
      }
    }

    /**
     * Aspect-ratio calibrated monochrome luminance sampler (cols x rows, ~0.62 cell ratio).
     * Applies 2..98% percentile stretch, local contrast normalization, and a gentle S-curve.
     */
    _sampleImage(img, cols, rows) {
      const off = document.createElement('canvas');
      off.width = cols;
      off.height = rows;
      const octx = off.getContext('2d', { willReadFrequently: true });
      octx.imageSmoothingEnabled = true;

      // Center-crop square source into aspect-calibrated cols x rows character grid.
      const iw = img.naturalWidth || img.width || cols;
      const ih = img.naturalHeight || img.height || rows;
      const side = Math.min(iw, ih);
      octx.drawImage(img, (iw - side) / 2, (ih - side) / 2, side, side, 0, 0, cols, rows);

      const data = octx.getImageData(0, 0, cols, rows).data;
      const n = cols * rows;
      const raw = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        raw[i] = (0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]) / 255;
      }

      // 1) Percentile stretch (2%..98%) so dark/bright covers use the full ASCII ramp.
      const sorted = Array.from(raw).sort((a, b) => a - b);
      const lo = sorted[Math.floor(n * 0.02)];
      const hi = sorted[Math.min(n - 1, Math.floor(n * 0.98))];
      const span = Math.max(0.18, hi - lo);
      const floor = (lo + hi) / 2 - span / 2;
      const norm = new Float32Array(n);
      for (let i = 0; i < n; i++) norm[i] = clamp((raw[i] - floor) / span, 0, 1);

      // 2) Local contrast boost preserves crisp silhouettes and editorial contours.
      const rx = cols >= 16 ? 2 : 1;
      const ry = rows >= 12 ? 2 : 1;
      const out = new Array(n);
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          let sum = 0;
          let count = 0;
          for (let oy = -ry; oy <= ry; oy++) {
            const yy = y + oy;
            if (yy < 0 || yy >= rows) continue;
            for (let ox = -rx; ox <= rx; ox++) {
              const xx = x + ox;
              if (xx < 0 || xx >= cols) continue;
              sum += norm[yy * cols + xx];
              count++;
            }
          }
          const i = y * cols + x;
          const v = clamp(norm[i] + 0.58 * (norm[i] - sum / count), 0, 1);
          // 3) Gentle S-curve for readable ASCII halftone contrast.
          const lum = clamp(v * v * (3 - 2 * v) * 0.58 + v * 0.42, 0, 1);
          out[i] = { lum };
        }
      }
      return out;
    }

    _isVisible() {
      const check = (el) => el && (typeof el.getClientRects !== 'function' || el.getClientRects().length > 0);
      return Boolean(check(this.canvas) || check(this.miniCanvas));
    }

    _needsAnimation() {
      if (this.destroyed || isDocHidden() || !this._isVisible() || this.reducedMotion) return false;
      if (this.pointer.active || this.pointer.smoothAlpha > 0.015) return true;
      if (this.smoothBeat > 0.004 || this._liveBeat(nowMs()) > 0) return true;
      if (this.speaking && this.width > 48) return true;
      if (this.playing && this.cells) return true;
      return false;
    }

    _refresh() {
      if (this._needsAnimation()) {
        this._ensureLoop();
      } else {
        if (this.rafId) {
          cancelAnimationFrame(this.rafId);
          this.rafId = null;
        }
        this.renderOnce(nowMs());
      }
    }

    _onVisibility() {
      if (isDocHidden()) {
        if (this.rafId) {
          cancelAnimationFrame(this.rafId);
          this.rafId = null;
        }
      } else {
        this._refresh();
      }
    }

    _ensureLoop() {
      if (this.rafId || this.destroyed || this.reducedMotion) return;
      this.lastTs = nowMs();
      this.rafId = requestAnimationFrame(this._onFrame);
    }

    _onFrame(ts) {
      this.rafId = null;
      if (this.destroyed || isDocHidden() || this.reducedMotion) return;

      const highFreq =
        this.pointer.active ||
        this.pointer.smoothAlpha > 0.015 ||
        this.smoothBeat > 0.004 ||
        this._liveBeat(ts) > 0;

      if (highFreq || ts - this.lastDrawTs >= COVER_IDLE_FRAME_MS) {
        const dt = Math.min(0.05, Math.max(0.001, (ts - this.lastTs) / 1000));
        this.lastTs = ts;
        this.lastDrawTs = ts;

        const targetAlpha = this.pointer.active ? 1 : 0;
        this.pointer.smoothAlpha += (targetAlpha - this.pointer.smoothAlpha) * Math.min(1, dt * 10);

        const targetBeat = this._liveBeat(ts);
        const rate = targetBeat > this.smoothBeat ? 18 : 5;
        this.smoothBeat += (targetBeat - this.smoothBeat) * Math.min(1, dt * rate);
        if (this.smoothBeat < 0.002) this.smoothBeat = 0;

        this.renderOnce(ts);
      }

      if (this._needsAnimation()) {
        this.rafId = requestAnimationFrame(this._onFrame);
      }
    }

    renderOnce(ts = nowMs()) {
      if (this.ctx) {
        const isCompact = this.width <= 48 || this.height <= 48;
        this._drawAsciiMatrix(
          this.ctx,
          this.width,
          this.height,
          isCompact ? this.miniCols : this.cols,
          isCompact ? this.miniRows : this.rows,
          isCompact ? this.miniCells : this.cells,
          ts,
          !isCompact
        );
      }
      if (this.miniCtx) {
        this._drawAsciiMatrix(
          this.miniCtx,
          this.miniSize,
          this.miniSize,
          this.miniCols,
          this.miniRows,
          this.miniCells,
          ts,
          false
        );
      }
    }

    _drawAsciiMatrix(ctx, w, h, cols, rows, cells, ts, isFull) {
      const isLight = this.theme === 'light';
      const pal = paletteFor(this.theme);
      const ramp = isFull ? ASCII_RAMP_FULL : ASCII_RAMP_COMPACT;
      const rampMax = ramp.length - 1;

      ctx.clearRect(0, 0, w, h);

      // Clear inner corner `+` registration marks cleanly on Desktop (>=80px: 10px) and Mini (<=48px: 4px).
      const pad = w >= 80 && h >= 80 ? 10 : w <= 48 || h <= 48 ? 4 : 6;
      const innerW = Math.max(8, w - pad * 2);
      const innerH = Math.max(8, h - pad * 2);
      const cellW = innerW / cols;
      const cellH = innerH / rows;
      const fontSize = isFull
        ? clamp(Math.floor(cellH * 1.05 * 2) / 2, 5.5, 8.5)
        : 6;

      ctx.font = `400 ${fontSize}px ${MONO_FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      // Empty / no-cover state: crisp `·` grid + centered `[ NO SIGNAL ]`
      if (!cells) {
        ctx.fillStyle = rgba(pal.ghost, isLight ? 0.44 : 0.46);
        for (let gy = 0; gy < rows; gy++) {
          const cy = pad + (gy + 0.5) * cellH;
          for (let gx = 0; gx < cols; gx++) {
            const cx = pad + (gx + 0.5) * cellW;
            ctx.fillText('·', cx, cy);
          }
        }
        if (isFull) {
          const label = '[ NO SIGNAL ]';
          ctx.font = `400 9.5px ${MONO_FONT}`;
          const tw = ctx.measureText(label).width + 10;
          const th = 16;
          ctx.fillStyle = pal.screenBg;
          ctx.fillRect(Math.round((w - tw) / 2), Math.round((h - th) / 2), Math.round(tw), th);
          ctx.fillStyle = rgba(pal.muted, 0.9);
          ctx.fillText(label, w / 2, h / 2 + 0.5);
        } else {
          ctx.fillStyle = rgba(pal.compass, 0.9);
          ctx.fillText('+', w / 2, h / 2 + 0.5);
        }
        ctx.textAlign = 'start';
        return;
      }

      const beat = this.reducedMotion ? 0 : this.smoothBeat;
      const hasPointer = isFull && !this.reducedMotion && this.pointer.smoothAlpha > 0.015;
      const px = this.pointer.x;
      const py = this.pointer.y;

      // Subtle 1.2s ~3% signal shimmer tick (only while playing & not reduced-motion)
      const shimmerTick = Math.floor(ts / SHIMMER_PERIOD_MS);
      const shimmerActive =
        !this.reducedMotion && this.playing && (ts % SHIMMER_PERIOD_MS) < SHIMMER_ACTIVE_MS;

      // Speaking 4s Warm Amber horizontal scanline (single row only, never full-frame wash)
      let scanRow = -1;
      if (isFull && this.speaking && !this.reducedMotion) {
        const phase = (ts % SCANLINE_PERIOD_MS) / SCANLINE_PERIOD_MS;
        const tri = phase < 0.5 ? phase * 2 : (1 - phase) * 2;
        scanRow = Math.min(rows - 1, Math.floor(tri * rows));
      }

      // Three crisp monochrome luminance opacity tiers (Light archival ink 0.38..0.94 matches Dark contrast parity)
      const tierLow = rgba(pal.text, 0.38);
      const tierMid = rgba(pal.text, 0.68);
      const tierHi = rgba(pal.text, isLight ? 0.94 : 1.0);
      const ghostInk = rgba(pal.ghost, isLight ? 0.28 : 0.32);

      for (let gy = 0; gy < rows; gy++) {
        const cy = pad + (gy + 0.5) * cellH;
        const ny = (gy + 0.5) / rows;
        const isScanRow = gy === scanRow;

        for (let gx = 0; gx < cols; gx++) {
          const cx = pad + (gx + 0.5) * cellW;
          const nx = (gx + 0.5) / cols;
          const c = cells[gy * cols + gx];
          const lum = c ? c.lum : 0;

          // Clip pure bright paper highlights in Light Mode so archival paper stays clean.
          if (isLight && lum > 0.90) {
            if (isScanRow) {
              ctx.fillStyle = rgba(pal.human, 0.34);
              ctx.fillText('·', cx, cy);
            }
            continue;
          }

          // Dark: bright pixel -> dense glyph. Light: crisp archival ink parity (gamma 1.02).
          let density = isLight ? Math.pow(clamp(1 - lum, 0, 1), 1.02) : lum;

          if (hasPointer) {
            const distP = Math.hypot(nx - px, ny - py);
            if (distP < 0.28) {
              const falloff = Math.cos((distP / 0.28) * (Math.PI / 2));
              density = clamp(density + falloff * falloff * 0.22 * this.pointer.smoothAlpha, 0, 1);
            }
          }

          let level = Math.round(density * rampMax);

          // Real beat energy lifts only the brightest ~10% cells by 1 glyph step (zero jitter when silent)
          if (beat > 0.08 && density >= 0.78 && level < rampMax) {
            level = Math.min(rampMax, level + (beat > 0.22 ? 1 : 0));
          }

          // Subtle 1.2s ~3% signal shimmer (+/- 1 glyph step)
          if (shimmerActive && level > 0) {
            const rnd = cellHash(shimmerTick, gx, gy);
            if (rnd < 0.03) {
              level = clamp(level + (rnd < 0.015 ? 1 : -1), 1, rampMax);
            }
          }

          const glyph = ramp[level];
          if (glyph === ' ') {
            if (!isLight || isScanRow) {
              ctx.fillStyle = isScanRow ? rgba(pal.human, 0.36) : ghostInk;
              ctx.fillText('·', cx, cy);
            }
            continue;
          }

          if (isScanRow) {
            ctx.fillStyle = rgba(density >= 0.65 ? pal.humanBright : pal.human, isLight ? 0.92 : density >= 0.4 ? 0.92 : 0.58);
          } else if (density >= 0.72) {
            ctx.fillStyle = tierHi;
          } else if (density >= 0.38) {
            ctx.fillStyle = tierMid;
          } else {
            ctx.fillStyle = tierLow;
          }
          ctx.fillText(glyph, cx, cy);
        }
      }

      ctx.textAlign = 'start';
    }
  }

  // =========================================================================
  // 2. ASCII Stacked Micro-Block Waveform Scrubber with -15s Outro Ruler
  // =========================================================================
  const CUE_LABEL_TEXT = '主播串场 · 尾奏';
  const CUE_LABEL_NUM = '15秒';
  const CALM_BAR_AMP = 0.26;
  const OUTRO_MIN_AMP = 0.35;
  const SNAP_PX = 6;
  const KEY_SEEK_SEC = 5;
  const FLASH_MS = 150;
  const BLOCK_H = 2;
  const BLOCK_GAP = 1;

  function normalizeCueState(state) {
    const s = String(state || '').toLowerCase();
    if (s === 'ready') return 'ready';
    if (s === 'silent' || s === 'silence') return 'silent';
    return 'pending';
  }

  class WaveformScrubber {
    constructor(canvas, opts = {}) {
      this.canvas = canvas;
      this.ctx = canvas ? canvas.getContext('2d') : null;
      this.onSeek = typeof opts.onSeek === 'function' ? opts.onSeek : null;
      this.onScrubPreview = typeof opts.onScrubPreview === 'function' ? opts.onScrubPreview : null;

      this.barCount = 68;
      this.trackKey = 'idle';
      this._allocMeasured();

      this.currentTime = 0;
      this.duration = 0;
      this.playing = false;
      this.speaking = false;
      this.theme = 'dark';
      this.autoDj = true;
      this.cueOff = false;
      this.cueState = 'pending'; // 'ready' | 'pending' | 'silent'
      this.outroLeadSec = 15;
      this.hostName = '';

      this.hoverRatio = null;
      this.dragRatio = null;
      this.dragging = false;
      this.focused = false;
      this.flashUntil = 0;
      this.flashTimer = null;
      this.lastRenderTs = 0;
      this.pulseRaf = null;
      this.lastPulseTs = 0;
      this.destroyed = false;

      this.width = 400;
      this.height = 42;
      this.dpr = 1;

      this._onPulseFrame = this._onPulseFrame.bind(this);
      this._onVisibility = () => this._syncPulse();

      if (this.canvas) {
        this._bindPointer();
      }
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', this._onVisibility);
      }
      if (typeof ResizeObserver !== 'undefined' && this.canvas) {
        this._ro = new ResizeObserver(() => {
          this.resize();
          this.render();
          this._syncPulse();
        });
        this._ro.observe(this.canvas);
      }

      this.resize();
      this.render();
      this._syncPulse();
    }

    _allocMeasured() {
      this.measuredPeak = new Float32Array(this.barCount).fill(-1);
      this.measuredSum = new Float32Array(this.barCount);
      this.measuredCount = new Uint16Array(this.barCount);
    }

    resize() {
      if (!this.canvas || !this.ctx) return;
      const rect = this.canvas.getBoundingClientRect();
      const w = Math.max(120, Math.round(rect.width || this.canvas.clientWidth || 400));
      const h = Math.max(36, Math.round(rect.height || this.canvas.clientHeight || 42));
      const dpr = getDpr();
      if (w !== this.width || h !== this.height || dpr !== this.dpr) {
        this.width = w;
        this.height = h;
        this.dpr = dpr;
        this.canvas.width = Math.round(w * dpr);
        this.canvas.height = Math.round(h * dpr);
        this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
    }

    setTrack(track) {
      this.setTrackSeed(track ? `${track.id || ''}:${track.name || ''}` : 'idle');
    }

    /** Switch to a new track identity; measured energy buckets reset when the key changes. */
    setTrackSeed(key) {
      const nextKey = String(key || 'idle');
      if (nextKey !== this.trackKey) {
        this.trackKey = nextKey;
        this.resetMeasured();
        return;
      }
      this.render();
    }

    resetMeasured() {
      this._allocMeasured();
      this.render();
    }

    /** Store real measured energy (0..1) into the bar bucket at playback progress (0..1). */
    setMeasuredEnergy(progress01, rms01) {
      const p = Number(progress01);
      const v = Number(rms01);
      if (!Number.isFinite(p) || !Number.isFinite(v)) return;
      const idx = Math.min(this.barCount - 1, Math.max(0, Math.floor(clamp(p, 0, 1) * this.barCount)));
      const e = clamp(v, 0, 1);
      this.measuredPeak[idx] = Math.max(this.measuredPeak[idx], e);
      this.measuredSum[idx] += e;
      if (this.measuredCount[idx] < 65535) this.measuredCount[idx] += 1;
      const ts = nowMs();
      if (ts - this.lastRenderTs > 66) this.render();
    }

    _measuredAmp(i) {
      const peak = this.measuredPeak[i];
      if (peak < 0 || !this.measuredCount[i]) return -1;
      const avg = this.measuredSum[i] / this.measuredCount[i];
      return clamp(0.14 + (0.6 * peak + 0.4 * avg) * 0.86, 0.14, 1);
    }

    setCueState(state) {
      this.cueState = normalizeCueState(state);
      this.render();
      this._syncPulse();
    }

    /** Backward-compatible alias of setCueState ('silence' / 'off' also accepted). */
    setOutroState(state) {
      if (String(state) === 'off') {
        this.cueOff = true;
        this.render();
        this._syncPulse();
        return;
      }
      this.cueOff = false;
      this.setCueState(state);
    }

    setState(patch = {}) {
      if (patch.currentTime !== undefined) this.currentTime = Math.max(0, Number(patch.currentTime) || 0);
      if (patch.duration !== undefined) this.duration = Math.max(0, Number(patch.duration) || 0);
      if (patch.playing !== undefined) this.playing = Boolean(patch.playing);
      if (patch.speaking !== undefined) this.speaking = Boolean(patch.speaking);
      if (patch.theme !== undefined) this.theme = patch.theme === 'light' ? 'light' : 'dark';
      if (patch.autoDj !== undefined) this.autoDj = Boolean(patch.autoDj);
      if (patch.outroLeadSec !== undefined) this.outroLeadSec = Math.max(5, Number(patch.outroLeadSec) || 15);
      if (patch.hostName !== undefined) this.hostName = String(patch.hostName || '');
      if (patch.bridgeState !== undefined) {
        this.cueOff = String(patch.bridgeState) === 'off';
        if (!this.cueOff) this.cueState = normalizeCueState(patch.bridgeState);
      }
      if (patch.cueState !== undefined) this.cueState = normalizeCueState(patch.cueState);

      if (this.canvas) {
        const pct = this.duration > 0 ? Math.round((this.currentTime / this.duration) * 100) : 0;
        this.canvas.setAttribute('aria-valuenow', String(pct));
      }
      this.render();
      this._syncPulse();
    }

    _cueVisible() {
      const lead = Math.max(15, this.outroLeadSec || 15);
      return this.autoDj && !this.cueOff && this.duration > lead;
    }

    _hasKnownDur() {
      const lead = Math.max(15, this.outroLeadSec || 15);
      return this.duration > lead;
    }

    _outroRatio() {
      return this._hasKnownDur()
        ? clamp((this.duration - this.outroLeadSec) / this.duration, 0.55, 0.96)
        : 0.86;
    }

    _snapRatio(ratio) {
      if (!this._cueVisible() || !this._hasKnownDur()) return ratio;
      const cueRatio = this._outroRatio();
      return Math.abs(ratio - cueRatio) * this.width <= SNAP_PX ? cueRatio : ratio;
    }

    _ratioFromEvent(e) {
      const rect = this.canvas.getBoundingClientRect();
      if (rect.width <= 0) return 0;
      return clamp((e.clientX - rect.left) / rect.width, 0, 1);
    }

    _commitSeek(sec) {
      if (!this.onSeek || !(this.duration > 0)) return;
      const target = clamp(sec, 0, this.duration);
      this.currentTime = target;
      this.flashUntil = nowMs() + FLASH_MS;
      this.onSeek(target);
      this.render();
      if (this.flashTimer) clearTimeout(this.flashTimer);
      this.flashTimer = setTimeout(() => {
        this.flashTimer = null;
        if (!this.destroyed) this.render();
      }, FLASH_MS + 16);
    }

    destroy() {
      this.destroyed = true;
      if (this.pulseRaf) {
        cancelAnimationFrame(this.pulseRaf);
        this.pulseRaf = null;
      }
      if (this.flashTimer) {
        clearTimeout(this.flashTimer);
        this.flashTimer = null;
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', this._onVisibility);
      }
      if (this._ro) {
        this._ro.disconnect();
        this._ro = null;
      }
    }

    _bindPointer() {
      const c = this.canvas;
      c.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        this.dragging = true;
        try {
          c.setPointerCapture(e.pointerId);
        } catch {}
        this.dragRatio = this._snapRatio(this._ratioFromEvent(e));
        this.hoverRatio = this.dragRatio;
        if (this.onScrubPreview && this.duration > 0) {
          this.onScrubPreview(this.dragRatio * this.duration, { dragging: true });
        }
        this.render();
      });

      c.addEventListener('pointermove', (e) => {
        const ratio = this._ratioFromEvent(e);
        if (this.dragging) {
          // Ghost line + time bubble only: the real seek waits for pointerup.
          this.dragRatio = this._snapRatio(ratio);
          this.hoverRatio = this.dragRatio;
        } else {
          this.hoverRatio = ratio;
        }
        if (this.onScrubPreview && this.duration > 0) {
          this.onScrubPreview(this.hoverRatio * this.duration, { dragging: this.dragging });
        }
        this.render();
      });

      c.addEventListener('pointerup', (e) => {
        if (!this.dragging) return;
        this.dragging = false;
        try {
          c.releasePointerCapture(e.pointerId);
        } catch {}
        const ratio = this.dragRatio;
        this.dragRatio = null;
        if (ratio !== null && this.duration > 0) this._commitSeek(ratio * this.duration);
        else this.render();
      });

      c.addEventListener('pointercancel', (e) => {
        this.dragging = false;
        this.dragRatio = null;
        this.hoverRatio = null;
        try {
          c.releasePointerCapture(e.pointerId);
        } catch {}
        if (this.onScrubPreview && this.duration > 0) {
          this.onScrubPreview(this.currentTime, { dragging: false });
        }
        this.render();
      });

      c.addEventListener('pointerleave', () => {
        if (!this.dragging) {
          this.hoverRatio = null;
          if (this.onScrubPreview && this.duration > 0) {
            this.onScrubPreview(this.currentTime, { dragging: false });
          }
          this.render();
        }
      });

      c.addEventListener('focus', () => {
        this.focused = true;
        this.render();
      });
      c.addEventListener('blur', () => {
        this.focused = false;
        this.render();
      });

      // ArrowUp / ArrowDown are intentionally left to the global volume shortcuts.
      c.addEventListener('keydown', (e) => {
        if (!this.duration || !this.onSeek) return;
        let target = null;
        if (e.key === 'ArrowRight') target = this.currentTime + KEY_SEEK_SEC;
        else if (e.key === 'ArrowLeft') target = this.currentTime - KEY_SEEK_SEC;
        else if (e.key === 'Home') target = 0;
        else if (e.key === 'End') target = this.duration;
        if (target === null) return;
        e.preventDefault();
        e.stopPropagation();
        this._commitSeek(target);
      });
    }

    _syncPulse() {
      const need =
        !this.destroyed &&
        this._cueVisible() &&
        this.cueState === 'pending' &&
        !isDocHidden() &&
        this.canvas &&
        (typeof this.canvas.getClientRects !== 'function' || this.canvas.getClientRects().length > 0);
      if (need && !this.pulseRaf) {
        this.pulseRaf = requestAnimationFrame(this._onPulseFrame);
      } else if (!need && this.pulseRaf) {
        cancelAnimationFrame(this.pulseRaf);
        this.pulseRaf = null;
      }
    }

    _onPulseFrame(ts) {
      this.pulseRaf = null;
      if (ts - this.lastPulseTs >= 42) {
        this.lastPulseTs = ts;
        this.render(ts);
      }
      this._syncPulse();
    }

    render(ts = nowMs()) {
      const ctx = this.ctx;
      if (!ctx) return;
      this.lastRenderTs = ts;
      const w = this.width;
      const h = this.height;
      const pal = paletteFor(this.theme);

      ctx.clearRect(0, 0, w, h);

      const railH = 12;
      const waveTop = railH + 2;
      // Lift bottom 30s tick ruler 3px higher inside the canvas so it clears `+ 04 QUEUE` cleanly.
      const rulerH = 8;
      const waveBottom = h - rulerH - 1;
      const waveH = Math.max(12, waveBottom - waveTop);
      const unitPitch = BLOCK_H + BLOCK_GAP;
      const maxBlocks = Math.max(4, Math.floor(waveH / unitPitch));

      const progress = this.duration > 0 ? clamp(this.currentTime / this.duration, 0, 1) : 0;
      const playX = progress * w;

      const showCue = this._cueVisible();
      const cueState = this.cueState;
      const isSilent = cueState === 'silent';
      const outroRatio = this._outroRatio();
      const outroX = Math.round(outroRatio * w) + 0.5;

      const pendingPulse = 0.5 + 0.5 * Math.sin((ts / 1400) * Math.PI * 2);
      // Light mode uses #944b08 (CR >= 5.8:1 on #f6f5f0); Dark mode uses #e59a3c (CR ~8.5:1 on #101010).
      const cueRgb = this.theme === 'light' ? pal.humanBright : pal.human;
      const cueAlpha = cueState === 'ready' ? 1 : isSilent ? 0.92 : 0.88 + 0.12 * pendingPulse;

      const playedInk = rgba(pal.text, 0.94);
      // High-visibility unplayed bars: #5c5c5c dark (>= 3.1:1) / #8e8a80 light (>= 3.2:1).
      const unplayedInk = rgba(pal.unplayed, 1);
      const hoverPreviewInk = rgba(pal.muted, 0.8);
      const outroUnplayedInk = isSilent ? unplayedInk : rgba(cueRgb, this.theme === 'light' ? 0.52 : 0.42);

      const hoverTarget = this.hoverRatio;
      const previewLo = hoverTarget !== null ? Math.min(progress, hoverTarget) : -1;
      const previewHi = hoverTarget !== null ? Math.max(progress, hoverTarget) : -1;

      // Adaptive column count on narrow canvases (< 300px) so every bar stays >= 3.5px wide (crisp `==` dashes).
      const cols = w < 300 ? Math.max(36, Math.min(this.barCount, Math.floor(w / 5))) : this.barCount;
      const step = w / cols;
      const barW = Math.max(3.5, Math.floor((step - 1.5) * 2) / 2);
      const playedCols = this.duration > 0 ? clamp(Math.round(progress * cols), 0, cols) : 0;

      for (let i = 0; i < cols; i++) {
        const bx = i * step + (step - barW) / 2;
        const ratio = (i + 0.5) / cols;
        const played = this.duration > 0 && i < playedCols;
        const inOutro = showCue && ratio >= outroRatio;
        const inHoverPreview =
          hoverTarget !== null && !played && this.duration > 0 && ratio >= previewLo && ratio <= previewHi;

        let amp = CALM_BAR_AMP;
        if (played) {
          const bucketIdx = Math.min(this.barCount - 1, Math.floor(ratio * this.barCount));
          const measured = this._measuredAmp(bucketIdx);
          if (measured >= 0) amp = measured;
          else if (inOutro) amp = Math.max(amp, OUTRO_MIN_AMP);
        } else if (inOutro) {
          amp = Math.max(amp, OUTRO_MIN_AMP);
        }

        // Identical >= 2 stacked 2px slice floor (`==`) for BOTH played and unplayed bars (zero playhead dip).
        const blocks = clamp(Math.round(amp * maxBlocks), 2, maxBlocks);
        let fill;
        if (played) {
          fill = inOutro && !isSilent ? rgba(cueRgb, 0.96) : playedInk;
        } else if (inHoverPreview) {
          fill = inOutro && !isSilent ? rgba(cueRgb, 0.68) : hoverPreviewInk;
        } else {
          fill = inOutro ? outroUnplayedInk : unplayedInk;
        }

        ctx.fillStyle = fill;
        for (let b = 0; b < blocks; b++) {
          const by = waveBottom - (b + 1) * unitPitch + BLOCK_GAP;
          if (by < waveTop) break;
          ctx.fillRect(bx, by, barW, BLOCK_H);
        }
      }

      // Whisper-subtle 30s tick ruler along the bottom baseline (`╵····╵`)
      this._drawTickRuler(ctx, w, h, pal);

      // -15s outro zone (ONLY when duration > 15): 1px baseline + dashed `┊` + `-15s` top tag
      let cueLabelShown = false;
      if (showCue) {
        const baseY = Math.round(waveBottom + 0.5) + 0.5;
        ctx.strokeStyle = rgba(cueRgb, isSilent ? 0.5 : 0.85);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(outroX, baseY);
        ctx.lineTo(w, baseY);
        ctx.stroke();

        // Dashed vertical `┊` cue line
        ctx.save();
        ctx.strokeStyle = rgba(cueRgb, cueAlpha);
        ctx.lineWidth = 1;
        if (typeof ctx.setLineDash === 'function') ctx.setLineDash([2, 2]);
        ctx.beginPath();
        ctx.moveTo(outroX, 11);
        ctx.lineTo(outroX, baseY);
        ctx.stroke();
        ctx.restore();

        const nearCue =
          this.hoverRatio !== null && !this.dragging && Math.abs(this.hoverRatio * w - outroX) <= 14;
        cueLabelShown = !this.dragging && (nearCue || (this.focused && this.hoverRatio === null));

        if (cueLabelShown) {
          this._drawCueLabel(ctx, w, outroX, pal, cueRgb);
        } else {
          // Compact `-15s` mono engineering marker above the dashed cue line
          ctx.font = `400 9.5px ${MONO_FONT}`;
          const tag = `-${Math.round(this.outroLeadSec)}s`;
          const tw = ctx.measureText(tag).width;
          const tx = clamp(outroX - tw / 2, 2, w - tw - 2);
          ctx.fillStyle = rgba(cueRgb, cueAlpha);
          ctx.textBaseline = 'middle';
          ctx.fillText(tag, tx, 6);
        }
      }

      // Hover / drag ghost line + bracketed `[MM:SS]` tooltip below bars (mutually exclusive with cue label)
      if (this.hoverRatio !== null && !cueLabelShown) {
        const hx = Math.round(this.hoverRatio * w) + 0.5;
        ctx.strokeStyle = rgba(pal.text, this.dragging ? 0.78 : 0.38);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(hx, waveTop - 1);
        ctx.lineTo(hx, waveBottom);
        ctx.stroke();

        if (this.duration > 0) {
          const previewText = fmtTimeBracket(this.hoverRatio * this.duration);
          ctx.font = `400 9.5px ${MONO_FONT}`;
          const tw = Math.ceil(ctx.measureText(previewText).width + 8);
          const bx = clamp(Math.round(hx - tw / 2), 1, w - tw - 1);
          const byTop = h - 13;
          ctx.fillStyle = pal.bubbleBg;
          roundRectPath(ctx, bx, byTop, tw, 12, 2);
          ctx.fill();
          ctx.strokeStyle = pal.bubbleBorder;
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.fillStyle = pal.bubbleText;
          ctx.textBaseline = 'middle';
          ctx.fillText(previewText, bx + 4, byTop + 6.5);
        }
      }

      // Razor-sharp 1px Chalk playhead + 5px square top cap, snapped to column gap boundary so it never slices a bar.
      if (this.duration > 0 || this.playing) {
        const snappedX = this.duration > 0 ? playedCols * step : playX;
        const cx = Math.round(clamp(snappedX, 2, w - 3));
        const flashing = ts < this.flashUntil;
        ctx.fillStyle = pal.cursor;
        ctx.fillRect(cx, waveTop - 2, flashing ? 2 : 1, waveBottom - waveTop + 3);
        const cap = flashing ? 6 : 5;
        ctx.fillRect(cx - Math.floor(cap / 2), waveTop - 4, cap, cap);
      }
    }

    _drawTickRuler(ctx, w, h, pal) {
      // Lifted 3px higher inside the canvas so the 30s ruler never crowds the `+ 04 QUEUE` seam below.
      const y = h - 5;
      ctx.fillStyle = rgba(pal.ghost, 0.58);
      // Subtle dotted baseline
      const dotSpacing = 8;
      for (let x = 4; x < w - 2; x += dotSpacing) {
        ctx.fillRect(x, y, 1, 1);
      }
      // 30s major ticks (`╵`) when track duration is known
      if (this.duration >= 30) {
        ctx.fillStyle = rgba(pal.compass, 0.78);
        for (let sec = 30; sec < this.duration; sec += 30) {
          const tx = Math.round((sec / this.duration) * w);
          if (tx > 2 && tx < w - 2) {
            ctx.fillRect(tx, y - 2, 1, 3);
          }
        }
      }
    }

    _drawCueLabel(ctx, w, outroX, pal, cueRgb) {
      const cjkFont = `400 11px ${CJK_FONT}`;
      const monoFont = `400 11px ${MONO_FONT}`;
      ctx.font = cjkFont;
      const textW = ctx.measureText(CUE_LABEL_TEXT).width;
      ctx.font = monoFont;
      const numW = ctx.measureText(CUE_LABEL_NUM).width;
      const totalW = textW + 2 + numW;
      const alignRight = outroX + 8 + totalW > w - 2;
      const tx = alignRight ? Math.max(2, outroX - 8 - totalW) : outroX + 8;

      ctx.textBaseline = 'middle';
      ctx.fillStyle = rgba(cueRgb, 1);
      ctx.font = cjkFont;
      ctx.fillText(CUE_LABEL_TEXT, tx, 6.5);
      ctx.font = monoFont;
      ctx.fillText(CUE_LABEL_NUM, tx + textW + 2, 6.5);
    }
  }

  // =========================================================================
  // 3. ASCII Character-Matrix Emotional Coordinate Pad (XY Touchpad)
  // =========================================================================
  const MOOD_GLOW_RADIUS = 0.28;
  const MOOD_KEY_STEP = 0.25;
  const HOLD_COMMIT_MS = 500;
  const HOLD_VISIBLE_MS = 120;
  const HOLD_MOVE_TOLERANCE_PX = 6;
  const DBLCLICK_GRACE_MS = 280;
  const MOOD_TICK_PX = 12;
  const TRAIL_MAX_POINTS = 6;
  const TRAIL_FADE_MS = 600;
  const TRAIL_GLYPHS = ['+', '*', ':', '·', '·', '·'];
  const DEFAULT_ERROR_TEXT = '没调上 · 点此重试';

  // Quadrants share unified Warm Amber; subtle density differentiation only (zero emerald).
  const QUADRANT_DOT_STYLE = {
    surge: { dense: true, sparse: false },
    drive: { dense: false, sparse: false },
    tipsy: { dense: false, sparse: false },
    zen: { dense: false, sparse: true },
  };

  class MoodXYPad {
    constructor(canvas, opts = {}) {
      this.canvas = canvas;
      this.ctx = canvas ? canvas.getContext('2d') : null;
      const preview = opts.onPreview || opts.onChange;
      this.onPreview = typeof preview === 'function' ? preview : null;
      this.onCommit = typeof opts.onCommit === 'function' ? opts.onCommit : null;

      this.x = 0; // [-1, 1] left=-1, right=+1
      this.y = 0; // [-1, 1] bottom=-1, top=+1
      this.dispX = 0;
      this.dispY = 0;
      this.hover = null;
      this.dragging = false;
      this.busy = false;
      this.theme = 'dark';
      this.dirty = false;
      this.error = null; // { message, onRetry }
      this.errorRect = null;
      this.hold = null; // { startTs, sx, sy, timer }
      this.holdFlashUntil = 0;
      this.holdCommitted = false;
      this.lastRetryTs = 0;
      this.pendingCommitTimer = null;
      this.trail = []; // [{ x, y, ts }] up to 6 recent drag points
      this.destroyed = false;

      this.width = 280;
      this.height = 112;
      this.dpr = 1;
      this.rafId = null;

      this._onFrame = this._onFrame.bind(this);
      this._onVisibility = () => {
        if (isDocHidden()) {
          if (this.rafId) {
            cancelAnimationFrame(this.rafId);
            this.rafId = null;
          }
        } else if (this.busy || this.dragging || this.hold || this.trail.length) {
          this._ensureLoop();
        }
      };

      if (this.canvas) {
        this._bindEvents();
      }
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', this._onVisibility);
      }
      if (typeof ResizeObserver !== 'undefined' && this.canvas) {
        this._ro = new ResizeObserver(() => {
          this.resize();
          this.renderOnce(nowMs());
        });
        this._ro.observe(this.canvas);
      }

      this.resize();
      this.renderOnce(nowMs());
    }

    resize() {
      if (!this.canvas || !this.ctx) return;
      const rect = this.canvas.getBoundingClientRect();
      const w = Math.max(120, Math.round(rect.width || this.canvas.clientWidth || 280));
      const h = Math.max(76, Math.round(rect.height || this.canvas.clientHeight || 112));
      const dpr = getDpr();
      if (w !== this.width || h !== this.height || dpr !== this.dpr) {
        this.width = w;
        this.height = h;
        this.dpr = dpr;
        this.canvas.width = Math.round(w * dpr);
        this.canvas.height = Math.round(h * dpr);
        this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
    }

    setTheme(theme) {
      this.theme = theme === 'light' ? 'light' : 'dark';
      this.renderOnce(nowMs());
    }

    setBusy(bool) {
      this.busy = Boolean(bool);
      if (this.busy) this._ensureLoop();
      else this.renderOnce(nowMs());
    }

    /** Backward-compatible alias of setBusy. */
    setLoading(bool) {
      this.setBusy(bool);
    }

    /** Show an inline retry box; clicking it calls onRetry and clears the error. Pass null to clear. */
    setError(message, onRetry) {
      if (!message) {
        this.error = null;
      } else {
        this.error = {
          message: typeof message === 'string' ? message : DEFAULT_ERROR_TEXT,
          onRetry: typeof onRetry === 'function' ? onRetry : null,
        };
      }
      if (this.canvas && !this.error) this.canvas.style.cursor = '';
      this.renderOnce(nowMs());
    }

    setCoord(x, y, { silent = true } = {}) {
      const nx = Number.isFinite(Number(x)) ? clamp(Number(x), -1, 1) : 0;
      const ny = Number.isFinite(Number(y)) ? clamp(Number(y), -1, 1) : 0;
      this.x = Math.round(nx * 100) / 100;
      this.y = Math.round(ny * 100) / 100;
      if (silent) {
        this.dirty = false;
        this.dispX = this.x;
        this.dispY = this.y;
        this.renderOnce(nowMs());
      } else {
        this.dirty = true;
        this._ensureLoop();
        this._emitPreview();
      }
    }

    getMood() {
      return describeMoodCoordClient(this.x, this.y);
    }

    _emitPreview() {
      if (this.onPreview) this.onPreview(describeMoodCoordClient(this.x, this.y));
    }

    _commit(mode) {
      this._cancelPendingCommit();
      this.dirty = false;
      this.error = null;
      if (this.canvas) this.canvas.style.cursor = '';
      const mood = describeMoodCoordClient(this.x, this.y);
      if (this.onCommit) this.onCommit({ ...mood, mode: mode === 'now' ? 'now' : 'next' });
      this.renderOnce(nowMs());
    }

    _scheduleNextCommit() {
      this._cancelPendingCommit();
      // Short grace window so a double-click becomes one 'now' commit instead of next+now.
      this.pendingCommitTimer = setTimeout(() => {
        this.pendingCommitTimer = null;
        this._commit('next');
      }, DBLCLICK_GRACE_MS);
    }

    _cancelPendingCommit() {
      if (this.pendingCommitTimer) {
        clearTimeout(this.pendingCommitTimer);
        this.pendingCommitTimer = null;
      }
    }

    _cancelHold() {
      if (this.hold) {
        clearTimeout(this.hold.timer);
        this.hold = null;
      }
    }

    _pushTrail(x, y, ts) {
      const last = this.trail[0];
      if (last && Math.hypot(x - last.x, y - last.y) < 0.08) return;
      this.trail.unshift({ x, y, ts });
      if (this.trail.length > TRAIL_MAX_POINTS) {
        this.trail.length = TRAIL_MAX_POINTS;
      }
    }

    _layout(w = this.width, h = this.height) {
      // Reserve clean outer label gutters and tighten tickY <= 7px on compact heights (<= 116px)
      // so the bottom tick keeps >= 5px clear air above the `[ 深夜微醺 ]` badge on Mobile.
      const compactH = h <= 116;
      const labelGutter = compactH ? 25 : 23;
      const maxTickY = compactH ? 7 : MOOD_TICK_PX;
      const maxPadY = Math.max(labelGutter + 4, Math.floor((h - 32) / 2));
      const desiredTick = Math.min(maxTickY, Math.max(4, Math.floor((h - labelGutter * 2 - 34) / 2)));
      const padY = Math.max(labelGutter + 4, Math.min(maxPadY, labelGutter + desiredTick));
      const padX = Math.min(26, Math.max(16, Math.round(w * 0.08)));
      return {
        labelGutter,
        padX,
        padY,
        tickX: Math.min(MOOD_TICK_PX, Math.max(6, padX - 4)),
        tickY: Math.min(maxTickY, Math.max(4, padY - labelGutter)),
        innerW: Math.max(40, w - padX * 2),
        innerH: Math.max(30, h - padY * 2),
      };
    }

    _coordFromEvent(e) {
      const rect = this.canvas.getBoundingClientRect();
      const { padX, padY } = this._layout(rect.width, rect.height);
      const uw = Math.max(1, rect.width - padX * 2);
      const uh = Math.max(1, rect.height - padY * 2);
      const nx = clamp(((e.clientX - rect.left - padX) / uw) * 2 - 1, -1, 1);
      const ny = clamp(1 - ((e.clientY - rect.top - padY) / uh) * 2, -1, 1);
      return { x: Math.round(nx * 100) / 100, y: Math.round(ny * 100) / 100 };
    }

    _hitErrorPill(e) {
      if (!this.error || !this.errorRect) return false;
      const rect = this.canvas.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const r = this.errorRect;
      return px >= r.x - 4 && px <= r.x + r.w + 4 && py >= r.y - 4 && py <= r.y + r.h + 4;
    }

    _retry() {
      const retry = this.error && this.error.onRetry;
      this.error = null;
      this.lastRetryTs = nowMs();
      if (this.canvas) this.canvas.style.cursor = '';
      this.renderOnce(nowMs());
      if (retry) retry();
    }

    destroy() {
      this.destroyed = true;
      this._cancelPendingCommit();
      this._cancelHold();
      if (this.rafId) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', this._onVisibility);
      }
      if (this._ro) {
        this._ro.disconnect();
        this._ro = null;
      }
    }

    _bindEvents() {
      const c = this.canvas;

      c.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        if (this._hitErrorPill(e)) {
          e.preventDefault();
          this._retry();
          return;
        }
        this._cancelPendingCommit();
        this.dragging = true;
        try {
          c.setPointerCapture(e.pointerId);
        } catch {}
        const p = this._coordFromEvent(e);
        const ts = nowMs();
        this._pushTrail(this.x, this.y, ts);
        this.x = p.x;
        this.y = p.y;
        this.dispX = p.x;
        this.dispY = p.y;
        this.dirty = true;
        this._cancelHold();
        const hold = { startTs: ts, sx: e.clientX, sy: e.clientY, timer: null };
        hold.timer = setTimeout(() => {
          if (this.hold !== hold || !this.dragging) return;
          this.hold = null;
          this.holdFlashUntil = nowMs() + 260;
          this.holdCommitted = true;
          this._commit('now');
          this._ensureLoop();
        }, HOLD_COMMIT_MS);
        this.hold = hold;
        this.holdCommitted = false;
        this._ensureLoop();
        this._emitPreview();
      });

      c.addEventListener('pointermove', (e) => {
        if (this.error && !this.dragging) {
          c.style.cursor = this._hitErrorPill(e) ? 'pointer' : '';
        }
        const p = this._coordFromEvent(e);
        this.hover = p;
        if (this.dragging) {
          if (this.hold && Math.hypot(e.clientX - this.hold.sx, e.clientY - this.hold.sy) > HOLD_MOVE_TOLERANCE_PX) {
            this._cancelHold();
          }
          if (p.x !== this.x || p.y !== this.y) {
            this._pushTrail(this.x, this.y, nowMs());
            this.x = p.x;
            this.y = p.y;
            this.dispX = p.x;
            this.dispY = p.y;
            this.dirty = true;
            this.holdCommitted = false;
            this._emitPreview();
          }
        }
        this._ensureLoop();
      });

      c.addEventListener('pointerup', (e) => {
        if (!this.dragging) return;
        this.dragging = false;
        try {
          c.releasePointerCapture(e.pointerId);
        } catch {}
        this._cancelHold();
        if (!this.holdCommitted) this._scheduleNextCommit();
        this.holdCommitted = false;
        if (this.trail.length) this._ensureLoop();
        else this.renderOnce(nowMs());
      });

      c.addEventListener('pointercancel', (e) => {
        if (!this.dragging) return;
        this.dragging = false;
        this._cancelHold();
        this.holdCommitted = false;
        try {
          c.releasePointerCapture(e.pointerId);
        } catch {}
        this.renderOnce(nowMs());
      });

      c.addEventListener('pointerleave', () => {
        this.hover = null;
        if (!this.dragging) this.renderOnce(nowMs());
      });

      c.addEventListener('dblclick', (e) => {
        if (this._hitErrorPill(e) || nowMs() - this.lastRetryTs < 350) return;
        this._commit('now');
      });

      c.addEventListener('blur', () => {
        if (this.pendingCommitTimer) {
          this._commit('next');
        } else if (this.dirty) {
          this._commit('next');
        }
      });

      c.addEventListener('keydown', (e) => {
        let moved = false;
        if (e.key === 'ArrowLeft') {
          this.x = clamp(this.x - MOOD_KEY_STEP, -1, 1);
          moved = true;
        } else if (e.key === 'ArrowRight') {
          this.x = clamp(this.x + MOOD_KEY_STEP, -1, 1);
          moved = true;
        } else if (e.key === 'ArrowUp') {
          this.y = clamp(this.y + MOOD_KEY_STEP, -1, 1);
          moved = true;
        } else if (e.key === 'ArrowDown') {
          this.y = clamp(this.y - MOOD_KEY_STEP, -1, 1);
          moved = true;
        } else if (e.key === '0' || e.key === 'Home') {
          this.x = 0;
          this.y = 0;
          moved = true;
        } else if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          this._commit(e.shiftKey ? 'now' : 'next');
          return;
        }
        if (!moved) return;
        // Arrow keys only preview; nothing is committed until Enter or blur.
        e.preventDefault();
        e.stopPropagation();
        this.x = Math.round(this.x * 100) / 100;
        this.y = Math.round(this.y * 100) / 100;
        this.dirty = true;
        this._ensureLoop();
        this._emitPreview();
      });
    }

    _ensureLoop() {
      if (this.rafId || this.destroyed || isDocHidden()) return;
      this.rafId = requestAnimationFrame(this._onFrame);
    }

    _onFrame(ts) {
      this.rafId = null;
      if (this.destroyed || isDocHidden()) return;
      this.dispX += (this.x - this.dispX) * 0.26;
      this.dispY += (this.y - this.dispY) * 0.26;

      // Prune expired drag trail points (> 600ms after release)
      if (this.trail.length) {
        const now = nowMs();
        this.trail = this.trail.filter((pt) => now - pt.ts < TRAIL_FADE_MS);
      }

      this.renderOnce(ts);

      const settling = Math.abs(this.x - this.dispX) > 0.004 || Math.abs(this.y - this.dispY) > 0.004;
      const animating =
        this.dragging || this.busy || this.hold || ts < this.holdFlashUntil || this.trail.length > 0;
      if (settling || animating) {
        this.rafId = requestAnimationFrame(this._onFrame);
      }
    }

    _drawRectPerimeterProgress(ctx, cx, cy, rw, rh, prog) {
      const halfW = rw / 2;
      const halfH = rh / 2;
      const x0 = cx - halfW;
      const y0 = cy - halfH;
      const x1 = cx + halfW;
      const y1 = cy + halfH;
      const perim = 2 * (rw + rh);
      let rem = clamp(prog, 0, 1) * perim;

      const segments = [
        [x0, y0, x1, y0, rw],
        [x1, y0, x1, y1, rh],
        [x1, y1, x0, y1, rw],
        [x0, y1, x0, y0, rh],
      ];

      ctx.beginPath();
      ctx.moveTo(x0, y0);
      for (const [sx, sy, ex, ey, segLen] of segments) {
        if (rem <= 0) break;
        if (rem >= segLen) {
          ctx.lineTo(ex, ey);
          rem -= segLen;
        } else {
          const frac = rem / segLen;
          ctx.lineTo(sx + (ex - sx) * frac, sy + (ey - sy) * frac);
          rem = 0;
        }
      }
      ctx.stroke();
    }

    renderOnce(ts = nowMs()) {
      const ctx = this.ctx;
      if (!ctx) return;
      const w = this.width;
      const h = this.height;
      const pal = paletteFor(this.theme);
      const human = pal.human;
      ctx.clearRect(0, 0, w, h);

      const { labelGutter, padX, padY, tickX, tickY, innerW, innerH } = this._layout(w, h);
      const cols = Math.max(11, Math.round(innerW / 13));
      const rows = Math.max(5, Math.round(innerH / 12));

      const puckPx = padX + ((this.dispX + 1) / 2) * innerW;
      const puckPy = padY + ((1 - this.dispY) / 2) * innerH;
      const busyPulse = this.busy ? 0.5 + 0.5 * Math.sin(ts * 0.009) : 0;

      // 1) Crisp `─` / `│` center axes (raised #969288 on warm Light paper) + `┼` center origin glyph
      const midX = Math.round(padX + innerW / 2) + 0.5;
      const midY = Math.round(padY + innerH / 2) + 0.5;
      ctx.strokeStyle = this.theme === 'light' ? 'rgba(150, 146, 136, 0.85)' : rgba(pal.lineStrong, 0.52);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padX, midY);
      ctx.lineTo(w - padX, midY);
      ctx.moveTo(midX, padY);
      ctx.lineTo(midX, h - padY);
      ctx.stroke();

      let hoverPx = null;
      let hoverPy = null;
      if (this.hover && !this.dragging) {
        hoverPx = padX + ((this.hover.x + 1) / 2) * innerW;
        hoverPy = padY + ((1 - this.hover.y) / 2) * innerH;
      }

      // 2) Monospace ASCII character grid (`·` distant -> `:` Compass Gold -> `+`/`*` Warm Amber)
      ctx.font = `400 10px ${MONO_FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      for (let r = 0; r < rows; r++) {
        const qy = 1 - (r / (rows - 1)) * 2;
        const dy = padY + (r / (rows - 1)) * innerH;
        for (let c = 0; c < cols; c++) {
          const qx = (c / (cols - 1)) * 2 - 1;
          const dx = padX + (c / (cols - 1)) * innerW;

          // Skip immediate reticle footprint so `(+)` / `[╬]` reads razor-sharp
          if (Math.abs(dx - puckPx) < 11 && Math.abs(dy - puckPy) < 7) continue;

          // Axis-normalized distance: true proportional ellipse, zero vertical banding.
          const d = Math.hypot((dx - puckPx) / innerW, (dy - puckPy) / innerH);
          let proximity = clamp(1 - d / MOOD_GLOW_RADIUS, 0, 1);
          proximity *= proximity;

          const quadrant = qx <= 0 ? (qy >= 0 ? 'surge' : 'tipsy') : qy >= 0 ? 'drive' : 'zen';
          const style = QUADRANT_DOT_STYLE[quadrant];
          if (style.sparse && proximity <= 0.06 && (r + c) % 2 === 1) continue;

          let hoverBoost = 0;
          if (hoverPx !== null) {
            const dH = Math.hypot(dx - hoverPx, dy - hoverPy);
            if (dH < 32) hoverBoost = (1 - dH / 32) * 0.35;
          }

          let glyph = '·';
          const isLight = this.theme === 'light';
          // Light mode ripple uses crisp #9a4e08 (alpha 0.58..0.95) for archival paper parity with Dark mode.
          const lightRippleRgb = [154, 78, 8];
          if (proximity > 0.45) {
            glyph = style.dense ? '#' : '*';
            ctx.fillStyle = isLight
              ? rgba(lightRippleRgb, clamp(0.84 + proximity * 0.11 + busyPulse * 0.05, 0.84, 0.95))
              : rgba(human, clamp(0.5 + proximity * 0.45 + busyPulse * 0.12, 0.5, 0.96));
          } else if (proximity > 0.18) {
            glyph = '+';
            ctx.fillStyle = isLight
              ? rgba(lightRippleRgb, clamp(0.70 + proximity * 0.25, 0.70, 0.92))
              : rgba(human, clamp(0.28 + proximity * 0.65, 0.28, 0.85));
          } else if (proximity > 0.05) {
            glyph = ':';
            ctx.fillStyle = isLight
              ? rgba(lightRippleRgb, clamp(0.58 + proximity * 0.32 + hoverBoost * 0.15, 0.58, 0.86))
              : rgba(pal.compass, clamp(0.42 + proximity * 0.8 + hoverBoost * 0.3, 0.4, 0.85));
          } else {
            ctx.fillStyle = rgba(pal.ghost, clamp(0.55 + hoverBoost * 0.4, 0.5, 0.92));
          }
          ctx.fillText(glyph, dx, dy);
        }
      }

      // Origin `┼` glyph
      if (Math.abs(midX - puckPx) > 10 || Math.abs(midY - puckPy) > 7) {
        ctx.fillStyle = rgba(pal.compass, 0.72);
        ctx.fillText('┼', midX, midY);
      }

      // 3) Active Warm Amber outer edge ticks tracking puck position (strictly inside y ∈ [labelGutter, h - labelGutter])
      // Note: No grey vertical end-caps (`├`/`┤`) on horizontal axis tips, so amber projection ticks never collide into a `┴` tangle.
      const tx = Math.round(puckPx) + 0.5;
      const ty = Math.round(puckPy) + 0.5;
      const topStart = Math.max(labelGutter, padY - 1 - tickY);
      const topEnd = Math.max(topStart, padY - 1);
      const botStart = Math.min(h - labelGutter, h - padY + 1);
      const botEnd = Math.min(h - labelGutter, h - padY + 1 + tickY);

      if (Math.abs(tx - midX) > 6) {
        ctx.font = `400 9px ${MONO_FONT}`;
        ctx.fillStyle = rgba(pal.compass, 0.72);
        const topTickGlyphY = Math.max(labelGutter + 3, padY - 5);
        const botTickGlyphY = Math.min(h - labelGutter - 3, h - padY + 5);
        ctx.fillText('┬', midX, topTickGlyphY);
        ctx.fillText('┴', midX, botTickGlyphY);
      }

      ctx.strokeStyle = rgba(human, 0.88);
      ctx.lineWidth = 1;
      ctx.beginPath();
      if (topEnd > topStart) {
        ctx.moveTo(tx, topStart);
        ctx.lineTo(tx, topEnd);
      }
      if (botEnd > botStart) {
        ctx.moveTo(tx, botStart);
        ctx.lineTo(tx, botEnd);
      }
      ctx.moveTo(Math.max(2, padX - 1 - tickX), ty);
      ctx.lineTo(padX - 1, ty);
      ctx.moveTo(w - padX + 1, ty);
      ctx.lineTo(Math.min(w - 2, w - padX + 1 + tickX), ty);
      ctx.stroke();

      // 4) 6-point fading character trail (`+ * : · · ·`) during drag & 600ms after release
      if (this.trail.length) {
        const now = nowMs();
        ctx.font = `400 10px ${MONO_FONT}`;
        for (let i = 0; i < this.trail.length; i++) {
          const pt = this.trail[i];
          const age = now - pt.ts;
          if (age >= TRAIL_FADE_MS) continue;
          const fade = (1 - age / TRAIL_FADE_MS) * (1 - i / (TRAIL_MAX_POINTS + 1));
          const pxTrail = padX + ((pt.x + 1) / 2) * innerW;
          const pyTrail = padY + ((1 - pt.y) / 2) * innerH;
          if (Math.abs(pxTrail - puckPx) < 9 && Math.abs(pyTrail - puckPy) < 6) continue;
          ctx.fillStyle = rgba(human, clamp(fade * 0.85, 0.08, 0.85));
          ctx.fillText(TRAIL_GLYPHS[i] || '·', pxTrail, pyTrail);
        }
      }

      // 5) Busy expanding rectangular hairline frame (no circular rings)
      if (this.busy) {
        const ringProg = (ts * 0.0014) % 1;
        const bw = 20 + ringProg * 22;
        const bh = 14 + ringProg * 14;
        ctx.strokeStyle = rgba(human, (1 - ringProg) * 0.7);
        ctx.lineWidth = 1;
        ctx.strokeRect(
          Math.round(puckPx - bw / 2) + 0.5,
          Math.round(puckPy - bh / 2) + 0.5,
          Math.round(bw),
          Math.round(bh)
        );
      }

      // 6) Rectangular perimeter charge on 500ms press-and-hold (flashes on 'now' commit)
      if (this.hold) {
        const elapsed = nowMs() - this.hold.startTs;
        if (elapsed > HOLD_VISIBLE_MS) {
          const prog = clamp(elapsed / HOLD_COMMIT_MS, 0, 1);
          ctx.strokeStyle = rgba(pal.humanBright, 0.96);
          ctx.lineWidth = 1.5;
          this._drawRectPerimeterProgress(ctx, puckPx, puckPy, 26, 16, prog);
        }
      } else if (ts < this.holdFlashUntil) {
        const fade = clamp((this.holdFlashUntil - ts) / 260, 0, 1);
        ctx.strokeStyle = rgba(pal.humanBright, fade);
        ctx.lineWidth = 1.5;
        ctx.strokeRect(
          Math.round(puckPx - 14 - (1 - fade) * 4) + 0.5,
          Math.round(puckPy - 9 - (1 - fade) * 3) + 0.5,
          Math.round(28 + (1 - fade) * 8),
          Math.round(18 + (1 - fade) * 6)
        );
      }

      // 7) Crisp Warm Amber `(+)` / `[╬]` ASCII reticle with soft solid backing
      const puckRgb = this.theme === 'light' ? human : pal.humanBright;
      ctx.fillStyle = rgba(human, this.theme === 'light' ? 0.13 : 0.16);
      ctx.fillRect(Math.round(puckPx - 11), Math.round(puckPy - 6.5), 22, 13);
      ctx.font = `500 10.5px ${MONO_FONT}`;
      ctx.fillStyle = rgba(puckRgb, 1);
      ctx.fillText(this.dragging ? '[╬]' : '(+)', puckPx, puckPy + 0.5);

      ctx.textAlign = 'start';
      this._drawErrorPill(ctx, w, h, padY, pal);
    }

    _drawErrorPill(ctx, w, h, padY, pal) {
      if (!this.error) {
        this.errorRect = null;
        return;
      }
      const text = this.error.message || DEFAULT_ERROR_TEXT;
      ctx.font = `400 11px ${CJK_FONT}`;
      const pw = Math.min(w - 8, ctx.measureText(text).width + 18);
      const ph = 20;
      const px = Math.round((w - pw) / 2) + 0.5;
      const py = Math.round(h - padY - ph - 2) + 0.5;
      this.errorRect = { x: px, y: py, w: pw, h: ph };

      ctx.fillStyle = pal.pillBg;
      roundRectPath(ctx, px, py, pw, ph, 2);
      ctx.fill();
      ctx.strokeStyle = rgba(pal.human, 0.8);
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = rgba(pal.humanBright, 1);
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'center';
      ctx.fillText(text, w / 2, py + ph / 2 + 0.5);
      ctx.textAlign = 'start';
    }
  }

  const exportsObj = {
    describeMoodCoordClient,
    DotMatrixCoverEngine,
    WaveformScrubber,
    MoodXYPad,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exportsObj;
  }
  if (globalScope) {
    globalScope.ChrisHardware = exportsObj;
  }
})(typeof window !== 'undefined' ? window : globalThis);
