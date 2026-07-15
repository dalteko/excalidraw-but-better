// POST /v1/provision  { type: "site" | "kv" | "form", public_read?, slug? }
// The one call. No auth required to create. Returns resource + key + instructions.

import db from '../db.js';
import { config, TTL_MS } from '../config.js';
import { genApiKey, hashKey, genResourceId, genSlug, normalizeSlug } from '../lib/keys.js';
import { now } from '../lib/expiry.js';
import { payLink } from '../lib/billing.js';
import { json, readJson, clientIp } from '../lib/respond.js';
import { provisionInstructions, errBadRequest, errRateLimited } from '../lib/prompts.js';

const TYPES = new Set(['site', 'kv', 'form']);

// In-memory per-IP provision limiter (stub-grade; a real deploy uses a shared store).
const hits = new Map();
function rateLimited(ip) {
  const t = now();
  const windowStart = t - 3_600_000;
  const arr = (hits.get(ip) || []).filter((ts) => ts > windowStart);
  arr.push(t);
  hits.set(ip, arr);
  return arr.length > config.rateLimit.provisionPerIpPerHour;
}

function urlsFor(r) {
  const B = config.baseUrl;
  if (r.type === 'site') return { url: `${B}/s/${r.slug}` };
  if (r.type === 'form')
    return {
      post_url: `${B}/f/${r.resource_id}`,
      public_read_url: `${B}/public/forms/${r.resource_id}/submissions`,
    };
  return { public_read_url: `${B}/public/kv/${r.resource_id}` };
}

export async function provision(req, res) {
  if (rateLimited(clientIp(req))) return json(res, 429, errRateLimited());

  let body;
  try {
    body = await readJson(req, 4096);
  } catch {
    return json(res, 400, errBadRequest('Send a JSON body like {"type":"site"}.'));
  }

  const type = String(body.type || '').toLowerCase();
  if (!TYPES.has(type)) {
    return json(
      res,
      400,
      errBadRequest('Set "type" to one of: "site" (deploy pages), "kv" (store data), "form" (capture inbound).')
    );
  }

  const resourceId = genResourceId();
  const apiKey = genApiKey();
  const createdAt = now();
  const expiresAt = createdAt + TTL_MS;
  const publicRead = body.public_read ? 1 : 0;

  let slug = null;
  if (type === 'site') {
    if (body.slug) {
      slug = normalizeSlug(body.slug);
      if (!slug) return json(res, 400, errBadRequest('That slug is reserved or invalid. Use a-z, 0-9, hyphens.'));
      const taken = db.prepare('SELECT 1 FROM resources WHERE slug = ?').get(slug);
      if (taken) return json(res, 409, errBadRequest(`Slug "${slug}" is taken. Pick another or omit slug for a random one.`));
    } else {
      slug = genSlug();
    }
  }

  db.prepare(
    `INSERT INTO resources (resource_id, type, slug, api_key_hash, public_read, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(resourceId, type, slug, hashKey(apiKey), publicRead, createdAt, expiresAt);

  const r = db.prepare('SELECT * FROM resources WHERE resource_id = ?').get(resourceId);
  const urls = urlsFor(r);
  const link = payLink(resourceId);

  return json(res, 201, {
    resource_id: resourceId,
    api_key: apiKey,
    type,
    ...urls,
    url: urls.url || urls.post_url || null,
    expires_at: new Date(expiresAt).toISOString(),
    pay_link: link,
    instructions: provisionInstructions(r, { apiKey, payLink: link, urls }),
  });
}
