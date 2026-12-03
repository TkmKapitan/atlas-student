/**
 * Markdown, parsed into a shape that is safe to render (§39, §46).
 *
 * The notes editor shows the text as it will be read, not as it was typed — headings look like
 * headings, a clipped image out of a textbook appears in the note, a checkbox can be ticked. That
 * is table stakes for a notebook somebody will actually keep, and it is also the most dangerous
 * feature in one, because the usual way to render Markdown is to produce a string of HTML and
 * hand it to the browser.
 *
 * This parser never produces HTML. It produces a tree of tagged records, and the client turns
 * those into elements one node at a time. There is no path from a note's text to markup:
 *
 *   - raw HTML in the source is not passed through; it is text and renders as text, so a note
 *     containing `<script>` or `<img onerror=…>` shows those characters and does nothing;
 *   - every URL is checked against a scheme allowlist here, in the parser, so `javascript:` in a
 *     link or an image never reaches an attribute at all;
 *   - nothing here evaluates, reads a clock, or performs IO.
 *
 * That matters more than it looks. A note body can arrive from a synced device, from a PDF's
 * extracted text, or one day from a model's summary — none of which are the student's own
 * typing, and all of which end up in this function.
 *
 * Deliberately not implemented: reference-style links, HTML blocks, footnotes. Each is a real
 * Markdown feature and none is a thing a student writes in a note about the chain rule.
 */

// --- the tree ----------------------------------------------------------------

export const NOTE_COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'gray'] as const;
export type NoteColor = (typeof NOTE_COLORS)[number];

export type Inline =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'strong'; readonly children: readonly Inline[] }
  | { readonly kind: 'em'; readonly children: readonly Inline[] }
  | { readonly kind: 'strike'; readonly children: readonly Inline[] }
  | { readonly kind: 'mark'; readonly children: readonly Inline[] }
  /** `++underlined++` */
  | { readonly kind: 'underline'; readonly children: readonly Inline[] }
  /** `{red}coloured{/}` — one of a fixed palette, so a note can never carry arbitrary styling. */
  | { readonly kind: 'color'; readonly color: NoteColor; readonly children: readonly Inline[] }
  /**
   * `{color=#c0392b bg=#fff59d size=18 note="check this"}text{/}` — what the note editor writes
   * for a text colour, a highlight colour, a size and a comment. Every value is checked by its
   * pattern here (six hex digits, a whole number of pixels, a note without quotes or braces), so
   * nothing but those reaches a style.
   */
  | {
      readonly kind: 'style';
      readonly color: string | null;
      readonly bg: string | null;
      readonly size: number | null;
      readonly note: string | null;
      readonly children: readonly Inline[];
    }
  | { readonly kind: 'code'; readonly text: string }
  /** `[[Chain Rule]]`, or `[[Chain Rule|the rule for composites]]`. */
  | { readonly kind: 'wikiLink'; readonly target: string; readonly label: string }
  | { readonly kind: 'link'; readonly href: string; readonly label: string }
  | { readonly kind: 'image'; readonly src: string; readonly alt: string }
  | { readonly kind: 'tag'; readonly name: string };

export interface ListItem {
  readonly blocks: readonly Block[];
  /** null when the item is not a task; otherwise whether the box is ticked. */
  readonly checked: boolean | null;
  /**
   * Which checkbox this is, counting from the top of the note.
   *
   * The editor uses it to tick a box by rewriting the source, which is the only way a rendered
   * checkbox can be honest: the text is the record, and a tick that lived only in the rendering
   * would be gone the next time the note was opened.
   */
  readonly taskIndex: number | null;
}

/**
 * How a paragraph or heading is laid out, from a `{:align=center line=1.5 indent=2}` at its start.
 * A paragraph that is only `{:}` is an empty line the student left on purpose.
 */
export interface BlockStyle {
  readonly align: 'left' | 'center' | 'right' | 'justify' | null;
  readonly line: number | null;
  readonly indent: number;
}

