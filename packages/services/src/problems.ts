/**
 * Stuck on a problem: photograph it or type it, and ATLAS finds where it belongs and helps — one
 * hint at a time.
 *
 * Some exam-prep apps send a photo to a teacher and a video comes back. ATLAS has no teacher,
 * but it has the student's own course: so the problem is read (on this computer — a photo may hold
 * a name), matched to the course and the week it belongs to, and answered with what the student
 * already has for that week — the lesson video, the book's section and its exercises like it —
 * plus hints written for this problem, shown one at a time, and the full solution only when asked
 * for. A hint first, because the point is to solve it.
 */

import { z } from 'zod';
import { ok, err, isErr, atlasError, type Result, type AtlasError, type AiTask } from '@atlas/contracts';
import { studentContext } from '@atlas/store';
import { transcribePages } from '@atlas/ingestion';
import { matchTopic, courseDomain } from '@atlas/kernel';
import type { AtlasApp } from './app.ts';
import { listTopics } from './setup.ts';
import { classPace } from './pace.ts';
import { nameScrubber } from './prediction.ts';
import { lecturerWay, lecturerWayLines } from './lecturer-style.ts';
import { lessonsView } from './lessons.ts';
import { num, parseJson } from './util.ts';
import { MATH_NOTATION } from './notation.ts';

export interface ProblemView {
  readonly id: string;
  readonly text: string;
  readonly course: { id: string; title: string } | null;
  readonly topic: { id: string; title: string; weekNo: number | null; nodeId: string | null } | null;
  readonly method: string | null;
  readonly hints: readonly string[];
  readonly hintsLeft: number;
  readonly solution: string | null;
  readonly lesson: { title: string; url: string; channel: string } | null;
  readonly exercises: readonly { label: string | null; page: number | null }[];
  readonly note: string | null;
}

const helpSchema = z.object({
  method: z.string().min(2).max(120),
  hints: z.array(z.string().min(3).max(600)).min(1).max(4),
  solution: z.string().min(10).max(4000),
});

/** Where a problem belongs: the course and week whose words it uses most. */
function locate(app: AtlasApp, text: string): { courseId: string; courseTitle: string; topicId: string; title: string; weekNo: number | null; nodeId: string | null } | null {
  let best: { courseId: string; courseTitle: string; topicId: string; title: string; weekNo: number | null; nodeId: string | null; score: number } | null = null;
  for (const p of classPace(app)) {
    if (!courseDomain(p.title, p.code)) continue;
    const topics = listTopics(app, p.courseId);
    const match = matchTopic(text, topics.map((t) => ({ id: t.id, title: t.title, weekNo: t.weekNo })));
    if (!match) continue;
    const topic = topics.find((t) => t.id === match.topicId)!;
    if (!best || match.score > best.score) {
      best = { courseId: p.courseId, courseTitle: p.title, topicId: topic.id, title: topic.title, weekNo: topic.weekNo, nodeId: topic.nodeId, score: match.score };
    }
  }
  return best;
}

export const problemTextInput = z.object({ text: z.string().trim().min(5).max(4000) });

/** A typed problem. */
export async function problemFromText(app: AtlasApp, input: unknown): Promise<Result<ProblemView, AtlasError>> {
  const parsed = problemTextInput.safeParse(input);
  if (!parsed.success) return err(atlasError('validation_failed', 'type the problem'));
  return solveFrom(app, parsed.data.text, null);
}

/** A photographed problem, read on this computer first. */
export async function problemFromPhoto(app: AtlasApp, data: Uint8Array): Promise<Result<ProblemView, AtlasError>> {
  if (data.byteLength < 100 || data.byteLength > 15 * 1024 * 1024) return err(atlasError('validation_failed', 'that is not a photo of a problem'));
  const isJpeg = data[0] === 0xff && data[1] === 0xd8;
  const isPng = data[0] === 0x89 && data[1] === 0x50;
  if (!isJpeg && !isPng) return err(atlasError('validation_failed', 'send a JPEG or PNG photo'));
  const pages = await transcribePages(app.ai, { data, pageNumbers: [1], isPdf: false });
  if (isErr(pages)) return pages;
  const text = pages.value.map((p) => p.text ?? '').join('\n').trim();
  if (text.length < 5) {
    // A reader that never answered is not a photo with nothing in it: say which it was.
    const notes = pages.value.flatMap((p) => p.notes).join(' ');
    if (/timed? ?out|timeout|not respond|unavailable|could not be read:/i.test(notes) && !pages.value.some((p) => p.model)) {
      return err(
        atlasError(
          'provider_unavailable',
          'the photo reader on this computer did not answer in time — if a game or another heavy program is using the ' +
            'graphics card, close it and try again, or type the problem',
        ),
      );
    }
    return err(atlasError('validation_failed', 'nothing readable in that photo — try a sharper one, or type it'));
  }
  return solveFrom(app, text, 'Read from your photo — check it is right before trusting the hints.');
}

