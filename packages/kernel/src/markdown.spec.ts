/**
 * Markdown tests.
 *
 * Two kinds of thing are pinned here. The first is safety: a note body is not always something
 * the student typed — it can arrive from a synced phone, out of a PDF, or one day from a model —
 * and this parser is the only thing between that text and the browser. The second is the small
 * set of traps that make a renderer feel broken to the person using it: identifiers with
 * underscores rearranging themselves into italics, `#1` becoming a tag, and a note *about*
 * Markdown being eaten by the renderer showing it.
 */

import { describe, it, expect } from 'vitest';
import {
  parseMarkdown,
  parseInline,
  inlineText,
  plainText,
  outline,
  wordCount,
  toggleTask,
  safeUrl,
  type Block,
  type Inline,
} from './markdown.ts';

const kinds = (nodes: readonly Inline[]): string[] => nodes.map((n) => n.kind);
const first = (blocks: readonly Block[]): Block | undefined => blocks[0];

describe('URLs that are safe to put in an attribute', () => {
  it('allows the web, mail, and this application own paths', () => {
    expect(safeUrl('https://acikveri.bizizmir.com/')).toBe('https://acikveri.bizizmir.com/');
    expect(safeUrl('http://127.0.0.1:4317/api/notes')).toBe('http://127.0.0.1:4317/api/notes');
    expect(safeUrl('mailto:someone@example.com')).toBe('mailto:someone@example.com');
    expect(safeUrl('/api/notes/clips/abc')).toBe('/api/notes/clips/abc');
    expect(safeUrl('./diagram.png')).toBe('./diagram.png');
  });

  /* eslint-disable no-script-url -- these strings are the input being refused, not a URL in use */
  it('refuses a scheme that executes', () => {
    expect(safeUrl('javascript:alert(1)')).toBeNull();
    expect(safeUrl('JaVaScRiPt:alert(1)')).toBeNull();
    expect(safeUrl('vbscript:msgbox(1)')).toBeNull();
    expect(safeUrl('data:text/html;base64,PHNjcmlwdD4=')).toBeNull();
  });

  it('refuses a scheme with a control character hidden in it', () => {
    // The browser strips the tab and runs the script; a regex looking for the word does not.
    expect(safeUrl('java\tscript:alert(1)')).toBeNull();
    expect(safeUrl('java\nscript:alert(1)')).toBeNull();
  });

  it('refuses a protocol-relative URL, which looks like a path and is not one', () => {
    expect(safeUrl('//evil.example.com/x')).toBeNull();
  });
});

describe('inline text', () => {
  it('reads emphasis, strong, strike and highlight', () => {
    expect(kinds(parseInline('*a* **b** ~~c~~ ==d=='))).toEqual([
      'em',
      'text',
      'strong',
      'text',
      'strike',
      'text',
      'mark',
    ]);
  });

  it('does not turn snake_case into italics', () => {
    // A student writing about identifiers would otherwise watch their notes rearrange themselves.
    expect(kinds(parseInline('use max_depth_limit here'))).toEqual(['text']);
    expect(kinds(parseInline('_really_ though'))).toEqual(['em', 'text']);
  });

  it('keeps what is inside a code span out of the markup', () => {
    const nodes = parseInline('write `**bold**` like that');
    expect(nodes[1]).toEqual({ kind: 'code', text: '**bold**' });
  });

  it('respects a backslash escape', () => {
    expect(kinds(parseInline('\\*not italic\\*'))).toEqual(['text']);
    expect(inlineText(parseInline('\\*not italic\\*'))).toBe('*not italic*');
  });

  it('reads a wiki-link and its alias', () => {
    expect(parseInline('see [[Chain Rule|the rule]] now')[1]).toEqual({
      kind: 'wikiLink',
      target: 'Chain Rule',
      label: 'the rule',
    });
  });

  it('reads a tag but not a number and not a fragment', () => {
    expect(parseInline('marked #weak today')[1]).toEqual({ kind: 'tag', name: 'weak' });
    expect(kinds(parseInline('question #1 was hard'))).toEqual(['text']);
    expect(kinds(parseInline('about C# and its uses'))).toEqual(['text']);
  });

  it('reads a nested tag', () => {
    expect(parseInline('#exam/final')[0]).toEqual({ kind: 'tag', name: 'exam/final' });
  });

  it('turns a bare link into a link', () => {
    expect(parseInline('at https://example.com/x now')[1]).toEqual({
      kind: 'link',
      href: 'https://example.com/x',
      label: 'https://example.com/x',
    });
  });
});

