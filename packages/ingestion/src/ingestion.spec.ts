import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { instant } from '@atlas/contracts';
import { Store } from '@atlas/store';
import { parseDocument, detectImage } from './parse.ts';
import { chunkPages } from './chunker.ts';
import { ingestFile, documentChunks } from './pipeline.ts';
import { detectConflicts, agreedFacts, normaliseValue, type StoredFact } from './conflict.ts';
import { listZipEntries, readZipFile, isZip } from './zip.ts';
import { detectOffice } from './parsers/office.ts';
import {
  makePdf, makeScannedPdf, makeDocx, makePptx, makeZip, makePng, bytes, SYLLABUS_TEXT,
} from './fixtures.ts';

const NOW = () => instant('2026-09-04T09:00:00.000Z') as string;
let store: Store;

beforeEach(() => {
  store = Store.memory();
});
afterEach(() => {
  store.close();
});

// --- ZIP ---------------------------------------------------------------------

describe('ZIP reader', () => {
  it('round-trips real archive bytes', () => {
    const zip = makeZip([
      { name: 'a.txt', content: 'hello' },
      { name: 'nested/b.xml', content: '<x>value</x>' },
    ]);
    expect(isZip(zip)).toBe(true);

    const entries = listZipEntries(zip);
    expect(entries.map((e) => e.name)).toEqual(['a.txt', 'nested/b.xml']);

    expect(Buffer.from(readZipFile(zip, 'a.txt')!).toString()).toBe('hello');
    expect(Buffer.from(readZipFile(zip, 'nested/b.xml')!).toString()).toBe('<x>value</x>');
    expect(readZipFile(zip, 'missing.txt')).toBeNull();
  });

  it('refuses something that is not a ZIP', () => {
    expect(() => listZipEntries(bytes('not a zip at all'))).toThrow(/not a ZIP/);
  });

  it('refuses a truncated archive rather than returning garbage', () => {
    const zip = makeZip([{ name: 'a.txt', content: 'hello' }]);
    expect(() => listZipEntries(zip.subarray(0, zip.length - 30))).toThrow();
  });
});

// --- parsers -----------------------------------------------------------------

describe('PDF', () => {
  it('extracts text from a genuinely valid PDF', async () => {
    const pdf = makePdf(['Week 1: Functions\nWeek 2: Limits', 'Midterm Exam: 40%'], 'Calculus I');
    const parsed = await parseDocument(pdf, { filename: 'syllabus.pdf' });

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.kind).toBe('pdf');
    expect(parsed.value.pages).toHaveLength(2);
    expect(parsed.value.pages[0]!.text).toContain('Week 1: Functions');
    expect(parsed.value.pages[0]!.text).toContain('Week 2: Limits');
    expect(parsed.value.pages[1]!.text).toContain('Midterm Exam: 40%');
    expect(parsed.value.title).toBe('Calculus I');
  });

  it('preserves line structure rather than flattening the page', async () => {
    // A syllabus is a list. Flattening it into one ribbon destroys exactly the structure
    // week-by-week extraction depends on.
    const pdf = await parseDocument(makePdf([SYLLABUS_TEXT]));
    expect(pdf.ok).toBe(true);
    if (!pdf.ok) return;

    const lines = pdf.value.pages[0]!.text.split('\n');
    expect(lines.some((l) => l.startsWith('Week 3'))).toBe(true);
    expect(lines.some((l) => l.includes('Dr. Emmy Noether'))).toBe(true);
  });

  it('flags a scan instead of reporting an empty document', async () => {
    // The honest failure: this parses perfectly and contains no text.
    const parsed = await parseDocument(makeScannedPdf(3));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.pages).toHaveLength(3);
    expect(parsed.value.pagesNeedingOcr).toEqual([1, 2, 3]);
    expect(parsed.value.pages.every((p) => p.needsOcr)).toBe(true);
  });
});

