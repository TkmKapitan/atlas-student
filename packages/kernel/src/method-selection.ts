/**
 * Choosing how to study (spec §19).
 *
 * This is the engine that replaces "you are a visual learner". Learning styles do not survive
 * measurement; what does survive is that a *particular* method works better than another for a
 * *particular* student on a *particular* kind of material. So nothing is asserted about the
 * student's type. Methods are tried, their effect is measured, and the measurement decides.
 *
 * The mechanism is a contextual bandit: a Beta posterior per (method, context), sampled to
 * choose. Early on the sampling explores, because the posteriors overlap; as evidence
 * accumulates it concentrates and the better method starts winning. That is exactly the
 * behaviour wanted — a system that committed to a favourite after two trials would be doing the
 * same thing as a learning-styles quiz, only with more arithmetic.
 *
 * And the part that most study apps get wrong: **below the evidence threshold this reports that
 * it does not know.** It follows the literature default ordering and says so, rather than
 * dressing up three data points as personalisation. §60 applied to pedagogy.
 *
 * Randomness is injected, never ambient. The kernel stays pure, the tests stay deterministic,
 * and the caller can seed from something stable so the suggestion does not change every time
 * the student looks at the screen.
 */

import { LearningMethods, rationale, type LearningMethodKey, type Rationale } from '@atlas/contracts';
import { METHOD_MIN_TRIALS, METHOD_GAIN_WEIGHT } from './constants.ts';
import { clamp, round } from './math.ts';

export interface MethodPosterior {
  readonly method: LearningMethodKey;
  /** Beta parameters. (1, 1) is a uniform prior: no opinion. */
  readonly alpha: number;
  readonly beta: number;
  readonly trials: number;
  readonly meanGain: number;
  readonly meanRetention: number;
}

export interface MethodChoice {
  readonly method: LearningMethodKey;
  /** Whether this came from measurement on this student, or from the literature default. */
  readonly basis: 'measured' | 'default' | 'exploring';
  readonly trials: number;
  /** Posterior mean, 0..1. Null when there is nothing measured to report. */
  readonly expected: number | null;
  /** 95% interval on the posterior mean. Wide is honest when evidence is thin. */
  readonly interval: readonly [number, number] | null;
  readonly ranking: readonly MethodSummary[];
  readonly rationale: Rationale;
}

export interface MethodSummary {
  readonly method: LearningMethodKey;
  readonly trials: number;
  readonly expected: number;
  readonly interval: readonly [number, number];
  /** True once this method has cleared the evidence threshold in this context. */
  readonly measured: boolean;
}

/**
 * The order to fall back on before anything has been measured.
 *
 * From the retrieval-practice literature, not from a preference. Retrieval and spacing have the
 * largest and most replicated effects; dual coding has the weakest evidence of the set and sits
 * last, which is a fact about the research rather than a claim about any student.
 */
export const LITERATURE_ORDER: readonly LearningMethodKey[] = [
  'active_recall',
  'spaced_retrieval',
  'elaborative_interrogation',
  'interleaving',
  'teach_back',
  'feynman',
  'worked_example_fading',
  'problem_first',
  'sherlock',
  'dual_coding',
];

export interface SelectInput {
  /** Posteriors for this context. Methods absent from the list are treated as untried. */
  readonly posteriors: readonly MethodPosterior[];
  /** Which methods may be chosen at all — some make no sense for some material. */
  readonly applicable: readonly LearningMethodKey[];
  /** 0..1, exclusive. Injected so the kernel stays pure and the tests stay deterministic. */
  readonly random: () => number;
}

/**
 * Pick a method, and say honestly where the pick came from.
 *
 * Three bases, and the distinction between them is the whole point:
 *
 *   `default`   — nothing measured in this context yet. Literature order, stated as such.
 *   `exploring` — some evidence, not enough to trust. Sampling still chooses, and the report
 *                 says the choice is provisional.
 *   `measured`  — past the threshold. The number means something about this student.
 */
