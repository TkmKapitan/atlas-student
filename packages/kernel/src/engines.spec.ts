import { describe, it, expect } from 'vitest';
import { instant, asId, calendarDate, type NodeId, type CourseId, type IsoInstant } from '@atlas/contracts';
import { analyseAttempt, calibration, type AttemptFacts, type GraphFacts } from './error-analysis.ts';
import { evaluateTrigger, buildRepairPlan, practiceComplete, type RepairContext } from './repair.ts';
import { buildDailyMission, scoreCandidate, decideCarry, type Candidate } from './planner.ts';
import { computeReadiness, decideStage, type TopicReadinessInput } from './readiness.ts';
import { awardXp, levelFor, xpForLevel, advanceStreak, type StreakState } from './xp.ts';

const N = (n: number) => asId<'NodeId'>(`00000000-0000-7000-8000-${String(n).padStart(12, '0')}`) as NodeId;
const C = (n: number) => asId<'CourseId'>(`00000000-0000-7000-9000-${String(n).padStart(12, '0')}`) as CourseId;
const T0 = instant('2026-09-04T09:00:00.000Z');
const at = (d: number): IsoInstant => instant(Date.parse(T0) + d * 86_400_000) as IsoInstant;

// --- error analysis ----------------------------------------------------------

const attempt = (over: Partial<AttemptFacts> = {}): AttemptFacts => ({
  targetNodeId: N(1),
  level: 'intermediate',
  mode: 'practice',
  steps: [
    { ord: 1, isValid: true },
    { ord: 2, isValid: true },
    { ord: 3, isValid: true },
  ],
  durationMs: 300_000,
  expectedMs: 300_000,
  score: 1,
  finalAnswerCorrect: true,
  observedAt: T0,
  ...over,
});

const graph = (over: Partial<GraphFacts> = {}): GraphFacts => ({
  prerequisites: new Set([N(2), N(3)]),
  mastery: new Map([
    [N(1), 0.5],
    [N(2), 0.9],
    [N(3), 0.9],
  ]),
  ...over,
});

describe('error engine — first invalid step, not the wrong answer', () => {
  it('diagnoses a prerequisite gap and names the prerequisite', () => {
    // The highest-value diagnosis: it redirects the entire study plan.
    const a = analyseAttempt(
      attempt({
        score: 0.2,
        finalAnswerCorrect: false,
        steps: [
          { ord: 1, isValid: true },
          { ord: 2, isValid: false, nodeId: N(2) },
          { ord: 3, isValid: null },
        ],
      }),
      graph({ mastery: new Map([[N(1), 0.5], [N(2), 0.3], [N(3), 0.9]]) }),
    );
    expect(a.errorType).toBe('prerequisite_gap');
    expect(a.prerequisiteNodeId).toBe(N(2));
    expect(a.firstWrongStep).toBe(2);
    expect(a.severity).toBe('critical');
    expect(a.rationale.summary).toMatch(/prerequisite/);
  });

  it('does not blame a prerequisite the student actually knows', () => {
    const a = analyseAttempt(
      attempt({
        score: 0.3,
        finalAnswerCorrect: false,
        steps: [{ ord: 1, isValid: false, nodeId: N(2) }],
      }),
      graph(), // N(2) mastery is 0.9
    );
    expect(a.errorType).not.toBe('prerequisite_gap');
  });

  it('separates a calculation slip from a careless one by timing', () => {
    const base = { score: 0.6, finalAnswerCorrect: false };
    const slow = analyseAttempt(attempt({ ...base, durationMs: 300_000 }), graph());
    const fast = analyseAttempt(attempt({ ...base, durationMs: 60_000 }), graph());
    expect(slow.errorType).toBe('calculation');
    expect(fast.errorType).toBe('careless');
    // Both are minor: the method held in each case.
    expect(slow.severity).toBe('minor');
  });

  it('flags a correct-but-far-too-slow exam answer', () => {
    // An exam has a clock; a correct answer that would not have finished is a real finding.
    const a = analyseAttempt(
      attempt({ mode: 'exam', durationMs: 900_000, expectedMs: 300_000 }),
      graph(),
    );
    expect(a.errorType).toBe('time_pressure');
    expect(a.underTimePressure).toBe(true);
  });

  it('says "unknown" rather than inventing a cause', () => {
    const a = analyseAttempt(
      attempt({
        score: 0.1,
        finalAnswerCorrect: false,
        steps: [{ ord: 1, isValid: null }, { ord: 2, isValid: null }],
      }),
      graph(),
    );
    expect(a.errorType).toBe('unknown');
    expect(a.confidence).toBeLessThan(0.4);
    // Low deterministic confidence is exactly when an AI pass is worth paying for.
    expect(a.needsInterpretation).toBe(true);
  });

  it('does not request AI interpretation for an obvious slip', () => {
    const a = analyseAttempt(
      attempt({ score: 0.6, finalAnswerCorrect: false, durationMs: 30_000 }),
      graph(),
    );
    expect(a.errorType).toBe('careless');
    expect(a.needsInterpretation).toBe(false);
  });

  it('detects transfer failure when the topic is solid in familiar framing', () => {
    const a = analyseAttempt(
      attempt({
        level: 'transfer',
        score: 0.3,
        finalAnswerCorrect: false,
        steps: [{ ord: 1, isValid: false }],
      }),
      graph({ masteredInFamiliarFraming: true }),
    );
    expect(a.errorType).toBe('transfer_failure');
  });

  it('treats a clean correct answer as a non-event', () => {
    const a = analyseAttempt(attempt(), graph());
    expect(a.errorType).toBe('unknown');
    expect(a.confidence).toBe(0);
    expect(a.needsInterpretation).toBe(true);
  });
});