describe('Office formats', () => {
  it('reads a DOCX and keeps paragraph boundaries', async () => {
    const docx = makeDocx(['MATH 101', 'Week 1: Functions', 'Week 2: Limits'], 'Syllabus');
    expect(detectOffice(docx)).toBe('docx');

    const parsed = await parseDocument(docx, { filename: 'syllabus.docx' });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.kind).toBe('docx');
    expect(parsed.value.title).toBe('Syllabus');
    const lines = parsed.value.pages[0]!.text.split('\n');
    expect(lines).toContain('Week 1: Functions');
    expect(lines).toContain('Week 2: Limits');
  });

  it('reads a PPTX one page per slide, in order', async () => {
    const pptx = makePptx(
      [['Lecture 1', 'Introduction'], ['Lecture 2', 'The Chain Rule']],
      'Deck',
    );
    expect(detectOffice(pptx)).toBe('pptx');

    const parsed = await parseDocument(pptx, { filename: 'lectures.pptx' });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.pages).toHaveLength(2);
    expect(parsed.value.pages[0]!.text).toContain('Introduction');
    expect(parsed.value.pages[1]!.text).toContain('The Chain Rule');
  });

  it('flags an image-only slide', async () => {
    const pptx = makePptx([['Real text here'], ['']]);
    const parsed = await parseDocument(pptx);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.value.pagesNeedingOcr).toEqual([2]);
  });

  it('says plainly that spreadsheets are not supported', async () => {
    const xlsx = makeZip([{ name: 'xl/workbook.xml', content: '<workbook/>' }]);
    const parsed = await parseDocument(xlsx, { filename: 'grades.xlsx' });
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error.message).toMatch(/spreadsheets are not supported/);
  });
});

describe('HTML and text', () => {
  it('strips chrome and keeps readable content', async () => {
    const html = bytes(`
      <!doctype html><html><head><title>MATH 101</title>
      <style>.x{color:red}</style><script>alert('hi')</script></head>
      <body><nav>Home | About</nav>
      <h1>Calculus I</h1><p>Week 1: Functions</p><p>Week 2: Limits &amp; Continuity</p>
      </body></html>`);

    const parsed = await parseDocument(html, { filename: 'course.html' });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const text = parsed.value.pages[0]!.text;
    expect(parsed.value.title).toBe('MATH 101');
    expect(text).toContain('Week 1: Functions');
    expect(text).toContain('Week 2: Limits & Continuity');
    // Feeding scripts and navigation to a model buys nothing but tokens and noise.
    expect(text).not.toContain('alert');
    expect(text).not.toContain('color:red');
    expect(text).not.toContain('Home | About');
  });

  it('reads plain text and Markdown, taking the title from a heading', async () => {
    const md = await parseDocument(bytes('# Calculus I\n\nWeek 1: Functions'), {
      filename: 'notes.md',
    });
    expect(md.ok).toBe(true);
    if (md.ok) {
      expect(md.value.kind).toBe('markdown');
      expect(md.value.title).toBe('Calculus I');
    }

    const txt = await parseDocument(bytes('just some notes'), { filename: 'notes.txt' });
    expect(txt.ok).toBe(true);
    if (txt.ok) expect(txt.value.kind).toBe('text');
  });
});

describe('detection is by content, not filename', () => {
  it('reads a PDF named .docx as a PDF', async () => {
    const parsed = await parseDocument(makePdf(['hello']), { filename: 'lying.docx' });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.value.kind).toBe('pdf');
  });

  it('recognises images by magic bytes', () => {
    expect(detectImage(makePng())).toBe('image/png');
    expect(detectImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(detectImage(bytes('not an image'))).toBeNull();
  });

  it('treats an image as an OCR candidate rather than an empty document', async () => {
    const parsed = await parseDocument(makePng(), { filename: 'photo.png' });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.kind).toBe('image');
      expect(parsed.value.pagesNeedingOcr).toEqual([1]);
    }
  });

  it('refuses binary junk instead of producing mojibake', async () => {
    const junk = new Uint8Array(200);
    junk.fill(0);
    junk[0] = 0x7f;
    const parsed = await parseDocument(junk, { filename: 'thing.bin' });
    expect(parsed.ok).toBe(false);
  });

  it('rejects an empty file', async () => {
    const parsed = await parseDocument(new Uint8Array(0));
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error.message).toMatch(/empty/);
  });
});

// --- chunking ----------------------------------------------------------------

