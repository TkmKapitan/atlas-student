/**
 * Focus sessions, and the calibration they make possible (spec §35, §45).
 *
 * §35 says a focus session is measured by **outcome completion, not elapsed time**, and that
 * one sentence rules out almost every focus feature ever shipped. A Pomodoro timer measures
 * endurance. A "you focused for 47 minutes" badge measures attendance. Both reward sitting
 * still, which is exactly the behaviour a student should be sceptical of — and rewarding it is
 * how a study tool quietly teaches someone that being busy is the same as getting better.
 *
 * So the headline number here is `outcomePct`: of what this session set out to finish, how much
 * is finished. Minutes are recorded because they are needed for the second idea below, and they
 * are never the verdict.
 *
 * The second idea is the one that changes the rest of the system. Every daily plan is sized by
 * estimates ATLAS made up, and nothing has ever checked them. A student who reliably takes half
 * again as long as predicted has been handed an impossible day, every day, and then told they
 * underachieved — a failure of the planner presented to them as a failure of theirs. Sessions
 * measure the gap, and `calibratePace` turns a run of them into a multiplier the planner can apply,
 * gated on evidence so two slow afternoons cannot rewrite the term.
 *
 * Pure arithmetic. No clock, no IO; the service hands in what it read.
 */

import { rationale, type IsoInstant, type Rationale } from '@atlas/contracts';
import {
  FOCUS_MIN_SESSIONS_TO_CALIBRATE,
  FOCUS_CALIBRATION_RELIABILITY_K,
  FOCUS_CALIBRATION_MIN,
  FOCUS_CALIBRATION_MAX,
  FOCUS_OVERRIDE_HEAVY_PER_HOUR,
  FOCUS_MIN_OVERRIDES_TO_DIAGNOSE,
  FOCUS_MIN_MINUTES_TO_DIAGNOSE,
  FOCUS_MIN_MEASURABLE_MINUTES,
} from './constants.ts';
import { clamp, round, median } from './math.ts';

// --- a session ---------------------------------------------------------------

export type OverrideKind = 'distraction' | 'stuck' | 'interrupted' | 'break' | 'other';

export interface SessionOverride {
  readonly kind: OverrideKind;
  readonly reason: string | null;
  readonly at: IsoInstant;
}

export interface SessionOutcome {
  readonly taskId: string;
  readonly title: string;
  readonly estMinutes: number;
  readonly done: boolean;
  /** Measured only for tasks that were actually worked on and finished. */
  readonly actualMinutes: number | null;
}

export interface SessionInput {
  readonly startedAt: IsoInstant;
  readonly endedAt: IsoInstant;
  readonly outcomes: readonly SessionOutcome[];
  readonly overrides: readonly SessionOverride[];
  /** Notifications held back rather than shown during the session (§45). */
  readonly heldCount: number;
}

export interface SessionSummary {
  readonly elapsedMinutes: number;
  readonly committed: number;
  readonly completed: number;
  /** The verdict. Outcome completion, never a share of a clock (§35). */
  readonly outcomePct: number;
  readonly overrides: number;
  readonly overridesPerHour: number;
  /** The kind of break that happened most, when there were any. */
  readonly dominantOverride: OverrideKind | null;
  readonly heldCount: number;
  /** Estimated minutes against measured minutes across the finished outcomes. */
  readonly estimatedMinutes: number;
  readonly measuredMinutes: number;
  readonly rationale: Rationale;
}

