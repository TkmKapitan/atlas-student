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
 * - **A salt of the repository's own.** The key is derived with a random salt the first machine
 *   writes to the remote (`salt-<hex>.atlassalt`), so a guess at a passphrase has to be worked for
 *   each repository separately — one table computed in advance does not open every student's files.
 *   Each salt file has its own name, so two machines starting at once never collide: the smallest
 *   salt is the one written under, this machine remembers the one it chose, and a file is read
 *   under whichever salt it was sealed with. Files sealed before this, under the old fixed salt,
 *   are still read.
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
/** Sealed under the old fixed salt; still read. */
const VERSION_FIXED_SALT = 1;
/** Sealed under the repository's own salt. */
const VERSION = 2;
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

/** One derivation per salt and process: scrypt at the bundles' cost. */
const SCRYPT = { N: 131_072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 } as const;
const keyCache = new Map<string, Buffer>();

/** The fixed, purpose-named salt every file was sealed under before repositories had their own. */
const FIXED_SALT = 'atlas-sync-blob-key-v1';
const SALT_FILE = /^salt-([0-9a-f]{32})\.atlassalt$/;
/** Each salt costs a derivation; a remote that lists more is not given more than this. */
const MAX_SALTS = 4;
/** This machine's choice of salt, kept with its other device-only settings. */
const PIN_KEY = 'sync.blob_salt';

export function blobKey(passphrase: string, salt: string = FIXED_SALT): Buffer {
  const cacheKey = createHash('sha256').update(salt).update('\0').update(passphrase).digest('hex');
  const cached = keyCache.get(cacheKey);
  if (cached) return cached;
  const key = scryptSync(passphrase.normalize('NFKC'), salt, 32, SCRYPT);
  keyCache.set(cacheKey, key);
  return key;
}

/** The salts the remote holds files for, smallest first. */
export function remoteSalts(names: Iterable<string>): string[] {
  const out = new Set<string>();
  for (const name of names) {
    const m = SALT_FILE.exec(name);
    if (m) out.add(m[1]!);
  }
  return [...out].sort();
}

export const saltFileName = (salt: string): string => `salt-${salt}.atlassalt`;

function pinnedSalt(store: Store): string | null {
  const row = store.db.get<{ value_json: string }>('SELECT value_json FROM setting WHERE key = ?', [PIN_KEY]);
  if (!row) return null;
  try {
    const value = JSON.parse(row.value_json) as unknown;
    return typeof value === 'string' && /^[0-9a-f]{32}$/.test(value) ? value : null;
  } catch {
    return null;
  }
}