describe('confidence calibration', () => {
  it('refuses to judge on too little data', () => {
    expect(calibration([{ selfConfidence: 1, score: 0 }]).label).toBe('insufficient_data');
  });

  it('detects overconfidence and counts confidently-wrong attempts', () => {
    const c = calibration(
      Array.from({ length: 8 }, () => ({ selfConfidence: 0.95, score: 0.3 })),
    );
    expect(c.label).toBe('overconfident');
    expect(c.bias).toBeGreaterThan(0.15);
    // The most dangerous category going into an exam.
    expect(c.confidentlyWrong).toBe(8);
  });

  it('recognises good calibration', () => {
    const c = calibration(Array.from({ length: 8 }, () => ({ selfConfidence: 0.7, score: 0.72 })));
    expect(c.label).toBe('well_calibrated');
  });
});

// --- repair ------------------------------------------------------------------

const repairCtx = (over: Partial<RepairContext> = {}): RepairContext => ({
  mastery: new Map([[N(1), 0.4], [N(2), 0.3], [N(3), 0.9]]),
  evidence: new Map([[N(1), 6], [N(2), 5], [N(3), 8]]),
  prerequisitesOf: (n) => (n === N(1) ? [N(2), N(3)] : []),
  openPlans: new Set(),
  now: T0,
  ...over,
});

