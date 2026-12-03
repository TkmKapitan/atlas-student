/**
 * The university's Bologna information package, read as data rather than scraped as pages.
 *
 * DEÜ publishes its catalogue twice. `debis.deu.edu.tr/ders-katalog/<year>/…` is a static HTML
 * archive, one file per programme, which is what this system read until now; and
 * `derskatalogu.deu.edu.tr` is the live package the departments actually maintain — an Angular
 * client in front of a plain JSON API, published and dated per programme.
 *
 * Reading the second one is better on every axis, and the difference is not cosmetic. Adopting
 * A course out of the HTML archive produced fourteen weekly topics and **nothing else**: no
 * outcomes, no recommended reading, no exam weights, because those sections of that page did not
 * parse. The same course out of this API arrives with its learning outcomes, its reading list, its
 * coordinator by name, and its grading scheme (`Midterm(%40)+Final(%60)`). A parser that silently
 * returns two thirds of a course is worse than one that fails, because nobody goes looking.
 *
 * Three things about this file are deliberate.
 *
 * **It is pure.** Every function takes a string and returns a value; the fetching lives in the
 * service layer with the host allowlist, where it can be audited in one place.
 *
 * **It prefers English text, and Turkish for the course's name.** Two rules rather than one,
 * because they answer different questions. The name is an identifier the student has to recognise
 * against their own transcript, which is in Turkish. The weekly topics, outcomes and reading are
 * material — they are read, and they are what every public index of teaching material is written
 * in, so English is what makes "find me a lecture on uniform continuity" work at all.
 *
 * **Nothing here decides anything.** It returns what the page says. Which of a programme's
 * hundred-odd courses are actually the student's is a question only they can answer, and §16 says
 * so.
 */

import type { CatalogueAssessment, CatalogueCourse, CatalogueCourseDetail, CatalogueWeek } from './deu.ts';
import { assessmentKind } from './deu.ts';

/** The one host the live package is served from. */
export const BOLOGNA_HOST = 'derskatalogu.deu.edu.tr';

/**
 * The API, which is three calls.
 *
 * Written out as builders rather than assembled at call sites so that every address this system
 * can construct for that host is visible in six lines.
 */
export const bolognaUrls = {
  /** Every published programme, all faculties and levels, about 690 of them. */
  programmes: (): string => `https://${BOLOGNA_HOST}/bolognaapi/Web/ListTumProgramlarAsync`,
  /** One programme and its whole teaching plan. POST `{ ogrBirimKod }`. */
  programme: (): string => `https://${BOLOGNA_HOST}/bolognaapi/Web/GetYayimlanmisProgramAsync`,
  /** One course. POST `{ ogrBirimKod, dersKod }`. */
  course: (): string => `https://${BOLOGNA_HOST}/bolognaapi/Web/GetYayimlanmisDersAsync`,
};

/**
 * The programme id inside an address the student pasted.
 *
 * The site addresses a programme as `?code=MjA5OQ`, which is base64 of `2099` — decorative
 * encoding, not a secret, and decoded here so a student can paste the link from their browser
 * rather than being asked for a number they have no way to know.
 *
 * Returns null for anything that is not a programme page on that host, which is the signal the
 * caller uses to decide this is an ordinary document rather than a catalogue.
 */
export function programmeIdFromUrl(raw: string): number | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.hostname !== BOLOGNA_HOST) return null;
  // `/program` is the programme page; `/ders` and `/matris` are a single course and a matrix, and
  // neither is something to turn into a term's worth of courses.
  if (!/^\/?(program)\/?$/i.test(url.pathname)) return null;

  const code = url.searchParams.get('code');
  if (code === null || code.length === 0 || code.length > 64) return null;

  // A bare number, for the case where somebody types the id directly.
  if (/^\d{1,8}$/.test(code)) return Number(code);

  let decoded: string;
  try {
    // `atob` rather than Buffer: this file is in a package that must stay runtime-agnostic, and
    // a malformed string throws rather than returning something plausible.
    decoded = atob(code.replace(/-/g, '+').replace(/_/g, '/'));
  } catch {
    return null;
  }

  return /^\d{1,8}$/.test(decoded.trim()) ? Number(decoded.trim()) : null;
}

/**
 * The address for a programme, written the way the site writes it.
 *
 * Padding stripped, because the site's own links carry none — `MjA5OQ`, not `MjA5OQ==`. It only
 * matters because this string is stored as the `uri` of a source: two spellings of one address
 * would be recorded as two different things ATLAS had read.
 */
