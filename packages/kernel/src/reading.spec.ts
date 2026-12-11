/**
 * Tests for locating a reading.
 *
 * The failures worth catching are the ones that look like success: a contents page that names
 * every chapter and would otherwise win every single search, a chapter whose later pages stop
 * repeating the topic's name and would otherwise be cut off after page one, and a Turkish heading
 * that a naive lowercase fails to match against its own body text.
 *
 * The fixture pages are written at roughly the length of real ones, because two of the rules here
 * are about page shape — a page of teaching against a page of listing — and toy pages of nine
 * words would test the rules against inputs that never occur.
 */

import { describe, it, expect } from 'vitest';
import { locateReading, scorePage, weekFileSpan, READING_FOUND_SCORE, type ReadingPage } from './reading.ts';

const page = (
  pageNo: number,
  text: string,
  documentId = 'book',
  documentTitle = 'Example Calculus',
): ReadingPage => ({ documentId, documentTitle, pageNo, text });

const CONTENTS = `Contents
1 Limits and Continuity .... 12
2 Derivatives .... 84
3 Integrals .... 260
4 Infinite Series .... 512
Appendix A Trigonometric identities .... 640
Answers to odd-numbered exercises .... 655
Index .... 702`;

const LIMITS_OPENING = `Limits and Continuity
A limit describes the value a function approaches as its input approaches some point, and it is
the idea every other idea in this book is built out of. Informally, we say the limit of f(x) as x
approaches a is L when we can make f(x) as close to L as we like by taking x close enough to a.
The definition that makes this precise, and which we will use for the rest of the chapter, is the
epsilon-delta definition given in the next section.`;

const LIMITS_BODY = `We compute a limit by rewriting the expression until substitution is legal. Factoring is the most
common tool: cancelling a common factor removes the hole in the graph without changing the value
anywhere else, so the rewritten expression has the same limit as the original. A two-sided limit
exists exactly when both one-sided limits exist and agree, which is why the piecewise examples on
the facing page are worth working through slowly.`;

const LIMITS_EXERCISES = `Exercises 1.4
Compute each of the following, or explain why it does not exist. Work without a calculator, since
the point of these is the algebra rather than the arithmetic. Answers to the odd-numbered problems
begin on page 655, and full solutions are in the student solutions manual.`;

const INTEGRALS_OPENING = `Integrals
The integral of a function measures accumulated change, and it is defined as a limit of Riemann
sums: partition the interval, multiply each width by a sample value, add the pieces, and refine
the partition. The notation with the elongated S was introduced by Leibniz to suggest exactly that
sum. This chapter builds the definite integral from that definition, proves the properties that
make it usable, and then shows why differentiation undoes it.`;

const INTEGRALS_PROPERTIES = `Properties of the integral follow directly from the properties of the sums that define it.
Linearity comes first: the integral of a sum is the sum of the integrals, and a constant factor
moves outside. Additivity over intervals lets a region be cut in two and the pieces added.
Comparison says that a function that is everywhere larger has the larger integral, which is the
tool behind most of the estimates in the exercises.`;

const SUBSTITUTION = `Substitution turns a hard antiderivative into an easier one by reversing the chain rule. Choose an
inner function, differentiate it, and look for its derivative as a factor already present in the
integrand. The worked examples below show the three cases that come up most often, including the
one where a constant has to be manufactured before the substitution is legal.`;

const INDEX = `Index
antiderivative 271, 288
derivative 84, 96, 102
integral, definite 260
integral, indefinite 288
limit 12, 18, 24
series, geometric 512
substitution 296`;

/** A small book: contents, a chapter on limits, a chapter on integrals, an index. */
const book: ReadingPage[] = [
  page(1, CONTENTS),
  page(2, LIMITS_OPENING),
  page(3, LIMITS_BODY),
  page(4, LIMITS_EXERCISES),
  page(5, INTEGRALS_OPENING),
  page(6, INTEGRALS_PROPERTIES),
  page(7, SUBSTITUTION),
  page(8, 'Exercises 3.2. Evaluate each integral. Answers begin on page 655.'),
  page(9, INDEX),
];

