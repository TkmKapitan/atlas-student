/**
 * Travel-math tests.
 *
 * The behaviours worth pinning are the ones a calendar gets wrong. An estimate must cost more
 * slack than a live figure, and the two numbers must stay separable. A day with lectures in it
 * must not claim to hold as much study as a day without. And a gap too short to study in must
 * not be counted as study time, because that is exactly the minute-by-minute optimism this
 * engine exists to remove.
 */

import { describe, it, expect } from 'vitest';
import { instant, calendarDate, type IsoInstant } from '@atlas/contracts';
import {
  priceTravel,
  planDeparture,
  planDay,
  estimateFromCoordinates,
  haversineKm,
  type Commitment,
  type TravelEstimate,
} from './travel.ts';
import { TRAVEL_MARGIN_CAP_MIN, MIN_STUDY_BLOCK_MIN } from './constants.ts';

const DAY = calendarDate('2026-10-20');
const MIDNIGHT = instant('2026-10-20T00:00:00.000Z');
const at = (hhmm: string): IsoInstant => instant(`2026-10-20T${hhmm}:00.000Z`);

const travel = (minutes: number, freshness: TravelEstimate['freshness'] = 'live'): TravelEstimate => ({
  minutes,
  freshness,
});

const lecture = (over: Partial<Commitment> & Pick<Commitment, 'id' | 'startsAt' | 'endsAt'>): Commitment => ({
  title: over.id,
  kind: 'class',
  locationId: 'main',
  travelFrom: null,
  ...over,
});

describe('pricing an estimate', () => {
  it('charges an estimate more slack than a live figure for the same journey', () => {
    // §13: the rule is usually read as a labelling rule. The behaviour is what makes it real —
    // a guess and a live reading must not produce the same alarm.
    const live = priceTravel(travel(40, 'live'));
    const guess = priceTravel(travel(40, 'unknown'));

    expect(guess.marginMinutes).toBeGreaterThan(live.marginMinutes);
    expect(guess.allowMinutes).toBeGreaterThan(live.allowMinutes);
  });

  it('keeps the margin separate from the travel time', () => {
    // "22 minutes plus 6 because this is a guess", never an invented 28.
    const priced = priceTravel(travel(22, 'estimated'));
    expect(priced.minutes).toBe(22);
    expect(priced.allowMinutes).toBe(priced.minutes + priced.marginMinutes);
  });

  it('gives a short walk a usable floor rather than a percentage of nothing', () => {
    // 25% of four minutes is one minute, which is not a margin.
    const priced = priceTravel(travel(4, 'estimated'));
    expect(priced.marginMinutes).toBeGreaterThanOrEqual(6);
  });

  it('caps the slack, and says it did', () => {
    // Padding a two-hour unknown journey by 48 minutes teaches the student to ignore alarms.
    const priced = priceTravel(travel(120, 'unknown'));
    expect(priced.marginMinutes).toBe(TRAVEL_MARGIN_CAP_MIN);
    expect(priced.marginCapped).toBe(true);
  });

  it('counts only the legs a student could actually read on', () => {
    const priced = priceTravel({
      minutes: 55,
      freshness: 'scheduled',
      legs: [
        { mode: 'walk', minutes: 8 },
        { mode: 'transit', minutes: 35 },
        { mode: 'drive', minutes: 12 },
      ],
    });
    expect(priced.reviewableMinutes).toBe(35);
  });

  it('does not offer a two-minute bus ride as revision time', () => {
    const priced = priceTravel({
      minutes: 6,
      freshness: 'live',
      legs: [{ mode: 'transit', minutes: 6 }],
    });
    expect(priced.reviewableMinutes).toBe(0);
  });
});

