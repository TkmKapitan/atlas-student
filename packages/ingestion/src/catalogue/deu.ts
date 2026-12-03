/**
 * Reading Dokuz Eylül's course catalogue.
 *
 * The university publishes its whole Bologna information package as static HTML at a stable
 * address — no login, no JavaScript, no API. That is worth stating plainly because it decides the
 * design: this is parsing, not scraping. There is a URL per programme and a URL per course, both
 * derivable, so nothing here crawls, follows links it was not given, or fetches anything the
 * student did not ask for.
 *
 * Everything in this file is **pure**: HTML in, records out. Fetching lives in the service layer
 * where it can be refused, rate-limited and recorded. That split is what makes the parser
 * testable against a saved page, which matters more than usual here — the thing most likely to
 * break this feature is the university redesigning a table, and a fixture is how that gets caught
 * in a test rather than in February.
 *
 * What the catalogue gives, and why each part is worth having:
 *
 *   - the **programme list** (146 undergraduate programmes), so the student picks rather than
 *     types;
 *   - per programme, the **courses by semester** with code, name, compulsory/elective and ECTS;
 *   - per course, the **fourteen-week topic list** — which is the planner's primary input and the
 *     one thing a student almost never types in by hand;
 *   - the **learning outcomes**, **prerequisites** and **recommended resources**, which fill three
 *     tables the schema has always had and nothing has ever written to;
 *   - the **assessment formula** (`BNS = YIN * 0.40 + FN * 0.60`), which is where exam weights
 *     come from.
 *
 * The formula is the subtle one. It is written in the catalogue's own shorthand, it refers to
 * intermediate quantities (`YIN` is the in-term note, itself defined by another row), and a naive
 * reading turns "40% midterm, 60% final" into nonsense. It is resolved here by substitution, and
 * anything that does not resolve is returned as unparsed rather than guessed at.
 */

import { elements, stripTags } from '@atlas/contracts';

/** One programme in the catalogue: a name and the page that lists its courses. */
export interface CatalogueProgramme {
  /** The catalogue's own id, e.g. `1210` — stable across years, and the key for the URL. */
  readonly id: string;
  readonly name: string;
  readonly level: ProgrammeLevel;
}

export type ProgrammeLevel = 'associate' | 'bachelor' | 'master' | 'doctorate';

/** One row of a programme's course table. */
export interface CatalogueCourse {
  readonly code: string;
  readonly name: string;
  /** `fall` and `spring` are the catalogue's `G` and `B`; a course can appear in either. */
  readonly semester: 'fall' | 'spring' | null;
  readonly compulsory: boolean;
  readonly ects: number | null;
  /** Weekly lecture / practice / laboratory hours. */
  readonly hours: { readonly lecture: number; readonly practice: number; readonly lab: number };
  /** The course's own page, relative to the programme page. Null when the row has no link. */
  readonly href: string | null;
}

export interface CatalogueWeek {
  readonly weekNo: number;
  readonly title: string;
}

export interface CatalogueAssessment {
  readonly code: string;
  readonly name: string;
  /** Null when the catalogue names the exam but not what it is worth. */
  readonly weightPct: number | null;
}

/** Everything a single course page yields. */
export interface CatalogueCourseDetail {
  readonly code: string | null;
  readonly name: string | null;
  readonly ects: number | null;
  readonly language: string | null;
  readonly coordinator: string | null;
  readonly instructorEmail: string | null;
  readonly objective: string | null;
  readonly outcomes: readonly string[];
  /** Empty when the catalogue says "Yok", which it usually does. */
  readonly prerequisites: readonly string[];
  readonly weeks: readonly CatalogueWeek[];
  readonly resources: readonly string[];
  readonly assessments: readonly CatalogueAssessment[];
  /**
   * The grading rows that could not be turned into a weight.
   *
   * Reported rather than dropped: a course whose scheme this parser did not understand must be
   * visibly not understood, or the student ends up revising against weights nobody derived.
   */
  readonly unparsedGrading: readonly string[];
}

