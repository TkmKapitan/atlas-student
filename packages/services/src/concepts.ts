/**
 * Before a question: does the student know the ideas it rests on? If not, teach them first.
 *
 * A question that names "supremum" tests two things at once — whether the student knows what a
 * supremum is, and whether they can use it. Failing it says nothing about which. So before a
 * practice question is shown, the ideas it names are found (kernel: `conceptsIn`, over a glossary
 * built for the course) and each one is in one of four states:
 *
 *   - **known** — shown already: a question that used it was answered well, the topic's check was
 *     passed, or the student explained it correctly when asked;
 *   - **unchecked** — never shown either way: the student is asked to say what it means, in a line,
 *     or to admit they do not know;
 *   - **unknown** — they said so, or their line was wrong: it is taught before the question;
 *   - **taught** — the lesson was read and its quick check passed; the question can come.
 *
 * The lesson is the course's own material first — the definition as the lecturer wrote it on the
 * board, the definition as the book prints it, the worked examples from the student's own notes —
 * and then, where a model is available, a plain-words explanation, one small example and one quick
 * check question, written from that definition and kept so it is written once.
 */

import { z } from 'zod';
import { ok, err, isErr, atlasError, type Result, type AtlasError, type AiTask } from '@atlas/contracts';
import {
  LEXICON,
  groupsOf,
  conceptsIn,
  conceptKey,
  termPattern,
  definedTerm,
  parseBookDefinitions,
  notesDefinitions,
  bookSections,
  assignSections,
  type BookSection,
  matchTopic,
  fold,
  type BookPage,
} from '@atlas/kernel';
import { studentContext } from '@atlas/store';
import type { AtlasApp } from './app.ts';
import { listTopics } from './setup.ts';
import { documentText } from './intake.ts';
import { num, parseJson } from './util.ts';
import { MATH_NOTATION } from './notation.ts';
import { GUIDE_FEEDBACK } from './pedagogy.ts';

export interface ConceptDefinition {
  readonly text: string;
  /** "Definition 3.2.4" in the book, or null for the board. */
  readonly label: string | null;
  readonly origin: 'book' | 'notes';
  readonly documentId: string | null;
  readonly filename: string | null;
  readonly page: number | null;
}

export interface GlossaryEntry {
  readonly key: string;
  readonly name: string;
  readonly pattern: RegExp;
  readonly definitions: readonly ConceptDefinition[];
  /** Worked examples from the student's own notes that use it. */
  readonly examples: readonly string[];
}

export type ConceptStateName = 'unchecked' | 'known' | 'unknown' | 'taught';

export interface ConceptLesson {
  readonly plain: string | null;
  readonly example: string | null;
  readonly check: { readonly prompt: string; readonly answer: string } | null;
  readonly model: string | null;
}

export interface ConceptView {
  readonly key: string;
  readonly name: string;
  readonly state: ConceptStateName;
  readonly why: string;
  readonly definitions: readonly ConceptDefinition[];
  readonly examples: readonly string[];
  readonly lesson: ConceptLesson | null;
}

export interface PrimerView {
  readonly courseId: string;
  readonly concepts: readonly ConceptView[];
  /** True when nothing needs checking or teaching before the questions. */
  readonly ready: boolean;
}

/** Books are documents of this many pages or more on the course; anything shorter is a handout. */
export const BOOK_MIN_PAGES = 40;
const KNOWN_FOR_DAYS = 120;
const GENERIC_TERMS = new Set(['function', 'set', 'sets', 'number', 'numbers', 'relation', 'map', 'rule', 'element', 'ordered pair', 'collection']);

// --- the glossary -------------------------------------------------------------------------------

const cache = new Map<string, { signature: string; entries: GlossaryEntry[] }>();

/** The course's books: documents of book length filed under it, not photos from the pile. */
export function courseBooks(app: AtlasApp, courseId: string): { id: string; filename: string; pages: number }[] {
  const captured = new Set(app.store.repo('capture').findAll().map((c) => String(c.document_id)));
  return app.store
    .repo('document')
    .findOrThrow({ course_id: courseId })
    // A file the student marked as the book is the book, however it came in.
    .filter((d) => num(d.page_count, 0) >= BOOK_MIN_PAGES && (String(d.role) === 'book' || !captured.has(String(d.id))))
    .map((d) => ({ id: String(d.id), filename: String(d.filename), pages: num(d.page_count, 0) }));
}

