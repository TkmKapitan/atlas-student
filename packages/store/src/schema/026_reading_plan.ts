/**
 * Migration 026 — a reading in several parts.
 *
 * A week's topic is not always inside one file: it can begin at the end of one file and go on in
 * the next. `reading_plan_json` holds the parts,
 * in order — `[{ documentId, firstPage, lastPage }, …]` — and the session's own document and page
 * columns keep pointing at the first part, so everything that reads one span still works.
 *
 * Null is a reading in one part, as before.
 */

export const MIGRATION_026 = {
  version: 26,
  name: 'reading_plan',
  sql: /* sql */ `
ALTER TABLE study_session ADD COLUMN reading_plan_json TEXT;
`,
} as const;
