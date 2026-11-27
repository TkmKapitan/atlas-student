/**
 * What the sources say about the exams, put where it belongs.
 *
 * Every page that arrives — a photo of the board, an announcement, a handout — is read for what it
 * says about the next paper (kernel: `findExamIntel`), and each finding goes to the one place it
 * changes something:
 *
 *   - **"IMPORTANT:"** becomes a key point of the topic it was written under. Study shows it,
 *     Prepare shows it, and the predicted paper is told the lecturer stressed it.
 *   - **"Homework:"** becomes a homework question in the past-question collection, because homework is
 *     the lecturer saying what kind of question they set.
 *   - **"Quiz 2 covers…" / "…not on the midterm"** draws that paper's scope: topics in, topics out.
 *   - **"90 minutes, closed book"** fills in the paper's length when it is missing, and is kept as a
 *     fact about how this lecturer sets papers.
 *   - **"Midterm: 30, Final: 50"** fills an empty weight.
 *
 * Two rules keep this honest. Anything that would *remove* or *contradict* what the student has —
 * a quiz "cancelled", a weight that disagrees — is proposed, never done: it waits for a click.
 * And everything done is recorded with the line it came from and exactly what it changed, so it can
 * be taken back (`dismissIntel`).
 *
 * `tidyAssessments` is the same idea applied to what the catalogue left behind: a "Quiz 20%" row
 * beside Quiz 1–4 counts the quizzes twice, and an assessment whose title is a paragraph of the
 * grading policy is not an exam. Those are removed, recorded, and can be restored.
 */

import {
  ok,
  err,
  isErr,
  atlasError,
  toCalendarDate,
  type Result,
  type AtlasError,
  type IsoInstant,
} from '@atlas/contracts';
import { findExamIntel, matchTopicByPieces, fold, type IntelFinding, type IntelExam } from '@atlas/kernel';
import { studentContext, systemContext } from '@atlas/store';
import type { AtlasApp } from './app.ts';
import { listTopics } from './setup.ts';
import { addPastQuestion, removePastQuestion } from './past-questions.ts';
import { addInsight, lecturersOf, removeInsight } from './instructors.ts';
import { raiseNotice } from './notifications.ts';
import { num, parseJson } from './util.ts';

export type IntelKindView = IntelFinding['kind'] | 'date' | 'cleanup';
export type IntelState = 'applied' | 'proposed' | 'dismissed' | 'noted';

export interface IntelView {
  readonly id: string;
  readonly courseId: string;
  readonly courseTitle: string;
  readonly kind: IntelKindView;
  readonly text: string;
  readonly quote: string | null;
  readonly state: IntelState;
  readonly origin: 'rule' | 'ai' | 'student';
  readonly assessment: { readonly id: string; readonly title: string } | null;
  readonly topic: { readonly id: string; readonly title: string; readonly weekNo: number | null } | null;
  readonly source: { readonly captureId: string | null; readonly documentId: string | null; readonly filename: string | null } | null;
  /** What ATLAS did with it, in a sentence. */
  readonly effect: string;
  readonly createdAt: string;
}

export interface IntelSource {
  readonly courseId: string;
  readonly text: string;
  readonly captureId?: string | null;
  readonly documentId?: string | null;
  /** The topic and week the page was filed under, when it was. */
  readonly topicId?: string | null;
  readonly weekNo?: number | null;
  readonly takenAt?: string | null;
}

interface Applied {
  readonly state: IntelState;
  readonly effect: string;
  readonly assessmentId: string | null;
  readonly topicId: string | null;
  readonly applied: Record<string, unknown>;
}

// --- reading a page -----------------------------------------------------------------------------

/**
 * Read a page for what it says about the exams and act on it. Returns what was found — new or
 * already known — so the caller can say so ("1 key point, 1 homework").
 */
