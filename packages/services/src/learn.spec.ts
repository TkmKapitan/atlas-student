import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { ensureProfile, createInstitution, createTerm, createCourse, addTopic } from './setup.ts';
import { standingView, recordGrade } from './grades.ts';
import { recallView, saveRecall, markRecall } from './recall.ts';
import { practiceView, selfMark, phonePractice } from './practice.ts';
import { runwayView } from './runway.ts';
import { createCard, phoneCardPack } from './cards.ts';

let app: AtlasApp;
let courseId: string;
let nodes: string[];
let now = '2026-11-10T09:00:00.000Z';

const insert = (table: string, values: Record<string, unknown>): string => {
  const row = app.store.repo(table as never).insert({ actor: 'student', now: app.now } as never, values as never);
  if (isErr(row)) throw new Error(row.error.message);
  return String((row.value as { id: string }).id);
};

const paper = (title: string, weightPct: number | null): string =>
  insert('assessment', { course_id: courseId, title, kind: 'exam', weight_pct: weightPct, is_date_confirmed: 0 });

const question = (nodeId: string, prompt: string): string =>
  insert('question', { course_id: courseId, node_id: nodeId, kind: 'multi_step', level: 'intermediate', prompt, answer_key: 'the answer', est_minutes: 6, generated_by: 'ai', content_hash: prompt, retired: 0 });

const attempt = (questionId: string, nodeId: string, score: number, at: string): string =>
  insert('attempt', { question_id: questionId, node_id: nodeId, mode: 'practice', started_at: at, submitted_at: at, response_text: 'my working', correctness: score >= 1 ? 'correct' : 'incorrect', score, max_score: 1, graded_by: 'ai' });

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

describe('real marks', () => {
  it('says what the final must be, by arithmetic, once the weights add up', () => {
    const midterm = paper('Midterm', 40);
    paper('Final', 60);
    let standing = standingView(app).courses[0]!;
    expect(standing).toMatchObject({ weightTotal: 100, weightGraded: 0, earned: 0, averagePct: null });

    const recorded = recordGrade(app, midterm, { points: 45, maxPoints: 100 });
    expect(recorded.ok).toBe(true);
    standing = standingView(app).courses[0]!;
    expect(standing).toMatchObject({ weightGraded: 40, weightLeft: 60, earned: 18, averagePct: 45 });
    // 50 overall needs (50 − 18) / 60 = 53.3 in the final; 90 needs 120, which no paper gives.
    expect(standing.needs.find((n) => n.target === 50)).toMatchObject({ needPct: 53.3, state: 'possible' });
    expect(standing.needs.find((n) => n.target === 90)).toMatchObject({ state: 'out_of_reach' });

    // Entered again, it is corrected, not counted twice; cleared, it is gone.
    expect(recordGrade(app, midterm, { points: 9, maxPoints: 10 }).ok).toBe(true);
    expect(standingView(app).courses[0]).toMatchObject({ earned: 36, averagePct: 90 });
    expect(recordGrade(app, midterm, { clear: true }).ok).toBe(true);
    expect(standingView(app).courses[0]).toMatchObject({ weightGraded: 0, earned: 0 });
  });

  it('refuses a mark above the maximum, and does not guess when weights are missing', () => {
    const quiz = paper('Quiz 1', 10);
    paper('Final', null);
    expect(recordGrade(app, quiz, { points: 12, maxPoints: 10 }).ok).toBe(false);
    expect(recordGrade(app, '00000000-0000-4000-8000-000000000000', { points: 5, maxPoints: 10 }).ok).toBe(false);
    const standing = standingView(app).courses[0]!;
    expect(standing.needs.every((n) => n.state === 'unknown')).toBe(true);
    expect(standing.note).toContain('10%');
  });
});

