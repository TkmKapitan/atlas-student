/**
 * Migration 028 — a card's hidden regions, and a review that can be taken back.
 *
 * `card.masks_json` — rectangles over the back's first picture, as fractions of its width and
 * height: `[{"x":0.1,"y":0.4,"w":0.8,"h":0.2}]`. A clipped theorem with its conclusion covered is
 * a question without a word typed: the front shows the picture with the rectangles drawn over it,
 * the back shows it whole.
 *
 * `card_review.before_json` — the card's whole schedule as it stood before that answer. The four
 * rating keys sit next to one another; an answer that was a slip of the finger is undone by
 * putting this back and withdrawing the review, rather than by living with a wrong interval.
 */

export const MIGRATION_028 = {
  version: 28,
  name: 'card_masks',
  sql: /* sql */ `
ALTER TABLE card ADD COLUMN masks_json TEXT;
ALTER TABLE card_review ADD COLUMN before_json TEXT;
`,
} as const;
