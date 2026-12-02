/**
 * Tests for reading the live Bologna package.
 *
 * Every fixture is modelled on what `derskatalogu.deu.edu.tr` returns, filled in for an invented
 * programme (2099, Örnek Program). That matters here more than usual, because the shapes
 * are somebody else's and have three properties nobody would have invented: the envelope is
 * `{ data: … }` with a leading `\r\n`, every human-readable field is a `{ tr, en }` pair, and the
 * field named "prerequisite" is a list of *programmes*, each of which usually lists no courses at
 * all.
 */

import { describe, it, expect } from 'vitest';
import {
  BOLOGNA_HOST,
  courseCodesIn,
  courseRefFromUrl,
  courseUrl,
  normaliseCourseCode,
  parseCourse,
  parseCourseIndex,
  parseProgramme,
  parseProgrammeList,
  parseWeights,
  programmeIdFromUrl,
  programmeUrl,
  searchCourseIndex,
} from './bologna.ts';

/** Trimmed to three semesters and the elective pool, keeping the exact field names. */
const PROGRAMME = JSON.stringify({
  data: {
    id: 1,
    ogrBirimKod: 2099,
    yayimlamaTarih: '2030-01-01T00:00:00.000000+03:00',
    programIcerik: {
      programAdi: { tr: 'Örnek Program', en: 'Sample Programme' },
      ogretimPlani: [
        {
          baslik: { tr: '1. Yarıyıl', en: '1. Semester' },
          dersler: [
            {
              siraNo: 1,
              dersAdiOrjinal: 'Atatürk İlkeleri ve İnkılap Tarihi I',
              dersAdi: { tr: 'Atatürk İlkeleri ve İnkılap Tarihi I', en: 'Principles of Ataturk I' },
              dersOzelKodu: 'ATA 1001',
              dersId: { ogrBirimKod: 131, dersKod: 2 },
              dersTuru: { tr: 'Ortak Zorunlu', en: 'Shared Required' },
              teo: 2, uyg: 0, lab: 0, yerelKredi: 2, ects: 2,
              egitimDili: { tr: 'Türkçe', en: 'Turkish' },
            },
          ],
        },
        {
          baslik: { tr: '7. Yarıyıl', en: '7. Semester' },
          dersler: [
            {
              siraNo: 4,
              dersAdiOrjinal: 'ANALYSIS I',
              dersAdi: { tr: 'ANALİZ I', en: 'ANALYSIS I' },
              dersOzelKodu: 'MAT 2051',
              dersId: { ogrBirimKod: 2099, dersKod: 9001 },
              dersTuru: { tr: 'Zorunlu', en: 'Required Course' },
              teo: 2, uyg: 2, lab: 0, yerelKredi: 3, ects: 5,
              egitimDili: { tr: 'İngilizce', en: 'English' },
            },
          ],
        },
        {
          baslik: { tr: '8. Yarıyıl', en: '8. Semester' },
          dersler: [],
          secmeliDersler: [
            {
              siraNo: 1,
              dersAdiOrjinal: 'Mathematical Modelling Workshop',
              dersAdi: { tr: 'MATEMATİKSEL MODELLEME ATÖLYESİ', en: 'Mathematical Modelling Workshop' },
              dersOzelKodu: 'CSC 3999',
              dersId: { ogrBirimKod: 2099, dersKod: 9002 },
              dersTuru: { tr: 'Seçmeli', en: 'Elective Course' },
              teo: 2, uyg: 2, lab: 0, yerelKredi: 3, ects: 6,
              egitimDili: { tr: 'İngilizce', en: 'English' },
            },
          ],
        },
        {
          baslik: { tr: 'Fakulte Seçmeli', en: 'Faculty Elective' },
          secmeliDersler: [
            {
              // The same course again, in a second pool. One card, not two.
              dersAdi: { tr: 'MATEMATİKSEL MODELLEME ATÖLYESİ', en: 'Mathematical Modelling Workshop' },
              dersOzelKodu: 'CSC 3999',
              dersId: { ogrBirimKod: 2099, dersKod: 9002 },
              dersTuru: { tr: 'Seçmeli', en: 'Elective Course' },
              teo: 2, uyg: 2, lab: 0, ects: 6,
            },
          ],
        },
      ],
    },
  },
});

