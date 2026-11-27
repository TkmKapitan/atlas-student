/**
 * The Store — the single object the rest of ATLAS talks to for persistence.
 *
 * Nothing above this module may execute SQL. Repositories are created lazily against the real
 * column set read back from SQLite, so a repository can never drift from the migration that
 * created its table.
 */

import { join } from 'node:path';
import { isErr, ok, err, atlasError, type Result, type AtlasError } from '@atlas/contracts';
import { Db, openDb, isPlaintextSqlite, encryptFileInPlace, type DbOptions } from './db.ts';
import { dataKey, KEY_FILE } from './keyring.ts';
import { SecretStore } from './secrets.ts';
import { existsSync, readdirSync } from 'node:fs';
import { migrate, currentVersion, SCHEMA_VERSION } from './schema/migrate.ts';
import { DATA_CLASS } from './schema/data-class.ts';
import { TableRepository, columnsOf, type DbRow } from './repository.ts';
import { EventWriter } from './events.ts';
import { BlobStore } from './blobs.ts';
import {
  defaultDataDir,
  dbPathFor,
  blobDirFor,
  ensureDataDirs,
  inspectDataDir,
  guardError,
  allowEmptyOverride,
  recordSeen,
  newInstallId,
  type GuardVerdict,
} from './paths.ts';

export interface StoreOptions {
  /** Directory holding atlas.db, blobs/, backups/. Defaults to %USERPROFILE%\ATLAS-data on Windows. */
  readonly dataDir?: string;
  /** Use ':memory:' for tests. Overrides dataDir for the database only. */
  readonly dbPath?: string;
  readonly readOnly?: boolean;
  readonly wal?: boolean;
  /** Skip automatic migration; used by the migration tests. */
  readonly noMigrate?: boolean;
  /**
   * Skip the missing-data guard. Only for in-memory stores and tests — a real launch must
   * never bypass it silently, or a wiped folder looks exactly like a fresh install.
   */
  readonly skipGuard?: boolean;
}

export class Store {
  readonly db: Db;
  readonly events: EventWriter;
  readonly blobs: BlobStore;
  /** API keys and the like: sealed under the data key in a file of their own, never in a table. */
  readonly secrets: SecretStore;
  readonly dataDir: string;

  readonly #repos = new Map<string, TableRepository>();

  readonly #installId: string;
  #persistent: boolean;

  /** The data key the database, the blobs and the backups are encrypted with (null in memory). */
  readonly key: Buffer | null;

  private constructor(db: Db, dataDir: string, installId: string, persistent: boolean, key: Buffer | null) {
    this.key = key;
    this.db = db;
    this.dataDir = dataDir;
    this.#installId = installId;
    this.#persistent = persistent;
    this.events = new EventWriter(db);
    this.blobs = new BlobStore(blobDirFor(dataDir), key);
    this.secrets = new SecretStore(persistent ? dataDir : null, key);
  }

