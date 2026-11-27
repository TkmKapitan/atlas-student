/**
 * Travel service tests.
 *
 * The arithmetic is covered in the kernel. What these check is the part that has to be right
 * for the arithmetic to mean anything: that a weekly timetable becomes the correct Tuesday,
 * that an unmeasurable journey is reported rather than costed at zero, that an estimate is
 * still labelled an estimate by the time it reaches an alarm — and, the whole point of the
 * stage, that a day spent travelling produces a smaller plan than a day spent at home.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type IsoInstant, type Clock } from '@atlas/contracts';
import { studentContext } from '@atlas/store';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import {
  ensureProfile,
  createInstitution,
  createTerm,
  createCourse,
  addAssessment,
  addLocation,
  addClassMeeting,
  listClassMeetings,
} from './setup.ts';
import { buildMission } from './mission.ts';
import { setHome, getHome, commitmentsOn, dayView, dayCapacity, syncAlarms, weekAhead } from './travel.ts';

/** A Tuesday in the middle of term, at six in the morning. */
const START = instant('2026-10-20T06:00:00.000Z');
const TUESDAY = calendarDate('2026-10-20');
const at = (hhmm: string): IsoInstant => instant(`2026-10-20T${hhmm}:00.000Z`);

const HOME = { latitude: 41.0, longitude: 29.0 };
const MAIN = { latitude: 41.03, longitude: 29.03 };
const ANNEXE = { latitude: 41.06, longitude: 29.07 };

function movableClock(from: IsoInstant): Clock & { set(at: string): void } {
  let at = from;
  return {
    now: () => at,
    timeZone: () => 'UTC',
    today: () => calendarDate(at.slice(0, 10)),
    set(next: string) {
      at = instant(next);
    },
  };
}

let app: AtlasApp;
let clock: ReturnType<typeof movableClock>;
let courseId: string;
let mainId: string;
let annexeId: string;

beforeEach(() => {
  clock = movableClock(START);
  const opened = AtlasApp.open({
    dbPath: ':memory:',
    skipGuard: true,
    autoBackup: false,
    clock,
    registry: new ProviderRegistry(0),
  });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;

  ensureProfile(app, {
    displayName: 'Test Student',
    timeZone: 'UTC',
    dailyCapacityMin: 240,
    prepMinutes: 45,
    bufferMinutes: 10,
  });

  const inst = createInstitution(app, { name: 'Test University' });
  if (isErr(inst)) throw new Error(inst.error.message);
  const term = createTerm(app, inst.value, {
    name: 'Fall 2026',
    kind: 'fall',
    startsOn: calendarDate('2026-09-21'),
    endsOn: calendarDate('2027-01-15'),
    week1StartsOn: calendarDate('2026-09-21'),
  });
  if (isErr(term)) throw new Error(term.error.message);
  const course = createCourse(app, term.value, { title: 'Calculus I', priorityWeight: 1 });
  if (isErr(course)) throw new Error(course.error.message);
  courseId = course.value;

  const main = addLocation(app, inst.value, { name: 'Main Campus', latitude: MAIN.latitude, longitude: MAIN.longitude });
  if (isErr(main)) throw new Error(main.error.message);
  mainId = main.value;

  const annexe = addLocation(app, inst.value, {
    name: 'Science Annexe',
    latitude: ANNEXE.latitude,
    longitude: ANNEXE.longitude,
  });
  if (isErr(annexe)) throw new Error(annexe.error.message);
  annexeId = annexe.value;
});

afterEach(() => {
  app?.close();
});

const home = (over: Partial<Parameters<typeof setHome>[1]> = {}) => {
  const r = setHome(app, {
    label: 'Home',
    address: null,
    latitude: HOME.latitude,
    longitude: HOME.longitude,
    mode: 'transit',
    ...over,
  });
  if (isErr(r)) throw new Error(r.error.message);
  return r.value;
};

const lecture = (startMinute: number, endMinute: number, locationId: string | null = mainId) => {
  const r = addClassMeeting(app, courseId, {
    kind: 'lecture',
    weekday: 2, // Tuesday
    startMinute,
    endMinute,
    locationId,
    startsOn: null,
    endsOn: null,
  });
  if (isErr(r)) throw new Error(r.error.message);
  return r.value;
};

