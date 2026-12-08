/**
 * ChrisFM Hardware Visual Modules:
 * 1. DotMatrixCoverEngine — Terminal-inspired luminance dot-matrix album artwork
 *    with mouse sweep wave and gentle musical breathing pulse.
 * 2. WaveformScrubber — Ultraviolet-inspired monochrome multi-bar waveform strip
 *    with vertical playhead cursor and 15-second outro host talk-over cue marker.
 * 3. MoodXYPad — 2D dot-matrix phosphor coordinate touchpad anchored to the
 *    listener's real playlist DNA.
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

  function hashString(str) {
    let h = 2166136261 >>> 0;
    const s = String(str || 'chrisfm');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h || 1337;
  }

  function makePrng(seed) {
    let x = (seed >>> 0) || 0x9e3779b9;
    return () => {
      x ^= x << 13;
      x ^= x >>> 17;
      x ^= x << 5;
      return ((x >>> 0) % 100000) / 100000;
    };
  }

  // Shared 2D Mood Coordinate Metadata (aligned with server/brain.js describeMoodCoord)
  function describeMoodCoordClient(x = 0, y = 0) {
    const cx = Number.isFinite(Number(x)) ? clamp(Number(x), -1, 1) : 0;
    const cy = Number.isFinite(Number(y)) ? clamp(Number(y), -1, 1) : 0;
    const dist = Math.hypot(cx, cy);
    const intensity = Math.min(100, Math.round(dist * 100));

    if (dist < 0.22) {
      return {
        x: Math.round(cx * 100) / 100,
        y: Math.round(cy * 100) / 100,
        dist,
        intensity,
        quadrant: 'center',
        title: '此刻平衡',
        shortHint: '顺应时段与天气',
      };
    }

    if (cx <= 0 && cy >= 0) {
      return {
        x: Math.round(cx * 100) / 100,
        y: Math.round(cy * 100) / 100,
        dist,
        intensity,
        quadrant: 'surge',
        title: '暗涌宣泄',
        shortHint: '呐喊 / 大酌 · 草东与失真',
      };
    }
    if (cx > 0 && cy >= 0) {
      return {
        x: Math.round(cx * 100) / 100,
        y: Math.round(cy * 100) / 100,
        dist,
        intensity,
        quadrant: 'drive',
        title: '律动夜驾',
        shortHint: 'drive / rap · City Pop 节拍',
      };
    }
    if (cx <= 0 && cy < 0) {
      return {
        x: Math.round(cx * 100) / 100,
        y: Math.round(cy * 100) / 100,
        dist,
        intensity,
        quadrant: 'tipsy',
        title: '深夜微醺',
        shortHint: '小酌 / 情绪 · 落日飞车',
      };
    }
    return {
      x: Math.round(cx * 100) / 100,
      y: Math.round(cy * 100) / 100,
      dist,
      intensity,
      quadrant: 'zen',
      title: '清透留白',
      shortHint: 'peace / Rose · 专注器乐',
    };
  }

  // =========================================================================
  // 1. Terminal Dot-Matrix Album Cover Engine
  // =========================================================================
  class DotMatrixCoverEngine {
    constructor(canvas, miniCanvas = null) {
      this.canvas = canvas;
      this.ctx = canvas ? canvas.getContext('2d') : null;
      this.miniCanvas = miniCanvas;
      this.miniCtx = miniCanvas ? miniCanvas.getContext('2d') : null;

      this.grid = 22;
      this.miniGrid = 10;
      this.cells = null; // Float luminance + RGB array (grid * grid)
      this.miniCells = null;
      this.coverUrl = '';
      this.loadSeq = 0;

      this.theme = 'dark';
      this.playing = false;
      this.speaking = false;
      this.beatEnergy = 0;

      this.pointer = { x: -1, y: -1, active: false, smoothAlpha: 0 };
      this.smoothBeat = 0;
      this.rafId = null;
      this.lastTs = 0;
      this.width = 132;
      this.height = 132;
      this.dpr = 1;

      this._onFrame = this._onFrame.bind(this);
      this._onVisibility = this._onVisibility.bind(this);

      if (this.canvas) {
        this.canvas.addEventListener('pointermove', (e) => {
          const rect = this.canvas.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) return;
          this.pointer.x = clamp((e.clientX - rect.left) / rect.width, 0, 1);
          this.pointer.y = clamp((e.clientY - rect.top) / rect.height, 0, 1);
          this.pointer.active = true;
          this._ensureLoop();
        });
        this.canvas.addEventListener('pointerleave', () => {
          this.pointer.active = false;
          this._ensureLoop();
        });
      }

      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', this._onVisibility);
      }
      if (typeof ResizeObserver !== 'undefined' && this.canvas) {
        this._ro = new ResizeObserver(() => {
          this.resize();
          this.renderOnce(performance.now());
        });
        this._ro.observe(this.canvas);
      }

      this.resize();
      this.renderOnce(performance.now());
    }

    resize() {
      if (this.canvas && this.ctx) {
        const rect = this.canvas.getBoundingClientRect();
        const w = Math.max(64, Math.round(rect.width || this.canvas.clientWidth || 132));
        const h = Math.max(64, Math.round(rect.height || this.canvas.clientHeight || 132));
        const dpr = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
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
        const dpr = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
        const mw = 32;
        const mh = 32;
        if (this.miniCanvas.width !== Math.round(mw * dpr)) {
          this.miniCanvas.width = Math.round(mw * dpr);
          this.miniCanvas.height = Math.round(mh * dpr);
          this.miniCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        }
      }
    }

    setState({ theme, playing, speaking, beatEnergy } = {}) {
      if (theme !== undefined) this.theme = theme === 'light' ? 'light' : 'dark';
      if (playing !== undefined) this.playing = Boolean(playing);
      if (speaking !== undefined) this.speaking = Boolean(speaking);
      if (beatEnergy !== undefined && Number.isFinite(beatEnergy)) {
        this.beatEnergy = clamp(beatEnergy, 0, 1);
      }
      if (this._needsAnimation()) {
        this._ensureLoop();
      } else {
        this.renderOnce(performance.now());
      }
    }

    setBeatEnergy(val) {
      if (Number.isFinite(val)) {
        this.beatEnergy = clamp(val, 0, 1);
      }
    }

    setCoverUrl(url) {
      const clean = String(url || '').trim();
      if (clean === this.coverUrl && this.cells) return;
      this.coverUrl = clean;
      const mySeq = ++this.loadSeq;

      if (!clean) {
        this.cells = null;
        this.miniCells = null;
        this.renderOnce(performance.now());
        return;
      }

      const src = /^https?:\/\//i.test(clean)
        ? `/api/cover?url=${encodeURIComponent(clean)}`
        : clean;

      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        if (mySeq !== this.loadSeq) return;
        try {
          this.cells = this._sampleImage(img, this.grid);
          this.miniCells = this._sampleImage(img, this.miniGrid);
        } catch {
          this.cells = null;
          this.miniCells = null;
        }
        this.renderOnce(performance.now());
        if (this._needsAnimation()) this._ensureLoop();
      };
      img.onerror = () => {
        if (mySeq !== this.loadSeq) return;
        this.cells = null;
        this.miniCells = null;
        this.renderOnce(performance.now());
      };
      img.src = src;
    }

    _sampleImage(img, size) {
      const off = document.createElement('canvas');
      off.width = size;
      off.height = size;
      const octx = off.getContext('2d', { willReadFrequently: true });
      octx.imageSmoothingEnabled = true;

      // Center-crop square
      const iw = img.naturalWidth || img.width || size;
      const ih = img.naturalHeight || img.height || size;
      const side = Math.min(iw, ih);
      const sx = (iw - side) / 2;
      const sy = (ih - side) / 2;
      octx.drawImage(img, sx, sy, side, side, 0, 0, size, size);

      const data = octx.getImageData(0, 0, size, size).data;
      const rawLums = new Float32Array(size * size);
      let minL = 1;
      let maxL = 0;

      for (let i = 0; i < size * size; i++) {
        const r = data[i * 4];
        const g = data[i * 4 + 1];
        const b = data[i * 4 + 2];
        const l = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        rawLums[i] = l;
        if (l < minL) minL = l;
        if (l > maxL) maxL = l;
      }

      const span = Math.max(0.22, maxL - minL);
      const out = new Array(size * size);
      for (let i = 0; i < size * size; i++) {
        const r = data[i * 4];
        const g = data[i * 4 + 1];
        const b = data[i * 4 + 2];
        // Gentle auto-level + S-curve so halftone details remain readable at small sizes
        const norm = clamp((rawLums[i] - minL * 0.65) / (span + minL * 0.35), 0, 1);
        const lum = clamp(norm * norm * (3 - 2 * norm) * 0.55 + norm * 0.45, 0, 1);
        out[i] = { lum, r, g, b };
      }
      return out;
    }

    _needsAnimation() {
      if (typeof document !== 'undefined' && document.hidden) return false;
      return this.playing || this.speaking || this.pointer.active || this.pointer.smoothAlpha > 0.015;
    }

    _onVisibility() {
      if (document.hidden) {
        if (this.rafId) {
          cancelAnimationFrame(this.rafId);
          this.rafId = null;
        }
      } else if (this._needsAnimation()) {
        this._ensureLoop();
      }
    }

    _ensureLoop() {
      if (this.rafId) return;
      this.lastTs = performance.now();
      this.rafId = requestAnimationFrame(this._onFrame);
    }

    _onFrame(ts) {
      this.rafId = null;
      const dt = Math.min(0.05, Math.max(0.001, (ts - this.lastTs) / 1000));
      this.lastTs = ts;

      const targetAlpha = this.pointer.active ? 1 : 0;
      this.pointer.smoothAlpha += (targetAlpha - this.pointer.smoothAlpha) * Math.min(1, dt * 10);

      const targetBeat = this.playing
        ? Math.max(
            this.beatEnergy,
            0.22 + 0.16 * Math.sin(ts * 0.0048) + 0.1 * Math.sin(ts * 0.0096 + 1.1)
          )
        : 0;
      this.smoothBeat += (targetBeat - this.smoothBeat) * Math.min(1, dt * 8);

      this.renderOnce(ts);

      if (this._needsAnimation()) {
        this.rafId = requestAnimationFrame(this._onFrame);
      }
    }

    renderOnce(ts = performance.now()) {
      if (this.ctx) {
        this._drawMatrix(this.ctx, this.width, this.height, this.grid, this.cells, ts, true);
      }
      if (this.miniCtx) {
        this._drawMatrix(this.miniCtx, 32, 32, this.miniGrid, this.miniCells, ts, false);
      }
    }

    _drawMatrix(ctx, w, h, grid, cells, ts, allowPointer) {
      const isLight = this.theme === 'light';
      ctx.clearRect(0, 0, w, h);

      const pad = allowPointer ? 5 : 2;
      const innerW = w - pad * 2;
      const innerH = h - pad * 2;
      const stepX = innerW / grid;
      const stepY = innerH / grid;
      const maxR = Math.min(stepX, stepY) * 0.45;
      const minR = Math.min(stepX, stepY) * 0.095;

      const tSec = ts * 0.001;
      const beat = this.smoothBeat;
      const speakMix = this.speaking ? 0.34 : 0;

      // Base phosphor ink RGB
      const baseR = isLight ? 24 : 236;
      const baseG = isLight ? 26 : 238;
      const baseB = isLight ? 31 : 242;

      // Warm amber speaking tint RGB
      const amberR = isLight ? 194 : 235;
      const amberG = isLight ? 112 : 162;
      const amberB = isLight ? 24 : 68;

      const hasPointer = allowPointer && this.pointer.smoothAlpha > 0.015;
      const px = this.pointer.x;
      const py = this.pointer.y;

      for (let gy = 0; gy < grid; gy++) {
        for (let gx = 0; gx < grid; gx++) {
          const cx = pad + (gx + 0.5) * stepX;
          const cy = pad + (gy + 0.5) * stepY;
          const nx = (gx + 0.5) / grid;
          const ny = (gy + 0.5) / grid;

          let lum = 0;
          let sr = baseR;
          let sg = baseG;
          let sb = baseB;

          if (cells) {
            const c = cells[gy * grid + gx];
            lum = c.lum;
            // Subtle original cover hue tint blended into restrained darkroom monochrome
            const colorBlend = isLight ? 0.34 : 0.3;
            sr = baseR * (1 - colorBlend) + c.r * colorBlend;
            sg = baseG * (1 - colorBlend) + c.g * colorBlend;
            sb = baseB * (1 - colorBlend) + c.b * colorBlend;
          } else {
            // Standby vinyl groove matrix pattern (never blank)
            const dx = nx - 0.5;
            const dy = ny - 0.5;
            const dist = Math.hypot(dx, dy);
            const angle = Math.atan2(dy, dx) + (this.playing ? tSec * 0.9 : tSec * 0.15);
            if (dist <= 0.47 && dist >= 0.12) {
              const groove = 0.5 + 0.5 * Math.sin(dist * 46);
              const sheen = 0.5 + 0.5 * Math.cos(angle * 2 - 0.8);
              lum = 0.14 + groove * 0.24 + sheen * 0.22;
            } else if (dist < 0.12 && dist > 0.045) {
              lum = 0.72;
              sr = isLight ? 194 : 229;
              sg = isLight ? 112 : 154;
              sb = isLight ? 24 : 60;
            } else {
              lum = 0.04;
            }
          }

          // Subtle musical breath pulse on brighter regions
          const wave = Math.sin(tSec * 2.4 + (nx + ny) * 4.2) * 0.5 + 0.5;
          const breath = beat * (0.04 + lum * 0.14) * (0.7 + 0.3 * wave);

          // Mouse sweep gentle ripple
          let hoverBoost = 0;
          if (hasPointer) {
            const distP = Math.hypot(nx - px, ny - py);
            if (distP < 0.32) {
              const falloff = Math.cos((distP / 0.32) * (Math.PI / 2));
              hoverBoost = falloff * falloff * 0.32 * this.pointer.smoothAlpha;
            }
          }

          const effectiveLum = clamp(lum + breath + hoverBoost, 0, 1);
          // Dark mode (OLED emission): bright regions -> full glowing dots
          // Light mode (print halftone): dark regions -> full crisp ink dots (positive image!)
          const dotDensity = isLight
            ? clamp((1 - lum) + hoverBoost * 0.7 + beat * (0.04 + (1 - lum) * 0.12), 0, 1)
            : effectiveLum;
          const r = minR + (maxR - minR) * Math.pow(dotDensity, 0.88);

          // Blend warm amber softly on hover or host speaking
          const warmMix = clamp(speakMix + hoverBoost * 1.15, 0, 0.58);
          const fr = Math.round(sr * (1 - warmMix) + amberR * warmMix);
          const fg = Math.round(sg * (1 - warmMix) + amberG * warmMix);
          const fb = Math.round(sb * (1 - warmMix) + amberB * warmMix);

          const alpha = isLight
            ? clamp(0.1 + dotDensity * 0.82, 0.1, 0.92)
            : clamp(0.07 + dotDensity * 0.88, 0.07, 0.95);

          ctx.fillStyle = `rgba(${fr}, ${fg}, ${fb}, ${alpha.toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  }

  // =========================================================================
  // 2. Ultraviolet Monochrome Waveform Scrubber with 15s Outro Cut-In Marker
  // =========================================================================
  class WaveformScrubber {
    constructor(canvas, opts = {}) {
      this.canvas = canvas;
      this.ctx = canvas ? canvas.getContext('2d') : null;
      this.onSeek = typeof opts.onSeek === 'function' ? opts.onSeek : null;

      this.barCount = 74;
      this.bars = this._generateBars('idle');
      this.trackKey = 'idle';

      this.currentTime = 0;
      this.duration = 0;
      this.playing = false;
      this.speaking = false;
      this.theme = 'dark';
      this.autoDj = true;
      this.outroLeadSec = 15;
      this.bridgeState = 'pending'; // 'ready' | 'pending' | 'silence' | 'off'
      this.hostName = '';
      this.beatEnergy = 0;

      this.hoverRatio = null;
      this.dragging = false;
      this.width = 400;
      this.height = 42;
      this.dpr = 1;

      if (this.canvas) {
        this._bindPointer();
      }
      if (typeof ResizeObserver !== 'undefined' && this.canvas) {
        this._ro = new ResizeObserver(() => {
          this.resize();
          this.render();
        });
        this._ro.observe(this.canvas);
      }

      this.resize();
      this.render();
    }

    _generateBars(seedKey) {
      const rand = makePrng(hashString(seedKey));
      const n = this.barCount;
      const raw = new Float32Array(n);
      // Multi-phrase musical structure (quiet intro, chorus peaks, outro taper)
      const p1 = rand() * Math.PI * 2;
      const p2 = rand() * Math.PI * 2;
      for (let i = 0; i < n; i++) {
        const u = i / (n - 1);
        const introEnv = u < 0.09 ? 0.35 + (u / 0.09) * 0.65 : 1;
        const outroEnv = u > 0.86 ? 1 - ((u - 0.86) / 0.14) * 0.56 : 1;
        const phrase =
          0.54 +
          0.22 * Math.sin(u * Math.PI * 5.2 + p1) +
          0.14 * Math.cos(u * Math.PI * 11.4 + p2);
        const transient = 0.25 + rand() * 0.75;
        raw[i] = clamp(phrase * (0.48 + 0.52 * transient) * introEnv * outroEnv, 0.14, 1);
      }
      // Gentle smoothing pass for natural musical contour
      const smoothed = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const prev = raw[Math.max(0, i - 1)];
        const next = raw[Math.min(n - 1, i + 1)];
        smoothed[i] = clamp(raw[i] * 0.64 + (prev + next) * 0.18, 0.14, 1);
      }
      return smoothed;
    }

    resize() {
      if (!this.canvas || !this.ctx) return;
      const rect = this.canvas.getBoundingClientRect();
      const w = Math.max(120, Math.round(rect.width || this.canvas.clientWidth || 400));
      const h = Math.max(36, Math.round(rect.height || this.canvas.clientHeight || 42));
      const dpr = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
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
      const nextKey = track ? `${track.id || ''}:${track.name || ''}` : 'idle';
      if (nextKey !== this.trackKey) {
        this.trackKey = nextKey;
        this.bars = this._generateBars(nextKey);
      }
      this.render();
    }

    setState(patch = {}) {
      if (patch.currentTime !== undefined) this.currentTime = Math.max(0, Number(patch.currentTime) || 0);
      if (patch.duration !== undefined) this.duration = Math.max(0, Number(patch.duration) || 0);
      if (patch.playing !== undefined) this.playing = Boolean(patch.playing);
      if (patch.speaking !== undefined) this.speaking = Boolean(patch.speaking);
      if (patch.theme !== undefined) this.theme = patch.theme === 'light' ? 'light' : 'dark';
      if (patch.autoDj !== undefined) this.autoDj = Boolean(patch.autoDj);
      if (patch.outroLeadSec !== undefined) this.outroLeadSec = Math.max(5, Number(patch.outroLeadSec) || 15);
      if (patch.bridgeState !== undefined) this.bridgeState = String(patch.bridgeState || 'pending');
      if (patch.hostName !== undefined) this.hostName = String(patch.hostName || '');
      if (patch.beatEnergy !== undefined) this.beatEnergy = clamp(Number(patch.beatEnergy) || 0, 0, 1);

      if (this.canvas) {
        const pct = this.duration > 0 ? Math.round((this.currentTime / this.duration) * 100) : 0;
        this.canvas.setAttribute('aria-valuenow', String(pct));
      }
      this.render();
    }

    _ratioFromEvent(e) {
      const rect = this.canvas.getBoundingClientRect();
      if (rect.width <= 0) return 0;
      return clamp((e.clientX - rect.left) / rect.width, 0, 1);
    }

    _bindPointer() {
      this.canvas.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        this.dragging = true;
        try {
          this.canvas.setPointerCapture(e.pointerId);
        } catch {}
        const ratio = this._ratioFromEvent(e);
        this.hoverRatio = ratio;
        if (this.onSeek) this.onSeek(ratio);
        this.render();
      });

      this.canvas.addEventListener('pointermove', (e) => {
        const ratio = this._ratioFromEvent(e);
        this.hoverRatio = ratio;
        if (this.dragging && this.onSeek) {
          this.onSeek(ratio);
        }
        this.render();
      });

      const endDrag = (e) => {
        if (this.dragging) {
          this.dragging = false;
          try {
            this.canvas.releasePointerCapture(e.pointerId);
          } catch {}
        }
        this.render();
      };

      this.canvas.addEventListener('pointerup', endDrag);
      this.canvas.addEventListener('pointercancel', endDrag);
      this.canvas.addEventListener('pointerleave', () => {
        if (!this.dragging) {
          this.hoverRatio = null;
          this.render();
        }
      });

      this.canvas.addEventListener('keydown', (e) => {
        if (!this.duration || !this.onSeek) return;
        if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
          e.preventDefault();
          this.onSeek(clamp((this.currentTime + 5) / this.duration, 0, 1));
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
          e.preventDefault();
          this.onSeek(clamp((this.currentTime - 5) / this.duration, 0, 1));
        }
      });
    }

    render() {
      const ctx = this.ctx;
      if (!ctx) return;
      const w = this.width;
      const h = this.height;
      const isLight = this.theme === 'light';

      ctx.clearRect(0, 0, w, h);

      const railH = 13;
      const waveTop = railH + 2;
      const waveBottom = h - 3;
      const waveH = Math.max(14, waveBottom - waveTop);

      const progress = this.duration > 0 ? clamp(this.currentTime / this.duration, 0, 1) : 0;
      const playX = progress * w;

      const showOutro = this.autoDj && this.bridgeState !== 'off';
      const hasKnownDur = this.duration > this.outroLeadSec + 5;
      const outroRatio = hasKnownDur
        ? clamp((this.duration - this.outroLeadSec) / this.duration, 0.55, 0.96)
        : 0.86;
      const outroX = Math.round(outroRatio * w) + 0.5;

      // Colors (Strict Dual-Tone Semantic Discipline)
      const sysInk = isLight ? '#1f8a70' : '#42c2a2';
      const humanInk = isLight ? '#c27018' : '#e59a3c';
      const humanBright = isLight ? '#a65c0e' : '#f2b45e';
      const unplayedInk = isLight ? 'rgba(20, 22, 26, 0.16)' : 'rgba(236, 238, 242, 0.16)';
      const outroUnplayedInk =
        this.bridgeState === 'ready'
          ? isLight
            ? 'rgba(194, 112, 24, 0.34)'
            : 'rgba(229, 154, 60, 0.34)'
          : this.bridgeState === 'silence'
            ? unplayedInk
            : isLight
              ? 'rgba(194, 112, 24, 0.22)'
              : 'rgba(229, 154, 60, 0.22)';
      // Strict Dual-Tone Semantics: playhead cursor is ALWAYS machine/playback neutral-crisp,
      // never warm amber (which is exclusively reserved for the 15s host outro cut-in zone).
      const cursorColor = isLight ? '#15171c' : '#f2f4f8';

      // Subtle 15s Outro Zone Darkroom Wash
      if (showOutro && this.bridgeState !== 'silence') {
        ctx.fillStyle =
          this.bridgeState === 'ready'
            ? isLight
              ? 'rgba(194, 112, 24, 0.08)'
              : 'rgba(229, 154, 60, 0.085)'
            : isLight
              ? 'rgba(194, 112, 24, 0.045)'
              : 'rgba(229, 154, 60, 0.05)';
        ctx.fillRect(outroX, waveTop - 1, Math.max(0, w - outroX), waveH + 2);
      }

      // Draw Monochrome / Dual-Tone Waveform Bars
      const n = this.bars.length;
      const step = w / n;
      const barW = Math.max(1.5, Math.min(3, step * 0.54));

      for (let i = 0; i < n; i++) {
        const bx = i * step + (step - barW) / 2;
        const barCenter = bx + barW / 2;
        const ratio = barCenter / w;
        const played = ratio <= progress && this.duration > 0;
        const inOutro = showOutro && ratio >= outroRatio;

        let amp = this.bars[i];
        if (this.playing && Math.abs(ratio - progress) < 0.03) {
          amp = clamp(amp + this.beatEnergy * 0.22, 0.16, 1);
        }
        const bh = Math.max(3, Math.round(amp * waveH));
        // Slight asymmetric studio waveform (72% upward, 28% downward from baseline)
        const baseline = waveTop + waveH * 0.78;
        const by = Math.max(waveTop, baseline - bh * 0.78);

        if (played) {
          ctx.fillStyle = inOutro && this.bridgeState !== 'silence' ? humanInk : sysInk;
        } else {
          ctx.fillStyle = inOutro ? outroUnplayedInk : unplayedInk;
        }

        ctx.beginPath();
        if (typeof ctx.roundRect === 'function') {
          ctx.roundRect(bx, by, barW, bh, 1);
        } else {
          ctx.rect(bx, by, barW, bh);
        }
        ctx.fill();
      }

      // 15s Outro Cut-In Marker & Label (Top Rail)
      if (showOutro) {
        const isReady = this.bridgeState === 'ready';
        const isSilent = this.bridgeState === 'silence';
        const markerColor = isSilent
          ? isLight
            ? 'rgba(90, 96, 108, 0.72)'
            : 'rgba(155, 161, 173, 0.72)'
          : isReady
            ? humanBright
            : isLight
              ? 'rgba(194, 112, 24, 0.76)'
              : 'rgba(229, 154, 60, 0.76)';

        ctx.save();
        ctx.strokeStyle = markerColor;
        ctx.lineWidth = isReady ? 1.4 : 1;
        if (!isReady) ctx.setLineDash([2, 2]);
        ctx.beginPath();
        ctx.moveTo(outroX, railH - 1);
        ctx.lineTo(outroX, waveBottom + 1);
        ctx.stroke();
        ctx.restore();

        // Tiny downward pointer pip at outroX
        ctx.fillStyle = markerColor;
        ctx.beginPath();
        ctx.moveTo(outroX, railH + 1);
        ctx.lineTo(outroX - 3, railH - 3.5);
        ctx.lineTo(outroX + 3, railH - 3.5);
        ctx.closePath();
        ctx.fill();

        // Crisp micro cue label with comfortable breathing gap from the pinhead
        const cueLabel = isSilent
          ? '静默衔接 · -15s'
          : isReady
            ? this.hostName
              ? `${this.hostName}接话 · -15s`
              : '主播接话 · -15s'
            : '主播接话点 · -15s';

        ctx.font = '600 9px "Cascadia Code", Consolas, "Microsoft YaHei", sans-serif';
        ctx.textBaseline = 'top';
        const textW = ctx.measureText(cueLabel).width;
        const alignRight = outroX + textW + 10 > w;
        const tx = alignRight ? Math.max(2, outroX - textW - 9) : outroX + 9;
        ctx.fillStyle = markerColor;
        ctx.fillText(cueLabel, tx, 2);
      }

      // Hover Scrub Ghost Line & Time Preview
      if (this.hoverRatio !== null) {
        const hx = Math.round(this.hoverRatio * w) + 0.5;
        ctx.save();
        ctx.strokeStyle = isLight ? 'rgba(20, 22, 26, 0.35)' : 'rgba(255, 255, 255, 0.35)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(hx, waveTop);
        ctx.lineTo(hx, waveBottom);
        ctx.stroke();
        ctx.restore();

        if (this.duration > 0) {
          const previewText = fmtTimeShort(this.hoverRatio * this.duration);
          ctx.font = '600 9px "Cascadia Code", Consolas, monospace';
          const tw = ctx.measureText(previewText).width + 8;
          const bx = clamp(hx - tw / 2, 1, w - tw - 1);
          ctx.fillStyle = isLight ? 'rgba(20, 22, 26, 0.86)' : 'rgba(28, 30, 34, 0.92)';
          ctx.fillRect(bx, 0, tw, 12);
          ctx.fillStyle = isLight ? '#faf9f6' : '#eaecef';
          ctx.textBaseline = 'top';
          ctx.fillText(previewText, bx + 4, 1.5);
        }
      }

      // Razor-Sharp Vertical Playhead Cursor
      if (this.duration > 0 || this.playing) {
        const cx = clamp(playX, 1, w - 1);
        ctx.strokeStyle = cursorColor;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(cx, waveTop - 2);
        ctx.lineTo(cx, waveBottom + 1);
        ctx.stroke();

        // Top precision cap dot
        ctx.fillStyle = cursorColor;
        ctx.beginPath();
        ctx.arc(cx, waveTop - 2, 2.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // =========================================================================
  // 3. 2D Dot-Matrix Emotional Coordinate Pad (XY Touchpad)
  // =========================================================================
  class MoodXYPad {
    constructor(canvas, opts = {}) {
      this.canvas = canvas;
      this.ctx = canvas ? canvas.getContext('2d') : null;
      this.onChange = typeof opts.onChange === 'function' ? opts.onChange : null;
      this.onCommit = typeof opts.onCommit === 'function' ? opts.onCommit : null;

      this.x = 0; // [-1, 1] left=-1, right=+1
      this.y = 0; // [-1, 1] bottom=-1, top=+1
      this.dispX = 0;
      this.dispY = 0;
      this.hover = null;
      this.dragging = false;
      this.loading = false;
      this.theme = 'dark';

      this.width = 280;
      this.height = 104;
      this.dpr = 1;
      this.rafId = null;

      this._onFrame = this._onFrame.bind(this);

      if (this.canvas) {
        this._bindEvents();
      }
      if (typeof ResizeObserver !== 'undefined' && this.canvas) {
        this._ro = new ResizeObserver(() => {
          this.resize();
          this.renderOnce(performance.now());
        });
        this._ro.observe(this.canvas);
      }

      this.resize();
      this.renderOnce(performance.now());
    }

    resize() {
      if (!this.canvas || !this.ctx) return;
      const rect = this.canvas.getBoundingClientRect();
      const w = Math.max(120, Math.round(rect.width || this.canvas.clientWidth || 280));
      const h = Math.max(76, Math.round(rect.height || this.canvas.clientHeight || 104));
      const dpr = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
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
      this.renderOnce(performance.now());
    }

    setLoading(bool) {
      this.loading = Boolean(bool);
      if (this.loading) {
        this._ensureLoop();
      } else {
        this.renderOnce(performance.now());
      }
    }

    setCoord(x, y, { silent = true } = {}) {
      const nx = Number.isFinite(Number(x)) ? clamp(Number(x), -1, 1) : 0;
      const ny = Number.isFinite(Number(y)) ? clamp(Number(y), -1, 1) : 0;
      this.x = Math.round(nx * 100) / 100;
      this.y = Math.round(ny * 100) / 100;
      if (silent) {
        this.dispX = this.x;
        this.dispY = this.y;
        this.renderOnce(performance.now());
      } else {
        this._ensureLoop();
        if (this.onChange) this.onChange(describeMoodCoordClient(this.x, this.y));
      }
    }

    getMood() {
      return describeMoodCoordClient(this.x, this.y);
    }

    _coordFromEvent(e) {
      const rect = this.canvas.getBoundingClientRect();
      const padX = Math.min(34, Math.max(26, rect.width * 0.1));
      const padY = 20;
      const uw = Math.max(1, rect.width - padX * 2);
      const uh = Math.max(1, rect.height - padY * 2);
      const nx = clamp(((e.clientX - rect.left - padX) / uw) * 2 - 1, -1, 1);
      const ny = clamp(1 - ((e.clientY - rect.top - padY) / uh) * 2, -1, 1);
      return {
        x: Math.round(nx * 100) / 100,
        y: Math.round(ny * 100) / 100,
      };
    }

    _bindEvents() {
      this.canvas.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        this.dragging = true;
        try {
          this.canvas.setPointerCapture(e.pointerId);
        } catch {}
        const c = this._coordFromEvent(e);
        this.x = c.x;
        this.y = c.y;
        this.dispX = c.x;
        this.dispY = c.y;
        this._ensureLoop();
        if (this.onChange) this.onChange(describeMoodCoordClient(this.x, this.y));
      });

      this.canvas.addEventListener('pointermove', (e) => {
        const c = this._coordFromEvent(e);
        this.hover = c;
        if (this.dragging) {
          this.x = c.x;
          this.y = c.y;
          this.dispX = c.x;
          this.dispY = c.y;
          if (this.onChange) this.onChange(describeMoodCoordClient(this.x, this.y));
        }
        this._ensureLoop();
      });

      const finishPointer = (e) => {
        if (!this.dragging) return;
        this.dragging = false;
        try {
          this.canvas.releasePointerCapture(e.pointerId);
        } catch {}
        const mood = describeMoodCoordClient(this.x, this.y);
        if (this.onCommit) this.onCommit(mood);
        this.renderOnce(performance.now());
      };

      this.canvas.addEventListener('pointerup', finishPointer);
      this.canvas.addEventListener('pointercancel', finishPointer);
      this.canvas.addEventListener('pointerleave', () => {
        this.hover = null;
        if (!this.dragging) this.renderOnce(performance.now());
      });

      this.canvas.addEventListener('dblclick', () => {
        this.x = 0;
        this.y = 0;
        const mood = describeMoodCoordClient(0, 0);
        this._ensureLoop();
        if (this.onChange) this.onChange(mood);
        if (this.onCommit) this.onCommit(mood);
      });

      this.canvas.addEventListener('keydown', (e) => {
        const step = 0.25;
        let moved = false;
        if (e.key === 'ArrowLeft') { this.x = clamp(this.x - step, -1, 1); moved = true; }
        else if (e.key === 'ArrowRight') { this.x = clamp(this.x + step, -1, 1); moved = true; }
        else if (e.key === 'ArrowUp') { this.y = clamp(this.y + step, -1, 1); moved = true; }
        else if (e.key === 'ArrowDown') { this.y = clamp(this.y - step, -1, 1); moved = true; }
        else if (e.key === '0' || e.key === 'Home') { this.x = 0; this.y = 0; moved = true; }
        if (moved) {
          e.preventDefault();
          this.x = Math.round(this.x * 100) / 100;
          this.y = Math.round(this.y * 100) / 100;
          const mood = describeMoodCoordClient(this.x, this.y);
          this._ensureLoop();
          if (this.onChange) this.onChange(mood);
          if (this.onCommit) this.onCommit(mood);
        }
      });
    }

    _ensureLoop() {
      if (this.rafId) return;
      this.rafId = requestAnimationFrame(this._onFrame);
    }

    _onFrame(ts) {
      this.rafId = null;
      this.dispX += (this.x - this.dispX) * 0.26;
      this.dispY += (this.y - this.dispY) * 0.26;
      this.renderOnce(ts);

      const settling = Math.abs(this.x - this.dispX) > 0.004 || Math.abs(this.y - this.dispY) > 0.004;
      if (settling || this.dragging || this.loading) {
        this.rafId = requestAnimationFrame(this._onFrame);
      }
    }

    renderOnce(ts = performance.now()) {
      const ctx = this.ctx;
      if (!ctx) return;
      const w = this.width;
      const h = this.height;
      const isLight = this.theme === 'light';
      ctx.clearRect(0, 0, w, h);

      // Reserve clean outer gutter channels so edge axis labels NEVER overlap dots or crosshair lines
      const padX = Math.min(34, Math.max(26, w * 0.1));
      const padY = 20;
      const innerW = Math.max(40, w - padX * 2);
      const innerH = Math.max(34, h - padY * 2);
      const cols = Math.max(11, Math.round(innerW / 11));
      const rows = Math.max(5, Math.round(innerH / 11));

      const puckPx = padX + ((this.dispX + 1) / 2) * innerW;
      const puckPy = padY + ((1 - this.dispY) / 2) * innerH;

      // Subtle center crosshairs strictly bounded inside the dot grid
      ctx.save();
      ctx.strokeStyle = isLight ? 'rgba(20, 22, 26, 0.11)' : 'rgba(255, 255, 255, 0.09)';
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(padX, padY + innerH / 2);
      ctx.lineTo(w - padX, padY + innerH / 2);
      ctx.moveTo(padX + innerW / 2, padY);
      ctx.lineTo(padX + innerW / 2, h - padY);
      ctx.stroke();
      ctx.restore();

      // Determine semantic field tint (Warm Amber for human/emotional/intense; Cool Teal for zen/calm)
      const isZenField = this.dispX > 0.18 && this.dispY < -0.18;
      const glowRGB = isZenField
        ? isLight ? [31, 138, 112] : [66, 194, 162]
        : isLight ? [194, 112, 24] : [229, 154, 60];

      // Dot-matrix phosphor field
      const radiusInfluence = Math.max(innerW, innerH) * 0.36;
      const pulse = this.loading ? 0.5 + 0.5 * Math.sin(ts * 0.009) : 0;

      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const dx = padX + (c / (cols - 1)) * innerW;
          const dy = padY + (r / (rows - 1)) * innerH;

          const distPuck = Math.hypot(dx - puckPx, dy - puckPy);
          let proximity = clamp(1 - distPuck / radiusInfluence, 0, 1);
          proximity = proximity * proximity;

          let hoverBoost = 0;
          if (this.hover && !this.dragging) {
            const hx = padX + ((this.hover.x + 1) / 2) * innerW;
            const hy = padY + ((1 - this.hover.y) / 2) * innerH;
            const dH = Math.hypot(dx - hx, dy - hy);
            if (dH < 36) {
              hoverBoost = (1 - dH / 36) * 0.35;
            }
          }

          const dotR = 1.05 + proximity * 1.9 + hoverBoost * 0.9 + (this.loading ? proximity * pulse * 0.7 : 0);

          if (proximity > 0.06) {
            const alpha = clamp(0.14 + proximity * 0.78 + hoverBoost * 0.2, 0.14, 0.92);
            ctx.fillStyle = `rgba(${glowRGB[0]}, ${glowRGB[1]}, ${glowRGB[2]}, ${alpha.toFixed(3)})`;
          } else {
            const baseA = isLight ? 0.15 + hoverBoost * 0.3 : 0.15 + hoverBoost * 0.32;
            ctx.fillStyle = isLight
              ? `rgba(20, 22, 26, ${baseA.toFixed(3)})`
              : `rgba(236, 238, 242, ${baseA.toFixed(3)})`;
          }

          ctx.beginPath();
          ctx.arc(dx, dy, dotR, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Active Reticle Hairlines (strictly inside the dot grid gutter, never touching edge labels)
      const reticleStroke = isLight ? 'rgba(194, 112, 24, 0.42)' : 'rgba(242, 180, 94, 0.38)';
      ctx.strokeStyle = reticleStroke;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padX, puckPy);
      ctx.lineTo(w - padX, puckPy);
      ctx.moveTo(puckPx, padY);
      ctx.lineTo(puckPx, h - padY);
      ctx.stroke();

      // Loading ripple ring
      if (this.loading) {
        const ringProg = (ts * 0.0014) % 1;
        ctx.strokeStyle = `rgba(${glowRGB[0]}, ${glowRGB[1]}, ${glowRGB[2]}, ${(1 - ringProg) * 0.65})`;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(puckPx, puckPy, 7 + ringProg * 18, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Tactile Puck Reticle
      const puckMain = isLight ? '#c27018' : '#f2b45e';
      ctx.strokeStyle = puckMain;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(puckPx, puckPy, this.dragging ? 8 : 6.5, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = puckMain;
      ctx.beginPath();
      ctx.arc(puckPx, puckPy, 2.5, 0, Math.PI * 2);
      ctx.fill();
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
