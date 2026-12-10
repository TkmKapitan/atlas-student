/**
 * The question bank.
 *
 * Two jobs: pick a question for a slot in a paper, and — when the bank has nothing suitable —
 * write one.
 *
 * The rule that shapes selection: **a simulation must not re-ask what was just practised.**
 * A paper rebuilt from the same twelve questions every time measures memory of those twelve
 * questions, and the score stops predicting anything about an exam the student has not seen.
 * So unseen questions come first, then the ones answered longest ago, and nothing repeats
 * inside one paper.
 *
 * The rule that shapes generation is spec §30: difficulty must be real. Bigger numbers, longer
 * arithmetic and obscure trivia are not hard, they are tedious, and a bank full of tedium
 * trains a student to be slow rather than capable. The author persona says so in the prompt,
 * and a deterministic screen below catches what the prompt does not — because a prompt is a
 * request and a screen is a guarantee.
 */

import { z } from 'zod';
import { createHash } from 'node:crypto';
import {
  ok,
  err,
  isErr,
  atlasError,
  QuestionKinds,
  QuestionLevels,
  type Result,
  type AtlasError,
  type NodeId,
  type QuestionLevel,
  type QuestionKind,
  type AiTask,
} from '@atlas/contracts';
import { systemContext } from '@atlas/store';
import { courseDomain, laterHeadlines, lessonWords, notYetTaught, usesLaterWeek, type WeekTitle } from '@atlas/kernel';
import { brokenMath, repairEscapes } from '@atlas/kernel/math-text';
import type { AtlasApp } from './app.ts';
import { num, txResult } from './util.ts';
import { MATH_NOTATION } from './notation.ts';
import { pastLabels } from './past-questions.ts';
import { lecturerWay, lecturerWayLines } from './lecturer-style.ts';

/**
 * What a generated question must contain.
 *
 * `expectedSteps` is not decoration: the grader marks a partial answer against the steps, and a
 * question whose author could not state its solution path is a question nobody can mark fairly.
 */
const generatedSchema = z.object({
  questions: z
    .array(
      z.object({
        prompt: z.string().min(20).max(2000),
        kind: z.enum(QuestionKinds.values),
        answerKey: z.string().min(1).max(2000),
        expectedSteps: z.array(z.string().min(1).max(400)).min(1).max(12),
        estMinutes: z.number().min(0.5).max(60),
        /** Only for multiple choice; ignored otherwise. */
        options: z
          .array(z.object({ text: z.string().min(1).max(500), isCorrect: z.boolean(), why: z.string().max(400).nullable() }))
          .max(6)
          .optional(),
      }),
    )
    .min(1)
    .max(8),
});

export interface GeneratedQuestion {
  readonly id: string;
  readonly nodeId: NodeId;
  readonly level: QuestionLevel;
  readonly kind: QuestionKind;
  readonly prompt: string;
}

export interface GenerateInput {
  readonly courseId: string;
  readonly nodeId: NodeId;
  readonly level: QuestionLevel;
  readonly count: number;
  /**
   * The pages the student just read, when there are any. Set by a study check, never by an exam
   * paper — a paper spans a course's topics and has no one reading behind it.
   *
   * This is what lets a question be about the book in front of the student rather than about the
   * topic in the abstract: a definition asked back the way *this* text stated it, a step in *this*
   * proof asked to be justified, a worked example varied rather than a generic one invented.
   */
  readonly reading?: { readonly text: string; readonly documentTitle: string } | undefined;
}

export interface GenerateResult {
  readonly created: readonly GeneratedQuestion[];
  readonly rejected: readonly { prompt: string; reason: string }[];
  readonly note: string | null;
}

const MAX_PER_CALL = 6;

/**
 * How much of a reading is given to the author as grounding.
 *
 * A section is a handful of pages, not a chapter — this is generous enough to hold one without
 * needing to be clever about which part matters, and short enough to stay well inside what a
 * local model reads comfortably.
 */
const MAX_READING_CHARS = 14_000;

/**
 * Write new questions for one topic at one level.
 *
 * Returns what was created *and* what was thrown away, because a run that produces two usable
 * questions out of six is a fact about the model worth surfacing rather than hiding behind a
 * count.
 */
