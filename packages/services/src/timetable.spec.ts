/**
 * Timetable service tests.
 *
 * The point of the whole stage is the filter: the feed holds a city and the database holds the
 * handful of stops that are actually stood at. So the tests that matter are that the watch list
 * is what draws that line, that a re-import replaces rather than accumulates, and that a
 * departure is only offered on a day its service actually runs — the last of which is easy to
 * get wrong in a way that shows a student three timetables at once and no sign that it has.
 */

import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import {
  watchStop,
  unwatchStop,
  watchedStops,
  importTimetable,
  departuresAt,
  timetableCoverage,
} from './timetable.ts';

let dir: string;
let paths: { stopTimes: string; trips: string; routes: string; calendar: string };

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'atlas-tt-'));
  const write = (name: string, lines: string[]): string => {
    const path = join(dir, name);
    writeFileSync(path, lines.join('\n'), 'utf8');
    return path;
  };

  paths = {
    stopTimes: write('stop_times.txt', [
      'trip_id,arrival_time,departure_time,stop_id,stop_sequence,timepoint',
      'T1,07:23:00,07:23:00,90002,1,0',
      'T2,07:41:00,07:41:00,90002,1,0',
      'T3,09:12:00,09:12:00,90002,1,0', // Sunday only
      'T4,07:47:00,07:47:00,90040,3,0',
      'T9,08:07:00,08:07:00,99999,1,0', // a stop nobody watches
    ]),
    trips: write('trips.txt', [
      'route_id,service_id,trip_id,direction_id',
      'R101,WEEKDAY,T1,1',
      'R101,WEEKDAY,T2,1',
      'R101,SUNDAY,T3,1',
      'R201,WEEKDAY,T4,0',
      'R99,WEEKDAY,T9,0',
    ]),
    routes: write('routes.txt', [
      'route_id,route_short_name,route_long_name,route_type',
      'R101,101,PAPATYA - KONAK,3',
      'R201,201,NERGIS - KAMPUS,3',
      'R99,99,ELSEWHERE,3',
    ]),
    calendar: write('calendar.txt', [
      'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date',
      'WEEKDAY,1,1,1,1,1,0,0,20260624,20260828',
      'SUNDAY,0,0,0,0,0,0,1,20260624,20260828',
    ]),
  };
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A Wednesday inside the feed's validity window. */
const WEDNESDAY = calendarDate('2026-07-08');
const SUNDAY = calendarDate('2026-07-12');

let app: AtlasApp;
let clock: Clock;

beforeEach(() => {
  clock = {
    now: () => instant('2026-07-08T06:00:00.000Z'),
    timeZone: () => 'UTC',
    today: () => WEDNESDAY,
  };
  const opened = AtlasApp.open({
    dbPath: ':memory:',
    skipGuard: true,
    autoBackup: false,
    clock,
    registry: new ProviderRegistry(0),
  });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;
});

afterEach(() => {
  app?.close();
});

const watch = (externalId: string, label: string, role: 'board' | 'transfer' | 'alight' = 'board') => {
  const r = watchStop(app, { externalId, label, role, operator: 'eshot' });
  if (isErr(r)) throw new Error(r.error.message);
};

describe('the watch list', () => {
  it('is what decides how much of the city gets imported', async () => {
    watch('90002', 'Lale');
    const imported = await importTimetable(app, paths);
    if (isErr(imported)) throw new Error(imported.error.message);

    // Five rows in the file; three of them leave Lale.
    expect(imported.value.scannedRows).toBe(5);
    expect(imported.value.departures).toBe(3);
    expect(imported.value.stops).toBe(1);
  });

  it('widens only when a stop is added and the feed re-read', async () => {
    watch('90002', 'Lale');
    await importTimetable(app, paths);
    expect(watchedStops(app).find((s) => s.externalId === '90002')!.departures).toBe(3);

    watch('90040', 'Nergis', 'transfer');
    const again = await importTimetable(app, paths);
    if (isErr(again)) throw new Error(again.error.message);
    expect(again.value.departures).toBe(4);
  });

  it('refuses to import when nothing is being watched', async () => {
    const attempt = await importTimetable(app, paths);
    expect(isErr(attempt)).toBe(true);
    if (!isErr(attempt)) throw new Error('unreachable');
    expect(attempt.error.message).toMatch(/no stops are being watched/);
  });

  it('does not duplicate a stop that is watched twice', () => {
    watch('90002', 'Lale');
    watch('90002', 'Lale, corrected label');
    expect(watchedStops(app)).toHaveLength(1);
    expect(watchedStops(app)[0]!.label).toBe('Lale, corrected label');
  });

  it('can stop watching a stop', () => {
    watch('90002', 'Lale');
    const removed = unwatchStop(app, '90002');
    if (isErr(removed)) throw new Error(removed.error.message);
    expect(watchedStops(app)).toHaveLength(0);
    expect(isErr(unwatchStop(app, '90002'))).toBe(true);
  });
});

