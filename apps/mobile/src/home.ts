/**
 * Going home by itself — the app's half.
 *
 * In the packaged app a small piece of native code (tools/phone-apk/android/HomeSync.java) wakes
 * when the phone joins home Wi-Fi and every quarter of an hour while it is on it, with the app
 * closed, and does what opening the app at home would do: hands the desk what was queued, and
 * fetches the day. This file keeps that native piece supplied and reads back what it did:
 *
 *   - it is told the desk's address and the token whenever they change;
 *   - every queue the app keeps (trips, notices read, lesson taps, drills, card answers, practice)
 *     is mirrored to it as one ordered outbox, each entry with the reference that makes a resend
 *     count once on the desk;
 *   - when the app opens or comes back to the front, what the native job sent is dropped from the
 *     app's own queues, and what it fetched is shown at once if it is newer than what the app has.
 *
 * In a browser (the desk's /mobile/ page) there is no native piece and all of this does nothing.
 */

import { biteStore, settleBites } from './bites.ts';
import { phone } from './store.ts';
import { toReport } from './link.ts';
import { cardStore, settleReviews, adoptPack } from './cards.ts';
import { practiceStore, settlePractice, adoptPractice } from './practice.ts';

interface OutboxItem {
  ref: string;
  path: string;
  body: string;
}

interface Snapshot {
  at: number;
  json: string;
}

interface HomeSyncPlugin {
  configure(options: { url: string | null; token: string | null }): Promise<void>;
  setOutbox(options: { items: OutboxItem[] }): Promise<void>;
  state(options?: { withData?: boolean }): Promise<{ sent: string[]; snapshots: Record<string, Snapshot>; lastLine: string | null; lastLineAt: number }>;
  ack(options: { refs: string[] }): Promise<void>;
  runNow(): Promise<{ line: string }>;
}

function plugin(): HomeSyncPlugin | null {
  const g = globalThis as { Capacitor?: { isNativePlatform?: () => boolean; Plugins?: { HomeSync?: HomeSyncPlugin } }; AtlasHomeSync?: HomeSyncPlugin };
  if (!g.Capacitor?.isNativePlatform?.()) return null;
  return g.AtlasHomeSync ?? g.Capacitor.Plugins?.HomeSync ?? null;
}

export const homeSyncAvailable = (): boolean => plugin() !== null;

/** Everything waiting for the desk, in the order the app itself would send it. */
function outbox(): OutboxItem[] {
  const p = phone.get();
  const items: OutboxItem[] = [];
  for (const trip of p.queue) items.push({ ref: trip.clientRef, path: '/api/mobile/reports', body: JSON.stringify({ reports: [toReport(trip)] }) });
  for (const id of p.readQueue) items.push({ ref: `read:${id}`, path: '/api/mobile/notifications/read', body: JSON.stringify({ ids: [id] }) });
  for (const v of p.lessonQueue) items.push({ ref: `lesson:${v.videoId}|${v.topicId}|${v.verdict}`, path: '/api/mobile/lessons/verdict', body: JSON.stringify(v) });
  for (const d of p.drillQueue) items.push({ ref: `drill:${d.seed}`, path: '/api/mobile/reflex/record', body: JSON.stringify(d) });
  for (const b of biteStore.get().queue) items.push({ ref: b.clientRef, path: '/api/mobile/bites/answer', body: JSON.stringify(b) });
  for (const l of biteStore.get().lessons) items.push({ ref: l.clientRef, path: '/api/mobile/paths/done', body: JSON.stringify(l) });
  for (const id of cardStore.get().deleted) items.push({ ref: `delete:${id}`, path: '/api/mobile/cards/delete', body: JSON.stringify({ cardId: id }) });
  for (const r of cardStore.get().queue) items.push({ ref: r.clientRef, path: '/api/mobile/cards/review', body: JSON.stringify(r) });
  for (const q of practiceStore.get().queue) {
    if (q.kind === 'mark') items.push({ ref: q.clientRef, path: '/api/mobile/practice/self-mark', body: JSON.stringify({ questionId: q.questionId, verdict: q.verdict, clientRef: q.clientRef }) });
    else if (q.kind === 'cause') items.push({ ref: q.clientRef, path: '/api/mobile/practice/cause', body: JSON.stringify({ attemptId: q.attemptId, cause: q.cause }) });
    else if (q.kind === 'recall') items.push({ ref: q.clientRef, path: '/api/mobile/recall', body: JSON.stringify({ nodeId: q.nodeId, written: q.written, writtenAt: q.writtenAt, clientRef: q.clientRef }) });
    else items.push({ ref: q.clientRef, path: `/api/mobile/grades/${q.assessmentId}`, body: JSON.stringify(q.points === null ? { clear: true } : { points: q.points, maxPoints: q.maxPoints }) });
  }
  return items;
}

