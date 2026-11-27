/**
 * Focus sessions as a use-case (spec §35, §45).
 *
 * Three commitments shape this file, and each one rules out the obvious implementation.
 *
 * **A session is judged on outcomes.** It is started against specific tasks and it ends when
 * they are done or when the student says it is over — never on a timer. There is deliberately
 * no duration to set. A countdown would make the clock the goal, and §35 exists precisely to
 * stop that.
 *
 * **Blocking is advisory, and honest about it.** A local web application cannot actually
 * prevent anyone from opening another tab, and pretending otherwise would be the first lie the
 * system told. What it can do is record what the student said they would stay off, and count
 * every break *with the reason they gave*. That count is the useful artefact: nine breaks that
 * all say "phone" is a finding about their environment, and nine that say "stuck" is a finding
 * about the material — and the right response to each is completely different.
 *
 * **Interruptions are held, not discarded.** §45 protects flow, and the cheap way to do that is
 * to suppress notifications, which silently loses them. Here anything worth announcing that
 * happens mid-session is written into the session and replayed in the debrief, so protecting
 * the session never costs the student information.
 *
 * The quiet payoff is the fourth thing: sessions measure how long work actually takes, and that
 * closes a loop open since the planner was written. Every daily plan has been sized by
 * estimates nothing ever checked.
 */

import { z } from 'zod';
import {
  ok,
  err,
  isErr,
  atlasError,
  type Result,
  type AtlasError,
  type IsoInstant,
} from '@atlas/contracts';
import { studentContext, systemContext } from '@atlas/store';
import {
  summariseSession,
  calibratePace,
  type SessionSummary,
  type PaceCalibration,
  type OverrideKind,
  type SessionOutcome,
  type SessionOverride,
} from '@atlas/kernel';
import type { AtlasApp } from './app.ts';
import { num, parseJson, txResult } from './util.ts';

/**
 * A task open for longer than this is not a measurement of pace.
 *
 * It is a task someone started, walked away from, and finished the next morning. The kernel's
 * median is robust to a few of those, but feeding them in at all means the number quietly
 * describes something other than how long the work takes.
 */
const MAX_PLAUSIBLE_TASK_MINUTES = 8 * 60;

/**
 * After this, an open session is not a session — it is a browser tab someone closed.
 *
 * Without this, one forgotten session locks focus mode permanently: every attempt to start
 * another is refused because "a focus session is already running", and the only running thing
 * is a window that was shut at midnight. It is retired rather than deleted, so the tasks in it
 * still go back to the plan and the record of it survives.
 */
const STALE_SESSION_MINUTES = 12 * 60;

export const startFocusInput = z.object({
  taskIds: z.array(z.string().min(1)).min(1).max(20),
  /** What the student says they will stay off. Recorded, never enforced — see above. */
  blocked: z.array(z.string().min(1).max(120)).max(20).default([]),
});
export type StartFocusInput = z.infer<typeof startFocusInput>;

export const overrideInput = z.object({
  kind: z.enum(['distraction', 'stuck', 'interrupted', 'break', 'other']).default('other'),
  reason: z.string().max(400).nullable().default(null),
});
export type OverrideInput = z.infer<typeof overrideInput>;

export interface HeldItem {
  readonly kind: 'xp' | 'level' | 'tier' | 'repair' | 'stage' | 'achievement';
  readonly text: string;
  readonly at: IsoInstant;
}

export interface FocusTask {
  readonly id: string;
  readonly title: string;
  readonly definitionOfDone: string;
  readonly estMinutes: number;
  readonly done: boolean;
  /** The topic this task is about, when it is about one — what lets it open Study directly. */
  readonly nodeId: string | null;
}

export interface FocusView {
  readonly id: string;
  readonly startedAt: IsoInstant;
  readonly elapsedMinutes: number;
  readonly tasks: readonly FocusTask[];
  readonly committed: number;
  readonly completed: number;
  readonly outcomePct: number;
  readonly overrides: number;
  readonly heldCount: number;
  readonly blocked: readonly string[];
  readonly note: string;
}

