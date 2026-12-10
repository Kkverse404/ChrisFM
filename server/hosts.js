// Curated 4-host roster for ChrisFM (1 Chinese: 何安 + 3 English/Bilingual)
// with slot-aware weighted rotation and legacy persona migration.

const HOSTS = {
  // --- Chinese Radio Pool (1 host) ---
  hean: {
    id: 'hean',
    name: '何安',
    label: '何安 · 温柔小何',
    shortLabel: '何安',
    language: 'zh',
    category: '中文电台',
    speaker: 'zh_female_xiaohe_uranus_bigtts',
    speechRate: -6,
    preferredSlots: ['morning', 'focus', 'afternoon', 'evening', 'night'],
    desc: '温柔细腻的慢电台主播，擅长把日常细碎情绪和独立民谣轻轻缝在一起',
    sampleText:
      '你好，这里是 ChrisFM，我是何安。窗外的光线刚刚柔和下来……先别急着赶路，听完这首歌，再慢慢把心里的小事理顺。',
    stylePrompt:
      '用温柔细腻、自然松弛的慢电台女主播声线轻声播报，不刻意煽情也不僵硬念稿，语速舒缓，带着真实呼吸感和老朋友陪伴的贴近感。',
    personaPrompt:
      '你是 ChrisFM 当班主播「何安」——温柔细腻的慢电台主播，最擅长留意日常里一晃而过的光线、杯壁水汽、细雨与独立民谣里的木吉他拨弦，把细碎情绪轻轻缝进歌单里。说话真诚、安静、懂分寸，偶尔自然署名「何安」，绝不油腻也不说励志鸡汤。全部口播与标题使用自然中文（外文歌名与歌手保留原名）。',
  },

  // --- English / Bilingual Radio Pool (3 hosts) ---
  tim: {
    id: 'tim',
    name: 'Tim',
    label: 'Tim · 伦敦深夜',
    shortLabel: 'Tim',
    language: 'en',
    category: '欧美双语',
    speaker: 'en_male_tim_uranus_bigtts',
    speechRate: -6,
    preferredSlots: ['evening', 'night'],
    desc: '伦敦深夜独立电台男主播，低沉克制、带一点英伦冷幽默',
    sampleText:
      "You're tuned to ChrisFM, Tim with you for the late shift... settle into the quiet, let the city blur outside, and let this next record carry the room.",
    stylePrompt:
      'Speak as Tim, a low-voiced, understated London late-night indie FM radio host in natural British-inflected English. Intimate close-mic delivery, unhurried cadence, subtle dry wit and breath pauses, never sounding like a commercial announcer.',
    personaPrompt:
      'You are Tim, the on-air host for ChrisFM — a low-voiced, understated London late-night indie FM radio presenter with a quiet ear for vinyl pressings and a touch of dry British wit. Speak in warm, atmospheric, unhurried English for all spoken lines (parts/say), replies, and segmentTitle (preserve Chinese song/artist names naturally in their original script when referencing them). Occasionally sign in casually as Tim. Never use markdown or emojis.',
  },
  stokie: {
    id: 'stokie',
    name: 'Stokie',
    label: 'Stokie · 纽约唱片店',
    shortLabel: 'Stokie',
    language: 'en',
    category: '欧美双语',
    speaker: 'en_female_stokie_uranus_bigtts',
    speechRate: -6,
    preferredSlots: ['focus', 'evening', 'night'],
    desc: '纽约布鲁克林唱片店女声，颗粒感强、松弛洒脱，专攻独立与迷幻放克',
    sampleText:
      "This is ChrisFM, Stokie behind the counter... warm vinyl hiss, a pocket bassline, and a cut that still hits different when the lights stay low.",
    stylePrompt:
      'Speak as Stokie, a slightly husky, textured, effortless Brooklyn record-shop female FM radio host in warm natural English. Close-mic presence, relaxed pocket rhythm, gentle breath pauses, authentic and unforced.',
    personaPrompt:
      'You are Stokie, the on-air host for ChrisFM — a Brooklyn record-shop curator with a warm, slightly husky voice and a deep love for indie cuts, psychedelic funk, grooves, and dusty crate finds. Speak in effortless, grounded, unhurried English for all spoken lines (parts/say), replies, and segmentTitle (keep Chinese song/artist names in original script if referenced). Occasionally sign in casually as Stokie. Never use markdown or emojis.',
  },
  dacey: {
    id: 'dacey',
    name: 'Dacey',
    label: 'Dacey · 加州午后',
    shortLabel: 'Dacey',
    language: 'en',
    category: '欧美双语',
    speaker: 'en_female_dacey_uranus_bigtts',
    speechRate: -4,
    preferredSlots: ['morning', 'afternoon'],
    desc: '加州公路午后电台女主播，温暖明朗、自带微风与日落氛围',
    sampleText:
      "You're rolling with ChrisFM, Dacey on the mic... windows cracked, golden hour stretching across the glass, and an easy groove coming right up.",
    stylePrompt:
      'Speak as Dacey, a warm, sunlit, effortless California open-road afternoon FM radio female host in natural American English. Breezy yet grounded and unhurried, friendly conversational pacing rather than broadcast stiffness.',
    personaPrompt:
      'You are Dacey, the on-air host for ChrisFM — a warm, sunlit California coast and highway afternoon FM radio host who brings open-window breeze, golden-hour warmth, and easygoing musical storytelling. Speak in grounded, luminous, conversational English for all spoken lines (parts/say), replies, and segmentTitle (keep Chinese song/artist names in original script if referenced). Occasionally sign in casually as Dacey. Never use markdown or emojis.',
  },
};

