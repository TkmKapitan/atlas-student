/**
 * Studying a topic, as one thing that happens rather than a form to fill in afterwards.
 *
 * The old flow asked the student to read something, somewhere, by themselves, and then come back
 * and tell ATLAS how it went on a slider. Every number downstream — mastery, the ladder, the
 * schedule, the exam prediction — was therefore built on self-report, which is the one input a
 * learning system cannot check. Someone who believes they understood the chapter grades
 * themselves as having understood the chapter, and the model believes them until the exam.
 *
 * A session here is the whole arc:
 *
 *   **Open the reading.** Not "go and find chapter 7" — the actual pages, located in the books
 *   already imported for the course, with the reason they were chosen shown next to them. If
 *   nothing matches, it says so rather than opening page 1 and hoping.
 *
 *   **Read, and write.** The note pane and the reader are the same screen, and a note taken here
 *   is anchored to the page it came from and the topic it is about — which is what later lets
 *   ATLAS say "written about at length and never once attempted".
 *
 *   **Ask.** A tutor grounded in the page in front of the student, so the question can be "what
 *   does this line mean" rather than a general enquiry about integrals.
 *
 *   **Be checked.** Questions at the rung the ladder says is next, answered in writing, marked by
 *   the same marker that marks exam papers, recorded as real evidence with real timings. The
 *   score that reaches mastery is now produced by marking answers rather than by a slider.
 *
 * The tutor closes during the check, and that is deliberate: a check the tutor helped with
 * measures the tutor. It reopens with the marking, when the explanation is worth having.
 */

import { z } from 'zod';
import { GUIDE } from './pedagogy.ts';
import {
  ok,
  err,
  isErr,
  atlasError,
  epochMs,
  instant,
  type Result,
  type AtlasError,
  type Message,
  type NodeId,
  type QuestionLevel,
} from '@atlas/contracts';
import { studentContext, systemContext } from '@atlas/store';
import { withoutKeys, withoutPaths } from '@atlas/ai';
import { commonWords, fold, locateReading, weekFileSpan, READING_FOUND_SCORE, type ReadingPage, type ReadingSpan, type ReadingSubject } from '@atlas/kernel';
import { conceptsFor } from './concepts.ts';
import type { AtlasApp } from './app.ts';
import { loadDifficulty } from './difficulty.ts';
import { dimensionFor } from './exam.ts';
import { recordAttempt, type RecordAttemptResult } from './learning.ts';
import { markResponse } from './marking.ts';
import { extractExercises } from './exercises.ts';
import { generateQuestions, generateTrueFalse, loadQuestion, papersUseChoice, pickQuestion, weekScope, type BankQuestion } from './questions.ts';
import { num, parseJson, txResult } from './util.ts';
import { completeTask } from './mission.ts';
import { chosenPages, notePhrases, rememberFoundPages, topicNotes, topicOfNode } from './materials.ts';
import { sectionSpan } from './concepts.ts';
import { bestPageText } from './ocr.ts';
import { earlierContext } from './tutor-context.ts';
import { lecturerWay, lecturerWayLines, singular, WEAK_MATCH } from './lecturer-style.ts';
import { nameScrubber } from './prediction.ts';
import { DocumentRoles, type DocumentRole } from './documents.ts';

/** How many questions a check asks when the caller does not say. */
const DEFAULT_CHECK_QUESTIONS = 4;

/**
 * What a check has to reach for the topic to count as learned. Below it the topic goes back to
 * reading — a student who says "I studied it" and then scores 40% has not, whatever the slider
 * would have said.
 */
export const PASS_PCT = 0.7;
/** After a failed check, how much reading has to happen before the next check is allowed. */
const REREAD_MIN_PAGES = 2;
const REREAD_MIN_MINUTES = 5;
const MAX_CHECK_QUESTIONS = 8;

/**
 * The most one page-turn report can add to the reading time.
 *
 * A page left open while the student went to lunch is not two hours of reading, and letting it
 * count as such would corrupt the one honest measure of effort in the session. Five minutes is
 * above how long a dense page actually takes and far below how long a forgotten tab stays open.
 */
const MAX_PAGE_TICK_MS = 5 * 60_000;

/** How much of a page is given to the tutor as context. Enough for a page, not for a chapter. */
const TUTOR_PAGE_CHARS = 6_000;

/**
 * How many pages are scanned when locating a reading.
 *
 * A ceiling rather than a promise: courses with a whole shelf of scanned books would otherwise
 * turn "press Study" into a second of held breath. When it bites, it is said out loud.
 */
const MAX_PAGES_SCANNED = 5_000;

// --- views -------------------------------------------------------------------

export interface StudyReading {
  readonly documentId: string;
  readonly filename: string;
  readonly pageCount: number;
  readonly firstPage: number;
  readonly lastPage: number;
  /** Where the reader opens. Inside the span, and usually its first page. */
  readonly bestPage: number;
  readonly chosenBy: 'atlas' | 'student';
  /** Why these pages. Shown verbatim, because §63 asks that this be answerable. */
  readonly why: string;
  /** What the document is to its course — the book, the lecturer's notes … — when the student said. */
  readonly role: DocumentRole | null;
  /**
   * The whole reading, in order, when it runs across files: the end of one handout and the start
   * of the next. One part (this span) otherwise.
   */
  readonly parts: readonly ReadingPart[];
}

/** One stretch of a reading: a document and a run of its pages. */
export interface ReadingPart {
  readonly documentId: string;
  readonly filename: string;
  readonly firstPage: number;
  readonly lastPage: number;
}

/** One document of the course that covers the topic, and where. */
export interface ReadingSource {
  readonly documentId: string;
  readonly filename: string;
  readonly role: DocumentRole | null;
  readonly firstPage: number;
  readonly lastPage: number;
  readonly why: string;
  /** The one open now. */
  readonly current: boolean;
}

export interface StudyAlternative {
  readonly documentId: string;
  readonly filename: string;
  readonly firstPage: number;
  readonly lastPage: number;
  readonly why: string;
}

export interface StudyCheckView {
  readonly ord: number;
  readonly questionId: string;
  readonly prompt: string;
  readonly kind: string;
  readonly level: QuestionLevel;
  readonly estMinutes: number;
  readonly options: readonly { id: string; ord: number; text: string }[];
  /** The options chosen, for a multiple-choice question — any number of them. */
  readonly optionIds: readonly string[];
  /** A true-or-false block: the verdict given on each statement, by its id. */
  readonly verdicts: Readonly<Record<string, boolean>>;
  readonly responseText: string | null;
  readonly selfConfidence: number | null;
  readonly answered: boolean;
  /** Null until the paper is handed in. Null *after* it means nobody could mark it. */
  readonly score: number | null;
  readonly gradedBy: string | null;
  readonly graderNote: string | null;
  readonly missedStep: number | null;
  /** Only after marking: showing the answer key before then would be a gift, not a check. */
  readonly answerKey: string | null;
  readonly expectedSteps: readonly string[];
  /**
   * Set when this is the book's own exercise rather than one written for the student. Carries the
   * page it is printed on, so the student can look at the real thing — a text layer loses figures
   * and the occasional symbol, and a problem that refers to a diagram is unanswerable without it.
   */
  readonly fromBook: { readonly documentId: string; readonly page: number } | null;
}

export interface StudyView {
  readonly id: string;
  readonly nodeId: NodeId;
  readonly label: string;
  readonly courseId: string | null;
  readonly courseTitle: string | null;
  readonly taskId: string | null;
  readonly state: 'reading' | 'checking' | 'done' | 'abandoned';
  readonly reading: StudyReading | null;
  /** Why there is no reading, when there is none. Never silently empty. */
  readonly readingNote: string | null;
  readonly minutesRead: number;
  readonly pagesRead: number;
  /** What the check will be asked at, and why that rung. */
  readonly level: QuestionLevel;
  readonly ladderReason: string;
  readonly checks: readonly StudyCheckView[];
  readonly score: number | null;
  readonly outOf: number | null;
  readonly verdict: string | null;
  readonly startedAt: string;
  /** How many of this check's questions the student had met before it — said, never hidden. */
  readonly repeats: number;
  /** What the check could not get (fewer questions than asked, and why). Null when it got everything. */
  readonly checkNote: string | null;
  /** Whether this topic's last check was passed. `reread` means the reading comes before any check. */
  readonly gate: { readonly state: 'learned' | 'reread'; readonly scorePct: number | null; readonly reason: string | null } | null;
}

/** What handing in the check produced, on top of the session itself. */
export interface StudyResult {
  readonly session: StudyView;
  /** One per question that produced evidence, in order. */
  readonly evidence: readonly {
    ord: number;
    score: number;
    masteryBefore: number;
    masteryAfter: number;
    applied: boolean;
    explanation: string;
  }[];
  readonly masteryBefore: number;
  readonly masteryAfter: number;
  readonly xpAwarded: number;
  /** Set when the marking moved the ladder. */
  readonly stage: RecordAttemptResult['stage'] | null;
  readonly repairOpened: boolean;
  /** Passed (the topic is learned, the task is done) or not (back to the reading). */
  readonly gate: { readonly passed: boolean; readonly scorePct: number; readonly reason: string } | null;
}

// --- starting ----------------------------------------------------------------

export interface StartStudyInput {
  readonly nodeId: string;
  readonly taskId?: string | null | undefined;
  /**
   * `test`: "I studied this already — check me." Skips straight to the questions, unless the last
   * check on this topic was failed, in which case the reading has to come first.
   */
  readonly mode?: 'read' | 'test' | undefined;
  readonly count?: number | undefined;
}

/**
 * Open a session, or return the one already open.
 *
 * Idempotent by design and by index: pressing Study twice must not produce two sessions, because
 * the pages read would then be split across them and neither would be a true record of anything.
 */
export async function startStudy(
  app: AtlasApp,
  input: StartStudyInput,
): Promise<Result<StudyView, AtlasError>> {
  const node = app.store.repo('kg_node').findById(input.nodeId);
  if (!node) return err(atlasError('not_found', 'topic not found'));

  const open = app.store
    .repo('study_session')
    .findOrThrow({ node_id: input.nodeId }, { orderBy: { column: 'started_at', direction: 'desc' } })
    .find((row) => String(row.state) === 'reading' || String(row.state) === 'checking');

  if (input.mode === 'test' && gateOf(app, input.nodeId)?.state === 'reread') {
    return err(
      atlasError(
        'conflict',
        'the last check on this topic was not passed, so it is not learned yet — read it again first, then the check opens',
      ),
    );
  }

  if (open) {
    if (input.mode === 'test' && String(open.state) === 'reading') {
      return beginCheck(app, { sessionId: String(open.id), count: input.count, skipReading: true });
    }
    const view = buildView(app, String(open.id));
    return view === null
      ? err(atlasError('storage_failure', 'the session could not be read back'))
      : ok(view);
  }

  const courseId = courseOf(app, input.nodeId);

  const created = app.store.repo('study_session').insert(studentContext(app.now), {
    node_id: input.nodeId,
    course_id: courseId,
    task_id: input.taskId ?? null,
    ...placeReading(app, courseId, input.nodeId, String(node.label)),
    state: 'reading',
    started_at: app.now,
    pages_seen_json: '{}',
  } as never);
  if (isErr(created)) return created;

  if (input.mode === 'test') {
    return beginCheck(app, { sessionId: String(created.value.id), count: input.count, skipReading: true });
  }

  const view = buildView(app, String(created.value.id));
  return view === null
    ? err(atlasError('storage_failure', 'the session could not be read back'))
    : ok(view);
}

/**
 * Where to read a topic: the pages chosen for it by hand first, then a search of the course's
 * books for its catalogue wording and for the phrases the student's own class notes used — and
 * whatever the search finds is remembered against the topic, so the next visit opens the same
 * pages and a correction sticks.
 */
