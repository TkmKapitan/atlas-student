/**
 * DOCX and PPTX.
 *
 * Both are ZIP archives of OOXML. Extraction goes through the XML rather than any rendering
 * layer, so it needs no fonts, no layout engine and no native code.
 *
 * The paragraph and slide boundaries matter more than they look: a syllabus is a list, and a
 * parser that flattens `<w:p>` into one ribbon of text destroys exactly the structure the
 * week-by-week extraction depends on.
 */

import { mapTags } from '@atlas/contracts';
import { readZipFile, readZipMatching, listZipEntries } from '../zip.ts';
import { normaliseText, type ParsedDocument, type ParsedPage } from './types.ts';

// --- DOCX -------------------------------------------------------------------

export function parseDocx(data: Uint8Array): ParsedDocument {
  const xml = readZipFile(data, 'word/document.xml');
  if (!xml) throw new Error('not a DOCX (word/document.xml is missing)');

  const text = normaliseText(paragraphsFrom(Buffer.from(xml).toString('utf8')));

  // Word has no page breaks in the XML unless they are explicit, so treating the body as one
  // page is honest — inventing page numbers would make provenance pointers lie.
  const pages: ParsedPage[] = text
    ? [{ pageNo: 1, text, needsOcr: false }]
    : [];

  return {
    kind: 'docx',
    pages,
    title: docPropTitle(data),
    meta: { paragraphs: text.split('\n').filter(Boolean).length },
    pagesNeedingOcr: [],
  };
}

/**
 * `<w:p>` is a paragraph, `<w:br/>` and `<w:tab/>` are breaks; everything else is inline. Read
 * in one pass (see `markup.ts` in contracts): the file came from anywhere, and a regular
 * expression over 64 MB of unclosed `<` holds the core for as long as anyone cares to wait.
 */
function paragraphsFrom(xml: string): string {
  return mapTags(xml, (t) => (t.closing ? (t.name === 'w:p' ? '\n' : '') : t.name === 'w:tab' ? ' ' : t.name === 'w:br' ? '\n' : ''))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

// --- PPTX -------------------------------------------------------------------

export function parsePptx(data: Uint8Array): ParsedDocument {
  const slides = readZipMatching(data, (name) => /^ppt\/slides\/slide\d+\.xml$/.test(name)).sort(
    (a, b) => slideNumber(a.name) - slideNumber(b.name),
  );

  if (slides.length === 0) throw new Error('not a PPTX (no slides found)');

  const pages: ParsedPage[] = [];
  const needsOcr: number[] = [];

  slides.forEach((slide, index) => {
    const text = normaliseText(slideText(Buffer.from(slide.data).toString('utf8')));
    const pageNo = index + 1;
    // A slide that is one big exported image yields nothing — a very common way lecture decks
    // are built, and worth flagging rather than silently dropping.
    const thin = text.length < 8;
    if (thin) needsOcr.push(pageNo);
    pages.push({ pageNo, text, needsOcr: thin });
  });

  return {
    kind: 'pptx',
    pages,
    title: docPropTitle(data),
    meta: { slideCount: slides.length },
    pagesNeedingOcr: needsOcr,
  };
}

/** `<a:p>` is a text paragraph inside a shape; `<a:t>` holds the runs. */
function slideText(xml: string): string {
  return mapTags(xml, (t) => (t.closing ? (t.name === 'a:p' ? '\n' : '') : t.name === 'a:br' ? '\n' : ''))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

const slideNumber = (name: string): number => Number(/slide(\d+)\.xml$/.exec(name)?.[1] ?? 0);

/** Both formats keep a title in the same place. */
function docPropTitle(data: Uint8Array): string | null {
  try {
    const core = readZipFile(data, 'docProps/core.xml');
    if (!core) return null;
    const xml = Buffer.from(core).toString('utf8');
    const title = /<dc:title>([^<]*)<\/dc:title>/.exec(xml)?.[1]?.trim();
    return title && title.length > 0 ? title : null;
  } catch {
    return null;
  }
}

// --- detection --------------------------------------------------------------

export type OfficeKind = 'docx' | 'pptx' | 'xlsx' | null;

/** Identify by archive contents, not by file extension, which is caller-supplied. */
export function detectOffice(data: Uint8Array): OfficeKind {
  try {
    const names = listZipEntries(data).map((e) => e.name);
    if (names.includes('word/document.xml')) return 'docx';
    if (names.some((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))) return 'pptx';
    if (names.includes('xl/workbook.xml')) return 'xlsx';
    return null;
  } catch {
    return null;
  }
}
