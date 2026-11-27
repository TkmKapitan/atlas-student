/**
 * Grounding a generated question on the reading it followed.
 *
 * Before this, a written question only ever knew a topic's name and its prerequisites — never
 * what the student had actually just read. Two consequences of that were worth a real fix: the
 * question could not draw on a worked example genuinely in the book, and it could not ask
 * whether the student understood a specific theorem or step rather than the topic in general.
 * What is tested here is the wiring, not the model's judgement: that the passage the student read
 * reaches the prompt, that a run with no reading behind it is unchanged, and that a passage
 * longer than the cap is trimmed rather than sent whole.
 */

import { describe, it, expect } from 'vitest';
import { isErr, instant, calendarDate, type Result, type AtlasError, type Clock } from '@atlas/contracts';
import type {
  Provider,
  Capability,
  CompletionRequest,
  CompletionResponse,
  EmbedResponse,
  HealthState,
  ModelDescriptor,
} from '@atlas/contracts';
import { ProviderRegistry, type ModelEntry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { ensureProfile, createInstitution, createTerm, createCourse, addTopic } from './setup.ts';
import { generateQuestions, generateTrueFalse, loadQuestion, screen, pickQuestion, weekScope, sameQuestion } from './questions.ts';
import { addPastQuestion } from './past-questions.ts';

const NOW = instant('2026-10-20T09:00:00.000Z');

function fixedClock(): Clock {
  return { now: () => NOW, timeZone: () => 'UTC', today: () => calendarDate('2026-10-20') };
}

/** Answers every call with one fixed, valid question, and remembers what it was asked. */
class RecordingModel implements Provider {
  readonly id = 'scripted';
  readonly local = true;
  readonly capabilities: ReadonlySet<Capability> = new Set(['text', 'structured', 'long_context']);
  readonly calls: CompletionRequest[] = [];

  async listModels(): Promise<Result<readonly ModelDescriptor[], AtlasError>> {
    return { ok: true, value: [] };
  }

  async health(): Promise<HealthState> {
    return { status: 'up', models: ['scripted'], checkedAt: instant(Date.now()) };
  }

  async complete(req: CompletionRequest): Promise<Result<CompletionResponse, AtlasError>> {
    this.calls.push(req);
    const body = {
      questions: [
        {
          prompt: 'State why every continuous function has well-defined Integrals over a closed interval.',
          kind: 'short_answer',
          answerKey: 'By the extreme value theorem, a continuous function on a closed interval is bounded.',
          expectedSteps: ['Note the interval is closed and bounded', 'Apply the extreme value theorem'],
          estMinutes: 5,
        },
      ],
    };
    return {
      ok: true,
      value: {
        text: JSON.stringify(body),
        promptTokens: 10,
        completionTokens: 10,
        latencyMs: 1,
        model: 'scripted',
        finishReason: 'stop',
      },
    };
  }

  async embed(): Promise<Result<EmbedResponse, AtlasError>> {
    return { ok: true, value: { vectors: [], dimensions: 0, model: 'scripted', latencyMs: 0 } };
  }
}

const authorRole: ModelEntry = {
  provider: 'scripted',
  model: 'scripted',
  roles: ['reasoning', 'light'],
  capabilities: ['text', 'structured', 'long_context'],
  contextTokens: 32_768,
  local: true,
  costInPerMTok: 0,
  costOutPerMTok: 0,
  enabled: true,
};

function open(): { app: AtlasApp; model: RecordingModel } {
  const model = new RecordingModel();
  const registry = new ProviderRegistry(0);
  registry.register(model).addModels(authorRole);

  const opened = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock: fixedClock(), registry });
  if (isErr(opened)) throw new Error(opened.error.message);
  return { app: opened.value, model };
}

