/**
 * Migration 023 — puzzles that keep coming.
 *
 * `puzzle_item` is a puzzle ATLAS found rather than wrote: a contest problem (AtCoder) or a
 * puzzle with an accepted answer (Puzzling and Mathematics Stack Exchange), each kept only when
 * its solution was found at the source. The statement is kept as published, beside the question
 * it asks put as mathematics (no input format, no "print"); the official solution is kept as
 * published too, minus its code. `rating` is on the Codeforces scale — measured for a contest
 * problem, estimated for the rest (`rating_basis`).
 *
 * A candidate that was looked at and turned away (a programming problem at heart, a picture, no
 * solution) stays as a `rejected` row with its reason, so it is not fetched and judged again.
 * `dropped` is one the student set aside ("not my kind"), with the reason they gave.
 *
 * How the student is getting on with each one is `puzzle_state`, as for ATLAS's own puzzles.
 */

export const MIGRATION_023 = {
  version: 23,
  name: 'puzzle_feed',
  sql: /* sql */ `
CREATE TABLE puzzle_item (
  id             TEXT PRIMARY KEY,
  source         TEXT NOT NULL CHECK (source IN ('atcoder', 'puzzling', 'math_se')),
  external_id    TEXT NOT NULL,
  state          TEXT NOT NULL DEFAULT 'ready' CHECK (state IN ('ready', 'rejected', 'dropped')),
  reason         TEXT,
  title          TEXT NOT NULL DEFAULT '',
  url            TEXT,
  credit         TEXT,
  original       TEXT,
  question       TEXT,
  instances_json TEXT NOT NULL DEFAULT '[]',
  answer         TEXT,
  value          REAL,
  hints_json     TEXT NOT NULL DEFAULT '[]',
  solution       TEXT,
  category       TEXT,
  rating         INTEGER,
  rating_basis   TEXT CHECK (rating_basis IN ('measured', 'estimated')),
  published_at   TEXT,
  model          TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE UNIQUE INDEX ux_puzzle_item ON puzzle_item (source, external_id) WHERE deleted_at IS NULL;
CREATE INDEX ix_puzzle_item_state ON puzzle_item (state, created_at) WHERE deleted_at IS NULL;
`,
} as const;
