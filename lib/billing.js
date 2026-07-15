// Billing spine. No port3000 login ever — the "account" lives invisibly at
// Stripe, keyed to the checkout email. When STRIPE_PAYMENT_LINK is unset we fall
// back to a local mock checkout so the whole provision -> pay -> persist loop is
// testable without keys; the code path that applies a payment is identical.

import db from '../db.js';
import { config, DAY_MS } from '../config.js';
import { now } from './expiry.js';

export function payLink(resourceId) {
  if (config.stripe.paymentLink) {
    // Stripe passes client_reference_id straight through to the webhook.
    return `${config.stripe.paymentLink}?client_reference_id=${encodeURIComponent(resourceId)}`;
  }
  return `${config.baseUrl}/pay/${resourceId}`;
}

// The one function that grants life. Called by both the real Stripe webhook and
// the mock checkout. `months` extends paid_until; a subscription id keeps it alive.
export function applyPayment(resourceId, { email, months = 1, subscriptionId = null } = {}) {
  const r = db.prepare('SELECT * FROM resources WHERE resource_id = ?').get(resourceId);
  if (!r) return null;

  const base = Math.max(now(), Number(r.paid_until) || 0);
  const paidUntil = base + months * 30 * DAY_MS;

  db.prepare(
    `UPDATE resources
     SET paid_until = ?,
         email = COALESCE(?, email),
         stripe_subscription_id = COALESCE(?, stripe_subscription_id),
         status = CASE WHEN status = 'expired' THEN 'active' ELSE status END
     WHERE resource_id = ?`
  ).run(paidUntil, email || null, subscriptionId, resourceId);

  return db.prepare('SELECT * FROM resources WHERE resource_id = ?').get(resourceId);
}

// A chargeback (or subscription cancel that lapses) → just let it expire. We
// never chase. This flips paid_until back to now so the free clock governs again.
export function revokePayment(resourceId) {
  db.prepare('UPDATE resources SET paid_until = NULL WHERE resource_id = ?').run(resourceId);
}
