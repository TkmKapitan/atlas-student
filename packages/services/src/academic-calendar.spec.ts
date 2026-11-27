import { describe, it, expect } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { AtlasApp } from './app.ts';
import { proposeTerm, adoptProposedTerm, termSource, confirmTermSource } from './academic-calendar.ts';
import { activeTerm } from './setup.ts';

function openOn(day: string): AtlasApp {
  const clock: Clock = { now: () => instant(`${day}T09:00:00.000Z`), timeZone: () => 'UTC', today: () => calendarDate(day) };
  const r = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock, noProviders: true });
  if (isErr(r)) throw new Error(r.error.message);
  return r.value;
}

describe('the term from the university calendar', () => {
  it('proposes the running term, and the coming one between terms', () => {
    const autumn = openOn('2026-11-20');
    expect(proposeTerm(autumn, 'deu')).toMatchObject({ name: 'Fall 2026', startsOn: '2026-09-14', endsOn: '2027-01-22', examsStart: '2027-01-04' });
    autumn.close();
    const inTheBreak = openOn('2027-01-30');
    expect(proposeTerm(inTheBreak, 'deu')).toMatchObject({ name: 'Spring 2027', startsOn: '2027-02-08', endsOn: '2027-06-25' });
    inTheBreak.close();
  });

  it('proposes nothing for a university or a year it does not know', () => {
    const app = openOn('2026-11-20');
    expect(proposeTerm(app, 'xyz')).toBeNull();
    app.close();
    const later = openOn('2027-08-01');
    expect(proposeTerm(later, 'deu')).toBeNull();
    later.close();
  });

  it('sets the term up from the calendar, unconfirmed until the student says so', () => {
    const app = openOn('2026-11-20');
    const adopted = adoptProposedTerm(app, 'deu');
    if (isErr(adopted)) throw new Error(adopted.error.message);
    expect(activeTerm(app)).toMatchObject({ name: 'Fall 2026' });
    expect(termSource(app)).toMatchObject({ confirmed: false, url: expect.stringContaining('ogrenci.deu.edu.tr') });
    expect(confirmTermSource(app).ok).toBe(true);
    expect(termSource(app)?.confirmed).toBe(true);
    app.close();
  });
});