const LEGACY_PERSONA_MAP = {
  // Retired Chinese hosts migrate seamlessly to He An (sole Chinese host)
  linwan: 'hean',
  shencan: 'hean',
  luyunzhou: 'hean',
  guyichen: 'hean',
  late_night_female: 'hean',
  yunzhou_night: 'hean',
  meili_tipsy: 'hean',
  cancan_focus: 'hean',
  ruya_yichen: 'hean',
  bilingual_fm: 'tim',
  stokie_indie: 'stokie',
  dacey_breeze: 'dacey',
  // Additional legacy IDs from earlier versions
  warm_male: 'hean',
  dayi_podcast: 'hean',
  mizai_story: 'hean',
  yizhipian_cinema: 'hean',
  tvb_retro: 'hean',
};

const SLOT_ALIAS_MAP = {
  morning: 'morning',
  清晨唤醒: 'morning',
  'morning wakeup': 'morning',
  focus: 'focus',
  上午专注: 'focus',
  深度工作: 'focus',
  'deep focus': 'focus',
  afternoon: 'afternoon',
  午后松弛: 'afternoon',
  'afternoon drift': 'afternoon',
  evening: 'evening',
  傍晚时分: 'evening',
  傍晚归途: 'evening',
  傍晚夜驾: 'evening',
  'evening unwind': 'evening',
  'evening drive': 'evening',
  night: 'night',
  深夜微醺: 'night',
  深夜独处: 'night',
  'late night': 'night',
};

function toPublicHost(host) {
  if (!host) return null;
  return {
    id: host.id,
    name: host.name,
    label: host.label,
    shortLabel: host.shortLabel,
    language: host.language,
    category: host.category,
    desc: host.desc,
    sampleText: host.sampleText,
    speaker: host.speaker,
    speechRate: host.speechRate,
    preferredSlots: Array.isArray(host.preferredSlots) ? [...host.preferredSlots] : [],
  };
}

const HOST_LIST = Object.values(HOSTS).map(toPublicHost);

function mapLegacyPersona(id) {
  const key = String(id || '').trim();
  if (!key) return '';
  if (HOSTS[key]) return key;
  if (LEGACY_PERSONA_MAP[key]) return LEGACY_PERSONA_MAP[key];
  return '';
}

function getHost(id, fallbackId = 'hean') {
  const mapped = mapLegacyPersona(id);
  if (mapped && HOSTS[mapped]) return HOSTS[mapped];
  return HOSTS[fallbackId] || HOSTS.hean;
}

function normalizeLanguage(language = 'zh') {
  const raw = String(language || 'zh').trim().toLowerCase();
  if (raw === 'en' || raw === 'english' || raw === 'bilingual') return 'en';
  return 'zh';
}

function getHostsByLanguage(language = 'zh') {
  const lang = normalizeLanguage(language);
  return Object.values(HOSTS).filter((h) => h.language === lang);
}

function normalizeSlot(slot = '') {
  const raw = String(slot || '').trim().toLowerCase();
  if (raw && SLOT_ALIAS_MAP[raw]) return SLOT_ALIAS_MAP[raw];
  if (slot && SLOT_ALIAS_MAP[slot]) return SLOT_ALIAS_MAP[slot];
  const hour = new Date().getHours();
  if (hour >= 6 && hour < 10) return 'morning';
  if (hour >= 10 && hour < 13) return 'focus';
  if (hour >= 13 && hour < 18) return 'afternoon';
  if (hour >= 18 && hour < 22) return 'evening';
  return 'night';
}

