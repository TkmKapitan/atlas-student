/**
 * The mistakes notebook and the mixed set.
 *
 * Two things the evidence on learning mathematics is clearest about, and that a check on one
 * topic cannot give:
 *
 *  - **A mistake is worth more than the question it was made on.** Every answer that lost most of
 *    its marks is kept here with what was written, what the marker said and — the student's own
 *    call — why it went wrong: the method was not chosen, the theorem was not remembered, an
 *    algebra slip, the idea itself, the clock. A mistake stays open until the same question, or a
 *    fresh variant of it, is answered well on a later day. Re-solving a problem whose solution was
 *    just read is recognition; a variant days later is the test.
 *
 *  - **Choosing the method is the skill a topic-by-topic check never asks for.** In a check the
 *    chapter heading has already said which method to use. A mixed set draws a few questions from
 *    several weeks already studied, in shuffled order, with the topic hidden until it is handed in —
 *    open mistakes first, then questions never tried.
 */

import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ok, err, isErr, atlasError, epochMs, type Result, type AtlasError } from '@atlas/contracts';
import { studentContext, systemContext } from '@atlas/store';
import type { AtlasApp } from './app.ts';
import { classPace } from './pace.ts';
import { listTopics } from './setup.ts';
import { loadQuestion } from './questions.ts';
import { startExamWith, dimensionFor, type ExamSessionView } from './exam.ts';
import { recordAttempt } from './learning.ts';
import { MATH_NOTATION } from './notation.ts';
import { num, parseJson, txResult } from './util.ts';

const DAY_MS = 86_400_000;
/** Below this share of the marks an answer is a mistake; at or above FIXED a later answer closes it. */
const MISSED = 0.6;
const FIXED = 0.7;

export const MISTAKE_CAUSES = ['strategy', 'recall_failure', 'calculation', 'conceptual', 'misread_question', 'time_pressure', 'careless'] as const;
export type MistakeCause = (typeof MISTAKE_CAUSES)[number];

export interface MistakeView {
  readonly attemptId: string;
  readonly questionId: string;
  readonly nodeId: string;
  readonly topic: string;
  readonly courseId: string | null;
  readonly course: string | null;
  readonly at: string;
  readonly prompt: string;
  readonly kind: string;
  /** What was written; null when the question was left blank. */
  readonly response: string | null;
  readonly scorePct: number;
  readonly note: string | null;
  readonly answerKey: string | null;
  /** "Quiz 1 2029" when the question was really set. */
  readonly past: string | null;
  readonly cause: MistakeCause | null;
  /** open: not answered well since; fixed: answered well on a later attempt (itself or a variant). */
  readonly status: 'open' | 'fixed';
  /** A variant written for it and not answered yet. */
  readonly variantWaiting: boolean;
}

export interface MixedCourse {
  readonly courseId: string;
  readonly label: string;
  readonly title: string;
  /** Weeks the set draws from. */
  readonly weeks: number;
  readonly topics: number;
  /** Questions it could ask now: open mistakes, then ones never tried. */
  readonly ready: number;
  readonly openMistakes: number;
}

export interface PracticeView {
  readonly mistakes: readonly MistakeView[];
  readonly open: number;
  readonly fixed: number;
  /** Open mistakes by the cause the student gave. */
  readonly byCause: Readonly<Record<string, number>>;
  readonly courses: readonly MixedCourse[];
  /**
   * Expected against got, over the last papers where a mark was guessed before marking: `gap` is
   * the mean of expected − got, in points. Positive means the student expects more than they get.
   */
  readonly calibration: { readonly papers: number; readonly gap: number } | null;
}

interface AttemptRow {
  id: string;
  question_id: string;
  node_id: string;
  submitted_at: string;
  response_text: string | null;
  score: number | null;
  max_score: number | null;
  prompt: string;
  kind: string;
  answer_key: string | null;
  rubric_json: string | null;
  course_id: string | null;
  topic: string | null;
  code: string | null;
  course_title: string | null;
  check_note: string | null;
  check_response: string | null;
  exam_note: string | null;
  exam_response: string | null;
}

