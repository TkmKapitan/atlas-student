/**
 * Predicting the commute from the student's own trips (§13, §14).
 *
 * Every other source answers a different question than the one that matters. A timetable says
 * when the bus is *supposed* to leave. A routing engine says how long the road is. Neither has
 * ever seen this person walk to their stop, wait for a bus that arrives when it arrives, perhaps
 * change at a junction where the connection is sometimes missed, and walk the last stretch to a
 * building. The question is "when will *I* be there", and
 * only the record of previous mornings answers it.
 *
 * So this engine treats observations as the primary source and everything published as the
 * fallback, which is the inversion the whole design rests on.
 *
 * Three decisions carry it.
 *
 *   **The prediction is the median and the margin reaches the 90th percentile.** Not a mean
 *   plus a percentage: a commute is not symmetric. It has a floor — the bus cannot arrive
 *   before it left — and a long tail of bad mornings, so the mean sits above the typical trip
 *   while still under-covering the bad one. Median-to-p90 says something the student can check
 *   against their own week: *nine mornings in ten, this is enough*.
 *
 *   **The margin comes from the spread, not from a table.** A commute that is reliably 34
 *   minutes deserves a smaller allowance than one that is 34 on a good day and 52 on a bad one.
 *   That difference is a real fact about a bus route, it is the single most useful thing the
 *   observations contain, and no fixed percentage can see it.
 *
 *   **One weekday is allowed to be different from another.** A timetable identical on paper for
 *   all five weekdays very often is not identical in practice, and that difference is invisible
 *   to every published source. Given a month of one weekday the engine predicts that weekday; below
 *   that it pools the days and says which it did.
 *
 * Pure arithmetic over rows the service hands in. Nothing here reads a clock or a database.
 */

import { rationale, type CalendarDate, type Rationale, type DataFreshnessValue } from '@atlas/contracts';
import {
  COMMUTE_MIN_SAME_WEEKDAY,
  COMMUTE_MIN_OBSERVATIONS,
  COMMUTE_MAX_SAMPLES,
  COMMUTE_ON_TIME_TARGET,
  COMMUTE_OUTLIER_FACTOR,
  TRAVEL_MARGIN_CAP_MIN,
} from './constants.ts';
import { median, round } from './math.ts';
import { priceTravel, type TravelEstimate } from './travel.ts';

export type CommuteDirection = 'to_campus' | 'to_home';

export interface CommuteObservation {
  readonly travelledOn: CalendarDate;
  /** 0 = Sunday. */
  readonly weekday: number;
  readonly direction: CommuteDirection;
  /** Door to door. */
  readonly durationMin: number;
  /** Standing at a stop. The part a routing engine cannot model. */
  readonly waitedMin: number | null;
  readonly transfers: number;
  readonly note: string | null;
}

export type PredictionBasis =
  | 'this_weekday'
  | 'all_days'
  | 'fallback'
  | 'nothing';

export interface CommutePrediction {
  /** The typical trip. */
  readonly minutes: number;
  /** Carries the typical trip to the on-time target. */
  readonly marginMinutes: number;
  /** What to actually allow: minutes + margin. */
  readonly allowMinutes: number;
  readonly freshness: DataFreshnessValue;
  readonly basis: PredictionBasis;
  readonly samples: number;
  /** How much this journey varies, in minutes between the typical and the bad day. */
  readonly spreadMinutes: number;
  /** Typical time standing at a stop, when it has been recorded. */
  readonly typicalWaitMin: number | null;
  /** Observations excluded as one-offs, with what the student said about them. */
  readonly excluded: readonly { travelledOn: CalendarDate; durationMin: number; note: string | null }[];
  readonly rationale: Rationale;
}

export interface PredictInput {
  readonly observations: readonly CommuteObservation[];
  readonly direction: CommuteDirection;
  /** The weekday being predicted, 0 = Sunday. */
  readonly weekday: number;
  /** Only observations on or after this date are considered. */
  readonly since: CalendarDate;
  /** The timetable or routing figure to fall back on while the evidence is thin. */
  readonly fallback: TravelEstimate | null;
}

