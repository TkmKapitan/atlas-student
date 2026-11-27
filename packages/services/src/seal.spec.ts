/**
 * The sealed link: what must hold when somebody else is on the same Wi-Fi.
 *
 *   - a ticket opens only with the phone's key, only for the method and path it names, only once,
 *     and only near the time it was made;
 *   - a body sealed for one ticket does not open under another, and an answer sealed for one
 *     status does not open as another;
 *   - a revoked phone's tickets stop opening;
 *   - the key is the same on both ends without either sending it.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { studentContext } from '@atlas/store';
import { linkKey, openTicket, openBody, sealReply, seal, unseal, ReplayGuard, persistentReplayGuard, TICKET_WINDOW_MS, type Opened } from './seal.ts';
import { revokeDevice } from './pairing.ts';

const NOW = Date.parse('2026-10-03T12:00:00.000Z');

let app: AtlasApp;
let token: string;
let deviceId: string;

beforeEach(() => {
  const clock: Clock = { now: () => instant(NOW), timeZone: () => 'Europe/Istanbul', today: () => calendarDate('2026-10-03') };
  const opened = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock, registry: new ProviderRegistry(0) });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;

  token = randomBytes(32).toString('base64url');
  const made = app.store.repo('paired_device').insert(studentContext(instant(NOW)), {
    name: 'Phone',
    platform: 'android',
    token_hash: createHash('sha256').update(token, 'utf8').digest('hex'),
    last_seen_at: instant(NOW),
  } as never);
  if (isErr(made)) throw new Error(made.error.message);
  deviceId = String(made.value.id);
});

afterEach(() => app?.close());

/** What the phone puts in the header: the ticket for one request. */
function ticket(fields: { m: string; p: string; t?: number; n?: string; c?: string; f?: string }, withToken = token): string {
  const { keyId, key } = linkKey(createHash('sha256').update(withToken, 'utf8').digest('hex'));
  const plain = Buffer.from(JSON.stringify({ t: NOW, n: randomBytes(18).toString('base64url'), c: 'none', ...fields }), 'utf8');
  const sealed = seal(key, plain, `atlas-ticket|${keyId}`);
  return `${keyId}.${sealed.subarray(0, 12).toString('base64url')}.${sealed.subarray(12).toString('base64url')}`;
}

describe('a ticket', () => {
  it('opens for the phone, on the route it names', () => {
    const opened = openTicket(app, ticket({ m: 'GET', p: '/api/mobile/courses' }), 'GET', '/api/mobile/courses', NOW, new ReplayGuard());
    expect(opened?.device.id).toBe(deviceId);
    expect(opened?.kind).toBe('none');
  });

  it('does not open on another route or with another method', () => {
    const header = ticket({ m: 'GET', p: '/api/mobile/courses' });
    expect(openTicket(app, header, 'GET', '/api/mobile/bundle', NOW, new ReplayGuard())).toBeNull();
    expect(openTicket(app, header, 'POST', '/api/mobile/courses', NOW, new ReplayGuard())).toBeNull();
  });

  it('opens once', () => {
    const replay = new ReplayGuard();
    const header = ticket({ m: 'GET', p: '/api/mobile/ping' });
    expect(openTicket(app, header, 'GET', '/api/mobile/ping', NOW, replay)).not.toBeNull();
    expect(openTicket(app, header, 'GET', '/api/mobile/ping', NOW, replay)).toBeNull();
  });

  it('still refuses a ticket taken before a restart, and forgets it once it could not open anyway', () => {
    const header = ticket({ m: 'GET', p: '/api/mobile/ping' });
    expect(openTicket(app, header, 'GET', '/api/mobile/ping', NOW, persistentReplayGuard(app, NOW))).not.toBeNull();
    // A new guard is what a restart makes: it reads what the last one took.
    expect(openTicket(app, header, 'GET', '/api/mobile/ping', NOW, persistentReplayGuard(app, NOW))).toBeNull();
    persistentReplayGuard(app, NOW + 3 * TICKET_WINDOW_MS);
    expect(app.store.db.get<{ n: number }>('SELECT count(*) AS n FROM seal_nonce')?.n).toBe(0);
  });

  it('does not open long after it was made', () => {
    const header = ticket({ m: 'GET', p: '/api/mobile/ping', t: NOW - TICKET_WINDOW_MS - 1000 });
    expect(openTicket(app, header, 'GET', '/api/mobile/ping', NOW, new ReplayGuard())).toBeNull();
  });

  it('does not open with another key, or tampered with', () => {
    const stranger = ticket({ m: 'GET', p: '/api/mobile/ping' }, randomBytes(32).toString('base64url'));
    expect(openTicket(app, stranger, 'GET', '/api/mobile/ping', NOW, new ReplayGuard())).toBeNull();

    const real = ticket({ m: 'GET', p: '/api/mobile/ping' });
    const [id, iv, body] = real.split('.') as [string, string, string];
    const flipped = Buffer.from(body, 'base64url');
    flipped[0] = (flipped[0] ?? 0) ^ 1;
    expect(openTicket(app, `${id}.${iv}.${flipped.toString('base64url')}`, 'GET', '/api/mobile/ping', NOW, new ReplayGuard())).toBeNull();
    // The old device token header, or anything else that is not a ticket.
    for (const junk of [undefined, '', token, 'a.b.c', `${id}.${iv}`]) {
      expect(openTicket(app, junk, 'GET', '/api/mobile/ping', NOW, new ReplayGuard())).toBeNull();
    }
  });

  it('stops opening once the phone is revoked', () => {
    expect(revokeDevice(app, deviceId).ok).toBe(true);
    expect(openTicket(app, ticket({ m: 'GET', p: '/api/mobile/ping' }), 'GET', '/api/mobile/ping', NOW, new ReplayGuard())).toBeNull();
  });
});

describe('bodies and answers', () => {
  const opened = (): Opened => {
    const o = openTicket(app, ticket({ m: 'POST', p: '/api/mobile/reports', c: 'json' }), 'POST', '/api/mobile/reports', NOW, new ReplayGuard());
    if (!o) throw new Error('ticket did not open');
    return o;
  };

  it('opens a body sealed for this ticket, and not one sealed for another', () => {
    const mine = opened();
    const other = openTicket(app, ticket({ m: 'POST', p: '/api/mobile/reports', c: 'json' }), 'POST', '/api/mobile/reports', NOW, new ReplayGuard())!;
    const body = seal(mine.key, Buffer.from('{"reports":[]}'), `atlas-body|${mine.nonce}`);
    expect(openBody(mine, body)?.toString()).toBe('{"reports":[]}');
    expect(openBody(other, body)).toBeNull();
  });

  it('seals an answer to its ticket and its status', () => {
    const mine = opened();
    const reply = sealReply(mine, 200, Buffer.from('{"ok":true}'));
    expect(reply.toString()).not.toContain('ok');
    expect(unseal(mine.key, reply, `atlas-reply|${mine.nonce}|200`)?.toString()).toBe('{"ok":true}');
    // Relabelled as another status, or replayed as the answer to another request, it does not open.
    expect(unseal(mine.key, reply, `atlas-reply|${mine.nonce}|403`)).toBeNull();
    expect(unseal(mine.key, reply, `atlas-reply|another-nonce-0000000|200`)).toBeNull();
  });
});
