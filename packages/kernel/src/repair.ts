/**
 * Repair engine (LEARNING_ENGINE §6) — going backwards on purpose.
 *
 * When a topic fails because a foundation is missing, the correct response is to stop working
 * on the topic. That is counterintuitive enough that it has to be enforced by the planner
 * rather than left to the student's judgement: nobody who is behind chooses to go backwards.
 *
 * The bounded part matters as much as the backward part. Descending more than a few
 * prerequisite levels turns "fix the chain rule" into an automated rebuild of half a
 * curriculum, so past a limit the system escalates to the student instead of silently
 * committing them to forty hours of remedial work.
 */

import {
  type NodeId,
  type ErrorType,
  type ErrorSeverity,
  type RepairStepKind,
  type IsoInstant,
  type Rationale,
  epochMs,
  rationale,
} from '@atlas/contracts';
import {
  REPAIR_TRIGGER_OCCURRENCES,
  REPAIR_TRIGGER_WINDOW_DAYS,
  REPAIR_SEVERE_MASTERY_THRESHOLD,
  REPAIR_PRACTICE_MASTERY_TARGET,
  REPAIR_PRACTICE_MIN_EVIDENCE,
  REPAIR_MAX_DEPTH,
} from './constants.ts';
import { round } from './math.ts';

const DAY_MS = 86_400_000;

export interface ErrorOccurrence {
  readonly nodeId: NodeId;
  readonly errorType: ErrorType;
  readonly severity: ErrorSeverity;
  readonly at: IsoInstant;
  readonly prerequisiteNodeId?: NodeId | null;
}

export interface RepairTrigger {
  readonly shouldRepair: boolean;
  readonly targetNodeId: NodeId;
  readonly prerequisiteNodeId: NodeId | null;
  readonly reason: string;
  /** How far below the target the weakness sits. */
  readonly depth: number;
  /** True when the chain is too deep to fix automatically — ask the student instead. */
  readonly escalate: boolean;
}

export interface RepairContext {
  /** Composite mastery by node. */
  readonly mastery: ReadonlyMap<NodeId, number>;
  /** Effective evidence by node, so "unknown" is distinguishable from "weak". */
  readonly evidence: ReadonlyMap<NodeId, number>;
  /** Direct prerequisites of a node, nearest first. */
  readonly prerequisitesOf: (node: NodeId) => readonly NodeId[];
  /** Repair plans already open, so the same weakness is not attacked twice. */
  readonly openPlans: ReadonlySet<NodeId>;
  readonly now: IsoInstant;
}

/**
 * Decide whether a failure warrants abandoning the current topic.
 *
 * One careless slip is not a foundations crisis. Two errors of the same type inside a fortnight
 * is a pattern, and a single severe conceptual error on a weak prerequisite is enough on its
 * own — continuing to drill the target would be building on sand.
 */
export function evaluateTrigger(
  target: NodeId,
  recentErrors: readonly ErrorOccurrence[],
  ctx: RepairContext,
): RepairTrigger {
  const cutoff = epochMs(ctx.now) - REPAIR_TRIGGER_WINDOW_DAYS * DAY_MS;
  const inWindow = recentErrors.filter(
    (e) => e.nodeId === target && epochMs(e.at) >= cutoff,
  );

  const weakest = findWeakestPrerequisite(target, ctx);

  if (ctx.openPlans.has(target)) {
    return no(target, weakest, 'a repair plan is already open for this topic');
  }

  // The chain runs deeper than we are willing to chase automatically. This is a conversation
  // with the student, not a silent forty-hour detour — and it must be surfaced regardless of
  // which trigger condition fired, so it is checked before any of them.
  if (weakest.exhausted && inWindow.length > 0) {
    return {
      shouldRepair: false,
      targetNodeId: target,
      prerequisiteNodeId: null,
      reason: `the weakness lies more than ${REPAIR_MAX_DEPTH} prerequisite levels below this topic — that needs your judgement, not an automatic plan`,
      depth: weakest.depth,
      escalate: true,
    };
  }

  const severeOnWeakPrereq = inWindow.some(
    (e) =>
      (e.severity === 'severe' || e.severity === 'critical') &&
      e.errorType === 'prerequisite_gap',
  );

  if (severeOnWeakPrereq && weakest.node) {
    return yes(target, weakest, `a severe prerequisite gap was detected on "${weakest.node}"`);
  }

  // Group by error type: two *different* one-off slips are not a pattern.
  const byType = new Map<ErrorType, number>();
  for (const e of inWindow) byType.set(e.errorType, (byType.get(e.errorType) ?? 0) + 1);
  const repeated = [...byType.entries()].find(
    ([type, count]) => count >= REPAIR_TRIGGER_OCCURRENCES && type !== 'careless',
  );

  if (repeated) {
    if (weakest.node) {
      return yes(
        target,
        weakest,
        `"${repeated[0]}" occurred ${repeated[1]} times in ${REPAIR_TRIGGER_WINDOW_DAYS} days, and a prerequisite is weak`,
      );
    }
    // The pattern is real but the foundations are sound: the topic itself needs work, and
    // that is ordinary practice rather than a repair detour.
    return no(target, weakest, `"${repeated[0]}" is recurring, but all prerequisites are solid`);
  }

  return no(target, weakest, 'not enough evidence of a systematic problem yet');
}

/**
 * Walk down the prerequisite chain to the first genuinely weak node.
 *
 * "Weak" requires evidence: a node nobody has ever tested is unknown, not broken, and sending
 * the student to repair something that may be perfectly fine is its own failure.
 */
