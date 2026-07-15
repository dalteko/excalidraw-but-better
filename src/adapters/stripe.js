// Stripe adapter with two modes behind one interface:
//
//   dev  (default, no env vars): fabricates deterministic local pay links and
//        lets the full billing lifecycle be exercised offline via
//        POST /dev/stripe/simulate (see app.js).
//   live (STRIPE_SECRET_KEY set): real Payment Links via the Stripe API and
//        webhook signature verification. Uses plain fetch against
//        api.stripe.com — no SDK dependency.
//
// Both modes reduce Stripe activity to the same normalized events, handled in
// billing.js: payment_succeeded, subscription_started, subscription_canceled,
// payment_failed.

import { createHmac, timingSafeEqual } from 'node:crypto';

export function createStripeAdapter(config) {
  return config.stripeSecretKey ? liveAdapter(config) : devAdapter(config);
}

function devAdapter(config) {
  return {
    mode: 'dev',
    // Deterministic fake pay link: a local page with buttons that trigger the
    // simulator, so a human (or a test) can "pay" in dev.
    async createPayLink(resourceId) {
      return `${config.baseUrl}/dev/pay/${resourceId}`;
    },
    // Dev mode has no signatures; the simulate endpoint builds events directly.
    verifyWebhook() {
      throw new Error('Dev mode receives billing events via POST /dev/stripe/simulate, not the live webhook.');
    },
  };
}

function liveAdapter(config) {
  async function stripeCall(path, params) {
    const res = await fetch(`https://api.stripe.com${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.stripeSecretKey}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams(params),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(`Stripe ${path} failed: ${body.error?.message ?? res.status}`);
    return body;
  }

  return {
    mode: 'live',
    // One Payment Link per resource, carrying the resource id in metadata so
    // the webhook can route payments back to the right row.
    async createPayLink(resourceId) {
      const link = await stripeCall('/v1/payment_links', {
        'line_items[0][price]': config.stripePriceSubscription,
        'line_items[0][quantity]': '1',
        'metadata[resource_id]': resourceId,
        'subscription_data[metadata][resource_id]': resourceId,
      });
      return link.url;
    },
    // Stripe signature scheme: header "t=<ts>,v1=<hmac>" where hmac =
    // HMAC-SHA256(secret, `${ts}.${rawBody}`).
    verifyWebhook(rawBody, signatureHeader) {
      const parts = Object.fromEntries(
        (signatureHeader || '').split(',').map((p) => p.split('=')),
      );
      if (!parts.t || !parts.v1) return null;
      const expected = createHmac('sha256', config.stripeWebhookSecret)
        .update(`${parts.t}.${rawBody}`)
        .digest('hex');
      const a = Buffer.from(expected, 'hex');
      const b = Buffer.from(parts.v1, 'hex');
      if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
      if (Math.abs(Date.now() / 1000 - Number(parts.t)) > 300) return null;
      return JSON.parse(rawBody.toString('utf8'));
    },
  };
}

// Map a raw Stripe webhook event to our normalized billing event, or null if
// the event type is not one we act on.
export function normalizeStripeEvent(event) {
  const obj = event.data?.object ?? {};
  const resourceId = obj.metadata?.resource_id
    ?? obj.subscription_details?.metadata?.resource_id
    ?? obj.lines?.data?.[0]?.metadata?.resource_id;
  const email = obj.customer_details?.email ?? obj.customer_email ?? null;
  switch (event.type) {
    case 'checkout.session.completed':
      return { kind: obj.mode === 'subscription' ? 'subscription_started' : 'payment_succeeded', resourceId, email, subscriptionId: obj.subscription ?? null };
    case 'invoice.paid':
      return { kind: 'payment_succeeded', resourceId, email, subscriptionId: obj.subscription ?? null };
    case 'invoice.payment_failed':
      return { kind: 'payment_failed', resourceId, email, subscriptionId: obj.subscription ?? null };
    case 'customer.subscription.deleted':
      return { kind: 'subscription_canceled', resourceId, email, subscriptionId: obj.id ?? null };
    default:
      return null;
  }
}
