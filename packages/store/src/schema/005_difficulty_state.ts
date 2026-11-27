/**
 * Migration 005 — the difficulty ladder remembers where it got to.
 *
 * The ladder engine (§62) was written and never called, because there was nowhere to keep a
 * stage. Two other places had quietly worked around that by deriving a stage from mastery,
 * which is close but loses the two things the ladder exists for:
 *
 *   **Hysteresis.** Advancing needs sustained evidence, not one good answer that happens to
 *   push a composite over a line and one bad one that pushes it back.
 *
 *   **Regression.** Two consecutive failures at the current stage drop the student back a rung.
 *   Mastery falls a little in that situation; the ladder is supposed to fall a whole step, so
 *   the next question asked is one they can actually attempt.
 *
 * `consecutive_failures` lives here rather than being recomputed from the attempt history
 * because "consecutive" is a fact about a sequence, and reconstructing it from rows would have
 * to re-decide what counts as an attempt at this stage every time it was asked.
 */

export const MIGRATION_005 = {
  version: 5,
  name: 'difficulty_state',
  sql: /* sql */ `
CREATE TABLE difficulty_state (
  id            TEXT PRIMARY KEY,
  node_id       TEXT NOT NULL REFERENCES kg_node(id) ON DELETE CASCADE,
  stage         TEXT NOT NULL DEFAULT 'foundation',
  -- What to actually ask next: one rung above demonstrated comfort, once the foundations
  -- under it are sound (§62).
  target_level  TEXT NOT NULL DEFAULT 'foundational',
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  -- Attempts made at this rung's own level since arriving at it. Without this the ladder climbs
  -- on evidence gathered somewhere else entirely: a student who answers intermediate questions
  -- well can reach the top rung without ever having been asked an exam-level one, which is a
  -- claim about them that nothing supports.
  attempts_at_stage INTEGER NOT NULL DEFAULT 0,
  -- Why it last moved, in the student's language. §63: the answer is computed alongside the
  -- decision rather than reconstructed afterwards.
  last_reason   TEXT,
  last_moved_at TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT,
  UNIQUE (node_id)
);

CREATE TABLE difficulty_transition (
  id         TEXT PRIMARY KEY,
  node_id    TEXT NOT NULL REFERENCES kg_node(id) ON DELETE CASCADE,
  from_stage TEXT NOT NULL,
  to_stage   TEXT NOT NULL,
  moved      TEXT NOT NULL,
  reason     TEXT NOT NULL,
  attempt_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX ix_transition_node ON difficulty_transition (node_id, created_at DESC);
`,
} as const;
