/**
 * ChrisFM Weather Particle Canvas Engine
 * Renders understated hardware-OLED atmospheric particles behind the dot-matrix clock.
 * Supported fxKind: rain | storm | snow | clear_day | clear_night | cloudy | fog | wind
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

  function rand(min, max) {
    return min + Math.random() * (max - min);
  }

  class WeatherFxEngine {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas ? canvas.getContext('2d') : null;
      this.fxKind = 'cloudy';
      this.theme = 'dark';
      this.enabled = true;

      this.width = 0;
      this.height = 0;
      this.dpr = 1;

      this.particles = [];
      this.splashes = [];
      this.shootingStar = null;
      this.lightningAlpha = 0;
      this.nextLightningAt = 0;
      this.nextShootingStarAt = 0;

      this.rafId = null;
      this.lastTs = 0;
      this.destroyed = false;

      this._onFrame = this._onFrame.bind(this);
      this._onVisibilityChange = this._onVisibilityChange.bind(this);
      this._onResize = this._onResize.bind(this);

      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', this._onVisibilityChange);
      }
      if (typeof window !== 'undefined') {
        window.addEventListener('resize', this._onResize);
      }
      if (typeof ResizeObserver !== 'undefined' && this.canvas) {
        this._ro = new ResizeObserver(() => this._onResize());
        this._ro.observe(this.canvas.parentElement || this.canvas);
      }

      this.resize();
      this._rebuildScene();
      this._syncLoop();
    }

    setWeather(fxKind, theme) {
      const nextKind = VALID_KINDS.has(fxKind) ? fxKind : 'cloudy';
      const nextTheme = theme === 'light' ? 'light' : 'dark';
      const kindChanged = nextKind !== this.fxKind;
      this.fxKind = nextKind;
      this.theme = nextTheme;
      if (kindChanged) {
        this._rebuildScene();
      }
      this._syncLoop();
    }

    setTheme(theme) {
      this.theme = theme === 'light' ? 'light' : 'dark';
    }

    setEnabled(bool) {
      this.enabled = Boolean(bool);
      if (!this.enabled) {
        this._stopLoop();
        this._clear();
      } else {
        this.resize();
        if (!this.particles.length) this._rebuildScene();
        this._syncLoop();
      }
    }

    resize() {
      if (!this.canvas || !this.ctx) return;
      const parent = this.canvas.parentElement;
      const rect = (parent || this.canvas).getBoundingClientRect();
      const w = Math.max(1, Math.round(rect.width || this.canvas.clientWidth || 480));
      const h = Math.max(1, Math.round(rect.height || this.canvas.clientHeight || 180));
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
      if (this._ro) {
        this._ro.disconnect();
        this._ro = null;
      }
    }

    _onResize() {
      if (this.destroyed) return;
      this.resize();
    }

    _onVisibilityChange() {
      if (this.destroyed) return;
      if (typeof document !== 'undefined' && document.hidden) {
        this._stopLoop();
      } else {
        this._syncLoop();
      }
    }

    _shouldAnimate() {
      if (this.destroyed || !this.enabled || !this.ctx) return false;
      if (typeof document !== 'undefined' && document.hidden) return false;
      return true;
    }

    _syncLoop() {
      if (!this._shouldAnimate()) {
        this._stopLoop();
        if (!this.enabled) this._clear();
        return;
      }
      if (!this.rafId) {
        this.lastTs = performance.now();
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
      if (!this.ctx) return;
      this.ctx.clearRect(0, 0, this.width, this.height);
    }

    _rebuildScene() {
      const w = Math.max(120, this.width || 480);
      const h = Math.max(80, this.height || 180);
      const areaScale = Math.max(0.6, Math.min(1.6, (w * h) / (520 * 210)));

      this.particles = [];
      this.splashes = [];
      this.shootingStar = null;
      this.lightningAlpha = 0;

      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      this.nextLightningAt = now + rand(4500, 11000);
      this.nextShootingStarAt = now + rand(5000, 12000);

      if (this.fxKind === 'rain' || this.fxKind === 'storm') {
        const isStorm = this.fxKind === 'storm';
        const count = Math.round((isStorm ? 78 : 46) * areaScale);
        for (let i = 0; i < count; i++) {
          this.particles.push(this._makeRainDrop(w, h, isStorm, true));
        }
      } else if (this.fxKind === 'snow') {
        const count = Math.round(44 * areaScale);
        for (let i = 0; i < count; i++) {
          this.particles.push({
            x: rand(0, w),
            y: rand(0, h),
            r: rand(1.1, 2.8),
            vy: rand(14, 34),
            vx: rand(-6, 6),
            swayPhase: rand(0, Math.PI * 2),
            swaySpeed: rand(0.8, 1.9),
            swayAmp: rand(8, 22),
            alpha: rand(0.28, 0.72),
          });
        }
      } else if (this.fxKind === 'clear_day') {
        const count = Math.round(30 * areaScale);
        for (let i = 0; i < count; i++) {
          this.particles.push({
            x: rand(0, w),
            y: rand(0, h),
            r: rand(1.2, 3.2),
            vy: rand(-14, -5),
            vx: rand(-5, 7),
            phase: rand(0, Math.PI * 2),
            pulseSpeed: rand(0.7, 1.7),
            baseAlpha: rand(0.18, 0.5),
          });
        }
      } else if (this.fxKind === 'clear_night') {
        const count = Math.round(52 * areaScale);
        for (let i = 0; i < count; i++) {
          this.particles.push({
            x: rand(6, w - 6),
            y: rand(6, h - 10),
            r: rand(0.65, 1.55),
            phase: rand(0, Math.PI * 2),
            twinkleSpeed: rand(0.8, 2.4),
            baseAlpha: rand(0.22, 0.72),
            warm: Math.random() < 0.2,
          });
        }
      } else if (this.fxKind === 'cloudy' || this.fxKind === 'fog') {
        const isFog = this.fxKind === 'fog';
        const count = Math.round((isFog ? 22 : 15) * areaScale);
        for (let i = 0; i < count; i++) {
          this.particles.push({
            x: rand(-40, w + 40),
            y: rand(0, h),
            r: rand(isFog ? 26 : 20, isFog ? 64 : 52),
            vx: rand(isFog ? 4 : 6, isFog ? 12 : 16),
            vy: rand(-1.5, 1.5),
            alpha: rand(isFog ? 0.045 : 0.03, isFog ? 0.095 : 0.065),
          });
        }
      } else if (this.fxKind === 'wind') {
        const count = Math.round(28 * areaScale);
        for (let i = 0; i < count; i++) {
          this.particles.push({
            x: rand(-80, w),
            y: rand(8, h - 8),
            len: rand(26, 78),
            vx: rand(130, 260),
            vy: rand(-8, 8),
            alpha: rand(0.12, 0.34),
            width: rand(0.8, 1.4),
          });
        }
      }
    }

    _makeRainDrop(w, h, isStorm, randomY = false) {
      const speed = isStorm ? rand(330, 500) : rand(220, 340);
      const angle = isStorm ? -0.26 : -0.17;
      return {
        x: rand(-30, w + 60),
        y: randomY ? rand(-20, h) : rand(-50, -6),
        len: isStorm ? rand(13, 24) : rand(10, 18),
        vx: Math.sin(angle) * speed,
        vy: Math.cos(angle) * speed,
        alpha: isStorm ? rand(0.22, 0.54) : rand(0.18, 0.42),
        width: isStorm ? rand(0.9, 1.45) : rand(0.8, 1.2),
      };
    }

    _onFrame(ts) {
      this.rafId = null;
      if (!this._shouldAnimate()) return;

      const dt = Math.min(0.05, Math.max(0.001, (ts - this.lastTs) / 1000));
      this.lastTs = ts;

      this._drawFrame(dt, ts);
      this.rafId = requestAnimationFrame(this._onFrame);
    }

    _drawFrame(dt, ts) {
      const ctx = this.ctx;
      const w = this.width;
      const h = this.height;
      const isLight = this.theme === 'light';

      ctx.clearRect(0, 0, w, h);

      if (this.fxKind === 'rain' || this.fxKind === 'storm') {
        this._drawRain(ctx, w, h, dt, ts, isLight, this.fxKind === 'storm');
      } else if (this.fxKind === 'snow') {
        this._drawSnow(ctx, w, h, dt, ts, isLight);
      } else if (this.fxKind === 'clear_day') {
        this._drawClearDay(ctx, w, h, dt, ts, isLight);
      } else if (this.fxKind === 'clear_night') {
        this._drawClearNight(ctx, w, h, dt, ts, isLight);
      } else if (this.fxKind === 'cloudy' || this.fxKind === 'fog') {
        this._drawMist(ctx, w, h, dt, isLight, this.fxKind === 'fog');
      } else if (this.fxKind === 'wind') {
        this._drawWind(ctx, w, h, dt, isLight);
      }
    }

    _drawRain(ctx, w, h, dt, ts, isLight, isStorm) {
      if (isStorm) {
        if (ts >= this.nextLightningAt) {
          this.lightningAlpha = rand(0.14, 0.26);
          this.nextLightningAt = ts + rand(6000, 14500);
        }
        if (this.lightningAlpha > 0.004) {
          const grad = ctx.createRadialGradient(w * 0.5, 0, 8, w * 0.5, h * 0.2, Math.max(w, h) * 0.72);
          if (isLight) {
            grad.addColorStop(0, `rgba(99, 102, 241, ${(this.lightningAlpha * 0.85).toFixed(3)})`);
            grad.addColorStop(1, 'rgba(99, 102, 241, 0)');
          } else {
            grad.addColorStop(0, `rgba(196, 214, 255, ${this.lightningAlpha.toFixed(3)})`);
            grad.addColorStop(1, 'rgba(196, 214, 255, 0)');
          }
          ctx.fillStyle = grad;
          ctx.fillRect(0, 0, w, h);
          this.lightningAlpha *= Math.pow(0.06, dt);
        }
      }

      const rgb = isLight ? '59, 98, 148' : '165, 206, 255';
      ctx.lineCap = 'round';

      for (let i = 0; i < this.particles.length; i++) {
        const p = this.particles[i];
        p.x += p.vx * dt;
        p.y += p.vy * dt;

        const norm = Math.hypot(p.vx, p.vy) || 1;
        const dx = (p.vx / norm) * p.len;
        const dy = (p.vy / norm) * p.len;

        ctx.strokeStyle = `rgba(${rgb}, ${(p.alpha * (isLight ? 0.92 : 1)).toFixed(3)})`;
        ctx.lineWidth = p.width;
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x - dx, p.y - dy);
        ctx.stroke();

        if (p.y > h - 2 || p.x < -60) {
          if (p.y >= h - 3 && p.x > 4 && p.x < w - 4 && this.splashes.length < 28 && Math.random() < (isStorm ? 0.42 : 0.3)) {
            this.splashes.push({
              x: p.x,
              y: h - rand(1.5, 4),
              r: 0.8,
              maxR: rand(4.5, isStorm ? 10.5 : 8),
              alpha: rand(0.24, 0.44),
            });
          }
          this.particles[i] = this._makeRainDrop(w, h, isStorm, false);
        }
      }

      // Subtle surface splash ripples at bottom edge
      for (let i = this.splashes.length - 1; i >= 0; i--) {
        const s = this.splashes[i];
        s.r += dt * 18;
        const prog = s.r / s.maxR;
        if (prog >= 1) {
          this.splashes.splice(i, 1);
          continue;
        }
        const a = s.alpha * (1 - prog);
        ctx.strokeStyle = `rgba(${rgb}, ${a.toFixed(3)})`;
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.ellipse(s.x, s.y, s.r, s.r * 0.34, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    _drawSnow(ctx, w, h, dt, ts, isLight) {
      const rgb = isLight ? '94, 118, 152' : '232, 240, 255';
      const tSec = ts * 0.001;
      for (const p of this.particles) {
        const sway = Math.sin(tSec * p.swaySpeed + p.swayPhase) * p.swayAmp;
        p.x += (p.vx + sway * 0.45) * dt;
        p.y += p.vy * dt;

        if (p.y > h + 6) {
          p.y = -6;
          p.x = rand(0, w);
        }
        if (p.x < -8) p.x = w + 8;
        if (p.x > w + 8) p.x = -8;

        ctx.fillStyle = `rgba(${rgb}, ${(p.alpha * (isLight ? 0.82 : 0.9)).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    _drawClearDay(ctx, w, h, dt, ts, isLight) {
      const tSec = ts * 0.001;
      // Soft top-right sunlit warmth gradient
      const glow = ctx.createRadialGradient(w * 0.84, h * 0.14, 6, w * 0.84, h * 0.14, Math.max(w, h) * 0.62);
      if (isLight) {
        glow.addColorStop(0, 'rgba(245, 158, 11, 0.14)');
        glow.addColorStop(0.55, 'rgba(251, 191, 36, 0.05)');
        glow.addColorStop(1, 'rgba(251, 191, 36, 0)');
      } else {
        glow.addColorStop(0, 'rgba(251, 191, 36, 0.12)');
        glow.addColorStop(0.55, 'rgba(245, 158, 11, 0.04)');
        glow.addColorStop(1, 'rgba(245, 158, 11, 0)');
      }
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, w, h);

      const rgb = isLight ? '217, 119, 6' : '252, 211, 77';
      for (const p of this.particles) {
        p.x += (p.vx + Math.sin(tSec * 0.6 + p.phase) * 3) * dt;
        p.y += p.vy * dt;

        if (p.y < -8) {
          p.y = h + 6;
          p.x = rand(0, w);
        }
        if (p.x < -8) p.x = w + 8;
        if (p.x > w + 8) p.x = -8;

        const pulse = 0.55 + 0.45 * Math.sin(tSec * p.pulseSpeed + p.phase);
        const alpha = p.baseAlpha * pulse * (isLight ? 0.78 : 0.85);
        ctx.fillStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    _drawClearNight(ctx, w, h, dt, ts, isLight) {
      const tSec = ts * 0.001;
      for (const p of this.particles) {
        const twinkle = 0.4 + 0.6 * Math.abs(Math.sin(tSec * p.twinkleSpeed + p.phase));
        const alpha = p.baseAlpha * twinkle * (isLight ? 0.55 : 0.92);
        const rgb = isLight
          ? p.warm
            ? '124, 96, 178'
            : '71, 85, 119'
          : p.warm
            ? '253, 230, 138'
            : '216, 228, 255';
        ctx.fillStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      }

      // Occasional whisper-quiet shooting star
      if (!this.shootingStar && ts >= this.nextShootingStarAt) {
        this.shootingStar = {
          x: rand(w * 0.18, w * 0.85),
          y: rand(6, h * 0.35),
          vx: rand(-260, -170),
          vy: rand(65, 115),
          life: 0,
          maxLife: rand(0.45, 0.72),
        };
        this.nextShootingStarAt = ts + rand(8500, 17000);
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
          const alpha = Math.sin(prog * Math.PI) * (isLight ? 0.42 : 0.72);
          const tailX = s.x - s.vx * 0.14;
          const tailY = s.y - s.vy * 0.14;
          const grad = ctx.createLinearGradient(s.x, s.y, tailX, tailY);
          const rgb = isLight ? '79, 70, 229' : '226, 238, 255';
          grad.addColorStop(0, `rgba(${rgb}, ${alpha.toFixed(3)})`);
          grad.addColorStop(1, `rgba(${rgb}, 0)`);
          ctx.strokeStyle = grad;
          ctx.lineWidth = 1.3;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(s.x, s.y);
          ctx.lineTo(tailX, tailY);
          ctx.stroke();
        }
      }
    }

    _drawMist(ctx, w, h, dt, isLight, isFog) {
      const rgb = isLight ? '100, 116, 139' : '186, 198, 222';
      for (const p of this.particles) {
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        if (p.x - p.r > w + 20) {
          p.x = -p.r - 20;
          p.y = rand(0, h);
        }
        if (p.y < -p.r) p.y = h + p.r;
        if (p.y > h + p.r) p.y = -p.r;

        const a = p.alpha * (isLight ? (isFog ? 1.15 : 1.0) : 1.0);
        const grad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r);
        grad.addColorStop(0, `rgba(${rgb}, ${a.toFixed(3)})`);
        grad.addColorStop(1, `rgba(${rgb}, 0)`);
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    _drawWind(ctx, w, h, dt, isLight) {
      const rgb = isLight ? '71, 85, 105' : '190, 210, 232';
      ctx.lineCap = 'round';
      for (const p of this.particles) {
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        if (p.x - p.len > w + 20) {
          p.x = -rand(10, 90);
          p.y = rand(8, h - 8);
        }
        const grad = ctx.createLinearGradient(p.x, p.y, p.x - p.len, p.y - p.vy * 0.15);
        grad.addColorStop(0, `rgba(${rgb}, 0)`);
        grad.addColorStop(0.55, `rgba(${rgb}, ${(p.alpha * (isLight ? 0.85 : 1)).toFixed(3)})`);
        grad.addColorStop(1, `rgba(${rgb}, 0)`);
        ctx.strokeStyle = grad;
        ctx.lineWidth = p.width;
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x - p.len, p.y - p.vy * 0.15);
        ctx.stroke();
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
