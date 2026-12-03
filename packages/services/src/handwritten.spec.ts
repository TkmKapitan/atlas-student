/**
 * Notes written on a tablet: the PDF a note app exports is read from its pictures, page by page,
 * whatever text it carries — and the student can say so of any PDF.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { importDocument, listDocuments, setHandwritten } from './documents.ts';
import { ocrStatus } from './ocr.ts';
import { scansWaiting } from './document-reading.ts';

const opened: AtlasApp[] = [];
afterEach(() => {
  for (const a of opened.splice(0)) a.close();
});

function openApp(): AtlasApp {
  const now = '2026-12-03T09:00:00.000Z';
  const clock: Clock = { now: () => instant(now), timeZone: () => 'UTC', today: () => calendarDate(now.slice(0, 10)) };
  const made = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock, registry: new ProviderRegistry(0) });
  if (isErr(made)) throw new Error(made.error.message);
  opened.push(made.value);
  return made.value;
}

/** Two slides with typed text on them, as a note app or anything else made them. */
async function slides(maker: string, words: string): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < 2; i++) {
    const page = pdf.addPage([500, 300]);
    for (let line = 0; line < 6; line++) page.drawText(`${words} — line ${line + 1} of slide ${i + 1}`, { x: 10, y: 270 - line * 20, size: 9, font });
  }
  pdf.setCreator(maker);
  pdf.setProducer(maker);
  return pdf.save();
}

describe('notes written on a tablet', () => {
  it('reads every page of a note app’s PDF from its picture, and leaves other PDFs to their text', async () => {
    const app = openApp();
    const tablet = await importDocument(app, { data: await slides('GoodNotes 6', 'Sequences and limits, typed on the slide'), filename: 'week3.pdf', extract: false });
    const plain = await importDocument(app, { data: await slides('LaTeX with hyperref', 'Sequences and limits, typed in the handout'), filename: 'handout.pdf', extract: false });
    if (isErr(tablet) || isErr(plain)) throw new Error('import');

    const docs = listDocuments(app);
    expect(docs.find((d) => d.filename === 'week3.pdf')?.handwritten).toBe(true);
    expect(docs.find((d) => d.filename === 'handout.pdf')?.handwritten).toBe(false);

    const tabletStatus = ocrStatus(app, tablet.value.ingest.documentId);
    const plainStatus = ocrStatus(app, plain.value.ingest.documentId);
    expect(tabletStatus.ok && tabletStatus.value.pagesPending).toBe(2);
    expect(plainStatus.ok && plainStatus.value.pagesPending).toBe(0);
    expect(scansWaiting(app).map((w) => w.filename)).toEqual(['week3.pdf']);

    // The student says the handout is handwriting too (notes written over it, say).
    expect(setHandwritten(app, plain.value.ingest.documentId, { handwritten: true }).ok).toBe(true);
    const marked = ocrStatus(app, plain.value.ingest.documentId);
    expect(marked.ok && marked.value.pagesPending).toBe(2);
    expect(setHandwritten(app, plain.value.ingest.documentId, { handwritten: 'yes' }).ok).toBe(false);
  });

  it('sends a note app’s own notebook back with the way to export it', async () => {
    const app = openApp();
    const notebook = await importDocument(app, { data: new Uint8Array([0, 1, 2, 3, 0, 9, 8, 7, 0, 0, 1, 1]), filename: 'Lecture 4.sdocx', extract: false });
    expect(isErr(notebook) && notebook.error.message).toMatch(/Samsung Notes.*PDF/);
    const heic = new Uint8Array(40);
    heic.set([0, 0, 0, 24, ...[...'ftypheic'].map((c) => c.charCodeAt(0))]);
    const photo = await importDocument(app, { data: heic, filename: 'IMG_0042.HEIC', extract: false });
    expect(isErr(photo) && photo.error.message).toMatch(/HEIC/);
  });
});
