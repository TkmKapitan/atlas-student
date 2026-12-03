/**
 * PDF text extraction.
 *
 * Uses pdf.js because PDF text extraction is genuinely hard — font encodings, CMaps, compressed
 * streams — and a hand-rolled version would silently mangle exactly the maths-heavy documents
 * this system exists to read.
 *
 * The important behaviour here is the honest failure: a PDF of scanned lecture notes parses
 * perfectly and contains no text at all. Reporting that as an empty document would be a lie, so
 * such pages are flagged for OCR instead.
 */

import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { existsSync } from 'node:fs';
import { normaliseText, type ParsedDocument, type ParsedPage } from './types.ts';

/** Below this many characters, a page is almost certainly an image rather than text. */
const MIN_CHARS_PER_PAGE = 24;

/**
 * A PDF claiming more pages than this is refused outright.
 *
 * Page trees may share one page object across thousands of Kids entries, so a few megabytes
 * can present an unbounded number of valid pages — each one a database row and a step in a
 * write transaction that would block the desk and the phone for hours.
 */
export const MAX_PAGES = 2_000;

interface TextItem {
  str?: string;
  transform?: number[];
  hasEOL?: boolean;
}

export async function parsePdf(data: Uint8Array): Promise<ParsedDocument> {
  // pdf.js ships a browser build by default; the legacy build is the one that runs in Node.
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

  const assets = pdfjsAssetDirs();

  // The loading task, not just the promise: it owns the worker, and destroying it is what
  // actually releases the resources. Leaking one per document would keep the process alive.
  const loadingTask = pdfjs.getDocument({
    // A copy, because pdf.js transfers ownership of the buffer it is handed.
    data: new Uint8Array(data),
    // Fonts and CMaps are read from the installed package, never fetched. Ingestion must work
    // offline, and a document must never be able to make the machine reach out.
    disableFontFace: true,
    useSystemFonts: false,
    ...(assets ? { standardFontDataUrl: assets.fonts, cMapUrl: assets.cmaps, cMapPacked: true } : {}),
  });
  const doc = await loadingTask.promise;

  const pages: ParsedPage[] = [];
  const needsOcr: number[] = [];

  try {
    if (doc.numPages > MAX_PAGES) {
      throw new Error(`this PDF claims ${doc.numPages} pages; the limit is ${MAX_PAGES}`);
    }
    for (let pageNo = 1; pageNo <= doc.numPages; pageNo++) {
      const page = await doc.getPage(pageNo);
      try {
        const content = await page.getTextContent();
        const text = normaliseText(joinItems(content.items as TextItem[]));
        const thin = text.length < MIN_CHARS_PER_PAGE;
        if (thin) needsOcr.push(pageNo);
        pages.push({ pageNo, text, needsOcr: thin });
      } finally {
        page.cleanup();
      }
    }

    const meta = await doc.getMetadata().catch(() => null);
    const info = (meta?.info ?? {}) as Record<string, unknown>;
    // Written on a tablet: whatever text the file carries is the slides underneath or the app's
    // guess at the handwriting, so every page is read from its picture.
    const handwritten = [info.Creator, info.Producer].some((v) => typeof v === 'string' && NOTE_APPS.test(v));
    if (handwritten) {
      needsOcr.splice(0, needsOcr.length, ...pages.map((p) => p.pageNo));
      for (let i = 0; i < pages.length; i++) pages[i] = { ...pages[i]!, needsOcr: true };
    }

    return {
      kind: 'pdf',
      pages,
      title: typeof info.Title === 'string' && info.Title.trim() ? info.Title.trim() : null,
      meta: {
        pageCount: doc.numPages,
        author: typeof info.Author === 'string' ? info.Author : null,
        producer: typeof info.Producer === 'string' ? info.Producer : null,
        handwritten,
      },
      pagesNeedingOcr: needsOcr,
    };
  } finally {
    await loadingTask.destroy();
  }
}

/** Note-taking apps, as they sign the PDFs they export (Creator or Producer). */
export const NOTE_APPS =
  /goodnotes|notability|samsung notes|noteshelf|flexcil|onenote|squid|remarkable|supernote|nebo\b|collanote|zoomnotes|notein|penultimate|kilonotes|xournal|notewise|fluid ?notes|boox|scribe/i;

/**
 * Reassemble text items into lines.
 *
 * pdf.js returns positioned fragments, not lines. Grouping by vertical position is what turns
 * "Week" "3" ":" "Derivatives" back into a line a syllabus parser can actually read; joining
 * them blindly produces one long ribbon in which no structure survives.
 */
function joinItems(items: readonly TextItem[]): string {
  const lines = new Map<number, { x: number; str: string }[]>();

  for (const item of items) {
    const str = item.str ?? '';
    if (str.length === 0) continue;
    const transform = item.transform;
    const x = transform?.[4] ?? 0;
    const y = transform?.[5] ?? 0;
    // Round to whole points: glyphs on one visual line vary by fractions.
    const key = Math.round(y);
    const line = lines.get(key);
    if (line) line.push({ x, str });
    else lines.set(key, [{ x, str }]);
  }

  return [...lines.entries()]
    .sort((a, b) => b[0] - a[0]) // PDF y grows upward, so descending is top-to-bottom
    .map(([, fragments]) =>
      fragments
        .sort((a, b) => a.x - b.x)
        .map((f) => f.str)
        .join('')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter((line) => line.length > 0)
    .join('\n');
}

/**
 * Locate the font and CMap data shipped inside pdfjs-dist.
 *
 * Without these, pdf.js warns on every document and falls back for standard fonts — and CMaps
 * are what make non-Latin and symbol-heavy PDFs (which is to say, maths) extract correctly.
 * Resolved from the installed package so the paths are local and no fetch is ever attempted.
 */
export function pdfjsAssetDirs(): { fonts: string; cmaps: string } | null {
  try {
    const require = createRequire(import.meta.url);
    const root = dirname(require.resolve('pdfjs-dist/package.json'));
    const fontDir = join(root, 'standard_fonts');
    const cmapDir = join(root, 'cmaps');
    if (!existsSync(fontDir) || !existsSync(cmapDir)) return null;

    // Two constraints that look contradictory on Windows: `getDocument` validates that the
    // value ends in a forward slash, while the Node data factory reads it with `fs`, which
    // rejects a file:// URL. A plain path with forward slashes satisfies both — Node accepts
    // forward slashes in Windows paths.
    const asDir = (path: string): string => `${path.replace(/\\/g, '/')}/`;
    return { fonts: asDir(fontDir), cmaps: asDir(cmapDir) };
  } catch {
    // Extraction still works without them; it is only less accurate on unusual fonts.
    return null;
  }
}

export const isPdf = (data: Uint8Array): boolean =>
  data.byteLength > 4 &&
  data[0] === 0x25 && data[1] === 0x50 && data[2] === 0x44 && data[3] === 0x46; // %PDF
