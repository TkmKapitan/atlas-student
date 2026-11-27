/**
 * The recommended books' own problems — the ones shaped like what this lecturer asks.
 *
 * A book sets forty problems a section; a quiz has two questions. So the book's exercises are read
 * (by rule, kernel: `parseBookExercises`), each is filed under the syllabus topic its section
 * teaches, and each is scored against the questions this lecturer really set — the same ideas, the
 * same kind of task (kernel: `examLikeness`). The ones that look most like the lecturer's papers
 * go into the bank, labelled with where they are printed and what they resemble, and are asked in
 * practice, in Study's checks and in the predicted paper.
 *
 * Practice here is untimed and one question at a time, because each question is preceded by its
 * ideas (concepts.ts): known ones pass straight through, the rest are checked or taught first.
 *
 * Which books: the course's own uploads of book length. The catalogue's recommended reading is
 * listed beside them, uploaded or not, so the student can see which of the books the department
 * names ATLAS can actually read.
 */

import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ok, err, isErr, atlasError, type Result, type AtlasError, type QuestionLevel } from '@atlas/contracts';
import {
  parseBookExercises,
  bookSections,
  assignSections,
  taskForm,
  examLikeness,
  matchTopic,
  fold,
  words,
  type BookExercise,
  type LikenessRef,
} from '@atlas/kernel';
import { systemContext } from '@atlas/store';
import type { AtlasApp } from './app.ts';
import { listTopics } from './setup.ts';
import { listPastQuestions } from './past-questions.ts';
import { courseBooks, bookPages, conceptsFor, conceptState, courseGlossary, creditConcepts } from './concepts.ts';
import { loadQuestion } from './questions.ts';
import { markResponse } from './marking.ts';
import { recordAttempt } from './learning.ts';
import { dimensionFor } from './exam.ts';
import { topicReading } from './study.ts';
import { num, parseJson } from './util.ts';

/** How many of a topic's exercises are kept: the most exam-like. */
const PER_TOPIC = 6;
/** Below this an exercise is not much like anything the lecturer asked. */
const MIN_LIKENESS = 0.2;

export interface BookShelf {
  readonly uploaded: readonly { readonly documentId: string; readonly filename: string; readonly pages: number; readonly inCatalogue: boolean }[];
  /** The catalogue's recommended reading, and which of it ATLAS has. */
  readonly recommended: readonly { readonly title: string; readonly documentId: string | null }[];
}

export interface BookExerciseView {
  readonly id: string;
  readonly questionId: string;
  readonly label: string | null;
  readonly section: string | null;
  readonly page: number | null;
  readonly documentId: string;
  readonly filename: string;
  readonly prompt: string;
  readonly topic: { readonly id: string; readonly title: string; readonly weekNo: number | null } | null;
  readonly likeness: number;
  readonly why: string | null;
  readonly form: string | null;
  readonly concepts: readonly { readonly key: string; readonly name: string; readonly state: string }[];
}

// --- the shelf ----------------------------------------------------------------------------------

/**
 * "Author, Example A., Introduction to Real Analysis, 2nd ed." → its author and the words that identify
 * it. A reading list that starts "Surname, " names its author; one that does not is matched on
 * most of its distinctive words, because "analysis" and "introduction" alone are in every book.
 */
