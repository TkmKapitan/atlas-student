/**
 * The blank page.
 *
 * A day or more after a topic was read, the student writes down what they remember of it — the
 * definitions, the statements, how the method goes — with the notes closed. Then the page is
 * compared with what the pages they read actually say: the ideas that are there, the ones that are
 * half there, the ones missing, and anything stated wrongly.
 *
 * Rereading feels like knowing and shows no gaps; a blank page shows exactly the gaps, and filling
 * it is itself the practice. It needs no question bank, so it works for a topic nothing has been
 * asked about yet — and it can be written on a phone on a bus, and marked when the phone is home.
 *
 * The page is marked against the reading's own words where the file has a text layer, by the same
 * road as an answer: the question of whose page it is never leaves, and lecturers' names are taken
 * out of the reference first.
 */

import { z } from 'zod';
import { ok, err, isErr, atlasError, epochMs, type Result, type AtlasError, type AiTask } from '@atlas/contracts';
import { studentContext, systemContext } from '@atlas/store';
import type { AtlasApp } from './app.ts';
import { listTopics } from './setup.ts';
import { readingTextOf } from './study.ts';
import { nameScrubber } from './prediction.ts';
import { MATH_NOTATION } from './notation.ts';
import { replyIn } from './student-language.ts';
import { num, parseJson } from './util.ts';

const DAY_MS = 86_400_000;
/** A page is worth writing once the reading is no longer in short-term memory. */
const REST_MS = 20 * 60 * 60 * 1000;
/** A topic recalled well is not asked again for this long. */
const QUIET_DAYS = 5;
const GOOD = 70;

export interface RecallIdea {
  readonly idea: string;
  readonly state: 'have' | 'partly' | 'missing';
}

export interface RecallEntry {
  readonly id: string;
  readonly nodeId: string;
  readonly topic: string;
  readonly course: string | null;
  readonly written: string;
  readonly writtenAt: string;
  /** Null until it has been marked. */
  readonly coveredPct: number | null;
  readonly ideas: readonly RecallIdea[];
  readonly wrong: readonly string[];
  /** False when no reading with words was found and the marker went by the topic alone. */
  readonly grounded: boolean;
  readonly marked: boolean;
}

export interface RecallTopic {
  readonly nodeId: string;
  readonly title: string;
  readonly courseId: string;
  readonly course: string;
  readonly weekNo: number | null;
  /** Days since it was last worked on. */
  readonly daysSince: number;
  readonly lastRecallAt: string | null;
  readonly lastCoveredPct: number | null;
}

export interface RecallView {
  /** Topics worth a blank page now, the longest-rested first. */
  readonly topics: readonly RecallTopic[];
  readonly recent: readonly RecallEntry[];
}

function entryOf(app: AtlasApp, row: Record<string, unknown>): RecallEntry {
  const node = app.store.repo('kg_node').findById(String(row.node_id));
  const course = row.course_id ? app.store.repo('course').findById(String(row.course_id)) : null;
  const feedback = parseJson<{ ideas?: RecallIdea[]; wrong?: string[]; grounded?: boolean }>(
    typeof row.feedback_json === 'string' ? row.feedback_json : null,
    {},
  );
  return {
    id: String(row.id),
    nodeId: String(row.node_id),
    topic: node ? String(node.label) : 'unknown',
    course: course ? String(course.code ?? course.title) : null,
    written: String(row.written),
    writtenAt: String(row.written_at),
    coveredPct: row.covered_pct === null || row.covered_pct === undefined ? null : Math.round(num(row.covered_pct)),
    ideas: Array.isArray(feedback.ideas) ? feedback.ideas : [],
    wrong: Array.isArray(feedback.wrong) ? feedback.wrong : [],
    grounded: feedback.grounded !== false,
    marked: row.marked_by !== null && row.marked_by !== undefined,
  };
}

