import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MathText } from './math.tsx';

/** The letters set slanted, in order. */
const slanted = (text: string): string[] =>
  [...renderToStaticMarkup(createElement(MathText, { text })).matchAll(/<i class="m-var">([^<]*)<\/i>/g)].map((m) => m[1]!);

describe('letters in plain text, across subjects', () => {
  it('slants the variables of a formula', () => {
    expect(slanted('y = a x² + c, when a > 0')).toEqual(['y', 'a', 'x', 'c', 'a']);
    expect(slanted('p < 0.05 ise reddedilir')).toEqual(['p']);
    expect(slanted('Ohm: V = I·R')).toEqual(['V', 'I', 'R']);
    expect(slanted('the x-axis')).toEqual(['x']);
  });

  it('keeps chemistry upright: formulas and ions are element symbols', () => {
    expect(slanted('Su H2O, fotosentez 6CO2 + 6H2O → C6H12O6 + 6O2.')).toEqual([]);
    expect(slanted('Na+ ve K+ iyonları, CO₂ ve O₂')).toEqual([]);
    expect(slanted('B12 vitamini')).toEqual([]);
  });

  it('keeps names joined by a hyphen upright', () => {
    expect(slanted('T-cell, B-lenfosit, X-ray, anti-B antikoru')).toEqual([]);
  });

  it('leaves words and units alone', () => {
    expect(slanted('A vitamini ve 2 A akım, 20 V gerilim')).toEqual([]);
    expect(slanted('Piaget’ye göre 7-11 yaş somut işlemler dönemidir.')).toEqual([]);
  });
});
