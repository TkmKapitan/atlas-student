/**
 * Spaced repetition (LEARNING_ENGINE §4).
 *
 * FSRS-style scheduling on three state variables: stability S (days until retrievability
 * falls to 0.9), difficulty D (1–10), and retrievability R (probability of recall now).
 *
 * Two deliberate departures from stock FSRS, both driven by the mission:
 *
 *   1. Target retention is dynamic. Cramming for Thursday and retaining for a career are
 *      different optimisation problems; one constant cannot serve both.
 *   2. Intervals are clamped by the exam date. A scheduler that is optimal in the abstract
 *      and useless for Thursday's midterm has failed.
 */

import {
  type IsoInstant,
  type SraItemState,
  type SraSchedule,
  type SraRating,
  type Tier,
  type Rationale,
  SRA_RATING_VALUE,
  epochMs,
  instant,
  rationale,
} from '@atlas/contracts';
import {
  FSRS_W,
  FSRS_DECAY,
  FSRS_FACTOR,
  SRA_MIN_STABILITY,
  SRA_MAX_STABILITY,
  SRA_MIN_DIFFICULTY,
  SRA_MAX_DIFFICULTY,
  SRA_MAX_INTERVAL_DAYS,
  RETENTION_TARGET,
  RETENTION_EXAM_IMMINENT_DAYS,
} from './constants.ts';
import { clamp, round } from './math.ts';

const DAY_MS = 86_400_000;
const w = (i: number): number => FSRS_W[i]!;

export function newSraItem(): SraItemState {
  return {
    stability: 0,
    difficulty: 5,
    reps: 0,
    lapses: 0,
    state: 'new',
    dueAt: null,
    lastReviewedAt: null,
    intervalDays: 0,
  };
}

// --- core FSRS functions ----------------------------------------------------

/** Probability of successful recall after `elapsedDays` given stability `s`. */
export function retrievability(elapsedDays: number, s: number): number {
  if (s <= 0) return 0;
  return clamp((1 + (FSRS_FACTOR * Math.max(0, elapsedDays)) / s) ** FSRS_DECAY);
}

/** Days until retrievability decays to `target`. */
export function intervalFor(s: number, target: number): number {
  const r = clamp(target, 0.5, 0.995);
  return (s / FSRS_FACTOR) * (r ** (1 / FSRS_DECAY) - 1);
}

const initialStability = (g: number): number =>
  clamp(w(g - 1), SRA_MIN_STABILITY, SRA_MAX_STABILITY);

const initialDifficulty = (g: number): number =>
  clamp(w(4) - Math.exp(w(5) * (g - 1)) + 1, SRA_MIN_DIFFICULTY, SRA_MAX_DIFFICULTY);

function nextDifficulty(d: number, g: number): number {
  // Linear damping keeps difficulty from saturating at the extremes...
  const delta = -w(6) * (g - 3);
  const damped = d + delta * ((10 - d) / 9);
  // ...and mean reversion toward D0(easy) stops a run of bad days permanently condemning
  // an item that is not actually hard.
  const reverted = w(7) * initialDifficulty(4) + (1 - w(7)) * damped;
  return clamp(reverted, SRA_MIN_DIFFICULTY, SRA_MAX_DIFFICULTY);
}

function stabilityOnSuccess(s: number, d: number, r: number, g: number): number {
  const hardPenalty = g === 2 ? w(15) : 1;
  const easyBonus = g === 4 ? w(16) : 1;
  const growth =
    Math.exp(w(8)) *
    (11 - d) *
    s ** -w(9) *
    (Math.exp(w(10) * (1 - r)) - 1) *
    hardPenalty *
    easyBonus;
  return clamp(s * (1 + growth), SRA_MIN_STABILITY, SRA_MAX_STABILITY);
}

function stabilityOnLapse(s: number, d: number, r: number): number {
  const next = w(11) * d ** -w(12) * ((s + 1) ** w(13) - 1) * Math.exp(w(14) * (1 - r));
  // A lapse must never *increase* stability — FSRS-5 caps the post-lapse value at the prior.
  return clamp(Math.min(next, s), SRA_MIN_STABILITY, SRA_MAX_STABILITY);
}

// --- target retention -------------------------------------------------------

export interface ScheduleContext {
  readonly tier?: Tier;
  readonly examAt?: IsoInstant | null;
  readonly examRelevant?: boolean;
}

/**
 * Dynamic target retention (§4.1). Higher target ⇒ shorter interval ⇒ more review.
 * D-tier items get a *lower* target on purpose: maintenance should stop consuming the
 * student's time once something is genuinely mastered.
 */
