/**
 * Fast comprehension: a precise statement — a definition, a theorem — understood quickly.
 *
 * In place of speed reading, which helps nobody read a proof. The skill that matters in a
 * mathematics exam is reading a dense statement once and knowing exactly what it assumes, what it
 * concludes, and what breaks without each assumption. So: a statement is shown and timed; when the
 * student says they have it, three questions check that they do; a model marks the answers
 * against reference answers; the time and the score are kept, so the student can watch both get
 * better.
 *
 * Statements come from the student's own books where a book defines something on a taught topic,
 * and otherwise are written by a model for the topic — the central theorem, definition, law or principle, stated
 * with its conditions. What a model sees is the course material and the answers, never the student.
 */

import { z } from 'zod';
import { ok, err, isErr, atlasError, type Result, type AtlasError, type AiTask } from '@atlas/contracts';
import { studentContext } from '@atlas/store';
import type { AtlasApp } from './app.ts';
import { classPace } from './pace.ts';
import { listTopics } from './setup.ts';
import { conceptsFor } from './concepts.ts';
import { num, parseJson } from './util.ts';
import { MATH_NOTATION } from './notation.ts';
import { GUIDE_FEEDBACK } from './pedagogy.ts';

interface Question {
  prompt: string;
  answer: string;
}

export interface ComprehensionItemView {
  readonly id: string;
  readonly course: string;
  readonly topic: string | null;
  readonly title: string;
  readonly statement: string;
  readonly source: 'book' | 'notes' | 'ai';
  readonly questions: readonly { prompt: string }[];
}

export interface ComprehensionResult {
  readonly marks: readonly { correct: boolean | null; feedback: string; answer: string }[];
  readonly score: number | null;
  readonly readMs: number;
}

export interface ComprehensionView {
  readonly recent: readonly { title: string; course: string; readMs: number | null; score: number | null; at: string }[];
  /** Median time to read, over the last ten. */
  readonly medianReadMs: number | null;
  readonly meanScore: number | null;
}

const questionsSchema = z.object({
  questions: z.array(z.object({ prompt: z.string().min(5).max(400), answer: z.string().min(1).max(800) })).min(2).max(4),
});

const itemSchema = z.object({
  title: z.string().min(3).max(120),
  statement: z.string().min(20).max(1200),
  questions: questionsSchema.shape.questions,
});

const QUESTION_RULES = [
  'Write three short questions about THIS statement — specific to it, never generic — with reference answers:',
  '1) ask for its hypotheses — the conditions under which it holds, or the parts a definition needs (the reference',
  '   lists every one),',
  '2) ask what it concludes or means, in the student’s own words,',
  '3) name ONE specific hypothesis, condition or part of this statement in the question itself, and ask what goes',
  '   wrong or changes without it',
  '   (the reference gives a counterexample, a real case or the reason).',
  MATH_NOTATION,
].join('\n');

