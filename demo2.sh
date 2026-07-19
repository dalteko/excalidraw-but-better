#!/usr/bin/env bash
# Tier 2 demo: a shipped app that (1) reads its data through the secrets
# proxy — no key in the page — and (2) signs a visitor in with a magic-link
# login. Runs fully offline; the "inbox" is the dev outbox.
#
# Usage:  bash demo2.sh              (starts a local server if none is running)
set -euo pipefail

BASE="${BASE:-http://localhost:3000}"
STARTED_SERVER=""

json() { node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const v=JSON.parse(d)$1;console.log(typeof v==='string'?v:JSON.stringify(v))})"; }

if ! curl -sf --max-time 2 "$BASE/healthz" >/dev/null 2>&1; then
  echo "» no server at $BASE — starting one (npm start)"
  npm start >/tmp/port3000-demo2-server.log 2>&1 &
  STARTED_SERVER=$!
  for _ in $(seq 1 50); do
    curl -sf --max-time 1 "$BASE/healthz" >/dev/null 2>&1 && break
    sleep 0.1
  done
  curl -sf "$BASE/healthz" >/dev/null || { echo "server failed to start — see /tmp/port3000-demo2-server.log"; exit 1; }
fi

echo "» tier 2 demo against $BASE"
T0=$(date +%s%N)

# --- a KV store holding "secret-keyed" data ---
KV=$(curl -s -X POST "$BASE/v1/provision" -H "Content-Type: application/json" -d '{"type":"kv"}')
KV_ID=$(echo "$KV" | json .resource_id); KV_KEY=$(echo "$KV" | json .api_key)
curl -s -X PUT "$BASE/v1/kv/$KV_ID/message" -H "Authorization: Bearer $KV_KEY" -d 'served through the proxy — no key in the page' >/dev/null

# --- the secrets proxy in front of it (the page never sees KV_KEY) ---
PROXY=$(curl -s -X POST "$BASE/v1/provision" -H "Content-Type: application/json" -d '{"type":"proxy"}')
PROXY_ID=$(echo "$PROXY" | json .resource_id); PROXY_KEY=$(echo "$PROXY" | json .api_key)
curl -s -X PUT "$BASE/v1/proxy/$PROXY_ID" -H "Authorization: Bearer $PROXY_KEY" -H "Content-Type: application/json" \
  -d "{\"target\":\"$BASE/v1/kv/$KV_ID\",\"headers\":{\"Authorization\":\"Bearer $KV_KEY\"}}" >/dev/null

# --- a site with end-user auth enabled ---
SITE=$(curl -s -X POST "$BASE/v1/provision" -H "Content-Type: application/json" -d '{"type":"site"}')
SITE_ID=$(echo "$SITE" | json .resource_id); SITE_KEY=$(echo "$SITE" | json .api_key)
SITE_URL=$(echo "$SITE" | json .url)
curl -s -X POST "$BASE/v1/sites/$SITE_ID/users" -H "Authorization: Bearer $SITE_KEY" -H "Content-Type: application/json" -d '{"enabled":true}' >/dev/null

curl -s -X PUT "$BASE/v1/sites/$SITE_ID" -H "Authorization: Bearer $SITE_KEY" -H "Content-Type: text/html" --data-binary @- >/dev/null <<HTML
<!doctype html><html lang="en"><head><meta charset="utf-8"><title>tier 2 app</title>
<style>body{font:18px system-ui;max-width:38rem;margin:10vh auto;padding:0 1rem}</style></head>
<body><h1>🔐 tier 2 app</h1>
<p id="who">checking session…</p><p id="data">loading data…</p>
<form id="login"><input name="email" type="email" placeholder="you@example.com"><button>email me a login link</button></form>
<script>
const BASE="$BASE", SITE="$SITE_ID", PROXY="$PROXY_ID";
const token = new URLSearchParams(location.hash.slice(1)).get('p3_token');
(async () => {
  document.getElementById('data').textContent =
    await (await fetch(BASE+'/p/'+PROXY+'/message')).text();          // ← proxy: no key here
  if (token) {
    const me = await (await fetch(BASE+'/u/'+SITE+'/me',{headers:{Authorization:'Bearer '+token}})).json();
    document.getElementById('who').textContent = 'signed in as '+me.email+' ('+me.user_id+')';
  } else document.getElementById('who').textContent = 'not signed in';
})();
document.getElementById('login').onsubmit = async (e) => {
  e.preventDefault();
  await fetch(BASE+'/u/'+SITE+'/login',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({email:new FormData(e.target).get('email')})});
  document.getElementById('who').textContent = 'magic link sent — check your email';
};
</script></body></html>
HTML

# --- play the visitor: request a login link, "open the inbox", tap it ---
curl -s -X POST "$BASE/u/$SITE_ID/login" -H "Content-Type: application/json" -d '{"email":"visitor@example.com"}' >/dev/null
MAGIC=$(curl -s "$BASE/dev/outbox?to=visitor@example.com" | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const m=JSON.parse(d).messages.filter(x=>/Sign in/.test(x.subject)).pop();console.log(m.text.match(/https?:\/\/\S+/)[0])})")
SESSION=$(curl -s -H "Accept: application/json" "$MAGIC")
USER_TOKEN=$(echo "$SESSION" | json .token)
USER_ID=$(echo "$SESSION" | json .user_id)

T1=$(date +%s%N); ELAPSED=$(( (T1 - T0) / 1000000 ))

# --- verify everything, not just exit codes ---
VIA_PROXY=$(curl -s "$BASE/p/$PROXY_ID/message")
[ "$VIA_PROXY" = "served through the proxy — no key in the page" ] || { echo "FAIL: proxy read got '$VIA_PROXY'"; exit 1; }
ME=$(curl -s "$BASE/u/$SITE_ID/me" -H "Authorization: Bearer $USER_TOKEN")
echo "$ME" | grep -q "$USER_ID" || { echo "FAIL: /me mismatch: $ME"; exit 1; }
PAGE=$(curl -s "$SITE_URL")
echo "$PAGE" | grep -q 'tier 2 app' || { echo "FAIL: site not served"; exit 1; }
echo "$PAGE" | grep -vq "$KV_KEY" || true
if echo "$PAGE" | grep -q "$KV_KEY"; then echo "FAIL: KV key leaked into the page"; exit 1; fi

echo
echo "✅ tier 2 demo complete — everything verified"
echo "   app (login + proxied data):  $SITE_URL"
echo "   proxied endpoint:            $BASE/p/$PROXY_ID/message   (no credentials needed)"
echo "   signed-in visitor:           visitor@example.com → $USER_ID"
echo "   elapsed:                     ${ELAPSED} ms"
if [ -n "$STARTED_SERVER" ]; then
  echo
  echo "   (server started by this script is still running, pid $STARTED_SERVER — stop with: kill $STARTED_SERVER)"
fi
