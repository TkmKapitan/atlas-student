/**
 * What the phone knows when it cannot ask.
 *
 * Everything here is written on the assumption that the desk is unreachable, because at the
 * moment this application is useful — early in the morning, walking to the stop — it usually is. The
 * day's plan is stored the moment it arrives, the trips are queued the moment they are logged,
 * and nothing on screen waits for a network.
 *
 * Local storage rather than a database: a day's plan and a handful of queued trips are a few
 * kilobytes, it survives the app being killed, and it is synchronous — which means the first
 * paint already has the plan in it instead of a spinner where the departure time should be.
 */

import type { Found, SweepCourse } from '@atlas/kernel/discover';

export interface PairedDesk {
  /** Where the desk answers, e.g. `http://192.168.1.50:4317`. */
  readonly url: string;
  readonly token: string;
  readonly deviceName: string;
  readonly pairedAt: string;
}

export interface Bundle {
  generatedAt: string;
  date: string;
  timeZone: string;
  alarms: {
    id: string;
    title: string;
    targetAt: string;
    wakeAt: string;
    departAt: string;
    travelMinutes: number;
    marginMinutes: number;
    freshness: string;
    why: string;
  }[];
  journey: {
    date: string;
    arriveBy: string;
    leaveAt: string;
    transfer: { stopId: string; label: string; walkMinutes: number } | null;
    steps: string[];
    note: string;
  } | null;
  journeyNote: string | null;
  stops: { externalId: string; name: string; role: string; towards?: 'campus' | 'home' | 'both' | null; lines?: string[] }[];
  mission: { headline: string; minutes: number; tasks: { id: string; title: string; minutes: number; done: boolean }[] } | null;
  commute: { summary: string; typicalMinutes: number | null } | null;
  notes: { id: string; title: string; body: string; tags: string[]; updatedAt: string }[];
  /** What the desk decided to say. Unread only, and only the ones meant for a phone. */
  notices: { id: string; kind?: string; title: string; body: string | null; severity: string; at: string }[];
  /** The reminders of the hours ahead (classes, exams, events), for the phone to ring by itself. */
  upcoming?: { key: string; kind: 'class' | 'exam' | 'event'; title: string; at: string; startsAt: string }[];
  /** What to do now and where each course stands. Absent in a bundle kept from an older desk. */
  runway?: {
    steps: { kind: string; title: string; detail: string; course: string | null }[];
    courses: {
      code: string;
      title: string;
      weeks: { weekNo: number; state: string }[];
      learned: number;
      taught: number;
      minutesNeeded: number;
      minutesPerDay: number | null;
      nextExam: { title: string; at: string; daysAway: number } | null;
    }[];
    cards: { due: number; fresh: number };
    today: { cards: number; answers: number; readings: number; recalls: number };
    streakDays: number;
    undated: number;
    daysOfWork: number | null;
  };
  /** The day's quests and the boss. Absent in a bundle kept from an older desk. */
  quests?: {
    date: string;
    quests: { id: string; kind: string; title: string; detail: string | null; target: number; progress: number; done: boolean; xp: number }[];
    done: number;
    total: number;
    xpToday: number;
    chest: { xp: number; opened: boolean };
    streakDays: number;
    boss: { course: string; title: string; daysAway: number; hp: number; maxHp: number; minutesPerDay: number | null } | null;
  };
}

/** A trip the student logged, waiting to be told to the desk. */
export interface QueuedTrip {
  clientRef: string;
  travelledOn: string;
  direction: 'to_campus' | 'to_home';
  leftAtMinute: number;
  arrivedAtMinute: number;
  reachedStopMinute: number | null;
  boardedMinute: number | null;
  boardedStopId: string | null;
  boardedLine: string | null;
  transferStopId: string | null;
  alightedStopId: string | null;
  transfers: number;
  /** The second leg of a two-bus trip (all optional; older queued trips have none). */
  firstAlightMinute?: number | null;
  firstAlightStopId?: string | null;
  secondReachedMinute?: number | null;
  secondBoardedMinute?: number | null;
  secondBoardedStopId?: string | null;
  secondLine?: string | null;
  finalAlightMinute?: number | null;
  note: string | null;
  /** Recorded here so a queue that cannot be sent still tells the student what it is holding. */
  loggedAt: string;
}

/**
 * Whether the desk is within reach — the KDE-Connect-style "connected" light.
 *
 * `home` the desk answered just now; `away` it could not be reached (on mobile data, or another
 * Wi-Fi); `trouble` it answered but refused (not paired any more, or out of date).
 */
export interface LinkState {
  state: 'unknown' | 'home' | 'away' | 'trouble';
  at: string | null;
  message: string | null;
}

/** What Discover needs on the phone to look on its own: the desk's terms, and what it already has. */
export interface DiscoverPlan {
  courses: SweepCourse[];
  known: string[];
  at: string;
}

