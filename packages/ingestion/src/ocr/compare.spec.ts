/**
 * A hostile reading aimed at the alignment's memory budget.
 *
 * The orchestrator caps a reply at a million characters, but a million characters of "a\n" is
 * half a million lines, and the alignment used to allocate the full lines×lines matrix even
 * though its recurrence only ever touches a narrow band. The flood below passes every upstream
 * cap and spends its malice on that allocation: 20 000 lines per reading used to ask for 3.2 GB.
 * The cap on Float64Array turns that ask into a small refusal, so the test proves the point
 * without betting the machine's memory on it.
 */

import { describe, it, expect } from 'vitest';
import { compareReadings } from './compare.ts';

/** Run with a ceiling on any single Float64Array allocation, in bytes. */
function withFloat64Cap<T>(limit: number, fn: () => T): T {
  const Real = globalThis.Float64Array;
  const guarded = new Proxy(Real, {
    construct(target, args) {
      const first = args[0] as number | { byteLength?: number } | undefined;
      const bytes = typeof first === 'number' ? first * 8 : (first?.byteLength ?? 0);
      if (bytes > limit) throw new RangeError(`test refuses a ${bytes}-byte allocation`);
      return Reflect.construct(target, args);
    },
  });
  globalThis.Float64Array = guarded;
  try {
    return fn();
  } finally {
    globalThis.Float64Array = Real;
  }
}

describe('a reading built to exhaust memory', () => {
  it('aligns a flood of short lines without a quadratic allocation', () => {
    const flood = 'a\n'.repeat(20_000);

    const result = withFloat64Cap(64 * 1024 * 1024, () => compareReadings(flood, flood));

    // The comparison still happens — the band stores what the recurrence reads, no less.
    expect(result.totalLines).toBe(20_000);
    expect(result.agreedLines).toBe(20_000);
    expect(result.score).toBe(1);
  });

  it('keeps the walk-back honest when the readings differ by more than the band', () => {
    // The walk starts outside the stored band here. Those cells were unreachable in the full
    // matrix too, and must stay unreachable: nothing is matched, and the second reading's
    // lines are reported as extras rather than merged in.
    const first = 'one alpha\ntwo beta';
    const second = Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n');

    const result = compareReadings(first, second);

    expect(result.lines.map((l) => l.text)).toEqual(['one alpha', 'two beta']);
    expect(result.lines.every((l) => l.agreement === 0)).toBe(true);
    expect(result.extraLines).toHaveLength(30);
    expect(result.score).toBe(0);
  });
});
