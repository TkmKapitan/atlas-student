import { describe, it, expect, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { setYoutubeKey, youtubeKeyState, youtubeKeyReady, loadYoutubeKey } from './lessons.ts';

let app: AtlasApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});

const open = (): AtlasApp => {
  const clock: Clock = { now: () => instant('2026-11-28T09:00:00.000Z'), timeZone: () => 'UTC', today: () => calendarDate('2026-11-28') };
  const opened = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock, registry: new ProviderRegistry(0) });
  if (isErr(opened)) throw new Error(opened.error.message);
  return opened.value;
};

describe('the YouTube key, kept on this computer', () => {
  it('is saved sealed, used, never handed back, and can be removed', () => {
    const before = process.env.YOUTUBE_API_KEY;
    delete process.env.YOUTUBE_API_KEY;
    try {
      app = open();
      loadYoutubeKey(app);
      expect(youtubeKeyState(app)).toEqual({ set: false, source: null });
      expect(youtubeKeyReady()).toBe(false);

      expect(isErr(setYoutubeKey(app, 'not a key'))).toBe(true);
      const saved = setYoutubeKey(app, 'test-only-not-a-key-0123456789');
      expect(saved).toEqual({ ok: true, value: { set: true, source: 'saved' } });
      expect(JSON.stringify(saved)).not.toContain('test-only');
      expect(youtubeKeyReady()).toBe(true);

      expect(setYoutubeKey(app, null)).toEqual({ ok: true, value: { set: false, source: null } });
      expect(youtubeKeyReady()).toBe(false);
    } finally {
      if (before !== undefined) process.env.YOUTUBE_API_KEY = before;
    }
  });
});
