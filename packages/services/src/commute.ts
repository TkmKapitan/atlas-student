/**
 * The commute as a use-case (§13, §14).
 *
 * The travel engine's estimator of last resort draws a straight line between two coordinates and
 * divides by a pessimistic speed. It is honest about being a guess, and it is a guess. This file
 * replaces it with the only source that has ever watched this student make this journey: their
 * own record of previous mornings.
 *
 * Three things live here.
 *
 * **The stop catalogue.** İzmir's operator publishes eleven thousand stops as open data. It is
 * reference material — imported, re-importable, and matched to a coordinate by distance rather
 * than by name, because one busy square can be five different stops within forty metres of each
 * other and only one of them is the one with your line on it.
 *
 * **The observation log.** Entered from the phone, because that is where the student is standing
 * when the bus arrives. A form filled in that evening records a memory, and a remembered
 * departure time is not a measurement.
 *
 * **The prediction.** Which the kernel computes; this layer only decides what to hand it and
 * what to fall back on. The order of preference is fixed and never inverted: what actually
 * happened, then the published timetable, then the road, then a straight line — each carrying
 * the label that says which it was, all the way to the alarm (§13).
 */

import { z } from 'zod';
import {
  ok,
  err,
  isErr,
  calendarDate,
  atlasError,
  weekday as weekdayOf,
  addDays,
  type Result,
  type AtlasError,
  type CalendarDate,
} from '@atlas/contracts';
import { studentContext } from '@atlas/store';
import {
  predictCommute,
  weekdayProfile,
  haversineKm,
  constants,
  type CommuteObservation,
  type CommuteDirection,
  type CommutePrediction,
  type TravelEstimate,
  type WeekdayProfile,
  type BoardingAnalysis,
} from '@atlas/kernel';
import type { AtlasApp } from './app.ts';
import { getHome } from './home.ts';
import { judgeBoarding } from './journey.ts';
import { num, parseJson, txResult } from './util.ts';

/**
 * How far a stop can be from a coordinate and still be the one meant.
 *
 * Generous, because the search is ranked by distance and the caller picks — a tight radius
 * would hide the right stop when the coordinate came from a rough address rather than a GPS fix.
 */
const NEAREST_STOP_RADIUS_KM = 1.5;

/**
 * İzmir publishes about eleven thousand stops. Past this many rows the file is hostile or
 * broken, and inserting them all in one synchronous transaction would freeze the core for
 * everyone — refused up front, the same way the GTFS reader refuses an oversized feed.
 */
export const MAX_STOP_ROWS = 50_000;

// --- the stop catalogue ------------------------------------------------------

export interface TransitStop {
  readonly id: string;
  readonly operator: string;
  readonly externalId: string;
  readonly name: string;
  readonly latitude: number;
  readonly longitude: number;
  readonly lines: readonly string[];
}

export interface StopImportResult {
  readonly imported: number;
  readonly updated: number;
  readonly skipped: number;
  readonly note: string;
}

/**
 * Import an operator's stop catalogue from its published CSV.
 *
 * The İzmir file is `DURAK_ID;DURAK_ADI;ENLEM;BOYLAM;DURAKTAN_GECEN_HATLAR`, semicolon
 * separated and UTF-8. Header names are matched rather than column positions, because a
 * published open-data file gains a column eventually and reading by index would then silently
 * import longitudes as latitudes.
 *
 * Re-importable by design: rows are keyed on (operator, external id), so running it again
 * after the operator republishes updates in place rather than duplicating eleven thousand stops.
 */
