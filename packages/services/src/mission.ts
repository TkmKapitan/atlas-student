/**
 * Daily mission and dashboard.
 *
 * This is where the whole system has to answer the six questions from §63 in one screen:
 * where am I, what must I do today, what am I weak at, what exam is coming, why is the system
 * asking me to do this, and am I actually improving.
 */

import {
  ok,
  isErr,
  epochMs,
  instant,
  toCalendarDate,
  calendarDate,
  addDays,
  type Result,
  type AtlasError,
  type NodeId,
  type CourseId,
  type Tier,
  type IsoInstant,
  type CalendarDate,
} from '@atlas/contracts';
import { systemContext, studentContext } from '@atlas/store';
import {
  buildDailyMission,
  computeAcademicState,
  computeReadiness,
  currentRetrievability,
  decideCarry,
  isDue,
  suspendedTargets,
  type Candidate,
  type TopicProgress,
  type TermWindow,
  blockingCounts,
  readyToLearn,
} from '@atlas/kernel';
import type { AtlasApp } from './app.ts';
import { loadGraph } from './graph.ts';
import { loadMastery, loadSraItem, sraStateOf, nearestExam } from './learning.ts';
import { activeTerm } from './setup.ts';
import { classPace } from './pace.ts';
import { dayCapacity } from './travel.ts';
import { measureCompletion, paceCalibration } from './focus.ts';
import { num, parseJson, txResult, groupBy } from './util.ts';

const DAY_MS = 86_400_000;

// --- academic state ----------------------------------------------------------

export function academicState(app: AtlasApp) {
  const term = activeTerm(app);
  if (!term) return null;

  const window: TermWindow = {
    startsOn: calendarDate(term.startsOn),
    endsOn: calendarDate(term.endsOn),
    week1StartsOn: calendarDate(term.week1StartsOn),
  };

  const links = app.store.repo('node_topic_link').findAll();
  const nodeByTopic = new Map(links.map((l) => [String(l.topic_id), String(l.node_id) as NodeId]));

  const topics: TopicProgress[] = app.store.repo('syllabus_topic').findAll().map((row) => {
    const nodeId = nodeByTopic.get(String(row.id));
    const mastery = nodeId ? app.store.repo('mastery').findOne({ node_id: nodeId }) : undefined;
    return {
      topicId: String(row.id),
      weekNo: row.week_no === null ? null : Number(row.week_no),
      composite: num(mastery?.composite),
      hasEvidence: num(mastery?.evidence_count) > 0,
    };
  });

  const holidays = app.store
    .repo('academic_calendar_event')
    .findOrThrow([{ column: 'kind', op: 'in', value: ['holiday', 'break'] }])
    .map((row) => ({
      start: toCalendarDate(String(row.starts_at) as IsoInstant, app.clock.timeZone()),
      end: toCalendarDate(
        String(row.ends_at ?? row.starts_at) as IsoInstant,
        app.clock.timeZone(),
      ),
    }));

  return computeAcademicState(window, app.today, topics, holidays);
}

// --- candidates --------------------------------------------------------------

/**
 * Assemble everything the student could usefully do today.
 *
 * Four sources, in the order the planner cares about: open repair steps, due reviews, unfinished
 * work from previous days, and new learning driven by tier.
 */
