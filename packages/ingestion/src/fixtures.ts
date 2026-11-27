/**
 * Real files, built in memory, for tests.
 *
 * Byte-level fixtures rather than mocks: a parser that passes against a hand-made object and
 * fails against an actual PDF has tested nothing. These produce genuinely valid PDF, DOCX and
 * PPTX files that any reader would open.
 */

import { deflateRawSync, deflateSync, crc32 } from 'node:zlib';

// --- PDF ---------------------------------------------------------------------

/**
 * A minimal but valid PDF with one text-bearing page per entry.
 *
 * Written by hand because every PDF library is either native or enormous, and the goal is to
 * exercise the extractor against real PDF syntax — objects, an xref table, a content stream —
 * not to produce something beautiful.
 */
export function makePdf(pages: readonly string[], title = 'Test Document'): Uint8Array {
  const objects: string[] = [];
  const pageCount = Math.max(1, pages.length);

  // 1 catalog, 2 pages tree, 3 font, then per page: page object + content stream.
  const pageIds = Array.from({ length: pageCount }, (_, i) => 4 + i * 2);

  objects.push(`<< /Type /Catalog /Pages 2 0 R >>`);
  objects.push(
    `<< /Type /Pages /Count ${pageCount} /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] >>`,
  );
  objects.push(`<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>`);

  const streams: { id: number; content: string }[] = [];

  for (let i = 0; i < pageCount; i++) {
    const pageId = pageIds[i]!;
    const contentId = pageId + 1;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ` +
        `/Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    // One Tj per line, moved down the page, so the extractor's line grouping is exercised.
    const lines = (pages[i] ?? '').split('\n');
    const body = lines
      .map((line, n) => `BT /F1 12 Tf 72 ${720 - n * 16} Td (${escapePdf(line)}) Tj ET`)
      .join('\n');
    objects.push('');
    streams.push({ id: contentId, content: body });
  }

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  let objNo = 1;

  const emit = (body: string): void => {
    offsets[objNo] = pdf.length;
    pdf += `${objNo} 0 obj\n${body}\nendobj\n`;
    objNo++;
  };

  emit(objects[0]!);
  emit(objects[1]!);
  emit(objects[2]!);

  for (let i = 0; i < pageCount; i++) {
    emit(objects[3 + i * 2]!);
    const stream = streams[i]!;
    offsets[objNo] = pdf.length;
    pdf += `${objNo} 0 obj\n<< /Length ${stream.content.length} >>\nstream\n${stream.content}\nendstream\nendobj\n`;
    objNo++;
  }

  const infoId = objNo;
  offsets[objNo] = pdf.length;
  pdf += `${objNo} 0 obj\n<< /Title (${escapePdf(title)}) >>\nendobj\n`;
  objNo++;

  const xrefStart = pdf.length;
  pdf += `xref\n0 ${objNo}\n0000000000 65535 f \n`;
  for (let i = 1; i < objNo; i++) {
    pdf += `${String(offsets[i] ?? 0).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objNo} /Root 1 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;

  return new Uint8Array(Buffer.from(pdf, 'latin1'));
}

/** A PDF with pages but no text — what a scan looks like to a parser. */
export function makeScannedPdf(pageCount = 2): Uint8Array {
  return makePdf(Array.from({ length: pageCount }, () => ''), 'Scanned Notes');
}

const escapePdf = (s: string): string => s.replace(/([\\()])/g, '\\$1');

// --- ZIP (for DOCX / PPTX) ---------------------------------------------------

interface ZipInput {
  readonly name: string;
  readonly content: string;
}

/** A real ZIP archive: local headers, deflate, central directory, EOCD. */
export function makeZip(files: readonly ZipInput[]): Uint8Array {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, 'utf8');
    const raw = Buffer.from(file.content, 'utf8');
    const deflated = deflateRawSync(raw);
    const crc = crc32(raw);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0, 6); // flags
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(0, 10); // time
    local.writeUInt16LE(0, 12); // date
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(deflated.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    locals.push(local, deflated);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(deflated.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centrals.push(central);

    offset += local.length + deflated.length;
  }

  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return new Uint8Array(Buffer.concat([...locals, centralBuf, eocd]));
}

const xmlEscape = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function makeDocx(paragraphs: readonly string[], title = 'Test Doc'): Uint8Array {
  const body = paragraphs
    .map((p) => `<w:p><w:r><w:t>${xmlEscape(p)}</w:t></w:r></w:p>`)
    .join('');
  return makeZip([
    {
      name: '[Content_Types].xml',
      content: '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    },
    {
      name: 'docProps/core.xml',
      content: `<?xml version="1.0"?><cp:coreProperties xmlns:cp="x" xmlns:dc="y"><dc:title>${xmlEscape(title)}</dc:title></cp:coreProperties>`,
    },
    {
      name: 'word/document.xml',
      content: `<?xml version="1.0"?><w:document xmlns:w="w"><w:body>${body}</w:body></w:document>`,
    },
  ]);
}

export function makePptx(slides: readonly (readonly string[])[], title = 'Test Deck'): Uint8Array {
  const files: ZipInput[] = [
    {
      name: '[Content_Types].xml',
      content: '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    },
    {
      name: 'docProps/core.xml',
      content: `<?xml version="1.0"?><cp:coreProperties xmlns:cp="x" xmlns:dc="y"><dc:title>${xmlEscape(title)}</dc:title></cp:coreProperties>`,
    },
  ];

  slides.forEach((lines, i) => {
    const paragraphs = lines
      .map((l) => `<a:p><a:r><a:t>${xmlEscape(l)}</a:t></a:r></a:p>`)
      .join('');
    files.push({
      name: `ppt/slides/slide${i + 1}.xml`,
      content: `<?xml version="1.0"?><p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:txBody>${paragraphs}</p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
    });
  });

  return makeZip(files);
}


