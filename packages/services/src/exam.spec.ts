/**
 * Exam simulation tests.
 *
 * The thing being protected throughout is that the percentage means something. Most of these
 * cases are the ways it stops meaning something: a clock the client controls, an answer key
 * that reaches the browser mid-paper, a question nobody marked counted as a zero, a paper that
 * quietly re-asks what was practised yesterday.
 *
 * They run with no AI provider by default (§58), because a student without a local model still
 * has to be able to sit a paper and get an honest number out of it.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  isErr,
  instant,
  calendarDate,
  type NodeId,
  type IsoInstant,
  type Clock,
  type QuestionLevel,
  type QuestionKind,
} from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { systemContext } from '@atlas/store';
import { ensureProfile, createInstitution, createTerm, createCourse, addTopic } from './setup.ts';
import { startExam, answerQuestion, submitExam, markAnswer, examSession, listExams, abandonExam, analyse } from './exam.ts';

const START = instant('2026-10-19T09:00:00.000Z');

/** A clock the test can wind forward, so the server-side deadline can actually be reached. */
function movableClock(from: IsoInstant): Clock & { advanceMinutes(n: number): void } {
  let at = Date.parse(from);
  return {
    now: () => instant(at),
    timeZone: () => 'UTC',
    today: () => calendarDate(new Date(at).toISOString().slice(0, 10)),
    advanceMinutes(n: number) {
      at += n * 60_000;
    },
  };
}

let app: AtlasApp;
let clock: ReturnType<typeof movableClock>;
let courseId: string;
let nodes: NodeId[];

function open(): AtlasApp {
  clock = movableClock(START);
  const opened = AtlasApp.open({
    dbPath: ':memory:',
    skipGuard: true,
    autoBackup: false,
    clock,
    // No provider: the student without a local model is the default subject, not an edge case.
    registry: new ProviderRegistry(0),
  });
  if (isErr(opened)) throw new Error(opened.error.message);
  return opened.value;
}

function seedCourse(): { courseId: string; nodes: NodeId[] } {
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

  const created: NodeId[] = [];
  for (const [i, title] of ['Limits', 'Derivatives', 'Integrals'].entries()) {
    const topic = addTopic(app, course.value, { title, weekNo: i + 1 });
    if (isErr(topic)) throw new Error(topic.error.message);
    created.push(topic.value.nodeId);
  }
  return { courseId: course.value, nodes: created };
}

interface SeedQuestion {
  readonly kind?: QuestionKind;
  readonly level?: QuestionLevel;
  readonly prompt?: string;
  readonly answerKey?: string;
  readonly options?: readonly { text: string; correct: boolean }[];
}

/** Put a question in the bank directly — questions arrive from generation, import, or by hand. */
function addQuestion(nodeId: NodeId, n: number, over: SeedQuestion = {}): string {
  const ctx = systemContext(app.now);
  const row = app.store.repo('question').insert(ctx, {
    course_id: courseId,
    node_id: nodeId,
    kind: over.kind ?? 'mcq',
    level: over.level ?? 'intermediate',
    prompt: over.prompt ?? `Question ${n} about this topic?`,
    answer_key: over.answerKey ?? 'the right answer',
    expected_steps_json: JSON.stringify(['step one', 'step two']),
    est_minutes: 5,
    generated_by: 'test',
    content_hash: `hash-${nodeId}-${n}-${over.level ?? 'intermediate'}`,
    retired: 0,
  } as never);
  if (isErr(row)) throw new Error(row.error.message);
  const questionId = String(row.value.id);

  const options = over.options ?? [
    { text: 'right', correct: true },
    { text: 'wrong', correct: false },
    { text: 'also wrong', correct: false },
  ];
  if ((over.kind ?? 'mcq') === 'mcq') {
    for (const [ord, option] of options.entries()) {
      app.store.repo('question_option').insert(ctx, {
        question_id: questionId,
        ord,
        text: option.text,
        is_correct: option.correct ? 1 : 0,
      } as never);
    }
  }
  return questionId;
}

