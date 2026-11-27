import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { ensureProfile, createInstitution, createTerm, createCourse, addTopic } from './setup.ts';
import { practiceView, tagMistake, startMixedSet } from './practice.ts';
import { runwayView } from './runway.ts';

let app: AtlasApp;
let courseId: string;
let nodes: string[];
let now = '2026-11-10T09:00:00.000Z';

const question = (nodeId: string, prompt: string, extra: Record<string, unknown> = {}): string => {
  const row = app.store.repo('question').insert(
    { actor: 'system', now: app.now },
    { course_id: courseId, node_id: nodeId, kind: 'multi_step', level: 'intermediate', prompt, answer_key: 'the answer', est_minutes: 6, generated_by: 'ai', content_hash: prompt, retired: 0, ...extra } as never,
  );
  if (isErr(row)) throw new Error(row.error.message);
  return String(row.value.id);
};

const attempt = (questionId: string, nodeId: string, score: number, at: string, response: string | null = 'my working'): string => {
  const row = app.store.repo('attempt').insert(
    { actor: 'student', now: app.now },
    { question_id: questionId, node_id: nodeId, mode: 'practice', started_at: at, submitted_at: at, response_text: response, correctness: score >= 1 ? 'correct' : score > 0 ? 'partial' : 'incorrect', score, max_score: 1, graded_by: 'ai' } as never,
  );
  if (isErr(row)) throw new Error(row.error.message);
  return String(row.value.id);
};

beforeEach(() => {
  now = '2026-11-10T09:00:00.000Z';
  const clock: Clock = { now: () => instant(now), timeZone: () => 'UTC', today: () => calendarDate(now.slice(0, 10)) };
  const opened = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock, registry: new ProviderRegistry(0) });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;
  ensureProfile(app, { displayName: 'Test Student', timeZone: 'UTC', dailyCapacityMin: 240, prepMinutes: 45, bufferMinutes: 10 });
  const inst = createInstitution(app, { name: 'Test University' });
  if (isErr(inst)) throw new Error(inst.error.message);
  const term = createTerm(app, inst.value, { name: 'Fall', kind: 'fall', startsOn: calendarDate('2026-09-21'), endsOn: calendarDate('2027-01-15'), week1StartsOn: calendarDate('2026-09-21') });
  if (isErr(term)) throw new Error(term.error.message);
  const course = createCourse(app, term.value, { title: 'Linear Algebra I', code: 'MAT 2061', priorityWeight: 1 });
  if (isErr(course)) throw new Error(course.error.message);
  courseId = course.value;
  nodes = ['Systems of equations', 'Matrix algebra', 'Determinants'].map((title, i) => {
    const t = addTopic(app, courseId, { title, weekNo: i + 1, description: undefined });
    if (isErr(t)) throw new Error(t.error.message);
    return String(t.value.nodeId);
  });
});

afterEach(() => app?.close());

