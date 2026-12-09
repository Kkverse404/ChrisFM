/**
 * [INPUT]: 依赖 server/netease.js、server/artist-bio.js、server/audio-cache.js、server/brain.js、server/tts.js、server/radio-engine.js、server/selection.js
 * [OUTPUT]: 提供 buildAlbumChapters / buildArtistChapters / factGuard / sanitizeWithFactGuard / startFeature / exitFeature / endActive / getActiveSnapshot / getThemeAnchor / refillThemeSet / nudgeThemeSet / onTrackPlayed
 * [POS]: 统一承载三类深度专场（artist 艺人时间线 / album 专辑精听 / theme_set 主题场景长专场）的状态机、事实校验与后台章节预备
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
const memory = require('./memory');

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
  return {
    id: session.id,
    kind: session.kind,
    title: session.title,
    status: session.status,
    hostId: session.host?.id || '',
    hostName: session.host?.name || '',
    themeAnchor: session.themeAnchor ? { ...session.themeAnchor } : null,
    chapters: (session.chapters || []).map((ch) => ({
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

function endActive(reason = 'exited') {
  if (!activeSession) return { ended: false, featureId: '', reason };
  const prev = activeSession;
  prev.aborted = true;
  prev.status = 'idle';
  activeSession = null;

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
  for (const ch of chapters || []) {
    const list = ch.tracks || [];
    for (let i = 0; i < list.length - 1; i++) {
      const prev = list[i];
      const next = list[i + 1];
      if (!prev?.id || !next?.id) continue;
      const key = `${prev.id}->${next.id}`;
      radioEngine.storeBridge(key, {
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
      });
    }
  }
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

async function generateChapterNarration({
  session,
  chapterIndex,
  isOpening = false,
  isClosing = false,
  nextDailyTrack = null,
  callModel = brain.callAgy,
}) {
  const chapter = session.chapters[chapterIndex];
  const host = session.host;
  const settings = session.settings;
  const isEn = host.language === 'en';
  const time = brain.getTimeContext();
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
      taskTextEn = `Write a 65-105 word English opening narration (2-3 breathable sentences in "parts"). Talk like a knowledgeable music-friend radio host, starting from a real band/album backstory, formation spark, studio anecdote, or sonic detail, and hand smoothly into ${trackListEn}. Never reveal system mechanics (no "feature mode started"). Every 4-digit year and quoted title MUST come strictly from the verified fact sheet above.`;
    } else if (isClosing) {
      taskTextEn = `This feature just finished its final track. Write a 35-65 word warm English closing narration (1-2 sentences in "parts") wrapping up the story arc without repeating earlier chapters, bringing the dial back to regular programming${
        nextDailyTrack ? ` and leading naturally into "${nextDailyTrack.name}"` : ''
      }.`;
    } else {
      taskTextEn = `Write a 45-80 word English continuation narration (1-2 sentences in "parts") spoken over the intro of this chapter's first track. Pick up directly where the previous chapter left off (next studio quirk, lineup chemistry, creative shift, or live story) and introduce ${trackListEn} without repeating earlier beats. Every 4-digit year and quoted title MUST come strictly from the verified fact sheet above.`;
    }

    prompt = `${host.personaPrompt}

## Live Studio Clock
${time.dateStr} ${time.dayOfWeekEn} ${time.timeStr} · Slot: ${time.slotEn}
Keep all time-of-day references strictly accurate to this live clock (never say "tonight" or "late night" during daytime).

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
      taskText = `写一段约 100~140 字的开篇口播（2~3 句 parts），像懂音乐的电台老友一样从真实的乐队/艺人幕后故事、成团渊源、录音室轶事或专辑创作趣闻切入，埋下故事线索并自然引出第一轨 ${trackListZh}。时间称呼必须符合上方当前现场时间（白天严禁说「今晚」「深夜」）。严禁出现「已切入预加载特辑」「为您开启专题」「进入专题模式」等任何暴露系统机制的话术。所有年份与《》书名号只能来自上方资料表。`;
    } else if (isClosing) {
      taskText = `本场特辑刚刚播完最后一轨，写一段 55~95 字的温柔收尾口播（1~2 句 parts），顺着前面几章讲完的乐队/专辑故事线收束余韵，不重复前文桥段，把频道自然带回日常${
        nextDailyTrack ? `并轻递进下一首日常曲目《${nextDailyTrack.name}》` : ''
      }。`;
    } else {
      taskText = `写一段 65~110 字的章节续讲口播（1~2 句 parts），铺在本章第一轨前奏上。**必须紧接着前序章节的故事线继续往下推进**（比如顺着上一章刚讲完的时期，继续聊乐队八卦、成员互动、录音室或巡演趣闻、创作转折），自然引出 ${trackListZh}，绝不重复前面已经讲过的内容。所有年份与《》书名号必须严格来自上方资料表。`;
    }

    prompt = `${host.personaPrompt}

## 当前现场时间
${time.dateStr} ${time.dayOfWeek} ${time.timeStr} · 时段：${time.slot}（${time.slotEn}）
时间指代必须严格贴合当前现场时间（例如上午/午后严禁说出「今晚第一首歌」「深夜」等错位时间词）。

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
      ? `The draft narration contains unverified facts (${vioList}) not present in the fact sheet. Rewrite it in natural spoken English removing those unverified years or titles without inventing new facts.\nDraft: ${badText}\nOutput only the rewritten plain text:`
      : `刚才的口播稿包含资料表里不存在的事实（${vioList}）。请重写这一段口播，删除或修正这些未证实的年份或书名号，保持自然电台口语，严禁编造新事实。\n原稿：${badText}\n只输出重写后的纯文本：`;
    return brain.cleanSpokenText(await callModel(fixPrompt, { effort: 'low' }));
  });

  const finalSay =
    guarded.text ||
    (isEn
      ? isClosing
        ? `That wraps up our journey through ${session.title} — easing gently back into the regular dial.`
        : `Letting the music speak first — here is "${chapter?.tracks?.[0]?.name || ''}" from ${session.title}.`
      : isClosing
        ? `这一段音乐旅程慢慢落下帷幕，顺着余韵，我们回到日常频段。`
        : `顺着此刻的空气，听听 ${session.title} 里这首《${chapter?.tracks?.[0]?.name || ''}》的声音质感。`);
  if (!Array.isArray(session.storyBeats)) session.storyBeats = [];
  if (!isClosing && finalSay) {
    session.storyBeats.push({
      chapterIndex,
      title: chapter?.title || `第 ${chapterIndex + 1} 章`,
      summary: finalSay.slice(0, 150),
    });
  }
  const partsText = brain.normalizeParts([], finalSay, isOpening ? 'cold_open' : 'bridge', isEn);
  const synthParts = await tts.synthesizeParts(partsText, host.id, {
    ttsEnabled: settings.ttsEnabled,
    customSpeaker: settings.customSpeaker,
  });

  return {
    segmentTitle: String(parsed.segmentTitle || chapter?.title || session.title).trim(),
    segmentType: isOpening ? 'cold_open' : 'bridge',
    segueStyle: isClosing ? 'cross' : 'intro',
    say: finalSay,
    parts: synthParts,
  };
}

function getReturnToDailyTracks({ songs, planService, stateApi = state, blocklist = null }) {
  const bl = blocklist || memory.getBlocklist(stateApi);
  try {
    if (planService && typeof planService.getCurrentSlotTracks === 'function') {
      const slotTracks = memory.filterBlockedTracks(planService.getCurrentSlotTracks(), bl);
      if (Array.isArray(slotTracks) && slotTracks.length >= 2) {
        return slotTracks.slice(0, 3);
      }
    }
  } catch {
    // fallback below
  }
  const unblockedSongs = memory.filterBlockedTracks(songs || [], bl);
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
  const chapters = session.chapters || [];

  for (let i = 1; i < chapters.length; i++) {
    if (!checkAlive()) return;
    const prevChapter = chapters[i - 1];
    const currChapter = chapters[i];
    const prevLast = prevChapter.tracks[prevChapter.tracks.length - 1];
    const currFirst = currChapter.tracks[0];
    if (!prevLast?.id || !currFirst?.id) continue;

    try {
      const narration = await generateChapterNarration({
        session,
        chapterIndex: i,
        callModel,
      });
      if (!checkAlive()) return;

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
      if (!checkAlive()) return;
      currChapter.status = 'ready';
    }
  }

  if (!checkAlive()) return;

  // Final closing chapter + return to daily tracks
  const lastChapter = chapters[chapters.length - 1];
  const lastTrack = lastChapter?.tracks?.[lastChapter.tracks.length - 1];
  const dailyTracks = getReturnToDailyTracks({ songs: state.getSongs(), planService });
  const firstDaily = dailyTracks[0] || null;

  if (lastTrack?.id && firstDaily?.id) {
    try {
      const closing = await generateChapterNarration({
        session,
        chapterIndex: chapters.length - 1,
        isClosing: true,
        nextDailyTrack: firstDaily,
        callModel,
      });
      if (!checkAlive()) return;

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
        returnTracks: dailyTracks,
      });
    } catch {
      if (!checkAlive()) return;
      session.status = 'closing';
    }
  } else {
    session.status = 'closing';
  }
}

// =========================================================================
// Theme Set (12–18 Track Three-Arc Session)
// =========================================================================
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

  const { contextText } = brain.buildSharedContext({
    host,
    weather: radioEngine.getCachedWeather(settings),
    settings,
    taste: stateApi.getTaste(),
    routines: stateApi.getRoutines(),
    moodRules: stateApi.getMoodRules(),
    recentPlays: stateApi.getPlays(),
    stripAnchors: true,
  });

  const libHints = unblockedSongs
    .slice(0, 60)
    .map((s) => `${s.name} - ${s.artist}`)
    .join('\n');

  const prompt = `${contextText}

## 本地曲库片段参考
${libHints || '（曲库较少，可直接规划网易云全站可搜到的经典与优质曲目）'}

## 本次任务：主题场景长专场规划（12~18 首三段式情绪弧线）
听众场景/主题：${query}
${titleHint ? `建议标题：${titleHint}` : ''}
${arcHint ? `建议弧线：${arcHint}` : ''}
请按「暖场起势 → 气氛推高 → 绵延/回落」三段情绪弧线规划 **${targetCount} 首**真实存在的曲目（允许优先从曲库挑，曲库稀疏的风格大胆覆盖网易云全站优质歌曲，严禁同一歌手连播）。同时写一段 70~120 字的自然开篇口播（直接带听众进氛围，严禁暴露系统机制腔）。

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
      let match = audioCache.findLocalMatch(item.name, item.artist, unblockedSongs, usedSet);
      if (match && (memory.isTrackBlocked(match, bl) || !(await isPlayableFn(match)))) match = null;
      if (!match && typeof searchSongsFn === 'function') {
        try {
          const found = await searchSongsFn(`${item.name} ${item.artist || ''}`.trim(), 4);
          for (const c of found || []) {
            if (!c?.id || usedSet.has(String(c.id))) continue;
            if (memory.isTrackBlocked(c, bl)) continue;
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
function pickBestSearchMatch(results = [], query = '') {
  const qNorm = normTitle(query);
  if (!results.length) return null;
  const scored = results.map((item) => {
    const n = normTitle(item.name);
    let score = 0;
    if (n === qNorm) score += 100;
    else if (n.includes(qNorm) || qNorm.includes(n)) score += 60;
    if (item.artist && qNorm.includes(normTitle(item.artist))) score += 20;
    return { item, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored[0].score > 0 ? scored[0].item : results[0];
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
  const host = radioEngine.selectNextHost(settings, time.slotId);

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

  // --- Kind 1: Theme Set ---
  if (effectiveKind === 'theme_set') {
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

  // --- Kind 2: Album Feature ---
  if (effectiveKind === 'album') {
    let albumId = effectiveId;
    if (!albumId && effectiveQuery) {
      const results = await neteaseApi.searchAlbums(effectiveQuery, 6);
      const best = pickBestSearchMatch(results, effectiveQuery);
      if (!best) return { notFound: true, message: `未找到专辑「${effectiveQuery}」` };
      albumId = best.id;
    }
    const albumDetail = await neteaseApi.getAlbum(albumId);
    const playable = [];
    for (const tr of albumDetail.songs || []) {
      if (playable.length >= MAX_ALBUM_TRACKS) break;
      if (memory.isTrackBlocked(tr, blocklist)) continue;
      if (await isPlayableFn(tr)) playable.push(tr);
    }
    if (!playable.length) {
      return { notFound: true, message: `专辑《${albumDetail?.album?.name || effectiveQuery}》暂无完整可播曲目` };
    }

    const chapters = buildAlbumChapters(playable, { blocklist });
    const session = {
      id: nextSessionId('album'),
      kind: 'album',
      title: `《${albumDetail.album.name}》精听`,
      status: 'preparing',
      aborted: false,
      host,
      settings,
      albumDetail,
      storyBeats: [],
      chapters: chapters.map((ch) => ({
        ...ch,
        tracks: tagTracksForFeature(ch.tracks, '', ch.index),
      })),
    };
    session.chapters.forEach((ch) => {
      ch.tracks = tagTracksForFeature(ch.tracks, session.id, ch.index);
    });
    session.facts = buildFactSheet({ kind: 'album', albumDetail, chapters: session.chapters });
    activeSession = session;

    storeIntraChapterSilentBridges(session.chapters, session.id, host);

    const opening = await generateChapterNarration({
      session,
      chapterIndex: 0,
      isOpening: true,
      callModel,
    });
    if (session.aborted || activeSession !== session) {
      return { aborted: true, tracks: [], feature: null };
    }

    session.chapters[0].status = 'ready';
    session.status = 'playing';

    const allTracks = session.chapters.flatMap((ch) => ch.tracks);
    if (audioCache && typeof audioCache.preloadTracks === 'function') {
      audioCache.preloadTracks(allTracks.slice(0, 3), 2);
    }

    if (runBackground) {
      prepareRemainingChaptersInBackground(session, { callModel, planService }).catch(() => {});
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
      text: opening.say,
      say: opening.say,
      parts: opening.parts,
      action: 'play',
      tracks: allTracks,
      ttsUrl: opening.parts[0]?.ttsUrl || '',
      voice: opening.parts[0]?.voice || host.label,
    };

    return {
      feature: buildPublicSnapshot(session),
      tracks: allTracks,
      dj: djMsg,
      host: hosts.toPublicHost(host),
    };
  }

  // --- Kind 3: Artist Feature ---
  let artistObj = effectiveId ? { id: effectiveId, name: effectiveQuery } : null;
  if (!artistObj?.id && effectiveQuery) {
    const found = await neteaseApi.searchArtists(effectiveQuery, 6);
    const best = pickBestSearchMatch(found, effectiveQuery);
    if (!best) return { notFound: true, message: `未找到艺人「${effectiveQuery}」` };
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

  const session = {
    id: nextSessionId('artist'),
    kind: 'artist',
    title: `${artistObj.name} 人物志`,
    status: 'preparing',
    aborted: false,
    host,
    settings,
    artistInfo: { artist: artistObj, desc, albums, topSongs },
    bioRecord,
    storyBeats: [],
    chapters: [],
  };
  session.chapters = chapters.map((ch) => ({
    ...ch,
    tracks: tagTracksForFeature(ch.tracks, session.id, ch.index),
  }));
  session.facts = buildFactSheet({
    kind: 'artist',
    artistInfo: session.artistInfo,
    bioRecord,
    chapters: session.chapters,
  });
  activeSession = session;

  storeIntraChapterSilentBridges(session.chapters, session.id, host);

  const opening = await generateChapterNarration({
    session,
    chapterIndex: 0,
    isOpening: true,
    callModel,
  });
  if (session.aborted || activeSession !== session) {
    return { aborted: true, tracks: [], feature: null };
  }

  session.chapters[0].status = 'ready';
  session.status = 'playing';

  const allTracks = session.chapters.flatMap((ch) => ch.tracks);
  if (audioCache && typeof audioCache.preloadTracks === 'function') {
    audioCache.preloadTracks(allTracks.slice(0, 3), 2);
  }

  if (runBackground) {
    prepareRemainingChaptersInBackground(session, { callModel, planService }).catch(() => {});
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
    text: opening.say,
    say: opening.say,
    parts: opening.parts,
    action: 'play',
    tracks: allTracks,
    ttsUrl: opening.parts[0]?.ttsUrl || '',
    voice: opening.parts[0]?.voice || host.label,
  };

  return {
    feature: buildPublicSnapshot(session),
    tracks: allTracks,
    dj: djMsg,
    host: hosts.toPublicHost(host),
  };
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
