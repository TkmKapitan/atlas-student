/**
 * Commute-prediction tests.
 *
 * The behaviour that carries the design: the student's own trips beat the published timetable,
 * but only once there are enough of them, and the system says which of the two it used every
 * time. Under that sit two properties a mean-plus-percentage model gets wrong — a reliable
 * commute must earn a smaller margin than an erratic one, and one morning when the bus never
 * came must not move tomorrow's alarm.
 */

import { describe, it, expect } from 'vitest';
import { calendarDate } from '@atlas/contracts';
import {
  predictCommute,
  weekdayProfile,
  percentile,
  type CommuteObservation,
} from './commute.ts';
import { COMMUTE_MIN_SAME_WEEKDAY, COMMUTE_MIN_OBSERVATIONS } from './constants.ts';

const SINCE = calendarDate('2030-10-01');

/** Sequential Wednesdays, so "enough of this weekday" is easy to build up. */
const wednesdays = ['2030-11-06', '2030-11-13', '2030-11-20', '2030-11-27', '2030-12-04', '2030-12-11'];
const thursdays = ['2030-11-07', '2030-11-14', '2030-11-21', '2030-11-28', '2030-12-05', '2030-12-12'];

const trip = (
  travelledOn: string,
  durationMin: number,
  over: Partial<CommuteObservation> = {},
): CommuteObservation => ({
  travelledOn: calendarDate(travelledOn),
  weekday: new Date(`${travelledOn}T12:00:00Z`).getUTCDay(),
  direction: 'to_campus',
  durationMin,
  waitedMin: null,
  transfers: 1,
  note: null,
  ...over,
});

const predict = (
  observations: CommuteObservation[],
  weekday = 3,
  fallback = { minutes: 50, freshness: 'scheduled' as const },
) =>
  predictCommute({
    observations,
    direction: 'to_campus',
    weekday,
    since: SINCE,
    fallback,
  });

describe('while there is not enough evidence', () => {
  it('uses the published route and says nothing has been recorded', () => {
    const p = predict([]);

    expect(p.basis).toBe('fallback');
    expect(p.freshness).toBe('scheduled');
    expect(p.minutes).toBe(50);
    expect(p.rationale.summary).toMatch(/No trips recorded yet/);
  });

  it('counts down to the point where it will switch', () => {
    const p = predict([trip('2030-11-06', 38), trip('2030-11-13', 40)]);

    expect(p.basis).toBe('fallback');
    expect(p.samples).toBe(2);
    expect(p.rationale.summary).toMatch(new RegExp(`${COMMUTE_MIN_OBSERVATIONS - 2} more`));
    expect(p.rationale.summary).toMatch(/2 of them were on this weekday/);
  });

  it('admits it has nothing when there is no fallback either', () => {
    const p = predictCommute({
      observations: [],
      direction: 'to_campus',
      weekday: 3,
      since: SINCE,
      fallback: null,
    });

    expect(p.basis).toBe('nothing');
    expect(p.freshness).toBe('unknown');
    expect(p.allowMinutes).toBe(0);
    expect(p.rationale.summary).toMatch(/Nothing to go on/);
  });
});

describe('once the trips outnumber the timetable', () => {
  it('predicts this weekday on its own, and says so', () => {
    // Four Wednesdays is a month of them, and a timetable identical on paper for all five
    // weekdays is very often not identical in practice.
    const p = predict(wednesdays.slice(0, COMMUTE_MIN_SAME_WEEKDAY).map((d) => trip(d, 38)));

    expect(p.basis).toBe('this_weekday');
    expect(p.freshness).toBe('observed');
    expect(p.minutes).toBe(38);
    expect(p.rationale.summary).toMatch(/Wednesdays/);
  });

  it('pools the days when this weekday alone is too thin, and admits the pooling', () => {
    // Six trips, only two of them Wednesdays.
    const observations = [
      trip(wednesdays[0]!, 38),
      trip(wednesdays[1]!, 40),
      ...thursdays.slice(0, 4).map((d) => trip(d, 44)),
    ];
    const p = predict(observations, 3);

    expect(p.basis).toBe('all_days');
    expect(p.freshness).toBe('observed');
    expect(p.rationale.summary).toMatch(/Not enough Wednesdays yet/);
  });

  it('prefers a run of real mornings to the operator timetable', () => {
    // The timetable says 50. Six actual trips say 38. The trips win — they are the only source
    // that has ever seen this student make this journey.
    const p = predict(wednesdays.map((d) => trip(d, 38)));

    expect(p.minutes).toBe(38);
    expect(p.freshness).toBe('observed');
  });
});

