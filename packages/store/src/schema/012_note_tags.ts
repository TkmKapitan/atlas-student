/**
 * Migration 012 — tags.
 *
 * Links and tags answer different questions and a notebook needs both. A link says *this note is
 * about that thing*; a tag says *this note belongs in that pile* — `#proof`, `#exam`, `#weak`.
 * The second is how a student finds everything they marked as shaky in the week before a final,
 * which no amount of linking gives them.
 *
 * Like `note_link`, this is a rebuilt index and not a source of truth: the tags live in the body
 * text where they were written, and the table is discarded and rewritten on every save. Anything
 * else drifts, and an index that disagrees with the text it describes is worse than no index —
 * the note shows a tag the filter has never heard of, and nothing explains why.
 *
 * Still no full-text index. The corpus is one student's notes, the whole of it fits in memory
 * several times over, and folding case correctly for Turkish is something this code can do and
 * SQLite's own tokenizer cannot: `unicode61` would file "İntegral" and "integral" as two
 * different words.
 */

export const MIGRATION_012 = {
  version: 12,
  name: 'note_tags',
  sql: /* sql */ `
CREATE TABLE note_tag (
  id      TEXT PRIMARY KEY,
  note_id TEXT NOT NULL REFERENCES note(id) ON DELETE CASCADE,
  -- Case-folded for matching, and folded before the insert rather than by SQLite for the reason
  -- above.
  tag     TEXT NOT NULL,
  -- As the student wrote it, for showing back.
  label   TEXT NOT NULL
);
CREATE UNIQUE INDEX ux_note_tag ON note_tag (note_id, tag);
CREATE INDEX ix_note_tag_tag ON note_tag (tag);
`,
} as const;
