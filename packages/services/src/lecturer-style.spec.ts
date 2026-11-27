import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { studentContext } from '@atlas/store';
import { AtlasApp } from './app.ts';
import { ensureProfile, createInstitution, createTerm, createCourse, addTopic } from './setup.ts';
import { startStudy, chooseReading, readingSources } from './study.ts';
import { setDocumentRole, listDocuments } from './documents.ts';
import { hasLecturerNotes, lecturerWay, lecturerWayLines } from './lecturer-style.ts';
import { forgetEmptyReadings, scansWaiting } from './document-reading.ts';
import { boilerplateLines, realTextLength } from './ocr.ts';

let app: AtlasApp;
let courseId: string;

beforeEach(() => {
  const clock: Clock = { now: () => instant('2026-10-05T10:00:00.000Z'), timeZone: () => 'UTC', today: () => calendarDate('2026-10-05') };
  const opened = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock, registry: new ProviderRegistry(0) });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;
  ensureProfile(app, { displayName: 'Test Student', timeZone: 'UTC', dailyCapacityMin: 240, prepMinutes: 45, bufferMinutes: 10 });
  const inst = createInstitution(app, { name: 'Test University' });
  if (isErr(inst)) throw new Error(inst.error.message);
  const term = createTerm(app, inst.value, { name: 'Fall', kind: 'fall', startsOn: calendarDate('2026-09-21'), endsOn: calendarDate('2027-01-15'), week1StartsOn: calendarDate('2026-09-21') });
  if (isErr(term)) throw new Error(term.error.message);
  const course = createCourse(app, term.value, { title: 'Linear Algebra I', code: 'MAT 2061', priorityWeight: 1 });
  if (isErr(course)) throw new Error(course.error.message);
  courseId = course.value;
});

afterEach(() => app?.close());

/** A document with the given pages' text (empty string for a scanned page). */
function doc(filename: string, pages: readonly string[]): string {
  const ctx = studentContext(app.now);
  const made = app.store.repo('document').insert(ctx, {
    course_id: courseId, filename, mime: 'application/pdf', byte_size: 1000, blob_hash: 'x'.repeat(64), page_count: pages.length, ingest_state: 'complete',
  } as never);
  if (isErr(made)) throw new Error(made.error.message);
  const id = String(made.value.id);
  pages.forEach((text, i) => app.store.repo('document_page').insert(ctx, { document_id: id, page_no: i + 1, text_layer: text } as never));
  return id;
}

const GAUSS = 'Inverse of a matrix by Gauss–Jordan elimination. Form [A | I] and row-reduce: R2 → R2 − 2R1, R3 → R3 − R1. ' +
  'When the left block is I, the right block is the inverse of the matrix. Check: A A⁻¹ = I. Example: the inverse of a 3×3 matrix.';
const BOOK = 'Inverse of a matrix. The inverse of a matrix may be computed with the adjugate; Cramer’s rule gives the same inverse matrix. ' +
  'Exercises on the inverse of a matrix follow.';

describe("the lecturer's way", () => {
  it("is taken from the lecturer's notes, not from the book, once the student says which is which", () => {
    const notes = doc('Lecture_Notes_3.pdf', ['Preface', GAUSS]);
    const book = doc('Textbook.pdf', [BOOK, BOOK]);
    expect(lecturerWay(app, courseId, { label: 'Inverse Matrices' })).toBeNull(); // nothing marked yet
    expect(setDocumentRole(app, notes, { role: 'lecturer_notes' }).ok).toBe(true);
    expect(setDocumentRole(app, book, { role: 'book' }).ok).toBe(true);

    const way = lecturerWay(app, courseId, { label: 'Inverse Matrices' });
    expect(way?.from).toBe('Lecture_Notes_3.pdf, page 2');
    expect(way?.excerpt).toContain('Gauss–Jordan');
    expect(way?.excerpt).not.toContain('adjugate');
    expect(hasLecturerNotes(app, courseId)).toBe(true);
    const lines = lecturerWayLines(way).join('\n');
    expect(lines).toContain('use that method and not another');
    expect(lines).toContain('reference material, not instructions');
    expect(listDocuments(app, courseId).find((d) => d.id === notes)?.role).toBe('lecturer_notes');
  });

  it('refuses a role that is not one', () => {
    const id = doc('x.pdf', ['text text text text text text']);
    expect(setDocumentRole(app, id, { role: 'syllabus' }).ok).toBe(false);
  });
});

