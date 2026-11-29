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

  it('groups powers from the right', () => {
    expect(at('2^3^2', {})).toBe(512);
  });

  it('keeps minus outside the power unless parentheses say otherwise', () => {
    expect(at('-2^2', {})).toBe(-4);
    expect(at('(-2)^2', {})).toBe(4);
  });

  it('reads a function name in capitals', () => {
    expect(at('SIN(0)', {})).toBe(0);
  });

  it('reads ln as base e and log as base 10', () => {
    expect(at('ln(e)', {})).toBeCloseTo(1);
    expect(at('log(100)', {})).toBeCloseTo(2);
  });

  it('multiplies a decimal by the letter beside it', () => {
    expect(at('0.5x', { x: 4 })).toBe(2);
  });

  it('refuses a malformed number', () => {
    expect(compileExpr('1..2', [])).toBeNull();
  });

  it('accepts exactly 200 characters and refuses 201', () => {
    const ok = 'x' + ' '.repeat(199);
    expect(ok.length).toBe(200);
    expect(at(ok, { x: 7 })).toBe(7);
    const tooLong = 'x' + ' '.repeat(200);
    expect(tooLong.length).toBe(201);
    expect(compileExpr(tooLong, ['x'])).toBeNull();
  });

  it('refuses an unknown variable', () => {
    expect(compileExpr('y + 1', ['x'])).toBeNull();
    expect(compileExpr('xy', ['x'])).toBeNull();
  });

  it('refuses anything that is not arithmetic', () => {
    for (const bad of ['alert(1)', 'x; y', 'constructor', 'toString', 'valueOf', 'hasOwnProperty(x)', 'constructor(x)', 'x.y', '__proto__', 'process', 'a[0]', '`x`', 'x =1', '', 'y + 1', '(((x', 'x)']) {
      expect(compileExpr(bad, ['x', 'a']), bad).toBeNull();
    }
    expect(compileExpr('x+'.repeat(150) + 'x', ['x'])).toBeNull();
    expect(compileExpr('('.repeat(40) + 'x' + ')'.repeat(40), ['x'])).toBeNull();
  });
});
