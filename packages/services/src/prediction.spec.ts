/**
 * The predicted paper: its scope, the evidence it was written from, what is kept about the
 * lecturer, and the timed sitting.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { createInstitution, createTerm, createCourse, addTopic, addClassMeeting, addAssessment } from './setup.ts';
import { addPastQuestion } from './past-questions.ts';
import { instructorKey, listInstructors, addInsight, insightsForCourse, syncInstructors } from './instructors.ts';
import { predictExam, sitPrediction, listPredictions, setFreshTypes, freshTypeCourses } from './prediction.ts';

const NOW = instant('2030-10-03T15:00:00.000Z');
const clock: Clock = { now: () => NOW, timeZone: () => 'UTC', today: () => calendarDate('2030-10-03') };

/** Answers every request with one fixed JSON payload, and remembers what it was asked. */
class Scripted {
  readonly id = 'scripted';
  readonly local = true;
  readonly capabilities = new Set(['text', 'structured', 'long_context']);
  readonly asked: string[] = [];
  readonly #payload: unknown;
  constructor(payload: unknown) {
    this.#payload = payload;
  }
  async listModels() {
    return { ok: true as const, value: [] };
  }
  async health() {
    return { status: 'up' as const, models: ['scripted'], checkedAt: NOW };
  }
  async complete(req: { messages: { content: string }[] }) {
    this.asked.push(req.messages.map((m) => m.content).join('\n'));
    return {
      ok: true as const,
      value: { text: JSON.stringify(this.#payload), promptTokens: 5, completionTokens: 5, latencyMs: 1, model: 'scripted', finishReason: 'stop' as const },
    };
  }
  async embed() {
    return { ok: true as const, value: { vectors: [], dimensions: 0, model: 'scripted', latencyMs: 0 } };
  }
}

let app: AtlasApp;

function setup(model: Scripted | null) {
  const registry = new ProviderRegistry(0);
  if (model) {
    registry.register(model as never).addModels({
      provider: 'scripted', model: 'scripted', roles: ['reasoning', 'light'], capabilities: ['text', 'structured', 'long_context'],
      contextTokens: 32_768, local: true, costInPerMTok: 0, costOutPerMTok: 0, enabled: true,
    } as never);
  }
  const opened = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock, registry });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;
  const inst = createInstitution(app, { name: 'DEU' });
  if (isErr(inst)) throw new Error(inst.error.message);
  const term = createTerm(app, inst.value, {
    name: 'Fall 2030', kind: 'fall',
    startsOn: calendarDate('2030-09-16'), endsOn: calendarDate('2031-01-24'), week1StartsOn: calendarDate('2030-09-16'),
  });
  if (isErr(term)) throw new Error(term.error.message);
  const c = createCourse(app, term.value, { title: 'Analysis I', code: 'MAT 2051', priorityWeight: 1 });
  if (isErr(c)) throw new Error(c.error.message);
  const courseId = c.value;
  for (const [i, title] of ['The real line and completeness.', 'Convergent sequences.', 'Compact sets.', 'Continuous functions.', 'The derivative.'].entries()) {
    addTopic(app, courseId, { title, weekNo: i + 1 });
  }
  addClassMeeting(app, courseId, {
    kind: 'lecture', weekday: 2, startMinute: 12 * 60, endMinute: 13 * 60 + 40, locationId: null,
    startsOn: null, endsOn: null, instructor: 'Dr. Öğr. Üyesi Ayşe Kaya Demir',
  });
  addClassMeeting(app, courseId, {
    kind: 'lab', weekday: 4, startMinute: 14 * 60, endMinute: 15 * 60 + 40, locationId: null,
    startsOn: null, endsOn: null, instructor: 'Dr. Öğr. Üyesi Ayşe Kaya Demir',
  });
  addAssessment(app, courseId, { title: 'Quiz 1', kind: 'quiz', weightPct: 10, scheduledAt: instant('2030-10-03T06:40:00.000Z'), durationMin: 30 });
  const quiz2 = addAssessment(app, courseId, { title: 'Quiz 2', kind: 'quiz', weightPct: 10, scheduledAt: instant('2030-10-24T06:40:00.000Z'), durationMin: 30 });
  if (isErr(quiz2)) throw new Error(quiz2.error.message);
  addPastQuestion(app, { courseId, prompt: 'Let T = {x ∈ Q : 0 < x < 2}. Show that T has a supremum.', assessmentLabel: 'Quiz 1', askedYear: 2030 });
  addPastQuestion(app, { courseId, prompt: 'Prove that the sequence 1/n converges to 0 using the definition.', assessmentLabel: 'Practice week 2', sourceKind: 'practice' });
  return { courseId, quiz2: quiz2.value };
}

afterEach(() => app?.close());

