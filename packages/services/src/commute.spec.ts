/**
 * Commute service tests.
 *
 * The prediction engine is covered in the kernel. What matters here is the bookkeeping the
 * promise rests on: that a real operator file imports and re-imports without duplicating, that
 * a trip logged from the phone becomes a measurement rather than a memory, and — the point of
 * the whole stage — that once there are enough of them the day's wake-up time is derived from
 * what actually happened rather than from a line drawn on a map.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { ensureProfile, createInstitution, createTerm, createCourse, addLocation, addClassMeeting } from './setup.ts';
import { setHome } from './home.ts';
import { dayView } from './travel.ts';
import {
  importStops,
  MAX_STOP_ROWS,
  nearestStops,
  stopCount,
  recordObservation,
  commuteFor,
  loadObservations,
  createRoute,
  listRoutes,
} from './commute.ts';

/** A Thursday, mid-term. */
const START = instant('2026-11-12T06:00:00.000Z');

const HOME = { latitude: 41.0000, longitude: 29.0000 };
const CAMPUS = { latitude: 41.0373, longitude: 29.0806 };

/** Four columns in the operator's own order, plus a couple of rows worth testing. */
const CSV = [
  'DURAK_ID;DURAK_ADI;ENLEM;BOYLAM;DURAKTAN_GECEN_HATLAR',
  '90105;Karanfil;40.9964;28.9989;404',
  '90107;Karanfil;40.9962;28.9990;505',
  '90133;Lavanta;40.7230;29.0594;303',
  '90199;Bozuk Satır;;29.1;101',
  '90200;Kampüs;41.03710000;29.08030000;101-202',
].join('\n');

let app: AtlasApp;
let clock: Clock;
let courseId: string;
let campusId: string;

beforeEach(() => {
  clock = { now: () => START, timeZone: () => 'UTC', today: () => calendarDate('2026-11-12') };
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
  const inst = createInstitution(app, { name: 'Ege' });
  if (isErr(inst)) throw new Error(inst.error.message);
  const term = createTerm(app, inst.value, {
    name: 'Fall 2026',
    kind: 'fall',
    startsOn: calendarDate('2026-09-21'),
    endsOn: calendarDate('2027-01-15'),
    week1StartsOn: calendarDate('2026-09-21'),
  });
  if (isErr(term)) throw new Error(term.error.message);
  const course = createCourse(app, term.value, { title: 'Calculus I', priorityWeight: 1 });
  if (isErr(course)) throw new Error(course.error.message);
  courseId = course.value;

  const campus = addLocation(app, inst.value, {
    name: 'Kampüs',
    latitude: CAMPUS.latitude,
    longitude: CAMPUS.longitude,
  });
  if (isErr(campus)) throw new Error(campus.error.message);
  campusId = campus.value;

  setHome(app, {
    label: 'Ev',
    address: null,
    latitude: HOME.latitude,
    longitude: HOME.longitude,
    mode: 'transit',
  });
});

afterEach(() => {
  app?.close();
});

/** Thursdays, most recent last. */
const THURSDAYS = ['2026-10-08', '2026-10-15', '2026-10-22', '2026-10-29', '2026-11-05'];

const logTrip = (travelledOn: string, minutes: number, over: Record<string, unknown> = {}) => {
  const r = recordObservation(app, {
    routeId: null,
    direction: 'to_campus',
    travelledOn,
    leftAtMinute: 7 * 60,
    arrivedAtMinute: 7 * 60 + minutes,
    waitedMin: null,
    transfers: 1,
    lines: ['101'],
    note: null,
    ...over,
  });
  if (isErr(r)) throw new Error(r.error.message);
  return r.value;
};

