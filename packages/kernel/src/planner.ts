/**
 * Planner (LEARNING_ENGINE §7) — the daily mission.
 *
 * The output is a set of **outcomes**, never a duration. "Study for two hours" is a schedule a
 * student can satisfy while learning nothing; "make the chain rule reliable" is not. Capacity
 * is used only to size the day, never to define success.
 *
 * Three things here are load-bearing and easy to get wrong:
 *
 *   - repairs run first, always, because unblocking foundations changes what everything else
 *     is worth
 *   - carried-over work escalates but is capped, so nothing is lost and nothing buries the
 *     student (§26)
 *   - courses are interleaved and floor/ceiling constrained, so list order never decides
 *     priority and no single course can eat the day (§28)
 */

import {
  type Tier,
  type TaskKind,
  type NodeId,
  type CourseId,
  type IsoInstant,
  type CalendarDate,
  type Rationale,
  rationale,
} from '@atlas/contracts';
import {
  PRIORITY_WEIGHT,
  TIER_PRIORITY,
  DEFAULT_DAILY_CAPACITY_MIN,
  OVERDUE_CAPACITY_SHARE,
  CARRY_SPLIT_THRESHOLD,
  CARRY_ESCALATE_THRESHOLD,
  COURSE_DAILY_CEILING,
  COURSE_CEILING_EXEMPT_DAYS,
  COURSE_TOUCH_INTERVAL_DAYS,
  MAX_CONSECUTIVE_SAME_COURSE,
} from './constants.ts';
import { examProximity } from './tier.ts';
import { clamp, round } from './math.ts';

export interface Candidate {
  readonly id: string;
  readonly kind: TaskKind;
  readonly courseId: CourseId | null;
  readonly nodeId: NodeId | null;
  readonly title: string;
  readonly objective: string;
  readonly definitionOfDone: string;
  readonly estMinutes: number;
  readonly tier: Tier;
  /** 0..1 — how relevant this node is to the nearest exam. */
  readonly examRelevance: number;
  readonly examAt: IsoInstant | null;
  /** Normalised count of nodes this unblocks, 0..1. */
  readonly blockingFactor: number;
  /** 1 − retrievability, 0..1. */
  readonly retentionRisk: number;
  /** ECTS × student-set priority, normalised 0..1. */
  readonly courseWeight: number;
  /** How many times this task has been carried forward unfinished. */
  readonly carryCount: number;
  readonly daysOverdue: number;
  /** Part of an active repair plan — these bypass ordinary ranking. */
  readonly isRepairStep: boolean;
  /** Step index within its repair plan, so phases stay in order. */
  readonly repairOrd?: number;
}

export interface ScoredCandidate extends Candidate {
  readonly priority: number;
  readonly rationale: Rationale;
}

export interface PlanInput {
  readonly date: CalendarDate;
  readonly now: IsoInstant;
  readonly candidates: readonly Candidate[];
  readonly capacityMinutes?: number;
  /** Nodes whose new learning is suspended by an open repair plan. */
  readonly suspendedNodes?: ReadonlySet<NodeId>;
  /** Last date each course was touched, for the anti-starvation floor. */
  readonly lastTouchedByCourse?: ReadonlyMap<CourseId, CalendarDate>;
}

export interface DailyMission {
  readonly date: CalendarDate;
  readonly tasks: readonly ScoredCandidate[];
  readonly totalEstMinutes: number;
  readonly capacityMinutes: number;
  /** Tasks that did not fit, in priority order — the honest overflow. */
  readonly deferred: readonly ScoredCandidate[];
  /** Carried tasks the student must decide about (§26). */
  readonly needsDecision: readonly ScoredCandidate[];
  readonly rationale: Rationale;
}

// --- scoring -----------------------------------------------------------------

