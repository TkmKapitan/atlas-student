/**
 * Pairing a phone with this machine (§57, SECURITY).
 *
 * The desktop client is served from localhost and authenticated by a token that is regenerated
 * on every start and handed to anything that can reach the port. That is sound for a page on the
 * same machine and completely wrong for a phone: the phone is not on the same machine, and it
 * needs a credential that survives a restart.
 *
 * So: a short-lived code, shown on the desktop, typed into the phone once. The phone and the desk
 * then agree a long random token by an elliptic-curve exchange (ECDH, P-256) — each sends only a
 * public key, so the token itself never crosses the network, not even once — and the machine keeps
 * only its **hash**. Five properties follow, and each is the reason for a specific decision here.
 *
 *   - **Nothing secret is sent, ever.** The code is not sent either: the phone sends an HMAC of
 *     its public key under the code's hash, which proves it was typed without revealing it, and
 *     the desk answers with a confirmation the phone checks — so a phone that pairs knows the
 *     desk on the other end knew the code.
 *   - **The database holds the link's key.** Only the SHA-256 of the token is stored, but the
 *     sealed link's key is derived from that hash (see `seal.ts`), so whoever has the database
 *     can speak as the phone. That is why the database is encrypted at rest, why `paired_device`
 *     never leaves in an export, and why a lost phone is revoked rather than waited out.
 *   - **A pairing code cannot be reused, waited out or worked out.** One offer at a time, hashed
 *     as well, valid for ten minutes, consumed by the first device to present it, and thrown away
 *     after fifty wrong proofs from anywhere. Eighty bits, so a proof recorded off the Wi-Fi cannot
 *     be brute-forced back to the code in the ten minutes it is good for (or in a lifetime).
 *   - **A new device is announced.** Pairing raises a notice on the desk, so a pairing the
 *     student did not make is seen the next time they look.
 *   - **A wrong guess teaches nothing.** Comparisons are constant-time, and a failure says only
 *     that it failed.
 *   - **Access is not the whole application.** What a device token opens is decided by the
 *     server's guard, and it is the phone's own routes — the day's plan and the reports it sends
 *     back — not the export, not the provider settings, not the database.
 *
 * Revoking is a soft delete like everything else, and it takes effect on the next request: a
 * phone that is lost stops working, and the record that it existed does not disappear.
 */

import { createECDH, createHash, createHmac, hkdfSync, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { ok, err, isErr, atlasError, type Result, type AtlasError } from '@atlas/contracts';
import { studentContext } from '@atlas/store';
import type { AtlasApp } from './app.ts';
import { raiseNotice } from './notifications.ts';

/** Ten minutes: long enough to walk to the phone and type it, short enough to be worthless later. */
export const PAIRING_CODE_MINUTES = 10;

/**
 * The alphabet a pairing code is drawn from.
 *
 * No `0`/`O`, no `1`/`I`: the code is read off a screen and typed on a phone, and a student who
 * mistypes it learns nothing except that the program is annoying. Thirty-two symbols over sixteen
 * characters is eighty bits. Forty would do against guessing on the network (ten minutes, single
 * use, rate-limited), but not against somebody who records one proof off the Wi-Fi and tries every
 * code offline: forty bits falls to one graphics card in minutes, eighty does not fall at all. It
 * is shown in four groups of four, so it is typed as easily as a licence key.
 */
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 16;

/**
 * Wrong proofs, from anywhere, before the code shown is thrown away and a new one must be asked
 * for. Not five: anybody on the Wi-Fi could send five junk proofs while a code is on screen and
 * keep the student from ever pairing. With eighty bits the cap is not what stops a guesser — the
 * code's size and the per-address limiter are — so it only has to be a bound.
 */
const MAX_FAILED_PROOFS = 50;

const SETTING_KEY = 'pairing_offer';

const sha256 = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

/** Constant-time equality for two hex digests of the same length. */
function sameDigest(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

function randomCode(): string {
  // Rejection-free because 256 is a multiple of 32: every byte maps to exactly one symbol and no
  // symbol is more likely than another. A modulo over an alphabet that did not divide 256 would
  // quietly bias the first few letters.
  const bytes = randomBytes(CODE_LENGTH);
  let code = '';
  for (const byte of bytes) code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
  return code.match(/.{4}/g)!.join('-');
}

export interface PairingOffer {
  /** Shown on the desktop, typed into the phone. Never stored in the clear. */
  readonly code: string;
  readonly expiresAt: string;
}

interface StoredOffer {
  readonly codeHash: string;
  readonly expiresAt: string;
  /** Wrong proofs so far, counted across every address: the cap is on the code, not the caller. */
  readonly failures?: number;
}

function readOffer(app: AtlasApp): StoredOffer | null {
  const row = app.store.db.get<{ value_json: string }>(
    'SELECT value_json FROM setting WHERE key = ?',
    [SETTING_KEY],
  );
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.value_json) as StoredOffer;
    return typeof parsed?.codeHash === 'string' ? parsed : null;
  } catch {
    return null;
  }
}

