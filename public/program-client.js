/**
 * [INPUT]: 依赖 window.ChrisApp（public/app.js 暴露的状态与播控桥接）、/api/plan* 与 /api/feature* 接口及 SSE 推送
 * [OUTPUT]: 挂载 window.ChrisProgramClient，驱动 v2 24h 今日节目表弹窗、一键特辑/主题专场控制、3 选 1 系列推荐栏与自动慢漂同步
 * [POS]: 前端节目与专题模块（P4/P5），将新增节目表、专题、慢漂交互从 public/app.js 拆出保持单文件清爽
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
(function (globalScope) {
  const app = globalScope.ChrisApp;
  if (!app || typeof document === 'undefined') return;

  const $ = (id) => document.getElementById(id);

  const clientState = {
    activeFeature: null, // { id, kind, title, subtitle, status, currentChapter, totalChapters, chapters }
    pendingFeatureEvents: new Map(),
    pendingFeatureStart: false,
    pendingFeatureExit: false,
    generatingPlan: false,
    rerollingSlotId: '',
    listeningSlotId: '',
  };

  const MAX_BUFFERED_FEATURE_IDS = 10;
  const MAX_BUFFERED_EVENTS_PER_FEATURE = 24;

  function isListenerReadOnly() {
    return Boolean(
      (typeof app.isPublicListener === 'function' && app.isPublicListener()) ||
        (typeof document !== 'undefined' && document.body && document.body.classList.contains('is-listener'))
    );
  }

  function escapeHtml(str) {
    return typeof app.escapeHtml === 'function'
      ? app.escapeHtml(str)
      : String(str || '')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;');
  }

  function renderTrackBadges(track) {
    if (typeof app.renderTrackBadges === 'function') {
      return app.renderTrackBadges(track);
    }
    return track && (track.isDiscovery || track.source === 'discovery')
      ? '<span class="track-new-badge" aria-label="歌单外新发现">NEW</span>'
      : '';
  }

  // =========================================================================
  // 1. Dynamic 3-Option Series Picker (`#seriesOptionsRow`) — F10
  // =========================================================================
  function hideSeriesOptions() {
    const row = $('seriesOptionsRow');
    if (!row) return;
    row.classList.add('hidden');
    row.innerHTML = '';
  }

  function showSeriesOptions(options) {
    const row = $('seriesOptionsRow');
    if (!row) return;
    const list = Array.isArray(options) ? options.filter((o) => o && o.title).slice(0, 3) : [];
    if (!list.length) {
      hideSeriesOptions();
      return;
    }
    row.innerHTML = '';
    list.forEach((opt, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'series-option-btn';
      btn.dataset.seriesIndex = String(i);
      btn.title = opt.subtitle || opt.query || opt.title;
      btn.textContent = `[ 0${i + 1} ${opt.title} ]`;
      btn.addEventListener('click', () => {
        if (isListenerReadOnly()) return;
        hideSeriesOptions();
        startFeature({
          kind: 'theme_set',
          query: opt.query || opt.title,
          seriesOption: opt,
        });
      });
      row.appendChild(btn);
    });
    row.classList.remove('hidden');
  }

  // =========================================================================
  // 2. Feature / Theme-Set Client Mirror & Bottom `[ ◉ 特辑 ]` Button
  // =========================================================================
  function syncSpecialButtonUI() {
    const btn = $('specialBtn');
    const feat = clientState.activeFeature;
    const isActive = Boolean(feat && feat.status && feat.status !== 'idle');

    if (btn) {
      btn.disabled = Boolean(clientState.pendingFeatureStart || clientState.pendingFeatureExit);
      btn.classList.toggle('is-special-active', isActive);
      btn.setAttribute('aria-pressed', String(isActive));
      if (clientState.pendingFeatureStart) {
        btn.textContent = '◉ 准备中…';
        btn.title = '正在备稿与开播特辑…';
      } else if (clientState.pendingFeatureExit) {
        btn.textContent = '◉ 退回中…';
        btn.title = '正在切回日常频道…';
      } else if (isActive) {
        btn.textContent = feat.kind === 'theme_set' ? '◉ 专场中' : '◉ 特辑中';
        btn.title = `当前：${feat.title || '特辑'} · 再次点击退回日常频道`;
      } else {
        btn.textContent = '◉ 特辑';
        btn.title = '一键开播随机艺人 / 专辑深度特辑（再次点击回到日常）';
      }
    }

    const slimBtn = $('slimbarSpecialBtn');
    const slimLabel = $('slimbarSpecialLabel');
    if (slimBtn) {
      slimBtn.disabled = Boolean(clientState.pendingFeatureStart || clientState.pendingFeatureExit);
      slimBtn.classList.toggle('is-special-active', isActive);
      slimBtn.setAttribute('aria-pressed', String(isActive));
      if (clientState.pendingFeatureStart) {
        if (slimLabel) slimLabel.textContent = '◉ 准备中';
        slimBtn.title = '正在备稿与开播特辑…';
      } else if (clientState.pendingFeatureExit) {
        if (slimLabel) slimLabel.textContent = '◉ 退回中';
        slimBtn.title = '正在切回日常频道…';
      } else if (isActive) {
        if (slimLabel) slimLabel.textContent = feat.kind === 'theme_set' ? '◉ 专场中' : '◉ 特辑中';
        slimBtn.title = `当前：${feat.title || '特辑'} · 再次点击退回日常频道`;
      } else {
        if (slimLabel) slimLabel.textContent = '◉ 特辑';
        slimBtn.title = '一键开播或退出乐队 / 专辑特辑';
      }
    }

    const bar = $('featureStatusPill');
    const barText = $('featureStatusText');
    if (bar && barText) {
      if (isActive) {
        const prefix = feat.kind === 'theme_set' ? '专场' : '专题';
        const totalCh = Math.max(
          1,
          Number(feat.totalChapters ?? (Array.isArray(feat.chapters) ? feat.chapters.length : 1)) || 1
        );
        const rawCur =
          feat.currentChapter !== undefined && feat.currentChapter !== null
            ? Number(feat.currentChapter)
            : feat.currentChapterIndex !== undefined && feat.currentChapterIndex !== null
              ? Number(feat.currentChapterIndex)
              : 0;
        const curCh = Math.max(0, Math.min(totalCh - 1, Number.isFinite(rawCur) ? Math.floor(rawCur) : 0));
        const progress = feat.kind === 'theme_set' ? '' : ` ${curCh + 1}/${totalCh}`;
        barText.textContent = `${prefix} · ${feat.title || ''}${progress}`;
        bar.classList.remove('hidden');
      } else {
        bar.classList.add('hidden');
        barText.textContent = '';
      }
    }
  }

  function normalizeFeatureState(feature) {
    if (!feature || typeof feature !== 'object') return null;
    const totalChapters = Math.max(
      1,
      Number(feature.totalChapters ?? (Array.isArray(feature.chapters) ? feature.chapters.length : 1)) || 1
    );
    const rawCurrent =
      feature.currentChapter !== undefined && feature.currentChapter !== null
        ? Number(feature.currentChapter)
        : feature.currentChapterIndex !== undefined && feature.currentChapterIndex !== null
          ? Number(feature.currentChapterIndex)
          : 0;
    const currentChapter = Math.max(
      0,
      Math.min(totalChapters - 1, Number.isFinite(rawCurrent) ? Math.floor(rawCurrent) : 0)
    );
    return {
      ...feature,
      totalChapters,
      currentChapter,
    };
  }

  function bufferFeatureEvent(featureId, type, data) {
    const fid = String(featureId || '').trim();
    if (!fid) return;
    if (!clientState.pendingFeatureEvents.has(fid)) {
      if (clientState.pendingFeatureEvents.size >= MAX_BUFFERED_FEATURE_IDS) {
        const oldestKey = clientState.pendingFeatureEvents.keys().next().value;
        if (oldestKey !== undefined) clientState.pendingFeatureEvents.delete(oldestKey);
      }
      clientState.pendingFeatureEvents.set(fid, []);
    }
    const list = clientState.pendingFeatureEvents.get(fid);
    if (list.length >= MAX_BUFFERED_EVENTS_PER_FEATURE) {
      list.shift();
    }
    list.push({ type, data });
  }

  function applyFeatureChapterReadyData(data) {
    if (!data || !data.featureId) return;
    if (!clientState.activeFeature || clientState.activeFeature.id !== data.featureId) return;
    if (data.feature && (!data.feature.id || data.feature.id === data.featureId)) {
      clientState.activeFeature = normalizeFeatureState(data.feature);
    }
    if (!isListenerReadOnly() && !app.isPublicSharedMode?.()) {
      if (data.bridge) app.ingestBridgesPayload?.([data.bridge]);
      if (Array.isArray(data.tracks) && data.tracks.length) {
        app.appendUpcomingUnique?.(data.tracks);
      }
    }
    syncSpecialButtonUI();
  }

  function applyFeatureFinalData(data) {
    if (!data || !data.featureId) return;
    if (!clientState.activeFeature || clientState.activeFeature.id !== data.featureId) return;
    if (data.feature && (!data.feature.id || data.feature.id === data.featureId)) {
      clientState.activeFeature = normalizeFeatureState(data.feature);
    }
    if (!isListenerReadOnly() && !app.isPublicSharedMode?.()) {
      const outroBridge = data.outroBridge || data.bridge;
      if (outroBridge) ingestReadyBridges([outroBridge]);
      if (Array.isArray(data.returnTracks) && data.returnTracks.length) {
        appendReturnTracks(data.returnTracks);
      }
    }
    syncSpecialButtonUI();
  }

  function replayBufferedFeatureEvents(featureId) {
    const fid = String(featureId || '').trim();
    if (!fid) return;
    const buffered = clientState.pendingFeatureEvents.get(fid);
    if (!buffered || !buffered.length) return;
    clientState.pendingFeatureEvents.delete(fid);
    for (const evt of buffered) {
      if (!clientState.activeFeature || clientState.activeFeature.id !== fid) break;
      if (evt.type === 'feature-chapter-ready') {
        applyFeatureChapterReadyData(evt.data);
      } else if (evt.type === 'feature-final') {
        applyFeatureFinalData(evt.data);
      } else if (evt.type === 'feature-ended') {
        setActiveFeature(null);
        break;
      }
    }
  }

  function syncFeatureProgressForTrack(track) {
    const feat = clientState.activeFeature;
    if (!feat || !feat.id || feat.status === 'idle' || !track || !track.id) return;
    if (!Array.isArray(feat.chapters) || !feat.chapters.length) return;
    const tid = String(track.id);
    const matchedIdx = feat.chapters.findIndex(
      (ch) => Array.isArray(ch?.trackIds) && ch.trackIds.some((id) => String(id) === tid)
    );
    if (matchedIdx >= 0 && matchedIdx !== feat.currentChapter) {
      feat.currentChapter = matchedIdx;
      syncSpecialButtonUI();
    }
  }

  function setActiveFeature(feature, { replay = true } = {}) {
    if (feature && feature.id && feature.status !== 'idle') {
      clientState.activeFeature = normalizeFeatureState(feature);
      if (replay) {
        replayBufferedFeatureEvents(clientState.activeFeature.id);
      }
    } else {
      clientState.activeFeature = null;
    }
    syncSpecialButtonUI();
  }

  function ingestReadyBridges(payload) {
    if (!payload) return;
    if (typeof app.ingestBridgesPayload === 'function') {
      app.ingestBridgesPayload(payload);
      return;
    }
    const bridgeCache = app.state?.bridges;
    if (!bridgeCache || typeof bridgeCache !== 'object') return;
    if (Array.isArray(payload)) {
      for (const b of payload) {
        const k = b?.key || (b?.prevId && b?.nextId ? `${b.prevId}->${b.nextId}` : '');
        if (k) bridgeCache[k] = b;
      }
    } else if (typeof payload === 'object') {
      for (const [k, v] of Object.entries(payload)) {
        if (v && (v.parts || v.say || v.segmentType)) {
          bridgeCache[k] = v;
        }
      }
    }
  }

  function appendReturnTracks(tracks) {
    if (!Array.isArray(tracks) || !tracks.length) return;
    if (typeof app.appendUpcomingUnique === 'function') {
      app.appendUpcomingUnique(tracks);
    } else if (typeof app.appendQueueTracks === 'function') {
      app.appendQueueTracks(tracks);
    }
  }

  function applyFeatureStartResponse(data, { replaceCurrent = true } = {}) {
    if (!data || data.aborted) return;
    app.bumpTrackActionEpoch?.();
    app.clearSleepStop?.({ syncServer: true });
    hideSeriesOptions();
    if (data.feature) {
      setActiveFeature(data.feature, { replay: false });
    }
    if (data.host) app.setActiveHost?.(data.host);
    if (data.messages) app.applyServerMessages?.(data.messages);
    if (data.readyBridges) ingestReadyBridges(data.readyBridges);

    const tracks = Array.isArray(data.tracks) ? data.tracks : [];
    const returnTracks = Array.isArray(data.returnTracks) ? data.returnTracks : [];
    const dj = data.dj
      ? {
          ...data.dj,
          isFeatureStart: true,
          featureId: data.feature?.id || data.dj.featureId || '',
        }
      : null;
    if (app.isAdminPublicShared?.()) {
      if (tracks.length || data.live) {
        app.applyAdminLiveOrResync?.(data, { forceAudioSync: replaceCurrent });
      } else if (dj) {
        app.playDjFromObj?.(dj);
      }
    } else if (tracks.length) {
      const swap = app.replaceUpcoming(tracks);
      if (returnTracks.length) {
        appendReturnTracks(returnTracks);
      }
      if (replaceCurrent) {
        app.transitionToTrack(swap.cut, {
          narration: dj,
          style: 'intro',
          voiceFirst: true,
        });
      }
    } else {
      if (returnTracks.length) {
        appendReturnTracks(returnTracks);
      }
      if (dj) {
        app.playDjFromObj?.(dj);
      }
    }

    if (data.feature?.id && clientState.activeFeature?.id === data.feature.id) {
      replayBufferedFeatureEvents(data.feature.id);
    }

    const activeFeat = clientState.activeFeature || data.feature;
    if (activeFeat?.title) {
      const prefix = activeFeat.kind === 'theme_set' ? '专场' : '专题';
      const totalCh = Math.max(1, Number(activeFeat.totalChapters ?? activeFeat.chapters?.length ?? 1) || 1);
      const curCh = Math.max(0, Math.min(totalCh - 1, Number(activeFeat.currentChapter ?? 0) || 0));
      const chapterInfo = activeFeat.kind === 'theme_set' ? '' : ` ${curCh + 1}/${totalCh}`;
      app.flashStrip?.(`${prefix} · ${activeFeat.title}${chapterInfo}`, {
        duration: 6000,
        actionLabel: '回到日常',
        action: () => exitFeature(),
      });
    }
  }

  async function startFeature(payload = {}) {
    if (isListenerReadOnly()) return null;
    if (clientState.pendingFeatureStart) return null;
    app.bumpTrackActionEpoch?.();
    clientState.pendingFeatureStart = true;
    syncSpecialButtonUI();
    hideSeriesOptions();

    const loadingText = payload.random
      ? '正在挑选一期深度特辑…'
      : payload.kind === 'theme_set'
        ? `正在编排专场「${payload.seriesOption?.title || payload.query || ''}」…`
        : `正在查阅「${payload.query || ''}」资料与曲目…`;
    app.setStatus?.(loadingText);

    try {
      const nowPlaying = app.getCurrentTrack?.() || null;
      const res = await fetch('/api/feature/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, nowPlaying }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || '暂时没能开启特辑');
      }
      applyFeatureStartResponse(data, { replaceCurrent: true });
      return data;
    } catch (err) {
      app.setStatus?.(`开启特辑失败：${err.message}`, { error: true });
      return null;
    } finally {
      clientState.pendingFeatureStart = false;
      syncSpecialButtonUI();
    }
  }

  async function exitFeature() {
    if (isListenerReadOnly()) return null;
    if (clientState.pendingFeatureExit) return null;
    app.bumpTrackActionEpoch?.();
    clientState.pendingFeatureExit = true;
    syncSpecialButtonUI();
    try {
      const res = await fetch('/api/feature/exit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          featureId: clientState.activeFeature?.id || '',
          nowPlaying: app.getCurrentTrack?.() || null,
          queueIds: app.getQueueIds?.() || [],
        }),
      });
      const data = await res.json().catch(() => ({}));
      app.bumpTrackActionEpoch?.();
      setActiveFeature(null);
      if (data.readyBridges) app.ingestBridgesPayload?.(data.readyBridges);
      if (app.isAdminPublicShared?.()) {
        if (data.live) {
          app.applyLiveSnapshot?.(data.live, { forceAudioSync: false });
        } else if (Array.isArray(data.tracks) && data.tracks.length) {
          await app.sendAdminLiveControl?.('sync', {
            tracks: data.tracks,
            replaceCurrent: false,
            preserveHotlines: true,
          });
        } else {
          app.resyncLiveFromServer?.({ forceAudioSync: false, silent: true });
        }
        if (Array.isArray(data.tracks) && data.tracks.length) {
          app.flashStrip?.('已回到日常频道 · 下一首生效', {
            duration: 5000,
            actionLabel: '立即淡出切歌',
            action: () => app.sendAdminLiveControl?.('next'),
          });
        } else {
          app.flashStrip?.('已回到日常频道');
        }
        return data;
      }
      if (Array.isArray(data.tracks) && data.tracks.length) {
        const swap = app.replaceUpcoming(data.tracks);
        app.flashStrip?.('已回到日常频道 · 下一首生效', {
          duration: 5000,
          actionLabel: '立即淡出切歌',
          action: () => app.transitionToTrack(swap.cut),
        });
      } else {
        app.flashStrip?.('已回到日常频道');
      }
      return data;
    } catch (err) {
      app.setStatus?.(`退出特辑失败：${err.message}`, { error: true });
      return null;
    } finally {
      clientState.pendingFeatureExit = false;
      syncSpecialButtonUI();
    }
  }

  $('specialBtn')?.addEventListener('click', () => {
    if (isListenerReadOnly()) return;
    if (clientState.activeFeature && clientState.activeFeature.status !== 'idle') {
      exitFeature();
    } else {
      startFeature({ random: true });
    }
  });

  $('featureExitBtn')?.addEventListener('click', () => {
    if (isListenerReadOnly()) return;
    exitFeature();
  });

  // =========================================================================
  // 3. v2 24h Daily Plan Modal (`#planModal`)
  // =========================================================================
  function getCurrentSlotId() {
    const sched = app.state?.schedule;
    if (sched && sched.currentSlotId) return sched.currentSlotId;
    const h = new Date().getHours();
    if (h >= 6 && h < 10) return 'morning';
    if (h >= 10 && h < 13) return 'focus';
    if (h >= 13 && h < 18) return 'afternoon';
    if (h >= 18 && h < 22) return 'evening';
    return 'night';
  }

  function renderPlanV2() {
    const content = $('planContent');
    if (!content) return;
    const plan = app.state?.plan;
    const toneInput = $('planDayToneInput');
    if (toneInput && document.activeElement !== toneInput && typeof plan?.dayTone === 'string') {
      toneInput.value = plan.dayTone;
    }

    if (!plan || plan.version !== 2 || !Array.isArray(plan.slots) || !plan.slots.length) {
      if ($('planDateLabel')) {
        $('planDateLabel').textContent = clientState.generatingPlan
          ? '正在静默编排今日 5 档节目…'
          : '今日节目单生成中或尚未创建';
      }
      content.innerHTML =
        '<p class="qr-hint">填写上方可选的「今日基调」后点击重排，AI 会按全天 5 个无缝时段（清晨 / 上午专注 / 午后松弛 / 傍晚时分 / 深夜微醺）排好今日歌单与晚间特别企划。</p>';
      return;
    }

    const activeSlotId = getCurrentSlotId();
    const readyCount = plan.slots.filter((s) => s.status === 'ready').length;
    if ($('planDateLabel')) {
      const toneLabel = plan.dayTone ? ` · 基调：${plan.dayTone}` : '';
      $('planDateLabel').textContent = `${plan.date} · ${readyCount}/${plan.slots.length} 档就绪${toneLabel}`;
    }

    content.innerHTML = plan.slots
      .map((slot) => {
        const isOnAir = slot.id === activeSlotId;
        const isPending = slot.status !== 'ready';
        const isRerolling = clientState.rerollingSlotId === slot.id;
        const isListening = clientState.listeningSlotId === slot.id;
        const timeRange = slot.start && slot.end ? `${slot.start}–${slot.end}` : slot.time || '';
        const hostBadge = slot.hostName ? `<span class="slot-host-badge">${escapeHtml(slot.hostName)}</span>` : '';
        const onAirBadge = isOnAir ? '<span class="slot-onair-badge">正在播出</span>' : '';

        const specialHtml =
          slot.special && slot.special.name
            ? `
            <div class="slot-special-card">
              <div class="slot-special-meta">
                <span class="slot-special-tag">今晚特别企划 · ${slot.special.kind === 'album' ? '专辑精听' : '艺人人物志'}</span>
                <div class="slot-special-name">${escapeHtml(slot.special.name)}${slot.special.year ? ` (${escapeHtml(slot.special.year)})` : ''}</div>
                ${slot.special.pitch ? `<div class="slot-special-pitch">${escapeHtml(slot.special.pitch)}</div>` : ''}
              </div>
              <button type="button" class="cap-btn compact accent slot-special-btn" data-plan-special='${escapeHtml(JSON.stringify(slot.special))}'>
                ◉ 开启特辑
              </button>
            </div>`
            : '';

        const tracksHtml = isPending
          ? '<div class="slot-pending-hint">正在编排本档歌单…</div>'
          : (slot.tracks || [])
              .map(
                (t) => `
              <button type="button" class="track-tile plan-track-row" data-plan-track='${escapeHtml(JSON.stringify(t))}'>
                <span class="plan-track-main">
                  <span class="plan-track-head">
                    <span class="tile-icon" aria-hidden="true">·</span>
                    <span class="plan-track-title">${escapeHtml(t.name)}${renderTrackBadges(t)}</span>
                    <span class="plan-track-artist">${escapeHtml(t.artist || '')}</span>
                  </span>
                  <span class="tile-cue" aria-hidden="true">[▸]</span>
                </span>
                ${t.reason ? `<span class="plan-track-reason">${escapeHtml(t.reason)}</span>` : ''}
              </button>`
              )
              .join('');

        return `
        <div class="slot-card ${isOnAir ? 'is-onair' : ''}" data-slot-id="${escapeHtml(slot.id)}">
          <div class="slot-head">
            <div class="slot-head-left">
              <span class="slot-title">${escapeHtml(slot.title || slot.baseTitle || '')}</span>
              ${onAirBadge}
              ${hostBadge}
            </div>
            <div class="slot-head-right">
              <span class="slot-time">${escapeHtml(timeRange)}</span>
              <button type="button" class="cap-btn compact slot-action-btn" data-slot-listen="${escapeHtml(slot.id)}" ${isPending || isListening ? 'disabled' : ''}>
                ${isListening ? '接入中…' : '收听本档'}
              </button>
              <button type="button" class="cap-btn compact slot-action-btn" data-slot-reroll="${escapeHtml(slot.id)}" ${isRerolling ? 'disabled' : ''}>
                ${isRerolling ? '重排中…' : '重排本档'}
              </button>
            </div>
          </div>
          ${slot.vibe ? `<div class="slot-vibe">${escapeHtml(slot.vibe)}</div>` : ''}
          <div class="slot-tracks">${tracksHtml}</div>
          ${specialHtml}
        </div>`;
      })
      .join('');

    const readOnly = isListenerReadOnly();
    content.querySelectorAll('[data-plan-track]').forEach((el) => {
      if (readOnly) {
        el.setAttribute('aria-disabled', 'true');
        el.setAttribute('tabindex', '-1');
      }
      el.addEventListener('click', () => {
        if (isListenerReadOnly()) return;
        try {
          const track = JSON.parse(el.dataset.planTrack);
          app.playOrJumpTrack?.(track);
          app.closeModal?.('planModal');
        } catch {}
      });
    });

    content.querySelectorAll('[data-slot-listen]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (isListenerReadOnly()) return;
        listenSlot(btn.dataset.slotListen);
      });
    });

    content.querySelectorAll('[data-slot-reroll]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (isListenerReadOnly()) return;
        rerollSlot(btn.dataset.slotReroll);
      });
    });

    content.querySelectorAll('[data-plan-special]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (isListenerReadOnly()) return;
        try {
          const sp = JSON.parse(btn.dataset.planSpecial);
          app.closeModal?.('planModal');
          startFeature({
            kind: sp.kind === 'album' ? 'album' : 'artist',
            id: sp.id || null,
            query: sp.name || '',
          });
        } catch {}
      });
    });
  }

  async function fetchPlanSnapshot() {
    try {
      const res = await fetch('/api/plan');
      const data = await res.json().catch(() => ({}));
      if (data.plan) {
        app.state.plan = data.plan;
      }
      clientState.generatingPlan = data.status === 'generating';
      renderPlanV2();
    } catch {}
  }

  async function generateFullPlan() {
    if (isListenerReadOnly()) return;
    if (clientState.generatingPlan) return;
    clientState.generatingPlan = true;
    const btn = $('generatePlanBtn');
    if (btn) {
      btn.disabled = true;
      btn.textContent = '编排中…';
    }
    const dayTone = ($('planDayToneInput')?.value || '').trim();
    app.setStatus?.(dayTone ? `正在按「${dayTone}」编排今日 5 档节目…` : '正在编排今日 5 档节目…');
    try {
      const res = await fetch('/api/plan/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dayTone }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || '生成失败');
      app.state.plan = data.plan;
      renderPlanV2();
      app.setStatus?.('今日 5 档节目表已就绪');
    } catch (err) {
      app.setStatus?.(`节目表生成失败：${err.message}`, { error: true });
    } finally {
      clientState.generatingPlan = false;
      if (btn) {
        btn.disabled = false;
        btn.textContent = '重排今日节目';
      }
    }
  }

  async function rerollSlot(slotId) {
    if (isListenerReadOnly()) return;
    if (!slotId || clientState.rerollingSlotId) return;
    clientState.rerollingSlotId = slotId;
    renderPlanV2();
    try {
      const res = await fetch(`/api/plan/slots/${encodeURIComponent(slotId)}/reroll`, {
        method: 'POST',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || '重排失败');
      if (data.plan) app.state.plan = data.plan;
      app.setStatus?.(`已重排「${data.slot?.title || slotId}」`);
    } catch (err) {
      app.setStatus?.(`重排失败：${err.message}`, { error: true });
    } finally {
      clientState.rerollingSlotId = '';
      renderPlanV2();
    }
  }

  async function listenSlot(slotId) {
    if (isListenerReadOnly()) return;
    if (!slotId || clientState.listeningSlotId) return;
    app.bumpTrackActionEpoch?.();
    clientState.listeningSlotId = slotId;
    renderPlanV2();
    try {
      const res = await fetch(`/api/plan/slots/${encodeURIComponent(slotId)}/listen`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nowPlaying: app.getCurrentTrack?.() || null,
          queueIds: app.getQueueIds?.() || [],
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || '切换档位失败');
      app.bumpTrackActionEpoch?.();
      if (data.featureEnded?.ended) setActiveFeature(null);
      if (data.host) app.setActiveHost?.(data.host);
      if (data.messages) app.applyServerMessages?.(data.messages);
      if (data.readyBridges) app.ingestBridgesPayload?.(data.readyBridges);
      if (app.isAdminPublicShared?.()) {
        if ((Array.isArray(data.tracks) && data.tracks.length) || data.live) {
          app.clearSleepStop?.({ syncServer: true });
          app.applyAdminLiveOrResync?.(data, { forceAudioSync: true });
        }
      } else if (Array.isArray(data.tracks) && data.tracks.length) {
        app.clearSleepStop?.({ syncServer: true });
        const swap = app.replaceUpcoming(data.tracks);
        app.transitionToTrack(swap.cut, {
          narration: data.dj || null,
          style: 'intro',
        });
      }
      app.closeModal?.('planModal');
      app.flashStrip?.(`已接入「${data.slot?.title || slotId}」`);
    } catch (err) {
      app.setStatus?.(`接入失败：${err.message}`, { error: true });
    } finally {
      clientState.listeningSlotId = '';
      renderPlanV2();
    }
  }

  $('planBtn')?.addEventListener('click', () => {
    renderPlanV2();
    app.openModal?.('planModal');
    fetchPlanSnapshot();
  });

  $('generatePlanBtn')?.addEventListener('click', () => {
    if (isListenerReadOnly()) return;
    generateFullPlan();
  });

  $('planDayToneInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (isListenerReadOnly()) return;
      generateFullPlan();
    }
  });

  // =========================================================================
  // 4. SSE Subscriptions (plan, handover, auto-drift, feature lifecycle)
  // =========================================================================
  function bindSseHandlers(es) {
    if (!es || es.__chrisProgramBound) return;
    es.__chrisProgramBound = true;

    es.addEventListener('plan-updated', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        if (data && data.plan) {
          app.state.plan = data.plan;
          clientState.generatingPlan = data.plan.slots?.some((s) => s.status !== 'ready') || false;
          renderPlanV2();
        }
      } catch {}
    });

    es.addEventListener('slot-handover', (ev) => {
      try {
        if (app.isSleepStopped?.()) return;
        if (isListenerReadOnly() || app.isPublicSharedMode?.() || app.state?.access?.publicMode) return;
        const data = JSON.parse(ev.data);
        if (!data) return;
        if (data.host) app.setActiveHost?.(data.host);
        if (data.pendingBridge) {
          app.ingestBridgesPayload?.([data.pendingBridge]);
        }
        if (data.readyBridges) app.ingestBridgesPayload?.(data.readyBridges);
        if (Array.isArray(data.tracks) && data.tracks.length) {
          const swap = app.replaceUpcoming(data.tracks);
          app.flashStrip?.(`整点交接 · 下一首进入「${data.slot?.title || ''}」`, {
            duration: 6000,
            actionLabel: '立即淡出切歌',
            action: () =>
              app.transitionToTrack(swap.cut, {
                narration: data.pendingBridge || null,
                style: 'intro',
              }),
          });
        }
      } catch {}
    });

    es.addEventListener('feature-chapter-ready', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        if (!data || !data.featureId) return;
        if (!clientState.activeFeature || clientState.activeFeature.id !== data.featureId) {
          bufferFeatureEvent(data.featureId, 'feature-chapter-ready', data);
          return;
        }
        if (data.feature && (!data.feature.id || data.feature.id === data.featureId)) {
          clientState.activeFeature = normalizeFeatureState(data.feature);
          syncSpecialButtonUI();
        }
        if (isListenerReadOnly() || app.isPublicSharedMode?.()) return;
        applyFeatureChapterReadyData(data);
      } catch {}
    });

    es.addEventListener('feature-final', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        if (!data || !data.featureId) return;
        if (!clientState.activeFeature || clientState.activeFeature.id !== data.featureId) {
          bufferFeatureEvent(data.featureId, 'feature-final', data);
          return;
        }
        if (data.feature && (!data.feature.id || data.feature.id === data.featureId)) {
          clientState.activeFeature = normalizeFeatureState(data.feature);
          syncSpecialButtonUI();
        }
        if (isListenerReadOnly() || app.isPublicSharedMode?.()) return;
        applyFeatureFinalData(data);
      } catch {}
    });

    es.addEventListener('feature-ended', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        if (!data) return;
        if (data.featureId && !clientState.activeFeature) {
          bufferFeatureEvent(data.featureId, 'feature-ended', data);
          return;
        }
        if (
          data.featureId &&
          clientState.activeFeature &&
          clientState.activeFeature.id !== data.featureId
        ) {
          return;
        }
        setActiveFeature(null);
      } catch {}
    });
  }

  // Register hooks with ChrisApp
  app.registerProgramClient?.({
    bindSseHandlers,
    renderPlan: renderPlanV2,
    setActiveFeature,
    getActiveFeature: () => clientState.activeFeature,
    applyFeatureStartResponse,
    syncFeatureProgressForTrack,
    showSeriesOptions,
    hideSeriesOptions,
    syncSpecialButtonUI,
  });

  if (app.getEventSource?.()) {
    bindSseHandlers(app.getEventSource());
  }
  if (app.state?.feature) {
    setActiveFeature(app.state.feature);
  }
  syncSpecialButtonUI();

  globalScope.ChrisProgramClient = {
    startFeature,
    exitFeature,
    renderPlan: renderPlanV2,
    showSeriesOptions,
    hideSeriesOptions,
    setActiveFeature,
    applyFeatureStartResponse,
    syncFeatureProgressForTrack,
    getActiveFeature: () => clientState.activeFeature,
  };
})(typeof window !== 'undefined' ? window : globalThis);
