/**
 * Questions that were really set.
 *
 * The student comes out of a quiz and writes down what was asked; a friend sends a photo of last
 * year's midterm. Those are the best predictor of the next paper there is — same lecturer, same
 * habits, same idea of what "prove your answer" means — and a practice paper that ignores them in
 * favour of questions a model wrote is ignoring the one thing known for certain.
 *
 * So a past question is stored as an ordinary question (the exam room, the marker and the
 * attempt history need no second path) plus a `past_question` row saying where it came from.
 * Practice papers put it first among the questions not yet tried, and the room labels it, so the
 * student knows which question on the paper has been set for real before.
 *
 * The topic is optional to type. If it is left out, the question is filed under the syllabus week
 * its words point at — "supremum" is completeness, whatever the quiz was called — and the answer
 * says which, so it can be moved if that is wrong. A question with no topic at all cannot be put
 * on a paper, and saying so beats storing it where no paper will ever find it.
 */

import { z } from 'zod';
import { createHash } from 'node:crypto';
import {
  ok,
  err,
  isErr,
  atlasError,
  calendarDateSchema,
  QuestionKinds,
  QuestionLevels,
  type Result,
  type AtlasError,
} from '@atlas/contracts';
import { matchTopic, constants } from '@atlas/kernel';
import { studentContext } from '@atlas/store';
import type { AtlasApp } from './app.ts';
import { listTopics } from './setup.ts';
import { txResult } from './util.ts';

export const pastQuestionInput = z.object({
  courseId: z.string().min(1).max(64),
  /** A knowledge-graph node (a syllabus topic). Left out, the words decide. */
  nodeId: z.string().min(1).max(64).nullable().default(null),
  prompt: z.string().trim().min(3).max(8000),
  answerKey: z.string().trim().max(8000).nullable().default(null),
  kind: QuestionKinds.schema.default('proof'),
  level: QuestionLevels.schema.default('exam'),
  assessmentLabel: z.string().trim().min(1).max(120),
  assessmentKind: z.enum(['quiz', 'midterm', 'final', 'makeup', 'assignment', 'other']).nullable().default(null),
  askedYear: z.number().int().min(1950).max(2100).nullable().default(null),
  askedOn: calendarDateSchema.nullable().default(null),
  /** In the words it was announced with: "topics up to week 4". */
  scope: z.string().trim().max(300).nullable().default(null),
  documentId: z.string().min(1).max(64).nullable().default(null),
  pageNo: z.number().int().min(1).max(10_000).nullable().default(null),
  /**
   * Where it was asked: a real paper, or a practice session (uygulama), a homework, a worked
   * example. Practice questions are where a lecturer's habits show first, so they feed the
   * predicted paper alongside the exams; they are labelled so nobody mistakes one for the other.
   */
  sourceKind: z.enum(['exam', 'practice', 'homework', 'example']).default('exam'),
});
export type PastQuestionInput = z.input<typeof pastQuestionInput>;

export interface PastQuestion {
  readonly id: string;
  readonly questionId: string;
  readonly courseId: string;
  readonly nodeId: string | null;
  readonly topicTitle: string | null;
  readonly weekNo: number | null;
  readonly prompt: string;
  readonly answerKey: string | null;
  readonly kind: string;
  readonly level: string;
  readonly assessmentLabel: string;
  readonly assessmentKind: string | null;
  readonly askedYear: number | null;
  readonly askedOn: string | null;
  readonly scope: string | null;
  readonly documentId: string | null;
  readonly pageNo: number | null;
  readonly sourceKind: 'exam' | 'practice' | 'homework' | 'example';
  /** How many times it has been answered since it was added. */
  readonly attempts: number;
}

export interface SavedPastQuestion {
  readonly pastQuestion: PastQuestion;
  /** Why it was filed where it was — always said, because the student did not choose it. */
  readonly filing: string;
}

/**
 * A paper's own numbering taken off: "Question 2. (20 points) For each linear system…" becomes
 * "For each linear system… (20 points)". Put into a check of four, "Question 2" opening the first
 * question reads as if one were missing; the marks are worth keeping, so they move to the end.
 */
