/**
 * Tests for the half of the system that speaks first.
 *
 * The failure mode this feature has is not "it did not work" — it is "it worked too much". A
 * notifier that repeats itself, fires at three in the morning, or delivers this morning's advice
 * at midnight is worse than no notifier at all, because it also teaches the student to ignore the
 * one message that mattered. So most of what is pinned here is the machine keeping quiet.
 *
 * The exception is the last group: a phone must be able to settle a notice from the bus, and the
 * desk must agree that it is settled.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type Clock, type IsoInstant } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { studentContext } from '@atlas/store';
import { AtlasApp } from './app.ts';
import {
  clearNotice,
  deliverDue,
  inbox,
  listReminders,
  markAllRead,
  markNoticesRead,
  pushQueue,
  quietHours,
  raiseNotice,
  saveReminder,
  deleteReminder,
  setQuietHours,
  sweepNotices,
} from './notifications.ts';

/** A Thursday at ten past nine in the morning — awake, not in quiet hours. */
const START = '2026-11-12T06:10:00.000Z';
const ZONE = 'Europe/Istanbul';

let app: AtlasApp;
let now: IsoInstant;
let today = '2026-11-12';

const open = () => {
  const clock: Clock = {
    now: () => now,
    timeZone: () => ZONE,
    today: () => calendarDate(today),
  };
  const opened = AtlasApp.open({
    dbPath: ':memory:',
    skipGuard: true,
    autoBackup: false,
    clock,
    registry: new ProviderRegistry(0),
  });
  if (isErr(opened)) throw new Error(opened.error.message);
  return opened.value;
};

const advance = (minutes: number): void => {
  now = instant(Date.parse(now) + minutes * 60_000);
};

beforeEach(() => {
  now = instant(START);
  today = '2026-11-12';
  app = open();
});

afterEach(() => app?.close());

const raise = (over: Parameters<typeof raiseNotice>[1]) => {
  const result = raiseNotice(app, over);
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};

describe('stating a condition', () => {
  it('says it once, however many times it is noticed', () => {
    const first = raise({ kind: 'reviews_due', title: '3 reviews are due', dedupeKey: 'reviews:2026-11-12' });
    const second = raise({ kind: 'reviews_due', title: '3 reviews are due', dedupeKey: 'reviews:2026-11-12' });

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.id).toBe(first.id);
  });

  it('states it again once the previous statement is closed', () => {
    const first = raise({ kind: 'task_dead', title: 'A job stopped', dedupeKey: 'task-dead:x' });
    expect(clearNotice(app, 'task-dead:x')).toBe(true);

    const again = raise({ kind: 'task_dead', title: 'A job stopped', dedupeKey: 'task-dead:x' });
    expect(again.created).toBe(true);
    expect(again.id).not.toBe(first.id);
  });

  it('keeps unkeyed notices separate, because they are events rather than conditions', () => {
    const a = raise({ kind: 'note', title: 'Something happened' });
    const b = raise({ kind: 'note', title: 'Something happened' });
    expect(a.id).not.toBe(b.id);
  });

  it('refuses a notice with nothing to say', () => {
    expect(isErr(raiseNotice(app, { kind: 'x', title: '' }))).toBe(true);
  });
});

describe('when it is allowed to speak', () => {
  it('delivers a plain notice and then lists it', () => {
    raise({ kind: 'reviews_due', title: '3 reviews are due' });
    expect(deliverDue(app)).toEqual({ sent: 1, held: 0, expired: 0 });

    const read = inbox(app);
    expect(read.notices).toHaveLength(1);
    expect(read.unread).toBe(1);
  });

  it('does not show an undelivered notice in the inbox', () => {
    // Held for quiet hours: raised, real, and not yet said. Listing it would defeat the holding.
    now = instant('2026-11-12T00:30:00.000Z'); // 03:30 in Istanbul
    raise({ kind: 'reviews_due', title: '3 reviews are due' });

    expect(deliverDue(app).held).toBe(1);
    expect(inbox(app).notices).toHaveLength(0);
  });

  it('lets the same notice out when the quiet window ends', () => {
    now = instant('2026-11-12T00:30:00.000Z');
    raise({ kind: 'reviews_due', title: '3 reviews are due' });
    deliverDue(app);

    advance(6 * 60); // 09:30 local
    expect(deliverDue(app).sent).toBe(1);
    expect(inbox(app).notices).toHaveLength(1);
  });

  it('never delivers something that stopped being true, and says why in the record', () => {
    raise({
      kind: 'reminder',
      title: 'Calculus lecture',
      expiresAt: instant(Date.parse(now) + 60_000),
    });
    advance(30);

    expect(deliverDue(app)).toEqual({ sent: 0, held: 0, expired: 1 });
    expect(inbox(app).notices).toHaveLength(0);

    const row = app.store.db.get<{ body: string; deleted_at: string }>(
      'SELECT body, deleted_at FROM notification LIMIT 1',
    );
    expect(row?.deleted_at).not.toBeNull();
    expect(row?.body).toContain('no longer true');
  });

  it('holds a deferrable notice until the focus session ends', () => {
    const session = app.store.repo('focus_session').insert(studentContext(app.now), {
      started_at: app.now,
      state: 'active',
    });
    if (isErr(session)) throw new Error(session.error.message);

    raise({ kind: 'achievement', title: 'Earned: First Steps', deferUntilBreak: true });
    expect(deliverDue(app).held).toBe(1);
    expect(inbox(app).notices).toHaveLength(0);

    // Ended, and the congratulation arrives rather than having been thrown away.
    app.store.db.run('UPDATE focus_session SET ended_at = ?, state = ? WHERE id = ?', [
      app.now,
      'ended',
      String(session.value.id),
    ]);
    expect(deliverDue(app).sent).toBe(1);
  });

  it('respects a quiet window the student set themselves', () => {
    expect(setQuietHours(app, { fromMinute: 9 * 60, toMinute: 10 * 60 }).ok).toBe(true);
    expect(quietHours(app)).toEqual({ fromMinute: 540, toMinute: 600 });

    // 09:10 local, inside the window they just defined.
    raise({ kind: 'reviews_due', title: 'Reviews' });
    expect(deliverDue(app).held).toBe(1);
  });
});