function locateForTopic(app: AtlasApp, courseId: string | null, nodeId: string, label: string): Located {
  const topicId = topicOfNode(app, nodeId);
  const chosen = topicId ? chosenPages(app, topicId) : null;

  // The student reads this course from the lecturer's notes (or their own): those come first,
  // when they cover the topic at all. Only a choice of pages for this very topic outranks it.
  const preferred = courseId ? preferredSource(app, courseId) : null;
  if (courseId && preferred && preferred !== 'book' && chosen?.origin !== 'student') {
    // A clear match, or a weaker one in the file for that very week (or the next to it). A weak
    // match anywhere else is a coincidence of words: a phrase shared once with an early file does
    // not make that file the topic's.
    const best = sourcesFor(app, courseId, label, aliasesOf(app, nodeId), weekOfNode(app, nodeId)).find(
      (s) => s.role === preferred && (s.score >= READING_FOUND_SCORE || s.weekFit || namesIt(s)),
    );
    if (best) {
      const why = `${ROLE_NAMES[preferred]} — you read this course from them: ${best.why.join('; ')}`;
      return { span: best, alternatives: [], reason: why };
    }
  }

  // A book laid out in numbered sections says where each week is taught better than any search:
  // "4.1 Limits of Sequences" is the week on limits of sequences. Only the student's own
  // choice outranks it.
  if (topicId && courseId && chosen?.origin !== 'student') {
    const sections = sectionSpan(app, courseId, topicId);
    if (sections) {
      const why = `the book's own sections for this week: ${sections.sections.join('; ')}`;
      rememberFoundPages(app, topicId, { documentId: sections.documentId, firstPage: sections.firstPage, lastPage: sections.lastPage }, why);
      return {
        span: {
          documentId: sections.documentId,
          documentTitle: sections.filename,
          firstPage: sections.firstPage,
          lastPage: sections.lastPage,
          bestPage: sections.firstPage,
          score: 0.9,
          why: [why],
        },
        alternatives: [],
        reason: why,
      };
    }
  }

  // Pages ATLAS found before in the lecturer's file for this very week are looked for again: that
  // file is read as far as the topic goes now, not only the few pages that named it.
  const refound =
    chosen?.origin === 'atlas' &&
    (() => {
      const doc = app.store.repo('document').findById(chosen.documentId);
      const week = weekOfNode(app, nodeId);
      return doc !== null && doc !== undefined && week !== null && weekOfFile(String(doc.filename)) === week;
    })();
  if (chosen && !refound) {
    const doc = app.store.repo('document').findById(chosen.documentId);
    if (doc) {
      return {
        span: {
          documentId: chosen.documentId,
          documentTitle: String(doc.filename),
          firstPage: chosen.firstPage,
          lastPage: chosen.lastPage,
          bestPage: chosen.firstPage,
          score: 1,
          why: [chosen.origin === 'student' ? 'you chose these pages' : 'found for this topic before'],
        },
        alternatives: [],
        reason:
          chosen.origin === 'student'
            ? 'the pages you chose for this topic'
            : (chosen.why ?? 'the pages found for this topic before'),
      };
    }
  }

  // The catalogue writes a week as one long line; its pieces are what a book's headings say.
  const pieces = label.split(/[:.;]/).map((p) => p.trim()).filter((p) => p.length >= 5);
  const fromNotes = topicId ? notePhrases(topicNotes(app, topicId, 8).map((n) => n.text)) : [];
  const aliases = [...new Set([...aliasesOf(app, nodeId), ...pieces, ...fromNotes])];
  // Document by document first, with the week the topic is taught and the lecturer's own order of
  // handouts to settle close calls — a single search over the whole course picks whichever page
  // scores highest, and two handouts that mention "exponential functions" tie at random.
  const ranked = courseId
    ? sourcesFor(app, courseId, label, aliases, weekOfNode(app, nodeId)).find((s) => s.score >= READING_FOUND_SCORE || namesIt(s))
    : undefined;
  const located: Located = ranked
    ? { span: ranked, alternatives: [], reason: ranked.why.join('; ') }
    : locate(app, courseId, label, aliases);
  if (located.span && topicId) {
    rememberFoundPages(
      app,
      topicId,
      { documentId: located.span.documentId, firstPage: located.span.firstPage, lastPage: located.span.lastPage },
      fromNotes.length > 0 ? `${located.reason} (also searched for what your notes call it: ${fromNotes.slice(0, 3).join(', ')})` : located.reason,
    );
  }
  return located;
}

/** Which course a topic belongs to — its own, or the syllabus topic it is linked to. */
function courseOf(app: AtlasApp, nodeId: string): string | null {
  const node = app.store.repo('kg_node').findById(nodeId);
  if (node && node.course_id !== null && node.course_id !== undefined) return String(node.course_id);

  for (const link of app.store.repo('node_topic_link').findOrThrow({ node_id: nodeId })) {
    const topic = app.store.repo('syllabus_topic').findById(String(link.topic_id));
    if (topic && topic.course_id !== null && topic.course_id !== undefined) {
      return String(topic.course_id);
    }
  }
  return null;
}

/**
 * Other names for the topic, taken from the syllabus it was built from.
 *
 * This is what makes an English textbook findable from a Turkish syllabus and the other way
 * round: the knowledge graph node says "Belirli integral", the syllabus row it came from says
 * "Definite integral", and the book only ever says one of the two.
 */
function aliasesOf(app: AtlasApp, nodeId: string): string[] {
  const names = new Set<string>();
  for (const link of app.store.repo('node_topic_link').findOrThrow({ node_id: nodeId })) {
    const topic = app.store.repo('syllabus_topic').findById(String(link.topic_id));
    if (topic && typeof topic.title === 'string') names.add(topic.title);
  }
  return [...names];
}

interface Located {
  readonly span: ReadingSpan | null;
  readonly alternatives: readonly ReadingSpan[];
  readonly reason: string;
}

/**
 * Read every page of the course's documents and find the section.
 *
 * The scan is done here rather than in the kernel because it is IO; the judgement is done in the
 * kernel because it is a judgement. What comes back is a span and a sentence, both of which are
 * stored on the session so that re-importing a document later cannot silently change the answer
 * to "why did it send me to page 260".
 */
function locate(
  app: AtlasApp,
  courseId: string | null,
  label: string,
  aliases: readonly string[],
): Located {
  if (courseId === null) {
    return {
      span: null,
      alternatives: [],
      reason: 'this topic is not attached to a course, so there are no documents to search.',
    };
  }

  const documents = app.store
    .repo('document')
    .findOrThrow({ course_id: courseId })
    .filter((d) => num(d.page_count, 0) > 0);

  const pages: ReadingPage[] = [];
  let truncated = false;

  for (const document of documents) {
    if (pages.length >= MAX_PAGES_SCANNED) {
      truncated = true;
      break;
    }
    const rows = app.store
      .repo('document_page')
      .findOrThrow({ document_id: String(document.id) }, { orderBy: { column: 'page_no' } });

    for (const row of rows) {
      if (pages.length >= MAX_PAGES_SCANNED) {
        truncated = true;
        break;
      }
      pages.push({
        documentId: String(document.id),
        documentTitle: String(document.filename),
        pageNo: num(row.page_no, 0),
        text: typeof row.text_layer === 'string' ? row.text_layer : '',
      });
    }
  }

  const common = commonWords(pages);
  const search = locateReading(pages, aliases.length > 0 ? { label, aliases, common } : { label, common });
  const suffix = truncated
    ? ` (only the first ${MAX_PAGES_SCANNED} pages of this course were searched)`
    : '';

  return {
    span: search.found,
    alternatives: search.alternatives,
    reason: `${search.reason}${suffix}`,
  };
}

// --- the reading -------------------------------------------------------------

export interface ChooseReadingInput {
  readonly sessionId: string;
  readonly documentId: string;
  readonly firstPage: number;
  readonly lastPage: number;
}

/**
 * The student saying "not there — here".
 *
 * Recorded as `student` rather than overwriting the reason, because a locator that keeps being
 * overruled on one course is a fact worth being able to find later.
 */
export function chooseReading(
  app: AtlasApp,
  input: ChooseReadingInput,
): Result<StudyView, AtlasError> {
  const session = openSession(app, input.sessionId);
  if (isErr(session)) return session;

  const document = app.store.repo('document').findById(input.documentId);
  if (!document) return err(atlasError('not_found', 'no such document'));

  const pageCount = num(document.page_count, 0);
  const first = Math.max(1, Math.trunc(input.firstPage));
  const last = Math.min(pageCount > 0 ? pageCount : first, Math.max(first, Math.trunc(input.lastPage)));
  if (!Number.isFinite(first) || !Number.isFinite(last)) {
    return err(atlasError('validation_failed', 'that is not a page range'));
  }

  const updated = app.store.repo('study_session').update(studentContext(app.now), input.sessionId, {
    document_id: input.documentId,
    first_page: first,
    last_page: last,
    reading_chosen_by: 'student',
    reading_reason: `you chose ${String(document.filename)}, pages ${first}-${last}`,
    reading_plan_json: null,
  } as never);
  if (isErr(updated)) return updated;

  const topicId = topicOfNode(app, String(session.value.node_id));
  if (topicId) {
    const repo = app.store.repo('topic_material');
    const ctx = studentContext(app.now);
    // One choice per topic: choosing the lecturer's notes after the book replaces the book.
    const mine = repo
      .findOrThrow({ topic_id: topicId, origin: 'student' })
      .find((r) => String(r.kind) === 'book_pages');
    const values = {
      topic_id: topicId,
      kind: 'book_pages',
      document_id: input.documentId,
      page_from: first,
      page_to: last,
      title: `${String(document.filename)}, pp. ${first}–${last}`,
      origin: 'student',
    };
    if (mine) repo.update(ctx, String(mine.id), values as never);
    else repo.insert(ctx, values as never);
  }
  const role = roleOf(document.role);
  if (role !== null && session.value.course_id !== null && session.value.course_id !== undefined) {
    setPreferredSource(app, String(session.value.course_id), role);
  }

  const view = buildView(app, input.sessionId);
  return view === null ? err(atlasError('storage_failure', 'session unreadable')) : ok(view);
}

export interface PageTurnInput {
  readonly sessionId: string;
  readonly pageNo: number;
  /** How long the page was on screen. Capped, and never trusted beyond the cap. */
  readonly ms: number;
}

/**
 * Record that a page was actually read.
 *
 * This is the only measure of effort in the session that the student cannot simply assert, which
 * is exactly why it is kept: "you read four pages in ninety seconds and then scored 20%" is a
 * sentence worth being able to say, and it is unavailable to a system whose record of studying is
 * a slider someone dragged afterwards.
 */
export function pageTurned(app: AtlasApp, input: PageTurnInput): Result<true, AtlasError> {
  const session = openSession(app, input.sessionId);
  if (isErr(session)) return session;

  const page = Math.trunc(input.pageNo);
  if (!Number.isFinite(page) || page < 1) return err(atlasError('validation_failed', 'no such page'));

  const seen = pagesSeen(session.value);
  const added = Math.max(0, Math.min(MAX_PAGE_TICK_MS, Math.trunc(input.ms)));
  seen[String(page)] = (seen[String(page)] ?? 0) + added;

  const updated = app.store.repo('study_session').update(systemContext(app.now), input.sessionId, {
    pages_seen_json: JSON.stringify(seen),
  } as never);
  return isErr(updated) ? updated : ok(true);
}

function pagesSeen(row: Record<string, unknown>): Record<string, number> {
  const parsed = parseJson<Record<string, unknown>>(row.pages_seen_json, {});
  const out: Record<string, number> = {};
  for (const [page, ms] of Object.entries(parsed)) {
    const value = num(ms, 0);
    if (value > 0) out[page] = value;
  }
  return out;
}

// --- the tutor ---------------------------------------------------------------

export interface TutorInput {
  readonly sessionId: string;
  readonly question: string;
  /** The page open when the question was asked. Its text becomes the context. */
  readonly pageNo?: number | null | undefined;
  /** The conversation so far on this topic, oldest first, so a follow-up ("is that right?") is understood. */
  readonly history?: readonly { readonly q: string; readonly a: string }[] | undefined;
}

export interface TutorAnswer {
  readonly answer: string;
  readonly pointsAt: string | null;
  /** Which page was used as context, when one was. */
  readonly groundedOnPage: number | null;
  readonly model: string | null;
  /** Whether the answer came off this machine. Worth showing next to the answer. */
  readonly ranLocally: boolean;
  /**
   * No model that measured well was free (the cloud's daily allowance spent, say), so the best one
   * that was answered: shown beside the answer, so it is checked against the notes.
   */
  readonly weaker?: boolean;
}

/** The kinds of refusal a router gives, each in one sentence the student can act on. */
const NO_MODEL = {
  resting: 'the cloud AI has used up its free allowance for now (it comes back later, usually tomorrow) and no model on this computer can answer — try again later, or start Ollama',
  budget: 'the spending limit for AI is reached — raise it under AI, or try again next month',
  down: 'no AI is reachable right now — check the internet connection, or start Ollama on this computer',
  policy: 'this question may not leave this computer, and no model on it can answer — start Ollama',
  none: 'no AI model is set up to answer questions — add one under AI',
  memory: 'the model needs more memory than this computer has free — close other programs, or choose a smaller model under AI',
  missing: 'that model is not installed (or no longer offered) — choose another under AI',
  slow: 'the AI took too long to answer — try again, or ask a shorter question (a smaller model on this computer answers sooner)',
} as const;

/** Failures after which a model below the quality bar is asked instead of leaving the question unanswered. */
const BUSY = new Set<AtlasError['kind']>(['no_route_available', 'provider_rate_limited', 'provider_unavailable', 'provider_timeout']);
/** A busy failure — or a server that answered 5xx ("overloaded"), which says to try again. */
const busy = (e: AtlasError): boolean =>
  BUSY.has(e.kind) || (e.kind === 'provider_error' && e.retryable === true) || e.kind === 'not_found' || /\b404\b|not found/i.test(e.message);