  static open(options: StoreOptions = {}): Result<Store, AtlasError> {
    const dataDir = options.dataDir ?? defaultDataDir();
    const inMemory = options.dbPath === ':memory:';
    const persistent = !inMemory;

    // The guard runs BEFORE anything is created, so a wiped folder is caught while the
    // evidence still points at data loss rather than at an innocent empty directory.
    let verdict: GuardVerdict | null = null;
    if (persistent && !options.skipGuard) {
      verdict = inspectDataDir(dataDir);
      if (verdict.kind === 'data_missing' && !allowEmptyOverride()) {
        return err(guardError(verdict));
      }
    }

    if (persistent) {
      const dirs = ensureDataDirs(dataDir);
      if (isErr(dirs)) return dirs;
    }

    // The data key: opened from this folder's key file, or made now for a folder that has none.
    let key: Buffer | null = null;
    if (persistent) {
      const path = options.dbPath ?? dbPathFor(dataDir);
      // A database that is already encrypted, with no key beside it, is not given a new one.
      if (existsSync(path) && !isPlaintextSqlite(path) && !existsSync(join(dataDir, KEY_FILE))) {
        return err(
          atlasError('forbidden', 'the key for this data folder is missing — put atlas.key back, or unlock the folder with your recovery password', {
            details: { reason: 'key_missing', dataDir },
          }),
        );
      }
      const k = dataKey(dataDir);
      if (isErr(k)) return k;
      key = k.value.key;
    }

    const dbOptions: DbOptions = {
      path: options.dbPath ?? dbPathFor(dataDir),
      key,
      ...(options.readOnly !== undefined ? { readOnly: options.readOnly } : {}),
      ...(options.wal !== undefined ? { wal: options.wal } : {}),
    };

    let db: Db;
    try {
      db = openDb(dbOptions);
    } catch (e) {
      return err(
        atlasError('storage_failure', `could not open database at ${dbOptions.path}`, {
          details: { path: dbOptions.path, hint: 'set ATLAS_DATA_DIR to a writable location' },
          cause: e,
        }),
      );
    }

    if (!options.noMigrate) {
      const m = migrate(db);
      if (isErr(m)) {
        db.close();
        return m;
      }
    }

    const installId =
      verdict?.kind === 'healthy' ? verdict.known.installId : newInstallId();
    // Backups written before encryption are encrypted now, so no plain copy is left behind.
    if (persistent && key) {
      const dir = join(dataDir, 'backups');
      if (existsSync(dir)) {
        for (const name of readdirSync(dir)) {
          const file = join(dir, name);
          if (name.endsWith('.db') && isPlaintextSqlite(file)) {
            try {
              encryptFileInPlace(file, key);
            } catch {
              /* a locked or broken backup is left as it is; the next open tries again */
            }
          }
        }
      }
    }

    const store = new Store(db, dataDir, installId, persistent, key);
    store.checkpointRegistry();
    return ok(store);
  }

  /** Open an in-memory store with the schema applied. For tests and dry runs. */
  static memory(): Store {
    const r = Store.open({
      dbPath: ':memory:',
      dataDir: join(defaultDataDir(), '.ephemeral'),
      skipGuard: true,
    });
    if (isErr(r)) throw new Error(`failed to open in-memory store: ${r.error.message}`);
    return r.value;
  }

  /**
   * Record what this store currently holds, under a different root than the data itself.
   * Called on open and on close, so the "how much did we have" marker stays current without
   * writing on every mutation.
   */
  checkpointRegistry(): void {
    if (!this.#persistent) return;
    try {
      recordSeen({
        installId: this.#installId,
        dataDir: this.dataDir,
        dbPath: dbPathFor(this.dataDir),
        eventHead: this.events.head(),
        schemaVersion: this.schemaVersion,
        dbByteSize: 0,
      });
    } catch {
      // The safety net must never break the application it protects.
    }
  }

  get installId(): string {
    return this.#installId;
  }

  /**
   * Repository for a table. Typed by the caller:
   *   `store.repo<CourseRow>('course')`
   */
  repo<TRow extends DbRow = DbRow>(table: string): TableRepository<TRow> {
    let r = this.#repos.get(table);
    if (!r) {
      if (!DATA_CLASS[table]) {
        throw new Error(`unknown table "${table}" — add it to schema/data-class.ts`);
      }
      const managed = columnsOf(this.db, table).has('deleted_at');
      r = new TableRepository(this.db, table, columnsOf(this.db, table), managed);
      this.#repos.set(table, r);
    }
    return r as TableRepository<TRow>;
  }

  get schemaVersion(): number {
    return currentVersion(this.db);
  }

  get expectedSchemaVersion(): number {
    return SCHEMA_VERSION;
  }

  /** Run several repository operations atomically. */
  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn);
  }

  healthCheck(): Result<{ schemaVersion: number; tables: number; events: number }, AtlasError> {
    const integrity = this.db.integrityCheck();
    if (isErr(integrity)) return integrity;
    return ok({
      schemaVersion: this.schemaVersion,
      tables: this.db.tableNames().length,
      events: this.events.count(),
    });
  }

  close(): void {
    this.checkpointRegistry();
    this.db.close();
  }
}

export { defaultDataDir };
