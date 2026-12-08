/**
 * Travel as a use-case (spec §13, §14).
 *
 * The kernel does the arithmetic; this file finds the numbers to do it with. Three jobs:
 * resolve a journey between two places, turn a weekly timetable into a specific Tuesday, and
 * hand the planner a capacity figure that reflects the day the student is actually going to
 * have rather than the one their profile describes.
 *
 * The rule that shapes every decision here is §13's: never present estimated data as live.
 * With no routing provider configured — the normal state of a local-first system — every
 * journey is a straight-line estimate, and it is labelled `estimated` all the way to the
 * screen. Nothing upgrades a label, and no model is asked to improve one, because a model's
 * opinion about a bus timetable it has never seen is not fresher data; it is the same guess
 * with the provenance filed off (§56, §60).
 *
 * Two places will not be measurable at all: an address nobody has entered, a home never set.
 * Those journeys are counted and reported rather than costed at zero, because a day that looks
 * free and an alarm that is quietly wrong are worse than an admission of ignorance.
 */

import {
  ok,
  isErr,
  newId,
  instant,
  addDays,
  startOfDayInstant,
  toCalendarDate,
  weekday,
  type Result,
  type AtlasError,
  type CalendarDate,
  type IsoInstant,
  type DataFreshnessValue,
} from '@atlas/contracts';
import { systemContext } from '@atlas/store';
import {
  planDay,
  estimateFromCoordinates,
  haversineKm,
  constants,
  type Commitment,
  type DayShape,
  type Departure,
  type TravelEstimate,
  type TravelMode,
} from '@atlas/kernel';
import type { AtlasApp } from './app.ts';
import { activeTerm, getLocation, listClassMeetings, type CampusLocation } from './setup.ts';
import { commuteFor } from './commute.ts';
import { getHome, type Home } from './home.ts';
import { num, txResult } from './util.ts';
import { colourOf, type EventColour } from './event-colour.ts';

export { setHome, getHome, homeInput, type Home, type HomeInput } from './home.ts';

/** How long an exam blocks out when nobody has said. Long enough not to under-book a morning. */
const DEFAULT_ASSESSMENT_MINUTES = 120;

// --- journeys ----------------------------------------------------------------

export interface Place {
  readonly key: string;
  readonly label: string;
  readonly latitude: number | null;
  readonly longitude: number | null;
}

const placeOfHome = (home: Home | null): Place | null =>
  home ? { key: 'home', label: home.label, latitude: home.latitude, longitude: home.longitude } : null;

const placeOfLocation = (location: CampusLocation): Place => ({
  key: location.id,
  label: location.building ? `${location.name} (${location.building})` : location.name,
  latitude: location.latitude,
  longitude: location.longitude,
});

/**
 * What it takes to get from one place to another.
 *
 * `null` has two meanings and the caller must distinguish them, so it does not return null:
 * `{ estimate: null, samePlace: true }` is no journey, and `{ estimate: null, samePlace:
 * false }` is a journey nobody can measure. Collapsing those two into one falsy value is
 * exactly how an unmeasurable commute becomes a free one.
 */
export function journeyBetween(
  from: Place | null,
  to: Place | null,
  mode: TravelMode,
): { estimate: TravelEstimate | null; samePlace: boolean } {
  if (!from || !to) return { estimate: null, samePlace: false };
  if (from.key === to.key) return { estimate: null, samePlace: true };
  if (
    from.latitude === null ||
    from.longitude === null ||
    to.latitude === null ||
    to.longitude === null
  ) {
    return { estimate: null, samePlace: false };
  }

  const a = { latitude: from.latitude, longitude: from.longitude };
  const b = { latitude: to.latitude, longitude: to.longitude };

  // A student who buses in from home does not board a bus to cross to the science block, and a
  // transit estimate would charge that hop a twelve-minute wait it never pays — then offer the
  // minutes back as revisable commute time. But a satellite campus five kilometres off is not a
  // walk either, and calling it one turns a routine afternoon into an impossible one. So the
  // stated mode is how they reach campus, and a short hop within it is on foot.
  const shortHopOnCampus =
    from.key !== 'home' && to.key !== 'home' && haversineKm(a, b) <= constants.CAMPUS_WALK_LIMIT_KM;

  return {
    estimate: estimateFromCoordinates(a, b, shortHopOnCampus ? 'walk' : mode),
    samePlace: false,
  };
}

