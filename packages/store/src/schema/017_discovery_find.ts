/**
 * Migration 017 — the things ATLAS found without being asked.
 *
 * Discovery until now was one motion: the student opened a programme page and ticked their
 * courses, and the fetch happened because they pressed a button. This table is for the other kind
 * — a background sweep of the places that publish material for the subjects they are actually
 * studying, running whether or not anyone is looking.
 *
 * Which makes the state column the important part of this file. A find is **not** a resource. It
 * is a row saying "this exists, here is why we think it is yours", and it stays that way until the
 * student attaches it to a course, at which point a `source` and a `course_resource` are written
 * and §16 has been satisfied by an actual human decision. A feed that silently filled a course
 * with links would be a feed nobody could trust the reading list of.
 *
 * `hidden` exists for the same reason: the student saying "not this" is information, and throwing
 * it away means the next hourly sweep proposes the same thing again. A dismissed find is kept and
 * skipped.
 *
 * The identity key is `(provider, external_id)`. Not the URL: YouTube serves the same video under
 * several addresses and MIT moves a course between terms, while the id each publisher assigns is
 * stable and is the only thing that lets a sweep run every hour without the feed growing by a
 * hundred duplicates a day.
 */

export const MIGRATION_017 = {
  version: 17,
  name: 'discovery_find',
  sql: /* sql */ `
CREATE TABLE discovery_find (
  id            TEXT PRIMARY KEY,
  kind          TEXT NOT NULL CHECK (kind IN ('reading','video','course','event')),
  provider      TEXT NOT NULL,
  external_id   TEXT NOT NULL,
  url           TEXT NOT NULL,
  title         TEXT NOT NULL,
  author        TEXT,
  summary       TEXT,
  published_at  TEXT,

  -- Which course this was found for, and the phrases from its own syllabus that matched. Both
  -- nullable: campus news belongs to the student rather than to a course, and matched nothing.
  course_id     TEXT REFERENCES course(id) ON DELETE CASCADE,
  matched_json  TEXT NOT NULL DEFAULT '[]',
  relevance     REAL NOT NULL DEFAULT 0,

  state         TEXT NOT NULL DEFAULT 'new' CHECK (state IN ('new','saved','hidden')),
  found_at      TEXT NOT NULL,
  seen_at       TEXT,

  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);

-- The sweep asks this question once per item it reads, so it is an index rather than a scan.
CREATE UNIQUE INDEX ux_discovery_find_identity ON discovery_find (provider, external_id)
  WHERE deleted_at IS NULL;

-- "What is worth showing on this tab?" — kind, then still-open, then best first.
CREATE INDEX ix_discovery_find_feed ON discovery_find (kind, state, relevance DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX ix_discovery_find_course ON discovery_find (course_id, state)
  WHERE deleted_at IS NULL AND course_id IS NOT NULL;
`,
} as const;