describe('working backwards to the alarm', () => {
  it('chains arrival, buffer, travel and prep in that order', () => {
    const d = planDeparture({
      arriveBy: at('09:00'),
      travel: travel(25, 'live'),
      bufferMinutes: 10,
      prepMinutes: 45,
    });

    // 09:00 − 10 buffer − (25 + 2 margin) travel − 45 prep.
    expect(d.targetArrivalAt).toBe(at('08:50'));
    expect(d.departAt).toBe(instant('2026-10-20T08:23:00.000Z'));
    expect(d.wakeAt).toBe(instant('2026-10-20T07:38:00.000Z'));
    expect(d.totalMinutes).toBe(82);
  });

  it('says why, in the words the student would have used', () => {
    const d = planDeparture({ arriveBy: at('09:00'), travel: travel(25, 'estimated') });
    expect(d.rationale.summary).toMatch(/25 min of travel/);
    expect(d.rationale.summary).toMatch(/estimated, not looked up/);
    expect(d.rationale.summary).toMatch(/get ready/);
  });

  it('never labels an estimate as live', () => {
    expect(planDeparture({ arriveBy: at('09:00'), travel: travel(25, 'estimated') }).freshness).toBe(
      'estimated',
    );
    expect(planDeparture({ arriveBy: at('09:00'), travel: travel(25) }).rationale.summary).toMatch(
      /live from the provider/,
    );
  });

  it('grades lateness rather than flipping a boolean', () => {
    const input = { arriveBy: at('09:00'), travel: travel(25, 'live'), bufferMinutes: 10, prepMinutes: 45 };

    expect(planDeparture({ ...input, now: at('07:00') }).status).toBe('ok');
    // Past the wake-up but still fine to leave: the warning arrives before the failure.
    expect(planDeparture({ ...input, now: at('08:00') }).status).toBe('prep_squeezed');
    expect(planDeparture({ ...input, now: at('08:20') }).status).toBe('leave_now');

    const late = planDeparture({ ...input, now: at('08:40') });
    expect(late.status).toBe('late');
    expect(late.lateByMinutes).toBe(17);
  });
});

describe('the estimator of last resort', () => {
  it('measures a known distance to within a percent', () => {
    // Paris to London, ~344 km.
    const km = haversineKm(
      { latitude: 48.8566, longitude: 2.3522 },
      { latitude: 51.5074, longitude: -0.1278 },
    );
    expect(km).toBeGreaterThan(340);
    expect(km).toBeLessThan(348);
  });

  it('is honest about being a guess', () => {
    const e = estimateFromCoordinates(
      { latitude: 41.0082, longitude: 28.9784 },
      { latitude: 41.0151, longitude: 28.9795 },
      'walk',
    );
    expect(e.freshness).toBe('estimated');
    expect(e.provider).toBeNull();
    expect(e.minutes).toBeGreaterThan(0);
  });

  it('costs a walk more than the same distance driven', () => {
    const from = { latitude: 41.0082, longitude: 28.9784 };
    const to = { latitude: 41.06, longitude: 29.02 };
    expect(estimateFromCoordinates(from, to, 'walk').minutes).toBeGreaterThan(
      estimateFromCoordinates(from, to, 'drive').minutes,
    );
  });

  it('returns the same answer both ways round', () => {
    const a = { latitude: 41.0082, longitude: 28.9784 };
    const b = { latitude: 41.06, longitude: 29.02 };
    expect(estimateFromCoordinates(a, b).minutes).toBe(estimateFromCoordinates(b, a).minutes);
  });
});

