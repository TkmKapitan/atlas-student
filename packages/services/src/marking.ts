/**
 * Marking one answer.
 *
 * Lifted out of the exam so the study check can use the same marker. That is not tidiness: two
 * markers means two standards, and a student who scores 80% on a study check and 55% on a paper
 * would have no way to tell whether they had got worse or merely been marked by a stricter piece
 * of code. One marker, one meaning.
 *
 * The order is deterministic first, model last, and honestly unmarked when neither works:
 *
 *   a blank         → 0, by rule. A blank is a decision, and it is worth no marks.
 *   multiple choice → 0 or 1, by rule.
 *   a number        → compared with a relative tolerance, so 3.14159 and 3.1416 agree.
 *   an exact match  → 1, by rule.
 *   anything else   → a model, at reduced grader confidence.
 *   no model        → `score: null`, which means nobody has decided, not "wrong".
 *
 * `score: null` is the state that has to survive every layer above this one. An unmarked answer
 * scored as zero is a lie that ends up in the mastery model, and mastery is the number the whole
 * system is built to keep honest.
 */

import { z } from 'zod';
import { isErr, type AiTask } from '@atlas/contracts';
import { fold } from '@atlas/kernel';
import type { AtlasApp } from './app.ts';
import { MATH_NOTATION } from './notation.ts';
import { GUIDE_FEEDBACK } from './pedagogy.ts';
import { replyIn } from './student-language.ts';
import { hasLecturerNotes } from './lecturer-style.ts';
import { correctOptionIds, type BankQuestion } from './questions.ts';

export interface Marked {
  /** 0..1, or null when nobody could mark it. */
  readonly score: number | null;
  readonly gradedBy: string;
  readonly note: string | null;
  /** Grader confidence. Below the kernel's threshold, evidence is stored but not applied. */
  readonly confidence: number;
  /** Which step of the expected path first went wrong, 1-based, when the marker could say. */
  readonly missedStep: number | null;
}

/** What the student actually did with the question. */
export interface GivenAnswer {
  readonly answered: boolean;
  readonly responseText: string | null;
  readonly optionId: string | null;
}

const gradeSchema = z.object({
  score: z.number().min(0).max(1),
  finalAnswerCorrect: z.boolean(),
  firstWrongStep: z.number().int().min(1).nullable(),
  feedback: z.string().max(600),
});

/**
 * A number, out of whatever the student wrote around it.
 *
 * Commas are stripped rather than treated as decimal separators: a Turkish student writes both
 * `3,14` and `1,000` depending on which keyboard and which textbook, and guessing wrong turns a
 * correct answer into a wrong one silently. Stripping makes `3,14` read as `314`, which fails the
 * tolerance check and falls through to the model — wrong-but-recoverable rather than wrong-and-final.
 */
function parseNumber(text: string): number | null {
  const match = text.replace(/,/g, '').match(/-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?/);
  if (!match) return null;
  const value = Number(match[0]);
  return Number.isFinite(value) ? value : null;
}

/**
 * Two written answers, compared as the same answer.
 *
 * Folded rather than lowercased, which matters here in both directions: `İntegral` and `integral`
 * are one word that `toLowerCase()` splits into two, and a student typing on an English keyboard
 * writes `turev` for `türev` and should not lose the mark for it.
 */
const same = (a: string, b: string): boolean =>
  fold(a).replace(/[\s.,;:!?]+/g, ' ').trim() === fold(b).replace(/[\s.,;:!?]+/g, ' ').trim();

export async function markResponse(
  app: AtlasApp,
  question: BankQuestion,
  answer: GivenAnswer,
): Promise<Marked> {
  if (!answer.answered) {
    return { score: 0, gradedBy: 'rule', note: 'left blank', confidence: 1, missedStep: null };
  }

  if (question.kind === 'true_false' && question.options.length > 0) {
    // Stored as "id=T,id=F": each statement judged right is its share; one left undecided is wrong.
    const said = new Map(
      (answer.optionId ?? '')
        .split(',')
        .map((entry) => entry.split('='))
        .filter((pair): pair is [string, string] => pair.length === 2)
        .map(([id, verdict]) => [id, verdict === 'T']),
    );
    const right = new Set(correctOptionIds(app, question.id));
    const missed = question.options.filter((o) => said.get(o.id) !== right.has(o.id));
    const lines = question.answerKey?.split('\n') ?? [];
    return {
      score: (question.options.length - missed.length) / question.options.length,
      gradedBy: 'rule',
      note:
        missed.length === 0
          ? null
          : missed.map((o) => lines[o.ord] ?? `${o.ord + 1}. ${right.has(o.id) ? 'True' : 'False'}`).join('\n'),
      confidence: 1,
      missedStep: null,
    };
  }

  if (question.kind === 'mcq') {
    /*
     * Any number of options may be chosen; full marks are every right one and no wrong one. Each
     * wrong choice cancels a right one, so ticking everything to be safe scores nothing.
     */
    const right = new Set(correctOptionIds(app, question.id));
    const chosen = new Set((answer.optionId ?? '').split(',').filter((id) => id.length > 0));
    const hits = [...chosen].filter((id) => right.has(id)).length;
    const misses = chosen.size - hits;
    const score = right.size === 0 ? 0 : Math.max(0, (hits - misses) / right.size);
    const letter = (id: string): string => {
      const option = question.options.find((o) => o.id === id);
      return option ? option.text.slice(0, 80) : '';
    };
    return {
      score,
      gradedBy: 'rule',
      note:
        score >= 0.999
          ? null
          : right.size === 1
            ? `Only one option is right: ${letter([...right][0]!)}`
            : `The right options: ${[...right].map(letter).join(' · ')}`,
      confidence: 1,
      missedStep: null,
    };
  }

  const response = (answer.responseText ?? '').trim();

  if (question.kind === 'numeric' && question.answerKey !== null) {
    const given = parseNumber(response);
    const expected = parseNumber(question.answerKey);
    if (given !== null && expected !== null) {
      // A relative tolerance, so 3.14159 and 3.1416 agree and 1000 and 1001 do not.
      const tolerance = Math.max(1e-9, Math.abs(expected) * 1e-4);
      return {
        score: Math.abs(given - expected) <= tolerance ? 1 : 0,
        gradedBy: 'rule',
        note: null,
        confidence: 1,
        missedStep: null,
      };
    }
  }

  if (question.answerKey !== null && same(response, question.answerKey)) {
    return { score: 1, gradedBy: 'rule', note: null, confidence: 1, missedStep: null };
  }

  const graded = await gradeWithAi(app, question, response);
  if (graded !== null) return graded;

  return {
    score: null,
    gradedBy: 'pending',
    note: 'No marker was available for this one — mark it yourself against the answer below.',
    confidence: 0,
    missedStep: null,
  };
}

