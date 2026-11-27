/**
 * The background scheduler.
 *
 * The thing ATLAS has never had. `notification`, `reminder` and `ai_job` have been tables with
 * no runner since the first week, which is why no alarm has ever rung, no queued AI job has ever
 * survived a provider outage, and nothing has ever been refreshed on a schedule of its own.
 *
 * The kernel owns the arithmetic — when a task is next due, whether a missed window should be
 * caught up, how long to back off after a failure. This layer owns the loop, the database and
 * the handlers, and it adds the one guarantee the arithmetic cannot: that a run is claimed
 * **atomically**, so two ticks (or two processes) cannot pick up the same job.
 *
 * Two rules shape the surface.
 *
 * **Registration is idempotent.** Handlers are declared in code and registered on every start,
 * so a restart re-registers rather than accumulating a second copy of every job. The schedule in
 * code wins; the *state* in the database — when it last ran, how many times it has failed — is
 * preserved, because that history is the only evidence the student has that the thing works.
 *
 * **The register is readable.** A student can list every job, when it last ran, whether it
 * worked and when it runs next. Software that acts on its own behalf in the background and does
 * not say so is the kind people stop trusting, and this system's whole argument is that it can
 * be checked.
 */

import {
  ok,
  err,
  isErr,
  atlasError,
  epochMs,
  startOfDayInstant,
  toCalendarDate,
  type Result,
  type AtlasError,
  type IsoInstant,
} from '@atlas/contracts';
import { systemContext } from '@atlas/store';
import {
  nextRunAt,
  decideRun,
  afterFailure,
  describeSchedule,
  constants,
  type Schedule,
  type TaskRecord,
  type TaskState,
  type DependencyState,
} from '@atlas/kernel';
import type { AtlasApp } from './app.ts';
import { raiseNotice, clearNotice } from './notifications.ts';
import { isLead } from './presence.ts';
import { num, parseJson } from './util.ts';

/** What a job actually does. Returns a line for the log; throwing means it failed. */
export type TaskHandler = (app: AtlasApp, payload: Record<string, unknown>) => Promise<string> | string;

export interface TaskDefinition {
  readonly key: string;
  readonly label: string;
  readonly description?: string;
  readonly schedule: Schedule;
  readonly payload?: Record<string, unknown>;
  /**
   * A task that must have finished for this cycle before this one starts.
   *
   * Ordering by clock alone — 00:00, 00:05, 00:10 — is a guess about how long each job takes,
   * and it is wrong the first time the network is slow: the day gets planned from the timetable
   * the check was still downloading. This is the actual guarantee.
   */
  readonly dependsOn?: string;
  /**
   * Builds or fetches something every machine shares — run on the lead machine only, when more than
   * one is syncing (see `presence.ts`). Left out, a task runs on every machine.
   */
  readonly shared?: boolean;
  readonly handler: TaskHandler;
}

/**
 * Handlers live in memory, not in the database.
 *
 * A scheduled row names a job; it never carries code or a path to any. That is deliberate: a
 * scheduler that executes what it reads out of a table is a remote code execution hole wearing a
 * cron hat, and this database is synced between devices and restored from backups (§57).
 */
const handlers = new Map<string, TaskDefinition>();

export function defineTask(definition: TaskDefinition): void {
  handlers.set(definition.key, definition);
}

/** Only for tests, which need to define a task and then take it away again. */
export function clearTasks(): void {
  handlers.clear();
}

export function definedTasks(): TaskDefinition[] {
  return [...handlers.values()];
}

// --- registration ------------------------------------------------------------

/**
 * Write every defined task into the register, keeping what the row already knows.
 *
 * The schedule comes from code — that is where it is reviewed — but `last_run_at`,
 * `consecutive_failures` and the run history stay, because a redeploy is not a reason to forget
 * that a job has been failing for three days.
 */
