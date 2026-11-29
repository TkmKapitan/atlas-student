/**
 * Practice on the phone, with or without the desk.
 *
 * At home the desk hands over what practice needs away from it: the open mistakes, a set per course
 * to work on paper, the topics worth a page from memory, and where each course stands on real
 * marks. Everything done here — a mistake's cause, an answer marked against its key, a page written
 * from memory, a mark that was just announced — is applied on the phone at once and queued; at home
 * the queue goes to the desk in the order it was made, each entry with a reference that makes a
 * resend count once.
 *
 * Kept under its own key, like the cards: the rest of the phone's state does not grow with it.
 */

import { deskGet, deskPost, unreachable } from './link.ts';
import { newRef } from './store.ts';
import { t } from '../../desktop/src/i18n.ts';

export type Cause = 'strategy' | 'recall_failure' | 'calculation' | 'conceptual' | 'misread_question' | 'time_pressure' | 'careless';
export type Verdict = 'right' | 'partly' | 'wrong';

export interface PhoneMistake {
  attemptId: string;
  questionId: string;
  nodeId: string;
  topic: string;
  course: string | null;
  at: string;
  prompt: string;
  response: string | null;
  scorePct: number;
  note: string | null;
  answerKey: string | null;
  past: string | null;
  cause: Cause | null;
  /** Old enough that trying it again is a test, not a re-read. */
  retry: boolean;
}

export interface SetQuestion {
  id: string;
  prompt: string;
  answerKey: string;
  topic: string;
  past: string | null;
}

export interface PracticePack {
  generatedAt: string;
  mistakes: PhoneMistake[];
  open: number;
  byCause: Record<string, number>;
  sets: { courseId: string; label: string; questions: SetQuestion[] }[];
}

export interface RecallEntry {
  id: string;
  nodeId: string;
  topic: string;
  course: string | null;
  written: string;
  writtenAt: string;
  coveredPct: number | null;
  ideas: { idea: string; state: 'have' | 'partly' | 'missing' }[];
  wrong: string[];
  grounded: boolean;
  marked: boolean;
}

export interface RecallTopic {
  nodeId: string;
  title: string;
  course: string;
  weekNo: number | null;
  daysSince: number;
  lastCoveredPct: number | null;
}

export interface GradeLine {
  assessmentId: string;
  title: string;
  weightPct: number | null;
  points: number | null;
  maxPoints: number | null;
  pct: number | null;
}

export interface Standing {
  courseId: string;
  code: string | null;
  title: string;
  lines: GradeLine[];
  weightGraded: number;
  weightLeft: number;
  earned: number;
  averagePct: number | null;
  needs: { target: number; needPct: number | null; state: 'secured' | 'possible' | 'out_of_reach' | 'unknown' }[];
  note: string | null;
}

export type Queued =
  | { kind: 'mark'; clientRef: string; questionId: string; verdict: Verdict }
  | { kind: 'cause'; clientRef: string; attemptId: string; cause: Cause | null }
  | { kind: 'recall'; clientRef: string; nodeId: string; topic: string; written: string; writtenAt: string }
  | { kind: 'grade'; clientRef: string; assessmentId: string; points: number | null; maxPoints: number };

interface PracticeStore {
  pack: PracticePack | null;
  recall: { topics: RecallTopic[]; recent: RecallEntry[] } | null;
  grades: Standing[] | null;
  fetchedAt: string | null;
  queue: Queued[];
  /** Questions marked here since the pack came, so a set does not ask them twice. */
  marked: Record<string, Verdict>;
}

const KEY = 'atlas.phone.practice.v1';
const EMPTY: PracticeStore = { pack: null, recall: null, grades: null, fetchedAt: null, queue: [], marked: {} };

function read(): PracticeStore {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...EMPTY };
    const parsed = JSON.parse(raw) as Partial<PracticeStore>;
    return {
      pack: parsed.pack ?? null,
      recall: parsed.recall ?? null,
      grades: Array.isArray(parsed.grades) ? parsed.grades : null,
      fetchedAt: parsed.fetchedAt ?? null,
      queue: Array.isArray(parsed.queue) ? parsed.queue : [],
      marked: parsed.marked && typeof parsed.marked === 'object' ? parsed.marked : {},
    };
  } catch {
    return { ...EMPTY };
  }
}

let state = read();
const listeners = new Set<() => void>();

function commit(next: PracticeStore): void {
  state = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // The store is full: what was done still lives in memory until the app closes.
  }
  listeners.forEach((l) => l());
}

