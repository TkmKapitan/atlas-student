/**
 * Achievement service tests.
 *
 * The engine is covered in the kernel. What matters here is the bookkeeping around it: that the
 * facts are read from the real data, that XP is paid once for earning and never for holding,
 * and that a lost achievement keeps its history rather than being deleted.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type NodeId, type IsoInstant, type Clock, type Dimension } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { ensureProfile, createInstitution, createTerm, createCourse, addTopic, addPrerequisite } from './setup.ts';
import { recordAttempt } from './learning.ts';
import { evaluateAchievements, gatherFacts, achievementFor } from './achievements.ts';

const START = instant('2026-10-19T09:00:00.000Z');
const DIMENSIONS: Dimension[] = ['recall', 'understanding', 'application', 'problem_solving', 'transfer', 'retention'];

function movableClock(from: IsoInstant): Clock & { advanceDays(n: number): void } {
  let at = Date.parse(from);
  return {
    now: () => instant(at),
    timeZone: () => 'UTC',
    today: () => calendarDate(new Date(at).toISOString().slice(0, 10)),
    advanceDays(n: number) {
      at += n * 86_400_000;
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
    dailyCapacityMin: 180,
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

function study(node: NodeId = nodeId, rounds = 8, score = 1): void {
  for (let i = 0; i < rounds; i++) {
    for (const dimension of DIMENSIONS) {
      const r = recordAttempt(app, {
        nodeId: node,
        mode: 'practice',
        level: 'intermediate',
        dimension,
        score,
        finalAnswerCorrect: score >= 0.999,
        durationMs: 60_000,
        expectedMs: 60_000,
        confidence: 0.9,
      });
      if (isErr(r)) throw new Error(r.error.message);
    }
  }
}

/** A day the student was asked for work and finished some of it. */
function completedDay(date: string, completed: number): void {
  app.store.db.run(
    `INSERT INTO daily_mission (id, mission_date, generated_at, state, target_outcomes,
       completed_outcomes, completion_pct, capacity_min, created_at, updated_at, version)
     VALUES (?, ?, ?, 'active', 3, ?, 1, 180, ?, ?, 1)`,
    [crypto.randomUUID(), date, app.now, completed, app.now, app.now],
  );
}

describe('the catalogue in the database', () => {
  it('seeds once and stays put', () => {
    evaluateAchievements(app);
    const first = app.store.repo('achievement').count({});
    evaluateAchievements(app);

    expect(first).toBeGreaterThan(10);
    expect(app.store.repo('achievement').count({})).toBe(first);
  });
});

describe('reading the facts off the real data', () => {
  it('counts what has actually been mastered', () => {
    expect(gatherFacts(app).masteredNodes).toBe(0);
    study();
    const facts = gatherFacts(app);

    expect(facts.masteredNodes).toBe(1);
    expect(facts.startedNodes).toBe(1);
    expect(facts.totalNodes).toBe(1);
  });

  it('does not call a topic unblocked when something unmet stands in front of it', () => {
    const base = addTopic(app, courseId, { title: 'Functions', weekNo: 1 });
    if (isErr(base)) throw new Error(base.error.message);
    const link = addPrerequisite(app, nodeId, base.value.nodeId);
    if (isErr(link)) throw new Error(link.error.message);

    study(nodeId, 2);
    expect(gatherFacts(app).unblockedNodes).toBe(0);

    study(base.value.nodeId);
    expect(gatherFacts(app).unblockedNodes).toBeGreaterThan(0);
  });

  it('reads the ladder, including a comeback only its history knows about', () => {
    // Falling and recovering leaves the current stage and the mastery figure looking exactly
    // like never having fallen, so this fact exists nowhere else.
    study(nodeId, 10);
    expect(gatherFacts(app).comebacks).toBe(0);

    study(nodeId, 1, 0.1); // two failures in a row drop a rung
    study(nodeId, 6); // and back up past where it fell from

    expect(gatherFacts(app).comebacks).toBeGreaterThan(0);
  });

  it('counts a run of finished days, and does not punish a day it never asked about', () => {
    // A term has weekends in it. Punishing a rest day would measure guilt rather than work.
    completedDay('2026-10-19', 2);
    completedDay('2026-10-18', 1);
    completedDay('2026-10-16', 3); // 17th has no mission at all
    expect(gatherFacts(app).studyStreakDays).toBe(3);
  });

  it('breaks the run on a day that was asked about and not done', () => {
    completedDay('2026-10-19', 1);
    completedDay('2026-10-18', 0);
    completedDay('2026-10-17', 5);
    expect(gatherFacts(app).studyStreakDays).toBe(1);
  });

  it('does not count practice as having sat a paper', () => {
    app.store.db.run(
      `INSERT INTO exam_session (id, course_id, mode, started_at, state, pct, created_at, updated_at, version)
       VALUES (?, ?, 'practice', ?, 'submitted', 0.9, ?, ?, 1)`,
      [crypto.randomUUID(), courseId, app.now, app.now, app.now],
    );
    expect(gatherFacts(app).examsSubmitted).toBe(0);
    expect(gatherFacts(app).bestExamPct).toBeNull();
  });
});

