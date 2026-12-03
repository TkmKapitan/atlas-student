/**
 * The phone's line to the desk, sealed (§57, SECURITY).
 *
 * Until now a paired phone proved itself by sending its token in a header, in the clear, over the
 * home Wi-Fi — on every request. Anyone who could read that network's traffic (a guest, a
 * neighbour with the Wi-Fi password) could copy the token and be the phone, and could read every
 * plan, course and calendar the desk sent back. KDE Connect does not work like that and neither
 * should this: after pairing, nothing secret crosses the network again.
 *
 * Both ends already share a secret without ever sending it — the phone has its token, the desk has
 * the token's hash — and from that hash each derives the same AES-256-GCM key (HKDF). Then:
 *
 *   **Every request carries a sealed ticket** — method, path, time and a fresh nonce, encrypted
 *   under the key. Opening it proves the sender holds the key; the method and path inside must be
 *   the request's own, so a ticket cannot be moved to another route; the time must be within five
 *   minutes and the nonce new, so a recorded request cannot be played again.
 *
 *   **Bodies and answers are sealed too**, each bound to the ticket's nonce (and an answer to its
 *   status code), so nothing the desk says can be read on the way or swapped for another answer —
 *   and an answer only the real desk could have sealed is the phone's proof that it is talking to
 *   its own desk and not to something that answered at the same address.
 *
 * No key is stored: it is recomputed from the token hash the desk already keeps, which is why
 * phones paired before this existed keep working without pairing again.
 */

import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import type { AtlasApp } from './app.ts';
import { toDeviceRow, type PairedDevice } from './pairing.ts';

/** The ticket, in a header the phone attaches on purpose (never a cookie). */
export const SEAL_HEADER = 'x-atlas-seal';
/** The content type of a sealed body or answer. */
export const SEALED_TYPE = 'application/x-atlas-sealed';

/** How far a phone's clock may be from the desk's. Long enough for a phone that drifts. */
export const TICKET_WINDOW_MS = 5 * 60_000;

const IV_BYTES = 12;
const TAG_BYTES = 16;

const sha256Hex = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

export interface LinkKey {
  /** Names the key without revealing it, so the desk knows which phone a ticket is from. */
  readonly keyId: string;
  readonly key: Buffer;
}

/** The key a phone and its desk share, from the token's hash — the same derivation on both ends. */
export function linkKey(tokenHash: string): LinkKey {
  const key = Buffer.from(hkdfSync('sha256', Buffer.from(tokenHash, 'utf8'), Buffer.from('atlas-link-v1', 'utf8'), Buffer.from('seal', 'utf8'), 32));
  return { keyId: sha256Hex(`atlas-key-id|${tokenHash}`).slice(0, 32), key };
}

/** iv ‖ ciphertext ‖ tag — the layout WebCrypto's AES-GCM produces after its iv. */
export function seal(key: Buffer, plain: Buffer, aad: string): Buffer {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([iv, body, cipher.getAuthTag()]);
}

/** The plaintext, or null when the bytes were not sealed with this key for this purpose. */
export function unseal(key: Buffer, sealed: Buffer, aad: string): Buffer | null {
  if (sealed.length < IV_BYTES + TAG_BYTES) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, IV_BYTES), { authTagLength: 16 });
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(sealed.subarray(sealed.length - TAG_BYTES));
    return Buffer.concat([decipher.update(sealed.subarray(IV_BYTES, sealed.length - TAG_BYTES)), decipher.final()]);
  } catch {
    return null;
  }
}

/** Nonces already used, until their tickets would have expired anyway. */
/** Where a guard keeps the nonces it has taken, so that a restart does not forget them. */
export interface NonceStore {
  remember(nonce: string, untilMs: number): void;
  /** The nonces still within their window, expired ones cleared. */
  recall(nowMs: number): Iterable<readonly [string, number]>;
}

export class ReplayGuard {
  readonly #seen = new Map<string, number>();
  readonly #max: number;
  readonly #store: NonceStore | null;

  constructor(max = 50_000, store: NonceStore | null = null, nowMs = Date.now()) {
    this.#max = max;
    this.#store = store;
    if (store) for (const [nonce, until] of store.recall(nowMs)) this.#seen.set(nonce, until);
  }

