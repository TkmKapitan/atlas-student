/**
 * Migration 011 — notes, and where they came from.
 *
 * ATLAS grows a note-taking application rather than pointing at one because a note in another
 * program is a note about nothing in particular. Here a note can carry two anchors no separate
 * app can hold: the page of the textbook it was taken from, and the topic in the knowledge graph
 * it is about. Those two turn a pile of notes into something the rest of the system can read —
 * "written about at length and never once attempted" is a sentence only this arrangement can say.
 *
 * `note_link` is a rebuilt index rather than a source of truth. The links live in the body text,
 * where the student wrote them; this table exists so "what links here" is a query instead of a
 * scan of every note, and it is discarded and rewritten whenever a body is saved.
 *
 * `note_anchor` holds the provenance. A clip is a real image in `media_asset`, cropped in the
 * client from the page it was taken from, because the alternative — storing a rectangle and
 * re-cropping on every read — breaks the moment a document is re-imported at a different scale.
 */

export const MIGRATION_011 = {
  version: 11,
  name: 'notes',
  sql: /* sql */ `
CREATE TABLE note (
  id          TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  -- What a wiki-link resolves against. Unique, because two notes answering to the same name
  -- makes every link between them ambiguous.
  slug        TEXT NOT NULL UNIQUE,
  body        TEXT NOT NULL DEFAULT '',
  course_id   TEXT REFERENCES course(id) ON DELETE SET NULL,
  -- The topic this note is about. What lets the mastery model see the notes at all.
  node_id     TEXT REFERENCES kg_node(id) ON DELETE SET NULL,
  pinned      INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_note_course ON note (course_id);
CREATE INDEX ix_note_node ON note (node_id);
CREATE INDEX ix_note_recent ON note (updated_at DESC) WHERE deleted_at IS NULL;

/*
 * A rebuilt index of the links in the bodies.
 *
 * to_note_id is nullable on purpose: a link to a note that has not been written yet is the most
 * useful thing about this syntax, because it records the intention to write it. Dropping those
 * would turn a reading list the student made for themselves into nothing at all.
 */
CREATE TABLE note_link (
  id           TEXT PRIMARY KEY,
  from_note_id TEXT NOT NULL REFERENCES note(id) ON DELETE CASCADE,
  to_slug      TEXT NOT NULL,
  to_note_id   TEXT REFERENCES note(id) ON DELETE SET NULL,
  label        TEXT NOT NULL DEFAULT ''
);
CREATE INDEX ix_note_link_from ON note_link (from_note_id);
CREATE INDEX ix_note_link_to ON note_link (to_note_id);
CREATE INDEX ix_note_link_slug ON note_link (to_slug);

/*
 * Where a note came from: a page, and either a quotation or a clipped image of a region.
 *
 * The clip is a real image rather than a rectangle to re-crop on read. A stored rectangle is
 * only meaningful against the exact rendering it was drawn on, and documents get re-imported at
 * different scales — at which point every clip in the notebook silently points at the wrong part
 * of the page, which is worse than losing them, because nothing says they moved.
 */
CREATE TABLE note_anchor (
  id             TEXT PRIMARY KEY,
  note_id        TEXT NOT NULL REFERENCES note(id) ON DELETE CASCADE,
  document_id    TEXT NOT NULL REFERENCES document(id) ON DELETE CASCADE,
  page_no        INTEGER NOT NULL,
  kind           TEXT NOT NULL DEFAULT 'quote' CHECK (kind IN ('quote','clip','page')),
  -- The selected text, when the student copied rather than clipped.
  quote          TEXT,
  -- Where on the page it was taken from, kept for showing the reader where to look again.
  rect_json      TEXT,
  media_asset_id TEXT REFERENCES media_asset(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_anchor_note ON note_anchor (note_id);
CREATE INDEX ix_anchor_page ON note_anchor (document_id, page_no);
`,
} as const;
