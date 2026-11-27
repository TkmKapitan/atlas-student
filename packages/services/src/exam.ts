/**
 * Sitting an exam (spec §30–§33).
 *
 * The point of this mode is a number that predicts a grade. Everything below exists to protect
 * that number from the four ways it usually stops meaning anything:
 *
 *   1. **The paper is built around the student.** Handled in the kernel: a simulation allocates
 *      by the exam's own topic weighting and ignores mastery entirely.
 *   2. **The paper is the same questions as last time.** Handled in the bank: unseen questions
 *      first, nothing repeated inside one paper.
 *   3. **The clock is the client's.** Handled here. The deadline is computed from the stored
 *      start time and enforced on every write, because a timer a browser owns is a timer the
 *      browser can pause.
 *   4. **Unmarked answers quietly score zero.** Handled here, and it is the one that would do
 *      the most damage. A question nobody has marked is not a question answered wrongly; it is
 *      excluded from the percentage and reported separately, so a student without a local model
 *      sees "62% over the 8 questions that could be marked" rather than a fictional 41%.
 *
 * Marks move mastery through exactly the same path as any other attempt. An exam is stronger
 * evidence than practice, but it is not a different kind of evidence, and giving it a private
 * route into the student model is how two subsystems start disagreeing about what is known.
 */

import {
  ok,
  err,
  isErr,
  atlasError,
  instant,
  epochMs,
  calendarDate,
  QuestionLevels,
  DifficultyStages,
  type Result,
  type AtlasError,
  type NodeId,
  type IsoInstant,
  type ExamMode,
  type QuestionLevel,
  type QuestionKind,
  type Dimension,
  type DifficultyStage,
} from '@atlas/contracts';
import { studentContext, systemContext } from '@atlas/store';
import { planExam, weekRange, constants, examStrategy, type BlueprintTopic, type Blueprint, type ExamStrategy, type StrategyQuestion } from '@atlas/kernel';
import type { AtlasApp } from './app.ts';
import { loadMastery, recordAttempt } from './learning.ts';
import { stagesFor } from './difficulty.ts';
import { pickQuestion, loadQuestion, generateQuestions, type BankQuestion } from './questions.ts';
import { markResponse, type Marked } from './marking.ts';
import { num, parseJson, txResult } from './util.ts';

// --- rules (§32) -------------------------------------------------------------

export interface ExamRules {
  readonly timed: boolean;
  /** May the student return to an earlier question? */
  readonly allowNavigation: boolean;
  readonly allowFlagging: boolean;
  readonly allowHints: boolean;
  readonly allowAiHelp: boolean;
  readonly revealAnswers: 'never' | 'after_submit';
}

/**
 * Restrictions are configuration, not a code path (§32).
 *
 * Hardcore forbids going back on purpose. The habit a simulation is meant to build is deciding
 * and committing under time pressure; a paper that lets you circle back forever rehearses a
 * freedom the real room will not give you.
 */
const DEFAULT_RULES: Readonly<Record<ExamMode, ExamRules>> = {
  practice: {
    timed: false,
    allowNavigation: true,
    allowFlagging: true,
    allowHints: true,
    allowAiHelp: true,
    revealAnswers: 'after_submit',
  },
  simulation: {
    timed: true,
    allowNavigation: true,
    allowFlagging: true,
    allowHints: false,
    allowAiHelp: false,
    revealAnswers: 'after_submit',
  },
  hardcore: {
    timed: true,
    allowNavigation: false,
    allowFlagging: false,
    allowHints: false,
    allowAiHelp: false,
    revealAnswers: 'after_submit',
  },
  boss: {
    timed: true,
    allowNavigation: false,
    allowFlagging: false,
    allowHints: false,
    allowAiHelp: false,
    revealAnswers: 'after_submit',
  },
};

const rulesFor = (mode: ExamMode): ExamRules => DEFAULT_RULES[mode];

// --- views -------------------------------------------------------------------

export interface ExamQuestionView {
  readonly ord: number;
  readonly questionId: string;
  readonly topic: string;
  readonly nodeId: NodeId;
  readonly kind: QuestionKind;
  readonly level: QuestionLevel;
  readonly points: number;
  readonly prompt: string;
  readonly options: readonly { id: string; ord: number; text: string }[];
  readonly responseText: string | null;
  readonly responseOptionId: string | null;
  readonly flagged: boolean;
  readonly answered: boolean;
  /** Only after submission, and only when the rules allow it. */
  readonly score: number | null;
  readonly gradedBy: string | null;
  readonly graderNote: string | null;
  readonly answerKey: string | null;
  readonly expectedSteps: readonly string[];
  /** "Quiz 1 2029" when this question was really set before. */
  readonly past: string | null;
}

export interface ExamSessionView {
  readonly id: string;
  readonly courseId: string;
  readonly courseTitle: string;
  /** The paper's own title — "Mixed practice — MAT 2061", "Possible exam — Quiz 2". */
  readonly title: string | null;
  readonly mode: ExamMode;
  readonly state: string;
  readonly startedAt: string;
  readonly deadlineAt: string | null;
  readonly secondsRemaining: number | null;
  readonly durationMin: number;
  readonly rules: ExamRules;
  readonly questions: readonly ExamQuestionView[];
  readonly totalPoints: number;
  readonly answeredCount: number;
  /** How many questions the blueprint asked for, against how many the bank could fill. */
  readonly plannedCount: number;
  readonly coverage: number;
  readonly substitutions: number;
  readonly note: string | null;
}

// --- starting ----------------------------------------------------------------

