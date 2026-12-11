/**
 * [INPUT]: 依赖页面伴生 WebGL2 <canvas> 与播放/语速/鼠标/浓度参数
 * [OUTPUT]: 提供 window.KleinOceanGlRenderer 与 module.exports（含 KLEIN_GL_PRESETS、50 枚 5×7 笔画/浪花图集与 4 层破浪微结构 WebGL2 渲染管线）
 * [POS]: ChrisFM 可选克莱因蓝潮汐背景的独立 GPU 渲染核心，由 public/weather-fx.js 按需懒加载与调度，不可用时自动回退 2D 海浪
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
(function (globalScope) {
  'use strict';

  const CELL_W = 5;
  const CELL_H = 7;
  const RAMP = ' .:-+=o*#@';
  const BINS = 8;
  const WEIGHTS = [
    [1.6, 3],
    [2.8, 5],
    [3.4, 7],
    [3.6, 9],
  ];

  const SEG = 7;
  const REF_W = 1080;
  const REF_H = 1772;
  const REF_STRANDS = 160000;

  const KLEIN_GL_PRESETS = {
    klein_ascii: {
      schemeStyle: 0.0,
      renderMode: 0, // 5x7 rotating directional strokes + seafoam glyphs
      waveMode: 0, // rolling swell
      swell: 1.18,
      foamAmt: 1.05,
      kleinSat: 0.88,
      quietStrength: 0.56,
      lumaCap: 0.46,
      exposure: { 1: 0.38, 2: 0.56, 3: 0.76 },
      pixelated: true,
    },
    klein_silk: {
      schemeStyle: 1.0,
      renderMode: 1, // continuous FLOW silk strands + 4-layer organic reticulated seafoam lace
      waveMode: 1, // tidal surge
      swell: 1.32,
      foamAmt: 1.15,
      kleinSat: 1.06,
      quietStrength: 0.54,
      lumaCap: 0.48,
      exposure: { 1: 0.40, 2: 0.58, 3: 0.78 },
      pixelated: false,
    },
    klein_dual: {
      schemeStyle: 2.0,
      renderMode: 2, // dual-phase fusion: 5x7 strokes in troughs + silk foam crests & spray sparks
      waveMode: 2, // cross surf
      swell: 1.25,
      foamAmt: 1.10,
      kleinSat: 0.98,
      quietStrength: 0.54,
      lumaCap: 0.46,
      exposure: { 1: 0.38, 2: 0.54, 3: 0.72 },
      pixelated: false,
    },
  };

  const FONT5X7 = {
    ' ': ['.....', '.....', '.....', '.....', '.....', '.....', '.....'],
    '.': ['.....', '.....', '.....', '.....', '.....', '..#..', '.....'],
    ':': ['.....', '.....', '..#..', '.....', '.....', '..#..', '.....'],
    '-': ['.....', '.....', '.....', '.###.', '.....', '.....', '.....'],
    '+': ['.....', '.....', '..#..', '.###.', '..#..', '.....', '.....'],
    '=': ['.....', '.....', '.###.', '.....', '.###.', '.....', '.....'],
    'o': ['.....', '.....', '..##.', '.#..#', '.#..#', '..##.', '.....'],
    '*': ['.....', '..#..', '#.#.#', '.###.', '#.#.#', '..#..', '.....'],
    '#': ['.....', '.#.#.', '#####', '.#.#.', '#####', '.#.#.', '.....'],
    '@': ['..##.', '.#..#', '.#.##', '.#.##', '.#...', '..###', '.....'],
  };

  // 8 Dedicated Seafoam & Airborne Spray 5x7 Glyphs (indices 42..49, 4x6 active box)
  const FOAM5X7 = [
    ['.....', '.....', '..#..', '.....', '.....', '.....', '.....'],
    ['.....', '...#.', '.....', '.....', '.#...', '.....', '.....'],
    ['.....', '.##..', '#..#.', '.##..', '.....', '.....', '.....'],
    ['.....', '..#..', '.....', '#..#.', '.....', '.#...', '.....'],
    ['.....', '..#..', '.###.', '..#..', '.....', '.....', '.....'],
    ['.....', '.....', '.##..', '#..#.', '.....', '.....', '.....'],
    ['.....', '.##..', '#..#.', '.....', '.##..', '#..#.', '.....'],
    ['.....', '.###.', '#..#.', '#....', '..#..', '.....', '.....'],
  ];

  function mulberry32(seed) {
    let a = seed | 0;
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function strokeGlyph(theta, halfLen, halfThick) {
    const rows = [];
    const dx = Math.cos(theta);
    const dy = Math.sin(theta);
    const cx = 1.5;
    const cy = 3.5;
    for (let y = 0; y < CELL_H; y++) {
      let row = '';
      for (let x = 0; x < CELL_W; x++) {
        let hit = 0;
        if (x !== CELL_W - 1 && y !== 0) {
          for (let sy = 0; sy < 4; sy++) {
            for (let sx = 0; sx < 4; sx++) {
              const px = x + (sx + 0.5) / 4 - cx;
              const py = y + (sy + 0.5) / 4 - cy;
              const along = px * dx + py * dy;
              const across = Math.abs(-px * dy + py * dx);
              if (across <= halfThick && Math.abs(along) <= halfLen) hit++;
            }
          }
        }
        row += hit >= 5 ? '#' : '.';
      }
      rows.push(row);
    }
    return rows;
  }

  function litCount(rows) {
    let c = 0;
    for (let i = 0; i < rows.length; i++) {
      const s = rows[i];
      for (let j = 0; j < s.length; j++) if (s[j] === '#') c++;
    }
    return c;
  }

  function fitStroke(theta, halfLen, target) {
    let best = null;
    let bestCost = Infinity;
    for (let hl = 0.8; hl <= 4.6; hl += 0.1) {
      for (let ht = 0.2; ht <= hl * 0.5; ht += 0.05) {
        const g = strokeGlyph(theta, hl, ht);
        const cost = Math.abs(litCount(g) - target) * 10 + Math.abs(hl - halfLen) + ht * 0.1;
        if (cost < bestCost) {
          best = g;
          bestCost = cost;
        }
      }
    }
    return best;
  }

  let cachedSharedAtlas = null;
  function getSharedAtlas() {
    if (cachedSharedAtlas) return cachedSharedAtlas;
    const glyphs = [];
    const flip = (g) => g.slice().reverse();
    for (const ch of RAMP) glyphs.push(flip(FONT5X7[ch]));
    for (let w = 0; w < WEIGHTS.length; w++) {
      for (let b = 0; b < BINS; b++) {
        glyphs.push(fitStroke((b / BINS) * Math.PI, WEIGHTS[w][0], WEIGHTS[w][1]));
      }
    }
    for (const fg of FOAM5X7) glyphs.push(flip(fg));

    const covers = new Float32Array(glyphs.length);
    for (let i = 0; i < glyphs.length; i++) covers[i] = litCount(glyphs[i]) / (CELL_W * CELL_H);
    const W = CELL_W * glyphs.length;
    const data = new Uint8Array(W * CELL_H * 4);
    for (let gi = 0; gi < glyphs.length; gi++) {
      const g = glyphs[gi];
      for (let y = 0; y < CELL_H; y++) {
        for (let x = 0; x < CELL_W; x++) {
          if (g[y][x] !== '#') continue;
          const o = (y * W + gi * CELL_W + x) * 4;
          data[o] = data[o + 1] = data[o + 2] = data[o + 3] = 255;
        }
      }
    }
    cachedSharedAtlas = {
      data,
      width: W,
      height: CELL_H,
      count: glyphs.length,
      strokes: RAMP.length,
      foamBase: RAMP.length + WEIGHTS.length * BINS,
      covers,
    };
    return cachedSharedAtlas;
  }

  function gaussBlur(src, w, h, sigma) {
    const r = Math.max(1, Math.ceil(sigma * 3));
    const k = new Float32Array(2 * r + 1);
    let sum = 0;
    for (let i = -r; i <= r; i++) {
      const v = Math.exp(-(i * i) / (2 * sigma * sigma));
      k[i + r] = v;
      sum += v;
    }
    for (let i = 0; i < k.length; i++) k[i] /= sum;
    const tmp = new Float32Array(w * h);
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        let s = 0;
        for (let i = -r; i <= r; i++) s += src[row + clamp(x + i, 0, w - 1)] * k[i + r];
        tmp[row + x] = s;
      }
    }
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        let s = 0;
        for (let i = -r; i <= r; i++) s += tmp[clamp(y + i, 0, h - 1) * w + x] * k[i + r];
        out[row + x] = s;
      }
    }
    return out;
  }

  function normalisePercentile(a) {
    const sorted = Float32Array.from(a).sort();
    const lo = sorted[Math.floor(a.length * 0.01)];
    const hi = sorted[Math.floor(a.length * 0.99)];
    const inv = 1 / Math.max(hi - lo, 1e-6);
    const out = new Float32Array(a.length);
    for (let i = 0; i < a.length; i++) out[i] = clamp((a[i] - lo) * inv, 0, 1);
    return out;
  }

  function deriveMaps(sourceCanvas, mapWidth = 300) {
    const sw = sourceCanvas.width || 520;
    const sh = sourceCanvas.height || 700;
    const w = mapWidth;
    const h = Math.max(2, Math.round((w * sh) / sw));
    const scale = w / 640;
    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    const g = cv.getContext('2d', { willReadFrequently: true });
    g.drawImage(sourceCanvas, 0, 0, w, h);
    const px = g.getImageData(0, 0, w, h).data;

    const L = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const dstRow = (h - 1 - y) * w;
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        L[dstRow + x] = (0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]) / 255;
      }
    }
    const ridge = normalisePercentile(gaussBlur(L, w, h, Math.max(2.0, 14 * scale)));
    const clump = normalisePercentile(gaussBlur(L, w, h, Math.max(1.2, 3.5 * scale)));
    const fine = gaussBlur(L, w, h, Math.max(0.7, 1.0 * scale));

    const gxx = new Float32Array(w * h);
    const gyy = new Float32Array(w * h);
    const gxy = new Float32Array(w * h);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        const gx = (fine[i + 1] - fine[i - 1]) * 0.5;
        const gy = (fine[i + w] - fine[i - w]) * 0.5;
        gxx[i] = gx * gx;
        gyy[i] = gy * gy;
        gxy[i] = gx * gy;
      }
    }
    const jSigma = Math.max(1.4, 4.0 * scale);
    const Jxx = gaussBlur(gxx, w, h, jSigma);
    const Jyy = gaussBlur(gyy, w, h, jSigma);
    const Jxy = gaussBlur(gxy, w, h, jSigma);

    const data = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      const tr = Jxx[i] + Jyy[i] + 1e-9;
      const vx = -(Jxx[i] - Jyy[i]) / tr;
      const vy = -(2 * Jxy[i]) / tr;
      data[i * 4] = Math.round(ridge[i] * 255);
      data[i * 4 + 1] = Math.round(clump[i] * 255);
      data[i * 4 + 2] = Math.round((0.5 + 0.5 * vx) * 255);
      data[i * 4 + 3] = Math.round((0.5 + 0.5 * vy) * 255);
    }
    return { data, width: w, height: h };
  }

  let cachedBaseSource = null;
  function getBaseGrainSource() {
    if (cachedBaseSource) return cachedBaseSource;
    const W = 520;
    const H = 700;
    const cv = document.createElement('canvas');
    cv.width = W;
    cv.height = H;
    const ctx = cv.getContext('2d');
    const rand = mulberry32(707);
    ctx.fillStyle = '#081226';
    ctx.fillRect(0, 0, W, H);
    const strokes = Math.round((W * H) / 26);
    ctx.lineCap = 'round';
    for (let i = 0; i < strokes; i++) {
      const xn = rand();
      const yn = rand();
      const x = xn * W;
      const y = yn * H;
      const ang = -0.38 + Math.sin(xn * 4.5 + yn * 3.6) * 0.34 + (rand() - 0.5) * 0.16;
      const len = (14 + rand() * 32) * (W / 440);
      const shade = 0.25 + 0.75 * rand();
      const c = Math.round(lerp(24, 210, Math.pow(shade, 1.3)));
      ctx.strokeStyle = `rgba(${Math.round(c * 0.52)},${Math.round(c * 0.74)},${Math.min(255, Math.round(c * 1.18))},${(0.28 + shade * 0.42).toFixed(2)})`;
      ctx.lineWidth = (0.9 + rand() * 1.6) * (W / 440);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo(
        x + Math.cos(ang - 0.18) * len * 0.5,
        y + Math.sin(ang - 0.18) * len * 0.5,
        x + Math.cos(ang) * len,
        y + Math.sin(ang) * len
      );
      ctx.stroke();
    }
    cachedBaseSource = { canvas: cv, maps: deriveMaps(cv, 300) };
    return cachedBaseSource;
  }

  function compileShader(gl, type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh);
      gl.deleteShader(sh);
      throw new Error(`Shader error:\n${log}`);
    }
    return sh;
  }

  function createProgram(gl, vsSrc, fsSrc) {
    const prog = gl.createProgram();
    const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(prog);
      gl.deleteProgram(prog);
      throw new Error(`Link error:\n${log}`);
    }
    return prog;
  }

  function isMobileGpuProfile() {
    const nav = globalScope && globalScope.navigator;
    const ua = String(nav?.userAgent || '');
    const platform = String(nav?.platform || '');
    const maxTouch = Number(nav?.maxTouchPoints) || 0;
    const isIOS = /iP(?:hone|od|ad)/i.test(ua) || (platform === 'MacIntel' && maxTouch > 1);
    const isMobileUa = isIOS || /Android|Mobile|MicroMessenger/i.test(ua);
    if (isMobileUa) return true;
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

  function clampBackingDims(cssW, cssH, { mobile = false } = {}) {
    const rawW = Math.max(120, Math.round(Number(cssW) || 520));
    const rawH = Math.max(120, Math.round(Number(cssH) || 700));
    const maxW = mobile ? 320 : 540;
    const maxH = mobile ? 480 : 740;
    const scale = Math.min(1, maxW / rawW, maxH / rawH);
    const W = Math.max(160, Math.round(rawW * scale));
    const H = Math.max(160, Math.round(rawH * scale));
    return { W, H };
  }

  class KleinOceanGlRenderer {
    static get PRESETS() {
      return KLEIN_GL_PRESETS;
    }

    static getPreset(mode) {
      return KLEIN_GL_PRESETS[String(mode || '').trim().toLowerCase()] || KLEIN_GL_PRESETS.klein_ascii;
    }

    static getSharedAtlasMeta() {
      const atlas = getSharedAtlas();
      return {
        count: atlas.count,
        strokes: atlas.strokes,
        foamBase: atlas.foamBase,
        width: atlas.width,
        height: atlas.height,
      };
    }

    constructor(canvas, opts = {}) {
      if (!canvas || typeof canvas.getContext !== 'function') {
        throw new Error('Canvas unavailable');
      }
      this.canvas = canvas;
      this.destroyed = false;
      this.lost = false;
      this.mobile = opts.mobile !== undefined ? Boolean(opts.mobile) : isMobileGpuProfile();
      this.density = clamp(Number(opts.density) || (this.mobile ? 0.42 : 1.0), 0.3, 1.4);
      this.glyphScale = 1.0;
      this.cellW = CELL_W;
      this.cellH = CELL_H;

      const dims = clampBackingDims(opts.width || canvas.clientWidth || 520, opts.height || canvas.clientHeight || 700, {
        mobile: this.mobile,
      });
      this.W = dims.W;
      this.H = dims.H;
      this.canvas.width = this.W;
      this.canvas.height = this.H;

      const gl = canvas.getContext('webgl2', {
        antialias: false,
        alpha: false,
        depth: true,
        preserveDrawingBuffer: false,
        powerPreference: this.mobile ? 'default' : 'high-performance',
      });
      if (!gl) throw new Error('WebGL2 unavailable');
      this.gl = gl;

      this._onContextLost = (e) => {
        if (e && typeof e.preventDefault === 'function') e.preventDefault();
        this.lost = true;
      };
      this._onContextRestored = () => {
        if (this.destroyed) return;
        this.lost = false;
        this._initGpuResources();
      };
      if (typeof canvas.addEventListener === 'function') {
        canvas.addEventListener('webglcontextlost', this._onContextLost, false);
        canvas.addEventListener('webglcontextrestored', this._onContextRestored, false);
      }

      this.atlas = getSharedAtlas();
      this.strandCount = 0;
      this._lastSource = null;
      this._initGpuResources();
    }

    _initGpuResources() {
      const gl = this.gl;
      if (!gl || this.destroyed) return;

      this._locCache = new WeakMap();
      this._rtResources = { fbos: [], rbs: [], texs: [] };
      this._strandBuffers = [];
      this.strandVao = null;
      this.quadVao = null;
      this._quadBuf = null;
      this.texImg = null;
      this.texMap = null;
      this.texAtlas = null;
      this.colorTex = null;
      this.colorFbo = null;
      this.msaaFbo = null;
      this.dirTex = null;
      this.dirFbo = null;
      this.cellTex = null;
      this.cellMetaTex = null;
      this.cellFbo = null;
      this.progGround = null;
      this.progStrandColor = null;
      this.progStrandDir = null;
      this.progReduce = null;
      this.progDraw = null;

      const extFloat = gl.getExtension('EXT_color_buffer_float');
      const extHalf = gl.getExtension('EXT_color_buffer_half_float');
      this.useHalfFloat = this.mobile ? false : this._probeHalfFloat(Boolean(extFloat || extHalf));
      this.maxSamples = this.mobile ? 0 : Math.min(4, gl.getParameter(gl.MAX_SAMPLES) || 0);

      this._initAtlasTexture();
      this._initPrograms();
      this._initQuadGeometry();
      this._initStrandGeometry();
      this._initRenderTargets();

      const src =
        this._lastSource && this._lastSource.canvas && this._lastSource.maps
          ? this._lastSource
          : getBaseGrainSource();
      this._uploadSource(src.canvas, src.maps);
    }

    _probeHalfFloat(hasExt) {
      if (!hasExt) return false;
      const gl = this.gl;
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 4, 4, 0, gl.RGBA, gl.HALF_FLOAT, null);
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.deleteFramebuffer(fbo);
      gl.deleteTexture(tex);
      return ok;
    }

    _loc(prog, name) {
      let map = this._locCache.get(prog);
      if (!map) {
        map = new Map();
        this._locCache.set(prog, map);
      }
      let loc = map.get(name);
      if (loc === undefined) {
        loc = this.gl.getUniformLocation(prog, name);
        map.set(name, loc);
      }
      return loc;
    }

    _initAtlasTexture() {
      const gl = this.gl;
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA8,
        this.atlas.width,
        this.atlas.height,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        this.atlas.data
      );
      this.texAtlas = tex;
    }

    _initPrograms() {
      const gl = this.gl;
      const packColor = this.useHalfFloat
        ? 'vec4 packColor(vec3 c, float foam) { return vec4(c, clamp(foam, 0.0, 1.0)); }'
        : 'vec4 packColor(vec3 c, float foam) { return vec4(clamp(c * 0.25, 0.0, 1.0), clamp(foam, 0.0, 1.0)); }';
      const unpackColor = this.useHalfFloat
        ? 'vec3 unpackRgb(vec4 t) { return clamp(t.rgb, 0.0, 16.0); }'
        : 'vec3 unpackRgb(vec4 t) { return t.rgb * 4.0; }';
      const packDir = this.useHalfFloat
        ? 'vec4 packDir(vec2 v, float w) { return vec4(v * w, w, 1.0); }'
        : 'vec4 packDir(vec2 v, float w) { return vec4(clamp(0.5 + 0.5 * (v * w / 1.5), 0.0, 1.0), clamp(w / 1.5, 0.0, 1.0), 1.0); }';
      const unpackDir = this.useHalfFloat
        ? 'vec3 unpackDir(vec4 t) { return t.rgb; }'
        : 'vec3 unpackDir(vec4 t) { return vec3((t.rg * 2.0 - 1.0) * 1.5, t.b * 1.5); }';
      const packCell = this.useHalfFloat
        ? 'vec4 packCell(vec3 col, float bin, float conf) { return vec4(col, bin + 0.9 * conf); }'
        : 'vec4 packCell(vec3 col, float bin, float conf) { return vec4(clamp(col * 0.25, 0.0, 1.0), clamp((bin + 0.9 * conf) / 8.0, 0.0, 1.0)); }';
      const unpackCell = this.useHalfFloat
        ? 'void unpackCell(vec4 t, out vec3 col, out float bin, out float conf) { col = max(t.rgb, 0.0); bin = floor(t.a); conf = fract(t.a) / 0.9; }'
        : 'void unpackCell(vec4 t, out vec3 col, out float bin, out float conf) { col = t.rgb * 4.0; float a = t.a * 8.0; bin = min(7.0, floor(a)); conf = fract(a) / 0.9; }';

      const TIDE_CORE = `#version 300 es
        precision highp float;
        precision highp int;
        uniform sampler2D tImg, tMap;
        uniform vec2 uRes, uPtrPos, uPtrVel;
        uniform float uT, uSwell, uFoamAmt, uKleinSat, uPtrStr, uBeat, uSchemeStyle;
        uniform int uWaveMode;
        const float TAU = 6.28318530718;

        float hash(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }
        vec2 hash22(vec2 p) {
          vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
          p3 += dot(p3, p3.yzx + 33.33);
          return fract((p3.xx + p3.yz) * p3.zy);
        }
        float pnoise(vec2 p, vec2 per) {
          vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(mod(i, per)), hash(mod(i + vec2(1.0, 0.0), per)), u.x),
                     mix(hash(mod(i + vec2(0.0, 1.0), per)), hash(mod(i + vec2(1.0, 1.0), per)), u.x), u.y);
        }
        float pfbm(vec2 p, vec2 per) {
          float s = 0.0, a = 0.5;
          for (int i = 0; i < 4; i++) { s += a * pnoise(p, per); p *= 2.0; per *= 2.0; a *= 0.5; }
          return s / 0.9375;
        }
        vec2 pvoronoiEdge(vec2 p, vec2 per, float boilRad) {
          vec2 n = floor(p), f = fract(p);
          float d1 = 8.0, d2 = 8.0;
          for (int j = -1; j <= 1; j++) {
            for (int i = -1; i <= 1; i++) {
              vec2 g = vec2(float(i), float(j));
              vec2 h = hash22(mod(n + g, per));
              vec2 o = 0.5 + 0.36 * sin(boilRad + TAU * h);
              vec2 r = g + o - f;
              float d = dot(r, r);
              if (d < d1) { d2 = d1; d1 = d; }
              else if (d < d2) { d2 = d; }
            }
          }
          float f1 = sqrt(max(d1, 0.0));
          return vec2(sqrt(max(d2, 0.0)) - f1, f1);
        }
        float evalSprayCell(vec2 q, float freq, float cycles, float t, vec2 arcDir, float radScale) {
          vec2 gp = q * freq;
          vec2 id = floor(gp), f = fract(gp);
          vec2 h = hash22(id);
          float life = fract(t * cycles + hash(id + 19.7));
          float env = pow(max(sin(3.14159265 * life), 0.0), 1.45);
          float r = mix(0.058, 0.125, h.x) * radScale;
          vec2 arc = arcDir * (life - 0.5) * 0.20 + vec2(0.0, 0.12 * (0.25 - (life - 0.5) * (life - 0.5)));
          vec2 ctr = clamp(0.28 + 0.44 * h + arc, vec2(r + 0.04), vec2(1.0 - r - 0.04));
          float core = 1.0 - smoothstep(r * 0.24, r, length(f - ctr));
          float sparse = smoothstep(0.62, 0.94, h.y);
          return core * env * sparse;
        }

        vec3 toLin(vec3 c) { return pow(max(c, 0.0), vec3(2.2)); }
        vec2 isoOf(vec2 uv) { return vec2(uv.x * uRes.x / uRes.y, uv.y); }
        vec3 moonDir() {
          float az = 2.15 + 0.55 * sin(TAU * uT) + 0.14 * sin(TAU * 2.0 * uT + 1.1);
          float el = 0.72 + 0.22 * sin(TAU * uT + 1.8);
          return normalize(vec3(cos(az), sin(az), el));
        }

        struct WaveGeo {
          float h01;
          float relJ;
          float rel2;
          float breakAct;
          float collide;
          float flowAng;
          float lipRough;
          float perspX;
          float perspY;
          float wNoise1;
          float wNoise2;
          float yn;
        };

        WaveGeo evalWaveGeo(vec2 uv, float phaseLag) {
          WaveGeo W;
          float t = uT - phaseLag;
          float yn = 1.0 - uv.y;
          W.yn = yn;
          float perspY = yn * (1.85 + (1.0 - yn) * 1.05);
          float perspX = (uv.x - 0.5) * (1.35 + (1.0 - yn) * 0.42);
          W.perspX = perspX; W.perspY = perspY;

          float surgeShift = (uWaveMode == 1)
            ? (1.15 * sin(TAU * t) + 0.34 * sin(TAU * 2.0 * t - 0.6))
            : (0.26 * sin(TAU * t));

          float wNoise1 = pfbm(vec2(perspX * 1.65 - 4.0 * t, perspY * 1.15 - 4.0 * t), vec2(4.0, 4.0));
          float wNoise2 = pfbm(vec2(perspX * 2.40 + 4.0 * t, perspY * 1.85 - 4.0 * t), vec2(4.0, 4.0));
          W.wNoise1 = wNoise1; W.wNoise2 = wNoise2;

          float ph1 = (perspY * 2.75 + perspX * 1.38) * 3.14159265
                    - TAU * 3.0 * t + surgeShift + (wNoise1 - 0.5) * 2.25;
          float tang1 = perspX * 0.86 - perspY * 0.51;

          float skew = clamp(0.56 + 0.12 * uSwell, 0.44, 0.70);
          float psi1 = ph1 - skew * sin(ph1);
          float s1 = sin(psi1), c1 = cos(psi1);
          float wave1 = s1 + 0.22 * sin(2.0 * psi1 - 0.34);
          float rel1 = mod(psi1 - 1.5707963 + 3.14159265, TAU) - 3.14159265;

          float ph2 = (perspY * 2.45 - perspX * 1.85) * 3.14159265 - TAU * 2.0 * t + (wNoise2 - 0.5) * 1.95;
          float psi2 = ph2 - 0.50 * sin(ph2);
          float s2 = sin(psi2), c2 = cos(psi2);
          float wave2 = s2 + 0.18 * sin(2.0 * psi2 - 0.28);
          float rel2 = mod(psi2 - 1.5707963 + 3.14159265, TAU) - 3.14159265;
          W.rel2 = rel2;

          float isCross = (uWaveMode == 2) ? 1.0 : 0.0;
          float rawH = mix(wave1, (wave1 * 0.72 + wave2 * 0.52), mix(0.20, 0.56, isCross));
          W.h01 = clamp(rawH * 0.42 + 0.44, 0.0, 1.0);
          float ridge1 = exp(-pow(rel1 / 0.34, 2.0));
          float ridge2 = exp(-pow(rel2 / 0.34, 2.0));
          W.collide = clamp(ridge1 * ridge2 * (0.55 + 0.75 * wNoise2) + max(ridge1, ridge2) * 0.28 * smoothstep(0.52, 0.88, wNoise2), 0.0, 1.0);

          vec2 tOrb = vec2(cos(TAU * t), sin(TAU * t)) * 0.42;
          float jag1 = pnoise(vec2(tang1 * 4.2, (ph1 / TAU) * 2.0) + tOrb, vec2(16.0, 6.0)) - 0.5;
          float jag2 = pnoise(vec2(tang1 * 10.5, (ph1 / TAU) * 4.0) - tOrb * 1.3, vec2(32.0, 12.0)) - 0.5;
          W.relJ = rel1 + jag1 * 0.42 + jag2 * 0.22;
          float pocket = pnoise(vec2(tang1 * 2.2, (ph1 / TAU) * 1.0) + tOrb * 0.6, vec2(12.0, 3.0)) * 0.72 + 0.28 * (jag1 + 0.5);
          W.breakAct = (0.42 + 0.58 * smoothstep(0.14, 0.84, pocket)) * (0.78 + 0.22 * yn);

          float lipW = (W.relJ > 0.0) ? 0.12 : 0.26;
          W.lipRough = clamp(exp(-pow(W.relJ / lipW, 2.0)) * W.breakAct + W.collide * 0.78 * isCross, 0.0, 1.0);

          float baseAng = mix(-0.38, -0.10, isCross) + (wNoise1 - 0.5) * 0.72;
          W.flowAng = baseAng + c1 * 0.52 * uSwell + mix(0.0, c2 * 0.48 * uSwell, isCross);
          return W;
        }

        struct FoamMicro {
          float lipMask;
          float curlRim;
          float undercut;
          float laceWeb;
          float spray;
          float sss;
          float composite;
        };

        FoamMicro evalSeafoamMicro(vec2 uv, WaveGeo W, float sun, bool computeLace) {
          FoamMicro F;
          float isCross = (uWaveMode == 2) ? 1.0 : 0.0;
          float fAmt = uFoamAmt;

          vec2 warpOrb = vec2(cos(TAU * uT), sin(TAU * uT)) * 0.48;
          float lipTurb = pfbm(vec2(W.perspX * 5.8, W.perspY * 5.8) + warpOrb, vec2(16.0, 16.0));
          float relFroth = W.relJ + (lipTurb - 0.5) * 0.36;

          float lipW = (relFroth > 0.0) ? 0.13 : 0.27;
          float lip1 = exp(-pow(relFroth / lipW, 2.0)) * W.breakAct * (0.72 + 0.44 * lipTurb);
          float rim1 = exp(-pow((relFroth - 0.01) / 0.072, 2.0)) * (0.45 + 0.55 * smoothstep(0.32, 0.86, W.breakAct)) * (0.76 + 0.40 * lipTurb);
          float lip2 = exp(-pow((W.rel2 + (lipTurb - 0.5) * 0.26) / 0.15, 2.0)) * smoothstep(0.22, 0.82, W.collide + 0.25) * isCross;
          F.lipMask = clamp(max(max(lip1, lip2 * 0.82), W.collide * 0.90 * isCross) * fAmt, 0.0, 1.0);
          F.curlRim = clamp(max(rim1, lip2 * 0.74) * fAmt, 0.0, 1.0);

          float uc = smoothstep(0.03, 0.26, W.relJ) * (1.0 - smoothstep(0.54, 1.55, W.relJ));
          F.undercut = clamp(uc * (0.60 + 0.40 * W.breakAct) * clamp(uSwell * 0.86, 0.48, 1.18), 0.0, 1.0);

          F.laceWeb = 0.0;
          if (computeLace) {
            float wakeEnv = smoothstep(-2.40, -0.10, W.relJ) * (1.0 - smoothstep(0.04, 0.22, W.relJ))
                          * (0.44 + 0.56 * W.breakAct);
            wakeEnv = clamp(max(wakeEnv, W.collide * 0.78 * isCross) * fAmt, 0.0, 1.0);
            if (wakeEnv > 0.03) {
              float phA = fract(2.0 * uT);
              float phB = fract(2.0 * uT + 0.5);
              float wA = sin(3.14159265 * phA);
              float wB = sin(3.14159265 * phB);
              vec2 drift = vec2(0.38, 0.92);
              vec2 pBase = vec2(W.perspX * 7.2, W.perspY * 5.4) * 1.16;

              vec2 wEddy = vec2(
                pfbm(pBase * 0.42 + warpOrb, vec2(12.0, 12.0)) - 0.5,
                pfbm(pBase * 0.42 - warpOrb + vec2(3.7, 7.1), vec2(12.0, 12.0)) - 0.5
              );
              vec2 wRuff = vec2(
                pnoise(pBase * 1.65 + warpOrb * 1.4, vec2(24.0, 24.0)) - 0.5,
                pnoise(pBase * 1.65 - warpOrb * 1.4 + vec2(5.1, 2.3), vec2(24.0, 24.0)) - 0.5
              );
              vec2 pWarped = pBase + wEddy * 1.52 + wRuff * 0.50;

              vec2 pA = pWarped - drift * (phA * 1.30);
              vec2 pB = pWarped - drift * (phB * 1.30) + vec2(5.3, 2.7);
              vec2 vA = pvoronoiEdge(pA, vec2(24.0, 24.0), TAU * 2.0 * uT);
              vec2 vB = pvoronoiEdge(pB, vec2(24.0, 24.0), TAU * 2.0 * uT + 3.14159265);

              float tearA = pfbm(pA * 0.68 + vec2(1.9, 6.4), vec2(12.0, 12.0));
              float tearB = pfbm(pB * 0.68 + vec2(4.1, 2.2), vec2(12.0, 12.0));
              float maskA = smoothstep(mix(0.58, 0.14, wakeEnv), mix(0.80, 0.42, wakeEnv), tearA);
              float maskB = smoothstep(mix(0.58, 0.14, wakeEnv), mix(0.80, 0.42, wakeEnv), tearB);

              float veinA = mix(0.042, 0.182, wakeEnv) * (0.64 + 0.88 * smoothstep(0.28, 0.72, vA.y)) * (0.72 + 0.56 * tearA);
              float veinB = mix(0.042, 0.182, wakeEnv) * (0.64 + 0.88 * smoothstep(0.28, 0.72, vB.y)) * (0.72 + 0.56 * tearB);

              float netA = (1.0 - smoothstep(0.010, veinA, vA.x)) * maskA;
              float netB = (1.0 - smoothstep(0.010, veinB, vB.x)) * maskB;
              float padA = smoothstep(0.52, 0.94, wakeEnv) * smoothstep(0.18, 0.46, vA.y) * smoothstep(0.22, 0.68, tearA);
              float padB = smoothstep(0.52, 0.94, wakeEnv) * smoothstep(0.18, 0.46, vB.y) * smoothstep(0.22, 0.68, tearB);

              float layerA = clamp(netA * (0.68 + 0.36 * wakeEnv) + padA * 0.84, 0.0, 1.0) * wA;
              float layerB = clamp(netB * (0.68 + 0.36 * wakeEnv) + padB * 0.84, 0.0, 1.0) * wB;
              float combined = 1.0 - (1.0 - layerA) * (1.0 - layerB);

              float micro = 0.0;
              if (wakeEnv > 0.44) {
                vec2 mA = pvoronoiEdge(pA * 2.05 + vec2(2.1, 4.7), vec2(48.0, 48.0), -TAU * 2.0 * uT);
                vec2 mB = pvoronoiEdge(pB * 2.05 + vec2(6.3, 1.9), vec2(48.0, 48.0), -TAU * 2.0 * uT + 3.14159265);
                float mw = mix(0.036, 0.135, wakeEnv);
                float fA = (1.0 - smoothstep(0.008, mw, mA.x)) * maskA * wA;
                float fB = (1.0 - smoothstep(0.008, mw, mB.x)) * maskB * wB;
                micro = (1.0 - (1.0 - fA) * (1.0 - fB)) * smoothstep(0.44, 0.86, wakeEnv);
              }
              F.laceWeb = clamp((combined + micro * 0.36) * smoothstep(0.04, 0.26, wakeEnv), 0.0, 1.0);
            }
          }

          float sprayZone = clamp(
            (smoothstep(-0.08, 0.14, W.relJ) * (1.0 - smoothstep(0.32, 1.12, W.relJ)) * W.breakAct * 1.25
             + smoothstep(0.24, 0.78, W.collide) * isCross * 1.20) * fAmt,
            0.0, 1.0
          );
          F.spray = 0.0;
          if (sprayZone > 0.04) {
            vec2 sq = isoOf(uv);
            float spA = evalSprayCell(sq, 40.0, 4.0, uT, vec2(0.42, 0.78), 1.15);
            float spB = evalSprayCell(sq + vec2(0.37, 0.71), 74.0, 6.0, uT, vec2(0.55, 0.88), 0.95);
            F.spray = clamp((spA + spB * 0.90) * sprayZone, 0.0, 1.0);
          }

          float sssBand = smoothstep(-1.18, -0.18, W.relJ) * (1.0 - smoothstep(-0.08, 0.14, W.relJ));
          F.sss = clamp(sssBand * (0.48 + 0.52 * sun) * (0.58 + 0.42 * W.breakAct) * clamp(uKleinSat, 0.35, 1.35), 0.0, 1.0);

          F.composite = clamp(max(F.lipMask * 0.98, max(F.laceWeb * 0.86, F.spray * 0.88)), 0.0, 1.0);
          return F;
        }

        vec3 shadeKleinOcean(WaveGeo W, FoamMicro F, float sun, float glint, float s, float vSide) {
          float kBoost = uKleinSat;
          vec3 troughA = vec3(0.002, 0.005, 0.016);
          vec3 slopeA  = vec3(0.010, 0.048, 0.215) * (0.80 + 0.24 * kBoost);
          vec3 ridgeA  = vec3(0.028, 0.155, 0.620) * (0.82 + 0.24 * kBoost);
          vec3 colA = mix(troughA, slopeA, smoothstep(0.10, 0.54, W.h01));
          colA = mix(colA, ridgeA, smoothstep(0.44, 0.86, W.h01) * (0.56 + 0.44 * sun));

          vec3 troughB = vec3(0.002, 0.008, 0.044);
          vec3 bodyB   = vec3(0.010, 0.092, 0.540) * (0.78 + 0.28 * kBoost);
          vec3 sunlitB = vec3(0.052, 0.295, 0.960) * (0.82 + 0.24 * kBoost);
          vec3 colB = mix(troughB, bodyB, smoothstep(0.08, 0.50, W.h01));
          colB = mix(colB, sunlitB, smoothstep(0.42, 0.86, W.h01) * (0.60 + 0.40 * sun));

          float styleB = (uSchemeStyle > 1.5) ? 0.62 : clamp(uSchemeStyle, 0.0, 1.0);
          vec3 col = mix(colA, colB, styleB);

          float ucMul = mix(0.16, 0.14, styleB);
          col *= mix(1.0, ucMul, F.undercut);

          vec3 sssCol = mix(vec3(0.016, 0.195, 0.98), vec3(0.012, 0.220, 1.00), styleB);
          float sssW = mix(0.84, 1.06, styleB);
          col += sssCol * F.sss * sssW;

          float foamSmooth = clamp(max(F.lipMask, F.laceWeb), 0.0, 1.0);
          float strandSheen = (0.88 + 0.18 * pow(clamp(s, 0.0, 1.0), 0.55)) * (1.0 - mix(0.16, 0.06, foamSmooth) * vSide * vSide);

          vec3 laceCol = mix(vec3(0.240, 0.520, 0.980), vec3(0.320, 0.620, 1.000), styleB) * strandSheen;
          col = mix(col, laceCol, clamp(F.laceWeb * 0.86, 0.0, 0.90));

          vec3 lipCol = vec3(0.36, 0.66, 1.00) * strandSheen;
          vec3 rimCol = mix(vec3(0.76, 0.90, 1.00), vec3(0.82, 0.93, 1.00), styleB) * strandSheen;
          col = mix(col, lipCol, clamp(F.lipMask * 0.82, 0.0, 0.86));
          col = mix(col, rimCol, clamp(F.curlRim * 0.92, 0.0, 0.94));

          vec3 sprayCol = vec3(0.88, 0.95, 1.00);
          col += sprayCol * F.spray * 1.25;

          vec3 glintTint = mix(vec3(0.36, 0.68, 1.00), vec3(0.84, 0.94, 1.00), smoothstep(0.38, 0.88, F.lipMask));
          col += glintTint * glint * (0.22 + 0.58 * F.lipMask + 0.34 * F.laceWeb + 0.18 * sun);

          col *= mix(mix(0.70, 1.15, pow(clamp(s, 0.0, 1.0), 0.60)), mix(0.90, 1.08, pow(clamp(s, 0.0, 1.0), 0.55)), foamSmooth);
          return clamp(col, 0.0, 1.55);
        }
      `;

      const STRAND_VS = `${TIDE_CORE}
        layout(location = 0) in vec2 aStrand;
        layout(location = 1) in vec2 aRoot;
        layout(location = 2) in vec4 aParam;
        layout(location = 3) in float aDepth;
        out vec2 vRestUv;
        out vec2 vDir;
        out float vS, vSide, vGlintBoost;
        const int SEG_N = ${SEG};

        void main() {
          vec4 m = texture(tMap, aRoot);
          vec2 q = isoOf(aRoot);
          WaveGeo W0 = evalWaveGeo(aRoot, 0.0);

          vec2 sv = m.ba * 2.0 - 1.0;
          float svLen = length(sv);
          float th = svLen > 1e-4 ? 0.5 * atan(sv.y, sv.x) : 0.0;
          vec2 td = vec2(cos(th), sin(th));
          vec2 flowVec = vec2(cos(W0.flowAng), sin(W0.flowAng));
          if (dot(td, flowVec) < 0.0) td = -td;
          float combed = svLen > 1e-4 ? atan(td.y, td.x) : W0.flowAng;
          float base = mix(W0.flowAng, combed, 0.28);

          float sub = pfbm(q * 2.1 - vec2(4.0 * uT, 4.0 * uT), vec2(4.0, 4.0)) * 2.0 - 1.0;
          float own = 0.10 * sin(TAU * 6.0 * uT + aParam.z) + 0.05 * sin(TAU * 9.0 * uT + aParam.z * 1.7);

          vec2 toPtr = isoOf(aRoot - uPtrPos);
          float ptrEnv = uPtrStr * exp(-dot(toPtr, toPtr) * 16.0);
          float ptrSwirl = ptrEnv * (dot(vec2(-flowVec.y, flowVec.x), uPtrVel) * 2.1 + sin(atan(toPtr.y, toPtr.x) * 2.0) * 0.65);

          float lipAtRoot = W0.lipRough;
          float amp = (0.94 + 0.56 * lipAtRoot + uBeat * 0.28) * uSwell;
          float L = aParam.x * (0.82 + 0.50 * W0.h01 + 0.20 * m.g) * mix(1.0, 0.96, lipAtRoot);
          float Width = aParam.y * (1.02 + 0.24 * lipAtRoot);

          int seg = int(aStrand.y + 0.5);
          float sHere = aStrand.y / float(SEG_N);
          vec2 pos = aRoot * uRes;
          vec2 rest = pos;

          float orbAmp = 10.2 * uSwell;
          vec2 orb = vec2(cos(W0.flowAng), sin(W0.flowAng)) * (W0.h01 - 0.45) * orbAmp
                   + vec2(0.0, 1.0) * (lipAtRoot * 7.2 * uSwell);
          pos += orb * (0.32 + 0.68 * sHere);

          float angHere = base, restHere = base;
          for (int i = 0; i <= SEG_N; i++) {
            float s = (i == seg) ? sHere : (float(i) + 0.5) / float(SEG_N);
            WaveGeo Wseg = evalWaveGeo(aRoot, 0.032 * s);
            float waveTurn = sin(TAU * (1.15 * q.x + 0.85 * q.y) - TAU * 3.0 * (uT - 0.03 * s) + 1.8 * sub);
            float crestCurl = (0.50 * lipAtRoot + 0.40 * lipAtRoot * sin(aParam.z * 3.0)) * s;
            float heading = 0.50 * waveTurn + 0.34 * sub + (Wseg.flowAng - W0.flowAng) * 1.45;
            float bend = clamp(heading * amp + own + ptrSwirl + crestCurl, -1.42, 1.42) * pow(max(s, 0.0), 1.08);
            float ra = base + aParam.w * s;
            if (i == seg) { angHere = ra + bend; restHere = ra; break; }
            pos += vec2(cos(ra + bend), sin(ra + bend)) * (L / float(SEG_N));
            rest += vec2(cos(ra), sin(ra)) * (L / float(SEG_N));
          }

          vec2 dir = vec2(cos(angHere), sin(angHere));
          vec2 rdir = vec2(cos(restHere), sin(restHere));
          float side = 0.5 * Width * (1.0 - 0.82 * sHere) * aStrand.x;
          pos += vec2(-dir.y, dir.x) * side;
          rest += vec2(-rdir.y, rdir.x) * side;

          vRestUv = clamp(rest / uRes, 0.001, 0.999);
          vDir = dir;
          vS = sHere;
          vSide = aStrand.x;
          vGlintBoost = ptrEnv * 0.85 + uBeat * 0.28 + lipAtRoot * 0.55;

          float z = 0.92 - 0.86 * (0.54 * W0.h01 + 0.30 * lipAtRoot + 0.16 * aDepth);
          gl_Position = vec4(pos / uRes * 2.0 - 1.0, z, 1.0);
        }
      `;

      const STRAND_FS = `${TIDE_CORE}
        ${packColor}
        in vec2 vRestUv;
        in vec2 vDir;
        in float vS, vSide, vGlintBoost;
        out vec4 fragColor;
        void main() {
          float s = clamp(vS, 0.0, 1.0);
          vec2 uv = gl_FragCoord.xy / uRes;
          vec2 q = isoOf(uv);
          float sun = smoothstep(0.28, 0.76, pfbm(q * 1.25 + vec2(0.0, 4.2) - vec2(2.0 * uT, 2.0 * uT), vec2(2.0, 2.0)));

          WaveGeo W = evalWaveGeo(uv, 0.0);
          FoamMicro F = evalSeafoamMicro(uv, W, sun, true);

          vec3 T = normalize(vec3(vDir, 0.52));
          vec3 H = normalize(moonDir() + vec3(0.0, 0.0, 1.0));
          float th = clamp(dot(T, H), -1.0, 1.0);
          float glint = pow(sqrt(max(0.0, 1.0 - th * th)), 58.0) * smoothstep(0.18, 1.0, s) * (0.35 + 0.65 * vGlintBoost);

          vec3 grain = toLin(texture(tImg, vRestUv).rgb);
          float grainLum = dot(grain, vec3(0.2126, 0.7152, 0.0722));
          vec3 col = shadeKleinOcean(W, F, sun, glint, s, vSide);
          col *= (0.86 + 0.28 * grainLum);
          fragColor = packColor(col, F.composite);
        }
      `;

      const DIR_FS = `#version 300 es
        precision highp float;
        precision highp int;
        ${packDir}
        in vec2 vDir;
        in float vS;
        out vec4 fragColor;
        void main() {
          float w = 0.42 + clamp(vS, 0.0, 1.0);
          vec2 d2 = vec2(vDir.x * vDir.x - vDir.y * vDir.y, 2.0 * vDir.x * vDir.y);
          fragColor = packDir(d2, w);
        }
      `;

      const QUAD_VS = `#version 300 es
        precision highp float;
        precision highp int;
        layout(location = 0) in vec2 aPos;
        out vec2 vUv;
        void main() { vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.999, 1.0); }
      `;

      const GROUND_FS = `${TIDE_CORE}
        ${packColor}
        in vec2 vUv;
        out vec4 fragColor;
        void main() {
          WaveGeo W = evalWaveGeo(vUv, 0.0);
          FoamMicro F = evalSeafoamMicro(vUv, W, 0.45, true);
          vec3 c = shadeKleinOcean(W, F, 0.45, 0.0, 0.35, 0.0) * mix(0.78, 0.42, F.undercut);
          fragColor = packColor(c, F.composite * 0.85);
        }
      `;

      const REDUCE_FS = `${TIDE_CORE}
        ${unpackColor}
        ${unpackDir}
        ${packCell}
        uniform sampler2D tColor, tDir;
        uniform vec2 uCell, uGrid;
        uniform float uGlyphScale;
        layout(location = 0) out vec4 outCell;
        layout(location = 1) out vec4 outMeta;
        void main() {
          vec2 cell = floor(gl_FragCoord.xy);
          vec3 sum = vec3(0.0), mx = vec3(0.0), dir = vec3(0.0);
          float sumFoam = 0.0, maxFoam = 0.0;
          for (int y = 0; y < ${CELL_H}; y++) {
            for (int x = 0; x < ${CELL_W}; x++) {
              vec2 samplePx = cell * uCell + (vec2(float(x), float(y)) + 0.5) * uGlyphScale;
              vec2 uv = clamp(samplePx / uRes, 0.0005, 0.9995);
              vec4 colSamp = texture(tColor, uv);
              vec3 c = unpackRgb(colSamp);
              sum += c; mx = max(mx, c);
              sumFoam += colSamp.a;
              maxFoam = max(maxFoam, colSamp.a);
              dir += unpackDir(texture(tDir, uv));
            }
          }
          float coh = dir.z > 1e-4 ? length(dir.xy) / dir.z : 0.0;
          float cover = dir.z / ${(CELL_W * CELL_H).toFixed(1)};
          float theta = dir.z > 1e-4 ? mod(0.5 * atan(dir.y, dir.x), 3.14159265) : 0.0;
          float bin = mod(floor(theta / (3.14159265 / ${BINS}.0) + 0.5), ${BINS}.0);
          vec3 avgCol = mix(sum / ${(CELL_W * CELL_H).toFixed(1)}, mx, 0.30);
          float conf = clamp(coh * smoothstep(0.14, 0.58, cover), 0.0, 1.0);
          outCell = packCell(avgCol, bin, conf);

          vec2 cUv = clamp((cell + 0.5) / uGrid, 0.001, 0.999);
          WaveGeo Wc = evalWaveGeo(cUv, 0.0);
          FoamMicro Fc = evalSeafoamMicro(cUv, Wc, 0.55, false);
          outMeta = vec4(sumFoam / ${(CELL_W * CELL_H).toFixed(1)}, maxFoam, max(Fc.curlRim, Fc.lipMask * 0.72), Fc.undercut);
        }
      `;

      const DRAW_FS = `#version 300 es
        precision highp float;
        precision highp int;
        ${unpackColor}
        ${unpackCell}
        uniform sampler2D tCells, tCellMeta, tAtlas, tFlow;
        uniform vec2 uCell, uGrid, uRes, uPtrPos;
        uniform float uT, uCount, uStrokes, uExposure, uQuietStrength, uDuck, uPtrStr, uLumaCap, uFrame;
        uniform float uCover[${this.atlas.count}];
        uniform int uRenderMode;
        out vec4 fragColor;

        float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
        float hash(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }

        float evalQuiet(vec2 uv) {
          if (uQuietStrength <= 0.001) return 1.0;
          float xn = uv.x, yn = 1.0 - uv.y;
          float edge = smoothstep(0.0, 0.035, xn) * (1.0 - smoothstep(0.965, 1.0, xn))
                     * smoothstep(0.0, 0.030, yn) * (1.0 - smoothstep(0.970, 1.0, yn));
          float centerCalm = 0.28 + 0.14 * sin(3.14159265 * clamp(xn, 0.0, 1.0)) * sin(3.14159265 * clamp(yn, 0.0, 1.0));
          float bottomCalm = smoothstep(0.80, 0.98, yn) * 0.22;
          float calm = 1.0 - clamp((centerCalm + bottomCalm) * uQuietStrength, 0.0, 0.56);
          return edge * calm;
        }

        vec3 applyDarkroomLumaCap(vec3 col, float quiet, float highlightBoost) {
          if (uQuietStrength <= 0.001) return col;
          float curL = luma(col);
          float localCap = mix(uLumaCap, uLumaCap * 0.78, 1.0 - quiet);
          float effCap = localCap + highlightBoost * 0.30;
          if (curL > effCap) {
            float rolledL = effCap + (curL - effCap) * 0.24;
            vec3 scaled = col * (rolledL / max(curL, 1e-4));
            col = mix(scaled, vec3(scaled.r * 0.84, scaled.g * 0.92, min(1.0, col.b * 0.98)), 0.18);
          }
          return col;
        }

        void main() {
          vec2 fc = gl_FragCoord.xy;
          vec2 uv = fc / uRes;
          float quiet = evalQuiet(uv);
          vec3 obsidian = vec3(0.025, 0.035, 0.056);

          vec4 flowSamp = texture(tFlow, uv);
          vec3 flowLin = unpackRgb(flowSamp);
          float liveFoam = flowSamp.a;
          vec3 flowRaw = pow(max(flowLin, 0.0), vec3(1.0 / 2.2));
          flowRaw = clamp(mix(vec3(luma(flowRaw)), flowRaw, 1.16) * 1.05, 0.0, 1.0);

          vec3 flowVis = mix(obsidian, flowRaw, clamp(uExposure * quiet * uDuck * (1.0 + liveFoam * 0.54), 0.0, 1.0));

          if (uRenderMode == 1) {
            vec3 outF = applyDarkroomLumaCap(flowVis, quiet, liveFoam * 0.90);
            vec2 vg = (uv - 0.5) * vec2(1.10, 0.86);
            outF *= 1.0 - 0.16 * pow(clamp(dot(vg, vg) * 2.2, 0.0, 1.0), 1.6);
            outF += (hash(fc + uFrame * 17.31) - 0.5) * 0.011;
            fragColor = vec4(max(obsidian, clamp(outF, 0.0, 1.0)), 1.0);
            return;
          }

          vec2 cell = floor(fc / uCell);
          vec2 local = fract(fc / uCell);
          vec4 meta = texture(tCellMeta, (cell + 0.5) / uGrid);
          float foamAvg = meta.r, foamMax = meta.g, curlVal = meta.b, underVal = meta.a;

          vec4 texel = texture(tCells, (cell + 0.5) / uGrid);
          vec3 cellLin; float bin; float conf;
          unpackCell(texel, cellLin, bin, conf);

          vec3 c = pow(max(cellLin, 0.0), vec3(1.0 / 2.2));
          c = clamp(mix(vec3(luma(c)), c, 1.16) * 1.06, 0.0, 1.0);
          float l = luma(c);
          float mx = max(c.r, max(c.g, c.b));
          float v = smoothstep(0.0, 0.84, mix(l, mx, 0.42));

          float shimmerTick = floor(uT * 24.0);
          float hCell = hash(cell + vec2(shimmerTick * 13.7, shimmerTick * 7.3));
          float hStatic = hash(cell + 3.17);

          float sprayZone5 = smoothstep(0.26, 0.72, underVal) * (1.0 - smoothstep(0.28, 0.56, curlVal));
          float sprayHit = (sprayZone5 > 0.14 && hCell > mix(0.955, 0.825, sprayZone5))
            ? clamp(sprayZone5 * (0.68 + 0.32 * hCell), 0.0, 1.0)
            : 0.0;

          float isFoamGlyph = 0.0;
          float isEmptyTrough = 0.0;
          float idx = 0.0;

          if (sprayHit > 0.12) {
            idx = (sprayHit > 0.68 && hCell > 0.92) ? 46.0
                : (sprayHit > 0.52 && hCell > 0.88) ? 45.0
                : (hStatic > 0.52) ? 43.0 : 42.0;
            isFoamGlyph = 1.0;
          } else if (curlVal > 0.36 || foamMax > 0.64) {
            idx = (hCell > 0.82) ? 46.0
                : (hStatic > 0.40) ? 49.0
                : (hStatic > 0.16) ? 44.0 : 48.0;
            isFoamGlyph = 1.0;
          } else if (foamMax > 0.30 && (foamMax - foamAvg) > 0.07 && hStatic > 0.28) {
            idx = (foamAvg > 0.24) ? 48.0 : (hStatic > 0.62 ? 44.0 : 47.0);
            isFoamGlyph = 0.86;
          } else if (underVal > 0.36 || v < 0.18) {
            idx = 0.0;
            isEmptyTrough = 1.0;
          } else if (conf > 0.20) {
            float weight = v < 0.28 ? 0.0 : v < 0.48 ? 1.0 : v < 0.72 ? 2.0 : 3.0;
            idx = uStrokes + weight * ${BINS}.0 + bin;
          } else {
            idx = clamp(floor(pow(v, 1.35) * 6.0), 0.0, 5.0);
          }

          float m = (isEmptyTrough > 0.5) ? 0.0 : texture(tAtlas, vec2((idx + local.x) / uCount, local.y)).r;
          float f = uCover[int(idx + 0.5)];

          vec3 hue = c / max(mx, 1e-4);
          float boost = mix(1.92, 1.24, smoothstep(0.18, 0.78, mx));
          float gv = clamp(mx * boost, 0.0, 0.98);
          vec3 ink = hue * gv;
          float shoulder = smoothstep(0.84, 1.0, gv) * smoothstep(0.48, 0.90, l);
          ink = mix(ink, vec3(0.84, 0.94, 1.0), 0.22 * shoulder);

          float peakFoam = clamp(max(sprayHit * 1.15, max(curlVal * 1.10, foamMax * 0.78)), 0.0, 1.0);
          vec3 foamAccent = mix(vec3(0.40, 0.74, 1.00), vec3(0.92, 0.97, 1.00), smoothstep(0.32, 0.82, peakFoam));
          vec3 finalInk = mix(ink, foamAccent, 0.72 * isFoamGlyph);
          vec3 bgGlow = (isEmptyTrough > 0.5) ? vec3(0.0) : ink * mix(0.07 + 0.06 * f, 0.0, isFoamGlyph);
          vec3 asciiCol = (m > 0.5) ? finalInk : bgGlow;

          float crestVisBoost = 1.0 + liveFoam * 0.22 + curlVal * 0.58 + sprayHit * 0.75;
          float vis = clamp(uExposure * quiet * uDuck * crestVisBoost, 0.0, 1.0);
          vec3 col = mix(obsidian, asciiCol, vis);

          if (uRenderMode == 2) {
            vec2 aspect = vec2(uRes.x / uRes.y, 1.0);
            float dPtr = length((uv - uPtrPos) * aspect);
            float wake = uPtrStr * (1.0 - smoothstep(0.05, 0.24, dPtr));

            vec3 fluidUnder = mix(obsidian, flowVis, 0.38);
            vec3 stroked = (m > 0.5)
              ? mix(fluidUnder, mix(obsidian, finalInk, clamp(vis * 1.02, 0.0, 1.0)), mix(0.76, 0.94, isFoamGlyph))
              : fluidUnder;

            float crestRibbon = clamp(
              smoothstep(0.42, 0.86, curlVal) * 0.80
              + smoothstep(0.54, 0.92, liveFoam) * 0.54
              + wake * 0.80,
              0.0, 0.82
            );
            col = mix(stroked, flowVis, crestRibbon);

            if (m > 0.5 && isFoamGlyph > 0.5 && (sprayHit > 0.12 || curlVal > 0.56)) {
              col = mix(col, mix(obsidian, foamAccent, clamp(vis * 1.16, 0.0, 1.0)), 0.74);
            }
          }

          col = applyDarkroomLumaCap(col, quiet, max(sprayHit, curlVal * 0.88));
          vec2 vg = (uv - 0.5) * vec2(1.10, 0.86);
          col *= 1.0 - 0.16 * pow(clamp(dot(vg, vg) * 2.2, 0.0, 1.0), 1.6);
          col = max(col, obsidian);
          fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
        }
      `;

      this.progGround = createProgram(gl, QUAD_VS, GROUND_FS);
      this.progStrandColor = createProgram(gl, STRAND_VS, STRAND_FS);
      this.progStrandDir = createProgram(gl, STRAND_VS, DIR_FS);
      this.progReduce = createProgram(gl, QUAD_VS, REDUCE_FS);
      this.progDraw = createProgram(gl, QUAD_VS, DRAW_FS);
    }

    _initQuadGeometry() {
      const gl = this.gl;
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.bindVertexArray(null);
      this.quadVao = vao;
      this._quadBuf = buf;
    }

    _disposeStrandGeometry() {
      const gl = this.gl;
      if (this.strandVao) {
        gl.deleteVertexArray(this.strandVao);
        this.strandVao = null;
      }
      for (const b of this._strandBuffers) gl.deleteBuffer(b);
      this._strandBuffers = [];
    }

    _initStrandGeometry() {
      this._disposeStrandGeometry();
      const gl = this.gl;
      const W = this.W;
      const H = this.H;
      const minStrands = this.mobile ? 4500 : 14000;
      const count = Math.max(minStrands, Math.round((REF_STRANDS * this.density * (W * H)) / (REF_W * REF_H)));
      const scale = Math.sqrt((W * H) / (REF_W * REF_H));
      this.strandCount = count;

      const base = [];
      for (let i = 0; i <= SEG; i++) base.push(-1, i, 1, i);
      const index = [];
      for (let i = 0; i < SEG; i++) {
        const a = i * 2;
        index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }

      const rand = mulberry32(640);
      const root = new Float32Array(count * 2);
      const param = new Float32Array(count * 4);
      const depth = new Float32Array(count);
      const cols = Math.ceil(Math.sqrt(count * (W / H)));
      const rows = Math.ceil(count / cols);
      const TAU = Math.PI * 2;

      for (let i = 0; i < count; i++) {
        const cx = i % cols;
        const cy = Math.floor(i / cols) % rows;
        root[i * 2] = -0.04 + ((cx + rand()) / cols) * 1.08;
        root[i * 2 + 1] = -0.04 + ((cy + rand()) / rows) * 1.08;
        param[i * 4] = (46 + 60 * rand()) * scale;
        param[i * 4 + 1] = ((3.0 + 2.2 * rand()) * scale) / Math.sqrt(this.density);
        param[i * 4 + 2] = rand() * TAU;
        param[i * 4 + 3] = (rand() - 0.5) * 0.55;
        depth[i] = rand();
      }

      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      const ebo = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(index), gl.STATIC_DRAW);
      this._strandBuffers.push(ebo);
      this.indexCount = index.length;

      const bindAttr = (loc, data, size, divisor = 0) => {
        const b = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, b);
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
        if (divisor) gl.vertexAttribDivisor(loc, divisor);
        this._strandBuffers.push(b);
      };
      bindAttr(0, new Float32Array(base), 2, 0);
      bindAttr(1, root, 2, 1);
      bindAttr(2, param, 4, 1);
      bindAttr(3, depth, 1, 1);
      gl.bindVertexArray(null);
      this.strandVao = vao;
    }

    _createColorTex(w, h, nearest = false, forceRgba8 = false) {
      const gl = this.gl;
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      const filter = nearest ? gl.NEAREST : gl.LINEAR;
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const useHalf = this.useHalfFloat && !forceRgba8;
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        useHalf ? gl.RGBA16F : gl.RGBA8,
        w,
        h,
        0,
        gl.RGBA,
        useHalf ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE,
        null
      );
      this._rtResources.texs.push(tex);
      return tex;
    }

    _disposeRenderTargets() {
      const gl = this.gl;
      for (const fbo of this._rtResources.fbos) gl.deleteFramebuffer(fbo);
      for (const rb of this._rtResources.rbs) gl.deleteRenderbuffer(rb);
      for (const tex of this._rtResources.texs) gl.deleteTexture(tex);
      this._rtResources = { fbos: [], rbs: [], texs: [] };
      this.colorTex = null;
      this.colorFbo = null;
      this.msaaFbo = null;
      this.dirTex = null;
      this.dirFbo = null;
      this.cellTex = null;
      this.cellMetaTex = null;
      this.cellFbo = null;
    }

    _initRenderTargets() {
      this._disposeRenderTargets();
      const gl = this.gl;
      const W = this.W;
      const H = this.H;
      const internalFmt = this.useHalfFloat ? gl.RGBA16F : gl.RGBA8;

      this.colorTex = this._createColorTex(W, H, false);
      this.colorFbo = gl.createFramebuffer();
      this._rtResources.fbos.push(this.colorFbo);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.colorFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.colorTex, 0);

      this.msaaFbo = null;
      if (this.maxSamples >= 2) {
        const mfbo = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, mfbo);
        const colRb = gl.createRenderbuffer();
        gl.bindRenderbuffer(gl.RENDERBUFFER, colRb);
        gl.renderbufferStorageMultisample(gl.RENDERBUFFER, this.maxSamples, internalFmt, W, H);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, colRb);
        const depRb = gl.createRenderbuffer();
        gl.bindRenderbuffer(gl.RENDERBUFFER, depRb);
        gl.renderbufferStorageMultisample(gl.RENDERBUFFER, this.maxSamples, gl.DEPTH_COMPONENT16, W, H);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depRb);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) {
          this.msaaFbo = mfbo;
          this._rtResources.fbos.push(mfbo);
          this._rtResources.rbs.push(colRb, depRb);
        } else {
          gl.deleteFramebuffer(mfbo);
          gl.deleteRenderbuffer(colRb);
          gl.deleteRenderbuffer(depRb);
        }
      }
      if (!this.msaaFbo) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.colorFbo);
        const depRb = gl.createRenderbuffer();
        this._rtResources.rbs.push(depRb);
        gl.bindRenderbuffer(gl.RENDERBUFFER, depRb);
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, W, H);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depRb);
      }

      this.dirTex = this._createColorTex(W, H, false);
      this.dirFbo = gl.createFramebuffer();
      this._rtResources.fbos.push(this.dirFbo);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.dirFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.dirTex, 0);
      const dirDep = gl.createRenderbuffer();
      this._rtResources.rbs.push(dirDep);
      gl.bindRenderbuffer(gl.RENDERBUFFER, dirDep);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, W, H);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, dirDep);

      this.cols = Math.ceil(W / this.cellW);
      this.rows = Math.ceil(H / this.cellH);
      this.cellTex = this._createColorTex(this.cols, this.rows, true, false);
      this.cellMetaTex = this._createColorTex(this.cols, this.rows, true, true);
      this.cellFbo = gl.createFramebuffer();
      this._rtResources.fbos.push(this.cellFbo);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.cellFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.cellTex, 0);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, this.cellMetaTex, 0);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    _uploadSource(sourceCanvas, maps) {
      if (!sourceCanvas || !maps) return;
      this._lastSource = { canvas: sourceCanvas, maps };
      const gl = this.gl;
      if (!this.texImg) this.texImg = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.texImg);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sourceCanvas);
      gl.generateMipmap(gl.TEXTURE_2D);

      if (!this.texMap) this.texMap = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.texMap);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, maps.width, maps.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, maps.data);
    }

    resize(cssW, cssH) {
      if (this.destroyed || this.lost) return false;
      const dims = clampBackingDims(cssW, cssH, { mobile: this.mobile });
      if (Math.abs(dims.W - this.W) < 8 && Math.abs(dims.H - this.H) < 8) return false;
      this.W = dims.W;
      this.H = dims.H;
      this.canvas.width = this.W;
      this.canvas.height = this.H;
      this._initStrandGeometry();
      this._initRenderTargets();
      return true;
    }

    _bindCommon(prog, p) {
      const gl = this.gl;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.texImg);
      gl.uniform1i(this._loc(prog, 'tImg'), 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.texMap);
      gl.uniform1i(this._loc(prog, 'tMap'), 1);

      gl.uniform2f(this._loc(prog, 'uRes'), this.W, this.H);
      gl.uniform2f(this._loc(prog, 'uPtrPos'), p.ptrX, p.ptrY);
      gl.uniform2f(this._loc(prog, 'uPtrVel'), p.ptrVx, p.ptrVy);
      gl.uniform1f(this._loc(prog, 'uT'), p.t);
      gl.uniform1f(this._loc(prog, 'uSwell'), p.swell);
      gl.uniform1f(this._loc(prog, 'uFoamAmt'), p.foamAmt);
      gl.uniform1f(this._loc(prog, 'uKleinSat'), p.kleinSat);
      gl.uniform1f(this._loc(prog, 'uPtrStr'), p.ptrStr);
      gl.uniform1f(this._loc(prog, 'uBeat'), p.beat);
      gl.uniform1f(this._loc(prog, 'uSchemeStyle'), p.schemeStyle);
      gl.uniform1i(this._loc(prog, 'uWaveMode'), p.waveMode);
    }

    render(p) {
      if (this.destroyed || this.lost || !this.texImg || !this.texMap) return;
      const gl = this.gl;
      const W = this.W;
      const H = this.H;

      // PASS 1: Ground + Instanced 4-Layer Seafoam Strands -> MSAA Color RT
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.msaaFbo || this.colorFbo);
      gl.viewport(0, 0, W, H);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.depthMask(true);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

      gl.depthMask(false);
      gl.useProgram(this.progGround);
      this._bindCommon(this.progGround, p);
      gl.bindVertexArray(this.quadVao);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      gl.depthMask(true);
      gl.useProgram(this.progStrandColor);
      this._bindCommon(this.progStrandColor, p);
      gl.bindVertexArray(this.strandVao);
      gl.drawElementsInstanced(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_SHORT, 0, this.strandCount);

      if (this.msaaFbo) {
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.msaaFbo);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.colorFbo);
        gl.blitFramebuffer(0, 0, W, H, 0, 0, W, H, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      }

      // PASS 2: Direction Pass (only needed for 5x7 ASCII & Dual-Fusion)
      if (p.renderMode !== 1) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.dirFbo);
        gl.viewport(0, 0, W, H);
        gl.enable(gl.DEPTH_TEST);
        gl.depthMask(true);
        if (this.useHalfFloat) gl.clearColor(0, 0, 0, 0);
        else gl.clearColor(0.5, 0.5, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

        gl.useProgram(this.progStrandDir);
        this._bindCommon(this.progStrandDir, p);
        gl.bindVertexArray(this.strandVao);
        gl.drawElementsInstanced(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_SHORT, 0, this.strandCount);
      }

      // PASS 3: MRT 5x7 Cell Reduction
      if (p.renderMode !== 1) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.cellFbo);
        gl.viewport(0, 0, this.cols, this.rows);
        gl.disable(gl.DEPTH_TEST);
        gl.useProgram(this.progReduce);
        this._bindCommon(this.progReduce, p);
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, this.colorTex);
        gl.uniform1i(this._loc(this.progReduce, 'tColor'), 2);
        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_2D, this.dirTex);
        gl.uniform1i(this._loc(this.progReduce, 'tDir'), 3);
        gl.uniform2f(this._loc(this.progReduce, 'uCell'), this.cellW, this.cellH);
        gl.uniform2f(this._loc(this.progReduce, 'uGrid'), this.cols, this.rows);
        gl.uniform1f(this._loc(this.progReduce, 'uGlyphScale'), this.glyphScale);
        gl.bindVertexArray(this.quadVao);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }

      // PASS 4: Draw Crisp 50-Glyph 5x7 ASCII / Silk FLOW / Dual-Fusion
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, W, H);
      gl.disable(gl.DEPTH_TEST);
      gl.useProgram(this.progDraw);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.cellTex);
      gl.uniform1i(this._loc(this.progDraw, 'tCells'), 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.cellMetaTex);
      gl.uniform1i(this._loc(this.progDraw, 'tCellMeta'), 1);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.texAtlas);
      gl.uniform1i(this._loc(this.progDraw, 'tAtlas'), 2);
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, this.colorTex);
      gl.uniform1i(this._loc(this.progDraw, 'tFlow'), 3);

      gl.uniform2f(this._loc(this.progDraw, 'uCell'), this.cellW, this.cellH);
      gl.uniform2f(this._loc(this.progDraw, 'uGrid'), this.cols, this.rows);
      gl.uniform2f(this._loc(this.progDraw, 'uRes'), W, H);
      gl.uniform2f(this._loc(this.progDraw, 'uPtrPos'), p.ptrX, p.ptrY);
      gl.uniform1f(this._loc(this.progDraw, 'uT'), p.t);
      gl.uniform1f(this._loc(this.progDraw, 'uCount'), this.atlas.count);
      gl.uniform1f(this._loc(this.progDraw, 'uStrokes'), this.atlas.strokes);
      gl.uniform1fv(this._loc(this.progDraw, 'uCover'), this.atlas.covers);
      gl.uniform1f(this._loc(this.progDraw, 'uExposure'), p.exposure);
      gl.uniform1f(this._loc(this.progDraw, 'uQuietStrength'), p.quietStrength);
      gl.uniform1f(this._loc(this.progDraw, 'uDuck'), p.duck);
      gl.uniform1f(this._loc(this.progDraw, 'uPtrStr'), p.ptrStr);
      gl.uniform1f(this._loc(this.progDraw, 'uLumaCap'), p.lumaCap);
      gl.uniform1f(this._loc(this.progDraw, 'uFrame'), (p.frame || 0) % 997);
      gl.uniform1i(this._loc(this.progDraw, 'uRenderMode'), p.renderMode);

      gl.bindVertexArray(this.quadVao);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    clearToObsidian() {
      if (this.destroyed || this.lost) return;
      const gl = this.gl;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.W, this.H);
      gl.clearColor(0.043, 0.043, 0.043, 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }

    destroy() {
      if (this.destroyed) return;
      this.destroyed = true;
      if (this.canvas && typeof this.canvas.removeEventListener === 'function') {
        this.canvas.removeEventListener('webglcontextlost', this._onContextLost, false);
        this.canvas.removeEventListener('webglcontextrestored', this._onContextRestored, false);
      }
      const gl = this.gl;
      if (gl) {
        this._disposeRenderTargets();
        this._disposeStrandGeometry();
        if (this.quadVao) gl.deleteVertexArray(this.quadVao);
        if (this._quadBuf) gl.deleteBuffer(this._quadBuf);
        if (this.texImg) gl.deleteTexture(this.texImg);
        if (this.texMap) gl.deleteTexture(this.texMap);
        if (this.texAtlas) gl.deleteTexture(this.texAtlas);
        if (this.progGround) gl.deleteProgram(this.progGround);
        if (this.progStrandColor) gl.deleteProgram(this.progStrandColor);
        if (this.progStrandDir) gl.deleteProgram(this.progStrandDir);
        if (this.progReduce) gl.deleteProgram(this.progReduce);
        if (this.progDraw) gl.deleteProgram(this.progDraw);
      }
      this._lastSource = null;
      this.gl = null;
    }
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = KleinOceanGlRenderer;
  }
  if (globalScope) {
    globalScope.KleinOceanGlRenderer = KleinOceanGlRenderer;
  }
})(typeof window !== 'undefined' ? window : globalThis);
