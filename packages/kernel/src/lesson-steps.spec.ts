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
