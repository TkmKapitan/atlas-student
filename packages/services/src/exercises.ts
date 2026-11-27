/**
 * The exercises the book itself sets.
 *
 * Every other question in this system is written: by a model, from a topic and a difficulty, or
 * by hand. These are found. A textbook ends its sections with the problems it wants the reader to
 * work, and those problems are better than anything a model will invent for three reasons — they
 * were written by someone who knew the whole course, they are the ones the exam is likely modelled
 * on, and they are the ones the student was going to sit down and do anyway.
 *
 * Two design decisions are worth stating, because both are the opposite of what the rest of the
 * question pipeline does.
 *
 * **This extracts, it does not author.** The task kind is `extract_document_structure`, which puts
 * the analyst persona in front of the model rather than the author — and the author persona is
 * explicitly forbidden from reproducing existing questions, which is exactly what this needs to
 * do. That is not a loophole; it is the right persona for the job. Reporting what a page says is
 * an analyst's work, and the statement that comes back is the book's, verbatim.
 *
 * **No answer key is stored.** The book prints problems and keeps the answers at the back, if
 * anywhere, so there is nothing to store — and inventing one at extraction time would mean
 * storing a solution nobody checked, then marking the student against it. Instead the question
 * goes into the bank with an empty key, and the marker works the problem when it marks. That is
 * weaker evidence, deliberately, and `marking.ts` weighs it lower for exactly that reason.
 *
 * What is deliberately skipped: worked examples that print their own solution (the answer is
 * right there), anything under a page's "Answers" heading, and anything that is not a
 * self-contained problem — a bare "Prove this." with the "this" on the previous page is not a
 * question, it is a fragment.
 */

import { z } from 'zod';
import { createHash } from 'node:crypto';
import {
  ok,
  err,
  isErr,
  atlasError,
  QuestionKinds,
  type Result,
  type AtlasError,
  type NodeId,
  type QuestionLevel,
  type AiTask,
} from '@atlas/contracts';
import { systemContext } from '@atlas/store';
import type { AtlasApp } from './app.ts';
import { num, txResult } from './util.ts';

const extractedSchema = z.object({
  exercises: z
    .array(
      z.object({
        /** The page it is printed on, from the markers in the text it was given. */
        page: z.number().int().min(1).max(100_000),
        /** "7", "Exercise 12", "Problem 3b" — whatever the book calls it. Null if unnumbered. */
        label: z.string().max(40).nullable(),
        /** The problem as the book states it, word for word. */
        statement: z.string().min(1).max(2000),
        kind: z.enum(QuestionKinds.values),
        estMinutes: z.number().min(0.5).max(120),
      }),
    )
    .max(20),
});

export interface ExtractExercisesInput {
  readonly courseId: string;
  readonly nodeId: NodeId;
  readonly documentId: string;
  readonly firstPage: number;
  readonly lastPage: number;
  /** Recorded on what is extracted, so the ladder still governs what gets asked. */
  readonly level: QuestionLevel;
  /** How many are wanted. More may be found; only this many are kept. */
  readonly count: number;
}

export interface ExtractedExercise {
  readonly id: string;
  readonly page: number;
  readonly label: string | null;
  readonly prompt: string;
}

export interface ExtractExercisesResult {
  readonly found: readonly ExtractedExercise[];
  /** Statements the screen threw away, and why — a model's misses are worth being able to see. */
  readonly rejected: readonly { statement: string; reason: string }[];
  /** Already in the bank from a previous session, so not taken again. */
  readonly alreadyHad: number;
  readonly note: string | null;
}

/** Below this a "problem" is a heading, a caption, or a fragment — never a question. */
const MIN_STATEMENT_CHARS = 25;

/** The most page text handed over at once. A section, not a chapter. */
const MAX_PAGE_CHARS = 16_000;

/**
 * Read the pages and take the problems the book set on them.
 *
 * Returns what it found *and* what it refused, because a page of exercises that yields nothing is
 * a fact about the extraction worth seeing rather than an empty list to shrug at.
 */
