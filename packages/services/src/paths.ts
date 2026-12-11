/**
 * Paths — a short interactive lesson for every topic the class has reached.
 *
 * Bites recall; a path teaches. The way the interactive-course apps do it, and the way the research
 * on learning says it works: ask before telling (a guess, even a wrong one, makes the explanation
 * that follows stick), one small idea per screen, every answer answered — a wrong option says what
 * it gets wrong — and a try again that costs nothing. Ten minutes, start to finish, on the topic of
 * this week, written from the pages the lecturer gave for it.
 *
 * Lessons are written in the background, this week's topics first, and kept; the phone carries
 * them and plays them offline. Each finished lesson pays XP and stars (from the first tries).
 */

import { z } from 'zod';
import { ok, err, isErr, atlasError, type Result, type AtlasError, type AiTask } from '@atlas/contracts';
import { studentContext, systemContext } from '@atlas/store';
import { leaked, mendLatex } from '@atlas/kernel/model-text';
import { readNumber, starsFor, type Lesson, type LessonStep } from '@atlas/kernel/lesson-steps';
import { compileExpr } from '@atlas/kernel/expr';
import type { AtlasApp } from './app.ts';
import { materialIndex, reachedTopics, topicMaterial } from './card-harvest.ts';
import { grantXp } from './learning.ts';
import { MATH_NOTATION } from './notation.ts';
import { IN_CONTEXT } from './pedagogy.ts';
import { num } from './util.ts';

export interface PathTopic {
  readonly nodeId: string;
  readonly title: string;
  readonly weekNo: number | null;
  readonly pathId: string | null;
  readonly lessonTitle: string | null;
  readonly steps: number;
  /** Best stars so far; 0 when never finished. */
  readonly stars: number;
  readonly plays: number;
  /** Whether anything has been added to this topic to write a lesson from. */
  readonly hasMaterial: boolean;
}

export interface PathCourse {
  readonly courseId: string;
  readonly course: string;
  readonly classWeek: number;
  readonly topics: readonly PathTopic[];
}

export interface PathsView {
  readonly courses: readonly PathCourse[];
  /** The lesson worth playing next: this week's first not yet finished. */
  readonly next: { readonly nodeId: string; readonly title: string; readonly course: string } | null;
  readonly ready: number;
  readonly finished: number;
}

export interface LessonView extends Lesson {
  readonly id: string;
  readonly nodeId: string;
  readonly course: string | null;
  readonly topic: string;
  readonly stars: number;
}

// --- reading -----------------------------------------------------------------------------------------

/** Every course's paths, or one course's (`courseId`). */
export function pathsView(app: AtlasApp, courseId: string | null = null): PathsView {
  const lessons = new Map(
    app.store.db
      .all<{ id: string; node_id: string; title: string; steps_json: string }>(
        `SELECT id, node_id, title, steps_json FROM lesson_path WHERE deleted_at IS NULL ORDER BY created_at`,
      )
      .map((r) => [r.node_id, r]),
  );
  const runs = new Map(
    app.store.db
      .all<{ node_id: string; best: number; plays: number }>(
        `SELECT node_id, MAX(stars) AS best, COUNT(*) AS plays FROM lesson_run WHERE deleted_at IS NULL GROUP BY node_id`,
      )
      .map((r) => [r.node_id, r]),
  );
  const material = materialIndex(app);
  const byCourse = new Map<string, { courseId: string; course: string; classWeek: number; topics: PathTopic[] }>();
  for (const t of reachedTopics(app)) {
    if (courseId !== null && t.courseId !== courseId) continue;
    const lesson = lessons.get(t.nodeId);
    const run = runs.get(t.nodeId);
    const entry = byCourse.get(t.courseId) ?? { courseId: t.courseId, course: t.course, classWeek: t.classWeek, topics: [] };
    entry.topics.push({
      nodeId: t.nodeId,
      title: t.title,
      weekNo: t.weekNo,
      pathId: lesson?.id ?? null,
      lessonTitle: lesson?.title ?? null,
      steps: lesson ? safeSteps(lesson.steps_json).length : 0,
      stars: run ? num(run.best) : 0,
      plays: run ? num(run.plays) : 0,
      hasMaterial: lesson !== undefined || material.has(t),
    });
    byCourse.set(t.courseId, entry);
  }
  const courses = [...byCourse.values()]
    .map((c) => ({ ...c, topics: [...c.topics].sort((a, b) => (a.weekNo ?? 0) - (b.weekNo ?? 0) || a.title.localeCompare(b.title)) }))
    .sort((a, b) => a.course.localeCompare(b.course));
  const candidates = courses.flatMap((c) => c.topics.filter((t) => t.pathId && t.stars === 0).map((t) => ({ t, c })));
  candidates.sort((a, b) => (b.t.weekNo ?? 0) - (a.t.weekNo ?? 0));
  const first = candidates[0];
  const all = courses.flatMap((c) => c.topics);
  return {
    courses,
    next: first ? { nodeId: first.t.nodeId, title: first.t.lessonTitle ?? first.t.title, course: first.c.course } : null,
    ready: all.filter((t) => t.pathId).length,
    finished: all.filter((t) => t.stars > 0).length,
  };
}

