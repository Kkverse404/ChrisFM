/**
 * ChrisFM Full-Chassis Translucent Screen-Blended ASCII Weather Overlay Engine
 *
 * Atmospheric render modes:
 * - 'fog' (default — 流雾地带): dual-direction slow drifting ASCII mist ribbons
 * - 'rain' (景深细雨): depth-layered `/` `│` `·` rain with fleeting `· ·` / `v` hairline seam splashes
 * - 'snow' (双层飘雪): dual-layer `*` `+` `·` `.` flakes with gentle sine sway
 * - 'sleet' (雨夹雪): mixed rain & snow layers with seam splashes on rain drops
 * - 'off': disabled (clears canvas, 0 rAF)
 *
 * Auto-mapping:
 * - rain / drizzle / storm -> 'rain'
 * - snow -> 'snow'
 * - sleet -> 'sleet'
 * - cloudy / fog / clear_night / clear_day / wind -> 'fog'
 * - off / none -> 'off'
 *
 * Performance & legibility guards:
 * - Capped at 30fps (33ms interval); 0 rAF when off, paused, hidden, or 0x0.
 * - Explicit user Weather FX setting always animates smoothly (even on Windows systems with OS animation effects off).
 * - Soft `destination-out` alpha attenuation (~0.55) over dense reading surfaces (`softMaskRects`)
 *   plus legacy `maskRect` support so text stays razor-legible while ambient weather glides freely.
 */
