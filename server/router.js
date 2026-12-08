// Zero-latency local intent router for transport commands and speech-only DJ requests.

const NEXT_PATTERNS = /^(下一首|切歌|跳过|换一首|next|skip|next\s+track|next\s+song)[。！!？?\s]*$/i;
const PAUSE_PATTERNS = /^(暂停|先暂停|停一下|暂停播放|pause|stop)[。！!？?\s]*$/i;
const RESUME_PATTERNS = /^(继续|继续播放|恢复播放|播放|resume|play)[。！!？?\s]*$/i;
const VOL_UP_PATTERNS = /^(大声|大声点|大声一点|音量大|音量大点|调大音量|声音大点|louder|vol(?:ume)?\s*up)[。！!？?\s]*$/i;
const VOL_DOWN_PATTERNS = /^(小声|小声点|小声一点|音量小|音量小点|调小音量|声音小点|quieter|softer|vol(?:ume)?\s*down)[。！!？?\s]*$/i;

const SPEECH_ONLY_PATTERNS =
  /(不要换歌|别换歌|不换歌|不用换歌|只说话|介绍这首歌|介绍一下这首歌|介绍一下当前|介绍当前|介绍下当前|说说这首歌|聊聊这首歌|随便聊两句|随便说两句|测试声音|测试一下声音|测试.*声音|what'?s\s+playing|whats\s+playing|no\s*music|speech[\s-]*only|don'?t\s+change\s+(?:the\s+)?(?:song|track|music))/i;

const TRANSPORT_ACTIONS = new Set(['next', 'pause', 'resume', 'volume']);

function route(message) {
  const msg = String(message || '').trim();
  if (!msg) {
    return { action: 'dj', message: '', mode: 'music' };
  }

  if (NEXT_PATTERNS.test(msg)) return { action: 'next' };
  if (PAUSE_PATTERNS.test(msg)) return { action: 'pause' };
  if (RESUME_PATTERNS.test(msg)) return { action: 'resume' };
  if (VOL_UP_PATTERNS.test(msg)) return { action: 'volume', delta: 10 };
  if (VOL_DOWN_PATTERNS.test(msg)) return { action: 'volume', delta: -10 };

  if (SPEECH_ONLY_PATTERNS.test(msg)) {
    return { action: 'dj', message: msg, mode: 'speech-only' };
  }

  return { action: 'dj', message: msg, mode: 'music' };
}

function isTransportCommand(routed) {
  return Boolean(routed && TRANSPORT_ACTIONS.has(routed.action));
}

module.exports = {
  route,
  isTransportCommand,
};