export interface StartExamInput {
  readonly courseId: string;
  readonly assessmentId?: string | null | undefined;
  readonly mode: ExamMode;
  readonly questionCount?: number | undefined;
  readonly durationMin?: number | undefined;
  /** Write new questions when the bank cannot fill a slot. Costs inference; off by default. */
  readonly generateMissing?: boolean | undefined;
}

export async function startExam(
  app: AtlasApp,
  input: StartExamInput,
): Promise<Result<ExamSessionView, AtlasError>> {
  const course = app.store.repo('course').findById(input.courseId);
  if (!course) return err(atlasError('not_found', 'course not found'));

  const open = app.store
    .repo('exam_session')
    .findOrThrow({ course_id: input.courseId, state: 'in_progress' });
  if (open.length > 0) {
    return err(
      atlasError('conflict', 'there is already a paper in progress for this course', {
        details: { sessionId: String(open[0]!.id) },
      }),
    );
  }

  const assessment = input.assessmentId
    ? app.store.repo('assessment').findById(input.assessmentId)
    : null;

  const scope = topicsForExam(app, input.courseId, assessment);
  if (scope.topics.length === 0) {
    return err(
      atlasError('validation_failed', 'this course has no topics yet, so there is nothing to examine'),
    );
  }

  const durationMin = Math.max(5, Math.min(300, Math.trunc(input.durationMin ?? defaultDuration(assessment))));
  const questionCount = Math.max(1, Math.min(60, Math.trunc(input.questionCount ?? defaultCount(durationMin))));

  const blueprint = planExam({
    mode: input.mode,
    topics: scope.topics,
    questionCount,
    durationMin,
    stage: currentStage(app, scope.topics),
  });

  const filled = await fillSlots(app, input, blueprint, durationMin);

  if (filled.questions.length === 0) {
    // "Could only fill 0 of 6" is technically the shortfall note and practically useless. When
    // nothing at all could be filled the problem is the empty bank, so say that instead.
    return err(
      atlasError(
        'not_found',
        'there are no questions in the bank for this course yet — generate some, or add them by hand',
      ),
    );
  }

  const now = app.now;
  const ctx = studentContext(now);

  return txResult(app.store, () => {
    const blueprintRow = app.store.repo('exam_blueprint').insert(ctx, {
      course_id: input.courseId,
      assessment_id: assessment ? String(assessment.id) : null,
      title: `${input.mode} — ${String(course.title)}`,
      difficulty_profile: input.mode,
      duration_min: durationMin,
      question_count: filled.questions.length,
      topic_weights_json: JSON.stringify(
        Object.fromEntries(scope.topics.map((t) => [t.nodeId, t.weight])),
      ),
      rules_json: JSON.stringify(rulesFor(input.mode)),
    } as never);
    if (isErr(blueprintRow)) return blueprintRow;

    const session = app.store.repo('exam_session').insert(ctx, {
      blueprint_id: blueprintRow.value.id,
      course_id: input.courseId,
      mode: input.mode,
      started_at: now,
      duration_min: durationMin,
      state: 'in_progress',
      max_score: filled.questions.reduce((sum, q) => sum + q.points, 0),
    } as never);
    if (isErr(session)) return session;
    const sessionId = String(session.value.id);

    for (const slot of filled.questions) {
      const row = app.store.repo('exam_session_question').insert(ctx, {
        exam_session_id: sessionId,
        question_id: slot.questionId,
        ord: slot.ord,
        points: slot.points,
        flagged: 0,
      } as never);
      if (isErr(row)) return row;
    }

    const view = buildView(app, sessionId);
    return view === null ? err(atlasError('storage_failure', 'the paper could not be read back')) : ok({
      ...view,
      note: filled.note,
    });
  });
}

export interface StartExamWithInput {
  readonly courseId: string;
  readonly assessmentId?: string | null | undefined;
  readonly questionIds: readonly string[];
  readonly durationMin: number;
  readonly title: string;
  readonly mode?: ExamMode | undefined;
}

/**
 * Sit a paper whose questions were chosen already — a predicted paper, not a blueprint.
 *
 * Same session, same rules, same marking as any other paper, so a predicted paper's result is
 * evidence like any other; only where the questions came from differs.
 */
export function startExamWith(app: AtlasApp, input: StartExamWithInput): Result<ExamSessionView, AtlasError> {
  const course = app.store.repo('course').findById(input.courseId);
  if (!course) return err(atlasError('not_found', 'course not found'));
  const open = app.store.repo('exam_session').findOrThrow({ course_id: input.courseId, state: 'in_progress' });
  if (open.length > 0) {
    return err(
      atlasError('conflict', 'there is already a paper in progress for this course — finish or abandon it first', {
        details: { sessionId: String(open[0]!.id) },
      }),
    );
  }

  const questions = input.questionIds
    .map((id) => loadQuestion(app, id))
    .filter((q): q is NonNullable<typeof q> => q !== null);
  if (questions.length === 0) return err(atlasError('not_found', 'none of those questions exist any more'));

  const mode: ExamMode = input.mode ?? 'simulation';
  const durationMin = Math.max(5, Math.min(300, Math.trunc(input.durationMin)));
  const ctx = studentContext(app.now);

  return txResult(app.store, () => {
    const blueprintRow = app.store.repo('exam_blueprint').insert(ctx, {
      course_id: input.courseId,
      assessment_id: input.assessmentId ?? null,
      title: input.title,
      difficulty_profile: mode,
      duration_min: durationMin,
      question_count: questions.length,
      topic_weights_json: JSON.stringify(Object.fromEntries(questions.map((q) => [q.nodeId, 1]))),
      rules_json: JSON.stringify(rulesFor(mode)),
    } as never);
    if (isErr(blueprintRow)) return blueprintRow;

    const points = questions.map((q) => constants.EXAM_LEVEL_POINTS[q.level]);
    const session = app.store.repo('exam_session').insert(ctx, {
      blueprint_id: blueprintRow.value.id,
      course_id: input.courseId,
      mode,
      started_at: app.now,
      duration_min: durationMin,
      state: 'in_progress',
      max_score: points.reduce((a, b) => a + b, 0),
    } as never);
    if (isErr(session)) return session;
    const sessionId = String(session.value.id);

    for (const [index, question] of questions.entries()) {
      const row = app.store.repo('exam_session_question').insert(ctx, {
        exam_session_id: sessionId,
        question_id: question.id,
        ord: index + 1,
        points: points[index]!,
        flagged: 0,
      } as never);
      if (isErr(row)) return row;
    }

    const view = buildView(app, sessionId);
    return view === null ? err(atlasError('storage_failure', 'the paper could not be read back')) : ok(view);
  });
}

