import { describe, expect, it } from 'vitest';
import { biteRef, planBiteRun } from './bite-run.ts';

describe('planBiteRun', () => {
  it('deals twelve with a recap at every sixth, of something earlier in the run', () => {
    const run = planBiteRun({ cards: 10, statements: 10, reflex: 10 }, 7);
    expect(run).toHaveLength(12);
    for (const pos of [5, 11]) {
      const slot = run[pos]!;
      expect(slot.kind).toBe('recap');
      if (slot.kind === 'recap') {
        expect(slot.of).toBeLessThan(pos - 1);
        expect(run[slot.of]!.kind).not.toBe('recap');
      }
    }
  });

  it('never deals more of a kind than there is, and each one once', () => {
    const run = planBiteRun({ cards: 1, statements: 2, reflex: 0 }, 3);
    const dealt = run.filter((s) => s.kind !== 'recap');
    expect(dealt.filter((s) => s.kind === 'card')).toHaveLength(1);
    expect(dealt.filter((s) => s.kind === 'statement').map((s) => (s.kind === 'statement' ? s.index : -1))).toEqual([0, 1]);
    expect(dealt.some((s) => s.kind === 'reflex')).toBe(false);
  });

  it('is empty when there is nothing to deal', () => {
    expect(planBiteRun({ cards: 0, statements: 0, reflex: 0 }, 1)).toEqual([]);
  });

  it('breaks up long runs of one kind when another is there', () => {
    const run = planBiteRun({ cards: 12, statements: 12, reflex: 12 }, 11).map((s) => s.kind);
    for (let i = 2; i < run.length; i += 1) {
      if (run[i] !== 'recap') expect(run[i] === run[i - 1] && run[i] === run[i - 2]).toBe(false);
    }
  });

  it('makes references the server accepts', () => {
    expect(biteRef()).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
  });
});