export function recallView(app: AtlasApp): RecallView {
  const now = epochMs(app.now);
  const rows = app.store.repo('recall').findAll({ orderBy: { column: 'written_at' } });
  const last = new Map<string, Record<string, unknown>>();
  for (const row of rows) last.set(String(row.node_id), row);

  // When each topic was last worked on: a reading, a check, an answer.
  const touched = new Map<string, number>();
  const touch = (nodeId: unknown, at: unknown): void => {
    const t = Date.parse(String(at ?? ''));
    if (!Number.isFinite(t)) return;
    const key = String(nodeId);
    if (t > (touched.get(key) ?? 0)) touched.set(key, t);
  };
  for (const s of app.store.repo('study_session').findAll()) {
    if (String(s.state) !== 'abandoned') touch(s.node_id, s.updated_at);
  }
  for (const g of app.store.repo('study_gate').findAll()) touch(g.node_id, g.updated_at);

  const topics: RecallTopic[] = [];
  for (const course of app.store.repo('course').findAll({ orderBy: [{ column: 'code' }, { column: 'title' }] })) {
    if (num(course.archived) === 1) continue;
    for (const topic of listTopics(app, String(course.id))) {
      if (topic.nodeId === null) continue;
      const nodeId = String(topic.nodeId);
      const at = touched.get(nodeId);
      if (at === undefined || now - at < REST_MS) continue;
      const previous = last.get(nodeId);
      const previousAt = previous ? Date.parse(String(previous.written_at)) : null;
      const previousPct = previous && previous.covered_pct !== null && previous.covered_pct !== undefined ? Math.round(num(previous.covered_pct)) : null;
      // Written well and recently: leave it. Written badly: it comes back the next day.
      if (previousAt !== null) {
        const quiet = previousPct !== null && previousPct >= GOOD ? QUIET_DAYS * DAY_MS : DAY_MS;
        if (now - previousAt < quiet) continue;
      }
      topics.push({
        nodeId,
        title: topic.title,
        courseId: String(course.id),
        course: String(course.code ?? course.title),
        weekNo: topic.weekNo,
        daysSince: Math.floor((now - at) / DAY_MS),
        lastRecallAt: previous ? String(previous.written_at) : null,
        lastCoveredPct: previousPct,
      });
    }
  }
  // Never written first; among those, the longest-rested first. Then the weakest pages.
  topics.sort(
    (a, b) =>
      Number(a.lastRecallAt !== null) - Number(b.lastRecallAt !== null) ||
      (a.lastCoveredPct ?? 0) - (b.lastCoveredPct ?? 0) ||
      b.daysSince - a.daysSince,
  );

  return {
    topics: topics.slice(0, 15),
    recent: rows
      .slice(-12)
      .reverse()
      .map((row) => entryOf(app, row)),
  };
}

export const recallInput = z.object({
  nodeId: z.string().uuid(),
  written: z.string().trim().min(20).max(12_000),
  clientRef: z.string().uuid().optional(),
  writtenAt: z.string().datetime().optional(),
});

/** Keep a page written from memory. Sent twice (a phone's queue), it is kept once. */
export function saveRecall(app: AtlasApp, raw: unknown, device: string | null = null): Result<RecallEntry, AtlasError> {
  const parsed = recallInput.safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', 'a page needs a topic and at least a sentence or two'));
  const input = parsed.data;
  const node = app.store.repo('kg_node').findById(input.nodeId);
  if (!node) return err(atlasError('not_found', 'no such topic'));

  const repo = app.store.repo('recall');
  if (input.clientRef) {
    const twin = repo.findOne({ client_ref: input.clientRef });
    if (twin) return ok(entryOf(app, twin));
  }
  const link = app.store.repo('node_topic_link').findOne({ node_id: input.nodeId });
  const topic = link ? app.store.repo('syllabus_topic').findById(String(link.topic_id)) : null;
  // A phone's clock is believed only when it is in the past and not absurdly so.
  const claimed = input.writtenAt ? Date.parse(input.writtenAt) : NaN;
  const now = epochMs(app.now);
  const writtenAt = Number.isFinite(claimed) && claimed <= now && now - claimed < 30 * DAY_MS ? new Date(claimed).toISOString() : app.now;

  const made = repo.insert(studentContext(app.now), {
    node_id: input.nodeId,
    course_id: topic?.course_id ?? null,
    written: input.written,
    written_at: writtenAt,
    device,
    client_ref: input.clientRef ?? null,
  } as never);
  if (isErr(made)) return made;
  return ok(entryOf(app, made.value));
}

