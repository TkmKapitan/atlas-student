/**
 * Study session tests.
 *
 * The claim being tested is the one the whole rewrite rests on: that a study session produces
 * evidence rather than an assertion. So the tests care about where the reading came from, what
 * happens to an answer nobody could mark, whether the time recorded against a question is the
 * time it actually took, and whether a session can be walked away from and come back to.
 *
 * They run with no AI provider, like every other service test: a student without a local model
 * is the default subject rather than an edge case, and every path here has to degrade into
 * something honest rather than into an exception.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type IsoInstant, type Clock, type NodeId } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { systemContext } from '@atlas/store';
import { AtlasApp } from './app.ts';
import { ensureProfile, createInstitution, createTerm, createCourse, addTopic } from './setup.ts';
import {
  startStudy,
  beginCheck,
  answerCheck,
  submitCheck,
  chooseReading,
  pageTurned,
  abandonStudy,
  askTutor,
  openStudy,
  studyHistory,
  readingOptions,
  readingPlanFor,
} from './study.ts';

const START = instant('2026-10-20T09:00:00.000Z');

function movableClock(from: IsoInstant): Clock & { advance(minutes: number): void } {
  let at = Date.parse(from);
  return {
    now: () => instant(at),
    timeZone: () => 'UTC',
    today: () => calendarDate(new Date(at).toISOString().slice(0, 10)),
    advance(minutes: number) {
      at += minutes * 60_000;
    },
  };
}

let app: AtlasApp;
let clock: ReturnType<typeof movableClock>;
let courseId: string;
let nodeId: NodeId;

const CHAPTER = `Integrals
The integral of a function measures accumulated change, and it is defined as a limit of Riemann
sums: partition the interval, multiply each width by a sample value, add the pieces, and refine
the partition. This chapter builds the definite integral from that definition and then shows why
differentiation undoes it.`;

const CONTENTS = `Contents
1 Limits .... 12
2 Derivatives .... 84
3 Integrals .... 260
4 Series .... 512`;

beforeEach(() => {
  clock = movableClock(START);
  const opened = AtlasApp.open({
    dbPath: ':memory:',
    skipGuard: true,
    autoBackup: false,
    clock,
    // No provider: everything here must work, or fail honestly, without one.
    registry: new ProviderRegistry(0),
  });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;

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
  courseId = course.value;

  const topic = addTopic(app, courseId, { title: 'Integrals', weekNo: 5 });
  if (isErr(topic)) throw new Error(topic.error.message);
  nodeId = topic.value.nodeId;
});

afterEach(() => {
  app?.close();
});

/** A document with a text layer, as an import would leave it. */
function addBook(filename: string, pages: string[]): string {
  const ctx = systemContext(app.now);
  const document = app.store.repo('document').insert(ctx, {
    course_id: courseId,
    filename,
    mime: 'application/pdf',
    byte_size: 1000,
    blob_hash: `hash-${filename}`,
    page_count: pages.length,
    ingest_state: 'parsed',
  } as never);
  if (isErr(document)) throw new Error(document.error.message);

  for (const [index, text] of pages.entries()) {
    const page = app.store.repo('document_page').insert(ctx, {
      document_id: String(document.value.id),
      page_no: index + 1,
      text_layer: text,
    } as never);
    if (isErr(page)) throw new Error(page.error.message);
  }

  return String(document.value.id);
}

function addQuestion(n: number, over: { level?: string; kind?: string; answerKey?: string } = {}): string {
  const row = app.store.repo('question').insert(systemContext(app.now), {
    course_id: courseId,
    node_id: nodeId,
    kind: over.kind ?? 'open',
    level: over.level ?? 'foundational',
    prompt: `Question ${n}: explain what the definite integral measures, in your own words.`,
    answer_key: over.answerKey ?? 'accumulated change',
    expected_steps_json: JSON.stringify(['name the quantity', 'say what the limit is over']),
    est_minutes: 5,
    generated_by: 'test',
    content_hash: `hash-${n}`,
    retired: 0,
  } as never);
  if (isErr(row)) throw new Error(row.error.message);
  return String(row.value.id);
}

const begin = async () => {
  const started = await startStudy(app, { nodeId });
  if (isErr(started)) throw new Error(started.error.message);
  return started.value;
};