export function importStops(
  app: AtlasApp,
  csv: string,
  operator = 'eshot',
): Result<StopImportResult, AtlasError> {
  const lines = csv.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return err(atlasError('validation_failed', 'the stop file is empty'));
  if (lines.length - 1 > MAX_STOP_ROWS) {
    return err(
      atlasError('validation_failed', `the stop file has more than ${MAX_STOP_ROWS} rows — refusing it rather than freezing the core`),
    );
  }

  const header = lines[0]!.split(';').map((h) => h.trim().toUpperCase());
  const at = (name: string): number => header.indexOf(name);
  const idAt = at('DURAK_ID');
  const nameAt = at('DURAK_ADI');
  const latAt = at('ENLEM');
  const lonAt = at('BOYLAM');
  const linesAt = at('DURAKTAN_GECEN_HATLAR');

  if (idAt < 0 || nameAt < 0 || latAt < 0 || lonAt < 0) {
    return err(
      atlasError('validation_failed', 'the stop file is missing DURAK_ID, DURAK_ADI, ENLEM or BOYLAM', {
        details: { header },
      }),
    );
  }

  return txResult(app.store, () => {
    const ctx = studentContext(app.now);
    const repo = app.store.repo('transit_stop');
    const existing = new Map(
      repo.findOrThrow({ operator }).map((row) => [String(row.external_id), String(row.id)]),
    );

    let imported = 0;
    let updated = 0;
    let skipped = 0;

    for (const line of lines.slice(1)) {
      const cells = line.split(';');
      const externalId = (cells[idAt] ?? '').trim();
      const latitude = coordinate(cells[latAt]);
      const longitude = coordinate(cells[lonAt]);

      // A row without usable coordinates is worse than no row: it would be returned by a
      // nearest-stop search as the point (0, 0), which is in the Atlantic.
      if (!externalId || latitude === null || longitude === null) {
        skipped++;
        continue;
      }

      const values = {
        operator,
        external_id: externalId,
        name: (cells[nameAt] ?? '').trim() || externalId,
        latitude,
        longitude,
        lines_json: JSON.stringify(
          linesAt >= 0
            ? (cells[linesAt] ?? '')
                .split('-')
                .map((s) => s.trim())
                .filter((s) => s.length > 0)
            : [],
        ),
      };

      const id = existing.get(externalId);
      if (id) {
        repo.update(ctx, id, values as never);
        updated++;
      } else {
        const created = repo.insert(ctx, values as never);
        if (isErr(created)) return created;
        imported++;
      }
    }

    return ok({
      imported,
      updated,
      skipped,
      note:
        `${imported} new stops, ${updated} updated` +
        (skipped > 0 ? `, ${skipped} skipped for want of usable coordinates.` : '.'),
    });
  });
}

/**
 * One coordinate cell, or null.
 *
 * `Number('')` is 0, and 0 is finite — so the obvious `Number.isFinite` guard waves an empty
 * latitude straight through and files the stop in the Atlantic, three hundred miles off the
 * coast of Ghana. The blank has to be rejected before the conversion, not after it.
 */
function coordinate(cell: string | undefined): number | null {
  const text = (cell ?? '').trim().replace(',', '.');
  if (text.length === 0) return null;
  const value = Number(text);
  return Number.isFinite(value) && value !== 0 ? value : null;
}

const toStop = (row: Record<string, unknown>): TransitStop => ({
  id: String(row.id),
  operator: String(row.operator),
  externalId: String(row.external_id),
  name: String(row.name),
  latitude: num(row.latitude),
  longitude: num(row.longitude),
  lines: parseJson<string[]>(row.lines_json, []),
});

export interface NearbyStop extends TransitStop {
  readonly km: number;
  readonly walkMinutes: number;
}

/**
 * Stops near a point, nearest first.
 *
 * A bounding box in SQL, then an exact distance in JavaScript. The box is what the index can
 * use; the haversine is what is actually correct. Doing only the box would return a stop on the
 * diagonal corner as though it were closer than one straight ahead.
 */
export function nearestStops(
  app: AtlasApp,
  at: { latitude: number; longitude: number },
  limit = 8,
): NearbyStop[] {
  const latDelta = NEAREST_STOP_RADIUS_KM / 111;
  const lonDelta = latDelta / Math.max(0.2, Math.cos((at.latitude * Math.PI) / 180));

  const rows = app.store.db.all(
    `SELECT * FROM transit_stop
     WHERE deleted_at IS NULL
       AND latitude BETWEEN ? AND ?
       AND longitude BETWEEN ? AND ?`,
    [at.latitude - latDelta, at.latitude + latDelta, at.longitude - lonDelta, at.longitude + lonDelta],
  ) as Record<string, unknown>[];

  return rows
    .map((row) => {
      const stop = toStop(row);
      const km = haversineKm(at, { latitude: stop.latitude, longitude: stop.longitude });
      return {
        ...stop,
        km: Math.round(km * 1000) / 1000,
        walkMinutes: Math.round((km * constants.TRAVEL_DETOUR_FACTOR / constants.TRAVEL_SPEED_KMH.walk!) * 60),
      };
    })
    .filter((s) => s.km <= NEAREST_STOP_RADIUS_KM)
    .sort((a, b) => a.km - b.km)
    .slice(0, limit);
}