const ratio = (row: { score: number | null; max_score: number | null }): number =>
  num(row.max_score) > 0 ? num(row.score) / num(row.max_score) : 0;

const variantOf = (rubricJson: string | null): string | null => {
  const rubric = parseJson<{ variantOf?: unknown }>(rubricJson, {});
  return typeof rubric.variantOf === 'string' ? rubric.variantOf : null;
};

function attempts(app: AtlasApp): AttemptRow[] {
  return app.store.db.all<AttemptRow>(
    `SELECT a.id, a.question_id, a.node_id, a.submitted_at, a.response_text, a.score, a.max_score,
            q.prompt, q.kind, q.answer_key, q.rubric_json, q.course_id,
            n.label AS topic, c.code, c.title AS course_title,
            sc.grader_note AS check_note, sc.response_text AS check_response,
            eq.grader_note AS exam_note, eq.response_text AS exam_response
       FROM attempt a
       JOIN question q ON q.id = a.question_id
       LEFT JOIN kg_node n ON n.id = a.node_id
       LEFT JOIN course c ON c.id = q.course_id
       LEFT JOIN study_check sc ON sc.attempt_id = a.id AND sc.deleted_at IS NULL
       LEFT JOIN exam_session_question eq ON eq.attempt_id = a.id
      WHERE a.deleted_at IS NULL AND a.submitted_at IS NOT NULL AND a.max_score > 0
        AND q.kind <> 'true_false'
      ORDER BY a.submitted_at`,
  );
}

function pastLabelOf(app: AtlasApp, questionId: string): string | null {
  return loadQuestion(app, questionId)?.past ?? null;
}

/** Mistakes and mixed sets from every course, or from one (`courseId`). */
export function practiceView(app: AtlasApp, courseId: string | null = null): PracticeView {
  const rows = attempts(app);
  const causes = new Map(
    app.store
      .repo('error_record')
      .findOrThrow({ detected_by: 'student' })
      .map((r) => [String(r.attempt_id), String(r.error_type) as MistakeCause]),
  );

  // Every later good answer, by the question it speaks for: itself, and the one it is a variant of.
  const goodAt = new Map<string, number[]>();
  for (const row of rows) {
    if (ratio(row) < FIXED) continue;
    const at = Date.parse(row.submitted_at);
    for (const id of [row.question_id, variantOf(row.rubric_json)]) {
      if (id) goodAt.set(id, [...(goodAt.get(id) ?? []), at]);
    }
  }
  // Variants written and not yet answered.
  const answered = new Set(rows.map((r) => r.question_id));
  const waiting = new Set<string>();
  for (const q of app.store.db.all<{ id: string; rubric_json: string | null }>(
    `SELECT id, rubric_json FROM question WHERE deleted_at IS NULL AND retired = 0 AND rubric_json LIKE '%variantOf%'`,
  )) {
    const source = variantOf(q.rubric_json);
    if (source && !answered.has(q.id)) waiting.add(source);
  }

  // One entry per question: its latest miss.
  const latestMiss = new Map<string, AttemptRow>();
  for (const row of rows) if (ratio(row) < MISSED) latestMiss.set(row.question_id, row);

  const mistakes: MistakeView[] = [...latestMiss.values()]
    .map((row): MistakeView => {
      const at = Date.parse(row.submitted_at);
      const fixed = (goodAt.get(row.question_id) ?? []).some((t) => t > at);
      const response = (row.response_text ?? row.check_response ?? row.exam_response ?? '').trim();
      return {
        attemptId: row.id,
        questionId: row.question_id,
        nodeId: row.node_id,
        topic: row.topic ?? 'unknown',
        courseId: row.course_id,
        course: row.code ?? row.course_title,
        at: row.submitted_at,
        prompt: row.prompt,
        kind: row.kind,
        response: response.length > 0 ? response : null,
        scorePct: Math.round(ratio(row) * 100),
        note: row.check_note ?? row.exam_note,
        answerKey: row.answer_key,
        past: pastLabelOf(app, row.question_id),
        cause: causes.get(row.id) ?? null,
        status: fixed ? 'fixed' : 'open',
        variantWaiting: waiting.has(row.question_id),
      };
    })
    .filter((m) => courseId === null || m.courseId === courseId)
    .sort((a, b) => Number(a.status === 'fixed') - Number(b.status === 'fixed') || b.at.localeCompare(a.at));

  const byCause: Record<string, number> = {};
  for (const m of mistakes) {
    if (m.status !== 'open') continue;
    const key = m.response === null ? 'blank' : m.cause ?? 'untagged';
    byCause[key] = (byCause[key] ?? 0) + 1;
  }

  const courses: MixedCourse[] = app.store
    .repo('course')
    .findAll({ orderBy: [{ column: 'code' }, { column: 'title' }] })
    .filter((c) => num(c.archived) !== 1 && (courseId === null || String(c.id) === courseId))
    .map((course) => {
      const pool = mixedPool(app, String(course.id));
      return {
        courseId: String(course.id),
        label: course.code ? String(course.code) : String(course.title),
        title: String(course.title),
        weeks: pool.weeks,
        topics: pool.nodes.size,
        ready: pool.questions.length,
        openMistakes: mistakes.filter((m) => m.status === 'open' && m.courseId === String(course.id)).length,
      };
    })
    .filter((c) => c.ready > 0 || c.openMistakes > 0);

  return {
    mistakes,
    open: mistakes.filter((m) => m.status === 'open').length,
    fixed: mistakes.filter((m) => m.status === 'fixed').length,
    byCause,
    courses,
    calibration: calibrationOf(app),
  };
}

