/**
 * Tests for adding a course out of the university's catalogue.
 *
 * The network is stubbed by endpoint, with bodies in the exact shape the live package returns —
 * the field names kept, the values invented. Three things are held here: a code or a name finds the right row out of
 * every course at the university; adopting it brings the whole course rather than a title; and a
 * syllabus for a course the student has not added is recognised by the code on its first page,
 * without a model, and turned into that course with the document filed under it.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { makePdf } from '@atlas/ingestion';
import { AtlasApp } from './app.ts';
import { searchCatalogue, addFromCatalogue, forgetCourseIndex, listProgrammes, refreshCatalogue } from './discovery.ts';
import { intakeFile, intakeUrl, adoptAndFile, courseFromDocument } from './intake.ts';

const START = instant('2026-09-30T09:00:00.000Z');

function fixedClock(): Clock {
  return { now: () => START, timeZone: () => 'UTC', today: () => calendarDate('2026-09-30') };
}

/** `ListTumDerslerAsync`, four rows: a sample course, a namesake, and one course taught twice. */
const INDEX = JSON.stringify({
  data: [
    {
      ogrBirimKod: 2099, dersKod: 9001, dersOzelKod: 'MAT 2051', dersAdiOrjinal: 'ANALYSIS I',
      dersAdi: { tr: 'ANALİZ I', en: 'ANALYSIS I' },
      programAdi: { tr: 'Örnek Program', en: 'Sample Programme' },
      path: { tr: 'Örnek Fakülte > Örnek Program', en: '…' },
    },
    {
      ogrBirimKod: 2099, dersKod: 9003, dersOzelKod: 'MAT 3999', dersAdiOrjinal: 'NUMERICAL ANALYSIS II',
      dersAdi: { tr: 'SAYISAL ANALİZ II', en: 'NUMERICAL ANALYSIS II' },
      programAdi: { tr: 'Örnek Program', en: '…' },
      path: { tr: 'Örnek Fakülte > Örnek Program', en: '…' },
    },
    {
      ogrBirimKod: 1210, dersKod: 2, dersOzelKod: 'ATA 1001', dersAdiOrjinal: 'Atatürk İlkeleri I',
      dersAdi: { tr: 'Atatürk İlkeleri ve İnkılap Tarihi I', en: 'Principles of Ataturk I' },
      programAdi: { tr: 'Bilgisayar Mühendisliği', en: '…' },
      path: { tr: 'Mühendislik Fakültesi > Bilgisayar Mühendisliği', en: '…' },
    },
    {
      ogrBirimKod: 2099, dersKod: 2, dersOzelKod: 'ATA 1001', dersAdiOrjinal: 'Atatürk İlkeleri I',
      dersAdi: { tr: 'Atatürk İlkeleri ve İnkılap Tarihi I', en: 'Principles of Ataturk I' },
      programAdi: { tr: 'Örnek Program', en: '…' },
      path: { tr: 'Örnek Fakülte > Örnek Program', en: '…' },
    },
  ],
});

/** `GetYayimlanmisDersAsync` for MAT 2051. */
const COURSE = JSON.stringify({
  data: {
    dersKod: 9001,
    ogrBirimKod: 2099,
    dersIcerik: {
      dersBilgileri: {
        dersOzelKodu: 'MAT 2051',
        dersAdi: { tr: 'ANALİZ I', en: 'ANALYSIS I' },
        ectsKredi: 5,
        egitimDilAdi: { tr: 'İngilizce', en: 'English' },
      },
      dersKoordinatoru: { tr: 'DR. ÖĞR. ÜYESİ AYŞE KAYA DEMİR', en: '…' },
      dersIcerigi: [
        { tr: 'Gerçel Doğru', en: 'The real line: ordered fields.' },
        { tr: 'Diziler', en: 'Sequences: convergence.' },
      ],
      dersinKazanimlari: [{ tr: '…', en: 'Can state and use the completeness of the real numbers.', sira: 1 }],
      dersIcinOnerilenKaynaklar: [{ tr: '…', en: 'Example Author, Introduction to Real Analysis' }],
      degerlendirmeKriteri: { tr: 'Vize(%30)+Kısa Sınav(%20)+Final(%50)', en: 'Midterm(%30)+Quiz(%20)+Final(%50)' },
      dersinOnkosulu: null,
    },
  },
});

/** Answers by endpoint, and remembers what it was asked. */
function stubCatalogue(): { calls: string[] } {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.includes('ListTumDerslerAsync')) return new Response(INDEX, { status: 200 });
      if (url.includes('ListTumProgramlarAsync')) return new Response(PROGRAMMES, { status: 200 });
      if (url.includes('GetYayimlanmisDersAsync')) return new Response(COURSE, { status: 200 });
      return new Response('{"responseMessage":"not stubbed"}', { status: 404 });
    }),
  );
  return { calls };
}

let app: AtlasApp;