export function stopCount(app: AtlasApp, operator = 'eshot'): number {
  return app.store.repo('transit_stop').count({ operator });
}

// --- routes ------------------------------------------------------------------

export const legInput = z.object({
  mode: z.enum(['walk', 'bus', 'metro', 'tram', 'ferry', 'train', 'other']).default('bus'),
  line: z.string().max(40).nullable().default(null),
  fromStopId: z.string().min(1).nullable().default(null),
  toStopId: z.string().min(1).nullable().default(null),
});

export const routeInput = z.object({
  label: z.string().min(1).max(120),
  direction: z.enum(['to_campus', 'to_home']).default('to_campus'),
  destinationLocationId: z.string().min(1).nullable().default(null),
  legs: z.array(legInput).max(10).default([]),
  isDefault: z.boolean().default(false),
});
export type RouteInput = z.infer<typeof routeInput>;

export interface CommuteRoute {
  readonly id: string;
  readonly label: string;
  readonly direction: CommuteDirection;
  readonly destinationLocationId: string | null;
  readonly legs: readonly z.infer<typeof legInput>[];
  readonly isDefault: boolean;
}

export function createRoute(app: AtlasApp, input: RouteInput): Result<string, AtlasError> {
  const r = app.store.repo('commute_route').insert(studentContext(app.now), {
    label: input.label,
    direction: input.direction,
    origin_json: JSON.stringify({ kind: 'home' }),
    destination_location_id: input.destinationLocationId,
    legs_json: JSON.stringify(input.legs),
    is_default: input.isDefault ? 1 : 0,
  } as never);
  return isErr(r) ? r : ok(String(r.value.id));
}

export function listRoutes(app: AtlasApp): CommuteRoute[] {
  return app.store
    .repo('commute_route')
    .findAll()
    .map((row) => ({
      id: String(row.id),
      label: String(row.label),
      direction: String(row.direction) as CommuteDirection,
      destinationLocationId: row.destination_location_id === null ? null : String(row.destination_location_id),
      legs: parseJson<z.infer<typeof legInput>[]>(row.legs_json, []),
      isDefault: num(row.is_default) === 1,
    }));
}

// --- the record of what actually happened ------------------------------------

export const observationInput = z.object({
  routeId: z.string().min(1).nullable().default(null),
  direction: z.enum(['to_campus', 'to_home']).default('to_campus'),
  travelledOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** Minutes past local midnight. The phone sends what the clock said. */
  leftAtMinute: z.number().int().min(0).max(1439),
  arrivedAtMinute: z.number().int().min(0).max(1439),
  waitedMin: z.number().min(0).max(240).nullable().default(null),
  transfers: z.number().int().min(0).max(6).default(0),
  lines: z.array(z.string().max(40)).max(10).default([]),
  note: z.string().max(400).nullable().default(null),

  /*
   * The stop, and the two moments that tell a missed bus from a slow route.
   *
   * All optional. Years of trips are already logged without them, and a field that forces a
   * student to remember what they did not write down produces invented data — which is worse
   * than missing data, because nothing marks it as invented.
   */
  boardedStopId: z.string().max(40).nullable().default(null),
  reachedStopMinute: z.number().int().min(0).max(1439).nullable().default(null),
  boardedMinute: z.number().int().min(0).max(1439).nullable().default(null),
  boardedLine: z.string().max(40).nullable().default(null),
  /** Which of the transfer stops was actually used — the answer to what the plan advised. */
  transferStopId: z.string().max(40).nullable().default(null),
  alightedStopId: z.string().max(40).nullable().default(null),

  /*
   * The second leg of a two-bus trip: off the first bus, at the second stop after the walk, on the
   * second bus, off it. `alightedStopId` stays the last stop got off at; `transferStopId` the
   * stop the second bus was boarded at (what the plan advises on).
   */
  firstAlightMinute: z.number().int().min(0).max(1439).nullable().default(null),
  firstAlightStopId: z.string().max(40).nullable().default(null),
  secondReachedMinute: z.number().int().min(0).max(1439).nullable().default(null),
  secondBoardedMinute: z.number().int().min(0).max(1439).nullable().default(null),
  secondBoardedStopId: z.string().max(40).nullable().default(null),
  secondLine: z.string().max(40).nullable().default(null),
  finalAlightMinute: z.number().int().min(0).max(1439).nullable().default(null),

  /**
   * The phone's own id for this trip, when it came from the phone.
   *
   * The phone queues what it cannot send yet, and the one thing a queue guarantees is that
   * something eventually gets sent twice — a signal drops mid-post, the app restarts, the student
   * taps again. Unique in the database, so the second copy is recognised instead of recorded.
   */
  clientRef: z.string().min(8).max(64).nullable().default(null),
});
export type ObservationInput = z.infer<typeof observationInput>;
/**
 * What a caller has to supply, which is less than what the record holds.
 *
 * The defaults are applied here rather than expected from the caller: every optional field
 * added to this form would otherwise become a compile error in every existing call site and,
 * worse, a field somebody fills in with a plausible-looking null just to make it build.
 */