export function scoreCandidate(c: Candidate, now: IsoInstant): ScoredCandidate {
  const factors = {
    tier: TIER_PRIORITY[c.tier],
    examPressure: clamp(c.examRelevance) * examProximity(c.examAt, now),
    blocking: clamp(c.blockingFactor),
    overdue: clamp(0.25 * c.carryCount + 0.05 * c.daysOverdue),
    retentionRisk: clamp(c.retentionRisk),
    courseWeight: clamp(c.courseWeight),
  };

  const priority = round(
    clamp(
      factors.tier * PRIORITY_WEIGHT.tier +
        factors.examPressure * PRIORITY_WEIGHT.examPressure +
        factors.blocking * PRIORITY_WEIGHT.blocking +
        factors.overdue * PRIORITY_WEIGHT.overdue +
        factors.retentionRisk * PRIORITY_WEIGHT.retentionRisk +
        factors.courseWeight * PRIORITY_WEIGHT.courseWeight,
    ),
  );

  const top = (Object.entries(factors) as [keyof typeof factors, number][])
    .map(([name, value]) => ({ name, contribution: value * PRIORITY_WEIGHT[name] }))
    .sort((a, b) => b.contribution - a.contribution)
    .filter((f) => f.contribution > 0.02)
    .slice(0, 2)
    .map((f) => LABEL[f.name]);

  return {
    ...c,
    priority,
    rationale: rationale(
      top.length ? `Priority ${priority} — driven by ${top.join(' and ')}.` : `Priority ${priority}.`,
      (Object.keys(factors) as (keyof typeof factors)[]).map((k) => ({
        name: k,
        value: factors[k],
        weight: PRIORITY_WEIGHT[k],
      })),
    ),
  };
}

const LABEL: Record<keyof typeof PRIORITY_WEIGHT, string> = {
  tier: 'how critical the topic is',
  examPressure: 'an approaching exam',
  blocking: 'other topics waiting on it',
  overdue: 'being repeatedly postponed',
  retentionRisk: 'risk of forgetting',
  courseWeight: 'course weight',
};

// --- ordering ----------------------------------------------------------------

/** Cognitive-demand order from §7. The sequence is the intervention, not decoration. */
const KIND_PHASE: Record<TaskKind, number> = {
  repair: 0,
  review: 1,
  learn: 2,
  read: 2,
  practice: 3,
  teach_back: 4,
  exam_sim: 5,
  reflect: 6,
};

// --- the plan ----------------------------------------------------------------

export function buildDailyMission(input: PlanInput): DailyMission {
  const capacity = input.capacityMinutes ?? DEFAULT_DAILY_CAPACITY_MIN;
  const suspended = input.suspendedNodes ?? new Set<NodeId>();

  // New learning on a topic under repair is suspended — that is the point of repairing (§22).
  const eligible = input.candidates.filter(
    (c) =>
      c.isRepairStep ||
      c.nodeId === null ||
      !suspended.has(c.nodeId) ||
      c.kind === 'review',
  );

  const scored = eligible.map((c) => scoreCandidate(c, input.now));

  const needsDecision = scored.filter((c) => c.carryCount >= CARRY_ESCALATE_THRESHOLD);
  const selectable = scored.filter((c) => c.carryCount < CARRY_ESCALATE_THRESHOLD);

  const selected = select(selectable, capacity, input);
  const chosen = new Set(selected.map((t) => t.id));
  const deferred = selectable
    .filter((t) => !chosen.has(t.id))
    .sort((a, b) => b.priority - a.priority);

  const ordered = interleave(selected);
  const total = round(ordered.reduce((a, t) => a + t.estMinutes, 0), 1);

  return {
    date: input.date,
    tasks: ordered,
    totalEstMinutes: total,
    capacityMinutes: capacity,
    deferred,
    needsDecision,
    rationale: summarise(ordered, deferred, needsDecision, total, capacity),
  };
}

/**
 * Greedy selection by priority-per-minute, subject to three constraints that stop the obvious
 * failure modes: repairs always fit, carried work cannot swallow the day, and no single course
 * can dominate unless its exam is imminent.
 */
