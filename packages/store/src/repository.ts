/**
 * Generic table repository.
 *
 * Every student-data write in ATLAS goes through this class. It owns five invariants that
 * would otherwise be a matter of developer discipline:
 *
 *   1. every mutation emits an `event_log` row in the same transaction   (audit, §50)
 *   2. `version` increments and is checked on update                     (optimistic locking)
 *   3. `identity`-class rows can never be hard-deleted, by anyone        (§49)
 *   4. `deleted_at` is filtered from every read unless explicitly asked  (soft delete)
 *   5. no caller can supply SQL — only validated identifiers and bound values (§57)
 *
 * Rows are handled in database (snake_case) shape. Typed domain repositories sit on top and
 * map to the camelCase contract types; keeping the mapping in one thin layer means the SQL
 * stays legible and the type boundary stays honest.
 */

import {
  newId,
  ok,
  err,
  atlasError,
  type Result,
  type AtlasError,
  type IsoInstant,
} from '@atlas/contracts';
import type { Db, SqlValue } from './db.ts';
import { EventWriter, type MutationContext } from './events.ts';
import { DATA_CLASS, isHardDeletable } from './schema/data-class.ts';
import {
  compile,
  checkIdentifier,
  type Criteria,
  type FindOptions,
  type OrderSpec,
} from './query.ts';

export type DbRow = Record<string, SqlValue>;
export type { Criteria, FindOptions, OrderSpec };

export class TableRepository<TRow extends DbRow = DbRow> {
  protected readonly events: EventWriter;
  protected readonly db: Db;
  /** Table name; also the `entity_kind` used in the event log. */
  readonly table: string;
  /** Columns that exist on the table, read back from SQLite so this cannot drift. */
  readonly #columns: ReadonlySet<string>;
  /** Whether the table has created_at/updated_at/version/deleted_at bookkeeping columns. */
  readonly #managed: boolean;

  constructor(db: Db, table: string, columns: ReadonlySet<string>, managed = true) {
    if (!DATA_CLASS[table]) {
      throw new Error(
        `table "${table}" has no data class; add it to schema/data-class.ts before using it`,
      );
    }
    this.db = db;
    this.table = table;
    this.#columns = columns;
    this.#managed = managed;
    this.events = new EventWriter(db);
  }

  get dataClass() {
    return DATA_CLASS[this.table]!;
  }

  get columns(): ReadonlySet<string> {
    return this.#columns;
  }

  // --- reads ---------------------------------------------------------------