describe('home', () => {
  it('round-trips, and knows when it cannot be measured', () => {
    expect(getHome(app)).toBeNull();

    home({ latitude: null, longitude: null });
    expect(getHome(app)!.hasCoordinates).toBe(false);

    home();
    const saved = getHome(app)!;
    expect(saved.hasCoordinates).toBe(true);
    expect(saved.mode).toBe('transit');
  });

  it('refuses to store a home before there is a student', () => {
    const bare = AtlasApp.open({
      dbPath: ':memory:',
      skipGuard: true,
      autoBackup: false,
      clock,
      registry: new ProviderRegistry(0),
    });
    if (isErr(bare)) throw new Error(bare.error.message);
    try {
      expect(isErr(setHome(bare.value, { label: 'Home', address: null, latitude: null, longitude: null, mode: 'walk' }))).toBe(true);
    } finally {
      bare.value.close();
    }
  });

  it(`does not overwrite the rest of the profile preferences it did not set`, () => {
    const repo = app.store.repo('student_profile');
    const row = repo.findAll({ limit: 1 })[0]!;
    app.store.db.run('UPDATE student_profile SET preferences_json = ? WHERE id = ?', [
      JSON.stringify({ theme: 'dark' }),
      String(row.id),
    ]);

    home();
    const after = JSON.parse(String(repo.findAll({ limit: 1 })[0]!.preferences_json)) as {
      theme?: string;
    };
    expect(after.theme).toBe('dark');
  });
});

describe('turning a timetable into a Tuesday', () => {
  it('puts a weekly class on its own weekday and nowhere else', () => {
    lecture(9 * 60, 11 * 60);

    expect(commitmentsOn(app, TUESDAY)).toHaveLength(1);
    expect(commitmentsOn(app, calendarDate('2026-10-21'))).toHaveLength(0);
    expect(commitmentsOn(app, TUESDAY)[0]!.startsAt).toBe(instant('2026-10-20T09:00:00.000Z'));
  });

  it('respects a class that only runs for part of the term', () => {
    const r = addClassMeeting(app, courseId, {
      kind: 'lab',
      weekday: 2,
      startMinute: 14 * 60,
      endMinute: 17 * 60,
      locationId: annexeId,
      startsOn: calendarDate('2026-11-01'),
      endsOn: null,
    });
    if (isErr(r)) throw new Error(r.error.message);

    expect(commitmentsOn(app, TUESDAY)).toHaveLength(0);
    expect(commitmentsOn(app, calendarDate('2026-11-03'))).toHaveLength(1);
  });

  it('cancels the lectures on a holiday but not the exam', () => {
    // A university does not reschedule your final because the lecture theatre is shut.
    lecture(9 * 60, 11 * 60);
    const exam = addAssessment(app, courseId, {
      title: 'Midterm',
      kind: 'midterm',
      weightPct: 30,
      scheduledAt: instant('2026-10-20T13:00:00.000Z'),
      durationMin: 90,
    });
    if (isErr(exam)) throw new Error(exam.error.message);

    app.store.repo('academic_calendar_event').insert(
      studentContext(app.now),
      {
        kind: 'holiday',
        title: 'Republic Day',
        starts_at: instant('2026-10-20T00:00:00.000Z'),
        ends_at: instant('2026-10-20T23:59:00.000Z'),
        all_day: 1,
      } as never,
    );

    const on = commitmentsOn(app, TUESDAY);
    expect(on).toHaveLength(1);
    expect(on[0]!.kind).toBe('exam');
  });

  it('gives an exam with no stated length a real block of time rather than none', () => {
    const exam = addAssessment(app, courseId, {
      title: 'Quiz',
      kind: 'quiz',
      weightPct: 10,
      scheduledAt: instant('2026-10-20T13:00:00.000Z'),
      durationMin: null,
    });
    if (isErr(exam)) throw new Error(exam.error.message);

    const on = commitmentsOn(app, TUESDAY)[0]!;
    expect(Date.parse(on.endsAt) - Date.parse(on.startsAt)).toBeGreaterThan(0);
  });

  it('leaves the timetable alone outside term dates', () => {
    lecture(9 * 60, 11 * 60);
    expect(commitmentsOn(app, calendarDate('2027-06-15'))).toHaveLength(0);
    expect(listClassMeetings(app)).toHaveLength(1);
  });
});

