/**
 * Which machine does the shared work.
 *
 * Several computers can run ATLAS against one synced history — the desk at home and a laptop at
 * university. Most of what a core does is the student's own and harmless twice; a few jobs fetch
 * and build shared things (the day's plan, the puzzle and lesson feeds, the reading of scans), and
 * run on two machines they leave two of everything after the merge. So those run on one machine
 * at a time: the *lead*.
 *
 * Each core notes itself every half hour in `device_presence`, which syncs like any other table.
 * The lead is the machine with the smallest device id among those seen in the last ninety minutes
 * — every machine works it out from the same rows and reaches the same answer without talking to
 * the others. Switch the desk off and, an hour and a half later, the laptop takes the work over;
 * switch it back on and the work goes back. With one machine, or no sync at all, it is always the
 * lead.
 */

import { hostname, platform } from 'node:os';
import { isErr } from '@atlas/contracts';
import { systemContext } from '@atlas/store';
import type { AtlasApp } from './app.ts';

/** Seen within this long counts as running. Three missed half-hourly notes and a machine is gone. */
export const PRESENCE_WINDOW_MS = 90 * 60_000;

/** This install's sync identity; null when sync was never set up (then there is no one else). */
export function thisDevice(app: AtlasApp): string | null {
  const row = app.store.db.get<{ value_json: string }>(`SELECT value_json FROM setting WHERE key = 'device_id'`);
  if (!row) return null;
  try {
    const id = JSON.parse(row.value_json) as unknown;
    return typeof id === 'string' && id.length > 0 ? id : null;
  } catch {
    return null;
  }
}

/** Note that this machine is running. */
export function notePresence(app: AtlasApp): string {
  const me = thisDevice(app);
  if (me === null) return 'Not synced, so there is no other machine to tell.';
  const repo = app.store.repo('device_presence');
  const ctx = systemContext(app.now);
  const values = { device_id: me, name: hostname().slice(0, 80), platform: platform(), seen_at: app.now };
  const existing = repo.findOne({ device_id: me });
  const written = existing ? repo.update(ctx, String(existing.id), values as never) : repo.insert(ctx, values as never);
  if (isErr(written)) throw new Error(written.error.message);
  return isLead(app) ? 'This machine does the shared work.' : `Another machine (${leadName(app) ?? 'the lead'}) does the shared work.`;
}

function recent(app: AtlasApp): { device_id: string; name: string | null }[] {
  const since = new Date(Date.parse(app.now) - PRESENCE_WINDOW_MS).toISOString();
  return app.store.db.all<{ device_id: string; name: string | null }>(
    `SELECT device_id, name FROM device_presence WHERE deleted_at IS NULL AND seen_at >= ?`,
    [since],
  );
}

/** Whether this machine should run the shared jobs now. */
export function isLead(app: AtlasApp): boolean {
  const me = thisDevice(app);
  if (me === null) return true;
  const ids = new Set([me, ...recent(app).map((r) => r.device_id)]);
  return [...ids].sort()[0] === me;
}

function leadName(app: AtlasApp): string | null {
  const me = thisDevice(app);
  const rows = recent(app);
  const lead = [...new Set([...(me ? [me] : []), ...rows.map((r) => r.device_id)])].sort()[0];
  return rows.find((r) => r.device_id === lead)?.name ?? null;
}
