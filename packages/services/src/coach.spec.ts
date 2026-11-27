/**
 * The gap panel and the coach, with no model at all: gaps come from facts ATLAS keeps, the weekly
 * review is written by rule, and a question cannot be sent anywhere but a local model.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { addTopic } from './setup.ts';
import { gapsView } from './gaps.ts';
import { askCoach, coachView, weeklyReviewIfDue, writeWeeklyReview } from './coach.ts';

let app: AtlasApp;
let now = '2026-10-04T16:00:00.000Z'; // Sunday, 19:00 in Istanbul

beforeEach(() => {
  now = '2026-10-04T16:00:00.000Z';
  const clock: Clock = { now: () => instant(now), timeZone: () => 'Europe/Istanbul', today: () => calendarDate(now.slice(0, 10)) };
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
  for (const [i, title] of ['Classification of differential equations', 'Separable and exact equations', 'Bernoulli equations', 'Riccati equation'].entries()) {
    addTopic(app, courseId, { title, weekNo: i + 1 } as never);
  }
});

afterEach(() => {
  app?.close();
  vi.restoreAllMocks();
});

describe('the gap panel', () => {
  it('names taught topics never tested as gaps of their own kind, with a test to find out', () => {
    const view = gapsView(app);
    const course = view.courses[0]!;
    expect(course.taught).toBeGreaterThanOrEqual(2);
    expect(course.measured).toBe(0);
    expect(course.gaps.every((g) => g.kind === 'untested')).toBe(true);
    expect(course.gaps[0]?.actions[0]).toMatchObject({ kind: 'test' });
    expect(course.summary).toContain('never been tested');
    // Not-yet-taught weeks are not gaps.
    expect(course.gaps.some((g) => g.title.startsWith('Riccati'))).toBe(false);
  });
});

describe('the coach', () => {
  it('writes the weekly review by rule when no local model answers, and says so', async () => {
    const written = await writeWeeklyReview(app);
    expect(written.ok).toBe(true);
    if (!written.ok) return;
    expect(written.value.review?.byRule).toBe(true);
    expect(written.value.review?.priorities.length).toBeGreaterThan(0);
    expect(coachView(app).review?.id).toBe(written.value.id);
  });

  it('writes the review once, on Sunday evening', async () => {
    expect(await weeklyReviewIfDue(app)).toContain('Weekly review written');
    expect(await weeklyReviewIfDue(app)).toBe('already written today');
    now = '2026-10-05T16:00:00.000Z'; // Monday
    expect(await weeklyReviewIfDue(app)).toBe('not Sunday evening');
  });

  it('asks only a model on this computer — the facts are the student\'s learning history', async () => {
    const run = vi.spyOn(app.ai, 'run');
    const answered = await askCoach(app, { question: 'Bu hafta neye odaklanayım?' });
    expect(answered.ok).toBe(false);
    if (!answered.ok) expect(answered.error.message).toContain('this computer');
    const task = run.mock.calls[0]![0] as unknown as { hints: { sensitivity: readonly string[] } };
    expect(task.hints.sensitivity).toContain('learning_history');
  });
});