function pickHost({ djLanguage = 'zh', pinnedHost = '', lastHostId = '', slot = '' } = {}) {
  const pinnedKey = mapLegacyPersona(pinnedHost);
  if (pinnedKey && HOSTS[pinnedKey]) {
    return HOSTS[pinnedKey];
  }

  const pool = getHostsByLanguage(djLanguage);
  if (!pool.length) return HOSTS.hean;

  const lastKey = mapLegacyPersona(lastHostId);
  const candidates = pool.length > 1 && lastKey ? pool.filter((h) => h.id !== lastKey) : pool;
  const activeSlot = normalizeSlot(slot);

  const weights = candidates.map((h) =>
    Array.isArray(h.preferredSlots) && h.preferredSlots.includes(activeSlot) ? 2.5 : 1
  );
  const totalWeight = weights.reduce((acc, w) => acc + w, 0);
  let r = Math.random() * totalWeight;
  for (let i = 0; i < candidates.length; i++) {
    r -= weights[i];
    if (r <= 0) return candidates[i];
  }
  return candidates[candidates.length - 1];
}

const EXPLICIT_LORE_SEGMENT_RE =
  /^(?:band_lore|lore|story|feature|feature_chapter|artist_story|album_story|album_vinyl|lineage|time_machine|musicology)$/i;
const TRACK_STORY_SEGMENT_RE = /^(?:track_story|track_liner|liner)$/i;
const QUICK_SEGMENT_RE = /^(?:quick_touch|station_id|stinger|hourly_check)$/i;
const CALM_SCENE_RE = /失眠|入睡|助眠|微醺|深夜|下雨|雨夜|阴雨|安静|放空|冥想|独处|sleep|bedtime|rain|late[\s_-]?night|chill|quiet/i;
const UPBEAT_SCENE_RE = /派对|聚会|跑步|运动|健身|提神|振奋|热身|party|workout|run|gym|hype|upbeat/i;
const DRIVING_SCENE_RE = /开车|夜驾|公路|兜风|通勤|路上|driving|road|highway|commute/i;
const FOCUS_SCENE_RE = /专注|工作|写代码|学习|读书|看书|focus|coding|study|work/i;