interface FilledSlot {
  readonly ord: number;
  readonly questionId: string;
  readonly points: number;
  readonly estMinutes: number;
}

/**
 * Turn blueprint slots into real questions.
 *
 * A slot the bank cannot fill is dropped rather than faked, and the shortfall is reported: a
 * paper of six questions where ten were planned is still worth sitting, but the student has to
 * know the score covers six.
 */
async function fillSlots(
  app: AtlasApp,
  input: StartExamInput,
  blueprint: Blueprint,
  durationMin: number,
): Promise<{ questions: FilledSlot[]; note: string | null; substitutions: number }> {
  const used = new Set<string>();
  const questions: FilledSlot[] = [];
  let substitutions = 0;
  let generationNote: string | null = null;

  for (const slot of blueprint.slots) {
    let picked = pickQuestion(app, input.courseId, slot.nodeId, slot.level, used);

    if (!picked && input.generateMissing) {
      const generated = await generateQuestions(app, {
        courseId: input.courseId,
        nodeId: slot.nodeId,
        level: slot.level,
        count: 2,
      });
      if (!isErr(generated) && generated.value.note) generationNote ??= generated.value.note;
      picked = pickQuestion(app, input.courseId, slot.nodeId, slot.level, used);
    }

    if (!picked) continue;
    if (picked.substituted) substitutions++;

    used.add(picked.question.id);
    // Marks follow the question actually asked, not the slot that was planned. A live run
    // caught this the other way round: a slot planned as a four-mark exam question, filled from
    // the bank with a basic one, was still awarding four marks — so a paper that had quietly
    // got easier was worth exactly as much, which inflates the very number this mode exists to
    // keep honest.
    const level = picked.substituted ? picked.question.level : slot.level;
    questions.push({
      ord: questions.length + 1,
      questionId: picked.question.id,
      points: constants.EXAM_LEVEL_POINTS[level],
      estMinutes: constants.EXAM_LEVEL_MINUTES[level],
    });
  }

  const missing = blueprint.slots.length - questions.length;
  const notes: string[] = [];
  if (missing > 0) {
    notes.push(
      `The bank could only fill ${questions.length} of the ${blueprint.slots.length} planned questions, so this paper covers less of the syllabus than the real exam will.`,
    );
  }
  if (substitutions > 0) {
    notes.push(
      `${substitutions} question(s) came from a neighbouring difficulty because nothing at the planned level was available, and are marked at what they are actually worth.`,
    );
  }

  // Computed from the questions that ended up on the paper, not from the plan: after
  // substitution the two can differ by a lot, and the number the student needs is the one that
  // describes the paper in front of them.
  const overrun = questions.reduce((sum, q) => sum + q.estMinutes, 0) - durationMin;
  if (overrun > 0) {
    notes.push(
      `This paper is about ${Math.round(overrun)} minutes longer than its own time limit — which is itself worth knowing before the real one.`,
    );
  }
  if (blueprint.omitted.length > 0) {
    notes.push(`Left out as marginal: ${blueprint.omitted.map((o) => o.label).join(', ')}.`);
  }
  if (generationNote) notes.push(generationNote);

  return { questions, note: notes.length > 0 ? notes.join(' ') : null, substitutions };
}

// --- answering ---------------------------------------------------------------

export interface AnswerInput {
  readonly ord: number;
  readonly responseText?: string | null | undefined;
  readonly responseOptionId?: string | null | undefined;
  readonly flagged?: boolean | undefined;
  readonly timeSpentMs?: number | undefined;
}

