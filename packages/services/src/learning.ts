/**
 * The learning loop — the feedback edge that makes this a learning system rather than a
 * database with a calendar.
 *
 * One attempt flows through here and updates everything downstream of it:
 *
 *   attempt -> evidence -> mastery -> tier -> SRA reschedule
 *                       -> error analysis -> repair plan (if foundations are broken)
 *                       -> XP -> audit trail
 *
 * All of it inside one transaction, so a crash halfway cannot leave mastery updated but the
 * SRA schedule stale — which would quietly corrupt every subsequent decision.
 */

import {
  ok,
  err,
  isErr,
  atlasError,
  instant,
  epochMs,
  Dimensions,
  type Result,
  type AtlasError,
  type NodeId,
  type IsoInstant,
  type Evidence,
  type Dimension,
  type QuestionLevel,
  type AttemptMode,
  type SraRating,
  type Tier,
  type MasteryState,
  type SraItemState,
} from '@atlas/contracts';
import { studentContext, systemContext, type Store } from '@atlas/store';
import {
  emptyMastery,
  applyEvidence,
  recompute,
  assessTier,
  review as sraReview,
  newSraItem,
  currentRetrievability,
  analyseAttempt,
  evaluateTrigger,
  buildRepairPlan,
  awardXp,
  levelFor,
  type AttemptStep,
} from '@atlas/kernel';
import type { AtlasApp } from './app.ts';
import { advanceLadder } from './difficulty.ts';
import { parseJson, num, txResult } from './util.ts';
import { noteDuringFocus, type HeldItem } from './focus.ts';

// --- mastery persistence -----------------------------------------------------

export function loadMastery(store: Store, nodeId: NodeId): MasteryState {
  const row = store.repo('mastery').findOne({ node_id: nodeId });
  if (!row) return emptyMastery(nodeId);

  const perDimension = parseJson<Record<string, { n: number; at: string | null }>>(
    row.dimension_evidence_json,
    {},
  );

  const dimensions = Object.fromEntries(
    Dimensions.values.map((d) => [
      d,
      {
        value: num(row[d]),
        effectiveEvidence: perDimension[d]?.n ?? 0,
        lastUpdatedAt: (perDimension[d]?.at ?? null) as IsoInstant | null,
      },
    ]),
  ) as MasteryState['dimensions'];

  return recompute({
    nodeId,
    dimensions,
    consistency: num(row.consistency),
    evidenceCount: num(row.evidence_count),
    totalEffectiveEvidence: num(row.effective_evidence),
    composite: num(row.composite),
    integrityFlag: (String(row.integrity_flag) === 'anomalous' ? 'anomalous' : 'normal'),
    lastEvidenceAt: (row.last_evidence_at as string | null) as IsoInstant | null,
    recentScores: parseJson<number[]>(row.recent_scores_json, []),
    recentSpeed: parseJson<number[]>(row.recent_speed_json, []),
  });
}