describe('the margin comes from the spread, not from a table', () => {
  it('gives a reliable commute a small allowance', () => {
    const steady = predict(wednesdays.map((d, i) => trip(d, 34 + (i % 2))));

    expect(steady.spreadMinutes).toBeLessThanOrEqual(3);
    expect(steady.marginMinutes).toBeLessThanOrEqual(3);
    expect(steady.rationale.summary).toMatch(/barely varies/);
  });

  it('gives an erratic one a large allowance for the same typical time', () => {
    const erratic = predict([
      trip(wednesdays[0]!, 30),
      trip(wednesdays[1]!, 34),
      trip(wednesdays[2]!, 35),
      trip(wednesdays[3]!, 52),
      trip(wednesdays[4]!, 56),
      trip(wednesdays[5]!, 34),
    ]);
    const steady = predict(wednesdays.map(() => trip(wednesdays[0]!, 34)));

    expect(Math.abs(erratic.minutes - steady.minutes)).toBeLessThanOrEqual(1);
    expect(erratic.marginMinutes).toBeGreaterThan(steady.marginMinutes + 10);
    expect(erratic.rationale.summary).toMatch(/nine days in ten/);
  });

  it('allows enough to cover nine mornings in ten', () => {
    // Ten trips, all on the same weekday, so the sample the engine uses is the whole list —
    // the first draft of this test mixed weekdays, and the engine correctly predicted from the
    // six Wednesdays while the assertion checked coverage of all ten.
    const durations = [30, 32, 34, 36, 38, 40, 42, 44, 46, 70];
    const tenWednesdays = [
      ...wednesdays,
      '2030-12-18',
      '2030-12-25',
      '2031-01-01',
      '2031-01-08',
    ];
    const p = predict(tenWednesdays.map((d, i) => trip(d, durations[i]!)), 3);

    expect(p.samples).toBe(durations.length);
    const covered = durations.filter((d) => d <= p.allowMinutes).length;
    expect(covered / durations.length).toBeGreaterThanOrEqual(0.9);
  });

  it('reports how much of the trip is spent standing at a stop', () => {
    const p = predict(wednesdays.map((d) => trip(d, 38, { waitedMin: 9 })));

    expect(p.typicalWaitMin).toBe(9);
    expect(p.rationale.summary).toMatch(/9 min of that is standing at the stop/);
  });
});

describe('the morning the bus never came', () => {
  it('leaves a one-off out of the arithmetic', () => {
    // Averaging in a 140-minute morning would make every future alarm an hour early on the
    // strength of one bad day.
    const withDisaster = predict([
      ...wednesdays.slice(0, 5).map((d) => trip(d, 38)),
      trip(wednesdays[5]!, 140, { note: 'otobüs gelmedi' }),
    ]);

    expect(withDisaster.minutes).toBe(38);
    expect(withDisaster.excluded).toHaveLength(1);
    expect(withDisaster.samples).toBe(5);
  });

  it('shows it anyway, with whatever the student wrote about it', () => {
    // The outlier is usually the most informative row in the table.
    const p = predict([
      ...wednesdays.slice(0, 5).map((d) => trip(d, 38)),
      trip(wednesdays[5]!, 140, { note: 'otobüs gelmedi' }),
    ]);

    expect(p.rationale.summary).toMatch(/one-off left out/);
    expect(p.rationale.summary).toMatch(/otobüs gelmedi/);
  });

  it('does not treat an ordinary bad day as a one-off', () => {
    const p = predict([
      ...wednesdays.slice(0, 5).map((d) => trip(d, 38)),
      trip(wednesdays[5]!, 55),
    ]);

    expect(p.excluded).toHaveLength(0);
    expect(p.samples).toBe(6);
  });
});

describe('what it refuses to mix', () => {
  it('does not predict the morning commute from evening trips', () => {
    const evenings = wednesdays.map((d) => trip(d, 62, { direction: 'to_home' }));
    expect(predict(evenings).basis).toBe('fallback');
  });

  it('ignores trips from before the window', () => {
    const old = ['2030-04-03', '2030-04-10', '2030-04-17', '2030-04-24'].map((d) => trip(d, 38));
    expect(predict(old).basis).toBe('fallback');
  });
});

describe('the week, compared', () => {
  it('answers whether one weekday is actually worse or only feels worse', () => {
    const profile = weekdayProfile(
      [
        ...wednesdays.map((d) => trip(d, 52)),
        ...thursdays.map((d) => trip(d, 36)),
      ],
      'to_campus',
    );

    expect(profile).toHaveLength(7);
    expect(profile[3]!.typicalMinutes).toBe(52);
    expect(profile[4]!.typicalMinutes).toBe(36);
    expect(profile[1]!.samples).toBe(0);
    expect(profile[1]!.typicalMinutes).toBeNull();
  });
});

describe('the percentile itself', () => {
  it('returns a morning that actually happened rather than one between two', () => {
    // With eight observations there is no meaningful value between the seventh and the eighth,
    // and inventing one would claim a precision the sample does not have.
    const values = [10, 20, 30, 40];
    expect(values).toContain(percentile(values, 0.9));
    expect(percentile(values, 0.9)).toBe(40);
    expect(percentile(values, 0.5)).toBe(20);
  });

  it('is defined on an empty sample', () => {
    expect(percentile([], 0.9)).toBe(0);
  });
});