export const practiceStore = {
  get: (): PracticeStore => state,
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

const enqueue = (entry: Queued): void => commit({ ...state, queue: [...state.queue, entry].slice(-500) });

/** Why a mistake happened — the student's call. Shown at once; told to the desk when home. */
export function tagCause(attemptId: string, cause: Cause | null): void {
  const pack = state.pack;
  if (pack) {
    commit({ ...state, pack: { ...pack, mistakes: pack.mistakes.map((m) => (m.attemptId === attemptId ? { ...m, cause } : m)) } });
  }
  // A later choice for the same answer replaces an earlier one still waiting.
  commit({ ...state, queue: state.queue.filter((q) => !(q.kind === 'cause' && q.attemptId === attemptId)) });
  enqueue({ kind: 'cause', clientRef: newRef(), attemptId, cause });
  void syncPractice(false);
}

/** A question worked on paper and marked against its answer. */
export function markOwn(questionId: string, verdict: Verdict): void {
  commit({ ...state, marked: { ...state.marked, [questionId]: verdict } });
  enqueue({ kind: 'mark', clientRef: newRef(), questionId, verdict });
  void syncPractice(false);
}

/** A page written from memory: kept here, read against the pages when the desk has it. */
export function keepRecall(topic: RecallTopic, written: string): void {
  const recall = state.recall;
  if (recall) commit({ ...state, recall: { ...recall, topics: recall.topics.filter((t) => t.nodeId !== topic.nodeId) } });
  enqueue({ kind: 'recall', clientRef: newRef(), nodeId: topic.nodeId, topic: topic.title, written, writtenAt: new Date().toISOString() });
  void syncPractice(true);
}

/** A mark that was just announced (or, with no points, taken away). */
export function enterGrade(assessmentId: string, points: number | null, maxPoints: number): void {
  if (state.grades) {
    commit({
      ...state,
      grades: state.grades.map((c) => ({
        ...c,
        lines: c.lines.map((l) =>
          l.assessmentId === assessmentId
            ? { ...l, points, maxPoints: points === null ? null : maxPoints, pct: points === null ? null : Math.round((points / maxPoints) * 1000) / 10 }
            : l,
        ),
      })),
    });
  }
  commit({ ...state, queue: state.queue.filter((q) => !(q.kind === 'grade' && q.assessmentId === assessmentId)) });
  enqueue({ kind: 'grade', clientRef: newRef(), assessmentId, points, maxPoints });
  void syncPractice(true);
}

/** What the phone's background job already handed to the desk: out of the queue. */
export function settlePractice(sent: ReadonlySet<string>): void {
  if (!state.queue.some((q) => sent.has(q.clientRef))) return;
  commit({ ...state, queue: state.queue.filter((q) => !sent.has(q.clientRef)) });
}

/** What the background job fetched while the app was closed, taken when newer and nothing here waits. */
export function adoptPractice(
  fresh: { pack: PracticePack | null; recall: PracticeStore['recall']; grades: Standing[] | null },
  at: number,
): void {
  if (state.queue.length > 0) return;
  if (at <= (Date.parse(state.fetchedAt ?? '') || 0)) return;
  commit({
    ...state,
    pack: fresh.pack ?? state.pack,
    recall: fresh.recall ?? state.recall,
    grades: fresh.grades ?? state.grades,
    fetchedAt: new Date(at).toISOString(),
    marked: {},
  });
}

/** Refusals that sending again will not change: the thing is gone, or was never valid. */
const FOR_GOOD = /no such|no longer|not a cause|a page needs|a mark is|a question and|invalid id|the topic is gone/;

let running: Promise<{ ok: boolean; message: string }> | null = null;

/**
 * What was done here goes to the desk, in order; then (with `refresh`) the desk's view replaces the
 * phone's. Quiet when the desk is out of reach: the queue waits.
 */
export function syncPractice(refresh = true): Promise<{ ok: boolean; message: string }> {
  if (running) return running;
  running = (async () => {
    let sent = 0;
    for (const entry of [...state.queue]) {
      const result =
        entry.kind === 'mark'
          ? await deskPost('/api/mobile/practice/self-mark', { questionId: entry.questionId, verdict: entry.verdict, clientRef: entry.clientRef })
          : entry.kind === 'cause'
            ? await deskPost('/api/mobile/practice/cause', { attemptId: entry.attemptId, cause: entry.cause })
            : entry.kind === 'recall'
              ? await deskPost('/api/mobile/recall', { nodeId: entry.nodeId, written: entry.written, writtenAt: entry.writtenAt, clientRef: entry.clientRef })
              : await deskPost(`/api/mobile/grades/${entry.assessmentId}`, entry.points === null ? { clear: true } : { points: entry.points, maxPoints: entry.maxPoints });
      if (!result.ok && !FOR_GOOD.test(result.message)) {
        return { ok: false, message: unreachable(result.message) ? t('m_practice.awayWorkWaits') : result.message };
      }
      sent++;
      commit({ ...state, queue: state.queue.filter((q) => q.clientRef !== entry.clientRef) });
    }
    if (!refresh) return { ok: true, message: `${sent} sent` };

    const [pack, recall, grades] = await Promise.all([
      deskGet<PracticePack>('/api/mobile/practice'),
      deskGet<{ topics: RecallTopic[]; recent: RecallEntry[] }>('/api/mobile/recall'),
      deskGet<{ courses: Standing[] }>('/api/mobile/grades'),
    ]);
    if (!pack.ok || !pack.value) {
      return { ok: false, message: unreachable(pack.message) ? t('m_practice.awayShowingLast') : pack.message };
    }
    commit({
      ...state,
      pack: pack.value,
      recall: recall.ok && recall.value ? recall.value : state.recall,
      grades: grades.ok && grades.value ? grades.value.courses : state.grades,
      fetchedAt: new Date().toISOString(),
      // The desk's set already leaves out what it has been told; only what still waits is kept.
      marked: Object.fromEntries(
        Object.entries(state.marked).filter(([id]) => state.queue.some((q) => q.kind === 'mark' && q.questionId === id)),
      ),
    });
    return { ok: true, message: `${sent} sent · up to date` };
  })().finally(() => {
    running = null;
  });
  return running;
}