export function withoutPaperNumber(prompt: string): string {
  const m = /^\s*(?:question|q\.?|soru|problem|exercise)\s*\d+[a-z]?\s*[.):-]?\s*(?:\(\s*(\d+)\s*(?:points?|pts?|puan|marks?)\s*\)\s*[.:]?)?\s*/i.exec(prompt);
  if (!m || m[0].trim().length === 0) return prompt;
  const rest = prompt.slice(m[0].length).trim();
  if (rest.length < 10) return prompt;
  return m[1] ? `${rest} (${m[1]} points)` : rest;
}

export function addPastQuestion(app: AtlasApp, raw: unknown): Result<SavedPastQuestion, AtlasError> {
  const parsed = pastQuestionInput.safeParse(raw);
  if (!parsed.success) {
    return err(atlasError('validation_failed', 'that is not a past question', { cause: parsed.error }));
  }
  const input = { ...parsed.data, prompt: withoutPaperNumber(parsed.data.prompt) };

  const course = app.store.repo('course').findById(input.courseId);
  if (!course) return err(atlasError('not_found', 'no such course'));

  const topics = listTopics(app, input.courseId);
  let nodeId = input.nodeId;
  let filing: string;

  if (nodeId !== null) {
    const chosen = topics.find((t) => t.nodeId === nodeId);
    if (!chosen) return err(atlasError('validation_failed', 'that topic is not part of this course'));
    filing = `Filed under “${chosen.title}”, as you chose.`;
  } else {
    // The question's own words decide. The scope ("up to week 4") says where the paper stopped,
    // not what this question is about, so it is only a fallback.
    const refs = topics.filter((t) => t.nodeId !== null).map((t) => ({ id: t.id, title: t.title, weekNo: t.weekNo }));
    const match =
      matchTopic(input.prompt, refs) ?? (input.scope ? matchTopic(`${input.prompt}\n${input.scope}`, refs) : null);
    const topic = match ? topics.find((t) => t.id === match.topicId) : undefined;
    if (match && topic?.nodeId) {
      nodeId = topic.nodeId;
      filing =
        `Filed under “${topic.title}”${topic.weekNo !== null ? ` (week ${topic.weekNo})` : ''} ` +
        `because it is about ${match.matched.join(', ')}. Move it if that is wrong.`;
    } else {
      filing =
        topics.length === 0
          ? 'This course has no topics yet, so no practice paper can use this question until it has.'
          : 'Nothing in it pointed at one topic, so it is kept but not yet on any paper. Pick its topic.';
    }
  }

  const ctx = studentContext(app.now);
  return txResult(app.store, () => {
    const question = app.store.repo('question').insert(ctx, {
      course_id: input.courseId,
      node_id: nodeId,
      kind: input.kind,
      level: input.level,
      prompt: input.prompt,
      answer_key: input.answerKey,
      expected_steps_json: '[]',
      est_minutes: constants.EXAM_LEVEL_MINUTES[input.level],
      generated_by: 'past_exam',
      content_hash: createHash('sha256')
        .update(`past\0${input.courseId}\0${input.prompt.replace(/\s+/g, ' ').toLowerCase()}`)
        .digest('hex'),
      retired: 0,
    } as never);
    if (isErr(question)) {
      return question.error.kind === 'conflict' || /UNIQUE/i.test(question.error.message)
        ? err(atlasError('conflict', 'that question is already in the collection'))
        : question;
    }

    const row = app.store.repo('past_question').insert(ctx, {
      question_id: question.value.id,
      course_id: input.courseId,
      assessment_label: input.assessmentLabel,
      assessment_kind: input.assessmentKind,
      asked_year: input.askedYear,
      asked_on: input.askedOn,
      scope: input.scope,
      document_id: input.documentId,
      page_no: input.pageNo,
      source_kind: input.sourceKind,
    } as never);
    if (isErr(row)) return row;

    const saved = listPastQuestions(app, input.courseId).find((p) => p.id === String(row.value.id));
    if (!saved) return err(atlasError('internal', 'the question was saved but could not be read back'));
    return ok({ pastQuestion: saved, filing });
  });
}

export const pastTopicInput = z.object({ nodeId: z.string().min(1).max(64) });