  /** True the first time a nonce is offered within its window; false ever after. */
  fresh(nonce: string, nowMs: number): boolean {
    if (this.#seen.has(nonce)) return false;
    if (this.#seen.size >= this.#max) {
      for (const [n, until] of this.#seen) if (until <= nowMs) this.#seen.delete(n);
      // Still full: refuse rather than forget, so a flood cannot make an old ticket new again.
      if (this.#seen.size >= this.#max) return false;
    }
    const until = nowMs + 2 * TICKET_WINDOW_MS;
    this.#seen.set(nonce, until);
    this.#store?.remember(nonce, until);
    return true;
  }
}

/**
 * A guard whose memory is the database: a ticket taken before a restart is still refused after
 * it. A write that fails is not a reason to turn the phone away — the guard in memory still holds
 * for as long as this run lasts.
 */
export function persistentReplayGuard(app: AtlasApp, nowMs = Date.now()): ReplayGuard {
  let writes = 0;
  return new ReplayGuard(
    50_000,
    {
      remember(nonce, untilMs) {
        try {
          app.store.db.run('INSERT OR IGNORE INTO seal_nonce (nonce, until_ms) VALUES (?, ?)', [nonce, untilMs]);
          if (++writes % 200 === 0) app.store.db.run('DELETE FROM seal_nonce WHERE until_ms <= ?', [Date.now()]);
        } catch {
          /* memory still guards this run */
        }
      },
      recall(at) {
        try {
          app.store.db.run('DELETE FROM seal_nonce WHERE until_ms <= ?', [at]);
          return app.store.db.all<{ nonce: string; until_ms: number }>('SELECT nonce, until_ms FROM seal_nonce').map((r) => [r.nonce, r.until_ms] as const);
        } catch {
          return [];
        }
      },
    },
    nowMs,
  );
}

export type SealedKind = 'json' | 'bytes' | 'none';

/** A request whose ticket opened: who sent it, and what its body and answer are sealed with. */
export interface Opened {
  readonly device: PairedDevice;
  readonly key: Buffer;
  readonly nonce: string;
  readonly kind: SealedKind;
  /** A photo's file name, for a sealed photo. */
  readonly name: string | null;
}

const b64url = /^[A-Za-z0-9_-]+$/;

/**
 * Open a request's ticket, or say no.
 *
 * Every refusal is the same `null`: which check failed is nobody's business on the network.
 */
export function openTicket(
  app: AtlasApp,
  header: unknown,
  method: string,
  url: string,
  nowMs: number,
  replay: ReplayGuard,
): Opened | null {
  if (typeof header !== 'string' || header.length > 2048) return null;
  const [keyId, ivText, bodyText, extra] = header.split('.');
  if (extra !== undefined || !keyId || !ivText || !bodyText) return null;
  if (!/^[0-9a-f]{32}$/.test(keyId) || !b64url.test(ivText) || !b64url.test(bodyText)) return null;

  let device: PairedDevice | null = null;
  let key: Buffer | null = null;
  for (const row of app.store.repo('paired_device').findAll()) {
    const candidate = linkKey(String(row.token_hash));
    if (timingSafeEqual(Buffer.from(candidate.keyId), Buffer.from(keyId))) {
      device = toDeviceRow(row as Record<string, unknown>);
      key = candidate.key;
    }
  }
  if (device === null || key === null) return null;

  const plain = unseal(key, Buffer.concat([Buffer.from(ivText, 'base64url'), Buffer.from(bodyText, 'base64url')]), `atlas-ticket|${keyId}`);
  if (plain === null) return null;

  let ticket: { m?: unknown; p?: unknown; t?: unknown; n?: unknown; c?: unknown; f?: unknown };
  try {
    ticket = JSON.parse(plain.toString('utf8')) as typeof ticket;
  } catch {
    return null;
  }

  if (ticket.m !== method || ticket.p !== url) return null;
  if (typeof ticket.t !== 'number' || Math.abs(ticket.t - nowMs) > TICKET_WINDOW_MS) return null;
  if (typeof ticket.n !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(ticket.n)) return null;
  if (ticket.c !== 'json' && ticket.c !== 'bytes' && ticket.c !== 'none') return null;
  const name = typeof ticket.f === 'string' && ticket.f.length <= 120 ? ticket.f : null;
  if (!replay.fresh(ticket.n, nowMs)) return null;

  return { device, key, nonce: ticket.n, kind: ticket.c, name };
}

/** A sealed request body, opened — or null when it was not sealed for this ticket. */
export function openBody(opened: Opened, sealed: Buffer): Buffer | null {
  return unseal(opened.key, sealed, `atlas-body|${opened.nonce}`);
}

/** The desk's answer, sealed to the ticket it answers and to its status code. */
export function sealReply(opened: Opened, status: number, payload: Buffer): Buffer {
  return seal(opened.key, payload, `atlas-reply|${opened.nonce}|${status}`);
}