export async function generateQuestions(
  app: AtlasApp,
  input: GenerateInput,
): Promise<Result<GenerateResult, AtlasError>> {
  const node = app.store.repo('kg_node').findById(input.nodeId);
  if (!node) return err(atlasError('not_found', 'topic not found'));

  const count = Math.max(1, Math.min(MAX_PER_CALL, Math.trunc(input.count)));
  const label = String(node.label);
  const context = topicContext(app, input.courseId, input.nodeId);
  const scope = weekScope(app, input.courseId, input.nodeId);
  const way = lecturerWay(app, input.courseId, { label });
  const choiceOk = papersUseChoice(app, input.courseId);
  const reading = input.reading?.text.trim();
  // What the topic already has: shown to the author, and nothing written may repeat it.
  const before = app.store
    .repo('question')
    .findOrThrow({ node_id: input.nodeId, retired: 0 })
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
    .map((row) => String(row.prompt));

  /*
   * Grounded on the reading when there is one, and the requirement that keeps it honest sits
   * right next to the instruction that invites it: "vary it" is not "invent something unrelated
   * and call it varied", and a model reaches for the second when the first is not said plainly.
   */
  const readingBlock =
    reading && reading.length > 0
      ? [
          '',
          `The student just read this, in "${input.reading?.documentTitle ?? 'their book'}":`,
          '"""',
          reading.slice(0, MAX_READING_CHARS),
          '"""',
          '',
          'Ground the questions in what this passage actually says, not in the topic label alone.',
          'Two shapes are both good:',
          '- If the passage states a worked example or exercise, write a question that tests the same',
          '  thing with the numbers or the specific case changed, not a generic question that could',
          '  have come from any book on the topic.',
          '- If the passage states a definition, a theorem, or a step whose justification matters, ask',
          '  the student to reproduce that justification in their own words, or to say why a nearby',
          '  step follows from what came before it — not merely to name it.',
        ].join('\n')
      : '';

  const task: AiTask<z.infer<typeof generatedSchema>> = {
    kind: 'generate_question',
    schema: generatedSchema,
    messages: [
      {
        role: 'user',
        content: [
          `Write ${count} original ${describeLevel(input.level)} question(s) on: ${label}.`,
          context ? `\nWhere this sits in the course: ${context}` : '',
          scope
            ? [
                '',
                `This is week ${scope.weekNo} of the course. Use only what the course has taught by now (weeks 1–${scope.weekNo}).`,
                scope.later.length > 0
                  ? `Not taught yet — do not use, ask about or assume any of it, in the question or in its solution: ${scope.later.join('; ')}.`
                  : '',
              ].join('\n')
            : '',
          readingBlock,
          ...(before.length > 0
            ? [
                '',
                'The student has already had these questions on this topic. Write new ones that ask something else, or',
                'ask it in a genuinely different way — not one of these again, and not one of these with the numbers changed:',
                ...before.slice(0, MAX_SHOWN_BEFORE).map((p) => `- ${p.replace(/\s+/g, ' ').slice(0, 220)}`),
              ]
            : []),
          '',
          'Requirements:',
          choiceOk
            ? "- Classic written questions, answered with working, are the rule. This lecturer's papers also set multiple choice, so at most one of these may be multiple choice."
            : '- Write classic written questions, answered with working: a short answer, a computation, a proof or a derivation. No multiple choice — the student finds it tests too little.',
          '- Every question must be solvable from this topic and its prerequisites alone.',
          '- State the full solution path in expectedSteps. If you cannot, do not write the question.',
          '- Difficulty must come from reasoning, not from arithmetic volume or obscure recall.',
          '- Do not put the answer, or a restatement of it, inside the prompt.',
          '- Do not reproduce a question from any real exam or textbook, and do not copy a passage',
          '  above word for word — vary it, or write past it.',
          `- ${MATH_NOTATION}`,
          "- A multiple-choice question puts its choices in options, never only in the prompt.",
          ...(way ? ['- Write answerKey and expectedSteps the way the lecturer below would solve it.'] : []),
          ...lecturerWayLines(way),
        ].join('\n'),
      },
    ],
    hints: {
      requires: ['structured'],
      sensitivity: ['coursework'],
      // Writing a genuinely hard question is the hardest thing asked of a model here; a light
      // model produces plausible-looking tedium.
      minQuality: 0.6,
    },
  };

  const generated = await app.ai.run(task);
  if (isErr(generated)) {
    return ok({
      created: [],
      rejected: [],
      note:
        generated.error.kind === 'no_route_available'
          ? 'No AI provider is available to write questions. Run "atlas ai-setup", or add questions by hand.'
          : `Questions could not be written: ${generated.error.message}`,
    });
  }

  const created: GeneratedQuestion[] = [];
  const rejected: { prompt: string; reason: string }[] = [];

  for (const raw of generated.value.data.questions) {
    // Backslashes a JSON parser took for escapes are put back first ("\frac" read as a form feed
    // and "rac"); what is still broken after that is rejected below.
    const candidate = {
      ...raw,
      prompt: repairEscapes(raw.prompt),
      answerKey: repairEscapes(raw.answerKey),
      ...(Array.isArray(raw.expectedSteps) ? { expectedSteps: raw.expectedSteps.map((s: string) => repairEscapes(s)) } : {}),
    };
    const verdict = screen(candidate, label, scope?.notYet) ??
      (!choiceOk && candidate.kind === 'mcq' ? 'multiple choice, and the student asked for written questions' : null) ??
      (candidate.kind === 'true_false' ? 'a true-or-false block is written on its own, statement by statement' : null) ??
      (before.some((p) => sameQuestion(p, candidate.prompt)) ? 'it repeats a question the student has already had' : null) ??
      (brokenMath(candidate.prompt) || brokenMath(String(candidate.answerKey ?? ''))
        ? 'its mathematics lost its backslashes, so the equation shown would not be the one marked'
        : null);
    if (verdict !== null) {
      rejected.push({ prompt: candidate.prompt.slice(0, 120), reason: verdict });
      continue;
    }

    const hash = contentHash(input.nodeId, candidate.prompt);
    if (app.store.repo('question').findOne({ content_hash: hash })) {
      rejected.push({ prompt: candidate.prompt.slice(0, 120), reason: 'the bank already has this question' });
      continue;
    }

    const stored = store(app, input, candidate, hash);
    if (isErr(stored)) {
      rejected.push({ prompt: candidate.prompt.slice(0, 120), reason: stored.error.message });
      continue;
    }
    created.push(stored.value);
    before.push(candidate.prompt); // nor may two of this batch be one question
  }

  return ok({
    created,
    rejected,
    note:
      created.length === 0 && rejected.length > 0
        ? `Every question written for "${label}" failed the quality screen. Nothing was added.`
        : null,
  });
}

