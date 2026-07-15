// port3000 — the whole backend is one canonical table (`resources`) plus a few
// content tables it points at. No account system, ever.

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const DB_PATH = process.env.DB_PATH || 'data/port3000.db';
mkdirSync(dirname(DB_PATH), { recursive: true });

export const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL');

db.exec(`
-- The canonical ledger. This one table is the entire "account system".
CREATE TABLE IF NOT EXISTS resources (
  resource_id            TEXT PRIMARY KEY,
  type                   TEXT NOT NULL,              -- site | kv | form
  slug                   TEXT UNIQUE,                -- sites only: public URL slug
  api_key_hash           TEXT NOT NULL,
  email                  TEXT,                       -- optional backup / stripe email
  stripe_subscription_id TEXT,
  public_read            INTEGER NOT NULL DEFAULT 0, -- kv/form: expose read without a key
  gate_mode              TEXT NOT NULL DEFAULT 'public', -- sites: public | password
  gate_password          TEXT,
  current_version        INTEGER NOT NULL DEFAULT 0, -- sites
  status                 TEXT NOT NULL DEFAULT 'active', -- active | taken_down
  takedown_reason        TEXT,
  created_at             INTEGER NOT NULL,
  expires_at             INTEGER NOT NULL,           -- free 7-day clock
  paid_until             INTEGER                     -- extends life past expires_at
);
CREATE INDEX IF NOT EXISTS idx_resources_key ON resources(api_key_hash);
CREATE INDEX IF NOT EXISTS idx_resources_email ON resources(email);

-- Immutable version snapshots for sites (one-call rollback).
CREATE TABLE IF NOT EXISTS site_versions (
  resource_id  TEXT NOT NULL,
  version      INTEGER NOT NULL,
  content      BLOB NOT NULL,
  content_type TEXT NOT NULL,
  bytes        INTEGER NOT NULL,
  created_at   INTEGER NOT NULL,
  PRIMARY KEY (resource_id, version)
);

-- Per-resource key/value store.
CREATE TABLE IF NOT EXISTS kv (
  resource_id  TEXT NOT NULL,
  key          TEXT NOT NULL,
  value        TEXT NOT NULL,
  content_type TEXT NOT NULL DEFAULT 'text/plain',
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (resource_id, key)
);

-- Inbound form submissions (public POST endpoint per form resource).
CREATE TABLE IF NOT EXISTS form_submissions (
  id          TEXT PRIMARY KEY,
  resource_id TEXT NOT NULL,
  payload     TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  ip          TEXT
);
CREATE INDEX IF NOT EXISTS idx_form_res ON form_submissions(resource_id, created_at);

-- Email backup / recovery (consent record + rotating magic-link token).
CREATE TABLE IF NOT EXISTS email_backups (
  resource_id TEXT PRIMARY KEY,
  email       TEXT NOT NULL,
  token       TEXT NOT NULL,
  confirmed   INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);
`);

export default db;
