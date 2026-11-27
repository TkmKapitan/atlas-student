/**
 * Migration 032 — bites: the short, quick things a run is made of, and the record of every one.
 *
 * `bite_item` — a statement to judge true or false in a second, written from one of the student's
 * cards: the card's own fact, or the fact bent the way a student gets it wrong, with a line saying
 * why. Made in the background, a few cards at a time.
 *
 * `bite_log` — every bite answered, of every kind (a card, a statement, a reflex), in order, with
 * what it was about and whether it was right. It is what the run shows beside itself so nothing done
 * is forgotten, what a recap asks again, and what the day's tally is read from. `client_ref` makes a
 * resend from the phone count once.
 */

export const MIGRATION_032 = {
  version: 32,
  name: 'bites',
  sql: /* sql */ `
CREATE TABLE bite_item (
  id             TEXT PRIMARY KEY,
  kind           TEXT NOT NULL DEFAULT 'tf',
  node_id        TEXT REFERENCES kg_node(id) ON DELETE SET NULL,
  course_id      TEXT REFERENCES course(id) ON DELETE SET NULL,
  source_card_id TEXT REFERENCES card(id) ON DELETE SET NULL,
  statement      TEXT NOT NULL,
  truth          INTEGER NOT NULL CHECK (truth IN (0, 1)),
  why            TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_bite_item_card ON bite_item (source_card_id);

CREATE TABLE bite_log (
  id           TEXT PRIMARY KEY,
  kind         TEXT NOT NULL,
  ref          TEXT,
  node_id      TEXT,
  label        TEXT NOT NULL,
  course       TEXT,
  correct      INTEGER NOT NULL CHECK (correct IN (0, 1)),
  ms           INTEGER,
  device       TEXT,
  client_ref   TEXT,
  answered_at  TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_bite_log_at ON bite_log (answered_at);
CREATE UNIQUE INDEX ux_bite_log_ref ON bite_log (client_ref) WHERE client_ref IS NOT NULL;
`,
} as const;