export type ObservationDraft = z.input<typeof observationInput>;

/**
 * Record one trip.
 *
 * Duration is computed here rather than trusted from the caller, and a trip that appears to
 * arrive before it left is read as crossing midnight rather than rejected — an evening trip
 * home at 23:50 arriving 00:20 is an ordinary Tuesday, not a typo.
 */
export function recordObservation(
  app: AtlasApp,
  draft: ObservationDraft,
): Result<{ id: string; durationMin: number; boarding: BoardingAnalysis | null }, AtlasError> {
  const parsed = observationInput.safeParse(draft);
  if (!parsed.success) {
    return err(
      atlasError('validation_failed', 'that is not a trip this form can record', {
        details: { issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) },
      }),
    );
  }
  const input = parsed.data;
  const date = calendarDate(input.travelledOn);
  const wrapped = input.arrivedAtMinute < input.leftAtMinute;
  const durationMin = wrapped
    ? 1440 - input.leftAtMinute + input.arrivedAtMinute
    : input.arrivedAtMinute - input.leftAtMinute;

  if (durationMin <= 0) {
    return err(atlasError('validation_failed', 'a trip has to take some time'));
  }
  if (durationMin > 12 * 60) {
    return err(
      atlasError('validation_failed', 'that is longer than half a day — check the times', {
        details: { durationMin },
      }),
    );
  }
  if (input.waitedMin !== null && input.waitedMin > durationMin) {
    return err(atlasError('validation_failed', 'the wait cannot be longer than the whole trip'));
  }

  // Judged now rather than on read: the timetable is replaced wholesale on every import, so
  // recomputing later would silently re-judge an October morning against a February schedule.
  const boarding =
    input.boardedStopId !== null &&
    input.reachedStopMinute !== null &&
    input.boardedMinute !== null
      ? judgeBoarding(app, {
          date,
          stopExternalId: input.boardedStopId,
          reachedStopMinute: input.reachedStopMinute,
          boardedMinute: input.boardedMinute,
          line: input.boardedLine,
        })
      : null;

  // The second bus judged the same way: a transfer where the second bus had just left is a
  // different problem from a slow first bus, and only these two moments tell them apart.
  const secondStop = input.secondBoardedStopId ?? input.transferStopId;
  const secondBoarding =
    secondStop !== null && input.secondReachedMinute !== null && input.secondBoardedMinute !== null
      ? judgeBoarding(app, {
          date,
          stopExternalId: secondStop,
          reachedStopMinute: input.secondReachedMinute,
          boardedMinute: input.secondBoardedMinute,
          line: input.secondLine,
        })
      : null;

  const r = app.store.repo('journey_observation').insert(studentContext(app.now), {
    route_id: input.routeId,
    first_alight_minute: input.firstAlightMinute,
    first_alight_stop_id: input.firstAlightStopId,
    second_reached_minute: input.secondReachedMinute,
    second_boarded_minute: input.secondBoardedMinute,
    second_boarded_stop_id: input.secondBoardedStopId,
    second_line: input.secondLine,
    second_missed_departures: secondBoarding?.missed ?? null,
    second_boarding_verdict: secondBoarding?.verdict ?? null,
    final_alight_minute: input.finalAlightMinute,
    reached_stop_minute: input.reachedStopMinute,
    boarded_minute: input.boardedMinute,
    boarded_line: input.boardedLine,
    transfer_stop_id: input.transferStopId,
    alighted_stop_id: input.alightedStopId,
    missed_departures: boarding?.missed ?? null,
    boarding_verdict: boarding?.verdict ?? null,
    direction: input.direction,
    travelled_on: date,
    weekday: weekdayOf(date),
    left_at_minute: input.leftAtMinute,
    arrived_at_minute: input.arrivedAtMinute,
    duration_min: durationMin,
    waited_min: input.waitedMin,
    transfers: input.transfers,
    lines_json: JSON.stringify(input.lines),
    note: input.note,
    client_ref: input.clientRef,
  } as never);

  return isErr(r) ? r : ok({ id: String(r.value.id), durationMin, boarding });
}

