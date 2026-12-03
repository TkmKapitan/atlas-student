/**
 * The next paper, guessed from everything known about the person setting it.
 *
 * The inputs are the ones a good tutor would use, and nothing else:
 *
 *   - **the scope** — the weeks the class will have covered by the exam date, at the class's own
 *     pace (pace.ts), starting after the previous paper of the same kind when it is a quiz;
 *   - **what this lecturer has asked before** — the past questions, and the practice-session
 *     questions, which is where a lecturer's habits show first;
 *   - **what was on the board** — the class notes for the weeks in scope;
 *   - **what is already known about the lecturer** — from this course and from any other course
 *     they have taught (instructors.ts).
 *
 * A model writes the paper and says, per question, how likely it thinks it is and which past or
 * practice question it is modelled on; it also writes down what it noticed about the lecturer,
 * which is kept and used next time. With no model available the paper is assembled from the bank
 * instead — past and practice questions in scope first — and says so.
 *
 * The lecturer's name is never sent to a model. "The lecturer" is enough to describe a habit.
 */

import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  ok,
  err,
  isErr,
  atlasError,
  toCalendarDate,
  QuestionLevels,
  type Result,
  type AtlasError,
  type AiTask,
  type QuestionLevel,
} from '@atlas/contracts';
import { matchTopic, fold } from '@atlas/kernel';
import { studentContext, systemContext } from '@atlas/store';
import type { AtlasApp } from './app.ts';
import { listTopics } from './setup.ts';
import { classPace, termWeekOf, notesModeOf } from './pace.ts';
import { sourceScope } from './intel.ts';
import { bookExercises } from './book-practice.ts';
import { listPastQuestions, type PastQuestion } from './past-questions.ts';
import { insightsForCourse, lecturersOf, addInsight, nicknameWords } from './instructors.ts';
import { topicNotes } from './materials.ts';
import { lecturerWay, LECTURER_WAY_RULE } from './lecturer-style.ts';
import { startExamWith, type ExamSessionView } from './exam.ts';
import { loadQuestion } from './questions.ts';
import { num, parseJson, txResult } from './util.ts';
import { MATH_NOTATION } from './notation.ts';

// --- a lecturer who changes the question types every year ------------------------------------

const FRESH_TYPES = 'exams.freshTypes';

/**
 * Courses whose lecturer changes the kinds of question every year — and so shares last year's
 * papers freely. Those papers still show the topics, the level and how an answer is expected to be
 * written; they do not show this year's questions, and a prediction modelled on their shapes would
 * prepare the student for a paper that will not be set.
 */