export interface FocusReport {
  readonly id: string;
  readonly summary: SessionSummary;
  /** Everything that was kept quiet while the session ran (§45). */
  readonly held: readonly HeldItem[];
  readonly calibration: PaceCalibration;
  readonly note: string;
}

// --- starting ----------------------------------------------------------------

export function startFocus(app: AtlasApp, input: StartFocusInput): Result<FocusView, AtlasError> {
  return txResult(app.store, () => {
    retireStaleSession(app);
    if (openSession(app)) {
      return err(
        atlasError('conflict', 'a focus session is already running — end it before starting another'),
      );
    }

    const tasks = app.store
      .repo('study_task')
      .findOrThrow([{ column: 'id', op: 'in', value: [...input.taskIds] }]);

    if (tasks.length === 0) {
      return err(atlasError('not_found', 'none of those tasks exist'));
    }
    const alreadyDone = tasks.filter((t) => String(t.state) === 'done');
    if (alreadyDone.length === tasks.length) {
      return err(atlasError('validation_failed', 'every one of those tasks is already finished'));
    }

    const ctx = studentContext(app.now);
    const mission = app.store.repo('daily_mission').findOne({ mission_date: app.today });

    const created = app.store.repo('focus_session').insert(ctx, {
      mission_id: mission ? String(mission.id) : null,
      started_at: app.now,
      blocked_json: JSON.stringify(input.blocked),
      task_ids_json: JSON.stringify(tasks.map((t) => String(t.id))),
      committed_outcomes: tasks.length,
      completed_outcomes: alreadyDone.length,
      held_json: '[]',
      override_count: 0,
      outcome_pct: 0,
      state: 'active',
    } as never);
    if (isErr(created)) return created;

    // The clock on each task starts now. Only tasks ATLAS actually timed become calibration
    // samples later, which is why work done outside a session is silently excluded rather than
    // guessed at.
    for (const task of tasks) {
      if (String(task.state) === 'done') continue;
      app.store.repo('study_task').update(ctx, String(task.id), {
        state: 'active',
        started_at: app.now,
      } as never);
    }

    return ok(viewOf(app, String(created.value.id)));
  });
}

// --- during ------------------------------------------------------------------

export function focusStatus(app: AtlasApp): FocusView | null {
  const row = openSession(app);
  return row ? viewOf(app, String(row.id)) : null;
}

/**
 * Record a break in focus.
 *
 * A row rather than a counter, because the reasons are the data. `override_count` alone knows
 * that focus broke nine times and has thrown away the only part that could be acted on.
 */
export function recordOverride(
  app: AtlasApp,
  input: OverrideInput,
): Result<FocusView, AtlasError> {
  return txResult(app.store, () => {
    const row = openSession(app);
    if (!row) return err(atlasError('not_found', 'no focus session is running'));

    const ctx = studentContext(app.now);
    // `focus_override` carries no audit columns, so the repository treats it as unmanaged and
    // fills none of them in. `created_at` is NOT NULL, so omitting it fails the insert — and
    // the failure is invisible unless the caller checks the Result, which is how a break in
    // focus came to be recorded and then quietly thrown away.
    const written = app.store.repo('focus_override').insert(ctx, {
      session_id: String(row.id),
      kind: input.kind,
      reason: input.reason,
      at: app.now,
      created_at: app.now,
    } as never);
    if (isErr(written)) return written;

    app.store.repo('focus_session').update(ctx, String(row.id), {
      override_count: num(row.override_count) + 1,
    } as never);

    return ok(viewOf(app, String(row.id)));
  });
}

/**
 * Keep something back until the session is over (§45).
 *
 * Called by the learning loop rather than by the client, so a level-up cannot reach the screen
 * mid-session by a route that forgot to check. Holding is not suppressing: the item is stored
 * and replayed in the debrief, so protecting the session never costs the student information.
 *
 * Deliberately silent when no session is open — the caller should not have to ask first, and
 * the answer to "is anyone focusing?" changes between the question and the answer.
 */