describe('re-importing', () => {
  it('replaces the timetable rather than stacking a second one on top', async () => {
    // Two contradictory answers is worse than one that is merely old: at least an old timetable
    // is consistently old.
    watch('90002', 'Lale');
    await importTimetable(app, paths);
    await importTimetable(app, paths);
    await importTimetable(app, paths);

    const counted = app.store.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM transit_departure');
    expect(counted!.n).toBe(3);
  });
});

describe('what leaves a stop on a given day', () => {
  beforeEach(async () => {
    watch('90002', 'Lale');
    watch('90040', 'Nergis', 'transfer');
    await importTimetable(app, paths);
  });

  it('offers only the services that actually run that day', async () => {
    // The feed carries weekday and Sunday timetables together. Returning both would show a
    // student twice the buses that exist, with nothing to say which were real.
    const weekday = departuresAt(app, '90002', WEDNESDAY);
    expect(weekday.map((d) => d.departureMinute)).toEqual([7 * 60 + 23, 7 * 60 + 41]);

    const sunday = departuresAt(app, '90002', SUNDAY);
    expect(sunday.map((d) => d.departureMinute)).toEqual([9 * 60 + 12]);
  });

  it('names the line, which is the thing the observation log cannot', () => {
    expect(departuresAt(app, '90002', WEDNESDAY)[0]!.line).toBe('101');
    expect(departuresAt(app, '90040', WEDNESDAY)[0]!.line).toBe('201');
  });

  it('answers "what is next" from a given minute', () => {
    const next = departuresAt(app, '90002', WEDNESDAY, { fromMinute: 7 * 60 + 27, limit: 1 });
    expect(next).toHaveLength(1);
    expect(next[0]!.departureMinute).toBe(7 * 60 + 41);
  });

  it('can be asked about one line only', () => {
    expect(departuresAt(app, '90002', WEDNESDAY, { line: '201' })).toHaveLength(0);
    expect(departuresAt(app, '90002', WEDNESDAY, { line: '101' })).toHaveLength(2);
  });

  it('returns nothing for a date outside the feed rather than pretending', () => {
    expect(departuresAt(app, '90002', calendarDate('2027-01-05'))).toHaveLength(0);
  });

  it('never returns a stop it was not asked about', () => {
    expect(departuresAt(app, '99999', WEDNESDAY)).toHaveLength(0);
  });
});

describe('saying how good the timetable is', () => {
  it('admits when there is none', () => {
    expect(timetableCoverage(app).note).toMatch(/No timetable imported yet/);
  });

  it('reports the window while it is current', async () => {
    watch('90002', 'Lale');
    await importTimetable(app, paths);

    const coverage = timetableCoverage(app);
    expect(coverage.departures).toBe(3);
    expect(coverage.validUntil).toBe('2026-08-28');
    expect(coverage.note).toMatch(/valid to 2026-08-28/);
  });

  it('says the times are approximate once the feed has run out', async () => {
    // Which is the honest state today: the published feed expired in August and is still the
    // only one there is.
    watch('90002', 'Lale');
    await importTimetable(app, paths);

    const later = AtlasApp.open({
      dbPath: ':memory:',
      skipGuard: true,
      autoBackup: false,
      clock: { now: () => instant('2026-11-11T06:00:00.000Z'), timeZone: () => 'UTC', today: () => calendarDate('2026-11-11') },
      registry: new ProviderRegistry(0),
    });
    if (isErr(later)) throw new Error(later.error.message);
    try {
      const r = watchStop(later.value, { externalId: '90002', label: 'Lale', role: 'board', operator: 'eshot' });
      if (isErr(r)) throw new Error(r.error.message);
      await importTimetable(later.value, paths);

      const coverage = timetableCoverage(later.value);
      expect(coverage.note).toMatch(/ran out on 2026-08-28/);
      expect(coverage.note).toMatch(/approximate/);
    } finally {
      later.value.close();
    }
  });
});
