import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { ensureProfile, createInstitution, createTerm, createCourse, addTopic } from './setup.ts';
import { paperTally, paperToday } from './paper-tally.ts';
import { courseWeeks } from './file-coverage.ts';
import { weekRace } from './week-race.ts';

let app: AtlasApp;
let courseId = '';

beforeEach(() => {
  const clock: Clock = { now: () => instant('2026-11-25T12:00:00.000Z'), timeZone: () => 'UTC', today: () => calendarDate('2026-11-25') };
  const opened = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock, registry: new ProviderRegistry(0) });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;
  ensureProfile(app, { displayName: 'Test Student', timeZone: 'UTC', dailyCapacityMin: 240, prepMinutes: 45, bufferMinutes: 10 });
  const inst = createInstitution(app, { name: 'Test University' });
  if (isErr(inst)) throw new Error(inst.error.message);
  const term = createTerm(app, inst.value, { name: 'Fall', kind: 'fall', startsOn: calendarDate('2026-09-21'), endsOn: calendarDate('2027-01-15'), week1StartsOn: calendarDate('2026-09-21') });
  if (isErr(term)) throw new Error(term.error.message);
  const course = createCourse(app, term.value, { title: 'Linear Algebra I', code: 'MAT 2061', priorityWeight: 1 });
  if (isErr(course)) throw new Error(course.error.message);
  courseId = String(course.value);
  for (const [i, title] of ['Systems', 'Matrices'].entries()) addTopic(app, course.value, { title, weekNo: i + 1, description: undefined });
});

afterEach(() => app?.close());

describe('problems tallied on paper', () => {
  it('keeps each tap once, counts the day, and feeds the week', () => {
    const ref = crypto.randomUUID();
    expect(isErr(paperTally(app, { verdict: 'right', clientRef: ref }))).toBe(false);
    paperTally(app, { verdict: 'right', clientRef: ref }); // the same tap again
    paperTally(app, { verdict: 'partly', clientRef: crypto.randomUUID(), nodeId: 'not-a-node' });
    const last = paperTally(app, { verdict: 'wrong', clientRef: crypto.randomUUID() });
    expect(isErr(last) ? null : last.value).toEqual({ right: 1, partly: 1, wrong: 1 });
    expect(paperToday(app)).toEqual({ right: 1, partly: 1, wrong: 1 });
    expect(weekRace(app).parts.answers).toBe(2); // 1 + a half, rounded
  });

  it('refuses anything but a verdict and a reference', () => {
    expect(isErr(paperTally(app, { verdict: 'maybe', clientRef: crypto.randomUUID() }))).toBe(true);
    expect(isErr(paperTally(app, { verdict: 'right' }))).toBe(true);
    expect(isErr(paperTally(app, { verdict: 'right', clientRef: crypto.randomUUID(), extra: 1 }))).toBe(true);
  });
});

describe('what each course has, week by week', () => {
  it('lists every syllabus week with its topics', () => {
    const c = courseWeeks(app).find((w) => w.courseId === courseId);
    expect(c?.weeks.slice(0, 2).map((w) => ({ week: w.weekNo, topics: w.topics, photos: w.photos, notes: w.notes }))).toEqual([
      { week: 1, topics: 1, photos: 0, notes: 0 },
      { week: 2, topics: 1, photos: 0, notes: 0 },
    ]);
  });
});
