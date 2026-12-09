/**
 * [INPUT]: 依赖 server/netease.js、server/artist-bio.js、server/audio-cache.js、server/brain.js、server/tts.js、server/radio-engine.js、server/selection.js、server/voice-assets.js
 * [OUTPUT]: 提供 buildAlbumChapters / buildArtistChapters / factGuard / sanitizeWithFactGuard / generateChapterNarration / startFeature / exitFeature / endActive / getActiveSnapshot / getThemeAnchor / refillThemeSet / nudgeThemeSet / onTrackPlayed / prepareRemainingChaptersInBackground
 * [POS]: 统一承载三类深度专场（artist 艺人时间线 / album 专辑精听 / theme_set 主题场景长专场）的状态机、事实校验、防穿帮持久化缓存复用与后台章节预备
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

const state = require('./state');
const hosts = require('./hosts');
const netease = require('./netease');
const brain = require('./brain');
const tts = require('./tts');
const audioCache = require('./audio-cache');
const radioEngine = require('./radio-engine');
const artistBio = require('./artist-bio');
const rotation = require('./rotation');
const selection = require('./selection');
const stations = require('./stations');
const router = require('./router');
const memory = require('./memory');
const voiceAssets = require('./voice-assets');

const MAX_ALBUM_CHAPTERS = 6;
const MAX_ALBUM_TRACKS = 11;

const FORBIDDEN_META_PHRASES_RE =
  /(已切入预加载特辑|为您开启专题|进入专题模式|预加载特辑|为您开启特辑|正在为您加载专题|特辑模式已开启)/g;

let activeSession = null;
let sessionSeq = 0;

function nextSessionId(kind) {
  sessionSeq += 1;
  return `feat_${kind}_${Date.now()}_${sessionSeq}`;
}

function normTitle(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[《》「」『』""''()（）\[\]【】\s·•.,，。!！?？:：\-—–]+/g, '')
    .trim();
}

function stripForbiddenMeta(text) {
  return String(text || '')
    .replace(FORBIDDEN_META_PHRASES_RE, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function yearFromTs(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return null;
  const y = new Date(n).getUTCFullYear();
  return y >= 1900 && y <= new Date().getFullYear() + 1 ? y : null;
}

// =========================================================================
// Deterministic Chapter Builders (Code-owned, never left to LLM)
// =========================================================================
function buildAlbumChapters(playableSongs = [], { blocklist = null } = {}) {
  const bl = blocklist || memory.getBlocklist(state);
  const valid = memory
    .filterBlockedTracks(Array.isArray(playableSongs) ? playableSongs : [], bl)
    .slice(0, MAX_ALBUM_TRACKS);
  if (!valid.length) return [];

  const chapters = [];
  // Chapter 0 always holds strictly 1 track for instant startup
  chapters.push({
    index: 0,
    title: `序章 · ${valid[0].name}`,
    tracks: [valid[0]],
    status: 'pending',
  });

  let cursor = 1;
  while (cursor < valid.length && chapters.length < MAX_ALBUM_CHAPTERS) {
    const slice = valid.slice(cursor, cursor + 2);
    const chIdx = chapters.length;
    chapters.push({
      index: chIdx,
      title: `第 ${chIdx + 1} 章 · ${slice.map((t) => t.name).join(' / ')}`,
      tracks: slice,
      status: 'pending',
    });
    cursor += 2;
  }

  return chapters;
}

async function buildArtistChapters({
  albums = [],
  topSongs = [],
  getAlbumFn = netease.getAlbum,
  isPlayableFn = audioCache.isTrackPlayable,
  blocklist = null,
} = {}) {
  const bl = blocklist || memory.getBlocklist(state);
  const unblockedTopSongs = memory.filterBlockedTracks(topSongs || [], bl);
  const datedAlbums = (Array.isArray(albums) ? albums : [])
    .filter((al) => al && al.id)
    .slice()
    .sort((a, b) => (Number(a.publishTime) || 0) - (Number(b.publishTime) || 0));

  if (!datedAlbums.length) {
    // Fallback to playable topSongs if album list empty
    const picked = [];
    for (const song of unblockedTopSongs.slice(0, 12)) {
      if (picked.length >= 4) break;
      if (memory.isTrackBlocked(song, bl)) continue;
      if (await isPlayableFn(song)) picked.push(song);
    }
    return picked.map((t, i) => ({
      index: i,
      title: `篇章 ${i + 1} · ${t.name}`,
      eraLabel: yearFromTs(t.publishTime) ? `${yearFromTs(t.publishTime)}` : `阶段 ${i + 1}`,
      album: null,
      tracks: [t],
      status: 'pending',
    }));
  }

  const bucketCount = Math.min(datedAlbums.length, datedAlbums.length >= 8 ? 5 : Math.max(1, Math.min(4, datedAlbums.length)));
  const buckets = [];
  for (let i = 0; i < bucketCount; i++) {
    const start = Math.floor((i * datedAlbums.length) / bucketCount);
    const end = Math.max(start + 1, Math.floor(((i + 1) * datedAlbums.length) / bucketCount));
    buckets.push(datedAlbums.slice(start, end));
  }

  const usedSongIds = new Set();
  const chapters = [];

  for (let i = 0; i < buckets.length; i++) {
    const eraAlbums = buckets[i];
    const eraAlbumIds = new Set(eraAlbums.map((al) => String(al.id)));
    const eraAlbumNames = new Set(eraAlbums.map((al) => normTitle(al.name)).filter(Boolean));

    // Prefer highest-popularity playable track from topSongs belonging to an album in this era
    const matchingTop = unblockedTopSongs
      .filter((s) => {
        if (!s || !s.id || usedSongIds.has(String(s.id))) return false;
        if (memory.isTrackBlocked(s, bl)) return false;
        if (stations.isNonMusicSong(s) || artistBio.isSpamTrackTitle(s.name, s.album, s.artist)) return false;
        if (s.albumId && eraAlbumIds.has(String(s.albumId))) return true;
        if (s.album && eraAlbumNames.has(normTitle(s.album))) return true;
        return false;
      })
      .sort((a, b) => (Number(b.pop) || 0) - (Number(a.pop) || 0));

    let chosen = null;
    for (const cand of matchingTop) {
      if (await isPlayableFn(cand)) {
        chosen = cand;
        break;
      }
    }

    // Fallback: pull tracks from the representative album in this era
    let chosenAlbum = eraAlbums[0];
    if (!chosen && typeof getAlbumFn === 'function') {
      for (const al of eraAlbums.slice(0, 2)) {
        try {
          const detail = await getAlbumFn(al.id);
          for (const tr of detail?.songs || []) {
            if (!tr || !tr.id || usedSongIds.has(String(tr.id))) continue;
            if (memory.isTrackBlocked(tr, bl)) continue;
            if (stations.isNonMusicSong(tr) || artistBio.isSpamTrackTitle(tr.name, tr.album, tr.artist)) continue;
            if (await isPlayableFn(tr)) {
              chosen = tr;
              chosenAlbum = al;
              break;
            }
          }
          if (chosen) break;
        } catch {
          // try next album in era
        }
      }
    }

    if (chosen) {
      usedSongIds.add(String(chosen.id));
      const yStart = yearFromTs(eraAlbums[0]?.publishTime);
      const yEnd = yearFromTs(eraAlbums[eraAlbums.length - 1]?.publishTime);
      const eraLabel =
        yStart && yEnd && yStart !== yEnd
          ? `${yStart}–${yEnd}`
          : yStart
            ? `${yStart}`
            : `时期 ${chapters.length + 1}`;
      chapters.push({
        index: chapters.length,
        title: `${eraLabel} · ${chosenAlbum?.name || chosen.album || chosen.name}`,
        eraLabel,
        album: chosenAlbum,
        tracks: [chosen],
        status: 'pending',
      });
    }
  }

  return chapters;
}

// =========================================================================
// Mechanical Fact Guard (I8 / F3)
// =========================================================================
function factGuard(text, facts = {}) {
  const raw = String(text || '');
  const violations = [];
  const allowedYears = new Set(
    (Array.isArray(facts.years) ? facts.years : Array.from(facts.years || [])).map((y) => Number(y))
  );
  allowedYears.add(new Date().getFullYear());

  const allowedTitles = new Set(
    (Array.isArray(facts.titles) ? facts.titles : Array.from(facts.titles || []))
      .map((t) => normTitle(t))
      .filter(Boolean)
  );

  // 1. Check every 4-digit year (19xx / 20xx)
  const yearMatches = raw.match(/(?:19|20)\d{2}/g) || [];
  for (const ym of yearMatches) {
    const num = Number(ym);
    if (!allowedYears.has(num)) {
      violations.push({ type: 'year', value: ym });
    }
  }

  // 2. Check every 《...》 title reference
  const titleRe = /《([^》]+)》/g;
  let m;
  while ((m = titleRe.exec(raw)) !== null) {
    const quoted = m[1].trim();
    const norm = normTitle(quoted);
    if (!norm) continue;
    let matched = allowedTitles.has(norm);
    if (!matched) {
      for (const allowed of allowedTitles) {
        if (allowed.length >= 2 && (allowed.includes(norm) || norm.includes(allowed))) {
          matched = true;
          break;
        }
      }
    }
    if (!matched) {
      violations.push({ type: 'title', value: quoted });
    }
  }

  return { ok: violations.length === 0, violations };
}

function stripViolatingSentences(text, violations) {
  if (!violations.length) return text;
  const parts = String(text || '')
    .split(/(?<=[。！？!?])/)
    .map((s) => s.trim())
    .filter(Boolean);
  const kept = parts.filter((sentence) => {
    for (const v of violations) {
      if (v.type === 'year' && sentence.includes(v.value)) return false;
      if (v.type === 'title' && sentence.includes(`《${v.value}》`)) return false;
    }
    return true;
  });
  return kept.join('').trim();
}

async function sanitizeWithFactGuard(text, facts, rewriteFn = null) {
  let current = stripForbiddenMeta(text);
  let check = factGuard(current, facts);
  if (check.ok) return { text: current, passed: true, rewritten: false, stripped: false };

  if (typeof rewriteFn === 'function') {
    try {
      const rewritten = stripForbiddenMeta(await rewriteFn(current, check.violations));
      if (rewritten) {
        current = rewritten;
        check = factGuard(current, facts);
        if (check.ok) return { text: current, passed: true, rewritten: true, stripped: false };
      }
    } catch {
      // fall through to mechanical sentence stripping
    }
  }

  const cleaned = stripViolatingSentences(current, check.violations);
  return { text: cleaned, passed: factGuard(cleaned, facts).ok, rewritten: Boolean(rewriteFn), stripped: true };
}

// =========================================================================
// Feature Session State & Lifecycle
// =========================================================================
function buildPublicSnapshot(session) {
  if (!session) return null;
  const chapters = Array.isArray(session.chapters) ? session.chapters : [];
  const totalChapters = Math.max(1, chapters.length);
  const currentChapter = Math.min(
    totalChapters - 1,
    Math.max(0, Number.isFinite(Number(session.currentChapterIndex)) ? Math.floor(Number(session.currentChapterIndex)) : 0)
  );
  return {
    id: session.id,
    kind: session.kind,
    title: session.title,
    status: session.status,
    hostId: session.host?.id || '',
    hostName: session.host?.name || '',
    totalChapters,
    currentChapter,
    themeAnchor: session.themeAnchor ? { ...session.themeAnchor } : null,
    chapters: chapters.map((ch) => ({
      index: ch.index,
      title: ch.title,
      trackIds: (ch.tracks || []).map((t) => t.id),
      status: ch.status,
    })),
  };
}

function getActiveSnapshot() {
  return buildPublicSnapshot(activeSession);
}

function getThemeAnchor() {
  if (!activeSession || activeSession.kind !== 'theme_set' || activeSession.aborted) return null;
  return activeSession.themeAnchor;
}

function isFeatureActive() {
  return Boolean(activeSession && !activeSession.aborted);
}

function abortAssetCacheRun(session, extraFiles = []) {
  if (Array.isArray(extraFiles) && extraFiles.length) {
    voiceAssets.cleanupTempAssetFiles(extraFiles, 'features');
  }
  const run = session?.assetCacheRun;
  if (!run || run.saved) return;
  run.failed = true;
  if (Array.isArray(run.createdFiles) && run.createdFiles.length) {
    voiceAssets.cleanupTempAssetFiles(run.createdFiles, 'features');
    run.createdFiles = [];
  }
}

function endActive(reason = 'exited') {
  if (!activeSession) return { ended: false, featureId: '', reason };
  const prev = activeSession;
  prev.aborted = true;
  prev.status = 'idle';
  activeSession = null;

  abortAssetCacheRun(prev);

  if (typeof radioEngine.removeBridgesByFeatureId === 'function') {
    radioEngine.removeBridgesByFeatureId(prev.id);
  }

  radioEngine.emitEvent('feature-ended', {
    featureId: prev.id,
    kind: prev.kind,
    title: prev.title,
    reason,
  });

  return { ended: true, featureId: prev.id, kind: prev.kind, title: prev.title, reason };
}

function onTrackPlayed(track) {
  if (!activeSession || activeSession.aborted) return;
  if (track && track.featureId === activeSession.id && Number.isFinite(Number(track.chapterIndex))) {
    activeSession.currentChapterIndex = Math.max(0, Math.floor(Number(track.chapterIndex)));
  }
  if (activeSession.kind === 'theme_set' && activeSession.themeAnchor && track?.id) {
    if (!activeSession.themeAnchor.playedIds.includes(String(track.id))) {
      activeSession.themeAnchor.playedIds.push(String(track.id));
    }
    return;
  }
  if (activeSession.status === 'closing' && track && track.featureId !== activeSession.id) {
    endActive('completed');
  }
}

function tagTracksForFeature(tracks, featureId, chapterIndex) {
  return (tracks || []).map((t) => ({
    ...t,
    featureId,
    chapterIndex,
  }));
}

function storeIntraChapterSilentBridges(chapters, featureId, host) {
  const created = [];
  for (const ch of chapters || []) {
    const list = ch.tracks || [];
    for (let i = 0; i < list.length - 1; i++) {
      const prev = list[i];
      const next = list[i + 1];
      if (!prev?.id || !next?.id) continue;
      const key = `${prev.id}->${next.id}`;
      const bridge = {
        key,
        prevId: prev.id,
        nextId: next.id,
        hostId: host.id,
        hostName: host.name,
        segmentType: 'silence',
        segmentTitle: '',
        parts: [],
        say: '',
        ttsUrl: '',
        voice: '',
        segueStyle: 'tail',
        kind: 'feature_chapter',
        featureId,
        createdAt: Date.now(),
      };
      radioEngine.storeBridge(key, bridge);
      created.push(bridge);
    }
  }
  return created;
}

function buildFactSheet({ kind, albumDetail, artistInfo, bioRecord, chapters }) {
  const years = new Set([new Date().getFullYear()]);
  const titles = new Set();

  if (albumDetail?.album) {
    const y = yearFromTs(albumDetail.album.publishTime);
    if (y) years.add(y);
    if (albumDetail.album.name) titles.add(albumDetail.album.name);
    for (const yBio of artistBio.extractYears(albumDetail.album.description || '')) {
      years.add(yBio);
    }
  }
  if (artistInfo?.albums) {
    for (const al of artistInfo.albums) {
      const y = yearFromTs(al.publishTime);
      if (y) years.add(y);
      if (al.name) titles.add(al.name);
    }
  }
  if (artistInfo?.desc) {
    for (const y of artistBio.extractYears(artistInfo.desc.briefDesc || '')) years.add(y);
    for (const sec of artistInfo.desc.introduction || []) {
      for (const y of artistBio.extractYears(sec.txt || '')) years.add(y);
    }
  }
  if (bioRecord) {
    for (const y of bioRecord.years || []) years.add(Number(y));
    const quoted = String(bioRecord.summary || '').match(/《([^》]+)》/g) || [];
    for (const q of quoted) titles.add(q.replace(/[《》]/g, ''));
  }
  for (const ch of chapters || []) {
    if (ch.album?.name) titles.add(ch.album.name);
    for (const t of ch.tracks || []) {
      if (t.name) titles.add(t.name);
      if (t.album) titles.add(t.album);
      const y = yearFromTs(t.publishTime);
      if (y) years.add(y);
    }
  }

  return { kind, years: Array.from(years), titles: Array.from(titles) };
}

function formatFactsForPrompt({ kind, title, albumDetail, artistInfo, bioRecord, chapter, chapterIndex, totalChapters }) {
  const lines = [`专题类型：${kind === 'album' ? '专辑精听' : '艺人人物志'}`, `标题：${title}`];
  if (albumDetail?.album) {
    const al = albumDetail.album;
    const y = yearFromTs(al.publishTime);
    lines.push(`艺人：${al.artist || '未知'}；发行年份：${y || '未知'}；厂牌：${al.company || '未知'}`);
    if (al.description) lines.push(`专辑企划资料：${al.description.slice(0, 600)}`);
  }
  if (artistInfo) {
    if (artistInfo.desc?.briefDesc) {
      lines.push(`网易云简介：${artistInfo.desc.briefDesc.slice(0, 500)}`);
    }
    if (bioRecord?.summary) {
      lines.push(`维基百科档案：${bioRecord.summary.slice(0, 900)}`);
    }
    const timeline = (artistInfo.albums || [])
      .slice(0, 12)
      .map((a) => `${yearFromTs(a.publishTime) || '未知年'}《${a.name}》`)
      .join('、');
    if (timeline) lines.push(`专辑年表：${timeline}`);
    if (!artistInfo.desc?.briefDesc && !bioRecord?.summary) {
      lines.push('【资料稀缺提醒】仅讲述声音质感、编曲与听感，严禁编造生平年代细节。');
    }
  }
  if (chapter) {
    const trackNames = (chapter.tracks || []).map((t) => `《${t.name}》`).join('、');
    lines.push(`当前章节（${chapterIndex + 1}/${totalChapters}）：${chapter.title}；曲目：${trackNames}`);
  }
  return lines.join('\n');
}

function formatStoryContinuityForPrompt(storyBeats = []) {
  const list = Array.isArray(storyBeats) ? storyBeats.filter((b) => b && b.summary) : [];
  if (!list.length) return '';
  const rows = list.slice(-5).map((b, idx) => `第 ${idx + 1} 段（${b.title || `第 ${idx + 1} 章`}）：${b.summary}`);
  return `\n## 前序章节已经讲过的故事线（本节必须顺着往下接，绝不重复已讲桥段）\n${rows.join('\n')}\n`;
}

function collectFeatureMaskedTerms(session, chapter = null) {
  const rawTerms = [];
  const push = (val) => {
    const s = String(val || '').trim();
    if (s) rawTerms.push(s);
  };

  push(session?.title);
  if (session?.albumDetail?.album) {
    push(session.albumDetail.album.name);
    push(session.albumDetail.album.artist);
    for (const ar of memory.splitTrackArtists(session.albumDetail.album.artist || '')) {
      push(ar);
    }
  }
  if (session?.artistInfo?.artist) {
    push(session.artistInfo.artist.name);
    for (const ar of memory.splitTrackArtists(session.artistInfo.artist.name || '')) {
      push(ar);
    }
  }
  for (const al of session?.artistInfo?.albums || []) {
    push(al?.name);
  }
  for (const t of session?.facts?.titles || []) {
    push(t);
  }

  const chapterList = Array.isArray(session?.chapters) ? session.chapters : chapter ? [chapter] : [];
  const chapterTitles = [];
  for (const ch of chapterList) {
    if (!ch) continue;
    if (ch.title) {
      push(ch.title);
      chapterTitles.push(ch.title);
    }
    if (ch.album?.name) push(ch.album.name);
    for (const tr of ch.tracks || []) {
      const trackTerms = voiceAssets.collectEntityMaskTerms({ track: tr });
      for (const term of trackTerms) push(term);
    }
  }

  return voiceAssets.collectEntityMaskTerms({
    maskedTerms: rawTerms,
    featureTitle: session?.title || '',
    chapterTitles,
  });
}

function hydrateCachedPartsForHost(parts, host, settings = {}) {
  const customSpeaker = String(settings?.customSpeaker || '').trim();
  const voiceLabel = customSpeaker ? `${host.shortLabel || host.name} · 自定义音色` : host.label;
  return (Array.isArray(parts) ? parts : []).map((p) => ({
    text: String(p?.text || '').trim(),
    ttsUrl: String(p?.ttsUrl || '').trim(),
    file: String(p?.file || '').trim(),
    bytes: Number(p?.bytes) || 0,
    voice: p?.voice || voiceLabel,
    hostId: p?.hostId || host.id,
    hostName: p?.hostName || host.name,
  }));
}

async function fetchFeatureOpenStingerPart({ host, settings, time, callModel }) {
  if (typeof radioEngine.getOrCreateStinger !== 'function') return null;
  try {
    const weather =
      typeof radioEngine.getCachedWeather === 'function'
        ? radioEngine.getCachedWeather(settings)
        : null;
    const stinger = await radioEngine.getOrCreateStinger({
      contextKind: 'feature_open',
      host,
      weather,
      time,
      settings,
      priority: 'interactive',
      callModel,
    });
    if (!stinger || !String(stinger.text || '').trim()) return null;
    const customSpeaker = String(settings?.customSpeaker || '').trim();
    const defaultVoiceLabel = customSpeaker ? `${host.shortLabel || host.name} · 自定义音色` : host.label;
    return {
      text: String(stinger.text).trim(),
      ttsUrl: String(stinger.ttsUrl || '').trim(),
      file: String(stinger.file || '').trim(),
      bytes: Number(stinger.bytes) || 0,
      voice: String(stinger.voice || defaultVoiceLabel || '').trim(),
      hostId: stinger.hostId || host.id,
      hostName: stinger.hostName || host.name,
    };
  } catch {
    return null;
  }
}

async function generateChapterNarration({
  session,
  chapterIndex,
  isOpening = false,
  isClosing = false,
  nextDailyTrack = null,
  evergreen = false,
  assetFilePrefix = '',
  assetBucketDir = '',
  assetUrlPrefix = '',
  shouldContinue = null,
  callModel = brain.callAgy,
}) {
  const chapter = session.chapters[chapterIndex];
  const host = session.host;
  const settings = session.settings || {};
  const isEn = host.language === 'en';
  const time = evergreen ? null : brain.getTimeContext();
  const factBlock = formatFactsForPrompt({
    kind: session.kind,
    title: session.title,
    albumDetail: session.albumDetail,
    artistInfo: session.artistInfo,
    bioRecord: session.bioRecord,
    chapter,
    chapterIndex,
    totalChapters: session.chapters.length,
  });
  const continuityBlock = formatStoryContinuityForPrompt(session.storyBeats);

  const trackListZh = chapter.tracks.map((t) => `《${t.name}》`).join('、');
  const trackListEn = chapter.tracks.map((t) => `"${t.name}"`).join(', ');

  let prompt;
  if (isEn) {
    let taskTextEn;
    if (isOpening) {
      taskTextEn = evergreen
        ? `Write a 65-105 word timeless English opening narration (2-3 breathable sentences in "parts"). Talk like a knowledgeable music-friend radio host, starting from a real band/album backstory, formation spark, studio anecdote, or sonic detail, and hand smoothly into ${trackListEn}. Never mention time of day, greetings (good morning/evening/tonight), days of the week, relative dates (today/yesterday/tomorrow), clock times, or outside weather. Never reveal system mechanics (no "feature mode started"). Every 4-digit year and quoted title MUST come strictly from the verified fact sheet above.`
        : `Write a 65-105 word English opening narration (2-3 breathable sentences in "parts"). Talk like a knowledgeable music-friend radio host, starting from a real band/album backstory, formation spark, studio anecdote, or sonic detail, and hand smoothly into ${trackListEn}. Never reveal system mechanics (no "feature mode started"). Every 4-digit year and quoted title MUST come strictly from the verified fact sheet above.`;
    } else if (isClosing) {
      taskTextEn = evergreen
        ? `This feature just finished its final track. Write a 35-65 word warm timeless English closing narration (1-2 sentences in "parts") wrapping up the story arc without repeating earlier chapters and gently easing the dial back to regular daily programming. Do NOT mention any specific upcoming daily track title, and never include time-of-day, greetings, days of the week, relative time words, or weather references.`
        : `This feature just finished its final track. Write a 35-65 word warm English closing narration (1-2 sentences in "parts") wrapping up the story arc without repeating earlier chapters, bringing the dial back to regular programming${
            nextDailyTrack ? ` and leading naturally into "${nextDailyTrack.name}"` : ''
          }.`;
    } else {
      taskTextEn = evergreen
        ? `Write a 45-80 word timeless English continuation narration (1-2 sentences in "parts") spoken over the intro of this chapter's first track. Pick up directly where the previous chapter left off (next studio quirk, lineup chemistry, creative shift, or live story) and introduce ${trackListEn} without repeating earlier beats. Never include time-of-day, greetings, days of the week, relative time words, or weather references. Every 4-digit year and quoted title MUST come strictly from the verified fact sheet above.`
        : `Write a 45-80 word English continuation narration (1-2 sentences in "parts") spoken over the intro of this chapter's first track. Pick up directly where the previous chapter left off (next studio quirk, lineup chemistry, creative shift, or live story) and introduce ${trackListEn} without repeating earlier beats. Every 4-digit year and quoted title MUST come strictly from the verified fact sheet above.`;
    }

    const clockOrEvergreenBlockEn = evergreen
      ? `## Timeless Replay Rule (Evergreen Archive)
This episode is archived for replay at any hour and in any weather. Strictly forbid time-of-day greetings (good morning/afternoon/evening/night), relative dates (tonight/today/yesterday/tomorrow/right now), days of the week, clock times, or outside weather/temperature descriptions.`
      : `## Live Studio Clock
${time.dateStr} ${time.dayOfWeekEn} ${time.timeStr} · Slot: ${time.slotEn}
Keep all time-of-day references strictly accurate to this live clock (never say "tonight" or "late night" during daytime).`;

    prompt = `${host.personaPrompt}

${clockOrEvergreenBlockEn}

## Verified Fact Sheet (Sole Factual Source — never invent years or track/album titles)
${factBlock}${continuityBlock}

## Spoken Task
${taskTextEn}

Output strictly valid JSON only:
{
  "segmentTitle": "2-5 word English moment title",
  "parts": ["Sentence 1", "Sentence 2"],
  "say": "Complete spoken English narration ready for TTS"
}`;
  } else {
    let taskText;
    if (isOpening) {
      taskText = evergreen
        ? `写一段约 100~140 字的开篇口播（2~3 句 parts），像懂音乐的电台老友一样从真实的乐队/艺人幕后故事、成团渊源、录音室轶事或专辑创作趣闻切入，埋下故事线索并自然引出第一轨 ${trackListZh}。严禁出现任何早晚问候、具体钟点、星期几、相对时间词（如「今晚」「今天」「此刻」）或窗外天气气温描述。严禁出现「已切入预加载特辑」「为您开启专题」「进入专题模式」等任何暴露系统机制的话术。所有年份与《》书名号只能来自上方资料表。`
        : `写一段约 100~140 字的开篇口播（2~3 句 parts），像懂音乐的电台老友一样从真实的乐队/艺人幕后故事、成团渊源、录音室轶事或专辑创作趣闻切入，埋下故事线索并自然引出第一轨 ${trackListZh}。时间称呼必须符合上方当前现场时间（白天严禁说「今晚」「深夜」）。严禁出现「已切入预加载特辑」「为您开启专题」「进入专题模式」等任何暴露系统机制的话术。所有年份与《》书名号只能来自上方资料表。`;
    } else if (isClosing) {
      taskText = evergreen
        ? `本场特辑刚刚播完最后一轨，写一段 55~95 字的温柔收尾口播（1~2 句 parts），顺着前面几章讲完的乐队/专辑故事线收束余韵，不重复前文桥段，把频道自然带回日常播放流。严禁提及具体下一首日常曲名，严禁出现任何早晚问候、钟点、星期几、相对时间词或窗外天气词。`
        : `本场特辑刚刚播完最后一轨，写一段 55~95 字的温柔收尾口播（1~2 句 parts），顺着前面几章讲完的乐队/专辑故事线收束余韵，不重复前文桥段，把频道自然带回日常${
            nextDailyTrack ? `并轻递进下一首日常曲目《${nextDailyTrack.name}》` : ''
          }。`;
    } else {
      taskText = evergreen
        ? `写一段 65~110 字的章节续讲口播（1~2 句 parts），铺在本章第一轨前奏上。**必须紧接着前序章节的故事线继续往下推进**（比如顺着上一章刚讲完的时期，继续聊乐队八卦、成员互动、录音室或巡演趣闻、创作转折），自然引出 ${trackListZh}，绝不重复前面已经讲过的内容。严禁出现任何早晚问候、具体钟点、星期几、相对时间词或窗外天气描述。所有年份与《》书名号必须严格来自上方资料表。`
        : `写一段 65~110 字的章节续讲口播（1~2 句 parts），铺在本章第一轨前奏上。**必须紧接着前序章节的故事线继续往下推进**（比如顺着上一章刚讲完的时期，继续聊乐队八卦、成员互动、录音室或巡演趣闻、创作转折），自然引出 ${trackListZh}，绝不重复前面已经讲过的内容。所有年份与《》书名号必须严格来自上方资料表。`;
    }

    const clockOrEvergreenBlockZh = evergreen
      ? `## 永久留档约束（严禁实时时间与气象词）
本场特辑会长期留档并在任意时刻重播，严禁输出任何早安/午安/晚上好/晚安、今晚/今夜/今天/昨晚/明天/此刻/这会儿、星期几/周末、具体钟点或窗外雨雪风晴/气温/湿度等实时时间与天气词。`
      : `## 当前现场时间
${time.dateStr} ${time.dayOfWeek} ${time.timeStr} · 时段：${time.slot}（${time.slotEn}）
时间指代必须严格贴合当前现场时间（例如上午/午后严禁说出「今晚第一首歌」「深夜」等错位时间词）。`;

    prompt = `${host.personaPrompt}

${clockOrEvergreenBlockZh}

## 真实资料表（唯一事实来源，严禁编造表外年份或曲名/专辑名）
${factBlock}${continuityBlock}

## 本次口播任务
${taskText}

只输出严格合法 JSON：
{
  "segmentTitle": "2-5词时刻标题",
  "parts": ["第1句口播", "第2句口播"],
  "say": "完整适合语音朗读的口播"
}`;
  }

  const raw = await callModel(prompt, { effort: 'low' });
  const parsed = brain.extractJson(raw);
  const rawSay = brain.cleanSpokenText(parsed.say || (Array.isArray(parsed.parts) ? parsed.parts.join(' ') : ''));

  const guarded = await sanitizeWithFactGuard(rawSay, session.facts, async (badText, violations) => {
    const vioList = violations.map((v) => `${v.type}:${v.value}`).join(', ');
    const fixPrompt = isEn
      ? `The draft narration contains unverified facts (${vioList}) not present in the fact sheet. Rewrite it in natural spoken English removing those unverified years or titles without inventing new facts${
          evergreen ? ', and never add any time-of-day, day-of-week, relative-time, or weather words' : ''
        }.\nDraft: ${badText}\nOutput only the rewritten plain text:`
      : `刚才的口播稿包含资料表里不存在的事实（${vioList}）。请重写这一段口播，删除或修正这些未证实的年份或书名号，保持自然电台口语，严禁编造新事实${
          evergreen ? '，且严禁加入任何早晚/钟点/星期/相对时间/天气词' : ''
        }。\n原稿：${badText}\n只输出重写后的纯文本：`;
    return brain.cleanSpokenText(await callModel(fixPrompt, { effort: 'low' }));
  });

  let finalSay =
    guarded.text ||
    (isEn
      ? isClosing
        ? `That wraps up our journey through ${session.title} — easing gently back into the regular dial.`
        : `Letting the music speak first — here is "${chapter?.tracks?.[0]?.name || ''}" from ${session.title}.`
      : isClosing
        ? `这一段音乐旅程慢慢落下帷幕，顺着余韵，我们回到日常频段。`
        : evergreen
          ? `直接走进声音本身，听听 ${session.title} 里这首《${chapter?.tracks?.[0]?.name || ''}》的质感。`
          : `顺着此刻的空气，听听 ${session.title} 里这首《${chapter?.tracks?.[0]?.name || ''}》的声音质感。`);

  let evergreenValid = true;
  if (evergreen) {
    const maskedTerms = collectFeatureMaskedTerms(session, chapter);
    let evCheck = voiceAssets.validateEvergreenText(finalSay, {
      forbidPrevTrack: false,
      maskedTerms,
    });
    if (!evCheck.ok) {
      const vioList = evCheck.violations.map((v) => `${v.type}:${v.match}`).join(', ');
      const evFixPrompt = isEn
        ? `The narration below will be archived for replay at any time and contains live time/date/weather words (${vioList}). Rewrite it once in natural radio-host English removing all time-of-day, greetings, days of the week, relative-time, and weather references while keeping the musical story intact and inventing zero new years or titles.\nDraft: ${finalSay}\nOutput only the rewritten plain text:`
        : `下面这段需要永久留档的电台口播里出现了实时时间/星期/天气词（${vioList}）。请只做一次定向重写清洗，去掉所有早晚问候、钟点、星期几、今晚/今天/此刻等相对时间词与窗外天气词，保持原有音乐故事与自然电台口语，严禁编造新年份或新曲名。\n原稿：${finalSay}\n只输出重写后的纯文本：`;
      try {
        const rewrittenRaw = stripForbiddenMeta(
          brain.cleanSpokenText(await callModel(evFixPrompt, { effort: 'low' }))
        );
        if (rewrittenRaw) {
          const reFactGuarded = await sanitizeWithFactGuard(rewrittenRaw, session.facts, null);
          const candidate = reFactGuarded.text;
          if (candidate && reFactGuarded.passed) {
            const evRecheck = voiceAssets.validateEvergreenText(candidate, {
              forbidPrevTrack: false,
              maskedTerms,
            });
            finalSay = candidate;
            evergreenValid = evRecheck.ok;
          } else {
            evergreenValid = false;
          }
        } else {
          evergreenValid = false;
        }
      } catch {
        evergreenValid = false;
      }
    }
  }

  // Strict abort / Zero-Idle / sleep check AFTER LLM and BEFORE TTS
  if (typeof shouldContinue === 'function' && !shouldContinue()) {
    return {
      aborted: true,
      segmentTitle: '',
      segmentType: isOpening ? 'cold_open' : 'bridge',
      segueStyle: isClosing ? 'cross' : 'intro',
      say: '',
      parts: [],
      evergreenValid: false,
      audioComplete: false,
      createdFiles: [],
    };
  }

  if (!Array.isArray(session.storyBeats)) session.storyBeats = [];
  if (!isClosing && finalSay) {
    session.storyBeats.push({
      chapterIndex,
      title: chapter?.title || `第 ${chapterIndex + 1} 章`,
      summary: finalSay.slice(0, 150),
    });
  }

  const partsText = brain.normalizeParts([], finalSay, isOpening ? 'cold_open' : 'bridge', isEn);
  const useAssetTarget = Boolean(
    assetBucketDir && assetUrlPrefix && assetFilePrefix && (!evergreen || evergreenValid)
  );
  const synthParts = await tts.synthesizeParts(partsText, host.id, {
    ttsEnabled: settings.ttsEnabled,
    customSpeaker: settings.customSpeaker,
    ...(useAssetTarget
      ? {
          targetDir: assetBucketDir,
          urlPrefix: assetUrlPrefix,
          fileNamePrefix: assetFilePrefix,
          skipDefaultCleanup: true,
        }
      : {}),
  });

  const createdFiles = [];
  if (useAssetTarget) {
    for (const part of synthParts) {
      if (!part) continue;
      const rel = voiceAssets.normalizeRelAssetFile(part.file || part.ttsUrl, 'features');
      if (rel) {
        createdFiles.push(rel);
        part.file = rel;
      }
    }
  }

  const requireAudio = Boolean(settings.ttsEnabled && tts.hasApiKey());
  const minAudioBytes = Number(voiceAssets.MIN_ASSET_AUDIO_BYTES) || Number(tts.MIN_TTS_AUDIO_BYTES) || 500;
  let audioComplete = true;
  if (requireAudio) {
    audioComplete =
      Array.isArray(synthParts) &&
      synthParts.length > 0 &&
      synthParts.every(
        (p) => Boolean(p && String(p.ttsUrl || '').trim() && Number(p.bytes) > minAudioBytes)
      );
    if (!audioComplete && createdFiles.length > 0) {
      voiceAssets.cleanupTempAssetFiles(createdFiles, 'features');
      createdFiles.length = 0;
      for (const p of synthParts) {
        if (p) {
          p.ttsUrl = '';
          p.file = '';
          p.bytes = 0;
        }
      }
    }
  }

  return {
    aborted: false,
    segmentTitle: String(parsed.segmentTitle || chapter?.title || session.title).trim(),
    segmentType: isOpening ? 'cold_open' : 'bridge',
    segueStyle: isClosing ? 'cross' : 'intro',
    say: finalSay,
    parts: synthParts,
    evergreenValid,
    audioComplete,
    createdFiles,
  };
}

function getReturnToDailyTracks({ songs, planService, stateApi = state, blocklist = null, excludeIds = [] }) {
  const bl = blocklist || memory.getBlocklist(stateApi);
  const excludeSet = new Set((Array.isArray(excludeIds) ? excludeIds : []).map((id) => String(id)));
  const isCleanDaily = (t) =>
    Boolean(t && t.id) &&
    !stations.isNonMusicSong(t) &&
    !artistBio.isSpamTrackTitle(t.name, t.album, t.artist) &&
    !(typeof audioCache.isMemoizedUnplayable === 'function' && audioCache.isMemoizedUnplayable(t.id));
  const preferUnseen = (list) => {
    const clean = (Array.isArray(list) ? list : []).filter(isCleanDaily);
    if (!excludeSet.size) return clean;
    const filtered = clean.filter((t) => !excludeSet.has(String(t.id)));
    return filtered.length ? filtered : clean;
  };
  try {
    if (planService && typeof planService.getCurrentSlotTracks === 'function') {
      const slotTracks = preferUnseen(memory.filterBlockedTracks(planService.getCurrentSlotTracks(), bl));
      if (Array.isArray(slotTracks) && slotTracks.length >= 2) {
        return slotTracks.slice(0, 3);
      }
    }
  } catch {
    // fallback below
  }
  const unblockedSongs = preferUnseen(memory.filterBlockedTracks(songs || [], bl));
  const ctx = rotation.buildRotationContext({
    plays: stateApi.getPlays(),
    stats: stateApi.getPlayStats(),
    librarySize: unblockedSongs.length,
  });
  return rotation
    .weightedSample(
      unblockedSongs.filter((s) => !rotation.isBlocked(ctx, s)),
      3,
      (s) => Math.max(0.1, rotation.weightOf(s, ctx))
    )
    .map((t) => selection.normalizeOutputTrack(t));
}

async function prepareRemainingChaptersInBackground(session, { callModel = brain.callAgy, planService = null } = {}) {
  const checkAlive = () => Boolean(activeSession && activeSession.id === session.id && !session.aborted);
  const isIdleOrStopped = () =>
    (typeof radioEngine.isPublicModeIdle === 'function' && radioEngine.isPublicModeIdle()) ||
    (typeof radioEngine.isSleepStopped === 'function' && radioEngine.isSleepStopped());
  const canContinue = () => checkAlive() && !isIdleOrStopped();

  const chapters = session.chapters || [];
  const run = session.assetCacheRun || null;
  const isEvergreenFeature = Boolean(run && (session.kind === 'album' || session.kind === 'artist'));
  const stateApi = session.stateApi || state;
  const blocklist = session.blocklist || memory.getBlocklist(stateApi);

  for (let i = 1; i < chapters.length; i++) {
    if (!canContinue()) {
      abortAssetCacheRun(session);
      return;
    }
    const prevChapter = chapters[i - 1];
    const currChapter = chapters[i];
    const prevLast = prevChapter.tracks[prevChapter.tracks.length - 1];
    const currFirst = currChapter.tracks[0];
    if (!prevLast?.id || !currFirst?.id) {
      abortAssetCacheRun(session);
      continue;
    }

    try {
      const useAssetWrite = Boolean(isEvergreenFeature && run && !run.failed);
      const narration = await generateChapterNarration({
        session,
        chapterIndex: i,
        evergreen: isEvergreenFeature,
        assetFilePrefix: useAssetWrite
          ? voiceAssets.buildFeatureFilePrefix(run.voiceSig, run.featureKey, i)
          : '',
        assetBucketDir: useAssetWrite ? run.bucketDir : '',
        assetUrlPrefix: useAssetWrite ? run.urlPrefix : '',
        shouldContinue: canContinue,
        callModel,
      });
      if (!narration || narration.aborted || !canContinue()) {
        abortAssetCacheRun(session, narration?.createdFiles);
        return;
      }

      if (isEvergreenFeature && run && !run.failed) {
        if (Array.isArray(narration.createdFiles) && narration.createdFiles.length) {
          run.createdFiles.push(...narration.createdFiles);
        }
        if (narration.evergreenValid && narration.audioComplete) {
          run.chapters[i] = {
            index: i,
            title: currChapter.title,
            segmentType: narration.segmentType,
            segmentTitle: narration.segmentTitle,
            say: narration.say,
            parts: narration.parts.map((p) => ({ ...p })),
            tracks: currChapter.tracks,
          };
        } else {
          abortAssetCacheRun(session);
        }
      }

      const key = `${prevLast.id}->${currFirst.id}`;
      const bridge = {
        key,
        prevId: prevLast.id,
        nextId: currFirst.id,
        hostId: session.host.id,
        hostName: session.host.name,
        segmentType: narration.segmentType,
        segmentTitle: narration.segmentTitle,
        parts: narration.parts,
        say: narration.say,
        ttsUrl: narration.parts[0]?.ttsUrl || '',
        voice: narration.parts[0]?.voice || session.host.label,
        segueStyle: 'intro',
        kind: 'feature_chapter',
        featureId: session.id,
        createdAt: Date.now(),
      };
      radioEngine.storeBridge(key, bridge);
      currChapter.status = 'ready';

      if (audioCache && typeof audioCache.preloadTracks === 'function') {
        audioCache.preloadTracks(currChapter.tracks, 2);
      }

      radioEngine.emitEvent('feature-chapter-ready', {
        featureId: session.id,
        chapterIndex: i,
        chapterTitle: currChapter.title,
        bridge,
        tracks: currChapter.tracks,
      });
    } catch {
      abortAssetCacheRun(session);
      if (!canContinue()) return;
      currChapter.status = 'ready';
    }
  }

  if (!canContinue()) {
    abortAssetCacheRun(session);
    return;
  }

  // Final closing chapter + return to daily tracks
  const lastChapter = chapters[chapters.length - 1];
  const lastTrack = lastChapter?.tracks?.[lastChapter.tracks.length - 1];
  const allFeatureIds = chapters.flatMap((c) => (c.tracks || []).map((t) => t.id));
  const dailyTracks = getReturnToDailyTracks({
    songs: stateApi.getSongs(),
    planService,
    stateApi,
    blocklist,
    excludeIds: allFeatureIds,
  });
  const firstDaily = dailyTracks[0] || null;

  if ((lastTrack?.id && firstDaily?.id) || (isEvergreenFeature && lastTrack?.id)) {
    try {
      const useAssetWrite = Boolean(isEvergreenFeature && run && !run.failed);
      const closing = await generateChapterNarration({
        session,
        chapterIndex: chapters.length - 1,
        isClosing: true,
        nextDailyTrack: isEvergreenFeature ? null : firstDaily,
        evergreen: isEvergreenFeature,
        assetFilePrefix: useAssetWrite
          ? voiceAssets.buildFeatureFilePrefix(run.voiceSig, run.featureKey, 'end')
          : '',
        assetBucketDir: useAssetWrite ? run.bucketDir : '',
        assetUrlPrefix: useAssetWrite ? run.urlPrefix : '',
        shouldContinue: canContinue,
        callModel,
      });
      if (!closing || closing.aborted || !canContinue()) {
        abortAssetCacheRun(session, closing?.createdFiles);
        return;
      }

      if (isEvergreenFeature && run && !run.failed) {
        if (Array.isArray(closing.createdFiles) && closing.createdFiles.length) {
          run.createdFiles.push(...closing.createdFiles);
        }
        if (closing.evergreenValid && closing.audioComplete) {
          run.closing = {
            segmentType: closing.segmentType,
            segmentTitle: closing.segmentTitle,
            say: closing.say,
            parts: closing.parts.map((p) => ({ ...p })),
          };
        } else {
          abortAssetCacheRun(session);
        }
      }

      if (lastTrack?.id && firstDaily?.id) {
        const key = `${lastTrack.id}->${firstDaily.id}`;
        const bridge = {
          key,
          prevId: lastTrack.id,
          nextId: firstDaily.id,
          hostId: session.host.id,
          hostName: session.host.name,
          segmentType: closing.segmentType,
          segmentTitle: closing.segmentTitle,
          parts: closing.parts,
          say: closing.say,
          ttsUrl: closing.parts[0]?.ttsUrl || '',
          voice: closing.parts[0]?.voice || session.host.label,
          segueStyle: 'cross',
          kind: 'feature_chapter',
          featureId: session.id,
          createdAt: Date.now(),
        };
        radioEngine.storeBridge(key, bridge);
        session.status = 'closing';
        session.returnTracks = dailyTracks;
        radioEngine.emitEvent('feature-final', {
          featureId: session.id,
          bridge,
          outroBridge: bridge,
          returnTracks: dailyTracks,
        });
      } else {
        session.status = 'closing';
        session.returnTracks = dailyTracks;
      }
    } catch {
      abortAssetCacheRun(session);
      if (!canContinue()) return;
      session.status = 'closing';
    }
  } else {
    abortAssetCacheRun(session);
    session.status = 'closing';
  }

  if (isEvergreenFeature && run) {
    const allChaptersReady =
      !run.failed &&
      canContinue() &&
      chapters.length > 0 &&
      run.chapters.length === chapters.length &&
      run.chapters.every((ch) => ch && Array.isArray(ch.parts) && ch.parts.length > 0) &&
      Boolean(run.closing && Array.isArray(run.closing.parts) && run.closing.parts.length > 0);

    if (allChaptersReady) {
      const saveRes = voiceAssets.saveFeatureAsset({
        featureKey: run.featureKey,
        kind: run.kind,
        title: run.title,
        artist: run.artist,
        voiceSig: run.voiceSig,
        factFingerprint: run.factFingerprint,
        chapters: run.chapters,
        closing: run.closing,
        complete: true,
        startEpoch: run.startEpoch,
        requireAudio: run.requireAudio,
      });
      if (saveRes && saveRes.saved) {
        run.saved = true;
        run.createdFiles = [];
      } else {
        abortAssetCacheRun(session);
      }
    } else {
      abortAssetCacheRun(session);
    }
  }
}

// =========================================================================
// Theme Set (12–18 Track Three-Arc Session)
// =========================================================================
function sampleThemeRelevantLibrary(unblockedSongs = [], query = '', stateApi = state, limit = 60) {
  const cleanSongs = (unblockedSongs || []).filter(
    (s) => s && s.id && !stations.isNonMusicSong(s) && !artistBio.isSpamTrackTitle(s.name, s.album, s.artist)
  );
  if (cleanSongs.length <= limit) return cleanSongs;

  const trackTags = (typeof stateApi?.getTrackTags === 'function' ? stateApi.getTrackTags()?.tracks : null) || {};
  const qLower = String(query || '').toLowerCase();
  const tokens = Array.from(
    new Set(
      qLower
        .split(/[\s,，、。!！?？+\/&·\-_—–]+/)
        .map((t) => t.trim())
        .filter((t) => t.length >= 2)
    )
  );
  const wantHipHop = /hip[\s-]?hop|嘻哈|说唱|rap|trap|夜店|蹦迪|club/i.test(qLower);
  const wantWestern = /欧美|英文|英语|western|english|american|uk/i.test(qLower);
  const wantElectronic = /电音|电子|夜店|舞曲|edm|house|techno|disco|funk/i.test(qLower);
  const wantJazz = /爵士|jazz|微醺|小酌|喝酒|酒吧|r&b|rnb|soul|灵魂/i.test(qLower);
  const wantRock = /摇滚|rock|朋克|punk|乐队|独立|indie/i.test(qLower);

  const scored = cleanSongs.map((s) => {
    const tag = trackTags[String(s.id)] || {};
    const hay = [
      s.name,
      s.artist,
      s.album,
      s.fromPlaylist,
      ...(Array.isArray(tag.genres) ? tag.genres : []),
      ...(Array.isArray(tag.moods) ? tag.moods : []),
      tag.scene || '',
      tag.language || '',
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    let score = Math.random() * 1.5;
    for (const tok of tokens) {
      if (hay.includes(tok)) score += 3;
    }
    if (wantHipHop && /hip[\s-]?hop|rap|trap|说唱|嘻哈|r&b|funk|club/.test(hay)) score += 5;
    if (wantElectronic && /electronic|edm|house|techno|disco|dance|synth|电音|电子|舞曲/.test(hay)) score += 4;
    if (wantJazz && /jazz|r&b|soul|funk|lounge|爵士|微醺|灵魂|小酌|大酌/.test(hay)) score += 4;
    if (wantRock && /rock|indie|punk|alt|摇滚|独立|乐队/.test(hay)) score += 4;
    if (wantWestern && (/^[a-z0-9\s'".,!?&\-()]+$/i.test(String(s.name || '').trim()) || /en|english|western/.test(hay))) {
      score += 3;
    }
    return { song: s, score };
  });

  scored.sort((a, b) => b.score - a.score);
  const topRelevant = scored.slice(0, Math.min(40, limit)).map((x) => x.song);
  const topIds = new Set(topRelevant.map((s) => String(s.id)));
  const restPool = cleanSongs.filter((s) => !topIds.has(String(s.id)));
  const diverse = [];
  const need = Math.max(0, limit - topRelevant.length);
  for (let i = 0; i < need && restPool.length > 0; i++) {
    const idx = Math.floor(Math.random() * restPool.length);
    diverse.push(restPool.splice(idx, 1)[0]);
  }
  return [...topRelevant, ...diverse];
}

function isSearchCandidateMatch(candidate, requestedName, requestedArtist) {
  if (!candidate || !candidate.name) return false;
  if (stations.isNonMusicSong(candidate)) return false;
  if (artistBio.isSpamTrackTitle(candidate.name, candidate.album, candidate.artist)) return false;
  const reqN = normTitle(requestedName);
  const candN = normTitle(candidate.name);
  if (reqN && candN && (candN.includes(reqN) || reqN.includes(candN))) return true;
  const reqA = normTitle(requestedArtist);
  const candA = normTitle(candidate.artist);
  if (reqA && candA && (candA.includes(reqA) || reqA.includes(candA))) {
    // Same artist + at least one overlapping word in title
    const reqWords = String(requestedName || '')
      .toLowerCase()
      .split(/[^a-z0-9\u4e00-\u9fff]+/)
      .filter((w) => w.length >= 2);
    if (!reqWords.length || reqWords.some((w) => String(candidate.name || '').toLowerCase().includes(w))) {
      return true;
    }
  }
  return false;
}

async function planThemeSetTracks({
  query,
  titleHint = '',
  arcHint = '',
  host,
  songs = [],
  settings = {},
  excludeIds = [],
  targetCount = 12,
  fastCount = 6,
  blocklist = null,
  stateApi = state,
  callModel = brain.callAgy,
  searchSongsFn = netease.searchSongs,
  isPlayableFn = audioCache.isTrackPlayable,
}) {
  const bl = blocklist || memory.getBlocklist(stateApi);
  const unblockedSongs = memory.filterBlockedTracks(songs || [], bl);
  const weather = radioEngine.getCachedWeather(settings);

  const { contextText } = brain.buildSharedContext({
    host,
    weather,
    settings,
    taste: stateApi.getTaste(),
    routines: stateApi.getRoutines(),
    moodRules: stateApi.getMoodRules(),
    recentPlays: stateApi.getPlays(),
    shortTermContext: radioEngine.getShortTermContext(weather, settings),
    stripAnchors: true,
  });

  const sampledLib = sampleThemeRelevantLibrary(unblockedSongs, query, stateApi, 60);
  const libHints = sampledLib.map((s) => `${s.name} - ${s.artist}`).join('\n');

  const prompt = `${contextText}

## 本地曲库片段参考
${libHints || '（曲库较少，可直接规划网易云全站可搜到的经典与优质曲目）'}

## 本次任务：主题场景长专场规划（12~18 首三段式情绪弧线）
听众场景/主题：${query}
${titleHint ? `建议标题：${titleHint}` : ''}
${arcHint ? `建议弧线：${arcHint}` : ''}
请严格贴合听众当下描述的场景与曲风需求，按「暖场起势 → 气氛推高 → 绵延/回落」三段情绪弧线规划 **${targetCount} 首**真实存在的正规录音室/经典曲目（曲库中匹配度高的优先，曲库稀疏的风格大胆选用网易云全站公认的经典欧美/华语优质代表作，严禁同一歌手连播，严禁选择「夜店之王」「车载低音炮」「EA7」「越南鼓」「DJ舞曲合辑」「步频跑歌」等廉价拼盘土嗨）。同时写一段 70~120 字的自然开篇口播，直接顺着听众此刻的场景进氛围（绝不擅自假设听众在开车或独处，严禁暴露系统机制腔）。

只输出严格合法 JSON：
{
  "title": "专场标题（6~14字）",
  "arc": "暖场起势 → 气氛推高 → 绵延回落",
  "parts": ["开篇第1句", "开篇第2句"],
  "say": "完整开篇口播",
  "tracks": [
    { "name": "歌名", "artist": "歌手", "phase": "warmup|peak|glide", "reason": "选曲理由" }
  ]
}`;

  const raw = await callModel(prompt, { effort: 'low' });
  const parsed = brain.extractJson(raw);
  const rawTracks = Array.isArray(parsed.tracks) ? parsed.tracks : [];
  const title = brain.cleanSpokenText(parsed.title || titleHint || query).slice(0, 24) || '主题长专场';
  const arc = brain.cleanSpokenText(parsed.arc || arcHint || '暖场起势 → 气氛推高 → 绵延回落');
  const rawSay = stripForbiddenMeta(
    brain.cleanSpokenText(parsed.say || (Array.isArray(parsed.parts) ? parsed.parts.join(' ') : ''))
  );
  const partsText = brain.normalizeParts(parsed.parts, rawSay, 'cold_open', host.language === 'en');
  const say = rawSay || brain.joinSpeechParts(partsText, host.language === 'en');

  const resolveSlice = async (items, usedSet) => {
    const out = [];
    for (const item of items) {
      if (!item?.name) continue;
      if (memory.isTrackBlocked(item, bl)) continue;
      if (artistBio.isSpamTrackTitle(item.name, '', item.artist)) continue;
      let match = audioCache.findLocalMatch(item.name, item.artist, unblockedSongs, usedSet);
      if (
        match &&
        (memory.isTrackBlocked(match, bl) ||
          stations.isNonMusicSong(match) ||
          artistBio.isSpamTrackTitle(match.name, match.album, match.artist) ||
          !(await isPlayableFn(match)))
      ) {
        match = null;
      }
      if (!match && typeof searchSongsFn === 'function') {
        try {
          const found = await searchSongsFn(`${item.name} ${item.artist || ''}`.trim(), 6);
          for (const c of found || []) {
            if (!c?.id || usedSet.has(String(c.id))) continue;
            if (memory.isTrackBlocked(c, bl)) continue;
            if (!isSearchCandidateMatch(c, item.name, item.artist)) continue;
            if (await isPlayableFn(c)) {
              match = c;
              break;
            }
          }
        } catch {
          // ignore search error
        }
      }
      if (match && !memory.isTrackBlocked(match, bl) && !usedSet.has(String(match.id))) {
        usedSet.add(String(match.id));
        const inLib = unblockedSongs.some((s) => String(s.id) === String(match.id));
        out.push(
          selection.normalizeOutputTrack(match, {
            reason: item.reason || '',
            isDiscovery: !inLib,
            discoverySource: inLib ? '' : 'search',
          })
        );
      }
    }
    return out;
  };

  const usedSet = new Set((excludeIds || []).map(String));
  const fastItems = rawTracks.slice(0, Math.max(fastCount, 6));
  const restItems = rawTracks.slice(fastItems.length);
  const initialTracks = await resolveSlice(fastItems, usedSet);

  return {
    title,
    arc,
    say,
    partsText,
    initialTracks,
    restItems,
    usedSet,
    resolveRemaining: async () => resolveSlice(restItems, usedSet),
  };
}

// =========================================================================
// Main Entry Points
// =========================================================================
function pickBestSearchMatch(results = [], query = '', { kind = 'artist' } = {}) {
  const qNorm = normTitle(query);
  if (!results.length || !qNorm) return null;
  const qTokens = String(query || '')
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fff]+/)
    .filter((t) => t.length >= 2);

  const scored = [];
  for (const item of results) {
    if (!item || !item.name) continue;
    if (kind === 'artist' && artistBio.isNoisyArtistName(item.name)) continue;
    const n = normTitle(item.name);
    if (!n) continue;
    let score = 0;
    if (n === qNorm) score += 100;
    else if (n.length >= 2 && (n.includes(qNorm) || qNorm.includes(n))) {
      // Avoid short 2-char partial collisions against long multi-word queries
      const ratio = Math.min(n.length, qNorm.length) / Math.max(n.length, qNorm.length);
      if (ratio >= 0.45) score += 60;
    } else if (qTokens.length >= 2) {
      const nameLower = String(item.name || '').toLowerCase();
      if (qTokens.every((tok) => nameLower.includes(tok))) score += 45;
    }
    if (item.artist && qNorm.includes(normTitle(item.artist)) && normTitle(item.artist).length >= 2) {
      score += 20;
    }
    if (score > 0) {
      scored.push({ item, score });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.length > 0 ? scored[0].item : null;
}

async function pickRandomSpecialTarget({ songs = [], stateApi = state, blocklist = null } = {}) {
  const bl = blocklist || memory.getBlocklist(stateApi);
  const preloaded = artistBio
    .listPreloadedArtists({ stateApi })
    .filter(
      (p) =>
        p &&
        p.name &&
        !artistBio.isNoisyArtistName(p.name) &&
        !memory.isTrackBlocked({ artist: p.name }, bl)
    );
  if (preloaded.length) {
    const pick = preloaded[Math.floor(Math.random() * preloaded.length)];
    return { kind: 'artist', query: pick.name };
  }
  const playlists = typeof stateApi?.getPlaylists === 'function' ? stateApi.getPlaylists() : null;
  const topArtists = artistBio
    .rankTopArtists(memory.filterBlockedTracks(songs, bl), 20, { playlists })
    .filter((ar) => !artistBio.isNoisyArtistName(ar) && !memory.isTrackBlocked({ artist: ar }, bl));
  if (topArtists.length) {
    const pick = topArtists[Math.floor(Math.random() * Math.min(12, topArtists.length))];
    return { kind: 'artist', query: pick };
  }
  return { kind: 'theme_set', query: '黑胶与城市慢拍长专场' };
}

async function runPersistentFeatureSession({
  kind,
  featureKey,
  title,
  artistName = '',
  rawChapters = [],
  albumDetail = null,
  artistInfo = null,
  bioRecord = null,
  settings,
  time,
  blocklist,
  stateApi = state,
  planService = null,
  callModel = brain.callAgy,
  runBackground = true,
}) {
  const factFingerprint = voiceAssets.buildFeatureFactFingerprint(rawChapters);
  const requireAudio = Boolean(settings.ttsEnabled && tts.hasApiKey());

  let host = null;
  if (!String(settings.pinnedHost || '').trim()) {
    const affinity = voiceAssets.findCachedFeatureHost(featureKey, {
      language: settings.djLanguage,
      customSpeaker: settings.customSpeaker,
      factFingerprint,
      requireAudio,
    });
    if (affinity && affinity.host) {
      host = affinity.host;
      if (typeof radioEngine.setLastHostId === 'function') {
        radioEngine.setLastHostId(host.id);
      }
    }
  }
  if (!host) {
    host = radioEngine.selectNextHost(settings, time.slotId);
  }

  const voiceSig = voiceAssets.buildVoiceSig(host, settings);
  const cachedFeature = voiceAssets.getFeatureAsset(featureKey, voiceSig, {
    factFingerprint,
    requireAudio,
  });
  const isCacheHit = Boolean(
    cachedFeature &&
      cachedFeature.complete === true &&
      Array.isArray(cachedFeature.chapters) &&
      cachedFeature.chapters.length === rawChapters.length &&
      cachedFeature.closing
  );

  const session = {
    id: nextSessionId(kind),
    kind,
    featureKey,
    title,
    status: 'preparing',
    aborted: false,
    host,
    settings,
    stateApi,
    blocklist,
    ...(albumDetail ? { albumDetail } : {}),
    ...(artistInfo ? { artistInfo } : {}),
    ...(bioRecord !== undefined && bioRecord !== null ? { bioRecord } : {}),
    storyBeats: [],
    chapters: [],
  };
  session.chapters = rawChapters.map((ch) => ({
    ...ch,
    tracks: tagTracksForFeature(ch.tracks, session.id, ch.index),
  }));
  session.facts = buildFactSheet({
    kind,
    albumDetail,
    artistInfo,
    bioRecord,
    chapters: session.chapters,
  });
  activeSession = session;

  const intraBridges = storeIntraChapterSilentBridges(session.chapters, session.id, host);
  const allTracks = session.chapters.flatMap((ch) => ch.tracks);

  // --- Cache Hit: 0 chapter LLM / 0 chapter TTS, prepend dynamic feature_open stinger & return readyBridges + returnTracks ---
  if (isCacheHit) {
    const stingerPart = await fetchFeatureOpenStingerPart({
      host,
      settings,
      time,
      callModel,
    });
    if (session.aborted || activeSession !== session) {
      return { aborted: true, tracks: [], feature: null };
    }

    const cachedCh0 = cachedFeature.chapters[0];
    const cachedCh0Parts = hydrateCachedPartsForHost(cachedCh0.parts, host, settings);
    const openingParts = stingerPart ? [stingerPart, ...cachedCh0Parts] : [...cachedCh0Parts];
    const openingSay = stingerPart
      ? brain.joinSpeechParts(
          openingParts.map((p) => p.text),
          host.language === 'en'
        )
      : String(
          cachedCh0.say ||
            brain.joinSpeechParts(
              cachedCh0Parts.map((p) => p.text),
              host.language === 'en'
            )
        );

    const readyBridges = [...intraBridges];
    session.chapters[0].status = 'ready';

    for (let i = 1; i < session.chapters.length; i++) {
      const prevChapter = session.chapters[i - 1];
      const currChapter = session.chapters[i];
      const prevLast = prevChapter.tracks[prevChapter.tracks.length - 1];
      const currFirst = currChapter.tracks[0];
      const cachedCh = cachedFeature.chapters[i];
      currChapter.status = 'ready';
      if (!prevLast?.id || !currFirst?.id || !cachedCh) continue;

      const chParts = hydrateCachedPartsForHost(cachedCh.parts, host, settings);
      const chSay = String(
        cachedCh.say ||
          brain.joinSpeechParts(
            chParts.map((p) => p.text),
            host.language === 'en'
          )
      );
      const key = `${prevLast.id}->${currFirst.id}`;
      const bridge = {
        key,
        prevId: prevLast.id,
        nextId: currFirst.id,
        hostId: host.id,
        hostName: host.name,
        segmentType: cachedCh.segmentType || 'bridge',
        segmentTitle: cachedCh.segmentTitle || currChapter.title || session.title,
        parts: chParts,
        say: chSay,
        ttsUrl: chParts[0]?.ttsUrl || '',
        voice: chParts[0]?.voice || host.label,
        segueStyle: 'intro',
        kind: 'feature_chapter',
        featureId: session.id,
        cachedFeature: true,
        createdAt: Date.now(),
      };
      radioEngine.storeBridge(key, bridge);
      readyBridges.push(bridge);
    }

    const returnTracks = getReturnToDailyTracks({
      songs: stateApi.getSongs(),
      planService,
      stateApi,
      blocklist,
      excludeIds: allTracks.map((t) => t.id),
    });
    const lastChapter = session.chapters[session.chapters.length - 1];
    const lastTrack = lastChapter?.tracks?.[lastChapter.tracks.length - 1];
    const firstDaily = returnTracks[0] || null;
    if (lastTrack?.id && firstDaily?.id && cachedFeature.closing) {
      const closingParts = hydrateCachedPartsForHost(cachedFeature.closing.parts, host, settings);
      const closingSay = String(
        cachedFeature.closing.say ||
          brain.joinSpeechParts(
            closingParts.map((p) => p.text),
            host.language === 'en'
          )
      );
      const key = `${lastTrack.id}->${firstDaily.id}`;
      const closingBridge = {
        key,
        prevId: lastTrack.id,
        nextId: firstDaily.id,
        hostId: host.id,
        hostName: host.name,
        segmentType: cachedFeature.closing.segmentType || 'bridge',
        segmentTitle: cachedFeature.closing.segmentTitle || session.title,
        parts: closingParts,
        say: closingSay,
        ttsUrl: closingParts[0]?.ttsUrl || '',
        voice: closingParts[0]?.voice || host.label,
        segueStyle: 'cross',
        kind: 'feature_chapter',
        featureId: session.id,
        cachedFeature: true,
        createdAt: Date.now(),
      };
      radioEngine.storeBridge(key, closingBridge);
      readyBridges.push(closingBridge);
    }

    session.status = 'closing';
    session.returnTracks = returnTracks;
    voiceAssets.markFeaturePlayed(cachedFeature.key || { voiceSig, featureKey });

    if (audioCache && typeof audioCache.preloadTracks === 'function') {
      audioCache.preloadTracks(allTracks.slice(0, 3), 2);
    }

    const djMsg = {
      role: 'dj',
      kind: 'feature_start',
      featureId: session.id,
      segmentTitle: cachedCh0.segmentTitle || session.chapters[0]?.title || session.title,
      segmentType: 'cold_open',
      segueStyle: 'intro',
      hostId: host.id,
      hostName: host.name,
      persona: host.id,
      text: openingSay,
      say: openingSay,
      parts: openingParts,
      action: 'play',
      tracks: allTracks,
      ttsUrl: openingParts[0]?.ttsUrl || '',
      voice: openingParts[0]?.voice || host.label,
      cachedFeature: true,
    };

    return {
      feature: buildPublicSnapshot(session),
      tracks: allTracks,
      dj: djMsg,
      host: hosts.toPublicHost(host),
      readyBridges,
      returnTracks,
      cachedFeature: true,
    };
  }

  // --- Cache Miss: generate evergreen Chapter 0 & stage full run for atomic persistence ---
  const startEpoch = voiceAssets.getEpoch('features');
  const assetBucketDir = voiceAssets.getBucketDir('features');
  const assetUrlPrefix = voiceAssets.getBucketUrlPrefix('features');
  session.assetCacheRun = {
    featureKey,
    kind,
    title,
    artist: artistName,
    voiceSig,
    factFingerprint,
    startEpoch,
    requireAudio,
    bucketDir: assetBucketDir,
    urlPrefix: assetUrlPrefix,
    chapters: new Array(session.chapters.length).fill(null),
    closing: null,
    createdFiles: [],
    failed: false,
    saved: false,
  };

  const opening = await generateChapterNarration({
    session,
    chapterIndex: 0,
    isOpening: true,
    evergreen: true,
    assetFilePrefix: voiceAssets.buildFeatureFilePrefix(voiceSig, featureKey, 0),
    assetBucketDir,
    assetUrlPrefix,
    callModel,
  });
  if (session.aborted || activeSession !== session) {
    abortAssetCacheRun(session, opening?.createdFiles);
    return { aborted: true, tracks: [], feature: null };
  }

  if (Array.isArray(opening.createdFiles) && opening.createdFiles.length) {
    session.assetCacheRun.createdFiles.push(...opening.createdFiles);
  }
  if (opening.evergreenValid && opening.audioComplete) {
    // Store pure evergreen Chapter 0 WITHOUT dynamic feature_open stinger
    session.assetCacheRun.chapters[0] = {
      index: 0,
      title: session.chapters[0].title,
      segmentType: opening.segmentType,
      segmentTitle: opening.segmentTitle,
      say: opening.say,
      parts: opening.parts.map((p) => ({ ...p })),
      tracks: session.chapters[0].tracks,
    };
  } else {
    abortAssetCacheRun(session);
  }

  // Prepend dynamic feature_open stinger ONLY for current playback (never persisted in Chapter 0)
  const stingerPart = await fetchFeatureOpenStingerPart({
    host,
    settings,
    time,
    callModel,
  });
  if (session.aborted || activeSession !== session) {
    abortAssetCacheRun(session);
    return { aborted: true, tracks: [], feature: null };
  }

  const openingParts = stingerPart ? [stingerPart, ...opening.parts] : [...opening.parts];
  const openingSay = stingerPart
    ? brain.joinSpeechParts(
        openingParts.map((p) => p.text),
        host.language === 'en'
      )
    : opening.say;

  session.chapters[0].status = 'ready';
  session.status = 'playing';

  if (audioCache && typeof audioCache.preloadTracks === 'function') {
    audioCache.preloadTracks(allTracks.slice(0, 3), 2);
  }

  if (runBackground) {
    prepareRemainingChaptersInBackground(session, { callModel, planService }).catch(() => {
      abortAssetCacheRun(session);
    });
  }

  const djMsg = {
    role: 'dj',
    kind: 'feature_start',
    featureId: session.id,
    segmentTitle: opening.segmentTitle,
    segmentType: 'cold_open',
    segueStyle: 'intro',
    hostId: host.id,
    hostName: host.name,
    persona: host.id,
    text: openingSay,
    say: openingSay,
    parts: openingParts,
    action: 'play',
    tracks: allTracks,
    ttsUrl: openingParts[0]?.ttsUrl || '',
    voice: openingParts[0]?.voice || host.label,
    cachedFeature: false,
  };

  return {
    feature: buildPublicSnapshot(session),
    tracks: allTracks,
    dj: djMsg,
    host: hosts.toPublicHost(host),
    readyBridges: intraBridges,
    returnTracks: [],
    cachedFeature: false,
  };
}

async function startFeature(
  {
    random = false,
    kind = '',
    id = null,
    query = '',
    seriesOption = null,
    nowPlaying = null,
  } = {},
  deps = {}
) {
  const neteaseApi = deps.netease || netease;
  const isPlayableFn = deps.isPlayableFn || audioCache.isTrackPlayable;
  const callModel = deps.callModel || brain.callAgy;
  const stateApi = deps.stateApi || state;
  const planService = deps.planService || null;
  const fetchFn = deps.fetchFn || globalThis.fetch;
  const runBackground = deps.runBackground !== false;

  // Preempt any previous feature cleanly
  endActive('preempted');

  const settings = stateApi.getSettings();
  const blocklist = deps.blocklist || memory.getBlocklist(stateApi);
  const songs = memory.filterBlockedTracks(stateApi.getSongs(), blocklist);
  const time = brain.getTimeContext();

  let effectiveKind = String(kind || '').trim().toLowerCase();
  let effectiveQuery = String(query || '').trim();
  let effectiveId = id;

  if (seriesOption && typeof seriesOption === 'object') {
    effectiveKind = 'theme_set';
    effectiveQuery = String(seriesOption.query || seriesOption.title || effectiveQuery).trim();
  } else if (random) {
    const picked = await pickRandomSpecialTarget({ songs, stateApi, blocklist });
    effectiveKind = picked.kind;
    effectiveQuery = picked.query;
  }

  if (!effectiveKind) effectiveKind = 'artist';

  // --- Kind 1: Theme Set (dynamic, never permanently archived) ---
  if (effectiveKind === 'theme_set') {
    const host = radioEngine.selectNextHost(settings, time.slotId);
    const session = {
      id: nextSessionId('theme_set'),
      kind: 'theme_set',
      title: seriesOption?.title || effectiveQuery || '主题长专场',
      status: 'preparing',
      aborted: false,
      host,
      settings,
      chapters: [],
      themeAnchor: {
        title: seriesOption?.title || effectiveQuery || '主题长专场',
        query: effectiveQuery || '主题场景长专场',
        arc: seriesOption?.arc || '暖场起势 → 气氛推高 → 绵延回落',
        phaseIndex: 0,
        phaseLabel: '暖场起势',
        playedIds: [],
        storyBeats: [],
      },
      pendingPool: [],
    };
    activeSession = session;

    const planned = await planThemeSetTracks({
      query: effectiveQuery,
      titleHint: seriesOption?.title || '',
      arcHint: seriesOption?.arc || '',
      host,
      songs,
      settings,
      excludeIds: nowPlaying?.id ? [nowPlaying.id] : [],
      targetCount: 12,
      fastCount: 6,
      blocklist,
      stateApi,
      callModel,
      searchSongsFn: neteaseApi.searchSongs,
      isPlayableFn,
    });

    if (session.aborted || activeSession !== session) {
      return { aborted: true, tracks: [], feature: null };
    }

    session.title = planned.title;
    session.themeAnchor.title = planned.title;
    if (planned.say) {
      session.themeAnchor.storyBeats.push(String(planned.say).slice(0, 140));
    }
    session.themeAnchor.arc = planned.arc;
    const taggedTracks = tagTracksForFeature(planned.initialTracks, session.id, 0);
    session.chapters = [
      { index: 0, title: planned.title, tracks: taggedTracks, status: 'ready' },
    ];
    session.status = 'playing';

    const synthParts = await tts.synthesizeParts(planned.partsText, host.id, {
      ttsEnabled: settings.ttsEnabled,
      customSpeaker: settings.customSpeaker,
    });

    const djMsg = {
      role: 'dj',
      kind: 'feature_start',
      featureId: session.id,
      segmentTitle: planned.title,
      segmentType: 'cold_open',
      segueStyle: 'intro',
      hostId: host.id,
      hostName: host.name,
      persona: host.id,
      text: planned.say,
      say: planned.say,
      parts: synthParts,
      action: 'play',
      tracks: taggedTracks,
      ttsUrl: synthParts[0]?.ttsUrl || '',
      voice: synthParts[0]?.voice || host.label,
    };

    if (runBackground && planned.restItems.length) {
      planned
        .resolveRemaining()
        .then((more) => {
          if (activeSession !== session || session.aborted) return;
          const taggedMore = tagTracksForFeature(more, session.id, 1);
          session.pendingPool.push(...taggedMore);
          radioEngine.emitEvent('feature-chapter-ready', {
            featureId: session.id,
            chapterIndex: 1,
            chapterTitle: `${session.title} · 后续曲目`,
            tracks: taggedMore,
          });
        })
        .catch(() => {});
    }

    return {
      feature: buildPublicSnapshot(session),
      tracks: taggedTracks,
      dj: djMsg,
      host: hosts.toPublicHost(host),
    };
  }

  // --- Kind 2: Album Feature (evergreen + persistent voice_assets reuse) ---
  if (effectiveKind === 'album') {
    let albumId = effectiveId;
    if (!albumId && effectiveQuery) {
      const results = await neteaseApi.searchAlbums(effectiveQuery, 6);
      const best = pickBestSearchMatch(results, effectiveQuery, { kind: 'album' });
      if (!best) return { notFound: true, message: `未找到专辑「${effectiveQuery}」` };
      albumId = best.id;
    }
    const albumDetail = await neteaseApi.getAlbum(albumId);
    const playable = [];
    for (const tr of albumDetail.songs || []) {
      if (playable.length >= MAX_ALBUM_TRACKS) break;
      if (memory.isTrackBlocked(tr, blocklist)) continue;
      if (stations.isNonMusicSong(tr) || artistBio.isSpamTrackTitle(tr.name, tr.album, tr.artist)) continue;
      if (await isPlayableFn(tr)) playable.push(tr);
    }
    if (!playable.length) {
      return { notFound: true, message: `专辑《${albumDetail?.album?.name || effectiveQuery}》暂无完整可播曲目` };
    }

    const chapters = buildAlbumChapters(playable, { blocklist });
    const resolvedAlbumId = albumDetail?.album?.id ?? albumId;
    return runPersistentFeatureSession({
      kind: 'album',
      featureKey: `album:${resolvedAlbumId}`,
      title: `《${albumDetail.album.name}》精听`,
      artistName: String(albumDetail.album.artist || ''),
      rawChapters: chapters,
      albumDetail,
      settings,
      time,
      blocklist,
      stateApi,
      planService,
      callModel,
      runBackground,
    });
  }

  // --- Kind 3: Artist Feature (evergreen + persistent voice_assets reuse) ---
  let artistObj = effectiveId ? { id: effectiveId, name: effectiveQuery } : null;
  if (!artistObj?.id && effectiveQuery) {
    const found = await neteaseApi.searchArtists(effectiveQuery, 6);
    const best = pickBestSearchMatch(found, effectiveQuery, { kind: 'artist' });
    if (!best) {
      if (router.looksLikeThemeQuery(effectiveQuery, query)) {
        return startFeature(
          {
            kind: 'theme_set',
            query: effectiveQuery,
            nowPlaying,
          },
          deps
        );
      }
      return { notFound: true, message: `未找到艺人「${effectiveQuery}」` };
    }
    artistObj = best;
  }
  if (!artistObj?.id) {
    return { notFound: true, message: '缺少艺人信息' };
  }
  if (artistObj.name && memory.isTrackBlocked({ artist: artistObj.name }, blocklist)) {
    return { notFound: true, blocked: true, message: `艺人「${artistObj.name}」已在永久拉黑名单中` };
  }

  const [desc, albums, topSongs] = await Promise.all([
    neteaseApi.getArtistDesc(artistObj.id).catch(() => ({ briefDesc: '', introduction: [] })),
    neteaseApi.getArtistAlbums(artistObj.id, { limit: 50, maxTotal: 80 }).catch(() => []),
    neteaseApi.getArtistTopSongs(artistObj.id).catch(() => []),
  ]);

  const descLen = (desc.briefDesc || '').length + (desc.introduction || []).reduce((a, s) => a + (s.txt || '').length, 0);
  // 0ms cache lookup first; on-demand 5s wiki fallback only when uncached and NetEase desc < 400 chars
  let bioRecord = await artistBio.getArtistBio(artistObj.name, {
    fetchFn,
    stateApi,
    timeoutMs: 5000,
    allowNetwork: descLen < 400,
  });
  if (!bioRecord && descLen < 400) {
    bioRecord = null;
  }

  const chapters = await buildArtistChapters({
    albums,
    topSongs,
    getAlbumFn: neteaseApi.getAlbum,
    isPlayableFn,
    blocklist,
  });
  if (!chapters.length) {
    return { notFound: true, message: `艺人「${artistObj.name}」暂无完整可播代表作` };
  }

  return runPersistentFeatureSession({
    kind: 'artist',
    featureKey: `artist:${artistObj.id}`,
    title: `${artistObj.name} 人物志`,
    artistName: String(artistObj.name || ''),
    rawChapters: chapters,
    artistInfo: { artist: artistObj, desc, albums, topSongs },
    bioRecord,
    settings,
    time,
    blocklist,
    stateApi,
    planService,
    callModel,
    runBackground,
  });
}

async function refillThemeSet({ queueIds = [], count = 4 } = {}, deps = {}) {
  if (!activeSession || activeSession.kind !== 'theme_set' || activeSession.aborted) {
    return null;
  }
  const session = activeSession;
  const stateApi = deps.stateApi || state;
  const blocklist = deps.blocklist || memory.getBlocklist(stateApi);
  const exclude = new Set([...(queueIds || []).map(String), ...(session.themeAnchor.playedIds || [])]);

  // Drain pre-resolved background theme pool first (hard-filtering permanent blocklist)
  const fromPool = [];
  while (session.pendingPool.length && fromPool.length < count) {
    const next = session.pendingPool.shift();
    if (next && !memory.isTrackBlocked(next, blocklist) && !exclude.has(String(next.id))) {
      exclude.add(String(next.id));
      fromPool.push(next);
    }
  }
  if (fromPool.length >= Math.min(3, count)) {
    return { tracks: fromPool, themeAnchor: { ...session.themeAnchor } };
  }

  const planned = await planThemeSetTracks({
    query: session.themeAnchor.query,
    titleHint: session.themeAnchor.title,
    arcHint: session.themeAnchor.arc,
    host: session.host,
    songs: stateApi.getSongs(),
    settings: stateApi.getSettings(),
    excludeIds: Array.from(exclude),
    targetCount: 6,
    fastCount: 6,
    blocklist,
    stateApi,
    callModel: deps.callModel || brain.callAgy,
    searchSongsFn: (deps.netease || netease).searchSongs,
    isPlayableFn: deps.isPlayableFn || audioCache.isTrackPlayable,
  });

  const extra = tagTracksForFeature(memory.filterBlockedTracks(planned.initialTracks, blocklist), session.id, 1);
  return {
    tracks: [...fromPool, ...extra].slice(0, Math.max(count, 4)),
    themeAnchor: { ...session.themeAnchor },
  };
}

async function nudgeThemeSet(userMessage, { queueIds = [] } = {}, deps = {}) {
  if (!activeSession || activeSession.kind !== 'theme_set' || activeSession.aborted) {
    return null;
  }
  const session = activeSession;
  const stateApi = deps.stateApi || state;
  const blocklist = deps.blocklist || memory.getBlocklist(stateApi);
  session.themeAnchor.query = `${session.themeAnchor.query}；听众刚刚微调：${String(userMessage || '').trim()}`;
  session.pendingPool = [];
  const planned = await planThemeSetTracks({
    query: session.themeAnchor.query,
    titleHint: session.themeAnchor.title,
    arcHint: session.themeAnchor.arc,
    host: session.host,
    songs: stateApi.getSongs(),
    settings: stateApi.getSettings(),
    excludeIds: [...(queueIds || []).map(String), ...(session.themeAnchor.playedIds || [])],
    targetCount: 8,
    fastCount: 6,
    blocklist,
    stateApi,
    callModel: deps.callModel || brain.callAgy,
    searchSongsFn: (deps.netease || netease).searchSongs,
    isPlayableFn: deps.isPlayableFn || audioCache.isTrackPlayable,
  });

  const tracks = tagTracksForFeature(memory.filterBlockedTracks(planned.initialTracks, blocklist), session.id, 1);
  return {
    feature: buildPublicSnapshot(session),
    tracks,
    say: planned.say,
    partsText: planned.partsText,
  };
}

async function exitFeature({ queueIds = [], planService = null } = {}) {
  const ended = endActive('exited');
  const tracks = getReturnToDailyTracks({ songs: state.getSongs(), planService }).filter(
    (t) => !(queueIds || []).map(String).includes(String(t.id))
  );
  return {
    ended: true,
    featureId: ended.featureId,
    tracks,
  };
}

module.exports = {
  buildAlbumChapters,
  buildArtistChapters,
  factGuard,
  sanitizeWithFactGuard,
  generateChapterNarration,
  startFeature,
  exitFeature,
  endActive,
  getActiveSnapshot,
  getThemeAnchor,
  isFeatureActive,
  refillThemeSet,
  nudgeThemeSet,
  onTrackPlayed,
  prepareRemainingChaptersInBackground,
};
