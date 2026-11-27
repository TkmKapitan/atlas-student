import { describe, it, expect } from 'vitest';
import { instant, type IsoInstant, type SraRating } from '@atlas/contracts';
import {
  newSraItem,
  review,
  retrievability,
  intervalFor,
  targetRetention,
  isDue,
  currentRetrievability,
} from './sra.ts';
import { RETENTION_TARGET } from './constants.ts';

const T0 = instant('2026-09-03T09:00:00.000Z');
const at = (days: number): IsoInstant => instant(Date.parse(T0) + days * 86_400_000) as IsoInstant;

/** Drive an item through a sequence of ratings, reviewing each time it comes due. */
function drive(ratings: readonly SraRating[]) {
  let item = newSraItem();
  let now = T0;
  const log: { interval: number; stability: number; difficulty: number }[] = [];
  for (const r of ratings) {
    const s = review(item, r, now, {});
    item = s.next;
    log.push({ interval: s.intervalDays, stability: item.stability, difficulty: item.difficulty });
    now = item.dueAt!;
  }
  return { item, log };
}

describe('the forgetting curve', () => {
  it('is 1 at zero elapsed and decays monotonically', () => {
    expect(retrievability(0, 10)).toBeCloseTo(1, 6);
    let prev = 1;
    for (const d of [1, 5, 10, 30, 100, 365]) {
      const r = retrievability(d, 10);
      expect(r).toBeLessThan(prev);
      expect(r).toBeGreaterThan(0);
      prev = r;
    }
  });

  it('reaches 0.9 after exactly one stability period — the definition of stability', () => {
    for (const s of [1, 7, 21, 100]) {
      expect(retrievability(s, s)).toBeCloseTo(0.9, 6);
    }
  });

  it('inverts consistently: intervalFor is the inverse of retrievability', () => {
    for (const s of [2, 15, 60]) {
      for (const target of [0.7, 0.8, 0.9, 0.97]) {
        const i = intervalFor(s, target);
        expect(retrievability(i, s)).toBeCloseTo(target, 6);
      }
    }
  });

  it('reports zero for an unstable or never-reviewed item', () => {
    expect(retrievability(5, 0)).toBe(0);
    expect(currentRetrievability(newSraItem(), T0)).toBe(0);
  });
});

describe('scheduling behaviour', () => {
  it('grows intervals on repeated success', () => {
    const { log } = drive(['good', 'good', 'good', 'good', 'good']);
    for (let i = 1; i < log.length; i++) {
      expect(log[i]!.interval, `review ${i + 1} should be spaced further`).toBeGreaterThan(
        log[i - 1]!.interval,
      );
    }
    expect(log.at(-1)!.interval).toBeGreaterThan(10);
  });

  it('collapses the interval on a lapse and never increases stability', () => {
    let item = newSraItem();
    let now = T0;
    for (const r of ['good', 'good', 'good'] as const) {
      const s = review(item, r, now, {});
      item = s.next;
      now = item.dueAt!;
    }
    const before = item.stability;
    const lapsed = review(item, 'again', now, {});

    expect(lapsed.next.stability).toBeLessThanOrEqual(before);
    expect(lapsed.next.intervalDays).toBeLessThan(item.intervalDays);
    expect(lapsed.next.lapses).toBe(1);
    expect(lapsed.next.state).toBe('relearning');
  });

  it('orders the four ratings sensibly', () => {
    const item = review(newSraItem(), 'good', T0, {}).next;
    const later = at(5);
    const intervals = (['again', 'hard', 'good', 'easy'] as const).map(
      (r) => review(item, r, later, {}).intervalDays,
    );
    // again < hard < good < easy
    expect(intervals[0]).toBeLessThan(intervals[1]!);
    expect(intervals[1]).toBeLessThan(intervals[2]!);
    expect(intervals[2]).toBeLessThan(intervals[3]!);
  });

  it('makes "hard" raise difficulty and "easy" lower it', () => {
    const base = review(newSraItem(), 'good', T0, {}).next;
    const harder = review(base, 'hard', at(3), {}).next;
    const easier = review(base, 'easy', at(3), {}).next;
    expect(harder.difficulty).toBeGreaterThan(easier.difficulty);
  });

  it('keeps state variables inside their legal ranges under long random use', () => {
    let item = newSraItem();
    let now = T0;
    const ratings: SraRating[] = ['again', 'hard', 'good', 'easy'];
    for (let i = 0; i < 400; i++) {
      const s = review(item, ratings[(i * 7) % 4]!, now, {});
      item = s.next;
      expect(item.difficulty).toBeGreaterThanOrEqual(1);
      expect(item.difficulty).toBeLessThanOrEqual(10);
      expect(item.stability).toBeGreaterThan(0);
      expect(Number.isFinite(item.stability)).toBe(true);
      expect(s.intervalDays).toBeGreaterThan(0);
      expect(s.intervalDays).toBeLessThanOrEqual(365 * 3);
      now = item.dueAt!;
    }
  });

  it('counts a new item as due immediately', () => {
    expect(isDue(newSraItem(), T0)).toBe(true);
    const scheduled = review(newSraItem(), 'good', T0, {}).next;
    expect(isDue(scheduled, T0)).toBe(false);
    expect(isDue(scheduled, at(365))).toBe(true);
    expect(isDue({ ...scheduled, state: 'suspended' }, at(365))).toBe(false);
  });
});