describe('chunking', () => {
  it('keeps every chunk attached to its page', () => {
    const chunks = chunkPages([
      { pageNo: 1, text: 'a'.repeat(100) },
      { pageNo: 2, text: 'b'.repeat(100) },
    ]);
    expect(chunks.map((c) => c.pageNo)).toEqual([1, 2]);
    expect(chunks.map((c) => c.ord)).toEqual([0, 1]);
  });

  it('splits a long page on paragraph boundaries', () => {
    const paragraphs = Array.from({ length: 20 }, (_, i) => `Paragraph ${i}. ${'x'.repeat(300)}`);
    const chunks = chunkPages([{ pageNo: 1, text: paragraphs.join('\n\n') }], {
      targetChars: 1000,
      overlapChars: 100,
    });
    expect(chunks.length).toBeGreaterThan(3);
    for (const chunk of chunks) expect(chunk.text.length).toBeLessThan(2000);
  });

  it('handles a page with no paragraph breaks at all', () => {
    // What OCR of a scan produces: one long run with no blank lines.
    const chunks = chunkPages([{ pageNo: 1, text: 'word '.repeat(2000) }], { targetChars: 800 });
    expect(chunks.length).toBeGreaterThan(5);
    expect(chunks.every((c) => c.text.length > 0)).toBe(true);
  });

  it('skips empty pages', () => {
    expect(chunkPages([{ pageNo: 1, text: '   ' }, { pageNo: 2, text: 'real' }])).toHaveLength(1);
  });
});

// --- pipeline ----------------------------------------------------------------

describe('the ingestion pipeline', () => {
  it('stores the original, the pages and the chunks with provenance', async () => {
    const pdf = makePdf([SYLLABUS_TEXT], 'Calculus I Syllabus');
    const result = await ingestFile(store, { data: pdf, filename: 'syllabus.pdf' }, NOW);

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.kind).toBe('pdf');
    expect(result.value.state).toBe('complete');
    expect(result.value.chunkCount).toBeGreaterThan(0);

    // The original is preserved byte-for-byte: re-running it through a better OCR model later
    // has to operate on exactly what the student supplied.
    const blob = store.blobs.get(result.value.blobHash);
    expect(blob.ok).toBe(true);
    if (blob.ok) expect(Buffer.from(blob.value).equals(Buffer.from(pdf))).toBe(true);

    expect(store.repo('document').count()).toBe(1);
    expect(store.repo('document_page').count()).toBe(1);
    expect(documentChunks(store, result.value.documentId).length).toBe(result.value.chunkCount);

    // Provenance: the document points at a source that names where the bytes came from.
    const doc = store.repo('document').findById(result.value.documentId)!;
    expect(store.repo('source').findById(String(doc.source_id))).toBeDefined();
  });

  it('reuses the source row when the same file is uploaded twice', async () => {
    const pdf = makePdf(['hello']);
    await ingestFile(store, { data: pdf, filename: 'a.pdf' }, NOW);
    await ingestFile(store, { data: pdf, filename: 'a-copy.pdf' }, NOW);

    // Content-addressed: the same bytes are one source, two documents.
    expect(store.repo('source').count()).toBe(1);
    expect(store.repo('document').count()).toBe(2);
  });

  it('marks a scan for review rather than calling it complete', async () => {
    const result = await ingestFile(
      store,
      { data: makeScannedPdf(2), filename: 'lecture-notes.pdf' },
      NOW,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.state).toBe('needs_review');
    expect(result.value.characters).toBe(0);
    // The student is told what happened, not left with a mysteriously empty document.
    expect(result.value.note).toMatch(/scan/i);
    expect(String(store.repo('document').findAll()[0]!.ingest_state)).toBe('needs_review');
  });

  it('records a failed parse instead of losing the file', async () => {
    const junk = new Uint8Array(300).fill(0);
    const result = await ingestFile(store, { data: junk, filename: 'broken.dat' }, NOW);
    expect(result.ok).toBe(false);

    // The row exists with the error, and the bytes are still in the blob store.
    const doc = store.repo('document').findAll()[0];
    expect(doc).toBeDefined();
    expect(String(doc!.ingest_state)).toBe('failed');
    expect(String(doc!.ingest_error).length).toBeGreaterThan(0);
  });

  it('refuses an oversized file', async () => {
    const huge = new Uint8Array(65 * 1024 * 1024);
    huge.set([0x25, 0x50, 0x44, 0x46]);
    const result = await ingestFile(store, { data: huge, filename: 'huge.pdf' }, NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toMatch(/larger than/);
  });

  it('records the domain when the source is a URL', async () => {
    await ingestFile(
      store,
      {
        data: bytes('<html><title>T</title><body>Week 1</body></html>'),
        filename: 'page.html',
        uri: 'https://ders.example.edu/math101/syllabus',
      },
      NOW,
    );
    const source = store.repo('source').findAll()[0]!;
    expect(String(source.kind)).toBe('url');
    expect(String(source.domain)).toBe('ders.example.edu');
  });
});

