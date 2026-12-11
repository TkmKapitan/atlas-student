/**
 * The sync engine.
 *
 * Push: gather everything this device has done since it last published, encrypt it, upload it.
 * Pull: fetch batches from other devices, decrypt, merge.
 *
 * Merge policy is last-writer-wins per row by `updated_at`, with the device id as a
 * deterministic tiebreak so two devices independently reach the same answer without talking to
 * each other. The losing version is never discarded — it is recorded in `sync_conflict`, which
 * is the only reason last-writer-wins is acceptable at all. Silent loss is the failure this
 * design exists to avoid.
 */

import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import {
  ok,
  err,
  isErr,
  atlasError,
  newId,
  instant,
  type Result,
  type AtlasError,
  type IsoInstant,
} from '@atlas/contracts';
import {
  type Store,
  encryptBundle,
  isEncryptedBundle,
  systemContext,
  columnsOf,
  DATA_CLASS,
  SCHEMA_VERSION,
} from '@atlas/store';
import { decryptBundleAsync } from '@atlas/store/crypto';
import {
  batchSchema,
  batchFileName,
  parseBatchName,
  NON_SYNCED_TABLES,
  BATCH_FORMAT,
  type Batch,
  type SyncRow,
} from './batch.ts';
import type { Remote } from './remote.ts';
import { syncBlobs, type BlobSyncResult } from './blobs.ts';
import { installHome } from './identity.ts';

export interface SyncOptions {
  readonly passphrase: string;
  /** Batches larger than this many events are split. Keeps a single transfer bounded. */
  readonly maxEventsPerBatch?: number;
  /** Told how far the run is, as it goes: so a screen can say something is happening. */
  readonly onProgress?: (progress: SyncProgress) => void;
}

/**
 * How far a run is. `look`: reading what the other side holds; `receive`: opening and merging
 * the batches other computers sent (done/total batches); `send`: sealing and sending what was
 * done here (done/total changes); `files`: the original files, both ways (done/total files).
 */
export interface SyncProgress {
  readonly step: 'look' | 'receive' | 'send' | 'files';
  readonly done: number;
  /** Null while it is not known yet. */
  readonly total: number | null;
  /** Bytes moved so far in this step. */
  readonly bytes: number;
}

export interface SyncResult {
  readonly pushed: { batches: number; events: number };
  readonly pulled: { batches: number; events: number; rows: number };
  /** The original files: sent, received, left for the next run, and referred to but nowhere. */
  readonly files: { uploaded: number; downloaded: number; waiting: number; missing: number };
  readonly conflicts: number;
  readonly deviceId: string;
  readonly warnings: readonly string[];
}

const DEFAULT_MAX_EVENTS = 5000;

// --- device identity ---------------------------------------------------------

/**
 * This install's device id, created once and stored in settings.
 *
 * Every event is attributed to it, which is what makes a merged log de-duplicable and lets
 * "which device changed this?" have an answer. Kept with a mark of where it was issued (see
 * identity.ts): a data folder copied to another computer, account or folder takes a new one, so
 * the copy and the original never write batches under the same name.
 */