describe('opening the reading', () => {
  it('opens the chapter, and says why', async () => {
    addBook('calculus.pdf', [CONTENTS, 'Limits, at length.', CHAPTER, 'More about the integral of a sum.']);

    const session = await begin();

    expect(session.reading).not.toBeNull();
    expect(session.reading?.firstPage).toBe(3);
    expect(session.reading?.chosenBy).toBe('atlas');
    expect(session.reading?.why).toContain('heading');
  });

  it('says there is nothing to open rather than opening page one', async () => {
    addBook('other.pdf', ['A book about linear algebra.', 'Row reduction, at length, twice over.']);

    const session = await begin();

    expect(session.reading).toBeNull();
    expect(session.readingNote).toBeTruthy();
    expect(session.readingNote).toContain('Integrals');
  });

  it('explains itself when the course has no documents at all', async () => {
    const session = await begin();
    expect(session.reading).toBeNull();
    expect(session.readingNote).toContain('import');
  });

  it('takes the student over the locator, and remembers that they had to', async () => {
    const book = addBook('calculus.pdf', [CONTENTS, 'Limits.', CHAPTER, 'More.']);
    const session = await begin();

    const moved = chooseReading(app, { sessionId: session.id, documentId: book, firstPage: 2, lastPage: 2 });
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;

    expect(moved.value.reading?.firstPage).toBe(2);
    expect(moved.value.reading?.chosenBy).toBe('student');
  });

  it('does not offer a page past the end of the document', async () => {
    const book = addBook('calculus.pdf', [CONTENTS, 'Limits.', CHAPTER]);
    const session = await begin();

    const moved = chooseReading(app, { sessionId: session.id, documentId: book, firstPage: 2, lastPage: 900 });
    expect(moved.ok && moved.value.reading?.lastPage).toBe(3);
  });

  it('offers the other book when the first one was wrong', async () => {
    addBook('calculus.pdf', [CONTENTS, 'Limits.', CHAPTER]);
    addBook('slides.pdf', [CHAPTER]);

    const session = await begin();
    const options = readingOptions(app, session.id);

    expect(options.length).toBe(1);
    expect(options[0]?.documentId).not.toBe(session.reading?.documentId);
  });
});

describe('the reading itself', () => {
  it('counts the pages that were actually turned', async () => {
    addBook('calculus.pdf', [CONTENTS, 'Limits.', CHAPTER, 'More.']);
    const session = await begin();

    expect(pageTurned(app, { sessionId: session.id, pageNo: 3, ms: 90_000 }).ok).toBe(true);
    expect(pageTurned(app, { sessionId: session.id, pageNo: 4, ms: 60_000 }).ok).toBe(true);

    const open = openStudy(app, nodeId);
    expect(open?.pagesRead).toBe(2);
    expect(open?.minutesRead).toBeCloseTo(2.5, 1);
  });

  it('refuses to believe a page was read for two hours', async () => {
    addBook('calculus.pdf', [CHAPTER]);
    const session = await begin();

    // The laptop was left open. This is the number that would otherwise become "you studied for
    // two hours", and it would be wrong in the direction that flatters.
    pageTurned(app, { sessionId: session.id, pageNo: 1, ms: 2 * 60 * 60_000 });

    expect(openStudy(app, nodeId)?.minutesRead).toBeLessThanOrEqual(5);
  });

  it('resumes the session that was already open rather than starting a second', async () => {
    addBook('calculus.pdf', [CHAPTER]);
    const first = await begin();
    pageTurned(app, { sessionId: first.id, pageNo: 1, ms: 60_000 });

    const second = await begin();

    expect(second.id).toBe(first.id);
    expect(second.pagesRead).toBe(1);
  });

  it('keeps an abandoned session as an abandoned session', async () => {
    addBook('calculus.pdf', [CHAPTER]);
    const session = await begin();

    expect(abandonStudy(app, session.id).ok).toBe(true);
    expect(openStudy(app, nodeId)).toBeNull();

    const next = await begin();
    expect(next.id).not.toBe(session.id);
    // The walked-away-from session is still on the record, because never finishing is a fact
    // about the material worth being able to see.
    expect(studyHistory(app, nodeId).some((s) => s.id === session.id && s.state === 'abandoned')).toBe(true);
  });
});

