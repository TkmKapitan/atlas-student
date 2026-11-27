/**
 * Learning methods as a use-case (spec §19).
 *
 * The engine decides; this remembers. A trial opens when the student starts a study block,
 * closes when they finish it, and is scored again a week later when retention can actually be
 * measured rather than guessed at.
 *
 * That last part is why there is no scheduler here. A trial's seven-day check is settled
 * lazily, the first time anything asks about effectiveness after the week is up. A background
 * job would need to survive the machine being off, which for a study app it usually is; reading
 * the retrievability at the moment somebody asks gives the same answer and cannot silently stop
 * running.
 */

import {
  ok,
  err,
  isErr,
  atlasError,
  epochMs,
  LearningMethods,
  type Result,
  type AtlasError,
  type NodeId,
  type IsoInstant,
  type LearningMethodKey,
} from '@atlas/contracts';
import { systemContext, studentContext } from '@atlas/store';
import {
  selectMethod,
  updatePosterior,
  scoreTrial,
  betaInterval,
  seededRandom,
  contextKey,
  currentRetrievability,
  constants,
  type MethodChoice,
  type MethodPosterior,
} from '@atlas/kernel';
import type { AtlasApp } from './app.ts';
import { loadMastery, loadSraItem } from './learning.ts';
import { num, parseJson, txResult } from './util.ts';
import { loadDifficulty, bandOf } from './difficulty.ts';

const DAY_MS = 86_400_000;

/**
 * The catalogue, seeded once.
 *
 * `applicableKinds` empty means "any material". Only the two methods that are specifically about
 * working problems are narrowed, because a worked example is not a way to learn a definition.
 */
const CATALOGUE: readonly {
  key: LearningMethodKey;
  name: string;
  description: string;
  applicableKinds: readonly string[];
}[] = [
  { key: 'active_recall', name: 'Active recall', description: 'Close the notes and retrieve it from memory before checking.', applicableKinds: [] },
  { key: 'spaced_retrieval', name: 'Spaced retrieval', description: 'Short retrieval attempts spread across days rather than one long session.', applicableKinds: [] },
  { key: 'elaborative_interrogation', name: 'Elaborative interrogation', description: 'Ask "why is that true?" of every step until the answer bottoms out.', applicableKinds: [] },
  { key: 'interleaving', name: 'Interleaving', description: 'Mix this topic with others rather than blocking it together.', applicableKinds: [] },
  { key: 'teach_back', name: 'Teach back', description: 'Explain it aloud to an imagined student, then find where the explanation broke.', applicableKinds: [] },
  { key: 'feynman', name: 'Feynman technique', description: 'Write it in plain language, find the gap, go back to the source, simplify again.', applicableKinds: [] },
  { key: 'worked_example_fading', name: 'Fading worked examples', description: 'Study a full solution, then repeat it with more of the steps removed each time.', applicableKinds: ['topic', 'skill'] },
  { key: 'problem_first', name: 'Problem first', description: 'Attempt a hard problem before reading the method, then read it.', applicableKinds: ['topic', 'skill'] },
  { key: 'sherlock', name: 'Sherlock', description: 'Work from the evidence in the question to the method, never the other way round.', applicableKinds: [] },
  { key: 'dual_coding', name: 'Dual coding', description: 'Pair the words with a diagram you draw yourself.', applicableKinds: [] },
];

/** Idempotent: safe to call on every request, cheap after the first. */
export function ensureMethods(app: AtlasApp): void {
  const repo = app.store.repo('learning_method');
  if (repo.count({}) >= CATALOGUE.length) return;

  const ctx = systemContext(app.now);
  app.store.transaction(() => {
    for (const method of CATALOGUE) {
      if (repo.findOne({ key: method.key })) continue;
      repo.insert(ctx, {
        key: method.key,
        name: method.name,
        description: method.description,
        applicable_kinds_json: JSON.stringify(method.applicableKinds),
        enabled: 1,
      } as never);
    }
  });
}

// --- suggesting --------------------------------------------------------------

export interface MethodSuggestion extends MethodChoice {
  readonly nodeId: NodeId;
  readonly label: string;
  readonly name: string;
  readonly description: string;
  readonly context: string;
  /** Names for the whole ranking, so the interface does not have to know the catalogue. */
  readonly names: Readonly<Record<string, string>>;
}

/**
 * Which method to use on this topic, today.
 *
 * Seeded by topic and date, so the suggestion holds for the day and changes tomorrow. A
 * suggestion that changed on every screen refresh would be unusable; one that never changed
 * would stop the bandit exploring.
 */