describe('the operator stop catalogue', () => {
  it('imports what it can and refuses to invent what it cannot', () => {
    const r = importStops(app, CSV);
    if (isErr(r)) throw new Error(r.error.message);

    // A stop with no latitude would otherwise be searchable as the point (0, 0), in the Atlantic.
    expect(r.value.imported).toBe(4);
    expect(r.value.skipped).toBe(1);
    expect(stopCount(app)).toBe(4);
  });

  it('re-imports in place rather than duplicating the city', () => {
    importStops(app, CSV);
    const again = importStops(app, CSV);
    if (isErr(again)) throw new Error(again.error.message);

    expect(again.value.imported).toBe(0);
    expect(again.value.updated).toBe(4);
    expect(stopCount(app)).toBe(4);
  });

  it('reads by header name, not by column position', () => {
    // A published open-data file gains a column eventually, and reading by index would then
    // import longitudes as latitudes without anything noticing.
    const reordered = [
      'DURAKTAN_GECEN_HATLAR;BOYLAM;ENLEM;DURAK_ADI;DURAK_ID',
      '404;28.9989;40.9964;Karanfil;90105',
    ].join('\n');

    const r = importStops(app, reordered);
    if (isErr(r)) throw new Error(r.error.message);

    const stop = nearestStops(app, { latitude: 40.9963, longitude: 28.9989 })[0]!;
    expect(stop.name).toBe('Karanfil');
    expect(stop.latitude).toBeCloseTo(40.996, 2);
  });

  it('rejects a file that is not the file it says it is', () => {
    expect(isErr(importStops(app, 'a,b,c\n1,2,3'))).toBe(true);
    expect(isErr(importStops(app, ''))).toBe(true);
  });

  it('refuses a file with more rows than any operator publishes, before inserting any', () => {
    // Minimal rows are cheap to produce; without the cap they would all be inserted, each with
    // an event-log row, in one synchronous transaction — the core frozen for everyone.
    const rows = Array.from({ length: MAX_STOP_ROWS + 1 }, (_, i) => `${i};Durak;39;27`);
    const r = importStops(app, ['DURAK_ID;DURAK_ADI;ENLEM;BOYLAM', ...rows].join('\n'));
    expect(isErr(r)).toBe(true);
    expect(stopCount(app)).toBe(0);
  });

  it('finds the nearest stops in order, and none from the other end of the province', () => {
    importStops(app, CSV);
    const near = nearestStops(app, HOME);

    expect(near.length).toBeGreaterThan(0);
    expect(near[0]!.name).toBe('Karanfil');
    expect(near.every((s) => s.name !== 'Lavanta')).toBe(true);
    expect(near[0]!.km).toBeLessThan(near[near.length - 1]!.km + 0.001);
    expect(near[0]!.lines).toContain('404');
  });
});

describe('logging a trip', () => {
  it('computes the duration rather than trusting it', () => {
    expect(logTrip('2026-11-04', 38).durationMin).toBe(38);
  });

  it('reads a trip that crosses midnight as an ordinary evening', () => {
    // Home at 23:50, in at 00:20. Not a typo, and rejecting it would teach the student to
    // stop recording the late ones — which are the interesting ones.
    const r = recordObservation(app, {
      routeId: null,
      direction: 'to_home',
      travelledOn: '2026-11-04',
      leftAtMinute: 23 * 60 + 50,
      arrivedAtMinute: 20,
      waitedMin: null,
      transfers: 0,
      lines: [],
      note: null,
    });
    if (isErr(r)) throw new Error(r.error.message);
    expect(r.value.durationMin).toBe(30);
  });

  it('refuses times that cannot describe a commute', () => {
    const same = recordObservation(app, {
      routeId: null,
      direction: 'to_campus',
      travelledOn: '2026-11-04',
      leftAtMinute: 480,
      arrivedAtMinute: 480,
      waitedMin: null,
      transfers: 0,
      lines: [],
      note: null,
    });
    expect(isErr(same)).toBe(true);

    const impossibleWait = recordObservation(app, {
      routeId: null,
      direction: 'to_campus',
      travelledOn: '2026-11-04',
      leftAtMinute: 480,
      arrivedAtMinute: 500,
      waitedMin: 90,
      transfers: 0,
      lines: [],
      note: null,
    });
    expect(isErr(impossibleWait)).toBe(true);
  });

  it('stores the weekday so a Thursday can be told from a Friday', () => {
    logTrip('2026-11-05', 38);
    expect(loadObservations(app)[0]!.weekday).toBe(4);
  });
});

describe('what the commute is predicted from', () => {
  it('falls back to the straight line while the log is thin, and says so', () => {
    const report = commuteFor(app);

    expect(report.prediction.basis).toBe('fallback');
    expect(report.prediction.freshness).toBe('estimated');
    expect(report.note).toMatch(/Log the trips you make/);
  });

  it('switches to the student’s own times once there are enough', () => {
    for (const day of THURSDAYS) logTrip(day, 38);
    const report = commuteFor(app);

    expect(report.prediction.basis).toBe('this_weekday');
    expect(report.prediction.freshness).toBe('observed');
    expect(report.prediction.minutes).toBe(38);
    expect(report.note).toMatch(/most specific evidence/);
  });

  it('answers whether this weekday is really different', () => {
    for (const day of THURSDAYS) logTrip(day, 52);
    for (const day of ['2026-10-09', '2026-10-16', '2026-10-23']) logTrip(day, 36);

    const week = commuteFor(app).week;
    expect(week[4]!.typicalMinutes).toBe(52);
    expect(week[5]!.typicalMinutes).toBe(36);
  });

  it('keeps the morning and the evening apart', () => {
    for (const day of THURSDAYS) logTrip(day, 38, { direction: 'to_home' });
    expect(commuteFor(app, { direction: 'to_campus' }).prediction.basis).toBe('fallback');
    expect(commuteFor(app, { direction: 'to_home' }).prediction.basis).toBe('this_weekday');
  });
});

