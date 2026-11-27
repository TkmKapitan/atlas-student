/**
 * When the system is allowed to speak, and when it must wait or shut up entirely.
 *
 * The arithmetic of an interruption, kept here for the same reason every other decision is: it
 * has to be testable without a clock, a phone, or a Tuesday. "It rang at half past three in the
 * morning" is not something to discover in production.
 *
 * Four rules, in the order they are applied, and each of them is a way of *not* sending
 * something:
 *
 *   1. **Expired notices are never delivered, at any severity.** Most of what this system has to
 *      say is only true for a while. "Leave in ten minutes" is advice at 07:05 and a lie at
 *      midnight, and a lie delivered by a machine that knows the time teaches the student that
 *      the times in this application are decoration. Late is not a lesser form of on time.
 *   2. **A notice scheduled for later is not due**, which is obvious and is written down because
 *      the sweep runs every quarter of an hour and would otherwise fire everything it can see.
 *   3. **Nothing interrupts a focus session that asked not to be interrupted.** A session is the
 *      one part of the day the system is trying to protect; announcing an achievement in the
 *      middle of it costs more attention than the achievement is worth (§45). It is held, not
 *      dropped — the difference between deferring a thing and losing it.
 *   4. **Quiet hours, which `urgent` overrides.** The override is the entire reason severity
 *      exists. A wake-up alarm for an eight-o'clock lecture is due at half six, inside anybody's
 *      quiet window, and a quiet-hours rule that silenced it would silence the single most
 *      valuable thing the phone does. So the rule is not "never at night" but "nothing at night
 *      that could equally well be said at breakfast".
 *
 * Held notices come back with **how long** they are held for, because a queue that says only
 * "not now" cannot be shown to anybody, and a student who cannot see why the system is quiet
 * assumes it is broken.
 */

import { addMinutes, epochMs, type IsoInstant } from '@atlas/contracts';

/** How loudly a thing may be said. `urgent` is the only level that ignores quiet hours. */
export type NoticeSeverity = 'info' | 'warning' | 'urgent';

/** Where it goes. The phone is a different surface, not a louder one. */
export type NoticeChannel = 'in_app' | 'push';

const DAY_MINUTES = 24 * 60;

/**
 * A window in which the machine keeps quiet, in minutes past local midnight.
 *
 * It wraps: `23:00 → 07:00` is `{ from: 1380, to: 420 }`, and the wrap is the normal case rather
 * than the edge one, which is why it is handled first and tested first.
 */
export interface QuietHours {
  readonly fromMinute: number;
  readonly toMinute: number;
}

/**
 * Eleven at night to seven in the morning.
 *
 * Not a guess about this student: it is the window in which an interruption costs sleep, and
 * sleep is an input to everything else the system measures. It is overridable, and `urgent`
 * passes through it regardless.
 */
export const DEFAULT_QUIET_HOURS: QuietHours = { fromMinute: 23 * 60, toMinute: 7 * 60 };

