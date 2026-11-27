/**
 * The gap panel: what the student does not know yet, among what has been taught — and what to do
 * about each gap.
 *
 * Every signal here is one ATLAS already keeps, read together rather than on separate screens:
 * mastery and the dimension that lags (they can do it but cannot say why), the last few answers,
 * how long since a topic was last practised, ideas the student said they did not know, a lesson
 * video that did not land, and whether the next exam covers the topic. A topic never practised is
 * a gap of its own kind — not known to be weak, simply not measured — and the cheapest thing to do
 * about it is a short test.
 *
 * Each gap says why it is a gap, in the student's terms, and offers the next step: the lesson, the
 * idea's primer, a test, the book's exercises.
 */

import type { Dimension } from '@atlas/contracts';
import type { AtlasApp } from './app.ts';
import { classPace } from './pace.ts';
import { listTopics } from './setup.ts';
import { loadMastery } from './learning.ts';
import { paperScope } from './prediction.ts';
import { readinessFor } from './mission.ts';
import { conceptsFor, conceptState } from './concepts.ts';
import { lessonsView, type LessonsView } from './lessons.ts';
import { num } from './util.ts';

export type GapKind = 'untested' | 'weak' | 'slipping' | 'shaky';

export interface GapAction {
  readonly kind: 'test' | 'lesson' | 'concept' | 'book';
  readonly label: string;
  readonly nodeId?: string;
  readonly topicId?: string;
  readonly url?: string;
  readonly conceptKey?: string;
}

export interface GapView {
  readonly courseId: string;
  readonly courseTitle: string;
  readonly topicId: string;
  readonly nodeId: string;
  readonly title: string;
  readonly weekNo: number | null;
  readonly kind: GapKind;
  /** 0 … 1: how much this gap matters now. */
  readonly severity: number;
  readonly mastery: number | null;
  /** Why it is a gap, in the student's terms. */
  readonly evidence: readonly string[];
  readonly actions: readonly GapAction[];
}

export interface CourseGapsView {
  readonly courseId: string;
  readonly code: string | null;
  readonly title: string;
  readonly taught: number;
  readonly measured: number;
  readonly nextExam: { title: string; at: string; weightPct: number | null; readiness: number | null; inScope: number } | null;
  readonly gaps: readonly GapView[];
  readonly summary: string;
}

export interface GapsView {
  /** The most pressing gaps across every course. */
  readonly top: readonly GapView[];
  readonly courses: readonly CourseGapsView[];
}

const DIMENSION_WORDS: Readonly<Record<Dimension, string>> = {
  recall: 'remembering the definitions',
  understanding: 'understanding why it works',
  application: 'applying it to a problem',
  problem_solving: 'solving unfamiliar problems',
  transfer: 'using it in a new setting',
  retention: 'keeping it over time',
};

const shortTitle = (title: string): string => (title.split(/[:.]/)[0] ?? title).trim().slice(0, 90);
const day = 86_400_000;

