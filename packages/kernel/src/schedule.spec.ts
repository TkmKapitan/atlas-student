/**
 * Scheduler arithmetic tests.
 *
 * Every one of these is a way a scheduler usually lies. It skips a window while the machine was
 * asleep and the data quietly goes stale; it makes up for that by firing fourteen times when the
 * laptop opens; it starts a slow job on top of itself; it leaves a task marked running forever
 * because the process died; or it retries a broken thing every minute until the failure looks
 * like weather.
 */

import { describe, it, expect } from 'vitest';
import { instant, type IsoInstant } from '@atlas/contracts';
import {
  nextRunAt,
  decideRun,
  afterFailure,
  backoffMinutes,
  describeSchedule,
  type Schedule,
  type TaskRecord,
} from './schedule.ts';
import { SCHEDULE_MAX_FAILURES, SCHEDULE_BACKOFF_CAP_MIN, SCHEDULE_LEASE_MIN } from './constants.ts';

const MIDNIGHT = instant('2026-11-11T00:00:00.000Z');
const at = (hhmm: string): IsoInstant => instant(`2026-11-11T${hhmm}:00.000Z`);

const task = (over: Partial<TaskRecord> = {}): TaskRecord => ({
  key: 'timetable.refresh',
  schedule: { kind: 'daily', atMinute: 6 * 60 },
  state: 'scheduled',
  nextRunAt: at('06:00'),
  lastRunAt: null,
  consecutiveFailures: 0,
  leaseUntil: null,
  ...over,
});

describe('when a schedule next comes round', () => {
  it('puts a daily task at its hour today when that is still ahead', () => {
    const schedule: Schedule = { kind: 'daily', atMinute: 6 * 60 };
    expect(nextRunAt(schedule, at('03:00'), MIDNIGHT)).toBe(at('06:00'));
  });

  it('rolls a daily task to tomorrow once its hour has passed', () => {
    const schedule: Schedule = { kind: 'daily', atMinute: 6 * 60 };
    expect(nextRunAt(schedule, at('09:00'), MIDNIGHT)).toBe(instant('2026-11-12T06:00:00.000Z'));
  });

  it('does not loop on today when a run finishes exactly on its own minute', () => {
    // Strictly-after, or a task completing at 06:00:00 schedules itself for 06:00:00.
    const schedule: Schedule = { kind: 'daily', atMinute: 6 * 60 };
    expect(nextRunAt(schedule, at('06:00'), MIDNIGHT)).toBe(instant('2026-11-12T06:00:00.000Z'));
  });

  it('counts an interval from the moment asked, not from midnight', () => {
    expect(nextRunAt({ kind: 'interval', everyMinutes: 15 }, at('09:07'), MIDNIGHT)).toBe(at('09:22'));
  });

  it('retires a one-shot once its moment has passed', () => {
    const schedule: Schedule = { kind: 'once', at: at('08:00') };
    expect(nextRunAt(schedule, at('07:00'), MIDNIGHT)).toBe(at('08:00'));
    expect(nextRunAt(schedule, at('08:30'), MIDNIGHT)).toBeNull();
  });
});

describe('the laptop that was shut', () => {
  it('runs a missed window once, and says how late it is', () => {
    // Shut at 06:00, opened at 09:00. Skipping silently is how a timetable goes stale.
    const verdict = decideRun(task(), at('09:00'));

    expect(verdict.run).toBe(true);
    if (!verdict.run) throw new Error('unreachable');
    expect(verdict.late).toBe(true);
    expect(verdict.lateByMinutes).toBe(180);
    expect(verdict.rationale.summary).toMatch(/once, rather than once per missed window/);
  });

  it('does not fire once per window missed over a fortnight', () => {
    // Fourteen missed dailies must be one run, not fourteen. The verdict is a single boolean
    // with a single lease; there is no queue of backlogged windows to drain.
    const fortnight = decideRun(task(), instant('2026-11-25T09:00:00.000Z'));
    expect(fortnight.run).toBe(true);
    if (!fortnight.run) throw new Error('unreachable');
    expect(fortnight.lateByMinutes).toBeGreaterThan(14 * 24 * 60);
    expect(fortnight.rationale.summary).toMatch(/14\.1 days ago/);
  });

  it('does not call a task late when it is merely on time', () => {
    const verdict = decideRun(task(), at('06:00'));
    expect(verdict.run).toBe(true);
    if (!verdict.run) throw new Error('unreachable');
    expect(verdict.late).toBe(false);
    expect(verdict.lateByMinutes).toBe(0);
  });

  it('leaves a task alone before it is due', () => {
    const verdict = decideRun(task(), at('05:00'));
    expect(verdict.run).toBe(false);
    if (verdict.run) throw new Error('unreachable');
    expect(verdict.reason).toMatch(/not due yet/);
  });
});

