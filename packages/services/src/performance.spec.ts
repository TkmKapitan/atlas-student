/**
 * Performance budgets on a full term of data.
 *
 * These are not micro-benchmarks. They exist because the read paths have grown by accretion —
 * the mission build now also consults the knowledge graph, the travel engine and the pace
 * calibration, and each of those was added on its own merits without anyone measuring what the
 * combination costs. A student with five courses and a semester of history is the case that
 * matters, and nothing had ever run against one.
 *
 * The assertions are on **query count** first and wall-clock second. Query count is the durable
 * measurement: it does not vary with the machine, it does not go green because CI got a faster
 * runner, and it catches the specific regression these paths are prone to — an N+1 that a
 * profiler on a small fixture would never show. The time budgets are deliberately loose, there
 * to catch an order-of-magnitude mistake rather than to police a few milliseconds.
 *
 * When one of these fails, the number in it is not the thing to change first.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { isErr, instant, calendarDate, type IsoInstant, type Clock, type NodeId } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import {
  ensureProfile,
  createInstitution,
  createTerm,
  createCourse,
  addTopic,
  addPrerequisite,
  addAssessment,
  addLocation,
  addClassMeeting,
} from './setup.ts';
import { recordAttempt } from './learning.ts';
import { buildMission, dashboard, todaysMission } from './mission.ts';
import { dayView, weekAhead, setHome } from './travel.ts';
import { graphView } from './graph.ts';

/** Five courses, a fourteen-week syllabus each, and a term of attempts behind it. */
const COURSES = 5;
const TOPICS_PER_COURSE = 14;
const ATTEMPTS = 400;

const START = instant('2026-11-10T08:00:00.000Z'); // a Tuesday, mid-term

let app: AtlasApp;
const nodeIds: NodeId[] = [];

const fixedClock = (at: IsoInstant): Clock => ({
  now: () => at,
  timeZone: () => 'UTC',
  today: () => calendarDate(at.slice(0, 10)),
});

/** A tiny deterministic generator, so the fixture is the same on every machine. */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

