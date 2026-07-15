// Expiry is the core enforcement mechanism. We never chase anyone — resources
// simply stop being live. Life = max(free clock, paid clock).

import db from '../db.js';
import { GRACE_MS } from '../config.js';

export const now = () => Date.now();

export function liveUntil(r) {
  return Math.max(Number(r.expires_at) || 0, Number(r.paid_until) || 0);
}

export function isLive(r) {
  if (!r || r.status !== 'active') return false;
  return liveUntil(r) > now();
}

export function liveUntilISO(r) {
  return new Date(liveUntil(r)).toISOString();
}

export function daysLeft(r) {
  return Math.max(0, Math.ceil((liveUntil(r) - now()) / 86_400_000));
}

// The sweep: purge content for resources that have been dead past the grace
// window, reclaiming space. The ledger row is kept (tiny) so a late payment can
// still explain "why did my thing disappear" and re-provisioning is clean.
export function sweepExpired() {
  const cutoff = now() - GRACE_MS;
  const dead = db
    .prepare(
      `SELECT resource_id, type FROM resources
       WHERE status = 'active' AND MAX(expires_at, COALESCE(paid_until,0)) < ?`
    )
    .all(cutoff);

  for (const r of dead) {
    db.prepare('DELETE FROM site_versions WHERE resource_id = ?').run(r.resource_id);
    db.prepare('DELETE FROM kv WHERE resource_id = ?').run(r.resource_id);
    db.prepare('DELETE FROM form_submissions WHERE resource_id = ?').run(r.resource_id);
    db.prepare("UPDATE resources SET status = 'expired' WHERE resource_id = ?").run(r.resource_id);
  }
  return dead.length;
}
