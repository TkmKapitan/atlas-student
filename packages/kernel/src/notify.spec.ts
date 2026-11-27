/**
 * The rules about when a machine may interrupt somebody.
 *
 * Every test here is a way the feature could become worse than not existing: an alarm silenced
 * at half six, a reminder delivered at midnight about a lecture that finished at noon, ninety-six
 * identical lines a day from one standing condition, or a toast fired into the middle of the one
 * hour the system spent all morning protecting.
 */

import { describe, it, expect } from 'vitest';
import { instant, type IsoInstant } from '@atlas/contracts';
import {
  DEFAULT_QUIET_HOURS,
  REMINDER_LATE_GRACE_MINUTES,
  inQuietHours,
  minutesUntilAllowed,
  remindersDue,
  triageNotices,
  type PendingNotice,
  type ReminderEvent,
  type ReminderRule,
} from './notify.ts';

const at = (iso: string): IsoInstant => instant(iso);

const notice = (over: Partial<PendingNotice> = {}): PendingNotice => ({
  id: 'n1',
  severity: 'info',
  scheduledFor: null,
  expiresAt: null,
  deferUntilBreak: false,
  ...over,
});

const ctx = (over: Partial<Parameters<typeof triageNotices>[1]> = {}) => ({
  now: at('2026-09-06T09:00:00.000Z'),
  minuteOfDay: 12 * 60,
  quiet: DEFAULT_QUIET_HOURS,
  inFocusSession: false,
  ...over,
});

describe('quiet hours', () => {
  it('wraps across midnight, which is the ordinary case', () => {
    expect(inQuietHours(23 * 60 + 30)).toBe(true);
    expect(inQuietHours(3 * 60)).toBe(true);
    expect(inQuietHours(6 * 60 + 59)).toBe(true);
    expect(inQuietHours(7 * 60)).toBe(false);
    expect(inQuietHours(12 * 60)).toBe(false);
    expect(inQuietHours(22 * 60 + 59)).toBe(false);
  });

  it('treats an empty window as the feature being off, not as permanent silence', () => {
    const none = { fromMinute: 0, toMinute: 0 };
    expect(inQuietHours(3 * 60, none)).toBe(false);
    expect(inQuietHours(23 * 60, none)).toBe(false);
  });

  it('handles a window inside one day', () => {
    const lecture = { fromMinute: 9 * 60, toMinute: 11 * 60 };
    expect(inQuietHours(10 * 60, lecture)).toBe(true);
    expect(inQuietHours(8 * 60, lecture)).toBe(false);
    expect(minutesUntilAllowed(10 * 60, lecture)).toBe(60);
  });

  it('counts the wait across midnight', () => {
    expect(minutesUntilAllowed(23 * 60 + 30)).toBe(7 * 60 + 30);
    expect(minutesUntilAllowed(6 * 60)).toBe(60);
    expect(minutesUntilAllowed(12 * 60)).toBe(0);
  });
});

describe('what goes out now', () => {
  it('sends a plain due notice', () => {
    expect(triageNotices([notice()], ctx()).send).toEqual(['n1']);
  });

  it('never delivers something that has stopped being true, whatever its severity', () => {
    const stale = notice({
      severity: 'urgent',
      expiresAt: at('2026-09-06T08:00:00.000Z'),
    });
    const out = triageNotices([stale], ctx());
    expect(out.expired).toEqual(['n1']);
    expect(out.send).toEqual([]);
  });

  it('holds one that is not due yet, and says for how long', () => {
    const later = notice({ scheduledFor: at('2026-09-06T09:30:00.000Z') });
    const out = triageNotices([later], ctx());
    expect(out.send).toEqual([]);
    expect(out.hold).toEqual([{ id: 'n1', reason: 'not_yet', minutes: 30 }]);
  });

  it('holds a deferrable notice during a focus session', () => {
    const toast = notice({ deferUntilBreak: true });
    const out = triageNotices([toast], ctx({ inFocusSession: true }));
    expect(out.hold[0]?.reason).toBe('focus_session');

    // And releases it the moment the session ends, rather than losing it.
    expect(triageNotices([toast], ctx({ inFocusSession: false })).send).toEqual(['n1']);
  });

  it('does not defer something urgent, even mid-session', () => {
    const leaveNow = notice({ deferUntilBreak: true, severity: 'urgent' });
    expect(triageNotices([leaveNow], ctx({ inFocusSession: true })).send).toEqual(['n1']);
  });

  it('keeps quiet at night', () => {
    const out = triageNotices([notice({ severity: 'warning' })], ctx({ minuteOfDay: 2 * 60 }));
    expect(out.hold).toEqual([{ id: 'n1', reason: 'quiet_hours', minutes: 5 * 60 }]);
  });

  it('lets the wake-up alarm through the quiet window, which is the whole point of severity', () => {
    // Half past six for an eight o'clock lecture: inside anybody's quiet hours, and the single
    // most valuable thing the phone does.
    const alarm = notice({ severity: 'urgent' });
    expect(triageNotices([alarm], ctx({ minuteOfDay: 6 * 60 + 30 })).send).toEqual(['n1']);
  });
});