function select(
  candidates: readonly ScoredCandidate[],
  capacity: number,
  input: PlanInput,
): ScoredCandidate[] {
  const repairs = candidates
    .filter((c) => c.isRepairStep)
    .sort((a, b) => (a.repairOrd ?? 0) - (b.repairOrd ?? 0));

  const rest = [...candidates.filter((c) => !c.isRepairStep)].sort(
    (a, b) => b.priority / Math.max(1, b.estMinutes) - a.priority / Math.max(1, a.estMinutes),
  );

  const selected: ScoredCandidate[] = [];
  let used = 0;
  let carriedMinutes = 0;
  const perCourse = new Map<CourseId, number>();

  const carryCap = capacity * OVERDUE_CAPACITY_SHARE;
  const courseCap = capacity * COURSE_DAILY_CEILING;

  // Repair steps are admitted first and are not subject to the course ceiling: a blocked
  // foundation is the reason the rest of the plan is worth anything.
  for (const c of repairs) {
    if (used + c.estMinutes > capacity && selected.length > 0) break;
    selected.push(c);
    used += c.estMinutes;
    if (c.courseId) perCourse.set(c.courseId, (perCourse.get(c.courseId) ?? 0) + c.estMinutes);
  }

  // Anti-starvation: a course untouched for too long gets one guaranteed slot.
  const starving = starvingCourses(rest, input);
  for (const courseId of starving) {
    const pick = rest.find((c) => c.courseId === courseId && !selected.includes(c));
    if (pick && used + pick.estMinutes <= capacity) {
      selected.push(pick);
      used += pick.estMinutes;
      perCourse.set(courseId, (perCourse.get(courseId) ?? 0) + pick.estMinutes);
    }
  }

  for (const c of rest) {
    if (selected.some((s) => s.id === c.id)) continue;
    if (used + c.estMinutes > capacity) continue;

    const isCarried = c.carryCount > 0;
    if (isCarried && carriedMinutes + c.estMinutes > carryCap) continue;

    if (c.courseId) {
      const exempt =
        c.examAt !== null &&
        daysUntilExam(c.examAt, input.now) <= COURSE_CEILING_EXEMPT_DAYS;
      const spent = perCourse.get(c.courseId) ?? 0;
      if (!exempt && spent + c.estMinutes > courseCap) continue;
    }

    selected.push(c);
    used += c.estMinutes;
    if (isCarried) carriedMinutes += c.estMinutes;
    if (c.courseId) perCourse.set(c.courseId, (perCourse.get(c.courseId) ?? 0) + c.estMinutes);
  }

  return selected;
}

function starvingCourses(
  candidates: readonly ScoredCandidate[],
  input: PlanInput,
): CourseId[] {
  const lastTouched = input.lastTouchedByCourse;
  if (!lastTouched) return [];
  const out: CourseId[] = [];
  for (const courseId of new Set(candidates.map((c) => c.courseId).filter(Boolean) as CourseId[])) {
    const last = lastTouched.get(courseId);
    if (!last) {
      out.push(courseId);
      continue;
    }
    const days = Math.round(
      (Date.parse(`${input.date}T00:00:00Z`) - Date.parse(`${last}T00:00:00Z`)) / 86_400_000,
    );
    if (days >= COURSE_TOUCH_INTERVAL_DAYS) out.push(courseId);
  }
  return out;
}

const daysUntilExam = (examAt: IsoInstant, now: IsoInstant): number =>
  (Date.parse(examAt) - Date.parse(now)) / 86_400_000;

/**
 * Order by cognitive phase, then break up runs from a single course.
 *
 * Interleaving is a documented retrieval benefit, and applying it in the scheduler is the only
 * place it reliably happens — no student voluntarily alternates subjects mid-flow.
 */
function interleave(tasks: readonly ScoredCandidate[]): ScoredCandidate[] {
  // Group by cognitive phase; interleaving only ever happens *within* a phase, because the
  // phase order is itself the intervention.
  const phases = new Map<number, ScoredCandidate[]>();
  for (const t of tasks) {
    const phase = KIND_PHASE[t.kind];
    const list = phases.get(phase);
    if (list) list.push(t);
    else phases.set(phase, [t]);
  }

  const out: ScoredCandidate[] = [];
  for (const phase of [...phases.keys()].sort((a, b) => a - b)) {
    const group = phases.get(phase)!;

    // Repair sequences are never broken up — their phases must run contiguously and in order.
    const repairs = group
      .filter((t) => t.isRepairStep)
      .sort((a, b) => (a.repairOrd ?? 0) - (b.repairOrd ?? 0));
    out.push(...repairs);

    const rest = group.filter((t) => !t.isRepairStep);
    out.push(...roundRobinByCourse(rest));
  }
  return out;
}