export function gatherIntel(app: AtlasApp, source: IntelSource): IntelView[] {
  const course = app.store.repo('course').findById(source.courseId);
  if (!course) return [];
  const findings = findExamIntel(source.text);
  const out: IntelView[] = [];

  for (const finding of findings) {
    const dedupe = `${source.courseId}|${finding.kind}|${fold(finding.text).replace(/[^a-z0-9]+/g, ' ').trim()}`.slice(0, 400);
    const existing = app.store.repo('intel_item').findOne({ dedupe_key: dedupe });
    if (existing) {
      const view = intelView(app, String(existing.id));
      if (view) out.push(view);
      continue;
    }

    const applied = apply(app, source, finding);
    const row = app.store.repo('intel_item').insert(systemContext(app.now), {
      course_id: source.courseId,
      kind: finding.kind,
      assessment_id: applied.assessmentId,
      topic_id: applied.topicId,
      text: finding.text.slice(0, 1000),
      quote: finding.quote.slice(0, 600),
      details_json: JSON.stringify({
        exam: finding.exam,
        weeks: finding.weeks,
        sections: finding.sections,
        phrases: finding.phrases,
        upTo: finding.upTo,
        minutes: finding.minutes,
        questions: finding.questions,
        weightPct: finding.weightPct,
        rules: finding.rules,
        effect: applied.effect,
      }),
      capture_id: source.captureId ?? null,
      document_id: source.documentId ?? null,
      origin: 'rule',
      state: applied.state,
      applied_json: JSON.stringify(applied.applied),
      dedupe_key: dedupe,
    } as never);
    if (isErr(row)) continue;
    const view = intelView(app, String(row.value.id));
    if (view) out.push(view);
  }
  return out;
}

/** "1 key point, 1 homework question" — for the pile's reason line. */
export function describeFound(found: readonly IntelView[]): string {
  const counts = new Map<string, number>();
  const name: Record<string, [string, string]> = {
    must_know: ['key point', 'key points'],
    homework: ['homework question', 'homework questions'],
    scope: ['note on what a paper covers', 'notes on what papers cover'],
    excludes: ['note on what a paper leaves out', 'notes on what papers leave out'],
    format: ['note on a paper’s format', 'notes on papers’ format'],
    weight: ['grade weight', 'grade weights'],
    cancelled: ['possible cancellation', 'possible cancellations'],
  };
  for (const f of found) counts.set(f.kind, (counts.get(f.kind) ?? 0) + 1);
  const parts = [...counts.entries()]
    .filter(([k]) => name[k])
    .map(([k, n]) => `${n} ${name[k]![n === 1 ? 0 : 1]}`);
  return parts.length === 0 ? '' : ` Found ${parts.join(', ')} — see Possible exam → What the sources say.`;
}

