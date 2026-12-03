/**
 * Migration 041 — the name the student gives a lecturer.
 *
 * ATLAS shows a lecturer by the course and what they do on it ("MAT 2051 · teaching"), never by
 * the name the timetable carries. The student may give one a name of their own ("Volkan Hoca"). It
 * hangs off the lecturer, not the course, so it follows them to every course they teach, this term
 * and later ones; and like every name it is taken out of anything sent to a model.
 */

export const MIGRATION_041 = {
  version: 41,
  name: 'lecturer_name',
  sql: /* sql */ `
ALTER TABLE instructor ADD COLUMN nickname TEXT CHECK (nickname IS NULL OR length(nickname) <= 60);
`,
} as const;
