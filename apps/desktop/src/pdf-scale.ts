/**
 * The pixel budget every drawing of a page keeps.
 *
 * A PDF page can claim any shape it likes — a MediaBox 100 points wide and 2700 tall is legal —
 * and drawing it at a fixed width would ask for a canvas of hundreds of megabytes, which a
 * phone's WebView may not survive. The desk reader already caps its canvas at 24 megapixels;
 * these helpers let the off-screen renders (the vision model's page and clip) and the phone's
 * reader keep the same budget. Pure arithmetic, so it can be tested without a canvas.
 */

/** The most pixels one drawn page may occupy, whatever its shape. */
export const PIXEL_BUDGET = 24_000_000;

/** The largest ratio a viewport of this size can be drawn at inside the budget. */
export function pixelBudgetRatio(width: number, height: number): number {
  return Math.sqrt(PIXEL_BUDGET / Math.max(1, width * height));
}

/**
 * The scale that draws a page `width` pixels wide — unless the page is so tall that the budget
 * says smaller. A normal page at a normal width is untouched: the cap only bites on shapes no
 * real book has.
 */
export function cappedPageScale(baseWidth: number, baseHeight: number, width: number): number {
  return Math.min(width / baseWidth, pixelBudgetRatio(baseWidth, baseHeight));
}
