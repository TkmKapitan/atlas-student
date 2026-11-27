/**
 * Learning-method service tests.
 *
 * The behaviour worth guarding is the bookkeeping around the engine, and one thing in
 * particular: a trial is scored twice — provisionally when the study block ends, and properly a
 * week later when retention can be measured. Getting that wrong would count one study block as
 * two trials, which is the fastest way to turn a measurement into a fiction.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type NodeId, type IsoInstant, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { ensureProfile, createInstitution, createTerm, createCourse, addTopic } from './setup.ts';
import { recordAttempt } from './learning.ts';
import {
  ensureMethods,
  suggestMethod,
  startTrial,
  completeTrial,
  settleRetention,
  methodReport,
} from './methods.ts';

const START = instant('2026-10-19T09:00:00.000Z');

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
  const topic = addTopic(app, course.value, { title: 'Limits', weekNo: 1 });
  if (isErr(topic)) throw new Error(topic.error.message);
  nodeId = topic.value.nodeId;
});

afterEach(() => {
  app?.close();
});

/** A study block that actually moves mastery, through the ordinary attempt path. */
function study(score: number, times = 6): void {
  const dimensions = ['recall', 'understanding', 'application', 'problem_solving', 'transfer', 'retention'] as const;
  for (let i = 0; i < times; i++) {
    for (const dimension of dimensions) {
      const r = recordAttempt(app, {
        nodeId,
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

describe('the catalogue', () => {
  it('seeds once and stays put', () => {
    ensureMethods(app);
    const first = app.store.repo('learning_method').count({});
    ensureMethods(app);

    expect(first).toBe(10);
    expect(app.store.repo('learning_method').count({})).toBe(first);
  });
});

describe('what it suggests', () => {
  it('follows the literature and says so, before anything is measured', () => {
    const choice = suggestMethod(app, nodeId);
    if (isErr(choice)) throw new Error(choice.error.message);

    expect(choice.value.basis).toBe('default');
    expect(choice.value.expected).toBeNull();
    expect(choice.value.name).toBeTruthy();
    expect(choice.value.rationale.summary).toMatch(/rather than anything about you/i);
  });

  it('holds the same suggestion all day, and is free to change tomorrow', () => {
    const today = suggestMethod(app, nodeId);
    const again = suggestMethod(app, nodeId);
    if (isErr(today) || isErr(again)) throw new Error('suggestion failed');

    expect(again.value.method).toBe(today.value.method);
  });

  it('offers only methods that suit the material', () => {
    const choice = suggestMethod(app, nodeId);
    if (isErr(choice)) throw new Error(choice.error.message);
    // A topic accepts everything in the catalogue, so the ranking is the whole list.
    expect(choice.value.ranking).toHaveLength(10);
  });

  it('refuses a topic that does not exist', () => {
    expect(isErr(suggestMethod(app, '00000000-0000-0000-0000-000000000000'))).toBe(true);
  });
});

describe('running a trial', () => {
  it('records the mastery it started from', () => {
    study(0.3, 1);
    const trial = startTrial(app, { nodeId, method: 'feynman' });
    if (isErr(trial)) throw new Error(trial.error.message);

    expect(trial.value.preMastery).toBeGreaterThan(0);
    expect(trial.value.endedAt).toBeNull();
    // Three coarse bands, not the eight-rung ladder: a context finer than the evidence can
    // fill would never reach the threshold at all.
    expect(trial.value.context).toBe('topic:foundations');
  });

  it('allows only one open trial per topic', () => {
    // Two overlapping trials would each claim the same mastery change, and both methods would
    // be credited for one piece of work.
    const first = startTrial(app, { nodeId, method: 'feynman' });
    if (isErr(first)) throw new Error(first.error.message);

    const second = startTrial(app, { nodeId, method: 'interleaving' });
    expect(isErr(second)).toBe(true);
    if (isErr(second)) expect(second.error.kind).toBe('conflict');
  });

  it('scores the block when it closes, and folds it into the posterior', () => {
    const trial = startTrial(app, { nodeId, method: 'feynman' });
    if (isErr(trial)) throw new Error(trial.error.message);

    study(1);
    const done = completeTrial(app, trial.value.id);
    if (isErr(done)) throw new Error(done.error.message);

    expect(done.value.postMastery!).toBeGreaterThan(done.value.preMastery);
    expect(done.value.outcome!).toBeGreaterThan(0);
    // Retention is not known yet, and is left null rather than assumed.
    expect(done.value.retentionAt7d).toBeNull();

    const effectiveness = app.store.repo('method_effectiveness').findAll();
    expect(effectiveness).toHaveLength(1);
    expect(Number(effectiveness[0]!.trials)).toBe(1);
  });

  it('is idempotent on a second close', () => {
    const trial = startTrial(app, { nodeId, method: 'feynman' });
    if (isErr(trial)) throw new Error(trial.error.message);
    study(1);

    completeTrial(app, trial.value.id);
    completeTrial(app, trial.value.id);

    expect(Number(app.store.repo('method_effectiveness').findAll()[0]!.trials)).toBe(1);
  });

  it('refuses a trial that does not exist', () => {
    expect(isErr(completeTrial(app, '00000000-0000-0000-0000-000000000000'))).toBe(true);
  });
});

describe('the seven-day check', () => {
  it('does nothing until the week is up', () => {
    const trial = startTrial(app, { nodeId, method: 'feynman' });
    if (isErr(trial)) throw new Error(trial.error.message);
    study(1);
    completeTrial(app, trial.value.id);

    clock.advanceDays(3);
    expect(settleRetention(app)).toBe(0);
  });

  it('measures retention once the week is up, and re-scores the trial', () => {
    const trial = startTrial(app, { nodeId, method: 'feynman' });
    if (isErr(trial)) throw new Error(trial.error.message);
    study(1);
    const closed = completeTrial(app, trial.value.id);
    if (isErr(closed)) throw new Error(closed.error.message);

    clock.advanceDays(8);
    expect(settleRetention(app)).toBe(1);

    const row = app.store.repo('method_trial').findById(trial.value.id)!;
    const retention = Number(row.retention_at_7d);
    expect(row.retention_at_7d).not.toBeNull();

    // The provisional score was the gain alone. The corrected one mixes in what survived the
    // week, at the documented weighting — which can move it either way, and that is the point:
    // a method whose gains hold gets credit, and one whose gains evaporate loses it.
    const provisional = closed.value.outcome!;
    expect(Number(row.outcome_score)).toBeCloseTo(provisional * 0.6 + retention * 0.4, 3);
    expect(Number(row.outcome_score)).not.toBe(provisional);
  });

  it('does not count one study block as two trials', () => {
    // The provisional score is undone before the corrected one lands. Without that, every trial
    // would be counted twice and the evidence threshold would be reached in half the work.
    const trial = startTrial(app, { nodeId, method: 'feynman' });
    if (isErr(trial)) throw new Error(trial.error.message);
    study(1);
    completeTrial(app, trial.value.id);

    clock.advanceDays(8);
    settleRetention(app);
    settleRetention(app); // and again, to prove it does not keep re-applying

    expect(Number(app.store.repo('method_effectiveness').findAll()[0]!.trials)).toBe(1);
  });

  it('settles on its own when something asks about effectiveness', () => {
    const trial = startTrial(app, { nodeId, method: 'feynman' });
    if (isErr(trial)) throw new Error(trial.error.message);
    study(1);
    completeTrial(app, trial.value.id);

    clock.advanceDays(8);
    methodReport(app);

    expect(app.store.repo('method_trial').findById(trial.value.id)!.retention_at_7d).not.toBeNull();
  });
});

describe('what it will say about the student', () => {
  it('says nothing at all before there is anything to say', () => {
    expect(methodReport(app).note).toMatch(/Nothing measured yet/i);
    expect(methodReport(app).totalTrials).toBe(0);
  });

  it('admits a handful of trials is not personalisation', () => {
    runTrials('feynman', 2);
    const report = methodReport(app);

    expect(report.totalTrials).toBe(2);
    expect(report.measuredContexts).toBe(0);
    expect(report.note).toMatch(/not yet enough/i);
    expect(report.rows.every((r) => !r.measured)).toBe(true);
  });

  it('only claims to know once the threshold is passed', () => {
    runTrials('feynman', 6);
    const report = methodReport(app);

    expect(report.rows[0]!.trials).toBeGreaterThanOrEqual(5);
    expect(report.rows[0]!.measured).toBe(true);
    expect(report.measuredContexts).toBe(1);
    expect(report.note).toMatch(/worth acting on/i);
  });

  it('keeps evidence separate once the material gets harder', () => {
    // A method that works on foundations has not been shown to work on advanced material, and
    // the context key is what stops the first claim standing in for the second.
    runTrials('feynman', 2);
    study(1, 12);
    runTrials('feynman', 2);

    const contexts = new Set(methodReport(app).rows.map((r) => r.context));
    expect(contexts.size).toBeGreaterThan(1);
  });

  it('reports the plain averages beside the posterior, for a human to read', () => {
    runTrials('feynman', 3);
    const row = methodReport(app).rows[0]!;

    expect(row.expected).toBeGreaterThan(0);
    expect(row.interval[0]).toBeLessThanOrEqual(row.expected);
    expect(row.interval[1]).toBeGreaterThanOrEqual(row.expected);
    expect(row.name).toBe('Feynman technique');
  });
});

/**
 * Open, study, and close a trial `n` times, moving the clock so each one is separate.
 *
 * The default score is modest on purpose. Studying perfectly pushes mastery across a band
 * boundary within two trials, and the evidence would then be spread over two contexts — real
 * behaviour, and not what these particular cases are about.
 */
function runTrials(method: 'feynman' | 'interleaving', n: number, score = 0.3): void {
  for (let i = 0; i < n; i++) {
    const trial = startTrial(app, { nodeId, method });
    if (isErr(trial)) throw new Error(trial.error.message);
    study(score, 1);
    const done = completeTrial(app, trial.value.id);
    if (isErr(done)) throw new Error(done.error.message);
    clock.advanceDays(1);
  }
}
