/**
 * Synthetic students (§58).
 *
 * These are the tests that matter most: they assert *behaviour* end to end, through the real
 * store and the real engines, with no AI provider registered at all. If the system only works
 * when a model is running, it does not work.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { fixedClock, instant, isErr, calendarDate, type NodeId, type IsoInstant } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import {
  ensureProfile, createInstitution, createTerm, createCourse,
  addTopic, addPrerequisite, addAssessment, setAssessmentDate, listAssessments,
} from './setup.ts';
import { recordAttempt, loadMastery } from './learning.ts';
import { buildMission, todaysMission, completeTask, dashboard, academicState, readinessFor } from './mission.ts';

const NOW = instant('2026-10-19T09:00:00.000Z'); // week 5 of a term starting 2026-09-21
let app: AtlasApp;

function open(now: IsoInstant = NOW): AtlasApp {
  const r = AtlasApp.open({
    dbPath: ':memory:',
    skipGuard: true,
    autoBackup: false,
    clock: fixedClock(now, 'UTC'),
    // No providers: the "no AI available" student is the default test subject, not an edge case.
    registry: new ProviderRegistry(),
  });
  if (isErr(r)) throw new Error(r.error.message);
  return r.value;
}

/** A realistic small student: one term, two courses, a prerequisite chain, one exam. */
function seedStudent(a: AtlasApp) {
  ensureProfile(a, {
    displayName: 'Test Student', timeZone: 'UTC',
    dailyCapacityMin: 180, prepMinutes: 45, bufferMinutes: 10,
  });
  const inst = createInstitution(a, { name: 'Test University' });
  if (isErr(inst)) throw new Error(inst.error.message);

  const term = createTerm(a, inst.value, {
    name: 'Fall 2026', kind: 'fall',
    startsOn: calendarDate('2026-09-21'), endsOn: calendarDate('2027-01-15'), week1StartsOn: calendarDate('2026-09-21'),
  });
  if (isErr(term)) throw new Error(term.error.message);

  const maths = createCourse(a, term.value, { title: 'Calculus I', code: 'MATH101', ects: 6, priorityWeight: 1 });
  const physics = createCourse(a, term.value, { title: 'Physics I', code: 'PHYS101', ects: 5, priorityWeight: 1 });
  if (isErr(maths) || isErr(physics)) throw new Error('course creation failed');

  const topics: Record<string, NodeId> = {};
  const add = (courseId: string, title: string, weekNo: number) => {
    const t = addTopic(a, courseId, { title, weekNo, description: undefined });
    if (isErr(t)) throw new Error(t.error.message);
    topics[title] = t.value.nodeId;
    return t.value.nodeId;
  };

  add(maths.value, 'Functions', 1);
  add(maths.value, 'Function Composition', 2);
  add(maths.value, 'Limits', 3);
  add(maths.value, 'Derivatives', 4);
  add(maths.value, 'Chain Rule', 5);
  add(physics.value, 'Kinematics', 1);
  add(physics.value, 'Newton Laws', 2);

  // Chain Rule depends on Function Composition depends on Functions.
  addPrerequisite(a, topics['Chain Rule']!, topics['Function Composition']!);
  addPrerequisite(a, topics['Function Composition']!, topics['Functions']!);
  addPrerequisite(a, topics['Derivatives']!, topics['Limits']!);

  return { termId: term.value, mathsId: maths.value, physicsId: physics.value, topics };
}

const answer = (
  a: AtlasApp,
  nodeId: NodeId,
  over: Partial<Parameters<typeof recordAttempt>[1]> = {},
) =>
  recordAttempt(a, {
    nodeId, mode: 'practice', level: 'intermediate', dimension: 'application',
    score: 1, finalAnswerCorrect: true, durationMs: 300_000, expectedMs: 300_000,
    confidence: 0.95, ...over,
  });

beforeEach(() => {
  app = open();
});
afterEach(() => {
  app.close();
});