/** Move a past question to another topic of its course. */
export function movePastQuestion(app: AtlasApp, id: string, raw: unknown): Result<PastQuestion, AtlasError> {
  const parsed = pastTopicInput.safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', 'pick a topic'));

  const row = app.store.repo('past_question').findById(id);
  if (!row) return err(atlasError('not_found', 'no such past question'));
  const courseId = String(row.course_id);

  if (!listTopics(app, courseId).some((t) => t.nodeId === parsed.data.nodeId)) {
    return err(atlasError('validation_failed', 'that topic is not part of this course'));
  }
  const moved = app.store
    .repo('question')
    .update(studentContext(app.now), String(row.question_id), { node_id: parsed.data.nodeId } as never);
  if (isErr(moved)) return moved;

  const view = listPastQuestions(app, courseId).find((p) => p.id === id);
  return view ? ok(view) : err(atlasError('not_found', 'no such past question'));
}

export function removePastQuestion(app: AtlasApp, id: string): Result<true, AtlasError> {
  const row = app.store.repo('past_question').findById(id);
  if (!row) return err(atlasError('not_found', 'no such past question'));
  const ctx = studentContext(app.now);

  return txResult(app.store, () => {
    const gone = app.store.repo('past_question').softDelete(ctx, id);
    if (isErr(gone)) return gone;
    // Retired rather than deleted: answers already given to it are the student's history.
    const retired = app.store.repo('question').update(ctx, String(row.question_id), { retired: 1 } as never);
    return isErr(retired) ? retired : ok(true as const);
  });
}

export function listPastQuestions(app: AtlasApp, courseId?: string): PastQuestion[] {
  const repo = app.store.repo('past_question');
  const rows = courseId ? repo.findOrThrow({ course_id: courseId }) : repo.findAll();
  if (rows.length === 0) return [];

  const topicByNode = new Map<string, { title: string; weekNo: number | null }>();
  for (const course of new Set(rows.map((r) => String(r.course_id)))) {
    for (const t of listTopics(app, course)) {
      if (t.nodeId) topicByNode.set(t.nodeId, { title: t.title, weekNo: t.weekNo });
    }
  }

  const attempts = new Map<string, number>();
  for (const a of app.store.db.all(
    'SELECT question_id, COUNT(*) AS n FROM attempt WHERE question_id IS NOT NULL AND deleted_at IS NULL GROUP BY question_id',
  ) as { question_id: string; n: number }[]) {
    attempts.set(a.question_id, Number(a.n));
  }

  const out: PastQuestion[] = [];
  for (const row of rows) {
    const question = app.store.repo('question').findById(String(row.question_id));
    if (!question) continue;
    const nodeId = question.node_id === null ? null : String(question.node_id);
    const topic = nodeId ? topicByNode.get(nodeId) : undefined;
    out.push({
      id: String(row.id),
      questionId: String(question.id),
      courseId: String(row.course_id),
      nodeId,
      topicTitle: topic?.title ?? null,
      weekNo: topic?.weekNo ?? null,
      prompt: String(question.prompt),
      answerKey: question.answer_key === null ? null : String(question.answer_key),
      kind: String(question.kind),
      level: String(question.level),
      assessmentLabel: String(row.assessment_label),
      assessmentKind: row.assessment_kind === null ? null : String(row.assessment_kind),
      askedYear: row.asked_year === null ? null : Number(row.asked_year),
      askedOn: row.asked_on === null ? null : String(row.asked_on),
      scope: row.scope === null ? null : String(row.scope),
      documentId: row.document_id === null ? null : String(row.document_id),
      pageNo: row.page_no === null ? null : Number(row.page_no),
      sourceKind: String(row.source_kind ?? 'exam') as PastQuestion['sourceKind'],
      attempts: attempts.get(String(question.id)) ?? 0,
    });
  }

  return out.sort(
    (a, b) =>
      (a.weekNo ?? 99) - (b.weekNo ?? 99) ||
      (b.askedYear ?? 0) - (a.askedYear ?? 0) ||
      a.assessmentLabel.localeCompare(b.assessmentLabel),
  );
}

/** Which questions are past ones, and from what — for the exam room's label. */
export function pastLabels(app: AtlasApp): Map<string, string> {
  const out = new Map<string, string>();
  for (const row of app.store.repo('past_question').findAll()) {
    const year = row.asked_year === null ? '' : ` ${String(row.asked_year)}`;
    const kind = String(row.source_kind ?? 'exam');
    out.set(String(row.question_id), `${kind === 'exam' ? '' : `${kind} · `}${String(row.assessment_label)}${year}`);
  }
  return out;
}
