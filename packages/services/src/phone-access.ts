/**
 * Whether this computer answers a phone over the network at all.
 *
 * The core listens on the network so a paired phone can reach it — and that means it listens on
 * whatever network the laptop is on: a café, a library, the campus Wi-Fi. Every route it serves to
 * the network is sealed or proves nothing on its own, but a door that is not needed should not be
 * open. So there is a switch: off, nothing from another machine is answered (not even a pairing
 * attempt); on, a paired phone's sealed requests and a pairing attempt are.
 *
 * - Showing a pairing code turns it on: that is the moment a phone is meant to reach this desk.
 * - It can be turned off from Phone on the desk, and on again.
 * - Before anyone has chosen, it follows whether a phone is paired: a computer with a phone keeps
 *   working as it did, a new one stays closed.
 * - `ATLAS_ALLOW_LAN=0` / `=1` in the environment overrides all of it (for whoever runs the core
 *   by hand).
 */

import type { AtlasApp } from './app.ts';

const KEY = 'network.phone';

export interface PhoneAccess {
  readonly allowed: boolean;
  /** Why: what the student chose, what a paired phone implies, or the environment. */
  readonly source: 'chosen' | 'paired' | 'none' | 'environment';
}

export function phoneAccess(app: AtlasApp): PhoneAccess {
  const env = process.env.ATLAS_ALLOW_LAN?.trim();
  if (env === '0' || env === '1') return { allowed: env === '1', source: 'environment' };
  const row = app.store.db.get<{ value_json: string }>('SELECT value_json FROM setting WHERE key = ?', [KEY]);
  if (row) {
    try {
      return { allowed: JSON.parse(row.value_json) === true, source: 'chosen' };
    } catch {
      return { allowed: false, source: 'chosen' };
    }
  }
  const paired = app.store.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM paired_device WHERE deleted_at IS NULL');
  return Number(paired?.n ?? 0) > 0 ? { allowed: true, source: 'paired' } : { allowed: false, source: 'none' };
}

export function setPhoneAccess(app: AtlasApp, allowed: boolean): PhoneAccess {
  app.store.db.run(
    `INSERT INTO setting (key, value_json, scope, updated_at) VALUES (?, ?, 'device', ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    [KEY, JSON.stringify(allowed), app.now],
  );
  return phoneAccess(app);
}