export const programmeUrl = (id: number): string =>
  `https://${BOLOGNA_HOST}/program?code=${btoa(String(id)).replace(/=+$/, '')}&lang=tr`;

// --- reading the envelope --------------------------------------------------------------

/** Every response is `{ data: … }`, and an error is `{ responseMessage }` with no data. */
function data(json: string): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const payload = (parsed as { data?: unknown }).data;
  return typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>) : null;
}

/** A `{ tr, en }` pair, in the order this system wants to read it. */
function text(value: unknown, prefer: 'en' | 'tr'): string | null {
  if (typeof value === 'string') return clean(value);
  if (typeof value !== 'object' || value === null) return null;
  const pair = value as { tr?: unknown; en?: unknown };
  const first = prefer === 'en' ? pair.en : pair.tr;
  const second = prefer === 'en' ? pair.tr : pair.en;
  return clean(typeof first === 'string' ? first : '') ?? clean(typeof second === 'string' ? second : '');
}

function clean(value: string): string | null {
  const trimmed = value.replace(/\s+/g, ' ').trim();
  return trimmed.length === 0 ? null : trimmed;
}

function number(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * A real course has fourteen-odd weeks and a few dozen outcomes; a fetched page is untrusted, and
 * every entry becomes rows in one transaction. Past this a list is cut, not followed.
 */
const MAX_LIST = 200;

/**
 * The university-wide lists are another matter: every programme (about seven hundred) and every
 * course (tens of thousands) arrive in one answer, and cutting them at a course's limit hid every
 * undergraduate programme from the setup wizard. Bounded still, far above any real university.
 */
export const MAX_PROGRAMMES = 10_000;
export const MAX_INDEX_COURSES = 250_000;

function array(value: unknown, max: number = MAX_LIST): unknown[] {
  return Array.isArray(value) ? value.slice(0, max) : [];
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

// --- the list of programmes -------------------------------------------------------------

export interface BolognaProgramme {
  readonly id: number;
  readonly name: string;
  /** `Örnek Fakülte > Örnek Bölüm > Örnek Program`, which is how a student finds theirs. */
  readonly path: string | null;
}

/**
 * Every programme the university publishes.
 *
 * One call and about seven hundred rows, rather than the old catalogue's four index pages split by
 * level — so a search box can cover undergraduate, master's and doctorate at once, and the faculty
 * path is there to tell three programmes with the same name apart.
 */
export function parseProgrammeList(json: string): BolognaProgramme[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return [];
  }
  const rows = array(Array.isArray(parsed) ? parsed : (parsed as { data?: unknown })?.data, MAX_PROGRAMMES);

  const out: BolognaProgramme[] = [];
  for (const raw of rows) {
    const row = record(raw);
    const id = number(row.ogrBirimKod);
    const name = text(row.programAdi, 'tr');
    if (id === null || name === null) continue;
    out.push({ id, name, path: text(row.path, 'tr') });
  }
  return out;
}

// --- one programme ------------------------------------------------------------------------

/** A course in a teaching plan, with the pair of numbers that fetches its detail. */
export interface BolognaCourse extends CatalogueCourse {
  readonly ogrBirimKod: number;
  readonly dersKod: number;
  /** `1. Yarıyıl`, or `Fakulte Seçmeli` for the groups that sit outside the eight semesters. */
  readonly group: string;
}

export interface BolognaPlan {
  readonly id: number;
  readonly name: string | null;
  readonly courses: readonly BolognaCourse[];
}

/**
 * A programme's teaching plan, flattened.
 *
 * The plan arrives as semesters, each holding required courses and sometimes a pool of electives,
 * and the same course can appear in more than one pool. Flattened here and de-duplicated by its
 * course id, because what the student is choosing from is a list of courses, not a nesting.
 */
export function parseProgramme(json: string): BolognaPlan | null {
  const payload = data(json);
  if (payload === null) return null;

  const id = number(payload.ogrBirimKod);
  if (id === null) return null;

  const content = record(payload.programIcerik);
  const courses: BolognaCourse[] = [];
  const seen = new Set<string>();

  for (const rawGroup of array(content.ogretimPlani)) {
    const group = record(rawGroup);
    const title = text(group.baslik, 'tr') ?? '';
    const semester = semesterOf(title);

    for (const rawCourse of [...array(group.dersler), ...array(group.secmeliDersler)]) {
      const course = readPlanRow(record(rawCourse), title, semester);
      if (course === null) continue;
      const key = `${course.ogrBirimKod}:${course.dersKod}`;
      if (seen.has(key)) continue;
      seen.add(key);
      courses.push(course);
    }
  }

  return { id, name: text(content.programAdi, 'tr'), courses };
}

function readPlanRow(
  row: Record<string, unknown>,
  group: string,
  semester: 'fall' | 'spring' | null,
): BolognaCourse | null {
  const ids = record(row.dersId);
  const ogrBirimKod = number(ids.ogrBirimKod);
  const dersKod = number(ids.dersKod);
  const name = text(row.dersAdi, 'tr') ?? clean(String(row.dersAdiOrjinal ?? ''));
  if (ogrBirimKod === null || dersKod === null || name === null) return null;

  // A course with no code is still a course; the code is how it is matched against what already
  // exists, so an empty one becomes the id pair rather than a blank that would collide.
  const code = clean(String(row.dersOzelKodu ?? '')) ?? `${ogrBirimKod}-${dersKod}`;

  return {
    code: code.toLocaleUpperCase('tr'),
    name,
    semester,
    compulsory: /zorunlu|required/i.test(text(row.dersTuru, 'tr') ?? ''),
    ects: number(row.ects),
    hours: {
      lecture: number(row.teo) ?? 0,
      practice: number(row.uyg) ?? 0,
      lab: number(row.lab) ?? 0,
    },
    // The old catalogue addressed a course by a filename; this one addresses it by two numbers,
    // so there is no href and the caller uses the pair below.
    href: null,
    ogrBirimKod,
    dersKod,
    group,
  };
}

/**
 * Which half of the year a semester heading means.
 *
 * Odd semesters are autumn and even ones spring, which is true of every Turkish programme and is
 * why the heading carries a number at all. Anything without one — `Erasmus`, `Fakulte Seçmeli` —
 * is a pool rather than a term, and gets no semester rather than a guessed one.
 */
function semesterOf(title: string): 'fall' | 'spring' | null {
  const found = /^(\d{1,2})\s*\./.exec(title.trim());
  if (found === null) return null;
  const n = Number(found[1]);
  if (!Number.isFinite(n) || n < 1) return null;
  return n % 2 === 1 ? 'fall' : 'spring';
}

// --- one course ---------------------------------------------------------------------------

/**
 * Everything the package publishes about a single course.
 *
 * Returns the same shape the HTML reader did, so the code that writes a course into the database
 * did not have to learn about a second catalogue.
 */
export function parseCourse(json: string): CatalogueCourseDetail | null {
  const payload = data(json);
  if (payload === null) return null;
  const content = record(payload.dersIcerik);
  const info = record(content.dersBilgileri);

  const weeks: CatalogueWeek[] = [];
  for (const [index, raw] of array(content.dersIcerigi).entries()) {
    const title = text(raw, 'en');
    if (title === null) continue;
    weeks.push({ weekNo: index + 1, title });
  }

  const outcomes: string[] = [];
  for (const raw of array(content.dersinKazanimlari)) {
    const line = text(raw, 'en');
    if (line !== null) outcomes.push(line);
  }

  const resources: string[] = [];
  for (const raw of array(content.dersIcinOnerilenKaynaklar)) {
    const line = text(raw, 'en');
    if (line !== null) resources.push(line);
  }

  const grading = parseWeights(text(content.degerlendirmeKriteri, 'en') ?? '');

  return {
    code: clean(String(info.dersOzelKodu ?? ''))?.toLocaleUpperCase('tr') ?? null,
    name: text(info.dersAdi, 'tr'),
    ects: number(info.ectsKredi),
    language: text(info.egitimDilAdi, 'tr'),
    coordinator: text(content.dersKoordinatoru, 'tr'),
    // The package gives a contact block as prose rather than a field; guessing an address out of
    // it would put a wrong one on a course, so it stays empty.
    instructorEmail: null,
    objective: text(content.dersinAmaci, 'en'),
    outcomes,
    prerequisites: readPrerequisites(content.dersinOnkosulu).slice(0, MAX_LIST),
    weeks,
    resources,
    assessments: grading.assessments.slice(0, MAX_LIST),
    unparsedGrading: grading.unparsed.slice(0, MAX_LIST),
  };
}

/**
 * The courses that must come first.
 *
 * Shaped per programme — `[{ ogrBirimKod, programAdi, dersler }]` — because a course can be a
 * prerequisite in one programme and not in another, and `dersler` is null far more often than not.
 * Everything nested is collected and de-duplicated; a programme with none contributes nothing
 * rather than an empty string that would later look like a prerequisite nobody could name.
 */
function readPrerequisites(value: unknown): string[] {
  const out: string[] = [];
  const seen = new Set<string>();

  for (const raw of array(value)) {
    for (const rawCourse of array(record(raw).dersler)) {
      const course = record(rawCourse);
      const code = clean(String(course.dersOzelKodu ?? '')) ?? text(course.dersAdi, 'tr');
      if (code === null) continue;
      const key = code.toLocaleUpperCase('tr');
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(key);
    }
  }
  return out;
}

/**
 * `Midterm(%40)+Final(%60)` into its weights.
 *
 * Its own parser rather than the HTML catalogue's, because the two catalogues state the scheme in
 * genuinely different languages: the archive publishes a small algebra of definitions
 * (`BNS = VZ * 0.50 + FN * 0.50`) and this one publishes the answer already worked out. Parsing
 * the second with the first would fail on every course.
 *
 * A scheme that does not add to 100 is reported as not understood rather than published as a
 * partial one. A student revising against weights nobody derived is worse off than one who knows
 * the weights are missing.
 */
export function parseWeights(formula: string): {
  assessments: CatalogueAssessment[];
  unparsed: string[];
} {
  if (formula.trim().length === 0) return { assessments: [], unparsed: [] };

  const weighted: CatalogueAssessment[] = [];
  const bare: CatalogueAssessment[] = [];
  const unparsed: string[] = [];

  /*
   * Departments write the same scheme four ways — `Midterm(%30)+Final(%70)`, `%30 (Midterm), %70
   * (Final)`, `Midterm %30; Final %70`, or just `Midterm, Quiz, Final` with no numbers at all.
   * A comma followed by a digit is a decimal comma (`%12,5`), not a separator.
   */
  for (const piece of formula.split(/\+|;|,(?!\d)/)) {
    const term = piece.trim();
    if (term.length === 0) continue;

    const patterns: [RegExp, number, number][] = [
      // Name (%30) · Name(30%)
      [/^(.*?)\(\s*%?\s*([\d.,]+)\s*%?\s*\)\s*$/, 1, 2],
      // %30 (Name) · %30 Name
      [/^%\s*([\d.,]+)\s*\(?\s*(.+?)\s*\)?\s*$/, 2, 1],
      // 30% (Name) · 30% Name
      [/^([\d.,]+)\s*%\s*\(?\s*(.+?)\s*\)?\s*$/, 2, 1],
      // Name %30 · Name: 30%
      [/^(.+?)\s*[:-]?\s*%\s*([\d.,]+)\s*$/, 1, 2],
      [/^(.+?)\s*[:-]?\s*([\d.,]+)\s*%\s*$/, 1, 2],
    ];

    let matched = false;
    for (const [pattern, nameAt, weightAt] of patterns) {
      const found = pattern.exec(term);
      if (!found) continue;
      const name = clean(found[nameAt] ?? '');
      const weight = Number((found[weightAt] ?? '').replace(',', '.'));
      if (name === null || !Number.isFinite(weight) || weight <= 0) continue;
      weighted.push({ code: name, name, weightPct: Math.round(weight * 10) / 10 });
      matched = true;
      break;
    }
    if (matched) continue;

    // No number at all: an exam named without its weight. Kept only when it is recognisably an
    // exam — "Written exams" or "Katılım" is not something to put in the calendar.
    const name = clean(term);
    // Short, too: a sentence of prose about how grades are averaged mentions "midterm" as well.
    const short = name !== null && name.length <= 30 && name.split(/\s+/).length <= 3;
    if (name !== null && short && !/\d/.test(name) && (assessmentKind(name) !== 'other' || /\bquiz/i.test(name))) {
      bare.push({ code: name, name, weightPct: null });
    } else {
      unparsed.push(term.slice(0, 80));
    }
  }

  const total = weighted.reduce((sum, a) => sum + (a.weightPct ?? 0), 0);
  if (weighted.length > 0 && Math.abs(total - 100) <= 0.5) {
    return {
      assessments: weighted.sort((a, b) => (b.weightPct ?? 0) - (a.weightPct ?? 0)),
      unparsed: [...unparsed, ...bare.map((a) => a.name)],
    };
  }

  // Weights that do not add up are not published as a partial scheme; exams named with no weights
  // are still exams, and go in with the weight left blank for the student to fill in.
  if (weighted.length === 0 && bare.length > 0) return { assessments: bare, unparsed };

  return {
    assessments: [],
    unparsed: [...unparsed, ...weighted.map((a) => `${a.name} ${a.weightPct}%`), ...bare.map((a) => a.name)],
  };
}

// --- single courses, and the index of every course -------------------------------------------

/** Every published course at the university, about twenty-three thousand rows and 14 MB. */
export const allCoursesUrl = (): string => `https://${BOLOGNA_HOST}/bolognaapi/Web/ListTumDerslerAsync`;

/** The site's own URL-safe base64: `+/` become `-_`, and the padding goes. */
const encodeRef = (value: string): string =>
  btoa(value).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** The address a student would visit for one course. Stored as the `uri` of the source it came from. */
export const courseUrl = (ogrBirimKod: number, dersKod: number): string =>
  `https://${BOLOGNA_HOST}/ders?code=${encodeRef(`${ogrBirimKod}-${dersKod}`)}&lang=tr`;

export interface CourseRef {
  readonly ogrBirimKod: number;
  readonly dersKod: number;
}

/**
 * The course inside an address like `/ders?code=MjA5OS00MDMx`.
 *
 * The site encodes `2099-4031` — programme, then course — as URL-safe base64. Decoded here so a
 * student can paste the link to a single course and get that course, rather than being sent to
 * look for it in a list of a hundred and twenty.
 */
export function courseRefFromUrl(raw: string): CourseRef | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.hostname !== BOLOGNA_HOST) return null;
  if (!/^\/?ders\/?$/i.test(url.pathname)) return null;

  const code = url.searchParams.get('code');
  if (code === null || code.length === 0 || code.length > 64) return null;

  let decoded: string;
  try {
    const padded = code.replace(/-/g, '+').replace(/_/g, '/');
    decoded = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
  } catch {
    return null;
  }

  const found = /^(\d{1,8})-(\d{1,8})$/.exec(decoded.trim());
  if (found === null) return null;
  return { ogrBirimKod: Number(found[1]), dersKod: Number(found[2]) };
}

