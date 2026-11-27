/**
 * Learning-method tests.
 *
 * The claim being defended is the one that separates this from a learning-styles quiz: the
 * system does not say anything about the student until it has measured something, and when it
 * does say something the number came from their own trials.
 *
 * So the cases that matter most are the honesty ones — what it reports with no evidence, with a
 * little, and with enough — and the convergence one, which proves the measurement actually
 * moves the choice.
 */

import { describe, it, expect } from 'vitest';
import type { LearningMethodKey } from '@atlas/contracts';
import {
  selectMethod,
  scoreTrial,
  updatePosterior,
  betaMean,
  betaInterval,
  sampleBeta,
  seededRandom,
  contextKey,
  LITERATURE_ORDER,
  type MethodPosterior,
} from './method-selection.ts';
import { METHOD_MIN_TRIALS } from './constants.ts';

const ALL: LearningMethodKey[] = [...LITERATURE_ORDER];

const posterior = (
  method: LearningMethodKey,
  over: Partial<MethodPosterior> = {},
): MethodPosterior => ({
  method,
  alpha: 1,
  beta: 1,
  trials: 0,
  meanGain: 0,
  meanRetention: 0,
  ...over,
});

/** Run `n` trials of a method at a fixed outcome, as if the student had actually done them. */
function train(method: LearningMethodKey, n: number, outcome: number): MethodPosterior {
  let state = posterior(method);
  for (let i = 0; i < n; i++) {
    state = updatePosterior(state, {
      preMastery: 0,
      // `scoreTrial` normalises the gain against available headroom; from zero the headroom is
      // the whole range, so post-mastery is the score.
      postMastery: outcome,
      retentionAt7d: outcome,
    });
  }
  return state;
}

describe('what it says before it knows anything', () => {
  it('follows the literature and says that is what it is doing', () => {
    const choice = selectMethod({ posteriors: [], applicable: ALL, random: seededRandom('seed') });

    expect(choice.basis).toBe('default');
    expect(choice.method).toBe('active_recall');
    expect(choice.expected).toBeNull();
    expect(choice.rationale.summary).toMatch(/rather than anything about you/i);
  });

  it('does not pretend three data points are personalisation', () => {
    // The whole difference between this and a learning-styles quiz.
    const choice = selectMethod({
      posteriors: [train('dual_coding', 3, 0.9)],
      applicable: ['dual_coding'],
      random: seededRandom('seed'),
    });

    expect(choice.basis).toBe('exploring');
    expect(choice.rationale.summary).toMatch(new RegExp(`of ${METHOD_MIN_TRIALS} trials needed`));
  });

  it('says plainly when the method it picked has never been tried here', () => {
    // "0 of 5 trials needed" is technically true and reads like a malfunction. A method nobody
    // has tried is worth trying, and that is a different sentence.
    const choice = selectMethod({
      posteriors: [train('dual_coding', 3, 0.1)],
      applicable: ALL,
      random: seededRandom('seed'),
    });

    expect(choice.trials).toBe(0);
    expect(choice.rationale.summary).toMatch(/Never tried on this kind of material/);
  });

  it('calls it measured once the threshold is cleared', () => {
    const trained = train('feynman', METHOD_MIN_TRIALS + 2, 0.9);
    const choice = selectMethod({
      posteriors: [trained],
      applicable: ['feynman'],
      random: seededRandom('seed'),
    });

    expect(choice.basis).toBe('measured');
    expect(choice.trials).toBe(METHOD_MIN_TRIALS + 2);
    expect(choice.rationale.summary).toMatch(/Measured on you/);
  });

  it('reports a wide interval when the evidence is thin, and a narrow one when it is not', () => {
    const thin = betaInterval(2, 1);
    const thick = betaInterval(60, 20);

    expect(thin[1] - thin[0]).toBeGreaterThan(0.5);
    expect(thick[1] - thick[0]).toBeLessThan(0.25);
    expect(betaMean(60, 20)).toBeCloseTo(0.75, 3);
  });
});