export type Block =
  | { readonly kind: 'heading'; readonly level: number; readonly children: readonly Inline[]; readonly style?: BlockStyle }
  | { readonly kind: 'paragraph'; readonly children: readonly Inline[]; readonly style?: BlockStyle }
  | { readonly kind: 'quote'; readonly blocks: readonly Block[] }
  | {
      readonly kind: 'list';
      readonly ordered: boolean;
      readonly start: number;
      readonly items: readonly ListItem[];
    }
  | { readonly kind: 'code'; readonly language: string | null; readonly text: string }
  | { readonly kind: 'rule' }
  | {
      readonly kind: 'table';
      readonly header: readonly (readonly Inline[])[];
      readonly rows: readonly (readonly (readonly Inline[])[])[];
      readonly align: readonly ('left' | 'center' | 'right')[];
    };

// --- names -------------------------------------------------------------------

/** Turkish letters that `normalize('NFKD')` will not take apart, mapped by hand. */
const TURKISH: Record<string, string> = {
  ç: 'c',
  Ç: 'c',
  ğ: 'g',
  Ğ: 'g',
  ı: 'i',
  İ: 'i',
  ö: 'o',
  Ö: 'o',
  ş: 's',
  Ş: 's',
  ü: 'u',
  Ü: 'u',
};

/**
 * What a wiki-link resolves against: a name, reduced to something stable.
 *
 * It lives beside the parser rather than beside the storage because both ends need it and they
 * must agree exactly. Two functions that disagree about what "Zincir Kuralı" slugs to produce
 * links that look broken in the graph and work in the editor, which is a bug nobody can see.
 *
 * The Turkish letters are mapped before the Unicode decomposition, because `ı` and `İ` are not
 * decorated Latin letters — decomposition leaves them alone and the ASCII fold then drops them.
 */
export function noteSlug(title: string): string {
  return (
    title
      .replace(/[çÇğĞıİöÖşŞüÜ]/g, (c) => TURKISH[c] ?? c)
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/gu, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 80) || 'note'
  );
}

// --- URLs --------------------------------------------------------------------

/**
 * A URL that is safe to put in an attribute, or null.
 *
 * An allowlist rather than a blocklist, and applied in the parser rather than the renderer,
 * because a blocklist has to anticipate `JaVaScRiPt:`, a tab in the middle of a scheme, and a
 * data URL carrying an SVG with a script in it — while an allowlist only has to know what a note
 * legitimately links to: a page on the web, an address, or something this application serves.
 *
 * Protocol-relative URLs (`//host/path`) are rejected: they look like a path and are not one.
 */
export function safeUrl(raw: string): string | null {
  const url = raw.trim();
  if (url.length === 0 || url.length > 2048) return null;

  // Control characters are how a scheme gets smuggled past a naive check.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f<>"'`\\]/.test(url)) return null;

  if (url.startsWith('//')) return null;
  if (url.startsWith('/') || url.startsWith('./') || url.startsWith('#')) return url;

  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(url);
  if (!scheme) return url.includes(':') ? null : url; // a bare relative path

  const name = (scheme[1] ?? '').toLowerCase();
  return name === 'http' || name === 'https' || name === 'mailto' ? url : null;
}

// --- inline ------------------------------------------------------------------

/** One attribute of a `{…}text{/}` span; see the 'style' node. */
const STYLE_ATTR = '(?:(?:color|bg)=#[0-9a-fA-F]{6}|size=\\d{1,2}|note="[^"{}\\n\\\\]{1,500}")';

interface Rule {
  readonly pattern: RegExp;
  readonly make: (match: RegExpExecArray, previous: string) => Inline | null;
  /**
   * What must appear somewhere after the opening for the rule to have any chance: without it, a
   * text of ten thousand unclosed openings is read with ten thousand scans to its end.
   */
  readonly closer?: string;
}

