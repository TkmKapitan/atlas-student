/**
 * `pnpm sync` — replicate this device's work through an encrypted remote.
 *
 * Configuration lives in environment variables rather than a config file, because the
 * passphrase must never be written to disk next to the data it protects.
 *
 *   ATLAS_SYNC_REMOTE      git | folder
 *   ATLAS_SYNC_URL         git remote URL (git only)
 *   ATLAS_SYNC_DIR         folder path (folder only)
 *   ATLAS_SYNC_PASSPHRASE  shared across your devices; never leaves them
 */

import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { isErr } from '@atlas/contracts';
import { Store, defaultDataDir } from '@atlas/store';
import { sync, deviceId } from './engine.ts';
import { FolderRemote, GitRemote, type Remote } from './remote.ts';

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

function fail(message: string): never {
  console.error(`\n  ERROR  ${message}\n`);
  process.exit(1);
}

const dataDir = flag('--data-dir') ?? defaultDataDir();
const kind = (flag('--remote') ?? process.env.ATLAS_SYNC_REMOTE ?? '').toLowerCase();

let passphrase = flag('--passphrase') ?? process.env.ATLAS_SYNC_PASSPHRASE;
if (!passphrase) {
  // Prompted rather than defaulted: a sync passphrase with a default is not a passphrase.
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  passphrase = (await rl.question('  Sync passphrase: ')).trim();
  rl.close();
}
if (!passphrase || passphrase.length < 10) {
  fail('a sync passphrase of at least 10 characters is required — it is what keeps the remote blind');
}

let remote: Remote;
if (kind === 'git') {
  const url = flag('--url') ?? process.env.ATLAS_SYNC_URL;
  if (!url) fail('git sync needs --url or ATLAS_SYNC_URL (e.g. https://github.com/you/atlas-sync.git)');
  remote = new GitRemote({ url, workDir: join(dataDir, 'sync', 'git'), name: 'git' });
} else if (kind === 'folder') {
  const dir = flag('--dir') ?? process.env.ATLAS_SYNC_DIR;
  if (!dir) fail('folder sync needs --dir or ATLAS_SYNC_DIR');
  remote = new FolderRemote(dir, 'folder');
} else {
  fail('set --remote git or --remote folder (or ATLAS_SYNC_REMOTE)');
}

const opened = Store.open({ dataDir, wal: false });
if (isErr(opened)) fail(opened.error.message);
const store = opened.value;

console.log('');
console.log(`  Device   ${deviceId(store)}`);
console.log(`  Remote   ${remote.name}`);
console.log('  Syncing...');

const result = await sync(store, remote, { passphrase });
store.close();

if (isErr(result)) fail(result.error.message);

const r = result.value;
console.log('');
console.log(`  Sent      ${r.pushed.batches} batch(es), ${r.pushed.events} events`);
console.log(`  Received  ${r.pulled.batches} batch(es), ${r.pulled.rows} rows, ${r.pulled.events} events`);
if (r.conflicts > 0) {
  console.log(`  Conflicts ${r.conflicts} — both versions kept; review them in the app`);
}
for (const w of r.warnings) console.log(`  WARNING   ${w}`);
console.log('');
console.log('  The remote only ever held encrypted batches. It cannot read any of this.');
console.log('');