describe('the check', () => {
  it('asks at the rung the ladder is on, from the bank', async () => {
    addQuestion(1);
    addQuestion(2);
    const session = await begin();

    const checking = await beginCheck(app, { sessionId: session.id, count: 2 });
    expect(checking.ok).toBe(true);
    if (!checking.ok) return;

    expect(checking.value.state).toBe('checking');
    expect(checking.value.checks).toHaveLength(2);
    expect(checking.value.checks.every((c) => c.level === 'foundational')).toBe(true);
    // Never the same question twice in one check.
    expect(new Set(checking.value.checks.map((c) => c.questionId)).size).toBe(2);
  });

  it('withholds the answer key until the check is marked', async () => {
    addQuestion(1);
    const session = await begin();
    const checking = await beginCheck(app, { sessionId: session.id, count: 1 });
    if (!checking.ok) return;

    expect(checking.value.checks[0]?.answerKey).toBeNull();
    expect(checking.value.checks[0]?.expectedSteps).toEqual([]);
  });

  it('says so when there is nothing to ask, rather than producing an empty check', async () => {
    const session = await begin();
    const checking = await beginCheck(app, { sessionId: session.id });

    expect(checking.ok).toBe(false);
    if (checking.ok) return;
    expect(checking.error.kind).toBe('insufficient_evidence');
  });

  it('closes the tutor while the check is running', async () => {
    addQuestion(1);
    const session = await begin();
    await beginCheck(app, { sessionId: session.id, count: 1 });

    const asked = await askTutor(app, { sessionId: session.id, question: 'what is an integral?' });
    expect(asked.ok).toBe(false);
    if (asked.ok) return;
    expect(asked.error.kind).toBe('forbidden');
  });

  it('keeps answers as they are given', async () => {
    addQuestion(1);
    const session = await begin();
    await beginCheck(app, { sessionId: session.id, count: 1 });

    expect(
      answerCheck(app, {
        sessionId: session.id,
        ord: 1,
        responseText: 'It measures accumulated change.',
        selfConfidence: 0.8,
      }).ok,
    ).toBe(true);

    const open = openStudy(app, nodeId);
    expect(open?.checks[0]?.responseText).toBe('It measures accumulated change.');
    expect(open?.checks[0]?.answered).toBe(true);
    expect(open?.checks[0]?.selfConfidence).toBe(0.8);
  });

  it('refuses a confidence that is not a confidence', async () => {
    addQuestion(1);
    const session = await begin();
    await beginCheck(app, { sessionId: session.id, count: 1 });

    const bad = answerCheck(app, { sessionId: session.id, ord: 1, responseText: 'x', selfConfidence: 7 });
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.error.kind).toBe('validation_failed');
  });
});

describe('handing the check in', () => {
  it('marks an exact answer by rule and turns it into evidence', async () => {
    addQuestion(1, { answerKey: 'accumulated change' });
    const session = await begin();
    await beginCheck(app, { sessionId: session.id, count: 1 });

    clock.advance(4);
    answerCheck(app, { sessionId: session.id, ord: 1, responseText: 'Accumulated change', selfConfidence: 0.6 });

    const submitted = await submitCheck(app, session.id);
    expect(submitted.ok).toBe(true);
    if (!submitted.ok) return;

    expect(submitted.value.session.state).toBe('done');
    expect(submitted.value.session.score).toBe(1);
    expect(submitted.value.evidence).toHaveLength(1);
    expect(submitted.value.evidence[0]?.score).toBe(1);

    // The evidence is a real attempt, joined to the question that produced it.
    const attempts = app.store.repo('attempt').findOrThrow({ node_id: nodeId });
    expect(attempts).toHaveLength(1);
    expect(String(attempts[0]?.graded_by)).toBe('rule');
    // Four minutes, from the timestamps, not from a number anyone typed.
    expect(Number(attempts[0]?.duration_ms)).toBe(4 * 60_000);
  });

  it('marks a blank as nought without asking a model', async () => {
    addQuestion(1);
    const session = await begin();
    await beginCheck(app, { sessionId: session.id, count: 1 });

    const submitted = await submitCheck(app, session.id);
    expect(submitted.ok).toBe(true);
    if (!submitted.ok) return;

    expect(submitted.value.session.score).toBe(0);
    expect(submitted.value.session.checks[0]?.gradedBy).toBe('rule');
    expect(submitted.value.session.checks[0]?.graderNote).toContain('blank');
  });

  it('leaves an answer nobody could mark unmarked, rather than scoring it nought', async () => {
    // No provider is registered, so free text that does not match the key cannot be marked. The
    // dangerous failure would be counting it as wrong: mastery would fall on evidence that does
    // not exist.
    addQuestion(1, { answerKey: 'accumulated change' });
    const session = await begin();
    await beginCheck(app, { sessionId: session.id, count: 1 });
    answerCheck(app, { sessionId: session.id, ord: 1, responseText: 'it adds up little bits of area' });

    const submitted = await submitCheck(app, session.id);
    expect(submitted.ok).toBe(true);
    if (!submitted.ok) return;

    expect(submitted.value.session.checks[0]?.score).toBeNull();
    expect(submitted.value.session.checks[0]?.gradedBy).toBe('pending');
    expect(submitted.value.evidence).toHaveLength(0);
    expect(app.store.repo('attempt').findOrThrow({ node_id: nodeId })).toHaveLength(0);
    expect(submitted.value.session.verdict).toContain('Nothing could be marked');
  });

  it('shows the answer key once the check is marked', async () => {
    addQuestion(1, { answerKey: 'accumulated change' });
    const session = await begin();
    await beginCheck(app, { sessionId: session.id, count: 1 });
    answerCheck(app, { sessionId: session.id, ord: 1, responseText: 'accumulated change' });

    const submitted = await submitCheck(app, session.id);
    expect(submitted.ok && submitted.value.session.checks[0]?.answerKey).toBe('accumulated change');
    expect(submitted.ok && submitted.value.session.checks[0]?.expectedSteps.length).toBeGreaterThan(0);
  });

  it('names being confidently wrong in the verdict', async () => {
    addQuestion(1, { kind: 'numeric', answerKey: '42' });
    const session = await begin();
    await beginCheck(app, { sessionId: session.id, count: 1 });
    answerCheck(app, { sessionId: session.id, ord: 1, responseText: '13', selfConfidence: 0.9 });

    const submitted = await submitCheck(app, session.id);
    expect(submitted.ok).toBe(true);
    if (!submitted.ok) return;
    expect(submitted.value.session.verdict).toContain('sure about');
  });

  it('cannot be handed in twice', async () => {
    addQuestion(1, { answerKey: 'accumulated change' });
    const session = await begin();
    await beginCheck(app, { sessionId: session.id, count: 1 });
    answerCheck(app, { sessionId: session.id, ord: 1, responseText: 'accumulated change' });

    expect((await submitCheck(app, session.id)).ok).toBe(true);
    const again = await submitCheck(app, session.id);
    expect(again.ok).toBe(false);
    if (again.ok) return;
    expect(again.error.kind).toBe('conflict');
    // And the evidence was recorded once, not twice.
    expect(app.store.repo('attempt').findOrThrow({ node_id: nodeId })).toHaveLength(1);
  });

  it('frees the topic for a new session once the check is in', async () => {
    addQuestion(1, { answerKey: 'accumulated change' });
    const session = await begin();
    await beginCheck(app, { sessionId: session.id, count: 1 });
    answerCheck(app, { sessionId: session.id, ord: 1, responseText: 'accumulated change' });
    await submitCheck(app, session.id);

    expect(openStudy(app, nodeId)).toBeNull();
    const next = await begin();
    expect(next.id).not.toBe(session.id);
  });
});

