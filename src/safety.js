// Basic content heuristics run on every site deploy. This is deliberately a
// coarse first line: it flags obviously suspicious content for operator
// review (it does not block the deploy), and the operator can set a takedown
// flag via the admin endpoint documented in THREAT-MODEL.md.

const SUSPICIOUS_PATTERNS = [
  // Credential-phishing tells
  /verify\s+your\s+(account|identity|password)/i,
  /(confirm|update)\s+your\s+(billing|payment)\s+(info|information|details)/i,
  /your\s+account\s+(has\s+been|will\s+be)\s+(suspended|locked|closed)/i,
  /(seed\s+phrase|recovery\s+phrase|secret\s+recovery)/i,
  /(metamask|coinbase|binance).{0,80}(password|login|wallet)/is,
  /(paypal|apple\s*id|amazon|netflix|bank\s+of\s+america|wells\s+fargo|chase).{0,80}(sign\s*in|log\s*in|password)/is,
  // Malware-ish tells
  /powershell\s+-enc/i,
  /document\.write\(unescape\(/i,
  /eval\(atob\(/i,
];

export function scanContent(files) {
  const reasons = [];
  for (const [path, content] of Object.entries(files)) {
    if (typeof content !== 'string') continue;
    for (const pattern of SUSPICIOUS_PATTERNS) {
      if (pattern.test(content)) {
        reasons.push(`${path}: matched ${pattern}`);
        break;
      }
    }
  }
  return reasons;
}

// The footer injected on hosted pages: attribution + abuse-report link.
// Injected server-side just before </body> on every served HTML document, so
// it survives redeploys and cannot be removed by page content alone.
export function injectFooter(html, baseUrl) {
  const footer =
    `<div style="position:fixed;bottom:8px;right:10px;font:11px/1.4 system-ui,sans-serif;` +
    `opacity:.55;background:rgba(255,255,255,.85);padding:2px 8px;border-radius:6px;z-index:2147483647">` +
    `made by asking AI — <a href="${baseUrl}/" style="color:inherit">port3000.app</a> · ` +
    `<a href="${baseUrl}/abuse" style="color:inherit">report abuse</a></div>`;
  const idx = html.toLowerCase().lastIndexOf('</body>');
  if (idx === -1) return html + footer;
  return html.slice(0, idx) + footer + html.slice(idx);
}
