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
            expect(Number.isFinite(Number(item.answer)), item.id).toBe(true);
            expect(item.answer, item.id).toMatch(/^-?\d+(\.\d+)?$/);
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

describe('drills beyond maths', () => {
  const each = (skill: Parameters<typeof reflexDrill>[0], level: 1 | 2 | 3, n = 30) => reflexDrill(skill, level, 77 + level, n);

  it('give every skill, at every level, at least five different items', () => {
    for (const s of SKILLS) {
      for (const level of [1, 2, 3] as const) expect(reflexDrill(s.skill, level, 9, 10).length, `${s.skill} ${level}`).toBeGreaterThanOrEqual(5);
    }
  });

  it('read binary and hex, and write binary', () => {
    for (const i of each('number-base', 1)) expect(Number(i.answer)).toBe(parseInt(i.expression.replace('₂', ''), 2));
    for (const i of each('number-base', 2)) expect(Number(i.answer)).toBe(parseInt(i.expression.slice(2), 16));
    for (const i of each('number-base', 3)) expect(i.answer).toBe(Number(i.expression).toString(2));
  });

  it("read two's complement", () => {
    for (const level of [1, 2] as const) {
      for (const i of each('twos-complement', level)) {
        const w = i.expression.length;
        const raw = parseInt(i.expression, 2);
        expect(Number(i.answer), i.expression).toBe(raw >= 2 ** (w - 1) ? raw - 2 ** w : raw);
      }
    }
  });

  it('move unit prefixes exactly', () => {
    const P: Record<string, number> = { G: 9, M: 6, k: 3, m: -3, 'µ': -6, n: -9 };
    for (const level of [1, 2, 3] as const) {
      for (const i of each('si-units', level)) {
        const m = /^([\d.]+) (G|M|k|m|µ|n)?(Ω|A|V|F|Hz|W|m|g)  =  \? (G|M|k|m|µ|n)?(?:Ω|A|V|F|Hz|W|m|g)$/.exec(i.expression);
        expect(m, i.expression).not.toBeNull();
        const shift = (m![2] ? P[m![2]]! : 0) - (m![4] ? P[m![4]]! : 0);
        expect(Number(i.answer) / (Number(m![1]) * 10 ** shift), i.expression).toBeCloseTo(1, 9);
      }
    }
  });

  it("apply Ohm's law and add resistors", () => {
    for (const i of each('ohms-law', 1)) {
      const [I, R] = i.expression.match(/\d+/g)!.map(Number);
      expect(Number(i.answer)).toBe(I! * R!);
    }
    for (const level of [2, 3] as const) for (const i of each('resistors', level)) expect(Number.isInteger(Number(i.answer)), i.expression).toBe(true);
  });

  it('find medians, means and z-scores', () => {
    for (const i of each('center', 1)) {
      const xs = i.expression.split(',').map(Number).sort((a, b) => a - b);
      expect(Number(i.answer)).toBe(xs[2]);
    }
    for (const i of each('center', 2)) {
      const xs = i.expression.split(',').map(Number);
      expect(Number(i.answer)).toBe(xs.reduce((a, b) => a + b, 0) / xs.length);
    }
    for (const i of each('z-score', 2)) {
      const [x, mu, sigma] = i.expression.match(/-?[\d.]+/g)!.map(Number);
      expect(Number(i.answer)).toBeCloseTo((x! - mu!) / sigma!, 9);
    }
  });

  it('grade big-O and boolean items by their key', () => {
    for (const i of each('big-o', 3)) expect(i.options).toContain(i.answer);
    for (const i of each('boolean-value', 3)) expect(['0', '1']).toContain(i.answer);
    for (const i of each('molar-mass', 3)) expect(reflexCorrect(i, i.answer.replace('.', ','))).toBe(true);
    // The question typed back is not the answer: only a plain decimal number counts.
    for (const i of each('number-base', 2)) {
      expect(reflexCorrect(i, i.expression)).toBe(false);
      expect(reflexCorrect(i, `0x${Number(i.answer).toString(16)}`)).toBe(false);
      expect(reflexCorrect(i, i.answer)).toBe(true);
    }
    for (const i of each('number-base', 1)) expect(reflexCorrect(i, `0b${i.expression.replace('₂', '')}`)).toBe(false);
  });
});
