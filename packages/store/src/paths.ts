/**
 * Where the student's data lives, and how we notice when it disappears.
 *
 * The location matters more than it looks. Three candidate locations were rejected:
 *
 *   %APPDATA%        — cleaning tools and "free up space" habits wipe it wholesale
 *   Desktop/Documents — often OneDrive-redirected, and OneDrive sync on top of SQLite WAL is a
 *                       documented corruption path
 *   %LOCALAPPDATA%   — same wipe risk as %APPDATA%
 *
 * So the default is a visible folder in the user's own home, outside every synced folder:
 * %USERPROFILE%\ATLAS-data. It needs no elevation, belongs to that Windows user alone, no cleaning
 * tool targets it, and it is obvious enough that it will not be deleted by accident.
 *
 * The second half of the problem is worse than the first. If the data directory is ever wiped,
 * a naive application starts up, finds no database, creates an empty one, and cheerfully
 * reports zero courses — the student's entire history silently replaced by a fresh install.
 * `DataGuard` makes that impossible: a small registry kept under a *different* root records
 * what the store last contained, so a single folder wipe cannot erase both the data and the
 * evidence that data existed.
 */

import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  mkdirSync,
  existsSync,
  readFileSync,
  writeFileSync,
  statSync,
  readdirSync,
} from 'node:fs';
import {
  ok,
  err,
  atlasError,
  instant,
  newId,
  type Result,
  type AtlasError,
  type IsoInstant,
} from '@atlas/contracts';

// --- locations --------------------------------------------------------------

/**
 * Default data directory.
 * Override with the ATLAS_DATA_DIR environment variable — that is the single knob.
 */
export function defaultDataDir(): string {
  const env = process.env.ATLAS_DATA_DIR?.trim();
  if (env) return resolve(env);

  if (process.platform === 'win32') {
    // Deliberately not %APPDATA%, not %LOCALAPPDATA%, not a OneDrive-redirected folder.
    return join(homedir(), 'ATLAS-data');
  }
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'Atlas');
  }
  return join(process.env.XDG_DATA_HOME ?? join(homedir(), '.local', 'share'), 'atlas');
}

/**
 * The guard registry, kept under the *user profile root* rather than inside the data
 * directory. Two different roots means one folder wipe cannot destroy both the data and the
 * record that the data existed.
 */
export function registryPath(): string {
  const env = process.env.ATLAS_REGISTRY_DIR?.trim();
  const dir = env ? resolve(env) : join(homedir(), '.atlas');
  return join(dir, 'registry.json');
}

export const dbPathFor = (dataDir: string): string => join(dataDir, 'atlas.db');
export const blobDirFor = (dataDir: string): string => join(dataDir, 'blobs');
export const backupDirFor = (dataDir: string): string => join(dataDir, 'backups');
export const exportDirFor = (dataDir: string): string => join(dataDir, 'export');

/**
 * Where portable exports go **by default: outside the data directory**.
 *
 * An export written inside the folder it protects is destroyed by the very event it exists
 * for. Backups live beside the database because they defend against corruption and mistakes
 * *within* a working install; an export defends against losing the install itself, so it must
 * not share its fate.
 *
 * OneDrive is the preferred target when present. The sync risk that rules OneDrive out for the
 * live database does not apply here at all — a bundle is a static archive written once, and
 * syncing it is precisely the point: it becomes an off-machine copy for free.
 */
export function defaultExportDir(): string {
  const env = process.env.ATLAS_EXPORT_DIR?.trim();
  if (env) return resolve(env);

  const oneDrive = process.env.OneDrive?.trim() || process.env.OneDriveConsumer?.trim();
  if (oneDrive && existsSync(oneDrive)) return join(oneDrive, 'Atlas Backups');

  return join(homedir(), 'Atlas Backups');
}

// --- the guard --------------------------------------------------------------

export interface RegistryEntry {
  readonly installId: string;
  readonly dataDir: string;
  readonly dbPath: string;
  /** Event-log head at last clean shutdown or checkpoint — the "how much did we have" marker. */
  readonly eventHead: number;
  readonly schemaVersion: number;
  readonly lastSeenAt: IsoInstant;
  readonly dbByteSize: number;
}

export interface Registry {
  readonly version: 1;
  readonly entries: Record<string, RegistryEntry>;
}

const EMPTY_REGISTRY: Registry = { version: 1, entries: {} };

export function readRegistry(): Registry {
  const path = registryPath();
  if (!existsSync(path)) return EMPTY_REGISTRY;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Registry;
    if (parsed?.version !== 1 || typeof parsed.entries !== 'object') return EMPTY_REGISTRY;
    return parsed;
  } catch {
    // A corrupt registry must never block startup — it is a safety net, not a dependency.
    return EMPTY_REGISTRY;
  }
}

