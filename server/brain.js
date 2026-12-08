const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const hosts = require('./hosts');
const state = require('./state');
const { DEFAULT_MOOD_QUADS, normalizeMoodQuads, deriveMoodQuadsFromLibrary } = require('./distill');
const { splitSpeechParts } = require('./tts');

const PERSONA_DOC_PATH = path.join(__dirname, '..', 'prompts', 'dj-persona.md');
const MAX_ARGV_PROMPT_CHARS = 28000;

const PERSONA_PROMPTS = Object.fromEntries(
  Object.values(hosts.HOSTS).map((h) => [h.id, h.personaPrompt])
);

function resolvePersonaId(personaId) {
  return hosts.mapLegacyPersona(personaId) || 'luyunzhou';
}

function isEnglishPersona(personaId) {
  return hosts.getHost(personaId).language === 'en';
}

function resolveActiveHost({ host, settings = {} } = {}) {
  if (host && typeof host === 'object' && host.id) {
    return hosts.HOSTS[host.id] || host;
  }
  if (typeof host === 'string' && host.trim()) {
    return hosts.getHost(host.trim());
  }
  if (settings.pinnedHost) {
    const pinned = hosts.mapLegacyPersona(settings.pinnedHost);
    if (pinned && hosts.HOSTS[pinned]) return hosts.HOSTS[pinned];
  }
  if (settings.persona) {
    const mapped = hosts.mapLegacyPersona(settings.persona);
    if (mapped && hosts.HOSTS[mapped]) return hosts.HOSTS[mapped];
  }
  return hosts.pickHost({ djLanguage: settings.djLanguage || 'zh' });
}

function loadPersonaDoc() {
  try {
    return fs.readFileSync(PERSONA_DOC_PATH, 'utf8').trim();
  } catch {
    return '';
  }
}

function callAgy(prompt, { effort = 'low', timeoutMs = 90000 } = {}) {
  const rawPrompt = String(prompt || '');
  const safePrompt =
    rawPrompt.length > MAX_ARGV_PROMPT_CHARS
      ? `${rawPrompt.slice(0, MAX_ARGV_PROMPT_CHARS)}\n\n[以上参考已按命令行长度上限截断，请直接基于以上信息严格输出合法 JSON]`
      : rawPrompt;

  return new Promise((resolve, reject) => {
    const child = spawn(
      'agy',
      ['--output-format', 'json', '--disable-slash-commands', '--effort', effort, '-p', safePrompt],
      {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );

    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('Antigravity (agy) 响应超时'));
    }, timeoutMs);

    child.stdout.on('data', (d) => (stdout += d.toString('utf8')));
    child.stderr.on('data', (d) => (stderr += d.toString('utf8')));
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`调用 agy CLI 失败: ${err.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        return reject(new Error(`agy CLI 退出码 ${code}: ${stderr.slice(0, 300)}`));
      }
      try {
        const parsed = JSON.parse(stdout);
        resolve(parsed.response || parsed.result || stdout);
      } catch {
        resolve(stdout.trim());
      }
    });
  });
}

function extractJson(text) {
  const raw = String(text || '').trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start !== -1 && end > start) {
    return JSON.parse(candidate.slice(start, end + 1));
  }
  throw new Error('AI 返回内容不是有效 JSON');
}

function cleanSpokenText(text) {
  if (!text) return '';
  return String(text)
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/\[[^\]]*(?:停顿|轻笑|笑声|呼吸|音乐|渐弱|渐强)[^\]]*\]/g, '')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function joinSpeechParts(parts, isEn = false) {
  if (!Array.isArray(parts) || !parts.length) return '';
  if (isEn) return parts.join(' ').replace(/\s{2,}/g, ' ').trim();
  let out = '';
  for (const part of parts) {
    if (!part) continue;
    if (!out) {
      out = part;
    } else if (/[。！？…]$/.test(out) && /^[\u3400-\u9fff]/.test(part)) {
      out += part;
    } else {
      out += ` ${part}`;
    }
  }
  return out.trim();
}

function normalizeParts(rawParts, fallbackSay, segmentType = 'bridge', isEn = false) {
  if (segmentType === 'silence') return [];
  const maxByType = {
    cold_open: 4,
    bridge: 2,
    quick_touch: 2,
    station_id: 2,
  };
  const maxParts = maxByType[segmentType] || 4;

  let cleaned = [];
  if (Array.isArray(rawParts) && rawParts.length) {
    cleaned = rawParts.map((p) => cleanSpokenText(p)).filter(Boolean);
  }
  if (!cleaned.length && fallbackSay) {
    cleaned = splitSpeechParts(cleanSpokenText(fallbackSay), { maxParts });
  } else if (cleaned.length === 1 && segmentType === 'cold_open') {
    cleaned = splitSpeechParts(cleaned[0], { maxParts });
  } else if (cleaned.length > maxParts) {
    cleaned = splitSpeechParts(joinSpeechParts(cleaned, isEn), { maxParts });
  }

  return cleaned;
}

function getTimeContext(now = new Date()) {
  const daysZh = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const daysEn = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const hour = now.getHours();

  let slot = '深夜微醺';
  let slotEn = 'Late Night';
  let slotId = 'night';
  if (hour >= 6 && hour < 10) {
    slot = '清晨唤醒';
    slotEn = 'Morning Wakeup';
    slotId = 'morning';
  } else if (hour >= 10 && hour < 13) {
    slot = '上午专注';
    slotEn = 'Deep Focus';
    slotId = 'focus';
  } else if (hour >= 13 && hour < 18) {
    slot = '午后松弛';
    slotEn = 'Afternoon Drift';
    slotId = 'afternoon';
  } else if (hour >= 18 && hour < 22) {
    slot = '傍晚归途';
    slotEn = 'Evening Unwind';
    slotId = 'evening';
  }

  return {
    dateStr: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
      now.getDate()
    ).padStart(2, '0')}`,
    dayOfWeek: daysZh[now.getDay()],
    dayOfWeekEn: daysEn[now.getDay()],
    timeStr: `${hh}:${mm}`,
    hour,
    slot,
    slotEn,
    slotId,
  };
}

function defaultSegmentTitle(time, isEn, fallbackKind = 'cold_open') {
  if (isEn) {
    if (fallbackKind === 'bridge') return `${time.slotEn} Segue`;
    if (fallbackKind === 'quick_touch') return `${time.dayOfWeekEn} Note`;
    if (fallbackKind === 'station_id') return `Top of the Hour`;
    return `${time.dayOfWeekEn} ${time.slotEn}`;
  }
  if (fallbackKind === 'station_id') return `${time.timeStr} 整点频率`;
  const map = {
    清晨唤醒: '晨光里的第一拍',
    上午专注: '桌面上的安静频段',
    午后松弛: '午后慢拍时光',
    傍晚归途: '落日后的归途频率',
    深夜微醺: '深夜窗前的慢拍',
  };
  return map[time.slot] || `${time.dayOfWeek}夜色频段`;
}

