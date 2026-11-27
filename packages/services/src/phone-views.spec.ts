/**
 * The calendar and the courses, as the phone sees them.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { createInstitution, createTerm, createCourse, addTopic, addAssessment, addClassMeeting } from './setup.ts';
import { createEvent, deleteEvent } from './calendar.ts';
import { phoneCalendar, phoneCourses } from './phone-views.ts';

// Thursday 3 October 2030, week 3 of a term that began on Monday 16 September.
const NOW = instant('2030-10-03T08:00:00.000Z');
const clock: Clock = { now: () => NOW, timeZone: () => 'UTC', today: () => calendarDate('2030-10-03') };

let app: AtlasApp;
let course: string;

beforeEach(() => {
  const opened = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock, registry: new ProviderRegistry(0) });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;
  const inst = createInstitution(app, { name: 'DEU' });
  if (isErr(inst)) throw new Error(inst.error.message);
  const term = createTerm(app, inst.value, {
    name: 'Fall 2030', kind: 'fall',
    startsOn: calendarDate('2030-09-16'), endsOn: calendarDate('2031-01-24'), week1StartsOn: calendarDate('2030-09-16'),
  });
  if (isErr(term)) throw new Error(term.error.message);
  const c = createCourse(app, term.value, { title: 'Analysis I', code: 'MAT 2051', priorityWeight: 1 });
  if (isErr(c)) throw new Error(c.error.message);
  course = c.value;
  for (let w = 1; w <= 5; w++) addTopic(app, course, { title: `Topic of week ${w}`, weekNo: w });
  // Tuesdays 10:00–11:40.
  addClassMeeting(app, course, { kind: 'lecture', weekday: 2, startMinute: 10 * 60, endMinute: 11 * 60 + 40, locationId: null, startsOn: null, endsOn: null });
  addAssessment(app, course, { title: 'Quiz 2', kind: 'quiz', weightPct: 10, scheduledAt: instant('2030-10-24T06:40:00.000Z'), durationMin: 30, dateConfirmed: true });
});

afterEach(() => app?.close());

describe('the phone calendar', () => {
  it('lists the week day by day; only the student’s own event can be removed', () => {
    const made = createEvent(app, { title: 'Dentist', kind: 'personal', startsAt: '2030-10-04T09:00:00.000Z', endsAt: '2030-10-04T10:00:00.000Z', allDay: false });
    if (isErr(made)) throw new Error(made.error.message);
    const week = phoneCalendar(app, {});
    if (isErr(week)) throw new Error(week.error.message);
    expect(week.value.from).toBe('2030-09-30');
    const tuesday = week.value.days.find((d) => d.date === '2030-10-01')!;
    expect(tuesday.items[0]).toMatchObject({ kind: 'class', title: expect.stringContaining('Analysis'), eventId: null });
    expect(tuesday.items[0]!.startsAt).toBe('2030-10-01T10:00:00.000Z');
    const friday = week.value.days.find((d) => d.date === '2030-10-04')!;
    expect(friday.items.find((i) => i.title === 'Dentist')?.eventId).toBe(made.value.id);
    expect(isErr(deleteEvent(app, tuesday.items[0]!.key))).toBe(true);
  });
});

describe('the phone courses', () => {
  it('says where the class is, what is next, and how the student stands', () => {
    const [c] = phoneCourses(app);
    expect(c).toMatchObject({ code: 'MAT 2051', classWeek: 3, topicsSoFar: 3, status: 'not_started', followsCatalogue: true });
    expect(c!.nextExam).toMatchObject({ title: 'Quiz 2', weightPct: 10, confirmed: true });
  });
});