export function freshTypeCourses(app: AtlasApp): Set<string> {
  const row = app.store.db.get<{ value_json: string }>('SELECT value_json FROM setting WHERE key = ?', [FRESH_TYPES]);
  try {
    const list = JSON.parse(row?.value_json ?? '[]') as unknown;
    return new Set(Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

export const freshTypesInput = z.object({ freshTypes: z.boolean() });

export function setFreshTypes(app: AtlasApp, courseId: string, raw: unknown): Result<{ freshTypes: boolean }, AtlasError> {
  const parsed = freshTypesInput.safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', 'say whether the question types change'));
  if (!app.store.repo('course').findById(courseId)) return err(atlasError('not_found', 'no such course'));
  const courses = freshTypeCourses(app);
  if (parsed.data.freshTypes) courses.add(courseId);
  else courses.delete(courseId);
  app.store.db.run(
    `INSERT INTO setting (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    [FRESH_TYPES, JSON.stringify([...courses]), app.now],
  );
  return ok({ freshTypes: parsed.data.freshTypes });
}

export const predictInput = z.object({
  courseId: z.string().min(1).max(64),
  assessmentId: z.string().min(1).max(64).nullable().default(null),
  count: z.number().int().min(1).max(15).nullable().default(null),
  durationMin: z.number().int().min(10).max(240).nullable().default(null),
});

export interface PredictedQuestionView {
  readonly id: string;
  readonly questionId: string;
  readonly ord: number;
  readonly prompt: string;
  readonly answerKey: string | null;
  readonly topic: string;
  readonly weekNo: number | null;
  readonly level: string;
  readonly estMinutes: number;
  readonly likelihood: number;
  readonly why: string | null;
  /** The past or practice questions it was modelled on, as their labels. */
  readonly basedOn: readonly string[];
}

export interface PredictionView {
  readonly id: string;
  readonly courseId: string;
  readonly courseTitle: string;
  readonly assessment: { readonly id: string; readonly title: string; readonly scheduledAt: string | null } | null;
  readonly scope: readonly { readonly title: string; readonly weekNo: number | null }[];
  readonly summary: string | null;
  readonly basis: 'ai' | 'bank';
  readonly model: string | null;
  readonly durationMin: number;
  readonly createdAt: string;
  readonly questions: readonly PredictedQuestionView[];
}

const MAX_NOTES_CHARS = 7000;
/** Topics whose treatment in the lecturer's own notes goes into a prediction. */
const MAX_LECTURER_TOPICS = 4;
const MAX_PAST = 20;

const predictionSchema = z.object({
  summary: z.string().max(1200),
  insights: z
    .array(z.object({ kind: z.enum(['style', 'format', 'topics', 'difficulty', 'timing', 'other']), text: z.string().min(5).max(400) }))
    .max(6)
    .default([]),
  questions: z
    .array(
      z.object({
        topic: z.number().int().min(1),
        prompt: z.string().min(10).max(3000),
        answerKey: z.string().min(1).max(4000),
        kind: z.enum(['proof', 'short_answer', 'numeric']).default('proof'),
        level: QuestionLevels.schema.default('exam'),
        estMinutes: z.number().min(1).max(90).default(12),
        likelihood: z.number().min(0).max(1).default(0.5),
        why: z.string().max(600).default(''),
        basedOn: z.array(z.number().int().min(1)).max(6).default([]),
      }),
    )
    .min(1)
    .max(15),
});

interface Scope {
  readonly assessment: Record<string, unknown> | null;
  readonly topics: readonly { id: string; nodeId: string; title: string; weekNo: number | null }[];
  readonly reason: string;
}

/**
 * Which weeks the paper can cover: up to where the class will be on the exam date, and — for a
 * quiz — only after the previous quiz, because a quiz examines what was taught since the last one.
 */
function scopeOf(app: AtlasApp, courseId: string, assessmentId: string | null): Scope {
  const zone = app.clock.timeZone();
  const assessments = app.store
    .repo('assessment')
    .findOrThrow({ course_id: courseId })
    .sort((a, b) => String(a.scheduled_at ?? '9999').localeCompare(String(b.scheduled_at ?? '9999')));

  const assessment =
    (assessmentId ? assessments.find((a) => String(a.id) === assessmentId) : undefined) ??
    assessments.find((a) => a.scheduled_at !== null && String(a.scheduled_at) > app.now) ??
    null;

  const topics = listTopics(app, courseId)
    .filter((t) => t.nodeId !== null)
    .map((t) => ({ id: t.id, nodeId: t.nodeId!, title: t.title, weekNo: t.weekNo }));
  if (topics.length === 0) return { assessment, topics: [], reason: 'this course has no topics' };

  const pace = classPace(app).find((p) => p.courseId === courseId);
  const atDate = assessment?.scheduled_at ? toCalendarDate(String(assessment.scheduled_at) as never, zone) : app.today;
  const examWeek = termWeekOf(app, atDate) ?? pace?.calendarWeek ?? null;
  // Where the class will be by then, at its own pace.
  const lag = pace?.behindBy ?? 0;
  const reach = examWeek === null ? null : Math.max(1, examWeek - Math.max(0, lag));

  let from = 1;
  let fromReason = '';
  if (assessment && String(assessment.kind) === 'quiz' && assessment.scheduled_at) {
    const previous = [...assessments]
      .reverse()
      .find((a) => String(a.kind) === 'quiz' && a.scheduled_at !== null && String(a.scheduled_at) < String(assessment.scheduled_at));
    if (previous) {
      const prevWeek = termWeekOf(app, toCalendarDate(String(previous.scheduled_at) as never, zone));
      if (prevWeek !== null) {
        from = Math.max(1, prevWeek - Math.max(0, lag) + 1);
        fromReason = `after ${String(previous.title)}`;
      }
    }
  }

  const inScope = topics.filter((t) => t.weekNo === null || ((reach === null || t.weekNo <= reach) && t.weekNo >= from));
  let chosen = inScope.length > 0 ? inScope : topics.filter((t) => reach === null || (t.weekNo ?? 0) <= reach);
  let reason =
    reach === null
      ? 'the whole course'
      : `weeks ${from}–${reach}${fromReason ? ` (${fromReason})` : ''}, where the class will be by ${assessment ? String(assessment.title) : 'then'}`;

  // What the lecturer said about this paper beats any arithmetic about pace.
  const said = sourceScope(app, courseId, assessment ? String(assessment.id) : null);
  if (said.include.size > 0) {
    chosen = topics.filter((t) => said.include.has(t.id));
    reason = `the topics your uploads say ${assessment ? String(assessment.title) : 'the paper'} covers`;
  }
  if (said.exclude.size > 0) {
    const kept = chosen.filter((t) => !said.exclude.has(t.id));
    if (kept.length > 0 && kept.length < chosen.length) {
      reason += `, without ${chosen.length - kept.length} topic${chosen.length - kept.length === 1 ? '' : 's'} your uploads say is not on it`;
      chosen = kept;
    }
  }
  return { assessment, topics: chosen, reason };
}

export { scopeOf as paperScope };

/**
 * Removes the course's lecturers' names from text bound for a model: every word of a name, in any
 * case, with or without Turkish letters, becomes "the lecturer".
 */
export function nameScrubber(app: AtlasApp, courseId: string): (text: string) => string {
  const parts = new Set<string>();
  for (const id of lecturersOf(app, courseId)) {
    const person = app.store.repo('instructor').findById(id);
    for (const word of String(person?.name_key ?? '').split(' ')) if (word.length >= 3) parts.add(word);
    // The name the student gave them too ("Volkan Hoca"): a name is a name, whoever chose it.
    for (const word of nicknameWords(app, id)) parts.add(word);
  }
  if (parts.size === 0) return (text) => text;
  const MARK = '\u0000';
  return (text) =>
    text
      .replace(/[A-Za-zÇĞİÖŞÜçğıöşü]+/g, (word) => (parts.has(fold(word)) ? MARK : word))
      // "Volkan Hoca" → "the lecturer", not "the lecturer Hoca".
      .replace(new RegExp(`${MARK}(?:[\\s.,]+${MARK})*(?:\\s+(?:hoca|Hoca|HOCA)[a-zçğıöşü]*)?`, 'g'), 'the lecturer');
}

function defaults(assessment: Record<string, unknown> | null): { count: number; duration: number } {
  const kind = assessment ? String(assessment.kind) : 'midterm';
  const duration = assessment?.duration_min ? num(assessment.duration_min, 45) : kind === 'quiz' ? 45 : kind === 'final' ? 120 : 90;
  const count = kind === 'quiz' ? 3 : kind === 'final' ? 8 : 6;
  return { count, duration };
}

/** Write a predicted paper for the course's next assessment (or the one named). */
export async function predictExam(app: AtlasApp, raw: unknown): Promise<Result<PredictionView, AtlasError>> {
  const parsed = predictInput.safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', 'pick a course'));
  const input = parsed.data;
  const course = app.store.repo('course').findById(input.courseId);
  if (!course) return err(atlasError('not_found', 'no such course'));

  const scope = scopeOf(app, input.courseId, input.assessmentId);
  if (scope.topics.length === 0) return err(atlasError('validation_failed', 'this course has no topics to predict from'));
  const d = defaults(scope.assessment);
  const count = input.count ?? d.count;
  const durationMin = input.durationMin ?? d.duration;

  const past = listPastQuestions(app, input.courseId).slice(0, MAX_PAST);
  const insights = insightsForCourse(app, input.courseId).flatMap((i) => i.insights).slice(0, 12);

  const mode = notesModeOf(app, input.courseId);
  const freshTypes = freshTypeCourses(app).has(input.courseId);
  const said = sourceScope(app, input.courseId, scope.assessment ? String(scope.assessment.id) : null);
  const scopeIds = new Set(scope.topics.map((t) => t.id));
  const fromBook = bookExercises(app, input.courseId, { topicIds: scopeIds, limit: 8 });
  const outcomes = mode.mode === 'catalogue'
    ? app.store.repo('course_outcome').findOrThrow({ course_id: input.courseId }).map((o) => String(o.text)).slice(0, 8)
    : [];

  // The lecturer's name is never sent to a model — and an announcement on the board is signed.
  const scrub = nameScrubber(app, input.courseId);

  let notesBudget = mode.mode === 'notes' ? MAX_NOTES_CHARS : 0;
  const notes: string[] = [];
  for (const topic of scope.topics) {
    for (const note of topicNotes(app, topic.id, 3)) {
      if (notesBudget <= 0) break;
      const piece = note.text.slice(0, Math.min(1500, notesBudget));
      notes.push(`[week ${topic.weekNo ?? '?'} — ${topic.title.slice(0, 80)}]\n${scrub(piece)}`);
      notesBudget -= piece.length;
    }
  }
  // The lecturer's own notes on the same weeks: how they set out each topic is how the paper's
  // answers will be expected. Already free of names.
  const fromLecturer: string[] = [];
  for (const topic of mode.mode === 'notes' ? scope.topics : []) {
    if (notesBudget <= 0 || fromLecturer.length >= MAX_LECTURER_TOPICS) break;
    const way = lecturerWay(app, input.courseId, { label: topic.title });
    if (!way) continue;
    const piece = way.excerpt.slice(0, Math.min(1500, notesBudget));
    fromLecturer.push(`[week ${topic.weekNo ?? '?'} — ${topic.title.slice(0, 80)}; ${way.from}]`, piece);
    notesBudget -= piece.length;
  }

  const assessmentLine = scope.assessment
    ? `${String(scope.assessment.title)} (${String(scope.assessment.kind)}${scope.assessment.weight_pct !== null ? `, ${num(scope.assessment.weight_pct)}% of the grade` : ''}), ${durationMin} minutes`
    : `the next paper, ${durationMin} minutes`;

  const task: AiTask<z.infer<typeof predictionSchema>> = {
    kind: 'generate_question',
    schema: predictionSchema,
    messages: [
      {
        role: 'system',
        content: [
          'You are an experienced teaching assistant predicting the next exam paper a university lecturer will set.',
          'Base every prediction on the evidence given: the lecturer\'s past questions and practice-session',
          freshTypes
            ? 'questions show which topics they examine, how hard, how long, and how they expect an answer to be written — but this lecturer changes the kinds of question every year, so do NOT model new questions on the shapes of the old ones: write different kinds of question on the same topics, at the same level, answered the way their solutions answer; the class notes'
            : 'questions show their habits (what they ask, how they phrase it, how hard, how long); the class notes',
          'show what was actually taught. Stay inside the topics listed. Write questions in the language of the',
          'past questions. Each question must be answerable in the time it states, with a complete answer key.',
          'Say how likely each one is (0..1) and which numbered past questions it is modelled on. Also note what',
          'the evidence shows about how this lecturer sets papers.',
          MATH_NOTATION,
        ].join(' '),
      },
      {
        role: 'user',
        content: [
          `Course: ${String(course.title)}${course.code ? ` (${String(course.code)})` : ''}.`,
          `Paper: ${assessmentLine}. Write exactly ${count} questions that fit in that time.`,
          `Scope (${scope.reason}):`,
          ...scope.topics.map((t, i) => `  ${i + 1}. [week ${t.weekNo ?? '?'}] ${t.title}`),
          '',
          past.length > 0 ? 'Questions this lecturer has set before (numbered):' : 'No past questions are recorded yet.',
          ...past.map(
            (p, i) =>
              `  ${i + 1}. [${p.sourceKind === 'exam' ? 'exam' : p.sourceKind}: ${p.assessmentLabel}${p.askedYear ? ` ${p.askedYear}` : ''}${p.scope ? `, covered ${p.scope}` : ''}] ${p.prompt.slice(0, 600)}`,
          ),
          '',
          insights.length > 0 ? 'Already known about this lecturer:' : '',
          ...insights.map((ins) => `  - (${ins.kind}) ${ins.text}`),
          '',
          said.lines.length > 0 ? 'What the lecturer said, on the board or in announcements:' : '',
          ...said.lines.map((l) => `  - ${scrub(l)}`),
          '',
          fromBook.length > 0 ? "Exercises from the course's book that look like this lecturer's questions:" : '',
          ...fromBook.map((b) => `  - [${b.label ? `Exercise ${b.label}` : 'exercise'}, ${b.topic ? `week ${b.topic.weekNo ?? '?'}` : ''}] ${b.prompt.slice(0, 400)}`),
          '',
          mode.mode === 'catalogue'
            ? 'The student takes no notes in this course: follow the catalogue weekly plan above exactly.'
            : notes.length > 0
              ? 'Class notes for these weeks:'
              : 'No class notes are on file for these weeks.',
          ...notes,
          ...(fromLecturer.length > 0
            ? ['', LECTURER_WAY_RULE, 'Write every answerKey that way. The lecturer’s notes on these weeks:', ...fromLecturer]
            : []),
          ...(outcomes.length > 0 ? ['', 'Learning outcomes the catalogue states:', ...outcomes.map((o) => `  - ${o}`)] : []),
          '',
          'Return JSON: { summary, insights: [{kind, text}], questions: [{ topic (number from the scope list),',
          'prompt, answerKey, kind, level, estMinutes, likelihood, why, basedOn (numbers of past questions) }] }.',
        ].join('\n'),
      },
    ],
    hints: {
      requires: ['structured'],
      // Course material and the student's own notes only; no name, no schedule, no history.
      sensitivity: ['coursework'],
      minQuality: 0.6,
      estimatedTokens: 3000 + Math.ceil(notes.join('').length / 4),
    },
  };

  const generated = await app.ai.run(task);
  if (isErr(generated)) return fromBank(app, input.courseId, scope, count, durationMin, generated.error.message);

  const data = generated.value.data;
  const model = generated.value.report.route.model;
  const ctx = systemContext(app.now);

  const saved = txResult(app.store, () => {
    const prediction = app.store.repo('exam_prediction').insert(ctx, {
      course_id: input.courseId,
      assessment_id: scope.assessment ? String(scope.assessment.id) : null,
      scope_json: JSON.stringify(scope.topics.map((t) => t.nodeId)),
      summary: `${data.summary}\n\nScope: ${scope.reason}.`,
      model,
      basis: 'ai',
      duration_min: durationMin,
    } as never);
    if (isErr(prediction)) return prediction;
    const predictionId = String(prediction.value.id);

    let ord = 0;
    for (const q of data.questions) {
      // Filed by what the question is about; a small model often numbers every question 1.
      const byWords = matchTopic(q.prompt, scope.topics.map((t) => ({ id: t.id, title: t.title, weekNo: t.weekNo })));
      const topic = (byWords ? scope.topics.find((t) => t.id === byWords.topicId) : undefined) ?? scope.topics[q.topic - 1] ?? scope.topics[0]!;
      const level: QuestionLevel = q.level;
      const question = app.store.repo('question').insert(ctx, {
        course_id: input.courseId,
        node_id: topic.nodeId,
        kind: q.kind,
        level,
        prompt: q.prompt.trim(),
        answer_key: q.answerKey.trim(),
        expected_steps_json: '[]',
        est_minutes: Math.round(q.estMinutes),
        generated_by: 'prediction',
        content_hash: createHash('sha256').update(`prediction\0${predictionId}\0${q.prompt}`).digest('hex'),
        retired: 0,
      } as never);
      if (isErr(question)) return question;
      const basedOn = q.basedOn.map((n) => past[n - 1]?.id).filter((x): x is string => typeof x === 'string');
      const row = app.store.repo('prediction_question').insert(ctx, {
        prediction_id: predictionId,
        question_id: question.value.id,
        ord: ++ord,
        likelihood: q.likelihood,
        why: q.why.slice(0, 600) || null,
        based_on_json: JSON.stringify(basedOn),
      } as never);
      if (isErr(row)) return row;
    }
    return ok(predictionId);
  });
  if (isErr(saved)) return saved;

  // What the model noticed about the lecturer is kept against the lecturer, for next time.
  const code = course.code ? String(course.code) : null;
  for (const lecturer of lecturersOf(app, input.courseId)) {
    for (const insight of data.insights) {
      addInsight(app, { instructorId: lecturer, courseCode: code, kind: insight.kind, text: insight.text }, 'ai', {
        confidence: 0.5,
        evidence: past.map((p) => p.id),
      });
    }
  }

  const view = predictionView(app, saved.value);
  return view ? ok(view) : err(atlasError('internal', 'the prediction was saved but could not be read back'));
}

/**
 * With no model: a paper from what is already known — the lecturer's own past and practice
 * questions in scope first (they are the best predictor there is), then the bank's hardest.
 */
function fromBank(
  app: AtlasApp,
  courseId: string,
  scope: Scope,
  count: number,
  durationMin: number,
  why: string,
): Result<PredictionView, AtlasError> {
  const nodes = new Set(scope.topics.map((t) => t.nodeId));
  const past = listPastQuestions(app, courseId).filter((p) => p.nodeId !== null && nodes.has(p.nodeId));
  const pastIds = new Set(past.map((p) => p.questionId));
  // The book's problems that look most like the lecturer's come next: real problems, in scope.
  const fromBook = bookExercises(app, courseId, { topicIds: new Set(scope.topics.map((t) => t.id)), limit: 10 }).filter((b) => !pastIds.has(b.questionId));
  const bookIds = new Set(fromBook.map((b) => b.questionId));
  const bank = app.store
    .repo('question')
    .findOrThrow({ course_id: courseId, retired: 0 })
    .filter((q) => nodes.has(String(q.node_id)) && !pastIds.has(String(q.id)) && !bookIds.has(String(q.id)))
    .sort((a, b) => levelRank(String(b.level)) - levelRank(String(a.level)));

  const picked: { questionId: string; likelihood: number; why: string; basedOn: string[] }[] = [
    ...past.map((p) => ({
      questionId: p.questionId,
      likelihood: p.sourceKind === 'exam' ? 0.6 : 0.5,
      why: `${p.sourceKind === 'exam' ? 'Asked before' : 'Practice-session question'}: ${p.assessmentLabel}${p.askedYear ? ` ${p.askedYear}` : ''}.`,
      basedOn: [p.id],
    })),
    ...fromBook.map((b) => ({
      questionId: b.questionId,
      likelihood: Math.min(0.55, 0.25 + b.likeness / 2),
      why: `${b.filename}${b.label ? `, Exercise ${b.label}` : ''}${b.page ? ` (p. ${b.page})` : ''}. ${b.why ?? ''}`.trim(),
      basedOn: [] as string[],
    })),
    ...bank.map((q) => ({ questionId: String(q.id), likelihood: 0.3, why: 'From the question bank, at exam difficulty.', basedOn: [] })),
  ].slice(0, count);

  if (picked.length === 0) {
    return err(
      atlasError(
        'no_route_available',
        `No AI model could write a predicted paper (${why}), and there are no past, practice or bank questions in scope to assemble one from. Add past questions, or run "atlas ai-setup".`,
      ),
    );
  }

  const ctx = systemContext(app.now);
  const saved = txResult(app.store, () => {
    const prediction = app.store.repo('exam_prediction').insert(ctx, {
      course_id: courseId,
      assessment_id: scope.assessment ? String(scope.assessment.id) : null,
      scope_json: JSON.stringify([...nodes]),
      summary: `No AI model was available (${why.slice(0, 200)}), so this paper is assembled from the lecturer's past and practice questions in scope, then the bank. Scope: ${scope.reason}.`,
      model: null,
      basis: 'bank',
      duration_min: durationMin,
    } as never);
    if (isErr(prediction)) return prediction;
    let ord = 0;
    for (const p of picked) {
      const row = app.store.repo('prediction_question').insert(ctx, {
        prediction_id: prediction.value.id,
        question_id: p.questionId,
        ord: ++ord,
        likelihood: p.likelihood,
        why: p.why,
        based_on_json: JSON.stringify(p.basedOn),
      } as never);
      if (isErr(row)) return row;
    }
    return ok(String(prediction.value.id));
  });
  if (isErr(saved)) return saved;
  const view = predictionView(app, saved.value);
  return view ? ok(view) : err(atlasError('internal', 'the prediction was saved but could not be read back'));
}

