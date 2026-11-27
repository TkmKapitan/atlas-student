/**
 * This machine's addresses on the home network — the ones a phone reaches it at.
 *
 * Read fresh (cached for a few seconds), not once at startup: a laptop on DHCP is 192.168.1.51
 * one week and 192.168.1.50 the next, and an address frozen at launch made the desk refuse its
 * own phone ("host not allowed") until the next restart, and told the student the wrong address.
 */

import { networkInterfaces } from 'node:os';

let exposure: { open: boolean; port: number } = { open: false, port: 4317 };
let cached: { at: number; addresses: string[] } | null = null;
const CACHE_MS = 10_000;

/** Called once by the server when it binds: whether it listens past loopback, and on which port. */
export function setLanExposure(host: string, port: number): void {
  exposure = { open: host !== '127.0.0.1' && host !== 'localhost' && host !== '::1', port };
  cached = null;
}

/** IPv4 addresses of this machine's real interfaces, or none when the server is loopback-only. */
export function lanAddresses(now = Date.now()): string[] {
  if (!exposure.open) return [];
  if (cached && now - cached.at < CACHE_MS) return cached.addresses;
  const out: string[] = [];
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.internal) continue;
      // Node types this as the string these days; older releases reported the number 4.
      if (String(entry.family) !== 'IPv4' && String(entry.family) !== '4') continue;
      // Link-local (no DHCP answer) is never where a phone finds the desk.
      if (entry.address.startsWith('169.254.')) continue;
      out.push(entry.address);
    }
  }
  cached = { at: now, addresses: out };
  return out;
}

/** What to type into the phone: `http://192.168.1.50:4317`. */
export function phoneAddresses(): { open: boolean; addresses: string[] } {
  return { open: exposure.open, addresses: lanAddresses().map((ip) => `http://${ip}:${exposure.port}`) };
}