describe('settling what has been said', () => {
  beforeEach(() => {
    raise({ kind: 'reviews_due', title: 'Reviews', channel: 'push' });
    raise({ kind: 'exam_risk', title: 'Midterm in 3 days' });
    deliverDue(app);
  });

  it('counts the unread and stops counting them once read', () => {
    expect(inbox(app).unread).toBe(2);

    const ids = inbox(app).notices.map((n) => n.id);
    expect(markNoticesRead(app, ids)).toBe(2);
    expect(inbox(app).unread).toBe(0);
  });

  it('treats reading something twice as nothing happening, which is what a queue does', () => {
    const ids = inbox(app).notices.map((n) => n.id);
    markNoticesRead(app, ids);
    expect(markNoticesRead(app, ids)).toBe(0);
  });

  it('gives the phone only what is unread and meant for a phone', () => {
    const queue = pushQueue(app);
    expect(queue.map((n) => n.title)).toEqual(['Reviews']);

    markNoticesRead(app, [queue[0]!.id]);
    expect(pushQueue(app)).toHaveLength(0);
  });

  it('clears everything at once', () => {
    expect(markAllRead(app)).toBe(2);
    expect(inbox(app).unread).toBe(0);
  });
});

describe('reminder rules', () => {
  it('round-trips a rule and replaces rather than duplicates it', () => {
    const first = saveReminder(app, { entityKind: 'class_meeting', offsetMinutes: 30 });
    expect(first.ok).toBe(true);

    const second = saveReminder(app, {
      entityKind: 'class_meeting',
      offsetMinutes: 30,
      channel: 'in_app',
    });
    expect(second.ok && second.value.channel).toBe('in_app');
    expect(listReminders(app)).toHaveLength(1);
  });

  it('refuses an offset that is not a number of minutes before something', () => {
    expect(isErr(saveReminder(app, { entityKind: 'class_meeting', offsetMinutes: -5 }))).toBe(true);
    expect(isErr(saveReminder(app, { entityKind: 'nonsense', offsetMinutes: 5 }))).toBe(true);
  });

  it('removes one', () => {
    const saved = saveReminder(app, { entityKind: 'assessment', offsetMinutes: 60 });
    if (!saved.ok) throw new Error('setup');
    expect(deleteReminder(app, saved.value.id).ok).toBe(true);
    expect(listReminders(app)).toHaveLength(0);
  });
});