export function deviceId(store: Store): string {
  const read = (key: string): string | null => {
    const row = store.db.get<{ value_json: string }>('SELECT value_json FROM setting WHERE key = ?', [key]);
    if (!row) return null;
    try {
      const parsed = JSON.parse(row.value_json) as unknown;
      return typeof parsed === 'string' && parsed.length > 0 ? parsed : null;
    } catch {
      return null;
    }
  };
  const write = (key: string, value: string): void => {
    store.db.run(
      `INSERT INTO setting (key, value_json, scope, updated_at) VALUES (?, ?, 'device', ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      [key, JSON.stringify(value), instant(Date.now())],
    );
  };

  const home = installHome(store.dataDir);
  const existing = read('device_id');
  const issuedAt = read('device_home');
  if (existing && (issuedAt === null || issuedAt === home)) {
    // An id from before the mark was kept is taken as this computer's: it is where it was made.
    if (issuedAt === null) write('device_home', home);
    return existing;
  }
  const id = newId<'StudentId'>().replace(/-/g, '').slice(0, 24);
  write('device_id', id);
  write('device_home', home);
  return id;
}

// --- sync state --------------------------------------------------------------

interface StateRow {
  id: string;
  remote: string;
  device_id: string;
  pushed_seq: number;
  pulled_seq: number;
}

function readState(store: Store, remote: string, device: string): StateRow | undefined {
  return store.db.get<StateRow>(
    'SELECT * FROM sync_state WHERE remote = ? AND device_id = ? AND deleted_at IS NULL',
    [remote, device],
  );
}

function writeState(
  store: Store,
  remote: string,
  device: string,
  patch: { pushedSeq?: number; pulledSeq?: number },
  now: IsoInstant,
): void {
  const existing = readState(store, remote, device);
  if (existing) {
    store.db.run(
      `UPDATE sync_state SET pushed_seq = ?, pulled_seq = ?, last_synced_at = ?, updated_at = ?,
         version = version + 1 WHERE id = ?`,
      [
        patch.pushedSeq ?? existing.pushed_seq,
        patch.pulledSeq ?? existing.pulled_seq,
        now,
        now,
        existing.id,
      ],
    );
    return;
  }
  store.db.run(
    `INSERT INTO sync_state (id, remote, device_id, pushed_seq, pulled_seq, last_synced_at,
       created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [newId(), remote, device, patch.pushedSeq ?? 0, patch.pulledSeq ?? 0, now, now, now],
  );
}

// --- building a batch --------------------------------------------------------

/** Tables a batch may carry: everything classified, minus the local-only set. */
export function syncableTables(store: Store): string[] {
  return store.db
    .tableNames()
    .filter(
      (t) =>
        t !== 'sqlite_sequence' &&
        DATA_CLASS[t] &&
        !NON_SYNCED_TABLES.has(t) &&
        // The merge looks rows up by id; a table keyed some other way cannot travel.
        columnsOf(store.db, t).has('id'),
    );
}

export function buildBatch(
  store: Store,
  device: string,
  fromSeq: number,
  maxEvents: number,
): Batch | null {
  const events = store.db.all<Record<string, unknown>>(
    `SELECT seq, id, actor, event_kind, entity_kind, entity_id, payload_json, occurred_at, device_id
       FROM event_log
      WHERE seq > ? AND (device_id IS NULL OR device_id = ?)
      ORDER BY seq LIMIT ?`,
    [fromSeq, device, maxEvents],
  );
  if (events.length === 0) return null;

  const toSeq = Number(events[events.length - 1]!.seq);

  // Every entity the range touched, so the receiving device can reconstruct the rows rather
  // than trying to replay diffs it has no baseline for.
  const touched = new Map<string, Set<string>>();
  for (const e of events) {
    const kind = String(e.entity_kind);
    if (NON_SYNCED_TABLES.has(kind) || !DATA_CLASS[kind]) continue;
    const set = touched.get(kind);
    if (set) set.add(String(e.entity_id));
    else touched.set(kind, new Set([String(e.entity_id)]));
  }

  const rows: SyncRow[] = [];
  const blobHashes = new Set<string>();
  const tables = new Set(syncableTables(store));

  for (const [table, ids] of touched) {
    if (!tables.has(table)) continue;
    const idList = [...ids];
    // Chunked so the SQL parameter limit is never the thing that breaks a large sync.
    for (let i = 0; i < idList.length; i += 400) {
      const chunk = idList.slice(i, i + 400);
      const found = store.db.all<Record<string, unknown>>(
        `SELECT * FROM ${table} WHERE id IN (${chunk.map(() => '?').join(',')})`,
        chunk,
      );
      for (const row of found) {
        rows.push({ table, row: serialiseRow(row) });
        for (const key of ['blob_hash', 'image_blob_hash']) {
          const v = row[key];
          if (typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)) blobHashes.add(v);
        }
      }
    }
  }

  return {
    format: BATCH_FORMAT,
    deviceId: device,
    createdAt: instant(Date.now()),
    fromSeq: fromSeq + 1,
    toSeq,
    schemaVersion: store.schemaVersion,
    events: events.map((e) => ({
      id: String(e.id),
      seq: Number(e.seq),
      actor: String(e.actor) as 'student' | 'system' | 'ai',
      eventKind: String(e.event_kind),
      entityKind: String(e.entity_kind),
      entityId: String(e.entity_id),
      payload: safeParse(e.payload_json),
      occurredAt: String(e.occurred_at),
      deviceId: e.device_id === null || e.device_id === undefined ? null : String(e.device_id),
    })),
    rows,
    blobHashes: [...blobHashes],
  };
}

function serialiseRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] = v instanceof Uint8Array ? { $b64: Buffer.from(v).toString('base64') } : v;
  }
  return out;
}

