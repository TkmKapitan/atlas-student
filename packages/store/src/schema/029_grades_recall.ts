/**
 * Migration 029 — what was expected of a paper, a page written from memory, and an answer marked
 * on the phone.
 *
 * `exam_session.expected_pct` — the mark the student said they expected, asked before the paper is
 * marked. Set beside the mark it got, it is the one honest measure of "I know this": a student who
 * expects 80 and gets 55 is studying by recognition.
 *
 * `recall` — a topic written out from memory, days after it was read, with what the marker found
 * in it and what was missing. Writing what one remembers on a blank page is the cheapest strong
 * study method there is, and the gaps it shows are the ones rereading hides.
 *
 * `attempt.client_ref` — the phone's own reference for an answer it marked away from the desk, so
 * the same answer sent twice counts once.
 */

export const MIGRATION_029 = {
  version: 29,
  name: 'grades_recall',
  sql: /* sql */ `
ALTER TABLE exam_session ADD COLUMN expected_pct REAL;

ALTER TABLE attempt ADD COLUMN client_ref TEXT;
CREATE UNIQUE INDEX ux_attempt_ref ON attempt (client_ref) WHERE client_ref IS NOT NULL;

CREATE TABLE recall (
  id            TEXT PRIMARY KEY,
  node_id       TEXT NOT NULL REFERENCES kg_node(id) ON DELETE RESTRICT,
  course_id     TEXT REFERENCES course(id) ON DELETE SET NULL,
  written       TEXT NOT NULL,
  written_at    TEXT NOT NULL,
  covered_pct   REAL,
  feedback_json TEXT,
  marked_by     TEXT,
  device        TEXT,
  client_ref    TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_recall_node ON recall (node_id, written_at DESC);
CREATE UNIQUE INDEX ux_recall_ref ON recall (client_ref) WHERE client_ref IS NOT NULL;
`,
} as const;
