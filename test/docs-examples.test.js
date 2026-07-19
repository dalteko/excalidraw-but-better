// Docs are the product, so the docs must not lie: every ```bash block in the
// served docs page is executed verbatim against a live local server. The
// blocks reference $BASE / $KV_ID / $KV_KEY / $SITE_ID / $SITE_KEY /
// $FORM_ID / $FORM_KEY, which this test provisions for real.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { startServer, api, provision } from './helpers.js';

// The server runs in this same process, so the examples must run without
// blocking the event loop (a sync spawn would deadlock against our own API).
const run = promisify(execFile);

test('every curl example in docs.md runs successfully against a live server', async () => {
  // The docs' proxy example targets this server's own KV API — a loopback
  // address locally — so the SSRF guard is relaxed exactly as `npm start`'s
  // dev mode documents.
  const s = await startServer({ PROXY_ALLOW_PRIVATE_TARGETS: '1' });
  try {
    const docs = (await api(s.base, 'GET', '/docs.md')).text;
    const blocks = [...docs.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1]);
    assert.ok(blocks.length >= 11, `expected a real set of examples, found ${blocks.length}`);

    const kv = await provision(s.base, 'kv');
    const site = await provision(s.base, 'site');
    const form = await provision(s.base, 'form');
    const proxy = await provision(s.base, 'proxy');
    const env = {
      ...process.env,
      BASE: s.base,
      KV_ID: kv.resource_id, KV_KEY: kv.api_key,
      SITE_ID: site.resource_id, SITE_KEY: site.api_key, SITE_URL: site.url,
      FORM_ID: form.resource_id, FORM_KEY: form.api_key,
      PROXY_ID: proxy.resource_id, PROXY_KEY: proxy.api_key,
    };

    for (const [i, block] of blocks.entries()) {
      let stdout;
      try {
        ({ stdout } = await run('bash', ['-euo', 'pipefail', '-c', block], { env, encoding: 'utf8' }));
      } catch (err) {
        assert.fail(`docs example #${i + 1} failed (exit ${err.code}):\n${block}\n--- stderr ---\n${err.stderr}`);
      }
      assert.ok(!stdout.includes('"error"'),
        `docs example #${i + 1} returned an API error:\n${block}\n--- output ---\n${stdout}`);
    }

    // llms.txt quickstart too: the one command an agent is most likely to run.
    const llms = (await api(s.base, 'GET', '/llms.txt')).text;
    const quickstart = /curl -X POST \S+\/v1\/provision[^\n]*/.exec(llms)[0];
    const { stdout: out } = await run('bash', ['-c', quickstart], { encoding: 'utf8' });
    assert.ok(JSON.parse(out).api_key.startsWith('pk_'));
  } finally {
    await s.stop();
  }
});
