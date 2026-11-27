/**
 * The term, taken from the university's own academic calendar — and marked as taken, until the
 * student has looked.
 *
 * Setting up should not start with typing four dates the university already published. So the
 * term is proposed from the calendar (`@atlas/ingestion` keeps each university's, with its source),
 * created on the student's say-so, and remembered as *unconfirmed*: the screens show where the
 * dates came from and a button to say they are right. A calendar read wrong, or a faculty with its
 * own, is then one look away from being noticed rather than a term counted from the wrong Monday.
 */

import { ok, err, atlasError, isErr, calendarDate, type Result, type AtlasError } from '@atlas/contracts';
import { termAround, type CalendarTerm } from '@atlas/ingestion';
import type { AtlasApp } from './app.ts';
import { activeTerm, createInstitution, createTerm } from './setup.ts';

export interface TermProposal {
  readonly university: string;
  readonly name: string;
  readonly kind: 'fall' | 'spring';
  readonly startsOn: string;
  readonly endsOn: string;
  readonly week1StartsOn: string;
  readonly classesEnd: string;
  readonly examsStart: string;
  readonly examsEnd: string;
  readonly source: { readonly title: string; readonly url: string; readonly scope: string };
}

export interface TermSource {
  readonly termId: string;
  readonly title: string;
  readonly url: string;
  readonly examsStart: string;
  readonly examsEnd: string;
  readonly confirmed: boolean;
}

const KEY = 'term.source';
const UNIVERSITIES: Record<string, string> = { deu: 'Dokuz Eylül Üniversitesi' };

function nameOf(term: CalendarTerm): string {
  const startYear = term.classesStart.slice(0, 4);
  return term.kind === 'fall' ? `Fall ${startYear}` : `Spring ${startYear}`;
}

/** The term to propose today for a university, or null when its calendar is not known here. */
export function proposeTerm(app: AtlasApp, university: string): TermProposal | null {
  const found = termAround(university, app.today);
  if (!found) return null;
  const { calendar, term } = found;
  return {
    university,
    name: nameOf(term),
    kind: term.kind,
    startsOn: term.classesStart,
    endsOn: term.examsEnd,
    week1StartsOn: term.classesStart,
    classesEnd: term.classesEnd,
    examsStart: term.examsStart,
    examsEnd: term.examsEnd,
    source: { title: calendar.title, url: calendar.url, scope: calendar.scope },
  };
}

/** Create the proposed term, remembered as taken from the calendar and not yet confirmed. */
export function adoptProposedTerm(app: AtlasApp, university: string): Result<{ termId: string; proposal: TermProposal }, AtlasError> {
  const proposal = proposeTerm(app, university);
  if (!proposal) return err(atlasError('not_found', 'no academic calendar is known for that university'));
  let institutionId: string | null = null;
  const name = UNIVERSITIES[university];
  if (name) {
    const inst = createInstitution(app, { name });
    if (isErr(inst)) return inst;
    institutionId = inst.value;
  }
  const term = createTerm(app, institutionId, {
    name: proposal.name,
    kind: proposal.kind,
    startsOn: calendarDate(proposal.startsOn),
    endsOn: calendarDate(proposal.endsOn),
    week1StartsOn: calendarDate(proposal.week1StartsOn),
  });
  if (isErr(term)) return term;
  const source: TermSource = {
    termId: String(term.value),
    title: proposal.source.title,
    url: proposal.source.url,
    examsStart: proposal.examsStart,
    examsEnd: proposal.examsEnd,
    confirmed: false,
  };
  writeSource(app, source);
  return ok({ termId: String(term.value), proposal });
}

/** Where the active term's dates came from, when they came from a calendar. */
export function termSource(app: AtlasApp): TermSource | null {
  const row = app.store.db.get<{ value_json: string }>('SELECT value_json FROM setting WHERE key = ?', [KEY]);
  if (!row) return null;
  try {
    const source = JSON.parse(row.value_json) as TermSource;
    return source.termId === activeTerm(app)?.id ? source : null;
  } catch {
    return null;
  }
}

/** The student has checked the dates against the calendar. */
export function confirmTermSource(app: AtlasApp): Result<TermSource, AtlasError> {
  const source = termSource(app);
  if (!source) return err(atlasError('not_found', 'the term did not come from a calendar'));
  const confirmed = { ...source, confirmed: true };
  writeSource(app, confirmed);
  return ok(confirmed);
}

function writeSource(app: AtlasApp, source: TermSource): void {
  app.store.db.run(
    `INSERT INTO setting (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    [KEY, JSON.stringify(source), app.now],
  );
}