function writeOffer(app: AtlasApp, offer: StoredOffer | null): void {
  if (offer === null) {
    app.store.db.run('DELETE FROM setting WHERE key = ?', [SETTING_KEY]);
    return;
  }
  app.store.db.run(
    `INSERT INTO setting (key, value_json, scope, updated_at) VALUES (?, ?, 'device', ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    [SETTING_KEY, JSON.stringify(offer), app.now],
  );
}

/**
 * Offer to pair. Replaces any offer already outstanding.
 *
 * One at a time on purpose: two live codes means one of them is on a screen somebody walked away
 * from, and there is no case where a student is pairing two phones in the same ten minutes that
 * is worth that.
 */
export function offerPairing(app: AtlasApp): PairingOffer {
  const code = randomCode();
  const expiresAt = new Date(Date.parse(app.now) + PAIRING_CODE_MINUTES * 60_000).toISOString();
  writeOffer(app, { codeHash: sha256(normaliseCode(code)), expiresAt, failures: 0 });
  return { code, expiresAt };
}

/** Throw away an outstanding offer — the desktop closing the dialog, or a pairing completing. */
export function cancelPairing(app: AtlasApp): void {
  writeOffer(app, null);
}

export const pairingRequest = z.object({
  /** HMAC-SHA256 of `atlas-pair|<pub>` keyed by the hex SHA-256 of the code as typed (normalised). */
  proof: z.string().regex(/^[0-9a-f]{64}$/),
  /** The phone's P-256 public key, uncompressed (65 bytes), base64url. */
  pub: z.string().regex(/^[A-Za-z0-9_-]{86,88}$/),
  name: z.string().min(1).max(60).default('Phone'),
  platform: z.string().min(1).max(20).default('phone'),
});
export type PairingRequest = z.input<typeof pairingRequest>;

export interface PairedDevice {
  readonly id: string;
  readonly name: string;
  readonly platform: string;
  readonly lastSeenAt: string | null;
  readonly createdAt: string;
}

export interface PairingGranted {
  readonly device: PairedDevice;
  /** The desk's half of the exchange: its public key, base64url. */
  readonly deskPub: string;
  /**
   * HMAC of `atlas-pair-confirm|<phone pub>|<desk pub>` under the token both ends now hold. Only a
   * desk that knew the code and did the exchange can produce it, and the phone refuses a pairing
   * whose confirmation does not match.
   */
  readonly confirm: string;
}

/** The code as the desk and the phone both normalise it before hashing. */
export const normaliseCode = (code: string): string => code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * Redeem a pairing code.
 *
 * Every failure returns the same shape of refusal. Telling the phone whether the code was wrong,
 * expired, or never offered is a small oracle, and this endpoint is reachable from the network the
 * phone is on.
 */
export function completePairing(
  app: AtlasApp,
  request: PairingRequest,
): Result<PairingGranted, AtlasError> {
  const parsed = pairingRequest.safeParse(request);
  if (!parsed.success) return err(atlasError('validation_failed', 'that is not a pairing code'));

  const refuse = (): Result<PairingGranted, AtlasError> =>
    err(atlasError('validation_failed', 'that code is not valid'));

  const offer = readOffer(app);
  if (!offer) return refuse();

  if (Date.parse(offer.expiresAt) <= Date.parse(app.now)) {
    cancelPairing(app);
    return refuse();
  }

  const { pub } = parsed.data;
  const expected = createHmac('sha256', offer.codeHash).update(`atlas-pair|${pub}`, 'utf8').digest('hex');
  if (!sameDigest(parsed.data.proof, expected)) {
    const failures = (offer.failures ?? 0) + 1;
    writeOffer(app, failures >= MAX_FAILED_PROOFS ? null : { ...offer, failures });
    return refuse();
  }

  // Single use: consumed whether or not what follows succeeds, because a proof of the code has now
  // been on a network.
  cancelPairing(app);

  const desk = createECDH('prime256v1');
  desk.generateKeys();
  let shared: Buffer;
  try {
    shared = desk.computeSecret(Buffer.from(pub, 'base64url'));
  } catch {
    // Not a point on the curve: nothing to agree with.
    return refuse();
  }
  const deskPub = desk.getPublicKey().toString('base64url');
  const token = Buffer.from(
    hkdfSync('sha256', shared, Buffer.from(offer.codeHash, 'utf8'), Buffer.from('atlas-device-token', 'utf8'), 32),
  ).toString('base64url');
  const confirm = createHmac('sha256', token).update(`atlas-pair-confirm|${pub}|${deskPub}`, 'utf8').digest('hex');

  const created = app.store.repo('paired_device').insert(studentContext(app.now), {
    name: parsed.data.name,
    platform: parsed.data.platform,
    token_hash: sha256(token),
    last_seen_at: app.now,
  } as never);
  if (isErr(created)) return created;

  // Said on the desk, so a pairing nobody here made does not go unseen.
  raiseNotice(app, {
    kind: 'device_paired',
    title: `A new device was paired: ${parsed.data.name}`,
    body: 'If that was not you, remove it under Phone — it stops working at once.',
    severity: 'warning',
    channel: 'in_app',
    dedupeKey: `device-paired:${String(created.value.id)}`,
  });

  return ok({ device: toDevice(created.value as Record<string, unknown>), deskPub, confirm });
}

export const toDeviceRow = (row: Record<string, unknown>): PairedDevice => toDevice(row);

const toDevice = (row: Record<string, unknown>): PairedDevice => ({
  id: String(row.id),
  name: String(row.name),
  platform: String(row.platform),
  lastSeenAt: row.last_seen_at === null || row.last_seen_at === undefined ? null : String(row.last_seen_at),
  createdAt: String(row.created_at),
});

/**
 * The device a token belongs to, or null.
 *
 * Looked up by hash, then compared in constant time. The lookup alone would be enough for
 * correctness; the comparison is what stops the timing of a failed request from narrowing down a
 * token one byte at a time.
 */
export function deviceForToken(app: AtlasApp, token: unknown): PairedDevice | null {
  if (typeof token !== 'string' || token.length < 20 || token.length > 200) return null;

  const digest = sha256(token);
  const row = app.store.repo('paired_device').findOne({ token_hash: digest });
  if (!row) return null;
  if (!sameDigest(String(row.token_hash), digest)) return null;

  return toDevice(row as Record<string, unknown>);
}

/**
 * Proof, for a phone looking for its desk, that this is the desk it paired with — without the
 * phone sending its token anywhere first.
 *
 * A laptop on DHCP changes address, and a phone that kept the old one would otherwise have to
 * send its token to whatever answers there. So the phone asks every address nearby with a fresh
 * random nonce, and only the desk that holds its token's hash can answer HMAC(hash, nonce). The
 * answer reveals nothing usable: the hash is not the token, and an HMAC under a nonce the asker
 * chose does not reveal the hash.
 *
 * Nor how many phones there are: the real proofs are mixed into a fixed number of random ones of
 * the same shape, in random order, so every desk answers a stranger with the same-looking list.
 */
export const HELLO_PROOFS = 8;

export function deskProofs(app: AtlasApp, nonce: string): string[] {
  const proofs = app.store
    .repo('paired_device')
    .findAll()
    .map((row) => createHmac('sha256', String(row.token_hash)).update(nonce, 'utf8').digest('hex'));
  while (proofs.length < HELLO_PROOFS) proofs.push(randomBytes(32).toString('hex'));
  for (let i = proofs.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [proofs[i], proofs[j]] = [proofs[j]!, proofs[i]!];
  }
  return proofs;
}

/** Note that a device is alive. Not an audit trail — the answer to "is this phone still paired?" */
export function touchDevice(app: AtlasApp, deviceId: string): void {
  app.store.db.run('UPDATE paired_device SET last_seen_at = ? WHERE id = ?', [app.now, deviceId]);
}

export function listDevices(app: AtlasApp): PairedDevice[] {
  return app.store
    .repo('paired_device')
    .findAll()
    .map((row) => toDevice(row as Record<string, unknown>))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** A phone that is lost, sold, or simply no longer wanted. Effective on its next request. */
export function revokeDevice(app: AtlasApp, id: string): Result<true, AtlasError> {
  const r = app.store.repo('paired_device').softDelete(studentContext(app.now), id);
  return isErr(r) ? r : ok(true);
}
