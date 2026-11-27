import { describe, it, expect } from 'vitest';
import { laterHeadlines, notYetTaught, usesLaterWeek, type WeekTitle } from './scope.ts';

/** A weekly plan for a first calculus course, in the shape a catalogue publishes one. */
const CALC: WeekTitle[] = [
  'Functions and their graphs: polynomial, trigonometric and exponential functions.',
  'Inverse functions: logarithms, inverse trigonometric functions, hyperbolic functions.',
  'Limits of functions: one-sided limits, limits at infinity, the epsilon-delta definition; continuity.',
  'The derivative: slopes of curves, rules of differentiation, the chain rule.',
  'Implicit differentiation; the Mean Value Theorem; linearization and differentials.',
  "Using derivatives: L'Hopital's rule; maxima and minima; increasing and decreasing functions.",
  'The integral: Riemann sums, the definite integral, the Fundamental Theorem of Calculus, antiderivatives.',
].map((title, i) => ({ weekNo: i + 1, title }));

const DIFF: WeekTitle[] = [
  'What a differential equation is: solutions and initial value problems',
  'First-order equations: separable equations; exact equations',
  'Integrating factors; Bernoulli equations',
  'Linear equations of higher order: linear independence and the Wronskian',
  'Cauchy-Euler equations; the Laplace transform',
].map((title, i) => ({ weekNo: i + 1, title }));

describe('what the course has not reached', () => {
  it('turns away a week-1 question that needs derivatives (week 4) or limits (week 3)', () => {
    const notYet = notYetTaught(CALC, 1);
    expect(usesLaterWeek('Prove that the derivative of the exponential function e^x is e^x using the definition of derivative.', notYet)).toEqual({
      word: 'derivative',
      weekNo: 4,
    });
    expect(usesLaterWeek('Find the limit of sin(x)/x as x tends to 0.', notYet)?.weekNo).toBe(3);
  });

  it('lets a week-1 question say what week 1 is about, and the everyday words later weeks also use', () => {
    const notYet = notYetTaught(CALC, 1);
    expect(usesLaterWeek('Is f(x) = 2^x − x² a one-to-one real-valued function on the real line? Find the value of f(3).', notYet)).toBeNull();
    expect(usesLaterWeek('Sketch the graph of the trigonometric function y = 2 sin(3x) and state its period and range.', notYet)).toBeNull();
  });

  it('opens a concept once its week has come', () => {
    expect(usesLaterWeek('Use the definition of derivative to differentiate x².', notYetTaught(CALC, 4))).toBeNull();
    expect(usesLaterWeek('Evaluate the definite integral of x² from 0 to 1.', notYetTaught(CALC, 4))?.weekNo).toBe(7);
  });

  it('does not turn away classifying an equation as linear or by its order in week 1', () => {
    const notYet = notYetTaught(DIFF, 1, new Set(['differential', 'equation']));
    expect(usesLaterWeek('Classify y″ + 3y′ = sin x by order, and say whether it is linear.', notYet)).toBeNull();
    expect(usesLaterWeek('Solve this Bernoulli equation.', notYet)?.weekNo).toBe(3);
    expect(usesLaterWeek('Take the Laplace transform of both sides.', notYet)?.weekNo).toBe(5);
  });

  it('names the later weeks for the model by their headlines', () => {
    expect(laterHeadlines(CALC, 2, 2)).toEqual(['week 3: Limits of functions', 'week 4: The derivative']);
  });
});
