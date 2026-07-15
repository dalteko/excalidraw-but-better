// The full resource lifecycle, end to end, offline: provision → operate →
// email backup (clicking the outbox confirmation link) → simulated payments →
// grace period → expiry sweep (short TTL) → expired behavior → recovery via
// magic link with key rotation → revival by payment.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, api, provision, outbox, firstLink, sleep } from './helpers.js';
import { runSweep } from '../src/sweep.js';

test('full lifecycle: provision → operate → backup → pay → cancel → grace → expire → recover', async () => {
  // 2s free TTL, 1s paid extension, 1s grace — the whole story in seconds.
  const s = await startServer({
    TTL_SECONDS: '2',
    ONE_OFF_EXTENSION_SECONDS: '1',
    SUBSCRIPTION_PERIOD_SECONDS: '1',
    GRACE_SECONDS: '1',
    EXPIRY_WARNING_SECONDS: '3600',
    SWEEP_INTERVAL_MS: '3600000', // sweeps run manually below, deterministically
  });
  try {
    // --- provision each type ---
    const kv = await provision(s.base, 'kv');
    const site = await provision(s.base, 'site', { slug: 'lifecycle-app' });
    const form = await provision(s.base, 'form');

    // --- operate each type ---
    await api(s.base, 'PUT', `/v1/kv/${kv.resource_id}/counter`, { key: kv.api_key, body: '42' });
    await api(s.base, 'PUT', `/v1/sites/${site.resource_id}`, {
      key: site.api_key, body: '<!doctype html><body>alive</body>', headers: { 'Content-Type': 'text/html' },
    });
    await api(s.base, 'POST', `/f/${form.resource_id}`, { json: { hello: 'world' } });
    assert.ok((await api(s.base, 'GET', '/s/lifecycle-app/')).text.includes('alive'));

    // --- email backup: request, read the outbox, click the confirmation link ---
    const backup = await api(s.base, 'POST', `/v1/resources/${kv.resource_id}/backup`, {
      key: kv.api_key, json: { email: 'kev@example.com' },
    });
    assert.equal(backup.status, 200);
    const mails = await outbox(s.base, 'kev@example.com');
    assert.equal(mails.length, 1);
    assert.match(mails[0].subject, /Confirm/);
    const confirmRes = await fetch(firstLink(mails[0]));
    assert.equal(confirmRes.status, 200);
    assert.ok((await confirmRes.text()).includes('confirmed'));

    // A confirmation link is single-use.
    const again = await fetch(firstLink(mails[0]));
    assert.equal(again.status, 410);

    const statusAfterBackup = await api(s.base, 'GET', `/v1/resources/${kv.resource_id}`, { key: kv.api_key });
    assert.equal(statusAfterBackup.json.email_backup, true);

    // --- simulate payment webhook → paid_until extends ---
    const before = new Date(statusAfterBackup.json.expires_at).getTime();
    const pay = await api(s.base, 'POST', '/dev/stripe/simulate', {
      json: { resource_id: kv.resource_id, event: 'payment_succeeded' },
    });
    assert.equal(pay.status, 200);
    assert.ok(pay.json.paid_until, 'payment sets paid_until');
    const statusPaid = await api(s.base, 'GET', `/v1/resources/${kv.resource_id}`, { key: kv.api_key });
    assert.ok(new Date(statusPaid.json.paid_until).getTime() > 0);
    assert.ok(new Date(statusPaid.json.expires_at).getTime() >= before - 2000);

    // --- subscription start, then cancel → grace period begins ---
    await api(s.base, 'POST', '/dev/stripe/simulate', {
      json: { resource_id: kv.resource_id, event: 'subscription_started', email: 'kev@example.com' },
    });
    const cancel = await api(s.base, 'POST', '/dev/stripe/simulate', {
      json: { resource_id: kv.resource_id, event: 'subscription_canceled' },
    });
    assert.ok(cancel.json.grace_until, 'cancel starts the grace countdown');
    assert.ok(new Date(cancel.json.effective_expiry) >= new Date(cancel.json.grace_until));

    // --- expiry warning email goes out for confirmed-email resources ---
    runSweep(s.db, s.config, s.email);
    const warnMails = (await outbox(s.base, 'kev@example.com')).filter((m) => /expires/.test(m.subject));
    assert.equal(warnMails.length, 1);
    assert.ok(warnMails[0].text.includes(kv.resource_id));
    // ...and only once.
    runSweep(s.db, s.config, s.email);
    assert.equal((await outbox(s.base, 'kev@example.com')).filter((m) => /expires/.test(m.subject)).length, 1);

    // --- wait out TTL + paid + grace, then sweep expires everything ---
    await sleep(4200);
    const swept = runSweep(s.db, s.config, s.email);
    assert.equal(swept.expired, 3, 'all three resources expire');

    // Expired site serves the friendly page; expired API returns prompt-shaped 410.
    const deadSite = await api(s.base, 'GET', '/s/lifecycle-app/', { headers: { Accept: 'text/html' } });
    assert.equal(deadSite.status, 410);
    assert.ok(deadSite.text.includes('expired'));

    const deadKv = await api(s.base, 'GET', `/v1/kv/${kv.resource_id}/counter`, { key: kv.api_key });
    assert.equal(deadKv.status, 410);
    assert.equal(deadKv.json.error.code, 'resource_expired');
    assert.ok(deadKv.json.error.message.includes('/v1/provision'));

    const deadForm = await api(s.base, 'POST', `/f/${form.resource_id}`, { json: { late: true } });
    assert.equal(deadForm.status, 410);

    // Status still answers (so agents can see what happened and the pay link).
    const deadStatus = await api(s.base, 'GET', `/v1/resources/${kv.resource_id}`, { key: kv.api_key });
    assert.equal(deadStatus.json.status, 'expired');
    assert.ok(deadStatus.json.pay_link);

    // --- recovery via magic link: rotates the key ---
    const rec = await api(s.base, 'POST', '/v1/recover', { json: { email: 'kev@example.com' } });
    assert.equal(rec.status, 200);
    const recMails = (await outbox(s.base, 'kev@example.com')).filter((m) => /Recover/.test(m.subject));
    assert.equal(recMails.length, 1);
    const recRes = await fetch(firstLink(recMails[0]), { headers: { Accept: 'application/json' } });
    const recBody = await recRes.json();
    assert.equal(recBody.resource_id, kv.resource_id);
    assert.match(recBody.api_key, /^pk_/);
    assert.notEqual(recBody.api_key, kv.api_key);

    // Old key is dead; the new key works.
    const oldKey = await api(s.base, 'GET', `/v1/resources/${kv.resource_id}`, { key: kv.api_key });
    assert.equal(oldKey.status, 403);
    const newKey = await api(s.base, 'GET', `/v1/resources/${kv.resource_id}`, { key: recBody.api_key });
    assert.equal(newKey.status, 200);

    // Recovery links are single-use too.
    assert.equal((await fetch(firstLink(recMails[0]))).status, 410);

    // --- paying revives the expired resource, data intact ---
    await api(s.base, 'POST', '/dev/stripe/simulate', {
      json: { resource_id: kv.resource_id, event: 'payment_succeeded' },
    });
    const revived = await api(s.base, 'GET', `/v1/kv/${kv.resource_id}/counter`, { key: recBody.api_key });
    assert.equal(revived.status, 200);
    assert.equal(revived.text, '42');
  } finally {
    await s.stop();
  }
});