function sampleSongsForPrompt(songs = [], avoidTracks = [], limit = 85) {
  if (!Array.isArray(songs) || !songs.length) return '';
  const avoidKeySet = new Set();
  const avoidIdSet = new Set();

  for (const p of (avoidTracks || []).slice(-45)) {
    if (!p) continue;
    if (p.id !== undefined && p.id !== null) avoidIdSet.add(String(p.id));
    if (p.name) {
      avoidKeySet.add(`${String(p.name).toLowerCase()}::${String(p.artist || '').toLowerCase()}`);
    }
  }

  const byPlaylist = new Map();
  for (const s of songs) {
    if (!s || !s.name) continue;
    if (s.id !== undefined && avoidIdSet.has(String(s.id))) continue;
    const key = `${(s.name || '').toLowerCase()}::${(s.artist || '').toLowerCase()}`;
    if (avoidKeySet.has(key)) continue;
    const pl = (Array.isArray(s.fromPlaylists) && s.fromPlaylists[0]) || s.fromPlaylist || '曲库';
    if (!byPlaylist.has(pl)) byPlaylist.set(pl, []);
    byPlaylist.get(pl).push(s);
  }

  const picked = [];
  const seenIds = new Set();
  const playlists = Array.from(byPlaylist.entries());
  const perPlaylist = Math.max(4, Math.floor(limit / Math.max(1, Math.min(playlists.length, 16))));

  for (const [plName, list] of playlists) {
    const stride = Math.max(1, Math.floor(list.length / perPlaylist));
    let count = 0;
    for (let i = 0; i < list.length && count < perPlaylist && picked.length < limit; i += stride) {
      const s = list[i];
      const uid = s.id || `${s.name}-${s.artist}`;
      if (seenIds.has(uid)) continue;
      seenIds.add(uid);
      picked.push(`${s.name} - ${s.artist}${plName && plName !== '曲库' ? ` [${plName}]` : ''}`);
      count++;
    }
  }

  if (picked.length < limit) {
    const stride = Math.max(1, Math.floor(songs.length / limit));
    for (let i = 0; i < songs.length && picked.length < limit; i += stride) {
      const s = songs[i];
      if (!s || !s.name) continue;
      if (s.id !== undefined && avoidIdSet.has(String(s.id))) continue;
      const uid = s.id || `${s.name}-${s.artist}`;
      if (seenIds.has(uid)) continue;
      seenIds.add(uid);
      picked.push(`${s.name} - ${s.artist}`);
    }
  }

  return picked.join('\n');
}

function describeMoodCoord(x = 0, y = 0, moodQuads = null) {
  const cx = Number.isFinite(Number(x)) ? Math.max(-1, Math.min(1, Number(x))) : 0;
  const cy = Number.isFinite(Number(y)) ? Math.max(-1, Math.min(1, Number(y))) : 0;
  const dist = Math.hypot(cx, cy);
  const intensity = Math.min(100, Math.round(dist * 100));

  if (dist < 0.22) {
    return {
      x: cx,
      y: cy,
      dist,
      intensity,
      quadrant: 'center',
      label: '平衡',
      title: '此刻平衡',
      hint: '顺应当前时段与窗外天气自然选曲',
      playlists: [],
      artists: [],
      promptBlock: '',
    };
  }

  const quads = normalizeMoodQuads(moodQuads);
  let cornerKey = 'bl';
  if (cx <= 0 && cy >= 0) {
    cornerKey = 'tl';
  } else if (cx > 0 && cy >= 0) {
    cornerKey = 'tr';
  } else if (cx > 0 && cy < 0) {
    cornerKey = 'br';
  }

  const corner = quads[cornerKey] || DEFAULT_MOOD_QUADS[cornerKey];
  const promptBlock = `## 当前情绪坐标盘锚点 (XY Mood Pad)
坐标：X=${cx.toFixed(2)}（左=${quads.bl.label}/${quads.tl.label} / 右=${quads.tr.label}/${quads.br.label}），Y=${cy.toFixed(2)}（下=${quads.bl.label}/${quads.br.label} / 上=${quads.tl.label}/${quads.tr.label}）
象限：${corner.title}（强度 ${intensity}%）
选曲方向：${corner.directionText}`;

  return {
    x: cx,
    y: cy,
    dist,
    intensity,
    quadrant: corner.quadrant,
    label: corner.label,
    title: corner.title,
    hint: corner.hint,
    playlists: [...corner.playlists],
    artists: [...corner.artists],
    promptBlock,
  };
}

function playlistMatchesTarget(playlistName, lowerTargets) {
  const lp = String(playlistName || '').trim().toLowerCase();
  if (!lp) return false;
  return lowerTargets.some((t) => {
    if (!t) return false;
    if (lp === t) return true;
    // Avoid false substring matches on ultra-short 1-2 char ASCII playlist names
    if (/^[a-z0-9]{1,2}$/.test(t)) return false;
    return lp.includes(t);
  });
}

function sampleSongsForMood(songs = [], x = 0, y = 0, avoidTracks = [], limit = 85, moodQuads = null) {
  if (!Array.isArray(songs) || !songs.length) {
    return sampleSongsForPrompt(songs, avoidTracks, limit);
  }

  let mood = describeMoodCoord(x, y, moodQuads);
  if (mood.quadrant === 'center') {
    return sampleSongsForPrompt(songs, avoidTracks, limit);
  }

  // If no explicit personalized quad playlists/artists exist yet, derive ephemerally from songs
  if (!mood.playlists.length && !mood.artists.length) {
    const derived = deriveMoodQuadsFromLibrary({ playlists: [], songs });
    mood = describeMoodCoord(x, y, derived);
  }

  if (!mood.playlists.length && !mood.artists.length) {
    return sampleSongsForPrompt(songs, avoidTracks, limit);
  }

  const avoidKeySet = new Set();
  const avoidIdSet = new Set();
  for (const p of (avoidTracks || []).slice(-45)) {
    if (!p) continue;
    if (p.id !== undefined && p.id !== null) avoidIdSet.add(String(p.id));
    if (p.name) {
      avoidKeySet.add(`${String(p.name).toLowerCase()}::${String(p.artist || '').toLowerCase()}`);
    }
  }

  const lowerTargets = mood.playlists.map((p) => String(p || '').trim().toLowerCase()).filter(Boolean);
  const artistTargets = new Set(
    (mood.artists || []).map((a) => String(a || '').trim().toLowerCase()).filter(Boolean)
  );

  const playlistMatched = [];
  const artistMatched = [];
  for (const s of songs) {
    if (!s || !s.name) continue;
    if (s.id !== undefined && avoidIdSet.has(String(s.id))) continue;
    const key = `${(s.name || '').toLowerCase()}::${(s.artist || '').toLowerCase()}`;
    if (avoidKeySet.has(key)) continue;

    const pls = Array.isArray(s.fromPlaylists)
      ? s.fromPlaylists
      : s.fromPlaylist
        ? [s.fromPlaylist]
        : [];
    const matchedPl = lowerTargets.length > 0 && pls.some((pl) => playlistMatchesTarget(pl, lowerTargets));
    if (matchedPl) {
      playlistMatched.push(s);
      continue;
    }

    if (artistTargets.size > 0 && s.artist) {
      const songArtists = String(s.artist)
        .split(/\s*\/\s*/)
        .map((a) => a.trim().toLowerCase())
        .filter(Boolean);
      if (songArtists.some((a) => artistTargets.has(a))) {
        artistMatched.push(s);
      }
    }
  }

  const prioritySongs = [...playlistMatched, ...artistMatched];
  const priorityBudget = Math.min(
    prioritySongs.length,
    limit <= 4 ? limit : Math.round(limit * 0.72)
  );
  const picked = [];
  const seenIds = new Set();

  if (priorityBudget > 0) {
    const stride = Math.max(1, Math.floor(prioritySongs.length / priorityBudget));
    for (let i = 0; i < prioritySongs.length && picked.length < priorityBudget; i += stride) {
      const s = prioritySongs[i];
      const uid = s.id || `${s.name}-${s.artist}`;
      if (seenIds.has(uid)) continue;
      seenIds.add(uid);
      const pl = (Array.isArray(s.fromPlaylists) && s.fromPlaylists[0]) || s.fromPlaylist || '';
      picked.push(`${s.name} - ${s.artist}${pl ? ` [${pl}]` : ''}`);
    }
  }

  const remaining = limit - picked.length;
  if (remaining > 0) {
    const extraAvoid = [
      ...(avoidTracks || []),
      ...prioritySongs.filter((s) => seenIds.has(s.id || `${s.name}-${s.artist}`)),
    ];
    const baseText = sampleSongsForPrompt(songs, extraAvoid, remaining);
    if (baseText) picked.push(baseText);
  }

  return picked.join('\n');
}

