import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { addTopic } from './setup.ts';
import { problemFromPhoto, problemFromText, problemHint, problemSolution } from './problems.ts';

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
  addTopic(app, courseId, { title: 'Integrating factors; Bernoulli equations', weekNo: 3 } as never);
});

afterEach(() => {
  app?.close();
  vi.restoreAllMocks();
});

describe('a problem the student is stuck on', () => {
  it('is placed on its course and week, with hints one at a time and the solution only when asked', async () => {
    vi.spyOn(app.ai, 'run').mockResolvedValue({
      ok: true,
      value: { data: { method: 'Bernoulli substitution', hints: ['Look at the power of y.', 'Try v = y^(1−n).'], solution: 'Let v = 1/y …' }, report: { route: { model: 'mock' } } },
    } as never);
    const made = await problemFromText(app, { text: 'Solve the Bernoulli equation y′ + y/x = x y²' });
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expect(made.value.course?.title).toBe('DİFERANSİYEL DENKLEMLER I');
    expect(made.value.topic?.weekNo).toBe(3);
    expect(made.value.hints).toEqual([]);
    expect(made.value.solution).toBeNull();

    const one = problemHint(app, { id: made.value.id });
    expect(one.ok && one.value.hints).toEqual(['Look at the power of y.']);
    const solved = problemSolution(app, { id: made.value.id });
    expect(solved.ok && solved.value.solution).toContain('v = 1/y');
  });

  it('refuses something that is not a photo', async () => {
    const result = await problemFromPhoto(app, new Uint8Array(500).fill(7));
    expect(result.ok).toBe(false);
  });
});