/**
 * What this journey will take.
 *
 * Weekday-specific where the evidence allows, pooled where it does not, and the published
 * fallback where there is not enough of either — announced each time, because a student who is
 * told "38 minutes" deserves to know whether that came from four of their own Wednesdays or
 * from a straight line on a map.
 */
export function predictCommute(input: PredictInput): CommutePrediction {
  const inWindow = input.observations
    .filter((o) => o.direction === input.direction && o.travelledOn >= input.since)
    .sort((a, b) => b.travelledOn.localeCompare(a.travelledOn))
    .slice(0, COMMUTE_MAX_SAMPLES);

  const sameWeekday = inWindow.filter((o) => o.weekday === input.weekday);

  if (sameWeekday.length >= COMMUTE_MIN_SAME_WEEKDAY) {
    return fromObservations(sameWeekday, 'this_weekday', input.weekday);
  }
  if (inWindow.length >= COMMUTE_MIN_OBSERVATIONS) {
    return fromObservations(inWindow, 'all_days', input.weekday);
  }
  return fromFallback(input.fallback, inWindow.length, sameWeekday.length);
}

function fromObservations(
  observations: readonly CommuteObservation[],
  basis: 'this_weekday' | 'all_days',
  weekday: number,
): CommutePrediction {
  const all = observations.map((o) => o.durationMin);
  const typical = median(all);

  // A morning three times the usual is a story — the bus never came, there was an accident —
  // and averaging it in would make every future alarm an hour early on the strength of one bad
  // day. It is excluded from the arithmetic and shown to the student instead, with whatever
  // they wrote about it, because the outlier is usually the most informative row in the table.
  const kept = observations.filter((o) => o.durationMin <= typical * COMMUTE_OUTLIER_FACTOR);
  const excluded = observations
    .filter((o) => o.durationMin > typical * COMMUTE_OUTLIER_FACTOR)
    .map((o) => ({ travelledOn: o.travelledOn, durationMin: o.durationMin, note: o.note }));

  const durations = kept.map((o) => o.durationMin);
  const minutes = round(median(durations), 1);
  const onTime = percentile(durations, COMMUTE_ON_TIME_TARGET);

  // The margin is the distance from a typical morning to a bad one, which is a property of this
  // bus route rather than a number chosen in advance.
  const spread = round(Math.max(0, onTime - minutes), 1);
  const marginMinutes = round(Math.min(Math.max(spread, 2), TRAVEL_MARGIN_CAP_MIN), 1);

  const waits = kept.map((o) => o.waitedMin).filter((w): w is number => w !== null);
  const typicalWaitMin = waits.length > 0 ? round(median(waits), 1) : null;

  return {
    minutes,
    marginMinutes,
    allowMinutes: round(minutes + marginMinutes, 1),
    freshness: 'observed',
    basis,
    samples: kept.length,
    spreadMinutes: spread,
    typicalWaitMin,
    excluded,
    rationale: explain(basis, kept.length, minutes, marginMinutes, spread, typicalWaitMin, excluded, weekday),
  };
}

function fromFallback(
  fallback: TravelEstimate | null,
  total: number,
  sameWeekday: number,
): CommutePrediction {
  const need = COMMUTE_MIN_OBSERVATIONS - total;

  if (!fallback) {
    return {
      minutes: 0,
      marginMinutes: 0,
      allowMinutes: 0,
      freshness: 'unknown',
      basis: 'nothing',
      samples: total,
      spreadMinutes: 0,
      typicalWaitMin: null,
      excluded: [],
      rationale: rationale(
        `Nothing to go on: ${total} trip${total === 1 ? '' : 's'} recorded and no timetable or route to fall back on.`,
        [{ name: 'samples', value: total, weight: 1 }],
      ),
    };
  }

  const priced = priceTravel(fallback);
  return {
    minutes: priced.minutes,
    marginMinutes: priced.marginMinutes,
    allowMinutes: priced.allowMinutes,
    freshness: priced.freshness,
    basis: 'fallback',
    samples: total,
    spreadMinutes: 0,
    typicalWaitMin: null,
    excluded: [],
    rationale: rationale(
      total === 0
        ? `No trips recorded yet, so this is ${priced.minutes} min from the published route. Log a few journeys and it will be replaced by what actually happens.`
        : `${total} trip${total === 1 ? '' : 's'} recorded — ${need} more and this switches to your own times. ` +
          `Until then, ${priced.minutes} min from the published route.` +
          (sameWeekday > 0
            ? ` ${sameWeekday} of them ${sameWeekday === 1 ? 'was' : 'were'} on this weekday.`
            : ''),
      [
        { name: 'samples', value: total, weight: 1 },
        { name: 'fallback', value: priced.minutes, weight: 1 },
      ],
    ),
  };
}

