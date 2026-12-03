/**
 * Database handle.
 *
 * SQLite through SQLite3 Multiple Ciphers (`better-sqlite3-multiple-ciphers`): the same SQLite,
 * with the whole file encrypted (ChaCha20-Poly1305 per page) under the data key (`keyring.ts`).
 * A copy of the file, a backup or the WAL beside it is unreadable without that key. The native
 * module ships prebuilt inside the package (Node-API), so nothing is compiled on install — which
 * matters on Windows machines without a C++ build toolchain (ARCHITECTURE §9).
 *
 * `:memory:` databases (tests, dry runs) are not keyed: there is no file to protect.
 */

import Database from 'better-sqlite3-multiple-ciphers';
import { mkdirSync, openSync, readSync, closeSync } from 'node:fs';
import { dirname } from 'node:path';
import { type Result, ok, err, atlasError, type AtlasError } from '@atlas/contracts';

export type SqlValue = string | number | bigint | null | Uint8Array;
export type Row = Record<string, SqlValue>;

export interface DbOptions {
  /** ':memory:' for tests. */
  readonly path: string;
  readonly readOnly?: boolean;
  /** WAL is unsafe on network/synced filesystems; tests use :memory: and skip it. */
  readonly wal?: boolean;
  /** The data key (32 bytes). A file database is encrypted with it; a plaintext one is encrypted in place on open. */
  readonly key?: Buffer | null;
}

type Statement = Database.Statement;

/** Whether a file is a plaintext SQLite database: its first sixteen bytes say so in the clear. */
export function isPlaintextSqlite(path: string): boolean {
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw e;
  }
  try {
    const head = Buffer.alloc(16);
    const read = readSync(fd, head, 0, 16, 0);
    return read === 16 && head.toString('latin1') === 'SQLite format 3\u0000';
  } finally {
    closeSync(fd);
  }
}

/** Key a fresh handle; a wrong key shows itself on the first read, not later. */
function applyKey(db: Database.Database, key: Buffer): void {
  db.pragma(`key = "x'${key.toString('hex')}'"`);
  db.prepare('SELECT count(*) AS n FROM sqlite_master').get();
}

/**
 * A database written before encryption existed: encrypted in place, once. Rekeying is not done in
 * WAL mode, so the journal is switched off for it and back afterwards.
 */
export function encryptFileInPlace(path: string, key: Buffer): void {
  const db = new Database(path);
  try {
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.pragma('journal_mode = DELETE');
    db.pragma(`rekey = "x'${key.toString('hex')}'"`);
  } finally {
    db.close();
  }
}

export class Db {
  readonly #db: Database.Database;
  readonly #stmts = new Map<string, Statement>();
  /**
   * Statements executed since the handle opened.
   *
   * One integer increment on a path that already crosses into SQLite, so the cost is not
   * measurable — and it makes N+1 query patterns *testable* rather than a thing someone has to
   * notice. A planner that quietly starts issuing four hundred queries per mission build is a
   * regression no wall-clock assertion catches reliably on a fast machine.
   */
  #queries = 0;
  readonly #options: DbOptions;
  #txDepth = 0;

  constructor(options: DbOptions) {
    this.#options = options;
    const file = options.path !== ':memory:';
    if (file) mkdirSync(dirname(options.path), { recursive: true });
    if (file && options.key && !options.readOnly && isPlaintextSqlite(options.path)) encryptFileInPlace(options.path, options.key);
    this.#db = new Database(options.path, { readonly: options.readOnly ?? false });
    try {
      if (file && options.key) applyKey(this.#db, options.key);
      this.#applyPragmas();
    } catch (e) {
      // The handle is already open at this point. Opening a file that is not a SQLite
      // database throws here, on the first PRAGMA — and on Windows an unclosed handle keeps
      // an OS lock on the file, so the caller could not even delete it afterwards.
      try {
        this.#db.close();
      } catch {
        // nothing more we can do
      }
      throw e;
    }
  }

  #applyPragmas(): void {
    const memory = this.#options.path === ':memory:';
    // foreign_keys must be on for the RESTRICT/CASCADE policy in DATA_MODEL §4 to mean anything.
    this.#db.exec('PRAGMA foreign_keys = ON');
    if (!memory && this.#options.wal !== false) {
      this.#db.exec('PRAGMA journal_mode = WAL');
      // NORMAL is the right trade with WAL: durable across process crash, and we additionally
      // hold an append-only event log plus nightly backups.
      this.#db.exec('PRAGMA synchronous = NORMAL');
    }
    this.#db.exec('PRAGMA busy_timeout = 5000');
    this.#db.exec('PRAGMA temp_store = MEMORY');
    this.#db.exec('PRAGMA cache_size = -32000'); // ~32 MB
  }