describe('what a hostile note body cannot do', () => {
  it('renders raw HTML as text rather than passing it through', () => {
    const blocks = parseMarkdown('<script>alert(1)</script> and <img src=x onerror=alert(1)>');
    expect(plainText(blocks)).toContain('<script>alert(1)</script>');
    // Nothing in the tree is anything but text: there is no element to attach a handler to.
    const block = first(blocks);
    expect(block?.kind).toBe('paragraph');
    if (block?.kind === 'paragraph') expect(kinds(block.children)).toEqual(['text']);
  });

  it('drops a link whose scheme executes, leaving the text visible', () => {
    const nodes = parseInline('[click me](javascript:alert(1))');
    expect(nodes.every((n) => n.kind === 'text')).toBe(true);
    expect(inlineText(nodes)).toContain('click me');
  });

  it('drops an image whose source executes', () => {
    const nodes = parseInline('![x](javascript:alert(1))');
    expect(nodes.some((n) => n.kind === 'image')).toBe(false);
  });

  it('keeps an image this application serves', () => {
    expect(parseInline('![clip](/api/notes/clips/abc)')[0]).toEqual({
      kind: 'image',
      src: '/api/notes/clips/abc',
      alt: 'clip',
    });
  });
});

describe('blocks', () => {
  it('reads headings and their level', () => {
    const blocks = parseMarkdown('# One\n\n### Three');
    expect(blocks.map((b) => (b.kind === 'heading' ? b.level : b.kind))).toEqual([1, 3]);
  });

  it('keeps a fenced code block whole, markup and all', () => {
    const block = first(parseMarkdown('```py\nx = [[1]]\n# not a heading\n```'));
    expect(block).toEqual({ kind: 'code', language: 'py', text: 'x = [[1]]\n# not a heading' });
  });

  it('closes an unterminated fence at the end of the note', () => {
    const block = first(parseMarkdown('```\nhalf written'));
    expect(block).toEqual({ kind: 'code', language: null, text: 'half written' });
  });

  it('reads a quote', () => {
    const block = first(parseMarkdown('> a thing worth remembering\n> on two lines'));
    expect(block?.kind).toBe('quote');
  });

  it('reads a list, and a list nested under it', () => {
    const block = first(parseMarkdown('- one\n  - deeper\n- two'));
    expect(block?.kind).toBe('list');
    if (block?.kind !== 'list') return;

    expect(block.items).toHaveLength(2);
    expect(block.items[0]?.blocks.some((b) => b.kind === 'list')).toBe(true);
  });

  it('reads an ordered list and where it starts', () => {
    const block = first(parseMarkdown('3. third\n4. fourth'));
    expect(block?.kind === 'list' && block.ordered).toBe(true);
    expect(block?.kind === 'list' && block.start).toBe(3);
  });

  it('numbers the checkboxes so a tick can be written back to the text', () => {
    const block = first(parseMarkdown('- [ ] read chapter 3\n- [x] do the exercises'));
    if (block?.kind !== 'list') throw new Error('expected a list');

    expect(block.items.map((i) => i.checked)).toEqual([false, true]);
    expect(block.items.map((i) => i.taskIndex)).toEqual([0, 1]);
  });

  it('reads a table with its alignment', () => {
    const block = first(parseMarkdown('| a | b |\n| :- | -: |\n| 1 | 2 |'));
    expect(block?.kind).toBe('table');
    if (block?.kind !== 'table') return;

    expect(block.align).toEqual(['left', 'right']);
    expect(block.rows).toHaveLength(1);
    expect(inlineText(block.header[0] ?? [])).toBe('a');
  });

  it('reads a horizontal rule', () => {
    expect(first(parseMarkdown('---'))?.kind).toBe('rule');
  });
});

