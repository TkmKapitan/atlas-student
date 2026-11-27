/**
 * Focus-session tests.
 *
 * The behaviour that carries the design is the one §35 asks for and almost no focus feature
 * implements: the verdict is outcome completion, and elapsed time is not the score. A session
 * that broke nine times and finished everything beats a serene one that finished nothing, and
 * the summary has to say so in that order.
 *
 * The second half is the calibration. It must refuse to personalise on thin evidence, must not
 * be dragged around by one abandoned task, and must be bounded — because outside those bounds
 * the honest conclusion is that something other than pace is going on.
 */

import { describe, it, expect } from 'vitest';
import { instant, type IsoInstant } from '@atlas/contracts';
import {
  summariseSession,
  calibratePace,
  type SessionOutcome,
  type SessionOverride,
  type OverrideKind,
} from './focus.ts';
import {
  FOCUS_MIN_SESSIONS_TO_CALIBRATE,
  FOCUS_CALIBRATION_MIN,
  FOCUS_CALIBRATION_MAX,
} from './constants.ts';

const at = (hhmm: string): IsoInstant => instant(`2026-10-20T${hhmm}:00.000Z`);

const outcome = (over: Partial<SessionOutcome> = {}): SessionOutcome => ({
  taskId: 'task',
  title: 'Chain rule',
  estMinutes: 20,
  done: true,
  actualMinutes: 20,
  ...over,
});

const override = (kind: OverrideKind, reason: string | null = null): SessionOverride => ({
  kind,
  reason,
  at: at('10:30'),
});

const session = (
  outcomes: SessionOutcome[],
  overrides: SessionOverride[] = [],
  heldCount = 0,
  endedAt = at('11:00'),
) => summariseSession({ startedAt: at('10:00'), endedAt, outcomes, overrides, heldCount });

describe('what a session is scored on', () => {
  it('scores outcomes, not the clock', () => {
    // §35 in one assertion. A Pomodoro measures endurance; this measures whether the work is
    // done, and a study tool that rewards the first teaches that being busy is getting better.
    const finished = session([outcome(), outcome()], [], 0, at('10:20'));
    const long = session([outcome({ done: false }), outcome({ done: false })], [], 0, at('13:00'));

    expect(finished.outcomePct).toBe(1);
    expect(long.outcomePct).toBe(0);
    expect(long.elapsedMinutes).toBeGreaterThan(finished.elapsedMinutes);
  });

  it('says what was finished before it says how long it took', () => {
    const s = session([outcome(), outcome({ done: false })]);
    expect(s.rationale.summary).toMatch(/^1 of 2 finished\./);
    expect(s.rationale.summary).toMatch(/which is not the score/);
  });

  it('gives elapsed minutes no weight in the rationale', () => {
    const s = session([outcome()]);
    expect(s.rationale.factors.find((f) => f.name === 'minutes')!.weight).toBe(0);
  });

  it('calls a broken session that finished everything a success', () => {
    const s = session([outcome(), outcome()], [
      override('interrupted'),
      override('interrupted'),
      override('interrupted'),
    ]);
    expect(s.outcomePct).toBe(1);
    expect(s.rationale.summary).toMatch(/^All 2 finished\./);
  });

  it('has nothing to report about a session that committed to nothing', () => {
    const s = session([]);
    expect(s.outcomePct).toBe(0);
    expect(s.rationale.summary).toMatch(/nothing to report/i);
  });
});

describe('what kept breaking it', () => {
  it('names the kind of break that happened most', () => {
    const s = session([outcome()], [
      override('distraction'),
      override('stuck'),
      override('stuck'),
    ]);
    expect(s.dominantOverride).toBe('stuck');
    expect(s.rationale.summary).toMatch(/being stuck/);
  });

  it('reads a high rate of being stuck as the material, not the student', () => {
    // Twelve breaks an hour, all of them "stuck", is a difficulty signal wearing a focus
    // costume. Telling that student to concentrate harder is the wrong advice.
    const overrides = Array.from({ length: 12 }, () => override('stuck'));
    const s = session([outcome({ done: false })], overrides, 0, at('11:00'));

    expect(s.overridesPerHour).toBeGreaterThanOrEqual(10);
    expect(s.rationale.summary).toMatch(/above where you are/);
  });

  it('reads a high rate of distraction as the room', () => {
    const overrides = Array.from({ length: 12 }, () => override('distraction'));
    const s = session([outcome()], overrides, 0, at('11:00'));
    expect(s.rationale.summary).toMatch(/the room rather than the person/);
  });

  it('does not diagnose the material from a single break in a forty-second session', () => {
    // One break in under a minute is sixty an hour. Reading that as "the material is above
    // where you are" is a confident claim from one data point (§60).
    const s = session([outcome({ done: false })], [override('stuck')], 0, at('10:01'));

    expect(s.overridesPerHour).toBeGreaterThan(10);
    expect(s.rationale.summary).toMatch(/Focus broke 1 time/);
    expect(s.rationale.summary).not.toMatch(/above where you are/);
  });

  it('says nothing about breaks when there were none', () => {
    const s = session([outcome()]);
    expect(s.dominantOverride).toBeNull();
    expect(s.rationale.summary).not.toMatch(/Focus broke/);
  });

  it('reports interruptions that were held back rather than dropping them', () => {
    // §45: holding a notification and losing it are different promises.
    const s = session([outcome()], [], 3);
    expect(s.heldCount).toBe(3);
    expect(s.rationale.summary).toMatch(/3 interruptions were held back/);
  });
});

