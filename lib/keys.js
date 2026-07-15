import { randomBytes, createHash } from 'node:crypto';

// pk_ = "publishable-looking" but it is the full capability. The agent IS the owner.
export const genApiKey = () => 'pk_' + randomBytes(24).toString('hex');
export const hashKey = (k) => createHash('sha256').update(k).digest('hex');

export const genResourceId = () => 'res_' + randomBytes(9).toString('hex');
export const genSlug = () => randomBytes(5).toString('hex'); // 10 lowercase hex chars
export const genToken = () => randomBytes(24).toString('hex');
export const genId = (prefix = 'id') => `${prefix}_${randomBytes(9).toString('hex')}`;

// Slugs are user-suppliable for sites; keep them URL-safe and non-colliding with API paths.
const RESERVED = new Set(['v1', 's', 'f', 'pay', 'backup', 'recover', 'docs', 'llms.txt', 'health', 'abuse']);
export function normalizeSlug(raw) {
  const s = String(raw || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  if (!s || RESERVED.has(s)) return null;
  return s;
}