describe('a run that is already going', () => {
  it('refuses to start a slow job on top of itself', () => {
    // A four-minute download on a one-minute tick must not start four times.
    const running = task({ state: 'running', leaseUntil: at('09:10') });
    const verdict = decideRun(running, at('09:02'));

    expect(verdict.run).toBe(false);
    if (verdict.run) throw new Error('unreachable');
    expect(verdict.reason).toMatch(/already in progress/);
  });

  it('takes the task back when the lease has expired', () => {
    // The process died mid-run. Without expiry the task stays "running" until a human notices.
    const abandoned = task({ state: 'running', leaseUntil: at('08:00') });
    const verdict = decideRun(abandoned, at('09:00'));

    expect(verdict.run).toBe(true);
    if (!verdict.run) throw new Error('unreachable');
    expect(verdict.rationale.summary).toMatch(/died with its process/);
  });

  it('hands out a lease that expires', () => {
    const verdict = decideRun(task(), at('06:00'));
    if (!verdict.run) throw new Error('unreachable');
    expect(verdict.leaseUntil).toBe(instant(`2026-11-11T06:${String(SCHEDULE_LEASE_MIN).padStart(2, '0')}:00.000Z`));
  });
});

describe('a task that keeps failing', () => {
  it('backs off by doubling, and caps', () => {
    expect(backoffMinutes(1)).toBe(2);
    expect(backoffMinutes(2)).toBe(4);
    expect(backoffMinutes(3)).toBe(8);
    expect(backoffMinutes(20)).toBe(SCHEDULE_BACKOFF_CAP_MIN);
  });

  it('schedules the retry rather than dropping the task', () => {
    const outcome = afterFailure(0, at('09:00'), 'connection refused');

    expect(outcome.state).toBe('scheduled');
    expect(outcome.retryAt).toBe(at('09:02'));
    expect(outcome.rationale.summary).toMatch(/connection refused/);
    expect(outcome.rationale.summary).toMatch(/Retry 1 of/);
  });

  it('stops visibly rather than retrying forever', () => {
    // A task that retries quietly forever is how a broken integration survives a whole term.
    const outcome = afterFailure(SCHEDULE_MAX_FAILURES - 1, at('09:00'), 'still refused');

    expect(outcome.state).toBe('dead');
    expect(outcome.retryAt).toBeNull();
    expect(outcome.rationale.summary).toMatch(/will not retry on its own/);
  });

  it('refuses to run a dead task, and says why it is dead', () => {
    const dead = task({ state: 'dead', consecutiveFailures: SCHEDULE_MAX_FAILURES });
    const verdict = decideRun(dead, at('09:00'));

    expect(verdict.run).toBe(false);
    if (verdict.run) throw new Error('unreachable');
    expect(verdict.reason).toMatch(/stopped after 6 consecutive failures/);
  });

  it('counts the attempt when it retries', () => {
    const verdict = decideRun(task({ consecutiveFailures: 2 }), at('09:00'));
    if (!verdict.run) throw new Error('unreachable');
    expect(verdict.rationale.summary).toMatch(/Attempt 3 after 2 failures/);
  });
});

describe('tasks that should not run at all', () => {
  it('leaves a paused task paused', () => {
    expect(decideRun(task({ state: 'paused' }), at('09:00')).run).toBe(false);
  });

  it('does not re-run a finished one-shot', () => {
    expect(decideRun(task({ state: 'done' }), at('09:00')).run).toBe(false);
  });

  it('does nothing with a task that has nothing scheduled', () => {
    const verdict = decideRun(task({ nextRunAt: null }), at('09:00'));
    expect(verdict.run).toBe(false);
    if (verdict.run) throw new Error('unreachable');
    expect(verdict.reason).toMatch(/nothing scheduled/);
  });
});

describe('saying what it does', () => {
  it('describes a schedule in words a student could read', () => {
    expect(describeSchedule({ kind: 'daily', atMinute: 6 * 60 })).toBe('every day at 06:00');
    expect(describeSchedule({ kind: 'daily', atMinute: 7 * 60 + 5 })).toBe('every day at 07:05');
    expect(describeSchedule({ kind: 'interval', everyMinutes: 15 })).toBe('every 15 min');
    expect(describeSchedule({ kind: 'interval', everyMinutes: 180 })).toBe('every 3 h');
  });
});
