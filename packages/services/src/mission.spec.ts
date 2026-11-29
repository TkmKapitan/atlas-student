/**
 * Reading the daily mission must survive a bundle that wrote nonsense into a JSON column. The
 * rationale columns are exported, and an import does not check that their text is JSON — so a
 * crafted row carrying "x" (or "null") must degrade to an empty rationale, not throw and take the
 * whole Today screen down with it.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { readMission } from './mission.ts';

let app: AtlasApp;

beforeEach(() => {
  const clock: Clock = {
    now: () => instant('2026-11-11T09:00:00.000Z'),
    timeZone: () => 'UTC',
    today: () => calendarDate('2026-11-11'),
  };
  const opened = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock, registry: new ProviderRegistry(0) });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;
});

afterEach(() => app?.close());

/** One mission with one task, carrying the given rationale text in each JSON column. */
const seed = (taskRationale: string | null, missionRationale: string | null) => {
  const now = app.now;
  app.store.db.run(
    `INSERT INTO study_task (id, kind, title, objective, definition_of_done, rationale_json, created_at, updated_at)
     VALUES ('t1', 'study', 'Read the chapter', 'understand it', 'can explain it', ?, ?, ?)`,
    [taskRationale, now, now],
  );
  app.store.db.run(
    `INSERT INTO daily_mission (id, mission_date, generated_at, rationale_json, created_at, updated_at)
     VALUES ('m1', ?, ?, ?, ?, ?)`,
    [app.today, now, missionRationale, now, now],
  );
  app.store.db.run(`INSERT INTO mission_task (id, mission_id, task_id, ord) VALUES ('mt1', 'm1', 't1', 1)`);
};

describe('reading a mission whose rationale JSON is not JSON', () => {
  it('shows the task with an empty reason instead of throwing on a malformed task rationale', () => {
    seed('x', '{"summary":"a good day"}');
    const view = readMission(app, 'm1');
    expect(view.tasks).toHaveLength(1);
    expect(view.tasks[0]!.why).toBe('');
    expect(view.summary).toBe('a good day');
  });

  it('shows an empty summary instead of throwing on a malformed mission rationale', () => {
    seed('{"summary":"because it is due"}', 'x');
    const view = readMission(app, 'm1');
    expect(view.tasks[0]!.why).toBe('because it is due');
    expect(view.summary).toBe('');
  });

  it('treats a rationale that parses to null as empty, not as something to read a field of', () => {
    seed('null', 'null');
    const view = readMission(app, 'm1');
    expect(view.tasks[0]!.why).toBe('');
    expect(view.summary).toBe('');
  });

  it('still reads a well-formed rationale unchanged', () => {
    seed('{"summary":"because it is due"}', '{"summary":"a good day"}');
    const view = readMission(app, 'm1');
    expect(view.tasks[0]!.why).toBe('because it is due');
    expect(view.summary).toBe('a good day');
  });
});
