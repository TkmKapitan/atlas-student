/**
 * Taking the book's own exercises off the page.
 *
 * The risk here is not that extraction fails loudly — it is that it succeeds quietly on the wrong
 * thing. A heading swept up with the list under it, a worked example whose answer is printed
 * beside it, a page number the model invented, the same problem taken twice across two sessions:
 * each of those turns into a "question" the student is then asked and marked on. So what is
 * tested is the screen, the provenance, and the refusals — not the model's taste.
 *
 * The other half of the design is tested here too: that nothing stores an answer key. The book
 * keeps its answers at the back, and a key invented at extraction time is a solution nobody
 * checked, which the marker would then treat as ground truth.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type Clock, type NodeId } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { systemContext } from '@atlas/store';
import { AtlasApp } from './app.ts';
import { ensureProfile, createInstitution, createTerm, createCourse, addTopic } from './setup.ts';
import { extractExercises, screenExercise } from './exercises.ts';
import { loadQuestion } from './questions.ts';
import { markResponse } from './marking.ts';

const NOW = instant('2026-10-20T09:00:00.000Z');
const fixedClock = (): Clock => ({
  now: () => NOW,
  timeZone: () => 'UTC',
  today: () => calendarDate('2026-10-20'),
});

/** Answers with a fixed extraction, and remembers what it was shown. */
class ScriptedExtractor {
  readonly id = 'scripted';
  readonly local = true;
  readonly capabilities = new Set(['text', 'structured', 'long_context']);
  readonly calls: { messages: { content: string }[] }[] = [];
  #payload: unknown;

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
    this.calls.push(req);
    return {
      ok: true as const,
      value: {
        text: JSON.stringify(this.#payload),
        promptTokens: 5,
        completionTokens: 5,
        latencyMs: 1,
        model: 'scripted',
        finishReason: 'stop' as const,
      },
    };
  }
  async embed() {
    return { ok: true as const, value: { vectors: [], dimensions: 0, model: 'scripted', latencyMs: 0 } };
  }
}

let app: AtlasApp;
let model: ScriptedExtractor;
let courseId: string;
let nodeId: NodeId;
let documentId: string;

const PAGE_262 = `Integrals
The integral of a function measures accumulated change over an interval, and it is defined as the
limit of Riemann sums as the partition refines.`;

const PAGE_263 = `Exercises 5.2
7. Evaluate the integral of x squared from 0 to 1, and state which theorem justifies each step.
8. A car accelerates from rest at a constant rate. Find the distance travelled in the first
   ten seconds, and say what the area under the velocity graph represents.`;

function open(payload: unknown): void {
  model = new ScriptedExtractor(payload);
  const registry = new ProviderRegistry(0);
  registry.register(model as never).addModels({
    provider: 'scripted',
    model: 'scripted',
    roles: ['reasoning', 'light'],
    capabilities: ['text', 'structured', 'long_context'],
    contextTokens: 32_768,
    local: true,
    costInPerMTok: 0,
    costOutPerMTok: 0,
    enabled: true,
  } as never);

  const opened = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock: fixedClock(), registry });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;

  ensureProfile(app, { displayName: 'Test Student', timeZone: 'UTC', dailyCapacityMin: 240, prepMinutes: 45, bufferMinutes: 10 });
  const inst = createInstitution(app, { name: 'Test University' });
  if (isErr(inst)) throw new Error(inst.error.message);
  const term = createTerm(app, inst.value, {
    name: 'Fall 2026', kind: 'fall',
    startsOn: calendarDate('2026-09-21'), endsOn: calendarDate('2027-01-15'), week1StartsOn: calendarDate('2026-09-21'),
  });
  if (isErr(term)) throw new Error(term.error.message);
  const course = createCourse(app, term.value, { title: 'Calculus I', code: 'MAT 1001', priorityWeight: 1 });
  if (isErr(course)) throw new Error(course.error.message);
  courseId = course.value;

  const topic = addTopic(app, courseId, { title: 'Integrals', weekNo: 5 });
  if (isErr(topic)) throw new Error(topic.error.message);
  nodeId = topic.value.nodeId;

  const ctx = systemContext(app.now);
  const document = app.store.repo('document').insert(ctx, {
    course_id: courseId, filename: 'calculus.pdf', mime: 'application/pdf',
    byte_size: 1000, blob_hash: 'hash', page_count: 2, ingest_state: 'parsed',
  } as never);
  if (isErr(document)) throw new Error(document.error.message);
  documentId = String(document.value.id);

  for (const [pageNo, text] of [[262, PAGE_262], [263, PAGE_263]] as const) {
    const page = app.store.repo('document_page').insert(ctx, {
      document_id: documentId, page_no: pageNo, text_layer: text,
    } as never);
    if (isErr(page)) throw new Error(page.error.message);
  }
}

