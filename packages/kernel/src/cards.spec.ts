import { describe, it, expect } from 'vitest';
import { instant } from '@atlas/contracts';
import { scheduleCard, previewCard, dueLabel } from './cards.ts';
import { newSraItem } from './sra.ts';

const now = instant('2026-11-10T09:00:00.000Z');

describe('a flashcard through its steps', () => {
  it('learns in minutes, then graduates to days', () => {
    const fresh = newSraItem();
    expect(previewCard(fresh, now)).toMatchObject({ again: '1 min', hard: '6 min', good: '10 min' });

    const first = scheduleCard(fresh, 'good', now).next;
    expect(first.state).toBe('learning');
    expect(first.dueAt).toBe('2026-11-10T09:10:00.000Z');

    const graduated = scheduleCard(first, 'good', instant('2026-11-10T09:10:00.000Z')).next;
    expect(graduated.state).toBe('review');
    expect(graduated.intervalDays).toBeGreaterThanOrEqual(1);
  });

  it('comes back in ten minutes after a lapse, and then returns to days', () => {
    const learnt = scheduleCard(scheduleCard(newSraItem(), 'easy', now).next, 'good', instant('2026-11-20T09:00:00.000Z')).next;
    const lapsed = scheduleCard(learnt, 'again', instant('2026-12-20T09:00:00.000Z')).next;
    expect(lapsed.state).toBe('relearning');
    expect(lapsed.lapses).toBe(1);
    expect(lapsed.dueAt).toBe('2026-12-20T09:10:00.000Z');
    const back = scheduleCard(lapsed, 'good', instant('2026-12-20T09:10:00.000Z')).next;
    expect(back.state).toBe('review');
  });

  it('says a wait the way the buttons do', () => {
    expect(dueLabel(30_000)).toBe('1 min');
    expect(dueLabel(3 * 3_600_000)).toBe('3 h');
    expect(dueLabel(4 * 86_400_000)).toBe('4 d');
    expect(dueLabel(90 * 86_400_000)).toBe('3 mo');
  });
});
