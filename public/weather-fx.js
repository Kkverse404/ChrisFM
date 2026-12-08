/**
 * ChrisFM ASCII Weather Character Canvas Engine
 * Renders understated, monochrome monospace ASCII atmospheric characters behind the clock.
 * Supported fxKind: rain | storm | snow | clear_day | clear_night | cloudy | fog | wind
 *
 * Restraint & performance rules (Hyperstudio ASCII / OPT-15 / OPT-18):
 * - Monochrome `--text` ink ONLY (`rgba(textRgb, alpha)`), alpha strictly 0.08..0.22.
 * - Strictly <= 40 rendered characters simultaneously across every weather condition.
 * - Zero vector slashes, zero circles, zero radial fog blobs, zero splashes.
 * - Optional per-frame elliptical `destination-out` radial soft mask over the dot clock
 *   (`setMaskRect`) preserving effortless clock readability.
 * - Render loop throttled to <= 24fps; 0 rAF calls when paused, reduced-motion, hidden, or 0x0.
 * - Storm grid flash is OFF by default (`setLightning(true)` opt-in only).
 */
(function (globalScope) {
  const VALID_KINDS = new Set([
    'rain',
    'storm',
    'snow',
    'clear_day',
    'clear_night',
    'cloudy',
    'fog',
    'wind',
  ]);

  // Monochrome Chalk / Ink tokens matching style.css --text (#f3f3f3 / #121212).
  const DARK_TEXT_RGB = '243, 243, 243';
  const LIGHT_TEXT_RGB = '18, 18, 18';
  const MONO_FONT = '"JetBrains Mono", "Cascadia Code", "SFMono-Regular", Consolas, monospace';

  // <= 24fps cap (42ms -> <= 23.8fps on high-refresh displays, crisp 20fps on 60Hz).
  const FRAME_INTERVAL_MS = 42;
  const MAX_TOTAL_CHARS = 40;
  const MIN_CHAR_ALPHA = 0.08;
  const MAX_CHAR_ALPHA = 0.22;

  function rand(min, max) {
    return min + Math.random() * (max - min);
  }

  function pick(arr) {
    return arr[Math.floor(Math.random() * arr.length)];
  }

  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
  }

  function nowMs() {
    return typeof performance !== 'undefined' ? performance.now() : Date.now();
  }

  function textRgb(isLight) {
    return isLight ? LIGHT_TEXT_RGB : DARK_TEXT_RGB;
  }

  function isDocHidden() {
    return typeof document !== 'undefined' && Boolean(document.hidden);
  }

  const FORECAST_CUT_RE =
    /(?:转|随后|之后|稍后|预计|可能|明天|明晚|后天|午夜|后半夜|\b(?:turning|becoming|expected|later|tonight|tomorrow|chance\s+of|with\s+(?:a\s+)?chance)\b)/i;

  function classifyWeatherFragment(fragment) {
    const raw = String(fragment || '').trim();
    if (!raw) return null;
    const lower = raw.toLowerCase();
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
      lower.includes('sleet') ||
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
      if (VALID_KINDS.has(lower)) return lower;
      if (lower === 'auto') return 'cloudy';

      const clauses = raw.split(/[，,。；;·\r\n]+/).map((s) => s.trim()).filter(Boolean);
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
      this.fxKind = 'cloudy';
      this.theme = 'dark';
      this.enabled = true;
      this.paused = false;
      this.lightningEnabled = false;
      this.maskRect = null; // { x, y, width, height } in canvas CSS px

      this._motionMq =
        typeof window !== 'undefined' && typeof window.matchMedia === 'function'
          ? window.matchMedia('(prefers-reduced-motion: reduce)')
          : null;
      this.reducedMotion = Boolean(this._motionMq && this._motionMq.matches);

      this.width = 0;
      this.height = 0;
      this.dpr = 1;

      this.particles = [];
      this.shootingStar = null;
      this.lightningAlpha = 0;
      this.nextLightningAt = 0;
      this.nextShootingStarAt = 0;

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
      if (this.width > 0 && this.height > 0) {
        this._rebuildScene();
      }
      this._syncLoop();
    }

    setWeather(fxKind, theme) {
      const nextKind = WeatherFxEngine.normalizeKind(fxKind);
      const kindChanged = nextKind !== this.fxKind;
      this.fxKind = nextKind;
      if (theme !== undefined) {
        this.theme = theme === 'light' ? 'light' : 'dark';
      }
      if (kindChanged && this.width > 0 && this.height > 0) {
        this._rebuildScene();
      }
      this._syncLoop();
    }

    setTheme(theme) {
      const next = theme === 'light' ? 'light' : 'dark';
      if (next === this.theme) return;
      this.theme = next;
      this._renderStaticIfNeeded();
    }

    setEnabled(bool) {
      this.enabled = Boolean(bool);
      if (!this.enabled) {
        this._stopLoop();
        this._clear();
      } else {
        this.resize();
        if (!this.particles.length && this.width > 0 && this.height > 0) {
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
        if (!this.particles.length && this.width > 0 && this.height > 0) {
          this._rebuildScene();
        }
        this._syncLoop();
      }
    }

    setReducedMotion(bool) {
      this.reducedMotion = Boolean(bool);
      this._syncLoop();
    }

    setLightning(bool) {
      this.lightningEnabled = Boolean(bool);
      if (!this.lightningEnabled) {
        this.lightningAlpha = 0;
      }
    }

    /**
     * Protect the dot-matrix clock area with a soft `destination-out` radial mask.
     * Pass `{ x, y, width, height }` in weather-canvas CSS pixels, or `null` to clear.
     */
    setMaskRect(rect) {
      if (!rect) {
        this.maskRect = null;
        this._renderStaticIfNeeded();
        return;
      }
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
        this.maskRect = null;
      } else {
        this.maskRect = { x, y, width, height };
      }
      this._renderStaticIfNeeded();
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
      this._rebuildScene();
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
      if (this.width <= 0 || this.height <= 0) return false;
      return true;
    }

    _shouldAnimate() {
      if (!this._canDraw() || this.reducedMotion) return false;
      if (isDocHidden()) return false;
      return true;
    }

    _renderStaticIfNeeded() {
      if (this.reducedMotion && this._canDraw()) {
        if (!this.particles.length) this._rebuildScene();
        this._drawFrame(0, nowMs());
      }
    }

    _syncLoop() {
      if (!this._shouldAnimate()) {
        this._stopLoop();
        if (!this.enabled) {
          this._clear();
        } else if (this.reducedMotion && this._canDraw()) {
          if (!this.particles.length) this._rebuildScene();
          this._drawFrame(0, nowMs());
        }
        return;
      }
      if (!this.particles.length) this._rebuildScene();
      if (!this.rafId) {
        this.lastDrawTs = nowMs();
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

    _rebuildScene() {
      const w = Math.max(120, this.width || 480);
      const h = Math.max(80, this.height || 180);
      const areaScale = clamp((w * h) / (520 * 210), 0.65, 1.2);

      this.particles = [];
      this.shootingStar = null;
      this.lightningAlpha = 0;

      const now = nowMs();
      this.nextLightningAt = now + rand(7000, 15000);
      this.nextShootingStarAt = now + rand(7000, 16000);

      if (this.fxKind === 'rain' || this.fxKind === 'storm') {
        const isStorm = this.fxKind === 'storm';
        const count = Math.min(isStorm ? 38 : 34, Math.round((isStorm ? 34 : 28) * areaScale));
        for (let i = 0; i < count; i++) {
          this.particles.push(this._makeRainChar(w, h, isStorm, true));
        }
      } else if (this.fxKind === 'snow') {
        const count = Math.min(34, Math.round(28 * areaScale));
        const glyphs = ['*', '·', '+'];
        for (let i = 0; i < count; i++) {
          this.particles.push({
            glyph: glyphs[i % glyphs.length],
            x: rand(6, w - 6),
            y: rand(6, h - 6),
            vy: rand(12, 26),
            vx: rand(-4, 4),
            swayPhase: rand(0, Math.PI * 2),
            swaySpeed: rand(0.6, 1.5),
            swayAmp: rand(6, 15),
            alpha: rand(0.11, MAX_CHAR_ALPHA),
          });
        }
      } else if (this.fxKind === 'clear_day') {
        const count = Math.min(26, Math.round(20 * areaScale));
        const glyphs = ['·', ':'];
        for (let i = 0; i < count; i++) {
          this.particles.push({
            glyph: glyphs[i % glyphs.length],
            x: rand(8, w - 8),
            y: rand(8, h - 8),
            vy: rand(-9, -3),
            vx: rand(-3, 4),
            phase: rand(0, Math.PI * 2),
            pulseSpeed: rand(0.5, 1.3),
            baseAlpha: rand(0.1, 0.19),
          });
        }
      } else if (this.fxKind === 'clear_night') {
        // Reserve 4 chars for occasional `---.` ASCII shooting star so total <= 40
        const count = Math.min(MAX_TOTAL_CHARS - 4, Math.round(30 * areaScale));
        const glyphs = ['·', "'", '+'];
        for (let i = 0; i < count; i++) {
          this.particles.push({
            glyph: glyphs[i % glyphs.length],
            x: rand(8, w - 8),
            y: rand(8, h - 10),
            phase: rand(0, Math.PI * 2),
            twinkleSpeed: rand(0.6, 1.8),
            baseAlpha: rand(0.11, MAX_CHAR_ALPHA),
          });
        }
      } else if (this.fxKind === 'fog') {
        // 4-char horizontal `░░░░` drift bands: max 8 bands * 4 chars = 32 <= 40 chars
        const count = Math.min(8, Math.max(4, Math.round(6 * areaScale)));
        for (let i = 0; i < count; i++) {
          this.particles.push({
            glyph: '░░░░',
            x: rand(-24, w + 24),
            y: rand(12, h - 12),
            vx: rand(4, 10),
            vy: rand(-0.6, 0.6),
            alpha: rand(MIN_CHAR_ALPHA, 0.13),
          });
        }
      } else if (this.fxKind === 'cloudy') {
        // Slow horizontal `~` / `-` / `=` drift glyphs (max 24 chars <= 40)
        const count = Math.min(24, Math.round(18 * areaScale));
        const glyphs = ['~', '-', '='];
        for (let i = 0; i < count; i++) {
          this.particles.push({
            glyph: glyphs[i % glyphs.length],
            x: rand(-16, w + 16),
            y: rand(10, h - 10),
            vx: rand(5, 13),
            vy: rand(-0.8, 0.8),
            alpha: rand(MIN_CHAR_ALPHA, 0.14),
          });
        }
      } else if (this.fxKind === 'wind') {
        // 2-3 char horizontal wind streaks (`---` / `~~`): max 12 * 3 = 36 <= 40 chars
        const count = Math.min(12, Math.round(10 * areaScale));
        const glyphs = ['---', '~~'];
        for (let i = 0; i < count; i++) {
          this.particles.push({
            glyph: glyphs[i % glyphs.length],
            x: rand(-40, w),
            y: rand(10, h - 10),
            vx: rand(90, 175),
            vy: rand(-4, 4),
            alpha: rand(MIN_CHAR_ALPHA, 0.19),
          });
        }
      }
    }

    _makeRainChar(w, h, isStorm, randomY = false) {
      const speed = isStorm ? rand(200, 310) : rand(135, 220);
      const angle = isStorm ? -0.25 : -0.14;
      const glyph = isStorm ? '/' : pick(['/', '|', "'", ',']);
      return {
        glyph,
        x: rand(-16, w + 36),
        y: randomY ? rand(0, h) : rand(-28, -4),
        vx: Math.sin(angle) * speed,
        vy: Math.cos(angle) * speed,
        alpha: isStorm ? rand(0.11, MAX_CHAR_ALPHA) : rand(0.09, 0.19),
      };
    }

    _onFrame(ts) {
      this.rafId = null;
      if (!this._shouldAnimate()) return;

      const elapsedMs = ts - this.lastDrawTs;
      if (elapsedMs >= FRAME_INTERVAL_MS) {
        const dt = Math.min(0.09, Math.max(0.001, elapsedMs / 1000));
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

      const isLight = this.theme === 'light';
      ctx.clearRect(0, 0, w, h);

      ctx.font = `400 10px ${MONO_FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      if (this.fxKind === 'rain' || this.fxKind === 'storm') {
        this._drawRain(ctx, w, h, dt, ts, isLight, this.fxKind === 'storm');
      } else if (this.fxKind === 'snow') {
        this._drawSnow(ctx, w, h, dt, ts, isLight);
      } else if (this.fxKind === 'clear_day') {
        this._drawClearDay(ctx, w, h, dt, ts, isLight);
      } else if (this.fxKind === 'clear_night') {
        this._drawClearNight(ctx, w, h, dt, ts, isLight);
      } else if (this.fxKind === 'cloudy' || this.fxKind === 'fog') {
        this._drawDrift(ctx, w, h, dt, isLight);
      } else if (this.fxKind === 'wind') {
        this._drawWind(ctx, w, h, dt, isLight);
      }

      ctx.textAlign = 'start';

      if (this.maskRect) {
        this._applyClockMask(ctx);
      }
    }

    /**
     * Soft elliptical `destination-out` radial mask centered on the dot clock.
     * Drops particle opacity strictly below 0.35 across the clock rectangle.
     */
    _applyClockMask(ctx) {
      const r = this.maskRect;
      if (!r || r.width <= 0 || r.height <= 0) return;
      const cx = r.x + r.width / 2;
      const cy = r.y + r.height / 2;
      const rx = r.width * 0.76 + 16;
      const ry = r.height * 0.86 + 14;

      ctx.save();
      ctx.globalCompositeOperation = 'destination-out';
      ctx.translate(cx, cy);
      ctx.scale(rx, ry);
      const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      grad.addColorStop(0, 'rgba(0, 0, 0, 0.88)');
      grad.addColorStop(0.55, 'rgba(0, 0, 0, 0.84)');
      grad.addColorStop(0.78, 'rgba(0, 0, 0, 0.72)');
      grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, 1, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    _drawRain(ctx, w, h, dt, ts, isLight, isStorm) {
      const rgb = textRgb(isLight);

      // Opt-in subtle blueprint grid flash ONLY when `setLightning(true)` is explicitly enabled.
      if (isStorm && this.lightningEnabled && !this.reducedMotion && dt > 0) {
        if (ts >= this.nextLightningAt) {
          this.lightningAlpha = rand(0.1, 0.18);
          this.nextLightningAt = ts + rand(7000, 15000);
        }
        if (this.lightningAlpha > 0.008) {
          ctx.strokeStyle = `rgba(${rgb}, ${clamp(this.lightningAlpha, MIN_CHAR_ALPHA, MAX_CHAR_ALPHA).toFixed(3)})`;
          ctx.lineWidth = 1;
          ctx.beginPath();
          for (let gx = 24; gx < w; gx += 24) {
            ctx.moveTo(gx + 0.5, 0);
            ctx.lineTo(gx + 0.5, h);
          }
          for (let gy = 24; gy < h; gy += 24) {
            ctx.moveTo(0, gy + 0.5);
            ctx.lineTo(w, gy + 0.5);
          }
          ctx.stroke();
          this.lightningAlpha *= Math.pow(0.03, dt);
        }
      }

      for (let i = 0; i < this.particles.length; i++) {
        const p = this.particles[i];
        if (dt > 0) {
          p.x += p.vx * dt;
          p.y += p.vy * dt;
        }

        const alpha = clamp(p.alpha * (isLight ? 0.92 : 1), MIN_CHAR_ALPHA, MAX_CHAR_ALPHA);
        ctx.fillStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`;
        ctx.fillText(p.glyph, p.x, p.y);

        if (dt > 0 && (p.y > h + 8 || p.x < -30)) {
          this.particles[i] = this._makeRainChar(w, h, isStorm, false);
        }
      }
    }

    _drawSnow(ctx, w, h, dt, ts, isLight) {
      const rgb = textRgb(isLight);
      const tSec = ts * 0.001;
      for (const p of this.particles) {
        if (dt > 0) {
          const sway = Math.sin(tSec * p.swaySpeed + p.swayPhase) * p.swayAmp;
          p.x += (p.vx + sway * 0.4) * dt;
          p.y += p.vy * dt;

          if (p.y > h + 8) {
            p.y = -6;
            p.x = rand(6, w - 6);
          }
          if (p.x < -8) p.x = w + 8;
          if (p.x > w + 8) p.x = -8;
        }

        const alpha = clamp(p.alpha * (isLight ? 0.85 : 0.95), MIN_CHAR_ALPHA, MAX_CHAR_ALPHA);
        ctx.fillStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`;
        ctx.fillText(p.glyph, p.x, p.y);
      }
    }

    _drawClearDay(ctx, w, h, dt, ts, isLight) {
      const rgb = textRgb(isLight);
      const tSec = ts * 0.001;
      for (const p of this.particles) {
        if (dt > 0) {
          p.x += (p.vx + Math.sin(tSec * 0.5 + p.phase) * 2.5) * dt;
          p.y += p.vy * dt;

          if (p.y < -8) {
            p.y = h + 6;
            p.x = rand(8, w - 8);
          }
          if (p.x < -8) p.x = w + 8;
          if (p.x > w + 8) p.x = -8;
        }

        const pulse = dt > 0 ? 0.65 + 0.35 * Math.sin(tSec * p.pulseSpeed + p.phase) : 0.8;
        const alpha = clamp(p.baseAlpha * pulse, MIN_CHAR_ALPHA, MAX_CHAR_ALPHA);
        ctx.fillStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`;
        ctx.fillText(p.glyph, p.x, p.y);
      }
    }

    _drawClearNight(ctx, w, h, dt, ts, isLight) {
      const rgb = textRgb(isLight);
      const tSec = ts * 0.001;
      for (const p of this.particles) {
        const twinkle = dt > 0 ? 0.5 + 0.5 * Math.abs(Math.sin(tSec * p.twinkleSpeed + p.phase)) : 0.75;
        const alpha = clamp(p.baseAlpha * twinkle, MIN_CHAR_ALPHA, MAX_CHAR_ALPHA);
        ctx.fillStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`;
        ctx.fillText(p.glyph, p.x, p.y);
      }

      if (dt <= 0 || this.reducedMotion) return;

      // Occasional whisper-quiet ASCII shooting star (`---.`)
      if (!this.shootingStar && ts >= this.nextShootingStarAt) {
        this.shootingStar = {
          x: rand(w * 0.25, w * 0.85),
          y: rand(10, h * 0.35),
          vx: rand(-200, -140),
          vy: rand(22, 45),
          life: 0,
          maxLife: rand(0.45, 0.7),
        };
        this.nextShootingStarAt = ts + rand(10000, 19000);
      }

      if (this.shootingStar) {
        const s = this.shootingStar;
        s.life += dt;
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        const prog = s.life / s.maxLife;
        if (prog >= 1) {
          this.shootingStar = null;
        } else {
          const alpha = clamp(Math.sin(prog * Math.PI) * MAX_CHAR_ALPHA, MIN_CHAR_ALPHA, MAX_CHAR_ALPHA);
          ctx.fillStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`;
          ctx.fillText('---.', s.x, s.y);
        }
      }
    }

    _drawDrift(ctx, w, h, dt, isLight) {
      const rgb = textRgb(isLight);
      for (const p of this.particles) {
        if (dt > 0) {
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          if (p.x > w + 28) {
            p.x = -28;
            p.y = rand(10, h - 10);
          }
          if (p.y < 6) p.y = h - 6;
          if (p.y > h - 6) p.y = 6;
        }

        const alpha = clamp(p.alpha, MIN_CHAR_ALPHA, MAX_CHAR_ALPHA);
        ctx.fillStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`;
        ctx.fillText(p.glyph, p.x, p.y);
      }
    }

    _drawWind(ctx, w, h, dt, isLight) {
      const rgb = textRgb(isLight);
      for (const p of this.particles) {
        if (dt > 0) {
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          if (p.x > w + 32) {
            p.x = -rand(16, 48);
            p.y = rand(10, h - 10);
          }
        }
        const alpha = clamp(p.alpha, MIN_CHAR_ALPHA, MAX_CHAR_ALPHA);
        ctx.fillStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`;
        ctx.fillText(p.glyph, p.x, p.y);
      }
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
