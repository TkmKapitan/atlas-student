/**
 * Tests for the calendar.
 *
 * The property that matters is not that events can be stored — any table can store a row — but
 * that an event the student writes down *changes the plan*: a dentist at two becomes a commitment
 * the day is shaped around, and a day marked off cancels that day's lectures exactly as a
 * university holiday does. Those are asserted through the day view, which is what every other
 * screen reads, rather than through the calendar's own output.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { ensureProfile, createInstitution, createTerm, createCourse, addClassMeeting } from './setup.ts';
import { dayView } from './travel.ts';
import { createEvent, updateEvent, deleteEvent, calendarRange } from './calendar.ts';

// A Wednesday.
const START = instant('2026-09-30T07:00:00.000Z');

function fixedClock(): Clock {
  return { now: () => START, timeZone: () => 'UTC', today: () => calendarDate('2026-09-30') };
}

let app: AtlasApp;
let courseId: string;

beforeEach(() => {
  const opened = AtlasApp.open({
    dbPath: ':memory:',
    skipGuard: true,
    autoBackup: false,
    clock: fixedClock(),
    registry: new ProviderRegistry(0),
  });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;

  ensureProfile(app, { displayName: 'Test', timeZone: 'UTC', dailyCapacityMin: 240, prepMinutes: 30, bufferMinutes: 10 });
  const inst = createInstitution(app, { name: 'DEÜ' });
  if (isErr(inst)) throw new Error(inst.error.message);
  const term = createTerm(app, inst.value, {
    name: 'Fall 2026',
    kind: 'fall',
    startsOn: calendarDate('2026-09-21'),
    endsOn: calendarDate('2027-01-15'),
    week1StartsOn: calendarDate('2026-09-21'),
  });
  if (isErr(term)) throw new Error(term.error.message);
  const course = createCourse(app, term.value, { title: 'ANALİZ I', code: 'MAT 2051', priorityWeight: 1 });
  if (isErr(course)) throw new Error(course.error.message);
  courseId = course.value;

  // A Wednesday lecture, 10:00–12:00.
  const meeting = addClassMeeting(app, courseId, {
    kind: 'lecture',
    weekday: 3,
    startMinute: 600,
    endMinute: 720,
    locationId: null,
    startsOn: null,
    endsOn: null,
  });
  if (isErr(meeting)) throw new Error(meeting.error.message);
});

afterEach(() => {
  app?.close();
});

describe('an event the student puts in', () => {
  it('becomes a commitment the day is planned around', () => {
    const made = createEvent(app, {
      title: 'Dentist',
      startsAt: '2026-09-30T14:00:00.000Z',
      endsAt: '2026-09-30T15:00:00.000Z',
    });
    if (isErr(made)) throw new Error(made.error.message);

    const day = dayView(app, calendarDate('2026-09-30'));
    const dentist = day.commitments.find((c) => c.title === 'Dentist');
    expect(dentist).toBeDefined();
    expect(dentist?.kind).toBe('other');
    expect(dentist?.origin).toBe('event');
    // The lecture is still there, and says where it is defined.
    expect(day.commitments.find((c) => c.kind === 'class')?.origin).toBe('meeting');
  });

  it('shows up in the week, on its own day and no other', () => {
    createEvent(app, { title: 'Study group', startsAt: '2026-10-02T16:00:00.000Z', endsAt: '2026-10-02T18:00:00.000Z' });

    const week = calendarRange(app, { from: '2026-09-28', days: 7 });
    if (isErr(week)) throw new Error(week.error.message);

    expect(week.value.days).toHaveLength(7);
    const withIt = week.value.days.filter((d) => d.commitments.some((c) => c.title === 'Study group'));
    expect(withIt.map((d) => d.date)).toEqual(['2026-10-02']);
    expect(week.value.events.map((e) => e.title)).toEqual(['Study group']);
  });

  it('can be moved and then removed', () => {
    const made = createEvent(app, { title: 'Dentist', startsAt: '2026-09-30T14:00:00.000Z', endsAt: '2026-09-30T15:00:00.000Z' });
    if (isErr(made)) throw new Error(made.error.message);

    const moved = updateEvent(app, made.value.id, {
      startsAt: '2026-10-01T09:00:00.000Z',
      endsAt: '2026-10-01T09:30:00.000Z',
    });
    if (isErr(moved)) throw new Error(moved.error.message);
    expect(moved.value.title).toBe('Dentist');
    expect(dayView(app, calendarDate('2026-09-30')).commitments.some((c) => c.title === 'Dentist')).toBe(false);
    expect(dayView(app, calendarDate('2026-10-01')).commitments.some((c) => c.title === 'Dentist')).toBe(true);

    expect(deleteEvent(app, made.value.id).ok).toBe(true);
    expect(dayView(app, calendarDate('2026-10-01')).commitments.some((c) => c.title === 'Dentist')).toBe(false);
  });

  it('keeps the colour it was painted, through a move, and only a colour the calendar knows', () => {
    const made = createEvent(app, { title: 'Gym', startsAt: '2026-09-30T17:00:00.000Z', endsAt: '2026-09-30T18:00:00.000Z', colour: 'green' });
    if (isErr(made)) throw new Error(made.error.message);
    expect(made.value.colour).toBe('green');
    expect(dayView(app, calendarDate('2026-09-30')).commitments.find((c) => c.title === 'Gym')?.colour).toBe('green');

    // A move that says nothing about the colour keeps it; null takes it back to the default look.
    const moved = updateEvent(app, made.value.id, { startsAt: '2026-09-30T19:00:00.000Z', endsAt: '2026-09-30T20:00:00.000Z' });
    if (isErr(moved)) throw new Error(moved.error.message);
    expect(moved.value.colour).toBe('green');
    const plain = updateEvent(app, made.value.id, { colour: null });
    if (isErr(plain)) throw new Error(plain.error.message);
    expect(plain.value.colour).toBeNull();

    // Not a stylesheet, not a hex code: a name from the list or nothing.
    expect(createEvent(app, { title: 'X', startsAt: '2026-09-30T09:00:00.000Z', colour: 'red; background:url(x)' }).ok).toBe(false);
    expect(createEvent(app, { title: 'X', startsAt: '2026-09-30T09:00:00.000Z', colour: '#ff0000' }).ok).toBe(false);
  });
});

describe('a day off', () => {
  it('cancels that day’s lectures, the way a university holiday does', () => {
    expect(dayView(app, calendarDate('2026-09-30')).commitments.some((c) => c.kind === 'class')).toBe(true);

    const off = createEvent(app, { title: 'Ill', kind: 'holiday', startsAt: '2026-09-30T00:00:00.000Z' });
    if (isErr(off)) throw new Error(off.error.message);
    expect(off.value.allDay).toBe(true);

    expect(dayView(app, calendarDate('2026-09-30')).commitments.some((c) => c.kind === 'class')).toBe(false);
  });
});

describe('what it refuses', () => {
  it('an event that ends before it starts', () => {
    const bad = createEvent(app, { title: 'Backwards', startsAt: '2026-09-30T15:00:00.000Z', endsAt: '2026-09-30T14:00:00.000Z' });
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.error.message).toContain('end after it starts');
  });

  it('an event with no title, or one that is not a date', () => {
    expect(createEvent(app, { title: '   ', startsAt: '2026-09-30T15:00:00.000Z' }).ok).toBe(false);
    expect(createEvent(app, { title: 'x', startsAt: 'tomorrow-ish' }).ok).toBe(false);
  });

  it('a place or a course that does not exist', () => {
    const bad = createEvent(app, {
      title: 'Somewhere',
      startsAt: '2026-09-30T15:00:00.000Z',
      locationId: '00000000-0000-0000-0000-000000000000',
    });
    expect(bad.ok).toBe(false);
  });

  it('editing an event that came from somewhere else', () => {
    // A holiday the university published, recorded with the source it came from.
    app.store.db.run(
      `INSERT INTO source (id, kind, uri, title, created_at, updated_at, version)
       VALUES ('src', 'discovery', 'https://example.test/calendar', 'Academic calendar', ?, ?, 1)`,
      [START, START],
    );
    app.store.db.run(
      `INSERT INTO academic_calendar_event (id, kind, title, starts_at, all_day, source_id, approved, created_at, updated_at, version)
       VALUES ('ev', 'holiday', 'Cumhuriyet Bayramı', '2026-10-29T00:00:00.000Z', 1, 'src', 1, ?, ?, 1)`,
      [START, START],
    );
    expect(updateEvent(app, 'ev', { title: 'Mine now' }).ok).toBe(false);
    expect(deleteEvent(app, 'ev').ok).toBe(false);
  });

  it('a range longer than six weeks', () => {
    expect(calendarRange(app, { from: '2026-09-28', days: 400 }).ok).toBe(false);
    expect(calendarRange(app, { from: 'last week', days: 7 }).ok).toBe(false);
  });
});
