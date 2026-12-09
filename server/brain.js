const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const hosts = require('./hosts');
const state = require('./state');
const schedule = require('./schedule');
const candidates = require('./candidates');
const rotation = require('./rotation');
const memory = require('./memory');
const actionsMod = require('./actions');
const { DEFAULT_MOOD_QUADS, normalizeMoodQuads } = require('./distill');
const { splitSpeechParts } = require('./tts');

function getRadioEngineSafe() {
  try {
    return require('./radio-engine');
  } catch {
    return null;
  }
}

function getStationsSafe() {
  try {
    return require('./stations');
  } catch {
    return null;
  }
}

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
  const def = schedule.slotAt(now);

  return {
    dateStr: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
      now.getDate()
    ).padStart(2, '0')}`,
    dayOfWeek: daysZh[now.getDay()],
    dayOfWeekEn: daysEn[now.getDay()],
    timeStr: `${hh}:${mm}`,
    hour,
    slot: def.title,
    slotEn: def.titleEn,
    slotId: def.id,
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
    傍晚夜驾: '落日后的夜驾频率',
    深夜微醺: '深夜窗前的慢拍',
  };
  return map[time.slot] || `${time.dayOfWeek}夜色频段`;
}

function stripAnchorSection(taste) {
  if (!taste) return '';
  return String(taste)
    .replace(/\r?\n##\s*代表曲目锚点[\s\S]*?(?=\r?\n##\s|$)/g, '')
    .replace(/^##\s*代表曲目锚点[\s\S]*?(?=\r?\n##\s|$)/g, '')
    .trim();
}

function normalizeSegueStyle(rawStyle, fallback = 'cross') {
  const s = String(rawStyle || '').trim().toLowerCase();
  if (s === 'tail' || s === 'cross' || s === 'intro') return s;
  return fallback;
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

// Legacy fixed-stride samplers deleted (replaced by server/candidates.js).

function buildWeatherBlock(weather, settings = {}, { suppressWeather = false } = {}) {
  if (suppressWeather) {
    return '## 窗外天气冷却提示\n本时段已播报过天气，本轮禁止再提天气（请勿提及降雨、阴晴、温度、风或窗外天气，把焦点留给音乐质感与当下陪伴）。';
  }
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

function buildShortTermHandoverBlock({ shortTermContext = null, draftContext = null } = {}) {
  const lines = [];

  const topicSet = new Set();
  const topics = [];
  for (const list of [shortTermContext?.recentTopics, draftContext?.recentTopics]) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      const clean = String(raw || '').trim();
      if (clean && !topicSet.has(clean)) {
        topicSet.add(clean);
        topics.push(clean);
      }
    }
  }
  if (topics.length) {
    lines.push(`近期已聊过主题（严禁重复相同角度）：${topics.slice(-6).join('；')}`);
  }

  const drafts = Array.isArray(draftContext?.earlierDrafts) ? draftContext.earlierDrafts : [];
  if (drafts.length) {
    const draftStr = drafts
      .slice(-3)
      .map((d, idx) => {
        const title = d.segmentTitle ? `「${d.segmentTitle}」` : `第${idx + 1}段`;
        const snip = d.snippet ? `：${d.snippet}` : '';
        return `${title}${snip}`;
      })
      .join(' | ');
    lines.push(`本批次前序预备串场草稿（请换全新切入点，避免口癖与主题雷同）：${draftStr}`);
  }

  const skips = Array.isArray(shortTermContext?.recentSkips) ? shortTermContext.recentSkips : [];
  if (skips.length) {
    const skipStr = skips
      .slice(-5)
      .map((s) => `《${s.name || '未知曲目'}》${s.artist ? `-${s.artist}` : ''}${Number.isFinite(Number(s.elapsedSec)) ? `(${s.elapsedSec}s跳过)` : ''}`)
      .join('、');
    lines.push(`近期听众提前跳过记录（自然避开类似刺激或重复方向，不要刻意点破）：${skipStr}`);
  }

  if (!lines.length) return '';
  return `## 跨主播短期交接备忘\n${lines.join('\n')}`;
}

function buildStationPromptBlock(station, { time = null, weather = null, suppressWeather = false } = {}) {
  if (!station || typeof station !== 'object') return '';
  const stationsMod = getStationsSafe();
  if (stationsMod && typeof stationsMod.describeStationForPrompt === 'function') {
    const desc = stationsMod.describeStationForPrompt(station, {
      timeContext: time,
      weather: suppressWeather ? null : weather,
    });
    if (desc) return `## 当前调频频点\n${desc}`;
  }
  const label = [station.freq, station.name].filter(Boolean).join(' ');
  return label ? `## 当前调频频点\n${label}${station.sourceDesc ? `：${station.sourceDesc}` : ''}` : '';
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
  stripAnchors = false,
  dayTone = '',
  station = null,
  memoryText = undefined,
  shortTermContext = null,
  suppressWeather = undefined,
  draftContext = null,
}) {
  const activeHost = resolveActiveHost({ host, settings });
  const isEn = activeHost.language === 'en';
  const personaDoc = loadPersonaDoc();
  const time = getTimeContext();
  const radioName = settings.radioName || 'ChrisFM';
  const userCallName = (settings.userCallName || '').trim();

  const engine = getRadioEngineSafe();
  const resolvedShortTerm =
    shortTermContext !== null && shortTermContext !== undefined
      ? shortTermContext
      : engine && typeof engine.getShortTermContext === 'function'
        ? engine.getShortTermContext(weather, settings)
        : null;

  const weatherSuppressed =
    suppressWeather !== undefined
      ? Boolean(suppressWeather)
      : Boolean(draftContext?.suppressWeather || resolvedShortTerm?.suppressWeather);

  const quietActive =
    settings?.talkFrequency === 'silent' ||
    Boolean(resolvedShortTerm?.quietActive) ||
    Boolean(engine && typeof engine.isQuietActive === 'function' && engine.isQuietActive(settings));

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

  const weatherSection = buildWeatherBlock(weather, settings, { suppressWeather: weatherSuppressed });
  const effectiveTaste = stripAnchors ? stripAnchorSection(taste) : taste;

  // Read today's dayTone from plan.json if caller did not pass explicitly
  let resolvedDayTone = String(dayTone || '').trim();
  if (!resolvedDayTone) {
    try {
      const savedPlan = state.getPlan();
      if (savedPlan && savedPlan.date === time.dateStr && savedPlan.dayTone) {
        resolvedDayTone = String(savedPlan.dayTone).trim();
      }
    } catch {
      // ignore
    }
  }

  let memorySection = '';
  if (memoryText !== undefined) {
    memorySection = String(memoryText || '').slice(0, memory.DEFAULT_PROMPT_MAX_CHARS).trim();
  } else {
    try {
      memorySection = memory.formatMemoryForPrompt(state, memory.DEFAULT_PROMPT_MAX_CHARS);
    } catch {
      memorySection = '';
    }
  }

  const stationSection = station
    ? buildStationPromptBlock(station, { time, weather, suppressWeather: weatherSuppressed })
    : '';
  const handoverSection = buildShortTermHandoverBlock({
    shortTermContext: resolvedShortTerm,
    draftContext,
  });

  const blocks = [
    personaDoc,
    hostSection,
    `## 当前现场时间\n${time.dateStr} ${time.dayOfWeek} (${time.dayOfWeekEn}) ${time.timeStr} · 时段：${time.slot} (${time.slotEn})`,
    stationSection,
    resolvedDayTone ? `## 今日基调\n听众为今天设定的整体收听基调：${resolvedDayTone}（全天选曲与说话质感请自然贴合这个方向）` : '',
    weatherSection,
    memorySection,
    handoverSection,
    effectiveTaste
      ? `## 听众音乐品味档案 (taste.md)\n${String(effectiveTaste).slice(0, 2400)}`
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
    weatherSuppressed,
    quietActive,
  };
}