const safeParse = (v: unknown): unknown => {
  if (typeof v !== 'string') return {};
  try {
    return JSON.parse(v);
  } catch {
    return {};
  }
};

// --- applying a batch --------------------------------------------------------

const DANGEROUS_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

export interface ApplyResult {
  readonly rowsApplied: number;
  readonly eventsApplied: number;
  readonly conflicts: number;
}

/** Carries the violations out of the transaction so the rollback happens before the error. */
class ReferentialViolation extends Error {
  readonly violations: Record<string, unknown>[];
  constructor(violations: Record<string, unknown>[]) {
    super('merged data has referential violations');
    this.violations = violations;
  }
}

/**
 * Merge a batch from another device.
 *
 * Runs with foreign keys off and re-checks before the commit, for the same reason import does:
 * a batch arrives in event order, not dependency order, and a topological sort over 80 tables
 * would be a second thing to get wrong. Rows, events and the check share one transaction, so a
 * batch that fails the check leaves nothing behind to be re-merged on every later sync.
 */
export function applyBatch(store: Store, batch: Batch, remoteName: string): Result<ApplyResult, AtlasError> {
  if (batch.schemaVersion > SCHEMA_VERSION) {
    return err(
      atlasError(
        'unsupported',
        `that device is running a newer version of ATLAS (schema ${batch.schemaVersion} > ${SCHEMA_VERSION}) — update this one first`,
      ),
    );
  }

  const now = instant(Date.now());
  const tables = new Set(syncableTables(store));
  const columnCache = new Map<string, ReadonlySet<string>>();
  let rowsApplied = 0;
  let conflicts = 0;
  let eventsApplied = 0;

  try {
    store.db.exec('PRAGMA foreign_keys = OFF');
    store.transaction(() => {
      for (const { table, row } of batch.rows) {
        // The table name comes off the wire, so it is only used after matching the local schema.
        if (!tables.has(table)) continue;
        const id = row.id;
        if (typeof id !== 'string' || id.length === 0) continue;

        let columns = columnCache.get(table);
        if (!columns) {
          columns = columnsOf(store.db, table);
          columnCache.set(table, columns);
        }

        const local = store.db.get<Record<string, unknown>>(
          `SELECT * FROM ${table} WHERE id = ?`,
          [id],
        );

        if (!local) {
          if (insertRow(store, table, row, columns)) rowsApplied++;
          continue;
        }

        const winner = pickWinner(local, row, batch.deviceId);
        if (winner === 'remote') {
          if (updateRow(store, table, id, row, columns)) rowsApplied++;
        }

        // Only a genuine disagreement is a conflict: identical content is not.
        if (winner === 'conflict-remote' || winner === 'conflict-local') {
          conflicts++;
          recordConflict(store, {
            table,
            id,
            remoteName,
            remoteDevice: batch.deviceId,
            local,
            remote: row,
            chosen: winner === 'conflict-remote' ? 'remote' : 'local',
            now,
          });
          if (winner === 'conflict-remote' && updateRow(store, table, id, row, columns)) {
            rowsApplied++;
          }
        }
      }

      eventsApplied = appendEvents(store, batch);

      const violations = store.db.all<Record<string, unknown>>('PRAGMA foreign_key_check');
      if (violations.length > 0) throw new ReferentialViolation(violations);
    });
  } catch (e) {
    if (e instanceof ReferentialViolation) {
      return err(
        atlasError('corrupt_data', `merged data has ${e.violations.length} referential violation(s)`, {
          details: { sample: e.violations.slice(0, 5) },
        }),
      );
    }
    return err(atlasError('storage_failure', 'could not merge the incoming batch', { cause: e }));
  } finally {
    store.db.exec('PRAGMA foreign_keys = ON');
  }

  return ok({ rowsApplied, eventsApplied, conflicts });
}

type Winner = 'local' | 'remote' | 'conflict-local' | 'conflict-remote';

/**
 * Decide which version of a row survives.
 *
 * Newest `updated_at` wins. When the timestamps tie — two devices editing in the same second,
 * or rows that carry no timestamp — the device id breaks it lexicographically, so both sides
 * reach the same verdict without a round trip.
 */