/**
 * A stored lesson's steps, each checked again as it is read: a lesson can arrive in a bundle
 * someone handed over, and the player (on the desk and the phone) draws what it is given.
 */
const bounded = z.number().finite().min(-1e6).max(1e6);
const text = (max: number) => z.string().max(max);
const storedStep = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('explain'),
    text: text(2000),
    look: z.enum(['story', 'picture', 'memory']).optional(),
    pairs: z.array(z.object({ familiar: text(300), idea: text(300) })).min(2).max(5).optional(),
    cue: text(80).optional(),
  }),
  z.object({ type: z.literal('choice'), question: text(1000), options: z.array(z.object({ text: text(500), right: z.boolean(), feedback: text(800) })).min(2).max(6), explain: text(1200) }),
  z.object({ type: z.literal('number'), question: text(1000), answer: text(60), hint: text(600), explain: text(1200) }),
  z.object({ type: z.literal('order'), question: text(1000), items: z.array(text(500)).min(2).max(8), explain: text(1200) }),
  z.object({ type: z.literal('truefalse'), statement: text(1000), truth: z.boolean(), explain: text(1200) }),
  z.object({
    type: z.literal('explore'),
    text: text(1400),
    fn: text(200),
    ref: text(200).nullable(),
    params: z.array(z.object({ name: z.string().regex(/^[a-wyzA-Z]$/), min: bounded, max: bounded, step: z.number().finite().positive(), start: bounded })).min(1).max(3),
    x: z.tuple([bounded, bounded]),
    y: z.tuple([bounded, bounded]),
    question: text(1000),
    answer: text(60),
    hint: text(600),
    explain: text(1200),
  }),
]);

function storedOk(step: z.infer<typeof storedStep>): boolean {
  if (step.type !== 'explore') return true;
  const names = ['x', ...step.params.map((p) => p.name)];
  return (
    step.x[1] > step.x[0] &&
    step.y[1] > step.y[0] &&
    step.params.every((p) => p.max > p.min && p.step <= p.max - p.min) &&
    compileExpr(step.fn, names) !== null &&
    (step.ref === null || compileExpr(step.ref, ['x']) !== null)
  );
}

/** Steps that came from outside — a friend's shared lesson — kept only where each would be stored here. */
export function lessonStepsFrom(raw: unknown): LessonStep[] {
  return Array.isArray(raw) ? safeSteps(JSON.stringify(raw.slice(0, 30))) : [];
}

