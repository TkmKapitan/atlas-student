import { describe, it, expect, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { spendLimit, setSpendLimit, DEFAULT_USD_TRY } from './ai-spend.ts';

let app: AtlasApp | undefined;
afterEach(() => app?.close());

function open(): AtlasApp {
  const now = '2030-03-02T09:00:00.000Z';
  const clock: Clock = { now: () => instant(now), timeZone: () => 'UTC', today: () => calendarDate(now.slice(0, 10)) };
  const opened = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock, registry: new ProviderRegistry(0) });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;
  return app;
}

describe('the monthly spending limit for cloud models', () => {
  it('starts at zero lira: nothing may be spent', () => {
    const a = open();
    expect(spendLimit(a)).toMatchObject({ monthlyTry: 0, usdTry: DEFAULT_USD_TRY, spentTry: 0 });
    expect(a.ai.budget.limits.monthlyUsd).toBe(0);
  });

  it('turns a limit in lira into the governor\'s dollars at the student\'s rate', () => {
    const a = open();
    const set = setSpendLimit(a, { monthlyTry: 450, usdTry: 45 });
    expect(set.ok).toBe(true);
    expect(a.ai.budget.limits.monthlyUsd).toBeCloseTo(10);
    expect(a.ai.budget.limits.dailyUsd).toBeCloseTo(10);
    expect(spendLimit(a).monthlyTry).toBe(450);
    // Back to zero closes it again.
    setSpendLimit(a, { monthlyTry: 0, usdTry: 45 });
    expect(a.ai.budget.limits.monthlyUsd).toBe(0);
  });

  it('refuses a negative limit, an absurd one, or a rate that is not a rate', () => {
    const a = open();
    for (const bad of [{ monthlyTry: -1, usdTry: 45 }, { monthlyTry: 1e9, usdTry: 45 }, { monthlyTry: 10, usdTry: 0 }, { monthlyTry: Number.NaN, usdTry: 45 }, { monthlyTry: '10', usdTry: 45 }, null]) {
      expect(setSpendLimit(a, bad).ok, JSON.stringify(bad)).toBe(false);
    }
    expect(a.ai.budget.limits.monthlyUsd).toBe(0);
  });
});
