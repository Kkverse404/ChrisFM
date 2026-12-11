/**
 * [INPUT]: 依赖 Node child_process/events/fs/path 与系统 ffmpeg，接收 server/broadcast.js 调度的本地音频/TTS 文件路径
 * [OUTPUT]: 提供 LiveAudioMixer / createLiveMixer / defaultMixer / probeFfmpeg / findMp3FrameSyncOffset 及 20ms 实时 PCM 混音、侧链压低与 /api/live/stream.mp3 连续流推送
 * [POS]: 公网共享电台（fm.kverse.cc）服务端单流混音母线，将音乐与主播人声压合为单一音频流供全端（含 iOS 锁屏）收听
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { spawn, spawnSync } = require('child_process');

const SAMPLE_RATE = 44100;
const CHANNELS = 2;
const BYTES_PER_SAMPLE = 2;
const FRAME_MS = 20;
const FRAME_SAMPLES = Math.round((SAMPLE_RATE * FRAME_MS) / 1000); // 882 samples/channel
const FRAME_TOTAL_SAMPLES = FRAME_SAMPLES * CHANNELS; // 1764 int16 samples
const FRAME_BYTES = FRAME_TOTAL_SAMPLES * BYTES_PER_SAMPLE; // 3528 bytes

const DEFAULT_BITRATE_KBPS = 160;
const DEFAULT_DUCK_RATIO = 0.30;
const MIN_DYNAMIC_DUCK_RATIO = 0.18;
const MAX_DYNAMIC_DUCK_RATIO = 0.36;
const DUCK_IN_MS = 650;
const DUCK_OUT_MS = 900;
const DUCK_LOOKAHEAD_MS = 260;
const VOICE_PART_GAP_MS = 500;
const CROSSFADE_MS = 600;
const SKIP_FADEOUT_MS = 200;
const DEFAULT_RING_BUFFER_BYTES = 48 * 1024;
const DEFAULT_BURST_BYTES = 24 * 1024;
const HIGH_WATER_PCM_BYTES = FRAME_BYTES * 75; // ~1.5s buffered PCM
const LOW_WATER_PCM_BYTES = FRAME_BYTES * 35; // ~0.7s resume mark
const MAX_CATCHUP_FRAMES = 3;
const CRASH_WINDOW_MS = 30 * 1000;
const MAX_CRASHES_IN_WINDOW = 3;

const probeCache = new Map();

function clamp(val, lo, hi) {
  const n = Number(val);
  if (!Number.isFinite(n)) return lo;
  return Math.max(lo, Math.min(hi, n));
}

function resolveBitrateKbps(explicit) {
  const raw = explicit !== undefined ? explicit : process.env.CHRISFM_MIXER_BITRATE_KBPS;
  const parsed = Number(raw);
  if (Number.isFinite(parsed) && parsed > 0) {
    return Math.round(clamp(parsed, 96, 256));
  }
  return DEFAULT_BITRATE_KBPS;
}

function isLiveMixerEnvDisabled() {
  const raw = String(process.env.CHRISFM_LIVE_MIXER || 'auto')
    .trim()
    .toLowerCase();
  return raw === '0' || raw === 'off' || raw === 'false' || raw === 'disabled';
}

function isTestBackgroundDisabled() {
  return process.env.NODE_ENV === 'test' || process.env.CHRISFM_DISABLE_BACKGROUND === '1';
}

function probeFfmpeg(ffmpegPath = process.env.FFMPEG_PATH || 'ffmpeg') {
  const bin = String(ffmpegPath || 'ffmpeg').trim() || 'ffmpeg';
  if (probeCache.has(bin)) return probeCache.get(bin);
  try {
    const res = spawnSync(bin, ['-version'], {
      timeout: 2500,
      encoding: 'utf8',
      windowsHide: true,
    });
    const ok = Boolean(!res.error && res.status === 0);
    const firstLine = String(res.stdout || '').split(/\r?\n/)[0] || '';
    const info = { available: ok, version: firstLine.trim(), path: bin };
    probeCache.set(bin, info);
    return info;
  } catch {
    const info = { available: false, version: '', path: bin };
    probeCache.set(bin, info);
    return info;
  }
}

function resetProbeCacheForTest() {
  probeCache.clear();
}

function killChildSafe(proc) {
  if (!proc || proc.killed) return;
  try {
    proc.kill('SIGTERM');
  } catch {
    // ignore
  }
  const timer = setTimeout(() => {
    try {
      if (proc.exitCode === null && proc.signalCode === null) {
        proc.kill('SIGKILL');
      }
    } catch {
      // ignore
    }
  }, 500);
  if (typeof timer.unref === 'function') timer.unref();
}

const MPEG1_L3_BITRATES = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
const MPEG1_SAMPLE_RATES = [44100, 48000, 32000, 0];

function isValidMp3HeaderAt(buf, offset) {
  if (offset < 0 || offset + 4 > buf.length) return false;
  if (buf[offset] !== 0xff) return false;
  const b1 = buf[offset + 1];
  const b2 = buf[offset + 2];
  // 11-bit sync, valid version (!=01), valid layer (!=00), bitrate not free (0x00) or bad (0x0F), sampleRate != reserved (0x03)
  return (
    (b1 & 0xe0) === 0xe0 &&
    (b1 & 0x18) !== 0x08 &&
    (b1 & 0x06) !== 0x00 &&
    (b2 & 0xf0) !== 0x00 &&
    (b2 & 0xf0) !== 0xf0 &&
    (b2 & 0x0c) !== 0x0c
  );
}

/**
 * Locate first valid MPEG audio frame sync header so mid-stream joiners
 * decode cleanly without initial frame garbage.
 */
function findMp3FrameSyncOffset(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return 0;
  let fallbackOffset = -1;
  for (let i = 0; i <= buf.length - 4; i += 1) {
    if (!isValidMp3HeaderAt(buf, i)) continue;
    if (fallbackOffset < 0) fallbackOffset = i;
    const b1 = buf[i + 1];
    const b2 = buf[i + 2];
    const isMpeg1L3 = (b1 & 0x18) === 0x18 && (b1 & 0x06) === 0x02;
    if (isMpeg1L3) {
      const br = MPEG1_L3_BITRATES[(b2 >> 4) & 0x0f];
      const sr = MPEG1_SAMPLE_RATES[(b2 >> 2) & 0x03];
      const pad = (b2 >> 1) & 0x01;
      if (br > 0 && sr > 0) {
        const frameLen = Math.floor((144000 * br) / sr) + pad;
        if (frameLen >= 24 && i + frameLen + 4 <= buf.length) {
          if (isValidMp3HeaderAt(buf, i + frameLen)) return i;
          continue;
        }
      }
    }
    return i;
  }
  return fallbackOffset >= 0 ? fallbackOffset : 0;
}

