/**
 * Migration 009 — the timetable, for the stops that are actually used.
 *
 * The operator's feed carries 2,172,097 stop times across 11,598 stops. This table holds the few
 * thousand of them that leave from the handful of stops this student stands at, and the
 * distinction is not an optimisation. The database is backed up, exported encrypted and synced
 * between devices; importing a city's timetable would put all of it into every one of those, to
 * answer questions about stops nobody will ever wait at.
 *
 * `transit_stop_watch` is the list that does the filtering. It exists as a table rather than as a
 * setting because it is the student's own answer to "where do you actually catch the bus", and
 * re-importing has to produce the same result on a new device.
 */

export const MIGRATION_009 = {
  version: 9,
  name: 'timetable',
  sql: /* sql */ `
/*
 * The stops worth keeping a timetable for. Adding one here and re-importing is what widens the
 * data; nothing else does.
 */
CREATE TABLE transit_stop_watch (
  id           TEXT PRIMARY KEY,
  operator     TEXT NOT NULL DEFAULT 'eshot',
  external_id  TEXT NOT NULL,
  label        TEXT NOT NULL,
  -- What this stop is to the student: where the journey starts, where it changes, where it ends.
  role         TEXT NOT NULL DEFAULT 'other'
               CHECK (role IN ('board','transfer','alight','other')),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT,
  UNIQUE (operator, external_id)
);

-- When a service actually runs: which weekdays, and between which dates.
CREATE TABLE transit_service (
  id           TEXT PRIMARY KEY,
  operator     TEXT NOT NULL DEFAULT 'eshot',
  service_id   TEXT NOT NULL,
  -- Seven booleans, Sunday first, matching CalendarDate's own weekday numbering.
  days_json    TEXT NOT NULL DEFAULT '[]',
  starts_on    TEXT NOT NULL,
  ends_on      TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT,
  UNIQUE (operator, service_id)
);

/*
 * One scheduled departure from a watched stop.
 *
 * departure_minute is minutes past midnight and may exceed 1439: GTFS writes a night bus leaving
 * at ten past midnight as 24:10, belonging to the service day that began yesterday. Wrapping it
 * to 00:10 would file the last bus home under the wrong day, which is exactly the departure a
 * student leaving the library at midnight needs.
 */
CREATE TABLE transit_departure (
  id              TEXT PRIMARY KEY,
  operator        TEXT NOT NULL DEFAULT 'eshot',
  stop_external_id TEXT NOT NULL,
  -- The number on the front of the bus, e.g. '101'.
  line            TEXT NOT NULL,
  trip_id         TEXT NOT NULL,
  service_id      TEXT NOT NULL,
  direction_id    INTEGER NOT NULL DEFAULT 0,
  departure_minute INTEGER NOT NULL CHECK (departure_minute >= 0),
  stop_sequence   INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT,
  UNIQUE (operator, trip_id, stop_external_id)
);
-- The question this table exists to answer: what leaves this stop, around now.
CREATE INDEX ix_departure_stop_time ON transit_departure (stop_external_id, departure_minute);
CREATE INDEX ix_departure_line ON transit_departure (line, stop_external_id);
`,
} as const;