// --- conflicts ---------------------------------------------------------------

const fact = (over: Partial<StoredFact>): StoredFact => ({
  id: Math.random().toString(36).slice(2),
  subjectKind: 'course',
  subjectId: 'course-1',
  field: 'weightPct',
  value: 40,
  confidence: 0.9,
  sourceId: 'source-a',
  sourceTitle: 'Syllabus A',
  ...over,
});

describe('conflict detection', () => {
  it('reports the spec example: two syllabi disagreeing on midterm weight', () => {
    const conflicts = detectConflicts([
      fact({ field: 'assessment:midterm', value: { title: 'Midterm', weightPct: 40 }, sourceTitle: 'Syllabus A' }),
      fact({ field: 'assessment:midterm', value: { title: 'Midterm', weightPct: 50 }, sourceTitle: 'Syllabus B' }),
    ]);

    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.candidates).toHaveLength(2);
    expect(conflicts[0]!.summary).toMatch(/Syllabus A says 40%/);
    expect(conflicts[0]!.summary).toMatch(/Syllabus B says 50%/);
    // Nothing is chosen automatically — "whichever was imported last" is not a judgement.
    expect(conflicts[0]!.summary).toMatch(/Nothing has been changed/);
  });

  it('does not call agreement a conflict', () => {
    expect(
      detectConflicts([
        fact({ value: 40, sourceTitle: 'A' }),
        fact({ value: '40', sourceTitle: 'B' }),
        fact({ value: ' 40 ', sourceTitle: 'C' }),
      ]),
    ).toHaveLength(0);
  });

  it('normalises trivial differences but not real ones', () => {
    expect(normaliseValue(40)).toBe(normaliseValue('40'));
    expect(normaliseValue('40%')).toBe(normaliseValue(40));
    expect(normaliseValue(40)).toBe(normaliseValue(40.0));
    expect(normaliseValue(' Calculus I ')).toBe(normaliseValue('calculus i'));
    expect(normaliseValue(40)).not.toBe(normaliseValue(50));

    // Key order must not decide whether two readings agree.
    expect(normaliseValue({ a: 1, b: 2 })).toBe(normaliseValue({ b: 2, a: 1 }));
  });

  it('separates conflicts per field', () => {
    // Two syllabi may agree on the code and disagree on the weight; collapsing that into one
    // "document conflict" would force the student to re-decide everything.
    const conflicts = detectConflicts([
      fact({ field: 'code', value: 'MATH101', sourceTitle: 'A' }),
      fact({ field: 'code', value: 'MATH101', sourceTitle: 'B' }),
      fact({ field: 'ects', value: 6, sourceTitle: 'A' }),
      fact({ field: 'ects', value: 5, sourceTitle: 'B' }),
    ]);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.field).toBe('ects');
  });

  it('lets undisputed facts through, including from a single source', () => {
    const agreed = agreedFacts([
      fact({ field: 'code', value: 'MATH101' }),
      fact({ field: 'ects', value: 6, sourceTitle: 'A' }),
      fact({ field: 'ects', value: 5, sourceTitle: 'B' }),
    ]);
    expect(agreed.map((f) => f.field)).toEqual(['code']);
  });

  it('treats different subjects as different questions', () => {
    expect(
      detectConflicts([
        fact({ subjectId: 'course-1', value: 40 }),
        fact({ subjectId: 'course-2', value: 50 }),
      ]),
    ).toHaveLength(0);
  });
});
