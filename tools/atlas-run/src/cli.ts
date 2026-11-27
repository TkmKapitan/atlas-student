/**
 * `pnpm start` — bring ATLAS up the way a machine that gets switched off needs it up.
 *
 * Three things happen in order, and the order is the whole point:
 *
 *   1. **Pull.** Before a single page is served, whatever the remote has that this machine does
 *      not is fetched and merged. On a machine that was off yesterday that is usually nothing; on
 *      a new disk it is everything.
 *   2. **Serve.** Exactly the application `packages/server` has always started.
 *   3. **Push, and keep pushing.** On a timer, and again on the way down. A computer that gets
 *      shut down and unplugged and carried off does not get to finish a graceful backup, so the
 *      backup cannot depend on one.
 *
 * With no sync configured this is just the server with a banner. `pnpm sync:setup` is what turns
 * the rest on.
 */

import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { isErr } from '@atlas/contracts';
import { defaultDataDir } from '@atlas/store';
import { loadEnvFile } from '@atlas/services';
import { createServer, bannerLines, unlockFromTerminal } from '@atlas/server';
import { readConfig, readPassphrase } from './config.ts';
import { everyInterval, pullBeforeServing, remoteFor } from './sync-loop.ts';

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
// the server serving somewhere else — two databases, one of them quietly ignored.
const chosenDir = flag('--data-dir');
if (chosenDir) process.env.ATLAS_DATA_DIR = chosenDir;

const dataDir = chosenDir ?? defaultDataDir();
const host = flag('--bind') ?? process.env.ATLAS_BIND ?? '127.0.0.1';
const port = Number(flag('--port') ?? process.env.ATLAS_PORT ?? 4317);

const config = readConfig(dataDir);
const passphrase = config ? readPassphrase(dataDir) : null;

console.log('');

// --- 1. what the remote has that this machine does not -----------------------

if (config && passphrase) {
  process.stdout.write('  Checking the backup...');
  const pulled = await pullBeforeServing(dataDir, config, passphrase);
  console.log(`\r  Backup    ${pulled.line}${' '.repeat(20)}`);
} else if (config) {
  console.log('  Backup    configured, but the passphrase is not available on this machine');
  console.log('            run "pnpm sync:setup" again, or set ATLAS_SYNC_PASSPHRASE');
}

// --- 2. the application ------------------------------------------------------

let running = await createServer({ port, host });
// A data folder locked to another computer or Windows user: its recovery password opens it here.
if (isErr(running) && (await unlockFromTerminal(running.error))) running = await createServer({ port, host });

if (isErr(running)) {
  console.error(`\n  ATLAS could not start\n\n  ${running.error.message}\n`);
  if (running.error.kind === 'corrupt_data') {
    console.error('  Run "pnpm data info" to see available backups.\n');
  }
  process.exit(1);
}

const { app, url, close } = running.value;
for (const line of bannerLines({ url, app, envFile })) console.log(line);

// --- 3. keep the copy current ------------------------------------------------

const loop =
  config && passphrase
    ? everyInterval({
        store: app.store,
        remote: remoteFor(config, dataDir),
        passphrase,
        minutes: config.everyMinutes,
        log: (line) => console.log(line),
      })
    : null;

if (loop) {
  console.log(`    Backup      every ${config?.everyMinutes} min to ${config?.remote}, and on exit`);
  console.log('');
  // The first push goes out now rather than at the end of the first interval: the most likely
  // moment for this machine to be switched off again is soon after it was switched on.
  void loop.now();
}

let shuttingDown = false;
const shutdown = async (signal: string): Promise<void> => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n  ${signal} — closing cleanly, your data is being checkpointed...`);

  if (loop) {
    loop.stop();
    const last = await loop.now();
    console.log(`  Backup    ${last.line}`);
  }

  await close();
  console.log('  Done.\n');
  process.exit(0);
};

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