export function noteDuringFocus(app: AtlasApp, items: readonly HeldItem[]): void {
  if (items.length === 0) return;
  const row = openSession(app);
  if (!row) return;

  const held = parseJson<HeldItem[]>(row.held_json, []);
  app.store.repo('focus_session').update(systemContext(app.now), String(row.id), {
    held_json: JSON.stringify([...held, ...items]),
  } as never);
}

// --- ending ------------------------------------------------------------------

export function endFocus(
  app: AtlasApp,
  reason: string | null = null,
): Result<FocusReport, AtlasError> {
  return txResult(app.store, () => {
    const row = openSession(app);
    if (!row) return err(atlasError('not_found', 'no focus session is running'));

    const ctx = studentContext(app.now);
    const sessionId = String(row.id);
    const taskIds = parseJson<string[]>(row.task_ids_json, []);
    const tasks = taskRows(app, taskIds);

    // Anything still open goes back to the plan rather than being marked failed. The student
    // did not fail to do it; the session ended.
    for (const task of tasks) {
      if (String(task.state) !== 'active') continue;
      app.store.repo('study_task').update(ctx, String(task.id), { state: 'planned' } as never);
    }

    const outcomes = outcomesOf(tasks);
    const summary = summariseSession({
      startedAt: String(row.started_at) as IsoInstant,
      endedAt: app.now,
      outcomes,
      overrides: overridesOf(app, sessionId),
      heldCount: parseJson<HeldItem[]>(row.held_json, []).length,
    });

    const updated = app.store.repo('focus_session').update(ctx, sessionId, {
      ended_at: app.now,
      ended_reason: reason,
      state: 'ended',
      completed_outcomes: summary.completed,
      outcome_pct: summary.outcomePct,
      held_json: '[]',
    } as never);
    if (isErr(updated)) return updated;

    return ok({
      id: sessionId,
      summary,
      held: parseJson<HeldItem[]>(row.held_json, []),
      calibration: paceCalibration(app),
      note: noteFor(summary),
    });
  });
}

function noteFor(summary: SessionSummary): string {
  if (summary.committed === 0) return 'Nothing was committed to this session.';
  if (summary.completed === summary.committed) {
    return 'Everything this session set out to do is done. What is left of the day is yours.';
  }
  if (summary.completed === 0) {
    return 'Nothing finished this time. What was left is back in the plan — it has not been marked against you.';
  }
  return `${summary.completed} of ${summary.committed} done; the rest is back in the plan.`;
}

// --- how long things really take ---------------------------------------------

/**
 * The planner's estimates, measured against reality.
 *
 * Only tasks ATLAS actually timed count, and only plausible ones: a task started before lunch
 * and ticked off the next morning is a record of someone walking away, not of how long the work
 * takes, and feeding it in would make the number describe something else entirely.
 */
export function paceCalibration(app: AtlasApp): PaceCalibration {
  const rows = app.store.db.all(
    `SELECT est_minutes, actual_minutes FROM study_task
     WHERE actual_minutes IS NOT NULL AND deleted_at IS NULL AND state = 'done'
     ORDER BY completed_at DESC LIMIT 200`,
  ) as { est_minutes: number; actual_minutes: number }[];

  return calibratePace(
    rows
      .map((r) => ({ estMinutes: num(r.est_minutes), actualMinutes: num(r.actual_minutes) }))
      .filter((s) => s.actualMinutes > 0 && s.actualMinutes <= MAX_PLAUSIBLE_TASK_MINUTES),
  );
}

