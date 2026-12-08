/**
 * [INPUT]: 依赖页面 #coverMatrixCanvas、#waveformCanvas、#moodPadCanvas 及曲目封面代理 /api/cover
 * [OUTPUT]: 提供 window.ChrisHardware（DotMatrixCoverEngine 锁定 100×100 Floyd-Steinberg 点阵、WaveformScrubber 纯平齐 `=` 进度条、MoodXYPad 纯净无框 `(+)` 全宽情绪盘与 describeMoodCoordClient）
 * [POS]: 暗曜石终端三大硬件 Canvas 视觉组件层，零冗余风格分支与零外部依赖
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
(function (globalScope) {
  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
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

  function isElementVisible(el) {
    if (!el) return false;
    if (typeof el.getClientRects === 'function') {
      return el.getClientRects().length > 0;
    }
    return true;
  }

  const DARK_PALETTE = {
    human: [229, 154, 60],        // --human #e59a3c
    humanBright: [242, 183, 101], // --human-ink #f2b765
    text: [243, 243, 243],        // --text #f3f3f3 Chalk
    muted: [158, 158, 158],       // --text-muted #9e9e9e
    dim: [118, 118, 118],         // --text-dim #767676
    ghost: [74, 74, 74],          // --ghost #4a4a4a
    unplayed: [63, 63, 63],       // #3f3f3f
    compass: [123, 114, 99],      // --compass #7b7263
    screenBg: '#090909',
    cursor: '#ffffff',
    bubbleBg: 'rgba(14, 14, 14, 0.96)',
    bubbleBorder: 'rgba(255, 255, 255, 0.22)',
    bubbleText: '#f3f3f3',
    pillBg: 'rgba(14, 14, 14, 0.96)',
  };

  const MONO_FONT = '"Maple Mono CN", "Geist Mono", "JetBrainsMonoNL NF", Consolas, monospace';
  const CJK_FONT = '"Maple Mono CN", "Microsoft YaHei", "PingFang SC", sans-serif';

  // Universal open-source 4-corner fallback quads (zero personal artist/playlist hardcoding)
  const DEFAULT_MOOD_QUADS = {
    tl: {
      key: 'tl',
      quadrant: 'surge',
      label: '呐喊',
      title: '呐喊 · 高能宣泄',
      hint: '高张力摇滚 / 现场失真 / 释放节拍',
      playlists: [],
      artists: [],
    },
    tr: {
      key: 'tr',
      quadrant: 'drive',
      label: '夜驾',
      title: '夜驾 · 都会律动',
      hint: '明快推进 / 复古律动 / 霓虹兜风',
      playlists: [],
      artists: [],
    },
    bl: {
      key: 'bl',
      quadrant: 'tipsy',
      label: '微醺',
      title: '微醺 · 深夜慢拍',
      hint: '暖色氛围 / 慵懒迷幻 / 深夜独处',
      playlists: [],
      artists: [],
    },
    br: {
      key: 'br',
      quadrant: 'zen',
      label: '留白',
      title: '留白 · 清透专注',
      hint: '器乐心流 / 轻柔人声 / 安静留白',
      playlists: [],
      artists: [],
    },
  };

  const CORNER_TO_QUADRANT = {
    tl: 'surge',
    tr: 'drive',
    bl: 'tipsy',
    br: 'zen',
  };

  function normalizeQuadEntry(cornerKey, candidate) {
    const fallback = DEFAULT_MOOD_QUADS[cornerKey];
    const src = candidate && typeof candidate === 'object' ? candidate : {};
    const label = String(src.label || '').trim() || fallback.label;
    const title = String(src.title || '').trim() || fallback.title;
    const hint = String(src.hint || src.shortHint || '').trim() || fallback.hint;
    const playlists = Array.isArray(src.playlists)
      ? src.playlists.map((p) => String(p || '').trim()).filter(Boolean)
      : [];
    const artists = Array.isArray(src.artists)
      ? src.artists.map((a) => String(a || '').trim()).filter(Boolean)
      : [];
    return {
      key: cornerKey,
      quadrant: CORNER_TO_QUADRANT[cornerKey],
      label,
      title,
      hint,
      playlists,
      artists,
    };
  }

  function normalizeMoodQuads(raw) {
    const src = raw && typeof raw === 'object' ? (raw.quads && typeof raw.quads === 'object' ? raw.quads : raw) : {};
    return {
      tl: normalizeQuadEntry('tl', src.tl || src.surge),
      tr: normalizeQuadEntry('tr', src.tr || src.drive),
      bl: normalizeQuadEntry('bl', src.bl || src.tipsy),
      br: normalizeQuadEntry('br', src.br || src.zen),
    };
  }

  // Shared 2D Mood Coordinate Metadata (aligned with server/brain.js describeMoodCoord)
  function describeMoodCoordClient(x = 0, y = 0, moodQuads = null) {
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
      return {
        ...base,
        key: 'center',
        quadrant: 'center',
        label: '平衡',
        title: '此刻平衡',
        hint: '顺应时段与天气',
        shortHint: '顺应时段与天气',
        playlists: [],
        artists: [],
      };
    }

    const quads = normalizeMoodQuads(moodQuads);
    let cornerKey = 'br';
    if (cx <= 0 && cy >= 0) cornerKey = 'tl';
    else if (cx > 0 && cy >= 0) cornerKey = 'tr';
    else if (cx <= 0 && cy < 0) cornerKey = 'bl';

    const quad = quads[cornerKey];
    return {
      ...base,
      key: cornerKey,
      quadrant: quad.quadrant,
      label: quad.label,
      title: quad.title,
      hint: quad.hint,
      shortHint: quad.hint,
      playlists: quad.playlists.slice(),
      artists: quad.artists.slice(),
    };
  }

  // =========================================================================
  // 1. Locked 100×100 Floyd-Steinberg Physical-Pixel Dot-Matrix Cover Engine
  // =========================================================================
  const COVER_GRID = 100;
  const COVER_DOT_FILL_RATIO = 0.62;
  const COVER_BEAT_MIN_ENERGY = 0.08;
  const COVER_BEAT_MIN_DELTA = 0.035;
  const COVER_BEAT_THROTTLE_MS = 55;
  const SAMPLE_CACHE_MAX = 24;

  function createOffscreenCanvas(pixelW, pixelH) {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(pixelW));
    c.height = Math.max(1, Math.round(pixelH));
    return c;
  }

  class DotMatrixCoverEngine {
    constructor(canvas) {
      this.canvas = canvas || null;
      this.ctx = canvas ? canvas.getContext('2d') : null;

      this.coverUrl = '';
      this.loadSeq = 0;
      this._img = null;
      this._sampleCache = new Map();
      this._ditherErr = new Float32Array(COVER_GRID * COVER_GRID);
      this._ditherBin = new Uint8Array(COVER_GRID * COVER_GRID);

      // Cached static offscreen bitmap (0 CPU when idle/paused)
      this._staticCanvas = null;
      this._staticKey = '';
      this._mainDrawnKey = '';

      this.playing = false;
      this.speaking = false;
      this.beatEnergy = 0;
      this._lastRenderedBeat = 0;
      this._lastDrawTs = -1000;
      this.reducedMotion = detectReducedMotion();

      this.width = 174;
      this.height = 174;
      this.dpr = 1;
      this.destroyed = false;

      if (typeof ResizeObserver !== 'undefined' && this.canvas) {
        this._ro = new ResizeObserver(() => {
          const changed = this.resize();
          const stale =
            this.canvas &&
            isElementVisible(this.canvas) &&
            this._mainDrawnKey !== this._makeStaticKey(this.width, this.height);
          if (changed || stale) {
            this.renderOnce(nowMs());
          }
        });
        this._ro.observe(this.canvas);
      }

      this.resize();
      this.renderOnce(nowMs());
    }

    resize() {
      const dpr = getDpr();
      if (!this.canvas || !this.ctx || !isElementVisible(this.canvas)) return false;
      const rect =
        typeof this.canvas.getBoundingClientRect === 'function'
          ? this.canvas.getBoundingClientRect()
          : { width: this.canvas.width, height: this.canvas.height };
      const rawW = rect.width || this.canvas.clientWidth || (this.canvas.width ? this.canvas.width / dpr : 0) || 174;
      const rawH = rect.height || this.canvas.clientHeight || (this.canvas.height ? this.canvas.height / dpr : 0) || 174;
      const w = Math.max(48, Math.round(rawW));
      const h = Math.max(48, Math.round(rawH));
      const effDpr = Math.max(dpr, w < 180 ? 2 : dpr);
      const pxW = Math.round(w * effDpr);
      const pxH = Math.round(h * effDpr);
      if (w !== this.width || h !== this.height || effDpr !== this.dpr || this.canvas.width !== pxW || this.canvas.height !== pxH) {
        this.width = w;
        this.height = h;
        this.dpr = effDpr;
        this.canvas.width = pxW;
        this.canvas.height = pxH;
        this._staticKey = '';
        return true;
      }
      return false;
    }

    setState(patch = {}) {
      if (patch.playing !== undefined) this.playing = Boolean(patch.playing);
      if (patch.speaking !== undefined) this.speaking = Boolean(patch.speaking);
      if (patch.reducedMotion !== undefined) this.reducedMotion = Boolean(patch.reducedMotion);
      if (!this.playing) this.beatEnergy = 0;
    }

    setReducedMotion(bool) {
      this.reducedMotion = Boolean(bool);
      if (this.reducedMotion) this.beatEnergy = 0;
      this.renderOnce(nowMs());
    }

    setBeatEnergy(energy01) {
      const e = this.reducedMotion || !this.playing ? 0 : clamp(Number(energy01) || 0, 0, 1);
      this.beatEnergy = e;
      if (isDocHidden() || !this.canvas || !isElementVisible(this.canvas)) return;
      const ts = nowMs();
      const belowFloor = e < COVER_BEAT_MIN_ENERGY && this._lastRenderedBeat < COVER_BEAT_MIN_ENERGY;
      if (belowFloor) return;
      const delta = Math.abs(e - this._lastRenderedBeat);
      if (delta < COVER_BEAT_MIN_DELTA && ts - this._lastDrawTs < 120) return;
      if (ts - this._lastDrawTs < COVER_BEAT_THROTTLE_MS) return;
      this.renderOnce(ts);
    }

    setCoverUrl(url) {
      const clean = String(url || '').trim();
      if (clean === this.coverUrl && (this._img || !clean)) return;
      this.coverUrl = clean;
      this.loadSeq += 1;
      const mySeq = this.loadSeq;
      this._img = null;
      this._staticKey = '';

      if (!clean || typeof Image === 'undefined') {
        this.renderOnce(nowMs());
        return;
      }

      const proxied = clean.startsWith('/api/cover') || clean.startsWith('data:')
        ? clean
        : `/api/cover?url=${encodeURIComponent(clean)}`;

      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        if (mySeq !== this.loadSeq || this.destroyed) return;
        this._img = img;
        this._staticKey = '';
        this.renderOnce(nowMs());
      };
      img.onerror = () => {
        if (mySeq !== this.loadSeq || this.destroyed) return;
        this._img = null;
        this._staticKey = '';
        this.renderOnce(nowMs());
      };
      img.src = proxied;
    }

    destroy() {
      this.destroyed = true;
      if (this._ro) {
        this._ro.disconnect();
        this._ro = null;
      }
      this._sampleCache.clear();
    }

    _makeStaticKey(w, h) {
      return `${this.coverUrl}|${this._img ? 'ok' : 'none'}|${w}x${h}@${this.dpr}`;
    }

    _getSampled100() {
      if (!this._img) return null;
      const cacheKey = this.coverUrl;
      if (this._sampleCache.has(cacheKey)) {
        return this._sampleCache.get(cacheKey);
      }
      const W = COVER_GRID;
      const H = COVER_GRID;
      const off = createOffscreenCanvas(W, H);
      if (!off) return null;
      const octx = off.getContext('2d', { willReadFrequently: true });
      if (!octx) return null;

      octx.imageSmoothingEnabled = true;
      if ('imageSmoothingQuality' in octx) octx.imageSmoothingQuality = 'high';
      octx.fillStyle = '#090909';
      octx.fillRect(0, 0, W, H);

      // Center-crop square cover
      const iw = this._img.naturalWidth || this._img.width || W;
      const ih = this._img.naturalHeight || this._img.height || H;
      const side = Math.min(iw, ih);
      const sx = Math.max(0, (iw - side) / 2);
      const sy = Math.max(0, (ih - side) / 2);
      octx.drawImage(this._img, sx, sy, side, side, 0, 0, W, H);

      let data;
      try {
        data = octx.getImageData(0, 0, W, H).data;
      } catch {
        return null;
      }

      const n = W * H;
      const lum = new Float32Array(n);
      const rgb = new Uint8ClampedArray(n * 3);
      let rawSum = 0;
      for (let i = 0; i < n; i++) {
        const r = data[i * 4];
        const g = data[i * 4 + 1];
        const b = data[i * 4 + 2];
        rgb[i * 3] = r;
        rgb[i * 3 + 1] = g;
        rgb[i * 3 + 2] = b;
        const l = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        lum[i] = l;
        rawSum += l;
      }
      const meanLum = rawSum / Math.max(1, n);

      // Unsharp mask + adaptive gamma for crisp 100x100 silhouettes on both dark AND bright pastel covers
      const sharp = new Float32Array(n);
      const isHighKey = meanLum > 0.5;
      const gamma = meanLum < 0.2 ? 0.72 : isHighKey ? 1.58 : 0.94;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const i = y * W + x;
          let sum = 0;
          let cnt = 0;
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              const nx = x + dx;
              const ny = y + dy;
              if (nx >= 0 && nx < W && ny >= 0 && ny < H) {
                sum += lum[ny * W + nx];
                cnt += 1;
              }
            }
          }
          const v = clamp(lum[i] + (lum[i] - sum / cnt) * (isHighKey ? 0.78 : 0.58), 0, 1);
          sharp[i] = Math.pow(v, gamma);
        }
      }

      // Compute Floyd-Steinberg binary dot grid once per cover (subdue high-key pastel covers so dots stay crisp & airy)
      const err = this._ditherErr;
      err.set(sharp);
      const bin = new Uint8Array(n);
      const threshold = meanLum < 0.16 ? 0.38 : isHighKey ? 0.58 : 0.44;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const i = y * W + x;
          const old = err[i];
          const val = old >= threshold ? 1 : 0;
          bin[i] = val;
          const q = old - val;
          if (x + 1 < W) err[i + 1] += (q * 7) / 16;
          if (y + 1 < H) {
            if (x > 0) err[i + W - 1] += (q * 3) / 16;
            err[i + W] += (q * 5) / 16;
            if (x + 1 < W) err[i + W + 1] += q / 16;
          }
        }
      }

      const sampled = { W, H, bin, rgb, isHighKey };
      if (this._sampleCache.size >= SAMPLE_CACHE_MAX) {
        const oldest = this._sampleCache.keys().next().value;
        if (oldest !== undefined) this._sampleCache.delete(oldest);
      }
      this._sampleCache.set(cacheKey, sampled);
      return sampled;
    }

    _drawNoSignal(ctx, pw, ph) {
      ctx.fillStyle = DARK_PALETTE.screenBg;
      ctx.fillRect(0, 0, pw, ph);

      const dpr = this.dpr || 1;
      const step = Math.max(8, Math.round(11 * dpr));
      ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
      for (let y = step; y < ph - step / 2; y += step) {
        for (let x = step; x < pw - step / 2; x += step) {
          ctx.fillRect(x, y, Math.max(1, dpr), Math.max(1, dpr));
        }
      }

      ctx.font = `400 ${Math.round(10 * dpr)}px ${MONO_FONT}`;
      ctx.fillStyle = 'rgba(158, 158, 158, 0.72)';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('NO SIGNAL', pw / 2, ph / 2);
      ctx.textAlign = 'start';
    }

    _paintDotMatrix(ctx, pw, ph, beat = 0) {
      const s = this._getSampled100();
      if (!s) {
        this._drawNoSignal(ctx, pw, ph);
        return;
      }

      const { W, H, bin, rgb, isHighKey } = s;
      ctx.fillStyle = DARK_PALETTE.screenBg;
      ctx.fillRect(0, 0, pw, ph);

      const pitchX = pw / W;
      const pitchY = ph / H;
      const baseFill = isHighKey ? 0.54 : COVER_DOT_FILL_RATIO;
      const dotScale = baseFill * (1 + beat * 0.06);
      const dotW = Math.max(1, pitchX * dotScale);
      const dotH = Math.max(1, pitchY * dotScale);
      const offX = (pitchX - dotW) * 0.5;
      const offY = (pitchY - dotH) * 0.5;
      const chalkBase = isHighKey ? 214 : 238;
      const pigmentMix = isHighKey ? 0.18 : 0.24;

      for (let y = 0; y < H; y++) {
        const py = y * pitchY + offY;
        for (let x = 0; x < W; x++) {
          const i = y * W + x;
          if (!bin[i]) continue;
          // Fixed subtle film-tint coloring (subdued on bright pastel covers to preserve Obsidian halftone texture)
          const mr = Math.round(chalkBase * (1 - pigmentMix) + rgb[i * 3] * pigmentMix);
          const mg = Math.round((chalkBase - 2) * (1 - pigmentMix) + rgb[i * 3 + 1] * pigmentMix);
          const mb = Math.round((chalkBase - 6) * (1 - pigmentMix) + rgb[i * 3 + 2] * pigmentMix);
          ctx.fillStyle = `rgb(${mr},${mg},${mb})`;
          ctx.fillRect(x * pitchX + offX, py, dotW, dotH);
        }
      }
    }

    redraw() {
      if (this.destroyed) return;
      this._staticKey = '';
      this._mainDrawnKey = '';
      this.renderOnce(nowMs());
    }

    renderOnce(ts = nowMs()) {
      if (!this.canvas || !this.ctx || this.destroyed) return;
      if (!isElementVisible(this.canvas)) return;
      this.resize();
      const pw = this.canvas.width;
      const ph = this.canvas.height;
      if (pw <= 0 || ph <= 0) return;

      const beat = this.reducedMotion || !this.playing || this.beatEnergy < COVER_BEAT_MIN_ENERGY ? 0 : this.beatEnergy;
      this._lastRenderedBeat = beat;
      this._lastDrawTs = ts;

      this.ctx.setTransform(1, 0, 0, 1, 0, 0);

      if (beat > 0) {
        this._paintDotMatrix(this.ctx, pw, ph, beat);
        this._mainDrawnKey = '';
        return;
      }

      const key = this._makeStaticKey(this.width, this.height);
      if (key !== this._staticKey || !this._staticCanvas || this._staticCanvas.width !== pw || this._staticCanvas.height !== ph) {
        this._staticCanvas = createOffscreenCanvas(pw, ph);
        if (this._staticCanvas) {
          const sctx = this._staticCanvas.getContext('2d');
          if (sctx) this._paintDotMatrix(sctx, pw, ph, 0);
        }
        this._staticKey = key;
      }

      if (this._staticCanvas) {
        this.ctx.clearRect(0, 0, pw, ph);
        this.ctx.drawImage(this._staticCanvas, 0, 0);
      } else {
        this._paintDotMatrix(this.ctx, pw, ph, 0);
      }
      this._mainDrawnKey = key;
    }
  }

  // =========================================================================
  // 2. Pure Flat `=` ASCII Progress Scrubber (Zero Waveform Jitter, Zero Cue)
  // =========================================================================
  const KEY_SEEK_SEC = 5;
  const FLASH_MS = 150;

  class WaveformScrubber {
    constructor(canvas, opts = {}) {
      this.canvas = canvas;
      this.ctx = canvas ? canvas.getContext('2d') : null;
      this.onSeek = typeof opts.onSeek === 'function' ? opts.onSeek : null;
      this.onScrubPreview = typeof opts.onScrubPreview === 'function' ? opts.onScrubPreview : null;

      this.trackKey = 'idle';
      this.currentTime = 0;
      this.duration = 0;
      this.playing = false;
      this.speaking = false;
      this.theme = 'dark';

      this.hoverRatio = null;
      this.dragRatio = null;
      this.dragging = false;
      this.focused = false;
      this.flashUntil = 0;
      this.flashTimer = null;
      this.destroyed = false;

      this.width = 412;
      this.height = 18;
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

    resize() {
      if (!this.canvas || !this.ctx) return;
      const rect = this.canvas.getBoundingClientRect();
      const w = Math.max(120, Math.round(rect.width || this.canvas.clientWidth || 412));
      const h = Math.max(16, Math.round(rect.height || this.canvas.clientHeight || 18));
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
      this.trackKey = track ? `${track.id || ''}:${track.name || ''}` : 'idle';
      this.render();
    }

    setState(patch = {}) {
      if (patch.currentTime !== undefined) this.currentTime = Math.max(0, Number(patch.currentTime) || 0);
      if (patch.duration !== undefined) this.duration = Math.max(0, Number(patch.duration) || 0);
      if (patch.playing !== undefined) this.playing = Boolean(patch.playing);
      if (patch.speaking !== undefined) this.speaking = Boolean(patch.speaking);
      if (patch.theme !== undefined) this.theme = 'dark';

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
      if (this.flashTimer) {
        clearTimeout(this.flashTimer);
        this.flashTimer = null;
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
        this.dragRatio = this._ratioFromEvent(e);
        this.hoverRatio = this.dragRatio;
        if (this.onScrubPreview && this.duration > 0) {
          this.onScrubPreview(this.dragRatio * this.duration, { dragging: true });
        }
        this.render();
      });

      c.addEventListener('pointermove', (e) => {
        const ratio = this._ratioFromEvent(e);
        if (this.dragging) {
          this.dragRatio = ratio;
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

    render(ts = nowMs()) {
      const ctx = this.ctx;
      if (!ctx) return;
      const w = this.width;
      const h = this.height;
      const pal = DARK_PALETTE;

      ctx.clearRect(0, 0, w, h);

      const prog = this.duration > 0 ? clamp(this.currentTime / this.duration, 0, 1) : 0;
      const step = 7.4;
      const count = Math.max(16, Math.floor((w - 6) / step));
      const headIdx = this.duration > 0 ? clamp(Math.round(prog * (count - 1)), 0, count - 1) : 0;
      const hoverTarget = this.hoverRatio;
      const previewLo = hoverTarget !== null ? Math.min(prog, hoverTarget) : -1;
      const previewHi = hoverTarget !== null ? Math.max(prog, hoverTarget) : -1;

      const flashing = ts < this.flashUntil;
      ctx.font = `400 11px ${MONO_FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      for (let i = 0; i < count; i++) {
        const x = 4 + i * step + step * 0.5;
        if (i === headIdx) {
          ctx.fillStyle = pal.cursor;
          const cw = flashing ? 3 : 2;
          ctx.fillRect(Math.round(x) - 0.5, 2, cw, Math.max(8, h - 4));
        } else {
          const played = this.duration > 0 && i < headIdx;
          const ratio = i / Math.max(1, count - 1);
          const inPreview = hoverTarget !== null && !played && this.duration > 0 && ratio >= previewLo && ratio <= previewHi;
          ctx.fillStyle = played ? '#e8e8e8' : inPreview ? '#8a8a8a' : '#3f3f3f';
          ctx.fillText('=', x, h * 0.5 + 0.5);
        }
      }

      // Subtle warm-amber hover line + [MM:SS] preview bubble
      if (hoverTarget !== null) {
        const hx = Math.round(clamp(hoverTarget * w, 1, w - 2));
        ctx.fillStyle = this.dragging ? 'rgba(242, 183, 101, 0.92)' : 'rgba(242, 183, 101, 0.72)';
        ctx.fillRect(hx, 2, 1, Math.max(6, h - 4));

        if (this.duration > 0) {
          const previewText = fmtTimeBracket(hoverTarget * this.duration);
          ctx.font = `400 9px ${MONO_FONT}`;
          const tw = Math.ceil(ctx.measureText(previewText).width + 8);
          const bx = clamp(Math.round(hx - tw / 2), 1, w - tw - 1);
          const byTop = Math.max(1, Math.round((h - 12) / 2));
          ctx.fillStyle = pal.bubbleBg;
          roundRectPath(ctx, bx, byTop, tw, 12, 2);
          ctx.fill();
          ctx.strokeStyle = pal.bubbleBorder;
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.fillStyle = pal.bubbleText;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(previewText, bx + tw / 2, byTop + 6.5);
        }
      }
      ctx.textAlign = 'start';
    }
  }

  // =========================================================================
  // 3. Full-Width Dynamic Emotional XY Pad — PURE (+) Cursor (Zero Outer Box!)
  // =========================================================================
  const MOOD_KEY_STEP = 0.25;
  const HOLD_COMMIT_MS = 500;
  const HOLD_VISIBLE_MS = 120;
  const HOLD_MOVE_TOLERANCE_PX = 6;
  const DBLCLICK_GRACE_MS = 280;
  const TRAIL_MAX_POINTS = 6;
  const TRAIL_FADE_MS = 600;
  const TRAIL_GLYPHS = ['+', '*', ':', '·', '·', '·'];
  const DEFAULT_ERROR_TEXT = '没调上 · 点此重试';

  class MoodXYPad {
    constructor(canvas, opts = {}) {
      this.canvas = canvas;
      this.ctx = canvas ? canvas.getContext('2d') : null;
      const preview = opts.onPreview || opts.onChange;
      this.onPreview = typeof preview === 'function' ? preview : null;
      this.onCommit = typeof opts.onCommit === 'function' ? opts.onCommit : null;
      this.moodQuads = normalizeMoodQuads(opts.moodQuads || null);

      this.x = 0;
      this.y = 0;
      this.dispX = 0;
      this.dispY = 0;
      this.hover = null;
      this.dragging = false;
      this.busy = false;
      this.theme = 'dark';
      this.dirty = false;
      this.error = null;
      this.errorRect = null;
      this.hold = null;
      this.holdFlashUntil = 0;
      this.holdCommitted = false;
      this.lastRetryTs = 0;
      this.pendingCommitTimer = null;
      this.trail = [];
      this.destroyed = false;

      this.width = 508;
      this.height = 88;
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
      const w = Math.max(160, Math.round(rect.width || this.canvas.clientWidth || 508));
      const h = Math.max(72, Math.round(rect.height || this.canvas.clientHeight || 88));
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

    setMoodQuads(moodQuads) {
      this.moodQuads = normalizeMoodQuads(moodQuads);
      this.renderOnce(nowMs());
    }

    setTheme() {
      this.theme = 'dark';
      this.renderOnce(nowMs());
    }

    setBusy(bool) {
      this.busy = Boolean(bool);
      if (this.busy) this._ensureLoop();
      else this.renderOnce(nowMs());
    }

    setLoading(bool) {
      this.setBusy(bool);
    }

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
        this.dirty = false;
        this._ensureLoop();
      }
    }

    getMood() {
      return describeMoodCoordClient(this.x, this.y, this.moodQuads);
    }

    _emitPreview() {
      if (this.onPreview) this.onPreview(describeMoodCoordClient(this.x, this.y, this.moodQuads));
    }

    _commit(mode) {
      this._cancelPendingCommit();
      this.dirty = false;
      this.error = null;
      if (this.canvas) this.canvas.style.cursor = '';
      const mood = describeMoodCoordClient(this.x, this.y, this.moodQuads);
      if (this.onCommit) this.onCommit({ ...mood, mode: mode === 'now' ? 'now' : 'next' });
      this.renderOnce(nowMs());
    }

    _scheduleNextCommit() {
      this._cancelPendingCommit();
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
      const padX = 24;
      const padY = 18;
      const gridPadX = 16;
      const gridPadY = 16;
      return {
        padX,
        padY,
        innerW: Math.max(40, w - padX * 2),
        innerH: Math.max(24, h - padY * 2),
        gridPadX,
        gridPadY,
        gridW: Math.max(40, w - gridPadX * 2),
        gridH: Math.max(20, h - gridPadY * 2),
      };
    }

    _placeReticleAvoidingCorners(rawX, rawY, w, h) {
      return {
        x: clamp(rawX, 16, Math.max(16, w - 16)),
        y: clamp(rawY, 12, Math.max(12, h - 12)),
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
        if (this.pendingCommitTimer || this.dirty) {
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
      this.dispX += (this.x - this.dispX) * 0.22;
      this.dispY += (this.y - this.dispY) * 0.22;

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

    renderOnce(ts = nowMs()) {
      const ctx = this.ctx;
      if (!ctx) return;
      const w = this.width;
      const h = this.height;
      const pal = DARK_PALETTE;
      const human = pal.human;
      ctx.clearRect(0, 0, w, h);

      const { padX, padY, innerW, innerH, gridPadX, gridPadY, gridW, gridH } = this._layout(w, h);
      const rawPuckX = padX + ((this.dispX + 1) / 2) * innerW;
      const rawPuckY = padY + ((1 - this.dispY) / 2) * innerH;
      const placed = this._placeReticleAvoidingCorners(rawPuckX, rawPuckY, w, h);
      const puckPx = placed.x;
      const puckPy = placed.y;
      const busyPulse = this.busy ? 0.5 + 0.5 * Math.sin(ts * 0.009) : 0;

      // Press-and-hold charge expands the surrounding warm dot ripple radius smoothly (ZERO outer rectangle box!)
      let holdBoost = 0;
      if (this.hold) {
        const elapsed = nowMs() - this.hold.startTs;
        if (elapsed > HOLD_VISIBLE_MS) {
          holdBoost = clamp(elapsed / HOLD_COMMIT_MS, 0, 1);
        }
      } else if (ts < this.holdFlashUntil) {
        holdBoost = clamp((this.holdFlashUntil - ts) / 260, 0, 1);
      }

      // 1) Subtle center crosshair axes
      const midX = Math.round(w / 2) + 0.5;
      const midY = Math.round(h / 2) + 0.5;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(14, midY);
      ctx.lineTo(w - 14, midY);
      ctx.moveTo(midX, 12);
      ctx.lineTo(midX, h - 12);
      ctx.stroke();

      let hoverPx = null;
      let hoverPy = null;
      if (this.hover && !this.dragging) {
        hoverPx = padX + ((this.hover.x + 1) / 2) * innerW;
        hoverPy = padY + ((1 - this.hover.y) / 2) * innerH;
      }

      // 2) Full-width adaptive dot grid (25 cols on 540px desktop, 17 cols on narrow)
      const cols = w > 400 ? 25 : 17;
      const rows = 5;
      const innerRippleR = 28 + holdBoost * 12 + busyPulse * 6;
      const outerRippleR = 46 + holdBoost * 16 + busyPulse * 8;
      ctx.font = `400 9px ${MONO_FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      for (let r = 0; r < rows; r++) {
        const gy = gridPadY + (r / (rows - 1)) * gridH;
        for (let c = 0; c < cols; c++) {
          const gx = gridPadX + (c / (cols - 1)) * gridW;
          const dPx = Math.hypot(gx - puckPx, gy - puckPy);
          if (Math.hypot((gx - puckPx) * 0.68, gy - puckPy) < 16) continue; // clean breathing room around pure (+)

          if (dPx < innerRippleR) {
            const alpha = clamp(0.72 + holdBoost * 0.24 + busyPulse * 0.16, 0.72, 0.98);
            ctx.fillStyle = rgba(pal.humanBright, alpha);
            ctx.fillText('+', gx, gy);
          } else if (dPx < outerRippleR) {
            ctx.fillStyle = rgba(human, clamp(0.44 + holdBoost * 0.3, 0.44, 0.78));
            ctx.fillText(':', gx, gy);
          } else {
            let hoverBoost = 0;
            if (hoverPx !== null) {
              const dH = Math.hypot(gx - hoverPx, gy - hoverPy);
              if (dH < 28) hoverBoost = (1 - dH / 28) * 0.35;
            }
            ctx.fillStyle =
              hoverBoost > 0.04
                ? rgba(pal.compass, clamp(0.55 + hoverBoost * 0.4, 0.55, 0.9))
                : 'rgba(255, 255, 255, 0.16)';
            ctx.fillText('·', gx, gy);
          }
        }
      }

      // 3) 6-point fading character trail during drag
      if (this.trail.length) {
        const now = nowMs();
        ctx.font = `400 9.5px ${MONO_FONT}`;
        for (let i = 0; i < this.trail.length; i++) {
          const pt = this.trail[i];
          const age = now - pt.ts;
          if (age >= TRAIL_FADE_MS) continue;
          const fade = (1 - age / TRAIL_FADE_MS) * (1 - i / (TRAIL_MAX_POINTS + 1));
          const trPlaced = this._placeReticleAvoidingCorners(
            padX + ((pt.x + 1) / 2) * innerW,
            padY + ((1 - pt.y) / 2) * innerH,
            w,
            h
          );
          if (Math.hypot(trPlaced.x - puckPx, trPlaced.y - puckPy) < 14) continue;
          ctx.fillStyle = rgba(human, clamp(fade * 0.82, 0.08, 0.82));
          ctx.fillText(TRAIL_GLYPHS[i] || '·', trPlaced.x, trPlaced.y);
        }
      }

      // 4) PURE warm-amber (+) glyph ONLY — ZERO outer filled rectangle & ZERO stroke box!
      ctx.font = `500 11.5px ${MONO_FONT}`;
      ctx.fillStyle = this.dragging || holdBoost > 0.15 ? '#ffe6b3' : '#f8c97d';
      ctx.fillText('(+)', puckPx, puckPy + 0.5);

      ctx.textAlign = 'start';
      this._drawErrorPill(ctx, w, h, padY, pal);
    }

    _drawErrorPill(ctx, w, h, padY, pal) {
      if (!this.error) {
        this.errorRect = null;
        return;
      }
      const text = this.error.message || DEFAULT_ERROR_TEXT;
      ctx.font = `400 10.5px ${CJK_FONT}`;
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
    DEFAULT_MOOD_QUADS,
    normalizeMoodQuads,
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
