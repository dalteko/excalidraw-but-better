import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, api, provision } from './helpers.js';

let s;
before(async () => { s = await startServer(); });
after(async () => { await s.stop(); });

test('public endpoint accepts form-encoded, JSON, and raw bodies with no auth', async () => {
  const r = await provision(s.base, 'form');
  assert.equal(r.url, `${s.base}/f/${r.resource_id}`);

  const formPost = await api(s.base, 'POST', `/f/${r.resource_id}`, {
    body: 'name=Ada&message=hi', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  });
  assert.equal(formPost.status, 200);
  assert.equal(formPost.json.ok, true);

  // Doubles as a webhook receiver: arbitrary JSON is stored as-is.
  const hook = await api(s.base, 'POST', `/f/${r.resource_id}`, { json: { type: 'invoice.paid', data: { amount: 500 } } });
  assert.equal(hook.status, 200);

  const raw = await api(s.base, 'POST', `/f/${r.resource_id}`, { body: 'plain text', headers: { 'Content-Type': 'text/plain' } });
  assert.equal(raw.status, 200);

  const subs = await api(s.base, 'GET', `/v1/forms/${r.resource_id}/submissions`, { key: r.api_key });
  assert.equal(subs.status, 200);
  assert.equal(subs.json.total, 3);
  assert.deepEqual(subs.json.submissions[0].data, { name: 'Ada', message: 'hi' });
  assert.deepEqual(subs.json.submissions[1].data, { type: 'invoice.paid', data: { amount: 500 } });
  assert.deepEqual(subs.json.submissions[2].data, { raw: 'plain text' });
});

test('browser form posts get a human thanks page', async () => {
  const r = await provision(s.base, 'form');
  const post = await api(s.base, 'POST', `/f/${r.resource_id}`, {
    body: 'a=1', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'text/html' },
  });
  assert.equal(post.status, 200);
  assert.ok(post.text.includes('Thanks'));
});

test('submissions paginate with limit/after', async () => {
  const r = await provision(s.base, 'form');
  for (let i = 0; i < 5; i++) {
    await api(s.base, 'POST', `/f/${r.resource_id}`, { json: { n: i } });
  }
  const page1 = await api(s.base, 'GET', `/v1/forms/${r.resource_id}/submissions?limit=2`, { key: r.api_key });
  assert.equal(page1.json.submissions.length, 2);
  assert.ok(page1.json.next_after);
  const page2 = await api(s.base, 'GET', `/v1/forms/${r.resource_id}/submissions?limit=2&after=${page1.json.next_after}`, { key: r.api_key });
  assert.deepEqual(page2.json.submissions.map((x) => x.data.n), [2, 3]);
  assert.equal(page1.json.total, 5);
});

test('submission cap is enforced with the cap and next steps in the message', async () => {
  const small = await startServer({ FORM_MAX_SUBMISSIONS: '2' });
  try {
    const r = await provision(small.base, 'form');
    await api(small.base, 'POST', `/f/${r.resource_id}`, { json: { n: 1 } });
    await api(small.base, 'POST', `/f/${r.resource_id}`, { json: { n: 2 } });
    const third = await api(small.base, 'POST', `/f/${r.resource_id}`, { json: { n: 3 } });
    assert.equal(third.status, 413);
    assert.ok(third.json.error.message.includes('2-submission cap'));
    assert.ok(third.json.error.message.includes('provision'));
  } finally {
    await small.stop();
  }
});

test('oversized submission bodies are rejected', async () => {
  const small = await startServer({ FORM_MAX_BODY_BYTES: '100' });
  try {
    const r = await provision(small.base, 'form');
    const big = await api(small.base, 'POST', `/f/${r.resource_id}`, { json: { blob: 'x'.repeat(500) } });
    assert.equal(big.status, 413);
  } finally {
    await small.stop();
  }
});

test('reading submissions requires the form key; unknown forms 404', async () => {
  const r = await provision(s.base, 'form');
  assert.equal((await api(s.base, 'GET', `/v1/forms/${r.resource_id}/submissions`, {})).status, 401);
  const missing = await api(s.base, 'POST', '/f/form_doesnotexist', { json: { a: 1 } });
  assert.equal(missing.status, 404);
  assert.ok(missing.json.error.message.includes('/v1/provision'));
});