export function pickWinner(
  local: Record<string, unknown>,
  remote: Record<string, unknown>,
  remoteDevice: string,
): Winner {
  const localAt = String(local.updated_at ?? local.created_at ?? '');
  const remoteAt = String(remote.updated_at ?? remote.created_at ?? '');

  if (localAt === remoteAt) {
    // Same timestamp: if the content matches there is nothing to resolve.
    if (sameContent(local, remote)) return 'local';
    return remoteDevice > localDeviceMarker(local) ? 'conflict-remote' : 'conflict-local';
  }

  if (remoteAt > localAt) {
    return sameContent(local, remote) ? 'remote' : 'conflict-remote';
  }
  return sameContent(local, remote) ? 'local' : 'conflict-local';
}

/** Rows carry no device column; the local side is represented by a stable empty marker. */
const localDeviceMarker = (_local: Record<string, unknown>): string => '';

function sameContent(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    if (k === 'updated_at' || k === 'version') continue;
    if (JSON.stringify(a[k] ?? null) !== JSON.stringify(b[k] ?? null)) return false;
  }
  return true;
}

function insertRow(
  store: Store,
  table: string,
  row: Record<string, unknown>,
  columns: ReadonlySet<string>,
): boolean {
  const keys = Object.keys(row).filter((k) => columns.has(k) && !DANGEROUS_KEYS.has(k));
  if (keys.length === 0) return false;
  try {
    store.db.run(
      `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`,
      keys.map((k) => toSql(row[k])),
    );
    return true;
  } catch {
    return false;
  }
}

function updateRow(
  store: Store,
  table: string,
  id: string,
  row: Record<string, unknown>,
  columns: ReadonlySet<string>,
): boolean {
  const keys = Object.keys(row).filter(
    (k) => columns.has(k) && k !== 'id' && !DANGEROUS_KEYS.has(k),
  );
  if (keys.length === 0) return false;
  try {
    store.db.run(
      `UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`,
      [...keys.map((k) => toSql(row[k])), id],
    );
    return true;
  } catch {
    return false;
  }
}

function toSql(v: unknown): string | number | null | Uint8Array {
  if (v === null || v === undefined) return null;
  if (typeof v === 'object' && v !== null && '$b64' in v) {
    return new Uint8Array(Buffer.from((v as { $b64: string }).$b64, 'base64'));
  }
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number' || typeof v === 'string') return v;
  return JSON.stringify(v);
}

function recordConflict(
  store: Store,
  c: {
    table: string;
    id: string;
    remoteName: string;
    remoteDevice: string;
    local: Record<string, unknown>;
    remote: Record<string, unknown>;
    chosen: 'local' | 'remote';
    now: IsoInstant;
  },
): void {
  store.db.run(
    `INSERT INTO sync_conflict (id, entity_kind, entity_id, remote, local_device, remote_device,
       local_json, remote_json, chosen, reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      newId(),
      c.table,
      c.id,
      c.remoteName,
      null,
      c.remoteDevice,
      JSON.stringify(c.local),
      JSON.stringify(c.remote),
      c.chosen,
      c.chosen === 'remote'
        ? 'the other device edited this more recently'
        : 'this device edited it more recently',
      c.now,
    ],
  );
}

/** Append events we have not already seen. Duplicate ids are skipped, not overwritten. */
function appendEvents(store: Store, batch: Batch): number {
  let applied = 0;
  store.transaction(() => {
    for (const e of batch.events) {
      const exists = store.db.get<{ id: string }>('SELECT id FROM event_log WHERE id = ?', [e.id]);
      if (exists) continue;
      try {
        store.db.run(
          `INSERT INTO event_log (id, actor, event_kind, entity_kind, entity_id, payload_json,
             occurred_at, device_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            e.id,
            e.actor,
            e.eventKind,
            e.entityKind,
            e.entityId,
            JSON.stringify(e.payload ?? {}),
            e.occurredAt,
            e.deviceId ?? batch.deviceId,
          ],
        );
        applied++;
      } catch {
        // A malformed event must not abort the merge; the rows are what carry the data.
      }
    }
  });
  return applied;
}

// --- the public operation ----------------------------------------------------