function saveMastery(app: AtlasApp, state: MasteryState, reason: string, delta: number): void {
  const ctx = systemContext(app.now);
  const dimensionEvidence = Object.fromEntries(
    Dimensions.values.map((d) => [
      d,
      { n: state.dimensions[d].effectiveEvidence, at: state.dimensions[d].lastUpdatedAt },
    ]),
  );

  app.store.repo('mastery').upsertBy(ctx, 'node_id', state.nodeId, {
    ...Object.fromEntries(Dimensions.values.map((d) => [d, state.dimensions[d].value])),
    consistency: state.consistency,
    dimension_evidence_json: JSON.stringify(dimensionEvidence),
    recent_scores_json: JSON.stringify(state.recentScores),
    recent_speed_json: JSON.stringify(state.recentSpeed),
    evidence_count: state.evidenceCount,
    effective_evidence: state.totalEffectiveEvidence,
    composite: state.composite,
    integrity_flag: state.integrityFlag,
    last_evidence_at: state.lastEvidenceAt,
  } as never);

  // A snapshot per change is what makes the mastery graph and the audit view possible.
  app.store.db.run(
    `INSERT INTO mastery_snapshot (id, node_id, dimensions_json, composite, evidence_count, delta, reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      state.nodeId,
      JSON.stringify(Object.fromEntries(Dimensions.values.map((d) => [d, state.dimensions[d].value]))),
      state.composite,
      state.evidenceCount,
      delta,
      reason,
      app.now,
    ],
  );
}

// --- SRA persistence ---------------------------------------------------------

/**
 * Map a schedule row to its state.
 *
 * Split out from `loadSraItem` because the callers that hurt already hold the row: the planner
 * and the dashboard both list every `sra_item` and then looked each one up again by node id,
 * which is one wasted query per topic in two of the three hottest paths in the application.
 */
export function sraStateOf(row: Record<string, unknown> | undefined): SraItemState {
  if (!row) return newSraItem();
  return {
    stability: num(row.stability),
    difficulty: num(row.difficulty, 5),
    reps: num(row.reps),
    lapses: num(row.lapses),
    state: String(row.state) as SraItemState['state'],
    dueAt: (row.due_at as string | null) as IsoInstant | null,
    lastReviewedAt: (row.last_reviewed_at as string | null) as IsoInstant | null,
    intervalDays: num(row.interval_days),
  };
}

export function loadSraItem(store: Store, nodeId: NodeId): { id: string | null; state: SraItemState } {
  const row = store.repo('sra_item').findOne({ node_id: nodeId });
  if (!row) return { id: null, state: newSraItem() };
  return { id: String(row.id), state: sraStateOf(row) };
}

// --- the main use-case -------------------------------------------------------

export interface RecordAttemptInput {
  readonly nodeId: NodeId;
  readonly questionId?: string;
  readonly taskId?: string;
  /** Set when the attempt was one question of a sat paper, so the two can be joined later. */
  readonly examSessionId?: string;
  readonly mode: AttemptMode;
  readonly level: QuestionLevel;
  readonly dimension: Dimension;
  /** 0..1 */
  readonly score: number;
  readonly finalAnswerCorrect: boolean;
  readonly durationMs: number;
  readonly expectedMs: number;
  /** Grader confidence. Below the kernel threshold, this evidence is stored but not applied. */
  readonly confidence: number;
  readonly selfConfidence?: number;
  readonly steps?: readonly AttemptStep[];
  readonly responseText?: string;
  readonly gradedBy?: string;
}

export interface RecordAttemptResult {
  readonly attemptId: string;
  readonly masteryBefore: number;
  readonly masteryAfter: number;
  readonly masteryApplied: boolean;
  readonly tier: Tier;
  readonly tierChanged: boolean;
  readonly nextReviewInDays: number | null;
  readonly errorType: string | null;
  readonly repairOpened: { targetNodeId: NodeId; prerequisiteNodeId: NodeId } | null;
  readonly repairEscalation: string | null;
  /** Where the difficulty ladder moved, if it moved. */
  readonly stage: {
    stage: string;
    previous: string;
    moved: 'advanced' | 'held' | 'regressed';
    targetLevel: string;
    reason: string;
  };
  readonly xpAwarded: number;
  readonly level: number;
  readonly explanation: string;
}

export function recordAttempt(
  app: AtlasApp,
  input: RecordAttemptInput,
): Result<RecordAttemptResult, AtlasError> {
  if (input.score < 0 || input.score > 1 || !Number.isFinite(input.score)) {
    return err(atlasError('validation_failed', 'score must be between 0 and 1'));
  }
  if (!app.store.repo('kg_node').exists(input.nodeId)) {
    return err(atlasError('not_found', 'topic not found', { details: { nodeId: input.nodeId } }));
  }

  const now = app.now;
  const ctx = studentContext(now);

  // One transaction: mastery, tier, schedule and repair must move together or not at all.
  return txResult(app.store, (): Result<RecordAttemptResult, AtlasError> => {
    const attempt = app.store.repo('attempt').insert(ctx, {
      question_id: input.questionId ?? null,
      task_id: input.taskId ?? null,
      exam_session_id: input.examSessionId ?? null,
      node_id: input.nodeId,
      mode: input.mode,
      started_at: instant(epochMs(now) - input.durationMs),
      submitted_at: now,
      duration_ms: input.durationMs,
      response_text: input.responseText ?? null,
      self_confidence: input.selfConfidence ?? null,
      correctness: correctnessOf(input.score, input.finalAnswerCorrect),
      score: input.score,
      max_score: 1,
      graded_by: input.gradedBy ?? 'student',
      grader_confidence: input.confidence,
    } as never);
    if (isErr(attempt)) return attempt;
    const attemptId = String(attempt.value.id);

    for (const step of input.steps ?? []) {
      app.store.repo('attempt_step').insert(ctx, {
        attempt_id: attemptId,
        ord: step.ord,
        text: step.text ?? null,
        is_valid: step.isValid === null ? null : step.isValid ? 1 : 0,
        node_id: step.nodeId ?? null,
      } as never);
    }

    // 1. Mastery.
    const before = loadMastery(app.store, input.nodeId);
    const evidence: Evidence = {
      nodeId: input.nodeId,
      dimension: input.dimension,
      score: input.score,
      level: input.level,
      mode: input.mode,
      confidence: input.confidence,
      observedAt: now,
      durationMs: input.durationMs,
      expectedMs: input.expectedMs,
      ...(input.selfConfidence !== undefined ? { selfConfidence: input.selfConfidence } : {}),
    };
    const update = applyEvidence(before, evidence, now);
    if (update.applied) {
      saveMastery(app, update.state, update.rationale.summary, update.delta);
    }

    // 2. Error analysis and repair.
    const graph = graphFacts(app, input.nodeId);
    const analysis = analyseAttempt(
      {
        targetNodeId: input.nodeId,
        level: input.level,
        mode: input.mode,
        steps: input.steps ?? [],
        durationMs: input.durationMs,
        expectedMs: input.expectedMs,
        score: input.score,
        finalAnswerCorrect: input.finalAnswerCorrect,
        observedAt: now,
        ...(input.selfConfidence !== undefined ? { selfConfidence: input.selfConfidence } : {}),
      },
      graph,
    );

    let errorType: string | null = null;
    let repairOpened: RecordAttemptResult['repairOpened'] = null;
    let repairEscalation: string | null = null;

    if (!input.finalAnswerCorrect && analysis.errorType !== 'unknown') {
      errorType = analysis.errorType;
      app.store.repo('error_record').insert(ctx, {
        attempt_id: attemptId,
        node_id: input.nodeId,
        prerequisite_node_id: analysis.prerequisiteNodeId,
        error_type: analysis.errorType,
        severity: analysis.severity,
        description: analysis.rationale.summary,
        confidence: analysis.confidence,
        detected_by: 'kernel',
        first_wrong_step: analysis.firstWrongStep,
        under_time_pressure: analysis.underTimePressure ? 1 : 0,
      } as never);

      bumpErrorPattern(app, input.nodeId, analysis.errorType, now);

      const trigger = evaluateTrigger(input.nodeId, recentErrors(app, input.nodeId), {
        mastery: graph.mastery,
        evidence: evidenceMap(app),
        prerequisitesOf: (n) => prerequisitesOf(app, n),
        openPlans: openRepairTargets(app),
        now,
      });

      if (trigger.escalate) repairEscalation = trigger.reason;
      if (trigger.shouldRepair && trigger.prerequisiteNodeId) {
        const created = openRepairPlan(
          app,
          input.nodeId,
          trigger.prerequisiteNodeId,
          trigger.depth,
        );
        if (!isErr(created)) {
          repairOpened = {
            targetNodeId: input.nodeId,
            prerequisiteNodeId: trigger.prerequisiteNodeId,
          };
        }
      }
    } else if (!input.finalAnswerCorrect) {
      errorType = 'unknown';
    }

    // 3. The difficulty ladder. After the evidence has landed, because the question is
    //    whether the student has *now* demonstrated enough — not whether they had before.
    const stage = advanceLadder(app, input.nodeId, {
      score: input.score,
      level: input.level,
      attemptId,
    });

    // 4. Tier.
    const tierResult = updateTier(app, input.nodeId, update.state);

    // 5. Spaced repetition.
    const rating = ratingFor(input.score, input.finalAnswerCorrect);
    const sra = rescheduleNode(app, input.nodeId, rating, tierResult.tier, attemptId);

    // 6. XP.
    const xp = awardXp({
      taskKind: input.mode === 'repair' ? 'repair' : input.mode === 'exam' ? 'exam_sim' : 'practice',
      level: input.level,
      masteryBefore: update.previousComposite,
      masteryAfter: update.state.composite,
      tasksOnNodeToday: tasksOnNodeToday(app, input.nodeId),
    });
    const levelBefore = currentLevel(app);
    const levelState = grantXp(app, xp.amount, 'attempt', attemptId, xp.rationale.summary);

    // §45: anything that would have interrupted a focus session is written into the session and
    // replayed in the debrief instead. Held here rather than in the HTTP layer, so a level-up
    // cannot reach the screen mid-session by a route that forgot to check — and held rather than
    // suppressed, so protecting the session never costs the student information.
    noteDuringFocus(app, announcements(app.now, xp.amount, levelBefore, levelState, tierResult, stage, repairOpened));

    return ok({
      attemptId,
      masteryBefore: update.previousComposite,
      masteryAfter: update.state.composite,
      masteryApplied: update.applied,
      tier: tierResult.tier,
      tierChanged: tierResult.changed,
      nextReviewInDays: sra,
      errorType,
      repairOpened,
      repairEscalation,
      stage,
      xpAwarded: xp.amount,
      level: levelState,
      explanation: update.applied
        ? update.rationale.summary
        : `Not applied: ${update.rationale.summary}`,
    });
  });
}

// --- supporting operations ---------------------------------------------------

function correctnessOf(score: number, correct: boolean): string {
  if (correct && score >= 0.99) return 'correct';
  if (score <= 0.01) return 'incorrect';
  return correct ? 'correct' : 'partial';
}

/** Map a 0..1 score onto an FSRS rating. */
function ratingFor(score: number, correct: boolean): SraRating {
  if (!correct || score < 0.5) return 'again';
  if (score < 0.75) return 'hard';
  if (score < 0.95) return 'good';
  return 'easy';
}

export function graphFacts(app: AtlasApp, nodeId: NodeId) {
  const prerequisites = new Set(transitivePrerequisites(app, nodeId));
  const mastery = new Map<NodeId, number>();
  for (const row of app.store.repo('mastery').findAll()) {
    mastery.set(String(row.node_id) as NodeId, num(row.composite));
  }
  return { prerequisites, mastery };
}

export function prerequisitesOf(app: AtlasApp, nodeId: NodeId): NodeId[] {
  return app.store
    .repo('kg_edge')
    .findOrThrow({ to_node_id: nodeId, kind: 'prerequisite_of' })
    .map((e) => String(e.from_node_id) as NodeId);
}

function transitivePrerequisites(app: AtlasApp, nodeId: NodeId): NodeId[] {
  const out: NodeId[] = [];
  const seen = new Set<string>([nodeId]);
  const stack = [...prerequisitesOf(app, nodeId)];
  while (stack.length) {
    const n = stack.pop()!;
    if (seen.has(n)) continue;
    seen.add(n);
    out.push(n);
    stack.push(...prerequisitesOf(app, n));
  }
  return out;
}

function evidenceMap(app: AtlasApp): Map<NodeId, number> {
  const map = new Map<NodeId, number>();
  for (const row of app.store.repo('mastery').findAll()) {
    map.set(String(row.node_id) as NodeId, num(row.effective_evidence));
  }
  return map;
}

function recentErrors(app: AtlasApp, nodeId: NodeId) {
  return app.store
    .repo('error_record')
    .findOrThrow({ node_id: nodeId }, { orderBy: { column: 'created_at', direction: 'desc' }, limit: 30 })
    .map((row) => ({
      nodeId: String(row.node_id) as NodeId,
      errorType: String(row.error_type) as never,
      severity: String(row.severity) as never,
      at: String(row.created_at) as IsoInstant,
      prerequisiteNodeId: (row.prerequisite_node_id as string | null) as NodeId | null,
    }));
}

function openRepairTargets(app: AtlasApp): Set<NodeId> {
  return new Set(
    app.store
      .repo('repair_plan')
      .findOrThrow([{ column: 'state', op: 'in', value: ['open', 'active', 'retesting'] }])
      .map((r) => String(r.target_node_id) as NodeId),
  );
}

function bumpErrorPattern(app: AtlasApp, nodeId: NodeId, errorType: string, now: IsoInstant): void {
  const ctx = systemContext(now);
  const repo = app.store.repo('error_pattern');
  const existing = repo.findOne({ node_id: nodeId, error_type: errorType });
  if (existing) {
    repo.update(ctx, String(existing.id), {
      occurrences: num(existing.occurrences) + 1,
      last_seen: now,
      resolved_at: null,
    } as never);
  } else {
    repo.insert(ctx, {
      node_id: nodeId,
      error_type: errorType,
      occurrences: 1,
      first_seen: now,
      last_seen: now,
    } as never);
  }
}

function openRepairPlan(
  app: AtlasApp,
  target: NodeId,
  prerequisite: NodeId,
  depth: number,
): Result<string, AtlasError> {
  const ctx = systemContext(app.now);
  const label = (id: NodeId): string =>
    String(app.store.repo('kg_node').findById(id)?.label ?? 'that topic');

  const plan = buildRepairPlan(target, prerequisite, depth, {
    target: label(target),
    prerequisite: label(prerequisite),
  });

  const row = app.store.repo('repair_plan').insert(ctx, {
    target_node_id: target,
    prerequisite_node_id: prerequisite,
    depth,
    state: 'open',
  } as never);
  if (isErr(row)) return row;

  for (const step of plan.steps) {
    const task = app.store.repo('study_task').insert(ctx, {
      node_id: step.nodeId,
      course_id: app.store.repo('kg_node').findById(step.nodeId)?.course_id ?? null,
      repair_plan_id: row.value.id,
      kind: 'repair',
      title: step.title,
      objective: step.objective,
      definition_of_done: step.definitionOfDone,
      est_minutes: step.estMinutes,
      tier: 'S',
      state: 'planned',
      rationale_json: JSON.stringify(plan.rationale),
    } as never);

    app.store.repo('repair_step').insert(ctx, {
      repair_plan_id: row.value.id,
      ord: step.ord,
      kind: step.kind,
      node_id: step.nodeId,
      task_id: isErr(task) ? null : task.value.id,
      state: 'planned',
    } as never);
  }

  app.store.db.run(
    `INSERT INTO ai_decision (id, decision_kind, entity_kind, entity_id, before_json, after_json,
       reason, evidence_json, model, confidence, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      'repair_plan_opened',
      'kg_node',
      target,
      null,
      JSON.stringify({ prerequisiteNodeId: prerequisite, depth }),
      plan.rationale.summary,
      '[]',
      null,
      null,
      app.now,
    ],
  );

  return ok(String(row.value.id));
}