/** True at a position where `_` or `#` may begin a token: start of text, space, or punctuation. */
const atBoundary = (previous: string): boolean =>
  previous === '' || /[\s([{,;:!?"']/.test(previous);

const RULES: readonly Rule[] = [
  // An escape first, so `\*not italic\*` survives everything below.
  {
    pattern: /\\([\\`*_{}[\]()#+\-.!~=|>])/y,
    make: (m) => ({ kind: 'text', text: m[1] ?? '' }),
  },

  {
    pattern: /!\[([^\]\n]*)\]\(\s*([^)\s]+)(?:\s+"[^"\n]*")?\s*\)/y,
    make: (m) => {
      const src = safeUrl(m[2] ?? '');
      return src === null ? null : { kind: 'image', src, alt: (m[1] ?? '').trim() };
    },
    closer: '](',
  },

  {
    pattern: /\[\[([^\]|\n]{1,120})(?:\|([^\]\n]{1,120}))?\]\]/y,
    make: (m) => {
      const target = (m[1] ?? '').trim();
      if (target.length === 0) return null;
      return { kind: 'wikiLink', target, label: (m[2] ?? target).trim() };
    },
    closer: ']]',
  },

  {
    pattern: /\[([^\]\n]*)\]\(\s*([^)\s]+)(?:\s+"[^"\n]*")?\s*\)/y,
    make: (m) => {
      const href = safeUrl(m[2] ?? '');
      if (href === null) return null;
      const label = (m[1] ?? '').trim();
      return { kind: 'link', href, label: label.length > 0 ? label : href };
    },
    closer: '](',
  },

  {
    pattern: /\*\*\*([\s\S]+?)\*\*\*/y,
    make: (m) => ({ kind: 'strong', children: [{ kind: 'em', children: parseInline(m[1] ?? '') }] }),
    closer: '***',
  },
  {
    pattern: /\*\*([\s\S]+?)\*\*/y,
    make: (m) => ({ kind: 'strong', children: parseInline(m[1] ?? '') }),
    closer: '**',
  },
  {
    pattern: /__([\s\S]+?)__/y,
    make: (m, previous) =>
      atBoundary(previous) ? { kind: 'strong', children: parseInline(m[1] ?? '') } : null,
    closer: '__',
  },
  {
    pattern: /\*([^\s*][\s\S]*?)\*/y,
    make: (m) => ({ kind: 'em', children: parseInline(m[1] ?? '') }),
    closer: '*',
  },
  {
    // Underscores only at a word boundary. `snake_case_names` are not emphasis, and a student
    // writing about identifiers would otherwise watch their notes rearrange themselves.
    pattern: /_([^\s_][\s\S]*?)_(?![\p{L}\p{N}])/uy,
    make: (m, previous) =>
      atBoundary(previous) ? { kind: 'em', children: parseInline(m[1] ?? '') } : null,
    closer: '_',
  },
  {
    pattern: /~~([\s\S]+?)~~/y,
    make: (m) => ({ kind: 'strike', children: parseInline(m[1] ?? '') }),
    closer: '~~',
  },
  {
    pattern: /==([\s\S]+?)==/y,
    make: (m) => ({ kind: 'mark', children: parseInline(m[1] ?? '') }),
    closer: '==',
  },
  {
    pattern: /\+\+([\s\S]+?)\+\+/y,
    make: (m) => ({ kind: 'underline', children: parseInline(m[1] ?? '') }),
    closer: '++',
  },
  {
    pattern: /\{(red|orange|yellow|green|blue|purple|gray)\}([\s\S]+?)\{\/\}/y,
    make: (m) => ({ kind: 'color', color: m[1] as NoteColor, children: parseInline(m[2] ?? '') }),
    closer: '{/}',
  },
  {
    pattern: new RegExp(`\\{(${STYLE_ATTR}(?: ${STYLE_ATTR})*)\\}([\\s\\S]+?)\\{\\/\\}`, 'y'),
    make: (m) => {
      const style = { color: null as string | null, bg: null as string | null, size: null as number | null, note: null as string | null };
      for (const a of (m[1] ?? '').matchAll(/(color|bg)=(#[0-9a-fA-F]{6})|size=(\d{1,2})|note="([^"{}\n\\]{1,500})"/g)) {
        if (a[1] === 'color') style.color = (a[2] ?? '').toLowerCase();
        else if (a[1] === 'bg') style.bg = (a[2] ?? '').toLowerCase();
        else if (a[3] !== undefined) style.size = Math.min(72, Math.max(8, Number(a[3])));
        else if (a[4] !== undefined) style.note = a[4];
      }
      return { kind: 'style', ...style, children: parseInline(m[2] ?? '') };
    },
    closer: '{/}',
  },

  {
    // A tag: `#analysis`, `#exam/final`. It has to start at a boundary, so the fragment in a bare
    // URL and the `#` in "C# is a language" are not tags, and it has to contain a letter, so the
    // `#1` in "question #1" stays what it looks like.
    pattern: /#([\p{L}\p{N}][\p{L}\p{N}_/-]{0,60})/uy,
    make: (m, previous) => {
      const name = m[1] ?? '';
      if (!atBoundary(previous) || !/\p{L}/u.test(name)) return null;
      return { kind: 'tag', name: name.replace(/[-/]+$/, '') };
    },
  },

  {
    pattern: /https?:\/\/[^\s<>()[\]]+/y,
    make: (m) => {
      const href = safeUrl(m[0]);
      return href === null ? null : { kind: 'link', href, label: m[0] };
    },
  },
];

/** Characters that can begin something other than plain text. Everything else is copied over. */
const SPECIAL = /[\\`![*_~=#h+{]/;

/**
 * Past this, a paragraph is shown as it is written. A real paragraph of a student's note is a few
 * hundred characters; one of twelve thousand is a paste, and reading markup out of it with rules
 * that can backtrack is how a single note froze the application.
 */
const MAX_INLINE = 4_000;

/**
 * A code span starting at `at`, read by measuring the opening backtick run and finding the
 * closing one with indexOf — the way contracts/markup.ts reads tags. The obvious expression,
 * /(`+)([\s\S]*?)\1/, nests a greedy opener, a lazy body and a backreference: a paragraph of a
 * few thousand backticks tries every opener length against every body offset, and held the core
 * for seconds on every save and search.
 *
 * The reading is the expression's: the longest opener any later run can close wins, a closing
 * run may be longer than the opener (its first backticks close the span), and an opener no later
 * run can close closes itself with half its backticks and an empty body.
 */
function codeSpanAt(source: string, at: number): { end: number; text: string } | null {
  let open = 1;
  while (source[at + open] === '`') open += 1;

  let widest = 0;
  let widestAt = -1;
  let close = -1;
  let scan = at + open;
  for (;;) {
    const q = source.indexOf('`', scan);
    if (q === -1) break;
    let run = 1;
    while (source[q + run] === '`') run += 1;
    if (run >= open) {
      close = q; // the whole opener is closed here; no longer opener is possible
      break;
    }
    if (run > widest) {
      widest = run;
      widestAt = q;
    }
    scan = q + run;
  }

  let k: number;
  let p: number;
  if (close !== -1) {
    k = open;
    p = close;
  } else if (widest > (open >> 1)) {
    k = widest;
    p = widestAt;
  } else if (open >= 2) {
    k = open >> 1;
    p = at + k;
  } else {
    return null;
  }
  return { end: p + k, text: source.slice(at + k, p).trim() };
}

export function parseInline(source: string): Inline[] {
  if (source.length > MAX_INLINE) return [{ kind: 'text', text: source }];
  const out: Inline[] = [];
  let text = '';
  let i = 0;
  // Where each closer last appears: a rule whose closer is not ahead is not tried at all.
  const lastClose = new Map<string, number>();
  const closerAhead = (closer: string, at: number): boolean => {
    let last = lastClose.get(closer);
    if (last === undefined) {
      last = source.lastIndexOf(closer);
      lastClose.set(closer, last);
    }
    return last > at;
  };

  const flush = (): void => {
    if (text.length > 0) {
      out.push({ kind: 'text', text });
      text = '';
    }
  };

  while (i < source.length) {
    const char = source[i] ?? '';
    if (!SPECIAL.test(char)) {
      text += char;
      i += 1;
      continue;
    }

    // Code spans before everything else: what is inside one is not markup. This is what stops a
    // note *about* Markdown from being mangled by the renderer displaying it.
    if (char === '`') {
      const span = codeSpanAt(source, i);
      if (span !== null) {
        flush();
        out.push({ kind: 'code', text: span.text });
        i = span.end;
      } else {
        text += char;
        i += 1;
      }
      continue;
    }

    let matched: Inline | null = null;
    let next = i;

    for (const rule of RULES) {
      if (rule.closer !== undefined && !closerAhead(rule.closer, i)) continue;
      rule.pattern.lastIndex = i;
      const m = rule.pattern.exec(source);
      if (!m) continue;

      const made = rule.make(m, i === 0 ? '' : (source[i - 1] ?? ''));
      if (made === null) continue;

      matched = made;
      next = i + m[0].length;
      break;
    }

    if (matched === null) {
      text += char;
      i += 1;
      continue;
    }

    // An escape produces text, and text belongs with the text around it: `\*not italic\*` is one
    // run of words, not three, and a renderer given three would be free to break lines between
    // them.
    if (matched.kind === 'text') {
      text += matched.text;
      i = next;
      continue;
    }

    flush();
    out.push(matched);
    i = next;
  }

  flush();
  return out;
}

/** The words, with the markup taken off — for search, previews and word counts. */
export function inlineText(nodes: readonly Inline[]): string {
  return nodes
    .map((node) => {
      switch (node.kind) {
        case 'text':
        case 'code':
          return node.text;
        case 'wikiLink':
        case 'link':
          return node.label;
        case 'image':
          return node.alt;
        case 'tag':
          return `#${node.name}`;
        default:
          return inlineText(node.children);
      }
    })
    .join('');
}

// --- blocks ------------------------------------------------------------------

/*
 * A fence and a heading, read in two steps rather than one expression: `\s*([^\s`]*)\s*$` and
 * `(.*?)\s*#*\s*$` try every split of a long run of spaces, and a line of a few thousand of them
 * (one pasted out of a PDF is enough) held the core for minutes on every save and search.
 */
const FENCE_START = /^(\s{0,3})(```|~~~)(.*)$/;
const HEADING_START = /^(#{1,6})\s+(.*)$/;

function fenceOf(line: string): [string, string, string, string] | null {
  const m = FENCE_START.exec(line);
  if (!m) return null;
  const info = (m[3] ?? '').trim();
  if (/[\s`]/.test(info)) return null;
  return [line, m[1] ?? '', m[2] ?? '```', info];
}

function headingOf(line: string): [string, string, string] | null {
  const m = HEADING_START.exec(line);
  if (!m) return null;
  let text = (m[2] ?? '').trimEnd();
  let end = text.length;
  while (end > 0 && text[end - 1] === '#') end -= 1;
  text = text.slice(0, end).trimEnd();
  return [line, m[1] ?? '#', text];
}

const FENCE = { exec: fenceOf, test: (line: string): boolean => fenceOf(line) !== null };
const HEADING = { exec: headingOf, test: (line: string): boolean => headingOf(line) !== null };
const RULE_LINE = /^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/;
const BULLET = /^(\s*)([-*+])\s+(.*)$/;
const NUMBERED = /^(\s*)(\d{1,9})[.)]\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const TASK = /^\[([ xX])\]\s+(.*)$/;
// Tested on the trimmed line, and only a short one: with spaces at both ends inside the pattern a
// line of a few hundred thousand spaces was tried every way, for a minute.
const TABLE_DIVIDER_RE = /^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?$/;
const TABLE_DIVIDER = {
  test: (line: string): boolean => {
    const t = line.trim();
    return t.length > 0 && t.length < 1000 && TABLE_DIVIDER_RE.test(t);
  },
};
const BLOCK_ATTRS = /^\{:((?:\s*(?:align=(?:left|center|right|justify)|line=(?:1|1\.15|1\.5|2|2\.5|3)|indent=[1-8]))*)\s*\}[ \t]?(.*)$/;

/** A `{:…}` prefix taken off a line: the layout, and what is left of the line. */
function blockAttrs(line: string): { style: BlockStyle; rest: string } | null {
  const m = BLOCK_ATTRS.exec(line.trim());
  if (!m) return null;
  const attrs = m[1] ?? '';
  const align = /align=(left|center|right|justify)/.exec(attrs)?.[1] as BlockStyle['align'] | undefined;
  const line_ = /line=([\d.]+)/.exec(attrs)?.[1];
  const indent = /indent=(\d)/.exec(attrs)?.[1];
  return {
    style: { align: align ?? null, line: line_ === undefined ? null : Number(line_), indent: indent === undefined ? 0 : Number(indent) },
    rest: m[2] ?? '',
  };
}

/** Counter threaded through the parse so every checkbox knows its own number. */
interface Counters {
  tasks: number;
  /** How many quotes and lists this is inside. */
  depth: number;
}

/** As much as a note may hold through the API; past it (a bundle's note, say) the rest is shown as written. */
const MAX_PARSED = 200_000;
/** Quotes and lists inside each other, at most this deep; deeper is shown as written. */
const MAX_DEPTH = 32;

export function parseMarkdown(source: string): Block[] {
  const head = source.length > MAX_PARSED ? source.slice(0, MAX_PARSED) : source;
  // U+2028/U+2029 end a line too: left inside one, `.` stops at them and the line rules backtrack.
  const lines = head.replace(/\r\n?|[\u2028\u2029]/g, '\n').split('\n');
  const blocks = parseLines(lines, { tasks: 0, depth: 0 });
  if (head.length < source.length) blocks.push({ kind: 'paragraph', children: [{ kind: 'text', text: source.slice(MAX_PARSED) }] });
  return blocks;
}

function parseLines(lines: readonly string[], counters: Counters): Block[] {
  if (counters.depth > MAX_DEPTH) return [{ kind: 'paragraph', children: [{ kind: 'text', text: lines.join('\n') }] }];
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? '';

    if (line.trim().length === 0) {
      i += 1;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[2] ?? '```';
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? '').trimStart().startsWith(marker)) {
        body.push(lines[i] ?? '');
        i += 1;
      }
      i += 1; // the closing fence, or the end of the note if it was never closed
      const language = (fence[3] ?? '').trim();
      blocks.push({
        kind: 'code',
        language: language.length > 0 ? language : null,
        text: body.join('\n'),
      });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      const laid = blockAttrs(heading[2] ?? '');
      blocks.push({
        kind: 'heading',
        level: (heading[1] ?? '#').length,
        children: parseInline(laid ? laid.rest : (heading[2] ?? '')),
        ...(laid ? { style: laid.style } : {}),
      });
      i += 1;
      continue;
    }

    if (RULE_LINE.test(line)) {
      blocks.push({ kind: 'rule' });
      i += 1;
      continue;
    }

    if (QUOTE.test(line)) {
      const inner: string[] = [];
      while (i < lines.length) {
        const quoted = QUOTE.exec(lines[i] ?? '');
        if (!quoted) break;
        inner.push(quoted[1] ?? '');
        i += 1;
      }
      counters.depth += 1;
      blocks.push({ kind: 'quote', blocks: parseLines(inner, counters) });
      counters.depth -= 1;
      continue;
    }

    if (BULLET.test(line) || NUMBERED.test(line)) {
      const [list, after] = parseList(lines, i, counters);
      blocks.push(list);
      i = after;
      continue;
    }

    if (line.includes('|') && TABLE_DIVIDER.test(lines[i + 1] ?? '')) {
      const [table, after] = parseTable(lines, i);
      blocks.push(table);
      i = after;
      continue;
    }

    // A paragraph: up to a blank line, or to the start of another kind of block — or of another
    // laid-out paragraph, which is how the note editor writes one line after another.
    const paragraph: string[] = [];
    const laid = blockAttrs(line);
    if (laid) {
      i += 1;
      if (laid.rest.trim().length > 0) paragraph.push(laid.rest.trim());
    }
    while (i < lines.length) {
      const next = lines[i] ?? '';
      if (
        next.trim().length === 0 ||
        BLOCK_ATTRS.test(next.trim()) ||
        FENCE.test(next) ||
        HEADING.test(next) ||
        RULE_LINE.test(next) ||
        QUOTE.test(next) ||
        BULLET.test(next) ||
        NUMBERED.test(next)
      ) {
        break;
      }
      paragraph.push(next.trim());
      i += 1;
    }
    blocks.push({ kind: 'paragraph', children: parseInline(paragraph.join('\n')), ...(laid ? { style: laid.style } : {}) });
  }

  return blocks;
}

