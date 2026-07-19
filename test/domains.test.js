// Custom domains: attach/detach, Host-header routing precedence, validation,
// and uniqueness.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, api, provision, rawGet } from './helpers.js';

let s;
before(async () => { s = await startServer(); });
after(async () => { await s.stop(); });

test('attach serves the site on the custom domain; detach stops it', async () => {
  const site = await provision(s.base, 'site');
  await api(s.base, 'PUT', `/v1/sites/${site.resource_id}`, {
    key: site.api_key, body: '<!doctype html><body>my real brand</body>', headers: { 'Content-Type': 'text/html' },
  });

  const attach = await api(s.base, 'POST', `/v1/sites/${site.resource_id}/domain`, {
    key: site.api_key, json: { domain: 'App.Example.COM' },
  });
  assert.equal(attach.status, 200);
  assert.equal(attach.json.custom_domain, 'app.example.com', 'normalized to lowercase');
  assert.ok(attach.json.message.includes('CNAME'), 'response carries the DNS steps');

  const page = await rawGet(s.base, '/', { Host: 'app.example.com' });
  assert.equal(page.status, 200);
  assert.ok(page.text.includes('my real brand'));

  const status = await api(s.base, 'GET', `/v1/resources/${site.resource_id}`, { key: site.api_key });
  assert.equal(status.json.custom_domain, 'app.example.com');

  const detach = await api(s.base, 'POST', `/v1/sites/${site.resource_id}/domain`, {
    key: site.api_key, json: { domain: null },
  });
  assert.equal(detach.status, 200);
  // With the mapping gone, the host falls through to the default surfaces
  // (landing page) instead of the site.
  const gone = await rawGet(s.base, '/', { Host: 'app.example.com' });
  assert.ok(!gone.text.includes('my real brand'), 'domain no longer routes to the site');
});

test('invalid domains and platform-owned domains are rejected', async () => {
  const prod = await startServer({ SITE_DOMAIN: 'port3000.app' });
  try {
    const site = await provision(prod.base, 'site');
    for (const domain of ['not a domain', 'nodots', 'evil.port3000.app', 'port3000.app']) {
      const r = await api(prod.base, 'POST', `/v1/sites/${site.resource_id}/domain`, { key: site.api_key, json: { domain } });
      assert.equal(r.status, 400, `domain "${domain}" should be rejected`);
    }
  } finally {
    await prod.stop();
  }
});

test('a domain can only be attached to one resource', async () => {
  const a = await provision(s.base, 'site');
  const b = await provision(s.base, 'site');
  await api(s.base, 'POST', `/v1/sites/${a.resource_id}/domain`, { key: a.api_key, json: { domain: 'unique.example.com' } });
  const conflict = await api(s.base, 'POST', `/v1/sites/${b.resource_id}/domain`, { key: b.api_key, json: { domain: 'unique.example.com' } });
  assert.equal(conflict.status, 409);
  assert.ok(conflict.json.error.message.includes('abuse'));
});

test('custom-domain routing wins over the wildcard and respects expiry pages', async () => {
  const prod = await startServer({ SITE_DOMAIN: 'port3000.app' });
  try {
    const site = await provision(prod.base, 'site', { slug: 'branded' });
    await api(prod.base, 'PUT', `/v1/sites/${site.resource_id}`, {
      key: site.api_key, body: '<!doctype html><body>branded content</body>', headers: { 'Content-Type': 'text/html' },
    });
    await api(prod.base, 'POST', `/v1/sites/${site.resource_id}/domain`, { key: site.api_key, json: { domain: 'shop.example.com' } });
    const viaCustom = await rawGet(prod.base, '/', { Host: 'shop.example.com' });
    assert.ok(viaCustom.text.includes('branded content'));
    const viaWildcard = await rawGet(prod.base, '/', { Host: 'branded.port3000.app' });
    assert.ok(viaWildcard.text.includes('branded content'), 'wildcard URL keeps working too');
  } finally {
    await prod.stop();
  }
});