export function writeRegistry(registry: Registry): void {
  const path = registryPath();
  try {
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, JSON.stringify(registry, null, 2), 'utf8');
  } catch {
    // Best effort. Failing to write the safety net must not stop the student working.
  }
}

export function recordSeen(entry: Omit<RegistryEntry, 'lastSeenAt'>): void {
  const registry = readRegistry();
  writeRegistry({
    version: 1,
    entries: {
      ...registry.entries,
      [normaliseKey(entry.dataDir)]: { ...entry, lastSeenAt: instant(Date.now()) },
    },
  });
}

export const lookupRegistry = (dataDir: string): RegistryEntry | undefined =>
  readRegistry().entries[normaliseKey(dataDir)];

const normaliseKey = (dir: string): string => resolve(dir).toLowerCase();

/** What the guard concluded about a data directory before we opened anything. */
export type GuardVerdict =
  | { readonly kind: 'fresh_install'; readonly dataDir: string }
  | { readonly kind: 'healthy'; readonly dataDir: string; readonly known: RegistryEntry }
  | {
      readonly kind: 'data_missing';
      readonly dataDir: string;
      readonly known: RegistryEntry;
      readonly backups: readonly string[];
    };

/**
 * Decide whether the data directory looks like it lost its contents.
 *
 * The signal we trust is: the registry says this directory previously held a database with
 * real history, and now the database file is absent or empty. That is exactly the shape of a
 * folder wipe, and it is the one case where starting fresh would be a data-loss event
 * disguised as a successful launch.
 */
export function inspectDataDir(dataDir: string): GuardVerdict {
  const known = lookupRegistry(dataDir);
  const dbPath = dbPathFor(dataDir);
  const dbExists = existsSync(dbPath);
  const dbSize = dbExists ? safeSize(dbPath) : 0;

  if (!known) return { kind: 'fresh_install', dataDir };

  // Previously had real history, now the file is gone or truncated to nothing.
  const hadHistory = known.eventHead > 0;
  if (hadHistory && (!dbExists || dbSize === 0)) {
    return { kind: 'data_missing', dataDir, known, backups: listBackups(dataDir) };
  }
  return { kind: 'healthy', dataDir, known };
}

/**
 * Turn a `data_missing` verdict into a loud, actionable error.
 *
 * Refusing to open is the correct behaviour here. Creating an empty database would report
 * "0 courses, 0 attempts" as though that were the truth, and the student would have no way to
 * tell a wipe from a fresh install until far too late.
 */
export function guardError(verdict: Extract<GuardVerdict, { kind: 'data_missing' }>): AtlasError {
  const { known, backups, dataDir } = verdict;
  const backupNote = backups.length
    ? `${backups.length} backup(s) found in ${backupDirFor(dataDir)} — newest: ${backups[0]}`
    : `no backups found in ${backupDirFor(dataDir)}`;

  return atlasError(
    'corrupt_data',
    `Student data appears to be missing. ATLAS last saw ${known.eventHead} recorded events at ` +
      `${known.dbPath} on ${known.lastSeenAt}, but the database is now absent or empty. ` +
      `Refusing to start with an empty database, because that would look like a fresh install ` +
      `rather than data loss. ${backupNote}. ` +
      `To restore, run: atlas restore --from <backup>. ` +
      `To deliberately start over, run with ATLAS_ALLOW_EMPTY=1.`,
    {
      details: {
        dataDir,
        dbPath: known.dbPath,
        lastSeenAt: known.lastSeenAt,
        lastEventHead: known.eventHead,
        backups,
      },
      retryable: false,
    },
  );
}

/** Explicit opt-out, so the student can still deliberately start over. */
export const allowEmptyOverride = (): boolean => process.env.ATLAS_ALLOW_EMPTY === '1';

export function listBackups(dataDir: string): string[] {
  const dir = backupDirFor(dataDir);
  if (!existsSync(dir)) return [];
  try {
    // Backups are named with a sortable timestamp, so reverse-lexicographic is newest-first.
    return readdirSync(dir)
      .filter((f) => f.endsWith('.db') || f.endsWith('.atlasbundle'))
      .sort()
      .reverse();
  } catch {
    return [];
  }
}

function safeSize(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

export function ensureDataDirs(dataDir: string): Result<string, AtlasError> {
  try {
    for (const d of [dataDir, blobDirFor(dataDir), backupDirFor(dataDir), exportDirFor(dataDir)]) {
      mkdirSync(d, { recursive: true });
    }
    return ok(dataDir);
  } catch (e) {
    return err(
      atlasError('storage_failure', `could not create data directory at ${dataDir}`, {
        details: { dataDir, hint: 'set ATLAS_DATA_DIR to a writable location' },
        cause: e,
      }),
    );
  }
}

export const newInstallId = (): string => newId<'BackupId'>();
