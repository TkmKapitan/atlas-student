/**
 * Staying connected, the way KDE Connect does: pair once, and from then on the phone and the desk
 * find each other on their own.
 *
 * Whenever the app opens, comes back to the front, the network changes, or every few minutes
 * while it is on screen, the phone quietly asks the desk "are you there?". If it is — the phone
 * is home — everything waiting is handed over in one go: trips logged, notices read, lesson taps, reflex drills,
 * and whatever Discover found or decided away from home; the day's plan and Discover's terms come
 * back. If it is not, the light says "away" and every screen shows what it last heard. Nothing to
 * press, nothing to pair again.
 *
 * What it cannot do is reach the desk from outside the home network: the desk listens only there,
 * on purpose. Discover is the exception that does not need it (see `discover.ts`).
 */

import { phone } from './store.ts';
import { deskPost, onMobileData, ping, sync } from './link.ts';
import { flushDiscover } from './discover.ts';
import { syncCards } from './cards.ts';
import { syncPractice } from './practice.ts';
import { sendKept } from './outbox.ts';
import { flushAiUsage, refreshAi } from './ai.ts';
import { flushAwayChecks, refreshAwayPack } from './awaypack.ts';

/** A quick question: a desk on the same Wi-Fi answers in milliseconds. */
const PING_TIMEOUT_MS = 3000;
/** Asked again no sooner than this, unless something changed. */
const QUIET_MS = 20_000;

let running: Promise<boolean> | null = null;
let lastTry = 0;

/** Reach the desk and catch up with it. True when the phone is home. */
export function connect(force = false): Promise<boolean> {
  const desk = phone.get().desk;
  if (!desk) return Promise.resolve(false);
  if (running) return running;
  if (onMobileData()) {
    phone.setLink('away', 'on mobile data');
    return Promise.resolve(false);
  }
  if (!force && Date.now() - lastTry < QUIET_MS) return Promise.resolve(phone.get().link.state === 'home');
  lastTry = Date.now();

  running = (async () => {
    const there = await ping(desk.url, desk.token, PING_TIMEOUT_MS);
    if (!there.ok) return false;
    await sync();
    await flushDiscover();
    await flushLessonVerdicts();
    await flushDrills();
    // The answers made away from home, then a fresh pack for the next days.
    await syncCards().catch(() => undefined);
    // Causes, answers marked on paper, pages from memory, marks entered: then the desk's view of them.
    await syncPractice(true).catch(() => undefined);
    // Photos and a tablet's notes that came while the desk was out of reach.
    await sendKept().catch(() => undefined);
    // On its own away: the checks taken and the AI calls made, then the keys and pack for next time.
    await flushAwayChecks().catch(() => undefined);
    await flushAiUsage().catch(() => undefined);
    await refreshAi().catch(() => undefined);
    await refreshAwayPack().catch(() => undefined);
    return true;
  })().finally(() => {
    running = null;
  });
  return running;
}

/** Lesson taps made away from home. Each is idempotent on the desk, so a repeat costs nothing. */
async function flushLessonVerdicts(): Promise<void> {
  const queued = [...phone.get().lessonQueue];
  const sent: typeof queued = [];
  for (const entry of queued) {
    const result = await deskPost('/api/mobile/lessons/verdict', entry);
    // Sent, or refused for good (the video or topic is gone): either way it leaves the queue.
    if (result.ok || /not know|no such/.test(result.message)) sent.push(entry);
    else break;
  }
  if (sent.length > 0) phone.settleLessonVerdicts(sent);
}

/** Reflex drills done away from home. The desk re-checks every answer from the drill's seed. */
async function flushDrills(): Promise<void> {
  const sent: number[] = [];
  for (const drill of [...phone.get().drillQueue]) {
    const result = await deskPost('/api/mobile/reflex/record', drill);
    if (result.ok || /not a drill/.test(result.message)) sent.push(drill.seed);
    else break;
  }
  if (sent.length > 0) phone.settleDrills(sent);
}

/**
 * Keep trying in the background of the app's own life: on opening, on coming back to the front,
 * when the network changes, and every five minutes while on screen. Returns the undo.
 */
export function stayConnected(): () => void {
  const visible = () => document.visibilityState === 'visible';
  const wake = () => {
    if (visible()) void connect();
  };
  const changed = () => void connect(true);
  const connection = (navigator as { connection?: EventTarget }).connection;

  void connect(true);
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('online', changed);
  connection?.addEventListener?.('change', changed);
  const beat = setInterval(wake, 5 * 60_000);

  return () => {
    document.removeEventListener('visibilitychange', wake);
    window.removeEventListener('online', changed);
    connection?.removeEventListener?.('change', changed);
    clearInterval(beat);
  };
}