export function answerQuestion(
  app: AtlasApp,
  sessionId: string,
  input: AnswerInput,
): Result<ExamSessionView, AtlasError> {
  const session = app.store.repo('exam_session').findById(sessionId);
  if (!session) return err(atlasError('not_found', 'exam session not found'));
  if (String(session.state) !== 'in_progress') {
    return err(atlasError('conflict', 'this paper has already been handed in'));
  }

  const rules = rulesOf(app, session);
  const expiry = deadline(session, rules);
  if (expiry !== null && epochMs(app.now) > expiry) {
    return err(
      atlasError('validation_failed', 'time is up — hand the paper in to see how you did'),
    );
  }

  const row = app.store
    .repo('exam_session_question')
    .findOne({ exam_session_id: sessionId, ord: input.ord });
  if (!row) return err(atlasError('not_found', 'no such question on this paper'));

  // Under hardcore rules a question is answered once and left behind. Enforced here rather than
  // by hiding the button, because a rule the server does not keep is a suggestion.
  if (!rules.allowNavigation && row.answered_at !== null) {
    return err(atlasError('validation_failed', 'this paper does not allow going back to a question'));
  }
  if (!rules.allowFlagging && input.flagged) {
    return err(atlasError('validation_failed', 'this paper does not allow flagging'));
  }

  const ctx = studentContext(app.now);
  const patch: Record<string, unknown> = { answered_at: app.now };
  if (input.responseText !== undefined) patch.response_text = input.responseText;
  if (input.responseOptionId !== undefined) patch.response_option_id = input.responseOptionId;
  if (input.flagged !== undefined) patch.flagged = input.flagged ? 1 : 0;
  if (input.timeSpentMs !== undefined) patch.time_spent_ms = Math.max(0, Math.trunc(input.timeSpentMs));

  const updated = app.store.repo('exam_session_question').update(ctx, String(row.id), patch as never);
  if (isErr(updated)) return updated;

  const view = buildView(app, sessionId);
  return view === null ? err(atlasError('not_found', 'exam session not found')) : ok(view);
}

// --- handing it in -----------------------------------------------------------

export interface ExamResultView extends ExamSessionView {
  readonly scored: number;
  readonly outOf: number;
  /** Over the questions that could actually be marked. Null when none could. */
  readonly pct: number | null;
  readonly unmarked: number;
  readonly analysis: ExamAnalysis;
  /** The mark the student said they expected before it was marked; null when they did not say. */
  readonly expectedPct: number | null;
}

export async function submitExam(
  app: AtlasApp,
  sessionId: string,
  expectedPct: number | null = null,
): Promise<Result<ExamResultView, AtlasError>> {
  const session = app.store.repo('exam_session').findById(sessionId);
  if (!session) return err(atlasError('not_found', 'exam session not found'));
  if (String(session.state) !== 'in_progress') {
    const existing = examResult(app, sessionId);
    return existing === null ? err(atlasError('not_found', 'exam session not found')) : ok(existing);
  }

  const rows = app.store
    .repo('exam_session_question')
    .findOrThrow({ exam_session_id: sessionId }, { orderBy: { column: 'ord' } });

  for (const row of rows) {
    const question = loadQuestion(app, String(row.question_id));
    if (!question) continue;

    const marked = await mark(app, question, row);
    const ctx = systemContext(app.now);
    app.store.repo('exam_session_question').update(ctx, String(row.id), {
      score: marked.score,
      graded_by: marked.gradedBy,
      grader_note: marked.note,
    } as never);

    if (marked.score !== null) {
      applyEvidenceFor(app, sessionId, question, row, marked.score, marked.gradedBy, marked.confidence);
    }
  }

  const ctx = studentContext(app.now);
  const totals = totalsOf(app, sessionId);
  app.store.repo('exam_session').update(ctx, sessionId, {
    state: 'submitted',
    ended_at: app.now,
    ...(expectedPct !== null && Number.isFinite(expectedPct) ? { expected_pct: Math.max(0, Math.min(100, expectedPct)) } : {}),
    total_score: totals.scored,
    max_score: totals.outOf,
    pct: totals.pct,
  } as never);

  saveAnalysis(app, sessionId);

  const result = examResult(app, sessionId);
  return result === null ? err(atlasError('storage_failure', 'the result could not be read back')) : ok(result);
}

/**
 * Mark one answer off its stored row.
 *
 * The marking itself lives in `marking.ts`, shared with the study check so that a mark means
 * the same thing wherever it was earned. This is only the adapter from a database row to what
 * the marker takes.
 */
async function mark(
  app: AtlasApp,
  question: BankQuestion,
  row: Record<string, unknown>,
): Promise<Marked> {
  return markResponse(app, question, {
    answered: row.answered_at !== null && row.answered_at !== undefined,
    responseText: typeof row.response_text === 'string' ? row.response_text : null,
    optionId: row.response_option_id === null || row.response_option_id === undefined
      ? null
      : String(row.response_option_id),
  });
}

/**
 * Mark a question the machine could not.
 *
 * The student's own mark counts, but it is weaker evidence than a rule-checked answer, and the
 * mastery engine already weights by grader confidence — so self-marking moves the model less
 * than a multiple-choice answer does, without anyone having to remember that.
 */
export function markAnswer(
  app: AtlasApp,
  sessionId: string,
  ord: number,
  score: number,
): Result<ExamResultView, AtlasError> {
  if (!Number.isFinite(score) || score < 0 || score > 1) {
    return err(atlasError('validation_failed', 'a mark must be between 0 and 1'));
  }

  const session = app.store.repo('exam_session').findById(sessionId);
  if (!session) return err(atlasError('not_found', 'exam session not found'));
  if (String(session.state) === 'in_progress') {
    return err(atlasError('conflict', 'hand the paper in before marking it'));
  }

  const row = app.store.repo('exam_session_question').findOne({ exam_session_id: sessionId, ord });
  if (!row) return err(atlasError('not_found', 'no such question on this paper'));

  const question = loadQuestion(app, String(row.question_id));
  if (!question) return err(atlasError('not_found', 'the question is no longer in the bank'));

  const ctx = studentContext(app.now);
  const updated = app.store.repo('exam_session_question').update(ctx, String(row.id), {
    score,
    graded_by: 'student',
    grader_note: 'marked by you',
  } as never);
  if (isErr(updated)) return updated;

  if (row.attempt_id === null || row.attempt_id === undefined) {
    applyEvidenceFor(app, sessionId, question, row, score, 'student', 0.6);
  }

  const totals = totalsOf(app, sessionId);
  app.store.repo('exam_session').update(ctx, sessionId, {
    total_score: totals.scored,
    max_score: totals.outOf,
    pct: totals.pct,
  } as never);
  saveAnalysis(app, sessionId);

  const result = examResult(app, sessionId);
  return result === null ? err(atlasError('not_found', 'exam session not found')) : ok(result);
}

