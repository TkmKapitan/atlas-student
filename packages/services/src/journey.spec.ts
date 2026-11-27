/**
 * Journey service tests.
 *
 * The planning arithmetic is covered in the kernel. What these check is that the three things it
 * plans over come out of real data correctly: rides from a self-join that respects direction,
 * walks derived from where the stops actually are rather than from configuration, and a
 * destination that is a set. Plus the judgement afterwards, which has to be made against the
 * timetable that was in force at the time.
 */

import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { ensureProfile } from './setup.ts';
import { setHome } from './home.ts';
import { importStops, recordObservation } from './commute.ts';
import { watchStop, importTimetable } from './timetable.ts';
import { rideOptions, transferWalks, planCommute, judgeBoarding } from './journey.ts';

const WED = calendarDate('2026-07-08');
const at = (h: number, m: number): number => h * 60 + m;

/** Home, two boarding stops, a transfer pair 300 m apart, two campus stops. */
const STOPS = [
  ['90002', 'Lale', 41.0000, 29.0000],
  ['90012', 'Papatya', 41.0018, 29.0018],
  ['90020', 'Menekse', 40.9915, 28.9955],
  ['90040', 'Nergis', 40.9900, 28.9944],
  ['90070', 'Kampus A', 40.9680, 29.0460],
  ['90080', 'Kampus B', 40.9666, 29.0398],
] as const;

let dir: string;
let paths: { stopTimes: string; trips: string; routes: string; calendar: string };

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'atlas-j-'));
  const write = (name: string, lines: string[]): string => {
    const path = join(dir, name);
    writeFileSync(path, lines.join('\n'), 'utf8');
    return path;
  };

  paths = {
    stopTimes: write('stop_times.txt', [
      'trip_id,arrival_time,departure_time,stop_id,stop_sequence,timepoint',
      // The 101: Lale -> Papatya -> Menekse, three times.
      'A1,07:25:00,07:25:00,90002,1,0',
      'A1,07:29:00,07:29:00,90012,2,0',
      'A1,07:47:00,07:47:00,90020,9,0',
      'A2,07:40:00,07:40:00,90002,1,0',
      'A2,07:44:00,07:44:00,90012,2,0',
      'A2,08:02:00,08:02:00,90020,9,0',
      'A3,07:55:00,07:55:00,90002,1,0',
      'A3,07:59:00,07:59:00,90012,2,0',
      'A3,08:17:00,08:17:00,90020,9,0',
      // The 201: Nergis -> Kampus A.
      'B1,08:09:00,08:09:00,90040,1,0',
      'B1,08:41:00,08:41:00,90070,14,0',
      'B2,08:27:00,08:27:00,90040,1,0',
      'B2,08:56:00,08:56:00,90080,14,0',
      // A Sunday-only service, to prove the calendar filter reaches the planner.
      'C1,09:12:00,09:12:00,90002,1,0',
      'C1,09:37:00,09:37:00,90020,9,0',
    ]),
    trips: write('trips.txt', [
      'route_id,service_id,trip_id,direction_id',
      'R101,WEEKDAY,A1,1',
      'R101,WEEKDAY,A2,1',
      'R101,WEEKDAY,A3,1',
      'R201,WEEKDAY,B1,0',
      'R202,WEEKDAY,B2,0',
      'R101,SUNDAY,C1,1',
    ]),
    routes: write('routes.txt', [
      'route_id,route_short_name,route_long_name,route_type',
      'R101,101,PAPATYA - KONAK,3',
      'R201,201,NERGIS - KAMPUS,3',
      'R202,202,NERGIS - KAMPUS 2,3',
    ]),
    calendar: write('calendar.txt', [
      'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date',
      'WEEKDAY,1,1,1,1,1,0,0,20260624,20260828',
      'SUNDAY,0,0,0,0,0,0,1,20260624,20260828',
    ]),
  };
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

let app: AtlasApp;

