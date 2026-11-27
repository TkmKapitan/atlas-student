/**
 * Migration 006 — focus sessions, and how long things really take.
 *
 * `focus_session` existed from the first schema and had nowhere to record what a session was
 * *for*. §35 is explicit that a session is measured by outcome completion rather than elapsed
 * time, and a session with no committed outcomes cannot be measured that way — it can only be
 * measured by the clock, which is the thing the spec rules out. So the commitment is stored.
 *
 * Two smaller ideas here matter more than they look.
 *
 * **`focus_override` is a table, not a counter.** The existing `override_count` column records
 * that a student broke focus nine times and loses every reason why. The reasons are the useful
 * part: nine overrides that all say "phone" is a finding about their environment, and nine that
 * say "did not understand the question" is a finding about the material. A number cannot tell
 * those apart, and the honest response to each is completely different.
 *
 * **`study_task.actual_minutes` closes a loop that has been open since the planner was
 * written.** Every daily plan is sized by estimates the system made up, and until something
 * measures how long the work actually took, those estimates can be wrong in the same direction
 * for a whole term without anything noticing. A student who reliably takes half again as long
 * as ATLAS predicts has been handed an impossible day, every day, and told they underachieved.
 */

export const MIGRATION_006 = {
  version: 6,
  name: 'focus',
  sql: /* sql */ `
-- What a session committed to, so it can be judged on outcomes rather than on minutes (§35).
ALTER TABLE focus_session ADD COLUMN task_ids_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE focus_session ADD COLUMN committed_outcomes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE focus_session ADD COLUMN completed_outcomes INTEGER NOT NULL DEFAULT 0;
-- Interruptions that arrived mid-session and were held back until it ended (§45). Kept rather
-- than discarded: suppressing a notification and losing it are different promises.
ALTER TABLE focus_session ADD COLUMN held_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE focus_session ADD COLUMN ended_reason TEXT;

CREATE INDEX ix_focus_open ON focus_session (state, started_at DESC) WHERE deleted_at IS NULL;

-- One row per break in focus, with what the student said it was for.
CREATE TABLE focus_override (
  id         TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES focus_session(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL DEFAULT 'other',
  reason     TEXT,
  at         TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX ix_override_session ON focus_override (session_id, at);

-- How long the work actually took, against how long the planner said it would.
ALTER TABLE study_task ADD COLUMN started_at TEXT;
ALTER TABLE study_task ADD COLUMN actual_minutes REAL;
CREATE INDEX ix_task_measured ON study_task (completed_at) WHERE actual_minutes IS NOT NULL;
`,
} as const;