function findWeakestPrerequisite(
  target: NodeId,
  ctx: RepairContext,
): { node: NodeId | null; depth: number; exhausted: boolean } {
  let frontier = ctx.prerequisitesOf(target);
  const seen = new Set<NodeId>([target]);

  for (let depth = 1; depth <= REPAIR_MAX_DEPTH; depth++) {
    const next: NodeId[] = [];
    let weakest: { node: NodeId; mastery: number } | null = null;

    for (const node of frontier) {
      if (seen.has(node)) continue;
      seen.add(node);
      const mastery = ctx.mastery.get(node) ?? 0;
      const evidence = ctx.evidence.get(node) ?? 0;

      if (mastery < REPAIR_SEVERE_MASTERY_THRESHOLD && evidence >= 1) {
        if (!weakest || mastery < weakest.mastery) weakest = { node, mastery };
      }
      next.push(...ctx.prerequisitesOf(node));
    }

    if (weakest) return { node: weakest.node, depth, exhausted: false };
    if (next.length === 0) return { node: null, depth, exhausted: false };
    frontier = next;
  }

  // Something is weak further down than we are willing to chase automatically.
  return { node: null, depth: REPAIR_MAX_DEPTH + 1, exhausted: true };
}

const yes = (
  target: NodeId,
  weakest: { node: NodeId | null; depth: number; exhausted: boolean },
  reason: string,
): RepairTrigger => ({
  shouldRepair: !weakest.exhausted,
  targetNodeId: target,
  prerequisiteNodeId: weakest.node,
  reason,
  depth: weakest.depth,
  escalate: weakest.exhausted,
});

const no = (
  target: NodeId,
  weakest: { node: NodeId | null; depth: number; exhausted: boolean },
  reason: string,
): RepairTrigger => ({
  shouldRepair: false,
  targetNodeId: target,
  prerequisiteNodeId: weakest.node,
  reason,
  depth: weakest.depth,
  escalate: false,
});

// --- the plan ----------------------------------------------------------------

export interface PlannedRepairStep {
  readonly ord: number;
  readonly kind: RepairStepKind;
  readonly nodeId: NodeId;
  readonly title: string;
  readonly objective: string;
  readonly definitionOfDone: string;
  readonly estMinutes: number;
}

export interface RepairPlan {
  readonly targetNodeId: NodeId;
  readonly prerequisiteNodeId: NodeId;
  readonly depth: number;
  readonly steps: readonly PlannedRepairStep[];
  readonly rationale: Rationale;
}

/**
 * The fixed five-phase shape from §22: diagnose → teach → practice → retest → return.
 *
 * "Return" is the step people forget. Without explicitly re-attempting the original problem,
 * the student has repaired a prerequisite and never proved it unblocked anything — and the
 * whole detour was justified by the claim that it would.
 */
export function buildRepairPlan(
  target: NodeId,
  prerequisite: NodeId,
  depth: number,
  labels: { target: string; prerequisite: string },
): RepairPlan {
  const p = labels.prerequisite;
  const t = labels.target;

  const steps: PlannedRepairStep[] = [
    {
      ord: 1,
      kind: 'diagnose',
      nodeId: prerequisite,
      title: `Diagnose: ${p}`,
      objective: `Establish exactly which part of ${p} is broken`,
      definitionOfDone: `3 targeted questions answered, each marked correct or incorrect`,
      estMinutes: 10,
    },
    {
      ord: 2,
      kind: 'teach',
      nodeId: prerequisite,
      title: `Relearn: ${p}`,
      objective: `Rebuild the specific gap found in the diagnosis`,
      definitionOfDone: `Explain ${p} back in your own words without notes`,
      estMinutes: 20,
    },
    {
      ord: 3,
      kind: 'practice',
      nodeId: prerequisite,
      title: `Practise: ${p}`,
      objective: `Make ${p} reliable, not just understood`,
      definitionOfDone: `Mastery ≥ ${REPAIR_PRACTICE_MASTERY_TARGET} with at least ${REPAIR_PRACTICE_MIN_EVIDENCE} pieces of evidence`,
      estMinutes: 25,
    },
    {
      ord: 4,
      kind: 'retest',
      nodeId: prerequisite,
      title: `Retest: ${p}`,
      objective: `Prove ${p} holds unaided`,
      definitionOfDone: `Pass an unaided retest at or above intermediate level`,
      estMinutes: 15,
    },
    {
      ord: 5,
      kind: 'return',
      nodeId: target,
      title: `Return to: ${t}`,
      objective: `Re-attempt the problem that originally failed`,
      definitionOfDone: `Solve a ${t} problem of the level that previously failed`,
      estMinutes: 20,
    },
  ];

  return {
    targetNodeId: target,
    prerequisiteNodeId: prerequisite,
    depth,
    steps,
    rationale: rationale(
      `${t} is blocked by a weakness in ${p} (${depth} level${depth === 1 ? '' : 's'} down). ` +
        `New work on ${t} is suspended until ${p} is repaired and the original problem is re-attempted.`,
      [{ name: 'depth', value: depth, weight: 1 }],
    ),
  };
}

/** Whether the practice phase has met its exit condition. */
export function practiceComplete(mastery: number, evidence: number): boolean {
  return mastery >= REPAIR_PRACTICE_MASTERY_TARGET && evidence >= REPAIR_PRACTICE_MIN_EVIDENCE;
}

/**
 * Nodes on which new learning is suspended while repairs are active.
 * The planner consults this before scheduling anything.
 */
export function suspendedTargets(
  activePlans: readonly { targetNodeId: NodeId; state: string }[],
): ReadonlySet<NodeId> {
  return new Set(
    activePlans
      .filter((p) => p.state === 'active' || p.state === 'open' || p.state === 'retesting')
      .map((p) => p.targetNodeId),
  );
}

export const repairProgress = (completed: number, total: number): number =>
  total === 0 ? 0 : round(completed / total, 3);