function seed(app: AtlasApp): { courseId: string; nodeId: string } {
  ensureProfile(app, {
    displayName: 'Test Student',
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
  const course = createCourse(app, term.value, { title: 'Calculus I', code: 'MAT 1001', priorityWeight: 1 });
  if (isErr(course)) throw new Error(course.error.message);
  const topic = addTopic(app, course.value, { title: 'Integrals', weekNo: 5 });
  if (isErr(topic)) throw new Error(topic.error.message);
  return { courseId: course.value, nodeId: topic.value.nodeId };
}

const PASSAGE =
  'Integrals measure accumulated change. For a continuous function on a closed interval, the ' +
  'extreme value theorem guarantees boundedness, which is what makes the Riemann sum converge.';

describe('generating with no reading behind it', () => {
  it('asks about the topic alone, the way an exam paper does', async () => {
    const { app, model } = open();
    const { courseId, nodeId } = seed(app);

    const result = await generateQuestions(app, { courseId, nodeId: nodeId as never, level: 'intermediate', count: 1 });
    expect(isErr(result)).toBe(false);
    if (isErr(result)) return;
    expect(result.value.created).toHaveLength(1);

    const sent = model.calls[0]?.messages.map((m) => m.content).join('\n') ?? '';
    expect(sent).not.toContain('just read this');
    expect(sent).not.toContain(PASSAGE.slice(0, 30));
    // Written questions: the papers of this course set no multiple choice.
    expect(sent).toContain('No multiple choice');
  });
});

describe('the topic screen', () => {
  const q = (prompt: string) => ({ prompt, kind: 'short_answer' as const, answerKey: 'y ∈ [−4, 2]', expectedSteps: ['cos x ranges over [−1, 1]'], estMinutes: 3 });
  const label = 'Functions and graphs: polynomials, sines and exponentials.';

  it('reads "the function g" as being about "Real-valued functions." — singular, without the full stop', () => {
    expect(screen(q('Find the range of the function g(x) = 3 cos x − 1.'), label)).toBeNull();
  });

  it('still turns away a question about something else entirely', () => {
    expect(screen(q('Name the capital of France and its population in 1900.'), label)).toMatch(/does not appear to be about/);
  });
});

describe('keeping to the weeks taught so far', () => {
  it('tells the author which week it is and what is still to come, and turns away a question from a later week', async () => {
    const { app, model } = open();
    const { courseId } = seed(app); // week 5: Integrals
    const week1 = addTopic(app, courseId as never, { title: 'Functions and graphs: polynomials, sines and exponentials', weekNo: 1 });
    addTopic(app, courseId as never, { title: 'Derivatives: slopes and the chain rule', weekNo: 4 });
    if (isErr(week1)) throw new Error(week1.error.message);

    // The scripted author answers with a question on integrals — week 5 — whatever it is asked.
    const result = await generateQuestions(app, { courseId, nodeId: week1.value.nodeId as never, level: 'intermediate', count: 1 });
    if (isErr(result)) throw new Error(result.error.message);
    expect(result.value.created).toHaveLength(0);
    expect(result.value.rejected[0]?.reason).toContain('week 5');

    const sent = model.calls[0]?.messages.map((m) => m.content).join('\n') ?? '';
    expect(sent).toContain('This is week 1 of the course');
    expect(sent).toContain('week 4: Derivatives');
  });

  it('passes over a question already in the bank that needs a later week — even one from a real paper', () => {
    const { app } = open();
    const { courseId } = seed(app); // week 5: Integrals
    const week1 = addTopic(app, courseId as never, { title: 'Functions and graphs: polynomials, sines and exponentials', weekNo: 1 });
    if (isErr(week1)) throw new Error(week1.error.message);
    const nodeId = week1.value.nodeId as never;
    const later = addPastQuestion(app, { courseId, nodeId, prompt: 'Evaluate the integral of e^x from 0 to 1, using integrals of exponential functions.', assessmentLabel: 'Final 2029' });
    const fits = addPastQuestion(app, { courseId, nodeId, prompt: 'Find the range of the function f(x) = 2 sin x + 1.', assessmentLabel: 'Quiz 1 2029' });
    if (isErr(later) || isErr(fits)) throw new Error('past question not added');

    const scope = weekScope(app, courseId, nodeId);
    expect(scope?.notYet.get('integral')).toBe(5);
    const used = new Set<string>();
    const first = pickQuestion(app, courseId, nodeId, 'exam', used, scope?.notYet);
    expect(first?.question.id).toBe(fits.value.pastQuestion.questionId);
    used.add(first!.question.id);
    expect(pickQuestion(app, courseId, nodeId, 'exam', used, scope?.notYet)).toBeNull();
    // Without a week to keep to — a practice paper for the final — it is a fine question.
    expect(pickQuestion(app, courseId, nodeId, 'exam', used)?.question.id).toBe(later.value.pastQuestion.questionId);
  });

  it('lets the same question through once its week has come', async () => {
    const { app } = open();
    const { courseId, nodeId } = seed(app); // the question is about integrals, and this is the integrals week
    const result = await generateQuestions(app, { courseId, nodeId: nodeId as never, level: 'intermediate', count: 1 });
    if (isErr(result)) throw new Error(result.error.message);
    expect(result.value.created).toHaveLength(1);
  });
});

describe('generating grounded on a reading', () => {
  it('sends the passage, and asks for it to be varied rather than invented from nothing', async () => {
    const { app, model } = open();
    const { courseId, nodeId } = seed(app);

    const result = await generateQuestions(app, {
      courseId,
      nodeId: nodeId as never,
      level: 'intermediate',
      count: 1,
      reading: { text: PASSAGE, documentTitle: 'Example Calculus' },
    });
    expect(isErr(result)).toBe(false);
    if (isErr(result)) return;
    expect(result.value.created).toHaveLength(1);

    const sent = model.calls[0]?.messages.map((m) => m.content).join('\n') ?? '';
    expect(sent).toContain('Example Calculus');
    expect(sent).toContain(PASSAGE);
    expect(sent).toContain('just read this');
    // Both shapes of question this is meant to invite: an adapted worked problem, and a question
    // about the reasoning behind a stated step.
    expect(sent.toLowerCase()).toContain('worked example');
    expect(sent.toLowerCase()).toContain('justification');
  });

  it('does not tell the model to reproduce a passage word for word', async () => {
    const { app, model } = open();
    const { courseId, nodeId } = seed(app);

    await generateQuestions(app, {
      courseId,
      nodeId: nodeId as never,
      level: 'intermediate',
      count: 1,
      reading: { text: PASSAGE, documentTitle: 'Example Calculus' },
    });

    const sent = model.calls[0]?.messages.map((m) => m.content).join('\n') ?? '';
    expect(sent.toLowerCase()).toContain('do not copy a passage');
  });

  it('caps a reading longer than the limit rather than sending it whole', async () => {
    const { app, model } = open();
    const { courseId, nodeId } = seed(app);

    const long = PASSAGE.repeat(400); // comfortably over the cap
    await generateQuestions(app, {
      courseId,
      nodeId: nodeId as never,
      level: 'intermediate',
      count: 1,
      reading: { text: long, documentTitle: 'Example Calculus' },
    });

    const sent = model.calls[0]?.messages.map((m) => m.content).join('\n') ?? '';
    expect(sent.length).toBeLessThan(long.length);
  });

  it('leaves an empty reading exactly as if none were given', async () => {
    const { app, model } = open();
    const { courseId, nodeId } = seed(app);

    await generateQuestions(app, {
      courseId,
      nodeId: nodeId as never,
      level: 'intermediate',
      count: 1,
      reading: { text: '   ', documentTitle: 'Example Calculus' },
    });

    const sent = model.calls[0]?.messages.map((m) => m.content).join('\n') ?? '';
    expect(sent).not.toContain('just read this');
  });
});

describe('choices that went missing', () => {
  const base = { kind: 'short_answer' as const, answerKey: 'C', expectedSteps: ['Compose the functions'], estMinutes: 3 };
  it('turns away "which of the following" when nothing follows', () => {
    expect(screen({ ...base, prompt: 'Let f(x) = 2^x and g(x) = sin x. Which of the following is true for all real x?' }, 'Real-valued functions')).toMatch(/options it does not give/);
    expect(screen({ ...base, prompt: 'Let f(x) = 2^x and g(x) = sin x. Which of the following is true for all real x?\n(a) f(g(x)) is defined\n(b) g(f(x)) is periodic' }, 'Real-valued functions')).toBeNull();
  });
});

describe('the same question again', () => {
  it('is the same words with other numbers, not the same kind of question on another function', () => {
    const a = 'Determine the domain of the function f(x) = √(1 − e^{2x}).';
    expect(sameQuestion(a, 'Determine the domain of the function f(x) = √(4 − e^{3x}).')).toBe(true);
    expect(sameQuestion(a, 'Determine the domain of the function f(x) = ln(x^2 − 4) and sketch its graph.')).toBe(false);
  });
});

describe('writing a true-or-false block', () => {
  /** Answers every call with the same statements. */
  class StatementsModel extends RecordingModel {
    override async complete(req: CompletionRequest): Promise<Result<CompletionResponse, AtlasError>> {
      this.calls.push(req);
      const statements = [
        { statement: 'Every function g: ℝ → ℝ with g(x) = 3 cos x − 1 has range [−4, 2].', isTrue: true, why: 'cos x takes every value in [−1, 1].' },
        { statement: 'The function e^x has range all of ℝ.', isTrue: false, why: 'e^x > 0 for every x, so 0 and the negatives are missed.' },
        { statement: 'A function whose integral over [0, 1] is zero is the zero function.', isTrue: false, why: 'Integrals come in week 5.' },
        { statement: 'The composition of two increasing functions is increasing.', isTrue: true, why: 'x < y gives f(x) < f(y), then g(f(x)) < g(f(y)).' },
        { statement: 'If f(x) = x^2 on [−1, 1], then f is one-to-one.', isTrue: false, why: 'f(−1) = f(1) = 1.' },
        { statement: 'A constant function is both increasing and decreasing in the non-strict sense.', isTrue: true, why: 'f(x) ≤ f(y) and f(x) ≥ f(y) hold for all x < y.' },
      ];
      return { ok: true, value: { text: JSON.stringify({ statements }), promptTokens: 10, completionTokens: 10, latencyMs: 1, model: 'scripted', finishReason: 'stop' } };
    }
  }

  it('keeps five edge-case statements from the weeks taught, each with its reason, and never sets them twice', async () => {
    const model = new StatementsModel();
    const registry = new ProviderRegistry(0);
    registry.register(model).addModels(authorRole);
    const opened = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock: fixedClock(), registry });
    if (isErr(opened)) throw new Error(opened.error.message);
    const app = opened.value;
    const { courseId } = seed(app); // week 5: Integrals
    const week1 = addTopic(app, courseId as never, { title: 'Functions and graphs: polynomials, sines and exponentials', weekNo: 1 });
    if (isErr(week1)) throw new Error(week1.error.message);
    const nodeId = week1.value.nodeId as never;

    const made = await generateTrueFalse(app, { courseId, nodeId, level: 'intermediate' });
    if (isErr(made)) throw new Error(made.error.message);
    expect(made.value.created).toHaveLength(1);
    expect(made.value.rejected.map((r) => r.reason)).toContain('it needs a week not taught yet');
    const question = loadQuestion(app, made.value.created[0]!.id)!;
    expect(question.kind).toBe('true_false');
    expect(question.options).toHaveLength(5);
    expect(question.answerKey?.split('\n')[1]).toBe('2. False — e^x > 0 for every x, so 0 and the negatives are missed.');
    const sent = model.calls[0]?.messages.map((m) => m.content).join('\n') ?? '';
    expect(sent).toContain('extreme');
    expect(sent).toContain('This is week 1 of the course');

    // The same statements again: all already had, so no block.
    const again = await generateTrueFalse(app, { courseId, nodeId, level: 'intermediate' });
    if (isErr(again)) throw new Error(again.error.message);
    expect(again.value.created).toHaveLength(0);
    expect(model.calls[1]?.messages.map((m) => m.content).join('\n')).toContain('already judged these');
    app.close();
  });
});

describe('statements that only share their words', () => {
  it('are not the same statement when their mathematics differs', () => {
    expect(sameQuestion(
      'The exponential function $f(x)=a^x$ with $a>0$ satisfies $a^x>0$ for all real $x$.',
      'The exponential function $f(x)=a^x$ with $a>0$ satisfies $a^{x+y}=a^x a^y$ for all real $x,y$.',
    )).toBe(false);
  });
});