  findById(id: string, opts: FindOptions = {}): TRow | undefined {
    const q = compile({ id }, opts, this.#columns, this.#managed);
    if (!q.ok) return undefined;
    return this.db.get<TRow>(`SELECT * FROM ${this.table}${q.value.whereSql}`, q.value.params);
  }

  /**
   * Find rows matching validated criteria.
   *
   * There is deliberately no overload taking a SQL string. Returns a Result rather than
   * throwing so a bad column name surfaces as a handled error at the call site.
   */
  find(criteria: Criteria = {}, opts: FindOptions = {}): Result<TRow[], AtlasError> {
    const q = compile(criteria, opts, this.#columns, this.#managed);
    if (!q.ok) return q;
    const { whereSql, orderSql, limitSql, params } = q.value;
    return ok(
      this.db.all<TRow>(`SELECT * FROM ${this.table}${whereSql}${orderSql}${limitSql}`, params),
    );
  }

  /** Convenience for reads where a malformed query is a programmer error, not a user error. */
  findOrThrow(criteria: Criteria = {}, opts: FindOptions = {}): TRow[] {
    const r = this.find(criteria, opts);
    if (!r.ok) throw new Error(`${this.table}.find: ${r.error.message}`);
    return r.value;
  }

  findOne(criteria: Criteria, opts: FindOptions = {}): TRow | undefined {
    const r = this.find(criteria, { ...opts, limit: 1 });
    return r.ok ? r.value[0] : undefined;
  }

  findAll(opts: FindOptions = {}): TRow[] {
    return this.findOrThrow({}, opts);
  }

  count(criteria: Criteria = {}, opts: FindOptions = {}): number {
    const q = compile(criteria, opts, this.#columns, this.#managed);
    if (!q.ok) return 0;
    return (
      this.db.pluck<number>(
        `SELECT COUNT(*) AS c FROM ${this.table}${q.value.whereSql}`,
        q.value.params,
      ) ?? 0
    );
  }

  exists(id: string): boolean {
    return this.findById(id) !== undefined;
  }

  // --- writes --------------------------------------------------------------

  insert(ctx: MutationContext, values: Partial<TRow>): Result<TRow, AtlasError> {
    const id = (values.id as string | undefined) ?? newId();
    const row: DbRow = { ...(values as DbRow), id };
    if (this.#managed) {
      row.created_at = (values.created_at as string) ?? ctx.now;
      row.updated_at = ctx.now;
      row.version = 1;
    }

    const validated = this.#validateColumns(row);
    if (!validated.ok) return validated;

    const keys = Object.keys(row);
    const sql = `INSERT INTO ${this.table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`;

    try {
      return ok(
        this.events.mutate(
          ctx,
          {
            eventKind: `${this.table}.created`,
            entityKind: this.table,
            entityId: id,
            payload: { id },
            snapshot: row as Record<string, unknown>,
            version: 1,
          },
          () => {
            this.db.run(sql, keys.map((k) => row[k] as SqlValue));
            return this.findById(id)!;
          },
        ),
      );
    } catch (e) {
      return err(this.#sqlError(e, 'insert'));
    }
  }

  /**
   * Update by id. When `expectedVersion` is supplied the write fails on mismatch rather than
   * clobbering a concurrent change — which matters because the desktop client, the phone and
   * the background job runner all write to the same row.
   */
  update(
    ctx: MutationContext,
    id: string,
    patch: Partial<TRow>,
    expectedVersion?: number,
  ): Result<TRow, AtlasError> {
    const existing = this.findById(id, { includeDeleted: true });
    if (!existing) {
      return err(atlasError('not_found', `${this.table} ${id} not found`, { details: { id } }));
    }
    if (expectedVersion !== undefined && Number(existing.version) !== expectedVersion) {
      return err(
        atlasError('version_mismatch', `${this.table} ${id} was modified by someone else`, {
          details: { expected: expectedVersion, actual: Number(existing.version) },
        }),
      );
    }

    const changes: DbRow = { ...(patch as DbRow) };
    delete changes.id;
    delete changes.created_at;
    const nextVersion = this.#managed ? Number(existing.version ?? 1) + 1 : 1;
    if (this.#managed) {
      changes.updated_at = ctx.now;
      changes.version = nextVersion;
    }

    const validated = this.#validateColumns(changes);
    if (!validated.ok) return validated;

    const keys = Object.keys(changes);
    if (keys.length === 0) return ok(existing);

    const sql = `UPDATE ${this.table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`;
    const before = pickChanged(existing, changes);

    try {
      return ok(
        this.events.mutate(
          ctx,
          {
            eventKind: `${this.table}.updated`,
            entityKind: this.table,
            entityId: id,
            payload: { before, after: changes },
            snapshot: { ...existing, ...changes } as Record<string, unknown>,
            version: nextVersion,
          },
          () => {
            this.db.run(sql, [...keys.map((k) => changes[k] as SqlValue), id]);
            return this.findById(id, { includeDeleted: true })!;
          },
        ),
      );
    } catch (e) {
      return err(this.#sqlError(e, 'update'));
    }
  }

  /** The only delete available for identity- and material-class data. Always recoverable. */
  softDelete(ctx: MutationContext, id: string, reason?: string): Result<true, AtlasError> {
    if (!this.#managed) {
      return err(
        atlasError('unsupported', `${this.table} has no deleted_at column; use hardDelete`),
      );
    }
    const existing = this.findById(id);
    if (!existing) {
      return err(atlasError('not_found', `${this.table} ${id} not found`, { details: { id } }));
    }
    const nextVersion = Number(existing.version ?? 1) + 1;
    try {
      this.events.mutate(
        ctx,
        {
          eventKind: `${this.table}.soft_deleted`,
          entityKind: this.table,
          entityId: id,
          payload: reason ? { reason } : {},
          snapshot: { ...existing, deleted_at: ctx.now } as Record<string, unknown>,
          version: nextVersion,
        },
        () => {
          this.db.run(
            `UPDATE ${this.table} SET deleted_at = ?, updated_at = ?, version = ? WHERE id = ?`,
            [ctx.now, ctx.now, nextVersion, id],
          );
        },
      );
      return ok(true);
    } catch (e) {
      return err(this.#sqlError(e, 'softDelete'));
    }
  }

  restore(ctx: MutationContext, id: string): Result<TRow, AtlasError> {
    const existing = this.findById(id, { includeDeleted: true });
    if (!existing) {
      return err(atlasError('not_found', `${this.table} ${id} not found`, { details: { id } }));
    }
    return this.update(ctx, id, { deleted_at: null } as unknown as Partial<TRow>);
  }

  /**
   * Permanent removal. Refused for `identity` and `material` classes — including when the
   * caller is the student, and unconditionally when the caller is an AI worker (§49).
   */
  hardDelete(ctx: MutationContext, id: string): Result<true, AtlasError> {
    if (!isHardDeletable(this.table)) {
      return err(
        atlasError(
          'protected_history',
          `${this.table} is ${this.dataClass}-class data and cannot be permanently deleted; use softDelete`,
          { details: { table: this.table, dataClass: this.dataClass } },
        ),
      );
    }
    if (ctx.actor === 'ai') {
      return err(
        atlasError('forbidden', 'AI workers may not permanently delete data', {
          details: { table: this.table },
        }),
      );
    }
    try {
      this.events.mutate(
        ctx,
        { eventKind: `${this.table}.deleted`, entityKind: this.table, entityId: id },
        () => {
          this.db.run(`DELETE FROM ${this.table} WHERE id = ?`, [id]);
        },
      );
      return ok(true);
    } catch (e) {
      return err(this.#sqlError(e, 'hardDelete'));
    }
  }

  /** Insert or update on a natural key, e.g. `mastery(node_id)`. */
  upsertBy(
    ctx: MutationContext,
    keyColumn: string,
    keyValue: SqlValue,
    values: Partial<TRow>,
  ): Result<TRow, AtlasError> {
    const col = checkIdentifier(keyColumn, this.#columns, 'column');
    if (!col.ok) return col;

    const existing = this.findOne({ [col.value]: keyValue } as Criteria);
    return existing
      ? this.update(ctx, String(existing.id), values)
      : this.insert(ctx, { ...values, [col.value]: keyValue } as Partial<TRow>);
  }

  // --- helpers -------------------------------------------------------------

  #validateColumns(row: DbRow): Result<true, AtlasError> {
    const bad = Object.keys(row).filter((k) => !this.#columns.has(k));
    if (bad.length) {
      return err(
        atlasError('validation_failed', `unknown column(s) on ${this.table}: ${bad.join(', ')}`, {
          details: { table: this.table, columns: bad },
        }),
      );
    }
    return ok(true);
  }

  #sqlError(e: unknown, op: string): AtlasError {
    const message = e instanceof Error ? e.message : String(e);
    const kind = /FOREIGN KEY|CHECK constraint|NOT NULL|UNIQUE/i.test(message)
      ? 'constraint_violation'
      : 'storage_failure';
    return atlasError(kind, `${this.table}.${op} failed: ${message}`, {
      details: { table: this.table, op },
      cause: e,
    });
  }
}

function pickChanged(existing: DbRow, changes: DbRow): DbRow {
  const out: DbRow = {};
  for (const k of Object.keys(changes)) {
    if (k === 'updated_at' || k === 'version') continue;
    out[k] = existing[k] ?? null;
  }
  return out;
}

/** Read a table's real column set from SQLite, so repositories cannot drift from the schema. */
export function columnsOf(db: Db, table: string): ReadonlySet<string> {
  if (!DATA_CLASS[table]) throw new Error(`unknown table "${table}"`);
  // `table` is a member of the known schema set, never caller-supplied text.
  const rows = db.all<{ name: string }>(`PRAGMA table_info(${table})`);
  if (rows.length === 0) throw new Error(`table "${table}" does not exist`);
  return new Set(rows.map((r) => r.name));
}

export interface Timestamped {
  created_at: IsoInstant;
  updated_at: IsoInstant;
  version: number;
  deleted_at: IsoInstant | null;
}