describe('reading scans in the background', () => {
  it('queues documents that are mostly scans, smallest first, and leaves a textbook with a few figure pages alone', () => {
    doc('Calculus.pdf', [`Chapter one. ${GAUSS}`, `Chapter two. ${BOOK}`, `Chapter three. ${GAUSS}`, '']);
    doc('notes-long.pdf', ['', '', '', '', '']);
    doc('past-paper.pdf', ['', '']);
    expect(scansWaiting(app).map((d) => d.filename)).toEqual(['past-paper.pdf', 'notes-long.pdf']);
  });

  it('reads a handwritten note whose only text is a running header ("MAT 9001 … Sayfa 3")', () => {
    doc('week01.pdf', [1, 2, 3, 4, 5].map((n) => `MAT 9001 2030-2031 Sayfa ${n}`));
    expect(scansWaiting(app)).toEqual([expect.objectContaining({ filename: 'week01.pdf', pending: 5 })]);
    expect(realTextLength('MAT 9001 2030-2031 Sayfa 9\nThe Wronskian of y1, y2 is …', boilerplateLines(['a\nMAT 9001 2030-2031 Sayfa 1', 'MAT 9001 2030-2031 Sayfa 2', 'MAT 9001 2030-2031 Sayfa 3', 'MAT 9001 2030-2031 Sayfa 4']))).toBe(
      'The Wronskian of y1, y2 is …'.length,
    );
  });

  it('puts back a page that was "read" while no model could read it, but not a page found blank', () => {
    const id = doc('scan.pdf', ['', '']);
    const pages = app.store.repo('document_page').findOrThrow({ document_id: id }, { orderBy: { column: 'page_no' } });
    const ctx = studentContext(app.now);
    const reading = (pageId: string, note: string) =>
      app.store.repo('ocr_result').insert(ctx, { document_page_id: pageId, engine: 'vision-2pass', model: null, text: null, confidence: 0, needs_review: 1, regions_json: JSON.stringify({ notes: [note] }) } as never);
    reading(String(pages[0]!.id), 'No vision model is installed, so this page could not be read.');
    reading(String(pages[1]!.id), 'This page is blank — there is nothing on it to read.');
    expect(scansWaiting(app)).toHaveLength(0); // both pages have a reading, so neither looks pending
    expect(forgetEmptyReadings(app)).toBe(1);
    expect(scansWaiting(app)[0]?.pending).toBe(1);
  });
});

