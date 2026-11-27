/**
 * Migration 027 — flashcards.
 *
 * A card is the student's own: a front they wrote (or took from ATLAS's suggestion) and a back that
 * is what they captured — a picture clipped out of the lecturer's slide, a sentence quoted from the
 * book, a photo of the board, a few lines of their own. The back is Markdown in the notes' dialect,
 * so a clip is `![clip](/api/notes/clips/…)` and renders as the picture everywhere the notes do.
 *
 * Scheduling is the same FSRS the topics use (kernel `sra.ts`): stability, difficulty, state and
 * the next due moment live on the card, and every review is kept so the schedule can be explained
 * and, one day, refitted to this student's own forgetting.
 *
 * `back_text` is what the back says in words — the transcription of a clipped picture — so a card
 * can be searched, checked for a twin, and given a front by a model that cannot see pictures.
 * `client_ref` on a review makes a review sent twice from the phone count once.
 */

export const MIGRATION_027 = {
  version: 27,
  name: 'cards',
  sql: /* sql */ `
CREATE TABLE card (
  id                 TEXT PRIMARY KEY,
  course_id          TEXT REFERENCES course(id) ON DELETE SET NULL,
  node_id            TEXT REFERENCES kg_node(id) ON DELETE SET NULL,
  front              TEXT NOT NULL,
  back               TEXT NOT NULL,
  back_text          TEXT,
  origin             TEXT NOT NULL DEFAULT 'manual'
                     CHECK (origin IN ('clip', 'quote', 'image', 'note', 'manual')),
  source_document_id TEXT REFERENCES document(id) ON DELETE SET NULL,
  source_page        INTEGER,
  stability          REAL NOT NULL DEFAULT 0,
  difficulty         REAL NOT NULL DEFAULT 5 CHECK (difficulty BETWEEN 1 AND 10),
  reps               INTEGER NOT NULL DEFAULT 0,
  lapses             INTEGER NOT NULL DEFAULT 0,
  state              TEXT NOT NULL DEFAULT 'new'
                     CHECK (state IN ('new', 'learning', 'review', 'relearning', 'suspended')),
  due_at             TEXT,
  last_reviewed_at   TEXT,
  interval_days      REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_card_due ON card (due_at) WHERE deleted_at IS NULL AND state <> 'suspended';
CREATE INDEX ix_card_course ON card (course_id, node_id);

CREATE TABLE card_review (
  id              TEXT PRIMARY KEY,
  card_id         TEXT NOT NULL REFERENCES card(id) ON DELETE CASCADE,
  rating          TEXT NOT NULL CHECK (rating IN ('again', 'hard', 'good', 'easy')),
  reviewed_at     TEXT NOT NULL,
  elapsed_days    REAL NOT NULL DEFAULT 0,
  scheduled_days  REAL NOT NULL DEFAULT 0,
  stability_before REAL,
  stability_after  REAL,
  state_before    TEXT,
  state_after     TEXT,
  answer_ms       INTEGER,
  device          TEXT,
  client_ref      TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_card_review ON card_review (card_id, reviewed_at DESC);
CREATE UNIQUE INDEX ux_card_review_ref ON card_review (client_ref) WHERE client_ref IS NOT NULL;
`,
} as const;
