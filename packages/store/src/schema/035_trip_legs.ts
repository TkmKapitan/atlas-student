/**
 * Migration 035 — both legs of a two-bus trip, and which way a stop faces.
 *
 * Many commutes are a bus, a walk, and a second bus. The record held the first leg's
 * moments only (reached the stop, got on), so a morning lost at the transfer — the second bus
 * just missed after the walk — looked like a slow first bus. These are the second leg's moments: off
 * the first bus, at the second stop, on the second bus, off it. All nullable, for the same reason
 * as migration 010: a column that forces a student to remember produces invented data.
 *
 * `transit_stop_watch.towards` — which way the buses at this side of the road go, for this
 * student: towards campus or towards home (read from the operator's own trips). The trip screen
 * lists the stops that fit the step first; every stop stays choosable.
 */

export const MIGRATION_035 = {
  version: 35,
  name: 'trip_legs',
  sql: /* sql */ `
ALTER TABLE journey_observation ADD COLUMN first_alight_minute INTEGER;
ALTER TABLE journey_observation ADD COLUMN first_alight_stop_id TEXT;
ALTER TABLE journey_observation ADD COLUMN second_reached_minute INTEGER;
ALTER TABLE journey_observation ADD COLUMN second_boarded_minute INTEGER;
ALTER TABLE journey_observation ADD COLUMN second_boarded_stop_id TEXT;
ALTER TABLE journey_observation ADD COLUMN second_line TEXT;
ALTER TABLE journey_observation ADD COLUMN second_missed_departures INTEGER;
ALTER TABLE journey_observation ADD COLUMN second_boarding_verdict TEXT;
ALTER TABLE journey_observation ADD COLUMN final_alight_minute INTEGER;

ALTER TABLE transit_stop_watch ADD COLUMN towards TEXT;
`,
} as const;
