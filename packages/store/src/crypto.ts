/**
 * Bundle encryption.
 *
 * Exports are the copy that leaves the machine — to OneDrive, a USB stick, or (later) a
 * private GitHub repository. Every one of those is a third party, and an unencrypted bundle
 * hands them a complete academic history: every answer, every error, every timing.
 *
 * So encryption is not an optional extra bolted onto the export; it is the reason the export
 * can safely go anywhere. AES-256-GCM gives confidentiality *and* tamper detection, and scrypt
 * makes a weak passphrase expensive to attack rather than instantly reversible.
 *
 * Everything used here is in `node:crypto`. A cryptography dependency is exactly the kind of
 * thing that must not silently change under a project holding someone's entire record.
 */

import {
  randomBytes,
  scrypt,
  scryptSync,
  createCipheriv,
  createDecipheriv,
  timingSafeEqual,
} from 'node:crypto';
import { ok, err, isErr, atlasError, type Result, type AtlasError } from '@atlas/contracts';

const MAGIC = Buffer.from('ATLASENC', 'ascii');
const VERSION = 1;
const SALT_BYTES = 32;
const IV_BYTES = 12; // 96 bits, the GCM standard
const TAG_BYTES = 16;
const KEY_BYTES = 32;

/**
 * scrypt cost. N=2^17 takes roughly a quarter-second on this CPU — unnoticeable when you
 * export once, and brutally expensive across a dictionary of candidate passphrases.
 */
const SCRYPT = { N: 131_072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 } as const;

/**
 * Header layout (all little-endian, authenticated as AAD so it cannot be altered):
 *
 *   0   8   MAGIC "ATLASENC"
 *   8   1   version
 *   9   32  salt
 *   41  12  iv
 *   53  ..  ciphertext
 *   ..  16  auth tag (appended)
 */
const HEADER_BYTES = MAGIC.length + 1 + SALT_BYTES + IV_BYTES;

export const MIN_PASSPHRASE_LENGTH = 10;

export function isEncryptedBundle(data: Uint8Array): boolean {
  if (data.byteLength < HEADER_BYTES + TAG_BYTES) return false;
  return timingSafeEqual(Buffer.from(data.subarray(0, MAGIC.length)), MAGIC);
}

export function encryptBundle(
  plaintext: Uint8Array,
  passphrase: string,
): Result<Uint8Array, AtlasError> {
  if (passphrase.length < MIN_PASSPHRASE_LENGTH) {
    return err(
      atlasError(
        'validation_failed',
        `passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters — this is the only thing standing between your history and whoever holds the file`,
      ),
    );
  }

  try {
    const salt = randomBytes(SALT_BYTES);
    const iv = randomBytes(IV_BYTES);
    const key = scryptSync(passphrase.normalize('NFKC'), salt, KEY_BYTES, SCRYPT);

    const header = Buffer.concat([MAGIC, Buffer.from([VERSION]), salt, iv]);

    const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
    // Authenticating the header means the salt and IV cannot be swapped for an attacker's own.
    cipher.setAAD(header);
    const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();

    key.fill(0);
    return ok(new Uint8Array(Buffer.concat([header, body, tag])));
  } catch (e) {
    return err(atlasError('internal', 'could not encrypt the bundle', { cause: e }));
  }
}

interface BundleParts {
  readonly header: Buffer;
  readonly salt: Buffer;
  readonly iv: Buffer;
  readonly body: Buffer;
  readonly tag: Buffer;
}

function splitBundle(data: Uint8Array): Result<BundleParts, AtlasError> {
  if (!isEncryptedBundle(data)) {
    return err(atlasError('validation_failed', 'this file is not an encrypted ATLAS bundle'));
  }

  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const version = buf[MAGIC.length];
  if (version !== VERSION) {
    return err(
      atlasError('unsupported', `encrypted bundle version ${String(version)} is not supported`),
    );
  }

  return ok({
    header: buf.subarray(0, HEADER_BYTES),
    salt: buf.subarray(MAGIC.length + 1, MAGIC.length + 1 + SALT_BYTES),
    iv: buf.subarray(MAGIC.length + 1 + SALT_BYTES, HEADER_BYTES),
    body: buf.subarray(HEADER_BYTES, buf.length - TAG_BYTES),
    tag: buf.subarray(buf.length - TAG_BYTES),
  });
}

function openWithKey(parts: BundleParts, key: Buffer): Result<Uint8Array, AtlasError> {
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, parts.iv, { authTagLength: 16 });
    decipher.setAAD(parts.header);
    decipher.setAuthTag(parts.tag);
    return ok(new Uint8Array(Buffer.concat([decipher.update(parts.body), decipher.final()])));
  } catch {
    // GCM cannot distinguish a wrong passphrase from a corrupted file — and saying so is more
    // useful than guessing, because the two have completely different remedies.
    return err(
      atlasError(
        'validation_failed',
        'could not decrypt: either the passphrase is wrong or the file has been altered',
      ),
    );
  }
}

export function decryptBundle(
  data: Uint8Array,
  passphrase: string,
): Result<Uint8Array, AtlasError> {
  const parts = splitBundle(data);
  if (isErr(parts)) return parts;

  let key: Buffer | null = null;
  try {
    key = scryptSync(passphrase.normalize('NFKC'), parts.value.salt, KEY_BYTES, SCRYPT);
    return openWithKey(parts.value, key);
  } catch {
    return err(
      atlasError(
        'validation_failed',
        'could not decrypt: either the passphrase is wrong or the file has been altered',
      ),
    );
  } finally {
    key?.fill(0);
  }
}

/**
 * The same opening, with the key derivation off the event loop.
 *
 * scrypt at this cost holds a core for a quarter-second. A sync pull can face a remote full of
 * files that each demand one derivation, and the core serves the desk and the phone from this
 * same thread — synchronously, the machine would freeze for the length of the list. The
 * parameters are the synchronous ones', so a bundle opens identically either way.
 */
export async function decryptBundleAsync(
  data: Uint8Array,
  passphrase: string,
): Promise<Result<Uint8Array, AtlasError>> {
  const parts = splitBundle(data);
  if (isErr(parts)) return parts;

  let key: Buffer | null = null;
  try {
    key = await new Promise<Buffer>((resolve, reject) =>
      scrypt(passphrase.normalize('NFKC'), parts.value.salt, KEY_BYTES, SCRYPT, (e, derived) =>
        e ? reject(e) : resolve(derived),
      ),
    );
    return openWithKey(parts.value, key);
  } catch {
    return err(
      atlasError(
        'validation_failed',
        'could not decrypt: either the passphrase is wrong or the file has been altered',
      ),
    );
  } finally {
    key?.fill(0);
  }
}