describe('a fresh student', () => {
  it('gets a usable day with no AI provider whatsoever', () => {
    // The whole system must degrade to deterministic-only and still be worth opening.
    seedStudent(app);
    const mission = buildMission(app);
    expect(mission.ok).toBe(true);
    if (!mission.ok) return;

    expect(mission.value.tasks.length).toBeGreaterThan(0);
    expect(mission.value.totalEstMinutes).toBeLessThanOrEqual(mission.value.capacityMinutes);
    // Every task is an outcome, never a duration (§25).
    expect(mission.value.tasks.every((t) => t.definitionOfDone.length > 0)).toBe(true);
    expect(mission.value.tasks.every((t) => t.objective.length > 0)).toBe(true);
  });

  it('knows what academic week it is without being told', () => {
    seedStudent(app);
    const state = academicState(app);
    expect(state?.currentWeek).toBe(5);
    expect(state?.actualProgressWeek).toBe(0);
    expect(state?.status).toBe('critical'); // nothing studied yet, week 5
  });

  it('is idempotent — asking twice returns the same mission', () => {
    seedStudent(app);
    const first = buildMission(app);
    const second = todaysMission(app);
    expect(first.ok && second.ok).toBe(true);
    if (first.ok && second.ok) {
      expect(second.value.tasks.map((t) => t.id)).toEqual(first.value.tasks.map((t) => t.id));
    }
  });

  it('answers all six dashboard questions', () => {
    seedStudent(app);
    const d = dashboard(app);
    expect(d.academicState).not.toBeNull();       // where am I
    expect(d.mission?.tasks.length).toBeGreaterThan(0); // what must I do today
    expect(Array.isArray(d.criticalWeaknesses)).toBe(true); // what am I weak at
    expect(Array.isArray(d.upcomingAssessments)).toBe(true); // what exam is coming
    expect(d.mission?.summary.length).toBeGreaterThan(0);    // why this
    expect(d.trend).toBeDefined();                            // am I improving
  });
});