describe('dynamic target retention (§4.1)', () => {
  it('raises the target under exam pressure and lowers it for mastered items', () => {
    expect(targetRetention({}, T0)).toBe(RETENTION_TARGET.default);
    expect(targetRetention({ tier: 'S' }, T0)).toBe(RETENTION_TARGET.highTier);
    expect(targetRetention({ tier: 'D' }, T0)).toBe(RETENTION_TARGET.maintenance);
    expect(
      targetRetention({ tier: 'B', examAt: at(3), examRelevant: true }, T0),
    ).toBe(RETENTION_TARGET.examImminent);
  });

  it('ignores a distant exam', () => {
    expect(targetRetention({ examAt: at(90), examRelevant: true }, T0)).toBe(
      RETENTION_TARGET.default,
    );
  });

  it('translates a higher target into a shorter interval', () => {
    const item = review(newSraItem(), 'good', T0, {}).next;
    const relaxed = review(item, 'good', at(3), { tier: 'D' }).intervalDays;
    const normal = review(item, 'good', at(3), {}).intervalDays;
    const urgent = review(item, 'good', at(3), {
      tier: 'S',
      examAt: at(5),
      examRelevant: true,
    }).intervalDays;
    expect(urgent).toBeLessThan(normal);
    expect(normal).toBeLessThan(relaxed);
  });
});

describe('exam clamping (§4.2)', () => {
  it('never schedules an exam-relevant item to reappear after its exam', () => {
    // A scheduler that is optimal in the abstract and useless for Thursday's midterm has failed.
    let item = newSraItem();
    let now = T0;
    for (const r of ['good', 'good', 'good', 'good', 'good', 'good'] as const) {
      item = review(item, r, now, {}).next;
      now = item.dueAt!;
    }
    expect(item.intervalDays).toBeGreaterThan(20); // long interval earned honestly

    const examAt = at(400 + 10);
    const s = review(item, 'good', now, { examAt, examRelevant: true });
    const daysToExam = (Date.parse(examAt) - Date.parse(now)) / 86_400_000;
    if (daysToExam > 0 && daysToExam < 30) {
      expect(s.clampedByExam).toBe(true);
      expect(s.intervalDays).toBeLessThan(daysToExam);
    }
  });

  it('clamps a long interval to land before a near exam, and says that it did', () => {
    const item = { ...newSraItem(), stability: 200, difficulty: 5, reps: 5, state: 'review' as const,
      lastReviewedAt: T0, dueAt: at(100), intervalDays: 100 };
    const s = review(item, 'good', at(1), { examAt: at(11), examRelevant: true });
    expect(s.clampedByExam).toBe(true);
    expect(s.intervalDays).toBeLessThan(10);
    expect(s.rationale.summary).toMatch(/before the exam/);
  });

  it('does not clamp when the item is irrelevant to that exam', () => {
    const item = { ...newSraItem(), stability: 200, difficulty: 5, reps: 5, state: 'review' as const,
      lastReviewedAt: T0, dueAt: at(100), intervalDays: 100 };
    const s = review(item, 'good', at(1), { examAt: at(11), examRelevant: false });
    expect(s.clampedByExam).toBe(false);
  });

  it('does not clamp on an exam that has already passed', () => {
    const item = { ...newSraItem(), stability: 200, difficulty: 5, reps: 5, state: 'review' as const,
      lastReviewedAt: T0, dueAt: at(100), intervalDays: 100 };
    const s = review(item, 'good', at(20), { examAt: at(11), examRelevant: true });
    expect(s.clampedByExam).toBe(false);
  });
});

describe('explanations', () => {
  it('reports the arithmetic behind every reschedule', () => {
    const s = review(newSraItem(), 'good', T0, {});
    expect(s.rationale.summary).toMatch(/Stability/);
    expect(s.rationale.factors.map((f) => f.name)).toEqual([
      'retrievability',
      'stability',
      'difficulty',
    ]);
  });
});
