/**
 * The system speaking without being asked (§45).
 *
 * `notification` and `reminder` have existed since the first migration and nothing has ever
 * written to either, which meant every conclusion this system reached was worth exactly as much
 * as the student's habit of opening it. A review that fell due on a day nobody logged in was a
 * review that silently lapsed; an exam eight days out with three prerequisites unmet was a fact
 * the application knew and never said. The entire claim of the project is that it notices what
 * the student would not, and a thing noticed in silence was not noticed.
 *
 * So this file is the other half of `jobs.ts`, and it is written to the same rule: **everything
 * the machine says on its own initiative is decided in one file a person can read.** Scattered
 * notification calls are how an application becomes noisy one commit at a time, with nobody able
 * to say what it will do tomorrow.
 *
 * Three properties hold everything else together.
 *
 *   **A standing condition is stated once.** "There are reviews due today" is true at 07:00 and
 *   still true at 07:15, and a sweep that raised a row each time it looked would produce
 *   ninety-six identical lines a day. Every raise carries the identity of the *condition*, not of
 *   the moment, so the second sweep recognises what the first one said. An inbox that repeats
 *   itself is one nobody opens, and then the one alert that mattered is buried too.
 *
 *   **Nothing is delivered after it has stopped being true.** Expiry is set at the moment of
 *   raising, by the thing that knows: a reminder about a lecture expires when the lecture starts;
 *   the day's review count expires at midnight. A machine that knows the time and tells you to
 *   leave for a bus that left five hours ago has taught you to ignore its timings.
 *
 *   **The decision of when to speak is not made here.** It is arithmetic — quiet hours, focus
 *   sessions, expiry, severity — and it lives in the kernel where it can be tested without a
 *   clock or a Tuesday. This file is the part that reads rows and writes them.
 */

import { z } from 'zod';
import {
  ok,
  err,
  isErr,
  atlasError,
  instant,
  epochMs,
  addMinutes,
  startOfDayInstant,
  addDays,
  type Result,
  type AtlasError,
  type IsoInstant,
} from '@atlas/contracts';
import { studentContext } from '@atlas/store';
import {
  DEFAULT_QUIET_HOURS,
  isDue,
  remindersDue,
  triageNotices,
  type NoticeChannel,
  type NoticeSeverity,
  type PendingNotice,
  type QuietHours,
  type ReminderEvent,
  type ReminderRule,
} from '@atlas/kernel';
import type { AtlasApp } from './app.ts';
import { focusStatus } from './focus.ts';
import { commitmentsOn } from './travel.ts';
import { sraStateOf } from './learning.ts';
import { readinessFor } from './mission.ts';
import { num, parseJson } from './util.ts';

/**
 * How far ahead reminders are turned into rows.
 *
 * Long enough that a sweep every quarter of an hour cannot miss one, short enough that the inbox
 * is not full of things that have not happened yet. Materialising a week ahead would also mean
 * rewriting them all whenever a timetable changed.
 */
export const REMINDER_HORIZON_MINUTES = 90;

/** How far ahead an exam starts being worth mentioning unprompted. */
const EXAM_HORIZON_DAYS = 7;

const QUIET_SETTING = 'notifications.quiet';

// --- raising ------------------------------------------------------------------

const severity = z.enum(['info', 'warning', 'urgent']);
const channel = z.enum(['in_app', 'push']);

/**
 * Where a notification points.
 *
 * A view name and an optional id, never a URL and never markup. The client checks the name
 * against its own list of screens and ignores anything it does not recognise — an allowlist at
 * the point of use, because a notification body can one day arrive from a synced phone or a
 * model, and "somewhere to click" is the natural place for that to become an injection.
 */
const noticeAction = z.object({
  view: z.string().min(1).max(40),
  id: z.string().max(64).nullable().default(null),
});

export const noticeInput = z.object({
  kind: z.string().min(1).max(60),
  title: z.string().min(1).max(200),
  body: z.string().max(2000).nullable().default(null),
  severity: severity.default('info'),
  channel: channel.default('in_app'),
  scheduledFor: z.string().datetime().nullable().default(null),
  expiresAt: z.string().datetime().nullable().default(null),
  dedupeKey: z.string().min(1).max(200).nullable().default(null),
  deferUntilBreak: z.boolean().default(false),
  entityKind: z.string().max(60).nullable().default(null),
  entityId: z.string().max(64).nullable().default(null),
  action: noticeAction.nullable().default(null),
});

