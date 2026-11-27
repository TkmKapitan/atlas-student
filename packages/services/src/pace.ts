/**
 * Where each class actually is — not where the catalogue says it should be.
 *
 * Three positions, and the gap between them is the point:
 *
 *   - **the calendar** — week 3 of term;
 *   - **the catalogue** — what week 3 is supposed to teach;
 *   - **the class** — what the board said on the last day the student photographed it, carried
 *     forward one syllabus week per teaching week since then.
 *
 * The third is the one a student needs. A lecturer two weeks behind the information package is
 * normal, and preparing for the catalogue's week 3 when the class is still on week 1 is preparing
 * for the wrong lecture. So the next class's topic is predicted from the class's own pace, and the
 * answer says which evidence it used — the notes, or (with no notes yet) the catalogue alone.
 */

import { z } from 'zod';
import {
  ok,
  err,
  isErr,
  atlasError,
  instant,
  addDays,
  toCalendarDate,
  type Result,
  type AtlasError,
  type CalendarDate,
  type IsoInstant,
} from '@atlas/contracts';
import { studentContext } from '@atlas/store';
import type { AtlasApp } from './app.ts';
import { activeTerm, listTopics } from './setup.ts';
import { commitmentsOn } from './travel.ts';
import { num } from './util.ts';

export interface PaceTopic {
  readonly id: string;
  readonly nodeId: string | null;
  readonly title: string;
  readonly weekNo: number | null;
}

export interface CoursePace {
  readonly courseId: string;
  readonly code: string | null;
  readonly title: string;
  /** Teaching week of term today, or null outside the term. */
  readonly calendarWeek: number | null;
  /** What the catalogue plans for this week. */
  readonly catalogueTopic: PaceTopic | null;
  /** The latest syllabus week the class notes reached, and when those notes were taken. */
  readonly notesTopic: PaceTopic | null;
  readonly lastNotesAt: string | null;
  /** Where the class most likely is now: the notes carried forward, or the catalogue without them. */
  readonly classWeek: number | null;
  /** Calendar week minus class week: positive means the class runs behind the catalogue. */
  readonly behindBy: number | null;
  readonly nextClass: { readonly startsAt: string; readonly title: string; readonly location: string | null } | null;
  readonly nextTopic: (PaceTopic & { readonly why: string }) | null;
  /** Whether the student's notes or the catalogue set this course's pace. */
  readonly notesMode: NotesModeView;
  /** One sentence for the screen. */
  readonly line: string;
}

/**
 * Whether a course is followed by the student's notes or by the catalogue.
 *
 * Some courses the student takes no notes in. There the catalogue's weekly plan is the whole
 * truth ATLAS has, and it should be followed exactly — not read as "the class is behind because no
 * notes arrived". Auto decides from whether any class notes for the course were ever filed; the
 * student can say it outright either way.
 */
export interface NotesModeView {
  readonly setting: 'auto' | 'notes' | 'catalogue';
  readonly mode: 'notes' | 'catalogue';
  readonly why: string;
}

export function notesModeOf(app: AtlasApp, courseId: string): NotesModeView {
  const course = app.store.repo('course').findById(courseId);
  const setting = (String(course?.notes_mode ?? 'auto') as NotesModeView['setting']);
  if (setting === 'notes') return { setting, mode: 'notes', why: 'You said you take notes in this course.' };
  if (setting === 'catalogue') {
    return { setting, mode: 'catalogue', why: 'You said you take no notes in this course, so ATLAS follows the catalogue’s weekly plan exactly.' };
  }
  const notes = app.store.db.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM capture WHERE course_id = ? AND state = 'sorted' AND kind = 'notes' AND deleted_at IS NULL`,
    [courseId],
  );
  if ((notes?.n ?? 0) > 0) return { setting, mode: 'notes', why: 'You have filed class notes for this course, so its pace comes from them.' };
  // Notes given as files count too — the lecturer's own, or the student's: the course is taught
  // from them. With no dated photo they cannot say where the class is, so the weeks stay the
  // catalogue's until one arrives.
  const files = app.store.db.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM document WHERE course_id = ? AND role IN ('lecturer_notes', 'student_notes') AND deleted_at IS NULL`,
    [courseId],
  );
  return (files?.n ?? 0) > 0
    ? { setting, mode: 'notes', why: 'You gave notes for this course, so ATLAS works from them; until a dated class photo arrives, its weeks are the catalogue’s.' }
    : { setting, mode: 'catalogue', why: 'No notes from you in this course, so ATLAS follows the catalogue’s weekly plan in everything — the weeks, Test me, the plan and the Possible exam.' };
}

export const notesModeInput = z.object({ mode: z.enum(['auto', 'notes', 'catalogue']) });

export function setNotesMode(app: AtlasApp, courseId: string, raw: unknown): Result<NotesModeView, AtlasError> {
  const parsed = notesModeInput.safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', 'choose auto, notes or catalogue'));
  if (!app.store.repo('course').findById(courseId)) return err(atlasError('not_found', 'no such course'));
  const r = app.store.repo('course').update(studentContext(app.now), courseId, { notes_mode: parsed.data.mode } as never);
  return isErr(r) ? r : ok(notesModeOf(app, courseId));
}

export function termWeekOf(app: AtlasApp, date: CalendarDate): number | null {
  const term = activeTerm(app);
  if (!term) return null;
  const days = Math.floor((Date.parse(date) - Date.parse(term.week1StartsOn)) / 86_400_000);
  if (days < 0 || date > term.endsOn) return null;
  return Math.floor(days / 7) + 1;
}

