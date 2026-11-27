/**
 * Evidence — the only channel through which anything can change what the system believes
 * about the student.
 *
 * AI classifies and extracts; it produces Evidence. The kernel consumes Evidence and produces
 * scores. There is deliberately no other path: no function anywhere accepts "the model says
 * mastery is 0.7". That is spec §20 and §23 expressed as a type.
 */

import { z } from 'zod';
import { idSchema, type NodeId } from './ids.ts';
import { isoInstantSchema, type IsoInstant } from './time.ts';
import {
  Dimensions,
  QuestionLevels,
  AttemptModes,
  type Dimension,
  type Tier,
} from './enums.ts';

export const evidenceSchema = z.object({
  nodeId: idSchema<'NodeId'>(),
  dimension: Dimensions.schema,
  /** Outcome in [0,1]. Partial credit is expected and normal. */
  score: z.number().min(0).max(1),
  level: QuestionLevels.schema,
  mode: AttemptModes.schema,
  /** Grader confidence. Below MIN_GRADING_CONFIDENCE this evidence is stored but not applied. */
  confidence: z.number().min(0).max(1),
  observedAt: isoInstantSchema,
  durationMs: z.number().nonnegative(),
  expectedMs: z.number().positive(),
  /** The student's own stated confidence, used for calibration analysis. */
  selfConfidence: z.number().min(0).max(1).optional(),
  attemptId: idSchema<'AttemptId'>().optional(),
});
export type Evidence = z.infer<typeof evidenceSchema>;

// --- mastery ---------------------------------------------------------------

/** A dimension's running estimate together with its own effective evidence count. */
export interface DimensionState {
  /** Current estimate in [0,1]. */
  readonly value: number;
  /** Effective (confidence-, difficulty- and recency-weighted) evidence backing `value`. */
  readonly effectiveEvidence: number;
  readonly lastUpdatedAt: IsoInstant | null;
}

export interface MasteryState {
  readonly nodeId: NodeId;
  readonly dimensions: Readonly<Record<Dimension, DimensionState>>;
  /** Inverted volatility of recent outcomes, [0,1]. A modifier, not a weighted dimension. */
  readonly consistency: number;
  /** Raw count of applied evidence items, for display. */
  readonly evidenceCount: number;
  /** Sum of effective evidence across dimensions — drives the reliability gate. */
  readonly totalEffectiveEvidence: number;
  /** Weighted, consistency-adjusted, reliability-gated composite in [0,1]. */
  readonly composite: number;
  /** Set when performance looks too good to be real (§59); caps reliability contribution. */
  readonly integrityFlag: 'normal' | 'anomalous';
  readonly lastEvidenceAt: IsoInstant | null;
  /** The last N raw scores, kept for the consistency calculation. */
  readonly recentScores: readonly number[];
  /** The last N duration/expected ratios, kept for the integrity check (§59). */
  readonly recentSpeed: readonly number[];
}

/** Why a score is what it is — computed alongside the number, never reconstructed after. */
export interface Rationale {
  readonly summary: string;
  readonly factors: readonly { name: string; value: number; weight: number; contribution: number }[];
}

export interface MasteryUpdate {
  readonly state: MasteryState;
  readonly previousComposite: number;
  readonly delta: number;
  readonly applied: boolean;
  /** Populated when `applied` is false — e.g. confidence below threshold. */
  readonly skipReason?: 'low_confidence' | 'duplicate' | 'suspended';
  readonly rationale: Rationale;
}

// --- tier ------------------------------------------------------------------

export interface TierFactors {
  readonly masteryDeficit: number;
  readonly examPressure: number;
  readonly retentionRisk: number;
  readonly errorRate: number;
  readonly prerequisiteCentrality: number;
  readonly difficulty: number;
  readonly negativeTrend: number;
}

export interface TierAssessment {
  readonly nodeId: NodeId;
  readonly tier: Tier;
  readonly score: number;
  readonly factors: TierFactors;
  readonly previousTier: Tier | null;
  readonly changed: boolean;
  readonly rationale: Rationale;
}

// --- spaced repetition -----------------------------------------------------

export interface SraItemState {
  /** Days until retrievability decays to 0.9. */
  readonly stability: number;
  /** Intrinsic difficulty, 1..10. */
  readonly difficulty: number;
  readonly reps: number;
  readonly lapses: number;
  readonly state: 'new' | 'learning' | 'review' | 'relearning' | 'suspended';
  readonly dueAt: IsoInstant | null;
  readonly lastReviewedAt: IsoInstant | null;
  readonly intervalDays: number;
}

export interface SraSchedule {
  readonly next: SraItemState;
  readonly intervalDays: number;
  readonly retrievabilityAtReview: number;
  readonly targetRetention: number;
  /** True when the interval was shortened to land before a known exam. */
  readonly clampedByExam: boolean;
  readonly rationale: Rationale;
}

// --- misc ------------------------------------------------------------------

export const RATIONALE_EMPTY: Rationale = { summary: '', factors: [] };

export function rationale(
  summary: string,
  factors: readonly { name: string; value: number; weight: number }[],
): Rationale {
  return {
    summary,
    factors: factors.map((f) => ({ ...f, contribution: f.value * f.weight })),
  };
}