/**
 * Deal tasks out across courses like cards, highest priority first within each course.
 *
 * Round-robin rather than "swap when a run gets too long": the latter only reacts once a run
 * has already formed, and degenerates at the end of the list when one course is all that is
 * left. Dealing produces an even spread from the start, and when the counts are lopsided it
 * simply exhausts the smaller courses first — which is the honest outcome, since you cannot
 * interleave what is not there.
 */
function roundRobinByCourse(tasks: readonly ScoredCandidate[]): ScoredCandidate[] {
  if (tasks.length <= MAX_CONSECUTIVE_SAME_COURSE) {
    return [...tasks].sort((a, b) => b.priority - a.priority);
  }

  const buckets = new Map<string, ScoredCandidate[]>();
  for (const t of tasks) {
    const key = t.courseId ?? '__none__';
    const list = buckets.get(key);
    if (list) list.push(t);
    else buckets.set(key, [t]);
  }
  for (const list of buckets.values()) list.sort((a, b) => b.priority - a.priority);

  // Start with the course carrying the most urgent work, then rotate.
  const order = [...buckets.entries()].sort(
    (a, b) => (b[1][0]?.priority ?? 0) - (a[1][0]?.priority ?? 0),
  );

  const out: ScoredCandidate[] = [];
  let remaining = tasks.length;
  while (remaining > 0) {
    for (const [, list] of order) {
      const next = list.shift();
      if (next) {
        out.push(next);
        remaining--;
      }
    }
  }
  return out;
}

function summarise(
  tasks: readonly ScoredCandidate[],
  deferred: readonly ScoredCandidate[],
  needsDecision: readonly ScoredCandidate[],
  total: number,
  capacity: number,
): Rationale {
  const repairs = tasks.filter((t) => t.isRepairStep).length;
  const carried = tasks.filter((t) => t.carryCount > 0).length;

  const parts = [`${tasks.length} outcome${tasks.length === 1 ? '' : 's'} for today (~${total} min of ${capacity}).`];
  if (repairs > 0) parts.push(`${repairs} repair step${repairs === 1 ? '' : 's'} first — foundations before new material.`);
  if (carried > 0) parts.push(`${carried} carried over from earlier days.`);
  if (deferred.length > 0) parts.push(`${deferred.length} deferred to keep the day achievable.`);
  if (needsDecision.length > 0) {
    parts.push(
      `${needsDecision.length} task${needsDecision.length === 1 ? ' has' : 's have'} been postponed ${CARRY_ESCALATE_THRESHOLD}+ times and need a decision: reschedule, shrink, or drop.`,
    );
  }

  return rationale(parts.join(' '), [
    { name: 'tasks', value: tasks.length, weight: 1 },
    { name: 'minutes', value: total, weight: 1 },
    { name: 'deferred', value: deferred.length, weight: 1 },
  ]);
}

// --- carry-forward -----------------------------------------------------------

export interface CarryDecision {
  readonly action: 'carry' | 'split' | 'ask_student';
  readonly reason: string;
}

/**
 * What to do with a task the student did not finish.
 *
 * Never "delete". §26 is explicit that overdue work must not silently disappear — but stacking
 * it forever produces a backlog nobody can face, so avoidance becomes information: after three
 * carries the task is too big and gets split; after five, the honest move is to stop
 * rescheduling it behind their back and ask.
 */
export function decideCarry(carryCount: number): CarryDecision {
  if (carryCount >= CARRY_ESCALATE_THRESHOLD) {
    return {
      action: 'ask_student',
      reason: `postponed ${carryCount} times — rescheduling it again would not be honest`,
    };
  }
  if (carryCount >= CARRY_SPLIT_THRESHOLD) {
    return {
      action: 'split',
      reason: `postponed ${carryCount} times — likely too large, so break it into a smaller unit`,
    };
  }
  return { action: 'carry', reason: 'carried forward with increased priority' };
}
