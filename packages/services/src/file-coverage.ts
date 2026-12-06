/**
 * What each course has, week by week — so "which week's notes did I never put in?" has an answer.
 *
 * The files themselves are listed by the documents route (with what each one is and how it came
 * in), so the screen counts those by course, kind and format on its own. What it cannot see from
 * there is the week: a class photo is filed under a week, a note under a topic of a week, while a
 * file is the course's. So this gives, for each course, the weeks of its syllabus up to the class's
 * current week, and for each week its topics, the class photos filed under it and the notes written
 * on its topics. A week the class has reached with neither is the gap worth filling.
 *
 * Read-only; every query has its values bound.
 */

import type { AtlasApp } from './app.ts';
import { classPace } from './pace.ts';
import { listTopics } from './setup.ts';
import { num } from './util.ts';

export interface WeekMaterial {
  readonly weekNo: number;
  readonly topics: number;
  /** Class photos filed under this week. */
  readonly photos: number;
  /** Notes written on this week's topics. */
  readonly notes: number;
  /** Whether the class has reached this week yet. */
  readonly reached: boolean;
}

export interface CourseWeeks {
  readonly courseId: string;
  readonly classWeek: number;
  readonly weeks: readonly WeekMaterial[];
}

/** No syllabus runs longer than this; anything past it is a typing slip, not a week. */
const MAX_WEEKS = 30;

export function courseWeeks(app: AtlasApp): CourseWeeks[] {
  const db = app.store.db;
  const photos = new Map(
    db
      .all<{ k: string; n: number }>(
        `SELECT course_id || '|' || week_no AS k, COUNT(*) AS n FROM capture
          WHERE deleted_at IS NULL AND state = 'sorted' AND course_id IS NOT NULL AND week_no IS NOT NULL
          GROUP BY course_id, week_no`,
      )
      .map((r) => [r.k, num(r.n)]),
  );
  const notes = new Map(
    db
      .all<{ node_id: string; n: number }>(`SELECT node_id, COUNT(*) AS n FROM note WHERE deleted_at IS NULL AND node_id IS NOT NULL GROUP BY node_id`)
      .map((r) => [r.node_id, num(r.n)]),
  );

  return classPace(app).map((pace) => {
    const byWeek = new Map<number, { topics: number; notes: number }>();
    for (const t of listTopics(app, pace.courseId)) {
      if (t.weekNo === null || t.weekNo < 1 || t.weekNo > MAX_WEEKS) continue;
      const w = byWeek.get(t.weekNo) ?? { topics: 0, notes: 0 };
      w.topics += 1;
      if (t.nodeId !== null) w.notes += notes.get(String(t.nodeId)) ?? 0;
      byWeek.set(t.weekNo, w);
    }
    const classWeek = Math.max(0, Math.min(MAX_WEEKS, Math.floor(pace.classWeek ?? 0)));
    // Weeks with photos but no syllabus topic still count: the photo says the class met.
    for (const key of photos.keys()) {
      const [course, week] = key.split('|');
      const n = Number(week);
      if (course === pace.courseId && Number.isInteger(n) && n >= 1 && n <= MAX_WEEKS && !byWeek.has(n)) byWeek.set(n, { topics: 0, notes: 0 });
    }
    const last = Math.max(classWeek, ...byWeek.keys(), 0);
    const weeks: WeekMaterial[] = [];
    for (let w = 1; w <= last; w++) {
      const entry = byWeek.get(w) ?? { topics: 0, notes: 0 };
      weeks.push({ weekNo: w, topics: entry.topics, photos: photos.get(`${pace.courseId}|${w}`) ?? 0, notes: entry.notes, reached: w <= classWeek });
    }
    return { courseId: pace.courseId, classWeek, weeks };
  });
}