describe('the measurement moves the choice', () => {
  it('converges on the method that actually works for this student', () => {
    // One method reliably works and one reliably does not. Over many draws the good one should
    // dominate — not always win, because the bandit must keep exploring, but clearly dominate.
    const good = train('problem_first', 30, 0.9);
    const bad = train('dual_coding', 30, 0.1);

    let goodPicks = 0;
    for (let seed = 0; seed < 200; seed++) {
      const choice = selectMethod({
        posteriors: [good, bad],
        applicable: ['problem_first', 'dual_coding'],
        random: seededRandom(`run-${seed}`),
      });
      if (choice.method === 'problem_first') goodPicks++;
    }

    expect(goodPicks).toBeGreaterThan(180);
  });

  it('still explores while the evidence is thin', () => {
    // Two methods, two trials each, one slightly ahead. A system that locked on after two
    // trials would be a learning-styles quiz with extra arithmetic.
    const ahead = train('active_recall', 2, 0.75);
    const behind = train('interleaving', 2, 0.45);

    const picks = new Set<string>();
    for (let seed = 0; seed < 60; seed++) {
      picks.add(
        selectMethod({
          posteriors: [ahead, behind],
          applicable: ['active_recall', 'interleaving'],
          random: seededRandom(`explore-${seed}`),
        }).method,
      );
    }

    expect(picks.size).toBe(2);
  });

  it('ranks every candidate, including the ones never tried', () => {
    const choice = selectMethod({
      posteriors: [train('teach_back', 8, 0.8)],
      applicable: ALL,
      random: seededRandom('seed'),
    });

    expect(choice.ranking).toHaveLength(ALL.length);
    expect(choice.ranking[0]!.method).toBe('teach_back');
    expect(choice.ranking[0]!.measured).toBe(true);
    expect(choice.ranking.filter((r) => r.measured)).toHaveLength(1);
  });

  it('only offers methods that suit the material', () => {
    const choice = selectMethod({
      posteriors: [],
      applicable: ['worked_example_fading', 'problem_first'],
      random: seededRandom('seed'),
    });
    expect(['worked_example_fading', 'problem_first']).toContain(choice.method);
  });
});

describe('scoring a trial', () => {
  it('scores by the share of the available gap that was closed', () => {
    // Normalised gain, not a raw delta. 0.85 -> 0.95 closes two thirds of what was left;
    // 0.1 -> 0.5 closes under half. A raw delta would rate the second four times better, which
    // gets the difficulty backwards — the last points on a topic are the expensive ones.
    const halfway = scoreTrial({ preMastery: 0.1, postMastery: 0.5, retentionAt7d: null });
    const finishing = scoreTrial({ preMastery: 0.85, postMastery: 0.95, retentionAt7d: null });

    expect(finishing).toBeGreaterThan(halfway);
    expect(halfway).toBeCloseTo(0.444, 2);
    expect(finishing).toBeCloseTo(0.667, 2);
  });

  it('rates a bigger share of the same gap higher', () => {
    const some = scoreTrial({ preMastery: 0.2, postMastery: 0.4, retentionAt7d: null });
    const more = scoreTrial({ preMastery: 0.2, postMastery: 0.8, retentionAt7d: null });
    expect(more).toBeGreaterThan(some);
  });

  it('will not let a jump that does not survive the week score well', () => {
    const held = scoreTrial({ preMastery: 0.2, postMastery: 0.9, retentionAt7d: 0.9 });
    const lost = scoreTrial({ preMastery: 0.2, postMastery: 0.9, retentionAt7d: 0.1 });

    expect(held).toBeGreaterThan(lost);
    expect(lost).toBeLessThan(0.7);
  });

  it('will not let high retention stand in for never having moved', () => {
    const moved = scoreTrial({ preMastery: 0.2, postMastery: 0.8, retentionAt7d: 0.8 });
    const still = scoreTrial({ preMastery: 0.8, postMastery: 0.8, retentionAt7d: 0.8 });

    expect(moved).toBeGreaterThan(still);
  });

  it('scores on the gain alone until the retention check has actually happened', () => {
    // Inventing a retention figure would let a method look good on a number nobody measured.
    const pending = scoreTrial({ preMastery: 0, postMastery: 0.8, retentionAt7d: null });
    expect(pending).toBeCloseTo(0.8, 3);
  });

  it('never leaves the unit interval', () => {
    expect(scoreTrial({ preMastery: 0.9, postMastery: 0.1, retentionAt7d: 0 })).toBe(0);
    expect(scoreTrial({ preMastery: 0, postMastery: 1, retentionAt7d: 1 })).toBe(1);
  });
});