export function registerTasks(app: AtlasApp): Result<number, AtlasError> {
  const ctx = systemContext(app.now);
  const repo = app.store.repo('scheduled_task');
  let count = 0;

  for (const definition of handlers.values()) {
    const existing = repo.findOne({ task_key: definition.key });
    const scheduleJson = JSON.stringify(definition.schedule);

    if (existing) {
      const changed = String(existing.schedule_json) !== scheduleJson;
      const updated = repo.update(ctx, String(existing.id), {
        label: definition.label,
        description: definition.description ?? null,
        schedule_json: scheduleJson,
        payload_json: JSON.stringify(definition.payload ?? {}),
        // A changed schedule reschedules from now; an unchanged one keeps its place in the queue.
        ...(changed
          ? { next_run_at: nextRunAt(definition.schedule, app.now, localMidnight(app)) }
          : {}),
      } as never);
      if (isErr(updated)) return updated;
    } else {
      const created = repo.insert(ctx, {
        task_key: definition.key,
        label: definition.label,
        description: definition.description ?? null,
        schedule_json: scheduleJson,
        state: 'scheduled',
        next_run_at: nextRunAt(definition.schedule, app.now, localMidnight(app)),
        consecutive_failures: 0,
        payload_json: JSON.stringify(definition.payload ?? {}),
      } as never);
      if (isErr(created)) return created;
    }
    count++;
  }

  return ok(count);
}

const localMidnight = (app: AtlasApp): IsoInstant =>
  startOfDayInstant(toCalendarDate(app.now, app.clock.timeZone()), app.clock.timeZone());

// --- running -----------------------------------------------------------------

export interface RunOutcome {
  readonly key: string;
  readonly status: 'ok' | 'failed' | 'skipped';
  readonly detail: string;
  readonly lateByMinutes: number;
}

/**
 * One pass: find what is due, claim it, run it, record what happened.
 *
 * Sequential rather than parallel. These jobs are a timetable download and a queue drain on a
 * student's laptop, not a fleet — and running them one at a time means a slow one delays the
 * next tick rather than competing with it for the same SQLite connection.
 */
export async function runDue(app: AtlasApp, now?: IsoInstant): Promise<RunOutcome[]> {
  const at = now ?? app.now;
  const outcomes: RunOutcome[] = [];

  // Dependants after their dependencies, so a whole chain can clear in one tick rather than
  // one link per tick — three jobs chained at midnight would otherwise take three minutes to
  // start, and on a laptop that is only awake for two of them that is a job that never runs.
  for (const row of inDependencyOrder(app)) {
    const definition = handlers.get(String(row.task_key));
    if (!definition) continue;
    // Another machine is the lead: its run of this job is the one that counts.
    if (definition.shared === true && !isLead(app)) continue;

    const record = toRecord(row);
    const verdict = decideRun(record, at, dependencyState(app, definition.dependsOn));
    if (!verdict.run) continue;

    const claimed = claim(app, String(row.id), verdict.leaseUntil, at);
    if (!claimed) continue; // Another tick got there first.

    outcomes.push(await execute(app, definition, String(row.id), record, verdict.lateByMinutes, at));
  }

  return outcomes;
}

/**
 * Rows sorted so that anything waited on comes before whatever waits for it.
 *
 * A plain topological sort, with one guard: a dependency cycle would otherwise drop every task
 * in it silently, so anything left over after the sort is appended and simply runs unordered.
 * A miswired chain should degrade to "ran in the wrong order", never to "stopped running".
 */
function inDependencyOrder(app: AtlasApp): Record<string, unknown>[] {
  const rows = app.store.repo('scheduled_task').findAll() as Record<string, unknown>[];
  const byKey = new Map(rows.map((r) => [String(r.task_key), r]));
  const ordered: Record<string, unknown>[] = [];
  const placed = new Set<string>();

  const visit = (key: string, seen: Set<string>): void => {
    if (placed.has(key) || seen.has(key)) return;
    const row = byKey.get(key);
    if (!row) return;
    seen.add(key);
    const dependsOn = handlers.get(key)?.dependsOn;
    if (dependsOn) visit(dependsOn, seen);
    placed.add(key);
    ordered.push(row);
  };

  for (const row of rows) visit(String(row.task_key), new Set());
  for (const row of rows) if (!placed.has(String(row.task_key))) ordered.push(row);
  return ordered;
}

