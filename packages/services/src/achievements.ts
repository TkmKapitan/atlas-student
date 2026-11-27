/**
 * Achievements as a use-case (spec §36–§38).
 *
 * Gathering the facts, running the pure engine over them, and remembering what it decided.
 *
 * Evaluated on demand rather than on a timer — the same reasoning as the seven-day method check.
 * A background job would have to survive the machine being switched off, which for a study
 * application it usually is, and every fact here is derivable from the data at the moment
 * somebody asks. The one thing that must *not* be recomputed on read is the XP: earning is a
 * transition, and paying for it twice would make refreshing a page a source of income.
 */

import {
  ok,
  err,
  atlasError,
  epochMs,
  type Result,
  type AtlasError,
  type IsoInstant,
} from '@atlas/contracts';
import { systemContext } from '@atlas/store';
import {
  evaluate,
  xpFor,
  displayOrder,
  CATALOGUE,
  currentRetrievability,
  blockedBy,
  constants,
  type AchievementFacts,
  type AchievementProgress,
  type StoredAchievement,
} from '@atlas/kernel';
import type { AtlasApp } from './app.ts';
import { loadSraItem } from './learning.ts';
import { loadGraph } from './graph.ts';
import { raiseNotice } from './notifications.ts';
import { num } from './util.ts';

const DAY_MS = 86_400_000;

/** A topic counts as examinable at the same bar the graph uses for a met prerequisite. */
const MASTERED_AT = 0.6;

/** An error pattern must have been recurring at least this long for closing it to count. */
const ENTRENCHED_DAYS = 7;

/** Rung 7 of the eight-rung ladder is "exam". */
const EXAM_RUNG = 7;

export interface AchievementView {
  readonly earned: readonly AchievementProgress[];
  readonly lost: readonly AchievementProgress[];
  readonly inProgress: readonly AchievementProgress[];
  readonly xpAwarded: number;
  readonly note: string;
}

/**
 * Evaluate everything, persist the transitions, and pay for the new ones.
 *
 * Idempotent by construction: XP comes only from `change === 'earned'`, and a second call with
 * the same facts finds the achievement already earned and pays nothing.
 */
export function evaluateAchievements(app: AtlasApp): AchievementView {
  ensureCatalogue(app);

  const facts = gatherFacts(app);
  const results = evaluate(facts, loadStored(app));

  const awarded = xpFor(results);
  persist(app, results, awarded);
  announce(app, results);

  const shown = displayOrder(results);
  return {
    earned: shown.filter((r) => r.state === 'earned'),
    lost: shown.filter((r) => r.state === 'lost'),
    inProgress: shown.filter((r) => r.state === 'locked'),
    xpAwarded: awarded,
    note: noteFor(results, facts),
  };
}

/**
 * Say what was just earned — later, and only once.
 *
 * `change === 'earned'` is the transition rather than the state, so this fires on the evaluation
 * that first found it and never again; the key is belt and braces, because this function runs on
 * every visit to the progress screen as well as on a timer.
 *
 * Deferred by construction. An achievement is a true and pleasant thing that is worth nothing at
 * the moment it happens, and the moment it happens is usually mid-question. Interrupting an hour
 * of work to say "well done" costs more attention than the congratulation is worth (§45), so it
 * waits for the session to end and is then delivered rather than dropped.
 */
function announce(app: AtlasApp, results: readonly AchievementProgress[]): void {
  for (const result of results) {
    if (result.change !== 'earned') continue;
    raiseNotice(app, {
      kind: 'achievement',
      title: `Earned: ${result.name}`,
      body: `${result.description} +${result.xp} XP.`,
      severity: 'info',
      channel: 'in_app',
      dedupeKey: `achievement:${result.key}:${result.timesEarned}`,
      deferUntilBreak: true,
      entityKind: 'achievement',
      entityId: result.key,
      action: { view: 'progress', id: null },
    });
  }
}