describe('the check, grounded on what was actually read', () => {
  /**
   * A self-contained app with a real (scripted) provider — the rest of this file deliberately
   * has none, to prove the honest-degradation paths; this block exists to prove the opposite
   * path, that when a model is available the check draws on the reading rather than on the
   * topic's name alone.
   */
  class RecordingModel {
    readonly id = 'scripted';
    readonly local = true;
    readonly capabilities = new Set(['text', 'structured', 'long_context']);
    readonly calls: { messages: { content: string }[] }[] = [];

    async listModels() {
      return { ok: true as const, value: [] };
    }
    async health() {
      return { status: 'up' as const, models: ['scripted'], checkedAt: instant(Date.now()) };
    }
    async complete(req: { messages: { content: string }[] }) {
      this.calls.push(req);
      const body = {
        questions: [
          {
            prompt: 'Explain why the Integrals of a continuous function on a closed interval are well defined.',
            kind: 'short_answer',
            answerKey: 'Boundedness from the extreme value theorem lets the Riemann sums converge.',
            expectedSteps: ['Note the interval is closed and bounded', 'Apply the extreme value theorem'],
            estMinutes: 5,
          },
        ],
      };
      return {
        ok: true as const,
        value: { text: JSON.stringify(body), promptTokens: 5, completionTokens: 5, latencyMs: 1, model: 'scripted', finishReason: 'stop' as const },
      };
    }
    async embed() {
      return { ok: true as const, value: { vectors: [], dimensions: 0, model: 'scripted', latencyMs: 0 } };
    }
  }

  const CHAPTER = `Integrals
The integral of a function measures accumulated change. For a continuous function on a closed
interval, the extreme value theorem guarantees boundedness, which is what makes the Riemann sum
converge as the partition refines.`;

  it('sends the pages just read to the model writing the check', async () => {
    const model = new RecordingModel();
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

    const opened = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock: movableClock(START), registry });
    if (isErr(opened)) throw new Error(opened.error.message);
    const a = opened.value;

    ensureProfile(a, { displayName: 'Test Student', timeZone: 'UTC', dailyCapacityMin: 240, prepMinutes: 45, bufferMinutes: 10 });
    const inst = createInstitution(a, { name: 'Test University' });
    if (isErr(inst)) throw new Error(inst.error.message);
    const term = createTerm(a, inst.value, {
      name: 'Fall 2026', kind: 'fall',
      startsOn: calendarDate('2026-09-21'), endsOn: calendarDate('2027-01-15'), week1StartsOn: calendarDate('2026-09-21'),
    });
    if (isErr(term)) throw new Error(term.error.message);
    const course = createCourse(a, term.value, { title: 'Calculus I', code: 'MAT 1001', priorityWeight: 1 });
    if (isErr(course)) throw new Error(course.error.message);
    const topic = addTopic(a, course.value, { title: 'Integrals', weekNo: 5 });
    if (isErr(topic)) throw new Error(topic.error.message);
    const topicNodeId = topic.value.nodeId;

    const ctx = systemContext(a.now);
    const document = a.store.repo('document').insert(ctx, {
      course_id: course.value, filename: 'calculus.pdf', mime: 'application/pdf',
      byte_size: 1000, blob_hash: 'hash', page_count: 1, ingest_state: 'parsed',
    } as never);
    if (isErr(document)) throw new Error(document.error.message);
    const page = a.store.repo('document_page').insert(ctx, {
      document_id: String(document.value.id), page_no: 1, text_layer: CHAPTER,
    } as never);
    if (isErr(page)) throw new Error(page.error.message);

    const started = await startStudy(a, { nodeId: topicNodeId });
    if (isErr(started)) throw new Error(started.error.message);
    expect(started.value.reading?.documentId).toBe(String(document.value.id));

    const checking = await beginCheck(a, { sessionId: started.value.id, count: 1 });
    expect(checking.ok).toBe(true);

    // Across every call, not just the first: preparing a check now asks twice — once to take the
    // book's exercises off the page, once to write the questions around them.
    const sent = model.calls.flatMap((c) => c.messages.map((m) => m.content)).join('\n');
    expect(sent).toContain('calculus.pdf');
    expect(sent).toContain('Riemann sum');

    a.close();
  });

  it('mixes the book\'s own exercises in with the questions it writes', async () => {
    /**
     * One model answering both calls by shape: an extraction request mentions `[page`, a request
     * to author does not. That is what makes a single scripted provider enough to prove the two
     * halves of a check actually come from two different places.
     */
    class TwoSidedModel {
      readonly id = 'scripted';
      readonly local = true;
      readonly capabilities = new Set(['text', 'structured', 'long_context']);
      readonly calls: { messages: { content: string }[] }[] = [];

      async listModels() {
        return { ok: true as const, value: [] };
      }
      async health() {
        return { status: 'up' as const, models: ['scripted'], checkedAt: instant(Date.now()) };
      }
      async complete(req: { messages: { content: string }[] }) {
        this.calls.push(req);
        const asked = req.messages.map((m) => m.content).join('\n');
        const body = asked.includes('[page ')
          ? {
              exercises: [
                {
                  page: 1,
                  label: '7',
                  statement: 'Evaluate the integral of x squared from 0 to 1, and justify each step.',
                  kind: 'derivation',
                  estMinutes: 8,
                },
              ],
            }
          : {
              questions: [
                {
                  prompt: 'State what the Integrals on this page are defined as the limit of, and why that limit exists.',
                  kind: 'short_answer',
                  answerKey: 'The limit of Riemann sums, which exists because the function is bounded.',
                  expectedSteps: ['Name the Riemann sum', 'Say why it converges'],
                  estMinutes: 5,
                },
              ],
            };
        return {
          ok: true as const,
          value: { text: JSON.stringify(body), promptTokens: 5, completionTokens: 5, latencyMs: 1, model: 'scripted', finishReason: 'stop' as const },
        };
      }
      async embed() {
        return { ok: true as const, value: { vectors: [], dimensions: 0, model: 'scripted', latencyMs: 0 } };
      }
    }

    const model = new TwoSidedModel();
    const registry = new ProviderRegistry(0);
    registry.register(model as never).addModels({
      provider: 'scripted', model: 'scripted', roles: ['reasoning', 'light'],
      capabilities: ['text', 'structured', 'long_context'], contextTokens: 32_768,
      local: true, costInPerMTok: 0, costOutPerMTok: 0, enabled: true,
    } as never);

    const opened = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock: movableClock(START), registry });
    if (isErr(opened)) throw new Error(opened.error.message);
    const a = opened.value;

    ensureProfile(a, { displayName: 'Test Student', timeZone: 'UTC', dailyCapacityMin: 240, prepMinutes: 45, bufferMinutes: 10 });
    const inst = createInstitution(a, { name: 'Test University' });
    if (isErr(inst)) throw new Error(inst.error.message);
    const term = createTerm(a, inst.value, {
      name: 'Fall 2026', kind: 'fall',
      startsOn: calendarDate('2026-09-21'), endsOn: calendarDate('2027-01-15'), week1StartsOn: calendarDate('2026-09-21'),
    });
    if (isErr(term)) throw new Error(term.error.message);
    const course = createCourse(a, term.value, { title: 'Calculus I', code: 'MAT 1001', priorityWeight: 1 });
    if (isErr(course)) throw new Error(course.error.message);
    const topic = addTopic(a, course.value, { title: 'Integrals', weekNo: 5 });
    if (isErr(topic)) throw new Error(topic.error.message);

    const ctx = systemContext(a.now);
    const document = a.store.repo('document').insert(ctx, {
      course_id: course.value, filename: 'calculus.pdf', mime: 'application/pdf',
      byte_size: 1000, blob_hash: 'hash', page_count: 1, ingest_state: 'parsed',
    } as never);
    if (isErr(document)) throw new Error(document.error.message);
    const page = a.store.repo('document_page').insert(ctx, {
      document_id: String(document.value.id), page_no: 1, text_layer: CHAPTER,
    } as never);
    if (isErr(page)) throw new Error(page.error.message);

    const started = await startStudy(a, { nodeId: topic.value.nodeId });
    if (isErr(started)) throw new Error(started.error.message);

    const checking = await beginCheck(a, { sessionId: started.value.id, count: 2 });
    expect(checking.ok).toBe(true);
    if (!checking.ok) return;

    expect(checking.value.checks).toHaveLength(2);
    const fromBook = checking.value.checks.filter((c) => c.fromBook !== null);
    const written = checking.value.checks.filter((c) => c.fromBook === null);

    expect(fromBook).toHaveLength(1);
    expect(written).toHaveLength(1);
    expect(fromBook[0]?.fromBook?.page).toBe(1);
    expect(fromBook[0]?.prompt).toContain('Evaluate the integral');

    a.close();
  });
});