// --- page images -------------------------------------------------------------

export interface GreyBitmap {
  readonly width: number;
  readonly height: number;
  readonly grey: Uint8Array;
}

/** A blank sheet: paper white, nothing on it. */
export function blankPage(width = 1200, height = 1600): GreyBitmap {
  return { width, height, grey: new Uint8Array(width * height).fill(248) };
}

/**
 * A page that looks like text to the image statistics.
 *
 * Not readable by anything, and not meant to be: it exists so the ink-budget and focus checks
 * can be tested against pixels with the density and edge structure of a real page, which is
 * the property those checks actually depend on.
 */
export function textLikePage(width = 1200, height = 1600, lines = 34): GreyBitmap {
  const grey = new Uint8Array(width * height).fill(248);
  const margin = Math.round(width * 0.1);
  const step = Math.floor(height / (lines + 2));
  const thickness = Math.max(2, Math.round(step * 0.28));

  for (let n = 1; n <= lines; n++) {
    const top = n * step;
    // Ragged right edge and word gaps, so the page has vertical strokes rather than one long
    // bar — edge density is the whole point of the fixture.
    const right = width - margin - ((n * 37) % Math.round(width * 0.25));
    for (let y = top; y < top + thickness && y < height; y++) {
      for (let x = margin; x < right; x++) {
        if (x % 11 < 8) grey[y * width + x] = 24;
      }
    }
  }
  return { width, height, grey };
}

/** A blurred page: real ink, no sharp edges. What an out-of-focus photograph looks like. */
export function blurredPage(width = 1200, height = 1600): GreyBitmap {
  const source = textLikePage(width, height);
  const grey = new Uint8Array(width * height);
  const radius = 12;
  for (let y = 0; y < height; y++) {
    let sum = 0;
    let count = 0;
    for (let x = -radius; x <= radius; x++) {
      const sx = Math.min(width - 1, Math.max(0, x));
      sum += source.grey[y * width + sx]!;
      count++;
    }
    for (let x = 0; x < width; x++) {
      grey[y * width + x] = Math.round(sum / count);
      const add = Math.min(width - 1, x + radius + 1);
      const drop = Math.max(0, x - radius);
      sum += source.grey[y * width + add]! - source.grey[y * width + drop]!;
    }
  }
  return { width, height, grey };
}

/**
 * A PDF whose pages are photographs — no text layer, one greyscale image each.
 *
 * This is the file the OCR path exists for: a book someone photographed page by page.
 */
