/**
 * Travel and the shape of the day (spec §13, §14).
 *
 * The engine exists because of one arithmetic mistake every student makes and no calendar
 * corrects: a 09:00 lecture is not a 09:00 commitment. It is a 07:35 commitment, and the day
 * that contains it does not hold three hours of study however much the profile says it does.
 *
 * Three ideas carry this file.
 *
 *   **Uncertainty is priced, not hidden.** §13 forbids presenting an estimate as live data.
 *   The obvious reading is about labels; the load-bearing one is about behaviour. A live
 *   transit figure and a straight-line guess must not produce the same alarm. So the margin
 *   is a function of freshness, and it is reported *beside* the travel time rather than added
 *   into it — "22 minutes, plus 6 because this is a guess", never an invented 28.
 *
 *   **Time is subtracted, not assumed.** The day's usable study time is what is left of the
 *   waking window after commitments, travel, and getting ready. A day with four hours of
 *   lectures across two campuses does not contain the same capacity as a day at home, and a
 *   planner that pretends otherwise produces a plan that fails at 18:00 every time.
 *
 *   **Fragments are not sessions.** Eleven minutes between lectures is a walk to the next
 *   room, not a study block. Counting it inflates the day by exactly the minutes the student
 *   cannot use, which is the failure mode this engine exists to remove.
 *
 * Everything here is pure arithmetic over instants supplied by the caller. Nothing reads a
 * clock, calls a routing provider, or knows what a database is; the service layer looks the
 * journeys up and hands them in, which is what lets "a Tuesday with a clash" be a fixture.
 */

import {
  addMinutes,
  minutesBetween,
  epochMs,
  rationale,
  type IsoInstant,
  type CalendarDate,
  type Rationale,
  type DataFreshnessValue,
} from '@atlas/contracts';
import {
  TRAVEL_MARGIN_SHARE,
  TRAVEL_MARGIN_FLOOR_MIN,
  TRAVEL_MARGIN_CAP_MIN,
  MIN_STUDY_BLOCK_MIN,
  CAMPUS_SETTLE_MIN,
  DAY_WINDOW_START_MIN,
  DAY_WINDOW_END_MIN,
  MIN_REVIEWABLE_LEG_MIN,
  LEAVE_NOW_WINDOW_MIN,
  FATIGUE_FREE_AWAY_MIN,
  FATIGUE_MIN_PER_HOUR_AWAY,
  MAX_FATIGUE_SHARE,
  TRAVEL_SPEED_KMH,
  TRAVEL_DETOUR_FACTOR,
  TRAVEL_OVERHEAD_MIN,
  DEFAULT_PREP_MINUTES,
  DEFAULT_BUFFER_MINUTES,
  DEFAULT_DAILY_CAPACITY_MIN,
} from './constants.ts';
import { round } from './math.ts';

// --- journeys ----------------------------------------------------------------

export type TravelMode = 'walk' | 'cycle' | 'drive' | 'transit' | 'rideshare' | 'unknown';

/**
 * Modes in which the student's hands and eyes are free.
 *
 * The distinction earns its place because it changes what can be *offered*: twenty minutes on
 * a tram is twenty minutes of retrieval practice, and twenty minutes driving is twenty minutes
 * of driving. It never adds to capacity — a bus is a poor desk — but the planner can put
 * something small there instead of leaving it blank.
 */
const HANDS_FREE: ReadonlySet<TravelMode> = new Set<TravelMode>(['transit', 'rideshare']);

export interface TravelLeg {
  readonly mode: TravelMode;
  readonly minutes: number;
  readonly description?: string;
}

export interface TravelEstimate {
  readonly minutes: number;
  /** Where the number came from. Never inferred, never upgraded (§13). */
  readonly freshness: DataFreshnessValue;
  readonly legs?: readonly TravelLeg[];
  readonly provider?: string | null;
  /**
   * Slack the source worked out for itself, when it could.
   *
   * A prediction built from the student's own trips knows how much this journey actually varies
   * — a commute that is reliably 34 minutes deserves a smaller allowance than one that is 34 on
   * a good day and 52 on a bad one. Pricing that by a table keyed on freshness would discard
   * the best thing the observations contain, so a source that measured its own uncertainty gets
   * to keep it.
   */
  readonly knownMarginMinutes?: number;
}