function apply(app: AtlasApp, source: IntelSource, finding: IntelFinding): Applied {
  const assessment = resolveAssessment(app, source.courseId, finding.exam);
  const assessmentId = assessment ? String(assessment.id) : null;
  const title = assessment ? String(assessment.title) : finding.exam?.label ?? 'the next paper';
  const none = (effect: string, topicId: string | null = null): Applied => ({ state: 'noted', effect, assessmentId, topicId, applied: {} });

  switch (finding.kind) {
    case 'must_know': {
      const topicId = source.topicId ?? topicByWords(app, source.courseId, finding.text, source.weekNo ?? null);
      const topic = topicId ? app.store.repo('syllabus_topic').findById(topicId) : undefined;
      return {
        state: 'applied',
        effect: topic
          ? `Kept as a key point of “${shortTitle(String(topic.title))}”: Study, Prepare and the predicted paper use it.`
          : 'Kept as a key point of the course: the predicted paper uses it.',
        assessmentId,
        topicId: topicId ?? null,
        applied: {},
      };
    }

    case 'homework': {
      const takenOn = source.takenAt ? toCalendarDate(source.takenAt as IsoInstant, app.clock.timeZone()) : null;
      const topicId = source.topicId ?? topicByWords(app, source.courseId, finding.text, source.weekNo ?? null);
      const nodeId = topicId ? listTopics(app, source.courseId).find((t) => t.id === topicId)?.nodeId ?? null : null;
      const saved = addPastQuestion(app, {
        courseId: source.courseId,
        nodeId,
        prompt: finding.text,
        assessmentLabel: `Homework from class${takenOn ? ` (${takenOn})` : ''}`,
        assessmentKind: 'assignment',
        askedOn: takenOn,
        documentId: source.documentId ?? null,
        sourceKind: 'homework',
      });
      if (isErr(saved)) return none(`Homework, not added: ${saved.error.message}.`, topicId);
      return {
        state: 'applied',
        effect: 'Added to the past and practice questions as homework: the predicted paper and practice use it.',
        assessmentId,
        topicId: topicId ?? null,
        applied: { pastQuestionId: saved.value.pastQuestion.id },
      };
    }

    case 'scope':
    case 'excludes': {
      const topics = scopeTopics(app, source.courseId, finding);
      const verb = finding.kind === 'scope' ? 'in' : 'out of';
      if (!assessment) {
        return none(
          `Kept: it does not say which paper, so it is shown to the predicted paper as a note${topics.length > 0 ? ` (${topics.length} topic${topics.length === 1 ? '' : 's'})` : ''}.`,
        );
      }
      return {
        state: 'applied',
        effect:
          topics.length > 0
            ? `${topics.length} topic${topics.length === 1 ? '' : 's'} put ${verb} the scope of ${title}.`
            : `Kept with ${title}: the predicted paper is told, in these words.`,
        assessmentId,
        topicId: null,
        applied: { topicIds: topics },
      };
    }

    case 'format': {
      const changes: Record<string, unknown> = {};
      const effects: string[] = [];
      if (assessment && finding.minutes !== null && (assessment.duration_min === null || assessment.duration_min === undefined)) {
        app.store.repo('assessment').update(systemContext(app.now), String(assessment.id), { duration_min: finding.minutes } as never);
        changes.durationMin = finding.minutes;
        effects.push(`${title} set to ${finding.minutes} minutes`);
      }
      const insightIds: string[] = [];
      const course = app.store.repo('course').findById(source.courseId);
      for (const lecturer of lecturersOf(app, source.courseId)) {
        const made = addInsight(
          app,
          { instructorId: lecturer, courseCode: course?.code ? String(course.code) : null, kind: 'format', text: `${title}: ${finding.text}`.slice(0, 400) },
          'ai',
          { confidence: 0.9, evidence: [source.captureId ?? source.documentId ?? ''] },
        );
        if (!isErr(made)) insightIds.push(made.value.id);
      }
      if (insightIds.length > 0) effects.push('kept as how this lecturer sets papers');
      changes.insightIds = insightIds;
      return effects.length > 0
        ? { state: 'applied', effect: `${capital(effects.join('; '))}.`, assessmentId, topicId: null, applied: changes }
        : none('Kept as a note about the paper.');
    }

    case 'weight': {
      if (!assessment || finding.weightPct === null) return none(`No “${finding.exam?.label ?? 'paper'}” in this course to give the weight to.`);
      const current = assessment.weight_pct === null || assessment.weight_pct === undefined ? null : num(assessment.weight_pct);
      if (current === finding.weightPct) return none(`${title} is already ${current}%.`);
      if (current === null) {
        app.store.repo('assessment').update(systemContext(app.now), String(assessment.id), { weight_pct: finding.weightPct } as never);
        notice(app, source.courseId, `${title}: ${finding.weightPct}% — read from your upload`, `“${finding.quote}”. Correct it on Exams if that is wrong.`, `intel-weight:${String(assessment.id)}`);
        return { state: 'applied', effect: `${title} set to ${finding.weightPct}% of the grade.`, assessmentId, topicId: null, applied: { weightBefore: null, weightAfter: finding.weightPct } };
      }
      notice(
        app,
        source.courseId,
        `${title}: your upload says ${finding.weightPct}%, ATLAS has ${current}%`,
        `“${finding.quote}”. Nothing was changed — apply it under Possible exam → What the sources say, or ignore it.`,
        `intel-weight:${String(assessment.id)}:${finding.weightPct}`,
      );
      return { state: 'proposed', effect: `Waiting for you: change ${title} from ${current}% to ${finding.weightPct}%?`, assessmentId, topicId: null, applied: { weightBefore: current, weightAfter: finding.weightPct } };
    }

    case 'cancelled': {
      if (!assessment) return none('A cancellation, but it does not say of which paper.');
      notice(
        app,
        source.courseId,
        `${title} cancelled? — read from your upload`,
        `“${finding.quote}”. Nothing was removed. Confirm it under Possible exam → What the sources say.`,
        `intel-cancel:${String(assessment.id)}`,
      );
      return { state: 'proposed', effect: `Waiting for you: remove ${title}?`, assessmentId, topicId: null, applied: {} };
    }
  }
}

