# /goal — Ship Tier 2: the Bolt-killers

## Mission

On top of the working v1 in this repo, build **Tier 2** to the same bar as v1 (offline-testable, zero credentials, prompt-shaped everything, docs-as-product, green suite in one command):

1. **Secrets / API proxy** — store a secret server-side, proxy calls to it. Shipped apps can call Claude/OpenAI/Stripe/any API without exposing keys client-side. Also solves v1's "the KV key is visible in page JS" gap.
2. **End-user auth** — magic-link login for *builders' end users*. The app receives a stable `user_id` to key data against. End users never create port3000 accounts either — accountless all the way down.
3. **Custom domains** — the "this is real now" upsell: map a builder's own domain onto a site. (Pulled forward from Tier 3 because it's cheap once Host-routing exists.)

Everything inherits the v1 rules: one call, one sentence; responses/errors are prompts; word ban; no dashboards; resources expire unless paid; caps + rate limits day one.

## Surface

```
POST /v1/provision {"type":"proxy"}      → 4th resource type: { resource_id, api_key, url: BASE/p/:id, ... }
PUT  /v1/proxy/:id                       (auth) { target: "https://api.anthropic.com",
                                                  headers: {"x-api-key":"sk-..."},        ← write-only secrets
                                                  allowed_origins?: ["https://app.example"] }
GET  /v1/proxy/:id                       (auth) config with secrets redacted (names + last 4)
ANY  BASE/p/:id/<path>                   PUBLIC forwarder: forwards method/path/query/body,
                                         injects configured headers, returns upstream status/body

POST /v1/sites/:id/users {"enabled":true|false}   (auth) enable end-user auth → login instructions
POST /u/:siteId/login {"email":"..."}    PUBLIC: sends magic link (generic 200, no enumeration)
GET  /u/:siteId/verify/:token            PUBLIC: single-use link → 302 to the site with #p3_token=ut_...
GET  /u/:siteId/me                       PUBLIC + "Authorization: Bearer ut_...": { user_id, email }
GET  /v1/sites/:id/users                 (auth) owner lists users

POST /v1/sites/:id/domain {"domain":"shop.example.com"|null}   (auth) attach/detach custom domain
                                         → DNS + cert instructions; Host-routing serves it
```

## Behavioral requirements

- **Proxy:** never forward client Authorization/Cookie/Host upstream; inject configured headers; secrets stored write-only (never returned); optional Origin allow-list; per-proxy and per-IP rate limits; request/response size caps and upstream timeout; SSRF guard — private/loopback targets refused unless `PROXY_ALLOW_PRIVATE_TARGETS=1` (dev/tests). Expired proxy → prompt-shaped 410 on the public path.
- **End-user auth:** enable is one call on a site resource; login emails via the existing email adapter (dev outbox testable); magic links single-use, short TTL; user tokens `ut_`-prefixed, CSPRNG, stored hashed, long TTL; `user_id` stable per (site, email); per-IP + per-email rate limits on login; users cap per site. The docs must show the 10-line client-side integration (login form → check outbox/inbox → #p3_token → /me → key KV data by user_id).
- **Custom domains:** stored on the site; Host-header routing checks custom domains before wildcard slugs; response instructions spell out the CNAME + (prod) `fly certs add` step; local test via Host header. Detach with `{"domain": null}`.
- **Docs:** llms.txt + docs.md gain Tier 2 sections with runnable examples (docs-example test must execute them — for the proxy example, target the local server's own KV API and inject its Authorization header: fully offline and it demonstrates the exact "hide the KV key" pattern). Update README/ARCHITECTURE/THREAT-MODEL (SSRF, secret storage, login-email abuse).
- **Schema:** additive migration (ALTER TABLE guarded by PRAGMA inspection) so existing v1 data dirs keep working.
- **Tests:** same categories as v1 — happy/auth/caps/malformed per endpoint, a full proxy round-trip against a local upstream, the complete end-user login lifecycle via the outbox, custom-domain Host routing, new error paths added to the error-shape audit, word-ban still green. One command, zero credentials.

## Non-goals (unchanged from the PRD)

Merchant-of-record, human dashboards/logins, deploy-from-GitHub, MCP server, per-resource Postgres. Tier 3 items beyond custom domains (blob storage, cron, email sending, zip export) stay out.

## Definition of done

- [ ] All three services implemented and documented, examples executing in the suite
- [ ] Full suite green in one command with zero credentials
- [ ] THREAT-MODEL/ARCHITECTURE/README updated; decisions logged in ARCHITECTURE §Decisions
- [ ] Demo extended or a second demo script showing: an app that calls an upstream API through the proxy and logs a user in via magic link
- [ ] Pushed to this branch with the summary reporting actual test output and demo results
