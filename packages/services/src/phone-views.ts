/**
 * The desk's screens, shaped for a phone: the calendar, and where the student stands in each course.
 *
 * The phone's bundle is the day — enough for an alarm and a bus. These are the things a student
 * looks up between classes instead: what is on when this week, and how each course is going. They
 * are read from the same services the desk's screens use, so the phone can never tell a different
 * story; only the shape is smaller, because a phone draws a list, not a grid.
 */

import { z } from 'zod';
import { ok, err, isErr, atlasError, toCalendarDate, type Result, type AtlasError, type IsoInstant } from '@atlas/contracts';
import type { AtlasApp } from './app.ts';
import { calendarRange } from './calendar.ts';
import { classPace } from './pace.ts';
import { listTopics } from './setup.ts';
import { loadMastery } from './learning.ts';
import { readinessFor } from './mission.ts';
import { num } from './util.ts';

export interface PhoneCalendarItem {
  readonly key: string;
  readonly kind: 'class' | 'exam' | 'event';
  readonly title: string;
  /** What fits in a seventh of a phone: the course code for a class or an exam. */
  readonly short: string | null;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly location: string | null;
  readonly online: boolean;
  /** An attendance-exempt class that gives way to something else that day. */
  readonly yieldsTo: string | null;
  readonly optional: boolean;
  /** Set for an event the student made: the only thing the phone may remove. */
  readonly eventId: string | null;
}

export interface PhoneCalendarDay {
  readonly date: string;
  readonly items: readonly PhoneCalendarItem[];
  /** All-day entries: a day off, a holiday. */
  readonly allDay: readonly { readonly eventId: string | null; readonly title: string; readonly kind: string }[];
}

export interface PhoneCalendar {
  readonly from: string;
  readonly today: string;
  readonly days: readonly PhoneCalendarDay[];
}

export const phoneCalendarQuery = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  days: z.coerce.number().int().min(1).max(14).default(7),
});

/** The Monday of the week a date is in: Turkish weeks start on Monday. */
function mondayOf(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  const shift = (d.getUTCDay() + 6) % 7;
  return new Date(d.getTime() - shift * 86_400_000).toISOString().slice(0, 10);
}

export function phoneCalendar(app: AtlasApp, raw: unknown): Result<PhoneCalendar, AtlasError> {
  const parsed = phoneCalendarQuery.safeParse(raw ?? {});
  if (!parsed.success) return err(atlasError('validation_failed', 'that is not a week'));
  const from = parsed.data.from ?? mondayOf(app.today);
  const range = calendarRange(app, { from, days: parsed.data.days });
  if (isErr(range)) return range;
  const zone = app.clock.timeZone();
  const codes = new Map(app.store.repo('course').findAll().map((c) => [String(c.id), c.code ? String(c.code) : null]));

  const days = range.value.days.map((day): PhoneCalendarDay => {
    const items = day.commitments
      .map((c): PhoneCalendarItem => ({
        key: c.id,
        kind: c.kind === 'other' ? 'event' : c.kind,
        title: c.title,
        short: (c as { courseId?: string | null }).courseId ? codes.get(String((c as { courseId?: string | null }).courseId)) ?? null : null,
        startsAt: c.startsAt,
        endsAt: c.endsAt,
        location: c.online ? 'online' : c.locationLabel,
        online: c.online,
        yieldsTo: c.yieldsTo,
        optional: !c.attendanceRequired,
        eventId: c.origin === 'event' ? c.id : null,
      }))
      .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
    const allDay = range.value.events
      .filter((e) => e.allDay)
      .filter((e) => {
        const start = toCalendarDate(e.startsAt as IsoInstant, zone);
        const end = toCalendarDate((e.endsAt ?? e.startsAt) as IsoInstant, zone);
        return start <= day.date && day.date <= end;
      })
      .map((e) => ({ eventId: e.id, title: e.title, kind: e.kind }));
    return { date: day.date, items, allDay };
  });

  return ok({ from: range.value.from, today: app.today, days });
}

export interface PhoneCourse {
  readonly id: string;
  readonly code: string | null;
  readonly title: string;
  readonly attendanceRequired: boolean;
  readonly followsCatalogue: boolean;
  /** "Week 3 of term · … · the class runs about 1 week behind the catalogue." */
  readonly paceLine: string;
  readonly classWeek: number | null;
  readonly nextClass: { readonly startsAt: string; readonly location: string | null } | null;
  readonly nextTopic: string | null;
  /** Topics the class has reached so far, and how many of them are shown to be learned. */
  readonly topicsSoFar: number;
  readonly learned: number;
  readonly started: number;
  /** Mean mastery over the topics the class has reached, 0..1; null with no evidence at all. */
  readonly mastery: number | null;
  readonly weakest: readonly { readonly title: string; readonly mastery: number }[];
  readonly nextExam: {
    readonly title: string;
    readonly at: string | null;
    readonly confirmed: boolean;
    readonly weightPct: number | null;
    readonly readiness: number | null;
    readonly risk: string | null;
  } | null;
  /** One word for the card: on_track, needs_work, behind, not_started. */
  readonly status: 'on_track' | 'needs_work' | 'behind' | 'not_started';
  readonly statusLine: string;
}

const short = (title: string): string => (title.split(/[:.]/)[0] ?? title).trim().slice(0, 80);

/** One PDF the phone can carry away: enough to fetch it and list it under its course. */
export interface TripFile {
  readonly id: string;
  readonly filename: string;
  readonly pages: number | null;
  readonly bytes: number;
  readonly role: string | null;
}

