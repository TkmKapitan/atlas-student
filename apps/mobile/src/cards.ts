/**
 * Flashcards on the phone, with or without the desk.
 *
 * At home the desk hands over a pack: every card due in the next few days and a few days' new ones,
 * their pictures inside them. Reviews are made against the pack — scheduled here with the same
 * kernel code the desk uses, so a card answered "Again" on the bus is back in a minute on the bus —
 * and queued; at home they go to the desk in the order they were made, each with the moment it was
 * made and a reference that makes a resend count once, and a fresh pack comes back.
 *
 * Kept under its own key, apart from the rest of the phone's state: a pack with pictures is a few
 * megabytes, and if the store refuses it, the pack is kept without its pictures rather than the
 * whole phone losing its day.
 */

import { scheduleCard, previewCard, type CardStep } from '@atlas/kernel/cards';
/** The scheduler's own idea of a card, taken from the kernel rather than a package the phone does not carry. */
type SraItemState = Parameters<typeof scheduleCard>[0];
import { deskGet, deskPost } from './link.ts';
import { newRef } from './store.ts';
import { t } from '../../desktop/src/i18n.ts';

export interface PhoneCard {
  readonly id: string;
  readonly front: string;
  readonly back: string;
  readonly courseLabel: string | null;
  readonly nodeLabel: string | null;
  readonly state: string;
  readonly stability: number;
  readonly difficulty: number;
  readonly reps: number;
  readonly lapses: number;
  readonly dueAt: string | null;
  readonly lastReviewedAt: string | null;
  readonly intervalDays: number;
  /** Regions of the back's first picture covered on the front, as fractions of its size. */
  readonly masks?: readonly { x: number; y: number; w: number; h: number }[];
}

export interface QueuedReview {
  readonly clientRef: string;
  readonly cardId: string;
  readonly rating: 'again' | 'hard' | 'good' | 'easy';
  readonly reviewedAt: string;
  readonly answerMs: number;
}

interface CardStore {
  cards: PhoneCard[];
  fetchedAt: string | null;
  newPerDay: number;
  queue: QueuedReview[];
  /** New cards first seen here, by day, for the daily allowance. */
  newSeen: Record<string, number>;
  /** Cards deleted here, waiting to be deleted at the desk too. */
  deleted: string[];
}

const KEY = 'atlas.phone.cards.v1';
const EMPTY: CardStore = { cards: [], fetchedAt: null, newPerDay: 20, queue: [], newSeen: {}, deleted: [] };

function read(): CardStore {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...EMPTY };
    const parsed = JSON.parse(raw) as Partial<CardStore>;
    return {
      cards: Array.isArray(parsed.cards) ? parsed.cards : [],
      fetchedAt: parsed.fetchedAt ?? null,
      newPerDay: typeof parsed.newPerDay === 'number' ? parsed.newPerDay : 20,
      queue: Array.isArray(parsed.queue) ? parsed.queue : [],
      newSeen: parsed.newSeen && typeof parsed.newSeen === 'object' ? parsed.newSeen : {},
      deleted: Array.isArray(parsed.deleted) ? parsed.deleted : [],
    };
  } catch {
    return { ...EMPTY };
  }
}

let state = read();
const listeners = new Set<() => void>();

const IMAGE = /!\[[^\]\n]*\]\(data:image\/png;base64,[A-Za-z0-9+/=]+\)/g;

// --- pictures: kept in IndexedDB, not in localStorage -----------------------------------------------
//
// A trip's pack carries every picture card's picture, inlined; together they can pass what the
// WebView's localStorage holds, and the pack would then be saved without them. So the list saved
// there carries a short mark ("atlas-pic:<key>") and the picture itself goes to IndexedDB; on start
// the marks are turned back into pictures in memory.

const PIC_DB = 'atlas-pics';
const PIC_STORE = 'pics';
const PIC_MARK = /atlas-pic:([0-9a-z]+)/g;
const INLINE = /data:image\/png;base64,[A-Za-z0-9+/=]+/g;