const TUTOR_BAR = 0.8;

/**
 * What to tell the student when an AI could not answer, for any feature: ATLAS's own sentence
 * (each has Turkish), and for an error the host sent back, a short piece of it, scrubbed by the
 * caller. Ask has its own retry first; the rest come straight here.
 */
export function aiFailureText(error: AtlasError, scrub: (text: string) => string): string {
  switch (error.kind) {
    case 'no_route_available':
      return whyNoModel(error);
    case 'provider_timeout':
      return NO_MODEL.slow;
    case 'provider_unavailable':
      return NO_MODEL.down;
    case 'provider_rate_limited':
      return NO_MODEL.resting;
    default: {
      // Sentences ATLAS writes itself ("the tutor gave an empty answer — ask again") are kept.
      if (OWN_SENTENCE.test(error.message)) return error.message;
      if (/more system memory|out of memory|insufficient memory|not enough memory/i.test(error.message)) return NO_MODEL.memory;
      if (/model ['"]?[^'"\s]*['"]? not found|\b404\b|not a valid model|no such model/i.test(error.message)) return NO_MODEL.missing;
      const detail = scrub(error.message).replace(/\s+/g, ' ').trim().slice(0, 160);
      return 'the AI answered with an error ({detail}) — try again, or choose another model under AI'.replace('{detail}', detail || error.kind);
    }
  }
}
/** A sentence of ATLAS's own: lower-case words with a dash, no host's status line or JSON. */
const OWN_SENTENCE = /^[a-z][a-z ’',]+ — [a-z][a-z ’',]+$/;

/** Why no model could answer, from the router's list of what it turned down and why. */
export function whyNoModel(error: AtlasError): string {
  const details = error.details as { rejected?: readonly { reason?: string }[] } | undefined;
  const reasons = (details?.rejected ?? []).map((r) => String(r.reason ?? ''));
  if (reasons.length === 0) return error.kind === 'no_route_available' ? NO_MODEL.none : error.message;
  if (reasons.some((r) => /resting|rate limit|allowance/i.test(r))) return NO_MODEL.resting;
  if (reasons.some((r) => /budget|spend|limit reached|cap/i.test(r))) return NO_MODEL.budget;
  if (reasons.some((r) => /down|unreachable|not registered/i.test(r))) return NO_MODEL.down;
  if (reasons.some((r) => /policy|may not (leave|receive)|local only|private/i.test(r))) return NO_MODEL.policy;
  return NO_MODEL.down;
}

/**
 * Answer a question about the page in front of the student.
 *
 * Grounded on the page text rather than on the model's memory of the subject, because the useful
 * question while reading is "what does this line mean", and a model answering that from general
 * knowledge will confidently explain a different book's version of the same idea.
 *
 * Closed during the check. A check the tutor helped with measures the tutor.
 */
export async function askTutor(
  app: AtlasApp,
  input: TutorInput,
): Promise<Result<TutorAnswer, AtlasError>> {
  const session = app.store.repo('study_session').findById(input.sessionId);
  if (!session) return err(atlasError('not_found', 'no such study session'));
  if (String(session.state) === 'checking') {
    return err(
      atlasError(
        'forbidden',
        'the tutor is closed while you are being checked — it reopens with the marking, which is ' +
          'when an explanation is worth having',
      ),
    );
  }

  const question = input.question.trim();
  if (question.length === 0) return err(atlasError('validation_failed', 'ask something'));
  if (question.length > 2000) return err(atlasError('validation_failed', 'that question is too long'));

  const node = app.store.repo('kg_node').findById(String(session.node_id));
  const label = node ? String(node.label) : 'this topic';

  const pageNo = input.pageNo === null || input.pageNo === undefined ? null : Math.trunc(input.pageNo);
  const context = pageText(app, session.document_id, pageNo);
  // What the page leans on from the pages before it: "the matrix A of Example 1", set on page 6.
  const documentId = session.document_id === null || session.document_id === undefined ? null : String(session.document_id);
  const earlier =
    documentId === null || pageNo === null
      ? []
      : earlierContext((n) => bestPageText(app, documentId, n), pageNo, context ?? '', question);
  const turkish = writtenInTurkish(question);
  // Nothing bound for the model carries a lecturer's name: a cover page ("Prof. Dr. …"), an earlier
  // page and the student's own words ("… Hoca") all go through the course's scrubber.
  const scrub =
    session.course_id === null || session.course_id === undefined
      ? (text: string): string => text
      : nameScrubber(app, String(session.course_id));
  const way = session.course_id === null || session.course_id === undefined ? null : lecturerWay(app, String(session.course_id), { label });

  // Plain text, not JSON: an answer is long prose full of LaTeX, and inside a JSON string every
  // backslash is an escape — \neq arrived as a line break and "eq", \in vanished, paragraphs ran
  // together. Written as plain text the model's backslashes and blank lines arrive as written.
  const messages: Message[] = [
      {
        role: 'user',
        content: [
          'You are an expert tutor in this subject for a university student, the kind of teaching assistant who',
          'knows the subject thoroughly. Answer the question completely and correctly from your own knowledge',
          'of the subject: give the definitions, theorems, laws, principles or processes and the reasoning it needs, work an example when that',
          'helps, and show the steps. The page below is context — use its notation and point to it when it is',
          'relevant — but never answer "the page does not say": whatever the page leaves out, explain yourself.',
          '',
          'Read the whole message first. When it has several parts (numbered 1., 2., …, or several questions),',
          'answer every part, in order, each under its own number. When the student gives their own answer,',
          'solution or reasoning for something, MARK IT FIRST: say plainly whether it is correct, partly correct',
          'or wrong; if anything is wrong or missing (a step, a condition such as the interval, a justification),',
          'say exactly what and why, and give the correct version; if it is right, confirm it and say what makes',
          'it right. Never skip over an attempt the student wrote. Only then teach what they asked to be taught.',
          'When the student asks you to solve or prove an exercise or a problem and has written NO attempt of their',
          'own at it, do not open with the solution. Write first, in two to four lines, which method or theorem it',
          'calls for and what the first step is — enough to start, not the answer. Then a line that reads exactly',
          '"--- full solution ---", and after it the complete worked solution. (The student sees the first part and',
          'opens the rest when they have tried.) Do not do this for a question about a definition, a statement or',
          'a step of the notes, nor when they wrote an attempt, nor when they ask outright for the full solution.',
          'When you quote the student\'s expression, first write it exactly as they wrote it; if you then simplify',
          'it, say "which simplifies to" so it is clear nothing of theirs was changed.',
          '"Question 3", "Exercise 2" and the like refer to the numbered items on the page and in the conversation.',
          'When the page builds on something set earlier in the document (a matrix A, "Example 1", a theorem), it',
          'is given below under "Set on earlier pages": use it as part of the exercise — substitute, compute, check —',
          'and never say it is not visible or cannot be verified when it is there. When the student offers a',
          'candidate answer and the data is there, check it by working it through (e.g. compute Ax and compare with b).',
          'The page text was read by a machine and can be incomplete. If the item the student means is in neither,',
          'say in one sentence that the text you received stops before it and ask them to type the equation —',
          'but if the conversation so far contains it, use that, and never refuse to check what can be checked.',
          'Speak to the student directly, as "you" ("sen" in Turkish); never call them "the student".',
          GUIDE,
          '',
          'Be precise rather than vague, and complete rather than short. No greeting, no "Let\'s…" opener: start',
          'with the substance. Reply in the language the question is written in. The page text was extracted',
          'from a PDF, so some symbols in it may be garbled (for example "Ú" for ≥, "q" for ∞); read past that.',
          '',
          `Topic: ${scrub(label)}`,
          context === null ? '' : `\nThe page in front of the student (page ${pageNo ?? '?'}):\n"""\n${scrub(context)}\n"""`,
          ...(earlier.length > 0
            ? [
                '\nSet on earlier pages of the same document, and named on this page or in the question (found for you; use them):',
                ...earlier.map((e) => `[${scrub(e.label)}, page ${e.page}]\n"""\n${scrub(e.text)}\n"""`),
              ]
            : []),
          ...((input.history ?? []).length > 0
            ? ['', 'The conversation so far:', ...(input.history ?? []).slice(-6).flatMap((t) => [`Student: ${scrub(t.q.slice(0, 1500))}`, `Tutor: ${scrub(t.a.slice(0, 2500))}`])]
            : []),
          `\nThe student's message now: ${scrub(question)}`,
          '',
          'Write plain text, not JSON. Separate paragraphs and the steps of a working with a blank line.',
          'Write all mathematics in LaTeX between single dollar signs, with single backslashes, e.g.',
          '$y \\neq 1$, $x \\in I$, $\\frac{1}{2\\sqrt{x}}$, $\\int \\frac{dy}{y-1}$, $e^{\\sqrt{x}}$. Put a space between',
          'a variable and a command ($y \\neq 1$, never $y\\neq1$ or "yneq"). No Markdown: no **, no #, no tables.',
          'If the answer relates to a particular line of the page, end with one last line "Page: " naming it.',
          ...lecturerWayLines(way),
          // Said last, where a small model still heeds it: the question was in Turkish.
          ...(turkish ? ['', 'Write the whole answer in Turkish (keep the mathematics in LaTeX between dollar signs).'] : []),
        ].join('\n'),
      },
    ];

  const hints = {
    // The page is coursework; the question is the student's own writing. Both are declared,
    // which is what lets the router decide where this may run instead of guessing.
    sensitivity: ['coursework', 'student_response'] as ('coursework' | 'student_response')[],
    requires: [],
  };
  // The student takes these answers as true: a model that measured well is asked first.
  let answered = await app.ai.text('explain_concept', messages, { ...hints, minQuality: TUTOR_BAR });
  let weaker = false;
  /*
   * None that measured well is free — the cloud's free allowance spent for the day, and the model
   * on this computer below the bar. A dead box ("it sends and comes straight back") helps nobody:
   * the best model that is free answers, and the answer says so, to be checked against the notes.
   */
  if (isErr(answered) && busy(answered.error)) {
    const rejected = (answered.error.details as { rejected?: readonly { reason?: string }[] } | undefined)?.rejected ?? [];
    // Refused just now for the allowance (that provider rests from here on), or no route because the
    // only free models are under the bar: either way a weaker model may still be free. Only those
    // are asked: the ones at the bar were just asked, and asking them again doubles the wait.
    if (answered.error.kind !== 'no_route_available' || rejected.some((r) => /below required/.test(String(r.reason ?? '')))) {
      const again = await app.ai.text('explain_concept', messages, { ...hints, belowQuality: TUTOR_BAR });
      if (!isErr(again)) {
        answered = again;
        weaker = true;
      } else if (again.error.kind !== 'no_route_available') {
        // A weaker model was there and failed too: its reason is the one worth saying (Ollama
        // timed out, its model is missing), not the first one's.
        answered = again;
      }
    }
  }
  if (isErr(answered)) {
    // Said in ATLAS's own words (each has Turkish): never a host's status line or JSON. A model
    // missing on the host is a provider's failure, not "no such page" (a 404 would echo as is).
    const kind = answered.error.kind === 'not_found' ? 'provider_error' : answered.error.kind;
    return err(atlasError(kind, aiFailureText(answered.error, (text) => withoutPaths(withoutKeys(text))), { retryable: true }));
  }

  const { answer, pointsAt } = tidyTutorText(answered.value.text);
  if (answer.length === 0) return err(atlasError('provider_error', 'the tutor gave an empty answer — ask again'));

  return ok({
    answer,
    pointsAt,
    groundedOnPage: context === null ? null : pageNo,
    model: answered.value.report.route.model,
    ranLocally: answered.value.report.route.local,
    ...(weaker ? { weaker: true } : {}),
  });
}

/**
 * Whether a question is written in Turkish: its letters (ç ğ ı ö ş ü), or its everyday words when
 * typed on a keyboard without them. A small model answers a Turkish question in English unless told
 * at the end, in so many words.
 */
export function writtenInTurkish(question: string): boolean {
  // Letters only Turkish has. ç, ö and ü are not among them: Möbius, Gödel and Schrödinger are
  // asked about in English too, so those letters count only next to a Turkish word.
  if (/[ğışĞİŞ]/.test(question)) return true;
  const words = new Set(question.toLocaleLowerCase('tr').match(/\p{L}+/gu) ?? []);
  const turkish = new Set(['bu', 'su', 'bir', 've', 'ile', 'icin', 'için', 'neden', 'nasil', 'nasıl', 'nedir', 'mi', 'mu', 'mı', 'mü', 'sayfa', 'sayfadaki', 'soru', 'cevap', 'dogru', 'doğru', 'yanlis', 'cozum', 'çözüm', 'coz', 'çöz', 'acikla', 'açıkla', 'ornek', 'örnek', 'neyi', 'nerede', 'hangi', 'degil', 'değil', 'olur', 'oluyor', 'ne', 'gibi', 'var', 'yok', 'ise', 'olan', 'kadar', 'gore', 'göre']);
  // Distinct words: "is mu the mean, and mu …" names the Greek letter twice, not two Turkish words.
  const hits = [...words].filter((w) => turkish.has(w)).length;
  return hits >= 2 || (hits >= 1 && /[çöüÇÖÜ]/.test(question));
}