const levelRank = (level: string): number => QuestionLevels.values.indexOf(level as QuestionLevel);

export function predictionView(app: AtlasApp, id: string): PredictionView | null {
  const row = app.store.repo('exam_prediction').findById(id);
  if (!row) return null;
  const course = app.store.repo('course').findById(String(row.course_id));
  const assessment = row.assessment_id ? app.store.repo('assessment').findById(String(row.assessment_id)) : null;
  const topics = listTopics(app, String(row.course_id));
  const byNode = new Map<string, (typeof topics)[number]>(topics.filter((t) => t.nodeId).map((t) => [String(t.nodeId), t]));
  const pastLabel = new Map(
    listPastQuestions(app, String(row.course_id)).map((p: PastQuestion) => [
      p.id,
      `${p.sourceKind === 'exam' ? '' : `${p.sourceKind}: `}${p.assessmentLabel}${p.askedYear ? ` ${p.askedYear}` : ''}`,
    ]),
  );

  const questions = app.store
    .repo('prediction_question')
    .findOrThrow({ prediction_id: id }, { orderBy: { column: 'ord' } })
    .flatMap((pq): PredictedQuestionView[] => {
      const q = loadQuestion(app, String(pq.question_id));
      if (!q) return [];
      const topic = byNode.get(String(q.nodeId));
      return [
        {
          id: String(pq.id),
          questionId: q.id,
          ord: num(pq.ord),
          prompt: q.prompt,
          answerKey: q.answerKey,
          topic: topic?.title ?? '',
          weekNo: topic?.weekNo ?? null,
          level: q.level,
          estMinutes: q.estMinutes,
          likelihood: num(pq.likelihood, 0.5),
          why: pq.why === null ? null : String(pq.why),
          basedOn: parseJson<string[]>(pq.based_on_json, []).map((pid) => pastLabel.get(pid) ?? 'a past question'),
        },
      ];
    });

  return {
    id,
    courseId: String(row.course_id),
    courseTitle: String(course?.title ?? ''),
    assessment: assessment
      ? { id: String(assessment.id), title: String(assessment.title), scheduledAt: assessment.scheduled_at ? String(assessment.scheduled_at) : null }
      : null,
    scope: parseJson<string[]>(row.scope_json, [])
      .map((n) => byNode.get(n))
      .filter((t): t is NonNullable<typeof t> => t !== undefined)
      .map((t) => ({ title: t.title, weekNo: t.weekNo })),
    summary: row.summary === null ? null : String(row.summary),
    basis: String(row.basis) as 'ai' | 'bank',
    model: row.model === null ? null : String(row.model),
    durationMin: num(row.duration_min, 45),
    createdAt: String(row.created_at),
    questions,
  };
}