// --- the screen --------------------------------------------------------------

/** Roughly the length past which a "number" is arithmetic volume rather than a quantity. */
const TEDIOUS_DIGIT_RUN = 6;

/**
 * Reject a question, or return null to accept it.
 *
 * Deterministic on purpose. The prompt already tells the author not to manufacture difficulty
 * out of tedium, and a prompt is a request; this is the part that does not depend on the model
 * having listened.
 */
export function screen(
  candidate: z.infer<typeof generatedSchema>['questions'][number],
  topicLabel: string,
  notYet?: ReadonlyMap<string, number>,
): string | null {
  const prompt = candidate.prompt.trim();

  // A concept the course reaches only later, in the question or in the way it is solved — the
  // week-1 question that needed derivatives. The prompt asks for this too; this does not rely on it.
  if (notYet && notYet.size > 0) {
    const later = usesLaterWeek([prompt, candidate.answerKey, ...candidate.expectedSteps].join('\n'), notYet);
    if (later) return `it uses “${later.word}”, which the course reaches only in week ${later.weekNo}`;
  }

  if (prompt.length < 20) return 'the prompt is too short to be a question';
  if (!/[?:.]/.test(prompt)) return 'the prompt does not read as a question or an instruction';
  // "Which of the following is true?" with nothing following: the choices went missing.
  if (candidate.kind !== 'mcq' && /\b(which|one) of the following\b/i.test(prompt) && !/\n[ \t]*(?:\(?[a-eA-E1-5][).]|[-•])\s/.test(prompt)) {
    return 'it asks to choose from options it does not give';
  }

  // The answer, or a long verbatim slice of it, appearing in the prompt.
  const answer = candidate.answerKey.trim();
  if (answer.length >= 8 && normalise(prompt).includes(normalise(answer))) {
    return 'the prompt contains its own answer';
  }

  // Difficulty from arithmetic volume rather than reasoning (§30).
  if (new RegExp(`\\d{${TEDIOUS_DIGIT_RUN},}`).test(prompt)) {
    return 'difficulty comes from the size of the numbers rather than from the reasoning';
  }

  if (candidate.kind === 'mcq') {
    const options = candidate.options ?? [];
    if (options.length < 3) return 'a multiple-choice question needs at least three options';
    if (options.filter((o) => o.isCorrect).length !== 1) {
      return 'a multiple-choice question needs exactly one correct option';
    }
    const texts = new Set(options.map((o) => normalise(o.text)));
    if (texts.size !== options.length) return 'the options repeat themselves';
  }

  // A question that never mentions its own topic is usually the model drifting to something
  // adjacent, which quietly breaks the paper's topic weighting.
  // Compared as words, singular, without punctuation: "the function g" is about "Real-valued
  // functions." — a raw substring test said it was not, and turned good questions away.
  const words = new Set(lessonWords(topicLabel));
  if (words.size > 0 && !lessonWords([prompt, candidate.answerKey].join(' ')).some((w) => words.has(w))) {
    return `the question does not appear to be about "${topicLabel}"`;
  }

  return null;
}

