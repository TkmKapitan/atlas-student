/**
 * Journey-planning tests.
 *
 * Two behaviours carry this. The plan runs backwards from "be there by", so the answer is the
 * *latest* safe departure rather than the earliest bus that would work — a student told to leave
 * at 06:47 for a 09:07 lecture stops believing the app. And the destination is a set, because the
 * student takes whichever bus comes first and gets off wherever it stops.
 *
 * The boarding analysis is the other half: a commute fifteen minutes longer than it should have
 * been is not a slow route, it is a missed connection, and those have opposite answers.
 */

import { describe, it, expect } from 'vitest';
import {
  planJourney,
  analyseBoarding,
  clockOf,
  type RideOption,
  type WalkLink,
} from './journey.ts';

const at = (h: number, m: number): number => h * 60 + m;

const ride = (
  line: string,
  from: string,
  to: string,
  depart: number,
  arrive: number,
  tripId = `${line}-${depart}`,
): RideOption => ({ line, tripId, fromStopId: from, toStopId: to, departMinute: depart, arriveMinute: arrive });

/** Lale and Papatya to Menekşe; walk to Nergis; on to the campus stops. */
const WALKS: WalkLink[] = [
  { fromStopId: 'MENEKSE', toStopId: 'NERGIS', minutes: 4 },
  { fromStopId: 'ZAMBAK', toStopId: 'SUMBUL', minutes: 7 },
];

const ORIGINS = [
  { stopId: 'LALE', walkMinutes: 5 },
  { stopId: 'PAPATYA', walkMinutes: 9 },
];

const CAMPUS = ['KAMPUS_A', 'KAMPUS_C', 'KAMPUS_B'];

describe('planning backwards from being there', () => {
  const rides: RideOption[] = [
    ride('101', 'LALE', 'MENEKSE', at(7, 25), at(7, 47)),
    ride('101', 'LALE', 'MENEKSE', at(7, 40), at(8, 2)),
    ride('102', 'LALE', 'MENEKSE', at(7, 55), at(8, 17)),
    ride('201', 'NERGIS', 'KAMPUS_A', at(8, 9), at(8, 41)),
    ride('202', 'NERGIS', 'KAMPUS_C', at(8, 27), at(8, 56)),
  ];

  it('gives the latest departure that still arrives in time', () => {
    // The earliest bus that works is the 07:25. Nobody wants to be told to take it.
    const plan = planJourney({
      arriveByMinute: at(8, 57),
      origins: ORIGINS,
      destinationStopIds: CAMPUS,
      rides,
      walks: WALKS,
    });

    expect(plan).not.toBeNull();
    expect(plan!.legs.find((l) => l.kind === 'ride')!.line).toBe('102');
    expect(plan!.leaveHomeMinute).toBe(at(7, 55) - 5);
  });

  it('names the stop to change at', () => {
    const plan = planJourney({
      arriveByMinute: at(8, 57),
      origins: ORIGINS,
      destinationStopIds: CAMPUS,
      rides,
      walks: WALKS,
    });

    expect(plan!.transferStopId).toBe('NERGIS');
    expect(plan!.transferWalkMinutes).toBe(4);
    expect(plan!.rationale.summary).toMatch(/Change at NERGIS/);
  });

  it('will take whichever campus stop the bus it caught actually serves', () => {
    // Three alighting stops, all a short walk from the same faculties. Insisting on one would
    // reject a perfectly good bus.
    const plan = planJourney({
      arriveByMinute: at(8, 57),
      origins: ORIGINS,
      destinationStopIds: CAMPUS,
      rides,
      walks: WALKS,
    });

    const last = plan!.legs[plan!.legs.length - 1]!;
    expect(CAMPUS).toContain(last.toStopId);
  });

  it('counts the walk from home, not just the bus', () => {
    const plan = planJourney({
      arriveByMinute: at(8, 57),
      origins: ORIGINS,
      destinationStopIds: CAMPUS,
      rides,
      walks: WALKS,
    });

    const first = plan!.legs[0]!;
    expect(first.kind).toBe('walk');
    expect(first.fromStopId).toBe('home');
    expect(first.endMinute - first.startMinute).toBe(5);
  });

  it('reports the time spent standing at stops', () => {
    const plan = planJourney({
      arriveByMinute: at(8, 57),
      origins: ORIGINS,
      destinationStopIds: CAMPUS,
      rides,
      walks: WALKS,
    });

    // Off the 102 at 08:17, four-minute walk, the 202 leaves at 08:27: six minutes standing.
    expect(plan!.waitMinutes).toBeGreaterThan(0);
    expect(plan!.rationale.summary).toMatch(/waiting/);
  });

  it('says nothing rather than proposing a journey that does not arrive in time', () => {
    expect(
      planJourney({
        arriveByMinute: at(6, 7),
        origins: ORIGINS,
        destinationStopIds: CAMPUS,
        rides,
        walks: WALKS,
      }),
    ).toBeNull();
  });

  it('refuses a connection there is no time to make', () => {
    // Off at 08:02, four-minute walk, and the onward bus leaves at 08:03.
    const tight: RideOption[] = [
      ride('101', 'LALE', 'MENEKSE', at(7, 40), at(8, 2)),
      ride('201', 'NERGIS', 'KAMPUS_A', at(8, 3), at(8, 37)),
    ];
    expect(
      planJourney({
        arriveByMinute: at(8, 57),
        origins: ORIGINS,
        destinationStopIds: CAMPUS,
        rides: tight,
        walks: WALKS,
      }),
    ).toBeNull();
  });
});