describe('the sweep', () => {
  it('says nothing when there is nothing to say', () => {
    expect(sweepNotices(app).line).toBe('Nothing to say.');
  });

  it('raises a reminder for a lecture that is about to start, once', () => {
    seedLecture(app, { startMinute: 12 * 60, weekday: 4 });
    const saved = saveReminder(app, { entityKind: 'class_meeting', offsetMinutes: 30 });
    expect(saved.ok).toBe(true);

    // 11:20 local: ten minutes before the reminder is due, inside the ninety-minute horizon.
    now = instant('2026-11-12T08:20:00.000Z');
    const first = sweepNotices(app);
    expect(first.raised).toBe(1);

    // Held, because the reminder itself is not due until 11:30.
    expect(first.sent).toBe(0);
    expect(first.held).toBe(1);

    // The same sweep a quarter of an hour later does not restate it, and then delivers it.
    advance(15);
    const second = sweepNotices(app);
    expect(second.raised).toBe(0);
    expect(second.sent).toBe(1);

    expect(inbox(app).notices[0]?.title).toContain('Linear Algebra');
  });

  it('lets a reminder the student asked for through the quiet window', () => {
    // The dividing line of the whole feature. A ninety-minute warning for an eight o'clock
    // lecture falls at half six, inside any sensible quiet window, and holding it until seven
    // would deliver it after the student needed to leave. Quiet hours govern what the system
    // says unprompted; they do not overrule what was explicitly asked for.
    seedLecture(app, { startMinute: 11 * 60, weekday: 4 });
    saveReminder(app, { entityKind: 'class_meeting', offsetMinutes: 60 });
    setQuietHours(app, { fromMinute: 23 * 60, toMinute: 11 * 60 });

    now = instant('2026-11-12T07:05:00.000Z'); // 10:05 local, well inside the window
    const sweep = sweepNotices(app);

    expect(sweep.raised).toBe(1);
    expect(sweep.sent).toBe(1);
    expect(sweep.held).toBe(0);
  });

  it('does not fire a reminder for a lecture that has already started', () => {
    seedLecture(app, { startMinute: 11 * 60, weekday: 4 });
    saveReminder(app, { entityKind: 'class_meeting', offsetMinutes: 30 });

    now = instant('2026-11-12T09:00:00.000Z'); // 12:00 local, the lecture began at 11:00
    expect(sweepNotices(app).raised).toBe(0);
  });
});

// --- fixtures ------------------------------------------------------------------

function seedLecture(
  target: AtlasApp,
  { startMinute, weekday }: { startMinute: number; weekday: number },
): void {
  const ctx = studentContext(target.now);

  const term = target.store.repo('academic_term').insert(ctx, {
    name: 'Autumn 2026',
    kind: 'fall',
    starts_on: '2026-09-07',
    ends_on: '2027-01-15',
    week1_starts_on: '2026-09-07',
    is_active: 1,
  } as never);
  if (isErr(term)) throw new Error(term.error.message);

  const course = target.store.repo('course').insert(ctx, {
    code: 'MATH201',
    title: 'Linear Algebra',
    term_id: String(term.value.id),
    ects: 6,
  } as never);
  if (isErr(course)) throw new Error(course.error.message);

  const meeting = target.store.repo('class_meeting').insert(ctx, {
    course_id: String(course.value.id),
    kind: 'lecture',
    weekday,
    start_minute: startMinute,
    end_minute: startMinute + 90,
  } as never);
  if (isErr(meeting)) throw new Error(meeting.error.message);
}

describe('a notice that is no longer true', () => {
  it('leaves the unread list and the phone once its day is over, one per day instead of a pile', () => {
    for (let day = 0; day < 3; day++) {
      raise({
        kind: 'reviews_due',
        title: `${day + 1} reviews are due today`,
        channel: 'push',
        dedupeKey: `reviews:day-${day}`,
        expiresAt: instant(Date.parse(now) + 12 * 60 * 60_000),
      });
      deliverDue(app);
      expect(pushQueue(app)).toHaveLength(1);
      expect(inbox(app).unread).toBe(1);
      advance(24 * 60);
    }
    deliverDue(app);
    expect(pushQueue(app)).toHaveLength(0);
    expect(inbox(app, { unreadOnly: true }).notices).toHaveLength(0);
    // Still there to look back on, as read.
    expect(inbox(app).notices).toHaveLength(3);
  });
});

describe('what the phone rings by itself', () => {
  it('hands the phone the reminders of the hours ahead, once each, with when the class starts', async () => {
    const { phoneReminders, setStandardReminders, standardReminders } = await import('./notifications.ts');
    seedLecture(app, { startMinute: 12 * 60, weekday: 4 });
    expect(phoneReminders(app)).toEqual([]);

    const on = setStandardReminders(app, { classes: 15, exams: true });
    expect(on.ok && on.value).toEqual({ classes: 15, exams: true });
    expect(standardReminders(app)).toEqual({ classes: 15, exams: true });

    // Thursday 09:10: today's lecture at 12:00 rings at 11:45 — and nothing is raised in the inbox for it yet.
    const ahead = phoneReminders(app);
    expect(ahead[0]).toMatchObject({ kind: 'class', at: '2026-11-12T08:45:00.000Z', startsAt: '2026-11-12T09:00:00.000Z' });
    expect(new Set(ahead.map((r) => r.key)).size).toBe(ahead.length);
    expect(inbox(app).notices).toHaveLength(0);

    // Changing the minutes replaces the rule; turning both off leaves nothing to ring.
    setStandardReminders(app, { classes: 30, exams: false });
    expect(listReminders(app).filter((r) => r.entityId === '*').map((r) => [r.entityKind, r.offsetMinutes])).toEqual([['class_meeting', 30]]);
    setStandardReminders(app, { classes: null, exams: false });
    expect(phoneReminders(app)).toEqual([]);
    expect(setStandardReminders(app, { classes: 7, exams: true }).ok).toBe(false);
  });
});
