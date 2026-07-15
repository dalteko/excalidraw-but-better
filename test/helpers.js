// Shared test harness: boots a real port3000 instance (real HTTP server, real
// SQLite in a temp dir, dev adapters) per test file. No mocks — the tests
// exercise the same stack `npm start` runs.

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer as createNetServer } from 'node:net';
import { request as httpRequest } from 'node:http';

import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { createStripeAdapter } from '../src/adapters/stripe.js';
import { createEmailAdapter } from '../src/adapters/email.js';

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = createNetServer();
    srv.listen(0, () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

export async function startServer(envOverrides = {}) {
  const port = await getFreePort();
  const dataDir = mkdtempSync(join(tmpdir(), 'port3000-test-'));
  const config = loadConfig({
    PORT: String(port),
    DATA_DIR: dataDir,
    // Generous default so ordinary tests never trip the provision limiter;
    // rate-limit tests override this explicitly.
    PROVISION_RATE_LIMIT_PER_HOUR: '1000',
    ...envOverrides,
  });
  const db = openDb(dataDir);
  const stripe = createStripeAdapter(config);
  const email = createEmailAdapter(config);
  const { server } = createApp({ config, db, stripe, email });
  await new Promise((resolve) => server.listen(port, resolve));
  return {
    base: config.baseUrl,
    config,
    db,
    email,
    stripe,
    stop: () => new Promise((resolve) => {
      // fetch() keep-alive sockets would otherwise hold close() open forever.
      server.closeAllConnections();
      server.close(resolve);
    }),
  };
}

export async function api(base, method, path, { key, json, body, headers = {} } = {}) {
  const h = { ...headers };
  if (key) h.Authorization = `Bearer ${key}`;
  let payload = body;
  if (json !== undefined) {
    h['Content-Type'] = 'application/json';
    payload = JSON.stringify(json);
  }
  const res = await fetch(`${base}${path}`, { method, headers: h, body: payload, redirect: 'manual' });
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, headers: res.headers, text, json: parsed };
}

export async function provision(base, type, extra = {}) {
  const r = await api(base, 'POST', '/v1/provision', { json: { type, ...extra } });
  if (r.status !== 201) throw new Error(`provision failed: ${r.status} ${r.text}`);
  return r.json;
}

export async function outbox(base, to = null) {
  const r = await api(base, 'GET', `/dev/outbox${to ? `?to=${encodeURIComponent(to)}` : ''}`);
  return r.json.messages;
}

// Pull the first URL out of an email body — "clicking the link".
export function firstLink(message) {
  const m = /https?:\/\/\S+/.exec(message.text);
  if (!m) throw new Error(`no link in email: ${message.text}`);
  return m[0];
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// fetch() (undici) refuses to override the Host header, so Host-routing tests
// go through node:http directly.
export function rawGet(base, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(base);
    const req = httpRequest(
      { host: url.hostname, port: url.port, path, method: 'GET', headers },
      (res) => {
        let text = '';
        res.on('data', (c) => { text += c; });
        res.on('end', () => resolve({ status: res.statusCode, text, headers: res.headers }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}