/**
 * A free-text answer made fit to show: the habits of models that ignore "plain text" taken off
 * (Markdown bold, headings, display-maths delimiters, a stray JSON wrapper), and a closing
 * "Page: …" line taken out as what the answer points at.
 */
export function tidyTutorText(raw: string): { answer: string; pointsAt: string | null } {
  let text = raw.replace(/\r\n?/g, '\n').trim();
  // A model that answered in JSON anyway: take the answer out of it.
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text) as { answer?: unknown };
      if (typeof parsed.answer === 'string') text = parsed.answer;
    } catch {
      // not JSON after all
    }
  }
  text = text
    .replace(/^```[a-z]*\n?|\n?```$/g, '')
    .replace(/\$\$([\s\S]+?)\$\$/g, (_m, body: string) => `$${body.trim()}$`)
    .replace(/\\\[([\s\S]+?)\\\]/g, (_m, body: string) => `$${body.trim()}$`)
    .replace(/\\\(([\s\S]+?)\\\)/g, (_m, body: string) => `$${body.trim()}$`)
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  let pointsAt: string | null = null;
  const last = /\n?(?:Page|Sayfa):\s*(.+)\s*$/i.exec(text);
  if (last && last.index > text.length - 320) {
    const named = (last[1] ?? '').trim();
    if (named.length > 0 && !/^(none|null|yok)\.?$/i.test(named)) pointsAt = named.slice(0, 300);
    text = text.slice(0, last.index).trim();
  }
  return { answer: text.slice(0, 12_000), pointsAt };
}

function pageText(app: AtlasApp, documentId: unknown, pageNo: number | null): string | null {
  if (documentId === null || documentId === undefined || pageNo === null) return null;
  // The vision reading when there is one: its mathematics is intact, the PDF's text layer's is not.
  const text = bestPageText(app, String(documentId), pageNo);
  return text === null ? null : text.slice(0, TUTOR_PAGE_CHARS);
}

/**
 * The whole section the student read, concatenated, for grounding a check on it.
 *
 * Every page in the session's range, not just one — the reading is usually several pages
 * (`session.reading.firstPage..lastPage`), and a question about "what this section said" needs
 * to see the section, not whichever page happened to be open last.
 */
/** A session's reading plan, its documents still here; empty for a reading in one part. */
function planParts(app: AtlasApp, session: Record<string, unknown>): ReadingPart[] {
  const raw = parseJson<{ documentId?: unknown; firstPage?: unknown; lastPage?: unknown }[]>(session.reading_plan_json, []);
  if (!Array.isArray(raw)) return [];
  const out: ReadingPart[] = [];
  for (const p of raw.slice(0, 40)) {
    if (typeof p?.documentId !== 'string') continue;
    const doc = app.store.repo('document').findById(p.documentId);
    const first = num(p.firstPage, 0);
    if (!doc || first < 1) continue;
    out.push({ documentId: p.documentId, filename: String(doc.filename), firstPage: first, lastPage: Math.max(first, num(p.lastPage, first)) });
  }
  return out;
}

/** The words of the pages a topic was last read from; null when no reading of it has a text layer. */
export function readingTextOf(app: AtlasApp, nodeId: string): string | null {
  const sessions = app.store
    .repo('study_session')
    .findOrThrow({ node_id: nodeId }, { orderBy: { column: 'updated_at' } })
    .filter((s) => String(s.state) !== 'abandoned')
    .reverse();
  for (const session of sessions) {
    const context = readingContext(app, session);
    if (context) return context.text;
  }
  return null;
}

function readingContext(
  app: AtlasApp,
  session: Record<string, unknown>,
): { text: string; documentTitle: string; documentId: string; firstPage: number; lastPage: number } | null {
  // A reading in several parts is read as one: every part's pages, in order.
  const parts = planParts(app, session);
  if (parts.length > 1) {
    const text = parts
      .map((part) =>
        app.store.db
          .all<{ text: string | null }>(
            `SELECT text_layer AS text FROM document_page WHERE document_id = ? AND deleted_at IS NULL AND page_no BETWEEN ? AND ? ORDER BY page_no`,
            [part.documentId, part.firstPage, part.lastPage],
          )
          .map((r) => (r.text ?? '').trim())
          .filter((t) => t.length > 0)
          .join('\n\n'),
      )
      .filter((t) => t.length > 0)
      .join('\n\n');
    const head = parts[0]!;
    return text.length === 0
      ? null
      : { text, documentTitle: parts.map((p) => p.filename).join(' + '), documentId: head.documentId, firstPage: head.firstPage, lastPage: head.lastPage };
  }

  const documentId = session.document_id;
  const first = num(session.first_page, 0);
  const last = num(session.last_page, 0);
  if (documentId === null || documentId === undefined || first < 1) return null;

  const document = app.store.repo('document').findById(String(documentId));
  if (!document) return null;

  const text = app.store
    .repo('document_page')
    .findOrThrow({ document_id: String(documentId) }, { orderBy: { column: 'page_no' } })
    .filter((row) => {
      const pageNo = num(row.page_no, 0);
      return pageNo >= first && pageNo <= Math.max(first, last);
    })
    .map((row) => (typeof row.text_layer === 'string' ? row.text_layer.trim() : ''))
    .filter((chunk) => chunk.length > 0)
    .join('\n\n');

  return text.length === 0
    ? null
    : {
        text,
        documentTitle: String(document.filename),
        documentId: String(documentId),
        firstPage: first,
        lastPage: Math.max(first, last),
      };
}

// --- the check ---------------------------------------------------------------

export interface BeginCheckInput {
  readonly sessionId: string;
  readonly count?: number | undefined;
  /** Set by "test me": the student says the reading happened elsewhere. */
  readonly skipReading?: boolean | undefined;
}

/**
 * Ask for the questions.
 *
 * The bank comes first and generation fills what is missing, so a topic studied twice is not
 * checked with the same four questions twice — which would measure memory of those four
 * questions rather than of the topic.
 */
export async function beginCheck(
  app: AtlasApp,
  input: BeginCheckInput,
): Promise<Result<StudyView, AtlasError>> {
  const session = app.store.repo('study_session').findById(input.sessionId);
  if (!session) return err(atlasError('not_found', 'no such study session'));

  const state = String(session.state);
  if (state === 'done' || state === 'abandoned') {
    return err(atlasError('conflict', 'that session is finished — start a new one'));
  }
  if (state === 'checking') {
    const view = buildView(app, input.sessionId);
    return view === null ? err(atlasError('storage_failure', 'session unreadable')) : ok(view);
  }

  const nodeId = String(session.node_id) as NodeId;

  // A failed check means the reading comes first — and the reading has to have happened.
  if (gateOf(app, nodeId)?.state === 'reread') {
    const seen = pagesSeen(session as Record<string, unknown>);
    const pages = Object.keys(seen).length;
    const minutes = Object.values(seen).reduce((a, b) => a + b, 0) / 60_000;
    if (input.skipReading === true || (pages < REREAD_MIN_PAGES && minutes < REREAD_MIN_MINUTES)) {
      return err(
        atlasError(
          'conflict',
          `you did not pass the last check on this topic — read the pages again first (${pages} page${pages === 1 ? '' : 's'} read so far; the check opens after ${REREAD_MIN_PAGES} pages or ${REREAD_MIN_MINUTES} minutes)`,
        ),
      );
    }
  }

  const courseId = session.course_id === null || session.course_id === undefined
    ? null
    : String(session.course_id);
  if (courseId === null) {
    return err(atlasError('validation_failed', 'this topic has no course, so no questions can be found for it'));
  }

  const wanted = Math.max(1, Math.min(MAX_CHECK_QUESTIONS, Math.trunc(input.count ?? DEFAULT_CHECK_QUESTIONS)));
  const level = loadDifficulty(app, nodeId).targetLevel;

  const chosen: BankQuestion[] = [];
  const used = new Set<string>();
  const scope = weekScope(app, courseId, nodeId);
  // Written questions; multiple choice only where the lecturer's own papers set it.
  const writtenOnly = !papersUseChoice(app, courseId);

  // Questions the student has never been shown. A check is a test of the topic; a question met
  // last time is a test of remembering last time. One slot is kept for a true-or-false block.
  const blockSlot = wanted >= 2 ? 1 : 0;
  const covered = studiedCheck(app, courseId, session as Record<string, unknown>);
  for (let i = 0; i < wanted - blockSlot; i += 1) {
    const picked = pickQuestion(app, courseId, nodeId, level, used, scope?.notYet, { unseenOnly: true, writtenOnly, covered });
    if (!picked) break;
    used.add(picked.question.id);
    chosen.push(picked.question);
  }

  /*
   * The true-or-false block: five edge cases, two points each, the way one of the student's
   * lecturers finds out how far a topic is understood. One never judged before, or a new one; if
   * none can be had, the slot goes back to the written questions.
   */
  const blockNotes: string[] = [];
  if (blockSlot > 0) {
    const old = pickQuestion(app, courseId, nodeId, level, used, scope?.notYet, { unseenOnly: true, trueFalse: true, covered });
    let block = old?.question ?? null;
    if (!block) {
      const read = readingContext(app, session as Record<string, unknown>);
      const made = await generateTrueFalse(app, {
        courseId,
        nodeId,
        level,
        reading: read ? { text: read.text, documentTitle: read.documentTitle } : undefined,
        covered: (text) => covered({ prompt: text, expectedSteps: [], generatedBy: 'past_exam' } as unknown as BankQuestion),
      });
      if (isErr(made)) blockNotes.push(made.error.message);
      else if (made.value.created[0]) block = loadQuestion(app, made.value.created[0].id);
      else if (made.value.note) blockNotes.push(made.value.note);
    }
    if (block) {
      used.add(block.id);
      chosen.push(block);
    }
  }

  // Whatever is still missing is written questions: the block had its one slot, taken or not.
  const notes: string[] = [...blockNotes];
  const reading = chosen.length < wanted ? readingContext(app, session as Record<string, unknown>) : null;

  /*
   * The book's own problems first, and about half the check where the book has any.
   *
   * Half rather than all of it, because the two kinds of question test different things and a
   * check wants both: the exercises the book set are the practice, and a question about what a
   * theorem on the page actually claims is the comprehension. A section with no exercises simply
   * yields none here and the authored half below fills the whole check instead.
   */
  if (reading !== null && chosen.length < wanted) {
    const wantFromBook = Math.ceil((wanted - chosen.length) / 2);
    const taken = await extractExercises(app, {
      courseId,
      nodeId,
      documentId: reading.documentId,
      firstPage: reading.firstPage,
      lastPage: reading.lastPage,
      level,
      count: wantFromBook,
    });

    if (isErr(taken)) {
      notes.push(taken.error.message);
    } else {
      if (taken.value.note !== null) notes.push(taken.value.note);
      for (const found of taken.value.found) {
        const loaded = loadQuestion(app, found.id);
        if (loaded && !used.has(loaded.id)) {
          used.add(loaded.id);
          chosen.push(loaded);
        }
      }
    }
  }

  // Written for this reading. A free model sometimes does not answer in time; one more try, on
  // whichever model the free router hands out next, is usually enough to fill the check.
  for (let attempt = 0; attempt < 3 && chosen.length < wanted; attempt += 1) {
    const generated = await generateQuestions(app, {
      courseId,
      nodeId,
      level,
      count: wanted - chosen.length,
      ...(reading ? { reading: { text: reading.text, documentTitle: reading.documentTitle } } : {}),
    });

    if (isErr(generated)) {
      if (attempt === 2 || !generated.error.retryable) notes.push(generated.error.message);
      if (!generated.error.retryable) break;
      continue;
    } else {
      if (generated.value.note !== null) notes.push(generated.value.note);
      for (const made of generated.value.created) {
        const loaded = loadQuestion(app, made.id);
        if (loaded && !used.has(loaded.id)) {
          used.add(loaded.id);
          chosen.push(loaded);
        }
      }
    }
  }

  // Only when nothing new could be had — no book exercise left, no model to write one — are
  // questions met before asked again, those met longest ago first, and the student is told.
  // Written questions met before first; multiple choice only when the check would otherwise be empty.
  let repeats = 0;
  const passes: { writtenOnly?: boolean }[] = writtenOnly ? [{ writtenOnly: true }, {}] : [{}];
  for (const [pass, options] of passes.entries()) {
    if (pass > 0 && chosen.length > 0) break;
    while (chosen.length < wanted) {
      const picked = pickQuestion(app, courseId, nodeId, level, used, scope?.notYet, { ...options, covered });
      if (!picked) break;
      used.add(picked.question.id);
      chosen.push(picked.question);
      if (picked.question.lastSeenAt !== null) repeats += 1;
    }
  }
  if (repeats > 0) {
    notes.push(`${repeats === 1 ? 'One of these you have had before' : `${repeats} of these you have had before`}: no new question could be written just now.`);
  }

  // Fewer than asked for is said, with why, never left for the student to count.
  if (chosen.length > 0 && chosen.length < wanted) {
    notes.unshift(`Only ${chosen.length} of the ${wanted} questions could be prepared.`);
    if (notes.length === 1) notes.push('No new question could be written for this reading just now; try another check later.');
  }

  // The written questions first; the true-or-false block closes the check.
  chosen.sort((a, b) => Number(a.kind === 'true_false') - Number(b.kind === 'true_false'));

  const note = notes.length === 0 ? null : notes.join(' ');

  if (chosen.length === 0) {
    return err(
      atlasError(
        'insufficient_evidence',
        note === null
          ? 'there are no questions for this topic yet, and none could be written'
          : `no questions could be prepared for this topic: ${note}`,
      ),
    );
  }

  const now = app.now;
  const ctx = studentContext(now);

  return txResult(app.store, () => {
    const moved = app.store.repo('study_session').update(ctx, input.sessionId, {
      state: 'checking',
      read_ended_at: now,
      level,
      check_wanted: wanted,
      check_note: note,
    } as never);
    if (isErr(moved)) return moved;

    for (const [index, question] of chosen.entries()) {
      const row = app.store.repo('study_check').insert(ctx, {
        study_session_id: input.sessionId,
        question_id: question.id,
        ord: index + 1,
        shown_at: now,
      } as never);
      if (isErr(row)) return row;
    }

    const view = buildView(app, input.sessionId);
    return view === null ? err(atlasError('storage_failure', 'session unreadable')) : ok(view);
  });
}