/** A short, stable name for a picture (FNV-1a over its text, with its length). */
function picKey(dataUrl: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < dataUrl.length; i++) {
    h ^= dataUrl.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36) + dataUrl.length.toString(36);
}

function openPics(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(PIC_DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(PIC_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('storage refused'));
  });
}

/** The card list with its pictures swapped for marks, and the pictures by mark. */
function splitPictures(cards: readonly PhoneCard[]): { cards: PhoneCard[]; pics: Map<string, string> } {
  const pics = new Map<string, string>();
  const slim = cards.map((c) => {
    if (!c.back.includes('data:image/png;base64,')) return c;
    return {
      ...c,
      back: c.back.replace(INLINE, (url) => {
        const key = picKey(url);
        pics.set(key, url);
        return `atlas-pic:${key}`;
      }),
    };
  });
  return { cards: slim, pics };
}

/** Keeps the pictures in IndexedDB and lets go of the ones no card uses any more. */
async function storePictures(pics: Map<string, string>, keep: ReadonlySet<string>): Promise<void> {
  try {
    const db = await openPics();
    const tx = db.transaction(PIC_STORE, 'readwrite');
    const store = tx.objectStore(PIC_STORE);
    for (const [key, url] of pics) store.put(url, key);
    const keys = await new Promise<IDBValidKey[]>((resolve) => {
      const r = store.getAllKeys();
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => resolve([]);
    });
    for (const k of keys) if (!pics.has(String(k)) && !keep.has(String(k))) store.delete(k);
  } catch {
    /* the pictures show at home */
  }
}

/** On start: the marks in the saved list become the pictures again. */
async function restorePictures(): Promise<void> {
  const keys = new Set<string>();
  for (const c of state.cards) for (const m of c.back.matchAll(PIC_MARK)) keys.add(m[1]!);
  if (keys.size === 0) return;
  try {
    const db = await openPics();
    const store = db.transaction(PIC_STORE).objectStore(PIC_STORE);
    const found = new Map<string, string>();
    await Promise.all(
      [...keys].map(
        (k) =>
          new Promise<void>((resolve) => {
            const r = store.get(k);
            r.onsuccess = () => {
              if (typeof r.result === 'string') found.set(k, r.result);
              resolve();
            };
            r.onerror = () => resolve();
          }),
      ),
    );
    // A picture the store lost shows as a note, never as the mark's raw text.
    const WHOLE = /!\[[^\]\n]*\]\(atlas-pic:([0-9a-z]+)\)/g;
    state = {
      ...state,
      cards: state.cards.map((c) =>
        c.back.includes('atlas-pic:')
          ? { ...c, back: c.back.replace(WHOLE, (m, k: string) => { const url = found.get(k); return url ? m.replace(`atlas-pic:${k}`, url) : '*(picture — at the desk)*'; }) }
          : c,
      ),
    };
    listeners.forEach((l) => l());
  } catch {
    /* the pictures show at home */
  }
}

void restorePictures();

function commit(next: CardStore): void {
  state = next;
  const { cards: slimCards, pics } = splitPictures(next.cards);
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...next, cards: slimCards }));
    // Every picture a card still names stays, including ones not yet turned back from their mark.
    const keep = new Set<string>();
    for (const c of slimCards) for (const m of c.back.matchAll(PIC_MARK)) keep.add(m[1]!);
    void storePictures(pics, keep);
  } catch {
    // Too big for the phone's store: keep the cards, drop their pictures (they show at home).
    const slim = { ...next, cards: next.cards.map((c) => ({ ...c, back: c.back.replace(IMAGE, '*(picture — at the desk)*') })) };
    try {
      localStorage.setItem(KEY, JSON.stringify(slim));
      state = slim;
    } catch {
      // Nothing more can be done; the reviews still live in memory until the app closes.
    }
  }
  listeners.forEach((l) => l());
}