export function listPredictions(app: AtlasApp, courseId?: string): PredictionView[] {
  const repo = app.store.repo('exam_prediction');
  const rows = courseId ? repo.findOrThrow({ course_id: courseId }) : repo.findAll();
  return rows
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
    .slice(0, 20)
    .map((r) => predictionView(app, String(r.id)))
    .filter((v): v is PredictionView => v !== null);
}

export function removePrediction(app: AtlasApp, id: string): Result<true, AtlasError> {
  const r = app.store.repo('exam_prediction').softDelete(studentContext(app.now), id, 'removed by student');
  return isErr(r) ? r : ok(true as const);
}

/** Sit the predicted paper under the clock it was predicted for. */
export function sitPrediction(app: AtlasApp, predictionId: string, mode: 'simulation' | 'hardcore' = 'simulation'): Result<ExamSessionView, AtlasError> {
  const view = predictionView(app, predictionId);
  if (!view) return err(atlasError('not_found', 'no such prediction'));
  return startExamWith(app, {
    courseId: view.courseId,
    assessmentId: view.assessment?.id ?? null,
    questionIds: view.questions.map((q) => q.questionId),
    durationMin: view.durationMin,
    title: `Possible exam — ${view.assessment?.title ?? view.courseTitle}`,
    mode,
  });
}

