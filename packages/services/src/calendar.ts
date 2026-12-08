/**
 * The calendar: a week of days, and the events the student puts in it themselves.
 *
 * Until now Day was a read-back — what the planner and the commute engine had already worked out
 * for *today*, with nowhere to write anything. That is not a calendar. A calendar is something you
 * look at a week at a time and put things into, and the things you put in have to change the plan:
 * a dentist at two is a journey at half one and an hour that is not free for study.
 *
 * So this adds two things and no new table. Events are `academic_calendar_event` rows — the table
 * the planner already reads for holidays — with `kind = 'personal'`, which is how a personal event
 * reaches the day's commitments, its journeys and its study windows without a second code path.
 * And a range read, which is just the existing day view asked for several dates, so the week
 * cannot disagree with the day.
 *
 * Two kinds only, deliberately:
 *
 *   **personal** — something the student has to be at.
 *   **holiday** — a day off. It cancels that day's classes, exactly as a university holiday does,
 *   because the planner already treats a holiday that way. A student who is ill for three days
 *   marks them, and the plan stops scheduling lectures they will not attend.
 *
 * Nothing discovered can be written through here: every row is `approved = 1` because the person
 * typing it is the only authority there is for their own appointments (§16).
 */

import { z } from 'zod';
import {
  ok,
  err,
  isErr,
  atlasError,
  calendarDate,
  toCalendarDate,
  type Result,
  type AtlasError,
  type CalendarDate,
  type IsoInstant,
} from '@atlas/contracts';
import { studentContext } from '@atlas/store';
import type { AtlasApp } from './app.ts';
import { activeTerm } from './setup.ts';
import { dayView, type DayView } from './travel.ts';
import { num } from './util.ts';
import { EVENT_COLOURS, colourOf, type EventColour } from './event-colour.ts';

export { EVENT_COLOURS, type EventColour } from './event-colour.ts';

/** Longer than any single appointment; anything past it is a mistake in the end time. */
const MAX_EVENT_HOURS = 24 * 14;

/** Six weeks is a month view with its overhang. Past that, a range request is a scan, not a view. */
const MAX_RANGE_DAYS = 42;

const isoInstant = z
  .string()
  .max(40)
  .refine((value) => Number.isFinite(Date.parse(value)), 'not a date and time');

export const eventInput = z
  .object({
    title: z.string().trim().min(1).max(200),
    kind: z.enum(['personal', 'holiday']).default('personal'),
    startsAt: isoInstant,
    endsAt: isoInstant.nullable().default(null),
    allDay: z.boolean().default(false),
    locationId: z.string().max(64).nullable().default(null),
    courseId: z.string().max(64).nullable().default(null),
    description: z.string().max(2000).nullable().default(null),
    colour: z.enum(EVENT_COLOURS).nullable().default(null),
  })
  .refine((e) => e.endsAt === null || Date.parse(e.endsAt) > Date.parse(e.startsAt), {
    message: 'an event has to end after it starts',
  })
  .refine(
    (e) => e.endsAt === null || Date.parse(e.endsAt) - Date.parse(e.startsAt) <= MAX_EVENT_HOURS * 3_600_000,
    { message: 'that event is longer than two weeks — check the end time' },
  );

export interface CalendarEvent {
  readonly id: string;
  readonly kind: 'personal' | 'holiday';
  readonly title: string;
  readonly startsAt: string;
  readonly endsAt: string | null;
  readonly allDay: boolean;
  readonly locationId: string | null;
  readonly courseId: string | null;
  readonly description: string | null;
  readonly colour: EventColour | null;
}

function toEvent(row: Record<string, unknown>): CalendarEvent {
  const text = (key: string): string | null =>
    row[key] === null || row[key] === undefined ? null : String(row[key]);
  return {
    id: String(row.id),
    kind: String(row.kind) === 'holiday' ? 'holiday' : 'personal',
    title: String(row.title),
    startsAt: String(row.starts_at),
    endsAt: text('ends_at'),
    allDay: num(row.all_day) === 1,
    locationId: text('location_id'),
    courseId: text('course_id'),
    description: text('description'),
    colour: colourOf(row.colour),
  };
}

/** A location or course named by an event has to exist — otherwise it is a dangling promise. */
function checkReferences(
  app: AtlasApp,
  e: { locationId: string | null; courseId: string | null },
): Result<true, AtlasError> {
  if (e.locationId !== null && !app.store.repo('campus_location').findById(e.locationId)) {
    return err(atlasError('not_found', 'that place is not on file'));
  }
  if (e.courseId !== null && !app.store.repo('course').findById(e.courseId)) {
    return err(atlasError('not_found', 'that course is not on file'));
  }
  return ok(true);
}

