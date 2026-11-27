/**
 * Result — the single error-carrying type used across every module boundary.
 *
 * Exceptions are reserved for genuine programmer error (invariant violations). Anything a
 * caller can reasonably be expected to handle — a provider timeout, a schema violation, a
 * missing row — travels as a value. This is what lets `services` handle AI failure as a
 * routine branch rather than as an interruption, which is the whole basis of ARCHITECTURE §6.
 */

export type Ok<T> = { readonly ok: true; readonly value: T };
export type Err<E> = { readonly ok: false; readonly error: E };
export type Result<T, E = AtlasError> = Ok<T> | Err<E>;

export const ok = <T>(value: T): Ok<T> => ({ ok: true, value });
export const err = <E>(error: E): Err<E> => ({ ok: false, error });

export const isOk = <T, E>(r: Result<T, E>): r is Ok<T> => r.ok;
export const isErr = <T, E>(r: Result<T, E>): r is Err<E> => !r.ok;

/** Map the success value, leaving errors untouched. */
export function mapResult<T, U, E>(r: Result<T, E>, f: (value: T) => U): Result<U, E> {
  return r.ok ? ok(f(r.value)) : r;
}

/** Chain a fallible operation. */
export function flatMapResult<T, U, E>(
  r: Result<T, E>,
  f: (value: T) => Result<U, E>,
): Result<U, E> {
  return r.ok ? f(r.value) : r;
}

/** Unwrap or throw — only for tests and top-level entry points that genuinely cannot continue. */
export function unwrap<T, E>(r: Result<T, E>): T {
  if (r.ok) return r.value;
  throw new Error(`unwrap() on Err: ${JSON.stringify(r.error)}`);
}

export function unwrapOr<T, E>(r: Result<T, E>, fallback: T): T {
  return r.ok ? r.value : fallback;
}

/** Collect an array of Results into a Result of an array, failing on the first error. */
export function allResults<T, E>(rs: readonly Result<T, E>[]): Result<T[], E> {
  const out: T[] = [];
  for (const r of rs) {
    if (!r.ok) return r;
    out.push(r.value);
  }
  return ok(out);
}

// ---------------------------------------------------------------------------
// Error taxonomy
// ---------------------------------------------------------------------------

export type AtlasErrorKind =
  // storage
  | 'not_found'
  | 'conflict'
  | 'constraint_violation'
  | 'version_mismatch'
  | 'storage_failure'
  | 'migration_failure'
  | 'corrupt_data'
  // validation
  | 'validation_failed'
  | 'schema_violation'
  // policy
  | 'forbidden'
  | 'protected_history'
  | 'budget_exceeded'
  | 'data_policy_blocked'
  // ai / external
  | 'provider_unavailable'
  | 'provider_timeout'
  | 'provider_rate_limited'
  | 'provider_error'
  | 'no_route_available'
  // domain
  | 'insufficient_evidence'
  | 'unsupported'
  | 'cancelled'
  | 'internal';

export interface AtlasError {
  readonly kind: AtlasErrorKind;
  readonly message: string;
  /** Machine-readable context. Never contains secrets. */
  readonly details?: Readonly<Record<string, unknown>>;
  /** Whether a retry could plausibly succeed without any change in input. */
  readonly retryable?: boolean;
  readonly cause?: unknown;
}

export function atlasError(
  kind: AtlasErrorKind,
  message: string,
  extra: Omit<AtlasError, 'kind' | 'message'> = {},
): AtlasError {
  return { kind, message, ...extra };
}

/** Errors worth retrying automatically in the job queue. */
export const RETRYABLE_KINDS: ReadonlySet<AtlasErrorKind> = new Set([
  'provider_unavailable',
  'provider_timeout',
  'provider_rate_limited',
  'storage_failure',
]);

export function isRetryable(e: AtlasError): boolean {
  return e.retryable ?? RETRYABLE_KINDS.has(e.kind);
}