const markSchema = z.object({
  ideas: z
    .array(z.object({ idea: z.string().min(3).max(400), state: z.enum(['have', 'partly', 'missing']) }))
    .min(1)
    .max(10),
  wrong: z.array(z.string().min(3).max(400)).max(5).default([]),
});

/** Compare a page with what the reading says. Left unmarked (and said so) when no model can. */
export async function markRecall(app: AtlasApp, recallId: string): Promise<Result<RecallEntry, AtlasError>> {
  const row = app.store.repo('recall').findById(recallId);
  if (!row) return err(atlasError('not_found', 'no such page'));
  const node = app.store.repo('kg_node').findById(String(row.node_id));
  if (!node) return err(atlasError('not_found', 'the topic is gone'));
  const course = row.course_id ? app.store.repo('course').findById(String(row.course_id)) : null;

  const reading = readingTextOf(app, String(row.node_id));
  const scrub = course ? nameScrubber(app, String(course.id)) : (text: string): string => text;
  const reference = reading ? scrub(reading).slice(0, 14_000) : null;

  const task: AiTask<z.infer<typeof markSchema>> = {
    kind: 'grade_steps',
    schema: markSchema,
    messages: [
      {
        role: 'user',
        content: [
          'A university student closed their notes and wrote down, from memory, everything they remember',
          `about one topic${reference ? ' of the pages below' : ''}. Compare what they wrote with ${reference ? 'the pages' : 'what the topic contains at undergraduate level'}.`,
          '',
          'First decide what the key ideas of the topic are — the definitions, the theorems, laws or principles, the',
          'methods and the conditions under which they apply: at most eight, each one short sentence, most important',
          'first. Then for each say whether the student\'s page has it ("have"), has it incompletely or imprecisely',
          '("partly" — a hypothesis dropped, a definition half right), or does not have it ("missing").',
          'Under "wrong", list anything the student states that is false, each with the correction in a few words.',
          'Judge the content — the ideas, the facts and any mathematics — not the wording: the student writes in plain text, in Turkish or English, and need not',
          'use the same symbols. Do not reward length. Do not invent ideas that are not in the pages.',
          `The key ideas and the corrections are what the student reads: ${replyIn(app)}`,
          '',
          MATH_NOTATION,
          '',
          `Topic: ${String(node.label)}`,
          ...(reference ? ['', 'THE PAGES:', '"""', reference, '"""'] : []),
          '',
          "THE STUDENT'S PAGE:",
          '"""',
          String(row.written).slice(0, 8000),
          '"""',
        ].join('\n'),
      },
    ],
    hints: { requires: ['structured'], sensitivity: ['coursework', 'student_response'] },
  };

  const marked = await app.ai.run(task);
  if (isErr(marked)) return err(atlasError('provider_error', 'No model could read the page just now — it is kept, and can be marked later.'));

  const ideas = marked.value.data.ideas;
  const covered = (ideas.reduce((sum, i) => sum + (i.state === 'have' ? 1 : i.state === 'partly' ? 0.5 : 0), 0) / ideas.length) * 100;
  const updated = app.store.repo('recall').update(systemContext(app.now), recallId, {
    covered_pct: Math.round(covered),
    feedback_json: JSON.stringify({ ideas, wrong: marked.value.data.wrong, grounded: reference !== null }),
    marked_by: 'ai',
  } as never);
  if (isErr(updated)) return updated;
  return ok(entryOf(app, updated.value));
}

/** Pages a phone sent while no model was awake, marked now. Quietly: a failure leaves them waiting. */
export async function markWaitingRecalls(app: AtlasApp, limit = 3): Promise<number> {
  const waiting = app.store
    .repo('recall')
    .findAll({ orderBy: { column: 'written_at' } })
    .filter((r) => r.marked_by === null || r.marked_by === undefined)
    .slice(0, limit);
  let done = 0;
  for (const row of waiting) {
    const result = await markRecall(app, String(row.id));
    if (isErr(result)) break;
    done++;
  }
  return done;
}
