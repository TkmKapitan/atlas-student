/**
 * Image preparation for OCR.
 *
 * A photographed book page is not a scan. It has a lighting gradient, the page curves away
 * near the spine, and the phone's auto-exposure has already lied about the whitepoint. Handing
 * those pixels to a vision model unmodified is the single largest source of misread text.
 *
 * Two deliberate non-choices:
 *
 * - **No binarisation.** Turning the page black-and-white is the classic OCR preprocessing
 *   step and it destroys exactly the faint strokes — a comma, a minus sign, a superscript —
 *   whose loss changes the meaning of a formula. Shading correction fixes the lighting while
 *   keeping every grey level.
 * - **No sharpening or contrast stretching.** Both invent edges. An invented edge becomes an
 *   invented character, and this system's whole claim is that it does not invent.
 *
 * Everything here is pure arithmetic on pixels: same input, same output, no model involved.
 */

export interface Bitmap {
  readonly width: number;
  readonly height: number;
  /** One byte per pixel, top row first. Greyscale luminance. */
  readonly grey: Uint8Array;
}

/**
 * Greyscale rather than colour, on purpose.
 *
 * Text is a luminance signal; colour triples the payload for a local model that has 8 GB of
 * VRAM to work with, and paying that to preserve the colour of a highlighter is a bad trade
 * when the highlighter is not the thing being read.
 */
export function toGreyscale(
  data: Uint8Array,
  width: number,
  height: number,
  channels: 1 | 3 | 4,
): Bitmap {
  const pixels = width * height;
  if (data.length < pixels * channels) {
    throw new RangeError(`expected ${pixels * channels} bytes, got ${data.length}`);
  }
  if (channels === 1) return { width, height, grey: data.subarray(0, pixels) };

  const grey = new Uint8Array(pixels);
  for (let i = 0; i < pixels; i++) {
    const o = i * channels;
    // Rec. 601 luma. Integer weights keep this exactly reproducible across machines, which
    // matters because the image statistics below feed a decision the student sees.
    grey[i] = (data[o]! * 77 + data[o + 1]! * 150 + data[o + 2]! * 29) >> 8;
  }
  return { width, height, grey };
}

/**
 * Box-filter downscale to a maximum long edge.
 *
 * Averaging every source pixel that lands in a destination pixel, rather than sampling one of
 * them, is what keeps thin strokes visible: nearest-neighbour drops the row a hairline sits
 * on, and a dropped hairline is a dropped minus sign.
 *
 * Never upscales. Adding pixels adds no information and would only make a blurred photo look
 * like a good one to the caller deciding whether to trust the result.
 */
export function downscale(bitmap: Bitmap, maxEdge: number): Bitmap {
  const longest = Math.max(bitmap.width, bitmap.height);
  if (longest <= maxEdge || maxEdge <= 0) return bitmap;

  const scale = maxEdge / longest;
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const out = new Uint8Array(width * height);

  for (let y = 0; y < height; y++) {
    const y0 = Math.floor((y * bitmap.height) / height);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * bitmap.height) / height));
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor((x * bitmap.width) / width);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * bitmap.width) / width));

      let sum = 0;
      let count = 0;
      for (let sy = y0; sy < y1 && sy < bitmap.height; sy++) {
        const row = sy * bitmap.width;
        for (let sx = x0; sx < x1 && sx < bitmap.width; sx++) {
          sum += bitmap.grey[row + sx]!;
          count++;
        }
      }
      out[y * width + x] = count === 0 ? 255 : Math.round(sum / count);
    }
  }

  return { width, height, grey: out };
}

/**
 * Shading correction: divide out the local background.
 *
 * The page is assumed to be light and the writing dark, so the bright end of each
 * neighbourhood *is* the paper. Dividing by it flattens a shadow across the gutter, a warm
 * lamp on one side, or a phone's own shadow, and leaves the ink where it was.
 *
 * The background is sampled on a coarse grid and interpolated rather than computed per pixel:
 * a window small enough to follow the lighting is far larger than a character, so the estimate
 * is smooth by construction and cannot eat the text.
 */
