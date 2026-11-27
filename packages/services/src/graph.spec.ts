/**
 * Knowledge-graph service tests.
 *
 * The engine itself is covered in the kernel; what is checked here is that the graph reaches
 * the places that were quietly making do without it — above all the planner, which asked "how
 * much does this unblock?" and got a count of direct dependents.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, fixedClock, calendarDate, type NodeId } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { ensureProfile, createInstitution, createTerm, createCourse, addTopic, addPrerequisite } from './setup.ts';
import { recordAttempt } from './learning.ts';
import { buildMission } from './mission.ts';
import { loadGraph, graphView, topicRoute } from './graph.ts';

const NOW = instant('2026-10-19T09:00:00.000Z');

let app: AtlasApp;
let courseId: string;
let node: Record<string, NodeId>;

function open(): AtlasApp {
  const opened = AtlasApp.open({
    dbPath: ':memory:',
    skipGuard: true,
    autoBackup: false,
    clock: fixedClock(NOW, 'UTC'),
    registry: new ProviderRegistry(0),
  });
  if (isErr(opened)) throw new Error(opened.error.message);
  return opened.value;
}

/**
 * A course shaped to make the blocking question matter.
 *
 *   gateway -> a -> b -> c        four topics behind it
 *   deadend -> c                  one, already reachable another way
 *   standalone                    nothing before or after
 */
function seed(): void {
  ensureProfile(app, {
    displayName: 'Test Student',
    timeZone: 'UTC',
    dailyCapacityMin: 180,
    prepMinutes: 45,
    bufferMinutes: 10,
  });
  const inst = createInstitution(app, { name: 'Test University' });
  if (isErr(inst)) throw new Error(inst.error.message);
  const term = createTerm(app, inst.value, {
    name: 'Fall 2026',
    kind: 'fall',
    startsOn: calendarDate('2026-09-21'),
    endsOn: calendarDate('2027-01-15'),
    week1StartsOn: calendarDate('2026-09-21'),
  });
  if (isErr(term)) throw new Error(term.error.message);
  const course = createCourse(app, term.value, { title: 'Calculus I', code: 'MATH101', priorityWeight: 1 });
  if (isErr(course)) throw new Error(course.error.message);
  courseId = course.value;

  node = {};
  for (const [i, title] of ['gateway', 'deadend', 'a', 'b', 'c', 'standalone'].entries()) {
    const topic = addTopic(app, courseId, { title, weekNo: i + 1 });
    if (isErr(topic)) throw new Error(topic.error.message);
    node[title] = topic.value.nodeId;
  }

  const link = (prerequisite: string, dependent: string) => {
    const r = addPrerequisite(app, node[dependent]!, node[prerequisite]!);
    if (isErr(r)) throw new Error(r.error.message);
  };
  link('gateway', 'a');
  link('a', 'b');
  link('b', 'c');
  link('deadend', 'c');
}

beforeEach(() => {
  app = open();
  seed();
});

afterEach(() => {
  app?.close();
});

describe('loading the graph', () => {
  it('reads the topics and their prerequisite edges', () => {
    const graph = loadGraph(app, courseId);
    expect(graph.nodes).toHaveLength(6);
    expect(graph.edges).toHaveLength(4);
    // Edges point prerequisite -> dependent, which is what every traversal assumes.
    expect(graph.edges.some((e) => e.from === node.gateway && e.to === node.a)).toBe(true);
  });
});

describe('the map', () => {
  it('places every topic to the right of what it needs', () => {
    const view = graphView(app, courseId);
    const layerOf = new Map(view.nodes.map((n) => [String(n.id), n.layer]));

    expect(layerOf.get(String(node.gateway))!).toBeLessThan(layerOf.get(String(node.a))!);
    expect(layerOf.get(String(node.b))!).toBeLessThan(layerOf.get(String(node.c))!);
  });

  it('says what can be started now and what is behind it', () => {
    const view = graphView(app, courseId);
    const byId = new Map(view.nodes.map((n) => [String(n.id), n]));

    expect(byId.get(String(node.gateway))!.state).toBe('ready');
    expect(byId.get(String(node.c))!.state).toBe('untouched');
    expect(view.ready.map((r) => r.label)).toContain('gateway');
    expect(view.ready.map((r) => r.label)).not.toContain('c');
  });

  it('puts the topic that opens the most road at the top of "start here"', () => {
    const view = graphView(app, courseId);
    expect(view.ready[0]!.label).toBe('gateway');
    expect(view.ready[0]!.unblocks).toBe(3);
  });

  it('names the standalone topics without calling them an error', () => {
    const view = graphView(app, courseId);
    expect(view.isolated.map(String)).toEqual([String(node.standalone)]);
    expect(view.note).toMatch(/stand alone/i);
    expect(view.cycles).toEqual([]);
  });

  it('says plainly when a course has no prerequisite structure at all', () => {
    // Not an error, but the planner's ordering is then arbitrary and repairs have nothing to
    // walk back through — worth saying rather than leaving the student to wonder.
    const bare = createCourse(app, null, { title: 'Unstructured', priorityWeight: 1 });
    if (isErr(bare)) throw new Error(bare.error.message);
    for (const title of ['one', 'two', 'three']) addTopic(app, bare.value, { title, weekNo: 1 });

    expect(graphView(app, bare.value).note).toMatch(/No prerequisites are recorded/i);
  });

  it('marks an edge met once its prerequisite is done', () => {
    const edgeMet = () => graphView(app, courseId).edges.find((e) => e.from === node.gateway)!.met;

    // One correct answer is not mastery: the reliability gate caps a single piece of evidence,
    // and the composite is a mean across six dimensions, so answering one of them well is not
    // enough either. Both of those hold here rather than being worked around.
    answer(node.gateway!, 1, 'understanding');
    expect(edgeMet()).toBe(false);

    for (let i = 0; i < 8; i++) {
      for (const dimension of DIMENSIONS) answer(node.gateway!, 1, dimension);
    }
    expect(edgeMet()).toBe(true);
  });
});

