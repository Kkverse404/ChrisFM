/**
 * [INPUT]: Express req/res objects, process.env (CHRISFM_PUBLIC_MODE, CHRISFM_ADMIN_IPS, CHRISFM_TRUSTED_PROXIES, CHRISFM_PROXY_SECRET, CHRISFM_ADMIN_GATE_SECRET, CHRISFM_TRUST_CF_HEADER)
 * [OUTPUT]: Access role resolution (admin vs public listener), anti-spoof proxy verification, fail-closed public gate, requireAdmin middleware, and bounded per-IP hotline rate limiter
 * [POS]: Public H5 (fm.kverse.cc) security & anti-abuse boundary
 */

const crypto = require('crypto');
const net = require('net');

const HOTLINE_COOLDOWN_MS = 10 * 1000;
const MAX_USERNAME_LEN = 20;
const MAX_HOTLINE_MSG_LEN = 200;
const DEFAULT_MAX_LIMITER_ENTRIES = 2000;

// Never hardcode real personal/server public IPs in source; configure via process.env.CHRISFM_ADMIN_IPS
const DEFAULT_ADMIN_IPS = [];

const PROXY_INDICATOR_HEADERS = [
  'via',
  'forwarded',
  'x-forwarded-for',
  'x-forwarded-proto',
  'x-forwarded-host',
  'x-forwarded-port',
  'x-real-ip',
  'cf-connecting-ip',
  'cf-ray',
  'x-chrisfm-client-ip',
  'x-chrisfm-admin-gate',
  'x-chrisfm-admin-gate-secret',
  'x-chrisfm-proxy-secret',
];

function isPublicModeEnabled() {
  return process.env.CHRISFM_PUBLIC_MODE === '1';
}

function isTrustCfHeaderEnabled() {
  return process.env.CHRISFM_TRUST_CF_HEADER === '1';
}

function ipv4ToInt(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return (((parts[0] << 24) >>> 0) + ((parts[1] << 16) >>> 0) + ((parts[2] << 8) >>> 0) + parts[3]) >>> 0;
}