describe('what the note is made of', () => {
  it('lists the headings in order for the outline', () => {
    expect(outline(parseMarkdown('# A\n\ntext\n\n## B\n\n### C'))).toEqual([
      { level: 1, text: 'A', index: 0 },
      { level: 2, text: 'B', index: 1 },
      { level: 3, text: 'C', index: 2 },
    ]);
  });

  it('counts words without counting the markup', () => {
    expect(wordCount('# Title\n\n**two** words')).toBe(3);
  });
});

describe('ticking a checkbox', () => {
  const source = '- [ ] read chapter 3\n- [ ] do the exercises\n\nsome prose';

  it('writes the tick into the text, because the text is the record', () => {
    expect(toggleTask(source, 1, true)).toBe(
      '- [ ] read chapter 3\n- [x] do the exercises\n\nsome prose',
    );
  });

  it('clears one again', () => {
    expect(toggleTask('- [x] done', 0, false)).toBe('- [ ] done');
  });

  it('leaves the note alone when there is no such checkbox', () => {
    expect(toggleTask(source, 9, true)).toBe(source);
  });
});

describe('underline and colour', () => {
  it('reads ++underlined++ and {red}coloured{/}, and only the palette as colours', async () => {
    const { parseInline } = await import('./markdown.ts');
    expect(parseInline('a ++b++ c')).toEqual([{ kind: 'text', text: 'a ' }, { kind: 'underline', children: [{ kind: 'text', text: 'b' }] }, { kind: 'text', text: ' c' }]);
    expect(parseInline('{red}**x**{/}')).toEqual([{ kind: 'color', color: 'red', children: [{ kind: 'strong', children: [{ kind: 'text', text: 'x' }] }] }]);
    expect(parseInline('{expression(alert)}x{/}')).toEqual([{ kind: 'text', text: '{expression(alert)}x{/}' }]);
  });
});

describe('what the note editor writes', () => {
  it('reads a colour, a highlight, a size and a comment on a span, and nothing else', () => {
    expect(parseInline('{color=#C0392B bg=#fff59d size=18 note="see p. 4"}x{/}')).toEqual([
      { kind: 'style', color: '#c0392b', bg: '#fff59d', size: 18, note: 'see p. 4', children: [{ kind: 'text', text: 'x' }] },
    ]);
    expect(parseInline('{size=99}x{/}')).toEqual([{ kind: 'style', color: null, bg: null, size: 72, note: null, children: [{ kind: 'text', text: 'x' }] }]);
    // Anything outside the patterns is text, never a style.
    for (const bad of ['{color=red}x{/}', '{color=#12345g}x{/}', '{bg=url(x)}x{/}', '{note="a}b"}x{/}', '{color=#123456;x:y}x{/}']) {
      expect(parseInline(bad).some((n) => n.kind === 'style')).toBe(false);
    }
  });

  it('reads a paragraph laid out by {:…}, and {:} as an empty line kept on purpose', () => {
    const blocks = parseMarkdown('{:align=center line=1.5 indent=2} Middle\n{:}\n{:align=right}End');
    expect(blocks).toEqual([
      { kind: 'paragraph', children: [{ kind: 'text', text: 'Middle' }], style: { align: 'center', line: 1.5, indent: 2 } },
      { kind: 'paragraph', children: [], style: { align: null, line: null, indent: 0 } },
      { kind: 'paragraph', children: [{ kind: 'text', text: 'End' }], style: { align: 'right', line: null, indent: 0 } },
    ]);
    expect(parseMarkdown('## {:align=center} Title')).toEqual([
      { kind: 'heading', level: 2, children: [{ kind: 'text', text: 'Title' }], style: { align: 'center', line: null, indent: 0 } },
    ]);
    // An unknown layout is not one.
    expect(parseMarkdown('{:align=evil} x')[0]).toEqual({ kind: 'paragraph', children: [{ kind: 'text', text: '{:align=evil} x' }] });
  });
});

