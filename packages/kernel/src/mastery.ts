/**
 * Mastery engine (LEARNING_ENGINE §2).
 *
 * Seven dimensions, each a confidence-weighted running estimate with its own effective
 * evidence count, combined into a composite that is gated on how much evidence backs it.
 *
 * The gate is the whole point. §20 requires that "one correct answer must never be enough to
 * declare mastery", and this is where that becomes arithmetic rather than a hope: with
 * reliability = N/(N+3), a single perfect attempt caps the composite at 0.25 no matter what
 * any model claims.
 */

import {
  type Evidence,
  type MasteryState,
  type MasteryUpdate,
  type DimensionState,
  type Dimension,
  type IsoInstant,
  type NodeId,
  type Rationale,
  Dimensions,
  epochMs,
  rationale,
} from '@atlas/contracts';
import {
  EVIDENCE_HALF_LIFE_DAYS,
  MIN_GRADING_CONFIDENCE,
  LEVEL_WEIGHT,
  MODE_WEIGHT,
  DIMENSION_WEIGHT,
  RELIABILITY_K,
  CONSISTENCY_FLOOR,
  CONSISTENCY_RANGE,
  RECENT_WINDOW,
  INTEGRITY_MIN_RUN,
  INTEGRITY_PERFECT_THRESHOLD,
  INTEGRITY_SPEED_RATIO,
  INTEGRITY_RELIABILITY_CAP,
} from './constants.ts';
import { clamp, stdev, median, decay, pushWindow, round } from './math.ts';

const DAY_MS = 86_400_000;

export function emptyDimension(): DimensionState {
  return { value: 0, effectiveEvidence: 0, lastUpdatedAt: null };
}

export function emptyMastery(nodeId: NodeId): MasteryState {
  const dimensions = Object.fromEntries(
    Dimensions.values.map((d) => [d, emptyDimension()]),
  ) as Record<Dimension, DimensionState>;
  return {
    nodeId,
    dimensions,
    consistency: 0,
    evidenceCount: 0,
    totalEffectiveEvidence: 0,
    composite: 0,
    integrityFlag: 'normal',
    lastEvidenceAt: null,
    recentScores: [],
    recentSpeed: [],
  };
}

/** w = confidence · levelWeight · modeWeight · recency(age of the evidence itself) */
export function evidenceWeight(e: Evidence, now: IsoInstant): number {
  const ageDays = Math.max(0, (epochMs(now) - epochMs(e.observedAt)) / DAY_MS);
  return (
    e.confidence *
    LEVEL_WEIGHT[e.level] *
    MODE_WEIGHT[e.mode] *
    decay(ageDays, EVIDENCE_HALF_LIFE_DAYS)
  );
}

/**
 * Apply one piece of evidence.
 *
 * Existing evidence *count* decays with time while the estimate itself does not, so a stale
 * belief is not forgotten outright — it simply stops resisting new evidence. A topic untouched
 * for a semester updates almost entirely from the next attempt, which is the behaviour you
 * want; a topic drilled last week does not swing on one bad morning.
 */
export function applyEvidence(
  state: MasteryState,
  e: Evidence,
  now: IsoInstant,
): MasteryUpdate {
  const previousComposite = state.composite;

  if (e.confidence < MIN_GRADING_CONFIDENCE) {
    return {
      state,
      previousComposite,
      delta: 0,
      applied: false,
      skipReason: 'low_confidence',
      rationale: rationale(
        `Evidence ignored: grader confidence ${round(e.confidence, 2)} is below the ${MIN_GRADING_CONFIDENCE} threshold. Stored for review instead.`,
        [{ name: 'confidence', value: e.confidence, weight: 1 }],
      ),
    };
  }

  const w = evidenceWeight(e, now);
  const prev = state.dimensions[e.dimension];
  const elapsedDays = prev.lastUpdatedAt
    ? Math.max(0, (epochMs(now) - epochMs(prev.lastUpdatedAt)) / DAY_MS)
    : 0;
  const decayed = prev.effectiveEvidence * decay(elapsedDays, EVIDENCE_HALF_LIFE_DAYS);

  const nextN = decayed + w;
  const nextValue = nextN === 0 ? e.score : (prev.value * decayed + e.score * w) / nextN;

  const dimensions: Record<Dimension, DimensionState> = {
    ...state.dimensions,
    [e.dimension]: {
      value: clamp(nextValue),
      effectiveEvidence: nextN,
      lastUpdatedAt: now,
    },
  };

  const recentScores = pushWindow(state.recentScores, e.score, RECENT_WINDOW);
  const speedRatio = e.expectedMs > 0 ? e.durationMs / e.expectedMs : 1;
  const recentSpeed = pushWindow(state.recentSpeed, speedRatio, RECENT_WINDOW);

  const next: MasteryState = recompute({
    ...state,
    dimensions,
    evidenceCount: state.evidenceCount + 1,
    lastEvidenceAt: now,
    recentScores,
    recentSpeed,
  });

  return {
    state: next,
    previousComposite,
    delta: round(next.composite - previousComposite),
    applied: true,
    rationale: explain(next, e, w),
  };
}