export function updateTier(
  app: AtlasApp,
  nodeId: NodeId,
  mastery: MasteryState,
): { tier: Tier; changed: boolean } {
  const node = app.store.repo('kg_node').findById(nodeId);
  const previous = app.store.repo('tier_assignment').findOne({ node_id: nodeId });
  const previousTier = previous ? (String(previous.tier) as Tier) : null;

  const nextExam = nearestExam(app, node?.course_id ? String(node.course_id) : null);
  const { state: sra } = loadSraItem(app.store, nodeId);
  const soon = instant(epochMs(app.now) + 3 * 86_400_000);

  const assessment = assessTier(
    {
      nodeId,
      composite: mastery.composite,
      effectiveEvidence: mastery.totalEffectiveEvidence,
      examRelevance: num(node?.exam_relevance, 0.5),
      examAt: nextExam,
      retrievabilitySoon: currentRetrievability(sra, soon),
      errorRate: recentErrorRate(app, nodeId),
      prerequisiteCentrality: centrality(app, nodeId),
      difficulty: num(node?.difficulty, 0.5),
      compositeBefore: compositeDaysAgo(app, nodeId, 14),
      previousTier,
    },
    app.now,
  );

  const ctx = systemContext(app.now);
  app.store.repo('tier_assignment').upsertBy(ctx, 'node_id', nodeId, {
    tier: assessment.tier,
    score: assessment.score,
    factors_json: JSON.stringify(assessment.factors),
    computed_at: app.now,
  } as never);

  if (assessment.changed) {
    app.store.db.run(
      `INSERT INTO tier_history (id, node_id, from_tier, to_tier, score, factors_json, changed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        crypto.randomUUID(),
        nodeId,
        previousTier,
        assessment.tier,
        assessment.score,
        JSON.stringify(assessment.factors),
        app.now,
      ],
    );
  }

  return { tier: assessment.tier, changed: assessment.changed };
}

export function nearestExam(app: AtlasApp, courseId: string | null): IsoInstant | null {
  const rows = courseId
    ? app.store.repo('assessment').findOrThrow({ course_id: courseId })
    : app.store.repo('assessment').findAll();

  const upcoming = rows
    .map((r) => (r.scheduled_at ? String(r.scheduled_at) : null))
    .filter((d): d is string => d !== null && d >= app.now)
    .sort();
  return (upcoming[0] as IsoInstant | undefined) ?? null;
}

function recentErrorRate(app: AtlasApp, nodeId: NodeId): number {
  const attempts = app.store
    .repo('attempt')
    .findOrThrow({ node_id: nodeId }, { orderBy: { column: 'submitted_at', direction: 'desc' }, limit: 20 });
  if (attempts.length === 0) return 0;
  const wrong = attempts.filter((a) => String(a.correctness) !== 'correct').length;
  return wrong / attempts.length;
}

function centrality(app: AtlasApp, nodeId: NodeId): number {
  const dependents = app.store.repo('kg_edge').count({ from_node_id: nodeId, kind: 'prerequisite_of' });
  const total = Math.max(1, app.store.repo('kg_node').count());
  return Math.min(1, dependents / Math.max(1, Math.sqrt(total)));
}

function compositeDaysAgo(app: AtlasApp, nodeId: NodeId, days: number): number | null {
  const cutoff = instant(epochMs(app.now) - days * 86_400_000);
  const rows = app.store.db.all<{ composite: number }>(
    `SELECT composite FROM mastery_snapshot
      WHERE node_id = ? AND created_at <= ? ORDER BY created_at DESC LIMIT 1`,
    [nodeId, cutoff],
  );
  return rows[0] ? Number(rows[0].composite) : null;
}

export function rescheduleNode(
  app: AtlasApp,
  nodeId: NodeId,
  rating: SraRating,
  tier: Tier,
  attemptId: string | null,
): number | null {
  const ctx = systemContext(app.now);
  const node = app.store.repo('kg_node').findById(nodeId);
  const examAt = nearestExam(app, node?.course_id ? String(node.course_id) : null);
  const { id, state } = loadSraItem(app.store, nodeId);

  const schedule = sraReview(state, rating, app.now, {
    tier,
    examAt,
    examRelevant: num(node?.exam_relevance, 0.5) > 0.2,
  });

  const values = {
    node_id: nodeId,
    kind: 'topic',
    stability: schedule.next.stability,
    difficulty: schedule.next.difficulty,
    reps: schedule.next.reps,
    lapses: schedule.next.lapses,
    state: schedule.next.state,
    due_at: schedule.next.dueAt,
    last_reviewed_at: schedule.next.lastReviewedAt,
    interval_days: schedule.next.intervalDays,
    target_retention: schedule.targetRetention,
  };

  const saved = id
    ? app.store.repo('sra_item').update(ctx, id, values as never)
    : app.store.repo('sra_item').insert(ctx, values as never);
  if (isErr(saved)) return null;

  app.store.db.run(
    `INSERT INTO sra_review (id, sra_item_id, attempt_id, rating, reviewed_at, elapsed_days,
       scheduled_days, retrievability_before, stability_before, stability_after, state_before, state_after)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      String(saved.value.id),
      attemptId,
      rating,
      app.now,
      0,
      schedule.intervalDays,
      schedule.retrievabilityAtReview,
      state.stability,
      schedule.next.stability,
      state.state,
      schedule.next.state,
    ],
  );

  return schedule.intervalDays;
}

