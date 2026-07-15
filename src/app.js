// The whole HTTP surface of port3000. Handlers throw ApiError for anything
// user-correctable; the top-level catch turns those into prompt-shaped JSON
// bodies (or human HTML pages on the hosted-site paths).

import { createServer } from 'node:http';
import { createHash } from 'node:crypto';

import { siteUrl } from './config.js';
import {
  getResource, getResourceBySlug, effectiveExpiry, isExpired,
} from './db.js';
import {
  generateApiKey, generateResourceId, generateToken, generateSlug,
  hashKey, keyMatches, hashPassword, passwordMatches,
} from './keys.js';
import {
  ApiError, sendError, noKey, wrongKey, notFound, expired as expiredError,
  badRequest, tooLarge, rateLimited,
} from './errors.js';
import {
  Router, readBody, parseJson, parseFormEncoded, sendJson, sendHtml, sendText,
  clientIp, parseCookies, wantsHtml,
} from './http.js';
import { RateLimiter } from './ratelimit.js';
import { scanContent, injectFooter } from './safety.js';
import { normalizeStripeEvent } from './adapters/stripe.js';
import { applyBillingEvent } from './billing.js';
import { provisionInstructions } from './instructions.js';
import * as pages from './pages.js';
import { landingHtml, llmsTxt, docsMd } from './content.js';

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,61})[a-z0-9]$/;
const RESERVED_SLUGS = new Set([
  'www', 'api', 'app', 'docs', 'dev', 'admin', 'mail', 'email', 'abuse',
  'status', 'port3000', 'pagegate', 'v1', 's', 'f', 'e', 'static', 'assets',
]);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TOKEN_TTL_MS = 24 * 3600 * 1000;

const MIME = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8', json: 'application/json',
  txt: 'text/plain; charset=utf-8', md: 'text/markdown; charset=utf-8',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  svg: 'image/svg+xml', ico: 'image/x-icon', webp: 'image/webp',
  woff2: 'font/woff2', wasm: 'application/wasm', pdf: 'application/pdf',
  mp4: 'video/mp4', webm: 'video/webm', xml: 'application/xml',
};

