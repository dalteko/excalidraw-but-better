// Billing lifecycle effects. Both the live Stripe webhook and the dev
// simulator reduce to these normalized events, so the whole lifecycle is
// testable with zero credentials.

import { getResource } from './db.js';

// { kind, resourceId, email, subscriptionId }
export function applyBillingEvent(db, config, event, now = Date.now()) {
  const resource = getResource(db, event.resourceId);
  if (!resource) return { applied: false, reason: 'unknown_resource' };

  const updates = [];
  const params = [];

  // The Stripe checkout email is captured automatically as fallback recovery.
  // A payment is a strong consent + typo signal, so it counts as confirmed.
  if (event.email && !resource.email) {
    updates.push('email = ?', 'email_confirmed = 1');
    params.push(event.email);
  }
  if (event.subscriptionId) {
    updates.push('stripe_subscription_id = ?');
    params.push(event.subscriptionId);
  }

  switch (event.kind) {
    case 'payment_succeeded': {
      // One-off extension (or a subscription invoice): extend paid_until.
      const seconds = event.subscriptionId
        ? config.subscriptionPeriodSeconds
        : config.oneOffExtensionSeconds;
      const base = Math.max(now, resource.paid_until ?? 0);
      updates.push('paid_until = ?', 'grace_until = NULL', "status = 'active'", 'expiry_warned = 0');
      params.push(base + seconds * 1000);
      break;
    }
    case 'subscription_started': {
      const base = Math.max(now, resource.paid_until ?? 0);
      updates.push('paid_until = ?', 'grace_until = NULL', "status = 'active'", 'expiry_warned = 0');
      params.push(base + config.subscriptionPeriodSeconds * 1000);
      break;
    }
    case 'payment_failed':
    case 'subscription_canceled': {
      // Start the grace period → expiry countdown from whichever is later:
      // now, or the end of what was already paid for.
      const from = Math.max(now, resource.paid_until ?? 0);
      updates.push('grace_until = ?');
      params.push(from + config.graceSeconds * 1000);
      break;
    }
    default:
      return { applied: false, reason: 'unknown_event' };
  }

  params.push(event.resourceId);
  db.prepare(`UPDATE resources SET ${updates.join(', ')} WHERE resource_id = ?`).run(...params);
  return { applied: true, kind: event.kind };
}