/** Enough questions at every level the blueprint might ask for. */
function fillBank(perLevel = 3): void {
  const levels: QuestionLevel[] = ['basic', 'intermediate', 'difficult', 'very_difficult', 'exam'];
  let n = 0;
  for (const nodeId of nodes) {
    for (const level of levels) {
      for (let i = 0; i < perLevel; i++) addQuestion(nodeId, n++, { level });
    }
  }
}

/**
 * A second course with a single topic.
 *
 * The three-topic course above is right for testing the shape of a paper, and wrong for testing
 * marking: a one-question paper built across three topics lands wherever the allocation puts it,
 * not where the test seeded its question.
 */
function soloCourse(): NodeId {
  const term = app.store.repo('academic_term').findAll()[0]!;
  const course = createCourse(app, String(term.id), { title: 'Solo', code: 'SOLO', priorityWeight: 1 });
  if (isErr(course)) throw new Error(course.error.message);
  const topic = addTopic(app, course.value, { title: 'Only Topic', weekNo: 1 });
  if (isErr(topic)) throw new Error(topic.error.message);
  courseId = course.value;
  return topic.value.nodeId;
}

const start = (over: Partial<Parameters<typeof startExam>[1]> = {}) =>
  startExam(app, { courseId, mode: 'simulation', questionCount: 6, durationMin: 60, ...over });

const correctOptionFor = (questionId: string): string =>
  String(app.store.repo('question_option').findOne({ question_id: questionId, is_correct: 1 })!.id);

beforeEach(() => {
  app = open();
  const seeded = seedCourse();
  courseId = seeded.courseId;
  nodes = seeded.nodes;
});

afterEach(() => {
  app?.close();
});

