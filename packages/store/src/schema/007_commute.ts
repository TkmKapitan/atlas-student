/**
 * Migration 007 — the commute, and the student's own record of it.
 *
 * The travel engine has been guessing. A straight line between two coordinates over a
 * pessimistic speed is the estimator of last resort, and until now it was the only estimator
 * there was. This migration adds the two things that replace it, in the order they should be
 * trusted.
 *
 * **`transit_stop`** is the operator's stop catalogue — for İzmir, ESHOT's 11,783 stops. It is
 * reference data: imported, never authored, and re-importable without touching anything else.
 *
 * **`journey_observation`** is the part that matters, and the part no API can supply. It is what
 * actually happened: the bus came, it was boarded two minutes later, the change was made, the
 * campus was reached three quarters of an hour after leaving home. A timetable is a claim about a bus; these are facts about a student's
 * commute — including the ones a timetable structurally cannot know, like how long the walk from
 * the last stop really takes with a full bag, or that one weekday is reliably worse than the others.
 *
 * After enough of them, the observations *outrank* the timetable, and the schedule becomes the
 * fallback rather than the source. That inversion is the whole point of the table.
 *
 * `data_freshness` gains an `observed` value, which requires rebuilding `travel_plan` because
 * SQLite cannot alter a CHECK constraint. The enum exists so §13's rule — never present an
 * estimate as live data — is structural rather than a matter of wording, and `observed` is a
 * genuinely distinct provenance: not live, not a published timetable, and considerably better
 * than either at answering "when will *I* get there".
 */

export const MIGRATION_007 = {
  version: 7,
  name: 'commute',
  sql: /* sql */ `
-- Operator reference data. Imported from the open-data catalogue, never hand-authored.
CREATE TABLE transit_stop (
  id          TEXT PRIMARY KEY,
  operator    TEXT NOT NULL DEFAULT 'eshot',
  -- The operator's own id. Unique per operator, and what the live API is keyed by.
  external_id TEXT NOT NULL,
  name        TEXT NOT NULL,
  latitude    REAL NOT NULL,
  longitude   REAL NOT NULL,
  -- Lines calling at this stop, as the operator publishes them.
  lines_json  TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT,
  UNIQUE (operator, external_id)
);
CREATE INDEX ix_stop_name ON transit_stop (name);
-- Finding the nearest stop to a coordinate is a bounding-box scan, so both axes are indexed.
CREATE INDEX ix_stop_position ON transit_stop (latitude, longitude);

-- A commute the student actually makes: home to campus, and the way back.
CREATE TABLE commute_route (
  id             TEXT PRIMARY KEY,
  label          TEXT NOT NULL,
  direction      TEXT NOT NULL DEFAULT 'to_campus'
                 CHECK (direction IN ('to_campus', 'to_home')),
  origin_json    TEXT NOT NULL DEFAULT '{}',
  destination_location_id TEXT REFERENCES campus_location(id) ON DELETE SET NULL,
  -- The legs as the student describes them: walk, then a bus, a change, then another bus.
  legs_json      TEXT NOT NULL DEFAULT '[]',
  is_default     INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);

/*
 * One row per trip actually made.
 *
 * Entered from the phone, because that is where the student is when the bus arrives — a form on
 * a desktop would be filled in from memory that evening, and a remembered departure time is not
 * a measurement.
 *
 * "weekday" is stored rather than derived so it can be indexed: the single most useful cut of
 * this data is "what does Monday actually look like", and a timetable that is identical on
 * paper for all five weekdays is very often not identical in practice.
 */
CREATE TABLE journey_observation (
  id             TEXT PRIMARY KEY,
  route_id       TEXT REFERENCES commute_route(id) ON DELETE SET NULL,
  direction      TEXT NOT NULL DEFAULT 'to_campus'
                 CHECK (direction IN ('to_campus', 'to_home')),
  travelled_on   TEXT NOT NULL,
  -- 0 = Sunday, matching CalendarDate's own weekday numbering.
  weekday        INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  left_at_minute    INTEGER NOT NULL CHECK (left_at_minute BETWEEN 0 AND 1439),
  arrived_at_minute INTEGER NOT NULL CHECK (arrived_at_minute BETWEEN 0 AND 1439),
  -- Door to door. Stored rather than derived because a trip can cross midnight, and because
  -- this is the number every prediction is built from.
  duration_min   REAL NOT NULL CHECK (duration_min > 0),
  -- Time spent standing at a stop. The part a routing engine cannot model and the part that
  -- varies most, so it is worth separating from the time spent moving.
  waited_min     REAL,
  transfers      INTEGER NOT NULL DEFAULT 0,
  lines_json     TEXT NOT NULL DEFAULT '[]',
  -- Free text: "yağmur", "kaza vardı", "otobüs gelmedi". Never parsed, always shown, because
  -- the outlier is usually explained by something no column would have anticipated.
  note           TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_observation_cut ON journey_observation (direction, weekday, travelled_on DESC);
CREATE INDEX ix_observation_route ON journey_observation (route_id, travelled_on DESC);

/*
 * Rebuild travel_plan for the widened freshness enum.
 *
 * SQLite cannot alter a CHECK constraint, and the constraint is the point: it is what stops a
 * caller writing 'live' onto a number nobody looked up.
 *
 * The order below is not arbitrary, and the obvious order is wrong. Modern SQLite makes
 * ALTER TABLE ... RENAME helpful: it rewrites references to the renamed table in every *other*
 * table's schema. So renaming travel_plan out of the way first silently repoints
 * alarm.travel_plan_id at the temporary name, and dropping the temporary table then leaves
 * every future alarm insert failing with "no such table". The migration succeeds; the failure
 * surfaces the first time somebody sets an alarm. (legacy_alter_table does not switch this off
 * in this build -- that was checked, not assumed.)
 *
 * Renaming *into* the name instead is safe, because the helpfulness then works for us: nothing
 * references the temporary name, and alarm's reference to travel_plan is still correct when the
 * new table arrives under that name. Verified with a probe covering all four things that can go
 * wrong: the child's foreign key still names travel_plan, both tables keep their rows, the new
 * enum value is accepted, an invalid one is still rejected, and a child insert works afterwards.
 */
CREATE TABLE travel_plan_v2 (
  id              TEXT PRIMARY KEY,
  origin_json     TEXT NOT NULL,
  destination_location_id TEXT REFERENCES campus_location(id) ON DELETE CASCADE,
  depart_at       TEXT NOT NULL,
  arrive_by       TEXT NOT NULL,
  legs_json       TEXT NOT NULL DEFAULT '[]',
  duration_min    REAL NOT NULL,
  provider        TEXT,
  -- §13: never present estimated data as live. 'observed' is the student's own measured
  -- history, which is not live, is not the operator's timetable, and beats both at predicting
  -- when *they* will arrive.
  data_freshness  TEXT NOT NULL DEFAULT 'unknown'
                  CHECK (data_freshness IN ('live','observed','scheduled','estimated','unknown')),
  computed_at     TEXT NOT NULL,
  valid_until     TEXT
);

INSERT INTO travel_plan_v2 (id, origin_json, destination_location_id, depart_at, arrive_by,
                            legs_json, duration_min, provider, data_freshness, computed_at, valid_until)
SELECT id, origin_json, destination_location_id, depart_at, arrive_by,
       legs_json, duration_min, provider, data_freshness, computed_at, valid_until
FROM travel_plan;

DROP TABLE travel_plan;

ALTER TABLE travel_plan_v2 RENAME TO travel_plan;
`,
} as const;
