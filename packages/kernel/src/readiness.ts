/**
 * Exam readiness (LEARNING_ENGINE §9) and the difficulty ladder (§10).
 *
 * Readiness is never a single number and never the word "ready". Two decisions make it honest:
 *
 *   1. Retention is projected **to the exam date**, not measured today. Knowing something
 *      perfectly now and having it decay by the 14th is not readiness, and reporting today's
 *      number is lying by omission.
 *   2. Coverage is reported separately and can override the verdict. Readiness computed over
 *      40% of the syllabus is not readiness, it is a sampling error.
 */

import {
  type RiskLevel,
  type DifficultyStage,
  type QuestionLevel,
  type NodeId,
  type IsoInstant,
  type Rationale,
  DifficultyStages,
  epochMs,
  rationale,
} from '@atlas/contracts';
import {
  READINESS_WEIGHT,
  READINESS_RISK_THRESHOLD,
  READINESS_MIN_COVERAGE,
  HARD_PROBLEM_WINDOW_DAYS,
  STAGE_ADVANCE_THRESHOLD,
  STAGE_ADVANCE_MIN_EVIDENCE,
  STAGE_ADVANCE_MIN_AT_LEVEL,
  STAGE_REGRESS_FAILURES,
} from './constants.ts';
import { clamp, round, weightedMean } from './math.ts';
import { projectRetention } from './mastery.ts';

const DAY_MS = 86_400_000;

export interface TopicReadinessInput {
  readonly nodeId: NodeId;
  /** Share of the exam this topic represents. Normalised internally. */
  readonly weight: number;
  readonly recall: number;
  readonly understanding: number;
  readonly application: number;
  readonly transfer: number;
  /** SRA state, used to project retention forward. */
  readonly stability: number;
  readonly lastReviewedAt: IsoInstant | null;
  /** False when the topic has no evidence at all — distinct from "measured at zero". */
  readonly hasEvidence: boolean;
  /** Is any S-tier node here still unmastered? Escalates risk. */
  readonly isCriticalUnmastered: boolean;
}

export interface HardProblemAttempt {
  readonly level: QuestionLevel;
  readonly score: number;
  readonly at: IsoInstant;
}

export interface ReadinessInput {
  readonly topics: readonly TopicReadinessInput[];
  readonly hardAttempts: readonly HardProblemAttempt[];
  readonly examAt: IsoInstant | null;
  readonly now: IsoInstant;
}

export interface Readiness {
  readonly conceptual: number;
  readonly recall: number;
  readonly application: number;
  readonly hardProblems: number;
  readonly transfer: number;
  /** Projected to the exam date, not measured today. */
  readonly retention: number;
  readonly overall: number;
  readonly coverage: number;
  readonly risk: RiskLevel;
  readonly daysRemaining: number | null;
  /** Topics carrying the most risk, worst first. */
  readonly weakest: readonly { nodeId: NodeId; score: number }[];
  readonly rationale: Rationale;
}

const HARD_LEVELS: ReadonlySet<QuestionLevel> = new Set([
  'difficult',
  'very_difficult',
  'exam',
  'extreme',
  'transfer',
]);

export function computeReadiness(input: ReadinessInput): Readiness {
  const { topics, examAt, now } = input;

  if (topics.length === 0) {
    return empty('No syllabus topics are linked to this assessment yet.');
  }

  // Project every topic's retention to the moment it actually matters.
  const at = examAt ?? now;
  const withRetention = topics.map((t) => ({
    ...t,
    retentionAtExam: projectRetention(t.stability, t.lastReviewedAt, at),
  }));

  const w = (pick: (t: (typeof withRetention)[number]) => number): number =>
    weightedMean(withRetention.map((t) => ({ value: pick(t), weight: Math.max(0, t.weight) })));

  const conceptual = w((t) => t.understanding);
  const recall = w((t) => t.recall);
  const application = w((t) => t.application);
  const transfer = w((t) => t.transfer);
  const retention = w((t) => t.retentionAtExam);
  const hardProblems = hardProblemScore(input.hardAttempts, now);

  const overall = clamp(
    conceptual * READINESS_WEIGHT.conceptual +
      recall * READINESS_WEIGHT.recall +
      application * READINESS_WEIGHT.application +
      hardProblems * READINESS_WEIGHT.hardProblems +
      transfer * READINESS_WEIGHT.transfer +
      retention * READINESS_WEIGHT.retention,
  );

  const totalWeight = topics.reduce((a, t) => a + Math.max(0, t.weight), 0);
  const coverage =
    totalWeight === 0
      ? 0
      : topics.filter((t) => t.hasEvidence).reduce((a, t) => a + Math.max(0, t.weight), 0) /
        totalWeight;

  const anyCriticalUnmastered = topics.some((t) => t.isCriticalUnmastered);
  const risk = assessRisk(overall, coverage, anyCriticalUnmastered);

  const weakest = withRetention
    .map((t) => ({
      nodeId: t.nodeId,
      score: round(
        (t.understanding + t.application + t.retentionAtExam) / 3,
        3,
      ),
    }))
    .sort((a, b) => a.score - b.score)
    .slice(0, 5);

  const daysRemaining = examAt ? round((epochMs(examAt) - epochMs(now)) / DAY_MS, 1) : null;

  return {
    conceptual: round(conceptual, 3),
    recall: round(recall, 3),
    application: round(application, 3),
    hardProblems: round(hardProblems, 3),
    transfer: round(transfer, 3),
    retention: round(retention, 3),
    overall: round(overall, 3),
    coverage: round(coverage, 3),
    risk,
    daysRemaining,
    weakest,
    rationale: explain(overall, coverage, risk, anyCriticalUnmastered, daysRemaining, {
      conceptual,
      recall,
      application,
      hardProblems,
      transfer,
      retention,
    }),
  };
}

