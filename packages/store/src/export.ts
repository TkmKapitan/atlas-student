/**
 * Portable export and import (§54).
 *
 * The student must be able to leave. A bundle is a single `.atlasbundle` file (gzipped tar)
 * that is sufficient to reconstruct the entire student model on another machine — including
 * the event log, so history and audit survive the move rather than being flattened into a
 * current-state dump.
 *
 * `derived` tables are deliberately excluded: they are recomputable from identity and material
 * data by definition, and shipping them would mean a bundle could carry a stale tier
 * assignment that silently contradicts the mastery it was derived from.
 */

import { gzipSync, gunzipSync } from 'node:zlib';
import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createHash } from 'node:crypto';
import {
  ok,
  err,
  atlasError,
  isErr,
  instant,
  type Result,
  type AtlasError,
  type IsoInstant,
} from '@atlas/contracts';
import type { Store } from './store.ts';
import { Db } from './db.ts';
import { columnsOf } from './repository.ts';
import { DATA_CLASS, isExported, NEVER_EXPORTED } from './schema/data-class.ts';
import { SCHEMA_VERSION } from './schema/migrate.ts';
import { createTar, readTar, type TarEntry } from './tar.ts';
import { encryptBundle, decryptBundle, isEncryptedBundle } from './crypto.ts';

export const BUNDLE_FORMAT = 1;

export interface BundleManifest {
  readonly format: number;
  readonly schemaVersion: number;
  readonly createdAt: IsoInstant;
  readonly eventHead: number;
  readonly tables: Record<string, number>;
  readonly blobCount: number;
  /** Checksum of data.jsonl, so a truncated bundle is detected before it is trusted. */
  readonly dataChecksum: string;
}

export interface ExportResult {
  readonly path: string;
  readonly byteSize: number;
  readonly manifest: BundleManifest;
  readonly encrypted: boolean;
}

// --- export -----------------------------------------------------------------

export interface ExportOptions {
  /** When set, the bundle is encrypted with AES-256-GCM before it touches the disk. */
  readonly passphrase?: string;
  /**
   * Import only: take a bundle that is not encrypted. Off unless asked for — an unencrypted
   * bundle is one anybody could have written, and the student should know they are trusting it.
   */
  readonly allowPlaintext?: boolean;
}

/**
 * Settings that belong to this computer, not to the student: the pairing offer, the phone switch,
 * this device's sync identity, the choice about AI. They never leave in a bundle and are never
 * taken from one — a bundle carrying them would act on the desk that imports it.
 */
const derivedTables = (): string[] => Object.entries(DATA_CLASS).filter(([, c]) => c === 'derived').map(([t]) => t);

/**
 * Events that are the student's work: everything but what the system records about its own
 * rebuildable tables (the jobs a core sets up on its first start). A folder with none is fresh.
 */