describe('the posterior', () => {
  it('gives a partial success partial credit', () => {
    // Integer successes would throw away the difference between "barely worked" and "worked
    // well", which is most of the signal.
    const start = posterior('feynman');
    const after = updatePosterior(start, { preMastery: 0, postMastery: 0.7, retentionAt7d: 0.7 });

    expect(after.alpha).toBeCloseTo(1.7, 3);
    expect(after.beta).toBeCloseTo(1.3, 3);
    expect(after.trials).toBe(1);
  });

  it('tracks the plain averages alongside the posterior, for a human to read', () => {
    let state = posterior('interleaving');
    state = updatePosterior(state, { preMastery: 0.2, postMastery: 0.6, retentionAt7d: 0.8 });
    state = updatePosterior(state, { preMastery: 0.3, postMastery: 0.5, retentionAt7d: 0.6 });

    expect(state.meanGain).toBeCloseTo(0.3, 3);
    expect(state.meanRetention).toBeCloseTo(0.7, 3);
  });

  it('does not move the retention average on a trial with no retention figure yet', () => {
    let state = posterior('feynman');
    state = updatePosterior(state, { preMastery: 0, postMastery: 0.8, retentionAt7d: 0.9 });
    const before = state.meanRetention;
    state = updatePosterior(state, { preMastery: 0, postMastery: 0.8, retentionAt7d: null });

    expect(state.meanRetention).toBe(before);
  });
});

describe('the sampler', () => {
  it('is deterministic for a given seed', () => {
    const draw = () => sampleBeta(3, 2, seededRandom('fixed'));
    expect(draw()).toBe(draw());
  });

  it('lands inside the unit interval and near the mean over many draws', () => {
    const random = seededRandom('spread');
    const draws = Array.from({ length: 2000 }, () => sampleBeta(6, 2, random));

    expect(Math.min(...draws)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...draws)).toBeLessThanOrEqual(1);
    expect(draws.reduce((a, b) => a + b, 0) / draws.length).toBeCloseTo(0.75, 1);
  });

  it('copes with a degenerate posterior instead of hanging', () => {
    expect(sampleBeta(0, 0, seededRandom('x'))).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(sampleBeta(0.01, 500, seededRandom('y')))).toBe(true);
  });

  it('keeps a suggestion stable for the same context and day', () => {
    // A method that changed on every re-render would be unusable; one that changes daily is
    // exactly right, because the bandit is supposed to keep exploring.
    const pick = (seed: string) =>
      selectMethod({
        posteriors: [train('feynman', 4, 0.7), train('interleaving', 4, 0.6)],
        applicable: ['feynman', 'interleaving'],
        random: seededRandom(seed),
      }).method;

    expect(pick('node-1:2026-10-19')).toBe(pick('node-1:2026-10-19'));
  });
});

describe('context', () => {
  it('separates material kind from difficulty', () => {
    expect(contextKey('topic', 'application')).toBe('topic:application');
    expect(contextKey('topic', 'application')).not.toBe(contextKey('skill', 'application'));
  });
});
