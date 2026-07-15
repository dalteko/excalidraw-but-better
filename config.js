// port3000 — configuration.
// Everything is env-overridable so the same code runs on localhost and port3000.app.

const PORT = Number(process.env.PORT || 3000);

export const config = {
  port: PORT,
  // Public origin. In production this is https://port3000.app.
  baseUrl: (process.env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, ''),

  // Every resource lives 7 days unless paid. This single number is the rate limit,
  // the abuse-economics killer, the enforcement mechanism, and the upgrade prompt.
  ttlDays: 7,

  // Free-tier size caps (start conservative — §12 of the PRD).
  caps: {
    siteBytes: 10 * 1024 * 1024, // 10 MB per deploy
    kvKeys: 1000, // keys per kv resource
    kvValueBytes: 256 * 1024, // 256 KB per value
    formSubmissions: 500, // stored submissions per form
    formPayloadBytes: 64 * 1024, // 64 KB per submission
  },

  pricing: {
    extendUsd: 5, // one-off "cheap first yes" — 30-day extension
    subMonthlyUsd: 9, // per-resource subscription
    groupedMonthlyUsd: 12, // everything-under-this-email (emergent Pro tier)
    extendDays: 30,
  },

  stripe: {
    // Set STRIPE_PAYMENT_LINK to a real Stripe Payment Link to go live.
    // When unset, port3000 falls back to a local mock checkout so the full
    // provision -> pay -> persist loop is testable end to end without keys.
    paymentLink: process.env.STRIPE_PAYMENT_LINK || null,
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET || null,
    get mock() {
      return !process.env.STRIPE_PAYMENT_LINK;
    },
  },

  rateLimit: {
    provisionPerIpPerHour: Number(process.env.PROVISION_RATE || 60),
  },

  // How long after expiry we keep content before the sweep reclaims it.
  // Gives a canceled/lapsed resource a grace window to be revived by a payment.
  graceDays: 2,
};

export const DAY_MS = 24 * 60 * 60 * 1000;
export const TTL_MS = config.ttlDays * DAY_MS;
export const GRACE_MS = config.graceDays * DAY_MS;