/** One course in the university-wide index, with the programme that teaches it. */
export interface CatalogueEntry extends CourseRef {
  readonly code: string;
  readonly name: string;
  readonly nameEn: string | null;
  readonly programme: string | null;
  readonly path: string | null;
}

/**
 * The university-wide course index.
 *
 * Slimmed as it is read — the raw rows carry both languages of every programme path, which is most
 * of the 14 MB — because this is held in memory for as long as the core runs and searched every
 * time somebody types into "add a course".
 */
export function parseCourseIndex(json: string): CatalogueEntry[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return [];
  }
  const rows = array(Array.isArray(parsed) ? parsed : (parsed as { data?: unknown } | null)?.data, MAX_INDEX_COURSES);

  const out: CatalogueEntry[] = [];
  for (const raw of rows) {
    const row = record(raw);
    const ogrBirimKod = number(row.ogrBirimKod);
    const dersKod = number(row.dersKod);
    const name = text(row.dersAdi, 'tr') ?? clean(String(row.dersAdiOrjinal ?? ''));
    if (ogrBirimKod === null || dersKod === null || name === null) continue;

    const code = clean(String(row.dersOzelKod ?? row.dersOzelKodu ?? ''));
    out.push({
      ogrBirimKod,
      dersKod,
      code: normaliseCourseCode(code ?? '') ?? (code ?? `${ogrBirimKod}-${dersKod}`).toLocaleUpperCase('tr'),
      name,
      nameEn: text(row.dersAdi, 'en'),
      programme: text(row.programAdi, 'tr'),
      path: text(row.path, 'tr'),
    });
  }
  return out;
}