/** Marks flow into mastery by the same road as every other attempt. */
function applyEvidenceFor(
  app: AtlasApp,
  sessionId: string,
  question: BankQuestion,
  row: Record<string, unknown>,
  score: number,
  gradedBy: string,
  confidence: number,
): void {
  const recorded = recordAttempt(app, {
    nodeId: question.nodeId,
    questionId: question.id,
    examSessionId: sessionId,
    mode: 'exam',
    level: question.level,
    dimension: dimensionFor(question.kind, question.level),
    score,
    finalAnswerCorrect: score >= 0.999,
    durationMs: num(row.time_spent_ms, question.estMinutes * 60_000),
    expectedMs: question.estMinutes * 60_000,
    confidence,
    gradedBy,
    ...(typeof row.response_text === 'string' ? { responseText: row.response_text } : {}),
  });

  if (!isErr(recorded)) {
    app.store.repo('exam_session_question').update(systemContext(app.now), String(row.id), {
      attempt_id: recorded.value.attemptId,
    } as never);
  }
}

// --- analysis ----------------------------------------------------------------

export interface ExamAnalysis {
  readonly topics: readonly { nodeId: NodeId; label: string; earned: number; possible: number; pct: number }[];
  readonly levels: readonly { level: QuestionLevel; earned: number; possible: number; pct: number }[];
  readonly time: {
    readonly totalMin: number;
    readonly allowedMin: number;
    readonly overranOn: number;
    readonly unansweredAtEnd: number;
  };
  readonly weakest: readonly { nodeId: NodeId; label: string; pct: number }[];
  /** The single most useful sentence: was the constraint knowledge, or the clock? */
  readonly verdict: string;
  /** Where the minutes went, question by question, and how to take a paper like this. */
  readonly strategy: ExamStrategy;
}

/**
 * What the paper says, computed rather than narrated.
 *
 * The distinction the verdict draws is the one a student most often gets wrong about
 * themselves: running out of time on questions you could have answered is a pacing problem, and
 * revising harder is the wrong response to it.
 */
export function analyse(app: AtlasApp, sessionId: string): ExamAnalysis {
  const session = app.store.repo('exam_session').findById(sessionId);
  const rows = app.store
    .repo('exam_session_question')
    .findOrThrow({ exam_session_id: sessionId }, { orderBy: { column: 'ord' } });

  const byTopic = new Map<string, { label: string; earned: number; possible: number }>();
  const byLevel = new Map<QuestionLevel, { earned: number; possible: number }>();
  let totalMs = 0;
  let overranOn = 0;
  const paced: StrategyQuestion[] = [];
  let unansweredAtEnd = 0;
  let seenAnswered = false;

  // Walked backwards: a run of blanks at the end of the paper is the signature of the clock
  // beating the student, while blanks scattered through it are questions they could not do.
  for (const row of [...rows].reverse()) {
    const answered = row.answered_at !== null && row.answered_at !== undefined;
    if (!answered && !seenAnswered) unansweredAtEnd++;
    if (answered) seenAnswered = true;
  }

  for (const row of rows) {
    const question = loadQuestion(app, String(row.question_id));
    if (!question) continue;

    const possible = num(row.points, 1);
    const earned = row.score === null || row.score === undefined ? 0 : num(row.score) * possible;

    const node = app.store.repo('kg_node').findById(question.nodeId);
    const key = String(question.nodeId);
    const topic = byTopic.get(key) ?? { label: String(node?.label ?? 'unknown'), earned: 0, possible: 0 };
    topic.earned += earned;
    topic.possible += possible;
    byTopic.set(key, topic);

    const level = byLevel.get(question.level) ?? { earned: 0, possible: 0 };
    level.earned += earned;
    level.possible += possible;
    byLevel.set(question.level, level);

    const spent = num(row.time_spent_ms, 0);
    totalMs += spent;
    paced.push({
      ord: num(row.ord),
      points: possible,
      minutes: spent / 60_000,
      estMinutes: question.estMinutes,
      pct: row.score === null || row.score === undefined ? null : num(row.score),
      answered: row.answered_at !== null && row.answered_at !== undefined,
    });
    if (spent > question.estMinutes * 60_000 * 1.5) overranOn++;
  }

  const topics = [...byTopic.entries()]
    .map(([nodeId, t]) => ({
      nodeId: nodeId as NodeId,
      label: t.label,
      earned: round2(t.earned),
      possible: round2(t.possible),
      pct: t.possible === 0 ? 0 : round2(t.earned / t.possible),
    }))
    .sort((a, b) => a.pct - b.pct || a.label.localeCompare(b.label));

  const levels = QuestionLevels.values
    .filter((level) => byLevel.has(level))
    .map((level) => {
      const l = byLevel.get(level)!;
      return {
        level,
        earned: round2(l.earned),
        possible: round2(l.possible),
        pct: l.possible === 0 ? 0 : round2(l.earned / l.possible),
      };
    });

  const allowedMin = num(session?.duration_min, 0);
  const totalMin = round2(totalMs / 60_000);

  return {
    topics,
    levels,
    time: { totalMin, allowedMin, overranOn, unansweredAtEnd },
    weakest: topics.slice(0, 3).map((t) => ({ nodeId: t.nodeId, label: t.label, pct: t.pct })),
    verdict: verdictFor(topics, levels, unansweredAtEnd, rows.length, overranOn),
    strategy: examStrategy(paced, allowedMin),
  };
}