function notice(app: AtlasApp, courseId: string, title: string, body: string, dedupeKey: string): void {
  raiseNotice(app, {
    kind: 'intel',
    title: title.slice(0, 200),
    body: body.slice(0, 2000),
    severity: 'warning',
    channel: 'in_app',
    dedupeKey,
    entityKind: 'course',
    entityId: courseId,
    action: { view: 'possible', id: courseId },
  });
}

const capital = (s: string): string => (s.length === 0 ? s : s[0]!.toUpperCase() + s.slice(1));
const shortTitle = (t: string): string => {
  const head = t.split(/[:.;]/)[0] ?? t;
  return head.length > 60 ? `${head.slice(0, 57)}…` : head;
};

/** The topic a sentence is about, not later than the week it was written in. */
function topicByWords(app: AtlasApp, courseId: string, text: string, maxWeek: number | null): string | null {
  const topics = listTopics(app, courseId).map((t) => ({ id: t.id, title: t.title, weekNo: t.weekNo }));
  return matchTopicByPieces(text, topics, { maxWeek })?.topicId ?? null;
}

/**
 * The course's assessment a finding names: "Quiz 2" by its title; "the midterm" by its kind —
 * the next one coming, or the only one.
 */
export function resolveAssessment(app: AtlasApp, courseId: string, exam: IntelExam | null): Record<string, unknown> | null {
  if (!exam) return null;
  const rows = app.store.repo('assessment').findOrThrow({ course_id: courseId });
  const label = fold(exam.label).replace(/\s+/g, ' ').trim();
  const byTitle = rows.find((a) => fold(String(a.title)).replace(/\s+/g, ' ').trim() === label);
  if (byTitle) return byTitle;
  if (exam.kind === null || /\d/.test(label)) return null;
  const ofKind = rows.filter((a) => String(a.kind) === exam.kind);
  if (ofKind.length === 1) return ofKind[0]!;
  const next = ofKind
    .filter((a) => a.scheduled_at !== null && String(a.scheduled_at) > app.now)
    .sort((a, b) => String(a.scheduled_at).localeCompare(String(b.scheduled_at)))[0];
  return next ?? null;
}

/** The topics a scope or exclusion names: by week, and by the subject words it lists. */
function scopeTopics(app: AtlasApp, courseId: string, finding: IntelFinding): string[] {
  const topics = listTopics(app, courseId).map((t) => ({ id: t.id, title: t.title, weekNo: t.weekNo }));
  const out = new Set<string>();
  for (const t of topics) if (t.weekNo !== null && finding.weeks.includes(t.weekNo)) out.add(t.id);
  let furthest = 0;
  for (const phrase of finding.phrases) {
    const match = matchTopicByPieces(phrase, topics);
    if (!match) continue;
    out.add(match.topicId);
    furthest = Math.max(furthest, match.weekNo ?? 0);
  }
  // "Up to sequences": everything before the named topic as well.
  if (finding.kind === 'scope' && finding.upTo && furthest > 0) {
    for (const t of topics) if (t.weekNo !== null && t.weekNo <= furthest) out.add(t.id);
  }
  return [...out];
}