  /** Prepared statements are cached: the hot loops here re-run the same SQL constantly. */
  #prepare(sql: string): Statement {
    let s = this.#stmts.get(sql);
    if (!s) {
      s = this.#db.prepare(sql);
      this.#stmts.set(sql, s);
    }
    return s;
  }

  exec(sql: string): void {
    this.#db.exec(sql);
  }

  /** Statements executed since this handle opened. See `#queries`. */
  get queryCount(): number {
    return this.#queries;
  }

  resetQueryCount(): void {
    this.#queries = 0;
  }

  run(sql: string, params: SqlValue[] = []): { changes: number; lastInsertRowid: number } {
    this.#queries++;
    const r = this.#prepare(sql).run(...bind(params));
    return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
  }

  get<T = Row>(sql: string, params: SqlValue[] = []): T | undefined {
    this.#queries++;
    return this.#prepare(sql).get(...bind(params)) as T | undefined;
  }

  all<T = Row>(sql: string, params: SqlValue[] = []): T[] {
    this.#queries++;
    return this.#prepare(sql).all(...bind(params)) as T[];
  }

  pluck<T extends SqlValue>(sql: string, params: SqlValue[] = []): T | undefined {
    // Counted by the get() below, not here.
    const row = this.get<Row>(sql, params);
    if (!row) return undefined;
    return Object.values(row)[0] as T;
  }

  /**
   * Transaction with SAVEPOINT-based nesting.
   *
   * Nesting matters: a service use-case opens a transaction, and the repositories it calls
   * open their own. Without savepoints the inner COMMIT would end the outer transaction and
   * a later failure would leave a half-written student model.
   */
  transaction<T>(fn: () => T): T {
    const depth = this.#txDepth++;
    const name = `sp_${depth}`;
    this.#db.exec(depth === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${name}`);
    try {
      const result = fn();
      this.#db.exec(depth === 0 ? 'COMMIT' : `RELEASE ${name}`);
      return result;
    } catch (e) {
      try {
        this.#db.exec(depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${name}; RELEASE ${name}`);
      } catch {
        // A rollback failure means the connection is already unusable; surface the original.
      }
      throw e;
    } finally {
      this.#txDepth--;
    }
  }

  get inTransaction(): boolean {
    return this.#txDepth > 0;
  }

  /** `PRAGMA integrity_check` — run on boot and before every backup. */
  integrityCheck(): Result<true, AtlasError> {
    const rows = this.all<{ integrity_check: string }>('PRAGMA integrity_check');
    const first = rows[0]?.integrity_check;
    return first === 'ok'
      ? ok(true)
      : err(
          atlasError('corrupt_data', 'SQLite integrity check failed', {
            details: { report: rows.map((r) => r.integrity_check) },
          }),
        );
  }

  tableNames(): string[] {
    return this.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    ).map((r) => r.name);
  }

  close(): void {
    this.#stmts.clear();
    this.#db.close();
  }

  /** Escape hatch for backup, which needs the raw handle. */
  get raw(): Database.Database {
    return this.#db;
  }
}

/** The driver binds Buffers, not bare Uint8Arrays. */
function bind(params: SqlValue[]): unknown[] {
  return params.map((p) => (p instanceof Uint8Array && !Buffer.isBuffer(p) ? Buffer.from(p.buffer, p.byteOffset, p.byteLength) : p));
}

export function openDb(options: DbOptions): Db {
  return new Db(options);
}