describe('repair engine — going backwards on purpose', () => {
  it('does not treat a single careless slip as a foundations crisis', () => {
    const t = evaluateTrigger(
      N(1),
      [{ nodeId: N(1), errorType: 'careless', severity: 'minor', at: T0 }],
      repairCtx(),
    );
    expect(t.shouldRepair).toBe(false);
  });

  it('triggers on a repeated error when a prerequisite is weak', () => {
    const t = evaluateTrigger(
      N(1),
      [
        { nodeId: N(1), errorType: 'conceptual', severity: 'moderate', at: at(-1) },
        { nodeId: N(1), errorType: 'conceptual', severity: 'moderate', at: T0 },
      ],
      repairCtx(),
    );
    expect(t.shouldRepair).toBe(true);
    expect(t.prerequisiteNodeId).toBe(N(2));
  });

  it('does not count two different one-off slips as a pattern', () => {
    const t = evaluateTrigger(
      N(1),
      [
        { nodeId: N(1), errorType: 'conceptual', severity: 'moderate', at: at(-1) },
        { nodeId: N(1), errorType: 'calculation', severity: 'minor', at: T0 },
      ],
      repairCtx(),
    );
    expect(t.shouldRepair).toBe(false);
  });

  it('ignores errors outside the window', () => {
    const t = evaluateTrigger(
      N(1),
      [
        { nodeId: N(1), errorType: 'conceptual', severity: 'moderate', at: at(-40) },
        { nodeId: N(1), errorType: 'conceptual', severity: 'moderate', at: at(-30) },
      ],
      repairCtx(),
    );
    expect(t.shouldRepair).toBe(false);
  });

  it('triggers immediately on a severe prerequisite gap', () => {
    const t = evaluateTrigger(
      N(1),
      [{ nodeId: N(1), errorType: 'prerequisite_gap', severity: 'critical', at: T0 }],
      repairCtx(),
    );
    expect(t.shouldRepair).toBe(true);
  });

  it('will not repair a topic whose prerequisites are all solid', () => {
    const t = evaluateTrigger(
      N(1),
      [
        { nodeId: N(1), errorType: 'conceptual', severity: 'moderate', at: at(-1) },
        { nodeId: N(1), errorType: 'conceptual', severity: 'moderate', at: T0 },
      ],
      repairCtx({ mastery: new Map([[N(1), 0.4], [N(2), 0.95], [N(3), 0.95]]) }),
    );
    expect(t.shouldRepair).toBe(false);
    expect(t.reason).toMatch(/prerequisites are solid/);
  });

  it('ignores an untested prerequisite — unknown is not broken', () => {
    const t = evaluateTrigger(
      N(1),
      [{ nodeId: N(1), errorType: 'prerequisite_gap', severity: 'critical', at: T0 }],
      repairCtx({ evidence: new Map([[N(1), 6], [N(2), 0], [N(3), 0]]) }),
    );
    expect(t.prerequisiteNodeId).toBeNull();
  });

  it('does not open a second plan for the same target', () => {
    const t = evaluateTrigger(
      N(1),
      [{ nodeId: N(1), errorType: 'prerequisite_gap', severity: 'critical', at: T0 }],
      repairCtx({ openPlans: new Set([N(1)]) }),
    );
    expect(t.shouldRepair).toBe(false);
  });

  it('escalates rather than chasing a chain deeper than the limit', () => {
    // A student failing derivatives because of arithmetic needs a conversation, not an
    // automated forty-hour detour.
    const deep = repairCtx({
      mastery: new Map([[N(1), 0.4], [N(2), 0.9], [N(3), 0.9], [N(4), 0.9], [N(5), 0.1]]),
      evidence: new Map([[N(1), 6], [N(2), 6], [N(3), 6], [N(4), 6], [N(5), 6]]),
      prerequisitesOf: (n) =>
        n === N(1) ? [N(2)] : n === N(2) ? [N(3)] : n === N(3) ? [N(4)] : n === N(4) ? [N(5)] : [],
    });
    const t = evaluateTrigger(
      N(1),
      [{ nodeId: N(1), errorType: 'prerequisite_gap', severity: 'critical', at: T0 }],
      deep,
    );
    expect(t.escalate).toBe(true);
    expect(t.shouldRepair).toBe(false);
  });

  it('builds the five-phase plan, ending by returning to the original problem', () => {
    const plan = buildRepairPlan(N(1), N(2), 1, { target: 'Chain Rule', prerequisite: 'Function Composition' });
    expect(plan.steps.map((s) => s.kind)).toEqual([
      'diagnose', 'teach', 'practice', 'retest', 'return',
    ]);
    // Without the return step, the detour was never proved to have unblocked anything.
    expect(plan.steps.at(-1)!.nodeId).toBe(N(1));
    expect(plan.steps.every((s) => s.definitionOfDone.length > 0)).toBe(true);
  });

  it('gates the practice phase on both mastery and evidence', () => {
    expect(practiceComplete(0.95, 2)).toBe(false);
    expect(practiceComplete(0.5, 10)).toBe(false);
    expect(practiceComplete(0.75, 5)).toBe(true);
  });
});

// --- planner -----------------------------------------------------------------

const candidate = (over: Partial<Candidate> = {}): Candidate => ({
  id: 'c1',
  kind: 'practice',
  courseId: C(1),
  nodeId: N(1),
  title: 'Practise',
  objective: 'Get better',
  definitionOfDone: 'Solve 5 problems',
  estMinutes: 30,
  tier: 'B',
  examRelevance: 0.5,
  examAt: null,
  blockingFactor: 0.2,
  retentionRisk: 0.3,
  courseWeight: 0.5,
  carryCount: 0,
  daysOverdue: 0,
  isRepairStep: false,
  ...over,
});