const take = (count = 4) =>
  extractExercises(app, { courseId, nodeId, documentId, firstPage: 262, lastPage: 263, level: 'intermediate', count });

afterEach(() => {
  // The pure-screen tests below open no app at all, and the one left over from the block above
  // is already closed — closing it twice throws.
  const open = app;
  app = undefined as unknown as AtlasApp;
  open?.close();
});

describe('what it takes', () => {
  beforeEach(() => {
    open({
      exercises: [
        {
          page: 263,
          label: '7',
          statement: 'Evaluate the integral of x squared from 0 to 1, and state which theorem justifies each step.',
          kind: 'derivation',
          estMinutes: 8,
        },
      ],
    });
  });

  it('keeps the statement as the book set it', async () => {
    const taken = await take();
    if (isErr(taken)) throw new Error(taken.error.message);

    expect(taken.value.found).toHaveLength(1);
    expect(taken.value.found[0]?.prompt).toBe(
      'Evaluate the integral of x squared from 0 to 1, and state which theorem justifies each step.',
    );
    expect(taken.value.found[0]?.page).toBe(263);
  });

  it('stores no answer key, because the book printed none', async () => {
    const taken = await take();
    if (isErr(taken)) throw new Error(taken.error.message);

    const question = loadQuestion(app, taken.value.found[0]!.id);
    expect(question?.answerKey).toBeNull();
    expect(question?.expectedSteps).toEqual([]);
  });

  it('records which book and which page, so the page can be opened', async () => {
    const taken = await take();
    if (isErr(taken)) throw new Error(taken.error.message);

    const question = loadQuestion(app, taken.value.found[0]!.id);
    expect(question?.fromBook).toEqual({ documentId, page: 263 });
  });

  it('shows the model the page numbers it is meant to report', async () => {
    await take();
    const sent = model.calls[0]?.messages.map((m) => m.content).join('\n') ?? '';
    expect(sent).toContain('[page 262]');
    expect(sent).toContain('[page 263]');
    expect(sent).toContain('Exercises 5.2');
  });

  it('does not take the same exercise twice across two sessions', async () => {
    const first = await take();
    if (isErr(first)) throw new Error(first.error.message);
    expect(first.value.found).toHaveLength(1);

    const second = await take();
    if (isErr(second)) throw new Error(second.error.message);
    expect(second.value.found).toHaveLength(0);
    expect(second.value.alreadyHad).toBe(1);
  });

  it('stops at the number asked for', async () => {
    const taken = await take(0);
    if (isErr(taken)) throw new Error(taken.error.message);
    // Zero is clamped to one rather than silently returning nothing.
    expect(taken.value.found).toHaveLength(1);
  });
});

