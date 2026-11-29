/**
 * GTFS — reading a transit feed without swallowing a city.
 *
 * `stop_times.txt` in the İzmir bus feed is 2,172,097 rows and 84 MB. Importing it whole would be
 * wrong twice over: this database is backed up, exported encrypted and synced between devices, so
 * the whole city's timetable would ride along in every one of those; and 99.9% of it is departures
 * from stops this student will never stand at.
 *
 * So the parser is built around a filter rather than around a loader. Give it the handful of stop
 * ids that matter and it streams the file, keeps the few thousand rows that mention them, and
 * follows those back to their trips, routes and service calendars. Four stops is roughly two
 * thousand departures — a factor of a thousand.
 *
 * Streaming, not `readFileSync().split()`. Splitting 84 MB produces a two-million-element array
 * and holds the whole file as a string at the same time; on a student's laptop that is a
 * noticeable pause and, on a bigger feed, a heap that does not fit.
 */

import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { Readable, Transform } from 'node:stream';
import { createGunzip } from 'node:zlib';

/**
 * Ceiling on what one feed may retain, per collection.
 *
 * The filter exists to keep a few thousand departures. A feed matching far more than that is
 * either broken or built to exhaust memory — stop ids are public, so repeated matching rows
 * are cheap to produce — and is refused rather than half-imported.
 */
// A busy interchange watched across weekday, Saturday and Sunday timetables keeps tens of thousands of
// departures; this bounds a hostile feed (about 50 MB at most), not a real one.
export const MAX_KEPT_ROWS = 500_000;

/** GTFS rows are under a kilobyte; a megabyte without a newline is not a timetable. */
const MAX_LINE_BYTES = 1_048_576;

const refuse = (what: string): never => {
  throw new Error(`this GTFS feed has more than ${MAX_KEPT_ROWS} ${what} — refusing it rather than exhausting memory`);
};

/** A departure from one of the stops asked about. */
export interface GtfsDeparture {
  readonly stopId: string;
  readonly tripId: string;
  /** Minutes past midnight. GTFS allows 24:xx and beyond for trips that run past midnight. */
  readonly departureMinute: number;
  readonly stopSequence: number;
}

export interface GtfsTrip {
  readonly tripId: string;
  readonly routeId: string;
  readonly serviceId: string;
  readonly directionId: number;
}

export interface GtfsRoute {
  readonly routeId: string;
  /** The number on the front of the bus: "101", "201". */
  readonly shortName: string;
  readonly longName: string;
}

export interface GtfsService {
  readonly serviceId: string;
  /** Sunday first, matching CalendarDate's own weekday numbering. */
  readonly days: readonly boolean[];
  readonly startDate: string;
  readonly endDate: string;
}

export interface GtfsFeed {
  readonly departures: readonly GtfsDeparture[];
  readonly trips: readonly GtfsTrip[];
  readonly routes: readonly GtfsRoute[];
  readonly services: readonly GtfsService[];
  readonly scannedRows: number;
  readonly validFrom: string | null;
  readonly validUntil: string | null;
}

/**
 * A GTFS time, in minutes past midnight.
 *
 * `24:10:00` is legal and means ten past midnight on the *service* day that started yesterday —
 * a night bus. Rejecting it, or wrapping it to 00:10, both silently lose the last departures of
 * the evening, which are exactly the ones a student coming home from the library needs.
 */
export function gtfsMinute(text: string): number | null {
  const parts = text.trim().split(':');
  if (parts.length < 2) return null;
  const hours = Number(parts[0]);
  const minutes = Number(parts[1]);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null;
  return hours * 60 + minutes;
}

/**
 * Split one CSV line.
 *
 * GTFS is comma-separated with optional double quotes, and route long names genuinely contain
 * commas ("PAPATYA - MERKEZ, IZMIR"). A naive `split(',')` shifts every field after one
 * of those by a column, which is the sort of corruption that shows up months later as a bus
 * route with a service id for a name.
 */
export function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let field = '';
  let quoted = false;

  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quoted) {
      if (c === '"') {
        if (line[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      out.push(field);
      field = '';
    } else field += c;
  }
  out.push(field);
  return out.map((f) => f.trim());
}

/** Column positions by header name, so a feed that gains a column does not shift the data. */
function headerIndex(line: string): Map<string, number> {
  // The byte-order mark, written as an escape: a literal one here is invisible in every
  // editor and turns the first header name into something that matches nothing.
  const cells = splitCsvLine(line.replace(/^\uFEFF/, ''));
  return new Map(cells.map((name, i) => [name.trim().toLowerCase(), i]));
}

/**
 * Refuse a line that runs past the cap.
 *
 * `readline` buffers a whole line before yielding it, so a 512 MB file with no newline becomes
 * one ~1 GB string no matter what the consumer does. The check has to sit on the byte stream,
 * upstream of the line reader. Newlines are found with `indexOf` rather than a byte loop so a
 * legitimate 84 MB feed pays almost nothing for the guard.
 */
function limitLineLength(input: Readable): Readable {
  let run = 0;
  const guard = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      let i = 0;
      for (;;) {
        const nl = chunk.indexOf('\n', i);
        const end = nl === -1 ? chunk.length : nl;
        run += end - i;
        if (run > MAX_LINE_BYTES) {
          callback(new Error(`a GTFS line exceeds ${MAX_LINE_BYTES} bytes — refusing the feed`));
          return;
        }
        if (nl === -1) break;
        run = 0;
        i = nl + 1;
      }
      callback(null, chunk);
    },
  });
  return input.pipe(guard);
}

/**
 * Read one GTFS text file line by line.
 *
 * `onRow` gets the header map and the split cells. Returning `false` stops the scan early — used
 * by nothing yet, but the alternative is that a caller wanting the first match reads all two
 * million rows.
 */