describe('planner — outcomes, not hours', () => {
  it('ranks an S-tier topic with an imminent exam above a C-tier one', () => {
    const critical = scoreCandidate(
      candidate({ tier: 'S', examRelevance: 1, examAt: at(2) }),
      T0,
    );
    const routine = scoreCandidate(candidate({ tier: 'C', examRelevance: 0.1 }), T0);
    expect(critical.priority).toBeGreaterThan(routine.priority);
  });

  it('puts repair steps first and keeps their phases in order', () => {
    const mission = buildDailyMission({
      date: calendarDate('2026-09-04'),
      now: T0,
      capacityMinutes: 300,
      candidates: [
        candidate({ id: 'p1', kind: 'practice', tier: 'S' }),
        candidate({ id: 'r2', kind: 'repair', isRepairStep: true, repairOrd: 2, estMinutes: 20, tier: 'A' }),
        candidate({ id: 'r1', kind: 'repair', isRepairStep: true, repairOrd: 1, estMinutes: 10, tier: 'A' }),
      ],
    });
    expect(mission.tasks.slice(0, 2).map((t) => t.id)).toEqual(['r1', 'r2']);
  });

  it('suspends new learning on a topic under repair, but keeps its reviews', () => {
    const mission = buildDailyMission({
      date: calendarDate('2026-09-04'),
      now: T0,
      capacityMinutes: 300,
      suspendedNodes: new Set([N(1)]),
      candidates: [
        candidate({ id: 'learn', kind: 'learn', nodeId: N(1) }),
        candidate({ id: 'review', kind: 'review', nodeId: N(1) }),
        candidate({ id: 'other', kind: 'learn', nodeId: N(9) }),
      ],
    });
    const ids = mission.tasks.map((t) => t.id);
    expect(ids).not.toContain('learn');
    expect(ids).toContain('review');
    expect(ids).toContain('other');
  });

  it('never loses an unfinished task — it defers rather than drops', () => {
    const mission = buildDailyMission({
      date: calendarDate('2026-09-04'),
      now: T0,
      capacityMinutes: 60,
      candidates: Array.from({ length: 10 }, (_, i) =>
        candidate({ id: `t${i}`, estMinutes: 30, nodeId: N(i) }),
      ),
    });
    expect(mission.tasks.length + mission.deferred.length).toBe(10);
    expect(mission.totalEstMinutes).toBeLessThanOrEqual(60);
  });

  it('caps carried-over work so a backlog cannot swallow the day', () => {
    const mission = buildDailyMission({
      date: calendarDate('2026-09-04'),
      now: T0,
      capacityMinutes: 100,
      candidates: Array.from({ length: 10 }, (_, i) =>
        candidate({ id: `old${i}`, estMinutes: 20, carryCount: 1, daysOverdue: 3, nodeId: N(i) }),
      ),
    });
    const carriedMinutes = mission.tasks
      .filter((t) => t.carryCount > 0)
      .reduce((a, t) => a + t.estMinutes, 0);
    expect(carriedMinutes).toBeLessThanOrEqual(40); // 40% of 100
  });

  it('stops rescheduling a task that has been dodged five times and asks instead', () => {
    const mission = buildDailyMission({
      date: calendarDate('2026-09-04'),
      now: T0,
      capacityMinutes: 300,
      candidates: [candidate({ id: 'avoided', carryCount: 6 })],
    });
    expect(mission.tasks).toHaveLength(0);
    expect(mission.needsDecision.map((t) => t.id)).toEqual(['avoided']);
    expect(mission.rationale.summary).toMatch(/need a decision/);
  });

  it('escalates carry handling in stages', () => {
    expect(decideCarry(1).action).toBe('carry');
    expect(decideCarry(3).action).toBe('split');
    expect(decideCarry(5).action).toBe('ask_student');
  });

  it('does not let one course eat the day', () => {
    const mission = buildDailyMission({
      date: calendarDate('2026-09-04'),
      now: T0,
      capacityMinutes: 200,
      candidates: [
        ...Array.from({ length: 8 }, (_, i) =>
          candidate({ id: `a${i}`, courseId: C(1), estMinutes: 30, tier: 'S', nodeId: N(i) }),
        ),
        candidate({ id: 'b1', courseId: C(2), estMinutes: 30, tier: 'C', nodeId: N(50) }),
      ],
    });
    const courseOne = mission.tasks
      .filter((t) => t.courseId === C(1))
      .reduce((a, t) => a + t.estMinutes, 0);
    expect(courseOne).toBeLessThanOrEqual(120); // 60% of 200
  });

  it('lifts the course ceiling when that exam is days away', () => {
    const mission = buildDailyMission({
      date: calendarDate('2026-09-04'),
      now: T0,
      capacityMinutes: 200,
      candidates: Array.from({ length: 8 }, (_, i) =>
        candidate({
          id: `a${i}`, courseId: C(1), estMinutes: 30, tier: 'S',
          examAt: at(1), examRelevance: 1, nodeId: N(i),
        }),
      ),
    });
    const total = mission.tasks.reduce((a, t) => a + t.estMinutes, 0);
    expect(total).toBeGreaterThan(120);
  });

  it('interleaves courses rather than blocking them together', () => {
    const mission = buildDailyMission({
      date: calendarDate('2026-09-04'),
      now: T0,
      capacityMinutes: 600,
      candidates: [
        ...Array.from({ length: 4 }, (_, i) =>
          candidate({ id: `a${i}`, courseId: C(1), nodeId: N(i), estMinutes: 20 }),
        ),
        ...Array.from({ length: 4 }, (_, i) =>
          candidate({ id: `b${i}`, courseId: C(2), nodeId: N(10 + i), estMinutes: 20 }),
        ),
      ],
    });
    let longestRun = 1;
    let run = 1;
    for (let i = 1; i < mission.tasks.length; i++) {
      run = mission.tasks[i]!.courseId === mission.tasks[i - 1]!.courseId ? run + 1 : 1;
      longestRun = Math.max(longestRun, run);
    }
    expect(longestRun).toBeLessThanOrEqual(2);
  });

  it('gives a starved course a guaranteed slot', () => {
    const mission = buildDailyMission({
      date: calendarDate('2026-09-04'),
      now: T0,
      capacityMinutes: 120,
      lastTouchedByCourse: new Map([[C(2), calendarDate('2026-08-20')]]),
      candidates: [
        ...Array.from({ length: 5 }, (_, i) =>
          candidate({ id: `a${i}`, courseId: C(1), tier: 'S', nodeId: N(i), estMinutes: 20 }),
        ),
        candidate({ id: 'starved', courseId: C(2), tier: 'D', nodeId: N(50), estMinutes: 20 }),
      ],
    });
    // Course order and tier alone would have starved C(2) entirely.
    expect(mission.tasks.map((t) => t.id)).toContain('starved');
  });

  it('explains the day in plain language', () => {
    const mission = buildDailyMission({
      date: calendarDate('2026-09-04'),
      now: T0,
      candidates: [candidate({ isRepairStep: true, kind: 'repair', repairOrd: 1 })],
    });
    expect(mission.rationale.summary).toMatch(/foundations before new material/);
  });
});