function safeSteps(json: string): LessonStep[] {
  try {
    const v = JSON.parse(json) as unknown;
    if (!Array.isArray(v)) return [];
    const out: LessonStep[] = [];
    for (const raw of v.slice(0, 30)) {
      const step = storedStep.safeParse(raw);
      if (step.success && storedOk(step.data)) out.push(step.data as LessonStep);
    }
    return out;
  } catch {
    return [];
  }
}

export function lessonFor(app: AtlasApp, nodeId: string): LessonView | null {
  const row = app.store.db.get<{ id: string; node_id: string; title: string; hook: string; steps_json: string; topic: string | null; course: string | null }>(
    `SELECT p.id, p.node_id, p.title, p.hook, p.steps_json, n.label AS topic, COALESCE(c.code, c.title) AS course
       FROM lesson_path p LEFT JOIN kg_node n ON n.id = p.node_id LEFT JOIN course c ON c.id = p.course_id
      WHERE p.deleted_at IS NULL AND p.node_id = ? ORDER BY p.created_at DESC LIMIT 1`,
    [nodeId],
  );
  if (!row) return null;
  const best = app.store.db.get<{ s: number | null }>(`SELECT MAX(stars) AS s FROM lesson_run WHERE deleted_at IS NULL AND path_id = ?`, [row.id]);
  return { id: row.id, nodeId: row.node_id, title: row.title, hook: row.hook, steps: safeSteps(row.steps_json), topic: row.topic ?? row.title, course: row.course, stars: num(best?.s ?? 0) };
}

/** Every lesson there is, for the phone to carry. */
export function allLessons(app: AtlasApp): LessonView[] {
  return app.store.db
    .all<{ node_id: string }>(`SELECT DISTINCT node_id FROM lesson_path WHERE deleted_at IS NULL`)
    .map((r) => lessonFor(app, r.node_id))
    .filter((l): l is LessonView => l !== null);
}

// --- a lesson finished ------------------------------------------------------------------------------

export const lessonDoneInput = z.object({
  pathId: z.string().uuid(),
  firstTry: z.number().int().min(0).max(40),
  asked: z.number().int().min(0).max(40),
  clientRef: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  finishedAt: z.string().datetime().nullish(),
});

export function finishLesson(app: AtlasApp, raw: unknown, device: string | null = null): Result<{ stars: number; xp: number; best: number }, AtlasError> {
  const parsed = lessonDoneInput.safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', 'that is not a finished lesson'));
  const input = parsed.data;
  const path = app.store.db.get<{ id: string; node_id: string }>(`SELECT id, node_id FROM lesson_path WHERE id = ?`, [input.pathId]);
  if (!path) return err(atlasError('not_found', 'no such lesson'));
  const already = app.store.db.get<{ stars: number; xp: number }>(`SELECT stars, xp FROM lesson_run WHERE client_ref = ?`, [input.clientRef]);
  const bestOf = () => num(app.store.db.get<{ s: number | null }>(`SELECT MAX(stars) AS s FROM lesson_run WHERE deleted_at IS NULL AND path_id = ?`, [path.id])?.s ?? 0);
  if (already) return ok({ stars: num(already.stars), xp: 0, best: bestOf() });

  const firstTry = Math.min(input.firstTry, input.asked);
  const stars = starsFor(firstTry, input.asked);
  const before = bestOf();
  // The first time through pays the most; playing again pays a little, and more for a better score.
  const xp = before === 0 ? 10 + 2 * firstTry : stars > before ? 6 : 3;
  const claimed = input.finishedAt ? Date.parse(input.finishedAt) : NaN;
  const now = Date.parse(app.now);
  const at = Number.isFinite(claimed) && claimed <= now + 60_000 && now - claimed < 30 * 86_400_000 ? new Date(claimed).toISOString() : app.now;
  const made = app.store.repo('lesson_run').insert(studentContext(app.now), {
    path_id: path.id,
    node_id: path.node_id,
    first_try: firstTry,
    asked: input.asked,
    stars,
    xp,
    device,
    client_ref: input.clientRef,
    finished_at: at,
  } as never);
  if (isErr(made)) return made;
  grantXp(app, xp, 'lesson', String(made.value.id), `Lesson finished (${stars}★)`);
  return ok({ stars, xp, best: Math.max(before, stars) });
}

