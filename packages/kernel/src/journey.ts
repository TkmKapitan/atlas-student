/**
 * Planning the actual journey, and telling a missed bus from a slow one (§13, §14).
 *
 * The commute engine answers "how long does this take" from the student's own history. This one
 * answers the question that history cannot: **which bus**. Those are different questions, and the
 * second is the one a student standing at a stop at half past seven actually has.
 *
 * The structure it plans over is the one a person describes, not one a router infers: catch a bus
 * from one of these stops, get off, perhaps walk a little and catch a second bus, get off at
 * whichever of these it serves. That last part matters and is easy to model wrongly — the
 * destination can be a **set**, because a student may take whichever bus comes first and get off
 * wherever it stops, when several stops are a short walk from the same building.
 *
 * Two properties make this workable without a routing engine. Both ends of every leg are stops
 * the student watches, so a trip's own timings give the ride duration directly — no graph search,
 * no road network, just a join on trip id. And the plan runs **backwards** from "be there by",
 * because that is the constraint: the answer wanted is the latest moment it is still safe to
 * leave, not the earliest bus that would work.
 *
 * Pure. Times are minutes past midnight throughout, and may exceed 1439 — a service day runs past
 * midnight, and the last bus home is the one worth getting right.
 */

import { rationale, type Rationale } from '@atlas/contracts';
import { JOURNEY_MIN_TRANSFER_MIN, JOURNEY_MISSED_TOLERANCE_MIN } from './constants.ts';
import { round } from './math.ts';

/** One scheduled ride between two watched stops, taken from the operator's own trip. */
export interface RideOption {
  readonly line: string;
  readonly tripId: string;
  readonly fromStopId: string;
  readonly toStopId: string;
  readonly departMinute: number;
  readonly arriveMinute: number;
}

/** Getting between two stops on foot — the transfer, and the walk from home to the first stop. */
export interface WalkLink {
  readonly fromStopId: string;
  readonly toStopId: string;
  readonly minutes: number;
}

export interface JourneyRequest {
  /** Be at the destination by this minute of the day. */
  readonly arriveByMinute: number;
  /** Where the journey can start. Walking time from home to each. */
  readonly origins: readonly { stopId: string; walkMinutes: number }[];
  /** Any of these will do — whichever bus comes first (§ the set, not the stop). */
  readonly destinationStopIds: readonly string[];
  readonly rides: readonly RideOption[];
  /** Transfers on foot: get off here, walk, get on there. */
  readonly walks: readonly WalkLink[];
  /** Slack between getting off one bus and the next one leaving. */
  readonly minTransferMinutes?: number;
}

export interface JourneyLeg {
  readonly kind: 'walk' | 'ride';
  readonly fromStopId: string;
  readonly toStopId: string;
  readonly line: string | null;
  readonly tripId: string | null;
  readonly startMinute: number;
  readonly endMinute: number;
}

export interface Itinerary {
  /** The latest moment it is still safe to leave home. */
  readonly leaveHomeMinute: number;
  readonly arriveMinute: number;
  readonly legs: readonly JourneyLeg[];
  /** Where the change happens, when there is one. This is what a commuter most wants to be told. */
  readonly transferStopId: string | null;
  readonly transferWalkMinutes: number;
  /** Minutes standing at stops, which is the part a routing engine cannot model. */
  readonly waitMinutes: number;
  readonly totalMinutes: number;
  readonly rationale: Rationale;
}

/**
 * The latest safe departure that still arrives in time.
 *
 * Backwards from the destination, because "when may I leave" is the question. Working forwards
 * from a departure time answers "where would this bus get me", which nobody asks.
 *
 * Direct rides are considered alongside two-leg ones rather than preferred: a single bus that
 * takes an hour is worse than two that take forty minutes, and a commuter who usually changes
 * buses describes a habit, not a rule to enforce.
 */
