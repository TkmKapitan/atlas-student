import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { ensureProfile, createInstitution, createTerm, createCourse, addTopic } from './setup.ts';
import { courage } from './courage.ts';

let app: AtlasApp;

const insert = (table: string, values: Record<string, unknown>): string => {
  const row = app.store.repo(table as never).insert({ actor: 'student', now: app.now } as never, values as never);
  if (isErr(row)) throw new Error(row.error.message);
  return String((row.value as { id: string }).id);
};
const check = (node: string, at: string, score: number) =>
  insert('study_session', { node_id: node, state: 'done', started_at: at, read_ended_at: at, ended_at: at, score, out_of: 10 });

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
  for (const [i, title] of ['Systems', 'Matrices', 'Determinants'].entries()) addTopic(app, course.value, { title, weekNo: i + 1, description: undefined });
});

afterEach(() => app?.close());

describe('the record against the fear of failing', () => {
  it('counts the topics failed first and passed later, and every pass', () => {
    const nodes = app.store.db.all<{ id: string; label: string }>(`SELECT id, label FROM kg_node WHERE deleted_at IS NULL ORDER BY label`);
    const by = (label: string) => nodes.find((n) => n.label === label)!.id;

    // Determinants: failed twice, then passed. Matrices: passed first time. Systems: failed, not yet passed.
    check(by('Determinants'), '2026-11-01T10:00:00.000Z', 4);
    check(by('Determinants'), '2026-11-03T10:00:00.000Z', 6);
    check(by('Determinants'), '2026-11-05T10:00:00.000Z', 8);
    check(by('Matrices'), '2026-11-02T10:00:00.000Z', 9);
    check(by('Systems'), '2026-11-04T10:00:00.000Z', 3);

    const c = courage(app);
    expect(c.comebacks).toBe(1);
    expect(c.recent).toEqual([{ topic: 'Determinants', course: 'MAT 2061', tries: 3, learnedAt: '2026-11-05T10:00:00.000Z' }]);
    expect(c.checksPassed).toBe(2);
    expect(c.rightAnswers).toBe(0);
  });
});
