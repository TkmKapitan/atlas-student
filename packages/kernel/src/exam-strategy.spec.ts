import { describe, it, expect } from 'vitest';
import { examStrategy } from './exam-strategy.ts';

const q = (ord: number, points: number, minutes: number, pct: number | null, answered = true) => ({ ord, points, minutes, estMinutes: 10, pct, answered });

describe('exam strategy', () => {
  it('budgets each question by its points and names the one that ate the clock', () => {
    const s = examStrategy([q(1, 10, 4, 1), q(2, 10, 25, 0.2), q(3, 10, 12, 0.8), q(4, 10, 0, null, false)], 45);
    expect(s.minutesPerPoint).toBe(1.1);
    expect(s.perQuestion.map((x) => x.pace)).toEqual(['quick', 'stuck', 'on_time', 'blank']);
    expect(s.advice.join(' ')).toContain('Question 2: 25 minutes');
    expect(s.advice.join(' ')).toContain('at the end went blank');
    // Quick and sure first, the stuck one and the blank last.
    expect(s.order).toEqual([1, 3, 2, 4]);
  });

  it('falls back to each question’s own estimate without a time limit', () => {
    const s = examStrategy([q(1, 5, 5, 1)], 0);
    expect(s.minutesPerPoint).toBeNull();
    expect(s.perQuestion[0]!.budgetMin).toBe(10);
  });
});