describe('starting a paper', () => {
  it('refuses when the bank has nothing to build one from', async () => {
    const started = await start();
    expect(isErr(started)).toBe(true);
    if (isErr(started)) expect(started.error.message).toMatch(/no questions in the bank/i);
  });

  it('builds a paper of the requested length when the bank can supply it', async () => {
    fillBank();
    const started = await start({ questionCount: 6 });
    if (isErr(started)) throw new Error(started.error.message);

    expect(started.value.questions).toHaveLength(6);
    expect(started.value.state).toBe('in_progress');
    expect(started.value.questions.map((q) => q.ord)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('never asks the same question twice on one paper', async () => {
    fillBank(1);
    const started = await start({ questionCount: 10 });
    if (isErr(started)) throw new Error(started.error.message);

    const ids = started.value.questions.map((q) => q.questionId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('says so when the bank could only fill part of the paper', async () => {
    // A short paper is still worth sitting, but a score over six questions when ten were
    // planned covers less of the syllabus than the real exam will — and that changes what the
    // number means.
    for (const nodeId of nodes) addQuestion(nodeId, 1, { level: 'intermediate' });

    const started = await start({ questionCount: 12 });
    if (isErr(started)) throw new Error(started.error.message);

    expect(started.value.questions.length).toBeLessThan(12);
    expect(started.value.note).toMatch(/could only fill/i);
  });

  it('marks a substituted question at what it is actually worth', async () => {
    // Caught by a live run. A slot planned as a four-mark exam question, filled from the bank
    // with a basic one, was still awarding four marks — so a paper that had quietly got easier
    // was worth exactly as much, which inflates the number the whole mode exists to keep honest.
    const solo = soloCourse();
    addQuestion(solo, 1, { level: 'basic' });
    addQuestion(solo, 2, { level: 'basic' });

    const started = await start({ mode: 'hardcore', questionCount: 2, durationMin: 60 });
    if (isErr(started)) throw new Error(started.error.message);

    // Hardcore plans nothing below `intermediate`, so both slots must have been substituted
    // down — and a basic question is worth one mark, not the three or four the plan asked for.
    expect(started.value.questions.every((q) => q.points === 1)).toBe(true);
    expect(started.value.totalPoints).toBe(2);
    expect(started.value.note).toMatch(/neighbouring difficulty/i);
  });

  it('allows one paper at a time per course', async () => {
    fillBank();
    const first = await start();
    if (isErr(first)) throw new Error(first.error.message);

    const second = await start();
    expect(isErr(second)).toBe(true);
    if (isErr(second)) expect(second.error.kind).toBe('conflict');
  });

  it('prefers a question the student has never seen', async () => {
    fillBank(1);
    const first = await start({ questionCount: 3 });
    if (isErr(first)) throw new Error(first.error.message);
    const seen = new Set(first.value.questions.map((q) => q.questionId));

    for (const question of first.value.questions) {
      answerQuestion(app, first.value.id, { ord: question.ord, responseOptionId: correctOptionFor(question.questionId) });
    }
    await submitExam(app, first.value.id);

    // A fresh set exists, so a rebuilt paper should reach for it rather than re-asking.
    let n = 500;
    for (const nodeId of nodes) addQuestion(nodeId, n++, { level: 'intermediate' });

    const second = await start({ questionCount: 3 });
    if (isErr(second)) throw new Error(second.error.message);

    const reused = second.value.questions.filter((q) => seen.has(q.questionId));
    expect(reused).toHaveLength(0);
  });
});

describe('the answer key stays on the server', () => {
  it('sends no answers while the paper is live', async () => {
    fillBank();
    const started = await start();
    if (isErr(started)) throw new Error(started.error.message);

    for (const question of started.value.questions) {
      expect(question.answerKey).toBeNull();
      expect(question.expectedSteps).toEqual([]);
      expect(question.score).toBeNull();
    }
    // Options are sent, obviously — but never which one is right.
    expect(JSON.stringify(started.value.questions)).not.toContain('isCorrect');
  });

  it('reveals the marking scheme once the paper is handed in', async () => {
    fillBank();
    const started = await start();
    if (isErr(started)) throw new Error(started.error.message);

    const result = await submitExam(app, started.value.id);
    if (isErr(result)) throw new Error(result.error.message);

    expect(result.value.questions[0]!.answerKey).not.toBeNull();
    expect(result.value.questions[0]!.expectedSteps.length).toBeGreaterThan(0);
  });
});

describe('the clock belongs to the server', () => {
  it('refuses an answer after time is up', async () => {
    // A timer the browser owns is a timer the browser can pause. The deadline is recomputed
    // from the stored start time on every write.
    fillBank();
    const started = await start({ durationMin: 30 });
    if (isErr(started)) throw new Error(started.error.message);

    clock.advanceMinutes(31);

    const late = answerQuestion(app, started.value.id, { ord: 1, responseText: 'too late' });
    expect(isErr(late)).toBe(true);
    if (isErr(late)) expect(late.error.message).toMatch(/time is up/i);
  });

  it('counts down from the stored start, not from when the page loaded', async () => {
    fillBank();
    const started = await start({ durationMin: 60 });
    if (isErr(started)) throw new Error(started.error.message);
    expect(started.value.secondsRemaining).toBe(3600);

    clock.advanceMinutes(20);
    expect(examSession(app, started.value.id)!.secondsRemaining).toBe(2400);
  });

  it('leaves practice untimed', async () => {
    fillBank();
    const started = await start({ mode: 'practice', durationMin: 30 });
    if (isErr(started)) throw new Error(started.error.message);

    expect(started.value.rules.timed).toBe(false);
    expect(started.value.deadlineAt).toBeNull();

    clock.advanceMinutes(500);
    expect(isErr(answerQuestion(app, started.value.id, { ord: 1, responseText: 'still fine' }))).toBe(false);
  });
});

describe('restrictions are configuration, not a code path', () => {
  it('lets a simulation go back to an earlier question', async () => {
    fillBank();
    const started = await start({ mode: 'simulation' });
    if (isErr(started)) throw new Error(started.error.message);

    answerQuestion(app, started.value.id, { ord: 1, responseText: 'first go' });
    const again = answerQuestion(app, started.value.id, { ord: 1, responseText: 'changed my mind' });
    expect(isErr(again)).toBe(false);
  });

  it('does not let hardcore go back, and enforces it on the server', async () => {
    // Hiding the button is not enforcement. The habit this mode builds is deciding and
    // committing, and the rule has to hold whatever the client does.
    fillBank();
    const started = await start({ mode: 'hardcore' });
    if (isErr(started)) throw new Error(started.error.message);
    expect(started.value.rules.allowNavigation).toBe(false);

    answerQuestion(app, started.value.id, { ord: 1, responseText: 'committed' });
    const again = answerQuestion(app, started.value.id, { ord: 1, responseText: 'actually no' });
    expect(isErr(again)).toBe(true);
    if (isErr(again)) expect(again.error.message).toMatch(/going back/i);
  });

  it('refuses flagging where the mode forbids it', async () => {
    fillBank();
    const started = await start({ mode: 'hardcore' });
    if (isErr(started)) throw new Error(started.error.message);

    const flagged = answerQuestion(app, started.value.id, { ord: 1, flagged: true });
    expect(isErr(flagged)).toBe(true);
  });
});

describe('answers survive the session', () => {
  it('keeps an answer as soon as it is given', async () => {
    // Ninety minutes of work must not depend on the paper being finished.
    fillBank();
    const started = await start();
    if (isErr(started)) throw new Error(started.error.message);

    answerQuestion(app, started.value.id, { ord: 2, responseText: 'my working', timeSpentMs: 120_000 });

    const reread = examSession(app, started.value.id)!;
    expect(reread.questions[1]!.responseText).toBe('my working');
    expect(reread.questions[1]!.answered).toBe(true);
    expect(reread.answeredCount).toBe(1);
  });
});

describe('marking', () => {
  it('marks multiple choice without a model', async () => {
    fillBank();
    const started = await start({ questionCount: 4 });
    if (isErr(started)) throw new Error(started.error.message);

    const questions = started.value.questions;
    answerQuestion(app, started.value.id, {
      ord: questions[0]!.ord,
      responseOptionId: correctOptionFor(questions[0]!.questionId),
    });
    answerQuestion(app, started.value.id, {
      ord: questions[1]!.ord,
      responseOptionId: questions[1]!.options.find((o) => o.text === 'wrong')!.id,
    });

    const result = await submitExam(app, started.value.id);
    if (isErr(result)) throw new Error(result.error.message);

    expect(result.value.questions[0]!.score).toBe(1);
    expect(result.value.questions[1]!.score).toBe(0);
  });

  it('marks a number with a tolerance rather than by string equality', async () => {
    addQuestion(soloCourse(), 1, { kind: 'numeric', level: 'intermediate', answerKey: '3.14159' });
    const started = await start({ questionCount: 1 });
    if (isErr(started)) throw new Error(started.error.message);

    answerQuestion(app, started.value.id, { ord: 1, responseText: '3.1415900001' });
    const result = await submitExam(app, started.value.id);
    if (isErr(result)) throw new Error(result.error.message);

    expect(result.value.questions[0]!.score).toBe(1);
  });

  it('scores a blank at zero, because leaving it blank was a decision', async () => {
    fillBank();
    const started = await start({ questionCount: 3 });
    if (isErr(started)) throw new Error(started.error.message);

    const result = await submitExam(app, started.value.id);
    if (isErr(result)) throw new Error(result.error.message);

    expect(result.value.questions.every((q) => q.score === 0)).toBe(true);
    expect(result.value.pct).toBe(0);
    expect(result.value.unmarked).toBe(0);
  });

  it('leaves an answer nobody can mark unmarked, and out of the percentage', async () => {
    // The failure that would do the most damage: counting "nobody marked this" as "you got
    // this wrong" turns a missing model into a failing grade.
    const solo = soloCourse();
    addQuestion(solo, 1, { kind: 'mcq', level: 'intermediate' });
    addQuestion(solo, 2, { kind: 'proof', level: 'intermediate', answerKey: 'a full proof' });

    const started = await start({ questionCount: 2 });
    if (isErr(started)) throw new Error(started.error.message);

    const mcq = started.value.questions.find((q) => q.kind === 'mcq')!;
    const proof = started.value.questions.find((q) => q.kind === 'proof')!;
    answerQuestion(app, started.value.id, { ord: mcq.ord, responseOptionId: correctOptionFor(mcq.questionId) });
    answerQuestion(app, started.value.id, { ord: proof.ord, responseText: 'Suppose n is even. Then...' });

    const result = await submitExam(app, started.value.id);
    if (isErr(result)) throw new Error(result.error.message);

    expect(result.value.unmarked).toBe(1);
    // 100% over the one question that could be marked, not 50% over both.
    expect(result.value.pct).toBe(1);
    expect(result.value.outOf).toBeLessThan(result.value.totalPoints);
  });

  it('lets the student mark what the machine could not, and updates the score', async () => {
    addQuestion(soloCourse(), 1, { kind: 'proof', level: 'intermediate', answerKey: 'a full proof' });
    const started = await start({ questionCount: 1 });
    if (isErr(started)) throw new Error(started.error.message);

    answerQuestion(app, started.value.id, { ord: 1, responseText: 'my attempt at the proof' });
    const submitted = await submitExam(app, started.value.id);
    if (isErr(submitted)) throw new Error(submitted.error.message);
    expect(submitted.value.pct).toBeNull();

    const marked = markAnswer(app, started.value.id, 1, 0.5);
    if (isErr(marked)) throw new Error(marked.error.message);

    expect(marked.value.pct).toBe(0.5);
    expect(marked.value.unmarked).toBe(0);
    expect(marked.value.questions[0]!.gradedBy).toBe('student');
  });

  it('refuses a mark outside nought to one', async () => {
    addQuestion(soloCourse(), 1, { kind: 'proof', level: 'intermediate' });
    const started = await start({ questionCount: 1 });
    if (isErr(started)) throw new Error(started.error.message);
    answerQuestion(app, started.value.id, { ord: 1, responseText: 'something' });
    await submitExam(app, started.value.id);

    expect(isErr(markAnswer(app, started.value.id, 1, 4))).toBe(true);
    expect(isErr(markAnswer(app, started.value.id, 1, -1))).toBe(true);
  });

  it('refuses to mark a paper that has not been handed in', async () => {
    fillBank();
    const started = await start();
    if (isErr(started)) throw new Error(started.error.message);
    expect(isErr(markAnswer(app, started.value.id, 1, 1))).toBe(true);
  });
});

describe('marks reach the student model by the ordinary road', () => {
  it('records an attempt per marked question, tagged to the paper', async () => {
    // An exam is stronger evidence than practice, not a different kind of it. A private route
    // into mastery is how two subsystems start disagreeing about what is known.
    fillBank();
    const started = await start({ questionCount: 4 });
    if (isErr(started)) throw new Error(started.error.message);

    for (const question of started.value.questions) {
      answerQuestion(app, started.value.id, {
        ord: question.ord,
        responseOptionId: correctOptionFor(question.questionId),
      });
    }
    await submitExam(app, started.value.id);

    const attempts = app.store.repo('attempt').findOrThrow({ exam_session_id: started.value.id });
    expect(attempts).toHaveLength(4);
    expect(attempts.every((a) => String(a.mode) === 'exam')).toBe(true);

    const mastery = app.store.repo('mastery').findOne({ node_id: started.value.questions[0]!.nodeId });
    expect(mastery).toBeTruthy();
  });

  it('does not feed an unmarked answer into mastery', async () => {
    addQuestion(soloCourse(), 1, { kind: 'proof', level: 'intermediate' });
    const started = await start({ questionCount: 1 });
    if (isErr(started)) throw new Error(started.error.message);

    answerQuestion(app, started.value.id, { ord: 1, responseText: 'unmarkable without a model' });
    await submitExam(app, started.value.id);

    expect(app.store.repo('attempt').findOrThrow({ exam_session_id: started.value.id })).toHaveLength(0);
  });
});

describe('what the paper says afterwards', () => {
  it('breaks the marks down by topic', async () => {
    fillBank();
    const started = await start({ questionCount: 6 });
    if (isErr(started)) throw new Error(started.error.message);

    for (const question of started.value.questions) {
      const wrong = question.options.find((o) => o.text !== 'right')!.id;
      const right = correctOptionFor(question.questionId);
      // Everything on the first topic wrong, everything else right.
      answerQuestion(app, started.value.id, {
        ord: question.ord,
        responseOptionId: question.nodeId === nodes[0] ? wrong : right,
      });
    }

    const result = await submitExam(app, started.value.id);
    if (isErr(result)) throw new Error(result.error.message);

    const limits = result.value.analysis.topics.find((t) => t.label === 'Limits');
    expect(limits?.pct).toBe(0);
    expect(result.value.analysis.weakest[0]!.label).toBe('Limits');
  });

  it('calls a run of blanks at the end a pacing problem, not a knowledge one', async () => {
    // The distinction a student most often gets wrong about themselves. Revising harder is the
    // wrong response to running out of time.
    fillBank();
    const started = await start({ questionCount: 6 });
    if (isErr(started)) throw new Error(started.error.message);

    for (const question of started.value.questions.slice(0, 3)) {
      answerQuestion(app, started.value.id, {
        ord: question.ord,
        responseOptionId: correctOptionFor(question.questionId),
      });
    }

    const result = await submitExam(app, started.value.id);
    if (isErr(result)) throw new Error(result.error.message);

    expect(result.value.analysis.time.unansweredAtEnd).toBe(3);
    expect(result.value.analysis.verdict).toMatch(/pacing/i);
  });

  it('points at the foundations when the routine questions went wrong', async () => {
    for (const nodeId of nodes) {
      addQuestion(nodeId, 1, { level: 'basic' });
      addQuestion(nodeId, 2, { level: 'basic' });
    }
    const started = await start({ questionCount: 6 });
    if (isErr(started)) throw new Error(started.error.message);

    for (const question of started.value.questions) {
      answerQuestion(app, started.value.id, {
        ord: question.ord,
        responseOptionId: question.options.find((o) => o.text !== 'right')!.id,
      });
    }

    const result = await submitExam(app, started.value.id);
    if (isErr(result)) throw new Error(result.error.message);
    expect(result.value.analysis.verdict).toMatch(/foundations/i);
  });

  it('says nothing confident about a paper with nothing on it', async () => {
    fillBank();
    const started = await start({ questionCount: 3 });
    if (isErr(started)) throw new Error(started.error.message);
    abandonExam(app, started.value.id);

    const analysis = analyse(app, started.value.id);
    expect(analysis.verdict).toMatch(/pacing|nothing/i);
  });
});

describe('the paper as a record', () => {
  it('lists sat papers newest first', async () => {
    fillBank();
    const first = await start({ questionCount: 3 });
    if (isErr(first)) throw new Error(first.error.message);
    await submitExam(app, first.value.id);

    clock.advanceMinutes(60);
    const second = await start({ questionCount: 3 });
    if (isErr(second)) throw new Error(second.error.message);

    const listed = listExams(app, courseId);
    expect(listed).toHaveLength(2);
    expect(listed[0]!.id).toBe(second.value.id);
    expect(listed[1]!.state).toBe('submitted');
  });

  it('is idempotent on a second hand-in', async () => {
    fillBank();
    const started = await start({ questionCount: 3 });
    if (isErr(started)) throw new Error(started.error.message);

    const first = await submitExam(app, started.value.id);
    if (isErr(first)) throw new Error(first.error.message);
    const second = await submitExam(app, started.value.id);
    if (isErr(second)) throw new Error(second.error.message);

    expect(second.value.pct).toBe(first.value.pct);
    expect(app.store.repo('attempt').findOrThrow({ exam_session_id: started.value.id })).toHaveLength(3);
  });

  it('frees the course once a paper is abandoned', async () => {
    fillBank();
    const started = await start();
    if (isErr(started)) throw new Error(started.error.message);
    abandonExam(app, started.value.id);

    const next = await start();
    expect(isErr(next)).toBe(false);
  });
});
