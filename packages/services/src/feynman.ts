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
import { ok, err, isErr, atlasError, type Result, type AtlasError } from '@atlas/contracts';
import type { AtlasApp } from './app.ts';
import { reachedTopics, topicMaterial } from './card-harvest.ts';
import { nameScrubber } from './prediction.ts';
import { MAX_EXPLANATION_CHARS, feynmanTask, tidyFeynman, type FeynmanFeedback } from './away-tasks.ts';

// The prompt itself lives in away-tasks.ts, so the phone teaching back on its own asks the same.
export { MAX_EXPLANATION_CHARS, type FeynmanFeedback, type FeynmanVerdict } from './away-tasks.ts';
const MAX_SOURCE_CHARS = 12_000;

export interface FeynmanTopic {
  readonly nodeId: string;
  readonly title: string;
  readonly course: string;
  readonly weekNo: number | null;
}

/** The topics the class has reached, the current week first: what there is to teach back. */
export function feynmanTopics(app: AtlasApp, courseId: string | null = null): FeynmanTopic[] {
  return reachedTopics(app)
    .filter((t) => courseId === null || t.courseId === courseId)
    .sort((a, b) => (b.weekNo ?? 0) - (a.weekNo ?? 0))
    .map((t) => ({ nodeId: t.nodeId, title: t.title, course: t.course, weekNo: t.weekNo }));
}

const input = z.object({
  nodeId: z.string().min(1).max(100),
  explanation: z.string().min(1).max(MAX_EXPLANATION_CHARS),
  previous: z.string().max(MAX_EXPLANATION_CHARS).optional(),
  lang: z.enum(['en', 'tr']),
});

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

  const answered = await app.ai.run(
    feynmanTask({ title, course, material: material ? material.text : null, explanation: scrub(explanation), previous: previous ? scrub(previous) : undefined, lang }),
  );
  if (isErr(answered)) return answered;
  return ok(tidyFeynman(answered.value.data, title, course, material !== null));
}
