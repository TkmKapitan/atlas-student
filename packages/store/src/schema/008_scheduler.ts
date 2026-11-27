/**
 * Migration 008 — the background scheduler.
 *
 * Three tables have been sitting in this schema since the first week with nothing behind them:
 * `notification`, `reminder` and `ai_job`. Each is a promise the application has not been able
 * to keep. An alarm has never rung. A queued AI job has never survived a provider outage,
 * despite the architecture document saying it would. Nothing has ever been refreshed on a
 * schedule of its own, which is why a bus timetable can go a term out of date while the app
 * cheerfully reports the departure times from it.
 *
 * `scheduled_task` is the register of things the system does without being asked, and it is
 * deliberately readable: a student should be able to open a screen and see every job, when it
 * last ran, whether it worked, and when it will run next. Software that acts on its own behalf
 * in the background and does not say so is the kind of software people stop trusting.
 *
 * `task_run` is the history. It exists so that "the timetable has not updated in three weeks"
 * has an answer with dates attached, rather than being a thing the student has to notice.
 */

export const MIGRATION_008 = {
  version: 8,
  name: 'scheduler',
  sql: /* sql */ `
CREATE TABLE scheduled_task (
  id            TEXT PRIMARY KEY,
  -- Stable identifier chosen in code, e.g. 'timetable.refresh'. Registration is an upsert on
  -- this, so a restart re-registers rather than accumulating duplicates of every job.
  task_key      TEXT NOT NULL UNIQUE,
  label         TEXT NOT NULL,
  description   TEXT,
  -- { kind: 'daily', atMinute } | { kind: 'interval', everyMinutes } | { kind: 'once', at }
  schedule_json TEXT NOT NULL,
  state         TEXT NOT NULL DEFAULT 'scheduled'
                CHECK (state IN ('scheduled','running','paused','dead','done')),
  next_run_at   TEXT,
  last_run_at   TEXT,
  last_status   TEXT CHECK (last_status IS NULL OR last_status IN ('ok','failed','skipped')),
  last_detail   TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  /*
   * The lease. Held while a run is in progress so a four-minute job on a one-minute tick does
   * not start four times, and given an expiry so that a process dying mid-run does not leave
   * the task marked running until a human notices.
   */
  lease_until   TEXT,
  payload_json  TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_task_due ON scheduled_task (next_run_at) WHERE state = 'scheduled';

CREATE TABLE task_run (
  id           TEXT PRIMARY KEY,
  task_id      TEXT NOT NULL REFERENCES scheduled_task(id) ON DELETE CASCADE,
  task_key     TEXT NOT NULL,
  started_at   TEXT NOT NULL,
  finished_at  TEXT,
  status       TEXT NOT NULL DEFAULT 'running'
               CHECK (status IN ('running','ok','failed','skipped')),
  -- How late this run was against its own schedule. Kept because "it ran" and "it ran on time"
  -- are different facts, and only the second one means the data is fresh.
  late_by_min  REAL NOT NULL DEFAULT 0,
  attempt      INTEGER NOT NULL DEFAULT 1,
  detail       TEXT
);
CREATE INDEX ix_task_run_recent ON task_run (task_key, started_at DESC);
`,
} as const;
