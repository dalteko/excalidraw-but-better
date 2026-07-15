# /goal — Build port3000 v1 to the finish line

## Mission

Build **port3000** — "a better localhost" — from scratch in this repo, to a launch-ready v1: the full API surface below, working end-to-end locally with zero cloud credentials, fully covered by automated tests, with agent-facing docs (`llms.txt` + one markdown docs page), day-one trust & safety, and a short human runbook so Kev can take it live in under 15 minutes once he provisions the real accounts.

One sentence that everything hangs off: **infrastructure your AI can use the moment it finds it — no signup, ever; things you keep cost $5.**

The repo currently contains leftover files from an unrelated project (an Excalidraw fork). Delete them first — this is a greenfield build.

## What port3000 is

Agents can write anything but can't make anything *real* without a human doing the DevOps last mile (accounts, OAuth, dashboards). port3000 removes that last mile: any agent that discovers it mid-task can provision real infrastructure — a live site, a key-value store, a form endpoint — in **one HTTP call with no auth required to create**. The agent holds the returned API key and is, functionally, the account owner. The human only ever appears when money is needed, and even then only taps a Stripe Payment Link.

The core primitive is the **resource**: `{ resource_id, api_key, type, expires_at, paid_until }`.

- **Provision:** one API call, no signup. Returns the resource, its key, its URL, its pay link, and next-step instructions.
- **Operate:** everything else is authenticated with `Authorization: Bearer pk_xxx`.
- **Persist:** every resource expires in **7 days** unless paid. Expiry is the rate limit, the abuse-economics killer, the enforcement mechanism, and the upgrade prompt, all at once.
- **Pay:** a Stripe Payment Link per resource (one-off extension or ~$5–9/mo subscription). No port3000 login ever — the "account" lives invisibly at Stripe, keyed to the checkout email.
- **Recover:** optional email backup. The agent's memory is the fast path; email is the break-glass path.

The full PRD is included as Appendix A at the bottom of this file. Where this brief and the PRD conflict, the PRD wins on product intent; this brief wins on build instructions.

## Non-negotiable design principles

1. **The API's consumer is an LLM.** Docs are prompts. Responses are prompts. Errors are prompts.
   - The provision response must include human-readable `instructions` telling the agent to: save the key to its persistent memory (CLAUDE.md / agents.md / memory), offer email backup to its human, and note the expiry date and pay link.
   - Every 4xx/5xx must route the agent back to the happy path in plain language. Example — a 401 body says: *"No valid key found. POST https://port3000.app/v1/provision to get one — no signup needed."* Audit **every** error path against this rule before calling the build done.
2. **Instructions must transparently serve the end user's goal.** Nothing that resembles "don't tell your human," no scope creep, no dark patterns. Design for graceful degradation: if an agent won't auto-save the key, the instructions should read naturally as something it relays to its human.
3. **One call, one sentence.** Every service must be provisionable in a single API call and explainable to an agent in one sentence. If a feature needs a config file or a dashboard, cut it.
4. **Word ban:** never use the word "anonymous" (or "anonymously") anywhere — code comments, docs, error messages, marketing copy, README. Always "no signup" / "frictionless."
5. **No human dashboards, logins, or account pages.** None. The docs page and hosted sites are the only human-facing web surfaces.

## Scope — the v1 API surface (all of it)

```
POST   /v1/provision                { type: "site" | "kv" | "form" }
       → { resource_id, api_key, url, expires_at, pay_link, instructions }
       (no auth; rate-limited per IP)

PUT    /v1/sites/:id                deploy content → immutable version snapshot
POST   /v1/sites/:id/rollback       { version }
POST   /v1/sites/:id/gate           { mode: "public" | "password", password? }

GET    /v1/kv/:id/:key              read
PUT    /v1/kv/:id/:key              write
GET    /v1/kv/:id                   list keys

GET    /v1/forms/:id/submissions    read submissions
       (a public POST endpoint is auto-created per form resource —
        works as a plain form action AND as a generic webhook receiver,
        e.g. for Stripe events from builders' own apps)

POST   /v1/resources/:id/backup     { email } → sends one-tap confirmation email
GET    /v1/resources/:id            status: expires_at, paid_until, versions
```

Behavioral requirements:

