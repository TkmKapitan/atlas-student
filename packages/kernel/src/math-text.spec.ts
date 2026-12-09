import { describe, it, expect } from 'vitest';
import { parseMathText, mathToPlain, repairEscapes, type MathNode } from './math-text.ts';

const plain = (s: string): string => mathToPlain(parseMathText(s));
const find = (nodes: readonly MathNode[], kind: MathNode['kind']): MathNode | undefined => nodes.find((n) => n.kind === kind);

describe('mathematics as a model writes it', () => {
  it('reads LaTeX between dollar signs', () => {
    expect(plain('Find $\\frac{1}{2} + e^{2x}$ when $x \\ge 2$.')).toBe('Find (1)/(2) + e^(2x) when x ≥ 2.');
    expect(plain('$f: \\mathbb{R} \\to \\mathbb{R}$')).toBe('f: ℝ → ℝ');
    expect(plain('$\\sqrt[3]{x}$ and $\\sqrt{1 - x^2}$')).toBe('root 3 √(x) and √(1 − x^(2))'.replace('−', '-'));
    expect(plain('$\\lim_{x \\to 0} \\frac{\\sin x}{x}$')).toBe('lim_(x → 0) (sin x)/(x)');
    expect(plain('$\\text{if } x > 0$')).toBe('if x > 0');
  });

  it('reads the calculator notation outside them: powers, indices, relations', () => {
    expect(plain('f(x) = √(1 - e^{2x}), g(x) = 2^x')).toBe('f(x) = √(1 - e^(2x)), g(x) = 2^(x)');
    expect(plain('x^2 + y^10 and e^(i pi)')).toBe('x^(2) + y^(10) and e^(i pi)');
    expect(plain('a_n, x_1 and x_{n+1}')).toBe('a_(n), x_(1) and x_(n+1)');
    expect(plain('x >= 2, y != 0, x -> 0')).toBe('x ≥ 2, y ≠ 0, x → 0');
  });

  it('leaves file names and money alone', () => {
    for (const s of ['2_week_two_notes.pdf, pages 1–5', 'MATH201_mid_2030_solutions.pdf', 'It costs $5 and $6.', 'Between $ 5 and $ 10 a month.', 'It costs $ 5 and a coffee costs $ 3.', 'Plans: $ 9.99 a month, or a $ 99 year.']) {
      expect(parseMathText(s)).toEqual([{ kind: 'text', text: s }]);
    }
  });

  it('reads a pair written with spaces inside, as models write it, when it reads as mathematics', () => {
    expect(plain('The answer $ x^T = [-1, 0, 2] $ has three parts.')).toBe('The answer x^(T) = [-1, 0, 2] has three parts.');
    expect(plain('a vector $ x $ if $ A $ is a $ 2 \\times 3 $ matrix')).toBe('a vector x if A is a 2 × 3 matrix');
    expect(plain('the system $ Ax = b $ with $ b \\in \\mathbb{R}^2 $')).toBe('the system Ax = b with b ∈ ℝ^(2)');
    expect(parseMathText('$ x $').some((n) => n.kind === 'text' && n.text.includes('$'))).toBe(false);
  });

  it('lays out a matrix, a determinant and cases', () => {
    const m = find(parseMathText('$A = \\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}$'), 'matrix');
    expect(m).toMatchObject({ delim: 'paren', openOnly: false, align: 'center' });
    expect(m?.kind === 'matrix' && m.rows.map((r) => r.map(mathToPlain))).toEqual([['1', '2'], ['3', '4']]);

    expect(plain('$\\det \\begin{vmatrix} a & b \\\\ c & d \\end{vmatrix}$')).toBe('det |a, b; c, d|');
    const cases = find(parseMathText('$|x| = \\begin{cases} x & x \\ge 0 \\\\ -x & x < 0 \\end{cases}$'), 'matrix');
    expect(cases).toMatchObject({ delim: 'brace', openOnly: true, align: 'left' });
    expect(cases?.kind === 'matrix' && cases.rows.length).toBe(2);
  });

  it('puts back the backslashes a JSON parser ate', () => {
    expect(repairEscapes('$\f' + 'rac{1}{2}$')).toBe('$\\frac{1}{2}$');
    expect(plain('$2 \t' + 'imes 3$, $\x08' + 'eta$, $\r' + 'ight)$')).toBe('2 × 3, β, )');
    // A real tab or line break before an ordinary word is left as it is.
    expect(repairEscapes('a\tb\nthen')).toBe('a\tb\nthen');
  });

  it('survives anything: unclosed groups, deep nesting, a lone backslash', () => {
    for (const s of ['$\\frac{1', '$' + '{'.repeat(5000) + '$', '\\', 'x^', '$\\begin{pmatrix} 1 & 2$', '$^{^{^{^{x}}}}$']) {
      const started = Date.now();
      expect(() => parseMathText(s)).not.toThrow();
      expect(Date.now() - started).toBeLessThan(500);
    }
  });
});

