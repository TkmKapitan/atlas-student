/**
 * `atlas-data` — the data-safety command line.
 *
 * Everything the student needs when something has gone wrong, without a UI in front of it:
 * where the data is, what backups exist, take one now, restore one, export a portable copy,
 * import it somewhere else.
 *
 * Deliberately separate from the application: if the app will not start, this must still run.
 */

import { join, resolve, sep } from 'node:path';
import { existsSync, statSync } from 'node:fs';
import { isErr, instant } from '@atlas/contracts';
import { Store } from '../store.ts';
import {
  defaultDataDir,
  registryPath,
  dbPathFor,
  backupDirFor,
  defaultExportDir,
  inspectDataDir,
  lookupRegistry,
} from '../paths.ts';
import {
  createBackup,
  restoreBackup,
  listBackupInfo,
  pruneBackups,
  DEFAULT_RETENTION,
} from '../backup.ts';
import { exportBundle, importBundle } from '../export.ts';
import { keyState, hasRecoveryPassword, unlockWithPassword } from '../keyring.ts';

/** Everything on standard input, for a secret that must not appear in the process list. */
async function readStdin(limit = 4096): Promise<string> {
  let text = '';
  for await (const chunk of process.stdin) {
    text += String(chunk);
    if (text.length > limit) break;
  }
  return text.slice(0, limit);
}

const args = process.argv.slice(2);
const command = args[0] ?? 'info';
const dataDir = flag('--data-dir') ?? defaultDataDir();

/** Flags that consume the following argument. Anything else starting with `--` is a switch. */
const VALUE_FLAGS = new Set(['--data-dir', '--passphrase']);