describe('the route to a topic', () => {
  it('is ordered, and ends at the topic asked about', () => {
    const route = topicRoute(app, String(node.c));
    if (isErr(route)) throw new Error(route.error.message);

    // Depth first, and where two steps are interchangeable to the graph the one that unblocks
    // more of the course comes first — they are not interchangeable to the student.
    expect(route.value.route.map((r) => r.label)).toEqual(['gateway', 'deadend', 'a', 'b', 'c']);
    expect(route.value.blockers.map((b) => b.label)).toEqual(['b', 'deadend', 'a', 'gateway']);
    expect(route.value.summary).toMatch(/in the way/i);
  });

  it('says a reachable topic is reachable, and what it opens', () => {
    const route = topicRoute(app, String(node.gateway));
    if (isErr(route)) throw new Error(route.error.message);

    expect(route.value.blockers).toEqual([]);
    expect(route.value.unblocks.map((u) => u.label)).toEqual(['a', 'b', 'c']);
    expect(route.value.summary).toMatch(/Ready to start now/i);
  });

  it('refuses a topic that does not exist', () => {
    expect(isErr(topicRoute(app, '00000000-0000-0000-0000-000000000000'))).toBe(true);
  });
});

describe('what the planner does with it', () => {
  it('ranks a gateway above a dead end that has the same number of direct dependents', () => {
    // The defect this closes. `gateway` and `deadend` each have exactly one direct dependent;
    // one of them clears the road to three more topics and the other does not, and the planner
    // was told those two facts were identical.
    const mission = buildMission(app);
    if (isErr(mission)) throw new Error(mission.error.message);

    const ordinal = (label: string) => mission.value.tasks.findIndex((t) => t.title.includes(label));
    const gateway = ordinal('gateway');
    const deadend = ordinal('deadend');

    expect(gateway).toBeGreaterThanOrEqual(0);
    if (deadend >= 0) expect(gateway).toBeLessThan(deadend);
  });

  it('does not tell the student to start a topic whose foundations are missing', () => {
    // Caught by a live run: the planner offered "Learn: Continuity" above "Learn: Limits", with
    // Limits unmastered and directly in front of it. That is not a bad ordering, it is an
    // instruction that cannot be followed — the topic will not make sense yet.
    const mission = buildMission(app);
    if (isErr(mission)) throw new Error(mission.error.message);

    const titles = mission.value.tasks.map((t) => t.title);
    expect(titles.some((t) => t.includes('gateway'))).toBe(true);
    expect(titles.some((t) => t.includes('c'))).toBe(false);
  });

  it('still offers a topic already begun, even if the graph would call it blocked', () => {
    // The student may be mid-topic, and the graph does not get to overrule that.
    answer(node.c!, 0.5, 'understanding');

    const mission = buildMission(app, true);
    if (isErr(mission)) throw new Error(mission.error.message);
    expect(mission.value.tasks.some((t) => t.title.includes('c'))).toBe(true);
  });

  it('still plans a day for a course with no prerequisites at all', () => {
    const bare = createCourse(app, null, { title: 'Unstructured', priorityWeight: 1 });
    if (isErr(bare)) throw new Error(bare.error.message);
    for (const title of ['one', 'two']) addTopic(app, bare.value, { title, weekNo: 1 });

    const mission = buildMission(app);
    expect(isErr(mission)).toBe(false);
  });
});

const DIMENSIONS = ['recall', 'understanding', 'application', 'problem_solving', 'transfer', 'retention'] as const;

/** A correct answer, through the same road every other attempt takes. */
function answer(nodeId: NodeId, score: number, dimension: (typeof DIMENSIONS)[number]): void {
  const r = recordAttempt(app, {
    nodeId,
    mode: 'practice',
    level: 'intermediate',
    dimension,
    score,
    finalAnswerCorrect: score >= 0.999,
    durationMs: 60_000,
    expectedMs: 60_000,
    confidence: 0.9,
  });
  if (isErr(r)) throw new Error(r.error.message);
}