describe('lecturers', () => {
  it('are one person whatever title the timetable gives them', () => {
    expect(instructorKey('Dr. Öğr. Üyesi Ayşe Kaya Demir')).toBe('ayse kaya demir');
    expect(instructorKey('Doç. Dr. Ayşe Nur YILMAZ')).toBe('ayse nur yilmaz');
  });

  it('are read off the timetable, and what is known about them follows them to any course', () => {
    const { courseId } = setup(null);
    syncInstructors(app);
    const [lecturer] = listInstructors(app, courseId);
    expect(lecturer?.name).toMatch(/Ayşe/);
    expect(lecturer?.courses.map((c) => c.role).sort()).toEqual(['lecturer', 'practice']);

    // Next term she teaches another course: the observation is still there.
    const other = createCourse(app, null, { title: 'Analysis II', code: 'MAT 2052', priorityWeight: 1 });
    if (isErr(other)) throw new Error(other.error.message);
    addClassMeeting(app, other.value, { kind: 'lecture', weekday: 1, startMinute: 600, endMinute: 700, locationId: null, startsOn: null, endsOn: null, instructor: 'Ayşe Kaya Demir' });
    addInsight(app, { instructorId: lecturer!.id, courseCode: 'MAT 2051', kind: 'format', text: 'Four questions in ninety minutes, the last one a proof.' });
    addInsight(app, { instructorId: lecturer!.id, courseCode: 'MAT 2051', kind: 'format', text: 'four questions in ninety minutes, the last one a proof' });
    const carried = insightsForCourse(app, other.value).flatMap((i) => i.insights);
    expect(carried).toHaveLength(1);
    expect(carried[0]?.courseCode).toBe('MAT 2051');
  });
});

describe('a predicted paper', () => {
  it('is written from the past and practice questions and the notes, keeps what it learned, and can be sat', async () => {
    const model = new Scripted({
      summary: 'Two short proofs on sequences, in the style of Quiz 1.',
      insights: [{ kind: 'style', text: 'Asks for proofs from first principles rather than computations.' }],
      questions: [
        { topic: 1, prompt: 'Prove that (n+1)/n converges to 1 using the epsilon-N definition.', answerKey: 'Given ε>0 take N>1/ε…', likelihood: 0.7, why: 'Mirrors the practice question on 1/n.', basedOn: [2], estMinutes: 15 },
        { topic: 1, prompt: 'Show that a convergent sequence is bounded.', answerKey: 'Take ε=1…', likelihood: 0.5, why: 'Standard first-week result.', basedOn: [], estMinutes: 15 },
      ],
    });
    const { courseId, quiz2 } = setup(model);

    const predicted = await predictExam(app, { courseId });
    if (isErr(predicted)) throw new Error(predicted.error.message);
    expect(predicted.value.basis).toBe('ai');
    expect(predicted.value.assessment?.id).toBe(quiz2);
    expect(predicted.value.durationMin).toBe(30);
    // Quiz 2 covers what was taught after Quiz 1.
    expect(predicted.value.scope.every((t) => (t.weekNo ?? 0) >= 2)).toBe(true);
    expect(predicted.value.questions).toHaveLength(2);
    expect(predicted.value.questions[0]?.basedOn[0]).toMatch(/practice/);

    // The model saw the past and practice questions, and never the lecturer's name.
    expect(model.asked[0]).toMatch(/supremum/);
    expect(model.asked[0]).toMatch(/practice: Practice week 2/);
    expect(model.asked[0]).not.toMatch(/Ayşe/);

    // What it noticed is kept against the lecturer.
    const insights = insightsForCourse(app, courseId).flatMap((i) => i.insights);
    expect(insights.some((i) => i.origin === 'ai' && /first principles/.test(i.text))).toBe(true);

    const sat = sitPrediction(app, predicted.value.id);
    if (isErr(sat)) throw new Error(sat.error.message);
    expect(sat.value.questions).toHaveLength(2);
    expect(sat.value.durationMin).toBe(30);
    expect(listPredictions(app, courseId)).toHaveLength(1);
  });

  it('treats last year\'s papers as topics and level only, for a lecturer who changes the question types', async () => {
    const model = new Scripted({ summary: 'x', insights: [], questions: [{ topic: 1, prompt: 'Prove that 1/n tends to 0.', answerKey: 'Archimedes…', likelihood: 0.5, why: 'w', basedOn: [], estMinutes: 15 }] });
    const { courseId } = setup(model);
    expect(setFreshTypes(app, courseId, { freshTypes: true }).ok).toBe(true);
    expect(freshTypeCourses(app).has(courseId)).toBe(true);
    const predicted = await predictExam(app, { courseId });
    if (isErr(predicted)) throw new Error(predicted.error.message);
    expect(model.asked.join('\n')).toMatch(/changes the kinds of question every year/);
    expect(model.asked.join('\n')).toMatch(/do NOT model new questions on the shapes of the old ones/);
    expect(setFreshTypes(app, courseId, { freshTypes: false }).ok).toBe(true);
    expect(freshTypeCourses(app).has(courseId)).toBe(false);
  });

  it('is assembled from the lecturer\'s own questions when no model is available, and says so', async () => {
    const { courseId } = setup(null);
    // Quiz 2 covers the weeks after Quiz 1 — continuity, here.
    addPastQuestion(app, { courseId, prompt: 'Show that f(x) = x squared is continuous at every point.', assessmentLabel: 'Practice week 4', sourceKind: 'practice' });
    const predicted = await predictExam(app, { courseId, count: 3 });
    if (isErr(predicted)) throw new Error(predicted.error.message);
    expect(predicted.value.basis).toBe('bank');
    expect(predicted.value.summary).toMatch(/No AI model was available/);
    expect(predicted.value.questions[0]?.prompt).toMatch(/continuous/);
  });
});