/** The journey between two commitments, as opposed to the one from home. */
const hopAfter = (view: ReturnType<typeof dayView>, hhmm: string) => {
  const after = at(hhmm);
  const trip = view.shape.trips.find((t) => t.toCommitmentId !== null && t.departAt > after);
  if (!trip) throw new Error(`no journey departing after ${hhmm}`);
  return trip;
};

describe('the day the student is actually going to have', () => {
  it('costs the commute and takes it out of the day', () => {
    home();
    lecture(9 * 60, 12 * 60);
    lecture(15 * 60, 18 * 60);

    const view = dayView(app);
    expect(view.shape.commitments).toHaveLength(2);
    expect(view.shape.travelMinutes).toBeGreaterThan(0);
    expect(view.shape.effectiveCapacityMinutes).toBeLessThan(240);
    expect(view.departure).not.toBeNull();
    expect(view.departure!.wakeAt < instant('2026-10-20T09:00:00.000Z')).toBe(true);
  });

  it('leaves an empty day at full capacity, and does not inflate it', () => {
    home();
    const view = dayView(app);
    expect(view.shape.effectiveCapacityMinutes).toBe(240);
    expect(view.note).toMatch(/Nothing scheduled/);
  });

  it('says so rather than guessing when there is no home to leave from', () => {
    lecture(9 * 60, 12 * 60);

    const view = dayView(app);
    expect(view.shape.unknownJourneys).toBeGreaterThan(0);
    expect(view.shape.travelMinutes).toBe(0);
    expect(view.departure).toBeNull();
    expect(view.note).toMatch(/No home address set/);
  });

  it('says so when the home has no coordinates to measure from', () => {
    home({ latitude: null, longitude: null });
    lecture(9 * 60, 12 * 60);

    const view = dayView(app);
    expect(view.shape.unknownJourneys).toBe(1);
    expect(view.note).toMatch(/no coordinates/);
  });

  it('never calls an estimate live, all the way to the screen', () => {
    home();
    lecture(9 * 60, 12 * 60);

    const view = dayView(app);
    expect(view.shape.worstFreshness).toBe('estimated');
    expect(view.departure!.freshness).toBe('estimated');
    expect(view.departure!.rationale.summary).toMatch(/estimated, not looked up/);
  });

  it('reports two classes on different campuses that cannot both be reached', () => {
    home();
    lecture(9 * 60, 11 * 60, mainId);
    lecture(11 * 60 + 5, 13 * 60, annexeId);

    const view = dayView(app);
    expect(view.shape.conflicts).toHaveLength(1);
    expect(view.shape.conflicts[0]!.kind).toBe('not_enough_travel_time');
  });

  it('does not invent a journey between two classes in the same room', () => {
    home();
    lecture(9 * 60, 11 * 60, mainId);
    lecture(13 * 60, 15 * 60, mainId);

    const view = dayView(app);
    expect(view.shape.conflicts).toHaveLength(0);
    expect(view.shape.unknownJourneys).toBe(0);
    // Home to campus and campus to home. The walk between two lectures in one room is not one.
    expect(view.shape.trips).toHaveLength(2);
  });

  it('walks across a campus rather than catching a bus to the next building', () => {
    // A transit estimate would charge a two-minute hop a twelve-minute wait it never pays, and
    // then offer the minutes back as revisable commute time.
    home({ mode: 'transit' });
    const nextDoor = addLocation(app, null, {
      name: 'Library',
      latitude: MAIN.latitude + 0.002,
      longitude: MAIN.longitude + 0.002,
    });
    if (isErr(nextDoor)) throw new Error(nextDoor.error.message);

    lecture(9 * 60, 11 * 60, mainId);
    lecture(13 * 60, 15 * 60, nextDoor.value);

    const hop = hopAfter(dayView(app), '11:00');
    expect(hop.travel.legs?.[0]?.mode).toBe('walk');
    expect(hop.travel.reviewableMinutes).toBe(0);
  });

  it('does not send the student on an hour-long walk to a satellite campus', () => {
    // The annexe is several kilometres off. Calling that a walk turns a routine afternoon into
    // an impossible one — and the conflict it invents would be the system's own fault.
    home({ mode: 'transit' });
    lecture(9 * 60, 11 * 60, mainId);
    lecture(13 * 60, 15 * 60, annexeId);

    const view = dayView(app);
    const hop = hopAfter(view, '11:00');

    expect(hop.travel.legs?.[0]?.mode).toBe('transit');
    expect(hop.travel.minutes).toBeLessThan(60);
    expect(view.shape.conflicts).toHaveLength(0);
  });

  it('offers the commute for review without adding it to the day', () => {
    // The student travels by bus, so the journey is time they could revise in.
    home({ mode: 'transit' });
    lecture(9 * 60, 12 * 60);

    const view = dayView(app);
    expect(view.shape.reviewableMinutes).toBeGreaterThan(0);
    expect(view.shape.effectiveCapacityMinutes).toBeLessThanOrEqual(240);
  });
});