export function summariseSession(input: SessionInput): SessionSummary {
  const elapsedMinutes = round(
    Math.max(0, (Date.parse(input.endedAt) - Date.parse(input.startedAt)) / 60_000),
    1,
  );

  const committed = input.outcomes.length;
  const done = input.outcomes.filter((o) => o.done);
  const completed = done.length;

  const estimatedMinutes = round(
    done.reduce((sum, o) => sum + o.estMinutes, 0),
    1,
  );
  const measuredMinutes = round(
    done.reduce((sum, o) => sum + (o.actualMinutes ?? 0), 0),
    1,
  );

  const overrides = input.overrides.length;
  const hours = Math.max(elapsedMinutes, 1) / 60;
  const overridesPerHour = round(overrides / hours, 2);

  return {
    elapsedMinutes,
    committed,
    completed,
    outcomePct: committed === 0 ? 0 : round(completed / committed, 3),
    overrides,
    overridesPerHour,
    dominantOverride: dominantKind(input.overrides),
    heldCount: input.heldCount,
    estimatedMinutes,
    measuredMinutes,
    rationale: explainSession(
      committed,
      completed,
      elapsedMinutes,
      overrides,
      overridesPerHour,
      dominantKind(input.overrides),
      input.heldCount,
      estimatedMinutes,
      measuredMinutes,
    ),
  };
}

function dominantKind(overrides: readonly SessionOverride[]): OverrideKind | null {
  if (overrides.length === 0) return null;
  const counts = new Map<OverrideKind, number>();
  for (const o of overrides) counts.set(o.kind, (counts.get(o.kind) ?? 0) + 1);
  // Ties break on the fixed order below rather than on insertion, so the same session always
  // reports the same thing.
  const order: OverrideKind[] = ['distraction', 'stuck', 'interrupted', 'break', 'other'];
  let best: OverrideKind = order[0]!;
  for (const kind of order) if ((counts.get(kind) ?? 0) > (counts.get(best) ?? 0)) best = kind;
  return counts.get(best) === 0 ? null : best;
}

/**
 * What a session was, said plainly.
 *
 * The two things worth naming are what got finished and what kept breaking it, and they are
 * named in that order. A session that broke nine times and finished everything is a success
 * with a note; a session that never broke and finished nothing is not a success at all, which
 * is the judgement a timer would have got backwards.
 */
function explainSession(
  committed: number,
  completed: number,
  elapsed: number,
  overrides: number,
  perHour: number,
  dominant: OverrideKind | null,
  held: number,
  estimated: number,
  measured: number,
): Rationale {
  const parts: string[] = [];

  if (committed === 0) {
    parts.push('Nothing was committed to this session, so there is nothing to report.');
  } else if (completed === committed) {
    parts.push(`All ${committed} finished.`);
  } else {
    parts.push(`${completed} of ${committed} finished.`);
  }

  if (committed > 0) parts.push(`${round(elapsed, 0)} min, which is not the score.`);

  if (overrides > 0) {
    parts.push(
      `Focus broke ${overrides} time${overrides === 1 ? '' : 's'}` +
        (dominant ? ` — mostly ${OVERRIDE_WORD[dominant]}.` : '.'),
    );
    // A rate needs enough of both to be one. Diagnosing the material from a single break in a
    // forty-second session is a confident claim from one data point.
    const rateIsReal =
      overrides >= FOCUS_MIN_OVERRIDES_TO_DIAGNOSE && elapsed >= FOCUS_MIN_MINUTES_TO_DIAGNOSE;
    if (rateIsReal && perHour >= FOCUS_OVERRIDE_HEAVY_PER_HOUR) {
      parts.push(
        dominant === 'stuck'
          ? 'That rate usually means the material is above where you are, not that you were distracted.'
          : 'That is often the room rather than the person.',
      );
    }
  }

  if (held > 0) {
    parts.push(`${held} interruption${held === 1 ? ' was' : 's were'} held back until now.`);
  }

  if (completed > 0 && measured >= FOCUS_MIN_MEASURABLE_MINUTES && estimated > 0) {
    const ratio = measured / estimated;
    if (ratio >= 1.15) {
      parts.push(`It took ${round(ratio, 2)}× as long as planned — the plan was wrong, not you.`);
    } else if (ratio <= 0.85) {
      parts.push(`It took ${round(ratio, 2)}× the planned time.`);
    }
  }

  return rationale(parts.join(' '), [
    { name: 'committed', value: committed, weight: 1 },
    { name: 'completed', value: completed, weight: 1 },
    { name: 'overrides', value: overrides, weight: 1 },
    { name: 'minutes', value: elapsed, weight: 0 },
  ]);
}