function calibrationOf(app: AtlasApp): PracticeView['calibration'] {
  const papers = app.store.db.all<{ expected_pct: number; pct: number }>(
    `SELECT expected_pct, pct FROM exam_session
      WHERE expected_pct IS NOT NULL AND pct IS NOT NULL AND state <> 'in_progress'
      ORDER BY ended_at DESC LIMIT 10`,
  );
  if (papers.length === 0) return null;
  // A paper's own mark is kept as a share of one; what was expected, out of a hundred.
  const gap = papers.reduce((sum, p) => sum + (num(p.expected_pct) - num(p.pct) * 100), 0) / papers.length;
  return { papers: papers.length, gap: Math.round(gap) };
}

// --- on paper, marked by the student (the phone) -------------------------------------------------

export const selfMarkInput = z.object({
  questionId: z.string().uuid(),
  verdict: z.enum(['right', 'partly', 'wrong']),
  /** The phone's own reference for this answer: sent twice, it counts once. */
  clientRef: z.string().uuid(),
});

/**
 * A question worked on paper and marked by the student against its answer. It is an attempt like
 * any other — it can put a mistake right, and it moves the question down the mixed set's order —
 * but it is weighed as a student's own mark, which the mastery model trusts less than a marker's.
 */
export function selfMark(app: AtlasApp, raw: unknown): Result<{ attemptId: string }, AtlasError> {
  const parsed = selfMarkInput.safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', 'a question and right, partly or wrong'));
  const { questionId, verdict, clientRef } = parsed.data;

  const twin = app.store.db.get<{ id: string }>(`SELECT id FROM attempt WHERE client_ref = ?`, [clientRef]);
  if (twin) return ok({ attemptId: twin.id });

  const question = loadQuestion(app, questionId);
  if (!question) return err(atlasError('not_found', 'the question is no longer in the bank'));

  const score = verdict === 'right' ? 1 : verdict === 'partly' ? 0.5 : 0;
  const expectedMs = question.estMinutes * 60_000;
  const recorded = recordAttempt(app, {
    nodeId: question.nodeId,
    questionId: question.id,
    mode: 'practice',
    level: question.level,
    dimension: dimensionFor(question.kind, question.level),
    score,
    finalAnswerCorrect: score >= 0.999,
    durationMs: expectedMs,
    expectedMs,
    confidence: 0.6,
    gradedBy: 'student',
    responseText: '(worked on paper — marked by you)',
  });
  if (isErr(recorded)) return recorded;
  app.store.repo('attempt').update(systemContext(app.now), recorded.value.attemptId, { client_ref: clientRef } as never);
  return ok({ attemptId: recorded.value.attemptId });
}

