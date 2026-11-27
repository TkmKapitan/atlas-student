/**
 * Migration 002 — persist the rolling speed window used by the integrity check.
 *
 * The mastery engine flags a run that is both near-perfect and far too fast (§59), which needs
 * the recent duration/expected ratios, not just the recent scores. Migration 001 stored only
 * the scores, so the flag would reset to "normal" on every reload.
 *
 * Added as a new migration rather than edited into 001: 001 has been applied, and the runner
 * verifies its checksum precisely so that an edited-after-release migration is caught instead
 * of silently producing two divergent schemas.
 */

export const MIGRATION_002 = {
  version: 2,
  name: 'mastery_speed_window',
  sql: /* sql */ `
ALTER TABLE mastery ADD COLUMN recent_speed_json TEXT NOT NULL DEFAULT '[]';
`,
} as const;
