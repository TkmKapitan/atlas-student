/**
 * The files themselves: PDFs, photographs, clips.
 *
 * A batch carries rows, and a row only names its file by hash. That was enough while there was
 * one machine — the file was already on its disk — and it is exactly why a second machine pulled
 * every document and could open none of them. So the originals travel too, next to the batches,
 * on the same untrusted remote and under the same passphrase.
 *
 * - **Sealed one by one.** AES-256-GCM under a key derived once per run from the passphrase, so
 *   three hundred files do not cost three hundred scrypt derivations. Every file has its own IV.
 * - **Names that say nothing.** A file is stored under a keyed hash of its content hash, not the
 *   content hash itself — otherwise anyone who owns a copy of a textbook could confirm it is in the
 *   repository by hashing it.
 * - **Checked on arrival.** A downloaded file is decrypted, hashed, and kept only if the hash is the
 *   one the row asked for. A remote can withhold a file; it cannot substitute one.
 * - **Self-healing, both ways.** Every run compares the files the database refers to with the files
 *   the remote holds: what this machine has and the remote lacks goes up (a bounded amount per run,
 *   so a first upload spreads over a few runs), what the remote has and this machine lacks comes
 *   down. No bookkeeping to drift out of step.
 */

import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scryptSync } from 'node:crypto';
import { isErr, type Result, type AtlasError, ok, err, atlasError } from '@atlas/contracts';
import { type Store, columnsOf } from '@atlas/store';
import type { Remote } from './remote.ts';

const MAGIC = Buffer.from('ATLASBLB', 'ascii');
const VERSION = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = MAGIC.length + 1 + IV_BYTES;
const SUFFIX = '.atlasblob';
const HASH_RE = /^[0-9a-f]{64}$/;

/** Columns that name an original by its SHA-256. */
const BLOB_COLUMNS = ['blob_hash', 'image_blob_hash'] as const;

/** Uploaded per run at most; the rest waits for the next run. GitHub refuses a push much past this. */
export const UPLOAD_BUDGET_BYTES = 80 * 1024 * 1024;
/** GitHub refuses single files above 100 MB. */
const MAX_FILE_BYTES = 95 * 1024 * 1024;

/** One derivation per run: scrypt at the bundles' cost, with a fixed, purpose-named salt. */
const SCRYPT = { N: 131_072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 } as const;
const keyCache = new Map<string, Buffer>();

export function blobKey(passphrase: string): Buffer {
  const cacheKey = createHash('sha256').update(passphrase).digest('hex');
  const cached = keyCache.get(cacheKey);
  if (cached) return cached;
  const key = scryptSync(passphrase.normalize('NFKC'), 'atlas-sync-blob-key-v1', 32, SCRYPT);
  keyCache.set(cacheKey, key);
  return key;
}

/** The name a file has on the remote: keyed, so it cannot be computed without the passphrase. */
export function blobName(key: Buffer, hash: string): string {
  return `${createHmac('sha256', key).update(`name\0${hash}`).digest('hex').slice(0, 48)}${SUFFIX}`;
}

export function sealBlob(key: Buffer, data: Uint8Array): Uint8Array {
  const iv = randomBytes(IV_BYTES);
  const header = Buffer.concat([MAGIC, Buffer.from([VERSION]), iv]);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(header);
  const body = Buffer.concat([cipher.update(data), cipher.final()]);
  return new Uint8Array(Buffer.concat([header, body, cipher.getAuthTag()]));
}

export function openBlob(key: Buffer, sealed: Uint8Array): Result<Uint8Array, AtlasError> {
  const buf = Buffer.from(sealed.buffer, sealed.byteOffset, sealed.byteLength);
  if (buf.length < HEADER_BYTES + TAG_BYTES || !buf.subarray(0, MAGIC.length).equals(MAGIC) || buf[MAGIC.length] !== VERSION) {
    return err(atlasError('validation_failed', 'not a sealed ATLAS file'));
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, buf.subarray(MAGIC.length + 1, HEADER_BYTES));
    decipher.setAAD(buf.subarray(0, HEADER_BYTES));
    decipher.setAuthTag(buf.subarray(buf.length - TAG_BYTES));
    return ok(new Uint8Array(Buffer.concat([decipher.update(buf.subarray(HEADER_BYTES, buf.length - TAG_BYTES)), decipher.final()])));
  } catch {
    return err(atlasError('validation_failed', 'could not open a sealed file: wrong passphrase, or it was altered'));
  }
}

/** Every file the database refers to, by hash. */
export function referencedBlobs(store: Store, tables: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const table of tables) {
    const columns = columnsOf(store.db, table);
    for (const column of BLOB_COLUMNS) {
      if (!columns.has(column)) continue;
      // Table and column names come from the schema, never from input.
      const rows = store.db.all<{ h: unknown }>(
        `SELECT DISTINCT ${column} AS h FROM ${table} WHERE ${column} IS NOT NULL${columns.has('deleted_at') ? ' AND deleted_at IS NULL' : ''}`,
      );
      for (const row of rows) if (typeof row.h === 'string' && HASH_RE.test(row.h)) out.add(row.h);
    }
  }
  return out;
}

export interface BlobSyncResult {
  readonly uploaded: number;
  readonly downloaded: number;
  /** Still to upload after this run's budget. */
  readonly waiting: number;
  /** Referred to, but on neither this machine nor the remote. */
  readonly missing: number;
  readonly warnings: readonly string[];
}

export async function syncBlobs(
  store: Store,
  remote: Remote,
  passphrase: string,
  tables: readonly string[],
  budgetBytes: number = UPLOAD_BUDGET_BYTES,
): Promise<Result<BlobSyncResult, AtlasError>> {
  const listed = await remote.list();
  if (isErr(listed)) return listed;
  const present = new Set(listed.value);
  const key = blobKey(passphrase);
  const warnings: string[] = [];

  let uploaded = 0;
  let downloaded = 0;
  let waiting = 0;
  let missing = 0;
  let spent = 0;

  for (const hash of referencedBlobs(store, tables)) {
    const name = blobName(key, hash);
    const local = store.blobs.has(hash);
    const remoteHas = present.has(name);

    if (local && !remoteHas) {
      const size = store.blobs.size(hash) ?? 0;
      if (size > MAX_FILE_BYTES) {
        warnings.push(`a ${Math.round(size / 1048576)} MB file is too large for the remote and stays on this machine`);
        continue;
      }
      if (spent + size > budgetBytes && spent > 0) {
        waiting++;
        continue;
      }
      const data = store.blobs.get(hash);
      if (isErr(data)) {
        warnings.push(data.error.message);
        continue;
      }
      const put = await remote.put(name, sealBlob(key, data.value));
      if (isErr(put)) return put;
      spent += size;
      uploaded++;
    } else if (!local && remoteHas) {
      const got = await remote.get(name);
      if (isErr(got)) {
        warnings.push(got.error.message);
        continue;
      }
      const opened = openBlob(key, got.value);
      if (isErr(opened)) {
        warnings.push(opened.error.message);
        continue;
      }
      // Kept only if it is the file the row asked for.
      if (createHash('sha256').update(opened.value).digest('hex') !== hash) {
        warnings.push(`a file from the remote did not match its hash and was refused`);
        continue;
      }
      const stored = store.blobs.put(opened.value);
      if (isErr(stored)) {
        warnings.push(stored.error.message);
        continue;
      }
      downloaded++;
    } else if (!local && !remoteHas) {
      missing++;
    }
  }

  return ok({ uploaded, downloaded, waiting, missing, warnings });
}
