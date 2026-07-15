import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, api, provision } from './helpers.js';

let s;
before(async () => { s = await startServer(); });
after(async () => { await s.stop(); });

test('provision returns the full resource contract for every type', async () => {
  for (const type of ['site', 'kv', 'form']) {
    const r = await api(s.base, 'POST', '/v1/provision', { json: { type } });
    assert.equal(r.status, 201);
    const body = r.json;
    assert.match(body.resource_id, /^(site|kv|form)_/);
    assert.match(body.api_key, /^pk_[A-Za-z0-9]{28}$/);
    assert.equal(body.type, type);
    assert.ok(body.url.startsWith('http'));
    assert.ok(new Date(body.expires_at) > new Date());
    assert.ok(body.pay_link.startsWith('http'));
    // Instructions are prompts: memory snippet, backup offer, expiry + pay link.
    assert.ok(body.instructions.includes(body.api_key));
    assert.ok(body.instructions.includes('persistent memory'));
    assert.ok(body.instructions.includes('backup'));
    assert.ok(body.instructions.includes(body.pay_link));
    assert.ok(body.instructions.includes('No signup ever needed'));
  }
});

test('site urls are path-based locally and respect custom slugs', async () => {
  const r = await provision(s.base, 'site', { slug: 'my-cool-app' });
  assert.equal(r.url, `${s.base}/s/my-cool-app/`);
});

test('taken slug is a 409 that tells the agent what to do', async () => {
  await provision(s.base, 'site', { slug: 'taken-slug' });
  const r = await api(s.base, 'POST', '/v1/provision', { json: { type: 'site', slug: 'taken-slug' } });
  assert.equal(r.status, 409);
  assert.match(r.json.error.message, /different slug|auto-generated/);
});

test('invalid slugs and reserved slugs are rejected with guidance', async () => {
  for (const slug of ['a', '-lead', 'trail-', 'sp ace', 'under_score', 'api', 'www']) {
    const r = await api(s.base, 'POST', '/v1/provision', { json: { type: 'site', slug } });
    assert.equal(r.status, 400, `slug "${slug}" should be rejected`);
    assert.match(r.json.error.message, /slug/i);
  }
});

test('uppercase slugs are normalized rather than rejected (agent ergonomics)', async () => {
  const r = await provision(s.base, 'site', { slug: 'MyMixedCase' });
  assert.ok(r.url.includes('/s/mymixedcase/'));
});

test('missing or unknown type is a 400 that lists the valid types', async () => {
  for (const json of [{}, { type: 'database' }]) {
    const r = await api(s.base, 'POST', '/v1/provision', { json });
    assert.equal(r.status, 400);
    for (const t of ['"site"', '"kv"', '"form"']) assert.ok(r.json.error.message.includes(t));
  }
});

test('malformed JSON body is a 400 pointing at the docs', async () => {
  const r = await api(s.base, 'POST', '/v1/provision', {
    body: '{oops', headers: { 'Content-Type': 'application/json' },
  });
  assert.equal(r.status, 400);
  assert.ok(r.json.error.message.includes('llms.txt'));
});

test('provision is rate-limited per IP with a prompt-shaped 429', async () => {
  const tight = await startServer({ PROVISION_RATE_LIMIT_PER_HOUR: '2' });
  try {
    await provision(tight.base, 'kv');
    await provision(tight.base, 'kv');
    const r = await api(tight.base, 'POST', '/v1/provision', { json: { type: 'kv' } });
    assert.equal(r.status, 429);
    assert.match(r.json.error.message, /retry/i);
  } finally {
    await tight.stop();
  }
});