function collectCandidates(app: AtlasApp): Candidate[] {
  const now = app.now;
  const today = app.today;
  const out: Candidate[] = [];

  // Every estimate below was made up by this system, and until focus sessions started measuring
  // them nothing ever checked one. A student who reliably takes half again as long has been
  // handed an impossible day, every day, and then told they underachieved — a failure of the
  // planner presented to them as a failure of theirs. The factor is 1 until there is enough
  // evidence to move it (§60), so this is a no-op on a fresh install.
  const pace = paceCalibration(app).factor;
  const estimate = (minutes: number): number => Math.max(1, Math.round(minutes * pace));

  const nodes = app.store.repo('kg_node').findAll();
  const nodeById = new Map(nodes.map((n) => [String(n.id), n]));
  const tiers = new Map(
    app.store.repo('tier_assignment').findAll().map((t) => [String(t.node_id), String(t.tier) as Tier]),
  );
  const courses = new Map(app.store.repo('course').findAll().map((c) => [String(c.id), c]));

  const maxEcts = Math.max(
    1,
    ...[...courses.values()].map((c) => num(c.ects, 1) * num(c.priority_weight, 1)),
  );

  const courseWeightOf = (courseId: string | null): number => {
    if (!courseId) return 0.3;
    const c = courses.get(courseId);
    if (!c) return 0.3;
    return Math.min(1, (num(c.ects, 1) * num(c.priority_weight, 1)) / maxEcts);
  };

  // Memoised per course, not per candidate. `nearestExam` reads the whole assessment table
  // each call, and this is called once per open task *and* once per topic — seventy topics
  // across five courses meant sixty-five identical scans of the same five rows. The answer
  // cannot change inside one plan, so asking again was never anything but repetition.
  const examCache = new Map<string | null, IsoInstant | null>();
  const examOf = (courseId: string | null): IsoInstant | null => {
    if (!examCache.has(courseId)) examCache.set(courseId, nearestExam(app, courseId));
    return examCache.get(courseId) ?? null;
  };

  // Transitive, and computed once for the whole plan. Counting only direct dependents valued
  // a topic that unblocks one dead end exactly as highly as one that unblocks a node with ten
  // waiting behind it — in the engine whose entire job is deciding what to study first.
  const graph = loadGraph(app);
  const blocking = blockingCounts(graph);
  const blockingOf = (nodeId: NodeId): number => Math.min(1, (blocking.get(nodeId) ?? 0) / 6);

  // Which topics can actually be started. Without this the planner happily proposes learning
  // something whose prerequisites are unmet, which is not an ordering mistake but an impossible
  // instruction: the student sits down to a topic that will not make sense yet. Repairs, which
  // run first, are what handles a broken foundation (§22) — new learning waits for it.
  const reachable = new Set(readyToLearn(graph).map((r) => String(r.nodeId)));
  const masteryOf = new Map(graph.nodes.map((n) => [String(n.id), n.mastery]));

  // One read of the mastery table rather than one per topic. The rows were already being
  // fetched wholesale by the graph load a few lines up; fetching them again node by node was
  // the same table read seventy more times.
  const masteryRows = new Map(
    app.store.repo('mastery').findAll().map((row) => [String(row.node_id), row]),
  );

  // Read once, like the mastery rows above. Called for every open task and every topic.
  const sraRows = new Map(
    app.store.repo('sra_item').findAll().map((row) => [String(row.node_id), row]),
  );

  const retentionRiskOf = (nodeId: NodeId): number =>
    1 - currentRetrievability(sraStateOf(sraRows.get(nodeId)), instant(epochMs(now) + 3 * DAY_MS));

  // How far each course has really got: the class's week by the student's notes, or the
  // catalogue's week in a course they take no notes in — and one lecture ahead, to prepare for
  // it. No new topic beyond that is proposed: "learn Cramer's rule" in week 3 of a course that
  // teaches it in week 14 is not a plan, it is the syllabus in the wrong order.
  const reach = new Map<string, number>();
  for (const p of classPace(app)) {
    const w = Math.max(p.classWeek ?? 0, p.nextTopic?.weekNo ?? 0);
    if (w > 0) reach.set(p.courseId, w);
  }
  const weekOfNode = new Map<string, number>();
  const topicWeeks = new Map(
    app.store.repo('syllabus_topic').findAll().filter((t) => t.week_no !== null).map((t) => [String(t.id), num(t.week_no)]),
  );
  for (const link of app.store.repo('node_topic_link').findAll()) {
    const w = topicWeeks.get(String(link.topic_id));
    if (w !== undefined) weekOfNode.set(String(link.node_id), w);
  }
  const ahead = (nodeId: string | null, courseId: string | null): boolean => {
    if (!nodeId || !courseId) return false;
    const w = weekOfNode.get(nodeId);
    const r = reach.get(courseId);
    return w !== undefined && r !== undefined && w > r;
  };

  // 1. Open tasks (repairs, carried-over work, anything previously planned and unfinished).
  // Only live tasks. An overdue row is history: either it was carried into a newer row (which is
  // the live one), or it waits for the student's decision. Reading overdue rows here as well put
  // the ancestor and its copy into the same plan, and every day doubled them.
  const liveTasks = app.store
    .repo('study_task')
    .findOrThrow([{ column: 'state', op: 'in', value: ['planned', 'active'] }]);
  const seenKeys = new Set<string>();
  const openTasks = liveTasks.filter((row) => {
    const key = taskKey(row);
    if (seenKeys.has(key)) return false;
    seenKeys.add(key);
    return true;
  });
  // Topics waiting for a decision are not proposed again behind the student's back.
  const waiting = new Set(
    app.store
      .repo('study_task')
      .findOrThrow([
        { column: 'state', op: 'eq', value: 'overdue' },
        { column: 'carry_count', op: 'gte', value: 5 },
      ])
      .filter((row) => String(row.kind) !== 'review')
      .map((row) => String(row.node_id)),
  );

  for (const row of openTasks) {
    const nodeId = row.node_id ? (String(row.node_id) as NodeId) : null;
    const courseId = row.course_id ? String(row.course_id) : null;
    // A "learn" carried from a plan made before the window existed waits until the class gets there.
    if (String(row.kind) === 'learn' && row.repair_plan_id === null && ahead(nodeId, courseId)) continue;
    const plannedFor = row.planned_for ? String(row.planned_for) : null;
    const daysOverdue =
      plannedFor && plannedFor < today
        ? Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${plannedFor}T00:00:00Z`)) / DAY_MS)
        : 0;

    out.push({
      id: String(row.id),
      kind: String(row.kind) as Candidate['kind'],
      courseId: (courseId as CourseId | null),
      nodeId,
      title: String(row.title),
      objective: String(row.objective),
      definitionOfDone: String(row.definition_of_done),
      estMinutes: estimate(num(row.est_minutes, 15)),
      tier: (String(row.tier ?? (nodeId ? (tiers.get(nodeId) ?? 'C') : 'C')) as Tier),
      examRelevance: nodeId ? num(nodeById.get(nodeId)?.exam_relevance, 0.5) : 0.3,
      examAt: examOf(courseId),
      blockingFactor: nodeId ? blockingOf(nodeId) : 0,
      retentionRisk: nodeId ? retentionRiskOf(nodeId) : 0,
      courseWeight: courseWeightOf(courseId),
      carryCount: num(row.carry_count),
      daysOverdue,
      isRepairStep: row.repair_plan_id !== null,
      ...(row.repair_plan_id !== null
        ? { repairOrd: repairOrdOf(app, String(row.id)) }
        : {}),
    });
  }

  // 2. Due reviews.
  const plannedNodes = new Set([...openTasks.map((t) => String(t.node_id)), ...waiting]);
  for (const [id, item] of sraRows) {
    const nodeId = id as NodeId;
    if (!nodeId || plannedNodes.has(nodeId)) continue;

    // The row is already in hand — looking it up again by node id was the same read twice.
    const state = sraStateOf(item);
    if (!isDue(state, now)) continue;

    const node = nodeById.get(nodeId);
    if (!node) continue;
    const courseId = node.course_id ? String(node.course_id) : null;

    out.push({
      id: `sra:${nodeId}`,
      kind: 'review',
      courseId: courseId as CourseId | null,
      nodeId,
      title: `Review: ${String(node.label)}`,
      objective: `Retrieve ${String(node.label)} from memory without notes`,
      definitionOfDone: 'Answer the recall check honestly and rate your recall',
      estMinutes: estimate(8),
      tier: tiers.get(nodeId) ?? 'C',
      examRelevance: num(node.exam_relevance, 0.5),
      examAt: examOf(courseId),
      blockingFactor: blockingOf(nodeId),
      retentionRisk: retentionRiskOf(nodeId),
      courseWeight: courseWeightOf(courseId),
      carryCount: 0,
      daysOverdue: Math.max(
        0,
        state.dueAt ? Math.floor((epochMs(now) - epochMs(state.dueAt)) / DAY_MS) : 0,
      ),
      isRepairStep: false,
    });
  }

  // 3. New learning for topics with no evidence or weak mastery.
  for (const node of nodes) {
    const nodeId = String(node.id) as NodeId;
    if (plannedNodes.has(nodeId)) continue;
    if (out.some((c) => c.nodeId === nodeId)) continue;

    const mastery = masteryRows.get(nodeId);
    const composite = num(mastery?.composite);
    if (composite >= 0.85) continue; // already solid; SRA will keep it alive

    // Not yet reachable, and not already partly done. Practising something already begun is
    // always allowed — the student may be mid-topic and the graph does not get to overrule
    // that — but starting one whose foundations are missing is an instruction that cannot be
    // followed.
    const started = (masteryOf.get(nodeId) ?? 0) > 0 || num(mastery?.evidence_count) > 0;
    if (!reachable.has(nodeId) && !started) continue;

    const courseId = node.course_id ? String(node.course_id) : null;
    const untouched = num(mastery?.evidence_count) === 0;
    if (untouched && ahead(nodeId, courseId)) continue;

    out.push({
      id: `learn:${nodeId}`,
      kind: untouched ? 'learn' : 'practice',
      courseId: courseId as CourseId | null,
      nodeId,
      title: `${untouched ? 'Learn' : 'Practise'}: ${String(node.label)}`,
      objective: untouched
        ? `Understand ${String(node.label)} well enough to explain it`
        : `Raise ${String(node.label)} to a reliable standard`,
      definitionOfDone: untouched
        ? 'Explain it back in your own words, then solve one problem unaided'
        : 'Solve three problems unaided, at or above your current level',
      estMinutes: estimate(untouched ? 30 : 20),
      tier: tiers.get(nodeId) ?? 'C',
      examRelevance: num(node.exam_relevance, 0.5),
      examAt: examOf(courseId),
      blockingFactor: blockingOf(nodeId),
      retentionRisk: untouched ? 1 : retentionRiskOf(nodeId),
      courseWeight: courseWeightOf(courseId),
      carryCount: 0,
      daysOverdue: 0,
      isRepairStep: false,
    });
  }

  return out;
}

/** One live task per topic, kind and repair plan. */
const taskKey = (row: Record<string, unknown>): string =>
  `${String(row.node_id ?? row.id)}|${String(row.kind)}|${String(row.repair_plan_id ?? '')}`;

function repairOrdOf(app: AtlasApp, taskId: string): number {
  const step = app.store.repo('repair_step').findOne({ task_id: taskId });
  return step ? num(step.ord, 1) : 1;
}

// --- build & persist ---------------------------------------------------------

export interface MissionView {
  readonly date: CalendarDate;
  readonly tasks: readonly {
    id: string;
    taskId: string | null;
    kind: string;
    title: string;
    objective: string;
    definitionOfDone: string;
    estMinutes: number;
    courseId: string | null;
    nodeId: string | null;
    tier: Tier;
    priority: number;
    why: string;
    isRepairStep: boolean;
    carryCount: number;
    state: string;
  }[];
  readonly totalEstMinutes: number;
  readonly capacityMinutes: number;
  readonly completedCount: number;
  readonly completionPct: number;
  readonly deferredCount: number;
  readonly needsDecision: readonly { id: string; title: string; carryCount: number; reason: string }[];
  readonly summary: string;
}

/**
 * Build (or rebuild) today's mission and persist it.
 *
 * Rebuilding is safe and idempotent: unfinished tasks from previous days are carried forward
 * as new rows pointing at their ancestor, so nothing is ever lost and the planner can see how
 * many times something has been avoided (§26).
 */
export function buildMission(app: AtlasApp, force = false): Result<MissionView, AtlasError> {
  return txResult(app.store, () => {
    const today = app.today;
    const ctx = systemContext(app.now);
    const missions = app.store.repo('daily_mission');

    const existing = missions.findOne({ mission_date: today });
    if (existing && !force) {
      const view = readMission(app, String(existing.id));
      // An empty mission is never a legitimate final state: it means the plan was generated
      // before there was anything to plan against (a fresh install, or right after setup).
      // Returning it would leave the student staring at an empty day with work available.
      if (view.tasks.length > 0) return ok(view);
    }

    carryForwardOverdue(app);

    // What today can actually hold, once lectures, the commute and getting ready are out of
    // it (§13, §14). Only ever lower than the profile figure: capacity is a limit on effort as
    // well as on time, and a day with nothing on is not a fifteen-hour study day.
    const day = dayCapacity(app);
    const capacity = day.effectiveMinutes;

    const activePlans = app.store
      .repo('repair_plan')
      .findAll()
      .map((p) => ({ targetNodeId: String(p.target_node_id) as NodeId, state: String(p.state) }));

    const plan = buildDailyMission({
      date: today,
      now: app.now,
      candidates: collectCandidates(app),
      capacityMinutes: capacity,
      suspendedNodes: suspendedTargets(activePlans),
      lastTouchedByCourse: lastTouchedByCourse(app),
    });

    // The student is told why the day is small before they are told what is in it — a shorter
    // plan with no explanation reads as the system losing interest.
    const summary = day.reduced ? `${day.reason} ${plan.rationale.summary}` : plan.rationale.summary;
    const explained = { ...plan.rationale, summary };

    const missionRow = existing
      ? missions.update(ctx, String(existing.id), {
          generated_at: app.now,
          target_outcomes: plan.tasks.length,
          capacity_min: capacity,
          rationale_json: JSON.stringify(explained),
        } as never)
      : missions.insert(ctx, {
          mission_date: today,
          generated_at: app.now,
          state: 'active',
          target_outcomes: plan.tasks.length,
          completed_outcomes: 0,
          completion_pct: 0,
          capacity_min: capacity,
          rationale_json: JSON.stringify(explained),
        } as never);
    if (isErr(missionRow)) return missionRow;
    const missionId = String(missionRow.value.id);

    // Replace the mission's task list; the tasks themselves persist independently.
    for (const link of app.store.repo('mission_task').findOrThrow({ mission_id: missionId })) {
      app.store.db.run('DELETE FROM mission_task WHERE id = ?', [String(link.id)]);
    }

    let ord = 0;
    for (const task of plan.tasks) {
      const taskId = ensureTask(app, task, today);
      if (!taskId) continue;
      app.store.repo('mission_task').insert(ctx, {
        mission_id: missionId,
        task_id: taskId,
        ord: ord++,
        is_carried: task.carryCount > 0 ? 1 : 0,
      } as never);
    }

    return ok(readMission(app, missionId));
  });
}

/** Materialise a planner candidate as a real task row if it is not one already. */
function ensureTask(app: AtlasApp, task: Candidate & { priority: number }, date: CalendarDate): string | null {
  const ctx = systemContext(app.now);
  const repo = app.store.repo('study_task');

  if (!task.id.startsWith('sra:') && !task.id.startsWith('learn:')) {
    repo.update(ctx, task.id, {
      planned_for: date,
      priority_score: task.priority,
      tier: task.tier,
      state: 'planned',
    } as never);
    return task.id;
  }

  const created = repo.insert(ctx, {
    course_id: task.courseId,
    node_id: task.nodeId,
    kind: task.kind,
    title: task.title,
    objective: task.objective,
    definition_of_done: task.definitionOfDone,
    est_minutes: task.estMinutes,
    priority_score: task.priority,
    tier: task.tier,
    state: 'planned',
    planned_for: date,
  } as never);
  return isErr(created) ? null : String(created.value.id);
}

/**
 * Re-emit unfinished work from earlier days.
 *
 * The old row is marked `overdue` and a fresh one is created pointing back at it, so the chain
 * of avoidance is visible rather than being hidden by an ever-growing `planned_for` field.
 */
function carryForwardOverdue(app: AtlasApp): void {
  const ctx = systemContext(app.now);
  const repo = app.store.repo('study_task');
  const today = app.today;

  const stale = repo
    .findOrThrow([
      { column: 'state', op: 'in', value: ['planned', 'active'] },
      { column: 'planned_for', op: 'lt', value: today },
    ])
    // The most-carried copy speaks for its topic; the others are the same task again.
    .sort((a, b) => num(b.carry_count) - num(a.carry_count));

  // What is already live today: a stale copy of one of these is not carried a second time.
  const live = new Set(
    repo
      .findOrThrow([
        { column: 'state', op: 'in', value: ['planned', 'active'] },
        { column: 'planned_for', op: 'gte', value: today },
      ])
      .map(taskKey),
  );

  for (const row of stale) {
    const key = taskKey(row);
    if (live.has(key)) {
      repo.update(ctx, String(row.id), { state: 'cancelled' } as never);
      continue;
    }
    live.add(key);

    // A review is due until it is done: it is carried, never split and never put to a vote.
    const isReview = String(row.kind) === 'review';
    const carryCount = num(row.carry_count) + 1;
    const decision = isReview ? { action: 'carry' as const, reason: 'still due' } : decideCarry(carryCount);

    if (decision.action === 'ask_student') {
      // Deliberately not re-planned: rescheduling it a sixth time behind their back would not
      // be honest. It surfaces in `needsDecision` instead, with its real count.
      repo.update(ctx, String(row.id), { state: 'overdue', carry_count: carryCount } as never);
      continue;
    }
    repo.update(ctx, String(row.id), { state: 'overdue' } as never);

    const estMinutes =
      decision.action === 'split' ? Math.max(10, num(row.est_minutes, 20) / 2) : num(row.est_minutes, 20);

    repo.insert(ctx, {
      course_id: row.course_id,
      node_id: row.node_id,
      repair_plan_id: row.repair_plan_id,
      kind: row.kind,
      title: decision.action === 'split' && !String(row.title).endsWith('(part)') ? `${String(row.title)} (part)` : row.title,
      objective: row.objective,
      definition_of_done: row.definition_of_done,
      est_minutes: estMinutes,
      tier: row.tier,
      state: 'planned',
      planned_for: today,
      carried_from_task_id: row.id,
      carry_count: isReview ? Math.min(carryCount, 4) : carryCount,
      rationale_json: JSON.stringify({ summary: decision.reason }),
    } as never);
  }
}

/**
 * The student's answer to "this was postponed five times": plan it afresh, or drop it.
 * Dropping cancels the task; the topic itself stays in the course and can be studied any day.
 */
export function decideTask(app: AtlasApp, taskId: string, decision: 'again' | 'drop'): Result<true, AtlasError> {
  return txResult(app.store, () => {
    const ctx = studentContext(app.now);
    const repo = app.store.repo('study_task');
    const row = repo.findById(taskId);
    if (!row || String(row.state) !== 'overdue') return ok(true);
    if (decision === 'drop') {
      repo.update(ctx, taskId, { state: 'cancelled' } as never);
    } else {
      repo.update(ctx, taskId, { state: 'planned', planned_for: app.today, carry_count: 0 } as never);
    }
    return ok(true);
  });
}

function lastTouchedByCourse(app: AtlasApp): Map<CourseId, CalendarDate> {
  const out = new Map<CourseId, CalendarDate>();
  const rows = app.store.repo('study_task').findOrThrow({ state: 'done' });
  for (const row of rows) {
    if (!row.course_id || !row.completed_at) continue;
    const date = toCalendarDate(String(row.completed_at) as IsoInstant, app.clock.timeZone());
    const key = String(row.course_id) as CourseId;
    const prev = out.get(key);
    if (!prev || date > prev) out.set(key, date);
  }
  return out;
}

export function readMission(app: AtlasApp, missionId: string): MissionView {
  const mission = app.store.repo('daily_mission').findById(missionId);
  const links = app.store
    .repo('mission_task')
    .findOrThrow({ mission_id: missionId }, { orderBy: { column: 'ord' } });

  const tasks = links
    .map((link) => {
      const task = app.store.repo('study_task').findById(String(link.task_id));
      if (!task) return null;
      const why = parseJson<{ summary?: string } | null>(task.rationale_json, null) ?? {};
      return {
        id: String(task.id),
        taskId: String(task.id),
        kind: String(task.kind),
        title: String(task.title),
        objective: String(task.objective),
        definitionOfDone: String(task.definition_of_done),
        estMinutes: num(task.est_minutes),
        courseId: task.course_id ? String(task.course_id) : null,
        nodeId: task.node_id ? String(task.node_id) : null,
        tier: (String(task.tier ?? 'C') as Tier),
        priority: num(task.priority_score),
        why: why.summary ?? '',
        isRepairStep: task.repair_plan_id !== null,
        carryCount: num(task.carry_count),
        state: String(task.state),
      };
    })
    .filter((t): t is NonNullable<typeof t> => t !== null);

  const completed = tasks.filter((t) => t.state === 'done').length;

  const needsDecision = app.store
    .repo('study_task')
    .findOrThrow([
      { column: 'state', op: 'eq', value: 'overdue' },
      { column: 'carry_count', op: 'gte', value: 5 },
    ])
    .filter((row) => String(row.kind) !== 'review')
    .map((row) => ({
      id: String(row.id),
      title: String(row.title),
      carryCount: num(row.carry_count),
      reason: 'postponed five or more times — reschedule, shrink, or drop it',
    }));

  const rationale = parseJson<{ summary?: string } | null>(mission?.rationale_json, null) ?? {};

  return {
    date: String(mission?.mission_date ?? app.today) as CalendarDate,
    tasks,
    totalEstMinutes: tasks.reduce((a, t) => a + t.estMinutes, 0),
    capacityMinutes: num(mission?.capacity_min, 180),
    completedCount: completed,
    completionPct: tasks.length === 0 ? 0 : Math.round((completed / tasks.length) * 100),
    deferredCount: 0,
    needsDecision,
    summary: rationale.summary ?? '',
  };
}

/**
 * Today's mission, building it if needed.
 *
 * Delegates rather than short-circuiting on an existing row: `buildMission` is the single
 * place that knows an empty plan is not a valid answer, and duplicating that check here is
 * exactly how the two would drift apart.
 */
export function todaysMission(app: AtlasApp): Result<MissionView, AtlasError> {
  return buildMission(app);
}

/** Mark a task done. Completion is an outcome claim, so it also closes repair steps. */
export function completeTask(app: AtlasApp, taskId: string): Result<MissionView, AtlasError> {
  return txResult(app.store, () => {
    const ctx = studentContext(app.now);
    const updated = app.store.repo('study_task').update(ctx, taskId, {
      state: 'done',
      completed_at: app.now,
    } as never);
    if (isErr(updated)) return updated;

    // Only tasks a focus session actually timed get a measurement. Guessing at the rest would
    // put noise into the one number that decides how big every future day is.
    measureCompletion(app, taskId);

    const step = app.store.repo('repair_step').findOne({ task_id: taskId });
    if (step) {
      app.store.repo('repair_step').update(ctx, String(step.id), { state: 'done' } as never);
      closeRepairPlanIfDone(app, String(step.repair_plan_id));
    }

    const mission = app.store.repo('daily_mission').findOne({ mission_date: app.today });
    if (mission) {
      const view = readMission(app, String(mission.id));
      app.store.repo('daily_mission').update(ctx, String(mission.id), {
        completed_outcomes: view.completedCount,
        completion_pct: view.completionPct,
      } as never);
      return ok(view);
    }
    return ok(readMission(app, ''));
  });
}

function closeRepairPlanIfDone(app: AtlasApp, planId: string): void {
  const steps = app.store.repo('repair_step').findOrThrow({ repair_plan_id: planId });
  if (steps.length > 0 && steps.every((s) => String(s.state) === 'done')) {
    app.store.repo('repair_plan').update(systemContext(app.now), planId, {
      state: 'closed',
      closed_at: app.now,
      outcome: 'completed',
    } as never);
  } else {
    app.store.repo('repair_plan').update(systemContext(app.now), planId, {
      state: 'active',
    } as never);
  }
}

// --- readiness ---------------------------------------------------------------

export function readinessFor(app: AtlasApp, assessmentId: string) {
  const assessment = app.store.repo('assessment').findById(assessmentId);
  if (!assessment) return null;

  const courseId = String(assessment.course_id);
  const links = app.store.repo('node_topic_link').findAll();
  const topicIds = new Set(
    app.store.repo('syllabus_topic').findOrThrow({ course_id: courseId }).map((t) => String(t.id)),
  );
  const nodeIds = links
    .filter((l) => topicIds.has(String(l.topic_id)))
    .map((l) => String(l.node_id) as NodeId);

  const topics = nodeIds.map((nodeId) => {
    const mastery = loadMastery(app.store, nodeId);
    const sra = loadSraItem(app.store, nodeId).state;
    const tier = app.store.repo('tier_assignment').findOne({ node_id: nodeId });
    return {
      nodeId,
      weight: 1,
      recall: mastery.dimensions.recall.value,
      understanding: mastery.dimensions.understanding.value,
      application: mastery.dimensions.application.value,
      transfer: mastery.dimensions.transfer.value,
      stability: sra.stability,
      lastReviewedAt: sra.lastReviewedAt,
      hasEvidence: mastery.evidenceCount > 0,
      isCriticalUnmastered: String(tier?.tier ?? '') === 'S',
    };
  });

  const hardAttempts = app.store
    .repo('attempt')
    .findOrThrow({}, { orderBy: { column: 'submitted_at', direction: 'desc' }, limit: 200 })
    .filter((a) => nodeIds.includes(String(a.node_id) as NodeId) && a.submitted_at !== null)
    .map((a) => ({
      level: String(a.mode) === 'exam' ? ('exam' as const) : ('difficult' as const),
      score: num(a.score),
      at: String(a.submitted_at) as IsoInstant,
    }));

  const readiness = computeReadiness({
    topics,
    hardAttempts,
    examAt: assessment.scheduled_at ? (String(assessment.scheduled_at) as IsoInstant) : null,
    now: app.now,
  });

  const labels = new Map(
    app.store.repo('kg_node').findAll().map((n) => [String(n.id), String(n.label)]),
  );

  return {
    assessmentId,
    assessmentTitle: String(assessment.title),
    courseId,
    ...readiness,
    weakest: readiness.weakest.map((w) => ({
      nodeId: w.nodeId,
      label: labels.get(w.nodeId) ?? 'unknown',
      score: w.score,
    })),
    summary: readiness.rationale.summary,
  };
}

// --- dashboard ---------------------------------------------------------------

export function dashboard(app: AtlasApp) {
  const state = academicState(app);
  const mission = todaysMission(app);
  const courses = app.store.repo('course').findAll();
  const level = app.store.db.get<{ level: number; xp_total: number; xp_into_level: number; xp_to_next: number; title: string }>(
    'SELECT level, xp_total, xp_into_level, xp_to_next, title FROM level_state LIMIT 1',
  );

  const tiers = app.store.repo('tier_assignment').findAll();
  const nodeLabels = new Map(
    app.store.repo('kg_node').findAll().map((n) => [String(n.id), { label: String(n.label), courseId: n.course_id ? String(n.course_id) : null }]),
  );

  const critical = tiers
    .filter((t) => String(t.tier) === 'S' || String(t.tier) === 'A')
    .sort((a, b) => num(b.score) - num(a.score))
    .slice(0, 8)
    .map((t) => ({
      nodeId: String(t.node_id),
      label: nodeLabels.get(String(t.node_id))?.label ?? 'unknown',
      courseId: nodeLabels.get(String(t.node_id))?.courseId ?? null,
      tier: String(t.tier) as Tier,
      score: num(t.score),
      reason: topFactor(String(t.factors_json ?? '{}')),
    }));

  // "Quiz 2" twice in a list means nothing without the course it belongs to.
  const courseLabel = new Map(
    app.store.repo('course').findAll().map((c) => [String(c.id), c.code ? String(c.code) : String(c.title)]),
  );

  const upcoming = app.store
    .repo('assessment')
    .findAll()
    .filter((a) => a.scheduled_at !== null && String(a.scheduled_at) >= app.now)
    .sort((a, b) => String(a.scheduled_at).localeCompare(String(b.scheduled_at)))
    .slice(0, 5)
    .map((a) => ({
      id: String(a.id),
      title: String(a.title),
      courseId: String(a.course_id),
      course: courseLabel.get(String(a.course_id)) ?? null,
      scheduledAt: String(a.scheduled_at),
      daysAway: Math.ceil((Date.parse(String(a.scheduled_at)) - epochMs(app.now)) / DAY_MS),
    }));

  const undated = app.store
    .repo('assessment')
    .findOrThrow({ scheduled_at: null })
    .map((a) => ({
      id: String(a.id),
      title: String(a.title),
      courseId: String(a.course_id),
      course: courseLabel.get(String(a.course_id)) ?? null,
    }));

  const dueCount = app.store
    .repo('sra_item')
    .findAll()
    .filter((row) => isDue(sraStateOf(row), app.now)).length;

  const openRepairs = app.store
    .repo('repair_plan')
    .findOrThrow([{ column: 'state', op: 'in', value: ['open', 'active', 'retesting'] }])
    .map((p) => ({
      id: String(p.id),
      targetLabel: nodeLabels.get(String(p.target_node_id))?.label ?? 'unknown',
      prerequisiteLabel: nodeLabels.get(String(p.prerequisite_node_id))?.label ?? 'unknown',
      state: String(p.state),
    }));

  // Improvement over the last fortnight, from real snapshots rather than a vibe.
  const trend = masteryTrend(app, 14);

  return {
    today: app.today,
    academicState: state
      ? {
          currentWeek: state.currentWeek,
          actualProgressWeek: state.actualProgressWeek,
          deltaWeeks: state.deltaWeeks,
          status: state.status,
          coverage: state.coverage,
          weeksRemaining: state.weeksRemaining,
          summary: state.rationale.summary,
        }
      : null,
    mission: mission.ok ? mission.value : null,
    courseCount: courses.length,
    criticalWeaknesses: critical,
    upcomingAssessments: upcoming,
    undatedAssessments: undated,
    reviewsDue: dueCount,
    openRepairs,
    level: level
      ? { level: level.level, xpTotal: level.xp_total, xpIntoLevel: level.xp_into_level, xpToNext: level.xp_to_next, title: level.title }
      : { level: 1, xpTotal: 0, xpIntoLevel: 0, xpToNext: 100, title: 'Novice' },
    trend,
    aiAvailable: false,
    warnings: app.warnings,
  };
}

function topFactor(factorsJson: string): string {
  try {
    const factors = JSON.parse(factorsJson) as Record<string, number>;
    const labels: Record<string, string> = {
      masteryDeficit: 'not yet mastered',
      examPressure: 'exam approaching',
      retentionRisk: 'at risk of being forgotten',
      errorRate: 'repeated errors',
      prerequisiteCentrality: 'other topics depend on it',
      difficulty: 'intrinsically hard',
      negativeTrend: 'performance declining',
    };
    const top = Object.entries(factors).sort((a, b) => b[1] - a[1])[0];
    return top ? (labels[top[0]] ?? top[0]) : '';
  } catch {
    return '';
  }
}

function masteryTrend(app: AtlasApp, days: number): { deltaAvg: number; samples: number } {
  const cutoff = instant(epochMs(app.now) - days * DAY_MS);
  const rows = app.store.db.all<{ delta: number }>(
    'SELECT delta FROM mastery_snapshot WHERE created_at >= ?',
    [cutoff],
  );
  if (rows.length === 0) return { deltaAvg: 0, samples: 0 };
  return {
    deltaAvg: rows.reduce((a, r) => a + Number(r.delta), 0) / rows.length,
    samples: rows.length,
  };
}

export { groupBy, addDays };