export interface TripCourse {
  readonly courseId: string;
  readonly label: string;
  readonly files: readonly TripFile[];
}

/** The largest file the phone takes in one sealed reply (as the file route itself allows). */
export const TRIP_FILE_LIMIT = 40 * 1024 * 1024;

/**
 * Every PDF of the student's current courses, for the phone to keep before a trip — notes, slides
 * and books then open with no desk at all. Listed here, not sent: the phone fetches each file over
 * the same sealed route a study session's reading uses, and skips the ones it already holds.
 * The lecturer's notes come first, so a phone short of room has the most useful files.
 */
export function phoneTripShelf(app: AtlasApp): TripCourse[] {
  const courses = app.store
    .repo('course')
    .findAll({ orderBy: [{ column: 'code' }, { column: 'title' }] })
    .filter((c) => num(c.archived) !== 1);
  const out: TripCourse[] = [];
  for (const course of courses) {
    const rows = app.store.db.all<Record<string, unknown>>(
      `SELECT id, filename, page_count, byte_size, role FROM document
        WHERE course_id = ? AND deleted_at IS NULL AND lower(mime) = 'application/pdf' AND byte_size <= ?
        ORDER BY CASE role WHEN 'lecturer_notes' THEN 0 WHEN 'slides' THEN 1 WHEN 'book' THEN 2 ELSE 3 END, filename`,
      [String(course.id), TRIP_FILE_LIMIT],
    );
    if (rows.length === 0) continue;
    out.push({
      courseId: String(course.id),
      label: course.code ? String(course.code) : String(course.title),
      files: rows.map((r) => ({
        id: String(r.id),
        filename: String(r.filename),
        pages: r.page_count === null || r.page_count === undefined ? null : num(r.page_count),
        bytes: num(r.byte_size),
        role: r.role === null || r.role === undefined ? null : String(r.role),
      })),
    });
  }
  return out;
}

export function phoneCourses(app: AtlasApp): PhoneCourse[] {
  const pace = new Map(classPace(app).map((p) => [p.courseId, p]));
  return app.store
    .repo('course')
    .findAll({ orderBy: [{ column: 'code' }, { column: 'title' }] })
    .filter((c) => num(c.archived) !== 1)
    .map((course): PhoneCourse => {
      const courseId = String(course.id);
      const p = pace.get(courseId);
      const reach = Math.max(p?.classWeek ?? 0, 0);
      const topics = listTopics(app, courseId).filter((t) => t.nodeId !== null);
      const soFar = topics.filter((t) => t.weekNo === null || t.weekNo <= reach);

      let started = 0;
      let learned = 0;
      let sum = 0;
      const scored: { title: string; mastery: number }[] = [];
      for (const t of soFar) {
        const m = loadMastery(app.store, t.nodeId!);
        const gate = app.store.repo('study_gate').findOne({ node_id: t.nodeId! });
        if (m.evidenceCount > 0) started++;
        if (gate && String(gate.state) === 'learned') learned++;
        sum += m.composite;
        scored.push({ title: short(t.title), mastery: Math.round(m.composite * 100) / 100 });
      }
      const mastery = started > 0 && soFar.length > 0 ? Math.round((sum / soFar.length) * 100) / 100 : null;

      const upcoming = app.store
        .repo('assessment')
        .findOrThrow({ course_id: courseId })
        .filter((a) => a.scheduled_at !== null && String(a.scheduled_at) > app.now)
        .sort((a, b) => String(a.scheduled_at).localeCompare(String(b.scheduled_at)))[0];
      const ready = upcoming ? readinessFor(app, String(upcoming.id)) : null;

      const status: PhoneCourse['status'] =
        mastery === null ? 'not_started' : mastery >= 0.7 ? 'on_track' : mastery >= 0.4 ? 'needs_work' : 'behind';
      const lines: Record<PhoneCourse['status'], string> = {
        not_started: soFar.length === 0 ? 'Nothing taught yet.' : `${soFar.length} topic${soFar.length === 1 ? '' : 's'} taught so far, none practised yet.`,
        on_track: 'On track for what has been taught.',
        needs_work: 'Some of what has been taught needs work.',
        behind: 'Behind on what has been taught.',
      };

      return {
        id: courseId,
        code: course.code ? String(course.code) : null,
        title: String(course.title),
        attendanceRequired: num(course.attendance_required, 1) === 1,
        followsCatalogue: p?.notesMode.mode === 'catalogue',
        paceLine: p?.line ?? '',
        classWeek: p?.classWeek ?? null,
        nextClass: p?.nextClass ? { startsAt: p.nextClass.startsAt, location: p.nextClass.location } : null,
        nextTopic: p?.nextTopic ? short(p.nextTopic.title) : null,
        topicsSoFar: soFar.length,
        learned,
        started,
        mastery,
        weakest: started > 0 ? scored.sort((a, b) => a.mastery - b.mastery).slice(0, 3) : [],
        nextExam: upcoming
          ? {
              title: String(upcoming.title),
              at: String(upcoming.scheduled_at),
              confirmed: num(upcoming.is_date_confirmed) === 1,
              weightPct: upcoming.weight_pct === null ? null : num(upcoming.weight_pct),
              readiness: ready ? Math.round(ready.overall * 100) / 100 : null,
              risk: ready ? String(ready.risk) : null,
            }
          : null,
        status,
        statusLine: lines[status],
      };
    });
}