function normalizeSegmentType(rawType, fallback = 'bridge') {
  const valid = new Set(['cold_open', 'bridge', 'quick_touch', 'station_id', 'silence']);
  const t = String(rawType || '').trim().toLowerCase();
  return valid.has(t) ? t : fallback;
}

function analyzeRecentPacing(recentMessages = [], pacing = null, settings = {}) {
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

  const engine = getRadioEngineSafe();
  const talkFrequency = String(settings?.talkFrequency || '').trim().toLowerCase();
  const quietMode =
    Boolean(pacing?.quietActive) ||
    talkFrequency === 'silent' ||
    Boolean(engine && typeof engine.isQuietActive === 'function' && engine.isQuietActive(settings));

  if (quietMode) {
    return {
      mustSpeak: false,
      quietMode: true,
      consecutiveSilentTracks,
      consecutiveSpokenTracks,
      hint: '【安静陪伴模式】听众当前处于静音/安静模式，本轮严禁开口，必须返回 "silence"（parts 返回 []，say 返回 ""）。',
    };
  }

  const lessTalk = talkFrequency === 'less';
  const mustSpeak = lessTalk
    ? Boolean(pacing?.forceSpeak || consecutiveSilentTracks >= 3)
    : Boolean(pacing?.forceSpeak || consecutiveSilentTracks >= 1);

  let hint;
  if (mustSpeak) {
    hint =
      '【节奏强制要求】上一处切歌已经静默留白，这一次必须开口串场！严禁返回 "silence"，请用 1~2 句自然贴耳的 "bridge" 或 1 句轻巧的 "quick_touch" 回扣上一首余味并带出下一首。';
  } else if (lessTalk) {
    hint =
      '【少说话模式】听众当前偏好克制陪伴：优先选择 "silence" 让两首歌静静衔接，若确实有值得点一句的细节仅用 1 句极简 "quick_touch"。';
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
    quietMode: false,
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

const CANDIDATE_SELECTION_RULE =
  '选曲纪律：品味档案只用来把握风格质感；优先从本轮洗牌候选里挑平时少露面的曲目（标有「未播」的优先考虑）；返回的每首 tracks 必须带上对应的候选编号 "ref"（如 "L07" 或 "N03"）。';

function buildFallbackCandidateText({
  songs,
  station = null,
  activeStationId = 'now',
  recentPlays,
  discoveryMode = 'balanced',
  discoveryPool = [],
  limits = {},
}) {
  if (!Array.isArray(songs) || !songs.length) return '';
  const ctx = rotation.buildRotationContext({
    plays: recentPlays || [],
    stats: state.getPlayStats(),
    librarySize: songs.length,
  });
  return candidates.buildCandidateSet({
    songs,
    activeStationId: station?.id || activeStationId || 'now',
    station,
    rotationCtx: ctx,
    discoveryPool,
    discoveryMode,
    blocklist: memory.getBlocklist(state),
    limits,
  }).text;
}

async function openStation({
  host,
  weather = null,
  station = null,
  taste,
  routines,
  moodRules,
  moodQuads = null,
  songs,
  settings = {},
  recentPlays = [],
  recentMessages = [],
  candidateText = '',
  discoveryPool = [],
  shortTermContext = null,
  suppressWeather = undefined,
  memoryText = undefined,
  callModel = callAgy,
}) {
  const { contextText, time, activeHost, isEn } = buildSharedContext({
    host,
    weather,
    station,
    settings,
    taste,
    routines,
    moodRules,
    recentPlays,
    recentMessages,
    stripAnchors: true,
    shortTermContext,
    suppressWeather,
    memoryText,
  });

  const effectiveMoodQuads = moodQuads || state.getMoodQuads();
  const mood = station ? { promptBlock: '' } : describeMoodCoord(settings?.moodCoord?.x, settings?.moodCoord?.y, effectiveMoodQuads);
  const songSample =
    candidateText ||
    buildFallbackCandidateText({
      songs,
      station,
      activeStationId: settings.activeStationId || 'now',
      recentPlays,
      discoveryMode: settings.discoveryMode || 'balanced',
      discoveryPool,
    });
  const lengthRule = isEn
    ? `Write a soulful cold_open narration as 2-4 natural breath-paced English sentences in "parts" (60-110 words total) following the five-part arc (Anchor -> Heart -> Turn -> Image -> Invitation) organically, weaving in live weather/rain/sunset only if it elevates the moment. Casually sign in as ${activeHost.name}. segmentTitle must be 2-5 evocative English words.`
    : `请用五段式故事弧线（锚点具体年代/器乐/专辑细节 → 质感与故事 → 落回此刻时段、窗外天气与心境 → 一句有画面感的感官意象 → 轻递入歌），拆分为 2~4 个自然呼吸短句输出在 "parts" 数组中（总字数 90~170 字），并在合适处自然自报一声「${activeHost.name}」。严禁 Markdown、列表或播报式气象数字。segmentTitle 必须是 2~5 个有画面感的中文词组。`;

  const prompt = `${contextText}
${mood.promptBlock ? `\n${mood.promptBlock}\n` : ''}
${songSample || '（尚未同步曲库，请推荐网易云音乐上真实存在、高口碑且贴合此刻氛围的曲目）'}

## 本次任务：正式开播 Cold Open
听众刚刚打开电台收听今天这一刻的「${settings.radioName || 'ChrisFM'}」。
请结合当前时间（${time.dayOfWeek} ${time.timeStr} · ${time.slot}）、窗外天气氛围、听众的品味档案、作息节律与情绪规则，策展一组 **3~4 首**情绪顺畅的开场歌单，并为第 1 首歌写出极具电台灵魂的 Cold Open 开播词。
${CANDIDATE_SELECTION_RULE}
${lengthRule}

只输出严格合法的 JSON，不要输出任何额外文字或代码围栏：
{
  "segmentTitle": "2-5词的电台时刻标题",
  "segmentType": "cold_open",
  "parts": ["第1句开播词", "第2句故事或氛围", "第3句轻递入歌"],
  "say": "由 parts 组成的完整适合直接语音朗读的开播串场词（无Markdown无Emoji）",
  "reply": "显示在电台聊天卡片中的文字（可与say一致）",
  "tracks": [
    { "ref": "L07", "name": "歌名", "artist": "歌手", "reason": "一句话选曲理由" }
  ]
}`;

  const raw = await callModel(prompt, { effort: 'low' });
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

async function generatePlanSlot({
  slotDef,
  host,
  weather = null,
  taste = '',
  routines = '',
  moodRules = '',
  settings = {},
  dayTone = '',
  candidateText = '',
  specialCandidates = [],
  callModel = callAgy,
}) {
  const { contextText, time, activeHost, isEn } = buildSharedContext({
    host,
    weather,
    settings,
    taste,
    routines,
    moodRules,
    recentPlays: [],
    recentMessages: [],
    stripAnchors: true,
    dayTone,
  });

  const isEvening = slotDef?.id === 'evening';
  const specialSection =
    isEvening && Array.isArray(specialCandidates) && specialCandidates.length
      ? `\n## 今晚特别企划候选艺人（仅可从中挑选 1 位或选出其代表专辑，严禁编造名单外艺人）\n${specialCandidates.slice(0, 24).join('、')}\n`
      : '';
  const specialInstruction = isEvening
    ? `- 作为晚间黄金档，额外返回 "special"：{ "kind": "artist"|"album", "name": "艺人名或专辑名", "artist": "歌手名", "pitch": "一句吸引人的企划导语（20~40字）" }；如果没有把握可返回 null。`
    : '';
  const openingRule = isEn
    ? 'openingSay must be 28-60 warm English words suitable for TTS when the listener tunes into this slot.'
    : 'openingSay 为收听本档时的开场口播，45~90 字自然中文口语，带停顿感，无 Markdown、无客服腔。';

  const prompt = `${contextText}
${specialSection}
${candidateText || '（请结合听众品味推荐 4~5 首高口碑曲目）'}

## 本次任务：策展今日「${slotDef.title}（${slotDef.start} - ${slotDef.end}）」单档节目
- 请给本档起一个有画面感的专属栏目名（title，4~10 字），写一句贴合今天天气与基调的真实氛围描述（vibe，15~32 字，严禁照抄「一句氛围描述」等模板占位字）。
- 从上方候选名单中挑选 **4~5 首**情绪连贯、不重复歌手的曲目，每首附一句真实的选曲理由（严禁写「简短理由」「一句话选曲理由」）。
- ${CANDIDATE_SELECTION_RULE}
- ${openingRule}
${specialInstruction}

只输出严格合法的 JSON，不要输出额外解释：
{
  "title": "本档专属栏目名",
  "vibe": "真实的氛围描述",
  "openingSay": "收听本档时的主播开场白",
  "tracks": [
    { "ref": "L03", "name": "歌名", "artist": "歌手", "reason": "真实具体的选曲理由" }
  ]${isEvening ? ',\n  "special": { "kind": "artist", "name": "艺人名", "artist": "艺人名", "pitch": "今晚企划导语" }' : ''}
}`;

  const raw = await callModel(prompt, { effort: 'low' });
  const parsed = extractJson(raw);
  return {
    title: cleanSpokenText(parsed.title || '') || slotDef.title,
    vibe: cleanSpokenText(parsed.vibe || ''),
    openingSay: cleanSpokenText(parsed.openingSay || parsed.greeting || ''),
    tracks: Array.isArray(parsed.tracks) ? parsed.tracks.slice(0, 5) : [],
    special: isEvening && parsed.special && typeof parsed.special === 'object' ? parsed.special : null,
    hostId: activeHost.id,
    hostName: activeHost.name,
    dateStr: time.dateStr,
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
  dayTone = '',
  callModel = callAgy,
}) {
  const { time, activeHost } = buildSharedContext({
    host,
    weather,
    settings,
    taste,
    routines,
    moodRules,
    recentPlays,
    recentMessages: [],
    stripAnchors: true,
    dayTone,
  });
  const slots = [];
  let prevHostId = activeHost.id;
  for (const def of schedule.SLOT_DEFS) {
    const slotHost = hosts.pickHost({
      djLanguage: settings.djLanguage || 'zh',
      pinnedHost: settings.pinnedHost || '',
      lastHostId: prevHostId,
      slot: def.id,
    });
    prevHostId = slotHost.id;
    const candidateText = buildFallbackCandidateText({
      songs,
      mood: null,
      recentPlays,
      discoveryMode: settings.discoveryMode || 'balanced',
    });
    const out = await generatePlanSlot({
      slotDef: def,
      host: slotHost,
      weather,
      taste,
      routines,
      moodRules,
      settings,
      dayTone,
      candidateText,
      callModel,
    });
    slots.push({
      id: def.id,
      start: def.start,
      end: def.end,
      baseTitle: def.title,
      title: out.title,
      vibe: out.vibe || def.defaultVibe,
      hostId: slotHost.id,
      hostName: slotHost.name,
      openingSay: out.openingSay,
      openingParts: null,
      tracks: out.tracks,
      status: 'ready',
      ...(out.special ? { special: out.special } : {}),
    });
  }
  return {
    version: 2,
    date: time.dateStr,
    dayTone: String(dayTone || '').trim(),
    weatherBrief: weather?.radioBrief || '',
    slots,
    hostId: activeHost.id,
    hostName: activeHost.name,
  };
}

function normalizeSeriesOptions(rawOptions) {
  if (!Array.isArray(rawOptions) || !rawOptions.length) return [];
  return rawOptions
    .slice(0, 3)
    .map((opt, idx) => {
      if (!opt || typeof opt !== 'object') return null;
      const title = cleanSpokenText(opt.title || '').slice(0, 24);
      const query = cleanSpokenText(opt.query || opt.title || '').slice(0, 80);
      if (!title || !query) return null;
      return {
        id: String(opt.id || `series_${idx + 1}`).trim(),
        title,
        subtitle: cleanSpokenText(opt.subtitle || '').slice(0, 48),
        query,
        arc: cleanSpokenText(opt.arc || '').slice(0, 80),
      };
    })
    .filter(Boolean);
}

function describeDeterministicActionsForPrompt(actionList = []) {
  if (!Array.isArray(actionList) || !actionList.length) return '';
  const parts = actionList
    .map((act) => {
      if (!act || !act.type) return '';
      switch (act.type) {
        case 'play_playlist':
          return `切换播放歌单《${act.playlistName || act.query}》`;
        case 'set_sleep_timer':
          if (act.mode === 'cancel') return '取消睡眠定时';
          if (act.mode === 'songs') return `设置播完 ${act.songs} 首后自动暂停`;
          return `设置 ${act.minutes} 分钟后自动暂停`;
        case 'ban_track':
          return `永久拉黑曲目《${act.name || act.trackId}》`;
        case 'ban_artist':
          return `永久拉黑艺人 ${act.artist}`;
        case 'save_memory':
          return `记住偏好「${act.text}」`;
        case 'set_talk_frequency':
          return act.quietMinutes
            ? `切换为${act.frequency === 'silent' ? '安静免打扰' : '少说话'}模式（持续 ${act.quietMinutes} 分钟）`
            : `播报频率调整为 ${act.frequency}`;
        case 'switch_host_lang':
          return `切换为${act.language === 'en' ? '英文/双语' : '中文'}主播`;
        default:
          return '';
      }
    })
    .filter(Boolean);
  if (!parts.length) return '';
  return `\n## 已同步执行的确定性指令\n系统已按听众要求执行：${parts.join('；')}。\n请用 1~2 句温暖简短的自然电台口语轻轻确认（不要机械复读参数，也不要重复在 actions 里输出相同指令）。\n`;
}

async function chatWithDJ({
  message,
  userMessage = '',
  host,
  weather = null,
  station = null,
  taste,
  routines,
  moodRules,
  moodQuads = null,
  songs,
  playlists = null,
  settings = {},
  nowPlaying,
  recentMessages = [],
  recentPlays = [],
  mode = 'music',
  suggestSeries = false,
  themeAnchor = null,
  candidateText = '',
  discoveryPool = [],
  deterministicActions = [],
  shortTermContext = null,
  suppressWeather = undefined,
  memoryText = undefined,
  callModel = callAgy,
}) {
  const effectiveMessage = String(message ?? userMessage ?? '').trim();
  const { contextText, time, activeHost, isEn } = buildSharedContext({
    host,
    weather,
    station,
    settings,
    taste,
    routines,
    moodRules,
    recentPlays,
    recentMessages,
    stripAnchors: !Boolean(mode === 'speech-only'),
    shortTermContext,
    suppressWeather,
    memoryText,
  });

  const isSpeechOnly = mode === 'speech-only';
  const effectivePlaylists = Array.isArray(playlists)
    ? playlists
    : typeof state.getPlaylists === 'function'
      ? state.getPlaylists()
      : [];
  const validatedDeterministic = actionsMod.validateActions(deterministicActions, {
    playlists: effectivePlaylists,
    currentTrack: nowPlaying,
    userMessage: effectiveMessage,
    hosts: hosts.HOSTS,
  });
  const hasPlaylistTakeover = validatedDeterministic.some((a) => a.type === 'play_playlist');

  const effectiveMoodQuads = moodQuads || state.getMoodQuads();
  const mood = station ? { promptBlock: '' } : describeMoodCoord(settings?.moodCoord?.x, settings?.moodCoord?.y, effectiveMoodQuads);
  const songSample =
    isSpeechOnly || suggestSeries || hasPlaylistTakeover
      ? ''
      : candidateText ||
        buildFallbackCandidateText({
          songs,
          station,
          activeStationId: settings.activeStationId || 'now',
          recentPlays,
          discoveryMode: settings.discoveryMode || 'balanced',
          discoveryPool,
        });

  const themeBlock = themeAnchor
    ? `\n## 当前正在进行主题长专场\n主题：${themeAnchor.title}（${themeAnchor.query} · 当前阶段：${themeAnchor.phaseLabel || '进行中'}）\n如果听众想微调方向，请顺着当前专场语境自然回应并按新要求调整后续选曲。\n`
    : '';
  const deterministicBlock = describeDeterministicActionsForPrompt(validatedDeterministic);

  const actionsRule = `- 可选字段 "actions"（数组，默认 []）：仅当听众在本次消息中**明确表达**以下诉求且系统尚未执行时才输出：
  * 睡眠定时：{ "type": "set_sleep_timer", "mode": "duration", "minutes": 1..480 } 或 { "type": "set_sleep_timer", "mode": "songs", "songs": 1..30 } 或 { "type": "set_sleep_timer", "mode": "cancel" }
  * 播放已有歌单：{ "type": "play_playlist", "query": "歌单名" }
  * 永久拉黑当前或明确提及的歌/歌手：{ "type": "ban_track", "target": "current" } / { "type": "ban_artist", "artist": "歌手名" }（严禁因歌名/歌词中的文字触发拉黑）
  * 记住长期偏好：{ "type": "save_memory", "category": "habit|vibe|host|schedule", "text": "不超过100字的客观偏好" }
  * 调整播报密度：{ "type": "set_talk_frequency", "frequency": "normal|less|silent", "quietMinutes": 1..480(可选) }
  * 切换主播语种：{ "type": "switch_host_lang", "language": "zh|en" }`;

  let intentRule;
  if (suggestSeries) {
    intentRule = `【本轮模式：series-suggest（给出 3 个可点选长专场提案）】
- 听众一时拿不准想听什么，正在请你推荐几个不同氛围的系列/专场。
- 必须设置 "action": "chat"，"tracks": []，并在 "seriesOptions" 中**严格返回 3 个**风格差异鲜明、贴合此刻时段/天气/听众品味的长专场提案。
- 每个提案包含 id、title（6~12字精炼标题）、subtitle（简短风格标签）、query（可直接用于规划 12~18 首长歌单的场景描述）、arc（三段情绪走向简述）。
- segmentType 选 "bridge"，parts 放 1~2 句自然口语（35~75 字），引导听众直接点下面三个方案之一或在底下告诉我新想法。`;
  } else if (isSpeechOnly || hasPlaylistTakeover) {
    intentRule = `【本轮模式：${hasPlaylistTakeover ? 'playlist-confirm（确认歌单接管与指令，不额外推荐散歌）' : 'speech-only（只说话不换歌）'}】
- ${hasPlaylistTakeover ? '歌单队列已由系统直接切换接管，请只用 1~2 句温暖简短的电台口语自然确认。' : '听众明确不想换歌，只是想听你聊聊当前播放的歌、测试声音或随便聊两句。'}
- 必须设置 "action": "chat"，"tracks": []，"seriesOptions": []，绝不推荐或替换队列。
- segmentType 选择 "quick_touch" 或 "bridge"，parts 放 1~2 句完整自然口语，${
      isEn
        ? 'keep total spoken text concise (20-55 English words), warm and direct.'
        : '总字数控制在 25~80 字自然口语，直接有温度。'
    }`;
  } else {
    intentRule = `【本轮模式：music（电台互动点播 / 氛围调频）】
- 如果听众想听歌、要氛围、换歌、找 BGM、情绪表达或点播某类音乐：设置 "action": "play"，给出 3~4 首真实存在、高度契合品味与情绪规则的歌曲（避免刚播过的歌）。${CANDIDATE_SELECTION_RULE} 如果这是一次全新情绪转向，用 "cold_open"（parts 为 2~4 句，${
      isEn ? '55-100 English words' : '80~150 字，带具体音乐锚点与画面感'
    }）；否则用 "bridge"（parts 为 1~2 句，${isEn ? '25-55 English words' : '40~80 字'}）。
- 如果听众纯粹在聊音乐、问这首歌的故事、下达控场指令或聊天气而不要求换歌：设置 "action": "chat"，"tracks": []，segmentType 选 "quick_touch"（1 句）或 "bridge"（1~2 句）。
- 只有当听众明显拿不准方向、希望你给出几个不同系列去挑时才填充 "seriesOptions"（严格 3 项）；其余情况 "seriesOptions" 必须返回 []。`;
  }

  const prompt = `${contextText}
${!isSpeechOnly && !hasPlaylistTakeover && mood.promptBlock ? `\n${mood.promptBlock}\n` : ''}${themeBlock}${deterministicBlock}
## 当前播放状态
正在播放：${nowPlaying ? `${nowPlaying.name} - ${nowPlaying.artist}${nowPlaying.album ? `（专辑：${nowPlaying.album}）` : ''}` : '暂无'}

${songSample ? `${songSample}\n` : ''}## 听众刚刚发来一条 Call-in
${effectiveMessage}

${intentRule}
${actionsRule}
- parts 是按呼吸节奏拆分好的口播句子数组，say 是完整口播词：自然短句、适当逗号与「……」停顿，绝不含 Markdown、编号列表、Emoji 或 AI 客服套话。
- segmentTitle 必须是 2~5 个有画面感的时刻标题（与主播语言一致）。

只输出严格合法的 JSON，不要输出任何额外文字：
{
  "segmentTitle": "2-5词的电台时刻标题",
  "segmentType": "${isSpeechOnly || hasPlaylistTakeover ? 'quick_touch' : suggestSeries ? 'bridge' : 'cold_open'}",
  "parts": ["第一句口播", "第二句口播"],
  "say": "电台语音串场词",
  "reply": "聊天框显示的文字",
  "action": "${isSpeechOnly || suggestSeries || hasPlaylistTakeover ? 'chat' : 'play'}",
  "tracks": ${isSpeechOnly || suggestSeries || hasPlaylistTakeover ? '[]' : '[{ "ref": "L07", "name": "歌名", "artist": "歌手", "reason": "一句话推荐理由" }]'},
  "seriesOptions": ${
    suggestSeries
      ? '[{"id":"s1","title":"系列名","subtitle":"风格标签","query":"完整场景与风格描述","arc":"暖场→推高→回落"}]'
      : '[]'
  },
  "actions": []
}`;

  const raw = await callModel(prompt, { effort: 'low' });
  const parsed = extractJson(raw);
  const seriesOptions = normalizeSeriesOptions(parsed.seriesOptions);
  const validatedLlmActions = actionsMod.validateActions(parsed.actions, {
    playlists: effectivePlaylists,
    currentTrack: nowPlaying,
    userMessage: effectiveMessage,
    hosts: hosts.HOSTS,
  });
  const mergedActions = actionsMod.mergeActions(validatedDeterministic, validatedLlmActions);

  const action =
    isSpeechOnly || suggestSeries || hasPlaylistTakeover || seriesOptions.length === 3
      ? 'chat'
      : parsed.action === 'play'
        ? 'play'
        : 'chat';
  const tracks = action === 'play' && Array.isArray(parsed.tracks) ? parsed.tracks : [];
  const defaultType = isSpeechOnly || hasPlaylistTakeover ? 'quick_touch' : action === 'play' ? 'cold_open' : 'bridge';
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
    seriesOptions: seriesOptions.length === 3 ? seriesOptions : [],
    actions: mergedActions,
    hostId: activeHost.id,
    hostName: activeHost.name,
  };
}

function pickRandomLoreCue({
  prevTrack = null,
  nextTrack = null,
  recentMessages = [],
  artistBioSummary = '',
  isEn = false,
  forceLore = undefined,
  rng = Math.random,
} = {}) {
  const target = nextTrack?.artist ? nextTrack : prevTrack?.artist ? prevTrack : null;
  if (!target || !String(target.artist || '').trim()) {
    return { active: false, artist: '', trackName: '', promptBlock: '' };
  }

  const artist = String(target.artist).trim();
  const trackName = String(target.name || '').trim();

  // Avoid telling band lore on two consecutive DJ breaks unless explicitly forced
  const recentDj = (Array.isArray(recentMessages) ? recentMessages : [])
    .filter((m) => m && m.role === 'dj' && String(m.say || m.text || '').trim())
    .slice(-2);
  const recentHadLore = recentDj.some((m) =>
    /八卦|趣闻|轶事|当年|录音室|主唱|吉他手|鼓手|成团|组建|巡演|幕后|backstory|studio|anecdote|formed|touring/i.test(
      String(m.say || m.text || '')
    )
  );

  let active = false;
  if (forceLore === true) {
    active = true;
  } else if (forceLore === false) {
    active = false;
  } else if (!recentHadLore) {
    const roll = typeof rng === 'function' ? rng() : Math.random();
    active = roll < 0.35;
  }

  if (!active) {
    return { active: false, artist, trackName, promptBlock: '' };
  }

  const bioSnippet = String(artistBioSummary || '').trim().slice(0, 420);
  const promptBlock = isEn
    ? `\n- [Random Band Lore Beat]: Casually weave in one real, charming band anecdote, recording-studio quirk, lineup story, or songwriting backstory about ${artist}${
        trackName ? ` or "${trackName}"` : ''
      } — conversational like a late-night DJ friend, never stiff encyclopedia prose. Only share genuine well-known facts${
        bioSnippet ? ` (verified notes: ${bioSnippet})` : ''
      }; if unsure of factual trivia, talk about the record's sound and arrangement instead of inventing anything.`
    : `\n- 【本轮随机乐队故事/八卦彩蛋】：顺口聊一则关于 ${artist}${
        trackName ? ` 或《${trackName}》` : ''
      } 的真实乐队八卦、录音室趣闻、成员渊源、队名来历或演出幕后小故事——像深夜电台老友闲聊一样自然有画面感，绝不背百科词条。只讲确有其事的真实音乐史或下方参考速记${
        bioSnippet ? `（参考档案：${bioSnippet}）` : ''
      }；若对具体年份或幕后细节没把握，改聊声音质感与编曲细节，严禁编造虚假年份或绯闻。`;

  return { active: true, artist, trackName, promptBlock };
}

function buildFeatureContinuityBlock(featureContext, isEn = false) {
  if (!featureContext || typeof featureContext !== 'object' || !featureContext.bandName) return '';
  const bandName = String(featureContext.bandName).trim();
  const chapterIndex = Number.isFinite(Number(featureContext.chapterIndex)) ? Number(featureContext.chapterIndex) : 1;
  const totalTracks = Number.isFinite(Number(featureContext.totalTracks)) ? Number(featureContext.totalTracks) : 0;
  const previousBeats = Array.isArray(featureContext.previousBeats)
    ? featureContext.previousBeats.map((b) => String(b || '').trim()).filter(Boolean).slice(-4)
    : [];
  const bioSnippet = String(featureContext.artistBioSummary || '').trim().slice(0, 480);

  const beatsText = previousBeats.length
    ? previousBeats.map((b, i) => `  ${i + 1}. ${b.slice(0, 140)}`).join('\n')
    : isEn
      ? '  (Opening chapter just aired.)'
      : '  （开篇章节刚刚播完。）';

  if (featureContext.isClosing) {
    return isEn
      ? `\n## Band Feature Finale (${bandName})\nPrevious story beats already aired:\n${beatsText}\n- Wrap up ${bandName}'s story arc warmly in 1-2 sentences without repeating earlier beats, then hand gently back to the next track.`
      : `\n## 乐队特辑故事收束（${bandName}）\n前序已播出的故事线：\n${beatsText}\n- 本场 ${bandName} 特辑刚刚播完最后一首，请顺着刚才讲过的乐队故事与余韵温柔收尾（1~2 句），不重复前文，再自然接回下一首日常曲目。`;
  }

  return isEn
    ? `\n## Ongoing Band Feature Story Arc (${bandName} · Track ${chapterIndex + 1}${totalTracks ? `/${totalTracks}` : ''})\nPrevious chapters already told:\n${beatsText}${
        bioSnippet ? `\nReference notes: ${bioSnippet}` : ''
      }\n- MUST continue ${bandName}'s story right from where the previous chapter left off (next studio anecdote, lineup chemistry, creative shift, or memorable band lore tied to the upcoming song). Never repeat what was already told; never invent fake years or rumors.`
    : `\n## 正在进行「${bandName}」乐队特辑 · 故事续讲（第 ${chapterIndex + 1}${totalTracks ? `/${totalTracks}` : ''} 首）\n前序章节已经讲过的故事：\n${beatsText}${
        bioSnippet ? `\n艺人参考档案：${bioSnippet}` : ''
      }\n- 本次串场**必须顺着上面刚讲完的乐队故事/八卦继续往下推进**（例如从早期成团推进到录音室趣事、成员化学反应、创作转折或巡演名场面），用自然电台衔接词带出下一首歌，绝不重复前文已经讲过的内容，严禁编造不实年份或假绯闻。`;
}

async function generateBridge({
  prevTrack,
  nextTrack,
  host,
  weather = null,
  station = null,
  taste,
  routines,
  moodRules,
  settings = {},
  recentMessages = [],
  pacing = null,
  themeAnchor = null,
  featureContext = null,
  artistBioSummary = '',
  forceLore = undefined,
  rng = Math.random,
  shortTermContext = null,
  suppressWeather = undefined,
  draftContext = null,
  memoryText = undefined,
  callModel = callAgy,
}) {
  const { contextText, time, activeHost, isEn, quietActive } = buildSharedContext({
    host,
    weather,
    station,
    settings,
    taste,
    routines,
    moodRules,
    recentPlays: prevTrack ? [prevTrack] : [],
    recentMessages,
    shortTermContext,
    suppressWeather,
    draftContext,
    memoryText,
  });

  const effectivePacingInput = featureContext && !quietActive
    ? { ...(pacing || {}), mustSpeak: true, quietActive }
    : pacing
      ? { ...pacing, quietActive: pacing.quietActive ?? quietActive }
      : { quietActive };
  const pacingInfo = analyzeRecentPacing(recentMessages, effectivePacingInput, settings);
  if (featureContext && !pacingInfo.quietMode) {
    pacingInfo.mustSpeak = true;
  }

  // Silent / quiet window completely bypasses mustSpeak & skips LLM call
  if (pacingInfo.quietMode) {
    return {
      segmentType: 'silence',
      segueStyle: 'tail',
      segmentTitle: '',
      parts: [],
      say: '',
      hostId: activeHost.id,
      hostName: activeHost.name,
    };
  }

  const allowedTypes = pacingInfo.mustSpeak
    ? '"bridge" | "quick_touch" | "station_id"'
    : '"bridge" | "quick_touch" | "station_id" | "silence"';
  const discoveryNote = nextTrack?.isDiscovery
    ? isEn
      ? '\n- Note: The upcoming track is a fresh discovery outside the listener\'s saved library. You may casually mention it as a new find, never using robotic phrases like "recommended for you".'
      : '\n- 提示：下一首是歌单外新发现，可以自然提一句，不要说「为您推荐」。'
    : '';
  const themeBeats = Array.isArray(themeAnchor?.storyBeats) ? themeAnchor.storyBeats.filter(Boolean).slice(-3) : [];
  const themeNote = themeAnchor
    ? `\n- 当前正处于主题长专场「${themeAnchor.title}」（${themeAnchor.query}），串场请自然紧扣当下氛围语境并顺着前序叙事往下延续${
        themeBeats.length ? `（前序刚聊过：${themeBeats.map((b) => b.slice(0, 70)).join(' / ')}）` : ''
      }。`
    : '';
  const featureBlock = buildFeatureContinuityBlock(
    featureContext ? { ...featureContext, artistBioSummary: featureContext.artistBioSummary || artistBioSummary } : null,
    isEn
  );
  const loreCue = featureContext
    ? { active: false, promptBlock: '' }
    : pickRandomLoreCue({
        prevTrack,
        nextTrack,
        recentMessages,
        artistBioSummary,
        isEn,
        forceLore,
        rng,
      });
  const defaultSegue = featureContext || nextTrack?.isDiscovery ? 'intro' : 'cross';
  const lengthRule = isEn
    ? `- Choose natural segueStyle ("tail" | "cross" | "intro"):
  * "tail" (wrap up softly over outgoing outro): 20-45 words.
  * "cross" (speak continuously from outgoing outro across incoming intro, great for mellow flow): 26-60 words.
  * "intro" (speak gently over the new song's intro, preferred for discoveries or feature chapters): 28-68 words.
- quick_touch / station_id: 1 crisp sentence (10-22 words).${
        pacingInfo.mustSpeak ? '' : ' silence: parts must be [] and say must be "".'
      }`
    : `- 选择最贴合这两首歌节奏的串场方式 segueStyle（"tail" | "cross" | "intro"）：
  * "tail"（尾奏轻收）：28~65 字，在上一首尾奏里利落收住。
  * "cross"（尾奏跨前奏连讲，节奏舒缓时优先选用）：40~90 字，人声自然跨过切歌点不断线。
  * "intro"（新歌前奏导赏，下一首是新歌、乐队故事或专题章节时优先选用）：45~110 字，铺在新歌前奏上讲述。
- quick_touch / station_id：1 句轻巧口播（15~36 字）${
        pacingInfo.mustSpeak ? '；本轮必须开口，禁止 silence。' : '；silence：parts 必须为 []，say 必须为 ""。'
      }`;

  const prompt = `${contextText}${featureBlock}

## 曲间自然串场节点 (Track Segue)
即将淡出的上一首歌：${prevTrack ? `${prevTrack.name} - ${prevTrack.artist}` : '上一首曲目'}
紧接着切入的下一首歌：${nextTrack ? `${nextTrack.name} - ${nextTrack.artist}${nextTrack.isDiscovery ? ' [歌单外新发现]' : ''}` : '下一首曲目'}${discoveryNote}${themeNote}${loreCue.promptBlock}

${pacingInfo.hint}
请决定这一处曲间缝隙是否开口（segmentType 只能是 ${allowedTypes}）及最自然的串场节奏（segueStyle）：
${lengthRule}
- 绝不使用 Markdown、编号、Emoji 或 AI 套话。${
    pacingInfo.mustSpeak
      ? ''
      : '\n- 若选择 "silence"，segmentTitle 返回 ""，parts 返回 []，say 返回 ""。'
  }

只输出严格合法的 JSON，不要输出任何额外文字：
{
  "segmentType": "bridge",
  "segueStyle": "${defaultSegue}",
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
  const segueStyle = normalizeSegueStyle(parsed.segueStyle, defaultSegue);

  if (pacingInfo.mustSpeak && (rawType === 'silence' || !parts.length || !say)) {
    rawType = 'quick_touch';
    say = buildFallbackSpokenBridge({ prevTrack, nextTrack, isEn });
    parts = normalizeParts([], say, rawType, isEn);
  }

  if (rawType === 'silence' || !parts.length || !say) {
    return {
      segmentType: 'silence',
      segueStyle: 'tail',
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
    segueStyle,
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
  station = null,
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
  candidateText = '',
  discoveryPool = [],
  shortTermContext = null,
  suppressWeather = undefined,
  draftContext = null,
  memoryText = undefined,
  callModel = callAgy,
}) {
  const { contextText, time, activeHost, isEn, quietActive } = buildSharedContext({
    host,
    weather,
    station,
    settings,
    taste,
    routines,
    moodRules,
    recentPlays,
    recentMessages,
    stripAnchors: needMoreTracks,
    shortTermContext,
    suppressWeather,
    draftContext,
    memoryText,
  });

  const pacingInfo = analyzeRecentPacing(recentMessages, pacing ? { ...pacing, quietActive: pacing.quietActive ?? quietActive } : { quietActive }, settings);

  // Quiet / silent mode with no track refill needed: immediately stay silent without LLM call
  if (pacingInfo.quietMode && !needMoreTracks) {
    return {
      segmentType: 'silence',
      segueStyle: 'tail',
      segmentTitle: '',
      parts: [],
      say: '',
      nextTracks: [],
      hostId: activeHost.id,
      hostName: activeHost.name,
    };
  }

  const allowedTypes = pacingInfo.quietMode
    ? '"silence"'
    : pacingInfo.mustSpeak
      ? '"bridge" | "quick_touch" | "station_id"'
      : '"bridge" | "quick_touch" | "station_id" | "silence"';
  const effectiveMoodQuads = moodQuads || state.getMoodQuads();
  const mood = station ? { promptBlock: '' } : describeMoodCoord(settings?.moodCoord?.x, settings?.moodCoord?.y, effectiveMoodQuads);
  const songSample = needMoreTracks
    ? candidateText ||
      buildFallbackCandidateText({
        songs,
        station,
        activeStationId: settings.activeStationId || 'now',
        recentPlays,
        discoveryMode: settings.discoveryMode || 'balanced',
        discoveryPool,
      })
    : '';
  const lengthRule = isEn
    ? `- bridge: 1-2 English sentences (25-60 words). quick_touch / station_id: 1 sentence (10-25 words).${
        pacingInfo.mustSpeak ? '' : ' silence: parts must be [] and say must be "".'
      }`
    : `- bridge：1~2 句自然中文（35~85 字）；quick_touch / station_id：1 句（15~40 字）${
        pacingInfo.mustSpeak ? '；本轮必须开口，禁止 silence。' : '；silence：parts 为 []，say 为 ""。'
      }`;

  const loreCue = pacingInfo.quietMode
    ? { active: false, promptBlock: '' }
    : pickRandomLoreCue({
        prevTrack,
        nextTrack,
        recentMessages,
        isEn,
      });

  const prompt = `${contextText}
${mood.promptBlock ? `\n${mood.promptBlock}\n` : ''}
## 当前切歌节点
刚才播完的歌：${prevTrack ? `${prevTrack.name} - ${prevTrack.artist}` : '上一首曲目'}
${
  nextTrack
    ? `即将切入的下一首歌：${nextTrack.name} - ${nextTrack.artist}${nextTrack.isDiscovery ? ' [歌单外新发现]' : ''}`
    : '当前队列已播完，需要你顺着刚才的氛围与听众品味，自动续播 3 首新歌，并把第 1 首作为下一首自然接上。'
}${loreCue.promptBlock}
${songSample ? `\n${songSample}` : ''}

${pacingInfo.hint}
${needMoreTracks ? CANDIDATE_SELECTION_RULE : ''}
请决定这一处曲间缝隙的播报形式（segmentType 只能是 ${allowedTypes}）与 segueStyle（"tail" | "cross" | "intro"）：
${lengthRule}
- 绝不使用 Markdown、编号、Emoji 或 AI 套话。${
    pacingInfo.mustSpeak
      ? ''
      : '\n- 如果选择 "silence"，segmentTitle 返回 ""，parts 返回 []，say 返回 ""（若需要续播仍照常在 nextTracks 返回 3 首歌）。'
  }

只输出严格合法的 JSON，不要输出任何额外文字：
{
  "segmentType": "${pacingInfo.quietMode ? 'silence' : 'bridge'}",
  "segueStyle": "cross",
  "segmentTitle": "2-5词的时刻标题或空字符串",
  "parts": ${pacingInfo.quietMode ? '[]' : '["过渡句1", "过渡句2"]'},
  "say": "${pacingInfo.quietMode ? '' : '两首歌之间的电台过渡串场词，或 silence 时为空字符串'}",
  "nextTracks": ${
    needMoreTracks
      ? '[{ "ref": "L07", "name": "歌名", "artist": "歌手", "reason": "简短理由" }]'
      : '[]'
  }
}`;

  const raw = await callModel(prompt, { effort: 'low' });
  const parsed = extractJson(raw);
  const nextTracks = needMoreTracks && Array.isArray(parsed.nextTracks) ? parsed.nextTracks : [];

  if (pacingInfo.quietMode) {
    return {
      segmentType: 'silence',
      segueStyle: 'tail',
      segmentTitle: '',
      parts: [],
      say: '',
      nextTracks,
      hostId: activeHost.id,
      hostName: activeHost.name,
    };
  }

  let rawType = normalizeSegmentType(parsed.segmentType, 'bridge');
  let rawSay = rawType === 'silence' ? '' : cleanSpokenText(parsed.say || '');
  let parts = normalizeParts(parsed.parts, rawSay, rawType, isEn);
  let say = rawType === 'silence' ? '' : rawSay || joinSpeechParts(parts, isEn);
  const segueStyle = normalizeSegueStyle(parsed.segueStyle, 'cross');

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
      segueStyle: 'tail',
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
    segueStyle,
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
  station = null,
  taste,
  routines,
  moodRules,
  moodQuads = null,
  songs = [],
  settings = {},
  recentPlays = [],
  recentMessages = [],
  nowPlaying = null,
  candidateText = '',
  discoveryPool = [],
  shortTermContext = null,
  suppressWeather = undefined,
  memoryText = undefined,
  callModel = callAgy,
}) {
  const { contextText, time, activeHost, isEn } = buildSharedContext({
    host,
    weather,
    station,
    settings,
    taste,
    routines,
    moodRules,
    recentPlays,
    recentMessages,
    stripAnchors: true,
    shortTermContext,
    suppressWeather,
    memoryText,
  });

  const effectiveMoodQuads = moodQuads || state.getMoodQuads();
  const mood = describeMoodCoord(x, y, effectiveMoodQuads);
  const songSample =
    candidateText ||
    buildFallbackCandidateText({
      songs,
      station,
      activeStationId: settings.activeStationId || 'now',
      recentPlays,
      discoveryMode: settings.discoveryMode || 'balanced',
      discoveryPool,
    });
  const targetTitle = station ? `${station.freq || ''} ${station.name || ''}`.trim() : mood.title;
  const targetHint = station ? station.sourceDesc || '专属红心频点' : mood.hint;
  const lengthRule = isEn
    ? `Write 1-2 effortless English sentences (20-50 words) smoothly pivoting the frequency toward "${targetTitle}" (${targetHint}) and introducing the first track. Sign naturally as ${activeHost.name} only if it flows.`
    : `请用 1~2 句贴耳克制的自然中文口语（30~75 字），像顺手拧了一下电台旋钮那样把氛围带向「${targetTitle}」（${targetHint}），并轻声引出第 1 首歌。严禁报坐标数字、严禁 AI 客服腔或 Markdown。`;

  const prompt = `${contextText}

${!station ? mood.promptBlock || `## 情绪坐标盘回到平衡点\n请按当下时段（${time.slot}）与窗外天气自然回到均衡状态选曲。` : ''}

## 当前播放状态
正在播放：${nowPlaying ? `${nowPlaying.name} - ${nowPlaying.artist}` : '待机中'}

${songSample || '（请按听众品味自由挑选网易云高口碑曲目）'}

## 本次任务：电台实时调频
听众刚刚将电台频点调到了「${targetTitle}」（${targetHint}）。
请立刻策展 **3~4 首**最精准贴合这一方向的真实曲目（避免重复近期刚播过的歌），并写出简短自然的调频串场词。
${CANDIDATE_SELECTION_RULE}
${lengthRule}

只输出严格合法的 JSON，不要输出任何额外文字：
{
  "segmentTitle": "2-5词的电台时刻标题",
  "segmentType": "bridge",
  "segueStyle": "intro",
  "parts": ["顺手把氛围拧向这一频点的过渡句", "轻声引出第一首歌"],
  "say": "完整串场词",
  "tracks": [
    { "ref": "L07", "name": "歌名", "artist": "歌手", "reason": "一句话选曲理由" }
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
    (isEn ? `${mood.quadrant.toUpperCase()} Shift` : targetTitle);

  return {
    segmentTitle,
    segmentType: effectiveType,
    segueStyle: normalizeSegueStyle(parsed.segueStyle, 'intro'),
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
  station = null,
  taste,
  routines,
  moodRules,
  moodQuads = null,
  settings = {},
  songs = [],
  candidateText = '',
  discoveryPool = [],
  themeAnchor = null,
  shortTermContext = null,
  suppressWeather = undefined,
  memoryText = undefined,
  callModel = callAgy,
}) {
  const { contextText, time, activeHost } = buildSharedContext({
    host,
    weather,
    station,
    settings,
    taste,
    routines,
    moodRules,
    recentPlays,
    recentMessages: [],
    stripAnchors: true,
    shortTermContext,
    suppressWeather,
    memoryText,
  });

  const effectiveMoodQuads = moodQuads || state.getMoodQuads();
  const mood = station ? { promptBlock: '' } : describeMoodCoord(settings?.moodCoord?.x, settings?.moodCoord?.y, effectiveMoodQuads);
  const songSample =
    candidateText ||
    buildFallbackCandidateText({
      songs,
      station,
      activeStationId: settings.activeStationId || 'now',
      recentPlays: [...(recentPlays || []), ...(currentQueue || [])],
      discoveryMode: settings.discoveryMode || 'balanced',
      discoveryPool,
    });
  const queueSummary = (currentQueue || [])
    .slice(-6)
    .map((t) => `- ${t.name}${t.artist ? ` - ${t.artist}` : ''}`)
    .join('\n');
  const themeBlock = themeAnchor
    ? `\n## 主题长专场锁定（必须严格延续此场景与流派）\n主题：${themeAnchor.title}\n要求：${themeAnchor.query}\n情绪弧线：${themeAnchor.arc || '平稳延展'}\n`
    : '';

  const prompt = `${contextText}
${mood.promptBlock ? `\n${mood.promptBlock}\n` : ''}${themeBlock}
## 当前正在播放的队列尾段（严禁重复以下任何曲目）
${queueSummary || '（队列即将见底）'}

${songSample || '（尚未同步曲库，请推荐网易云上真实存在且贴合此刻氛围的高口碑曲目）'}

## 本次任务：无感队列续播 (Endless Queue Refill)
当前电台队列余量不足。请顺着此刻时间（${time.dayOfWeek} ${time.timeStr} · ${time.slot}）、窗外天气与队列尾段的情绪弧线，挑选 **3~4 首**绝不重复的新曲目接续播放，并附一句简短内部氛围备注（vibeNote）。
${CANDIDATE_SELECTION_RULE}

只输出严格合法的 JSON，不要输出任何额外文字：
{
  "vibeNote": "一句话说明这批续播曲目的氛围走向",
  "tracks": [
    { "ref": "L07", "name": "歌名", "artist": "歌手", "reason": "一句话选曲理由" }
  ]
}`;

  const raw = await callModel(prompt, { effort: 'low' });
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
  station = null,
  taste,
  routines,
  moodRules,
  settings = {},
  recentPlays = [],
  shortTermContext = null,
  suppressWeather = undefined,
  memoryText = undefined,
  callModel = callAgy,
}) {
  const { contextText, time, activeHost, isEn, weatherSuppressed, quietActive } = buildSharedContext({
    host,
    weather,
    station,
    settings,
    taste,
    routines,
    moodRules,
    recentPlays,
    recentMessages: [],
    shortTermContext,
    suppressWeather,
    memoryText,
  });

  if (quietActive) {
    return {
      shouldShift: false,
      segmentType: 'silence',
      segmentTitle: '',
      parts: [],
      say: '',
      tracks: [],
      hostId: activeHost.id,
      hostName: activeHost.name,
    };
  }

  const weatherClauseEn = weatherSuppressed
    ? 'noting the turn of the hour gently without mentioning weather'
    : 'noting the turn of the hour and any weather/light shift naturally';
  const weatherClauseZh = weatherSuppressed
    ? '轻声报时并陪伴此刻音乐，本轮禁止提及天气'
    : '轻声报时并自然带过天色、日落或雨势变化';
  const lengthRule = isEn
    ? `- station_id / bridge: 1-2 warm English sentences (15-45 words) ${weatherClauseEn}. silence: parts [], say "".`
    : `- station_id / bridge：1~2 句自然中文（20~65 字），${weatherClauseZh}；silence：parts 返回 []，say 返回 ""。`;

  const prompt = `${contextText}

## 整点报时与天色播报 (Hourly Station ID · ${time.timeStr})
当前正在播放：${nowPlaying ? `${nowPlaying.name} - ${nowPlaying.artist}` : '空闲 / 刚播完'}

## 本次任务：轻声整点报时（只报时，不换歌）
刚刚进入新的整点（${time.timeStr} · ${time.slot}）。请决定是否开口报时（segmentType 只能是 "station_id" | "bridge" | "silence"）：
${lengthRule}

只输出严格合法的 JSON，不要输出任何额外文字：
{
  "segmentType": "station_id",
  "segmentTitle": "2-5词的整点时刻标题或空字符串",
  "parts": ["轻声报时", "可选第二句"],
  "say": "完整整点口播词，或 silence 时为空字符串"
}`;

  const raw = await callModel(prompt, { effort: 'low' });
  const parsed = extractJson(raw);
  const allowedHourly = new Set(['station_id', 'bridge', 'silence']);
  const candidateType = normalizeSegmentType(parsed.segmentType, 'station_id');
  const segmentType = allowedHourly.has(candidateType) ? candidateType : 'station_id';
  const rawSay = segmentType === 'silence' ? '' : cleanSpokenText(parsed.say || '');
  const parts = normalizeParts(parsed.parts, rawSay, segmentType, isEn);
  const say = segmentType === 'silence' ? '' : rawSay || joinSpeechParts(parts, isEn);

  if (segmentType === 'silence' || !parts.length || !say) {
    return {
      shouldShift: false,
      segmentType: 'silence',
      segmentTitle: '',
      parts: [],
      say: '',
      tracks: [],
      hostId: activeHost.id,
      hostName: activeHost.name,
    };
  }

  const segmentTitle =
    String(parsed.segmentTitle || parsed.title || '').trim() ||
    defaultSegmentTitle(time, isEn, segmentType);

  return {
    shouldShift: false,
    segmentType,
    segmentTitle,
    parts,
    say,
    tracks: [],
    hostId: activeHost.id,
    hostName: activeHost.name,
  };
}

module.exports = {
  callAgy,
  extractJson,
  PERSONA_PROMPTS,
  PERSONA_DOC_PATH,
  loadPersonaDoc,
  resolvePersonaId,
  resolveActiveHost,
  isEnglishPersona,
  cleanSpokenText,
  joinSpeechParts,
  normalizeParts,
  normalizeSegueStyle,
  stripAnchorSection,
  buildSharedContext,
  defaultSegmentTitle,
  analyzeRecentPacing,
  pickRandomLoreCue,
  buildFeatureContinuityBlock,
  DEFAULT_MOOD_QUADS,
  normalizeMoodQuads,
  describeMoodCoord,
  getTimeContext,
  distillTaste,
  generatePlanSlot,
  generateDailyPlan,
  openStation,
  chatWithDJ,
  generateTransition,
  generateBridge,
  retuneByMood,
  generateRefill,
  generateHourlyCheck,
};
