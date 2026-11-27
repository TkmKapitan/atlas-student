/**
 * Achievement tests.
 *
 * Two behaviours carry the design. A maintainable achievement can be **lost** when the state it
 * describes stops being true, and losing it must not erase the fact that it was once true — a
 * broken 47-day streak still records 47. And a permanent one cannot be lost, because it records
 * something that happened, and it did happen.
 */

import { describe, it, expect } from 'vitest';
import {
  evaluate,
  xpFor,
  displayOrder,
  CATALOGUE,
  type AchievementFacts,
  type StoredAchievement,
} from './achievements.ts';

const NOTHING: AchievementFacts = {
  masteredNodes: 0,
  startedNodes: 0,
  totalNodes: 10,
  studyStreakDays: 0,
  repairsClosed: 0,
  patternsBroken: 0,
  meanRetention: 0,
  unblockedNodes: 0,
  nodesAtExamRung: 0,
  bestRung: 1,
  comebacks: 0,
  examsSubmitted: 0,
  bestExamPct: null,
  methodsMeasured: 0,
};

const facts = (over: Partial<AchievementFacts> = {}): AchievementFacts => ({ ...NOTHING, ...over });

const find = (results: ReturnType<typeof evaluate>, key: string) =>
  results.find((r) => r.key === key)!;

const stored = (key: string, over: Partial<StoredAchievement> = {}): StoredAchievement => ({
  key,
  state: 'earned',
  bestValue: 0,
  timesEarned: 1,
  ...over,
});

describe('the catalogue', () => {
  it('rewards capability rather than attendance', () => {
    // §36: gamification must not corrupt study behaviour, and the usual way it does is by
    // paying for time spent. Only the streak is about showing up, and spec §37 asks for it.
    const attendanceLike = CATALOGUE.filter((a) => a.key.startsWith('streak_'));
    expect(attendanceLike).toHaveLength(2);
    expect(CATALOGUE.length - attendanceLike.length).toBeGreaterThan(8);
  });

  it('gives every achievement a key, a name and a reachable target', () => {
    const keys = new Set(CATALOGUE.map((a) => a.key));
    expect(keys.size).toBe(CATALOGUE.length);

    for (const definition of CATALOGUE) {
      expect(definition.name.length).toBeGreaterThan(0);
      expect(definition.description.length).toBeGreaterThan(10);
      expect(definition.xp).toBeGreaterThan(0);
      expect(definition.measure(NOTHING).target).toBeGreaterThan(0);
    }
  });
});

describe('earning', () => {
  it('starts everything locked', () => {
    const results = evaluate(NOTHING, []);
    expect(results.every((r) => r.state === 'locked')).toBe(true);
    expect(results.every((r) => r.change === 'none')).toBe(true);
  });

  it('earns one the moment its target is reached', () => {
    const results = evaluate(facts({ repairsClosed: 1 }), []);
    const repaired = find(results, 'foundation_repaired');

    expect(repaired.state).toBe('earned');
    expect(repaired.change).toBe('earned');
    expect(repaired.timesEarned).toBe(1);
    expect(repaired.rationale.summary).toMatch(/earned/i);
  });

  it('reports progress towards one not yet earned', () => {
    const results = evaluate(facts({ studyStreakDays: 3 }), []);
    const week = find(results, 'streak_7');

    expect(week.state).toBe('locked');
    expect(week.progress).toBeCloseTo(3 / 7, 2);
    expect(week.value).toBe(3);
    expect(week.target).toBe(7);
  });

  it('holds one that is still true without earning it again', () => {
    const results = evaluate(facts({ repairsClosed: 4 }), [stored('foundation_repaired')]);
    const repaired = find(results, 'foundation_repaired');

    expect(repaired.change).toBe('held');
    expect(repaired.timesEarned).toBe(1);
  });
});

