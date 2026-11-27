/**
 * The application icon, drawn rather than downloaded.
 *
 * A committed binary nobody can regenerate is a small mystery in a repository that otherwise
 * explains itself, so the icon is a program: run it and the same two files come out. It also
 * avoids a dependency — encoding a PNG by hand is sixty lines of zlib and a CRC, and adding an
 * image library to draw one letter would be a poor trade.
 *
 * The mark is the A of ATLAS on the same near-black the interface uses, in the same accent blue,
 * so the taskbar icon and the window it opens are recognisably one thing.
 *
 *   node apps/shell/tools/make-icon.mjs
 */

import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets');

/** @typedef {[number, number, number]} Rgb */

/** The interface's own palette (`apps/desktop/src/styles.css`). @type {Rgb} */
const BACKGROUND = [0x0b, 0x0d, 0x12];
/** @type {Rgb} */
const ACCENT = [0x6e, 0xa8, 0xfe];
/** @type {Rgb} */
const RIM = [0x2d, 0x4a, 0x7c];

// --- the drawing --------------------------------------------------------------

/**
 * Distance from a point to a line segment — the whole of the letter is three of these.
 *
 * @param {number} px @param {number} py
 * @param {number} ax @param {number} ay
 * @param {number} bx @param {number} by
 * @returns {number}
 */
function distanceToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSq = dx * dx + dy * dy;
  const t = lengthSq === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSq));
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  return Math.hypot(px - cx, py - cy);
}

/**
 * Signed distance to a rounded square, negative inside.
 *
 * @param {number} px @param {number} py
 * @param {number} size @param {number} radius
 * @returns {number}
 */
function distanceToRoundedSquare(px, py, size, radius) {
  const half = size / 2;
  const qx = Math.abs(px - half) - (half - radius);
  const qy = Math.abs(py - half) - (half - radius);
  const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  return outside + Math.min(Math.max(qx, qy), 0) - radius;
}

/**
 * Coverage of a pixel, from a signed distance.
 *
 * One pixel of feathering rather than a hard cut: at sixteen pixels in a taskbar an aliased
 * diagonal reads as a staircase, and the letter here is nothing but diagonals.
 *
 * @param {number} distance @returns {number}
 */
const coverage = (distance) => Math.max(0, Math.min(1, 0.5 - distance));

/** @param {number} size @returns {Buffer} */
function draw(size) {
  const s = size / 512;
  const pixels = Buffer.alloc(size * size * 4);

  // The letter, in the coordinates of a 512 canvas and then scaled.
  /** @type {[number, number]} */ const apex = [256 * s, 112 * s];
  /** @type {[number, number]} */ const left = [138 * s, 400 * s];
  /** @type {[number, number]} */ const right = [374 * s, 400 * s];
  /** @type {[number, number]} */ const barLeft = [186 * s, 322 * s];
  /** @type {[number, number]} */ const barRight = [326 * s, 322 * s];
  const strokeHalf = 21 * s;
  const barHalf = 17 * s;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const px = x + 0.5;
      const py = y + 0.5;

      const plate = distanceToRoundedSquare(px, py, size, 0.19 * size);
      const alpha = coverage(plate);
      if (alpha <= 0) continue;

      // A rim one pixel wide, so the icon has an edge on a light taskbar as well as a dark one.
      const rim = coverage(Math.abs(plate + 1.2 * s * 512 * 0.002) - 1.4 * s * 512 * 0.002);
      let colour = mix(BACKGROUND, RIM, Math.min(1, rim));

      const letter = Math.min(
        distanceToSegment(px, py, apex[0], apex[1], left[0], left[1]) - strokeHalf,
        distanceToSegment(px, py, apex[0], apex[1], right[0], right[1]) - strokeHalf,
        distanceToSegment(px, py, barLeft[0], barLeft[1], barRight[0], barRight[1]) - barHalf,
      );
      colour = mix(colour, ACCENT, coverage(letter));

      const at = (y * size + x) * 4;
      pixels[at] = colour[0];
      pixels[at + 1] = colour[1];
      pixels[at + 2] = colour[2];
      pixels[at + 3] = Math.round(alpha * 255);
    }
  }

  return pixels;
}

/** @param {Rgb} a @param {Rgb} b @param {number} t @returns {Rgb} */
const mix = (a, b, t) => [
  Math.round(a[0] + (b[0] - a[0]) * t),
  Math.round(a[1] + (b[1] - a[1]) * t),
  Math.round(a[2] + (b[2] - a[2]) * t),
];

// --- PNG ------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** @param {Buffer} buffer @returns {number} */
function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = (CRC_TABLE[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** @param {string} type @param {Buffer} data @returns {Buffer} */
function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** @param {number} size @param {Buffer} pixels @returns {Buffer} */
function png(size, pixels) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // truecolour with alpha
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  // Filter byte 0 in front of every scanline: the image is small and deflate does the work.
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y += 1) {
    raw[y * (size * 4 + 1)] = 0;
    pixels.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * An .ico wrapping a PNG.
 *
 * Windows has taken PNG inside ICO since Vista, so the container is a fourteen-byte header and
 * the same image again — no second encoder, no bitmap masks. A width byte of zero means 256,
 * which is the one piece of the format that surprises people.
 *
 * @param {Buffer} pngBytes @param {number} size @returns {Buffer}
 */
function ico(pngBytes, size) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(1, 4); // one image

  const entry = Buffer.alloc(16);
  entry[0] = size >= 256 ? 0 : size;
  entry[1] = size >= 256 ? 0 : size;
  entry[2] = 0; // palette
  entry[3] = 0; // reserved
  entry.writeUInt16LE(1, 4); // colour planes
  entry.writeUInt16LE(32, 6); // bits per pixel
  entry.writeUInt32LE(pngBytes.length, 8);
  entry.writeUInt32LE(header.length + entry.length, 12);

  return Buffer.concat([header, entry, pngBytes]);
}

// --- write ------------------------------------------------------------------------

mkdirSync(OUT, { recursive: true });

const large = png(512, draw(512));
writeFileSync(join(OUT, 'atlas.png'), large);
writeFileSync(join(OUT, 'atlas.ico'), ico(png(256, draw(256)), 256));

console.log(`  atlas.png  ${large.length} bytes`);
console.log(`  atlas.ico  written to ${OUT}`);
