/**
 * Weekly topics from the student's own notes, for a course whose catalogue gives none.
 *
 * Some courses publish no weekly plan (many electives have none), and without topics ATLAS can measure
 * nothing: no mastery, no Lessons, no study. The class notes are the plan there. So the notes of
 * each class day are read and a topic is proposed for that week — named from the notes, by a model
 * when one is available (lecturers' names scrubbed first) and from the notes' first heading when
 * not. Nothing is added until the student says so (§16): they see each proposal, can rename it, and
 * add the ones they want. Notes already filed under the course are then placed on those weeks.
 */

import { z } from 'zod';
import { ok, err, isErr, atlasError, toCalendarDate, instant, type Result, type AtlasError, type AiTask } from '@atlas/contracts';
import { systemContext } from '@atlas/store';
import type { AtlasApp } from './app.ts';
import { documentText } from './intake.ts';
import { termWeekOf } from './pace.ts';
import { addTopic, listTopics } from './setup.ts';
import { nameScrubber } from './prediction.ts';

export interface NotesTopicProposal {
  readonly weekNo: number | null;
  /** The class day the notes were taken on. */
  readonly date: string;
  readonly title: string;
  /** A line from the notes, so the proposal can be judged against them. */
  readonly from: string;
  readonly photos: number;
  /** Whether a model named it (true) or the notes' first heading did (false). */
  readonly named: boolean;
}

export interface NotesTopicsView {
  readonly courseId: string;
  readonly proposals: readonly NotesTopicProposal[];
  /** Weeks the course already has a topic for — not proposed again. */
  readonly existingWeeks: readonly number[];
  readonly line: string;
}

/**
 * A heading-like line: what a lecturer writes at the top of a board. Short, not a sentence, not a
 * date, not just symbols.
 */
