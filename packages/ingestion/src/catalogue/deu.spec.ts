/**
 * Tests against pages the university actually served.
 *
 * The fixtures are pages fetched from `debis.deu.edu.tr`, kept in the shape they were served in;
 * only the staff names and contact details in them were replaced with invented ones. That is the only
 * honest way to test a parser whose failure mode is "the university changed a table": a
 * hand-written fixture tests the parser against my idea of the page, which is exactly the thing
 * that is wrong when this breaks.
 *
 * What is pinned here is what the planner depends on — the fourteen weeks, the exam weights, and
 * the codes — plus the two places a plausible-looking parser quietly produces nonsense: the
 * workload table, which has the same shape as the week table, and the grading formula, which is
 * written in terms of itself.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  decodeEntities,
  deuUrls,
  isCatalogueYear,
  normaliseCode,
  parseCourseDetail,
  parseGrading,
  parseProgrammeCourses,
  parseProgrammeIndex,
  assessmentKind,
} from './deu.ts';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = (name: string): string => readFileSync(join(here, 'fixtures', name), 'utf8');

const bachelorIndex = fixture('index-bachelor.html');
const programme = fixture('programme-cme.html');
const course = fixture('course-ikt1011.html');
const cme1203 = fixture('course-cme1203.html');
const cme1205 = fixture('course-cme1205.html');

describe('course codes', () => {
  it('normalises the spellings the catalogue uses', () => {
    expect(normaliseCode('CME 1211')).toBe('CME 1211');
    expect(normaliseCode('cme1211')).toBe('CME 1211');
    expect(normaliseCode('  MAT 1001 ')).toBe('MAT 1001');
    expect(normaliseCode('YDİ 9999')).toBe('YDİ 9999');
  });

  it('refuses everything that is not one', () => {
    for (const text of ['', 'ZORUNLU', 'İKTİSADA GİRİŞ I', '3', 'G', 'CME', '12345']) {
      expect(normaliseCode(text), text).toBeNull();
    }
  });
});

describe('entities', () => {
  it('decodes the Turkish letters the page escapes', () => {
    expect(decodeEntities('M&uuml;hendislik')).toBe('Mühendislik');
    expect(decodeEntities('&Ouml;ğrenme')).toBe('Öğrenme');
    expect(decodeEntities('a&nbsp;b')).toBe('a b');
    expect(decodeEntities('&#304;')).toBe('İ');
  });

  it('leaves an entity it does not know rather than eating it', () => {
    expect(decodeEntities('&notathing;')).toBe('&notathing;');
  });
});

describe('the programme index', () => {
  const programmes = parseProgrammeIndex(bachelorIndex, 'bachelor');

  it('finds the undergraduate programmes', () => {
    expect(programmes.length).toBeGreaterThan(100);
  });

  it('finds a real one by name, with the id its URL needs', () => {
    const cme = programmes.find((p) => p.name.includes('Bilgisayar Mühendisliği'));
    expect(cme).toBeDefined();
    expect(cme?.id).toMatch(/^\d+$/);
  });

  it('lists each programme once', () => {
    expect(new Set(programmes.map((p) => p.id)).size).toBe(programmes.length);
  });

  it('sorts by name in Turkish, so Ç comes after C and not after Z', () => {
    const names = programmes.map((p) => p.name);
    expect([...names].sort((a, b) => a.localeCompare(b, 'tr'))).toEqual(names);
  });
});

describe('a programme’s courses', () => {
  const courses = parseProgrammeCourses(programme);

  it('reads the whole degree', () => {
    expect(courses.length).toBeGreaterThan(30);
  });

  it('reads a first-year row exactly', () => {
    const algorithms = courses.find((c) => c.code === 'CME 1211');
    expect(algorithms).toMatchObject({
      code: 'CME 1211',
      name: 'ALGORİTMA VE PROGRAMLAMA I',
      semester: 'fall',
      compulsory: true,
      hours: { lecture: 2, practice: 2, lab: 0 },
    });
    expect(algorithms?.href).toMatch(/\.html$/);
  });

  it('separates the two semesters', () => {
    expect(courses.some((c) => c.semester === 'fall')).toBe(true);
    expect(courses.some((c) => c.semester === 'spring')).toBe(true);
    expect(courses.find((c) => c.code === 'CME 1212')?.semester).toBe('spring');
  });

  it('carries ECTS as a number where the catalogue states one', () => {
    expect(courses.filter((c) => typeof c.ects === 'number').length).toBeGreaterThan(20);
  });

  it('picks up electives as well as compulsory courses', () => {
    // A degree read as entirely compulsory means the type column was misread.
    expect(courses.some((c) => !c.compulsory)).toBe(true);
  });

  it('never invents a course out of a heading row', () => {
    for (const c of courses) {
      expect(normaliseCode(c.code)).toBe(c.code);
      expect(c.name.length).toBeGreaterThan(2);
    }
  });
});

describe('a single course page', () => {
  const detail = parseCourseDetail(course);

  it('reads the identity of the course', () => {
    expect(detail.code).toBe('IKT 1011');
    expect(detail.name).toBe('İKTİSADA GİRİŞ I');
    expect(detail.ects).toBe(3);
  });

  it('reads the fourteen weeks, which is what the planner is for', () => {
    expect(detail.weeks).toHaveLength(14);
    expect(detail.weeks[0]).toEqual({ weekNo: 1, title: 'Ekonominin Tanımı, Kapsamı ve Gelişimi' });
    expect(detail.weeks[13]?.title).toContain('Tekelci Rekabet');
  });

  it('does not mistake the workload table for the week table', () => {
    // Both are "a number and then a cell", and the workload table sits further down the page.
    for (const week of detail.weeks) {
      expect(week.title).not.toMatch(/^[\d.,\s]+$/);
      expect(week.weekNo).toBeLessThanOrEqual(14);
    }
  });

  it('reads the learning outcomes', () => {
    expect(detail.outcomes.length).toBeGreaterThanOrEqual(5);
    expect(detail.outcomes[0]).toContain('fiyat');
  });

  it('treats "Yok" as no prerequisites rather than as an unread field', () => {
    expect(detail.prerequisites).toEqual([]);
  });

  it('reads the recommended reading', () => {
    expect(detail.resources.length).toBeGreaterThan(3);
    expect(detail.resources.join(' ')).toContain('Dinler');
  });

  it('finds the coordinator and a way to reach them', () => {
    expect(detail.coordinator).toContain('TUNA');
    expect(detail.instructorEmail).toBe('lecturer.one@example.edu');
  });

  it('states the objective without swallowing the next section', () => {
    expect(detail.objective).toContain('maksimizasyon');
    expect(detail.objective).not.toContain('Öğrenme Kazanımları');
  });
});

describe('the grading formula', () => {
  it('resolves BNS = YIN * 0.40 + FN * 0.60 through the definition of YIN', () => {
    // The catalogue never says "midterm 40%". It says the pass mark is 40% of the in-term note,
    // and separately that the in-term note is the midterm. Substitution is the whole job.
    const { assessments } = parseGrading(course);
    expect(assessments).toEqual([
      { code: 'FN', name: 'Yarıyılsonu sınavı', weightPct: 60 },
      { code: 'ARS', name: 'Arasınav', weightPct: 40 },
    ]);
  });

  it('adds up to a hundred', () => {
    const total = parseGrading(course).assessments.reduce((sum, a) => sum + (a.weightPct ?? 0), 0);
    expect(total).toBeCloseTo(100, 5);
  });

  it('reports a scheme it cannot resolve instead of inventing weights', () => {
    const nonsense = `
      <table>
        <tr><td>1</td><td>ARS</td><td>Arasınav</td><td></td></tr>
        <tr><td>2</td><td>BNS</td><td>BNS</td><td>ARS * 0.4 + ??? * 0.6</td></tr>
      </table>`;
    const { assessments, unparsed } = parseGrading(nonsense);
    expect(unparsed.length).toBeGreaterThan(0);
    expect(assessments.every((a) => (a.weightPct ?? 0) <= 40)).toBe(true);
  });

  it('survives a definition that refers to itself', () => {
    const looping = `
      <table>
        <tr><td>1</td><td>BNS</td><td>BNS</td><td>BNS * 1</td></tr>
      </table>`;
    expect(() => parseGrading(looping)).not.toThrow();
  });

  it('keeps every term, whatever short code the catalogue uses for it', () => {
    // The defect a drill found. The first version matched a fixed list of codes — ARS, VZE, FN —
    // and this course grades on VZ, so the midterm vanished and the course came out worth fifty
    // per cent. A scheme that adds up to half is worse than one with no weights at all, because
    // it looks answered, and a student revises against it.
    const { assessments } = parseGrading(cme1203);
    expect(assessments.map((a) => a.code).sort()).toEqual(['FN', 'VZ']);
    expect(assessments.reduce((sum, a) => sum + (a.weightPct ?? 0), 0)).toBeCloseTo(100, 5);
  });

  it('names each one the way the catalogue does', () => {
    const byCode = new Map(parseGrading(cme1203).assessments.map((a) => [a.code, a.name]));
    expect(byCode.get('VZ')).toBe('Vize');
    expect(byCode.get('FN')).toBe('Final');
  });

  it('refuses a scheme that does not add up rather than reporting half of one', () => {
    const half = [
      '<table>',
      '<tr><td>1</td><td>FN</td><td>Final</td><td></td></tr>',
      '<tr><td>2</td><td>BNS</td><td>BNS</td><td>FN * 0.5</td></tr>',
      '</table>',
    ].join('');
    const { assessments, unparsed } = parseGrading(half);
    expect(assessments).toEqual([]);
    expect(unparsed.join(' ')).toContain('50%');
  });

  it('leaves the derived rows out of the assessments', () => {
    // BNS is the pass mark and BBN the resit total. Neither is an exam anybody sits.
    const codes = parseGrading(cme1203).assessments.map((a) => a.code);
    expect(codes).not.toContain('BNS');
    expect(codes).not.toContain('BBN');
  });

  it('classifies by the name rather than by a list of codes', () => {
    expect(assessmentKind('Vize')).toBe('midterm');
    expect(assessmentKind('Arasınav')).toBe('midterm');
    expect(assessmentKind('Final')).toBe('final');
    expect(assessmentKind('Yarıyılsonu sınavı')).toBe('final');
    expect(assessmentKind('Bütünleme Notu')).toBe('other');
  });

  it('classifies the English names the live package uses', () => {
    // The live package writes the scheme as "Midterm(%40)+Final(%60)". Before this,
    // "Midterm" fell through to 'other' and was recorded on the course as a quiz.
    expect(assessmentKind('Midterm')).toBe('midterm');
    expect(assessmentKind('Mid-term exam')).toBe('midterm');
    expect(assessmentKind('Quiz')).toBe('other');
    expect(assessmentKind('Resit')).toBe('other');
  });

  it('survives a name shouted in capitals, which Turkish lowercasing would mangle', () => {
    // 'FINAL'.toLocaleLowerCase('tr') is 'fınal', with a dotless ı, and matches nothing.
    expect(assessmentKind('FINAL')).toBe('final');
    expect(assessmentKind('MIDTERM')).toBe('midterm');
    expect(assessmentKind('VİZE')).toBe('midterm');
  });

  it('says nothing when there is no grading table at all', () => {
    expect(parseGrading('<html><body><p>nothing here</p></body></html>').assessments).toEqual([]);
  });
});

describe('a course whose weeks repeat', () => {
  it('reads all fourteen even when consecutive weeks share a title', () => {
    // Seven distinct titles across fourteen weeks. Anything that dedupes by title loses half
    // the term — which is what happened, one layer up, until a drill counted the rows.
    const weeks = parseCourseDetail(cme1205).weeks;
    expect(weeks).toHaveLength(14);
    expect(weeks[0]?.title).toBe(weeks[1]?.title);
    expect(new Set(weeks.map((w) => w.title)).size).toBeLessThan(weeks.length);
  });
});

describe('a course whose weeks repeat', () => {
  it('reads all fourteen even when consecutive weeks share a title', () => {
    // Seven distinct titles across fourteen weeks. Anything that treats a title as the identity
    // of a topic loses half the term — which is exactly what happened one layer up, until a
    // drill counted the rows that actually reached the database.
    const weeks = parseCourseDetail(cme1205).weeks;
    expect(weeks).toHaveLength(14);
    expect(weeks[0]?.title).toBe(weeks[1]?.title);
    expect(new Set(weeks.map((w) => w.title)).size).toBeLessThan(weeks.length);
  });
});

describe('addresses', () => {
  it('builds the three URLs the catalogue needs and no others', () => {
    expect(deuUrls.programmeIndex('2025-2026', 'bachelor')).toBe(
      'https://debis.deu.edu.tr/ders-katalog/2025-2026/tr/tr-c3.html',
    );
    expect(deuUrls.programme('2025-2026', '1210')).toBe(
      'https://debis.deu.edu.tr/ders-katalog/2025-2026/tr/bolum_1210_tr.html',
    );
  });

  it('refuses a year that is not a year, because it goes into a URL', () => {
    expect(isCatalogueYear('2025-2026')).toBe(true);
    expect(isCatalogueYear('../../etc')).toBe(false);
    expect(isCatalogueYear('2025')).toBe(false);
    expect(isCatalogueYear('')).toBe(false);
  });
});
