/**
 * Files built to make a parser backtrack, read in reasonable time.
 *
 * Each of these held the core's only thread for seconds to minutes before the parsers read markup
 * in one pass: a `.docx` that unzips to megabytes of `<`, and a page of `<a ` or `<title` with
 * nothing closing them. The limit below is generous; the regular expressions they replace took
 * longer than it on inputs a quarter of these sizes, and grew with the square of the size.
 */

import { describe, it, expect } from 'vitest';
import { makeZip } from '../fixtures.ts';
import { parseDocx, parsePptx } from './office.ts';
import { parseHtml } from './web.ts';

const MB = 1 << 20;

const timed = (fn: () => unknown): number => {
  const t = performance.now();
  try {
    fn();
  } catch {
    /* refusing the file is fine; taking forever is not */
  }
  return performance.now() - t;
};

const docx = (documentXml: string) =>
  makeZip([
    { name: '[Content_Types].xml', content: '<?xml version="1.0"?><Types/>' },
    { name: 'word/document.xml', content: documentXml },
  ]);

describe('hostile files', () => {
  it('a .docx of unclosed tags', () => {
    expect(timed(() => parseDocx(docx('<'.repeat(4 * MB))))).toBeLessThan(3000);
    expect(timed(() => parseDocx(docx('<w:tab'.repeat(MB))))).toBeLessThan(3000);
  });

  it('a .pptx of unclosed breaks', () => {
    const pptx = makeZip([
      { name: '[Content_Types].xml', content: '<?xml version="1.0"?><Types/>' },
      { name: 'ppt/slides/slide1.xml', content: '<a:br'.repeat(MB) },
    ]);
    expect(timed(() => parsePptx(pptx))).toBeLessThan(3000);
  });

  it('a web page of unclosed tags', () => {
    const page = (s: string) => new TextEncoder().encode(s);
    expect(timed(() => parseHtml(page('<html>' + '<a '.repeat(MB))))).toBeLessThan(3000);
    expect(timed(() => parseHtml(page('<title'.repeat(MB / 2))))).toBeLessThan(3000);
    expect(timed(() => parseHtml(page('<!--'.repeat(MB))))).toBeLessThan(3000);
  });

  it('still reads an ordinary document the same way', () => {
    const doc = parseDocx(docx('<w:document><w:body><w:p><w:r><w:t>Limits</w:t><w:tab/><w:t>and continuity</w:t></w:r></w:p><w:p><w:r><w:t>Week 2</w:t></w:r></w:p></w:body></w:document>'));
    expect(doc.pages.map((p) => p.text).join('\n')).toContain('Limits and continuity');
    expect(doc.pages.map((p) => p.text).join('\n')).toContain('Week 2');
  });
});