/** Put something in the calendar. */
export function createEvent(app: AtlasApp, input: unknown): Result<CalendarEvent, AtlasError> {
  const parsed = eventInput.safeParse(input);
  if (!parsed.success) {
    return err(
      atlasError('validation_failed', parsed.error.issues[0]?.message ?? 'that is not an event', {
        cause: parsed.error,
      }),
    );
  }
  const e = parsed.data;
  const refs = checkReferences(app, e);
  if (isErr(refs)) return refs;

  const made = app.store.repo('academic_calendar_event').insert(studentContext(app.now), {
    term_id: activeTerm(app)?.id ?? null,
    course_id: e.courseId,
    kind: e.kind,
    title: e.title,
    description: e.description,
    starts_at: new Date(e.startsAt).toISOString(),
    ends_at: e.endsAt === null ? null : new Date(e.endsAt).toISOString(),
    all_day: e.allDay || e.kind === 'holiday' ? 1 : 0,
    location_id: e.locationId,
    colour: e.colour,
    confidence: 1,
    approved: 1,
  } as never);
  if (isErr(made)) return made;

  return ok(toEvent(made.value));
}

export const eventPatch = z.object({ id: z.string().min(1).max(64) }).passthrough();

/**
 * Move or rename an event.
 *
 * Only events the student made. A holiday imported from the university's academic calendar, or a
 * row the catalogue discovered, is not theirs to edit from here — the calendar shows it and names
 * where it came from.
 */
export function updateEvent(app: AtlasApp, id: string, input: unknown): Result<CalendarEvent, AtlasError> {
  const row = app.store.repo('academic_calendar_event').findById(id);
  if (!row || row.deleted_at !== null) return err(atlasError('not_found', 'that event is no longer on file'));
  if (row.source_id !== null) {
    return err(atlasError('forbidden', 'that event came from somewhere else and is not yours to edit here'));
  }

  const merged = {
    title: row.title,
    kind: row.kind,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    allDay: num(row.all_day) === 1,
    locationId: row.location_id,
    courseId: row.course_id,
    description: row.description,
    colour: colourOf(row.colour),
    ...(typeof input === 'object' && input !== null ? input : {}),
  };
  const parsed = eventInput.safeParse(merged);
  if (!parsed.success) {
    return err(
      atlasError('validation_failed', parsed.error.issues[0]?.message ?? 'that is not an event', {
        cause: parsed.error,
      }),
    );
  }
  const e = parsed.data;
  const refs = checkReferences(app, e);
  if (isErr(refs)) return refs;

  const saved = app.store.repo('academic_calendar_event').update(studentContext(app.now), id, {
    kind: e.kind,
    title: e.title,
    description: e.description,
    starts_at: new Date(e.startsAt).toISOString(),
    ends_at: e.endsAt === null ? null : new Date(e.endsAt).toISOString(),
    all_day: e.allDay || e.kind === 'holiday' ? 1 : 0,
    location_id: e.locationId,
    course_id: e.courseId,
    colour: e.colour,
  } as never);
  if (isErr(saved)) return saved;
  return ok(toEvent(saved.value));
}

/** Take it out. Soft-deleted, like everything else: the history of a plan is still a history. */
export function deleteEvent(app: AtlasApp, id: string): Result<{ id: string }, AtlasError> {
  const row = app.store.repo('academic_calendar_event').findById(id);
  if (!row || row.deleted_at !== null) return err(atlasError('not_found', 'that event is no longer on file'));
  if (row.source_id !== null) {
    return err(atlasError('forbidden', 'that event came from somewhere else and is not yours to delete here'));
  }
  const gone = app.store.repo('academic_calendar_event').softDelete(studentContext(app.now), id, 'removed from the calendar');
  if (isErr(gone)) return gone;
  return ok({ id });
}

export const rangeQuery = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'a date looks like 2026-09-30'),
  days: z.coerce.number().int().min(1).max(MAX_RANGE_DAYS).default(7),
});

export interface CalendarRange {
  readonly from: string;
  readonly days: readonly DayView[];
  /** Every event the student made or marked that touches the range, all-day ones included. */
  readonly events: readonly CalendarEvent[];
  readonly today: string;
}

/**
 * Several days, each exactly as Day would show it.
 *
 * Built by asking the day view once per date rather than by a second, week-shaped computation: a
 * week that disagreed with the day about when to leave for a lecture would be worse than having
 * no week at all.
 */
export function calendarRange(app: AtlasApp, input: unknown): Result<CalendarRange, AtlasError> {
  const parsed = rangeQuery.safeParse(input);
  if (!parsed.success) {
    return err(atlasError('validation_failed', parsed.error.issues[0]?.message ?? 'that is not a range', { cause: parsed.error }));
  }

  let from: CalendarDate;
  try {
    from = calendarDate(parsed.data.from);
  } catch {
    return err(atlasError('validation_failed', 'that is not a date'));
  }

  const days: DayView[] = [];
  const dates: string[] = [];
  for (let i = 0; i < parsed.data.days; i++) {
    const date = calendarDate(new Date(Date.parse(`${from}T12:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10));
    dates.push(date);
    days.push(dayView(app, date));
  }

  const first = dates[0] ?? from;
  const last = dates[dates.length - 1] ?? from;
  const zone = app.clock.timeZone();

  const events = app.store
    .repo('academic_calendar_event')
    .findOrThrow([{ column: 'kind', op: 'in', value: ['personal', 'holiday'] }])
    .filter((row) => {
      const start = toCalendarDate(String(row.starts_at) as IsoInstant, zone);
      const end = toCalendarDate(String(row.ends_at ?? row.starts_at) as IsoInstant, zone);
      return end >= first && start <= last;
    })
    .map(toEvent)
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));

  return ok({ from: first, days, events, today: app.today });
}
