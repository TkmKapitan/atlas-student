/**
 * Migration 018 — the term as it is actually lived.
 *
 * Three things a real timetable and a real notebook needed that a syllabus never mentioned.
 *
 * **Attendance.** Some courses are taken without the obligation to turn up — a course taught
 * online, an optional seminar. They are still courses: the student
 * wants to see them in the week, and to go when nothing else is on. What changes is what happens
 * when one clashes with a class that does take a register. `attendance_required = 0` is what lets
 * the day planner give the slot to the other class while still drawing both. `online` on the
 * meeting is the other half: a lecture held on a screen needs no journey and must not make the
 * day look like it starts with a bus.
 *
 * **Past questions.** A question that was really set, in a real quiz, by the person who will set
 * the next one, is worth more than any number written by a model. `past_question` records where
 * it was asked, so a practice paper can put it first and say why. The question text itself lives
 * in `question` like every other, so the exam machinery needs no second path to mark it.
 *
 * **Captures.** The photographs of a board and of the student's own pages that arrive almost every
 * day. Each gets a row here as it comes in, and a background job reads it, decides what it is and
 * which course and week it belongs to, and files it. The row keeps *why* — "taken during a
 * lecture on Wednesday", "it says Bolzano–Weierstrass" — because a filing nobody can audit is one the
 * student has to redo by hand. `capture_basis` says how much the time is worth: a photo sent from
 * the phone the moment it was taken is a timestamp; a batch forwarded from WhatsApp in one minute
 * carries the minute it was forwarded, which says nothing about the lecture.
 */

export const MIGRATION_018 = {
  version: 18,
  name: 'daily_capture',
  sql: /* sql */ `
ALTER TABLE course ADD COLUMN attendance_required INTEGER NOT NULL DEFAULT 1
  CHECK (attendance_required IN (0, 1));
ALTER TABLE class_meeting ADD COLUMN online INTEGER NOT NULL DEFAULT 0
  CHECK (online IN (0, 1));

CREATE TABLE past_question (
  id               TEXT PRIMARY KEY,
  question_id      TEXT NOT NULL REFERENCES question(id) ON DELETE RESTRICT,
  course_id        TEXT NOT NULL REFERENCES course(id) ON DELETE RESTRICT,
  -- As the student would say it: "Quiz 1", "2029 Midterm".
  assessment_label TEXT NOT NULL,
  assessment_kind  TEXT,
  asked_year       INTEGER CHECK (asked_year IS NULL OR asked_year BETWEEN 1950 AND 2100),
  asked_on         TEXT,
  -- What the paper covered, in the words it was announced with: "up to week 4".
  scope            TEXT,
  -- A photograph of the paper, when there is one.
  document_id      TEXT REFERENCES document(id) ON DELETE SET NULL,
  page_no          INTEGER,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE UNIQUE INDEX ux_past_question ON past_question (question_id) WHERE deleted_at IS NULL;
CREATE INDEX ix_past_question_course ON past_question (course_id) WHERE deleted_at IS NULL;

CREATE TABLE capture (
  id            TEXT PRIMARY KEY,
  document_id   TEXT NOT NULL REFERENCES document(id) ON DELETE RESTRICT,
  -- Everything dropped or sent together, so the screen can show one upload as one thing.
  batch_id      TEXT NOT NULL,
  origin        TEXT NOT NULL CHECK (origin IN ('desk', 'phone')),
  state         TEXT NOT NULL DEFAULT 'queued'
                CHECK (state IN ('queued', 'reading', 'sorted', 'needs_you', 'failed')),
  kind          TEXT CHECK (kind IS NULL OR kind IN
                  ('notes', 'announcement', 'timetable', 'exam_paper', 'book_page', 'other')),
  captured_at   TEXT,
  capture_basis TEXT CHECK (capture_basis IS NULL OR capture_basis IN
                  ('camera', 'photo_data', 'filename', 'uploaded')),
  course_id     TEXT REFERENCES course(id) ON DELETE SET NULL,
  course_basis  TEXT CHECK (course_basis IS NULL OR course_basis IN ('content', 'timetable', 'student')),
  week_no       INTEGER,
  topic_id      TEXT REFERENCES syllabus_topic(id) ON DELETE SET NULL,
  reason        TEXT,
  -- What the photo suggests doing, waiting for one click: the classes a timetable lists, as JSON.
  proposal_json TEXT,
  attempts      INTEGER NOT NULL DEFAULT 0,
  error         TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE UNIQUE INDEX ux_capture_document ON capture (document_id) WHERE deleted_at IS NULL;
-- The background job asks "what is waiting?" every few minutes.
CREATE INDEX ix_capture_queue ON capture (state, created_at) WHERE deleted_at IS NULL;
-- A course page asks "what came in for week 5?".
CREATE INDEX ix_capture_course ON capture (course_id, week_no) WHERE deleted_at IS NULL;
`,
} as const;