function nextClassOf(app: AtlasApp, courseId: string): CoursePace['nextClass'] {
  const now = Date.parse(app.now);
  for (let i = 0; i < 21; i++) {
    const date = addDays(app.today, i);
    const found = commitmentsOn(app, date).find(
      (c) => c.kind === 'class' && c.courseId === courseId && Date.parse(c.startsAt) > now,
    );
    if (found) return { startsAt: found.startsAt, title: found.title, location: found.locationLabel };
  }
  return null;
}

/** Where every course's class is, and what its next lecture is most likely to cover. */
export function classPace(app: AtlasApp): CoursePace[] {
  const zone = app.clock.timeZone();
  const calendarWeek = termWeekOf(app, app.today);

  return app.store
    .repo('course')
    .findAll({ orderBy: [{ column: 'code' }, { column: 'title' }] })
    .filter((c) => num(c.archived) !== 1)
    .map((course): CoursePace => {
      const courseId = String(course.id);
      const topics: PaceTopic[] = listTopics(app, courseId).map((t) => ({
        id: t.id,
        nodeId: t.nodeId,
        title: t.title,
        weekNo: t.weekNo,
      }));
      const byWeek = (w: number | null): PaceTopic | null =>
        w === null ? null : topics.find((t) => t.weekNo === w) ?? null;
      const maxWeek = Math.max(0, ...topics.map((t) => t.weekNo ?? 0));

      // The furthest syllabus week the class notes reached, from photos filed under a topic.
      const latest = app.store.db.get<{ week_no: number; topic_id: string; captured_at: string | null; created_at: string }>(
        `SELECT t.week_no, c.topic_id, c.captured_at, c.created_at
           FROM capture c JOIN syllabus_topic t ON t.id = c.topic_id
          WHERE c.course_id = ? AND c.state = 'sorted' AND c.deleted_at IS NULL AND t.week_no IS NOT NULL
          ORDER BY t.week_no DESC, c.created_at DESC LIMIT 1`,
        [courseId],
      );
      // A course the student takes no notes in follows the catalogue exactly: a stray photo of an
      // announcement filed under week 1 must not hold the class at week 1 for the rest of term.
      const notesMode = notesModeOf(app, courseId);
      const byNotes = notesMode.mode === 'notes';
      const notesTopic = latest && byNotes ? byWeek(Number(latest.week_no)) : null;
      const lastNotesAt = latest && byNotes ? String(latest.captured_at ?? latest.created_at) : null;

      // Carry the class forward one syllabus week per teaching week since those notes.
      const notesTakenWeek = lastNotesAt ? termWeekOf(app, toCalendarDate(lastNotesAt as IsoInstant, zone)) : null;
      const positionAt = (week: number | null): number | null => {
        if (week === null) return null;
        if (notesTopic?.weekNo != null && notesTakenWeek !== null) {
          return Math.min(maxWeek || 14, Math.max(notesTopic.weekNo, notesTopic.weekNo + (week - notesTakenWeek)));
        }
        return week;
      };

      const classWeek = positionAt(calendarWeek);
      const nextClass = nextClassOf(app, courseId);
      const nextWeek = nextClass ? termWeekOf(app, toCalendarDate(instant(nextClass.startsAt), zone)) : null;
      const predictedWeek = positionAt(nextWeek);
      const predicted = byWeek(predictedWeek);

      const nextTopic = predicted
        ? {
            ...predicted,
            why:
              notesTopic && notesTopic.weekNo !== null
                ? predicted.weekNo === notesTopic.weekNo
                  ? `Your latest class notes are on week ${notesTopic.weekNo}'s topic, and the next class is in the same teaching week — it most likely continues it.`
                  : `Your latest class notes reached week ${notesTopic.weekNo}; at the class's own pace the next lecture moves on to week ${predicted.weekNo}.`
                : notesMode.mode !== 'catalogue'
                  ? `No class notes yet, so this is the catalogue's plan for the week of the next class (week ${predicted.weekNo}).`
                  : `You take no notes in this course, so ATLAS follows the catalogue: this is its plan for the week of the next class (week ${predicted.weekNo}).`,
          }
        : null;

      const behindBy = calendarWeek !== null && classWeek !== null ? calendarWeek - classWeek : null;
      const catalogueTopic = byWeek(calendarWeek);
      const parts: string[] = [];
      if (calendarWeek === null) parts.push('Outside the term.');
      else {
        parts.push(`Week ${calendarWeek} of term`);
        if (catalogueTopic) parts.push(`the catalogue plans “${short(catalogueTopic.title)}”`);
        if (notesTopic) {
          parts.push(`your class notes reach week ${notesTopic.weekNo} (“${short(notesTopic.title)}”)`);
          if (behindBy !== null && behindBy >= 1) parts.push(`so the class runs about ${behindBy} week${behindBy === 1 ? '' : 's'} behind the catalogue`);
          else if (behindBy !== null && behindBy <= -1) parts.push('so the class is ahead of the catalogue');
          else parts.push('so the class is on the catalogue’s pace');
        } else if (topics.length === 0) {
          parts.push('the catalogue gives no weekly plan for this course');
        } else if (notesMode.mode === 'catalogue') {
          parts.push('you take no notes here, so ATLAS follows the catalogue');
        } else {
          parts.push('no class notes filed yet, so ATLAS follows the catalogue');
        }
      }

      return {
        courseId,
        code: course.code ? String(course.code) : null,
        title: String(course.title),
        calendarWeek,
        catalogueTopic,
        notesTopic,
        lastNotesAt,
        classWeek,
        behindBy,
        nextClass,
        nextTopic,
        notesMode,
        line: `${parts.join(' · ')}.`.replace('..', '.'),
      };
    });
}

const short = (title: string): string => {
  const head = title.split(/[:.]/)[0] ?? title;
  return head.length > 60 ? `${head.slice(0, 57)}…` : head;
};