export interface AnswerCheckInput {
  readonly sessionId: string;
  readonly ord: number;
  readonly responseText?: string | null | undefined;
  readonly optionId?: string | null | undefined;
  /** Several options chosen, for "choose every one that is right". Takes the place of `optionId`. */
  readonly optionIds?: readonly string[] | null | undefined;
  /** A true-or-false block: each statement's verdict, by its id. */
  readonly verdicts?: Readonly<Record<string, boolean>> | null | undefined;
  /** 0..1, asked before the mark is shown. */
  readonly selfConfidence?: number | null | undefined;
}

/** Store one answer. Answers are kept as they are given, so a closed laptop loses nothing. */
export function answerCheck(app: AtlasApp, input: AnswerCheckInput): Result<true, AtlasError> {
  const session = app.store.repo('study_session').findById(input.sessionId);
  if (!session) return err(atlasError('not_found', 'no such study session'));
  if (String(session.state) !== 'checking') {
    return err(atlasError('conflict', 'this session is not being checked'));
  }

  const row = app.store
    .repo('study_check')
    .findOne({ study_session_id: input.sessionId, ord: Math.trunc(input.ord) });
  if (!row) return err(atlasError('not_found', 'no such question in this check'));

  const text = (input.responseText ?? '').trim();
  if (text.length > 20_000) return err(atlasError('validation_failed', 'that answer is too long'));

  const confidence = input.selfConfidence ?? null;
  if (confidence !== null && (!Number.isFinite(confidence) || confidence < 0 || confidence > 1)) {
    return err(atlasError('validation_failed', 'confidence runs from 0 to 1'));
  }

  // Only options this question has; kept as one comma-joined value in the column that held one.
  const offered = new Set(
    app.store.repo('question_option').findOrThrow({ question_id: String(row.question_id) }).map((o) => String(o.id)),
  );
  const picked = input.verdicts
    ? Object.entries(input.verdicts).filter(([id]) => offered.has(id)).map(([id, isTrue]) => `${id}=${isTrue ? 'T' : 'F'}`)
    : [...new Set(input.optionIds ?? (input.optionId ? [input.optionId] : []))].filter((id) => offered.has(id));
  const optionValue = picked.length === 0 ? null : picked.join(',');

  const updated = app.store.repo('study_check').update(studentContext(app.now), String(row.id), {
    response_text: text.length === 0 ? null : text,
    response_option_id: optionValue,
    self_confidence: confidence,
    answered_at: text.length === 0 && optionValue === null ? null : app.now,
  } as never);
  return isErr(updated) ? updated : ok(true);
}

/**
 * Hand the check in.
 *
 * Everything that makes this different from the old slider happens here: each answer is marked by
 * the same marker that marks an exam paper, each mark becomes a real `attempt` with the real time
 * it took and the confidence stated before the mark was known, and mastery moves on that evidence
 * rather than on an assertion. An answer nobody could mark stays unmarked and contributes nothing
 * — it is not quietly counted as a zero.
 */
export async function submitCheck(
  app: AtlasApp,
  sessionId: string,
): Promise<Result<StudyResult, AtlasError>> {
  const session = app.store.repo('study_session').findById(sessionId);
  if (!session) return err(atlasError('not_found', 'no such study session'));
  if (String(session.state) !== 'checking') {
    return err(atlasError('conflict', 'there is no check in progress on this session'));
  }

  const nodeId = String(session.node_id) as NodeId;
  const rows = app.store
    .repo('study_check')
    .findOrThrow({ study_session_id: sessionId }, { orderBy: { column: 'ord' } });

  const collected: StudyResult['evidence'][number][] = [];
  let scored = 0;
  let outOf = 0;
  let xp = 0;
  let stage: RecordAttemptResult['stage'] | null = null;
  let repairOpened = false;
  let masteryBefore: number | null = null;
  let masteryAfter: number | null = null;

  for (const row of rows) {
    const question = loadQuestion(app, String(row.question_id));
    if (!question) continue;

    const answered = row.answered_at !== null && row.answered_at !== undefined;
    const marked = await markResponse(app, question, {
      answered,
      responseText: typeof row.response_text === 'string' ? row.response_text : null,
      optionId: row.response_option_id === null || row.response_option_id === undefined
        ? null
        : String(row.response_option_id),
    });

    app.store.repo('study_check').update(systemContext(app.now), String(row.id), {
      score: marked.score,
      graded_by: marked.gradedBy,
      grader_note: marked.note,
      missed_step: marked.missedStep,
    } as never);

    if (marked.score === null) continue;

    scored += marked.score;
    outOf += 1;

    const recorded = recordAttempt(app, {
      nodeId,
      questionId: question.id,
      ...(session.task_id === null || session.task_id === undefined
        ? {}
        : { taskId: String(session.task_id) }),
      mode: 'practice',
      level: question.level,
      dimension: dimensionFor(question.kind, question.level),
      score: marked.score,
      finalAnswerCorrect: marked.score >= 0.999,
      durationMs: tookMs(row, question),
      expectedMs: question.estMinutes * 60_000,
      confidence: marked.confidence,
      gradedBy: marked.gradedBy,
      ...(row.self_confidence === null || row.self_confidence === undefined
        ? {}
        : { selfConfidence: num(row.self_confidence, 0) }),
      ...(typeof row.response_text === 'string' ? { responseText: row.response_text } : {}),
    });

    if (isErr(recorded)) continue;

    app.store.repo('study_check').update(systemContext(app.now), String(row.id), {
      attempt_id: recorded.value.attemptId,
    } as never);

    masteryBefore ??= recorded.value.masteryBefore;
    masteryAfter = recorded.value.masteryAfter;
    xp += recorded.value.xpAwarded;
    stage = recorded.value.stage;
    repairOpened = repairOpened || recorded.value.repairOpened !== null;

    collected.push({
      ord: num(row.ord, 0),
      score: marked.score,
      masteryBefore: recorded.value.masteryBefore,
      masteryAfter: recorded.value.masteryAfter,
      applied: recorded.value.masteryApplied,
      explanation: recorded.value.explanation,
    });
  }

  const pct = outOf === 0 ? null : scored / outOf;
  let gate: StudyResult['gate'] = null;
  if (pct !== null) {
    const passed = pct >= PASS_PCT;
    const reason = passed
      ? `Passed with ${Math.round(pct * 100)}% — this topic counts as learned.`
      : `${Math.round(pct * 100)}% is below the ${Math.round(PASS_PCT * 100)}% this topic needs, so it is not learned yet. Read it again; the check opens once you have.`;
    setGate(app, nodeId, { state: passed ? 'learned' : 'reread', scorePct: pct, sessionId, reason });
    gate = { passed, scorePct: pct, reason };
    if (passed && session.task_id !== null && session.task_id !== undefined) {
      // The task is done when the topic is learned — not when the session ended.
      completeTask(app, String(session.task_id));
    }
  }

  const verdict = verdictFor(app, sessionId, scored, outOf);

  app.store.repo('study_session').update(studentContext(app.now), sessionId, {
    state: 'done',
    ended_at: app.now,
    score: outOf === 0 ? null : scored,
    out_of: outOf === 0 ? null : outOf,
    verdict,
  } as never);

  const view = buildView(app, sessionId);
  if (view === null) return err(atlasError('storage_failure', 'session unreadable'));

  return ok({
    session: view,
    evidence: collected,
    masteryBefore: masteryBefore ?? 0,
    masteryAfter: masteryAfter ?? masteryBefore ?? 0,
    xpAwarded: xp,
    stage,
    repairOpened,
    gate,
  });
}

/**
 * How long one question actually took.
 *
 * From the stored timestamps, and clamped: a question left on screen overnight is not evidence of
 * a twelve-hour struggle, and the speed check in the mastery engine reads this number.
 */
function tookMs(row: Record<string, unknown>, question: BankQuestion): number {
  const shown = typeof row.shown_at === 'string' ? epochMs(instant(row.shown_at)) : null;
  const answered = typeof row.answered_at === 'string' ? epochMs(instant(row.answered_at)) : null;
  const expected = Math.max(30_000, question.estMinutes * 60_000);

  if (shown === null || answered === null || answered <= shown) return expected;
  return Math.max(1_000, Math.min(expected * 6, answered - shown));
}

/**
 * The one sentence worth reading afterwards.
 *
 * Computed from the marks rather than written by a model, because a verdict a model composed is a
 * verdict nobody can check against the paper it describes.
 */
function verdictFor(app: AtlasApp, sessionId: string, scored: number, outOf: number): string {
  if (outOf === 0) return 'Nothing could be marked, so nothing was learned about you from this one.';

  const rows = app.store.repo('study_check').findOrThrow({ study_session_id: sessionId });
  const pct = scored / outOf;
  const full = rows.filter((r) => num(r.score, 0) >= 0.999).length;

  const overconfident = rows.filter(
    (r) =>
      r.self_confidence !== null &&
      r.self_confidence !== undefined &&
      num(r.self_confidence, 0) >= 0.7 &&
      r.score !== null &&
      num(r.score, 0) < 0.5,
  ).length;

  const parts: string[] = [`${full} of ${outOf} fully right, ${Math.round(pct * 100)}% overall.`];

  if (overconfident > 0) {
    parts.push(
      overconfident === 1
        ? 'One you were sure about was wrong — that is the gap worth going back to first, because ' +
          'it is the kind that survives revision. Looked at now, a confident mistake is the one most likely to be remembered right from here on.'
        : `${overconfident} you were sure about were wrong. Being confidently wrong is the state ` +
          'that does the damage in an exam, so those come first. Corrected now, confident mistakes are the ones most likely to be remembered right from here on.',
    );
  } else if (pct >= 0.85) {
    parts.push('The next check will be a rung harder.');
  } else if (pct < 0.5) {
    parts.push('This needs another pass over the reading before harder questions are worth asking.');
  }

  return parts.join(' ');
}

/** Give up on a session without pretending it was finished. */
export function abandonStudy(app: AtlasApp, sessionId: string): Result<true, AtlasError> {
  const session = app.store.repo('study_session').findById(sessionId);
  if (!session) return err(atlasError('not_found', 'no such study session'));
  const state = String(session.state);
  if (state === 'done' || state === 'abandoned') return ok(true);

  const updated = app.store.repo('study_session').update(studentContext(app.now), sessionId, {
    state: 'abandoned',
    ended_at: app.now,
  } as never);
  return isErr(updated) ? updated : ok(true);
}

// --- reading it back ---------------------------------------------------------

function openSession(
  app: AtlasApp,
  sessionId: string,
): Result<Record<string, unknown>, AtlasError> {
  const session = app.store.repo('study_session').findById(sessionId);
  if (!session) return err(atlasError('not_found', 'no such study session'));
  const state = String(session.state);
  if (state === 'done' || state === 'abandoned') {
    return err(atlasError('conflict', 'that session is finished'));
  }
  return ok(session as Record<string, unknown>);
}