export function suggestMethod(app: AtlasApp, nodeId: string): Result<MethodSuggestion, AtlasError> {
  ensureMethods(app);

  const node = app.store.repo('kg_node').findById(nodeId);
  if (!node) return err(atlasError('not_found', 'topic not found'));

  const kind = String(node.kind);
  const context = contextKey(kind, bandOf(loadDifficulty(app, nodeId).stage));

  const catalogue = loadCatalogue(app);
  const applicable = catalogue
    .filter((m) => m.enabled)
    .filter((m) => m.applicableKinds.length === 0 || m.applicableKinds.includes(kind))
    .map((m) => m.key);

  settleRetention(app);

  const choice = selectMethod({
    posteriors: loadPosteriors(app, context),
    applicable,
    random: seededRandom(`${nodeId}:${context}:${app.today}`),
  });

  const names = Object.fromEntries(catalogue.map((m) => [m.key, m.name]));
  const chosen = catalogue.find((m) => m.key === choice.method);

  return ok({
    ...choice,
    nodeId: nodeId as NodeId,
    label: String(node.label),
    name: chosen?.name ?? choice.method,
    description: chosen?.description ?? '',
    context,
    names,
  });
}

// --- trials ------------------------------------------------------------------

export interface TrialView {
  readonly id: string;
  readonly method: LearningMethodKey;
  readonly nodeId: NodeId;
  readonly context: string;
  readonly preMastery: number;
  readonly postMastery: number | null;
  readonly retentionAt7d: number | null;
  readonly outcome: number | null;
  readonly startedAt: string;
  readonly endedAt: string | null;
}

/** Open a trial. The mastery at this moment is the baseline everything else is measured from. */
export function startTrial(
  app: AtlasApp,
  input: { nodeId: string; method: LearningMethodKey; taskId?: string | null },
): Result<TrialView, AtlasError> {
  ensureMethods(app);

  const node = app.store.repo('kg_node').findById(input.nodeId);
  if (!node) return err(atlasError('not_found', 'topic not found'));
  if (!LearningMethods.values.includes(input.method)) {
    return err(atlasError('validation_failed', 'unknown learning method'));
  }

  const method = app.store.repo('learning_method').findOne({ key: input.method });
  if (!method) return err(atlasError('not_found', 'that method is not in the catalogue'));

  // One open trial per topic. Two overlapping trials would each claim the same mastery change,
  // and both methods would be credited for one piece of work.
  const open = app.store
    .repo('method_trial')
    .findOrThrow({ node_id: input.nodeId })
    .filter((t) => t.ended_at === null || t.ended_at === undefined);
  if (open.length > 0) {
    return err(atlasError('conflict', 'there is already an open trial for this topic'));
  }

  const mastery = loadMastery(app.store, input.nodeId as NodeId);
  const context = contextKey(String(node.kind), bandOf(loadDifficulty(app, input.nodeId).stage));

  const row = app.store.repo('method_trial').insert(studentContext(app.now), {
    method_id: method.id,
    node_id: input.nodeId,
    task_id: input.taskId ?? null,
    context_key: context,
    started_at: app.now,
    pre_mastery: mastery.composite,
  } as never);
  if (isErr(row)) return row;

  return ok(toTrial(app, row.value));
}

/**
 * Close a trial and fold it into the posterior.
 *
 * The retention half is not known yet and is left null rather than assumed. `settleRetention`
 * comes back for it a week later, and the posterior is corrected then — including downwards,
 * which is the point: a method that produced a jump the student could not hold should lose the
 * credit it was provisionally given.
 */
export function completeTrial(app: AtlasApp, trialId: string): Result<TrialView, AtlasError> {
  const row = app.store.repo('method_trial').findById(trialId);
  if (!row) return err(atlasError('not_found', 'trial not found'));
  if (row.ended_at !== null && row.ended_at !== undefined) {
    return ok(toTrial(app, row));
  }

  const nodeId = String(row.node_id) as NodeId;
  const post = loadMastery(app.store, nodeId).composite;
  const outcome = scoreTrial({
    preMastery: num(row.pre_mastery),
    postMastery: post,
    retentionAt7d: null,
  });

  return txResult(app.store, () => {
    const updated = app.store.repo('method_trial').update(studentContext(app.now), trialId, {
      ended_at: app.now,
      post_mastery: post,
      outcome_score: outcome,
    } as never);
    if (isErr(updated)) return updated;

    const applied = applyToPosterior(app, String(row.method_id), String(row.context_key), {
      preMastery: num(row.pre_mastery),
      postMastery: post,
      retentionAt7d: null,
    });
    if (isErr(applied)) return applied;

    return ok(toTrial(app, updated.value));
  });
}

