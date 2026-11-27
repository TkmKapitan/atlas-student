/**
 * Intake's routing decision, and the one case that used to lie about itself.
 *
 * A scanned page or a photo has no text until OCR has read it, so routing on it always scores
 * zero against every course — and reporting that as "nothing in it names a course" reads as an
 * analysis failure when the real story is "nothing has been read yet". These tests hold that
 * distinction: a document with genuine, unreadable prose gets the honest "nothing matched"
 * verdict, and a document that is a picture gets told to go and be read first — and once it has
 * been, asking again produces a real answer instead of the stale one.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { isErr, instant, calendarDate, type Clock, type IsoInstant } from '@atlas/contracts';
import { systemContext } from '@atlas/store';
import { ProviderRegistry } from '@atlas/ai';
import { makeImagePdf, makePdf, textLikePage } from '@atlas/ingestion';
import { AtlasApp } from './app.ts';
import { ensureProfile, createInstitution, createTerm, createCourse } from './setup.ts';
import { intakeFile, intakeUrl, rerouteIntake } from './intake.ts';
import { listDocuments, removeDocument } from './documents.ts';

const START = instant('2026-10-20T09:00:00.000Z');

function fixedClock(at: IsoInstant): Clock {
  return {
    now: () => at,
    timeZone: () => 'UTC',
    today: () => calendarDate(at.slice(0, 10)),
  };
}

let app: AtlasApp;
let courseId: string;

beforeEach(() => {
  const opened = AtlasApp.open({
    dbPath: ':memory:',
    skipGuard: true,
    autoBackup: false,
    clock: fixedClock(START),
    // No provider: intake's routing decision is deterministic and must not need one.
    registry: new ProviderRegistry(0),
  });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;

  ensureProfile(app, {
    displayName: 'Test Student',
    timeZone: 'UTC',
    dailyCapacityMin: 240,
    prepMinutes: 45,
    bufferMinutes: 10,
  });
  const inst = createInstitution(app, { name: 'Test University' });
  if (isErr(inst)) throw new Error(inst.error.message);
  const term = createTerm(app, inst.value, {
    name: 'Fall 2026',
    kind: 'fall',
    startsOn: calendarDate('2026-09-21'),
    endsOn: calendarDate('2027-01-15'),
    week1StartsOn: calendarDate('2026-09-21'),
  });
  if (isErr(term)) throw new Error(term.error.message);
  const course = createCourse(app, term.value, {
    title: 'Introduction to Analysis',
    code: 'MAT 1001',
    priorityWeight: 1,
  });
  if (isErr(course)) throw new Error(course.error.message);
  courseId = course.value;
});

afterEach(() => {
  app?.close();
});

describe('a document with real, unmatching text', () => {
  it('says nothing matched, not that nothing could be read', async () => {
    const result = await intakeFile(app, {
      data: makePdf(['A page about the history of the Ottoman postal service, in some detail.']),
      filename: 'unrelated.pdf',
    });
    if (isErr(result)) throw new Error(result.error.message);

    expect(result.value.state).toBe('stored');
    expect(result.value.reason).not.toContain('scan');
    expect(result.value.reason).toContain('Nothing in it names');
  });
});

describe('a scan or a photo, with nothing to search yet', () => {
  it('says so, rather than reporting a routing failure', async () => {
    const result = await intakeFile(app, {
      data: makeImagePdf([textLikePage()]),
      filename: 'photographed-schedule.pdf',
    });
    if (isErr(result)) throw new Error(result.error.message);

    expect(result.value.state).toBe('needs_ocr');
    expect(result.value.reason).toContain('scan');
    expect(result.value.reason).toContain('Read it');
    // Nothing was ranked against — there was nothing to rank.
    expect(result.value.candidates).toHaveLength(0);
  });

  it('answers for real once the pages have actually been read', async () => {
    const result = await intakeFile(app, {
      data: makeImagePdf([textLikePage()]),
      filename: 'photographed-schedule.pdf',
    });
    if (isErr(result)) throw new Error(result.error.message);
    expect(result.value.state).toBe('needs_ocr');

    // Standing in for a finished OCR pass: the course's own code, now on the page as real text.
    const ctx = systemContext(app.now);
    const page = app.store
      .repo('document_page')
      .findOne({ document_id: result.value.documentId, page_no: 1 });
    if (!page) throw new Error('fixture page missing');
    app.store.repo('document_page').update(ctx, String(page.id), {
      text_layer: 'Schedule for MAT 1001, Monday 10:00.',
    } as never);
    app.store.repo('document_chunk').insert(ctx, {
      document_id: result.value.documentId,
      page_no: 1,
      ord: 0,
      text: 'Schedule for MAT 1001, Monday 10:00.',
    } as never);

    const rerouted = await rerouteIntake(app, result.value.documentId!);
    if (isErr(rerouted)) throw new Error(rerouted.error.message);

    expect(rerouted.value.state).toBe('filed');
    expect(rerouted.value.courseId).toBe(courseId);
  });

  it('asking again before it has been read says so again, not "nothing matched"', async () => {
    const result = await intakeFile(app, {
      data: makeImagePdf([textLikePage()]),
      filename: 'photographed-schedule.pdf',
    });
    if (isErr(result)) throw new Error(result.error.message);

    const rerouted = await rerouteIntake(app, result.value.documentId!);
    if (isErr(rerouted)) throw new Error(rerouted.error.message);

    expect(rerouted.value.state).toBe('needs_ocr');
  });
});

/**
 * Pasting the address of a programme in the university's course catalogue.
 *
 * The behaviour this replaces was correct and useless: the catalogue is an Angular application, so
 * fetching a programme page downloaded the same sixty-nine kilobytes of bootstrap HTML whatever
 * programme it addressed, stored it, found no course named in it, and said so. The address is now
 * recognised before anything is fetched, and answered with the programme's own courses.
 */
