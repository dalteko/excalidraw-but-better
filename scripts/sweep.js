// One-shot expiry sweep for production schedulers (cron, fly machines,
// systemd timers): `npm run sweep`. Locally the server also sweeps on an
// interval, so this script is optional in dev.

import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import { createEmailAdapter } from '../src/adapters/email.js';
import { runSweep } from '../src/sweep.js';

const config = loadConfig();
const db = openDb(config.dataDir);
const email = createEmailAdapter(config);
const result = runSweep(db, config, email);
console.log(`sweep done: ${result.expired} expired, ${result.warned} warned`);
