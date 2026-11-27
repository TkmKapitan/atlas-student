/**
 * Tier engine (LEARNING_ENGINE §3).
 *
 * S/A/B/C/D is the student's answer to "what should I worry about?", so it must be defensible.
 * §23 forbids tier being "solely an LLM opinion": here it is a weighted sum of seven measured
 * factors, and every assignment carries the factor vector that produced it.
 *
 * Two guards stop it from being annoying as well as wrong:
 *   - hysteresis, so a node does not flap between A and B on every single attempt
 *   - a D gate on evidence, because "unknown" is not "mastered"
 */

import {
  type Tier,
  type TierFactors,
  type TierAssessment,
  type NodeId,
  type IsoInstant,
  type Rationale,
  epochMs,
  rationale,
} from '@atlas/contracts';
import {
  TIER_WEIGHT,
  TIER_THRESHOLD,
  TIER_HYSTERESIS,
  TIER_D_MIN_COMPOSITE,
  TIER_D_MIN_EVIDENCE,
  EXAM_PROXIMITY,
  EXAM_PROXIMITY_FAR,
} from './constants.ts';
import { clamp, round } from './math.ts';

const DAY_MS = 86_400_000;

export interface TierInput {
  readonly nodeId: NodeId;
  readonly composite: number;
  readonly effectiveEvidence: number;
  /** How much this node matters for the nearest relevant exam, 0..1. */
  readonly examRelevance: number;
  readonly examAt: IsoInstant | null;
  /** Retrievability projected a few days out — the risk of forgetting, not today's recall. */
  readonly retrievabilitySoon: number;
  /** Recent errors ÷ recent attempts. */
  readonly errorRate: number;
  /** Normalised count of downstream dependents in the knowledge graph, 0..1. */
  readonly prerequisiteCentrality: number;
  readonly difficulty: number;
  /** Composite as it stood ~14 days ago, for trend. Null when there is no history yet. */
  readonly compositeBefore: number | null;
  readonly previousTier: Tier | null;
  readonly previousScore?: number;
}

/**
 * Exam pressure curve. An unknown exam date yields the "far" value rather than zero: a course
 * with an unscheduled final is not risk-free, it is merely unscheduled (§34).
 */
export function examProximity(examAt: IsoInstant | null, now: IsoInstant): number {
  if (!examAt) return EXAM_PROXIMITY_FAR;
  const days = (epochMs(examAt) - epochMs(now)) / DAY_MS;
  if (days < 0) return 0; // already sat — no pressure from this one
  for (const band of EXAM_PROXIMITY) {
    if (days <= band.withinDays) return band.value;
  }
  return EXAM_PROXIMITY_FAR;
}

export function computeFactors(input: TierInput, now: IsoInstant): TierFactors {
  return {
    masteryDeficit: clamp(1 - input.composite),
    examPressure: clamp(input.examRelevance) * examProximity(input.examAt, now),
    retentionRisk: clamp(1 - input.retrievabilitySoon),
    errorRate: clamp(input.errorRate),
    prerequisiteCentrality: clamp(input.prerequisiteCentrality),
    difficulty: clamp(input.difficulty),
    negativeTrend:
      input.compositeBefore === null ? 0 : clamp(input.compositeBefore - input.composite),
  };
}

export const scoreOf = (f: TierFactors): number =>
  round(
    clamp(
      f.masteryDeficit * TIER_WEIGHT.masteryDeficit +
        f.examPressure * TIER_WEIGHT.examPressure +
        f.retentionRisk * TIER_WEIGHT.retentionRisk +
        f.errorRate * TIER_WEIGHT.errorRate +
        f.prerequisiteCentrality * TIER_WEIGHT.prerequisiteCentrality +
        f.difficulty * TIER_WEIGHT.difficulty +
        f.negativeTrend * TIER_WEIGHT.negativeTrend,
    ),
  );

/** Raw banding, before the D gate and hysteresis are applied. */
function bandFor(score: number): Tier {
  if (score >= TIER_THRESHOLD.S) return 'S';
  if (score >= TIER_THRESHOLD.A) return 'A';
  if (score >= TIER_THRESHOLD.B) return 'B';
  if (score >= TIER_THRESHOLD.C) return 'C';
  return 'D';
}

export function assessTier(input: TierInput, now: IsoInstant): TierAssessment {
  const factors = computeFactors(input, now);
  const score = scoreOf(factors);
  let tier = bandFor(score);

  // D means "Mastered". A node nobody has ever tested also scores low — and calling that
  // mastered would quietly hide the largest gaps in the student's knowledge.
  const dGateMet =
    input.composite >= TIER_D_MIN_COMPOSITE && input.effectiveEvidence >= TIER_D_MIN_EVIDENCE;
  if (tier === 'D' && !dGateMet) tier = 'C';

  // Hysteresis: hold the previous tier unless the score has moved past the boundary by a
  // margin. Without this, one attempt flips a node back and forth and the priority list churns.
  if (input.previousTier && tier !== input.previousTier) {
    const held = withinHysteresis(score, input.previousTier);
    if (held && !(input.previousTier === 'D' && !dGateMet)) tier = input.previousTier;
  }

  return {
    nodeId: input.nodeId,
    tier,
    score,
    factors,
    previousTier: input.previousTier,
    changed: tier !== input.previousTier,
    rationale: explain(tier, score, factors, dGateMet, input),
  };
}

function withinHysteresis(score: number, previous: Tier): boolean {
  const lower = previous === 'D' ? 0 : TIER_THRESHOLD[previous as Exclude<Tier, 'D'>];
  const upper = { S: 1.01, A: TIER_THRESHOLD.S, B: TIER_THRESHOLD.A, C: TIER_THRESHOLD.B, D: TIER_THRESHOLD.C }[
    previous
  ];
  return score >= lower - TIER_HYSTERESIS && score <= upper + TIER_HYSTERESIS;
}

const FACTOR_LABEL: Record<keyof TierFactors, string> = {
  masteryDeficit: 'unmastered material',
  examPressure: 'exam pressure',
  retentionRisk: 'risk of forgetting',
  errorRate: 'recent error rate',
  prerequisiteCentrality: 'other topics depend on it',
  difficulty: 'intrinsic difficulty',
  negativeTrend: 'declining performance',
};

function explain(
  tier: Tier,
  score: number,
  factors: TierFactors,
  dGateMet: boolean,
  input: TierInput,
): Rationale {
  const entries = (Object.keys(factors) as (keyof TierFactors)[])
    .map((k) => ({ name: k, value: factors[k], weight: TIER_WEIGHT[k] }))
    .sort((a, b) => b.value * b.weight - a.value * a.weight);

  const top = entries
    .filter((e) => e.value * e.weight > 0.02)
    .slice(0, 3)
    .map((e) => FACTOR_LABEL[e.name as keyof TierFactors]);

  const meaning: Record<Tier, string> = {
    S: 'Critical',
    A: 'High priority',
    B: 'Important',
    C: 'Maintenance',
    D: 'Mastered',
  };

  let summary = `${tier} — ${meaning[tier]} (score ${score}).`;
  summary += top.length ? ` Driven by ${top.join(', ')}.` : ' No significant pressure.';
  if (!dGateMet && tier === 'C') {
    summary += ` Not marked Mastered: needs composite ≥ ${TIER_D_MIN_COMPOSITE} with ≥ ${TIER_D_MIN_EVIDENCE} effective evidence (currently ${round(input.composite, 2)} / ${round(input.effectiveEvidence, 1)}).`;
  }

  return rationale(summary, entries);
}
