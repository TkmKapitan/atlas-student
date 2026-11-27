/**
 * Format detection and dispatch.
 *
 * Detection is by content, never by filename. The extension is caller-supplied — from an
 * upload form, a URL, or a bundle — and a `.pdf` that is actually a ZIP should be read as what
 * it is, not as what it claims.
 */

import { ok, err, atlasError, type Result, type AtlasError } from '@atlas/contracts';
import { isZip } from './zip.ts';
import { parsePdf, isPdf } from './parsers/pdf.ts';
import { parseDocx, parsePptx, detectOffice } from './parsers/office.ts';
import { parseHtml, parseText, looksLikeHtml } from './parsers/web.ts';
import { emptyDocument, type ParsedDocument } from './parsers/types.ts';

export type { ParsedDocument, ParsedPage } from './parsers/types.ts';

export interface ParseOptions {
  /** Only used to disambiguate plain text from Markdown, which are byte-identical. */
  readonly filename?: string;
  readonly mime?: string;
}

const IMAGE_MAGIC: readonly { bytes: readonly number[]; mime: string }[] = [
  { bytes: [0x89, 0x50, 0x4e, 0x47], mime: 'image/png' },
  { bytes: [0xff, 0xd8, 0xff], mime: 'image/jpeg' },
  { bytes: [0x47, 0x49, 0x46, 0x38], mime: 'image/gif' },
  { bytes: [0x42, 0x4d], mime: 'image/bmp' },
];

export function detectImage(data: Uint8Array): string | null {
  for (const { bytes, mime } of IMAGE_MAGIC) {
    if (bytes.every((b, i) => data[i] === b)) return mime;
  }
  // WEBP is "RIFF????WEBP".
  if (
    data[0] === 0x52 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x46 &&
    data[8] === 0x57 && data[9] === 0x45 && data[10] === 0x42 && data[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

export async function parseDocument(
  data: Uint8Array,
  options: ParseOptions = {},
): Promise<Result<ParsedDocument, AtlasError>> {
  if (data.byteLength === 0) {
    return err(atlasError('validation_failed', 'the file is empty'));
  }

  try {
    if (isPdf(data)) return ok(await parsePdf(data));

    if (isZip(data)) {
      const kind = detectOffice(data);
      if (kind === 'docx') return ok(parseDocx(data));
      if (kind === 'pptx') return ok(parsePptx(data));
      if (kind === 'xlsx') {
        return err(
          atlasError('unsupported', 'spreadsheets are not supported yet — export it as PDF'),
        );
      }
      return err(atlasError('unsupported', 'this ZIP is not a Word or PowerPoint document'));
    }

    const imageMime = detectImage(data);
    if (imageMime) {
      // An image is one page with no text layer — not zero pages. The distinction matters:
      // the OCR pass works through `document_page` rows, and a document with none of them
      // would be permanently unreadable with nothing to show for it.
      return ok({
        ...emptyDocument('image'),
        pages: [{ pageNo: 1, text: '', needsOcr: true }],
        meta: { mime: imageMime, bytes: data.byteLength },
        pagesNeedingOcr: [1],
      });
    }

    if (looksLikeHtml(data)) return ok(parseHtml(data));

    if (isProbablyText(data)) {
      const markdown = /\.(md|markdown)$/i.test(options.filename ?? '');
      return ok(parseText(data, markdown ? 'markdown' : 'text'));
    }

    return err(
      atlasError('unsupported', 'unrecognised file type', {
        details: { firstBytes: [...data.subarray(0, 8)] },
      }),
    );
  } catch (e) {
    return err(
      atlasError('corrupt_data', `could not read the file: ${e instanceof Error ? e.message : String(e)}`, {
        cause: e,
      }),
    );
  }
}

/**
 * Heuristic: mostly printable, no NUL bytes in the first kilobyte.
 *
 * A NUL almost always means binary, and treating binary as text produces a page of mojibake
 * that looks like successfully extracted content — worse than refusing.
 */
export function isProbablyText(data: Uint8Array): boolean {
  const sample = data.subarray(0, 1024);
  let printable = 0;
  for (const byte of sample) {
    if (byte === 0) return false;
    if (byte === 9 || byte === 10 || byte === 13 || (byte >= 32 && byte < 127) || byte >= 128) {
      printable++;
    }
  }
  return printable / sample.length > 0.9;
}
