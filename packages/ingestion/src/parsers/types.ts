/**
 * What every parser produces.
 *
 * The shape is page-oriented even for formats that have no pages, because provenance is the
 * point: a fact extracted later has to be able to say *where* it came from, and "page 3" is
 * the only pointer a student can check by eye.
 */

export interface ParsedPage {
  /** 1-based. */
  readonly pageNo: number;
  readonly text: string;
  /** True when the page held no extractable text — usually a scan, so a candidate for OCR. */
  readonly needsOcr: boolean;
}

export interface ParsedDocument {
  readonly kind: 'pdf' | 'docx' | 'pptx' | 'html' | 'text' | 'markdown' | 'image' | 'unknown';
  readonly pages: readonly ParsedPage[];
  readonly title: string | null;
  /** Format-specific facts worth keeping — slide count, author, and so on. */
  readonly meta: Readonly<Record<string, unknown>>;
  /**
   * Pages with no text layer. A PDF of scanned lecture notes parses "successfully" and yields
   * nothing, which looks like an empty document unless this is reported honestly.
   */
  readonly pagesNeedingOcr: readonly number[];
}

export const emptyDocument = (kind: ParsedDocument['kind']): ParsedDocument => ({
  kind,
  pages: [],
  title: null,
  meta: {},
  pagesNeedingOcr: [],
});

/** Collapse the whitespace soup that text extraction produces, without losing paragraphs. */
export function normaliseText(raw: string): string {
  return raw
    .replace(/\r\n?/g, '\n')
    // Tab, non-breaking space, figure space, narrow no-break space — all of which PDF
    // extraction emits and none of which are visible in source if written literally.
    .replace(/[\t\u00a0\u2007\u202f]/g, ' ')
    .replace(/ {2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .trim();
}
