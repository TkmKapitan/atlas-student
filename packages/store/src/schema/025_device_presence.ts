/**
 * Migration 025 — which machines are running ATLAS right now.
 *
 * With a second computer syncing through the same remote, the jobs that fetch and build shared
 * things — the day's plan, the puzzle feed, the lesson lists, the reading of scans — must run on
 * one machine at a time, or each runs them and the merge finds two of everything. Each running core
 * notes itself here every half hour; the row syncs like any other, so every machine sees who else
 * has been up lately, and all of them agree on which one does the shared work.
 */

export const MIGRATION_025 = {
  version: 25,
  name: 'device_presence',
  sql: /* sql */ `
CREATE TABLE device_presence (
  id          TEXT PRIMARY KEY,
  device_id   TEXT NOT NULL,
  name        TEXT,
  platform    TEXT,
  seen_at     TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_device_presence ON device_presence (device_id, seen_at);
`,
} as const;