describe('"I studied it — test me", and the gate', () => {
  it('goes straight to the questions, and a pass makes the topic learned', async () => {
    addQuestion(1, { answerKey: 'accumulated change' });
    const started = await startStudy(app, { nodeId, mode: 'test', count: 1 });
    if (isErr(started)) throw new Error(started.error.message);
    expect(started.value.state).toBe('checking');

    answerCheck(app, { sessionId: started.value.id, ord: 1, responseText: 'Accumulated change' });
    const marked = await submitCheck(app, started.value.id);
    if (isErr(marked)) throw new Error(marked.error.message);
    expect(marked.value.gate?.passed).toBe(true);
    expect(marked.value.session.gate?.state).toBe('learned');
  });

  it('a failed check sends the topic back to reading, and the check stays shut until it is read', async () => {
    addQuestion(1, { answerKey: 'accumulated change' });
    addQuestion(2, { answerKey: 'accumulated change' });
    addBook('calc-book.pdf', ['Integrals: the definite integral measures accumulated change.', 'More on integrals.', 'Exercises.']);

    const started = await startStudy(app, { nodeId, mode: 'test', count: 1 });
    if (isErr(started)) throw new Error(started.error.message);
    // Left blank: marked as nought by rule, with no model needed.
    const marked = await submitCheck(app, started.value.id);
    if (isErr(marked)) throw new Error(marked.error.message);
    expect(marked.value.gate?.passed).toBe(false);
    expect(marked.value.session.gate?.state).toBe('reread');

    // "Test me" again is refused: the reading comes first.
    const again = await startStudy(app, { nodeId, mode: 'test' });
    expect(isErr(again) && again.error.kind).toBe('conflict');

    // A reading session opens; the check refuses until pages are actually read.
    const reading = await startStudy(app, { nodeId });
    if (isErr(reading)) throw new Error(reading.error.message);
    expect(reading.value.state).toBe('reading');
    const tooSoon = await beginCheck(app, { sessionId: reading.value.id, count: 1 });
    expect(isErr(tooSoon) && tooSoon.error.message).toMatch(/read the pages again/);

    pageTurned(app, { sessionId: reading.value.id, pageNo: 1, ms: 60_000 });
    pageTurned(app, { sessionId: reading.value.id, pageNo: 2, ms: 60_000 });
    const opened = await beginCheck(app, { sessionId: reading.value.id, count: 1 });
    expect(isErr(opened)).toBe(false);
  });

  it('remembers pages chosen by hand for the topic, and opens them next time', async () => {
    const book = addBook('textbook.pdf', ['Preface', 'Integrals and area', 'More', 'Exercises']);
    const first = await begin();
    const chosen = chooseReading(app, { sessionId: first.id, documentId: book, firstPage: 2, lastPage: 3 });
    if (isErr(chosen)) throw new Error(chosen.error.message);
    abandonStudy(app, first.id);

    const next = await begin();
    expect(next.reading?.firstPage).toBe(2);
    expect(next.reading?.lastPage).toBe(3);
  });
});

