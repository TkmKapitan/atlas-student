/**
 * Content-addressed blob store for original files.
 *
 * Originals are never mutated and never re-encoded: a photographed solution or a syllabus PDF
 * is evidence, and re-processing it later (with a better OCR model, say) must operate on the
 * exact bytes the student supplied.
 *
 * Addressing by SHA-256 gives free deduplication — the same syllabus uploaded twice is stored
 * once — and makes an integrity check trivial.
 */

import { createHash, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync, existsSync, statSync, rmSync, readdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { ok, err, atlasError, type Result, type AtlasError } from '@atlas/contracts';

export interface BlobRef {
  readonly hash: string;
  readonly byteSize: number;
  readonly path: string;
}

/** SHA-256 hex. Anything else is not a hash this store produced. */
const HASH_RE = /^[0-9a-f]{64}$/;

/**
 * Written to a new file beside it, then renamed over it: a crash or a full disk mid-write leaves
 * the old file (or none) in place, never half of one. That matters most when a blob is encrypted
 * in place — the file being replaced is then the only copy.
 */
function writeWhole(path: string, bytes: Uint8Array): void {
  const temp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(temp, bytes, { flag: 'wx' });
    renameSync(temp, path);
  } catch (e) {
    rmSync(temp, { force: true });
    throw e;
  }
}

/**
 * On disk a blob is `ATLB` + version + IV + ciphertext + tag (AES-256-GCM under the data key, the
 * blob's own hash as associated data — a file renamed to another blob's name does not open). A
 * blob written before encryption is plain: it is read as it is, and written back encrypted.
 */
const MAGIC = Buffer.from('ATLB\u0001', 'latin1');

export class BlobStore {
  readonly #root: string;
  readonly #key: Buffer | null;

  constructor(root: string, key: Buffer | null = null) {
    this.#root = root;
    this.#key = key;
  }

  #seal(hash: string, data: Uint8Array): Uint8Array {
    if (!this.#key) return data;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.#key, iv, { authTagLength: 16 });
    cipher.setAAD(Buffer.from(hash, 'utf8'));
    const body = Buffer.concat([cipher.update(data), cipher.final()]);
    return Buffer.concat([MAGIC, iv, body, cipher.getAuthTag()]);
  }

  /** The plaintext of a stored file, and whether it was stored in the clear (from before encryption). */
  #open(hash: string, stored: Buffer): { data: Buffer; legacy: boolean } {
    if (stored.length < MAGIC.length + 28 || !stored.subarray(0, MAGIC.length).equals(MAGIC)) return { data: stored, legacy: true };
    if (!this.#key) throw new Error('this blob is encrypted and no key was given');
    const iv = stored.subarray(MAGIC.length, MAGIC.length + 12);
    const tag = stored.subarray(stored.length - 16);
    const decipher = createDecipheriv('aes-256-gcm', this.#key, iv, { authTagLength: 16 });
    decipher.setAAD(Buffer.from(hash, 'utf8'));
    decipher.setAuthTag(tag);
    return { data: Buffer.concat([decipher.update(stored.subarray(MAGIC.length + 12, stored.length - 16)), decipher.final()]), legacy: false };
  }

  private get root(): string {
    return this.#root;
  }

  /**
   * Two-character fan-out keeps directory sizes sane on Windows.
   *
   * The hash is validated rather than trusted even though it normally comes from our own
   * database: a hash is a path segment, so a value like `../../..` would escape the blob
   * store entirely. Cheap check, and it removes a whole class of problem from a value that
   * travels through bundles and imported rows.
   */
  private pathFor(hash: string): string {
    if (!HASH_RE.test(hash)) {
      throw new TypeError(`invalid blob hash: ${hash.slice(0, 32)}`);
    }
    return join(this.root, hash.slice(0, 2), hash);
  }

  static hash(data: Uint8Array): string {
    return createHash('sha256').update(data).digest('hex');
  }

  put(data: Uint8Array): Result<BlobRef, AtlasError> {
    try {
      const hash = BlobStore.hash(data);
      const path = this.pathFor(hash);
      if (!existsSync(path)) {
        mkdirSync(join(this.root, hash.slice(0, 2)), { recursive: true });
        try {
          writeWhole(path, this.#seal(hash, data));
        } catch (e) {
          // Another process stored the same bytes in the meantime: content-addressed, so that is it.
          if (!existsSync(path)) throw e;
        }
      }
      return ok({ hash, byteSize: data.byteLength, path });
    } catch (e) {
      return err(atlasError('storage_failure', 'could not write blob', { cause: e }));
    }
  }

  get(hash: string): Result<Uint8Array, AtlasError> {
    if (!HASH_RE.test(hash)) {
      return err(atlasError('validation_failed', 'invalid blob hash', { details: { hash: hash.slice(0, 32) } }));
    }
    const path = this.pathFor(hash);
    if (!existsSync(path)) {
      return err(atlasError('not_found', `blob ${hash} not found`, { details: { hash } }));
    }
    try {
      const { data, legacy } = this.#open(hash, readFileSync(path));
      // Verify on read: a silently corrupted original would poison every downstream artefact.
      const actual = BlobStore.hash(data);
      if (actual !== hash) {
        return err(
          atlasError('corrupt_data', `blob ${hash} failed its integrity check`, {
            details: { expected: hash, actual },
          }),
        );
      }
      // Written before encryption: encrypted now that it has been read and found intact.
      if (legacy && this.#key) {
        try {
          writeWhole(path, this.#seal(hash, data));
        } catch {
          /* read-only or locked: it is encrypted on a later read */
        }
      }
      return ok(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    } catch (e) {
      return err(atlasError('storage_failure', `could not read blob ${hash}`, { cause: e }));
    }
  }

  has(hash: string): boolean {
    return existsSync(this.pathFor(hash));
  }

  size(hash: string): number | null {
    const path = this.pathFor(hash);
    return existsSync(path) ? statSync(path).size : null;
  }

  /**
   * Removal is exposed but callers must first prove nothing references the blob. Deleting an
   * original that an attempt still points at would orphan a graded answer's evidence.
   */
  remove(hash: string): Result<true, AtlasError> {
    try {
      rmSync(this.pathFor(hash), { force: true });
      return ok(true);
    } catch (e) {
      return err(atlasError('storage_failure', `could not remove blob ${hash}`, { cause: e }));
    }
  }

  get rootDir(): string {
    return this.root;
  }

  /**
   * Encrypt blobs still stored in the clear (written before encryption), for up to `budgetMs`.
   * Each is read, checked against its hash and written back sealed. Returns how many were done and
   * whether any are left.
   */
  encryptLegacy(budgetMs = 2000): { encrypted: number; done: boolean } {
    if (!this.#key || !existsSync(this.root)) return { encrypted: 0, done: true };
    const started = Date.now();
    let encrypted = 0;
    for (const dir of readdirSync(this.root)) {
      const sub = join(this.root, dir);
      if (!statSync(sub).isDirectory()) continue;
      for (const name of readdirSync(sub)) {
        if (!HASH_RE.test(name)) continue;
        if (Date.now() - started > budgetMs) return { encrypted, done: false };
        const path = join(sub, name);
        const stored = readFileSync(path);
        if (stored.subarray(0, MAGIC.length).equals(MAGIC)) continue;
        if (BlobStore.hash(stored) !== name) continue; // corrupt: left for the integrity check to report
        writeWhole(path, this.#seal(name, stored));
        encrypted++;
      }
    }
    return { encrypted, done: true };
  }
}