const normalise = (text: string): string => text.toLowerCase().replace(/\s+/g, ' ').trim();

/** Content-addressed, so re-running generation cannot fill the bank with the same question. */
export const contentHash = (nodeId: string, prompt: string): string =>
  createHash('sha256').update(`${nodeId}\0${normalise(prompt)}`).digest('hex');

// --- true or false ---------------------------------------------------------------

/** Statements in a block, and what each is worth: a lecturer's five at two points each. */
export const TRUE_FALSE_STATEMENTS = 5;

const trueFalseSchema = z.object({
  statements: z
    .array(
      z.object({
        statement: z.string().min(10).max(600),
        isTrue: z.boolean(),
        why: z.string().min(5).max(800),
      }),
    )
    .min(3)
    .max(10),
});

/**
 * Write a true-or-false block for one topic: five statements, every one an edge case.
 *
 * One of the student's lecturers holds that true or false finds out better than anything how far a
 * topic is understood — five statements, two points each, each taken from the extreme case where a
 * half-understanding falls into the trap. So the statements are built on exactly those places: a
 * hypothesis dropped, a converse, a boundary case, a familiar result worded almost right. Each one
 * carries its reason — the counterexample for a false one — which is what the student reads after
 * the marking.
 *
 * Screened statement by statement: a later week's idea, a statement the student already had, a
 * statement too short to decide. A block needs four good statements, and both answers among them.
 */
