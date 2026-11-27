/**
 * The difficulty ladder as a use-case (spec §62, LEARNING_ENGINE §10).
 *
 * The ladder engine has existed in the kernel since the first week and was never called,
 * because there was nowhere to keep a stage. Two other places worked around that by deriving
 * one from mastery — close, and it loses the two things the ladder is *for*:
 *
 *   **Hysteresis.** Advancing takes sustained evidence, not one good answer that nudges a
 *   composite over a line and one bad one that nudges it back. A student whose next question
 *   changes difficulty every attempt is being measured by noise.
 *
 *   **Regression.** Two consecutive failures drop the student back a rung, on purpose and
 *   visibly. Mastery falls a little in that situation; the ladder is supposed to fall a whole
 *   step, so the next question is one they can actually attempt.
 *
 * And the part that makes it §62 rather than an ordinary difficulty curve: the *target* is one
 * rung above demonstrated comfort, but only once the prerequisites underneath are sound.
 * Aggression that skips repair produces a student who fails harder, not better.
 */

import {
  ok,
  err,
  atlasError,
  DifficultyStages,
  QuestionLevels,
  type Result,
  type AtlasError,
  type NodeId,
  type DifficultyStage,
  type QuestionLevel,
} from '@atlas/contracts';
import { systemContext } from '@atlas/store';
import {
  decideStage,
  PREREQUISITE_MET,
  STAGE_LEVEL,
  constants,
  type StageDecision,
} from '@atlas/kernel';
import type { AtlasApp } from './app.ts';
import { loadMastery } from './learning.ts';
import { loadGraph } from './graph.ts';
import { num } from './util.ts';

/**
 * A score at or below this counts as a failure for the ladder; at or above the second, the
 * run of failures is cleared.
 *
 * The gap between them is deliberate. A middling attempt — right method, wrong answer — is not
 * a failure worth demoting anyone over, and it is not a success that should wipe out the two
 * that came before it either.
 */
const FAILURE_AT_OR_BELOW = 0.4;
const RECOVERY_AT_OR_ABOVE = 0.7;

export interface DifficultyState {
  readonly nodeId: NodeId;
  readonly stage: DifficultyStage;
  /** What to ask next. One rung above comfort where the foundations allow it. */
  readonly targetLevel: QuestionLevel;
  readonly consecutiveFailures: number;
  /** Attempts at this rung's own level since arriving at it. */
  readonly attemptsAtStage: number;
  readonly lastReason: string | null;
  readonly lastMovedAt: string | null;
}

export function loadDifficulty(app: AtlasApp, nodeId: string): DifficultyState {
  const row = app.store.repo('difficulty_state').findOne({ node_id: nodeId });
  if (!row) {
    return {
      nodeId: nodeId as NodeId,
      stage: 'foundation',
      targetLevel: 'foundational',
      consecutiveFailures: 0,
      attemptsAtStage: 0,
      lastReason: null,
      lastMovedAt: null,
    };
  }

  return {
    nodeId: nodeId as NodeId,
    stage: asStage(String(row.stage)),
    targetLevel: String(row.target_level) as QuestionLevel,
    consecutiveFailures: num(row.consecutive_failures),
    attemptsAtStage: num(row.attempts_at_stage),
    lastReason: row.last_reason ? String(row.last_reason) : null,
    lastMovedAt: row.last_moved_at ? String(row.last_moved_at) : null,
  };
}

export interface StageMovement {
  readonly stage: DifficultyStage;
  readonly previous: DifficultyStage;
  readonly moved: 'advanced' | 'held' | 'regressed';
  readonly targetLevel: QuestionLevel;
  readonly reason: string;
}

/**
 * Move the ladder in response to one attempt.
 *
 * Called from inside `recordAttempt`'s transaction, so the stage cannot end up describing a
 * mastery state that was rolled back. It reads mastery *after* the evidence has been applied,
 * because the question is whether the student has now demonstrated enough — not whether they
 * had before this attempt.
 */
export function advanceLadder(
  app: AtlasApp,
  nodeId: string,
  attempt: { score: number; level: QuestionLevel; attemptId: string },
): StageMovement {
  const current = loadDifficulty(app, nodeId);
  const mastery = loadMastery(app.store, nodeId as NodeId);

  const failures =
    attempt.score <= FAILURE_AT_OR_BELOW
      ? current.consecutiveFailures + 1
      : attempt.score >= RECOVERY_AT_OR_ABOVE
        ? 0
        : current.consecutiveFailures;

  // Only an attempt at this rung's own level (or harder) counts as evidence *about* the rung.
  const ladder = QuestionLevels.values;
  const atStage =
    ladder.indexOf(attempt.level) >= ladder.indexOf(STAGE_LEVEL[current.stage])
      ? current.attemptsAtStage + 1
      : current.attemptsAtStage;

  const decision = decideStage({
    current: current.stage,
    attemptsAtStage: atStage,
    dimensions: Object.fromEntries(
      Object.entries(mastery.dimensions).map(([k, v]) => [k, v.value]),
    ),
    dimensionEvidence: Object.fromEntries(
      Object.entries(mastery.dimensions).map(([k, v]) => [k, v.effectiveEvidence]),
    ),
    evidence: mastery.totalEffectiveEvidence,
    consecutiveFailures: failures,
    prerequisitesMet: prerequisitesMet(app, nodeId),
  });

  // Arriving at a new rung resets the count: the evidence that got them here says nothing
  // about the rung they have just reached.
  save(app, nodeId, decision, {
    failures: decision.moved === 'regressed' ? 0 : failures,
    atStage: decision.moved === 'held' ? atStage : 0,
    attemptId: attempt.attemptId,
  });

  return {
    stage: decision.stage,
    previous: decision.previous,
    moved: decision.moved,
    targetLevel: decision.targetLevel,
    reason: decision.rationale.summary,
  };
}

