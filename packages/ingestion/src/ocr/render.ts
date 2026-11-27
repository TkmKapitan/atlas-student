/**
 * Drawing a page of known text.
 *
 * OCR can only be measured against something whose answer is already known, and there is no
 * such page lying around: a real photograph has no ground truth attached, and asking a second
 * model to grade the first is the circular reasoning this system refuses everywhere else.
 *
 * So the page is drawn here, pixel by pixel, from text we chose. The transcription can then be
 * compared to the exact characters that were rendered, character for character, with no model
 * involved in the judgement.
 *
 * A 5×7 bitmap font rather than a real typeface, because a real one means a font file, a
 * rasteriser and a native dependency — and because a font we control is a font whose output is
 * identical on every machine, which is the whole point of a benchmark.
 *
 * **What this measures, and what it does not.** A crisp synthetic rendering is a *floor* test:
 * a model that cannot read this cannot read a photograph of a textbook. A model that reads it
 * perfectly has not thereby proven it can read handwriting. `degrade` exists to close some of
 * that gap by reproducing what a phone camera actually does to a page — uneven light, softness,
 * sensor noise — but the honest description of the result is "screening", not "simulation".
 */

import type { Bitmap } from './image.ts';

const GLYPH_WIDTH = 5;
const GLYPH_HEIGHT = 7;
const FIRST_CHAR = 0x20;

/**
 * Printable ASCII, five bytes per glyph, one byte per column, bit 0 at the top.
 *
 * This is the classic 5×7 cell used by every small LCD and by Adafruit's GFX font, chosen
 * because it is widely known and therefore easy for a reader to check against another source
 * rather than having to trust it.
 */
const FONT =
  '0000000000' + // (space)
  '00005F0000' + // !
  '0007000700' + // "
  '147F147F14' + // #
  '242A7F2A12' + // $
  '2313086462' + // %
  '3649552250' + // &
  '0005030000' + // '
  '001C224100' + // (
  '0041221C00' + // )
  '14083E0814' + // *
  '08083E0808' + // +
  '0050300000' + // ,
  '0808080808' + // -
  '0060600000' + // .
  '2010080402' + // / privacy-scan: allow
  '3E5149453E' + // 0
  '00427F4000' + // 1
  '4261514946' + // 2
  '2141454B31' + // 3
  '1814127F10' + // 4
  '2745454539' + // 5
  '3C4A494930' + // 6
  '0171090503' + // 7
  '3649494936' + // 8
  '064949291E' + // 9
  '0036360000' + // :
  '0056360000' + // ;
  '0008142241' + // <
  '1414141414' + // =
  '4122140800' + // >
  '0201510906' + // ?
  '324979413E' + // @
  '7E1111117E' + // A
  '7F49494936' + // B
  '3E41414122' + // C
  '7F4141221C' + // D
  '7F49494941' + // E
  '7F09090101' + // F
  '3E41415132' + // G
  '7F0808087F' + // H
  '00417F4100' + // I
  '2040413F01' + // J
  '7F08142241' + // K
  '7F40404040' + // L
  '7F0204027F' + // M
  '7F0408107F' + // N
  '3E4141413E' + // O
  '7F09090906' + // P
  '3E4151215E' + // Q
  '7F09192946' + // R
  '4649494931' + // S
  '01017F0101' + // T
  '3F4040403F' + // U
  '1F2040201F' + // V
  '7F2018207F' + // W
  '6314081463' + // X
  '0304780403' + // Y
  '6151494543' + // Z
  '007F414100' + // [
  '0204081020' + // backslash
  '0041417F00' + // ]
  '0402010204' + // ^
  '4040404040' + // _
  '0001020400' + // `
  '2054545478' + // a
  '7F48444438' + // b
  '3844444420' + // c
  '384444487F' + // d
  '3854545418' + // e
  '087E090102' + // f
  '081454543C' + // g
  '7F08040478' + // h
  '00447D4000' + // i
  '2040443D00' + // j
  '7F10284400' + // k
  '00417F4000' + // l
  '7C04180478' + // m
  '7C08040478' + // n
  '3844444438' + // o
  '7C14141408' + // p
  '081414187C' + // q
  '7C08040408' + // r
  '4854545420' + // s
  '043F444020' + // t
  '3C4040207C' + // u
  '1C2040201C' + // v
  '3C4030403C' + // w
  '4428102844' + // x
  '0C5050503C' + // y
  '4464544C44' + // z
  '0008364100' + // {
  '0000007F00' + // |
  '0041360800' + // }
  '0804081008'; // ~

const PAPER = 248;
const INK = 20;

export interface RenderOptions {
  /** Pixels per font pixel. 6 gives 30×42 glyphs — comfortably legible to a vision model. */
  readonly scale?: number;
  readonly margin?: number;
  /** Extra blank rows between baselines, in font pixels. */
  readonly lineGap?: number;
}

/**
 * Draw lines of text onto a page.
 *
 * The bitmap is sized to the text, so the caller never has to guess a page size that fits.
 * Characters outside the font are drawn as a space rather than as a box: a benchmark should
 * measure reading, not the model's reaction to a glyph nobody can read.
 */
