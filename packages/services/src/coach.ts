/**
 * The coach: someone who looks at how the student is actually doing and says what to do about it.
 *
 * No meetings, no person on the other end — by design. What the coach
 * has is everything ATLAS knows: where each class is, where the student stands in it, the gaps,
 * the exams coming, how the week went (missions done, practice, lessons, drills). Once a week it
 * writes a review — how the week went, the three things that matter most next week, and the one
 * thing to do today — and at any time the student can ask it something.
 *
 * Those facts are the student's learning history, so the coach only ever runs on a model on this
 * computer (the router refuses to send `learning_history` anywhere else). When none is available,
 * the review is still written — from the same facts, by rule — and says so.
 */

import { z } from 'zod';
import { ok, err, isErr, atlasError, toCalendarDate, instant, type Result, type AtlasError, type AiTask } from '@atlas/contracts';
import { studentContext } from '@atlas/store';
import type { AtlasApp } from './app.ts';
import { replyIn } from './student-language.ts';
import { phoneCourses } from './phone-views.ts';
import { gapsView, type GapsView } from './gaps.ts';
import { lessonsView } from './lessons.ts';
import { termWeekOf } from './pace.ts';
import { num, parseJson } from './util.ts';

export interface CoachFacts {
  readonly today: string;
  readonly termWeek: number | null;
  readonly courses: readonly {
    title: string;
    status: string;
    classWeek: number | null;
    mastery: number | null;
    taughtSoFar: number;
    practised: number;
    nextExam: { title: string; at: string; weightPct: number | null; readiness: number | null } | null;
    gaps: readonly string[];
  }[];
  readonly week: {
    missionsDone: number;
    missionDays: number;
    meanCompletion: number | null;
    answers: number;
    answersRight: number;
    lessonTaps: { gotIt: number; partly: number; not: number };
    reflexAnswers: number;
    reflexRight: number;
    puzzlesSolved: number;
  };
  readonly examsSoon: readonly { course: string; title: string; at: string; weightPct: number | null; readiness: number | null }[];
}

const day = 86_400_000;

