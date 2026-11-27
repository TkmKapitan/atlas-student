/**
 * Migration 003 — multi-device sync.
 *
 * Three additions, all in service of replicating the event log rather than the database file
 * (see docs/SYNC.md):
 *
 *   event_log.device_id  — which install produced an event. Without it a merged log cannot be
 *                          de-duplicated or attributed, and "which device changed this?" has no
 *                          answer.
 *   sync_state           — per remote, how far each device has been pushed and pulled.
 *   sync_conflict        — when two devices edited the same row, what both said and which won.
 *                          Last-writer-wins is only acceptable because the loser is kept here.
 */

export const MIGRATION_003 = {
  version: 3,
  name: 'sync',
  sql: /* sql */ `
-- NULL means "written before this install had a device id" — treated as local on merge.
ALTER TABLE event_log ADD COLUMN device_id TEXT;

CREATE INDEX ix_event_device ON event_log (device_id, seq);

CREATE TABLE sync_state (
  id            TEXT PRIMARY KEY,
  remote        TEXT NOT NULL,
  device_id     TEXT NOT NULL,
  -- Highest local seq already published to this remote.
  pushed_seq    INTEGER NOT NULL DEFAULT 0,
  -- Highest seq seen from that device, so a batch is never applied twice.
  pulled_seq    INTEGER NOT NULL DEFAULT 0,
  last_synced_at TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT,
  UNIQUE (remote, device_id)
);

CREATE TABLE sync_conflict (
  id            TEXT PRIMARY KEY,
  entity_kind   TEXT NOT NULL,
  entity_id     TEXT NOT NULL,
  remote        TEXT NOT NULL,
  local_device  TEXT,
  remote_device TEXT NOT NULL,
  -- Both sides are kept. The point of recording a conflict is that nothing was thrown away.
  local_json    TEXT NOT NULL,
  remote_json   TEXT NOT NULL,
  chosen        TEXT NOT NULL CHECK (chosen IN ('local','remote')),
  reason        TEXT NOT NULL,
  reviewed      INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL
);
CREATE INDEX ix_conflict_unreviewed ON sync_conflict (reviewed, created_at DESC);
`,
} as const;
