/**
 * Planning the commute against the real timetable, and judging it afterwards.
 *
 * Everything here is assembly. The kernel plans; this file finds the rides, the walks and the
 * stops to plan over, and all three come out of data that is already in the database rather than
 * out of configuration the student would have to maintain.
 *
 *   **Rides** are a self-join on the imported timetable: one trip that calls at a stop the
 *   student boards and, later in its own sequence, at one they get off. Because both ends are
 *   watched stops, the trip's own times give the ride duration directly — which is the whole
 *   reason the watch list is shaped the way it is.
 *
 *   **Walks** are derived from coordinates, not declared. Two transfer stops within a few
 *   hundred metres are a transfer on foot; home to a boarding stop is the same arithmetic. A
 *   student who has to describe their route twice will describe it wrong once.
 *
 *   **The destination is a set.** Whichever bus comes first, get off wherever it stops. Insisting
 *   on one campus stop would reject a perfectly good bus for arriving at the wrong side of a
 *   campus the student walks across anyway.
 */

import {
  ok,
  err,
  atlasError,
  weekday as weekdayOf,
  type Result,
  type AtlasError,
  type CalendarDate,
} from '@atlas/contracts';
import {
  planJourney,
  analyseBoarding,
  clockOf,
  haversineKm,
  constants,
  type RideOption,
  type WalkLink,
  type Itinerary,
  type BoardingAnalysis,
} from '@atlas/kernel';
import type { AtlasApp } from './app.ts';
import { getHome } from './home.ts';
import { watchedStops, type WatchedStop } from './timetable.ts';
import { num, parseJson } from './util.ts';

/** Two stops closer than this are a transfer on foot rather than two separate journeys. */
const TRANSFER_WALK_MAX_KM = 0.8;

const walkMinutes = (km: number): number =>
  Math.max(
    1,
    Math.round((km * constants.TRAVEL_DETOUR_FACTOR) / constants.TRAVEL_SPEED_KMH.walk! * 60),
  );

interface StopPosition {
  readonly externalId: string;
  readonly label: string;
  readonly role: WatchedStop['role'];
  readonly latitude: number;
  readonly longitude: number;
}

/** The watched stops that have somewhere on the map to be. */
function positions(app: AtlasApp): StopPosition[] {
  const out: StopPosition[] = [];
  for (const watched of watchedStops(app)) {
    const row = app.store
      .repo('transit_stop')
      .findOne({ operator: watched.operator, external_id: watched.externalId });
    if (!row) continue;
    out.push({
      externalId: watched.externalId,
      label: watched.label,
      role: watched.role,
      latitude: num(row.latitude),
      longitude: num(row.longitude),
    });
  }
  return out;
}

/** Service ids running on a given date, from the imported calendar. */
function activeServices(app: AtlasApp, date: CalendarDate): string[] {
  const day = weekdayOf(date);
  return app.store
    .repo('transit_service')
    .findAll()
    .filter((row) => {
      const days = parseJson<boolean[]>(row.days_json, []);
      return days[day] === true && date >= String(row.starts_on) && date <= String(row.ends_on);
    })
    .map((row) => String(row.service_id));
}

/**
 * Every ride between a stop in `from` and a stop in `to` on a given date.
 *
 * A self-join on trip id with an increasing stop sequence — which is what makes this a direction
 * check as well as a connectivity one. Without the sequence comparison the same trip would offer
 * a ride from the campus back to the house as though it were the way in.
 */
export function rideOptions(
  app: AtlasApp,
  date: CalendarDate,
  from: readonly string[],
  to: readonly string[],
): RideOption[] {
  if (from.length === 0 || to.length === 0) return [];
  const services = activeServices(app, date);
  if (services.length === 0) return [];

  const marks = (n: number): string => new Array(n).fill('?').join(', ');
  const rows = app.store.db.all(
    `SELECT a.line       AS line,
            a.trip_id    AS trip_id,
            a.stop_external_id AS from_stop,
            b.stop_external_id AS to_stop,
            a.departure_minute AS depart,
            b.departure_minute AS arrive
       FROM transit_departure a
       JOIN transit_departure b
         ON b.trip_id = a.trip_id
        AND b.stop_sequence > a.stop_sequence
        AND b.deleted_at IS NULL
      WHERE a.deleted_at IS NULL
        AND a.stop_external_id IN (${marks(from.length)})
        AND b.stop_external_id IN (${marks(to.length)})
        AND a.service_id IN (${marks(services.length)})
      ORDER BY a.departure_minute ASC`,
    [...from, ...to, ...services],
  ) as Record<string, unknown>[];

  return rows.map((row) => ({
    line: String(row.line),
    tripId: String(row.trip_id),
    fromStopId: String(row.from_stop),
    toStopId: String(row.to_stop),
    departMinute: num(row.depart),
    arriveMinute: num(row.arrive),
  }));
}

/** Transfers on foot, worked out from where the stops actually are. */
export function transferWalks(app: AtlasApp): WalkLink[] {
  const transfers = positions(app).filter((s) => s.role === 'transfer');
  const out: WalkLink[] = [];

  for (const a of transfers) {
    for (const b of transfers) {
      if (a.externalId === b.externalId) continue;
      const km = haversineKm(a, b);
      if (km > TRANSFER_WALK_MAX_KM) continue;
      out.push({ fromStopId: a.externalId, toStopId: b.externalId, minutes: walkMinutes(km) });
    }
  }
  return out;
}