beforeEach(() => {
  forgetCourseIndex();
  const opened = AtlasApp.open({
    dbPath: ':memory:',
    skipGuard: true,
    autoBackup: false,
    clock: fixedClock(),
    registry: new ProviderRegistry(0),
  });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;
});

afterEach(() => {
  const closing = app;
  app = undefined as unknown as AtlasApp;
  closing?.close();
  vi.unstubAllGlobals();
  forgetCourseIndex();
});

/** `ListTumProgramlarAsync`, one row. */
const PROGRAMMES = JSON.stringify({
  data: [{ ogrBirimKod: 2099, programAdi: { tr: 'Örnek Program', en: 'Sample Programme' }, path: { tr: 'Örnek Fakülte > Örnek Bölüm > Örnek Program', en: '…' } }],
});

describe('the catalogue, kept and refreshed', () => {
  it('keeps the programme list, and reads everything again on "Refresh from Bologna"', async () => {
    const { calls } = stubCatalogue();
    const first = await listProgrammes(app);
    if (isErr(first)) throw new Error(first.error.message);
    expect(first.value.cached).toBe(false);
    const second = await listProgrammes(app);
    expect(second.ok && second.value.cached).toBe(true);
    const programmeCalls = () => calls.filter((c) => c.includes('ListTumProgramlarAsync')).length;
    expect(programmeCalls()).toBe(1);

    const refreshed = await refreshCatalogue(app);
    if (isErr(refreshed)) throw new Error(refreshed.error.message);
    expect(programmeCalls()).toBe(2);
    expect(calls.some((c) => c.includes('ListTumDerslerAsync'))).toBe(true);
    expect(refreshed.value.courses).toBeGreaterThan(0);
  });
});

describe('finding a course', () => {
  it('finds a course by its code, however it was typed', async () => {
    stubCatalogue();
    const found = await searchCatalogue(app, { query: 'mat2051' });
    if (isErr(found)) throw new Error(found.error.message);
    expect(found.value.map((h) => h.code)).toEqual(['MAT 2051']);
    expect(found.value[0]?.alreadyAdded).toBe(false);
  });

  it('finds a course by a word of its name, typed without Turkish letters', async () => {
    stubCatalogue();
    const found = await searchCatalogue(app, { query: 'analiz' });
    if (isErr(found)) throw new Error(found.error.message);
    expect(found.value.map((h) => h.code)).toEqual(['MAT 2051', 'MAT 3999']);
  });

  it('downloads the index once, not once per search', async () => {
    const { calls } = stubCatalogue();
    await searchCatalogue(app, { query: 'analiz' });
    await searchCatalogue(app, { query: 'MAT 3999' });
    await searchCatalogue(app, { query: 'ATA 1001' });
    expect(calls.filter((c) => c.includes('ListTumDerslerAsync'))).toHaveLength(1);
  });

  it('ranks the student’s own programme first once it is known', async () => {
    stubCatalogue();
    // Programme 2099 has been read before — that is what ranks it first.
    app.store.db.run(
      `INSERT INTO source (id, kind, uri, domain, title, created_at, updated_at, version)
       VALUES ('s1', 'discovery', 'https://derskatalogu.deu.edu.tr/program?code=MjA5OQ&lang=tr',
               'derskatalogu.deu.edu.tr', 'Matematik', ?, ?, 1)`,
      [START, START],
    );
    const found = await searchCatalogue(app, { query: 'ATA 1001' });
    if (isErr(found)) throw new Error(found.error.message);
    expect(found.value[0]?.ogrBirimKod).toBe(2099);
  });

  it('asks only the catalogue host', async () => {
    const { calls } = stubCatalogue();
    await searchCatalogue(app, { query: 'analiz' });
    for (const url of calls) expect(new URL(url).hostname).toBe('derskatalogu.deu.edu.tr');
  });
});