/**
 * `mat2051`, `MAT-2051` and `Mat 2051` as the one spelling the catalogue uses.
 *
 * Null for anything that is not shaped like a course code, which is how a search decides whether
 * the student typed a code or a name.
 */
export function normaliseCourseCode(raw: string): string | null {
  if (raw.length > 40) return null;
  const found = /^\s*([A-Za-zÇĞİÖŞÜçğıöşü]{2,6})\s*[-_.]?\s*(\d{3,4}[A-Za-z]?)\s*$/.exec(raw);
  if (found === null) return null;
  return `${foldUpper(found[1] ?? '')} ${(found[2] ?? '').toUpperCase()}`;
}

/**
 * Upper-case, with the dotted and dotless I folded into one plain `I`.
 *
 * `'mat'.toLocaleUpperCase('tr')` is `MAT` but `'bil'` becomes `BİL`, and a catalogue that writes
 * `BIL 1001` would then never match what the student typed. Codes are ASCII in practice; the fold
 * makes them so in principle.
 */
function foldUpper(value: string): string {
  return value.replace(/ı/g, 'i').replace(/İ/g, 'I').toUpperCase();
}

/** Lower-case with Turkish letters folded to plain ones, so `ANALİZ`, `Analız` and `analiz` meet. */
function foldLower(value: string): string {
  return value
    .replace(/İ/g, 'i')
    .replace(/I/g, 'i')
    .toLowerCase()
    .replace(/ı/g, 'i')
    .replace(/ç/g, 'c')
    .replace(/ğ/g, 'g')
    .replace(/ö/g, 'o')
    .replace(/ş/g, 's')
    .replace(/ü/g, 'u')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '');
}