export async function generateTrueFalse(
  app: AtlasApp,
  input: Pick<GenerateInput, 'courseId' | 'nodeId' | 'level'> & {
    /** The pages read for this check: the statements stay inside them. */
    readonly reading?: { readonly text: string; readonly documentTitle: string } | undefined;
    /** Whether a statement only uses ideas the student has read (see `studiedCheck`). */
    readonly covered?: ((text: string) => boolean) | undefined;
  },
): Promise<Result<GenerateResult, AtlasError>> {
  const node = app.store.repo('kg_node').findById(input.nodeId);
  if (!node) return err(atlasError('not_found', 'topic not found'));
  const label = String(node.label);
  const context = topicContext(app, input.courseId, input.nodeId);
  const scope = weekScope(app, input.courseId, input.nodeId);
  const way = lecturerWay(app, input.courseId, { label });

  // Statements the student has already judged on this topic: not to be set again.
  const before = app.store
    .repo('question')
    .findOrThrow({ node_id: input.nodeId, kind: 'true_false', retired: 0 })
    .flatMap((q) => app.store.repo('question_option').findOrThrow({ question_id: String(q.id) }).map((o) => String(o.text)));

  const task: AiTask<z.infer<typeof trueFalseSchema>> = {
    kind: 'generate_question',
    schema: trueFalseSchema,
    messages: [
      {
        role: 'user',
        content: [
          `Write a true-or-false block on: ${label}.`,
          context ? `Where this sits in the course: ${context}` : '',
          scope
            ? [
                `This is week ${scope.weekNo} of the course. Use only what weeks 1–${scope.weekNo} teach.`,
                scope.later.length > 0 ? `Not taught yet — do not use or assume any of it: ${scope.later.join('; ')}.` : '',
              ].join('\n')
            : '',
          ...(input.reading
            ? [
                '',
                `What the student has just read (${input.reading.documentTitle}) — every statement must be decidable from this`,
                'alone. Do not bring in an idea, a term or a theorem it does not mention, however close it is:',
                '"""',
                input.reading.text.slice(0, 9000),
                '"""',
              ]
            : []),
          '',
          `A true-or-false block is ${TRUE_FALSE_STATEMENTS} statements, two points each, and every one is taken from an extreme`,
          'case — the place where a student who half-understands the topic falls into the trap. Build each statement on one of:',
          '- a hypothesis or condition quietly dropped or weakened (in mathematics an open interval for a closed one, bounded',
          '  for convergent, ≤ for <; in other subjects "always" for "usually", a condition of a law or a rule left out);',
          '- the converse of a true theorem or rule, or a cause and its effect swapped;',
          '- a boundary case: zero, the empty set, an endpoint, a constant function, a single point, an infinite limit — or,',
          '  outside mathematics, the exception to a rule, an atypical case, the stage or age at a border;',
          '- a familiar result stated almost right (a stage, a name, a number or a unit slightly off).',
          'Nothing that is plain from the definition: every statement must be one a careless student gets wrong. Write each',
          'as a complete sentence ("If …, then …" or "Every …"), never a fragment.',
          'Mix the answers: at least two true and at least two false. Each statement short, about this topic, and true or',
          'false beyond doubt from what the course has taught. For each give isTrue, and why: for a false statement the',
          'counterexample or the fact that breaks it, for a true one the reason, in a sentence or two.',
          ...(before.length > 0
            ? ['', 'The student has already judged these; do not set them again, not even reworded:', ...before.slice(-20).map((s) => `- ${s.replace(/\s+/g, ' ').slice(0, 200)}`)]
            : []),
          '',
          MATH_NOTATION,
          ...lecturerWayLines(way),
          '',
          `Return { statements: [{ statement, isTrue, why }] } with ${TRUE_FALSE_STATEMENTS + 1} statements, the best first.`,
        ].join('\n'),
      },
    ],
    hints: { requires: ['structured'], sensitivity: ['coursework'], minQuality: 0.6 },
  };

  const written = await app.ai.run(task);
  if (isErr(written)) {
    return ok({ created: [], rejected: [], note: `No true-or-false block could be written: ${written.error.message}` });
  }

  const kept: z.infer<typeof trueFalseSchema>['statements'] = [];
  const rejected: { prompt: string; reason: string }[] = [];
  for (const s of written.value.data.statements) {
    const statement = s.statement.trim();
    const reason =
      (scope && scope.notYet.size > 0 && usesLaterWeek(`${statement}\n${s.why}`, scope.notYet)
        ? 'it needs a week not taught yet'
        : null) ??
      (input.covered && !input.covered(`${statement}\n${s.why}`) ? 'it uses an idea the reading does not cover' : null) ??
      ([...before, ...kept.map((k) => k.statement)].some((b) => sameQuestion(b, statement)) ? 'the student already had it' : null) ??
      (statement.length < 15 ? 'too short to decide' : null);
    if (reason !== null) {
      rejected.push({ prompt: statement.slice(0, 120), reason });
      continue;
    }
    if (kept.length < TRUE_FALSE_STATEMENTS) kept.push({ ...s, statement });
  }

  const trues = kept.filter((s) => s.isTrue).length;
  if (kept.length < TRUE_FALSE_STATEMENTS - 1 || trues === 0 || trues === kept.length) {
    return ok({ created: [], rejected, note: 'The true-or-false statements written did not make a fair block.' });
  }

  const statements = kept.map((s) => s.statement);
  const hash = contentHash(input.nodeId, `true or false\n${statements.join('\n')}`);
  if (app.store.repo('question').findOne({ content_hash: hash })) {
    return ok({ created: [], rejected, note: 'That true-or-false block is already in the bank.' });
  }
  const lines = kept.map((s, i) => `${i + 1}. ${s.isTrue ? 'True' : 'False'} — ${s.why.trim()}`);
  const ctx = systemContext(app.now);
  const stored = txResult(app.store, () => {
    const row = app.store.repo('question').insert(ctx, {
      course_id: input.courseId,
      node_id: input.nodeId,
      kind: 'true_false',
      level: input.level,
      prompt: `True or false? ${kept.length} statements, 2 points each.`,
      answer_key: lines.join('\n'),
      expected_steps_json: JSON.stringify(lines),
      est_minutes: kept.length,
      generated_by: 'ai',
      content_hash: hash,
      retired: 0,
    } as never);
    if (isErr(row)) return row;
    for (const [ord, s] of kept.entries()) {
      const option = app.store.repo('question_option').insert(ctx, {
        question_id: row.value.id,
        ord,
        text: s.statement,
        is_correct: s.isTrue ? 1 : 0,
        distractor_rationale: s.why.trim(),
      } as never);
      if (isErr(option)) return option;
    }
    return ok({ id: String(row.value.id), nodeId: input.nodeId, level: input.level, kind: 'true_false' as QuestionKind, prompt: String(row.value.prompt) });
  });
  if (isErr(stored)) return stored;
  return ok({ created: [stored.value], rejected, note: null });
}

// --- persistence -------------------------------------------------------------

function store(
  app: AtlasApp,
  input: GenerateInput,
  candidate: z.infer<typeof generatedSchema>['questions'][number],
  hash: string,
): Result<GeneratedQuestion, AtlasError> {
  const ctx = systemContext(app.now);

  return txResult(app.store, () => {
    const row = app.store.repo('question').insert(ctx, {
      course_id: input.courseId,
      node_id: input.nodeId,
      kind: candidate.kind,
      level: input.level,
      prompt: candidate.prompt.trim(),
      answer_key: candidate.answerKey.trim(),
      expected_steps_json: JSON.stringify(candidate.expectedSteps),
      est_minutes: candidate.estMinutes,
      generated_by: 'ai',
      content_hash: hash,
      retired: 0,
    } as never);
    if (isErr(row)) return row;

    if (candidate.kind === 'mcq') {
      for (const [ord, option] of (candidate.options ?? []).entries()) {
        const created = app.store.repo('question_option').insert(ctx, {
          question_id: row.value.id,
          ord,
          text: option.text,
          is_correct: option.isCorrect ? 1 : 0,
          distractor_rationale: option.why,
        } as never);
        if (isErr(created)) return created;
      }
    }

    return ok({
      id: String(row.value.id),
      nodeId: input.nodeId,
      level: input.level,
      kind: candidate.kind,
      prompt: candidate.prompt.trim(),
    });
  });
}