// --- reading back -------------------------------------------------------------------------------

export function intelView(app: AtlasApp, id: string): IntelView | null {
  const row = app.store.repo('intel_item').findById(id);
  if (!row) return null;
  const course = app.store.repo('course').findById(String(row.course_id));
  const assessment = row.assessment_id ? app.store.repo('assessment').findById(String(row.assessment_id), { includeDeleted: true } as never) : undefined;
  const topic = row.topic_id ? app.store.repo('syllabus_topic').findById(String(row.topic_id)) : undefined;
  const document = row.document_id ? app.store.repo('document').findById(String(row.document_id)) : undefined;
  const details = parseJson<{ effect?: string }>(row.details_json, {});
  return {
    id,
    courseId: String(row.course_id),
    courseTitle: String(course?.title ?? ''),
    kind: String(row.kind) as IntelKindView,
    text: String(row.text),
    quote: row.quote === null ? null : String(row.quote),
    state: String(row.state) as IntelState,
    origin: String(row.origin) as IntelView['origin'],
    assessment: assessment ? { id: String(assessment.id), title: String(assessment.title) } : null,
    topic: topic ? { id: String(topic.id), title: String(topic.title), weekNo: topic.week_no === null ? null : num(topic.week_no) } : null,
    source:
      row.capture_id || row.document_id
        ? {
            captureId: row.capture_id === null ? null : String(row.capture_id),
            documentId: row.document_id === null ? null : String(row.document_id),
            filename: document ? String(document.filename) : null,
          }
        : null,
    effect: details.effect ?? '',
    createdAt: String(row.created_at),
  };
}

export function listIntel(app: AtlasApp, courseId?: string): IntelView[] {
  const repo = app.store.repo('intel_item');
  const rows = courseId ? repo.findOrThrow({ course_id: courseId }) : repo.findAll();
  const order: Record<string, number> = { proposed: 0, applied: 1, noted: 2, dismissed: 3 };
  return rows
    .sort((a, b) => (order[String(a.state)] ?? 9) - (order[String(b.state)] ?? 9) || String(b.created_at).localeCompare(String(a.created_at)))
    .slice(0, 200)
    .map((r) => intelView(app, String(r.id)))
    .filter((v): v is IntelView => v !== null);
}

/** Key points the sources gave for a topic (or for the course, with no topic). */
export function keyPoints(app: AtlasApp, courseId: string, topicId?: string | null): IntelView[] {
  return listIntel(app, courseId).filter(
    (i) => i.kind === 'must_know' && i.state !== 'dismissed' && (topicId === undefined || i.topic?.id === topicId || (topicId !== null && i.topic === null)),
  );
}

/**
 * What the sources say about one paper's scope: topics in, topics out, and the lines themselves
 * for anything that named a book section or a subject no topic matched.
 */
export function sourceScope(app: AtlasApp, courseId: string, assessmentId: string | null): { include: Set<string>; exclude: Set<string>; lines: string[] } {
  const include = new Set<string>();
  const exclude = new Set<string>();
  const lines: string[] = [];
  for (const row of app.store.repo('intel_item').findOrThrow({ course_id: courseId })) {
    const kind = String(row.kind);
    if (kind !== 'scope' && kind !== 'excludes' && kind !== 'format' && kind !== 'must_know') continue;
    if (String(row.state) === 'dismissed') continue;
    const forThis = row.assessment_id === null || assessmentId === null || String(row.assessment_id) === assessmentId;
    if (!forThis) continue;
    const ids = parseJson<{ topicIds?: string[] }>(row.applied_json, {}).topicIds ?? [];
    if (row.assessment_id !== null && String(row.assessment_id) === assessmentId) {
      for (const id of ids) (kind === 'scope' ? include : kind === 'excludes' ? exclude : new Set<string>()).add(id);
    }
    const label = kind === 'must_know' ? 'The lecturer stressed' : kind === 'excludes' ? 'Not on the paper' : kind === 'scope' ? 'On the paper' : 'Format';
    lines.push(`${label}: ${String(row.text).slice(0, 300)}`);
  }
  return { include, exclude, lines: lines.slice(0, 12) };
}

