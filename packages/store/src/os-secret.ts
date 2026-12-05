/**
 * The system's own place for a secret: the data key, the sync passphrase.
 *
 * - **Windows** — sealed with DPAPI under the current Windows user; the sealed bytes are kept by
 *   the caller, and open on this account on this machine only.
 * - **macOS** — an item in the user's login Keychain; the caller keeps only the item's name.
 * - **Linux** — an item in the desktop's Secret Service (GNOME Keyring, KWallet) through the
 *   system's own `secret-tool`; the caller keeps only the item's name.
 * - **Nowhere better** — the value itself, for the caller to keep in a file only this user may
 *   read. The screens say when that is so.
 *
 * A secret never travels on a command line, where every process on the computer can read it: to
 * PowerShell in the environment, to `security` and `secret-tool` on standard input. It always goes
 * as hex, so nothing in it can be read as a command or a quote by the tools on the way.
 */

import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';

export type SecretHolder = 'dpapi' | 'keychain' | 'secret-service' | 'file';

export interface HeldSecret {
  readonly holder: SecretHolder;
  /** DPAPI-sealed bytes (base64), the store's item name, or (holder `file`) the value as hex. */
  readonly held: string;
}

/** What a secret is for: it names the service the items are kept under. */
export type SecretPurpose = 'data-key' | 'sync-passphrase';

const service = (purpose: SecretPurpose): string => `dev.atlas.desktop.${purpose}`;
const LABEL: Record<SecretPurpose, string> = { 'data-key': 'ATLAS data key', 'sync-passphrase': 'ATLAS sync passphrase' };

const SECURITY = '/usr/bin/security';
/** Only the system's own copy: a `secret-tool` found on the PATH could be anybody's. */
const SECRET_TOOL = ['/usr/bin/secret-tool', '/bin/secret-tool'].find((p) => existsSync(p)) ?? null;
/** An item name ATLAS made: hex only, so it is safe inside the commands below. */
const ITEM = /^[0-9a-f]{24}$/;
const HEX = /^(?:[0-9a-f]{2})+$/;
/** The store asks the student to unlock it when it is locked: time to answer. */
const STORE_TIMEOUT_MS = 60_000;

function powershell(): string {
  return `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
}

/** Seal or open bytes with DPAPI under the current Windows user. The value travels in the environment. */
function dpapi(direction: 'protect' | 'unprotect', base64: string): string {
  const call = direction === 'protect' ? 'Protect' : 'Unprotect';
  const script = `Add-Type -AssemblyName System.Security; [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${call}([Convert]::FromBase64String($env:ATLAS_DPAPI_IN), $null, 'CurrentUser'))`;
  return execFileSync(powershell(), ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    env: { ...process.env, ATLAS_DPAPI_IN: base64 },
    windowsHide: true,
    timeout: 30_000,
  }).trim();
}

/**
 * `security -i` reads its command from standard input, so the value is never in a process listing.
 * It reports failure by text, not by exit code — so the value is read back to be sure it is there.
 */
function keychainPut(purpose: SecretPurpose, item: string, hex: string): void {
  execFileSync(SECURITY, ['-i'], {
    // No spaces or quotes anywhere on this line: the interactive mode splits it on spaces.
    input: `add-generic-password -U -s ${service(purpose)} -a ${item} -l ${LABEL[purpose].replace(/ /g, '-')} -w ${hex}\n`,
    stdio: ['pipe', 'ignore', 'ignore'],
    timeout: STORE_TIMEOUT_MS,
  });
  if (keychainGet(purpose, item) !== hex) throw new Error('the Keychain did not keep it');
}

function keychainGet(purpose: SecretPurpose, item: string): string {
  return execFileSync(SECURITY, ['find-generic-password', '-s', service(purpose), '-a', item, '-w'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: STORE_TIMEOUT_MS,
  }).trim();
}

function secretPut(purpose: SecretPurpose, item: string, hex: string): void {
  if (!SECRET_TOOL) throw new Error('secret-tool is not installed');
  execFileSync(SECRET_TOOL, ['store', `--label=${LABEL[purpose]}`, 'service', service(purpose), 'account', item], {
    input: hex,
    stdio: ['pipe', 'ignore', 'ignore'],
    timeout: STORE_TIMEOUT_MS,
  });
  if (secretGet(purpose, item) !== hex) throw new Error('the Secret Service did not keep it');
}

function secretGet(purpose: SecretPurpose, item: string): string {
  if (!SECRET_TOOL) throw new Error('secret-tool is not installed');
  return execFileSync(SECRET_TOOL, ['lookup', 'service', service(purpose), 'account', item], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: STORE_TIMEOUT_MS,
  }).trim();
}

/** Keep `value` in the best place this system has. Throws only on Windows, where DPAPI is always there. */
export function sealSecret(purpose: SecretPurpose, value: Buffer): HeldSecret {
  const hex = value.toString('hex');
  if (process.platform === 'win32') return { holder: 'dpapi', held: dpapi('protect', value.toString('base64')) };
  const item = randomBytes(12).toString('hex');
  try {
    if (process.platform === 'darwin') {
      keychainPut(purpose, item, hex);
      return { holder: 'keychain', held: item };
    }
    if (process.platform === 'linux' && SECRET_TOOL) {
      secretPut(purpose, item, hex);
      return { holder: 'secret-service', held: item };
    }
  } catch {
    // No store that works here (no keyring running, a Keychain that refused): the caller's file,
    // which only this user can read.
  }
  return { holder: 'file', held: hex };
}

/** The value back. Throws when this account on this computer cannot open it. */
export function openSecret(purpose: SecretPurpose, secret: HeldSecret): Buffer {
  if (secret.holder === 'dpapi') return Buffer.from(dpapi('unprotect', secret.held), 'base64');
  if (secret.holder === 'keychain' || secret.holder === 'secret-service') {
    if (!ITEM.test(secret.held)) throw new Error('not an item ATLAS made');
    const hex = secret.holder === 'keychain' ? keychainGet(purpose, secret.held) : secretGet(purpose, secret.held);
    if (!HEX.test(hex)) throw new Error('the key store did not give it back');
    return Buffer.from(hex, 'hex');
  }
  if (secret.holder === 'file' && HEX.test(secret.held)) return Buffer.from(secret.held, 'hex');
  throw new Error('not a secret ATLAS kept');
}

/** Take an item out of the Keychain or the Secret Service when it is replaced. Best effort. */
export function dropSecret(purpose: SecretPurpose, secret: HeldSecret): void {
  if (!ITEM.test(secret.held)) return;
  try {
    if (secret.holder === 'keychain') {
      execFileSync(SECURITY, ['delete-generic-password', '-s', service(purpose), '-a', secret.held], { stdio: 'ignore', timeout: STORE_TIMEOUT_MS });
    } else if (secret.holder === 'secret-service' && SECRET_TOOL) {
      execFileSync(SECRET_TOOL, ['clear', 'service', service(purpose), 'account', secret.held], { stdio: 'ignore', timeout: STORE_TIMEOUT_MS });
    }
  } catch {
    // Already gone, or the store is locked: an orphaned item holds nothing anyone can use.
  }
}

export const isSecretHolder = (value: unknown): value is SecretHolder =>
  value === 'dpapi' || value === 'keychain' || value === 'secret-service' || value === 'file';
