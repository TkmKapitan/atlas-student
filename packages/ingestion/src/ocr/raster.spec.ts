/**
 * Crafted pages aimed at the assembler's memory budget.
 *
 * Both of these pass every upstream cap — the file is a few kilobytes, each image is under
 * 80 MP — and spend their malice on the stacking path, where images are rescaled to a common
 * width. The budget has to be checked against the projected size before anything is allocated,
 * and collection has to stop at a sane number of images per page.
 */

import { describe, it, expect } from 'vitest';
import { deflateSync } from 'node:zlib';
import { rasterisePdfPages, MAX_IMAGES_PER_PAGE } from './raster.ts';

interface Img {
  readonly width: number;
  readonly height: number;
  readonly grey: Uint8Array;
}

/** A one-page PDF with the given images and a hand-written content stream. */
function multiImagePdf(images: readonly Img[], content: string): Uint8Array {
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
    push(`${id} 0 obj\n${body}\nendobj\n`);
  };

  // 1 catalog, 2 page tree, 3 page, then one object per image, then the content stream.
  const imageIds = images.map((_, i) => 4 + i);
  const contentId = 4 + images.length;
  const xobjects = imageIds.map((id, i) => `/Im${i} ${id} 0 R`).join(' ');

  push('%PDF-1.4\n');
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, '<< /Type /Pages /Count 1 /Kids [3 0 R] >>');
  object(
    3,
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ` +
      `/Resources << /XObject << ${xobjects} >> >> /Contents ${contentId} 0 R >>`,
  );

  images.forEach((img, i) => {
    const id = imageIds[i]!;
    const stream = deflateSync(Buffer.from(img.grey));
    offsets[id] = position;
    push(
      `${id} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} ` +
        `/ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${stream.length} >>\nstream\n`,
    );
    push(stream);
    push('\nendstream\nendobj\n');
  });

  object(contentId, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);

  const xrefStart = position;
  let xref = `xref\n0 ${contentId + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= contentId; id++) {
    xref += `${String(offsets[id] ?? 0).padStart(10, '0')} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${contentId + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  push(xref);

  return new Uint8Array(Buffer.concat(parts));
}

/**
 * Run with a ceiling on any single Uint8Array allocation.
 *
 * The unfixed assembler attempts an 8 GB commit on the crafted page below; the guard turns
 * that into a small refusal so the test proves the point without betting the machine's memory
 * on it. Instances stay real Uint8Arrays, so every `instanceof` check still passes.
 */
async function withAllocationCap<T>(limit: number, fn: () => Promise<T>): Promise<T> {
  const Real = globalThis.Uint8Array;
  const guarded = new Proxy(Real, {
    construct(target, args) {
      const first = args[0] as number | { byteLength?: number } | undefined;
      const size = typeof first === 'number' ? first : (first?.byteLength ?? 0);
      if (size > limit) throw new RangeError(`test refuses a ${size}-byte allocation`);
      return Reflect.construct(target, args);
    },
  });
  globalThis.Uint8Array = guarded;
  try {
    return await fn();
  } finally {
    globalThis.Uint8Array = Real;
  }
}

describe('a page built to exhaust memory', () => {
  it('checks the pixel budget before scaling, not after allocating', async () => {
    const sliver: Img = { width: 100, height: 50_000, grey: new Uint8Array(5_000_000).fill(200) };
    const wide: Img = { width: 4000, height: 1, grey: new Uint8Array(4000).fill(200) };
    // Comparable placed areas keep either image from dominating, so the stacking path runs.
    // At the common width of 4000 the sliver would scale to 4000 × 2,000,000 — 8 GB.
    const content = 'q 100 0 0 50000 0 0 cm /Im0 Do Q q 4000 0 0 1250 0 0 cm /Im1 Do Q';
    const pdf = multiImagePdf([sliver, wide], content);

    const [page] = await withAllocationCap(64 * 1024 * 1024, () => rasterisePdfPages(pdf, [1]));

    // The page still comes back — the budget truncates the stack, it does not fail the page —
    // and nothing past the budget was ever allocated.
    expect(page?.reason).toBeNull();
    expect(page?.bitmap).not.toBeNull();
    expect(page!.bitmap!.width * page!.bitmap!.height).toBeLessThanOrEqual(40_000_000);
  });

  it('stops collecting images past the per-page cap', async () => {
    const tile: Img = { width: 10, height: 10, grey: new Uint8Array(100).fill(128) };
    const content = 'q 10 0 0 10 0 0 cm /Im0 Do Q\n'.repeat(MAX_IMAGES_PER_PAGE * 4);
    const pdf = multiImagePdf([tile], content);

    const [page] = await rasterisePdfPages(pdf, [1]);

    expect(page?.reason).toBeNull();
    expect(page?.bitmap).not.toBeNull();
    // Stacked at the tile's own width: one cap's worth of rows, not the file's full count.
    expect(page!.bitmap!.height).toBe(MAX_IMAGES_PER_PAGE * 10);
  });
});
