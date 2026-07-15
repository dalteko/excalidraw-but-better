// port3000 entry point: `npm start` (or `node server.js`) brings up the whole
// system — API, hosted-site serving, and the expiry sweep — with zero cloud
// credentials. Configuration is env vars only; see .env.example.

import { existsSync, readFileSync } from 'node:fs';

import { loadConfig } from './src/config.js';
import { openDb } from './src/db.js';
import { createApp } from './src/app.js';
import { createStripeAdapter } from './src/adapters/stripe.js';
import { createEmailAdapter } from './src/adapters/email.js';
import { runSweep } from './src/sweep.js';

// Tiny .env loader (no dependency): real env vars always win.
if (existsSync('.env')) {
  for (const line of readFileSync('.env', 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const config = loadConfig();
const db = openDb(config.dataDir);
const stripe = createStripeAdapter(config);
const email = createEmailAdapter(config);
const { server } = createApp({ config, db, stripe, email });

setInterval(() => runSweep(db, config, email), config.sweepIntervalMs).unref();
runSweep(db, config, email);

server.listen(config.port, () => {
  console.log(`port3000 up on ${config.baseUrl}`);
  console.log(`  mode:    stripe=${stripe.mode} email=${email.mode}${config.siteDomain ? ` sites=*.${config.siteDomain}` : ' sites=path (/s/<slug>/)'}`);
  console.log(`  docs:    ${config.baseUrl}/llms.txt · ${config.baseUrl}/docs.md`);
  console.log(`  data:    ${config.dataDir}`);
  if (stripe.mode === 'dev') console.log(`  billing: simulate with POST ${config.baseUrl}/dev/stripe/simulate`);
  if (email.mode === 'dev') console.log(`  email:   dev outbox at ${config.baseUrl}/dev/outbox`);
});
