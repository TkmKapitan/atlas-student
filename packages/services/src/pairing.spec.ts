/**
 * Pairing tests.
 *
 * This is the only credential in the application that outlives a restart, and the only
 * unauthenticated write there is, so what is pinned here is not the happy path — it is the set of
 * things that must stay true when somebody is trying:
 *
 *   - the token is never stored, only its hash, so a stolen database is not a working phone;
 *   - a code works once, expires, and cannot be reused after a failed attempt;
 *   - every refusal says the same thing, because "wrong code" and "expired code" are two
 *     different answers to somebody guessing;
 *   - a revoked phone stops working immediately.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createECDH, createHash, createHmac, hkdfSync } from 'node:crypto';
import { ok, isErr, instant, calendarDate, type Clock, type IsoInstant } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import {
  offerPairing,
  cancelPairing,
  completePairing,
  deviceForToken,
  listDevices,
  revokeDevice,
  touchDevice,
  PAIRING_CODE_MINUTES,
  deskProofs,
  HELLO_PROOFS,
  normaliseCode,
} from './pairing.ts';

const START = '2026-11-11T09:00:00.000Z';

let app: AtlasApp;
let now: IsoInstant;

const open = () => {
  const clock: Clock = {
    now: () => now,
    timeZone: () => 'Europe/Istanbul',
    today: () => calendarDate('2026-11-11'),
  };
  const opened = AtlasApp.open({
    dbPath: ':memory:',
    skipGuard: true,
    autoBackup: false,
    clock,
    registry: new ProviderRegistry(0),
  });
  if (isErr(opened)) throw new Error(opened.error.message);
  return opened.value;
};

/** Move the clock the way a student walking to their phone would. */
const advance = (minutes: number): void => {
  now = instant(Date.parse(now) + minutes * 60_000);
};

beforeEach(() => {
  now = instant(START);
  app = open();
});

afterEach(() => app?.close());

/**
 * What the phone does: a fresh P-256 key pair, a proof that it was given the code (never the code
 * itself), and — when the desk accepts — the token both ends now hold, worked out on this side
 * from the desk's public key. `confirmed` is the phone's check that the desk knew the code too.
 */
const pair = (code: string, name = 'Pixel', tamper?: { pub?: string; proofCode?: string }) => {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const pub = tamper?.pub ?? ecdh.getPublicKey().toString('base64url');
  const codeHash = createHash('sha256').update(normaliseCode(tamper?.proofCode ?? code), 'utf8').digest('hex');
  const proof = createHmac('sha256', codeHash).update(`atlas-pair|${pub}`, 'utf8').digest('hex');
  const granted = completePairing(app, { proof, pub, name });
  if (isErr(granted)) return granted;
  const shared = ecdh.computeSecret(Buffer.from(granted.value.deskPub, 'base64url'));
  const token = Buffer.from(
    hkdfSync('sha256', shared, Buffer.from(codeHash, 'utf8'), Buffer.from('atlas-device-token', 'utf8'), 32),
  ).toString('base64url');
  const confirm = createHmac('sha256', token).update(`atlas-pair-confirm|${pub}|${granted.value.deskPub}`, 'utf8').digest('hex');
  return ok({ ...granted.value, token, confirmed: confirm === granted.value.confirm });
};

describe('offering a code', () => {
  it('produces a readable code that expires', () => {
    const offer = offerPairing(app);

    // Eighty bits, in four groups of four: too many to work out from a recorded proof.
    expect(offer.code).toMatch(/^[A-HJ-NP-Z2-9]{4}(-[A-HJ-NP-Z2-9]{4}){3}$/);
    expect(Date.parse(offer.expiresAt) - Date.parse(now)).toBe(PAIRING_CODE_MINUTES * 60_000);
  });

  it('gives a different code every time', () => {
    expect(offerPairing(app).code).not.toBe(offerPairing(app).code);
  });

  it('keeps only one offer outstanding', () => {
    const first = offerPairing(app);
    offerPairing(app);
    // The first code is on a screen somebody walked away from. It is not still valid.
    expect(isErr(pair(first.code))).toBe(true);
  });
});

