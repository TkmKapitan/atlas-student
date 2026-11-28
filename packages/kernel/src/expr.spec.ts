import { describe, it, expect } from 'vitest';
import { compileExpr } from './expr.ts';

const at = (src: string, vars: Record<string, number>, names = Object.keys(vars)) => compileExpr(src, names)?.(vars);

describe('a formula a model wrote, read without running code', () => {
  it('reads the arithmetic of a lesson graph', () => {
    expect(at('a*x^2 + b', { a: 2, x: 3, b: 1 })).toBe(19);
    expect(at('2x + 1', { x: 4 })).toBe(9);
    expect(at('-x^2', { x: 3 })).toBe(-9);
    expect(at('2^-1', {})).toBe(0.5);
    expect(at('sin(pi/2)', {})).toBeCloseTo(1);
    expect(at('k x', { k: 3, x: 2 })).toBe(6);
    expect(at('kx', { k: 3, x: 2 })).toBe(6);
    expect(at('3(x+1)', { x: 1 })).toBe(6);
    expect(at('exp(x) ** 2', { x: 0 })).toBe(1);
    expect(at('sqrt x', { x: 9 })).toBe(3);
    expect(at('1/x', { x: 0 })).toBe(Infinity);
  });

  it('refuses anything that is not arithmetic', () => {
    for (const bad of ['alert(1)', 'x; y', 'constructor', 'toString', 'valueOf', 'hasOwnProperty(x)', 'constructor(x)', 'x.y', '__proto__', 'process', 'a[0]', '`x`', 'x =1', '', 'y + 1', '(((x', 'x)']) {
      expect(compileExpr(bad, ['x', 'a']), bad).toBeNull();
    }
    expect(compileExpr('x+'.repeat(150) + 'x', ['x'])).toBeNull();
    expect(compileExpr('('.repeat(40) + 'x' + ')'.repeat(40), ['x'])).toBeNull();
  });
});