export async function extractExercises(
  app: AtlasApp,
  input: ExtractExercisesInput,
): Promise<Result<ExtractExercisesResult, AtlasError>> {
  const document = app.store.repo('document').findById(input.documentId);
  if (!document) return err(atlasError('not_found', 'that document is no longer on file'));

  const pages = pagesWithMarkers(app, input.documentId, input.firstPage, input.lastPage);
  if (pages.length === 0) {
    return ok({
      found: [],
      rejected: [],
      alreadyHad: 0,
      note: 'those pages have no text yet — read them first and the exercises on them can be taken.',
    });
  }

  const task: AiTask<z.infer<typeof extractedSchema>> = {
    kind: 'extract_document_structure',
    schema: extractedSchema,
    messages: [
      {
        role: 'user',
        content: [
          'These are consecutive pages of a textbook. Each page begins with a marker line',
          'of the form [page N].',
          '',
          '"""',
          pages,
          '"""',
          '',
          'List the exercises this text sets for the reader to work — the numbered problems at the',
          'end of a section, and any question the text directly asks the reader to answer.',
          '',
          'Rules:',
          '- Copy each statement exactly as printed, including any given values. Do not rewrite it,',
          '  do not simplify it, and do not add anything it does not say.',
          '- Give the page it is printed on, taken from the [page N] marker it falls under.',
          '- Skip worked examples that print their own solution: the answer is already there.',
          '- Skip anything under an "Answers", "Solutions" or "Hints" heading.',
          '- Skip anything that cannot be understood on its own — a problem referring to a figure,',
          '  a table or a part (a) that is not in this text is a fragment, not a question.',
          '- If the text sets no exercises at all, return an empty list. Do not invent any.',
        ].join('\n'),
      },
    ],
    hints: {
      requires: ['structured'],
      // The book's own text, and nothing about the student. Same class as any other coursework.
      sensitivity: ['coursework'],
      minQuality: 0.5,
    },
  };

  const extracted = await app.ai.run(task);
  if (isErr(extracted)) {
    return ok({
      found: [],
      rejected: [],
      alreadyHad: 0,
      note:
        extracted.error.kind === 'no_route_available'
          ? 'No AI provider is available to read the exercises off the page. Run "pnpm ai:setup".'
          : `The exercises could not be read: ${extracted.error.message}`,
    });
  }

  const found: ExtractedExercise[] = [];
  const rejected: { statement: string; reason: string }[] = [];
  let alreadyHad = 0;

  for (const candidate of extracted.value.data.exercises) {
    if (found.length >= Math.max(1, input.count)) break;

    const statement = candidate.statement.trim();
    const reason = screenExercise(statement, candidate.page, input.firstPage, input.lastPage);
    if (reason !== null) {
      rejected.push({ statement, reason });
      continue;
    }

    const hash = exerciseHash(input.documentId, statement);
    if (app.store.repo('question').findOne({ content_hash: hash })) {
      alreadyHad += 1;
      continue;
    }

    const stored = storeExercise(app, input, candidate, statement, hash);
    if (isErr(stored)) return stored;
    found.push(stored.value);
  }

  return ok({
    found,
    rejected,
    alreadyHad,
    note:
      found.length === 0 && rejected.length === 0 && alreadyHad === 0
        ? 'the book sets no exercises on those pages.'
        : null,
  });
}

/**
 * The section's text, page by page, each under a marker.
 *
 * The markers are the whole reason this does not just concatenate: an exercise is only useful if
 * the student can be told which page to open, and the model cannot report a page it was never
 * shown.
 */
function pagesWithMarkers(app: AtlasApp, documentId: string, first: number, last: number): string {
  const rows = app.store
    .repo('document_page')
    .findOrThrow({ document_id: documentId }, { orderBy: { column: 'page_no' } })
    .filter((row) => {
      const pageNo = num(row.page_no, 0);
      return pageNo >= first && pageNo <= Math.max(first, last);
    });

  const parts: string[] = [];
  let budget = MAX_PAGE_CHARS;

  for (const row of rows) {
    const text = typeof row.text_layer === 'string' ? row.text_layer.trim() : '';
    if (text.length === 0 || budget <= 0) continue;
    const slice = text.slice(0, budget);
    budget -= slice.length;
    parts.push(`[page ${num(row.page_no, 0)}]\n${slice}`);
  }

  return parts.join('\n\n');
}

/**
 * What is not a question.
 *
 * Deliberately not the screen authored questions go through: that one refuses anything that does
 * not mention the topic by name, which is right for a written question and wrong for a found one.
 * "Evaluate the integral of x squared from 0 to 1" never says "Integrals", and it is exactly the
 * exercise the student should be doing. Where it came from is the evidence that it is on topic.
 */
export function screenExercise(
  statement: string,
  page: number,
  first: number,
  last: number,
): string | null {
  // Checked before the length, because a heading is usually short too and "a heading" is the
  // more useful thing to be told: it says the model grabbed the wrong line, not that the book
  // set a terse problem.
  if (/^(exercises?|problems?|questions?)\b[\s0-9.:-]*$/i.test(statement)) {
    return 'a heading rather than a problem';
  }

  if (statement.length < MIN_STATEMENT_CHARS) return 'too short to be a problem on its own';
  if (page < first || page > Math.max(first, last)) return 'a page that was never shown to it';

  // The answer printed alongside, which happens when a worked example is swept up. Marking the
  // student against a statement that contains its own answer teaches nothing.
  if (/\b(answer|solution)\s*[:=]/i.test(statement)) return 'it prints its own answer';

  return null;
}

/** Keyed on the book and the statement, so the same exercise is never taken twice. */
const exerciseHash = (documentId: string, statement: string): string =>
  createHash('sha256')
    .update(`${documentId}::${statement.toLowerCase().replace(/\s+/g, ' ').trim()}`)
    .digest('hex')
    .slice(0, 32);

function storeExercise(
  app: AtlasApp,
  input: ExtractExercisesInput,
  candidate: z.infer<typeof extractedSchema>['exercises'][number],
  statement: string,
  hash: string,
): Result<ExtractedExercise, AtlasError> {
  const ctx = systemContext(app.now);

  return txResult(app.store, () => {
    const row = app.store.repo('question').insert(ctx, {
      course_id: input.courseId,
      node_id: input.nodeId,
      kind: candidate.kind,
      level: input.level,
      prompt: statement,
      // No key and no steps, on purpose: the book did not print them here, and inventing them
      // now would mean marking against a solution nobody checked. See this file's header.
      answer_key: null,
      expected_steps_json: '[]',
      est_minutes: candidate.estMinutes,
      generated_by: 'book',
      origin_document_id: input.documentId,
      origin_page: candidate.page,
      content_hash: hash,
      retired: 0,
    } as never);
    if (isErr(row)) return row;

    return ok({
      id: String(row.value.id),
      page: candidate.page,
      label: candidate.label,
      prompt: statement,
    });
  });
}