describe('the shape of a day', () => {
  const day = (commitments: Commitment[], travelHome: TravelEstimate | null = null, capacity = 240) =>
    planDay({
      date: DAY,
      now: at('06:00'),
      dayStartsAt: MIDNIGHT,
      commitments,
      travelHome,
      capacityMinutes: capacity,
      prepMinutes: 45,
      bufferMinutes: 10,
    });

  it('gives a day with nothing scheduled the full capacity', () => {
    const shape = day([]);
    expect(shape.effectiveCapacityMinutes).toBe(240);
    expect(shape.awayMinutes).toBe(0);
    expect(shape.rationale.summary).toMatch(/Nothing scheduled/);
  });

  it('takes the day out of capacity when there is not enough of it left', () => {
    // 08:00 window, 23:00 close. A day mostly spent on campus cannot also hold four hours of
    // study, and a planner told otherwise builds a plan that fails every evening.
    const lectures: Commitment[] = [
      lecture({ id: 'A', startsAt: at('09:00'), endsAt: at('13:00'), travelFrom: travel(50, 'scheduled') }),
      lecture({ id: 'B', startsAt: at('14:00'), endsAt: at('19:30') }),
    ];
    const shape = day(lectures, travel(50, 'scheduled'));

    expect(shape.committedMinutes).toBe(570);
    expect(shape.travelMinutes).toBe(100);
    expect(shape.effectiveCapacityMinutes).toBeLessThan(240);
    // Whichever of the two limits bit first — hours in the day, or what is left of the student.
    expect(shape.effectiveCapacityMinutes).toBe(
      Math.min(shape.availableMinutes, shape.capacityMinutes - shape.fatigueMinutes),
    );
  });

  it('blames the commute for the difference when the commute is the difference', () => {
    // The same lectures with the campus next door leave a different day. Anything else would
    // mean the travel numbers were decorative.
    const lectures = (from: TravelEstimate): Commitment[] => [
      lecture({ id: 'A', startsAt: at('09:00'), endsAt: at('13:00'), travelFrom: from }),
      lecture({ id: 'B', startsAt: at('14:00'), endsAt: at('19:30') }),
    ];

    const far = day(lectures(travel(50, 'scheduled')), travel(50, 'scheduled'));
    const near = day(lectures(travel(5, 'live')), travel(5, 'live'));

    expect(near.availableMinutes).toBeGreaterThan(far.availableMinutes);
    expect(near.awayMinutes).toBeLessThan(far.awayMinutes);

    // The same timetable, and the commute alone is worth a study session. The gap is smaller
    // than the hundred minutes of extra travel because the deduction is capped, which is the
    // intended behaviour: a worse day is shortened, not abandoned.
    expect(far.fatigueMinutes).toBeGreaterThan(near.fatigueMinutes);
    expect(near.effectiveCapacityMinutes - far.effectiveCapacityMinutes).toBeGreaterThan(10);
  });

  it('never raises capacity above what the student can sustain', () => {
    // An empty Sunday is not a fifteen-hour study day.
    expect(day([], null, 180).effectiveCapacityMinutes).toBe(180);
    expect(day([], null, 180).fatigueMinutes).toBe(0);
  });

  it('charges nothing for a short day out', () => {
    // A morning lecture is not an ordeal, and a system that treats it as one is nagging.
    const shape = day(
      [lecture({ id: 'A', startsAt: at('09:00'), endsAt: at('10:00'), travelFrom: travel(15, 'live') })],
      travel(15, 'live'),
    );
    expect(shape.awayMinutes).toBeLessThan(240);
    expect(shape.fatigueMinutes).toBe(0);
    expect(shape.effectiveCapacityMinutes).toBe(240);
  });

  it('takes a long day out of what the student can take in', () => {
    // Clock time alone would call this day identical to a Sunday at home, because a fifteen-hour
    // window minus eleven hours out still leaves more than anyone studies. It is not identical.
    const shape = day(
      [
        lecture({ id: 'A', startsAt: at('09:00'), endsAt: at('13:00'), travelFrom: travel(45, 'scheduled') }),
        lecture({ id: 'B', startsAt: at('14:00'), endsAt: at('18:00') }),
      ],
      travel(45, 'scheduled'),
    );

    expect(shape.awayMinutes).toBeGreaterThan(600);
    expect(shape.fatigueMinutes).toBeGreaterThan(0);
    expect(shape.effectiveCapacityMinutes).toBeLessThan(240);
    expect(shape.rationale.summary).toMatch(/out of the house/);
  });

  it('shortens the worst day it can imagine without emptying it', () => {
    // A punishing timetable should produce a shorter plan, never "the system has given up".
    const shape = day(
      [
        lecture({ id: 'A', startsAt: at('06:00'), endsAt: at('12:00'), travelFrom: travel(120, 'unknown') }),
        lecture({ id: 'B', startsAt: at('12:30'), endsAt: at('21:00') }),
      ],
      travel(120, 'unknown'),
    );

    expect(shape.fatigueMinutes).toBe(240 * 0.4);
    expect(shape.effectiveCapacityMinutes).toBeGreaterThan(0);
  });

  it('does not count a corridor gap as a study session', () => {
    const shape = day([
      lecture({ id: 'A', startsAt: at('10:00'), endsAt: at('11:00'), travelFrom: travel(20) }),
      lecture({ id: 'B', startsAt: at('11:15'), endsAt: at('12:15'), locationId: 'other', travelFrom: travel(6) }),
    ]);

    expect(shape.studyWindows.every((w) => w.minutes >= MIN_STUDY_BLOCK_MIN)).toBe(true);
    expect(
      shape.studyWindows.some((w) => w.startsAt >= at('11:00') && w.endsAt <= at('11:15')),
    ).toBe(false);
  });

  it('counts a long gap on campus, minus the cost of settling into it', () => {
    const shape = day([
      lecture({ id: 'A', startsAt: at('09:00'), endsAt: at('10:00'), travelFrom: travel(20) }),
      lecture({ id: 'B', startsAt: at('13:00'), endsAt: at('14:00') }),
    ]);

    const gap = shape.studyWindows.find((w) => w.place === 'campus');
    expect(gap).toBeDefined();
    // 10:00 to 13:00 is 180 minutes; five go on finding somewhere to sit and packing up.
    expect(gap!.minutes).toBe(175);
  });

  it('charges getting ready once, not before every lecture', () => {
    const shape = day([
      lecture({ id: 'A', startsAt: at('09:00'), endsAt: at('10:00'), travelFrom: travel(20) }),
      lecture({ id: 'B', startsAt: at('13:00'), endsAt: at('14:00'), locationId: 'other', travelFrom: travel(15) }),
    ]);
    expect(shape.prepMinutes).toBe(45);
  });

  it('reports the trip home as time, not as a rounding error', () => {
    const withHome = day(
      [lecture({ id: 'A', startsAt: at('09:00'), endsAt: at('10:00'), travelFrom: travel(30) })],
      travel(30),
    );
    const without = day([
      lecture({ id: 'A', startsAt: at('09:00'), endsAt: at('10:00'), travelFrom: travel(30) }),
    ]);

    expect(withHome.travelMinutes).toBe(60);
    expect(withHome.availableMinutes).toBeLessThan(without.availableMinutes);
  });

  it('measures the day from leaving the house to getting back', () => {
    const shape = day(
      [lecture({ id: 'A', startsAt: at('09:00'), endsAt: at('10:00'), travelFrom: travel(30, 'live') })],
      travel(30, 'live'),
    );
    // Leave 08:18 (09:00 − 10 buffer − 32 allowed), home at 10:32.
    expect(shape.awayMinutes).toBe(134);
  });
});