/**
 * Fill in the seven-day retention for every trial old enough to have one, and re-score it.
 *
 * Called on read rather than on a timer. A background job would have to survive the machine
 * being switched off, which for a study application it usually is; reading retrievability at the
 * moment somebody asks gives the same number and cannot quietly stop running.
 */
export function settleRetention(app: AtlasApp): number {
  const cutoff = epochMs(app.now) - constants.METHOD_RETENTION_CHECK_DAYS * DAY_MS;
  const pending = app.store
    .repo('method_trial')
    .findOrThrow({})
    .filter((t) => t.ended_at !== null && t.ended_at !== undefined)
    .filter((t) => t.retention_at_7d === null || t.retention_at_7d === undefined)
    .filter((t) => epochMs(String(t.ended_at) as IsoInstant) <= cutoff);

  for (const trial of pending) {
    const nodeId = String(trial.node_id) as NodeId;
    const retention = currentRetrievability(loadSraItem(app.store, nodeId).state, app.now);

    const outcome = {
      preMastery: num(trial.pre_mastery),
      postMastery: num(trial.post_mastery),
      retentionAt7d: retention,
    };

    app.store.transaction(() => {
      app.store.repo('method_trial').update(systemContext(app.now), String(trial.id), {
        retention_at_7d: retention,
        outcome_score: scoreTrial(outcome),
      } as never);

      // The provisional update made at completion is undone before the corrected one lands, so
      // a method cannot be credited twice for the same trial.
      applyToPosterior(app, String(trial.method_id), String(trial.context_key), outcome, {
        preMastery: outcome.preMastery,
        postMastery: outcome.postMastery,
        retentionAt7d: null,
      });
    });
  }

  return pending.length;
}

// --- reading it back ---------------------------------------------------------

export interface MethodEffectiveness {
  readonly method: LearningMethodKey;
  readonly name: string;
  readonly context: string;
  readonly trials: number;
  readonly expected: number;
  readonly interval: readonly [number, number];
  readonly meanGain: number;
  readonly meanRetention: number;
  readonly measured: boolean;
}

export interface MethodReport {
  readonly rows: readonly MethodEffectiveness[];
  readonly totalTrials: number;
  readonly measuredContexts: number;
  readonly note: string;
}

/** What has actually been measured about this student, as opposed to assumed. */
export function methodReport(app: AtlasApp): MethodReport {
  ensureMethods(app);
  settleRetention(app);

  const catalogue = new Map(loadCatalogue(app).map((m) => [m.id, m]));
  const rows = app.store
    .repo('method_effectiveness')
    .findAll()
    .flatMap((row): MethodEffectiveness[] => {
      const method = catalogue.get(String(row.method_id));
      if (!method) return [];

      const trials = num(row.trials);
      const alpha = num(row.alpha, 1);
      const beta = num(row.beta, 1);
      const interval = parseJson<[number, number]>(row.ci_json, [0, 1]);

      return [
        {
          method: method.key,
          name: method.name,
          context: String(row.context_key),
          trials,
          expected: alpha + beta === 0 ? 0.5 : alpha / (alpha + beta),
          interval,
          meanGain: num(row.mean_gain),
          meanRetention: num(row.mean_retention),
          measured: trials >= constants.METHOD_MIN_TRIALS,
        },
      ];
    })
    .sort((a, b) => b.trials - a.trials || b.expected - a.expected);

  const totalTrials = rows.reduce((sum, r) => sum + r.trials, 0);
  const measuredContexts = new Set(rows.filter((r) => r.measured).map((r) => r.context)).size;

  return {
    rows,
    totalTrials,
    measuredContexts,
    note:
      totalTrials === 0
        ? 'Nothing measured yet. Until there is, method suggestions follow the general evidence on retrieval practice rather than anything about you.'
        : measuredContexts === 0
          ? `${totalTrials} trial(s) so far — not yet enough in any one context to say what works for you specifically. The threshold is ${constants.METHOD_MIN_TRIALS}.`
          : `${measuredContexts} context(s) have enough trials to be worth acting on. The rest are still being explored.`,
  };
}

// --- internals ---------------------------------------------------------------

interface CatalogueEntry {
  readonly id: string;
  readonly key: LearningMethodKey;
  readonly name: string;
  readonly description: string;
  readonly applicableKinds: readonly string[];
  readonly enabled: boolean;
}

function loadCatalogue(app: AtlasApp): CatalogueEntry[] {
  return app.store
    .repo('learning_method')
    .findAll()
    .flatMap((row): CatalogueEntry[] => {
      const key = String(row.key) as LearningMethodKey;
      if (!LearningMethods.values.includes(key)) return [];
      return [
        {
          id: String(row.id),
          key,
          name: String(row.name),
          description: row.description ? String(row.description) : '',
          applicableKinds: parseJson<string[]>(row.applicable_kinds_json, []),
          enabled: num(row.enabled, 1) === 1,
        },
      ];
    });
}

