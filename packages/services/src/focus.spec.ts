/**
 * Focus service tests.
 *
 * The engine is covered in the kernel. What matters here is the bookkeeping the promises rest
 * on: that a session times the work rather than the student, that unfinished work goes back to
 * the plan instead of being marked against anyone, that a held interruption is replayed rather
 * than lost, and that the measurements it produces eventually resize the plan — but not before
 * there is enough of them to justify it.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type IsoInstant, type Clock, type NodeId } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { ensureProfile, createInstitution, createTerm, createCourse, addTopic } from './setup.ts';
import { buildMission, completeTask } from './mission.ts';
import { recordAttempt } from './learning.ts';
import {
  startFocus,
  focusStatus,
  recordOverride,
  endFocus,
  paceCalibration,
  noteDuringFocus,
} from './focus.ts';

const START = instant('2026-10-20T09:00:00.000Z');

function movableClock(from: IsoInstant): Clock & { advance(minutes: number): void } {
  let at = Date.parse(from);
  return {
    now: () => instant(at),
    timeZone: () => 'UTC',
    today: () => calendarDate(new Date(at).toISOString().slice(0, 10)),
    advance(minutes: number) {
      at += minutes * 60_000;
    },
  };
}

let app: AtlasApp;
let clock: ReturnType<typeof movableClock>;
let courseId: string;
let nodeId: NodeId;

beforeEach(() => {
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

  ensureProfile(app, {
    displayName: 'Test Student',
    timeZone: 'UTC',
    dailyCapacityMin: 240,
    prepMinutes: 45,
    bufferMinutes: 10,
  });
  const inst = createInstitution(app, { name: 'Test University' });
  if (isErr(inst)) throw new Error(inst.error.message);
  const term = createTerm(app, inst.value, {
    name: 'Fall 2026',
    kind: 'fall',
    startsOn: calendarDate('2026-09-21'),
    endsOn: calendarDate('2027-01-15'),
    week1StartsOn: calendarDate('2026-09-21'),
  });
  if (isErr(term)) throw new Error(term.error.message);
  const course = createCourse(app, term.value, { title: 'Calculus I', priorityWeight: 1 });
  if (isErr(course)) throw new Error(course.error.message);
  courseId = course.value;

  const topic = addTopic(app, courseId, { title: 'Limits', weekNo: 1 });
  if (isErr(topic)) throw new Error(topic.error.message);
  nodeId = topic.value.nodeId;
});

afterEach(() => {
  app?.close();
});

/** A couple of real planned tasks to focus on. */
function plannedTasks(): string[] {
  const built = buildMission(app, true);
  if (isErr(built)) throw new Error(built.error.message);
  const ids = built.value.tasks.map((t) => t.id);
  if (ids.length === 0) throw new Error('the planner produced nothing to focus on');
  return ids;
}

const begin = (ids?: string[]) => {
  const r = startFocus(app, { taskIds: ids ?? plannedTasks(), blocked: ['phone'] });
  if (isErr(r)) throw new Error(r.error.message);
  return r.value;
};