export function selectMethod(input: SelectInput): MethodChoice {
  const applicable = input.applicable.filter((m) => LearningMethods.values.includes(m));
  const candidates = applicable.length > 0 ? applicable : [...LITERATURE_ORDER];

  const byMethod = new Map(input.posteriors.map((p) => [p.method, p]));
  const posteriors = candidates.map((method) => byMethod.get(method) ?? untried(method));

  const ranking = posteriors
    .map(summarise)
    .sort(
      (a, b) =>
        b.expected - a.expected ||
        LITERATURE_ORDER.indexOf(a.method) - LITERATURE_ORDER.indexOf(b.method),
    );

  const evidence = posteriors.reduce((sum, p) => sum + p.trials, 0);
  const best = posteriors.reduce((a, b) => (b.trials > a.trials ? b : a));

  // Nothing at all measured here: say so and follow the literature rather than sampling a
  // uniform prior, which would pick at random and present it as a decision.
  if (evidence === 0) {
    const method = candidates.find((m) => LITERATURE_ORDER.includes(m)) ?? candidates[0]!;
    return {
      method,
      basis: 'default',
      trials: 0,
      expected: null,
      interval: null,
      ranking,
      rationale: rationale(
        `Nothing has been measured for this kind of material yet, so this follows the general evidence on retrieval practice rather than anything about you.`,
        [{ name: 'trials', value: 0, weight: 1 }],
      ),
    };
  }

  // Thompson sampling: draw once from each posterior and take the winner. A method with little
  // evidence has a wide posterior and therefore a real chance of being drawn high, which is how
  // exploration happens without a separate exploration rule.
  let chosen = posteriors[0]!;
  let bestDraw = -1;
  for (const posterior of posteriors) {
    const draw = sampleBeta(posterior.alpha, posterior.beta, input.random);
    if (draw > bestDraw) {
      bestDraw = draw;
      chosen = posterior;
    }
  }

  const summary = summarise(chosen);
  const trusted = chosen.trials >= METHOD_MIN_TRIALS;

  return {
    method: chosen.method,
    basis: trusted ? 'measured' : 'exploring',
    trials: chosen.trials,
    expected: summary.expected,
    interval: summary.interval,
    ranking,
    rationale: rationale(
      trusted
        ? `Measured on you: ${chosen.trials} trials, average outcome ${Math.round(summary.expected * 100)}%.`
        : chosen.trials === 0
          ? 'Never tried on this kind of material. Worth a go — until it has been, there is nothing to compare the others against.'
          : `Still finding out. ${chosen.trials} of ${METHOD_MIN_TRIALS} trials needed before this counts as measured — until then the choice is deliberately varied.`,
      [
        { name: 'measured outcome', value: summary.expected, weight: trusted ? 0.7 : 0.3 },
        { name: 'evidence', value: clamp(chosen.trials / METHOD_MIN_TRIALS), weight: 0.3 },
        { name: 'best evidence in context', value: clamp(best.trials / METHOD_MIN_TRIALS), weight: 0 },
      ],
    ),
  };
}

const untried = (method: LearningMethodKey): MethodPosterior => ({
  method,
  alpha: 1,
  beta: 1,
  trials: 0,
  meanGain: 0,
  meanRetention: 0,
});

function summarise(posterior: MethodPosterior): MethodSummary {
  return {
    method: posterior.method,
    trials: posterior.trials,
    expected: round(betaMean(posterior.alpha, posterior.beta), 4),
    interval: betaInterval(posterior.alpha, posterior.beta),
    measured: posterior.trials >= METHOD_MIN_TRIALS,
  };
}

// --- outcomes ----------------------------------------------------------------

export interface TrialOutcome {
  /** Composite mastery before the study block. */
  readonly preMastery: number;
  readonly postMastery: number;
  /** Retrievability measured about a week later. Null until that day arrives. */
  readonly retentionAt7d: number | null;
}

/**
 * Score one trial, 0..1.
 *
 * Gain and retention both, because either alone is misleading. A method that produces a large
 * jump the student cannot hold a week later has not taught them anything; a method that leaves
 * retention high because it never moved them in the first place has not either.
 *
 * Gain is normalised against the room that was actually available — the normalised gain of the
 * education literature. Going 0.85 to 0.95 closes two thirds of what was left; going 0.1 to 0.5
 * closes under half. A raw delta would rate the second four times better than the first, which
 * gets the difficulty exactly backwards: the last points on a topic are the expensive ones, and
 * a method that reliably finishes topics off is worth more than one that always stalls halfway.
 */
export function scoreTrial(outcome: TrialOutcome): number {
  const headroom = Math.max(0.05, 1 - clamp(outcome.preMastery));
  const gain = clamp((clamp(outcome.postMastery) - clamp(outcome.preMastery)) / headroom);

  // Before the seven days are up there is no retention figure, and inventing one would let a
  // method look good on the strength of a number nobody measured. Gain carries it alone, and
  // the trial is re-scored when the retention check happens.
  if (outcome.retentionAt7d === null) return round(gain, 4);

  return round(
    gain * METHOD_GAIN_WEIGHT + clamp(outcome.retentionAt7d) * (1 - METHOD_GAIN_WEIGHT),
    4,
  );
}

