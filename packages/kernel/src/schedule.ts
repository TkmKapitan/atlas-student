/**
 * Scheduling arithmetic — when a background task should next run, and what to do when it did not.
 *
 * ATLAS has needed this since the first week and has never had it. Three tables — `notification`,
 * `reminder`, `ai_job` — exist with no runner behind them, which means an alarm never rings, a
 * queued AI job never survives a provider outage, and nothing can be refreshed on a timetable of
 * its own. The engine here is the arithmetic; the service layer owns the loop and the database.
 *
 * Four decisions carry it, and each exists because of a way schedulers usually lie.
 *
 *   **A missed window is caught up exactly once.** The laptop is shut at 06:00 and opened at
 *   09:00. Skipping the run silently is how a timetable quietly goes three weeks out of date;
 *   running it once per missed window is how opening a laptop after a fortnight fires fourteen
 *   downloads. So a daily task that was missed runs once, on the next tick, and reports that it
 *   was three hours late rather than pretending it was on time.
 *
 *   **Failure backs off and then stops visibly.** Retrying a broken task every minute forever
 *   turns one outage into a log nobody reads. Exponential backoff, then a `dead` state that is
 *   surfaced — never a task that has quietly given up while still looking scheduled.
 *
 *   **A run holds a lease, so it cannot overlap itself.** A download that takes four minutes on
 *   a one-minute tick must not start four times.
 *
 *   **A lease expires.** If the process dies mid-run, the task must not stay "running" forever.
 *   This is the difference between a scheduler that recovers from a crash and one that needs a
 *   human to notice.
 *
 * Pure: no clock, no database, no timers. `now` is always an argument, which is what lets "the
 * laptop was closed for a fortnight" be a test rather than a fortnight.
 */

import {
  addMinutes,
  epochMs,
  minutesBetween,
  rationale,
  type IsoInstant,
  type Rationale,
} from '@atlas/contracts';
import {
  SCHEDULE_BACKOFF_BASE_MIN,
  SCHEDULE_BACKOFF_CAP_MIN,
  SCHEDULE_MAX_FAILURES,
  SCHEDULE_LEASE_MIN,
  SCHEDULE_MAX_DEPENDENCY_WAIT_MIN,
} from './constants.ts';
import { round } from './math.ts';

/**
 * When a task wants to run.
 *
 * Deliberately three shapes rather than a cron expression. Cron is a language with its own bugs,
 * and nothing here needs "every third Tuesday" — a daily time, a fixed interval and a one-shot
 * cover the timetable refresh, the queue drain and the alarm respectively, and all three can be
 * read aloud to a student without a manual.
 */
export type Schedule =
  | { readonly kind: 'daily'; readonly atMinute: number }
  | { readonly kind: 'interval'; readonly everyMinutes: number }
  | { readonly kind: 'once'; readonly at: IsoInstant };

export type TaskState = 'scheduled' | 'running' | 'paused' | 'dead' | 'done';

export interface TaskRecord {
  readonly key: string;
  readonly schedule: Schedule;
  readonly state: TaskState;
  readonly nextRunAt: IsoInstant | null;
  readonly lastRunAt: IsoInstant | null;
  readonly consecutiveFailures: number;
  /** When the current run's lease expires. Null when nothing holds one. */
  readonly leaseUntil: IsoInstant | null;
}

/**
 * The state of a job this one waits for.
 *
 * Ordering by clock — 00:00, 00:05, 00:10 — is a guess about how long each job takes, and it is
 * wrong the first time the network is slow: the plan gets built from the timetable the check was
 * still downloading. A dependency is the actual guarantee.
 */
export interface DependencyState {
  readonly key: string;
  /** When it last finished successfully. Null if it never has. */
  readonly lastSuccessAt: IsoInstant | null;
  readonly state: TaskState;
}