export interface PhonePracticeQuestion {
  readonly id: string;
  readonly prompt: string;
  readonly answerKey: string;
  readonly topic: string;
  readonly past: string | null;
}

export interface PhonePractice {
  readonly generatedAt: string;
  /** Open mistakes; `retry` when one is old enough that trying it again is a test, not a re-read. */
  readonly mistakes: readonly (MistakeView & { readonly retry: boolean })[];
  readonly open: number;
  readonly byCause: Readonly<Record<string, number>>;
  /** Per course, a mixed set to work on paper: shuffled across topics, each with its answer. */
  readonly sets: readonly { readonly courseId: string; readonly label: string; readonly questions: readonly PhonePracticeQuestion[] }[];
}

const PHONE_SET = 8;
const PHONE_MISTAKES = 40;

/** What the phone carries for practice away from the desk: the open mistakes and a set per course. */
export function phonePractice(app: AtlasApp): PhonePractice {
  const view = practiceView(app);
  const now = epochMs(app.now);
  const sets = view.courses
    .map((course) => {
      const pool = mixedPool(app, course.courseId);
      const perNode = new Map<string, number>();
      const chosen: PoolQuestion[] = [];
      const loaded = new Map<string, PhonePracticeQuestion>();
      for (const q of pool.questions) {
        if (chosen.length >= PHONE_SET) break;
        if ((perNode.get(q.nodeId) ?? 0) >= 2) continue;
        const full = loadQuestion(app, q.id);
        // Marked by the student, so only a question with an answer to mark against.
        if (!full || !full.answerKey || full.answerKey.trim().length === 0) continue;
        const node = app.store.repo('kg_node').findById(q.nodeId);
        loaded.set(q.id, { id: q.id, prompt: full.prompt, answerKey: full.answerKey, topic: node ? String(node.label) : '', past: full.past ?? null });
        perNode.set(q.nodeId, (perNode.get(q.nodeId) ?? 0) + 1);
        chosen.push(q);
      }
      return {
        courseId: course.courseId,
        label: course.label,
        questions: interleave(chosen, seedOf(app.now.slice(0, 10))).map((q) => loaded.get(q.id)!),
      };
    })
    .filter((set) => set.questions.length > 0);

  return {
    generatedAt: app.now,
    mistakes: view.mistakes
      .filter((m) => m.status === 'open')
      .slice(0, PHONE_MISTAKES)
      .map((m) => ({ ...m, retry: m.answerKey !== null && now - Date.parse(m.at) >= DAY_MS })),
    open: view.open,
    byCause: view.byCause,
    sets,
  };
}

const causeInput = z.object({ cause: z.enum(MISTAKE_CAUSES).nullable() });

/** The student's own call on why an answer went wrong. Theirs to change, and to take back. */
export function tagMistake(app: AtlasApp, attemptId: string, raw: unknown): Result<true, AtlasError> {
  const parsed = causeInput.safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', 'not a cause'));
  const attempt = app.store.repo('attempt').findById(attemptId);
  if (!attempt) return err(atlasError('not_found', 'no such answer'));
  return txResult(app.store, () => {
    const ctx = studentContext(app.now);
    const repo = app.store.repo('error_record');
    const existing = repo.findOne({ attempt_id: attemptId, detected_by: 'student' });
    if (parsed.data.cause === null) {
      if (existing) repo.softDelete(ctx, String(existing.id));
      return ok(true);
    }
    if (existing) {
      const updated = repo.update(ctx, String(existing.id), { error_type: parsed.data.cause } as never);
      return isErr(updated) ? updated : ok(true);
    }
    const created = repo.insert(ctx, {
      attempt_id: attemptId,
      node_id: attempt.node_id,
      error_type: parsed.data.cause,
      severity: 'moderate',
      description: 'tagged by the student',
      confidence: 1,
      detected_by: 'student',
      under_time_pressure: parsed.data.cause === 'time_pressure' ? 1 : 0,
    } as never);
    return isErr(created) ? created : ok(true);
  });
}