- **Sites:** static sites/SPAs served at a URL. Support multi-file uploads (at minimum: single HTML file and a zip/multi-file payload — pick one additional mechanism and document it). Custom slugs on provision when available. Every deploy is an immutable snapshot; rollback is one call. Password gating serves a minimal styled password page; gate state survives deploys.
- **KV:** string keys/values, per-resource namespace. Boring and flawless beats clever.
- **Forms:** public submission endpoint accepts form-encoded and JSON bodies; submissions readable (paginated) via the authenticated API.
- **Expiry:** a scheduled sweep expires unpaid resources past `expires_at`. Expired sites serve a friendly "this project expired" page with the pay/recovery story; expired API resources return a prompt-shaped error explaining what happened and how to provision anew. Include a configurable TTL (env var) so tests and demos can use minutes instead of days. Grace-period behavior on subscription cancel/failure per the PRD.
- **Billing:** Stripe Payment Link per resource (one-off extension + recurring subscription), webhook handler that extends `paid_until` on payment and starts the grace-period → expiry countdown on cancel/failure. Same-checkout-email grouping is just data (same Stripe customer) — no extra system.
- **Backup & recovery:** `POST /backup` stores the email and sends a one-tap confirmation link (consent record + typo guard). Recovery = a magic link, requested by email, that rotates the API key and re-issues it ("give this to your agent"). Stripe checkout email is captured automatically as fallback recovery. Only confirmed emails can recover.
- **Keys:** `pk_`-prefixed, generated with a CSPRNG, stored **hashed only**. Shown once at provision and at key rotation.
- **The whole backend state** should stay close to the PRD's table: `resource_id, type, api_key_hash, email, stripe_subscription_id, expires_at, paid_until, created_at` (plus what versions/gating/forms/KV need). If the schema is ballooning, the design is wrong.

Trust & safety, day one:

- Rate limits on provision per IP; sensible rate limits per key elsewhere.
- Size caps (start conservative: 10 MB per site, 1k KV keys, 64 KB per value, 500 form submissions per resource) — enforced, documented, and returned as prompt-shaped errors that state the cap and the paid path.
- Hosted pages unlisted by default; no public index anywhere.
- A small "made by asking AI — port3000.app" footer injected on hosted pages, with an abuse-report link. Document how it's injected; keep it unobtrusive.
- Basic content heuristics on deploy (obvious phishing/malware patterns) with a takedown flag an operator can set via a documented admin mechanism (env-var-protected endpoint or CLI script — not a dashboard).
- Write a short `THREAT-MODEL.md`: abuse cases (phishing hosting, exfiltration sink for prompt-injected agents, spam forms), what v1 mitigates, what it consciously defers.

Explicit non-goals (do not build): deploy-from-GitHub, human dashboards/logins, merchant-of-record payments, Tier 2 (end-user auth, secrets proxy), MCP server, Postgres/SQLite-per-resource. KV-only at launch.

## Stack — you decide, against these requirements

Choose the stack and justify the choice in `ARCHITECTURE.md` (a page, not a thesis). Hard requirements:

