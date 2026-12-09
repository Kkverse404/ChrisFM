/**
 * [INPUT]: Express req/res objects, process.env (CHRISFM_PUBLIC_MODE, CHRISFM_ADMIN_IPS, CHRISFM_TRUSTED_PROXIES, CHRISFM_PROXY_SECRET)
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
  'x-chrisfm-proxy-secret',
];

function isPublicModeEnabled() {
  return process.env.CHRISFM_PUBLIC_MODE === '1';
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
  return s;
}

function ipv4ToInt(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return (((parts[0] << 24) >>> 0) + ((parts[1] << 16) >>> 0) + ((parts[2] << 8) >>> 0) + parts[3]) >>> 0;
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

function getExplicitTrustedProxySet() {
  return new Set(
    String(process.env.CHRISFM_TRUSTED_PROXIES || '')
      .split(/[\s,;]+/)
      .map(normalizeSingleIp)
      .filter(Boolean)
  );
}

function isTrustedProxySocket(socketIp) {
  const ip = normalizeSingleIp(socketIp);
  if (!ip) return false;
  if (isLoopbackIp(ip)) return true;
  if (isTunnelProxyIp(ip)) return true;
  return getExplicitTrustedProxySet().has(ip);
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

function isTrustedAdminIp(rawIp) {
  const ip = normalizeIp(rawIp);
  if (!ip) return false;
  if (isPrivateOrLoopbackIp(ip)) return true;
  return getTrustedAdminIpSet().has(ip);
}

function getHeader(req, name) {
  if (!req || !req.headers) return '';
  const val = req.headers[name.toLowerCase()];
  if (Array.isArray(val)) return String(val[0] || '').trim();
  return String(val || '').trim();
}

function hasProxyIndicators(req) {
  if (!req || !req.headers) return false;
  for (const h of PROXY_INDICATOR_HEADERS) {
    if (getHeader(req, h)) return true;
  }
  return false;
}

function timingSafeStringEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function isProxySecretAuthorized(req) {
  const expected = String(process.env.CHRISFM_PROXY_SECRET || '').trim();
  if (!expected) return true;
  const provided = getHeader(req, 'x-chrisfm-proxy-secret');
  if (!provided) return false;
  return timingSafeStringEqual(provided, expected);
}

function extractValidatedProxyClientIp(req) {
  for (const h of ['x-chrisfm-client-ip', 'cf-connecting-ip', 'x-forwarded-for']) {
    const raw = getHeader(req, h);
    if (!raw) continue;
    const ip = normalizeIp(raw);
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
  const secretOk = isProxySecretAuthorized(req);
  const canTrustProxyHeaders = fromTrustedProxy && secretOk;

  // If request carries any reverse-proxy indicators (or arrived from an explicit proxy socket),
  // strictly verify proxy trust + secret + client IP header, failing closed to listener on any gap.
  if (proxyIndicators) {
    if (!canTrustProxyHeaders) {
      return {
        role: 'listener',
        canControl: false,
        publicMode: true,
        clientIp: socketIp || 'unknown',
        socketIp,
        viaProxy: false,
      };
    }

    const proxyClientIp = extractValidatedProxyClientIp(req);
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

    const proxyAdminGate = getHeader(req, 'x-chrisfm-admin-gate');
    const isAdmin = proxyAdminGate === '1' || isTrustedAdminIp(proxyClientIp);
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
  const explicitProxies = getExplicitTrustedProxySet();
  if (socketIp && explicitProxies.has(socketIp) && !isLoopbackIp(socketIp) && !getTrustedAdminIpSet().has(socketIp)) {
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
  normalizeIp,
  isLoopbackIp,
  isPrivateOrLoopbackIp,
  getTrustedAdminIpSet,
  isTrustedAdminIp,
  isTrustedProxySocket,
  isProxySecretAuthorized,
  hasProxyIndicators,
  resolveClientContext,
  attachAccessContext,
  requireAdmin,
  sanitizeListenerName,
  sanitizeHotlineMessage,
  HotlineRateLimiter,
  defaultHotlineLimiter,
};
