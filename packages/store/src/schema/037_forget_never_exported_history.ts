/**
 * Migration 037 — the history forgets what must never leave.
 *
 * Every change to an identity-class row kept a full snapshot in `entity_version`, paired phones
 * included — and a paired phone's `token_hash` is what the sealed link's key is derived from. The
 * table itself was kept out of exports; its snapshots were not. Snapshots are no longer written
 * for those tables, and the ones already written are removed here.
 */

export const MIGRATION_037 = {
  version: 37,
  name: 'forget_never_exported_history',
  sql: /* sql */ `
DELETE FROM entity_version WHERE entity_kind IN ('paired_device', 'seal_nonce', 'provider_config');
`,
} as const;