// --- writing a lesson -------------------------------------------------------------------------------

const stepSchema = z.object({
  type: z.enum(['story', 'explain', 'picture', 'memory', 'choice', 'number', 'order', 'truefalse', 'explore']),
  fn: z.string().max(200).nullish(),
  ref: z.string().max(200).nullish(),
  params: z.array(z.object({ name: z.string().max(12), min: z.number(), max: z.number(), step: z.number().nullish(), start: z.number().nullish() })).max(3).nullish(),
  xmin: z.number().nullish(),
  xmax: z.number().nullish(),
  ymin: z.number().nullish(),
  ymax: z.number().nullish(),
  text: z.string().max(700).nullish(),
  question: z.string().max(500).nullish(),
  options: z.array(z.object({ text: z.string().max(240), right: z.boolean(), feedback: z.string().max(400) })).max(5).nullish(),
  answer: z.string().max(60).nullish(),
  hint: z.string().max(300).nullish(),
  items: z.array(z.string().max(240)).max(7).nullish(),
  statement: z.string().max(400).nullish(),
  truth: z.boolean().nullish(),
  explain: z.string().max(600).nullish(),
  pairs: z.array(z.object({ familiar: z.string().max(200), idea: z.string().max(200) })).max(5).nullish(),
  cue: z.string().max(80).nullish(),
});

const lessonSchema = z.object({
  title: z.string().min(3).max(90),
  hook: z.string().min(3).max(300),
  steps: z.array(stepSchema).min(4).max(15),
});

const clean = (s: string | null | undefined): string | null => {
  const t = (s ?? '').trim();
  return t.length === 0 || leaked(t) ? null : mendLatex(t);
};

/** The model's steps, each checked: one with a model's thinking in it, or missing what it needs, is dropped. */
export function tidySteps(raw: z.infer<typeof lessonSchema>['steps']): LessonStep[] {
  const out: LessonStep[] = [];
  for (const s of raw) {
    if (s.type === 'explain') {
      const text = clean(s.text ?? s.explain);
      if (text) out.push({ type: 'explain', text });
    } else if (s.type === 'story') {
      const text = clean(s.text ?? s.explain);
      if (text) out.push({ type: 'explain', look: 'story', text });
    } else if (s.type === 'picture') {
      const text = clean(s.text ?? s.explain);
      const pairs = (s.pairs ?? []).map((p) => ({ familiar: clean(p.familiar), idea: clean(p.idea) }));
      if (!text) continue;
      const whole = pairs.filter((p): p is { familiar: string; idea: string } => p.familiar !== null && p.idea !== null);
      out.push(whole.length >= 2 ? { type: 'explain', look: 'picture', text, pairs: whole.slice(0, 5) } : { type: 'explain', look: 'picture', text });
    } else if (s.type === 'memory') {
      const text = clean(s.text ?? s.explain);
      const cue = clean(s.cue);
      if (!text) continue;
      out.push(cue && cue.length <= 60 ? { type: 'explain', look: 'memory', text, cue } : { type: 'explain', look: 'memory', text });
    } else if (s.type === 'choice') {
      const question = clean(s.question ?? s.text);
      const options = (s.options ?? []).map((o) => ({ text: clean(o.text), right: o.right, feedback: clean(o.feedback) ?? (o.right ? 'Right.' : 'Not this one.') }));
      if (!question || options.length < 2 || options.some((o) => o.text === null) || options.filter((o) => o.right).length !== 1) continue;
      out.push({ type: 'choice', question, options: options.map((o) => ({ text: o.text!, right: o.right, feedback: o.feedback })), explain: clean(s.explain) ?? '' });
    } else if (s.type === 'number') {
      const question = clean(s.question ?? s.text);
      const answer = (s.answer ?? '').trim();
      if (!question || answer.length === 0 || answer.length > 30 || readNumber(answer) === null) continue;
      out.push({ type: 'number', question, answer, hint: clean(s.hint) ?? '', explain: clean(s.explain) ?? '' });
    } else if (s.type === 'order') {
      const question = clean(s.question ?? s.text);
      const items = (s.items ?? []).map(clean);
      if (!question || items.length < 3 || items.some((i) => i === null) || new Set(items).size !== items.length) continue;
      out.push({ type: 'order', question, items: items as string[], explain: clean(s.explain) ?? '' });
    } else if (s.type === 'explore') {
      const step = exploreStep(s);
      if (step) out.push(step);
    } else {
      const statement = clean(s.statement ?? s.question);
      if (!statement || typeof s.truth !== 'boolean') continue;
      out.push({ type: 'truefalse', statement, truth: s.truth, explain: clean(s.explain) ?? '' });
    }
  }
  // A lesson does not open or close on a wall of text, and never runs three explanations in a row.
  const trimmed: LessonStep[] = [];
  for (const step of out) {
    const last2 = trimmed.slice(-2);
    if (step.type === 'explain' && last2.length === 2 && last2.every((x) => x.type === 'explain')) continue;
    trimmed.push(step);
  }
  while (trimmed.length > 0 && trimmed[trimmed.length - 1]!.type === 'explain') trimmed.pop();
  return trimmed;
}