const wrap = (minute: number): number => ((Math.trunc(minute) % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;

/** Whether a given minute of the local day falls inside the quiet window. */
export function inQuietHours(minuteOfDay: number, quiet: QuietHours = DEFAULT_QUIET_HOURS): boolean {
  const from = wrap(quiet.fromMinute);
  const to = wrap(quiet.toMinute);
  const at = wrap(minuteOfDay);

  // An empty window is not "always quiet" — it is the student switching the feature off.
  if (from === to) return false;
  return from < to ? at >= from && at < to : at >= from || at < to;
}

/**
 * How many minutes until the machine may speak again.
 *
 * Zero when it already may. Never a whole day: a window that covers everything is treated as no
 * window at all by `inQuietHours`, so this is only ever called on a real one.
 */
export function minutesUntilAllowed(
  minuteOfDay: number,
  quiet: QuietHours = DEFAULT_QUIET_HOURS,
): number {
  if (!inQuietHours(minuteOfDay, quiet)) return 0;
  const to = wrap(quiet.toMinute);
  const at = wrap(minuteOfDay);
  return at < to ? to - at : DAY_MINUTES - at + to;
}

// --- deciding what goes out now ----------------------------------------------

/** A notice waiting to be delivered, reduced to the five facts that decide whether it may be. */
export interface PendingNotice {
  readonly id: string;
  readonly severity: NoticeSeverity;
  /** When it becomes due. Null means "as soon as it was raised". */
  readonly scheduledFor: IsoInstant | null;
  /** When it stops being true. Null means it does not go stale. */
  readonly expiresAt: IsoInstant | null;
  /** Achievement toasts and the like: true things that can wait for a natural break (§45). */
  readonly deferUntilBreak: boolean;
}

export interface DeliveryContext {
  readonly now: IsoInstant;
  /** Minutes past local midnight, supplied by the caller — the kernel has no timezone database. */
  readonly minuteOfDay: number;
  readonly quiet: QuietHours;
  /** Whether the student is inside a focus session right now. */
  readonly inFocusSession: boolean;
}

export type HoldReason = 'not_yet' | 'focus_session' | 'quiet_hours';

export interface HeldNotice {
  readonly id: string;
  readonly reason: HoldReason;
  /** How long the hold is expected to last, so the wait can be shown rather than guessed at. */
  readonly minutes: number;
}

export interface Delivery {
  readonly send: readonly string[];
  readonly hold: readonly HeldNotice[];
  /** No longer true. These are closed unsent, and the reason is recorded rather than implied. */
  readonly expired: readonly string[];
}

/** Sort into what goes now, what waits, and what has stopped being true. */
export function triageNotices(
  pending: readonly PendingNotice[],
  ctx: DeliveryContext,
): Delivery {
  const nowMs = epochMs(ctx.now);
  const send: string[] = [];
  const hold: HeldNotice[] = [];
  const expired: string[] = [];

  for (const notice of pending) {
    if (notice.expiresAt !== null && epochMs(notice.expiresAt) <= nowMs) {
      expired.push(notice.id);
      continue;
    }

    if (notice.scheduledFor !== null) {
      const dueMs = epochMs(notice.scheduledFor);
      if (dueMs > nowMs) {
        hold.push({
          id: notice.id,
          reason: 'not_yet',
          minutes: Math.max(1, Math.round((dueMs - nowMs) / 60_000)),
        });
        continue;
      }
    }

    // Urgent is defined as "worth the interruption", and a focus session is an interruption
    // the student has explicitly asked to be protected from — so it is checked first, and
    // urgent still passes: nothing in a session is worth missing the bus for.
    if (notice.deferUntilBreak && ctx.inFocusSession && notice.severity !== 'urgent') {
      hold.push({ id: notice.id, reason: 'focus_session', minutes: 0 });
      continue;
    }

    if (notice.severity !== 'urgent' && inQuietHours(ctx.minuteOfDay, ctx.quiet)) {
      hold.push({
        id: notice.id,
        reason: 'quiet_hours',
        minutes: minutesUntilAllowed(ctx.minuteOfDay, ctx.quiet),
      });
      continue;
    }

    send.push(notice.id);
  }

  return { send, hold, expired };
}

// --- turning standing rules into single firings ------------------------------

/** "Tell me `offsetMinutes` before anything of this kind happens." */
export interface ReminderRule {
  readonly id: string;
  readonly entityKind: string;
  readonly entityId: string;
  readonly offsetMinutes: number;
  readonly channel: NoticeChannel;
  readonly enabled: boolean;
}

/** Something with a time on it that a rule may be attached to: an exam, a class, a task. */
export interface ReminderEvent {
  readonly entityKind: string;
  readonly entityId: string;
  readonly title: string;
  readonly at: IsoInstant;
}

export interface ReminderFiring {
  readonly ruleId: string;
  readonly event: ReminderEvent;
  readonly fireAt: IsoInstant;
  /** The event itself: once it has started, a reminder about it is no longer a reminder. */
  readonly expiresAt: IsoInstant;
  /** One per occurrence, so a sweep that runs every quarter-hour states it once. */
  readonly dedupeKey: string;
}

/**
 * How late a firing may be and still be worth sending.
 *
 * A laptop that was shut for the afternoon comes back with a sweep that could fire everything it
 * missed. Twenty minutes is the width of "you have just missed the moment I meant to tell you"; a
 * reminder later than that is about something the student is already late for, and telling them
 * so is not help, it is commentary.
 */
export const REMINDER_LATE_GRACE_MINUTES = 20;

/**
 * Which rules should produce a notice in the window ahead.
 *
 * Deterministic in its ordering — by the moment it fires, then by the key — because two
 * notifications raised in a different order on two machines would sync as two different histories
 * of the same day.
 */
export function remindersDue(
  rules: readonly ReminderRule[],
  events: readonly ReminderEvent[],
  now: IsoInstant,
  horizonMinutes: number,
): ReminderFiring[] {
  const nowMs = epochMs(now);
  const horizonMs = nowMs + Math.max(0, horizonMinutes) * 60_000;
  const earliestMs = nowMs - REMINDER_LATE_GRACE_MINUTES * 60_000;

  const out: ReminderFiring[] = [];

  for (const rule of rules) {
    if (!rule.enabled) continue;

    for (const event of events) {
      if (event.entityKind !== rule.entityKind) continue;
      // A rule names either one thing ("this exam") or a whole kind ("every class"), and the
      // wildcard is what makes "remind me before every lecture" one row instead of ninety.
      if (rule.entityId !== '*' && rule.entityId !== event.entityId) continue;

      const eventMs = epochMs(event.at);
      if (eventMs <= nowMs) continue;

      const fireAt = addMinutes(event.at, -Math.abs(rule.offsetMinutes));
      const fireMs = epochMs(fireAt);
      if (fireMs > horizonMs || fireMs < earliestMs) continue;

      out.push({
        ruleId: rule.id,
        event,
        fireAt,
        expiresAt: event.at,
        dedupeKey: `reminder:${rule.id}:${event.at}`,
      });
    }
  }

  return out.sort(
    (a, b) => epochMs(a.fireAt) - epochMs(b.fireAt) || a.dedupeKey.localeCompare(b.dedupeKey),
  );
}
