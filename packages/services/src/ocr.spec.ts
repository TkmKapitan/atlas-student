/**
 * OCR as the student experiences it: import a photographed book, read it, check it, keep it.
 *
 * These run through the real store, the real ingestion pipeline and the real orchestrator, with
 * a scripted vision provider standing in for the local model. What is being asserted is not
 * that transcription "works" — that is the ingestion package's job — but the rules around it:
 * work is committed page by page, nothing is re-read, the image the model saw is kept, and text
 * the readings disagreed about never turns into a course fact until a person says it may.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  ok,
  isErr,
  instant,
  fixedClock,
  calendarDate,
  type Result,
  type AtlasError,
  type Provider,
  type Capability,
  type CompletionRequest,
  type CompletionResponse,
  type EmbedResponse,
  type HealthState,
  type ModelDescriptor,
} from '@atlas/contracts';
import { ProviderRegistry, type ModelEntry } from '@atlas/ai';
import {
  makeImagePdf,
  textLikePage,
  blankPage,
  type SyllabusFacts,
} from '@atlas/ingestion';
import { AtlasApp } from './app.ts';
import { ensureProfile, createInstitution, createTerm, createCourse } from './setup.ts';
import { importDocument } from './documents.ts';
import { runOcr, ocrStatus, confirmDocument, pageImage } from './ocr.ts';

const NOW = instant('2026-10-19T09:00:00.000Z');

/**
 * One provider covering both roles, answering by what it was sent.
 *
 * A request carrying an image is a transcription; anything else is the syllabus extractor. That
 * keeps the test honest about routing — the same registry has to satisfy a vision task and a
 * structured task — without needing two scripts to stay in step.
 */
class ScriptedModel implements Provider {
  readonly id = 'scripted';
  readonly local = true;
  readonly capabilities: ReadonlySet<Capability> = new Set([
    'text',
    'structured',
    'vision',
    'long_context',
  ]);
  readonly visionCalls: CompletionRequest[] = [];
  readonly textCalls: CompletionRequest[] = [];

  #readings: string[];
  #facts: SyllabusFacts | null;

  constructor(readings: readonly string[], facts: SyllabusFacts | null = null) {
    this.#readings = [...readings];
    this.#facts = facts;
  }

  async listModels(): Promise<Result<readonly ModelDescriptor[], AtlasError>> {
    return ok([]);
  }

  async health(): Promise<HealthState> {
    return { status: 'up', models: ['scripted'], checkedAt: instant(Date.now()) };
  }

