/**
 * Migration 020 — what the sources say about the exams, what the student knows, and the book's
 * own problems.
 *
 * **Intel.** A board says "IMPORTANT:", an announcement says "Quiz 2 covers sequences, not
 * series", a photo of the board ends a worked example with "Homework". Each of those is a fact about
 * the next paper, and each belongs somewhere different: the topic's key points, the quiz's scope,
 * the practice questions. `intel_item` is the record of every such fact — the line it was read
 * from, where it came from, what ATLAS did with it — so a change made on the strength of a photo
 * can be seen, and taken back.
 *
 * **Concepts.** Before a question is asked, ATLAS checks the ideas it needs. `concept_state` is
 * what is known about the student and one idea of one course: unchecked, known, unknown, taught —
 * and the lesson written for it, so it is written once.
 *
 * **Book exercises.** The problems a recommended book sets, ranked by how much they look like
 * what this lecturer actually asks. The question itself lives in `question`; `book_exercise` keeps
 * where it is printed, what it resembles and why.
 *
 * **Notes or the catalogue.** A course the student takes no notes in follows the catalogue's
 * weekly plan exactly; `course.notes_mode` says which (auto decides from whether notes arrive).
 */

export const MIGRATION_020 = {
  version: 20,
  name: 'intel_concepts_books',
  sql: /* sql */ `
CREATE TABLE intel_item (
  id            TEXT PRIMARY KEY,
  course_id     TEXT NOT NULL REFERENCES course(id) ON DELETE RESTRICT,
  kind          TEXT NOT NULL CHECK (kind IN (
                  'must_know', 'homework', 'scope', 'excludes', 'format', 'weight',
                  'date', 'cancelled', 'cleanup')),
  assessment_id TEXT REFERENCES assessment(id) ON DELETE SET NULL,
  topic_id      TEXT REFERENCES syllabus_topic(id) ON DELETE SET NULL,
  -- What it says, in a sentence the screen can show, and the line it was read from, verbatim.
  text          TEXT NOT NULL,
  quote         TEXT,
  details_json  TEXT NOT NULL DEFAULT '{}',
  capture_id    TEXT REFERENCES capture(id) ON DELETE SET NULL,
  document_id   TEXT REFERENCES document(id) ON DELETE SET NULL,
  origin        TEXT NOT NULL DEFAULT 'rule' CHECK (origin IN ('rule', 'ai', 'student')),
  -- applied: ATLAS acted on it. proposed: it waits for a click (anything that removes or
  -- contradicts). dismissed: the student took it back. noted: kept as evidence, nothing to change.
  state         TEXT NOT NULL DEFAULT 'applied' CHECK (state IN ('applied', 'proposed', 'dismissed', 'noted')),
  -- What was changed, so it can be undone exactly.
  applied_json  TEXT NOT NULL DEFAULT '{}',
  dedupe_key    TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE UNIQUE INDEX ux_intel_item ON intel_item (dedupe_key) WHERE deleted_at IS NULL;
CREATE INDEX ix_intel_item_course ON intel_item (course_id, kind) WHERE deleted_at IS NULL;

CREATE TABLE concept_state (
  id            TEXT PRIMARY KEY,
  course_id     TEXT NOT NULL REFERENCES course(id) ON DELETE RESTRICT,
  concept_key   TEXT NOT NULL,
  name          TEXT NOT NULL,
  state         TEXT NOT NULL DEFAULT 'unchecked'
                CHECK (state IN ('unchecked', 'known', 'unknown', 'taught')),
  reason        TEXT,
  checked_at    TEXT,
  taught_at     TEXT,
  -- The lesson, once written: { plain, example, check: { prompt, answer } }.
  lesson_json   TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE UNIQUE INDEX ux_concept_state ON concept_state (course_id, concept_key) WHERE deleted_at IS NULL;

CREATE TABLE book_exercise (
  id            TEXT PRIMARY KEY,
  question_id   TEXT NOT NULL REFERENCES question(id) ON DELETE RESTRICT,
  course_id     TEXT NOT NULL REFERENCES course(id) ON DELETE RESTRICT,
  document_id   TEXT NOT NULL REFERENCES document(id) ON DELETE RESTRICT,
  topic_id      TEXT REFERENCES syllabus_topic(id) ON DELETE SET NULL,
  label         TEXT,
  section       TEXT,
  page_no       INTEGER,
  -- 0..1: how much it looks like what this lecturer asks.
  likeness      REAL NOT NULL DEFAULT 0,
  like_past_id  TEXT REFERENCES past_question(id) ON DELETE SET NULL,
  form          TEXT,
  concepts_json TEXT NOT NULL DEFAULT '[]',
  why           TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE UNIQUE INDEX ux_book_exercise ON book_exercise (question_id) WHERE deleted_at IS NULL;
CREATE INDEX ix_book_exercise_course ON book_exercise (course_id, likeness) WHERE deleted_at IS NULL;

ALTER TABLE course ADD COLUMN notes_mode TEXT NOT NULL DEFAULT 'auto'
  CHECK (notes_mode IN ('auto', 'notes', 'catalogue'));
`,
} as const;