/**
 * Are the foundations under this topic sound?
 *
 * Direct prerequisites only. The transitive question is already answered by them being met —
 * a prerequisite cannot be mastered while its own prerequisites are broken without the repair
 * engine having something to say about it.
 */
function prerequisitesMet(app: AtlasApp, nodeId: string): boolean {
  const graph = loadGraph(app);
  const mastery = new Map(graph.nodes.map((n) => [String(n.id), n.mastery]));

  return graph.edges
    .filter((e) => String(e.to) === nodeId)
    .every((e) => (mastery.get(String(e.from)) ?? 0) >= PREREQUISITE_MET);
}

function save(
  app: AtlasApp,
  nodeId: string,
  decision: StageDecision,
  progress: { failures: number; atStage: number; attemptId: string },
): void {
  const ctx = systemContext(app.now);
  const repo = app.store.repo('difficulty_state');
  const existing = repo.findOne({ node_id: nodeId });

  const fields = {
    stage: decision.stage,
    target_level: decision.targetLevel,
    consecutive_failures: progress.failures,
    attempts_at_stage: progress.atStage,
    last_reason: decision.rationale.summary,
    ...(decision.moved === 'held' ? {} : { last_moved_at: app.now }),
  };

  if (existing) repo.update(ctx, String(existing.id), fields as never);
  else repo.insert(ctx, { node_id: nodeId, ...fields } as never);

  // A held stage is the common case and would bury the interesting rows. Movements are what a
  // student wants to look back at: this is the day the ladder decided they were ready.
  if (decision.moved === 'held') return;

  app.store.db.run(
    `INSERT INTO difficulty_transition (id, node_id, from_stage, to_stage, moved, reason, attempt_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      nodeId,
      decision.previous,
      decision.stage,
      decision.moved,
      decision.rationale.summary,
      progress.attemptId,
      app.now,
    ],
  );
}

// --- reading it back ---------------------------------------------------------

export interface LadderView extends DifficultyState {
  readonly label: string;
  readonly rung: number;
  readonly rungs: number;
  readonly history: readonly {
    from: DifficultyStage;
    to: DifficultyStage;
    moved: string;
    reason: string;
    at: string;
  }[];
  readonly summary: string;
}

export function ladderFor(app: AtlasApp, nodeId: string): Result<LadderView, AtlasError> {
  const node = app.store.repo('kg_node').findById(nodeId);
  if (!node) return err(atlasError('not_found', 'topic not found'));

  const state = loadDifficulty(app, nodeId);
  const history = app.store
    .repo('difficulty_transition')
    .findOrThrow({ node_id: nodeId }, { orderBy: { column: 'created_at', direction: 'desc' }, limit: 10 })
    .map((row) => ({
      from: asStage(String(row.from_stage)),
      to: asStage(String(row.to_stage)),
      moved: String(row.moved),
      reason: String(row.reason),
      at: String(row.created_at),
    }));

  const rung = DifficultyStages.values.indexOf(state.stage) + 1;

  return ok({
    ...state,
    label: String(node.label),
    rung,
    rungs: DifficultyStages.values.length,
    history,
    summary: summarise(state, rung),
  });
}

function summarise(state: DifficultyState, rung: number): string {
  if (state.consecutiveFailures >= constants.STAGE_REGRESS_FAILURES) {
    return `Two attempts in a row went badly, so the next question drops back a rung rather than repeating something that is not landing.`;
  }
  if (state.consecutiveFailures > 0) {
    return `One attempt short of dropping back a rung. Getting the next one right clears it.`;
  }
  return `Rung ${rung} of ${DifficultyStages.values.length}. Questions are aimed at "${state.targetLevel.replace('_', ' ')}" — one step past comfortable, which is where the work happens.`;
}

const asStage = (value: string): DifficultyStage =>
  (DifficultyStages.values as readonly string[]).includes(value)
    ? (value as DifficultyStage)
    : 'foundation';

/** Everything the planner and the exam builder need, without loading each node separately. */
export function stagesFor(app: AtlasApp, nodeIds: readonly string[]): Map<string, DifficultyState> {
  const wanted = new Set(nodeIds);
  const out = new Map<string, DifficultyState>();

  for (const row of app.store.repo('difficulty_state').findAll()) {
    const nodeId = String(row.node_id);
    if (!wanted.has(nodeId)) continue;
    out.set(nodeId, {
      nodeId: nodeId as NodeId,
      stage: asStage(String(row.stage)),
      targetLevel: String(row.target_level) as QuestionLevel,
      consecutiveFailures: num(row.consecutive_failures),
      attemptsAtStage: num(row.attempts_at_stage),
      lastReason: row.last_reason ? String(row.last_reason) : null,
      lastMovedAt: row.last_moved_at ? String(row.last_moved_at) : null,
    });
  }
  return out;
}


/**
 * The coarse band a learning method is judged in.
 *
 * Three bands where the ladder has eight rungs, deliberately. The ladder's fine gradations are
 * right for picking the next question and wrong for measuring a method: ten methods across eight
 * rungs means five trials in one bucket never happens inside a term, and a context finer than
 * the evidence can fill stays permanently "not yet measured" — which is the same as not having
 * the feature at all.
 */
export function bandOf(stage: DifficultyStage): string {
  if (stage === 'foundation' || stage === 'understanding') return 'foundations';
  if (stage === 'application' || stage === 'difficult') return 'building';
  return 'advanced';
}