const DAY_NAME = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function explain(
  basis: 'this_weekday' | 'all_days',
  samples: number,
  minutes: number,
  margin: number,
  spread: number,
  wait: number | null,
  excluded: readonly { travelledOn: CalendarDate; durationMin: number; note: string | null }[],
  weekday: number,
): Rationale {
  const parts: string[] = [];

  parts.push(
    basis === 'this_weekday'
      ? `${minutes} min, from your last ${samples} ${DAY_NAME[weekday] ?? 'trips on this day'}${DAY_NAME[weekday] ? 's' : ''}.`
      : `${minutes} min, from your last ${samples} trips across all days.`,
  );

  parts.push(
    spread <= 3
      ? `It barely varies, so ${margin} min of slack is enough.`
      : `A bad morning runs about ${spread} min longer, so ${margin} min of slack covers nine days in ten.`,
  );

  if (wait !== null && wait > 0) {
    parts.push(`About ${wait} min of that is standing at the stop.`);
  }

  if (excluded.length > 0) {
    const worst = excluded[0]!;
    parts.push(
      `${excluded.length} one-off${excluded.length === 1 ? '' : 's'} left out — the worst was ${round(worst.durationMin, 0)} min on ${worst.travelledOn}` +
        (worst.note ? ` (${worst.note}).` : '.'),
    );
  }

  if (basis === 'all_days') {
    parts.push(
      `Not enough ${DAY_NAME[weekday] ?? 'same-day'}s yet to treat this weekday on its own.`,
    );
  }

  return rationale(parts.join(' '), [
    { name: 'typical', value: minutes, weight: 1 },
    { name: 'spread', value: spread, weight: 1 },
    { name: 'samples', value: samples, weight: 1 },
  ]);
}

/**
 * Nearest-rank percentile.
 *
 * Deliberately not interpolated: with eight observations there is no meaningful value between
 * the seventh and the eighth, and inventing one would suggest a precision the sample does not
 * have. The nearest rank is always a morning that actually happened.
 */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil(p * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))]!;
}

/**
 * What the observations say about a whole week.
 *
 * Worth having separately because the interesting question is comparative — "is Monday
 * actually worse, or does it just feel worse?" — and that is a question a single day's
 * prediction cannot answer however well it is phrased.
 */
export interface WeekdayProfile {
  readonly weekday: number;
  readonly samples: number;
  readonly typicalMinutes: number | null;
  readonly spreadMinutes: number;
}

export function weekdayProfile(
  observations: readonly CommuteObservation[],
  direction: CommuteDirection,
): WeekdayProfile[] {
  return [0, 1, 2, 3, 4, 5, 6].map((weekday) => {
    const durations = observations
      .filter((o) => o.direction === direction && o.weekday === weekday)
      .map((o) => o.durationMin);

    if (durations.length === 0) {
      return { weekday, samples: 0, typicalMinutes: null, spreadMinutes: 0 };
    }
    const typical = round(median(durations), 1);
    return {
      weekday,
      samples: durations.length,
      typicalMinutes: typical,
      spreadMinutes: round(Math.max(0, percentile(durations, COMMUTE_ON_TIME_TARGET) - typical), 1),
    };
  });
}