/**
 * A list, and everything nested under it.
 *
 * Nesting is by indentation: a line indented past the marker that opened an item belongs to that
 * item, and is parsed as its own blocks once the indent is removed. That is how a sub-list two
 * levels down ends up two levels down instead of flattened into its parent.
 */
function parseList(lines: readonly string[], from: number, counters: Counters): [Block, number] {
  const first = lines[from] ?? '';
  const bulletOpener = BULLET.exec(first);
  const opener = bulletOpener ?? NUMBERED.exec(first);
  const ordered = bulletOpener === null;
  const indent = (opener?.[1] ?? '').length;
  const start = ordered ? Number(opener?.[2] ?? '1') : 1;

  const items: ListItem[] = [];
  let i = from;

  while (i < lines.length) {
    const line = lines[i] ?? '';

    if (line.trim().length === 0) {
      // A blank line ends the list unless what follows is still indented under it.
      const following = lines[i + 1] ?? '';
      const continues =
        following.trim().length > 0 && (following.match(/^\s*/)?.[0].length ?? 0) >= indent;
      if (!continues) break;
      i += 1;
      continue;
    }

    const bullet = BULLET.exec(line);
    const marker = bullet ?? NUMBERED.exec(line);
    if (!marker) break;

    const markerIndent = (marker[1] ?? '').length;
    if (markerIndent !== indent) break; // deeper lines were taken by the item above; shallower end it
    if ((bullet === null) !== ordered) break; // a different kind of list starts a new one

    const own: string[] = [marker[3] ?? ''];
    i += 1;

    while (i < lines.length) {
      const next = lines[i] ?? '';
      if (next.trim().length === 0) {
        const after = lines[i + 1] ?? '';
        if ((after.match(/^\s*/)?.[0].length ?? 0) <= indent) break;
        own.push('');
        i += 1;
        continue;
      }
      if ((next.match(/^\s*/)?.[0].length ?? 0) <= indent) break;
      own.push(next.slice(indent + 2));
      i += 1;
    }

    const task = TASK.exec(own[0] ?? '');
    let checked: boolean | null = null;
    let taskIndex: number | null = null;
    if (task) {
      checked = (task[1] ?? ' ').toLowerCase() === 'x';
      taskIndex = counters.tasks;
      counters.tasks += 1;
      own[0] = task[2] ?? '';
    }

    counters.depth += 1;
    items.push({ blocks: parseLines(own, counters), checked, taskIndex });
    counters.depth -= 1;
  }

  return [{ kind: 'list', ordered, start, items }, i];
}

