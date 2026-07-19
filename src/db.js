import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

// The whole backend state, deliberately close to the PRD's single table.
// Extra tables hold only what versions/gating/forms/KV need.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS resources (
  resource_id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  api_key_hash TEXT NOT NULL,
  email TEXT,
  email_confirmed INTEGER NOT NULL DEFAULT 0,
  stripe_customer_id TEXT,
  stripe_subscription_id TEXT,
  expires_at INTEGER NOT NULL,
  paid_until INTEGER,
  grace_until INTEGER,
  created_at INTEGER NOT NULL,
  pay_link TEXT,
  slug TEXT UNIQUE,
  gate_mode TEXT NOT NULL DEFAULT 'public',
  gate_password_hash TEXT,
  current_version INTEGER NOT NULL DEFAULT 0,
  flagged INTEGER NOT NULL DEFAULT 0,
  flagged_reason TEXT,
  takedown INTEGER NOT NULL DEFAULT 0,
  expiry_warned INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active'
);
CREATE TABLE IF NOT EXISTS site_versions (
  resource_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  files TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  PRIMARY KEY (resource_id, version)
);
CREATE TABLE IF NOT EXISTS kv (
  resource_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (resource_id, key)
);
CREATE TABLE IF NOT EXISTS form_submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  resource_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  content_type TEXT,
  body TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_form_submissions ON form_submissions (resource_id, id);
CREATE TABLE IF NOT EXISTS email_tokens (
  token TEXT PRIMARY KEY,
  resource_id TEXT NOT NULL,
  purpose TEXT NOT NULL,
  email TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS users (
  site_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  email TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (site_id, email)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_id ON users (site_id, user_id);
CREATE TABLE IF NOT EXISTS user_tokens (
  token_hash TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  user_id TEXT,                   -- null for login tokens (user may not exist yet)
  email TEXT NOT NULL,
  purpose TEXT NOT NULL,          -- 'login' (magic link) | 'session'
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0
);
`;

// Tier 2 columns, added via guarded ALTER TABLE so existing v1 data dirs
// keep working (SQLite has no ADD COLUMN IF NOT EXISTS).
const RESOURCE_MIGRATIONS = {
  proxy_target: 'TEXT',
  proxy_headers: 'TEXT',           // JSON {name: secretValue} — write-only via API
  proxy_origins: 'TEXT',           // JSON array of allowed Origin values
  users_enabled: 'INTEGER NOT NULL DEFAULT 0',
  custom_domain: 'TEXT',
};

export function openDb(dataDir) {
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(join(dataDir, 'port3000.db'));
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  const existing = new Set(db.prepare('PRAGMA table_info(resources)').all().map((c) => c.name));
  for (const [col, type] of Object.entries(RESOURCE_MIGRATIONS)) {
    if (!existing.has(col)) db.exec(`ALTER TABLE resources ADD COLUMN ${col} ${type}`);
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_custom_domain ON resources (custom_domain)');
  return db;
}

export function getResourceByDomain(db, domain) {
  return db.prepare('SELECT * FROM resources WHERE custom_domain = ?').get(domain) ?? null;
}

export function getResource(db, id) {
  return db.prepare('SELECT * FROM resources WHERE resource_id = ?').get(id) ?? null;
}

export function getResourceByKeyHash(db, hash) {
  return db.prepare('SELECT * FROM resources WHERE api_key_hash = ?').get(hash) ?? null;
}

export function getResourceBySlug(db, slug) {
  return db.prepare('SELECT * FROM resources WHERE slug = ?').get(slug) ?? null;
}

// A resource stays alive until the latest of: its free-tier expiry, what has
// been paid for, and any post-cancellation grace period.
export function effectiveExpiry(resource) {
  return Math.max(
    resource.expires_at,
    resource.paid_until ?? 0,
    resource.grace_until ?? 0,
  );
}

export function isExpired(resource, now = Date.now()) {
  return now > effectiveExpiry(resource);
}