describe('scoring one page', () => {
  it('scores a chapter opening above a body page that merely uses the word', () => {
    const opening = scorePage(page(5, INTEGRALS_OPENING), { label: 'Integrals' });
    const body = scorePage(page(7, SUBSTITUTION), { label: 'Integrals' });
    expect(opening.score).toBeGreaterThan(body.score);
  });

  it('says why, in words a student can check against the page', () => {
    const { why } = scorePage(page(5, INTEGRALS_OPENING), { label: 'Integrals' });
    expect(why.join(' ')).toContain('heading');
  });

  it('does not call a sentence a heading just because it names the topic early', () => {
    // "The integral of a sum is the sum of the integrals" is the first line of that page. It is a
    // sentence, and scoring it like a chapter opening would put the reader on the wrong page.
    const { why } = scorePage(page(6, INTEGRALS_PROPERTIES), { label: 'Integrals' });
    expect(why.join(' ')).not.toContain('heading');
  });

  it('scores an empty text layer at zero rather than throwing', () => {
    expect(scorePage(page(3, '   '), { label: 'Integrals' }).score).toBe(0);
  });

  it('matches a Turkish heading against its own body text', () => {
    // Why folding exists: `toLowerCase()` maps the dotted capital to an `i` with a combining dot,
    // which does not equal the `i` in the body, and the heading match is silently lost.
    const scored = scorePage(
      page(
        340,
        `İNTEGRAL HESABI
Belirli integral, Riemann toplamlarının limiti olarak tanımlanır. Aralık parçalara ayrılır, her
parçanın genişliği bir örnek değerle çarpılır, parçalar toplanır ve bölüntü inceltilir. Bu
bölümde belirli integralin tanımı verildikten sonra temel özellikleri kanıtlanacak ve türev ile
integral arasındaki ilişki gösterilecektir.`,
      ),
      { label: 'İntegral hesabı' },
    );
    expect(scored.score).toBeGreaterThan(READING_FOUND_SCORE);
    expect(scored.why.join(' ')).toContain('heading');
  });

  it('credits an alias once, however many aliases hit', () => {
    const text = SUBSTITUTION;
    const one = scorePage(page(7, text), { label: 'Ters türev', aliases: ['antiderivative'] });
    const many = scorePage(page(7, text), {
      label: 'Ters türev',
      aliases: ['antiderivative', 'chain rule', 'substitution'],
    });
    expect(many.score).toBe(one.score);
  });
});

describe('locating a section', () => {
  it('opens the book at the chapter, not at the contents page', () => {
    const found = locateReading(book, { label: 'Integrals' }).found;
    expect(found).not.toBeNull();
    expect(found?.bestPage).toBe(5);
  });

  it('keeps the whole run of pages that stay on the topic', () => {
    const found = locateReading(book, { label: 'Integrals' }).found;
    expect(found?.firstPage).toBe(5);
    expect(found?.lastPage).toBeGreaterThanOrEqual(6);
    // And stops before the index rather than running to the end of the book.
    expect(found?.lastPage).toBeLessThan(9);
  });

  it('does not let the contents page win a search for a chapter it only lists', () => {
    // "Infinite Series" is named in the contents and nowhere else in this fixture. Proposing the
    // contents page would send the student to a page that teaches nothing.
    const search = locateReading(book, { label: 'Infinite Series' });
    expect(search.found).toBeNull();
  });

  it('refuses a contents page whose page numbers came out welded to the words', () => {
    /*
     * In the shape a real extraction produces out of a contents page: the dot leaders collapse
     * and "…Power Series211" arrives as one token. The first version of the
     * list rule wanted a space or a comma before the number, matched none of these lines, and so
     * offered the table of contents as the place Power Series is taught.
     */
    const mangledContents = [
      'xiiContents',
      '7.2 Power Series211',
      '7.3 Term-by-Term Differentiation218',
      '7.4 Taylor Polynomials223',
      '7.5 Remarks.......226',
      '8 Fourier Series227',
      '8.1 Orthogonal Functions .227',
      '8.2 Coefficients and Convergence230',
      "8.3 Parseval's Identity . . . . . . . . . . . .236",
      '8.4 Applications241',
    ].join('\n');

    const scored = scorePage(page(4, mangledContents), { label: 'Power Series' });
    expect(scored.why.join(' ')).toContain('lists it');
    expect(scored.score).toBeLessThan(READING_FOUND_SCORE);

    // And the student is told the useful thing: the body of the book is not here.
    const search = locateReading([page(4, mangledContents)], { label: 'Power Series' });
    expect(search.found).toBeNull();
    expect(search.reason).toContain('contents or index page');
  });

  it('refuses rather than guessing when the topic is not in the book', () => {
    const search = locateReading(book, { label: 'Laplace transform' });
    expect(search.found).toBeNull();
    expect(search.reason).toContain('Laplace transform');
  });

  it('offers the other document as an alternative rather than merging the two', () => {
    const slides = [
      page(
        1,
        `Week 5 - Integrals
The integral as accumulated change.
Riemann sums, and what refining the partition does to them.
The definite integral as the limit of those sums.
What we will prove next week: the fundamental theorem.`,
        'slides',
        'Week 5 slides',
      ),
      page(2, 'Substitution, worked through three times, with the constant case last.', 'slides', 'Week 5 slides'),
    ];
    const search = locateReading([...book, ...slides], { label: 'Integrals' });

    expect(search.found).not.toBeNull();
    expect(search.alternatives.length).toBe(1);
    // Two documents, two spans, and no span crosses from one document into the other.
    const spans = [search.found!, ...search.alternatives];
    expect(new Set(spans.map((s) => s.documentId)).size).toBe(2);
  });

  it('says so plainly when the course has no readable pages at all', () => {
    const search = locateReading([], { label: 'Integrals' });
    expect(search.found).toBeNull();
    expect(search.reason).toContain('import');
  });

  it('steps over one dead page but stops at two', () => {
    const withGap: ReadingPage[] = [
      page(1, INTEGRALS_OPENING),
      page(2, ''), // a full-page figure whose text layer came back empty
      page(3, INTEGRALS_PROPERTIES),
      page(4, ''),
      page(5, ''),
      page(6, SUBSTITUTION),
    ];
    const found = locateReading(withGap, { label: 'Integrals' }).found;
    expect(found?.lastPage).toBe(3);
  });
});