function noteFor(results: readonly AchievementProgress[], facts: AchievementFacts): string {
  const earned = results.filter((r) => r.state === 'earned').length;
  const lost = results.filter((r) => r.state === 'lost');

  if (facts.totalNodes === 0) return 'Add some topics and there will be something to work towards.';
  if (lost.length > 0) {
    return `${lost.length} of these describe a state rather than an event, and that state is no longer true. Your best still stands, and they can be earned back.`;
  }
  return earned === 0
    ? 'None yet. Every one of these marks something you can do, not time you spent.'
    : `${earned} earned. Every one marks something you can do rather than time you spent.`;
}

// --- the facts ---------------------------------------------------------------

/**
 * Everything the criteria look at, gathered once.
 *
 * Deliberately one pass rather than a query per criterion: adding an achievement should not be
 * able to add a round trip to every evaluation, and the engine being pure means this is the only
 * place that touches the database at all.
 */
export function gatherFacts(app: AtlasApp): AchievementFacts {
  const graph = loadGraph(app);
  const now = app.now;

  const mastered = graph.nodes.filter((n) => n.mastery >= MASTERED_AT).length;
  const started = graph.nodes.filter((n) => n.hasEvidence).length;

  const retentions = graph.nodes
    .filter((n) => n.hasEvidence)
    .map((n) => currentRetrievability(loadSraItem(app.store, n.id).state, now));

  // Started topics with nothing unmet standing in front of them. Unstarted ones are excluded:
  // "the road is clear" is a claim about the work in progress, not about untouched material.
  const unblocked = graph.nodes
    .filter((n) => n.hasEvidence)
    .filter((n) => blockedBy(graph, n.id).length === 0).length;

  const ladder = ladderFacts(app);
  const exams = examFacts(app);

  return {
    masteredNodes: mastered,
    startedNodes: started,
    totalNodes: graph.nodes.length,
    studyStreakDays: studyStreak(app),
    repairsClosed: app.store.repo('repair_plan').count({ state: 'closed' }),
    patternsBroken: entrenchedPatternsClosed(app),
    meanRetention: retentions.length === 0 ? 0 : retentions.reduce((a, b) => a + b, 0) / retentions.length,
    unblockedNodes: unblocked,
    nodesAtExamRung: ladder.atExamRung,
    bestRung: ladder.bestRung,
    comebacks: ladder.comebacks,
    examsSubmitted: exams.submitted,
    bestExamPct: exams.bestPct,
    methodsMeasured: app.store
      .repo('method_effectiveness')
      .findAll()
      .filter((row) => num(row.trials) >= constants.METHOD_MIN_TRIALS).length,
  };
}

/**
 * Consecutive days, ending now, on which the day's work was actually finished.
 *
 * Two rules, and both exist because the naive version was wrong.
 *
 * A day with a mission and nothing completed breaks the run — that is the point of a streak. A
 * day with *no mission at all* does not, because a term has weekends and reading weeks in it and
 * punishing a student for a day nothing was asked of them measures guilt rather than work. But
 * that forgiveness is bounded: without a limit, a run that ended two months ago still counts,
 * since every day since had no mission to break it.
 *
 * And the run has to be current. A streak is a claim about now, so it must reach back from today
 * or yesterday; anything older is history, and history lives in `bestValue`.
 */
const MAX_REST_DAYS = 2;

function studyStreak(app: AtlasApp): number {
  const missions = new Map(
    app.store
      .repo('daily_mission')
      .findAll()
      .map((row) => [String(row.mission_date), num(row.completed_outcomes)]),
  );
  if (missions.size === 0) return 0;

  const dayAt = (offset: number): string =>
    new Date(epochMs(app.now) - offset * DAY_MS).toISOString().slice(0, 10);

  // Not current: today and yesterday both went by without finished work.
  const recent = [0, 1].map((offset) => missions.get(dayAt(offset)) ?? 0);
  if (recent.every((completed) => completed === 0)) return 0;

  let streak = 0;
  let rested = 0;

  // A year back is far more than any term, and bounds the loop against a corrupt clock.
  for (let day = 0; day < 400; day++) {
    const completed = missions.get(dayAt(day));

    if (completed === undefined) {
      if (++rested > MAX_REST_DAYS) break;
      continue;
    }
    if (completed === 0) {
      if (day === 0) continue; // today is not over yet
      break;
    }

    rested = 0;
    streak++;
  }
  return streak;
}

