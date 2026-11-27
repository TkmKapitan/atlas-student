import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { adoptNotesTopics, headingOf, proposeTopicsFromNotes } from './notes-topics.ts';
import { listTopics } from './setup.ts';

let app: AtlasApp;
let courseId: string;

beforeEach(() => {
  const clock: Clock = { now: () => instant('2026-10-04T10:00:00.000Z'), timeZone: () => 'Europe/Istanbul', today: () => calendarDate('2026-10-04') };
  const opened = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock, registry: new ProviderRegistry(0) });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;
  courseId = crypto.randomUUID();
  app.store.db.run(
    `INSERT INTO course (id, code, title, ects, archived, priority_weight, grading_json, created_at, updated_at, version)
     VALUES (?, 'SEC 3105', 'An Elective', 5, 0, 1, '{}', ?, ?, 1)`,
    [courseId, '2026-10-04T10:00:00.000Z', '2026-10-04T10:00:00.000Z'],
  );
});

afterEach(() => app?.close());

describe('a heading from the notes', () => {
  it('takes the first short title-like line, not a date or a sentence', () => {
    expect(headingOf('15.10.2030\n2. Network Flows\nA flow moves a quantity from a source to a sink.')).toBe('Network Flows');
    expect(headingOf('The lecturer said that we will see many examples of this today.\nMatchings:')).toBe('Matchings');
    expect(headingOf('∑∑ = ++ ...')).toBeNull();
  });
});

describe('weekly topics from notes', () => {
  it('says plainly when there are no notes yet', async () => {
    const result = await proposeTopicsFromNotes(app, courseId);
    expect(result.ok && result.value.proposals).toEqual([]);
    expect(result.ok && result.value.line).toContain('No notes');
  });

  it('adds the chosen topics once, with their weeks', () => {
    const first = adoptNotesTopics(app, { courseId, topics: [{ weekNo: 1, title: 'Graphs and networks' }, { weekNo: 2, title: 'Network flows' }] });
    expect(first.ok && first.value.added).toBe(2);
    const again = adoptNotesTopics(app, { courseId, topics: [{ weekNo: 2, title: 'Network flows' }] });
    expect(again.ok && again.value.added).toBe(0);
    expect(listTopics(app, courseId).map((t) => [t.weekNo, t.title])).toEqual([[1, 'Graphs and networks'], [2, 'Network flows']]);
    // Each is a real topic, with a node that can carry mastery.
    expect(listTopics(app, courseId).every((t) => t.nodeId !== null)).toBe(true);
  });

  it('refuses a course that does not exist', () => {
    expect(adoptNotesTopics(app, { courseId: crypto.randomUUID(), topics: [{ weekNo: 1, title: 'x y z' }] }).ok).toBe(false);
  });
});
