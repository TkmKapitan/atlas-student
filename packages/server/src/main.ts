/**
 * Entry point: `pnpm start`.
 *
 * Prints where the data lives and what happened at startup, because the two things a student
 * needs to know immediately are "is my data safe" and "where do I click".
 */

import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { isErr } from '@atlas/contracts';
import { loadEnvFile } from '@atlas/services';
import { createServer } from './index.ts';
import { bannerLines } from './banner.ts';
import { unlockFromTerminal } from './unlock.ts';

// Settings before anything reads one. Not inside `createServer`, so a test that starts a
// server never inherits whatever happens to be in a gitignored file.
// Installed (ATLAS_PACKAGED), there is no repository and so no .env: four folders up from the
// installed core is somebody else's folder, and a file planted there must not become settings.
const envFile =
  process.env.ATLAS_PACKAGED === '1'
    ? { path: null, applied: [], skipped: [] }
    : loadEnvFile(resolve(fileURLToPath(import.meta.url), '..', '..', '..', '..'));

let running = await createServer({ logger: false });
// A data folder locked to another computer or Windows user: its recovery password opens it here.
if (isErr(running) && (await unlockFromTerminal(running.error))) running = await createServer({ logger: false });

if (isErr(running)) {
  console.error(`\n  ATLAS could not start\n\n  ${running.error.message}\n`);
  if (running.error.kind === 'corrupt_data') {
    console.error('  Run "pnpm data info" to see available backups.\n');
  }
  process.exit(1);
}

const { app, url, close } = running.value;

for (const line of bannerLines({ url, app, envFile })) console.log(line);

let shuttingDown = false;
const shutdown = async (signal: string): Promise<void> => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n  ${signal} — closing cleanly, your data is being checkpointed...`);
  await close();
  console.log('  Done.\n');
  process.exit(0);
};

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
