/**
 * Migration 013 — the paired phone.
 *
 * Alarms, navigation and trip logging belong on the phone; reading and writing belong at the
 * desk. That split means a second client, and a second client means a credential, because the
 * browser's session token is regenerated on every start and handed to anything that can reach
 * localhost — fine for a page served from the same machine, useless and unsafe for a phone.
 *
 * What is stored is the **hash** of the device token, never the token. The token is generated
 * once, shown once, and lives on the phone; a stolen database file cannot be turned into a
 * working device, and neither can a backup or an export.
 *
 * `paired_device` is deliberately excluded from sync (`NON_SYNCED_TABLES`). A device credential
 * is specific to one machine and one phone; replicating it would hand a laptop the ability to
 * impersonate a phone it has never met.
 *
 * `journey_observation.client_ref` is what makes a phone's report safe to send twice. The phone
 * queues observations while it is away from the network and forwards them later, and the one
 * thing a queue guarantees is that something eventually gets sent twice — a signal drops mid-post,
 * the app restarts, the student taps again. The reference is the phone's own id for that
 * observation, unique here, so the second copy is recognised instead of recorded.
 */

export const MIGRATION_013 = {
  version: 13,
  name: 'paired_device',
  sql: /* sql */ `
CREATE TABLE paired_device (
  id           TEXT PRIMARY KEY,
  -- What the student calls it. Shown when revoking, which is the only time it matters.
  name         TEXT NOT NULL,
  platform     TEXT NOT NULL DEFAULT 'phone',
  -- SHA-256 of the token, hex. Never the token.
  token_hash   TEXT NOT NULL UNIQUE,
  last_seen_at TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_paired_device_live ON paired_device (deleted_at);

-- The phone's own id for an observation, so a report that arrives twice is stored once.
ALTER TABLE journey_observation ADD COLUMN client_ref TEXT;
CREATE UNIQUE INDEX ux_journey_client_ref ON journey_observation (client_ref)
  WHERE client_ref IS NOT NULL;
`,
} as const;