/** Something the phone found away from home, waiting to be handed to the desk. */
export interface PhoneFind extends Found {
  foundAt: string;
  /** Keep / Not this, decided on the phone. */
  decision?: 'saved' | 'hidden';
}

export interface DiscoverState {
  plan: DiscoverPlan | null;
  finds: PhoneFind[];
  /** Keep / Not this on the desk's own finds while it was out of reach, by the desk's id. */
  decisions: Record<string, 'saved' | 'hidden'>;
  lastLook: { at: string; line: string } | null;
}

/** A tap after a lesson video (Got it / Partly / Not), waiting for the desk. */
export interface QueuedLessonVerdict {
  videoId: string;
  topicId: string;
  courseId: string;
  verdict: 'got_it' | 'partly' | 'not';
}

/** A reflex drill done on the phone, waiting for the desk (which re-checks it from its seed). */
export interface QueuedDrill {
  skill: string;
  level: number;
  seed: number;
  reach: number;
  count: number;
  at: string;
  answers: { index: number; response: string; ms: number }[];
}

export interface Phone {
  desk: PairedDesk | null;
  link: LinkState;
  discover: DiscoverState;
  lessonQueue: QueuedLessonVerdict[];
  drillQueue: QueuedDrill[];
  bundle: Bundle | null;
  /** When the bundle was fetched, which is not the same as the day it describes. */
  fetchedAt: string | null;
  queue: QueuedTrip[];
  /** Last thing that happened when talking to the desk, shown as it is rather than swallowed. */
  lastSync: { at: string; ok: boolean; message: string } | null;
  /**
   * Notices dismissed here, not yet admitted to the desk.
   *
   * Kept apart from the bundle so that swiping one away on the bus takes effect at once and
   * survives the next fetch: the desk goes on sending a notice until it is told, and a prompt
   * that reappears after being dismissed is one the student stops reading.
   */
  readQueue: string[];
  /** The desk's screens as last fetched — calendar weeks, courses, Discover feeds — by key. */
  cache: Record<string, { at: string; data: unknown }>;
}

const KEY = 'atlas.phone.v1';
/** Finds held on the phone between visits home. Plenty for a week away; small for localStorage. */
const MAX_PHONE_FINDS = 200;
const findKey = (f: { provider: string; externalId: string }): string => `${f.provider}|${f.externalId}`;
const EMPTY_DISCOVER: DiscoverState = { plan: null, finds: [], decisions: {}, lastLook: null };
/** Enough weeks and feeds for a day away from home, small enough for localStorage. */
const MAX_CACHE_ENTRIES = 24;

const EMPTY: Phone = {
  desk: null,
  link: { state: 'unknown', at: null, message: null },
  discover: EMPTY_DISCOVER,
  lessonQueue: [],
  drillQueue: [],
  bundle: null,
  fetchedAt: null,
  queue: [],
  lastSync: null,
  readQueue: [],
  cache: {},
};

function read(): Phone {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...EMPTY };
    const parsed = JSON.parse(raw) as Partial<Phone>;
    const discover = parsed.discover;
    return {
      desk: parsed.desk ?? null,
      link: { state: 'unknown', at: null, message: null },
      lessonQueue: Array.isArray(parsed.lessonQueue) ? parsed.lessonQueue : [],
      drillQueue: Array.isArray(parsed.drillQueue) ? parsed.drillQueue : [],
      discover: {
        plan: discover?.plan ?? null,
        finds: Array.isArray(discover?.finds) ? discover.finds : [],
        decisions: discover?.decisions && typeof discover.decisions === 'object' ? discover.decisions : {},
        lastLook: discover?.lastLook ?? null,
      },
      bundle: parsed.bundle ?? null,
      fetchedAt: parsed.fetchedAt ?? null,
      queue: Array.isArray(parsed.queue) ? parsed.queue : [],
      lastSync: parsed.lastSync ?? null,
      readQueue: Array.isArray(parsed.readQueue) ? parsed.readQueue : [],
      cache: parsed.cache && typeof parsed.cache === 'object' ? parsed.cache : {},
    };
  } catch {
    // A corrupt store must not brick the application. Starting empty costs a re-pair; refusing
    // to start costs the morning.
    return { ...EMPTY };
  }
}

let state: Phone = read();
const listeners = new Set<() => void>();

function commit(next: Phone): void {
  state = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Out of space, or private browsing. The application keeps working from memory for this run
    // rather than throwing away what the student just typed.
  }
  for (const listener of listeners) listener();
}

