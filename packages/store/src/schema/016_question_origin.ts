/**
 * Migration 016 — where a question came from, when it came from a book.
 *
 * Until now every question in the bank was written by a model or typed by hand, and `generated_by`
 * was enough to say which. A third kind now exists: the exercises a textbook sets its reader at
 * the end of a section — the ones the student was going to work through anyway. Those are not
 * authored, they are *found*, and two things about them have to be recorded or the feature is
 * worse than not having it.
 *
 * **Which page it is printed on.** The text layer of a scanned page loses figures, sub-scripts and
 * the occasional symbol. A student working exercise 7 needs to be able to look at exercise 7, and
 * "page 263 of calculus.pdf" is the only thing that makes that possible.
 *
 * **That the statement is the book's, not ours.** A question lifted from a book has no answer key
 * — the book prints the problems and keeps the answers at the back, if anywhere — so it is marked
 * by working it out at marking time, which is weaker evidence than a question whose author knew
 * the answer by construction. `generated_by = 'book'` is what tells the marker to say so and to
 * weigh it accordingly.
 *
 * Both columns are nullable: every question that already exists was authored, and none of them
 * has a page.
 */

export const MIGRATION_016 = {
  version: 16,
  name: 'question_origin',
  sql: /* sql */ `
ALTER TABLE question ADD COLUMN origin_document_id TEXT REFERENCES document(id) ON DELETE SET NULL;
ALTER TABLE question ADD COLUMN origin_page INTEGER;

-- "What has already been taken from this book?" — asked every time a check is prepared, to avoid
-- extracting the same exercise twice.
CREATE INDEX ix_question_origin ON question (origin_document_id, origin_page)
  WHERE origin_document_id IS NOT NULL;
`,
} as const;