function parseIpv6ToBytes(ip) {
  if (!ip || !net.isIPv6(ip)) return null;
  let addr = ip.toLowerCase();
  const zoneIdx = addr.indexOf('%');
  if (zoneIdx >= 0) addr = addr.slice(0, zoneIdx);

  // Convert trailing embedded IPv4 (e.g. ::ffff:127.0.0.1 or 0:0:0:0:0:ffff:127.0.0.1) to two hex groups
  const lastColon = addr.lastIndexOf(':');
  if (lastColon >= 0 && addr.slice(lastColon + 1).includes('.')) {
    const v4 = ipv4ToInt(addr.slice(lastColon + 1));
    if (v4 === null) return null;
    const hi = ((v4 >>> 16) & 0xffff).toString(16);
    const lo = (v4 & 0xffff).toString(16);
    addr = `${addr.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = addr.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 ? missing !== 0 : missing < 0) return null;
  const groups = [...left, ...Array(missing).fill('0'), ...right];
  if (groups.length !== 8) return null;

  const bytes = new Uint8Array(16);
  for (let i = 0; i < 8; i++) {
    const val = parseInt(groups[i], 16);
    if (!Number.isInteger(val) || val < 0 || val > 0xffff) return null;
    bytes[i * 2] = (val >>> 8) & 0xff;
    bytes[i * 2 + 1] = val & 0xff;
  }
  return bytes;
}

function normalizeSingleIp(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  // Strip IPv6 brackets and optional port: [::1]:1234
  if (s.startsWith('[')) {
    const end = s.indexOf(']');
    if (end > 0) s = s.slice(1, end);
  } else if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(s)) {
    s = s.split(':')[0];
  }
  s = s.toLowerCase();
  if (s.startsWith('::ffff:')) {
    const v4 = s.slice(7);
    if (net.isIPv4(v4)) return v4;
  }
  if (net.isIPv6(s)) {
    const bytes = parseIpv6ToBytes(s);
    if (bytes) {
      // Unwrap any IPv4-mapped IPv6 address (::ffff:0:0/96, including hex or expanded forms)
      let isV4Mapped = bytes[10] === 0xff && bytes[11] === 0xff;
      for (let i = 0; i < 10 && isV4Mapped; i++) {
        if (bytes[i] !== 0) isV4Mapped = false;
      }
      if (isV4Mapped) {
        return `${bytes[12]}.${bytes[13]}.${bytes[14]}.${bytes[15]}`;
      }
      // Canonicalize any IPv6 loopback representation (e.g. 0:0:0:0:0:0:0:1) to ::1
      let isV6Loopback = bytes[15] === 1;
      for (let i = 0; i < 15 && isV6Loopback; i++) {
        if (bytes[i] !== 0) isV6Loopback = false;
      }
      if (isV6Loopback) return '::1';
    }
  }
  return s;
}

function isLoopbackIp(rawIp) {
  const ip = normalizeSingleIp(rawIp);
  if (!ip) return false;
  if (ip === '::1') return true;
  if (net.isIPv4(ip)) {
    const n = ipv4ToInt(ip);
    if (n === null) return false;
    // 127.0.0.0/8 loopback
    return ((n & 0xff000000) >>> 0) === 0x7f000000;
  }
  return false;
}

function isTunnelProxyIp(rawIp) {
  const ip = normalizeSingleIp(rawIp);
  if (!ip || !net.isIPv4(ip)) return false;
  const n = ipv4ToInt(ip);
  if (n === null) return false;
  // 100.64.0.0/10 Tailscale CGNAT
  if (((n & 0xffc00000) >>> 0) === 0x64400000) return true;
  // 10.97.0.0/16 WireGuard tunnel
  if (((n & 0xffff0000) >>> 0) === 0x0a610000) return true;
  return false;
}

function isPrivateOrLoopbackIp(rawIp) {
  const ip = normalizeIp(rawIp);
  if (!ip) return false;
  if (ip === '::1') return true;
  if (net.isIPv4(ip)) {
    const n = ipv4ToInt(ip);
    if (n === null) return false;
    // 127.0.0.0/8 loopback
    if ((n & 0xff000000) >>> 0 === 0x7f000000) return true;
    // 10.0.0.0/8 RFC1918 (includes WireGuard 10.97.0.x)
    if ((n & 0xff000000) >>> 0 === 0x0a000000) return true;
    // 172.16.0.0/12 RFC1918
    if ((n & 0xfff00000) >>> 0 === 0xac100000) return true;
    // 192.168.0.0/16 RFC1918
    if ((n & 0xffff0000) >>> 0 === 0xc0a80000) return true;
    // 100.64.0.0/10 Tailscale CGNAT
    if ((n & 0xffc00000) >>> 0 === 0x64400000) return true;
    // 169.254.0.0/16 link-local
    if ((n & 0xffff0000) >>> 0 === 0xa9fe0000) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    // fc00::/7 ULA or fe80::/10 link-local
    if (/^(fc|fd)[0-9a-f]{2}:/i.test(ip)) return true;
    if (/^fe[89ab][0-9a-f]:/i.test(ip)) return true;
  }
  return false;
}

function parseCidrRule(rawEntry) {
  const s = String(rawEntry || '').trim();
  const slashIdx = s.indexOf('/');
  if (slashIdx <= 0) return null;
  const ipPart = normalizeSingleIp(s.slice(0, slashIdx));
  const prefixRaw = s.slice(slashIdx + 1).trim();
  if (!/^\d{1,3}$/.test(prefixRaw)) return null;
  const prefixLen = Number(prefixRaw);
  if (net.isIPv4(ipPart)) {
    if (prefixLen < 1 || prefixLen > 32) return null;
    const base = ipv4ToInt(ipPart);
    if (base === null) return null;
    const mask = (0xffffffff << (32 - prefixLen)) >>> 0;
    return { family: 4, base: (base & mask) >>> 0, mask };
  }
  if (net.isIPv6(ipPart)) {
    if (prefixLen < 1 || prefixLen > 128) return null;
    const bytes = parseIpv6ToBytes(ipPart);
    if (!bytes) return null;
    return { family: 6, bytes, prefixLen };
  }
  return null;
}

function ipMatchesCidr(ip, rule) {
  if (!ip || !rule) return false;
  if (rule.family === 4) {
    if (!net.isIPv4(ip)) return false;
    const n = ipv4ToInt(ip);
    if (n === null) return false;
    return ((n & rule.mask) >>> 0) === rule.base;
  }
  if (rule.family === 6) {
    if (!net.isIPv6(ip)) return false;
    const bytes = parseIpv6ToBytes(ip);
    if (!bytes) return false;
    const fullBytes = Math.floor(rule.prefixLen / 8);
    for (let i = 0; i < fullBytes; i += 1) {
      if (bytes[i] !== rule.bytes[i]) return false;
    }
    const remBits = rule.prefixLen % 8;
    if (remBits > 0) {
      const mask = (0xff << (8 - remBits)) & 0xff;
      if ((bytes[fullBytes] & mask) !== (rule.bytes[fullBytes] & mask)) return false;
    }
    return true;
  }
  return false;
}

let cachedTrustedProxyEnv = null;
let cachedTrustedProxyMatcher = null;

function getExplicitTrustedProxyMatcher() {
  const raw = String(process.env.CHRISFM_TRUSTED_PROXIES || '');
  if (cachedTrustedProxyMatcher && cachedTrustedProxyEnv === raw) {
    return cachedTrustedProxyMatcher;
  }
  const exact = new Set();
  const cidrs = [];
  const entries = raw
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const entry of entries) {
    if (entry.includes('/')) {
      const rule = parseCidrRule(entry);
      if (rule) cidrs.push(rule);
    } else {
      const single = normalizeSingleIp(entry);
      if (single && net.isIPv6(single)) {
        const rule = parseCidrRule(`${single}/128`);
        if (rule) cidrs.push(rule);
      } else if (single && net.isIPv4(single)) {
        exact.add(single);
      }
    }
  }
  const matcher = (rawIp) => {
    const ip = normalizeSingleIp(rawIp);
    if (!ip) return false;
    if (exact.has(ip)) return true;
    for (const rule of cidrs) {
      if (ipMatchesCidr(ip, rule)) return true;
    }
    return false;
  };
  cachedTrustedProxyEnv = raw;
  cachedTrustedProxyMatcher = matcher;
  return matcher;
}

function isTrustedProxySocket(socketIp) {
  const ip = normalizeSingleIp(socketIp);
  if (!ip) return false;
  if (isLoopbackIp(ip)) return true;
  if (isTunnelProxyIp(ip)) return true;
  return getExplicitTrustedProxyMatcher()(ip);
}

/**
 * Normalize an IP address or comma-separated X-Forwarded-For chain.
 * For XFF chains, strip known trusted proxies from RIGHT to LEFT so a client-spoofed
 * leftmost IP can never override the real peer IP appended by our edge proxy.
 */
function normalizeIp(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (!s.includes(',')) {
    return normalizeSingleIp(s);
  }
  const parts = s
    .split(',')
    .map((part) => normalizeSingleIp(part))
    .filter(Boolean);
  if (!parts.length) return '';

  // Prefer valid IPs when scanning right-to-left
  const validParts = parts.filter((p) => net.isIP(p) > 0);
  const candidates = validParts.length ? validParts : parts;

  for (let i = candidates.length - 1; i >= 0; i--) {
    if (!isTrustedProxySocket(candidates[i])) {
      return candidates[i];
    }
  }
  return candidates[0];
}

function getTrustedAdminIpSet() {
  const set = new Set(DEFAULT_ADMIN_IPS.map(normalizeSingleIp).filter(Boolean));
  const extra = String(process.env.CHRISFM_ADMIN_IPS || '')
    .split(/[\s,;]+/)
    .map(normalizeSingleIp)
    .filter(Boolean);
  for (const ip of extra) set.add(ip);
  return set;
}

function isTrustedAdminIp(rawIp, { allowLoopback = true } = {}) {
  const ip = normalizeIp(rawIp);
  if (!ip) return false;
  if (!allowLoopback && isLoopbackIp(ip)) return false;
  if (isPrivateOrLoopbackIp(ip)) return true;
  return getTrustedAdminIpSet().has(ip);
}

function getHeader(req, name) {
  if (!req || !req.headers) return '';
  const key = name.toLowerCase();
  const val = req.headers[key];
  if (Array.isArray(val)) {
    if (key === 'x-forwarded-for') {
      return val
        .map((v) => String(v || '').trim())
        .filter(Boolean)
        .join(', ');
    }
    return val.length === 1 ? String(val[0] || '').trim() : '';
  }
  return String(val || '').trim();
}

function hasProxyIndicators(req) {
  if (!req || !req.headers) return false;
  for (const h of PROXY_INDICATOR_HEADERS) {
    const raw = req.headers[h];
    if (Array.isArray(raw) ? raw.some((v) => String(v || '').trim()) : String(raw || '').trim()) {
      return true;
    }
  }
  return false;
}

function timingSafeStringEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function getConfiguredProxySecret() {
  return String(process.env.CHRISFM_PROXY_SECRET || '').trim();
}

function isProxySecretConfigured() {
  return getConfiguredProxySecret().length > 0;
}

function isProxySecretAuthorized(req) {
  const expected = getConfiguredProxySecret();
  if (!expected) return false;
  const provided = getHeader(req, 'x-chrisfm-proxy-secret');
  if (!provided) return false;
  return timingSafeStringEqual(provided, expected);
}

function getConfiguredAdminGateSecret() {
  return String(process.env.CHRISFM_ADMIN_GATE_SECRET || '').trim();
}

function isAdminGateConfigured() {
  const expected = getConfiguredAdminGateSecret();
  if (!expected) return false;
  const proxySecret = getConfiguredProxySecret();
  // Dedicated admin-gate secret must be independent from the general proxy secret;
  // reusing CHRISFM_PROXY_SECRET disables x-chrisfm-admin-gate completely (fail-closed).
  if (proxySecret && timingSafeStringEqual(expected, proxySecret)) return false;
  return true;
}

function isAdminGateAuthorized(req) {
  if (!isAdminGateConfigured()) return false;
  if (getHeader(req, 'x-chrisfm-admin-gate') !== '1') return false;
  const provided = getHeader(req, 'x-chrisfm-admin-gate-secret');
  if (!provided) return false;
  return timingSafeStringEqual(provided, getConfiguredAdminGateSecret());
}

function extractValidatedProxyClientIp(
  req,
  { trustCustomClientIp = false, trustCfHeader = isTrustCfHeaderEnabled() } = {}
) {
  const headersToCheck = [];
  // Only trust x-chrisfm-client-ip when CHRISFM_PROXY_SECRET is non-empty and matched
  if (trustCustomClientIp) {
    headersToCheck.push({ name: 'x-chrisfm-client-ip', single: true });
  }
  // Only read cf-connecting-ip when explicitly opted-in via CHRISFM_TRUST_CF_HEADER=1
  if (trustCfHeader) {
    headersToCheck.push({ name: 'cf-connecting-ip', single: true });
  }
  // Default: right-to-left trusted-proxy-stripped X-Forwarded-For
  headersToCheck.push({ name: 'x-forwarded-for', single: false });

  for (const { name, single } of headersToCheck) {
    const raw = getHeader(req, name);
    if (!raw) continue;
    const ip = single ? normalizeSingleIp(raw) : normalizeIp(raw);
    if (ip && net.isIP(ip) > 0) return ip;
  }
  return '';
}

function resolveClientContext(req) {
  const socketIp = normalizeSingleIp(req?.socket?.remoteAddress || req?.connection?.remoteAddress || req?.ip || '');
  const publicMode = isPublicModeEnabled();

  if (!publicMode) {
    const clientIp = socketIp || '127.0.0.1';
    return {
      role: 'admin',
      canControl: true,
      publicMode: false,
      clientIp,
      socketIp,
      viaProxy: false,
    };
  }

  const proxyIndicators = hasProxyIndicators(req);
  const fromTrustedProxy = isTrustedProxySocket(socketIp);
  const proxySecretConfigured = isProxySecretConfigured();
  const proxySecretMatched = isProxySecretAuthorized(req);

  // If request carries any reverse-proxy indicators, strictly verify proxy socket trust,
  // configured proxy secret, and client IP header — failing closed to listener on any gap.
  if (proxyIndicators) {
    if (!fromTrustedProxy || (proxySecretConfigured && !proxySecretMatched)) {
      return {
        role: 'listener',
        canControl: false,
        publicMode: true,
        clientIp: socketIp || 'unknown',
        socketIp,
        viaProxy: false,
      };
    }

    const proxyClientIp = extractValidatedProxyClientIp(req, {
      trustCustomClientIp: proxySecretMatched,
      trustCfHeader: isTrustCfHeaderEnabled(),
    });
    if (!proxyClientIp) {
      return {
        role: 'listener',
        canControl: false,
        publicMode: true,
        clientIp: 'unknown',
        socketIp,
        viaProxy: true,
      };
    }

    const adminGateOk = isAdminGateAuthorized(req);
    const rawGate = req?.headers?.['x-chrisfm-admin-gate'];
    const hasExplicitGateHeader = Array.isArray(rawGate)
      ? rawGate.some((v) => String(v || '').trim() !== '')
      : String(rawGate || '').trim() !== '';
    const adminGateExplicitDeny =
      isAdminGateConfigured() && hasExplicitGateHeader && !adminGateOk;
    // In public proxied mode, loopback addresses (127.0.0.0/8, ::1) parsed from proxy headers
    // must NEVER be granted admin privileges via IP trust.
    const ipIsAdmin =
      !isLoopbackIp(proxyClientIp) && isTrustedAdminIp(proxyClientIp, { allowLoopback: false });
    const isAdmin = adminGateOk || (!adminGateExplicitDeny && ipIsAdmin);
    return {
      role: isAdmin ? 'admin' : 'listener',
      canControl: isAdmin,
      publicMode: true,
      clientIp: proxyClientIp,
      socketIp,
      viaProxy: true,
    };
  }

  // No proxy headers: if socket is explicitly configured as a reverse proxy (and not loopback/admin),
  // fail-closed to listener because proxy traffic without client IP header must never fail open.
  const isExplicitProxy = getExplicitTrustedProxyMatcher();
  if (socketIp && isExplicitProxy(socketIp) && !isLoopbackIp(socketIp) && !getTrustedAdminIpSet().has(socketIp)) {
    return {
      role: 'listener',
      canControl: false,
      publicMode: true,
      clientIp: socketIp,
      socketIp,
      viaProxy: true,
    };
  }

  // Direct internal/loopback/Tailscale connection with no proxy headers (e.g. local health check or direct admin)
  const isAdmin = isTrustedAdminIp(socketIp);
  return {
    role: isAdmin ? 'admin' : 'listener',
    canControl: isAdmin,
    publicMode: true,
    clientIp: socketIp || 'unknown',
    socketIp,
    viaProxy: false,
  };
}

function attachAccessContext(req, _res, next) {
  req.clientCtx = resolveClientContext(req);
  next();
}

function requireAdmin(req, res, next) {
  const ctx = req.clientCtx || resolveClientContext(req);
  req.clientCtx = ctx;
  if (ctx.role === 'admin') return next();
  return res.status(403).json({
    error: '该操作仅限电台主控权限（内网或授权节点）',
    code: 'ADMIN_ONLY',
    role: ctx.role,
  });
}

function sanitizeListenerName(raw) {
  const cleaned = String(raw || '')
    .replace(/[\u0000-\u001f\u007f<>'"`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  return cleaned.slice(0, MAX_USERNAME_LEN);
}

function sanitizeHotlineMessage(raw) {
  const cleaned = String(raw || '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  return cleaned.slice(0, MAX_HOTLINE_MSG_LEN);
}

class HotlineRateLimiter {
  constructor({
    cooldownMs = HOTLINE_COOLDOWN_MS,
    maxEntries = DEFAULT_MAX_LIMITER_ENTRIES,
    pruneIntervalMs = 0,
  } = {}) {
    this.cooldownMs = Math.max(1000, Number(cooldownMs) || HOTLINE_COOLDOWN_MS);
    this.maxEntries = Math.max(64, Math.floor(Number(maxEntries) || DEFAULT_MAX_LIMITER_ENTRIES));
    this.pruneIntervalMs =
      Number(pruneIntervalMs) > 0 ? Number(pruneIntervalMs) : Math.max(this.cooldownMs, 15 * 1000);
    this.lastSentByKey = new Map();
    this.inFlightKeys = new Set();
    this._lastPruneAt = 0;
  }

  _prune(now) {
    const size = this.lastSentByKey.size;
    if (size === 0) return;

    const overCap = size > this.maxEntries;
    const dueForSweep = size >= 500 && now - this._lastPruneAt >= this.pruneIntervalMs;

    if (dueForSweep || overCap) {
      this._lastPruneAt = now;
      const cutoff = now - this.cooldownMs * 6;
      for (const [k, ts] of this.lastSentByKey.entries()) {
        if (ts < cutoff) {
          this.lastSentByKey.delete(k);
        } else if (!overCap) {
          // Map is ordered oldest -> newest by last update; once we reach fresh entries we can stop early
          break;
        }
      }
    }

    // Hard memory cap: evict oldest entries in O(1) per eviction
    while (this.lastSentByKey.size > this.maxEntries) {
      const oldestKey = this.lastSentByKey.keys().next().value;
      if (oldestKey === undefined) break;
      this.lastSentByKey.delete(oldestKey);
    }
  }

  getRemainingMs(key, now = Date.now()) {
    const k = String(key || '').trim() || 'unknown';
    const lastTs = this.lastSentByKey.get(k);
    if (!lastTs) return 0;
    const elapsed = now - lastTs;
    return elapsed >= this.cooldownMs ? 0 : this.cooldownMs - elapsed;
  }

  tryAcquire(key, now = Date.now()) {
    const k = String(key || '').trim() || 'unknown';
    this._prune(now);
    if (this.inFlightKeys.has(k)) {
      return {
        ok: false,
        retryAfterMs: this.cooldownMs,
        retryAfterSec: Math.ceil(this.cooldownMs / 1000),
        reason: 'inflight',
      };
    }
    const remaining = this.getRemainingMs(k, now);
    if (remaining > 0) {
      return {
        ok: false,
        retryAfterMs: remaining,
        retryAfterSec: Math.max(1, Math.ceil(remaining / 1000)),
        reason: 'cooldown',
      };
    }
    this.inFlightKeys.add(k);
    // Delete then set so Map preserves oldest-to-newest insertion order for O(1) eviction
    if (this.lastSentByKey.has(k)) this.lastSentByKey.delete(k);
    this.lastSentByKey.set(k, now);
    if (this.lastSentByKey.size > this.maxEntries) {
      const oldestKey = this.lastSentByKey.keys().next().value;
      if (oldestKey !== undefined && oldestKey !== k) {
        this.lastSentByKey.delete(oldestKey);
      }
    }
    return {
      ok: true,
      retryAfterMs: 0,
      retryAfterSec: 0,
      nextAllowedAt: now + this.cooldownMs,
      release: () => {
        this.inFlightKeys.delete(k);
      },
    };
  }

  reset() {
    this.lastSentByKey.clear();
    this.inFlightKeys.clear();
    this._lastPruneAt = 0;
  }
}

const defaultHotlineLimiter = new HotlineRateLimiter();

module.exports = {
  HOTLINE_COOLDOWN_MS,
  MAX_USERNAME_LEN,
  MAX_HOTLINE_MSG_LEN,
  DEFAULT_ADMIN_IPS,
  isPublicModeEnabled,
  isTrustCfHeaderEnabled,
  normalizeIp,
  isLoopbackIp,
  isPrivateOrLoopbackIp,
  getTrustedAdminIpSet,
  isTrustedAdminIp,
  isTrustedProxySocket,
  isProxySecretConfigured,
  isProxySecretAuthorized,
  isAdminGateConfigured,
  isAdminGateAuthorized,
  hasProxyIndicators,
  resolveClientContext,
  attachAccessContext,
  requireAdmin,
  sanitizeListenerName,
  sanitizeHotlineMessage,
  HotlineRateLimiter,
  defaultHotlineLimiter,
};
