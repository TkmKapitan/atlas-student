/**
 * What the phone carries, and what it brings back (§39, §53).
 *
 * The phone is not a small copy of the desktop. It is the surface for the four things that only
 * make sense in a pocket — the alarm, the journey, the notification, and the record of the trip
 * that was actually made — and one thing that makes a bus useful: something to read.
 *
 * The shape of this file is decided by a single fact: **at the moment the phone is needed, it is
 * usually offline.** The student is walking to the stop in the morning, on mobile data, and the
 * machine holding their academic history is asleep at home on a different network. So nothing here
 * is a live query from the phone's point of view. The desktop assembles everything the morning
 * will need into one bundle, the phone stores it and works from its own copy, and the reports go
 * back whenever the two can see each other again.
 *
 * That is also why the bundle is small and flat. It has to survive being written to a phone's
 * storage, read by an application that may be a version behind, and used with no chance to ask a
 * follow-up question.
 */

import { z } from 'zod';
import {
  ok,
  isErr,
  type Result,
  type AtlasError,
  type CalendarDate,
  type IsoInstant,
} from '@atlas/contracts';
import { runwayView } from './runway.ts';
import { questBoard, type QuestBoard } from './quests.ts';
import type { AtlasApp } from './app.ts';
import { syncAlarms, type AlarmView } from './travel.ts';
import { planCommute, type CommutePlan } from './journey.ts';
import { commuteFor, recordObservation, observationInput } from './commute.ts';
import { todaysMission } from './mission.ts';
import { listNotes } from './notes.ts';
import { pushQueue, phoneReminders, type PhoneReminder } from './notifications.ts';
import { num } from './util.ts';

/** How many notes travel. Enough to read on a bus, not the whole notebook over a phone network. */
const NOTES_IN_BUNDLE = 40;

/** A stop the phone can name without asking anything. */
export interface BundleStop {
  readonly externalId: string;
  readonly name: string;
  readonly role: string;
  /** Which way the buses on this side go for the student: towards campus, towards home, or both. */
  readonly towards: 'campus' | 'home' | 'both' | null;
  /** The lines with departures from this stop in the imported timetable, most frequent first. */
  readonly lines: readonly string[];
}

export interface BundleNote {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly tags: readonly string[];
  readonly updatedAt: string;
}

export interface BundleTask {
  readonly id: string;
  readonly title: string;
  readonly minutes: number;
  readonly done: boolean;
}

/**
 * Something the system decided to say, travelling with the bundle.
 *
 * Only what is unread and meant for a phone. The desk keeps the full record; the phone gets the
 * prompt, and a prompt listing things already dealt with is one the student learns to dismiss
 * without reading — which costs the next one too.
 */
export interface BundleNotice {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly body: string | null;
  readonly severity: string;
  readonly at: string;
}

export interface PhoneBundle {
  readonly generatedAt: IsoInstant;
  readonly date: CalendarDate;
  readonly timeZone: string;
  /** What the phone should ring, and the reasoning behind each one. */
  readonly alarms: readonly AlarmView[];
  /** Which bus, where to change, and the latest moment it is still safe to leave. */
  readonly journey: CommutePlan | null;
  /** Why there is no journey, when there is none. Silence would read as "nothing to do". */
  readonly journeyNote: string | null;
  readonly stops: readonly BundleStop[];
  readonly mission: {
    readonly headline: string;
    readonly minutes: number;
    readonly tasks: readonly BundleTask[];
  } | null;
  readonly commute: { readonly summary: string; readonly typicalMinutes: number | null } | null;
  readonly notes: readonly BundleNote[];
  readonly notices: readonly BundleNotice[];
  /** What to do now and where each course stands — Today, for the pocket. */
  readonly runway: BundleRunway;
  /** The reminders of the hours ahead, for the phone to ring by itself. */
  readonly upcoming: readonly PhoneReminder[];
  /** The day's quests and the boss — the same board as the desk's Today. */
  readonly quests: QuestBoard;
}