// --- the student's word -------------------------------------------------------------------------

/** Take back what ATLAS did with a finding, or say no to a proposal. */
export function dismissIntel(app: AtlasApp, id: string): Result<IntelView, AtlasError> {
  const row = app.store.repo('intel_item').findById(id);
  if (!row) return err(atlasError('not_found', 'no such finding'));
  if (String(row.state) === 'dismissed') return ok(intelView(app, id)!);
  const applied = parseJson<Record<string, unknown>>(row.applied_json, {});
  const ctx = studentContext(app.now);

  if (String(row.state) === 'applied') {
    if (typeof applied.pastQuestionId === 'string') removePastQuestion(app, applied.pastQuestionId);
    for (const insight of (applied.insightIds as string[] | undefined) ?? []) removeInsight(app, insight);
    if (row.assessment_id && typeof applied.durationMin === 'number') {
      const a = app.store.repo('assessment').findById(String(row.assessment_id));
      if (a && num(a.duration_min) === applied.durationMin) app.store.repo('assessment').update(ctx, String(a.id), { duration_min: null } as never);
    }
    if (row.assessment_id && String(row.kind) === 'weight' && applied.weightBefore === null) {
      const a = app.store.repo('assessment').findById(String(row.assessment_id));
      if (a && num(a.weight_pct) === applied.weightAfter) app.store.repo('assessment').update(ctx, String(a.id), { weight_pct: null } as never);
    }
    if (String(row.kind) === 'cleanup' && typeof applied.assessmentId === 'string') {
      app.store.repo('assessment').restore(ctx, applied.assessmentId);
      for (const [sibling, before] of Object.entries((applied.weightsBefore as Record<string, number | null> | undefined) ?? {})) {
        app.store.repo('assessment').update(ctx, sibling, { weight_pct: before } as never);
      }
    }
  }

  app.store.repo('intel_item').update(ctx, id, { state: 'dismissed' } as never);
  return ok(intelView(app, id)!);
}

/** Say yes to a proposal: change the weight, or remove the cancelled paper. */
export function confirmIntel(app: AtlasApp, id: string): Result<IntelView, AtlasError> {
  const row = app.store.repo('intel_item').findById(id);
  if (!row) return err(atlasError('not_found', 'no such finding'));
  if (String(row.state) !== 'proposed') return err(atlasError('conflict', 'only a proposal waits for a yes'));
  const ctx = studentContext(app.now);
  const applied = parseJson<Record<string, unknown>>(row.applied_json, {});
  const assessmentId = row.assessment_id ? String(row.assessment_id) : null;
  if (!assessmentId) return err(atlasError('validation_failed', 'it does not say which paper'));

  if (String(row.kind) === 'weight' && typeof applied.weightAfter === 'number') {
    const r = app.store.repo('assessment').update(ctx, assessmentId, { weight_pct: applied.weightAfter } as never);
    if (isErr(r)) return r;
  } else if (String(row.kind) === 'cancelled') {
    const r = app.store.repo('assessment').softDelete(ctx, assessmentId, 'cancelled, read from an upload and confirmed');
    if (isErr(r)) return r;
    applied.assessmentId = assessmentId;
  }
  app.store.repo('intel_item').update(ctx, id, {
    state: 'applied',
    applied_json: JSON.stringify(applied),
    details_json: JSON.stringify({ ...parseJson<Record<string, unknown>>(row.details_json, {}), effect: 'Done, as you confirmed.' }),
  } as never);
  return ok(intelView(app, id)!);
}