/**
 * Fold one trial into the posterior.
 *
 * The Beta update for a continuous reward in [0, 1]: a trial that scored 0.7 counts as seven
 * tenths of a success and three tenths of a failure. Integer successes would throw away the
 * difference between "barely worked" and "worked well", which is most of the signal.
 */
export function updatePosterior(
  posterior: MethodPosterior,
  outcome: TrialOutcome,
): MethodPosterior {
  const score = scoreTrial(outcome);
  const trials = posterior.trials + 1;

  return {
    method: posterior.method,
    alpha: posterior.alpha + score,
    beta: posterior.beta + (1 - score),
    trials,
    meanGain: round(rollingMean(posterior.meanGain, posterior.trials, clamp(outcome.postMastery) - clamp(outcome.preMastery)), 4),
    meanRetention: round(
      outcome.retentionAt7d === null
        ? posterior.meanRetention
        : rollingMean(posterior.meanRetention, posterior.trials, clamp(outcome.retentionAt7d)),
      4,
    ),
  };
}

const rollingMean = (mean: number, n: number, value: number): number =>
  n === 0 ? value : (mean * n + value) / (n + 1);

// --- the maths ---------------------------------------------------------------

export const betaMean = (alpha: number, beta: number): number =>
  alpha + beta === 0 ? 0.5 : alpha / (alpha + beta);

/**
 * A 95% interval on the posterior mean, by normal approximation.
 *
 * The exact Beta quantile needs an incomplete beta inverse; the normal approximation is close
 * enough at the point where a decision changes, and it is *wide* exactly where it should be —
 * with one or two trials it spans most of the range, which is the honest picture. It is called
 * an approximation here rather than presented as an exact interval.
 */
export function betaInterval(alpha: number, beta: number): [number, number] {
  const total = alpha + beta;
  if (total <= 0) return [0, 1];

  const mean = alpha / total;
  const variance = (alpha * beta) / (total * total * (total + 1));
  const spread = 1.96 * Math.sqrt(variance);

  return [round(clamp(mean - spread), 4), round(clamp(mean + spread), 4)];
}

/**
 * One draw from Beta(alpha, beta), built from two Gamma draws.
 *
 * Marsaglia–Tsang for the Gammas, which needs a normal deviate, which comes from Box–Muller on
 * the injected uniform. All of it deterministic given the generator, which is what lets the
 * tests assert on the choice rather than on a distribution.
 */
export function sampleBeta(alpha: number, beta: number, random: () => number): number {
  const x = sampleGamma(Math.max(1e-6, alpha), random);
  const y = sampleGamma(Math.max(1e-6, beta), random);
  return x + y === 0 ? 0.5 : x / (x + y);
}

function sampleGamma(shape: number, random: () => number): number {
  // Marsaglia–Tsang is stated for shape >= 1; below that the standard boost recovers it.
  if (shape < 1) {
    const u = Math.max(Number.EPSILON, random());
    return sampleGamma(shape + 1, random) * Math.pow(u, 1 / shape);
  }

  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);

  // Bounded rather than `while (true)`: the loop terminates with probability one, and "with
  // probability one" is not a guarantee worth shipping inside a student's study session.
  for (let attempt = 0; attempt < 128; attempt++) {
    const z = normal(random);
    const v = (1 + c * z) ** 3;
    if (v <= 0) continue;

    const u = Math.max(Number.EPSILON, random());
    if (Math.log(u) < 0.5 * z * z + d - d * v + d * Math.log(v)) return d * v;
  }
  return d; // the mode, which is the right thing to fall back on
}

function normal(random: () => number): number {
  const u = Math.max(Number.EPSILON, random());
  const v = random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/**
 * A seeded generator, so a suggestion is stable for as long as the caller wants it to be.
 *
 * A method that changed every time the screen re-rendered would be unusable, and one that
 * changed every day is exactly right — the bandit is supposed to keep exploring.
 */
export function seededRandom(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let state = h >>> 0 || 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

/** Context is what the method is being judged *for*: the kind of material and its difficulty. */
export const contextKey = (nodeKind: string, stage: string): string => `${nodeKind}:${stage}`;
