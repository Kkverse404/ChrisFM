/**
 * [INPUT]: 依赖页面 #coverMatrixCanvas、#waveformCanvas、#tunerAsciiCanvas 及曲目封面代理 /api/cover 与实时音频能量/站点数据
 * [OUTPUT]: 提供 window.ChrisHardware 与 module.exports（活态自然微动 100×100 点阵封面 DotMatrixCoverEngine、纯白粉笔+信号针进度条 WaveformScrubber、7 站机械滚轮调频窗 MechanicalFmTuner）
 * [POS]: 暗曜石全 ASCII 硬件 Canvas 视觉组件层，95/5 黑白灰 + 单信号突出色，零外部依赖与零个人艺人硬编码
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

  const SIGNAL_PRESETS = {
    vermilion: { key: 'vermilion', hex: '#ff3b1d', rgb: [255, 59, 29] },
    cobalt: { key: 'cobalt', hex: '#3b7cff', rgb: [59, 124, 255] },
    titanium: { key: 'titanium', hex: '#d9ba73', rgb: [217, 186, 115] },
  };

  const FONT_PRESETS = {
    fusion: {
      key: 'fusion',
      family: '"Fusion Pixel 12px", Consolas, monospace',
      tunerSpec: 12,
      tunerRuler: 12,
      tunerLabel: 12,
      tunerLabelSm: 12,
      scrubSize: 12,
      noSignalSize: 11,
    },
    unifont: {
      key: 'unifont',
      family: '"GNU Unifont", Consolas, monospace',
      tunerSpec: 12,
      tunerRuler: 13,
      tunerLabel: 14,
      tunerLabelSm: 13,
      scrubSize: 13,
      noSignalSize: 12,
    },
    maple: {
      key: 'maple',
      family: '"Maple Mono CN", "JetBrains Mono", Consolas, monospace',
      tunerSpec: 10.5,
      tunerRuler: 11,
      tunerLabel: 12,
      tunerLabelSm: 11,
      scrubSize: 11,
      noSignalSize: 10,
    },
  };

  const DARK_PALETTE = {
    chalk: '#f3f3f3',
    chalkRgb: [243, 243, 243],
    mutedRgb: [148, 148, 148],
    dimRgb: [110, 110, 110],
    unplayed: '#3f3f3f',
    preview: '#8a8a8a',
    screenBg: '#090909',
    bubbleBg: 'rgba(11, 11, 11, 0.96)',
    bubbleBorder: 'rgba(243, 243, 243, 0.22)',
    bubbleText: '#f3f3f3',
    pillBg: 'rgba(11, 11, 11, 0.96)',
  };

  function parseSignalColor(input) {
    const raw = String(input || '').trim().toLowerCase();
    if (!raw) return null;
    if (Object.prototype.hasOwnProperty.call(SIGNAL_PRESETS, raw)) {
      return SIGNAL_PRESETS[raw];
    }
    const hex6 = /^#([0-9a-f]{6})$/i.exec(raw);
    if (hex6) {
      const n = parseInt(hex6[1], 16);
      return {
        key: 'custom',
        hex: `#${hex6[1]}`,
        rgb: [(n >> 16) & 255, (n >> 8) & 255, n & 255],
      };
    }
    const hex3 = /^#([0-9a-f]{3})$/i.exec(raw);
    if (hex3) {
      const s = hex3[1];
      const r = parseInt(s[0] + s[0], 16);
      const g = parseInt(s[1] + s[1], 16);
      const b = parseInt(s[2] + s[2], 16);
      return {
        key: 'custom',
        hex: `#${s[0]}${s[0]}${s[1]}${s[1]}${s[2]}${s[2]}`,
        rgb: [r, g, b],
      };
    }
    const rgbMatch = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(raw);
    if (rgbMatch) {
      const r = clamp(Number(rgbMatch[1]) || 0, 0, 255);
      const g = clamp(Number(rgbMatch[2]) || 0, 0, 255);
      const b = clamp(Number(rgbMatch[3]) || 0, 0, 255);
      const hex = `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
      return { key: 'custom', hex, rgb: [r, g, b] };
    }
    return null;
  }

  function resolveSignalAccent(explicitColor) {
    if (explicitColor) {
      const parsed = parseSignalColor(explicitColor);
      if (parsed) return parsed;
    }
    if (typeof document !== 'undefined' && document.documentElement) {
      const attr = document.documentElement.getAttribute('data-accent');
      if (attr) {
        const fromAttr = parseSignalColor(attr);
        if (fromAttr) return fromAttr;
      }
      if (typeof getComputedStyle === 'function') {
        const cs = getComputedStyle(document.documentElement);
        const cssSig = cs.getPropertyValue('--sig') || cs.getPropertyValue('--cfm-sig');
        const fromCss = parseSignalColor(cssSig);
        if (fromCss) return fromCss;
      }
    }
    return SIGNAL_PRESETS.cobalt;
  }

  function resolveActiveFontPreset() {
    if (typeof document !== 'undefined' && document.documentElement) {
      const key = String(document.documentElement.getAttribute('data-font') || '').trim().toLowerCase();
      if (Object.prototype.hasOwnProperty.call(FONT_PRESETS, key)) {
        return FONT_PRESETS[key];
      }
    }
    return FONT_PRESETS.fusion;
  }

  // Universal 7-station fallback list (zero personal artist/playlist hardcoding)
  const DEFAULT_STATIONS = [
    {
      id: 'now',
      freq: '88.5',
      name: '此刻',
      kind: 'now',
      strength: 0.94,
      energy: 0.45,
      clusterStyle: 'now',
      sourceDesc: '全红心智能混合 · 顺应时段与天气',
    },
    {
      id: 's1',
      freq: '91.6',
      name: '留白',
      kind: 'personal',
      strength: 0.82,
      energy: 0.22,
      clusterStyle: 'calm',
      sourceDesc: '低能静谧聚落',
    },
    {
      id: 's2',
      freq: '94.8',
      name: '微醺',
      kind: 'personal',
      strength: 0.90,
      energy: 0.40,
      clusterStyle: 'tipsy',
      sourceDesc: '暖调慢拍聚落',
    },
    {
      id: 's3',
      freq: '98.2',
      name: '律动',
      kind: 'personal',
      strength: 0.84,
      energy: 0.62,
      clusterStyle: 'groove',
      sourceDesc: '节拍推进聚落',
    },
    {
      id: 's4',
      freq: '101.6',
      name: '现场',
      kind: 'personal',
      strength: 0.88,
      energy: 0.78,
      clusterStyle: 'live',
      sourceDesc: '明快张力聚落',
    },
    {
      id: 's5',
      freq: '105.0',
      name: '呐喊',
      kind: 'personal',
      strength: 0.86,
      energy: 0.94,
      clusterStyle: 'catharsis',
      sourceDesc: '高能释放聚落',
    },
    {
      id: 'fresh',
      freq: '108.0',
      name: '新声',
      kind: 'fresh',
      strength: 0.80,
      energy: 0.56,
      clusterStyle: 'fresh',
      sourceDesc: '100% 歌单外全新发现',
    },
  ];

  function normalizeStation(raw, idx) {
    const fallback = DEFAULT_STATIONS[idx % DEFAULT_STATIONS.length];
    const src = raw && typeof raw === 'object' ? raw : {};
    const id = String(src.id || fallback.id || `s${idx}`).trim();
    const freq = String(src.freq || fallback.freq || (88.5 + idx * 3.2).toFixed(1)).trim();
    const name = String(src.name || fallback.name || '频点').trim();
    const kind = String(src.kind || (id === 'now' ? 'now' : id === 'fresh' ? 'fresh' : 'personal'));
    const energy = Number.isFinite(Number(src.energy)) ? clamp(Number(src.energy), 0, 1) : fallback.energy;
    let strength = Number(src.strength);
    if (!Number.isFinite(strength)) {
      const trackCount = Array.isArray(src.trackIds) ? src.trackIds.length : 0;
      strength = trackCount > 0 ? clamp(0.74 + Math.min(1, trackCount / 120) * 0.22, 0.74, 0.96) : fallback.strength;
    } else {
      strength = clamp(strength, 0.35, 1);
    }
    return {
      ...src,
      id,
      freq,
      name,
      kind,
      energy,
      strength,
      clusterStyle: String(src.clusterStyle || fallback.clusterStyle || kind),
      sourceDesc: String(src.sourceDesc || src.source || fallback.sourceDesc || ''),
    };
  }

  function normalizeStationsList(list) {
    if (!Array.isArray(list) || list.length === 0) {
      return DEFAULT_STATIONS.map((s, idx) => normalizeStation(s, idx));
    }
    return list.map((s, idx) => normalizeStation(s, idx));
  }

  // =========================================================================
  // 1. Living 100×100 Floyd-Steinberg Physical-Pixel Dot-Matrix Cover Engine
  // =========================================================================
  const COVER_GRID = 100;
  const COVER_DOT_FILL_RATIO = 0.62;
  const COVER_FRAME_INTERVAL_MS = 50; // ~20fps calm rhythm for low browser CPU
  const TRACK_MORPH_MS = 550;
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

      // Cached static offscreen bitmap (0 CPU when idle/paused and settled)
      this._staticCanvas = null;
      this._staticKey = '';
      this._mainDrawnKey = '';

      this.playing = false;
      this.speaking = false;
      this.suspended = false;
      this.beatEnergy = 0;
      this._smoothEnergy = 0;
      this._playFactor = 0;
      this.reducedMotion = detectReducedMotion();

      // Track-change scatter & reassemble transition (~550ms)
      this._morphStartTs = -1;

      // Smooth velocity-vector Gaussian pointer brush (ZERO circles, ZERO glow blobs)
      this._pointer = { active: false, gx: -999, gy: -999, vx: 0, vy: 0, strength: 0 };

      this.width = 174;
      this.height = 174;
      this.dpr = 1;
      this.rafId = null;
      this._lastFrameTs = -1;
      this.destroyed = false;

      this._onFrame = this._onFrame.bind(this);
      this._onPointerMove = this._handlePointerMove.bind(this);
      this._onPointerLeave = this._handlePointerLeave.bind(this);
      this._onVisibility = () => {
        if (isDocHidden()) this._stopLoop();
        else this._syncLoop();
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
          const changed = this.resize();
          const stale =
            this.canvas &&
            isElementVisible(this.canvas) &&
            this._mainDrawnKey !== this._makeStaticKey(this.width, this.height);
          if (changed || stale) {
            this.renderOnce(nowMs());
          }
          this._syncLoop();
        });
        this._ro.observe(this.canvas);
      }

      this.resize();
      this.renderOnce(nowMs());
    }

    _handlePointerMove(e) {
      if (!this.canvas || this.reducedMotion || this.suspended) return;
      const rect = this.canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = ((e.clientX - rect.left) / rect.width) * COVER_GRID;
      const ny = ((e.clientY - rect.top) / rect.height) * COVER_GRID;
      if (this._pointer.active) {
        this._pointer.vx = clamp(nx - this._pointer.gx, -8, 8);
        this._pointer.vy = clamp(ny - this._pointer.gy, -8, 8);
      }
      this._pointer.gx = nx;
      this._pointer.gy = ny;
      this._pointer.active = true;
      this._pointer.strength = 1;
      this._syncLoop();
    }

    _handlePointerLeave() {
      this._pointer.active = false;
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
      if (patch.suspended !== undefined) this.suspended = Boolean(patch.suspended);
      if (!this.playing) this.beatEnergy = 0;
      this._syncLoop();
    }

    setSuspended(bool) {
      const next = Boolean(bool);
      if (next === this.suspended) return;
      this.suspended = next;
      if (this.suspended) {
        this._stopLoop();
      } else {
        this._syncLoop();
        if (!this.rafId) this.renderOnce(nowMs());
      }
    }

    setReducedMotion(bool) {
      this.reducedMotion = Boolean(bool);
      if (this.reducedMotion) {
        this.beatEnergy = 0;
        this._smoothEnergy = 0;
        this._playFactor = 0;
        this._morphStartTs = -1;
        this._pointer.strength = 0;
        this._stopLoop();
      }
      this.renderOnce(nowMs());
      this._syncLoop();
    }

    setBeatEnergy(energy01) {
      const e = this.reducedMotion || !this.playing ? 0 : clamp(Number(energy01) || 0, 0, 1);
      this.beatEnergy = e;
      if (this.playing && !this.reducedMotion && !this.suspended && !isDocHidden()) {
        this._syncLoop();
      }
    }

    triggerTrackChange() {
      if (this.reducedMotion || this.suspended || isDocHidden()) return;
      this._morphStartTs = nowMs();
      this._syncLoop();
    }

    setCoverUrl(url) {
      const clean = String(url || '').trim();
      if (clean === this.coverUrl && (this._img || !clean)) return;
      const hadPrevious = Boolean(this.coverUrl);
      this.coverUrl = clean;
      this.loadSeq += 1;
      const mySeq = this.loadSeq;
      this._img = null;
      this._staticKey = '';

      if (!clean || typeof Image === 'undefined') {
        this.renderOnce(nowMs());
        return;
      }

      const proxied =
        clean.startsWith('/api/cover') || clean.startsWith('data:')
          ? clean
          : `/api/cover?url=${encodeURIComponent(clean)}`;

      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        if (mySeq !== this.loadSeq || this.destroyed) return;
        this._img = img;
        this._staticKey = '';
        if (hadPrevious && !this.reducedMotion && !this.suspended && !isDocHidden()) {
          this.triggerTrackChange();
        } else {
          this.renderOnce(nowMs());
          this._syncLoop();
        }
      };
      img.onerror = () => {
        if (mySeq !== this.loadSeq || this.destroyed) return;
        this._img = null;
        this._staticKey = '';
        this.renderOnce(nowMs());
      };
      img.src = proxied;
    }

    redraw() {
      if (this.destroyed) return;
      this._staticKey = '';
      this._mainDrawnKey = '';
      this.renderOnce(nowMs());
    }

    destroy() {
      this.destroyed = true;
      this._stopLoop();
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
      this._sampleCache.clear();
    }

    _getMorphRemaining(ts) {
      if (this._morphStartTs < 0) return 0;
      const elapsed = ts - this._morphStartTs;
      if (elapsed >= TRACK_MORPH_MS) {
        this._morphStartTs = -1;
        return 0;
      }
      return clamp(1 - elapsed / TRACK_MORPH_MS, 0, 1);
    }

    _needsAnimation(ts = nowMs()) {
      if (this.destroyed || this.suspended || this.reducedMotion || isDocHidden()) return false;
      if (!this.canvas || !this.ctx || !this._img) return false;
      if (!isElementVisible(this.canvas)) return false;
      if (this._getMorphRemaining(ts) > 0.004) return true;
      if (this._pointer.strength > 0.01) return true;
      const isNativeMobile = Boolean(
        globalScope &&
          globalScope.ChrisAudioGraph &&
          typeof globalScope.ChrisAudioGraph.isNativeMediaPlaybackOnly === 'function' &&
          globalScope.ChrisAudioGraph.isNativeMediaPlaybackOnly()
      );
      if (isNativeMobile) return false;
      if (this.playing) return true;
      if (this._playFactor > 0.008) return true;
      return false;
    }

    _syncLoop() {
      if (!this._needsAnimation()) {
        this._stopLoop();
        return;
      }
      if (!this.rafId && typeof requestAnimationFrame === 'function') {
        this._lastFrameTs = -1;
        this.rafId = requestAnimationFrame(this._onFrame);
      }
    }

    _stopLoop() {
      if (this.rafId) {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
    }

    _onFrame(ts) {
      this.rafId = null;
      if (this.destroyed || this.suspended || isDocHidden()) return;
      const now = Number.isFinite(ts) ? ts : nowMs();
      const elapsed = this._lastFrameTs >= 0 ? now - this._lastFrameTs : COVER_FRAME_INTERVAL_MS;
      if (elapsed >= COVER_FRAME_INTERVAL_MS - 2) {
        const dt = clamp(elapsed / 1000, 0.008, 0.08);
        this._lastFrameTs = now;
        this._stepPhysics(dt);
        this.renderOnce(now);
      }
      if (this._needsAnimation(now) && typeof requestAnimationFrame === 'function') {
        this.rafId = requestAnimationFrame(this._onFrame);
      } else if (!this.playing && !this.suspended && !isDocHidden()) {
        // Snap cleanly to crisp cached static frame once motion settles (0% idle CPU)
        this._playFactor = 0;
        this._pointer.strength = 0;
        this._pointer.vx = 0;
        this._pointer.vy = 0;
        this.renderOnce(now);
      }
    }

    _stepPhysics(dt) {
      const targetPlay = this.playing && !this.reducedMotion ? 1 : 0;
      const playEase = 1 - Math.exp(-dt * (targetPlay ? 4.5 : 5.5));
      this._playFactor += (targetPlay - this._playFactor) * playEase;
      if (!this.playing && this._playFactor < 0.008) this._playFactor = 0;

      const energyEase = 1 - Math.exp(-dt * 8.0);
      const targetEnergy = this.playing ? this.beatEnergy : 0;
      this._smoothEnergy += (targetEnergy - this._smoothEnergy) * energyEase;

      // Elastic spring-back decay for pointer brush (zero static circle)
      const velDecay = Math.pow(0.84, dt * 60);
      const strDecay = Math.pow(this._pointer.active ? 0.88 : 0.80, dt * 60);
      this._pointer.vx *= velDecay;
      this._pointer.vy *= velDecay;
      this._pointer.strength *= strDecay;
      if (this._pointer.strength < 0.01) {
        this._pointer.strength = 0;
        this._pointer.vx = 0;
        this._pointer.vy = 0;
      }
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
      octx.fillStyle = DARK_PALETTE.screenBg;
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

      // Unsharp mask + adaptive gamma for crisp 100x100 silhouettes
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

      // Floyd-Steinberg binary error-diffusion dithering
      const err = this._ditherErr;
      err.set(sharp);
      const bin = new Uint8Array(n);
      const threshold = meanLum < 0.16 ? 0.38 : isHighKey ? 0.58 : 0.44;
      let activeCount = 0;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const i = y * W + x;
          const old = err[i];
          const val = old >= threshold ? 1 : 0;
          bin[i] = val;
          activeCount += val;
          const q = old - val;
          if (x + 1 < W) err[i + 1] += (q * 7) / 16;
          if (y + 1 < H) {
            if (x > 0) err[i + W - 1] += (q * 3) / 16;
            err[i + W] += (q * 5) / 16;
            if (x + 1 < W) err[i + W + 1] += q / 16;
          }
        }
      }

      // Precompute flat active-dot arrays (~3500-4500 dots, <1.5ms/frame)
      const pxArr = new Float32Array(activeCount);
      const pyArr = new Float32Array(activeCount);
      const phaseArr = new Float32Array(activeCount);
      const angArr = new Float32Array(activeCount);
      const distArr = new Float32Array(activeCount);
      const colArr = new Array(activeCount);
      const chalkBase = isHighKey ? 214 : 238;
      const pigmentMix = isHighKey ? 0.18 : 0.24;

      let idx = 0;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const i = y * W + x;
          if (!bin[i]) continue;
          pxArr[idx] = x;
          pyArr[idx] = y;
          const hash = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
          const frac = hash - Math.floor(hash);
          phaseArr[idx] = frac * Math.PI * 2;
          angArr[idx] = ((frac * 7.31) % 1) * Math.PI * 2;
          distArr[idx] = Math.hypot((x - W * 0.5) / (W * 0.5), (y - H * 0.5) / (H * 0.5));
          const mr = Math.round(chalkBase * (1 - pigmentMix) + rgb[i * 3] * pigmentMix);
          const mg = Math.round((chalkBase - 2) * (1 - pigmentMix) + rgb[i * 3 + 1] * pigmentMix);
          const mb = Math.round((chalkBase - 6) * (1 - pigmentMix) + rgb[i * 3 + 2] * pigmentMix);
          colArr[idx] = `rgb(${mr},${mg},${mb})`;
          idx += 1;
        }
      }

      const sampled = { W, H, isHighKey, activeCount, pxArr, pyArr, phaseArr, angArr, distArr, colArr };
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

      const fp = resolveActiveFontPreset();
      ctx.font = `400 ${Math.round(fp.noSignalSize * dpr)}px ${fp.family}`;
      ctx.fillStyle = 'rgba(158, 158, 158, 0.72)';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('NO SIGNAL', pw / 2, ph / 2);
      ctx.textAlign = 'start';
    }

    _paintStaticDotMatrix(ctx, pw, ph) {
      const s = this._getSampled100();
      if (!s) {
        this._drawNoSignal(ctx, pw, ph);
        return;
      }
      const { W, H, isHighKey, activeCount, pxArr, pyArr, colArr } = s;
      ctx.fillStyle = DARK_PALETTE.screenBg;
      ctx.fillRect(0, 0, pw, ph);

      const pitchX = pw / W;
      const pitchY = ph / H;
      const baseFill = isHighKey ? 0.54 : COVER_DOT_FILL_RATIO;
      const dotW = Math.max(1, pitchX * baseFill);
      const dotH = Math.max(1, pitchY * baseFill);
      const offX = (pitchX - dotW) * 0.5;
      const offY = (pitchY - dotH) * 0.5;

      let lastCol = '';
      for (let k = 0; k < activeCount; k++) {
        const col = colArr[k];
        if (col !== lastCol) {
          ctx.fillStyle = col;
          lastCol = col;
        }
        ctx.fillRect(pxArr[k] * pitchX + offX, pyArr[k] * pitchY + offY, dotW, dotH);
      }
    }

    _paintDynamicDotMatrix(ctx, pw, ph, ts, morphRem) {
      const s = this._getSampled100();
      if (!s) {
        this._drawNoSignal(ctx, pw, ph);
        return;
      }
      const { W, H, isHighKey, activeCount, pxArr, pyArr, phaseArr, angArr, colArr } = s;
      ctx.fillStyle = DARK_PALETTE.screenBg;
      ctx.fillRect(0, 0, pw, ph);

      const t = ts * 0.001;
      const pitchX = pw / W;
      const pitchY = ph / H;
      const baseFill = isHighKey ? 0.54 : COVER_DOT_FILL_RATIO;
      const baseDotW = Math.max(1, pitchX * baseFill);
      const baseDotH = Math.max(1, pitchY * baseFill);

      // Subtle layered non-periodic melody breathing (±0.11..0.22 cells, ±6% size pulse)
      const melodyWave =
        (Math.sin(t * 2.1) * 0.45 + Math.sin(t * 3.7 + 1.1) * 0.35 + Math.sin(t * 1.15) * 0.2) * 0.5 + 0.5;
      const energyMix = clamp(this._smoothEnergy * 0.65 + melodyWave * 0.35, 0, 1);
      const sway = (0.11 + energyMix * 0.11) * this._playFactor;
      const hasMorph = morphRem > 0.004;
      const morphBurst = hasMorph ? morphRem * morphRem * 11.0 : 0;
      const ptrStr = this._pointer.strength;
      const hasPointer = ptrStr > 0.01;
      const ptrGx = this._pointer.gx;
      const ptrGy = this._pointer.gy;
      const ptrVx = this._pointer.vx;
      const ptrVy = this._pointer.vy;
      const playFactor = this._playFactor;

      let lastCol = '';
      for (let k = 0; k < activeCount; k++) {
        const gx = pxArr[k];
        const gy = pyArr[k];
        const phs = phaseArr[k];

        let dx = 0;
        let dy = 0;
        let scale = 1;

        // 1) Melody micro-breathing while playing
        if (playFactor > 0.004) {
          const softWave = Math.sin(gx * 0.07 + gy * 0.05 - t * 1.65 + phs * 0.4);
          dx = Math.cos(t * 0.95 + phs + gy * 0.06) * sway;
          dy = Math.sin(t * 0.85 + phs + gx * 0.06) * sway;
          scale = 1 + (softWave * 0.032 + (energyMix - 0.45) * 0.055) * playFactor;
        }

        // 2) Track-change ~550ms scatter-and-reassemble burst
        if (hasMorph) {
          const ang = angArr[k] + morphRem * 1.5;
          dx += Math.cos(ang) * morphBurst;
          dy += Math.sin(ang) * morphBurst;
        }

        // 3) Velocity-vector Gaussian pointer brush (ZERO circle, ZERO color glow)
        if (hasPointer) {
          const hdx = gx - ptrGx;
          const hdy = gy - ptrGy;
          const hdist2 = hdx * hdx + hdy * hdy;
          if (hdist2 < 520) {
            const gauss = Math.exp(-hdist2 / 145) * ptrStr;
            dx += ptrVx * gauss * 0.65 + hdx * 0.055 * gauss;
            dy += ptrVy * gauss * 0.65 + hdy * 0.055 * gauss;
          }
        }

        const dw = Math.max(1, baseDotW * scale);
        const dh = Math.max(1, baseDotH * scale);
        const drawX = (gx + dx) * pitchX + (pitchX - dw) * 0.5;
        const drawY = (gy + dy) * pitchY + (pitchY - dh) * 0.5;

        const col = colArr[k];
        if (col !== lastCol) {
          ctx.fillStyle = col;
          lastCol = col;
        }
        ctx.fillRect(drawX, drawY, dw, dh);
      }
    }

    renderOnce(ts = nowMs()) {
      if (!this.canvas || !this.ctx || this.destroyed) return;
      if (!isElementVisible(this.canvas)) return;
      this.resize();
      const pw = this.canvas.width;
      const ph = this.canvas.height;
      if (pw <= 0 || ph <= 0) return;

      this.ctx.setTransform(1, 0, 0, 1, 0, 0);

      const morphRem = this.reducedMotion ? 0 : this._getMorphRemaining(ts);
      const isDynamic =
        !this.reducedMotion &&
        Boolean(this._img) &&
        (this._playFactor > 0.008 || morphRem > 0.004 || this._pointer.strength > 0.01);

      if (isDynamic) {
        this._paintDynamicDotMatrix(this.ctx, pw, ph, ts, morphRem);
        this._mainDrawnKey = '';
        return;
      }

      const key = this._makeStaticKey(this.width, this.height);
      if (key !== this._staticKey || !this._staticCanvas || this._staticCanvas.width !== pw || this._staticCanvas.height !== ph) {
        this._staticCanvas = createOffscreenCanvas(pw, ph);
        if (this._staticCanvas) {
          const sctx = this._staticCanvas.getContext('2d');
          if (sctx) this._paintStaticDotMatrix(sctx, pw, ph);
        }
        this._staticKey = key;
      }

      if (this._staticCanvas) {
        this.ctx.clearRect(0, 0, pw, ph);
        this.ctx.drawImage(this._staticCanvas, 0, 0);
      } else {
        this._paintStaticDotMatrix(this.ctx, pw, ph);
      }
      this._mainDrawnKey = key;
    }
  }

  // =========================================================================
  // 2. Pure Chalk-White `=` + Signal-Accent `◈` Progress Scrubber (Zero Cue)
  // =========================================================================
  const KEY_SEEK_SEC = 5;
  const FLASH_MS = 150;

  class WaveformScrubber {
    constructor(canvas, opts = {}) {
      this.canvas = canvas;
      this.ctx = canvas ? canvas.getContext('2d') : null;
      this.onSeek = typeof opts.onSeek === 'function' ? opts.onSeek : null;
      this.onScrubPreview = typeof opts.onScrubPreview === 'function' ? opts.onScrubPreview : null;
      this.accentColor = opts.accentColor || null;

      this.trackKey = 'idle';
      this.currentTime = 0;
      this.duration = 0;
      this.playing = false;
      this.speaking = false;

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

      this._listeners = [];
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

    setAccentColor(hexOrKey) {
      this.accentColor = hexOrKey || null;
      this.render();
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
      if (patch.accentColor !== undefined) this.accentColor = patch.accentColor || null;

      if (this.canvas) {
        const pct = this.duration > 0 ? Math.round((this.currentTime / this.duration) * 100) : 0;
        this.canvas.setAttribute('aria-valuenow', String(pct));
      }
      this.render();
    }

    redraw() {
      if (this.destroyed) return;
      this.resize();
      this.render(nowMs());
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

    _on(el, evt, fn) {
      el.addEventListener(evt, fn);
      this._listeners.push([el, evt, fn]);
    }

    destroy() {
      this.destroyed = true;
      for (const [el, evt, fn] of this._listeners) {
        el.removeEventListener(evt, fn);
      }
      this._listeners.length = 0;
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
      this._on(c, 'pointerdown', (e) => {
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

      this._on(c, 'pointermove', (e) => {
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

      this._on(c, 'pointerup', (e) => {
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

      this._on(c, 'pointercancel', (e) => {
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

      this._on(c, 'pointerleave', () => {
        if (!this.dragging) {
          this.hoverRatio = null;
          if (this.onScrubPreview && this.duration > 0) {
            this.onScrubPreview(this.currentTime, { dragging: false });
          }
          this.render();
        }
      });

      this._on(c, 'focus', () => {
        this.focused = true;
        this.render();
      });
      this._on(c, 'blur', () => {
        this.focused = false;
        this.render();
      });

      this._on(c, 'keydown', (e) => {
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
      const sig = resolveSignalAccent(this.accentColor);
      const fp = resolveActiveFontPreset();

      ctx.clearRect(0, 0, w, h);

      const prog = this.duration > 0 ? clamp(this.currentTime / this.duration, 0, 1) : 0;
      const step = 7.4;
      const count = Math.max(16, Math.floor((w - 6) / step));
      const headIdx = this.duration > 0 ? clamp(Math.round(prog * (count - 1)), 0, count - 1) : 0;
      const hoverTarget = this.hoverRatio;
      const previewLo = hoverTarget !== null ? Math.min(prog, hoverTarget) : -1;
      const previewHi = hoverTarget !== null ? Math.max(prog, hoverTarget) : -1;
      const flashing = ts < this.flashUntil;

      ctx.font = `400 ${fp.scrubSize}px ${fp.family}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      const midY = h * 0.5 + 0.5;
      for (let i = 0; i < count; i++) {
        const x = 4 + i * step + step * 0.5;
        if (i === headIdx) {
          ctx.save();
          ctx.fillStyle = sig.hex;
          ctx.shadowColor = rgba(sig.rgb, flashing ? 0.95 : 0.78);
          ctx.shadowBlur = flashing ? 12 : 8;
          ctx.fillText('◈', x, midY);
          ctx.restore();
        } else {
          const played = this.duration > 0 && i < headIdx;
          const ratio = i / Math.max(1, count - 1);
          const inPreview =
            hoverTarget !== null && !played && this.duration > 0 && ratio >= previewLo && ratio <= previewHi;
          ctx.fillStyle = played ? pal.chalk : inPreview ? pal.preview : pal.unplayed;
          ctx.fillText(played ? '=' : '-', x, midY);
        }
      }

      // Subtle monochrome/signal hover line + [MM:SS] preview bubble
      if (hoverTarget !== null) {
        const hx = Math.round(clamp(hoverTarget * w, 1, w - 2));
        ctx.fillStyle = this.dragging ? rgba(sig.rgb, 0.92) : 'rgba(243, 243, 243, 0.55)';
        ctx.fillRect(hx, 2, 1, Math.max(6, h - 4));

        if (this.duration > 0) {
          const previewText = fmtTimeBracket(hoverTarget * this.duration);
          ctx.font = `400 ${Math.max(9, fp.scrubSize - 2)}px ${fp.family}`;
          const tw = Math.ceil(ctx.measureText(previewText).width + 8);
          const bx = clamp(Math.round(hx - tw / 2), 1, w - tw - 1);
          const byTop = Math.max(1, Math.round((h - 12) / 2));
          ctx.fillStyle = pal.bubbleBg;
          roundRectPath(ctx, bx, byTop, tw, 12, 2);
          ctx.fill();
          ctx.strokeStyle = this.dragging ? rgba(sig.rgb, 0.72) : pal.bubbleBorder;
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
  // 3. Mechanical Scrolling ASCII FM Tuner Window (Fixed Center Signal Needle)
  // =========================================================================
  const SIGNAL_BARS = ' ▁▂▃▄▅▆▇█';
  const TUNER_FRAME_INTERVAL_MS = 33;
  const WHEEL_THROTTLE_MS = 110;
  const DEFAULT_TUNER_ERROR = '没调上 · 点此重试';

  class MechanicalFmTuner {
    constructor(canvas, opts = {}) {
      this.canvas = canvas || null;
      this.ctx = canvas ? canvas.getContext('2d') : null;

      this.onPreview = typeof opts.onPreview === 'function' ? opts.onPreview : null;
      this.onCommit = typeof opts.onCommit === 'function' ? opts.onCommit : null;
      this.onLockChange = typeof opts.onLockChange === 'function' ? opts.onLockChange : null;

      this.stations = normalizeStationsList(opts.stations);
      this.accentColor = opts.accentColor || null;
      this.borderMode = opts.borderMode === 'ascii' || opts.borderMode === 'dot' ? opts.borderMode : 'box';

      const initialIdx = this._findStationIndex(opts.activeStationId);
      this.activeIdx = initialIdx >= 0 ? initialIdx : 0;
      this._committedIdx = this.activeIdx;
      this.scrollPos = this.activeIdx;
      this.targetScroll = this.activeIdx;
      this.tunerStatic = 0;

      this.dragging = false;
      this._dragStartX = 0;
      this._dragStartScroll = 0;
      this._dragMoved = false;
      this._dragLastX = 0;
      this._dragLastTs = 0;
      this._dragVelocity = 0;
      this._lastWheelTs = -Infinity;

      this.busy = false;
      this.suspended = false;
      this.reducedMotion = detectReducedMotion();
      this.error = null;
      this.errorRect = null;
      this._lastLocked = true;

      this.width = 472;
      this.height = 68;
      this.dpr = 1;
      this.rafId = null;
      this._lastFrameTs = -1;
      this.destroyed = false;

      this._listeners = [];
      this._onFrame = this._onFrame.bind(this);
      this._onVisibility = () => {
        if (isDocHidden()) this._stopLoop();
        else this._syncLoop();
      };

      if (this.canvas) {
        this._bindEvents(opts.prevBtn || null, opts.nextBtn || null);
      }
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', this._onVisibility);
      }
      if (typeof ResizeObserver !== 'undefined' && this.canvas) {
        this._ro = new ResizeObserver(() => {
          this.resize();
          this.renderOnce(nowMs());
          this._syncLoop();
        });
        this._ro.observe(this.canvas);
      }

      this.resize();
      this._syncAria();
      this.renderOnce(nowMs());
      this._syncLoop();
    }

    _on(el, evt, fn, opts) {
      if (!el) return;
      el.addEventListener(evt, fn, opts);
      this._listeners.push([el, evt, fn, opts]);
    }

    _findStationIndex(idOrIdx) {
      if (typeof idOrIdx === 'number' && Number.isInteger(idOrIdx)) {
        if (idOrIdx >= 0 && idOrIdx < this.stations.length) return idOrIdx;
        return -1;
      }
      const target = String(idOrIdx || '').trim();
      if (!target) return -1;
      return this.stations.findIndex((s) => s.id === target);
    }

    _stationGapPx() {
      return clamp(Math.round(this.width * 0.23), 86, 114);
    }

    resize() {
      if (!this.canvas || !this.ctx) return false;
      const rect =
        typeof this.canvas.getBoundingClientRect === 'function'
          ? this.canvas.getBoundingClientRect()
          : { width: this.canvas.width, height: this.canvas.height };
      const w = Math.max(180, Math.round(rect.width || this.canvas.clientWidth || 472));
      const h = Math.max(56, Math.round(rect.height || this.canvas.clientHeight || 68));
      const dpr = getDpr();
      if (w !== this.width || h !== this.height || dpr !== this.dpr || this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
        this.width = w;
        this.height = h;
        this.dpr = dpr;
        this.canvas.width = Math.round(w * dpr);
        this.canvas.height = Math.round(h * dpr);
        this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        return true;
      }
      return false;
    }

    _syncAria() {
      if (!this.canvas) return;
      const st = this.stations[this.activeIdx];
      this.canvas.setAttribute('aria-valuemin', '0');
      this.canvas.setAttribute('aria-valuemax', String(Math.max(0, this.stations.length - 1)));
      this.canvas.setAttribute('aria-valuenow', String(this.activeIdx));
      if (st) {
        this.canvas.setAttribute('aria-valuetext', `${st.freq} MHz ${st.name}`);
      }
    }

    getActiveStation() {
      return this.stations[this.activeIdx] || null;
    }

    setStations(stations, activeId) {
      const prevId = this.getActiveStation()?.id;
      this.stations = normalizeStationsList(stations);
      const targetId = activeId !== undefined && activeId !== null ? activeId : prevId;
      let idx = this._findStationIndex(targetId);
      if (idx < 0) idx = 0;
      this.activeIdx = idx;
      this._committedIdx = idx;
      this.targetScroll = idx;
      if (Math.abs(this.scrollPos - idx) > this.stations.length) {
        this.scrollPos = idx;
      }
      this.tunerStatic = Math.max(this.tunerStatic, 0.45);
      this._syncAria();
      this.renderOnce(nowMs());
      this._syncLoop();
    }

    setActiveStation(id, opts = {}) {
      const idx = this._findStationIndex(id);
      if (idx < 0) return false;
      const silent = Boolean(opts.silent);
      const shouldCommit = Boolean(opts.commit);
      const changed = idx !== this._committedIdx;

      this.activeIdx = idx;
      this._committedIdx = idx;
      this.targetScroll = idx;
      if (silent || this.reducedMotion || typeof requestAnimationFrame !== 'function') {
        this.scrollPos = idx;
      } else if (changed) {
        this.tunerStatic = 1;
      }
      this.error = null;
      this._syncAria();

      const st = this.stations[idx];
      if (!silent && this.onPreview && st) {
        this.onPreview(st, { index: idx, locked: true, dragging: false });
      }
      if (shouldCommit && this.onCommit && st) {
        this.onCommit(st, { index: idx, reason: opts.reason || 'programmatic', changed });
      }

      this.renderOnce(nowMs());
      this._syncLoop();
      return true;
    }

    nudge(delta) {
      const step = Number(delta) || 0;
      if (!step || !this.stations.length) return null;
      const nextIdx = clamp(this.activeIdx + (step > 0 ? 1 : -1), 0, this.stations.length - 1);
      return this._selectAndCommit(nextIdx, 'nudge');
    }

    setBusy(bool) {
      this.busy = Boolean(bool);
      if (this.busy) this._syncLoop();
      else this.renderOnce(nowMs());
    }

    setError(msg, onRetry) {
      if (!msg) {
        this.error = null;
      } else {
        this.error = {
          message: typeof msg === 'string' ? msg : DEFAULT_TUNER_ERROR,
          onRetry: typeof onRetry === 'function' ? onRetry : null,
        };
      }
      if (this.canvas && !this.error) this.canvas.style.cursor = '';
      this.renderOnce(nowMs());
    }

    setAccentColor(hex) {
      this.accentColor = hex || null;
      this.renderOnce(nowMs());
    }

    setBorderMode(mode) {
      this.borderMode = mode === 'ascii' || mode === 'dot' ? mode : 'box';
      this.renderOnce(nowMs());
    }

    setSuspended(bool) {
      const next = Boolean(bool);
      if (next === this.suspended) return;
      this.suspended = next;
      if (this.suspended) {
        this._stopLoop();
      } else {
        this._syncLoop();
        this.renderOnce(nowMs());
      }
    }

    redraw() {
      if (this.destroyed) return;
      this.resize();
      this.renderOnce(nowMs());
    }

    _selectAndCommit(idx, reason) {
      const clamped = clamp(idx, 0, Math.max(0, this.stations.length - 1));
      const changed = clamped !== this._committedIdx;
      this.activeIdx = clamped;
      this._committedIdx = clamped;
      this.targetScroll = clamped;
      this.error = null;
      if (this.canvas) this.canvas.style.cursor = '';
      if (this.reducedMotion || typeof requestAnimationFrame !== 'function') {
        this.scrollPos = clamped;
      } else if (changed) {
        this.tunerStatic = 1;
      }
      this._syncAria();
      const st = this.stations[clamped];
      if (st && this.onPreview) {
        this.onPreview(st, { index: clamped, locked: !this.dragging, dragging: false });
      }
      if (st && this.onCommit) {
        this.onCommit(st, { index: clamped, reason, changed });
      }
      this._syncLoop();
      this.renderOnce(nowMs());
      return st || null;
    }

    _hitErrorPill(e) {
      if (!this.error || !this.errorRect || !this.canvas) return false;
      const rect = this.canvas.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const r = this.errorRect;
      return px >= r.x - 4 && px <= r.x + r.w + 4 && py >= r.y - 4 && py <= r.y + r.h + 4;
    }

    _retry() {
      const retry = this.error && this.error.onRetry;
      this.error = null;
      if (this.canvas) this.canvas.style.cursor = '';
      this.renderOnce(nowMs());
      if (retry) retry();
    }

    _bindEvents(prevBtn, nextBtn) {
      const c = this.canvas;

      this._on(c, 'pointerdown', (e) => {
        if (e.button !== 0) return;
        if (this._hitErrorPill(e)) {
          e.preventDefault();
          this._retry();
          return;
        }
        this.dragging = true;
        this._dragMoved = false;
        this._dragStartX = e.clientX;
        this._dragStartScroll = this.scrollPos;
        this._dragLastX = e.clientX;
        this._dragLastTs = nowMs();
        this._dragVelocity = 0;
        try {
          c.setPointerCapture(e.pointerId);
        } catch {}
        this._syncLoop();
      });

      this._on(c, 'pointermove', (e) => {
        if (this.error && !this.dragging) {
          c.style.cursor = this._hitErrorPill(e) ? 'pointer' : '';
        }
        if (!this.dragging) return;
        const dx = e.clientX - this._dragStartX;
        if (Math.abs(dx) > 4) this._dragMoved = true;

        const now = nowMs();
        const dt = Math.max(8, now - this._dragLastTs);
        const gap = this._stationGapPx();
        this._dragVelocity = -(e.clientX - this._dragLastX) / gap / (dt / 1000);
        this._dragLastX = e.clientX;
        this._dragLastTs = now;

        const maxIdx = Math.max(0, this.stations.length - 1);
        const nextPos = clamp(this._dragStartScroll - dx / gap, -0.25, maxIdx + 0.25);
        this.scrollPos = nextPos;
        this.targetScroll = nextPos;

        const nearest = clamp(Math.round(nextPos), 0, maxIdx);
        if (nearest !== this.activeIdx) {
          this.activeIdx = nearest;
          this.tunerStatic = Math.min(1, this.tunerStatic + 0.65);
          this._syncAria();
          const st = this.stations[nearest];
          if (st && this.onPreview) {
            this.onPreview(st, { index: nearest, locked: false, dragging: true });
          }
        }
        this.renderOnce(now);
      });

      const finishDrag = (e) => {
        if (!this.dragging) return;
        this.dragging = false;
        try {
          c.releasePointerCapture(e.pointerId);
        } catch {}
        const maxIdx = Math.max(0, this.stations.length - 1);
        if (!this._dragMoved) {
          // Clicking a visible station left or right of center snaps smoothly to it
          const rect = c.getBoundingClientRect();
          const gap = this._stationGapPx();
          const clickWorld = this.scrollPos + (e.clientX - rect.left - rect.width / 2) / gap;
          const targetIdx = clamp(Math.round(clickWorld), 0, maxIdx);
          this._selectAndCommit(targetIdx, 'click');
          return;
        }
        // Subtle inertial projection on flick
        const inertiaShift = clamp(this._dragVelocity * 0.08, -0.45, 0.45);
        const snapped = clamp(Math.round(this.scrollPos + inertiaShift), 0, maxIdx);
        this._selectAndCommit(snapped, 'drag');
      };

      const cancelDrag = (e) => {
        if (!this.dragging) return;
        this.dragging = false;
        this._dragMoved = false;
        this._dragVelocity = 0;
        try {
          c.releasePointerCapture(e.pointerId);
        } catch {}
        const maxIdx = Math.max(0, this.stations.length - 1);
        const committedIdx = clamp(this._committedIdx, 0, maxIdx);
        this.activeIdx = committedIdx;
        this.targetScroll = committedIdx;
        if (this.reducedMotion || typeof requestAnimationFrame !== 'function') {
          this.scrollPos = committedIdx;
        }
        this._syncAria();
        const st = this.stations[committedIdx];
        if (st && this.onPreview) {
          this.onPreview(st, { index: committedIdx, locked: true, dragging: false });
        }
        this._syncLoop();
        this.renderOnce(nowMs());
      };

      this._on(c, 'pointerup', finishDrag);
      this._on(c, 'pointercancel', cancelDrag);

      this._on(
        c,
        'wheel',
        (e) => {
          e.preventDefault();
          const ts = nowMs();
          if (ts - this._lastWheelTs < WHEEL_THROTTLE_MS) return;
          this._lastWheelTs = ts;
          const dir = (e.deltaY || e.deltaX) > 0 ? 1 : -1;
          const target = clamp(this.activeIdx + dir, 0, Math.max(0, this.stations.length - 1));
          this._selectAndCommit(target, 'wheel');
        },
        { passive: false }
      );

      this._on(c, 'keydown', (e) => {
        const maxIdx = Math.max(0, this.stations.length - 1);
        let target = null;
        if (e.key === 'ArrowLeft') target = clamp(this.activeIdx - 1, 0, maxIdx);
        else if (e.key === 'ArrowRight') target = clamp(this.activeIdx + 1, 0, maxIdx);
        else if (e.key === 'Home') target = 0;
        else if (e.key === 'End') target = maxIdx;
        if (target === null) return;
        e.preventDefault();
        e.stopPropagation();
        this._selectAndCommit(target, 'keyboard');
      });

      if (prevBtn) {
        this._on(prevBtn, 'click', () => this.nudge(-1));
      }
      if (nextBtn) {
        this._on(nextBtn, 'click', () => this.nudge(1));
      }
    }

    _shouldRun() {
      if (this.destroyed || this.suspended || isDocHidden()) return false;
      if (!this.canvas || !this.ctx || !isElementVisible(this.canvas)) return false;
      const gliding = Math.abs(this.targetScroll - this.scrollPos) > 0.002;
      const hasStatic = !this.reducedMotion && this.tunerStatic > 0.01;
      return this.dragging || gliding || this.busy || hasStatic;
    }

    _syncLoop() {
      if (!this._shouldRun()) {
        this._stopLoop();
        return;
      }
      if (!this.rafId && typeof requestAnimationFrame === 'function') {
        this._lastFrameTs = -1;
        this.rafId = requestAnimationFrame(this._onFrame);
      }
    }

    _stopLoop() {
      if (this.rafId) {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
    }

    _onFrame(ts) {
      this.rafId = null;
      if (!this._shouldRun()) return;
      const now = Number.isFinite(ts) ? ts : nowMs();
      const elapsed = this._lastFrameTs >= 0 ? now - this._lastFrameTs : TUNER_FRAME_INTERVAL_MS;
      if (elapsed >= TUNER_FRAME_INTERVAL_MS - 2) {
        const dt = clamp(elapsed / 1000, 0.008, 0.08);
        this._lastFrameTs = now;
        if (!this.dragging) {
          const diff = this.targetScroll - this.scrollPos;
          const glide = 1 - Math.exp(-dt * 12);
          this.scrollPos += diff * glide;
          if (Math.abs(this.targetScroll - this.scrollPos) < 0.002) {
            this.scrollPos = this.targetScroll;
          }
        }
        if (this.tunerStatic > 0.01) {
          this.tunerStatic *= Math.pow(0.86, dt * 60);
          if (this.tunerStatic < 0.01) this.tunerStatic = 0;
        }
        this.renderOnce(now);
      }
      if (this._shouldRun() && typeof requestAnimationFrame === 'function') {
        this.rafId = requestAnimationFrame(this._onFrame);
      }
    }

    renderOnce(ts = nowMs()) {
      const ctx = this.ctx;
      if (!ctx) return;
      const w = this.width;
      const h = this.height;
      ctx.clearRect(0, 0, w, h);

      const stations = this.stations;
      if (!stations.length) return;
      const maxIdx = stations.length - 1;
      const gap = this._stationGapPx();
      const cx = w / 2;

      const nearestIdx = clamp(Math.round(this.scrollPos), 0, maxIdx);
      const lockDist = Math.abs(this.scrollPos - nearestIdx);
      const isLocked = !this.dragging && !this.busy && lockDist < 0.08;
      if (isLocked !== this._lastLocked) {
        this._lastLocked = isLocked;
        if (this.onLockChange) {
          this.onLockChange(isLocked, stations[nearestIdx] || null);
        }
      }

      const sig = resolveSignalAccent(this.accentColor);
      const fp = resolveActiveFontPreset();
      const bMode = this.borderMode;
      const railChar = bMode === 'box' ? '─' : bMode === 'ascii' ? '-' : '·';
      const minorChar = bMode === 'box' ? '┴' : bMode === 'ascii' ? '+' : ':';
      const majorChar = bMode === 'box' ? '┼' : '+';
      const t = ts * 0.001;

      const edgeFade = (px) => {
        const margin = Math.min(64, w * 0.16);
        if (px < margin) return Math.max(0, px / margin);
        if (px > w - margin) return Math.max(0, (w - px) / margin);
        return 1;
      };

      const specY = Math.round(h * 0.19); // ~13 on 68px
      const rulerY = Math.round(h * 0.485); // ~33 on 68px
      const labelY = Math.round(h * 0.78); // ~53 on 68px

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      // 1) Live ASCII Gaussian Signal-Peak Waveform
      const specStep = 9;
      ctx.font = `400 ${fp.tunerSpec}px ${fp.family}`;
      for (let px = 6; px <= w - 6; px += specStep) {
        const fade = edgeFade(px);
        if (fade <= 0.04) continue;
        const worldPos = this.scrollPos + (px - cx) / gap;
        let peak = 0;
        for (let i = 0; i < stations.length; i++) {
          const d = worldPos - i;
          if (Math.abs(d) > 1.2) continue;
          const g = stations[i].strength * Math.exp(-d * d * 11.5);
          if (g > peak) peak = g;
        }
        const breath = this.reducedMotion ? 0 : Math.sin(t * 2.4 + px * 0.12) * 0.08;
        const busyNoise = this.busy ? 0.25 : 0;
        const staticNoise =
          (lockDist * 0.55 + this.tunerStatic * 0.35 + busyNoise) *
          (Math.sin(px * 0.7 + t * 22) * 0.5 + 0.5);
        const amp = clamp(peak * (0.88 + breath) + staticNoise * 0.35, 0.06, 1);
        const barIdx = Math.min(SIGNAL_BARS.length - 1, Math.floor(amp * SIGNAL_BARS.length));
        const ch = SIGNAL_BARS[barIdx];
        if (ch === ' ') continue;

        const nearCenter = Math.abs(px - cx) < 16;
        if (nearCenter && peak > 0.45) {
          ctx.fillStyle = rgba(sig.rgb, (0.45 + peak * 0.52) * fade);
        } else {
          ctx.fillStyle = `rgba(218, 222, 226, ${((0.12 + peak * 0.36) * fade).toFixed(3)})`;
        }
        ctx.fillText(ch, px, specY);
      }

      // 2) Inertial Precision ASCII Tick Ruler (12 sub-ticks per station)
      const firstSub = Math.floor((this.scrollPos - (cx + 20) / gap) * 12);
      const lastSub = Math.ceil((this.scrollPos + (cx + 20) / gap) * 12);
      ctx.font = `400 ${fp.tunerRuler}px ${fp.family}`;

      for (let k = firstSub; k <= lastSub; k++) {
        const worldPos = k / 12;
        const px = cx + (worldPos - this.scrollPos) * gap;
        const fade = edgeFade(px);
        if (fade <= 0.04) continue;
        if (Math.abs(px - cx) < 4.5) continue;

        const isStationTick = k % 12 === 0 && worldPos >= -0.01 && worldPos <= maxIdx + 0.01;
        const isMidTick = !isStationTick && k % 3 === 0;
        const glyph = isStationTick ? majorChar : isMidTick ? minorChar : railChar;
        const nearCenterBoost = Math.max(0, 1 - Math.abs(px - cx) / 56);
        const alpha = (isStationTick ? 0.56 : isMidTick ? 0.32 : 0.22) + nearCenterBoost * 0.32;
        ctx.fillStyle = `rgba(243, 243, 243, ${(Math.min(0.9, alpha) * fade).toFixed(3)})`;
        ctx.fillText(glyph, px, rulerY);
      }

      // 3) Scrolling Frequency Numerals & 2-Char Distilled Station Names
      for (let i = 0; i < stations.length; i++) {
        const st = stations[i];
        const px = cx + (i - this.scrollPos) * gap;
        const fade = edgeFade(px);
        if (fade <= 0.05) continue;

        const dCenter = Math.abs(i - this.scrollPos);
        const focused = dCenter < 0.36;

        ctx.font = focused
          ? `500 ${fp.tunerLabel}px ${fp.family}`
          : `400 ${fp.tunerLabelSm}px ${fp.family}`;

        if (focused) {
          ctx.fillStyle = `rgba(243, 243, 243, ${(0.98 * fade).toFixed(3)})`;
          ctx.fillText(`[ ${st.name} ]`, px, labelY);
        } else {
          ctx.fillStyle = `rgba(148, 148, 148, ${(0.62 * fade).toFixed(3)})`;
          ctx.fillText(`${st.freq} ${st.name}`, px, labelY);
        }
      }

      // 4) Fixed Center Signal-Colored Needle (▾ ◈ ▴)
      ctx.save();
      ctx.fillStyle = sig.hex;
      ctx.shadowColor = rgba(sig.rgb, 0.85);
      ctx.shadowBlur = 10;
      ctx.font = `400 10px ${fp.family}`;
      ctx.fillText('▾', cx, rulerY - 10);
      ctx.font = `400 12px ${fp.family}`;
      ctx.fillText('◈', cx, rulerY);
      ctx.font = `400 9px ${fp.family}`;
      ctx.fillText('▴', cx, rulerY + 9);
      ctx.restore();

      // 5) Optional Error Retry Pill
      this._drawErrorPill(ctx, w, h, sig, fp);
      ctx.textAlign = 'start';
    }

    _drawErrorPill(ctx, w, h, sig, fp) {
      if (!this.error) {
        this.errorRect = null;
        return;
      }
      const text = this.error.message || DEFAULT_TUNER_ERROR;
      ctx.font = `400 ${fp.tunerLabelSm}px ${fp.family}`;
      const pw = Math.min(w - 12, Math.ceil(ctx.measureText(text).width + 18));
      const ph = 20;
      const px = Math.round((w - pw) / 2) + 0.5;
      const py = Math.round(h - ph - 3) + 0.5;
      this.errorRect = { x: px, y: py, w: pw, h: ph };

      ctx.fillStyle = DARK_PALETTE.pillBg;
      roundRectPath(ctx, px, py, pw, ph, 2);
      ctx.fill();
      ctx.strokeStyle = rgba(sig.rgb, 0.85);
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = DARK_PALETTE.chalk;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'center';
      ctx.fillText(text, w / 2, py + ph / 2 + 0.5);
    }

    destroy() {
      this.destroyed = true;
      this._stopLoop();
      for (const [el, evt, fn, opts] of this._listeners) {
        el.removeEventListener(evt, fn, opts);
      }
      this._listeners.length = 0;
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', this._onVisibility);
      }
      if (this._ro) {
        this._ro.disconnect();
        this._ro = null;
      }
    }
  }

  const exportsObj = {
    DEFAULT_STATIONS,
    SIGNAL_PRESETS,
    DotMatrixCoverEngine,
    WaveformScrubber,
    MechanicalFmTuner,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exportsObj;
  }
  if (globalScope) {
    globalScope.ChrisHardware = exportsObj;
  }
})(typeof window !== 'undefined' ? window : globalThis);