beforeAll(() => {
  const opened = AtlasApp.open({
    dbPath: ':memory:',
    skipGuard: true,
    autoBackup: false,
    clock: fixedClock(START),
    registry: new ProviderRegistry(0),
  });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;

  ensureProfile(app, {
    displayName: 'Full Term',
    timeZone: 'UTC',
    dailyCapacityMin: 240,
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

  const main = addLocation(app, inst.value, { name: 'Main', latitude: 41.03, longitude: 29.03 });
  if (isErr(main)) throw new Error(main.error.message);
  const annexe = addLocation(app, inst.value, { name: 'Annexe', latitude: 41.05, longitude: 29.05 });
  if (isErr(annexe)) throw new Error(annexe.error.message);
  setHome(app, {
    label: 'Home',
    address: null,
    latitude: 41.0,
    longitude: 29.0,
    mode: 'transit',
  });

  for (let c = 0; c < COURSES; c++) {
    const course = createCourse(app, term.value, {
      title: `Course ${c + 1}`,
      ects: 5 + (c % 3),
      priorityWeight: 1,
    });
    if (isErr(course)) throw new Error(course.error.message);

    // A chain of prerequisites per course, which is the shape a real syllabus has and the shape
    // the graph traversal is slowest on.
    let previous: NodeId | null = null;
    for (let t = 0; t < TOPICS_PER_COURSE; t++) {
      const topic = addTopic(app, course.value, { title: `Topic ${c + 1}.${t + 1}`, weekNo: t + 1 });
      if (isErr(topic)) throw new Error(topic.error.message);
      nodeIds.push(topic.value.nodeId);
      if (previous) addPrerequisite(app, topic.value.nodeId, previous);
      previous = topic.value.nodeId;
    }

    addAssessment(app, course.value, {
      title: `Final ${c + 1}`,
      kind: 'final',
      weightPct: 50,
      scheduledAt: instant('2027-01-10T09:00:00.000Z'),
      durationMin: 120,
    });

    // Two classes a week each, one of them across campus.
    addClassMeeting(app, course.value, {
      kind: 'lecture',
      weekday: (c % 5) + 1,
      startMinute: 9 * 60 + c * 30,
      endMinute: 11 * 60 + c * 30,
      locationId: main.value,
      startsOn: null,
      endsOn: null,
    });
    addClassMeeting(app, course.value, {
      kind: 'lab',
      weekday: ((c + 2) % 5) + 1,
      startMinute: 14 * 60,
      endMinute: 16 * 60,
      locationId: c % 2 === 0 ? annexe.value : main.value,
      startsOn: null,
      endsOn: null,
    });
  }

  const random = seeded(7);
  const dimensions = ['recall', 'understanding', 'application', 'problem_solving'] as const;
  for (let i = 0; i < ATTEMPTS; i++) {
    const nodeId = nodeIds[Math.floor(random() * nodeIds.length)]!;
    recordAttempt(app, {
      nodeId,
      mode: 'practice',
      level: 'intermediate',
      dimension: dimensions[Math.floor(random() * dimensions.length)]!,
      score: random(),
      finalAnswerCorrect: random() > 0.4,
      durationMs: 60_000,
      expectedMs: 60_000,
      confidence: 0.8,
    });
  }
});

afterAll(() => {
  app?.close();
});

/** Run something and report what it cost, in the two units that matter. */
function cost(fn: () => unknown, label = ''): { queries: number; ms: number } {
  app.store.db.resetQueryCount();
  const started = performance.now();
  fn();
  const out = { queries: app.store.db.queryCount, ms: performance.now() - started };
  if (process.env.ATLAS_PERF_REPORT) console.log(`    PERF ${label.padEnd(22)} ${String(out.queries).padStart(6)} queries  ${out.ms.toFixed(1).padStart(8)} ms`);
  return out;
}

describe('the fixture is actually a full term', () => {
  it('has the data these budgets are about', () => {
    expect(nodeIds).toHaveLength(COURSES * TOPICS_PER_COURSE);
    expect(app.store.repo('attempt').count({})).toBe(ATTEMPTS);
    expect(app.store.repo('class_meeting').count({})).toBe(COURSES * 2);
    expect(app.store.repo('mastery').count({})).toBeGreaterThan(50);
  });
});

describe('building the day', () => {
  it('builds a mission without a query per topic', () => {
    // The build consults the knowledge graph, the travel engine and the pace calibration, each
    // added separately and none of them measured against the others. A budget proportional to
    // the syllabus is the thing to avoid: 70 topics must not mean 70 round trips per engine.
    const first = cost(() => buildMission(app, true), 'buildMission');

    // 198 queries and ~36 ms on the fixture above. The headroom is for a slower machine and a
    // slightly bigger term, not for another engine's worth of round trips.
    expect(first.queries).toBeLessThan(400);
    expect(first.ms).toBeLessThan(2000);
  });

  it('reads back a built mission far more cheaply than it built one', () => {
    buildMission(app, true);
    const read = cost(() => todaysMission(app), 'todaysMission');

    // 13 queries. Reading a plan that exists should be nothing like building one.
    expect(read.queries).toBeLessThan(40);
    expect(read.ms).toBeLessThan(300);
  });

  it('answers the dashboard in one screen-worth of work', () => {
    const view = cost(() => dashboard(app), 'dashboard');
    // 96 queries.
    expect(view.queries).toBeLessThan(220);
    expect(view.ms).toBeLessThan(1000);
  });
});

describe('travel', () => {
  it('shapes one day cheaply enough to be called from the planner', () => {
    // `buildMission` calls this on every build, so its cost is the planner's cost too.
    const day = cost(() => dayView(app), 'dayView');
    // 11 queries, and it must stay that shape: a query per commitment or per location would
    // turn a five-course Tuesday into a per-lecture round trip inside the planner.
    expect(day.queries).toBeLessThan(40);
    expect(day.ms).toBeLessThan(300);
  });

  it('does not pay for the whole week seven times over', () => {
    const one = cost(() => dayView(app), 'dayView(again)');
    const week = cost(() => weekAhead(app), 'weekAhead');

    // Seven days cost roughly seven days. The assertion is that nothing quadratic crept in.
    expect(week.queries).toBeLessThan(one.queries * 9);
    expect(week.ms).toBeLessThan(1000);
  });
});

describe('the knowledge graph', () => {
  it('lays out seventy topics without a query per edge', () => {
    const view = cost(() => graphView(app), 'graphView');
    // 73 queries for 70 topics and 65 edges — close to a constant number of table reads plus
    // the per-node label lookups, which is the shape it should keep.
    expect(view.queries).toBeLessThan(200);
    expect(view.ms).toBeLessThan(600);
  });
});

describe('recording an attempt', () => {
  it('stays cheap on a term of history', () => {
    // This runs while the student is waiting, which none of the others do.
    const attempt = cost(() =>
      recordAttempt(app, {
        nodeId: nodeIds[0]!,
        mode: 'practice',
        level: 'intermediate',
        dimension: 'understanding',
        score: 0.8,
        finalAnswerCorrect: true,
        durationMs: 60_000,
        expectedMs: 60_000,
        confidence: 0.9,
      }),
      'recordAttempt',
    );

    // 123 queries. Higher than it looks it should be, because one attempt moves mastery, tier,
    // the schedule, the ladder, XP and possibly a repair — each in the same transaction. Worth
    // a budget because it is the only one of these the student waits on.
    expect(attempt.queries).toBeLessThan(220);
    expect(attempt.ms).toBeLessThan(400);
  });
});