async function scan(
  source: string | Readable,
  onRow: (cells: string[], index: Map<string, number>) => boolean | void,
): Promise<number> {
  const stream =
    typeof source === 'string'
      ? source.endsWith('.gz')
        ? createReadStream(source).pipe(createGunzip())
        : createReadStream(source, { encoding: 'utf8' })
      : source;

  const lines = createInterface({ input: limitLineLength(stream), crlfDelay: Infinity });
  let index: Map<string, number> | null = null;
  let count = 0;

  for await (const line of lines) {
    if (line.length === 0) continue;
    if (index === null) {
      index = headerIndex(line);
      continue;
    }
    count++;
    if (onRow(splitCsvLine(line), index) === false) break;
  }

  lines.close();
  return count;
}

export interface FeedPaths {
  readonly stopTimes: string;
  readonly trips: string;
  readonly routes: string;
  readonly calendar: string;
}

/**
 * Read a feed, keeping only what touches the given stops.
 *
 * Three passes, in the only order that works. Stop times first, because that is what the filter
 * applies to and what yields the set of relevant trips. Then trips, to learn which route and
 * service calendar each belongs to. Then routes and the calendar, which are small enough to read
 * whole. Doing trips first would mean either holding all 64,000 of them or reading the big file
 * twice.
 */
export async function readFilteredFeed(
  paths: FeedPaths,
  stopIds: readonly string[],
): Promise<GtfsFeed> {
  const wanted = new Set(stopIds.map((id) => id.trim()));
  if (wanted.size === 0) {
    return { departures: [], trips: [], routes: [], services: [], scannedRows: 0, validFrom: null, validUntil: null };
  }

  const departures: GtfsDeparture[] = [];
  const tripIds = new Set<string>();

  const scannedRows = await scan(paths.stopTimes, (cells, index) => {
    const stopId = cells[index.get('stop_id') ?? 3] ?? '';
    if (!wanted.has(stopId)) return;

    const minute = gtfsMinute(cells[index.get('departure_time') ?? 2] ?? '');
    if (minute === null) return;

    if (departures.length >= MAX_KEPT_ROWS) refuse('departures for the watched stops');
    const tripId = cells[index.get('trip_id') ?? 0] ?? '';
    tripIds.add(tripId);
    departures.push({
      stopId,
      tripId,
      departureMinute: minute,
      stopSequence: Number(cells[index.get('stop_sequence') ?? 4] ?? 0),
    });
  });

  const trips: GtfsTrip[] = [];
  const routeIds = new Set<string>();
  const serviceIds = new Set<string>();

  await scan(paths.trips, (cells, index) => {
    const tripId = cells[index.get('trip_id') ?? 2] ?? '';
    if (!tripIds.has(tripId)) return;

    if (trips.length >= MAX_KEPT_ROWS) refuse('trips');
    const routeId = cells[index.get('route_id') ?? 0] ?? '';
    const serviceId = cells[index.get('service_id') ?? 1] ?? '';
    routeIds.add(routeId);
    serviceIds.add(serviceId);
    trips.push({
      tripId,
      routeId,
      serviceId,
      directionId: Number(cells[index.get('direction_id') ?? 3] ?? 0),
    });
  });

  const routes: GtfsRoute[] = [];
  await scan(paths.routes, (cells, index) => {
    const routeId = cells[index.get('route_id') ?? 0] ?? '';
    if (!routeIds.has(routeId)) return;
    if (routes.length >= MAX_KEPT_ROWS) refuse('routes');
    routes.push({
      routeId,
      shortName: cells[index.get('route_short_name') ?? 1] ?? '',
      longName: cells[index.get('route_long_name') ?? 2] ?? '',
    });
  });

  const services: GtfsService[] = [];
  const seenServices = new Set<string>();
  let validFrom: string | null = null;
  let validUntil: string | null = null;

  await scan(paths.calendar, (cells, index) => {
    const serviceId = cells[index.get('service_id') ?? 0] ?? '';
    if (!serviceIds.has(serviceId)) return;

    // GTFS lists Monday first; everything in ATLAS numbers weekdays from Sunday, so the columns
    // are reordered here rather than at every call site.
    const day = (name: string): boolean => (cells[index.get(name) ?? -1] ?? '0') === '1';
    const startDate = cells[index.get('start_date') ?? 8] ?? '';
    const endDate = cells[index.get('end_date') ?? 9] ?? '';

    if (validFrom === null || startDate < validFrom) validFrom = startDate;
    if (validUntil === null || endDate > validUntil) validUntil = endDate;

    // A feed can list the same service_id twice (the İzmir one does); keep the first. A Set
    // here rather than a filter over the whole array at the end: that filter was quadratic,
    // and a calendar of a hundred thousand distinct ids froze the event loop for minutes.
    if (seenServices.has(serviceId)) return;
    if (services.length >= MAX_KEPT_ROWS) refuse('services');
    seenServices.add(serviceId);
    services.push({
      serviceId,
      days: [
        day('sunday'),
        day('monday'),
        day('tuesday'),
        day('wednesday'),
        day('thursday'),
        day('friday'),
        day('saturday'),
      ],
      startDate,
      endDate,
    });
  });

  return {
    departures: departures.sort(
      (a, b) => a.departureMinute - b.departureMinute || a.stopId.localeCompare(b.stopId),
    ),
    trips,
    routes,
    services,
    scannedRows,
    validFrom,
    validUntil,
  };
}

/** `20260624` as it appears in a GTFS calendar → `2026-06-24`. */
export const gtfsDate = (compact: string): string =>
  /^\d{8}$/.test(compact)
    ? `${compact.slice(0, 4)}-${compact.slice(4, 6)}-${compact.slice(6, 8)}`
    : compact;
