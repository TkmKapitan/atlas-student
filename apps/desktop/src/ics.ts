/**
 * One event as an `.ics` file — what Google Calendar, Outlook and every phone's calendar open — so
 * an event made here can be sent to a friend or added to the calendar the student already carries.
 * Built here in the window from what the form holds; nothing goes to the core or anywhere else.
 */

export interface IcsEvent {
  readonly title: string;
  /** YYYY-MM-DD */
  readonly date: string;
  /** HH:MM, ignored when all day */
  readonly start: string;
  readonly end: string;
  readonly allDay: boolean;
  readonly place: string;
  readonly description: string;
  /** Minutes before the start; null for none. */
  readonly remind: number | null;
}

/** RFC 5545 text: backslash, semicolon and comma escaped, line breaks written as \n. */
const escapeText = (s: string): string =>
  s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

/** Lines longer than 75 octets continue on the next, after a space — counted in bytes, not letters. */
function fold(line: string): string {
  const enc = new TextEncoder();
  const out: string[] = [];
  let current = '';
  let bytes = 0;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (bytes + n > (out.length === 0 ? 75 : 74)) {
      out.push(current);
      current = '';
      bytes = 0;
    }
    current += ch;
    bytes += n;
  }
  out.push(current);
  return out.join('\r\n ');
}

const nextDay = (ymd: string): string => {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10).replace(/-/g, '');
};

const validTime = (hm: string): boolean => /^([01]\d|2[0-3]):[0-5]\d$/.test(hm);

export function eventIcs(e: IcsEvent): string {
  const ymd = e.date.replace(/-/g, '');
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const title = e.title.trim() || 'Event';
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//ATLAS//Calendar//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${crypto.randomUUID()}@atlas.local`,
    `DTSTAMP:${stamp}`,
  ];
  const timed = !e.allDay && validTime(e.start);
  if (timed) {
    const end = validTime(e.end) && e.end > e.start ? e.end : e.start;
    // Floating local time: the event happens at this clock time wherever the calendar is.
    lines.push(`DTSTART:${ymd}T${e.start.replace(':', '')}00`, `DTEND:${ymd}T${end.replace(':', '')}00`);
  } else {
    lines.push(`DTSTART;VALUE=DATE:${ymd}`, `DTEND;VALUE=DATE:${nextDay(e.date)}`);
  }
  lines.push(`SUMMARY:${escapeText(title)}`);
  if (e.place.trim()) lines.push(`LOCATION:${escapeText(e.place.trim())}`);
  if (e.description.trim()) lines.push(`DESCRIPTION:${escapeText(e.description.trim())}`);
  if (timed && e.remind !== null && e.remind > 0) {
    lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${escapeText(title)}`, `TRIGGER:-PT${Math.round(e.remind)}M`, 'END:VALARM');
  }
  lines.push('END:VEVENT', 'END:VCALENDAR');
  return `${lines.map(fold).join('\r\n')}\r\n`;
}

/** Save the event as a file: the window asks where, like any download. */
export function downloadIcs(e: IcsEvent): void {
  const blob = new Blob([eventIcs(e)], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const slug = e.title.trim().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'event';
  a.download = `${slug}-${e.date}.ics`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