function buildWeatherBlock(weather, settings = {}) {
  if (!weather) {
    return settings.city
      ? `## 窗外地点\n听众所在城市：${settings.city}（暂未获取到实时天气数据，不要编造天气）`
      : '';
  }
  const lines = [];
  if (weather.radioBrief) {
    lines.push(weather.radioBrief);
  } else {
    const city = weather.city || settings.city || '本地';
    const sky = weather.skyconLabel || weather.skycon || '';
    const temp = weather.temperature !== undefined && weather.temperature !== null ? `${weather.temperature}°C` : '';
    lines.push(`当前位置：${city}；天气：${sky} ${temp}`.trim());
  }
  if (weather.hourlyRainHint && !(weather.radioBrief || '').includes(weather.hourlyRainHint)) {
    lines.push(`降水/转晴节奏：${weather.hourlyRainHint}`);
  }
  if (weather.sunset && !(weather.radioBrief || '').includes(weather.sunset)) {
    lines.push(`今日日出/日落：${weather.sunrise || '--'} / ${weather.sunset}`);
  }
  return `## 窗外实时天气（请化作自然电台氛围，绝不要像气象播报员那样照念数字）\n${lines.join('\n')}`;
}

function buildSharedContext({
  host,
  weather = null,
  settings = {},
  taste = '',
  routines = '',
  moodRules = '',
  recentPlays = [],
  recentMessages = [],
}) {
  const activeHost = resolveActiveHost({ host, settings });
  const isEn = activeHost.language === 'en';
  const personaDoc = loadPersonaDoc();
  const time = getTimeContext();
  const radioName = settings.radioName || 'ChrisFM';
  const userCallName = (settings.userCallName || '').trim();

  const plays = (recentPlays || []).slice(-20);
  const playsText = plays.length
    ? plays.map((p) => `- ${p.name}${p.artist ? ` - ${p.artist}` : ''}`).join('\n')
    : '（暂无最近播放记录）';

  const messages = (recentMessages || []).slice(-8);
  const dialogText = messages.length
    ? messages
        .map((m) => {
          const speaker =
            m.role === 'user'
              ? userCallName || '听众'
              : `${m.hostName || radioName}${m.segmentType ? `[${m.segmentType}]` : ''}`;
          const content = (m.say || m.text || '').trim();
          return `${speaker}: ${content || '(silence)'}`;
        })
        .join('\n')
    : '（本场刚刚开播，暂无近期对话）';

  const hostSection = [
    `## 本场当班主播`,
    `电台名：${radioName}`,
    `当班主播：${activeHost.name}（${activeHost.label} · 语言：${isEn ? 'English' : '中文'}）`,
    userCallName ? `听众称呼：${userCallName}（偶尔在合适时刻自然提及即可，不必频繁叫名字）` : '',
    activeHost.personaPrompt,
  ]
    .filter(Boolean)
    .join('\n');

  const weatherSection = buildWeatherBlock(weather, settings);

  const blocks = [
    personaDoc,
    hostSection,
    `## 当前现场时间\n${time.dateStr} ${time.dayOfWeek} (${time.dayOfWeekEn}) ${time.timeStr} · 时段：${time.slot} (${time.slotEn})`,
    weatherSection,
    taste
      ? `## 听众音乐品味档案 (taste.md)\n${String(taste).slice(0, 2400)}`
      : '## 听众音乐品味档案\n暂无个人歌单档案，请按高品味独立音乐、爵士、复古华语与氛围器乐来策展。',
    routines ? `## 听众作息节律 (routines.md)\n${String(routines).slice(0, 900)}` : '',
    moodRules ? `## 情绪规则 (mood-rules.md)\n${String(moodRules).slice(0, 900)}` : '',
    `## 最近播放记录（最近 ${plays.length} 首，选曲请避免重复）\n${playsText}`,
    `## 最近 on-air / call-in 对话（最近 ${messages.length} 条，注意控制说话密度）\n${dialogText}`,
  ].filter(Boolean);

  return {
    contextText: blocks.join('\n\n'),
    time,
    activeHost,
    personaId: activeHost.id,
    isEn,
  };
}

function normalizeSegmentType(rawType, fallback = 'bridge') {
  const valid = new Set(['cold_open', 'bridge', 'quick_touch', 'station_id', 'silence']);
  const t = String(rawType || '').trim().toLowerCase();
  return valid.has(t) ? t : fallback;
}