/** Stamp how long a task took, when it was one the system was actually timing. */
export function measureCompletion(app: AtlasApp, taskId: string): void {
  const task = app.store.repo('study_task').findById(taskId);
  if (!task || task.started_at === null || task.started_at === undefined) return;
  if (task.actual_minutes !== null && task.actual_minutes !== undefined) return;

  const minutes = (Date.parse(app.now) - Date.parse(String(task.started_at))) / 60_000;
  if (!Number.isFinite(minutes)) return;

  // Left unmeasured rather than stored as zero, so "nobody timed this" and "this took no time"
  // stay distinguishable. A stored 0 would be filtered out downstream anyway, and would then
  // stop this task ever being measured on a later pass.
  const measured = Math.round(minutes * 10) / 10;
  if (measured <= 0) return;

  app.store.repo('study_task').update(systemContext(app.now), taskId, {
    actual_minutes: measured,
  } as never);
}

// --- reading -----------------------------------------------------------------

const openSession = (app: AtlasApp) => app.store.repo('focus_session').findOne({ state: 'active' });

/** Close a session nobody ever ended, and give its tasks back to the plan. */
function retireStaleSession(app: AtlasApp): void {
  const row = openSession(app);
  if (!row) return;

  const openFor = (Date.parse(app.now) - Date.parse(String(row.started_at))) / 60_000;
  if (openFor < STALE_SESSION_MINUTES) return;

  const ctx = systemContext(app.now);
  for (const task of taskRows(app, parseJson<string[]>(row.task_ids_json, []))) {
    if (String(task.state) !== 'active') continue;
    app.store.repo('study_task').update(ctx, String(task.id), { state: 'planned' } as never);
  }

  app.store.repo('focus_session').update(ctx, String(row.id), {
    state: 'abandoned',
    ended_at: app.now,
    ended_reason: 'left open and never ended',
    held_json: '[]',
  } as never);
}

const taskRows = (app: AtlasApp, ids: readonly string[]) =>
  ids.length === 0
    ? []
    : app.store.repo('study_task').findOrThrow([{ column: 'id', op: 'in', value: [...ids] }]);

const outcomesOf = (tasks: readonly Record<string, unknown>[]): SessionOutcome[] =>
  tasks.map((t) => ({
    taskId: String(t.id),
    title: String(t.title),
    estMinutes: num(t.est_minutes, 15),
    done: String(t.state) === 'done',
    actualMinutes:
      t.actual_minutes === null || t.actual_minutes === undefined ? null : num(t.actual_minutes),
  }));

const overridesOf = (app: AtlasApp, sessionId: string): SessionOverride[] =>
  app.store
    .repo('focus_override')
    .findOrThrow({ session_id: sessionId })
    .map((row) => ({
      kind: String(row.kind) as OverrideKind,
      reason: row.reason === null ? null : String(row.reason),
      at: String(row.at) as IsoInstant,
    }));

function viewOf(app: AtlasApp, sessionId: string): FocusView {
  const row = app.store.repo('focus_session').findById(sessionId)!;
  const tasks = taskRows(app, parseJson<string[]>(row.task_ids_json, []));
  const outcomes = outcomesOf(tasks);
  const completed = outcomes.filter((o) => o.done).length;
  const elapsed = (Date.parse(app.now) - Date.parse(String(row.started_at))) / 60_000;

  return {
    id: sessionId,
    startedAt: String(row.started_at) as IsoInstant,
    elapsedMinutes: Math.max(0, Math.round(elapsed * 10) / 10),
    tasks: tasks.map((t) => ({
      id: String(t.id),
      title: String(t.title),
      definitionOfDone: String(t.definition_of_done),
      estMinutes: num(t.est_minutes, 15),
      done: String(t.state) === 'done',
      nodeId: t.node_id === null || t.node_id === undefined ? null : String(t.node_id),
    })),
    committed: outcomes.length,
    completed,
    outcomePct: outcomes.length === 0 ? 0 : Math.round((completed / outcomes.length) * 1000) / 1000,
    overrides: num(row.override_count),
    heldCount: parseJson<HeldItem[]>(row.held_json, []).length,
    blocked: parseJson<string[]>(row.blocked_json, []),
    // There is no countdown here on purpose, and saying so is part of the feature.
    note: `${completed} of ${outcomes.length} done. This ends when the work does, not when a timer says so.`,
  };
}