async function solveFrom(app: AtlasApp, text: string, note: string | null): Promise<Result<ProblemView, AtlasError>> {
  const where = locate(app, text);
  const scrub = where ? nameScrubber(app, where.courseId) : (t: string) => t;
  const way = where ? lecturerWay(app, where.courseId, { label: where.title }) : null;
  const task: AiTask<z.infer<typeof helpSchema>> = {
    kind: 'explain_concept',
    schema: helpSchema,
    messages: [
      {
        role: 'user',
        content: [
          where ? `Course: ${where.courseTitle}. Topic: ${where.title}.` : 'A university problem.',
          `Problem:\n${scrub(text)}`,
          '',
          'Help a student who is stuck, without giving it away at first. Return { method (the name of the method',
          'that solves it), hints (two to four hints, each revealing a little more, the first only pointing the way),',
          'solution (the full worked solution, step by step) }. Write in the language of the problem.',
          MATH_NOTATION,
          ...lecturerWayLines(way),
        ].join('\n'),
      },
    ],
    hints: { requires: ['structured'], sensitivity: ['coursework'] },
  };
  const helped = await app.ai.run(task);

  const made = app.store.repo('problem_snap').insert(studentContext(app.now), {
    course_id: where?.courseId ?? null,
    topic_id: where?.topicId ?? null,
    text: text.slice(0, 4000),
    hints_json: JSON.stringify(isErr(helped) ? [] : helped.value.data.hints),
    hints_shown: 0,
    solution: isErr(helped) ? null : helped.value.data.solution,
    model: isErr(helped) ? null : `${helped.value.report.route.model}|${helped.value.data.method}`,
  } as never);
  if (isErr(made)) return made;
  const followed = way ? `Hints and the solution follow the lecturer's own notes (${way.from}).` : null;
  return ok(
    view(
      app,
      made.value as Record<string, unknown>,
      isErr(helped) ? 'No model could write hints right now — the lesson and the book are still here.' : [note, followed].filter(Boolean).join(' ') || null,
    ),
  );
}

function view(app: AtlasApp, row: Record<string, unknown>, note: string | null = null): ProblemView {
  const hints = parseJson<string[]>(String(row.hints_json ?? '[]'), []);
  const shown = Math.min(hints.length, num(row.hints_shown));
  const course = row.course_id ? app.store.repo('course').findById(String(row.course_id)) : undefined;
  const topicRow = row.topic_id ? app.store.repo('syllabus_topic').findById(String(row.topic_id)) : undefined;
  const topic = topicRow ? listTopics(app, String(topicRow.course_id)).find((t) => t.id === String(topicRow.id)) : undefined;
  const lesson = topic
    ? lessonsView(app).courses.find((c) => c.courseId === String(topicRow!.course_id))?.topics.find((t) => t.topicId === topic.id)?.teachers[0]?.videos[0]
    : undefined;
  const exercises = topic
    ? app.store.db.all<{ label: string | null; page_no: number | null }>(
        `SELECT label, page_no FROM book_exercise WHERE deleted_at IS NULL AND topic_id = ? ORDER BY page_no LIMIT 5`,
        [topic.id],
      )
    : [];
  const model = row.model === null || row.model === undefined ? null : String(row.model);
  return {
    id: String(row.id),
    text: String(row.text),
    course: course ? { id: String(course.id), title: String(course.title) } : null,
    topic: topic ? { id: topic.id, title: (topic.title.split(/[:.]/)[0] ?? topic.title).trim(), weekNo: topic.weekNo, nodeId: topic.nodeId } : null,
    method: model?.split('|')[1] ?? null,
    hints: hints.slice(0, shown),
    hintsLeft: hints.length - shown,
    solution: num(row.solution_shown) === 1 ? (row.solution === null ? null : String(row.solution)) : null,
    lesson: lesson ? { title: lesson.title, url: lesson.url, channel: lesson.channel } : null,
    exercises: exercises.map((e) => ({ label: e.label, page: e.page_no })),
    note,
  };
}

export const problemIdInput = z.object({ id: z.string().regex(/^[0-9a-fA-F-]{36}$/) });

/** The next hint. */
export function problemHint(app: AtlasApp, input: unknown): Result<ProblemView, AtlasError> {
  const parsed = problemIdInput.safeParse(input);
  if (!parsed.success) return err(atlasError('validation_failed', 'which problem?'));
  const row = app.store.repo('problem_snap').findById(parsed.data.id);
  if (!row) return err(atlasError('not_found', 'no such problem'));
  const total = parseJson<string[]>(String(row.hints_json ?? '[]'), []).length;
  app.store.repo('problem_snap').update(studentContext(app.now), String(row.id), { hints_shown: Math.min(total, num(row.hints_shown) + 1) } as never);
  return ok(view(app, app.store.repo('problem_snap').findById(parsed.data.id) as Record<string, unknown>));
}

/** The full solution, when asked for. */
export function problemSolution(app: AtlasApp, input: unknown): Result<ProblemView, AtlasError> {
  const parsed = problemIdInput.safeParse(input);
  if (!parsed.success) return err(atlasError('validation_failed', 'which problem?'));
  const row = app.store.repo('problem_snap').findById(parsed.data.id);
  if (!row) return err(atlasError('not_found', 'no such problem'));
  app.store.repo('problem_snap').update(studentContext(app.now), String(row.id), { solution_shown: 1 } as never);
  return ok(view(app, app.store.repo('problem_snap').findById(parsed.data.id) as Record<string, unknown>));
}

/** The problems so far, latest first. */
export function recentProblems(app: AtlasApp): ProblemView[] {
  return app.store.db
    .all<Record<string, unknown>>(`SELECT * FROM problem_snap WHERE deleted_at IS NULL ORDER BY created_at DESC LIMIT 10`)
    .map((row) => view(app, row));
}