function analyzeRecentPacing(recentMessages = [], pacing = null) {
  const recentDj = (recentMessages || []).filter((m) => m.role === 'dj').slice(-4);
  let inferredSpoken = 0;
  for (let i = recentDj.length - 1; i >= 0; i--) {
    const m = recentDj[i];
    if (m.segmentType === 'silence' || !(m.say || m.text || '').trim()) break;
    inferredSpoken++;
  }

  const consecutiveSilentTracks =
    pacing && Number.isFinite(Number(pacing.consecutiveSilentTracks))
      ? Math.max(0, Number(pacing.consecutiveSilentTracks))
      : 0;
  const consecutiveSpokenTracks =
    pacing && Number.isFinite(Number(pacing.consecutiveSpokenTracks))
      ? Math.max(0, Number(pacing.consecutiveSpokenTracks))
      : inferredSpoken;
  const mustSpeak = Boolean(pacing?.forceSpeak || consecutiveSilentTracks >= 1);

  let hint;
  if (mustSpeak) {
    hint =
      '【节奏强制要求】上一处切歌已经静默留白，这一次必须开口串场！严禁返回 "silence"，请用 1~2 句自然贴耳的 "bridge" 或 1 句轻巧的 "quick_touch" 回扣上一首余味并带出下一首。';
  } else if (consecutiveSpokenTracks >= 2) {
    hint =
      '【节奏提示】刚刚已经连续开口了两处，这次可以选择 "silence"（parts 返回 []、say 返回 ""，让两首歌静静衔接一次），也可以只用 1 句极轻的 "quick_touch"。';
  } else if (consecutiveSpokenTracks === 1) {
    hint =
      '【节奏提示】上一处刚有过开场或串场。这一次优先用 1~2 句精炼贴耳的 "bridge" 或 1 句轻巧的 "quick_touch" 承上启下，保持简短有呼吸感，也可以偶尔选 "silence" 留白。';
  } else {
    hint =
      '【节奏提示】已经安静播放了一段，这次非常适合用 1~2 句贴耳自然的 "bridge"（回扣上一首余味并引出下一首）或 "station_id" 轻声报时。';
  }

  return {
    mustSpeak,
    consecutiveSilentTracks,
    consecutiveSpokenTracks,
    hint,
  };
}

function buildFallbackSpokenBridge({ prevTrack, nextTrack, isEn }) {
  const prevName = prevTrack?.name ? String(prevTrack.name).trim() : '';
  const nextName = nextTrack?.name ? String(nextTrack.name).trim() : '';
  const nextArtist = nextTrack?.artist ? String(nextTrack.artist).trim() : '';

  if (isEn) {
    if (prevName && nextName) {
      return `Letting ${prevName} fade out gently, we slip right into ${nextName}${nextArtist ? ` by ${nextArtist}` : ''}.`;
    }
    if (nextName) {
      return `Keeping the frequency warm, here comes ${nextName}${nextArtist ? ` from ${nextArtist}` : ''}.`;
    }
    return `Keeping the late-night air steady on ChrisFM, rolling right into the next record.`;
  }

  if (prevName && nextName) {
    return `刚才那首《${prevName}》的尾音慢慢散开，紧接着换上${nextArtist ? `${nextArtist} 的` : ''}《${nextName}》，继续留在这一刻里。`;
  }
  if (nextName) {
    return `夜色刚好，接着放一首${nextArtist ? `${nextArtist} 的` : ''}《${nextName}》。`;
  }
  return '频率一直在线，顺着这股余韵，我们接着听下一首。';
}

async function distillTaste({ user, playlists, songs }) {
  const playlistSummary = (playlists || [])
    .slice(0, 15)
    .map((p) => `- ${p.name}（${p.trackCount}首）`)
    .join('\n');

  const artistFreq = new Map();
  for (const s of songs || []) {
    const a = (s.artist || '').split(' / ')[0];
    if (a) artistFreq.set(a, (artistFreq.get(a) || 0) + 1);
  }
  const topArtists = Array.from(artistFreq.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 25)
    .map(([name, count]) => `${name}(${count})`)
    .join('、');

  const songSample = (songs || [])
    .slice(0, 120)
    .map((s) => `${s.name} - ${s.artist}`)
    .join('\n');

  const prompt = `你是一位资深音乐策展人。请根据这位听众的网易云音乐歌单数据，为他蒸馏出一份精炼、有温度的个人音乐品味档案（Markdown 格式，约 400~600 字）。

听众昵称：${user?.nickname || '听众'}
签名：${user?.signature || '无'}
歌单列表：
${playlistSummary}

高频歌手：${topArtists}

曲库抽样（共 ${(songs || []).length} 首中的前 120 首）：
${songSample}

请严格按以下结构输出 Markdown（直接输出正文，不要寒暄）：
# 音乐品味档案
## 核心标签
（列出 6~10 个精准风格/年代/情绪标签，用逗号分隔）
## 听歌画像
（3~4 句精准洞察他的审美底色、偏好的器乐/人声质感、反感什么样的口水歌）
## 分时段推荐策略
- 清晨唤醒：...
- 深度工作：...
- 午后松弛：...
- 深夜独处：...
## 代表曲目锚点
（挑出 5~8 首最能代表他品味坐标的歌名 - 歌手，并各用一句话说明定位）`;

  return await callAgy(prompt, { effort: 'medium' });
}

async function openStation({
  host,
  weather = null,
  taste,
  routines,
  moodRules,
  moodQuads = null,
  songs,
  settings = {},
  recentPlays = [],
  recentMessages = [],
}) {
  const { contextText, time, activeHost, isEn } = buildSharedContext({
    host,
    weather,
    settings,
    taste,
    routines,
    moodRules,
    recentPlays,
    recentMessages,
  });

  const effectiveMoodQuads = moodQuads || state.getMoodQuads();
  const mood = describeMoodCoord(settings?.moodCoord?.x, settings?.moodCoord?.y, effectiveMoodQuads);
  const songSample = mood.promptBlock
    ? sampleSongsForMood(songs, mood.x, mood.y, recentPlays, 95, effectiveMoodQuads)
    : sampleSongsForPrompt(songs, recentPlays, 95);
  const lengthRule = isEn
    ? `Write a soulful cold_open narration as 2-4 natural breath-paced English sentences in "parts" (60-110 words total) following the five-part arc (Anchor -> Heart -> Turn -> Image -> Invitation) organically, weaving in live weather/rain/sunset only if it elevates the moment. Casually sign in as ${activeHost.name}. segmentTitle must be 2-5 evocative English words.`
    : `请用五段式故事弧线（锚点具体年代/器乐/专辑细节 → 质感与故事 → 落回此刻时段、窗外天气与心境 → 一句有画面感的感官意象 → 轻递入歌），拆分为 2~4 个自然呼吸短句输出在 "parts" 数组中（总字数 90~170 字），并在合适处自然自报一声「${activeHost.name}」。严禁 Markdown、列表或播报式气象数字。segmentTitle 必须是 2~5 个有画面感的中文词组。`;

  const prompt = `${contextText}
${mood.promptBlock ? `\n${mood.promptBlock}\n` : ''}
## 听众网易云曲库参考（优先从中选曲，也可混入 1 首同品味惊喜曲）
${songSample || '（尚未同步曲库，请推荐网易云音乐上真实存在、高口碑且贴合此刻氛围的曲目）'}

## 本次任务：正式开播 Cold Open
听众刚刚打开电台收听今天这一刻的「${settings.radioName || 'ChrisFM'}」。
请结合当前时间（${time.dayOfWeek} ${time.timeStr} · ${time.slot}）、窗外天气氛围、听众的品味档案、作息节律与情绪规则，策展一组 **3~4 首**情绪顺畅的开场歌单，并为第 1 首歌写出极具电台灵魂的 Cold Open 开播词。
${lengthRule}

只输出严格合法的 JSON，不要输出任何额外文字或代码围栏：
{
  "segmentTitle": "2-5词的电台时刻标题",
  "segmentType": "cold_open",
  "parts": ["第1句开播词", "第2句故事或氛围", "第3句轻递入歌"],
  "say": "由 parts 组成的完整适合直接语音朗读的开播串场词（无Markdown无Emoji）",
  "reply": "显示在电台聊天卡片中的文字（可与say一致）",
  "tracks": [
    { "name": "歌名", "artist": "歌手", "reason": "一句话选曲理由" }
  ]
}`;

  const raw = await callAgy(prompt, { effort: 'low' });
  const parsed = extractJson(raw);
  const segmentType = normalizeSegmentType(parsed.segmentType, 'cold_open');
  const rawSay = cleanSpokenText(parsed.say || parsed.reply || '');
  const parts = normalizeParts(parsed.parts, rawSay, segmentType, isEn);
  const say = rawSay || joinSpeechParts(parts, isEn);
  const segmentTitle =
    String(parsed.segmentTitle || parsed.title || '').trim() ||
    defaultSegmentTitle(time, isEn, 'cold_open');

  return {
    segmentTitle,
    segmentType,
    parts,
    say,
    reply: String(parsed.reply || say).trim(),
    tracks: Array.isArray(parsed.tracks) ? parsed.tracks.slice(0, 4) : [],
    hostId: activeHost.id,
    hostName: activeHost.name,
  };
}

