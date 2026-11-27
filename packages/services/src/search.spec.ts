import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { ensureProfile, createInstitution, createTerm, createCourse, addTopic } from './setup.ts';
import { createCard } from './cards.ts';
import { searchAll } from './search.ts';

let app: AtlasApp;
let courseId: string;
const now = '2026-11-10T09:00:00.000Z';

beforeEach(() => {
  const clock: Clock = { now: () => instant(now), timeZone: () => 'UTC', today: () => calendarDate(now.slice(0, 10)) };
  const opened = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock, registry: new ProviderRegistry(0) });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;
  ensureProfile(app, { displayName: 'Test Student', timeZone: 'UTC', dailyCapacityMin: 240, prepMinutes: 45, bufferMinutes: 10 });
  const inst = createInstitution(app, { name: 'Test University' });
  if (isErr(inst)) throw new Error(inst.error.message);
  const term = createTerm(app, inst.value, { name: 'Fall', kind: 'fall', startsOn: calendarDate('2026-09-21'), endsOn: calendarDate('2027-01-15'), week1StartsOn: calendarDate('2026-09-21') });
  if (isErr(term)) throw new Error(term.error.message);
  const course = createCourse(app, term.value, { title: 'Differential Equations I', code: 'MAT 2071', priorityWeight: 1 });
  if (isErr(course)) throw new Error(course.error.message);
  courseId = course.value;
});

afterEach(() => app?.close());

describe('search', () => {
  it('finds topics and cards by their words, and says where', () => {
    const topic = addTopic(app, courseId, { title: 'Exact differential equations', weekNo: 3, description: undefined });
    if (isErr(topic)) throw new Error(topic.error.message);
    const card = createCard(app, { front: 'When is $M\\,dx + N\\,dy = 0$ exact?', back: 'When $M_y = N_x$ on a simply connected region.', courseId });
    if (isErr(card)) throw new Error(card.error.message);

    const found = searchAll(app, 'exact');
    expect(found.hits.find((h) => h.kind === 'topic')).toMatchObject({ title: 'Exact differential equations', detail: 'MAT 2071 · week 3', nodeId: String(topic.value.nodeId) });
    expect(found.hits.find((h) => h.kind === 'card')?.id).toBe(card.value.id);
  });

  it('treats % and _ as the characters they are, and asks nothing for a single letter', () => {
    addTopic(app, courseId, { title: 'Separable equations', weekNo: 2, description: undefined });
    expect(searchAll(app, '%%').hits).toHaveLength(0);
    expect(searchAll(app, 'Separ_ble').hits).toHaveLength(0);
    expect(searchAll(app, 's').hits).toHaveLength(0);
    expect(searchAll(app, { not: 'text' }).hits).toHaveLength(0);
    expect(searchAll(app, "'; DROP TABLE card; --").hits).toHaveLength(0);
    expect(searchAll(app, 'separable').hits).toHaveLength(1);
  });
});
