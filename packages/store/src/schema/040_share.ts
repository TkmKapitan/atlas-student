/**
 * Migration 040 — sharing with a friend, and one-time cloud consent for a timetable picture.
 *
 * `capture.cloud_ok` is the student's yes, given for that one picture when it was sent, to let a
 * cloud model read it when no model on this computer can: a timetable says where they will be and
 * when, so it otherwise stays here. Never set for anything else, and never carried to the next one.
 *
 * `share_log` remembers the packages made here and the ones opened here: which package (its own
 * id, so opening the same file twice is noticed), from whom as the sender wrote it, their message,
 * and a short summary of what came in or went out. The material itself lands in its usual tables.
 */

export const MIGRATION_040 = {
  version: 40,
  name: 'share',
  sql: /* sql */ `
ALTER TABLE capture ADD COLUMN cloud_ok INTEGER NOT NULL DEFAULT 0 CHECK (cloud_ok IN (0,1));

CREATE TABLE share_log (
  id           TEXT PRIMARY KEY,
  direction    TEXT NOT NULL CHECK (direction IN ('in','out')),
  package_id   TEXT NOT NULL,
  sender       TEXT,
  message      TEXT,
  made_at      TEXT NOT NULL,
  summary_json TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_share_log_package ON share_log (package_id, direction);
`,
} as const;
