import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, api, provision, rawGet } from './helpers.js';

let s;
before(async () => { s = await startServer(); });
after(async () => { await s.stop(); });

test('single-HTML deploy serves at the slug URL with footer + noindex', async () => {
  const r = await provision(s.base, 'site', { slug: 'hello-site' });
  const dep = await api(s.base, 'PUT', `/v1/sites/${r.resource_id}`, {
    key: r.api_key, body: '<!doctype html><html><body><h1>hi</h1></body></html>',
    headers: { 'Content-Type': 'text/html' },
  });
  assert.equal(dep.status, 200);
  assert.equal(dep.json.version, 1);

  const page = await api(s.base, 'GET', '/s/hello-site/');
  assert.equal(page.status, 200);
  assert.ok(page.text.includes('<h1>hi</h1>'));
  assert.ok(page.text.includes('made by asking AI'));
  assert.ok(page.text.includes('/abuse'));
  assert.equal(page.headers.get('x-robots-tag'), 'noindex');
});

test('multi-file JSON deploy: subpaths, mime types, base64 binaries', async () => {
  const r = await provision(s.base, 'site');
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const dep = await api(s.base, 'PUT', `/v1/sites/${r.resource_id}`, {
    key: r.api_key,
    json: {
      files: {
        'index.html': '<!doctype html><body>root</body>',
        'app.js': 'console.log(1)',
        'style.css': 'body{margin:0}',
        'docs/index.html': '<!doctype html><body>docs</body>',
        'img/dot.png': { base64: png.toString('base64') },
      },
    },
  });
  assert.equal(dep.status, 200);
  assert.equal(dep.json.files.length, 5);

  const slug = new URL(dep.json.url).pathname.split('/')[2];
  const js = await api(s.base, 'GET', `/s/${slug}/app.js`);
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type'), /javascript/);
  assert.ok(!js.text.includes('made by asking AI'), 'footer only on HTML');

  const css = await api(s.base, 'GET', `/s/${slug}/style.css`);
  assert.match(css.headers.get('content-type'), /text\/css/);

  // Directory path resolves to its index.html.
  const docs = await api(s.base, 'GET', `/s/${slug}/docs/`);
  assert.ok(docs.text.includes('docs'));
  const docsNoSlash = await api(s.base, 'GET', `/s/${slug}/docs`);
  assert.ok(docsNoSlash.text.includes('docs'));

  const img = await fetch(`${s.base}/s/${slug}/img/dot.png`);
  assert.equal(img.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await img.arrayBuffer()), png);
});

test('deploys are immutable snapshots; rollback is one call', async () => {
  const r = await provision(s.base, 'site', { slug: 'versioned-app' });
  const put = (html) => api(s.base, 'PUT', `/v1/sites/${r.resource_id}`, {
    key: r.api_key, body: html, headers: { 'Content-Type': 'text/html' },
  });
  await put('<!doctype html><body>one</body>');
  await put('<!doctype html><body>two</body>');
  assert.ok((await api(s.base, 'GET', '/s/versioned-app/')).text.includes('two'));

  const status = await api(s.base, 'GET', `/v1/resources/${r.resource_id}`, { key: r.api_key });
  assert.equal(status.json.versions.length, 2);
  assert.equal(status.json.versions.find((v) => v.current).version, 2);

  const rb = await api(s.base, 'POST', `/v1/sites/${r.resource_id}/rollback`, { key: r.api_key, json: { version: 1 } });
  assert.equal(rb.status, 200);
  assert.ok((await api(s.base, 'GET', '/s/versioned-app/')).text.includes('one'));

  // Deploying after a rollback snapshots on top, never overwrites history.
  await put('<!doctype html><body>three</body>');
  const status2 = await api(s.base, 'GET', `/v1/resources/${r.resource_id}`, { key: r.api_key });
  assert.deepEqual(status2.json.versions.map((v) => v.version), [1, 2, 3]);
});

test('rollback to a missing version lists what exists', async () => {
  const r = await provision(s.base, 'site');
  await api(s.base, 'PUT', `/v1/sites/${r.resource_id}`, { key: r.api_key, body: '<p>x</p>', headers: { 'Content-Type': 'text/html' } });
  const rb = await api(s.base, 'POST', `/v1/sites/${r.resource_id}/rollback`, { key: r.api_key, json: { version: 9 } });
  assert.equal(rb.status, 400);
  assert.ok(rb.json.error.message.includes('[1]'));
});

