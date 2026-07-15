// Content scanning on deploy. Free + no-signup + writable is an abuse magnet, so
// this ships with v1, not later. Cheap heuristics that catch the obvious
// credential-phishing and malware-dropper patterns; a real deployment layers a
// proper classifier + a fast human takedown path on top. Tuned to avoid nuking
// legitimate login UIs (a password field alone is fine — it's the brand-spoof +
// credential-capture combination that flags).

const BRAND_SPOOF = /\b(paypal|apple\s?id|icloud|microsoft|office\s?365|netflix|coinbase|metamask|wells\s?fargo|bank\s?of\s?america|chase|irs|hmrc|usps|dhl)\b/i;
const CREDENTIAL_CAPTURE = /(verify your (account|identity)|confirm your password|unusual (sign|activity)|your account (has been|will be) (locked|suspended|limited)|update your (payment|billing) (info|details)|seed phrase|recovery phrase|private key)/i;
const WALLET_DRAINER = /(eth_sendTransaction|wallet_requestPermissions|drainer|seedphrase)/i;
const OBFUSCATED = /(eval\(atob\(|eval\(function\(p,a,c,k,e|document\.write\(unescape\(|String\.fromCharCode\((?:\d+,){20,})/;

export function scanContent(buf, contentType = '') {
  if (!/html|javascript|text|svg|xml|json|^$/.test(contentType) && contentType) {
    return { flagged: false, reasons: [] };
  }
  const text = buf.toString('utf8').slice(0, 512 * 1024); // scan first 512KB
  const reasons = [];

  const brand = BRAND_SPOOF.test(text);
  const cred = CREDENTIAL_CAPTURE.test(text);
  const hasPasswordField = /type\s*=\s*["']?password/i.test(text);

  if (brand && (cred || hasPasswordField)) {
    reasons.push('brand impersonation combined with credential capture (phishing heuristic)');
  }
  if (WALLET_DRAINER.test(text) && CREDENTIAL_CAPTURE.test(text)) {
    reasons.push('crypto wallet / seed-phrase capture pattern');
  }
  if (OBFUSCATED.test(text)) {
    reasons.push('obfuscated script payload (malware-dropper heuristic)');
  }

  return { flagged: reasons.length > 0, reasons };
}
