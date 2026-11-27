/**
 * The published timetable, for the stops that are actually used.
 *
 * The operator's feed is 2,172,097 stop times across the whole of İzmir. What goes in the
 * database is the few thousand that leave from the handful of stops this student stands at, and
 * the watch list is what draws that line. Widening the data means adding a stop and re-importing;
 * nothing else does, and nothing does it automatically.
 *
 * What this buys, beyond a smaller file: the timetable answers a question the observation log
 * cannot. Observations say how long the journey takes. The timetable says *which* bus — that the
 * 101 leaves stop A at 08:00 and the next at 08:15 — which is what turns "leave at 08:10" into
 * "leave at 08:05 for the 08:15", and what makes it possible to tell a missed bus from a slow one.
 */

import { z } from 'zod';
import {
  ok,
  err,
  isErr,
  atlasError,
  weekday as weekdayOf,
  type Result,
  type AtlasError,
  type CalendarDate,
} from '@atlas/contracts';
import { studentContext } from '@atlas/store';
import { readFilteredFeed, gtfsDate, type FeedPaths } from '@atlas/ingestion';
import type { AtlasApp } from './app.ts';
import { num, parseJson, txResult } from './util.ts';

// --- the watch list ----------------------------------------------------------

export const watchInput = z.object({
  externalId: z.string().min(1).max(40),
  label: z.string().min(1).max(120),
  role: z.enum(['board', 'transfer', 'alight', 'other']).default('other'),
  operator: z.string().max(40).default('eshot'),
});
export type WatchInput = z.infer<typeof watchInput>;

export interface WatchedStop {
  readonly id: string;
  readonly externalId: string;
  readonly label: string;
  readonly role: 'board' | 'transfer' | 'alight' | 'other';
  readonly operator: string;
  /** How many scheduled departures are held for this stop. Zero until a feed is imported. */
  readonly departures: number;
}

export function watchStop(app: AtlasApp, input: WatchInput): Result<string, AtlasError> {
  const repo = app.store.repo('transit_stop_watch');
  const existing = repo.findOne({ operator: input.operator, external_id: input.externalId });
  const values = {
    operator: input.operator,
    external_id: input.externalId,
    label: input.label,
    role: input.role,
  };

  const r = existing
    ? repo.update(studentContext(app.now), String(existing.id), values as never)
    : repo.insert(studentContext(app.now), values as never);
  return isErr(r) ? r : ok(String(r.value.id));
}

export function unwatchStop(app: AtlasApp, externalId: string): Result<true, AtlasError> {
  const row = app.store.repo('transit_stop_watch').findOne({ external_id: externalId });
  if (!row) return err(atlasError('not_found', `stop ${externalId} is not being watched`));
  const r = app.store.repo('transit_stop_watch').softDelete(studentContext(app.now), String(row.id));
  return isErr(r) ? r : ok(true);
}

export function watchedStops(app: AtlasApp): WatchedStop[] {
  return app.store
    .repo('transit_stop_watch')
    .findAll()
    .map((row) => {
      const externalId = String(row.external_id);
      const counted = app.store.db.get<{ n: number }>(
        'SELECT COUNT(*) AS n FROM transit_departure WHERE stop_external_id = ? AND deleted_at IS NULL',
        [externalId],
      );
      return {
        id: String(row.id),
        externalId,
        label: String(row.label),
        role: String(row.role) as WatchedStop['role'],
        operator: String(row.operator),
        departures: counted?.n ?? 0,
      };
    })
    .sort((a, b) => a.role.localeCompare(b.role) || a.label.localeCompare(b.label));
}

// --- importing ---------------------------------------------------------------

export interface TimetableImport {
  readonly stops: number;
  readonly departures: number;
  readonly lines: readonly string[];
  readonly services: number;
  readonly scannedRows: number;
  readonly validFrom: string | null;
  readonly validUntil: string | null;
  readonly note: string;
}

/**
 * Read a feed and keep only what leaves a watched stop.
 *
 * The whole import runs in one transaction, and the previous timetable for these stops is
 * removed first. Merging instead would leave last term's departures sitting alongside this
 * term's with nothing to tell them apart — and a timetable with two contradictory answers is
 * worse than one that is merely old, because at least an old one is consistently old.
 */
