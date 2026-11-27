/**
 * Migration 024 — what a document is to its course.
 *
 * A course's files are not all the same kind of thing. The book is where to read and practise; the
 * lecturer's own notes and handouts are how *this* lecturer teaches — their method, their steps,
 * their notation, which they expect to see in an answer; a past paper is what they really asked;
 * the student's own notes are what was said in class. `role` says which, so a solution can be
 * written the lecturer's way from their notes, and a past paper is not mistaken for a chapter.
 *
 * Null is "not said yet": read and searched like any other text, used for nothing more specific.
 */

export const MIGRATION_024 = {
  version: 24,
  name: 'document_role',
  sql: /* sql */ `
ALTER TABLE document ADD COLUMN role TEXT
  CHECK (role IS NULL OR role IN ('book', 'lecturer_notes', 'past_paper', 'student_notes', 'other'));
`,
} as const;