// --- selection ---------------------------------------------------------------

export interface BankQuestion {
  readonly id: string;
  readonly nodeId: NodeId;
  readonly level: QuestionLevel;
  readonly kind: QuestionKind;
  readonly prompt: string;
  readonly answerKey: string | null;
  readonly expectedSteps: readonly string[];
  readonly estMinutes: number;
  readonly options: readonly { id: string; ord: number; text: string }[];
  /** When the student last answered this. Null means never. */
  readonly lastSeenAt: string | null;
  /**
   * Set when the statement is a textbook's own exercise rather than something written for this
   * student. Carries the page so it can be looked at, and tells the marker it has no answer key
   * to mark against — see `exercises.ts`.
   */
  readonly fromBook: { readonly documentId: string; readonly page: number } | null;
  /**
   * Set when the question was really asked in an earlier quiz or exam: where, as the student
   * recorded it ("Quiz 1 2029"). Practice papers prefer these, and the room says so.
   */
  readonly past: string | null;
  /** Who wrote it: 'ai' for one written here from a reading, 'past_exam', 'book', … */
  readonly generatedBy: string | null;
}

export interface PickOptions {
  /** Only questions never put in front of the student — in a check, a paper or an attempt. */
  readonly unseenOnly?: boolean;
  /** No multiple choice. */
  readonly writtenOnly?: boolean;
  readonly trueFalse?: boolean;
  /** Whether the student has read what the question needs; see `studiedCheck` in study.ts. */
  readonly covered?: (q: BankQuestion) => boolean;
}

/**
 * Pick a question for one slot.
 *
 * `exclude` carries the ids already placed in this paper, so a topic that only has two
 * questions cannot supply the same one twice. `neighbouringLevels` lets a slot fall back to an
 * adjacent difficulty rather than leaving a hole — a paper one question short is worse than a
 * paper where one question is a notch easier, and the substitution is reported either way.
 */
export function pickQuestion(
  app: AtlasApp,
  courseId: string,
  nodeId: NodeId,
  level: QuestionLevel,
  exclude: ReadonlySet<string>,
  /** Concepts of weeks not taught yet (see `weekScope`): a question that needs one is passed over. */
  notYet?: ReadonlyMap<string, number>,
  options: PickOptions = {},
): { question: BankQuestion; substituted: boolean } | null {
  const exact = candidates(app, courseId, nodeId, [level], exclude, notYet, options);
  if (exact.length > 0) return { question: exact[0]!, substituted: false };

  const index = QuestionLevels.values.indexOf(level);
  // Nearest first, harder before easier at the same distance: a paper that drifts easy
  // flatters the student, which is the failure that matters here.
  const nearby = [...QuestionLevels.values]
    .map((l, i) => ({ level: l, distance: Math.abs(i - index), harder: i > index }))
    .filter((l) => l.distance > 0)
    .sort((a, b) => a.distance - b.distance || Number(b.harder) - Number(a.harder))
    .map((l) => l.level);

  const fallback = candidates(app, courseId, nodeId, nearby, exclude, notYet, options);
  return fallback.length > 0 ? { question: fallback[0]!, substituted: true } : null;
}

/**
 * Questions for a topic, best first.
 *
 * Unseen questions come before seen ones, and among seen ones the least recent wins. Re-asking
 * yesterday's question measures whether the student remembers yesterday. Within each of those, a
 * question that was really set in an earlier paper comes before one that was written here: the
 * lecturer who set it will set the next one.
 */