describe('when one bus does the whole trip', () => {
  it('takes it, and does not invent a change', () => {
    const direct = [ride('999', 'LALE', 'KAMPUS_A', at(8, 12), at(8, 52))];
    const plan = planJourney({
      arriveByMinute: at(8, 57),
      origins: ORIGINS,
      destinationStopIds: CAMPUS,
      rides: direct,
      walks: WALKS,
    });

    expect(plan!.transferStopId).toBeNull();
    expect(plan!.legs.filter((l) => l.kind === 'ride')).toHaveLength(1);
  });

  it('does not prefer one slow bus to two quick ones', () => {
    // Changing is not a rule either way: a single bus that takes an hour is worse than two that
    // take forty minutes.
    const mixed: RideOption[] = [
      ride('999', 'LALE', 'KAMPUS_A', at(7, 37), at(8, 52)),
      ride('101', 'LALE', 'MENEKSE', at(8, 7), at(8, 22)),
      ride('201', 'NERGIS', 'KAMPUS_A', at(8, 29), at(8, 52)),
    ];
    const plan = planJourney({
      arriveByMinute: at(8, 57),
      origins: ORIGINS,
      destinationStopIds: CAMPUS,
      rides: mixed,
      walks: WALKS,
    });

    expect(plan!.transferStopId).toBe('NERGIS');
    expect(plan!.leaveHomeMinute).toBe(at(8, 7) - 5);
  });
});

describe('did I miss it', () => {
  const scheduled = [
    { line: '101', departMinute: at(7, 25) },
    { line: '102', departMinute: at(7, 35) },
    { line: '101', departMinute: at(7, 40) },
    { line: '101', departMinute: at(7, 55) },
  ];

  it('says so when the first bus after arriving is the one taken', () => {
    const analysis = analyseBoarding(scheduled, at(7, 19), at(7, 25));

    expect(analysis.verdict).toBe('caught_it');
    expect(analysis.missed).toBe(0);
    expect(analysis.waitedMinutes).toBe(6);
    expect(analysis.rationale.summary).toMatch(/Caught the 101 at 07:25/);
  });

  it('counts what went past while waiting', () => {
    // Forty minutes that should have been twenty-eight is a missed connection, not a slow route,
    // and only one of those is fixed by leaving earlier.
    const analysis = analyseBoarding(scheduled, at(7, 19), at(7, 40));

    expect(analysis.verdict).toBe('missed_several');
    expect(analysis.missed).toBe(2);
    expect(analysis.rationale.summary).toMatch(/101 at 07:25, 102 at 07:35/);
    expect(analysis.rationale.summary).toMatch(/earlier would have caught the first/);
  });

  it('distinguishes one missed bus from several', () => {
    expect(analyseBoarding(scheduled, at(7, 19), at(7, 35)).verdict).toBe('missed_one');
  });

  it('gives the benefit of the doubt on a departure at the moment of arriving', () => {
    // Timetables are not accurate to the minute and neither is the student's note of when they
    // got there. Being told you missed a bus that may never have come is worse than silence.
    const analysis = analyseBoarding(scheduled, at(7, 24), at(7, 25));
    expect(analysis.missed).toBe(0);
    expect(analysis.verdict).toBe('caught_it');
  });

  it('admits when there is no timetable to judge against', () => {
    const analysis = analyseBoarding([], at(7, 19), at(7, 40));

    expect(analysis.verdict).toBe('no_timetable');
    expect(analysis.waitedMinutes).toBe(21);
    expect(analysis.rationale.summary).toMatch(/no way to say whether anything was missed/);
  });

  it('reports what could have been caught, so the advice is concrete', () => {
    const analysis = analyseBoarding(scheduled, at(7, 19), at(7, 55));
    expect(analysis.couldHaveCaught).toEqual({ line: '101', minute: at(7, 25) });
  });
});

describe('reading a time back', () => {
  it('writes a service day that runs past midnight as a wall clock', () => {
    expect(clockOf(at(7, 15))).toBe('07:15');
    expect(clockOf(at(24, 17))).toBe('00:17');
    expect(clockOf(at(25, 52))).toBe('01:52');
  });
});
