/**
 * The AI work the phone does on its own, away from the desk — as plain tasks.
 *
 * Nothing here touches the store, the file system or Node: every function takes text and returns
 * an `AiTask` (the prompt, the schema its answer must meet, and what the answer may be routed to),
 * or tidies an answer. The desk runs them with its own AI; the phone runs the same ones with the
 * key the student let it carry (apps/mobile/src/ai.ts), against the topic material the desk packed
 * for it. One prompt, two places — so a topic taught back on the bus is judged the way it would be
 * at the desk.
 *
 * Whatever text goes in has already had the lecturers' names taken out (the desk's nameScrubber
 * when it packs the sources; the phone's own copy of the same words for what the student types).
 */

import { z } from 'zod';
import type { AiTask } from '@atlas/contracts';
import { MATH_NOTATION } from './notation.ts';
import { GUIDE, GUIDE_FEEDBACK } from './pedagogy.ts';

export type Lang = 'en' | 'tr';

const languageOf = (lang: Lang): string =>
  lang === 'tr' ? 'Turkish, speaking to the student informally (sen, never siz)' : 'English';

/** The first of each item, by its words (case and spacing aside). */
export function once<T>(items: readonly T[], words: (item: T) => string): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = words(item).toLocaleLowerCase('tr').replace(/\s+/g, ' ').trim();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// --- teaching it back (the Feynman technique) ---------------------------------------------------

export const MAX_EXPLANATION_CHARS = 6000;

const listening = z.object({
  child_questions: z.array(z.string().max(300)).max(5),
  gaps: z
    .array(
      z.object({
        what: z.string().max(400),
        kind: z.enum(['skipped', 'unclear', 'wrong', 'jargon']),
        reread: z.string().max(300),
      }),
    )
    .max(8),
  simplify: z.array(z.string().max(300)).max(4),
  verdict: z.enum(['clear', 'almost', 'not_yet']),
  encouragement: z.string().max(300),
});

export type Listening = z.infer<typeof listening>;
export type FeynmanVerdict = Listening['verdict'];

export interface FeynmanInput {
  readonly title: string;
  readonly course: string | null;
  /** The topic's sources, names already scrubbed; null when none are filed. */
  readonly material: string | null;
  readonly explanation: string;
  readonly previous?: string | undefined;
  readonly lang: Lang;
}

export function feynmanTask(input: FeynmanInput): AiTask<Listening> {
  const { title, course, material, explanation, previous, lang } = input;
  return {
    kind: 'explain_concept',
    schema: listening,
    messages: [
      {
        role: 'user',
        content: [
          `A university student is learning "${title}"${course ? ` (course ${course})` : ''} by the Feynman technique: they`,
          'explain it as if to a child who knows nothing of it, and every place they stumble is a place they do not',
          'understand yet. Listen to their explanation in two ways at once.',
          '',
          '1. As a bright, curious twelve-year-old who knows nothing of the subject: child_questions are the plain',
          '   questions that child would really ask — where a word was used without being explained, a step was',
          '   skipped, or "why?" goes unanswered. In the child\'s own simple words. At most five; none if it was clear.',
          '2. As a careful tutor who has the sources below: gaps are the places the explanation skipped something',
          '   needed (kind "skipped"), stayed vague (kind "unclear"), said something the sources contradict (kind',
          '   "wrong"), or leaned on a technical term it never explained (kind "jargon"). For each, "what" names the',
          '   spot in a sentence and "reread" says which part of the sources to go back to — only that part.',
          '',
          'simplify: up to four short suggestions for the next round — a term to drop, a sentence to split, and at',
          'least one asking the student to find an everyday comparison for the hardest part. Do NOT write the',
          'comparison or the explanation for them: finding it is the learning.',
          'verdict: "clear" if a child would follow it and nothing is wrong; "almost" if one or two gaps remain;',
          '"not_yet" otherwise. encouragement: one warm, honest sentence about what already works.',
          previous ? 'This is a second round: say in the encouragement what got better than the previous attempt.' : '',
          `Write every field in ${lang === 'tr' ? 'Turkish, speaking to the student informally (sen, never siz)' : 'English'}. Each spot once: never repeat a question or a gap. Mathematics in LaTeX between single dollar signs.`,
          MATH_NOTATION,
          '',
          material ? 'SOURCES (the student\'s own material for this topic):' : 'No sources are filed for this topic yet: judge by what is generally taught, and say so in "reread".',
          material ?? '',
          '',
          ...(previous ? ['PREVIOUS ATTEMPT:', previous, ''] : []),
          'THE STUDENT\'S EXPLANATION:',
          explanation,
        ]
          .filter((line) => line !== '')
          .join('\n'),
      },
    ],
    hints: { requires: ['structured'], sensitivity: ['coursework'] },
  };
}

