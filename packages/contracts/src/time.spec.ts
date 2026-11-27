import { describe, it, expect } from 'vitest';
import {
  addDays,
  daysBetween,
  calendarDate,
  instant,
  toCalendarDate,
  startOfDayInstant,
  zoneOffsetMs,
  weekdayName,
  eachDay,
  rangesOverlap,
  fixedClock,
  daysUntil,
} from './time.ts';

describe('calendar arithmetic', () => {
  it('crosses month and year boundaries', () => {
    expect(addDays(calendarDate('2026-01-31'), 1)).toBe('2026-02-01');
    expect(addDays(calendarDate('2026-12-31'), 1)).toBe('2027-01-01');
    expect(addDays(calendarDate('2026-03-01'), -1)).toBe('2026-02-28');
  });

  it('handles leap years', () => {
    // 2028 is a leap year, 2026 is not.
    expect(addDays(calendarDate('2028-02-28'), 1)).toBe('2028-02-29');
    expect(addDays(calendarDate('2026-02-28'), 1)).toBe('2026-03-01');
    expect(daysBetween(calendarDate('2028-01-01'), calendarDate('2029-01-01'))).toBe(366);
    expect(daysBetween(calendarDate('2026-01-01'), calendarDate('2027-01-01'))).toBe(365);
  });

  it('is signed and antisymmetric', () => {
    const a = calendarDate('2026-09-03');
    const b = calendarDate('2026-11-17');
    expect(daysBetween(a, b)).toBe(75);
    expect(daysBetween(b, a)).toBe(-75);
  });

  it('addDays and daysBetween are inverse for arbitrary offsets', () => {
    const base = calendarDate('2026-09-03');
    for (const n of [-400, -31, -1, 0, 1, 45, 365, 1000]) {
      expect(daysBetween(base, addDays(base, n))).toBe(n);
    }
  });

  it('survives a DST transition without drifting a day', () => {
    // Europe/Istanbul has no DST, but Europe/Berlin springs forward 2026-03-29.
    // Calendar arithmetic must be unaffected either way, because it runs through UTC midnight.
    const before = calendarDate('2026-03-28');
    expect(addDays(before, 1)).toBe('2026-03-29');
    expect(addDays(before, 2)).toBe('2026-03-30');
    expect(daysBetween(calendarDate('2026-03-01'), calendarDate('2026-04-01'))).toBe(31);
  });

  it('names weekdays correctly', () => {
    expect(weekdayName(calendarDate('2026-09-03'))).toBe('thu');
    expect(weekdayName(calendarDate('2026-09-07'))).toBe('mon');
  });

  it('iterates inclusive ranges and refuses inverted ones', () => {
    const days = [...eachDay({ start: calendarDate('2026-09-01'), end: calendarDate('2026-09-04') })];
    expect(days).toEqual(['2026-09-01', '2026-09-02', '2026-09-03', '2026-09-04']);
    const none = [...eachDay({ start: calendarDate('2026-09-04'), end: calendarDate('2026-09-01') })];
    expect(none).toEqual([]);
  });

  it('detects overlapping ranges', () => {
    const a = { start: calendarDate('2026-09-01'), end: calendarDate('2026-09-10') };
    const b = { start: calendarDate('2026-09-10'), end: calendarDate('2026-09-20') };
    const c = { start: calendarDate('2026-09-11'), end: calendarDate('2026-09-20') };
    expect(rangesOverlap(a, b)).toBe(true); // touching counts
    expect(rangesOverlap(a, c)).toBe(false);
  });
});

describe('timezone handling', () => {
  it('maps an instant to the right civil day per zone', () => {
    // 2026-09-03T22:30Z is already the 4th in Istanbul (UTC+3), still the 3rd in UTC.
    const i = instant('2026-09-03T22:30:00.000Z');
    expect(toCalendarDate(i, 'UTC')).toBe('2026-09-03');
    expect(toCalendarDate(i, 'Europe/Istanbul')).toBe('2026-09-04');
    expect(toCalendarDate(i, 'America/New_York')).toBe('2026-09-03');
  });

  it('computes local midnight as a UTC instant', () => {
    const midnight = startOfDayInstant(calendarDate('2026-09-03'), 'Europe/Istanbul');
    expect(midnight).toBe('2026-09-02T21:00:00.000Z'); // UTC+3
    expect(toCalendarDate(midnight, 'Europe/Istanbul')).toBe('2026-09-03');
  });

  it('reports zone offsets, including across a DST boundary', () => {
    const winter = Date.parse('2026-01-15T12:00:00Z');
    const summer = Date.parse('2026-07-15T12:00:00Z');
    expect(zoneOffsetMs(winter, 'UTC')).toBe(0);
    expect(zoneOffsetMs(winter, 'Europe/Istanbul')).toBe(3 * 3_600_000);
    expect(zoneOffsetMs(winter, 'Europe/Berlin')).toBe(1 * 3_600_000);
    expect(zoneOffsetMs(summer, 'Europe/Berlin')).toBe(2 * 3_600_000);
  });
});

describe('clock injection', () => {
  it('makes "today" deterministic in tests', () => {
    const clock = fixedClock(instant('2026-09-03T22:30:00.000Z'), 'Europe/Istanbul');
    expect(clock.today()).toBe('2026-09-04');
    expect(clock.now()).toBe('2026-09-03T22:30:00.000Z');
  });

  it('measures fractional days to a deadline', () => {
    const now = instant('2026-09-03T00:00:00.000Z');
    const exam = instant('2026-09-05T12:00:00.000Z');
    expect(daysUntil(now, exam)).toBeCloseTo(2.5, 6);
  });
});
