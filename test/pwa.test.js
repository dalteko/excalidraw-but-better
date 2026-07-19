// PWA-by-default: every site is installable — auto manifest, generated icons,
// injected install tags — with agent-provided assets always winning.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { startServer, api, provision, rawGet } from './helpers.js';

let s;
before(async () => { s = await startServer(); });
after(async () => { await s.stop(); });

async function deployedSite(html, extra = {}) {
  const site = await provision(s.base, 'site', extra);
  const dep = await api(s.base, 'PUT', `/v1/sites/${site.resource_id}`, {
    key: site.api_key, body: html, headers: { 'Content-Type': 'text/html' },
  });
  assert.equal(dep.status, 200);
  site.slug = new URL(dep.json.url).pathname.split('/')[2];
  return site;
}

test('served HTML gets manifest, viewport, theme-color, and apple install tags injected', async () => {
  const site = await deployedSite('<!doctype html><html><head><title>My Habit Tracker</title></head><body>hi</body></html>');
  const page = await api(s.base, 'GET', `/s/${site.slug}/`);
  assert.ok(page.text.includes(`href="/s/${site.slug}/__manifest.json"`));
  assert.ok(page.text.includes('name="viewport"'));
  assert.ok(page.text.includes('name="theme-color"'));
  assert.ok(page.text.includes(`href="/s/${site.slug}/__icon-180.png"`));
  assert.ok(page.text.includes('apple-mobile-web-app-capable'));
});

test('the auto manifest is a valid standalone app manifest named after the page title', async () => {
  const site = await deployedSite('<!doctype html><html><head><title>My Habit Tracker</title></head><body>hi</body></html>');
  const manifest = await api(s.base, 'GET', `/s/${site.slug}/__manifest.json`);
  assert.equal(manifest.status, 200);
  assert.equal(manifest.json.name, 'My Habit Tracker');
  assert.equal(manifest.json.display, 'standalone');
  assert.equal(manifest.json.start_url, `/s/${site.slug}/`);
  assert.match(manifest.json.theme_color, /^#[0-9a-f]{6}$/);
  assert.equal(manifest.json.icons.length, 2);
  assert.ok(manifest.json.icons.every((i) => i.src.startsWith(`/s/${site.slug}/__icon-`)));
});

test('generated icons are real PNGs at the right dimensions, stable across requests', async () => {
  const site = await deployedSite('<!doctype html><body>x</body>');
  for (const size of [180, 192, 512]) {
    const res = await fetch(`${s.base}/s/${site.slug}/__icon-${size}.png`);
    assert.equal(res.headers.get('content-type'), 'image/png');
    const buf = Buffer.from(await res.arrayBuffer());
    assert.deepEqual([...buf.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'PNG signature');
    assert.equal(buf.readUInt32BE(16), size, 'width');
    assert.equal(buf.readUInt32BE(20), size, 'height');
    // IDAT inflates to exactly height * (1 filter byte + width RGBA bytes).
    const idatStart = buf.indexOf('IDAT') + 4;
    const idatLen = buf.readUInt32BE(buf.indexOf('IDAT') - 4);
    const raw = inflateSync(buf.subarray(idatStart, idatStart + idatLen));
    assert.equal(raw.length, size * (1 + size * 4));
  }
  const a = Buffer.from(await (await fetch(`${s.base}/s/${site.slug}/__icon-192.png`)).arrayBuffer());
  const b = Buffer.from(await (await fetch(`${s.base}/s/${site.slug}/__icon-192.png`)).arrayBuffer());
  assert.deepEqual(a, b, 'deterministic per slug');
});

test('agent-provided manifest/viewport/icons win over injection', async () => {
  const site = await provision(s.base, 'site');
  await api(s.base, 'PUT', `/v1/sites/${site.resource_id}`, {
    key: site.api_key,
    json: {
      files: {
        'index.html': '<!doctype html><html><head><link rel="manifest" href="manifest.webmanifest"><meta name="viewport" content="width=device-width"></head><body>custom</body></html>',
        'manifest.webmanifest': '{"name":"Custom","display":"standalone"}',
      },
    },
  });
  const status = await api(s.base, 'GET', `/v1/resources/${site.resource_id}`, { key: site.api_key });
  const slug = new URL(status.json.url).pathname.split('/')[2];

  const page = await api(s.base, 'GET', `/s/${slug}/`);
  assert.equal((page.text.match(/rel="manifest"/g) || []).length, 1, 'no second manifest link injected');
  assert.equal((page.text.match(/name="viewport"/g) || []).length, 1, 'no second viewport injected');
  assert.ok(page.text.includes('__icon-180.png'), 'missing pieces (apple icon) still injected');

  const wm = await api(s.base, 'GET', `/s/${slug}/manifest.webmanifest`);
  assert.equal(wm.headers.get('content-type'), 'application/manifest+json');
});

test('host mode serves the manifest at the origin root with clean paths', async () => {
  const prod = await startServer({ SITE_DOMAIN: 'port3000.app' });
  try {
    const site = await provision(prod.base, 'site', { slug: 'installable' });
    await api(prod.base, 'PUT', `/v1/sites/${site.resource_id}`, {
      key: site.api_key, body: '<!doctype html><head><title>Wild</title></head><body>x</body>', headers: { 'Content-Type': 'text/html' },
    });
    const page = await rawGet(prod.base, '/', { Host: 'installable.port3000.app' });
    assert.ok(page.text.includes('href="/__manifest.json"'));
    const manifest = await rawGet(prod.base, '/__manifest.json', { Host: 'installable.port3000.app' });
    const parsed = JSON.parse(manifest.text);
    assert.equal(parsed.start_url, '/');
    assert.equal(parsed.icons[0].src, '/__icon-192.png');
  } finally {
    await prod.stop();
  }
});

test('gated sites do not leak the page title through the manifest', async () => {
  const site = await deployedSite('<!doctype html><head><title>Secret Plans</title></head><body>x</body>');
  await api(s.base, 'POST', `/v1/sites/${site.resource_id}/gate`, { key: site.api_key, json: { mode: 'password', password: 'pw' } });
  const manifest = await api(s.base, 'GET', `/s/${site.slug}/__manifest.json`);
  assert.equal(manifest.status, 200, 'manifest stays reachable so the installed app can update');
  assert.ok(!manifest.text.includes('Secret Plans'));
  assert.equal(manifest.json.name, site.slug);
});

test('provision and deploy responses suggest Add to Home Screen every time', async () => {
  const site = await provision(s.base, 'site');
  assert.ok(site.instructions.includes('Add to Home Screen'));
  assert.ok(site.instructions.includes('mobile-first'));
  const dep = await api(s.base, 'PUT', `/v1/sites/${site.resource_id}`, {
    key: site.api_key, body: '<p>x</p>', headers: { 'Content-Type': 'text/html' },
  });
  assert.ok(dep.json.message.includes('Add to Home Screen'));
});
