import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { ensureProfile, createInstitution, createTerm, createCourse, addTopic } from './setup.ts';
import { weekRace } from './week-race.ts';

// Wednesday noon; the week began on Monday 23 November.
const NOW = '2026-11-25T12:00:00.000Z';
let app: AtlasApp;

const insert = (table: string, values: Record<string, unknown>): string => {
  const row = app.store.repo(table as never).insert({ actor: 'student', now: app.now } as never, values as never);
  if (isErr(row)) throw new Error(row.error.message);
  return String((row.value as { id: string }).id);
};
const answer = (at: string, correctness: 'correct' | 'partial' | 'incorrect', durationMs: number | null = null) =>
  insert('attempt', { mode: 'practice', started_at: at, submitted_at: at, correctness, graded_by: 'auto', duration_ms: durationMs });
const bite = (at: string, correct: boolean) =>
  insert('bite_log', { kind: 'card', label: 'x', correct: correct ? 1 : 0, ms: 30_000, answered_at: at });

beforeEach(() => {
  const clock: Clock = { now: () => instant(NOW), timeZone: () => 'UTC', today: () => calendarDate('2026-11-25') };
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
  addTopic(app, course.value, { title: 'Systems', weekNo: 1, description: undefined });
});

afterEach(() => app?.close());

describe('the week against yourself', () => {
  it('scores only right answers, races last week at the same moment, and keeps the record', () => {
    // This week: three right, one half right, one wrong; two bites right, one wrong.
    for (const at of ['2026-11-23T09:00:00.000Z', '2026-11-24T09:00:00.000Z', '2026-11-25T08:00:00.000Z']) answer(at, 'correct', 5 * 60_000);
    answer('2026-11-24T10:00:00.000Z', 'partial');
    answer('2026-11-24T11:00:00.000Z', 'incorrect');
    bite('2026-11-25T09:00:00.000Z', true);
    bite('2026-11-25T09:01:00.000Z', true);
    bite('2026-11-25T09:02:00.000Z', false);
    // Not yet happened: never counted.
    answer('2026-11-26T09:00:00.000Z', 'correct');

    // Last week: two by Wednesday noon (the ghost), three more on Friday.
    answer('2026-11-17T09:00:00.000Z', 'correct');
    answer('2026-11-18T11:59:00.000Z', 'correct');
    for (let i = 0; i < 3; i++) answer(`2026-11-20T0${i}:00:00.000Z`, 'correct');
    // The week before: the record.
    for (let i = 0; i < 7; i++) answer(`2026-11-10T0${i}:00:00.000Z`, 'correct');

    const race = weekRace(app);
    expect(race.weekStart).toBe('2026-11-23');
    expect(race.parts).toEqual({ answers: 4, cards: 0, bites: 2, lessons: 0, pages: 0 });
    expect(race.score).toBe(6);
    expect(race.ghost).toBe(2);
    expect(race.lastWeek).toBe(5);
    expect(race.best).toBe(7);
    expect(race.usual).toBe(6);
    expect(race.weeks).toEqual([0, 0, 0, 0, 0, 0, 7, 5]);
  });

  it('mirrors reading against recall from what the record can time', () => {
    expect(weekRace(app).method.verdict).toBe('early');

    const node = app.store.db.get<{ id: string }>(`SELECT id FROM kg_node WHERE deleted_at IS NULL LIMIT 1`)!.id;
    // Fifty minutes looked at, ten minutes of check after it.
    insert('study_session', {
      node_id: node, state: 'done', started_at: '2026-11-24T08:00:00.000Z', read_ended_at: '2026-11-24T09:30:00.000Z',
      ended_at: '2026-11-24T09:40:00.000Z', pages_seen_json: JSON.stringify({ 12: 30 * 60_000, 13: 20 * 60_000 }),
    });
    let m = weekRace(app).method;
    expect(m.readMinutes).toBe(50);
    expect(m.recallMinutes).toBe(10);
    expect(m.verdict).toBe('reading');

    // A page from memory lifts it a step; questions answered bring it to more than half.
    insert('recall', { node_id: node, written: 'what I remember', written_at: '2026-11-24T10:00:00.000Z', covered_pct: 60 });
    expect(weekRace(app).method.verdict).toBe('close');
    for (let i = 0; i < 3; i++) answer(`2026-11-24T1${i}:00:00.000Z`, 'correct', 15 * 60_000);
    m = weekRace(app).method;
    expect(m.recallMinutes).toBe(55);
    expect(m.pages).toBe(1);
    expect(m.verdict).toBe('good');
    // And the page scored: six tenths of the topic back.
    expect(weekRace(app).parts.pages).toBe(6);
  });
});