function tasksOnNodeToday(app: AtlasApp, nodeId: NodeId): number {
  const start = `${app.today}T00:00:00.000Z`;
  return app.store.repo('attempt').count([
    { column: 'node_id', op: 'eq', value: nodeId },
    { column: 'submitted_at', op: 'gte', value: start },
  ]);
}

export function grantXp(
  app: AtlasApp,
  amount: number,
  reasonKind: string,
  reasonId: string | null,
  description: string,
): number {
  app.store.db.run(
    `INSERT INTO xp_ledger (id, amount, reason_kind, reason_id, multiplier, description, awarded_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [crypto.randomUUID(), amount, reasonKind, reasonId, 1, description, app.now],
  );

  const total = app.store.db.pluck<number>('SELECT COALESCE(SUM(amount), 0) AS t FROM xp_ledger') ?? 0;
  const level = levelFor(total);

  const existing = app.store.db.get<{ id: string }>('SELECT id FROM level_state LIMIT 1');
  if (existing) {
    app.store.db.run(
      `UPDATE level_state SET level = ?, xp_total = ?, xp_into_level = ?, xp_to_next = ?, title = ?, updated_at = ? WHERE id = ?`,
      [level.level, level.xpTotal, level.xpIntoLevel, level.xpToNext, level.title, app.now, existing.id],
    );
  } else {
    app.store.db.run(
      `INSERT INTO level_state (id, level, xp_total, xp_into_level, xp_to_next, title, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [crypto.randomUUID(), level.level, level.xpTotal, level.xpIntoLevel, level.xpToNext, level.title, app.now],
    );
  }
  return level.level;
}

