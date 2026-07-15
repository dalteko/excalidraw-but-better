// Email adapter with two modes behind one interface:
//
//   dev  (default, no env vars): messages are written to a local outbox on
//        disk (DATA_DIR/outbox/*.json) and readable at GET /dev/outbox, so
//        confirmation/recovery/expiry emails can be read and their links
//        "clicked" in tests.
//   live (RESEND_API_KEY set): real transactional email via Resend.

import { mkdirSync, writeFileSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export function createEmailAdapter(config) {
  return config.resendApiKey ? liveAdapter(config) : devAdapter(config);
}

function devAdapter(config) {
  const outboxDir = join(config.dataDir, 'outbox');
  mkdirSync(outboxDir, { recursive: true });
  let counter = 0;

  return {
    mode: 'dev',
    async send({ to, subject, text }) {
      counter += 1;
      const message = { to, subject, text, sent_at: new Date().toISOString() };
      const name = `${Date.now()}-${String(counter).padStart(4, '0')}.json`;
      writeFileSync(join(outboxDir, name), JSON.stringify(message, null, 2));
      return { delivered: 'outbox', file: name };
    },
    // Used by GET /dev/outbox so tests and humans can read dev mail over HTTP.
    listOutbox() {
      return readdirSync(outboxDir)
        .filter((f) => f.endsWith('.json'))
        .sort()
        .map((f) => JSON.parse(readFileSync(join(outboxDir, f), 'utf8')));
    },
  };
}

function liveAdapter(config) {
  return {
    mode: 'live',
    async send({ to, subject, text }) {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.resendApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ from: config.emailFrom, to: [to], subject, text }),
      });
      if (!res.ok) throw new Error(`Resend send failed: ${res.status} ${await res.text()}`);
      return { delivered: 'resend', id: (await res.json()).id };
    },
    listOutbox() {
      return [];
    },
  };
}