function flag(name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

/**
 * Positional arguments, skipping flags *and the values they consume*.
 *
 * Getting this wrong is not cosmetic: treating `--passphrase secret` as a positional made the
 * passphrase the export filename, writing the secret into the filesystem in plain sight.
 */
function positional(index: number): string | undefined {
  const out: string[] = [];
  for (let i = 1; i < args.length; i++) {
    const arg = args[i]!;
    if (arg.startsWith('--')) {
      if (VALUE_FLAGS.has(arg)) i++; // skip its value too
      continue;
    }
    out.push(arg);
  }
  return out[index];
}

const mb = (bytes: number): string => `${(bytes / 1_048_576).toFixed(2)} MB`;

function fail(message: string): never {
  console.error(`\n  ERROR  ${message}\n`);
  process.exit(1);
}

/**
 * Resolve `name` within `dir`, or null if it escapes.
 *
 * String prefix comparison alone is not enough — `C:\Data\backups-evil` starts with
 * `C:\Data\backups` — so the separator is required as part of the match.
 */
function resolveInside(dir: string, name: string): string | null {
  const base = resolve(dir);
  const target = resolve(base, name);
  return target === base || target.startsWith(base + sep) ? target : null;
}

/** Opens without the guard so recovery commands still work on a damaged install. */
function openForMaintenance(): Store {
  const opened = Store.open({ dataDir, wal: false, skipGuard: true });
  if (isErr(opened)) fail(opened.error.message);
  return opened.value;
}

switch (command) {
  case 'info': {
    const verdict = inspectDataDir(dataDir);
    const known = lookupRegistry(dataDir);
    const dbPath = dbPathFor(dataDir);

    // For the installed window, which offers a restore when the core will not start.
    if (args.includes('--json')) {
      console.log(
        JSON.stringify({
          dataDir,
          status: verdict.kind,
          lastSeen: known ? { at: known.lastSeenAt, eventHead: known.eventHead } : null,
          backups: listBackupInfo(dataDir)
            .slice(0, 10)
            .map((b) => ({ file: b.file, path: b.path, kind: b.kind, createdAt: b.createdAt, byteSize: b.byteSize, eventHead: b.eventHead })),
        }),
      );
      break;
    }

    console.log('');
    console.log(`  Data directory   ${dataDir}`);
    console.log(`  Database         ${dbPath}`);
    console.log(
      `                   ${existsSync(dbPath) ? mb(statSync(dbPath).size) : 'MISSING'}`,
    );
    console.log(`  Guard registry   ${registryPath()}`);
    console.log(`  Status           ${verdict.kind}`);
    if (known) {
      console.log(`  Last seen        ${known.lastSeenAt} with ${known.eventHead} events`);
    }

    const backups = listBackupInfo(dataDir);
    console.log(`  Backups          ${backups.length} in ${backupDirFor(dataDir)}`);
    for (const b of backups.slice(0, 5)) {
      console.log(`                   ${b.file}  ${mb(b.byteSize)}  (${b.eventHead} events)`);
    }
    if (verdict.kind === 'data_missing') {
      console.log('');
      console.log('  Data appears to be MISSING. To recover:');
      console.log(`    pnpm data restore ${backups[0]?.file ?? '<backup-file>'}`);
    }
    console.log('');
    break;
  }

  case 'backup': {
    const store = openForMaintenance();
    const result = createBackup(store, 'manual');
    store.close();
    if (isErr(result)) fail(result.error.message);
    console.log(`\n  Backup created\n    ${result.value.path}`);
    console.log(`    ${mb(result.value.byteSize)}, ${result.value.eventHead} events\n`);
    break;
  }

  case 'restore': {
    const name = positional(0);
    if (!name) {
      fail('usage: pnpm data restore <backup-file>   (see: pnpm data info)');
    }
    // A bare name is resolved *inside* the backup directory and must stay there. Without the
    // containment check, `pnpm data restore ../../../something.db` would read outside it.
    const path = existsSync(name) ? resolve(name) : resolveInside(backupDirFor(dataDir), name);
    if (path === null) fail(`"${name}" is not a file inside the backup directory`);
    const result = restoreBackup(dataDir, path);
    if (isErr(result)) fail(result.error.message);
    console.log(`\n  Restored from ${result.value.restoredFrom}`);
    console.log(`    ${result.value.eventHead} events recovered`);
    if (result.value.previousBackedUpTo) {
      console.log(`    previous database saved to ${result.value.previousBackedUpTo}`);
    }
    console.log('');
    break;
  }

  case 'export': {
    // Default target is OUTSIDE the data directory — an export written inside the folder it
    // protects is destroyed by the very event it exists for.
    const out =
      positional(0) ??
      join(defaultExportDir(), `atlas-${instant(Date.now()).slice(0, 10)}.atlasbundle`);
    const passphrase = flag('--passphrase') ?? process.env.ATLAS_EXPORT_PASSPHRASE;
    if (!passphrase && !args.includes('--plaintext')) {
      // An export is the copy that goes to OneDrive, a USB stick or a git remote. Defaulting
      // to plaintext would quietly hand a third party the student's entire history.
      fail(
        'an export leaves this machine, so it must be encrypted.\n' +
          '         Pass --passphrase <phrase>, or --plaintext to deliberately export unencrypted.',
      );
    }
    const store = openForMaintenance();
    const result = exportBundle(store, out, passphrase ? { passphrase } : {});
    store.close();
    if (isErr(result)) fail(result.error.message);
    console.log(`\n  Exported\n    ${result.value.path}`);
    console.log(`    ${mb(result.value.byteSize)}, ${result.value.manifest.eventHead} events, ${result.value.manifest.blobCount} files`);
    console.log(result.value.encrypted ? '    Encrypted (AES-256-GCM). Without the passphrase this file is useless — to you as well.' : '    NOT ENCRYPTED. Anyone who gets this file gets your full academic history.');
    if (result.value.path.startsWith(dataDir)) {
      console.log('\n    WARNING: this bundle is inside the data directory. If that folder is');
      console.log('    deleted, this copy goes with it. Move it elsewhere.');
    }
    console.log('');
    break;
  }

  case 'import': {
    const bundle = positional(0);
    if (!bundle) fail('usage: pnpm data import <bundle> --data-dir <empty-dir>');
    const passphrase = flag('--passphrase') ?? process.env.ATLAS_EXPORT_PASSPHRASE;
    const store = openForMaintenance();
    const result = importBundle(store, bundle, {
      ...(passphrase ? { passphrase } : {}),
      ...(process.argv.includes('--allow-plaintext') ? { allowPlaintext: true } : {}),
    });
    store.close();
    if (isErr(result)) fail(result.error.message);
    console.log(`\n  Imported ${result.value.rowsImported} rows, ${result.value.blobsImported} files`);
    console.log(`    ${result.value.eventHead} events restored into ${dataDir}\n`);
    break;
  }

  case 'prune': {
    const { kept, removed } = pruneBackups(dataDir, DEFAULT_RETENTION);
    console.log(`\n  Kept ${kept.length}, removed ${removed.length}\n`);
    break;
  }

  case 'lock-state': {
    // For the window: whether the folder opens on this computer, and whether a password can open it.
    console.log(JSON.stringify({ state: keyState(dataDir), recovery: hasRecoveryPassword(dataDir) }));
    break;
  }

  case 'unlock': {
    // The recovery password arrives on standard input (one line), never as an argument.
    const raw = await readStdin();
    const password = raw.replace(/\r?\n$/, '');
    const unlocked = unlockWithPassword(dataDir, password);
    console.log(JSON.stringify(isErr(unlocked) ? { ok: false, kind: unlocked.error.kind } : { ok: true }));
    process.exitCode = isErr(unlocked) ? 2 : 0;
    break;
  }

  default:
    console.log(`
  atlas-data — ATLAS data safety commands

    pnpm data info                 where the data is, and what backups exist
    pnpm data backup               take a snapshot now
    pnpm data restore <file>       restore a snapshot (the current one is saved first)
    pnpm data export [out]         write an encrypted portable .atlasbundle
    pnpm data import <bundle>      load a bundle into an empty data directory
    pnpm data prune                apply the backup retention policy

  Options
    --data-dir <path>              operate on a different data directory
    --passphrase <phrase>          encrypt/decrypt an export bundle
    --plaintext                    export unencrypted (not recommended)
`);
    break;
}