describe('the day the student cannot physically make', () => {
  const day = (commitments: Commitment[]) =>
    planDay({
      date: DAY,
      now: at('06:00'),
      dayStartsAt: MIDNIGHT,
      commitments,
      travelHome: null,
      bufferMinutes: 10,
    });

  it('reports two lectures too far apart to reach in the gap', () => {
    const shape = day([
      lecture({ id: 'A', title: 'Calculus', startsAt: at('09:00'), endsAt: at('10:00') }),
      lecture({
        id: 'B',
        title: 'Physics',
        startsAt: at('10:15'),
        endsAt: at('11:15'),
        locationId: 'far',
        travelFrom: travel(25, 'scheduled'),
      }),
    ]);

    expect(shape.conflicts).toHaveLength(1);
    expect(shape.conflicts[0]!.kind).toBe('not_enough_travel_time');
    expect(shape.conflicts[0]!.shortByMinutes).toBeGreaterThan(0);
    expect(shape.conflicts[0]!.detail).toMatch(/Calculus.*Physics/);
  });

  it('reports a straight clash', () => {
    const shape = day([
      lecture({ id: 'A', startsAt: at('09:00'), endsAt: at('10:30') }),
      lecture({ id: 'B', startsAt: at('10:00'), endsAt: at('11:00') }),
    ]);
    expect(shape.conflicts[0]!.kind).toBe('overlap');
    expect(shape.conflicts[0]!.shortByMinutes).toBe(30);
  });

  it('does not resolve the clash by dropping one of them', () => {
    // The system does not know which lecture matters more, so it says so and stops.
    const shape = day([
      lecture({ id: 'A', startsAt: at('09:00'), endsAt: at('10:30') }),
      lecture({ id: 'B', startsAt: at('10:00'), endsAt: at('11:00') }),
    ]);
    expect(shape.commitments).toHaveLength(2);
  });

  it('says nothing about a walk across the same building', () => {
    const shape = day([
      lecture({ id: 'A', startsAt: at('09:00'), endsAt: at('10:00') }),
      lecture({ id: 'B', startsAt: at('10:05'), endsAt: at('11:00') }),
    ]);
    expect(shape.conflicts).toHaveLength(0);
  });
});