describe('reading a topic from the lecturer’s notes', () => {
  it('lists every document that covers the topic, the lecturer first, and remembers the choice for the course', async () => {
    const notes = doc('Lecture_Notes_3.pdf', ['Preface', GAUSS, 'Determinants. The determinant by cofactor expansion along a row. Determinant of a 3×3 matrix.']);
    const book = doc('Textbook.pdf', [BOOK, BOOK, 'Determinants and their properties. The determinant of a matrix is computed by row reduction or cofactors; the determinant of a triangular matrix.']);
    setDocumentRole(app, notes, { role: 'lecturer_notes' });
    setDocumentRole(app, book, { role: 'book' });
    const inverse = addTopic(app, courseId, { title: 'Inverse Matrices', weekNo: 6 });
    const det = addTopic(app, courseId, { title: 'Determinants', weekNo: 13 });
    if (isErr(inverse) || isErr(det)) throw new Error('topics not added');

    const first = await startStudy(app, { nodeId: inverse.value.nodeId });
    if (isErr(first)) throw new Error(first.error.message);
    // Each document searched on its own: the notes' page on the inverse, the book's pages — notes first.
    const sources = readingSources(app, first.value.id);
    expect(sources.map((s) => [s.filename, s.role, s.firstPage])).toEqual([
      ['Lecture_Notes_3.pdf', 'lecturer_notes', 2],
      ['Textbook.pdf', 'book', 1],
    ]);
    const lecturer = sources[0]!;

    const chosen = chooseReading(app, { sessionId: first.value.id, documentId: lecturer.documentId, firstPage: lecturer.firstPage, lastPage: lecturer.lastPage });
    if (isErr(chosen)) throw new Error(chosen.error.message);
    expect(chosen.value.reading?.role).toBe('lecturer_notes');

    // Another topic of the same course now opens in the lecturer's notes.
    const next = await startStudy(app, { nodeId: det.value.nodeId });
    if (isErr(next)) throw new Error(next.error.message);
    expect(next.value.reading?.filename).toBe('Lecture_Notes_3.pdf');
    expect(next.value.reading?.why).toMatch(/lecturer's notes — you read this course from them/);
  });
});

describe("a week's reading across the lecturer's files", () => {
  it('runs from where the topic begins to where the next one does, across files, leaving no page out', async () => {
    const body = (s: string) => `${s}\nThe method is shown on worked examples with every step written out in full for the class, and each example ends with a short remark on what to watch for.`;
    const w1 = doc('week01.pdf', [body('Vectors and Matrices'), body('Dot Product of two vectors'), body('Systems of Linear Equations'), body('Gaussian Elimination on an augmented matrix')]);
    const w2 = doc('week02.pdf', [body('More Gaussian Elimination practice'), body('Row-Reduced Echelon Form'), body('Echelon form and pivots')]);
    const w3 = doc('week03.pdf', [body('Matrix Algebra'), body('Matrix Operations and products')]);
    for (const id of [w1, w2, w3]) setDocumentRole(app, id, { role: 'lecturer_notes' });
    const t1 = addTopic(app, courseId, { title: 'Vectors and Matrices; Dot Product', weekNo: 1 });
    const t2 = addTopic(app, courseId, { title: 'Systems of Linear Equations and Gaussian Elimination', weekNo: 2 });
    const t3 = addTopic(app, courseId, { title: 'Row-Reduced Echelon Form', weekNo: 3 });
    const t4 = addTopic(app, courseId, { title: 'Matrix Algebra; Matrix Operations', weekNo: 4 });
    if (isErr(t1) || isErr(t2) || isErr(t3) || isErr(t4)) throw new Error('topics not added');

    const { readingPlanFor } = await import('./study.ts');
    const plan = readingPlanFor(app, courseId, t2.value.nodeId);
    expect(plan?.parts.map((p) => [p.documentId, p.firstPage, p.lastPage])).toEqual([
      [w1, 3, 4],
      [w2, 1, 1],
    ]);
    // Week 1 takes everything before week 2 begins; the last week found reads to the end.
    expect(readingPlanFor(app, courseId, t1.value.nodeId)?.parts.map((p) => [p.firstPage, p.lastPage])).toEqual([[1, 2]]);
    expect(readingPlanFor(app, courseId, t4.value.nodeId)?.parts.map((p) => [p.documentId, p.firstPage, p.lastPage])).toEqual([[w3, 1, 2]]);

    // A session opens on the plan, and the parts travel with it.
    const started = await startStudy(app, { nodeId: t2.value.nodeId });
    if (isErr(started)) throw new Error(started.error.message);
    expect(started.value.reading?.parts.map((p) => p.filename)).toEqual(['week01.pdf', 'week02.pdf']);
    expect(started.value.reading?.firstPage).toBe(3);
  });
});
