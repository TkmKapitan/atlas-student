/**
 * Migration 022 — the coach, the gym, the puzzles, and teachers set aside for one topic.
 *
 * **Set aside, not banned.** `lesson_block` is a teacher the student does not want for one topic or
 * one course — a teacher can be wrong for one topic and right for everything else.
 * Turning a teacher down everywhere is still `lesson_channel.state = 'rejected'`.
 *
 * **Puzzles.** `puzzle_state` is how the student is getting on with each puzzle: tries, hints taken,
 * solved or shown. The puzzles themselves are ATLAS's own (kernel), not stored here.
 *
 * **A problem they are stuck on.** `problem_snap` is a problem the student photographed or typed:
 * its text, where it belongs (course, topic), the hints written for it and how many were shown.
 *
 * **Reflexes.** `reflex_attempt` is one quick drill answer: the skill, the level, right or wrong, and
 * how long it took — speed is the point of a reflex, so it is recorded.
 *
 * **Fast comprehension.** `comprehension_item` is a statement to understand quickly (a theorem, a
 * definition) and the questions that test it, written once; `comprehension_attempt` is one go at
 * it: time to read, answers, marks.
 *
 * **The coach.** `coach_note` is what the coach said — the weekly review, or an answer to a
 * question — with the facts it was given, so a note can be checked against what was true then.
 */

export const MIGRATION_022 = {
  version: 22,
  name: 'coach_and_gym',
  sql: /* sql */ `
CREATE TABLE lesson_block (
  id            TEXT PRIMARY KEY,
  channel_id    TEXT NOT NULL,
  course_id     TEXT REFERENCES course(id) ON DELETE CASCADE,
  topic_id      TEXT REFERENCES syllabus_topic(id) ON DELETE CASCADE,
  reason        TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE UNIQUE INDEX ux_lesson_block ON lesson_block (channel_id, IFNULL(course_id, ''), IFNULL(topic_id, '')) WHERE deleted_at IS NULL;

CREATE TABLE puzzle_state (
  id            TEXT PRIMARY KEY,
  puzzle_id     TEXT NOT NULL,
  state         TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'solved', 'revealed')),
  attempts      INTEGER NOT NULL DEFAULT 0,
  hints_used    INTEGER NOT NULL DEFAULT 0,
  last_answer   TEXT,
  last_feedback TEXT,
  solved_at     TEXT,
  revealed_at   TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE UNIQUE INDEX ux_puzzle_state ON puzzle_state (puzzle_id) WHERE deleted_at IS NULL;

CREATE TABLE problem_snap (
  id            TEXT PRIMARY KEY,
  course_id     TEXT REFERENCES course(id) ON DELETE SET NULL,
  topic_id      TEXT REFERENCES syllabus_topic(id) ON DELETE SET NULL,
  text          TEXT NOT NULL,
  -- Hints written once, shown one at a time; the full solution only when asked for.
  hints_json    TEXT NOT NULL DEFAULT '[]',
  hints_shown   INTEGER NOT NULL DEFAULT 0,
  solution      TEXT,
  solution_shown INTEGER NOT NULL DEFAULT 0,
  model         TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);

CREATE TABLE reflex_attempt (
  id            TEXT PRIMARY KEY,
  skill         TEXT NOT NULL,
  level         INTEGER NOT NULL,
  prompt        TEXT NOT NULL,
  correct       INTEGER NOT NULL CHECK (correct IN (0, 1)),
  ms            INTEGER NOT NULL,
  answered_at   TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_reflex_attempt ON reflex_attempt (skill, answered_at) WHERE deleted_at IS NULL;

CREATE TABLE comprehension_item (
  id            TEXT PRIMARY KEY,
  course_id     TEXT REFERENCES course(id) ON DELETE CASCADE,
  topic_id      TEXT REFERENCES syllabus_topic(id) ON DELETE SET NULL,
  title         TEXT NOT NULL,
  statement     TEXT NOT NULL,
  -- Where the statement came from: the student's book, their notes, or written by a model.
  source        TEXT NOT NULL CHECK (source IN ('book', 'notes', 'ai')),
  questions_json TEXT NOT NULL DEFAULT '[]',
  model         TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);

CREATE TABLE comprehension_attempt (
  id            TEXT PRIMARY KEY,
  item_id       TEXT NOT NULL REFERENCES comprehension_item(id) ON DELETE CASCADE,
  read_ms       INTEGER,
  answers_json  TEXT NOT NULL DEFAULT '[]',
  marks_json    TEXT NOT NULL DEFAULT '[]',
  score         REAL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);

CREATE TABLE coach_note (
  id            TEXT PRIMARY KEY,
  kind          TEXT NOT NULL CHECK (kind IN ('weekly', 'answer')),
  question      TEXT,
  body          TEXT NOT NULL,
  facts_json    TEXT NOT NULL DEFAULT '{}',
  model         TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_coach_note ON coach_note (kind, created_at) WHERE deleted_at IS NULL;
`,
} as const;