describe('what the day admits it does not know', () => {
  it('counts journeys it has no way to estimate rather than treating them as free', () => {
    const shape = planDay({
      date: DAY,
      now: at('06:00'),
      dayStartsAt: MIDNIGHT,
      commitments: [
        lecture({ id: 'A', startsAt: at('09:00'), endsAt: at('10:00'), travelFrom: travel(20) }),
        lecture({
          id: 'B',
          startsAt: at('12:00'),
          endsAt: at('13:00'),
          locationId: 'elsewhere',
          travelUnknown: true,
        }),
      ],
      travelHome: null,
    });

    expect(shape.unknownJourneys).toBe(1);
    expect(shape.rationale.summary).toMatch(/no location to measure from/);
  });

  it('counts the first journey of the day when that is the one it cannot measure', () => {
    // The trip to the first lecture is the one an alarm is built from, so a system that only
    // notices unmeasurable journeys after the first has missed the one that matters.
    const shape = planDay({
      date: DAY,
      now: at('06:00'),
      dayStartsAt: MIDNIGHT,
      commitments: [
        lecture({ id: 'A', startsAt: at('09:00'), endsAt: at('10:00'), travelUnknown: true }),
      ],
      travelHome: null,
    });

    expect(shape.unknownJourneys).toBe(1);
    expect(shape.firstDeparture).toBeNull();
  });

  it('does not invent a journey between two lectures in the same room', () => {
    const shape = planDay({
      date: DAY,
      now: at('06:00'),
      dayStartsAt: MIDNIGHT,
      commitments: [
        lecture({ id: 'A', startsAt: at('09:00'), endsAt: at('10:00'), travelFrom: travel(20) }),
        lecture({ id: 'B', startsAt: at('10:00'), endsAt: at('11:00') }),
      ],
      travelHome: null,
    });
    expect(shape.unknownJourneys).toBe(0);
  });

  it('takes the worst freshness of the day, not the best', () => {
    const shape = planDay({
      date: DAY,
      now: at('06:00'),
      dayStartsAt: MIDNIGHT,
      commitments: [
        lecture({ id: 'A', startsAt: at('09:00'), endsAt: at('10:00'), travelFrom: travel(20, 'live') }),
        lecture({
          id: 'B',
          startsAt: at('13:00'),
          endsAt: at('14:00'),
          locationId: 'other',
          travelFrom: travel(20, 'unknown'),
        }),
      ],
      travelHome: null,
    });
    expect(shape.worstFreshness).toBe('unknown');
  });

  it('calls a day with no journeys at all unknown rather than live', () => {
    const shape = planDay({
      date: DAY,
      now: at('06:00'),
      dayStartsAt: MIDNIGHT,
      commitments: [],
      travelHome: null,
    });
    expect(shape.worstFreshness).toBe('unknown');
  });

  it('offers commute minutes for review without counting them as capacity', () => {
    const shape = planDay({
      date: DAY,
      now: at('06:00'),
      dayStartsAt: MIDNIGHT,
      commitments: [
        lecture({
          id: 'A',
          startsAt: at('09:00'),
          endsAt: at('10:00'),
          travelFrom: {
            minutes: 40,
            freshness: 'scheduled',
            legs: [
              { mode: 'walk', minutes: 8 },
              { mode: 'transit', minutes: 32 },
            ],
          },
        }),
      ],
      travelHome: null,
      capacityMinutes: 240,
    });

    expect(shape.reviewableMinutes).toBe(32);
    // A bus is a poor desk: those 32 minutes are offered, never added to the day's capacity.
    expect(shape.availableMinutes).toBe(
      shape.studyWindows.reduce((sum, w) => sum + w.minutes, 0),
    );
    expect(shape.studyWindows.every((w) => w.place === 'home' || w.place === 'campus')).toBe(true);
  });
});