const OVERRIDE_WORD: Readonly<Record<OverrideKind, string>> = {
  distraction: 'something else pulling your attention',
  stuck: 'being stuck',
  interrupted: 'being interrupted',
  break: 'taking a break',
  other: 'reasons you did not classify',
};

// --- calibration -------------------------------------------------------------

export interface PaceSample {
  readonly estMinutes: number;
  readonly actualMinutes: number;
}

export interface PaceCalibration {
  /** Multiply a planner estimate by this to get what it will really cost. */
  readonly factor: number;
  /** The raw measured ratio, before the reliability gate. */
  readonly observed: number;
  readonly samples: number;
  /** False until there is enough evidence to act on. */
  readonly measured: boolean;
  readonly rationale: Rationale;
}

/**
 * How wrong the planner's estimates are for this student.
 *
 * The **median** ratio, not the mean: one task abandoned and finished three days later is a
 * 40× outlier that would drag a mean into nonsense, and the interesting quantity is what a
 * typical task costs rather than what the worst one did.
 *
 * The result is pulled towards 1 by the same reliability gate the mastery engine uses —
 * `n/(n+k)` — so early evidence nudges the plan rather than rewriting it, and it is bounded to
 * [0.6, 2.0] because beyond that range the honest conclusion is that something other than pace
 * is going on and a multiplier is the wrong instrument.
 *
 * Below the minimum it reports `measured: false` and a factor of exactly 1. Saying "not enough
 * evidence" is the whole point (§60): a personalisation built on three data points is a guess
 * wearing a number.
 */
export function calibratePace(samples: readonly PaceSample[]): PaceCalibration {
  const usable = samples.filter((s) => s.estMinutes > 0 && s.actualMinutes > 0);
  const ratios = usable.map((s) => s.actualMinutes / s.estMinutes);
  const n = ratios.length;

  if (n === 0) {
    return {
      factor: 1,
      observed: 1,
      samples: 0,
      measured: false,
      rationale: rationale('Nothing measured yet, so plans are sized as written.', [
        { name: 'samples', value: 0, weight: 1 },
      ]),
    };
  }

  const observed = round(median(ratios), 3);

  if (n < FOCUS_MIN_SESSIONS_TO_CALIBRATE) {
    return {
      factor: 1,
      observed,
      samples: n,
      measured: false,
      rationale: rationale(
        `${n} of ${FOCUS_MIN_SESSIONS_TO_CALIBRATE} measurements needed. So far the work has taken ${observed}× the planned time, which is not yet enough to act on.`,
        [{ name: 'samples', value: n, weight: 1 }, { name: 'observed', value: observed, weight: 1 }],
      ),
    };
  }

  const reliability = n / (n + FOCUS_CALIBRATION_RELIABILITY_K);
  const pulled = 1 + (observed - 1) * reliability;
  const factor = round(clamp(pulled, FOCUS_CALIBRATION_MIN, FOCUS_CALIBRATION_MAX), 3);

  return {
    factor,
    observed,
    samples: n,
    measured: true,
    rationale: rationale(
      factor > 1.02
        ? `Across ${n} measured tasks the work has taken ${observed}× as long as planned, so days are now sized ${factor}× — the estimates were wrong, and it is the estimates that get fixed.`
        : factor < 0.98
          ? `Across ${n} measured tasks the work has taken ${observed}× the planned time, so days are now sized ${factor}× and can hold a little more.`
          : `Across ${n} measured tasks the estimates have been about right.`,
      [
        { name: 'observed', value: observed, weight: 1 },
        { name: 'reliability', value: round(reliability, 3), weight: 1 },
        { name: 'factor', value: factor, weight: 1 },
      ],
    ),
  };
}
