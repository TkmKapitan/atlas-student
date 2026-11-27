/** Small shared helpers for the service layer. */

import { err, isErr, type AtlasError, type Result } from '@atlas/contracts';

/**
 * Run a fallible operation inside a transaction, rolling back on a returned error.
 *
 * Without this, a use-case that returns `err(...)` from inside `store.transaction` would
 * **commit** whatever it had already written — the failure path would silently persist a
 * half-finished change. Throwing is the only thing SQLite treats as a rollback signal, so the
 * error is smuggled out through a private exception type and converted back at the boundary.
 */
class TransactionAbort extends Error {
  readonly atlasError: AtlasError;
  constructor(atlasError: AtlasError) {
    super(atlasError.message);
    this.name = 'TransactionAbort';
    this.atlasError = atlasError;
  }
}

export function txResult<T>(
  store: { transaction<R>(fn: () => R): R },
  fn: () => Result<T, AtlasError>,
): Result<T, AtlasError> {
  try {
    return store.transaction(() => {
      const r = fn();
      if (isErr(r)) throw new TransactionAbort(r.error);
      return r;
    });
  } catch (e) {
    if (e instanceof TransactionAbort) return err(e.atlasError);
    throw e;
  }
}

export function slugify(text: string): string {
  const map: Record<string, string> = {
    ç: 'c', Ç: 'c', ğ: 'g', Ğ: 'g', ı: 'i', İ: 'i',
    ö: 'o', Ö: 'o', ş: 's', Ş: 's', ü: 'u', Ü: 'u',
  };
  return (
    text
      .replace(/[çÇğĞıİöÖşŞüÜ]/g, (c) => map[c] ?? c)
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'topic'
  );
}

export function parseJson<T>(text: unknown, fallback: T): T {
  if (typeof text !== 'string' || text.length === 0) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

export const num = (v: unknown, fallback = 0): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

export const str = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

/** Group an array by a derived key. */
export function groupBy<T, K>(items: readonly T[], key: (item: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = out.get(k);
    if (list) list.push(item);
    else out.set(k, [item]);
  }
  return out;
}