describe('a course whose every page says "differential equations"', () => {
  const page = (documentTitle: string, pageNo: number, text: string) => ({ documentId: documentTitle, documentTitle, pageNo, text });
  const filler = 'Ordinary differential equations of first order and their solutions on an interval, with general and particular solution.';
  const course = [
    ...Array.from({ length: 9 }, (_, i) => page('week1.pdf', i + 1, `Classification ${i}. ${filler}`)),
    page('week1.pdf', 10, `Bernoulli Equations\n${filler} We substitute v = y^(1-n) and the equation becomes linear.`),
    page('week2.pdf', 1, `Exact Equations\n${filler} The test for exactness compares mixed partial derivatives.`),
  ];

  it('does not take the words every page uses as evidence, and forgives one letter of spelling', async () => {
    const { commonWords, locateReading } = await import('./reading.ts');
    const common = commonWords(course);
    expect(common.has('differential')).toBe(true);
    // One letter off: "Bernouli" for "Bernoulli".
    const found = locateReading(course, { label: 'First-order equations: Bernouli Differential Equations', aliases: ['Bernouli Differential Equations'], common });
    const spans = [found.found, ...found.alternatives].filter((x) => x !== null);
    expect(spans[0]?.documentTitle).toBe('week1.pdf');
    expect(spans[0]?.bestPage).toBe(10);
  });

  it('knows a contents page that starts with the date it was written', async () => {
    const { scorePage } = await import('./reading.ts');
    const toc = page('notes.pdf', 1, '1 Ocak 2031 Çarşamba 10:00\nTable of Contents\nVector Spaces\nLinear Maps\nEigenvalues\nInner Products');
    const scored = scorePage(toc, { label: 'Eigenvalues' });
    expect(scored.why.join(' ')).toMatch(/preface or contents/);
  });
});

describe('the lecturer’s file for the week', () => {
  const more = ' We read the definition slowly, then the rules that follow from it, and then we try them on the examples below before the exercises at the end of the section.';
  const work = (n: number) =>
    `Example ${n}. Let f(x) = (x^2 - 1)/(x - 1). As x approaches 1 the values get as close as we like to 2: ` +
    `for every epsilon > 0 there is a delta > 0 with |f(x) - 2| < epsilon whenever 0 < |x - 1| < delta. Exercise ${n}: find delta for epsilon = 0.01.`;
  const file = [
    page(1, 'MATH 101 Week 1 Lecture Notes Fall 2026', 'w1', 'Week 1.pdf'),
    page(2, 'Limits\nThe limit of a function describes the value it approaches. Limits of sums and products.' + more, 'w1', 'Week 1.pdf'),
    ...[3, 4, 5, 6, 7].map((n) => page(n, work(n), 'w1', 'Week 1.pdf')),
    page(8, 'Remark. A function whose limit equals its value is continuous; continuity is the subject of a later section.', 'w1', 'Week 1.pdf'),
    ...[9, 10, 11, 12].map((n) => page(n, work(n), 'w1', 'Week 1.pdf')),
    page(13, 'Continuity\nA function is continuous at a when its limit equals f(a). Continuity on an interval. Continuous functions.' + more, 'w1', 'Week 1.pdf'),
    page(14, 'Continuity of sums and products. The intermediate value theorem for continuous functions; continuity of polynomials.' + more, 'w1', 'Week 1.pdf'),
    page(15, 'Continuity exercises: decide where each function is continuous, and justify continuity at each point.' + more, 'w1', 'Week 1.pdf'),
  ];
  const limits = { label: 'Limits' };
  const continuity = { label: 'Continuity' };

  it('runs on through the pages that work the topic without naming it, and stops where another topic begins', () => {
    const found = locateReading(file, limits).found!;
    expect(found.lastPage - found.firstPage).toBeLessThan(4);
    const span = weekFileSpan(file, limits, [continuity], found);
    expect(span).toEqual({ firstPage: 1, lastPage: 12, stoppedBy: 'Continuity' });
  });

  it('gives the other topic its own pages', () => {
    const found = locateReading(file, continuity).found!;
    const span = weekFileSpan(file, continuity, [limits], found);
    expect(span.firstPage).toBe(13);
    expect(span.lastPage).toBe(15);
  });

  it('takes the whole file when nothing else in it belongs to another topic', () => {
    const only = file.slice(0, 12);
    const span = weekFileSpan(only, limits, [continuity], locateReading(only, limits).found!);
    expect(span).toEqual({ firstPage: 1, lastPage: 12, stoppedBy: null });
  });

  it('never runs longer than its cap', () => {
    const long = Array.from({ length: 120 }, (_, i) => page(i + 1, i === 0 ? 'Limits\nThe limit of a function.' + more : work(i + 1), 'w1', 'Week 1.pdf'));
    const span = weekFileSpan(long, limits, [], { firstPage: 1, lastPage: 1 });
    expect(span.lastPage).toBe(80);
  });
});
