/**
 * Sync batches.
 *
 * A batch is what one device publishes for the others: a range of the event log, plus the
 * current state of every row that range touched.
 *
 * Both halves are needed and they do different jobs. The **rows** are what actually
 * reconstructs the data on a machine that has never seen it — an event says *that* something
 * changed, not enough to rebuild it. The **events** carry the audit trail, so history and the
 * "why did mastery drop?" record survive the hop instead of being flattened into current state.
 *
 * Batches are encrypted before they leave the device, so the transport is never trusted with
 * anything but ciphertext.
 */

import { z } from 'zod';
import { instant, type IsoInstant } from '@atlas/contracts';

export const BATCH_FORMAT = 1;

/** Tables that never travel: recomputable locally, or meaningless on another device. */
export const NON_SYNCED_TABLES: ReadonlySet<string> = new Set([
  'migration',
  'sync_state',
  'entity_version',
  'backup_manifest',
  'hardware_profile',
  'model_registry',
  'benchmark_result',
  'ai_job',
  'ai_call',
  // Provider config holds api_key_ref, which names a local env var or credential entry — the
  // reference is machine-specific and syncing it would point the other device at nothing.
  'provider_config',
  // A device token is a credential for one phone talking to one machine. Replicating it would
  // let a laptop that has never met the phone answer as though it had.
  'paired_device',
  // The phone tickets this machine has already taken: meaningless anywhere else.
  'seal_nonce',
  // Settings belong to the device — its id, its pairing offer, its switches — and the table
  // is keyed by `key`, not `id`. The import guard refuses a device's own settings for the
  // same reason; a peer's settings row must not abort the merge either.
  'setting',
]);

export const syncEventSchema = z.object({
  id: z.string().min(1).max(64),
  seq: z.number().int().nonnegative(),
  actor: z.enum(['student', 'system', 'ai']),
  eventKind: z.string().max(120),
  entityKind: z.string().max(64),
  entityId: z.string().max(64),
  payload: z.unknown(),
  occurredAt: z.string().max(40),
  deviceId: z.string().max(64).nullable(),
});
export type SyncEvent = z.infer<typeof syncEventSchema>;

export const syncRowSchema = z.object({
  table: z.string().max(64),
  row: z.record(z.string(), z.unknown()),
});
export type SyncRow = z.infer<typeof syncRowSchema>;

export const batchSchema = z.object({
  format: z.literal(BATCH_FORMAT),
  deviceId: z.string().min(1).max(64),
  createdAt: z.string().max(40),
  fromSeq: z.number().int().nonnegative(),
  toSeq: z.number().int().nonnegative(),
  schemaVersion: z.number().int().positive(),
  events: z.array(syncEventSchema).max(100_000),
  rows: z.array(syncRowSchema).max(200_000),
  blobHashes: z.array(z.string().regex(/^[0-9a-f]{64}$/)).max(10_000),
});
export type Batch = z.infer<typeof batchSchema>;

/**
 * Batch filename.
 *
 * The device id and sequence range are in the name so a peer can decide what it needs
 * *without* decrypting anything — the only metadata the transport ever learns.
 */
export function batchFileName(deviceId: string, fromSeq: number, toSeq: number): string {
  return `batch-${deviceId}-${String(fromSeq).padStart(12, '0')}-${String(toSeq).padStart(12, '0')}.atlasbatch`;
}

const NAME_RE = /^batch-([A-Za-z0-9_-]{1,64})-(\d{12})-(\d{12})\.atlasbatch$/;

export interface BatchRef {
  readonly file: string;
  readonly deviceId: string;
  readonly fromSeq: number;
  readonly toSeq: number;
}

/** Parse a filename from an untrusted listing. Returns null for anything unexpected. */
export function parseBatchName(file: string): BatchRef | null {
  const m = NAME_RE.exec(file);
  if (!m) return null;
  return {
    file,
    deviceId: m[1]!,
    fromSeq: Number(m[2]),
    toSeq: Number(m[3]),
  };
}

export const emptyBatch = (deviceId: string, schemaVersion: number): Batch => ({
  format: BATCH_FORMAT,
  deviceId,
  createdAt: instant(Date.now()) as string,
  fromSeq: 0,
  toSeq: 0,
  schemaVersion,
  events: [],
  rows: [],
  blobHashes: [],
});

export const nowIso = (): IsoInstant => instant(Date.now());