/** A slider's name: one letter, or a Greek letter's name (mu, sigma, lambda) — what statistics and the sciences call them. */
const PARAM_NAME = /^(?:[a-wyzA-Z]|alpha|beta|gamma|delta|theta|lambda|mu|nu|rho|sigma|tau|phi|omega)$/;
/** Names a formula already uses for something else. */
const RESERVED = new Set(['e']);

/**
 * An explore step only when everything in it can be drawn: formulas this can read, parameters with
 * real ranges, a window where the curve shows, and a numeric answer. Anything less is dropped.
 */
function exploreStep(s: z.infer<typeof stepSchema>): LessonStep | null {
  const question = clean(s.question);
  const answer = (s.answer ?? '').trim();
  if (!question || answer.length === 0 || answer.length > 30 || readNumber(answer) === null) return null;
  const finite = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) < 1e6;
  const params = [];
  for (const p of s.params ?? []) {
    if (!PARAM_NAME.test(p.name) || RESERVED.has(p.name) || !finite(p.min) || !finite(p.max) || p.max <= p.min) return null;
    const step = finite(p.step) && p.step > 0 && p.step <= (p.max - p.min) / 2 ? p.step : (p.max - p.min) / 100;
    const start = finite(p.start) && p.start >= p.min && p.start <= p.max ? p.start : p.min;
    params.push({ name: p.name, min: p.min, max: p.max, step, start });
  }
  if (params.length === 0 || new Set(params.map((p) => p.name)).size !== params.length) return null;
  const names = ['x', ...params.map((p) => p.name)];
  const fnText = (s.fn ?? '').trim();
  const fn = compileExpr(fnText, names);
  const refText = (s.ref ?? '').trim();
  const ref = refText ? compileExpr(refText, ['x']) : null;
  if (!fn || (refText && !ref)) return null;
  const x: [number, number] = finite(s.xmin) && finite(s.xmax) && s.xmax > s.xmin ? [s.xmin, s.xmax] : [-5, 5];
  const y: [number, number] = finite(s.ymin) && finite(s.ymax) && s.ymax > s.ymin ? [s.ymin, s.ymax] : [-5, 5];
  // The curve has to show somewhere in the window at the starting values.
  const vars: Record<string, number> = Object.fromEntries(params.map((p) => [p.name, p.start]));
  let shown = 0;
  for (let i = 0; i <= 40; i++) {
    const v = fn({ ...vars, x: x[0] + ((x[1] - x[0]) * i) / 40 });
    if (Number.isFinite(v) && v >= y[0] && v <= y[1]) shown += 1;
  }
  if (shown < 3) return null;
  return {
    type: 'explore',
    text: clean(s.text) ?? '',
    fn: fnText,
    ref: refText || null,
    params,
    x,
    y,
    question,
    answer,
    hint: clean(s.hint) ?? '',
    explain: clean(s.explain) ?? '',
  };
}

