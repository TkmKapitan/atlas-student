/**
 * Questions that were really set: filed under the right week, put first on a practice paper, and
 * never lost when removed.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type Clock, type NodeId } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { systemContext } from '@atlas/store';
import { AtlasApp } from './app.ts';
import { createCourse, addTopic } from './setup.ts';
import { addPastQuestion, listPastQuestions, movePastQuestion, removePastQuestion } from './past-questions.ts';
import { pickQuestion } from './questions.ts';

const NOW = instant('2026-09-30T18:00:00.000Z');
const clock: Clock = { now: () => NOW, timeZone: () => 'UTC', today: () => calendarDate('2026-09-30') };

let app: AtlasApp;
let courseId: string;
let completeness: NodeId;
let sequences: NodeId;

beforeEach(() => {
  const opened = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock, registry: new ProviderRegistry(0) });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;

  const course = createCourse(app, null, { title: 'Analysis I', code: 'MAT 2051', priorityWeight: 1 });
  if (isErr(course)) throw new Error(course.error.message);
  courseId = course.value;

  const add = (title: string, weekNo: number): NodeId => {
    const r = addTopic(app, courseId, { title, weekNo });
    if (isErr(r)) throw new Error(r.error.message);
    return r.value.nodeId;
  };
  add('Sets, Functions and Proof', 1);
  completeness = add('The Completeness Property', 2);
  sequences = add('Limits of Sequences', 4);
});

afterEach(() => app?.close());

const SUP = 'Let T = {x ∈ Q : 0 < x < 2}. Show that T has a supremum in R, and find it.';

describe('a question from a real quiz', () => {
  it('is filed under the week its words point at, and says why', () => {
    const r = addPastQuestion(app, {
      courseId,
      prompt: SUP,
      assessmentLabel: 'Quiz 1',
      assessmentKind: 'quiz',
      askedYear: 2030,
      scope: 'topics up to week 3',
    });
    if (isErr(r)) throw new Error(r.error.message);

    expect(r.value.pastQuestion.nodeId).toBe(completeness);
    expect(r.value.pastQuestion.weekNo).toBe(2);
    expect(r.value.filing).toMatch(/Completeness/);
    expect(r.value.pastQuestion.level).toBe('exam');
  });

  it('refuses a topic from another course, and the same question twice', () => {
    expect(isErr(addPastQuestion(app, { courseId, nodeId: 'not-a-node', prompt: SUP, assessmentLabel: 'Quiz 1' }))).toBe(true);
    expect(isErr(addPastQuestion(app, { courseId, prompt: SUP, assessmentLabel: 'Quiz 1' }))).toBe(false);
    const again = addPastQuestion(app, { courseId, prompt: `  ${SUP}  `, assessmentLabel: 'Quiz 1' });
    expect(isErr(again) && again.error.kind).toBe('conflict');
  });

  it('comes first on a practice paper, before a question written here', () => {
    const written = app.store.repo('question').insert(systemContext(NOW), {
      course_id: courseId,
      node_id: completeness,
      kind: 'proof',
      level: 'exam',
      prompt: 'Prove that sup(A + B) = sup A + sup B.',
      est_minutes: 12,
      generated_by: 'ai',
      retired: 0,
    } as never);
    if (isErr(written)) throw new Error(written.error.message);

    const r = addPastQuestion(app, { courseId, prompt: SUP, assessmentLabel: 'Quiz 1', askedYear: 2030 });
    if (isErr(r)) throw new Error(r.error.message);

    const picked = pickQuestion(app, courseId, completeness, 'exam', new Set());
    expect(picked?.question.id).toBe(r.value.pastQuestion.questionId);
    expect(picked?.question.past).toBe('Quiz 1 2030');
  });

  it('can be moved to another week, and removed without losing its history', () => {
    const r = addPastQuestion(app, { courseId, prompt: SUP, assessmentLabel: 'Quiz 1' });
    if (isErr(r)) throw new Error(r.error.message);

    const moved = movePastQuestion(app, r.value.pastQuestion.id, { nodeId: sequences });
    if (isErr(moved)) throw new Error(moved.error.message);
    expect(moved.value.weekNo).toBe(4);

    expect(isErr(removePastQuestion(app, r.value.pastQuestion.id))).toBe(false);
    expect(listPastQuestions(app, courseId)).toHaveLength(0);
    expect(app.store.repo('question').findById(r.value.pastQuestion.questionId)?.retired).toBe(1);
  });
});