let mirrorTimer: ReturnType<typeof setTimeout> | null = null;
let lastMirror = '';
let lastDesk = '';

function mirrorSoon(): void {
  if (mirrorTimer) clearTimeout(mirrorTimer);
  mirrorTimer = setTimeout(() => void mirror(), 400);
}

async function mirror(): Promise<void> {
  const native = plugin();
  if (!native) return;
  const desk = phone.get().desk;
  const deskKey = desk ? `${desk.url}|${desk.token}` : '';
  if (deskKey !== lastDesk) {
    lastDesk = deskKey;
    await native.configure({ url: desk?.url ?? null, token: desk?.token ?? null }).catch(() => undefined);
  }
  const items = outbox();
  const text = JSON.stringify(items);
  if (text === lastMirror) return;
  lastMirror = text;
  await native.setOutbox({ items }).catch(() => undefined);
}

/**
 * What the native job did while the app was closed: drop what it sent from the queues here, and
 * show what it fetched when it is newer than what the app holds. Returns the job's last line.
 */
export async function catchUp(): Promise<string | null> {
  const native = plugin();
  if (!native) return null;
  let state;
  try {
    state = await native.state({ withData: true });
  } catch {
    return null;
  }

  const sent = new Set(state.sent);
  if (sent.size > 0) {
    const p = phone.get();
    phone.settle(p.queue.filter((t) => sent.has(t.clientRef)).map((t) => t.clientRef));
    phone.settleNotices(p.readQueue.filter((id) => sent.has(`read:${id}`)));
    phone.settleLessonVerdicts(p.lessonQueue.filter((v) => sent.has(`lesson:${v.videoId}|${v.topicId}|${v.verdict}`)));
    phone.settleDrills(p.drillQueue.filter((d) => sent.has(`drill:${d.seed}`)).map((d) => d.seed));
    settleReviews(sent);
    settlePractice(sent);
    settleBites(sent);
    await native.ack({ refs: [...sent] }).catch(() => undefined);
  }

  const snap = state.snapshots;
  const parse = <T>(s: Snapshot | undefined): T | null => {
    if (!s) return null;
    try {
      return JSON.parse(s.json) as T;
    } catch {
      return null;
    }
  };
  const fetchedAt = Date.parse(phone.get().fetchedAt ?? '') || 0;
  const bundle = parse<Parameters<typeof phone.setBundle>[0]>(snap.bundle);
  if (bundle && snap.bundle && snap.bundle.at > fetchedAt) phone.setBundle(bundle, new Date(snap.bundle.at).toISOString());

  const pack = parse<Parameters<typeof adoptPack>[0]>(snap.cards);
  if (pack && snap.cards) adoptPack(pack, snap.cards.at);

  const practiceAt = Math.max(snap.practice?.at ?? 0, snap.recall?.at ?? 0, snap.grades?.at ?? 0);
  if (practiceAt > 0) {
    adoptPractice(
      {
        pack: parse(snap.practice),
        recall: parse(snap.recall),
        grades: parse<{ courses: unknown[] }>(snap.grades)?.courses ?? null,
      } as Parameters<typeof adoptPractice>[0],
      practiceAt,
    );
  }

  mirrorSoon();
  return state.lastLine;
}

/** Ask the native job to go home now and wait for it — the Desk screen's button. */
export async function goHomeNow(): Promise<string | null> {
  const native = plugin();
  if (!native) return null;
  await mirror();
  try {
    const { line } = await native.runNow();
    await catchUp();
    return line;
  } catch {
    return null;
  }
}

/** Keep the native piece supplied for as long as the app runs. Returns the undo. */
export function keepHomeSyncSupplied(): () => void {
  if (!plugin()) return () => undefined;
  const offs = [phone.subscribe(mirrorSoon), cardStore.subscribe(mirrorSoon), practiceStore.subscribe(mirrorSoon), biteStore.subscribe(mirrorSoon)];
  const back = () => {
    if (document.visibilityState === 'visible') void catchUp();
  };
  document.addEventListener('visibilitychange', back);
  void catchUp();
  return () => {
    offs.forEach((off) => off());
    document.removeEventListener('visibilitychange', back);
  };
}