export function deleteObservation(app: AtlasApp, id: string): Result<true, AtlasError> {
  const r = app.store.repo('journey_observation').softDelete(studentContext(app.now), id);
  return isErr(r) ? r : ok(true);
}

export function loadObservations(app: AtlasApp): CommuteObservation[] {
  return app.store
    .repo('journey_observation')
    .findAll()
    .map((row) => ({
      travelledOn: calendarDate(String(row.travelled_on)),
      weekday: num(row.weekday),
      direction: String(row.direction) as CommuteDirection,
      durationMin: num(row.duration_min),
      waitedMin: row.waited_min === null ? null : num(row.waited_min),
      transfers: num(row.transfers),
      note: row.note === null ? null : String(row.note),
    }));
}

// --- prediction --------------------------------------------------------------

export interface CommuteReport {
  readonly prediction: CommutePrediction;
  readonly week: readonly WeekdayProfile[];
  readonly observations: number;
  readonly note: string;
}

/**
 * How long the commute will take on a given day.
 *
 * The fallback is whatever the caller has — a routed estimate, eventually a timetable — and it
 * is used only while the student's own record is too thin to beat it.
 */
export function commuteFor(
  app: AtlasApp,
  options: {
    direction?: CommuteDirection;
    on?: CalendarDate;
    fallback?: TravelEstimate | null;
  } = {},
): CommuteReport {
  const direction = options.direction ?? 'to_campus';
  const date = options.on ?? app.today;
  const observations = loadObservations(app);

  const prediction = predictCommute({
    observations,
    direction,
    weekday: weekdayOf(date),
    since: addDays(date, -constants.COMMUTE_WINDOW_DAYS),
    fallback: options.fallback ?? fallbackFor(app),
  });

  return {
    prediction,
    week: weekdayProfile(observations, direction),
    observations: observations.filter((o) => o.direction === direction).length,
    note: noteFor(prediction),
  };
}

/**
 * The straight-line guess, as a last resort.
 *
 * This is what the whole observation log exists to replace, and it is kept only so that a
 * student on their first morning is given a number rather than a shrug.
 */
function fallbackFor(app: AtlasApp): TravelEstimate | null {
  const home = getHome(app);
  if (!home || home.latitude === null || home.longitude === null) return null;

  const campus = app.store.repo('campus_location').findAll({ limit: 1 })[0];
  if (!campus || campus.latitude === null || campus.longitude === null) return null;

  const km =
    haversineKm(
      { latitude: home.latitude, longitude: home.longitude },
      { latitude: num(campus.latitude), longitude: num(campus.longitude) },
    ) * constants.TRAVEL_DETOUR_FACTOR;

  const speed = constants.TRAVEL_SPEED_KMH[home.mode] ?? constants.TRAVEL_SPEED_KMH.walk!;
  const overhead = constants.TRAVEL_OVERHEAD_MIN[home.mode] ?? constants.TRAVEL_OVERHEAD_MIN.walk!;

  return {
    minutes: Math.round((km / speed) * 60 + overhead),
    freshness: 'estimated',
    legs: [{ mode: home.mode, minutes: Math.round((km / speed) * 60 + overhead) }],
    provider: null,
  };
}

function noteFor(prediction: CommutePrediction): string {
  switch (prediction.basis) {
    case 'this_weekday':
      return 'Predicted from your own trips on this weekday — the most specific evidence there is.';
    case 'all_days':
      return 'Predicted from your own trips, pooled across weekdays until there are enough of this one.';
    case 'fallback':
      return 'Still using the published route. Log the trips you make and this becomes your own times.';
    default:
      // The kernel already counted what there is. Restating it here as "no trips recorded" was
      // wrong the moment the first trip arrived — and the first trip is exactly when a student
      // looks to see whether logging it did anything.
      return prediction.rationale.summary;
  }
}
