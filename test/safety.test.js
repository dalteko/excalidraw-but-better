// Trust & safety: content heuristics flag suspicious deploys for operator
// review, the admin takedown flag works end to end, and hosted pages stay
// unlisted (noindex, no public directory).

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, api, provision } from './helpers.js';

let s;
before(async () => { s = await startServer({ ADMIN_TOKEN: 'op-secret' }); });
after(async () => { await s.stop(); });

test('phishing-looking content is flagged for review but still deploys', async () => {
  const r = await provision(s.base, 'site', { slug: 'fishy-site' });
  const dep = await api(s.base, 'PUT', `/v1/sites/${r.resource_id}`, {
    key: r.api_key,
    body: '<!doctype html><body><h2>PayPal sign in</h2><p>Please verify your password immediately.</p></body>',
    headers: { 'Content-Type': 'text/html' },
  });
  assert.equal(dep.status, 200, 'heuristics flag, they do not block');

  const flagged = await api(s.base, 'GET', '/v1/admin/flagged', { headers: { 'X-Admin-Token': 'op-secret' } });
  assert.equal(flagged.status, 200);
  const entry = flagged.json.flagged.find((f) => f.resource_id === r.resource_id);
  assert.ok(entry, 'flagged list contains the suspicious site');
  assert.ok(entry.flagged_reason.includes('index.html'));
});

test('operator takedown flag disables serving and API operations, and can be lifted', async () => {
  const r = await provision(s.base, 'site', { slug: 'down-site' });
  await api(s.base, 'PUT', `/v1/sites/${r.resource_id}`, { key: r.api_key, body: '<p>up</p>', headers: { 'Content-Type': 'text/html' } });

  const down = await api(s.base, 'POST', '/v1/admin/takedown', {
    headers: { 'X-Admin-Token': 'op-secret' }, json: { resource_id: r.resource_id },
  });
  assert.equal(down.status, 200);

  const page = await api(s.base, 'GET', '/s/down-site/', { headers: { Accept: 'text/html' } });
  assert.equal(page.status, 410);
  assert.ok(page.text.includes('removed'));

  const op = await api(s.base, 'PUT', `/v1/sites/${r.resource_id}`, { key: r.api_key, body: '<p>again</p>', headers: { 'Content-Type': 'text/html' } });
  assert.equal(op.status, 403);
  assert.equal(op.json.error.code, 'taken_down');

  const lift = await api(s.base, 'POST', '/v1/admin/takedown', {
    headers: { 'X-Admin-Token': 'op-secret' }, json: { resource_id: r.resource_id, takedown: false },
  });
  assert.equal(lift.status, 200);
  assert.equal((await api(s.base, 'GET', '/s/down-site/')).status, 200);
});

test('admin endpoints refuse bad or missing tokens, and vanish when unconfigured', async () => {
  const noToken = await api(s.base, 'POST', '/v1/admin/takedown', { json: { resource_id: 'x' } });
  assert.equal(noToken.status, 403);
  const badToken = await api(s.base, 'GET', '/v1/admin/flagged', { headers: { 'X-Admin-Token': 'wrong' } });
  assert.equal(badToken.status, 403);

  const unconfigured = await startServer();
  try {
    const r = await api(unconfigured.base, 'GET', '/v1/admin/flagged', { headers: { 'X-Admin-Token': 'anything' } });
    assert.equal(r.status, 403, 'admin is disabled entirely without ADMIN_TOKEN');
  } finally {
    await unconfigured.stop();
  }
});

test('hosted pages are unlisted: noindex header and no public directory', async () => {
  const r = await provision(s.base, 'site', { slug: 'unlisted-app' });
  await api(s.base, 'PUT', `/v1/sites/${r.resource_id}`, { key: r.api_key, body: '<p>x</p>', headers: { 'Content-Type': 'text/html' } });
  const page = await api(s.base, 'GET', '/s/unlisted-app/');
  assert.equal(page.headers.get('x-robots-tag'), 'noindex');
  // No index of sites exists anywhere.
  for (const path of ['/s', '/s/', '/sites', '/v1/sites']) {
    const res = await api(s.base, 'GET', path);
    assert.equal(res.status, 404, `${path} must not enumerate sites`);
    assert.ok(!res.text.includes('unlisted-app'));
  }
});

test('CORS lets deployed client-side apps call the API', async () => {
  const r = await api(s.base, 'OPTIONS', '/v1/provision', { headers: { Origin: 'https://some-app.port3000.app' } });
  assert.equal(r.status, 204);
  assert.equal(r.headers.get('access-control-allow-origin'), '*');
  assert.ok(r.headers.get('access-control-allow-headers').includes('Authorization'));
});
