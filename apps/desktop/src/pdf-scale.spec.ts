/**
 * The pixel budget every drawing of a page keeps.
 *
 * A crafted PDF page can claim any shape — a MediaBox 100 points wide and 2700 tall is legal —
 * and the off-screen renders and the phone reader used to draw it at a fixed width whatever
 * the height. These tests pin the cap: a normal page is untouched, a sliver is drawn smaller.
 */

import { describe, it, expect } from 'vitest';
import { PIXEL_BUDGET, pixelBudgetRatio, cappedPageScale } from './pdf-scale.ts';

describe('the pixel budget for drawing a page', () => {
  it('leaves a normal page at its asked width alone', () => {
    // A4 at the vision render's and the clip tool's usual widths: the cap must not bite.
    expect(cappedPageScale(595, 842, 1600)).toBe(1600 / 595);
    expect(cappedPageScale(595, 842, 1800)).toBe(1800 / 595);
  });

  it('caps a crafted sliver of a page at the budget', () => {
    // At a fixed 1600 px wide this page would ask for a canvas of about 51 megapixels.
    const scale = cappedPageScale(100, 2700, 1600);
    expect(scale).toBeLessThan(1600 / 100);
    expect(100 * scale * (2700 * scale)).toBeLessThanOrEqual(PIXEL_BUDGET + 1);
  });

  it('caps the phone\'s density ratio the same way', () => {
    // Pane 400 px, zoom 2, a 4× screen: uncapped, this page asked for about 276 megapixels.
    const width = 800;
    const fitHeight = (2700 * width) / 100;
    const ratio = Math.min(4, pixelBudgetRatio(width, fitHeight));
    expect(ratio).toBeLessThan(4);
    expect(width * ratio * (fitHeight * ratio)).toBeLessThanOrEqual(PIXEL_BUDGET + 1);
  });

  it('never shrinks a small page below its asked size', () => {
    expect(pixelBudgetRatio(100, 100)).toBeGreaterThan(1);
    expect(cappedPageScale(100, 100, 1600)).toBe(16);
  });
});