// --- what the catalogue left behind -------------------------------------------------------------

const UMBRELLA = /^(quiz|quizzes|kisa sinav(lar)?|midterms?|vize|ara sinav(lar)?|homeworks?|odev(ler)?|assignments?)$/;
const NUMBERED = /^(quiz|kisa sinav|midterm|vize|ara sinav|homework|odev|assignment)\s*\d+$/;

/**
 * Remove assessment rows that are not exams: a "Quiz" next to Quiz 1…4 (it counts the quizzes
 * twice), and a "title" that is a sentence of the grading policy. Each removal is recorded as a
 * finding of its own and can be restored from there.
 */
export function tidyAssessments(app: AtlasApp): IntelView[] {
  const out: IntelView[] = [];
  const ctx = systemContext(app.now);
  for (const course of app.store.repo('course').findAll()) {
    const courseId = String(course.id);
    const rows = app.store.repo('assessment').findOrThrow({ course_id: courseId });

    for (const a of rows) {
      const title = String(a.title);
      const key = fold(title).replace(/\s+/g, ' ').trim();
      let reason: string | null = null;
      const weightsBefore: Record<string, number | null> = {};

      if (title.length > 60 && title.split(/\s+/).length > 8) {
        reason = `“${title.slice(0, 80)}…” is a sentence of the catalogue's grading policy, not an exam.`;
      } else if (UMBRELLA.test(key)) {
        const siblings = rows.filter((s) => s !== a && String(s.kind) === String(a.kind) && NUMBERED.test(fold(String(s.title)).replace(/\s+/g, ' ').trim()));
        if (siblings.length > 0) {
          const total = a.weight_pct === null ? null : num(a.weight_pct);
          const unweighted = siblings.filter((s) => s.weight_pct === null);
          if (total !== null && unweighted.length === siblings.length) {
            const each = Math.round((total / siblings.length) * 10) / 10;
            for (const s of siblings) {
              weightsBefore[String(s.id)] = null;
              app.store.repo('assessment').update(ctx, String(s.id), { weight_pct: each } as never);
            }
          }
          const sum = siblings.reduce((acc, s) => acc + (s.weight_pct === null ? 0 : num(s.weight_pct)), 0);
          reason =
            `“${title}”${total !== null ? ` (${total}%)` : ''} is the total of ${siblings.map((s) => String(s.title)).join(', ')} — keeping it counted them twice.` +
            (Object.keys(weightsBefore).length > 0 ? ` Its ${total}% was shared out equally (${Math.round((total! / siblings.length) * 10) / 10}% each) — correct them on Exams if they are not equal.` : '') +
            (total !== null && Object.keys(weightsBefore).length === 0 && Math.abs(sum - total) > 0.5 ? ` Note: they add up to ${sum}%, not ${total}%.` : '');
        }
      }
      if (reason === null) continue;

      const dedupe = `${courseId}|cleanup|${String(a.id)}`;
      if (app.store.repo('intel_item').findOne({ dedupe_key: dedupe })) continue;
      const gone = app.store.repo('assessment').softDelete(ctx, String(a.id), 'tidied: not an exam of its own');
      if (isErr(gone)) continue;
      const row = app.store.repo('intel_item').insert(ctx, {
        course_id: courseId,
        kind: 'cleanup',
        assessment_id: String(a.id),
        text: reason.slice(0, 1000),
        quote: null,
        details_json: JSON.stringify({ effect: 'Removed. Take it back if it was a real paper.' }),
        origin: 'rule',
        state: 'applied',
        applied_json: JSON.stringify({ assessmentId: String(a.id), weightsBefore }),
        dedupe_key: dedupe,
      } as never);
      if (!isErr(row)) {
        const view = intelView(app, String(row.value.id));
        if (view) out.push(view);
      }
    }
  }
  return out;
}