export function bookPages(app: AtlasApp, documentId: string): BookPage[] {
  return app.store
    .repo('document_page')
    .findOrThrow({ document_id: documentId }, { orderBy: { column: 'page_no' } })
    .map((p) => ({ pageNo: num(p.page_no, 0), text: typeof p.text_layer === 'string' ? p.text_layer : '' }))
    .filter((p) => p.text.length > 0);
}

const sectionCache = new Map<string, { signature: string; byTopic: Map<string, BookSection[]> }>();

/**
 * The pages a syllabus week is taught on in one of the course's books, from the book's own
 * section headings (kernel: `bookSections`, `assignSections`). Null when no book of the course is
 * laid out in numbered sections or none of them fits the week.
 */
export function sectionSpan(
  app: AtlasApp,
  courseId: string,
  topicId: string,
): { documentId: string; filename: string; firstPage: number; lastPage: number; sections: string[] } | null {
  const topics = listTopics(app, courseId).map((t) => ({ id: t.id, title: t.title, weekNo: t.weekNo }));
  for (const book of courseBooks(app, courseId)) {
    const signature = `${book.pages}|${topics.map((t) => `${t.id}:${t.title}`).join('|')}`;
    let cached = sectionCache.get(book.id);
    if (!cached || cached.signature !== signature) {
      cached = { signature, byTopic: assignSections(topics, bookSections(bookPages(app, book.id))) };
      sectionCache.set(book.id, cached);
    }
    const mine = cached.byTopic.get(topicId);
    if (!mine || mine.length === 0) continue;
    // One chapter: a week is taught in one place, and a stray section elsewhere is a loose match.
    const chapters = new Map<string, BookSection[]>();
    for (const s of mine) chapters.set(s.number.split('.')[0]!, [...(chapters.get(s.number.split('.')[0]!) ?? []), s]);
    const main = [...chapters.values()].sort((a, b) => b.length - a.length || a[0]!.firstPage - b[0]!.firstPage)[0]!;
    return {
      documentId: book.id,
      filename: book.filename,
      firstPage: Math.min(...main.map((s) => s.firstPage)),
      lastPage: Math.max(...main.map((s) => s.lastPage)),
      sections: main.map((s) => `${s.number} ${s.title}`),
    };
  }
  return null;
}

function noteTexts(app: AtlasApp, courseId: string): string[] {
  return app.store
    .repo('capture')
    .findOrThrow({ course_id: courseId, state: 'sorted' })
    .map((c) => documentText(app, String(c.document_id)))
    .filter((t) => t.trim().length > 0);
}

/**
 * Every idea this course asks about, with what the course's own material says about it. Built
 * from the lexicon of the subjects the course teaches, widened by the terms its books and the
 * board define. Cached until a book or a photo is added.
 */
export function courseGlossary(app: AtlasApp, courseId: string): GlossaryEntry[] {
  const books = courseBooks(app, courseId);
  const notes = app.store.repo('capture').count({ course_id: courseId, state: 'sorted' });
  const signature = `${books.map((b) => `${b.id}:${b.pages}`).join(',')}|${notes}`;
  const hit = cache.get(courseId);
  if (hit && hit.signature === signature) return hit.entries;

  const topics = listTopics(app, courseId);
  const outcomes = app.store.repo('course_outcome').findOrThrow({ course_id: courseId }).map((o) => String(o.text));
  const groups = groupsOf([...topics.map((t) => t.title), ...outcomes].join('\n'));

  const entries: { key: string; name: string; pattern: RegExp; definitions: ConceptDefinition[]; examples: string[] }[] = LEXICON.filter((l) =>
    groups.has(l.group),
  ).map((l) => ({ key: l.key, name: l.name, pattern: l.pattern, definitions: [], examples: [] }));

  const place = (term: string, def: ConceptDefinition): void => {
    const folded = fold(term);
    const existing = entries.find((e) => e.pattern.test(folded));
    if (existing) {
      if (existing.definitions.length < 3 && !existing.definitions.some((d) => d.origin === def.origin && d.label === def.label)) existing.definitions.push(def);
      return;
    }
    const clean = term.trim().toLowerCase();
    if (clean.length < 3 || clean.length > 40 || clean.split(/\s+/).length > 5 || GENERIC_TERMS.has(clean)) return;
    entries.push({ key: conceptKey(clean), name: clean, pattern: termPattern(clean), definitions: [def], examples: [] });
  };

  // The lecturer's own definitions first: the board is what the exam is written from.
  const texts = noteTexts(app, courseId);
  for (const text of texts) {
    for (const d of notesDefinitions(text, definedTerm)) {
      place(d.term, { text: d.text, label: null, origin: 'notes', documentId: null, filename: null, page: null });
    }
  }
  for (const book of books) {
    for (const d of parseBookDefinitions(bookPages(app, book.id), definedTerm)) {
      if (!d.term) continue;
      place(d.term, { text: d.text, label: `Definition ${d.label}`, origin: 'book', documentId: book.id, filename: book.filename, page: d.pageNo });
    }
  }

  // Worked examples from the notes that use each idea.
  for (const text of texts) {
    for (const line of text.split(/\r?\n/)) {
      if (!/^\s*(example|ex\.|örnek|ornek)\b/i.test(line)) continue;
      const folded = fold(line);
      for (const entry of entries) {
        if (entry.examples.length < 3 && entry.pattern.test(folded)) entry.examples.push(line.replace(/\$+/g, '').trim().slice(0, 300));
      }
    }
  }

  cache.set(courseId, { signature, entries });
  return entries;
}

