import { describe, it, expect } from 'vitest';
import { PUZZLES, checkNumber, numbersIn, puzzleOfTheDay } from './puzzles.ts';

describe('the puzzles themselves', () => {
  it('are well formed: unique ids, two hints, and a number that agrees with the written answer', () => {
    expect(new Set(PUZZLES.map((p) => p.id)).size).toBe(PUZZLES.length);
    for (const p of PUZZLES) {
      expect(p.hints).toHaveLength(2);
      expect(p.solution.length).toBeGreaterThan(40);
      if (p.value !== undefined) expect(checkNumber(p, p.answer), p.id).toBe('right');
    }
  });

  it('include the thousand bottles, answered 10', () => {
    const bottles = PUZZLES.find((p) => p.id === 'poison-bottles')!;
    expect(checkNumber(bottles, '10 tasters, one per binary digit')).toBe('right');
    // The answer early, other numbers after: a model reads it.
    expect(checkNumber(bottles, '10, because 2^9 = 512 is too few')).toBe('mentions');
    expect(checkNumber(bottles, 'Binary: 2^10 = 1024, so 10')).toBe('right');
    expect(checkNumber(bottles, 'en az 10 kişi')).toBe('right');
    expect(checkNumber(bottles, '9')).toBe('wrong');
    expect(checkNumber(bottles, 'binary digits')).toBe('none');
  });
});

describe('reading a number answer', () => {
  it('reads fractions, percentages, decimal commas and roots', () => {
    expect(numbersIn('2/3')).toEqual([2 / 3]);
    expect(numbersIn('%31')).toEqual([0.31]);
    expect(numbersIn('about 31%')).toEqual([0.31]);
    expect(numbersIn('0,25')).toEqual([0.25]);
    expect(numbersIn('7.5 degrees')).toEqual([7.5]);
    expect(numbersIn('√5')[0]).toBeCloseTo(2.236, 3);
  });

  it('accepts an equivalent form within the tolerance', () => {
    const monty = PUZZLES.find((p) => p.id === 'monty-hall')!;
    expect(checkNumber(monty, '2/3')).toBe('right');
    expect(checkNumber(monty, '0.667')).toBe('right');
    expect(checkNumber(monty, '1/2')).toBe('wrong');
  });
});

describe('the puzzle of the day', () => {
  it('is the same all day, and skips what is done', () => {
    const a = puzzleOfTheDay('2026-10-04', new Set());
    expect(puzzleOfTheDay('2026-10-04', new Set())?.id).toBe(a?.id);
    expect(puzzleOfTheDay('2026-10-04', new Set([a!.id]))?.id).not.toBe(a?.id);
    expect(puzzleOfTheDay('2026-10-04', new Set(PUZZLES.map((p) => p.id)))).toBeNull();
  });
});