function splitRow(line: string): string[] {
  let body = line.trim().replace(/^\|/, '');
  if (body.endsWith('|') && !body.endsWith('\\|')) body = body.slice(0, -1);
  // "\|" is a pipe inside a cell, as GitHub reads tables; the editor writes it that way.
  const cells: string[] = [];
  let cell = '';
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '\\' && body[i + 1] === '|') {
      cell += '|';
      i++;
    } else if (c === '|') {
      cells.push(cell.trim());
      cell = '';
    } else {
      cell += c;
    }
  }
  cells.push(cell.trim());
  return cells;
}

function parseTable(lines: readonly string[], from: number): [Block, number] {
  const header = splitRow(lines[from] ?? '').map((cell) => parseInline(cell));
  const align = splitRow(lines[from + 1] ?? '').map((cell) => {
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    return left && right ? 'center' : right ? 'right' : 'left';
  });

  const rows: Inline[][][] = [];
  let i = from + 2;
  while (i < lines.length && (lines[i] ?? '').includes('|') && (lines[i] ?? '').trim().length > 0) {
    rows.push(splitRow(lines[i] ?? '').map((cell) => parseInline(cell)));
    i += 1;
  }

  return [{ kind: 'table', header, align, rows }, i];
}

// --- what the note is made of ------------------------------------------------

