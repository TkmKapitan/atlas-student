/**
 * Backups.
 *
 * `VACUUM INTO` is the mechanism: SQLite writes a consistent, compacted snapshot of the whole
 * database to a new file, correctly, while the database is in WAL mode and open. Copying
 * `atlas.db` with the filesystem would not be safe — the WAL may hold committed pages that the
 * main file does not yet contain, so a naive copy can be silently missing the most recent work.
 *
 * Retention is generational (daily/weekly/monthly) rather than "keep the last N". A student
 * who notices a problem three weeks late is the exact case backups exist for, and 20 hourly
 * snapshots from yesterday would all be equally useless to them.
 */

import { existsSync, statSync, rmSync, renameSync, copyFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  ok,
  err,
  atlasError,
  isErr,
  instant,
  newId,
  type Result,
  type AtlasError,
  type IsoInstant,
} from '@atlas/contracts';
import type { Store } from './store.ts';
import { openDb, isPlaintextSqlite, type Db } from './db.ts';
import { dataKey } from './keyring.ts';
import { backupDirFor, dbPathFor, ensureDataDirs } from './paths.ts';
import { currentVersion } from './schema/migrate.ts';

export type BackupKind = 'auto' | 'manual' | 'pre_migration' | 'pre_restore';

export interface BackupInfo {
  readonly file: string;
  readonly path: string;
  readonly kind: BackupKind;
  readonly createdAt: IsoInstant;
  readonly byteSize: number;
  readonly checksum: string;
  readonly schemaVersion: number;
  readonly eventHead: number;
}

const FILE_RE = /^atlas-(\d{8}T\d{6}Z)-(auto|manual|pre_migration|pre_restore)-(\d+)\.db$/;

/**
 * Take a snapshot. Returns the backup file, verified: the snapshot is reopened and its event
 * count compared against the source before it is reported as a success. An unverified backup
 * is a guess, and a guess is worse than nothing because it stops you looking for a real one.
 */
export function createBackup(store: Store, kind: BackupKind = 'manual'): Result<BackupInfo, AtlasError> {
  const dirs = ensureDataDirs(store.dataDir);
  if (isErr(dirs)) return dirs;

  const now = instant(Date.now());
  const eventHead = store.events.head();
  const schemaVersion = store.schemaVersion;
  const file = `atlas-${stamp(now)}-${kind}-${eventHead}.db`;
  const target = join(backupDirFor(store.dataDir), file);
  const temp = `${target}.partial`;

  try {
    rmSync(temp, { force: true });
    // SQLite requires forward slashes inside the SQL string literal on Windows.
    store.db.exec(`VACUUM INTO '${temp.replace(/\\/g, '/').replace(/'/g, "''")}'`);
  } catch (e) {
    rmSync(temp, { force: true });
    return err(atlasError('storage_failure', 'could not write backup snapshot', { cause: e }));
  }

  const verified = verifySnapshot(temp, eventHead, store.key);
  if (isErr(verified)) {
    rmSync(temp, { force: true });
    return verified;
  }

  try {
    // Only now does it get its real name — a `.partial` file can never be mistaken for a
    // usable backup if the process dies mid-write.
    renameSync(temp, target);
  } catch (e) {
    rmSync(temp, { force: true });
    return err(atlasError('storage_failure', 'could not finalise backup', { cause: e }));
  }

  const info: BackupInfo = {
    file,
    path: target,
    kind,
    createdAt: now,
    byteSize: statSync(target).size,
    checksum: checksumOf(target),
    schemaVersion,
    eventHead,
  };

  recordManifest(store, info);
  return ok(info);
}

function verifySnapshot(path: string, expectedEventHead: number, key: Buffer | null): Result<true, AtlasError> {
  // The handle must be closed on every path. On Windows an open SQLite handle keeps a lock on
  // the file, so a leak here would make the very next cleanup or restore fail with EPERM.
  let db: Db | null = null;
  try {
    db = openDb({ path, readOnly: true, wal: false, key: isPlaintextSqlite(path) ? null : key });
    const integrity = db.integrityCheck();
    if (isErr(integrity)) return integrity;

    const head = db.pluck<number>('SELECT COALESCE(MAX(seq), 0) AS s FROM event_log') ?? 0;
    if (head !== expectedEventHead) {
      return err(
        atlasError('corrupt_data', 'backup snapshot does not match the source database', {
          details: { expected: expectedEventHead, actual: head },
        }),
      );
    }
    return ok(true);
  } catch (e) {
    return err(atlasError('corrupt_data', 'backup snapshot could not be reopened', { cause: e }));
  } finally {
    closeQuietly(db);
  }
}

