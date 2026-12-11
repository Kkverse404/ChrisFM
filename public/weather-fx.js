/**
 * [INPUT]: 依赖页面 #fullWeatherCanvas、可选 window.KleinOceanGlRenderer、实况天气类型、当前频点能量与聚落形态 setStationEnergy(energy, clusterStyle)、ascii-chrome.js 边框坐标提供器 setBorderRectsProvider(fn) 及播放/挂起状态
 * [OUTPUT]: 提供 window.WeatherFxEngine 与 module.exports（含静态方法 normalizeKind、4 套单色雕塑 ASCII 地形 + 实况雨雪雷雾星轨、2D 夜海潮汐/交汇碎浪，以及 3 套 WebGL2 克莱因蓝潮汐背景模式）
 * [POS]: 暗曜石单画布字符场引擎，支持雕塑地形与实况天气、2D ocean_tide/ocean_cross，以及懒加载伴生 WebGL2 画布呈现的 klein_ascii / klein_silk / klein_dual 4 层破浪微结构背景（不支持 WebGL2 时平滑回退 2D 海浪）
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
(function (globalScope) {
  const VALID_KINDS = new Set([
    'rain',
    'storm',
    'snow',
    'sleet',
    'clear',
    'clear_day',
    'clear_night',
    'cloudy',
    'fog',
    'wind',
    'ocean_tide',
    'ocean_cross',
    'klein_ascii',
    'klein_silk',
    'klein_dual',
    'off',
  ]);

  const GLYPHS = '  .:;-~=+*#%@';
  const OCEAN_BODY_GLYPHS = ' .,:;-~=+≈*';
  const FRAME_INTERVAL_MS = 50; // ~20fps calm cadence when active
  const KLEIN_FRAME_INTERVAL_MS = 18; // ~55-60fps silky fluid cadence for WebGL2 Klein waves (desktop)
  const KLEIN_MOBILE_FRAME_INTERVAL_MS = 38; // ~26fps battery/thermal-safe cadence on mobile GPU
  const PAUSED_FRAME_INTERVAL_MS = 250; // ~4fps ultra-low CPU cadence while paused/idle

  function isMobileGpuDevice() {
    const nav = globalScope && globalScope.navigator;
    const ua = String(nav?.userAgent || '');
    const platform = String(nav?.platform || '');
    const maxTouch = Number(nav?.maxTouchPoints) || 0;
    if (/iP(?:hone|od|ad)/i.test(ua) || (platform === 'MacIntel' && maxTouch > 1)) return true;
    if (/Android|Mobile|MicroMessenger/i.test(ua)) return true;
    try {
      if (typeof globalScope?.matchMedia === 'function') {
        return Boolean(
          globalScope.matchMedia('(pointer: coarse)').matches &&
            (globalScope.innerWidth || 999) <= 580
        );
      }
    } catch {}
    return false;
  }

  const FONT_PRESETS = {
    fusion: { family: '"Fusion Pixel 12px", Consolas, monospace', size: 12 },
    unifont: { family: '"GNU Unifont", Consolas, monospace', size: 13 },
    maple: { family: '"Maple Mono CN", "JetBrains Mono", Consolas, monospace', size: 11 },
  };

  // Intensity levels 1 (克制底纹 ~0.15 max) / 2 (均衡氛围 ~0.23 max) / 3 (浓郁原版 ~0.35 max)
  const STRENGTH_MAP = {
    1: { alphaMul: 0.46, maxFieldAlpha: 0.15, ambAlpha: 0.026, rainAlpha: 0.22, snowAlpha: 0.25, fogAlpha: 0.095, starAlpha: 0.26 },
    2: { alphaMul: 0.72, maxFieldAlpha: 0.23, ambAlpha: 0.040, rainAlpha: 0.30, snowAlpha: 0.33, fogAlpha: 0.135, starAlpha: 0.38 },
    3: { alphaMul: 1.08, maxFieldAlpha: 0.35, ambAlpha: 0.060, rainAlpha: 0.44, snowAlpha: 0.46, fogAlpha: 0.20, starAlpha: 0.50 },
  };

  // Per-mode calibration: level 2 hits the approved sweet spot for both ocean modes
  // (ocean_tide = sculptural tide level 2; ocean_cross = cross surf level 1)
  const OCEAN_STRENGTH_MAP = {
    ocean_tide: {
      1: { fieldMax: 0.19, mul: 0.62, blueMul: 0.78 },
      2: { fieldMax: 0.27, mul: 0.86, blueMul: 0.96 },
      3: { fieldMax: 0.37, mul: 1.12, blueMul: 1.18 },
    },
    ocean_cross: {
      1: { fieldMax: 0.12, mul: 0.42, blueMul: 0.56 },
      2: { fieldMax: 0.17, mul: 0.56, blueMul: 0.72 },
      3: { fieldMax: 0.25, mul: 0.82, blueMul: 0.96 },
    },
  };

  function isOceanMode(mode) {
    return mode === 'ocean_tide' || mode === 'ocean_cross';
  }

  function isKleinGlMode(mode) {
    return mode === 'klein_ascii' || mode === 'klein_silk' || mode === 'klein_dual';
  }

  function oceanHash(c, r, step) {
    const s = Math.sin(c * 127.1 + r * 311.7 + step * 19.19) * 43758.5453;
    return s - Math.floor(s);
  }

  function oceanNoise(x, y) {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const fx = x - ix;
    const fy = y - iy;
    const ux = fx * fx * (3 - 2 * fx);
    const uy = fy * fy * (3 - 2 * fy);
    const a = oceanHash(ix, iy, 0);
    const b = oceanHash(ix + 1, iy, 0);
    const c = oceanHash(ix, iy + 1, 0);
    const d = oceanHash(ix + 1, iy + 1, 0);
    return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
  }

  function smoothstep(edge0, edge1, x) {
    const t = clamp((x - edge0) / (edge1 - edge0 || 1), 0, 1);
    return t * t * (3 - 2 * t);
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

  function resolveFontPreset(explicitKey) {
    let key = String(explicitKey || '').trim().toLowerCase();
    if (!key && typeof document !== 'undefined' && document.documentElement) {
      key = String(document.documentElement.getAttribute('data-font') || '').trim().toLowerCase();
    }
    return FONT_PRESETS[key] || FONT_PRESETS.fusion;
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

  function resolveFieldWeatherMode(fxKind) {
    const k = String(fxKind || '').toLowerCase();
    if (k === 'off' || k === 'none') return 'off';
    if (k === 'ocean_tide' || k === 'ocean_cross' || isKleinGlMode(k)) return k;
    if (k === 'storm') return 'storm';
    if (k === 'rain' || k === 'drizzle') return 'rain';
    if (k === 'snow') return 'snow';
    if (k === 'sleet') return 'sleet';
    if (k === 'clear' || k === 'clear_night' || k === 'clear_day') return 'clear';
    return 'fog';
  }

  /**
   * Maps 1D station energy (0..1) + optional clusterStyle to normalized weights
   * across the 4 sculptural ASCII landscapes:
   * - peace: calm twin concentric water ripples
   * - tipsy: moonlit sea horizon wave + moon halo
   * - drive: tilted orbital twin rings + grid pulse
   * - cath:  jagged mountain ridge + storm arc
   */
  function computeTerrainTargets(energy01, clusterStyle) {
    const e = clamp(Number.isFinite(Number(energy01)) ? Number(energy01) : 0.45, 0, 1);
    const style = String(clusterStyle || '').trim().toLowerCase();

    // Pure 1D continuous Gaussian basis across [0..1] energy
    const wPeace1D = Math.exp(-Math.pow((e - 0.14) / 0.24, 2));
    const wTipsy1D = Math.exp(-Math.pow((e - 0.40) / 0.24, 2));
    const wDrive1D = Math.exp(-Math.pow((e - 0.68) / 0.24, 2));
    const wCath1D = Math.exp(-Math.pow((e - 0.94) / 0.22, 2));
    const sum1D = wPeace1D + wTipsy1D + wDrive1D + wCath1D || 1;
    let weights = {
      peace: wPeace1D / sum1D,
      tipsy: wTipsy1D / sum1D,
      drive: wDrive1D / sum1D,
      cath: wCath1D / sum1D,
    };

    let bias = null;
    if (style === 'now' || style.includes('此刻')) {
      bias = { tipsy: 0.56, peace: 0.44, drive: 0, cath: 0 };
    } else if (style === 'fresh' || style.includes('新声') || style.includes('discover')) {
      bias = { tipsy: 0.08, peace: 0, drive: 0.84, cath: 0.08 };
    } else if (
      /(calm|peace|ambient|acoustic|classical|piano|folk|sleep|quiet|instrumental|zen|study|独处|留白|雨声|静)/.test(style)
    ) {
      bias = { tipsy: 0.14, peace: 0.86, drive: 0, cath: 0 };
    } else if (
      /(tipsy|warm|jazz|lofi|lo-fi|rnb|r&b|soul|dream|chill|slow|ballad|bossa|微醺|木弦|夜色|慢)/.test(style)
    ) {
      bias = { tipsy: 0.88, peace: 0.12, drive: 0, cath: 0 };
    } else if (
      /(drive|groove|hiphop|hip-hop|rap|electronic|synth|funk|disco|citypop|live|pop|dance|律动|现场|霓虹|夜驾)/.test(style)
    ) {
      bias = { tipsy: 0.08, peace: 0, drive: 0.84, cath: 0.08 };
    } else if (
      /(cath|rock|punk|metal|shoegaze|postrock|post-rock|hardcore|grunge|noise|surge|呐喊|音墙|失真)/.test(style)
    ) {
      bias = { tipsy: 0, peace: 0, drive: 0.14, cath: 0.86 };
    }

    if (bias) {
      // Blend 75% clusterStyle anchor + 25% continuous energy nuance
      weights = {
        tipsy: bias.tipsy * 0.75 + weights.tipsy * 0.25,
        peace: bias.peace * 0.75 + weights.peace * 0.25,
        drive: bias.drive * 0.75 + weights.drive * 0.25,
        cath: bias.cath * 0.75 + weights.cath * 0.25,
      };
      const total = weights.tipsy + weights.peace + weights.drive + weights.cath || 1;
      weights.tipsy /= total;
      weights.peace /= total;
      weights.drive /= total;
      weights.cath /= total;
    }

    return weights;
  }

  class WeatherFxEngine {
    /**
     * Map any fxKind, Caiyun skycon, English condition, or Chinese weather label
     * into one of VALID_KINDS. Inspects leading/current condition BEFORE forecast clauses.
     */
    static normalizeKind(kindOrText) {
      const raw = String(kindOrText || '').trim();
      if (!raw) return 'cloudy';
      const lower = raw.toLowerCase();
      if (lower === 'none' || lower === 'off') return 'off';
      if (VALID_KINDS.has(lower)) return lower;

      const lead = raw.split(FORECAST_CUT_RE)[0] || raw;
      const clauses = lead
        .split(/[，,。；;·/|]+/)
        .map((c) => c.trim())
        .filter(Boolean);
      for (const clause of clauses) {
        const hit = classifyWeatherFragment(clause);
        if (hit) return hit;
      }
      const fromLead = classifyWeatherFragment(lead);
      if (fromLead) return fromLead;
      return 'cloudy';
    }

    constructor(canvas, opts = {}) {
      this.canvas = canvas || null;
      this.ctx = canvas ? canvas.getContext('2d') : null;
      this.enabled = opts.enabled !== false;
      this.paused = false;
      this.suspended = false;
      this.destroyed = false;

      this.kind = WeatherFxEngine.normalizeKind(opts.kind || 'fog');
      this.mode = resolveFieldWeatherMode(this.kind);
      this.intensity = clamp(Math.round(Number(opts.intensity) || 2), 1, 3);
      this.fontKey = opts.font || '';

      this.playing = false;
      this.speaking = false;

      // 1D station energy + clusterStyle terrain interpolation state
      this.stationEnergy = clamp(Number.isFinite(Number(opts.energy)) ? Number(opts.energy) : 0.45, 0, 1);
      this.currentEnergy = this.stationEnergy;
      this.clusterStyle = String(opts.clusterStyle || 'now');
      this.targetSceneW = computeTerrainTargets(this.stationEnergy, this.clusterStyle);
      this.sceneW = { ...this.targetSceneW };

      // Border condensation / rain splash rects from ascii-chrome.js
      this._borderRectsProvider =
        typeof opts.borderRectsProvider === 'function' ? opts.borderRectsProvider : null;
      this._borderRects = [];
      this._lastBorderPollTs = -Infinity;

      this.hover = { x: -999, y: -999, active: false };
      this.ripples = [];
      this.sparks = [];
      this.oceanSprays = [];
      this._glCanvas = null;
      this._kleinGl = null;
      this._kleinGlFailed = false;
      this._kleinSimTime = 0;
      this._kleinFrameCount = 0;
      this._kleinPtr = { x: 0.5, y: 0.5, vx: 0, vy: 0, str: 0, active: false };

      // In-grid weather particle pools (delicate slanted drizzle, never tall vertical │ lines)
      this.rainStreaks = Array.from({ length: 34 }, () => ({
        col: Math.random() * 64,
        row: Math.random() * 60,
        len: 1 + Math.floor(Math.random() * 2),
        speed: 19 + Math.random() * 14,
        char: Math.random() < 0.72 ? '/' : Math.random() < 0.55 ? ':' : '·',
      }));
      this.rainSplashes = new Map();
      this.farSnow = Array.from({ length: 50 }, () => ({
        col: Math.random() * 64,
        row: Math.random() * 60,
        speed: 2.0 + Math.random() * 2.4,
        ch: Math.random() < 0.5 ? '.' : '·',
      }));
      this.nearSnow = Array.from({ length: 28 }, () => ({
        x: Math.random(),
        y: Math.random(),
        speed: 0.03 + Math.random() * 0.04,
        phase: Math.random() * 6.28,
        isStar: Math.random() < 0.5,
        size: 0.8 + Math.random() * 0.65,
      }));
      this.clearStars = Array.from({ length: 26 }, () => ({
        x: Math.random(),
        y: Math.random() * 0.65,
        phase: Math.random() * 6.28,
        isStar: Math.random() < 0.42,
      }));
      this.fogBands = Array.from({ length: 12 }, (_, i) => ({
        y: (i + 0.5) / 12,
        x: Math.random(),
        speed: (0.012 + Math.random() * 0.018) * (i % 2 === 0 ? 1 : -0.7),
        text: ['·  ~ ~  ·', '·  --  ·', '~  ·  ~', '· - ·', '--  ·  --'][i % 5],
      }));

      this.flashEnergy = 0;
      this.flashPhaseTime = -1;
      this.boltCells = new Map();
      this.boltOriginCol = 26;
      this.boltTTL = 0;
      this.boltCooldown = 2.6;

      this.width = 0;
      this.height = 0;
      this.dpr = 1;
      this.simTime = 0;
      this.lastFrameTs = 0;
      this.rafId = null;

      this._onFrame = this._onFrame.bind(this);
      this._onVisibility = () => {
        if (isDocHidden()) this._stopLoop();
        else this._syncLoop();
      };

      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', this._onVisibility);
      }
      if (typeof ResizeObserver !== 'undefined' && this.canvas) {
        this._ro = new ResizeObserver(() => {
          this.resize();
          this._pollBorderRects(true);
          if (this._shouldRun()) {
            this._renderFrame(0);
          } else if (!this.enabled || this.paused || this.mode === 'off') {
            this._clearToObsidian();
          }
          this._syncLoop();
        });
        this._ro.observe(this.canvas);
      }

      this.resize();
      this._pollBorderRects(true);
      this._syncLoop();
    }

    resize() {
      if (!this.canvas || !this.ctx) return false;
      const rect =
        typeof this.canvas.getBoundingClientRect === 'function'
          ? this.canvas.getBoundingClientRect()
          : { width: this.canvas.width, height: this.canvas.height };
      const w = Math.max(0, Math.round(rect.width || this.canvas.clientWidth || 0));
      const h = Math.max(0, Math.round(rect.height || this.canvas.clientHeight || 0));
      const dpr = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
      if (w <= 0 || h <= 0) {
        this.width = 0;
        this.height = 0;
        this._stopLoop();
        return false;
      }
      if (w !== this.width || h !== this.height || dpr !== this.dpr) {
        this.width = w;
        this.height = h;
        this.dpr = dpr;
        this.canvas.width = Math.round(w * dpr);
        this.canvas.height = Math.round(h * dpr);
        this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        if (this._kleinGl && !this._kleinGl.destroyed) {
          this._kleinGl.resize(w, h);
        }
        return true;
      }
      return false;
    }

    _resolveKleinGlCtor() {
      if (globalScope && typeof globalScope.KleinOceanGlRenderer === 'function') {
        return globalScope.KleinOceanGlRenderer;
      }
      return null;
    }

    _ensureKleinGl() {
      if (this._kleinGl && !this._kleinGl.destroyed) {
        return this._kleinGl;
      }
      if (this._kleinGlFailed || !this.canvas) return null;
      const Ctor = this._resolveKleinGlCtor();
      if (!Ctor || typeof document === 'undefined' || !this.canvas.parentNode) {
        this._kleinGlFailed = true;
        return null;
      }
      try {
        if (!this._glCanvas) {
          const glCanvas = document.createElement('canvas');
          glCanvas.className = 'full-weather-canvas full-weather-gl-canvas';
          glCanvas.setAttribute('aria-hidden', 'true');
          glCanvas.style.display = 'none';
          if (this.canvas.nextSibling) {
            this.canvas.parentNode.insertBefore(glCanvas, this.canvas.nextSibling);
          } else {
            this.canvas.parentNode.appendChild(glCanvas);
          }
          this._glCanvas = glCanvas;
        }
        const mobileGpu = isMobileGpuDevice();
        this._isMobileGpu = mobileGpu;
        this._kleinSlowFrames = 0;
        this._kleinGl = new Ctor(this._glCanvas, {
          width: this.width || this.canvas.clientWidth || 520,
          height: this.height || this.canvas.clientHeight || 700,
          mobile: mobileGpu,
          density: mobileGpu ? 0.42 : 1.0,
        });
        return this._kleinGl;
      } catch {
        this._kleinGlFailed = true;
        if (this._glCanvas && this._glCanvas.parentNode) {
          this._glCanvas.parentNode.removeChild(this._glCanvas);
        }
        this._glCanvas = null;
        this._kleinGl = null;
        return null;
      }
    }

    _syncCanvasLayerVisibility(useKleinGl, pixelated = false) {
      if (this._glCanvas) {
        if (useKleinGl) {
          if (!this._glCanvas.parentNode && this.canvas && this.canvas.parentNode) {
            if (this.canvas.nextSibling) {
              this.canvas.parentNode.insertBefore(this._glCanvas, this.canvas.nextSibling);
            } else {
              this.canvas.parentNode.appendChild(this._glCanvas);
            }
          }
          this._glCanvas.style.display = '';
          this._glCanvas.style.visibility = '';
          this._glCanvas.style.imageRendering = pixelated ? 'pixelated' : 'auto';
        } else {
          if (this._kleinGl && !this._kleinGl.destroyed && !this._kleinGl.lost) {
            this._kleinGl.clearToObsidian();
          }
          this._glCanvas.style.display = 'none';
          this._glCanvas.style.visibility = 'hidden';
          if (this._glCanvas.parentNode) {
            this._glCanvas.parentNode.removeChild(this._glCanvas);
          }
        }
      }
      if (this.canvas && this.canvas.style) {
        this.canvas.style.visibility = useKleinGl ? 'hidden' : '';
      }
    }

    setWeather(kindOrText) {
      const normalized = WeatherFxEngine.normalizeKind(kindOrText);
      const nextMode = resolveFieldWeatherMode(normalized);
      const wasKlein = isKleinGlMode(this.mode);
      const changed = normalized !== this.kind || nextMode !== this.mode;
      this.kind = normalized;
      this.mode = nextMode;
      if (isOceanMode(nextMode) || isKleinGlMode(nextMode)) {
        // Clear stale non-ocean transient effects so paused ocean/klein cleanly drops to 4 FPS
        this.sparks.length = 0;
        this.flashEnergy = 0;
        this.flashPhaseTime = -1;
        this.boltTTL = 0;
        this.boltCells.clear();
        this.rainSplashes.clear();
        if (isKleinGlMode(nextMode)) {
          this.ripples.length = 0;
          this.oceanSprays.length = 0;
        }
      } else if (this.oceanSprays.length) {
        this.oceanSprays.length = 0;
      }
      if (!isKleinGlMode(nextMode)) {
        this._syncCanvasLayerVisibility(false);
      }
      if (nextMode === 'storm' && changed && this.width > 0 && this.height > 0) {
        this._fireLightningBolt(
          Math.max(10, Math.floor(this.width / 10)),
          Math.max(10, Math.floor(this.height / 14.2))
        );
        this.boltCooldown = 2.8;
      }
      this._syncLoop();
      if (changed && (wasKlein || isKleinGlMode(nextMode)) && this._shouldRun()) {
        this._renderFrame(0);
      }
    }

    setIntensity(level) {
      const n = Math.round(Number(level));
      this.intensity = n === 1 || n === 3 ? n : 2;
      if (!this.rafId && this._shouldRun()) this._renderFrame(0);
    }

    setFont(fontKey) {
      this.fontKey = String(fontKey || '').trim().toLowerCase();
      this.redraw();
    }

    setEnabled(bool) {
      this.enabled = Boolean(bool);
      if (!this.enabled) {
        this._stopLoop();
        this._clearToObsidian();
      } else {
        this._syncLoop();
      }
    }

    setPaused(bool) {
      this.paused = Boolean(bool);
      if (this.paused) {
        this._stopLoop();
        this._clearToObsidian();
      } else {
        this._syncLoop();
      }
    }

    setSuspended(bool) {
      const next = Boolean(bool);
      if (next === this.suspended) return;
      this.suspended = next;
      if (this.suspended) {
        this._stopLoop();
      } else {
        this._pollBorderRects(true);
        this._syncLoop();
      }
    }

    setStationEnergy(energy, clusterStyle) {
      const nextEnergy = clamp(Number.isFinite(Number(energy)) ? Number(energy) : this.stationEnergy, 0, 1);
      const nextStyle = clusterStyle !== undefined && clusterStyle !== null ? String(clusterStyle) : '';
      this.stationEnergy = nextEnergy;
      this.clusterStyle = nextStyle;
      this.targetSceneW = computeTerrainTargets(nextEnergy, nextStyle);
      if (!this.rafId && this._shouldRun()) {
        this._renderFrame(0);
      }
    }

    // Safe scalar compatibility mapper (retires legacy 2D mood tinting)
    setMood(x, y) {
      const ny = Number.isFinite(Number(y)) ? clamp(Number(y), -1, 1) : 0;
      const nx = Number.isFinite(Number(x)) ? clamp(Number(x), -1, 1) : 0;
      const energy = clamp((ny + 1) * 0.5, 0, 1);
      let style = '';
      if (Math.hypot(nx, ny) < 0.22) style = 'now';
      else if (ny >= 0 && nx <= 0) style = 'catharsis';
      else if (ny >= 0 && nx > 0) style = 'drive';
      else if (ny < 0 && nx <= 0) style = 'tipsy';
      else style = 'calm';
      this.setStationEnergy(energy, style);
    }

    setBorderRectsProvider(fn) {
      this._borderRectsProvider = typeof fn === 'function' ? fn : null;
      this._pollBorderRects(true);
    }

    setBorderRects(rects) {
      this._borderRects = Array.isArray(rects) ? rects : [];
      this._lastBorderPollTs = nowMs();
    }

    setPlaying(bool) {
      this.playing = Boolean(bool);
    }

    setSpeaking(bool) {
      this.speaking = Boolean(bool);
    }

    // Legacy no-op (field is strictly pure monochrome black/white/silver-gray)
    setTintMood() {}

    setHover(x, y, active) {
      this.hover.x = Number(x) || -999;
      this.hover.y = Number(y) || -999;
      this.hover.active = Boolean(active);
      if (active && this.width > 0 && this.height > 0) {
        const nx = clamp(this.hover.x / this.width, 0, 1);
        const ny = clamp(1 - this.hover.y / this.height, 0, 1);
        if (this._kleinPtr.active) {
          this._kleinPtr.vx = clamp((nx - this._kleinPtr.x) * 24, -1.8, 1.8);
          this._kleinPtr.vy = clamp((ny - this._kleinPtr.y) * 24, -1.8, 1.8);
        }
        this._kleinPtr.x = nx;
        this._kleinPtr.y = ny;
        this._kleinPtr.active = true;
        this._kleinPtr.str = 1.0;
      } else {
        this._kleinPtr.active = false;
      }
    }

    triggerRipple(cxNorm = 0, cyNorm = 0, { strength = 0.9, speed = 0.55, local = false } = {}) {
      if (isKleinGlMode(this.mode)) return;
      this.ripples.push({
        cxNorm: clamp(Number(cxNorm) || 0, -2, 2),
        cyNorm: clamp(Number(cyNorm) || 0, -2, 2),
        r: 0.02,
        strength: clamp(Number(strength) || 0.9, 0.2, 1.5),
        speed: clamp(Number(speed) || 0.55, 0.2, 1.2),
        local: Boolean(local),
      });
      if (this.ripples.length > 8) this.ripples.shift();
    }

    triggerClickRipple(px, py, w = this.width, h = this.height) {
      if (isKleinGlMode(this.mode)) return;
      if (!w || !h) return;
      const ns = Math.min(w, h) * 0.48;
      if (ns <= 0) return;
      this.triggerRipple((px - w * 0.5) / ns, (py - h * 0.34) / ns, {
        strength: 1.15,
        speed: 0.65,
        local: true,
      });
      const glyphs = isOceanMode(this.mode) ? ['°', '·', '~', '✦', "'"] : ['✦', '*', '+', '·'];
      for (let i = 0; i < 10; i++) {
        const a = isOceanMode(this.mode)
          ? -Math.PI * 0.1 - Math.random() * Math.PI * 0.8 + (Math.random() - 0.5) * 0.55
          : (i / 10) * Math.PI * 2;
        const spd = isOceanMode(this.mode) ? 22 + Math.random() * 44 : 36 + Math.random() * 68;
        if (isOceanMode(this.mode)) {
          this._spawnOceanSpray(px, py, Math.cos(a) * spd, Math.sin(a) * spd - 12, i % 2 === 0, glyphs[i % glyphs.length]);
        } else {
          this.sparks.push({
            x: px,
            y: py,
            vx: Math.cos(a) * spd,
            vy: Math.sin(a) * spd,
            ch: glyphs[i % glyphs.length],
            life: 0,
            maxLife: 0.44 + Math.random() * 0.26,
          });
        }
      }
      if (this.sparks.length > 40) this.sparks.splice(0, this.sparks.length - 40);
    }

    _spawnOceanSpray(x, y, vx, vy, isKlein, ch) {
      this.oceanSprays.push({
        x,
        y,
        vx,
        vy,
        isKlein: Boolean(isKlein),
        ch: ch || (Math.random() < 0.45 ? '°' : Math.random() < 0.8 ? '·' : "'"),
        life: 0,
        maxLife: 0.48 + Math.random() * 0.45,
      });
      if (this.oceanSprays.length > 65) {
        this.oceanSprays.splice(0, this.oceanSprays.length - 65);
      }
    }

    // Retained compatibility hooks for geometry sync
    setSeamYs() {}
    setSoftMaskRects() {}
    setMaskRect() {}

    redraw() {
      if (!this._shouldRun()) return;
      this.resize();
      this._pollBorderRects(true);
      if (this.width <= 0 || this.height <= 0) return;
      this._renderFrame(0);
    }

    destroy() {
      this.destroyed = true;
      this._stopLoop();
      this._borderRectsProvider = null;
      this._borderRects = [];
      if (this._kleinGl) {
        this._kleinGl.destroy();
        this._kleinGl = null;
      }
      if (this._glCanvas && this._glCanvas.parentNode) {
        this._glCanvas.parentNode.removeChild(this._glCanvas);
      }
      this._glCanvas = null;
      if (this.canvas && this.canvas.style) {
        this.canvas.style.visibility = '';
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', this._onVisibility);
      }
      if (this._ro) {
        this._ro.disconnect();
        this._ro = null;
      }
    }

    _shouldRun() {
      return (
        !this.destroyed &&
        this.enabled &&
        !this.paused &&
        !this.suspended &&
        this.mode !== 'off' &&
        !isDocHidden() &&
        Boolean(this.canvas && this.ctx)
      );
    }

    _syncLoop() {
      if (!this._shouldRun()) {
        this._stopLoop();
        if (!this.enabled || this.paused || this.mode === 'off') this._clearToObsidian();
        return;
      }
      this.resize();
      if (this.width <= 0 || this.height <= 0) return;
      if (!this.rafId && typeof requestAnimationFrame === 'function') {
        this.lastFrameTs = nowMs();
        this.rafId = requestAnimationFrame(this._onFrame);
      }
    }

    _stopLoop() {
      if (this.rafId) {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
    }

    _clearToObsidian() {
      this._syncCanvasLayerVisibility(false);
      if (this._kleinGl && !this._kleinGl.destroyed && !this._kleinGl.lost) {
        this._kleinGl.clearToObsidian();
      }
      if (!this.ctx || !this.width || !this.height) return;
      this.ctx.fillStyle = '#0b0b0b';
      this.ctx.fillRect(0, 0, this.width, this.height);
    }

    _pollBorderRects(force = false) {
      if (!force || !this._borderRectsProvider) return;
      this._lastBorderPollTs = nowMs();
      try {
        const res = this._borderRectsProvider();
        this._borderRects = Array.isArray(res) ? res : [];
      } catch {
        this._borderRects = [];
      }
    }

    _distToBorderEdge(px, py) {
      const rects = this._borderRects;
      const len = rects.length;
      if (!len) return 999;
      let minD = 999;
      for (let i = 0; i < len; i++) {
        const r = rects[i];
        if (px >= r.x - 16 && px <= r.x + r.w + 16 && py >= r.y - 16 && py <= r.y + r.h + 16) {
          const dTop = Math.abs(py - r.y);
          const dBot = Math.abs(py - (r.y + r.h));
          const dLeft = Math.abs(px - r.x);
          const dRight = Math.abs(px - (r.x + r.w));
          const d = Math.min(dTop, dBot, dLeft, dRight);
          if (d < minD) minD = d;
        }
      }
      return minD;
    }

    _fireLightningBolt(cols, rows) {
      this.boltCells.clear();
      let c = Math.round(cols * (0.22 + Math.random() * 0.56));
      this.boltOriginCol = c;
      const maxRow = Math.round(rows * 0.72);
      for (let r = 1; r <= maxRow; r++) {
        const step = Math.random() < 0.38 ? (Math.random() < 0.5 ? -1 : 1) : 0;
        const ch = step < 0 ? '/' : step > 0 ? '\\' : '|';
        c = Math.max(3, Math.min(cols - 4, c + step));
        this.boltCells.set(`${c},${r}`, ch);
        if (Math.random() < 0.14 && r > 5 && r < maxRow - 4) {
          const dir = Math.random() < 0.5 ? -1 : 1;
          this.boltCells.set(`${c + dir},${r + 1}`, dir < 0 ? '/' : '\\');
        }
      }
      this.boltTTL = 0.16;
      this.flashPhaseTime = 0;
      this.flashEnergy = 1.0;
    }

    _stepLightning(dt, cols, rows) {
      if (this.mode !== 'storm') {
        this.flashEnergy *= 0.84;
        this.boltTTL = 0;
        this.boltCells.clear();
        return;
      }
      this.boltCooldown -= dt;
      if (this.boltCooldown <= 0) {
        this._fireLightningBolt(cols, rows);
        this.boltCooldown = 2.8 + Math.random() * 2.4;
      }
      if (this.boltTTL > 0) {
        this.boltTTL = Math.max(0, this.boltTTL - dt);
        if (this.boltTTL === 0) this.boltCells.clear();
      }
      if (this.flashPhaseTime >= 0) {
        this.flashPhaseTime += dt;
        const ft = this.flashPhaseTime;
        if (ft < 0.095) this.flashEnergy = 1.0 - (ft / 0.095) * 0.52;
        else if (ft < 0.145) this.flashEnergy = 0.48 + ((ft - 0.095) / 0.05) * 0.44;
        else if (ft < 0.28) this.flashEnergy = 0.92 * Math.pow(1 - (ft - 0.145) / 0.135, 1.7);
        else {
          this.flashEnergy = 0;
          this.flashPhaseTime = -1;
        }
      }
    }

    _isActiveCadence() {
      if (this.playing || this.speaking) return true;
      if (isKleinGlMode(this.mode) && (this._kleinPtr.active || this._kleinPtr.str > 0.02)) return true;
      if (this.ripples.length > 0 || this.sparks.length > 0 || this.oceanSprays.length > 0 || this.hover.active) return true;
      if (Math.abs(this.stationEnergy - this.currentEnergy) > 0.006) return true;
      if (this.flashEnergy > 0.01 || this.boltTTL > 0) return true;
      return false;
    }

    _onFrame(ts) {
      this.rafId = null;
      if (!this._shouldRun()) return;
      const now = Number.isFinite(ts) ? ts : nowMs();
      const kleinCadenceMs = this._isMobileGpu ? KLEIN_MOBILE_FRAME_INTERVAL_MS : KLEIN_FRAME_INTERVAL_MS;
      const activeInterval = isKleinGlMode(this.mode) && this._kleinGl && !this._kleinGl.lost
        ? kleinCadenceMs
        : FRAME_INTERVAL_MS;
      const targetInterval = this._isActiveCadence() ? activeInterval : PAUSED_FRAME_INTERVAL_MS;
      const elapsed = now - this.lastFrameTs;
      if (elapsed >= targetInterval - 2) {
        const dt = Math.min(0.12, Math.max(0.008, elapsed / 1000));
        this.lastFrameTs = now;
        this._renderFrame(dt);
      }
      if (this._shouldRun() && typeof requestAnimationFrame === 'function') {
        this.rafId = requestAnimationFrame(this._onFrame);
      }
    }

    _renderKleinGlFrame(dt, time, fp) {
      const glEngine = this._ensureKleinGl();
      if (!glEngine) {
        this._syncCanvasLayerVisibility(false);
        this._renderOceanFrame(dt, time, fp, { forceCross: this.mode === 'klein_dual' });
        return;
      }
      if (glEngine.lost || (typeof glEngine.gl?.isContextLost === 'function' && glEngine.gl.isContextLost())) {
        return;
      }

      const Ctor = this._resolveKleinGlCtor();
      const preset = Ctor && typeof Ctor.getPreset === 'function'
        ? Ctor.getPreset(this.mode)
        : {
            schemeStyle: 0.0,
            renderMode: 0,
            waveMode: 0,
            swell: 1.18,
            foamAmt: 1.05,
            kleinSat: 0.88,
            quietStrength: 0.56,
            lumaCap: 0.46,
            exposure: { 1: 0.38, 2: 0.56, 3: 0.76 },
            pixelated: true,
          };

      this._syncCanvasLayerVisibility(true, Boolean(preset.pixelated));
      glEngine.resize(this.width, this.height);

      const safeDt = dt > 0 ? Math.min(0.06, dt) : 0;
      const speedMul = this.playing ? 0.76 + this.currentEnergy * 0.50 : 0.16;
      if (safeDt > 0) {
        this._kleinSimTime += safeDt * speedMul;
        const decay = Math.pow(0.88, safeDt * 60);
        this._kleinPtr.vx *= decay;
        this._kleinPtr.vy *= decay;
        if (!this._kleinPtr.active) {
          this._kleinPtr.str *= Math.pow(0.84, safeDt * 60);
          if (this._kleinPtr.str < 0.005) this._kleinPtr.str = 0;
        }
      }
      this._kleinFrameCount += 1;

      const loopPhase = (this._kleinSimTime / 12.0) % 1.0;
      const beat = this.playing
        ? Math.pow(0.5 + 0.5 * Math.sin(this._kleinSimTime * (3.0 + this.currentEnergy * 2.0)), 2.2) *
          (0.35 + this.currentEnergy * 0.65)
        : 0;
      const exposure =
        (preset.exposure && preset.exposure[this.intensity]) ||
        (preset.exposure && preset.exposure[2]) ||
        0.56;
      const duck = this.speaking ? 0.62 : 1.0;

      const renderStartMs = this._isMobileGpu ? nowMs() : 0;
      glEngine.render({
        t: loopPhase,
        swell: preset.swell,
        foamAmt: preset.foamAmt,
        kleinSat: preset.kleinSat,
        ptrX: this._kleinPtr.x,
        ptrY: this._kleinPtr.y,
        ptrVx: this._kleinPtr.vx,
        ptrVy: this._kleinPtr.vy,
        ptrStr: this._kleinPtr.str,
        beat,
        schemeStyle: preset.schemeStyle,
        waveMode: preset.waveMode,
        renderMode: preset.renderMode,
        exposure,
        quietStrength: preset.quietStrength,
        duck,
        lumaCap: preset.lumaCap,
        frame: this._kleinFrameCount,
      });
      if (this._isMobileGpu && renderStartMs > 0) {
        const frameCostMs = nowMs() - renderStartMs;
        if (frameCostMs > 36) {
          this._kleinSlowFrames = (this._kleinSlowFrames || 0) + 1;
          if (this._kleinSlowFrames >= 8) {
            this._kleinGlFailed = true;
            try {
              this._kleinGl?.destroy?.();
            } catch {}
            this._kleinGl = null;
            this._syncCanvasLayerVisibility(false);
          }
        } else {
          this._kleinSlowFrames = 0;
        }
      }
    }

    _renderFrame(dt) {
      if (!this.ctx || this.width <= 0 || this.height <= 0) return;
      const fCtx = this.ctx;
      const w = this.width;
      const h = this.height;

      if (!this.enabled || this.mode === 'off') {
        this._clearToObsidian();
        return;
      }

      // Smooth morph across the 4 sculptural terrains driven by 1D station energy + clusterStyle
      if (dt > 0) {
        this.simTime += dt;
        const morphRate = Math.min(1, dt * 3.4);
        this.currentEnergy += (this.stationEnergy - this.currentEnergy) * morphRate;
        this.sceneW.tipsy += (this.targetSceneW.tipsy - this.sceneW.tipsy) * morphRate;
        this.sceneW.peace += (this.targetSceneW.peace - this.sceneW.peace) * morphRate;
        this.sceneW.drive += (this.targetSceneW.drive - this.sceneW.drive) * morphRate;
        this.sceneW.cath += (this.targetSceneW.cath - this.sceneW.cath) * morphRate;
      }

      const time = this.simTime;
      const fp = resolveFontPreset(this.fontKey);

      if (isKleinGlMode(this.mode)) {
        if (!this._kleinGl || this._kleinGl.lost) {
          fCtx.fillStyle = '#0b0b0b';
          fCtx.fillRect(0, 0, w, h);
        }
        this._renderKleinGlFrame(dt, time, fp);
        return;
      }

      this._syncCanvasLayerVisibility(false);
      fCtx.fillStyle = '#0b0b0b';
      fCtx.fillRect(0, 0, w, h);

      if (isOceanMode(this.mode)) {
        this._renderOceanFrame(dt, time, fp);
        return;
      }

      const cfg = STRENGTH_MAP[this.intensity] || STRENGTH_MAP[2];
      const cellW = 9.4;
      const cellH = 14.0;
      const cols = Math.max(10, Math.floor(w / cellW));
      const rows = Math.max(8, Math.floor(h / cellH));

      this._stepLightning(dt, cols, rows);

      // In-grid rain / storm / sleet map
      const rainCellMap = new Map();
      const hasRain = this.mode === 'rain' || this.mode === 'storm' || this.mode === 'sleet';
      if (hasRain) {
        const activeCount = this.mode === 'storm' ? this.rainStreaks.length : this.mode === 'sleet' ? 18 : 24;
        const spdMul = this.mode === 'storm' ? 1.42 : 0.90;
        for (let i = 0; i < activeCount; i++) {
          const rs = this.rainStreaks[i];
          if (dt > 0) {
            rs.row += rs.speed * spdMul * dt;
            rs.col -= rs.speed * spdMul * 0.22 * dt;
            if (rs.row - rs.len > rows) {
              rs.row = -Math.random() * 5;
              rs.col = Math.random() * (cols + 12);
            }
            if (rs.col < -3) rs.col = cols + 3;
          }
          const hc = Math.floor(rs.col);
          const hr = Math.floor(rs.row);
          for (let k = 0; k < rs.len; k++) {
            const cc = hc + Math.round(k * 0.25);
            const rr = hr - k;
            if (cc >= 0 && cc < cols && rr >= 0 && rr < rows) {
              rainCellMap.set(`${cc},${rr}`, { ch: rs.char, isHead: k === 0, fade: 1 - k / (rs.len + 1) });
            }
          }
        }
        for (const [k, sp] of this.rainSplashes.entries()) {
          sp.ttl -= dt;
          if (sp.ttl <= 0) this.rainSplashes.delete(k);
        }
      } else {
        this.rainSplashes.clear();
      }

      // Far-field snow map
      const farSnowMap = new Map();
      const hasSnow = this.mode === 'snow' || this.mode === 'sleet';
      if (hasSnow) {
        for (const fs of this.farSnow) {
          if (dt > 0) {
            fs.row += fs.speed * dt;
            fs.col += Math.sin(time * 0.6 + fs.row * 0.2) * 0.7 * dt;
            if (fs.row >= rows) {
              fs.row = 0;
              fs.col = Math.random() * cols;
            }
            if (fs.col < 0) fs.col = cols - 1;
            if (fs.col >= cols) fs.col = 0;
          }
          farSnowMap.set(`${Math.floor(fs.col)},${Math.floor(fs.row)}`, fs.ch);
        }
      }

      // Pure monochrome silver-gray radial depth wash centered in upper-middle zone
      const cx = w * 0.5;
      const cy = h * 0.34;
      const amb = fCtx.createRadialGradient(cx, cy, 18, cx, cy, Math.max(w, h) * 0.62);
      amb.addColorStop(0, `rgba(225, 228, 234, ${(cfg.ambAlpha + this.flashEnergy * 0.10).toFixed(3)})`);
      amb.addColorStop(0.55, `rgba(180, 185, 195, ${(cfg.ambAlpha * 0.30).toFixed(3)})`);
      amb.addColorStop(1, 'rgba(11, 11, 11, 0)');
      fCtx.fillStyle = amb;
      fCtx.fillRect(0, 0, w, h);

      // Step ripples
      for (let i = this.ripples.length - 1; i >= 0; i--) {
        const rp = this.ripples[i];
        rp.r += rp.speed * dt;
        rp.strength *= Math.pow(0.958, dt * 60);
        if (rp.strength < 0.03 || rp.r > 1.8) this.ripples.splice(i, 1);
      }

      const kT = this.sceneW.tipsy;
      const kP = this.sceneW.peace;
      const kD = this.sceneW.drive;
      const kC = this.sceneW.cath;

      const speed = this.playing ? 0.72 + this.currentEnergy * 0.78 : 0.25;
      const beatPulse = this.playing ? 1 + Math.sin(time * (2.6 + this.currentEnergy * 1.4)) * 0.055 : 1;
      const duck = this.speaking ? 0.70 : 1.0;
      const normScale = Math.max(120, Math.min(w, h) * 0.48);
      const hasBorderRects = this._borderRects.length > 0;

      fCtx.font = `400 ${fp.size}px ${fp.family}`;
      fCtx.textAlign = 'center';
      fCtx.textBaseline = 'middle';

      for (let r = 0; r < rows; r++) {
        const y = (r + 0.5) * cellH;
        const ny = (y - cy) / normScale;
        for (let c = 0; c < cols; c++) {
          const x = (c + 0.5) * cellW;
          const dx = x - cx;
          const key = `${c},${r}`;

          const boltChar = this.boltCells.get(key);
          if (boltChar) {
            fCtx.fillStyle = `rgba(255, 250, 244, ${Math.min(0.95, this.boltTTL * 10).toFixed(2)})`;
            fCtx.fillText(boltChar, x, y);
            continue;
          }

          const nx = dx / normScale;
          const dist = Math.hypot(nx, ny);
          const ang = Math.atan2(ny, nx);

          // 1) Moonlit sea horizon wave + moon halo
          const seaWave = Math.sin(nx * 4.0 + time * 0.95 * speed + Math.cos(ny * 3.0)) * 0.5 + 0.5;
          const horizon = Math.exp(-Math.pow((ny - 0.16 - Math.sin(nx * 2.1 + time * 0.55 * speed) * 0.14) * 2.0, 2));
          const moonD = Math.hypot(nx - 0.46, ny + 0.30);
          const moonHalo = Math.exp(-Math.pow((moonD - 0.20) * 8.5, 2)) * 0.82 + Math.exp(-moonD * 4.2) * 0.52;
          const imgTipsy = Math.min(1, horizon * (0.45 + seaWave * 0.55) + moonHalo * 0.72);

          // 2) Jagged mountain ridge + storm arc
          const ridgeY =
            -0.02 -
            Math.abs(Math.sin(nx * 2.7 + time * 0.85 * speed)) * 0.40 -
            Math.cos(nx * 6.0 - time * 1.3 * speed) * 0.13;
          const mountain = ny > ridgeY ? Math.exp(-(ny - ridgeY) * 2.6) : Math.exp(-(ridgeY - ny) * 12) * 0.65;
          const stormArc = Math.sin(dist * 12 - time * 2.8 * speed + ang * 2) * 0.5 + 0.5;
          const imgCath = Math.min(1, mountain * 0.78 + stormArc * 0.36 * Math.exp(-dist * 0.48));

          // 3) Tilted orbital twin rings + crisp grid pulse
          const rotX = nx * 0.88 - ny * 0.47;
          const rotY = nx * 0.47 + ny * 0.88;
          const ellipR = Math.hypot(rotX * 0.62, rotY * 1.44);
          const imgDrive = Math.min(
            1,
            (Math.exp(-Math.pow((ellipR - 0.52) * 9.0, 2)) + Math.exp(-Math.pow((ellipR - 0.80) * 10.5, 2)) * 0.80) *
              0.88 +
              ((Math.sin(nx * 8.0 + time * 0.75 * speed) * Math.cos(ny * 6.0 - time * 0.55 * speed)) * 0.5 + 0.5) * 0.24
          );

          // 4) Calm twin concentric water ripples
          const ripA = Math.sin(dist * 10 - time * 1.3 * speed) * 0.5 + 0.5;
          const r2 = Math.hypot(nx + 0.46, ny - 0.22);
          const ripB = Math.sin(r2 * 9 - time * 1.15 * speed + 2.0) * 0.5 + 0.5;
          const imgPeace = Math.min(
            1,
            Math.pow(ripA, 2.0) * 0.68 * Math.exp(-dist * 0.42) + Math.pow(ripB, 2.2) * 0.58 * Math.exp(-r2 * 0.50)
          );

          let baseVal = (imgTipsy * kT + imgCath * kC + imgDrive * kD + imgPeace * kP) * beatPulse;
          baseVal += Math.pow(Math.sin(dist * 7.2 - time * 1.35 * speed) * 0.5 + 0.5, 3) * 0.18 * Math.exp(-dist * 0.45);

          // Subtle mist band enrichment in fog mode (kept airy so foreground lyrics/tuner stay crisp)
          if (this.mode === 'fog') {
            const mistBand = Math.sin(r * 0.24 - time * 0.36 + Math.sin(c * 0.08 + time * 0.24) * 1.4) * 0.5 + 0.5;
            baseVal = Math.min(1, baseVal + Math.pow(mistBand, 2.6) * 0.13);
          }

          // Subtle border condensation near dynamic ASCII borders
          let nearBorder = 0;
          if (hasBorderRects) {
            const dEdge = this._distToBorderEdge(x, y);
            if (dEdge < 18) nearBorder = 1 - dEdge / 18;
          }

          let hoverBoost = 0;
          if (this.hover.active) {
            const hd = Math.hypot(x - this.hover.x, y - this.hover.y);
            if (hd < 82) hoverBoost = Math.exp(-(hd * hd) / 1800) * 0.30;
          }

          let rippleHit = 0;
          let localBurst = 0;
          for (const rp of this.ripples) {
            const rd = Math.hypot(nx - rp.cxNorm, ny - rp.cyNorm);
            const wave = Math.exp(-Math.pow((rd - rp.r) * (rp.local ? 14 : 10), 2)) * rp.strength;
            rippleHit += wave;
            if (rp.local) localBurst += wave;
          }

          const rainCell = rainCellMap.get(key);
          if (rainCell && rainCell.isHead && (baseVal > 0.52 || nearBorder > 0.55)) {
            this.rainSplashes.set(key, { ttl: 0.06, ch: Math.random() < 0.5 ? 'o' : '*' });
          }
          const splash = this.rainSplashes.get(key);
          if (splash) {
            fCtx.fillStyle = `rgba(236, 239, 244, ${(cfg.rainAlpha * 1.25).toFixed(2)})`;
            fCtx.fillText(splash.ch, x, y);
            continue;
          }
          if (rainCell) {
            const ra = cfg.rainAlpha * (0.55 + rainCell.fade * 0.55) + this.flashEnergy * 0.28;
            fCtx.fillStyle = `rgba(226, 232, 240, ${Math.min(0.82, ra).toFixed(2)})`;
            fCtx.fillText(rainCell.ch, x, y);
            continue;
          }

          let flashBoost = 0;
          if (this.flashEnergy > 0.01) {
            const bDist = Math.abs(c - this.boltOriginCol) / Math.max(1, cols * 0.42);
            flashBoost = this.flashEnergy * (0.34 + Math.exp(-bDist * bDist * 1.6) * 0.64);
          }

          const val = Math.min(1, (baseVal + nearBorder * 0.14 + rippleHit * 0.8 + hoverBoost) * duck + flashBoost);
          const minThreshold = this.mode === 'fog' ? 0.19 : 0.15;
          if (val < minThreshold) {
            const farCh = farSnowMap.get(key);
            if (farCh) {
              fCtx.fillStyle = `rgba(232, 236, 242, ${(cfg.snowAlpha * 0.65).toFixed(2)})`;
              fCtx.fillText(farCh, x, y);
            }
            continue;
          }

          const gIdx = Math.min(
            this.mode === 'fog' ? GLYPHS.length - 3 : GLYPHS.length - 1,
            Math.floor(val * GLYPHS.length)
          );
          const chGlyph = GLYPHS[gIdx];
          if (chGlyph === ' ') continue;

          // Strictly monochrome silver-gray -> chalk-white sculptural field
          const hi = Math.min(1, flashBoost * 1.1 + localBurst * 0.65 + hoverBoost * 0.45 + nearBorder * 0.25);
          const cr = Math.round(212 + (246 - 212) * hi);
          const cg = Math.round(216 + (248 - 216) * hi);
          const cb = Math.round(222 + (250 - 222) * hi);

          const fogMul = this.mode === 'fog' ? 0.78 : 1.0;
          const fieldAlpha = Math.min(cfg.maxFieldAlpha * fogMul, (0.04 + (val - 0.14) * 0.26) * cfg.alphaMul * fogMul);
          const alpha = Math.min(0.82, fieldAlpha + flashBoost * 0.35);
          fCtx.fillStyle = `rgba(${cr}, ${cg}, ${cb}, ${alpha.toFixed(3)})`;
          fCtx.fillText(chGlyph, x, y);
        }
      }

      // Layer 3: Fog ribbons / Near-field ✦ Snow / Clear Stars / Click Sparks
      fCtx.save();
      fCtx.globalCompositeOperation = 'lighter';

      if (this.mode === 'fog') {
        fCtx.font = `400 ${fp.size}px ${fp.family}`;
        for (const fb of this.fogBands) {
          if (dt > 0) {
            fb.x += fb.speed * dt;
            if (fb.x > 1.25) fb.x = -0.25;
            if (fb.x < -0.25) fb.x = 1.25;
          }
          const a = cfg.fogAlpha * (0.45 + 0.35 * Math.sin(time * 0.65 + fb.y * 8));
          fCtx.fillStyle = `rgba(216, 220, 226, ${a.toFixed(2)})`;
          fCtx.fillText(fb.text, fb.x * w, fb.y * h);
        }
      } else if (hasSnow) {
        const count = this.mode === 'sleet' ? 16 : this.nearSnow.length;
        for (let i = 0; i < count; i++) {
          const fl = this.nearSnow[i];
          if (dt > 0) {
            fl.y += fl.speed * dt;
            fl.x += Math.sin(time * 0.85 + fl.phase) * 0.016 * dt;
            if (fl.y > 1.03) {
              fl.y = -0.02;
              fl.x = Math.random();
            }
            if (fl.x < 0) fl.x = 1;
            if (fl.x > 1) fl.x = 0;
          }
          const a = cfg.snowAlpha * (0.55 + 0.45 * (Math.sin(time * 1.8 + fl.phase) * 0.5 + 0.5));
          fCtx.fillStyle = `rgba(242, 244, 248, ${a.toFixed(2)})`;
          if (fl.isStar) {
            fCtx.font = `400 ${Math.round(9 + fl.size * 2.5)}px ${fp.family}`;
            fCtx.fillText('✦', fl.x * w, fl.y * h);
          } else {
            fCtx.beginPath();
            fCtx.arc(fl.x * w, fl.y * h, fl.size * 1.15, 0, Math.PI * 2);
            fCtx.fill();
          }
        }
      } else if (this.mode === 'clear') {
        for (const s of this.clearStars) {
          const a = cfg.starAlpha * (0.35 + 0.65 * (Math.sin(time * 1.8 + s.phase) * 0.5 + 0.5));
          fCtx.fillStyle = `rgba(240, 242, 248, ${a.toFixed(2)})`;
          if (s.isStar) {
            fCtx.font = `400 ${Math.max(10, fp.size - 1)}px ${fp.family}`;
            fCtx.fillText('✦', s.x * w, s.y * h);
          } else {
            fCtx.beginPath();
            fCtx.arc(s.x * w, s.y * h, 1.05, 0, Math.PI * 2);
            fCtx.fill();
          }
        }
      }

      // Monochrome click sparks
      fCtx.font = `400 ${Math.max(10, fp.size - 1)}px ${fp.family}`;
      for (let i = this.sparks.length - 1; i >= 0; i--) {
        const sp = this.sparks[i];
        sp.life += dt;
        if (sp.life >= sp.maxLife) {
          this.sparks.splice(i, 1);
          continue;
        }
        sp.x += sp.vx * dt;
        sp.y += sp.vy * dt;
        sp.vx *= 0.93;
        sp.vy *= 0.93;
        const a = (1 - sp.life / sp.maxLife) * 0.72;
        fCtx.fillStyle = `rgba(245, 247, 250, ${a.toFixed(2)})`;
        fCtx.fillText(sp.ch, sp.x, sp.y);
      }

      fCtx.restore();
    }

    _computeOceanTextQuiet(xn, yn) {
      // Smoothly attenuate waves behind top utility bar, lyrics/album, tuner/deck center, hotline,
      // and softly feather canvas outer perimeter so waves never hard-clip past the ASCII chassis edge
      const padX = Math.min(0.055, 22 / Math.max(240, this.width));
      const padY = Math.min(0.045, 22 / Math.max(240, this.height));
      const edgeFade =
        smoothstep(0.004, padX, xn) *
        (1 - smoothstep(1 - padX, 0.996, xn)) *
        smoothstep(0.004, padY, yn) *
        (1 - smoothstep(1 - padY, 0.996, yn));

      let quiet = edgeFade;
      // Top utility bar ([SLIM] [MINI] [PLAN] [Chris404] & city weather)
      const topIn = 1 - smoothstep(0.075, 0.125, yn);
      quiet *= 1 - 0.38 * topIn;

      if (this.height >= 420) {
        // Lyrics + ALBUM zone (upper-right band on desktop, upper-middle on narrow screens)
        const xStart = this.width < 460 ? 0.14 : 0.28;
        const xIn = smoothstep(xStart, xStart + 0.10, xn) * (1 - smoothstep(0.88, 0.96, xn));
        const yIn = smoothstep(0.12, 0.20, yn) * (1 - smoothstep(0.45, 0.53, yn));
        quiet *= 1 - 0.48 * xIn * yIn;

        // Tuner & transport control center zone (keeps station labels & [>] controls crisp)
        const txIn = smoothstep(0.14, 0.24, xn) * (1 - smoothstep(0.78, 0.90, xn));
        const tyIn = smoothstep(0.46, 0.54, yn) * (1 - smoothstep(0.68, 0.76, yn));
        quiet *= 1 - 0.34 * txIn * tyIn;
      }
      // Subtle relief along bottom hotline input row
      const hotIn = smoothstep(0.86, 0.92, yn) * (1 - smoothstep(0.95, 0.99, yn));
      quiet *= 1 - 0.36 * hotIn;
      return quiet;
    }

    _evalOceanTide(xn, yn, t, speed, beatPulse) {
      const depth = Math.pow(Math.max(0.05, yn), 0.72);
      const yWarp = yn * (3.2 + (1 - yn) * 3.8);
      const xWarp = (xn - 0.5) * (1.8 + (1 - yn) * 1.4);

      const p1 = yWarp * 2.55 - t * 1.05 * speed + Math.sin(xWarp * 2.2 + t * 0.42 * speed) * 0.85;
      const w1 = Math.sin(p1) + 0.30 * Math.sin(p1 * 2.0 - 0.6);

      const p2 = xWarp * 3.4 + yWarp * 1.65 - t * 0.78 * speed;
      const w2 = Math.sin(p2) * 0.48 + Math.cos(p2 * 1.7 + t * 0.35 * speed) * 0.20;

      const mod = oceanNoise(xn * 5.5 - t * 0.18 * speed, yn * 5.0 - t * 0.26 * speed);
      const raw = (w1 * 0.66 + w2 * 0.34) * (0.55 + mod * 0.65);

      const heightVal = clamp(raw * 0.42 + 0.38, 0, 1);
      const peakLift = clamp((raw - 0.34) / 0.60, 0, 1);
      const steep = clamp(Math.cos(p1 - 0.55) * 0.5 + 0.5, 0, 1);
      const foam = Math.min(1, Math.pow(peakLift, 1.3) * (0.50 + steep * 0.72) * (0.65 + depth * 0.45));

      const quiet = this._computeOceanTextQuiet(xn, yn);
      return {
        val: heightVal * (0.68 + depth * 0.42) * beatPulse * quiet,
        foam: foam * beatPulse * quiet,
        quiet,
      };
    }

    _evalOceanCross(xn, yn, t, speed, beatPulse, nearBorder, hasBorderRects) {
      const d1 = (xn * 0.72 + yn * 1.05) * 8.2 - t * 1.22 * speed;
      const d2 = (-xn * 0.58 + yn * 1.12) * 7.6 - t * 0.92 * speed;
      const s1 = Math.sin(d1) + 0.28 * Math.sin(d1 * 2.0 - 0.55);
      const s2 = Math.sin(d2) + 0.22 * Math.sin(d2 * 2.0 - 0.4);

      const sum = (s1 + s2) * 0.5;
      const collide = Math.max(0, s1) * Math.max(0, s2);
      const n = oceanNoise(xn * 7.5 + t * 0.22 * speed, yn * 6.5 - t * 0.30 * speed);

      const quiet = this._computeOceanTextQuiet(xn, yn);
      let seamFoam = 0;
      if (hasBorderRects) {
        if (nearBorder > 0.05) {
          seamFoam = nearBorder * Math.max(0, sum + 0.38) * 0.54;
        }
      } else {
        const seamDist = Math.min(Math.abs(yn - 0.75), Math.abs(yn - 0.16));
        if (seamDist < 0.045) {
          seamFoam = (1 - seamDist / 0.045) * Math.max(0, sum + 0.35) * 0.52;
        }
      }

      const body = clamp((sum * 0.38 + 0.30) * (0.55 + n * 0.65), 0, 1);
      const foam = Math.min(1, collide * 0.92 * (0.55 + n * 0.7) * quiet + seamFoam * (0.55 + 0.45 * quiet));
      return {
        val: body * beatPulse * quiet,
        foam: foam * beatPulse,
        quiet,
      };
    }

    _renderOceanFrame(dt, time, fp, opts = {}) {
      const fCtx = this.ctx;
      const w = this.width;
      const h = this.height;
      const isCross = Boolean(opts.forceCross) || this.mode === 'ocean_cross';
      const modeTable = isCross ? OCEAN_STRENGTH_MAP.ocean_cross : OCEAN_STRENGTH_MAP.ocean_tide;
      const cfg = modeTable[this.intensity] || modeTable[2];

      // Subtle monochrome silver depth wash (matching existing Obsidian darkroom, zero muddy blue fill)
      const cx = w * 0.55;
      const cy = h * 0.38;
      const amb = fCtx.createRadialGradient(cx, cy, 16, cx, cy, Math.max(w, h) * 0.68);
      amb.addColorStop(0, `rgba(220, 226, 236, ${(0.032 * cfg.mul).toFixed(3)})`);
      amb.addColorStop(1, 'rgba(11, 11, 11, 0)');
      fCtx.fillStyle = amb;
      fCtx.fillRect(0, 0, w, h);

      // Step shared click / track-change ripples
      if (dt > 0) {
        for (let i = this.ripples.length - 1; i >= 0; i--) {
          const rp = this.ripples[i];
          rp.r += rp.speed * dt;
          rp.strength *= Math.pow(0.955, dt * 60);
          if (rp.strength < 0.03 || rp.r > 1.8) this.ripples.splice(i, 1);
        }
      }

      const cellW = 8.8;
      const cellH = 13.2;
      const cols = Math.max(10, Math.floor(w / cellW));
      const rows = Math.max(8, Math.floor(h / cellH));
      const normScale = Math.max(120, Math.min(w, h) * 0.48);
      const centerNormX = w * 0.5;
      const centerNormY = h * 0.34;
      const hasBorderRects = this._borderRects.length > 0;

      const speed = this.playing ? 0.68 + this.currentEnergy * 0.76 : 0.24;
      const beatPulse = this.playing ? 1 + Math.sin(time * (2.4 + this.currentEnergy * 1.4)) * 0.04 : 1;
      const duck = this.speaking ? 0.68 : 1.0;
      const shimmerTick = Math.floor(time * (this.playing ? 4.2 : 1.8));

      fCtx.font = `400 ${fp.size}px ${fp.family}`;
      fCtx.textAlign = 'center';
      fCtx.textBaseline = 'middle';

      for (let r = 0; r < rows; r++) {
        const y = (r + 0.5) * cellH;
        const yn = y / h;
        const ny = (y - centerNormY) / normScale;
        for (let c = 0; c < cols; c++) {
          const x = (c + 0.5) * cellW;
          const xn = x / w;
          const nx = (x - centerNormX) / normScale;

          let nearBorder = 0;
          if (isCross && hasBorderRects) {
            const dEdge = this._distToBorderEdge(x, y);
            if (dEdge < 18) nearBorder = 1 - dEdge / 18;
          }

          const sample = isCross
            ? this._evalOceanCross(xn, yn, time, speed, beatPulse, nearBorder, hasBorderRects)
            : this._evalOceanTide(xn, yn, time, speed, beatPulse);

          let hitBoost = 0;
          if (this.hover.active) {
            const hd = Math.hypot((x - this.hover.x) * 0.85, (y - this.hover.y) * 1.15);
            if (hd < 68) hitBoost = Math.max(hitBoost, (1 - hd / 68) * 0.62);
          }
          for (const rp of this.ripples) {
            const rd = Math.hypot((nx - rp.cxNorm) * 0.78, (ny - rp.cyNorm) * 1.25);
            const ring = Math.exp(-Math.pow((rd - rp.r) * (rp.local ? 13 : 9.5), 2)) * rp.strength;
            hitBoost = Math.max(hitBoost, ring * 0.95);
          }

          const totalVal = Math.min(1, sample.val + sample.foam * 0.32 + hitBoost * 0.45);
          if (totalVal < 0.14 && sample.foam < 0.12 && hitBoost < 0.15) continue;

          const hRand = oceanHash(c, r, shimmerTick);
          const hStatic = oceanHash(c, r, 1);

          // 1) Fixed Klein-blue micro-foam accents ONLY on sharpest breaking crest tips & ripples (~5%)
          const isKleinCrest =
            (sample.foam > 0.52 && hRand > 0.62) ||
            (sample.foam > 0.72 && hStatic > 0.42) ||
            hitBoost > 0.34;

          if (isKleinCrest) {
            const foamStrength = Math.max(sample.foam, hitBoost);
            const ch =
              hRand > 0.92
                ? '✦'
                : hRand > 0.76
                  ? '°'
                  : hRand > 0.58
                    ? '·'
                    : foamStrength > 0.72
                      ? '≈'
                      : '~';

            const tipHi = Math.min(1, Math.max(0, (foamStrength - 0.35) * 1.3));
            const cr = Math.round(46 + tipHi * 40);
            const cg = Math.round(108 + tipHi * 48);
            const cb = 248;
            // Keep decorative Klein-blue foam clearly subordinate (<= 0.58) to 100% UI signal accents
            const quietScale = 0.52 + 0.48 * sample.quiet;
            const alpha = Math.min(0.58, (0.22 + foamStrength * 0.34) * cfg.blueMul * duck * quietScale);
            fCtx.fillStyle = `rgba(${cr}, ${cg}, ${cb}, ${alpha.toFixed(3)})`;
            fCtx.fillText(ch, x, y);

            // Only emit spontaneous airborne crest spray while actively playing (keeps idle at 4 FPS)
            if (this.playing && sample.foam > 0.68 && Math.random() < 0.004 * cfg.blueMul) {
              this._spawnOceanSpray(x, y - 2, 10 + Math.random() * 18, -12 - Math.random() * 16, Math.random() < 0.75);
            }
            continue;
          }

          // 2) Crisp silver-white breaking foam shoulder framing the Klein-blue tips
          if (sample.foam > 0.30) {
            const ch = sample.foam > 0.55 ? (hStatic > 0.5 ? '≈' : '*') : hStatic > 0.5 ? '~' : '°';
            const alpha = Math.min(cfg.fieldMax * 1.28, (0.11 + sample.foam * 0.22) * cfg.mul) * duck;
            fCtx.fillStyle = `rgba(228, 234, 244, ${alpha.toFixed(3)})`;
            fCtx.fillText(ch, x, y);
            continue;
          }

          // 3) Full-screen monochrome sculptural ASCII ocean body
          const gIdx = Math.min(OCEAN_BODY_GLYPHS.length - 1, Math.floor(totalVal * OCEAN_BODY_GLYPHS.length));
          const ch = OCEAN_BODY_GLYPHS[gIdx];
          if (ch === ' ') continue;

          const hi = Math.min(1, hitBoost * 0.7 + sample.foam * 0.5 + nearBorder * 0.22);
          const cr = Math.round(208 + (244 - 208) * hi);
          const cg = Math.round(214 + (248 - 214) * hi);
          const cb = Math.round(224 + (252 - 224) * hi);
          const alpha = Math.min(cfg.fieldMax, (0.045 + (totalVal - 0.12) * 0.25) * cfg.mul) * duck;
          fCtx.fillStyle = `rgba(${cr}, ${cg}, ${cb}, ${alpha.toFixed(3)})`;
          fCtx.fillText(ch, x, y);
        }
      }

      // Layer 2: Airborne Klein-blue & silver ASCII spray sparks
      if (this.oceanSprays.length > 0) {
        fCtx.save();
        fCtx.globalCompositeOperation = 'lighter';
        fCtx.font = `400 ${Math.max(10, fp.size - 1)}px ${fp.family}`;
        for (let i = this.oceanSprays.length - 1; i >= 0; i--) {
          const sp = this.oceanSprays[i];
          if (dt > 0) {
            sp.life += dt;
            if (sp.life >= sp.maxLife) {
              this.oceanSprays.splice(i, 1);
              continue;
            }
            sp.x += sp.vx * dt;
            sp.y += sp.vy * dt;
            sp.vy += 28 * dt;
            sp.vx *= Math.pow(0.96, dt * 60);
          }
          const k = Math.max(0, 1 - sp.life / sp.maxLife);
          const alpha = k * (sp.isKlein ? 0.58 * cfg.blueMul : 0.46 * cfg.mul) * duck;
          fCtx.fillStyle = sp.isKlein
            ? `rgba(68, 134, 248, ${Math.min(0.60, alpha).toFixed(3)})`
            : `rgba(232, 238, 248, ${Math.min(0.55, alpha).toFixed(3)})`;
          fCtx.fillText(sp.ch, sp.x, sp.y);
        }
        fCtx.restore();
      }
    }
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = WeatherFxEngine;
  }
  if (globalScope) {
    globalScope.WeatherFxEngine = WeatherFxEngine;
  }
})(typeof window !== 'undefined' ? window : globalThis);