export const phone = {
  get: (): Phone => state,

  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },

  setDesk(desk: PairedDesk | null): void {
    commit({ ...state, desk });
  },

  setBundle(bundle: Bundle, at: string): void {
    commit({ ...state, bundle, fetchedAt: at });
  },

  setCache(key: string, data: unknown): void {
    const entries = Object.entries({ ...state.cache, [key]: { at: new Date().toISOString(), data } })
      .sort((a, b) => b[1].at.localeCompare(a[1].at))
      .slice(0, MAX_CACHE_ENTRIES);
    commit({ ...state, cache: Object.fromEntries(entries) });
  },

  cached<T>(key: string): { at: string; data: T } | null {
    const hit = state.cache[key];
    return hit ? { at: hit.at, data: hit.data as T } : null;
  },

  noteSync(ok: boolean, message: string, at: string): void {
    commit({ ...state, lastSync: { at, ok, message } });
  },

  /** Queue a trip. Sending is a separate question, and often a later one. */
  queueTrip(trip: QueuedTrip): void {
    commit({ ...state, queue: [...state.queue, trip] });
  },

  /** Dismiss a notice now; the desk is told at the next opportunity. */
  dismissNotice(id: string): void {
    if (state.readQueue.includes(id)) return;
    commit({ ...state, readQueue: [...state.readQueue, id] });
  },

  /** The desk has been told, so the phone can stop holding the id. */
  settleNotices(ids: readonly string[]): void {
    const done = new Set(ids);
    commit({ ...state, readQueue: state.readQueue.filter((id) => !done.has(id)) });
  },

  /** Drop what the desk has accepted — and what it has refused, which retrying will not fix. */
  settle(refs: readonly string[]): void {
    const done = new Set(refs);
    commit({ ...state, queue: state.queue.filter((trip) => !done.has(trip.clientRef)) });
  },

  /** The connected light. Only commits a change, so a burst of answers does not repaint the app. */
  setLink(next: LinkState['state'], message: string | null = null): void {
    if (state.link.state === next && state.link.message === message) return;
    commit({ ...state, link: { state: next, at: new Date().toISOString(), message } });
  },

  setPlan(plan: DiscoverPlan): void {
    commit({ ...state, discover: { ...state.discover, plan } });
  },

  /** New finds from a look away from home; anything already held is left as it is. */
  addFinds(finds: readonly PhoneFind[], line: string): void {
    const held = new Set(state.discover.finds.map(findKey));
    const added = finds.filter((f) => !held.has(findKey(f)));
    const all = [...added, ...state.discover.finds].slice(0, MAX_PHONE_FINDS);
    commit({ ...state, discover: { ...state.discover, finds: all, lastLook: { at: new Date().toISOString(), line } } });
  },

  /** Keep / Not this on a find the phone found itself. */
  decidePhoneFind(key: string, decision: 'saved' | 'hidden'): void {
    const finds = state.discover.finds.map((f) => (findKey(f) === key ? { ...f, decision } : f));
    commit({ ...state, discover: { ...state.discover, finds } });
  },

  /** Keep / Not this on one of the desk's finds, to tell it when home. */
  decideDeskFind(id: string, decision: 'saved' | 'hidden'): void {
    commit({ ...state, discover: { ...state.discover, decisions: { ...state.discover.decisions, [id]: decision } } });
  },

  /** The desk has what was sent: drop it here. */
  settleDiscover(keys: readonly string[], ids: readonly string[]): void {
    const sentKeys = new Set(keys);
    const decisions = { ...state.discover.decisions };
    for (const id of ids) delete decisions[id];
    commit({
      ...state,
      discover: { ...state.discover, finds: state.discover.finds.filter((f) => !sentKeys.has(findKey(f))), decisions },
    });
  },

  /** One verdict per video and topic: a later tap replaces an earlier one. */
  queueLessonVerdict(entry: QueuedLessonVerdict): void {
    const rest = state.lessonQueue.filter((q) => !(q.videoId === entry.videoId && q.topicId === entry.topicId));
    commit({ ...state, lessonQueue: [...rest, entry].slice(-200) });
  },

  settleLessonVerdicts(sent: readonly QueuedLessonVerdict[]): void {
    const done = new Set(sent.map((q) => `${q.videoId}|${q.topicId}|${q.verdict}`));
    commit({ ...state, lessonQueue: state.lessonQueue.filter((q) => !done.has(`${q.videoId}|${q.topicId}|${q.verdict}`)) });
  },

  queueDrill(drill: QueuedDrill): void {
    commit({ ...state, drillQueue: [...state.drillQueue, drill].slice(-50) });
  },

  settleDrills(seeds: readonly number[]): void {
    const done = new Set(seeds);
    commit({ ...state, drillQueue: state.drillQueue.filter((d) => !done.has(d.seed)) });
  },

  forget(): void {
    commit({ ...EMPTY });
  },
};

export { findKey };

/** A reference the desk can recognise a repeat by. */
export function newRef(): string {
  const random = globalThis.crypto?.randomUUID?.();
  return random ?? `trip-${Date.now()}-${Math.floor(Math.random() * 1e9).toString(36)}`;
}