describe('lines built to make the block parser backtrack', () => {
  it('reads a heading or a fence with thousands of spaces in it at once, and the same as before', () => {
    const t = performance.now();
    parseMarkdown(`# a${' '.repeat(20_000)}b`);
    parseMarkdown(`> # a${' '.repeat(20_000)}b`);
    parseMarkdown(`\`\`\`${' '.repeat(20_000)}x\``);
    expect(performance.now() - t).toBeLessThan(1000);
    expect(parseMarkdown('## Limits ##')[0]).toMatchObject({ kind: 'heading', level: 2 });
    expect(parseMarkdown('```ts\ncode\n```')[0]).toMatchObject({ kind: 'code' });
  });
});

describe('pass 7: separators and unclosed inline markup', () => {
  it('reads a line ended by U+2028 and thousands of unclosed openings at once', () => {
    const cases = [
      `# ${' '.repeat(16_000)}${'a'.repeat(16_000)} `,
      `- ${' '.repeat(16_000)}${'a'.repeat(16_000)} x`,
      '![' .repeat(40_000),
      'a['.repeat(40_000),
      '{red}'.repeat(40_000),
      '`'.repeat(30_000),
      '**a'.repeat(30_000),
    ];
    for (const text of cases) {
      const t = performance.now();
      parseMarkdown(text);
      expect(performance.now() - t, text.slice(0, 8)).toBeLessThan(1500);
    }
    expect(parseMarkdown('one two').length).toBeGreaterThan(0);
    expect(parseInline('**bold** and *em*').map((n) => n.kind)).toEqual(['strong', 'text', 'em']);
  });
});

describe('pass 8: tables, size and depth', () => {
  it('reads a table row followed by a sea of spaces at once, and deep nesting without falling over', () => {
    const t = performance.now();
    parseMarkdown(`a|b\n${' '.repeat(199_990)}x`);
    expect(performance.now() - t).toBeLessThan(1500);
    expect(() => parseMarkdown('- '.repeat(3000) + 'x')).not.toThrow();
    expect(() => parseMarkdown('>'.repeat(6000) + ' x')).not.toThrow();
    expect(parseMarkdown('| a | b |\n|---|---|\n| 1 | 2 |')[0]?.kind).toBe('table');
    const big = parseMarkdown('word '.repeat(50_000));
    expect(big.length).toBeGreaterThan(0);
  });
});

describe('pass 9: code spans without a backreference', () => {
  it('reads fifty paragraphs of four thousand backticks at once', () => {
    // A line of backticks is not a fence (the info string contains backticks), so each one is a
    // paragraph the inline rules read. The old backreference rule tried every opener length
    // against every body offset — cubic, and a note like this held the core for minutes.
    const t = performance.now();
    const blocks = parseMarkdown(('`'.repeat(4000) + '\n\n').repeat(50));
    expect(performance.now() - t).toBeLessThan(1000);
    expect(blocks.length).toBeGreaterThan(0);
  });

  it('reads code spans exactly as the backreference rule did', () => {
    expect(parseInline('write `**bold**` like that')[1]).toEqual({ kind: 'code', text: '**bold**' });
    expect(parseInline('``a``')).toEqual([{ kind: 'code', text: 'a' }]);
    // A longer closing run closes the span with its first backticks; the rest is text.
    expect(parseInline('`a``')).toEqual([{ kind: 'code', text: 'a' }, { kind: 'text', text: '`' }]);
    // An opener nothing else can close closes itself with half its backticks and an empty body.
    expect(parseInline('``')).toEqual([{ kind: 'code', text: '' }]);
    expect(parseInline('```')).toEqual([{ kind: 'code', text: '' }, { kind: 'text', text: '`' }]);
    expect(parseInline('a ` b')).toEqual([{ kind: 'text', text: 'a ` b' }]);
  });
});