// --- the day -----------------------------------------------------------------

export interface DayCommitment {
  readonly id: string;
  readonly kind: 'class' | 'exam' | 'other';
  readonly title: string;
  readonly courseId: string | null;
  readonly startsAt: IsoInstant;
  readonly endsAt: IsoInstant;
  readonly locationId: string | null;
  readonly locationLabel: string | null;
  /**
   * Where the commitment is defined, so a calendar can say what clicking it will do: a class is
   * edited on Courses, an exam on its course, and only an event the student put in the calendar
   * themselves can be moved or deleted from the calendar.
   */
  readonly origin: 'meeting' | 'assessment' | 'event';
  /** The colour the student painted an event of their own; absent for everything else. */
  readonly colour?: EventColour | null;
  /** False only for a class of a course the student is exempt from attending. */
  readonly attendanceRequired: boolean;
  /** Held online: nothing to travel to. */
  readonly online: boolean;
  /**
   * Set when this is an optional class that clashes with something that is not: the title of what
   * gets the slot. Such a class is still returned — the student wants to know it is on — but the
   * day is planned, travelled to and woken up for as if it were not.
   */
  readonly yieldsTo: string | null;
}

export interface DayView {
  readonly date: CalendarDate;
  readonly home: Home | null;
  readonly commitments: readonly DayCommitment[];
  readonly shape: DayShape;
  /** Set when the day has somewhere to be and the journey to it can be measured. */
  readonly departure: Departure | null;
  readonly note: string;
}

/**
 * Everything that is already spoken for on a given date.
 *
 * Class meetings recur weekly; assessments are one-off. A holiday cancels the recurring ones
 * and leaves the one-off ones alone, which is the honest reading — a university does not
 * reschedule your final because the lecture theatre is shut.
 */
