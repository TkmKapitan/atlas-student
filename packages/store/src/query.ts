/**
 * Safe query construction.
 *
 * SQLite cannot bind identifiers — only values — so table names, column names, sort direction
 * and LIMIT must be assembled as text. That is precisely where injection lives, so every one
 * of them is validated against a closed set here rather than trusted anywhere else:
 *
 *   table      must be a known table in the schema
 *   column     must exist on that table (read back from PRAGMA table_info)
 *   operator   must be one of a fixed enum
 *   direction  must be 'asc' | 'desc'
 *   limit      coerced to a bounded non-negative integer
 *   values     ALWAYS bound as parameters, never interpolated
 *
 * The repository exposes no free-form SQL-string API at all. A caller cannot pass a `where`
 * clause even if they want to, which means no future code path can accidentally forward user
 * input into one. Genuinely complex read-only queries go through `Db` directly with
 * developer-authored SQL and bound parameters — a deliberate, greppable choice rather than an
 * open door.
 */

import { atlasError, err, ok, type AtlasError, type Result } from '@atlas/contracts';
import type { SqlValue } from './db.ts';

export const COMPARATORS = [
  'eq',
  'ne',
  'lt',
  'lte',
  'gt',
  'gte',
  'like',
  'in',
  'notIn',
  'isNull',
  'isNotNull',
] as const;
export type Comparator = (typeof COMPARATORS)[number];

const SQL_OP: Readonly<Record<Comparator, string>> = {
  eq: '=',
  ne: '<>',
  lt: '<',
  lte: '<=',
  gt: '>',
  gte: '>=',
  like: 'LIKE',
  in: 'IN',
  notIn: 'NOT IN',
  isNull: 'IS NULL',
  isNotNull: 'IS NOT NULL',
};

export interface Criterion {
  readonly column: string;
  readonly op: Comparator;
  readonly value?: SqlValue | readonly SqlValue[];
}

/** Either explicit criteria, or the common case: a map of column to required value. */
export type Criteria = readonly Criterion[] | Readonly<Record<string, SqlValue>>;

export interface OrderSpec {
  readonly column: string;
  readonly direction?: 'asc' | 'desc';
}

export interface FindOptions {
  readonly includeDeleted?: boolean;
  readonly orderBy?: OrderSpec | readonly OrderSpec[];
  readonly limit?: number;
  readonly offset?: number;
}

export interface CompiledQuery {
  readonly whereSql: string;
  readonly orderSql: string;
  readonly limitSql: string;
  readonly params: SqlValue[];
}

/** Hard ceiling so a bad caller cannot ask for the entire database in one page. */
export const MAX_LIMIT = 10_000;

const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Validate an identifier twice over: it must look like an identifier *and* be a member of the
 * known set. The shape check alone would not stop a valid-looking but wrong column; the
 * membership check alone would be fooled by a set that was itself built from user input.
 */
export function checkIdentifier(
  name: string,
  known: ReadonlySet<string>,
  what: string,
): Result<string, AtlasError> {
  if (typeof name !== 'string' || !IDENTIFIER_RE.test(name) || name.length > 64) {
    return err(
      atlasError('validation_failed', `invalid ${what} name`, { details: { name: String(name).slice(0, 64) } }),
    );
  }
  if (!known.has(name)) {
    return err(atlasError('validation_failed', `unknown ${what}: ${name}`, { details: { name } }));
  }
  return ok(name);
}

export function normaliseCriteria(criteria: Criteria): Criterion[] {
  if (Array.isArray(criteria)) return [...(criteria as readonly Criterion[])];
  return Object.entries(criteria as Record<string, SqlValue>).map(([column, value]) => ({
    column,
    op: value === null ? ('isNull' as const) : ('eq' as const),
    ...(value === null ? {} : { value }),
  }));
}

export function compile(
  criteria: Criteria,
  options: FindOptions,
  columns: ReadonlySet<string>,
  managed: boolean,
): Result<CompiledQuery, AtlasError> {
  const clauses: string[] = [];
  const params: SqlValue[] = [];

  for (const c of normaliseCriteria(criteria)) {
    const col = checkIdentifier(c.column, columns, 'column');
    if (!col.ok) return col;

    if (!COMPARATORS.includes(c.op)) {
      return err(atlasError('validation_failed', `invalid operator: ${String(c.op)}`));
    }
    const op = SQL_OP[c.op];

    if (c.op === 'isNull' || c.op === 'isNotNull') {
      clauses.push(`${col.value} ${op}`);
      continue;
    }

    if (c.op === 'in' || c.op === 'notIn') {
      const list = Array.isArray(c.value) ? (c.value as readonly SqlValue[]) : [];
      if (list.length === 0) {
        // `IN ()` is a syntax error in SQLite, and an empty set should match nothing (or
        // everything, for NOT IN) rather than blow up.
        clauses.push(c.op === 'in' ? '0' : '1');
        continue;
      }
      if (list.length > 1000) {
        return err(atlasError('validation_failed', 'IN list is too large (max 1000)'));
      }
      clauses.push(`${col.value} ${op} (${list.map(() => '?').join(', ')})`);
      params.push(...list);
      continue;
    }

    if (c.value === undefined || Array.isArray(c.value)) {
      return err(
        atlasError('validation_failed', `operator "${c.op}" requires a single scalar value`, {
          details: { column: c.column },
        }),
      );
    }
    clauses.push(`${col.value} ${op} ?`);
    params.push(c.value as SqlValue);
  }

  if (managed && !options.includeDeleted) clauses.push('deleted_at IS NULL');

  const orderSpecs = options.orderBy
    ? Array.isArray(options.orderBy)
      ? (options.orderBy as readonly OrderSpec[])
      : [options.orderBy as OrderSpec]
    : [];

  const orderParts: string[] = [];
  for (const spec of orderSpecs) {
    const col = checkIdentifier(spec.column, columns, 'column');
    if (!col.ok) return col;
    const dir = spec.direction ?? 'asc';
    if (dir !== 'asc' && dir !== 'desc') {
      return err(atlasError('validation_failed', `invalid sort direction: ${String(dir)}`));
    }
    orderParts.push(`${col.value} ${dir === 'desc' ? 'DESC' : 'ASC'}`);
  }

  const limit = boundedInt(options.limit, MAX_LIMIT);
  const offset = boundedInt(options.offset, Number.MAX_SAFE_INTEGER);
  if (options.limit !== undefined && limit === null) {
    return err(atlasError('validation_failed', 'limit must be a non-negative integer'));
  }
  if (options.offset !== undefined && offset === null) {
    return err(atlasError('validation_failed', 'offset must be a non-negative integer'));
  }

  let limitSql = '';
  if (limit !== null) limitSql += ` LIMIT ${limit}`;
  // SQLite requires LIMIT before OFFSET; supply the ceiling when only an offset was given.
  if (offset !== null) limitSql += `${limit === null ? ` LIMIT ${MAX_LIMIT}` : ''} OFFSET ${offset}`;

  return ok({
    whereSql: clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '',
    orderSql: orderParts.length ? ` ORDER BY ${orderParts.join(', ')}` : '',
    limitSql,
    params,
  });
}

function boundedInt(value: number | undefined, max: number): number | null {
  if (value === undefined) return null;
  if (!Number.isInteger(value) || value < 0 || value > max) return null;
  return value;
}