// --- HTML, without a DOM ---------------------------------------------------------

/**
 * Entities the catalogue actually emits.
 *
 * It is a Turkish page served as UTF-8 that nevertheless escapes its own letters, so
 * `M&uuml;hendislik` is the normal spelling of a word in this file. Numeric entities are handled
 * generically; the named ones are listed because guessing at the full HTML entity table would be
 * more code than the page needs.
 */
const ENTITIES: Readonly<Record<string, string>> = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
  uuml: 'ü', Uuml: 'Ü', ouml: 'ö', Ouml: 'Ö', ccedil: 'ç', Ccedil: 'Ç',
  şuml: 'ş', auml: 'ä', Auml: 'Ä', szlig: 'ß', euml: 'ë', iuml: 'ï',
  ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”',
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body.startsWith('#')) {
      const code = body.startsWith('#x') || body.startsWith('#X')
        ? Number.parseInt(body.slice(2), 16)
        : Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[body] ?? whole;
  });
}

/** Tags out, entities decoded, whitespace collapsed. The only text extraction in this file. */
export function textOf(html: string): string {
  return decodeEntities(stripTags(html, ' ')).replace(/\s+/g, ' ').trim();
}

// Rows and cells read in one pass (contracts' markup.ts): the pages come from the university's
// site, but a page is still input, and a table that never closes must not stall the core.
const rowsOf = (html: string): string[] => elements(html, ['tr']);

const cellsOf = (row: string): string[] => elements(row, ['td', 'th']).map(textOf);

/** A cell's raw HTML rather than its text, for the one place a link matters. */
const rawCellsOf = (row: string): string[] => elements(row, ['td', 'th']);

const num = (text: string): number | null => {
  const n = Number.parseFloat(text.replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};

// --- the programme index ---------------------------------------------------------

/** Which index page holds which level. The catalogue's own grouping, not an invention. */
export const LEVEL_PAGES: Readonly<Record<ProgrammeLevel, string>> = {
  doctorate: 'tr-c1.html',
  master: 'tr-c2.html',
  bachelor: 'tr-c3.html',
  associate: 'tr-c4.html',
};

/**
 * Every programme on one index page.
 *
 * Deduplicated by id: the same programme is linked more than once on some pages, and a list that
 * offers the student the same degree three times looks broken.
 */
export function parseProgrammeIndex(html: string, level: ProgrammeLevel): CatalogueProgramme[] {
  const found = new Map<string, CatalogueProgramme>();

  for (const match of html.matchAll(/href="bolum_(\d+)_tr\.html"[^>]{0,400}>([\s\S]{0,2000}?)<\/a>/gi)) {
    const id = match[1];
    const name = textOf(match[2] ?? '');
    if (!id || name.length === 0) continue;
    if (!found.has(id)) found.set(id, { id, name, level });
  }

  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name, 'tr'));
}

// --- a programme's courses -------------------------------------------------------

const SEMESTER: Readonly<Record<string, 'fall' | 'spring'>> = { G: 'fall', B: 'spring' };

/**
 * The course table on a programme page.
 *
 * Rows are recognised by shape rather than by position, because the page has several tables and
 * their order is not something to depend on: a row belongs here if it has at least nine cells and
 * the third one looks like a course code. A course code is letters, a space, then four digits —
 * `CME 1211`, `MAT 1001` — and the space is sometimes missing.
 */