describe('what it refuses', () => {
  it('refuses a heading swept up with the list under it', () => {
    expect(screenExercise('Exercises 5.2', 263, 262, 263)).toContain('heading');
    expect(screenExercise('Problems', 263, 262, 263)).toContain('heading');
  });

  it('refuses a fragment too short to be a problem', () => {
    expect(screenExercise('Prove this.', 263, 262, 263)).toContain('too short');
  });

  it('refuses a worked example that prints its own answer', () => {
    expect(
      screenExercise('Evaluate the integral of x squared from 0 to 1. Answer: one third.', 263, 262, 263),
    ).toContain('prints its own answer');
  });

  it('refuses a page the model was never shown', () => {
    // The failure this catches is a model reporting a plausible page it invented, which would
    // send the student to look at the wrong page for a problem they cannot otherwise read.
    expect(screenExercise('Evaluate the integral of x squared over the unit interval.', 998, 262, 263))
      .toContain('never shown');
  });

  it('lets a real problem through', () => {
    expect(screenExercise('Evaluate the integral of x squared from 0 to 1, justifying each step.', 263, 262, 263))
      .toBeNull();
  });
});

describe('when there is nothing to take', () => {
  it('says the book sets no exercises there, rather than returning a bare empty list', async () => {
    open({ exercises: [] });
    const taken = await take();
    if (isErr(taken)) throw new Error(taken.error.message);

    expect(taken.value.found).toHaveLength(0);
    expect(taken.value.note).toContain('no exercises');
  });

  it('says the pages have not been read yet when they have no text', async () => {
    open({ exercises: [] });
    const empty = await extractExercises(app, {
      courseId, nodeId, documentId, firstPage: 900, lastPage: 901, level: 'intermediate', count: 4,
    });
    if (isErr(empty)) throw new Error(empty.error.message);
    expect(empty.value.note).toContain('read them first');
  });

  it('reports a refusal rather than dropping it silently', async () => {
    open({
      exercises: [
        { page: 263, label: null, statement: 'Exercises 5.2', kind: 'short_answer', estMinutes: 5 },
      ],
    });
    const taken = await take();
    if (isErr(taken)) throw new Error(taken.error.message);

    expect(taken.value.found).toHaveLength(0);
    expect(taken.value.rejected).toHaveLength(1);
    expect(taken.value.rejected[0]?.reason).toContain('heading');
  });
});

describe('marking one, with no key to mark against', () => {
  it('tells the marker to work the problem, and counts the result for less', async () => {
    open({
      exercises: [
        {
          page: 263,
          label: '7',
          statement: 'Evaluate the integral of x squared from 0 to 1, and justify each step.',
          kind: 'derivation',
          estMinutes: 8,
        },
      ],
    });

    const taken = await take();
    if (isErr(taken)) throw new Error(taken.error.message);
    const question = loadQuestion(app, taken.value.found[0]!.id);
    if (!question) throw new Error('the exercise was not stored');

    // The scripted model answers every call with the extraction payload, which is not a grade —
    // so point it at a grade-shaped answer for this one call.
    (model as unknown as { complete: unknown }).complete = async (req: { messages: { content: string }[] }) => {
      model.calls.push(req);
      return {
        ok: true as const,
        value: {
          text: JSON.stringify({ score: 0.8, finalAnswerCorrect: true, firstWrongStep: null, feedback: 'Close enough.' }),
          promptTokens: 5, completionTokens: 5, latencyMs: 1, model: 'scripted', finishReason: 'stop' as const,
        },
      };
    };

    const marked = await markResponse(app, question, {
      answered: true,
      responseText: 'One third, by the power rule and the fundamental theorem.',
      optionId: null,
    });

    expect(marked.score).toBe(0.8);
    expect(marked.gradedBy).toBe('ai_unkeyed');
    // Still above the kernel's floor, so it counts — and below the keyed figure, so it counts less.
    expect(marked.confidence).toBeGreaterThan(0.45);
    expect(marked.confidence).toBeLessThan(0.7);

    const sentToMarker = model.calls.at(-1)?.messages.map((m) => m.content).join('\n') ?? '';
    expect(sentToMarker).toContain('No answer key was recorded');
    expect(sentToMarker).toContain('Work the problem yourself');
  });
});