export function studyView(app: AtlasApp, sessionId: string): StudyView | null {
  return buildView(app, sessionId);
}

/** The session currently open on a topic, if there is one. What "resume" reads. */
export function openStudy(app: AtlasApp, nodeId: string): StudyView | null {
  const row = app.store
    .repo('study_session')
    .findOrThrow({ node_id: nodeId }, { orderBy: { column: 'started_at', direction: 'desc' } })
    .find((r) => String(r.state) === 'reading' || String(r.state) === 'checking');
  return row ? buildView(app, String(row.id)) : null;
}

/** What has been studied on a topic before, most recent first. */
export function studyHistory(app: AtlasApp, nodeId: string, limit = 10): readonly StudyView[] {
  return app.store
    .repo('study_session')
    .findOrThrow(
      { node_id: nodeId },
      { orderBy: { column: 'started_at', direction: 'desc' }, limit },
    )
    .map((row) => buildView(app, String(row.id)))
    .filter((view): view is StudyView => view !== null);
}

/**
 * A session still being read whose document has been removed from the library (here, or on
 * another device) finds its reading again among the documents left — the replacement handout,
 * usually — instead of opening on a file the student deleted.
 */
function rehome(app: AtlasApp, session: Record<string, unknown>): void {
  if (String(session.state) !== 'reading') return;
  // A plan ATLAS made, not yet started on, follows the notes as they are read better: the pages of
  // a tablet's slides gain their headings from the picture reader over the following hours.
  if (String(session.reading_chosen_by) === 'atlas' && Object.keys(pagesSeen(session)).length === 0) {
    const node = app.store.repo('kg_node').findById(String(session.node_id));
    const courseId = session.course_id === null || session.course_id === undefined ? null : String(session.course_id);
    // Only where the notes give a plan (cached): a one-span reading is not searched for again on
    // every look at the session.
    if (node && courseId && readingPlanFor(app, courseId, String(session.node_id))) {
      const placed = placeReading(app, courseId, String(session.node_id), String(node.label));
      const same =
        placed.document_id === session.document_id &&
        placed.first_page === session.first_page &&
        placed.last_page === session.last_page &&
        (placed.reading_plan_json ?? null) === (session.reading_plan_json ?? null);
      if (!same) app.store.repo('study_session').update(studentContext(app.now), String(session.id), placed as never);
      return;
    }
  }
  if (session.document_id === null || session.document_id === undefined) return;
  if (app.store.repo('document').findById(String(session.document_id))) return;
  const node = app.store.repo('kg_node').findById(String(session.node_id));
  if (!node) return;
  const courseId = session.course_id === null || session.course_id === undefined ? null : String(session.course_id);
  app.store.repo('study_session').update(studentContext(app.now), String(session.id), placeReading(app, courseId, String(session.node_id), String(node.label)) as never);
}

/**
 * Where a session's reading is: the lecturer's notes read in order when the course has them in
 * several files (see `readingPlanFor`), otherwise the one span the locator finds. The student's
 * own choice of pages for the topic, or their choice to read the course from the book, wins.
 */
export function placeReading(app: AtlasApp, courseId: string | null, nodeId: string, label: string): Record<string, unknown> {
  const topicId = topicOfNode(app, nodeId);
  const studentChose = topicId ? chosenPages(app, topicId)?.origin === 'student' : false;
  const fromBook = courseId ? preferredSource(app, courseId) === 'book' : false;
  const plan = courseId && !studentChose && !fromBook ? readingPlanFor(app, courseId, nodeId) : null;
  if (plan && plan.parts[0]) {
    return {
      document_id: plan.parts[0].documentId,
      first_page: plan.parts[0].firstPage,
      last_page: plan.parts[0].lastPage,
      reading_reason: plan.why,
      reading_chosen_by: 'atlas',
      reading_plan_json: JSON.stringify(plan.parts.map((p) => ({ documentId: p.documentId, firstPage: p.firstPage, lastPage: p.lastPage }))),
    };
  }
  const located = locateForTopic(app, courseId, nodeId, label);
  return {
    document_id: located.span?.documentId ?? null,
    first_page: located.span?.firstPage ?? null,
    last_page: located.span?.lastPage ?? null,
    reading_reason: located.reason,
    reading_chosen_by: located.span ? 'atlas' : 'none',
    reading_plan_json: null,
  };
}

// --- reading the lecturer's notes in order ------------------------------------------------------

interface NotesPage {
  readonly documentId: string;
  readonly filename: string;
  readonly page: number;
}

const PLAN_TTL_MS = 5 * 60_000;
/** Pages beyond which a week's reading is cut at the end of its own file. */
const PLAN_MAX_PAGES = 45;
/**
 * The most pages one document may contribute to the notes-as-one-book. `page_count` comes from the
 * document table, which an imported bundle can write; the anchor schema already caps a page number
 * at 20 000, so a declared count beyond that is not a real document and must not be materialised
 * one object per page.
 */
const MAX_NOTE_PAGES = 20_000;
const planCache = new Map<string, { at: number; signature: string; seq: readonly NotesPage[]; starts: ReadonlyMap<number, number> }>();

/**
 * The lecturer's notes of a course as one book: the files in the lecturer's order ("Week 1",
 * "week-2b" …, or "0_", "1_" …), their pages one after another.
 */
function notesSequence(app: AtlasApp, courseId: string): NotesPage[] {
  const docs = app.store.db.all<{ id: string; filename: string; page_count: number; created_at: string }>(
    `SELECT id, filename, page_count, created_at FROM document
      WHERE course_id = ? AND deleted_at IS NULL AND role = 'lecturer_notes' AND IFNULL(page_count, 0) > 0`,
    [courseId],
  );
  const place = (filename: string): number => weekOfFile(filename) ?? orderOfFile(filename) ?? 999;
  docs.sort(
    (a, b) =>
      place(a.filename) - place(b.filename) ||
      a.filename.localeCompare(b.filename, 'tr', { numeric: true }) ||
      a.created_at.localeCompare(b.created_at),
  );
  return docs.flatMap((d) => Array.from({ length: Math.min(num(d.page_count), MAX_NOTE_PAGES) }, (_, i) => ({ documentId: d.id, filename: d.filename, page: i + 1 })));
}

/**
 * Where each week's topic begins in the notes-as-one-book, week by week.
 *
 * A week's topic is often several things ("Separable equations, Exact equations"), taught one
 * after the other and not always in the same file, so it begins where the first of them does: the
 * earliest page carrying one of its pieces as a heading (or a clear match), after the previous
 * week's beginning — the weeks are taught in order, so a start that would come before the last
 * week's is a passing mention and not a beginning.
 */
function weekStarts(app: AtlasApp, courseId: string, seq: readonly NotesPage[]): Map<number, number> {
  const weeks = app.store.db.all<{ week_no: number; title: string; node_id: string }>(
    `SELECT t.week_no, t.title, l.node_id FROM syllabus_topic t JOIN node_topic_link l ON l.topic_id = t.id
      WHERE t.course_id = ? AND t.deleted_at IS NULL AND t.week_no IS NOT NULL ORDER BY t.week_no, t.ord`,
    [courseId],
  );
  const index = new Map(seq.map((p, i) => [`${p.documentId}:${p.page}`, i]));
  const isStrong = (span: ReadingSpan): boolean =>
    (span.why.some((line) => /in the heading of page/.test(line)) && span.score >= READING_FOUND_SCORE) || span.score >= 0.45;

  // 1. Each week's anchor: the page that teaches its topic most plainly, if one does. The anchors
  //    must run in week order; one that does not is a stray match and is not an anchor.
  const anchors = new Map<number, number>();
  let lastAnchor = -1;
  for (const w of weeks) {
    if (anchors.has(w.week_no)) continue;
    const top = sourcesFor(app, courseId, w.title, aliasesOf(app, w.node_id), w.week_no, 'lecturer_notes')[0];
    if (!top || !isStrong(top)) continue;
    const at = index.get(`${top.documentId}:${top.bestPage}`);
    if (at !== undefined && at > lastAnchor) {
      anchors.set(w.week_no, at);
      lastAnchor = at;
    }
  }

  // 2. Each week begins at the earliest page that opens one of its pieces — after the previous
  //    week's anchor (and beginning), and no later than its own anchor, so a week always holds the
  //    place it is plainly taught and a passing mention cannot cut the week before it short.
  const starts = new Map<number, number>();
  let previous = -1;
  let previousAnchor = -1;
  for (const w of weeks) {
    if (starts.has(w.week_no)) continue;
    const anchor = anchors.get(w.week_no);
    const pieces = [...new Set([w.title, ...w.title.split(/[:.;,]|\s+(?:and|ve|&)\s+/i)].map((p) => p.trim()).filter((p) => p.length >= 5))];
    let best: number | null = anchor ?? null;
    for (const piece of pieces) {
      for (const span of sourcesFor(app, courseId, piece, piece === w.title ? aliasesOf(app, w.node_id) : [], w.week_no, 'lecturer_notes')) {
        // A piece of the week opens a section only under a heading naming it; the words of a
        // generic piece ("Linear Systems, Again") turn up in the middle of last week's pages.
        const headed = span.why.some((line) => /in the heading of page/.test(line)) && span.score >= READING_FOUND_SCORE;
        if (piece === w.title ? !isStrong(span) : !headed) continue;
        const at = index.get(`${span.documentId}:${span.firstPage}`);
        if (at === undefined || at <= Math.max(previous, previousAnchor)) continue;
        if (anchor !== undefined && at > anchor) continue;
        if (best === null || at < best) best = at;
      }
    }
    if (best !== null && best > previous) {
      starts.set(w.week_no, best);
      previous = best;
      if (anchor !== undefined) previousAnchor = anchor;
    }
  }
  return starts;
}

/**
 * A week's reading in the lecturer's notes: from where its topic begins to where the next week's
 * begins — across files when it has to, and with no page of the notes left out between one week
 * and the next. The first week found also takes the pages before it (the contents, the
 * introduction); the last week found reads to the end of the notes there are so far.
 *
 * Only for a course whose notes come in more than one file: one file is one span, and the
 * locator's single span already covers it.
 */
export function readingPlanFor(app: AtlasApp, courseId: string, nodeId: string): { parts: ReadingPart[]; why: string } | null {
  const week = weekOfNode(app, nodeId);
  if (week === null) return null;

  const seq = notesSequence(app, courseId);
  const files = new Set(seq.map((p) => p.documentId));
  if (files.size < 2) return null;

  const signature = `${seq.length}|${[...files].join(',')}`;
  const cached = planCache.get(courseId);
  const starts =
    cached && cached.signature === signature && Date.now() - cached.at < PLAN_TTL_MS
      ? cached.starts
      : (() => {
          const made = weekStarts(app, courseId, seq);
          planCache.set(courseId, { at: Date.now(), signature, seq, starts: made });
          return made;
        })();

  const from = starts.get(week);
  if (from === undefined) return null;
  const ordered = [...starts.entries()].sort((a, b) => a[1] - b[1]);
  const isFirst = ordered[0]?.[0] === week;
  const next = ordered.find(([, at]) => at > from);
  const start = isFirst ? 0 : from;
  let end = next ? next[1] - 1 : seq.length - 1;
  if (end < start) return null;
  // When the next week's beginning is not found (its notes are not uploaded yet, or its slides
  // are still pictures without text), "up to the next week" would run through every file after
  // this one. A long run stops at the end of the second file — never inside a file, so no page is
  // left belonging to nobody.
  const filesIn = [...new Set(seq.slice(start, end + 1).map((p) => p.documentId))];
  if (end - start + 1 > PLAN_MAX_PAGES && filesIn.length > 2) {
    const second = filesIn[1]!;
    end = seq.reduce((last, p, i) => (p.documentId === second ? i : last), end);
  }

  const parts: ReadingPart[] = [];
  for (const p of seq.slice(start, end + 1)) {
    const last = parts[parts.length - 1];
    if (last && last.documentId === p.documentId && last.lastPage === p.page - 1) {
      parts[parts.length - 1] = { ...last, lastPage: p.page };
    } else {
      parts.push({ documentId: p.documentId, filename: p.filename, firstPage: p.page, lastPage: p.page });
    }
  }
  // A plan has to hold the place the topic is most plainly taught, when there is one: a week that
  // starts too early in the notes (a review page that mentions the same words) would otherwise
  // send the student through seventy pages before the section that is actually the week.
  const node = app.store.repo('kg_node').findById(nodeId);
  const anchor = node ? sourcesFor(app, courseId, String(node.label), aliasesOf(app, nodeId), week, 'lecturer_notes')[0] : undefined;
  if (anchor && ((anchor.why.some((line) => /in the heading of page/.test(line)) && anchor.score >= READING_FOUND_SCORE) || anchor.score >= 0.45)) {
    const holds = parts.some((p) => p.documentId === anchor.documentId && anchor.bestPage >= p.firstPage && anchor.bestPage <= p.lastPage);
    if (!holds) return null;
  }

  const first = parts[0]!;
  const lastPart = parts[parts.length - 1]!;
  const begin = seq[from]!;
  const why =
    `the lecturer's notes, read in their order: this week's topic begins at ${begin.filename} p. ${begin.page}` +
    (next ? `, and the reading runs to where week ${next[0]}'s begins` : ', and the reading runs to the end of the notes there are so far') +
    (parts.length > 1 ? ` — ${parts.length} parts, ${first.filename} to ${lastPart.filename}` : '');
  return { parts, why };
}

