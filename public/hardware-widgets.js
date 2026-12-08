/**
 * ChrisFM Dark Obsidian Hardware Visual Modules:
 * 1. DotMatrixCoverEngine: Cached 4-mode high-res ASCII album cover renderer
 *    ('braille' 88x88 Floyd-Steinberg default | 'hyper' 44x36 scan-dash |
 *     'subblock' 46x46 quantized blocks | 'ascii60' 52x32 edge-guided ASCII)
 *    with optional ~52% desaturated film tint, unified compact Mini renderer,
 *    and < 1% all-day CPU offscreen bitmap caching (0 rAF when idle/paused/hidden).
 * 2. WaveformScrubber: Dark Obsidian stacked 2px horizontal micro-block scrubber
 *    with >= 2 slice floor on both played & unplayed bars, Chalk/Ghost/Amber palette,
 *    gap-snapped 1px playhead + 5x4 top cap, [MM:SS] preview tooltip, -15s outro cue,
 *    30s bottom ticks, pointerup-only onSeek(sec), 6px cue snap, and keyboard nav.
 * 3. MoodXYPad & describeMoodCoordClient: Dynamic per-user 4-corner mood quads
 *    with universal open-source fallbacks, 17x5 Maple Mono grid, hairline center axes,
 *    warm-amber :/+ ripple around (+) pill, outer amber edge ticks strictly clear of
 *    corner badges, drag trail, 500ms press-and-hold charge, and inline retry pill.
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

  // Pure Dark Obsidian palette tokens matching locked design reference.
  const DARK_PALETTE = {
    human: [229, 154, 60],        // --human #e59a3c
    humanBright: [242, 183, 101], // --human-ink #f2b765
    text: [243, 243, 243],        // --text #f3f3f3 Chalk
    muted: [158, 158, 158],       // --text-muted #9e9e9e
    dim: [118, 118, 118],         // --text-dim #767676
    ghost: [74, 74, 74],          // --ghost #4a4a4a
    unplayed: [92, 92, 92],       // #5c5c5c
    compass: [123, 114, 99],      // --compass #7b7263
    axisLine: [71, 71, 71],       // rgba(71,71,71,0.72)
    screenBg: '#0b0b0b',
    cursor: '#f3f3f3',
    bubbleBg: 'rgba(14, 14, 14, 0.96)',
    bubbleBorder: 'rgba(255, 255, 255, 0.22)',
    bubbleText: '#f3f3f3',
    pillBg: 'rgba(14, 14, 14, 0.96)',
  };

  function paletteFor() {
    return DARK_PALETTE;
  }

  const MONO_FONT = '"Maple Mono CN", "Geist Mono", "JetBrainsMonoNL NF", Consolas, monospace';
  const BRAILLE_FONT = '"Segoe UI Symbol", "Maple Mono CN", Consolas, monospace';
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
  // Quadrants: tl surge, tr drive, bl tipsy, br zen.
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
  // 1. High-Res Cached 4-Mode ASCII Album Cover Engine
  // =========================================================================
  const VALID_COVER_STYLES = new Set(['braille', 'hyper', 'subblock', 'ascii60']);
  const BRAILLE_BITS = [
    [0x01, 0x08],
    [0x02, 0x10],
    [0x04, 0x20],
    [0x40, 0x80],
  ];
  const ASCII60_RAMP = ' .:-=+*#%@';
  const COVER_BEAT_MIN_ENERGY = 0.08;
  const COVER_BEAT_MIN_DELTA = 0.035;
  const COVER_BEAT_THROTTLE_MS = 55; // ~18fps max on active beats
  const COVER_HOVER_THROTTLE_MS = 50; // ~20fps max on mouse hover
  const SAMPLE_CACHE_MAX = 24;

  function normalizeCoverStyle(style) {
    const clean = String(style || '').trim().toLowerCase();
    return VALID_COVER_STYLES.has(clean) ? clean : 'braille';
  }

  function blendFilmTint(r, g, b, mix, alpha, filmTint) {
    const a = clamp(alpha, 0, 1).toFixed(2);
    if (!filmTint) return `rgba(243,243,243,${a})`;
    const gray = 0.299 * r + 0.587 * g + 0.114 * b;
    const tr = gray + (r - gray) * 0.85;
    const tg = gray + (g - gray) * 0.85;
    const tb = gray + (b - gray) * 0.85;
    const rr = Math.round(243 * (1 - mix) + tr * mix);
    const gg = Math.round(243 * (1 - mix) + tg * mix);
    const bb = Math.round(243 * (1 - mix) + tb * mix);
    return `rgba(${rr},${gg},${bb},${a})`;
  }

  /**
   * Sculptural Braille ink color on #0e0e0e/#0b0b0b:
   * Anchors clean #d8d8d4..#f3f3f3 luminance highlights with crisp 0.58..0.98 alpha
   * and preserves hue/film warmth on dark-toned artwork without dragging ink into mud.
   * `chromaBoost` (>1 for compact 36x36 Mini thumbnails) compensates for 8-pixel spatial averaging.
   */
  function blendBrailleInk(r, g, b, lum01, mix, filmTint, chromaBoost = 1) {
    const lum = clamp(lum01, 0, 1);
    const alpha = clamp(0.58 + lum * 0.4, 0.58, 0.98).toFixed(2);
    const baseR = 216 + lum * 27;
    const baseG = 216 + lum * 27;
    const baseB = 212 + lum * 31;
    if (!filmTint) {
      return `rgba(${Math.round(baseR)},${Math.round(baseG)},${Math.round(baseB)},${alpha})`;
    }
    const gray = 0.299 * r + 0.587 * g + 0.114 * b;
    const floorLum = 186 + lum * 46;
    const targetLum = Math.max(gray, floorLum);
    const gain = gray > 8 ? Math.min(2.2, targetLum / gray) : 1;
    const chromaFactor = 0.75 * chromaBoost * gain;
    const lr = clamp(targetLum + (r - gray) * chromaFactor, 0, 255);
    const lg = clamp(targetLum + (g - gray) * chromaFactor, 0, 255);
    const lb = clamp(targetLum + (b - gray) * chromaFactor, 0, 255);
    const rr = Math.round(baseR * (1 - mix) + lr * mix);
    const gg = Math.round(baseG * (1 - mix) + lg * mix);
    const bb = Math.round(baseB * (1 - mix) + lb * mix);
    return `rgba(${rr},${gg},${bb},${alpha})`;
  }

  /**
   * Compact 12x12 obsidian halftone ink for 36x36 / <=48px Mini cover thumbnail:
   * Keeps crisp silhouette contrast + gentle pastel film tint on #0e0e0e.
   */
  function blendMiniHalftoneInk(r, g, b, lum01, filmTint) {
    const lum = clamp(lum01, 0, 1);
    const alpha = clamp(0.18 + lum * 0.8, 0.18, 0.98).toFixed(2);
    const baseR = 216 + lum * 27;
    const baseG = 216 + lum * 27;
    const baseB = 212 + lum * 31;
    if (!filmTint) {
      return `rgba(${Math.round(baseR)},${Math.round(baseG)},${Math.round(baseB)},${alpha})`;
    }
    const gray = 0.299 * r + 0.587 * g + 0.114 * b;
    const floorLum = 172 + lum * 62;
    const targetLum = Math.max(gray, floorLum);
    const gain = gray > 8 ? Math.min(2.1, targetLum / gray) : 1;
    const lr = clamp(targetLum + (r - gray) * 0.95 * gain, 0, 255);
    const lg = clamp(targetLum + (g - gray) * 0.95 * gain, 0, 255);
    const lb = clamp(targetLum + (b - gray) * 0.95 * gain, 0, 255);
    const mix = 0.58;
    const rr = Math.round(baseR * (1 - mix) + lr * mix);
    const gg = Math.round(baseG * (1 - mix) + lg * mix);
    const bb = Math.round(baseB * (1 - mix) + lb * mix);
    return `rgba(${rr},${gg},${bb},${alpha})`;
  }

  /**
   * Prepare Floyd-Steinberg input luminance buffer with per-cover adaptive gamma,
   * contour boost, and an ultra-dark sculptural coverage floor (~24-35% lit coverage
   * for ultra-dark covers like rawMeanLum < 0.14 without washing out true black shadows
   * or blowing out normal/bright artwork).
   */
  function prepareBrailleBuffer(s, buf, hasBeat, beat) {
    const n = s.w * s.h;
    const darkSignal = Math.min(s.meanLum, s.rawMeanLum !== undefined ? s.rawMeanLum : s.meanLum);
    const darkness = clamp((0.28 - darkSignal) / 0.2, 0, 1);
    const gamma = clamp(0.76 + s.meanLum * 0.22 - darkness * 0.16, 0.6, 0.94);
    const edgeBoost = 0.08 + darkness * 0.1;
    const threshold = clamp(0.4 + Math.max(0, s.meanLum - 0.38) * 0.12 - darkness * 0.06, 0.34, 0.44);

    let sumBuf = 0;
    let maxBuf = 0;
    let nonBlackCount = 0;
    for (let i = 0; i < n; i++) {
      const baseL = s.lum[i];
      let v = baseL > 0 ? Math.pow(baseL, gamma) : 0;
      if (s.edgeMag[i] > 0.12) v = Math.min(1, v + s.edgeMag[i] * edgeBoost);
      if (hasBeat && v > 0.52) v = Math.min(1, v + beat * 0.09);
      buf[i] = v;
      sumBuf += v;
      if (v > maxBuf) maxBuf = v;
      if (v > 0.025) nonBlackCount++;
    }

    // Ultra-dark sculptural floor: lift non-black tonal midtones so Floyd-Steinberg dot coverage
    // stays crisp (~25-34%) while keeping pure black background pixels (<= 0.025) deep obsidian.
    const meanBuf = sumBuf / Math.max(1, n);
    let effectiveGamma = gamma;
    if (meanBuf < 0.27 && maxBuf > 0.08 && nonBlackCount > n * 0.06) {
      const targetMean = 0.3;
      const extraGamma = clamp(Math.log(targetMean) / Math.log(Math.max(0.05, meanBuf)), 0.4, 0.92);
      effectiveGamma = gamma * extraGamma;
      for (let i = 0; i < n; i++) {
        const v = buf[i];
        if (v > 0.025) {
          let lifted = Math.pow(v, extraGamma);
          if (s.edgeMag[i] > 0.1) lifted = Math.min(1, lifted + s.edgeMag[i] * 0.1);
          buf[i] = lifted;
        }
      }
    }

    return { gamma: effectiveGamma, threshold };
  }

  function createOffscreenCanvas(pixelW, pixelH) {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(pixelW));
    c.height = Math.max(1, Math.round(pixelH));
    return c;
  }

  class DotMatrixCoverEngine {
    constructor(canvas, miniCanvas = null, opts = {}) {
      this.canvas = canvas || null;
      this.ctx = canvas ? canvas.getContext('2d') : null;
      this.miniCanvas = miniCanvas || null;
      this.miniCtx = miniCanvas ? miniCanvas.getContext('2d') : null;

      this.coverStyle = normalizeCoverStyle(opts.coverStyle || 'braille');
      this.filmTint = opts.filmTint !== undefined ? Boolean(opts.filmTint) : true;
      this.coverUrl = '';
      this.loadSeq = 0;
      this._img = null;

      // Bounded LRU cache of sampled { w, h, lum, edgeMag, edgeAng, r, g, b }
      this._sampleCache = new Map();
      // Reusable typed buffers for Floyd-Steinberg Braille dither (zero per-frame GC churn)
      this._brailleBuf = new Float32Array(88 * 88);
      this._brailleDots = new Uint8Array(88 * 88);
      this._miniBrailleBuf = new Float32Array(24 * 24);
      this._miniBrailleDots = new Uint8Array(24 * 24);

      // Cached static calm offscreen bitmaps (0 CPU when calm/idle/paused)
      this._staticCanvas = null;
      this._staticKey = '';
      this._mainDrawnKey = '';
      this._miniStaticCanvas = null;
      this._miniStaticKey = '';
      this._miniDrawnKey = '';

      this.theme = 'dark';
      this.playing = false;
      this.speaking = false; // retained for API compat; intentionally no-op on cover art
      this.beatEnergy = 0;
      this.beatTs = 0;
      this._lastRenderedBeat = 0;
      this._lastDrawTs = -1000;
      this._lastHoverDrawTs = -1000;
      this.reducedMotion = detectReducedMotion();

      this.pointer = { x: -1, y: -1, active: false, smoothAlpha: 0 };
      this.rafId = null;
      this.lastTs = 0;
      this.width = 176;
      this.height = 176;
      this.miniSize = 36;
      this.dpr = 1;
      this.destroyed = false;

      this._onHoverFrame = this._onHoverFrame.bind(this);
      this._onVisibility = this._onVisibility.bind(this);
      this._onPointerMove = (e) => {
        if (!this.canvas || this.destroyed || this.reducedMotion) return;
        const rect = this.canvas.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        this.pointer.x = clamp((e.clientX - rect.left) / rect.width, 0, 1);
        this.pointer.y = clamp((e.clientY - rect.top) / rect.height, 0, 1);
        this.pointer.active = true;
        this._ensureHoverLoop();
      };
      this._onPointerLeave = () => {
        this.pointer.active = false;
        if (!this.destroyed && !this.reducedMotion && this.pointer.smoothAlpha > 0.015) {
          this._ensureHoverLoop();
        }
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
          const mainStale =
            this.canvas &&
            isElementVisible(this.canvas) &&
            this._mainDrawnKey !== this._makeStaticKey(this.width, this.height, this.width <= 48 || this.height <= 48);
          const miniStale =
            this.miniCanvas &&
            isElementVisible(this.miniCanvas) &&
            this._miniDrawnKey !== this._makeStaticKey(this.miniSize, this.miniSize, true);
          if (changed || mainStale || miniStale) {
            this.renderOnce(nowMs());
          }
        });
        this._ro.observe(this.canvas);
        if (this.miniCanvas) this._ro.observe(this.miniCanvas);
      }

      this.resize();
      this.renderOnce(nowMs());
    }

    resize() {
      const dpr = getDpr();
      let changed = false;

      if (this.canvas && this.ctx && isElementVisible(this.canvas)) {
        const rect =
          typeof this.canvas.getBoundingClientRect === 'function'
            ? this.canvas.getBoundingClientRect()
            : { width: this.canvas.width, height: this.canvas.height };
        const rawW = rect.width || this.canvas.clientWidth || (this.canvas.width ? this.canvas.width / dpr : 0) || 176;
        const rawH = rect.height || this.canvas.clientHeight || (this.canvas.height ? this.canvas.height / dpr : 0) || 176;
        const w = Math.max(24, Math.round(rawW));
        const h = Math.max(24, Math.round(rawH));
        const pxW = Math.round(w * dpr);
        const pxH = Math.round(h * dpr);
        if (w !== this.width || h !== this.height || dpr !== this.dpr || this.canvas.width !== pxW || this.canvas.height !== pxH) {
          this.width = w;
          this.height = h;
          this.dpr = dpr;
          this.canvas.width = pxW;
          this.canvas.height = pxH;
          this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          this._staticKey = '';
          changed = true;
        }
      }

      if (this.miniCanvas && this.miniCtx && isElementVisible(this.miniCanvas)) {
        const mRect =
          typeof this.miniCanvas.getBoundingClientRect === 'function'
            ? this.miniCanvas.getBoundingClientRect()
            : { width: this.miniCanvas.width, height: this.miniCanvas.height };
        const rawSide =
          mRect.width || this.miniCanvas.clientWidth || (this.miniCanvas.width ? this.miniCanvas.width / dpr : 0) || 36;
        const side = Math.max(24, Math.round(rawSide));
        const pxSide = Math.round(side * dpr);
        if (side !== this.miniSize || this.miniCanvas.width !== pxSide || this.miniCanvas.height !== pxSide) {
          this.miniSize = side;
          this.miniCanvas.width = pxSide;
          this.miniCanvas.height = pxSide;
          this.miniCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
          this._miniStaticKey = '';
          changed = true;
        }
      }

      return changed;
    }

    setCoverStyle(style) {
      const next = normalizeCoverStyle(style);
      if (next === this.coverStyle) return;
      this.coverStyle = next;
      this._invalidateStatic();
      this.renderOnce(nowMs());
    }

    setFilmTint(bool) {
      const next = Boolean(bool);
      if (next === this.filmTint) return;
      this.filmTint = next;
      this._invalidateStatic();
      this.renderOnce(nowMs());
    }

    setState({ theme, playing, speaking, beatEnergy, reducedMotion, coverStyle, filmTint, coverTint } = {}) {
      let needStaticRedraw = false;
      if (theme !== undefined) this.theme = 'dark';
      if (coverStyle !== undefined) {
        const nextStyle = normalizeCoverStyle(coverStyle);
        if (nextStyle !== this.coverStyle) {
          this.coverStyle = nextStyle;
          needStaticRedraw = true;
        }
      }
      const nextTintRaw = filmTint !== undefined ? filmTint : coverTint;
      if (nextTintRaw !== undefined) {
        const nextTint = Boolean(nextTintRaw);
        if (nextTint !== this.filmTint) {
          this.filmTint = nextTint;
          needStaticRedraw = true;
        }
      }
      if (speaking !== undefined) {
        // Explicitly a visual no-op on cover art (no orange scanline/wash).
        this.speaking = Boolean(speaking);
      }
      if (reducedMotion !== undefined) {
        this.reducedMotion = Boolean(reducedMotion);
        if (this.reducedMotion) {
          this._stopHoverLoop();
          this.pointer.smoothAlpha = 0;
          this._lastRenderedBeat = 0;
          needStaticRedraw = true;
        }
      }
      if (playing !== undefined) {
        const nextPlaying = Boolean(playing);
        if (nextPlaying !== this.playing) {
          this.playing = nextPlaying;
          if (!this.playing && this._lastRenderedBeat > 0) {
            this._lastRenderedBeat = 0;
            this._blitStaticMain();
          }
        }
      }
      if (needStaticRedraw) {
        this._invalidateStatic();
        this.renderOnce(nowMs());
      }
      if (beatEnergy !== undefined) {
        this.setBeatEnergy(beatEnergy);
      }
    }

    setTheme() {
      // Pure Dark Obsidian: light mode removed.
      this.theme = 'dark';
    }

    setPlaying(bool) {
      const next = Boolean(bool);
      if (next === this.playing) return;
      this.playing = next;
      if (!this.playing) {
        this.beatEnergy = 0;
        if (this._lastRenderedBeat > 0) {
          this._lastRenderedBeat = 0;
          this._blitStaticMain();
        }
      }
    }

    setSpeaking(bool) {
      // Compatibility no-op: no scanline sweep and no orange speaking border/wash.
      this.speaking = Boolean(bool);
    }

    setReducedMotion(bool) {
      const next = Boolean(bool);
      if (next === this.reducedMotion) return;
      this.reducedMotion = next;
      if (this.reducedMotion) {
        this._stopHoverLoop();
        this.pointer.smoothAlpha = 0;
        this._lastRenderedBeat = 0;
        this.renderOnce(nowMs());
      }
    }

    /**
     * Real measured low-frequency beat energy 0..1 (from ChrisAudioGraph.getMusicEnergy()).
     * Event-driven & strictly throttled (~18fps max, delta > 0.035, beat > 0.08) with 0 rAF.
     */
    setBeatEnergy(val) {
      const n = Number(val);
      if (!Number.isFinite(n)) return;
      const now = nowMs();
      this.beatEnergy = clamp(n, 0, 1);
      this.beatTs = now;

      if (this.destroyed || this.reducedMotion || isDocHidden() || !this._img) return;
      if (!this.canvas || !this.ctx || !isElementVisible(this.canvas)) return;
      if (this.width <= 48 || this.height <= 48) return; // compact mini canvas stays static cached

      // If hover loop is actively running, hover loop renders with latest beatEnergy.
      if (this.pointer.active || this.pointer.smoothAlpha > 0.015) return;

      const effBeat = this.playing && this.beatEnergy > COVER_BEAT_MIN_ENERGY ? this.beatEnergy : 0;

      if (effBeat > COVER_BEAT_MIN_ENERGY) {
        if (
          Math.abs(effBeat - this._lastRenderedBeat) > COVER_BEAT_MIN_DELTA &&
          now - this._lastDrawTs >= COVER_BEAT_THROTTLE_MS
        ) {
          this._lastDrawTs = now;
          this._lastRenderedBeat = effBeat;
          this._renderMainDynamic(effBeat, false);
        }
      } else if (this._lastRenderedBeat > 0 && now - this._lastDrawTs >= COVER_BEAT_THROTTLE_MS) {
        // Calm passage: O(1) blit of pre-rendered static bitmap (zero Floyd-Steinberg).
        this._lastDrawTs = now;
        this._lastRenderedBeat = 0;
        this._blitStaticMain();
      }
    }

    setImage(url) {
      this.setCoverUrl(url);
    }

    setCoverUrl(url) {
      const clean = String(url || '').trim();
      if (clean === this.coverUrl && this._img) return;
      this.coverUrl = clean;
      const mySeq = ++this.loadSeq;

      if (!clean) {
        this._img = null;
        this._invalidateStatic();
        this.renderOnce(nowMs());
        return;
      }

      const src = /^https?:\/\//i.test(clean) ? `/api/cover?url=${encodeURIComponent(clean)}` : clean;
      if (typeof Image === 'undefined') {
        this._img = null;
        this._invalidateStatic();
        this.renderOnce(nowMs());
        return;
      }

      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        if (mySeq !== this.loadSeq || this.destroyed) return;
        this._img = img;
        this._invalidateStatic();
        this.renderOnce(nowMs());
      };
      img.onerror = () => {
        if (mySeq !== this.loadSeq || this.destroyed) return;
        this._img = null;
        this._invalidateStatic();
        this.renderOnce(nowMs());
      };
      img.src = src;
    }

    destroy() {
      this.destroyed = true;
      this._stopHoverLoop();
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
      this._staticCanvas = null;
      this._miniStaticCanvas = null;
      this._img = null;
    }

    _invalidateStatic() {
      this._staticKey = '';
      this._mainDrawnKey = '';
      this._miniStaticKey = '';
      this._miniDrawnKey = '';
      this._lastRenderedBeat = 0;
    }

    _onVisibility() {
      if (isDocHidden()) {
        this._stopHoverLoop();
      } else if (this.pointer.active && !this.reducedMotion) {
        this._ensureHoverLoop();
      }
    }

    _ensureHoverLoop() {
      if (this.rafId || this.destroyed || this.reducedMotion || isDocHidden()) return;
      if (!this.canvas || !isElementVisible(this.canvas)) return;
      this.lastTs = nowMs();
      this.rafId = requestAnimationFrame(this._onHoverFrame);
    }

    _stopHoverLoop() {
      if (this.rafId) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
    }

    _onHoverFrame(ts) {
      this.rafId = null;
      if (this.destroyed || isDocHidden() || this.reducedMotion) return;
      if (!this.canvas || !isElementVisible(this.canvas)) return;

      const elapsed = ts - this._lastHoverDrawTs;
      if (elapsed >= COVER_HOVER_THROTTLE_MS) {
        const dt = Math.min(0.08, Math.max(0.001, (ts - this.lastTs) / 1000));
        this.lastTs = ts;
        this._lastHoverDrawTs = ts;
        this._lastDrawTs = ts;

        const targetAlpha = this.pointer.active ? 1 : 0;
        this.pointer.smoothAlpha += (targetAlpha - this.pointer.smoothAlpha) * Math.min(1, dt * 12);
        if (!this.pointer.active && this.pointer.smoothAlpha <= 0.015) {
          this.pointer.smoothAlpha = 0;
          this._lastRenderedBeat = 0;
          this._blitStaticMain();
          return;
        }

        const effBeat = this.playing && this.beatEnergy > COVER_BEAT_MIN_ENERGY ? this.beatEnergy : 0;
        this._lastRenderedBeat = effBeat;
        this._renderMainDynamic(effBeat, true);
      }

      if (this.pointer.active || this.pointer.smoothAlpha > 0.015) {
        this.rafId = requestAnimationFrame(this._onHoverFrame);
      }
    }

    /**
     * Sample & cache `{ w, h, lum, edgeMag, edgeAng, r, g, b }` per `(coverUrl, w, h)`
     * using square center-crop, min-max contrast stretch, 3x3 unsharp mask, and Sobel edges.
     */
    _getSampled(sw, sh) {
      if (!this._img) return null;
      const cacheKey = `${this.coverUrl}|${sw}x${sh}`;
      const hit = this._sampleCache.get(cacheKey);
      if (hit) return hit;

      const off = createOffscreenCanvas(sw, sh);
      if (!off) return null;
      const octx = off.getContext('2d', { willReadFrequently: true });
      if (!octx) return null;
      octx.imageSmoothingEnabled = true;

      const iw = this._img.naturalWidth || this._img.width || sw;
      const ih = this._img.naturalHeight || this._img.height || sh;
      const side = Math.min(iw, ih);
      try {
        octx.drawImage(this._img, (iw - side) / 2, (ih - side) / 2, side, side, 0, 0, sw, sh);
      } catch {
        return null;
      }

      let data;
      try {
        data = octx.getImageData(0, 0, sw, sh).data;
      } catch {
        return null;
      }

      const n = sw * sh;
      const lum = new Float32Array(n);
      const rArr = new Uint8Array(n);
      const gArr = new Uint8Array(n);
      const bArr = new Uint8Array(n);
      const hist = new Uint32Array(256);
      let sumRaw = 0;

      for (let i = 0; i < n; i++) {
        const r = data[i * 4];
        const g = data[i * 4 + 1];
        const b = data[i * 4 + 2];
        rArr[i] = r;
        gArr[i] = g;
        bArr[i] = b;
        const l = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        lum[i] = l;
        sumRaw += l;
        hist[Math.min(255, Math.max(0, Math.round(l * 255)))]++;
      }
      const rawMeanLum = sumRaw / Math.max(1, n);

      // 2%..94% percentile contrast stretch so ultra-dark covers with small bright text retain full midtone range
      const loTarget = Math.floor(n * 0.02);
      const hiTarget = Math.min(n - 1, Math.floor(n * 0.94));
      let acc = 0;
      let pLo = 0;
      let pHi = 1;
      let gotLo = false;
      for (let b = 0; b < 256; b++) {
        acc += hist[b];
        if (!gotLo && acc >= loTarget) {
          pLo = b / 255;
          gotLo = true;
        }
        if (acc >= hiTarget) {
          pHi = b / 255;
          break;
        }
      }

      const span = Math.max(0.1, pHi - pLo);
      const st = new Float32Array(n);
      let sumSt = 0;
      for (let i = 0; i < n; i++) {
        const v = clamp((lum[i] - pLo) / span, 0, 1);
        st[i] = v;
        sumSt += v;
      }
      const meanLum = sumSt / Math.max(1, n);

      const sharp = new Float32Array(n);
      const edgeMag = new Float32Array(n);
      const edgeAng = new Float32Array(n);
      for (let y = 0; y < sh; y++) {
        const ym = y > 0 ? y - 1 : 0;
        const yp = y + 1 < sh ? y + 1 : sh - 1;
        const rowM = ym * sw;
        const row0 = y * sw;
        const rowP = yp * sw;
        for (let x = 0; x < sw; x++) {
          const i = row0 + x;
          const xm = x > 0 ? x - 1 : 0;
          const xp = x + 1 < sw ? x + 1 : sw - 1;
          const blur =
            (st[rowM + xm] +
              st[rowM + x] +
              st[rowM + xp] +
              st[row0 + xm] +
              st[i] * 2 +
              st[row0 + xp] +
              st[rowP + xm] +
              st[rowP + x] +
              st[rowP + xp]) /
            10;
          sharp[i] = clamp(st[i] + (st[i] - blur) * 0.95, 0, 1);

          const gx =
            st[rowM + xp] +
            2 * st[row0 + xp] +
            st[rowP + xp] -
            (st[rowM + xm] + 2 * st[row0 + xm] + st[rowP + xm]);
          const gy =
            st[rowP + xm] +
            2 * st[rowP + x] +
            st[rowP + xp] -
            (st[rowM + xm] + 2 * st[rowM + x] + st[rowM + xp]);
          edgeMag[i] = Math.min(1, Math.hypot(gx, gy) * 0.65);
          edgeAng[i] = Math.atan2(gy, gx);
        }
      }

      const sampled = { w: sw, h: sh, lum: sharp, edgeMag, edgeAng, r: rArr, g: gArr, b: bArr, meanLum, rawMeanLum };
      if (this._sampleCache.size >= SAMPLE_CACHE_MAX) {
        const oldestKey = this._sampleCache.keys().next().value;
        if (oldestKey !== undefined) this._sampleCache.delete(oldestKey);
      }
      this._sampleCache.set(cacheKey, sampled);
      return sampled;
    }

    _makeStaticKey(w, h, isMini) {
      return `${this.coverUrl}|${this._img ? '1' : '0'}|${this.coverStyle}|${this.filmTint ? '1' : '0'}|${w}x${h}@${this.dpr}|${isMini ? 'm' : 'f'}`;
    }

    _ensureStaticMain() {
      const w = this.width;
      const h = this.height;
      const isCompact = w <= 48 || h <= 48;
      const key = this._makeStaticKey(w, h, isCompact);
      if (this._staticCanvas && this._staticKey === key) return true;

      const pxW = Math.round(w * this.dpr);
      const pxH = Math.round(h * this.dpr);
      if (!this._staticCanvas) {
        this._staticCanvas = createOffscreenCanvas(pxW, pxH);
      } else if (this._staticCanvas.width !== pxW || this._staticCanvas.height !== pxH) {
        this._staticCanvas.width = pxW;
        this._staticCanvas.height = pxH;
      }
      if (!this._staticCanvas) return false;

      const octx = this._staticCanvas.getContext('2d');
      if (!octx) return false;
      octx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

      if (isCompact) {
        this._drawCompactCover(octx, w, h);
      } else {
        this._drawFullCover(octx, w, h, 0, false);
      }
      this._staticKey = key;
      return true;
    }

    _blitStaticMain() {
      if (!this.ctx || !this.canvas || !isElementVisible(this.canvas)) return;
      const w = this.width;
      const h = this.height;
      const dpr = this.dpr;
      const pxW = Math.round(w * dpr);
      const pxH = Math.round(h * dpr);
      if (this.canvas.width !== pxW || this.canvas.height !== pxH) {
        this.canvas.width = pxW;
        this.canvas.height = pxH;
      }
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (this._ensureStaticMain() && this._staticCanvas) {
        this.ctx.clearRect(0, 0, w, h);
        this.ctx.drawImage(this._staticCanvas, 0, 0, w, h);
      } else {
        const isCompact = w <= 48 || h <= 48;
        if (isCompact) this._drawCompactCover(this.ctx, w, h);
        else this._drawFullCover(this.ctx, w, h, 0, false);
      }
      this._mainDrawnKey = this._makeStaticKey(w, h, w <= 48 || h <= 48);
    }

    _renderMainDynamic(beat, withPointer) {
      if (!this.ctx || !this.canvas || !isElementVisible(this.canvas)) return;
      this._drawFullCover(this.ctx, this.width, this.height, beat, withPointer);
    }

    _blitStaticMini() {
      if (!this.miniCtx || !this.miniCanvas) return;
      const dpr = getDpr();
      if (dpr !== this.dpr) {
        this.dpr = dpr;
        this._miniStaticKey = '';
        this._miniDrawnKey = '';
      }
      if (isElementVisible(this.miniCanvas)) {
        const mRect =
          typeof this.miniCanvas.getBoundingClientRect === 'function'
            ? this.miniCanvas.getBoundingClientRect()
            : { width: this.miniCanvas.width, height: this.miniCanvas.height };
        const rawSide = mRect.width || this.miniCanvas.clientWidth || this.miniSize || 36;
        const measured = Math.max(24, Math.round(rawSide));
        if (measured !== this.miniSize) this.miniSize = measured;
      }
      const side = this.miniSize;
      const pxSide = Math.round(side * dpr);
      if (this.miniCanvas.width !== pxSide || this.miniCanvas.height !== pxSide) {
        this.miniCanvas.width = pxSide;
        this.miniCanvas.height = pxSide;
      }
      this.miniCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const key = this._makeStaticKey(side, side, true);
      if (!this._miniStaticCanvas || this._miniStaticKey !== key) {
        if (!this._miniStaticCanvas) {
          this._miniStaticCanvas = createOffscreenCanvas(pxSide, pxSide);
        } else if (this._miniStaticCanvas.width !== pxSide || this._miniStaticCanvas.height !== pxSide) {
          this._miniStaticCanvas.width = pxSide;
          this._miniStaticCanvas.height = pxSide;
        }
        if (this._miniStaticCanvas) {
          const octx = this._miniStaticCanvas.getContext('2d');
          if (octx) {
            octx.setTransform(dpr, 0, 0, dpr, 0, 0);
            this._drawCompactCover(octx, side, side);
            this._miniStaticKey = key;
          }
        }
      }

      if (this._miniStaticCanvas && this._miniStaticKey === key) {
        this.miniCtx.clearRect(0, 0, side, side);
        this.miniCtx.drawImage(this._miniStaticCanvas, 0, 0, side, side);
      } else {
        this._drawCompactCover(this.miniCtx, side, side);
      }
      this._miniDrawnKey = key;
    }

    renderOnce(ts = nowMs()) {
      this._lastDrawTs = ts;
      if (this.ctx && this.canvas && isElementVisible(this.canvas)) {
        const hasPointer = !this.reducedMotion && (this.pointer.active || this.pointer.smoothAlpha > 0.015);
        const effBeat =
          !this.reducedMotion && this.playing && this.beatEnergy > COVER_BEAT_MIN_ENERGY ? this.beatEnergy : 0;
        const isCompact = this.width <= 48 || this.height <= 48;

        if (!isCompact && this._img && (hasPointer || effBeat > COVER_BEAT_MIN_ENERGY)) {
          this._lastRenderedBeat = effBeat;
          this._drawFullCover(this.ctx, this.width, this.height, effBeat, hasPointer);
        } else {
          this._lastRenderedBeat = 0;
          this._blitStaticMain();
        }
      }

      // Always keep the 36x36 Mini canvas in sync with the active cover (144 blocks once per track load,
      // 0 rAF afterwards) so entering Mini mode never displays a stale previous track thumbnail.
      if (this.miniCtx && this.miniCanvas) {
        this._blitStaticMini();
      }
    }

    _drawNoSignal(ctx, w, h, isFull) {
      const pal = DARK_PALETTE;
      ctx.clearRect(0, 0, w, h);
      const pad = isFull ? 8 : 3;
      const innerW = Math.max(8, w - pad * 2);
      const innerH = Math.max(8, h - pad * 2);
      const cols = isFull ? 20 : 6;
      const rows = isFull ? 14 : 6;
      const cw = innerW / cols;
      const ch = innerH / rows;

      ctx.font = `400 ${isFull ? 8 : 6}px ${MONO_FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = rgba(pal.ghost, 0.46);
      for (let gy = 0; gy < rows; gy++) {
        const cy = pad + (gy + 0.5) * ch;
        for (let gx = 0; gx < cols; gx++) {
          ctx.fillText('·', pad + (gx + 0.5) * cw, cy);
        }
      }

      if (isFull) {
        const label = '[ NO SIGNAL ]';
        ctx.font = `400 9.5px ${MONO_FONT}`;
        const tw = ctx.measureText(label).width + 12;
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
    }

    /**
     * Compact Mini renderer (width <= 48, e.g. 36x36 / 40x40):
     * Crisp 12x12 obsidian halftone pixel-block matrix (3x3px cells, ~2.2px luminous squares
     * on #0e0e0e, 2%-94% contrast stretch + ultra-dark silhouette lift + gentle film tint)
     * so small thumbnails stay razor-sharp and immediately recognizable.
     */
    _drawCompactCover(ctx, w, h) {
      if (!this._img) {
        this._drawNoSignal(ctx, w, h, false);
        return;
      }

      ctx.clearRect(0, 0, w, h);
      const cols = 12;
      const rows = 12;
      const s = this._getSampled(cols, rows);
      if (!s) {
        this._drawNoSignal(ctx, w, h, false);
        return;
      }

      // Apply shadow-preserving adaptive lift so ultra-dark covers stay crisp at 36x36
      const darkSignal = Math.min(s.meanLum, s.rawMeanLum !== undefined ? s.rawMeanLum : s.meanLum);
      const darkness = clamp((0.28 - darkSignal) / 0.2, 0, 1);
      const gamma = clamp(0.8 + s.meanLum * 0.2 - darkness * 0.18, 0.62, 0.96);

      const cellW = w / cols;
      const cellH = h / rows;
      const sqW = Math.max(1.8, Math.round(cellW * 0.733 * 10) / 10); // 2.2px on 3x3px cell at 36x36
      const sqH = Math.max(1.8, Math.round(cellH * 0.733 * 10) / 10);
      const ox = (cellW - sqW) / 2;
      const oy = (cellH - sqH) / 2;

      for (let y = 0; y < rows; y++) {
        const py = y * cellH + oy;
        for (let x = 0; x < cols; x++) {
          const i = y * cols + x;
          const r = s.r[i];
          const g = s.g[i];
          const b = s.b[i];
          const rawL = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
          // Blend 75% stretched luminance + 25% true pixel brightness so dark-bottom water / bright-top sky
          // covers retain faithful top-to-bottom brightness hierarchy AND color signature.
          const baseL = clamp(s.lum[i] * 0.75 + rawL * 0.25, 0, 1);
          if (baseL < 0.04) continue;
          let lifted = Math.pow(baseL, gamma);
          if (s.edgeMag[i] > 0.16) lifted = Math.min(1, lifted + s.edgeMag[i] * 0.08);
          if (lifted < 0.07) continue;
          ctx.fillStyle = blendMiniHalftoneInk(r, g, b, lifted, this.filmTint);
          ctx.fillRect(x * cellW + ox, py, sqW, sqH);
        }
      }
    }

    _drawFullCover(ctx, w, h, beat, withPointer) {
      if (!this._img) {
        this._drawNoSignal(ctx, w, h, true);
        return;
      }

      ctx.clearRect(0, 0, w, h);
      const pad = 6;
      const innerW = Math.max(16, w - pad * 2);
      const innerH = Math.max(16, h - pad * 2);
      const hasBeat = !this.reducedMotion && this.playing && beat > COVER_BEAT_MIN_ENERGY;
      const hasPtr = Boolean(withPointer && !this.reducedMotion && this.pointer.smoothAlpha > 0.015);
      const ptrX = this.pointer.x * w;
      const ptrY = this.pointer.y * h;
      const ptrAlpha = this.pointer.smoothAlpha;
      const ptrScale = Math.min(w, h) / 176;

      if (this.coverStyle === 'braille') {
        const sw = 88;
        const sh = 88;
        const s = this._getSampled(sw, sh);
        if (!s) {
          this._drawNoSignal(ctx, w, h, true);
          return;
        }
        const buf = this._brailleBuf;
        const dots = this._brailleDots;
        const { gamma, threshold } = prepareBrailleBuffer(s, buf, hasBeat, beat);
        for (let y = 0; y < sh; y++) {
          for (let x = 0; x < sw; x++) {
            const idx = y * sw + x;
            const ov = buf[idx];
            const nv = ov >= threshold ? 1 : 0;
            dots[idx] = nv;
            const err = ov - nv;
            if (x + 1 < sw) buf[idx + 1] += err * 0.4375;
            if (y + 1 < sh) {
              if (x > 0) buf[idx + sw - 1] += err * 0.1875;
              buf[idx + sw] += err * 0.3125;
              if (x + 1 < sw) buf[idx + sw + 1] += err * 0.0625;
            }
          }
        }
        const cols = 44;
        const rows = 22;
        const cw = innerW / cols;
        const ch = innerH / rows;
        const radius = 26 * ptrScale;
        ctx.font = `400 ${Math.max(5, Math.round(ch * 0.96))}px ${BRAILLE_FONT}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        for (let cy = 0; cy < rows; cy++) {
          const pxY = pad + (cy + 0.5) * ch;
          for (let cx = 0; cx < cols; cx++) {
            let mask = 0;
            let rS = 0;
            let gS = 0;
            let bS = 0;
            let lS = 0;
            for (let dy = 0; dy < 4; dy++) {
              const rowOff = (cy * 4 + dy) * sw + cx * 2;
              for (let dx = 0; dx < 2; dx++) {
                const pi = rowOff + dx;
                if (dots[pi]) mask |= BRAILLE_BITS[dy][dx];
                rS += s.r[pi];
                gS += s.g[pi];
                bS += s.b[pi];
                lS += s.lum[pi];
              }
            }
            const pxX = pad + (cx + 0.5) * cw;
            if (hasPtr && ptrAlpha > 0.25 && Math.hypot(pxX - ptrX, pxY - ptrY) < radius * ptrAlpha) {
              mask |= 0x18;
            }
            if (!mask) continue;
            const liftedLum = lS > 0 ? Math.pow(lS / 8, gamma) : 0;
            ctx.fillStyle = blendBrailleInk(rS / 8, gS / 8, bS / 8, liftedLum, 0.52, this.filmTint);
            ctx.fillText(String.fromCharCode(0x2800 + mask), pxX, pxY);
          }
        }
        ctx.textAlign = 'start';
      } else if (this.coverStyle === 'hyper') {
        const cols = 44;
        const rows = 36;
        const s = this._getSampled(cols, rows);
        if (!s) {
          this._drawNoSignal(ctx, w, h, true);
          return;
        }
        const cw = innerW / cols;
        const ch = innerH / rows;
        const radius = 28 * ptrScale;
        for (let y = 0; y < rows; y++) {
          const pxY = pad + (y + 0.5) * ch;
          for (let x = 0; x < cols; x++) {
            const i = y * cols + x;
            let l = Math.min(1, s.lum[i] + s.edgeMag[i] * 0.25 + (hasBeat && s.lum[i] > 0.6 ? beat * 0.1 : 0));
            const pxX = pad + (x + 0.5) * cw;
            if (hasPtr) {
              const d = Math.hypot(pxX - ptrX, pxY - ptrY);
              if (d < radius) l = Math.min(1, l + (1 - d / radius) * 0.35 * ptrAlpha);
            }
            if (l < 0.14) continue;
            const bw = Math.max(1.2, (cw - 0.5) * Math.min(1, l * 1.15));
            const bh = l > 0.72 ? Math.max(2.1, ch * 0.46) : Math.max(1.2, ch * 0.3);
            ctx.fillStyle = blendFilmTint(
              s.r[i],
              s.g[i],
              s.b[i],
              0.45,
              Math.min(0.98, 0.32 + l * 0.68),
              this.filmTint
            );
            ctx.fillRect(pxX - bw / 2, pxY - bh / 2, bw, bh);
          }
        }
      } else if (this.coverStyle === 'subblock') {
        const cols = 46;
        const rows = 46;
        const s = this._getSampled(cols, rows);
        if (!s) {
          this._drawNoSignal(ctx, w, h, true);
          return;
        }
        const cw = innerW / cols;
        const ch = innerH / rows;
        const radius = 26 * ptrScale;
        for (let y = 0; y < rows; y++) {
          const pxY = pad + (y + 0.5) * ch;
          for (let x = 0; x < cols; x++) {
            const i = y * cols + x;
            let l = Math.min(1, s.lum[i] + (hasBeat && s.lum[i] > 0.65 ? beat * 0.08 : 0));
            if (hasPtr) {
              const pxX = pad + (x + 0.5) * cw;
              const d = Math.hypot(pxX - ptrX, pxY - ptrY);
              if (d < radius) l = Math.min(1, l + (1 - d / radius) * 0.28 * ptrAlpha);
            }
            const q = Math.round(l * 6) / 6;
            if (q < 0.1) continue;
            ctx.fillStyle = blendFilmTint(
              s.r[i],
              s.g[i],
              s.b[i],
              0.62,
              Math.min(0.96, 0.18 + q * 0.78),
              this.filmTint
            );
            ctx.fillRect(pad + x * cw + 0.3, pad + y * ch + 0.3, Math.max(1, cw - 0.6), Math.max(1, ch - 0.6));
          }
        }
      } else {
        // 'ascii60': 52x32 edge-guided sharpened ASCII
        const cols = 52;
        const rows = 32;
        const s = this._getSampled(cols, rows);
        if (!s) {
          this._drawNoSignal(ctx, w, h, true);
          return;
        }
        const cw = innerW / cols;
        const ch = innerH / rows;
        const radius = 26 * ptrScale;
        const fontSize = clamp(Math.round(ch * 1.08 * 2) / 2, 4.5, 6.5);
        ctx.font = `400 ${fontSize}px ${MONO_FONT}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        for (let y = 0; y < rows; y++) {
          const pxY = pad + (y + 0.5) * ch;
          for (let x = 0; x < cols; x++) {
            const i = y * cols + x;
            let l = Math.min(1, s.lum[i] + (hasBeat && s.lum[i] > 0.62 ? beat * 0.12 : 0));
            const pxX = pad + (x + 0.5) * cw;
            if (hasPtr) {
              const d = Math.hypot(pxX - ptrX, pxY - ptrY);
              if (d < radius) l = Math.min(1, l + (1 - d / radius) * 0.3 * ptrAlpha);
            }
            let glyph = ASCII60_RAMP[Math.min(ASCII60_RAMP.length - 1, Math.round(l * (ASCII60_RAMP.length - 1)))];
            if (s.edgeMag[i] > 0.42 && l > 0.22) {
              const deg = ((s.edgeAng[i] * 180) / Math.PI + 180) % 180;
              glyph = deg < 22 || deg >= 158 ? '|' : deg < 68 ? '/' : deg < 112 ? '_' : '\\';
            }
            if (glyph === ' ') continue;
            ctx.fillStyle = blendFilmTint(
              s.r[i],
              s.g[i],
              s.b[i],
              0.52,
              Math.min(0.98, 0.35 + l * 0.65),
              this.filmTint
            );
            ctx.fillText(glyph, pxX, pxY);
          }
        }
        ctx.textAlign = 'start';
      }
    }
  }

  // =========================================================================
  // 2. Dark Obsidian Stacked 2px Micro-Block Waveform Scrubber
  // =========================================================================
  const CUE_LABEL_TEXT = '主播串场 · 尾奏';
  const CUE_LABEL_NUM = '15秒';
  const CALM_BAR_AMP = 0.28;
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

      this.barCount = 54;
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

      this.width = 420;
      this.height = 28;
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
      const w = Math.max(120, Math.round(rect.width || this.canvas.clientWidth || 420));
      const h = Math.max(22, Math.round(rect.height || this.canvas.clientHeight || 28));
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
      return clamp(0.18 + (0.6 * peak + 0.4 * avg) * 0.82, 0.18, 1);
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
      if (patch.theme !== undefined) this.theme = 'dark';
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

      // ArrowUp / ArrowDown are left to global volume shortcuts.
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
        this.playing &&
        this._cueVisible() &&
        this.cueState === 'pending' &&
        !isDocHidden() &&
        !detectReducedMotion() &&
        this.canvas &&
        isElementVisible(this.canvas);
      if (need && !this.pulseRaf) {
        this.pulseRaf = requestAnimationFrame(this._onPulseFrame);
      } else if (!need && this.pulseRaf) {
        cancelAnimationFrame(this.pulseRaf);
        this.pulseRaf = null;
      }
    }

    _onPulseFrame(ts) {
      this.pulseRaf = null;
      if (ts - this.lastPulseTs >= 55) {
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
      const pal = paletteFor();

      ctx.clearRect(0, 0, w, h);

      const compact = h <= 32;
      const waveTop = compact ? 7 : 13;
      const waveBottom = h - (compact ? 4 : 8);
      const waveH = Math.max(12, waveBottom - waveTop);
      const unitPitch = BLOCK_H + BLOCK_GAP;
      const maxBlocks = Math.max(4, Math.floor((waveH + 1) / unitPitch));

      const progress = this.duration > 0 ? clamp(this.currentTime / this.duration, 0, 1) : 0;
      const playX = progress * w;

      const showCue = this._cueVisible();
      const cueState = this.cueState;
      const isSilent = cueState === 'silent';
      const outroRatio = this._outroRatio();
      const outroX = Math.round(outroRatio * w) + 0.5;

      const pendingPulse = 0.5 + 0.5 * Math.sin((ts / 1400) * Math.PI * 2);
      const cueRgb = pal.human; // #e59a3c
      const cueAlpha = cueState === 'ready' ? 1 : isSilent ? 0.82 : 0.84 + 0.16 * pendingPulse;

      const playedInk = rgba(pal.text, 0.96); // Chalk #f3f3f3
      const unplayedInk = rgba(pal.unplayed, 1); // #5c5c5c
      const hoverPreviewInk = rgba(pal.muted, 0.8);
      const outroUnplayedInk = isSilent ? rgba(cueRgb, 0.36) : rgba(cueRgb, 0.48);

      const hoverTarget = this.hoverRatio;
      const previewLo = hoverTarget !== null ? Math.min(progress, hoverTarget) : -1;
      const previewHi = hoverTarget !== null ? Math.max(progress, hoverTarget) : -1;

      const cols = w < 300 ? Math.max(36, Math.min(this.barCount, Math.floor(w / 5))) : this.barCount;
      const step = w / cols;
      const barW = Math.max(2, Math.floor((step - 1.5) * 2) / 2);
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

        // Strict >= 2 stacked 2px horizontal slice floor on BOTH played & unplayed bars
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

      // 30s bottom ticks along subtle baseline
      this._drawTickRuler(ctx, w, h, compact, pal);

      // -15s outro marker (ONLY when duration > 15)
      let cueLabelShown = false;
      if (showCue) {
        const baseY = Math.round(waveBottom + 0.5) + 0.5;
        ctx.strokeStyle = rgba(cueRgb, isSilent ? 0.5 : 0.85);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(outroX, baseY);
        ctx.lineTo(w, baseY);
        ctx.stroke();

        ctx.save();
        ctx.strokeStyle = rgba(cueRgb, cueAlpha);
        ctx.lineWidth = 1;
        if (typeof ctx.setLineDash === 'function') ctx.setLineDash([2, 2]);
        ctx.beginPath();
        ctx.moveTo(outroX, compact ? 9 : 11);
        ctx.lineTo(outroX, baseY);
        ctx.stroke();
        ctx.restore();

        const nearCue =
          this.hoverRatio !== null && !this.dragging && Math.abs(this.hoverRatio * w - outroX) <= 14;
        cueLabelShown = !this.dragging && (nearCue || (this.focused && this.hoverRatio === null));

        if (cueLabelShown) {
          this._drawCueLabel(ctx, w, outroX, compact, pal, cueRgb);
        } else {
          ctx.font = `400 ${compact ? 8.5 : 9.5}px ${MONO_FONT}`;
          const tag = `-${Math.round(this.outroLeadSec)}s`;
          const tw = ctx.measureText(tag).width;
          const tx = clamp(outroX - tw / 2, 2, w - tw - 2);
          ctx.fillStyle = rgba(cueRgb, cueAlpha);
          ctx.textBaseline = 'middle';
          ctx.fillText(tag, tx, compact ? 4.5 : 6);
        }
      }

      // Hover / drag ghost line + bracketed [MM:SS] tooltip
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
          ctx.font = `400 9px ${MONO_FONT}`;
          const tw = Math.ceil(ctx.measureText(previewText).width + 8);
          const bx = clamp(Math.round(hx - tw / 2), 1, w - tw - 1);
          const byTop = Math.max(1, h - 13);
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

      // Gap-snapped 1px Chalk playhead with 5x4 top cap
      if (this.duration > 0 || this.playing) {
        const snappedX = this.duration > 0 ? playedCols * step : playX;
        const cx = Math.round(clamp(snappedX, 2, w - 3));
        const flashing = ts < this.flashUntil;
        ctx.fillStyle = pal.cursor;
        ctx.fillRect(cx, waveTop - 1, flashing ? 2 : 1, waveBottom - waveTop + 2);
        const capW = flashing ? 6 : 5;
        const capH = flashing ? 5 : 4;
        ctx.fillRect(cx - Math.floor(capW / 2), Math.max(1, waveTop - 3), capW, capH);
      }
    }

    _drawTickRuler(ctx, w, h, compact, pal) {
      const y = h - (compact ? 2 : 5);
      ctx.fillStyle = rgba(pal.ghost, 0.55);
      const dotSpacing = 8;
      for (let x = 4; x < w - 2; x += dotSpacing) {
        ctx.fillRect(x, y, 1, 1);
      }
      if (this.duration >= 30) {
        ctx.fillStyle = rgba(pal.compass, 0.8);
        for (let sec = 30; sec < this.duration; sec += 30) {
          const tx = Math.round((sec / this.duration) * w);
          if (tx > 2 && tx < w - 2) {
            ctx.fillRect(tx, y - (compact ? 1 : 2), 1, compact ? 2 : 3);
          }
        }
      }
    }

    _drawCueLabel(ctx, w, outroX, compact, pal, cueRgb) {
      const sz = compact ? 9.5 : 11;
      const cjkFont = `400 ${sz}px ${CJK_FONT}`;
      const monoFont = `400 ${sz}px ${MONO_FONT}`;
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
      ctx.fillText(CUE_LABEL_TEXT, tx, compact ? 5 : 6.5);
      ctx.font = monoFont;
      ctx.fillText(CUE_LABEL_NUM, tx + textW + 2, compact ? 5 : 6.5);
    }
  }

  // =========================================================================
  // 3. Dark Obsidian Dynamic Emotional Coordinate Pad (XY Touchpad)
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

      this.width = 312;
      this.height = 106;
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
      const w = Math.max(120, Math.round(rect.width || this.canvas.clientWidth || 312));
      const h = Math.max(76, Math.round(rect.height || this.canvas.clientHeight || 106));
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
      // Quadrant badges live cleanly outside .mood-pad-frame, so the entire canvas is a true
      // linear coordinate plane with zero corner-badge collision or projection distortion.
      const padX = 15;
      const padY = 10;
      const gridPadX = 14;
      const gridPadY = 10;
      return {
        padX,
        padY,
        innerW: Math.max(40, w - padX * 2),
        innerH: Math.max(28, h - padY * 2),
        gridPadX,
        gridPadY,
        gridW: Math.max(40, w - gridPadX * 2),
        gridH: Math.max(24, h - gridPadY * 2),
      };
    }

    /**
     * Keep visual (+) reticle (24x14) cleanly inside the canvas border with zero corner clipping.
     */
    _placeReticleAvoidingCorners(rawX, rawY, w, h) {
      return {
        x: clamp(rawX, 14, Math.max(14, w - 14)),
        y: clamp(rawY, 9, Math.max(9, h - 9)),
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
        // Arrow keys preview only; commit happens on Enter / Shift+Enter / blur.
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
      const pal = paletteFor();
      const human = pal.human;
      ctx.clearRect(0, 0, w, h);

      const { padX, padY, innerW, innerH, gridPadX, gridPadY, gridW, gridH } = this._layout(w, h);
      const rawPuckX = padX + ((this.dispX + 1) / 2) * innerW;
      const rawPuckY = padY + ((1 - this.dispY) / 2) * innerH;
      const placed = this._placeReticleAvoidingCorners(rawPuckX, rawPuckY, w, h);
      const puckPx = placed.x;
      const puckPy = placed.y;
      const busyPulse = this.busy ? 0.5 + 0.5 * Math.sin(ts * 0.009) : 0;

      // 1) Center hairline axes (rgba(71,71,71,0.72)) across symmetric grid box
      const midX = Math.round(gridPadX + gridW / 2) + 0.5;
      const midY = Math.round(gridPadY + gridH / 2) + 0.5;
      ctx.strokeStyle = 'rgba(71, 71, 71, 0.72)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(gridPadX, midY);
      ctx.lineTo(w - gridPadX, midY);
      ctx.moveTo(midX, gridPadY);
      ctx.lineTo(midX, h - gridPadY);
      ctx.stroke();

      let hoverPx = null;
      let hoverPy = null;
      if (this.hover && !this.dragging) {
        hoverPx = padX + ((this.hover.x + 1) / 2) * innerW;
        hoverPy = padY + ((1 - this.hover.y) / 2) * innerH;
      }

      // 2) Crisp 17x5 Maple Mono `·` grid with strictly isotropic Euclidean pixel-distance
      // warm-amber `:` / `+` ripple around (+) (zero anisotropic aspect warp between X and Y).
      const cols = 17;
      const rows = 5;
      ctx.font = `400 9px ${MONO_FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      for (let r = 0; r < rows; r++) {
        const gy = gridPadY + (r / (rows - 1)) * gridH;
        for (let c = 0; c < cols; c++) {
          const gx = gridPadX + (c / (cols - 1)) * gridW;
          if (Math.abs(gx - puckPx) < 18 && Math.abs(gy - puckPy) < 12) continue;
          const dPx = Math.hypot(gx - puckPx, gy - puckPy);

          if (dPx <= 28) {
            const alpha = clamp(0.84 + busyPulse * 0.14, 0.8, 0.98);
            ctx.fillStyle = rgba(human, alpha);
            ctx.fillText('+', gx, gy);
          } else if (dPx <= 48) {
            ctx.fillStyle = rgba(human, 0.78);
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
                : 'rgba(92, 92, 92, 0.58)';
            ctx.fillText('·', gx, gy);
          }
        }
      }

      // 3) Strictly symmetric 4-edge outer amber axis ticks tracking exact (puckPx, puckPy)
      // across the entire [-1, +1] coordinate plane (zero corner badges inside the canvas).
      const tickX = Math.round(clamp(puckPx, 8, Math.max(8, w - 8))) + 0.5;
      const tickY = Math.round(clamp(puckPy, 6, Math.max(6, h - 6))) + 0.5;
      const topTickBlocked = puckPy - 7 <= 5;
      const botTickBlocked = puckPy + 7 >= h - 5;
      ctx.strokeStyle = '#e59a3c';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(1, tickY);
      ctx.lineTo(5, tickY);
      ctx.moveTo(w - 5, tickY);
      ctx.lineTo(w - 1, tickY);
      if (!topTickBlocked) {
        ctx.moveTo(tickX, 1);
        ctx.lineTo(tickX, 5);
      }
      if (!botTickBlocked) {
        ctx.moveTo(tickX, h - 5);
        ctx.lineTo(tickX, h - 1);
      }
      ctx.stroke();

      // 4) 6-point fading character trail (`+ * : · · ·`) during drag & 600ms after release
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
          if (Math.abs(trPlaced.x - puckPx) < 18 && Math.abs(trPlaced.y - puckPy) < 12) continue;
          ctx.fillStyle = rgba(human, clamp(fade * 0.85, 0.08, 0.85));
          ctx.fillText(TRAIL_GLYPHS[i] || '·', trPlaced.x, trPlaced.y);
        }
      }

      // 5) Busy expanding rectangular hairline frame
      if (this.busy) {
        const ringProg = (ts * 0.0014) % 1;
        const bw = 20 + ringProg * 22;
        const bh = 14 + ringProg * 14;
        ctx.strokeStyle = rgba(human, (1 - ringProg) * 0.72);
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

      // 7) Brightened draggable warm-amber (+) reticle (#f8c97d + crisp hairline ring; [╬] while dragging)
      const rx = Math.round(puckPx - 12);
      const ry = Math.round(puckPy - 7);
      ctx.fillStyle = this.dragging ? 'rgba(248, 201, 125, 0.26)' : 'rgba(242, 183, 101, 0.20)';
      ctx.fillRect(rx, ry, 24, 14);
      ctx.strokeStyle = this.dragging ? 'rgba(248, 201, 125, 0.96)' : 'rgba(248, 201, 125, 0.78)';
      ctx.lineWidth = 1;
      ctx.strokeRect(rx + 0.5, ry + 0.5, 23, 13);
      ctx.font = `500 10px ${MONO_FONT}`;
      ctx.fillStyle = this.dragging ? '#ffe0a3' : '#f8c97d';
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
