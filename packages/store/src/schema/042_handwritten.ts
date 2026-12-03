/**
 * Migration 042 — notes written by hand on a tablet.
 *
 * GoodNotes, Notability, Samsung Notes, OneNote and the rest export a PDF whose text layer, if it
 * has one at all, is the slides the student wrote over or the app's own guess at the handwriting.
 * Neither is the page. `document.handwritten` says so — set when the PDF names a note-taking app as
 * its maker, or by the student — and then every page is read from its picture, in the background.
 */

export const MIGRATION_042 = {
  version: 42,
  name: 'handwritten',
  sql: /* sql */ `
ALTER TABLE document ADD COLUMN handwritten INTEGER NOT NULL DEFAULT 0 CHECK (handwritten IN (0,1));
`,
} as const;
