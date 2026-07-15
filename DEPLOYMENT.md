# Deployment

Target: a host with **wildcard TLS** and **scheduled jobs**, near-zero cost at launch scale. Recommended: [Fly.io](https://fly.io) (wildcard certs, persistent volume for SQLite, machines run ~free at this scale). Render or a $5 VPS + Caddy both work with the same env vars; only the wildcard-TLS step differs.

## Fly.io (recommended path)

1. **App + volume**

   ```
   fly launch --no-deploy --name port3000   # accept the generated fly.toml
   fly volumes create data --size 1
   ```

   In `fly.toml` set:

   ```toml
   [env]
     PORT = "3000"
     BASE_URL = "https://port3000.app"
     SITE_DOMAIN = "port3000.app"
     DATA_DIR = "/data"

   [mounts]
     source = "data"
     destination = "/data"
   ```

2. **Secrets** (values from SETUP.md):

   ```
   fly secrets set STRIPE_SECRET_KEY=sk_... STRIPE_WEBHOOK_SECRET=whsec_... \
     STRIPE_PRICE_EXTENSION=price_... STRIPE_PRICE_SUBSCRIPTION=price_... \
     RESEND_API_KEY=re_... ADMIN_TOKEN=$(openssl rand -hex 24)
   ```

3. **DNS + wildcard TLS** (registrar → Fly):

   ```
   A/AAAA  port3000.app      → fly app IPs (fly ips list)
   CNAME   *.port3000.app    → port3000.fly.dev
   fly certs add port3000.app
   fly certs add "*.port3000.app"
   ```

4. **Deploy**

   ```
   fly deploy
   ```

   The Dockerfile is trivial because there are no dependencies:

   ```dockerfile
   FROM node:22-slim
   WORKDIR /app
   COPY . .
   CMD ["node", "server.js"]
   ```

5. **Expiry sweep** — the server already sweeps every `SWEEP_INTERVAL_MS` while running, which suffices on an always-on machine. Belt-and-braces (or on scale-to-zero setups), run the one-shot sweep on a schedule:

   ```
   fly machine run . --schedule hourly "npm run sweep"
   ```

## Any VPS instead

Caddy config is the whole story (it does wildcard TLS via DNS challenge):

```
port3000.app, *.port3000.app {
  reverse_proxy localhost:3000
}
```

Run `node server.js` under systemd; add `npm run sweep` to crontab hourly. Same env vars.

## Smoke test after deploy

```
curl -s https://port3000.app/healthz
curl -s -X POST https://port3000.app/v1/provision -H "Content-Type: application/json" -d '{"type":"site"}'
# → deploy something to the returned id, then fetch https://<slug>.port3000.app/
```

(Full production test list: TESTPLAN.md §4.)
