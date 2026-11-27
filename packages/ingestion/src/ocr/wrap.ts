/**
 * Wrapping a bare image so the PDF rasteriser can decode it.
 *
 * A student photographing a textbook page usually ends up with a JPEG, not a PDF. To run the
 * same pixel checks on it — the ink budget, the focus test, the shading correction — those
 * pixels have to be decoded, and decoding JPEG is not something to hand-write.
 *
 * The trick is that pdf.js already contains a good JPEG decoder, and PDF's own image encodings
 * are the same ones the image formats use: `DCTDecode` *is* JPEG, and Flate with predictor 15
 * *is* PNG's filtering. So the image is placed, byte for byte and without re-encoding, inside a
 * one-page PDF and read back through the path that already exists.
 *
 * Nothing is transcoded, so nothing is degraded. Formats that cannot be expressed this way are
 * refused rather than approximated, and the caller falls back to sending the file untouched.
 */

import { deflateSync, inflateSync } from 'node:zlib';

/** Beyond this, an image is not a page of notes and would exhaust memory on decode. */
const MAX_PIXELS = 80_000_000;

export interface WrappedImage {
  readonly pdf: Uint8Array;
  readonly width: number;
  readonly height: number;
}

export function wrapImageAsPdf(data: Uint8Array): WrappedImage | null {
  const jpeg = readJpegHeader(data);
  if (jpeg) {
    return build(data, jpeg.width, jpeg.height, {
      filter: '/DCTDecode',
      colourSpace: colourSpaceFor(jpeg.components),
      decodeParms: null,
    });
  }

  const png = readPng(data);
  if (png) {
    return build(png.idat, png.width, png.height, {
      filter: '/FlateDecode',
      colourSpace: png.colours === 1 ? '/DeviceGray' : '/DeviceRGB',
      // Predictor 15 is "PNG filtering, per row" — exactly what the IDAT stream already is.
      decodeParms: `<< /Predictor 15 /Colors ${png.colours} /BitsPerComponent 8 /Columns ${png.width} >>`,
    });
  }

  // A screenshot: alpha, a palette or 16 bits have no PDF equivalent, so these are decoded here —
  // flattened onto white, as the page would look — and the plain samples placed instead.
  const decoded = decodePng(data);
  if (decoded) {
    return build(deflateSync(decoded.samples), decoded.width, decoded.height, {
      filter: '/FlateDecode',
      colourSpace: decoded.colours === 1 ? '/DeviceGray' : '/DeviceRGB',
      decodeParms: null,
    });
  }

  return null;
}

// --- JPEG --------------------------------------------------------------------

/**
 * Walk the marker segments to the frame header.
 *
 * The dimensions live in SOF, which sits after a variable run of tables and metadata, so
 * there is no fixed offset to read. Progressive JPEG (SOF2) is included because phone cameras
 * and messaging apps produce it constantly.
 */
