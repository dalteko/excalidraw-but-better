// The "errors are prompts" audit: every 4xx/5xx path we can reach must return
// a JSON body whose message contains actionable next-step text — a URL to act
// on and enough words to act without any other context.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, api, provision } from './helpers.js';

let s;
let kv;
let site;
before(async () => {
  s = await startServer({ ADMIN_TOKEN: 'test-admin' });
  kv = await provision(s.base, 'kv');
  site = await provision(s.base, 'site');
});
after(async () => { await s.stop(); });

function assertPromptShaped(name, r) {
  assert.ok(r.status >= 400 && r.status < 600, `${name}: expected an error status, got ${r.status}`);
  assert.ok(r.json?.error, `${name}: error envelope missing: ${r.text}`);
  const { code, message } = r.json.error;
  assert.ok(code, `${name}: error.code missing`);
  assert.ok(message.length >= 60, `${name}: message too short to be actionable: "${message}"`);
  assert.match(message, /https?:\/\//, `${name}: message has no URL to act on: "${message}"`);
}

test('every reachable error path is prompt-shaped', async () => {
  const cases = {
    'no key': () => api(s.base, 'GET', `/v1/kv/${kv.resource_id}`),
    'bad bearer format': () => api(s.base, 'GET', `/v1/kv/${kv.resource_id}`, { headers: { Authorization: 'Basic zzz' } }),
    'wrong key': () => api(s.base, 'GET', `/v1/kv/${kv.resource_id}`, { key: 'pk_totallywrongkeyvalue0000000' }),
    'unknown resource': () => api(s.base, 'GET', '/v1/kv/kv_nope', { key: kv.api_key }),
    'wrong resource type': () => api(s.base, 'GET', `/v1/kv/${site.resource_id}`, { key: site.api_key }),
    'unknown route': () => api(s.base, 'GET', '/v1/databases/create'),
    'wrong method on real route': () => api(s.base, 'DELETE', '/v1/provision'),
    'provision without type': () => api(s.base, 'POST', '/v1/provision', { json: {} }),
    'provision bad json': () => api(s.base, 'POST', '/v1/provision', { body: '{', headers: { 'Content-Type': 'application/json' } }),
    'bad slug': () => api(s.base, 'POST', '/v1/provision', { json: { type: 'site', slug: '!!' } }),
    'rollback bad version': async () => {
      await api(s.base, 'PUT', `/v1/sites/${site.resource_id}`, { key: site.api_key, body: '<p>x</p>', headers: { 'Content-Type': 'text/html' } });
      return api(s.base, 'POST', `/v1/sites/${site.resource_id}/rollback`, { key: site.api_key, json: { version: 99 } });
    },
    'gate bad mode': () => api(s.base, 'POST', `/v1/sites/${site.resource_id}/gate`, { key: site.api_key, json: { mode: 'vip' } }),
    'gate missing password': () => api(s.base, 'POST', `/v1/sites/${site.resource_id}/gate`, { key: site.api_key, json: { mode: 'password' } }),
    'deploy bad files payload': () => api(s.base, 'PUT', `/v1/sites/${site.resource_id}`, { key: site.api_key, json: { nope: true } }),
    'deploy traversal path': () => api(s.base, 'PUT', `/v1/sites/${site.resource_id}`, { key: site.api_key, json: { files: { '../x': 'y' } } }),
    'kv missing key': () => api(s.base, 'GET', `/v1/kv/${kv.resource_id}/absent`, { key: kv.api_key }),
    'form unknown public post': () => api(s.base, 'POST', '/f/form_nope', { json: { a: 1 } }),
    'backup invalid email': () => api(s.base, 'POST', `/v1/resources/${kv.resource_id}/backup`, { key: kv.api_key, json: { email: 'nope' } }),
    'recover invalid email': () => api(s.base, 'POST', '/v1/recover', { json: { email: 'nope' } }),
    'webhook in dev mode': () => api(s.base, 'POST', '/v1/webhooks/stripe', { json: { type: 'invoice.paid' } }),
    'simulate bad event': () => api(s.base, 'POST', '/dev/stripe/simulate', { json: { resource_id: kv.resource_id, event: 'jackpot' } }),
    'admin without token': () => api(s.base, 'POST', '/v1/admin/takedown', { json: { resource_id: kv.resource_id } }),
    'proxy call unconfigured': async () => {
      const p = await provision(s.base, 'proxy');
      return api(s.base, 'GET', `/p/${p.resource_id}/x`);
    },
    'proxy bad target': async () => {
      const p = await provision(s.base, 'proxy');
      return api(s.base, 'PUT', `/v1/proxy/${p.resource_id}`, { key: p.api_key, json: { target: 'not a url' } });
    },
    'login where users disabled': () => api(s.base, 'POST', `/u/${site.resource_id}/login`, { json: { email: 'x@example.com' } }),
    'me without token': async () => {
      const enabled = await provision(s.base, 'site');
      await api(s.base, 'POST', `/v1/sites/${enabled.resource_id}/users`, { key: enabled.api_key, json: { enabled: true } });
      return api(s.base, 'GET', `/u/${enabled.resource_id}/me`);
    },
    'users toggle bad body': () => api(s.base, 'POST', `/v1/sites/${site.resource_id}/users`, { key: site.api_key, json: { enabled: 'yes' } }),
    'domain invalid': () => api(s.base, 'POST', `/v1/sites/${site.resource_id}/domain`, { key: site.api_key, json: { domain: '!!' } }),
  };

  for (const [name, run] of Object.entries(cases)) {
    assertPromptShaped(name, await run());
  }
});

test('site JSON 401s for gated sites are prompt-shaped', async () => {
  const gated = await provision(s.base, 'site', { slug: 'gated-err' });
  await api(s.base, 'PUT', `/v1/sites/${gated.resource_id}`, { key: gated.api_key, body: '<p>x</p>', headers: { 'Content-Type': 'text/html' } });
  await api(s.base, 'POST', `/v1/sites/${gated.resource_id}/gate`, { key: gated.api_key, json: { mode: 'password', password: 'x' } });
  assertPromptShaped('gated site JSON', await api(s.base, 'GET', '/s/gated-err/'));
});

test('the canonical 401 names provision and no-signup, per the PRD', async () => {
  const r = await api(s.base, 'GET', `/v1/kv/${kv.resource_id}`);
  assert.equal(r.status, 401);
  assert.ok(r.json.error.message.includes(`POST ${s.base}/v1/provision`));
  assert.ok(r.json.error.message.toLowerCase().includes('no signup'));
});