export interface CommutePlan {
  readonly date: CalendarDate;
  readonly arriveBy: string;
  readonly leaveAt: string;
  readonly itinerary: Itinerary;
  /** Named, because "which stop do I change at" is the question that was asked. */
  readonly transfer: { stopId: string; label: string; walkMinutes: number } | null;
  readonly steps: readonly string[];
  readonly note: string;
}

/**
 * When to leave, which bus, and where to change.
 *
 * Backwards from being there, so the answer is the latest moment it is still safe to go. The
 * earliest bus that would work is not useful advice; a student told to leave forty minutes early
 * for no stated reason overrides it once and stops reading it thereafter.
 */
export function planCommute(
  app: AtlasApp,
  options: { date: CalendarDate; arriveByMinute: number },
): Result<CommutePlan, AtlasError> {
  const stops = positions(app);
  const home = getHome(app);

  const boards = stops.filter((s) => s.role === 'board');
  const alights = stops.filter((s) => s.role === 'alight');
  const transfers = stops.filter((s) => s.role === 'transfer');

  if (boards.length === 0 || alights.length === 0) {
    return err(
      atlasError(
        'not_found',
        'mark at least one stop to board at and one to get off at before a journey can be planned',
      ),
    );
  }

  const origins = boards.map((stop) => ({
    stopId: stop.externalId,
    walkMinutes:
      home && home.latitude !== null && home.longitude !== null
        ? walkMinutes(haversineKm({ latitude: home.latitude, longitude: home.longitude }, stop))
        : 0,
  }));

  const boardIds = boards.map((s) => s.externalId);
  const alightIds = alights.map((s) => s.externalId);
  const transferIds = transfers.map((s) => s.externalId);

  const rides = [
    ...rideOptions(app, options.date, boardIds, [...alightIds, ...transferIds]),
    ...rideOptions(app, options.date, transferIds, alightIds),
  ];

  const itinerary = planJourney({
    arriveByMinute: options.arriveByMinute,
    origins,
    destinationStopIds: alightIds,
    rides,
    walks: transferWalks(app),
  });

  if (!itinerary) {
    return err(
      atlasError(
        'not_found',
        rides.length === 0
          ? 'no timetable for these stops on this date — import a feed, or check the date is inside the one you have'
          : `nothing gets there by ${clockOf(options.arriveByMinute)} from the stops being watched`,
      ),
    );
  }

  const label = new Map(stops.map((s) => [s.externalId, s.label]));
  const transferStop = itinerary.transferStopId;

  return ok({
    date: options.date,
    arriveBy: clockOf(options.arriveByMinute),
    leaveAt: clockOf(itinerary.leaveHomeMinute),
    itinerary,
    transfer: transferStop
      ? {
          stopId: transferStop,
          label: label.get(transferStop) ?? transferStop,
          walkMinutes: itinerary.transferWalkMinutes,
        }
      : null,
    steps: itinerary.legs.map((leg) => {
      const to = label.get(leg.toStopId) ?? leg.toStopId;
      const fromLabel = leg.fromStopId === 'home' ? 'home' : (label.get(leg.fromStopId) ?? leg.fromStopId);
      return leg.kind === 'walk'
        ? `${clockOf(leg.startMinute)} walk from ${fromLabel} to ${to} (${Math.round(leg.endMinute - leg.startMinute)} min)`
        : `${clockOf(leg.startMinute)} take the ${leg.line} from ${fromLabel}, off at ${to} ${clockOf(leg.endMinute)}`;
    }),
    note: itinerary.rationale.summary,
  });
}

/**
 * Whether the bus that was caught was the bus that should have been caught.
 *
 * Judged at the moment of recording rather than on read, because the timetable is replaced
 * wholesale on every import — recomputing later would silently re-judge an October morning
 * against a February schedule.
 */
export function judgeBoarding(
  app: AtlasApp,
  input: {
    date: CalendarDate;
    stopExternalId: string;
    reachedStopMinute: number;
    boardedMinute: number;
    line?: string | null;
  },
): BoardingAnalysis {
  const services = new Set(activeServices(app, input.date));
  const rows = app.store.db.all(
    `SELECT line, departure_minute, service_id
       FROM transit_departure
      WHERE stop_external_id = ? AND deleted_at IS NULL
        AND departure_minute BETWEEN ? AND ?
      ORDER BY departure_minute ASC`,
    [input.stopExternalId, input.reachedStopMinute - 5, input.boardedMinute + 30],
  ) as Record<string, unknown>[];

  const scheduled = rows
    .filter((row) => services.has(String(row.service_id)))
    // Only the line actually taken, when it is known: a student waiting for the 101 has not
    // "missed" three 201s that were never going where they are going.
    .filter((row) => !input.line || String(row.line) === input.line)
    .map((row) => ({ line: String(row.line), departMinute: num(row.departure_minute) }));

  return analyseBoarding(scheduled, input.reachedStopMinute, input.boardedMinute);
}
