import { describe, it, expect } from 'vitest';
import { makeZip } from './fixtures.ts';
import { readZipMatching } from './zip.ts';

describe('reading many entries out of one archive', () => {
  it('reads them within the budget', () => {
    const zip = makeZip([{ name: 'ppt/slides/slide1.xml', content: 'a'.repeat(1000) }, { name: 'ppt/slides/slide2.xml', content: 'b'.repeat(1000) }]);
    expect(readZipMatching(zip, (n) => n.startsWith('ppt/slides/')).map((e) => e.data.byteLength)).toEqual([1000, 1000]);
  });

  it('refuses an archive whose entries together inflate past the budget, however small each one is', () => {
    const slides = Array.from({ length: 20 }, (_, i) => ({ name: `ppt/slides/slide${i + 1}.xml`, content: 'x'.repeat(10_000) }));
    const zip = makeZip(slides);
    expect(() => readZipMatching(zip, (n) => n.startsWith('ppt/slides/'), 50_000)).toThrow(/more than can be read safely/);
  });
});
