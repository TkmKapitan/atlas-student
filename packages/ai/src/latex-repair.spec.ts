import { describe, it, expect } from 'vitest';
import { repairLatex, repairLatexDeep } from './latex-repair.ts';

describe('LaTeX that lost its backslashes', () => {
  it('puts the backslash back on commands inside dollar signs', () => {
    expect(repairLatex('If $phi_1,...,phi_n$ solve $L(D)y=0$ and $a_n(x) neq 0$')).toBe('If $\\phi_1,...,\\phi_n$ solve $L(D)y=0$ and $a_n(x) \\neq 0$');
    expect(repairLatex('$sum_{k=1}^n c_k f_k(x) = 0$ for all $x in I$')).toBe('$\\sum_{k=1}^n c_k f_k(x) = 0$ for all $x \\in I$');
    expect(repairLatex('$@sin x@neq@sin(x+@pi)$')).toBe('$\\sin x\\neq\\sin(x+\\pi)$');
    expect(repairLatex('$det begin{pmatrix} a & b end{pmatrix}$')).toBe('$\\det \\begin{pmatrix} a & b \\end{pmatrix}$');
  });

  it('leaves what is already right, words outside dollar signs, and \\text alone', () => {
    const right = 'Then $\\frac{1}{x} \\to 0$ as $x \\to \\infty$.';
    expect(repairLatex(right)).toBe(right);
    expect(repairLatex('Go to the integral of sin, not $x$.')).toBe('Go to the integral of sin, not $x$.');
    expect(repairLatex('$f(x) = 1 \\text{ in the interval}$')).toBe('$f(x) = 1 \\text{ in the interval}$');
    // Part of a longer name is not a command.
    expect(repairLatex('$x_{min} + interval$')).toBe('$x_{min} + interval$');
  });

  it('goes through every string of a parsed answer', () => {
    expect(repairLatexDeep({ cards: [{ back: '$alpha$', n: 1 }] })).toEqual({ cards: [{ back: '$\\alpha$', n: 1 }] });
  });

  it('survives nesting deeper than the call stack', () => {
    // JSON.parse survives ~100k depth; the unbounded recursive walk threw RangeError on it.
    let deep: unknown = '$alpha$';
    for (let i = 0; i < 50_000; i++) deep = { a: deep };
    const started = Date.now();
    expect(() => repairLatexDeep(deep)).not.toThrow();
    expect(Date.now() - started).toBeLessThan(1000);
    // Shallow strings are still repaired as before.
    expect(repairLatexDeep({ a: { b: '$phi$' } })).toEqual({ a: { b: '$\\phi$' } });
  });

  it('keeps a "__proto__" key as an own property instead of invoking the prototype setter', () => {
    const parsed = JSON.parse('{"__proto__": {"polluted": "yes"}, "back": "$alpha$"}') as Record<string, unknown>;
    const out = repairLatexDeep(parsed);
    expect(Object.prototype.hasOwnProperty.call(out, '__proto__')).toBe(true);
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(out.back).toBe('$\\alpha$');
  });
});
