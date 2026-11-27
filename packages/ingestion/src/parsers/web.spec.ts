import { describe, it, expect } from 'vitest';
import { parseHtml } from './web.ts';

const html = (s: string) => parseHtml(new TextEncoder().encode(s));

describe('reading a web page', () => {
  it('keeps the text and its structure, drops scripts, styles and comments', () => {
    const page = html(
      '<html><head><title>Week 3 — Limits</title><style>p{color:red}</style></head><body>' +
        '<nav>Home | Courses</nav><!-- tracking --><h2>Limits</h2><p>The limit of <b>f</b> at a.</p>' +
        '<script>alert(1)</script><p>Continuity.</p></body></html>',
    );
    expect(page.title).toBe('Week 3 — Limits');
    const text = page.pages[0]!.text;
    expect(text).toContain('Limits');
    expect(text).toContain('The limit of f at a.');
    expect(text).toContain('Continuity.');
    for (const gone of ['color:red', 'alert', 'tracking', 'Home | Courses']) expect(text).not.toContain(gone);
  });

  it('stays fast on a hostile page full of tags that never close', () => {
    const hostile = '<style>'.repeat(20_000) + '<!--'.repeat(20_000) + '<p'.repeat(20_000) + '<'.repeat(200_000);
    const started = Date.now();
    html(`<p>start</p>${hostile}`);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