export interface SearchOptions {
  /** Programmes to rank first — the ones the student has already read courses from. */
  readonly preferProgrammes?: readonly number[];
  readonly limit?: number;
}

/**
 * Find a course by its code or its name.
 *
 * Two different searches behind one box, because students type both. A code is matched exactly —
 * `MAT 2051` must not return `MAT 2052` — and a name is matched word by word, every word required,
 * so "analiz" finds Analiz I, Nümerik Analiz and Kompleks Analiz, and "analiz i" narrows to the
 * first.
 *
 * The same course is published once per programme that teaches it: Atatürk İlkeleri appears well
 * over a hundred times. Each copy is kept, because each carries its own programme's syllabus, and
 * the student's own programme is ranked first — the version of a course they are actually taking
 * is the one whose weekly topics are worth having.
 */
export function searchCourseIndex(
  index: readonly CatalogueEntry[],
  query: string,
  options: SearchOptions = {},
): CatalogueEntry[] {
  const limit = options.limit ?? 20;
  const preferred = new Set(options.preferProgrammes ?? []);
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];

  const asCode = normaliseCourseCode(trimmed);
  const words = foldLower(trimmed)
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 0);
  if (asCode === null && words.length === 0) return [];
  const phrase = words.join(' ');

  const scored: { entry: CatalogueEntry; score: number }[] = [];

  for (const entry of index) {
    let score: number;

    if (asCode !== null) {
      if (entry.code !== asCode) continue;
      score = 100;
    } else {
      const haystack = foldLower(`${entry.name} ${entry.nameEn ?? ''} ${entry.code}`);
      if (!words.every((w) => haystack.includes(w))) continue;
      const name = foldLower(entry.name);
      score = name === phrase ? 80 : name.startsWith(phrase) ? 60 : 40;
    }

    if (preferred.has(entry.ogrBirimKod)) score += 30;
    scored.push({ entry, score });
  }

  return scored
    .sort((a, b) => b.score - a.score || a.entry.name.length - b.entry.name.length)
    .slice(0, limit)
    .map((s) => s.entry);
}

/**
 * Course codes a document mentions, in the order it mentions them.
 *
 * Used when a syllabus arrives for a course the student has not added yet: the code on its first
 * page is the one fact that ties it, without a model and without doubt, to a row in the catalogue.
 * Bounded and de-duplicated, because a curriculum handout can name forty.
 */
export function courseCodesIn(content: string, max = 12): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const pattern = /(?:^|[^A-Za-zÇĞİÖŞÜçğıöşü0-9])([A-ZÇĞİÖŞÜ]{2,5})\s?-?\s?(\d{4})(?![0-9])/g;

  for (const match of content.slice(0, 200_000).matchAll(pattern)) {
    const code = normaliseCourseCode(`${match[1] ?? ''} ${match[2] ?? ''}`);
    if (code === null || seen.has(code)) continue;
    seen.add(code);
    out.push(code);
    if (out.length >= max) break;
  }
  return out;
}