export function headingOf(text: string): string | null {
  for (const raw of text.split(/\r?\n/).slice(0, 25)) {
    const line = raw.replace(/\s+/g, ' ').trim().replace(/^[#*\-•\d.)\s]+(?=[A-Za-zÇĞİÖŞÜçğıöşü])/, '');
    if (line.length < 4 || line.length > 80) continue;
    if (/\d{1,2}[./-]\d{1,2}[./-]\d{2,4}/.test(line)) continue;
    if ((line.match(/[A-Za-zÇĞİÖŞÜçğıöşü]/g) ?? []).length < line.length * 0.6) continue;
    if (/[.!?]$/.test(line) && line.split(' ').length > 6) continue;
    return line.replace(/[:;,.]+$/, '');
  }
  return null;
}

const titleSchema = z.object({ title: z.string().min(3).max(90) });

export async function proposeTopicsFromNotes(app: AtlasApp, courseId: string): Promise<Result<NotesTopicsView, AtlasError>> {
  const course = app.store.repo('course').findById(courseId);
  if (!course) return err(atlasError('not_found', 'no such course'));
  const zone = app.clock.timeZone();
  const existingWeeks = [...new Set(listTopics(app, courseId).map((t) => t.weekNo).filter((w): w is number => w !== null))].sort((a, b) => a - b);

  const captures = app.store.db.all<{ document_id: string; captured_at: string | null; created_at: string }>(
    `SELECT document_id, captured_at, created_at FROM capture
      WHERE deleted_at IS NULL AND course_id = ? AND state IN ('sorted', 'needs_you')
   ORDER BY COALESCE(captured_at, created_at)`,
    [courseId],
  );
  const byDay = new Map<string, string[]>();
  for (const c of captures) {
    const date = toCalendarDate(instant(c.captured_at ?? c.created_at), zone);
    const list = byDay.get(date) ?? [];
    list.push(c.document_id);
    byDay.set(date, list);
  }

  const scrub = nameScrubber(app, courseId);
  const proposals: NotesTopicProposal[] = [];
  for (const [date, documents] of byDay) {
    const weekNo = termWeekOf(app, date as never);
    if (weekNo !== null && existingWeeks.includes(weekNo)) continue;
    const text = documents.map((d) => documentText(app, d).slice(0, 2500)).join('\n').trim();
    if (text.length < 20) continue;
    const heading = headingOf(text);

    const task: AiTask<z.infer<typeof titleSchema>> = {
      kind: 'summarise_source',
      schema: titleSchema,
      messages: [
        {
          role: 'user',
          content: [
            `These are a student's notes from one class of the course "${String(course.title)}".`,
            'Name the topic of this class the way a syllabus would: a short title (at most ten words), in',
            'the language of the notes. Return { title }.',
            '',
            scrub(text).slice(0, 5000),
          ].join('\n'),
        },
      ],
      hints: { requires: ['structured'], sensitivity: ['coursework'] },
    };
    const named = await app.ai.run(task);
    const title = isErr(named) ? heading : named.value.data.title.trim();
    if (!title) continue;
    proposals.push({
      weekNo,
      date,
      title: title.slice(0, 90),
      from: (heading ?? text.split(/\r?\n/).find((l) => l.trim().length > 3) ?? '').trim().slice(0, 120),
      photos: documents.length,
      named: !isErr(named),
    });
  }

  // One topic per week: two class days in the same week are one week's topic, the first named.
  const perWeek = new Map<string, NotesTopicProposal>();
  for (const p of proposals) {
    const key = p.weekNo === null ? `d:${p.date}` : `w:${p.weekNo}`;
    if (!perWeek.has(key)) perWeek.set(key, p);
  }
  const out = [...perWeek.values()];
  return ok({
    courseId,
    proposals: out,
    existingWeeks,
    line:
      captures.length === 0
        ? 'No notes are filed under this course yet. Snap or drop them in, and they can name the weeks.'
        : out.length === 0
          ? 'Every week the notes cover already has a topic.'
          : `${out.length} week${out.length === 1 ? '' : 's'} named from your notes — check them and add the ones you want.`,
  });
}

export const adoptNotesTopicsInput = z.object({
  courseId: z.string().regex(/^[0-9a-fA-F-]{36}$/),
  topics: z
    .array(z.object({ weekNo: z.number().int().min(1).max(30).nullable(), title: z.string().trim().min(3).max(200) }))
    .min(1)
    .max(30),
});

/** Add the topics the student chose, and place the course's unplaced notes on their weeks. */
export function adoptNotesTopics(app: AtlasApp, input: unknown): Result<{ added: number; placed: number }, AtlasError> {
  const parsed = adoptNotesTopicsInput.safeParse(input);
  if (!parsed.success) return err(atlasError('validation_failed', 'those are not topics'));
  const { courseId, topics } = parsed.data;
  if (!app.store.repo('course').findById(courseId)) return err(atlasError('not_found', 'no such course'));

  const taken = new Set(listTopics(app, courseId).map((t) => `${t.weekNo ?? ''}|${t.title.toLowerCase()}`));
  let added = 0;
  for (const t of topics) {
    if (taken.has(`${t.weekNo ?? ''}|${t.title.toLowerCase()}`)) continue;
    const made = addTopic(app, courseId, { title: t.title, weekNo: t.weekNo } as never);
    if (isErr(made)) return made;
    added++;
  }

  // Notes with no topic, on a week that now has one, go under it.
  const zone = app.clock.timeZone();
  const byWeek = new Map(listTopics(app, courseId).filter((t) => t.weekNo !== null).map((t) => [t.weekNo!, t.id]));
  let placed = 0;
  for (const c of app.store.db.all<{ id: string; captured_at: string | null; created_at: string }>(
    `SELECT id, captured_at, created_at FROM capture WHERE deleted_at IS NULL AND course_id = ? AND topic_id IS NULL`,
    [courseId],
  )) {
    const week = termWeekOf(app, toCalendarDate(instant(c.captured_at ?? c.created_at), zone));
    const topicId = week === null ? undefined : byWeek.get(week);
    if (!topicId) continue;
    app.store.repo('capture').update(systemContext(app.now), c.id, { topic_id: topicId } as never);
    placed++;
  }
  return ok({ added, placed });
}