const checkSchema = z.object({
  verdicts: z.array(z.object({ n: z.number().int().min(1).max(20), keep: z.boolean(), problem: z.string().max(300).nullish() })).max(20),
});

/**
 * Every step read again as mathematics before the lesson is kept: one that states something false,
 * marks a wrong answer right, or has an ordering that is not the real order, is taken out. When the
 * check cannot run, the lesson is kept as written (it was already cleaned of the model's thinking).
 */
async function checkSteps(app: AtlasApp, topic: string, steps: LessonStep[]): Promise<LessonStep[]> {
  if (steps.length === 0) return steps;
  const shown = steps.map((s, i) => `STEP ${i + 1}: ${JSON.stringify(s)}`).join('\n');
  const answered = await app.ai.run({
    kind: 'grade_steps',
    schema: checkSchema,
    messages: [
      {
        role: 'user',
        content: [
          `Below is a short lesson for university students on "${topic}", one JSON object per step.`,
          'Check each step as an expert in this subject would. keep=false when the step states anything false (a wrong',
          'fact, name, date or number, a dropped condition, a wrong formula, a cause or a stage out of place), when a choice marks a wrong option right or a right one',
          'wrong, when a number step\'s answer is wrong, when an order step\'s items (given in their intended order) are',
          'not really in that order or include a step that does not belong, when a true-or-false has the wrong truth,',
          'or when a story, analogy ("pairs") or memory hook ("cue") would teach something false. An analogy may be',
          'imperfect when it says where it stops working; a story may be imagined, but its facts and its mathematics must be true.',
          'Otherwise keep=true. Say the problem in a line when keep=false. Give a verdict for every step, by its number.',
          '',
          shown,
        ].join('\n'),
      },
    ],
    hints: { requires: ['structured'], sensitivity: ['coursework'] },
  } as AiTask<z.infer<typeof checkSchema>>);
  if (isErr(answered)) return steps;
  const drop = new Set(answered.value.data.verdicts.filter((v) => !v.keep).map((v) => v.n));
  const kept = steps.filter((_, i) => !drop.has(i + 1));
  while (kept.length > 0 && kept[kept.length - 1]!.type === 'explain') kept.pop();
  return kept;
}