/**
 * Performance on genuinely hard problems, recency-weighted.
 *
 * Kept separate from `application` because it is the single best predictor of an exam grade
 * and the easiest thing for a student to avoid practising.
 */
function hardProblemScore(attempts: readonly HardProblemAttempt[], now: IsoInstant): number {
  const cutoff = epochMs(now) - HARD_PROBLEM_WINDOW_DAYS * DAY_MS;
  const recent = attempts.filter((a) => HARD_LEVELS.has(a.level) && epochMs(a.at) >= cutoff);
  if (recent.length === 0) return 0;

  return weightedMean(
    recent.map((a) => {
      const ageDays = (epochMs(now) - epochMs(a.at)) / DAY_MS;
      return { value: clamp(a.score), weight: 1 - (ageDays / HARD_PROBLEM_WINDOW_DAYS) * 0.5 };
    }),
  );
}

/**
 * Risk is escalated, never softened, by the two things that most often make a good-looking
 * score wrong: an untested syllabus, and a broken foundation the average has absorbed.
 */
function assessRisk(overall: number, coverage: number, criticalUnmastered: boolean): RiskLevel {
  const order: RiskLevel[] = ['low', 'moderate', 'high', 'critical'];
  let level: RiskLevel =
    overall >= READINESS_RISK_THRESHOLD.low
      ? 'low'
      : overall >= READINESS_RISK_THRESHOLD.moderate
        ? 'moderate'
        : overall >= READINESS_RISK_THRESHOLD.high
          ? 'high'
          : 'critical';

  const escalate = (): void => {
    const i = order.indexOf(level);
    level = order[Math.min(order.length - 1, i + 1)]!;
  };

  if (coverage < READINESS_MIN_COVERAGE) escalate();
  if (criticalUnmastered) escalate();
  return level;
}

function explain(
  overall: number,
  coverage: number,
  risk: RiskLevel,
  criticalUnmastered: boolean,
  daysRemaining: number | null,
  parts: Record<string, number>,
): Rationale {
  const lines = [`Overall readiness ${Math.round(overall * 100)}% — risk ${risk}.`];

  const weakest = Object.entries(parts).sort((a, b) => a[1] - b[1])[0];
  if (weakest) lines.push(`Weakest dimension: ${weakest[0]} at ${Math.round(weakest[1] * 100)}%.`);

  if (coverage < READINESS_MIN_COVERAGE) {
    lines.push(
      `Only ${Math.round(coverage * 100)}% of the exam's topics have any evidence, so this figure is a sample, not a measurement — risk raised accordingly.`,
    );
  }
  if (criticalUnmastered) {
    lines.push('At least one critical topic remains unmastered — risk raised accordingly.');
  }
  if (daysRemaining !== null && daysRemaining >= 0) {
    lines.push(`${daysRemaining} days remain.`);
  } else if (daysRemaining === null) {
    lines.push('No exam date is set, so retention is projected to today.');
  }

  return rationale(
    lines.join(' '),
    Object.entries(parts).map(([name, value]) => ({
      name,
      value,
      weight: READINESS_WEIGHT[name as keyof typeof READINESS_WEIGHT] ?? 0,
    })),
  );
}

function empty(reason: string): Readiness {
  return {
    conceptual: 0, recall: 0, application: 0, hardProblems: 0, transfer: 0, retention: 0,
    overall: 0, coverage: 0, risk: 'critical', daysRemaining: null, weakest: [],
    rationale: rationale(reason, []),
  };
}

// --- difficulty ladder (§10, §62) --------------------------------------------

