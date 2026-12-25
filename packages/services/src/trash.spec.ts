/**
 * Whatever the student removes can be brought back: listed newest first, one removal (with what it
 * took along) at a time; never a revoked phone.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type Clock, type IsoInstant } from '@atlas/contracts';
import { studentContext } from '@atlas/store';
import { AtlasApp } from './app.ts';
import { ensureProfile, createInstitution, createTerm, createCourse, deleteCourse, listCourses } from './setup.ts';
import { createNote, deleteNote } from './notes.ts';
import { listDeleted, restoreDeleted } from './trash.ts';

let at = Date.parse('2030-10-03T15:00:00.000Z');
const clock: Clock = { now: () => instant(at) as IsoInstant, timeZone: () => 'UTC', today: () => calendarDate('2030-10-03') };
const tick = () => {
  at += 1000;
};

let app: AtlasApp;
afterEach(() => app?.close());

function open() {
  const opened = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;
  ensureProfile(app, { displayName: 'Test Student', timeZone: 'UTC', dailyCapacityMin: 240, prepMinutes: 45, bufferMinutes: 10 });
  const inst = createInstitution(app, { name: 'Test University' });
  if (isErr(inst)) throw new Error(inst.error.message);
  const term = createTerm(app, inst.value, {
    name: 'Fall 2030', kind: 'fall',
    startsOn: calendarDate('2030-09-16'), endsOn: calendarDate('2031-01-24'), week1StartsOn: calendarDate('2030-09-16'),
  });
  if (isErr(term)) throw new Error(term.error.message);
  const course = createCourse(app, term.value, { title: 'Calculus I', code: 'MAT 1001', priorityWeight: 1 });
  if (isErr(course)) throw new Error(course.error.message);
  return course.value;
}

describe('recently deleted', () => {
  it('lists a removed course and brings it back', () => {
    const courseId = open();
    tick();
    expect(deleteCourse(app, courseId).ok).toBe(true);
    expect(listCourses(app).map((c) => String(c.id))).not.toContain(courseId);

    const listed = listDeleted(app);
    expect(listed).toHaveLength(1);
    expect(listed[0]!.head).toMatchObject({ kind: 'course', id: courseId, label: 'Calculus I' });

    tick();
    const back = restoreDeleted(app, listed[0]!.key);
    if (isErr(back)) throw new Error(back.error.message);
    expect(back.value.restored).toBe(1);
    expect(listCourses(app).map((c) => String(c.id))).toContain(courseId);
    // Brought back: no longer offered.
    expect(listDeleted(app)).toHaveLength(0);
    expect(restoreDeleted(app, listed[0]!.key).ok).toBe(false);
  });

  it('lists a course removed, brought back and removed again once, under its latest removal', () => {
    const courseId = open();
    tick();
    expect(deleteCourse(app, courseId).ok).toBe(true);
    const first = listDeleted(app)[0]!.key;
    tick();
    expect(restoreDeleted(app, first).ok).toBe(true);
    tick();
    expect(deleteCourse(app, courseId).ok).toBe(true);
    const listed = listDeleted(app);
    expect(listed).toHaveLength(1);
    expect(listed[0]!.key).not.toBe(first);
    // The old removal no longer holds it: only the latest brings it back.
    expect(restoreDeleted(app, first).ok).toBe(false);
    expect(restoreDeleted(app, listed[0]!.key).ok).toBe(true);
    expect(listCourses(app).map((c) => String(c.id))).toContain(courseId);
  });

  it('keeps removals apart, newest first, and narrows to the ones since a moment', () => {
    const courseId = open();
    const note = createNote(app, { title: 'Limits', body: 'epsilon and delta', courseId } as never);
    if (isErr(note)) throw new Error(note.error.message);
    tick();
    expect(deleteNote(app, String(note.value.id)).ok).toBe(true);
    tick();
    const moment = new Date(at).toISOString();
    expect(deleteCourse(app, courseId).ok).toBe(true);

    expect(listDeleted(app).map((e) => e.head.kind)).toEqual(['course', 'note']);
    expect(listDeleted(app, { since: moment }).map((e) => e.head.kind)).toEqual(['course']);
  });

  it('never offers a revoked phone back', () => {
    open();
    const ctx = studentContext(app.now);
    const device = app.store.repo('paired_device').insert(ctx, { name: 'Phone', key_hash: 'x'.repeat(64) } as never);
    if (device.ok) {
      tick();
      app.store.repo('paired_device').softDelete(studentContext(app.now), String(device.value.id));
    }
    expect(listDeleted(app).some((e) => e.head.kind === 'paired_device')).toBe(false);
    expect(restoreDeleted(app, 'not a time').ok).toBe(false);
  });
});