export async function writeLesson(app: AtlasApp, nodeId: string): Promise<Result<LessonView, AtlasError>> {
  const material = topicMaterial(app, nodeId, 8_000);
  if (!material) return err(atlasError('insufficient_evidence', 'A lesson is written only from your own material for this topic — its reading, the class photos of its week, your notes — and none has been added yet, or nothing on it could be read. Add the week’s notes, slides or book pages in Library, then try again.'));
  const { topic } = material;
  const task: AiTask<z.infer<typeof lessonSchema>> = {
    kind: 'generate_question',
    schema: lessonSchema,
    messages: [
      {
        role: 'user',
        content: [
          `Write a short interactive lesson (about ten minutes) for a university student on "${topic.title}"`,
          `(${topic.course}, week ${topic.weekNo ?? '?'}), in the style of the best interactive-course apps: the student learns`,
          'by answering, not by reading — and taught so that it is not forgotten. Use ONLY what the material below',
          'teaches, and its notation.',
          '',
          'How it goes:',
          '- Open with a "story": a short scene — a person, a real use, a moment in history, a puzzle — with a problem',
          '  this topic solves, ending on a question the student wants answered. Then a question they can try before',
          '  being told anything (an intuition, a small case, a prediction): a wrong guess still makes the answer stick.',
          '- Concrete before abstract: a small real case first — real numbers, a real organism or patient, a real',
          '  classroom, a real text or event, whatever this subject works with — then the general rule.',
          '- One small idea per step. Build up to the topic\'s main definition, theorem, law, principle or process, then use it once on a',
          '  concrete exam-style example, then one step that catches the usual mistake.',
          '- One "picture": a visual analogy that maps something familiar onto the idea, part by part, and says in a',
          '  line where the comparison stops working. Something the student can see in their mind.',
          '- At least one question that asks WHY the rule must be so, not only what it is.',
          '- One "memory" hook before the last questions: a vivid, slightly unusual image, a short rhyme or an',
          '  acronym, tied to the meaning (never arbitrary), that the student could call up in the exam.',
          '- End on questions that ask for the main idea back without showing it; one of them answered with the hook.',
          '- The story may be imagined, but everything in it that is a fact or mathematics is true and follows the',
          '  material. An analogy or a hook never teaches something false.',
          '- 10 to 13 steps; at least six of them ask something. Never three non-question steps in a row; never end',
          '  on one.',
          '',
          'Step types (fill only the fields of the type):',
          '- story: "text" — 2 to 4 sentences: the scene, the person, the problem, ending on a question. Once, first.',
          '- explain: "text" — at most 3 short sentences.',
          '- picture: "text" — the analogy in one or two sentences, then where it stops working; "pairs" — 2 to 4',
          '  {"familiar": a part of the familiar thing, "idea": what it stands for in the topic}. Once.',
          '- memory: "cue" — the hook in a few words (an acronym, a rhyme, an image\'s name); "text" — the picture to',
          '  see and how it carries the meaning, at most 3 sentences. Once, before the last questions.',
          '- choice: "question", 2 to 4 "options", exactly one with right=true, every option with its own "feedback"',
          '  saying why it is right or what exactly it gets wrong; "explain" — one line said after the right answer.',
          '- number: "question" with a single numeric answer; "answer" the number (or a fraction like 3/4); "hint" for',
          '  a wrong try; "explain" the working in one or two lines. Only when the material has a quantity to work',
          '  out — a topic without one is asked with choice, order and truefalse instead.',
          '- order: "question" (e.g. "Put the steps of the proof in order", "Put the stages of mitosis in order",',
          '  "Order the steps of the procedure"), "items" — 3 to 6 short steps IN THE RIGHT',
          '  ORDER (they are shuffled for the student); "explain".',
          '- truefalse: "statement", "truth", "explain" — why, in a line.',
          '- explore: a graph the student changes with sliders, then a question read off it — use it once or twice',
          '  when the topic has a curve whose shape depends on a number (a parameter, a point, a step size, a rate) —',
          '  in any subject: a population growing, a drug leaving the blood, a bell curve, an enzyme\'s rate, a',
          '  charging capacitor, supply and demand. Never force one onto a topic that has no such curve.',
          '  "text" — what to try ("Move a and watch where the parabola meets the axis"). "fn" — the curve as a plain',
          '  formula in x and the parameters, NOT LaTeX: a*x^2 + b, sin(k*x), (x^2 - a^2)/(x - a), p^2 + 2*p*(x - p),',
          '  N*exp(r*x), d*exp(-k*x), exp(-(x - m)^2/(2*s^2)), v*x/(k + x).',
          '  Functions allowed: sin cos tan exp ln log sqrt abs; constants pi and e. A parameter is one letter or a Greek',
          '  letter\'s name (mu, sigma, lambda). "ref" — optional fixed curve in x',
          '  to compare with (e.g. x^2 when fn is a tangent line). "params" — 1 to 3 of {name, min, max,',
          '  step, start}. "xmin","xmax","ymin","ymax" — the window. "question" with a numeric "answer" the student',
          '  finds by moving the sliders; "hint"; "explain". Every one of these fields, or the step cannot be drawn. A whole one:',
          '  {"type":"explore","text":"Move sigma and watch the bell widen.","fn":"exp(-(x - mu)^2/(2*sigma^2))/(sigma*sqrt(2*pi))",',
          '  "ref":null,"params":[{"name":"mu","min":-3,"max":3,"step":0.5,"start":0},{"name":"sigma","min":0.5,"max":3,"step":0.5,',
          '  "start":1}],"xmin":-6,"xmax":6,"ymin":0,"ymax":0.9,"question":"Set mu to 2. At which x is the curve highest?",',
          '  "answer":"2","hint":"The peak sits over the mean.","explain":"A normal curve peaks at its mean."}',
          '',
          IN_CONTEXT,
          '"title": a short inviting name for the lesson. "hook": one sentence on why this matters to the student.',
          'Every field holds only finished text for the student: no working, no second thoughts, no notes to yourself.',
          'Mathematics in LaTeX between single dollar signs. Write in the language of the material.',
          '',
          MATH_NOTATION,
          '',
          material.text,
        ].join('\n'),
      },
    ],
    hints: { requires: ['structured'], sensitivity: ['coursework'] },
  };
  const answered = await app.ai.run(task);
  if (isErr(answered)) return answered;
  const data = answered.value.data;
  const steps = await checkSteps(app, topic.title, tidySteps(data.steps));
  const asked = steps.filter((s) => s.type !== 'explain').length;
  if (steps.length < 5 || asked < 3) return err(atlasError('insufficient_evidence', 'the lesson written for this topic did not hold together; it will be tried again'));
  const title = clean(data.title) ?? topic.title;
  const hook = clean(data.hook) ?? '';

  const ctx = systemContext(app.now);
  const repo = app.store.repo('lesson_path');
  for (const old of app.store.db.all<{ id: string }>(`SELECT id FROM lesson_path WHERE deleted_at IS NULL AND node_id = ?`, [nodeId])) {
    repo.softDelete(ctx, old.id, 'written again');
  }
  const made = repo.insert(ctx, {
    node_id: nodeId,
    course_id: topic.courseId,
    week_no: topic.weekNo,
    title,
    hook,
    steps_json: JSON.stringify(steps),
    source_hash: material.hash,
    model: answered.value.report.route.model,
  } as never);
  if (isErr(made)) return made;
  const view = lessonFor(app, nodeId);
  return view ? ok(view) : err(atlasError('storage_failure', 'the lesson was written but cannot be read back'));
}

/**
 * The background job: lessons for the topics reached that have none, this week's first, until the
 * time is up. Two failures in a row means no model is answering; it stops until the next run.
 */
export async function writePendingLessons(app: AtlasApp, options: { budgetMs?: number } = {}): Promise<string> {
  const started = Date.now();
  const budget = options.budgetMs ?? 15 * 60_000;
  const have = new Set(app.store.db.all<{ node_id: string }>(`SELECT node_id FROM lesson_path WHERE deleted_at IS NULL`).map((r) => r.node_id));
  const queue = reachedTopics(app).filter((t) => !have.has(t.nodeId));
  let made = 0;
  let failed = 0;
  let last = '';
  for (const topic of queue) {
    if (Date.now() - started > budget) break;
    if (!topicMaterial(app, topic.nodeId, 400)) continue;
    const result = await writeLesson(app, topic.nodeId);
    if (isErr(result)) {
      last = result.error.message;
      if (++failed >= 2) break;
      continue;
    }
    failed = 0;
    made++;
  }
  return queue.length === 0 ? 'every topic reached has a lesson' : `${made} lesson(s) written${last ? `; last problem: ${last}` : ''}`;
}