function loadPosteriors(app: AtlasApp, context: string): MethodPosterior[] {
  const catalogue = new Map(loadCatalogue(app).map((m) => [m.id, m.key]));

  return app.store
    .repo('method_effectiveness')
    .findOrThrow({ context_key: context })
    .flatMap((row): MethodPosterior[] => {
      const method = catalogue.get(String(row.method_id));
      if (!method) return [];
      return [
        {
          method,
          alpha: num(row.alpha, 1),
          beta: num(row.beta, 1),
          trials: num(row.trials),
          meanGain: num(row.mean_gain),
          meanRetention: num(row.mean_retention),
        },
      ];
    });
}

/**
 * Fold an outcome into the stored posterior, optionally undoing a provisional one first.
 *
 * `undo` is what keeps the retention correction honest: the trial was already counted once, at
 * completion, with no retention figure. Adding the corrected score without removing the
 * provisional one would count the same study block twice.
 */
function applyToPosterior(
  app: AtlasApp,
  methodId: string,
  context: string,
  outcome: { preMastery: number; postMastery: number; retentionAt7d: number | null },
  undo?: { preMastery: number; postMastery: number; retentionAt7d: number | null },
): Result<true, AtlasError> {
  const repo = app.store.repo('method_effectiveness');
  const existing = repo.findOne({ method_id: methodId, context_key: context });
  const catalogue = loadCatalogue(app).find((m) => m.id === methodId);
  if (!catalogue) return err(atlasError('not_found', 'method not in catalogue'));

  let state: MethodPosterior = {
    method: catalogue.key,
    alpha: num(existing?.alpha, 1),
    beta: num(existing?.beta, 1),
    trials: num(existing?.trials),
    meanGain: num(existing?.mean_gain),
    meanRetention: num(existing?.mean_retention),
  };

  if (undo && state.trials > 0) {
    const previous = scoreTrial(undo);
    state = {
      ...state,
      alpha: Math.max(1, state.alpha - previous),
      beta: Math.max(1, state.beta - (1 - previous)),
      trials: state.trials - 1,
    };
  }

  const next = updatePosterior(state, outcome);
  const interval = betaInterval(next.alpha, next.beta);

  const fields = {
    trials: next.trials,
    mean_gain: next.meanGain,
    mean_retention: next.meanRetention,
    alpha: next.alpha,
    beta: next.beta,
    ci_json: JSON.stringify(interval),
    updated_at: app.now,
  };

  // `method_effectiveness` carries no `created_at`/`version`, so it goes through the database
  // handle rather than a repository — the same route `ai_call` and `benchmark_result` take. The
  // SQL is fixed and every value is bound.
  if (existing) {
    app.store.db.run(
      `UPDATE method_effectiveness
          SET trials = ?, mean_gain = ?, mean_retention = ?, alpha = ?, beta = ?, ci_json = ?, updated_at = ?
        WHERE id = ?`,
      [
        fields.trials,
        fields.mean_gain,
        fields.mean_retention,
        fields.alpha,
        fields.beta,
        fields.ci_json,
        fields.updated_at,
        String(existing.id),
      ],
    );
    return ok(true as const);
  }

  app.store.db.run(
    `INSERT INTO method_effectiveness
       (id, method_id, context_key, trials, mean_gain, mean_retention, alpha, beta, ci_json, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      methodId,
      context,
      fields.trials,
      fields.mean_gain,
      fields.mean_retention,
      fields.alpha,
      fields.beta,
      fields.ci_json,
      fields.updated_at,
    ],
  );
  return ok(true as const);
}

function toTrial(app: AtlasApp, row: Record<string, unknown>): TrialView {
  const method = loadCatalogue(app).find((m) => m.id === String(row.method_id));
  return {
    id: String(row.id),
    method: method?.key ?? 'active_recall',
    nodeId: String(row.node_id) as NodeId,
    context: String(row.context_key),
    preMastery: num(row.pre_mastery),
    postMastery: row.post_mastery === null || row.post_mastery === undefined ? null : num(row.post_mastery),
    retentionAt7d:
      row.retention_at_7d === null || row.retention_at_7d === undefined ? null : num(row.retention_at_7d),
    outcome: row.outcome_score === null || row.outcome_score === undefined ? null : num(row.outcome_score),
    startedAt: String(row.started_at),
    endedAt: row.ended_at === null || row.ended_at === undefined ? null : String(row.ended_at),
  };
}