export interface BundleRunway {
  readonly steps: readonly { readonly kind: string; readonly title: string; readonly detail: string; readonly course: string | null }[];
  readonly courses: readonly {
    readonly code: string;
    readonly title: string;
    readonly weeks: readonly { readonly weekNo: number; readonly state: string }[];
    readonly learned: number;
    readonly taught: number;
    readonly minutesNeeded: number;
    readonly minutesPerDay: number | null;
    readonly nextExam: { readonly title: string; readonly at: string; readonly daysAway: number } | null;
  }[];
  readonly cards: { readonly due: number; readonly fresh: number };
  readonly today: { readonly cards: number; readonly answers: number; readonly readings: number; readonly recalls: number };
  readonly streakDays: number;
  readonly undated: number;
  readonly daysOfWork: number | null;
}

function withQuests(app: AtlasApp): { runway: BundleRunway; quests: QuestBoard } {
  const view = runwayView(app);
  return { runway: bundleRunway(view), quests: questBoard(app, view) };
}

function bundleRunway(view: ReturnType<typeof runwayView>): BundleRunway {
  return {
    steps: view.steps.map((s) => ({ kind: s.kind, title: s.title, detail: s.detail, course: s.course })),
    courses: view.courses
      .filter((c) => !c.exempt && c.weeks.length > 0)
      .map((c) => ({
        code: c.code ?? c.title,
        title: c.title,
        weeks: c.weeks.map((w) => ({ weekNo: w.weekNo, state: w.state })),
        learned: c.weeks.filter((w) => w.state === 'learned').length,
        taught: c.weeks.length,
        minutesNeeded: c.minutesNeeded,
        minutesPerDay: c.minutesPerDay,
        nextExam: c.nextExam,
      })),
    cards: view.cards,
    today: view.today,
    streakDays: view.streakDays,
    undated: view.undated.length,
    daysOfWork: view.daysOfWork,
  };
}

/**
 * Everything the phone needs for one day, assembled here where the data is.
 *
 * Alarms are synced rather than read, so what the phone rings is what the current journey says —
 * a bundle fetched at midnight and one fetched at seven should not disagree about when to get up.
 */
export function phoneBundle(app: AtlasApp, on?: CalendarDate): PhoneBundle {
  const date = on ?? app.today;

  const alarms = syncAlarms(app, date);
  const mission = todaysMission(app);

  const arriveBy = alarms.ok ? alarms.value[0] : undefined;
  const journey = arriveBy
    ? planCommute(app, { date, arriveByMinute: minuteOfDay(app, arriveBy.targetAt) })
    : null;

  const commute = commuteFor(app, { direction: 'to_campus', on: date });

  return {
    generatedAt: app.now,
    date,
    timeZone: app.clock.timeZone(),
    alarms: alarms.ok ? alarms.value : [],
    journey: journey && journey.ok ? journey.value : null,
    journeyNote: journeyNote(alarms.ok ? alarms.value : [], journey),
    stops: bundleStops(app),
    mission: mission.ok
      ? {
          headline: mission.value.summary,
          minutes: mission.value.totalEstMinutes,
          tasks: mission.value.tasks.slice(0, 12).map((task) => ({
            id: task.id,
            title: task.title,
            minutes: task.estMinutes,
            done: task.state === 'done',
          })),
        }
      : null,
    commute: commute
      ? {
          summary: commute.note,
          typicalMinutes: commute.prediction.allowMinutes,
        }
      : null,
    notes: listNotes(app, { limit: NOTES_IN_BUNDLE }).map((note) => ({
      id: note.id,
      title: note.title,
      body: note.body,
      tags: note.tags,
      updatedAt: note.updatedAt,
    })),
    notices: pushQueue(app).map((notice) => ({
      id: notice.id,
      kind: notice.kind,
      title: notice.title,
      body: notice.body,
      severity: notice.severity,
      at: notice.sentAt ?? notice.createdAt,
    })),
    upcoming: phoneReminders(app),
    ...withQuests(app),
  };
}

/**
 * Why there is nothing to catch.
 *
 * A phone that shows an empty screen on a day with no lecture looks broken, and a student who
 * thinks the app is broken checks the timetable themselves — which is the habit this is meant to
 * replace.
 */