/**
 * What this attempt would have announced.
 *
 * Only things a student would actually want to look up from: XP is always worth a line, but a
 * tier that did not change and a ladder that held are not news, and a debrief padded with
 * non-events is one nobody reads.
 */
function announcements(
  at: IsoInstant,
  xp: number,
  levelBefore: number,
  levelAfter: number,
  tier: { tier: string; changed: boolean },
  stage: { moved: string; stage: string; reason: string },
  repairOpened: { targetNodeId: NodeId; prerequisiteNodeId: NodeId } | null,
): HeldItem[] {
  const out: HeldItem[] = [];
  if (xp > 0) out.push({ kind: 'xp', text: `+${xp} XP`, at });
  if (levelAfter > levelBefore) out.push({ kind: 'level', text: `Level ${levelAfter}`, at });
  if (tier.changed) out.push({ kind: 'tier', text: `Now tier ${tier.tier}`, at });
  if (stage.moved !== 'held') {
    out.push({ kind: 'stage', text: `Difficulty ${stage.moved} to ${stage.stage} — ${stage.reason}`, at });
  }
  if (repairOpened) {
    out.push({ kind: 'repair', text: 'A repair was opened on a prerequisite underneath this', at });
  }
  return out;
}

/** The level before this attempt paid out, so a level-up can be recognised as one. */
function currentLevel(app: AtlasApp): number {
  return num(app.store.db.pluck<number>('SELECT level FROM level_state LIMIT 1'), 1);
}