async function generateDailyPlan({
  host,
  weather = null,
  taste,
  routines,
  moodRules,
  songs,
  settings = {},
  recentPlays = [],
}) {
  const { contextText, time, activeHost, isEn } = buildSharedContext({
    host,
    weather,
    settings,
    taste,
    routines,
    moodRules,
    recentPlays,
    recentMessages: [],
  });
  const sample = sampleSongsForPrompt(songs, recentPlays, 100);
  const greetingRule = isEn
    ? 'greeting must be 45-85 warm, atmospheric English words suitable for direct TTS.'
    : 'greeting 为针对当下时段的开场播报，60~120 字自然中文口语，短句带停顿，无 Markdown、无客服套话。';

  const prompt = `${contextText}

## 听众曲库抽样
${sample || '（尚未同步曲库，可自由推荐网易云上可搜到的高口碑曲目）'}

## 本次任务：生成今日四时段节目单
请为听众策展今天 4 个时段的电台节目单（每个时段 3 首歌，优先从听众曲库中选，再混入 1 首同品味惊喜新歌），并写一段当下时段（${time.slot}）的开场白。
${greetingRule}

只输出严格合法的 JSON，不要输出任何额外解释：
{
  "date": "${time.dateStr}",
  "segmentTitle": "当下时段的电台时刻标题",
  "greeting": "针对当下时段（${time.slot}）的电台开场串场词，适合直接语音朗读",
  "slots": [
    {
      "id": "morning",
      "time": "08:30 - 10:30",
      "title": "清晨唤醒",
      "vibe": "一句氛围描述",
      "tracks": [
        { "name": "歌名", "artist": "歌手", "reason": "简短理由" }
      ]
    },
    {
      "id": "focus",
      "time": "10:30 - 13:00",
      "title": "深度工作",
      "vibe": "一句氛围描述",
      "tracks": []
    },
    {
      "id": "afternoon",
      "time": "14:00 - 18:30",
      "title": "午后松弛",
      "vibe": "一句氛围描述",
      "tracks": []
    },
    {
      "id": "night",
      "time": "21:00 - 01:00",
      "title": "深夜独处",
      "vibe": "一句氛围描述",
      "tracks": []
    }
  ]
}`;

  const raw = await callAgy(prompt, { effort: 'low' });
  const parsed = extractJson(raw);
  if (parsed.greeting) parsed.greeting = cleanSpokenText(parsed.greeting);
  if (!parsed.segmentTitle) parsed.segmentTitle = defaultSegmentTitle(time, isEn, 'cold_open');
  parsed.hostId = activeHost.id;
  parsed.hostName = activeHost.name;
  return parsed;
}