describe('an address that is a programme, not a document', () => {
  /** What `GetYayimlanmisProgramAsync` answers, trimmed to two courses. */
  const PROGRAMME = JSON.stringify({
    data: {
      ogrBirimKod: 2099,
      programIcerik: {
        programAdi: { tr: 'Örnek Program', en: 'Sample Programme' },
        ogretimPlani: [
          {
            baslik: { tr: '7. Yarıyıl', en: '7. Semester' },
            dersler: [
              {
                dersAdi: { tr: 'ANALİZ I', en: 'ANALYSIS I' },
                dersOzelKodu: 'MAT 2051',
                dersId: { ogrBirimKod: 2099, dersKod: 9001 },
                dersTuru: { tr: 'Zorunlu', en: 'Required Course' },
                teo: 2, uyg: 2, lab: 0, ects: 5,
              },
              {
                // Already in ATLAS, from the fixture course above.
                dersAdi: { tr: 'Introduction to Analysis', en: 'Introduction to Analysis' },
                dersOzelKodu: 'MAT 1001',
                dersId: { ogrBirimKod: 2099, dersKod: 9004 },
                dersTuru: { tr: 'Zorunlu', en: 'Required Course' },
                teo: 3, uyg: 0, lab: 0, ects: 5,
              },
            ],
          },
        ],
      },
    },
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reads the programme instead of saving the page', async () => {
    const seen: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        seen.push(String(input));
        return new Response(PROGRAMME, { status: 200 });
      }),
    );

    const result = await intakeUrl(app, { url: 'https://derskatalogu.deu.edu.tr/program?code=MjA5OQ&lang=tr' });
    if (isErr(result)) throw new Error(result.error.message);

    expect(result.value.state).toBe('catalogue');
    expect(result.value.documentId).toBeNull();
    expect(result.value.programme?.programmeName).toBe('Örnek Program');
    expect(result.value.programme?.courses.map((c) => c.code)).toEqual(['MAT 2051', 'MAT 1001']);

    // The API endpoint was called, not the page the student pasted.
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain('GetYayimlanmisProgramAsync');

    // And nothing was stored: there is no document to store.
    const documents = app.store.db.get<{ n: number }>(
      'SELECT COUNT(*) AS n FROM document WHERE deleted_at IS NULL',
    );
    expect(documents?.n).toBe(0);
  });

  it('carries the pair of numbers that fetches each course, and marks what is already here', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(PROGRAMME, { status: 200 })));

    const result = await intakeUrl(app, { url: 'https://derskatalogu.deu.edu.tr/program?code=MjA5OQ' });
    if (isErr(result)) throw new Error(result.error.message);

    const analysis = result.value.programme?.courses.find((c) => c.code === 'MAT 2051');
    expect(analysis?.ogrBirimKod).toBe(2099);
    expect(analysis?.dersKod).toBe(9001);
    expect(analysis?.alreadyAdded).toBe(false);

    // MAT 1001 is the fixture course, so the list says so rather than offering a duplicate.
    expect(result.value.programme?.courses.find((c) => c.code === 'MAT 1001')?.alreadyAdded).toBe(true);
  });

  it('creates nothing until the student ticks something', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(PROGRAMME, { status: 200 })));
    await intakeUrl(app, { url: 'https://derskatalogu.deu.edu.tr/program?code=MjA5OQ' });

    // One course, the fixture — reading a programme did not adopt its hundred.
    const courses = app.store.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM course WHERE deleted_at IS NULL');
    expect(courses?.n).toBe(1);

    // But the reading itself is on the record, unapproved, exactly as §16 asks.
    const approval = app.store.db.get<{ state: string }>(
      `SELECT a.state FROM source_approval a
         JOIN source s ON s.id = a.source_id
        WHERE s.domain = 'derskatalogu.deu.edu.tr'`,
    );
    expect(approval?.state).toBe('discovered');
  });

  it('treats an ordinary address on that host as an ordinary document', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('<html><body>A page about nothing in particular.</body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      })),
    );

    // `/ders` is one course, not a programme; it must not be mistaken for a term's worth of them.
    const result = await intakeUrl(app, { url: 'https://derskatalogu.deu.edu.tr/ders?code=MjA5OQ' });
    if (isErr(result)) throw new Error(result.error.message);
    expect(result.value.state).not.toBe('catalogue');
    expect(result.value.documentId).not.toBeNull();
  });
});

describe('taking a document back out', () => {
  it('removes it from the library, and says so the second time rather than pretending', async () => {
    const stored = await intakeFile(app, {
      data: makePdf(['A page about the history of the Ottoman postal service, in some detail.']),
      filename: 'unrelated.pdf',
    });
    if (isErr(stored)) throw new Error(stored.error.message);
    const id = stored.value.documentId!;

    expect(listDocuments(app).map((d) => d.id)).toContain(id);
    expect(removeDocument(app, id).ok).toBe(true);
    expect(listDocuments(app).map((d) => d.id)).not.toContain(id);

    const again = removeDocument(app, id);
    expect(again.ok).toBe(false);
    if (again.ok) return;
    expect(again.error.kind).toBe('not_found');
  });
});