/** The ideas a question needs, from the course's glossary. */
export function conceptsFor(app: AtlasApp, courseId: string, text: string, max = 3): GlossaryEntry[] {
  return conceptsIn(text, courseGlossary(app, courseId), max);
}

// --- what the student knows ---------------------------------------------------------------------

function stateRow(app: AtlasApp, courseId: string, key: string): Record<string, unknown> | undefined {
  return app.store.repo('concept_state').findOne({ course_id: courseId, concept_key: key });
}

function lessonOf(row: Record<string, unknown> | undefined): ConceptLesson | null {
  return row?.lesson_json ? parseJson<ConceptLesson | null>(row.lesson_json, null) : null;
}

/**
 * What is known about the student and one idea. A recorded verdict wins while it is recent; with
 * none, the evidence decides: a question that used it answered well, or the topic's check passed.
 */
export function conceptState(app: AtlasApp, courseId: string, entry: GlossaryEntry): { state: ConceptStateName; why: string } {
  const row = stateRow(app, courseId, entry.key);
  if (row && String(row.state) !== 'unchecked') {
    const state = String(row.state) as ConceptStateName;
    const at = String(row.checked_at ?? row.taught_at ?? row.updated_at);
    const fresh = Date.parse(app.now) - Date.parse(at) < KNOWN_FOR_DAYS * 86_400_000;
    if (state !== 'known' || fresh) return { state, why: String(row.reason ?? '') };
  }

  // Shown in another course: an idea the student knows does not stop being known at the door of
  // the next classroom.
  for (const other of app.store.repo('concept_state').findOrThrow({ concept_key: entry.key })) {
    if (String(other.course_id) === courseId) continue;
    const state = String(other.state);
    if (state !== 'known' && state !== 'taught') continue;
    const at = String(other.checked_at ?? other.taught_at ?? other.updated_at);
    if (Date.parse(app.now) - Date.parse(at) >= KNOWN_FOR_DAYS * 86_400_000) continue;
    const course = app.store.repo('course').findById(String(other.course_id));
    return { state: 'known', why: `Shown in ${course ? String(course.code ?? course.title) : 'another course'}.` };
  }

  // A question that used the idea, answered well.
  const used = app.store.db.all(
    `SELECT q.prompt, a.score, a.max_score, a.submitted_at FROM attempt a JOIN question q ON q.id = a.question_id
      WHERE q.course_id = ? AND a.deleted_at IS NULL AND a.score IS NOT NULL ORDER BY a.submitted_at DESC LIMIT 300`,
    [courseId],
  ) as { prompt: string; score: number; max_score: number | null; submitted_at: string | null }[];
  const good = used.find((u) => entry.pattern.test(fold(u.prompt)) && u.score / (u.max_score && u.max_score > 0 ? u.max_score : 1) >= 0.7);
  if (good) return { state: 'known', why: `You answered a question that uses it well${good.submitted_at ? ` on ${good.submitted_at.slice(0, 10)}` : ''}.` };

  // The topic it belongs to, checked and passed.
  const topics = listTopics(app, courseId).filter((t) => t.nodeId !== null);
  const match = matchTopic(entry.name, topics.map((t) => ({ id: t.id, title: t.title, weekNo: t.weekNo })));
  const topic = match ? topics.find((t) => t.id === match.topicId) : undefined;
  if (topic?.nodeId) {
    const gate = app.store.repo('study_gate').findOne({ node_id: topic.nodeId });
    if (gate && String(gate.state) === 'learned') return { state: 'known', why: `You passed the check on “${topic.title.split(/[:.]/)[0]}”.` };
  }
  return { state: 'unchecked', why: 'Not shown either way yet.' };
}