/**
 * Grader confidence for a machine marking free text against a key it was given.
 *
 * Below the kernel's threshold evidence is stored but does not move mastery; this sits above it,
 * which is the right default for a model marking prose against a known answer.
 */
const AI_MARK_CONFIDENCE = 0.7;

/**
 * And for one it had to work out for itself.
 *
 * A textbook exercise arrives with no answer key — the book keeps its answers at the back, if
 * anywhere — so the marker has to solve the problem before it can judge the attempt, and a mark
 * resting on the model's own unchecked solution is weaker than one resting on a key. Still above
 * the kernel's threshold, so it counts; deliberately below the figure above, so it counts less.
 */
const AI_UNKEYED_CONFIDENCE = 0.55;

/**
 * Ask a model to mark free text.
 *
 * Everything sent is here in one place, and it is deliberately short: the question, its answer
 * key, the expected steps, and what the student wrote. No name, no course, no grade history, no
 * mastery — the marker does not need to know whose answer it is, and a marker that knew would
 * mark a strong student's wrong answer more generously than a weak student's identical one.
 */
async function gradeWithAi(
  app: AtlasApp,
  question: BankQuestion,
  response: string,
): Promise<Marked | null> {
  if (response.length === 0) return null;

  // Nothing to mark against. Said out loud rather than left implicit, because a marker that is
  // not told there is no key marks against the one it assumes it was given.
  const unkeyed = question.answerKey === null && question.expectedSteps.length === 0;
  const courseId = app.store.repo('question').findById(question.id)?.course_id;
  const lecturerMethod = courseId !== null && courseId !== undefined && hasLecturerNotes(app, String(courseId));

  const task: AiTask<z.infer<typeof gradeSchema>> = {
    kind: 'grade_steps',
    schema: gradeSchema,
    messages: [
      {
        role: 'user',
        content: [
          `Question: ${question.prompt}`,
          question.answerKey ? `\nCorrect answer: ${question.answerKey}` : '',
          question.expectedSteps.length > 0
            ? `\nExpected solution path:\n${question.expectedSteps.map((s, i) => `${i + 1}. ${s}`).join('\n')}`
            : '',
          `\nThe student wrote:\n${response}`,
          '',
          unkeyed
            ? 'No answer key was recorded for this one — it is an exercise taken from the student\'s own\n' +
              'textbook. Work the problem yourself first, then mark what they wrote against your own\n' +
              'working. If you cannot solve it confidently, say so in the feedback and mark generously\n' +
              'rather than penalising them for your uncertainty.'
            : 'Mark it.',
          `In the feedback: ${MATH_NOTATION}`,
          GUIDE_FEEDBACK,
          replyIn(app),
          'Award partial credit for correct reasoning that reaches a wrong answer, and none for a',
          'right answer with reasoning that does not support it. Name the first step that goes',
          'wrong, if any.',
          ...(lecturerMethod
            ? [
                "The expected solution path follows the course lecturer's own method, which they expect to see in an",
                'answer. If the student reached a correct result by a different valid method, give the marks, and say',
                'in the feedback how the lecturer would have worked it.',
              ]
            : []),
        ].join('\n'),
      },
    ],
    hints: { requires: ['structured'], sensitivity: ['coursework', 'student_response'] },
  };

  const graded = await app.ai.run(task);
  if (isErr(graded)) return null;

  return {
    score: graded.value.data.score,
    gradedBy: unkeyed ? 'ai_unkeyed' : 'ai',
    note: graded.value.data.feedback,
    confidence: unkeyed ? AI_UNKEYED_CONFIDENCE : AI_MARK_CONFIDENCE,
    missedStep: graded.value.data.firstWrongStep,
  };
}