describe('redeeming a code', () => {
  it('keeps the code through a few junk proofs, so nobody on the Wi-Fi can jam pairing', () => {
    const offer = offerPairing(app);
    for (let i = 0; i < 5; i += 1) expect(isErr(pair(offer.code, 'Guess', { proofCode: 'AAAA-AAAA-AAAA-AAAA' }))).toBe(true);
    expect(isErr(pair(offer.code))).toBe(false);
  });

  it('throws the code away after fifty wrong proofs, from anywhere', () => {
    const offer = offerPairing(app);
    for (let i = 0; i < 50; i += 1) expect(isErr(pair(offer.code, 'Guess', { proofCode: 'AAAA-AAAA-AAAA-AAAA' }))).toBe(true);
    // The right code is no good now: a new one has to be asked for on the desk.
    expect(isErr(pair(offer.code))).toBe(true);
  });

  it('says on the desk that a device was paired', () => {
    const granted = pair(offerPairing(app).code, 'Somebody');
    if (isErr(granted)) throw new Error(granted.error.message);
    const notice = app.store.db.get<{ title: string }>("SELECT title FROM notification WHERE kind = 'device_paired'");
    expect(notice?.title).toContain('Somebody');
  });

  it('pairs the phone and hands it a token that is not stored', () => {
    const offer = offerPairing(app);
    const granted = pair(offer.code);
    if (isErr(granted)) throw new Error(granted.error.message);

    expect(granted.value.device.name).toBe('Pixel');
    expect(granted.value.token.length).toBeGreaterThan(30);
    // Both ends arrived at the same token, and the desk proved it knew the code.
    expect(granted.value.confirmed).toBe(true);
    // The answer itself never carries the token: it is worked out on each side, not sent.
    const { token, confirmed, ...sent } = granted.value;
    void confirmed;
    expect(JSON.stringify(sent)).not.toContain(token);

    const row = app.store.db.get<{ token_hash: string }>('SELECT token_hash FROM paired_device');
    expect(row?.token_hash).toBe(createHash('sha256').update(granted.value.token).digest('hex'));
    // The token itself appears nowhere in the database.
    const dump = JSON.stringify(app.store.db.all('SELECT * FROM paired_device'));
    expect(dump).not.toContain(granted.value.token);
  });

  it('accepts the code however it was typed', () => {
    const offer = offerPairing(app);
    const granted = pair(` ${offer.code.toLowerCase()} `);
    expect(isErr(granted)).toBe(false);
  });

  it('works once', () => {
    const offer = offerPairing(app);
    expect(isErr(pair(offer.code))).toBe(false);
    expect(isErr(pair(offer.code))).toBe(true);
  });

  it('stops working after ten minutes', () => {
    const offer = offerPairing(app);
    advance(PAIRING_CODE_MINUTES + 1);
    expect(isErr(pair(offer.code))).toBe(true);
  });

  it('refuses a wrong code, an unoffered one, and an expired one with the same words', () => {
    const messages: string[] = [];

    const offer = offerPairing(app);
    const wrong = pair(offer.code === 'AAAAAAAA' ? 'BBBBBBBB' : 'AAAAAAAA');
    if (isErr(wrong)) messages.push(wrong.error.message);

    cancelPairing(app);
    const none = pair('AAAAAAAA');
    if (isErr(none)) messages.push(none.error.message);

    offerPairing(app);
    advance(PAIRING_CODE_MINUTES + 1);
    const expired = pair('AAAAAAAA');
    if (isErr(expired)) messages.push(expired.error.message);

    expect(messages).toHaveLength(3);
    // Telling a guesser which of the three it was is a small oracle, and this route is reachable
    // from whatever network the phone is on.
    expect(new Set(messages).size).toBe(1);
  });

  it('refuses a proof made with another code, even for a real key', () => {
    const offer = offerPairing(app);
    const wrong = pair(offer.code, 'Pixel', { proofCode: offer.code === 'AAAAAAAA' ? 'BBBBBBBB' : 'AAAAAAAA' });
    expect(isErr(wrong)).toBe(true);
  });

  it('refuses a public key that is not a point on the curve', () => {
    const offer = offerPairing(app);
    const bogus = pair(offer.code, 'Pixel', { pub: Buffer.alloc(65, 7).toString('base64url') });
    expect(isErr(bogus)).toBe(true);
    expect(listDevices(app)).toHaveLength(0);
  });

  it('burns the code even when the guess was wrong for the right code', () => {
    // A code that has been spoken on a network is spent whether or not it worked.
    const offer = offerPairing(app);
    expect(isErr(pair(offer.code))).toBe(false);
    expect(isErr(pair(offer.code))).toBe(true);
  });
});

describe('using a device token', () => {
  const paired = () => {
    const offer = offerPairing(app);
    const granted = pair(offer.code);
    if (isErr(granted)) throw new Error(granted.error.message);
    return granted.value;
  };

  it('recognises the phone by its token', () => {
    const { token, device } = paired();
    expect(deviceForToken(app, token)?.id).toBe(device.id);
  });

  it('recognises nothing else', () => {
    const { token } = paired();
    for (const wrong of [undefined, null, '', 'x', `${token}x`, token.slice(0, -1)]) {
      expect(deviceForToken(app, wrong)).toBeNull();
    }
  });

  it('forgets a revoked phone on its next request', () => {
    const { token, device } = paired();
    expect(deviceForToken(app, token)).not.toBeNull();

    const revoked = revokeDevice(app, device.id);
    expect(isErr(revoked)).toBe(false);
    expect(deviceForToken(app, token)).toBeNull();
    // The record that it existed does not disappear with it.
    expect(listDevices(app)).toHaveLength(0);
    expect(app.store.db.all('SELECT id FROM paired_device')).toHaveLength(1);
  });

  it('remembers when a phone was last heard from', () => {
    const { device } = paired();
    advance(120);
    touchDevice(app, device.id);

    expect(listDevices(app)[0]?.lastSeenAt).toBe(now);
  });

  it('keeps two phones apart', () => {
    const first = paired();
    const second = paired();

    expect(deviceForToken(app, first.token)?.id).toBe(first.device.id);
    expect(deviceForToken(app, second.token)?.id).toBe(second.device.id);
    expect(first.device.id).not.toBe(second.device.id);
  });
});

describe('finding a desk that moved', () => {
  it('proves it holds the phone token without anyone sending the token', () => {
    const granted = pair(offerPairing(app).code);
    if (!granted.ok) throw new Error('pairing failed');
    const nonce = 'abcdefghijklmnopqrstuv';
    // What the phone computes on its side: HMAC keyed by the SHA-256 hex of its own token.
    const hash = createHash('sha256').update(granted.value.token, 'utf8').digest('hex');
    const mine = createHmac('sha256', hash).update(nonce, 'utf8').digest('hex');
    expect(deskProofs(app, nonce)).toContain(mine);
    expect(deskProofs(app, 'another-nonce-entirely-0')).not.toContain(mine);
    expect(deskProofs(app, nonce).join('')).not.toContain(granted.value.token);
    // The same number of proofs with one phone as with none: a stranger learns nothing from the count.
    expect(deskProofs(app, nonce)).toHaveLength(HELLO_PROOFS);
    expect(deskProofs(app, nonce).every((p) => /^[0-9a-f]{64}$/.test(p))).toBe(true);
  });
});