async function chatWithDJ({
  message,
  host,
  weather = null,
  taste,
  routines,
  moodRules,
  moodQuads = null,
  songs,
  settings = {},
  nowPlaying,
  recentMessages = [],
  recentPlays = [],
  mode = 'music',
}) {
  const { contextText, time, activeHost, isEn } = buildSharedContext({
    host,
    weather,
    settings,
    taste,
    routines,
    moodRules,
    recentPlays,
    recentMessages,
  });

  const isSpeechOnly = mode === 'speech-only';
  const effectiveMoodQuads = moodQuads || state.getMoodQuads();
  const mood = describeMoodCoord(settings?.moodCoord?.x, settings?.moodCoord?.y, effectiveMoodQuads);
  const songSample = isSpeechOnly
    ? ''
    : mood.promptBlock
      ? sampleSongsForMood(songs, mood.x, mood.y, recentPlays, 85, effectiveMoodQuads)
      : sampleSongsForPrompt(songs, recentPlays, 85);

  const intentRule = isSpeechOnly
    ? `【本轮模式：speech-only（只说话不换歌）】
- 听众明确不想换歌，只是想听你聊聊当前播放的歌、测试声音或随便聊两句。
- 必须设置 "action": "chat"，"tracks": []，绝不推荐或替换队列。
- segmentType 选择 "quick_touch" 或 "bridge"，parts 放 1~2 句完整自然口语，${
        isEn
          ? 'keep total spoken text concise (20-55 English words), warm and direct.'
          : '总字数控制在 30~90 字自然口语，直接有温度，可分享当前曲目的细节、天气或此刻感受。'
      }`
    : `【本轮模式：music（电台互动点播 / 氛围调频）】
- 如果听众想听歌、要氛围、换歌、找 BGM、情绪表达或点播某类音乐：设置 "action": "play"，给出 3~4 首真实存在、高度契合品味与情绪规则的歌曲（避免刚播过的歌）。如果这是一次全新情绪转向，用 "cold_open"（parts 为 2~4 句，${
        isEn ? '55-100 English words' : '80~150 字，带具体音乐锚点与画面感'
      }）；否则用 "bridge"（parts 为 1~2 句，${isEn ? '25-55 English words' : '40~80 字'}）。
- 如果听众纯粹在聊音乐、问这首歌的故事或聊天气而不要求换歌：设置 "action": "chat"，"tracks": []，segmentType 选 "quick_touch"（1 句）或 "bridge"（1~2 句）。`;

  const prompt = `${contextText}
${!isSpeechOnly && mood.promptBlock ? `\n${mood.promptBlock}\n` : ''}
## 当前播放状态
正在播放：${nowPlaying ? `${nowPlaying.name} - ${nowPlaying.artist}${nowPlaying.album ? `（专辑：${nowPlaying.album}）` : ''}` : '暂无'}

${songSample ? `## 听众网易云曲库参考\n${songSample}\n` : ''}## 听众刚刚发来一条 Call-in
${message}

${intentRule}
- parts 是按呼吸节奏拆分好的口播句子数组，say 是完整口播词：自然短句、适当逗号与「……」停顿，绝不含 Markdown、编号列表、Emoji 或 AI 客服套话。
- segmentTitle 必须是 2~5 个有画面感的时刻标题（与主播语言一致）。

只输出严格合法的 JSON，不要输出任何额外文字：
{
  "segmentTitle": "2-5词的电台时刻标题",
  "segmentType": "${isSpeechOnly ? 'quick_touch' : 'cold_open'}",
  "parts": ["第一句口播", "第二句口播"],
  "say": "电台语音串场词",
  "reply": "聊天框显示的文字",
  "action": "${isSpeechOnly ? 'chat' : 'play'}",
  "tracks": ${isSpeechOnly ? '[]' : '[{ "name": "歌名", "artist": "歌手", "reason": "一句话推荐理由" }]'}
}`;

  const raw = await callAgy(prompt, { effort: 'low' });
  const parsed = extractJson(raw);
  const action = isSpeechOnly ? 'chat' : parsed.action === 'play' ? 'play' : 'chat';
  const tracks = isSpeechOnly ? [] : Array.isArray(parsed.tracks) ? parsed.tracks : [];
  const defaultType = isSpeechOnly ? 'quick_touch' : action === 'play' ? 'cold_open' : 'quick_touch';
  const segmentType = normalizeSegmentType(parsed.segmentType, defaultType);
  const rawSay = cleanSpokenText(parsed.say || parsed.reply || '');
  const parts = normalizeParts(parsed.parts, rawSay, segmentType, isEn);
  const say = rawSay || joinSpeechParts(parts, isEn);
  const segmentTitle =
    String(parsed.segmentTitle || parsed.title || '').trim() ||
    defaultSegmentTitle(time, isEn, segmentType);

  return {
    segmentTitle,
    segmentType,
    parts,
    say,
    reply: String(parsed.reply || say).trim(),
    action,
    tracks,
    hostId: activeHost.id,
    hostName: activeHost.name,
  };
}

async function generateBridge({
  prevTrack,
  nextTrack,
  host,
  weather = null,
  taste,
  routines,
  moodRules,
  settings = {},
  recentMessages = [],
  pacing = null,
  callModel = callAgy,
}) {
  const { contextText, time, activeHost, isEn } = buildSharedContext({
    host,
    weather,
    settings,
    taste,
    routines,
    moodRules,
    recentPlays: prevTrack ? [prevTrack] : [],
    recentMessages,
  });

  const pacingInfo = analyzeRecentPacing(recentMessages, pacing);
  const allowedTypes = pacingInfo.mustSpeak
    ? '"bridge" | "quick_touch" | "station_id"'
    : '"bridge" | "quick_touch" | "station_id" | "silence"';
  const lengthRule = isEn
    ? `- Designed to play smoothly over the final 15 seconds (outro) of the current track into the next song.\n- bridge: 1-2 tight English sentences (20-45 words total). quick_touch / station_id: 1 crisp sentence (10-22 words).${
        pacingInfo.mustSpeak ? '' : ' silence: parts must be [] and say must be "".'
      }`
    : `- 这段串场会在上一首歌最后 15 秒尾奏淡出时自然叠入并带出下一首歌。\n- bridge：1~2 句精炼中文（总计 28~65 字）；quick_touch / station_id：1 句轻巧口播（15~36 字）${
        pacingInfo.mustSpeak ? '；本轮必须开口，禁止 silence。' : '；silence：parts 必须为 []，say 必须为 ""。'
      }`;

  const prompt = `${contextText}

## 15 秒尾奏无缝衔接节点 (Outro Bridge)
即将淡出的上一首歌：${prevTrack ? `${prevTrack.name} - ${prevTrack.artist}` : '上一首曲目'}
紧接着切入的下一首歌：${nextTrack ? `${nextTrack.name} - ${nextTrack.artist}` : '下一首曲目'}

${pacingInfo.hint}
请决定这一处 15 秒尾奏缝隙是否开口（segmentType 只能是 ${allowedTypes}）：
${lengthRule}
- 绝不使用 Markdown、编号、Emoji 或 AI 套话。${
    pacingInfo.mustSpeak
      ? ''
      : '\n- 若选择 "silence"，segmentTitle 返回 ""，parts 返回 []，say 返回 ""。'
  }

只输出严格合法的 JSON，不要输出任何额外文字：
{
  "segmentType": "bridge",
  "segmentTitle": "2-5词的时刻标题或空字符串",
  "parts": ["回扣上一首余味或此刻氛围", "轻声引出下一首"],
  "say": "完整串场词，或 silence 时为空字符串"
}`;

  const raw = await callModel(prompt, { effort: 'low' });
  const parsed = extractJson(raw);
  let rawType = normalizeSegmentType(parsed.segmentType, 'bridge');
  let rawSay = rawType === 'silence' ? '' : cleanSpokenText(parsed.say || '');
  let parts = normalizeParts(parsed.parts, rawSay, rawType, isEn);
  let say = rawType === 'silence' ? '' : rawSay || joinSpeechParts(parts, isEn);

  if (pacingInfo.mustSpeak && (rawType === 'silence' || !parts.length || !say)) {
    rawType = 'quick_touch';
    say = buildFallbackSpokenBridge({ prevTrack, nextTrack, isEn });
    parts = normalizeParts([], say, rawType, isEn);
  }

  if (rawType === 'silence' || !parts.length || !say) {
    return {
      segmentType: 'silence',
      segmentTitle: '',
      parts: [],
      say: '',
      hostId: activeHost.id,
      hostName: activeHost.name,
    };
  }

  const segmentTitle =
    String(parsed.segmentTitle || parsed.title || '').trim() ||
    defaultSegmentTitle(time, isEn, rawType);

  return {
    segmentType: rawType,
    segmentTitle,
    parts,
    say,
    hostId: activeHost.id,
    hostName: activeHost.name,
  };
}

async function generateTransition({
  prevTrack,
  nextTrack,
  host,
  weather = null,
  taste,
  routines,
  moodRules,
  moodQuads = null,
  songs,
  settings = {},
  recentPlays = [],
  recentMessages = [],
  needMoreTracks = false,
  pacing = null,
  callModel = callAgy,
}) {
  const { contextText, time, activeHost, isEn } = buildSharedContext({
    host,
    weather,
    settings,
    taste,
    routines,
    moodRules,
    recentPlays,
    recentMessages,
  });

  const pacingInfo = analyzeRecentPacing(recentMessages, pacing);
  const allowedTypes = pacingInfo.mustSpeak
    ? '"bridge" | "quick_touch" | "station_id"'
    : '"bridge" | "quick_touch" | "station_id" | "silence"';
  const effectiveMoodQuads = moodQuads || state.getMoodQuads();
  const mood = describeMoodCoord(settings?.moodCoord?.x, settings?.moodCoord?.y, effectiveMoodQuads);
  const songSample = needMoreTracks
    ? mood.promptBlock
      ? sampleSongsForMood(songs, mood.x, mood.y, recentPlays, 75, effectiveMoodQuads)
      : sampleSongsForPrompt(songs, recentPlays, 75)
    : '';
  const lengthRule = isEn
    ? `- bridge: 1-2 English sentences (25-55 words). quick_touch / station_id: 1 sentence (10-25 words).${
        pacingInfo.mustSpeak ? '' : ' silence: parts must be [] and say must be "".'
      }`
    : `- bridge：1~2 句自然中文（35~75 字）；quick_touch / station_id：1 句（15~40 字）${
        pacingInfo.mustSpeak ? '；本轮必须开口，禁止 silence。' : '；silence：parts 为 []，say 为 ""。'
      }`;

  const prompt = `${contextText}
${mood.promptBlock ? `\n${mood.promptBlock}\n` : ''}
## 当前切歌节点
刚才播完的歌：${prevTrack ? `${prevTrack.name} - ${prevTrack.artist}` : '上一首曲目'}
${
  nextTrack
    ? `即将切入的下一首歌：${nextTrack.name} - ${nextTrack.artist}`
    : '当前队列已播完，需要你顺着刚才的氛围与听众品味，自动续播 3 首新歌，并把第 1 首作为下一首自然接上。'
}
${songSample ? `\n## 听众曲库参考（用于续播选曲）\n${songSample}` : ''}

${pacingInfo.hint}
请决定这一处曲间缝隙的播报形式（segmentType 只能是 ${allowedTypes}）：
${lengthRule}
- 绝不使用 Markdown、编号、Emoji 或 AI 套话。${
    pacingInfo.mustSpeak
      ? ''
      : '\n- 如果选择 "silence"，segmentTitle 返回 ""，parts 返回 []，say 返回 ""（若需要续播仍照常在 nextTracks 返回 3 首歌）。'
  }

只输出严格合法的 JSON，不要输出任何额外文字：
{
  "segmentType": "bridge",
  "segmentTitle": "2-5词的时刻标题或空字符串",
  "parts": ["过渡句1", "过渡句2"],
  "say": "两首歌之间的电台过渡串场词，或 silence 时为空字符串",
  "nextTracks": ${
    needMoreTracks
      ? '[{ "name": "歌名", "artist": "歌手", "reason": "简短理由" }]'
      : '[]'
  }
}`;

  const raw = await callModel(prompt, { effort: 'low' });
  const parsed = extractJson(raw);
  const nextTracks = needMoreTracks && Array.isArray(parsed.nextTracks) ? parsed.nextTracks : [];
  let rawType = normalizeSegmentType(parsed.segmentType, 'bridge');
  let rawSay = rawType === 'silence' ? '' : cleanSpokenText(parsed.say || '');
  let parts = normalizeParts(parsed.parts, rawSay, rawType, isEn);
  let say = rawType === 'silence' ? '' : rawSay || joinSpeechParts(parts, isEn);

  if (pacingInfo.mustSpeak && (rawType === 'silence' || !parts.length || !say)) {
    rawType = 'quick_touch';
    say = buildFallbackSpokenBridge({
      prevTrack,
      nextTrack: nextTrack || nextTracks[0] || null,
      isEn,
    });
    parts = normalizeParts([], say, rawType, isEn);
  }

  if (rawType === 'silence' || !parts.length || !say) {
    return {
      segmentType: 'silence',
      segmentTitle: '',
      parts: [],
      say: '',
      nextTracks,
      hostId: activeHost.id,
      hostName: activeHost.name,
    };
  }

  const segmentTitle =
    String(parsed.segmentTitle || parsed.title || '').trim() ||
    defaultSegmentTitle(time, isEn, rawType);

  return {
    segmentType: rawType,
    segmentTitle,
    parts,
    say,
    nextTracks,
    hostId: activeHost.id,
    hostName: activeHost.name,
  };
}

async function retuneByMood({
  x = 0,
  y = 0,
  host,
  weather = null,
  taste,
  routines,
  moodRules,
  moodQuads = null,
  songs = [],
  settings = {},
  recentPlays = [],
  recentMessages = [],
  nowPlaying = null,
  callModel = callAgy,
}) {
  const { contextText, time, activeHost, isEn } = buildSharedContext({
    host,
    weather,
    settings,
    taste,
    routines,
    moodRules,
    recentPlays,
    recentMessages,
  });

  const effectiveMoodQuads = moodQuads || state.getMoodQuads();
  const mood = describeMoodCoord(x, y, effectiveMoodQuads);
  const songSample = sampleSongsForMood(songs, mood.x, mood.y, recentPlays, 95, effectiveMoodQuads);
  const lengthRule = isEn
    ? `Write 1-2 effortless English sentences (20-45 words) smoothly pivoting the frequency toward "${mood.title}" (${mood.hint}) and introducing the first track. Sign naturally as ${activeHost.name} only if it flows.`
    : `请用 1~2 句贴耳克制的自然中文口语（30~65 字），像顺手拧了一下电台旋钮那样把氛围带向「${mood.title}」（${mood.hint}），并轻声引出第 1 首歌。严禁报坐标数字、严禁 AI 客服腔或 Markdown。`;

  const prompt = `${contextText}

${mood.promptBlock || `## 情绪坐标盘回到平衡点\n请按当下时段（${time.slot}）与窗外天气自然回到均衡状态选曲。`}

## 当前播放状态
正在播放：${nowPlaying ? `${nowPlaying.name} - ${nowPlaying.artist}` : '待机中'}

## 听众网易云曲库参考（已按情绪象限优先抽取匹配歌单）
${songSample || '（请按听众品味自由挑选网易云高口碑曲目）'}

## 本次任务：情绪坐标盘实时调频
听众刚刚在电台面板的二维点阵「情绪坐标盘」上把指针拨到了「${mood.title}」（${mood.hint}）。
请立刻策展 **3~4 首**最精准贴合这一坐标方向的真实曲目（避免重复近期刚播过的歌），并写出简短自然的调频串场词。
${lengthRule}

只输出严格合法的 JSON，不要输出任何额外文字：
{
  "segmentTitle": "2-5词的电台时刻标题",
  "segmentType": "bridge",
  "parts": ["顺手把氛围拧向这一象限的过渡句", "轻声引出第一首歌"],
  "say": "完整串场词",
  "tracks": [
    { "name": "歌名", "artist": "歌手", "reason": "一句话选曲理由" }
  ]
}`;

  const raw = await callModel(prompt, { effort: 'low' });
  const parsed = extractJson(raw);
  const segmentType = normalizeSegmentType(parsed.segmentType, 'bridge');
  const effectiveType = segmentType === 'silence' ? 'quick_touch' : segmentType;
  const rawSay = cleanSpokenText(parsed.say || parsed.reply || '');
  const parts = normalizeParts(parsed.parts, rawSay, effectiveType, isEn);
  const say = rawSay || joinSpeechParts(parts, isEn) || buildFallbackSpokenBridge({ prevTrack: nowPlaying, nextTrack: parsed.tracks?.[0], isEn });
  const segmentTitle =
    String(parsed.segmentTitle || parsed.title || '').trim() ||
    (isEn ? `${mood.quadrant.toUpperCase()} Shift` : mood.title);

  return {
    segmentTitle,
    segmentType: effectiveType,
    parts: parts.length ? parts : [say],
    say,
    tracks: Array.isArray(parsed.tracks) ? parsed.tracks.slice(0, 4) : [],
    mood,
    hostId: activeHost.id,
    hostName: activeHost.name,
  };
}

async function generateRefill({
  currentQueue = [],
  recentPlays = [],
  host,
  weather = null,
  taste,
  routines,
  moodRules,
  moodQuads = null,
  settings = {},
  songs = [],
}) {
  const { contextText, time, activeHost } = buildSharedContext({
    host,
    weather,
    settings,
    taste,
    routines,
    moodRules,
    recentPlays,
    recentMessages: [],
  });

  const avoidAll = [...(recentPlays || []), ...(currentQueue || [])];
  const effectiveMoodQuads = moodQuads || state.getMoodQuads();
  const mood = describeMoodCoord(settings?.moodCoord?.x, settings?.moodCoord?.y, effectiveMoodQuads);
  const songSample = mood.promptBlock
    ? sampleSongsForMood(songs, mood.x, mood.y, avoidAll, 95, effectiveMoodQuads)
    : sampleSongsForPrompt(songs, avoidAll, 95);
  const queueSummary = (currentQueue || [])
    .slice(-6)
    .map((t) => `- ${t.name}${t.artist ? ` - ${t.artist}` : ''}`)
    .join('\n');

  const prompt = `${contextText}
${mood.promptBlock ? `\n${mood.promptBlock}\n` : ''}
## 当前正在播放的队列尾段（严禁重复以下任何曲目）
${queueSummary || '（队列即将见底）'}

## 候选曲库抽样（已过滤掉近期已播与当前队列）
${songSample || '（尚未同步曲库，请推荐网易云上真实存在且贴合此刻氛围的高口碑曲目）'}

## 本次任务：无感队列续播 (Endless Queue Refill)
当前电台队列余量不足。请顺着此刻时间（${time.dayOfWeek} ${time.timeStr} · ${time.slot}）、窗外天气与队列尾段的情绪弧线，挑选 **3~4 首**绝不重复的新曲目接续播放，并附一句简短内部氛围备注（vibeNote）。

只输出严格合法的 JSON，不要输出任何额外文字：
{
  "vibeNote": "一句话说明这批续播曲目的氛围走向",
  "tracks": [
    { "name": "歌名", "artist": "歌手", "reason": "一句话选曲理由" }
  ]
}`;

  const raw = await callAgy(prompt, { effort: 'low' });
  const parsed = extractJson(raw);
  const tracks = Array.isArray(parsed.tracks) ? parsed.tracks.slice(0, 4) : [];
  return {
    tracks,
    vibeNote: cleanSpokenText(parsed.vibeNote || ''),
    hostId: activeHost.id,
    hostName: activeHost.name,
  };
}

async function generateHourlyCheck({
  nowPlaying = null,
  host,
  weather = null,
  taste,
  routines,
  moodRules,
  settings = {},
  songs = [],
  recentPlays = [],
}) {
  const { contextText, time, activeHost, isEn } = buildSharedContext({
    host,
    weather,
    settings,
    taste,
    routines,
    moodRules,
    recentPlays,
    recentMessages: [],
  });

  const songSample = sampleSongsForPrompt(songs, recentPlays, 75);
  const lengthRule = isEn
    ? '- station_id / bridge: 1-2 warm English sentences (15-45 words) noting the turn of the hour and any weather/light shift naturally. silence: parts [], say "".'
    : '- station_id / bridge：1~2 句自然中文（20~65 字），轻声报时并自然带过天色、日落或雨势变化；silence：parts 返回 []，say 返回 ""。';

  const prompt = `${contextText}

## 整点氛围巡检 (Hourly Check · ${time.timeStr})
当前正在播放：${nowPlaying ? `${nowPlaying.name} - ${nowPlaying.artist}` : '空闲 / 刚播完'}

## 听众曲库参考（若需要切换下一小时氛围，可从中挑选 3~4 首）
${songSample || '（可按听众品味自由策展）'}

## 本次任务：整点报时与时段氛围判断
刚刚进入新的整点（${time.timeStr} · ${time.slot}）。
1. 判断此刻是否需要切换节目氛围（例如从专注转午后、从傍晚入夜、或窗外突然起雨/雨停/日落）：设置 "shouldShift": true 或 false。
2. 决定是否开口（segmentType 只能是 "station_id" | "bridge" | "silence"）：
${lengthRule}
3. 若 "shouldShift" 为 true，在 "tracks" 返回 3~4 首适合新时段氛围的曲目；若为 false，"tracks" 返回 []。

只输出严格合法的 JSON，不要输出任何额外文字：
{
  "shouldShift": false,
  "segmentType": "station_id",
  "segmentTitle": "2-5词的整点时刻标题或空字符串",
  "parts": ["轻声报时与窗外天色", "可选第二句"],
  "say": "完整整点口播词，或 silence 时为空字符串",
  "tracks": []
}`;

  const raw = await callAgy(prompt, { effort: 'low' });
  const parsed = extractJson(raw);
  const shouldShift = Boolean(parsed.shouldShift);
  const allowedHourly = new Set(['station_id', 'bridge', 'silence']);
  const candidateType = normalizeSegmentType(parsed.segmentType, 'station_id');
  const segmentType = allowedHourly.has(candidateType) ? candidateType : 'station_id';
  const rawSay = segmentType === 'silence' ? '' : cleanSpokenText(parsed.say || '');
  const parts = normalizeParts(parsed.parts, rawSay, segmentType, isEn);
  const say = segmentType === 'silence' ? '' : rawSay || joinSpeechParts(parts, isEn);
  const tracks = shouldShift && Array.isArray(parsed.tracks) ? parsed.tracks.slice(0, 4) : [];

  if (segmentType === 'silence' || !parts.length || !say) {
    return {
      shouldShift,
      segmentType: 'silence',
      segmentTitle: '',
      parts: [],
      say: '',
      tracks,
      hostId: activeHost.id,
      hostName: activeHost.name,
    };
  }

  const segmentTitle =
    String(parsed.segmentTitle || parsed.title || '').trim() ||
    defaultSegmentTitle(time, isEn, segmentType);

  return {
    shouldShift,
    segmentType,
    segmentTitle,
    parts,
    say,
    tracks,
    hostId: activeHost.id,
    hostName: activeHost.name,
  };
}

module.exports = {
  callAgy,
  PERSONA_PROMPTS,
  PERSONA_DOC_PATH,
  loadPersonaDoc,
  resolvePersonaId,
  resolveActiveHost,
  isEnglishPersona,
  cleanSpokenText,
  normalizeParts,
  analyzeRecentPacing,
  DEFAULT_MOOD_QUADS,
  normalizeMoodQuads,
  describeMoodCoord,
  sampleSongsForMood,
  getTimeContext,
  distillTaste,
  generateDailyPlan,
  openStation,
  chatWithDJ,
  generateTransition,
  generateBridge,
  retuneByMood,
  generateRefill,
  generateHourlyCheck,
};
