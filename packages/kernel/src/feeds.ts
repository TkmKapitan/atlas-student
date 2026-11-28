/**
 * Reading a feed, without trusting it.
 *
 * A YouTube channel, a university's news page and an arXiv query all publish the same two formats:
 * RSS 2.0 and Atom. Both are XML, which is where the danger is — a general XML parser resolves
 * entities, and an entity can name a file. `<!ENTITY x SYSTEM "file:///C:/Data/app.db">` in a
 * document this machine fetched, expanded by a parser that was only trying to be helpful, is the
 * whole of the XXE class of bugs and it reads exactly like a feature.
 *
 * So this is a scanner, not a parser. It finds the item elements, pulls the handful of fields that
 * matter, and decodes only the five entities XML defines plus numeric references. A DOCTYPE is not
 * honoured, an internal subset is not read, and there is no code path that can be made to open a
 * file or a socket, because there is no code here that opens anything.
 *
 * Two smaller properties, both learned the same way:
 *
 *   **Nothing nested is interpreted.** A description arrives full of HTML — WordPress puts an
 *   entire `<img>` and a `<div>` in every one — and that HTML is stripped to text here rather than
 *   anywhere downstream. Text that has been through this function is safe to store and safe to
 *   render, and there is exactly one place to check that claim.
 *
 *   **There is a ceiling.** A feed is a few dozen items. A file claiming to be a feed and
 *   containing two hundred thousand of them is not a feed, and the read stops rather than turning
 *   an accident into an out-of-memory.
 */

import { elements, findTag, stripTags, unwrapCdata } from '@atlas/contracts';

/** The DOCTYPE, internal subset included, found with literal searches (one pass). */
function withoutDoctype(xml: string): string {
  const start = /<!DOCTYPE/i.exec(xml);
  if (!start) return xml;
  const gt = xml.indexOf('>', start.index);
  const bracket = xml.indexOf('[', start.index);
  let end = gt;
  if (bracket !== -1 && (gt === -1 || bracket < gt)) {
    const close = xml.indexOf(']', bracket);
    end = close === -1 ? -1 : xml.indexOf('>', close);
  }
  return end === -1 ? xml.slice(0, start.index) : xml.slice(0, start.index) + xml.slice(end + 1);
}

/** Items past this are ignored. Every real feed is far under it; nothing legitimate is lost. */
const MAX_ITEMS = 200;

/** Long enough for a real abstract, short enough that a stored summary is a summary. */
const MAX_SUMMARY = 1200;
const MAX_TITLE = 300;

export interface FeedItem {
  /** The publisher's own identifier, for recognising an item already seen. Falls back to the link. */
  readonly id: string;
  readonly title: string;
  readonly link: string | null;
  readonly summary: string | null;
  readonly author: string | null;
  /** As published, unparsed — the caller decides what a date means in its own timezone. */
  readonly published: string | null;
}

/**
 * The items in an RSS or Atom document.
 *
 * One function for both, because the caller does not care and the difference is four tag names.
 */
export function parseFeed(xml: string): FeedItem[] {
  // A DOCTYPE cannot do anything here, since nothing expands entities — but removing it first
  // means no later regex can be confused by an internal subset that happens to contain `<item>`.
  const body = withoutDoctype(xml);

  const items: FeedItem[] = [];
  for (const block of blocks(body, 'item').concat(blocks(body, 'entry'))) {
    const item = readItem(block);
    if (item !== null) items.push(item);
    if (items.length >= MAX_ITEMS) break;
  }
  return items;
}

/**
 * Every `<name>…</name>` region, without recursing — feeds do not nest items inside items. Read in
 * one pass (contracts' markup.ts), so a feed of unclosed `<item ` cannot stall the core.
 */
const blocks = (xml: string, name: string): string[] => elements(xml, [name], MAX_ITEMS);

function readItem(block: string): FeedItem | null {
  const title = text(tag(block, 'title'));
  const link = readLink(block);
  if (title.length === 0 && link === null) return null;

  const summary =
    text(tag(block, 'description')) ||
    text(tag(block, 'summary')) ||
    text(tag(block, 'media:description')) ||
    text(tag(block, 'content'));

  const id = text(tag(block, 'guid')) || text(tag(block, 'id')) || link || title;
  const published =
    text(tag(block, 'pubDate')) || text(tag(block, 'published')) || text(tag(block, 'updated'));
  const author = text(tag(block, 'dc:creator')) || text(tag(block, 'name'));

  return {
    id: id.slice(0, 300),
    title: title.slice(0, MAX_TITLE),
    link,
    summary: summary.length > 0 ? summary.slice(0, MAX_SUMMARY) : null,
    author: author.length > 0 ? author.slice(0, 120) : null,
    published: published.length > 0 ? published.slice(0, 60) : null,
  };
}

/**
 * The item's address.
 *
 * RSS puts it in the element's text; Atom puts it in an attribute, and puts several — the one
 * worth having is `rel="alternate"`, which is the page a reader should open, as against
 * `rel="self"` or an enclosure. Atom also allows `rel` to be omitted, in which case alternate is
 * what it means.
 */
function readLink(block: string): string | null {
  const plain = text(tag(block, 'link'));
  if (plain.startsWith('http')) return plain.slice(0, 500);

  const hrefs: string[] = [];
  for (let at = findTag(block, ['link']); at !== null && hrefs.length < 50; at = findTag(block, ['link'], at.end)) hrefs.push(at.attrs);
  for (const attrs of hrefs) {
    if (/rel\s*=\s*["'](?:self|enclosure|edit|replies)["']/i.test(attrs)) continue;
    const href = /href\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
    if (href !== undefined && href.startsWith('http')) return decode(href).slice(0, 500);
  }
  return null;
}

/** The contents of the first `<name>` element, or empty. Namespaced names are matched literally. */
const tag = (block: string, name: string): string => elements(block, [name], 1)[0] ?? '';

/**
 * A feed field as plain text.
 *
 * CDATA unwrapped, markup removed, entities decoded — **in that order**, and the order is the
 * point. Decoding before stripping would turn `&lt;script&gt;` into a tag that the strip then
 * removes, quietly deleting content the publisher meant literally; worse, a strip-then-decode
 * mistake in the other direction is how text that looks clean arrives carrying markup.
 */
function text(raw: string): string {
  return decode(
    stripTags(unwrapCdata(raw), ' '),
  )
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The five entities XML defines, and numeric references. Nothing else.
 *
 * Named entities beyond these five are an HTML idea, not an XML one, and honouring them would mean
 * carrying a table that is mostly typography. A feed that writes `&nbsp;` gets the literal text
 * back, which is visibly odd and harmless — the correct trade for a document this machine fetched
 * from somewhere it does not control.
 */
function decode(text: string): string {
  return text
    .replace(/&#x([0-9a-f]{1,6});/gi, (_, hex: string) => codePoint(parseInt(hex, 16)))
    .replace(/&#(\d{1,7});/g, (_, dec: string) => codePoint(parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    // Ampersand last, so `&amp;lt;` decodes to the text `&lt;` rather than to a `<`.
    .replace(/&amp;/g, '&');
}

function codePoint(value: number): string {
  // Surrogates and out-of-range values are not characters; `fromCodePoint` throws on the latter.
  if (!Number.isFinite(value) || value <= 0 || value > 0x10ffff) return '';
  if (value >= 0xd800 && value <= 0xdfff) return '';
  return String.fromCodePoint(value);
}