export function targetRetention(ctx: ScheduleContext, now: IsoInstant): number {
  const daysToExam =
    ctx.examAt != null ? (epochMs(ctx.examAt) - epochMs(now)) / DAY_MS : Number.POSITIVE_INFINITY;

  if (
    ctx.examRelevant &&
    daysToExam >= 0 &&
    daysToExam <= RETENTION_EXAM_IMMINENT_DAYS
  ) {
    return RETENTION_TARGET.examImminent;
  }
  if (ctx.tier === 'S' || ctx.tier === 'A') return RETENTION_TARGET.highTier;
  if (ctx.tier === 'D') return RETENTION_TARGET.maintenance;
  return RETENTION_TARGET.default;
}

// --- the scheduler ----------------------------------------------------------

export function review(
  item: SraItemState,
  rating: SraRating,
  now: IsoInstant,
  ctx: ScheduleContext = {},
): SraSchedule {
  const g = SRA_RATING_VALUE[rating];
  const isNew = item.state === 'new' || item.stability <= 0 || item.lastReviewedAt === null;

  const elapsedDays = item.lastReviewedAt
    ? Math.max(0, (epochMs(now) - epochMs(item.lastReviewedAt)) / DAY_MS)
    : 0;
  const r = isNew ? 0 : retrievability(elapsedDays, item.stability);

  const difficulty = isNew ? initialDifficulty(g) : nextDifficulty(item.difficulty, g);
  const stability = isNew
    ? initialStability(g)
    : g === 1
      ? stabilityOnLapse(item.stability, difficulty, r)
      : stabilityOnSuccess(item.stability, difficulty, r, g);

  const target = targetRetention(ctx, now);
  const rawInterval = clamp(intervalFor(stability, target), 1 / 24, SRA_MAX_INTERVAL_DAYS);

  const { intervalDays, clampedByExam } = clampToExam(rawInterval, now, ctx);

  const nextState: SraItemState['state'] =
    g === 1 ? 'relearning' : isNew ? 'learning' : item.state === 'relearning' ? 'review' : 'review';

  const next: SraItemState = {
    stability: round(stability, 6),
    difficulty: round(difficulty, 6),
    reps: item.reps + 1,
    lapses: item.lapses + (g === 1 ? 1 : 0),
    state: nextState,
    dueAt: instant(epochMs(now) + intervalDays * DAY_MS),
    lastReviewedAt: now,
    intervalDays: round(intervalDays, 4),
  };

  return {
    next,
    intervalDays: next.intervalDays,
    retrievabilityAtReview: round(r, 4),
    targetRetention: target,
    clampedByExam,
    rationale: explain(item, next, rating, r, target, clampedByExam),
  };
}

/**
 * An item scheduled to reappear *after* the exam it matters for is rescheduled to land
 * before it. Placed at 60% of the remaining time so it still gets maximum spacing benefit
 * while leaving room to act on a failure.
 */
function clampToExam(
  intervalDays: number,
  now: IsoInstant,
  ctx: ScheduleContext,
): { intervalDays: number; clampedByExam: boolean } {
  if (!ctx.examAt || !ctx.examRelevant) return { intervalDays, clampedByExam: false };
  const daysToExam = (epochMs(ctx.examAt) - epochMs(now)) / DAY_MS;
  if (daysToExam <= 0 || intervalDays <= daysToExam) {
    return { intervalDays, clampedByExam: false };
  }
  return { intervalDays: Math.max(1 / 24, daysToExam * 0.6), clampedByExam: true };
}

/** Items due at or before `at`, most overdue first. */
export function isDue(item: SraItemState, at: IsoInstant): boolean {
  if (item.state === 'suspended') return false;
  if (item.dueAt === null) return true; // never scheduled — a new item is always due
  return epochMs(item.dueAt) <= epochMs(at);
}

export function overdueDays(item: SraItemState, at: IsoInstant): number {
  if (item.dueAt === null) return 0;
  return Math.max(0, (epochMs(at) - epochMs(item.dueAt)) / DAY_MS);
}

/** Current retrievability, for retention risk in the tier engine. */
export function currentRetrievability(item: SraItemState, at: IsoInstant): number {
  if (!item.lastReviewedAt || item.stability <= 0) return 0;
  const elapsed = (epochMs(at) - epochMs(item.lastReviewedAt)) / DAY_MS;
  return retrievability(elapsed, item.stability);
}

function explain(
  before: SraItemState,
  after: SraItemState,
  rating: SraRating,
  r: number,
  target: number,
  clamped: boolean,
): Rationale {
  const parts = [
    `Rated "${rating}" at ${Math.round(r * 100)}% recall probability.`,
    `Stability ${round(before.stability, 1)} → ${round(after.stability, 1)} days;`,
    `next review in ${round(after.intervalDays, 1)} days at a ${Math.round(target * 100)}% retention target.`,
  ];
  if (clamped) parts.push('Interval shortened to land before the exam.');
  return rationale(parts.join(' '), [
    { name: 'retrievability', value: r, weight: 1 },
    { name: 'stability', value: after.stability, weight: 1 },
    { name: 'difficulty', value: after.difficulty, weight: 1 },
  ]);
}