/** Recompute consistency, integrity, totals and the composite from the dimension states. */
export function recompute(state: MasteryState): MasteryState {
  const consistency = clamp(1 - 2 * stdev(state.recentScores));
  const integrityFlag = detectAnomaly(state.recentScores, state.recentSpeed);
  const totalEffectiveEvidence = Dimensions.values.reduce(
    (a, d) => a + state.dimensions[d].effectiveEvidence,
    0,
  );

  return {
    ...state,
    consistency: round(consistency),
    integrityFlag,
    totalEffectiveEvidence: round(totalEffectiveEvidence),
    composite: round(
      compositeOf(state.dimensions, consistency, totalEffectiveEvidence, integrityFlag),
    ),
  };
}

export function compositeOf(
  dimensions: Readonly<Record<Dimension, DimensionState>>,
  consistency: number,
  totalEffectiveEvidence: number,
  integrityFlag: 'normal' | 'anomalous' = 'normal',
): number {
  const base = Dimensions.values.reduce(
    (a, d) => a + DIMENSION_WEIGHT[d] * dimensions[d].value,
    0,
  );
  const consistencyFactor = CONSISTENCY_FLOOR + CONSISTENCY_RANGE * clamp(consistency);
  let reliability = totalEffectiveEvidence / (totalEffectiveEvidence + RELIABILITY_K);
  if (integrityFlag === 'anomalous') {
    reliability = Math.min(reliability, INTEGRITY_RELIABILITY_CAP);
  }
  return clamp(base * consistencyFactor * reliability);
}

/** Reliability alone, exposed so the UI can explain why a high score is still capped. */
export const reliabilityOf = (totalEffectiveEvidence: number): number =>
  totalEffectiveEvidence / (totalEffectiveEvidence + RELIABILITY_K);

/**
 * §59 — suspiciously perfect performance.
 *
 * The engine does not accuse; it caps the reliability contribution and (elsewhere) schedules
 * an unannounced verification item at a higher level. Near-perfect *and* far too fast is the
 * signature of a looked-up answer; either alone is just a student having a good day.
 */
function detectAnomaly(
  scores: readonly number[],
  speeds: readonly number[],
): 'normal' | 'anomalous' {
  if (scores.length < INTEGRITY_MIN_RUN) return 'normal';
  const run = scores.slice(-INTEGRITY_MIN_RUN);
  const allPerfect = run.every((s) => s >= INTEGRITY_PERFECT_THRESHOLD);
  if (!allPerfect) return 'normal';
  const speedRun = speeds.slice(-INTEGRITY_MIN_RUN);
  return median(speedRun) < INTEGRITY_SPEED_RATIO ? 'anomalous' : 'normal';
}

function explain(state: MasteryState, e: Evidence, w: number): Rationale {
  const reliability = reliabilityOf(state.totalEffectiveEvidence);
  const capped = state.integrityFlag === 'anomalous';
  const parts = [
    `${e.dimension} evidence at ${e.level} level (score ${round(e.score, 2)}, weight ${round(w, 2)}).`,
    `Composite is gated at ${Math.round(reliability * 100)}% by ${round(state.totalEffectiveEvidence, 1)} effective evidence.`,
  ];
  if (capped) parts.push('Reliability capped: recent run is near-perfect and unusually fast.');

  return rationale(parts.join(' '), [
    { name: 'score', value: e.score, weight: w },
    { name: 'consistency', value: state.consistency, weight: CONSISTENCY_RANGE },
    { name: 'reliability', value: reliability, weight: 1 },
  ]);
}

// --- retention projection ---------------------------------------------------

/**
 * Retention is not a stored constant — it is projected from SRA state whenever read, so
 * mastery falls on its own when a topic is not revisited. That decay is what makes retention
 * risk (§23) and the "Comeback" achievement (§46) mean anything.
 */
export function projectRetention(
  stability: number,
  lastReviewedAt: IsoInstant | null,
  at: IsoInstant,
  factor = 19 / 81,
  decayExp = -0.5,
): number {
  if (!lastReviewedAt || stability <= 0) return 0;
  const elapsedDays = Math.max(0, (epochMs(at) - epochMs(lastReviewedAt)) / DAY_MS);
  return clamp((1 + (factor * elapsedDays) / stability) ** decayExp);
}

/** Mastery as it will stand at a future date, given the topic is not revisited before then. */
export function projectComposite(
  state: MasteryState,
  retentionAtDate: number,
): number {
  const dimensions: Record<Dimension, DimensionState> = {
    ...state.dimensions,
    retention: { ...state.dimensions.retention, value: clamp(retentionAtDate) },
  };
  return round(
    compositeOf(
      dimensions,
      state.consistency,
      state.totalEffectiveEvidence,
      state.integrityFlag,
    ),
  );
}
