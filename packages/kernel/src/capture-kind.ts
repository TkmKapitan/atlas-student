/**
 * What a photographed page is, and which dates on it are exams.
 *
 * Everything that arrives in the daily pile is one of a few things: a board or the student's own
 * page of notes, an announcement ("Quiz 2 is on 08.11.2030 at 11:15"), a timetable, an exam paper,
 * a page of the book. Each goes somewhere different — an announcement's dates go to the calendar,
 * a timetable's rows go to the week — so the first question about a photo is which of these it
 * is. Answered from the words the page was read as, never from a model's guess about the picture:
 * this runs on every photo, and it has to be cheap, repeatable and explainable.
 *
 * The date reader is deliberately narrow. A date is only called an exam date when a word for an
 * exam sits on the same line or the line above it; a lecture note that says "Cantor, 1874" is not
 * a quiz. What it finds is a proposal — the caller files it as unconfirmed and asks.
 */

import { fold } from './routing.ts';

export type CaptureKind = 'notes' | 'announcement' | 'timetable' | 'exam_paper' | 'book_page' | 'other';

const DAY_NAMES =
  /\b(pazartesi|sali|carsamba|persembe|cuma|cumartesi|pazar|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/g;
const CLOCK = /\b([01]?\d|2[0-3])[:.]([0-5]\d)\b/g;
export const EXAM_WORD = /\b(quiz|quizzes|kisa sinav|midterm|mid-term|vize|ara sinav|final|finals|butunleme|makeup|make-up|exam|exams|sinav|sinavi|sinavlari)\b/;
const DATE_WORD = /\b\d{1,2}[./]\d{1,2}[./](\d{2}|\d{4})\b/;

const count = (text: string, pattern: RegExp): number => (text.match(pattern) ?? []).length;

/** Which of the few things a photographed page can be. */
export function classifyCapture(text: string): CaptureKind {
  const folded = fold(text);
  if (folded.trim().length < 12) return 'other';

  const days = new Set(folded.match(DAY_NAMES) ?? []).size;
  const clocks = count(folded, CLOCK);
  if (days >= 3 && clocks >= 4) return 'timetable';

  if (
    /\b(question|soru)\s*\d+\b/.test(folded) &&
    (/\b(points?|pts|puan)\b/.test(folded) || /\b(name|surname|ad soyad|ogrenci no|student (no|number))\b/.test(folded))
  ) {
    return 'exam_paper';
  }

  if (EXAM_WORD.test(folded) && (DATE_WORD.test(folded) || findExamDates(text, 2000).length > 0)) {
    return 'announcement';
  }

  if (/\b(exercise|exercises|problem)\s+\d+\.\d+/.test(folded) && /\b(theorem|definition|example)\s+\d+\.\d+/.test(folded)) {
    return 'book_page';
  }

  return 'notes';
}

export interface ExamDate {
  /** YYYY-MM-DD. */
  readonly date: string;
  /** Minutes past midnight, when a time was written next to it. */
  readonly minute: number | null;
  readonly kind: 'quiz' | 'midterm' | 'final' | 'makeup' | null;
  /** "Quiz 2", "Midterm" — what to call it in the calendar. */
  readonly label: string;
  /** The line it was read from, so the proposal can quote it. */
  readonly line: string;
}

const MONTHS: Readonly<Record<string, number>> = {
  jan: 1, january: 1, ocak: 1,
  feb: 2, february: 2, subat: 2,
  mar: 3, march: 3, mart: 3,
  apr: 4, april: 4, nisan: 4,
  may: 5, mayis: 5,
  jun: 6, june: 6, haziran: 6,
  jul: 7, july: 7, temmuz: 7,
  aug: 8, august: 8, agustos: 8,
  sep: 9, sept: 9, september: 9, eylul: 9,
  oct: 10, october: 10, ekim: 10,
  nov: 11, november: 11, kasim: 11,
  dec: 12, december: 12, aralik: 12,
};
const MONTH_NAMES = Object.keys(MONTHS).sort((a, b) => b.length - a.length).join('|');

const NUMERIC = /\b(\d{1,2})[./](\d{1,2})(?:[./](\d{4}|\d{2}))?\b/g;
const DAY_MONTH = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH_NAMES})\\.?(?:\\s+(\\d{4}))?\\b`, 'g');
const MONTH_DAY = new RegExp(`\\b(${MONTH_NAMES})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\b`, 'g');

export function examKindOf(folded: string): ExamDate['kind'] {
  if (/\b(butunleme|makeup|make-up)\b/.test(folded)) return 'makeup';
  if (/\b(quiz|quizzes|kisa sinav)\b/.test(folded)) return 'quiz';
  if (/\b(midterm|mid-term|vize|ara sinav)\b/.test(folded)) return 'midterm';
  if (/\b(final|finals)\b/.test(folded)) return 'final';
  return null;
}

const ORDINAL: Readonly<Record<string, number>> = {
  first: 1, '1st': 1, second: 2, '2nd': 2, third: 3, '3rd': 3, fourth: 4, '4th': 4,
  birinci: 1, ikinci: 2, ucuncu: 3, dorduncu: 4,
};

export function examLabelOf(folded: string, kind: ExamDate['kind']): string {
  const name = kind === null ? 'Exam' : kind === 'makeup' ? 'Make-up' : kind[0]!.toUpperCase() + kind.slice(1);
  if (kind !== 'quiz' && kind !== 'midterm') return name;
  // Spaces collapsed first: runs of them between optional parts made these quadratic.
  const flat = folded.replace(/\s+/g, ' ');
  const numbered =
    flat.match(/\b(?:quiz|midterm|vize|kisa sinav) ?[#-]? ?(\d)\b/) ??
    flat.match(/\b(\d) ?\.? ?(?:quiz|midterm|vize|kisa sinav)\b/);
  if (numbered) return `${name} ${numbered[1]}`;
  const ordinal = folded.match(/\b(first|second|third|fourth|1st|2nd|3rd|4th|birinci|ikinci|ucuncu|dorduncu)\s+(?:quiz|midterm|vize|kisa sinav)\b/);
  return ordinal ? `${name} ${ORDINAL[ordinal[1]!]}` : name;
}

function valid(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCMonth() !== month - 1) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Dates on the page that an exam word vouches for.
 *
 * `defaultYear` fills in "14 Oct" and "14.10". Numeric dates are read day first, as they are
 * written in Turkey; "10/14" is not a date there and is skipped rather than turned round.
 */
export function findExamDates(text: string, defaultYear: number): ExamDate[] {
  const lines = text.split(/\r?\n/);
  const out: ExamDate[] = [];
  const seen = new Set<string>();

  lines.forEach((raw, i) => {
    // An announcement's line is short; one of thousands of characters is not one, and reading
    // it with these patterns would hold the core. Folding can leave runs of spaces (a "¨" folds
    // to a space and a mark): collapsed before anything is matched.
    if (raw.length > 1000) return;
    const folded = fold(raw).replace(/\s+/g, ' ');
    const context = `${i > 0 ? fold(lines[i - 1]!.slice(0, 1000)).replace(/\s+/g, ' ') : ''} ${folded}`;
    if (!EXAM_WORD.test(context)) return;

    const found: { date: string; index: number }[] = [];
    const push = (y: number, m: number, d: number, index: number) => {
      const date = valid(y, m, d);
      if (date) found.push({ date, index });
    };

    for (const m of folded.matchAll(NUMERIC)) {
      // A time like 14.50 has the same shape as a day and a month; one with no year and a
      // "month" over 12 is a time, and one followed by a clock-ish context is left alone.
      const year = m[3] ? (m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])) : defaultYear;
      if (!m[3] && /^\s*[-–]\s*\d/.test(folded.slice((m.index ?? 0) + m[0].length))) continue;
      if (!m[3] && Number(m[2]) > 12) continue;
      if (!m[3] && (m.index ?? 0) > 0 && /\d[:.]$/.test(folded.slice(0, m.index))) continue;
      push(year, Number(m[2]), Number(m[1]), m.index ?? 0);
    }
    for (const m of folded.matchAll(DAY_MONTH)) {
      push(m[3] ? Number(m[3]) : defaultYear, MONTHS[m[2]!]!, Number(m[1]), m.index ?? 0);
    }
    for (const m of folded.matchAll(MONTH_DAY)) {
      push(m[3] ? Number(m[3]) : defaultYear, MONTHS[m[1]!]!, Number(m[2]), m.index ?? 0);
    }

    // The line itself names the exam when it can; the line above only when this one does not —
    // otherwise every row of a list would take the number of the row before it.
    const own = EXAM_WORD.test(folded) ? folded : context;
    const kind = examKindOf(own);
    const label = examLabelOf(own, kind);
    for (const { date, index } of found) {
      const key = `${date}|${label}`;
      if (seen.has(key)) continue;
      seen.add(key);
      // The first clock after the date on the same line, close to it: "03.10.2030 13:00-13:45".
      const after = folded.slice(index, index + 200);
      const clock = /\b([01]?\d|2[0-3])[:.]([0-5]\d)\b/.exec(after.replace(/^\S+/, ''));
      const minute = clock ? Number(clock[1]) * 60 + Number(clock[2]) : null;
      out.push({ date, minute, kind, label, line: raw.trim().slice(0, 200) });
    }
  });

  return out;
}