function softLimitSample(s) {
  const a = Math.abs(s);
  if (a <= 0.90) return s;
  const limited = 0.90 + 0.10 * Math.tanh((a - 0.90) / 0.10);
  return s < 0 ? -limited : limited;
}

class PcmDecoderSlot {
  constructor({ stream, kill = null, filePath = '', meta = {} }) {
    this.stream = stream;
    this._killFn = typeof kill === 'function' ? kill : null;
    this.filePath = String(filePath || '');
    this.meta = meta || {};
    this.chunks = [];
    this.bufferedBytes = 0;
    this.ended = false;
    this.errored = false;
    this.destroyed = false;
    this._pausedForBackpressure = false;
    this.bytesReadTotal = 0;

    if (stream && typeof stream.on === 'function') {
      stream.on('data', (chunk) => {
        if (this.destroyed || !chunk || !chunk.length) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        this.chunks.push(buf);
        this.bufferedBytes += buf.length;
        if (!this._pausedForBackpressure && this.bufferedBytes >= HIGH_WATER_PCM_BYTES) {
          this._pausedForBackpressure = true;
          try {
            if (typeof stream.pause === 'function') stream.pause();
          } catch {}
        }
      });
      stream.on('end', () => {
        this.ended = true;
      });
      stream.on('close', () => {
        this.ended = true;
      });
      stream.on('error', () => {
        this.errored = true;
        this.ended = true;
      });
    } else {
      this.ended = true;
    }
  }

  hasFullFrameOrEof(frameBytes = FRAME_BYTES) {
    return this.bufferedBytes >= frameBytes || this.ended;
  }

  readFrame(targetBuf, frameBytes = FRAME_BYTES) {
    if (this.destroyed) {
      targetBuf.fill(0, 0, frameBytes);
      return { bytesRead: 0, eof: true };
    }
    if (this.bufferedBytes === 0) {
      targetBuf.fill(0, 0, frameBytes);
      return { bytesRead: 0, eof: this.ended };
    }
    let copied = 0;
    while (copied < frameBytes && this.chunks.length > 0) {
      const head = this.chunks[0];
      const need = frameBytes - copied;
      if (head.length <= need) {
        head.copy(targetBuf, copied, 0, head.length);
        copied += head.length;
        this.chunks.shift();
      } else {
        head.copy(targetBuf, copied, 0, need);
        this.chunks[0] = head.subarray(need);
        copied += need;
      }
    }
    this.bufferedBytes = Math.max(0, this.bufferedBytes - copied);
    this.bytesReadTotal += copied;
    if (copied < frameBytes) {
      targetBuf.fill(0, copied, frameBytes);
    }
    if (this._pausedForBackpressure && this.bufferedBytes <= LOW_WATER_PCM_BYTES && !this.ended && !this.destroyed) {
      this._pausedForBackpressure = false;
      try {
        if (this.stream && typeof this.stream.resume === 'function') this.stream.resume();
      } catch {}
    }
    const eof = Boolean(this.ended && this.bufferedBytes === 0);
    return { bytesRead: copied, eof };
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.ended = true;
    this.chunks = [];
    this.bufferedBytes = 0;
    try {
      if (this.stream && typeof this.stream.destroy === 'function') this.stream.destroy();
    } catch {}
    if (this._killFn) {
      try {
        this._killFn();
      } catch {}
      this._killFn = null;
    }
  }
}

class LiveAudioMixer extends EventEmitter {
  constructor(options = {}) {
    super();
    this.ffmpegPath = String(options.ffmpegPath || process.env.FFMPEG_PATH || 'ffmpeg').trim() || 'ffmpeg';
    this.bitrateKbps = resolveBitrateKbps(options.bitrateKbps);
    this.ringBufferBytes = Math.max(8192, Number(options.ringBufferBytes) || DEFAULT_RING_BUFFER_BYTES);
    this.burstBytes = Math.max(4096, Math.min(this.ringBufferBytes, Number(options.burstBytes) || DEFAULT_BURST_BYTES));
    this.maxClients = Math.max(1, Number(options.maxClients) || 60);
    this.maxClientsPerIp = Math.max(1, Number(options.maxClientsPerIp) || 4);
    this.clientHighWaterBytes = Math.max(64 * 1024, Number(options.clientHighWaterBytes) || 512 * 1024);
    this.probeDisconnectGraceMs = Math.max(0, Number(options.probeDisconnectGraceMs ?? 1500));

    this._musicPcmFactory = typeof options.musicPcmFactory === 'function' ? options.musicPcmFactory : null;
    this._voicePcmFactory = typeof options.voicePcmFactory === 'function' ? options.voicePcmFactory : null;
    this._encoderFactory = typeof options.encoderFactory === 'function' ? options.encoderFactory : null;
    this._nowFn = typeof options.nowFn === 'function' ? options.nowFn : () => Date.now();
    this._hrtimeNsFn = typeof options.hrtimeNsFn === 'function' ? options.hrtimeNsFn : () => process.hrtime.bigint();
    this._manualTick = Boolean(options.manualTick);

    if (typeof options.onTrackEnded === 'function') this.on('track-ended', options.onTrackEnded);
    if (typeof options.onVoiceStart === 'function') this.on('voice-start', options.onVoiceStart);
    if (typeof options.onVoiceEnd === 'function') this.on('voice-end', options.onVoiceEnd);
    if (typeof options.onClientCountChange === 'function') this.on('clients-changed', options.onClientCountChange);
    if (typeof options.onFatalFallback === 'function') this.on('fatal-fallback', options.onFatalFallback);

    this.destroyed = false;
    this.healthy = true;
    this.fallbackReason = '';
    this.idle = false;
    this.paused = false;
    this.streamEpoch = 1;
    this.emittedBytes = 0;

    // Mix balance (controlled by admin musicVolume/djVolume settings)
    this.musicBaseGain = 0.88;
    this.voiceBaseGain = 1.0;

    // Track state
    this.currentTrack = null; // { trackId, filePath, durationSec, baseOffsetSec, framesDecoded, eofEmitted }
    this.musicSlot = null;
    this.fadeOutSlot = null;
    this.fadeOutTotalFrames = 0;
    this.fadeOutRemainingFrames = 0;
    this.fadeInTotalFrames = 0;
    this.fadeInElapsedFrames = 0;
    this.pauseFadeTotalFrames = 0;
    this.pauseFadeRemainingFrames = 0;

    // Voice queue & lookahead sidechain ducking state
    this.voiceQueue = [];
    this.activeVoice = null; // { id, filePaths, partIdx, gapMs, gapFramesLeft, started, onStart, onEnd, slot }
    this.duckLookaheadFrames = 0;
    this.currentDuckGain = 1.0;
    this.musicRmsEma = 0.16;

    // Reusable scratch PCM frame buffers
    this._musicFrameBuf = Buffer.alloc(FRAME_BYTES);
    this._fadeFrameBuf = Buffer.alloc(FRAME_BYTES);
    this._voiceFrameBuf = Buffer.alloc(FRAME_BYTES);
    this._mixOutBuf = Buffer.alloc(FRAME_BYTES);

    // Encoder & encoded MP3 ring buffer
    this.encoder = null;
    this._encoderRestartTimer = null;
    this._encoderCrashTimestamps = [];
    this._ringChunks = [];
    this._ringBytes = 0;

    // Connected HTTP stream clients
    this._clients = new Map();
    this._clientSeq = 0;

    // 20ms hrtime pacer
    this._pacerTimer = null;
    this._nextFrameNs = 0n;
  }

