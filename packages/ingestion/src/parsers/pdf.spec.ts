/**
 * The page-count cap.
 *
 * A PDF page tree may list the same page object thousands of times, so a file of a few hundred
 * kilobytes can present an unbounded number of valid pages — each one a database row and a step
 * in a write transaction that blocks every other query. Parsing must refuse it before the loop,
 * and ingestion must refuse any format past the limit before writing a single page row.
 */

import { describe, it, expect } from 'vitest';
import { instant } from '@atlas/contracts';
import { Store } from '@atlas/store';
import { parseDocument } from '../parse.ts';
import { ingestFile } from '../pipeline.ts';
import { MAX_PAGES } from './pdf.ts';
import { makePdf, makePptx } from '../fixtures.ts';

/** One real page, referenced `claimedPages` times in the Kids array — the shared-page trick. */
function sharedPagePdf(claimedPages: number): Uint8Array {
  const kids = Array.from({ length: claimedPages }, () => '4 0 R').join(' ');
  const content = 'BT /F1 12 Tf 72 720 Td (One page, repeated) Tj ET';
  const bodies = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${claimedPages} /Kids [${kids}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  bodies.forEach((body, i) => {
    offsets[i + 1] = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  offsets[5] = pdf.length;
  pdf += `5 0 obj\n<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`;

  const xrefStart = pdf.length;
  pdf += 'xref\n0 6\n0000000000 65535 f \n';
  for (let id = 1; id <= 5; id++) {
    pdf += `${String(offsets[id] ?? 0).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(pdf, 'latin1'));
}

const NOW = () => instant('2026-09-04T09:00:00.000Z') as string;

describe('the page-count cap', () => {
  it('refuses a PDF that claims more pages than the limit', async () => {
    const parsed = await parseDocument(sharedPagePdf(MAX_PAGES + 1), { filename: 'huge.pdf' });
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.error.message).toMatch(/pages/);
  });

  it('still reads an ordinary PDF the same way', async () => {
    const parsed = await parseDocument(makePdf(['Week 1: Limits', 'Week 2: Derivatives']));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.pages).toHaveLength(2);
    expect(parsed.value.pages[0]!.text).toContain('Week 1: Limits');
  });

  it('ingestion refuses the over-limit PDF without writing page rows', async () => {
    const store = Store.memory();
    try {
      const result = await ingestFile(
        store,
        { data: sharedPagePdf(MAX_PAGES + 1), filename: 'huge.pdf' },
        NOW,
      );
      expect(result.ok).toBe(false);
      expect(store.repo('document_page').count()).toBe(0);
    } finally {
      store.close();
    }
  });

  it('ingestion refuses any format past the page limit before writing rows', async () => {
    // The PDF parser has its own cap; this pins the pipeline backstop for every other format.
    const store = Store.memory();
    try {
      const deck = makePptx(Array.from({ length: MAX_PAGES + 1 }, () => ['slide']));
      const result = await ingestFile(store, { data: deck, filename: 'huge.pptx' }, NOW);
      expect(result.ok).toBe(false);
      expect(store.repo('document_page').count()).toBe(0);
    } finally {
      store.close();
    }
  });
});