describe('a check asks what has not been asked', () => {
  it('does not bring back the questions of a check closed without handing in, and says when it has to', async () => {
    const all = [addQuestion(1), addQuestion(2), addQuestion(3)];
    const first = await begin();
    const one = await beginCheck(app, { sessionId: first.id, count: 2 });
    if (isErr(one)) throw new Error(one.error.message);
    const shown = one.value.checks.map((c) => c.questionId);
    const notShown = all.find((id) => !shown.includes(id));
    expect(one.value.repeats).toBe(0);
    abandonStudy(app, first.id);

    clock.advance(10);
    const second = await begin();
    const two = await beginCheck(app, { sessionId: second.id, count: 2 });
    if (isErr(two)) throw new Error(two.error.message);
    const asked = two.value.checks.map((c) => c.questionId);
    // The one never shown comes first; with no model here to write another, one repeat — and it is said.
    expect(asked[0]).toBe(notShown);
    expect(shown).toContain(asked[1]);
    expect(two.value.repeats).toBe(1);
  });
});

describe('written questions first, and choices that can be several', () => {
  function addChoice(n: number, correct: readonly number[]): { id: string; options: string[] } {
    const id = addQuestion(n, { kind: 'mcq' });
    const options = ['A', 'B', 'C', 'D'].map((letter, i) => {
      const row = app.store.repo('question_option').insert(systemContext(app.now), {
        question_id: id, ord: i, text: `${letter}. statement ${letter}`, is_correct: correct.includes(i) ? 1 : 0,
      } as never);
      if (isErr(row)) throw new Error(row.error.message);
      return String(row.value.id);
    });
    return { id, options };
  }

  it('asks a written question before a multiple-choice one when the papers set none', async () => {
    addChoice(1, [2]);
    const written = addQuestion(2);
    const session = await begin();
    const checking = await beginCheck(app, { sessionId: session.id, count: 1 });
    if (isErr(checking)) throw new Error(checking.error.message);
    expect(checking.value.checks.map((c) => c.questionId)).toEqual([written]);
  });

  it('takes any number of options and marks every right one and no wrong one', async () => {
    const one = addChoice(1, [2]);
    const two = addChoice(2, [0, 1]);
    const session = await begin();
    const checking = await beginCheck(app, { sessionId: session.id, count: 2 });
    if (isErr(checking)) throw new Error(checking.error.message);
    const ordOf = (id: string) => checking.value.checks.find((c) => c.questionId === id)!.ord;

    // The right one and a wrong one: the wrong one cancels it.
    expect(answerCheck(app, { sessionId: session.id, ord: ordOf(one.id), optionIds: [one.options[2]!, one.options[3]!] }).ok).toBe(true);
    // One of two right ones: half.
    expect(answerCheck(app, { sessionId: session.id, ord: ordOf(two.id), optionIds: [two.options[0]!, 'not-an-option'] }).ok).toBe(true);
    const marked = await submitCheck(app, session.id);
    if (isErr(marked)) throw new Error(marked.error.message);
    const byId = new Map(marked.value.session.checks.map((c) => [c.questionId, c]));
    expect(byId.get(one.id)?.optionIds).toHaveLength(2);
    expect(byId.get(one.id)?.score).toBe(0);
    expect(byId.get(one.id)?.graderNote).toMatch(/Only one option is right: C\./);
    expect(byId.get(two.id)?.optionIds).toEqual([two.options[0]]); // an id it does not have is dropped
    expect(byId.get(two.id)?.score).toBe(0.5);
  });
});