export function renderTextPage(lines: readonly string[], options: RenderOptions = {}): Bitmap {
  const scale = Math.max(1, Math.trunc(options.scale ?? 6));
  const margin = Math.max(0, Math.trunc(options.margin ?? 40));
  const lineGap = Math.max(0, Math.trunc(options.lineGap ?? 5));

  const advance = GLYPH_WIDTH + 1; // one blank column between glyphs
  const lineHeight = GLYPH_HEIGHT + lineGap;
  const longest = lines.reduce((max, line) => Math.max(max, line.length), 1);

  const width = margin * 2 + longest * advance * scale;
  const height = margin * 2 + Math.max(1, lines.length) * lineHeight * scale;
  const grey = new Uint8Array(width * height).fill(PAPER);

  lines.forEach((line, row) => {
    for (let column = 0; column < line.length; column++) {
      const glyph = glyphFor(line.charCodeAt(column));
      if (!glyph) continue;

      for (let gx = 0; gx < GLYPH_WIDTH; gx++) {
        const bits = glyph[gx]!;
        for (let gy = 0; gy < GLYPH_HEIGHT; gy++) {
          if ((bits & (1 << gy)) === 0) continue;
          const x0 = margin + (column * advance + gx) * scale;
          const y0 = margin + (row * lineHeight + gy) * scale;
          for (let dy = 0; dy < scale; dy++) {
            const offset = (y0 + dy) * width + x0;
            for (let dx = 0; dx < scale; dx++) grey[offset + dx] = INK;
          }
        }
      }
    }
  });

  return { width, height, grey };
}

function glyphFor(code: number): number[] | null {
  const index = code - FIRST_CHAR;
  if (index < 0 || index * 10 + 10 > FONT.length) return null;
  const hex = FONT.slice(index * 10, index * 10 + 10);
  const columns: number[] = [];
  for (let i = 0; i < 5; i++) columns.push(Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16));
  return columns.every((c) => Number.isFinite(c)) ? columns : null;
}

// --- making it look photographed ---------------------------------------------

export interface DegradeOptions {
  /** 0..1. How much darker the far side of the page is than the near side. */
  readonly lighting?: number;
  /** Box-blur radius in pixels. Softness, as a hand-held camera produces it. */
  readonly blur?: number;
  /** 0..255. Peak sensor noise amplitude. */
  readonly noise?: number;
  /** Reproducibility: the same seed gives the same page, every run, on every machine. */
  readonly seed?: number;
}

/**
 * Do to a page what a phone camera does to it.
 *
 * Deterministic on purpose. A benchmark whose input changes between runs cannot tell a model
 * that got worse from a page that got harder.
 */
export function degrade(bitmap: Bitmap, options: DegradeOptions = {}): Bitmap {
  const { width, height } = bitmap;
  let grey = new Uint8Array(bitmap.grey);

  const blur = Math.max(0, Math.trunc(options.blur ?? 0));
  if (blur > 0) {
    grey = boxBlur(boxBlur(grey, width, height, blur, true), width, height, blur, false);
  }

  const lighting = Math.min(1, Math.max(0, options.lighting ?? 0));
  if (lighting > 0) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // A soft corner-to-corner falloff, which is what a lamp or a hand's shadow looks like.
        const fall = 1 - lighting * ((x / width) * 0.7 + (y / height) * 0.3);
        const i = y * width + x;
        grey[i] = clamp(grey[i]! * fall);
      }
    }
  }

  const noise = Math.max(0, Math.trunc(options.noise ?? 0));
  if (noise > 0) {
    const random = lcg(options.seed ?? 1);
    for (let i = 0; i < grey.length; i++) {
      grey[i] = clamp(grey[i]! + (random() * 2 - 1) * noise);
    }
  }

  return { width, height, grey };
}

/** Separable box blur; two passes give a shape close enough to a real lens. */
function boxBlur(
  source: Uint8Array,
  width: number,
  height: number,
  radius: number,
  horizontal: boolean,
): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(source.length);
  const outer = horizontal ? height : width;
  const inner = horizontal ? width : height;
  const step = horizontal ? 1 : width;

  for (let o = 0; o < outer; o++) {
    const base = horizontal ? o * width : o;
    let sum = 0;
    let count = 0;

    for (let i = -radius; i <= radius; i++) {
      sum += source[base + clampIndex(i, inner) * step]!;
      count++;
    }
    for (let i = 0; i < inner; i++) {
      out[base + i * step] = Math.round(sum / count);
      sum += source[base + clampIndex(i + radius + 1, inner) * step]!;
      sum -= source[base + clampIndex(i - radius, inner) * step]!;
    }
  }
  return out;
}

const clampIndex = (i: number, length: number): number => (i < 0 ? 0 : i >= length ? length - 1 : i);
const clamp = (v: number): number => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));

/** A tiny linear congruential generator — reproducible, and adequate for shaking pixels. */
function lcg(seed: number): () => number {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}
