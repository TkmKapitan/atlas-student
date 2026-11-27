/**
 * Bites on the phone, with or without the desk.
 *
 * The statements and the reflexes reached come from the desk and are kept (the desk screens'
 * cache); cards come from the phone's own deck; reflex items are made here from a seed. Every bite
 * answered goes into the run's record at once and into a queue for the desk, each with a reference
 * that makes a resend count once. Statements answered here are remembered so the same few are not
 * dealt again before the desk has heard.
 */

import { deskPost, unreachable } from './link.ts';

export interface QueuedBite {
  kind: 'card' | 'statement' | 'reflex' | 'recap';
  ref: string | null;
  nodeId: string | null;
  label: string;
  course: string | null;
  correct: boolean;
  ms: number;
  clientRef: string;
  answeredAt: string;
}

/** A lesson played to the end on the phone, waiting for the desk. */
export interface QueuedLesson {
  pathId: string;
  firstTry: number;
  asked: number;
  clientRef: string;
  finishedAt: string;
}

interface BiteStore {
  queue: QueuedBite[];
  lessons: QueuedLesson[];
  /** Best stars per lesson played here, so the path shows them before the desk has heard. */
  stars: Record<string, number>;
  /** Statement ids answered here, newest last: dealt after the rest. */
  seen: string[];
}

const KEY = 'atlas.phone.bites.v1';

function read(): BiteStore {
  try {
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<BiteStore>) : {};
    return {
      queue: Array.isArray(parsed.queue) ? parsed.queue : [],
      lessons: Array.isArray(parsed.lessons) ? parsed.lessons : [],
      stars: parsed.stars && typeof parsed.stars === 'object' ? parsed.stars : {},
      seen: Array.isArray(parsed.seen) ? parsed.seen : [],
    };
  } catch {
    return { queue: [], lessons: [], stars: {}, seen: [] };
  }
}

let state = read();
const listeners = new Set<() => void>();

function commit(next: BiteStore): void {
  state = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* full: kept in memory until the app closes */
  }
  listeners.forEach((l) => l());
}

export const biteStore = {
  get: (): BiteStore => state,
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

export function keepBite(bite: QueuedBite): void {
  const seen = bite.kind === 'statement' && bite.ref ? [...state.seen.filter((s) => s !== bite.ref), bite.ref].slice(-400) : state.seen;
  commit({ ...state, queue: [...state.queue, bite].slice(-600), seen });
  void syncBites();
}

/** A lesson finished here: its stars shown at once, the result kept for the desk. */
export function keepLessonDone(done: QueuedLesson, stars: number): void {
  commit({ ...state, lessons: [...state.lessons, done].slice(-200), stars: { ...state.stars, [done.pathId]: Math.max(state.stars[done.pathId] ?? 0, stars) } });
  void syncBites();
}

/** What the background job already handed over: out of the queue. */
export function settleBites(sent: ReadonlySet<string>): void {
  if (!state.queue.some((q) => sent.has(q.clientRef)) && !state.lessons.some((q) => sent.has(q.clientRef))) return;
  commit({ ...state, queue: state.queue.filter((q) => !sent.has(q.clientRef)), lessons: state.lessons.filter((q) => !sent.has(q.clientRef)) });
}

let running: Promise<{ ok: boolean; message: string }> | null = null;

/** The queue to the desk, in order. Quiet when the desk is out of reach. */
export function syncBites(): Promise<{ ok: boolean; message: string }> {
  if (running) return running;
  running = (async () => {
    for (const entry of [...state.queue]) {
      const result = await deskPost('/api/mobile/bites/answer', entry);
      if (!result.ok && !/not an answered bite/.test(result.message)) {
        return { ok: false, message: unreachable(result.message) ? 'Away from the desk — your bites wait on the phone.' : result.message };
      }
      commit({ ...state, queue: state.queue.filter((q) => q.clientRef !== entry.clientRef) });
    }
    for (const entry of [...state.lessons]) {
      const result = await deskPost('/api/mobile/paths/done', entry);
      if (!result.ok && !/not a finished lesson|no such lesson/.test(result.message)) {
        return { ok: false, message: unreachable(result.message) ? 'Away from the desk — your lessons wait on the phone.' : result.message };
      }
      commit({ ...state, lessons: state.lessons.filter((q) => q.clientRef !== entry.clientRef) });
    }
    return { ok: true, message: 'sent' };
  })().finally(() => {
    running = null;
  });
  return running;
}
