import { describe, it, expect, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { ensureProfile } from './setup.ts';
import { answerBite } from './bites.ts';
import { studyInsights } from './insights.ts';

let app: AtlasApp;
let NOW = '2026-11-23T09:00:00.000Z';

afterEach(() => app?.close());

function open(zone: string): void {
  const clock: Clock = { now: () => instant(NOW), timeZone: () => zone, today: () => calendarDate(NOW.slice(0, 10)) };
  const opened = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock, registry: new ProviderRegistry(0) });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;
  ensureProfile(app, { displayName: 'Test Student', timeZone: zone, dailyCapacityMin: 240, prepMinutes: 45, bufferMinutes: 10 });
}

const bite = (at: string, ref: string) =>
  answerBite(app, { kind: 'gap', label: 'mitoz', correct: true, clientRef: `ref-${ref}-abcdef`, answeredAt: at });

describe('the last weeks of work, day by day', () => {
  it('lights the days work was done, and counts the streak up to today', () => {
    open('UTC');
    bite('2026-11-21T10:00:00.000Z', '1');
    bite('2026-11-22T10:00:00.000Z', '2');
    bite('2026-11-22T11:00:00.000Z', '3');
    bite('2026-11-23T08:00:00.000Z', '4');
    const view = studyInsights(app, 7);
    expect(view.days).toEqual(['2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-21', '2026-11-22', '2026-11-23']);
    const play = view.habits.find((h) => h.key === 'play')!;
    expect(play.counts).toEqual([0, 0, 0, 0, 1, 2, 1]);
    expect(play.streak).toBe(3);
    expect(play.total).toBe(4);
    expect(view.daily).toEqual([0, 0, 0, 0, 1, 2, 1]);
    expect(view.consistency).toBeCloseTo(3 / 7);
    expect(view.habits.find((h) => h.key === 'cards')!.consistency).toBe(0);
  });

  it('keeps a streak while today is still open', () => {
    open('UTC');
    bite('2026-11-22T10:00:00.000Z', '1');
    expect(studyInsights(app, 7).streak).toBe(1);
  });

  it('puts work on the student’s own day', () => {
    NOW = '2026-11-23T09:00:00.000Z';
    open('Europe/Istanbul');
    // 22:30 UTC on the 22nd is already the 23rd in Istanbul.
    bite('2026-11-22T22:30:00.000Z', '1');
    expect(studyInsights(app, 7).daily.at(-1)).toBe(1);
  });
});
