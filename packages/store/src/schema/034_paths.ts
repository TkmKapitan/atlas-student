/**
 * Migration 034 — paths: a short interactive lesson per topic, and every time one is played.
 *
 * `lesson_path` — one lesson for a topic, written from what the lecturer gave for it: a few screens
 * that ask before they tell (`steps_json`, see kernel/lesson-steps.ts). `source_hash` is the
 * material it was written from; when the topic gets more, a new one can be written.
 *
 * `lesson_run` — a lesson played to the end: right at the first try out of how many asked, the
 * stars, where. `client_ref` makes a resend from the phone count once.
 */

export const MIGRATION_034 = {
  version: 34,
  name: 'paths',
  sql: /* sql */ `
CREATE TABLE lesson_path (
  id           TEXT PRIMARY KEY,
  node_id      TEXT NOT NULL REFERENCES kg_node(id) ON DELETE CASCADE,
  course_id    TEXT REFERENCES course(id) ON DELETE SET NULL,
  week_no      INTEGER,
  title        TEXT NOT NULL,
  hook         TEXT NOT NULL DEFAULT '',
  steps_json   TEXT NOT NULL,
  source_hash  TEXT,
  model        TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_lesson_path_node ON lesson_path (node_id);

CREATE TABLE lesson_run (
  id           TEXT PRIMARY KEY,
  path_id      TEXT NOT NULL REFERENCES lesson_path(id) ON DELETE CASCADE,
  node_id      TEXT,
  first_try    INTEGER NOT NULL,
  asked        INTEGER NOT NULL,
  stars        INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 3),
  xp           INTEGER NOT NULL DEFAULT 0,
  device       TEXT,
  client_ref   TEXT,
  finished_at  TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_lesson_run_path ON lesson_run (path_id);
CREATE UNIQUE INDEX ux_lesson_run_ref ON lesson_run (client_ref) WHERE client_ref IS NOT NULL;
`,
} as const;