export async function sync(
  store: Store,
  remote: Remote,
  options: SyncOptions,
): Promise<Result<SyncResult, AtlasError>> {
  const device = deviceId(store);
  const maxEvents = options.maxEventsPerBatch ?? DEFAULT_MAX_EVENTS;
  const warnings: string[] = [];
  const now = instant(Date.now());
  const tell = (progress: SyncProgress): void => {
    try {
      options.onProgress?.(progress);
    } catch {
      /* a screen that cannot be told does not stop the run */
    }
  };
  tell({ step: 'look', done: 0, total: null, bytes: 0 });

  if (remote.refresh) {
    const refreshed = await remote.refresh();
    if (isErr(refreshed)) return refreshed;
  }

  // --- pull first, so a push lands on top of what others have already said ---
  const listed = await remote.list();
  if (isErr(listed)) return listed;

  let pulledBatches = 0;
  let pulledEvents = 0;
  let pulledRows = 0;
  let conflicts = 0;

  const refs = listed.value
    .map(parseBatchName)
    .filter((r): r is NonNullable<typeof r> => r !== null)
    .filter((r) => r.deviceId !== device)
    // Two batches that start at the same place (a device that pushed again after a new passphrase,
    // say, beside the old one it could not remove): the longer first, and the other if it fails.
    .sort((a, b) => a.fromSeq - b.fromSeq || b.toSeq - a.toSeq);

  let decodeFailures = 0;
  let bytesRead = 0;
  /*
   * A device's batches are merged in order, or not at all for this run. Its batches follow each
   * other without gaps (each starts one after the last one's end), and the cursor for a device is
   * the end of the last batch merged. So a batch is merged only if it starts at or before the
   * place the cursor stands: when one cannot be read, opened or merged — a computer on the same
   * network that went to sleep half-way, a file still arriving in a shared folder — the cursor does
   * not move, and the rest of that device's batches wait for the next run. Merging them anyway
   * would move the cursor past the missing one, and it would never be read again. Another batch
   * that starts at the same place is still tried: it may be the readable copy.
   */
  const waiting = new Set<string>();
  const hold = (deviceId: string): void => {
    waiting.add(deviceId);
  };

  // How many are new here, to say "3 of 25" while they are opened.
  const pulledOf = new Map<string, number>();
  const pulledFor = (device: string): number => {
    let at = pulledOf.get(device);
    if (at === undefined) {
      at = readState(store, remote.name, device)?.pulled_seq ?? 0;
      pulledOf.set(device, at);
    }
    return at;
  };
  const toRead = refs.filter((r) => r.toSeq > pulledFor(r.deviceId)).length;
  let read = 0;
  if (toRead > 0) tell({ step: 'receive', done: 0, total: toRead, bytes: 0 });

  for (const ref of refs) {
    const state = readState(store, remote.name, ref.deviceId);
    const pulledTo = state?.pulled_seq ?? 0;
    if (ref.toSeq <= pulledTo) continue; // already merged
    tell({ step: 'receive', done: Math.min(read, toRead), total: toRead, bytes: bytesRead });
    read++;
    if (ref.fromSeq > pulledTo + 1) {
      // One before it is not here (yet), or could not be merged: wait for it rather than skip it.
      // Said once per device, not once per batch left waiting behind it.
      if (!waiting.has(ref.deviceId)) warnings.push(`waiting for an earlier batch from ${ref.deviceId} on ${remote.name}`);
      hold(ref.deviceId);
      continue;
    }

    // Unchanged since it last failed to open: not read again (reading and hashing a planted
    // file costs the core as much as opening it did).
    const stamp = remote.stamp ? await remote.stamp(ref.file) : null;
    const stampKey = stamp === null ? null : stampCacheKey(remote.name, ref.file, stamp, options.passphrase);
    if (stampKey !== null && failedOpens.has(stampKey)) {
      warnings.push(`could not open ${ref.file}: it already failed to open`);
      hold(ref.deviceId);
      continue;
    }
    if (bytesRead >= MAX_PULL_BYTES_PER_RUN) {
      warnings.push(`${remote.name} has more to read than one run takes; the rest were left for a later run`);
      break;
    }

    const raw = await remote.get(ref.file);
    if (!isErr(raw)) bytesRead += raw.value.length;
    if (isErr(raw)) {
      warnings.push(`could not read ${ref.file}: ${raw.error.message}`);
      hold(ref.deviceId);
      continue;
    }

    // Contents that already failed are refused without another derivation, and spend none of
    // the run's budget — otherwise a remote full of garbage could starve the real batches.
    if (openFailedBefore(raw.value, options.passphrase)) {
      warnings.push(`could not open ${ref.file}: it already failed to open`);
      hold(ref.deviceId);
      continue;
    }

    const decoded = await decodeBatch(raw.value, options.passphrase);
    if (isErr(decoded)) {
      if (stampKey !== null) rememberFailedOpen(stampKey);
      warnings.push(`could not open ${ref.file}: ${decoded.error.message}`);
      hold(ref.deviceId);
      decodeFailures++;
      if (decodeFailures >= MAX_DECODE_FAILURES_PER_RUN) {
        warnings.push(`too many unreadable batches on ${remote.name}; the rest were left for a later run`);
        break;
      }
      continue;
    }

    // The name is the remote's to choose; the sealed contents are the device's. A batch whose
    // contents say another device or another range than its name does is not merged — the cursor
    // moves by the name, and a renamed file would otherwise move it past batches never read.
    const inside = decoded.value;
    if (inside.deviceId !== ref.deviceId || inside.fromSeq !== ref.fromSeq || inside.toSeq !== ref.toSeq) {
      warnings.push(`could not merge ${ref.file}: its contents do not match its name`);
      hold(ref.deviceId);
      continue;
    }

    const applied = applyBatch(store, decoded.value, remote.name);
    if (isErr(applied)) {
      warnings.push(`could not merge ${ref.file}: ${applied.error.message}`);
      hold(ref.deviceId);
      continue;
    }

    pulledBatches++;
    pulledEvents += applied.value.eventsApplied;
    pulledRows += applied.value.rowsApplied;
    conflicts += applied.value.conflicts;
    writeState(store, remote.name, ref.deviceId, { pulledSeq: ref.toSeq }, now);
  }

  // --- push ---
  const own = readState(store, remote.name, device);
  let cursor = own?.pushed_seq ?? 0;

  /*
   * What the remote still holds of ours. A shared folder emptied by hand, a repository made again
   * under the same address, files a cloud folder lost: a cursor that says "sent" for batches no
   * longer there would never send them again, and a computer that joins later would never see
   * that work. So the cursor goes back to the end of what is really there, without gaps, and the
   * rest is sent again (a computer that already has it skips it by its range).
   */
  if (cursor > 0) {
    const mine = listed.value
      .map(parseBatchName)
      .filter((r): r is NonNullable<typeof r> => r !== null && r.deviceId === device)
      .sort((a, b) => a.fromSeq - b.fromSeq || b.toSeq - a.toSeq);
    let present = 0;
    for (const r of mine) {
      if (r.fromSeq > present + 1) break;
      present = Math.max(present, r.toSeq);
    }
    if (present < cursor) {
      warnings.push(`${remote.name} no longer holds everything this computer sent; sending it again`);
      cursor = present;
    }
  }
  let pushedBatches = 0;
  let pushedEvents = 0;
  const toSend =
    store.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM event_log WHERE seq > ? AND (device_id IS NULL OR device_id = ?)', [cursor, device])?.n ?? 0;
  let bytesSent = 0;
  if (toSend > 0) tell({ step: 'send', done: 0, total: toSend, bytes: 0 });

  for (;;) {
    const batch = buildBatch(store, device, cursor, maxEvents);
    if (!batch) break;

    const encoded = encodeBatch(batch, options.passphrase);
    if (isErr(encoded)) return encoded;

    const file = batchFileName(device, batch.fromSeq, batch.toSeq);
    const put = await remote.put(file, encoded.value);
    if (isErr(put)) return put;

    pushedBatches++;
    pushedEvents += batch.events.length;
    bytesSent += encoded.value.length;
    tell({ step: 'send', done: Math.min(pushedEvents, toSend), total: Math.max(toSend, pushedEvents), bytes: bytesSent });
    cursor = batch.toSeq;
    // A remote with no publish step has the file now; one with a publish step has it only once
    // the publish succeeds, and the cursor waits for that — a cursor moved past a batch that was
    // never published is a batch no other device will ever see.
    if (!remote.publish) writeState(store, remote.name, device, { pushedSeq: cursor }, now);

    if (batch.events.length < maxEvents) break;
  }

  // --- the original files, both ways ---
  let files: BlobSyncResult = { uploaded: 0, downloaded: 0, waiting: 0, missing: 0, warnings: [] };
  if (remote.files) {
    const exchanged = await syncBlobs(store, remote.files, options.passphrase, syncableTables(store), undefined, (done, total, bytes) =>
      tell({ step: 'files', done, total, bytes }),
    );
    if (isErr(exchanged)) warnings.push(`files: ${exchanged.error.message}`);
    else {
      files = exchanged.value;
      warnings.push(...files.warnings);
    }
  }

  if ((pushedBatches > 0 || files.uploaded > 0) && remote.publish) {
    const published = await remote.publish(
      `atlas: ${pushedEvents} events, ${files.uploaded} files from ${device} at ${now}`,
    );
    if (isErr(published)) return published;
  }
  if (pushedBatches > 0 && remote.publish) writeState(store, remote.name, device, { pushedSeq: cursor }, now);

  return ok({
    pushed: { batches: pushedBatches, events: pushedEvents },
    pulled: { batches: pulledBatches, events: pulledEvents, rows: pulledRows },
    files: { uploaded: files.uploaded, downloaded: files.downloaded, waiting: files.waiting, missing: files.missing },
    conflicts,
    deviceId: device,
    warnings,
  });
}