/** A journey with its uncertainty priced. */
export interface PricedTravel extends TravelEstimate {
  readonly marginMinutes: number;
  /** travel + margin: what to actually allow. Kept distinct from `minutes` on purpose. */
  readonly allowMinutes: number;
  readonly marginCapped: boolean;
  /** Minutes of this journey a student could plausibly revise through. */
  readonly reviewableMinutes: number;
}

/**
 * Add the slack an estimate of this quality deserves.
 *
 * Proportional with a floor, because both failure modes are real: a percentage alone gives a
 * five-minute walk a one-minute margin, and a floor alone gives a two-hour train the same
 * margin as the walk. Capped, because past half an hour the honest answer is that the estimate
 * is not good enough, and an earlier alarm does not fix a missing timetable.
 */
export function priceTravel(estimate: TravelEstimate): PricedTravel {
  const minutes = Math.max(0, estimate.minutes);
  const share = TRAVEL_MARGIN_SHARE[estimate.freshness];
  const floor = TRAVEL_MARGIN_FLOOR_MIN[estimate.freshness];

  // Whole minutes, rounded up. A margin is slack, so the conservative direction is free, and
  // an alarm set for 06:27:24 reads as a machine that has mistaken precision for accuracy.
  const wanted =
    estimate.knownMarginMinutes !== undefined && estimate.knownMarginMinutes >= 0
      ? estimate.knownMarginMinutes
      : Math.max(floor, minutes * share);
  const marginMinutes = Math.ceil(Math.min(wanted, TRAVEL_MARGIN_CAP_MIN));

  const reviewableMinutes = round(
    (estimate.legs ?? [])
      .filter((leg) => HANDS_FREE.has(leg.mode) && leg.minutes >= MIN_REVIEWABLE_LEG_MIN)
      .reduce((sum, leg) => sum + leg.minutes, 0),
    1,
  );

  return {
    ...estimate,
    minutes: round(minutes, 1),
    marginMinutes,
    allowMinutes: round(minutes + marginMinutes, 1),
    marginCapped: wanted > TRAVEL_MARGIN_CAP_MIN,
    reviewableMinutes,
  };
}

/**
 * The estimator of last resort: two points on a sphere and a mode.
 *
 * This is what runs when no routing provider is configured, which for a local-first system is
 * the normal case rather than the degraded one. It is deliberately crude and deliberately
 * labelled `estimated`, so that everything downstream — the margin, the alarm, the wording on
 * the screen — treats it as the guess it is. A model is not asked, because "how far apart are
 * these two coordinates" has an answer (§56).
 */
export function estimateFromCoordinates(
  from: { latitude: number; longitude: number },
  to: { latitude: number; longitude: number },
  mode: TravelMode = 'walk',
): TravelEstimate {
  const km = haversineKm(from, to) * TRAVEL_DETOUR_FACTOR;
  const speed = TRAVEL_SPEED_KMH[mode] ?? TRAVEL_SPEED_KMH.unknown!;
  const overhead = TRAVEL_OVERHEAD_MIN[mode] ?? TRAVEL_OVERHEAD_MIN.unknown!;
  // Whole minutes: a straight-line guess through a street network does not know its own
  // answer to six seconds, and reporting it that way would claim otherwise.
  const minutes = Math.round((km / speed) * 60 + overhead);

  return {
    minutes,
    freshness: 'estimated',
    legs: [{ mode, minutes, description: `${round(km, 2)} km by ${mode}` }],
    provider: null,
  };
}

const EARTH_RADIUS_KM = 6371;
const rad = (deg: number): number => (deg * Math.PI) / 180;