function closeQuietly(db: Db | null): void {
  try {
    db?.close();
  } catch {
    // Already closed, or never opened cleanly.
  }
}

function recordManifest(store: Store, info: BackupInfo): void {
  try {
    store.db.run(
      `INSERT INTO backup_manifest (id, path, byte_size, db_version, checksum, kind, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        newId<'BackupId'>(),
        info.path,
        info.byteSize,
        info.schemaVersion,
        info.checksum,
        info.kind === 'pre_restore' ? 'manual' : info.kind,
        info.createdAt,
      ],
    );
  } catch {
    // The manifest row is a convenience; the file on disk is the backup.
  }
}

// --- listing ----------------------------------------------------------------

export function listBackupInfo(dataDir: string): BackupInfo[] {
  const dir = backupDirFor(dataDir);
  if (!existsSync(dir)) return [];
  const out: BackupInfo[] = [];
  for (const file of readdirSync(dir)) {
    const m = FILE_RE.exec(file);
    if (!m) continue;
    const path = join(dir, file);
    out.push({
      file,
      path,
      kind: m[2] as BackupKind,
      createdAt: unstamp(m[1]!),
      byteSize: statSync(path).size,
      checksum: '',
      schemaVersion: 0,
      eventHead: Number(m[3]),
    });
  }
  return out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)); // newest first
}

// --- restore ----------------------------------------------------------------

export interface RestoreResult {
  readonly restoredFrom: string;
  readonly eventHead: number;
  readonly schemaVersion: number;
  /** Snapshot of whatever was there before, so a mistaken restore is itself reversible. */
  readonly previousBackedUpTo: string | null;
}

/**
 * Replace the live database with a backup.
 *
 * The store must be closed first. Before overwriting, whatever is currently present is itself
 * snapshotted — restoring the wrong file is an easy mistake to make while panicking, and it
 * should not be a second, permanent data-loss event.
 */
export function restoreBackup(dataDir: string, backupPath: string): Result<RestoreResult, AtlasError> {
  if (!existsSync(backupPath)) {
    return err(atlasError('not_found', `backup not found: ${backupPath}`, { details: { backupPath } }));
  }

  // Validate the candidate before touching anything live.
  let eventHead = 0;
  let schemaVersion = 0;
  let candidate: Db | null = null;
  // The key of the folder being restored into: a backup of this folder was written under it.
  let key: Buffer | null = null;
  if (!isPlaintextSqlite(backupPath)) {
    const k = dataKey(dataDir);
    if (isErr(k)) return k;
    key = k.value.key;
  }
  try {
    candidate = openDb({ path: backupPath, readOnly: true, wal: false, key });
    const integrity = candidate.integrityCheck();
    if (isErr(integrity)) return integrity;
    eventHead = candidate.pluck<number>('SELECT COALESCE(MAX(seq), 0) AS s FROM event_log') ?? 0;
    schemaVersion = currentVersion(candidate);
  } catch (e) {
    return err(
      atlasError('corrupt_data', `${backupPath} is not a readable ATLAS database`, { cause: e }),
    );
  } finally {
    closeQuietly(candidate);
  }

  const dirs = ensureDataDirs(dataDir);
  if (isErr(dirs)) return dirs;

  const live = dbPathFor(dataDir);
  let previousBackedUpTo: string | null = null;

  try {
    if (existsSync(live) && statSync(live).size > 0) {
      const safety = join(
        backupDirFor(dataDir),
        `atlas-${stamp(instant(Date.now()))}-pre_restore-0.db`,
      );
      copyFileSync(live, safety);
      previousBackedUpTo = safety;
    }
    // WAL and shared-memory sidecars belong to the old database; leaving them would corrupt
    // the restored one.
    for (const sidecar of [`${live}-wal`, `${live}-shm`]) rmSync(sidecar, { force: true });
    copyFileSync(backupPath, live);
  } catch (e) {
    return err(atlasError('storage_failure', 'restore failed while replacing the database', { cause: e }));
  }

  /*
   * A restored database numbers its new events from where the backup stopped — numbers this
   * install has already used in batches its other computers have read. Under the same device id
   * those new events would go out under names the others have already merged, and never arrive.
   * So the restored copy takes a new device id the first time it syncs (see sync's deviceId).
   */
  let restored: Db | null = null;
  try {
    restored = openDb({ path: live, wal: false, key });
    restored.run("DELETE FROM setting WHERE key IN ('device_id', 'device_home')");
  } catch {
    /* an older backup without the setting table: there is no id to forget */
  } finally {
    closeQuietly(restored);
  }

  return ok({ restoredFrom: backupPath, eventHead, schemaVersion, previousBackedUpTo });
}

// --- retention --------------------------------------------------------------

export interface RetentionPolicy {
  readonly keepDaily: number;
  readonly keepWeekly: number;
  readonly keepMonthly: number;
}

export const DEFAULT_RETENTION: RetentionPolicy = { keepDaily: 7, keepWeekly: 4, keepMonthly: 6 };

/**
 * Generational pruning. Keeps the newest backup within each recent day, then each recent week,
 * then each recent month — so history thins out with age instead of vanishing at a cliff.
 * Manual backups are never pruned; the student asked for those specifically.
 */
export function pruneBackups(
  dataDir: string,
  policy: RetentionPolicy = DEFAULT_RETENTION,
  now: IsoInstant = instant(Date.now()),
): { kept: string[]; removed: string[] } {
  const all = listBackupInfo(dataDir);
  const keep = new Set<string>();

  for (const b of all) if (b.kind === 'manual' || b.kind === 'pre_restore') keep.add(b.file);

  const auto = all.filter((b) => b.kind === 'auto' || b.kind === 'pre_migration');
  keepNewestPerBucket(auto, keep, policy.keepDaily, (d) => d.slice(0, 10)); // YYYY-MM-DD
  keepNewestPerBucket(auto, keep, policy.keepWeekly, isoWeekOf);
  keepNewestPerBucket(auto, keep, policy.keepMonthly, (d) => d.slice(0, 7)); // YYYY-MM

  const removed: string[] = [];
  for (const b of all) {
    if (keep.has(b.file)) continue;
    try {
      rmSync(b.path, { force: true });
      removed.push(b.file);
    } catch {
      keep.add(b.file);
    }
  }
  void now;
  return { kept: [...keep], removed };
}

function keepNewestPerBucket(
  backups: readonly BackupInfo[],
  keep: Set<string>,
  limit: number,
  bucketOf: (iso: string) => string,
): void {
  const seen = new Map<string, BackupInfo>();
  for (const b of backups) {
    const bucket = bucketOf(b.createdAt);
    const existing = seen.get(bucket);
    if (!existing || b.createdAt > existing.createdAt) seen.set(bucket, b);
  }
  [...seen.entries()]
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .slice(0, limit)
    .forEach(([, b]) => keep.add(b.file));
}

function isoWeekOf(iso: string): string {
  const d = new Date(iso);
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0
  d.setUTCDate(d.getUTCDate() - day);
  return d.toISOString().slice(0, 10);
}

// --- automatic backups ------------------------------------------------------

/**
 * Take an automatic snapshot if none exists for today and there is anything worth saving.
 * Called on store open, so the student never has to remember — which is the only backup
 * policy that survives contact with a real human being.
 */
export function maybeAutoBackup(
  store: Store,
  now: IsoInstant = instant(Date.now()),
): Result<BackupInfo | null, AtlasError> {
  if (store.events.head() === 0) return ok(null);

  const today = now.slice(0, 10);
  const existing = listBackupInfo(store.dataDir);
  if (existing.some((b) => b.createdAt.slice(0, 10) === today && b.kind === 'auto')) {
    return ok(null);
  }

  const created = createBackup(store, 'auto');
  if (isErr(created)) return created;
  pruneBackups(store.dataDir, DEFAULT_RETENTION, now);
  return ok(created.value);
}

// --- helpers ----------------------------------------------------------------

const stamp = (iso: IsoInstant): string => iso.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

function unstamp(s: string): IsoInstant {
  const iso = `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 11)}:${s.slice(11, 13)}:${s.slice(13, 15)}.000Z`;
  return iso as IsoInstant;
}

const checksumOf = (path: string): string =>
  createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 32);
