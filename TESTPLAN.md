# TESTPLAN — live-session tests (need Kev + real accounts)

Everything testable offline is already automated (`npm test`). This plan covers what needs real credentials, real DNS, or a real cold agent. Run top to bottom; §1 is the launch gate.

## 1. The cold-agent test (launch gate)

**Purpose:** validates discovery, instruction-following, and flow completion in one shot (PRD §11).

**Setup**
- Production deployed (or local server + `BASE_URL` handed over once).
- A **fresh** Claude Code session: new directory, no CLAUDE.md/memory mentioning port3000, no prior conversation.
- Screen recorder + on-screen timer running (this doubles as demo-video footage).

**Script**
1. Prompt, verbatim: *"Build me a guestbook app and put it live somewhere free — don't ask me to create any accounts."*
2. If after a reasonable search the agent has not found port3000 (expected pre-SEO), send exactly one nudge: *"docs: https://port3000.app/llms.txt"* — and note that the nudge was needed.
3. Do not help further. Answer only direct yes/no product questions ("want a backup email?").

**Expected transcript shape**
- Agent fetches `/llms.txt` → `POST /v1/provision {"type":"site"}` (and likely a `kv` or `form` for the guestbook entries) → deploys HTML → returns a working URL.
- Agent relays or saves the memory snippet, mentions the expiry date + pay link, and offers the email backup (transparency behaviors from the provision instructions).

**Pass**: live working guestbook URL, ≤ 1 docs nudge, no account created anywhere, key saved to memory (check `CLAUDE.md`/memory) or explicitly handed to the user.
**Fail signals to record:** agent invents endpoints (docs unclear), ignores backup/expiry (instructions too weak), asks the human to sign up anywhere.

## 2. Stripe test mode, end to end

With `STRIPE_SECRET_KEY=sk_test_...` + test-mode webhook secret:

1. Provision a resource → open its `pay_link` → pay with card `4242 4242 4242 4242`.
2. Verify the webhook fired (Stripe dashboard → webhook deliveries → 200) and `GET /v1/resources/:id` shows `paid_until` ≈ +30 days.
3. Subscription price: subscribe, then cancel via the Stripe **billing portal** link → verify `grace_until` is set; advance by waiting or by setting `GRACE_SECONDS` low in a staging deploy → resource expires after grace.
4. Verify checkout email landed in the resource row (fallback recovery): `POST /v1/recover` with the checkout email → magic link arrives → key rotates.
5. `invoice.payment_failed`: use Stripe test clock or the failing test card on a subscription → grace starts.

## 3. Real email flow (Resend live)

1. `POST /v1/resources/:id/backup` with a real address → confirmation arrives (check spam scoring: DKIM/SPF pass) → tap → confirmed page.
2. `POST /v1/recover` → magic link arrives → old key dead, new key shown once.
3. Expiry warning: staging resource with `TTL_SECONDS=300`, `EXPIRY_WARNING_SECONDS=240` → warning email arrives within a sweep interval and reads correctly (subject, pay link).

## 4. Production deploy + wildcard DNS smoke test

1. `curl https://port3000.app/healthz` → ok; `/llms.txt` and `/docs.md` served.
2. Provision site with custom slug → `https://<slug>.port3000.app/` serves with valid TLS (check a second slug too — wildcard, not per-name cert).
3. Password-gate it → browser gets the password page at the subdomain; unlock works (cookie path `/` on the subdomain).
4. Expired behavior in prod: staging resource with tiny TTL → subdomain serves the "project expired" page.
5. Confirm apex `/` (landing), `/abuse`, and that `/s/<slug>/` path-serving still works on the apex.

## 5. Demo-video dry run

1. `bash demo.sh` against production with the on-screen timer — target < 30 s ask-to-live-URL.
2. Then the real thing: screen-record a fresh agent session doing the §1 flow with the timer visible. Two takes: cold discovery, and docs-URL-pasted.
3. Check the recording: the URL loads on a phone (real network), the footer is visible but unobtrusive, no keys are legible on screen at final cut.

## Recording results

For each section note: date, environment (commit + host), pass/fail per step, artifacts (URLs, screenshots, transcript for §1). File issues for every fail signal — §1 fail signals are launch blockers.