describe('a true-or-false block in the check', () => {
  function addBlock(statements: readonly [string, boolean][]): { id: string; options: string[] } {
    const row = app.store.repo('question').insert(systemContext(app.now), {
      course_id: courseId, node_id: nodeId, kind: 'true_false', level: 'foundational',
      prompt: `True or false? ${statements.length} statements, 2 points each.`,
      answer_key: statements.map(([s, t], i) => `${i + 1}. ${t ? 'True' : 'False'} — because of ${s.slice(0, 10)}`).join('\n'),
      expected_steps_json: '[]', est_minutes: 5, generated_by: 'test', content_hash: 'tf-1', retired: 0,
    } as never);
    if (isErr(row)) throw new Error(row.error.message);
    const options = statements.map(([text, isTrue], ord) => {
      const o = app.store.repo('question_option').insert(systemContext(app.now), { question_id: row.value.id, ord, text, is_correct: isTrue ? 1 : 0 } as never);
      if (isErr(o)) throw new Error(o.error.message);
      return String(o.value.id);
    });
    return { id: String(row.value.id), options };
  }

  it('closes the check, and each statement judged right is its share of the marks', async () => {
    const block = addBlock([
      ['Every continuous function on (0, 1) is bounded.', false],
      ['Every continuous function on [0, 1] is bounded.', true],
      ['If f is differentiable at a, then f is continuous at a.', true],
      ['If f is continuous at a, then f is differentiable at a.', false],
      ['The integral of a continuous function over [a, a] is zero.', true],
    ]);
    addQuestion(1);
    addQuestion(2);
    const session = await begin();
    const checking = await beginCheck(app, { sessionId: session.id, count: 3 });
    if (isErr(checking)) throw new Error(checking.error.message);
    expect(checking.value.checks.map((c) => c.kind)).toEqual(['open', 'open', 'true_false']);
    const ord = checking.value.checks[2]!.ord;

    // Four right, the first one fallen for.
    const said = { [block.options[0]!]: true, [block.options[1]!]: true, [block.options[2]!]: true, [block.options[3]!]: false, [block.options[4]!]: true };
    expect(answerCheck(app, { sessionId: session.id, ord, verdicts: said }).ok).toBe(true);
    const marked = await submitCheck(app, session.id);
    if (isErr(marked)) throw new Error(marked.error.message);
    const result = marked.value.session.checks.find((c) => c.ord === ord)!;
    expect(result.verdicts[block.options[0]!]).toBe(true);
    expect(result.score).toBeCloseTo(0.8);
    expect(result.graderNote).toBe('1. False — because of Every cont');
  });
});