function view(app: AtlasApp, courseId: string, entry: GlossaryEntry): ConceptView {
  const { state, why } = conceptState(app, courseId, entry);
  return {
    key: entry.key,
    name: entry.name,
    state,
    why,
    definitions: entry.definitions,
    examples: entry.examples,
    lesson: lessonOf(stateRow(app, courseId, entry.key)),
  };
}

/**
 * The ideas a set of questions rests on, and where the student stands on each.
 *
 * Only ideas this course's own material defines. "dy/dx" in a differential-equations question
 * rests on the derivative, but the derivative is Calculus I's to teach and to ask about; asking
 * it again before every check here, when the week's notes never define it, tests the wrong course
 * — and the lesson it would give has nothing of this course's own to teach from.
 */
export function primerFor(app: AtlasApp, courseId: string, questionIds: readonly string[]): PrimerView {
  const seen = new Map<string, GlossaryEntry>();
  for (const id of questionIds.slice(0, 20)) {
    const q = app.store.repo('question').findById(id);
    if (!q) continue;
    for (const entry of conceptsFor(app, courseId, String(q.prompt))) seen.set(entry.key, entry);
  }
  const concepts = [...seen.values()]
    .filter((e) => e.definitions.length > 0)
    .map((e) => view(app, courseId, e));
  return { courseId, concepts, ready: concepts.every((c) => c.state === 'known' || c.state === 'taught') };
}

function record(app: AtlasApp, courseId: string, entry: GlossaryEntry, patch: Record<string, unknown>): void {
  const ctx = studentContext(app.now);
  const row = stateRow(app, courseId, entry.key);
  if (row) app.store.repo('concept_state').update(ctx, String(row.id), patch as never);
  else app.store.repo('concept_state').insert(ctx, { course_id: courseId, concept_key: entry.key, name: entry.name, ...patch } as never);
}

function entryOf(app: AtlasApp, courseId: string, key: string): GlossaryEntry | null {
  return courseGlossary(app, courseId).find((e) => e.key === key) ?? null;
}

export const conceptCheckInput = z.object({
  courseId: z.string().min(1).max(64),
  key: z.string().min(1).max(80),
  /** What the student says it means; null for "I don't know". */
  answer: z.string().trim().max(2000).nullable().default(null),
});

const checkSchema = z.object({
  correct: z.boolean(),
  feedback: z.string().max(800).default(''),
});

export interface ConceptCheckResult {
  readonly concept: ConceptView;
  /** Null when no model could mark the line: the reference is shown and the student marks it. */
  readonly correct: boolean | null;
  readonly feedback: string | null;
}

/** The student says what an idea means, or that they do not know. */
export async function checkConcept(app: AtlasApp, raw: unknown): Promise<Result<ConceptCheckResult, AtlasError>> {
  const parsed = conceptCheckInput.safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', 'that is not an answer about an idea'));
  const { courseId, key, answer } = parsed.data;
  const entry = entryOf(app, courseId, key);
  if (!entry) return err(atlasError('not_found', 'no such idea in this course'));

  if (answer === null || answer.length === 0) {
    record(app, courseId, entry, { state: 'unknown', reason: 'You said you do not know it yet.', checked_at: app.now });
    return ok({ concept: view(app, courseId, entry), correct: false, feedback: null });
  }

  const reference = entry.definitions[0]?.text ?? null;
  const task: AiTask<z.infer<typeof checkSchema>> = {
    kind: 'grade_steps',
    schema: checkSchema,
    messages: [
      {
        role: 'user',
        content: [
          `A student was asked what "${entry.name}" means, in their own words.`,
          reference ? `The course's definition: ${reference}` : 'Use the standard university definition.',
          `They wrote: ${answer}`,
          '',
          'Is the essential idea right? Wording does not matter; a missing condition that changes the',
          'meaning does. Return { correct, feedback } — feedback one or two sentences, naming what is',
          'missing if anything.',
          GUIDE_FEEDBACK,
        ].join('\n'),
      },
    ],
    hints: { requires: ['structured'], sensitivity: ['coursework', 'student_response'] },
  };
  const marked = await app.ai.run(task);
  if (isErr(marked)) {
    return ok({ concept: view(app, courseId, entry), correct: null, feedback: 'No marker is available — compare yours with the definition below and say whether you had it.' });
  }
  const correct = marked.value.data.correct;
  record(app, courseId, entry, {
    state: correct ? 'known' : 'unknown',
    reason: correct ? 'You explained it correctly.' : `Your explanation missed something: ${marked.value.data.feedback}`.slice(0, 500),
    checked_at: app.now,
  });
  return ok({ concept: view(app, courseId, entry), correct, feedback: marked.value.data.feedback || null });
}