export function makeImagePdf(pages: readonly GreyBitmap[]): Uint8Array {
  const parts: Buffer[] = [];
  const offsets: number[] = [];
  let position = 0;

  const push = (value: string | Buffer): void => {
    const buffer = typeof value === 'string' ? Buffer.from(value, 'latin1') : value;
    parts.push(buffer);
    position += buffer.length;
  };
  const object = (id: number, body: string): void => {
    offsets[id] = position;
    push(id + ' 0 obj\n' + body + '\nendobj\n');
  };

  // 1 catalog, 2 page tree, then per page: page, image, content.
  const pageIds = pages.map((_, i) => 3 + i * 3);

  push('%PDF-1.4\n');
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(
    2,
    '<< /Type /Pages /Count ' + pages.length + ' /Kids [' +
      pageIds.map((id) => id + ' 0 R').join(' ') + '] >>',
  );

  pages.forEach((page, i) => {
    const pageId = pageIds[i]!;
    const imageId = pageId + 1;
    const contentId = pageId + 2;

    object(
      pageId,
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + page.width + ' ' + page.height + '] ' +
        '/Resources << /XObject << /Im0 ' + imageId + ' 0 R >> >> /Contents ' + contentId + ' 0 R >>',
    );

    const stream = deflateSync(Buffer.from(page.grey));
    offsets[imageId] = position;
    push(
      imageId + ' 0 obj\n<< /Type /XObject /Subtype /Image /Width ' + page.width +
        ' /Height ' + page.height + ' /ColorSpace /DeviceGray /BitsPerComponent 8 ' +
        '/Filter /FlateDecode /Length ' + stream.length + ' >>\nstream\n',
    );
    push(stream);
    push('\nendstream\nendobj\n');

    const content = 'q ' + page.width + ' 0 0 ' + page.height + ' 0 0 cm /Im0 Do Q';
    object(contentId, '<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream');
  });

  const last = 2 + pages.length * 3;
  const xrefStart = position;
  let xref = 'xref\n0 ' + (last + 1) + '\n0000000000 65535 f \n';
  for (let id = 1; id <= last; id++) {
    xref += String(offsets[id] ?? 0).padStart(10, '0') + ' 00000 n \n';
  }
  xref += 'trailer\n<< /Size ' + (last + 1) + ' /Root 1 0 R >>\nstartxref\n' + xrefStart + '\n%%EOF\n';
  push(xref);

  return new Uint8Array(Buffer.concat(parts));
}

/**
 * A JPEG header with no image data.
 *
 * Enough to exercise the marker walk that finds the frame dimensions, which is the part worth
 * testing; producing real JPEG entropy-coded data by hand would test nothing extra.
 */
export function makeJpegHeader(width: number, height: number, components = 3): Uint8Array {
  const app0 = Buffer.from([
    0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00,
    0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
  ]);
  const sofLength = 8 + components * 3;
  const sof = Buffer.alloc(2 + sofLength);
  sof.writeUInt16BE(0xffc0, 0);
  sof.writeUInt16BE(sofLength, 2);
  sof[4] = 8;
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  sof[9] = components;
  for (let c = 0; c < components; c++) {
    sof[10 + c * 3] = c + 1;
    sof[11 + c * 3] = 0x11;
    sof[12 + c * 3] = 0;
  }
  return new Uint8Array(
    Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof, Buffer.from([0xff, 0xd9])]),
  );
}

// --- other -------------------------------------------------------------------

export const makePng = (): Uint8Array =>
  new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
  ]);

export const bytes = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'utf8'));

/** A syllabus with the structure the extractor is meant to find. */
export const SYLLABUS_TEXT = [
  'MATH 101 - Calculus I',
  'Instructor: Dr. Emmy Noether',
  'ECTS: 6',
  '',
  'Course Description',
  'An introduction to differential and integral calculus of one variable.',
  '',
  'Weekly Schedule',
  'Week 1: Functions and Graphs',
  'Week 2: Function Composition',
  'Week 3: Limits and Continuity',
  'Week 4: The Derivative',
  'Week 5: The Chain Rule',
  '',
  'Assessment',
  'Midterm Exam: 40%',
  'Final Exam: 50%',
  'Homework: 10%',
].join('\n');