export function commitmentsOn(app: AtlasApp, date: CalendarDate): DayCommitment[] {
  const zone = app.clock.timeZone();
  const dayStart = startOfDayInstant(date, zone);
  const out: DayCommitment[] = [];

  const courses = new Map(app.store.repo('course').findAll().map((c) => [String(c.id), c]));
  const labelOf = (locationId: string | null): string | null => {
    if (!locationId) return null;
    const location = getLocation(app, locationId);
    return location ? placeOfLocation(location).label : null;
  };

  if (!isHoliday(app, date) && withinTerm(app, date)) {
    for (const meeting of listClassMeetings(app)) {
      if (meeting.weekday !== weekday(date)) continue;
      if (meeting.startsOn && date < meeting.startsOn) continue;
      if (meeting.endsOn && date > meeting.endsOn) continue;
      const course = courses.get(meeting.courseId);
      if (!course || num(course.archived) === 1) continue;

      out.push({
        id: meeting.id,
        kind: 'class',
        title: `${String(course.title)} — ${meeting.kind}`,
        courseId: meeting.courseId,
        startsAt: instant(Date.parse(dayStart) + meeting.startMinute * 60_000),
        endsAt: instant(Date.parse(dayStart) + meeting.endMinute * 60_000),
        locationId: meeting.online ? null : meeting.locationId,
        locationLabel: meeting.online ? 'Online' : labelOf(meeting.locationId),
        origin: 'meeting',
        attendanceRequired: num(course.attendance_required, 1) === 1,
        online: meeting.online,
        yieldsTo: null,
      });
    }
  }

  for (const row of app.store.repo('assessment').findAll()) {
    if (!row.scheduled_at) continue;
    const startsAt = String(row.scheduled_at) as IsoInstant;
    if (toCalendarDate(startsAt, zone) !== date) continue;
    const course = courses.get(String(row.course_id));

    out.push({
      id: String(row.id),
      kind: 'exam',
      title: course ? `${String(course.title)} — ${String(row.title)}` : String(row.title),
      courseId: row.course_id === null ? null : String(row.course_id),
      startsAt,
      // `num(null, fallback)` is 0, not the fallback — Number(null) is a perfectly finite zero.
      // Left alone, an exam nobody had timed would block out no minutes at all, and the day's
      // plan would allow for everything except the exam.
      endsAt: instant(
        Date.parse(startsAt) +
          (row.duration_min === null ? DEFAULT_ASSESSMENT_MINUTES : num(row.duration_min, DEFAULT_ASSESSMENT_MINUTES)) *
            60_000,
      ),
      locationId: row.location_id === null ? null : String(row.location_id),
      locationLabel: labelOf(row.location_id === null ? null : String(row.location_id)),
      origin: 'assessment',
      attendanceRequired: true,
      online: false,
      yieldsTo: null,
    });
  }

  /*
   * Things the student put in the calendar themselves — a dentist at two, a study group at six.
   *
   * Timed ones are real commitments: they take minutes out of the day and the journey to them is
   * planned like any other, which is the point of writing them down here rather than in a phone's
   * calendar that ATLAS cannot see. All-day ones take no minutes and need no journey, so they are
   * left to the calendar to show as a banner rather than blocking out a day that is still free.
   */
  for (const row of app.store.repo('academic_calendar_event').findOrThrow({ kind: 'personal' })) {
    if (num(row.approved) !== 1 || num(row.all_day) === 1) continue;
    const startsAt = String(row.starts_at) as IsoInstant;
    if (toCalendarDate(startsAt, zone) !== date) continue;
    const endsAt = (row.ends_at === null ? instant(Date.parse(startsAt) + 60 * 60_000) : String(row.ends_at)) as IsoInstant;
    const locationId = row.location_id === null ? null : String(row.location_id);

    out.push({
      id: String(row.id),
      kind: 'other',
      title: String(row.title),
      courseId: row.course_id === null ? null : String(row.course_id),
      startsAt,
      endsAt,
      locationId,
      locationLabel: labelOf(locationId),
      origin: 'event',
      colour: colourOf(row.colour),
      attendanceRequired: true,
      online: false,
      yieldsTo: null,
    });
  }

  return giveWay(out).sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.id.localeCompare(b.id));
}

/**
 * Let an optional class step aside for anything it clashes with that is not optional.
 *
 * The student's rule, in their words: show the exempt course like any other, and when it clashes,
 * the course that takes attendance comes first. So an exempt class that overlaps a required class,
 * an exam or something they wrote in the calendar is kept and labelled, and everything downstream —
 * the journey, the day's capacity, the alarm, the reminders — reads `yieldsTo` and plans around the
 * other one. Two optional classes on top of each other are left alone; there is no rule for which
 * of those matters more, and inventing one would be deciding for them.
 */
export function giveWay(commitments: readonly DayCommitment[]): DayCommitment[] {
  const overlaps = (a: DayCommitment, b: DayCommitment): boolean =>
    a.startsAt < b.endsAt && b.startsAt < a.endsAt;
  const optional = (c: DayCommitment): boolean => c.kind === 'class' && !c.attendanceRequired;

  return commitments.map((c) => {
    if (!optional(c)) return c;
    const winner = commitments.find((other) => other !== c && !optional(other) && overlaps(c, other));
    return winner ? { ...c, yieldsTo: winner.title } : c;
  });
}

const isHoliday = (app: AtlasApp, date: CalendarDate): boolean => {
  const zone = app.clock.timeZone();
  return app.store
    .repo('academic_calendar_event')
    .findOrThrow([{ column: 'kind', op: 'in', value: ['holiday', 'break'] }])
    .some((row) => {
      const start = toCalendarDate(String(row.starts_at) as IsoInstant, zone);
      const end = toCalendarDate(String(row.ends_at ?? row.starts_at) as IsoInstant, zone);
      return date >= start && date <= end;
    });
};

const withinTerm = (app: AtlasApp, date: CalendarDate): boolean => {
  const term = activeTerm(app);
  return !term || (date >= term.startsOn && date <= term.endsOn);
};

