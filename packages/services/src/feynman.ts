/**
 * Teaching it back — the Feynman technique, with the connected AI as the listener.
 *
 * "If you cannot explain something simply, you do not understand it well enough." The student
 * picks a topic the class has reached, explains it as if to a child who knows nothing of it, and
 * the AI listens twice over: as that child, asking the plain questions a real child would ask where
 * the explanation went too fast or hid behind a word; and as a careful tutor holding the student's
 * own sources, who marks where the explanation stumbled, skipped a step or said something wrong,
 * and points back to the part of the sources to reread — only that part. Then it asks for the next
 * round: simpler, with an everyday comparison the student finds themself. It never writes the
 * explanation for them; the gaps are the lesson.
 *
 * The sources are the topic's own material (notes, photos, the student's notes), names scrubbed as
 * everywhere else; with none filed yet the AI still listens, and says so.
 */

import { z } from 'zod';
import { ok, err, isErr, atlasError, type Result, type AtlasError, type AiTask } from '@atlas/contracts';
import type { AtlasApp } from './app.ts';
import { reachedTopics, topicMaterial } from './card-harvest.ts';
import { nameScrubber } from './prediction.ts';
import { MATH_NOTATION } from './notation.ts';

export const MAX_EXPLANATION_CHARS = 6000;
const MAX_SOURCE_CHARS = 12_000;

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

export type FeynmanVerdict = z.infer<typeof listening>['verdict'];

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

export interface FeynmanTopic {
  readonly nodeId: string;
  readonly title: string;
  readonly course: string;
  readonly weekNo: number | null;
}

/** The topics the class has reached, the current week first: what there is to teach back. */
export function feynmanTopics(app: AtlasApp): FeynmanTopic[] {
  return reachedTopics(app)
    .sort((a, b) => (b.weekNo ?? 0) - (a.weekNo ?? 0))
    .map((t) => ({ nodeId: t.nodeId, title: t.title, course: t.course, weekNo: t.weekNo }));
}

const input = z.object({
  nodeId: z.string().min(1).max(100),
  explanation: z.string().min(1).max(MAX_EXPLANATION_CHARS),
  previous: z.string().max(MAX_EXPLANATION_CHARS).optional(),
  lang: z.enum(['en', 'tr']),
});

/** The first of each item, by its words (case and spacing aside). */
function once<T>(items: readonly T[], words: (item: T) => string): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = words(item).toLocaleLowerCase('tr').replace(/\s+/g, ' ').trim();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export async function teachBack(app: AtlasApp, raw: unknown): Promise<Result<FeynmanFeedback, AtlasError>> {
  const parsed = input.safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', `write an explanation of up to ${MAX_EXPLANATION_CHARS} characters for a topic`));
  const { nodeId, explanation, previous, lang } = parsed.data;
  if (explanation.trim().length < 40) return err(atlasError('validation_failed', 'explain it in a few sentences first — a child needs more than a line'));

  const topic = reachedTopics(app).find((t) => t.nodeId === nodeId);
  const material = topicMaterial(app, nodeId, MAX_SOURCE_CHARS);
  const title = material?.topic.title ?? topic?.title;
  if (!title) return err(atlasError('not_found', 'no such topic'));
  const courseId = material?.topic.courseId ?? topic?.courseId ?? null;
  const course = material?.topic.course ?? topic?.course ?? null;
  const scrub = courseId ? nameScrubber(app, courseId) : (s: string) => s;
  const language = lang === 'tr' ? 'Turkish' : 'English';

  const task: AiTask<z.infer<typeof listening>> = {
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
          `Write every field in ${language}${lang === 'tr' ? ', speaking to the student informally (sen, never siz)' : ''}. Each spot once: never repeat a question or a gap. Mathematics in LaTeX between single dollar signs.`,
          MATH_NOTATION,
          '',
          material ? 'SOURCES (the student\'s own material for this topic):' : 'No sources are filed for this topic yet: judge by what is generally taught, and say so in "reread".',
          material ? material.text : '',
          '',
          ...(previous ? ['PREVIOUS ATTEMPT:', scrub(previous), ''] : []),
          'THE STUDENT\'S EXPLANATION:',
          scrub(explanation),
        ]
          .filter((line) => line !== '')
          .join('\n'),
      },
    ],
    hints: { requires: ['structured'], sensitivity: ['coursework'] },
  };

  const answered = await app.ai.run(task);
  if (isErr(answered)) return answered;
  const d = answered.value.data;
  return ok({
    topic: title,
    course,
    sourced: material !== null,
    childQuestions: once(d.child_questions.map((q) => q.trim()).filter((q) => q.length > 0), (q) => q),
    // A small model repeats itself: the same spot once, and no more than five to work on.
    gaps: once(d.gaps.filter((g) => g.what.trim().length > 0), (g) => g.what).slice(0, 5),
    simplify: d.simplify.map((s) => s.trim()).filter((s) => s.length > 0),
    verdict: d.verdict,
    encouragement: d.encouragement.trim(),
  });
}
