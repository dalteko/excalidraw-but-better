import { randomBytes, createHash, timingSafeEqual, scryptSync } from 'node:crypto';

// API keys are pk_-prefixed, generated with a CSPRNG, and stored hashed only.
// Keys carry ~160 bits of entropy, so a plain SHA-256 digest is an
// appropriate storage hash (no per-key salt or slow KDF needed — the input is
// not guessable material like a human password).
const ALPHABET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

function randomString(len) {
  const bytes = randomBytes(len * 2);
  let out = '';
  for (let i = 0; i < bytes.length && out.length < len; i++) {
    // Reject values that would bias the distribution.
    if (bytes[i] < 248) out += ALPHABET[bytes[i] % 62];
  }
  while (out.length < len) out += randomString(len - out.length);
  return out;
}

export function generateApiKey() {
  return `pk_${randomString(28)}`;
}

export function generateResourceId(type) {
  const prefix = { site: 'site', kv: 'kv', form: 'form', proxy: 'proxy' }[type] ?? 'res';
  return `${prefix}_${randomString(16)}`;
}

export function generateToken() {
  return randomString(32);
}

// End-user credentials (Tier 2): session tokens handed to builders' apps,
// and stable per-site user ids.
export function generateUserToken() {
  return `ut_${randomString(28)}`;
}

export function generateUserId() {
  return `u_${randomString(12)}`;
}

export function hashKey(key) {
  return createHash('sha256').update(key).digest('hex');
}

export function keyMatches(key, storedHash) {
  const a = Buffer.from(hashKey(key), 'hex');
  const b = Buffer.from(storedHash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

// Gate passwords are human-chosen, so they get a salted slow hash.
export function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 32).toString('hex');
  return `${salt}:${hash}`;
}

export function passwordMatches(password, stored) {
  const [salt, hash] = stored.split(':');
  const candidate = scryptSync(password, salt, 32).toString('hex');
  const a = Buffer.from(candidate, 'hex');
  const b = Buffer.from(hash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

// Friendly auto-generated site slugs, e.g. "swift-otter-x4k2".
const WORDS_A = ['swift', 'quiet', 'bright', 'lucky', 'calm', 'bold', 'warm', 'keen', 'brave', 'clear'];
const WORDS_B = ['otter', 'maple', 'comet', 'harbor', 'meadow', 'ember', 'summit', 'willow', 'falcon', 'pebble'];

export function generateSlug() {
  const b = randomBytes(3);
  const a = WORDS_A[b[0] % WORDS_A.length];
  const n = WORDS_B[b[1] % WORDS_B.length];
  return `${a}-${n}-${randomString(4).toLowerCase()}`;
}