export function readJpegHeader(
  data: Uint8Array,
): { width: number; height: number; components: number } | null {
  if (data[0] !== 0xff || data[1] !== 0xd8) return null;

  let i = 2;
  while (i + 3 < data.length) {
    if (data[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = data[i + 1]!;
    // Padding and standalone markers carry no length field.
    if (marker === 0xff) {
      i++;
      continue;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return null; // end, or image data with no frame seen

    const length = (data[i + 2]! << 8) | data[i + 3]!;
    if (length < 2) return null;

    // SOF0/1/2/3 and the arithmetic-coded variants. DHT (c4), JPG (c8) and DAC (cc) are not
    // frame headers despite sitting in the same numeric range.
    const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrame) {
      if (i + 9 >= data.length) return null;
      const height = (data[i + 5]! << 8) | data[i + 6]!;
      const width = (data[i + 7]! << 8) | data[i + 8]!;
      const components = data[i + 9]!;
      if (width <= 0 || height <= 0 || width * height > MAX_PIXELS) return null;
      if (components !== 1 && components !== 3 && components !== 4) return null;
      return { width, height, components };
    }
    i += 2 + length;
  }
  return null;
}

const colourSpaceFor = (components: number): string =>
  components === 1 ? '/DeviceGray' : components === 4 ? '/DeviceCMYK' : '/DeviceRGB';

// --- PNG ---------------------------------------------------------------------

interface PngImage {
  readonly width: number;
  readonly height: number;
  readonly colours: 1 | 3;
  readonly idat: Uint8Array;
}

/**
 * Read enough of a PNG to re-emit its pixel stream inside a PDF.
 *
 * Only 8-bit greyscale and 8-bit RGB are accepted. Palette, alpha and 16-bit images have no
 * direct PDF equivalent, and building one would mean decoding and re-encoding — which is the
 * one thing this module exists to avoid.
 */
export function readPng(data: Uint8Array): PngImage | null {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (data.length < 33 || !signature.every((b, i) => data[i] === b)) return null;

  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const idats: Uint8Array[] = [];
  let width = 0;
  let height = 0;
  let colours: 1 | 3 = 3;
  let seenHeader = false;
  let offset = 8;

  while (offset + 8 <= data.length) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(data[offset + 4]!, data[offset + 5]!, data[offset + 6]!, data[offset + 7]!);
    const body = offset + 8;
    if (body + length + 4 > data.length) return null;

    if (type === 'IHDR') {
      width = view.getUint32(body);
      height = view.getUint32(body + 4);
      const bitDepth = data[body + 8]!;
      const colourType = data[body + 9]!;
      const interlace = data[body + 12]!;
      if (bitDepth !== 8 || interlace !== 0) return null;
      if (colourType !== 0 && colourType !== 2) return null;
      if (width <= 0 || height <= 0 || width * height > MAX_PIXELS) return null;
      colours = colourType === 0 ? 1 : 3;
      seenHeader = true;
    } else if (type === 'IDAT') {
      idats.push(data.subarray(body, body + length));
    } else if (type === 'IEND') {
      break;
    }

    offset = body + length + 4;
  }

  if (!seenHeader || idats.length === 0) return null;
  return { width, height, colours, idat: concat(idats) };
}

/** Decoding holds every pixel in memory four times over; a screenshot is far below this. */
const MAX_DECODED_PIXELS = 40_000_000;

/**
 * Decode any non-interlaced PNG to 8-bit grey or RGB samples, alpha composited onto white.
 *
 * Every chunk length, the declared size and the inflated length are checked before use: the
 * file came from outside, and a PNG that lies about its size must fail here, not in a buffer.
 */
export function decodePng(data: Uint8Array): { width: number; height: number; colours: 1 | 3; samples: Uint8Array } | null {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (data.length < 33 || !signature.every((b, i) => data[i] === b)) return null;

  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const idats: Uint8Array[] = [];
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colourType = -1;
  let palette: Uint8Array | null = null;
  let paletteAlpha: Uint8Array | null = null;
  let offset = 8;

  while (offset + 8 <= data.length) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(data[offset + 4]!, data[offset + 5]!, data[offset + 6]!, data[offset + 7]!);
    const body = offset + 8;
    if (body + length + 4 > data.length) return null;
    if (type === 'IHDR') {
      if (length < 13) return null;
      width = view.getUint32(body);
      height = view.getUint32(body + 4);
      bitDepth = data[body + 8]!;
      colourType = data[body + 9]!;
      if (data[body + 12] !== 0) return null; // interlaced
    } else if (type === 'PLTE') {
      palette = data.subarray(body, body + length);
    } else if (type === 'tRNS') {
      paletteAlpha = data.subarray(body, body + length);
    } else if (type === 'IDAT') {
      idats.push(data.subarray(body, body + length));
    } else if (type === 'IEND') {
      break;
    }
    offset = body + length + 4;
  }

  if (width <= 0 || height <= 0 || width * height > MAX_DECODED_PIXELS || idats.length === 0) return null;
  const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[colourType];
  if (channels === undefined) return null;
  const depthOk = colourType === 3 ? [1, 2, 4, 8].includes(bitDepth) : colourType === 0 ? [1, 2, 4, 8, 16].includes(bitDepth) : [8, 16].includes(bitDepth);
  if (!depthOk || (colourType === 3 && palette === null)) return null;

  const bitsPerPixel = channels * bitDepth;
  const stride = Math.ceil((width * bitsPerPixel) / 8);
  const pixelBytes = Math.max(1, bitsPerPixel >> 3);
  let raw: Uint8Array;
  try {
    raw = new Uint8Array(inflateSync(concat(idats), { maxOutputLength: (stride + 1) * height }));
  } catch {
    return null;
  }
  if (raw.length < (stride + 1) * height) return null;

  // Undo the per-row filters in place, row by row.
  const rows = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const src = y * (stride + 1) + 1;
    const out = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= pixelBytes ? rows[out + x - pixelBytes]! : 0;
      const b = y > 0 ? rows[out - stride + x]! : 0;
      const c = x >= pixelBytes && y > 0 ? rows[out - stride + x - pixelBytes]! : 0;
      const v = raw[src + x]!;
      let r: number;
      if (filter === 0) r = v;
      else if (filter === 1) r = v + a;
      else if (filter === 2) r = v + b;
      else if (filter === 3) r = v + ((a + b) >> 1);
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        r = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      } else return null;
      rows[out + x] = r & 0xff;
    }
  }

  const grey = colourType === 0 || colourType === 4;
  const colours: 1 | 3 = grey ? 1 : 3;
  const samples = new Uint8Array(width * height * colours);
  const sample = (row: number, index: number): number => {
    // The index-th sample of a row, scaled to 8 bits.
    if (bitDepth === 8) return rows[row + index]!;
    if (bitDepth === 16) return rows[row + index * 2]!;
    const bit = index * bitDepth;
    const value = (rows[row + (bit >> 3)]! >> (8 - bitDepth - (bit & 7))) & ((1 << bitDepth) - 1);
    return colourType === 3 ? value : Math.round((value * 255) / ((1 << bitDepth) - 1));
  };
  const onWhite = (value: number, alpha: number): number => Math.round((value * alpha + 255 * (255 - alpha)) / 255);

  for (let y = 0; y < height; y++) {
    const row = y * stride;
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * colours;
      if (colourType === 3) {
        const index = sample(row, x);
        if (index * 3 + 2 >= palette!.length) return null;
        const alpha = paletteAlpha && index < paletteAlpha.length ? paletteAlpha[index]! : 255;
        for (let k = 0; k < 3; k++) samples[at + k] = onWhite(palette![index * 3 + k]!, alpha);
      } else {
        const alpha = colourType === 4 ? sample(row, x * 2 + 1) : colourType === 6 ? sample(row, x * 4 + 3) : 255;
        for (let k = 0; k < colours; k++) samples[at + k] = onWhite(sample(row, x * channels + k), alpha);
      }
    }
  }
  return { width, height, colours, samples };
}