export type NoticeInput = z.input<typeof noticeInput>;

export interface RaisedNotice {
  readonly id: string;
  /** False when the same condition had already been stated and is still live. */
  readonly created: boolean;
}

/**
 * State a thing, unless it has already been stated.
 *
 * The duplicate check is a query *and* a caught constraint violation, because the interesting
 * case is two callers at once: the achievements route runs on every visit to the progress screen
 * and the sweep runs on a timer, and both can conclude the same achievement was earned in the
 * same millisecond. The unique index is what actually guarantees one row; the query is what makes
 * the common case cheap.
 */
export function raiseNotice(app: AtlasApp, input: NoticeInput): Result<RaisedNotice, AtlasError> {
  const parsed = noticeInput.safeParse(input);
  if (!parsed.success) {
    return err(atlasError('validation_failed', 'notification rejected', { cause: parsed.error }));
  }
  const notice = parsed.data;

  if (notice.dedupeKey !== null) {
    const existing = liveByKey(app, notice.dedupeKey);
    if (existing) return ok({ id: existing, created: false });
  }

  const created = app.store.repo('notification').insert(studentContext(app.now), {
    kind: notice.kind,
    title: notice.title,
    body: notice.body,
    severity: notice.severity,
    channel: notice.channel,
    scheduled_for: notice.scheduledFor,
    expires_at: notice.expiresAt,
    dedupe_key: notice.dedupeKey,
    defer_until_break: notice.deferUntilBreak ? 1 : 0,
    entity_kind: notice.entityKind,
    entity_id: notice.entityId,
    action_json: notice.action === null ? null : JSON.stringify(notice.action),
  } as never);

  if (isErr(created)) {
    // Lost the race. The other writer's row is the one that stands, which is the correct outcome.
    if (created.error.kind === 'constraint_violation' && notice.dedupeKey !== null) {
      const existing = liveByKey(app, notice.dedupeKey);
      if (existing) return ok({ id: existing, created: false });
    }
    return created;
  }

  return ok({ id: String(created.value.id), created: true });
}

/**
 * Close a standing condition that has stopped standing.
 *
 * Dedupe is what stops a condition being restated, and it is also what would stop it being
 * stated a *second* time after it recurred — the first row is still live, so the second raise
 * finds it and says nothing. Whoever resolves a condition therefore has to close its notice, or
 * the same failure a month later happens in silence.
 */
export function clearNotice(app: AtlasApp, dedupeKey: string): boolean {
  const id = liveByKey(app, dedupeKey);
  if (id === null) return false;
  app.store.db.run('UPDATE notification SET deleted_at = ?, updated_at = ? WHERE id = ?', [
    app.now,
    app.now,
    id,
  ]);
  return true;
}

function liveByKey(app: AtlasApp, key: string): string | null {
  const row = app.store.db.get<{ id: string }>(
    'SELECT id FROM notification WHERE dedupe_key = ? AND deleted_at IS NULL',
    [key],
  );
  return row ? String(row.id) : null;
}

// --- reading ------------------------------------------------------------------

export interface NoticeView {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly body: string | null;
  readonly severity: NoticeSeverity;
  readonly channel: NoticeChannel;
  readonly createdAt: string;
  readonly sentAt: string | null;
  readonly readAt: string | null;
  readonly action: { readonly view: string; readonly id: string | null } | null;
  readonly entityKind: string | null;
  readonly entityId: string | null;
}

const toView = (row: Record<string, unknown>): NoticeView => ({
  id: String(row.id),
  kind: String(row.kind),
  title: String(row.title),
  body: row.body === null || row.body === undefined ? null : String(row.body),
  severity: String(row.severity) as NoticeSeverity,
  channel: String(row.channel) as NoticeChannel,
  createdAt: String(row.created_at),
  sentAt: row.sent_at === null || row.sent_at === undefined ? null : String(row.sent_at),
  readAt: row.read_at === null || row.read_at === undefined ? null : String(row.read_at),
  action: parseJson<{ view: string; id: string | null } | null>(row.action_json, null),
  entityKind: row.entity_kind === null || row.entity_kind === undefined ? null : String(row.entity_kind),
  entityId: row.entity_id === null || row.entity_id === undefined ? null : String(row.entity_id),
});

