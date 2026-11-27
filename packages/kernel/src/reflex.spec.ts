import { describe, it, expect } from 'vitest';
import { SKILLS, nextLevel, reflexCorrect, reflexDrill, reflexItem } from './reflex.ts';

describe('reflex items', () => {
  it('are the same from the same seed, on any machine', () => {
    expect(reflexItem('ode-type', 2, 42, 3)).toEqual(reflexItem('ode-type', 2, 42, 3));
    expect(reflexItem('ode-type', 2, 42, 3).expression).not.toBe(reflexItem('ode-type', 2, 43, 3).expression);
  });

  it('always offer the right answer, and check it', () => {
    for (const s of SKILLS) {
      for (const level of [1, 2, 3] as const) {
        for (const item of reflexDrill(s.skill, level, 1000 + level, 10)) {
          if (item.kind === 'choice') {
            expect(item.options, item.id).toContain(item.answer);
            expect(new Set(item.options).size).toBe(item.options.length);
          } else {
            expect(Number.isInteger(Number(item.answer)), item.id).toBe(true);
          }
          expect(reflexCorrect(item, item.answer)).toBe(true);
          expect(item.why.length).toBeGreaterThan(10);
        }
      }
    }
  });

  it('drills only the types of equation the class has reached', () => {
    const answers = new Set(reflexDrill('ode-type', 1, 7, 40, 3).map((i) => i.answer));
    expect(answers.has('Cauchy–Euler')).toBe(false);
    expect(answers.has('Constant coefficients')).toBe(false);
    expect(answers.has('Homogeneous (y/x)')).toBe(false);
    expect([...answers].some((a) => a === 'Bernoulli' || a === 'Linear (first order)')).toBe(true);
  });

  it('computes numbers it can show the working for', () => {
    const det = reflexItem('determinant', 1, 5);
    const m = det.expression.match(/-?\d+/g)!.map(Number);
    expect(Number(det.answer)).toBe(m[0]! * m[3]! - m[1]! * m[2]!);
    expect(reflexCorrect(det, `−${-Number(det.answer)}`)).toBe(Number(det.answer) < 0);
  });
});

describe('levels', () => {
  const run = (n: number, correct: boolean, ms: number) => Array.from({ length: n }, () => ({ correct, ms, targetMs: 8000 }));
  it('go up for quick and right, down for wrong, and wait for enough answers', () => {
    expect(nextLevel(1, run(10, true, 4000))).toBe(2);
    expect(nextLevel(2, run(10, false, 4000))).toBe(1);
    expect(nextLevel(2, run(5, true, 4000))).toBe(2);
    expect(nextLevel(2, run(10, true, 20000))).toBe(2);
  });
});
