/**
 * Migration 030 — the day's quests.
 *
 * Each morning (on the first look of the day) a few quests are issued from where the student
 * actually stands: the cards due, the next step of the nearest course, a page from memory, a few
 * practice questions. Issued once and kept for the day, so the list does not shift under the
 * student as the plan changes; whether each is done is read from the record itself, never ticked.
 * `done_at` is set once, when the work first shows up, and that is when its XP is paid — reading
 * the board twice must not pay twice.
 */

export const MIGRATION_030 = {
  version: 30,
  name: 'daily_quests',
  sql: /* sql */ `
CREATE TABLE daily_quest (
  id          TEXT PRIMARY KEY,
  day         TEXT NOT NULL,
  key         TEXT NOT NULL,
  kind        TEXT NOT NULL,
  title       TEXT NOT NULL,
  detail      TEXT,
  target      INTEGER NOT NULL DEFAULT 1,
  node_id     TEXT,
  course_id   TEXT,
  mode        TEXT,
  xp          INTEGER NOT NULL DEFAULT 0,
  done_at     TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE UNIQUE INDEX ux_daily_quest ON daily_quest (day, key);
`,
} as const;