describe('the tutor as plain text', () => {
  it('takes off Markdown and display delimiters and lifts the closing Page line', async () => {
    const { tidyTutorText } = await import('./study.ts');
    const tidy = tidyTutorText('**1.** Correct.\n\n\n$$y = 1$$ holds.\nPage: Example 3, part 2');
    expect(tidy).toEqual({ answer: '1. Correct.\n\n$y = 1$ holds.', pointsAt: 'Example 3, part 2' });
    expect(tidyTutorText('{"answer":"From JSON","pointsAt":null}').answer).toBe('From JSON');
    expect(tidyTutorText('No page here.\nPage: none').pointsAt).toBeNull();
  });
});

describe('a reading whose document is removed', () => {
  it('finds its pages again in what is left, instead of opening the removed file', async () => {
    const old = addBook('week3-old.pdf', [CONTENTS, CHAPTER, 'More about the integral of a sum.']);
    const session = await begin();
    expect(session.reading?.documentId).toBe(old);

    const fresh = addBook('week3-new.pdf', [CHAPTER, 'More about the integral of a sum.']);
    const { removeDocument } = await import('./documents.ts');
    expect(removeDocument(app, old).ok).toBe(true);

    const { studyView } = await import('./study.ts');
    expect(studyView(app, session.id)?.reading?.documentId).toBe(fresh);
  });
});

describe('the week in a lecturer\'s file name', () => {
  it('is read from the names lecturers give their handouts, and not from other numbers', async () => {
    const { weekOfFile } = await import('./study.ts');
    expect(weekOfFile('Week 3.pdf')).toBe(3);
    expect(weekOfFile('week-2b.pdf')).toBe(2);
    expect(weekOfFile('hafta_4_notlar.pdf')).toBe(4);
    expect(weekOfFile('MATH201_mid_2030.pdf')).toBeNull();
    expect(weekOfFile('course-01012030.pdf')).toBeNull();
  });
});

describe('a page count an imported bundle declared', () => {
  it('does not materialise more pages than a real document can have', () => {
    // The second file claims 25 000 pages but carries two. The notes-as-one-book must stop at the
    // bound a real document can reach (the anchor schema's 20 000), not allocate one object per
    // claimed page — a crafted bundle could otherwise claim billions and exhaust the heap.
    const body = (s: string) => `${s}\nThe method is shown on worked examples with every step written out in full for the class, and each example ends with a short remark on what to watch for.`;
    const ctx = systemContext(app.now);
    const mkNotes = (filename: string, pages: string[], declared: number): string => {
      const made = app.store.repo('document').insert(ctx, {
        course_id: courseId, filename, mime: 'application/pdf', byte_size: 1000,
        blob_hash: `hash-${filename}`, page_count: declared, ingest_state: 'parsed', role: 'lecturer_notes',
      } as never);
      if (isErr(made)) throw new Error(made.error.message);
      const id = String(made.value.id);
      pages.forEach((text, i) => app.store.repo('document_page').insert(ctx, { document_id: id, page_no: i + 1, text_layer: text } as never));
      return id;
    };
    mkNotes('week01.pdf', [body('Vectors and Matrices'), body('Dot Product of two vectors')], 2);
    const w2 = mkNotes('week02.pdf', [body('Matrix Algebra'), body('Matrix Operations and products')], 25_000);
    const t1 = addTopic(app, courseId, { title: 'Vectors and Matrices; Dot Product', weekNo: 1 });
    const t2 = addTopic(app, courseId, { title: 'Matrix Algebra; Matrix Operations', weekNo: 2 });
    if (isErr(t1) || isErr(t2)) throw new Error('topics not added');

    // The last week reads to the end of the notes there are — which is the clamped count, not 25 000.
    const plan = readingPlanFor(app, courseId, t2.value.nodeId);
    expect(plan?.parts.map((p) => [p.documentId, p.firstPage, p.lastPage])).toEqual([[w2, 1, 20_000]]);
  });
});
