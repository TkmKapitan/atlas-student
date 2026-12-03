/**
 * What the phone studies with on its own, away from the desk.
 *
 * At home the desk packs the topics the class has reached, each with its own sources (lecturers'
 * names already taken out), and the name words per course so the phone can take them out of what
 * the student types too. The pack lives in the app's own storage (IndexedDB) and is refreshed at
 * most every few hours while the phone is home and has an AI key to use it with.
 *
 * A check taken away (written and marked by the phone's AI) waits here and goes to the desk the
 * next time the phone is home, where it counts like one taken there.
 */

import { fold } from '../../../packages/kernel/src/routing.ts';
import type { AwayPackView } from '../../desktop/src/api.ts';
import { deskGetLarge, deskPost } from './link.ts';
import { aiOnPhone } from './ai.ts';

const DB = 'atlas-away-pack';
const STORE = 'pack';
const PACK_ID = 'current';
const CHECKS_KEY = 'atlas.phone.away.checks.v1';
const MAX_CHECKS = 300;
/** A pack this young is not fetched again on every visit home. */
const FRESH_MS = 6 * 60 * 60 * 1000;

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('storage is not available'));
  });
}

async function inStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await database();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = run(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('storage failed'));
    });
  } finally {
    db.close();
  }
}

interface Kept {
  readonly fetchedAt: string;
  readonly pack: AwayPackView;
}

function wellFormed(pack: AwayPackView | null | undefined): pack is AwayPackView {
  return !!pack && Array.isArray(pack.topics) && typeof pack.scrub === 'object' && pack.scrub !== null;
}

/** The pack on this phone, or null when there is none yet. */
export async function awayPack(): Promise<{ pack: AwayPackView; fetchedAt: string } | null> {
  try {
    const kept = (await inStore('readonly', (s) => s.get(PACK_ID))) as Kept | undefined;
    return kept && wellFormed(kept.pack) ? { pack: kept.pack, fetchedAt: kept.fetchedAt } : null;
  } catch {
    return null;
  }
}

/**
 * At home: a fresh pack from the desk. Only when the phone has a key to study with — and not again
 * within a few hours unless asked (`force`). Without a key any pack kept here is dropped.
 */
export async function refreshAwayPack(force = false): Promise<boolean> {
  if (!aiOnPhone()) {
    await forgetAwayPack();
    return false;
  }
  if (!force) {
    const kept = await awayPack();
    if (kept && Date.now() - Date.parse(kept.fetchedAt) < FRESH_MS) return true;
  }
  const got = await deskGetLarge<AwayPackView>('/api/mobile/away/pack');
  const pack = got.value;
  if (!got.ok || !wellFormed(pack)) return false;
  try {
    await inStore('readwrite', (s) => s.put({ fetchedAt: new Date().toISOString(), pack } satisfies Kept, PACK_ID));
    return true;
  } catch {
    return false;
  }
}

export async function forgetAwayPack(): Promise<void> {
  try {
    await inStore('readwrite', (s) => s.delete(PACK_ID));
  } catch {
    // Nothing was kept.
  }
}

/**
 * Takes the lecturers' names out of what the student writes, as the desk does before anything goes
 * to a model (prediction.ts nameScrubber): "Volkan Hoca" becomes "the lecturer".
 */
export function scrubberFor(words: readonly string[] | undefined): (text: string) => string {
  const parts = new Set(words ?? []);
  if (parts.size === 0) return (text) => text;
  const MARK = '\u0000';
  const joined = new RegExp(`${MARK}(?:[\\s.,]+${MARK})*(?:\\s+(?:hoca|Hoca|HOCA)[a-zçğıöşü]*)?`, 'g');
  return (text) => text.replace(/[A-Za-zÇĞİÖŞÜçğıöşü]+/g, (word) => (parts.has(fold(word)) ? MARK : word)).replace(joined, 'the lecturer');
}

// --- checks taken away --------------------------------------------------------------------------

interface AwayCheck {
  nodeId: string;
  scorePct: number;
  questions: number;
  at: string;
}

function readChecks(): AwayCheck[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(CHECKS_KEY) ?? '[]') as unknown;
    return Array.isArray(parsed) ? (parsed as AwayCheck[]) : [];
  } catch {
    return [];
  }
}

function writeChecks(list: AwayCheck[]): void {
  try {
    localStorage.setItem(CHECKS_KEY, JSON.stringify(list.slice(-MAX_CHECKS)));
  } catch {
    // Full: this one check is lost, the rest still go.
  }
}

/** A check taken on the phone, to count at the desk the next time the phone is home. */
export function queueAwayCheck(nodeId: string, scorePct: number, questions: number): void {
  writeChecks([...readChecks(), { nodeId, scorePct: Math.min(100, Math.max(0, Math.round(scorePct))), questions, at: new Date().toISOString() }]);
}

export const awayChecksWaiting = (): number => readChecks().length;

/** At home: each check goes to the desk; one the desk cannot take (its topic is gone) is dropped. */
export async function flushAwayChecks(): Promise<void> {
  for (const check of readChecks()) {
    const sent = await deskPost<{ state: string }>('/api/mobile/away/check', check);
    if (!sent.ok && !/topic is gone|not a check taken/.test(sent.message)) return;
    writeChecks(readChecks().filter((c) => !(c.nodeId === check.nodeId && c.at === check.at)));
  }
}