/** The day, shaped: journeys resolved, capacity reduced, conflicts named. */
export function dayView(app: AtlasApp, on?: CalendarDate): DayView {
  const date = on ?? app.today;
  const zone = app.clock.timeZone();
  const home = getHome(app);
  const mode: TravelMode = home?.mode ?? 'walk';
  const profile = app.store.repo('student_profile').findAll({ limit: 1 })[0];

  const commitments = commitmentsOn(app, date);
  // What the day is planned around: everything except the optional classes that gave way.
  const attended = commitments.filter((c) => c.yieldsTo === null);
  const homePlace = placeOfHome(home);

  // What the student's own trips say the home-to-campus leg costs. It replaces the
  // straight-line guess for that one journey — and only that one, because it is the only
  // journey they have ever recorded. A hop between two lecture theatres has no history.
  const measured = commuteFor(app, { direction: 'to_campus', on: date }).prediction;
  const measuredHome = commuteFor(app, { direction: 'to_home', on: date }).prediction;
  const isReal = (basis: string): boolean => basis === 'this_weekday' || basis === 'all_days';
  const useMeasured = isReal(measured.basis);

  let previous: Place | null = homePlace;
  const planned: Commitment[] = attended.map((c) => {
    if (c.online) {
      // Attended from wherever the student already is: no journey, and the position is unchanged.
      return {
        id: c.id,
        title: c.title,
        kind: c.kind,
        startsAt: c.startsAt,
        endsAt: c.endsAt,
        locationId: null,
        travelFrom: null,
        travelUnknown: false,
      };
    }
    const location = c.locationId ? getLocation(app, c.locationId) : null;
    const here = location ? placeOfLocation(location) : null;
    const fromHome = previous?.key === 'home';
    const journey =
      fromHome && useMeasured
        ? {
            estimate: {
              minutes: measured.minutes,
              freshness: 'observed' as const,
              // The margin the prediction worked out from the spread of real mornings. Pricing
              // it by the freshness table instead would throw away the most useful thing the
              // observations contain.
              knownMarginMinutes: measured.marginMinutes,
              legs: [],
              provider: 'observations',
            },
            samePlace: false,
          }
        : journeyBetween(previous, here, mode);
    // Only advance the position when we know where the student ended up; otherwise the next
    // journey would be measured from a place they were never established to have reached.
    if (here) previous = here;

    return {
      id: c.id,
      title: c.title,
      kind: c.kind,
      startsAt: c.startsAt,
      endsAt: c.endsAt,
      locationId: c.locationId,
      travelFrom: journey.estimate,
      travelUnknown: journey.estimate === null && !journey.samePlace,
    };
  });

  // The evening trip is its own journey with its own history — heavier traffic, a different
  // line, and a wait that is nothing like the morning's. Predicting it from the way in would be
  // a guess dressed as a measurement.
  const homeward = isReal(measuredHome.basis)
    ? {
        estimate: {
          minutes: measuredHome.minutes,
          freshness: 'observed' as const,
          knownMarginMinutes: measuredHome.marginMinutes,
          legs: [],
          provider: 'observations',
        },
        samePlace: false,
      }
    : journeyBetween(previous, homePlace, mode);

  const shape = planDay({
    date,
    now: app.now,
    dayStartsAt: startOfDayInstant(date, zone),
    commitments: planned,
    travelHome: homeward.estimate,
    capacityMinutes: num(profile?.daily_capacity_min, 180),
    prepMinutes: num(profile?.prep_minutes_default, 45),
    bufferMinutes: num(profile?.buffer_minutes_default, 10),
  });

  return {
    date,
    home,
    commitments,
    shape,
    departure: shape.firstDeparture,
    note: noteFor(shape, home),
  };
}

function noteFor(shape: DayShape, home: Home | null): string {
  if (shape.commitments.length === 0) return 'Nothing scheduled — the day is yours to plan.';
  if (!home) {
    return 'No home address set, so none of today’s journeys can be timed. Set one and the day’s plan will account for getting there.';
  }
  if (!home.hasCoordinates) {
    return 'Your home address has no coordinates, so journeys cannot be measured. Add them and today’s capacity will account for the commute.';
  }
  if (shape.unknownJourneys > 0) {
    return `${shape.unknownJourneys} of today’s journeys has nowhere to measure to — add coordinates to those rooms and the day will be costed properly.`;
  }
  return shape.rationale.summary;
}

