/**
 * The key that everything on disk is encrypted with.
 *
 * One random 256-bit data key per data folder. It encrypts the database (SQLite3 Multiple Ciphers),
 * every backup (a `VACUUM INTO` copy inherits it) and every file in the blob store. It is never
 * written down in the clear:
 *
 * - **On Windows** it is sealed with DPAPI under the current Windows user, so the sealed copy in
 *   `atlas.key` opens on this account on this machine and nowhere else. A data folder copied to
 *   another computer — or opened by another Windows user — is unreadable bytes. (The same holds for the two below.)
 * - **With a recovery password** a second sealed copy is kept beside it, under a key derived from
 *   the student's own password (scrypt). That is how the data comes back on a new computer.
 *
 * - **On macOS** it is kept in the user's login Keychain, and `atlas.key` names the item.
 * - **On Linux** it is kept in the desktop's Secret Service (GNOME Keyring, KWallet) through
 *   `secret-tool`, and `atlas.key` names the item.
 *
 * Where none of these is there (a Linux without a keyring, a Keychain that refuses) the key is
 * stored in a file only the user can read, and the app says so; tests use a key kept in the file
 * on purpose, so that every test still runs against an encrypted database without calling the
 * system's key store.
 */

import { execFileSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { ok, err, atlasError, type Result, type AtlasError } from '@atlas/contracts';

export const KEY_FILE = 'atlas.key';

interface Sealed {
  readonly salt: string;
  readonly iv: string;
  readonly ct: string;
  readonly tag: string;
}

interface KeyFile {
  readonly v: 1;
  /** How the key is held on this machine. */
  readonly holder: 'dpapi' | 'keychain' | 'secret-service' | 'file' | 'test';
  /**
   * DPAPI-sealed key (base64); for `keychain`/`secret-service` the name of the item the key is
   * kept under (never the key); the key itself (hex) for `file`/`test`.
   */
  readonly held: string;
  /** The key sealed under the student's recovery password, when one has been set. */
  readonly recovery?: Sealed;
}

const SCRYPT = { N: 1 << 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 } as const;

/**
 * The key kept in plain hex is for the test suite only: DPAPI takes a PowerShell start per call,
 * which thousands of tests cannot afford. So it needs both a test run and a folder under the
 * system's temporary directory — a stray environment variable on a real install cannot turn
 * the real folder's key into plain text.
 */
const isTest = (dataDir: string): boolean => {
  if (process.env.VITEST === undefined) return false;
  const inside = relative(resolve(tmpdir()), resolve(dataDir));
  return inside.length > 0 && !inside.startsWith('..') && !isAbsolute(inside);
};

function powershell(): string {
  return `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
}

/** Seal or open bytes with DPAPI under the current Windows user. The value travels in the environment, never on a command line. */
function dpapi(direction: 'protect' | 'unprotect', base64: string): string {
  const script =
    direction === 'protect'
      ? "Add-Type -AssemblyName System.Security; [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Convert]::FromBase64String($env:ATLAS_DPAPI_IN), $null, 'CurrentUser'))"
      : "Add-Type -AssemblyName System.Security; [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($env:ATLAS_DPAPI_IN), $null, 'CurrentUser'))";
  return execFileSync(powershell(), ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    env: { ...process.env, ATLAS_DPAPI_IN: base64 },
    windowsHide: true,
    timeout: 30_000,
  }).trim();
}

/** The service every ATLAS data key is kept under in the Keychain and the Secret Service. */
const KEY_SERVICE = 'dev.atlas.desktop.data-key';
const SECURITY = '/usr/bin/security';
/** Only the system's own copy: a `secret-tool` found on the PATH could be anybody's. */
const SECRET_TOOL = ['/usr/bin/secret-tool', '/bin/secret-tool'].find((p) => existsSync(p)) ?? null;
/** An item name: letters and digits only, so it is safe inside the commands below. */
const ITEM = /^[0-9a-f]{24}$/;

/**
 * Keep the key in the login Keychain, under `item`. `security -i` reads its command from
 * standard input, so the key never appears in a process listing; it reports failure by text, not
 * by exit code, so the key is read back to be sure it is there.
 */
function keychainPut(item: string, hex: string): void {
  execFileSync(SECURITY, ['-i'], {
    input: `add-generic-password -U -s ${KEY_SERVICE} -a ${item} -l ATLAS -w ${hex}\n`,
    stdio: ['pipe', 'ignore', 'ignore'],
    timeout: 60_000,
  });
  if (keychainGet(item) !== hex) throw new Error('the Keychain did not keep the key');
}

function keychainGet(item: string): string {
  return execFileSync(SECURITY, ['find-generic-password', '-s', KEY_SERVICE, '-a', item, '-w'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 60_000,
  }).trim();
}

/** Keep the key in the Secret Service, under `item`; `secret-tool store` takes it on standard input. */
function secretPut(item: string, hex: string): void {
  if (!SECRET_TOOL) throw new Error('secret-tool is not installed');
  execFileSync(SECRET_TOOL, ['store', '--label=ATLAS data key', 'service', KEY_SERVICE, 'account', item], {
    input: hex,
    stdio: ['pipe', 'ignore', 'ignore'],
    timeout: 60_000,
  });
  if (secretGet(item) !== hex) throw new Error('the Secret Service did not keep the key');
}

function secretGet(item: string): string {
  if (!SECRET_TOOL) throw new Error('secret-tool is not installed');
  return execFileSync(SECRET_TOOL, ['lookup', 'service', KEY_SERVICE, 'account', item], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 60_000,
  }).trim();
}

function readKeyFile(dataDir: string): KeyFile | null {
  const path = join(dataDir, KEY_FILE);
  if (!existsSync(path)) return null;
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as KeyFile;
  if (parsed.v !== 1 || typeof parsed.held !== 'string') throw new Error('the key file is not one ATLAS wrote');
  return parsed;
}

function writeKeyFile(dataDir: string, file: KeyFile): void {
  const path = join(dataDir, KEY_FILE);
  writeFileSync(path, JSON.stringify(file, null, 2), { mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {
    /* Windows: the folder's own permissions apply */
  }
}

function hold(dataDir: string, key: Buffer): Pick<KeyFile, 'holder' | 'held'> {
  if (isTest(dataDir)) return { holder: 'test', held: key.toString('hex') };
  if (process.platform === 'win32') return { holder: 'dpapi', held: dpapi('protect', key.toString('base64')) };
  const hex = key.toString('hex');
  const item = randomBytes(12).toString('hex');
  try {
    if (process.platform === 'darwin') {
      keychainPut(item, hex);
      return { holder: 'keychain', held: item };
    }
    if (process.platform === 'linux' && SECRET_TOOL) {
      secretPut(item, hex);
      return { holder: 'secret-service', held: item };
    }
  } catch {
    // No key store that works here (no keyring running, a Keychain that refused): the file below,
    // which only this user can read. The Data screen says which one holds it.
  }
  return { holder: 'file', held: hex };
}

function release(file: KeyFile): Buffer {
  if (file.holder === 'dpapi') return Buffer.from(dpapi('unprotect', file.held), 'base64');
  if (file.holder === 'keychain' || file.holder === 'secret-service') {
    if (!ITEM.test(file.held)) throw new Error('the key file names no item ATLAS made');
    const hex = file.holder === 'keychain' ? keychainGet(file.held) : secretGet(file.held);
    if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error('the key store did not give the key back');
    return Buffer.from(hex, 'hex');
  }
  return Buffer.from(file.held, 'hex');
}

/**
 * The data key for this folder: opened from `atlas.key`, or made now when there is none yet.
 * `created` says the folder had no key before (a new install, or a folder from before encryption).
 */
export function dataKey(dataDir: string): Result<{ key: Buffer; created: boolean }, AtlasError> {
  let file: KeyFile | null;
  try {
    file = readKeyFile(dataDir);
  } catch (e) {
    return err(atlasError('corrupt_data', 'the key file in the data folder could not be read', { cause: e }));
  }
  if (file) {
    try {
      const key = release(file);
      if (key.length !== 32) throw new Error('wrong key length');
      return ok({ key, created: false });
    } catch (e) {
      return err(
        atlasError(
          'forbidden',
          'this data folder was locked on another computer or by another user account — unlock it with your recovery password',
          { cause: e, details: { reason: 'key_unavailable' } },
        ),
      );
    }
  }
  const key = randomBytes(32);
  try {
    writeKeyFile(dataDir, { v: 1, ...hold(dataDir, key) });
  } catch (e) {
    return err(atlasError('storage_failure', 'could not keep the data key', { cause: e }));
  }
  return ok({ key, created: true });
}

function sealWith(password: string, key: Buffer): Sealed {
  const salt = randomBytes(16);
  const wrapping = scryptSync(password.normalize('NFKC'), salt, 32, SCRYPT);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', wrapping, iv, { authTagLength: 16 });
  cipher.setAAD(Buffer.from('atlas-recovery-v1', 'utf8'));
  const ct = Buffer.concat([cipher.update(key), cipher.final()]);
  return { salt: salt.toString('base64'), iv: iv.toString('base64'), ct: ct.toString('base64'), tag: cipher.getAuthTag().toString('base64') };
}

function openWith(password: string, sealed: Sealed): Buffer | null {
  try {
    const wrapping = scryptSync(password.normalize('NFKC'), Buffer.from(sealed.salt, 'base64'), 32, SCRYPT);
    const decipher = createDecipheriv('aes-256-gcm', wrapping, Buffer.from(sealed.iv, 'base64'), { authTagLength: 16 });
    decipher.setAAD(Buffer.from('atlas-recovery-v1', 'utf8'));
    decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(sealed.ct, 'base64')), decipher.final()]);
  } catch {
    return null;
  }
}

/** Keep a copy of the data key under a recovery password (replacing any earlier one). */
export function setRecoveryPassword(dataDir: string, key: Buffer, password: string): Result<true, AtlasError> {
  if (password.length < 8) return err(atlasError('validation_failed', 'a recovery password needs at least eight characters'));
  try {
    const file = readKeyFile(dataDir);
    if (!file) return err(atlasError('not_found', 'this data folder has no key yet'));
    const held = release(file);
    if (held.length !== key.length || !timingSafeEqual(held, key)) return err(atlasError('forbidden', 'that is not this folder’s key'));
    writeKeyFile(dataDir, { ...file, recovery: sealWith(password, key) });
    return ok(true);
  } catch (e) {
    return err(atlasError('storage_failure', 'could not keep the recovery copy', { cause: e }));
  }
}

/** What the desk shows about the key: how it is held here, and whether a recovery copy exists. Never the key. */
export function keyStatus(dataDir: string): { readonly present: boolean; readonly holder: KeyFile['holder'] | null; readonly recovery: boolean } {
  try {
    const file = readKeyFile(dataDir);
    return { present: file !== null, holder: file?.holder ?? null, recovery: file?.recovery !== undefined };
  } catch {
    return { present: true, holder: null, recovery: false };
  }
}

/**
 * Whether this folder's key opens here, read without making one: `none` (no key yet — a new
 * folder), `open`, `locked` (held for another computer or Windows user), or `unreadable`.
 */
export function keyState(dataDir: string): 'none' | 'open' | 'locked' | 'unreadable' {
  let file: KeyFile | null;
  try {
    file = readKeyFile(dataDir);
  } catch {
    return 'unreadable';
  }
  if (!file) return 'none';
  try {
    return release(file).length === 32 ? 'open' : 'unreadable';
  } catch {
    return 'locked';
  }
}

export const hasRecoveryPassword = (dataDir: string): boolean => {
  try {
    return readKeyFile(dataDir)?.recovery !== undefined;
  } catch {
    return false;
  }
};

/**
 * A data folder brought to a new computer (or a new Windows user): open its key with the recovery
 * password and hold it again for this user, so the next start needs nothing.
 */
export function unlockWithPassword(dataDir: string, password: string): Result<true, AtlasError> {
  let file: KeyFile | null;
  try {
    file = readKeyFile(dataDir);
  } catch (e) {
    return err(atlasError('corrupt_data', 'the key file in the data folder could not be read', { cause: e }));
  }
  if (!file?.recovery) return err(atlasError('not_found', 'this data folder has no recovery copy of its key'));
  const key = openWith(password, file.recovery);
  if (!key) return err(atlasError('forbidden', 'that recovery password does not open this data folder'));
  try {
    writeKeyFile(dataDir, { ...file, ...hold(dataDir, key) });
  } catch (e) {
    return err(atlasError('storage_failure', 'could not keep the data key', { cause: e }));
  }
  return ok(true);
}
