/**
 * Migration 038 — where on its page a card came from.
 *
 * A card made from a box dragged on a page (or found there by ATLAS) keeps the box, as fractions
 * of the page, so the reader can mark the spot: a place already turned into a card is seen as one,
 * is not turned into a second, and opens its card when clicked.
 */

export const MIGRATION_038 = {
  version: 38,
  name: 'card_source_rect',
  sql: /* sql */ `
ALTER TABLE card ADD COLUMN source_rect_json TEXT;
`,
} as const;
