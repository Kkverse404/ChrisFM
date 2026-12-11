/**
 * [INPUT]: 依赖页面底盘容器（#chassis / #asciiChassis）、.a-rule / .a-band / .a-rail / [data-subrule] / [data-subrail] / .dock-hairline / 队列树 DOM 与当前激活字体
 * [OUTPUT]: 提供 window.ChrisAsciiChrome 与 module.exports（动态单字符宽/行高实测、像素对齐细线工程框 ┌─┐│└─┘、01-05 分区线、封面框、队列树枝 ├─/└─、底栏虚线 ┈ 及边框坐标 measureBorderRects）
 * [POS]: 全 ASCII 浮现视觉骨架引擎，零外部依赖，切换 Fusion Pixel / Unifont / Maple Mono CN 及缩放时自动重算零折行
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
(function (globalScope) {
  const FONT_PRESETS = {
    fusion: {
      key: 'fusion',
      label: 'Fusion Pixel 12px',
      family: '"Fusion Pixel 12px", Consolas, monospace',
      fallbackCharW: 6.4,
      fallbackLineH: 15,
    },
    unifont: {
      key: 'unifont',
      label: 'GNU Unifont',
      family: '"GNU Unifont", Consolas, monospace',
      fallbackCharW: 7.4,
      fallbackLineH: 16,
    },
    maple: {
      key: 'maple',
      label: 'Maple Mono CN',
      family: '"Maple Mono CN", "JetBrains Mono", Consolas, monospace',
      fallbackCharW: 7.3,
      fallbackLineH: 15,
    },
  };

  const BORDER_SETS = {
    box: {
      tl: '┌',
      tr: '┐',
      bl: '└',
      br: '┘',
      h: '─',
      v: '│',
      ml: '├',
      mr: '┤',
      sTl: '┌',
      sTr: '┐',
      sBl: '└',
      sBr: '┘',
      sH: '─',
      sV: '│',
      hair: '┈',
      branchMid: '├─',
      branchEnd: '└─',
    },
    ascii: {
      tl: '+',
      tr: '+',
      bl: '+',
      br: '+',
      h: '-',
      v: '|',
      ml: '+',
      mr: '+',
      sTl: '+',
      sTr: '+',
      sBl: '+',
      sBr: '+',
      sH: '-',
      sV: '|',
      hair: '-',
      branchMid: '|-',
      branchEnd: '\\-',
    },
    dot: {
      tl: '+',
      tr: '+',
      bl: '+',
      br: '+',
      h: '·',
      v: ':',
      ml: '+',
      mr: '+',
      sTl: '+',
      sTr: '+',
      sBl: '+',
      sBr: '+',
      sH: '·',
      sV: ':',
      hair: '·',
      branchMid: '├─',
      branchEnd: '└─',
    },
  };

  function normalizeFontKey(fontKey) {
    const k = String(fontKey || '').trim().toLowerCase();
    return Object.prototype.hasOwnProperty.call(FONT_PRESETS, k) ? k : 'fusion';
  }

  function normalizeBorderMode(mode) {
    const m = String(mode || '').trim().toLowerCase();
    return Object.prototype.hasOwnProperty.call(BORDER_SETS, m) ? m : 'box';
  }

  function readDomFontAttr() {
    if (typeof document !== 'undefined' && document.documentElement) {
      const attr = String(document.documentElement.getAttribute('data-font') || '').trim().toLowerCase();
      if (attr && Object.prototype.hasOwnProperty.call(FONT_PRESETS, attr)) {
        return attr;
      }
    }
    return null;
  }

  function detectActiveFontKey() {
    return readDomFontAttr() || 'fusion';
  }

  function formatQueueBranch(index, total, borderMode = 'box') {
    const b = BORDER_SETS[normalizeBorderMode(borderMode)];
    const idx = Math.max(0, Number(index) || 0);
    const len = Math.max(1, Number(total) || 1);
    return idx >= len - 1 ? b.branchEnd : b.branchMid;
  }

  class AsciiChromeEngine {
    constructor(opts = {}) {
      this.root = null;
      this.shell = null;
      this.fontKey = normalizeFontKey(opts.font || detectActiveFontKey());
      this.borderMode = normalizeBorderMode(opts.borderMode || 'box');
      this.onRefresh = typeof opts.onRefresh === 'function' ? opts.onRefresh : null;

      this._measureCanvas = null;
      this._measureCtx = null;
      this._metricCache = new Map();
      this._cachedRects = [];
      this._ro = null;
      this._rafId = null;
      this._railRafId = null;
      this._fontTimer = null;
      this._initialized = false;
      this._destroyed = false;

      this._onWindowResize = this._scheduleRefresh.bind(this);
      this._onFontsDone = () => {
        this._metricCache.clear();
        this._scheduleRefresh();
      };

      if (opts.autoInit) {
        this.init(opts);
      }
    }

    init(opts = {}) {
      this._destroyed = false;
      if (opts.font) {
        this.fontKey = normalizeFontKey(opts.font);
        if (typeof document !== 'undefined' && document.documentElement) {
          document.documentElement.setAttribute('data-font', this.fontKey);
        }
      } else {
        this.fontKey = detectActiveFontKey();
      }
      if (opts.borderMode) this.borderMode = normalizeBorderMode(opts.borderMode);
      if (typeof opts.onRefresh === 'function') this.onRefresh = opts.onRefresh;

      if (typeof document !== 'undefined') {
        this.root =
          opts.root ||
          document.getElementById('chassis') ||
          document.getElementById('asciiChassis') ||
          document.querySelector('.ascii-chassis, .chassis') ||
          document.body;
        this.shell =
          opts.shell ||
          (this.root &&
            (this.root.querySelector('#asciiShell, .ascii-shell, .chassis-content') || this.root)) ||
          null;
      } else {
        this.root = opts.root || null;
        this.shell = opts.shell || this.root || null;
      }

      this._teardownObservers();
      this._setupObservers();
      this._initialized = true;
      this._metricCache.clear();
      this.refresh();
      return this;
    }

    _setupObservers() {
      if (typeof window !== 'undefined') {
        window.addEventListener('resize', this._onWindowResize);
      }
      if (typeof document !== 'undefined' && document.fonts) {
        if (document.fonts.ready && typeof document.fonts.ready.then === 'function') {
          document.fonts.ready.then(() => {
            if (!this._destroyed) this._onFontsDone();
          });
        }
        if (typeof document.fonts.addEventListener === 'function') {
          document.fonts.addEventListener('loadingdone', this._onFontsDone);
        }
      }
      if (typeof ResizeObserver !== 'undefined' && this.root) {
        this._ro = new ResizeObserver(() => {
          this._scheduleRefresh();
        });
        this._ro.observe(this.root);
        if (this.shell && this.shell !== this.root) {
          this._ro.observe(this.shell);
        }
        if (typeof this.root.querySelectorAll === 'function') {
          const observedBoxes = this.root.querySelectorAll(
            '.cover-ascii-box, .cover-matrix-frame, .a-band-inner, .queue-drawer, .queue-tree'
          );
          observedBoxes.forEach((el) => {
            try {
              this._ro.observe(el);
            } catch {}
          });
        }
      }
    }

    _teardownObservers() {
      if (this._ro) {
        this._ro.disconnect();
        this._ro = null;
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('resize', this._onWindowResize);
      }
      if (typeof document !== 'undefined' && document.fonts && typeof document.fonts.removeEventListener === 'function') {
        document.fonts.removeEventListener('loadingdone', this._onFontsDone);
      }
      if (this._rafId && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this._rafId);
        this._rafId = null;
      }
      if (this._railRafId && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this._railRafId);
        this._railRafId = null;
      }
      if (this._fontTimer) {
        clearTimeout(this._fontTimer);
        this._fontTimer = null;
      }
    }

    _scheduleRefresh() {
      if (this._destroyed || !this._initialized) return;
      if (this._rafId) return;
      if (typeof requestAnimationFrame === 'function') {
        this._rafId = requestAnimationFrame(() => {
          this._rafId = null;
          if (!this._destroyed) this.refresh();
        });
      } else {
        this.refresh();
      }
    }

    _ensureMeasureCtx() {
      if (this._measureCtx) return this._measureCtx;
      if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
      this._measureCanvas = document.createElement('canvas');
      this._measureCanvas.width = 64;
      this._measureCanvas.height = 32;
      this._measureCtx = this._measureCanvas.getContext('2d');
      return this._measureCtx;
    }

    _getFontSpec(el) {
      const preset = FONT_PRESETS[this.fontKey] || FONT_PRESETS.fusion;
      if (el && typeof getComputedStyle === 'function') {
        const cs = getComputedStyle(el);
        const fontSize = parseFloat(cs.fontSize) || 12;
        const fontFamily = cs.fontFamily || preset.family;
        const fontWeight = cs.fontWeight || '400';
        const fontStyle = cs.fontStyle || 'normal';
        const rawLineH = parseFloat(cs.lineHeight);
        const lineHeight = Number.isFinite(rawLineH) && rawLineH > 4 ? rawLineH : Math.max(12, fontSize * 1.25);
        return {
          cssFont: `${fontStyle} ${fontWeight} ${fontSize}px ${fontFamily}`,
          fontSize,
          lineHeight,
        };
      }
      return {
        cssFont: `400 12px ${preset.family}`,
        fontSize: 12,
        lineHeight: preset.fallbackLineH,
      };
    }

    measureGlyphMetrics(el, glyph = '─') {
      const preset = FONT_PRESETS[this.fontKey] || FONT_PRESETS.fusion;
      const spec = this._getFontSpec(el);
      const cacheKey = `${this.fontKey}|${spec.cssFont}|${spec.lineHeight.toFixed(2)}|${glyph}`;
      if (this._metricCache.has(cacheKey)) {
        return this._metricCache.get(cacheKey);
      }

      let charW = preset.fallbackCharW;
      const ctx = this._ensureMeasureCtx();
      if (ctx) {
        ctx.font = spec.cssFont;
        const sample = String(glyph || '─');
        const measured = ctx.measureText(sample.repeat(10)).width / 10;
        if (Number.isFinite(measured) && measured > 2) {
          charW = measured;
        }
      }

      const result = {
        charW,
        lineHeight: spec.lineHeight,
        fontSize: spec.fontSize,
      };
      this._metricCache.set(cacheKey, result);
      return result;
    }

    measureTextWidth(el, text) {
      const str = String(text || '');
      if (!str) return 0;
      const spec = this._getFontSpec(el);
      const ctx = this._ensureMeasureCtx();
      if (ctx) {
        ctx.font = spec.cssFont;
        const w = ctx.measureText(str).width;
        if (Number.isFinite(w) && w > 0) return w;
      }
      const preset = FONT_PRESETS[this.fontKey] || FONT_PRESETS.fusion;
      return str.length * preset.fallbackCharW;
    }

    setFont(fontKey) {
      const nextKey = normalizeFontKey(fontKey);
      this.fontKey = nextKey;
      this._metricCache.clear();
      if (typeof document !== 'undefined' && document.documentElement) {
        document.documentElement.setAttribute('data-font', nextKey);
      }
      this.refresh();
      if (this._fontTimer) clearTimeout(this._fontTimer);
      this._fontTimer = setTimeout(() => {
        this._fontTimer = null;
        if (!this._destroyed) {
          this._metricCache.clear();
          this.refresh();
        }
      }, 36);
      if (typeof document !== 'undefined' && document.fonts && document.fonts.ready) {
        document.fonts.ready.then(() => {
          if (!this._destroyed) {
            this._metricCache.clear();
            this.refresh();
          }
        });
      }
      return this;
    }

    setBorderMode(mode) {
      this.borderMode = normalizeBorderMode(mode);
      this.refresh();
      return this;
    }

    setRuleMeta(ruleOrSelector, meta = {}) {
      let el = ruleOrSelector;
      if (typeof ruleOrSelector === 'string' && typeof document !== 'undefined') {
        el = (this.root && this.root.querySelector(ruleOrSelector)) || document.querySelector(ruleOrSelector);
      }
      if (!el) return false;

      if (meta.title !== undefined) {
        el.dataset.title = String(meta.title || '');
        const labelNode = el.querySelector('.a-label');
        if (labelNode && el.dataset.title) {
          labelNode.textContent = el.dataset.title;
        } else {
          this._buildSingleRule(el, BORDER_SETS[this.borderMode]);
        }
      }
      if (meta.right !== undefined) {
        el.dataset.right = String(meta.right || '');
        const customRight = el.querySelector('[data-custom-right="true"]');
        if (!customRight) {
          const rightNode = el.querySelector('.a-right');
          if (rightNode && el.dataset.right) {
            rightNode.textContent = el.dataset.right;
          } else {
            this._buildSingleRule(el, BORDER_SETS[this.borderMode]);
          }
        }
      }
      return true;
    }

    decorateQueueTree(treeEl) {
      if (!treeEl || typeof treeEl.querySelectorAll !== 'function') return;
      const items = Array.from(treeEl.querySelectorAll('.q-item, [data-queue-item], li')).filter((item) => {
        if (item.classList && item.classList.contains('hidden')) return false;
        return true;
      });
      const total = items.length;
      for (let i = 0; i < total; i++) {
        const branchEl = items[i].querySelector('.branch, [data-queue-branch]');
        if (branchEl) {
          branchEl.textContent = formatQueueBranch(i, total, this.borderMode);
        }
      }
    }

    _buildSingleRule(el, b) {
      if (!el || typeof document === 'undefined') return;
      const kind = el.dataset.rule || 'mid';
      const leftCh = kind === 'top' ? b.tl : kind === 'bot' ? b.bl : b.ml;
      const rightCh = kind === 'top' ? b.tr : kind === 'bot' ? b.br : b.mr;
      const title = el.dataset.title || '';
      const rightText = el.dataset.right || '';
      const customLabel = el.querySelector('[data-custom-label="true"]');
      const customRight = el.querySelector('[data-custom-right="true"]');

      const hostW =
        el.clientWidth ||
        (this.shell && this.shell.clientWidth) ||
        (this.root && this.root.clientWidth) ||
        524;
      const metrics = this.measureGlyphMetrics(el, b.h);
      const fillCols = Math.max(24, Math.ceil(hostW / Math.max(4, metrics.charW)) + 16);

      // Detach custom interactive slots before clearing so event listeners survive
      if (customLabel && customLabel.parentNode === el) el.removeChild(customLabel);
      if (customRight && customRight.parentNode === el) el.removeChild(customRight);

      el.textContent = '';

      const lSpan = document.createElement('span');
      lSpan.className = 'a-corner';
      lSpan.textContent = leftCh + b.h + b.h;
      el.appendChild(lSpan);

      if (customLabel) {
        el.appendChild(customLabel);
      } else if (title) {
        const tSpan = document.createElement('span');
        tSpan.className = 'a-label';
        tSpan.textContent = title;
        el.appendChild(tSpan);
      }

      const fill = document.createElement('span');
      fill.className = 'a-fill';
      fill.textContent = b.h.repeat(fillCols);
      el.appendChild(fill);

      if (customRight) {
        el.appendChild(customRight);
      } else if (rightText) {
        const rSpan = document.createElement('span');
        rSpan.className = 'a-right';
        rSpan.textContent = rightText;
        el.appendChild(rSpan);
      }

      const endSpan = document.createElement('span');
      endSpan.className = 'a-corner';
      endSpan.textContent = b.h + b.h + rightCh;
      el.appendChild(endSpan);
    }

    _syncVerticalRails(b) {
      if (!this.root || typeof this.root.querySelectorAll !== 'function' || typeof document === 'undefined') {
        return;
      }

      this.root.querySelectorAll('.a-band').forEach((band) => {
        const inner = band.querySelector('.a-band-inner');
        const h = (inner && inner.offsetHeight) || band.clientHeight || 0;
        if (h <= 0) return;
        const rails = band.querySelectorAll(':scope > .a-rail, .a-rail');
        if (!rails.length) return;
        const metrics = this.measureGlyphMetrics(rails[0], b.v);
        const stepH = Math.max(11, metrics.lineHeight);
        const rows = Math.max(1, Math.floor((h - 1) / stepH));
        rails.forEach((rail) => {
          if (rail.closest('.a-band') !== band) return;
          if (rail.dataset.rows === String(rows) && rail.dataset.glyph === b.v) return;
          rail.dataset.rows = String(rows);
          rail.dataset.glyph = b.v;
          const frag = document.createDocumentFragment();
          for (let i = 0; i < rows; i++) {
            const sp = document.createElement('span');
            sp.textContent = b.v;
            frag.appendChild(sp);
          }
          rail.textContent = '';
          rail.appendChild(frag);
        });
      });

      this.root.querySelectorAll('[data-subrail]').forEach((rail) => {
        const parent = rail.parentElement;
        if (!parent) return;
        const canvasSibling = parent.querySelector('canvas');
        const isSquareCover = Boolean(canvasSibling && canvasSibling.classList?.contains('cover-matrix-canvas'));
        const h =
          isSquareCover && canvasSibling.offsetWidth > 0
            ? canvasSibling.offsetWidth
            : (canvasSibling && canvasSibling.offsetHeight) || parent.clientHeight || 0;
        if (h <= 0) return;
        rail.style.maxHeight = `${Math.round(h)}px`;
        const metrics = this.measureGlyphMetrics(rail, b.sV);
        const stepH = Math.max(10, metrics.lineHeight);
        const rows = Math.max(3, Math.floor((h - 1) / stepH));
        if (rail.dataset.rows === String(rows) && rail.dataset.glyph === b.sV) return;
        rail.dataset.rows = String(rows);
        rail.dataset.glyph = b.sV;
        const frag = document.createDocumentFragment();
        for (let i = 0; i < rows; i++) {
          const sp = document.createElement('span');
          sp.textContent = b.sV;
          frag.appendChild(sp);
        }
        rail.textContent = '';
        rail.appendChild(frag);
      });
    }

    refresh() {
      if (this._destroyed) return [];
      const b = BORDER_SETS[this.borderMode] || BORDER_SETS.box;
      if (!this.root || typeof this.root.querySelectorAll !== 'function') {
        this._cachedRects = [];
        return this._cachedRects;
      }

      // Sync active font attribute only when explicitly present in DOM
      const activeAttr = readDomFontAttr();
      if (activeAttr && activeAttr !== this.fontKey) {
        this.fontKey = activeAttr;
        this._metricCache.clear();
      }

      // 1) Top / 01-05 section dividers / bottom horizontal frame rules
      this.root.querySelectorAll('.a-rule[data-rule]').forEach((el) => {
        this._buildSingleRule(el, b);
      });

      // 2) Sub-frame horizontal rules (e.g. cover matrix frame)
      this.root.querySelectorAll('[data-subrule]').forEach((el) => {
        const kind = el.dataset.subrule;
        const parent = el.parentElement;
        const w = (parent && parent.clientWidth) || el.clientWidth || 180;
        if (w <= 0) return;
        const lc = kind === 'top' ? b.sTl : b.sBl;
        const rc = kind === 'top' ? b.sTr : b.sBr;
        const glyphW = Math.max(4, this.measureGlyphMetrics(el, b.sH).charW);
        const n = Math.max(8, Math.ceil(Math.max(0, w - 16) / glyphW) + 4);
        el.textContent = '';
        const lSpan = document.createElement('span');
        lSpan.className = 'cover-frame-corner';
        lSpan.textContent = lc;
        const fSpan = document.createElement('span');
        fSpan.className = 'cover-frame-fill';
        fSpan.textContent = b.sH.repeat(n);
        const rSpan = document.createElement('span');
        rSpan.className = 'cover-frame-corner';
        rSpan.textContent = rc;
        el.appendChild(lSpan);
        el.appendChild(fSpan);
        el.appendChild(rSpan);
      });

      // 3) Inline vertical separators (e.g. hotline dock │)
      this.root.querySelectorAll('[data-subchar="v"]').forEach((el) => {
        el.textContent = b.sV;
      });

      // 4) Bottom single hairline divider (┈)
      this.root.querySelectorAll('.dock-hairline, [data-hairline]').forEach((el) => {
        const parent = el.parentElement;
        const hw = (parent && parent.clientWidth) || el.clientWidth || 480;
        if (hw <= 0) return;
        const glyphW = Math.max(4, this.measureGlyphMetrics(el, b.hair).charW);
        const count = Math.max(12, Math.floor(Math.max(0, hw - 2) / glyphW));
        el.textContent = b.hair.repeat(count);
      });

      // 5) Queue tree branches (├─ / └─)
      this.root.querySelectorAll('.queue-tree, [data-queue-tree]').forEach((treeEl) => {
        this.decorateQueueTree(treeEl);
      });

      // 6) Vertical outer rails & sub-rails sized after layout settles
      const finalizeRails = () => {
        if (this._destroyed) return;
        this._syncVerticalRails(b);
        const rects = this.measureBorderRects();
        if (this.onRefresh) {
          try {
            this.onRefresh(rects);
          } catch {}
        }
      };

      if (typeof requestAnimationFrame === 'function') {
        if (this._railRafId && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(this._railRafId);
        }
        this._railRafId = requestAnimationFrame(() => {
          this._railRafId = null;
          finalizeRails();
        });
      } else {
        finalizeRails();
      }

      return this.measureBorderRects();
    }

    measureBorderRects() {
      if (!this.root || typeof this.root.getBoundingClientRect !== 'function' || typeof this.root.querySelectorAll !== 'function') {
        this._cachedRects = [];
        return this._cachedRects;
      }
      const rootRect = this.root.getBoundingClientRect();
      if (rootRect.width <= 0 || rootRect.height <= 0) {
        this._cachedRects = [];
        return this._cachedRects;
      }
      const targets = this.root.querySelectorAll(
        '.a-rule, .cover-ascii-box, .cover-matrix-frame, .dock-hairline, [data-hairline], [data-border-rect]'
      );
      const rects = [];
      targets.forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return;
        rects.push({
          x: r.left - rootRect.left,
          y: r.top - rootRect.top,
          w: r.width,
          h: r.height,
        });
      });
      this._cachedRects = rects;
      return rects;
    }

    destroy() {
      this._destroyed = true;
      this._initialized = false;
      this._teardownObservers();
      this._metricCache.clear();
      this._cachedRects = [];
      this.root = null;
      this.shell = null;
      this.onRefresh = null;
    }
  }

  let defaultInstance = null;

  function ensureDefault() {
    if (!defaultInstance) {
      defaultInstance = new AsciiChromeEngine();
    }
    return defaultInstance;
  }

  const ChrisAsciiChrome = {
    FONT_PRESETS,
    BORDER_SETS,
    AsciiChromeEngine,
    formatQueueBranch,
    init(opts = {}) {
      return ensureDefault().init(opts);
    },
    refresh() {
      return ensureDefault().refresh();
    },
    measureBorderRects() {
      return ensureDefault().measureBorderRects();
    },
    setFont(fontKey) {
      return ensureDefault().setFont(fontKey);
    },
    setBorderMode(mode) {
      return ensureDefault().setBorderMode(mode);
    },
    setRuleMeta(target, meta) {
      return ensureDefault().setRuleMeta(target, meta);
    },
    decorateQueueTree(treeEl) {
      return ensureDefault().decorateQueueTree(treeEl);
    },
    destroy() {
      if (defaultInstance) {
        defaultInstance.destroy();
        defaultInstance = null;
      }
    },
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = ChrisAsciiChrome;
  }
  if (globalScope) {
    globalScope.ChrisAsciiChrome = ChrisAsciiChrome;
  }
})(typeof window !== 'undefined' ? window : globalThis);