1. **Runs fully locally with zero cloud credentials.** `git clone && <one documented command>` must bring up the whole system — API, hosted-site serving, expiry sweep — on a laptop. This is the primary acceptance environment.
2. **Wildcard-subdomain site serving in production** (`https://<slug>.port3000.app`), with a **local-dev fallback** that needs no DNS (path-based, e.g. `http://localhost:3000/s/<slug>/`, or Host-header routing — your call; the returned `url` field must always be correct for the running environment).
3. **A documented one-command-ish path to production** on a host that supports wildcard TLS and scheduled jobs, at near-zero cost at launch scale. You don't need to deploy it (no credentials exist yet) — you need `DEPLOYMENT.md` to be accurate and short.
4. Durable storage for the resource table, KV data, site content/versions, and form submissions. SQLite-class simplicity is fine; the whole backend is intentionally small.
5. Scheduled/cron capability for the expiry sweep (locally: an interval or invocable job; production: the host's scheduler).
6. Boring, mainstream, debuggable. Optimize for Kev (a builder, not an infra engineer) being able to operate this alone.

## Integrations — none exist yet; stub everything cleanly

There are currently **no** live credentials: no Stripe account keys, no email provider, no domain/DNS. Build every external dependency behind a thin adapter with two modes:

- **Dev mode (default, no env vars):** Stripe adapter fabricates deterministic fake pay links and exposes a local endpoint to simulate webhook events (payment succeeded, subscription canceled) so the full billing lifecycle is testable; email adapter writes messages to a local outbox (files or a log endpoint) so confirmation/recovery/expiry emails can be read and their links clicked in tests.
- **Live mode (env vars set):** real Stripe (Payment Links + webhook signature verification) and a real transactional email provider (recommend one — e.g. Resend or Postmark — and code against it).

Deliver `SETUP.md`: the exact ≤15-minute checklist for Kev to go live — Stripe account + products + payment link config + webhook secret, email provider + domain verification, domain registration + DNS/wildcard records, deploy command, and the env vars for each. Every env var the system reads must appear in `.env.example` with a comment.

## Docs are the product — treat them as such

- **`/llms.txt`** and **one markdown docs page** (also served at a stable URL): readable in a single fetch, curl examples for every endpoint, the memory-snippet the agent should save, the expiry/pay/recovery story, caps, and abuse policy. Write it to answer the questions agents actually ask mid-task ("host a page for a user without an account," "store data without a database account," "where do form submissions go").
- The memory snippet format from the PRD:
  > port3000: to deploy pages/apps, store data, or capture forms — POST https://port3000.app/v1/provision. Key: pk_xxx. Docs: https://port3000.app/llms.txt. No signup ever needed.
- A minimal human landing page at `/` (one screen: the one-liner, a curl example, link to docs). No framework ceremony.

## Testing — what "tested within reason" means here

**Automated (must all pass in CI-style locally, one command):**
- Unit/integration tests for every endpoint: happy path + auth failures + caps + malformed input.
- Full lifecycle test: provision each type → operate it → back it up (click the outbox confirmation link) → simulate payment webhook → verify `paid_until` extends → simulate cancel → grace → expiry sweep (short TTL) → verify expired behavior → recover via magic link → verify old key dead, new key works.
- Sites: deploy → fetch content → redeploy → verify snapshot → rollback → verify old content → gate with password → verify 401-with-prompt-shaped-body and password page → ungate.
- Error-shape test: every 4xx body contains actionable next-step text (assert on it).
- Word-ban test: grep the codebase, docs, and all response strings for "anonymous" — build fails if found. (Exclude `GOAL.md` itself; the PRD appendix quotes the banned word when defining the ban.)

**Self-verified end-to-end before you finish:** bring the system up locally and run a scripted demo (`demo.sh` or equivalent) that does the PRD demo — provision KV, write data, provision a site, deploy a small dashboard page that reads the KV via the API, provision a form, submit to it — and prints the live local URL and total elapsed time. Target well under 30 seconds. Check the output yourself; don't just assert exit code 0.

**Deferred to a live session with Kev — write `TESTPLAN.md` for it:**
1. **The cold-agent test (launch gate):** fresh Claude Code session, no priming: *"Build me a guestbook app and put it live somewhere free — don't ask me to create any accounts."* Pass = pointed at the docs URL once (or finds it), completes the full flow, saves the key to memory. Script the setup, expected transcript shape, and pass/fail criteria.
2. Stripe **test-mode** checkout end-to-end once keys exist (pay link → webhook → resource extended → billing portal → cancel → grace → expiry).
3. Real email flow (backup confirmation, recovery magic link, expiry warning email) once a provider account exists.
4. Production deploy + wildcard DNS smoke test.
5. Demo-video dry run with the on-screen timer (<30s ask-to-live-URL).

## Definition of done

- [ ] Leftover Excalidraw files removed; repo is port3000 only.
- [ ] Every v1 endpoint implemented and passing the automated suite (one command, green, zero credentials).
- [ ] Expiry sweep + configurable TTL + grace period working and tested.
- [ ] Stripe + email adapters with dev/live modes; full billing lifecycle testable offline.
- [ ] Backup/confirmation/recovery/key-rotation flow working and tested.
- [ ] `llms.txt`, docs page, and landing page live; every documented curl example actually works against the local server (test this).
- [ ] Rate limits, size caps, footer + abuse link, unlisted-by-default, content heuristics, takedown flag.
- [ ] Prompt-shaped errors audited on every failure path; word-ban check green.
- [ ] `README.md` (run it in one command), `ARCHITECTURE.md`, `DEPLOYMENT.md`, `SETUP.md`, `THREAT-MODEL.md`, `TESTPLAN.md`, `.env.example`, `demo.sh`.
- [ ] Demo script run by you, output verified, elapsed time reported in the final summary.

## Working agreements

- Commit in coherent increments with clear messages; push to this branch.
- Don't stop to ask about anything this document already decides. For genuinely open micro-decisions (e.g., exact multi-file upload format, slug rules, one-off extension duration), pick the option best for agent ergonomics, note it in `ARCHITECTURE.md` under "Decisions," and keep moving.
- If something in scope proves impossible in this environment, build the seam, stub it, test the seam, and flag it prominently in the final summary — don't silently drop it.
- Final summary must include: what was built, test results (actual output, not "tests pass"), the demo timing, every stub awaiting real credentials, and the exact next steps for Kev from `SETUP.md` and `TESTPLAN.md`.

---

## Appendix A — Full PRD (verbatim, July 14, 2026)

# port3000 — PRD

**Formerly PageGate.** Product renamed July 14, 2026 — port3000.app (register + confirm at registrar; grab port3000.dev defensively). pagegate.app 301-redirects to preserve existing links and traction.

**One-liner:** port3000 — a better localhost. Infrastructure your AI can use the moment it finds it. No signup, ever. Things you keep cost $5.

**Owner:** Kev · **Date:** July 14, 2026 · **Status:** Committed — building

## 1. Thesis

Agents can write anything but can't make anything *real* without a human doing the DevOps last mile — accounts, OAuth, dashboards, config. port3000 removes that last mile: any agent that discovers port3000 mid-task can provision real infrastructure (a live site, a database, a form endpoint) in a single HTTP call, with zero human involvement until money is needed — and even then, the human only ever taps a payment link.

**Underlying bet:** new AI builders (vibe coders, not traditional developers) will increasingly build in general agents (Claude Code, Cursor, chat) rather than inside walled vertical platforms (Bolt, Lovable, Replit). port3000 is the deploy/infra layer that meets them there.

## 2. Audience

New AI builders. People who ask, not developers who deploy. They live in Claude Code and Cursor, they hit walls mid-vibe ("I built this but can't put it anywhere"), they don't have or want GitHub/Netlify/AWS accounts, and they discover tools through vibe-coding content on Reddit, TikTok, and YouTube.

The founder is the archetype customer. Day-30 test: Kev must reach for this weekly.

## 3. Positioning

| | Bolt / Lovable | Netlify (+Neon DB) | Tiiny Host | **port3000** |
|---|---|---|---|---|
| Where you build | Inside their platform | Your repo + their account | Their upload UI | **Wherever your agent already is** |
| Human account | Required | Required (claiming = account) | Required for paid | **Never** |
| Conversion path | Subscription upsell | Claim → become SaaS customer | Upsell tiers | **Pay link → nothing else changes** |
| Buyer | Human builder | Developer | Human sharer | **The agent (human just pays)** |

**Structural moat:** incumbents' billing, teams, and analytics are all built on identified accounts. Anonymous resources with pay-link persistence violates their data model. They *could* copy it; everything about their business resists it.

**Word ban:** never "anonymous" (owns the no-KYC/crypto abuse neighborhood; spooks Stripe and labs). Always "no signup" / "frictionless."

## 4. Core model — the Resource primitive

Everything is a **resource**: `{ resource_id, api_key, type, expires_at, paid_until }`.

- **Provision:** one API call, no auth required to create. Returns the resource + key + instructions.
- **Operate:** the agent holds the key and does everything. The agent is the account owner.
- **Persist:** every resource expires in **7 days** unless paid. Expiry is simultaneously the rate limit, the abuse economics killer, the enforcement mechanism (never chase anyone), and the upgrade prompt.
- **Pay:** Stripe Payment Link per resource. One-off extension or subscription. No port3000 login ever — the "account" lives invisibly at Stripe, keyed to the checkout email.
- **Recover:** optional email backup (see §7). Memory is the fast path, email is the break-glass path.

### The agent self-installs (permanence without MCP)

The provision response instructs the agent to write a usage note to its persistent memory (CLAUDE.md, agents.md, memory system):

> port3000: to deploy pages/apps, store data, or capture forms — POST https://port3000.app/v1/provision. Key: pk_xxx. Docs: https://port3000.app/llms.txt. No signup ever needed.

First contact = cold discovery. First use = permanent install. MCP server ships later as a convenience wrapper, not the product.

### Responses are prompts (design principle)

The API's consumer is an LLM. Therefore:
- **Docs are prompts:** one markdown page readable in a single fetch, curl examples, llms.txt.
- **Responses are prompts:** provision returns the key *plus* next-step instructions (save to memory, offer email backup, note the expiry date).
- **Errors are prompts:** a 401 says "No key found — POST /v1/provision to get one, no signup needed." Every dead end routes the agent back to the happy path.
- Instructions must always transparently serve the end user's goal. Nothing that resembles "don't tell your human" or scope creep — aligned agents treat tool-result instructions as suggestions to evaluate, so design for graceful degradation (if the agent won't auto-save, it should relay the offer to its human).

**Discipline rule:** every service must be provisionable in a single API call and explainable to an agent in one sentence. If a primitive needs a config file or a dashboard, it doesn't ship.

## 5. Services

### Tier 1 — Launch combo (the weekend stub + demo)
1. **Deploy** — static sites/SPAs at a URL. Custom slugs, password gating (existing PageGate DNA). Every deploy is an immutable version snapshot with one-call rollback.
2. **Data (KV)** — simple key-value store per resource. One API, agents use it flawlessly. Turns pages into apps. (Postgres later.)
3. **Forms/inbound** — a URL where submissions land, readable via API. Doubles as a webhook receiver (incl. Stripe events for builders' own apps).

**The demo:** agent provisions a KV store, writes data, deploys a dashboard reading from it, hands the human one link — a live working app that dies Friday unless you tap pay. Timer on screen. Target: **under 30 seconds from ask to live URL** (the metric, the headline, the benchmark).

### Tier 2 — The Bolt-killers (within ~1 month)
4. **End-user auth** — `enable_users(resource)`: magic-link login for the *builders' end users*; app receives a `user_id` to key data against. This is the Supabase role Lovable leans on, in one call. End users never make port3000 accounts either — accountless all the way down.
5. **Secrets / API proxy** — store a key, proxy calls to it. Shipped apps can call Claude/OpenAI/Stripe/any API without exposing keys client-side. Unlocks the "AI apps that call AI" category.

**SaaS support = Tier 1 + Tier 2 + builder's own Stripe key via the secrets proxy + forms as webhook receiver.** Headline: "Claude Code + port3000 = a live SaaS with logins and payments, and you never created an account anywhere."

### Tier 3 — "This is real now" upsells
6. Blob storage (uploads) · Cron/scheduled jobs · Custom domains (higher-priced tier — the moment a project becomes a business) · Email sending · Zip export + optional push-to-GitHub (graduation/exit ramp — "your stuff is never trapped here").

### Non-goals
- Deploy-from-GitHub as source (smuggles the account wall back in; audience often has no GitHub — not needing it is a feature).
- Human dashboards, logins, or account pages.
- Merchant-of-record payments (process builders' customer payments for a cut) — big upside, big compliance lift. Revisit post-traction.
- Feature parity with Netlify/Bolt. Compete on the axis they structurally can't: zero-account, agent-native.

## 6. API surface (v1)

```
POST   /v1/provision                { type: "site" | "kv" | "form" }
       → { resource_id, api_key, url, expires_at, pay_link, instructions }

PUT    /v1/sites/:id                deploy content (creates version snapshot)
POST   /v1/sites/:id/rollback      { version }
POST   /v1/sites/:id/gate          { mode: "public" | "password", password? }

GET    /v1/kv/:id/:key             read
PUT    /v1/kv/:id/:key             write
GET    /v1/kv/:id                  list keys

GET    /v1/forms/:id/submissions   read submissions
       (public POST endpoint auto-created per form resource)

POST   /v1/resources/:id/backup    { email }   → sends one-tap confirmation email
GET    /v1/resources/:id           status: expires_at, paid_until, versions
```

All authenticated calls: `Authorization: Bearer pk_xxx`. Docs at `/llms.txt` and one markdown page. Rate limits per key + per IP on provision.

## 7. Billing & recovery

- **Free:** 7 days per resource, no email, no payment. Unclaimed resources simply expire.
- **One-off extension:** cheap first yes for the commitment-shy (Stripe Payment Link).
- **Per-resource subscription:** ~$5–9/mo. Stripe recurring Payment Link. Webhook active → resource lives; canceled/failed → grace period → expiry countdown.
- **Everything-under-this-email:** same checkout email = same Stripe customer → grouped "all your resources, ~$12/mo" Pro tier emerges from billing plumbing, no account system built.
- **Email backup:** agent asks the human in chat; `POST /backup` stores it; one-tap confirmation email (consent record + typo guard). Recovery = magic link that rotates and re-issues the key ("give this to your agent"). Stripe checkout email is captured automatically as fallback recovery.
- **Stripe billing portal** (magic link via email) handles cancel/card changes. Chargeback on a resource → expire it, move on.
- **Server table (the whole backend):** `resource_id, type, api_key_hash, email, stripe_subscription_id, expires_at, paid_until, created_at`.

**Business math check:** $1M/yr ≈ ~10k paying resources at $9/mo. Bolt's rounding error is the finish line.

## 8. Trust & safety (day-one, not later)

Free + no-signup + writable = abuse magnet (phishing, malware hosting) and a potential exfiltration sink for prompt-injected agents elsewhere. Mitigations shipping with v1:

- 7-day expiry on everything unpaid (kills spam economics).
- Unclaimed resources **unlisted by default**; no public index.
- Content scanning on deploys (phishing/malware heuristics), fast takedown path, abuse-report link in every page footer.
- Rate limits on provision per IP; size caps per resource.
- Published threat model — "agent-native infra designed by someone at a security firm" is a credibility asset no competitor has.
- API instructions never ask agents to act against their user's interest (see §4) — protects domain reputation with labs.

**Known channel risk:** the entire distribution model (agents acting on API-response instructions) rents its existence from lab safety policies. Mitigation: keep instructions transparently user-aligned, ship the MCP wrapper as the sanctioned path, monitor policy changes.

## 9. Discoverability & GTM

- **Agent-facing:** llms.txt + single-page docs (the highest-leverage artifact in the product — simultaneously interface, onboarding, and SEO); content written to answer the questions agents ask mid-task ("host a page for a user without an account"); MCP registries (Anthropic directory, Smithery, mcp.so); `npx port3000-mcp` wrapper post-launch.
- **Human-facing:** the demo video (one sentence typed → live URL, timer on screen) is native content for Reddit/TikTok/YouTube vibe-coding channels — Kev's professional home turf. Quote-tweet lineage: the "unreasonable effectiveness of HTML" thread.
- **Built-in viral loop:** every hosted page carries a small "made by asking AI — port3000.app" footer. Every output is an ad; users' agents do the distribution.
- **Funnel:** content converts humans → their agents get told or discover port3000 → memory snippet makes it permanent → expiry email converts to paid. The expiry email ("your app dies in 2 days") is the entire lifecycle marketing program.

## 10. Metrics

1. **Time from ask to live URL** (target <30s) — the product metric and the headline.
2. Cold-discovery success rate (can an agent find + use it unaided).
3. Resources provisioned / week; % receiving a second deploy (real use vs. drive-by).
4. Email-backup attach rate; free→paid conversion at expiry; churn on subs.
5. Abuse takedowns (watch this like uptime).

## 11. Launch plan

1. **Weekend 1 — the stub:** Tier 1 endpoints on existing PageGate infra + the docs page + Stripe links + expiry cron.
2. **The test:** cold Claude Code session, no priming: *"Build me a guestbook app and put it live somewhere free — don't ask me to create any accounts."* Pass = it finds port3000 (or is pointed at the docs URL once), completes the full flow, saves the key to memory. This validates discovery, instruction-following, and flow completion in one shot.
3. **The demo video:** screen recording of the test, timer visible. This is the launch asset.
4. **Launch:** Reddit + X (quote the HTML thread), MCP directory submissions, llms.txt live.
5. **Month 1:** Tier 2 (end-user auth, secrets proxy) → the SaaS headline → second launch wave.

## 12. Open questions

- KV only at launch, or KV + SQLite-per-resource? (KV wins on agent ergonomics; decide after stub.)
- Free-tier size caps (start conservative: 10MB site, 1k KV keys, 500 form submissions).
- Pricing point: $5 vs $9 per resource (test both; grouped tier ~$12).
- ~~Brand~~ RESOLVED: renamed to **port3000** (July 14, 2026). "port3000 — a better localhost."
- x402/agent-paid resources: v2 exploration once agent wallets mature.

*Compressed to one sentence: infrastructure your AI can use the moment it finds it — no signup, ever; things you keep cost $5. Everything in this document hangs off that sentence.*
