/**
 * Migration 031 — cards made by ATLAS from the week's material.
 *
 * `card_harvest` — one row per topic and set of sources read: which reading pages, class photos and
 * notes went in (as a hash), how many cards came out, and when. A topic whose sources have not
 * changed is not read again; one that gained a photo or a note is.
 *
 * `card.auto_from` — set on a card ATLAS wrote ("harvest"), so it can be told apart from the
 * student's own and listed, kept or thrown away as a batch.
 */

export const MIGRATION_031 = {
  version: 31,
  name: 'card_harvest',
  sql: /* sql */ `
CREATE TABLE card_harvest (
  id           TEXT PRIMARY KEY,
  node_id      TEXT NOT NULL REFERENCES kg_node(id) ON DELETE CASCADE,
  course_id    TEXT REFERENCES course(id) ON DELETE SET NULL,
  week_no      INTEGER,
  source_hash  TEXT NOT NULL,
  sources      INTEGER NOT NULL DEFAULT 0,
  made         INTEGER NOT NULL DEFAULT 0,
  outcome      TEXT NOT NULL,
  harvested_at TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE UNIQUE INDEX ux_card_harvest ON card_harvest (node_id, source_hash);

ALTER TABLE card ADD COLUMN auto_from TEXT;
`,
} as const;