export interface FeynmanFeedback {
  readonly topic: string;
  readonly course: string | null;
  /** Whether the topic's own sources were there to check against. */
  readonly sourced: boolean;
  readonly childQuestions: readonly string[];
  readonly gaps: readonly { what: string; kind: 'skipped' | 'unclear' | 'wrong' | 'jargon'; reread: string }[];
  readonly simplify: readonly string[];
  readonly verdict: FeynmanVerdict;
  readonly encouragement: string;
}

export function tidyFeynman(d: Listening, topic: string, course: string | null, sourced: boolean): FeynmanFeedback {
  return {
    topic,
    course,
    sourced,
    childQuestions: once(d.child_questions.map((q) => q.trim()).filter((q) => q.length > 0), (q) => q),
    // A small model repeats itself: the same spot once, and no more than five to work on.
    gaps: once(d.gaps.filter((g) => g.what.trim().length > 0), (g) => g.what).slice(0, 5),
    simplify: d.simplify.map((s) => s.trim()).filter((s) => s.length > 0),
    verdict: d.verdict,
    encouragement: d.encouragement.trim(),
  };
}

// --- asking about a topic ------------------------------------------------------------------------

export const MAX_QUESTION_CHARS = 2000;

const answered = z.object({
  answer: z.string().min(1).max(4000),
  /** Where in the sources to read next: a short pointer, or empty. */
  reread: z.string().max(300),
  /** A question back to the student, to check they followed. */
  check: z.string().max(300),
});

export type TutorAnswer = z.infer<typeof answered>;

export interface TutorInput {
  readonly title: string;
  readonly course: string | null;
  readonly material: string | null;
  readonly question: string;
  /** The conversation so far, oldest first; only the last few turns are sent. */
  readonly history: readonly { readonly role: 'student' | 'tutor'; readonly text: string }[];
  readonly lang: Lang;
}

export function tutorTask(input: TutorInput): AiTask<TutorAnswer> {
  const turns = input.history.slice(-6).map((h) => `${h.role === 'student' ? 'STUDENT' : 'TUTOR'}: ${h.text.slice(0, 1500)}`);
  return {
    kind: 'explain_concept',
    schema: answered,
    messages: [
      {
        role: 'user',
        content: [
          `A university student studying "${input.title}"${input.course ? ` (course ${input.course})` : ''} asks a question about it.`,
          'Answer from the sources below first; where they say nothing, answer from what is generally taught and say so.',
          'Explain the idea, not the answer to an exercise they are attempting: if the question is an exercise, give',
          'the next step or the idea it needs, never the whole solution. Keep it short — a few sentences, an example',
          'if it helps. "reread": which part of the sources to read next (empty if none). "check": one short question',
          'back to the student that shows whether they followed.',
          GUIDE,
          `Write every field in ${languageOf(input.lang)}. Mathematics in LaTeX between single dollar signs.`,
          MATH_NOTATION,
          '',
          input.material ? 'SOURCES (the student\'s own material for this topic):' : 'No sources are filed for this topic yet.',
          input.material ?? '',
          '',
          ...(turns.length > 0 ? ['THE CONVERSATION SO FAR:', ...turns, ''] : []),
          'THE STUDENT\'S QUESTION:',
          input.question,
        ]
          .filter((line) => line !== '')
          .join('\n'),
      },
    ],
    hints: { requires: ['structured'], sensitivity: ['coursework'] },
  };
}

