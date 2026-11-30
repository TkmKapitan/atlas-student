/**
 * Getting pixels out of a PDF page.
 *
 * A PDF made of photographed book pages contains, per page, one large image and nothing else.
 * Rather than rendering the page — which needs a canvas, which needs a native module — the
 * embedded images are pulled straight out of pdf.js's own decoder and used as they are.
 *
 * That is not a shortcut, it is the better answer for this job: rendering would resample the
 * photograph onto a canvas of some arbitrary chosen resolution, throwing away detail on a
 * high-resolution photo and inventing none on a low-resolution one. Reading the stored image
 * gives OCR exactly the pixels the student's camera captured.
 *
 * Pages whose images cannot be recovered are reported as such. A page silently missing from
 * the OCR pass would show up as a gap in the notes with no explanation.
 */

import { toGreyscale, type Bitmap } from './image.ts';

/** Beyond this, a single image is more likely a decoder mishap than a page. */
const MAX_MEGAPIXELS = 80;

/**
 * Ceiling on an assembled multi-image page.
 *
 * Stacking images at a common width can enlarge a small one, and a page pairing a huge
 * photograph with a tiny icon would otherwise allocate the icon at the photograph’s width.
 * The cap is well above any real page and well below anything that would hurt.
 */
const MAX_ASSEMBLED_WIDTH = 4000;
const MAX_ASSEMBLED_PIXELS = 40_000_000;

/**
 * Ceiling on images collected from one page.
 *
 * A real page holds a handful. A content stream of millions of tiny inline images would
 * otherwise turn a 64 MB file into hundreds of MB of decoded bitmaps before anything is
 * assembled, so collection stops here and the page reports what it could show.
 */
export const MAX_IMAGES_PER_PAGE = 64;

/** How long to wait for pdf.js to hand over a decoded image before giving up on the page. */
const OBJECT_TIMEOUT_MS = 30_000;

/**
 * Total wait for one page's images together.
 *
 * The per-object timeout is a wait, not work, and the objects are resolved one after another:
 * a page of 64 dangling image references would otherwise spend half an hour per page in pure
 * waiting, with the document locked the whole time. One shared deadline keeps the worst page
 * to a minute.
 */
const PAGE_OBJECT_BUDGET_MS = 60_000;

export interface RasterPage {
  readonly pageNo: number;
  readonly bitmap: Bitmap | null;
  /** Why there are no pixels, when there are none. */
  readonly reason: string | null;
}

interface PlacedImage {
  readonly bitmap: Bitmap;
  /** Device-space top edge, larger is higher up the page. */
  readonly top: number;
  readonly area: number;
}

/** pdf.js image kinds. Named here so the switch below reads as something other than magic. */
const GRAYSCALE_1BPP = 1;
const RGB_24BPP = 2;
const RGBA_32BPP = 3;

/**
 * Extract one bitmap per requested page.
 *
 * `pageNumbers` is 1-based and is normally the set the text parser already flagged as having
 * no text layer — there is no reason to rasterise a page that was read perfectly well.
 */
export async function rasterisePdfPages(
  data: Uint8Array,
  pageNumbers: readonly number[],
): Promise<RasterPage[]> {
  if (pageNumbers.length === 0) return [];

  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(data),
    disableFontFace: true,
    useSystemFonts: false,
  });
  const doc = await loadingTask.promise;

  const out: RasterPage[] = [];
  try {
    const wanted = [...new Set(pageNumbers)].filter((n) => n >= 1 && n <= doc.numPages).sort((a, b) => a - b);

    for (const pageNo of wanted) {
      const page = await doc.getPage(pageNo);
      try {
        const images = await collectImages(pdfjs, doc, page, Date.now() + PAGE_OBJECT_BUDGET_MS);
        if (images.length === 0) {
          out.push({
            pageNo,
            bitmap: null,
            reason: 'this page has no embedded image to read — it is blank, or drawn with vector graphics',
          });
          continue;
        }
        out.push({ pageNo, bitmap: assemble(images), reason: null });
      } catch (e) {
        out.push({
          pageNo,
          bitmap: null,
          reason: `the image on this page could not be decoded: ${e instanceof Error ? e.message : String(e)}`,
        });
      } finally {
        page.cleanup();
      }
    }
  } finally {
    await loadingTask.destroy();
  }

  return out;
}