/** The governing dimension for each stage — what must be true to move on. */
const STAGE_DIMENSION: Record<DifficultyStage, 'recall' | 'understanding' | 'application' | 'problem_solving' | 'transfer'> = {
  foundation: 'recall',
  understanding: 'understanding',
  application: 'application',
  difficult: 'application',
  very_difficult: 'problem_solving',
  hardcore: 'problem_solving',
  exam: 'problem_solving',
  exam_plus: 'transfer',
};

export interface StageDecision {
  readonly stage: DifficultyStage;
  readonly previous: DifficultyStage;
  readonly moved: 'advanced' | 'held' | 'regressed';
  /** What to actually generate: one stage above comfort, but never past unmet prerequisites. */
  readonly targetLevel: QuestionLevel;
  readonly rationale: Rationale;
}

export const STAGE_LEVEL: Record<DifficultyStage, QuestionLevel> = {
  foundation: 'foundational',
  understanding: 'basic',
  application: 'intermediate',
  difficult: 'difficult',
  very_difficult: 'very_difficult',
  hardcore: 'exam',
  exam: 'exam',
  exam_plus: 'transfer',
};

export function decideStage(input: {
  current: DifficultyStage;
  dimensions: Record<string, number>;
  /**
   * Effective evidence *behind each dimension*, not the total across all of them.
   *
   * This is the same principle as the reliability gate on mastery, applied to the ladder. A
   * dimension can read 1.0 after three correct answers while the composite is still capped at a
   * quarter, and a ladder reading the raw value would climb rungs on evidence the mastery model
   * has explicitly declined to trust. Falls back to the total when a dimension is absent.
   */
  dimensionEvidence?: Record<string, number>;
  evidence: number;
  /**
   * Attempts made at this rung's own level since arriving at it.
   *
   * The ladder is a claim about what the student can handle *at this difficulty*, and dimension
   * scores gathered at some other difficulty do not support it. Without this the ladder climbs
   * seven rungs on twelve intermediate answers, which is how a live run found it.
   */
  attemptsAtStage?: number;
  consecutiveFailures: number;
  prerequisitesMet: boolean;
}): StageDecision {
  const stages = DifficultyStages.values;
  const index = stages.indexOf(input.current);
  const governing = STAGE_DIMENSION[input.current];
  const value = input.dimensions[governing] ?? 0;
  const evidence = input.dimensionEvidence?.[governing] ?? input.evidence;
  const atStage = input.attemptsAtStage ?? STAGE_ADVANCE_MIN_AT_LEVEL;

  let next = input.current;
  let moved: StageDecision['moved'] = 'held';
  let why: string;

  if (input.consecutiveFailures >= STAGE_REGRESS_FAILURES && index > 0) {
    next = stages[index - 1]!;
    moved = 'regressed';
    why = `${input.consecutiveFailures} consecutive failures at "${input.current}" — dropping back a stage.`;
  } else if (
    value >= STAGE_ADVANCE_THRESHOLD &&
    evidence >= STAGE_ADVANCE_MIN_EVIDENCE &&
    index < stages.length - 1
  ) {
    if (atStage < STAGE_ADVANCE_MIN_AT_LEVEL) {
      why = `${governing} is high enough, but only ${atStage} of ${STAGE_ADVANCE_MIN_AT_LEVEL} attempts have been made at "${STAGE_LEVEL[input.current]}" — the ladder is a claim about this difficulty, not another one.`;
    } else if (!input.prerequisitesMet) {
      why = `${governing} is ${round(value, 2)} and would advance, but prerequisites are unmet — repairing foundations first.`;
    } else {
      next = stages[index + 1]!;
      moved = 'advanced';
      why = `${governing} reached ${round(value, 2)} with ${round(evidence, 1)} evidence behind it — advancing to "${next}".`;
    }
  } else {
    why = `${governing} is ${round(value, 2)} with ${round(evidence, 1)} evidence behind it; needs ${STAGE_ADVANCE_THRESHOLD} and ${STAGE_ADVANCE_MIN_EVIDENCE} to advance.`;
  }

  // Hardcore default (§62): aim one stage above demonstrated comfort — but only once the
  // foundations under it are sound. Aggression that skips repair produces a student who fails
  // harder, not better.
  const pushIndex = stages.indexOf(next);
  const target =
    input.prerequisitesMet && pushIndex < stages.length - 1
      ? stages[pushIndex + 1]!
      : next;

  return {
    stage: next,
    previous: input.current,
    moved,
    targetLevel: STAGE_LEVEL[target],
    rationale: rationale(why, [
      { name: governing, value, weight: 1 },
      { name: 'evidence', value: evidence, weight: 1 },
      { name: 'consecutiveFailures', value: input.consecutiveFailures, weight: 1 },
    ]),
  };
}