// --- what the planner asks for -----------------------------------------------

export interface DayCapacity {
  readonly capacityMinutes: number;
  readonly effectiveMinutes: number;
  readonly travelMinutes: number;
  readonly committedMinutes: number;
  readonly awayMinutes: number;
  readonly fatigueMinutes: number;
  readonly reviewableMinutes: number;
  readonly reduced: boolean;
  readonly reason: string;
}

/**
 * How much study today can hold.
 *
 * Called by the planner in place of reading the profile directly. It only ever lowers the
 * figure: capacity is a limit on effort as well as on time, and an empty Sunday is not a
 * fifteen-hour study day.
 */
export function dayCapacity(app: AtlasApp, on?: CalendarDate): DayCapacity {
  const view = dayView(app, on);
  const shape = view.shape;
  const reduced = shape.effectiveCapacityMinutes < shape.capacityMinutes;

  // Which of the two limits actually bound matters to the student: "you have run out of hours"
  // and "you will be too tired to use the hours you have" call for different responses.
  const outOfTime = shape.availableMinutes < shape.capacityMinutes - shape.fatigueMinutes;

  return {
    capacityMinutes: shape.capacityMinutes,
    effectiveMinutes: Math.round(shape.effectiveCapacityMinutes),
    travelMinutes: shape.travelMinutes,
    committedMinutes: shape.committedMinutes,
    awayMinutes: shape.awayMinutes,
    fatigueMinutes: shape.fatigueMinutes,
    reviewableMinutes: shape.reviewableMinutes,
    reduced,
    reason: !reduced
      ? `Today has room for the full ${shape.capacityMinutes} min.`
      : outOfTime
        ? `${Math.round(shape.committedMinutes)} min of commitments and ${Math.round(shape.travelMinutes)} min of travel leave ${Math.round(shape.effectiveCapacityMinutes)} min, not ${shape.capacityMinutes}.`
        : `${Math.round(shape.awayMinutes)} min out of the house, ${Math.round(shape.travelMinutes)} min of it travel, cuts today to ${Math.round(shape.effectiveCapacityMinutes)} min rather than ${shape.capacityMinutes}.`,
  };
}

// --- alarms ------------------------------------------------------------------

export interface AlarmView {
  readonly id: string;
  readonly commitmentId: string;
  readonly title: string;
  readonly targetAt: IsoInstant;
  readonly wakeAt: IsoInstant;
  readonly departAt: IsoInstant;
  readonly travelMinutes: number;
  readonly marginMinutes: number;
  readonly freshness: DataFreshnessValue;
  readonly status: Departure['status'];
  readonly why: string;
}

/**
 * Write the day's wake-up, together with the journey it was derived from.
 *
 * The `travel_plan` row is not a cache — a straight-line estimate is cheap enough to recompute
 * and a stale one is a missed lecture. It is the audit record for the alarm: what was believed
 * about the journey at the moment the alarm was set, including how good that belief was. An
 * alarm whose reasoning cannot be reconstructed is one the student is entitled to ignore.
 */
