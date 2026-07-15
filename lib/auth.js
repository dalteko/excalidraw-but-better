// Resolve the Bearer key to a live resource, or produce an error-as-prompt.
// The agent holding the key IS the owner; there is nothing else to check.

import db from '../db.js';
import { hashKey } from './keys.js';
import { isLive } from './expiry.js';
import { payLink } from './billing.js';
import { errNoKey, errBadKey, errExpired, errTakenDown } from './prompts.js';

export function bearer(req) {
  const h = req.headers['authorization'] || '';
  const m = h.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : null;
}

// Returns { resource } on success, or { status, body } describing a prompt error.
export function authResource(req, { type } = {}) {
  const key = bearer(req);
  if (!key) return { status: 401, body: errNoKey() };

  const r = db.prepare('SELECT * FROM resources WHERE api_key_hash = ?').get(hashKey(key));
  if (!r) return { status: 401, body: errBadKey() };
  if (type && r.type !== type) return { status: 400, body: errBadKey() };
  if (r.status === 'taken_down') return { status: 451, body: errTakenDown(r) };
  if (!isLive(r)) return { status: 402, body: errExpired(r, payLink(r.resource_id)) };

  return { resource: r };
}