/** Everything the coach is told, gathered by rule. */
export function coachFacts(app: AtlasApp, gaps: GapsView = gapsView(app, { lessons: lessonsView(app) })): CoachFacts {
  const since = new Date(Date.parse(app.now) - 7 * day).toISOString();
  const sinceDate = since.slice(0, 10);
  const courses = phoneCourses(app).map((c) => ({
    title: c.title,
    status: c.status,
    classWeek: c.classWeek,
    mastery: c.mastery,
    taughtSoFar: c.topicsSoFar,
    practised: c.started,
    nextExam: c.nextExam?.at ? { title: c.nextExam.title, at: c.nextExam.at, weightPct: c.nextExam.weightPct, readiness: c.nextExam.readiness } : null,
    gaps: (gaps.courses.find((g) => g.courseId === c.id)?.gaps ?? []).slice(0, 3).map((g) => `${g.title} (${g.kind}${g.mastery !== null ? `, ${Math.round(g.mastery * 100)}%` : ''})`),
  }));

  const missions = app.store.db.all<{ state: string; completion_pct: number }>(
    `SELECT state, completion_pct FROM daily_mission WHERE deleted_at IS NULL AND mission_date >= ? AND mission_date < ?`,
    [sinceDate, app.today],
  );
  const answers = app.store.db.get<{ n: number; right: number }>(
    `SELECT COUNT(*) AS n, SUM(CASE WHEN score >= 0.7 THEN 1 ELSE 0 END) AS right FROM attempt
      WHERE deleted_at IS NULL AND submitted_at >= ?`,
    [since],
  );
  const taps = app.store.db.all<{ verdict: string; n: number }>(
    `SELECT verdict, COUNT(*) AS n FROM lesson_feedback WHERE deleted_at IS NULL AND updated_at >= ? GROUP BY verdict`,
    [since],
  );
  const reflex = app.store.db.get<{ n: number; right: number }>(
    `SELECT COUNT(*) AS n, SUM(correct) AS right FROM reflex_attempt WHERE deleted_at IS NULL AND answered_at >= ?`,
    [since],
  );
  const puzzles = num(app.store.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM puzzle_state WHERE deleted_at IS NULL AND solved_at >= ?`, [since])?.n);
  const tap = (v: string) => num(taps.find((t) => t.verdict === v)?.n);

  return {
    today: app.today,
    termWeek: termWeekOf(app, app.today),
    courses,
    week: {
      missionsDone: missions.filter((m) => m.state === 'completed' || num(m.completion_pct) >= 0.99).length,
      missionDays: missions.length,
      meanCompletion: missions.length === 0 ? null : Math.round((missions.reduce((s, m) => s + num(m.completion_pct), 0) / missions.length) * 100) / 100,
      answers: num(answers?.n),
      answersRight: num(answers?.right),
      lessonTaps: { gotIt: tap('got_it'), partly: tap('partly'), not: tap('not') },
      reflexAnswers: num(reflex?.n),
      reflexRight: num(reflex?.right),
      puzzlesSolved: puzzles,
    },
    examsSoon: courses
      .flatMap((c) => (c.nextExam && Date.parse(c.nextExam.at) - Date.parse(app.now) < 21 * day ? [{ course: c.title, ...c.nextExam }] : []))
      .sort((a, b) => a.at.localeCompare(b.at)),
  };
}

const reviewSchema = z.object({
  headline: z.string().min(3).max(160),
  assessment: z.string().min(10).max(900),
  priorities: z.array(z.object({ what: z.string().min(3).max(200), why: z.string().min(3).max(300) })).min(1).max(3),
  today: z.string().min(3).max(300),
  encouragement: z.string().max(300),
});

export type CoachReview = z.infer<typeof reviewSchema> & { readonly byRule: boolean };

/** The review written by rule, from the same facts — when no local model can write it. */
export function ruleReview(facts: CoachFacts, gaps: GapsView): CoachReview {
  const behind = facts.courses.filter((c) => c.status === 'behind' || c.status === 'needs_work');
  const unstarted = facts.courses.filter((c) => c.status === 'not_started' && c.taughtSoFar > 0);
  const exam = facts.examsSoon[0];
  const priorities = [
    ...(exam ? [{ what: `Get ready for ${exam.course} — ${exam.title}`, why: `It is on ${exam.at.slice(0, 10)}${exam.weightPct !== null ? ` and worth ${exam.weightPct}%` : ''}${exam.readiness !== null ? `; readiness is ${Math.round(exam.readiness * 100)}%` : ''}.` }] : []),
    ...gaps.top.slice(0, 3).map((g) => ({ what: `${g.courseTitle}: ${g.title}`, why: g.evidence[0] ?? 'It is the biggest gap there.' })),
  ].slice(0, 3);
  const w = facts.week;
  return {
    headline: behind.length > 0 ? `${behind.length} course${behind.length === 1 ? ' needs' : 's need'} attention this week` : unstarted.length > 0 ? 'Time to start testing what has been taught' : 'A steady week',
    assessment: [
      w.missionDays > 0 ? `You finished ${w.missionsDone} of ${w.missionDays} daily missions.` : 'No daily missions were run this week.',
      w.answers > 0 ? `You answered ${w.answers} questions, ${w.answersRight} of them well.` : 'You answered no practice questions.',
      unstarted.length > 0 ? `${unstarted.map((c) => c.title).join(', ')} ${unstarted.length === 1 ? 'has' : 'have'} topics taught but never tested.` : '',
    ].filter(Boolean).join(' '),
    priorities: priorities.length > 0 ? priorities : [{ what: 'Test one taught topic in each course', why: 'Nothing has been measured yet, so the gaps are unknown.' }],
    today: gaps.top[0] ? `Test yourself on ${gaps.top[0].title} (${gaps.top[0].courseTitle}).` : 'Do today’s mission.',
    encouragement: '',
    byRule: true,
  };
}

/** This week's review: written by the local model from the facts, or by rule when it cannot. */
export async function writeWeeklyReview(app: AtlasApp): Promise<Result<CoachNoteView, AtlasError>> {
  const lessons = lessonsView(app);
  const gaps = gapsView(app, { lessons });
  const facts = coachFacts(app, gaps);
  const task: AiTask<z.infer<typeof reviewSchema>> = {
    kind: 'explain_concept',
    schema: reviewSchema,
    messages: [
      {
        role: 'system',
        content:
          'You are a university student\'s study coach, speaking to them directly as "you". You are direct, specific and kind; you base every ' +
          'sentence on the facts given and invent nothing. No generic advice: name the course, the topic, the exam.',
      },
      {
        role: 'user',
        content: [
          'Here is how the student\'s week went and where they stand (JSON):',
          JSON.stringify(facts),
          '',
          'Write this week\'s review. Return { headline (one line), assessment (how the week went, 2-4 sentences),',
          'priorities (the three things that matter most next week, each { what, why }), today (the single next',
          'thing to do, concrete), encouragement (one sentence, earned by the facts, or empty) }.',
          replyIn(app),
        ].join('\n'),
      },
    ],
    hints: { requires: ['structured'], sensitivity: ['learning_history', 'coursework'] },
  };
  const written = await app.ai.run(task);
  const review: CoachReview = isErr(written) ? ruleReview(facts, gaps) : { ...written.value.data, byRule: false };
  const model = isErr(written) ? null : written.value.report.route.model;

  const made = app.store.repo('coach_note').insert(studentContext(app.now), {
    kind: 'weekly',
    body: JSON.stringify(review),
    facts_json: JSON.stringify(facts),
    model,
  } as never);
  if (isErr(made)) return made;
  return ok(noteView(made.value as Record<string, unknown>));
}

export const askCoachInput = z.object({ question: z.string().trim().min(3).max(1000) });

const answerSchema = z.object({ answer: z.string().min(3).max(2500) });

/** A question for the coach, answered from the same facts — on this computer only. */
export async function askCoach(app: AtlasApp, input: unknown): Promise<Result<CoachNoteView, AtlasError>> {
  const parsed = askCoachInput.safeParse(input);
  if (!parsed.success) return err(atlasError('validation_failed', 'ask a question'));
  const facts = coachFacts(app);
  const task: AiTask<z.infer<typeof answerSchema>> = {
    kind: 'explain_concept',
    schema: answerSchema,
    messages: [
      {
        role: 'system',
        content:
          'You are a university student\'s study coach, speaking to them directly as "you". Answer from the facts given about them; be ' +
          'concrete (courses, topics, dates, minutes), honest about what the facts do not show, and brief. Reply in ' +
          'the language the student wrote in.',
      },
      { role: 'user', content: `Facts (JSON): ${JSON.stringify(facts)}\n\nQuestion: ${parsed.data.question}\n\nReturn { answer }.` },
    ],
    hints: { requires: ['structured'], sensitivity: ['learning_history', 'coursework', 'student_response'] },
  };
  const answered = await app.ai.run(task);
  if (isErr(answered)) {
    return err(atlasError('provider_unavailable', 'the coach runs only on a model on this computer, and none answered — is Ollama running?', { retryable: true }));
  }
  const made = app.store.repo('coach_note').insert(studentContext(app.now), {
    kind: 'answer',
    question: parsed.data.question,
    body: answered.value.data.answer,
    facts_json: JSON.stringify(facts),
    model: answered.value.report.route.model,
  } as never);
  if (isErr(made)) return made;
  return ok(noteView(made.value as Record<string, unknown>));
}

export interface CoachNoteView {
  readonly id: string;
  readonly kind: 'weekly' | 'answer';
  readonly at: string;
  readonly question: string | null;
  /** For a weekly review, the review; for an answer, the answer text. */
  readonly review: CoachReview | null;
  readonly answer: string | null;
  readonly model: string | null;
}

function noteView(row: Record<string, unknown>): CoachNoteView {
  const kind = String(row.kind) as 'weekly' | 'answer';
  return {
    id: String(row.id),
    kind,
    at: String(row.created_at),
    question: row.question === null || row.question === undefined ? null : String(row.question),
    review: kind === 'weekly' ? parseJson<CoachReview | null>(String(row.body), null) : null,
    answer: kind === 'answer' ? String(row.body) : null,
    model: row.model === null || row.model === undefined ? null : String(row.model),
  };
}

export interface CoachView {
  readonly review: CoachNoteView | null;
  readonly answers: readonly CoachNoteView[];
  readonly gaps: GapsView;
  readonly week: CoachFacts['week'];
  readonly examsSoon: CoachFacts['examsSoon'];
}

/** The coach's page; with `courseId`, the gaps are that course's only (the week's review stays whole). */
export function coachView(app: AtlasApp, courseId: string | null = null): CoachView {
  const lessons = lessonsView(app);
  const all = gapsView(app, { lessons });
  const facts = coachFacts(app, all);
  const gaps: GapsView =
    courseId === null ? all : { top: all.top.filter((g) => g.courseId === courseId), courses: all.courses.filter((c) => c.courseId === courseId) };
  const notes = app.store.db.all<Record<string, unknown>>(
    `SELECT * FROM coach_note WHERE deleted_at IS NULL ORDER BY created_at DESC LIMIT 20`,
  );
  const review = notes.find((n) => n.kind === 'weekly');
  return {
    review: review ? noteView(review) : null,
    answers: notes.filter((n) => n.kind === 'answer').slice(0, 5).map(noteView),
    gaps,
    week: facts.week,
    examsSoon: facts.examsSoon,
  };
}

/**
 * Sunday evening, once: the week's review. The job runs every few hours and writes only when it
 * is Sunday after six in the evening (the student's time) and no review exists from today.
 */
export async function weeklyReviewIfDue(app: AtlasApp): Promise<string> {
  const zone = app.clock.timeZone();
  const local = new Date(new Date(app.now).toLocaleString('en-US', { timeZone: zone }));
  if (local.getDay() !== 0 || local.getHours() < 18) return 'not Sunday evening';
  const today = toCalendarDate(instant(app.now), zone);
  const last = app.store.db.get<{ created_at: string }>(
    `SELECT created_at FROM coach_note WHERE deleted_at IS NULL AND kind = 'weekly' ORDER BY created_at DESC LIMIT 1`,
  );
  if (last && toCalendarDate(instant(last.created_at), zone) === today) return 'already written today';
  const written = await writeWeeklyReview(app);
  return written.ok ? `Weekly review written${written.value.review?.byRule ? ' (by rule — no local model answered)' : ''}.` : written.error.message;
}