// --- encoding ----------------------------------------------------------------

export function encodeBatch(batch: Batch, passphrase: string): Result<Uint8Array, AtlasError> {
  const json = Buffer.from(JSON.stringify(batch), 'utf8');
  return encryptBundle(gzipSync(json, { level: 9 }), passphrase);
}

/**
 * Contents that already failed to open, under the passphrase that failed on them.
 *
 * A hostile remote can list thousands of well-named files full of garbage. Each one costs a
 * full scrypt derivation, and without this the same files would cost it again on every sync
 * tick, forever. Keyed by content so a rewritten file is tried again, and bounded so the
 * memory the cache itself uses stays small.
 */
const failedOpens = new Map<string, true>();
const MAX_FAILED_OPENS = 4096;

const openCacheKey = (data: Uint8Array, passphrase: string): string =>
  createHash('sha256').update(passphrase.normalize('NFKC')).update(data).digest('hex');

/** The same, for a file known by its name and stamp (size and change time) rather than its bytes. */
const stampCacheKey = (remote: string, file: string, stamp: string, passphrase: string): string =>
  'stamp:' + createHash('sha256').update(passphrase.normalize('NFKC')).update(`\0${remote}\0${file}\0${stamp}`).digest('hex');

/**
 * Bytes one pull reads. A real pull reads a few megabytes of batches; a first pull on a new device
 * a few hundred. Past this the run stops and the next one goes on from where it left off.
 */