/** MAT 2051, ANALİZ I — the sample course these tests are built on. */
const COURSE = JSON.stringify({
  data: {
    id: 2,
    dersKod: 9001,
    ogrBirimKod: 2099,
    dersIcerik: {
      dersBilgileri: {
        dersOzelKodu: 'MAT 2051',
        dersAdi: { tr: 'ANALİZ I', en: 'ANALYSIS I' },
        dersTuru: 'Zorunlu',
        teoKredi: 2, uygKredi: 2, labKredi: 0, yerelKredi: 3, ectsKredi: 5,
        egitimDilAdi: { tr: 'İngilizce', en: 'English' },
      },
      dersKoordinatoru: { tr: 'DR. ÖĞR. ÜYESİ AYŞE KAYA  DEMİR', en: 'ASSISTANT PROFESSOR AYŞE KAYA  DEMİR' },
      dersinAmaci: {
        tr: 'Örnek bir dersin amacı…',
        en: 'A sample course that builds its subject carefully, rigorously and from first principles.',
      },
      dersIcerigi: [
        {
          tr: 'Reel sayılar ve tamlık.  ',
          en: 'Real numbers and completeness.',
        },
        {
          tr: 'Diziler ve tıkız kümeler.  ',
          en: 'Sequences and compact sets: the Heine-Borel theorem.',
        },
        {
          tr: 'Sürekli fonksiyonlar.  ',
          en: 'Continuous functions and uniform continuity.',
        },
      ],
      dersinKazanimlari: [
        {
          tr: "Örnek bir kazanım.",
          en: 'Can state and use the completeness of the real numbers.',
          sira: 1,
        },
      ],
      dersIcinOnerilenKaynaklar: [
        { tr: 'Örnek Yazar, Introduction to Real Analysis, 2. baskı', en: 'Example Author, Introduction to Real Analysis, 2nd ed., 2030' },
      ],
      degerlendirmeKriteri: {
        tr: 'Vize(%30)+Kısa Sınav(%20)+Final(%50)',
        en: 'Midterm(%30)+Quiz(%20)+Final(%50)',
      },
      dersinOnkosulu: [
        // The usual case: a programme that lists the course, and no prerequisite courses at all.
        { ogrBirimKod: 3001, programAdi: { tr: 'Başka Örnek Program', en: 'Another Sample Programme' }, dersler: null },
        {
          ogrBirimKod: 2099,
          programAdi: { tr: 'Örnek Program', en: 'Sample Programme' },
          dersler: [{ dersOzelKodu: 'MAT 1011', dersAdi: { tr: 'CALCULUS I', en: 'CALCULUS I' } }],
        },
      ],
    },
  },
});

const PROGRAMME_LIST = JSON.stringify({
  data: [
    {
      ogrBirimKod: 2099,
      programAdi: { tr: 'Örnek Program', en: 'Sample Programme' },
      path: { tr: 'Örnek Fakülte > Örnek Bölüm > Örnek Program', en: 'Sample Faculty > …' },
      pathKod: '1 > 2 > 2099',
    },
    {
      ogrBirimKod: 9749,
      programAdi: { tr: 'Cerrahi Hastalıkları Hemşireliği Tezsiz Yüksek Lisans (İ.Ö)', en: 'Surgical Nursing' },
      path: { tr: 'Sağlık Bilimleri Enstitüsü > Hemşirelik Anabilim Dalı > …', en: '…' },
    },
  ],
});

describe('recognising a catalogue address', () => {
  it('reads the programme id out of the link a student would paste', () => {
    // MjA5OQ is base64 of 2099 — decoration, not a secret.
    expect(programmeIdFromUrl('https://derskatalogu.deu.edu.tr/program?code=MjA5OQ&lang=tr')).toBe(2099);
  });

  it('accepts the id typed plainly', () => {
    expect(programmeIdFromUrl('https://derskatalogu.deu.edu.tr/program?code=2099')).toBe(2099);
  });

  it('is not a catalogue link, and says so by returning nothing', () => {
    for (const url of [
      'https://derskatalogu.deu.edu.tr/ders?code=MjA5OQ',
      'https://example.org/program?code=MjA5OQ',
      'https://derskatalogu.deu.edu.tr.evil.test/program?code=MjA5OQ',
      'https://derskatalogu.deu.edu.tr/program',
      'https://derskatalogu.deu.edu.tr/program?code=bm90LWEtbnVtYmVy',
      'not a url at all',
      '',
    ]) {
      expect(programmeIdFromUrl(url)).toBeNull();
    }
  });

  it('builds the address back, so a source can cite where it read', () => {
    expect(programmeUrl(2099)).toBe(`https://${BOLOGNA_HOST}/program?code=MjA5OQ&lang=tr`);
    expect(programmeIdFromUrl(programmeUrl(2099))).toBe(2099);
  });
});