describe('the mistakes notebook', () => {
  it('keeps a missed answer open until the question, or its variant, is answered well later', () => {
    const q = question(nodes[0]!, 'Solve the system x + y = 2, x - y = 0.');
    const missed = attempt(q, nodes[0]!, 0.2, '2026-11-08T10:00:00.000Z');
    attempt(question(nodes[1]!, 'Compute AB for the given A and B.'), nodes[1]!, 1, '2026-11-08T10:05:00.000Z');

    let view = practiceView(app);
    expect(view.mistakes.map((m) => m.attemptId)).toEqual([missed]);
    expect(view).toMatchObject({ open: 1, fixed: 0, byCause: { untagged: 1 } });

    expect(tagMistake(app, missed, { cause: 'strategy' }).ok).toBe(true);
    expect(practiceView(app).byCause).toEqual({ strategy: 1 });
    expect(tagMistake(app, missed, { cause: 'not-a-cause' }).ok).toBe(false);

    // A variant written for it, waiting; then answered well: the mistake is put right.
    const variant = question(nodes[0]!, 'Solve the system 2x + y = 5, x - y = 1.', { rubric_json: JSON.stringify({ variantOf: q }) });
    expect(practiceView(app).mistakes[0]?.variantWaiting).toBe(true);
    attempt(variant, nodes[0]!, 0.9, '2026-11-09T10:00:00.000Z');
    view = practiceView(app);
    expect(view).toMatchObject({ open: 0, fixed: 1 });
    expect(view.mistakes[0]).toMatchObject({ status: 'fixed', variantWaiting: false });
  });

  it('calls a blank answer blank, and leaves a true/false block out', () => {
    const q = question(nodes[0]!, 'State the rank theorem.');
    attempt(q, nodes[0]!, 0, '2026-11-08T10:00:00.000Z', null);
    attempt(question(nodes[0]!, 'True or false? 5 statements.', { kind: 'true_false' }), nodes[0]!, 0.2, '2026-11-08T10:00:00.000Z');
    const view = practiceView(app);
    expect(view.mistakes).toHaveLength(1);
    expect(view.mistakes[0]?.response).toBeNull();
    expect(view.byCause).toEqual({ blank: 1 });
  });
});

describe('a mixed set', () => {
  it('asks open mistakes first, mixes topics, and says nothing of the topic while it is sat', () => {
    const missedQ = question(nodes[0]!, 'Solve the system x + y = 2, x - y = 0.');
    attempt(missedQ, nodes[0]!, 0, '2026-11-07T10:00:00.000Z');
    for (const [i, node] of nodes.entries()) {
      question(node, `Fresh question A on topic ${i}`);
      question(node, `Fresh question B on topic ${i}`);
      question(node, `Fresh question C on topic ${i}`);
    }
    // Missed a moment ago: not asked again today.
    const justMissed = question(nodes[1]!, 'Find the inverse of the given matrix.');
    attempt(justMissed, nodes[1]!, 0, '2026-11-10T08:30:00.000Z');

    const started = startMixedSet(app, { courseId, count: 5 });
    if (isErr(started)) throw new Error(started.error.message);
    const paper = started.value;
    expect(paper.title).toBe('Mixed practice — MAT 2061');
    expect(paper.questions).toHaveLength(5);
    expect(paper.questions.map((q) => q.questionId)).toContain(missedQ);
    expect(paper.questions.map((q) => q.questionId)).not.toContain(justMissed);
    expect(new Set(paper.questions.map((q) => q.topic))).toEqual(new Set(['Mixed practice — which method is it?']));
    // No more than two from one topic, and no two neighbours from the same one.
    const order = paper.questions.map((q) => String(q.nodeId));
    for (const node of nodes) expect(order.filter((n) => n === node).length).toBeLessThanOrEqual(2);
    for (let i = 1; i < order.length; i++) expect(order[i]).not.toBe(order[i - 1]);
  });

  it('says so when there is nothing to mix', () => {
    const started = startMixedSet(app, { courseId, count: 5 });
    expect(started.ok).toBe(false);
  });
});

describe('the runway', () => {
  it('shows each taught week, and starts with the earliest one not learned', () => {
    const view = runwayView(app);
    const course = view.courses.find((c) => c.courseId === courseId)!;
    expect(course.weeks.map((w) => w.state)).toEqual(['untouched', 'untouched', 'untouched']);
    expect(course.next).toMatchObject({ kind: 'start', nodeId: nodes[0] });
    expect(view.steps[0]).toMatchObject({ kind: 'start', nodeId: nodes[0] });

    app.store.repo('study_gate').insert({ actor: 'student', now: app.now }, { node_id: nodes[0], state: 'learned', score_pct: 80 } as never);
    const after = runwayView(app).courses.find((c) => c.courseId === courseId)!;
    expect(after.weeks[0]?.state).toBe('learned');
    expect(after.next).toMatchObject({ kind: 'start', nodeId: nodes[1] });
    expect(after.minutesNeeded).toBeLessThan(course.minutesNeeded);
  });
});