/** What the scheduler knows about the job a task is waiting for. */
function dependencyState(app: AtlasApp, key: string | undefined): DependencyState | undefined {
  if (!key) return undefined;
  const row = app.store.repo('scheduled_task').findOne({ task_key: key });
  if (!row) return undefined;

  return {
    key,
    // Only a successful run counts. A job that failed at 00:00 has not refreshed anything, and
    // treating its attempt as completion is how stale data gets built into the day's plan.
    lastSuccessAt:
      String(row.last_status) === 'ok' && row.last_run_at !== null
        ? (String(row.last_run_at) as IsoInstant)
        : null,
    state: String(row.state) as TaskState,
  };
}

/**
 * Take the task, or discover that somebody else already has.
 *
 * The guard is in the WHERE clause rather than in a read followed by a write, because between
 * those two statements another tick can do the same thing and both would run the job. SQLite
 * applies the whole UPDATE atomically, so exactly one caller sees a changed row.
 */
function claim(app: AtlasApp, id: string, leaseUntil: IsoInstant, now: IsoInstant): boolean {
  const before = app.store.db.get<{ n: number }>(
    'SELECT COUNT(*) AS n FROM scheduled_task WHERE id = ? AND (lease_until IS NULL OR lease_until <= ?)',
    [id, now],
  );
  if (!before || before.n === 0) return false;

  app.store.db.run(
    `UPDATE scheduled_task
        SET state = 'running', lease_until = ?, updated_at = ?, version = version + 1
      WHERE id = ? AND (lease_until IS NULL OR lease_until <= ?)`,
    [leaseUntil, now, id, now],
  );

  const after = app.store.db.get<{ lease_until: string | null }>(
    'SELECT lease_until FROM scheduled_task WHERE id = ?',
    [id],
  );
  return after?.lease_until === leaseUntil;
}

async function execute(
  app: AtlasApp,
  definition: TaskDefinition,
  id: string,
  record: TaskRecord,
  lateByMinutes: number,
  startedAt: IsoInstant,
): Promise<RunOutcome> {
  const ctx = systemContext(app.now);
  const runId = crypto.randomUUID();

  app.store.db.run(
    `INSERT INTO task_run (id, task_id, task_key, started_at, status, late_by_min, attempt)
     VALUES (?, ?, ?, ?, 'running', ?, ?)`,
    [runId, id, definition.key, startedAt, lateByMinutes, record.consecutiveFailures + 1],
  );

  try {
    const detail = await definition.handler(app, parseJson<Record<string, unknown>>(
      app.store.repo('scheduled_task').findById(id)?.payload_json,
      {},
    ));

    // `app.now` reads the injected clock. Reaching for `Date.now()` here — which the first
    // draft did — silently reintroduces the ambient clock this codebase exists without, and it
    // is not only a test problem: the recorded finish time and the next run time would come from
    // the wall clock rather than from the clock the rest of the application agrees on.
    const finishedAt = app.now;
    const next = nextRunAt(definition.schedule, finishedAt, localMidnight(app));

    finish(app, runId, 'ok', detail, finishedAt);
    app.store.repo('scheduled_task').update(ctx, id, {
      // A one-shot with nothing left to do is finished, not perpetually scheduled for never.
      state: next === null ? 'done' : 'scheduled',
      next_run_at: next,
      last_run_at: finishedAt,
      last_status: 'ok',
      last_detail: detail.slice(0, 500),
      consecutive_failures: 0,
      lease_until: null,
    } as never);

    return { key: definition.key, status: 'ok', detail, lateByMinutes };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const finishedAt = app.now;
    const outcome = afterFailure(record.consecutiveFailures, finishedAt, message);

    finish(app, runId, 'failed', message, finishedAt);
    app.store.repo('scheduled_task').update(ctx, id, {
      state: outcome.state,
      next_run_at: outcome.retryAt,
      last_run_at: finishedAt,
      last_status: 'failed',
      last_detail: outcome.rationale.summary.slice(0, 500),
      consecutive_failures: outcome.consecutiveFailures,
      lease_until: null,
    } as never);

    // A job that has given up is the one failure the student must actually hear about: from here
    // on the thing it did — planning the day, checking the timetable — silently does not happen,
    // and the only symptom is an application that has quietly stopped being useful. Keyed on the
    // task, so it is said once and not on every sweep after.
    if (outcome.state === 'dead') {
      raiseNotice(app, {
        kind: 'task_dead',
        title: `${definition.label} has stopped`,
        body: `${outcome.rationale.summary} It will not run again until it is restarted.`,
        severity: 'warning',
        channel: 'in_app',
        dedupeKey: `task-dead:${definition.key}`,
        entityKind: 'scheduled_task',
        entityId: id,
        action: { view: 'data', id: null },
      });
    }

    return {
      key: definition.key,
      status: 'failed',
      detail: outcome.rationale.summary,
      lateByMinutes,
    };
  }
}