/* eslint-disable @typescript-eslint/no-explicit-any -- pdf.js ships no types for the operator list. */

async function collectImages(pdfjs: any, doc: any, page: any, deadline: number): Promise<PlacedImage[]> {
  const ops = await page.getOperatorList();
  const OPS = pdfjs.OPS;

  // The current transformation matrix, tracked so images end up in reading order. A PDF is
  // free to emit its images in any sequence, and a two-photo page put back together upside
  // down would be worse than not reading it at all.
  let ctm: number[] = [1, 0, 0, 1, 0, 0];
  const stack: number[][] = [];
  const found: PlacedImage[] = [];

  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i];
    const args = ops.argsArray[i];

    if (fn === OPS.save) {
      stack.push([...ctm]);
    } else if (fn === OPS.restore) {
      ctm = stack.pop() ?? [1, 0, 0, 1, 0, 0];
    } else if (fn === OPS.transform) {
      ctm = multiply(args as number[], ctm);
    } else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject) {
      if (found.length >= MAX_IMAGES_PER_PAGE) break;
      let raw: unknown;
      if (fn === OPS.paintInlineImageXObject) {
        raw = args[0];
      } else {
        // Each wait draws from the page's shared budget, so a page of objects that never
        // arrive costs one budget in total, not one timeout per object.
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error('the page took too long to hand over its images');
        raw = await resolveObject(doc, page, String(args[0]), Math.min(OBJECT_TIMEOUT_MS, remaining));
      }
      const bitmap = raw ? toBitmap(raw) : null;
      if (bitmap) found.push(place(bitmap, ctm));
    }
  }

  return found;
}

/**
 * Wait for pdf.js to hand over a decoded image.
 *
 * `getOperatorList` returns before the images it references have arrived from the worker, so
 * the callback form is the only way to read them. It never fires for an object that failed to
 * decode, hence the timeout — a study session must not hang on one bad page.
 */
function resolveObject(doc: any, page: any, name: string, waitMs: number): Promise<any> {
  const objs = page.objs?.has?.(name) === false && doc.commonObjs?.has?.(name) ? doc.commonObjs : page.objs;

  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), waitMs);
    try {
      objs.get(name, (value: unknown) => {
        clearTimeout(timer);
        resolve(value ?? null);
      });
    } catch {
      clearTimeout(timer);
      resolve(null);
    }
  });
}

function toBitmap(image: any): Bitmap | null {
  const width = Number(image?.width ?? 0);
  const height = Number(image?.height ?? 0);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) return null;
  if (width * height > MAX_MEGAPIXELS * 1_000_000) return null;

  const data: Uint8Array | undefined = image.data instanceof Uint8Array
    ? image.data
    : image.data instanceof Uint8ClampedArray
      ? new Uint8Array(image.data.buffer, image.data.byteOffset, image.data.byteLength)
      : undefined;
  if (!data) return null;

  switch (Number(image.kind)) {
    case RGB_24BPP:
      return data.length >= width * height * 3 ? toGreyscale(data, width, height, 3) : null;
    case RGBA_32BPP:
      return data.length >= width * height * 4 ? toGreyscale(data, width, height, 4) : null;
    case GRAYSCALE_1BPP:
      return unpack1Bpp(data, width, height);
    default:
      // Some builds hand back plain 8-bit greyscale with no kind at all.
      return data.length >= width * height ? toGreyscale(data, width, height, 1) : null;
  }
}

/** One bit per pixel, rows padded to a byte boundary. A set bit is paper, a clear bit is ink. */
function unpack1Bpp(data: Uint8Array, width: number, height: number): Bitmap | null {
  const stride = (width + 7) >> 3;
  if (data.length < stride * height) return null;

  const grey = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    const out = y * width;
    for (let x = 0; x < width; x++) {
      const byte = data[row + (x >> 3)]!;
      grey[out + x] = byte & (0x80 >> (x & 7)) ? 255 : 0;
    }
  }
  return { width, height, grey };
}