describe('a programme', () => {
  const plan = parseProgramme(PROGRAMME);

  it('flattens the semesters into the list a student chooses from', () => {
    expect(plan?.id).toBe(2099);
    expect(plan?.name).toBe('Örnek Program');
    expect(plan?.courses.map((c) => c.code)).toEqual(['ATA 1001', 'MAT 2051', 'CSC 3999']);
  });

  it('keeps the two numbers that fetch a course, since there is no link any more', () => {
    const analysis = plan?.courses.find((c) => c.code === 'MAT 2051');
    expect(analysis?.ogrBirimKod).toBe(2099);
    expect(analysis?.dersKod).toBe(9001);
    expect(analysis?.href).toBeNull();
  });

  it('does not list the same course twice because it sits in two elective pools', () => {
    expect(plan?.courses.filter((c) => c.code === 'CSC 3999')).toHaveLength(1);
  });

  it('reads odd semesters as autumn and even ones as spring', () => {
    expect(plan?.courses.find((c) => c.code === 'ATA 1001')?.semester).toBe('fall');
    expect(plan?.courses.find((c) => c.code === 'MAT 2051')?.semester).toBe('fall');
    expect(plan?.courses.find((c) => c.code === 'CSC 3999')?.semester).toBe('spring');
  });

  it('separates compulsory from elective', () => {
    expect(plan?.courses.find((c) => c.code === 'MAT 2051')?.compulsory).toBe(true);
    expect(plan?.courses.find((c) => c.code === 'CSC 3999')?.compulsory).toBe(false);
    // "Ortak Zorunlu" is still compulsory.
    expect(plan?.courses.find((c) => c.code === 'ATA 1001')?.compulsory).toBe(true);
  });

  it('names the course the way a Turkish transcript does', () => {
    expect(plan?.courses.find((c) => c.code === 'MAT 2051')?.name).toBe('ANALİZ I');
  });

  it('returns nothing for a body that is not a programme', () => {
    expect(parseProgramme('{"responseMessage":"ogrBirimKod, parametre/parametreleri eksik."}')).toBeNull();
    expect(parseProgramme('not json')).toBeNull();
    expect(parseProgramme('')).toBeNull();
  });
});

describe('a course', () => {
  const detail = parseCourse(COURSE);

  it('brings the weekly topics, numbered by their position', () => {
    expect(detail?.weeks).toHaveLength(3);
    expect(detail?.weeks[2]).toEqual({
      weekNo: 3,
      title: 'Continuous functions and uniform continuity.',
    });
  });

  it('takes the English topic text, because that is what material is indexed in', () => {
    expect(detail?.weeks[1]?.title).toContain('Heine-Borel theorem');
    expect(detail?.weeks[1]?.title).not.toContain('Tıkızlık');
  });

  it('brings everything the HTML catalogue silently dropped', () => {
    // The whole reason for this reader: adopting this course out of the old archive produced
    // fourteen topics and nothing else.
    expect(detail?.outcomes).toHaveLength(1);
    expect(detail?.resources[0]).toContain('Example Author');
    expect(detail?.coordinator).toContain('AYŞE');
    expect(detail?.ects).toBe(5);
    expect(detail?.objective).toContain('rigorously');
  });

  it('reads the exam weights out of the worked-out scheme', () => {
    expect(detail?.assessments).toEqual([
      { code: 'Final', name: 'Final', weightPct: 50 },
      { code: 'Midterm', name: 'Midterm', weightPct: 30 },
      { code: 'Quiz', name: 'Quiz', weightPct: 20 },
    ]);
    expect(detail?.unparsedGrading).toEqual([]);
  });

  it('collects prerequisites across programmes and ignores the ones that name none', () => {
    expect(detail?.prerequisites).toEqual(['MAT 1011']);
  });

  it('cuts a hostile page\'s lists before anything is written from them', () => {
    const payload = JSON.parse(COURSE) as { data: { dersIcerik: { dersIcerigi: unknown[] } } };
    const week = payload.data.dersIcerik.dersIcerigi[0];
    payload.data.dersIcerik.dersIcerigi = Array.from({ length: 5000 }, () => week);
    expect(parseCourse(JSON.stringify(payload))?.weeks.length).toBe(200);
  });

  it('returns nothing rather than a blank course for an error body', () => {
    expect(parseCourse('{"responseMessage":"eksik"}')).toBeNull();
  });
});