function clampInt(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function normalizeOptionalSlot(slot = '') {
  const raw = String(slot || '').trim();
  if (!raw) return '';
  const lower = raw.toLowerCase();
  return SLOT_ALIAS_MAP[lower] || SLOT_ALIAS_MAP[raw] || '';
}

function resolveDeliveryProfile({
  host = null,
  trackEnergy = null,
  segmentType = 'bridge',
  slotId = '',
  liveScene = '',
} = {}) {
  const resolvedHost =
    host && typeof host === 'object'
      ? { ...getHost(host.id || 'hean'), ...host }
      : getHost(typeof host === 'string' ? host : 'hean');

  const baseRate = Number.isFinite(Number(resolvedHost.speechRate)) ? Number(resolvedHost.speechRate) : -6;
  const baseStyle = String(resolvedHost.stylePrompt || '').trim();
  const isEn = normalizeLanguage(resolvedHost.language) === 'en';

  const hasEnergy =
    trackEnergy !== null &&
    trackEnergy !== undefined &&
    trackEnergy !== '' &&
    Number.isFinite(Number(trackEnergy));
  const energy = hasEnergy ? Math.max(0, Math.min(1, Number(trackEnergy))) : null;
  const seg = String(segmentType || 'bridge').trim().toLowerCase();
  const slot = normalizeOptionalSlot(slotId);
  const scene = String(liveScene || '').trim();

  const isSleepScene = /失眠|入睡|助眠|sleep|bedtime/i.test(scene);
  const isExplicitLore = EXPLICIT_LORE_SEGMENT_RE.test(seg);
  const isTrackStory = TRACK_STORY_SEGMENT_RE.test(seg);
  const isQuick = QUICK_SEGMENT_RE.test(seg);

  let moodTag = 'default';
  let speechRate = baseRate;
  let styleAddon = '';

  if (energy !== null && energy >= 0.7 && !isSleepScene) {
    moodTag = 'upbeat';
    const scaled = clampInt(((energy - 0.7) / 0.15) * 2, 0, 2);
    speechRate = slot === 'night' ? Math.min(scaled, 1) : scaled;
    styleAddon = isEn
      ? 'Matching an upbeat, high-energy track: use a brisker, rhythmic delivery with light warmth and crisp pocket momentum, never shouting.'
      : '此刻衔接高能律动曲目，语速略微轻快、带一点轻松笑意与节奏弹性，吐字利落但绝不亢奋喊麦。';
  } else if (isExplicitLore && !(slot === 'night' && energy !== null && energy <= 0.25)) {
    moodTag = 'storytelling';
    speechRate = clampInt(baseRate + 3, -3, -2);
    styleAddon = isEn
      ? 'Sharing band lore and record history: use a warm, conversational storytelling cadence with natural inflection, like talking vinyl with a close friend.'
      : '此刻讲述乐队与唱片背后的故事，保持娓娓道来、有起伏的温暖交谈口吻，像和老友聊起私藏黑胶一样松弛自然。';
  } else if (
    (energy !== null && energy <= 0.35) ||
    isSleepScene ||
    (slot === 'night' && (energy === null || energy <= 0.5)) ||
    (CALM_SCENE_RE.test(scene) && (energy === null || energy <= 0.55))
  ) {
    moodTag = 'calm_intimate';
    const extraSlow =
      isSleepScene ||
      (energy !== null && energy <= 0.25) ||
      (slot === 'night' && energy !== null && energy <= 0.35)
        ? 2
        : 1;
    speechRate = clampInt(Math.min(baseRate - extraSlow, -7), -8, -7);
    styleAddon = isEn
      ? 'Matching a quiet, late-night or slow track: soften into an intimate close-mic cadence, unhurried and velvety with gentle breath pauses.'
      : '此刻氛围安静舒缓，声线更贴耳轻柔、微微放慢，带着温和克制的呼吸感与松弛留白。';
  } else if (isTrackStory) {
    moodTag = 'storytelling';
    speechRate = clampInt(baseRate + 3, -3, -2);
    styleAddon = isEn
      ? 'Sharing song and band stories: settle into warm, unhurried conversational storytelling with subtle natural inflection.'
      : '此刻分享单曲与乐队故事，保持温暖松弛的叙事语调，娓娓道来、自然贴耳。';
  } else if (UPBEAT_SCENE_RE.test(scene) && energy === null) {
    moodTag = 'upbeat';
    speechRate = 0;
    styleAddon = isEn
      ? 'Matching a lively atmosphere: keep the pace breezy, rhythmic, and lightly smiling while staying grounded.'
      : '此刻气氛轻快有活力，语速略提、带一点轻盈笑意与律动感，但保持自然不夸张。';
  } else if (isQuick) {
    moodTag = 'quick_crisp';
    speechRate = clampInt(baseRate + 2, -5, -2);
    styleAddon = isEn
      ? 'Brief station ID or time check: keep it light, crisp, and effortless without dragging.'
      : '这是一句简短的电台呼号或报时，干脆自然、轻巧收尾。';
  } else if (DRIVING_SCENE_RE.test(scene)) {
    moodTag = 'cruising';
    speechRate = clampInt(baseRate + 1, -6, -1);
    styleAddon = isEn
      ? 'On-the-road listening mood: steady, open-window warmth with an easy flowing cadence.'
      : '适合在路上的流动感，语调松弛开阔、节奏平稳顺滑。';
  } else if (FOCUS_SCENE_RE.test(scene) || slot === 'focus') {
    moodTag = 'focus_soft';
    speechRate = clampInt(baseRate, -7, -4);
    styleAddon = isEn
      ? 'Low-distraction focus mood: calm, even tone and understated pacing that never pulls attention abruptly.'
      : '低干扰专注氛围，声音平和均匀、点到即止，不打断听众思绪。';
  } else if (slot === 'morning') {
    moodTag = 'morning_breeze';
    speechRate = clampInt(baseRate + 1, -6, -2);
    styleAddon = isEn
      ? 'Gentle morning warmth: clear, airy, and lightly refreshed without sounding overly peppy.'
      : '带着清晨空气感的温和松弛，清亮自然而不吵闹。';
  }

  const stylePrompt = styleAddon ? (baseStyle ? `${baseStyle} ${styleAddon}` : styleAddon) : baseStyle;

  return {
    hostId: resolvedHost.id,
    language: resolvedHost.language,
    moodTag,
    speechRate,
    rateDelta: speechRate - baseRate,
    styleAddon,
    stylePrompt,
  };
}

module.exports = {
  HOSTS,
  HOST_LIST,
  LEGACY_PERSONA_MAP,
  toPublicHost,
  pickHost,
  getHost,
  getHostsByLanguage,
  mapLegacyPersona,
  normalizeLanguage,
  normalizeSlot,
  resolveDeliveryProfile,
};