export function correctShading(bitmap: Bitmap, tiles = 12): Bitmap {
  const { width, height, grey } = bitmap;
  if (width < 8 || height < 8) return bitmap;

  const cols = Math.max(2, Math.min(tiles, Math.floor(width / 8)));
  const rows = Math.max(2, Math.min(tiles, Math.floor(height / 8)));
  const background = new Float32Array(cols * rows);

  for (let ty = 0; ty < rows; ty++) {
    const y0 = Math.floor((ty * height) / rows);
    const y1 = Math.floor(((ty + 1) * height) / rows);
    for (let tx = 0; tx < cols; tx++) {
      const x0 = Math.floor((tx * width) / cols);
      const x1 = Math.floor(((tx + 1) * width) / cols);

      const histogram = new Uint32Array(256);
      let total = 0;
      for (let y = y0; y < y1; y++) {
        const row = y * width;
        for (let x = x0; x < x1; x++) {
          histogram[grey[row + x]!]!++;
          total++;
        }
      }
      // The 85th percentile, not the maximum: a single specular highlight would otherwise
      // define the whitepoint for the whole tile and drag everything else dark.
      background[ty * cols + tx] = percentileOf(histogram, total, 0.85);
    }
  }

  // A tile whose background is far darker than the page as a whole is a tile filled with ink
  // (a photograph, a solid heading). Lifting it to white would erase the picture, so tiles are
  // clamped to stay within a factor of the global paper level.
  const globalPaper = Math.max(1, median(background));
  for (let i = 0; i < background.length; i++) {
    background[i] = Math.max(background[i]!, globalPaper * 0.55, 24);
  }

  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const fy = (y / height) * rows - 0.5;
    const ty0 = clampInt(Math.floor(fy), 0, rows - 1);
    const ty1 = clampInt(ty0 + 1, 0, rows - 1);
    const wy = clamp01(fy - ty0);

    for (let x = 0; x < width; x++) {
      const fx = (x / width) * cols - 0.5;
      const tx0 = clampInt(Math.floor(fx), 0, cols - 1);
      const tx1 = clampInt(tx0 + 1, 0, cols - 1);
      const wx = clamp01(fx - tx0);

      const b =
        background[ty0 * cols + tx0]! * (1 - wx) * (1 - wy) +
        background[ty0 * cols + tx1]! * wx * (1 - wy) +
        background[ty1 * cols + tx0]! * (1 - wx) * wy +
        background[ty1 * cols + tx1]! * wx * wy;

      const value = (grey[y * width + x]! / b) * 235;
      out[y * width + x] = value >= 255 ? 255 : value <= 0 ? 0 : Math.round(value);
    }
  }

  return { width, height, grey: out };
}

// --- statistics --------------------------------------------------------------

export interface ImageStats {
  readonly width: number;
  readonly height: number;
  /** Luminance of the paper, 0..255. */
  readonly paper: number;
  /** Fraction of pixels meaningfully darker than the paper. */
  readonly inkRatio: number;
  /** Fraction of pixels sitting on a sharp luminance step — the signature of glyph edges. */
  readonly edgeDensity: number;
  /** Rough count of dark pixels. The upper bound on how much text a page could hold. */
  readonly inkPixels: number;
}

/**
 * Measure the page.
 *
 * These numbers exist for one reason: to catch a model that transcribes text from a page that
 * does not contain any. A vision model asked to read a blank or hopelessly blurred page will
 * often produce fluent, plausible, entirely invented prose, and no amount of prompting
 * reliably stops it. Counting the ink does.
 */
export function measure(bitmap: Bitmap): ImageStats {
  const { width, height, grey } = bitmap;
  const total = width * height;

  const histogram = new Uint32Array(256);
  for (let i = 0; i < total; i++) histogram[grey[i]!]!++;
  const paper = percentileOf(histogram, total, 0.9);

  // Relative to the paper, so a grey photocopy is not mistaken for a page of solid ink.
  const inkThreshold = Math.max(16, paper - Math.max(38, paper * 0.22));
  let inkPixels = 0;
  for (let v = 0; v < inkThreshold; v++) inkPixels += histogram[v]!;

  let edges = 0;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 1; x < width; x++) {
      if (Math.abs(grey[row + x]! - grey[row + x - 1]!) > 28) edges++;
    }
  }

  return {
    width,
    height,
    paper,
    inkRatio: total === 0 ? 0 : inkPixels / total,
    edgeDensity: total === 0 ? 0 : edges / total,
    inkPixels,
  };
}

// --- helpers -----------------------------------------------------------------

function percentileOf(histogram: Uint32Array, total: number, fraction: number): number {
  if (total === 0) return 255;
  const target = total * fraction;
  let seen = 0;
  for (let v = 0; v < 256; v++) {
    seen += histogram[v]!;
    if (seen >= target) return v;
  }
  return 255;
}

function median(values: Float32Array): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  if (sorted.length === 0) return 0;
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

const clampInt = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
