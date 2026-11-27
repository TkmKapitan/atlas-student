/**
 * Setup tests: the courses a term is made of, and changes to them.
 *
 * One thing in particular is pinned here. A change to a course is a *subset* of its fields, and
 * a schema built with `.partial()` does not give you that — making a key optional leaves its
 * default in place, so a rename posted as `{ title }` also carries `priorityWeight: 1` and
 * quietly resets how much of the student's week the course is entitled to.
 *
 * The same mistake wiped a note's body on a running server before a drill caught it. Both are
 * fixed the same way, and both are held down by a test now.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import {
  ensureProfile,
  createInstitution,
  createTerm,
  createCourse,
  updateCourse,
  listCourses,
  coursePatchInput,
} from './setup.ts';

const START = instant('2026-11-11T09:00:00.000Z');

let app: AtlasApp;
let courseId: string;

beforeEach(() => {
  const clock: Clock = {
    now: () => START,
    timeZone: () => 'UTC',
    today: () => calendarDate('2026-11-11'),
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
    displayName: 'Student',
    timeZone: 'UTC',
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

  const course = createCourse(app, term.value, {
    title: 'İşletme Matematiği',
    priorityWeight: 3,
    ects: 6,
  });
  if (isErr(course)) throw new Error(course.error.message);
  courseId = course.value;
});

afterEach(() => app?.close());

const only = () => {
  const course = listCourses(app).find((c) => c.id === courseId);
  if (!course) throw new Error('the course went missing');
  return course;
};

describe('changing a course', () => {
  it('parses a change as only what was sent', () => {
    const parsed = coursePatchInput.safeParse({ title: 'Yeni ad' });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data).toEqual({ title: 'Yeni ad' });
  });

  it('renaming does not reset how much of the week the course is worth', () => {
    const patch = coursePatchInput.parse({ title: 'İşletme Matematiği I' });
    const saved = updateCourse(app, courseId, patch);
    if (isErr(saved)) throw new Error(saved.error.message);

    expect(only().title).toBe('İşletme Matematiği I');
    expect(only().priorityWeight).toBe(3);
    expect(only().ects).toBe(6);
  });

  it('still changes the weight when the change says to', () => {
    const saved = updateCourse(app, courseId, coursePatchInput.parse({ priorityWeight: 5 }));
    if (isErr(saved)) throw new Error(saved.error.message);
    expect(only().priorityWeight).toBe(5);
  });

  it('treats an empty change as an empty change', () => {
    // The default belongs on the way in, where a missing value really does mean "the usual".
    expect(coursePatchInput.parse({})).toEqual({});
  });
});