test('recovery is not an enumeration oracle and needs a confirmed email', async () => {
  const s = await startServer();
  try {
    const kv = await provision(s.base, 'kv');
    // Unconfirmed backup email: recovery request sends nothing.
    await api(s.base, 'POST', `/v1/resources/${kv.resource_id}/backup`, { key: kv.api_key, json: { email: 'unconfirmed@example.com' } });
    const r1 = await api(s.base, 'POST', '/v1/recover', { json: { email: 'unconfirmed@example.com' } });
    const r2 = await api(s.base, 'POST', '/v1/recover', { json: { email: 'stranger@example.com' } });
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    // Identical modulo the echoed address — no hint whether anything matched.
    assert.equal(
      r1.json.message.replaceAll('unconfirmed@example.com', 'X'),
      r2.json.message.replaceAll('stranger@example.com', 'X'),
      'responses are indistinguishable',
    );
    const mails = (await outbox(s.base)).filter((m) => /Recover/.test(m.subject));
    assert.equal(mails.length, 0);
  } finally {
    await s.stop();
  }
});

test('stripe checkout email is captured as fallback recovery', async () => {
  const s = await startServer();
  try {
    const kv = await provision(s.base, 'kv');
    await api(s.base, 'POST', '/dev/stripe/simulate', {
      json: { resource_id: kv.resource_id, event: 'payment_succeeded', email: 'buyer@example.com' },
    });
    await api(s.base, 'POST', '/v1/recover', { json: { email: 'buyer@example.com' } });
    const mails = (await outbox(s.base, 'buyer@example.com')).filter((m) => /Recover/.test(m.subject));
    assert.equal(mails.length, 1);
  } finally {
    await s.stop();
  }
});

test('backup rejects invalid emails with guidance', async () => {
  const s = await startServer();
  try {
    const kv = await provision(s.base, 'kv');
    const bad = await api(s.base, 'POST', `/v1/resources/${kv.resource_id}/backup`, { key: kv.api_key, json: { email: 'not-an-email' } });
    assert.equal(bad.status, 400);
    assert.ok(bad.json.error.message.includes('@'));
  } finally {
    await s.stop();
  }
});
