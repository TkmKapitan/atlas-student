/**
 * A page whose images never arrive.
 *
 * pdf.js's object callback never fires for an image it could not hand over, so each wait ends
 * in a timeout — and the waits used to be one timeout per object, up to 64 per page. This file
 * replaces pdf.js with a stand-in whose objects simply never resolve, the exact case the
 * timeout exists for, and runs the clock virtually: the page must spend one shared budget in
 * total, not half an hour of pure waiting, and a page whose images do arrive must still read.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { rasterisePdfPages } from './raster.ts';

const state = vi.hoisted(() => ({ objects: 3, deliver: false }));

vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => {
  const OPS = { save: 1, restore: 2, transform: 3, paintImageXObject: 4, paintInlineImageXObject: 5 };
  return {
    OPS,
    getDocument: () => ({
      promise: Promise.resolve({
        numPages: 1,
        commonObjs: { has: () => false },
        getPage: () =>
          Promise.resolve({
            getOperatorList: () =>
              Promise.resolve({
                fnArray: Array.from({ length: state.objects }, () => OPS.paintImageXObject),
                argsArray: Array.from({ length: state.objects }, (_, i) => [`img${i}`]),
              }),
            objs: {
              has: () => false,
              get: (_name: string, callback: (value: unknown) => void) => {
                // deliver=false: the callback never fires, as for an object pdf.js lost.
                if (state.deliver) {
                  callback({ width: 2, height: 2, kind: 2, data: new Uint8Array(12).fill(128) });
                }
              },
            },
            cleanup: () => {},
          }),
      }),
      destroy: () => Promise.resolve(),
    }),
  };
});

afterEach(() => {
  vi.useRealTimers();
  state.objects = 3;
  state.deliver = false;
});

describe('a page whose images never arrive', () => {
  it('spends one shared budget on the page, not one timeout per object', async () => {
    vi.useFakeTimers();
    let settled = false;
    const pending = rasterisePdfPages(new Uint8Array([1]), [1]).then((result) => {
      settled = true;
      return result;
    });

    // Step the clock until the page gives up. Each step also turns the real event loop,
    // which the module import needs; the measurement starts at the first scheduled wait,
    // so the import's turns are not counted against the page's budget.
    // Bounded by turns, not by the page: on a busy runner the import alone can take a few hundred.
    let started: number | null = null;
    for (let i = 0; i < 3000 && !settled; i++) {
      await vi.advanceTimersByTimeAsync(1_000);
      if (started === null && vi.getTimerCount() > 0) started = Date.now();
    }
    const pages = await pending;

    expect(started).not.toBeNull();
    const spent = Date.now() - started!;

    // Three lost objects at 30 s each used to be 90 s of waiting; the page budget ends it at 60.
    expect(spent).toBeLessThanOrEqual(60_000);
    expect(pages[0]?.bitmap).toBeNull();
    expect(pages[0]?.reason).toContain('too long');
  });

  it('still reads a page whose images arrive promptly', async () => {
    state.deliver = true;

    const pages = await rasterisePdfPages(new Uint8Array([1]), [1]);

    expect(pages[0]?.reason).toBeNull();
    expect(pages[0]?.bitmap).not.toBeNull();
  });
});