// --- PDF assembly ------------------------------------------------------------

function build(
  stream: Uint8Array,
  width: number,
  height: number,
  image: { filter: string; colourSpace: string; decodeParms: string | null },
): WrappedImage {
  const content = `q ${width} 0 0 ${height} 0 0 cm /Im0 Do Q`;
  const offsets: number[] = [];
  const parts: Buffer[] = [];
  let position = 0;

  const push = (text: string | Buffer): void => {
    const buffer = typeof text === 'string' ? Buffer.from(text, 'latin1') : text;
    parts.push(buffer);
    position += buffer.length;
  };
  const object = (id: number, body: string): void => {
    offsets[id] = position;
    push(`${id} 0 obj\n${body}\nendobj\n`);
  };

  push('%PDF-1.4\n');
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, '<< /Type /Pages /Count 1 /Kids [3 0 R] >>');
  object(
    3,
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] ` +
      `/Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`,
  );

  offsets[4] = position;
  push(
    `4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} ` +
      `/ColorSpace ${image.colourSpace} /BitsPerComponent 8 /Filter ${image.filter} ` +
      (image.decodeParms ? `/DecodeParms ${image.decodeParms} ` : '') +
      `/Length ${stream.length} >>\nstream\n`,
  );
  push(Buffer.from(stream.buffer, stream.byteOffset, stream.byteLength));
  push('\nendstream\nendobj\n');

  object(5, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);

  const xrefStart = position;
  let xref = `xref\n0 6\n0000000000 65535 f \n`;
  for (let id = 1; id <= 5; id++) xref += `${String(offsets[id] ?? 0).padStart(10, '0')} 00000 n \n`;
  xref += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  push(xref);

  return { pdf: new Uint8Array(Buffer.concat(parts)), width, height };
}

function concat(chunks: readonly Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}