export const cardStore = {
  get: (): CardStore => state,
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

const today = (): string => new Date().toLocaleDateString('en-CA');

const asItem = (c: PhoneCard): SraItemState =>
  ({
    stability: c.stability,
    difficulty: c.difficulty,
    reps: c.reps,
    lapses: c.lapses,
    state: c.state as SraItemState['state'],
    dueAt: c.dueAt,
    lastReviewedAt: c.lastReviewedAt,
    intervalDays: c.intervalDays,
  }) as SraItemState;

/** What to review now: cards whose time has come (learning ones first), then new ones up to the day's allowance. */
export function dueNow(): PhoneCard[] {
  const now = Date.now();
  const due = state.cards
    .filter((c) => c.state !== 'new' && c.state !== 'suspended' && c.dueAt !== null && Date.parse(c.dueAt) <= now)
    .sort((a, b) => Number(a.state === 'review') - Number(b.state === 'review') || Date.parse(a.dueAt ?? '') - Date.parse(b.dueAt ?? ''));
  const left = Math.max(0, state.newPerDay - (state.newSeen[today()] ?? 0));
  const fresh = state.cards.filter((c) => c.state === 'new').slice(0, left);
  return [...due, ...fresh];
}

/** The soonest a learning card comes back, when nothing is due now. */
export function nextDue(): number | null {
  const soon = state.cards
    .filter((c) => c.state === 'learning' || c.state === 'relearning')
    .map((c) => Date.parse(c.dueAt ?? ''))
    .filter((t) => Number.isFinite(t) && t > Date.now());
  return soon.length > 0 ? Math.min(...soon) : null;
}

export function preview(card: PhoneCard): Record<'again' | 'hard' | 'good' | 'easy', string> {
  return previewCard(asItem(card), new Date().toISOString() as never);
}

/** An answer: scheduled here at once, queued for the desk. */
export function answer(card: PhoneCard, rating: QueuedReview['rating'], answerMs: number): CardStep {
  const at = new Date().toISOString();
  const step = scheduleCard(asItem(card), rating, at as never);
  const next = step.next;
  const updated: PhoneCard = {
    ...card,
    state: next.state,
    stability: next.stability,
    difficulty: next.difficulty,
    reps: next.reps,
    lapses: next.lapses,
    dueAt: next.dueAt,
    lastReviewedAt: next.lastReviewedAt,
    intervalDays: next.intervalDays,
  };
  const day = today();
  const clientRef = newRef();
  last = { before: card, clientRef };
  commit({
    ...state,
    cards: state.cards.map((c) => (c.id === card.id ? updated : c)),
    queue: [...state.queue, { clientRef, cardId: card.id, rating, reviewedAt: at, answerMs }].slice(-2000),
    newSeen: card.state === 'new' ? { [day]: (state.newSeen[day] ?? 0) + 1 } : state.newSeen,
  });
  return step;
}

/** The last answer made here, for as long as it has not gone to the desk. */
let last: { before: PhoneCard; clientRef: string } | null = null;

export const canUndo = (): boolean => last !== null && state.queue.some((q) => q.clientRef === last!.clientRef);

/** Take the last answer back: the card as it was, and the answer out of the queue. */
export function undo(): boolean {
  if (!canUndo() || !last) return false;
  const { before, clientRef } = last;
  last = null;
  const day = today();
  commit({
    ...state,
    cards: state.cards.map((c) => (c.id === before.id ? before : c)),
    queue: state.queue.filter((q) => q.clientRef !== clientRef),
    newSeen: before.state === 'new' ? { [day]: Math.max(0, (state.newSeen[day] ?? 0) - 1) } : state.newSeen,
  });
  return true;
}

/** How many cards fall due on each of the next four days (today takes what is overdue). */
export function forecast(): { label: string; due: number }[] {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const days = [0, 1, 2, 3].map((i) => ({
    label: i === 0 ? 'today' : i === 1 ? 'tomorrow' : new Date(start.getTime() + i * 86_400_000).toLocaleDateString('en-GB', { weekday: 'short' }),
    end: start.getTime() + (i + 1) * 86_400_000,
    due: 0,
  }));
  for (const c of state.cards) {
    if (c.state === 'new' || c.state === 'suspended' || !c.dueAt) continue;
    const at = Date.parse(c.dueAt);
    const slot = days.find((d) => at < d.end);
    if (slot) slot.due++;
  }
  return days.map(({ label, due }) => ({ label, due }));
}

/**
 * A card's words changed here. It needs the desk (the change is the desk's to keep); on success
 * the pack's copy changes too. A back with a picture in it keeps its back: the picture is changed
 * at the desk, and the pack's copy of it is inlined, not what the card stores.
 */
export async function editCard(cardId: string, front: string, back: string | null): Promise<{ ok: boolean; message: string }> {
  const result = await deskPost('/api/mobile/cards/edit', { cardId, front, ...(back !== null ? { back } : {}) });
  if (!result.ok) return { ok: false, message: result.message };
  commit({
    ...state,
    cards: state.cards.map((c) => (c.id === cardId ? { ...c, front, ...(back !== null ? { back } : {}) } : c)),
  });
  return { ok: true, message: 'Saved on the desk.' };
}

/**
 * A card taken out of the deck here: gone from the phone at once (and its answers still waiting
 * with it), deleted at the desk when it is reached — to the desk's trash, where it can be restored.
 */
export function deleteCard(cardId: string): void {
  commit({
    ...state,
    cards: state.cards.filter((c) => c.id !== cardId),
    queue: state.queue.filter((q) => q.cardId !== cardId),
    deleted: [...state.deleted.filter((d) => d !== cardId), cardId],
  });
  void flushDeletes();
}

async function flushDeletes(): Promise<boolean> {
  for (const cardId of [...state.deleted]) {
    const result = await deskPost('/api/mobile/cards/delete', { cardId });
    if (!result.ok && !/not found|no such|invalid id/.test(result.message)) return false;
    commit({ ...state, deleted: state.deleted.filter((d) => d !== cardId) });
  }
  return true;
}

/** Answers the phone's background job already handed to the desk: out of the queue. */
export function settleReviews(sent: ReadonlySet<string>): void {
  const gone = state.deleted.filter((id) => sent.has(`delete:${id}`));
  if (!state.queue.some((q) => sent.has(q.clientRef)) && gone.length === 0) return;
  commit({ ...state, queue: state.queue.filter((q) => !sent.has(q.clientRef)), deleted: state.deleted.filter((id) => !gone.includes(id)) });
}

/**
 * A pack the background job fetched while the app was closed. Taken only when nothing answered
 * here is still waiting — the desk's pack does not know about those yet — and only when newer.
 */
export function adoptPack(pack: { cards: PhoneCard[]; generatedAt: string; newPerDay: number }, at: number): void {
  if (state.queue.length > 0 || state.deleted.length > 0 || !Array.isArray(pack.cards)) return;
  if (at <= (Date.parse(state.fetchedAt ?? '') || 0)) return;
  commit({ ...state, cards: pack.cards, fetchedAt: new Date(at).toISOString(), newPerDay: pack.newPerDay ?? state.newPerDay });
}

/** Answers made here go to the desk, in order; then the desk's pack replaces this one. */
export async function syncCards(): Promise<{ ok: boolean; message: string }> {
  if (!(await flushDeletes())) return { ok: false, message: t('m_cards.awayDeletesWait') };
  let sent = 0;
  for (const review of [...state.queue]) {
    const result = await deskPost('/api/mobile/cards/review', review);
    // Sent, or refused for good (the card was deleted at the desk): either way it leaves the queue.
    if (!result.ok && !/no such card|suspended|not an answer/.test(result.message)) {
      return { ok: false, message: result.message };
    }
    sent++;
    commit({ ...state, queue: state.queue.filter((q) => q.clientRef !== review.clientRef) });
  }
  const pack = await deskGet<{ cards: PhoneCard[]; generatedAt: string; newPerDay: number }>('/api/mobile/cards/pack');
  if (!pack.ok || !pack.value) return { ok: false, message: pack.message };
  const deleted = new Set(state.deleted);
  commit({ ...state, cards: pack.value.cards.filter((c) => !deleted.has(c.id)), fetchedAt: pack.value.generatedAt, newPerDay: pack.value.newPerDay });
  return { ok: true, message: `${sent} answer${sent === 1 ? '' : 's'} sent · ${pack.value.cards.length} cards on the phone` };
}
