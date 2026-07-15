# port3000 — a better localhost

Infrastructure your AI can use the moment it finds it. **No signup, ever.** Things you keep cost $5.

Any agent that discovers port3000 mid-task can provision real infrastructure — a live site, a key-value store, a form endpoint — in **one HTTP call with no auth required to create**. The agent holds the returned API key and is, functionally, the owner. The human only ever appears when money is needed, and even then only taps a Stripe payment link.

## Run it (one command, zero credentials)

Requires Node.js ≥ 22.5. There are **no dependencies to install**.

```
npm start
```

That brings up the whole system on http://localhost:3000 — API, hosted-site serving, expiry sweep, a dev billing simulator, and a dev email outbox. Then:

```
curl -X POST http://localhost:3000/v1/provision -H "Content-Type: application/json" -d '{"type":"site"}'
```

- Agent docs: http://localhost:3000/llms.txt
- API reference: http://localhost:3000/docs.md
- Dev billing simulator: `POST /dev/stripe/simulate` (pay links point at `/dev/pay/:id`)
- Dev email outbox: http://localhost:3000/dev/outbox

## Try the demo

```
npm run demo
```

Provisions a KV store, writes data, deploys a live dashboard that reads it, provisions a form, submits to it — and prints the URLs and total elapsed time (target: well under 30 seconds).

## Test

```
npm test
```

One command, all offline: every endpoint (happy path, auth failures, caps, malformed input), the full lifecycle (provision → operate → email backup via the outbox → simulated payments → cancel → grace → expiry sweep → recovery with key rotation), an error-shape audit (every 4xx must contain actionable next-step text), a word-ban scan, and a runner that executes every curl example in the served docs.

## Configure

Everything is env vars, all documented in [.env.example](.env.example). With nothing set you get full local dev mode. Notably:

- `TTL_SECONDS` — free lifetime of a resource (default 7 days; set it to seconds for demos)
- `SITE_DOMAIN` — production wildcard domain (unset = path-based `/s/<slug>/` locally)
- `STRIPE_SECRET_KEY` / `RESEND_API_KEY` — flip billing/email to live mode

## Repo map

| File | What it is |
|---|---|
| [ARCHITECTURE.md](ARCHITECTURE.md) | Stack choice, design decisions, data model |
| [DEPLOYMENT.md](DEPLOYMENT.md) | The short path to production (wildcard TLS + cron) |
| [SETUP.md](SETUP.md) | Kev's ≤15-minute go-live checklist (Stripe, email, DNS) |
| [THREAT-MODEL.md](THREAT-MODEL.md) | Abuse cases, day-one mitigations, deferrals |
| [TESTPLAN.md](TESTPLAN.md) | The live-session tests that need real accounts (cold-agent test, Stripe test mode, …) |
| [GOAL.md](GOAL.md) | The build brief + PRD this v1 was built from |
| `src/` | The whole backend (~1500 lines, zero dependencies) |
| `test/` | The automated suite |
| [demo.sh](demo.sh) | The <30s ask-to-live-URL demo |