function finish(
  app: AtlasApp,
  runId: string,
  status: 'ok' | 'failed',
  detail: string,
  at: IsoInstant,
): void {
  app.store.db.run('UPDATE task_run SET finished_at = ?, status = ?, detail = ? WHERE id = ?', [
    at,
    status,
    detail.slice(0, 2000),
    runId,
  ]);
}

function toRecord(row: Record<string, unknown>): TaskRecord {
  return {
    key: String(row.task_key),
    schedule: parseJson<Schedule>(row.schedule_json, { kind: 'interval', everyMinutes: 60 }),
    state: String(row.state) as TaskState,
    nextRunAt: row.next_run_at === null ? null : (String(row.next_run_at) as IsoInstant),
    lastRunAt: row.last_run_at === null ? null : (String(row.last_run_at) as IsoInstant),
    consecutiveFailures: num(row.consecutive_failures),
    leaseUntil: row.lease_until === null ? null : (String(row.lease_until) as IsoInstant),
  };
}

// --- the loop ----------------------------------------------------------------

/**
 * The ticker.
 *
 * Deliberately dumb: wake up, ask what is due, go back to sleep. All the judgement lives in
 * `decideRun`, where it can be tested without waiting a minute — or, for the missed-window
 * cases, a fortnight.
 */
export class Scheduler {
  readonly #app: AtlasApp;
  readonly #everyMs: number;
  #timer: NodeJS.Timeout | null = null;
  #running = false;

  constructor(app: AtlasApp, everySeconds = constants.SCHEDULE_TICK_SECONDS) {
    this.#app = app;
    this.#everyMs = Math.max(1, everySeconds) * 1000;
  }

