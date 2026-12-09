/**
 * [INPUT]: 依赖本地时钟 Date
 * [OUTPUT]: 提供 SLOT_DEFS / slotAt / getSlotById / parseMinutes / totalSlotHours
 * [POS]: 24 小时无缝 5 档电台时段唯一真相源，供 brain、hosts、plan-service 与前端共享读取
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

const SLOT_DEFS = [
  {
    id: 'morning',
    start: '06:00',
    end: '10:00',
    startHour: 6,
    endHour: 10,
    title: '清晨唤醒',
    titleEn: 'Morning Wakeup',
    defaultVibe: '克制松弛、带晨光空气感的独立流行、民谣或轻爵士',
  },
  {
    id: 'focus',
    start: '10:00',
    end: '13:00',
    startHour: 10,
    endHour: 13,
    title: '上午专注',
    titleEn: 'Deep Focus',
    defaultVibe: '低干扰、脉动稳定的器乐、氛围电子与清透节拍',
  },
  {
    id: 'afternoon',
    start: '13:00',
    end: '18:00',
    startHour: 13,
    endHour: 18,
    title: '午后松弛',
    titleEn: 'Afternoon Drift',
    defaultVibe: '带呼吸感的午后律动、独立流行、复古灵魂与木吉他',
  },
  {
    id: 'evening',
    start: '18:00',
    end: '22:00',
    startHour: 18,
    endHour: 22,
    title: '傍晚时分',
    titleEn: 'Evening Unwind',
    defaultVibe: '日落之后的城市松弛律动、City Pop、独立流行与渐入夜色的情绪过渡',
  },
  {
    id: 'night',
    start: '22:00',
    end: '06:00',
    startHour: 22,
    endHour: 6,
    title: '深夜微醺',
    titleEn: 'Late Night',
    defaultVibe: '贴耳低频、微醺爵士、独立慢歌与深夜留白',
  },
];

function parseMinutes(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
  if (!m) return 0;
  return Number(m[1]) * 60 + Number(m[2]);
}

function slotAt(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const mins = d.getHours() * 60 + d.getMinutes();
  for (const def of SLOT_DEFS) {
    const startMin = parseMinutes(def.start);
    const endMin = parseMinutes(def.end);
    if (startMin < endMin) {
      if (mins >= startMin && mins < endMin) return def;
    } else {
      // Overnight wrap (22:00 -> 06:00)
      if (mins >= startMin || mins < endMin) return def;
    }
  }
  return SLOT_DEFS[SLOT_DEFS.length - 1];
}

function getSlotById(id) {
  const key = String(id || '').trim().toLowerCase();
  return SLOT_DEFS.find((s) => s.id === key) || null;
}

function totalSlotHours() {
  let mins = 0;
  for (const def of SLOT_DEFS) {
    const s = parseMinutes(def.start);
    const e = parseMinutes(def.end);
    mins += e > s ? e - s : 24 * 60 - s + e;
  }
  return mins / 60;
}

module.exports = {
  SLOT_DEFS,
  parseMinutes,
  slotAt,
  getSlotById,
  totalSlotHours,
};
