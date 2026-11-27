/**
 * Migration 036 — the phone tickets already seen, kept across a restart.
 *
 * A sealed request carries a ticket that is good for a few minutes and only once. "Only once" was
 * remembered in memory, so a ticket copied off the Wi-Fi in the minutes before ATLAS restarted
 * could be sent again after it and be taken. Each nonce is now written here as it is accepted and
 * read back at start; a row is worth keeping only until its ticket could no longer be accepted
 * anyway, so expired rows are cleared as new ones arrive.
 *
 * Derived, never synced, never exported: it means something only to this machine's link.
 */

export const MIGRATION_036 = {
  version: 36,
  name: 'seal_nonce',
  sql: /* sql */ `
CREATE TABLE seal_nonce (
  nonce    TEXT PRIMARY KEY,
  until_ms INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX ix_seal_nonce_until ON seal_nonce (until_ms);
`,
} as const;