  start(): void {
    if (this.#timer) return;
    this.#timer = setInterval(() => void this.tick(), this.#everyMs);
    // Never hold the process open on the ticker's account: a server shutting down should not
    // wait up to a minute for a timer nobody is watching.
    this.#timer.unref?.();
  }

  /** One pass. Guarded so a slow tick cannot overlap the next one. */
  async tick(): Promise<RunOutcome[]> {
    if (this.#running) return [];
    this.#running = true;
    try {
      return await runDue(this.#app);
    } finally {
      this.#running = false;
    }
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }
}

// --- what the student can see ------------------------------------------------

export interface TaskView {
  readonly key: string;
  readonly label: string;
  readonly description: string | null;
  readonly schedule: string;
  readonly dependsOn: string | null;
  readonly state: TaskState;
  readonly nextRunAt: string | null;
  readonly lastRunAt: string | null;
  readonly lastStatus: string | null;
  readonly lastDetail: string | null;
  readonly consecutiveFailures: number;
  readonly recentRuns: readonly {
    startedAt: string;
    status: string;
    lateByMin: number;
    detail: string | null;
  }[];
}

/** Everything the system does on its own behalf, with its record. */
export function taskRegister(app: AtlasApp): TaskView[] {
  return app.store
    .repo('scheduled_task')
    .findAll()
    .map((row) => {
      const key = String(row.task_key);
      const runs = app.store.db.all(
        'SELECT started_at, status, late_by_min, detail FROM task_run WHERE task_key = ? ORDER BY started_at DESC LIMIT 5',
        [key],
      ) as Record<string, unknown>[];

      return {
        key,
        label: String(row.label),
        description: row.description === null ? null : String(row.description),
        schedule: describeSchedule(parseJson<Schedule>(row.schedule_json, { kind: 'interval', everyMinutes: 60 })),
        dependsOn: handlers.get(key)?.dependsOn ?? null,
        state: String(row.state) as TaskState,
        nextRunAt: row.next_run_at === null ? null : String(row.next_run_at),
        lastRunAt: row.last_run_at === null ? null : String(row.last_run_at),
        lastStatus: row.last_status === null ? null : String(row.last_status),
        lastDetail: row.last_detail === null ? null : String(row.last_detail),
        consecutiveFailures: num(row.consecutive_failures),
        recentRuns: runs.map((r) => ({
          startedAt: String(r.started_at),
          status: String(r.status),
          lateByMin: num(r.late_by_min),
          detail: r.detail === null ? null : String(r.detail),
        })),
      };
    })
    .sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * Bring a dead task back.
 *
 * A task stops after enough consecutive failures and stays stopped, because retrying quietly
 * forever is how a broken integration survives a term. Restarting it is therefore a decision
 * somebody makes, not something that happens on its own.
 */
export function reviveTask(app: AtlasApp, key: string): Result<TaskView, AtlasError> {
  const row = app.store.repo('scheduled_task').findOne({ task_key: key });
  if (!row) return err(atlasError('not_found', `no scheduled task called "${key}"`));

  const definition = handlers.get(key);
  if (!definition) return err(atlasError('not_found', `"${key}" is not defined in this build`));

  const updated = app.store.repo('scheduled_task').update(systemContext(app.now), String(row.id), {
    state: 'scheduled',
    consecutive_failures: 0,
    lease_until: null,
    next_run_at: nextRunAt(definition.schedule, app.now, localMidnight(app)),
  } as never);
  if (isErr(updated)) return updated;

  // The "it has stopped" notice is closed along with the stopping, so a second death is
  // announced rather than swallowed by the first announcement still standing.
  clearNotice(app, `task-dead:${key}`);

  const view = taskRegister(app).find((t) => t.key === key);
  return view ? ok(view) : err(atlasError('not_found', key));
}

/** Force a task to run on the next tick, whatever its schedule says. */
export function runTaskNow(app: AtlasApp, key: string): Result<true, AtlasError> {
  const row = app.store.repo('scheduled_task').findOne({ task_key: key });
  if (!row) return err(atlasError('not_found', `no scheduled task called "${key}"`));
  if (!handlers.has(key)) return err(atlasError('not_found', `"${key}" is not defined in this build`));

  const updated = app.store.repo('scheduled_task').update(systemContext(app.now), String(row.id), {
    state: 'scheduled',
    next_run_at: app.now,
    // A held lease would defer the run to whenever the lease expired, which is not "now".
    ...(epochMs(String(row.lease_until ?? 0) as IsoInstant) > epochMs(app.now)
      ? {}
      : { lease_until: null }),
  } as never);
  return isErr(updated) ? updated : ok(true);
}
