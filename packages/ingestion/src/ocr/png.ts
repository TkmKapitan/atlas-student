/**
 * A minimal PNG encoder.
 *
 * Rasterising a PDF page gives us raw pixels; a vision model wants an image file. Every
 * available route to that conversion is a native module — canvas, sharp, jimp's codecs — and
 * a native module is a thing that breaks on a Node upgrade, on a new machine, or on the day
 * the student most needs to read their notes. PNG's encoder is small enough to own outright:
 * it is a CRC, a zlib stream (which Node already has), and four chunks.
 *
 * Only what is needed is implemented — 8-bit greyscale and RGB, no interlacing, no palette.
 * That is exactly the output of the rasteriser, and refusing to grow beyond it keeps this
 * file something one person can read in a sitting.
 */

import { deflateSync, crc32 } from 'node:zlib';

export type PngColour = 'grey' | 'rgb';

const COLOUR_TYPE: Readonly<Record<PngColour, number>> = { grey: 0, rgb: 2 };
const CHANNELS: Readonly<Record<PngColour, number>> = { grey: 1, rgb: 3 };

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * Encode raw samples as a PNG.
 *
 * `data` must be exactly `width * height * channels` bytes, top row first, no padding.
 */
export function encodePng(
  data: Uint8Array,
  width: number,
  height: number,
  colour: PngColour = 'grey',
): Uint8Array {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new RangeError(`invalid PNG dimensions ${width}x${height}`);
  }
  const channels = CHANNELS[colour];
  const expected = width * height * channels;
  if (data.length !== expected) {
    throw new RangeError(`expected ${expected} bytes for ${width}x${height} ${colour}, got ${data.length}`);
  }

  // Each scanline is prefixed with its filter type. Filter 1 ("Sub", predict from the pixel to
  // the left) costs one subtraction per byte and typically halves the size of a page of text,
  // where long runs of background are the norm.
  const stride = width * channels;
  const raw = Buffer.allocUnsafe(height * (stride + 1));

  for (let y = 0; y < height; y++) {
    const src = y * stride;
    const dst = y * (stride + 1);
    raw[dst] = 1;
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? data[src + x - channels]! : 0;
      raw[dst + 1 + x] = (data[src + x]! - left) & 0xff;
    }
  }

  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = COLOUR_TYPE[colour];
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // adaptive filtering
  ihdr[12] = 0; // no interlace

  return new Uint8Array(
    Buffer.concat([
      SIGNATURE,
      chunk('IHDR', ihdr),
      chunk('IDAT', deflateSync(raw, { level: 6 })),
      chunk('IEND', Buffer.alloc(0)),
    ]),
  );
}

function chunk(type: string, body: Buffer): Buffer {
  const head = Buffer.allocUnsafe(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, 'latin1');

  const tail = Buffer.allocUnsafe(4);
  // The CRC covers the type and the body, but not the length — a detail that is easy to get
  // wrong and produces a file every decoder rejects.
  tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);

  return Buffer.concat([head, body, tail]);
}

/** Read back the dimensions of a PNG we (or anything else) produced. */
export function readPngSize(png: Uint8Array): { width: number; height: number } | null {
  if (png.length < 24) return null;
  for (let i = 0; i < SIGNATURE.length; i++) {
    if (png[i] !== SIGNATURE[i]) return null;
  }
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}
