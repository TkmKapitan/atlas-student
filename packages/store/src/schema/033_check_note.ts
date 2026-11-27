/**
 * Migration 033 — what a check could not get.
 *
 * A check asked for four questions and made three: the student was shown three and nothing said
 * why. `check_note` keeps what went short (a model that did not answer, a book with no exercises
 * left) so the check says it beside the questions instead of losing one in silence.
 */

export const MIGRATION_033 = {
  version: 33,
  name: 'check_note',
  sql: /* sql */ `
ALTER TABLE study_session ADD COLUMN check_wanted INTEGER;
ALTER TABLE study_session ADD COLUMN check_note TEXT;
`,
} as const;