export function studentEventCount(store: Store): number {
  const derived = derivedTables();
  return Number(
    store.db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM event_log WHERE NOT (actor = 'system' AND entity_kind IN (${derived.map(() => '?').join(', ')}))`,
      derived,
    )?.n ?? 0,
  );
}

/** History rows (versions, events) about a table that never leaves: they carry its contents too. */
const isAboutNeverExported = (table: string, row: Record<string, unknown>): boolean =>
  (table === 'entity_version' || table === 'event_log') && NEVER_EXPORTED.has(String(row.entity_kind));

const isDeviceSetting = (table: string, row: Record<string, unknown>): boolean =>
  table === 'setting' && (row.scope === 'device' || ['pairing_offer', 'network.phone', 'device_id', 'ai.declined'].includes(String(row.key)));

export function exportBundle(
  store: Store,
  outPath: string,
  options: ExportOptions = {},
): Result<ExportResult, AtlasError> {
  try {
    const tables = store.db
      .tableNames()
      .filter((t) => t !== 'sqlite_sequence' && DATA_CLASS[t] && isExported(t));

    const lines: string[] = [];
    const counts: Record<string, number> = {};
    const blobHashes = new Set<string>();

    for (const table of tables) {
      const rows = store.db.all<Record<string, unknown>>(`SELECT * FROM ${table}`).filter((row) => !isDeviceSetting(table, row) && !isAboutNeverExported(table, row));
      counts[table] = rows.length;
      for (const row of rows) {
        lines.push(JSON.stringify({ t: table, r: serialiseRow(row) }));
        collectBlobHashes(row, blobHashes);
      }
    }

    const dataJsonl = Buffer.from(lines.join('\n'), 'utf8');
    const dataChecksum = createHash('sha256').update(dataJsonl).digest('hex').slice(0, 32);

    const manifest: BundleManifest = {
      format: BUNDLE_FORMAT,
      schemaVersion: store.schemaVersion,
      createdAt: instant(Date.now()),
      eventHead: store.events.head(),
      tables: counts,
      blobCount: 0,
      dataChecksum,
    };

    const entries: TarEntry[] = [
      { name: 'data.jsonl', data: new Uint8Array(dataJsonl) },
    ];

    // Originals travel with the bundle — a graded handwritten answer without its photo is
    // half a record.
    const blobs = store.blobs;
    let blobCount = 0;
    for (const hash of blobHashes) {
      const blob = blobs.get(hash);
      if (blob.ok) {
        entries.push({ name: `blobs/${hash}`, data: blob.value });
        blobCount++;
      }
    }

    const finalManifest: BundleManifest = { ...manifest, blobCount };
    entries.unshift({
      name: 'manifest.json',
      data: new Uint8Array(Buffer.from(JSON.stringify(finalManifest, null, 2), 'utf8')),
    });

    const archive = gzipSync(createTar(entries), { level: 9 });

    let payload: Uint8Array = archive;
    if (options.passphrase) {
      const encrypted = encryptBundle(archive, options.passphrase);
      if (isErr(encrypted)) return encrypted;
      payload = encrypted.value;
    }

    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, payload);

    return ok({
      path: outPath,
      byteSize: payload.byteLength,
      manifest: finalManifest,
      encrypted: Boolean(options.passphrase),
    });
  } catch (e) {
    return err(atlasError('storage_failure', 'export failed', { cause: e }));
  }
}

// --- import -----------------------------------------------------------------

export interface ImportResult {
  readonly manifest: BundleManifest;
  readonly rowsImported: number;
  readonly blobsImported: number;
  readonly eventHead: number;
}

/**
 * Load a bundle into an already-migrated, empty store.
 *
 * Foreign keys are disabled during the load and re-checked afterwards, because a bundle is
 * written in table order, not dependency order — and inventing a topological sort over 80
 * tables would be a second thing to get wrong. `foreign_key_check` at the end is the honest
 * verification either way.
 */
export function importBundle(
  store: Store,
  bundlePath: string,
  options: ExportOptions = {},
): Result<ImportResult, AtlasError> {
  if (!existsSync(bundlePath)) {
    return err(atlasError('not_found', `bundle not found: ${bundlePath}`));
  }

  let raw: Uint8Array = readFileSync(bundlePath);

  if (isEncryptedBundle(raw)) {
    if (!options.passphrase) {
      return err(
        atlasError(
          'validation_failed',
          'this bundle is encrypted — supply the passphrase to import it',
        ),
      );
    }
    const decrypted = decryptBundle(raw, options.passphrase);
    if (isErr(decrypted)) return decrypted;
    raw = decrypted.value;
  } else if (!options.allowPlaintext) {
    return err(
      atlasError(
        'validation_failed',
        'this bundle is not encrypted, so anyone could have written it — import it only if you made it yourself (--allow-plaintext)',
      ),
    );
  }

  let entries: TarEntry[];
  try {
    // A bundle that inflates past this is not a term's work but a decompression bomb.
    entries = readTar(gunzipSync(raw, { maxOutputLength: 2 * 1024 * 1024 * 1024 }));
  } catch (e) {
    return err(
      atlasError('corrupt_data', `${bundlePath} is not a readable ATLAS bundle`, { cause: e }),
    );
  }

  const byName = new Map(entries.map((e) => [e.name, e.data]));

  const manifestRaw = byName.get('manifest.json');
  if (!manifestRaw) return err(atlasError('corrupt_data', 'bundle has no manifest.json'));

  let manifest: BundleManifest;
  try {
    manifest = JSON.parse(Buffer.from(manifestRaw).toString('utf8')) as BundleManifest;
  } catch (e) {
    return err(atlasError('corrupt_data', 'bundle manifest is not valid JSON', { cause: e }));
  }

  if (manifest.format !== BUNDLE_FORMAT) {
    return err(
      atlasError('unsupported', `bundle format ${manifest.format} is not supported`, {
        details: { expected: BUNDLE_FORMAT, actual: manifest.format },
      }),
    );
  }
  if (manifest.schemaVersion > SCHEMA_VERSION) {
    return err(
      atlasError(
        'unsupported',
        `bundle was created by a newer version of ATLAS (schema ${manifest.schemaVersion} > ${SCHEMA_VERSION}) — upgrade before importing`,
      ),
    );
  }

  const data = byName.get('data.jsonl');
  if (!data) return err(atlasError('corrupt_data', 'bundle has no data.jsonl'));

  const actualChecksum = createHash('sha256').update(data).digest('hex').slice(0, 32);
  if (actualChecksum !== manifest.dataChecksum) {
    return err(
      atlasError('corrupt_data', 'bundle data failed its checksum — the file is truncated or altered', {
        details: { expected: manifest.dataChecksum, actual: actualChecksum },
      }),
    );
  }

  const existingEvents = studentEventCount(store);
  if (existingEvents > 0) {
    return err(
      atlasError(
        'conflict',
        `refusing to import into a store that already holds ${existingEvents} events — import into a fresh data directory instead`,
        { details: { existingEvents } },
      ),
    );
  }

  let rowsImported = 0;
  // Column sets are read once from the live schema, not from the bundle, and cached per table.
  const columnCache = new Map<string, ReadonlySet<string>>();

  try {
    store.db.exec('PRAGMA foreign_keys = OFF');
    store.transaction(() => {
      // What the core wrote for itself on first start (its jobs) is only history of setting up:
      // it makes way, so the bundle's events keep their own numbers.
      const derived = derivedTables();
      store.db.run(`DELETE FROM event_log WHERE actor = 'system' AND entity_kind IN (${derived.map(() => '?').join(', ')})`, derived);
      const text = Buffer.from(data).toString('utf8');
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;

        const parsed = JSON.parse(line) as unknown;
        if (typeof parsed !== 'object' || parsed === null) continue;
        const { t, r } = parsed as { t?: unknown; r?: unknown };

        // The table name comes from the bundle, so it is only ever used after matching an
        // entry in the known schema — never interpolated as given.
        if (typeof t !== 'string' || !DATA_CLASS[t]) continue;
        // Nor what an export never carries (a paired phone, an AI server): a bundle is a file
        // somebody handed over, and those rows would act on this desk's behalf.
        if (!isExported(t)) continue;
        if (typeof r !== 'object' || r === null || Array.isArray(r)) continue;
        if (isDeviceSetting(t, r as Record<string, unknown>)) continue;
        if (isAboutNeverExported(t, r as Record<string, unknown>)) continue;

        let columns = columnCache.get(t);
        if (!columns) {
          columns = columnsOf(store.db, t);
          columnCache.set(t, columns);
        }

        insertRaw(store.db, t, r as Record<string, unknown>, columns);
        rowsImported++;
      }
    });
  } catch (e) {
    return err(atlasError('storage_failure', 'import failed while writing rows', { cause: e }));
  } finally {
    store.db.exec('PRAGMA foreign_keys = ON');
  }

  const violations = store.db.all<Record<string, unknown>>('PRAGMA foreign_key_check');
  if (violations.length > 0) {
    return err(
      atlasError('corrupt_data', `imported data has ${violations.length} referential integrity violation(s)`, {
        details: { sample: violations.slice(0, 5) },
      }),
    );
  }

  let blobsImported = 0;
  const blobs = store.blobs;
  for (const [name, bytes] of byName) {
    if (!name.startsWith('blobs/')) continue;
    const written = blobs.put(bytes);
    if (isErr(written)) {
      return err(atlasError('storage_failure', `could not restore blob ${name}`, { cause: written.error }));
    }
    blobsImported++;
  }

  return ok({ manifest, rowsImported, blobsImported, eventHead: store.events.head() });
}

// --- helpers ----------------------------------------------------------------

/**
 * Insert one row from a bundle.
 *
 * A bundle is **untrusted input**. It may have been edited, corrupted, or handed over by
 * someone else, and its JSON keys become SQL column names — so they are checked against the
 * real columns of the target table rather than interpolated on trust. Without this, a crafted
 * `.atlasbundle` could inject arbitrary SQL at import time.
 *
 * Unknown columns are dropped rather than rejected: a bundle from an older schema version
 * should still import, and silently ignoring a column we no longer have is the right outcome.
 */
function insertRaw(
  db: Db,
  table: string,
  row: Record<string, unknown>,
  allowedColumns: ReadonlySet<string>,
): void {
  const keys = Object.keys(row).filter(
    (k) => allowedColumns.has(k) && !DANGEROUS_KEYS.has(k),
  );
  if (keys.length === 0) return;

  const sql = `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`;
  db.run(
    sql,
    keys.map((k) => deserialiseValue(row[k])),
  );
}

/** Keys that must never reach an object literal or a query, whatever a bundle claims. */
const DANGEROUS_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/** BLOBs become base64 with a marker so they survive the JSON round-trip. */
function serialiseRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] =
      v instanceof Uint8Array
        ? { $b64: Buffer.from(v).toString('base64') }
        : typeof v === 'bigint'
          ? Number(v)
          : v;
  }
  return out;
}

function deserialiseValue(v: unknown): string | number | null | Uint8Array {
  if (v === null || v === undefined) return null;
  if (typeof v === 'object' && v !== null && '$b64' in v) {
    return new Uint8Array(Buffer.from((v as { $b64: string }).$b64, 'base64'));
  }
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number' || typeof v === 'string') return v;
  return JSON.stringify(v);
}

const BLOB_COLUMNS = new Set(['blob_hash', 'image_blob_hash']);

function collectBlobHashes(row: Record<string, unknown>, into: Set<string>): void {
  for (const [k, v] of Object.entries(row)) {
    if (BLOB_COLUMNS.has(k) && typeof v === 'string' && v.length === 64) into.add(v);
  }
}
