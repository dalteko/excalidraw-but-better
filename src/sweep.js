// The expiry sweep: marks resources past their effective expiry as expired,
// and sends a pre-expiry warning email to resources with a confirmed backup
// email. Runs on an interval locally (SWEEP_INTERVAL_MS) and via the host's
// scheduler in production (`npm run sweep`).
//
// Liveness checks elsewhere also compute expiry on the fly, so nothing leaks
// between sweep runs — the sweep persists status and drives notifications.

import { effectiveExpiry } from './db.js';

export function runSweep(db, config, email, now = Date.now()) {
  const result = { expired: 0, warned: 0 };

  const active = db.prepare("SELECT * FROM resources WHERE status = 'active'").all();
  for (const resource of active) {
    const expiry = effectiveExpiry(resource);

    if (now > expiry) {
      db.prepare("UPDATE resources SET status = 'expired' WHERE resource_id = ?")
        .run(resource.resource_id);
      result.expired += 1;
      continue;
    }

    // Warning email: the lifecycle marketing program in one query.
    const warnAt = expiry - config.expiryWarningSeconds * 1000;
    if (now >= warnAt && !resource.expiry_warned && resource.email && resource.email_confirmed) {
      db.prepare('UPDATE resources SET expiry_warned = 1 WHERE resource_id = ?')
        .run(resource.resource_id);
      email.send({
        to: resource.email,
        subject: `Your ${resource.type} project expires ${new Date(expiry).toUTCString()}`,
        text:
          `Your port3000 ${resource.type} resource (${resource.resource_id}) expires on ${new Date(expiry).toUTCString()}.\n\n` +
          `To keep it alive, tap its pay link — no account needed:\n${resource.pay_link}\n\n` +
          `If it expires, its content stops being served.\n`,
      }).catch(() => { /* email failures must never break the sweep */ });
      result.warned += 1;
    }
  }

  return result;
}
