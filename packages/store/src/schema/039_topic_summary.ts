/**
 * Migration 039 — a topic's summary, written from its own material.
 *
 * One row per topic, language and set of sources the summary was written from; the newest is
 * shown. Rebuildable from the material, so `derived`.
 */

export const MIGRATION_039 = {
  version: 39,
  name: 'topic_summary',
  sql: /* sql */ `
CREATE TABLE topic_summary (
  id          TEXT PRIMARY KEY,
  node_id     TEXT NOT NULL REFERENCES kg_node(id) ON DELETE CASCADE,
  course_id   TEXT REFERENCES course(id) ON DELETE SET NULL,
  lang        TEXT NOT NULL CHECK (lang IN ('tr','en')),
  source_hash TEXT NOT NULL,
  text        TEXT NOT NULL,
  made_at     TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_topic_summary_node ON topic_summary (node_id, lang, made_at);
`,
} as const;
