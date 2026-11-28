import { describe, it, expect } from 'vitest';
import { findExamIntel, weeksIn, sectionsIn } from './exam-intel.ts';
import { fold } from './routing.ts';

const kinds = (text: string) => findExamIntel(text).map((f) => f.kind);

describe('findExamIntel', () => {
  it('reads "IMPORTANT:" as something the lecturer wants known', () => {
    const [f] = findExamIntel('Example: max [0,3] = 3.\nIMPORTANT: every bounded set of reals has a supremum.');
    expect(f?.kind).toBe('must_know');
    expect(f?.text).toBe('every bounded set of reals has a supremum');
  });

  it('takes the next line when the marker stands alone', () => {
    const [f] = findExamIntel('ÖNEMLİ:\nHer sınırlı monoton dizi yakınsaktır.');
    expect(f?.kind).toBe('must_know');
    expect(f?.text).toContain('monoton dizi');
  });

  it('turns a board example marked as homework into a homework question', () => {
    const [f] = findExamIntel('Homework: T = (0,2], sup T = 2');
    expect(f?.kind).toBe('homework');
    expect(f?.text).toBe('Prove: T = (0,2], sup T = 2');
  });

  it('reads scope, with weeks and sections', () => {
    const [f] = findExamIntel('Quiz 2 will cover sections 2.1-2.5 and weeks 3-5.');
    expect(f?.kind).toBe('scope');
    expect(f?.exam?.label).toBe('Quiz 2');
    expect(f?.weeks).toEqual([3, 4, 5]);
    expect(f?.sections).toContain('2.1-2.5');
  });

  it('reads "up to" scope as a limit', () => {
    const [f] = findExamIntel('Quiz 1 covers topics up to series');
    expect(f?.kind).toBe('scope');
    expect(f?.upTo).toBe(true);
    expect(f?.phrases).toEqual(['series']);
  });

  it('reads exclusions, in Turkish too', () => {
    const [en] = findExamIntel('Series will not be on the midterm');
    expect(en?.kind).toBe('excludes');
    expect(en?.exam?.kind).toBe('midterm');
    const [tr] = findExamIntel('Vizede seriler hariç');
    expect(tr?.kind).toBe('excludes');
    expect(tr?.phrases.some((p) => p.includes('seri'))).toBe(true);
  });

  it('leaves mathematics alone: "except" without an exam is not a syllabus', () => {
    expect(kinds('f is continuous at every x except 0.')).toEqual([]);
  });

  it('reads format', () => {
    const [f] = findExamIntel('The midterm is 90 minutes, 5 questions, closed book, no calculators.');
    expect(f?.kind).toBe('format');
    expect(f?.minutes).toBe(90);
    expect(f?.questions).toBe(5);
    expect(f?.rules).toEqual(['closed_book', 'no_calculator']);
  });

  it('reads a grading list, but never a date or points as a weight', () => {
    const found = findExamIntel('Quiz:\n12 Nov\n2030\n20 Dec\n2030\nMidterm: 40\nFinal: 60');
    expect(found.filter((f) => f.kind === 'weight').map((f) => [f.exam?.label, f.weightPct])).toEqual([
      ['Midterm', 40],
      ['Final', 60],
    ]);
    expect(kinds('Quiz 1: 11.10.2030 / 11:15-11:55')).toEqual([]);
    expect(kinds('Quiz 1: 10 points\nQuiz 2: 30 points')).toEqual([]);
    const [pct] = findExamIntel('Quiz 20%');
    expect(pct?.weightPct).toBe(20);
  });

  it('proposes a cancellation', () => {
    expect(kinds("This week's quiz is cancelled.")).toEqual(['cancelled']);
  });
});

describe('weeks and sections', () => {
  it('reads the usual ways of naming them', () => {
    expect(weeksIn(fold('ilk 4 hafta'))).toEqual([1, 2, 3, 4]);
    expect(weeksIn(fold('3. hafta'))).toEqual([3]);
    expect(sectionsIn(fold('Chapter 3 and sections 1.1-1.4'))).toEqual(['3', '1.1-1.4']);
  });
});

describe('homework lines that are only references', () => {
  it('are not set as questions', async () => {
    const { isStatement } = await import('./exam-intel.ts');
    expect(isStatement('Exercises 3.2')).toBe(false);
    expect(isStatement('this one!!')).toBe(false);
    expect(isStatement('T = (0,2], sup T = 2')).toBe(true);
    expect(isStatement('every bounded monotone sequence of real numbers converges')).toBe(true);
  });
});

describe('pass 7: lines built to make the cleaner backtrack', () => {
  it('reads a page of dot leaders and bracket runs at once', () => {
    const lines = [
      `hw a${'-'.repeat(4790)}b`,
      `hw a${')'.repeat(4796)}`,
      `Midterm ${'.'.repeat(4000)} 30%`,
    ];
    const text = Array.from({ length: 30 }, (_, i) => lines[i % 3]).join('\n');
    const t = performance.now();
    findExamIntel(text);
    expect(performance.now() - t).toBeLessThan(2000);
  });
});