test('password gate: browser gets the password page, agents get a prompt-shaped 401, unlock works, gate survives deploys', async () => {
  const r = await provision(s.base, 'site', { slug: 'secret-app' });
  const put = (html) => api(s.base, 'PUT', `/v1/sites/${r.resource_id}`, {
    key: r.api_key, body: html, headers: { 'Content-Type': 'text/html' },
  });
  await put('<!doctype html><body>secret v1</body>');
  await api(s.base, 'POST', `/v1/sites/${r.resource_id}/gate`, { key: r.api_key, json: { mode: 'password', password: 'openup' } });

  // Agent-ish request (no Accept: text/html): JSON 401 with next steps.
  const asAgent = await api(s.base, 'GET', '/s/secret-app/');
  assert.equal(asAgent.status, 401);
  assert.equal(asAgent.json.error.code, 'password_required');
  assert.ok(asAgent.json.error.message.includes('/gate'));

  // Browser-ish request: styled password page.
  const asBrowser = await api(s.base, 'GET', '/s/secret-app/', { headers: { Accept: 'text/html' } });
  assert.equal(asBrowser.status, 401);
  assert.ok(asBrowser.text.includes('password-protected'));
  assert.ok(asBrowser.text.includes('__unlock'));

  // Wrong password re-prompts.
  const bad = await fetch(`${s.base}/s/secret-app/__unlock`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'password=nope',
  });
  assert.equal(bad.status, 401);

  // Correct password sets the gate cookie; the cookie then unlocks the site.
  const good = await fetch(`${s.base}/s/secret-app/__unlock`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'password=openup', redirect: 'manual',
  });
  assert.equal(good.status, 303);
  const cookie = good.headers.get('set-cookie').split(';')[0];
  const unlocked = await api(s.base, 'GET', '/s/secret-app/', { headers: { Cookie: cookie, Accept: 'text/html' } });
  assert.equal(unlocked.status, 200);
  assert.ok(unlocked.text.includes('secret v1'));

  // Gate state survives a redeploy.
  await put('<!doctype html><body>secret v2</body>');
  assert.equal((await api(s.base, 'GET', '/s/secret-app/')).status, 401);
  const stillUnlocked = await api(s.base, 'GET', '/s/secret-app/', { headers: { Cookie: cookie } });
  assert.ok(stillUnlocked.text.includes('secret v2'));

  // Ungate.
  await api(s.base, 'POST', `/v1/sites/${r.resource_id}/gate`, { key: r.api_key, json: { mode: 'public' } });
  assert.equal((await api(s.base, 'GET', '/s/secret-app/')).status, 200);
});

test('deploy size cap returns 413 stating the cap', async () => {
  const small = await startServer({ SITE_MAX_BYTES: '1000' });
  try {
    const r = await provision(small.base, 'site');
    const dep = await api(small.base, 'PUT', `/v1/sites/${r.resource_id}`, {
      key: r.api_key, body: `<!doctype html><body>${'x'.repeat(2000)}</body>`, headers: { 'Content-Type': 'text/html' },
    });
    assert.equal(dep.status, 413);
    assert.ok(dep.json.error.message.includes('1000'));
  } finally {
    await small.stop();
  }
});

test('path traversal and absolute paths are rejected', async () => {
  const r = await provision(s.base, 'site');
  for (const path of ['../evil.html', 'a/../../b.html', 'a//b.html']) {
    const dep = await api(s.base, 'PUT', `/v1/sites/${r.resource_id}`, {
      key: r.api_key, json: { files: { [path]: 'x' } },
    });
    assert.equal(dep.status, 400, `path "${path}" should be rejected`);
  }
});

test('auth failures route the agent back to the happy path', async () => {
  const r = await provision(s.base, 'site');
  const noKey = await api(s.base, 'PUT', `/v1/sites/${r.resource_id}`, { body: '<p>x</p>', headers: { 'Content-Type': 'text/html' } });
  assert.equal(noKey.status, 401);
  assert.ok(noKey.json.error.message.includes('/v1/provision'));
  assert.ok(noKey.json.error.message.includes('no signup'));

  const wrong = await api(s.base, 'PUT', `/v1/sites/${r.resource_id}`, { key: 'pk_wrongwrongwrongwrongwrongwr', body: '<p>x</p>', headers: { 'Content-Type': 'text/html' } });
  assert.equal(wrong.status, 403);
  assert.ok(wrong.json.error.message.includes('recover'));
});

test('site endpoints reject non-site resources with a type explanation', async () => {
  const kv = await provision(s.base, 'kv');
  const dep = await api(s.base, 'PUT', `/v1/sites/${kv.resource_id}`, { key: kv.api_key, body: '<p>x</p>', headers: { 'Content-Type': 'text/html' } });
  assert.equal(dep.status, 400);
  assert.ok(dep.json.error.message.includes('"kv"'));
});

test('unknown slug and empty site get friendly pages', async () => {
  const missing = await api(s.base, 'GET', '/s/never-existed/', { headers: { Accept: 'text/html' } });
  assert.equal(missing.status, 404);
  assert.ok(missing.text.includes('no site'));

  const r = await provision(s.base, 'site', { slug: 'empty-site' });
  const empty = await api(s.base, 'GET', '/s/empty-site/', { headers: { Accept: 'text/html' } });
  assert.equal(empty.status, 200);
  assert.ok(empty.text.includes('Nothing deployed yet'));
  assert.ok(r.resource_id.startsWith('site_'));
});

test('Host-header routing serves sites on wildcard subdomains in production mode', async () => {
  const prod = await startServer({ SITE_DOMAIN: 'port3000.app' });
  try {
    const r = await provision(prod.base, 'site', { slug: 'wild-app' });
    assert.equal(r.url, 'https://wild-app.port3000.app/');
    await api(prod.base, 'PUT', `/v1/sites/${r.resource_id}`, { key: r.api_key, body: '<!doctype html><body>via host</body>', headers: { 'Content-Type': 'text/html' } });
    const page = await rawGet(prod.base, '/', { Host: 'wild-app.port3000.app' });
    assert.equal(page.status, 200);
    assert.ok(page.text.includes('via host'));
    // The apex still serves the landing page.
    const apex = await rawGet(prod.base, '/', { Host: 'port3000.app' });
    assert.ok(apex.text.includes('a better localhost'));
  } finally {
    await prod.stop();
  }
});