export function haversineKm(
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number },
): number {
  const dLat = rad(b.latitude - a.latitude);
  const dLon = rad(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

// --- when to leave -----------------------------------------------------------

export type DepartureStatus = 'ok' | 'prep_squeezed' | 'leave_now' | 'late';

export interface DepartureInput {
  /** The moment the student must be in the room. */
  readonly arriveBy: IsoInstant;
  readonly travel: TravelEstimate;
  /** Be in the building this early. Separate from margin: one is nerves, the other is data. */
  readonly bufferMinutes?: number;
  /** Getting ready before leaving. */
  readonly prepMinutes?: number;
  readonly now?: IsoInstant;
}

export interface Departure {
  readonly arriveBy: IsoInstant;
  readonly targetArrivalAt: IsoInstant;
  readonly departAt: IsoInstant;
  readonly wakeAt: IsoInstant;
  readonly travel: PricedTravel;
  readonly bufferMinutes: number;
  readonly prepMinutes: number;
  /** Wake to arrival: the real cost of a lecture, before it has started. */
  readonly totalMinutes: number;
  readonly freshness: DataFreshnessValue;
  readonly status: DepartureStatus;
  /** How late, in minutes, when `status` is `late`. Zero otherwise. */
  readonly lateByMinutes: number;
  readonly rationale: Rationale;
}

/**
 * Work backwards from "be there" to "get up".
 *
 * The chain is arrival ← buffer ← margin ← travel ← prep, and every link is named in the
 * rationale, because a student told to get up at 06:40 and not told why will override it once
 * and stop trusting it thereafter.
 */
export function planDeparture(input: DepartureInput): Departure {
  const buffer = Math.max(0, input.bufferMinutes ?? DEFAULT_BUFFER_MINUTES);
  const prep = Math.max(0, input.prepMinutes ?? DEFAULT_PREP_MINUTES);
  const travel = priceTravel(input.travel);

  const targetArrivalAt = addMinutes(input.arriveBy, -buffer);
  const departAt = addMinutes(targetArrivalAt, -travel.allowMinutes);
  const wakeAt = addMinutes(departAt, -prep);

  let status: DepartureStatus = 'ok';
  let lateByMinutes = 0;
  if (input.now) {
    const toDeparture = minutesBetween(input.now, departAt);
    if (toDeparture < 0) {
      status = 'late';
      lateByMinutes = round(-toDeparture, 1);
    } else if (toDeparture <= LEAVE_NOW_WINDOW_MIN) {
      status = 'leave_now';
    } else if (epochMs(input.now) > epochMs(wakeAt)) {
      // Not late yet, but the getting-ready time has already been eaten into. Saying so is
      // more useful than a green tick that turns red without warning.
      status = 'prep_squeezed';
    }
  }

  return {
    arriveBy: input.arriveBy,
    targetArrivalAt,
    departAt,
    wakeAt,
    travel,
    bufferMinutes: buffer,
    prepMinutes: prep,
    totalMinutes: round(minutesBetween(wakeAt, input.arriveBy), 1),
    freshness: travel.freshness,
    status,
    lateByMinutes,
    rationale: explainDeparture(travel, buffer, prep, status, lateByMinutes),
  };
}

const FRESHNESS_WORDS: Readonly<Record<DataFreshnessValue, string>> = {
  live: 'live from the provider',
  observed: 'measured from your own trips',
  scheduled: 'from a published timetable',
  estimated: 'estimated, not looked up',
  unknown: 'a guess — nothing is known about this journey',
};

function explainDeparture(
  travel: PricedTravel,
  buffer: number,
  prep: number,
  status: DepartureStatus,
  lateBy: number,
): Rationale {
  const parts = [
    `${travel.minutes} min of travel (${FRESHNESS_WORDS[travel.freshness]}), ` +
      `plus ${travel.marginMinutes} min of slack because of that, ` +
      `${buffer} min to be there early and ${prep} min to get ready.`,
  ];
  if (travel.marginCapped) {
    parts.push(
      `The slack is capped at ${TRAVEL_MARGIN_CAP_MIN} min — past that the fix is a real timetable, not an earlier alarm.`,
    );
  }
  if (status === 'late') parts.push(`You are ${lateBy} min past the time to leave.`);
  if (status === 'leave_now') parts.push('Leave now.');
  if (status === 'prep_squeezed') parts.push('Getting-ready time is already short.');

  return rationale(parts.join(' '), [
    { name: 'travel', value: travel.minutes, weight: 1 },
    { name: 'margin', value: travel.marginMinutes, weight: 1 },
    { name: 'buffer', value: buffer, weight: 1 },
    { name: 'prep', value: prep, weight: 1 },
  ]);
}

// --- the day -----------------------------------------------------------------

export interface Commitment {
  readonly id: string;
  readonly title: string;
  readonly kind: 'class' | 'exam' | 'other';
  readonly startsAt: IsoInstant;
  readonly endsAt: IsoInstant;
  readonly locationId: string | null;
  /**
   * Getting to this one from wherever the student was before — home for the first, the
   * previous commitment's location after that. Null means no journey: the same room, or the
   * student was already there.
   */
  readonly travelFrom: TravelEstimate | null;
  /**
   * There is a journey here and it cannot be measured — an address nobody has entered, a home
   * that has never been set. Distinct from `travelFrom: null`, which means no journey at all.
   *
   * The distinction is the whole point. Treating an unmeasurable trip as a zero-minute one
   * produces a day that looks free and an alarm that is silently wrong, which is worse than
   * one that says it does not know.
   */
  readonly travelUnknown?: boolean;
}

export interface Trip {
  readonly toCommitmentId: string | null;
  readonly title: string;
  readonly departAt: IsoInstant;
  readonly arriveAt: IsoInstant;
  readonly travel: PricedTravel;
}

export interface ScheduleConflict {
  readonly kind: 'overlap' | 'not_enough_travel_time';
  readonly firstId: string;
  readonly secondId: string;
  readonly shortByMinutes: number;
  readonly detail: string;
}

export interface StudyWindow {
  readonly startsAt: IsoInstant;
  readonly endsAt: IsoInstant;
  readonly minutes: number;
  readonly place: 'home' | 'campus';
}

export interface DayInput {
  readonly date: CalendarDate;
  readonly now: IsoInstant;
  /** Local start of `date`, so the waking window can be placed without a timezone library. */
  readonly dayStartsAt: IsoInstant;
  readonly commitments: readonly Commitment[];
  /** Getting home after the last one. Null when there is nothing to come home from. */
  readonly travelHome: TravelEstimate | null;
  /** What the student can sustain in a day, before time is considered at all. */
  readonly capacityMinutes?: number;
  readonly prepMinutes?: number;
  readonly bufferMinutes?: number;
  readonly windowStartMinute?: number;
  readonly windowEndMinute?: number;
}

export interface DayShape {
  readonly date: CalendarDate;
  readonly commitments: readonly Commitment[];
  readonly trips: readonly Trip[];
  /** The first departure of the day, with its wake-up. Null on a day with nowhere to be. */
  readonly firstDeparture: Departure | null;
  readonly conflicts: readonly ScheduleConflict[];
  readonly studyWindows: readonly StudyWindow[];
  readonly committedMinutes: number;
  readonly travelMinutes: number;
  readonly prepMinutes: number;
  /** Leaving the house to getting back. Zero on a day spent at home. */
  readonly awayMinutes: number;
  /** Study time the day actually contains, after everything above. */
  readonly availableMinutes: number;
  /** What the student can sustain on an ordinary day. */
  readonly capacityMinutes: number;
  /** Capacity given up to a long day out. Zero on a day at home. */
  readonly fatigueMinutes: number;
  /** The lesser of the two: you cannot study time you do not have, or effort you do not have. */
  readonly effectiveCapacityMinutes: number;
  /** Commute minutes a student could revise through. Offered, never counted as capacity. */
  readonly reviewableMinutes: number;
  /** Journeys with no way to estimate them. Silence here would read as "no travel". */
  readonly unknownJourneys: number;
  readonly worstFreshness: DataFreshnessValue;
  readonly rationale: Rationale;
}

interface Interval {
  start: number;
  end: number;
}

/**
 * Turn a timetable into a day.
 *
 * The method is subtraction rather than addition: take the waking window, black out everything
 * the day already owes — getting ready, every journey, every commitment, the trip home — merge
 * what overlaps, and see what survives. Addition ("three lectures, so five hours free") is how
 * a plan ends up containing eleven-minute study blocks in a corridor.
 */
export function planDay(input: DayInput): DayShape {
  const capacity = Math.max(0, input.capacityMinutes ?? DEFAULT_DAILY_CAPACITY_MIN);
  const prep = Math.max(0, input.prepMinutes ?? DEFAULT_PREP_MINUTES);
  const buffer = Math.max(0, input.bufferMinutes ?? DEFAULT_BUFFER_MINUTES);

  const dayStart = epochMs(input.dayStartsAt);
  const windowStart = dayStart + (input.windowStartMinute ?? DAY_WINDOW_START_MIN) * 60_000;
  const windowEnd = dayStart + (input.windowEndMinute ?? DAY_WINDOW_END_MIN) * 60_000;

  const commitments = [...input.commitments].sort(
    (a, b) => epochMs(a.startsAt) - epochMs(b.startsAt) || a.id.localeCompare(b.id),
  );

  const trips: Trip[] = [];
  const busy: Interval[] = [];
  let unknownJourneys = 0;
  let travelMinutes = 0;
  let reviewableMinutes = 0;
  const freshnesses: DataFreshnessValue[] = [];

  commitments.forEach((c, index) => {
    if (c.travelFrom) {
      const priced = priceTravel(c.travelFrom);
      const arriveAt = addMinutes(c.startsAt, -buffer);
      const departAt = addMinutes(arriveAt, -priced.allowMinutes);
      trips.push({ toCommitmentId: c.id, title: c.title, departAt, arriveAt, travel: priced });
      travelMinutes += priced.minutes;
      reviewableMinutes += priced.reviewableMinutes;
      freshnesses.push(priced.freshness);

      // The first journey of the day is preceded by getting ready; later ones are not, because
      // the student is already out.
      const readyFor = index === 0 ? prep : 0;
      busy.push({ start: epochMs(departAt) - readyFor * 60_000, end: epochMs(c.endsAt) });
    } else {
      if (c.travelUnknown) unknownJourneys++;
      busy.push({ start: epochMs(c.startsAt), end: epochMs(c.endsAt) });
    }
  });

  const last = commitments[commitments.length - 1];
  if (last && input.travelHome) {
    const priced = priceTravel(input.travelHome);
    trips.push({
      toCommitmentId: null,
      title: 'Home',
      departAt: last.endsAt,
      arriveAt: addMinutes(last.endsAt, priced.allowMinutes),
      travel: priced,
    });
    travelMinutes += priced.minutes;
    reviewableMinutes += priced.reviewableMinutes;
    freshnesses.push(priced.freshness);
    busy.push({
      start: epochMs(last.endsAt),
      end: epochMs(last.endsAt) + priced.allowMinutes * 60_000,
    });
  }

  const merged = merge(busy);
  const free = subtract({ start: windowStart, end: windowEnd }, merged);

  const studyWindows: StudyWindow[] = [];
  for (const gap of free) {
    // A gap with a commitment on both sides is spent on campus, and the settling cost is real:
    // finding somewhere to sit, getting the book out, packing up in time to move.
    const onCampus =
      merged.some((b) => b.end === gap.start) && merged.some((b) => b.start === gap.end);
    const raw = (gap.end - gap.start) / 60_000;
    const minutes = round(onCampus ? raw - CAMPUS_SETTLE_MIN : raw, 1);
    if (minutes < MIN_STUDY_BLOCK_MIN) continue;
    studyWindows.push({
      startsAt: instantOf(gap.start),
      endsAt: instantOf(gap.end),
      minutes,
      place: onCampus ? 'campus' : 'home',
    });
  }

  const committedMinutes = round(
    commitments.reduce((sum, c) => sum + minutesBetween(c.startsAt, c.endsAt), 0),
    1,
  );
  const availableMinutes = round(
    studyWindows.reduce((sum, w) => sum + w.minutes, 0),
    1,
  );

  const firstTrip = trips.find((t) => t.toCommitmentId !== null);
  const firstCommitment = commitments.find((c) => c.travelFrom !== null);
  const firstDeparture =
    firstCommitment && firstCommitment.travelFrom
      ? planDeparture({
          arriveBy: firstCommitment.startsAt,
          travel: firstCommitment.travelFrom,
          bufferMinutes: buffer,
          prepMinutes: prep,
          now: input.now,
        })
      : null;

  const awayMinutes =
    firstTrip && merged.length > 0
      ? round(
          Math.max(0, (Math.max(...merged.map((b) => b.end)) - epochMs(firstTrip.departAt)) / 60_000),
          1,
        )
      : 0;

  const fatigueMinutes = fatigueCost(awayMinutes, capacity);
  const sustainable = capacity - fatigueMinutes;

  return {
    date: input.date,
    commitments,
    trips,
    firstDeparture,
    conflicts: findConflicts(commitments, buffer),
    studyWindows,
    committedMinutes,
    travelMinutes: round(travelMinutes, 1),
    prepMinutes: firstTrip ? prep : 0,
    awayMinutes,
    availableMinutes,
    capacityMinutes: capacity,
    fatigueMinutes,
    effectiveCapacityMinutes: round(Math.min(sustainable, availableMinutes), 1),
    reviewableMinutes: round(reviewableMinutes, 1),
    unknownJourneys,
    worstFreshness: worstOf(freshnesses),
    rationale: explainDay(
      commitments.length,
      committedMinutes,
      travelMinutes,
      firstTrip ? prep : 0,
      awayMinutes,
      fatigueMinutes,
      availableMinutes,
      capacity,
      round(Math.min(sustainable, availableMinutes), 1),
      studyWindows,
      unknownJourneys,
    ),
  };
}

/**
 * What a long day out costs in study capacity.
 *
 * Capped at a share of the day rather than left to grow, so that a genuinely punishing
 * timetable shortens the plan and never empties it — the student would still rather do ninety
 * minutes than be told the system has given up on them.
 */
function fatigueCost(awayMinutes: number, capacity: number): number {
  const beyond = Math.max(0, awayMinutes - FATIGUE_FREE_AWAY_MIN);
  const cost = (beyond / 60) * FATIGUE_MIN_PER_HOUR_AWAY;
  return round(Math.min(cost, capacity * MAX_FATIGUE_SHARE), 1);
}

/**
 * Two commitments the student cannot physically make.
 *
 * Reported rather than resolved. The system does not know which lecture matters more, and a
 * planner that silently drops one has made an academic decision it has no standing to make.
 */
function findConflicts(commitments: readonly Commitment[], buffer: number): ScheduleConflict[] {
  const out: ScheduleConflict[] = [];
  for (let i = 1; i < commitments.length; i++) {
    const previous = commitments[i - 1]!;
    const next = commitments[i]!;
    const gap = minutesBetween(previous.endsAt, next.startsAt);

    if (gap < 0) {
      out.push({
        kind: 'overlap',
        firstId: previous.id,
        secondId: next.id,
        shortByMinutes: round(-gap, 1),
        detail: `${previous.title} and ${next.title} overlap by ${round(-gap, 1)} min.`,
      });
      continue;
    }

    if (!next.travelFrom) continue;
    const needed = priceTravel(next.travelFrom).allowMinutes + buffer;
    if (gap < needed) {
      out.push({
        kind: 'not_enough_travel_time',
        firstId: previous.id,
        secondId: next.id,
        shortByMinutes: round(needed - gap, 1),
        detail:
          `${round(gap, 1)} min between ${previous.title} and ${next.title}, ` +
          `but getting there takes ${round(needed, 1)} min.`,
      });
    }
  }
  return out;
}

/**
 * Best first.
 *
 * `observed` outranks `scheduled` on purpose: a timetable is a claim about a bus, and a run of
 * observations is a fact about this student making this journey. Once there are enough of them
 * the published schedule is the fallback, not the source.
 */
const FRESHNESS_RANK: Readonly<Record<DataFreshnessValue, number>> = {
  live: 0,
  observed: 1,
  scheduled: 2,
  estimated: 3,
  unknown: 4,
};

/** A day is only as trustworthy as its worst journey. */
function worstOf(values: readonly DataFreshnessValue[]): DataFreshnessValue {
  if (values.length === 0) return 'unknown';
  let worst: DataFreshnessValue = 'live';
  for (const v of values) if (FRESHNESS_RANK[v] > FRESHNESS_RANK[worst]) worst = v;
  return worst;
}

function explainDay(
  count: number,
  committed: number,
  travel: number,
  prep: number,
  away: number,
  fatigue: number,
  available: number,
  capacity: number,
  effective: number,
  windows: readonly StudyWindow[],
  unknownJourneys: number,
): Rationale {
  const parts: string[] = [];

  if (count === 0) {
    parts.push('Nothing scheduled today, so the whole window is yours.');
  } else {
    parts.push(
      `${count} commitment${count === 1 ? '' : 's'} (${round(committed, 0)} min), ` +
        `${round(travel, 0)} min of travel and ${round(prep, 0)} min getting ready.`,
    );
  }

  const onCampus = windows.filter((w) => w.place === 'campus');
  if (onCampus.length > 0) {
    const campusMinutes = round(
      onCampus.reduce((s, w) => s + w.minutes, 0),
      0,
    );
    parts.push(
      `${onCampus.length} usable gap${onCampus.length === 1 ? '' : 's'} on campus (${campusMinutes} min).`,
    );
  }

  if (effective >= capacity) {
    parts.push(`That still leaves room for the full ${capacity} min.`);
  } else if (available < capacity - fatigue) {
    // Time is what ran out, so say that rather than blaming the student's stamina.
    parts.push(
      `That leaves ${round(available, 0)} min of study time, below the ${capacity} min you can usually manage — so today is planned to ${round(effective, 0)}.`,
    );
  } else {
    parts.push(
      `${round(away, 0)} min out of the house costs about ${round(fatigue, 0)} min of what you can take in, so today is planned to ${round(effective, 0)} rather than ${capacity}.`,
    );
  }

  if (unknownJourneys > 0) {
    parts.push(
      `${unknownJourneys} journey${unknownJourneys === 1 ? ' has' : 's have'} no location to measure from, so ${unknownJourneys === 1 ? 'it is' : 'they are'} not in these figures.`,
    );
  }

  return rationale(parts.join(' '), [
    { name: 'committed', value: committed, weight: 1 },
    { name: 'travel', value: travel, weight: 1 },
    { name: 'prep', value: prep, weight: 1 },
    { name: 'fatigue', value: fatigue, weight: 1 },
    { name: 'available', value: available, weight: 1 },
    { name: 'capacity', value: capacity, weight: 1 },
  ]);
}

// --- interval arithmetic -----------------------------------------------------

function merge(intervals: readonly Interval[]): Interval[] {
  const sorted = [...intervals].filter((i) => i.end > i.start).sort((a, b) => a.start - b.start);
  const out: Interval[] = [];
  for (const current of sorted) {
    const last = out[out.length - 1];
    if (last && current.start <= last.end) last.end = Math.max(last.end, current.end);
    else out.push({ ...current });
  }
  return out;
}

function subtract(window: Interval, busy: readonly Interval[]): Interval[] {
  const out: Interval[] = [];
  let cursor = window.start;
  for (const b of busy) {
    if (b.end <= window.start || b.start >= window.end) continue;
    if (b.start > cursor) out.push({ start: cursor, end: Math.min(b.start, window.end) });
    cursor = Math.max(cursor, b.end);
    if (cursor >= window.end) break;
  }
  if (cursor < window.end) out.push({ start: cursor, end: window.end });
  return out.filter((i) => i.end > i.start);
}

const instantOf = (ms: number): IsoInstant => new Date(ms).toISOString() as IsoInstant;
