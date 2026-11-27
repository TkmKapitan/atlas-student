import { describe, it, expect } from 'vitest';
import { dropElements, elements, findTag, mapTags, stripTags, unwrapCdata } from './markup.ts';

/** Hostile shapes that made the regular expressions these replace quadratic. */
const MB = 1 << 20;
const hostile = [
  '<'.repeat(4 * MB),
  '<a '.repeat(MB),
  '<w:tab'.repeat(MB / 2),
  '<title'.repeat(MB / 2),
  '<tr><td'.repeat(MB / 4),
  '<!--'.repeat(MB),
  '<![CDATA['.repeat(MB / 4),
  '<script>'.repeat(MB / 4),
];

const fast = (fn: () => unknown): number => {
  const t = performance.now();
  fn();
  return performance.now() - t;
};

describe('markup, read in one pass', () => {
  it('strips tags and keeps the text between them', () => {
    expect(stripTags('<p class="x">a <b>b</b></p>c', ' ')).toBe(' a  b  c');
    expect(stripTags('x < y and <i>z</i>')).toBe('x < y and z');
  });

  it('leaves everything after a < that never closes as text', () => {
    expect(stripTags('a<b>c<d e')).toBe('ac<d e');
  });

  it('maps tags by name, opening and closing', () => {
    const out = mapTags('<w:p><w:r><w:t>Hi</w:t><w:tab/><w:t>there</w:t></w:r></w:p>', (t) =>
      t.name === 'w:tab' ? ' ' : t.closing && t.name === 'w:p' ? '\n' : '',
    );
    expect(out).toBe('Hi there\n');
  });

  it('drops comments and named elements with their contents', () => {
    expect(dropElements('a<!-- x -->b<script>evil()</script>c<SVG/>d<style>', new Set(['script', 'style', 'svg']), '')).toBe('abcd');
  });

  it('finds a tag and the elements between open and close', () => {
    expect(findTag('<html><title lang="en">T</title>', ['title'])).toMatchObject({ name: 'title', attrs: ' lang="en"' });
    expect(findTag('<titles>', ['title'])).toBeNull();
    expect(elements('<tr><td>1</td><th>2</th></tr><tr><td>3</td></tr>', ['td', 'th'])).toEqual(['1', '2', '3']);
    expect(elements('<item>a</item><item>b', ['item'])).toEqual(['a']);
  });

  it('unwraps CDATA', () => {
    expect(unwrapCdata('x<![CDATA[<b>y</b>]]>z<![CDATA[open')).toBe('x<b>y</b>z<![CDATA[open');
  });

  it('stays linear on input built to make it backtrack', () => {
    for (const text of hostile) {
      const took = Math.max(
        fast(() => stripTags(text)),
        fast(() => dropElements(text, new Set(['script', 'style']))),
        fast(() => elements(text, ['td', 'tr', 'title'])),
        fast(() => findTag(text, ['title', 'a'])),
        fast(() => unwrapCdata(text)),
      );
      expect(took, `${text.slice(0, 12)}… took ${Math.round(took)} ms`).toBeLessThan(1500);
    }
  });
});
