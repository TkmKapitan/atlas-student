import { describe, expect, it } from 'vitest';
import { timeGuard, countdown, clockFace, breakFor } from './time-guard.ts';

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

  it('names the break that goes with the block', () => {
    expect(timeGuard({ ...base, sinceBreakMinutes: 25 }).line).toContain('5 minutes away');
    expect(timeGuard({ ...base, sinceBreakMinutes: 50, blockMinutes: 50 }).line).toContain('10 minutes away');
    expect(breakFor(25)).toBe(5);
    expect(breakFor(50)).toBe(10);
    expect(breakFor(0)).toBe(5);
  });

  it('counts the block and the box down, and the box past zero', () => {
    expect(countdown({ elapsedSeconds: 600, sinceBreakSeconds: 600, blockMinutes: 25, budgetMinutes: 60 })).toEqual({ blockLeft: 900, boxLeft: 3000 });
    expect(countdown({ elapsedSeconds: 4000, sinceBreakSeconds: 2000, blockMinutes: 25, budgetMinutes: 60 })).toEqual({ blockLeft: 0, boxLeft: -400 });
    expect(countdown({ elapsedSeconds: 10, sinceBreakSeconds: 10, blockMinutes: 0, budgetMinutes: 60 }).blockLeft).toBeNull();
    expect(clockFace(1122)).toBe('18:42');
    expect(clockFace(3725)).toBe('1:02:05');
    expect(clockFace(-190)).toBe('+3:10');
    expect(clockFace(Number.NaN)).toBe('0:00');
  });

  it('keeps quiet while the student chose to keep going', () => {
    expect(timeGuard({ ...base, sinceBreakMinutes: 30, elapsedMinutes: 30, snoozedUntilMinutes: 40 }).kind).toBe('fine');
    expect(timeGuard({ ...base, sinceBreakMinutes: 40, elapsedMinutes: 40, snoozedUntilMinutes: 40 }).kind).toBe('break');
  });
});