export function planJourney(request: JourneyRequest): Itinerary | null {
  const minTransfer = request.minTransferMinutes ?? JOURNEY_MIN_TRANSFER_MIN;
  const destinations = new Set(request.destinationStopIds);
  const walkFromHome = new Map(request.origins.map((o) => [o.stopId, o.walkMinutes]));

  let best: Itinerary | null = null;
  const consider = (candidate: Itinerary): void => {
    if (!best || candidate.leaveHomeMinute > best.leaveHomeMinute) best = candidate;
  };

  // --- one bus all the way ---------------------------------------------------
  for (const ride of request.rides) {
    if (!walkFromHome.has(ride.fromStopId)) continue;
    if (!destinations.has(ride.toStopId)) continue;
    if (ride.arriveMinute > request.arriveByMinute) continue;

    const walk = walkFromHome.get(ride.fromStopId)!;
    consider(
      assemble(
        [
          leg('walk', 'home', ride.fromStopId, null, null, ride.departMinute - walk, ride.departMinute),
          leg('ride', ride.fromStopId, ride.toStopId, ride.line, ride.tripId, ride.departMinute, ride.arriveMinute),
        ],
        null,
        0,
      ),
    );
  }

  // --- bus, walk, bus --------------------------------------------------------
  const second = request.rides.filter(
    (r) => destinations.has(r.toStopId) && r.arriveMinute <= request.arriveByMinute,
  );
  const firstByDestination = new Map<string, RideOption[]>();
  for (const ride of request.rides) {
    if (!walkFromHome.has(ride.fromStopId)) continue;
    const list = firstByDestination.get(ride.toStopId);
    if (list) list.push(ride);
    else firstByDestination.set(ride.toStopId, [ride]);
  }

  for (const onward of second) {
    for (const walk of request.walks) {
      if (walk.toStopId !== onward.fromStopId) continue;

      // The last moment the first bus may put the student down and still make this one.
      const latestArrival = onward.departMinute - walk.minutes - minTransfer;
      const candidates = firstByDestination.get(walk.fromStopId) ?? [];

      let chosen: RideOption | null = null;
      for (const ride of candidates) {
        if (ride.arriveMinute > latestArrival) continue;
        if (!chosen || ride.departMinute > chosen.departMinute) chosen = ride;
      }
      if (!chosen) continue;

      const homeWalk = walkFromHome.get(chosen.fromStopId)!;
      consider(
        assemble(
          [
            leg('walk', 'home', chosen.fromStopId, null, null, chosen.departMinute - homeWalk, chosen.departMinute),
            leg('ride', chosen.fromStopId, chosen.toStopId, chosen.line, chosen.tripId, chosen.departMinute, chosen.arriveMinute),
            leg('walk', walk.fromStopId, walk.toStopId, null, null, chosen.arriveMinute, chosen.arriveMinute + walk.minutes),
            leg('ride', onward.fromStopId, onward.toStopId, onward.line, onward.tripId, onward.departMinute, onward.arriveMinute),
          ],
          walk.toStopId,
          walk.minutes,
        ),
      );
    }
  }

  return best;
}

const leg = (
  kind: JourneyLeg['kind'],
  fromStopId: string,
  toStopId: string,
  line: string | null,
  tripId: string | null,
  startMinute: number,
  endMinute: number,
): JourneyLeg => ({ kind, fromStopId, toStopId, line, tripId, startMinute, endMinute });

function assemble(
  legs: readonly JourneyLeg[],
  transferStopId: string | null,
  transferWalkMinutes: number,
): Itinerary {
  const leaveHomeMinute = legs[0]!.startMinute;
  const arriveMinute = legs[legs.length - 1]!.endMinute;

  // Time between one leg ending and the next beginning: standing at a stop, and the honest
  // reason a journey takes longer than the sum of its rides.
  let waitMinutes = 0;
  for (let i = 1; i < legs.length; i++) {
    waitMinutes += Math.max(0, legs[i]!.startMinute - legs[i - 1]!.endMinute);
  }

  const rides = legs.filter((l) => l.kind === 'ride');
  return {
    leaveHomeMinute,
    arriveMinute,
    legs,
    transferStopId,
    transferWalkMinutes,
    waitMinutes: round(waitMinutes, 1),
    totalMinutes: round(arriveMinute - leaveHomeMinute, 1),
    rationale: rationale(
      describe(legs, transferStopId, waitMinutes),
      [
        { name: 'total (min)', value: arriveMinute - leaveHomeMinute, weight: 1 },
        { name: 'waiting (min)', value: waitMinutes, weight: 1 },
        { name: 'buses', value: rides.length, weight: 1 },
      ],
    ),
  };
}

export const clockOf = (minute: number): string =>
  `${String(Math.floor(minute / 60) % 24).padStart(2, '0')}:${String(Math.round(minute) % 60).padStart(2, '0')}`;