function journeyNote(
  alarms: readonly AlarmView[],
  journey: Result<CommutePlan, AtlasError> | null,
): string | null {
  if (alarms.length === 0) return 'Nothing to be anywhere for today.';
  if (journey === null) return 'Nothing to be anywhere for today.';
  if (!journey.ok) return journey.error.message;
  return null;
}

/** Minutes past local midnight for an instant, in the student's own time zone. */
function minuteOfDay(app: AtlasApp, at: IsoInstant): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: app.clock.timeZone(),
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(at));

  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  return hour * 60 + minute;
}

/**
 * The stops the student watches, with the names *they* gave them.
 *
 * The watch list rather than the operator's catalogue: "Nergis" is one of eleven thousand
 * stops in İzmir and one of the few that matter to this student, and the label they typed is the one
 * they will recognise on a form early in the morning.
 */
function bundleStops(app: AtlasApp): BundleStop[] {
  return app.store.db
    .all<{ external_id: string; label: string; role: string; towards: string | null }>(
      `SELECT external_id, label, role, towards
         FROM transit_stop_watch
        WHERE deleted_at IS NULL
        ORDER BY role, label`,
    )
    .map((row) => ({
      externalId: row.external_id,
      name: row.label,
      role: row.role,
      towards: row.towards === 'campus' || row.towards === 'home' || row.towards === 'both' ? row.towards : null,
      lines: app.store.db
        .all<{ line: string }>(
          `SELECT line, COUNT(*) AS n FROM transit_departure WHERE deleted_at IS NULL AND stop_external_id = ? GROUP BY line ORDER BY n DESC LIMIT 12`,
          [row.external_id],
        )
        .map((l) => l.line),
    }));
}

// --- what the phone brings back ----------------------------------------------

/**
 * A trip reported from the phone.
 *
 * The same shape the desktop records, plus the phone's own reference for it. Everything else the
 * phone knows — which stop, when it reached it, when it boarded, which transfer it used — is
 * already in that form, because the form was written for the phone in the first place.
 */
export const phoneReport = observationInput.extend({
  clientRef: z.string().min(8).max(64),
});

export const phoneReports = z.object({
  reports: z.array(phoneReport).min(1).max(50),
});

export interface ReportOutcome {
  readonly clientRef: string;
  readonly state: 'recorded' | 'duplicate' | 'refused';
  readonly id: string | null;
  /** For a refusal: what was wrong, so the phone can show it rather than retrying forever. */
  readonly message: string | null;
  /** For a recorded trip: whether a bus was missed, which is the thing worth saying back. */
  readonly verdict: string | null;
}

/**
 * Take a batch of trips from the phone.
 *
 * Each is judged on its own. One malformed report in a queue of eight must not cost the other
 * seven — the phone would keep resending the batch, the same one would keep failing, and a week
 * of commuting would never reach the model that needs it.
 *
 * A repeat is not an error. It is what a queue does, and the honest answer is "already have it".
 */
export function receiveReports(
  app: AtlasApp,
  input: z.infer<typeof phoneReports>,
): Result<ReportOutcome[], AtlasError> {
  const out: ReportOutcome[] = [];

  for (const report of input.reports) {
    const existing = app.store.db.get<{ id: string }>(
      'SELECT id FROM journey_observation WHERE client_ref = ?',
      [report.clientRef],
    );
    if (existing) {
      out.push({
        clientRef: report.clientRef,
        state: 'duplicate',
        id: String(existing.id),
        message: null,
        verdict: null,
      });
      continue;
    }

    const recorded = recordObservation(app, report);
    if (isErr(recorded)) {
      out.push({
        clientRef: report.clientRef,
        state: 'refused',
        id: null,
        message: recorded.error.message,
        verdict: null,
      });
      continue;
    }

    out.push({
      clientRef: report.clientRef,
      state: 'recorded',
      id: recorded.value.id,
      message: null,
      verdict: recorded.value.boarding?.verdict ?? null,
    });
  }

  return ok(out);
}

/** How many trips the phone has contributed. Shown on the desktop's device list. */
export function reportsFromPhone(app: AtlasApp): number {
  const row = app.store.db.get<{ n: number }>(
    'SELECT COUNT(*) AS n FROM journey_observation WHERE client_ref IS NOT NULL AND deleted_at IS NULL',
  );
  return num(row?.n);
}