/** Patterns that were entrenched — recurring a week or more — and have since been resolved. */
function entrenchedPatternsClosed(app: AtlasApp): number {
  return app.store
    .repo('error_pattern')
    .findAll()
    .filter((row) => row.resolved_at !== null && row.resolved_at !== undefined)
    .filter((row) => {
      const first = epochMs(String(row.first_seen) as IsoInstant);
      const last = epochMs(String(row.last_seen) as IsoInstant);
      return last - first >= ENTRENCHED_DAYS * DAY_MS;
    }).length;
}

interface LadderFacts {
  readonly atExamRung: number;
  readonly bestRung: number;
  readonly comebacks: number;
}

/**
 * Read the ladder, including the one fact only its history holds.
 *
 * A comeback is a topic that dropped rungs and later climbed back to where it fell from.
 * Neither the current stage nor the mastery figure can express that — falling and recovering
 * leaves both looking exactly like never having fallen.
 *
 * "Back to", not "past". Clawing all the way back after a fall is the hard part and the part
 * worth marking; requiring the student to exceed their previous best as well turns one
 * achievement into two and makes the first one nearly unreachable.
 */
function ladderFacts(app: AtlasApp): LadderFacts {
  const ladder = ['foundation', 'understanding', 'application', 'difficult', 'very_difficult', 'hardcore', 'exam', 'exam_plus'];
  const rungOf = (stage: string): number => Math.max(1, ladder.indexOf(stage) + 1);

  const states = app.store.repo('difficulty_state').findAll();
  const atExamRung = states.filter((row) => rungOf(String(row.stage)) >= EXAM_RUNG).length;

  const transitions = app.store
    .repo('difficulty_transition')
    .findOrThrow({}, { orderBy: { column: 'created_at' } });

  const bestRung = transitions.reduce(
    (max, row) => Math.max(max, rungOf(String(row.to_stage))),
    states.reduce((max, row) => Math.max(max, rungOf(String(row.stage))), 1),
  );

  // Walk each topic's history forwards, remembering the rung it last fell from.
  const fellFrom = new Map<string, number>();
  const recovered = new Set<string>();

  for (const row of transitions) {
    const nodeId = String(row.node_id);
    const to = rungOf(String(row.to_stage));

    if (String(row.moved) === 'regressed') {
      fellFrom.set(nodeId, Math.max(fellFrom.get(nodeId) ?? 0, rungOf(String(row.from_stage))));
      continue;
    }
    const mark = fellFrom.get(nodeId);
    if (mark !== undefined && to >= mark) {
      recovered.add(nodeId);
      fellFrom.delete(nodeId);
    }
  }

  return { atExamRung, bestRung, comebacks: recovered.size };
}

function examFacts(app: AtlasApp): { submitted: number; bestPct: number | null } {
  const sat = app.store
    .repo('exam_session')
    .findOrThrow({ state: 'submitted' })
    // Practice is not a paper. "Would have passed" has to mean the timed thing.
    .filter((row) => String(row.mode) !== 'practice');

  const scored = sat.filter((row) => row.pct !== null && row.pct !== undefined).map((row) => num(row.pct));

  return {
    submitted: sat.length,
    bestPct: scored.length === 0 ? null : Math.max(...scored),
  };
}

// --- persistence -------------------------------------------------------------

