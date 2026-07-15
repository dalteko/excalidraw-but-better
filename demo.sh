#!/usr/bin/env bash
# The PRD demo: provision a KV store, write data, deploy a live dashboard that
# reads it through the API, provision a form, submit to it — and print the
# live URL plus total elapsed time. Target: well under 30 seconds.
#
# Usage:  bash demo.sh              (starts a local server if none is running)
#         BASE=https://port3000.app bash demo.sh   (run against any instance)
set -euo pipefail

BASE="${BASE:-http://localhost:3000}"
STARTED_SERVER=""

json() { node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const v=JSON.parse(d)$1;console.log(typeof v==='string'?v:JSON.stringify(v))})"; }

# --- bring the system up if needed ---
if ! curl -sf --max-time 2 "$BASE/healthz" >/dev/null 2>&1; then
  echo "» no server at $BASE — starting one (npm start)"
  npm start >/tmp/port3000-demo-server.log 2>&1 &
  STARTED_SERVER=$!
  for _ in $(seq 1 50); do
    curl -sf --max-time 1 "$BASE/healthz" >/dev/null 2>&1 && break
    sleep 0.1
  done
  curl -sf "$BASE/healthz" >/dev/null || { echo "server failed to start — see /tmp/port3000-demo-server.log"; exit 1; }
fi

echo "» demo starting against $BASE"
T0=$(date +%s%N)

# --- 1. provision a KV store and write live data ---
KV=$(curl -s -X POST "$BASE/v1/provision" -H "Content-Type: application/json" -d '{"type":"kv"}')
KV_ID=$(echo "$KV" | json .resource_id)
KV_KEY=$(echo "$KV" | json .api_key)
curl -s -X PUT "$BASE/v1/kv/$KV_ID/visitors"  -H "Authorization: Bearer $KV_KEY" -d '128' >/dev/null
curl -s -X PUT "$BASE/v1/kv/$KV_ID/signups"   -H "Authorization: Bearer $KV_KEY" -d '23'  >/dev/null
curl -s -X PUT "$BASE/v1/kv/$KV_ID/mood"      -H "Authorization: Bearer $KV_KEY" -d '🚀 shipping' >/dev/null

# --- 2. provision a form (the dashboard links to it) ---
FORM=$(curl -s -X POST "$BASE/v1/provision" -H "Content-Type: application/json" -d '{"type":"form"}')
FORM_ID=$(echo "$FORM" | json .resource_id)
FORM_KEY=$(echo "$FORM" | json .api_key)
FORM_URL=$(echo "$FORM" | json .url)

# --- 3. provision a site and deploy a dashboard that reads the KV via the API ---
SITE=$(curl -s -X POST "$BASE/v1/provision" -H "Content-Type: application/json" -d '{"type":"site"}')
SITE_ID=$(echo "$SITE" | json .resource_id)
SITE_KEY=$(echo "$SITE" | json .api_key)
SITE_URL=$(echo "$SITE" | json .url)

DASH=$(cat <<HTML
<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>live dashboard</title>
<style>body{font:18px system-ui;max-width:40rem;margin:10vh auto;padding:0 1rem}
.stat{display:inline-block;background:#f0f0f8;border-radius:12px;padding:1rem 2rem;margin:.5rem;font-size:2rem}
small{display:block;font-size:.85rem;color:#666}</style></head>
<body><h1>📊 live dashboard</h1><p>numbers fetched from a port3000 KV store, in your browser, right now:</p>
<div id="stats">loading…</div>
<form method="POST" action="$FORM_URL"><input name="note" placeholder="leave a note"><button>send</button></form>
<script>
const BASE="$BASE", ID="$KV_ID", KEY="$KV_KEY";
(async () => {
  const el = document.getElementById('stats'); el.innerHTML='';
  for (const k of ['visitors','signups','mood']) {
    const v = await (await fetch(BASE+'/v1/kv/'+ID+'/'+k, {headers:{Authorization:'Bearer '+KEY}})).text();
    el.insertAdjacentHTML('beforeend', '<span class="stat">'+v+'<small>'+k+'</small></span>');
  }
})();
</script></body></html>
HTML
)
curl -s -X PUT "$BASE/v1/sites/$SITE_ID" -H "Authorization: Bearer $SITE_KEY" -H "Content-Type: text/html" --data-binary "$DASH" >/dev/null

# --- 4. submit to the form (as a visitor would) ---
curl -s -X POST "$FORM_URL" -d 'note=hello from the demo' >/dev/null

T1=$(date +%s%N)
ELAPSED=$(( (T1 - T0) / 1000000 ))

# --- verify, not just assert exit codes ---
PAGE=$(curl -s "$SITE_URL")
echo "$PAGE" | grep -q 'live dashboard' || { echo "FAIL: dashboard not served"; exit 1; }
echo "$PAGE" | grep -q 'made by asking AI' || { echo "FAIL: footer missing"; exit 1; }
VISITORS=$(curl -s "$BASE/v1/kv/$KV_ID/visitors" -H "Authorization: Bearer $KV_KEY")
[ "$VISITORS" = "128" ] || { echo "FAIL: kv readback got '$VISITORS'"; exit 1; }
SUBS=$(curl -s "$BASE/v1/forms/$FORM_ID/submissions" -H "Authorization: Bearer $FORM_KEY")
echo "$SUBS" | grep -q 'hello from the demo' || { echo "FAIL: form submission missing"; exit 1; }

echo
echo "✅ demo complete — everything verified"
echo "   live dashboard:  $SITE_URL   (open it in a browser)"
echo "   kv store:        $BASE/v1/kv/$KV_ID  (3 keys)"
echo "   form endpoint:   $FORM_URL  (1 submission stored)"
echo "   elapsed:         ${ELAPSED} ms from first provision to submitted form"
if [ -n "$STARTED_SERVER" ]; then
  echo
  echo "   (the server this script started is still running, pid $STARTED_SERVER —"
  echo "    stop it with: kill $STARTED_SERVER)"
fi