function describe(
  legs: readonly JourneyLeg[],
  transferStopId: string | null,
  waitMinutes: number,
): string {
  const rides = legs.filter((l) => l.kind === 'ride');
  const parts = [`Leave at ${clockOf(legs[0]!.startMinute)}.`];

  for (const ride of rides) {
    parts.push(`Take the ${ride.line} at ${clockOf(ride.startMinute)}.`);
  }
  if (transferStopId) parts.push(`Change at ${transferStopId}.`);
  parts.push(`In at ${clockOf(legs[legs.length - 1]!.endMinute)}.`);
  if (waitMinutes >= 5) parts.push(`About ${Math.round(waitMinutes)} min of that is waiting.`);

  return parts.join(' ');
}

// --- did I miss it? ----------------------------------------------------------

export type BoardingVerdict = 'caught_it' | 'missed_one' | 'missed_several' | 'no_timetable';

export interface BoardingAnalysis {
  readonly verdict: BoardingVerdict;
  /** How many scheduled departures went while the student was standing there. */
  readonly missed: number;
  /** The one they could have caught, had they been a minute earlier. */
  readonly couldHaveCaught: { line: string; minute: number } | null;
  readonly boarded: { line: string; minute: number } | null;
  readonly waitedMinutes: number;
  readonly rationale: Rationale;
}

/**
 * Whether the bus that was taken is the bus that should have been taken.
 *
 * The distinction that matters, and the reason it is worth the trouble: a forty-minute
 * commute that should have been twenty-eight is not a slow bus route, it is a missed connection,
 * and those two have completely different answers. One says leave earlier; the other says
 * nothing at all, because the route is simply that long.
 *
 * A departure within a minute or two of arriving at the stop is not counted as missed. Timetables
 * are not accurate to the minute, the student's own note of when they arrived is not either, and
 * telling somebody they missed a bus that may never have come is worse than saying nothing.
 */
export function analyseBoarding(
  scheduled: readonly { line: string; departMinute: number }[],
  reachedStopMinute: number,
  boardedMinute: number,
): BoardingAnalysis {
  const inWindow = [...scheduled]
    .filter((d) => d.departMinute >= reachedStopMinute + JOURNEY_MISSED_TOLERANCE_MIN)
    .sort((a, b) => a.departMinute - b.departMinute);

  const waitedMinutes = round(Math.max(0, boardedMinute - reachedStopMinute), 1);

  if (scheduled.length === 0) {
    return {
      verdict: 'no_timetable',
      missed: 0,
      couldHaveCaught: null,
      boarded: null,
      waitedMinutes,
      rationale: rationale(
        `Waited ${waitedMinutes} min. No timetable for this stop, so there is no way to say whether anything was missed.`,
        [{ name: 'waited (min)', value: waitedMinutes, weight: 1 }],
      ),
    };
  }

  // Everything that left after the student got there and before they got on.
  const gone = inWindow.filter((d) => d.departMinute < boardedMinute - JOURNEY_MISSED_TOLERANCE_MIN);
  const taken = inWindow.find((d) => Math.abs(d.departMinute - boardedMinute) <= JOURNEY_MISSED_TOLERANCE_MIN) ?? null;
  const first = inWindow[0] ?? null;

  const verdict: BoardingVerdict =
    gone.length === 0 ? 'caught_it' : gone.length === 1 ? 'missed_one' : 'missed_several';

  const parts: string[] = [];
  if (gone.length === 0) {
    parts.push(
      taken
        ? `Caught the ${taken.line} at ${clockOf(taken.departMinute)} — the first one after arriving.`
        : `Nothing scheduled went past before boarding.`,
    );
  } else {
    parts.push(
      `${gone.length} departure${gone.length === 1 ? '' : 's'} left while waiting: ${gone
        .map((d) => `${d.line} at ${clockOf(d.departMinute)}`)
        .join(', ')}.`,
    );
    parts.push(
      `Being at the stop ${Math.max(1, Math.round(gone[0]!.departMinute - reachedStopMinute))} min earlier would have caught the first.`,
    );
  }
  parts.push(`Waited ${waitedMinutes} min.`);

  return {
    verdict,
    missed: gone.length,
    couldHaveCaught: first ? { line: first.line, minute: first.departMinute } : null,
    boarded: taken ? { line: taken.line, minute: taken.departMinute } : null,
    waitedMinutes,
    rationale: rationale(parts.join(' '), [
      { name: 'missed', value: gone.length, weight: 1 },
      { name: 'waited (min)', value: waitedMinutes, weight: 1 },
    ]),
  };
}
