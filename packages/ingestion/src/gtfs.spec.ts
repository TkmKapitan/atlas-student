/**
 * GTFS parser tests.
 *
 * Two of these guard against corruption that would not show up for months. A route long name
 * containing a comma shifts every later column by one under a naive split, and the symptom is a
 * bus route whose name is a service id. A departure written `24:17` is the last bus home, and
 * both plausible mistakes — rejecting it, or wrapping it to `00:17` — lose exactly the departure
 * a student leaving the library at midnight is looking for.
 *
 * The rest guard the filter, which is the whole reason this parser exists rather than a loader.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { splitCsvLine, gtfsMinute, gtfsDate, readFilteredFeed, MAX_KEPT_ROWS } from './gtfs.ts';

describe('reading a CSV line', () => {
  it('keeps a field that contains a comma together', () => {
    // "PAPATYA - MERKEZ, IZMIR" is a real shape of route name, and a naive split shifts
    // every column after it — which surfaces months later as a route named after a service id.
    expect(splitCsvLine('9021,909,"PAPATYA - MERKEZ, IZMIR",3')).toEqual([
      '9021',
      '909',
      'PAPATYA - MERKEZ, IZMIR',
      '3',
    ]);
  });

  it('handles a doubled quote inside a quoted field', () => {
    expect(splitCsvLine('1,"He said ""stop""",2')).toEqual(['1', 'He said "stop"', '2']);
  });

  it('keeps empty fields in place rather than dropping them', () => {
    expect(splitCsvLine('a,,c')).toEqual(['a', '', 'c']);
    expect(splitCsvLine('a,b,')).toEqual(['a', 'b', '']);
  });
});

describe('reading a GTFS time', () => {
  it('reads an ordinary time as minutes past midnight', () => {
    expect(gtfsMinute('07:23:00')).toBe(7 * 60 + 23);
    expect(gtfsMinute('00:00:00')).toBe(0);
  });

  it('keeps the last bus home rather than wrapping it to the morning', () => {
    // 24:17 belongs to the service day that started yesterday. Wrapping it to 00:17 files the
    // last departure under the wrong day; rejecting it loses it entirely.
    expect(gtfsMinute('24:17:00')).toBe(24 * 60 + 17);
    expect(gtfsMinute('25:52:00')).toBe(25 * 60 + 52);
  });

  it('refuses a time it cannot read rather than guessing zero', () => {
    expect(gtfsMinute('')).toBeNull();
    expect(gtfsMinute('nonsense')).toBeNull();
    expect(gtfsMinute('7')).toBeNull();
  });
});

describe('reading a GTFS date', () => {
  it('expands the compact form', () => {
    expect(gtfsDate('20260624')).toBe('2026-06-24');
  });

  it('leaves anything else alone rather than mangling it', () => {
    expect(gtfsDate('2026-06-24')).toBe('2026-06-24');
    expect(gtfsDate('')).toBe('');
  });
});

describe('filtering a feed to the stops that matter', () => {
  let dir: string;
  let paths: { stopTimes: string; trips: string; routes: string; calendar: string };

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'atlas-gtfs-'));
    const write = (name: string, lines: string[]): string => {
      const path = join(dir, name);
      writeFileSync(path, lines.join('\n'), 'utf8');
      return path;
    };

    paths = {
      stopTimes: write('stop_times.txt', [
        'trip_id,arrival_time,departure_time,stop_id,stop_sequence,timepoint',
        'T1,07:23:00,07:23:00,90002,1,0',
        'T1,07:47:00,07:47:00,99999,2,0',
        'T2,07:41:00,07:41:00,90002,1,0',
        'T3,24:17:00,24:17:00,90002,1,0',
        'T9,08:07:00,08:07:00,55555,1,0',
      ]),
      trips: write('trips.txt', [
        'route_id,service_id,trip_id,direction_id,wheelchair_accessible,bikes_allowed,shape_id',
        'R101,WEEKDAY,T1,1,1,1,15',
        'R101,WEEKDAY,T2,1,1,1,15',
        'R101,SUNDAY,T3,1,1,1,15',
        'R99,WEEKDAY,T9,0,1,1,20',
      ]),
      routes: write('routes.txt', [
        'route_id,route_short_name,route_long_name,route_type',
        'R101,101,"PAPATYA - KONAK, IZMIR",3',
        'R99,99,SOMEWHERE ELSE,3',
      ]),
      calendar: write('calendar.txt', [
        'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date',
        'WEEKDAY,1,1,1,1,1,0,0,20260624,20260828',
        'SUNDAY,0,0,0,0,0,0,1,20260628,20260828',
        'UNUSED,1,1,1,1,1,1,1,20260101,20261231',
      ]),
    };
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('keeps only the departures from the stops asked about', async () => {
    const feed = await readFilteredFeed(paths, ['90002']);

    expect(feed.departures).toHaveLength(3);
    expect(feed.departures.every((d) => d.stopId === '90002')).toBe(true);
    expect(feed.scannedRows).toBe(5);
  });

  it('follows those departures back to their trips, routes and calendars — and no further', async () => {
    const feed = await readFilteredFeed(paths, ['90002']);

    expect(feed.trips.map((t) => t.tripId).sort()).toEqual(['T1', 'T2', 'T3']);
    expect(feed.routes).toHaveLength(1);
    expect(feed.routes[0]!.shortName).toBe('101');
    // The route name has a comma in it, and it survived.
    expect(feed.routes[0]!.longName).toBe('PAPATYA - KONAK, IZMIR');
    // UNUSED is in the calendar but no kept trip runs on it.
    expect(feed.services.map((s) => s.serviceId).sort()).toEqual(['SUNDAY', 'WEEKDAY']);
  });

  it('reorders the weekday columns so Sunday comes first', async () => {
    // GTFS lists Monday first; everything else in ATLAS numbers weekdays from Sunday, and doing
    // the shift at every call site is how one of them ends up off by a day.
    const feed = await readFilteredFeed(paths, ['90002']);
    const weekday = feed.services.find((s) => s.serviceId === 'WEEKDAY')!;
    const sunday = feed.services.find((s) => s.serviceId === 'SUNDAY')!;

    expect(weekday.days).toEqual([false, true, true, true, true, true, false]);
    expect(sunday.days).toEqual([true, false, false, false, false, false, false]);
  });

  it('reports the window the feed actually covers', async () => {
    const feed = await readFilteredFeed(paths, ['90002']);
    expect(feed.validFrom).toBe('20260624');
    expect(feed.validUntil).toBe('20260828');
  });

  it('returns the departures in time order, with the night bus last', async () => {
    const feed = await readFilteredFeed(paths, ['90002']);
    expect(feed.departures.map((d) => d.departureMinute)).toEqual([
      7 * 60 + 23,
      7 * 60 + 41,
      24 * 60 + 17,
    ]);
  });

  it('reads nothing at all when no stops are asked for', async () => {
    const feed = await readFilteredFeed(paths, []);
    expect(feed.departures).toHaveLength(0);
    // And it did not scan the file to find that out.
    expect(feed.scannedRows).toBe(0);
  });

  it('finds a stop by name in the header rather than by column position', async () => {
    // A published feed gains a column eventually, and reading by index would then take the
    // stop sequence for the stop id.
    const reordered = join(dir, 'stop_times_reordered.txt');
    writeFileSync(
      reordered,
      [
        'stop_id,trip_id,stop_sequence,departure_time,arrival_time,extra_new_column',
        '90002,T1,1,07:23:00,07:23:00,whatever',
      ].join('\n'),
      'utf8',
    );

    const feed = await readFilteredFeed({ ...paths, stopTimes: reordered }, ['90002']);
    expect(feed.departures).toHaveLength(1);
    expect(feed.departures[0]!.departureMinute).toBe(7 * 60 + 23);
  });
});

describe('a feed built to exhaust memory', () => {
  const STOP_HEADER = 'trip_id,arrival_time,departure_time,stop_id,stop_sequence,timepoint';
  const TRIP_HEADER = 'route_id,service_id,trip_id,direction_id';
  const ROUTE_HEADER = 'route_id,route_short_name,route_long_name';
  const CAL_HEADER = 'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date';

  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'atlas-gtfs-hostile-'));
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const write = (name: string, text: string): string => {
    const path = join(dir, name);
    writeFileSync(path, text, 'utf8');
    return path;
  };
  const emptyRest = () => ({
    trips: write('trips_empty.txt', TRIP_HEADER),
    routes: write('routes_empty.txt', ROUTE_HEADER),
    calendar: write('calendar_empty.txt', CAL_HEADER),
  });

  it('refuses a feed with more matching departures than the cap', async () => {
    // Stop ids are public, so repeated matching rows are cheap to produce; without the cap
    // every one of them is retained and later inserted, one by one, in a single transaction.
    const row = 'T,07:00:00,07:00:00,90002,1,0\n';
    const stopTimes = write('stop_times_many.txt', STOP_HEADER + '\n' + row.repeat(MAX_KEPT_ROWS + 1));
    await expect(readFilteredFeed({ stopTimes, ...emptyRest() }, ['90002'])).rejects.toThrow(/departures/);
  });

  it('dedups distinct service ids in one pass, not quadratically', async () => {
    // The old keep-first filter compared every pair: 20,000 distinct ids is ~200 million
    // comparisons, seconds of frozen event loop. A Set keeps the first in linear time.
    const n = 20_000;
    const stopRows: string[] = [];
    const tripRows: string[] = [];
    const calRows: string[] = [];
    for (let i = 0; i < n; i++) {
      stopRows.push(`T${i},07:00:00,07:00:00,90002,1,0`);
      tripRows.push(`R1,S${i},T${i},1`);
      calRows.push(`S${i},1,1,1,1,1,0,0,20260624,20260828`);
    }
    const paths = {
      stopTimes: write('stop_times_services.txt', STOP_HEADER + '\n' + stopRows.join('\n')),
      trips: write('trips_services.txt', TRIP_HEADER + '\n' + tripRows.join('\n')),
      routes: write('routes_services.txt', ROUTE_HEADER + '\nR1,101,KONAK'),
      calendar: write('calendar_services.txt', CAL_HEADER + '\n' + calRows.join('\n')),
    };

    const start = performance.now();
    const feed = await readFilteredFeed(paths, ['90002']);
    expect(performance.now() - start).toBeLessThan(1000);
    expect(feed.departures).toHaveLength(n);
    expect(feed.services).toHaveLength(n);
  });

  it('refuses a file whose one line runs to megabytes', async () => {
    // readline buffers a whole line before yielding it, so without a bound on the byte stream
    // a 512 MB file with no newline becomes one ~1 GB string.
    const stopTimes = write('stop_times_long.txt', STOP_HEADER + '\n' + 'a'.repeat(2 * 1024 * 1024));
    await expect(readFilteredFeed({ stopTimes, ...emptyRest() }, ['90002'])).rejects.toThrow(/line/);
  });

  it('keeps the first of a repeated service id, and the window across all of them', async () => {
    const paths = {
      stopTimes: write('stop_times_dup.txt', STOP_HEADER + '\nT1,07:00:00,07:00:00,90002,1,0'),
      trips: write('trips_dup.txt', TRIP_HEADER + '\nR1,WEEKDAY,T1,1'),
      routes: write('routes_dup.txt', ROUTE_HEADER + '\nR1,101,KONAK'),
      calendar: write(
        'calendar_dup.txt',
        CAL_HEADER + '\nWEEKDAY,1,1,1,1,1,0,0,20260624,20260828\nWEEKDAY,0,0,0,0,0,1,1,20260101,20261231',
      ),
    };
    const feed = await readFilteredFeed(paths, ['90002']);
    expect(feed.services).toHaveLength(1);
    expect(feed.services[0]!.startDate).toBe('20260624');
    expect(feed.validFrom).toBe('20260101');
    expect(feed.validUntil).toBe('20261231');
  });
});
