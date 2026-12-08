import { describe, it, expect } from 'vitest';
import { earlierContext, namedElsewhere, unsetLetters } from './tutor-context.ts';
import { writtenInTurkish } from './study.ts';

const pages: Record<number, string> = {
  5: 'Systems of linear equations\nA system is consistent when it has a solution.',
  6: 'Example 1\nLet $A = \\begin{pmatrix} 1 & 2 & 0 \\\\ 0 & 1 & 1 \\end{pmatrix}$ and $b = (3, 2)^T$.\nReduce [A | b] to echelon form.',
  7: 'Solution of Example 1. Subtract twice row 2 from row 1.\nTheorem 2.1\nA consistent system with a free variable has infinitely many solutions.',
  8: 'Example 2\nFor the matrix A of Example 1, solve Ax = b and check your answer.',
};
const read = (n: number): string | null => pages[n] ?? null;

describe('what a page leans on from the pages before it', () => {
  it('names the items the page refers to but does not begin', () => {
    expect(namedElsewhere('', pages[8]!)).toEqual([{ kind: 'Example', number: '1' }]);
    expect(namedElsewhere('Teorem 2.1 burada nasıl kullanılır?', 'Örnek 3\nBir sistem…')).toEqual([{ kind: 'Teorem', number: '2.1' }]);
  });

  it('finds the letters used as objects that the page never sets, and not words', () => {
    expect(unsetLetters('', pages[8]!)).toEqual(['A']);
    expect(unsetLetters('If x > 0 In this case', 'Bu soru için')).toEqual([]);
    expect(unsetLetters('', 'Let $A = (1, 2)$. Then Ax = b.')).toEqual([]);
  });

  it('brings Example 1 from page 6, from its heading to where the page ends', () => {
    const got = earlierContext(read, 8, pages[8]!, 'Bu sayfadaki soru için x^T = [-1, 0, 2]');
    expect(got[0]).toMatchObject({ label: 'Example 1', page: 6 });
    expect(got[0]!.text).toContain('\\begin{pmatrix} 1 & 2 & 0');
    // A is set inside Example 1, which is already given: not twice.
    expect(got.filter((p) => p.label === 'A')).toEqual([]);
  });

  it('stops an item at the next heading and gives the page before when nothing is named', () => {
    const got = earlierContext(read, 8, 'By Theorem 2.1 this holds.', '');
    expect(got[0]).toMatchObject({ label: 'Theorem 2.1', page: 7 });
    expect(got[0]!.text).not.toContain('Subtract');
    expect(earlierContext(read, 6, 'Plain words only.', '')).toEqual([{ label: 'the page before', page: 5, text: pages[5] }]);
    expect(earlierContext(read, 1, 'Example 3 of the book', '')).toEqual([]);
  });
});

describe('a question written in Turkish', () => {
  it('is told by its letters or its everyday words', () => {
    expect(writtenInTurkish('Bu sayfadaki soru için x^T = [-1, 0, 2]')).toBe(true);
    expect(writtenInTurkish('bu sayfadaki soru icin cevap dogru mu')).toBe(true);
    expect(writtenInTurkish('Is x^T = [-1, 0, 2] right for Example 2?')).toBe(false);
    expect(writtenInTurkish('Türev ne demek?')).toBe(true);
    expect(writtenInTurkish('Şu örneği çöz')).toBe(true);
  });

  it('is not fooled by a mathematician’s name or a Greek letter', () => {
    expect(writtenInTurkish('What is the Möbius function?')).toBe(false);
    expect(writtenInTurkish("Explain Gödel's theorem")).toBe(false);
    expect(writtenInTurkish('If mu = 0 and sigma = 1, is mu the mean?')).toBe(false);
  });
});