function candidates(
  app: AtlasApp,
  courseId: string,
  nodeId: NodeId,
  levels: readonly QuestionLevel[],
  exclude: ReadonlySet<string>,
  notYet?: ReadonlyMap<string, number>,
  options: PickOptions = {},
): BankQuestion[] {
  const order = new Map(levels.map((l, i) => [l, i]));
  const rows = app.store
    .repo('question')
    .findOrThrow({ node_id: nodeId, retired: 0 })
    .filter((row) => order.has(String(row.level) as QuestionLevel))
    .filter((row) => !exclude.has(String(row.id)))
    .filter((row) => row.course_id === null || String(row.course_id) === courseId);

  if (rows.length === 0) return [];

  const lastSeen = askedAt(app);
  const past = pastLabels(app);
  return rows
    .map((row) => toBankQuestion(app, row, lastSeen.get(String(row.id)) ?? null, past))
    .filter((q) => options.unseenOnly !== true || q.lastSeenAt === null)
    .filter((q) => options.writtenOnly !== true || q.kind !== 'mcq')
    // A true-or-false block has its own slot; a paper or an ordinary slot never draws one.
    .filter((q) => (options.trueFalse === true) === (q.kind === 'true_false'))
    // Written before the week rule, or set in a paper at the end of term: a week-1 check does not
    // ask what week 4 teaches, whoever wrote the question.
    .filter((q) => !notYet || notYet.size === 0 || usesLaterWeek([q.prompt, q.answerKey ?? '', ...q.expectedSteps].join('\n'), notYet) === null)
    .filter((q) => !options.covered || options.covered(q))
    .sort(
      (a, b) =>
        (order.get(a.level) ?? 99) - (order.get(b.level) ?? 99) ||
        Number(a.lastSeenAt !== null) - Number(b.lastSeenAt !== null) ||
        Number(a.past === null) - Number(b.past === null) ||
        rank(a.lastSeenAt) - rank(b.lastSeenAt) ||
        a.id.localeCompare(b.id),
    );
}

/** Never seen sorts first; otherwise oldest first. */
const rank = (lastSeenAt: string | null): number =>
  lastSeenAt === null ? -1 : Date.parse(lastSeenAt) || 0;

/**
 * When each question was last put in front of the student: answered, or only shown. A check closed
 * without being handed in still showed its questions — counting only answers is how the same four
 * questions came back every time the student pressed Test me again.
 */
function askedAt(app: AtlasApp): Map<string, string> {
  const rows = app.store.db.all<{ id: string; at: string }>(
    `SELECT question_id AS id, MAX(at) AS at FROM (
        SELECT question_id, submitted_at AS at FROM attempt
         WHERE question_id IS NOT NULL AND submitted_at IS NOT NULL AND deleted_at IS NULL
        UNION ALL
        SELECT c.question_id, COALESCE(c.shown_at, s.started_at) FROM study_check c
          JOIN study_session s ON s.id = c.study_session_id
        UNION ALL
        SELECT q.question_id, e.started_at FROM exam_session_question q
          JOIN exam_session e ON e.id = q.exam_session_id
      ) GROUP BY question_id`,
  );
  return new Map(rows.map((r) => [String(r.id), String(r.at)]));
}

/**
 * Two prompts that ask the same thing — the same words and symbols, numbers aside. "Find the domain
 * of √(1 − e^{2x})" and "… √(4 − e^{3x})" are one question; "… of ln(x² − 4)" is another, and so
 * are "aˣ > 0" and "a^{x+y} = aˣ·aʸ" — a statement's mathematics is most of what it says.
 */