function place(bitmap: Bitmap, ctm: readonly number[]): PlacedImage {
  // The matrix maps the unit square onto the page, so its translation is the bottom-left
  // corner and the second column pair gives the height.
  const height = Math.abs(ctm[3] ?? 0) + Math.abs(ctm[1] ?? 0);
  const width = Math.abs(ctm[0] ?? 0) + Math.abs(ctm[2] ?? 0);
  return {
    bitmap,
    top: (ctm[5] ?? 0) + height,
    area: Math.max(width * height, 1),
  };
}

/**
 * Turn the page's images into one bitmap.
 *
 * The overwhelmingly common case is a single full-bleed photograph, which is returned
 * untouched. When a page really does hold several images they are stacked in reading order at
 * a common width, which is what a reader would see and therefore what the transcription
 * should follow.
 */
function assemble(images: readonly PlacedImage[]): Bitmap {
  const sorted = [...images].sort((a, b) => b.top - a.top);
  const totalArea = sorted.reduce((sum, i) => sum + i.area, 0);
  const largest = sorted.reduce((a, b) => (b.area > a.area ? b : a));
  if (sorted.length === 1 || largest.area / totalArea >= 0.55) return largest.bitmap;

  const width = Math.min(MAX_ASSEMBLED_WIDTH, Math.max(...sorted.map((i) => i.bitmap.width)));

  // Take images in reading order until the budget is spent. Truncating is honest — the page
  // reports what it could show — where allocating whatever the file asked for is not.
  const scaled: Bitmap[] = [];
  let height = 0;
  for (const image of sorted) {
    // Project the size and check the budget before allocating. A crafted aspect ratio — a
    // 100×50000 sliver beside a wide icon — would otherwise commit gigabytes here and only
    // then discover it does not fit.
    const scaledHeight = projectedHeight(image.bitmap, width);
    if ((height + scaledHeight) * width > MAX_ASSEMBLED_PIXELS) break;
    const bitmap = scaleToWidth(image.bitmap, width);
    scaled.push(bitmap);
    height += bitmap.height;
  }
  if (scaled.length === 0) return largest.bitmap;

  const grey = new Uint8Array(width * height).fill(255);
  let y = 0;
  for (const bitmap of scaled) {
    grey.set(bitmap.grey.subarray(0, bitmap.width * bitmap.height), y * width);
    y += bitmap.height;
  }
  return { width, height, grey };
}

/** The height `scaleToWidth` will produce, so the budget check and the allocation agree. */
function projectedHeight(bitmap: Bitmap, width: number): number {
  return bitmap.width === width
    ? bitmap.height
    : Math.max(1, Math.round((bitmap.height * width) / bitmap.width));
}

/** Nearest-neighbour, and only ever downward — see `downscale` for why upscaling is refused. */
function scaleToWidth(bitmap: Bitmap, width: number): Bitmap {
  if (bitmap.width === width) return bitmap;
  const height = projectedHeight(bitmap, width);
  const grey = new Uint8Array(width * height).fill(255);

  for (let y = 0; y < height; y++) {
    const sy = Math.min(bitmap.height - 1, Math.floor((y * bitmap.height) / height));
    for (let x = 0; x < width; x++) {
      const sx = Math.min(bitmap.width - 1, Math.floor((x * bitmap.width) / width));
      grey[y * width + x] = bitmap.grey[sy * bitmap.width + sx]!;
    }
  }
  return { width, height, grey };
}

function multiply(a: readonly number[], b: readonly number[]): number[] {
  return [
    (a[0] ?? 0) * (b[0] ?? 0) + (a[1] ?? 0) * (b[2] ?? 0),
    (a[0] ?? 0) * (b[1] ?? 0) + (a[1] ?? 0) * (b[3] ?? 0),
    (a[2] ?? 0) * (b[0] ?? 0) + (a[3] ?? 0) * (b[2] ?? 0),
    (a[2] ?? 0) * (b[1] ?? 0) + (a[3] ?? 0) * (b[3] ?? 0),
    (a[4] ?? 0) * (b[0] ?? 0) + (a[5] ?? 0) * (b[2] ?? 0) + (b[4] ?? 0),
    (a[4] ?? 0) * (b[1] ?? 0) + (a[5] ?? 0) * (b[3] ?? 0) + (b[5] ?? 0),
  ];
}