// --- readiness ---------------------------------------------------------------

const topic = (over: Partial<TopicReadinessInput> = {}): TopicReadinessInput => ({
  nodeId: N(1),
  weight: 1,
  recall: 0.9,
  understanding: 0.9,
  application: 0.9,
  transfer: 0.9,
  stability: 30,
  lastReviewedAt: T0,
  hasEvidence: true,
  isCriticalUnmastered: false,
  ...over,
});

describe('readiness — projected to the exam, not measured today', () => {
  it('reports six separate dimensions, never a single verdict', () => {
    const r = computeReadiness({
      topics: [topic()],
      hardAttempts: [{ level: 'exam', score: 0.9, at: T0 }],
      examAt: at(7),
      now: T0,
    });
    for (const k of ['conceptual', 'recall', 'application', 'hardProblems', 'transfer', 'retention'] as const) {
      expect(r[k]).toBeGreaterThanOrEqual(0);
      expect(r[k]).toBeLessThanOrEqual(1);
    }
    expect(r.daysRemaining).toBe(7);
  });

  it('falls as the exam moves further away and knowledge decays', () => {
    // The whole point: knowing it today and having it decay by the 14th is not readiness.
    const soon = computeReadiness({ topics: [topic({ stability: 10 })], hardAttempts: [], examAt: at(1), now: T0 });
    const later = computeReadiness({ topics: [topic({ stability: 10 })], hardAttempts: [], examAt: at(60), now: T0 });
    expect(later.retention).toBeLessThan(soon.retention);
    expect(later.overall).toBeLessThan(soon.overall);
  });

  it('escalates risk when most of the syllabus has never been tested', () => {
    const r = computeReadiness({
      topics: [
        topic({ nodeId: N(1), weight: 1 }),
        topic({ nodeId: N(2), weight: 4, hasEvidence: false, recall: 0, understanding: 0, application: 0, transfer: 0 }),
      ],
      hardAttempts: [{ level: 'exam', score: 1, at: T0 }],
      examAt: at(7),
      now: T0,
    });
    expect(r.coverage).toBeCloseTo(0.2, 2);
    expect(r.rationale.summary).toMatch(/sample, not a measurement/);
    expect(['high', 'critical']).toContain(r.risk);
  });

  it('escalates risk when a critical topic is unmastered, however good the average', () => {
    const strong = computeReadiness({
      topics: [topic(), topic({ nodeId: N(2) })],
      hardAttempts: [{ level: 'exam', score: 1, at: T0 }],
      examAt: at(7), now: T0,
    });
    const withCritical = computeReadiness({
      topics: [topic(), topic({ nodeId: N(2), isCriticalUnmastered: true })],
      hardAttempts: [{ level: 'exam', score: 1, at: T0 }],
      examAt: at(7), now: T0,
    });
    const order = ['low', 'moderate', 'high', 'critical'];
    expect(order.indexOf(withCritical.risk)).toBeGreaterThan(order.indexOf(strong.risk));
  });

  it('scores hard problems at zero when none have been attempted', () => {
    // Avoiding hard practice is the easiest way to feel ready and not be.
    const r = computeReadiness({ topics: [topic()], hardAttempts: [], examAt: at(7), now: T0 });
    expect(r.hardProblems).toBe(0);
    expect(r.overall).toBeLessThan(0.85);
  });

  it('ignores hard attempts that are too old to count', () => {
    const r = computeReadiness({
      topics: [topic()],
      hardAttempts: [{ level: 'exam', score: 1, at: at(-90) }],
      examAt: at(7), now: T0,
    });
    expect(r.hardProblems).toBe(0);
  });

  it('handles an assessment with no linked topics honestly', () => {
    const r = computeReadiness({ topics: [], hardAttempts: [], examAt: at(7), now: T0 });
    expect(r.risk).toBe('critical');
    expect(r.rationale.summary).toMatch(/No syllabus topics/);
  });

  it('lists the weakest topics so the plan has somewhere to aim', () => {
    const r = computeReadiness({
      topics: [
        topic({ nodeId: N(1) }),
        topic({ nodeId: N(2), understanding: 0.1, application: 0.1 }),
      ],
      hardAttempts: [], examAt: at(7), now: T0,
    });
    expect(r.weakest[0]!.nodeId).toBe(N(2));
  });
});

