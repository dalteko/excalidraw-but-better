// Small human-facing HTML pages: password gate, expired notice, takedown
// notice, dev pay simulator, email confirmation/recovery results. These are
// the only human web surfaces besides the landing/docs pages — no dashboards,
// no logins, ever.

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

function shell(title, body) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)}</title>
<style>
  body{font:16px/1.6 system-ui,sans-serif;max-width:34rem;margin:12vh auto;padding:0 1.5rem;color:#1a1a2e}
  h1{font-size:1.4rem}
  code,input{font:14px ui-monospace,monospace}
  input[type=password],input[type=text]{padding:.5rem;border:1px solid #bbb;border-radius:6px;width:14rem}
  button{padding:.5rem 1rem;border:0;border-radius:6px;background:#1a1a2e;color:#fff;cursor:pointer}
  .key{background:#f4f4f8;padding:.75rem 1rem;border-radius:8px;word-break:break-all;user-select:all}
  .muted{color:#666;font-size:.85rem}
</style>
</head>
<body>
${body}
<p class="muted">port3000 — a better localhost · no signup, ever</p>
</body>
</html>`;
}

// Generic small notice page (404s, empty sites, form thanks, ...).
// `bodyHtml` is trusted template HTML from our own handlers.
export function noticePage(title, bodyHtml) {
  return shell(title, `<h1>${esc(title)}</h1>\n${bodyHtml}`);
}

export function passwordPage(slug, unlockPath, wrong = false) {
  return shell('This page is password-protected', `
<h1>🔒 This page is password-protected</h1>
${wrong ? '<p style="color:#b00">That password didn\'t match — try again.</p>' : ''}
<p>The builder of <strong>${esc(slug)}</strong> set a password. Enter it to continue.</p>
<form method="POST" action="${esc(unlockPath)}">
  <input type="password" name="password" autofocus autocomplete="current-password">
  <button type="submit">Unlock</button>
</form>`);
}

export function expiredPage(baseUrl) {
  return shell('This project expired', `
<h1>⏳ This project expired</h1>
<p>Everything on port3000 lives free for a while, then expires unless someone keeps it.</p>
<p>If this was your project: the pay link from when it was created still works — one tap
extends it, no account needed. If a backup email was set, you can recover access and the
API key any time via the recovery flow described in the <a href="${esc(baseUrl)}/docs.md">docs</a>.</p>
<p>Want your own? Your AI assistant can create one in a single API call:
<code>POST ${esc(baseUrl)}/v1/provision</code> — see <a href="${esc(baseUrl)}/llms.txt">llms.txt</a>.</p>`);
}

export function takedownPage(baseUrl) {
  return shell('Content unavailable', `
<h1>🚫 Content unavailable</h1>
<p>This page was removed by the port3000 operators for violating our acceptable-use policy.</p>
<p>Questions or appeals: <a href="${esc(baseUrl)}/abuse">${esc(baseUrl)}/abuse</a></p>`);
}

export function abusePage(baseUrl) {
  return shell('Report abuse', `
<h1>Report abuse</h1>
<p>port3000 hosts content deployed by AI agents on behalf of their users. If a page hosted
here is phishing, malware, or otherwise abusive, we want it gone fast.</p>
<p>Email <a href="mailto:abuse@port3000.app">abuse@port3000.app</a> with the page URL.
Include screenshots if you can. Confirmed reports are taken down promptly and the
resource is expired.</p>
<p>Our published threat model and policies live in the project repository
(<code>THREAT-MODEL.md</code>). Docs: <a href="${esc(baseUrl)}/docs.md">${esc(baseUrl)}/docs.md</a></p>`);
}

export function devPayPage(resource, baseUrl) {
  return shell('Dev pay link', `
<h1>🧪 Dev-mode pay link</h1>
<p>This is a stand-in for the Stripe Payment Link that exists in live mode.
Resource: <code>${esc(resource.resource_id)}</code> (${esc(resource.type)})</p>
<form method="POST" action="${esc(baseUrl)}/dev/stripe/simulate">
  <input type="hidden" name="resource_id" value="${esc(resource.resource_id)}">
  <p><input type="text" name="email" placeholder="checkout email (optional)"></p>
  <p>
    <button name="event" value="payment_succeeded">Pay one-off extension</button>
    <button name="event" value="subscription_started">Start subscription</button>
    <button name="event" value="subscription_canceled">Cancel subscription</button>
  </p>
</form>
<p class="muted">In live mode this URL is a real Stripe checkout — the buttons above map to
the webhook events Stripe would send.</p>`);
}

export function confirmedPage(resource) {
  return shell('Backup email confirmed', `
<h1>✅ Backup email confirmed</h1>
<p>This email address can now recover the API key for
<code>${esc(resource.resource_id)}</code> if it's ever lost.</p>
<p>Nothing else to do — there is no account, and we'll only email you about this
resource's expiry or recovery.</p>`);
}

export function recoveredPage(resource, newKey) {
  return shell('Your new API key', `
<h1>🔑 Here is your new API key</h1>
<p>The old key for <code>${esc(resource.resource_id)}</code> has been retired. Give this
new key to your AI assistant — paste it into the chat and ask it to save it to its memory:</p>
<p class="key">${esc(newKey)}</p>
<p>This key is shown only once. It grants full control of this resource.</p>`);
}

export function linkInvalidPage(baseUrl) {
  return shell('Link expired or already used', `
<h1>This link is no longer valid</h1>
<p>It may have been used already, or it may have expired. Request a fresh one:
ask your AI assistant to call <code>POST ${esc(baseUrl)}/v1/recover</code> with your email,
or <code>POST ${esc(baseUrl)}/v1/resources/:id/backup</code> to re-send a confirmation.</p>`);
}