export const conceptVerdictInput = z.object({
  courseId: z.string().min(1).max(64),
  key: z.string().min(1).max(80),
  /** known: "I had it" after comparing; taught: the lesson's check went right; unknown: it did not. */
  verdict: z.enum(['known', 'taught', 'unknown']),
});

/** The student's own verdict: after comparing with the definition, or after the lesson's check. */
export function setConceptVerdict(app: AtlasApp, raw: unknown): Result<ConceptView, AtlasError> {
  const parsed = conceptVerdictInput.safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', 'say known, taught or unknown'));
  const { courseId, key, verdict } = parsed.data;
  const entry = entryOf(app, courseId, key);
  if (!entry) return err(atlasError('not_found', 'no such idea in this course'));
  const reasons = {
    known: 'You compared your explanation with the definition and had it.',
    taught: 'You read the lesson and got its check right.',
    unknown: 'Not yet — read the lesson again.',
  };
  record(app, courseId, entry, {
    state: verdict,
    reason: reasons[verdict],
    ...(verdict === 'taught' ? { taught_at: app.now } : { checked_at: app.now }),
  });
  return ok(view(app, courseId, entry));
}

const lessonSchema = z.object({
  plain: z.string().min(10).max(1500),
  example: z.string().min(5).max(1500),
  check: z.object({ prompt: z.string().min(5).max(600), answer: z.string().min(1).max(1000) }),
});

/**
 * The lesson for one idea: the course's own definitions and examples, and — written once, from
 * those definitions — a plain explanation, a small example and a quick check.
 */
export async function teachConcept(app: AtlasApp, courseId: string, key: string): Promise<Result<ConceptView, AtlasError>> {
  const entry = entryOf(app, courseId, key);
  if (!entry) return err(atlasError('not_found', 'no such idea in this course'));
  const existing = lessonOf(stateRow(app, courseId, key));
  if (existing?.plain) return ok(view(app, courseId, entry));

  const course = app.store.repo('course').findById(courseId);
  const task: AiTask<z.infer<typeof lessonSchema>> = {
    kind: 'explain_concept',
    schema: lessonSchema,
    messages: [
      {
        role: 'user',
        content: [
          `Course: ${String(course?.title ?? '')}. Idea: ${entry.name}.`,
          ...entry.definitions.map((d) => `${d.origin === 'notes' ? "The lecturer's definition" : `The book's ${d.label ?? 'definition'}`}: ${d.text}`),
          ...(entry.examples.length > 0 ? ['Examples from the class notes:', ...entry.examples.map((x) => `- ${x}`)] : []),
          '',
          'Teach this idea to a student who does not know it yet, staying faithful to the definitions above.',
          'Return { plain: what it means in plain words and why the conditions are there (a short paragraph),',
          'example: one small worked example, check: { prompt: one short question that shows whether they',
          'understood it, answer: its answer } }. Use the language of the definitions.',
          MATH_NOTATION,
        ].join('\n'),
      },
    ],
    hints: { requires: ['structured'], sensitivity: ['coursework'] },
  };

  const written = await app.ai.run(task);
  const lesson: ConceptLesson = isErr(written)
    ? {
        plain: null,
        example: entry.examples[0] ?? null,
        check: entry.definitions[0]
          ? { prompt: `Without looking, write the definition of ${entry.name}. Then compare it with the one above.`, answer: entry.definitions[0].text }
          : null,
        model: null,
      }
    : { ...written.value.data, model: written.value.report.route.model };

  // Only a written lesson is kept: a fallback is rebuilt for free, and a model may be there next time.
  if (!isErr(written)) record(app, courseId, entry, { lesson_json: JSON.stringify(lesson) });

  return ok({ ...view(app, courseId, entry), lesson });
}

/** After a practice answer: a question answered well shows the ideas it used are known. */
export function creditConcepts(app: AtlasApp, courseId: string, prompt: string, score: number): void {
  if (score < 0.7) return;
  for (const entry of conceptsFor(app, courseId, prompt)) {
    record(app, courseId, entry, { state: 'known', reason: 'You used it correctly in a practice question.', checked_at: app.now });
  }
}