function verdictFor(
  topics: readonly { label: string; pct: number }[],
  levels: readonly { level: QuestionLevel; pct: number }[],
  unansweredAtEnd: number,
  total: number,
  overranOn: number,
): string {
  if (total === 0) return 'Nothing was answered, so there is nothing to read into this yet.';

  if (unansweredAtEnd >= Math.max(2, Math.ceil(total * 0.2))) {
    return `${unansweredAtEnd} question(s) at the end went unanswered. That is a pacing problem, not a knowledge one — revising harder will not fix it, and practising to the clock will.`;
  }

  const easy = levels.filter((l) => ['foundational', 'basic', 'intermediate'].includes(l.level));
  const hard = levels.filter((l) => !['foundational', 'basic', 'intermediate'].includes(l.level));
  const easyPct = mean(easy.map((l) => l.pct));
  const hardPct = mean(hard.map((l) => l.pct));

  if (easy.length > 0 && easyPct < 0.6) {
    return 'Marks were lost on the routine questions. That points at the foundations rather than at the hard end of the paper.';
  }
  if (hard.length > 0 && easyPct >= 0.8 && hardPct < 0.5) {
    return 'The routine questions were fine and the demanding ones were not — the gap is applying what you know to something unfamiliar, which is what the harder practice levels are for.';
  }
  if (overranOn >= Math.max(2, Math.ceil(total * 0.3))) {
    return 'The answers were mostly right but slow. Under real time pressure that becomes lost marks at the end of the paper.';
  }

  const worst = topics[0];
  return worst && worst.pct < 0.6
    ? `The clearest gap is ${worst.label}, at ${Math.round(worst.pct * 100)}%.`
    : 'The marks are spread evenly across topics and difficulties, with no single obvious gap.';
}

