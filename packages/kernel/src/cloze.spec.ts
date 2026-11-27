import { describe, it, expect } from 'vitest';
import { clozeFront, clozeFull, clozeParts, hasCloze } from './cloze.ts';

describe('cloze', () => {
  it('hides the marked part and gives the sentence back whole', () => {
    const text = 'The derivative of $\\sin x$ is {{c::$\\cos x$}}.';
    expect(hasCloze(text)).toBe(true);
    expect(clozeFront(text)).toBe('The derivative of $\\sin x$ is [ … ].');
    expect(clozeFull(text)).toBe('The derivative of $\\sin x$ is $\\cos x$.');
  });

  it('finds the end by counting braces, so mathematics with }} inside stays together', () => {
    const text = 'Then {{c1::$\\frac{1}{x^{2}}$}} and {{c2::$e^{x}$}}';
    expect(clozeParts(text).filter((p) => p.kind === 'hidden').map((p) => p.value)).toEqual(['$\\frac{1}{x^{2}}$', '$e^{x}$']);
    expect(clozeFront(text)).toBe('Then [ … ] and [ … ]');
  });

  it('leaves ordinary text and half a marker alone', () => {
    expect(hasCloze('$x^{{2}}$ is fine')).toBe(false);
    expect(clozeFront('{{c::never closed')).toBe('{{c::never closed');
    expect(clozeFull('plain')).toBe('plain');
  });
});