describe('what the planner is told', () => {
  it('reduces the day and explains the reduction', () => {
    home();
    lecture(9 * 60, 13 * 60);
    lecture(14 * 60, 19 * 60);

    const capacity = dayCapacity(app);
    expect(capacity.reduced).toBe(true);
    expect(capacity.effectiveMinutes).toBeLessThan(capacity.capacityMinutes);
    expect(capacity.reason).toMatch(/travel/);
  });

  it('does not reduce a day with nothing in it', () => {
    home();
    const capacity = dayCapacity(app);
    expect(capacity.reduced).toBe(false);
    expect(capacity.effectiveMinutes).toBe(240);
  });

  it('sizes the actual mission to the day, and says why it is smaller', () => {
    home();
    lecture(9 * 60, 13 * 60);
    lecture(14 * 60, 19 * 60);

    const built = buildMission(app, true);
    if (isErr(built)) throw new Error(built.error.message);
    expect(built.value.capacityMinutes).toBeLessThan(240);
    expect(built.value.summary).toMatch(/travel/);
  });

  it('plans the full day when the student is not going anywhere', () => {
    home();
    const built = buildMission(app, true);
    if (isErr(built)) throw new Error(built.error.message);
    expect(built.value.capacityMinutes).toBe(240);
  });
});

describe('the alarm', () => {
  it('writes one wake-up with the journey it was derived from', () => {
    home();
    lecture(9 * 60, 12 * 60);

    const r = syncAlarms(app);
    if (isErr(r)) throw new Error(r.error.message);
    expect(r.value).toHaveLength(1);

    const alarm = r.value[0]!;
    expect(alarm.wakeAt < alarm.departAt).toBe(true);
    expect(alarm.departAt < alarm.targetAt).toBe(true);
    expect(alarm.freshness).toBe('estimated');
    expect(alarm.marginMinutes).toBeGreaterThan(0);

    const plan = app.store.db.all('SELECT * FROM travel_plan') as { data_freshness: string }[];
    expect(plan).toHaveLength(1);
    expect(plan[0]!.data_freshness).toBe('estimated');
  });

  it('rewrites rather than duplicating when the day is recomputed', () => {
    home();
    lecture(9 * 60, 12 * 60);

    syncAlarms(app);
    syncAlarms(app);

    expect(app.store.repo('alarm').count({ state: 'scheduled' })).toBe(1);
  });

  it(`cancels the day alarm when the class it stood for is gone`, () => {
    home();
    const meetingId = lecture(9 * 60, 12 * 60);
    syncAlarms(app);
    expect(app.store.repo('alarm').count({ state: 'scheduled' })).toBe(1);

    app.store.repo('class_meeting').softDelete(studentContext(app.now), meetingId);
    const r = syncAlarms(app);
    if (isErr(r)) throw new Error(r.error.message);

    expect(r.value).toHaveLength(0);
    expect(app.store.repo('alarm').count({ state: 'scheduled' })).toBe(0);
  });

  it(`leaves another day alarm alone`, () => {
    home();
    lecture(9 * 60, 12 * 60);
    const wednesday = addClassMeeting(app, courseId, {
      kind: 'lecture',
      weekday: 3,
      startMinute: 10 * 60,
      endMinute: 12 * 60,
      locationId: mainId,
      startsOn: null,
      endsOn: null,
    });
    if (isErr(wednesday)) throw new Error(wednesday.error.message);

    syncAlarms(app, calendarDate('2026-10-21'));
    syncAlarms(app, TUESDAY);

    expect(app.store.repo('alarm').count({ state: 'scheduled' })).toBe(2);
  });

  it('writes no alarm when there is no journey it can time', () => {
    lecture(9 * 60, 12 * 60); // no home set

    const r = syncAlarms(app);
    if (isErr(r)) throw new Error(r.error.message);
    expect(r.value).toHaveLength(0);
    expect(app.store.repo('alarm').count({ state: 'scheduled' })).toBe(0);
  });

  it('tells the student they are late rather than that they are fine', () => {
    home();
    lecture(9 * 60, 12 * 60);
    clock.set('2026-10-20T08:55:00.000Z');

    const r = syncAlarms(app);
    if (isErr(r)) throw new Error(r.error.message);
    expect(r.value[0]!.status).toBe('late');
    expect(r.value[0]!.why).toMatch(/past the time to leave/);
  });
});