function pinSalt(store: Store, salt: string): void {
  store.db.run(
    `INSERT INTO setting (key, value_json, scope, updated_at) VALUES (?, ?, 'device', ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    [PIN_KEY, JSON.stringify(salt), new Date().toISOString()],
  );
}

/**
 * The salt this machine seals under, and the salts it reads with: its own pinned one while the
 * remote still has it (so a salt planted later does not change what new files are sealed under),
 * else the smallest the remote holds, else a new one — written to the remote with the first file.
 */
function chooseSalts(store: Store, present: ReadonlySet<string>): { write: string; read: string[]; unwritten: boolean } {
  const salts = remoteSalts(present);
  const pinned = pinnedSalt(store);
  let write: string;
  let unwritten = false;
  if (pinned !== null && salts.includes(pinned)) write = pinned;
  else if (salts.length > 0) write = salts[0]!;
  else {
    write = randomBytes(16).toString('hex');
    unwritten = true;
  }
  if (write !== pinned) pinSalt(store, write);
  return { write, read: [write, ...salts.filter((s) => s !== write).slice(0, MAX_SALTS - 1)], unwritten };
}

/** The name a file has on the remote: keyed, so it cannot be computed without the passphrase. */
export function blobName(key: Buffer, hash: string): string {
  return `${createHmac('sha256', key).update(`name\0${hash}`).digest('hex').slice(0, 48)}${SUFFIX}`;
}

export function sealBlob(key: Buffer, data: Uint8Array, version: number = VERSION): Uint8Array {
  const iv = randomBytes(IV_BYTES);
  const header = Buffer.concat([MAGIC, Buffer.from([version]), iv]);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  cipher.setAAD(header);
  const body = Buffer.concat([cipher.update(data), cipher.final()]);
  return new Uint8Array(Buffer.concat([header, body, cipher.getAuthTag()]));
}

export function openBlob(key: Buffer, sealed: Uint8Array): Result<Uint8Array, AtlasError> {
  const buf = Buffer.from(sealed.buffer, sealed.byteOffset, sealed.byteLength);
  const version = buf[MAGIC.length];
  if (buf.length < HEADER_BYTES + TAG_BYTES || !buf.subarray(0, MAGIC.length).equals(MAGIC) || (version !== VERSION && version !== VERSION_FIXED_SALT)) {
    return err(atlasError('validation_failed', 'not a sealed ATLAS file'));
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, buf.subarray(MAGIC.length + 1, HEADER_BYTES), { authTagLength: 16 });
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
  /** Told after each file sent or received: how many of those that will move, and the bytes. */
  onProgress?: (done: number, total: number, bytes: number) => void,
): Promise<Result<BlobSyncResult, AtlasError>> {
  const listed = await remote.list();
  if (isErr(listed)) return listed;
  const present = new Set(listed.value);
  const salts = chooseSalts(store, present);
  let saltUnwritten = salts.unwritten;
  const key = blobKey(passphrase, salts.write);
  // The other salts, and the old fixed one — only when the remote holds any file at all, so a new
  // repository costs one derivation.
  const otherKeys = [...present].some((n) => n.endsWith(SUFFIX))
    ? [...salts.read.filter((s) => s !== salts.write).map((s) => blobKey(passphrase, s)), blobKey(passphrase)]
    : [];
  const warnings: string[] = [];

  let uploaded = 0;
  let downloaded = 0;
  let waiting = 0;
  let missing = 0;
  let spent = 0;

  // Which way each file goes, worked out before any moves, so "3 of 12" has its 12.
  const plan: { hash: string; name: string; local: boolean; found: { name: string; key: Buffer } | null }[] = [];
  for (const hash of referencedBlobs(store, tables)) {
    const name = blobName(key, hash);
    const local = store.blobs.has(hash);
    // Under this machine's salt, or under any other the remote holds it by.
    let found: { name: string; key: Buffer } | null = present.has(name) ? { name, key } : null;
    for (const other of otherKeys) {
      if (found) break;
      const otherName = blobName(other, hash);
      if (present.has(otherName)) found = { name: otherName, key: other };
    }
    plan.push({ hash, name, local, found });
  }
  const toMove = plan.filter((p) => p.local !== (p.found !== null)).length;
  let moved = 0;
  let bytes = 0;
  const step = (size: number): void => {
    moved++;
    bytes += size;
    try {
      onProgress?.(moved, toMove, bytes);
    } catch {
      /* only a screen */
    }
  };
  if (toMove > 0) {
    try {
      onProgress?.(0, toMove, 0);
    } catch {
      /* only a screen */
    }
  }

  for (const { hash, name, local, found } of plan) {
    const remoteHas = found !== null;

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
      if (saltUnwritten) {
        // Before the first file sealed under it: a file is never on the remote without its salt.
        const wrote = await remote.put(saltFileName(salts.write), new TextEncoder().encode(`${salts.write}\n`));
        if (isErr(wrote)) return wrote;
        saltUnwritten = false;
      }
      const put = await remote.put(name, sealBlob(key, data.value));
      if (isErr(put)) return put;
      spent += size;
      uploaded++;
      step(size);
    } else if (!local && found) {
      const got = await remote.get(found.name);
      if (isErr(got)) {
        warnings.push(got.error.message);
        continue;
      }
      const opened = openBlob(found.key, got.value);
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
      step(opened.value.length);
    } else if (!local && !remoteHas) {
      missing++;
    }
  }

  return ok({ uploaded, downloaded, waiting, missing, warnings });
}