// --- a variant of a missed question -------------------------------------------------------------

const normalise = (text: string): string => text.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * A fresh question on the same method as one that was missed: same idea, same kind of task, other
 * numbers or another function. It goes into the bank marked as that question's variant and is asked
 * first in the next mixed set of its course.
 */
/** "QUESTION: … ANSWER: …", the answer's label at the start of a line. */
function splitVariant(text: string): { prompt: string; answerKey: string } {
  const q = /QUESTION:/i.exec(text);
  if (!q) return { prompt: '', answerKey: '' };
  const label = /ANSWER:/gi;
  label.lastIndex = q.index + q[0].length;
  for (let a = label.exec(text); a !== null; a = label.exec(text)) {
    const lineStart = text.lastIndexOf('\n', a.index - 1);
    if (lineStart >= q.index && text.slice(lineStart + 1, a.index).trim() === '') {
      return { prompt: text.slice(q.index + q[0].length, lineStart).trim(), answerKey: text.slice(a.index + a[0].length).trim() };
    }
  }
  return { prompt: '', answerKey: '' };
}

export async function writeVariant(app: AtlasApp, attemptId: string): Promise<Result<{ questionId: string; prompt: string }, AtlasError>> {
  const attempt = app.store.repo('attempt').findById(attemptId);
  if (!attempt) return err(atlasError('not_found', 'no such answer'));
  const source = loadQuestion(app, String(attempt.question_id));
  if (!source) return err(atlasError('not_found', 'the question is no longer in the bank'));
  const row = app.store.repo('question').findById(source.id);
  const node = app.store.repo('kg_node').findById(String(source.nodeId));

  const answered = await app.ai.text(
    'generate_question',
    [
      {
        role: 'user',
        content: [
          'A university student got the question below wrong. Write ONE new question that tests the same',
          'method and the same idea at the same difficulty — an isomorphic variant: other numbers, another function or',
          'matrix, another instance of the same kind of statement to prove. Not the same question reworded, and not a',
          'harder or a different kind of question. It must be solvable by hand and must have a definite answer.',
          '',
          MATH_NOTATION,
          '',
          'Reply in exactly this form and nothing else:',
          'QUESTION:',
          '<the new question>',
          'ANSWER:',
          '<the full worked answer, step by step, the way a marker would want to see it>',
          ...(node ? ['', `Topic: ${String(node.label)}`] : []),
          '',
          'THE ORIGINAL QUESTION:',
          '"""',
          source.prompt.slice(0, 3000),
          '"""',
          ...(source.answerKey ? ['', 'ITS ANSWER:', '"""', source.answerKey.slice(0, 3000), '"""'] : []),
        ].join('\n'),
      },
    ],
    { requires: [], sensitivity: ['coursework'], minQuality: 0.6 },
  );
  if (isErr(answered)) return answered;

  // A model's text is input like any other: capped, and read with literal searches — the lazy
  // expression this replaces was cubic on a question of blank lines.
  const text = answered.value.text.replace(/\r\n/g, '\n').slice(0, 32_768);
  const { prompt, answerKey } = splitVariant(text);
  if (prompt.length < 15 || answerKey.length < 10) {
    return err(atlasError('provider_error', 'the model did not write a usable variant — try again'));
  }
  if (normalise(prompt) === normalise(source.prompt)) {
    return err(atlasError('provider_error', 'the model repeated the same question — try again'));
  }
  const hash = createHash('sha256').update(`${String(source.nodeId)}\0${normalise(prompt)}`).digest('hex');
  const twin = app.store.repo('question').findOne({ content_hash: hash });
  if (twin) return ok({ questionId: String(twin.id), prompt: String(twin.prompt) });

  return txResult(app.store, () => {
    const created = app.store.repo('question').insert(systemContext(app.now), {
      course_id: row?.course_id ?? null,
      node_id: source.nodeId,
      kind: source.kind === 'mcq' ? 'short_answer' : source.kind,
      level: source.level,
      prompt,
      answer_key: answerKey,
      rubric_json: JSON.stringify({ variantOf: source.id }),
      expected_steps_json: '[]',
      est_minutes: source.estMinutes,
      generated_by: 'ai',
      content_hash: hash,
      retired: 0,
    } as never);
    if (isErr(created)) return created;
    return ok({ questionId: String(created.value.id), prompt });
  });
}