describe('backslashes a model lost', () => {
  it('reads a command dropped, written as @, or doubled — between dollar signs only', () => {
    expect(plain('$x = frac{pi}{8} + k pi, k in mathbb{Z}$')).toBe('x = (π)/(8) + k π, k ∈ ℤ');
    expect(plain('$f:@mathbb{R}@to@mathbb{R}$ and $@sin x @le 1$')).toBe('f:ℝ→ℝ and sin x ≤ 1');
    expect(plain('$#frac{1}{2}$'.replace('#', String.fromCharCode(92, 92)))).toBe('(1)/(2)');
    // Words stay words: in text, and where a command would need an argument that is not there.
    expect(plain('$\\text{the bar is in reach}$ and pi in plain text')).toBe('the bar is in reach and pi in plain text');
    expect(plain('$\\bar x + dot$')).toBe('bar(x) + dot');
  });
});

describe('a fraction whose name was lost', () => {
  it('draws {dy}{dx} = -{x}{y} as two fractions, not as dydx = -xy', async () => {
    const { parseMathText, mathToPlain, brokenMath } = await import('./math-text.ts');
    expect(mathToPlain(parseMathText('${dy}{dx}=-{x}{y}$'))).toBe('(dy)/(dx)=-(x)/(y)');
    // A real fraction, a power and a root are left alone.
    expect(mathToPlain(parseMathText('$\\frac{1}{2} + x^{2}{y} + \\sqrt{x}$'))).toBe('(1)/(2) + x^(2)y + √(x)');
    expect(brokenMath('${dy}{dx}=-{x}{y}$')).toBe(true);
    expect(brokenMath('$y=frac{x}{2}$')).toBe(true);
    expect(brokenMath('$\u000crac{x}{2}$')).toBe(true);
    expect(brokenMath('Solve $\\frac{dy}{dx} = -\\frac{x}{y}$ on $(-3,3)$.')).toBe(false);
  });
});

describe('a name that lives on Object.prototype', () => {
  it('stays a word; it never becomes a node whose mark or delimiter is a function', () => {
    expect(plain('$\\constructor{x}$')).toBe('constructorx');
    expect(plain('$\\toString x$')).toBe('toString x');
    expect(plain('$constructor$')).toBe('constructor');
    expect(plain('$\\begin{constructor}x\\end{constructor}$')).toBe('x');
  });
});

describe('a text built to make delimiter scanning quadratic', () => {
  it('reads twenty thousand unclosed openers at once', () => {
    // Each unclosed \( used to scan the whole remainder for a \) that is not there.
    const t = performance.now();
    parseMathText('\\('.repeat(10_000));
    parseMathText('\\['.repeat(10_000));
    expect(performance.now() - t).toBeLessThan(1000);
    expect(plain('\\(x\\)')).toBe('x');
    expect(plain('\\[x\\]')).toBe('x');
  });
});

describe('mathematics kept together when asked', () => {
  it('wraps what sat between dollar signs in one node, and changes nothing without the option', () => {
    const marked = parseMathText('A parabola $y = ax^2$ opens up', { marked: true });
    expect(marked[0]).toEqual({ kind: 'text', text: 'A parabola ' });
    expect(marked[1]?.kind).toBe('expr');
    expect(mathToPlain(marked)).toBe('A parabola y = ax^(2) opens up');
    expect(parseMathText('A parabola $y = ax^2$ opens up').some((n) => n.kind === 'expr')).toBe(false);
  });
});