beforeEach(async () => {
  const clock: Clock = {
    now: () => instant('2026-07-08T04:00:00.000Z'),
    timeZone: () => 'UTC',
    today: () => WED,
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

  ensureProfile(app, {
    displayName: 'Commuter',
    timeZone: 'UTC',
    dailyCapacityMin: 240,
    prepMinutes: 45,
    bufferMinutes: 10,
  });
  setHome(app, { label: 'Ev', address: null, latitude: 41.0022, longitude: 29.002, mode: 'transit' });

  const csv = [
    'DURAK_ID;DURAK_ADI;ENLEM;BOYLAM;DURAKTAN_GECEN_HATLAR',
    ...STOPS.map(([id, name, lat, lon]) => `${id};${name};${lat};${lon};101`),
  ].join('\n');
  const imported = importStops(app, csv);
  if (isErr(imported)) throw new Error(imported.error.message);

  const roles: Record<string, 'board' | 'transfer' | 'alight'> = {
    '90002': 'board',
    '90012': 'board',
    '90020': 'transfer',
    '90040': 'transfer',
    '90070': 'alight',
    '90080': 'alight',
  };
  for (const [id, label] of STOPS) {
    const r = watchStop(app, { externalId: id, label, role: roles[id]!, operator: 'eshot' });
    if (isErr(r)) throw new Error(r.error.message);
  }

  const tt = await importTimetable(app, paths);
  if (isErr(tt)) throw new Error(tt.error.message);
});

afterEach(() => app?.close());

describe('finding the rides', () => {
  it('offers a ride only in the direction the trip actually goes', () => {
    // The sequence comparison is what makes this a direction check. Without it the same trip
    // would offer a ride from the campus back to the house as though it were the way in.
    expect(rideOptions(app, WED, ['90002'], ['90020']).length).toBeGreaterThan(0);
    expect(rideOptions(app, WED, ['90020'], ['90002'])).toHaveLength(0);
  });

  it('takes the ride duration from the trip itself', () => {
    const rides = rideOptions(app, WED, ['90002'], ['90020']);
    const first = rides.find((r) => r.departMinute === at(7, 25))!;
    expect(first.arriveMinute).toBe(at(7, 47));
    expect(first.line).toBe('101');
  });

  it('leaves out services that do not run that day', () => {
    // The Sunday-only 09:12 must not appear on a Wednesday.
    const wednesday = rideOptions(app, WED, ['90002'], ['90020']);
    expect(wednesday.some((r) => r.departMinute === at(9, 12))).toBe(false);

    const sunday = rideOptions(app, calendarDate('2026-07-12'), ['90002'], ['90020']);
    expect(sunday.map((r) => r.departMinute)).toEqual([at(9, 12)]);
  });
});

describe('finding the walks', () => {
  it('works the transfer out from where the stops are, not from configuration', () => {
    // A student made to describe their route twice will describe it wrong once.
    const walks = transferWalks(app);
    const link = walks.find((w) => w.fromStopId === '90020' && w.toStopId === '90040');

    expect(link).toBeDefined();
    expect(link!.minutes).toBeGreaterThan(0);
    expect(link!.minutes).toBeLessThan(10);
  });

  it('does not invent a walk between stops that are nowhere near each other', () => {
    const walks = transferWalks(app);
    expect(walks.some((w) => w.fromStopId === '90020' && w.toStopId === '90070')).toBe(false);
  });
});

describe('planning the commute', () => {
  it('gives the latest departure that still gets there in time', () => {
    const plan = planCommute(app, { date: WED, arriveByMinute: at(8, 57) });
    if (isErr(plan)) throw new Error(plan.error.message);

    // The 07:25 also works. Being told to take it is why people stop reading the advice.
    expect(plan.value.leaveAt > '07:37').toBe(true);
    expect(plan.value.itinerary.arriveMinute).toBeLessThanOrEqual(at(8, 57));
  });

  it('names the stop to change at, in words', () => {
    const plan = planCommute(app, { date: WED, arriveByMinute: at(8, 57) });
    if (isErr(plan)) throw new Error(plan.error.message);

    expect(plan.value.transfer).not.toBeNull();
    expect(plan.value.transfer!.label).toBe('Nergis');
    expect(plan.value.transfer!.walkMinutes).toBeGreaterThan(0);
    expect(plan.value.steps.some((s) => s.includes('Nergis'))).toBe(true);
  });

  it('will accept whichever campus stop the bus it caught serves', () => {
    const plan = planCommute(app, { date: WED, arriveByMinute: at(8, 57) });
    if (isErr(plan)) throw new Error(plan.error.message);

    const last = plan.value.itinerary.legs[plan.value.itinerary.legs.length - 1]!;
    expect(['90070', '90080']).toContain(last.toStopId);
  });

  it('counts the walk from the front door', () => {
    const plan = planCommute(app, { date: WED, arriveByMinute: at(8, 57) });
    if (isErr(plan)) throw new Error(plan.error.message);
    expect(plan.value.itinerary.legs[0]!.fromStopId).toBe('home');
  });

  it('says nothing gets there rather than proposing something that does not', () => {
    const plan = planCommute(app, { date: WED, arriveByMinute: at(6, 7) });
    expect(isErr(plan)).toBe(true);
    if (!isErr(plan)) throw new Error('unreachable');
    expect(plan.error.message).toMatch(/nothing gets there by 06:07/);
  });

  it('says the timetable is missing rather than blaming the stops', () => {
    const plan = planCommute(app, { date: calendarDate('2027-03-01'), arriveByMinute: at(8, 57) });
    expect(isErr(plan)).toBe(true);
    if (!isErr(plan)) throw new Error('unreachable');
    expect(plan.error.message).toMatch(/no timetable for these stops on this date/);
  });
});

describe('judging the boarding afterwards', () => {
  it('counts what went past while waiting', () => {
    const verdict = judgeBoarding(app, {
      date: WED,
      stopExternalId: '90002',
      reachedStopMinute: at(7, 17),
      boardedMinute: at(7, 40),
      line: '101',
    });

    expect(verdict.verdict).toBe('missed_one');
    expect(verdict.missed).toBe(1);
    expect(verdict.rationale.summary).toMatch(/101 at 07:25/);
  });

  it('says nothing was missed when the first bus was taken', () => {
    const verdict = judgeBoarding(app, {
      date: WED,
      stopExternalId: '90002',
      reachedStopMinute: at(7, 22),
      boardedMinute: at(7, 25),
      line: '101',
    });
    expect(verdict.verdict).toBe('caught_it');
  });

  it('does not count buses going somewhere else as missed', () => {
    // A student waiting for the 101 has not missed three 201s that were never going their way.
    const verdict = judgeBoarding(app, {
      date: WED,
      stopExternalId: '90040',
      reachedStopMinute: at(8, 7),
      boardedMinute: at(8, 27),
      line: '202',
    });
    expect(verdict.missed).toBe(0);
  });

  it('admits it cannot judge a stop with no timetable', () => {
    const verdict = judgeBoarding(app, {
      date: WED,
      stopExternalId: '99999',
      reachedStopMinute: at(7, 17),
      boardedMinute: at(7, 40),
    });
    expect(verdict.verdict).toBe('no_timetable');
  });
});

describe('recording what happened', () => {
  it('stores the verdict with the trip, judged against the timetable in force', () => {
    // Judged now rather than on read: the timetable is replaced wholesale on every import, and
    // recomputing later would re-judge a July morning against a February schedule.
    const recorded = recordObservation(app, {
      direction: 'to_campus',
      travelledOn: '2026-07-08',
      leftAtMinute: at(7, 7),
      arrivedAtMinute: at(8, 19),
      boardedStopId: '90002',
      reachedStopMinute: at(7, 17),
      boardedMinute: at(7, 40),
      boardedLine: '101',
      transferStopId: '90040',
      alightedStopId: '90070',
      transfers: 1,
    });
    if (isErr(recorded)) throw new Error(recorded.error.message);

    expect(recorded.value.boarding!.verdict).toBe('missed_one');

    const row = app.store.db.get<Record<string, unknown>>(
      'SELECT boarding_verdict, missed_departures, transfer_stop_id FROM journey_observation',
    );
    expect(row!.boarding_verdict).toBe('missed_one');
    expect(row!.missed_departures).toBe(1);
    expect(row!.transfer_stop_id).toBe('90040');
  });

  it('still records a trip logged without any of the stop detail', () => {
    // Years of trips are already logged this way, and a field that forces somebody to remember
    // what they did not write down produces invented data.
    const recorded = recordObservation(app, {
      direction: 'to_campus',
      travelledOn: '2026-07-08',
      leftAtMinute: at(7, 7),
      arrivedAtMinute: at(7, 52),
    });
    if (isErr(recorded)) throw new Error(recorded.error.message);

    expect(recorded.value.durationMin).toBe(45);
    expect(recorded.value.boarding).toBeNull();
  });

  it('refuses a trip whose times cannot describe one', () => {
    expect(
      isErr(
        recordObservation(app, {
          direction: 'to_campus',
          travelledOn: '2026-07-08',
          leftAtMinute: at(7, 7),
          arrivedAtMinute: at(7, 7),
        }),
      ),
    ).toBe(true);
  });
});