export function syncAlarms(app: AtlasApp, on?: CalendarDate): Result<AlarmView[], AtlasError> {
  return txResult(app.store, () => {
    const date = on ?? app.today;
    const view = dayView(app, date);
    const ctx = systemContext(app.now);
    const out: AlarmView[] = [];

    const first = view.shape.commitments.find((c) => c.travelFrom !== null);
    const departure = view.departure;
    if (!first || !first.travelFrom || !departure) {
      // Nowhere to be, or nowhere measurable: cancel today's alarms rather than leaving one
      // ringing for a class that is no longer on the timetable.
      cancelAlarmsOn(app, date, null);
      return ok(out);
    }

    const planId = newId();
    app.store.db.run(
      `INSERT INTO travel_plan (id, origin_json, destination_location_id, depart_at, arrive_by,
         legs_json, duration_min, provider, data_freshness, computed_at, valid_until)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        planId,
        JSON.stringify({ kind: 'home', label: view.home?.label ?? 'Home' }),
        first.locationId,
        departure.departAt,
        departure.targetArrivalAt,
        JSON.stringify(departure.travel.legs ?? []),
        departure.travel.minutes,
        departure.travel.provider ?? null,
        departure.travel.freshness,
        app.now,
        first.startsAt,
      ],
    );

    const source = view.commitments.find((c) => c.id === first.id);
    const isExam = source?.kind === 'exam';
    const existing = app.store
      .repo('alarm')
      .findOne(isExam ? { assessment_id: first.id } : { class_meeting_id: first.id });

    const values = {
      class_meeting_id: isExam ? null : first.id,
      assessment_id: isExam ? first.id : null,
      target_at: first.startsAt,
      wake_at: departure.wakeAt,
      prep_minutes: Math.round(departure.prepMinutes),
      buffer_minutes: Math.round(departure.bufferMinutes),
      travel_plan_id: planId,
      state: 'scheduled',
    };

    const saved = existing
      ? app.store.repo('alarm').update(ctx, String(existing.id), values as never)
      : app.store.repo('alarm').insert(ctx, values as never);
    if (isErr(saved)) return saved;

    cancelAlarmsOn(app, date, String(saved.value.id));

    out.push({
      id: String(saved.value.id),
      commitmentId: first.id,
      title: source?.title ?? first.title,
      targetAt: first.startsAt,
      wakeAt: departure.wakeAt,
      departAt: departure.departAt,
      travelMinutes: departure.travel.minutes,
      marginMinutes: departure.travel.marginMinutes,
      freshness: departure.freshness,
      status: departure.status,
      why: departure.rationale.summary,
    });

    return ok(out);
  });
}

/**
 * Retire any other alarm standing for this same day.
 *
 * Scoped to the day on purpose: a blanket sweep would cancel next Tuesday's alarm every time
 * today's was recomputed. The day's own alarms are the only ones this call has any business
 * knowing about — a class that has moved, an exam that has been rescheduled, a lecture whose
 * location was filled in so the alarm now belongs to a different commitment.
 */
function cancelAlarmsOn(app: AtlasApp, date: CalendarDate, keepAlarmId: string | null): void {
  const ctx = systemContext(app.now);
  const zone = app.clock.timeZone();

  for (const row of app.store.repo('alarm').findOrThrow({ state: 'scheduled' })) {
    if (String(row.id) === keepAlarmId) continue;
    if (toCalendarDate(String(row.target_at) as IsoInstant, zone) !== date) continue;
    app.store.repo('alarm').update(ctx, String(row.id), { state: 'cancelled' } as never);
  }
}

// --- the week ----------------------------------------------------------------

export interface WeekDay {
  readonly date: CalendarDate;
  readonly commitments: number;
  readonly committedMinutes: number;
  readonly travelMinutes: number;
  readonly effectiveMinutes: number;
  readonly conflicts: number;
  readonly wakeAt: IsoInstant | null;
}

/**
 * Seven days at a glance.
 *
 * Worth having because the interesting travel facts are weekly, not daily: the day with two
 * campuses in it, the morning that needs a 06:20 alarm, the afternoon that looks free and is
 * not. A student who sees that on Sunday can move something.
 */
export function weekAhead(app: AtlasApp, from?: CalendarDate): WeekDay[] {
  const start = from ?? app.today;
  const out: WeekDay[] = [];
  for (let i = 0; i < 7; i++) {
    const date = addDays(start, i);
    const shape = dayView(app, date).shape;
    out.push({
      date,
      commitments: shape.commitments.length,
      committedMinutes: shape.committedMinutes,
      travelMinutes: shape.travelMinutes,
      effectiveMinutes: shape.effectiveCapacityMinutes,
      conflicts: shape.conflicts.length,
      wakeAt: shape.firstDeparture?.wakeAt ?? null,
    });
  }
  return out;
}
