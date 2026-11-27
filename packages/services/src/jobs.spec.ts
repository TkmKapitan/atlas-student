/**
 * Syncing the bus timetable: the button "Open import" on the "newer timetable" notice used to
 * lead nowhere useful, because nothing between "a newer feed exists" and "the departures used
 * are it" had ever been wired up. These tests hold the missing half: given a feed URL a check
 * already found, downloading and importing it actually replaces the timetable, refuses cleanly
 * when there is nothing to fetch or the fetch fails, and quiets the notice that sent the student
 * here in the first place.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { makeZip } from '@atlas/ingestion';
import { AtlasApp } from './app.ts';
import { watchStop } from './timetable.ts';
import { raiseNotice, sweepNotices, inbox } from './notifications.ts';
import { syncTransitFeed } from './jobs.ts';

const START = instant('2026-10-20T09:00:00.000Z');

function fixedClock(): Clock {
  return {
    now: () => START,
    timeZone: () => 'UTC',
    today: () => calendarDate('2026-10-20'),
  };
}

/** A minimal but real GTFS feed, zipped exactly as the operator's portal would publish it. */
function feedZip(): Uint8Array {
  return makeZip([
    {
      name: 'stop_times.txt',
      content: [
        'trip_id,arrival_time,departure_time,stop_id,stop_sequence,timepoint',
        'T1,07:23:00,07:23:00,90002,1,0',
        'T1,07:47:00,07:47:00,99999,2,0',
      ].join('\n'),
    },
    {
      name: 'trips.txt',
      content: [
        'route_id,service_id,trip_id,direction_id,wheelchair_accessible,bikes_allowed,shape_id',
        'R101,WEEKDAY,T1,1,1,1,15',
      ].join('\n'),
    },
    {
      name: 'routes.txt',
      content: ['route_id,route_short_name,route_long_name,route_type', 'R101,101,KONAK,3'].join('\n'),
    },
    {
      name: 'calendar.txt',
      content: [
        'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date',
        'WEEKDAY,1,1,1,1,1,0,0,20260624,20260828',
      ].join('\n'),
    },
  ]);
}

let app: AtlasApp;

beforeEach(() => {
  const opened = AtlasApp.open({
    dbPath: ':memory:',
    skipGuard: true,
    autoBackup: false,
    clock: fixedClock(),
    registry: new ProviderRegistry(0),
  });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;

  const watched = watchStop(app, { externalId: '90002', label: 'Home stop', role: 'board', operator: 'eshot' });
  if (isErr(watched)) throw new Error(watched.error.message);
});

afterEach(() => {
  app?.close();
  vi.unstubAllGlobals();
});

describe('syncing with nothing to sync', () => {
  it('refuses when no feed has ever been found', async () => {
    const result = await syncTransitFeed(app);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe('not_found');
    expect(result.error.message).toContain('check for a new timetable first');
  });
});

describe('syncing a known feed', () => {
  const withKnownFeed = (): void => {
    // Standing in for a `checkTransitFeed` run that already found this URL.
    app.store.db.run(
      `INSERT INTO setting (key, value_json, scope, updated_at) VALUES ('transit.feed', ?, 'app', ?)`,
      [
        JSON.stringify({
          checkedAt: START,
          publishedAt: '2026-10-01T00:00:00.000Z',
          url: 'https://portal.example/feed.zip',
          validUntil: null,
          stale: true,
          note: 'A newer feed was published.',
        }),
        START,
      ],
    );
  };

  it('downloads, imports, and marks itself up to date', async () => {
    withKnownFeed();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(feedZip(), { status: 200 })),
    );

    const result = await syncTransitFeed(app);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.departures).toBeGreaterThan(0);

    const status = app.store.db.get<{ value_json: string }>(
      "SELECT value_json FROM setting WHERE key = 'transit.feed'",
    );
    expect(status).toBeDefined();
    const parsed = JSON.parse(status!.value_json) as { stale: boolean };
    expect(parsed.stale).toBe(false);
  });

  it('quiets the notice that sent the student here', async () => {
    withKnownFeed();
    const raised = raiseNotice(app, {
      kind: 'timetable_stale',
      title: 'A newer bus timetable has been published',
      body: 'x',
      severity: 'warning',
      channel: 'in_app',
      dedupeKey: 'timetable:2026-10-01T00:00:00.000Z',
      action: { view: 'import', id: null },
    });
    if (isErr(raised)) throw new Error(raised.error.message);
    sweepNotices(app);
    expect(inbox(app).notices.some((n) => n.kind === 'timetable_stale')).toBe(true);

    vi.stubGlobal('fetch', vi.fn(async () => new Response(feedZip(), { status: 200 })));
    const result = await syncTransitFeed(app);
    expect(result.ok).toBe(true);

    expect(inbox(app).notices.some((n) => n.kind === 'timetable_stale')).toBe(false);
  });

  it('reports a failed download rather than leaving the timetable half-changed', async () => {
    withKnownFeed();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 503 })),
    );

    const result = await syncTransitFeed(app);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe('provider_unavailable');
  });

  it('refuses a feed that is not actually a zip', async () => {
    withKnownFeed();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('<html>not a feed</html>', { status: 200 })),
    );

    const result = await syncTransitFeed(app);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe('schema_violation');
  });
});
