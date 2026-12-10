import { describe, expect, it } from 'vitest';
import { numberRight, orderRight, readNumber, shuffled, starsFor } from './lesson-steps.ts';

describe('lesson steps', () => {
  it('reads numbers the way they are typed', () => {
    expect(readNumber('1/2')).toBe(0.5);
    expect(readNumber(' x = 4 ')).toBe(4);
    expect(readNumber('0,25')).toBe(0.25);
    expect(readNumber('.5')).toBe(0.5);
    expect(readNumber('two')).toBeNull();
    expect(readNumber('1/0')).toBeNull();
  });

  it('reads a percentage and a number with its unit, as other subjects write them', () => {
    expect(readNumber('95%')).toBe(95);
    expect(readNumber('%95')).toBe(95);
    expect(readNumber('1 saat')).toBe(1);
    expect(readNumber('70 mg/dL')).toBe(70);
    expect(readNumber('5cm')).toBe(5);
    expect(readNumber('2e3')).toBe(2000);
    // A range or a symbol is not a number to type.
    expect(readNumber('7-11')).toBeNull();
    expect(readNumber('2n')).toBeNull();
    expect(numberRight('95%', '95')).toBe(true);
    expect(numberRight('1 saat', '1')).toBe(true);
  });

  it('accepts a number close enough, and text only when it matches', () => {
    expect(numberRight('0.333', '1/3')).toBe(true);
    expect(numberRight('3', '3.1')).toBe(false);
    expect(numberRight('e', 'E')).toBe(true);
  });

  it('checks an order and never shows it already solved', () => {
    const items = ['a', 'b', 'c', 'd'];
    expect(orderRight(items, ['a', 'b', 'c', 'd'])).toBe(true);
    expect(orderRight(items, ['b', 'a', 'c', 'd'])).toBe(false);
    for (let seed = 1; seed < 40; seed++) expect(shuffled(items, seed)).not.toEqual(items);
    expect([...shuffled(items, 3)].sort()).toEqual(items);
  });

  it('gives stars from the first tries', () => {
    expect(starsFor(6, 6)).toBe(3);
    expect(starsFor(4, 6)).toBe(2);
    expect(starsFor(1, 6)).toBe(1);
  });
});