describe('the grading scheme', () => {
  it('reports a scheme that does not add up rather than publishing half of one', () => {
    const half = parseWeights('Midterm(%30)+Final(%40)');
    expect(half.assessments).toEqual([]);
    expect(half.unparsed.join(' ')).toContain('Midterm');
  });

  it('keeps a term it could not read, instead of dropping it silently', () => {
    const odd = parseWeights('Midterm(%50)+Katılım+Final(%50)');
    // The two it understood add to 100, so they stand; the one it did not is named.
    expect(odd.assessments.map((a) => a.weightPct)).toEqual([50, 50]);
    expect(odd.unparsed).toEqual(['Katılım']);
  });

  it('reads the other ways a department writes the same scheme', () => {
    expect(parseWeights('%30 (Midterm), %20 (Quiz), %50 (Final)').assessments.map((a) => [a.name, a.weightPct])).toEqual([
      ['Final', 50],
      ['Midterm', 30],
      ['Quiz', 20],
    ]);
    expect(parseWeights('Midterm %40; Final %60').assessments.map((a) => a.weightPct)).toEqual([60, 40]);
    expect(parseWeights('Ödev(%12,5)+Vize(%37,5)+Final(%50)').assessments.map((a) => a.weightPct)).toEqual([50, 37.5, 12.5]);
  });

  it('keeps exams that are named without weights, and nothing that is not an exam', () => {
    const named = parseWeights('Midterm, Quiz, Final');
    expect(named.assessments.map((a) => [a.name, a.weightPct])).toEqual([
      ['Midterm', null],
      ['Quiz', null],
      ['Final', null],
    ]);
    expect(parseWeights('Written exams')).toEqual({ assessments: [], unparsed: ['Written exams'] });
    // Prose about grading is not a list of exams, whatever words it uses.
    expect(
      parseWeights("The weighted average of the student's midterm and final grades will be taken, and the letter grade given").assessments,
    ).toEqual([]);
  });

  it('survives a course with no scheme at all', () => {
    expect(parseWeights('')).toEqual({ assessments: [], unparsed: [] });
  });
});

describe('the list of programmes', () => {
  it('reads every programme with the path that tells two of the same name apart', () => {
    const list = parseProgrammeList(PROGRAMME_LIST);
    expect(list).toHaveLength(2);
    expect(list[0]).toEqual({
      id: 2099,
      name: 'Örnek Program',
      path: 'Örnek Fakülte > Örnek Bölüm > Örnek Program',
    });
  });

  it('returns an empty list rather than throwing on a broken body', () => {
    expect(parseProgrammeList('nonsense')).toEqual([]);
    expect(parseProgrammeList('{"data":null}')).toEqual([]);
  });

  it('keeps every programme of a whole university, not the first two hundred', () => {
    const rows = Array.from({ length: 750 }, (_, i) => ({ ogrBirimKod: 1000 + i, programAdi: `Program ${i}`, path: null }));
    expect(parseProgrammeList(JSON.stringify({ data: rows }))).toHaveLength(750);
  });
});

describe('a link to one course', () => {
  it('reads the programme and course out of the link the site builds', () => {
    // `MjA5OS05MDAx` is URL-safe base64 of "2099-9001": Örnek Program, ANALİZ I.
    expect(courseRefFromUrl('https://derskatalogu.deu.edu.tr/ders?code=MjA5OS05MDAx&lang=tr')).toEqual({
      ogrBirimKod: 2099,
      dersKod: 9001,
    });
  });

  it('builds the same link back', () => {
    const url = courseUrl(2099, 9001);
    expect(url).toBe(`https://${BOLOGNA_HOST}/ders?code=MjA5OS05MDAx&lang=tr`);
    expect(courseRefFromUrl(url)).toEqual({ ogrBirimKod: 2099, dersKod: 9001 });
  });

  it('does not mistake a programme link, or anything else, for a course', () => {
    for (const url of [
      'https://derskatalogu.deu.edu.tr/program?code=MjA5OQ',
      'https://evil.test/ders?code=MjA5OS05MDAx',
      'https://derskatalogu.deu.edu.tr/ders?code=MjA5OQ',
      'https://derskatalogu.deu.edu.tr/ders',
      'nonsense',
    ]) {
      expect(courseRefFromUrl(url)).toBeNull();
    }
  });
});

