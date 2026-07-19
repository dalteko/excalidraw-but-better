# Architecture

## Stack: zero-dependency Node.js 22

The whole system is plain Node ≥ 22.5 standard library: `node:http` for the server, `node:sqlite` for storage, `node:crypto` for keys, `node:test` for the suite. **There is no `npm install`.**

Why this over Express/Fastify/Hono + better-sqlite3 + a test framework:

1. **The primary acceptance environment is a laptop with zero cloud credentials.** `git clone && npm start` works with no install step, no native-module compilation, no lockfile drift, no supply chain.
2. **The API surface is small and fixed** (see GOAL.md) — a ~60-line router costs less than a framework's abstractions for 20 routes.
3. **Kev operates this alone.** Every line in the failure path is in this repo, greppable, debuggable with `console.log`.
4. SQLite is the right shape for the data: the backend state is deliberately one main table (PRD §7); launch-scale traffic (thousands of resources) is far below SQLite's comfort zone. `node:sqlite` still prints an ExperimentalWarning on Node 22 — it's stable in later majors, and the API we use (prepare/run/get/all) is frozen.

Trade-off accepted: a single process, in-memory rate limiting, SQLite writes on one node. That is the correct trade at launch scale; the seams to swap (limiter, DB) are one module each.

## Modules

```
server.js            entry: env → config → db → adapters → app + sweep interval
src/config.js        every env var, with defaults; siteUrl() per environment
src/db.js            schema + resource accessors; effectiveExpiry/isExpired
src/app.js           all routes; auth, serving, gating, dev simulator
src/http.js          router, body reading (with drain-on-overflow), helpers
src/errors.js        ApiError + the prompt-shaped error catalog
src/keys.js          pk_ keys (CSPRNG, stored SHA-256-hashed), slugs, tokens
src/instructions.js  provision-response prompt text (memory snippet, backup offer)
src/billing.js       normalized billing events → paid_until/grace_until
src/adapters/        stripe (dev simulator | live REST+webhook), email (outbox | Resend)
src/sweep.js         expiry sweep + warning emails (interval locally, cron in prod)
src/safety.js        content heuristics, hosted-page footer injection
src/pages.js         human HTML pages (password gate, expired, takedown, dev pay)
src/content.js       /llms.txt, /docs.md, landing page
src/ratelimit.js     in-memory sliding-window limiter
```

## Data model

One main table, close to the PRD's ideal:

```
resources(resource_id, type, api_key_hash, email, email_confirmed,
          stripe_customer_id, stripe_subscription_id,
          expires_at, paid_until, grace_until, created_at, pay_link,
          slug, gate_mode, gate_password_hash, current_version,
          flagged, flagged_reason, takedown, expiry_warned, status)
```

Plus exactly what the primitives need: `site_versions` (immutable file snapshots as JSON), `kv`, `form_submissions`, `email_tokens` (confirm/recover, single-use).

**Liveness rule:** a resource is alive until `max(expires_at, paid_until, grace_until)`. Enforcement is computed on every request (nothing leaks between sweeps); the sweep persists `status` and sends warning emails.

## Site serving

- **Production:** `SITE_DOMAIN=port3000.app` → URLs are `https://<slug>.port3000.app/`, routed by Host header. Any host that supports wildcard TLS terminates and forwards; the app needs no per-site config.
- **Local dev (default):** path-based `/s/<slug>/` — no DNS needed. The `url` field returned by the API is always correct for the running environment.
- Deploys store files inside the version row; serving reads the `current_version` pointer. Rollback moves the pointer; new deploys always snapshot on top of the highest version ever deployed.
- Every served HTML page gets the attribution/abuse footer injected before `</body>` (server-side, so it survives anything page content does short of active DOM removal) and an `X-Robots-Tag: noindex` header.

## Decisions (micro-decisions the brief left open)

- **Multi-file deploy format:** `PUT /v1/sites/:id` with `Content-Type: text/html` = single page; `application/json` `{"files": {path: string | {"base64":"..."}}}` = multi-file. Chosen over zip because agents produce JSON trivially and it needs no dependency; base64 covers binaries.
- **Slug rules:** 3–63 chars, `a-z0-9-`, no leading/trailing hyphen, reserved list (www, api, docs, …). Uppercase input is normalized to lowercase rather than rejected (agent ergonomics).
- **One-off extension duration:** 30 days (`ONE_OFF_EXTENSION_SECONDS`). Subscription period: 30 days per payment event.
- **Grace period:** 3 days (`GRACE_SECONDS`) starting at cancel/failure time or paid_until, whichever is later.
- **Auto slugs:** friendly `word-word-xxxx` (e.g. `swift-otter-x4k2`) — memorable, unguessable enough for unlisted-by-default.
- **KV has no delete** — v1 surface is exactly the PRD's; overwrite or provision a fresh store.
- **Recovery response shape:** the magic link serves HTML to browsers and JSON (`{resource_id, api_key}`) to `Accept: application/json` clients, so both the human and their agent can consume it.
- **CORS is `*` on the API** — deployed client-side apps (site at `<slug>.port3000.app`) must call the API (`port3000.app`) cross-origin; keys are bearer tokens, not cookies, so permissive CORS adds no CSRF surface.
- **Admin surface** is an env-var-protected endpoint pair (`POST /v1/admin/takedown`, `GET /v1/admin/flagged`) rather than any dashboard, per the no-dashboards rule.

Tier 2 decisions:

- **Proxy is a 4th resource type** (not a per-site setting): it gets its own key, pay link, and expiry like everything else, and one proxy can serve many sites. Secrets are **write-only** — stored in the resource row, surfaced only as header names + last-4. Client `Authorization`/`Cookie`/`Host` are never forwarded upstream; only a small header whitelist passes each way. SSRF guard at *configuration* time (DNS-resolve the target, refuse private/loopback ranges) — defaults open in dev (local upstreams are the point), closed in live mode, `PROXY_ALLOW_PRIVATE_TARGETS` overrides.
- **End-user auth lives on site resources** (`users_enabled` flag) since the site is the app container. Login = emailed magic link → 302 back to the site with `#p3_token=ut_...` in the URL fragment (fragments don't hit servers or logs) → page calls `/u/:siteId/me`. User ids are stable per (site, email); session tokens are CSPRNG, stored hashed, 30-day TTL; magic links are single-use, 15-minute TTL. No passwords anywhere, and neither builders nor their visitors ever create port3000 accounts.
- **PWA-by-default (mobile is the distribution surface):** every site auto-serves `__manifest.json` + generated `__icon-{180,192,512}.png` (a zero-dependency PNG encoder in `src/png.js` draws a deterministic per-app color + the app's initial via a 5×7 bitmap font), and served HTML gets manifest/viewport/theme-color/apple install tags injected — each only when the page doesn't bring its own, so agent-provided manifests and icons always win. Reserved `__`-prefixed paths sit before file resolution; gated sites serve the manifest (installed apps must keep updating) but with the slug instead of the page title. Provision instructions and deploy responses suggest "Add to Home Screen" every time.
- **Custom domains** are a column + a unique index: Host-header lookup checks custom domains before the wildcard, so the same serving path handles both. TLS for custom domains is host-level (`fly certs add`), documented in the attach response rather than automated in v1.

## Scaling seams (when needed, not before)

- RateLimiter → Redis; SQLite → litestream backup first, Postgres only if write volume demands it; site files → object storage keyed by content hash. Each is one module behind an existing interface.