describe('adding it', () => {
  it('brings the whole course, not a title', async () => {
    stubCatalogue();
    const added = await addFromCatalogue(app, { ogrBirimKod: 2099, dersKod: 9001 });
    if (isErr(added)) throw new Error(added.error.message);

    const row = added.value.adopted[0];
    expect(row?.code).toBe('MAT 2051');
    expect(row?.topics).toBe(2);
    expect(row?.outcomes).toBe(1);
    expect(row?.assessments).toBe(3);

    const course = app.store.db.get<Record<string, unknown>>(
      "SELECT title, ects, instructor FROM course WHERE code = 'MAT 2051'",
    );
    expect(course).toMatchObject({ title: 'ANALİZ I', ects: 5 });
    expect(String(course?.instructor)).toContain('AYŞE');

    // A midterm is a midterm — this was recorded as a quiz before the English names were known.
    const kinds = app.store.db.all<{ title: string; kind: string }>(
      'SELECT title, kind FROM assessment ORDER BY weight_pct DESC',
    );
    expect(kinds.map((k) => k.kind)).toEqual(['final', 'midterm', 'quiz']);

    // Every week is a node in the graph, or nothing can be studied, measured or asked about it.
    const orphans = app.store.db.get<{ n: number }>(
      'SELECT COUNT(*) AS n FROM syllabus_topic t WHERE NOT EXISTS (SELECT 1 FROM node_topic_link l WHERE l.topic_id = t.id)',
    );
    expect(orphans?.n).toBe(0);
  });

  it('marks it added in the next search, and adding it twice does not duplicate it', async () => {
    stubCatalogue();
    await addFromCatalogue(app, { ogrBirimKod: 2099, dersKod: 9001 });
    await addFromCatalogue(app, { ogrBirimKod: 2099, dersKod: 9001 });

    const count = app.store.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM course WHERE code = 'MAT 2051'");
    expect(count?.n).toBe(1);

    const found = await searchCatalogue(app, { query: 'MAT 2051' });
    if (isErr(found)) throw new Error(found.error.message);
    expect(found.value[0]?.alreadyAdded).toBe(true);
  });

  it('records the course page as the source, approved by the student', async () => {
    stubCatalogue();
    await addFromCatalogue(app, { ogrBirimKod: 2099, dersKod: 9001 });
    const source = app.store.db.get<{ uri: string; state: string }>(
      `SELECT s.uri, a.state FROM source s JOIN source_approval a ON a.source_id = s.id`,
    );
    expect(source?.uri).toBe('https://derskatalogu.deu.edu.tr/ders?code=MjA5OS05MDAx&lang=tr');
    expect(source?.state).toBe('approved');
  });

  it('refuses ids that are not numbers the catalogue could have issued', async () => {
    const bad = await addFromCatalogue(app, { ogrBirimKod: -1, dersKod: 'x' });
    expect(bad.ok).toBe(false);
  });
});

describe('a link to one course', () => {
  it('offers that course to confirm, rather than creating it', async () => {
    stubCatalogue();
    const result = await intakeUrl(app, { url: 'https://derskatalogu.deu.edu.tr/ders?code=MjA5OS05MDAx&lang=tr' });
    if (isErr(result)) throw new Error(result.error.message);

    expect(result.value.state).toBe('catalogue');
    expect(result.value.programme?.courses).toHaveLength(1);
    expect(result.value.programme?.courses[0]).toMatchObject({ code: 'MAT 2051', ogrBirimKod: 2099, dersKod: 9001 });

    const courses = app.store.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM course');
    expect(courses?.n).toBe(0);
  });
});

describe('a syllabus for a course that is not in ATLAS yet', () => {
  const syllabus = (): Uint8Array =>
    makePdf([
      'DOKUZ EYLÜL ÜNİVERSİTESİ ÖRNEK FAKÜLTE. Ders izlencesi: MAT 2051 Analiz I. Haftalık plan, ' +
        'değerlendirme ve kaynaklar aşağıdadır. Vize yüzde otuz, final yüzde elli.',
    ]);

  it('recognises the course by the code on its page, without a model', async () => {
    stubCatalogue();
    const result = await intakeFile(app, { data: syllabus(), filename: 'mat2051-izlence.pdf' });
    if (isErr(result)) throw new Error(result.error.message);

    expect(result.value.state).not.toBe('filed');
    expect(result.value.catalogueMatches.map((m) => m.code)).toEqual(['MAT 2051']);
    expect(result.value.reason).toContain('MAT 2051');
  });

  it('adds that course and files the document under it, in one step', async () => {
    stubCatalogue();
    const stored = await intakeFile(app, { data: syllabus(), filename: 'mat2051-izlence.pdf' });
    if (isErr(stored)) throw new Error(stored.error.message);

    const filed = await adoptAndFile(app, {
      documentId: stored.value.documentId,
      ogrBirimKod: 2099,
      dersKod: 9001,
    });
    if (isErr(filed)) throw new Error(filed.error.message);

    expect(filed.value.state).toBe('filed');
    expect(filed.value.courseTitle).toBe('ANALİZ I');

    const document = app.store.db.get<{ course_id: string }>('SELECT course_id FROM document');
    const course = app.store.db.get<{ id: string }>("SELECT id FROM course WHERE code = 'MAT 2051'");
    expect(document?.course_id).toBe(course?.id);
  });

  it('offers nothing, rather than failing, when the catalogue cannot be reached', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 503 })));
    const result = await intakeFile(app, { data: syllabus(), filename: 'mat2051-izlence.pdf' });
    if (isErr(result)) throw new Error(result.error.message);
    expect(result.value.catalogueMatches).toEqual([]);
    expect(result.value.documentId).not.toBeNull();
  });

  it('says plainly that making a course out of it needs a model, when there is none', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 503 })));
    const stored = await intakeFile(app, {
      data: makePdf(['Summer school in topology, taught by visiting faculty over four intense weeks.']),
      filename: 'summer-school.pdf',
    });
    if (isErr(stored)) throw new Error(stored.error.message);

    const made = await courseFromDocument(app, { documentId: stored.value.documentId });
    expect(made.ok).toBe(false);
    if (made.ok) return;
    expect(made.error.message).toContain('by hand');
  });
});
