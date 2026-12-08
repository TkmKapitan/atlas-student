/**
 * The colours a student may paint an event of their own in the calendar.
 *
 * Named, never free text: the calendar maps each name to a shade that reads in both themes, and a
 * stored value can therefore never carry a stylesheet or a colour lost against the background.
 * Kept apart from calendar.ts so the day view (travel.ts), which calendar.ts itself reads, can use
 * it without the two modules importing each other.
 */

export const EVENT_COLOURS = ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink', 'grey'] as const;
export type EventColour = (typeof EVENT_COLOURS)[number];

/** A stored colour, if it is one the calendar knows; anything else reads as the default look. */
export function colourOf(value: unknown): EventColour | null {
  return typeof value === 'string' && (EVENT_COLOURS as readonly string[]).includes(value) ? (value as EventColour) : null;
}