// --- the mixed set ------------------------------------------------------------------------------

interface PoolQuestion {
  readonly id: string;
  readonly nodeId: string;
  readonly estMinutes: number;
  /** 0 a waiting variant of a mistake, 1 an open mistake due again, 2 never tried, 3 tried longest ago. */
  readonly rank: number;
  readonly lastAt: number;
}

/**
 * What a mixed set of a course can draw from: written questions on the topics already studied
 * (failing that, already taught), ranked — a waiting variant, an open mistake at least a day old,
 * a question never tried, then the ones tried longest ago.
 */
function mixedPool(app: AtlasApp, courseId: string): { questions: PoolQuestion[]; nodes: Set<string>; weeks: number } {
  const pace = classPace(app).find((p) => p.courseId === courseId);
  const reach = Math.max(pace?.classWeek ?? 0, 0);
  const taught = listTopics(app, courseId).filter((t) => t.nodeId !== null && t.weekNo !== null && t.weekNo <= reach);
  if (taught.length === 0) return { questions: [], nodes: new Set(), weeks: 0 };

  // Interleaving is for what has been met already: a topic counts once anything was done on it.
  const touched = new Set<string>([
    ...app.store.repo('study_gate').findAll().map((g) => String(g.node_id)),
    ...app.store.repo('study_session').findAll().filter((s) => String(s.state) !== 'abandoned').map((s) => String(s.node_id)),
    ...app.store.repo('mastery').findAll().filter((m) => num(m.evidence_count) > 0).map((m) => String(m.node_id)),
  ]);
  const studied = taught.filter((t) => touched.has(String(t.nodeId)));
  const scope = studied.length >= 2 ? studied : taught;
  const nodes = new Set(scope.map((t) => String(t.nodeId)));
  const weeks = new Set(scope.map((t) => t.weekNo)).size;

  const bank = app.store.db
    .all<{ id: string; node_id: string; est_minutes: number | null; rubric_json: string | null }>(
      `SELECT id, node_id, est_minutes, rubric_json FROM question
        WHERE deleted_at IS NULL AND retired = 0 AND course_id = ? AND kind NOT IN ('true_false', 'mcq')`,
      [courseId],
    )
    .filter((q) => nodes.has(q.node_id));

  const history = new Map<string, { last: number; lastRatio: number; best: number }>();
  for (const a of app.store.db.all<{ question_id: string; submitted_at: string; score: number | null; max_score: number | null }>(
    `SELECT question_id, submitted_at, score, max_score FROM attempt
      WHERE deleted_at IS NULL AND submitted_at IS NOT NULL AND max_score > 0 ORDER BY submitted_at`,
  )) {
    const r = ratio(a);
    const prev = history.get(a.question_id);
    history.set(a.question_id, { last: Date.parse(a.submitted_at), lastRatio: r, best: Math.max(prev?.best ?? 0, r) });
  }
  // A question in a paper being sat now is not asked beside itself.
  const live = new Set(
    app.store.db
      .all<{ question_id: string }>(
        `SELECT eq.question_id FROM exam_session_question eq JOIN exam_session s ON s.id = eq.exam_session_id WHERE s.state = 'in_progress'`,
      )
      .map((r) => r.question_id),
  );

  const now = epochMs(app.now);
  const questions: PoolQuestion[] = [];
  for (const q of bank) {
    if (live.has(q.id)) continue;
    const h = history.get(q.id);
    const source = variantOf(q.rubric_json);
    let rank: number;
    if (!h) rank = source ? 0 : 2;
    else if (h.lastRatio < MISSED) {
      // Missed today: not again today — that would be reading the answer back.
      if (now - h.last < DAY_MS) continue;
      rank = 1;
    } else if (now - h.last < 7 * DAY_MS) continue;
    else rank = 3;
    questions.push({ id: q.id, nodeId: q.node_id, estMinutes: Math.max(2, num(q.est_minutes, 6)), rank, lastAt: h?.last ?? 0 });
  }
  questions.sort((a, b) => a.rank - b.rank || a.lastAt - b.lastAt);
  return { questions, nodes, weeks };
}

