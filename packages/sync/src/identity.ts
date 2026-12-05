/**
 * Where this install lives, as a mark — so a copied data folder becomes a device of its own.
 *
 * Every event is attributed to a device id, and each device's batches are named by it and
 * numbered by its own log. The most natural way to start syncing a second computer is to copy the
 * data folder onto it — and then two computers hold the same id, number new events from the same
 * place, and write batches under the same names: each overwrites the other's, and each skips the
 * other's batches as its own. Nothing says so; work quietly goes missing.
 *
 * So the id is kept together with a mark of the computer, the account and the folder it was issued
 * in, and a folder that finds itself somewhere else takes a new id. What the copy already holds is
 * sent again under the new one (the others recognise every event and keep one of each); nothing
 * is lost, and from then on the two are two devices.
 *
 * The computer is known by the identity its system keeps for it (Windows' MachineGuid, the
 * systemd machine id, the Mac's hardware UUID) and not by its name, which a Mac changes with the
 * network it is on. Only a hash of all this is stored, and only on this computer.
 */

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join, resolve } from 'node:path';

let machine: string | null = null;

/** The system's own identity for this computer, or '' where it cannot be read. Read once. */
export function machineIdentity(platform: NodeJS.Platform = process.platform): string {
  if (machine !== null) return machine;
  machine = '';
  try {
    if (platform === 'linux') {
      for (const file of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
        try {
          const id = readFileSync(file, 'utf8').trim();
          if (/^[0-9a-f]{32}$/i.test(id)) {
            machine = id.toLowerCase();
            break;
          }
        } catch {
          /* the next one */
        }
      }
    } else if (platform === 'darwin') {
      const out = execFileSync('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], {
        encoding: 'utf8',
        timeout: 5000,
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      });
      machine = /"IOPlatformUUID"\s*=\s*"([0-9A-Fa-f-]{36})"/.exec(out)?.[1]?.toLowerCase() ?? '';
    } else if (platform === 'win32') {
      // By full path: a bare name is looked for in the current folder first on Windows.
      const reg = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe');
      const out = execFileSync(reg, ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], {
        encoding: 'utf8',
        timeout: 5000,
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      });
      machine = /MachineGuid\s+REG_SZ\s+([0-9A-Fa-f-]{36})/.exec(out)?.[1]?.toLowerCase() ?? '';
    }
  } catch {
    machine = '';
  }
  return machine;
}

/** The mark kept beside the device id: this computer, this account, this folder. */
export function installHome(dataDir: string, platform: NodeJS.Platform = process.platform): string {
  let account = '';
  try {
    account = userInfo().username;
  } catch {
    /* an account without a name: the computer and the folder still tell copies apart */
  }
  const folder = platform === 'win32' ? resolve(dataDir).toLowerCase() : resolve(dataDir);
  return createHash('sha256')
    .update(['atlas-install-home-v1', machineIdentity(platform), account, folder, platform].join('\0'))
    .digest('hex')
    .slice(0, 32);
}
