/**
 * Migration 010 — what happened at the stop.
 *
 * The observation log records door-to-door time, which answers "how long does this take" and
 * cannot answer "why was it long today". A commute that took fifteen minutes longer than it
 * should have is not a slow bus route, it is a missed connection, and the two have opposite
 * answers: one says leave earlier, the other says nothing at all because the route is simply
 * that long. Telling them apart needs two moments the log has been collapsing into one — when
 * the student reached the stop, and when they got on.
 *
 * `transfer_stop_id` is the other half of the same request: the plan says which stop to change
 * at, so the record has to ask which one was actually used. Otherwise the advice can never be
 * checked against what the student does, which is the only way it improves.
 *
 * All nullable. Years of trips are already logged without these, and a column that forces a
 * student to remember what they did not write down produces invented data, which is worse than
 * missing data because nothing marks it as invented.
 */

export const MIGRATION_010 = {
  version: 10,
  name: 'boarding',
  sql: /* sql */ `
-- When the student got to the stop, as against when the bus left with them on it.
ALTER TABLE journey_observation ADD COLUMN reached_stop_minute INTEGER;
ALTER TABLE journey_observation ADD COLUMN boarded_minute INTEGER;

-- Which stop was changed at, and what was boarded. The operator's own stop id.
ALTER TABLE journey_observation ADD COLUMN transfer_stop_id TEXT;
ALTER TABLE journey_observation ADD COLUMN boarded_line TEXT;
ALTER TABLE journey_observation ADD COLUMN alighted_stop_id TEXT;

/*
 * How many scheduled departures went past while the student stood there.
 *
 * Derived from the timetable at the moment of recording rather than computed on read, because
 * the timetable is replaced wholesale on every import: recomputing later would silently
 * re-judge an October morning against a February schedule.
 */
ALTER TABLE journey_observation ADD COLUMN missed_departures INTEGER;
ALTER TABLE journey_observation ADD COLUMN boarding_verdict TEXT;

CREATE INDEX ix_observation_boarding ON journey_observation (direction, boarding_verdict);
`,
} as const;
