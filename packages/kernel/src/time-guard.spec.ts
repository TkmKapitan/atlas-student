import { describe, expect, it } from 'vitest';
import { timeGuard } from './time-guard.ts';

describe('timeGuard', () => {
  const base = { elapsedMinutes: 10, sinceBreakMinutes: 10, blockMinutes: 25, plannedMinutes: 60, pace: 1 };

  it('says how much of the plan is left while all is well', () => {
    const s = timeGuard(base);
    expect(s.kind).toBe('fine');
    expect(s.budgetMinutes).toBe(60);
  });

  it('suggests a break after a block of work, not before', () => {
    expect(timeGuard({ ...base, sinceBreakMinutes: 24 }).kind).toBe('fine');
    expect(timeGuard({ ...base, sinceBreakMinutes: 25 }).kind).toBe('break');
    expect(timeGuard({ ...base, sinceBreakMinutes: 90, blockMinutes: 0 }).kind).toBe('fine');
  });

  it('asks about being stuck a quarter past the budget, scaled by pace', () => {
    expect(timeGuard({ ...base, elapsedMinutes: 74, sinceBreakMinutes: 0 }).kind).toBe('fine');
    expect(timeGuard({ ...base, elapsedMinutes: 75, sinceBreakMinutes: 0 }).kind).toBe('over');
    expect(timeGuard({ ...base, elapsedMinutes: 75, sinceBreakMinutes: 0, pace: 1.5 }).kind).toBe('fine');
  });

  it('keeps quiet while the student chose to keep going', () => {
    expect(timeGuard({ ...base, sinceBreakMinutes: 30, elapsedMinutes: 30, snoozedUntilMinutes: 40 }).kind).toBe('fine');
    expect(timeGuard({ ...base, sinceBreakMinutes: 40, elapsedMinutes: 40, snoozedUntilMinutes: 40 }).kind).toBe('break');
  });
});
