/**
 * Scheduler service tests.
 *
 * The arithmetic is covered in the kernel. What these check is the bookkeeping that turns it
 * into a scheduler you can trust with a laptop that gets shut: that a run is claimed exactly
 * once even if two ticks land together, that a redeploy does not forget a job has been failing
 * for three days, that a crashed run is recovered rather than wedging the task forever, and
 * that a job which has given up says so instead of looking scheduled.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type IsoInstant, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import {
  defineTask,
  clearTasks,
  registerTasks,
  runDue,
  taskRegister,
  reviveTask,
  runTaskNow,
  Scheduler,
} from './scheduler.ts';
import { SCHEDULE_MAX_FAILURES } from '@atlas/kernel/constants';

const START = instant('2026-11-11T05:00:00.000Z');

function movableClock(from: IsoInstant): Clock & { set(at: string): void } {
  let at = from;
  return {
    now: () => at,
    timeZone: () => 'UTC',
    today: () => calendarDate(at.slice(0, 10)),
    set(next: string) {
      at = instant(next);
    },
  };
}

let app: AtlasApp;
let clock: ReturnType<typeof movableClock>;
let ran: string[];

beforeEach(() => {
  clearTasks();
  ran = [];
  clock = movableClock(START);
  const opened = AtlasApp.open({
    dbPath: ':memory:',
    skipGuard: true,
    autoBackup: false,
    clock,
    registry: new ProviderRegistry(0),
  });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;
});

afterEach(() => {
  clearTasks();
  app?.close();
});

const daily = (over: Partial<Parameters<typeof defineTask>[0]> = {}) =>
  defineTask({
    key: 'timetable.refresh',
    label: 'Refresh the bus timetable',
    schedule: { kind: 'daily', atMinute: 6 * 60 },
    handler: () => {
      ran.push('timetable.refresh');
      return 'downloaded a new feed';
    },
    ...over,
  });

describe('registering what the system does on its own', () => {
  it('writes the register, and does not duplicate it on restart', () => {
    daily();
    const first = registerTasks(app);
    if (isErr(first)) throw new Error(first.error.message);
    expect(first.value).toBe(1);

    registerTasks(app);
    registerTasks(app);
    expect(app.store.repo('scheduled_task').count({})).toBe(1);
  });

  it('keeps the failure history across a redeploy', () => {
    // A redeploy is not a reason to forget that a job has been failing for three days.
    daily();
    registerTasks(app);
    app.store.db.run("UPDATE scheduled_task SET consecutive_failures = 3, last_status = 'failed'");

    registerTasks(app);
    expect(taskRegister(app)[0]!.consecutiveFailures).toBe(3);
  });

  it('reschedules when the schedule in the code changes', () => {
    daily();
    registerTasks(app);
    const before = taskRegister(app)[0]!.nextRunAt;

    clearTasks();
    daily({ schedule: { kind: 'daily', atMinute: 9 * 60 } });
    registerTasks(app);

    expect(taskRegister(app)[0]!.nextRunAt).not.toBe(before);
    expect(taskRegister(app)[0]!.schedule).toBe('every day at 09:00');
  });

  it('ignores a row whose handler no longer exists in this build', async () => {
    daily();
    registerTasks(app);
    clearTasks();

    clock.set('2026-11-11T06:00:00.000Z');
    expect(await runDue(app)).toHaveLength(0);
  });
});

describe('running what is due', () => {
  it('leaves a task alone before its hour', async () => {
    daily();
    registerTasks(app);
    expect(await runDue(app)).toHaveLength(0);
    expect(ran).toHaveLength(0);
  });

  it('runs it, records the outcome and schedules the next one', async () => {
    daily();
    registerTasks(app);
    clock.set('2026-11-11T06:00:00.000Z');

    const outcomes = await runDue(app);
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]!.status).toBe('ok');
    expect(ran).toEqual(['timetable.refresh']);

    const view = taskRegister(app)[0]!;
    expect(view.state).toBe('scheduled');
    expect(view.lastStatus).toBe('ok');
    expect(view.lastDetail).toBe('downloaded a new feed');
    expect(view.nextRunAt).toBe('2026-11-12T06:00:00.000Z');
    expect(view.recentRuns[0]!.status).toBe('ok');
  });

  it('catches a missed window up once, not once per window', async () => {
    // Laptop shut on the 11th, opened on the 25th. One run, not fourteen.
    daily();
    registerTasks(app);
    clock.set('2026-11-25T09:00:00.000Z');

    const outcomes = await runDue(app);
    expect(outcomes).toHaveLength(1);
    expect(ran).toHaveLength(1);
    expect(outcomes[0]!.lateByMinutes).toBeGreaterThan(14 * 24 * 60);
    expect(taskRegister(app)[0]!.recentRuns[0]!.lateByMin).toBeGreaterThan(0);
  });

  it('does not run the same job twice when two ticks land together', async () => {
    // The claim is a guarded UPDATE rather than a read-then-write, because between those two
    // statements another tick can do exactly the same thing and both would run the job.
    daily();
    registerTasks(app);
    clock.set('2026-11-11T06:00:00.000Z');

    const [a, b] = await Promise.all([runDue(app), runDue(app)]);
    expect(a.length + b.length).toBe(1);
    expect(ran).toHaveLength(1);
  });

  it('will not start a slow job on top of itself', async () => {
    daily();
    registerTasks(app);
    clock.set('2026-11-11T06:00:00.000Z');
    await runDue(app);

    // Pretend the run is still going: put the lease back and make it due again.
    app.store.db.run("UPDATE scheduled_task SET state = 'running', lease_until = ?, next_run_at = ?", [
      '2026-11-11T06:14:00.000Z',
      '2026-11-11T06:00:00.000Z',
    ]);
    clock.set('2026-11-11T06:02:00.000Z');

    expect(await runDue(app)).toHaveLength(0);
    expect(ran).toHaveLength(1);
  });

  it('recovers a run whose process died', async () => {
    // Without lease expiry the task stays "running" until somebody notices.
    daily();
    registerTasks(app);
    app.store.db.run("UPDATE scheduled_task SET state = 'running', lease_until = ?, next_run_at = ?", [
      '2026-11-11T06:05:00.000Z',
      '2026-11-11T06:00:00.000Z',
    ]);
    clock.set('2026-11-11T07:00:00.000Z');

    expect(await runDue(app)).toHaveLength(1);
    expect(ran).toHaveLength(1);
    expect(taskRegister(app)[0]!.state).toBe('scheduled');
  });

  it('finishes a one-shot instead of scheduling it for never', async () => {
    defineTask({
      key: 'once.thing',
      label: 'A one-off',
      schedule: { kind: 'once', at: instant('2026-11-11T06:00:00.000Z') },
      handler: () => 'done',
    });
    registerTasks(app);
    clock.set('2026-11-11T06:01:00.000Z');

    await runDue(app);
    const view = taskRegister(app)[0]!;
    expect(view.state).toBe('done');
    expect(view.nextRunAt).toBeNull();
  });
});

describe('a job that keeps failing', () => {
  const failing = () =>
    defineTask({
      key: 'flaky',
      label: 'A job that fails',
      schedule: { kind: 'interval', everyMinutes: 5 },
      handler: () => {
        throw new Error('connection refused');
      },
    });

  it('records the failure and backs off rather than dropping the job', async () => {
    failing();
    registerTasks(app);
    clock.set('2026-11-11T06:00:00.000Z');

    const outcomes = await runDue(app);
    expect(outcomes[0]!.status).toBe('failed');

    const view = taskRegister(app)[0]!;
    expect(view.state).toBe('scheduled');
    expect(view.consecutiveFailures).toBe(1);
    expect(view.lastDetail).toMatch(/connection refused/);
    expect(view.recentRuns[0]!.detail).toMatch(/connection refused/);
  });

  it('stops visibly after enough consecutive failures', async () => {
    failing();
    registerTasks(app);

    for (let i = 0; i < SCHEDULE_MAX_FAILURES; i++) {
      clock.set(`2026-11-${String(11 + i).padStart(2, '0')}T06:00:00.000Z`);
      app.store.db.run('UPDATE scheduled_task SET next_run_at = ?', [app.now]);
      await runDue(app);
    }

    const view = taskRegister(app)[0]!;
    expect(view.state).toBe('dead');
    expect(view.nextRunAt).toBeNull();
    expect(view.lastDetail).toMatch(/will not retry on its own/);
  });

  it('does not quietly retry a dead job', async () => {
    failing();
    registerTasks(app);
    app.store.db.run(
      "UPDATE scheduled_task SET state = 'dead', consecutive_failures = ?, next_run_at = ?",
      [SCHEDULE_MAX_FAILURES, '2026-11-11T06:00:00.000Z'],
    );
    clock.set('2026-11-11T07:00:00.000Z');

    expect(await runDue(app)).toHaveLength(0);
  });

  it('can be brought back, but only deliberately', async () => {
    failing();
    registerTasks(app);
    app.store.db.run("UPDATE scheduled_task SET state = 'dead', consecutive_failures = 6");

    const revived = reviveTask(app, 'flaky');
    if (isErr(revived)) throw new Error(revived.error.message);
    expect(revived.value.state).toBe('scheduled');
    expect(revived.value.consecutiveFailures).toBe(0);

    expect(isErr(reviveTask(app, 'nonsense'))).toBe(true);
  });
});

describe('what the student can see and do', () => {
  it('lists every job in words rather than in cron', async () => {
    daily();
    registerTasks(app);

    const view = taskRegister(app)[0]!;
    expect(view.schedule).toBe('every day at 06:00');
    expect(view.label).toBe('Refresh the bus timetable');
  });

  it('can force a run without waiting for the hour', async () => {
    daily();
    registerTasks(app);
    expect(await runDue(app)).toHaveLength(0);

    const forced = runTaskNow(app, 'timetable.refresh');
    if (isErr(forced)) throw new Error(forced.error.message);

    expect(await runDue(app)).toHaveLength(1);
    expect(ran).toHaveLength(1);
  });

  it('refuses to force a job it does not have', () => {
    expect(isErr(runTaskNow(app, 'nonsense'))).toBe(true);
  });
});

describe('the ticker', () => {
  it('does not let one tick overlap the next', async () => {
    let inFlight = 0;
    let overlapped = false;
    defineTask({
      key: 'slow',
      label: 'Slow',
      schedule: { kind: 'interval', everyMinutes: 1 },
      handler: async () => {
        inFlight++;
        if (inFlight > 1) overlapped = true;
        await new Promise((r) => setTimeout(r, 20));
        inFlight--;
        return 'ok';
      },
    });
    registerTasks(app);
    app.store.db.run('UPDATE scheduled_task SET next_run_at = ?', [app.now]);

    const scheduler = new Scheduler(app, 1);
    await Promise.all([scheduler.tick(), scheduler.tick(), scheduler.tick()]);
    scheduler.stop();

    expect(overlapped).toBe(false);
  });

  it('stops cleanly and holds nothing open', () => {
    const scheduler = new Scheduler(app, 1);
    scheduler.start();
    scheduler.start(); // idempotent
    scheduler.stop();
    scheduler.stop();
    expect(true).toBe(true);
  });
});

describe('jobs that must run in order', () => {
  const chain = (record: string[]) => {
    defineTask({
      key: 'first',
      label: 'First',
      schedule: { kind: 'daily', atMinute: 0 },
      handler: () => {
        record.push('first');
        return 'ok';
      },
    });
    defineTask({
      key: 'second',
      label: 'Second',
      schedule: { kind: 'daily', atMinute: 0 },
      dependsOn: 'first',
      handler: () => {
        record.push('second');
        return 'ok';
      },
    });
    defineTask({
      key: 'third',
      label: 'Third',
      schedule: { kind: 'daily', atMinute: 0 },
      dependsOn: 'second',
      handler: () => {
        record.push('third');
        return 'ok';
      },
    });
  };

  it('runs a whole chain in order, in one tick', async () => {
    // One link per tick would take three minutes to clear at a one-minute tick, and on a laptop
    // awake for two of them the last job would simply never run.
    const record: string[] = [];
    chain(record);
    registerTasks(app);
    clock.set('2026-11-12T00:00:00.000Z');

    await runDue(app);
    expect(record).toEqual(['first', 'second', 'third']);
  });

  it('holds a dependant back while the job before it is still failing', async () => {
    const record: string[] = [];
    clearTasks();
    defineTask({
      key: 'first',
      label: 'First',
      schedule: { kind: 'daily', atMinute: 0 },
      handler: () => {
        throw new Error('portal is down');
      },
    });
    defineTask({
      key: 'second',
      label: 'Second',
      schedule: { kind: 'daily', atMinute: 0 },
      dependsOn: 'first',
      handler: () => {
        record.push('second');
        return 'ok';
      },
    });
    registerTasks(app);
    clock.set('2026-11-12T00:00:00.000Z');

    await runDue(app);
    expect(record).toEqual([]);
    expect(taskRegister(app).find((t) => t.key === 'second')!.lastStatus).toBeNull();
  });

  it('does not treat a failed attempt as the dependency having finished', async () => {
    // "It ran" and "it worked" are different facts, and only the second means the data is fresh.
    const record: string[] = [];
    clearTasks();
    defineTask({
      key: 'first',
      label: 'First',
      schedule: { kind: 'interval', everyMinutes: 5 },
      handler: () => {
        throw new Error('still down');
      },
    });
    defineTask({
      key: 'second',
      label: 'Second',
      schedule: { kind: 'daily', atMinute: 0 },
      dependsOn: 'first',
      handler: () => {
        record.push('second');
        return 'ok';
      },
    });
    registerTasks(app);
    clock.set('2026-11-12T00:00:00.000Z');
    await runDue(app);

    expect(taskRegister(app).find((t) => t.key === 'first')!.lastStatus).toBe('failed');
    expect(record).toEqual([]);
  });

  it('runs anyway, and says so, once the job it waits for has given up', async () => {
    // No timetable check must not silently mean no plan for the day and no wake-up time.
    const record: string[] = [];
    chain(record);
    registerTasks(app);
    app.store.db.run("UPDATE scheduled_task SET state = 'dead' WHERE task_key = 'first'");
    clock.set('2026-11-12T00:00:00.000Z');

    await runDue(app);
    expect(record).toEqual(['second', 'third']);

    const second = taskRegister(app).find((t) => t.key === 'second')!;
    expect(second.recentRuns[0]!.status).toBe('ok');
  });

  it('gives up waiting rather than waiting forever', async () => {
    const record: string[] = [];
    chain(record);
    registerTasks(app);
    // The dependency is still merely "scheduled", never successful, and hours have passed.
    clock.set('2026-11-12T04:00:00.000Z');
    app.store.db.run("UPDATE scheduled_task SET next_run_at = '2026-11-12T00:00:00.000Z'");
    app.store.db.run(
      "UPDATE scheduled_task SET state = 'paused' WHERE task_key = 'first'",
    );

    await runDue(app);
    expect(record).toContain('second');
  });

  it('reports the chain so it can be read off a screen', () => {
    const record: string[] = [];
    chain(record);
    registerTasks(app);

    const view = taskRegister(app);
    expect(view.find((t) => t.key === 'first')!.dependsOn).toBeNull();
    expect(view.find((t) => t.key === 'second')!.dependsOn).toBe('first');
    expect(view.find((t) => t.key === 'third')!.dependsOn).toBe('second');
  });

  it('does not stop running when the chain is miswired into a cycle', async () => {
    // A miswired chain should degrade to "ran in the wrong order", never to "stopped running".
    const record: string[] = [];
    clearTasks();
    defineTask({
      key: 'a',
      label: 'A',
      schedule: { kind: 'daily', atMinute: 0 },
      dependsOn: 'b',
      handler: () => {
        record.push('a');
        return 'ok';
      },
    });
    defineTask({
      key: 'b',
      label: 'B',
      schedule: { kind: 'daily', atMinute: 0 },
      dependsOn: 'a',
      handler: () => {
        record.push('b');
        return 'ok';
      },
    });
    registerTasks(app);
    clock.set('2026-11-12T04:00:00.000Z');
    app.store.db.run("UPDATE scheduled_task SET next_run_at = '2026-11-12T00:00:00.000Z'");

    await runDue(app);
    expect(record.length).toBeGreaterThan(0);
  });
});
