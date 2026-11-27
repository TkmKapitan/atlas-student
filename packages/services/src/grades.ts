/**
 * Real results, and what they leave to be earned.
 *
 * Everything else in ATLAS estimates. This is the one place that holds what a lecturer actually
 * wrote on a paper: the mark for a quiz, a midterm, a final. From those and the weights the course
 * announced, two things follow by arithmetic, with no model in between:
 *
 *  - where the course stands — the share of the term's hundred points already earned, and the
 *    average over what has been marked;
 *  - what the rest must average for the course to finish on 50, 60, 70, 80 or 90 — "what do I need
 *    in the final", answered before the final rather than after it.
 *
 * No pass mark is assumed. Faculties differ, and many grade on a curve; the table gives the
 * arithmetic for each line and leaves the reading of it to the student, who knows the rule.
 */

import { z } from 'zod';
import { ok, err, isErr, atlasError, type Result, type AtlasError } from '@atlas/contracts';
import { studentContext } from '@atlas/store';
import type { AtlasApp } from './app.ts';
import { num, txResult } from './util.ts';

const TARGETS = [50, 60, 70, 80, 90] as const;

export interface GradeLine {
  readonly assessmentId: string;
  readonly title: string;
  readonly kind: string;
  readonly weightPct: number | null;
  readonly scheduledAt: string | null;
  readonly points: number | null;
  readonly maxPoints: number | null;
  readonly pct: number | null;
}

export interface GradeNeed {
  readonly target: number;
  /** The average the unmarked papers must reach; null when it cannot be worked out. */
  readonly needPct: number | null;
  readonly state: 'secured' | 'possible' | 'out_of_reach' | 'unknown';
}

export interface CourseStanding {
  readonly courseId: string;
  readonly code: string | null;
  readonly title: string;
  readonly lines: readonly GradeLine[];
  /** The weights announced, added up: 100 when the course's scheme is complete. */
  readonly weightTotal: number;
  readonly weightGraded: number;
  readonly weightLeft: number;
  /** Points of the course's hundred already earned. */
  readonly earned: number;
  /** The average over what has been marked, by weight. */
  readonly averagePct: number | null;
  readonly needs: readonly GradeNeed[];
  readonly note: string | null;
}

const round1 = (n: number): number => Math.round(n * 10) / 10;

/** With no dates to go by, the order a term runs in: quizzes, the midterm, the final, the resit. */
const termOrder = (title: string): number => (/b[uü]t|resit|make-?up/i.test(title) ? 4 : /final/i.test(title) ? 3 : /midterm|vize|ara s/i.test(title) ? 2 : 1);

export function standingView(app: AtlasApp): { courses: CourseStanding[] } {
  const grades = new Map(app.store.repo('grade').findAll().map((g) => [String(g.assessment_id), g]));
  const assessments = app.store.repo('assessment').findAll();

  const courses = app.store
    .repo('course')
    .findAll({ orderBy: [{ column: 'code' }, { column: 'title' }] })
    .filter((c) => num(c.archived) !== 1)
    .map((course): CourseStanding => {
      const lines: GradeLine[] = assessments
        .filter((a) => String(a.course_id) === String(course.id))
        .sort(
          (a, b) =>
            String(a.scheduled_at ?? '9999').localeCompare(String(b.scheduled_at ?? '9999')) ||
            termOrder(String(a.title)) - termOrder(String(b.title)) ||
            String(a.title).localeCompare(String(b.title)),
        )
        .map((a) => {
          const grade = grades.get(String(a.id));
          return {
            assessmentId: String(a.id),
            title: String(a.title),
            kind: String(a.kind),
            weightPct: a.weight_pct === null || a.weight_pct === undefined ? null : num(a.weight_pct),
            scheduledAt: a.scheduled_at === null || a.scheduled_at === undefined ? null : String(a.scheduled_at),
            points: grade ? num(grade.points) : null,
            maxPoints: grade ? num(grade.max_points) : null,
            pct: grade ? round1(num(grade.pct)) : null,
          };
        });

      const weighted = lines.filter((l) => l.weightPct !== null && l.weightPct > 0);
      const weightTotal = round1(weighted.reduce((sum, l) => sum + (l.weightPct ?? 0), 0));
      const graded = weighted.filter((l) => l.pct !== null);
      const weightGraded = round1(graded.reduce((sum, l) => sum + (l.weightPct ?? 0), 0));
      const earned = round1(graded.reduce((sum, l) => sum + ((l.weightPct ?? 0) * (l.pct ?? 0)) / 100, 0));
      const weightLeft = round1(weightTotal - weightGraded);
      const complete = Math.abs(weightTotal - 100) < 0.6;

      const needs: GradeNeed[] = TARGETS.map((target) => {
        if (!complete) return { target, needPct: null, state: 'unknown' };
        if (weightLeft <= 0) return { target, needPct: null, state: earned >= target ? 'secured' : 'out_of_reach' };
        const need = round1(((target - earned) / weightLeft) * 100);
        return { target, needPct: need, state: need <= 0 ? 'secured' : need > 100 ? 'out_of_reach' : 'possible' };
      });

      const unweighted = lines.filter((l) => l.weightPct === null || l.weightPct === 0).length;
      const note =
        lines.length === 0
          ? null
          : !complete
            ? `The weights entered add up to ${weightTotal}%, not 100%${unweighted > 0 ? ` (${unweighted} paper${unweighted === 1 ? ' has' : 's have'} no weight)` : ''} — what the rest must be cannot be worked out until they do.`
            : null;

      return {
        courseId: String(course.id),
        code: course.code ? String(course.code) : null,
        title: String(course.title),
        lines,
        weightTotal,
        weightGraded,
        weightLeft,
        earned,
        averagePct: weightGraded > 0 ? round1((earned / weightGraded) * 100) : null,
        needs,
        note,
      };
    })
    .filter((c) => c.lines.length > 0);

  return { courses };
}

export const gradeInput = z.union([
  z.object({ clear: z.literal(true) }),
  z
    .object({ points: z.number().min(0).max(10_000), maxPoints: z.number().positive().max(10_000).default(100) })
    .refine((g) => g.points <= g.maxPoints, 'more points than the paper had'),
]);

/** The mark a paper got. One per paper: entering it again corrects it, clearing takes it away. */
export function recordGrade(app: AtlasApp, assessmentId: string, raw: unknown): Result<CourseStanding, AtlasError> {
  const parsed = gradeInput.safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', 'a mark is points out of a maximum, and not more than the maximum'));
  const assessment = app.store.repo('assessment').findById(assessmentId);
  if (!assessment) return err(atlasError('not_found', 'no such paper'));

  const saved = txResult(app.store, () => {
    const ctx = studentContext(app.now);
    const repo = app.store.repo('grade');
    const existing = repo.findOne({ assessment_id: assessmentId });
    if ('clear' in parsed.data) {
      if (existing) {
        const gone = repo.softDelete(ctx, String(existing.id));
        if (isErr(gone)) return gone;
      }
      return ok(true);
    }
    const { points, maxPoints } = parsed.data;
    const values = { points, max_points: maxPoints, pct: (points / maxPoints) * 100, recorded_at: app.now };
    const written = existing
      ? repo.update(ctx, String(existing.id), values as never)
      : repo.insert(ctx, { assessment_id: assessmentId, ...values } as never);
    return isErr(written) ? written : ok(true);
  });
  if (isErr(saved)) return saved;

  const standing = standingView(app).courses.find((c) => c.courseId === String(assessment.course_id));
  return standing ? ok(standing) : err(atlasError('storage_failure', 'the course could not be read back'));
}
