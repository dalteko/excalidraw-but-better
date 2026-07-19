// Secrets proxy: configuration, forwarding with header injection, secret
// redaction, origin allow-list, SSRF guard, caps, and lifecycle behavior.
// The upstream is a real local HTTP server that echoes what it receives.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { startServer, api, provision, sleep } from './helpers.js';

let s;
let upstream;
let upstreamBase;
const seen = [];

before(async () => {
  s = await startServer({ PROXY_ALLOW_PRIVATE_TARGETS: '1' });
  upstream = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body });
      res.writeHead(200, { 'Content-Type': 'application/json', 'X-Secret-Internal': 'do-not-leak' });
      res.end(JSON.stringify({ echoed: true, url: req.url }));
    });
  });
  await new Promise((r) => upstream.listen(0, r));
  upstreamBase = `http://127.0.0.1:${upstream.address().port}`;
});
after(async () => {
  await s.stop();
  upstream.closeAllConnections?.();
  await new Promise((r) => upstream.close(r));
});

async function configuredProxy(extra = {}) {
  const p = await provision(s.base, 'proxy');
  const cfg = await api(s.base, 'PUT', `/v1/proxy/${p.resource_id}`, {
    key: p.api_key,
    json: { target: `${upstreamBase}/api`, headers: { 'X-Api-Key': 'sk-supersecret-9876' }, ...extra },
  });
  assert.equal(cfg.status, 200, cfg.text);
  return p;
}

test('provision returns the 4th type with proxy instructions', async () => {
  const p = await provision(s.base, 'proxy');
  assert.match(p.resource_id, /^proxy_/);
  assert.equal(p.url, `${s.base}/p/${p.resource_id}`);
  assert.ok(p.instructions.includes('write-only'));
});

test('forwards method/path/query/body and injects the secret header', async () => {
  const p = await configuredProxy();
  seen.length = 0;
  const r = await api(s.base, 'POST', `/p/${p.resource_id}/v2/things?limit=3`, {
    key: 'pk_client_side_should_not_pass', json: { name: 'widget' },
  });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { echoed: true, url: '/api/v2/things?limit=3' });

  const hit = seen[0];
  assert.equal(hit.method, 'POST');
  assert.equal(hit.headers['x-api-key'], 'sk-supersecret-9876', 'secret injected');
  assert.equal(hit.headers.authorization, undefined, 'client auth never forwarded');
  assert.equal(hit.body, '{"name":"widget"}');
  // Upstream internals do not leak back.
  assert.equal(r.headers.get('x-secret-internal'), null);
});

test('secrets are write-only: GET shows names and last-4 only', async () => {
  const p = await configuredProxy();
  const r = await api(s.base, 'GET', `/v1/proxy/${p.resource_id}`, { key: p.api_key });
  assert.equal(r.json.headers['X-Api-Key'], '••••9876');
  assert.ok(!r.text.includes('sk-supersecret-9876'));
});

test('origin allow-list blocks and admits browser callers', async () => {
  const p = await configuredProxy({ allowed_origins: ['https://good-app.port3000.app'] });
  const blocked = await api(s.base, 'GET', `/p/${p.resource_id}/x`, { headers: { Origin: 'https://evil.example' } });
  assert.equal(blocked.status, 403);
  assert.ok(blocked.json.error.message.includes('good-app.port3000.app'));
  const ok = await api(s.base, 'GET', `/p/${p.resource_id}/x`, { headers: { Origin: 'https://good-app.port3000.app' } });
  assert.equal(ok.status, 200);
});

test('unconfigured proxy explains the configuration call', async () => {
  const p = await provision(s.base, 'proxy');
  const r = await api(s.base, 'GET', `/p/${p.resource_id}/anything`);
  assert.equal(r.status, 409);
  assert.ok(r.json.error.message.includes(`PUT ${s.base}/v1/proxy/${p.resource_id}`));
});

test('config validation: bad targets, bad headers, wrong type', async () => {
  const p = await provision(s.base, 'proxy');
  for (const target of ['not a url', 'ftp://x.example']) {
    const r = await api(s.base, 'PUT', `/v1/proxy/${p.resource_id}`, { key: p.api_key, json: { target } });
    assert.equal(r.status, 400, `target "${target}"`);
  }
  const badHeaders = await api(s.base, 'PUT', `/v1/proxy/${p.resource_id}`, {
    key: p.api_key, json: { target: `${upstreamBase}`, headers: { 'bad header': 'x' } },
  });
  assert.equal(badHeaders.status, 400);

  const kv = await provision(s.base, 'kv');
  const wrongType = await api(s.base, 'PUT', `/v1/proxy/${kv.resource_id}`, { key: kv.api_key, json: { target: upstreamBase } });
  assert.equal(wrongType.status, 400);
  assert.ok(wrongType.json.error.message.includes('"kv"'));
});

test('SSRF guard: private/loopback targets are refused when the guard is on (live-mode default)', async () => {
  const guarded = await startServer({ PROXY_ALLOW_PRIVATE_TARGETS: '0' });
  try {
    const p = await provision(guarded.base, 'proxy');
    for (const target of ['http://127.0.0.1:8080', 'http://localhost/x', 'http://169.254.169.254/latest', 'http://10.1.2.3/']) {
      const r = await api(guarded.base, 'PUT', `/v1/proxy/${p.resource_id}`, { key: p.api_key, json: { target } });
      assert.equal(r.status, 400, `target "${target}" must be refused`);
      assert.match(r.json.error.message, /private|loopback|resolve/);
    }
  } finally {
    await guarded.stop();
  }
});

test('proxy calls are rate-limited', async () => {
  const tight = await startServer({ PROXY_ALLOW_PRIVATE_TARGETS: '1', PROXY_RATE_LIMIT_PER_MINUTE: '2' });
  try {
    const p = await provision(tight.base, 'proxy');
    await api(tight.base, 'PUT', `/v1/proxy/${p.resource_id}`, { key: p.api_key, json: { target: upstreamBase } });
    let last;
    for (let i = 0; i < 4; i++) last = await api(tight.base, 'GET', `/p/${p.resource_id}/x`);
    assert.equal(last.status, 429);
  } finally {
    await tight.stop();
  }
});

test('expired proxies return the prompt-shaped 410 on the public path', async () => {
  const shortLived = await startServer({ PROXY_ALLOW_PRIVATE_TARGETS: '1', TTL_SECONDS: '1' });
  try {
    const p = await provision(shortLived.base, 'proxy');
    await api(shortLived.base, 'PUT', `/v1/proxy/${p.resource_id}`, { key: p.api_key, json: { target: upstreamBase } });
    await sleep(1200);
    const r = await api(shortLived.base, 'GET', `/p/${p.resource_id}/x`);
    assert.equal(r.status, 410);
    assert.equal(r.json.error.code, 'resource_expired');
  } finally {
    await shortLived.stop();
  }
});

test('unreachable upstream is a 502 that does not blame the caller', async () => {
  const p = await provision(s.base, 'proxy');
  await api(s.base, 'PUT', `/v1/proxy/${p.resource_id}`, { key: p.api_key, json: { target: 'http://127.0.0.1:9' } });
  const r = await api(s.base, 'GET', `/p/${p.resource_id}/x`);
  assert.equal(r.status, 502);
  assert.ok(r.json.error.message.includes('not a problem with your request'));
});