/**
 * The next time a schedule comes round after a given instant.
 *
 * `localMidnight` is supplied by the caller because the kernel has no timezone database and
 * must not grow one: "06:00" means six in the morning where the student is, and only the
 * service layer knows where that is.
 */
export function nextRunAt(
  schedule: Schedule,
  after: IsoInstant,
  localMidnight: IsoInstant,
): IsoInstant | null {
  switch (schedule.kind) {
    case 'once':
      return epochMs(schedule.at) > epochMs(after) ? schedule.at : null;

    case 'interval': {
      const every = Math.max(1, schedule.everyMinutes);
      return addMinutes(after, every);
    }

    case 'daily': {
      const today = addMinutes(localMidnight, schedule.atMinute);
      // Strictly after, so a task completing exactly at its own scheduled minute schedules
      // tomorrow rather than looping on today.
      return epochMs(today) > epochMs(after) ? today : addMinutes(today, 24 * 60);
    }
  }
}

export type RunVerdict =
  | { readonly run: false; readonly reason: string }
  | {
      readonly run: true;
      readonly late: boolean;
      readonly lateByMinutes: number;
      readonly leaseUntil: IsoInstant;
      readonly rationale: Rationale;
    };

/**
 * Should this task run now?
 *
 * The interesting cases are all failure cases: a task whose lease is held by a run still in
 * progress, a task whose lease is held by a run that died with the process, and a task that is
 * overdue because nothing was awake to run it.
 */
export function decideRun(
  task: TaskRecord,
  now: IsoInstant,
  dependency?: DependencyState,
): RunVerdict {
  if (task.state === 'paused') return { run: false, reason: 'paused' };
  if (task.state === 'dead') {
    return { run: false, reason: `stopped after ${task.consecutiveFailures} consecutive failures` };
  }
  if (task.state === 'done') return { run: false, reason: 'already done' };

  if (task.leaseUntil !== null && epochMs(task.leaseUntil) > epochMs(now)) {
    // Someone is running it. Not an error — a four-minute download on a one-minute tick.
    return { run: false, reason: 'a run is already in progress' };
  }

  if (task.nextRunAt === null) return { run: false, reason: 'nothing scheduled' };
  if (epochMs(task.nextRunAt) > epochMs(now)) return { run: false, reason: 'not due yet' };

  const lateBy = round(minutesBetween(task.nextRunAt, now), 1);
  // A minute of slop is the tick interval, not lateness worth reporting.
  const late = lateBy > 1;

  const waiting = dependency ? dependencyVerdict(dependency, task.nextRunAt, lateBy) : null;
  if (waiting && !waiting.proceed) return { run: false, reason: waiting.reason };

  const recovered =
    task.state === 'running' && task.leaseUntil !== null && epochMs(task.leaseUntil) <= epochMs(now);

  const parts: string[] = [];
  if (waiting?.note) parts.push(waiting.note);
  if (recovered) {
    parts.push('The previous run held a lease that has expired — it died with its process, so this is a retry.');
  }
  parts.push(
    late
      ? `Due ${describeMinutes(lateBy)} ago; running now, once, rather than once per missed window.`
      : 'Due now.',
  );
  if (task.consecutiveFailures > 0) {
    parts.push(`Attempt ${task.consecutiveFailures + 1} after ${task.consecutiveFailures} failure${task.consecutiveFailures === 1 ? '' : 's'}.`);
  }

  return {
    run: true,
    late,
    lateByMinutes: late ? lateBy : 0,
    leaseUntil: addMinutes(now, SCHEDULE_LEASE_MIN),
    rationale: rationale(parts.join(' '), [
      { name: 'late by (min)', value: late ? lateBy : 0, weight: 1 },
      { name: 'consecutive failures', value: task.consecutiveFailures, weight: 1 },
    ]),
  };
}

/**
 * Whether a job may go ahead of the one it waits for.
 *
 * Three outcomes. The dependency has done its work for this cycle, so go. It is still going to
 * retry, so wait. Or it has stopped, or has kept us waiting too long — in which case go anyway
 * and *say* the data may be stale, because a plan built on yesterday's timetable is worth more
 * than no plan and no explanation.
 */