  async complete(req: CompletionRequest): Promise<Result<CompletionResponse, AtlasError>> {
    const hasImage = req.messages.some((m) => (m.images?.length ?? 0) > 0);
    const text = hasImage
      ? (this.visionCalls.push(req), this.#readings.shift() ?? this.#readings.at(-1) ?? '')
      : (this.textCalls.push(req), JSON.stringify(this.#facts ?? {}));

    return ok({
      text,
      promptTokens: 10,
      completionTokens: 10,
      latencyMs: 1,
      model: 'scripted',
      finishReason: 'stop',
    });
  }

  async embed(): Promise<Result<EmbedResponse, AtlasError>> {
    return ok({ vectors: [], dimensions: 0, model: 'scripted', latencyMs: 0 });
  }
}

const bothRoles = (provider: string): ModelEntry => ({
  provider,
  model: 'scripted',
  roles: ['vision_ocr', 'reasoning', 'light'],
  capabilities: ['text', 'structured', 'vision', 'long_context'],
  contextTokens: 32_768,
  local: true,
  costInPerMTok: 0,
  costOutPerMTok: 0,
  enabled: true,
});

const facts = (over: Partial<SyllabusFacts> = {}): SyllabusFacts => ({
  courseTitle: null,
  courseCode: null,
  instructor: null,
  ects: null,
  credits: null,
  description: null,
  weeklyTopics: [],
  assessments: [],
  learningOutcomes: [],
  textbooks: [],
  prerequisites: [],
  confidence: 0.8,
  uncertainties: [],
  ...over,
});

let app: AtlasApp;
let model: ScriptedModel;

function open(readings: readonly string[], extracted: SyllabusFacts | null = null): AtlasApp {
  model = new ScriptedModel(readings, extracted);
  const registry = new ProviderRegistry(0);
  registry.register(model).addModels(bothRoles(model.id));

  const opened = AtlasApp.open({
    dbPath: ':memory:',
    skipGuard: true,
    autoBackup: false,
    clock: fixedClock(NOW, 'UTC'),
    registry,
  });
  if (isErr(opened)) throw new Error(opened.error.message);
  return opened.value;
}

function seedCourse(a: AtlasApp): string {
  ensureProfile(a, {
    displayName: 'Test Student',
    timeZone: 'UTC',
    dailyCapacityMin: 180,
    prepMinutes: 45,
    bufferMinutes: 10,
  });
  const inst = createInstitution(a, { name: 'Test University' });
  if (isErr(inst)) throw new Error(inst.error.message);
  const term = createTerm(a, inst.value, {
    name: 'Fall 2026',
    kind: 'fall',
    startsOn: calendarDate('2026-09-21'),
    endsOn: calendarDate('2027-01-15'),
    week1StartsOn: calendarDate('2026-09-21'),
  });
  if (isErr(term)) throw new Error(term.error.message);
  const course = createCourse(a, term.value, { title: 'Untitled course', priorityWeight: 1 });
  if (isErr(course)) throw new Error(course.error.message);
  return course.value;
}

/** Import a photographed book with no text layer, exactly as the upload route would. */
async function importPhotographed(a: AtlasApp, courseId: string, pageCount: number): Promise<string> {
  const pages = Array.from({ length: pageCount }, () => textLikePage(1200, 1600, 28));
  const imported = await importDocument(a, {
    data: makeImagePdf(pages),
    filename: 'photographed-book.pdf',
    courseId,
    // Extraction has nothing to read yet: the pages are pictures.
    extract: false,
  });
  if (isErr(imported)) throw new Error(imported.error.message);
  expect(imported.value.ingest.state).toBe('needs_review');
  expect(imported.value.ingest.pagesNeedingOcr).toHaveLength(pageCount);
  return imported.value.ingest.documentId;
}

const READING = [
  'Chapter 4: The Derivative',
  'The derivative of a function measures its instantaneous rate of change.',
  'We begin with the difference quotient and take the limit as h approaches zero.',
].join('\n');

afterEach(() => {
  app?.close();
});

describe('reading a photographed book', () => {
  beforeEach(() => {
    app = open([]);
  });

  it('reports every page as waiting to be read before anything runs', async () => {
    const documentId = await importPhotographed(app, seedCourse(app), 3);

    const status = ocrStatus(app, documentId);
    if (isErr(status)) throw new Error(status.error.message);

    expect(status.value.totalPages).toBe(3);
    expect(status.value.pagesPending).toBe(3);
    expect(status.value.more).toBe(true);
    expect(status.value.pages.every((p) => p.state === 'pending')).toBe(true);
  });

  it('commits one page at a time so an interrupted run keeps its work', async () => {
    app = open([READING, READING]);
    const documentId = await importPhotographed(app, seedCourse(app), 3);

    const first = await runOcr(app, { documentId, limit: 1 });
    if (isErr(first)) throw new Error(first.error.message);

    expect(first.value.pagesDone).toBe(1);
    expect(first.value.more).toBe(true);

    // Exactly one page's worth of inference — two readings of one page, not of three.
    expect(model.visionCalls).toHaveLength(2);

    // And it is durable: a fresh status read sees the finished page.
    const status = ocrStatus(app, documentId);
    if (isErr(status)) throw new Error(status.error.message);
    expect(status.value.pages[0]!.state).toBe('transcribed');
    expect(status.value.pages[1]!.state).toBe('pending');
  });

  it('never reads a page it has already read', async () => {
    app = open([READING, READING]);
    const documentId = await importPhotographed(app, seedCourse(app), 2);

    await runOcr(app, { documentId, limit: 1 });
    const callsAfterFirst = model.visionCalls.length;

    const second = await runOcr(app, { documentId, limit: 1 });
    if (isErr(second)) throw new Error(second.error.message);

    expect(second.value.pagesDone).toBe(2);
    expect(second.value.more).toBe(false);
    expect(model.visionCalls.length).toBe(callsAfterFirst + 2);

    // A third call has nothing left to do and must not spend another inference on it.
    await runOcr(app, { documentId });
    expect(model.visionCalls.length).toBe(callsAfterFirst + 2);
  });

  it('stores the transcription as the page text, with chunks to search', async () => {
    app = open([READING, READING]);
    const documentId = await importPhotographed(app, seedCourse(app), 1);

    await runOcr(app, { documentId });

    const page = app.store.repo('document_page').findOne({ document_id: documentId, page_no: 1 });
    expect(String(page!.text_layer)).toBe(READING);

    const chunks = app.store.repo('document_chunk').findOrThrow({ document_id: documentId });
    expect(chunks.length).toBeGreaterThan(0);
    expect(String(chunks[0]!.text)).toContain('derivative');
  });

  it('keeps the exact image the model was shown', async () => {
    app = open([READING, READING]);
    const documentId = await importPhotographed(app, seedCourse(app), 1);
    await runOcr(app, { documentId });

    const image = pageImage(app, documentId, 1);
    if (isErr(image)) throw new Error(image.error.message);

    // A PNG, and the same bytes that went to the provider.
    expect([...image.value.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    const sent = model.visionCalls[0]!.messages.find((m) => m.images?.length)!.images![0]!;
    expect(Buffer.from(image.value).toString('base64')).toBe(sent);
  });

  it('records an OCR row for the audit trail, whatever the outcome', async () => {
    app = open([READING, READING]);
    const documentId = await importPhotographed(app, seedCourse(app), 1);
    await runOcr(app, { documentId });

    const page = app.store.repo('document_page').findOne({ document_id: documentId, page_no: 1 });
    const rows = app.store.repo('ocr_result').findOrThrow({ document_page_id: String(page!.id) });

    expect(rows).toHaveLength(1);
    expect(String(rows[0]!.engine)).toBe('vision-2pass');
    expect(Number(rows[0]!.confidence)).toBe(1);
  });

  it('leaves a blank page alone without spending a model call on it', async () => {
    app = open(['Invented prose about a page with nothing on it.']);
    const courseId = seedCourse(app);

    const imported = await importDocument(app, {
      data: makeImagePdf([blankPage(1200, 1600)]),
      filename: 'blank.pdf',
      courseId,
      extract: false,
    });
    if (isErr(imported)) throw new Error(imported.error.message);

    const result = await runOcr(app, { documentId: imported.value.ingest.documentId });
    if (isErr(result)) throw new Error(result.error.message);

    expect(model.visionCalls).toHaveLength(0);
    expect(result.value.pages[0]!.state).toBe('unreadable');
    expect(result.value.pages[0]!.notes.join(' ')).toMatch(/blank/i);
  });
});

describe('what a reading is allowed to change', () => {
  const SYLLABUS = [
    'MATH 101 — Calculus I',
    'Instructor: Dr Emmy Noether',
    'Week 1: Functions and Graphs',
    'Week 2: Limits',
  ].join('\n');

  it('takes facts from a page both readings agree on', async () => {
    app = open(
      [SYLLABUS, SYLLABUS],
      facts({
        courseTitle: 'Calculus I',
        weeklyTopics: [
          { weekNo: 1, title: 'Functions and Graphs' },
          { weekNo: 2, title: 'Limits' },
        ],
      }),
    );
    const courseId = seedCourse(app);
    const documentId = await importPhotographed(app, courseId, 1);

    const result = await runOcr(app, { documentId });
    if (isErr(result)) throw new Error(result.error.message);

    expect(result.value.pages[0]!.trusted).toBe(true);
    expect(result.value.extraction?.extracted).toBe(true);
    expect(result.value.extraction?.topicsCreated).toBe(2);
    expect(result.value.documentState).toBe('complete');

    const topics = app.store.repo('syllabus_topic').findOrThrow({ course_id: courseId });
    expect(topics.map((t) => String(t.title))).toContain('Limits');
  });

  it('takes nothing at all from a page whose readings disagree about a number', async () => {
    // The case the whole design is built around. Both readings are fluent and almost
    // identical; one of them has the wrong exam weighting in it. Neither is applied.
    const withWeight = (weight: string) =>
      [
        'MATH 101 — Assessment',
        `Midterm examination: ${weight} of the final grade.`,
        'Final examination: 50% of the final grade.',
      ].join('\n');

    app = open(
      [withWeight('40%'), withWeight('60%')],
      facts({ assessments: [{ title: 'Midterm', kind: 'midterm', weightPct: 40, scheduledAt: null }] }),
    );
    const courseId = seedCourse(app);
    const documentId = await importPhotographed(app, courseId, 1);

    const result = await runOcr(app, { documentId });
    if (isErr(result)) throw new Error(result.error.message);

    const page = result.value.pages[0]!;
    expect(page.state).toBe('transcribed'); // the text is kept, so it can be read
    expect(page.trusted).toBe(false);
    expect(page.uncertainLines.some((l) => l.alternative?.includes('60%'))).toBe(true);

    // Nothing reached the course, and the extractor was never even asked.
    expect(model.textCalls).toHaveLength(0);
    expect(result.value.extraction).toBeNull();
    expect(app.store.repo('assessment').findOrThrow({ course_id: courseId })).toHaveLength(0);
    expect(result.value.documentState).toBe('needs_review');
  });

  it('lets the student overrule the measurement, and only then takes the facts', async () => {
    const withWeight = (weight: string) =>
      [
        'MATH 101 — Assessment',
        `Midterm examination: ${weight} of the final grade.`,
        'Final examination: 50% of the final grade.',
      ].join('\n');

    app = open(
      [withWeight('40%'), withWeight('60%')],
      facts({ assessments: [{ title: 'Midterm', kind: 'midterm', weightPct: 40, scheduledAt: null }] }),
    );
    const courseId = seedCourse(app);
    const documentId = await importPhotographed(app, courseId, 1);
    await runOcr(app, { documentId });

    const confirmed = await confirmDocument(app, documentId);
    if (isErr(confirmed)) throw new Error(confirmed.error.message);

    expect(confirmed.value.documentState).toBe('complete');
    expect(confirmed.value.extraction?.extracted).toBe(true);
    expect(app.store.repo('assessment').findOrThrow({ course_id: courseId })).toHaveLength(1);
  });

  it('stores nothing from a page the reader refused to read', async () => {
    app = open(["I'm sorry, I can't help with reading this image.", 'Something else entirely.']);
    const documentId = await importPhotographed(app, seedCourse(app), 1);

    const result = await runOcr(app, { documentId });
    if (isErr(result)) throw new Error(result.error.message);

    expect(result.value.pages[0]!.state).toBe('unreadable');
    const page = app.store.repo('document_page').findOne({ document_id: documentId, page_no: 1 });
    expect(page!.text_layer ?? '').toBe('');
    expect(app.store.repo('document_chunk').findOrThrow({ document_id: documentId })).toHaveLength(0);
  });

  it('says so plainly when there is no vision model at all', async () => {
    const opened = AtlasApp.open({
      dbPath: ':memory:',
      skipGuard: true,
      autoBackup: false,
      clock: fixedClock(NOW, 'UTC'),
      registry: new ProviderRegistry(0),
    });
    if (isErr(opened)) throw new Error(opened.error.message);
    app = opened.value;

    const documentId = await importPhotographed(app, seedCourse(app), 1);
    const result = await runOcr(app, { documentId });
    if (isErr(result)) throw new Error(result.error.message);

    expect(result.value.pages[0]!.notes.join(' ')).toMatch(/pnpm ai:setup/);
    expect(result.value.documentState).toBe('needs_review');
  });

  it('refuses a second read of the same document while one is running', async () => {
    // Without this, two overlapping requests both claim the same pending page: the inference is
    // paid for twice and the document ends up with duplicated chunks and a fact extracted twice.
    app = open([READING, READING]);
    const documentId = await importPhotographed(app, seedCourse(app), 2);

    const first = runOcr(app, { documentId, limit: 1 });
    const second = await runOcr(app, { documentId, limit: 1 });

    expect(isErr(second)).toBe(true);
    if (isErr(second)) expect(second.error.kind).toBe('conflict');

    const done = await first;
    if (isErr(done)) throw new Error(done.error.message);
    expect(done.value.pagesDone).toBe(1);
    expect(model.visionCalls).toHaveLength(2);
  });

  it('refuses to work on a document that does not exist', async () => {
    app = open([READING, READING]);
    const result = await runOcr(app, { documentId: '00000000-0000-0000-0000-000000000000' });
    expect(isErr(result)).toBe(true);
  });
});
