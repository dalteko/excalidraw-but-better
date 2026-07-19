// End-user magic-link auth: the whole login lifecycle through the dev outbox,
// stable user ids, session validity, caps, and the enable/disable switch.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, api, provision, outbox, firstLink } from './helpers.js';

let s;
before(async () => { s = await startServer(); });
after(async () => { await s.stop(); });

async function siteWithUsers() {
  const site = await provision(s.base, 'site');
  const en = await api(s.base, 'POST', `/v1/sites/${site.resource_id}/users`, { key: site.api_key, json: { enabled: true } });
  assert.equal(en.status, 200);
  assert.ok(en.json.message.includes('#p3_token'));
  return site;
}

async function loginAndVerify(site, address) {
  const login = await api(s.base, 'POST', `/u/${site.resource_id}/login`, { json: { email: address } });
  assert.equal(login.status, 200, login.text);
  const mails = (await outbox(s.base, address)).filter((m) => /Sign in/.test(m.subject));
  const link = firstLink(mails[mails.length - 1]);
  const verify = await fetch(link, { headers: { Accept: 'application/json' } });
  assert.equal(verify.status, 200);
  return verify.json();
}

test('full login lifecycle: enable → login email → verify → me', async () => {
  const site = await siteWithUsers();
  const session = await loginAndVerify(site, 'visitor@example.com');
  assert.match(session.user_id, /^u_/);
  assert.match(session.token, /^ut_/);

  const me = await api(s.base, 'GET', `/u/${site.resource_id}/me`, { key: session.token });
  assert.equal(me.status, 200);
  assert.equal(me.json.user_id, session.user_id);
  assert.equal(me.json.email, 'visitor@example.com');

  // Owner sees the user; visitor emails are the owner's data.
  const list = await api(s.base, 'GET', `/v1/sites/${site.resource_id}/users`, { key: site.api_key });
  assert.equal(list.json.count, 1);
  assert.equal(list.json.users[0].user_id, session.user_id);
});

test('same email gets the same stable user_id across logins', async () => {
  const site = await siteWithUsers();
  const first = await loginAndVerify(site, 'repeat@example.com');
  const second = await loginAndVerify(site, 'repeat@example.com');
  assert.equal(first.user_id, second.user_id);
  assert.notEqual(first.token, second.token, 'each login is a fresh session');
});

test('browser verify redirects to the site with the token in the fragment', async () => {
  const site = await siteWithUsers();
  await api(s.base, 'POST', `/u/${site.resource_id}/login`, { json: { email: 'browser@example.com' } });
  const mail = (await outbox(s.base, 'browser@example.com'))[0];
  const res = await fetch(firstLink(mail), { headers: { Accept: 'text/html' }, redirect: 'manual' });
  assert.equal(res.status, 302);
  const location = res.headers.get('location');
  assert.ok(location.includes(`/s/`), 'redirects to the site');
  assert.match(location, /#p3_token=ut_/);
});

test('magic links are single-use', async () => {
  const site = await siteWithUsers();
  await api(s.base, 'POST', `/u/${site.resource_id}/login`, { json: { email: 'once@example.com' } });
  const link = firstLink((await outbox(s.base, 'once@example.com'))[0]);
  assert.equal((await fetch(link, { headers: { Accept: 'application/json' } })).status, 200);
  assert.equal((await fetch(link, { headers: { Accept: 'application/json' } })).status, 410);
});

test('me rejects missing and bogus tokens with next steps', async () => {
  const site = await siteWithUsers();
  const missing = await api(s.base, 'GET', `/u/${site.resource_id}/me`);
  assert.equal(missing.status, 401);
  assert.ok(missing.json.error.message.includes(`/u/${site.resource_id}/login`));
  const bogus = await api(s.base, 'GET', `/u/${site.resource_id}/me`, { key: 'ut_bogusbogusbogusbogusbogusbo' });
  assert.equal(bogus.status, 401);
  assert.ok(bogus.json.error.message.includes('magic link') || bogus.json.error.message.includes('Sign in again'));
});

test('auth endpoints refuse sites that have not enabled users', async () => {
  const site = await provision(s.base, 'site');
  const r = await api(s.base, 'POST', `/u/${site.resource_id}/login`, { json: { email: 'x@example.com' } });
  assert.equal(r.status, 409);
  assert.ok(r.json.error.message.includes(`{"enabled":true}`));
});

test('disabling users invalidates the surface; re-enabling revives records', async () => {
  const site = await siteWithUsers();
  const session = await loginAndVerify(site, 'toggle@example.com');
  await api(s.base, 'POST', `/v1/sites/${site.resource_id}/users`, { key: site.api_key, json: { enabled: false } });
  assert.equal((await api(s.base, 'GET', `/u/${site.resource_id}/me`, { key: session.token })).status, 409);
  await api(s.base, 'POST', `/v1/sites/${site.resource_id}/users`, { key: site.api_key, json: { enabled: true } });
  assert.equal((await api(s.base, 'GET', `/u/${site.resource_id}/me`, { key: session.token })).status, 200);
});

test('user cap pauses new sign-ins but not existing users', async () => {
  const capped = await startServer({ USERS_MAX_PER_SITE: '1' });
  try {
    const site = await provision(capped.base, 'site');
    await api(capped.base, 'POST', `/v1/sites/${site.resource_id}/users`, { key: site.api_key, json: { enabled: true } });
    await api(capped.base, 'POST', `/u/${site.resource_id}/login`, { json: { email: 'first@example.com' } });
    const mail = (await outbox(capped.base, 'first@example.com'))[0];
    await fetch(firstLink(mail), { headers: { Accept: 'application/json' } });

    const newcomer = await api(capped.base, 'POST', `/u/${site.resource_id}/login`, { json: { email: 'second@example.com' } });
    assert.equal(newcomer.status, 413);
    assert.ok(newcomer.json.error.message.includes('1-user cap'));

    const existing = await api(capped.base, 'POST', `/u/${site.resource_id}/login`, { json: { email: 'first@example.com' } });
    assert.equal(existing.status, 200);
  } finally {
    await capped.stop();
  }
});

test('login validates the email and rate-limits per IP', async () => {
  const site = await siteWithUsers();
  const bad = await api(s.base, 'POST', `/u/${site.resource_id}/login`, { json: { email: 'nope' } });
  assert.equal(bad.status, 400);

  const tight = await startServer({ LOGIN_RATE_LIMIT_PER_HOUR: '1' });
  try {
    const site2 = await provision(tight.base, 'site');
    await api(tight.base, 'POST', `/v1/sites/${site2.resource_id}/users`, { key: site2.api_key, json: { enabled: true } });
    await api(tight.base, 'POST', `/u/${site2.resource_id}/login`, { json: { email: 'a@example.com' } });
    const limited = await api(tight.base, 'POST', `/u/${site2.resource_id}/login`, { json: { email: 'b@example.com' } });
    assert.equal(limited.status, 429);
  } finally {
    await tight.stop();
  }
});