describe('reminder rules', () => {
  const exam: ReminderEvent = {
    entityKind: 'assessment',
    entityId: 'a1',
    title: 'Calculus midterm',
    at: at('2026-09-06T13:00:00.000Z'),
  };
  const rule = (over: Partial<ReminderRule> = {}): ReminderRule => ({
    id: 'r1',
    entityKind: 'assessment',
    entityId: 'a1',
    offsetMinutes: 60,
    channel: 'push',
    enabled: true,
    ...over,
  });

  const now = at('2026-09-06T11:50:00.000Z');

  it('fires at the offset before the event', () => {
    const due = remindersDue([rule()], [exam], now, 120);
    expect(due).toHaveLength(1);
    expect(due[0]?.fireAt).toBe('2026-09-06T12:00:00.000Z');
    expect(due[0]?.expiresAt).toBe(exam.at);
  });

  it('gives each occurrence its own key, so a sweep every quarter-hour states it once', () => {
    const first = remindersDue([rule()], [exam], now, 120);
    const second = remindersDue([rule()], [exam], at('2026-09-06T12:05:00.000Z'), 120);
    expect(second[0]?.dedupeKey).toBe(first[0]?.dedupeKey);
  });

  it('ignores a disabled rule', () => {
    expect(remindersDue([rule({ enabled: false })], [exam], now, 120)).toEqual([]);
  });

  it('says nothing about an event that has already started', () => {
    expect(remindersDue([rule()], [exam], at('2026-09-06T13:30:00.000Z'), 120)).toEqual([]);
  });

  it('does not fire hours late after the laptop was shut', () => {
    // The reminder was meant for 12:00; the machine woke at 12:45. Telling the student now is
    // commentary on being late, not help.
    const late = at(`2026-09-06T12:${String(REMINDER_LATE_GRACE_MINUTES + 25).padStart(2, '0')}:00.000Z`);
    expect(remindersDue([rule()], [exam], late, 120)).toEqual([]);
  });

  it('still fires a few minutes late, because a sweep is not instantaneous', () => {
    const slightly = at('2026-09-06T12:10:00.000Z');
    expect(remindersDue([rule()], [exam], slightly, 120)).toHaveLength(1);
  });

  it('does not reach past the horizon', () => {
    expect(remindersDue([rule({ offsetMinutes: 5 })], [exam], now, 30)).toEqual([]);
  });

  it('applies a wildcard rule to every event of its kind', () => {
    const lecture: ReminderEvent = {
      entityKind: 'assessment',
      entityId: 'a2',
      title: 'Physics quiz',
      at: at('2026-09-06T13:30:00.000Z'),
    };
    const due = remindersDue([rule({ entityId: '*' })], [exam, lecture], now, 240);
    expect(due.map((d) => d.event.entityId)).toEqual(['a1', 'a2']);
  });

  it('orders firings by time, so two machines agree on the same day', () => {
    const later: ReminderEvent = { ...exam, entityId: 'a2', at: at('2026-09-06T14:00:00.000Z') };
    const due = remindersDue([rule({ entityId: '*' })], [later, exam], now, 300);
    expect(due.map((d) => d.event.entityId)).toEqual(['a1', 'a2']);
  });
});