describe('earning and paying', () => {
  it('pays once for earning, and nothing for looking at the page again', () => {
    // Otherwise refreshing would be a source of income.
    study();
    const first = evaluateAchievements(app);
    expect(first.xpAwarded).toBeGreaterThan(0);
    expect(first.earned.length).toBeGreaterThan(0);

    const second = evaluateAchievements(app);
    expect(second.xpAwarded).toBe(0);
    expect(second.earned.length).toBe(first.earned.length);
  });

  it('writes the award to the XP ledger exactly once', () => {
    study();
    evaluateAchievements(app);
    evaluateAchievements(app);

    const rows = app.store.db.all(`SELECT amount FROM xp_ledger WHERE reason_kind = 'achievement'`) as {
      amount: number;
    }[];
    expect(rows).toHaveLength(1);
  });

  it('keeps the best value after an achievement is lost', () => {
    // A broken 47-day streak still records 47.
    for (let day = 0; day < 8; day++) {
      const date = new Date(Date.parse(START) - day * 86_400_000).toISOString().slice(0, 10);
      completedDay(date, 2);
    }
    const earned = evaluateAchievements(app);
    expect(earned.earned.some((a) => a.key === 'streak_7')).toBe(true);

    // A fortnight later, with nothing done since, the run is over.
    clock.advanceDays(14);
    completedDay(new Date(Date.parse(START) + 14 * 86_400_000).toISOString().slice(0, 10), 0);

    const after = evaluateAchievements(app);
    const streak = after.lost.find((a) => a.key === 'streak_7');

    expect(streak).toBeDefined();
    expect(streak!.bestValue).toBeGreaterThanOrEqual(8);
    expect(after.note).toMatch(/best still stands/i);
  });

  it('never deletes the history of a lost achievement', () => {
    for (let day = 0; day < 8; day++) {
      completedDay(new Date(Date.parse(START) - day * 86_400_000).toISOString().slice(0, 10), 2);
    }
    evaluateAchievements(app);
    const before = app.store.repo('achievement_state').count({});

    clock.advanceDays(14);
    completedDay(new Date(Date.parse(START) + 14 * 86_400_000).toISOString().slice(0, 10), 0);
    evaluateAchievements(app);

    expect(app.store.repo('achievement_state').count({})).toBe(before);
  });
});

describe('what it says', () => {
  it('says there is nothing to work towards before there are topics', () => {
    const bare = AtlasApp.open({
      dbPath: ':memory:',
      skipGuard: true,
      autoBackup: false,
      clock,
      registry: new ProviderRegistry(0),
    });
    if (isErr(bare)) throw new Error(bare.error.message);
    try {
      expect(evaluateAchievements(bare.value).note).toMatch(/Add some topics/i);
    } finally {
      bare.value.close();
    }
  });

  it('says what these measure, and it is not time spent', () => {
    expect(evaluateAchievements(app).note).toMatch(/not time you spent|rather than time you spent/i);
  });

  it('answers about one achievement by key', () => {
    const one = achievementFor(app, 'sat_a_paper');
    if (isErr(one)) throw new Error(one.error.message);
    expect(one.value.name).toBe('Sat one');

    expect(isErr(achievementFor(app, 'nonsense'))).toBe(true);
  });
});