describe('the blank page', () => {
  it('offers a topic once it has rested, keeps a page once, and waits unmarked with no model', async () => {
    // Read two days ago: rested. Read an hour ago: too fresh to be a test of memory.
    now = '2026-11-08T09:30:00.000Z';
    insert('study_session', { node_id: nodes[0]!, course_id: courseId, state: 'done', started_at: '2026-11-08T09:00:00.000Z' });
    now = '2026-11-10T09:00:00.000Z';
    insert('study_session', { node_id: nodes[1]!, course_id: courseId, state: 'reading', started_at: '2026-11-10T08:00:00.000Z' });
    expect(recallView(app).topics.map((t) => t.nodeId)).toEqual([nodes[0]]);

    const ref = '11111111-1111-4111-8111-111111111111';
    const page = { nodeId: nodes[0]!, written: 'A system is consistent when it has at least one solution; row reduce to echelon form.', clientRef: ref };
    const first = saveRecall(app, page, 'phone');
    const second = saveRecall(app, page, 'phone');
    expect(first.ok && second.ok && first.value.id === second.value.id).toBe(true);
    expect(saveRecall(app, { nodeId: nodes[0]!, written: 'too short' }).ok).toBe(false);

    // No provider in the test: it stays, unmarked, and the topic is not offered again today.
    if (!first.ok) throw new Error('not saved');
    expect((await markRecall(app, first.value.id)).ok).toBe(false);
    const view = recallView(app);
    expect(view.recent[0]).toMatchObject({ marked: false, coveredPct: null });
    expect(view.topics).toHaveLength(0);
    expect(runwayView(app).today.recalls).toBe(1);
  });
});

describe('practice on the phone', () => {
  it('carries the open mistakes and a set, and an answer marked there counts once', () => {
    const q1 = question(nodes[0]!, 'Solve the system x + y = 2, x - y = 0.');
    const q2 = question(nodes[1]!, 'Compute AB for the given A and B.');
    attempt(q1, nodes[0]!, 0.1, '2026-11-08T10:00:00.000Z');
    attempt(q2, nodes[1]!, 0.2, '2026-11-10T08:30:00.000Z');

    const pack = phonePractice(app);
    expect(pack.open).toBe(2);
    // The one missed two days ago can be tried again; the one missed this morning cannot yet.
    expect(pack.mistakes.find((m) => m.questionId === q1)?.retry).toBe(true);
    expect(pack.mistakes.find((m) => m.questionId === q2)?.retry).toBe(false);
    expect(pack.sets[0]?.questions.map((q) => q.id)).toContain(q1);
    expect(pack.sets[0]?.questions.every((q) => q.answerKey.length > 0)).toBe(true);

    const mark = { questionId: q1, verdict: 'right', clientRef: '22222222-2222-4222-8222-222222222222' };
    const once = selfMark(app, mark);
    const twice = selfMark(app, mark);
    expect(once.ok && twice.ok && once.value.attemptId === twice.value.attemptId).toBe(true);
    expect(selfMark(app, { ...mark, verdict: 'maybe' }).ok).toBe(false);
    expect(practiceView(app)).toMatchObject({ open: 1, fixed: 1 });
  });
});

describe('cards with a hidden part', () => {
  it('needs no back: the sentence is its own answer, and the pack carries the covered regions', () => {
    const made = createCard(app, { front: 'The determinant of a triangular matrix is {{c::the product of its diagonal}}.' });
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expect(made.value.back).toBe('The determinant of a triangular matrix is the product of its diagonal.');
    expect(createCard(app, { front: 'No hidden part and no back' }).ok).toBe(false);

    const masked = createCard(app, { front: 'What does it conclude?', back: 'the statement', masks: [{ x: 0.1, y: 0.5, w: 0.8, h: 0.2 }] });
    expect(masked.ok).toBe(true);
    const pack = phoneCardPack(app);
    expect(pack.cards.find((c) => c.front === 'What does it conclude?')?.masks).toHaveLength(1);
  });
});
