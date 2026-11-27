import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { reflexDrill } from '@atlas/kernel';
import { AtlasApp } from './app.ts';
import { addTopic } from './setup.ts';
import { recordReflex, reflexView } from './reflex.ts';

let app: AtlasApp;

beforeEach(() => {
  const clock: Clock = { now: () => instant('2026-10-04T12:00:00.000Z'), timeZone: () => 'Europe/Istanbul', today: () => calendarDate('2026-10-04') };
  const opened = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock, registry: new ProviderRegistry(0) });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;
  const t = '2026-09-01T00:00:00.000Z';
  app.store.db.run(
    `INSERT INTO academic_term (id, name, kind, starts_on, ends_on, week1_starts_on, is_active, created_at, updated_at, version)
     VALUES (?, 'Fall', 'fall', '2026-09-21', '2027-01-15', '2026-09-21', 1, ?, ?, 1)`,
    [crypto.randomUUID(), t, t],
  );
  const courseId = crypto.randomUUID();
  app.store.db.run(
    `INSERT INTO course (id, code, title, ects, archived, priority_weight, grading_json, created_at, updated_at, version)
     VALUES (?, 'MAT 2071', 'DİFERANSİYEL DENKLEMLER I', 6, 0, 1, '{}', ?, ?, 1)`,
    [courseId, t, t],
  );
  for (let w = 1; w <= 6; w++) addTopic(app, courseId, { title: `Week ${w} topic`, weekNo: w } as never);
});

afterEach(() => app?.close());

describe('reflex drills', () => {
  it('offers only the skills of courses the class has reached', () => {
    const skills = reflexView(app).skills.map((s) => s.skill);
    expect(skills).toContain('ode-type');
    // No calculus or linear algebra course here.
    expect(skills).not.toContain('limit-form');
    expect(skills).not.toContain('determinant');
  });

  it('checks every answer itself, from the seed — a claimed "right" counts for nothing', () => {
    const items = reflexDrill('ode-type', 1, 99, 10, 3);
    const answers = items.map((item, index) => ({ index, response: index < 5 ? item.answer : 'Exact?!', ms: 3000 }));
    const result = recordReflex(app, { skill: 'ode-type', level: 1, seed: 99, reach: 3, count: 10, answers });
    expect(result.ok && result.value.right).toBe(5 + answers.slice(5).filter((a, i) => items[i + 5]!.answer === a.response).length);
    expect(reflexView(app).skills.find((s) => s.skill === 'ode-type')?.answered).toBe(10);
  });

  it('moves up a level after a quick, accurate drill', () => {
    const items = reflexDrill('ode-type', 1, 7, 10, 3);
    const result = recordReflex(app, { skill: 'ode-type', level: 1, seed: 7, reach: 3, count: 10, answers: items.map((item, index) => ({ index, response: item.answer, ms: 2000 })) });
    expect(result.ok && result.value.change).toBe('up');
    expect(reflexView(app).skills.find((s) => s.skill === 'ode-type')?.level).toBe(2);
  });
});