/** The next statement to understand: from a course whose class has reached it, recent topics first. */
export async function nextComprehension(app: AtlasApp, input: unknown): Promise<Result<ComprehensionItemView, AtlasError>> {
  const parsed = z.object({ courseId: z.string().regex(/^[0-9a-fA-F-]{36}$/).optional() }).safeParse(input ?? {});
  if (!parsed.success) return err(atlasError('validation_failed', 'which course?'));

  // Taught topics of every course, most recent week first: a biology or a teaching course has its
  // central definitions, laws and principles too, and the prompt asks for whichever the topic has.
  const candidates: { courseId: string; course: string; topicId: string; title: string; week: number }[] = [];
  for (const p of classPace(app)) {
    if (parsed.data.courseId && p.courseId !== parsed.data.courseId) continue;
    const reach = Math.max(p.classWeek ?? 0, p.nextTopic?.weekNo ?? 0);
    for (const t of listTopics(app, p.courseId)) {
      if (t.weekNo !== null && t.weekNo <= reach) candidates.push({ courseId: p.courseId, course: p.title, topicId: t.id, title: t.title, week: t.weekNo });
    }
  }
  if (candidates.length === 0) return err(atlasError('not_found', 'no taught topic to draw a statement from yet'));

  // Prefer a topic not practised this way in the last week; within that, the latest weeks.
  const recentTopics = new Set(
    app.store.db
      .all<{ topic_id: string }>(
        `SELECT i.topic_id FROM comprehension_attempt a JOIN comprehension_item i ON i.id = a.item_id
          WHERE a.deleted_at IS NULL AND a.created_at >= ? AND i.topic_id IS NOT NULL`,
        [new Date(Date.parse(app.now) - 7 * 86_400_000).toISOString()],
      )
      .map((r) => r.topic_id),
  );
  const fresh = candidates.filter((c) => !recentTopics.has(c.topicId));
  const pool = (fresh.length > 0 ? fresh : candidates).sort((a, b) => b.week - a.week).slice(0, 4);
  const chosen = pool[Math.floor(Math.random() * pool.length)]!;

  // An item already written for this topic and never attempted is used as it is.
  const unused = app.store.db.get<Record<string, unknown>>(
    `SELECT i.* FROM comprehension_item i
      WHERE i.deleted_at IS NULL AND i.topic_id = ?
        AND NOT EXISTS (SELECT 1 FROM comprehension_attempt a WHERE a.item_id = i.id AND a.deleted_at IS NULL)
      LIMIT 1`,
    [chosen.topicId],
  );
  if (unused) return ok(itemView(unused, chosen.course, chosen.title));

  // The student's book first: a definition of an idea this topic names.
  const fromBook = conceptsFor(app, chosen.courseId, chosen.title, 3)
    .flatMap((c) => c.definitions.filter((d) => d.origin === 'book').map((d) => ({ name: c.name, label: d.label, text: d.text })))
    .find((d) => d.text.length >= 60);

  let title: string;
  let statement: string;
  let questions: Question[];
  let source: 'book' | 'ai';
  let model: string | null = null;

  if (fromBook) {
    title = `${fromBook.name}${fromBook.label ? ` (${/^\d/.test(fromBook.label) ? 'Definition ' : ''}${fromBook.label})` : ''}`;
    statement = fromBook.text.slice(0, 1200);
    source = 'book';
    const task: AiTask<z.infer<typeof questionsSchema>> = {
      kind: 'generate_question',
      schema: questionsSchema,
      messages: [{ role: 'user', content: `Course: ${chosen.course}. A statement from the student's textbook:\n\n${statement}\n\n${QUESTION_RULES}\nReturn { questions: [{ prompt, answer }] }.` }],
      hints: { requires: ['structured'], sensitivity: ['coursework'] },
    };
    const written = await app.ai.run(task);
    questions = isErr(written) ? fallbackQuestions() : written.value.data.questions;
    model = isErr(written) ? null : written.value.report.route.model;
  } else {
    const task: AiTask<z.infer<typeof itemSchema>> = {
      kind: 'generate_question',
      schema: itemSchema,
      messages: [
        {
          role: 'user',
          content: [
            `Course: ${chosen.course} (university). Topic: ${chosen.title}.`,
            'State the central theorem, definition, law or principle of this topic exactly as a university textbook would — every',
            'hypothesis or condition included, precise, in the language of the topic.',
            QUESTION_RULES,
            'Return { title (its name), statement, questions: [{ prompt, answer }] }.',
          ].join('\n'),
        },
      ],
      hints: { requires: ['structured'], sensitivity: ['coursework'] },
    };
    const written = await app.ai.run(task);
    if (isErr(written)) return err(atlasError('provider_unavailable', 'no model could write a statement for this topic right now', { retryable: true }));
    ({ title, statement, questions } = written.value.data);
    source = 'ai';
    model = written.value.report.route.model;
  }

  const made = app.store.repo('comprehension_item').insert(studentContext(app.now), {
    course_id: chosen.courseId,
    topic_id: chosen.topicId,
    title: title.slice(0, 120),
    statement,
    source,
    questions_json: JSON.stringify(questions.slice(0, 4)),
    model,
  } as never);
  if (isErr(made)) return made;
  return ok(itemView(made.value as Record<string, unknown>, chosen.course, chosen.title));
}

function fallbackQuestions(): Question[] {
  return [
    { prompt: 'What exactly does it assume? List every condition.', answer: '' },
    { prompt: 'What does it say, in your own words?', answer: '' },
    { prompt: 'Drop one condition: what goes wrong? Give an example if you can.', answer: '' },
  ];
}

function itemView(row: Record<string, unknown>, course: string, topic: string | null): ComprehensionItemView {
  const questions = parseJson<Question[]>(String(row.questions_json ?? '[]'), []);
  return {
    id: String(row.id),
    course,
    topic: topic === null ? null : (topic.split(/[:.]/)[0] ?? topic).trim(),
    title: String(row.title),
    statement: String(row.statement),
    source: String(row.source) as ComprehensionItemView['source'],
    questions: questions.map((q) => ({ prompt: q.prompt })),
  };
}

