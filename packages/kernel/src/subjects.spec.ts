/**
 * Tests for turning a course into something a catalogue can be asked about.
 *
 * The fixture rows are invented, but written in the shape a catalogue syllabus row has: a heading,
 * a colon, and then a few sentence-fragments. That matters more than usual here: the whole
 * function exists to survive that shape, and three tidy noun phrases would never have needed
 * splitting at all.
 */

import { describe, it, expect } from 'vitest';
import { guessSubject, searchTerms, scoreFind } from './subjects.ts';

/** A course in the shape the university publishes one. */
const ANALYSIS_WEEKS = [
  'The real line: Ordered fields. Mathematical induction. Least upper bounds.',
  'Sequences of reals: Limits. The Cauchy criterion. Bounded monotone sequences.',
  'Compact sets: Subsequences. Sequential compactness. Compactness. The Heine-Borel theorem.',
  'Functions on the line: Limits. Continuity and open sets. Increasing functions.',
  'Functions on the line: Uniform continuity. The intermediate value property.',
];

describe('which shelf a course belongs on', () => {
  it('reads the code before the title, because a code does not lie', () => {
    const guess = guessSubject('MATH 2001', 'ANALİZ I');
    expect(guess.subject).toBe('mathematics');
    expect(guess.certain).toBe(true);
    expect(guess.why).toContain('MATH');
  });

  it('falls back to the title when the course was typed in without a code', () => {
    // Exactly what a hand-made course looks like: no code, and the title misspelled the Turkish
    // way with a dotless ı. Folding is what makes this work.
    const guess = guessSubject(null, 'Analız');
    expect(guess.subject).toBe('mathematics');
    expect(guess.certain).toBe(true);
  });

  it('separates a computing course from a mathematics one', () => {
    expect(guessSubject('CME 1203', 'Veri Yapıları').subject).toBe('computer-science');
    expect(guessSubject(null, 'Introduction to Programming').subject).toBe('computer-science');
    expect(guessSubject('PHY 1101', 'Fizik I').subject).toBe('physics');
  });

  it('puts health, teaching and social courses on the nearest shelf, not on mathematics', () => {
    expect(guessSubject(null, 'İnsan Fizyolojisi').subject).toBe('biology');
    expect(guessSubject('TIP 1001', 'Tıbbi Biyokimya').subject).toBe('chemistry');
    expect(guessSubject(null, 'Hemşirelik Esasları').subject).toBe('biology');
    expect(guessSubject(null, 'Sınıf Öğretmenliğinde Özel Öğretim Yöntemleri').subject).toBe('humanities');
    expect(guessSubject(null, 'Gelişim Psikolojisi').subject).toBe('humanities');
    expect(guessSubject(null, 'Anayasa Hukuku').subject).toBe('humanities');
    expect(guessSubject(null, 'Mimari Proje I').subject).toBe('engineering');
    // The specific word still wins over the general one.
    expect(guessSubject(null, 'Matematik Eğitimi').subject).toBe('mathematics');
    expect(guessSubject(null, 'Sağlık Ekonomisi').subject).toBe('economics');
    expect(guessSubject(null, 'Biyoistatistik').subject).toBe('mathematics');
  });

  it('admits to guessing rather than sounding sure', () => {
    const guess = guessSubject('ZZZ 9999', 'Seçmeli Ders');
    expect(guess.certain).toBe(false);
    expect(guess.why).toContain('nothing');
  });
});

describe('what to search for', () => {
  const terms = searchTerms({ courseTitle: 'ANALİZ I', topicTitles: ANALYSIS_WEEKS });

  it('cuts a syllabus row into the phrases it is actually made of', () => {
    // The single most important assertion in this file. Sent whole, that week-3 row matches
    // nothing anywhere; cut at its own punctuation it contains the one phrase that finds the
    // lecture.
    expect(terms).toContain('Heine-Borel theorem');
    expect(terms.some((t) => t.includes('Sequential compactness'))).toBe(true);
  });

  it('puts the specific phrases before the general ones', () => {
    const first = terms[0] ?? '';
    expect(first.split(' ').length).toBeGreaterThan(1);
  });

  it('drops the words that would match everything', () => {
    expect(terms).not.toContain('The');
    expect(terms.some((t) => t.trim().toLowerCase() === 'limits')).toBe(true);
  });

  it('translates a Turkish course name into what a catalogue indexes', () => {
    const turkish = searchTerms({
      courseTitle: 'Analiz',
      topicTitles: ['Süreklilik: Düzgün süreklilik. Ara Değer Teoremi.'],
    });
    expect(turkish.join(' | ').toLowerCase()).toContain('continuity');
    expect(turkish.join(' | ').toLowerCase()).toContain('uniform continuity');
  });

  it('returns nothing rather than noise for a course with nothing in it', () => {
    expect(searchTerms({ courseTitle: '', topicTitles: [] })).toEqual([]);
    // A week that is only a holiday is not a subject.
    expect(searchTerms({ courseTitle: '', topicTitles: ['Ara sınav', 'Tatil'] })).toEqual([]);
  });

  it('keeps a word that is only a key on Object.prototype as itself', () => {
    // "constructor" is an ordinary word in a computing syllabus; it must not become a query
    // made of Object.prototype.constructor's source.
    expect(searchTerms({ courseTitle: '', topicTitles: ['constructor'] })).toEqual(['constructor']);
  });
});

describe('scoring what came back', () => {
  const terms = searchTerms({ courseTitle: 'ANALİZ I', topicTitles: ANALYSIS_WEEKS });

  it('ranks the lecture on the week we are on above the one that merely mentions it', () => {
    const onTopic = scoreFind({ title: 'Lecture 13: Open and Closed Sets; Coverings; Compactness' }, terms);
    const mentions = scoreFind(
      { title: 'Lecture 13 Summary', summary: 'This resource contains information regarding compactness.' },
      terms,
    );
    expect(onTopic.score).toBeGreaterThan(mentions.score);
    expect(mentions.score).toBeGreaterThan(0);
  });

  it('says which of the words from the syllabus matched', () => {
    const scored = scoreFind({ title: 'Uniform continuity and the definition of the derivative' }, terms);
    expect(scored.matched.join(' ')).toContain('Uniform continuity');
  });

  it('scores an unrelated result at zero rather than at something small', () => {
    expect(scoreFind({ title: 'Introduction to Poetry' }, terms).score).toBe(0);
  });

  it('never exceeds one, however many phrases hit', () => {
    const everything = scoreFind({ title: ANALYSIS_WEEKS.join(' ') }, terms);
    expect(everything.score).toBeLessThanOrEqual(1);
    expect(everything.score).toBeGreaterThan(0.9);
  });

  it('scores nothing when the course has no syllabus to score against', () => {
    expect(scoreFind({ title: 'Compactness' }, []).score).toBe(0);
  });
});