describe('starting a session', () => {
  it('times the tasks it committed to', () => {
    const view = begin();

    expect(view.committed).toBeGreaterThan(0);
    expect(view.completed).toBe(0);
    expect(view.blocked).toEqual(['phone']);

    const task = app.store.repo('study_task').findById(view.tasks[0]!.id)!;
    expect(String(task.state)).toBe('active');
    expect(task.started_at).toBe(app.now);
  });

  it('carries the topic on each task, so it can open Study without a second lookup', () => {
    const view = begin();
    expect(view.tasks[0]!.nodeId).toBe(nodeId);
  });

  it('offers no countdown, and says why', () => {
    // §35: a timer would make the clock the goal, which is the thing the spec exists to stop.
    expect(begin().note).toMatch(/ends when the work does, not when a timer says so/);
  });

  it('refuses a second session while one is running', () => {
    const ids = plannedTasks();
    begin(ids);
    expect(isErr(startFocus(app, { taskIds: ids, blocked: [] }))).toBe(true);
  });

  it('refuses a session made entirely of finished work', () => {
    const ids = plannedTasks();
    for (const id of ids) completeTask(app, id);
    expect(isErr(startFocus(app, { taskIds: ids, blocked: [] }))).toBe(true);
  });

  it('refuses tasks that do not exist', () => {
    expect(isErr(startFocus(app, { taskIds: [crypto.randomUUID()], blocked: [] }))).toBe(true);
  });

  it('retires a session somebody left open overnight rather than being locked by it', () => {
    // Without this, one closed browser tab locks focus mode permanently: every attempt to start
    // is refused because a session is "running", and the only running thing is a shut window.
    const ids = plannedTasks();
    begin(ids);
    clock.advance(20 * 60);

    const next = startFocus(app, { taskIds: ids, blocked: [] });
    if (isErr(next)) throw new Error(next.error.message);

    expect(next.value.committed).toBe(ids.length);
    expect(app.store.repo('focus_session').count({ state: 'abandoned' })).toBe(1);
    expect(app.store.repo('focus_session').count({ state: 'active' })).toBe(1);
  });

  it('does not retire a session that is merely long', () => {
    const ids = plannedTasks();
    begin(ids);
    clock.advance(3 * 60);
    expect(isErr(startFocus(app, { taskIds: ids, blocked: [] }))).toBe(true);
  });
});

describe('while it runs', () => {
  it('records every break with the reason given, not just a count', () => {
    // Nine breaks that all say "phone" and nine that all say "stuck" are different findings,
    // and a counter cannot tell them apart.
    begin();
    // The Results are checked rather than fired and forgotten: a failed insert here is
    // invisible from the outside, and that is exactly how the first version lost every break.
    const first = recordOverride(app, { kind: 'distraction', reason: 'phone' });
    const second = recordOverride(app, { kind: 'stuck', reason: 'could not start question 3' });
    if (isErr(first)) throw new Error(first.error.message);
    if (isErr(second)) throw new Error(second.error.message);

    expect(focusStatus(app)!.overrides).toBe(2);
    const rows = app.store.repo('focus_override').findAll();
    expect(rows.map((r) => String(r.reason)).sort()).toEqual([
      'could not start question 3',
      'phone',
    ]);
  });

  it('will not record a break when nothing is running', () => {
    expect(isErr(recordOverride(app, { kind: 'other', reason: null }))).toBe(true);
  });

  it('holds what an attempt would have announced instead of interrupting', () => {
    // §45. Held, not suppressed: the item is stored and replayed, so protecting the session
    // never costs the student information.
    begin();
    const r = recordAttempt(app, {
      nodeId,
      mode: 'practice',
      level: 'intermediate',
      dimension: 'understanding',
      score: 1,
      finalAnswerCorrect: true,
      durationMs: 60_000,
      expectedMs: 60_000,
      confidence: 0.9,
    });
    if (isErr(r)) throw new Error(r.error.message);

    expect(r.value.xpAwarded).toBeGreaterThan(0);
    expect(focusStatus(app)!.heldCount).toBeGreaterThan(0);
  });

  it('announces nothing when no session is open', () => {
    noteDuringFocus(app, [{ kind: 'xp', text: '+10 XP', at: app.now }]);
    expect(app.store.repo('focus_session').count({})).toBe(0);
  });
});