describe('losing', () => {
  it('loses a maintainable achievement when the state stops being true', () => {
    // "Retention above 80%" is a claim about now. Leaving it lit after it has decayed would be
    // the same kind of lie as every other one this system refuses.
    const results = evaluate(facts({ meanRetention: 0.55 }), [
      stored('retention_holds', { bestValue: 91 }),
    ]);
    const retention = find(results, 'retention_holds');

    expect(retention.state).toBe('lost');
    expect(retention.change).toBe('lost');
  });

  it('keeps the best value after losing it', () => {
    // A broken 47-day streak still records 47 (§37, §38).
    const results = evaluate(facts({ studyStreakDays: 12 }), [
      stored('streak_30', { bestValue: 47 }),
    ]);
    const streak = find(results, 'streak_30');

    expect(streak.state).toBe('lost');
    expect(streak.value).toBe(12);
    expect(streak.bestValue).toBe(47);
    expect(streak.rationale.summary).toMatch(/best still stands/i);
  });

  it('never loses a permanent achievement', () => {
    // It records something that happened, and it did happen.
    const results = evaluate(NOTHING, [stored('sat_a_paper')]);
    const sat = find(results, 'sat_a_paper');

    expect(sat.state).toBe('earned');
    expect(sat.change).toBe('held');
  });

  it('lets a lost achievement be earned back, and counts it again', () => {
    const results = evaluate(facts({ studyStreakDays: 8 }), [
      stored('streak_7', { state: 'lost', bestValue: 20, timesEarned: 1 }),
    ]);
    const week = find(results, 'streak_7');

    expect(week.state).toBe('earned');
    expect(week.change).toBe('earned');
    expect(week.timesEarned).toBe(2);
    expect(week.bestValue).toBe(20);
  });
});

describe('what it pays', () => {
  it('pays only for earning, never for standing still', () => {
    // Paying to hold something would make doing nothing a source of income.
    const earning = evaluate(facts({ repairsClosed: 1, examsSubmitted: 1 }), []);
    expect(xpFor(earning)).toBe(150 + 200);

    const holding = evaluate(facts({ repairsClosed: 1, examsSubmitted: 1 }), [
      stored('foundation_repaired'),
      stored('sat_a_paper'),
    ]);
    expect(xpFor(holding)).toBe(0);
  });

  it('pays again for getting a lost one back', () => {
    // Recovering retention after it slipped is real work.
    const results = evaluate(facts({ meanRetention: 0.9 }), [
      stored('retention_holds', { state: 'lost', bestValue: 91 }),
    ]);
    expect(xpFor(results)).toBe(300);
  });
});

describe('what is shown', () => {
  it('hides a hidden achievement until it is earned', () => {
    // Telling someone about "came back stronger" in advance is an incentive to fail on purpose,
    // which is exactly the shape of corruption §36 warns against.
    const locked = displayOrder(evaluate(NOTHING, []));
    expect(locked.some((r) => r.key === 'comeback')).toBe(false);

    const earned = displayOrder(evaluate(facts({ comebacks: 1 }), []));
    expect(earned.some((r) => r.key === 'comeback')).toBe(true);
  });

  it('puts earned first, then lost, then the closest to being earned', () => {
    const results = displayOrder(
      evaluate(facts({ repairsClosed: 1, studyStreakDays: 6, meanRetention: 0.2 }), [
        stored('retention_holds', { bestValue: 90 }),
      ]),
    );

    expect(results[0]!.state).toBe('earned');
    const lostAt = results.findIndex((r) => r.state === 'lost');
    const lockedAt = results.findIndex((r) => r.state === 'locked');
    expect(lostAt).toBeLessThan(lockedAt);

    // Among the locked ones, the nearly-there streak comes before the untouched ones.
    const locked = results.filter((r) => r.state === 'locked');
    expect(locked[0]!.key).toBe('streak_7');
  });
});

describe('the awkward inputs', () => {
  it('does not award the whole syllabus to a student with no syllabus', () => {
    const results = evaluate(facts({ totalNodes: 0, masteredNodes: 0 }), []);
    expect(find(results, 'whole_syllabus').state).toBe('locked');
    expect(find(results, 'half_the_syllabus').state).toBe('locked');
  });

  it('does not award "road is clear" to a student who has started nothing', () => {
    const results = evaluate(facts({ startedNodes: 0, unblockedNodes: 0 }), []);
    expect(find(results, 'nothing_blocked').state).toBe('locked');
  });

  it('treats a paper never sat as zero rather than as a failure', () => {
    const results = evaluate(facts({ bestExamPct: null }), []);
    expect(find(results, 'passed_a_paper').value).toBe(0);
    expect(find(results, 'passed_a_paper').state).toBe('locked');
  });

  it('is stable when run twice on the same facts', () => {
    const first = evaluate(facts({ repairsClosed: 1 }), []);
    const second = evaluate(
      facts({ repairsClosed: 1 }),
      first.map((r) => ({ key: r.key, state: r.state, bestValue: r.bestValue, timesEarned: r.timesEarned })),
    );

    expect(xpFor(second)).toBe(0);
    expect(find(second, 'foundation_repaired').timesEarned).toBe(1);
  });
});