const mixedInput = z.object({ courseId: z.string().uuid(), count: z.number().int().min(3).max(10).default(5) });

/** Sit a mixed set: a short practice paper across the weeks studied, topics hidden until handed in. */
export function startMixedSet(app: AtlasApp, raw: unknown): Result<ExamSessionView, AtlasError> {
  const parsed = mixedInput.safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', 'a course and 3 to 10 questions'));
  const { courseId, count } = parsed.data;
  const course = app.store.repo('course').findById(courseId);
  if (!course) return err(atlasError('not_found', 'course not found'));

  const pool = mixedPool(app, courseId);
  if (pool.questions.length < 2) {
    return err(
      atlasError(
        'insufficient_evidence',
        'There are not enough questions to mix yet. Pass a check in two topics of this course, or add past questions under Exams — a mixed set needs questions from more than one topic.',
      ),
    );
  }

  // At most two from a topic, and never two of the same topic in a row while another is left:
  // the point is that the next question does not say which method it wants.
  const perNode = new Map<string, number>();
  const chosen: PoolQuestion[] = [];
  for (const q of pool.questions) {
    if (chosen.length >= count) break;
    if ((perNode.get(q.nodeId) ?? 0) >= 2) continue;
    perNode.set(q.nodeId, (perNode.get(q.nodeId) ?? 0) + 1);
    chosen.push(q);
  }
  const ordered = interleave(chosen, seedOf(app.now));

  const label = course.code ? String(course.code) : String(course.title);
  return startExamWith(app, {
    courseId,
    questionIds: ordered.map((q) => q.id),
    durationMin: Math.max(10, Math.round(ordered.reduce((sum, q) => sum + q.estMinutes, 0))),
    title: `${MIXED_TITLE} — ${label}`,
    mode: 'practice',
  });
}

/** How a mixed set's blueprint is titled; the exam room hides topics for a paper that starts so. */
export const MIXED_TITLE = 'Mixed practice';

const seedOf = (iso: string): number => [...iso].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7);

/** Shuffled, then spread so that neighbours differ in topic wherever the set allows. */
function interleave(questions: readonly PoolQuestion[], seed: number): PoolQuestion[] {
  let s = seed || 1;
  const random = (): number => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x1_0000_0000;
  };
  const groups = new Map<string, PoolQuestion[]>();
  for (const q of questions) groups.set(q.nodeId, [...(groups.get(q.nodeId) ?? []), q]);
  const out: PoolQuestion[] = [];
  while (out.length < questions.length) {
    const prev = out[out.length - 1]?.nodeId;
    const left = [...groups.entries()].filter(([, list]) => list.length > 0);
    const other = left.filter(([node]) => node !== prev);
    // The topic with the most left goes next (never the one just asked, while another is left):
    // taking the fullest first is what keeps the last two from being the same topic.
    const ranked = (other.length > 0 ? other : left)
      .map(([, list]) => ({ list, tie: random() }))
      .sort((a, b) => b.list.length - a.list.length || a.tie - b.tie);
    out.push(ranked[0]!.list.shift()!);
  }
  return out;
}
