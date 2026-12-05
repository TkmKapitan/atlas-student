/**
 * `pnpm start` — bring ATLAS up the way a machine that gets switched off needs it up.
 *
 *   1. **Serve.** Exactly the application `packages/server` has always started.
 *   2. **Sync, at once and then all the time.** With the student's other computers — through a
 *      shared folder, a private repository, or directly on the same network (sync-control.ts).
 *      The first exchange goes out as soon as the core is up, not before: a window waiting for a
 *      large first download would give up on the core and say it will not start.
 *   3. **Push on the way down.** A computer that gets shut down and unplugged and carried off
 *      does not get to finish a graceful backup, so nothing depends on one: the folder and the
 *      network are looked at every minute, the repository every few.
 *
 * With no sync set up this is just the server with a banner. The Data screen (or
 * `pnpm sync:setup`) is what turns the rest on.
 */

import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { isErr } from '@atlas/contracts';
import { loadEnvFile } from '@atlas/services';
import { createServer, bannerLines, unlockFromTerminal } from '@atlas/server';
import { syncControl } from './sync-control.ts';

/**
 * Before anything reads a setting.
 *
 * `.env.example` has always said "copy to .env", and until now nothing read the copy — so a
 * key pasted into that file did nothing, silently. Loaded here rather than inside the server so
 * that tests, which set their own environment, never pick up a developer’s file.
 */
// Installed (ATLAS_PACKAGED), there is no repository and so no .env: four folders up from the
// installed core is somebody else's folder, and a file planted there must not become settings.
const envFile =
  process.env.ATLAS_PACKAGED === '1'
    ? { path: null, applied: [], skipped: [] }
    : loadEnvFile(resolve(fileURLToPath(import.meta.url), '..', '..', '..', '..'));

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

// One data directory for both halves. Without this, `--data-dir` would move the sync and leave
// the server serving somewhere else — two databases, one of them quietly ignored. The sync
// reads the folder from the opened store, so it is the same one.
const chosenDir = flag('--data-dir');
if (chosenDir) process.env.ATLAS_DATA_DIR = chosenDir;

const host = flag('--bind') ?? process.env.ATLAS_BIND ?? '127.0.0.1';
const port = Number(flag('--port') ?? process.env.ATLAS_PORT ?? 4317);

console.log('');

// --- the application, and syncing with the student's other computers -----------

// Reachable from the others only when the core listens past this computer.
const exposed = host !== '127.0.0.1' && host !== 'localhost' && host !== '::1';
const sync = syncControl({ port, exposed, log: (line) => console.log(line) });

let running = await createServer({ port, host, sync });
// A data folder locked to another computer or Windows user: its recovery password opens it here.
if (isErr(running) && (await unlockFromTerminal(running.error))) running = await createServer({ port, host, sync });

if (isErr(running)) {
  console.error(`\n  ATLAS could not start\n\n  ${running.error.message}\n`);
  if (running.error.kind === 'corrupt_data') {
    console.error('  Run "pnpm data info" to see available backups.\n');
  }
  process.exit(1);
}

const { app, url, close } = running.value;
for (const line of bannerLines({ url, app, envFile })) console.log(line);

const syncing = running.value.sync?.view();
if (syncing?.on) {
  const ways = [syncing.folder ? 'a shared folder' : null, syncing.git ? 'a private repository' : null, syncing.nearby ? 'this network' : null].filter(Boolean);
  console.log(`    Sync        with your other computers through ${ways.join(', ')}`);
  if (syncing.needsPassphrase) console.log('                the passphrase is not available here: enter it again on the Data screen');
  console.log('');
}

let shuttingDown = false;
const shutdown = async (signal: string): Promise<void> => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n  ${signal} — closing cleanly, your data is being checkpointed...`);

  // Closing pushes the last changes first (see sync-control.ts).
  await close();
  console.log('  Done.\n');
  process.exit(0);
};

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