function dependencyVerdict(
  dependency: DependencyState,
  dueAt: IsoInstant,
  lateBy: number,
): { proceed: boolean; reason: string; note: string } {
  const ranThisCycle =
    dependency.lastSuccessAt !== null && epochMs(dependency.lastSuccessAt) >= epochMs(dueAt);

  if (ranThisCycle) return { proceed: true, reason: '', note: '' };

  if (dependency.state === 'dead' || dependency.state === 'paused') {
    return {
      proceed: true,
      reason: '',
      note: `Running without "${dependency.key}", which has stopped — anything it would have refreshed may be out of date.`,
    };
  }

  if (lateBy > SCHEDULE_MAX_DEPENDENCY_WAIT_MIN) {
    return {
      proceed: true,
      reason: '',
      note: `Waited ${Math.round(lateBy)} min for "${dependency.key}" and gave up on it; running on whatever data is already here.`,
    };
  }

  return { proceed: false, reason: `waiting for "${dependency.key}" to finish first`, note: '' };
}

export interface FailureOutcome {
  readonly state: TaskState;
  readonly retryAt: IsoInstant | null;
  readonly consecutiveFailures: number;
  readonly rationale: Rationale;
}

/**
 * What happens to a task that just failed.
 *
 * Backoff doubles from a base and is capped, so a provider that is down for an hour is retried
 * roughly six times rather than sixty. After enough consecutive failures the task goes `dead`,
 * which is a state the student can be shown — the alternative, retrying quietly forever, is how
 * a broken integration survives a whole term without anyone noticing.
 */
export function afterFailure(
  consecutiveFailures: number,
  now: IsoInstant,
  message: string,
): FailureOutcome {
  const failures = consecutiveFailures + 1;

  if (failures >= SCHEDULE_MAX_FAILURES) {
    return {
      state: 'dead',
      retryAt: null,
      consecutiveFailures: failures,
      rationale: rationale(
        `Failed ${failures} times in a row and has stopped. Last error: ${message}. It will not retry on its own.`,
        [{ name: 'failures', value: failures, weight: 1 }],
      ),
    };
  }

  const wait = backoffMinutes(failures);
  return {
    state: 'scheduled',
    retryAt: addMinutes(now, wait),
    consecutiveFailures: failures,
    rationale: rationale(
      `Failed (${message}). Retry ${failures} of ${SCHEDULE_MAX_FAILURES} in ${describeMinutes(wait)}.`,
      [
        { name: 'failures', value: failures, weight: 1 },
        { name: 'wait (min)', value: wait, weight: 1 },
      ],
    ),
  };
}

/** Doubling from a base, capped. Deterministic — a test can assert the whole ladder. */
export function backoffMinutes(failures: number): number {
  const doubled = SCHEDULE_BACKOFF_BASE_MIN * 2 ** Math.max(0, failures - 1);
  return Math.min(doubled, SCHEDULE_BACKOFF_CAP_MIN);
}

function describeMinutes(minutes: number): string {
  if (minutes < 1) return 'less than a minute';
  if (minutes < 60) return `${Math.round(minutes)} min`;
  const hours = minutes / 60;
  if (hours < 24) return `${round(hours, 1)} h`;
  return `${round(hours / 24, 1)} days`;
}

/** A schedule in words, for a screen that lists what the system does on its own. */
export function describeSchedule(schedule: Schedule): string {
  switch (schedule.kind) {
    case 'daily': {
      const h = String(Math.floor(schedule.atMinute / 60)).padStart(2, '0');
      const m = String(schedule.atMinute % 60).padStart(2, '0');
      return `every day at ${h}:${m}`;
    }
    case 'interval':
      return `every ${describeMinutes(schedule.everyMinutes)}`;
    case 'once':
      return `once, at ${schedule.at}`;
  }
}
