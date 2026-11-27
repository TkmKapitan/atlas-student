import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { ensureProfile, createInstitution, createTerm, createCourse, addTopic } from './setup.ts';
import { questBoard } from './quests.ts';
import { createCard, reviewCard } from './cards.ts';

let app: AtlasApp;
let now = '2026-11-23T07:00:00.000Z';
let today = '2026-11-23';

const insert = (table: string, values: Record<string, unknown>): string => {
  const row = app.store.repo(table as never).insert({ actor: 'student', now: app.now } as never, values as never);
  if (isErr(row)) throw new Error(row.error.message);
  return String((row.value as { id: string }).id);
};
const xp = (): number => Number(app.store.db.get<{ t: number }>('SELECT COALESCE(SUM(amount), 0) AS t FROM xp_ledger')?.t ?? 0);

beforeEach(() => {
  now = '2026-11-23T07:00:00.000Z';
  today = '2026-11-23';
  const clock: Clock = { now: () => instant(now), timeZone: () => 'UTC', today: () => calendarDate(today) };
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
  for (const [i, title] of ['Systems', 'Matrices'].entries()) addTopic(app, course.value, { title, weekNo: i + 1, description: undefined });
});

afterEach(() => app?.close());

describe('daily quests', () => {
  it('issues the day once, finishes a quest only when the record shows the work, and pays once', () => {
    const card = createCard(app, { front: 'Define a pivot.', back: 'The first nonzero entry of a row in echelon form.' });
    if (!card.ok) throw new Error('no card');

    const first = questBoard(app);
    expect(first.quests.map((q) => q.kind)).toContain('cards');
    const ids = first.quests.map((q) => q.id);
    // Read again the same day: the same quests, nothing paid.
    expect(questBoard(app).quests.map((q) => q.id)).toEqual(ids);
    expect(xp()).toBe(0);

    expect(reviewCard(app, { cardId: card.value.id, rating: 'good' }).ok).toBe(true);
    const after = questBoard(app);
    const cards = after.quests.find((q) => q.kind === 'cards')!;
    expect(cards).toMatchObject({ done: true, progress: cards.target });
    expect(after.justDone).toContain(cards.title);
    const paid = xp();
    expect(paid).toBeGreaterThanOrEqual(cards.xp);
    // Reading the board again does not pay again.
    questBoard(app);
    expect(xp()).toBe(paid);
  });

  it('opens the chest when every quest is done, and starts a new board the next day', () => {
    const board = questBoard(app);
    for (const q of board.quests) app.store.db.run('UPDATE daily_quest SET done_at = ? WHERE id = ?', [now, q.id]);
    const done = questBoard(app);
    expect(done.chest.opened).toBe(true);
    expect(done.justDone).toContain('The day’s chest');

    now = '2026-11-24T07:00:00.000Z';
    today = '2026-11-24';
    const next = questBoard(app);
    expect(next.date).toBe('2026-11-24');
    expect(next.chest.opened).toBe(false);
    expect(next.quests.every((q) => !q.done)).toBe(true);
  });

  it('counts a page from memory and practice answers marked by the student', () => {
    const node = app.store.db.get<{ node_id: string }>('SELECT node_id FROM node_topic_link LIMIT 1')!.node_id;
    insert('daily_quest', { day: today, key: 'recall', kind: 'recall', title: 'Write one page from memory', target: 1, node_id: node, xp: 25 });
    insert('daily_quest', { day: today, key: 'chest', kind: 'chest', title: 'chest', target: 1, xp: 30 });
    insert('recall', { node_id: node, written: 'A system is consistent when it has a solution.', written_at: now });
    const board = questBoard(app);
    expect(board.quests.find((q) => q.kind === 'recall')).toMatchObject({ done: true });
    expect(board.chest.opened).toBe(true);
  });
});
