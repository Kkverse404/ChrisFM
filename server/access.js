/**
 * [INPUT]: Express req/res objects, process.env (CHRISFM_PUBLIC_MODE, CHRISFM_ADMIN_IPS, CHRISFM_TRUSTED_PROXIES)
 * [OUTPUT]: Access role resolution (admin vs public listener), anti-spoof proxy verification, requireAdmin middleware, and 10s per-IP hotline rate limiter
 * [POS]: Public H5 (fm.kverse.cc) security & anti-abuse boundary
 */

const net = require('net');

const HOTLINE_COOLDOWN_MS = 10 * 1000;
const MAX_USERNAME_LEN = 20;
const MAX_HOTLINE_MSG_LEN = 200;

// Default admin exit/node IPs matching lax Caddy private_vps_only & trusted management nodes
const DEFAULT_ADMIN_IPS = [
  '179.255.126.9',
  '2605:52c0:2:5e7c:be24:11ff:feef:8070',
  '4.217.197.77',
  '12.22.163.181',
  '195.72.189.97',
  '192.220.21.56',
  '117.184.79.90',
];

function isPublicModeEnabled() {
  return process.env.CHRISFM_PUBLIC_MODE === '1';
}

function normalizeIp(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (s.includes(',')) {
    s = s.split(',')[0].trim();
  }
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

function getTrustedAdminIpSet() {
  const set = new Set(DEFAULT_ADMIN_IPS.map(normalizeIp).filter(Boolean));
  const extra = String(process.env.CHRISFM_ADMIN_IPS || '')
    .split(/[\s,;]+/)
    .map(normalizeIp)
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

function isTrustedProxySocket(socketIp) {
  const ip = normalizeIp(socketIp);
  if (!ip) return false;
  if (isPrivateOrLoopbackIp(ip)) return true;
  const extraProxies = String(process.env.CHRISFM_TRUSTED_PROXIES || '')
    .split(/[\s,;]+/)
    .map(normalizeIp)
    .filter(Boolean);
  return extraProxies.includes(ip);
}

function getHeader(req, name) {
  if (!req || !req.headers) return '';
  const val = req.headers[name.toLowerCase()];
  if (Array.isArray(val)) return String(val[0] || '').trim();
  return String(val || '').trim();
}

function resolveClientContext(req) {
  const socketIp = normalizeIp(req?.socket?.remoteAddress || req?.connection?.remoteAddress || req?.ip || '');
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

  const fromTrustedProxy = isTrustedProxySocket(socketIp);
  const proxyClientIp = fromTrustedProxy
    ? normalizeIp(
        getHeader(req, 'x-chrisfm-client-ip') ||
          getHeader(req, 'cf-connecting-ip') ||
          getHeader(req, 'x-forwarded-for')
      )
    : '';
  const proxyAdminGate = fromTrustedProxy ? getHeader(req, 'x-chrisfm-admin-gate') : '';

  // Direct internal/loopback connection with no proxy client header (e.g. local health check or Tailscale direct)
  if (!proxyClientIp) {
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
  constructor({ cooldownMs = HOTLINE_COOLDOWN_MS } = {}) {
    this.cooldownMs = Math.max(1000, Number(cooldownMs) || HOTLINE_COOLDOWN_MS);
    this.lastSentByKey = new Map();
    this.inFlightKeys = new Set();
  }

  _prune(now) {
    if (this.lastSentByKey.size < 500) return;
    const cutoff = now - this.cooldownMs * 6;
    for (const [k, ts] of this.lastSentByKey.entries()) {
      if (ts < cutoff) this.lastSentByKey.delete(k);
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
    this.lastSentByKey.set(k, now);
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
  isPrivateOrLoopbackIp,
  getTrustedAdminIpSet,
  isTrustedAdminIp,
  isTrustedProxySocket,
  resolveClientContext,
  attachAccessContext,
  requireAdmin,
  sanitizeListenerName,
  sanitizeHotlineMessage,
  HotlineRateLimiter,
  defaultHotlineLimiter,
};