export function sameQuestion(a: string, b: string): boolean {
  const words = (s: string): Set<string> =>
    new Set(
      s
        .toLowerCase()
        .replace(/\d+([.,]\d+)?/g, '#')
        .match(/[\p{L}\p{N}#]+|[^\s\p{L}\p{N}#.,;:!?'"()[\]$]/gu) ?? [],
    );
  const x = words(a);
  const y = words(b);
  if (x.size < 3 || y.size < 3) return false;
  let shared = 0;
  for (const w of x) if (y.has(w)) shared += 1;
  return shared / (x.size + y.size - shared) >= SAME_QUESTION;
}

/** Share of words (numbers counted as one) above which two prompts are the same question. */
const SAME_QUESTION = 0.8;
/** How many of the questions already on a topic the author is shown, newest first. */
const MAX_SHOWN_BEFORE = 12;

export function loadQuestion(app: AtlasApp, questionId: string): BankQuestion | null {
  const row = app.store.repo('question').findById(questionId);
  return row ? toBankQuestion(app, row, null, pastLabels(app)) : null;
}

function toBankQuestion(
  app: AtlasApp,
  row: Record<string, unknown>,
  lastSeenAt: string | null,
  past: ReadonlyMap<string, string>,
): BankQuestion {
  const options = app.store
    .repo('question_option')
    .findOrThrow({ question_id: String(row.id) }, { orderBy: { column: 'ord' } })
    .map((o) => ({ id: String(o.id), ord: num(o.ord), text: String(o.text) }));

  let expectedSteps: string[] = [];
  try {
    const parsed: unknown = JSON.parse(String(row.expected_steps_json ?? '[]'));
    if (Array.isArray(parsed)) expectedSteps = parsed.filter((s): s is string => typeof s === 'string');
  } catch {
    // A malformed step list costs the grader its rubric; it must not cost the student the paper.
  }

  return {
    id: String(row.id),
    nodeId: String(row.node_id) as NodeId,
    level: String(row.level) as QuestionLevel,
    kind: String(row.kind) as QuestionKind,
    prompt: String(row.prompt),
    generatedBy: row.generated_by === null || row.generated_by === undefined ? null : String(row.generated_by),
    answerKey: row.answer_key === null || row.answer_key === undefined ? null : String(row.answer_key),
    expectedSteps,
    estMinutes: num(row.est_minutes, 5),
    options,
    lastSeenAt,
    fromBook:
      String(row.generated_by) === 'book' &&
      row.origin_document_id !== null &&
      row.origin_document_id !== undefined
        ? { documentId: String(row.origin_document_id), page: num(row.origin_page, 0) }
        : null,
    past: past.get(String(row.id)) ?? null,
  };
}

/** Which option is the right one. Kept out of `BankQuestion` so it cannot reach a live paper. */
export function correctOptionId(app: AtlasApp, questionId: string): string | null {
  const row = app.store.repo('question_option').findOne({ question_id: questionId, is_correct: 1 });
  return row ? String(row.id) : null;
}

/**
 * Whether the course's real papers set multiple-choice questions. Written questions are the
 * default — they test more — so multiple choice is practised only where the exam will use it.
 */
export function papersUseChoice(app: AtlasApp, courseId: string): boolean {
  return (
    (app.store.db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM past_question p JOIN question q ON q.id = p.question_id
        WHERE q.course_id = ? AND q.kind = 'mcq' AND p.deleted_at IS NULL`,
      [courseId],
    )?.n ?? 0) > 0
  );
}

/** Every right option of a multiple-choice question. */
export function correctOptionIds(app: AtlasApp, questionId: string): string[] {
  return app.store.repo('question_option').findOrThrow({ question_id: questionId, is_correct: 1 }).map((o) => String(o.id));
}

// --- context -----------------------------------------------------------------

/** A sentence of where the topic sits, so questions land at the right depth. */
/**
 * Where a topic sits in its course's week plan: its week, the headlines of the weeks still to come
 * (to tell the author), and their concepts (to screen what it writes). Null for a topic with no week.
 */
export function weekScope(
  app: AtlasApp,
  courseId: string,
  nodeId: NodeId,
): { weekNo: number; later: string[]; notYet: Map<string, number> } | null {
  const link = app.store.repo('node_topic_link').findOne({ node_id: nodeId });
  const topic = link ? app.store.repo('syllabus_topic').findById(String(link.topic_id)) : null;
  if (!topic || topic.week_no === null || topic.week_no === undefined) return null;
  const weekNo = num(topic.week_no);
  const weeks: WeekTitle[] = app.store
    .repo('syllabus_topic')
    .findOrThrow({ course_id: courseId })
    .filter((row) => row.week_no !== null && row.week_no !== undefined)
    .map((row) => ({ weekNo: num(row.week_no), title: String(row.title) }));
  const course = app.store.repo('course').findById(courseId);
  const domain = course ? courseDomain(String(course.title), course.code === null || course.code === undefined ? null : String(course.code)) : null;
  return { weekNo, later: laterHeadlines(weeks, weekNo), notYet: notYetTaught(weeks, weekNo, domain?.shared ?? new Set()) };
}

function topicContext(app: AtlasApp, courseId: string, nodeId: NodeId): string | null {
  const course = app.store.repo('course').findById(courseId);
  const prerequisites = app.store
    .repo('kg_edge')
    .findOrThrow({ to_node_id: nodeId, kind: 'prerequisite' })
    .flatMap((e) => {
      const node = app.store.repo('kg_node').findById(String(e.from_node_id));
      return node ? [String(node.label)] : [];
    });

  const parts: string[] = [];
  if (course) parts.push(`course "${String(course.title)}"`);
  if (prerequisites.length > 0) parts.push(`builds on ${prerequisites.slice(0, 4).join(', ')}`);
  return parts.length > 0 ? parts.join('; ') : null;
}

const LEVEL_DESCRIPTIONS: Readonly<Record<QuestionLevel, string>> = {
  foundational: 'foundational, checking the definition is understood',
  basic: 'basic, one step of routine application',
  intermediate: 'intermediate, two or three connected steps',
  difficult: 'difficult, requiring a non-obvious choice of method',
  very_difficult: 'very difficult, combining more than one idea from the topic',
  exam: 'exam standard, of the kind a university final would set',
  extreme: 'extreme, harder than the exam so that the exam feels easier',
  transfer: 'transfer, applying the idea in a framing the student has not seen',
};

const describeLevel = (level: QuestionLevel): string => LEVEL_DESCRIPTIONS[level];