describe('difficulty ladder', () => {
  const base = {
    current: 'application' as const,
    dimensions: { recall: 0.9, understanding: 0.9, application: 0.8, problem_solving: 0.5, transfer: 0.4 },
    evidence: 10,
    consecutiveFailures: 0,
    prerequisitesMet: true,
  };

  it('advances when the governing dimension and evidence both clear the bar', () => {
    const d = decideStage(base);
    expect(d.moved).toBe('advanced');
    expect(d.stage).toBe('difficult');
  });

  it('holds when there is not enough evidence, however high the score', () => {
    expect(decideStage({ ...base, evidence: 2 }).moved).toBe('held');
  });

  it('drops back after consecutive failures', () => {
    const d = decideStage({ ...base, consecutiveFailures: 2 });
    expect(d.moved).toBe('regressed');
    expect(d.stage).toBe('understanding');
  });

  it('refuses to advance past unmet prerequisites', () => {
    // Aggression that skips repair produces a student who fails harder, not better.
    const d = decideStage({ ...base, prerequisitesMet: false });
    expect(d.moved).toBe('held');
    expect(d.rationale.summary).toMatch(/repairing foundations first/);
  });

  it('targets one level above comfort when foundations are sound', () => {
    const d = decideStage(base);
    expect(d.stage).toBe('difficult');
    expect(d.targetLevel).toBe('very_difficult'); // pushed one further
  });
});

// --- XP ----------------------------------------------------------------------