/**
 * Whether the student has read what a question needs.
 *
 * The course plan names a week by its headline, and a headline hides most of what the week
 * teaches: a headline such as "Linear Systems, Again" can be where rank and homogeneous systems
 * are taught, and neither word is in it. So a question is also held against what was actually read — this reading up to
 * its last page, and the readings of earlier weeks' topics — and every idea of the course's
 * glossary it uses has to be somewhere in there. A past paper's question on rank is not a check
 * on Gaussian elimination, however well its words match.
 */
export function studiedCheck(app: AtlasApp, courseId: string, session: Record<string, unknown>): (q: BankQuestion) => boolean {
  const spans: { documentId: string; last: number }[] = [];
  if (session.document_id && num(session.last_page, 0) > 0) spans.push({ documentId: String(session.document_id), last: num(session.last_page) });
  for (const part of planParts(app, session)) spans.push({ documentId: part.documentId, last: part.lastPage });
  const week = weekOfNode(app, String(session.node_id));
  for (const other of app.store.db.all<{ node_id: string; document_id: string; last_page: number }>(
    `SELECT node_id, document_id, last_page FROM study_session
      WHERE course_id = ? AND deleted_at IS NULL AND document_id IS NOT NULL AND id != ?`,
    [courseId, String(session.id)],
  )) {
    const otherWeek = weekOfNode(app, other.node_id);
    if (week !== null && otherWeek !== null && otherWeek <= week) spans.push({ documentId: other.document_id, last: num(other.last_page) });
  }
  if (spans.length === 0) return () => true; // nothing known to have been read: no basis to refuse

  const text = fold(
    spans
      .flatMap((s) =>
        app.store.db
          .all<{ text: string }>(
            `SELECT text_layer AS text FROM document_page WHERE document_id = ? AND deleted_at IS NULL AND page_no <= ?`,
            [s.documentId, s.last],
          )
          .map((p) => p.text ?? ''),
      )
      .join('\n'),
  );
  if (text.trim().length < 200) return () => true; // the pages have no text to judge by

  const seen = new Map<string, boolean>();
  return (q) => {
    // Written here from the reading it is about — except a true-or-false block, whose statements
    // were not always held to a reading, so they are what is checked.
    if (q.generatedBy === 'ai' && q.kind !== 'true_false') return true;
    const statements = q.kind === 'true_false' ? q.options.map((o) => o.text) : [];
    for (const entry of conceptsFor(app, courseId, [q.prompt, ...q.expectedSteps, ...statements].join('\n'), 12)) {
      let known = seen.get(entry.key);
      if (known === undefined) {
        known = entry.pattern.test(text) || entry.definitions.some((d) => d.origin === 'notes' && text.includes(fold(d.text).slice(0, 40)));
        seen.set(entry.key, known);
      }
      if (!known) return false;
    }
    return true;
  };
}

function buildView(app: AtlasApp, sessionId: string): StudyView | null {
  const found = app.store.repo('study_session').findById(sessionId);
  if (!found) return null;
  rehome(app, found as Record<string, unknown>);
  const session = app.store.repo('study_session').findById(sessionId) ?? found;

  const node = app.store.repo('kg_node').findById(String(session.node_id));
  const courseId = session.course_id === null || session.course_id === undefined
    ? null
    : String(session.course_id);
  const course = courseId === null ? null : app.store.repo('course').findById(courseId);

  const state = String(session.state) as StudyView['state'];
  const seen = pagesSeen(session as Record<string, unknown>);
  const ms = Object.values(seen).reduce((total, value) => total + value, 0);

  const documentId = session.document_id === null || session.document_id === undefined
    ? null
    : String(session.document_id);
  const document = documentId === null ? null : app.store.repo('document').findById(documentId);

  const first = num(session.first_page, 0);
  const last = num(session.last_page, 0);
  const reason = typeof session.reading_reason === 'string' ? session.reading_reason : '';

  const reading: StudyReading | null =
    !document || first < 1
      ? null
      : {
          documentId: String(document.id),
          filename: String(document.filename),
          pageCount: num(document.page_count, 0),
          firstPage: first,
          lastPage: Math.max(first, last),
          bestPage: first,
          chosenBy: String(session.reading_chosen_by) === 'student' ? 'student' : 'atlas',
          why: reason,
          role: roleOf(document.role),
          parts: (() => {
            const planned = planParts(app, session as Record<string, unknown>);
            return planned.length > 0
              ? planned
              : [{ documentId: String(document.id), filename: String(document.filename), firstPage: first, lastPage: Math.max(first, last) }];
          })(),
        };

  const difficulty = loadDifficulty(app, String(session.node_id));
  const level = (typeof session.level === 'string' ? session.level : difficulty.targetLevel) as QuestionLevel;

  const marked = state === 'done';
  const checks: StudyCheckView[] = app.store
    .repo('study_check')
    .findOrThrow({ study_session_id: sessionId }, { orderBy: { column: 'ord' } })
    .map((row) => {
      const question = loadQuestion(app, String(row.question_id));
      return {
        ord: num(row.ord, 0),
        questionId: String(row.question_id),
        prompt: question?.prompt ?? '(this question is no longer in the bank)',
        kind: question?.kind ?? 'open',
        level: (question?.level ?? level) as QuestionLevel,
        estMinutes: question?.estMinutes ?? 5,
        options: question?.options ?? [],
        optionIds: typeof row.response_option_id === 'string' && row.response_option_id.length > 0
          ? row.response_option_id.split(',').filter((id) => !id.includes('='))
          : [],
        verdicts: Object.fromEntries(
          (typeof row.response_option_id === 'string' ? row.response_option_id.split(',') : [])
            .map((entry) => entry.split('='))
            .filter((pair) => pair.length === 2)
            .map(([id, verdict]) => [id, verdict === 'T']),
        ),
        responseText: typeof row.response_text === 'string' ? row.response_text : null,
        selfConfidence:
          row.self_confidence === null || row.self_confidence === undefined
            ? null
            : num(row.self_confidence, 0),
        answered: row.answered_at !== null && row.answered_at !== undefined,
        score: row.score === null || row.score === undefined ? null : num(row.score, 0),
        gradedBy: typeof row.graded_by === 'string' ? row.graded_by : null,
        graderNote: typeof row.grader_note === 'string' ? row.grader_note : null,
        missedStep:
          row.missed_step === null || row.missed_step === undefined ? null : num(row.missed_step, 0),
        // Withheld until the marking. Showing the key alongside the question would make the
        // check a reading comprehension exercise about the answer key.
        answerKey: marked ? (question?.answerKey ?? null) : null,
        expectedSteps: marked ? (question?.expectedSteps ?? []) : [],
        fromBook: question?.fromBook ?? null,
      };
    });

  return {
    id: sessionId,
    nodeId: String(session.node_id) as NodeId,
    label: node ? String(node.label) : 'this topic',
    courseId,
    courseTitle: course ? String(course.title) : null,
    taskId: session.task_id === null || session.task_id === undefined ? null : String(session.task_id),
    state,
    reading,
    readingNote: reading === null ? reason : null,
    minutesRead: Math.round((ms / 60_000) * 10) / 10,
    pagesRead: Object.keys(seen).length,
    level,
    ladderReason: difficulty.lastReason ?? `asking ${level.replace('_', ' ')} questions`,
    checks,
    score: session.score === null || session.score === undefined ? null : num(session.score, 0),
    outOf: session.out_of === null || session.out_of === undefined ? null : num(session.out_of, 0),
    verdict: typeof session.verdict === 'string' ? session.verdict : null,
    startedAt: String(session.started_at),
    repeats: repeatsIn(app, sessionId),
    checkNote: typeof session.check_note === 'string' && session.check_note.length > 0 ? session.check_note : null,
    gate: gateOf(app, String(session.node_id)),
  };
}

/** Questions of this check that had been put in front of the student before it was opened. */
function repeatsIn(app: AtlasApp, sessionId: string): number {
  return (
    app.store.db.get<{ n: number }>(
      `SELECT COUNT(DISTINCT c.question_id) AS n FROM study_check c
        WHERE c.study_session_id = ? AND (
          EXISTS (SELECT 1 FROM study_check o JOIN study_session s ON s.id = o.study_session_id
                   WHERE o.question_id = c.question_id AND o.study_session_id <> c.study_session_id
                     AND COALESCE(o.shown_at, s.started_at) < COALESCE(c.shown_at, '9999'))
          OR EXISTS (SELECT 1 FROM exam_session_question q JOIN exam_session e ON e.id = q.exam_session_id
                      WHERE q.question_id = c.question_id AND e.started_at < COALESCE(c.shown_at, '9999'))
          OR EXISTS (SELECT 1 FROM attempt a WHERE a.question_id = c.question_id AND a.deleted_at IS NULL
                      AND a.submitted_at < COALESCE(c.shown_at, '9999')))`,
      [sessionId],
    )?.n ?? 0
  );
}

export function gateOf(app: AtlasApp, nodeId: string): StudyView['gate'] {
  const row = app.store.repo('study_gate').findOne({ node_id: nodeId });
  if (!row) return null;
  return {
    state: String(row.state) as 'learned' | 'reread',
    scorePct: row.score_pct === null ? null : num(row.score_pct),
    reason: row.reason === null ? null : String(row.reason),
  };
}

function setGate(app: AtlasApp, nodeId: string, values: { state: 'learned' | 'reread'; scorePct: number; sessionId: string; reason: string }): void {
  const repo = app.store.repo('study_gate');
  const ctx = studentContext(app.now);
  const row = {
    node_id: nodeId,
    state: values.state,
    score_pct: values.scorePct,
    session_id: values.sessionId,
    reason: values.reason,
  };
  const existing = repo.findOne({ node_id: nodeId });
  if (existing) repo.update(ctx, String(existing.id), row as never);
  else repo.insert(ctx, row as never);
}

const awayCheckInput = z
  .object({
    nodeId: z.string().min(1).max(100),
    scorePct: z.number().min(0).max(100),
    questions: z.number().int().min(1).max(10),
    at: z.string().datetime(),
  })
  .strict();

/**
 * A check taken on the phone away from the desk, with the phone's own AI: questions written from
 * the topic's sources and marked against them. It counts like one taken here — passed, the topic is
 * learned; not passed, back to reading — unless the topic's gate was settled here after it.
 */
export function recordAwayCheck(app: AtlasApp, raw: unknown): Result<{ state: 'learned' | 'reread' | 'kept' }, AtlasError> {
  const parsed = awayCheckInput.safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', 'that is not a check taken on the phone'));
  const input = parsed.data;
  if (!app.store.repo('kg_node').findById(input.nodeId)) return err(atlasError('not_found', 'the topic is gone'));
  const existing = app.store.repo('study_gate').findOne({ node_id: input.nodeId });
  if (existing && Date.parse(String(existing.updated_at)) > Date.parse(input.at)) return ok({ state: 'kept' as const });
  const pct = input.scorePct / 100;
  const passed = pct >= PASS_PCT;
  setGate(app, input.nodeId, {
    state: passed ? 'learned' : 'reread',
    scorePct: pct,
    sessionId: null as never,
    reason: passed
      ? `Passed on the phone, away from the desk, with ${Math.round(pct * 100)}% — this topic counts as learned.`
      : `${Math.round(pct * 100)}% on the phone, below the ${Math.round(PASS_PCT * 100)}% this topic needs, so it is not learned yet.`,
  });
  return ok({ state: passed ? ('learned' as const) : ('reread' as const) });
}

/**
 * Every reading this session could have opened, best first.
 *
 * Recomputed rather than stored, because it is only ever asked for when the student is already
 * saying the proposal was wrong — at which point a cached answer from the moment the session
 * started is the least useful thing to show them.
 */