function identifying(title: string): { author: string | null; words: string[] } {
  const cleaned = title.replace(/^(textbook|supplementary books?|materials?)\s*:\s*/i, '').replace(/^\d+\s*-\s*/, '');
  const author = /^([A-Za-zÇĞİÖŞÜçğıöşü'-]{3,})\s*,/.exec(cleaned)?.[1] ?? null;
  const ws = words(cleaned).filter((w) => w.length >= 4 && !/^(edition|wiley|pearson|press|publishing|company|addison|wesley|graw|hill|international|university|sons|john|with|from|book|books)$/.test(w));
  return { author: author ? fold(author) : null, words: [...new Set(ws)].slice(0, 10) };
}

function sameBook(id: { author: string | null; words: string[] }, haystack: string): boolean {
  const found = id.words.filter((w) => haystack.includes(w)).length;
  if (id.author !== null) return haystack.includes(id.author) && found >= Math.min(2, id.words.length);
  return id.words.length >= 2 && found / id.words.length >= 0.7;
}

export function bookShelf(app: AtlasApp, courseId: string): BookShelf {
  const books = courseBooks(app, courseId).map((b) => {
    const front = bookPages(app, b.id).slice(0, 6).map((p) => p.text).join('\n');
    return { ...b, haystack: fold(`${b.filename}\n${front}`) };
  });
  const resources = app.store
    .repo('course_resource')
    .findOrThrow({ course_id: courseId })
    .map((r) => String(r.title))
    .filter((t) => !/^materials?\s*:/i.test(t) && !/lecture (notes|presentations)|instructor'?s (notes|lecture)/i.test(t));

  const matched = new Set<string>();
  const recommended = resources.map((title) => {
    const id = identifying(title);
    const hit = books.find((b) => sameBook(id, b.haystack));
    if (hit) matched.add(hit.id);
    return { title, documentId: hit?.id ?? null };
  });

  return {
    uploaded: books.map((b) => ({ documentId: b.id, filename: b.filename, pages: b.pages, inCatalogue: matched.has(b.id) })),
    recommended,
  };
}

// --- harvesting ---------------------------------------------------------------------------------

const parsedCache = new Map<string, { pages: number; exercises: BookExercise[] }>();

function exercisesOf(app: AtlasApp, documentId: string, pageCount: number): BookExercise[] {
  const hit = parsedCache.get(documentId);
  if (hit && hit.pages === pageCount) return hit.exercises;
  const exercises = parseBookExercises(bookPages(app, documentId));
  parsedCache.set(documentId, { pages: pageCount, exercises });
  return exercises;
}

/** Keyed on the book and the statement, exactly as exercises.ts keys them, so neither takes one twice. */
const exerciseHash = (documentId: string, statement: string): string =>
  createHash('sha256')
    .update(`${documentId}::${statement.toLowerCase().replace(/\s+/g, ' ').trim()}`)
    .digest('hex')
    .slice(0, 32);

function likenessRefs(app: AtlasApp, courseId: string): { refs: LikenessRef[]; names: Map<string, string> } {
  const names = new Map(courseGlossary(app, courseId).map((e) => [e.key, e.name]));
  const refs = listPastQuestions(app, courseId).map((p) => ({
    id: p.id,
    label: `${p.sourceKind === 'exam' ? '' : `${p.sourceKind} `}${p.assessmentLabel}${p.askedYear ? ` ${p.askedYear}` : ''}`.trim(),
    form: taskForm(p.prompt),
    concepts: conceptsFor(app, courseId, p.prompt, 4).map((c) => c.key),
  }));
  return { refs, names };
}

export interface HarvestResult {
  readonly books: number;
  readonly parsed: number;
  readonly kept: number;
  readonly added: number;
  readonly note: string | null;
}

/**
 * Read the course's books for their exercises and keep the most exam-like of each topic's.
 * Idempotent: an exercise already kept is re-scored, not taken twice — so adding a past question
 * re-ranks the book against it.
 */
export function harvestBookExercises(app: AtlasApp, courseId: string, options: { topicIds?: readonly string[] } = {}): HarvestResult {
  const books = courseBooks(app, courseId);
  if (books.length === 0) return { books: 0, parsed: 0, kept: 0, added: 0, note: 'No book is uploaded for this course.' };

  const topics = listTopics(app, courseId).filter((t) => t.nodeId !== null);
  const refsTopics = topics.map((t) => ({ id: t.id, title: t.title, weekNo: t.weekNo }));
  const { refs, names } = likenessRefs(app, courseId);
  const wanted = options.topicIds ? new Set(options.topicIds) : null;
  const ctx = systemContext(app.now);
  let parsed = 0;
  let kept = 0;
  let added = 0;
  const unreadable: string[] = [];

  for (const book of books) {
    const exercises = exercisesOf(app, book.id, book.pages);
    parsed += exercises.length;
    if (exercises.length === 0) {
      unreadable.push(book.filename);
      continue;
    }

    // Where each topic is read in this book — the pages Study opens for it, so a span the student
    // corrected moves the topic's exercises with it. A section's problems follow its text, so the
    // span is stretched a few pages past its end to take them in.
    const ranges: { topicId: string; first: number; last: number }[] = [];
    for (const t of topics) {
      const span = topicReading(app, courseId, t.nodeId!, t.title).span;
      if (span && span.documentId === book.id) ranges.push({ topicId: t.id, first: span.firstPage, last: span.lastPage + 4 });
    }
    // The book's own sections, lined up with the weeks (kernel: `assignSections`), decide first.
    const assigned = new Map<string, string>();
    for (const [topicId, secs] of assignSections(refsTopics, bookSections(bookPages(app, book.id)))) {
      for (const s of secs) assigned.set(s.number, topicId);
    }
    const topicAtPage = (page: number): string | null =>
      ranges.filter((r) => page >= r.first && page <= r.last).sort((a, b) => b.first - a.first)[0]?.topicId ?? null;

    // A section is filed once: by where its problems sit, else by its title.
    const sections = new Map<string, BookExercise[]>();
    for (const x of exercises) sections.set(x.section, [...(sections.get(x.section) ?? []), x]);
    const byTopic = new Map<string, { x: BookExercise; score: number; likeId: string | null; why: string; form: string; concepts: string[] }[]>();
    for (const [, items] of sections) {
      const head = items[0]!;
      const votes = new Map<string, number>();
      for (const x of items) {
        const t = topicAtPage(x.pageNo);
        if (t) votes.set(t, (votes.get(t) ?? 0) + 1);
      }
      const bySection = assigned.get(head.section) ?? null;
      const byPages = [...votes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
      const byTitle = bySection === null && byPages === null && head.sectionTitle ? matchTopic(head.sectionTitle, refsTopics) : null;
      const topicId = bySection ?? byPages ?? (byTitle && byTitle.score >= 0.4 ? byTitle.topicId : null);
      if (topicId === null || (wanted && !wanted.has(topicId))) continue;
      const match = { topicId };
      for (const x of items) {
        const concepts = conceptsFor(app, courseId, x.text, 4).map((c) => c.key);
        const form = taskForm(x.text);
        const like = examLikeness({ form, concepts, length: x.text.length }, refs, names);
        byTopic.set(match.topicId, [...(byTopic.get(match.topicId) ?? []), { x, score: like.score, likeId: like.likeId, why: like.why, form, concepts }]);
      }
    }

    for (const [topicId, items] of byTopic) {
      const topic = topics.find((t) => t.id === topicId)!;
      const ranked = items.sort((a, b) => b.score - a.score || a.x.label.localeCompare(b.x.label, undefined, { numeric: true }));
      const keep = ranked.filter((r, i) => i < PER_TOPIC && (r.score >= MIN_LIKENESS || i < 3));
      for (const r of keep) {
        const hash = exerciseHash(book.id, r.x.text);
        let question = app.store.repo('question').findOne({ content_hash: hash });
        const level: QuestionLevel = r.score >= 0.45 ? 'exam' : 'intermediate';
        if (!question) {
          const made = app.store.repo('question').insert(ctx, {
            course_id: courseId,
            node_id: topic.nodeId,
            kind: r.form === 'compute' ? 'short_answer' : 'proof',
            level,
            prompt: r.x.text,
            answer_key: null,
            expected_steps_json: '[]',
            est_minutes: Math.min(30, Math.max(5, Math.round(r.x.text.length / 40))),
            generated_by: 'book',
            origin_document_id: book.id,
            origin_page: r.x.pageNo,
            content_hash: hash,
            retired: 0,
          } as never);
          if (isErr(made)) continue;
          question = made.value;
          added++;
        }
        const values = {
          question_id: String(question.id),
          course_id: courseId,
          document_id: book.id,
          topic_id: topicId,
          label: r.x.label,
          section: r.x.sectionTitle ? `${r.x.section} ${r.x.sectionTitle}` : r.x.section,
          page_no: r.x.pageNo,
          likeness: r.score,
          like_past_id: r.likeId,
          form: r.form,
          concepts_json: JSON.stringify(r.concepts),
          why: r.why.slice(0, 500),
        };
        const existing = app.store.repo('book_exercise').findOne({ question_id: String(question.id) });
        if (existing) app.store.repo('book_exercise').update(ctx, String(existing.id), values as never);
        else app.store.repo('book_exercise').insert(ctx, values as never);
        kept++;
      }
    }
  }

  return {
    books: books.length,
    parsed,
    kept,
    added,
    note:
      unreadable.length > 0
        ? `${unreadable.join(', ')}: its exercises are not set as "Exercise 1.2.3", so they are taken from the pages you read in Study instead.`
        : null,
  };
}

// --- reading back -------------------------------------------------------------------------------

export function bookExercises(
  app: AtlasApp,
  courseId: string,
  options: { topicIds?: ReadonlySet<string> | null; limit?: number } = {},
): BookExerciseView[] {
  const topics = new Map(listTopics(app, courseId).map((t) => [t.id, t]));
  const glossary = new Map(courseGlossary(app, courseId).map((e) => [e.key, e]));
  const docs = new Map(courseBooks(app, courseId).map((b) => [b.id, b.filename]));
  return app.store
    .repo('book_exercise')
    .findOrThrow({ course_id: courseId })
    .filter((r) => !options.topicIds || (r.topic_id !== null && options.topicIds.has(String(r.topic_id))))
    .sort((a, b) => num(b.likeness) - num(a.likeness))
    .slice(0, options.limit ?? 40)
    .flatMap((r): BookExerciseView[] => {
      const q = app.store.repo('question').findById(String(r.question_id));
      if (!q || num(q.retired) === 1) return [];
      const topic = r.topic_id ? topics.get(String(r.topic_id)) : undefined;
      return [
        {
          id: String(r.id),
          questionId: String(q.id),
          label: r.label === null ? null : String(r.label),
          section: r.section === null ? null : String(r.section),
          page: r.page_no === null ? null : num(r.page_no),
          documentId: String(r.document_id),
          filename: docs.get(String(r.document_id)) ?? 'Book',
          prompt: String(q.prompt),
          topic: topic ? { id: topic.id, title: topic.title, weekNo: topic.weekNo } : null,
          likeness: num(r.likeness),
          why: r.why === null ? null : String(r.why),
          form: r.form === null ? null : String(r.form),
          concepts: parseJson<string[]>(r.concepts_json, []).flatMap((key) => {
            const entry = glossary.get(key);
            return entry ? [{ key, name: entry.name, state: conceptState(app, courseId, entry).state }] : [];
          }),
        },
      ];
    });
}

// --- practice -----------------------------------------------------------------------------------

export const practiceAnswerInput = z.object({
  questionId: z.string().min(1).max(64),
  answer: z.string().max(20_000).default(''),
  /** How long the question was on screen, as the client measured it. */
  durationMs: z.number().int().min(0).max(4 * 3_600_000).default(0),
});

export interface PracticeMarked {
  readonly score: number | null;
  readonly note: string | null;
  readonly gradedBy: string;
  readonly answerKey: string | null;
  readonly masteryAfter: number | null;
}

/** Mark one practice answer, record it as evidence, and credit the ideas it used. */
export async function answerPractice(app: AtlasApp, raw: unknown): Promise<Result<PracticeMarked, AtlasError>> {
  const parsed = practiceAnswerInput.safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', 'that is not an answer'));
  const question = loadQuestion(app, parsed.data.questionId);
  if (!question) return err(atlasError('not_found', 'no such question'));
  const row = app.store.repo('question').findById(question.id);
  const courseId = row?.course_id ? String(row.course_id) : null;

  const text = parsed.data.answer.trim();
  const marked = await markResponse(app, question, { answered: text.length > 0, responseText: text, optionId: null });
  let masteryAfter: number | null = null;
  if (marked.score !== null) {
    const recorded = recordAttempt(app, {
      nodeId: question.nodeId,
      questionId: question.id,
      mode: 'practice',
      level: question.level,
      dimension: dimensionFor(question.kind, question.level),
      score: marked.score,
      finalAnswerCorrect: marked.score >= 0.999,
      durationMs: parsed.data.durationMs,
      expectedMs: question.estMinutes * 60_000,
      confidence: marked.confidence,
      gradedBy: marked.gradedBy,
      responseText: text,
    });
    if (!isErr(recorded)) masteryAfter = recorded.value.masteryAfter;
    if (courseId) creditConcepts(app, courseId, question.prompt, marked.score);
  }
  return ok({ score: marked.score, note: marked.note, gradedBy: marked.gradedBy, answerKey: question.answerKey, masteryAfter });
}