export async function importTimetable(
  app: AtlasApp,
  paths: FeedPaths,
  operator = 'eshot',
): Promise<Result<TimetableImport, AtlasError>> {
  const watched = watchedStops(app).filter((s) => s.operator === operator);
  if (watched.length === 0) {
    return err(
      atlasError(
        'not_found',
        'no stops are being watched, so there is nothing to import — add the stops you actually use first',
      ),
    );
  }

  // The read happens outside the transaction: it is the slow part, it touches no database, and
  // holding a write lock across an 84 MB scan would block every other query for its duration.
  const feed = await readFilteredFeed(paths, watched.map((s) => s.externalId));

  const routeById = new Map(feed.routes.map((r) => [r.routeId, r]));
  const tripById = new Map(feed.trips.map((t) => [t.tripId, t]));

  return txResult(app.store, () => {
    const ctx = studentContext(app.now);

    app.store.db.run('DELETE FROM transit_departure WHERE operator = ?', [operator]);
    app.store.db.run('DELETE FROM transit_service WHERE operator = ?', [operator]);

    for (const service of feed.services) {
      const inserted = app.store.repo('transit_service').insert(ctx, {
        operator,
        service_id: service.serviceId,
        days_json: JSON.stringify(service.days),
        starts_on: gtfsDate(service.startDate),
        ends_on: gtfsDate(service.endDate),
      } as never);
      if (isErr(inserted)) return inserted;
    }

    const lines = new Set<string>();
    let departures = 0;

    for (const departure of feed.departures) {
      const trip = tripById.get(departure.tripId);
      if (!trip) continue;
      const route = routeById.get(trip.routeId);
      // A departure whose line cannot be named is not useful to a student standing at a stop.
      if (!route || route.shortName.length === 0) continue;

      const inserted = app.store.repo('transit_departure').insert(ctx, {
        operator,
        stop_external_id: departure.stopId,
        line: route.shortName,
        trip_id: departure.tripId,
        service_id: trip.serviceId,
        direction_id: trip.directionId,
        departure_minute: departure.departureMinute,
        stop_sequence: departure.stopSequence,
      } as never);
      if (isErr(inserted)) return inserted;

      lines.add(route.shortName);
      departures++;
    }

    const validFrom = feed.validFrom ? gtfsDate(feed.validFrom) : null;
    const validUntil = feed.validUntil ? gtfsDate(feed.validUntil) : null;

    return ok({
      stops: watched.length,
      departures,
      lines: [...lines].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
      services: feed.services.length,
      scannedRows: feed.scannedRows,
      validFrom,
      validUntil,
      note:
        `${departures} departures on ${lines.size} lines across ${watched.length} stops, ` +
        `from ${feed.scannedRows.toLocaleString('en')} rows scanned` +
        (validUntil ? `. The feed covers ${validFrom} to ${validUntil}.` : '.'),
    });
  });
}

// --- reading it --------------------------------------------------------------

export interface ScheduledDeparture {
  readonly line: string;
  readonly tripId: string;
  readonly departureMinute: number;
  readonly directionId: number;
}

/**
 * What leaves this stop on this date, in order.
 *
 * Filtered by the service calendar, because a feed lists weekday, Saturday and Sunday timetables
 * together and returning all three would show a student three times as many buses as exist.
 */
export function departuresAt(
  app: AtlasApp,
  stopExternalId: string,
  date: CalendarDate,
  options: { fromMinute?: number; limit?: number; line?: string } = {},
): ScheduledDeparture[] {
  const day = weekdayOf(date);
  const active = new Set(
    app.store
      .repo('transit_service')
      .findAll()
      .filter((row) => {
        const days = parseJson<boolean[]>(row.days_json, []);
        if (days[day] !== true) return false;
        return date >= String(row.starts_on) && date <= String(row.ends_on);
      })
      .map((row) => String(row.service_id)),
  );

  if (active.size === 0) return [];

  // service_id has to be in the projection: filtering on a column that was not selected reads
  // as undefined, the calendar check passes for everything, and a student is shown the weekday,
  // Saturday and Sunday timetables at once — three times as many buses as exist.
  const rows = app.store.db.all(
    `SELECT line, trip_id, departure_minute, direction_id, service_id
       FROM transit_departure
      WHERE stop_external_id = ? AND deleted_at IS NULL AND departure_minute >= ?
      ORDER BY departure_minute ASC`,
    [stopExternalId, options.fromMinute ?? 0],
  ) as Record<string, unknown>[];

  const out: ScheduledDeparture[] = [];
  for (const row of rows) {
    if (!active.has(String(row.service_id))) continue;
    const line = String(row.line);
    if (options.line && line !== options.line) continue;
    out.push({
      line,
      tripId: String(row.trip_id),
      departureMinute: num(row.departure_minute),
      directionId: num(row.direction_id),
    });
    if (options.limit && out.length >= options.limit) break;
  }
  return out;
}

/** Whether the local timetable is worth trusting for a given date. */
export function timetableCoverage(app: AtlasApp): {
  departures: number;
  validFrom: string | null;
  validUntil: string | null;
  note: string;
} {
  const counted = app.store.db.get<{ n: number }>(
    'SELECT COUNT(*) AS n FROM transit_departure WHERE deleted_at IS NULL',
  );
  const span = app.store.db.get<{ from: string | null; until: string | null }>(
    'SELECT MIN(starts_on) AS "from", MAX(ends_on) AS until FROM transit_service WHERE deleted_at IS NULL',
  );

  const departures = counted?.n ?? 0;
  const validUntil = span?.until ?? null;
  const expired = validUntil !== null && validUntil < app.today;

  return {
    departures,
    validFrom: span?.from ?? null,
    validUntil,
    note:
      departures === 0
        ? 'No timetable imported yet. Add the stops you use and import a feed.'
        : expired
          ? `The imported timetable ran out on ${validUntil}. It is still being used because it is the only one there is — treat the times as approximate.`
          : `${departures} departures held, valid to ${validUntil}.`,
  };
}
