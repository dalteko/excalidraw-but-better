// Word-ban check (GOAL.md §"Non-negotiable design principles" #4): the banned
// word must not appear in code, docs, or any served response string — always
// "no signup" / "frictionless" instead. GOAL.md itself is excluded (it quotes
// the word when defining the ban), and this file assembles the pattern from
// fragments so it doesn't trip its own scan.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { startServer, api, provision } from './helpers.js';

const ROOT = new URL('..', import.meta.url).pathname;
const BANNED = new RegExp(['ano', 'nym'].join(''), 'i');
const EXCLUDE_DIRS = new Set(['.git', 'node_modules', 'data']);
const EXCLUDE_FILES = new Set(['GOAL.md']);

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const rel = relative(ROOT, full);
    if (EXCLUDE_DIRS.has(name)) continue;
    if (statSync(full).isDirectory()) yield* walk(full);
    else if (!EXCLUDE_FILES.has(rel)) yield full;
  }
}

test('the banned word appears nowhere in the codebase or docs', () => {
  const offenders = [];
  for (const file of walk(ROOT)) {
    let content;
    try { content = readFileSync(file, 'utf8'); } catch { continue; }
    if (BANNED.test(content)) offenders.push(relative(ROOT, file));
  }
  assert.deepEqual(offenders, [], `banned word found in: ${offenders.join(', ')}`);
});

test('the banned word appears in no served surface or response string', async () => {
  const s = await startServer({ ADMIN_TOKEN: 'x' });
  try {
    const bodies = [];
    for (const path of ['/', '/llms.txt', '/docs.md', '/abuse', '/healthz']) {
      bodies.push((await api(s.base, 'GET', path)).text);
    }
    const kv = await provision(s.base, 'kv');
    bodies.push(JSON.stringify(kv));
    bodies.push((await api(s.base, 'GET', `/v1/kv/${kv.resource_id}`)).text); // 401
    bodies.push((await api(s.base, 'GET', '/v1/kv/kv_nope', { key: kv.api_key })).text); // 404
    bodies.push((await api(s.base, 'GET', '/nowhere')).text); // 404 route
    bodies.push((await api(s.base, 'GET', `/dev/pay/${kv.resource_id}`, { headers: { Accept: 'text/html' } })).text);
    for (const body of bodies) {
      assert.ok(!BANNED.test(body), `banned word in response: ${body.slice(0, 200)}`);
    }
  } finally {
    await s.stop();
  }
});
