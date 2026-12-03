/**
 * Reading scanned documents in the background.
 *
 * A lecturer's notes often arrive as scans — a PDF of photographed pages with no text in it — and
 * reading one page takes the model on this computer most of a minute. Driving that from a screen
 * meant keeping the screen open for hours. So the core reads them itself, a few minutes at a time:
 * the smallest documents first (a four-page past paper is ready long before a fifty-page set of
 * notes), one page per call, each page saved as it is read.
 *
 * - **Only when the graphics card is free.** A game using it would make every page crawl and the
 *   game stutter; the pages wait for an idle machine instead.
 * - **Reading only.** Nothing is built from what is read — no weekly topics, no exam weights. A
 *   lecturer's handout is something to study from, not a syllabus; extraction stays with the screen
 *   where the student asked for it.
 * - **A reading no model produced is not a reading.** A page "read" while no vision model was
 *   available is put back in the queue rather than counted as done.
 * - **Scans only.** A document that already has text on most pages (a textbook whose figure pages
 *   have none) is not worth a vision model's hour; photos have their own pipeline.
 */

import { isErr } from '@atlas/contracts';
import { systemContext } from '@atlas/store';
import type { AtlasApp } from './app.ts';
import { ocrStatus, runOcr } from './ocr.ts';
import { gpuBusy } from './benchmark.ts';
import { num } from './util.ts';

/** One run's share of the machine: the job comes round every five minutes. */
export const READING_RUN_MS = 4 * 60_000;
/** A document averaging less than this a page is mostly pictures of writing. */
const THIN_PAGE_CHARS = 200;

interface Waiting {
  readonly id: string;
  readonly filename: string;
  readonly pending: number;
}

/**
 * Scanned documents with pages still to read, smallest first. A cheap first look keeps out every
 * document with real text on its pages (a textbook averages thousands of characters a page); the
 * rest are counted page by page, a running header not counting as text.
 */
export function scansWaiting(app: AtlasApp): Waiting[] {
  const candidates = app.store.db.all<{ id: string; filename: string; pages: number }>(
    `SELECT d.id, d.filename, COUNT(p.id) AS pages
       FROM document d JOIN document_page p ON p.document_id = d.id AND p.deleted_at IS NULL
      WHERE d.deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM capture c WHERE c.document_id = d.id AND c.deleted_at IS NULL)
      GROUP BY d.id
     HAVING AVG(LENGTH(IFNULL(p.text_layer, ''))) < ${THIN_PAGE_CHARS}
      ORDER BY pages, d.created_at`,
  );
  const out: Waiting[] = [];
  for (const doc of candidates) {
    const status = ocrStatus(app, doc.id);
    if (!status.ok) continue;
    const pending = status.value.pagesPending;
    if (pending > 0 && pending * 2 >= num(doc.pages)) out.push({ id: doc.id, filename: doc.filename, pending });
  }

  // Notes written on a tablet, and slides with notes written over them filed with the class
  // photos: their text is the tablet's reading of the handwriting (or the slides under it), so
  // their pages are read from pictures.
  for (const doc of app.store.db.all<{ id: string; filename: string }>(
    `SELECT d.id, d.filename FROM document d
      WHERE d.deleted_at IS NULL AND (d.handwritten = 1 OR (d.role IS NOT NULL AND d.mime LIKE '%pdf%'
        AND EXISTS (SELECT 1 FROM capture c WHERE c.document_id = d.id AND c.deleted_at IS NULL)))
      ORDER BY d.created_at`,
  )) {
    if (out.some((o) => o.id === doc.id)) continue;
    const status = ocrStatus(app, doc.id);
    if (status.ok && status.value.pagesPending > 0) out.push({ id: doc.id, filename: doc.filename, pending: status.value.pagesPending });
  }

  // Pages read once whose reading was withdrawn (cut short, say) are read again whatever the rest
  // of their document looks like: the first reading already put text on them, so the thin-text
  // test above no longer picks their document out.
  const withdrawn = app.store.db.all<{ id: string; filename: string }>(
    `SELECT DISTINCT d.id, d.filename
       FROM document d JOIN document_page p ON p.document_id = d.id AND p.deleted_at IS NULL
      WHERE d.deleted_at IS NULL
        AND EXISTS (SELECT 1 FROM ocr_result r WHERE r.document_page_id = p.id AND r.deleted_at IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM ocr_result r WHERE r.document_page_id = p.id AND r.deleted_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM capture c WHERE c.document_id = d.id AND c.deleted_at IS NULL)`,
  );
  for (const doc of withdrawn) {
    if (out.some((o) => o.id === doc.id)) continue;
    const status = ocrStatus(app, doc.id);
    if (status.ok && status.value.pagesPending > 0) out.push({ id: doc.id, filename: doc.filename, pending: status.value.pagesPending });
  }
  return out;
}

/** Readings made while no model answered: removed, so those pages are read again. */
export function forgetEmptyReadings(app: AtlasApp): number {
  const empty = app.store.db.all<{ id: string }>(
    `SELECT r.id FROM ocr_result r JOIN document_page p ON p.id = r.document_page_id
      WHERE r.deleted_at IS NULL AND r.model IS NULL AND r.text IS NULL
        -- No model answered (none installed, or it failed) — not a blank page, which is a verdict.
        AND (r.regions_json LIKE '%No vision model%' OR r.regions_json LIKE '%could not be read:%')
        AND NOT EXISTS (SELECT 1 FROM capture c WHERE c.document_id = p.document_id AND c.deleted_at IS NULL)`,
  );
  let removed = 0;
  for (const row of empty) {
    if (!isErr(app.store.repo('ocr_result').hardDelete(systemContext(app.now), row.id))) removed++;
  }
  return removed;
}

export async function readScansInBackground(app: AtlasApp, budgetMs: number = READING_RUN_MS): Promise<string> {
  forgetEmptyReadings(app);
  const queue = scansWaiting(app);
  const total = queue.reduce((sum, d) => sum + d.pending, 0);
  if (total === 0) return 'No scanned pages are waiting.';
  if (gpuBusy()) return `${total} scanned page${total === 1 ? '' : 's'} wait — the graphics card is busy.`;

  const started = Date.now();
  let read = 0;
  let failed = 0;
  for (const doc of queue) {
    while (Date.now() - started < budgetMs) {
      const r = await runOcr(app, { documentId: doc.id, limit: 1, extract: false });
      if (isErr(r)) {
        failed++;
        break;
      }
      read++;
      if (!r.value.more) break;
    }
    if (Date.now() - started >= budgetMs) break;
  }
  const left = scansWaiting(app).reduce((sum, d) => sum + d.pending, 0);
  return `Read ${read} scanned page${read === 1 ? '' : 's'}${failed > 0 ? ` (${failed} document${failed === 1 ? '' : 's'} could not be read now)` : ''}; ${left} to go.`;
}