  isEnabled() {
    if (isLiveMixerEnvDisabled()) return false;
    if (this._encoderFactory) return true;
    if (isTestBackgroundDisabled()) return false;
    return true;
  }

  isAvailable() {
    if (this.destroyed || !this.healthy || !this.isEnabled()) return false;
    if (this._encoderFactory) return true;
    return probeFfmpeg(this.ffmpegPath).available;
  }

  setMixBalance({ musicVolume = 80, djVolume = 92 } = {}) {
    const mPct = clamp(musicVolume, 0, 100);
    const dPct = clamp(djVolume, 0, 100);
    // Keep music comfortably balanced under voice without clipping
    this.musicBaseGain = clamp(0.15 + (mPct / 100) * 0.85, 0.15, 1.0);
    this.voiceBaseGain = clamp(0.35 + (dPct / 100) * 0.80, 0.35, 1.15);
  }

  _spawnMusicDecoder({ trackId, filePath, offsetSec = 0 }) {
    if (this._musicPcmFactory) {
      const created = this._musicPcmFactory({ trackId, filePath, offsetSec });
      const stream = created && created.stream ? created.stream : created;
      const kill = created && typeof created.kill === 'function' ? created.kill : null;
      return new PcmDecoderSlot({ stream, kill, filePath, meta: { trackId } });
    }
    const args = ['-hide_banner', '-loglevel', 'error', '-nostdin'];
    if (offsetSec > 0.05) {
      args.push('-ss', Number(offsetSec).toFixed(2));
    }
    args.push(
      '-i',
      filePath,
      '-vn',
      '-f',
      's16le',
      '-ac',
      String(CHANNELS),
      '-ar',
      String(SAMPLE_RATE),
      'pipe:1'
    );
    const proc = spawn(this.ffmpegPath, args, {
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    proc.on('error', () => {});
    return new PcmDecoderSlot({
      stream: proc.stdout,
      kill: () => killChildSafe(proc),
      filePath,
      meta: { trackId },
    });
  }

  _spawnVoiceDecoder({ id, filePath }) {
    if (this._voicePcmFactory) {
      const created = this._voicePcmFactory({ id, filePath });
      const stream = created && created.stream ? created.stream : created;
      const kill = created && typeof created.kill === 'function' ? created.kill : null;
      return new PcmDecoderSlot({ stream, kill, filePath, meta: { id } });
    }
    const args = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-nostdin',
      '-i',
      filePath,
      '-vn',
      '-af',
      'highpass=f=80',
      '-f',
      's16le',
      '-ac',
      String(CHANNELS),
      '-ar',
      String(SAMPLE_RATE),
      'pipe:1',
    ];
    const proc = spawn(this.ffmpegPath, args, {
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    proc.on('error', () => {});
    return new PcmDecoderSlot({
      stream: proc.stdout,
      kill: () => killChildSafe(proc),
      filePath,
      meta: { id },
    });
  }

  _ensureEncoder() {
    if (this.destroyed || this.idle || !this.isAvailable()) return null;
    if (this.encoder && !this.encoder.dead) return this.encoder;
    if (this._encoderRestartTimer) return null;

    let encObj;
    if (this._encoderFactory) {
      const created = this._encoderFactory({
        bitrateKbps: this.bitrateKbps,
        sampleRate: SAMPLE_RATE,
        channels: CHANNELS,
      });
      encObj = {
        stdin: created.stdin,
        stdout: created.stdout,
        kill: typeof created.kill === 'function' ? created.kill : () => {},
        dead: false,
        intentionalStop: false,
      };
      if (typeof created.onExit === 'function') {
        created.onExit((code) => this._handleEncoderExit(encObj, code));
      } else if (created.stdout && typeof created.stdout.on === 'function') {
        created.stdout.on('close', () => this._handleEncoderExit(encObj, 1));
      }
    } else {
      const args = [
        '-hide_banner',
        '-loglevel',
        'error',
        '-nostdin',
        '-f',
        's16le',
        '-ar',
        String(SAMPLE_RATE),
        '-ac',
        String(CHANNELS),
        '-i',
        'pipe:0',
        '-c:a',
        'libmp3lame',
        '-b:a',
        `${this.bitrateKbps}k`,
        '-reservoir',
        '0',
        '-write_xing',
        '0',
        '-id3v2_version',
        '0',
        '-f',
        'mp3',
        'pipe:1',
      ];
      const proc = spawn(this.ffmpegPath, args, {
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true,
      });
      encObj = {
        stdin: proc.stdin,
        stdout: proc.stdout,
        kill: () => killChildSafe(proc),
        dead: false,
        intentionalStop: false,
      };
      proc.on('error', () => this._handleEncoderExit(encObj, 1));
      proc.on('exit', (code) => this._handleEncoderExit(encObj, code));
    }

    if (encObj.stdin && typeof encObj.stdin.on === 'function') {
      encObj.stdin.on('error', () => {});
    }
    if (encObj.stdout && typeof encObj.stdout.on === 'function') {
      encObj.stdout.on('data', (chunk) => {
        if (encObj !== this.encoder || this.destroyed) return;
        this._onEncodedMp3Chunk(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      encObj.stdout.on('error', () => {});
    }

    this.encoder = encObj;
    return encObj;
  }

  _stopEncoder() {
    if (this._encoderRestartTimer) {
      clearTimeout(this._encoderRestartTimer);
      this._encoderRestartTimer = null;
    }
    const enc = this.encoder;
    this.encoder = null;
    if (!enc) return;
    enc.intentionalStop = true;
    enc.dead = true;
    try {
      if (enc.stdin && typeof enc.stdin.end === 'function') enc.stdin.end();
    } catch {}
    try {
      enc.kill();
    } catch {}
  }

  _handleEncoderExit(encObj, _code) {
    if (!encObj || encObj.dead) return;
    encObj.dead = true;
    if (encObj === this.encoder) {
      this.encoder = null;
    }
    if (encObj.intentionalStop || this.destroyed || this.idle) return;

    const now = this._nowFn();
    this._encoderCrashTimestamps.push(now);
    this._encoderCrashTimestamps = this._encoderCrashTimestamps.filter((ts) => now - ts <= CRASH_WINDOW_MS);

    if (this._encoderCrashTimestamps.length >= MAX_CRASHES_IN_WINDOW) {
      this.healthy = false;
      this.fallbackReason = 'ENCODER_CRASH_LOOP';
      this._stopPacer();
      this._closeAllClients();
      this.emit('fatal-fallback', this.fallbackReason);
      return;
    }

    if (!this._manualTick && !this._encoderRestartTimer) {
      this._encoderRestartTimer = setTimeout(() => {
        this._encoderRestartTimer = null;
        if (!this.destroyed && !this.idle && this.healthy) {
          this._ensureEncoder();
        }
      }, 500);
      if (typeof this._encoderRestartTimer.unref === 'function') this._encoderRestartTimer.unref();
    }
  }

  _clearRingBuffer() {
    this._ringChunks = [];
    this._ringBytes = 0;
  }

  _appendRingBuffer(chunk) {
    if (!chunk || !chunk.length) return;
    this._ringChunks.push(chunk);
    this._ringBytes += chunk.length;
    while (this._ringBytes > this.ringBufferBytes && this._ringChunks.length > 1) {
      const overflow = this._ringBytes - this.ringBufferBytes;
      const head = this._ringChunks[0];
      if (head.length <= overflow) {
        this._ringChunks.shift();
        this._ringBytes -= head.length;
      } else {
        this._ringChunks[0] = head.subarray(overflow);
        this._ringBytes -= overflow;
      }
    }
  }

  _buildAlignedBurst(maxBytes = this.burstBytes) {
    if (this._ringBytes <= 0 || !this._ringChunks.length) return null;
    const all = Buffer.concat(this._ringChunks, this._ringBytes);
    const startIdx = Math.max(0, all.length - maxBytes);
    const tail = startIdx > 0 ? all.subarray(startIdx) : all;
    const syncOff = findMp3FrameSyncOffset(tail);
    const aligned = syncOff > 0 && syncOff < tail.length ? tail.subarray(syncOff) : tail;
    return aligned.length ? aligned : null;
  }

  _onEncodedMp3Chunk(chunk) {
    if (!chunk || !chunk.length || this.destroyed) return;
    this.emittedBytes += chunk.length;
    this._appendRingBuffer(chunk);

    for (const [clientId, client] of this._clients.entries()) {
      const res = client.res;
      if (!res || res.destroyed || res.writableEnded) {
        this._removeClient(clientId);
        continue;
      }
      if (Number(res.writableLength || 0) > this.clientHighWaterBytes) {
        // Drop severely stalled client so one wedged socket never stalls global stream
        try {
          res.end();
        } catch {}
        this._removeClient(clientId);
        continue;
      }
      try {
        res.write(chunk);
      } catch {
        this._removeClient(clientId);
      }
    }
  }

  _ensurePacer() {
    if (this._manualTick || this.destroyed || this.idle || !this.isAvailable()) return;
    if (this._pacerTimer) return;
    this._nextFrameNs = this._hrtimeNsFn();
    const frameNs = BigInt(FRAME_MS) * 1_000_000n;

    const loop = () => {
      this._pacerTimer = null;
      if (this.destroyed || this.idle || !this.isAvailable()) return;
      const nowNs = this._hrtimeNsFn();
      let ran = 0;
      while (nowNs >= this._nextFrameNs && ran < MAX_CATCHUP_FRAMES) {
        this.tickOnce();
        this._nextFrameNs += frameNs;
        ran += 1;
      }
      if (nowNs - this._nextFrameNs > frameNs * 5n) {
        this._nextFrameNs = nowNs + frameNs;
      }
      const delayMs = Math.max(1, Number((this._nextFrameNs - this._hrtimeNsFn()) / 1_000_000n));
      this._pacerTimer = setTimeout(loop, delayMs);
      if (typeof this._pacerTimer.unref === 'function') this._pacerTimer.unref();
    };

    this._pacerTimer = setTimeout(loop, FRAME_MS);
    if (typeof this._pacerTimer.unref === 'function') this._pacerTimer.unref();
  }

  _stopPacer() {
    if (this._pacerTimer) {
      clearTimeout(this._pacerTimer);
      this._pacerTimer = null;
    }
  }

  setTrack({ trackId, filePath, offsetSec = 0, durationSec = 0, crossfade = false, manual = false } = {}) {
    if (this.destroyed || !this.isAvailable()) return false;
    const cleanPath = String(filePath || '').trim();
    if (!cleanPath) return false;
    if (!this._musicPcmFactory) {
      try {
        if (!fs.existsSync(cleanPath)) return false;
      } catch {
        return false;
      }
    }

    const safeOffset = Math.max(0, Number(offsetSec) || 0);
    const safeDur = Math.max(0, Number(durationSec) || 0);
    const prevSlot = this.musicSlot;
    this.musicSlot = null;

    if (this.fadeOutSlot) {
      this.fadeOutSlot.destroy();
      this.fadeOutSlot = null;
      this.fadeOutTotalFrames = 0;
      this.fadeOutRemainingFrames = 0;
    }

    if (prevSlot && !prevSlot.destroyed && !prevSlot.ended) {
      if (manual) {
        const frames = Math.max(1, Math.round(SKIP_FADEOUT_MS / FRAME_MS));
        this.fadeOutSlot = prevSlot;
        this.fadeOutTotalFrames = frames;
        this.fadeOutRemainingFrames = frames;
      } else if (crossfade) {
        const frames = Math.max(1, Math.round(CROSSFADE_MS / FRAME_MS));
        this.fadeOutSlot = prevSlot;
        this.fadeOutTotalFrames = frames;
        this.fadeOutRemainingFrames = frames;
      } else {
        prevSlot.destroy();
      }
    } else if (prevSlot) {
      prevSlot.destroy();
    }

    this.currentTrack = {
      trackId: String(trackId ?? ''),
      filePath: cleanPath,
      durationSec: safeDur,
      baseOffsetSec: safeOffset,
      framesDecoded: 0,
      eofEmitted: false,
    };
    this.musicSlot = this._spawnMusicDecoder({
      trackId: this.currentTrack.trackId,
      filePath: cleanPath,
      offsetSec: safeOffset,
    });
    this.fadeInTotalFrames = crossfade ? Math.max(1, Math.round(CROSSFADE_MS / FRAME_MS)) : 4;
    this.fadeInElapsedFrames = 0;
    this.paused = false;
    this.pauseFadeTotalFrames = 0;
    this.pauseFadeRemainingFrames = 0;
    this.idle = false;

    if (manual) {
      this._clearRingBuffer();
      this.streamEpoch += 1;
    }

    this._ensureEncoder();
    this._ensurePacer();
    return true;
  }

  seekTrack(offsetSec = 0) {
    if (!this.currentTrack || this.destroyed || !this.isAvailable()) return false;
    const safeOffset = Math.max(0, Number(offsetSec) || 0);
    if (this.fadeOutSlot) {
      this.fadeOutSlot.destroy();
      this.fadeOutSlot = null;
      this.fadeOutTotalFrames = 0;
      this.fadeOutRemainingFrames = 0;
    }
    if (this.musicSlot) {
      this.musicSlot.destroy();
      this.musicSlot = null;
    }
    this.currentTrack.baseOffsetSec = safeOffset;
    this.currentTrack.framesDecoded = 0;
    this.currentTrack.eofEmitted = false;
    this.musicSlot = this._spawnMusicDecoder({
      trackId: this.currentTrack.trackId,
      filePath: this.currentTrack.filePath,
      offsetSec: safeOffset,
    });
    this.fadeInTotalFrames = 4;
    this.fadeInElapsedFrames = 0;
    this._clearRingBuffer();
    this.streamEpoch += 1;
    if (!this.paused && !this.idle) {
      this._ensureEncoder();
      this._ensurePacer();
    }
    return true;
  }

  enqueueVoice({ id = '', filePaths = [], gapMs = VOICE_PART_GAP_MS, replace = false, onStart = null, onEnd = null } = {}) {
    if (this.destroyed || !this.isAvailable()) return false;
    const validPaths = (Array.isArray(filePaths) ? filePaths : [])
      .map((p) => String(p || '').trim())
      .filter((p) => {
        if (!p) return false;
        if (this._voicePcmFactory) return true;
        try {
          return fs.existsSync(p);
        } catch {
          return false;
        }
      });
    if (!validPaths.length) return false;

    if (replace) {
      this.clearVoice();
    }
    while (this.voiceQueue.length >= 4) {
      this.voiceQueue.shift();
    }

    const parsedGap = Number(gapMs);
    const entry = {
      id: String(id || `voice_${this._nowFn()}`),
      filePaths: validPaths,
      gapMs: Number.isFinite(parsedGap) ? Math.max(0, parsedGap) : VOICE_PART_GAP_MS,
      onStart: typeof onStart === 'function' ? onStart : null,
      onEnd: typeof onEnd === 'function' ? onEnd : null,
    };
    this.voiceQueue.push(entry);

    if (!this.activeVoice && this.duckLookaheadFrames <= 0) {
      this.duckLookaheadFrames = Math.max(1, Math.round(DUCK_LOOKAHEAD_MS / FRAME_MS));
    }

    if (!this.idle) {
      this._ensureEncoder();
      this._ensurePacer();
    }
    return true;
  }

  clearVoice() {
    if (this.activeVoice?.slot) {
      this.activeVoice.slot.destroy();
    }
    this.activeVoice = null;
    this.voiceQueue = [];
    this.duckLookaheadFrames = 0;
  }

  fadeOutTrack() {
    if (this.destroyed || !this.musicSlot) return;
    if (this.fadeOutSlot) {
      this.fadeOutSlot.destroy();
    }
    this.fadeOutSlot = this.musicSlot;
    this.musicSlot = null;
    this.fadeOutTotalFrames = Math.max(1, Math.round(SKIP_FADEOUT_MS / FRAME_MS));
    this.fadeOutRemainingFrames = this.fadeOutTotalFrames;
    this._clearRingBuffer();
    this.streamEpoch += 1;
  }

  pause() {
    if (this.destroyed || this.paused) return;
    this.paused = true;
    this.pauseFadeTotalFrames = Math.max(1, Math.round(SKIP_FADEOUT_MS / FRAME_MS));
    this.pauseFadeRemainingFrames = this.pauseFadeTotalFrames;
    this.streamEpoch += 1;
  }

  resume() {
    if (this.destroyed || !this.isAvailable()) return;
    this.idle = false;
    this.paused = false;
    this.pauseFadeTotalFrames = 0;
    this.pauseFadeRemainingFrames = 0;
    this.fadeInTotalFrames = 4;
    this.fadeInElapsedFrames = 0;
    this._ensureEncoder();
    this._ensurePacer();
  }

  setIdle(idle) {
    const next = Boolean(idle);
    if (next === this.idle) return;
    this.idle = next;
    if (next) {
      this._stopPacer();
      this.clearVoice();
      if (this.musicSlot) {
        this.musicSlot.destroy();
        this.musicSlot = null;
      }
      if (this.fadeOutSlot) {
        this.fadeOutSlot.destroy();
        this.fadeOutSlot = null;
        this.fadeOutTotalFrames = 0;
        this.fadeOutRemainingFrames = 0;
      }
      this._stopEncoder();
      this._clearRingBuffer();
    } else if (!this.destroyed && this.isAvailable() && !this.paused && this.currentTrack) {
      const pos = this.getTrackPositionSec();
      this.currentTrack.baseOffsetSec = pos;
      this.currentTrack.framesDecoded = 0;
      this.currentTrack.eofEmitted = false;
      this.musicSlot = this._spawnMusicDecoder({
        trackId: this.currentTrack.trackId,
        filePath: this.currentTrack.filePath,
        offsetSec: pos,
      });
      this._ensureEncoder();
      this._ensurePacer();
    }
  }

  getTrackPositionSec() {
    if (!this.currentTrack) return 0;
    const pos = this.currentTrack.baseOffsetSec + (this.currentTrack.framesDecoded * FRAME_MS) / 1000;
    if (this.currentTrack.durationSec > 0) {
      return Math.min(this.currentTrack.durationSec, pos);
    }
    return pos;
  }

  getActiveFilePaths() {
    const out = new Set();
    if (this.currentTrack?.filePath) out.add(path.resolve(this.currentTrack.filePath));
    if (this.fadeOutSlot?.filePath) out.add(path.resolve(this.fadeOutSlot.filePath));
    if (this.activeVoice?.filePaths) {
      for (const p of this.activeVoice.filePaths) out.add(path.resolve(p));
    }
    for (const q of this.voiceQueue) {
      for (const p of q.filePaths || []) out.add(path.resolve(p));
    }
    return Array.from(out);
  }

  getProtectedTrackIds() {
    const out = new Set();
    if (this.currentTrack?.trackId) out.add(String(this.currentTrack.trackId));
    if (this.fadeOutSlot?.meta?.trackId) out.add(String(this.fadeOutSlot.meta.trackId));
    return Array.from(out);
  }

  _startNextVoiceIfReady() {
    if (this.activeVoice) return;
    if (this.duckLookaheadFrames > 0) {
      this.duckLookaheadFrames -= 1;
      if (this.duckLookaheadFrames > 0) return;
    }
    if (!this.voiceQueue.length) return;
    const next = this.voiceQueue.shift();
    const firstPath = next.filePaths[0];
    this.activeVoice = {
      id: next.id,
      filePaths: next.filePaths,
      partIdx: 0,
      gapMs: next.gapMs,
      gapFramesLeft: 0,
      started: false,
      onStart: next.onStart,
      onEnd: next.onEnd,
      slot: this._spawnVoiceDecoder({ id: next.id, filePath: firstPath }),
    };
  }

  _readVoiceFrame(targetBuf) {
    this._startNextVoiceIfReady();
    if (!this.activeVoice) {
      targetBuf.fill(0, 0, FRAME_BYTES);
      return false;
    }
    const av = this.activeVoice;
    if (av.gapFramesLeft > 0) {
      av.gapFramesLeft -= 1;
      targetBuf.fill(0, 0, FRAME_BYTES);
      if (av.gapFramesLeft === 0 && !av.slot && av.partIdx < av.filePaths.length) {
        av.slot = this._spawnVoiceDecoder({ id: av.id, filePath: av.filePaths[av.partIdx] });
      }
      return true;
    }
    if (!av.slot) {
      targetBuf.fill(0, 0, FRAME_BYTES);
      return true;
    }

    const res = av.slot.readFrame(targetBuf, FRAME_BYTES);
    if (res.bytesRead > 0 && !av.started) {
      av.started = true;
      if (av.onStart) {
        try {
          av.onStart({ id: av.id });
        } catch {}
      }
      this.emit('voice-start', { id: av.id });
    }

    if (res.eof) {
      av.slot.destroy();
      av.slot = null;
      av.partIdx += 1;
      if (av.partIdx < av.filePaths.length) {
        const gapFrames = Math.max(0, Math.round(av.gapMs / FRAME_MS));
        if (gapFrames > 0) {
          av.gapFramesLeft = gapFrames;
        } else {
          av.slot = this._spawnVoiceDecoder({ id: av.id, filePath: av.filePaths[av.partIdx] });
        }
      } else {
        const finishedId = av.id;
        const onEnd = av.onEnd;
        if (!av.started) {
          av.started = true;
          if (av.onStart) {
            try {
              av.onStart({ id: finishedId });
            } catch {}
          }
          this.emit('voice-start', { id: finishedId });
        }
        this.activeVoice = null;
        if (onEnd) {
          try {
            onEnd({ id: finishedId });
          } catch {}
        }
        this.emit('voice-end', { id: finishedId });
      }
    }
    return true;
  }

  _computeDynamicDuckTarget() {
    // Louder music (rms >= 0.30) ducks deeper to 0.18; quiet acoustic music (rms <= 0.08) stays at 0.36
    const norm = clamp((this.musicRmsEma - 0.08) / (0.30 - 0.08), 0, 1);
    return MAX_DYNAMIC_DUCK_RATIO - norm * (MAX_DYNAMIC_DUCK_RATIO - MIN_DYNAMIC_DUCK_RATIO);
  }

  tickOnce() {
    if (this.destroyed || this.idle) return false;
    const enc = this._ensureEncoder();

    // 1. Read primary music frame (unless paused and pause fade finished)
    let musicHasAudio = false;
    let pauseMul = 1.0;
    if (this.paused) {
      if (this.pauseFadeRemainingFrames > 0 && this.musicSlot) {
        pauseMul = this.pauseFadeRemainingFrames / Math.max(1, this.pauseFadeTotalFrames);
        this.pauseFadeRemainingFrames -= 1;
        const mRes = this.musicSlot.readFrame(this._musicFrameBuf, FRAME_BYTES);
        musicHasAudio = mRes.bytesRead > 0;
        if (mRes.bytesRead > 0 && this.currentTrack) {
          this.currentTrack.framesDecoded += 1;
        }
      } else {
        this._musicFrameBuf.fill(0, 0, FRAME_BYTES);
      }
    } else if (this.musicSlot) {
      const mRes = this.musicSlot.readFrame(this._musicFrameBuf, FRAME_BYTES);
      musicHasAudio = mRes.bytesRead > 0;
      if (mRes.bytesRead > 0 && this.currentTrack) {
        this.currentTrack.framesDecoded += 1;
      }
      if (mRes.eof && this.currentTrack && !this.currentTrack.eofEmitted) {
        this.currentTrack.eofEmitted = true;
        const endedPayload = {
          trackId: this.currentTrack.trackId,
          playedSec: Number(this.getTrackPositionSec().toFixed(2)),
        };
        this.musicSlot.destroy();
        this.musicSlot = null;
        this.emit('track-ended', endedPayload);
      }
    } else {
      this._musicFrameBuf.fill(0, 0, FRAME_BYTES);
    }

    // 2. Read outgoing crossfade/skip fade-out frame if present
    let fadeOutMul = 0;
    if (this.fadeOutSlot && this.fadeOutRemainingFrames > 0) {
      const fRes = this.fadeOutSlot.readFrame(this._fadeFrameBuf, FRAME_BYTES);
      fadeOutMul = fRes.bytesRead > 0 ? this.fadeOutRemainingFrames / Math.max(1, this.fadeOutTotalFrames) : 0;
      this.fadeOutRemainingFrames -= 1;
      if (this.fadeOutRemainingFrames <= 0 || fRes.eof) {
        this.fadeOutSlot.destroy();
        this.fadeOutSlot = null;
        this.fadeOutTotalFrames = 0;
        this.fadeOutRemainingFrames = 0;
      }
    } else {
      this._fadeFrameBuf.fill(0, 0, FRAME_BYTES);
    }

    // Compute fade-in multiplier for incoming music
    let fadeInMul = 1.0;
    if (!this.paused && this.fadeInTotalFrames > 0 && this.fadeInElapsedFrames < this.fadeInTotalFrames) {
      fadeInMul = (this.fadeInElapsedFrames + 1) / this.fadeInTotalFrames;
      this.fadeInElapsedFrames += 1;
    }

    // 3. Measure music RMS for dynamic ducking balance
    if (musicHasAudio) {
      let sumSq = 0;
      for (let i = 0; i < FRAME_TOTAL_SAMPLES; i += 1) {
        const s = this._musicFrameBuf.readInt16LE(i * 2) / 32768;
        sumSq += s * s;
      }
      const frameRms = Math.sqrt(sumSq / FRAME_TOTAL_SAMPLES);
      this.musicRmsEma = this.musicRmsEma * 0.92 + frameRms * 0.08;
    }

    // 4. Read voice frame (holds duck during lookahead, active voice, and part gaps)
    const duckWanted = Boolean(this.activeVoice || this.voiceQueue.length > 0 || this.duckLookaheadFrames > 0);
    const voiceHasSignal = this._readVoiceFrame(this._voiceFrameBuf);
    const stillDucking = Boolean(duckWanted || this.activeVoice || this.voiceQueue.length > 0 || this.duckLookaheadFrames > 0);

    const targetDuckGain = stillDucking ? this._computeDynamicDuckTarget() : 1.0;
    const prevDuckGain = this.currentDuckGain;
    const stepDown = (1.0 - MIN_DYNAMIC_DUCK_RATIO) / Math.max(1, DUCK_IN_MS / FRAME_MS);
    const stepUp = (1.0 - MIN_DYNAMIC_DUCK_RATIO) / Math.max(1, DUCK_OUT_MS / FRAME_MS);
    let nextDuckGain = prevDuckGain;
    if (targetDuckGain < prevDuckGain) {
      nextDuckGain = Math.max(targetDuckGain, prevDuckGain - stepDown);
    } else if (targetDuckGain > prevDuckGain) {
      nextDuckGain = Math.min(targetDuckGain, prevDuckGain + stepUp);
    }
    this.currentDuckGain = nextDuckGain;

    // 5. Sample-level mix with smooth gain interpolation + soft-knee limiter
    const invSamples = 1 / FRAME_SAMPLES;
    const mBase = this.musicBaseGain;
    const vBase = voiceHasSignal ? this.voiceBaseGain : 0;
    const mInGain = fadeInMul * pauseMul;

    for (let sIdx = 0; sIdx < FRAME_SAMPLES; sIdx += 1) {
      const duckGain = prevDuckGain + (nextDuckGain - prevDuckGain) * (sIdx * invSamples);
      const effMusicGain = mBase * duckGain;
      for (let ch = 0; ch < CHANNELS; ch += 1) {
        const byteOff = (sIdx * CHANNELS + ch) * 2;
        const mCur = (this._musicFrameBuf.readInt16LE(byteOff) / 32768) * mInGain;
        const mOld = fadeOutMul > 0 ? (this._fadeFrameBuf.readInt16LE(byteOff) / 32768) * fadeOutMul : 0;
        const vCur = vBase > 0 ? (this._voiceFrameBuf.readInt16LE(byteOff) / 32768) * vBase : 0;
        const mixed = softLimitSample((mCur + mOld) * effMusicGain + vCur);
        const int16Val = Math.max(-32768, Math.min(32767, Math.round(mixed * 32767)));
        this._mixOutBuf.writeInt16LE(int16Val, byteOff);
      }
    }

    if (enc && !enc.dead && enc.stdin && !enc.stdin.destroyed && !enc.stdin.writableEnded) {
      try {
        enc.stdin.write(Buffer.from(this._mixOutBuf));
      } catch {
        // encoder exit handler will recover or trip circuit breaker
      }
    }
    return true;
  }

  _countClientsForIp(ip) {
    if (!ip) return 0;
    let count = 0;
    for (const c of this._clients.values()) {
      if (c.ip === ip) count += 1;
    }
    return count;
  }

  _removeClient(clientId) {
    const entry = this._clients.get(clientId);
    if (!entry) return;
    this._clients.delete(clientId);
    if (entry.cleanup) {
      try {
        entry.cleanup();
      } catch {}
    }
    const elapsedMs = this._nowFn() - entry.connectedAtMs;
    const isShortProbe = entry.isRangeProbe && elapsedMs < this.probeDisconnectGraceMs && !entry.wokeFromIdle;
    if (!isShortProbe || this._clients.size === 0) {
      this.emit('clients-changed', this.getClientCount());
    }
  }

  _closeAllClients() {
    for (const [id, c] of Array.from(this._clients.entries())) {
      try {
        if (c.res && !c.res.writableEnded) c.res.end();
      } catch {}
      this._clients.delete(id);
      if (c.cleanup) {
        try {
          c.cleanup();
        } catch {}
      }
    }
    this.emit('clients-changed', 0);
  }

  attachHttpClient(req, res, { clientIp = '' } = {}) {
    if (!this.isAvailable()) {
      return { accepted: false, status: 503, reason: this.fallbackReason || 'MIXER_UNAVAILABLE' };
    }
    const ip = String(clientIp || '').trim();
    if (this._clients.size >= this.maxClients) {
      return { accepted: false, status: 429, reason: 'MAX_STREAM_CLIENTS_REACHED' };
    }
    if (ip && this._countClientsForIp(ip) >= this.maxClientsPerIp) {
      return { accepted: false, status: 429, reason: 'TOO_MANY_STREAM_CLIENTS_PER_IP' };
    }

    const rangeHeader = String(req?.headers?.range || '').trim();
    const isRangeProbe = /^bytes=0-1$/i.test(rangeHeader);
    const clientId = `stream_${++this._clientSeq}`;

    // Always respond 200 OK with Accept-Ranges: none so iOS Safari Range probes never fail with 416
    res.statusCode = 200;
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Accept-Ranges', 'none');
    res.setHeader('Cache-Control', 'private, no-store, no-transform');
    res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Chrisfm-Stream', 'mixed');
    res.setHeader('X-Chrisfm-Stream-Epoch', String(this.streamEpoch));
    res.setHeader('Connection', 'keep-alive');
    if (typeof res.flushHeaders === 'function') {
      res.flushHeaders();
    }

    const onDisconnect = () => this._removeClient(clientId);
    if (req && typeof req.on === 'function') req.on('aborted', onDisconnect);
    if (res && typeof res.on === 'function') {
      res.on('close', onDisconnect);
      res.on('error', onDisconnect);
    }

    const wokeFromIdle = Boolean(this.idle);
    this._clients.set(clientId, {
      id: clientId,
      ip,
      res,
      isRangeProbe,
      wokeFromIdle,
      connectedAtMs: this._nowFn(),
      cleanup: () => {
        if (req && typeof req.removeListener === 'function') req.removeListener('aborted', onDisconnect);
        if (res && typeof res.removeListener === 'function') {
          res.removeListener('close', onDisconnect);
          res.removeListener('error', onDisconnect);
        }
      },
    });

    if (this.idle) {
      this.setIdle(false);
    } else if (!this.paused) {
      this._ensureEncoder();
      this._ensurePacer();
    }

    const burst = this._buildAlignedBurst(this.burstBytes);
    if (burst && burst.length > 0 && !res.destroyed && !res.writableEnded) {
      try {
        res.write(burst);
      } catch {
        this._removeClient(clientId);
        return { accepted: false, status: 500, reason: 'CLIENT_WRITE_FAILED' };
      }
    }

    if (!isRangeProbe || wokeFromIdle) {
      this.emit('clients-changed', this.getClientCount());
    }
    return { accepted: true, clientId };
  }

  getClientCount() {
    return this._clients.size;
  }

  getEstimatedLatencySec() {
    const bytesPerSec = (this.bitrateKbps * 1000) / 8;
    const burstSec = Math.min(this._ringBytes, this.burstBytes) / Math.max(1, bytesPerSec);
    // Burst pre-roll + typical browser decode jitter buffer (~0.9s)
    return Number(clamp(burstSec + 0.9, 1.2, 3.2).toFixed(2));
  }

  getStatus() {
    const enabled = this.isEnabled();
    const available = this.isAvailable();
    return {
      enabled,
      available,
      active: Boolean(available && !this.idle && Boolean(this.encoder && !this.encoder.dead)),
      healthy: this.healthy,
      fallbackReason: this.fallbackReason,
      streamEpoch: this.streamEpoch,
      bitrateKbps: this.bitrateKbps,
      estimatedLatencySec: this.getEstimatedLatencySec(),
      clientCount: this.getClientCount(),
      streamUrl: '/api/live/stream.mp3',
      currentTrackId: this.currentTrack ? this.currentTrack.trackId : '',
      trackPositionSec: Number(this.getTrackPositionSec().toFixed(2)),
      durationSec: this.currentTrack ? this.currentTrack.durationSec : 0,
      voiceActive: Boolean(this.activeVoice || this.voiceQueue.length > 0 || this.duckLookaheadFrames > 0),
      activeVoiceId: this.activeVoice ? this.activeVoice.id : '',
      emittedBytes: this.emittedBytes,
      mixerPaused: this.paused,
      idle: this.idle,
    };
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this._stopPacer();
    this.clearVoice();
    if (this.musicSlot) {
      this.musicSlot.destroy();
      this.musicSlot = null;
    }
    if (this.fadeOutSlot) {
      this.fadeOutSlot.destroy();
      this.fadeOutSlot = null;
    }
    this._stopEncoder();
    this._clearRingBuffer();
    this._closeAllClients();
    this.currentTrack = null;
  }
}

function createLiveMixer(options = {}) {
  return new LiveAudioMixer(options);
}

const defaultMixer = new LiveAudioMixer();

module.exports = {
  SAMPLE_RATE,
  CHANNELS,
  BYTES_PER_SAMPLE,
  FRAME_MS,
  FRAME_SAMPLES,
  FRAME_BYTES,
  DEFAULT_BITRATE_KBPS,
  DEFAULT_DUCK_RATIO,
  MIN_DYNAMIC_DUCK_RATIO,
  MAX_DYNAMIC_DUCK_RATIO,
  DUCK_IN_MS,
  DUCK_OUT_MS,
  DUCK_LOOKAHEAD_MS,
  VOICE_PART_GAP_MS,
  CROSSFADE_MS,
  SKIP_FADEOUT_MS,
  DEFAULT_RING_BUFFER_BYTES,
  DEFAULT_BURST_BYTES,
  probeFfmpeg,
  resetProbeCacheForTest,
  findMp3FrameSyncOffset,
  softLimitSample,
  LiveAudioMixer,
  createLiveMixer,
  defaultMixer,
};