describe('ending it', () => {
  it('scores what was finished, and does not score the clock', () => {
    const ids = plannedTasks();
    begin(ids);
    clock.advance(35);
    completeTask(app, ids[0]!);

    const r = endFocus(app);
    if (isErr(r)) throw new Error(r.error.message);

    expect(r.value.summary.completed).toBe(1);
    expect(r.value.summary.outcomePct).toBeCloseTo(1 / ids.length, 3);
    expect(r.value.summary.elapsedMinutes).toBe(35);
    expect(r.value.summary.rationale.summary).toMatch(/which is not the score/);
  });

  it('puts unfinished work back in the plan rather than marking it against anyone', () => {
    const ids = plannedTasks();
    begin(ids);
    endFocus(app);

    for (const id of ids) {
      expect(String(app.store.repo('study_task').findById(id)!.state)).toBe('planned');
    }
  });

  it('replays what it held back', () => {
    begin();
    noteDuringFocus(app, [{ kind: 'level', text: 'Level 3', at: app.now }]);

    const r = endFocus(app);
    if (isErr(r)) throw new Error(r.error.message);

    expect(r.value.held.map((h) => h.text)).toContain('Level 3');
    expect(r.value.summary.heldCount).toBe(1);
  });

  it('says the work is back in the plan when nothing got finished', () => {
    begin();
    const r = endFocus(app);
    if (isErr(r)) throw new Error(r.error.message);
    expect(r.value.note).toMatch(/has not been marked against you/);
  });

  it('will not end a session that is not running', () => {
    expect(isErr(endFocus(app))).toBe(true);
  });

  it('leaves nothing running afterwards', () => {
    begin();
    endFocus(app);
    expect(focusStatus(app)).toBeNull();
  });
});

describe('measuring how long the work really takes', () => {
  const workFor = (minutes: number) => {
    const ids = plannedTasks();
    begin(ids);
    clock.advance(minutes);
    for (const id of ids) completeTask(app, id);
    endFocus(app);
  };

  it('stamps the measured minutes on a task it timed', () => {
    const ids = plannedTasks();
    begin(ids);
    clock.advance(25);
    completeTask(app, ids[0]!);

    expect(Number(app.store.repo('study_task').findById(ids[0]!)!.actual_minutes)).toBe(25);
  });

  it('leaves a task finished too fast to time unmeasured rather than recording a zero', () => {
    // "Nobody timed this" and "this took no time" must stay distinguishable — a stored zero is
    // filtered out downstream anyway, and would then stop the task ever being measured.
    const ids = plannedTasks();
    begin(ids);
    completeTask(app, ids[0]!);

    expect(app.store.repo('study_task').findById(ids[0]!)!.actual_minutes).toBeNull();
  });

  it('measures nothing for work done outside a session', () => {
    // Guessing at untimed work would put noise into the one number that decides how big every
    // future day is.
    const ids = plannedTasks();
    completeTask(app, ids[0]!);

    expect(app.store.repo('study_task').findById(ids[0]!)!.actual_minutes).toBeNull();
    expect(paceCalibration(app).samples).toBe(0);
  });

  it('sizes days as written until there is enough evidence to do otherwise', () => {
    workFor(40);
    const early = paceCalibration(app);

    expect(early.measured).toBe(false);
    expect(early.factor).toBe(1);
  });

  it('eventually resizes the plan rather than the student', () => {
    // Ten sessions in which everything took twice as long as planned.
    for (let i = 0; i < 10; i++) {
      const ids = plannedTasks();
      const planned = ids.reduce(
        (sum, id) => sum + Number(app.store.repo('study_task').findById(id)!.est_minutes),
        0,
      );
      begin(ids);
      clock.advance(planned * 2);
      for (const id of ids) completeTask(app, id);
      endFocus(app);
      clock.advance(60);
    }

    const measured = paceCalibration(app);
    expect(measured.measured).toBe(true);
    expect(measured.factor).toBeGreaterThan(1);
    expect(measured.rationale.summary).toMatch(/it is the estimates that get fixed/);
  });

  it('ignores a task somebody walked away from', () => {
    // Started before lunch, ticked off the next morning: a record of leaving, not of pace.
    const ids = plannedTasks();
    begin(ids);
    clock.advance(20 * 60);
    completeTask(app, ids[0]!);
    endFocus(app);

    expect(paceCalibration(app).samples).toBe(0);
  });
});
