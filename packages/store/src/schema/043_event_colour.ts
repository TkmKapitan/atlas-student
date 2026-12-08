/**
 * Migration 043 — a colour for an event the student put in the calendar.
 *
 * A tester's first wish for the calendar was to paint their own events: a red one for something
 * they must not miss, green for the gym. Only named colours are kept — the calendar maps each to a
 * shade that reads in both themes — so a stored value can never be a stylesheet injection or a
 * colour that vanishes against the background. Null is the default look.
 */

export const MIGRATION_043 = {
  version: 43,
  name: 'event_colour',
  sql: /* sql */ `
ALTER TABLE academic_calendar_event ADD COLUMN colour TEXT
  CHECK (colour IS NULL OR colour IN ('red','orange','yellow','green','teal','blue','purple','pink','grey'));
`,
} as const;
