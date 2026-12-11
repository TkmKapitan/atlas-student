/**
 * Insights: the last weeks of work, day by day — what the Progress screen draws as a grid of lit
 * days, a curve and a ranking.
 *
 * Every number comes from the record of work actually done (a page read to its end, a card
 * reviewed, a lesson finished, a bite or a game answered, a reflex drilled, a paper marked, a page
 * written from memory), never from time the app was open. Days are the student's own days, in
 * their time zone.
 */

import { startOfDayInstant, calendarDate, type IsoInstant } from '@atlas/contracts';
import type { AtlasApp } from './app.ts';

export type HabitKey = 'read' | 'cards' | 'lesson' | 'play' | 'gym' | 'practice' | 'recall';

export interface HabitRow {
  readonly key: HabitKey;
  /** How much was done each day, oldest first, one per day of `days`. */
  readonly counts: readonly number[];
  /** Share of the days with any of it, 0 to 1. */
  readonly consistency: number;
  /** Days in a row up to today (or up to yesterday, while today is still open). */
  readonly streak: number;
  readonly best: number;
  readonly total: number;
}

export interface StudyInsights {
  /** The days drawn, oldest first (YYYY-MM-DD). */
  readonly days: readonly string[];
  readonly habits: readonly HabitRow[];
  /** Everything done each day, oldest first. */
  readonly daily: readonly number[];
  /** Share of the days with any work at all, 0 to 1. */
  readonly consistency: number;
  /** The same share over the window's first and second halves, to say which way it is going. */
  readonly before: number;
  readonly after: number;
  readonly streak: number;
  readonly best: number;
}

const SOURCES: readonly { key: HabitKey; sql: string }[] = [
  { key: 'read', sql: `SELECT read_ended_at AS at FROM study_session WHERE deleted_at IS NULL AND state <> 'abandoned' AND read_ended_at >= ?` },
  { key: 'cards', sql: `SELECT reviewed_at AS at FROM card_review WHERE deleted_at IS NULL AND reviewed_at >= ?` },
  { key: 'lesson', sql: `SELECT finished_at AS at FROM lesson_run WHERE deleted_at IS NULL AND finished_at >= ?` },
  { key: 'play', sql: `SELECT answered_at AS at FROM bite_log WHERE deleted_at IS NULL AND answered_at >= ?` },
  { key: 'gym', sql: `SELECT answered_at AS at FROM reflex_attempt WHERE deleted_at IS NULL AND answered_at >= ?` },
  { key: 'practice', sql: `SELECT submitted_at AS at FROM attempt WHERE deleted_at IS NULL AND submitted_at >= ?` },
  { key: 'recall', sql: `SELECT written_at AS at FROM recall WHERE deleted_at IS NULL AND written_at >= ?` },
];

/** Days in a row with something, counted back from the last day (or from the one before, if the last is empty). */
function runs(counts: readonly number[]): { streak: number; best: number } {
  let best = 0;
  let run = 0;
  for (const c of counts) {
    run = c > 0 ? run + 1 : 0;
    best = Math.max(best, run);
  }
  let end = counts.length - 1;
  if (end >= 0 && counts[end] === 0) end -= 1;
  let streak = 0;
  for (let i = end; i >= 0 && counts[i]! > 0; i--) streak += 1;
  return { streak, best };
}

const share = (counts: readonly number[]): number => (counts.length === 0 ? 0 : counts.filter((c) => c > 0).length / counts.length);

/** The last `span` days of work (5 weeks unless asked otherwise, at most 26 weeks). */
export function studyInsights(app: AtlasApp, span = 35): StudyInsights {
  const n = Math.max(7, Math.min(182, Math.round(span)));
  const today = Date.parse(`${app.today}T00:00:00Z`);
  const days = Array.from({ length: n }, (_, i) => new Date(today - (n - 1 - i) * 86_400_000).toISOString().slice(0, 10));
  const index = new Map(days.map((d, i) => [d, i]));
  const since = startOfDayInstant(calendarDate(days[0]!), app.clock.timeZone());

  const habits = SOURCES.map(({ key, sql }): HabitRow => {
    const counts = new Array<number>(n).fill(0);
    for (const row of app.store.db.all<{ at: string | null }>(sql, [since])) {
      if (!row.at) continue;
      const i = index.get(app.toLocalDate(row.at as IsoInstant));
      if (i !== undefined) counts[i]! += 1;
    }
    const { streak, best } = runs(counts);
    return { key, counts, consistency: share(counts), streak, best, total: counts.reduce((a, b) => a + b, 0) };
  });

  const daily = days.map((_, i) => habits.reduce((sum, h) => sum + h.counts[i]!, 0));
  const half = Math.floor(n / 2);
  const { streak, best } = runs(daily);
  return {
    days,
    habits,
    daily,
    consistency: share(daily),
    before: share(daily.slice(0, half)),
    after: share(daily.slice(half)),
    streak,
    best,
  };
}