function ensureCatalogue(app: AtlasApp): void {
  const repo = app.store.repo('achievement');
  if (repo.count({}) >= CATALOGUE.length) return;

  const ctx = systemContext(app.now);
  app.store.transaction(() => {
    for (const definition of CATALOGUE) {
      if (repo.findOne({ key: definition.key })) continue;
      repo.insert(ctx, {
        key: definition.key,
        name: definition.name,
        description: definition.description,
        kind: definition.kind,
        criteria_json: JSON.stringify({ target: definition.measure(EMPTY_FACTS).target }),
        xp_reward: definition.xp,
      } as never);
    }
  });
}

function loadStored(app: AtlasApp): StoredAchievement[] {
  const byId = new Map(
    app.store.repo('achievement').findAll().map((row) => [String(row.id), String(row.key)]),
  );

  return app.store
    .repo('achievement_state')
    .findAll()
    .flatMap((row): StoredAchievement[] => {
      const key = byId.get(String(row.achievement_id));
      if (!key) return [];
      const state = String(row.state);
      return [
        {
          key,
          state: state === 'earned' || state === 'lost' ? state : 'locked',
          bestValue: num(row.best_value),
          timesEarned: num(row.times_earned),
        },
      ];
    });
}

/**
 * Write the states back, and pay for what was newly earned.
 *
 * `achievement_state` has no `created_at`/`version`, so it goes through the database handle
 * rather than a repository — the same route `ai_call`, `benchmark_result` and
 * `method_effectiveness` take. Fixed SQL, bound values.
 */
function persist(app: AtlasApp, results: readonly AchievementProgress[], awarded: number): void {
  const byKey = new Map(
    app.store.repo('achievement').findAll().map((row) => [String(row.key), String(row.id)]),
  );

  app.store.transaction(() => {
    for (const result of results) {
      const achievementId = byKey.get(result.key);
      if (!achievementId) continue;

      const existing = app.store.repo('achievement_state').findOne({ achievement_id: achievementId });
      const earnedAt = result.change === 'earned' ? app.now : (existing?.earned_at ?? null);
      const lostAt = result.change === 'lost' ? app.now : (existing?.lost_at ?? null);

      if (existing) {
        app.store.db.run(
          `UPDATE achievement_state
              SET state = ?, earned_at = ?, lost_at = ?, best_value = ?, current_value = ?,
                  times_earned = ?, updated_at = ?
            WHERE id = ?`,
          [result.state, earnedAt, lostAt, result.bestValue, result.value, result.timesEarned, app.now, String(existing.id)],
        );
        continue;
      }

      app.store.db.run(
        `INSERT INTO achievement_state
           (id, achievement_id, state, earned_at, lost_at, best_value, current_value, times_earned, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          crypto.randomUUID(),
          achievementId,
          result.state,
          earnedAt,
          lostAt,
          result.bestValue,
          result.value,
          result.timesEarned,
          app.now,
        ],
      );
    }

    if (awarded > 0) {
      const names = results.filter((r) => r.change === 'earned').map((r) => r.name).join(', ');
      app.store.db.run(
        `INSERT INTO xp_ledger (id, amount, reason_kind, reason_id, multiplier, description, awarded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [crypto.randomUUID(), awarded, 'achievement', null, 1, names, app.now],
      );
    }
  });
}

/** Only used to record each achievement's target at seed time. */
const EMPTY_FACTS: AchievementFacts = {
  masteredNodes: 0,
  startedNodes: 0,
  totalNodes: 0,
  studyStreakDays: 0,
  repairsClosed: 0,
  patternsBroken: 0,
  meanRetention: 0,
  unblockedNodes: 0,
  nodesAtExamRung: 0,
  bestRung: 1,
  comebacks: 0,
  examsSubmitted: 0,
  bestExamPct: null,
  methodsMeasured: 0,
};

export function achievementFor(app: AtlasApp, key: string): Result<AchievementProgress, AtlasError> {
  const found = evaluate(gatherFacts(app), loadStored(app)).find((r) => r.key === key);
  return found ? ok(found) : err(atlasError('not_found', 'no such achievement'));
}