export function gapsView(app: AtlasApp, options: { lessons?: LessonsView } = {}): GapsView {
  const lessons = options.lessons ?? lessonsView(app);
  const pace = new Map(classPace(app).map((p) => [p.courseId, p]));
  const notLanded = new Set(
    app.store.db
      .all<{ topic_id: string }>(`SELECT topic_id FROM lesson_feedback WHERE deleted_at IS NULL AND verdict = 'not' AND topic_id IS NOT NULL`)
      .map((r) => r.topic_id),
  );

  const courses = app.store
    .repo('course')
    .findAll({ orderBy: [{ column: 'code' }, { column: 'title' }] })
    .filter((c) => num(c.archived) !== 1)
    .map((course): CourseGapsView => {
      const courseId = String(course.id);
      const courseTitle = String(course.title);
      const p = pace.get(courseId);
      const reach = Math.max(p?.classWeek ?? 0, p?.nextTopic?.weekNo ?? 0);
      const taught = listTopics(app, courseId).filter((t) => t.nodeId !== null && (t.weekNo === null ? reach > 0 : t.weekNo <= reach));

      const scope = paperScope(app, courseId, null);
      const inScope = new Set(scope.topics.map((t) => t.id));
      const exam = scope.assessment && scope.assessment.scheduled_at && String(scope.assessment.scheduled_at) > app.now ? scope.assessment : null;
      const examLabel = exam
        ? `${String(exam.title)} on ${new Date(String(exam.scheduled_at)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`
        : null;
      const examSoon = exam ? Date.parse(String(exam.scheduled_at)) - Date.parse(app.now) < 21 * day : false;
      const lessonTopics = new Map(lessons.courses.find((c) => c.courseId === courseId)?.topics.map((t) => [t.topicId, t]) ?? []);

      let measured = 0;
      const gaps: GapView[] = [];
      for (const topic of taught) {
        const m = loadMastery(app.store, topic.nodeId!);
        const evidence: string[] = [];
        let kind: GapKind;
        let severity: number;
        const mastery = m.evidenceCount > 0 ? Math.round(m.composite * 100) / 100 : null;

        if (m.evidenceCount === 0) {
          kind = 'untested';
          severity = 0.5;
          evidence.push('Taught, but never practised — ATLAS cannot tell yet whether you know it.');
        } else {
          measured++;
          severity = 1 - m.composite;
          kind = 'weak';
          evidence.push(`Mastery ${Math.round(m.composite * 100)}% from ${m.evidenceCount} answer${m.evidenceCount === 1 ? '' : 's'}.`);

          const recent = m.recentScores.slice(-3);
          const missed = recent.filter((s) => s < 0.5).length;
          if (recent.length >= 2 && missed >= 2) {
            severity += 0.1;
            evidence.push(`${missed} of your last ${recent.length} answers fell short.`);
          }

          const solid = (Object.entries(m.dimensions) as [Dimension, { value: number; effectiveEvidence: number }][])
            .filter(([, d]) => d.effectiveEvidence >= 0.5);
          const lagging = solid.sort((a, b) => a[1].value - b[1].value)[0];
          if (lagging && lagging[1].value < m.composite - 0.15 && lagging[1].value < 0.5) {
            evidence.push(`${DIMENSION_WORDS[lagging[0]][0]!.toUpperCase()}${DIMENSION_WORDS[lagging[0]].slice(1)} lags (${Math.round(lagging[1].value * 100)}%).`);
            if (m.composite >= 0.6) kind = 'shaky';
            severity = Math.max(severity, 0.4);
          }

          const idle = m.lastEvidenceAt ? Math.floor((Date.parse(app.now) - Date.parse(m.lastEvidenceAt)) / day) : 0;
          if (idle >= 21 && m.composite >= 0.5) {
            kind = 'slipping';
            severity = Math.max(severity, 0.35);
            evidence.push(`Not practised for ${idle} days — it fades.`);
          }
        }

        const unknown = conceptsFor(app, courseId, topic.title, 4).filter((c) => conceptState(app, courseId, c).state === 'unknown');
        if (unknown.length > 0) {
          severity += 0.1;
          evidence.push(`You said you did not know: ${unknown.map((c) => c.name).join(', ')}.`);
        }
        if (notLanded.has(topic.id)) {
          severity += 0.05;
          evidence.push('A lesson video on it did not land.');
        }
        if (inScope.has(topic.id) && examLabel) {
          severity *= examSoon ? 1.35 : 1.15;
          evidence.push(`In ${examLabel}.`);
        }
        severity = Math.min(1, Math.round(severity * 100) / 100);
        if (severity < 0.3) continue;

        const actions: GapAction[] = [{ kind: 'test', label: m.evidenceCount === 0 ? 'Test me — find out' : 'Test me again', nodeId: topic.nodeId!, topicId: topic.id }];
        const lesson = lessonTopics.get(topic.id)?.teachers[0]?.videos[0];
        if (lesson) actions.push({ kind: 'lesson', label: `Watch: ${lesson.channel}`, url: lesson.url, topicId: topic.id });
        for (const c of unknown.slice(0, 2)) actions.push({ kind: 'concept', label: `Learn: ${c.name}`, conceptKey: c.key, topicId: topic.id });
        const exercises = num(app.store.db.get<{ n: number }>(
          'SELECT COUNT(*) AS n FROM book_exercise WHERE deleted_at IS NULL AND topic_id = ?', [topic.id],
        )?.n);
        if (exercises > 0) actions.push({ kind: 'book', label: `${exercises} book exercise${exercises === 1 ? '' : 's'}`, topicId: topic.id });

        gaps.push({
          courseId,
          courseTitle,
          topicId: topic.id,
          nodeId: topic.nodeId!,
          title: shortTitle(topic.title),
          weekNo: topic.weekNo,
          kind,
          severity,
          mastery,
          evidence,
          actions,
        });
      }

      gaps.sort((a, b) => b.severity - a.severity || (a.weekNo ?? 99) - (b.weekNo ?? 99));
      const untested = gaps.filter((g) => g.kind === 'untested').length;
      const worst = gaps.find((g) => g.kind !== 'untested');
      const summary =
        taught.length === 0
          ? 'Nothing taught yet.'
          : gaps.length === 0
            ? `No gaps among the ${taught.length} topics taught so far.`
            : [
                worst ? `Biggest gap: ${worst.title}.` : '',
                untested > 0 ? `${untested} taught topic${untested === 1 ? ' has' : 's have'} never been tested — a short test on each finds the real gaps.` : '',
              ].filter(Boolean).join(' ');

      const ready = exam ? readinessFor(app, String(exam.id)) : null;
      return {
        courseId,
        code: course.code ? String(course.code) : null,
        title: courseTitle,
        taught: taught.length,
        measured,
        nextExam: exam
          ? {
              title: String(exam.title),
              at: String(exam.scheduled_at),
              weightPct: exam.weight_pct === null || exam.weight_pct === undefined ? null : num(exam.weight_pct),
              readiness: ready ? Math.round(ready.overall * 100) / 100 : null,
              inScope: inScope.size,
            }
          : null,
        gaps,
        summary,
      };
    });

  const top = courses
    .flatMap((c) => c.gaps)
    .sort((a, b) => b.severity - a.severity)
    .slice(0, 5);
  return { top, courses };
}
