/**
 * Phone bundle tests.
 *
 * The phone is offline at the moment it is needed — walking to the stop in the morning, on
 * mobile data, with the machine that holds everything asleep at home. So the properties worth
 * pinning are the ones that decide whether it is any use in that state:
 *
 *   - the bundle carries the whole morning, including the stop names the trip form needs, so
 *     nothing has to be fetched at the stop;
 *   - a day with nothing to attend says so rather than arriving empty, because an empty screen
 *     reads as a broken app and sends the student back to checking timetables by hand;
 *   - a report that arrives twice is stored once, which is not an edge case: it is what a queue
 *     does every time a signal drops mid-post;
 *   - one bad report in a batch does not cost the other seven.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { ensureProfile, createInstitution, createTerm, createCourse } from './setup.ts';
import { setHome } from './home.ts';
import { importStops } from './commute.ts';
import { watchStop } from './timetable.ts';
import { createNote } from './notes.ts';
import { phoneBundle, receiveReports, reportsFromPhone, phoneReports } from './mobile.ts';

const TUESDAY = calendarDate('2026-10-20');

const STOPS = [
  ['90012', 'Papatya Bahçe', 41.0018, 29.0018, 'board'],
  ['90040', 'Nergis', 40.9900, 28.9944, 'transfer'],
  ['90070', 'Kampus A', 40.9680, 29.046, 'alight'],
] as const;

let app: AtlasApp;

beforeEach(() => {
  const clock: Clock = {
    now: () => instant('2026-10-20T06:00:00.000Z'),
    timeZone: () => 'Europe/Istanbul',
    today: () => TUESDAY,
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
    timeZone: 'Europe/Istanbul',
    dailyCapacityMin: 240,
    prepMinutes: 45,
    bufferMinutes: 10,
  });

  const inst = createInstitution(app, { name: 'Dokuz Eylül' });
  if (isErr(inst)) throw new Error(inst.error.message);
  const term = createTerm(app, inst.value, {
    name: 'Fall',
    kind: 'fall',
    startsOn: calendarDate('2026-09-21'),
    endsOn: calendarDate('2027-01-15'),
    week1StartsOn: calendarDate('2026-09-21'),
  });
  if (isErr(term)) throw new Error(term.error.message);
  const course = createCourse(app, term.value, { title: 'Analiz I', priorityWeight: 2 });
  if (isErr(course)) throw new Error(course.error.message);

  setHome(app, {
    label: 'Ev',
    address: null,
    latitude: 41.0022,
    longitude: 29.002,
    mode: 'transit',
  });

  const csv = [
    'DURAK_ID;DURAK_ADI;ENLEM;BOYLAM;DURAKTAN_GECEN_HATLAR',
    ...STOPS.map(([id, name, lat, lon]) => `${id};${name};${lat};${lon};101`),
  ].join('\n');
  const imported = importStops(app, csv);
  if (isErr(imported)) throw new Error(imported.error.message);

  for (const [id, label, , , role] of STOPS) {
    const watched = watchStop(app, { externalId: id, label, role, operator: 'eshot' });
    if (isErr(watched)) throw new Error(watched.error.message);
  }
});

afterEach(() => app?.close());

const trip = (clientRef: string, over: Record<string, unknown> = {}) => ({
  clientRef,
  travelledOn: '2026-10-20',
  direction: 'to_campus' as const,
  leftAtMinute: 7 * 60 + 10,
  arrivedAtMinute: 8 * 60 + 5,
  ...over,
});

const send = (reports: Record<string, unknown>[]) => {
  const parsed = phoneReports.safeParse({ reports });
  if (!parsed.success) throw new Error(parsed.error.message);
  const result = receiveReports(app, parsed.data);
  if (isErr(result)) throw new Error(result.error.message);
  return result.value;
};

describe('what the phone carries', () => {
  it('names the stops so the trip form works with no network', () => {
    const bundle = phoneBundle(app);

    expect(bundle.stops.map((s) => s.name)).toEqual([
      'Kampus A',
      'Papatya Bahçe',
      'Nergis',
    ]);
    expect(bundle.stops.find((s) => s.externalId === '90040')?.role).toBe('transfer');
  });

  it('carries the day, the time zone and the notes to read on the bus', () => {
    const note = createNote(app, { title: 'Limitler', body: 'süreklilik #analiz' });
    if (isErr(note)) throw new Error(note.error.message);

    const bundle = phoneBundle(app);
    expect(bundle.date).toBe(TUESDAY);
    expect(bundle.timeZone).toBe('Europe/Istanbul');
    expect(bundle.notes.map((n) => n.title)).toEqual(['Limitler']);
    expect(bundle.notes[0]?.tags).toEqual(['analiz']);
  });

  it('says why there is nothing to catch rather than arriving empty', () => {
    // An empty screen reads as a broken app, and a student who thinks it is broken goes back to
    // checking the timetable themselves — the habit this exists to replace.
    const bundle = phoneBundle(app);
    expect(bundle.alarms).toEqual([]);
    expect(bundle.journey).toBeNull();
    expect(bundle.journeyNote).toBe('Nothing to be anywhere for today.');
  });
});

describe('what the phone brings back', () => {
  it('records a trip and says what it made of it', () => {
    const [outcome] = send([trip('phone-0001-aaaa')]);

    expect(outcome?.state).toBe('recorded');
    expect(outcome?.id).toBeTruthy();
    expect(reportsFromPhone(app)).toBe(1);
  });

  it('stores a repeat once', () => {
    // Not an edge case: it is what a queue does when a signal drops mid-post.
    const first = send([trip('phone-0001-aaaa')]);
    const again = send([trip('phone-0001-aaaa')]);

    expect(again[0]?.state).toBe('duplicate');
    expect(again[0]?.id).toBe(first[0]?.id);
    expect(reportsFromPhone(app)).toBe(1);
  });

  it('lets seven good trips through when the eighth is nonsense', () => {
    const outcomes = send([
      trip('phone-0001-aaaa'),
      trip('phone-0002-bbbb', { arrivedAtMinute: 7 * 60 + 10 }), // arrives the minute it left
      trip('phone-0003-cccc'),
    ]);

    expect(outcomes.map((o) => o.state)).toEqual(['recorded', 'refused', 'recorded']);
    expect(outcomes[1]?.message).toBeTruthy();
    expect(reportsFromPhone(app)).toBe(2);
  });

  it('keeps which transfer stop was actually used', () => {
    // The answer to the advice, which is the whole point of asking.
    send([trip('phone-0004-dddd', { transferStopId: '90040', boardedStopId: '90012' })]);

    const row = app.store.db.get<{ transfer_stop_id: string }>(
      'SELECT transfer_stop_id FROM journey_observation WHERE client_ref = ?',
      ['phone-0004-dddd'],
    );
    expect(row?.transfer_stop_id).toBe('90040');
  });

  it('refuses a batch with no reference on a report', () => {
    expect(phoneReports.safeParse({ reports: [{ ...trip('x'), clientRef: undefined }] }).success).toBe(
      false,
    );
  });
});

describe('what the phone is told about the commute', () => {
  it('counts the trips it has rather than claiming there are none', () => {
    // The first trip is exactly when a student looks to see whether logging it did anything, and
    // being told "no trips recorded" at that moment is how a habit dies.
    send([trip('phone-0005-eeee')]);

    const bundle = phoneBundle(app);
    expect(bundle.commute?.summary).toContain('1 trip');
    expect(bundle.commute?.summary).not.toContain('no trips recorded');
  });
});
