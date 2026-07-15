import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, api, provision } from './helpers.js';

let s;
before(async () => { s = await startServer(); });
after(async () => { await s.stop(); });

test('write, read, overwrite, list — boring and flawless', async () => {
  const r = await provision(s.base, 'kv');
  const put = await api(s.base, 'PUT', `/v1/kv/${r.resource_id}/greeting`, { key: r.api_key, body: 'hello' });
  assert.equal(put.status, 200);

  const get = await api(s.base, 'GET', `/v1/kv/${r.resource_id}/greeting`, { key: r.api_key });
  assert.equal(get.status, 200);
  assert.equal(get.text, 'hello');

  await api(s.base, 'PUT', `/v1/kv/${r.resource_id}/greeting`, { key: r.api_key, body: 'hello again' });
  assert.equal((await api(s.base, 'GET', `/v1/kv/${r.resource_id}/greeting`, { key: r.api_key })).text, 'hello again');

  await api(s.base, 'PUT', `/v1/kv/${r.resource_id}/config.json`, { key: r.api_key, body: '{"a":1}' });
  const list = await api(s.base, 'GET', `/v1/kv/${r.resource_id}`, { key: r.api_key });
  assert.deepEqual(list.json.keys, ['config.json', 'greeting']);
  assert.equal(list.json.count, 2);
});

test('unicode values and url-encoded keys round-trip', async () => {
  const r = await provision(s.base, 'kv');
  await api(s.base, 'PUT', `/v1/kv/${r.resource_id}/emoji%20key`, { key: r.api_key, body: 'héllo 🌍' });
  const get = await api(s.base, 'GET', `/v1/kv/${r.resource_id}/emoji%20key`, { key: r.api_key });
  assert.equal(get.text, 'héllo 🌍');
  const list = await api(s.base, 'GET', `/v1/kv/${r.resource_id}`, { key: r.api_key });
  assert.deepEqual(list.json.keys, ['emoji key']);
});

test('missing key is a 404 that shows the write call', async () => {
  const r = await provision(s.base, 'kv');
  const get = await api(s.base, 'GET', `/v1/kv/${r.resource_id}/nope`, { key: r.api_key });
  assert.equal(get.status, 404);
  assert.equal(get.json.error.code, 'key_not_found');
  assert.ok(get.json.error.message.includes(`PUT ${s.base}/v1/kv/${r.resource_id}/nope`));
});

test('value size cap is enforced with the cap in the message', async () => {
  const small = await startServer({ KV_MAX_VALUE_BYTES: '100' });
  try {
    const r = await provision(small.base, 'kv');
    const put = await api(small.base, 'PUT', `/v1/kv/${r.resource_id}/big`, { key: r.api_key, body: 'x'.repeat(500) });
    assert.equal(put.status, 413);
    assert.ok(put.json.error.message.includes('100'));
  } finally {
    await small.stop();
  }
});

test('key-count cap blocks new keys but allows overwrites', async () => {
  const small = await startServer({ KV_MAX_KEYS: '2' });
  try {
    const r = await provision(small.base, 'kv');
    await api(small.base, 'PUT', `/v1/kv/${r.resource_id}/a`, { key: r.api_key, body: '1' });
    await api(small.base, 'PUT', `/v1/kv/${r.resource_id}/b`, { key: r.api_key, body: '2' });
    const third = await api(small.base, 'PUT', `/v1/kv/${r.resource_id}/c`, { key: r.api_key, body: '3' });
    assert.equal(third.status, 413);
    assert.ok(third.json.error.message.includes('2-key cap'));
    assert.ok(third.json.error.message.includes('provision'));
    const overwrite = await api(small.base, 'PUT', `/v1/kv/${r.resource_id}/a`, { key: r.api_key, body: 'new' });
    assert.equal(overwrite.status, 200);
  } finally {
    await small.stop();
  }
});

test('kv requires its own key and its own type', async () => {
  const r = await provision(s.base, 'kv');
  const other = await provision(s.base, 'kv');
  assert.equal((await api(s.base, 'GET', `/v1/kv/${r.resource_id}`, {})).status, 401);
  assert.equal((await api(s.base, 'GET', `/v1/kv/${r.resource_id}`, { key: other.api_key })).status, 403);

  const site = await provision(s.base, 'site');
  const asKv = await api(s.base, 'GET', `/v1/kv/${site.resource_id}`, { key: site.api_key });
  assert.equal(asKv.status, 400);
  assert.ok(asKv.json.error.message.includes('"site"'));
});

test('per-key rate limit returns a prompt-shaped 429', async () => {
  const tight = await startServer({ KEY_RATE_LIMIT_PER_MINUTE: '3' });
  try {
    const r = await provision(tight.base, 'kv');
    let last;
    for (let i = 0; i < 5; i++) {
      last = await api(tight.base, 'GET', `/v1/kv/${r.resource_id}`, { key: r.api_key });
    }
    assert.equal(last.status, 429);
    assert.ok(last.json.error.message.includes('retry'));
  } finally {
    await tight.stop();
  }
});