export interface OutlineEntry {
  readonly level: number;
  readonly text: string;
  /** Position among the headings, which is what an anchor in the rendered note is keyed on. */
  readonly index: number;
}

/** The headings, so a long note can be navigated instead of scrolled. */
export function outline(blocks: readonly Block[]): OutlineEntry[] {
  const out: OutlineEntry[] = [];
  let index = 0;
  for (const block of blocks) {
    if (block.kind !== 'heading') continue;
    out.push({ level: block.level, text: inlineText(block.children), index });
    index += 1;
  }
  return out;
}

export function plainText(blocks: readonly Block[]): string {
  const parts: string[] = [];
  for (const block of blocks) {
    switch (block.kind) {
      case 'heading':
      case 'paragraph':
        parts.push(inlineText(block.children));
        break;
      case 'quote':
        parts.push(plainText(block.blocks));
        break;
      case 'list':
        for (const item of block.items) parts.push(plainText(item.blocks));
        break;
      case 'code':
        parts.push(block.text);
        break;
      case 'table':
        for (const row of [block.header, ...block.rows]) {
          parts.push(row.map((cell) => inlineText(cell)).join(' '));
        }
        break;
      case 'rule':
        break;
    }
  }
  return parts.join('\n');
}

/** Words in the note, ignoring markup. */
export function wordCount(source: string): number {
  const words = plainText(parseMarkdown(source)).match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu);
  return words?.length ?? 0;
}

/**
 * Tick or clear the nth checkbox in a note's source.
 *
 * Rewriting the text rather than keeping the state beside it: the note is the record, and a tick
 * that lived only in the rendering would be gone the next time the note was opened — the kind of
 * quiet loss that teaches a student not to trust the tool.
 */
export function toggleTask(source: string, taskIndex: number, checked: boolean): string {
  // U+2028/U+2029 end a line too: left inside one, `.` stops at them and the line rules backtrack.
  const lines = source.replace(/\r\n?|[\u2028\u2029]/g, '\n').split('\n');
  let seen = 0;

  for (let i = 0; i < lines.length; i++) {
    const marker = /^(\s*(?:[-*+]|\d{1,9}[.)])\s+)\[([ xX])\](\s.*)$/.exec(lines[i] ?? '');
    if (!marker) continue;

    if (seen === taskIndex) {
      lines[i] = `${marker[1] ?? ''}[${checked ? 'x' : ' '}]${marker[3] ?? ''}`;
      return lines.join('\n');
    }
    seen += 1;
  }
  return source;
}