export function createApp({ config, db, stripe, email }) {
  const limiter = new RateLimiter();
  const router = new Router();
  const B = config.baseUrl;

  // ---------- shared helpers ----------

  function bearerKey(req) {
    const m = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || '');
    return m ? m[1] : null;
  }

  // Authenticate a request against a specific resource id (and optionally a
  // required type). Enforces per-key rate limits and expiry.
  function requireAuth(req, id, { type = null, allowExpired = false } = {}) {
    const key = bearerKey(req);
    if (!key) throw noKey(B);
    const resource = getResource(db, id);
    if (!resource) throw notFound(B);
    if (!keyMatches(key, resource.api_key_hash)) throw wrongKey(B);
    if (!limiter.allow(`key:${id}`, config.requestsPerMinutePerKey, 60_000)) {
      throw rateLimited(B, `This API key has exceeded ${config.requestsPerMinutePerKey} requests per minute.`);
    }
    if (type && resource.type !== type) {
      throw badRequest(B, `Resource ${id} is a "${resource.type}" resource, but this endpoint only works on "${type}" resources.`);
    }
    if (resource.takedown) {
      throw new ApiError(403, 'taken_down',
        `This resource was disabled by the port3000 operators for an acceptable-use violation. ` +
        `To appeal, see ${B}/abuse. To start fresh, POST ${B}/v1/provision.`);
    }
    if (!allowExpired && isExpired(resource)) throw expiredError(B, resource);
    return resource;
  }

  function resourceUrl(resource) {
    if (resource.type === 'site') return siteUrl(config, resource.slug);
    if (resource.type === 'kv') return `${B}/v1/kv/${resource.resource_id}`;
    return `${B}/f/${resource.resource_id}`;
  }

  function iso(ms) {
    return ms == null ? null : new Date(ms).toISOString();
  }

  // ---------- provision ----------

  router.post('/v1/provision', async (req, res) => {
    if (!limiter.allow(`provision:${clientIp(req)}`, config.provisionPerHourPerIp, 3600_000)) {
      throw rateLimited(B, `This IP has provisioned ${config.provisionPerHourPerIp} resources in the last hour, which is the cap.`);
    }
    const buf = await readBody(req, 4096, B);
    const body = buf.length ? parseJson(buf, B) : {};
    const type = body.type;
    if (!['site', 'kv', 'form'].includes(type)) {
      throw badRequest(B, `Provision needs a JSON body like {"type":"site"} — valid types are "site" (deploy pages/apps to a URL), "kv" (key-value data store), and "form" (submission/webhook receiver).`);
    }

    let slug = null;
    if (type === 'site') {
      if (body.slug !== undefined) {
        slug = String(body.slug).toLowerCase();
        if (!SLUG_RE.test(slug) || RESERVED_SLUGS.has(slug)) {
          throw badRequest(B, `"${slug}" is not a usable slug. Slugs are 3-63 chars of a-z, 0-9 and hyphens (no leading/trailing hyphen), and a few names are reserved. Retry with a different slug, or omit "slug" to get one auto-generated.`);
        }
        if (getResourceBySlug(db, slug)) {
          throw new ApiError(409, 'slug_taken',
            `The slug "${slug}" is already taken. Retry POST ${B}/v1/provision with a different slug, or omit "slug" to get one auto-generated.`);
        }
      } else {
        do { slug = generateSlug(); } while (getResourceBySlug(db, slug));
      }
    }

    const now = Date.now();
    const resource_id = generateResourceId(type);
    const api_key = generateApiKey();
    const expires_at = now + config.ttlSeconds * 1000;
    const pay_link = await stripe.createPayLink(resource_id);

    db.prepare(
      `INSERT INTO resources (resource_id, type, api_key_hash, expires_at, created_at, pay_link, slug)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(resource_id, type, hashKey(api_key), expires_at, now, pay_link, slug);

    const summary = {
      resource_id, api_key, type,
      url: resourceUrl({ resource_id, type, slug }),
      expires_at: iso(expires_at),
      pay_link,
    };
    sendJson(res, 201, {
      ...summary,
      instructions: provisionInstructions(config, { ...summary, expires_at_ms: expires_at }),
    });
  });

  // ---------- sites ----------

  async function parseDeployPayload(req) {
    const contentType = (req.headers['content-type'] || '').split(';')[0].trim();
    // Headroom over the site cap: JSON + base64 encoding inflate the wire
    // size (~4/3), and the decoded-bytes check below owns the friendly error.
    const buf = await readBody(req, Math.ceil(config.siteMaxBytes * 1.5) + 4096, B);

    let files;
    if (contentType === 'application/json') {
      const body = parseJson(buf, B);
      if (!body.files || typeof body.files !== 'object' || Array.isArray(body.files)) {
        throw badRequest(B, `JSON deploys need {"files": {"index.html": "<html>...", "app.js": "..."}} — file contents as strings, or {"base64":"..."} for binary files.`);
      }
      files = {};
      const entries = Object.entries(body.files);
      if (entries.length === 0) throw badRequest(B, `"files" is empty — include at least an "index.html".`);
      if (entries.length > 500) throw tooLarge(B, `Deploys are capped at 500 files (got ${entries.length}).`);
      for (const [rawPath, content] of entries) {
        const path = rawPath.replace(/^\/+/, '');
        if (!/^[\w.\-/]+$/.test(path) || path.split('/').some((seg) => seg === '..' || seg === '')) {
          throw badRequest(B, `File path "${rawPath}" is not allowed. Use relative paths made of letters, digits, ".", "-", "_" and "/" — no ".." segments.`);
        }
        if (typeof content === 'string') {
          files[path] = { t: 'text', c: content };
        } else if (content && typeof content.base64 === 'string') {
          if (!/^[A-Za-z0-9+/=\s]*$/.test(content.base64)) {
            throw badRequest(B, `File "${rawPath}" has invalid base64 content.`);
          }
          files[path] = { t: 'b64', c: content.base64.replace(/\s/g, '') };
        } else {
          throw badRequest(B, `File "${rawPath}" must be a string, or {"base64":"..."} for binary content.`);
        }
      }
    } else {
      // Single-document deploy: the body is the page.
      files = { 'index.html': { t: 'text', c: buf.toString('utf8') } };
    }

    let bytes = 0;
    for (const f of Object.values(files)) {
      bytes += f.t === 'b64' ? Math.floor(f.c.length * 3 / 4) : Buffer.byteLength(f.c);
    }
    if (bytes > config.siteMaxBytes) {
      throw tooLarge(B, `This deploy is ${bytes} bytes; sites are capped at ${config.siteMaxBytes} bytes (${Math.round(config.siteMaxBytes / 1024 / 1024)} MB) per deploy.`);
    }
    return { files, bytes };
  }

  router.put('/v1/sites/:id', async (req, res) => {
    const resource = requireAuth(req, req.params.id, { type: 'site' });
    const { files, bytes } = await parseDeployPayload(req);

    // Content heuristics: flag for operator review, never block silently.
    const textFiles = Object.fromEntries(
      Object.entries(files).filter(([, f]) => f.t === 'text').map(([p, f]) => [p, f.c]),
    );
    const flags = scanContent(textFiles);

    // Snapshots are immutable, so new versions go on top of the highest ever
    // deployed — not on top of whatever rollback currently points at.
    const { top } = db.prepare('SELECT COALESCE(MAX(version), 0) AS top FROM site_versions WHERE resource_id = ?')
      .get(resource.resource_id);
    const version = top + 1;
    const now = Date.now();
    db.prepare('INSERT INTO site_versions (resource_id, version, created_at, files, bytes) VALUES (?, ?, ?, ?, ?)')
      .run(resource.resource_id, version, now, JSON.stringify(files), bytes);
    db.prepare('UPDATE resources SET current_version = ?, flagged = flagged | ?, flagged_reason = COALESCE(?, flagged_reason) WHERE resource_id = ?')
      .run(version, flags.length ? 1 : 0, flags.length ? flags.join('; ') : null, resource.resource_id);

    sendJson(res, 200, {
      resource_id: resource.resource_id,
      version,
      url: siteUrl(config, resource.slug),
      files: Object.keys(files),
      bytes,
      message: `Deployed version ${version}. The site is live at ${siteUrl(config, resource.slug)} — every deploy is an immutable snapshot; roll back any time with POST ${B}/v1/sites/${resource.resource_id}/rollback {"version":N}.`,
    });
  });

  router.post('/v1/sites/:id/rollback', async (req, res) => {
    const resource = requireAuth(req, req.params.id, { type: 'site' });
    const body = parseJson(await readBody(req, 4096, B), B);
    const version = Number(body.version);
    const row = Number.isInteger(version)
      ? db.prepare('SELECT version FROM site_versions WHERE resource_id = ? AND version = ?').get(resource.resource_id, version)
      : null;
    if (!row) {
      const versions = db.prepare('SELECT version FROM site_versions WHERE resource_id = ? ORDER BY version').all(resource.resource_id);
      throw badRequest(B, `Version ${body.version} does not exist for this site. Available versions: [${versions.map((v) => v.version).join(', ')}]. Send {"version": N} with one of those.`);
    }
    db.prepare('UPDATE resources SET current_version = ? WHERE resource_id = ?').run(version, resource.resource_id);
    sendJson(res, 200, {
      resource_id: resource.resource_id,
      version,
      url: siteUrl(config, resource.slug),
      message: `Rolled back — the site now serves version ${version}. New deploys will still create fresh snapshots on top.`,
    });
  });

  router.post('/v1/sites/:id/gate', async (req, res) => {
    const resource = requireAuth(req, req.params.id, { type: 'site' });
    const body = parseJson(await readBody(req, 4096, B), B);
    if (body.mode === 'password') {
      if (typeof body.password !== 'string' || body.password.length < 1) {
        throw badRequest(B, `Password gating needs {"mode":"password","password":"<non-empty password>"}.`);
      }
      db.prepare("UPDATE resources SET gate_mode = 'password', gate_password_hash = ? WHERE resource_id = ?")
        .run(hashPassword(body.password), resource.resource_id);
      sendJson(res, 200, { resource_id: resource.resource_id, gate: 'password', message: `The site now asks visitors for a password. Share it with your user; remove the gate with {"mode":"public"}. The gate survives future deploys.` });
    } else if (body.mode === 'public') {
      db.prepare("UPDATE resources SET gate_mode = 'public', gate_password_hash = NULL WHERE resource_id = ?")
        .run(resource.resource_id);
      sendJson(res, 200, { resource_id: resource.resource_id, gate: 'public', message: 'The site is publicly viewable again (still unlisted — only people with the URL find it).' });
    } else {
      throw badRequest(B, `Gate needs {"mode":"public"} or {"mode":"password","password":"..."}.`);
    }
  });

  // ---------- kv ----------

  router.get('/v1/kv/:id', async (req, res) => {
    const resource = requireAuth(req, req.params.id, { type: 'kv' });
    const rows = db.prepare('SELECT key FROM kv WHERE resource_id = ? ORDER BY key').all(resource.resource_id);
    sendJson(res, 200, { resource_id: resource.resource_id, count: rows.length, keys: rows.map((r) => r.key) });
  });

  router.get('/v1/kv/:id/:key', async (req, res) => {
    const resource = requireAuth(req, req.params.id, { type: 'kv' });
    const row = db.prepare('SELECT value FROM kv WHERE resource_id = ? AND key = ?').get(resource.resource_id, req.params.key);
    if (!row) {
      throw new ApiError(404, 'key_not_found',
        `No value stored under "${req.params.key}" in this store. Write one with PUT ${B}/v1/kv/${resource.resource_id}/${encodeURIComponent(req.params.key)} (value as the raw request body), or list existing keys with GET ${B}/v1/kv/${resource.resource_id}.`);
    }
    sendText(res, 200, row.value);
  });

  router.put('/v1/kv/:id/:key', async (req, res) => {
    const resource = requireAuth(req, req.params.id, { type: 'kv' });
    const key = req.params.key;
    if (key.length > 512) throw badRequest(B, `KV keys are capped at 512 characters (got ${key.length}).`);
    const buf = await readBody(req, config.kvMaxValueBytes, B);
    const exists = db.prepare('SELECT 1 AS x FROM kv WHERE resource_id = ? AND key = ?').get(resource.resource_id, key);
    if (!exists) {
      const { n } = db.prepare('SELECT COUNT(*) AS n FROM kv WHERE resource_id = ?').get(resource.resource_id);
      if (n >= config.kvMaxKeys) {
        throw tooLarge(B, `This store has reached its ${config.kvMaxKeys}-key cap. Overwrite existing keys, or provision an additional kv resource with POST ${B}/v1/provision {"type":"kv"} — no signup needed.`);
      }
    }
    db.prepare('INSERT INTO kv (resource_id, key, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (resource_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
      .run(resource.resource_id, key, buf.toString('utf8'), Date.now());
    sendJson(res, 200, { resource_id: resource.resource_id, key, bytes: buf.length, message: `Stored. Read it back with GET ${B}/v1/kv/${resource.resource_id}/${encodeURIComponent(key)}.` });
  });

  // ---------- forms ----------

  router.get('/v1/forms/:id/submissions', async (req, res) => {
    const resource = requireAuth(req, req.params.id, { type: 'form' });
    const url = new URL(req.url, B);
    const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') ?? '50', 10) || 50, 1), 200);
    const after = parseInt(url.searchParams.get('after') ?? '0', 10) || 0;
    const rows = db.prepare('SELECT id, created_at, content_type, body FROM form_submissions WHERE resource_id = ? AND id > ? ORDER BY id LIMIT ?')
      .all(resource.resource_id, after, limit);
    const { n } = db.prepare('SELECT COUNT(*) AS n FROM form_submissions WHERE resource_id = ?').get(resource.resource_id);
    sendJson(res, 200, {
      resource_id: resource.resource_id,
      total: n,
      submissions: rows.map((r) => ({ id: r.id, created_at: iso(r.created_at), content_type: r.content_type, data: JSON.parse(r.body) })),
      next_after: rows.length === limit ? rows[rows.length - 1].id : null,
      message: rows.length === limit
        ? `There are more — fetch the next page with ?after=${rows[rows.length - 1].id}.`
        : 'That is all submissions so far.',
    });
  });

  // Public submission endpoint — works as a plain <form action> target and as
  // a generic webhook receiver (e.g. Stripe events from builders' own apps).
  router.post('/f/:id', async (req, res) => {
    if (!limiter.allow(`form:${clientIp(req)}`, config.formPostsPerMinutePerIp, 60_000)) {
      throw rateLimited(B, `Too many form submissions from this IP (cap: ${config.formPostsPerMinutePerIp}/minute).`);
    }
    const resource = getResource(db, req.params.id);
    if (!resource || resource.type !== 'form') throw notFound(B, 'form');
    if (resource.takedown) throw new ApiError(403, 'taken_down', `This form was disabled by the port3000 operators. See ${B}/abuse.`);
    if (isExpired(resource)) throw expiredError(B, resource);

    const { n } = db.prepare('SELECT COUNT(*) AS n FROM form_submissions WHERE resource_id = ?').get(resource.resource_id);
    if (n >= config.formMaxSubmissions) {
      throw tooLarge(B, `This form has reached its ${config.formMaxSubmissions}-submission cap. The owner can read+archive them via GET ${B}/v1/forms/${resource.resource_id}/submissions, or provision a fresh form with POST ${B}/v1/provision {"type":"form"}.`);
    }

    const contentType = (req.headers['content-type'] || '').split(';')[0].trim();
    const buf = await readBody(req, config.formMaxBodyBytes, B);
    let data;
    if (contentType === 'application/json') data = parseJson(buf, B);
    else if (contentType === 'application/x-www-form-urlencoded') data = parseFormEncoded(buf);
    else data = { raw: buf.toString('utf8') };

    db.prepare('INSERT INTO form_submissions (resource_id, created_at, content_type, body) VALUES (?, ?, ?, ?)')
      .run(resource.resource_id, Date.now(), contentType || null, JSON.stringify(data));

    if (wantsHtml(req)) {
      sendHtml(res, 200, pages.noticePage('✅ Thanks!', '<p>Your submission was received.</p>'));
    } else {
      sendJson(res, 200, { ok: true, message: 'Submission received.' });
    }
  });

  // ---------- resources: status, backup, recovery ----------

  router.get('/v1/resources/:id', async (req, res) => {
    const resource = requireAuth(req, req.params.id, { allowExpired: true });
    const out = {
      resource_id: resource.resource_id,
      type: resource.type,
      status: isExpired(resource) ? 'expired' : 'active',
      url: resourceUrl(resource),
      created_at: iso(resource.created_at),
      expires_at: iso(effectiveExpiry(resource)),
      paid_until: iso(resource.paid_until),
      grace_until: iso(resource.grace_until),
      pay_link: resource.pay_link,
      email_backup: Boolean(resource.email && resource.email_confirmed),
    };
    if (resource.type === 'site') {
      out.gate = resource.gate_mode;
      out.versions = db.prepare('SELECT version, created_at, bytes FROM site_versions WHERE resource_id = ? ORDER BY version')
        .all(resource.resource_id)
        .map((v) => ({ version: v.version, created_at: iso(v.created_at), bytes: v.bytes, current: v.version === resource.current_version }));
    }
    if (out.status === 'expired') {
      out.message = `This resource has expired. Its content is no longer served, but paying via the pay_link revives it, and a confirmed backup email can recover the key via POST ${B}/v1/recover.`;
    }
    sendJson(res, 200, out);
  });

  router.post('/v1/resources/:id/backup', async (req, res) => {
    const resource = requireAuth(req, req.params.id, { allowExpired: true });
    const body = parseJson(await readBody(req, 4096, B), B);
    const address = String(body.email ?? '').trim().toLowerCase();
    if (!EMAIL_RE.test(address)) {
      throw badRequest(B, `Backup needs {"email":"person@example.com"} — a valid address to send the one-tap confirmation to.`);
    }
    const token = generateToken();
    db.prepare('INSERT INTO email_tokens (token, resource_id, purpose, email, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(token, resource.resource_id, 'confirm', address, Date.now());
    await email.send({
      to: address,
      subject: 'Confirm your port3000 backup email',
      text:
        `An AI assistant working for you asked to set this address as the backup email for a port3000 ${resource.type} resource (${resource.resource_id}).\n\n` +
        `Confirm with one tap:\n${B}/e/confirm/${token}\n\n` +
        `Once confirmed, this address can recover the resource's API key if it's ever lost. ` +
        `If you didn't expect this, ignore this email — nothing happens without the tap.\n`,
    });
    sendJson(res, 200, {
      ok: true,
      message: `Confirmation email sent to ${address}. Tell your user to tap the link inside — the backup only activates after they confirm. Once confirmed, a lost key can be recovered via POST ${B}/v1/recover {"email":"${address}"}.`,
    });
  });

  router.post('/v1/recover', async (req, res) => {
    if (!limiter.allow(`recover:${clientIp(req)}`, config.recoverPerHourPerIp, 3600_000)) {
      throw rateLimited(B, `Too many recovery requests from this IP (cap: ${config.recoverPerHourPerIp}/hour).`);
    }
    const body = parseJson(await readBody(req, 4096, B), B);
    const address = String(body.email ?? '').trim().toLowerCase();
    if (!EMAIL_RE.test(address)) {
      throw badRequest(B, `Recovery needs {"email":"person@example.com"} — the confirmed backup (or Stripe checkout) email for the resource.`);
    }
    const matches = db.prepare('SELECT * FROM resources WHERE email = ? AND email_confirmed = 1').all(address);
    for (const resource of matches) {
      const token = generateToken();
      db.prepare('INSERT INTO email_tokens (token, resource_id, purpose, email, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(token, resource.resource_id, 'recover', address, Date.now());
      await email.send({
        to: address,
        subject: `Recover your port3000 ${resource.type} (${resource.resource_id})`,
        text:
          `Someone (probably you, or your AI assistant) asked to recover the API key for port3000 resource ${resource.resource_id}.\n\n` +
          `Open this link to rotate the key and see the new one — give it to your agent:\n${B}/e/recover/${token}\n\n` +
          `The old key stops working the moment the link is used. If this wasn't you, ignore this email.\n`,
      });
    }
    // Always the same response — no resource/email enumeration.
    sendJson(res, 200, {
      ok: true,
      message: `If ${address} is a confirmed backup email for any resources, recovery links are on their way to it. Have your user open the link — it shows a fresh API key to paste back to you (the old key is retired).`,
    });
  });

  function consumeToken(tokenValue, purpose) {
    const token = db.prepare('SELECT * FROM email_tokens WHERE token = ? AND purpose = ?').get(tokenValue, purpose);
    if (!token || token.used || Date.now() - token.created_at > TOKEN_TTL_MS) return null;
    db.prepare('UPDATE email_tokens SET used = 1 WHERE token = ?').run(tokenValue);
    return token;
  }

  router.get('/e/confirm/:token', async (req, res) => {
    const token = consumeToken(req.params.token, 'confirm');
    if (!token) return sendHtml(res, 410, pages.linkInvalidPage(B));
    db.prepare('UPDATE resources SET email = ?, email_confirmed = 1 WHERE resource_id = ?')
      .run(token.email, token.resource_id);
    sendHtml(res, 200, pages.confirmedPage(getResource(db, token.resource_id)));
  });

  router.get('/e/recover/:token', async (req, res) => {
    const token = consumeToken(req.params.token, 'recover');
    if (!token) return sendHtml(res, 410, pages.linkInvalidPage(B));
    const resource = getResource(db, token.resource_id);
    const newKey = generateApiKey();
    db.prepare('UPDATE resources SET api_key_hash = ? WHERE resource_id = ?')
      .run(hashKey(newKey), token.resource_id);
    if (wantsHtml(req)) return sendHtml(res, 200, pages.recoveredPage(resource, newKey));
    sendJson(res, 200, {
      resource_id: resource.resource_id,
      api_key: newKey,
      message: `Key rotated. The old key no longer works. Save this new key to your persistent memory and use it as "Authorization: Bearer ${newKey}".`,
    });
  });

  // ---------- billing: live webhook + dev simulator ----------

  router.post('/v1/webhooks/stripe', async (req, res) => {
    const raw = await readBody(req, 1024 * 1024, B);
    if (stripe.mode !== 'live') {
      throw badRequest(B, `This server runs the dev billing adapter (no STRIPE_SECRET_KEY set). Simulate billing events with POST ${B}/dev/stripe/simulate {"resource_id":"...","event":"payment_succeeded"}.`);
    }
    const event = stripe.verifyWebhook(raw, req.headers['stripe-signature']);
    if (!event) {
      throw new ApiError(400, 'bad_signature',
        `Webhook signature verification failed. Check that STRIPE_WEBHOOK_SECRET matches the endpoint's signing secret in the Stripe dashboard (see SETUP.md).`);
    }
    const normalized = normalizeStripeEvent(event);
    if (normalized?.resourceId) applyBillingEvent(db, config, normalized);
    sendJson(res, 200, { received: true });
  });

  router.post('/dev/stripe/simulate', async (req, res) => {
    if (stripe.mode !== 'dev') throw notFound(B, 'endpoint');
    const contentType = (req.headers['content-type'] || '').split(';')[0].trim();
    const buf = await readBody(req, 4096, B);
    const body = contentType === 'application/x-www-form-urlencoded' ? parseFormEncoded(buf) : parseJson(buf, B);
    const kinds = ['payment_succeeded', 'subscription_started', 'subscription_canceled', 'payment_failed'];
    if (!kinds.includes(body.event)) {
      throw badRequest(B, `Simulate needs {"resource_id":"...","event":"..."} where event is one of: ${kinds.join(', ')}. Optional: "email" to mimic the Stripe checkout email.`);
    }
    const result = applyBillingEvent(db, config, {
      kind: body.event,
      resourceId: body.resource_id,
      email: body.email || null,
      subscriptionId: body.event.startsWith('subscription') || body.event === 'payment_failed'
        ? `sub_dev_${body.resource_id}` : null,
    });
    if (!result.applied) throw notFound(B);
    const resource = getResource(db, body.resource_id);
    if (wantsHtml(req)) {
      return sendHtml(res, 200, pages.devPayPage(resource, B).replace('🧪 Dev-mode pay link', `✅ Simulated: ${body.event}`));
    }
    sendJson(res, 200, {
      ok: true,
      event: body.event,
      resource_id: resource.resource_id,
      paid_until: iso(resource.paid_until),
      grace_until: iso(resource.grace_until),
      effective_expiry: iso(effectiveExpiry(resource)),
    });
  });

  router.get('/dev/pay/:id', async (req, res) => {
    if (stripe.mode !== 'dev') throw notFound(B, 'endpoint');
    const resource = getResource(db, req.params.id);
    if (!resource) throw notFound(B);
    sendHtml(res, 200, pages.devPayPage(resource, B));
  });

  router.get('/dev/outbox', async (req, res) => {
    if (email.mode !== 'dev') throw notFound(B, 'endpoint');
    const url = new URL(req.url, B);
    let messages = email.listOutbox();
    const to = url.searchParams.get('to');
    if (to) messages = messages.filter((m) => m.to === to);
    sendJson(res, 200, { count: messages.length, messages });
  });

  // ---------- admin (operator-only; no dashboard — an env-var-protected endpoint) ----------

  function requireAdmin(req) {
    if (!config.adminToken || req.headers['x-admin-token'] !== config.adminToken) {
      throw new ApiError(403, 'admin_only',
        `This endpoint is for the port3000 operator. It requires the X-Admin-Token header matching the server's ADMIN_TOKEN env var (see THREAT-MODEL.md). It is not part of the public API — docs: ${B}/llms.txt.`);
    }
  }

  router.post('/v1/admin/takedown', async (req, res) => {
    requireAdmin(req);
    const body = parseJson(await readBody(req, 4096, B), B);
    const resource = getResource(db, body.resource_id);
    if (!resource) throw notFound(B);
    const on = body.takedown !== false;
    db.prepare('UPDATE resources SET takedown = ? WHERE resource_id = ?').run(on ? 1 : 0, resource.resource_id);
    sendJson(res, 200, { resource_id: resource.resource_id, takedown: on });
  });

  router.get('/v1/admin/flagged', async (req, res) => {
    requireAdmin(req);
    const rows = db.prepare('SELECT resource_id, type, slug, flagged_reason, takedown, created_at FROM resources WHERE flagged = 1').all();
    sendJson(res, 200, { count: rows.length, flagged: rows.map((r) => ({ ...r, created_at: iso(r.created_at) })) });
  });

  // ---------- docs & landing ----------

  router.get('/', async (req, res) => sendHtml(res, 200, landingHtml(config)));
  router.get('/llms.txt', async (req, res) => sendText(res, 200, llmsTxt(config)));
  router.get('/docs.md', async (req, res) => sendText(res, 200, docsMd(config), 'text/markdown; charset=utf-8'));
  router.get('/abuse', async (req, res) => sendHtml(res, 200, pages.abusePage(B)));
  router.get('/healthz', async (req, res) => sendJson(res, 200, { ok: true }));

  // ---------- hosted-site serving ----------

  function gateCookieValue(resource) {
    return createHash('sha256').update(`unlock:${resource.gate_password_hash}`).digest('hex').slice(0, 32);
  }

  function serveSite(req, res, slug, path, { hostMode = false } = {}) {
    const resource = getResourceBySlug(db, slug);
    if (!resource) {
      return sendHtml(res, 404, pages.noticePage('404 — no site here',
        `<p>There is no site at "${slug}". It may never have existed, or its slug may have been mistyped.</p>
         <p>Want your own? Your AI assistant can create one in a single API call — see <a href="${B}/llms.txt">${B}/llms.txt</a>.</p>`));
    }
    if (resource.takedown) return sendHtml(res, 410, pages.takedownPage(B));
    if (isExpired(resource)) return sendHtml(res, 410, pages.expiredPage(B));
    if (resource.current_version === 0) {
      return sendHtml(res, 200, pages.noticePage('🏗️ Nothing deployed yet',
        `<p>This site exists but has no content yet. Its owner can deploy with <code>PUT ${B}/v1/sites/:id</code>.</p>`));
    }

    // Password gate (state lives on the resource, so it survives deploys).
    if (resource.gate_mode === 'password') {
      const unlockPath = hostMode ? '/__unlock' : `/s/${slug}/__unlock`;
      const homePath = hostMode ? '/' : `/s/${slug}/`;
      if (req.method === 'POST' && path === '__unlock') {
        return readBody(req, 4096, B).then((buf) => {
          const form = parseFormEncoded(buf);
          if (form.password && passwordMatches(form.password, resource.gate_password_hash)) {
            res.writeHead(303, {
              'Set-Cookie': `p3_gate_${resource.resource_id}=${gateCookieValue(resource)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400`,
              Location: homePath,
            });
            return res.end();
          }
          return sendHtml(res, 401, pages.passwordPage(slug, unlockPath, true));
        });
      }
      const cookies = parseCookies(req);
      if (cookies[`p3_gate_${resource.resource_id}`] !== gateCookieValue(resource)) {
        if (wantsHtml(req)) return sendHtml(res, 401, pages.passwordPage(slug, unlockPath));
        return sendError(res, new ApiError(401, 'password_required',
          `This site is password-protected by its owner. A browser visiting ${siteUrl(config, slug)} gets a password page; ` +
          `if you are the owner's agent, remove or change the gate with POST ${B}/v1/sites/${resource.resource_id}/gate (authenticated with the site's API key).`), B);
      }
    }

    const versionRow = db.prepare('SELECT files FROM site_versions WHERE resource_id = ? AND version = ?')
      .get(resource.resource_id, resource.current_version);
    const files = JSON.parse(versionRow.files);

    let clean = path.replace(/^\/+/, '');
    if (clean === '' || clean.endsWith('/')) clean += 'index.html';
    const servedPath = [clean, `${clean}/index.html`, `${clean}.html`].find((cand) => files[cand]);
    if (!servedPath) {
      return sendHtml(res, 404, pages.noticePage('404 — not found on this site',
        `<p>This site has no file at <code>/${clean.replace(/</g, '&lt;')}</code>.</p>`));
    }
    const file = files[servedPath];

    const ext = servedPath.split('.').pop().toLowerCase();
    const mime = MIME[ext] ?? 'application/octet-stream';
    if (file.t === 'b64') {
      res.writeHead(200, { 'Content-Type': mime, 'X-Robots-Tag': 'noindex' });
      return res.end(Buffer.from(file.c, 'base64'));
    }
    let content = file.c;
    // Attribution + abuse-report footer on every hosted HTML page.
    if (mime.startsWith('text/html')) content = injectFooter(content, B);
    res.writeHead(200, { 'Content-Type': mime, 'X-Robots-Tag': 'noindex' });
    return res.end(content);
  }

  router.get('/s/:slug', (req, res) => serveSite(req, res, req.params.slug, ''));
  router.get('/s/:slug/*', (req, res) => serveSite(req, res, req.params.slug, req.params.wildcard));
  router.post('/s/:slug/__unlock', (req, res) => serveSite(req, res, req.params.slug, '__unlock'));

  // ---------- the server ----------

  async function handle(req, res) {
    const url = new URL(req.url, `http://${req.headers.host ?? 'localhost'}`);
    const path = url.pathname;

    // CORS: deployed client-side apps call the API cross-origin in production
    // (site at <slug>.port3000.app, API at port3000.app).
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type',
        'Access-Control-Max-Age': '86400',
      });
      return res.end();
    }

    try {
      // Host-header site routing (production wildcard subdomains).
      if (config.siteDomain) {
        const host = (req.headers.host || '').split(':')[0].toLowerCase();
        if (host.endsWith(`.${config.siteDomain}`)) {
          const slug = host.slice(0, -(config.siteDomain.length + 1));
          if (slug && !slug.includes('.') && !['www', 'api'].includes(slug)) {
            if (req.method === 'POST' && path === '/__unlock') return await serveSite(req, res, slug, '__unlock', { hostMode: true });
            return await serveSite(req, res, slug, path.slice(1), { hostMode: true });
          }
        }
      }

      const match = router.match(req.method, path);
      if (!match) {
        if (router.matchesAnyMethod(path)) {
          throw new ApiError(405, 'method_not_allowed',
            `${req.method} is not supported at ${path}. Check the method against the API reference: ${B}/llms.txt.`);
        }
        throw new ApiError(404, 'not_found',
          `Nothing lives at ${path}. The API reference with every endpoint and working curl examples is at ${B}/llms.txt — start with POST ${B}/v1/provision (no signup needed).`);
      }
      req.params = match.params;
      await match.handler(req, res);
    } catch (err) {
      if (!(err instanceof ApiError)) console.error(err);
      if (!res.headersSent) sendError(res, err, B);
      else res.end();
    }
  }

  return { handle, server: createServer(handle) };
}