export const comprehensionAnswerInput = z.object({
  itemId: z.string().regex(/^[0-9a-fA-F-]{36}$/),
  readMs: z.number().int().min(0).max(3_600_000),
  answers: z.array(z.string().max(2000)).min(1).max(4),
});

const marksSchema = z.object({ marks: z.array(z.object({ correct: z.boolean(), feedback: z.string().max(500) })).min(1).max(4) });

/** The answers, marked against the reference answers; the references are shown afterwards. */
export async function answerComprehension(app: AtlasApp, input: unknown): Promise<Result<ComprehensionResult, AtlasError>> {
  const parsed = comprehensionAnswerInput.safeParse(input);
  if (!parsed.success) return err(atlasError('validation_failed', 'those are not answers'));
  const row = app.store.repo('comprehension_item').findById(parsed.data.itemId);
  if (!row) return err(atlasError('not_found', 'no such statement'));
  const questions = parseJson<Question[]>(String(row.questions_json ?? '[]'), []);
  const answers = parsed.data.answers.slice(0, questions.length);

  let marks: ComprehensionResult['marks'];
  const referenced = questions.every((q) => q.answer.length > 0);
  const task: AiTask<z.infer<typeof marksSchema>> = {
    kind: 'grade_steps',
    schema: marksSchema,
    messages: [
      {
        role: 'user',
        content: [
          `The statement:\n${String(row.statement)}`,
          '',
          ...questions.map((q, i) => `Q${i + 1}: ${q.prompt}\n${referenced ? `Reference: ${q.answer}\n` : ''}Student: ${answers[i] ?? '(no answer)'}`),
          '',
          'Mark each answer: correct if the essential point is there, in any words; a missing hypothesis or a',
          'wrong conclusion is not correct. Return { marks: [{ correct, feedback }] } — feedback one sentence,',
          'in the language the student wrote in, saying what is missing if anything.',
          GUIDE_FEEDBACK,
        ].join('\n'),
      },
    ],
    hints: { requires: ['structured'], sensitivity: ['coursework', 'student_response'] },
  };
  const marked = await app.ai.run(task);
  if (isErr(marked)) {
    marks = questions.map((q) => ({ correct: null, feedback: 'No marker available — compare with the reference.', answer: q.answer }));
  } else {
    marks = questions.map((q, i) => ({
      correct: marked.value.data.marks[i]?.correct ?? null,
      feedback: marked.value.data.marks[i]?.feedback ?? '',
      answer: q.answer,
    }));
  }
  const counted = marks.filter((m) => m.correct !== null);
  const score = counted.length === 0 ? null : Math.round((counted.filter((m) => m.correct).length / counted.length) * 100) / 100;

  const made = app.store.repo('comprehension_attempt').insert(studentContext(app.now), {
    item_id: parsed.data.itemId,
    read_ms: parsed.data.readMs,
    answers_json: JSON.stringify(answers),
    marks_json: JSON.stringify(marks),
    score,
  } as never);
  if (isErr(made)) return made;
  return ok({ marks, score, readMs: parsed.data.readMs });
}

/** Recent readings from every course, or from one (`courseId`). */
export function comprehensionView(app: AtlasApp, courseId: string | null = null): ComprehensionView {
  const rows = app.store.db.all<{ title: string; course: string | null; read_ms: number | null; score: number | null; created_at: string }>(
    `SELECT i.title, c.title AS course, a.read_ms, a.score, a.created_at
       FROM comprehension_attempt a
       JOIN comprehension_item i ON i.id = a.item_id
  LEFT JOIN course c ON c.id = i.course_id
      WHERE a.deleted_at IS NULL AND (? IS NULL OR i.course_id = ?)
   ORDER BY a.created_at DESC LIMIT 10`,
    [courseId, courseId],
  );
  const times = rows.map((r) => r.read_ms).filter((x): x is number => x !== null).sort((a, b) => a - b);
  const scores = rows.map((r) => r.score).filter((x): x is number => x !== null);
  return {
    recent: rows.map((r) => ({ title: r.title, course: r.course ?? '', readMs: r.read_ms === null ? null : num(r.read_ms), score: r.score === null ? null : num(r.score), at: r.created_at })),
    medianReadMs: times.length === 0 ? null : times[Math.floor(times.length / 2)]!,
    meanScore: scores.length === 0 ? null : Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 100) / 100,
  };
}
