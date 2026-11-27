/**
 * Where the unattended sync keeps its settings, and its key.
 *
 * `pnpm sync` was always going to be typed by hand, so it asked for the passphrase every time and
 * kept nothing. That is the right design for a command somebody runs; it is useless for a machine
 * that has just been switched on and needs to fetch what happened while it was off. Something has
 * to hold the passphrase.
 *
 * **What holding it does and does not cost.** The passphrase exists so that GitHub cannot read
 * the backups. Keeping a copy on this machine does not weaken that at all: it is not on GitHub.
 * It only matters to somebody who already has this disk — and that person already has the live
 * database, which is not encrypted. So the honest position is that this file protects the remote,
 * not the machine, and the machine was never the thing it was protecting.
 *
 * Even so it is not left in the open. On Windows it is sealed with DPAPI under the student's own
 * account, so the bytes are meaningless to another account on the same machine and to anyone who
 * copies the folder somewhere else. Where DPAPI is not available, storing it is refused rather
 * than done badly, and the passphrase has to come from the environment instead.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface SyncConfig {
  readonly remote: 'git' | 'folder';
  /** For git: the repository URL. Not a secret — it is the address, not the key. */
  readonly url?: string;
  /** For folder: where the encrypted batches go. A USB stick, a network share. */
  readonly dir?: string;
  readonly branch?: string;
  /** How often to push while ATLAS is running. */
  readonly everyMinutes: number;
}

export const DEFAULT_EVERY_MINUTES = 15;

export const configPath = (dataDir: string): string => join(dataDir, 'sync', 'sync.json');
export const keyPath = (dataDir: string): string => join(dataDir, 'sync', 'sync.key');

/**
 * Where older versions left the recovery note. Nothing writes it there any more (it put the key
 * beside the batches it opens); the app warns while one is still there.
 */
export const recoveryPath = (dataDir: string): string => join(dataDir, 'SYNC-RECOVERY-KEY.txt');

export function readConfig(dataDir: string): SyncConfig | null {
  const path = configPath(dataDir);
  if (!existsSync(path)) return null;

  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<SyncConfig>;
    if (parsed.remote !== 'git' && parsed.remote !== 'folder') return null;
    if (parsed.remote === 'git' && !parsed.url) return null;
    if (parsed.remote === 'folder' && !parsed.dir) return null;

    return {
      remote: parsed.remote,
      ...(parsed.url ? { url: parsed.url } : {}),
      ...(parsed.dir ? { dir: parsed.dir } : {}),
      ...(parsed.branch ? { branch: parsed.branch } : {}),
      everyMinutes:
        typeof parsed.everyMinutes === 'number' && parsed.everyMinutes >= 1
          ? Math.min(parsed.everyMinutes, 24 * 60)
          : DEFAULT_EVERY_MINUTES,
    };
  } catch {
    // A corrupt settings file must not stop ATLAS from starting. Sync is a convenience; the
    // database is the thing that matters, and it is right here.
    return null;
  }
}

export function writeConfig(dataDir: string, config: SyncConfig): void {
  const path = configPath(dataDir);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
}

// --- the key -----------------------------------------------------------------

const isWindows = process.platform === 'win32';

/**
 * Seal or unseal through DPAPI, which is Windows' own per-user key store.
 *
 * The value is passed in an environment variable rather than on the command line: arguments are
 * visible to anything that can list processes, and a passphrase in a process listing is a
 * passphrase in a screenshot.
 */
function dpapi(mode: 'protect' | 'unprotect', value: string): string | null {
  if (!isWindows) return null;

  const script =
    mode === 'protect'
      ? "Add-Type -AssemblyName System.Security; [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($env:ATLAS_DPAPI_IN), $null, 'CurrentUser'))"
      : "Add-Type -AssemblyName System.Security; [Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($env:ATLAS_DPAPI_IN), $null, 'CurrentUser'))";

  try {
    const powershell = `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
    const out = execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ATLAS_DPAPI_IN: value },
      // Unsealing happens once at startup, in a process with no window of its own. A flash of
      // console at logon is exactly the sort of thing that looks like malware.
      windowsHide: true,
    });
    const trimmed = out.trim();
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

export function canStoreKey(): boolean {
  return isWindows;
}

export function storePassphrase(dataDir: string, passphrase: string): boolean {
  const sealed = dpapi('protect', passphrase);
  if (sealed === null) return false;

  const path = keyPath(dataDir);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, sealed, 'utf8');
  return true;
}

/**
 * The passphrase, from the environment first and the sealed file second.
 *
 * The environment wins so that a machine which should not keep a key — a shared one, or a test —
 * can still sync without ever writing it down.
 */
export function readPassphrase(dataDir: string): string | null {
  const fromEnv = process.env.ATLAS_SYNC_PASSPHRASE?.trim();
  if (fromEnv && fromEnv.length >= 10) return fromEnv;

  const path = keyPath(dataDir);
  if (!existsSync(path)) return null;

  const sealed = readFileSync(path, 'utf8').trim();
  const opened = dpapi('unprotect', sealed);
  return opened && opened.length >= 10 ? opened : null;
}