// --- a short check, written and marked from the sources -----------------------------------------

const written = z.object({
  questions: z
    .array(
      z.object({
        prompt: z.string().min(5).max(800),
        answer_key: z.string().min(1).max(1200),
      }),
    )
    .min(1)
    .max(6),
});

export type CheckQuestions = z.infer<typeof written>;

export interface CheckInput {
  readonly title: string;
  readonly course: string | null;
  readonly material: string;
  readonly count: number;
  readonly lang: Lang;
}

/** A few short questions on the topic, answerable from its sources alone. Needs sources. */
export function checkTask(input: CheckInput): AiTask<CheckQuestions> {
  const count = Math.max(2, Math.min(6, Math.round(input.count)));
  return {
    kind: 'generate_question',
    schema: written,
    messages: [
      {
        role: 'user',
        content: [
          `Write ${count} short questions that check whether a university student has understood "${input.title}"${input.course ? ` (course ${input.course})` : ''}.`,
          'Every question must be answerable from the sources below alone, in a few lines: a definition asked in',
          'their own words, why a step holds, a small example worked, a common mistake spotted. No trivia, no',
          'multiple choice. Mix them: at least one asks for understanding, not recall. "answer_key" is a short model',
          'answer from the sources, enough to mark against.',
          `Write the questions and the keys in ${languageOf(input.lang)}. Mathematics in LaTeX between single dollar signs.`,
          MATH_NOTATION,
          '',
          'SOURCES:',
          input.material,
        ].join('\n'),
      },
    ],
    hints: { requires: ['structured'], sensitivity: ['coursework'] },
  };
}

const marked = z.object({
  marks: z
    .array(
      z.object({
        score: z.number().min(0).max(1),
        feedback: z.string().max(500),
      }),
    )
    .max(6),
});

export type Marks = z.infer<typeof marked>;

export interface MarkInput {
  readonly title: string;
  readonly items: readonly { readonly prompt: string; readonly answerKey: string; readonly answer: string }[];
  readonly lang: Lang;
}

/** Mark written answers against their keys: 1 right, 0.5 partly, 0 wrong — with a line on why. */
export function markTask(input: MarkInput): AiTask<Marks> {
  return {
    kind: 'grade_steps',
    schema: marked,
    messages: [
      {
        role: 'user',
        content: [
          `Mark a university student's answers to a short check on "${input.title}". For each question, in order,`,
          'give score 1 if the answer says what the key says (in any words, any correct method), 0.5 if it is partly',
          'right or misses a needed step, 0 if it is wrong, empty or off the point. feedback: one or two sentences —',
          'what was right, and what was missing or wrong. Judge the content and any mathematics, not the spelling.',
          GUIDE_FEEDBACK,
          `Write the feedback in ${languageOf(input.lang)}. Mathematics in LaTeX between single dollar signs.`,
          '',
          ...input.items.flatMap((item, i) => [
            `QUESTION ${i + 1}: ${item.prompt}`,
            `KEY ${i + 1}: ${item.answerKey}`,
            `STUDENT'S ANSWER ${i + 1}: ${item.answer.trim() === '' ? '(left empty)' : item.answer}`,
            '',
          ]),
        ].join('\n'),
      },
    ],
    hints: { requires: ['structured'], sensitivity: ['coursework'] },
  };
}

/** The share of marks earned, 0..100, a missing mark counting as 0. */
export function scoreOf(marks: Marks, questions: number): number {
  if (questions <= 0) return 0;
  const sum = marks.marks.slice(0, questions).reduce((a, m) => a + (m.score >= 0.75 ? 1 : m.score >= 0.25 ? 0.5 : 0), 0);
  return Math.round((sum / questions) * 100);
}