(function (globalScope) {
  const VALID_KINDS = new Set([
    'rain',
    'storm',
    'snow',
    'sleet',
    'clear_day',
    'clear_night',
    'cloudy',
    'fog',
    'wind',
    'off',
  ]);

  const FOG_RIBBONS = [
    '· · ~ ~ · ·',
    '~ ~   - -   ~ ~',
    '·  ·  ~  ·  ·',
    '- - · · - -',
    '· ~ ~ ~ ·',
  ];

  // Pure Dark Obsidian Chalk ink (#f3f3f3) & Maple Mono CN stack
  const CHALK_RGB = '243, 243, 243';
  const MONO_FONT = '"Maple Mono CN", "Geist Mono", "JetBrainsMonoNL NF", Consolas, monospace';

  // 30fps cap (33ms interval)
  const FRAME_INTERVAL_MS = 33;
  const SPLASH_TTL_MS = 240;
  const MAX_SPLASHES = 18;
  // Ultra-light feathered veil (~0.32 max) strictly on dense prose so ambient weather stays uniform across all 5 console bands
  const SOFT_MASK_RINGS = [
    { expand: 4, radius: 6, alpha: 0.14 },
    { expand: 0, radius: 3, alpha: 0.2 },
  ];

  function roundRectPath(ctx, x, y, w, h, r) {
    ctx.beginPath();
    if (r > 0 && typeof ctx.roundRect === 'function') {
      ctx.roundRect(x, y, w, h, r);
    } else {
      ctx.rect(x, y, w, h);
    }
  }

  function rand(min, max) {
    return min + Math.random() * (max - min);
  }

  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
  }

  function nowMs() {
    return typeof performance !== 'undefined' ? performance.now() : Date.now();
  }

  function isDocHidden() {
    return typeof document !== 'undefined' && Boolean(document.hidden);
  }

  function sanitizeRect(rect) {
    if (!rect || typeof rect !== 'object') return null;
    const x = Number.isFinite(Number(rect.x)) ? Number(rect.x) : Number(rect.left);
    const y = Number.isFinite(Number(rect.y)) ? Number(rect.y) : Number(rect.top);
    const width = Number(rect.width);
    const height = Number(rect.height);
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width <= 0 ||
      height <= 0
    ) {
      return null;
    }
    return { x, y, width, height };
  }

  const FORECAST_CUT_RE =
    /(?:转|随后|之后|稍后|预计|可能|明天|明晚|后天|午夜|后半夜|\b(?:turning|becoming|expected|later|tonight|tomorrow|chance\s+of|with\s+(?:a\s+)?chance)\b)/i;

  function classifyWeatherFragment(fragment) {
    const raw = String(fragment || '').trim();
    if (!raw) return null;
    const lower = raw.toLowerCase();
    if (lower === 'none' || lower === 'off') return 'off';
    if (VALID_KINDS.has(lower)) return lower;
    if (lower === 'auto') return 'cloudy';

    // Explicit overcast / cloudy aliases must never fall into rain.
    if (
      lower === 'overcast' ||
      lower === 'cloud' ||
      lower === 'clouds' ||
      lower === 'partly_cloudy' ||
      lower === 'partly_cloudy_day' ||
      lower === 'partly_cloudy_night' ||
      lower === 'mostly_cloudy' ||
      raw === '阴' ||
      raw === '阴天' ||
      raw === '多云'
    ) {
      return 'cloudy';
    }

    if (lower.includes('sleet') || raw.includes('雨夹雪')) {
      return 'sleet';
    }

    if (
      lower.includes('storm_rain') ||
      lower.includes('thunder') ||
      lower.includes('typhoon') ||
      lower.includes('storm') ||
      raw.includes('暴雨') ||
      raw.includes('雷阵雨') ||
      raw.includes('雷雨') ||
      raw.includes('雷暴')
    ) {
      return 'storm';
    }

    if (
      lower.includes('snow') ||
      lower.includes('blizzard') ||
      (raw.includes('雪') && !raw.includes('无雪'))
    ) {
      return 'snow';
    }

    const negatedRain =
      raw.includes('无雨') ||
      raw.includes('不下雨') ||
      raw.includes('雨停') ||
      raw.includes('雨止') ||
      lower.includes('no rain');
    if (
      !negatedRain &&
      (lower.includes('rain') ||
        lower.includes('drizzle') ||
        lower.includes('shower') ||
        raw.includes('雨'))
    ) {
      return 'rain';
    }

    if (
      lower.includes('fog') ||
      lower.includes('mist') ||
      lower.includes('haze') ||
      lower.includes('smog') ||
      lower.includes('dust') ||
      lower.includes('sand') ||
      raw.includes('雾') ||
      raw.includes('霾') ||
      raw.includes('沙尘') ||
      raw.includes('扬沙') ||
      raw.includes('浮尘')
    ) {
      return 'fog';
    }

    if (
      lower.includes('wind') ||
      lower.includes('gale') ||
      lower.includes('breeze') ||
      raw.includes('风')
    ) {
      return 'wind';
    }

    if (
      lower.includes('clear_night') ||
      lower.includes('clear night') ||
      raw.includes('晴夜') ||
      raw.includes('夜晴') ||
      raw.includes('星空')
    ) {
      return 'clear_night';
    }

    if (
      lower.includes('partly_cloudy') ||
      lower.includes('cloud') ||
      lower.includes('overcast') ||
      raw.includes('阴') ||
      raw.includes('多云')
    ) {
      return 'cloudy';
    }

    if (
      lower.includes('clear') ||
      lower.includes('sunny') ||
      lower === 'sun' ||
      raw.includes('晴')
    ) {
      return 'clear_day';
    }

    return null;
  }

  function resolveRenderMode(fxKind) {
    const k = String(fxKind || '').toLowerCase();
    if (k === 'off' || k === 'none') return 'off';
    if (k === 'rain' || k === 'drizzle' || k === 'storm') return 'rain';
    if (k === 'snow') return 'snow';
    if (k === 'sleet') return 'sleet';
    // cloudy / fog / clear_night / clear_day / wind -> calm 流雾地带
    return 'fog';
  }

  class WeatherFxEngine {
    /**
     * Map any fxKind, Caiyun skycon, English condition, or Chinese weather label
     * into one of VALID_KINDS. Inspects the leading/current condition BEFORE
     * forecast clauses so strings like "阴，明天午夜0点钟后转小雨" stay `'cloudy'`.
     */
    static normalizeKind(kindOrText) {
      const raw = String(kindOrText || '').trim();
      if (!raw) return 'cloudy';
      const lower = raw.toLowerCase();
      if (lower === 'none' || lower === 'off') return 'off';
      if (VALID_KINDS.has(lower)) return lower;
      if (lower === 'auto') return 'cloudy';

      const clauses = raw
        .split(/[，,。；;·\r\n]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      for (const clause of clauses) {
        const cutIdx = clause.search(FORECAST_CUT_RE);
        if (cutIdx === 0) {
          continue;
        }
        const currentPart = cutIdx > 0 ? clause.slice(0, cutIdx).trim() : clause;
        const kind = classifyWeatherFragment(currentPart);
        if (kind) return kind;
      }

      return 'cloudy';
    }

    constructor(canvas) {
      this.canvas = canvas || null;
      this.ctx = canvas ? canvas.getContext('2d') : null;
      this.fxKind = 'fog';
      this.renderMode = 'fog';
      this.intensity = 2; // 1 轻柔 | 2 适中 | 3 浓密
      this.theme = 'dark';
      this.enabled = true;
      this.paused = false;
      this.lightningEnabled = false;
      this.seamYs = [];
      this.softMaskRects = [];
      this.maskRect = null; // legacy single mask rect support

      this._motionMq = null;
      this.reducedMotion = false;

      this.width = 0;
      this.height = 0;
      this.dpr = 1;

      this.particles = [];
      this.seamSplashes = [];

      this.rafId = null;
      this.lastDrawTs = 0;
      this.destroyed = false;

      this._onFrame = this._onFrame.bind(this);
      this._onVisibilityChange = this._onVisibilityChange.bind(this);
      this._onResize = this._onResize.bind(this);
      this._onMotionChange = (e) => {
        if (this.destroyed) return;
        this.setReducedMotion(Boolean(e && e.matches));
      };

      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', this._onVisibilityChange);
      }
      if (typeof window !== 'undefined') {
        window.addEventListener('resize', this._onResize);
      }
      if (this._motionMq) {
        if (typeof this._motionMq.addEventListener === 'function') {
          this._motionMq.addEventListener('change', this._onMotionChange);
        } else if (typeof this._motionMq.addListener === 'function') {
          this._motionMq.addListener(this._onMotionChange);
        }
      }
      if (typeof ResizeObserver !== 'undefined' && this.canvas) {
        this._ro = new ResizeObserver(() => this._onResize());
        this._ro.observe(this.canvas);
        if (this.canvas.parentElement) {
          this._ro.observe(this.canvas.parentElement);
        }
      }

      this.resize();
      if (this.width > 0 && this.height > 0 && this.renderMode !== 'off') {
        this._rebuildScene();
      }
      this._syncLoop();
    }

    setWeather(fxKind) {
      const nextKind = WeatherFxEngine.normalizeKind(fxKind);
      const nextMode = resolveRenderMode(nextKind);
      const modeChanged = nextMode !== this.renderMode || (nextKind === 'storm') !== (this.fxKind === 'storm');
      this.fxKind = nextKind;
      this.renderMode = nextMode;

      if (this.renderMode === 'off') {
        this.particles = [];
        this.seamSplashes = [];
        this._stopLoop();
        this._clear();
        return;
      }

      if ((modeChanged || !this.particles.length) && this.width > 0 && this.height > 0) {
        this._rebuildScene();
      }
      this._syncLoop();
    }

    /** Alias of setWeather for callers using setKind(kind). */
    setKind(fxKind) {
      this.setWeather(fxKind);
    }

    /** Set atmospheric density: 1 (轻柔), 2 (适中, default), or 3 (浓密). */
    setIntensity(level) {
      const n = Math.round(Number(level));
      const clamped = n === 1 || n === 3 ? n : 2;
      if (clamped === this.intensity) return;
      this.intensity = clamped;
      if (this.width > 0 && this.height > 0 && this.renderMode !== 'off') {
        this._rebuildScene();
      }
      this._renderStaticIfNeeded();
    }

    /** Set horizontal section divider Y coordinates (canvas CSS px) for rain/sleet seam splashes. */
    setSeamYs(ysArray) {
      if (!Array.isArray(ysArray)) {
        this.seamYs = [];
        return;
      }
      this.seamYs = ysArray
        .map((y) => Math.round(Number(y)))
        .filter((y) => Number.isFinite(y) && y > 16)
        .sort((a, b) => a - b);
    }

    /**
     * Softly attenuate overlay alpha (~0.58 destination-out) over readability rects
     * (such as #heroLyricsList and #liveStripTicker) in canvas CSS pixels.
     */
    setSoftMaskRects(rectsArray) {
      if (!Array.isArray(rectsArray)) {
        this.softMaskRects = [];
      } else {
        this.softMaskRects = rectsArray.map(sanitizeRect).filter(Boolean);
      }
      this._renderStaticIfNeeded();
    }

    /** Legacy single-rect soft mask compatibility. */
    setMaskRect(rect) {
      this.maskRect = sanitizeRect(rect);
      this._renderStaticIfNeeded();
    }

    setTheme() {
      // Pure Dark Obsidian: Chalk ink only.
      this.theme = 'dark';
      this._renderStaticIfNeeded();
    }

    setEnabled(bool) {
      this.enabled = Boolean(bool);
      if (!this.enabled) {
        this._stopLoop();
        this._clear();
      } else {
        this.resize();
        if (!this.particles.length && this.width > 0 && this.height > 0 && this.renderMode !== 'off') {
          this._rebuildScene();
        }
        this._syncLoop();
      }
    }

    setPaused(bool) {
      const next = Boolean(bool);
      if (next === this.paused) return;
      this.paused = next;
      if (this.paused) {
        this._stopLoop();
      } else {
        this.resize();
        if (!this.particles.length && this.width > 0 && this.height > 0 && this.renderMode !== 'off') {
          this._rebuildScene();
        }
        this._syncLoop();
      }
    }

    setReducedMotion(bool) {
      const next = Boolean(bool);
      if (next === this.reducedMotion) return;
      this.reducedMotion = next;
      this._syncLoop();
    }

    setLightning(bool) {
      this.lightningEnabled = Boolean(bool);
    }

    _measureSize() {
      if (!this.canvas) return { w: 0, h: 0 };
      if (typeof this.canvas.getBoundingClientRect === 'function') {
        const rect = this.canvas.getBoundingClientRect();
        const w = Math.round(rect.width || 0);
        const h = Math.round(rect.height || 0);
        if (w <= 0 || h <= 0) {
          return { w: 0, h: 0 };
        }
        return { w, h };
      }
      return {
        w: Math.max(0, Math.round(this.canvas.clientWidth || this.canvas.width || 0)),
        h: Math.max(0, Math.round(this.canvas.clientHeight || this.canvas.height || 0)),
      };
    }

    resize() {
      if (!this.canvas || !this.ctx) return;
      const { w, h } = this._measureSize();
      if (w <= 0 || h <= 0) {
        this.width = 0;
        this.height = 0;
        this._stopLoop();
        return;
      }

      const dpr = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
      if (w === this.width && h === this.height && dpr === this.dpr) return;

      this.width = w;
      this.height = h;
      this.dpr = dpr;
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (this.renderMode !== 'off') {
        this._rebuildScene();
        if (this._canDraw()) {
          this._drawFrame(0, nowMs());
        }
      }
    }

    destroy() {
      this.destroyed = true;
      this._stopLoop();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', this._onVisibilityChange);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('resize', this._onResize);
      }
      if (this._motionMq) {
        if (typeof this._motionMq.removeEventListener === 'function') {
          this._motionMq.removeEventListener('change', this._onMotionChange);
        } else if (typeof this._motionMq.removeListener === 'function') {
          this._motionMq.removeListener(this._onMotionChange);
        }
      }
      if (this._ro) {
        this._ro.disconnect();
        this._ro = null;
      }
    }

    _onResize() {
      if (this.destroyed) return;
      this.resize();
      this._syncLoop();
    }

    _onVisibilityChange() {
      if (this.destroyed) return;
      if (isDocHidden()) {
        this._stopLoop();
      } else {
        this._syncLoop();
      }
    }

    _canDraw() {
      if (this.destroyed || !this.enabled || this.paused || !this.ctx) return false;
      if (this.renderMode === 'off') return false;
      if (this.width <= 0 || this.height <= 0) return false;
      return true;
    }

    _shouldAnimate() {
      if (!this._canDraw()) return false;
      if (isDocHidden()) return false;
      return true;
    }

    _renderStaticIfNeeded() {
      if (!this.rafId && this._canDraw()) {
        if (!this.particles.length) this._rebuildScene();
        this._drawFrame(0, nowMs());
      }
    }

    _syncLoop() {
      if (!this._shouldAnimate()) {
        this._stopLoop();
        if (!this.enabled || this.renderMode === 'off') {
          this._clear();
        }
        return;
      }
      if (!this.particles.length) this._rebuildScene();
      if (!this.rafId) {
        const now = nowMs();
        this._drawFrame(0, now);
        this.lastDrawTs = now;
        this.rafId = requestAnimationFrame(this._onFrame);
      }
    }

    _stopLoop() {
      if (this.rafId) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
    }

    _clear() {
      if (!this.ctx || this.width <= 0 || this.height <= 0) return;
      this.ctx.clearRect(0, 0, this.width, this.height);
    }

    _intensityCountMult() {
      return this.intensity === 1 ? 0.65 : this.intensity === 3 ? 1.45 : 1.0;
    }

    _intensityAlphaScale() {
      return this.intensity === 1 ? 0.65 : this.intensity === 3 ? 1.35 : 1.0;
    }

    _rebuildScene() {
      this.particles = [];
      this.seamSplashes = [];
      if (this.renderMode === 'off') return;

      const w = Math.max(240, this.width || 540);
      const h = Math.max(240, this.height || 690);
      const areaScale = clamp((w * h) / (540 * 690), 0.55, 1.35);
      const mult = this._intensityCountMult() * areaScale;
      const isStorm = this.fxKind === 'storm';

      let baseCount = 28;
      if (this.renderMode === 'snow') baseCount = 58;
      else if (this.renderMode === 'rain') baseCount = isStorm ? 76 : 64;
      else if (this.renderMode === 'sleet') baseCount = 66;

      const count = Math.max(8, Math.round(baseCount * mult));
      const fpsBase = 30;

      for (let i = 0; i < count; i++) {
        const depth = Math.random(); // 0 = far, 1 = foreground
        if (this.renderMode === 'rain') {
          const stormBoost = isStorm ? 1.2 : 1.0;
          this.particles.push({
            x: Math.random() * w,
            y: Math.random() * h,
            depth,
            isSnow: false,
            isRainStreak: true,
            vx: -(0.9 + depth * 1.4) * fpsBase * stormBoost,
            vy: (4.5 + depth * 6.5) * fpsBase * stormBoost,
            ch: depth > 0.62 ? '/' : depth > 0.3 ? '│' : '·',
            a: 0.11 + depth * 0.15,
            sz: depth > 0.65 ? 12 : depth > 0.3 ? 10 : 8.5,
          });
        } else if (this.renderMode === 'snow') {
          this.particles.push({
            x: Math.random() * w,
            y: Math.random() * h,
            depth,
            isSnow: true,
            vx: (Math.random() - 0.5) * 0.4 * fpsBase,
            vy: (0.6 + depth * 1.45) * fpsBase,
            phase: Math.random() * Math.PI * 2,
            ch: depth > 0.72 ? '*' : depth > 0.42 ? '+' : depth > 0.2 ? '·' : '.',
            a: 0.16 + depth * 0.24,
            sz: depth > 0.72 ? 12.5 : depth > 0.4 ? 10 : 8.5,
          });
        } else if (this.renderMode === 'sleet') {
          const isSnow = Math.random() > 0.5;
          this.particles.push({
            x: Math.random() * w,
            y: Math.random() * h,
            depth,
            isSnow,
            isRainStreak: !isSnow,
            vx: (isSnow ? -0.35 : -(1.1 + depth * 1.2)) * fpsBase,
            vy: (isSnow ? 0.9 + depth * 1.1 : 4.8 + depth * 5.8) * fpsBase,
            phase: Math.random() * Math.PI * 2,
            ch: isSnow ? (depth > 0.55 ? '*' : '·') : depth > 0.5 ? '/' : '│',
            a: isSnow ? 0.16 + depth * 0.22 : 0.11 + depth * 0.14,
            sz: depth > 0.6 ? 11.5 : 9.5,
          });
        } else {
          // 'fog' — 流雾地带: cohesive subtle dual-direction gliding ASCII mist strands (uniform RGB ~32-42 across all bands)
          const dir = i % 2 === 0 ? 1 : -1;
          this.particles.push({
            x: Math.random() * w,
            y: 26 + ((i + 0.5) / count) * Math.max(40, h - 52) + rand(-10, 10),
            baseY: 0,
            depth,
            isSnow: false,
            isFog: true,
            phase: Math.random() * Math.PI * 2,
            vx: dir * (22 + depth * 34),
            vy: 0,
            ch: FOG_RIBBONS[i % FOG_RIBBONS.length],
            a: 0.085 + depth * 0.055,
            sz: 9.5 + Math.round(depth * 1.5),
          });
          this.particles[this.particles.length - 1].baseY = this.particles[this.particles.length - 1].y;
        }
      }
    }

    _onFrame(ts) {
      this.rafId = null;
      if (!this._shouldAnimate()) return;

      const elapsedMs = ts - this.lastDrawTs;
      if (elapsedMs >= FRAME_INTERVAL_MS) {
        const dt = Math.min(0.08, Math.max(0.001, elapsedMs / 1000));
        this.lastDrawTs = ts;
        this._drawFrame(dt, ts);
      }

      if (this._shouldAnimate()) {
        this.rafId = requestAnimationFrame(this._onFrame);
      }
    }

    _drawFrame(dt, ts) {
      const ctx = this.ctx;
      const w = this.width;
      const h = this.height;
      if (!ctx || w <= 0 || h <= 0) return;

      ctx.clearRect(0, 0, w, h);
      if (this.renderMode === 'off') return;
      if (!this.particles.length) this._rebuildScene();

      const alphaScale = this._intensityAlphaScale();
      const canSplash =
        dt > 0 &&
        (this.renderMode === 'rain' || this.renderMode === 'sleet') &&
        this.seamYs.length > 0;
      const seams = this.seamYs;
      const speedScale = this.reducedMotion ? 0.72 : 1;

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      let lastFontSize = -1;
      for (let i = 0; i < this.particles.length; i++) {
        const p = this.particles[i];
        const prevY = p.y;

        if (dt > 0) {
          const stepDt = dt * speedScale;
          if (p.isFog) {
            p.x += p.vx * stepDt;
            p.y = p.baseY + Math.sin(ts * 0.001 + p.phase) * (2.5 + p.depth * 3);
          } else {
            const sway =
              p.isSnow && p.phase !== undefined
                ? Math.sin(ts * 0.0014 + p.phase) * (0.35 + p.depth * 0.35) * 30
                : 0;
            p.x += (p.vx + sway) * stepDt;
            p.y += p.vy * stepDt;
          }

          // Subtle micro-splash when foreground rain crosses a horizontal section seam
          if (canSplash && !p.isSnow && p.depth > 0.55 && Math.random() < 0.18) {
            for (let sIdx = 0; sIdx < seams.length; sIdx++) {
              const sy = seams[sIdx];
              if (prevY < sy && p.y >= sy && this.seamSplashes.length < MAX_SPLASHES) {
                this.seamSplashes.push({
                  x: p.x,
                  y: sy - 2,
                  born: ts,
                  ch: Math.random() > 0.5 ? '· ·' : 'v',
                });
                break;
              }
            }
          }

          if (p.isFog) {
            if (p.x < -90) p.x = w + 80;
            if (p.x > w + 90) p.x = -80;
          } else {
            if (p.y > h + 14) {
              p.y = -12;
              p.x = Math.random() * (w + 90);
            }
            if (p.x < -40) p.x = w + 32;
            if (p.x > w + 60) p.x = -32;
          }
        }

        // Uniform subtle ambient contrast across all console sections (~RGB 30-44 on #0e0e0e)
        const finalA = p.isRainStreak
          ? clamp(p.a * alphaScale, 0.08, 0.16)
          : Math.min(p.isFog ? 0.15 : 0.24, p.a * alphaScale);
        if (p.sz !== lastFontSize) {
          ctx.font = `400 ${p.sz}px ${MONO_FONT}`;
          lastFontSize = p.sz;
        }
        ctx.fillStyle = `rgba(${CHALK_RGB}, ${finalA.toFixed(3)})`;
        ctx.fillText(p.ch, p.x, p.y);
      }

      // Render fleeting hairline seam ripples (~240ms)
      if (this.seamSplashes.length) {
        ctx.font = `400 8.5px ${MONO_FONT}`;
        const alive = [];
        for (let i = 0; i < this.seamSplashes.length; i++) {
          const s = this.seamSplashes[i];
          const age = ts - s.born;
          if (age > SPLASH_TTL_MS) continue;
          const a = (1 - age / SPLASH_TTL_MS) * 0.24 * alphaScale;
          ctx.fillStyle = `rgba(${CHALK_RGB}, ${Math.min(0.26, a).toFixed(3)})`;
          ctx.fillText(s.ch, s.x, s.y);
          alive.push(s);
        }
        this.seamSplashes = alive;
      }

      ctx.textAlign = 'start';

      // Apply soft readability attenuation over text rects (lyrics + DJ ticker)
      if (this.softMaskRects.length) {
        this._applySoftMaskRects(ctx);
      }
      if (this.maskRect) {
        this._applyLegacyMaskRect(ctx, this.maskRect);
      }
    }

    _applySoftMaskRects(ctx) {
      ctx.save();
      ctx.globalCompositeOperation = 'destination-out';
      for (let i = 0; i < this.softMaskRects.length; i++) {
        const r = this.softMaskRects[i];
        for (let k = 0; k < SOFT_MASK_RINGS.length; k++) {
          const ring = SOFT_MASK_RINGS[k];
          const e = ring.expand;
          ctx.fillStyle = `rgba(0, 0, 0, ${ring.alpha})`;
          roundRectPath(ctx, r.x - e, r.y - e, r.width + e * 2, r.height + e * 2, ring.radius);
          ctx.fill();
        }
      }
      ctx.restore();
    }

    _applyLegacyMaskRect(ctx, r) {
      const cx = r.x + r.width / 2;
      const cy = r.y + r.height / 2;
      const rx = r.width * 0.76 + 16;
      const ry = r.height * 0.86 + 14;
      ctx.save();
      ctx.globalCompositeOperation = 'destination-out';
      ctx.translate(cx, cy);
      ctx.scale(rx, ry);
      const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      grad.addColorStop(0, 'rgba(0, 0, 0, 0.75)');
      grad.addColorStop(0.6, 'rgba(0, 0, 0, 0.65)');
      grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, 1, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = WeatherFxEngine;
  }
  if (globalScope) {
    globalScope.WeatherFxEngine = WeatherFxEngine;
    globalScope.WeatherFX = WeatherFxEngine;
  }
})(typeof window !== 'undefined' ? window : globalThis);
