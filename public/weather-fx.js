/**
 * [INPUT]: 依赖页面 #fullWeatherCanvas、主控下发的实况天气类型、情绪盘坐标 (x,y)、播放/播报状态与鼠标交互坐标
 * [OUTPUT]: 提供 window.WeatherFxEngine（含静态方法 normalizeKind 及单画布场融合动态字符背景与实况天气渲染器）
 * [POS]: 暗曜石单画布场融合背景引擎，将四象限情绪流体、情绪低饱和微染、鼠标微光涟漪与实况雨雪雷雾星轨融于同一字符网格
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
    'off',
  ]);

  const GLYPHS = '  .:;-~=+*#%@';
  const MONO_FONT = '"Maple Mono CN", "Geist Mono", "JetBrainsMonoNL NF", Consolas, monospace';
  const FRAME_INTERVAL_MS = 33; // ~30fps cap for calm all-day CPU

  // Intensity levels 1 (克制底纹) / 2 (均衡氛围) / 3 (浓郁原版)
  const STRENGTH_MAP = {
    1: { alphaMul: 0.44, ambAlpha: 0.065, rainAlpha: 0.24, snowAlpha: 0.28, fogAlpha: 0.24 },
    2: { alphaMul: 0.56, ambAlpha: 0.082, rainAlpha: 0.30, snowAlpha: 0.36, fogAlpha: 0.30 },
    3: { alphaMul: 0.84, ambAlpha: 0.115, rainAlpha: 0.46, snowAlpha: 0.50, fogAlpha: 0.42 },
  };

  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
  }

  function nowMs() {
    return typeof performance !== 'undefined' ? performance.now() : Date.now();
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
    if (k === 'storm') return 'storm';
    if (k === 'rain' || k === 'drizzle') return 'rain';
    if (k === 'snow') return 'snow';
    if (k === 'sleet') return 'sleet';
    if (k === 'clear' || k === 'clear_night' || k === 'clear_day') return 'clear';
    return 'fog';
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
      this.destroyed = false;

      this.kind = WeatherFxEngine.normalizeKind(opts.kind || 'fog');
      this.mode = resolveFieldWeatherMode(this.kind);
      this.intensity = clamp(Math.round(Number(opts.intensity) || 2), 1, 3);
      this.tintMood = opts.tintMood !== false;

      this.playing = false;
      this.speaking = false;
      this.moodX = 0;
      this.moodY = 0;
      this.rx = 0;
      this.ry = 0;
      this.vx = 0;
      this.vy = 0;

      this.hover = { x: -999, y: -999, active: false };
      this.ripples = [];
      this.sparks = [];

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
        text: ['~ ~ ~  ·  ~ ~ ~', '· ·  ---  · ·', '~~~  ---  ~~~', '· - ~ ~ - ·', '--  ···  --'][i % 5],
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
          this._renderFrame(0);
        });
        this._ro.observe(this.canvas);
      }

      this.resize();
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
        return true;
      }
      return false;
    }

    setWeather(kindOrText) {
      const normalized = WeatherFxEngine.normalizeKind(kindOrText);
      const nextMode = resolveFieldWeatherMode(normalized);
      const changed = normalized !== this.kind || nextMode !== this.mode;
      this.kind = normalized;
      this.mode = nextMode;
      if (nextMode === 'storm' && changed && this.width > 0 && this.height > 0) {
        this._fireLightningBolt(Math.max(10, Math.floor(this.width / 10)), Math.max(10, Math.floor(this.height / 14.2)));
        this.boltCooldown = 2.8;
      }
      this._syncLoop();
    }

    setIntensity(level) {
      const n = Math.round(Number(level));
      this.intensity = n === 1 || n === 3 ? n : 2;
      if (!this.rafId) this._renderFrame(0);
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

    setMood(x, y) {
      this.moodX = clamp(Number(x) || 0, -1, 1);
      this.moodY = clamp(Number(y) || 0, -1, 1);
    }

    setPlaying(bool) {
      this.playing = Boolean(bool);
    }

    setSpeaking(bool) {
      this.speaking = Boolean(bool);
    }

    setTintMood(bool) {
      this.tintMood = Boolean(bool);
    }

    setHover(x, y, active) {
      this.hover.x = Number(x) || -999;
      this.hover.y = Number(y) || -999;
      this.hover.active = Boolean(active);
    }

    triggerRipple(cxNorm = 0, cyNorm = 0, { strength = 0.9, speed = 0.55, local = false } = {}) {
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
      if (!w || !h) return;
      const ns = Math.min(w, h) * 0.48;
      if (ns <= 0) return;
      this.triggerRipple((px - w * 0.5) / ns, (py - h * 0.28) / ns, {
        strength: 1.15,
        speed: 0.65,
        local: true,
      });
      const glyphs = ['✦', '*', '+', '·'];
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * Math.PI * 2;
        const spd = 36 + Math.random() * 68;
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
      if (this.sparks.length > 40) this.sparks.splice(0, this.sparks.length - 40);
    }

    // Retained as clean no-op compatibility hooks for app.js geometry sync
    setSeamYs() {}
    setSoftMaskRects() {}
    setMaskRect() {}

    redraw() {
      if (!this._shouldRun()) return;
      this.resize();
      if (this.width <= 0 || this.height <= 0) return;
      this._renderFrame(0);
    }

    destroy() {
      this.destroyed = true;
      this._stopLoop();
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
        this.mode !== 'off' &&
        !isDocHidden() &&
        Boolean(this.canvas && this.ctx)
      );
    }

    _syncLoop() {
      if (!this._shouldRun()) {
        this._stopLoop();
        if (!this.enabled || this.mode === 'off') this._clearToObsidian();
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
      if (!this.ctx || !this.width || !this.height) return;
      this.ctx.fillStyle = '#0b0b0b';
      this.ctx.fillRect(0, 0, this.width, this.height);
    }

    _computeMoodRGB(x, y) {
      if (!this.tintMood) return [218, 212, 204];
      const wTL = Math.max(0, -x) * Math.max(0, y) + (x < 0 && y > 0 ? 0.2 : 0);
      const wTR = Math.max(0, x) * Math.max(0, y) + (x > 0 && y > 0 ? 0.2 : 0);
      const wBL = Math.max(0, -x) * Math.max(0, -y) + (x < 0 && y < 0 ? 0.2 : 0);
      const wBR = Math.max(0, x) * Math.max(0, -y) + (x > 0 && y < 0 ? 0.2 : 0);
      const c = 0.28;
      const s = wTL + wTR + wBL + wBR + c;
      let r = (wTL * 226 + wTR * 144 + wBL * 232 + wBR * 188 + c * 214) / s;
      let g = (wTL * 116 + wTR * 176 + wBL * 164 + wBR * 198 + c * 204) / s;
      let b = (wTL * 98 + wTR * 220 + wBL * 108 + wBR * 210 + c * 192) / s;
      if (this.mode === 'snow' || this.mode === 'sleet') {
        r = r * 0.72 + 226 * 0.28;
        g = g * 0.72 + 218 * 0.28;
        b = b * 0.72 + 206 * 0.28;
      }
      return [Math.round(r), Math.round(g), Math.round(b)];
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

    _onFrame(ts) {
      this.rafId = null;
      if (!this._shouldRun()) return;
      const now = Number.isFinite(ts) ? ts : nowMs();
      const elapsed = now - this.lastFrameTs;
      if (elapsed >= FRAME_INTERVAL_MS - 2) {
        const dt = Math.min(0.06, Math.max(0.008, elapsed / 1000));
        this.lastFrameTs = now;
        this._renderFrame(dt);
      }
      if (this._shouldRun() && typeof requestAnimationFrame === 'function') {
        this.rafId = requestAnimationFrame(this._onFrame);
      }
    }

    _renderFrame(dt) {
      if (!this.ctx || this.width <= 0 || this.height <= 0) return;
      const fCtx = this.ctx;
      const w = this.width;
      const h = this.height;

      fCtx.fillStyle = '#0b0b0b';
      fCtx.fillRect(0, 0, w, h);

      if (!this.enabled || this.mode === 'off') return;

      // Spring-smooth mood coordinates for organic field morphing
      if (dt > 0) {
        this.simTime += dt;
        this.vx += (this.moodX - this.rx) * 28 * dt;
        this.vy += (this.moodY - this.ry) * 28 * dt;
        this.vx *= Math.pow(0.84, dt * 60);
        this.vy *= Math.pow(0.84, dt * 60);
        this.rx += this.vx * dt;
        this.ry += this.vy * dt;
      }

      const time = this.simTime;
      const cfg = STRENGTH_MAP[this.intensity] || STRENGTH_MAP[2];
      const [mr, mg, mb] = this._computeMoodRGB(this.rx, this.ry);
      const cellW = 10.0;
      const cellH = 14.2;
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

      // Subtle mood-tinted radial ambient wash centered in Hero zone
      const cx = w * 0.5;
      const cy = h * 0.28;
      const amb = fCtx.createRadialGradient(cx, cy, 20, cx, cy, Math.max(w, h) * 0.58);
      amb.addColorStop(0, `rgba(${mr}, ${mg}, ${mb}, ${(cfg.ambAlpha + this.flashEnergy * 0.08).toFixed(3)})`);
      amb.addColorStop(0.55, `rgba(${mr}, ${mg}, ${mb}, ${(cfg.ambAlpha * 0.25).toFixed(3)})`);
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

      // 4-corner weights: BL=微醺, TL=呐喊, TR=夜驾, BR=留白
      const wTipsy = Math.max(0, -this.rx) * 0.6 + Math.max(0, -this.ry) * 0.6 + 0.12;
      const wCath = Math.max(0, -this.rx) * 0.6 + Math.max(0, this.ry) * 0.6 + 0.08;
      const wDrive = Math.max(0, this.rx) * 0.6 + Math.max(0, this.ry) * 0.6 + 0.08;
      const wPeace = Math.max(0, this.rx) * 0.6 + Math.max(0, -this.ry) * 0.6 + 0.12;
      const wSum = wTipsy + wCath + wDrive + wPeace;
      const kT = wTipsy / wSum;
      const kC = wCath / wSum;
      const kD = wDrive / wSum;
      const kP = wPeace / wSum;

      const speed = this.playing ? 0.72 + (this.ry + 1) * 0.44 : 0.26;
      const beatPulse = this.playing ? 1 + Math.sin(time * (2.9 + (this.ry + 1) * 1.6)) * 0.055 : 1;
      const duck = this.speaking ? 0.68 : 1.0;
      const normScale = Math.max(120, Math.min(w, h) * 0.48);

      fCtx.font = `400 11px ${MONO_FONT}`;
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
            fCtx.fillStyle = `rgba(255, 246, 236, ${Math.min(0.95, this.boltTTL * 10).toFixed(2)})`;
            fCtx.fillText(boltChar, x, y);
            continue;
          }

          const nx = dx / normScale;
          const dist = Math.hypot(nx, ny);
          const ang = Math.atan2(ny, nx);

          // 1) 微醺: sea horizon wave + moon halo
          const seaWave = Math.sin(nx * 4.0 + time * 0.95 * speed + Math.cos(ny * 3.0)) * 0.5 + 0.5;
          const horizon = Math.exp(-Math.pow((ny - 0.12 - Math.sin(nx * 2.1 + time * 0.55 * speed) * 0.14) * 2.0, 2));
          const moonD = Math.hypot(nx - 0.48, ny + 0.28);
          const moonHalo = Math.exp(-Math.pow((moonD - 0.20) * 8.5, 2)) * 0.8 + Math.exp(-moonD * 4.2) * 0.48;
          const imgTipsy = Math.min(1, horizon * (0.45 + seaWave * 0.55) + moonHalo * 0.68);

          // 2) 呐喊: jagged mountain ridge + storm arc
          const ridgeY =
            -0.06 -
            Math.abs(Math.sin(nx * 2.7 + time * 0.85 * speed)) * 0.40 -
            Math.cos(nx * 6.0 - time * 1.3 * speed) * 0.13;
          const mountain = ny > ridgeY ? Math.exp(-(ny - ridgeY) * 2.8) : Math.exp(-(ridgeY - ny) * 13) * 0.65;
          const stormArc = Math.sin(dist * 12 - time * 3.0 * speed + ang * 2) * 0.5 + 0.5;
          const imgCath = Math.min(1, mountain * 0.76 + stormArc * 0.34 * Math.exp(-dist * 0.5));

          // 3) 夜驾: orbital rings + crisp grid pulse
          const rotX = nx * 0.88 - ny * 0.47;
          const rotY = nx * 0.47 + ny * 0.88;
          const ellipR = Math.hypot(rotX * 0.62, rotY * 1.44);
          const imgDrive = Math.min(
            1,
            (Math.exp(-Math.pow((ellipR - 0.52) * 9.5, 2)) + Math.exp(-Math.pow((ellipR - 0.80) * 11, 2)) * 0.78) *
              0.85 +
              ((Math.sin(nx * 8.5 + time * 0.8 * speed) * Math.cos(ny * 6.5 - time * 0.6 * speed)) * 0.5 + 0.5) * 0.22
          );

          // 4) 留白: calm twin water ripples
          const ripA = Math.sin(dist * 10 - time * 1.35 * speed) * 0.5 + 0.5;
          const r2 = Math.hypot(nx + 0.46, ny - 0.18);
          const ripB = Math.sin(r2 * 9 - time * 1.2 * speed + 2.0) * 0.5 + 0.5;
          const imgPeace = Math.min(
            1,
            Math.pow(ripA, 2.2) * 0.62 * Math.exp(-dist * 0.45) + Math.pow(ripB, 2.4) * 0.52 * Math.exp(-r2 * 0.55)
          );

          let baseVal = (imgTipsy * kT + imgCath * kC + imgDrive * kD + imgPeace * kP) * beatPulse;
          baseVal += Math.pow(Math.sin(dist * 7.2 - time * 1.45 * speed) * 0.5 + 0.5, 3) * 0.20 * Math.exp(-dist * 0.45);

          let hoverBoost = 0;
          if (this.hover.active) {
            const hd = Math.hypot(x - this.hover.x, y - this.hover.y);
            if (hd < 62) hoverBoost = Math.exp(-(hd * hd) / 1100) * 0.30;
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
          if (rainCell && rainCell.isHead && baseVal > 0.52) {
            this.rainSplashes.set(key, { ttl: 0.055, ch: Math.random() < 0.5 ? 'o' : '*' });
          }
          const splash = this.rainSplashes.get(key);
          if (splash) {
            fCtx.fillStyle = `rgba(234, 227, 217, ${(cfg.rainAlpha * 1.25).toFixed(2)})`;
            fCtx.fillText(splash.ch, x, y);
            continue;
          }
          if (rainCell) {
            const ra = cfg.rainAlpha * (0.55 + rainCell.fade * 0.55) + this.flashEnergy * 0.28;
            fCtx.fillStyle = `rgba(225, 220, 212, ${Math.min(0.82, ra).toFixed(2)})`;
            fCtx.fillText(rainCell.ch, x, y);
            continue;
          }

          let flashBoost = 0;
          if (this.flashEnergy > 0.01) {
            const bDist = Math.abs(c - this.boltOriginCol) / Math.max(1, cols * 0.42);
            flashBoost = this.flashEnergy * (0.34 + Math.exp(-bDist * bDist * 1.6) * 0.64);
          }

          const val = Math.min(1, (baseVal + rippleHit * 0.8 + hoverBoost) * duck + flashBoost);
          if (val < 0.16) {
            const farCh = farSnowMap.get(key);
            if (farCh) {
              fCtx.fillStyle = `rgba(228, 222, 214, ${(cfg.snowAlpha * 0.65).toFixed(2)})`;
              fCtx.fillText(farCh, x, y);
            }
            continue;
          }

          const gIdx = Math.min(GLYPHS.length - 1, Math.floor(val * GLYPHS.length));
          const chGlyph = GLYPHS[gIdx];
          if (chGlyph === ' ') continue;

          const chromaMix = Math.min(1, 0.42 + val * 0.40);
          let cr = 228 * (1 - chromaMix) + mr * chromaMix;
          let cg = 222 * (1 - chromaMix) + mg * chromaMix;
          let cb = 214 * (1 - chromaMix) + mb * chromaMix;

          const overExp = Math.min(0.85, flashBoost * 1.1 + localBurst * 0.65 + hoverBoost * 0.45);
          if (overExp > 0.05) {
            cr += (255 - cr) * overExp;
            cg += (246 - cg) * overExp;
            cb += (236 - cb) * overExp;
          }

          const alpha = Math.min(0.92, (val - 0.12) * 1.05 * cfg.alphaMul + flashBoost * 0.35);
          fCtx.fillStyle = `rgba(${Math.round(cr)}, ${Math.round(cg)}, ${Math.round(cb)}, ${alpha.toFixed(2)})`;
          fCtx.fillText(chGlyph, x, y);
        }
      }

      // Layer 3: Fog ribbons / Near-field ✦ Snow / Clear Stars / Click Sparks
      fCtx.save();
      fCtx.globalCompositeOperation = 'lighter';

      if (this.mode === 'fog') {
        fCtx.font = `400 11px ${MONO_FONT}`;
        for (const fb of this.fogBands) {
          if (dt > 0) {
            fb.x += fb.speed * dt;
            if (fb.x > 1.25) fb.x = -0.25;
            if (fb.x < -0.25) fb.x = 1.25;
          }
          const a = cfg.fogAlpha * (0.55 + 0.45 * Math.sin(time * 0.7 + fb.y * 8));
          fCtx.fillStyle = `rgba(220, 216, 210, ${a.toFixed(2)})`;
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
          fCtx.fillStyle = `rgba(243, 239, 234, ${a.toFixed(2)})`;
          if (fl.isStar) {
            fCtx.font = `400 ${Math.round(9 + fl.size * 2.5)}px ${MONO_FONT}`;
            fCtx.fillText('✦', fl.x * w, fl.y * h);
          } else {
            fCtx.beginPath();
            fCtx.arc(fl.x * w, fl.y * h, fl.size * 1.15, 0, Math.PI * 2);
            fCtx.fill();
          }
        }
      } else if (this.mode === 'clear') {
        for (const s of this.clearStars) {
          const a = cfg.alphaMul * 0.65 * (0.35 + 0.65 * (Math.sin(time * 1.8 + s.phase) * 0.5 + 0.5));
          fCtx.fillStyle = `rgba(243, 239, 234, ${a.toFixed(2)})`;
          if (s.isStar) {
            fCtx.font = `400 10px ${MONO_FONT}`;
            fCtx.fillText('✦', s.x * w, s.y * h);
          } else {
            fCtx.beginPath();
            fCtx.arc(s.x * w, s.y * h, 1.05, 0, Math.PI * 2);
            fCtx.fill();
          }
        }
      }

      // Click sparks
      fCtx.font = `400 10.5px ${MONO_FONT}`;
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
        fCtx.fillStyle = `rgba(255, 246, 236, ${a.toFixed(2)})`;
        fCtx.fillText(sp.ch, sp.x, sp.y);
      }

      fCtx.restore();
    }
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = WeatherFxEngine;
  }
  if (globalScope) {
    globalScope.WeatherFxEngine = WeatherFxEngine;
  }
})(typeof window !== 'undefined' ? window : globalThis);