/** Four rows of `ListTumDerslerAsync`, in its exact shape — including the same course twice. */
const INDEX = JSON.stringify({
  data: [
    {
      ogrBirimKod: 2099, dersKod: 9001, dersOzelKod: 'MAT 2051', dersAdiOrjinal: 'ANALYSIS I',
      dersAdi: { tr: 'ANALİZ I', en: 'ANALYSIS I' },
      programAdi: { tr: 'Örnek Program', en: 'Sample Programme' },
      path: { tr: 'Örnek Fakülte > Örnek Program', en: 'Sample Faculty > Sample Programme' },
    },
    {
      ogrBirimKod: 2099, dersKod: 9003, dersOzelKod: 'MAT 3999', dersAdiOrjinal: 'NUMERICAL ANALYSIS II',
      dersAdi: { tr: 'SAYISAL ANALİZ II', en: 'NUMERICAL ANALYSIS II' },
      programAdi: { tr: 'Örnek Program', en: 'Sample Programme' },
      path: { tr: 'Örnek Fakülte > Örnek Program', en: '…' },
    },
    {
      ogrBirimKod: 1210, dersKod: 2, dersOzelKod: 'ATA 1001', dersAdiOrjinal: 'Atatürk İlkeleri ve İnkılap Tarihi I',
      dersAdi: { tr: 'Atatürk İlkeleri ve İnkılap Tarihi I', en: 'Principles of Ataturk I' },
      programAdi: { tr: 'Bilgisayar Mühendisliği', en: 'Computer Engineering' },
      path: { tr: 'Mühendislik Fakültesi > Bilgisayar Mühendisliği', en: '…' },
    },
    {
      ogrBirimKod: 2099, dersKod: 2, dersOzelKod: 'ATA 1001', dersAdiOrjinal: 'Atatürk İlkeleri ve İnkılap Tarihi I',
      dersAdi: { tr: 'Atatürk İlkeleri ve İnkılap Tarihi I', en: 'Principles of Ataturk I' },
      programAdi: { tr: 'Örnek Program', en: 'Sample Programme' },
      path: { tr: 'Örnek Fakülte > Örnek Program', en: '…' },
    },
  ],
});

describe('finding a course by what the student types', () => {
  const index = parseCourseIndex(INDEX);

  it('reads the index', () => {
    expect(index).toHaveLength(4);
    expect(index[0]).toMatchObject({ code: 'MAT 2051', name: 'ANALİZ I', programme: 'Örnek Program' });
  });

  it('finds a code however it is typed, and only that code', () => {
    for (const typed of ['MAT 2051', 'mat2051', 'Mat-2051', ' mat 2051 ']) {
      expect(searchCourseIndex(index, typed).map((e) => e.code)).toEqual(['MAT 2051']);
    }
    expect(searchCourseIndex(index, 'MAT 2052')).toEqual([]);
  });

  it('finds a name typed without Turkish letters, the way people type on a phone', () => {
    const found = searchCourseIndex(index, 'analiz').map((e) => e.code);
    expect(found).toContain('MAT 2051');
    expect(found).toContain('MAT 3999');
    // And the shorter, exact-looking name first.
    expect(found[0]).toBe('MAT 2051');
  });

  it('requires every word, so a second word narrows rather than widens', () => {
    expect(searchCourseIndex(index, 'sayisal analiz').map((e) => e.code)).toEqual(['MAT 3999']);
  });

  it('puts the student’s own programme first when a course is taught by several', () => {
    const found = searchCourseIndex(index, 'ATA 1001', { preferProgrammes: [2099] });
    expect(found).toHaveLength(2);
    expect(found[0]?.ogrBirimKod).toBe(2099);
  });

  it('returns nothing for a query too short to mean anything', () => {
    expect(searchCourseIndex(index, 'a')).toEqual([]);
    expect(searchCourseIndex(index, '  ')).toEqual([]);
  });
});

describe('course codes', () => {
  it('normalises a code to the catalogue spelling', () => {
    expect(normaliseCourseCode('mat2051')).toBe('MAT 2051');
    expect(normaliseCourseCode('bil-1001')).toBe('BIL 1001');
    expect(normaliseCourseCode('Analiz I')).toBeNull();
  });

  it('finds the codes a syllabus mentions, in order and once each', () => {
    const syllabus = `DOKUZ EYLÜL ÜNİVERSİTESİ
      Ders: MAT 2051 Analiz I (5 AKTS)
      Önkoşul: MAT1011 Kalkülüs I. Bkz. MAT 2051 haftalık plan.`;
    expect(courseCodesIn(syllabus)).toEqual(['MAT 2051', 'MAT 1011']);
  });

  it('does not read a year or a room number as a course', () => {
    expect(courseCodesIn('Fall 2030, Room X 000, tel 000 000 0000')).toEqual([]);
  });
});
