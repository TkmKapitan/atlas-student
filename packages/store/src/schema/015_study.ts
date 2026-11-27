/**
 * Migration 015 — a study session as a thing that happened, not a form that was filled in.
 *
 * Until now "studying" left one row behind: an `attempt` the student typed into by hand, with a
 * score they chose for themselves. Everything downstream — mastery, the ladder, the schedule —
 * was therefore built on self-report, and self-report is the one input a learning system cannot
 * check. A student who thinks they understood the chapter grades themselves as having understood
 * the chapter, and the model agrees with them right up to the exam.
 *
 * A session here is the whole arc instead: which pages were opened, how long they were open, what
 * was asked afterwards, what was actually written in answer, and what the marking said. The score
 * that reaches mastery is then produced by marking real answers to real questions rather than by
 * a slider, and every number on the way there stays inspectable.
 *
 * `study_check` holds the answers separately from `attempt` for the same reason migration 004 did
 * it for exams: an answer is not evidence until something has marked it, and blurring the two
 * lets an unmarked answer count as a zero.
 *
 * Two things deliberately *not* stored: a total time computed from wall clock (a laptop left open
 * over lunch is not four hours of study, so time comes from the pages actually turned), and any
 * text the tutor generated (it is derived, it is large, and keeping it would make the reading
 * pane a transcript archive rather than a reader).
 */

export const MIGRATION_015 = {
  version: 15,
  name: 'study',
  sql: /* sql */ `
CREATE TABLE study_session (
  id            TEXT PRIMARY KEY,
  node_id       TEXT NOT NULL REFERENCES kg_node(id) ON DELETE CASCADE,
  course_id     TEXT REFERENCES course(id) ON DELETE SET NULL,
  -- The planned task this session discharges, when it came from the plan rather than a whim.
  task_id       TEXT,

  -- What was opened, and why that. The reason is stored rather than recomputed because the
  -- documents can change afterwards, and "why did it send me to page 260" must stay answerable.
  document_id   TEXT REFERENCES document(id) ON DELETE SET NULL,
  first_page    INTEGER,
  last_page     INTEGER,
  reading_reason TEXT,
  -- Set when the student overrode the proposed reading. The signal that the locator was wrong.
  reading_chosen_by TEXT NOT NULL DEFAULT 'atlas' CHECK (reading_chosen_by IN ('atlas','student','none')),

  -- reading -> checking -> done. 'abandoned' is a real outcome and is kept: sessions that are
  -- never finished are a fact about the material, and deleting them would hide it.
  state         TEXT NOT NULL DEFAULT 'reading'
                CHECK (state IN ('reading','checking','done','abandoned')),
  started_at    TEXT NOT NULL,
  read_ended_at TEXT,
  ended_at      TEXT,

  -- Which pages were actually looked at, and for how long: {"260": 94000, "261": 51000}.
  -- Milliseconds, accumulated per page, capped per visit by the service so that a page left
  -- open while the student went out does not become an hour of reading.
  pages_seen_json TEXT NOT NULL DEFAULT '{}',

  -- What the check was asked at, and what it came to.
  level         TEXT,
  score         REAL,
  out_of        REAL,
  -- The one sentence worth reading afterwards, computed from the marks rather than narrated.
  verdict       TEXT,

  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_study_node ON study_session (node_id, started_at DESC);
CREATE INDEX ix_study_course ON study_session (course_id, started_at DESC);

-- At most one session at a time. Two open sessions on the same topic means two sets of pages
-- accumulating against one reading, and no way to say which one the answers belonged to.
CREATE UNIQUE INDEX ux_study_open ON study_session (node_id)
  WHERE state IN ('reading','checking') AND deleted_at IS NULL;

CREATE TABLE study_check (
  id               TEXT PRIMARY KEY,
  study_session_id TEXT NOT NULL REFERENCES study_session(id) ON DELETE CASCADE,
  question_id      TEXT NOT NULL REFERENCES question(id) ON DELETE RESTRICT,
  ord              INTEGER NOT NULL,

  -- Timed from when the question was shown, not from when the session started: how long one
  -- question took is evidence about that question, and the mastery engine already reads it.
  shown_at         TEXT,
  answered_at      TEXT,
  response_text    TEXT,
  -- Set instead of the text when the question was multiple choice.
  response_option_id TEXT,
  -- Asked before the mark is revealed. Confidently wrong is the state worth finding, and it
  -- cannot be measured from an answer alone.
  self_confidence  REAL,

  score            REAL,
  graded_by        TEXT,
  grader_note      TEXT,
  -- Which step of the expected solution first went wrong, when the marker could name one.
  missed_step      INTEGER,
  -- The evidence row this produced, once it was marked. Null until then.
  attempt_id       TEXT REFERENCES attempt(id) ON DELETE SET NULL,

  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT,
  UNIQUE (study_session_id, ord)
);
CREATE INDEX ix_study_check_session ON study_check (study_session_id, ord);
`,
} as const;