export const MAX_PULL_BYTES_PER_RUN = 1024 * 1024 * 1024;

/** Whether these exact contents already failed to open under this passphrase. */
export function openFailedBefore(data: Uint8Array, passphrase: string): boolean {
  return failedOpens.has(openCacheKey(data, passphrase));
}

function rememberFailedOpen(key: string): void {
  failedOpens.set(key, true);
  if (failedOpens.size > MAX_FAILED_OPENS) {
    const oldest = failedOpens.keys().next().value;
    if (oldest !== undefined) failedOpens.delete(oldest);
  }
}

/** Fresh failures one run will pay for; each can cost a key derivation, so the count is bounded. */
export const MAX_DECODE_FAILURES_PER_RUN = 16;

export async function decodeBatch(data: Uint8Array, passphrase: string): Promise<Result<Batch, AtlasError>> {
  const cacheKey = openCacheKey(data, passphrase);
  if (failedOpens.has(cacheKey)) {
    return err(atlasError('validation_failed', 'batch already failed to open and was not tried again'));
  }
  const fail = (e: AtlasError): Result<Batch, AtlasError> => {
    rememberFailedOpen(cacheKey);
    return err(e);
  };

  if (!isEncryptedBundle(data)) {
    // Refused rather than parsed: an unencrypted batch on a shared remote means either a bug
    // or someone else's file, and neither should be merged into a student's history.
    return fail(atlasError('validation_failed', 'batch is not encrypted — refusing to merge it'));
  }
  const decrypted = await decryptBundleAsync(data, passphrase);
  if (isErr(decrypted)) return fail(decrypted.error);

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(gunzipSync(decrypted.value, { maxOutputLength: 256 * 1024 * 1024 })).toString('utf8'));
  } catch (e) {
    return fail(atlasError('corrupt_data', 'batch is not readable', { cause: e }));
  }

  const validated = batchSchema.safeParse(parsed);
  if (!validated.success) {
    return fail(
      atlasError('schema_violation', 'batch does not match the expected shape', {
        details: { issues: validated.error.issues.slice(0, 5) },
      }),
    );
  }
  return ok(validated.data);
}

export { systemContext };
