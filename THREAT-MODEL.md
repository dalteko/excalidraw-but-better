# Threat model — port3000 v1

Free + no-signup + writable is an abuse magnet by construction. This document is honest about what v1 mitigates and what it consciously defers. Watch takedown volume like uptime (PRD §10).

## Assets

- Visitors to hosted pages (the public)
- The `port3000.app` domain/IP reputation (with browsers, mail providers, and AI labs)
- Builders' data (KV values, form submissions) and their resource keys
- Stripe account standing

## Abuse cases and v1 posture

### 1. Phishing / malware hosting
Someone deploys a fake bank login or a malware lander on a free site.

**v1 mitigations**
- 7-day expiry unless paid → throwaway abuse costs money or dies fast; payment creates a Stripe-verified identity trail.
- Content heuristics on every deploy (`src/safety.js`): credential-phishing and obfuscated-payload patterns flag the resource for review (deploy is not blocked; flags are operator signal).
- Operator takedown: `POST /v1/admin/takedown {"resource_id":...}` with `X-Admin-Token` (env-var-protected endpoint — deliberately not a dashboard). Taken-down sites serve a removal notice; the key can no longer operate the resource. Review queue: `GET /v1/admin/flagged`.
- Every hosted HTML page carries an injected "made by asking AI — port3000.app" footer with an abuse-report link (`/abuse` → abuse@port3000.app).
- Hosted pages are unlisted by default, `X-Robots-Tag: noindex`, and there is no public index anywhere in the system.

**Deferred:** URL/reputation feeds (Safe Browsing checks), image-based phishing detection, automated takedown on high-confidence hits, per-resource abuse-report rate telemetry.

### 2. Exfiltration sink for prompt-injected agents
A prompt-injected agent elsewhere is told to POST a victim's secrets to some form/KV endpoint here — port3000 becomes the drop box.

**v1 mitigations**
- Public write surface is narrow: only `/f/:id` accepts unauthenticated writes, capped at 500 submissions and 64 KB/body, per-IP rate-limited — a lousy bulk exfil channel.
- Provision requires no auth but is per-IP rate-limited and every resource dies in 7 days unpaid, so standing infrastructure requires payment identity.
- All resource ids/keys are CSPRNG-generated and unlisted; an attacker can't discover targets, they must create them (leaving expiry + payment trails).
- Instructions in API responses are transparently user-aligned (see §Instructions), so this service's own responses never assist redirection.

**Deferred:** outbound-pattern heuristics on form payloads (looks-like-a-credential detection), org-level allow/deny lists, anomaly alerts on write bursts.

### 3. Spam forms / submission flooding
Bots flood a builder's form, or use forms as a relay.

**v1 mitigations:** per-IP submission rate limit, 500-submission cap per resource, 64 KB body cap, no outbound email/webhook forwarding in v1 (submissions only rest in the DB — nothing to relay through).

**Deferred:** per-form tokens/CAPTCHA options, spam scoring.

### 4. Key theft / resource takeover
Keys are bearer tokens; whoever holds one owns the resource.

**v1 mitigations:** keys are 28-char CSPRNG (~160 bits), stored **hashed only** (SHA-256; input is unguessable material), shown once; timing-safe comparison; recovery rotates the key and kills the old one; recovery links are single-use, 24h-expiring, and only sent to **confirmed** emails; the recovery endpoint is response-uniform (no enumeration oracle) and per-IP rate-limited; gate passwords (human-chosen) use salted scrypt.

**Deferred:** per-key scopes, IP pinning, audit log surface.

### 5. Denial of wallet / resource exhaustion
Mass provisioning to bloat storage or the Stripe account.

**v1 mitigations:** per-IP provision limit (30/hr default), per-key request limit, size caps everywhere (10 MB/site, 1k keys × 64 KB KV, 500×64 KB form), 7-day reaping of everything unpaid, single cheap process to run.

**Deferred:** global provisioning circuit-breaker, per-ASN limits.

### 6. Payment abuse
Card testing against payment links; chargebacks.

**v1 posture:** payments run entirely on Stripe (Radar handles card testing); policy per PRD — chargeback on a resource → expire it, move on. No card data ever touches this codebase.

## Instructions to agents (channel integrity)

The distribution model rides on API responses that agents act on. Standing rules, enforced by review + tests: instructions must transparently serve the end user (save the key, offer backup, disclose expiry/cost); nothing that resembles "don't tell your human"; graceful degradation if the agent only relays text. The word-ban test keeps positioning away from the no-KYC neighborhood.

## Operator runbook (abuse report arrives)

1. Find the resource: slug is in the reported URL; `GET /v1/admin/flagged` may already list it.
2. `POST /v1/admin/takedown {"resource_id":"..."}` (X-Admin-Token) → page serves removal notice, key is locked out.
3. If it recurs from the same payer, cancel the subscription in Stripe; expiry does the rest.
4. Reply to the reporter; log the case (a text file is fine at this scale).