function saveAnalysis(app: AtlasApp, sessionId: string): void {
  const analysis = analyse(app, sessionId);
  const existing = app.store.repo('exam_result_analysis').findOne({ exam_session_id: sessionId });

  const payload = {
    topic_breakdown_json: JSON.stringify(analysis.topics),
    error_breakdown_json: JSON.stringify(analysis.levels),
    time_analysis_json: JSON.stringify(analysis.time),
    weak_nodes_json: JSON.stringify(analysis.weakest),
    predicted_risk_json: JSON.stringify({ verdict: analysis.verdict }),
  };

  if (existing) {
    app.store.db.run(
      `UPDATE exam_result_analysis
          SET topic_breakdown_json = ?, error_breakdown_json = ?, time_analysis_json = ?,
              weak_nodes_json = ?, predicted_risk_json = ?
        WHERE id = ?`,
      [
        payload.topic_breakdown_json,
        payload.error_breakdown_json,
        payload.time_analysis_json,
        payload.weak_nodes_json,
        payload.predicted_risk_json,
        String(existing.id),
      ],
    );
    return;
  }

  app.store.db.run(
    `INSERT INTO exam_result_analysis
       (id, exam_session_id, topic_breakdown_json, error_breakdown_json, time_analysis_json,
        weak_nodes_json, predicted_risk_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      sessionId,
      payload.topic_breakdown_json,
      payload.error_breakdown_json,
      payload.time_analysis_json,
      payload.weak_nodes_json,
      payload.predicted_risk_json,
      app.now,
    ],
  );
}

// --- reading it back ---------------------------------------------------------

export function examSession(app: AtlasApp, sessionId: string): ExamSessionView | null {
  return buildView(app, sessionId);
}

export function examResult(app: AtlasApp, sessionId: string): ExamResultView | null {
  const view = buildView(app, sessionId);
  if (view === null) return null;

  const totals = totalsOf(app, sessionId);
  return {
    ...view,
    scored: totals.scored,
    outOf: totals.outOf,
    pct: totals.pct,
    unmarked: totals.unmarked,
    analysis: analyse(app, sessionId),
    expectedPct: expectedOf(app, sessionId),
  };
}

function expectedOf(app: AtlasApp, sessionId: string): number | null {
  const row = app.store.repo('exam_session').findById(sessionId);
  return row && row.expected_pct !== null && row.expected_pct !== undefined ? Math.round(num(row.expected_pct)) : null;
}

export interface ExamSummary {
  readonly id: string;
  readonly courseId: string;
  readonly mode: string;
  readonly state: string;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly pct: number | null;
  readonly questionCount: number;
}

export function listExams(app: AtlasApp, courseId?: string): ExamSummary[] {
  const repo = app.store.repo('exam_session');
  const rows = courseId ? repo.findOrThrow({ course_id: courseId }) : repo.findAll();

  return rows
    .map((row) => ({
      id: String(row.id),
      courseId: String(row.course_id),
      mode: String(row.mode),
      state: String(row.state),
      startedAt: String(row.started_at),
      endedAt: row.ended_at === null || row.ended_at === undefined ? null : String(row.ended_at),
      pct: row.pct === null || row.pct === undefined ? null : num(row.pct),
      questionCount: app.store.repo('exam_session_question').count({ exam_session_id: String(row.id) }),
    }))
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export function abandonExam(app: AtlasApp, sessionId: string): Result<true, AtlasError> {
  const session = app.store.repo('exam_session').findById(sessionId);
  if (!session) return err(atlasError('not_found', 'exam session not found'));

  const updated = app.store.repo('exam_session').update(studentContext(app.now), sessionId, {
    state: 'abandoned',
    ended_at: app.now,
  } as never);
  return isErr(updated) ? updated : ok(true as const);
}

// --- internals ---------------------------------------------------------------

function buildView(app: AtlasApp, sessionId: string): ExamSessionView | null {
  const session = app.store.repo('exam_session').findById(sessionId);
  if (!session) return null;

  const course = app.store.repo('course').findById(String(session.course_id));
  const rules = rulesOf(app, session);
  const inProgress = String(session.state) === 'in_progress';
  const expiry = deadline(session, rules);
  // A mixed set is about choosing the method: while it is being sat, nothing says which topic a
  // question is from, or that it was asked before. Left out here rather than hidden on the screen.
  const blueprint =
    session.blueprint_id === null || session.blueprint_id === undefined
      ? undefined
      : app.store.repo('exam_blueprint').findById(String(session.blueprint_id));
  const title = blueprint?.title ? String(blueprint.title) : null;
  const mixed = title !== null && title.startsWith('Mixed practice');
  const veiled = mixed && inProgress;

  const rows = app.store
    .repo('exam_session_question')
    .findOrThrow({ exam_session_id: sessionId }, { orderBy: { column: 'ord' } });

  const questions = rows.flatMap((row): ExamQuestionView[] => {
    const question = loadQuestion(app, String(row.question_id));
    if (!question) return [];

    const node = app.store.repo('kg_node').findById(question.nodeId);
    const answered = row.answered_at !== null && row.answered_at !== undefined;
    // While a paper is live, nothing about the marking scheme is sent to the client. Not
    // because a student would go looking, but because a value that never leaves the server
    // cannot leak through a cache, a screenshot or a bug.
    const reveal = !inProgress && rules.revealAnswers === 'after_submit';

    return [
      {
        ord: num(row.ord),
        questionId: question.id,
        topic: veiled ? 'Mixed practice — which method is it?' : String(node?.label ?? 'unknown'),
        nodeId: question.nodeId,
        kind: question.kind,
        level: question.level,
        points: num(row.points, 1),
        prompt: question.prompt,
        options: question.options,
        responseText: typeof row.response_text === 'string' ? row.response_text : null,
        responseOptionId: row.response_option_id === null || row.response_option_id === undefined
          ? null
          : String(row.response_option_id),
        flagged: num(row.flagged) === 1,
        answered,
        score: reveal && row.score !== null && row.score !== undefined ? num(row.score) : null,
        gradedBy: reveal && row.graded_by ? String(row.graded_by) : null,
        graderNote: reveal && row.grader_note ? String(row.grader_note) : null,
        answerKey: reveal ? question.answerKey : null,
        expectedSteps: reveal ? question.expectedSteps : [],
        past: veiled ? null : question.past,
      },
    ];
  });

  const secondsRemaining =
    expiry === null || !inProgress ? null : Math.max(0, Math.round((expiry - epochMs(app.now)) / 1000));

  return {
    id: sessionId,
    courseId: String(session.course_id),
    courseTitle: String(course?.title ?? 'unknown course'),
    title,
    mode: String(session.mode) as ExamMode,
    state: String(session.state),
    startedAt: String(session.started_at),
    deadlineAt: expiry === null ? null : instant(expiry),
    secondsRemaining,
    durationMin: num(session.duration_min, 0),
    rules,
    questions,
    totalPoints: questions.reduce((sum, q) => sum + q.points, 0),
    answeredCount: questions.filter((q) => q.answered).length,
    plannedCount: blueprintCount(app, session),
    coverage: questions.length === 0 ? 0 : round2(questions.length / Math.max(1, blueprintCount(app, session))),
    substitutions: 0,
    note: null,
  };
}

function blueprintCount(app: AtlasApp, session: Record<string, unknown>): number {
  if (session.blueprint_id === null || session.blueprint_id === undefined) return 0;
  const blueprint = app.store.repo('exam_blueprint').findById(String(session.blueprint_id));
  return num(blueprint?.question_count, 0);
}

interface Totals {
  readonly scored: number;
  readonly outOf: number;
  readonly pct: number | null;
  readonly unmarked: number;
}

/**
 * The percentage, computed over what was actually marked.
 *
 * An unmarked question is excluded from both halves of the fraction. Counting it as zero would
 * turn "nobody could mark four of these" into a failing grade, and a predicted grade that
 * behaves that way is worse than no prediction.
 */
function totalsOf(app: AtlasApp, sessionId: string): Totals {
  const rows = app.store.repo('exam_session_question').findOrThrow({ exam_session_id: sessionId });

  let scored = 0;
  let outOf = 0;
  let unmarked = 0;

  for (const row of rows) {
    const points = num(row.points, 1);
    if (row.score === null || row.score === undefined) {
      unmarked++;
      continue;
    }
    scored += num(row.score) * points;
    outOf += points;
  }

  return {
    scored: round2(scored),
    outOf: round2(outOf),
    pct: outOf === 0 ? null : round2(scored / outOf),
    unmarked,
  };
}

function rulesOf(app: AtlasApp, session: Record<string, unknown>): ExamRules {
  const mode = String(session.mode) as ExamMode;
  const fallback = rulesFor(mode);
  if (session.blueprint_id === null || session.blueprint_id === undefined) return fallback;

  const blueprint = app.store.repo('exam_blueprint').findById(String(session.blueprint_id));
  const stored = parseJson<Partial<ExamRules>>(blueprint?.rules_json, {});
  return { ...fallback, ...stored };
}

/** Milliseconds since the epoch at which the paper closes, or null when it is untimed. */
function deadline(session: Record<string, unknown>, rules: ExamRules): number | null {
  if (!rules.timed) return null;
  const minutes = num(session.duration_min, 0);
  if (minutes <= 0) return null;
  return epochMs(String(session.started_at) as IsoInstant) + minutes * 60_000;
}

// --- scope and defaults ------------------------------------------------------

interface ExamScope {
  readonly topics: BlueprintTopic[];
  readonly note: string | null;
}

/**
 * Which topics the paper may draw on.
 *
 * When the exam has a confirmed date and the term knows where week 1 starts, topics scheduled
 * after that date are excluded — a midterm in week 7 does not test week 12, and including it
 * would depress a score that is supposed to predict the real thing. Without those two facts
 * every topic is in scope, which is the safe direction: too broad understates readiness, too
 * narrow overstates it.
 */
function topicsForExam(
  app: AtlasApp,
  courseId: string,
  assessment: Record<string, unknown> | null | undefined,
): ExamScope {
  const topics = app.store.repo('syllabus_topic').findOrThrow({ course_id: courseId });
  const links = app.store.repo('node_topic_link').findAll();
  const nodeByTopic = new Map(links.map((l) => [String(l.topic_id), String(l.node_id) as NodeId]));

  const cutoff = examWeek(app, courseId, assessment);
  const inScope = topics.filter((topic) => {
    if (cutoff === null) return true;
    const week = topic.week_no === null || topic.week_no === undefined ? null : num(topic.week_no);
    return week === null || week <= cutoff;
  });

  const chosen = inScope.length > 0 ? inScope : topics;

  return {
    topics: chosen.flatMap((topic): BlueprintTopic[] => {
      const nodeId = nodeByTopic.get(String(topic.id));
      if (!nodeId) return [];
      return [
        {
          nodeId,
          label: String(topic.title),
          // Equal weight per topic: the syllabus says what is on the exam, and nothing in the
          // data says one topic carries more marks than another. Guessing otherwise would put
          // an invented weighting behind a predicted grade.
          weight: 1,
          mastery: loadMastery(app.store, nodeId).composite,
        },
      ];
    }),
    note:
      cutoff !== null && inScope.length < topics.length
        ? `Restricted to the ${inScope.length} topics taught by week ${cutoff}.`
        : null,
  };
}

/** Which teaching week the exam falls in, when that can be known rather than guessed. */
function examWeek(
  app: AtlasApp,
  courseId: string,
  assessment: Record<string, unknown> | null | undefined,
): number | null {
  if (!assessment || assessment.scheduled_at === null || assessment.scheduled_at === undefined) return null;
  if (num(assessment.is_date_confirmed, 0) !== 1) return null;

  const course = app.store.repo('course').findById(courseId);
  const termId = course?.term_id;
  if (termId === null || termId === undefined) return null;

  const term = app.store.repo('academic_term').findById(String(termId));
  if (!term || term.week1_starts_on === null || term.week1_starts_on === undefined) return null;

  const window = {
    startsOn: calendarDate(String(term.starts_on)),
    endsOn: calendarDate(String(term.ends_on)),
    week1StartsOn: calendarDate(String(term.week1_starts_on)),
  };
  const examDate = String(assessment.scheduled_at).slice(0, 10);

  for (let week = 1; week <= 30; week++) {
    const range = weekRange(window, week);
    if (examDate >= range.start && examDate <= range.end) return week;
  }
  return null;
}

/**
 * How far up the difficulty ladder the student has actually got.
 *
 * Read from the ladder now that it is kept, rather than derived from mastery. The derivation it
 * replaces was close and lost the two things the ladder exists for: it advanced on a single
 * good answer and it never dropped back after a run of failures.
 *
 * The mean, not the maximum: one well-drilled topic does not mean a practice paper across the
 * whole course should be asking transfer questions. It caps practice only — a simulation
 * ignores it, because the real exam does.
 */
function currentStage(app: AtlasApp, topics: readonly BlueprintTopic[]): DifficultyStage {
  if (topics.length === 0) return 'foundation';

  const ladder = DifficultyStages.values;
  const stages = stagesFor(app, topics.map((t) => String(t.nodeId)));
  const rungs = topics.map((t) => ladder.indexOf(stages.get(String(t.nodeId))?.stage ?? 'foundation'));
  const mean = rungs.reduce((a, b) => a + b, 0) / rungs.length;

  return ladder[Math.max(0, Math.min(ladder.length - 1, Math.round(mean)))]!;
}

const defaultDuration = (assessment: Record<string, unknown> | null | undefined): number =>
  assessment && assessment.duration_min !== null && assessment.duration_min !== undefined
    ? num(assessment.duration_min, 90)
    : 90;

/** Roughly seven minutes a question, which is where the level minutes average out. */
const defaultCount = (durationMin: number): number => Math.max(3, Math.round(durationMin / 7));

const DIMENSION_BY_KIND: Readonly<Partial<Record<QuestionKind, Dimension>>> = {
  mcq: 'recall',
  short_answer: 'recall',
  numeric: 'application',
  proof: 'understanding',
  derivation: 'application',
  multi_step: 'application',
  conceptual: 'understanding',
  transfer: 'transfer',
  teach_back: 'understanding',
  true_false: 'understanding',
};

/** Which mastery dimension an answer to this kind of question is evidence about. */
export function dimensionFor(kind: QuestionKind, level: QuestionLevel): Dimension {
  if (level === 'transfer') return 'transfer';
  return DIMENSION_BY_KIND[kind] ?? 'application';
}

const mean = (xs: readonly number[]): number =>
  xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length;

const round2 = (v: number): number => Math.round(v * 10_000) / 10_000;
