/**
 * The governor must fail closed on a cost that is not a usable number. One malformed cloud
 * reply used to record NaN, and every NaN comparison is false — so every later dispatch read
 * as "within budget" for the whole 30-day window. An unusable cost counts as the cap reached.
 */

import { describe, it, expect } from 'vitest';
import { instant } from '@atlas/contracts';
import { BudgetGovernor, type Spend } from './budget.ts';

const NOW = instant('2026-09-03T09:00:00.000Z');
const DAY_MS = 86_400_000;

const spend = (usd: number): Spend => ({
  at: NOW, usd, provider: 'c', model: 'm', taskKind: 'classify_error',
  local: false, promptTokens: 10, completionTokens: 10, latencyMs: 5,
});

const governor = () => new BudgetGovernor({ monthlyUsd: 5, dailyUsd: 1, perCallUsd: 0.5 });

describe('a cost that is not a usable number fails closed', () => {
  it('treats a recorded NaN cost as the budget spent, not as free calls', () => {
    const g = governor();
    g.record(spend(NaN));
    expect(g.spentSince(NOW, DAY_MS)).toBe(Infinity);
    expect(g.check(0.001, NOW, false).allowed).toBe(false);
    // Even a zero estimate is refused: the cap counts as reached, not merely exhausted.
    expect(g.check(0, NOW, false).allowed).toBe(false);
    // The settings screen must not be told NaN either.
    expect(Number.isNaN(g.usage(NOW).dailyUsd)).toBe(false);
    expect(Number.isNaN(g.usage(NOW).monthlyUsd)).toBe(false);
  });

  it('treats Infinity and negative costs the same way', () => {
    for (const bad of [Infinity, -Infinity, -0.01]) {
      const g = governor();
      g.record(spend(bad));
      expect(g.check(0.001, NOW, false).allowed, String(bad)).toBe(false);
    }
  });

  it('refuses a non-finite or negative estimate outright', () => {
    const g = governor();
    for (const bad of [NaN, Infinity, -1]) {
      expect(g.check(bad, NOW, false).allowed, String(bad)).toBe(false);
    }
  });

  it('fails closed on unusable costs restored from history too', () => {
    const g = governor();
    g.hydrate([spend(NaN)]);
    expect(g.check(0.001, NOW, false).allowed).toBe(false);
  });

  it('still lets local inference run with a poisoned history', () => {
    const g = governor();
    g.record(spend(NaN));
    expect(g.check(0, NOW, true).allowed).toBe(true);
  });

  it('meters honest spend exactly as before', () => {
    const g = governor();
    g.record(spend(0.4));
    expect(g.spentSince(NOW, DAY_MS)).toBe(0.4);
    expect(g.check(0.5, NOW, false).allowed).toBe(true);
    expect(g.check(0.7, NOW, false).allowed).toBe(false);
  });
});
