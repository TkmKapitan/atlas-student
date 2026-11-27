/**
 * `pnpm sync:setup` — configure the backup once, so nothing has to be typed again.
 *
 * The passphrase is generated here rather than chosen, for the same reason a good lock is not
 * opened by a word you can remember: this one is never typed in daily use. It is sealed under the
 * Windows account so that starting ATLAS can use it unattended, and written once into a recovery
 * note — because a passphrase that exists only on the machine being backed up protects nothing.
 * If the disk dies, that note is the difference between a restorable backup and a folder of
 * ciphertext nobody can open.
 */

import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve, relative, isAbsolute } from 'node:path';
import { isErr } from '@atlas/contracts';
import { defaultDataDir, Store } from '@atlas/store';
import {
  DEFAULT_EVERY_MINUTES,
  canStoreKey,
  configPath,
  readPassphrase,
  storePassphrase,
  writeConfig,
  type SyncConfig,
} from './config.ts';
import { remoteFor, syncOnce } from './sync-loop.ts';

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

/**
 * Declared rather than assigned to a `const`, which is not a style choice: TypeScript only lets a
 * never-returning call narrow the code after it when the function is declared this way.
 */
function fail(message: string): never {
  console.error(`\n  ERROR  ${message}\n`);
  process.exit(1);
}

const dataDir = flag('--data-dir') ?? defaultDataDir();
const url = flag('--url');
const dir = flag('--folder');
const every = Number(flag('--every') ?? DEFAULT_EVERY_MINUTES);

if (!url && !dir) {
  fail(
    'say where the backup goes: --url <private git repo> or --folder <path>\n' +
      '         (a private GitHub repository is the intended case; it only ever holds ciphertext)',
  );
}

const config: SyncConfig = url
  ? { remote: 'git', url, branch: flag('--branch') ?? 'main', everyMinutes: every }
  : { remote: 'folder', dir: dir ?? '', everyMinutes: every };

/**
 * A passphrase nobody has to remember.
 *
 * Thirty-two random bytes. It is copied once into a password manager and then never typed again,
 * so making it memorable would trade the only property that matters for a convenience nobody
 * needs.
 */
const passphrase = flag('--passphrase') ?? randomBytes(32).toString('base64url');

console.log('');

if (!canStoreKey()) {
  fail(
    'this machine has no way to seal the passphrase (DPAPI is Windows only).\n' +
      '         Set ATLAS_SYNC_PASSPHRASE in the environment instead and run this again.',
  );
}

if (!storePassphrase(dataDir, passphrase)) {
  fail('the passphrase could not be sealed — is PowerShell available?');
}

writeConfig(dataDir, config);

const note = [
  'ATLAS — sync recovery key',
  '',
  'This is the only thing that can decrypt the backups. Everything ATLAS pushes to the remote is',
  'AES-256-GCM ciphertext; without this key it is a folder of noise, including to whoever hosts it.',
  '',
  `Key       ${passphrase}`,
  `Remote    ${config.remote === 'git' ? config.url : config.dir}`,
  `Written   ${new Date().toISOString()}`,
  '',
  'Put it in a password manager, or on paper somewhere that is not this computer, and then delete',
  'this file. A key that only exists on the machine being backed up is not a backup key.',
  '',
  'To restore onto a new machine:',
  '',
  '  1. Install ATLAS and set ATLAS_SYNC_PASSPHRASE to the key above.',
  `  2. pnpm sync:setup ${config.remote === 'git' ? `--url ${config.url}` : `--folder ${config.dir}`} --passphrase <the key>`,
  '  3. pnpm start — the first pull brings everything back.',
  '',
].join('\n');

/*
 * Never into the data folder. The batches are cloned there too, so a key beside them would make a
 * copy of the folder a copy of the whole history. Written only where the student says, outside
 * the data folder — or not written at all, and shown once.
 */
const notePath = flag('--note');
if (notePath) {
  const target = resolve(notePath);
  const inside = relative(resolve(dataDir), target);
  if (!inside.startsWith('..') && !isAbsolute(inside)) {
    fail('the recovery note must go outside the data folder (a USB stick, a password manager export)');
  }
  writeFileSync(target, note, { encoding: 'utf8', flag: 'wx' });
}

console.log('  Backup configured');
console.log('');
console.log(`    Remote      ${config.remote === 'git' ? config.url : config.dir}`);
console.log(`    Every       ${config.everyMinutes} min while ATLAS is running, and on exit`);
console.log(`    Settings    ${configPath(dataDir)}`);
console.log(`    Key         sealed under this Windows account`);
console.log(notePath ? `    Recovery    ${resolve(notePath)}` : `    Recovery    ${passphrase}`);
console.log('');
console.log(notePath ? '    Keep the recovery note somewhere that is not this computer.' : '    Write the key above into a password manager now. It is not stored anywhere readable.');
console.log('    Without it, a backup cannot be restored — that is the point of it.');
console.log('');

// --- prove it works ----------------------------------------------------------

if (readPassphrase(dataDir) !== passphrase) {
  fail('the passphrase was sealed but could not be read back — sync would fail silently');
}

const opened = Store.open({ dataDir, wal: false });
if (isErr(opened)) fail(opened.error.message);
const store = opened.value;

process.stdout.write('  Testing the remote...');
const report = await syncOnce(store, remoteFor(config, dataDir), passphrase);
store.close();

console.log(`\r  First sync  ${report.line}${' '.repeat(24)}`);
console.log('');

if (!report.ok) {
  console.log('  Nothing is broken here — ATLAS will keep working and keep trying. But until that');
  console.log('  message goes away, there is no copy of your work anywhere but this disk.');
  console.log('');
  process.exit(2);
}

console.log('  The remote only ever holds ciphertext. It cannot read any of this.');
console.log('');