describe('the week ahead', () => {
  it('shows seven days, with the travelling ones smaller than the rest', () => {
    home();
    lecture(9 * 60, 13 * 60);
    lecture(14 * 60, 19 * 60);

    const week = weekAhead(app);
    expect(week).toHaveLength(7);
    expect(week[0]!.date).toBe(TUESDAY);

    const tuesday = week[0]!;
    const wednesday = week[1]!;
    expect(tuesday.commitments).toBe(2);
    expect(wednesday.commitments).toBe(0);
    expect(tuesday.effectiveMinutes).toBeLessThan(wednesday.effectiveMinutes);
    expect(tuesday.wakeAt).not.toBeNull();
    expect(wednesday.wakeAt).toBeNull();
  });
});

describe('a course the student does not have to attend', () => {
  const optionalCourse = (title: string): string => {
    const r = createCourse(app, null, { title, priorityWeight: 1, attendanceRequired: false });
    if (isErr(r)) throw new Error(r.error.message);
    return r.value;
  };

  const meeting = (course: string, start: number, end: number, extra: { online?: boolean } = {}) => {
    const r = addClassMeeting(app, course, {
      kind: 'lecture',
      weekday: 2,
      startMinute: start,
      endMinute: end,
      locationId: extra.online ? null : mainId,
      startsOn: null,
      endsOn: null,
      ...extra,
    });
    if (isErr(r)) throw new Error(r.error.message);
    return r.value;
  };

  it('is still on the calendar, but gives the slot to the class that takes a register', () => {
    home();
    lecture(9 * 60, 11 * 60);
    const optional = meeting(optionalCourse('Physics (exempt)'), 9 * 60, 11 * 60);

    const day = commitmentsOn(app, TUESDAY);
    expect(day).toHaveLength(2);
    const exempt = day.find((c) => c.id === optional)!;
    expect(exempt.attendanceRequired).toBe(false);
    expect(exempt.yieldsTo).toMatch(/Calculus I/);

    // Planned, travelled to and woken up for as if it were not there.
    const view = dayView(app, TUESDAY);
    expect(view.commitments).toHaveLength(2);
    expect(view.shape.commitments.map((c) => c.id)).not.toContain(optional);
  });

  it('is planned like any other class when nothing clashes with it', () => {
    home();
    const optional = meeting(optionalCourse('Physics (exempt)'), 13 * 60, 15 * 60);

    expect(commitmentsOn(app, TUESDAY)[0]!.yieldsTo).toBeNull();
    expect(dayView(app, TUESDAY).shape.commitments.map((c) => c.id)).toEqual([optional]);
  });

  it('needs no journey when it is held online', () => {
    home();
    meeting(optionalCourse('Turkish (online)'), 9 * 60, 11 * 60, { online: true });

    const view = dayView(app, TUESDAY);
    expect(view.commitments[0]!.online).toBe(true);
    expect(view.commitments[0]!.locationLabel).toBe('Online');
    expect(view.shape.trips).toHaveLength(0);
    expect(view.shape.unknownJourneys).toBe(0);
  });
});