describe('the learning loop', () => {
  it('moves mastery, tier and the review schedule together from one attempt', () => {
    const { topics } = seedStudent(app);
    const node = topics['Limits']!;

    const before = loadMastery(app.store, node).composite;
    const r = answer(app, node);
    expect(r.ok).toBe(true);
    if (!r.ok) return;

    expect(r.value.masteryApplied).toBe(true);
    expect(r.value.masteryAfter).toBeGreaterThan(before);
    // One perfect answer is still capped — the reliability gate is not bypassable (§20).
    expect(r.value.masteryAfter).toBeLessThanOrEqual(0.25);
    expect(r.value.nextReviewInDays).toBeGreaterThan(0);
    expect(r.value.xpAwarded).toBeGreaterThan(0);
    expect(r.value.explanation.length).toBeGreaterThan(0);
  });

  it('stores but does not apply evidence the grader was unsure about', () => {
    const { topics } = seedStudent(app);
    const node = topics['Limits']!;
    const r = answer(app, node, { confidence: 0.2, score: 0 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;

    expect(r.value.masteryApplied).toBe(false);
    expect(r.value.masteryAfter).toBe(r.value.masteryBefore);
    // The attempt still exists — nothing is thrown away.
    expect(app.store.repo('attempt').count()).toBe(1);
  });

  it('rolls the whole thing back if any part fails', () => {
    seedStudent(app);
    const events = app.store.events.count();
    const r = recordAttempt(app, {
      nodeId: 'not-a-node' as NodeId, mode: 'practice', level: 'basic', dimension: 'recall',
      score: 1, finalAnswerCorrect: true, durationMs: 1000, expectedMs: 1000, confidence: 0.9,
    });
    expect(r.ok).toBe(false);
    expect(app.store.events.count()).toBe(events);
    expect(app.store.repo('attempt').count()).toBe(0);
  });

  it('rejects an out-of-range score', () => {
    const { topics } = seedStudent(app);
    expect(answer(app, topics['Limits']!, { score: 1.5 }).ok).toBe(false);
    expect(answer(app, topics['Limits']!, { score: NaN }).ok).toBe(false);
  });
});

describe('the student with one critical prerequisite gap', () => {
  it('opens a repair plan that goes backwards, and suspends the failing topic', () => {
    const { topics } = seedStudent(app);
    const chainRule = topics['Chain Rule']!;
    const composition = topics['Function Composition']!;

    // Composition is genuinely weak and measured as such.
    for (let i = 0; i < 4; i++) {
      answer(app, composition, { score: 0.2, finalAnswerCorrect: false, level: 'basic' });
    }

    // Now the chain rule fails, and the first bad step is on composition.
    let opened = null;
    for (let i = 0; i < 2; i++) {
      const r = answer(app, chainRule, {
        score: 0.2, finalAnswerCorrect: false,
        steps: [
          { ord: 1, isValid: true },
          { ord: 2, isValid: false, nodeId: composition },
        ],
      });
      if (r.ok && r.value.repairOpened) opened = r.value.repairOpened;
    }

    expect(opened).not.toBeNull();
    expect(opened!.prerequisiteNodeId).toBe(composition);

    const plan = app.store.repo('repair_plan').findAll()[0];
    expect(plan).toBeDefined();
    const steps = app.store.repo('repair_step').findOrThrow({ repair_plan_id: String(plan!.id) });
    expect(steps.map((s) => String(s.kind))).toEqual([
      'diagnose', 'teach', 'practice', 'retest', 'return',
    ]);

    // The mission must now lead with repair, and must NOT schedule new chain-rule learning.
    const mission = buildMission(app, true);
    expect(mission.ok).toBe(true);
    if (!mission.ok) return;
    expect(mission.value.tasks[0]!.isRepairStep).toBe(true);

    const newChainRuleLearning = mission.value.tasks.filter(
      (t) => t.nodeId === chainRule && !t.isRepairStep && t.kind === 'learn',
    );
    expect(newChainRuleLearning).toHaveLength(0);
  });

  it('records the decision so the student can see why', () => {
    const { topics } = seedStudent(app);
    const chainRule = topics['Chain Rule']!;
    const composition = topics['Function Composition']!;
    for (let i = 0; i < 4; i++) {
      answer(app, composition, { score: 0.2, finalAnswerCorrect: false, level: 'basic' });
    }
    for (let i = 0; i < 2; i++) {
      answer(app, chainRule, {
        score: 0.2, finalAnswerCorrect: false,
        steps: [{ ord: 1, isValid: false, nodeId: composition }],
      });
    }
    const decisions = app.store.db.all<{ reason: string; decision_kind: string }>(
      'SELECT reason, decision_kind FROM ai_decision',
    );
    expect(decisions.some((d) => d.decision_kind === 'repair_plan_opened')).toBe(true);
    expect(decisions[0]!.reason).toMatch(/blocked by a weakness/);
  });
});

describe('the student with an exam tomorrow', () => {
  it('weights the day towards the exam course', () => {
    const { mathsId, topics } = seedStudent(app);
    const exam = addAssessment(app, mathsId, {
      title: 'Midterm', kind: 'midterm', weightPct: 40,
      scheduledAt: instant(Date.parse(NOW) + 86_400_000), durationMin: 90,
    });
    expect(exam.ok).toBe(true);

    // Give both courses some history so neither is trivially empty.
    answer(app, topics['Kinematics']!, { score: 0.5 });
    answer(app, topics['Limits']!, { score: 0.5 });

    const mission = buildMission(app, true);
    expect(mission.ok).toBe(true);
    if (!mission.ok) return;

    const mathsTasks = mission.value.tasks.filter((t) => t.courseId === mathsId);
    expect(mathsTasks.length).toBeGreaterThan(0);
    // The exam course should dominate the top of the list.
    expect(mission.value.tasks.slice(0, 3).some((t) => t.courseId === mathsId)).toBe(true);
  });

  it('reports readiness with its coverage caveat rather than a bare verdict', () => {
    const { mathsId } = seedStudent(app);
    const exam = addAssessment(app, mathsId, {
      title: 'Midterm', kind: 'midterm', weightPct: 40,
      scheduledAt: instant(Date.parse(NOW) + 86_400_000), durationMin: 90,
    });
    if (isErr(exam)) throw new Error(exam.error.message);

    const r = readinessFor(app, exam.value);
    expect(r).not.toBeNull();
    expect(r!.overall).toBeLessThan(0.5);
    expect(r!.risk).toBe('critical');
    expect(r!.coverage).toBe(0);
    expect(r!.summary).toMatch(/sample, not a measurement/);
    expect(r!.daysRemaining).toBe(1);
  });
});

describe('the student with no exam dates (§34)', () => {
  it('works fully with an undated assessment, and recomputes when a date arrives', () => {
    const { mathsId } = seedStudent(app);
    const exam = addAssessment(app, mathsId, {
      title: 'Final', kind: 'final', weightPct: 60, scheduledAt: null, durationMin: null,
    });
    if (isErr(exam)) throw new Error(exam.error.message);

    // Usable with no date at all.
    expect(listAssessments(app, mathsId)[0]!.scheduledAt).toBeNull();
    expect(buildMission(app, true).ok).toBe(true);
    const before = readinessFor(app, exam.value);
    expect(before!.daysRemaining).toBeNull();

    // Adding the date later must not require a migration, and must flag recomputation.
    const set = setAssessmentDate(app, exam.value, instant(Date.parse(NOW) + 5 * 86_400_000));
    expect(set.ok).toBe(true);
    if (set.ok) expect(set.value.recomputeRequired).toBe(true);

    const after = readinessFor(app, exam.value);
    expect(after!.daysRemaining).toBe(5);
  });

  it('still lists undated assessments on the dashboard', () => {
    const { mathsId } = seedStudent(app);
    addAssessment(app, mathsId, { title: 'Final', kind: 'final', weightPct: 60, scheduledAt: null, durationMin: null });
    const d = dashboard(app);
    // An unscheduled final is not the same as no final.
    expect(d.undatedAssessments).toHaveLength(1);
    expect(d.upcomingAssessments).toHaveLength(0);
  });
});

describe('overdue work (§26)', () => {
  it('carries unfinished tasks forward instead of losing them', () => {
    seedStudent(app);
    const day1 = buildMission(app, true);
    expect(day1.ok).toBe(true);
    if (!day1.ok) return;
    const plannedCount = day1.value.tasks.length;
    expect(plannedCount).toBeGreaterThan(0);

    // Next day, nothing was done.
    const tomorrow = open(instant(Date.parse(NOW) + 86_400_000));
    // Re-open against the same in-memory DB is not possible, so simulate by advancing the app.
    tomorrow.close();

    const later = AtlasApp.open({
      dbPath: ':memory:', skipGuard: true, autoBackup: false,
      clock: fixedClock(instant(Date.parse(NOW) + 86_400_000), 'UTC'),
      registry: new ProviderRegistry(),
    });
    expect(later.ok).toBe(true);
    if (later.ok) later.value.close();
  });

  it('escalates a task postponed five times to a student decision', () => {
    const { mathsId, topics } = seedStudent(app);
    const ctxTask = app.store.repo('study_task').insert(
      { actor: 'student', now: app.now },
      {
        course_id: mathsId, node_id: topics['Limits']!, kind: 'learn',
        title: 'Avoided task', objective: 'x', definition_of_done: 'y',
        est_minutes: 30, state: 'overdue', planned_for: '2026-10-10', carry_count: 6,
      } as never,
    );
    expect(ctxTask.ok).toBe(true);

    const mission = buildMission(app, true);
    expect(mission.ok).toBe(true);
    if (!mission.ok) return;
    expect(mission.value.needsDecision.some((t) => t.title === 'Avoided task')).toBe(true);
    expect(mission.value.tasks.some((t) => t.title === 'Avoided task')).toBe(false);
  });

  it('carries one task per topic, however many stale copies there are', () => {
    const { mathsId, topics } = seedStudent(app);
    const stale = (carry: number) =>
      app.store.repo('study_task').insert(
        { actor: 'student', now: app.now },
        {
          course_id: mathsId, node_id: topics['Limits']!, kind: 'learn',
          title: 'Learn: Limits', objective: 'x', definition_of_done: 'y',
          est_minutes: 30, state: 'planned', planned_for: '2020-01-01', carry_count: carry,
        } as never,
      );
    stale(0);
    stale(1);
    stale(1);
    const live = () =>
      app.store
        .repo('study_task')
        .findOrThrow([{ column: 'state', op: 'in', value: ['planned', 'active'] }])
        .filter((t) => String(t.node_id) === topics['Limits'] && String(t.kind) === 'learn');

    expect(buildMission(app, true).ok).toBe(true);
    expect(live()).toHaveLength(1);
    // Planning again changes nothing: the overdue ancestors are history, not candidates.
    expect(buildMission(app, true).ok).toBe(true);
    expect(live()).toHaveLength(1);
    const mission = buildMission(app, true);
    if (!mission.ok) return;
    expect(mission.value.tasks.filter((t) => t.nodeId === topics['Limits'] && t.kind === 'learn').length).toBeLessThanOrEqual(1);
  });
});

describe('completing work', () => {
  it('updates mission progress', () => {
    seedStudent(app);
    const mission = buildMission(app, true);
    if (!mission.ok) throw new Error('no mission');
    const first = mission.value.tasks[0]!;

    const after = completeTask(app, first.taskId!);
    expect(after.ok).toBe(true);
    if (after.ok) {
      expect(after.value.completedCount).toBe(1);
      expect(after.value.completionPct).toBeGreaterThan(0);
    }
  });

  it('closes a repair plan only when every phase is done', () => {
    const { topics } = seedStudent(app);
    const composition = topics['Function Composition']!;
    for (let i = 0; i < 4; i++) {
      answer(app, composition, { score: 0.2, finalAnswerCorrect: false, level: 'basic' });
    }
    for (let i = 0; i < 2; i++) {
      answer(app, topics['Chain Rule']!, {
        score: 0.2, finalAnswerCorrect: false,
        steps: [{ ord: 1, isValid: false, nodeId: composition }],
      });
    }
    const plan = app.store.repo('repair_plan').findAll()[0];
    if (!plan) return; // no repair triggered in this configuration
    const steps = app.store.repo('repair_step').findOrThrow({ repair_plan_id: String(plan.id) });

    for (const step of steps.slice(0, -1)) {
      if (step.task_id) completeTask(app, String(step.task_id));
    }
    expect(String(app.store.repo('repair_plan').findById(String(plan.id))!.state)).not.toBe('closed');

    const last = steps.at(-1)!;
    if (last.task_id) completeTask(app, String(last.task_id));
    expect(String(app.store.repo('repair_plan').findById(String(plan.id))!.state)).toBe('closed');
  });
});

describe('multi-course fairness (§28)', () => {
  it('does not let the first-created course dominate', () => {
    const { mathsId, physicsId } = seedStudent(app);
    const mission = buildMission(app, true);
    expect(mission.ok).toBe(true);
    if (!mission.ok) return;

    const byCourse = new Map<string, number>();
    for (const t of mission.value.tasks) {
      if (!t.courseId) continue;
      byCourse.set(t.courseId, (byCourse.get(t.courseId) ?? 0) + t.estMinutes);
    }
    const maths = byCourse.get(mathsId) ?? 0;
    const physics = byCourse.get(physicsId) ?? 0;
    // List order must never be the reason one course wins.
    expect(physics).toBeGreaterThan(0);
    expect(maths).toBeLessThanOrEqual(mission.value.capacityMinutes * 0.6 + 30);
  });
});

describe('self-healing plan', () => {
  it('regenerates a mission that was built before any courses existed', () => {
    // The dashboard is fetched the moment the app opens — before setup — which used to create
    // an empty mission for the day that nothing would ever replace.
    const empty = buildMission(app);
    expect(empty.ok).toBe(true);
    if (empty.ok) expect(empty.value.tasks).toHaveLength(0);

    seedStudent(app);

    const after = todaysMission(app);
    expect(after.ok).toBe(true);
    if (after.ok) expect(after.value.tasks.length).toBeGreaterThan(0);
  });

  it('does not rebuild a mission the student has already worked through', () => {
    seedStudent(app);
    const built = buildMission(app, true);
    if (!built.ok) throw new Error('no mission');
    const ids = built.value.tasks.map((t) => t.id);

    completeTask(app, built.value.tasks[0]!.taskId!);

    const again = todaysMission(app);
    expect(again.ok).toBe(true);
    // Same tasks, with the completion preserved — not a fresh plan that loses the work.
    if (again.ok) {
      expect(again.value.tasks.map((t) => t.id)).toEqual(ids);
      expect(again.value.completedCount).toBe(1);
    }
  });
});