describe('the day it produces', () => {
  const lecture = () => {
    const r = addClassMeeting(app, courseId, {
      kind: 'lecture',
      weekday: 4,
      startMinute: 11 * 60,
      endMinute: 13 * 60,
      locationId: campusId,
      startsOn: null,
      endsOn: null,
    });
    if (isErr(r)) throw new Error(r.error.message);
  };

  it('derives the wake-up time from real mornings once it has them', () => {
    lecture();
    const guessed = dayView(app);
    expect(guessed.departure!.freshness).toBe('estimated');

    for (const day of THURSDAYS) logTrip(day, 47);
    const measured = dayView(app);

    expect(measured.departure!.freshness).toBe('observed');
    expect(measured.departure!.travel.minutes).toBe(47);
    expect(measured.departure!.rationale.summary).toMatch(/measured from your own trips/);
    // The day is only as good as its worst leg, and the way home has no history yet.
    expect(measured.shape.worstFreshness).toBe('estimated');
  });

  it('uses the evening history for the evening, not the morning history', () => {
    lecture();
    for (const day of THURSDAYS) logTrip(day, 47);
    for (const day of THURSDAYS) logTrip(day, 71, { direction: 'to_home' });

    const trips = dayView(app).shape.trips;
    const home = trips.find((t) => t.toCommitmentId === null)!;

    expect(home.travel.freshness).toBe('observed');
    expect(home.travel.minutes).toBe(71);
    expect(dayView(app).shape.worstFreshness).toBe('observed');
  });

  it('carries the measured spread into the slack instead of a table figure', () => {
    // A reliable commute earns a smaller allowance than an erratic one with the same typical
    // time. Pricing both by a freshness table would throw that away.
    lecture();
    for (const day of THURSDAYS) logTrip(day, 40);
    const steady = dayView(app).departure!.travel.marginMinutes;

    for (const o of app.store.repo('journey_observation').findAll()) {
      app.store.db.run('DELETE FROM journey_observation WHERE id = ?', [String(o.id)]);
    }
    const spread = [34, 38, 40, 58, 62];
    THURSDAYS.forEach((day, i) => logTrip(day, spread[i]!));
    const erratic = dayView(app).departure!.travel.marginMinutes;

    expect(erratic).toBeGreaterThan(steady);
  });

  it('leaves a journey with no history on the straight-line guess', () => {
    // Only the home leg has ever been recorded. A hop between two lecture theatres has not.
    lecture();
    for (const day of THURSDAYS) logTrip(day, 47);

    const annexe = addLocation(app, null, { name: 'Annexe', latitude: 41.05, longitude: 29.09 });
    if (isErr(annexe)) throw new Error(annexe.error.message);
    const second = addClassMeeting(app, courseId, {
      kind: 'lab',
      weekday: 4,
      startMinute: 15 * 60,
      endMinute: 17 * 60,
      locationId: annexe.value,
      startsOn: null,
      endsOn: null,
    });
    if (isErr(second)) throw new Error(second.error.message);

    const trips = dayView(app).shape.trips;
    expect(trips[0]!.travel.freshness).toBe('observed');
    expect(trips[1]!.travel.freshness).toBe('estimated');
  });
});

describe('routes', () => {
  it('stores the legs the student describes', () => {
    const created = createRoute(app, {
      label: 'Ev → Kampüs',
      direction: 'to_campus',
      destinationLocationId: campusId,
      legs: [
        { mode: 'walk', line: null, fromStopId: null, toStopId: null },
        { mode: 'bus', line: '101', fromStopId: null, toStopId: null },
      ],
      isDefault: true,
    });
    if (isErr(created)) throw new Error(created.error.message);

    const route = listRoutes(app)[0]!;
    expect(route.legs).toHaveLength(2);
    expect(route.legs[1]!.line).toBe('101');
    expect(route.isDefault).toBe(true);
  });
});