export function parseProgrammeCourses(html: string): CatalogueCourse[] {
  const out: CatalogueCourse[] = [];
  const seen = new Set<string>();

  for (const row of rowsOf(html)) {
    const cells = cellsOf(row);
    if (cells.length < 9) continue;

    const code = normaliseCode(cells[2] ?? '');
    if (code === null) continue;

    const name = cells[3] ?? '';
    if (name.length === 0) continue;

    const raw = rawCellsOf(row)[2] ?? '';
    const link = /href="([^"]+)"/i.exec(raw);

    const course: CatalogueCourse = {
      code,
      name,
      semester: SEMESTER[(cells[0] ?? '').trim().toUpperCase()] ?? null,
      compulsory: /zorunlu/i.test(cells[4] ?? ''),
      hours: {
        lecture: num(cells[5] ?? '') ?? 0,
        practice: num(cells[6] ?? '') ?? 0,
        lab: num(cells[7] ?? '') ?? 0,
      },
      ects: num(cells[8] ?? ''),
      href: link?.[1] ?? null,
    };

    // The same code can be listed twice (a course shared between tracks). One row is enough.
    const key = `${course.code}|${course.semester ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(course);
  }

  return out;
}

/** `CME 1211`, `CME1211`, `cme 1211` → `CME 1211`. Anything else is not a course code. */
export function normaliseCode(text: string): string | null {
  const m = /^([A-Za-zÇĞİÖŞÜçğıöşü]{2,6})\s*(\d{3,4})$/.exec(text.trim());
  if (!m) return null;
  return `${(m[1] ?? '').toLocaleUpperCase('tr')} ${m[2]}`;
}

// --- one course --------------------------------------------------------------------

/** Text after a labelled heading, up to the next heading. The catalogue's whole structure. */
function fieldAfter(html: string, label: RegExp): string | null {
  const text = textOf(html);
  const at = text.search(label);
  if (at === -1) return null;
  const rest = text.slice(at).replace(label, '').trim();
  return rest.length > 0 ? rest : null;
}

export function parseCourseDetail(html: string): CatalogueCourseDetail {
  const grading = parseGrading(html);

  return {
    code: courseCode(html),
    name: courseName(html),
    ects: courseEcts(html),
    language: shortField(html, /Dersin\s+Öğretim\s+Dili\s*:?/i),
    coordinator: shortField(html, /Ders\s+Koordinatörü\s*:?/i),
    instructorEmail: emailIn(html),
    objective: shortField(html, /Dersin\s+Amacı\s*:?/i),
    outcomes: parseOutcomes(html),
    prerequisites: parsePrerequisites(html),
    weeks: parseWeeks(html),
    resources: parseResources(html),
    assessments: grading.assessments,
    unparsedGrading: grading.unparsed,
  };
}

/**
 * A labelled value, cut off before the next label.
 *
 * The page has no semantic markup at all, so "the next label" is the only available terminator.
 * Cutting at a fixed length instead would truncate an objective mid-sentence.
 */
function shortField(html: string, label: RegExp): string | null {
  const value = fieldAfter(html, label);
  if (value === null) return null;
  const stop = value.search(
    /(Dersin\s+(Öğrenme|Öğretim|Amacı|Düzeyi|Önkoşul)|Ders\s+(İçeriği|Koordinatörü|Bilgileri|İçin)|Dersi\s+(Veren|Alan)|Değerlendirme|İş\s+Yükü|Staj\s+Durumu|Öğrenme\s+ve)/i,
  );
  const cut = stop === -1 ? value : value.slice(0, stop);
  return cut.trim().length > 0 ? cut.trim() : null;
}

function courseCode(html: string): string | null {
  for (const row of rowsOf(html)) {
    for (const cell of cellsOf(row)) {
      const code = normaliseCode(cell);
      if (code) return code;
    }
  }
  return null;
}

/**
 * The title, from the banner rather than the table.
 *
 * It sits in the first paragraph after the `DERS ADI` heading, introduced by a colon, with markup
 * and whitespace in between — so the search is "the next bit of text after that heading" rather
 * than a fixed shape. The table further down carries the name too, but in capitals with the code
 * beside it, and this is the version written for a person to read.
 */
function courseName(html: string): string | null {
  const at = html.search(/DERS\s+ADI/i);
  if (at === -1) return null;

  const after = html.slice(at, at + 600);
  const m = /<p[^>]*>\s*:?\s*([^<]+)</i.exec(after) ?? />\s*:\s*([^<]+)</.exec(after);
  const name = m ? textOf(m[1] ?? '') : null;
  return name !== null && name.length > 0 ? name : null;
}

/**
 * ECTS from the course-information table.
 *
 * Taken from the row that carries the course code rather than by searching for a number near the
 * word AKTS: the page also contains a workload table full of numbers, and the first plausible one
 * is not the credit.
 */
function courseEcts(html: string): number | null {
  for (const row of rowsOf(html)) {
    const cells = cellsOf(row);
    const codeAt = cells.findIndex((c) => normaliseCode(c) !== null);
    // code, name, type, D, U, L, AKTS — the same seven columns the programme table ends with.
    if (codeAt === -1 || cells.length < codeAt + 7) continue;
    return num(cells[codeAt + 6] ?? '');
  }
  return null;
}

const emailIn = (html: string): string | null =>
  /([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/.exec(textOf(html))?.[1] ?? null;

/** The numbered outcome list. Numbering restarts elsewhere on the page, so it is bounded. */
function parseOutcomes(html: string): string[] {
  const text = textOf(html);
  const start = text.search(/Dersin\s+Öğrenme\s+Kazanımları/i);
  if (start === -1) return [];

  const after = text.slice(start);
  const end = after.search(/Dersin\s+Öğretim\s+Türü|Dersin\s+Önkoşul|Ders\s+İçeriği/i);
  const block = end === -1 ? after : after.slice(0, end);

  return [...block.matchAll(/(?:^|\s)(\d{1,2})\s+([^0-9][^]*?)(?=\s+\d{1,2}\s+[^0-9]|$)/g)]
    .map((m) => (m[2] ?? '').trim())
    .filter((line) => line.length > 3)
    .slice(0, 30);
}

/** "Yok" is the usual answer and means no prerequisites, not an unread field. */
function parsePrerequisites(html: string): string[] {
  const value = shortField(html, /Dersin\s+Önkoşulu\/?Önkoşulları\s*:?/i);
  if (value === null) return [];
  if (/^yok\b/i.test(value.trim())) return [];

  return value
    .split(/[,;/]| ve /i)
    .map((part) => normaliseCode(part) ?? part.trim())
    .filter((part) => part.length > 1)
    .slice(0, 10);
}

/**
 * The section of the page between two headings.
 *
 * Necessary because shape alone is not enough to identify a table here. The page contains at
 * least three "a number, then some text" tables — the learning outcomes, the weekly content, and
 * the workload — and a parser that goes by shape picks the first one and produces a fourteen-week
 * syllabus made of learning outcomes. That is not a crash; it is a plausible, wrong answer that
 * would have gone into the planner, which is the worst kind. So the content table is found by
 * where it is, and shape is only used to reject rows within it.
 */
function sectionBetween(html: string, from: RegExp, to: RegExp): string {
  const start = html.search(from);
  if (start === -1) return '';
  const rest = html.slice(start);
  const end = rest.search(to);
  return end === -1 ? rest : rest.slice(0, end);
}

/**
 * The fourteen-week topic list.
 *
 * Read from the content table by shape — a row whose first cell is a small number and whose
 * second is text — but only *within* the content section, for the reason above. The table has an
 * "Açıklama" column that is usually empty, so rows of two or three cells both count.
 */
function parseWeeks(html: string): CatalogueWeek[] {
  const out: CatalogueWeek[] = [];
  const seen = new Set<number>();

  const section = sectionBetween(
    html,
    /Ders\s+İ&ccedil;eriği|Ders\s+İçeriği/i,
    /Ders\s+İ&ccedil;in\s+&Ouml;nerilen|Ders\s+İçin\s+Önerilen|&Ouml;ğrenme\s+ve\s+&Ouml;ğretme|Öğrenme\s+ve\s+Öğretme/i,
  );
  if (section.length === 0) return [];

  for (const row of rowsOf(section)) {
    const cells = cellsOf(row);
    if (cells.length < 2 || cells.length > 3) continue;

    const weekNo = Number.parseInt(cells[0] ?? '', 10);
    const title = (cells[1] ?? '').trim();
    if (!Number.isInteger(weekNo) || weekNo < 1 || weekNo > 30) continue;
    if (title.length < 3 || normaliseCode(title) !== null) continue;
    // A week is a topic, not a number: rows whose second cell is also numeric belong to the
    // workload table, which has exactly the same shape.
    if (/^[\d.,\s]+$/.test(title)) continue;
    if (seen.has(weekNo)) continue;

    seen.add(weekNo);
    out.push({ weekNo, title });
  }

  return out.sort((a, b) => a.weekNo - b.weekNo);
}

function parseResources(html: string): string[] {
  const value = fieldAfter(html, /Ders\s+İçin\s+Önerilen\s+Kaynaklar\s*:?/i);
  if (value === null) return [];

  const end = value.search(/Öğrenme\s+ve\s+Öğretme|Değerlendirme\s+Yöntemleri/i);
  const block = end === -1 ? value : value.slice(0, end);

  return block
    .split(/(?<=\d{4}[.)])\s+|(?<=\.)\s{2,}/)
    .map((line) => line.trim())
    .filter((line) => line.length > 10)
    .slice(0, 20);
}

// --- the grading formula -----------------------------------------------------------

/**
 * Which kind of assessment a catalogue row is, from the name the catalogue gives it.
 *
 * Deliberately not a list of short codes. The first version of this had one — `ARS`, `VZE`, `FN` —
 * and it silently dropped every weight whose code was not in it, so a course graded `VZ * 0.50 +
 * FN * 0.50` came out as "Final 50%" and nothing else. A syllabus that adds up to fifty per cent
 * is worse than one with no weights at all: it looks answered. So every resolved term is kept,
 * named by the catalogue's own long name, and this only decides what to *call* it.
 */
export function assessmentKind(name: string): 'midterm' | 'final' | 'other' {
  /*
   * Turkish folding before lowercasing, and it is not a nicety.
   *
   * `'FINAL'.toLocaleLowerCase('tr')` is `fınal` — the dotless ı — which matches none of the
   * patterns below. The old catalogue happened to write its names in mixed case so this never
   * showed; the live package writes `Midterm(%40)+Final(%60)`, and lower-cased the Turkish
   * way that midterm is read as a quiz. An exam weighted at forty per cent filed under
   * the wrong kind is the sort of error that is only discovered in the week of the exam.
   */
  const text = name.replace(/I/g, 'i').replace(/İ/g, 'i').toLocaleLowerCase('tr');

  if (/bütünleme|butunleme|makeup|make-up|resit/.test(text)) return 'other';
  if (/final|yarıyılsonu|yariyilsonu|dönem sonu|donem sonu/.test(text)) return 'final';
  // Both languages: this catalogue publishes the same course in either, depending on the field.
  if (/vize|ara ?sınav|arasınav|ara ?sinav|mid ?-? ?term/.test(text)) return 'midterm';
  return 'other';
}

/** Rows that are a grade *definition* rather than an assessment somebody sits. */
const DERIVED = /^(bns|bbn|yın|yin|başarı notu|basari notu)$/i;

interface Grading {
  readonly assessments: readonly CatalogueAssessment[];
  readonly unparsed: readonly string[];
}

/**
 * Turn `BNS = YIN * 0.40 + FN * 0.60` into "midterm 40%, final 60%".
 *
 * The scheme is a small table of definitions, and the one that matters (`BNS`, the pass mark) is
 * written in terms of others: `YIN` is the in-term note, itself `ARS * 1`. So the formula is
 * resolved by substitution until only real exams remain, and a term that never resolves is
 * returned in `unparsed` rather than silently dropped — a course whose weights nobody derived has
 * to be visibly underived, because revising against invented weights is worse than revising
 * against none.
 */
export function parseGrading(html: string): Grading {
  const definitions = new Map<string, string>();
  const names = new Map<string, string>();
  const unparsed: string[] = [];

  for (const row of rowsOf(html)) {
    const cells = cellsOf(row);
    if (cells.length < 4) continue;

    const code = (cells[1] ?? '').trim().toUpperCase();
    if (!/^[A-ZÇĞİÖŞÜ]{2,5}$/.test(code)) continue;

    definitions.set(code, (cells[3] ?? '').trim());
    names.set(code, (cells[2] ?? '').trim());
  }

  // `BNS` is the pass mark and the row every other one feeds into. Without it there is no single
  // definition to expand, and guessing which row is the real total would be inventing a scheme.
  if (!definitions.has('BNS')) return { assessments: [], unparsed };

  const weights = resolve('BNS', definitions, 1, 0, unparsed);
  if (weights === null) return { assessments: [], unparsed };

  const assessments = [...weights.entries()]
    .filter(([code]) => !DERIVED.test(code) && !DERIVED.test(names.get(code) ?? ''))
    .map(([code, weight]) => ({
      code,
      name: names.get(code)?.trim() || code,
      weightPct: Math.round(weight * 1000) / 10,
    }))
    .filter((a) => a.weightPct > 0)
    .sort((a, b) => b.weightPct - a.weightPct);

  // A scheme that does not add up was misread, and half-read weights are more dangerous than
  // none — a student revising against them thinks the final is worth half what it is.
  const total = assessments.reduce((sum, a) => sum + a.weightPct, 0);
  if (assessments.length > 0 && Math.abs(total - 100) > 1) {
    return {
      assessments: [],
      unparsed: [...unparsed, `weights added to ${Math.round(total)}% rather than 100%`],
    };
  }

  return { assessments, unparsed };
}

/**
 * Expand one definition into the leaf terms it is made of.
 *
 * `depth` guards against a catalogue row that refers to itself — which is a typo somebody will
 * eventually make, and an infinite loop is a worse outcome than an unparsed course.
 */
function resolve(
  code: string,
  definitions: Map<string, string>,
  factor: number,
  depth: number,
  unparsed: string[],
): Map<string, number> | null {
  const out = new Map<string, number>();
  if (depth > 5) return out;

  const formula = definitions.get(code);
  if (formula === undefined || formula.trim().length === 0) {
    out.set(code, factor);
    return out;
  }

  // `YIN * 0.40 + FN * 0.60` → the terms either side of every `+`.
  for (const term of formula.split('+')) {
    const parsed = /^\s*([A-Z]{2,4})\s*(?:\*\s*([\d.,]+))?\s*$/i.exec(term.trim());
    if (!parsed) {
      const shown = term.trim();
      if (shown.length > 0 && !unparsed.includes(shown)) unparsed.push(shown);
      continue;
    }

    const name = (parsed[1] ?? '').toUpperCase();
    const scale = parsed[2] === undefined ? 1 : (num(parsed[2]) ?? 1);
    const nested = resolve(name, definitions, factor * scale, depth + 1, unparsed);
    if (nested === null) continue;

    for (const [leaf, weight] of nested) out.set(leaf, (out.get(leaf) ?? 0) + weight);
  }

  return out;
}

// --- addresses ---------------------------------------------------------------------

export const DEU_CATALOGUE_HOST = 'debis.deu.edu.tr';

/** The catalogue's URLs, derived rather than followed. Nothing here crawls. */
export const deuUrls = {
  programmeIndex: (year: string, level: ProgrammeLevel): string =>
    `https://${DEU_CATALOGUE_HOST}/ders-katalog/${year}/tr/${LEVEL_PAGES[level]}`,
  programme: (year: string, programmeId: string): string =>
    `https://${DEU_CATALOGUE_HOST}/ders-katalog/${year}/tr/bolum_${programmeId}_tr.html`,
  course: (year: string, href: string): string =>
    `https://${DEU_CATALOGUE_HOST}/ders-katalog/${year}/tr/${href}`,
};

/** `2025-2026`, and nothing else — this goes into a URL. */
export const isCatalogueYear = (year: string): boolean => /^\d{4}-\d{4}$/.test(year);