export function readingOptions(app: AtlasApp, sessionId: string): readonly StudyAlternative[] {
  const session = app.store.repo('study_session').findById(sessionId);
  if (!session) return [];

  const courseId = session.course_id === null || session.course_id === undefined
    ? null
    : String(session.course_id);
  const node = app.store.repo('kg_node').findById(String(session.node_id));
  if (node === undefined || node === null) return [];

  const located = locate(app, courseId, String(node.label), aliasesOf(app, String(session.node_id)));
  const current = session.document_id === null || session.document_id === undefined
    ? null
    : String(session.document_id);

  return [...(located.span ? [located.span] : []), ...located.alternatives]
    .filter((span) => span.documentId !== current)
    .map((span) => ({
      documentId: span.documentId,
      filename: span.documentTitle,
      firstPage: span.firstPage,
      lastPage: span.lastPage,
      why: span.why.join('; '),
    }));
}

const SOURCE_ORDER: Readonly<Record<DocumentRole, number>> = { lecturer_notes: 0, book: 1, student_notes: 2, past_paper: 3, other: 4 };
const ROLE_NAMES: Readonly<Record<DocumentRole, string>> = {
  lecturer_notes: "the lecturer's notes",
  book: 'the book',
  student_notes: 'your notes',
  past_paper: 'the past papers',
  other: 'that document',
};
const MAX_SOURCES = 8;
const PREFERRED_SOURCE = 'study.sourceRole';

const roleOf = (value: unknown): DocumentRole | null =>
  (DocumentRoles as readonly string[]).includes(String(value)) ? (String(value) as DocumentRole) : null;

/** Which kind of document the student last chose to read a course from. */
function preferredSource(app: AtlasApp, courseId: string): DocumentRole | null {
  const row = app.store.db.get<{ value_json: string }>(`SELECT value_json FROM setting WHERE key = ?`, [PREFERRED_SOURCE]);
  return roleOf(parseJson<Record<string, unknown>>(row?.value_json ?? '{}', {})[courseId]);
}

function setPreferredSource(app: AtlasApp, courseId: string, role: DocumentRole): void {
  const row = app.store.db.get<{ value_json: string }>(`SELECT value_json FROM setting WHERE key = ?`, [PREFERRED_SOURCE]);
  const all = { ...parseJson<Record<string, unknown>>(row?.value_json ?? '{}', {}), [courseId]: role };
  app.store.db.run(
    `INSERT INTO setting (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    [PREFERRED_SOURCE, JSON.stringify(all), app.now],
  );
}

/**
 * Every document of the course that covers the topic — each searched on its own, so a set of
 * lecture notes is not outshouted by a twelve-hundred-page book that mentions everything. The
 * lecturer's notes first, then the book, then the student's own.
 */
/** The page names the topic itself (or one of its names), rather than sharing a few of its words. */
const namesIt = (span: ReadingSpan): boolean =>
  span.why.some((w) => /appears on page|in the heading of page|also called/.test(w)) || (span.coverage ?? 0) >= 0.5;

/**
 * A document's pages as they read: the page's own text and what was read from its picture — a
 * slide that is only a picture has its heading in the second.
 */
function pagesOf(app: AtlasApp, documentId: string, filename: string): ReadingPage[] {
  return app.store.db
    .all<{ page_no: number; text: string | null; seen: string | null }>(
      `SELECT p.page_no, p.text_layer AS text,
              (SELECT o.text FROM ocr_result o WHERE o.document_page_id = p.id AND o.deleted_at IS NULL AND o.model IS NOT NULL
                ORDER BY o.created_at DESC LIMIT 1) AS seen
         FROM document_page p
        WHERE p.document_id = ? AND p.deleted_at IS NULL ORDER BY p.page_no`,
      [documentId],
    )
    .map((p): ReadingPage => ({
      documentId,
      documentTitle: filename,
      pageNo: num(p.page_no),
      text: p.seen && p.text && !p.text.includes(p.seen.slice(0, 60)) ? `${p.seen}\n${p.text}` : (p.seen ?? p.text ?? ''),
    }));
}

/** The week a topic is taught in, from the course plan; null when it has none. */
function weekOfNode(app: AtlasApp, nodeId: string): number | null {
  for (const link of app.store.repo('node_topic_link').findOrThrow({ node_id: nodeId })) {
    const topic = app.store.repo('syllabus_topic').findById(String(link.topic_id));
    const week = topic ? Number(topic.week_no) : NaN;
    if (Number.isInteger(week) && week > 0) return week;
  }
  return null;
}

/** A "week" file longer than this is a book named oddly, not one week's handout: searched like a book. */
const MAX_WEEK_FILE_PAGES = 200;

/** The week a lecturer's file is for, when its name says so: "Week 3.pdf", "week-2b", "hafta_4", "W5". */
export function weekOfFile(filename: string): number | null {
  const m = /(?:^|[^a-z])(?:week|hafta|wk|w)[\s+_.-]*(\d{1,2})(?!\d)/i.exec(filename);
  const n = m ? Number(m[1]) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= 16 ? n : null;
}

/**
 * How much nearer the top a document goes for being the week's own file: a lecturer who names
 * the handouts by week has said which one this topic is in. Enough to settle a close call between
 * two of the lecturer's files, never enough to send a topic to a file that does not cover it.
 */
/** "0_intro.pdf", "3_applications.pdf": the handout's place in the lecturer's order. */
function orderOfFile(filename: string): number | null {
  const m = /^(\d{1,2})[_\-. ]/.exec(filename) ?? /(?:lecture|notes?|ders|chapter|ch|bolum|bölüm|unit|handout)[\s_+.-]*(\d{1,2})(?!\d)/i.exec(filename);
  return m ? Number(m[1]) : null;
}

function weekBias(filename: string, week: number | null): number {
  const fileWeek = weekOfFile(filename);
  if (week === null || fileWeek === null) return 0;
  const gap = Math.abs(fileWeek - week);
  return gap === 0 ? 0.12 : gap === 1 ? 0.05 : 0;
}

export function sourcesFor(
  app: AtlasApp,
  courseId: string,
  label: string,
  aliases: readonly string[],
  week: number | null = null,
  onlyRole: DocumentRole | null = null,
): (ReadingSpan & { readonly role: DocumentRole | null; readonly weekFit: boolean })[] {
  const documents = app.store.db.all<{ id: string; filename: string; role: string | null }>(
    `SELECT d.id, d.filename, d.role FROM document d
      WHERE d.course_id = ? AND d.deleted_at IS NULL AND IFNULL(d.page_count, 0) > 0
        AND (? IS NULL OR d.role = ?)
        -- A class photo is a capture, read under Class notes, not a source to read a topic from —
        -- unless the student said what it is: the lecturer's handouts dropped in with the photos
        -- were captures too, and leaving them out left Week 1 as the only file Study could open.
        AND (d.role IS NOT NULL OR NOT EXISTS (SELECT 1 FROM capture c WHERE c.document_id = d.id AND c.deleted_at IS NULL))`,
    [courseId, onlyRole, onlyRole],
  );
  // Searched under the singular wording a page uses, with each piece of the week's line —
  // "Integrating factors; Bernoulli equations" is two things, each a heading.
  const pieces = label.replace(/\s+/g, ' ').split(/[:.;,]| (?:and|ve|&) /i).map((p) => p.trim()).filter((p) => p.length >= 5);
  const subject = { label: singular(label), aliases: [...new Set([...aliases, label, ...pieces, ...pieces.map(singular)])] };

  const byDocument = documents.map((doc) => ({
    doc,
    pages: pagesOf(app, doc.id, doc.filename).filter((p) => p.text.length >= 24),
  }));
  // The words the whole course uses, counted over every document — one document alone is mostly
  // about a few topics and would call their words common.
  const common = commonWords(byDocument.flatMap((d) => d.pages));
  const searched = { ...subject, common };
  // The course's other topics, to see where this one's pages end in a week's file (made once, when needed).
  let others: ReadingSubject[] | null = null;
  const otherTopics = (): ReadingSubject[] => {
    if (others) return others;
    const mine = new Set([label, ...aliases].map((a) => fold(a).trim()));
    others = app.store.db
      .all<{ title: string }>('SELECT DISTINCT title FROM syllabus_topic WHERE course_id = ? AND deleted_at IS NULL', [courseId])
      .map((t) => String(t.title))
      .filter((title) => title.trim().length >= 3 && !mine.has(fold(title).trim()))
      .map((title) => ({ label: title, common }));
    return others;
  };

  const out: (ReadingSpan & { role: DocumentRole | null; weekFit: boolean; ranked: number })[] = [];
  for (const { doc, pages } of byDocument) {
    if (pages.length === 0) continue;
    const search = locateReading(pages, searched);
    // One document at a time, so a weaker match than a whole-course search accepts still says
    // where this document treats the topic.
    let span: ReadingSpan | null = search.found ?? search.alternatives.find((a) => a.score >= WEAK_MATCH) ?? null;
    /*
     * The lecturer's file for this very week. Its heading names the topic once and the next pages
     * work it without naming it again, so the search above stops after a few pages ("pages 1–3 are
     * enough" of a forty-page week). Read as far as the topic goes: page by page, until another of
     * the course's topics clearly takes over. Not the whole file by default — only the pages no
     * other topic claims. A file whose words never matched the topic's name is still the week's.
     */
    const ownWeek = week !== null && weekOfFile(doc.filename) === week && pages.length <= MAX_WEEK_FILE_PAGES;
    if (ownWeek) {
      const from = span ?? { firstPage: pages[0]!.pageNo, lastPage: pages[0]!.pageNo };
      const wide = weekFileSpan(pages, searched, otherTopics(), from);
      if (!span || wide.lastPage - wide.firstPage > span.lastPage - span.firstPage) {
        const said =
          `pages ${wide.firstPage}–${wide.lastPage} of the lecturer's file for week ${week} are this topic's` +
          (wide.stoppedBy ? ` (from page ${wide.lastPage + 1} it moves on to "${wide.stoppedBy}")` : '');
        span = span
          ? { ...span, firstPage: wide.firstPage, lastPage: wide.lastPage, why: [...span.why, said] }
          : {
              documentId: doc.id,
              documentTitle: doc.filename,
              firstPage: wide.firstPage,
              lastPage: wide.lastPage,
              bestPage: wide.firstPage,
              score: WEAK_MATCH,
              why: [said],
              coverage: 0,
            };
      }
    }
    if (!span) continue;
    // Handouts numbered in the lecturer's order settle a tie the same way, more gently: an early
    // week leans to an early handout ("0_intro" rather than a later handout that happens to use
    // the same words).
    const order = orderOfFile(doc.filename);
    const lastOrder = Math.max(0, ...byDocument.map((d) => orderOfFile(d.doc.filename) ?? 0));
    const sequence =
      week !== null && order !== null && lastOrder > 0
        ? 0.04 * (1 - Math.min(1, Math.abs(order - ((week - 1) * lastOrder) / 13) / lastOrder))
        : 0;
    const bias = weekBias(doc.filename, week);
    out.push({
      ...span,
      ...(bias > 0 ? { why: [...span.why, `the lecturer's file for week ${weekOfFile(doc.filename)}`] } : {}),
      role: roleOf(doc.role),
      weekFit: bias > 0,
      ranked: span.score + bias + sequence,
    });
  }
  return out
    .sort((a, b) => (a.role === null ? 9 : SOURCE_ORDER[a.role]) - (b.role === null ? 9 : SOURCE_ORDER[b.role]) || b.ranked - a.ranked)
    .map(({ ranked: _ranked, ...span }) => span);
}

/** The documents this session's topic can be read from, the open one marked. */
export function readingSources(app: AtlasApp, sessionId: string): readonly ReadingSource[] {
  const session = app.store.repo('study_session').findById(sessionId);
  if (!session || session.course_id === null || session.course_id === undefined) return [];
  const node = app.store.repo('kg_node').findById(String(session.node_id));
  if (!node) return [];

  const currentId = session.document_id === null || session.document_id === undefined ? null : String(session.document_id);
  const current = currentId === null ? null : app.store.repo('document').findById(currentId);
  const open: ReadingSource[] =
    current && num(session.first_page, 0) > 0
      ? [{
          documentId: String(current.id),
          filename: String(current.filename),
          role: roleOf(current.role),
          firstPage: num(session.first_page),
          lastPage: Math.max(num(session.first_page), num(session.last_page)),
          why: typeof session.reading_reason === 'string' ? session.reading_reason : '',
          current: true,
        }]
      : [];
  const others = sourcesFor(app, String(session.course_id), String(node.label), aliasesOf(app, String(session.node_id)), weekOfNode(app, String(session.node_id)))
    .filter((s) => s.documentId !== currentId)
    .map((s): ReadingSource => ({
      documentId: s.documentId,
      filename: s.documentTitle,
      role: s.role,
      firstPage: s.firstPage,
      lastPage: s.lastPage,
      why: s.why.join('; '),
      current: false,
    }));
  return [...open, ...others].slice(0, MAX_SOURCES);
}

/** Where a topic is read in the course's books — the same pages Study opens, corrections included. */
export { locateForTopic as topicReading };
