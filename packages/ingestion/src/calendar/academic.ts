/**
 * Universities' academic calendars: when each term's classes run and when its exams are.
 *
 * Kept as data, one block per university and year, each with the page it was read from. A
 * calendar is a small table published once a year (DEÜ's is a PDF), and reading the PDF at run
 * time would add a parser that breaks every time the layout changes, for twelve dates. So a
 * maintainer adds the new year here when it is published, and the student sees the source and
 * confirms the dates before ATLAS treats them as fact.
 *
 * A term's teaching weeks count from `classesStart`; the term ends when its final and make-up
 * exams end. Midterms are not listed: universities leave them to the faculties.
 */

export interface CalendarTerm {
  /** "2026-2027". */
  readonly year: string;
  readonly kind: 'fall' | 'spring';
  readonly classesStart: string;
  readonly classesEnd: string;
  readonly examsStart: string;
  readonly examsEnd: string;
}

export interface AcademicCalendar {
  readonly university: string;
  readonly year: string;
  readonly title: string;
  readonly url: string;
  /** Who the dates apply to, in the calendar's own words. */
  readonly scope: string;
  readonly terms: readonly CalendarTerm[];
  /** Breaks between terms, as the calendar names them. */
  readonly breaks: readonly { readonly title: string; readonly start: string; readonly end: string }[];
}

export const ACADEMIC_CALENDARS: readonly AcademicCalendar[] = [
  {
    university: 'deu',
    year: '2026-2027',
    title: 'Dokuz Eylül Üniversitesi 2026-2027 Akademik Takvimi',
    url: 'https://ogrenci.deu.edu.tr/wp-content/uploads/2026/05/2026-2027-AKADEMIK-TAKVIMI.pdf',
    scope: 'Önlisans ve lisans programları (Tıp, Diş Hekimliği klinik, Hukuk, Yabancı Diller ve Konservatuvar hariç)',
    terms: [
      { year: '2026-2027', kind: 'fall', classesStart: '2026-09-14', classesEnd: '2026-12-31', examsStart: '2027-01-04', examsEnd: '2027-01-22' },
      { year: '2026-2027', kind: 'spring', classesStart: '2027-02-08', classesEnd: '2027-06-04', examsStart: '2027-06-07', examsEnd: '2027-06-25' },
    ],
    breaks: [{ title: 'Ara tatil', start: '2027-01-25', end: '2027-02-05' }],
  },
];

/** The university's known calendars, newest year first. */
export function calendarsFor(university: string): AcademicCalendar[] {
  return ACADEMIC_CALENDARS.filter((c) => c.university === university).sort((a, b) => b.year.localeCompare(a.year));
}

/**
 * The term to set up on `today`: the one running, or else the next to start. Between terms (in
 * the break, or the summer) that is the coming one, which is what a student setting up wants.
 */
export function termAround(university: string, today: string): { calendar: AcademicCalendar; term: CalendarTerm } | null {
  const all = calendarsFor(university).flatMap((calendar) => calendar.terms.map((term) => ({ calendar, term })));
  const running = all.find(({ term }) => term.classesStart <= today && today <= term.examsEnd);
  if (running) return running;
  const upcoming = all.filter(({ term }) => term.classesStart > today).sort((a, b) => a.term.classesStart.localeCompare(b.term.classesStart));
  return upcoming[0] ?? null;
}
