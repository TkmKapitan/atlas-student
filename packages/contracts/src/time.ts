/**
 * Time primitives.
 *
 * Two distinct types, deliberately not interchangeable:
 *
 *   IsoInstant   — a moment in time, always stored UTC. "The exam starts at 09:00 Istanbul."
 *   CalendarDate — a civil day, timezone-free. "The mission for Tuesday the 3rd."
 *
 * Conflating them is the single most common source of academic-calendar bugs: a study plan
 * for "today" must not become yesterday's plan because the student is at UTC+3, and an exam
 * instant must not drift when the clocks change. Keeping them as separate branded types makes
 * the conversion explicit at every boundary, which is the only reliable fix.
 */

import { z } from 'zod';
import type { Brand } from './ids.ts';

export type IsoInstant = Brand<string, 'IsoInstant'>;
export type CalendarDate = Brand<string, 'CalendarDate'>;
/** Minutes since local midnight, 0..1439. Used for class start/end times. */
export type MinuteOfDay = Brand<number, 'MinuteOfDay'>;

const ISO_INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const CALENDAR_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const isoInstantSchema = z
  .string()
  .regex(ISO_INSTANT_RE, 'must be an ISO-8601 UTC instant') as unknown as z.ZodType<IsoInstant>;

export const calendarDateSchema = z
  .string()
  .regex(CALENDAR_DATE_RE, 'must be YYYY-MM-DD')
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)), 'must be a real date') as unknown as z.ZodType<CalendarDate>;

export const minuteOfDaySchema = z
  .number()
  .int()
  .min(0)
  .max(1439) as unknown as z.ZodType<MinuteOfDay>;

// --- construction ----------------------------------------------------------

export function instant(value: Date | number | string): IsoInstant {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) throw new TypeError(`invalid instant: ${String(value)}`);
  return d.toISOString() as IsoInstant;
}

export function calendarDate(value: string): CalendarDate {
  if (!CALENDAR_DATE_RE.test(value)) throw new TypeError(`invalid calendar date: ${value}`);
  return value as CalendarDate;
}

export const epochMs = (i: IsoInstant): number => Date.parse(i);

/**
 * The civil day an instant falls on, in a given IANA timezone.
 * `en-CA` formats as YYYY-MM-DD, which is exactly our CalendarDate shape.
 */
export function toCalendarDate(i: IsoInstant, timeZone: string): CalendarDate {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return fmt.format(new Date(i)) as CalendarDate;
}

/** Midnight (00:00 local) of a civil day, as a UTC instant. */
export function startOfDayInstant(d: CalendarDate, timeZone: string): IsoInstant {
  // Probe UTC midnight, measure the zone offset that applies on that day, then correct.
  const utcGuess = Date.parse(`${d}T00:00:00Z`);
  const offsetMs = zoneOffsetMs(utcGuess, timeZone);
  return instant(utcGuess - offsetMs);
}

/** Offset of `timeZone` from UTC at a given instant, in milliseconds (east positive). */
export function zoneOffsetMs(atMs: number, timeZone: string): number {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts = Object.fromEntries(
    dtf.formatToParts(new Date(atMs)).map((p) => [p.type, p.value]),
  ) as Record<string, string>;
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return asUtc - atMs;
}

// --- calendar-date arithmetic ----------------------------------------------
// All arithmetic goes through UTC midnight, so it is immune to DST entirely.

const DAY_MS = 86_400_000;

const dateMs = (d: CalendarDate): number => Date.parse(`${d}T00:00:00Z`);

export function addDays(d: CalendarDate, days: number): CalendarDate {
  return new Date(dateMs(d) + days * DAY_MS).toISOString().slice(0, 10) as CalendarDate;
}

/** Whole days from `a` to `b`. Negative when `b` precedes `a`. */
export function daysBetween(a: CalendarDate, b: CalendarDate): number {
  return Math.round((dateMs(b) - dateMs(a)) / DAY_MS);
}

export function compareDates(a: CalendarDate, b: CalendarDate): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export const minDate = (a: CalendarDate, b: CalendarDate): CalendarDate => (a <= b ? a : b);
export const maxDate = (a: CalendarDate, b: CalendarDate): CalendarDate => (a >= b ? a : b);

/** 0 = Sunday … 6 = Saturday, matching `Date.getUTCDay`. */
export function weekday(d: CalendarDate): number {
  return new Date(dateMs(d)).getUTCDay();
}

export type Weekday = 'sun' | 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat';
export const WEEKDAYS: readonly Weekday[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
export const weekdayName = (d: CalendarDate): Weekday => WEEKDAYS[weekday(d)]!;

/** Days from `now` until `target`, fractional, for proximity curves. */
export function daysUntil(now: IsoInstant, target: IsoInstant): number {
  return (epochMs(target) - epochMs(now)) / DAY_MS;
}

export function addMinutes(i: IsoInstant, minutes: number): IsoInstant {
  return instant(epochMs(i) + minutes * 60_000);
}

export function minutesBetween(a: IsoInstant, b: IsoInstant): number {
  return (epochMs(b) - epochMs(a)) / 60_000;
}

// --- ranges ----------------------------------------------------------------

export interface DateRange {
  readonly start: CalendarDate;
  readonly end: CalendarDate;
}

export const rangeContains = (r: DateRange, d: CalendarDate): boolean =>
  d >= r.start && d <= r.end;

export const rangeDays = (r: DateRange): number => daysBetween(r.start, r.end) + 1;

export function rangesOverlap(a: DateRange, b: DateRange): boolean {
  return a.start <= b.end && b.start <= a.end;
}

/** Inclusive day iteration. Guarded so an inverted range yields nothing rather than hanging. */
export function* eachDay(r: DateRange): Generator<CalendarDate> {
  for (let d = r.start; d <= r.end; d = addDays(d, 1)) yield d;
}

// --- clock -----------------------------------------------------------------

/**
 * Time is always injected, never read ambiently. Every kernel engine takes `now` as an
 * argument, which is what makes "student with an exam tomorrow" a fixture rather than a
 * test that only passes on the right day.
 */
export interface Clock {
  now(): IsoInstant;
  timeZone(): string;
  today(): CalendarDate;
}

export function systemClock(timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone): Clock {
  return {
    now: () => instant(Date.now()),
    timeZone: () => timeZone,
    today: () => toCalendarDate(instant(Date.now()), timeZone),
  };
}

export function fixedClock(at: IsoInstant, timeZone = 'UTC'): Clock {
  return {
    now: () => at,
    timeZone: () => timeZone,
    today: () => toCalendarDate(at, timeZone),
  };
}