describe('XP — hard to farm by design', () => {
  it('makes one hard breakthrough worth more than twenty easy repetitions', () => {
    const hard = awardXp({
      taskKind: 'practice', level: 'exam',
      masteryBefore: 0.4, masteryAfter: 0.55,
      tasksOnNodeToday: 0,
    });

    let grind = 0;
    for (let i = 0; i < 20; i++) {
      grind += awardXp({
        taskKind: 'practice', level: 'basic',
        masteryBefore: 0.95, masteryAfter: 0.95,
        tasksOnNodeToday: i,
      }).amount;
    }
    expect(hard.amount).toBeGreaterThan(grind);
  });

  it('applies diminishing returns per topic per day', () => {
    const first = awardXp({ taskKind: 'practice', level: 'intermediate', masteryBefore: 0.5, masteryAfter: 0.5, tasksOnNodeToday: 0 });
    const fifth = awardXp({ taskKind: 'practice', level: 'intermediate', masteryBefore: 0.5, masteryAfter: 0.5, tasksOnNodeToday: 4 });
    expect(fifth.amount).toBeLessThan(first.amount / 2);
  });

  it('rewards actual improvement, not activity', () => {
    const improved = awardXp({ taskKind: 'practice', level: 'intermediate', masteryBefore: 0.3, masteryAfter: 0.6, tasksOnNodeToday: 0 });
    const flat = awardXp({ taskKind: 'practice', level: 'intermediate', masteryBefore: 0.6, masteryAfter: 0.6, tasksOnNodeToday: 0 });
    expect(improved.amount).toBeGreaterThan(flat.amount * 2);
  });

  it('pays a large bonus for closing a long-standing weakness', () => {
    const b = awardXp({
      taskKind: 'repair', level: 'difficult',
      masteryBefore: 0.3, masteryAfter: 0.75,
      tasksOnNodeToday: 0, breakthroughAgeDays: 21,
    });
    expect(b.breakthroughBonus).toBe(250);
    expect(b.rationale.summary).toMatch(/breakthrough/);
  });

  it('explains where the number came from', () => {
    const a = awardXp({ taskKind: 'practice', level: 'exam', masteryBefore: 0.4, masteryAfter: 0.5, tasksOnNodeToday: 1 });
    expect(a.rationale.factors.map((f) => f.name)).toContain('masteryGain');
    expect(a.amount).toBeGreaterThan(0);
  });
});

describe('levels and streaks', () => {
  it('grows level thresholds so late levels still mean something', () => {
    expect(xpForLevel(1)).toBe(0);
    expect(levelFor(0).level).toBe(1);
    expect(levelFor(xpForLevel(5)).level).toBe(5);
    const early = xpForLevel(3) - xpForLevel(2);
    const late = xpForLevel(30) - xpForLevel(29);
    expect(late).toBeGreaterThan(early * 5);
  });

  it('reports progress within the current level', () => {
    const mid = levelFor(Math.floor((xpForLevel(4) + xpForLevel(5)) / 2));
    expect(mid.level).toBe(4);
    expect(mid.progress).toBeGreaterThan(0.3);
    expect(mid.progress).toBeLessThan(0.7);
    expect(mid.xpToNext).toBeGreaterThan(0);
  });

  it('never reduces the best streak when the current one breaks', () => {
    // Losing a streak is a setback, not an erasure of the fact that it happened.
    let s: StreakState = { current: 47, best: 47, lastDate: '2026-09-01' };
    s = advanceStreak(s, '2026-09-04', false);
    expect(s.current).toBe(0);
    expect(s.best).toBe(47);

    s = advanceStreak(s, '2026-09-05', true);
    expect(s.current).toBe(1);
    expect(s.best).toBe(47);
  });

  it('continues a streak only on consecutive days', () => {
    let s: StreakState = { current: 3, best: 3, lastDate: '2026-09-03' };
    s = advanceStreak(s, '2026-09-04', true);
    expect(s.current).toBe(4);

    s = advanceStreak(s, '2026-09-08', true); // gap
    expect(s.current).toBe(1);
    expect(s.best).toBe(4);
  });

  it('is idempotent within a day', () => {
    const s: StreakState = { current: 3, best: 3, lastDate: '2026-09-04' };
    expect(advanceStreak(s, '2026-09-04', true)).toEqual(s);
  });
});
