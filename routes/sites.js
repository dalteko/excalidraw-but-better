// Static site deploys. Every PUT is an immutable version snapshot; rollback is
// one call. Serving injects the port3000 footer (badge + expiry timer + abuse link).

import db from '../db.js';
import { config } from '../config.js';
import { now, isLive } from '../lib/expiry.js';
import { authResource } from '../lib/auth.js';
import { scanContent } from '../lib/scan.js';
import { injectFooter } from '../lib/footer.js';
import { json, send, readBody, readJson } from '../lib/respond.js';
import { errBadRequest, errCap } from '../lib/prompts.js';

// PUT /v1/sites/:id  — raw body is the page content (Content-Type header respected).
export async function deploy(req, res, id) {
  const auth = authResource(req, { type: 'site' });
  if (auth.body) return json(res, auth.status, auth.body);
  const r = auth.resource;
  if (r.resource_id !== id) return json(res, 403, errBadRequest('That key does not own this site.'));

  let content;
  try {
    content = await readBody(req, config.caps.siteBytes);
  } catch (e) {
    if (e.tooLarge) return json(res, 413, errCap(`site content over ${config.caps.siteBytes / 1048576}MB`));
    throw e;
  }
  if (!content.length) return json(res, 400, errBadRequest('Empty body. PUT your page (HTML/JS/CSS) as the raw request body.'));

  const contentType = req.headers['content-type'] || 'text/html; charset=utf-8';
  const scan = scanContent(content, contentType);
  if (scan.flagged) {
    return json(res, 422, {
      error: 'content_rejected',
      message:
        `This deploy was blocked by content scanning: ${scan.reasons.join('; ')}. ` +
        `port3000 does not host credential-phishing or malware. If this is a false positive, adjust the page and redeploy.`,
      reasons: scan.reasons,
    });
  }

  const version = r.current_version + 1;
  db.prepare(
    `INSERT INTO site_versions (resource_id, version, content, content_type, bytes, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(r.resource_id, version, content, contentType, content.length, now());
  db.prepare('UPDATE resources SET current_version = ? WHERE resource_id = ?').run(version, r.resource_id);

  return json(res, 200, {
    ok: true,
    version,
    url: `${config.baseUrl}/s/${r.slug}`,
    message: `Deployed version ${version}. Live at ${config.baseUrl}/s/${r.slug}. Roll back with POST /v1/sites/${r.resource_id}/rollback {"version":<n>}.`,
  });
}

// POST /v1/sites/:id/rollback  { version }
export async function rollback(req, res, id) {
  const auth = authResource(req, { type: 'site' });
  if (auth.body) return json(res, auth.status, auth.body);
  const r = auth.resource;
  if (r.resource_id !== id) return json(res, 403, errBadRequest('That key does not own this site.'));

  const body = await readJson(req, 1024).catch(() => ({}));
  const target = Number(body.version);
  const snap = db.prepare('SELECT version FROM site_versions WHERE resource_id = ? AND version = ?').get(r.resource_id, target);
  if (!snap) {
    const versions = db.prepare('SELECT version FROM site_versions WHERE resource_id = ? ORDER BY version DESC').all(r.resource_id);
    return json(res, 400, errBadRequest(`No version ${body.version}. Available: ${versions.map((v) => v.version).join(', ') || 'none'}.`));
  }
  // Roll forward by re-pointing current_version (history stays immutable).
  db.prepare('UPDATE resources SET current_version = ? WHERE resource_id = ?').run(target, r.resource_id);
  return json(res, 200, { ok: true, current_version: target, url: `${config.baseUrl}/s/${r.slug}` });
}

// POST /v1/sites/:id/gate  { mode: "public" | "password", password? }
export async function gate(req, res, id) {
  const auth = authResource(req, { type: 'site' });
  if (auth.body) return json(res, auth.status, auth.body);
  const r = auth.resource;
  if (r.resource_id !== id) return json(res, 403, errBadRequest('That key does not own this site.'));

  const body = await readJson(req, 1024).catch(() => ({}));
  const mode = body.mode === 'password' ? 'password' : 'public';
  if (mode === 'password' && !body.password) {
    return json(res, 400, errBadRequest('mode "password" needs a "password".'));
  }
  db.prepare('UPDATE resources SET gate_mode = ?, gate_password = ? WHERE resource_id = ?').run(
    mode,
    mode === 'password' ? String(body.password) : null,
    r.resource_id
  );
  return json(res, 200, { ok: true, gate_mode: mode });
}

// GET /s/:slug  — public serving (used by browsers, not agents).
export function serve(req, res, slug, query) {
  const r = db.prepare("SELECT * FROM resources WHERE slug = ? AND type = 'site'").get(slug);
  if (!r) return send(res, 404, notFoundPage(), 'text/html; charset=utf-8');
  if (r.status === 'taken_down') return send(res, 451, takedownPage(r), 'text/html; charset=utf-8');

  if (!isLive(r)) return send(res, 402, expiredPage(r), 'text/html; charset=utf-8');

  if (r.gate_mode === 'password') {
    const pw = query.get('pw');
    if (pw !== r.gate_password) return send(res, 401, passwordPage(slug), 'text/html; charset=utf-8');
  }

  const snap = db
    .prepare('SELECT content, content_type FROM site_versions WHERE resource_id = ? AND version = ?')
    .get(r.resource_id, r.current_version);
  if (!snap) return send(res, 404, emptyPage(), 'text/html; charset=utf-8');

  const isHtml = /html/i.test(snap.content_type);
  const bodyOut = isHtml ? injectFooter(snap.content.toString('utf8'), r) : snap.content;
  return send(res, 200, bodyOut, snap.content_type);
}

const shell = (title, body) =>
  `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>${title}</title>` +
  `<style>body{font:16px/1.6 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#0b0f14;color:#e2e8f0;display:grid;place-items:center;min-height:100vh;margin:0;text-align:center;padding:2rem}a{color:#67e8f9}h1{font-size:1.4rem}</style>${body}`;

const notFoundPage = () => shell('Not found', `<div><h1>Nothing here (yet)</h1><p>This link has no live site. It may have expired.</p><p><a href="${config.baseUrl}/">port3000</a></p></div>`);
const emptyPage = () => shell('Empty', `<div><h1>Provisioned, not deployed</h1><p>This site has no content yet.</p></div>`);
const expiredPage = (r) =>
  shell('Expired', `<div><h1>This page expired</h1><p>Its free 7-day window is over.</p><p><a href="${config.baseUrl}/pay/${r.resource_id}">Tap to bring it back →</a></p></div>`);
const takedownPage = (r) => shell('Removed', `<div><h1>Removed</h1><p>This resource was taken down${r.takedown_reason ? `: ${r.takedown_reason}` : ''}.</p></div>`);
const passwordPage = (slug) =>
  shell(
    'Password',
    `<form><h1>Password required</h1><p><input name=pw type=password placeholder="password" autofocus style="padding:.6rem;border-radius:8px;border:1px solid #334;background:#111;color:#eee"> <button style="padding:.6rem 1rem;border-radius:8px;border:0;background:#67e8f9;color:#04252b;font-weight:600">Enter</button></p></form>`
  );
