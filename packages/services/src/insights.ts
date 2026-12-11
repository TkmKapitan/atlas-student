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
import { SKILLS } from '@atlas/kernel';
import type { AtlasApp } from './app.ts';
import { skillDomains } from './reflex.ts';
import { nodeCourseSql } from './scope.ts';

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

/**
 * Each kind of work: how to read it, and (`course`) the condition that keeps one course's share of
 * it, with as many `?` as it takes the course id. Reflex drills belong to a course by their skill.
 */
const SOURCES: readonly { key: HabitKey; sql: string; course: string | null }[] = [
  {
    key: 'read',
    sql: `SELECT s.read_ended_at AS at FROM study_session s WHERE s.deleted_at IS NULL AND s.state <> 'abandoned' AND s.read_ended_at >= ?`,
    course: `AND (s.course_id = ? OR ${nodeCourseSql('s.node_id')} = ?)`,
  },
  {
    key: 'cards',
    sql: `SELECT r.reviewed_at AS at FROM card_review r WHERE r.deleted_at IS NULL AND r.reviewed_at >= ?`,
    course: `AND r.card_id IN (SELECT id FROM card WHERE course_id = ?)`,
  },
  {
    key: 'lesson',
    sql: `SELECT lr.finished_at AS at FROM lesson_run lr WHERE lr.deleted_at IS NULL AND lr.finished_at >= ?`,
    course: `AND ${nodeCourseSql('lr.node_id')} = ?`,
  },
  {
    key: 'play',
    sql: `SELECT b.answered_at AS at FROM bite_log b WHERE b.deleted_at IS NULL AND b.answered_at >= ?`,
    course: `AND (${nodeCourseSql('b.node_id')} = ? OR (b.node_id IS NULL AND b.course IN (SELECT code FROM course WHERE id = ? UNION SELECT title FROM course WHERE id = ?)))`,
  },
  { key: 'gym', sql: `SELECT g.answered_at AS at FROM reflex_attempt g WHERE g.deleted_at IS NULL AND g.answered_at >= ?`, course: null },
  {
    key: 'practice',
    sql: `SELECT a.submitted_at AS at FROM attempt a WHERE a.deleted_at IS NULL AND a.submitted_at >= ?`,
    course: `AND ${nodeCourseSql('a.node_id')} = ?`,
  },
  {
    key: 'recall',
    sql: `SELECT rc.written_at AS at FROM recall rc WHERE rc.deleted_at IS NULL AND rc.written_at >= ?`,
    course: `AND rc.course_id = ?`,
  },
];

/** The SQL and its arguments for one kind of work, over every course or over one. */
function query(app: AtlasApp, source: (typeof SOURCES)[number], since: string, courseId: string | null): { sql: string; args: string[] } {
  if (courseId === null) return { sql: source.sql, args: [since] };
  if (source.course !== null) {
    const marks = source.course.split('?').length - 1;
    return { sql: `${source.sql} ${source.course}`, args: [since, ...Array<string>(marks).fill(courseId)] };
  }
  const row = app.store.db.get<{ title: string; code: string | null }>(`SELECT title, code FROM course WHERE id = ?`, [courseId]);
  const domains = row ? skillDomains(row.title, row.code) : new Set<string>();
  const skills = SKILLS.filter((s) => domains.has(s.domain)).map((s) => s.skill);
  if (skills.length === 0) return { sql: `${source.sql} AND 0`, args: [since] };
  return { sql: `${source.sql} AND g.skill IN (${skills.map(() => '?').join(', ')})`, args: [since, ...skills] };
}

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
export function studyInsights(app: AtlasApp, span = 35, courseId: string | null = null): StudyInsights {
  const n = Math.max(7, Math.min(182, Math.round(span)));
  const today = Date.parse(`${app.today}T00:00:00Z`);
  const days = Array.from({ length: n }, (_, i) => new Date(today - (n - 1 - i) * 86_400_000).toISOString().slice(0, 10));
  const index = new Map(days.map((d, i) => [d, i]));
  const since = startOfDayInstant(calendarDate(days[0]!), app.clock.timeZone());

  const habits = SOURCES.map((source): HabitRow => {
    const { key } = source;
    const { sql, args } = query(app, source, since, courseId);
    const counts = new Array<number>(n).fill(0);
    for (const row of app.store.db.all<{ at: string | null }>(sql, args)) {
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
