const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

function httpRequest(port, method, reqPath, body = null, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== null && body !== undefined ? JSON.stringify(body) : null;
    const headers = {
      ...(payload
        ? {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(payload),
          }
        : {}),
      ...extraHeaders,
    };
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = raw ? JSON.parse(raw) : null;
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, headers: res.headers, body: json, raw });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function run() {
  let passed = 0;
  async function test(name, fn) {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  }

  console.log('Running #15 Access Gate & Proxy Secret security test suite...');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrisfm-access-gate-'));
  const prevEnv = {
    CHRISFM_DATA_DIR: process.env.CHRISFM_DATA_DIR,
    CHRISFM_DISABLE_BACKGROUND: process.env.CHRISFM_DISABLE_BACKGROUND,
    NODE_ENV: process.env.NODE_ENV,
    CHRISFM_PUBLIC_MODE: process.env.CHRISFM_PUBLIC_MODE,
    CHRISFM_PROXY_SECRET: process.env.CHRISFM_PROXY_SECRET,
    CHRISFM_ADMIN_GATE_SECRET: process.env.CHRISFM_ADMIN_GATE_SECRET,
    CHRISFM_ADMIN_IPS: process.env.CHRISFM_ADMIN_IPS,
    CHRISFM_TRUSTED_PROXIES: process.env.CHRISFM_TRUSTED_PROXIES,
    CHRISFM_TRUST_CF_HEADER: process.env.CHRISFM_TRUST_CF_HEADER,
  };

  const modsToReset = [
    'server/state.js',
    'server/access.js',
    'server/radio-engine.js',
    'server/broadcast.js',
    'server/index.js',
  ].map((rel) => require.resolve(path.join(ROOT, rel)));

  let server = null;

  try {
    process.env.CHRISFM_DATA_DIR = tmpDir;
    process.env.CHRISFM_DISABLE_BACKGROUND = '1';
    process.env.NODE_ENV = 'test';
    for (const id of modsToReset) delete require.cache[id];

    const access = require('../server/access');

    await test('AG1: syntax check passes on server/access.js and tests/access-gate.test.js', () => {
      execFileSync(process.execPath, ['--check', path.join(ROOT, 'server', 'access.js')], { stdio: 'pipe' });
      execFileSync(process.execPath, ['--check', path.join(ROOT, 'tests', 'access-gate.test.js')], { stdio: 'pipe' });
    });

    await test('AG2: secret distinctness, fail-closed proxy/admin gate, and x-chrisfm-admin-gate=0 denial', () => {
      process.env.CHRISFM_PUBLIC_MODE = '1';
      process.env.CHRISFM_PROXY_SECRET = 'test-proxy-secret-alpha-01';
      process.env.CHRISFM_ADMIN_GATE_SECRET = 'test-proxy-secret-alpha-01';
      process.env.CHRISFM_ADMIN_IPS = '203.0.113.99';
      delete process.env.CHRISFM_TRUSTED_PROXIES;
      delete process.env.CHRISFM_TRUST_CF_HEADER;

      // Distinctness: equal secrets disable admin gate completely
      assert.strictEqual(access.isProxySecretConfigured(), true);
      assert.strictEqual(access.isAdminGateConfigured(), false);
      assert.strictEqual(
        access.isAdminGateAuthorized({
          headers: {
            'x-chrisfm-admin-gate': '1',
            'x-chrisfm-admin-gate-secret': 'test-proxy-secret-alpha-01',
          },
        }),
        false
      );

      // Distinct secrets enable admin gate
      process.env.CHRISFM_ADMIN_GATE_SECRET = 'test-admin-gate-beta-02';
      assert.strictEqual(access.isAdminGateConfigured(), true);

      // Missing proxy secret fails closed even if admin gate secret + trusted proxy socket are valid
      const noProxySec = access.resolveClientContext({
        socket: { remoteAddress: '100.102.77.82' },
        headers: {
          'x-chrisfm-client-ip': '203.0.113.50',
          'x-chrisfm-admin-gate': '1',
          'x-chrisfm-admin-gate-secret': 'test-admin-gate-beta-02',
        },
      });
      assert.strictEqual(noProxySec.role, 'listener');
      assert.strictEqual(noProxySec.canControl, false);

      // Wrong proxy secret fails closed
      const wrongProxySec = access.resolveClientContext({
        socket: { remoteAddress: '100.102.77.82' },
        headers: {
          'x-chrisfm-proxy-secret': 'wrong-proxy-secret',
          'x-chrisfm-client-ip': '203.0.113.99',
          'x-chrisfm-admin-gate': '1',
          'x-chrisfm-admin-gate-secret': 'test-admin-gate-beta-02',
        },
      });
      assert.strictEqual(wrongProxySec.role, 'listener');
      assert.strictEqual(wrongProxySec.canControl, false);

      // Untrusted socket with valid secrets fails closed
      const untrustedSocket = access.resolveClientContext({
        socket: { remoteAddress: '198.51.100.10' },
        headers: {
          'x-chrisfm-proxy-secret': 'test-proxy-secret-alpha-01',
          'x-chrisfm-client-ip': '203.0.113.99',
          'x-chrisfm-admin-gate': '1',
          'x-chrisfm-admin-gate-secret': 'test-admin-gate-beta-02',
        },
      });
      assert.strictEqual(untrustedSocket.role, 'listener');
      assert.strictEqual(untrustedSocket.canControl, false);

      // Duplicate array header smuggling fails closed
      const arrayHeader = access.resolveClientContext({
        socket: { remoteAddress: '100.102.77.82' },
        headers: {
          'x-chrisfm-proxy-secret': ['test-proxy-secret-alpha-01', 'extra'],
          'x-chrisfm-client-ip': '203.0.113.50',
          'x-chrisfm-admin-gate': '1',
          'x-chrisfm-admin-gate-secret': 'test-admin-gate-beta-02',
        },
      });
      assert.strictEqual(arrayHeader.role, 'listener');
      assert.strictEqual(arrayHeader.canControl, false);

      // Explicit x-chrisfm-admin-gate: 0 denies admin even if proxied client IP is in CHRISFM_ADMIN_IPS
      const explicitZeroGate = access.resolveClientContext({
        socket: { remoteAddress: '100.102.77.82' },
        headers: {
          'x-chrisfm-proxy-secret': 'test-proxy-secret-alpha-01',
          'x-chrisfm-client-ip': '203.0.113.99',
          'x-chrisfm-admin-gate': '0',
        },
      });
      assert.strictEqual(explicitZeroGate.role, 'listener');
      assert.strictEqual(explicitZeroGate.canControl, false);
      assert.strictEqual(explicitZeroGate.clientIp, '203.0.113.99');

      // Duplicated / smuggled x-chrisfm-admin-gate headers (['1', '0'] or '1, 0') must also fail closed even when ipIsAdmin is true
      for (const smuggledGate of [['1', '0'], '1, 0', '1']) {
        const smuggledCtx = access.resolveClientContext({
          socket: { remoteAddress: '100.102.77.82' },
          headers: {
            'x-chrisfm-proxy-secret': 'test-proxy-secret-alpha-01',
            'x-chrisfm-client-ip': '203.0.113.99',
            'x-chrisfm-admin-gate': smuggledGate,
          },
        });
        assert.strictEqual(smuggledCtx.role, 'listener');
        assert.strictEqual(smuggledCtx.canControl, false);
      }

      // Valid proxy secret + valid distinct admin gate secret + x-chrisfm-admin-gate: 1 -> admin
      const validGate = access.resolveClientContext({
        socket: { remoteAddress: '100.102.77.82' },
        headers: {
          'x-chrisfm-proxy-secret': 'test-proxy-secret-alpha-01',
          'x-chrisfm-client-ip': '203.0.113.50',
          'x-chrisfm-admin-gate': '1',
          'x-chrisfm-admin-gate-secret': 'test-admin-gate-beta-02',
        },
      });
      assert.strictEqual(validGate.role, 'admin');
      assert.strictEqual(validGate.canControl, true);
      assert.strictEqual(validGate.clientIp, '203.0.113.50');
      assert.strictEqual(validGate.viaProxy, true);

      // Proxied loopback client IP with valid proxy secret (and no admin gate) still denied admin
      const proxiedLoopback = access.resolveClientContext({
        socket: { remoteAddress: '100.102.77.82' },
        headers: {
          'x-chrisfm-proxy-secret': 'test-proxy-secret-alpha-01',
          'x-chrisfm-client-ip': '127.0.0.1',
          'x-chrisfm-admin-gate': '0',
        },
      });
      assert.strictEqual(proxiedLoopback.role, 'listener');
      assert.strictEqual(proxiedLoopback.canControl, false);
    });

    await test('AG3: HTTP /api/state, /api/live & /api/live/control enforce secrets & never leak secrets in payloads', async () => {
      process.env.CHRISFM_PUBLIC_MODE = '1';
      process.env.CHRISFM_PROXY_SECRET = 'http-proxy-secret-gamma-03';
      process.env.CHRISFM_ADMIN_GATE_SECRET = 'http-admin-gate-delta-04';
      delete process.env.CHRISFM_ADMIN_IPS;

      const state = require('../server/state');
      state.setUser({ uid: 42, nickname: 'GateTest' });
      state.setSongs([{ id: 1, name: 'Test Song', artist: 'Test Artist', durationMs: 180000 }]);
      state.updateSettings({ ttsEnabled: false });

      const broadcast = require('../server/broadcast');
      broadcast.defaultBroadcast._destroyed = false;
      broadcast.defaultBroadcast.status = 'playing';
      broadcast.defaultBroadcast.currentTrack = {
        id: '1',
        name: 'Test Song',
        artist: 'Test Artist',
        durationSec: 180,
        origin: 'station',
      };

      const { app } = require('../server/index');
      server = await new Promise((resolve) => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
      });
      const port = server.address().port;

      // 1. Spoofed admin gate without secrets -> listener, 403 on control, secrets absent from payloads
      const spoofHeaders = {
        'X-ChrisFM-Client-IP': '127.0.0.1',
        'X-ChrisFM-Admin-Gate': '1',
        'X-ChrisFM-Admin-Gate-Secret': 'http-proxy-secret-gamma-03',
        'X-Forwarded-For': '203.0.113.77',
      };
      const pubState = await httpRequest(port, 'GET', '/api/state', null, spoofHeaders);
      assert.strictEqual(pubState.status, 200);
      assert.strictEqual(pubState.body.access.role, 'listener');
      assert.strictEqual(pubState.body.access.canControl, false);
      assert.strictEqual(pubState.raw.includes('http-proxy-secret-gamma-03'), false);
      assert.strictEqual(pubState.raw.includes('http-admin-gate-delta-04'), false);

      const pubLive = await httpRequest(port, 'GET', '/api/live', null, spoofHeaders);
      assert.strictEqual(pubLive.status, 200);
      assert.strictEqual(pubLive.body.access.role, 'listener');
      assert.strictEqual(pubLive.body.access.canControl, false);
      assert.strictEqual(pubLive.raw.includes('http-proxy-secret-gamma-03'), false);
      assert.strictEqual(pubLive.raw.includes('http-admin-gate-delta-04'), false);

      const pubCtrl = await httpRequest(port, 'POST', '/api/live/control', { action: 'pause' }, spoofHeaders);
      assert.strictEqual(pubCtrl.status, 403);
      assert.strictEqual(pubCtrl.body.code, 'ADMIN_ONLY');

      // 2. Valid proxy secret + admin gate = 0 -> listener, 403 on control
      const nonAdminProxyHeaders = {
        'X-ChrisFM-Proxy-Secret': 'http-proxy-secret-gamma-03',
        'X-ChrisFM-Client-IP': '203.0.113.77',
        'X-ChrisFM-Admin-Gate': '0',
      };
      const nonAdminState = await httpRequest(port, 'GET', '/api/state', null, nonAdminProxyHeaders);
      assert.strictEqual(nonAdminState.status, 200);
      assert.strictEqual(nonAdminState.body.access.role, 'listener');
      assert.strictEqual(nonAdminState.body.access.canControl, false);

      const nonAdminCtrl = await httpRequest(
        port,
        'POST',
        '/api/live/control',
        { action: 'pause' },
        nonAdminProxyHeaders
      );
      assert.strictEqual(nonAdminCtrl.status, 403);

      // 3. Valid proxy secret + admin gate = 1 + distinct admin gate secret -> admin, 200 on control, secrets never leaked
      const adminGateHeaders = {
        'X-ChrisFM-Proxy-Secret': 'http-proxy-secret-gamma-03',
        'X-ChrisFM-Client-IP': '203.0.113.77',
        'X-ChrisFM-Admin-Gate': '1',
        'X-ChrisFM-Admin-Gate-Secret': 'http-admin-gate-delta-04',
      };
      const admState = await httpRequest(port, 'GET', '/api/state', null, adminGateHeaders);
      assert.strictEqual(admState.status, 200);
      assert.strictEqual(admState.body.access.role, 'admin');
      assert.strictEqual(admState.body.access.canControl, true);
      assert.strictEqual(admState.raw.includes('http-proxy-secret-gamma-03'), false);
      assert.strictEqual(admState.raw.includes('http-admin-gate-delta-04'), false);

      const admLive = await httpRequest(port, 'GET', '/api/live', null, adminGateHeaders);
      assert.strictEqual(admLive.status, 200);
      assert.strictEqual(admLive.body.access.role, 'admin');
      assert.strictEqual(admLive.raw.includes('http-proxy-secret-gamma-03'), false);
      assert.strictEqual(admLive.raw.includes('http-admin-gate-delta-04'), false);

      const admCtrl = await httpRequest(port, 'POST', '/api/live/control', { action: 'pause' }, adminGateHeaders);
      assert.strictEqual(admCtrl.status, 200);
    });

    console.log(`\nAll ${passed} access-gate tests passed!`);
  } finally {
    if (server) await new Promise((r) => server.close(r));
    try {
      const radioEngineMod = require('../server/radio-engine');
      radioEngineMod.stopBackgroundLoops();
    } catch {
      // ignore if not loaded
    }
    try {
      const broadcastMod = require('../server/broadcast');
      broadcastMod.defaultBroadcast.destroy();
    } catch {
      // ignore if not loaded
    }
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    for (const id of modsToReset) delete require.cache[id];
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('\naccess-gate test failed:', err);
  process.exit(1);
});
