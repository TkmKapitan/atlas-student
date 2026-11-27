/**
 * Markup, read in one forward pass.
 *
 * Every function here takes time proportional to the length of its input, whatever that input
 * is. That is the whole reason this file exists. The obvious regular expressions for this job —
 * `/<[^>]+>/g`, `/<title\b[^>]*>/`, `/<tr\b[^>]*>([\s\S]*?)<\/tr>/` — are quadratic on hostile
 * input: every `<` with no `>` after it sends `[^>]*` to the end of the text, from every one of
 * them. A 60 KB `.docx` that unzips to 64 MB of `<`, or a pasted link to a page of `<a ` with
 * nothing closing it, held the core's only thread for as long as anyone cared to wait — the
 * desk, the phone and the backup with it.
 *
 * So: search with `indexOf`, read names with a sticky expression that cannot run past the name,
 * and when a `<` has no `>` after it, stop — nothing after it can close a tag either.
 */

export interface Tag {
  /** The element name, lower-cased, namespace prefix included (`w:p`); empty for `<!…>`, `<?…>`. */
  readonly name: string;
  readonly closing: boolean;
  /** The tag as written, from `<` to `>`. */
  readonly raw: string;
}

const NAME = /[A-Za-z][\w:.-]*/y;

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Every tag replaced by what `replace` returns for it (`null` keeps it as written); the text
 * between tags is kept. A `<` not followed by a name, `/name`, `!` or `?` is text, and so is
 * everything after a `<` that never closes.
 */
export function mapTags(text: string, replace: (tag: Tag) => string | null): string {
  const out: string[] = [];
  let at = 0;
  let scan = 0;
  for (;;) {
    const lt = text.indexOf('<', scan);
    if (lt === -1) break;
    let p = lt + 1;
    const closing = text[p] === '/';
    if (closing) p += 1;
    let name = '';
    if (!closing && (text[p] === '!' || text[p] === '?')) {
      p += 1;
    } else {
      NAME.lastIndex = p;
      const m = NAME.exec(text);
      if (m === null) {
        scan = lt + 1;
        continue;
      }
      name = m[0].toLowerCase();
      p = NAME.lastIndex;
    }
    const gt = text.indexOf('>', p);
    if (gt === -1) break;
    const replacement = replace({ name, closing, raw: text.slice(lt, gt + 1) });
    if (replacement !== null) {
      out.push(text.slice(at, lt), replacement);
      at = gt + 1;
    }
    scan = gt + 1;
  }
  out.push(text.slice(at));
  return out.join('');
}

/** Every tag replaced by `sep`. */
export const stripTags = (text: string, sep = ''): string => mapTags(text, () => sep);

/**
 * Comments, and the named elements with everything inside them, replaced by `sep`. An element
 * that never closes takes the rest of the text with it; a self-closing one (`<svg/>`) is only
 * itself.
 */
export function dropElements(text: string, names: ReadonlySet<string>, sep = ' '): string {
  const out: string[] = [];
  let at = 0;
  let scan = 0;
  for (;;) {
    const lt = text.indexOf('<', scan);
    if (lt === -1) break;
    if (text.startsWith('<!--', lt)) {
      out.push(text.slice(at, lt), sep);
      const end = text.indexOf('-->', lt + 4);
      if (end === -1) return out.join('');
      at = scan = end + 3;
      continue;
    }
    NAME.lastIndex = lt + 1;
    const m = NAME.exec(text);
    if (m === null) {
      scan = lt + 1;
      continue;
    }
    const gt = text.indexOf('>', NAME.lastIndex);
    if (gt === -1) break;
    const name = m[0].toLowerCase();
    if (!names.has(name)) {
      scan = gt + 1;
      continue;
    }
    out.push(text.slice(at, lt), sep);
    if (text[gt - 1] === '/') {
      at = scan = gt + 1;
      continue;
    }
    const close = new RegExp(`</${escapeRegExp(name)}\\s*>`, 'gi');
    close.lastIndex = gt + 1;
    const c = close.exec(text);
    if (c === null) return out.join('');
    at = scan = close.lastIndex;
  }
  out.push(text.slice(at));
  return out.join('');
}

export interface FoundTag {
  readonly name: string;
  /** Where the `<` is. */
  readonly start: number;
  /** Just past the `>`. */
  readonly end: number;
  /** What is between the name and the `>`. */
  readonly attrs: string;
}

/** The first opening tag named one of `names` (any case) at or after `from`, or null. */
export function findTag(text: string, names: readonly string[], from = 0): FoundTag | null {
  const open = new RegExp(`<(${names.map(escapeRegExp).join('|')})(?=[\\s/>])`, 'gi');
  open.lastIndex = from;
  const m = open.exec(text);
  if (m === null) return null;
  const afterName = m.index + m[0].length;
  const gt = text.indexOf('>', afterName);
  if (gt === -1) return null;
  return { name: (m[1] ?? '').toLowerCase(), start: m.index, end: gt + 1, attrs: text.slice(afterName, gt) };
}

/**
 * The contents of each element named one of `names`, in order, not recursing: what lies between
 * an opening tag and the next closing tag of any of those names. Stops at an element that never
 * closes.
 */
export function elements(text: string, names: readonly string[], limit = Number.POSITIVE_INFINITY): string[] {
  const out: string[] = [];
  const close = new RegExp(`</(?:${names.map(escapeRegExp).join('|')})\\s*>`, 'gi');
  let from = 0;
  while (out.length < limit) {
    const open = findTag(text, names, from);
    if (open === null) break;
    if (text[open.end - 2] === '/') {
      out.push('');
      from = open.end;
      continue;
    }
    close.lastIndex = open.end;
    const c = close.exec(text);
    if (c === null) break;
    out.push(text.slice(open.end, c.index));
    from = close.lastIndex;
  }
  return out;
}

/** `<![CDATA[…]]>` sections unwrapped to their contents; one that never ends is left as written. */
export function unwrapCdata(text: string): string {
  const out: string[] = [];
  let at = 0;
  for (;;) {
    const start = text.indexOf('<![CDATA[', at);
    if (start === -1) break;
    const end = text.indexOf(']]>', start + 9);
    if (end === -1) break;
    out.push(text.slice(at, start), text.slice(start + 9, end));
    at = end + 3;
  }
  out.push(text.slice(at));
  return out.join('');
}
