# SETUP — Kev's go-live checklist (≤15 minutes once accounts exist)

Everything below maps to an env var in [.env.example](.env.example). Until these are set, the system runs in dev mode (simulated billing, on-disk email outbox) — which is fully functional for building and testing.

## 1. Stripe (~6 min)

1. Create/log into Stripe → **Developers → API keys** → copy the secret key.
   - → `STRIPE_SECRET_KEY=sk_live_...` (use `sk_test_...` first; see TESTPLAN.md §2)
2. **Products** → create two products:
   - "port3000 — keep it alive (30 days)" — one-time price (e.g. $5) → copy `price_...` → `STRIPE_PRICE_EXTENSION`
   - "port3000 — keep it alive (monthly)" — recurring monthly price (e.g. $5/mo) → copy `price_...` → `STRIPE_PRICE_SUBSCRIPTION`
3. **Developers → Webhooks → Add endpoint**: `https://port3000.app/v1/webhooks/stripe`
   - Events: `checkout.session.completed`, `invoice.paid`, `invoice.payment_failed`, `customer.subscription.deleted`
   - Copy the signing secret → `STRIPE_WEBHOOK_SECRET=whsec_...`
4. Settings → Customer portal: enable it (magic-link billing management; no port3000 code needed).

Note: the server creates one Payment Link per resource automatically via the API — you do not create payment links by hand.

## 2. Email — Resend (~4 min)

1. Create/log into [resend.com](https://resend.com) → **API keys** → create → `RESEND_API_KEY=re_...`
2. **Domains** → add `port3000.app` → add the DKIM/SPF records it shows at your DNS host → wait for "verified".
3. Set `EMAIL_FROM=port3000 <hello@port3000.app>`.

## 3. Domain + DNS (~4 min, plus propagation)

1. Register `port3000.app` (grab `port3000.dev` defensively). Set up `pagegate.app` 301 → `port3000.app` at the registrar if you still hold it.
2. Point DNS at the host and issue wildcard TLS — exact records/commands in [DEPLOYMENT.md](DEPLOYMENT.md) §3.
3. Create a `abuse@port3000.app` forward (registrar email forwarding is fine) — the abuse page references it.

## 4. Deploy (~1 min)

```
fly secrets set ... && fly deploy        # full commands in DEPLOYMENT.md
```

Set `ADMIN_TOKEN` to something random at the same time (needed for takedowns):
`openssl rand -hex 24`.

## 5. Verify (2 min)

1. `curl -s https://port3000.app/healthz` → `{"ok":true}`
2. Provision a site, deploy, open `https://<slug>.port3000.app` in a browser (footer visible).
3. Open the site's `pay_link`, pay with Stripe **test card 4242…** (test mode), confirm `GET /v1/resources/:id` shows `paid_until` moved.
4. `POST /v1/resources/:id/backup` with your email → confirmation email arrives → tap → `POST /v1/recover` → recovery email arrives.

Then run the launch-gate tests in [TESTPLAN.md](TESTPLAN.md).
