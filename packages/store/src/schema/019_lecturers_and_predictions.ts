/**
 * Migration 019 — the lecturer, the next paper, and the pages that teach a topic.
 *
 * **Lecturers outlive courses.** The person who set this term's quiz in one course will set next
 * year's papers in another, and what was learned about how they ask — the kind of question, how
 * many in how long, what is always asked first — is worth carrying across. So a lecturer is a row of their own, linked to courses per term, and what is
 * known about them hangs off the lecturer, not the course.
 *
 * **A predicted paper is a record, not a mood.** Each prediction keeps the questions it proposed,
 * how likely it thought each one was and which past or practice question it was drawn from, so
 * "why does it think this will come up" has an answer on the screen, and the guess can be judged
 * against the real paper afterwards.
 *
 * **Where a topic is taught** is kept once found — by ATLAS from the catalogue plan and the class
 * notes, or by the student adding a page or a link — instead of being searched for again on every
 * visit, so a page the student corrected stays corrected.
 *
 * **The gate.** A topic counts as learned when its check is passed, not when the student says they
 * studied it. A failed check sends it back to reading; `study_gate` is where that verdict lives.
 */

export const MIGRATION_019 = {
  version: 19,
  name: 'lecturers_and_predictions',
  sql: /* sql */ `
CREATE TABLE instructor (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  -- Titles stripped and folded: "Doç. Dr. Ayşe Nur YILMAZ" and "A. N. Yılmaz" are not
  -- matched, but the same spelling with or without a title is.
  name_key    TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE UNIQUE INDEX ux_instructor_key ON instructor (name_key) WHERE deleted_at IS NULL;

CREATE TABLE course_instructor (
  id            TEXT PRIMARY KEY,
  course_id     TEXT NOT NULL REFERENCES course(id) ON DELETE RESTRICT,
  instructor_id TEXT NOT NULL REFERENCES instructor(id) ON DELETE RESTRICT,
  role          TEXT NOT NULL DEFAULT 'lecturer' CHECK (role IN ('lecturer', 'practice', 'coordinator')),
  term_id       TEXT REFERENCES academic_term(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE UNIQUE INDEX ux_course_instructor ON course_instructor (course_id, instructor_id, role) WHERE deleted_at IS NULL;

CREATE TABLE instructor_insight (
  id            TEXT PRIMARY KEY,
  instructor_id TEXT NOT NULL REFERENCES instructor(id) ON DELETE RESTRICT,
  -- The course it was observed in, kept as the code so it still reads right in another term.
  course_code   TEXT,
  kind          TEXT NOT NULL DEFAULT 'style'
                CHECK (kind IN ('style', 'format', 'topics', 'difficulty', 'timing', 'other')),
  text          TEXT NOT NULL,
  origin        TEXT NOT NULL DEFAULT 'student' CHECK (origin IN ('student', 'ai')),
  confidence    REAL NOT NULL DEFAULT 0.5,
  evidence_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_instructor_insight ON instructor_insight (instructor_id) WHERE deleted_at IS NULL;

-- A past question can come from a practice session as well as from an exam.
ALTER TABLE past_question ADD COLUMN source_kind TEXT NOT NULL DEFAULT 'exam'
  CHECK (source_kind IN ('exam', 'practice', 'homework', 'example'));
ALTER TABLE past_question ADD COLUMN instructor_id TEXT REFERENCES instructor(id) ON DELETE SET NULL;

CREATE TABLE exam_prediction (
  id            TEXT PRIMARY KEY,
  course_id     TEXT NOT NULL REFERENCES course(id) ON DELETE RESTRICT,
  assessment_id TEXT REFERENCES assessment(id) ON DELETE SET NULL,
  -- The topics the paper was predicted to cover, as node ids, and the weeks they come from.
  scope_json    TEXT NOT NULL DEFAULT '[]',
  summary       TEXT,
  model         TEXT,
  basis         TEXT NOT NULL DEFAULT 'ai' CHECK (basis IN ('ai', 'bank')),
  duration_min  INTEGER NOT NULL DEFAULT 45,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_exam_prediction_course ON exam_prediction (course_id, created_at) WHERE deleted_at IS NULL;

CREATE TABLE prediction_question (
  id            TEXT PRIMARY KEY,
  prediction_id TEXT NOT NULL REFERENCES exam_prediction(id) ON DELETE CASCADE,
  question_id   TEXT NOT NULL REFERENCES question(id) ON DELETE RESTRICT,
  ord           INTEGER NOT NULL,
  likelihood    REAL NOT NULL DEFAULT 0.5 CHECK (likelihood BETWEEN 0 AND 1),
  why           TEXT,
  -- Which past or practice questions it was modelled on.
  based_on_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_prediction_question ON prediction_question (prediction_id, ord) WHERE deleted_at IS NULL;

CREATE TABLE topic_material (
  id          TEXT PRIMARY KEY,
  topic_id    TEXT NOT NULL REFERENCES syllabus_topic(id) ON DELETE RESTRICT,
  kind        TEXT NOT NULL CHECK (kind IN ('book_pages', 'link', 'document')),
  document_id TEXT REFERENCES document(id) ON DELETE SET NULL,
  page_from   INTEGER,
  page_to     INTEGER,
  url         TEXT,
  title       TEXT NOT NULL,
  origin      TEXT NOT NULL DEFAULT 'student' CHECK (origin IN ('student', 'atlas')),
  why         TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT,
  CHECK (page_to IS NULL OR page_from IS NULL OR page_to >= page_from)
);
CREATE INDEX ix_topic_material ON topic_material (topic_id) WHERE deleted_at IS NULL;

CREATE TABLE study_gate (
  id          TEXT PRIMARY KEY,
  node_id     TEXT NOT NULL REFERENCES kg_node(id) ON DELETE RESTRICT,
  state       TEXT NOT NULL CHECK (state IN ('learned', 'reread')),
  score_pct   REAL,
  session_id  TEXT,
  reason      TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE UNIQUE INDEX ux_study_gate_node ON study_gate (node_id) WHERE deleted_at IS NULL;
`,
} as const;