export interface InboxQuery {
  readonly unreadOnly?: boolean;
  readonly limit?: number;
}

export interface Inbox {
  readonly notices: readonly NoticeView[];
  readonly unread: number;
}

/**
 * What there is to read.
 *
 * Only notices that have actually been delivered: one still held for quiet hours has not been
 * said yet, and showing it in the list would defeat the holding.
 */
export function inbox(app: AtlasApp, query: InboxQuery = {}): Inbox {
  const limit = Math.min(200, Math.max(1, Math.trunc(query.limit ?? 50)));
  const where = query.unreadOnly === true ? `AND read_at IS NULL AND ${STILL_TRUE}` : '';

  const notices = app.store.db
    .all<Record<string, unknown>>(
      `SELECT * FROM notification
        WHERE deleted_at IS NULL AND sent_at IS NOT NULL ${where}
        ORDER BY created_at DESC
        LIMIT ?`,
      query.unreadOnly === true ? [app.now, limit] : [limit],
    )
    .map(toView);

  const unread = num(
    app.store.db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM notification
        WHERE deleted_at IS NULL AND sent_at IS NOT NULL AND read_at IS NULL AND ${STILL_TRUE}`,
      [app.now],
    )?.n,
  );

  return { notices, unread };
}

/** Mark as read. Returns how many rows actually changed, so "already read" is not an error. */
export function markNoticesRead(app: AtlasApp, ids: readonly string[]): number {
  const wanted = ids.filter((id) => typeof id === 'string' && id.length > 0).slice(0, 200);
  if (wanted.length === 0) return 0;

  let changed = 0;
  app.store.transaction(() => {
    for (const id of wanted) {
      const before = app.store.db.get<{ read_at: string | null }>(
        'SELECT read_at FROM notification WHERE id = ? AND deleted_at IS NULL',
        [id],
      );
      if (!before || before.read_at !== null) continue;
      app.store.db.run('UPDATE notification SET read_at = ?, updated_at = ? WHERE id = ?', [
        app.now,
        app.now,
        id,
      ]);
      changed += 1;
    }
  });
  return changed;
}

/** Everything currently unread, marked read in one go. */
export function markAllRead(app: AtlasApp): number {
  const ids = app.store.db
    .all<{ id: string }>(
      'SELECT id FROM notification WHERE deleted_at IS NULL AND sent_at IS NOT NULL AND read_at IS NULL',
    )
    .map((row) => String(row.id));
  return markNoticesRead(app, ids);
}

// --- quiet hours ----------------------------------------------------------------

export function quietHours(app: AtlasApp): QuietHours {
  const row = app.store.db.get<{ value_json: string }>('SELECT value_json FROM setting WHERE key = ?', [
    QUIET_SETTING,
  ]);
  const stored = parseJson<Partial<QuietHours>>(row?.value_json, {});
  const from = Number(stored.fromMinute);
  const to = Number(stored.toMinute);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return DEFAULT_QUIET_HOURS;
  return { fromMinute: clampMinute(from), toMinute: clampMinute(to) };
}

export const quietHoursInput = z.object({
  fromMinute: z.number().int().min(0).max(1439),
  toMinute: z.number().int().min(0).max(1439),
});

export function setQuietHours(app: AtlasApp, input: unknown): Result<QuietHours, AtlasError> {
  const parsed = quietHoursInput.safeParse(input);
  if (!parsed.success) {
    return err(atlasError('validation_failed', 'quiet hours rejected', { cause: parsed.error }));
  }
  app.store.db.run(
    `INSERT INTO setting (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    [QUIET_SETTING, JSON.stringify(parsed.data), app.now],
  );
  return ok(parsed.data);
}

const clampMinute = (value: number): number => Math.min(1439, Math.max(0, Math.trunc(value)));

// --- reminders -------------------------------------------------------------------

export const reminderInput = z.object({
  entityKind: z.enum(['assessment', 'class_meeting', 'calendar_event']),
  /** `*` means every event of that kind — one row instead of ninety. */
  entityId: z.string().min(1).max(64).default('*'),
  offsetMinutes: z.number().int().min(0).max(24 * 60),
  channel: channel.default('push'),
  enabled: z.boolean().default(true),
});

export interface ReminderView {
  readonly id: string;
  readonly entityKind: string;
  readonly entityId: string;
  readonly offsetMinutes: number;
  readonly channel: NoticeChannel;
  readonly enabled: boolean;
}

const toReminder = (row: Record<string, unknown>): ReminderView => ({
  id: String(row.id),
  entityKind: String(row.entity_kind),
  entityId: String(row.entity_id),
  offsetMinutes: num(row.offset_minutes),
  channel: String(row.channel) as NoticeChannel,
  enabled: num(row.enabled) === 1,
});

export function listReminders(app: AtlasApp): ReminderView[] {
  return app.store
    .repo('reminder')
    .findAll()
    .map((row) => toReminder(row as Record<string, unknown>))
    .sort((a, b) => a.entityKind.localeCompare(b.entityKind) || a.offsetMinutes - b.offsetMinutes);
}

export function saveReminder(app: AtlasApp, input: unknown): Result<ReminderView, AtlasError> {
  const parsed = reminderInput.safeParse(input);
  if (!parsed.success) {
    return err(atlasError('validation_failed', 'reminder rejected', { cause: parsed.error }));
  }
  const rule = parsed.data;

  const existing = app.store.repo('reminder').findOne({
    entity_kind: rule.entityKind,
    entity_id: rule.entityId,
    offset_minutes: rule.offsetMinutes,
  });

  const values = {
    entity_kind: rule.entityKind,
    entity_id: rule.entityId,
    offset_minutes: rule.offsetMinutes,
    channel: rule.channel,
    enabled: rule.enabled ? 1 : 0,
  };

  const saved = existing
    ? app.store.repo('reminder').update(studentContext(app.now), String(existing.id), values as never)
    : app.store.repo('reminder').insert(studentContext(app.now), values as never);

  return isErr(saved) ? saved : ok(toReminder(saved.value as Record<string, unknown>));
}

export function deleteReminder(app: AtlasApp, id: string): Result<true, AtlasError> {
  const removed = app.store.repo('reminder').softDelete(studentContext(app.now), id);
  return isErr(removed) ? removed : ok(true);
}

const asRule = (rule: ReminderView): ReminderRule => ({
  id: rule.id,
  entityKind: rule.entityKind,
  entityId: rule.entityId,
  offsetMinutes: rule.offsetMinutes,
  channel: rule.channel,
  enabled: rule.enabled,
});

/**
 * What there is to be reminded of, from today on: the same expansion the day view and the alarms
 * use — a reminder that disagreed with the timetable on screen would be worse than no reminder.
 */
function reminderEvents(app: AtlasApp, days: number): ReminderEvent[] {
  const events: ReminderEvent[] = [];
  for (let d = 0; d < days; d++) {
    for (const commitment of commitmentsOn(app, addDays(app.today, d))) {
      // An optional class that gave way to another is not one to be reminded to leave for.
      if (commitment.yieldsTo !== null) continue;
      events.push({
        // An event the student put in the calendar has reminders of its own, set when it was made.
        entityKind: commitment.origin === 'event' ? 'calendar_event' : commitment.kind === 'exam' ? 'assessment' : 'class_meeting',
        entityId: commitment.id,
        title: commitment.title,
        at: commitment.startsAt,
      });
    }
  }
  return events;
}

// --- what the phone rings by itself --------------------------------------------------------------

/**
 * How far ahead the phone is handed its reminders. The phone rings them itself (the operating
 * system holds them), so a class tomorrow morning rings on time though the phone last saw the desk
 * tonight — and away from home it still rings what it was given.
 */
export const PHONE_REMINDER_HOURS = 40;

export interface PhoneReminder {
  readonly key: string;
  readonly kind: 'class' | 'exam' | 'event';
  readonly title: string;
  /** When to ring. */
  readonly at: IsoInstant;
  /** When the thing itself starts. */
  readonly startsAt: IsoInstant;
}

/** Every reminder the student asked for, in the hours ahead, for the phone to ring on its own. */
export function phoneReminders(app: AtlasApp): PhoneReminder[] {
  const rules = listReminders(app)
    .filter((rule) => rule.enabled && rule.channel === 'push')
    .map(asRule);
  if (rules.length === 0) return [];
  // An offset of a day plus the hours ahead: four days of events reach every firing.
  return remindersDue(rules, reminderEvents(app, 4), app.now, PHONE_REMINDER_HOURS * 60)
    .slice(0, 64)
    .map((firing) => ({
      key: firing.dedupeKey,
      kind: firing.event.entityKind === 'assessment' ? ('exam' as const) : firing.event.entityKind === 'calendar_event' ? ('event' as const) : ('class' as const),
      title: firing.event.title,
      at: firing.fireAt,
      startsAt: firing.event.at,
    }));
}

/**
 * The two reminders most students want, as two switches: before every class (how many minutes),
 * and before every exam (the day before and an hour before). Rules for one event stay as they are.
 */
export interface StandardReminders {
  readonly classes: number | null;
  readonly exams: boolean;
}

export const CLASS_REMINDER_MINUTES = [5, 10, 15, 30, 60] as const;
const EXAM_REMINDER_MINUTES = [24 * 60, 60] as const;

const standardInput = z
  .object({
    classes: z.union([z.null(), z.number().int().refine((n) => (CLASS_REMINDER_MINUTES as readonly number[]).includes(n))]),
    exams: z.boolean(),
  })
  .strict();

export function standardReminders(app: AtlasApp): StandardReminders {
  const every = listReminders(app).filter((rule) => rule.entityId === '*' && rule.enabled);
  const classes = every.find((rule) => rule.entityKind === 'class_meeting');
  return { classes: classes ? classes.offsetMinutes : null, exams: every.some((rule) => rule.entityKind === 'assessment') };
}

export function setStandardReminders(app: AtlasApp, raw: unknown): Result<StandardReminders, AtlasError> {
  const parsed = standardInput.safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', 'choose when to be reminded before classes and exams'));
  const { classes, exams } = parsed.data;
  return app.store.transaction(() => {
    for (const rule of listReminders(app)) {
      if (rule.entityId === '*' && (rule.entityKind === 'class_meeting' || rule.entityKind === 'assessment')) deleteReminder(app, rule.id);
    }
    if (classes !== null) saveReminder(app, { entityKind: 'class_meeting', entityId: '*', offsetMinutes: classes, channel: 'push' });
    if (exams) for (const offsetMinutes of EXAM_REMINDER_MINUTES) saveReminder(app, { entityKind: 'assessment', entityId: '*', offsetMinutes, channel: 'push' });
    return ok(standardReminders(app));
  });
}

// --- the sweep --------------------------------------------------------------------

export interface SweepReport {
  readonly raised: number;
  readonly sent: number;
  readonly held: number;
  readonly expired: number;
  readonly line: string;
}

/**
 * Everything the system decides to say, decided in one pass.
 *
 * Order matters: conditions are raised first so that anything true right now can go out in the
 * same sweep rather than a quarter of an hour later — a reminder that is fifteen minutes late is
 * a reminder for a bus that has gone.
 */
export function sweepNotices(app: AtlasApp): SweepReport {
  const raised = raiseStandingConditions(app) + materialiseReminders(app);
  const delivery = deliverDue(app);

  const parts: string[] = [];
  if (delivery.sent > 0) parts.push(`${delivery.sent} sent`);
  if (delivery.held > 0) parts.push(`${delivery.held} held`);
  if (delivery.expired > 0) parts.push(`${delivery.expired} expired unsent`);

  return {
    raised,
    ...delivery,
    line: parts.length > 0 ? parts.join(', ') + '.' : 'Nothing to say.',
  };
}

/**
 * Send what may be sent, hold what may not, and close what is no longer true.
 *
 * Delivery for `in_app` is the `sent_at` stamp itself — the desktop reads the inbox, so being
 * marked sent *is* being delivered. A `push` notice is stamped the same way and additionally
 * travels in the phone's bundle; the phone may be off, and a notice nobody's phone collected is
 * still in the inbox on the desk, which is the honest fallback.
 */
/**
 * A notice is said for as long as it is true. "2 reviews are due today" stops being true at
 * midnight; left unread, yesterday's and the day before's stood in the inbox and on the phone beside
 * today's — twenty copies of the same sentence, which is how a notice stops being read at all.
 */
const STILL_TRUE = '(expires_at IS NULL OR expires_at > ?)';

/** Delivered, never opened, and no longer true: closed as read at the moment it stopped being true. */
function settleExpired(app: AtlasApp): number {
  return Number(
    app.store.db.run(
      `UPDATE notification SET read_at = expires_at, updated_at = ?
        WHERE deleted_at IS NULL AND sent_at IS NOT NULL AND read_at IS NULL
          AND expires_at IS NOT NULL AND expires_at <= ?`,
      [app.now, app.now],
    )?.changes ?? 0,
  );
}

export function deliverDue(app: AtlasApp): { sent: number; held: number; expired: number } {
  settleExpired(app);
  const pending = app.store.db
    .all<Record<string, unknown>>(
      `SELECT id, severity, scheduled_for, expires_at, defer_until_break
         FROM notification
        WHERE deleted_at IS NULL AND sent_at IS NULL
        ORDER BY created_at`,
    )
    .map(
      (row): PendingNotice => ({
        id: String(row.id),
        severity: String(row.severity) as NoticeSeverity,
        scheduledFor: row.scheduled_for ? (String(row.scheduled_for) as IsoInstant) : null,
        expiresAt: row.expires_at ? (String(row.expires_at) as IsoInstant) : null,
        deferUntilBreak: num(row.defer_until_break) === 1,
      }),
    );

  if (pending.length === 0) return { sent: 0, held: 0, expired: 0 };

  const verdict = triageNotices(pending, {
    now: app.now,
    minuteOfDay: minuteOfDay(app, app.now),
    quiet: quietHours(app),
    inFocusSession: focusStatus(app) !== null,
  });

  app.store.transaction(() => {
    for (const id of verdict.send) {
      app.store.db.run('UPDATE notification SET sent_at = ?, updated_at = ? WHERE id = ?', [
        app.now,
        app.now,
        id,
      ]);
    }
    // Expired unsent: closed, and closed visibly. A row that simply vanished would leave nothing
    // to explain why the student was never told, which is the question they would actually ask.
    for (const id of verdict.expired) {
      app.store.db.run(
        `UPDATE notification
            SET deleted_at = ?, updated_at = ?,
                body = COALESCE(body || ' ', '') || '(Not delivered: no longer true by the time it could be sent.)'
          WHERE id = ?`,
        [app.now, app.now, id],
      );
    }
  });

  return { sent: verdict.send.length, held: verdict.hold.length, expired: verdict.expired.length };
}

/**
 * Turn the student's standing rules into rows for the window ahead.
 *
 * The events come from `commitmentsOn`, which is the same expansion the day view and the alarms
 * use — a reminder that disagreed with the timetable on screen would be worse than no reminder.
 */
function materialiseReminders(app: AtlasApp): number {
  const rules: ReminderRule[] = listReminders(app).map(asRule);
  if (rules.length === 0) return 0;

  // Today and tomorrow: an offset of a day plus a horizon of ninety minutes cannot reach further.
  const events = reminderEvents(app, 2);

  const byId = new Map(listReminders(app).map((rule) => [rule.id, rule]));
  let raised = 0;

  for (const firing of remindersDue(rules, events, app.now, REMINDER_HORIZON_MINUTES)) {
    const rule = byId.get(firing.ruleId);
    const result = raiseNotice(app, {
      kind: 'reminder',
      title: firing.event.title,
      body: `Starts in ${Math.max(1, Math.round((epochMs(firing.event.at) - epochMs(firing.fireAt)) / 60_000))} minutes.`,
      /*
       * Urgent, and therefore through the quiet window.
       *
       * This is the line that divides the two halves of the feature. A reminder is something the
       * student asked for, about a thing they chose, at a minute they chose — and a ninety-minute
       * warning for an eight o'clock lecture falls at half six, inside any sensible quiet window.
       * Holding it would deliver it after the lecture, which is not a quieter reminder but a
       * useless one. Quiet hours exist to govern the *unprompted* half: the review count, the
       * exam getting close, the congratulation. Those can wait until morning; this cannot.
       */
      severity: 'urgent',
      channel: rule?.channel ?? 'push',
      scheduledFor: firing.fireAt,
      expiresAt: firing.expiresAt,
      dedupeKey: firing.dedupeKey,
      entityKind: firing.event.entityKind,
      entityId: firing.event.entityId,
      action: { view: 'today', id: null },
    });
    if (result.ok && result.value.created) raised += 1;
  }

  return raised;
}

/**
 * The conditions worth mentioning unprompted.
 *
 * Deliberately few. Every one of these had to answer the same question: *if the student never
 * opened the application today, would they be worse off for not hearing this?* Anything that
 * fails that test is a thing to find on a screen, not a thing to be interrupted by.
 */
function raiseStandingConditions(app: AtlasApp): number {
  let raised = 0;
  const endOfDay = endOfLocalDay(app);

  // 1. Reviews falling due. The one condition where silence costs something irreversible: an
  //    interval that lapses cannot be un-lapsed, and the whole scheduling model assumes the
  //    review happened near the day it was planned for.
  const due = app.store
    .repo('sra_item')
    .findAll()
    .filter((row) => isDue(sraStateOf(row), app.now)).length;

  if (due > 0) {
    const result = raiseNotice(app, {
      kind: 'reviews_due',
      title: due === 1 ? '1 review is due today' : `${due} reviews are due today`,
      body: 'Recall decays on a schedule. These are the ones due to be tested before they slip.',
      severity: 'info',
      channel: 'push',
      dedupeKey: `reviews:${app.today}`,
      expiresAt: endOfDay,
      action: { view: 'study', id: null },
    });
    if (result.ok && result.value.created) raised += 1;
  }

  // 2. An exam close enough to act on, where the readiness says there is something to act on.
  //    The count of days is in the key, so it is restated each day as the number changes and not
  //    otherwise — a countdown that repeats hourly is a countdown nobody reads.
  for (const exam of upcomingAssessments(app, EXAM_HORIZON_DAYS)) {
    const readiness = readinessFor(app, exam.id);
    if (!readiness) continue;
    if (readiness.risk === 'low') continue;

    const result = raiseNotice(app, {
      kind: 'exam_risk',
      title: `${exam.title} in ${exam.daysOut === 0 ? 'less than a day' : exam.daysOut === 1 ? '1 day' : `${exam.daysOut} days`}`,
      body: readiness.summary,
      severity: readiness.risk === 'high' || readiness.risk === 'critical' ? 'warning' : 'info',
      channel: 'in_app',
      dedupeKey: `exam:${exam.id}:${exam.daysOut}`,
      expiresAt: exam.at,
      entityKind: 'assessment',
      entityId: exam.id,
      action: { view: 'exams', id: exam.id },
    });
    if (result.ok && result.value.created) raised += 1;
  }

  return raised;
}

interface UpcomingAssessment {
  readonly id: string;
  readonly title: string;
  readonly at: IsoInstant;
  readonly daysOut: number;
}

function upcomingAssessments(app: AtlasApp, withinDays: number): UpcomingAssessment[] {
  const nowMs = epochMs(app.now);
  const limitMs = nowMs + withinDays * 86_400_000;

  return app.store.db
    .all<{ id: string; title: string; scheduled_at: string }>(
      `SELECT id, title, scheduled_at FROM assessment
        WHERE deleted_at IS NULL AND scheduled_at IS NOT NULL
        ORDER BY scheduled_at`,
    )
    .flatMap((row) => {
      const at = instant(String(row.scheduled_at));
      const ms = epochMs(at);
      if (ms <= nowMs || ms > limitMs) return [];
      return [
        {
          id: String(row.id),
          title: String(row.title),
          at,
          daysOut: Math.floor((ms - nowMs) / 86_400_000),
        },
      ];
    });
}

// --- what the phone carries -------------------------------------------------------

/**
 * The notices the phone should show.
 *
 * Only `push`, only delivered, only unread: the desk's inbox is a record, the phone's is a
 * prompt, and a prompt that shows things already dealt with is one the student learns to swipe
 * away without reading.
 */
export function pushQueue(app: AtlasApp, limit = 20): NoticeView[] {
  return app.store.db
    .all<Record<string, unknown>>(
      `SELECT * FROM notification
        WHERE deleted_at IS NULL AND channel = 'push' AND sent_at IS NOT NULL AND read_at IS NULL AND ${STILL_TRUE}
        ORDER BY created_at DESC
        LIMIT ?`,
      [app.now, Math.min(50, Math.max(1, Math.trunc(limit)))],
    )
    .map(toView);
}

// --- small helpers -----------------------------------------------------------------

/** Minutes past local midnight, in the student's own zone. */
function minuteOfDay(app: AtlasApp, at: IsoInstant): number {
  const midnight = startOfDayInstant(app.today, app.clock.timeZone());
  const minutes = Math.floor((epochMs(at) - epochMs(midnight)) / 60_000);
  return ((minutes % 1440) + 1440) % 1440;
}

const endOfLocalDay = (app: AtlasApp): IsoInstant =>
  addMinutes(startOfDayInstant(app.today, app.clock.timeZone()), 24 * 60);