describe('measuring the estimate rather than the student', () => {
  it('blames the plan when the work took longer than planned', () => {
    const s = session([outcome({ estMinutes: 20, actualMinutes: 35 })]);
    expect(s.rationale.summary).toMatch(/the plan was wrong, not you/);
  });

  it('counts only the work that was actually finished', () => {
    const s = session([
      outcome({ estMinutes: 20, actualMinutes: 25 }),
      outcome({ estMinutes: 40, actualMinutes: null, done: false }),
    ]);
    expect(s.estimatedMinutes).toBe(20);
    expect(s.measuredMinutes).toBe(25);
  });

  it('says nothing about pace when there is barely anything to measure', () => {
    const s = session([outcome({ estMinutes: 1, actualMinutes: 2 })]);
    expect(s.rationale.summary).not.toMatch(/as long as planned/);
  });
});

describe('calibrating the planner to the student', () => {
  const samples = (ratio: number, n: number) =>
    Array.from({ length: n }, () => ({ estMinutes: 20, actualMinutes: 20 * ratio }));

  it('refuses to personalise on thin evidence, and says why', () => {
    // §60: a personalisation built on three data points is a guess wearing a number.
    const thin = calibratePace(samples(1.5, 3));

    expect(thin.measured).toBe(false);
    expect(thin.factor).toBe(1);
    expect(thin.observed).toBe(1.5);
    expect(thin.rationale.summary).toMatch(/not yet enough to act on/);
  });

  it('acts once there is enough, and moves the plan rather than the student', () => {
    const measured = calibratePace(samples(1.5, FOCUS_MIN_SESSIONS_TO_CALIBRATE));

    expect(measured.measured).toBe(true);
    expect(measured.factor).toBeGreaterThan(1);
    expect(measured.factor).toBeLessThan(1.5); // pulled towards 1 by the reliability gate
    expect(measured.rationale.summary).toMatch(/it is the estimates that get fixed/);
  });

  it('trusts a long run more than a short one', () => {
    const few = calibratePace(samples(1.6, 8));
    const many = calibratePace(samples(1.6, 40));
    expect(many.factor).toBeGreaterThan(few.factor);
  });

  it('is not dragged around by one abandoned task', () => {
    // A task left open for three days is a 40x outlier and says nothing about pace. The median
    // is what makes it survivable.
    const withOutlier = [...samples(1.1, 10), { estMinutes: 20, actualMinutes: 20 * 40 }];
    const clean = calibratePace(samples(1.1, 10));

    expect(calibratePace(withOutlier).factor).toBeCloseTo(clean.factor, 1);
  });

  it('stays inside bounds beyond which a multiplier is the wrong instrument', () => {
    expect(calibratePace(samples(9, 40)).factor).toBeLessThanOrEqual(FOCUS_CALIBRATION_MAX);
    expect(calibratePace(samples(0.05, 40)).factor).toBeGreaterThanOrEqual(FOCUS_CALIBRATION_MIN);
  });

  it('reports that the estimates were fine when they were', () => {
    const fine = calibratePace(samples(1, 20));
    expect(fine.factor).toBe(1);
    expect(fine.rationale.summary).toMatch(/about right/);
  });

  it('says plans are sized as written when nothing has been measured', () => {
    const none = calibratePace([]);
    expect(none.measured).toBe(false);
    expect(none.factor).toBe(1);
    expect(none.samples).toBe(0);
    expect(none.rationale.summary).toMatch(/Nothing measured yet/);
  });

  it('ignores samples that cannot be a ratio', () => {
    const junk = calibratePace([
      { estMinutes: 0, actualMinutes: 30 },
      { estMinutes: 20, actualMinutes: 0 },
    ]);
    expect(junk.samples).toBe(0);
    expect(junk.factor).toBe(1);
  });
});
