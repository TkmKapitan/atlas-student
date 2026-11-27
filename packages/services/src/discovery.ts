/**
 * Finding the student's actual degree, instead of asking them to type it in (§16, §17).
 *
 * Until now every course in ATLAS was typed by hand: code, title, ECTS, then a syllabus PDF found
 * and downloaded and dropped on the Import screen so the weekly topics could be read out of it.
 * That is a planner's flow, not an academic system's, and it is the reason the most valuable
 * tables in the schema — the fourteen weeks of a course, its outcomes, its prerequisites — were
 * usually empty. A system whose whole claim is that it knows more about a term than the student
 * has time to track cannot start by making them fill in the term.
 *
 * The university publishes all of it, and not behind a login: `derskatalogu.deu.edu.tr` is the
 * Bologna information package the departments themselves maintain, served as plain JSON to the
 * client that draws the public pages. So this is a **reader**, not a crawler, and every property
 * below follows from that being a deliberate choice rather than a convenience.
 *
 * It read the static HTML archive at `debis.deu.edu.tr` until now, and the move is not tidying.
 * Adopting a course out of that archive produced fourteen weekly topics and
 * nothing else — no outcomes, no reading list, no exam weights, because those sections did not
 * parse and nothing said so. The same course out of this API arrives complete, including
 * `Midterm(%40)+Final(%60)`. A reader that silently returns two thirds of a course is
 * worse than one that fails.
 *
 *   **It fetches only what it was asked for, and only from one host.** Three endpoints, all built
 *   here, with a body built from a number the student picked — never a link followed out of a
 *   page. The host is an allowlist of one. A system that fetches whatever a page tells it to is a
 *   system whose egress policy is written by whoever edits that page.
 *
 *   **Nothing it finds is true yet.** A fetched page becomes a `source` and a `source_approval`
 *   in the `discovered` state — not a course. What the student sees is a list to tick, and only
 *   ticking creates anything. That is §16 exactly: a discovered fact is not authoritative until
 *   it is approved, and the catalogue is a very good source that is still only a source.
 *
 *   **The catalogue says what the programme offers, not what you take.** Nothing is ever adopted
 *   automatically, not even a compulsory first-year course, because "compulsory in the programme"
 *   and "you are enrolled in it this term" are different facts and only one of them is on the page.
 *
 *   **What it writes is attributed.** Every topic, outcome and resource carries the `source_id` of
 *   the page it came from, so when the lecturer's own syllabus later says the midterm is worth
 *   thirty per cent rather than forty, the existing conflict machinery has two attributed claims
 *   to put in front of the student rather than one silent overwrite.
 */

import { z } from 'zod';
import { ok, err, isErr, atlasError, type Result, type AtlasError } from '@atlas/contracts';
import { readCapped } from './safe-fetch.ts';
import { studentContext } from '@atlas/store';
import {
  BOLOGNA_HOST,
  bolognaUrls,
  programmeUrl,
  programmeIdFromUrl,
  allCoursesUrl,
  courseUrl,
  parseCourseIndex,
  searchCourseIndex,
  normaliseCourseCode,
  type CatalogueEntry,
  parseProgramme,
  parseProgrammeList,
  parseCourse,
  assessmentKind,
  type BolognaCourse,
  type CatalogueCourseDetail,
} from '@atlas/ingestion';
import type { AtlasApp } from './app.ts';
import { activeTerm, ensureTopicNode } from './setup.ts';
import { num, parseJson } from './util.ts';

/**
 * The one host this may talk to.
 *
 * An allowlist rather than a scheme check: `https://` only says the connection is encrypted, not
 * that the other end is the university. Adding a second university means adding an adapter and a
 * line here, deliberately, in a commit somebody can read.
 */
const ALLOWED_HOSTS: readonly string[] = [BOLOGNA_HOST];

/** A catalogue page is tens of kilobytes. Anything far larger is not what we asked for. */
const MAX_PAGE_BYTES = 4 * 1024 * 1024;

/** Long enough for a university server on a bad day, short enough not to hang a screen. */
const FETCH_TIMEOUT_MS = 20_000;

/**
 * Between one course page and the next.
 *
 * Adopting a semester means fetching a handful of pages in a row. A quarter of a second is
 * invisible to the student and keeps this unmistakably a reader rather than something the
 * university's logs would call a scraper.
 */
const BETWEEN_FETCHES_MS = 250;

const PROGRAMME_CACHE = 'discovery.programmes';

/**
 * How long the list of programmes is trusted. It was kept for ever once, and a new academic year
 * published on the site never reached the app: a week is short enough to notice a new year and
 * long enough not to fetch seven hundred rows every time a dropdown opens. "Refresh from Bologna"
 * bypasses it.
 */
const PROGRAMME_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// --- fetching ---------------------------------------------------------------------

interface Fetched {
  readonly url: string;
  readonly body: string;
  readonly status: number;
}

/**
 * One call to the information package.
 *
 * A POST with a JSON body where the endpoint wants one, which is how this API addresses a
 * programme and a course — and the body is built here from a number, never taken from anything a
 * page said. The allowlist is still a hostname, for the same reason as before: `https://` says the
 * connection is encrypted, not that the other end is the university.
 */
async function fetchApi(
  url: string,
  body?: Record<string, number>,
  maxBytes: number = MAX_PAGE_BYTES,
): Promise<Result<Fetched, AtlasError>> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return err(atlasError('validation_failed', 'that is not an address'));
  }

  if (parsed.protocol !== 'https:' || !ALLOWED_HOSTS.includes(parsed.hostname)) {
    return err(
      atlasError('validation_failed', `ATLAS only reads course catalogues from ${ALLOWED_HOSTS.join(', ')}`),
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(parsed.href, {
      signal: controller.signal,
      redirect: 'error',
      method: body === undefined ? 'GET' : 'POST',
      headers:
        body === undefined
          ? { accept: 'application/json' }
          : { accept: 'application/json', 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      return err(atlasError('provider_unavailable', `the catalogue answered ${response.status}`));
    }

    const payload = await readCapped(response, maxBytes);
    if (payload === null) {
      return err(atlasError('validation_failed', 'that answer is far larger than a catalogue page'));
    }

    return ok({ url: parsed.href, body: new TextDecoder('utf-8').decode(payload), status: response.status });
  } catch (e) {
    const aborted = e instanceof DOMException && e.name === 'AbortError';
    return err(
      atlasError('provider_unavailable', aborted ? 'the catalogue did not answer in time' : 'could not reach the catalogue', {
        retryable: true,
        cause: e,
      }),
    );
  } finally {
    clearTimeout(timer);
  }
}

const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

// --- programmes --------------------------------------------------------------------

export interface ProgrammeList {
  readonly programmes: readonly { id: string; name: string; path: string | null }[];
  /** True when this came from the copy kept after the first fetch. */
  readonly cached: boolean;
}

/**
 * Every degree programme the university publishes.
 *
 * One call and about seven hundred rows, covering every faculty and every level at once — where
 * the old archive needed a separate index page per level and could only ever show one of them. The
 * faculty path comes with each row, because "Matematik" exists three times at this university and
 * a list of identical names is a list nobody can choose from.
 *
 * Cached for a week: programme names do not change inside a term, and re-fetching an index every
 * time somebody opens a dropdown is the behaviour that gets a client blocked. `refresh` fetches now.
 */
export async function listProgrammes(app: AtlasApp, options: { refresh?: boolean } = {}): Promise<Result<ProgrammeList, AtlasError>> {
  const cached = readSetting<{ programmes: ProgrammeList['programmes']; fetchedAt?: number }>(app, PROGRAMME_CACHE);
  const fresh = cached?.fetchedAt !== undefined && Date.now() - cached.fetchedAt < PROGRAMME_CACHE_TTL_MS;
  if (!options.refresh && cached && cached.programmes.length > 0 && fresh) {
    return ok({ programmes: cached.programmes, cached: true });
  }

  const page = await fetchApi(bolognaUrls.programmes());
  if (isErr(page)) return page;

  const programmes = parseProgrammeList(page.value.body).map((p) => ({
    id: String(p.id),
    name: p.name,
    path: p.path,
  }));
  if (programmes.length === 0) {
    return err(
      atlasError('schema_violation', 'the catalogue listed no programmes — its shape may have changed'),
    );
  }

  writeSetting(app, PROGRAMME_CACHE, { programmes, fetchedAt: Date.now() });
  return ok({ programmes, cached: false });
}

export interface CatalogueRefresh {
  readonly programmes: number;
  readonly courses: number;
}

/**
 * "Refresh from Bologna": forget every copy kept of the catalogue and read it again now — the
 * programme list and the index of every course — so whatever the departments published since
 * (a new academic year, a changed weekly plan) is what the next search and the next adoption see.
 */
export async function refreshCatalogue(app: AtlasApp): Promise<Result<CatalogueRefresh, AtlasError>> {
  forgetCourseIndex();
  const programmes = await listProgrammes(app, { refresh: true });
  if (isErr(programmes)) return programmes;
  const index = await loadCourseIndex();
  if (isErr(index)) return index;
  return ok({ programmes: programmes.value.programmes.length, courses: index.value.length });
}

// --- one programme's courses ---------------------------------------------------------

export const coursesQuery = z.object({
  programmeId: z.string().regex(/^\d{1,8}$/, 'a programme id is a number'),
  programmeName: z.string().max(200).optional(),
});

export interface DiscoveredCourse extends BolognaCourse {
  /** True when a course with this code already exists, so the list can say so rather than duplicate. */
  readonly alreadyAdded: boolean;
}

export interface Discovery {
  readonly sourceId: string;
  readonly url: string;
  readonly programmeId: string;
  readonly programmeName: string | null;
  readonly courses: readonly DiscoveredCourse[];
  readonly note: string;
}

/**
 * Read a programme's teaching plan and record where it came from.
 *
 * The `source` is written before anything is shown, and its approval sits at `discovered`. If the
 * student closes the screen without ticking anything, what remains is an honest record that ATLAS
 * looked at a page on a date and was not asked to believe it.
 */
export async function discoverCourses(app: AtlasApp, input: unknown): Promise<Result<Discovery, AtlasError>> {
  const parsed = coursesQuery.safeParse(input);
  if (!parsed.success) {
    return err(atlasError('validation_failed', 'that is not a programme', { cause: parsed.error }));
  }
  const programmeId = Number(parsed.data.programmeId);

  const page = await fetchApi(bolognaUrls.programme(), { ogrBirimKod: programmeId });
  if (isErr(page)) return page;

  const plan = parseProgramme(page.value.body);
  if (plan === null || plan.courses.length === 0) {
    return err(
      atlasError('schema_violation', 'no courses were found for that programme — its shape may have changed'),
    );
  }

  // The address the *student* would visit, not the API endpoint that was actually called. A source
  // exists to be checked by a person, and nobody can check a POST body.
  const url = programmeUrl(programmeId);
  const source = recordSource(app, {
    url,
    status: page.value.status,
    title: plan.name ?? parsed.data.programmeName ?? `DEÜ programme ${programmeId}`,
  });
  if (isErr(source)) return source;

  const existing = new Set(
    app.store
      .repo('course')
      .findAll()
      .map((row) => String(row.code ?? '').trim().toLocaleUpperCase('tr'))
      .filter((code) => code.length > 0),
  );

  const courses = plan.courses;

  return ok({
    sourceId: source.value,
    url,
    programmeId: String(programmeId),
    programmeName: plan.name ?? parsed.data.programmeName ?? null,
    courses: courses.map((course) => ({ ...course, alreadyAdded: existing.has(course.code) })),
    note:
      `${courses.length} courses are listed for this programme. The catalogue says what the programme ` +
      'offers, not what you are taking — tick the ones that are yours.',
  });
}

// --- adopting -------------------------------------------------------------------------

export const adoptInput = z.object({
  sourceId: z.string().min(1).max(64),
  courses: z
    .array(
      z.object({
        code: z.string().min(1).max(20),
        name: z.string().min(1).max(200),
        ects: z.number().nullable().default(null),
        /** The pair that addresses a course in the package. Both are the catalogue's own numbers. */
        ogrBirimKod: z.number().int().min(1).max(99_999_999),
        dersKod: z.number().int().min(1).max(99_999_999),
      }),
    )
    .min(1)
    .max(20),
});

export interface AdoptedCourse {
  readonly code: string;
  readonly courseId: string | null;
  readonly topics: number;
  readonly outcomes: number;
  readonly resources: number;
  readonly assessments: number;
  readonly prerequisites: number;
  readonly note: string;
}

export interface AdoptionReport {
  readonly adopted: readonly AdoptedCourse[];
  readonly line: string;
}

/**
 * Turn ticked rows into real courses, with everything the catalogue knows about them.
 *
 * One call per course, because that is where the fourteen weeks live — the teaching plan carries
 * only codes and credits. A course whose page cannot be read still becomes a course, with a note
 * saying what is missing: a title and an ECTS value is worth more than nothing, and a silent
 * partial success is worth less than nothing.
 */
export async function adoptCourses(app: AtlasApp, input: unknown): Promise<Result<AdoptionReport, AtlasError>> {
  const parsed = adoptInput.safeParse(input);
  if (!parsed.success) {
    return err(atlasError('validation_failed', 'that is not a list of courses', { cause: parsed.error }));
  }
  const { sourceId, courses } = parsed.data;

  const source = app.store.repo('source').findById(sourceId);
  if (!source) return err(atlasError('not_found', 'that discovery is no longer on file'));

  const term = activeTerm(app);
  const adopted: AdoptedCourse[] = [];

  for (const [index, wanted] of courses.entries()) {
    if (index > 0) await pause(BETWEEN_FETCHES_MS);

    let detail: CatalogueCourseDetail | null = null;
    let note = '';

    const page = await fetchApi(bolognaUrls.course(), {
      ogrBirimKod: wanted.ogrBirimKod,
      dersKod: wanted.dersKod,
    });
    if (isErr(page)) {
      note = `Added, but its catalogue page could not be read (${page.error.message}).`;
    } else {
      detail = parseCourse(page.value.body);
      if (detail === null) {
        note = 'Added, but the catalogue published nothing for it, so there are no weekly topics.';
      }
    }

    const written = writeCourse(app, {
      sourceId,
      termId: term?.id ?? null,
      code: wanted.code,
      name: detail?.name ?? wanted.name,
      ects: detail?.ects ?? wanted.ects,
      detail,
    });

    if (isErr(written)) {
      adopted.push({
        code: wanted.code,
        courseId: null,
        topics: 0,
        outcomes: 0,
        resources: 0,
        assessments: 0,
        prerequisites: 0,
        note: written.error.message,
      });
      continue;
    }

    const unparsed = detail?.unparsedGrading ?? [];
    adopted.push({
      ...written.value,
      code: wanted.code,
      note:
        note.length > 0
          ? note
          : unparsed.length > 0
            ? `Added. Part of the grading scheme was not understood (${unparsed.join(', ')}), so check the weights.`
            : 'Added.',
    });
  }

  approveSource(app, sourceId, `${adopted.filter((a) => a.courseId !== null).length} courses adopted`);

  const made = adopted.filter((a) => a.courseId !== null).length;
  const topics = adopted.reduce((sum, a) => sum + a.topics, 0);

  return ok({
    adopted,
    line:
      made === 0
        ? 'Nothing was added.'
        : `${made} course${made === 1 ? '' : 's'} added, ${topics} weekly topics between them.`,
  });
}

// --- one course, by what the student types -------------------------------------------------

/**
 * The index of every course is 14 MB, so it is fetched once and kept.
 *
 * In memory rather than in the database on purpose. It is public, rebuildable, and the same for
 * every student at the university — putting it in `setting` would push fourteen megabytes of
 * somebody else's catalogue through the encrypted backup every ten minutes, forever. A restart
 * costs one re-download on the next search, which is the right price for that.
 */
let courseIndex: { entries: readonly CatalogueEntry[]; loadedAt: number } | null = null;
let courseIndexLoading: Promise<Result<readonly CatalogueEntry[], AtlasError>> | null = null;

/** A day: the package changes when departments publish, which is a few times a term. */
const COURSE_INDEX_TTL_MS = 24 * 60 * 60 * 1000;

/** The index really is fourteen megabytes; this is the one call allowed to be that large. */
const COURSE_INDEX_MAX_BYTES = 40 * 1024 * 1024;

/** For tests (which stub `fetch`) and for "Refresh from Bologna": the next search reads the index again. */
export function forgetCourseIndex(): void {
  courseIndex = null;
  courseIndexLoading = null;
}

async function loadCourseIndex(): Promise<Result<readonly CatalogueEntry[], AtlasError>> {
  if (courseIndex !== null && Date.now() - courseIndex.loadedAt < COURSE_INDEX_TTL_MS) {
    return ok(courseIndex.entries);
  }
  // Two searches typed in quick succession must not start two 14 MB downloads.
  if (courseIndexLoading !== null) return courseIndexLoading;

  courseIndexLoading = (async () => {
    const page = await fetchApi(allCoursesUrl(), undefined, COURSE_INDEX_MAX_BYTES);
    if (isErr(page)) return page;
    const entries = parseCourseIndex(page.value.body);
    if (entries.length === 0) {
      return err(atlasError('schema_violation', 'the catalogue listed no courses — its shape may have changed'));
    }
    courseIndex = { entries, loadedAt: Date.now() };
    return ok(entries);
  })();

  try {
    return await courseIndexLoading;
  } finally {
    courseIndexLoading = null;
  }
}

/**
 * Programmes the student has already read courses from.
 *
 * Recovered from the sources on file rather than stored separately: a programme page ATLAS read
 * and the student then adopted from is exactly the evidence of which programme is theirs.
 */
function ownProgrammes(app: AtlasApp): number[] {
  const rows = app.store.db.all<{ uri: unknown }>(
    `SELECT uri FROM source WHERE deleted_at IS NULL AND domain = ? AND uri LIKE '%/program?%'`,
    [BOLOGNA_HOST],
  );
  const ids = new Set<number>();
  for (const row of rows) {
    const id = programmeIdFromUrl(String(row.uri ?? ''));
    if (id !== null) ids.add(id);
  }
  return [...ids];
}

function existingCodes(app: AtlasApp): Set<string> {
  return new Set(
    app.store
      .repo('course')
      .findAll()
      .map((row) => normaliseCourseCode(String(row.code ?? '')) ?? String(row.code ?? '').trim().toLocaleUpperCase('tr'))
      .filter((code) => code.length > 0),
  );
}

export interface CatalogueHit extends CatalogueEntry {
  readonly alreadyAdded: boolean;
}

export const catalogueSearchInput = z.object({
  query: z.string().min(1).max(120),
});

/**
 * Find a course in the university's catalogue by its code or its name.
 *
 * This is what "add a course" is now. Typing `MAT 2051` or `analiz` into a box and choosing a row
 * brings the course with its weeks, outcomes, reading and exam weights; typing a title and a code
 * into two fields brought a title and a code, and left the fourteen weeks to be found and typed
 * later — which in practice meant never.
 */
export async function searchCatalogue(app: AtlasApp, input: unknown): Promise<Result<CatalogueHit[], AtlasError>> {
  const parsed = catalogueSearchInput.safeParse(input);
  if (!parsed.success) {
    return err(atlasError('validation_failed', 'type a course code or name', { cause: parsed.error }));
  }

  const index = await loadCourseIndex();
  if (isErr(index)) return index;

  const have = existingCodes(app);
  return ok(
    searchCourseIndex(index.value, parsed.data.query, { preferProgrammes: ownProgrammes(app), limit: 25 }).map(
      (entry) => ({ ...entry, alreadyAdded: have.has(entry.code) }),
    ),
  );
}

/**
 * The catalogue rows for course codes a document mentioned, best first.
 *
 * Fails soft by design. It is asked on behalf of a document that has already been stored and
 * routed; a catalogue that is down must make the answer less helpful, never make it an error.
 */
export async function catalogueByCodes(app: AtlasApp, codes: readonly string[]): Promise<CatalogueHit[]> {
  if (codes.length === 0) return [];
  const index = await loadCourseIndex();
  if (isErr(index)) return [];

  const preferred = ownProgrammes(app);
  const have = existingCodes(app);
  const out: CatalogueHit[] = [];

  for (const code of codes) {
    const best = searchCourseIndex(index.value, code, { preferProgrammes: preferred, limit: 1 })[0];
    if (best !== undefined) out.push({ ...best, alreadyAdded: have.has(best.code) });
  }
  return out;
}

export const catalogueCourseInput = z.object({
  ogrBirimKod: z.number().int().min(1).max(99_999_999),
  dersKod: z.number().int().min(1).max(99_999_999),
});

/**
 * Add one course straight from the catalogue, with everything it publishes.
 *
 * Records the course's own page as the source — not a programme — because that is what was read,
 * and approves it in the same motion: choosing a row out of a search *is* the student saying
 * "this one is mine", which is the whole of what §16 asks for.
 */
export async function addFromCatalogue(
  app: AtlasApp,
  input: unknown,
): Promise<Result<AdoptionReport, AtlasError>> {
  const parsed = catalogueCourseInput.safeParse(input);
  if (!parsed.success) {
    return err(atlasError('validation_failed', 'that is not a catalogue course', { cause: parsed.error }));
  }
  const { ogrBirimKod, dersKod } = parsed.data;

  const page = await fetchApi(bolognaUrls.course(), { ogrBirimKod, dersKod });
  if (isErr(page)) return page;
  const detail = parseCourse(page.value.body);
  if (detail === null || detail.name === null) {
    return err(atlasError('not_found', 'the catalogue has nothing published for that course'));
  }

  const source = recordSource(app, {
    url: courseUrl(ogrBirimKod, dersKod),
    status: page.value.status,
    title: `${detail.code ?? ''} ${detail.name}`.trim(),
  });
  if (isErr(source)) return source;

  return adoptCourses(app, {
    sourceId: source.value,
    courses: [
      {
        code: detail.code ?? `${ogrBirimKod}-${dersKod}`,
        name: detail.name,
        ects: detail.ects,
        ogrBirimKod,
        dersKod,
      },
    ],
  });
}

/**
 * What one course link points at, without adopting it.
 *
 * For "add anything": a pasted link to a single course is answered with that course, to confirm
 * with one tick, rather than silently creating it — the same rule as a whole programme.
 */
export async function peekCatalogueCourse(
  app: AtlasApp,
  ref: { ogrBirimKod: number; dersKod: number },
): Promise<Result<{ sourceId: string; hit: CatalogueHit; programme: string | null }, AtlasError>> {
  const page = await fetchApi(bolognaUrls.course(), { ogrBirimKod: ref.ogrBirimKod, dersKod: ref.dersKod });
  if (isErr(page)) return page;
  const detail = parseCourse(page.value.body);
  if (detail === null || detail.name === null) {
    return err(atlasError('not_found', 'the catalogue has nothing published for that course'));
  }

  const code = detail.code ?? `${ref.ogrBirimKod}-${ref.dersKod}`;
  const source = recordSource(app, {
    url: courseUrl(ref.ogrBirimKod, ref.dersKod),
    status: page.value.status,
    title: `${code} ${detail.name}`,
  });
  if (isErr(source)) return source;

  return ok({
    sourceId: source.value,
    programme: null,
    hit: {
      ogrBirimKod: ref.ogrBirimKod,
      dersKod: ref.dersKod,
      code,
      name: detail.name,
      nameEn: null,
      programme: null,
      path: null,
      alreadyAdded: existingCodes(app).has(normaliseCourseCode(code) ?? code),
    },
  });
}

interface WriteInput {
  readonly sourceId: string;
  readonly termId: string | null;
  readonly code: string;
  readonly name: string;
  readonly ects: number | null;
  readonly detail: CatalogueCourseDetail | null;
}

type Written = Omit<AdoptedCourse, 'code' | 'note'>;

/**
 * Write one course and everything hanging off it, in a single transaction.
 *
 * Additive and idempotent by title: adopting the same programme twice tops up what is missing
 * rather than duplicating a degree. That matters because the obvious second use of this screen is
 * "I ticked the wrong ones, let me go back".
 */
function writeCourse(app: AtlasApp, input: WriteInput): Result<Written, AtlasError> {
  const ctx = studentContext(app.now);
  const out = { courseId: null as string | null, topics: 0, outcomes: 0, resources: 0, assessments: 0, prerequisites: 0 };

  return app.store.transaction(() => {
    const existing = app.store
      .repo('course')
      .findAll()
      .find((row) => String(row.code ?? '').trim().toLocaleUpperCase('tr') === input.code);

    let courseId: string;
    if (existing) {
      courseId = String(existing.id);
    } else {
      const created = app.store.repo('course').insert(ctx, {
        term_id: input.termId,
        code: input.code,
        title: input.name,
        ects: input.ects,
        instructor: input.detail?.coordinator ?? null,
        description: input.detail?.objective ?? null,
      } as never);
      if (isErr(created)) return created;
      courseId = String(created.value.id);
    }
    out.courseId = courseId;

    const detail = input.detail;
    if (detail === null) return ok(out);

    /*
     * Topics, keyed on the **week and** the title.
     *
     * Every other import in this system matches topics by title alone, which is right for a
     * syllabus PDF where a repeated heading means the same section. It is wrong here, and a drill
     * caught it: a course that spends weeks three, four and five on "Fonksiyonlar, Bağıntılar"
     * collapsed to one topic, and a fourteen-week term arrived as seven. Nothing errored — the
     * course simply had half of itself, which is the kind of loss that only shows up when a
     * student wonders why the plan ran out in November.
     *
     * A topic is a week's work, so the week is part of its identity. Adopting twice still writes
     * once, which is the property the key exists for.
     */
    const haveTopics = new Set(
      app.store
        .repo('syllabus_topic')
        .findOrThrow({ course_id: courseId })
        .map((t) => `${num(t.week_no)}|${key(String(t.title))}`),
    );
    for (const week of detail.weeks) {
      const topicKey = `${week.weekNo}|${key(week.title)}`;
      if (haveTopics.has(topicKey)) continue;
      const made = app.store.repo('syllabus_topic').insert(ctx, {
        course_id: courseId,
        week_no: week.weekNo,
        ord: week.weekNo,
        title: week.title,
        source_id: input.sourceId,
      } as never);
      if (!isErr(made)) {
        haveTopics.add(topicKey);
        out.topics++;
        // Without its node a topic is a line of text: no mastery, no study, no practice paper.
        ensureTopicNode(app, String(made.value.id));
      }
    }

    const haveOutcomes = new Set(
      app.store.repo('course_outcome').findOrThrow({ course_id: courseId }).map((o) => key(String(o.text))),
    );
    for (const [i, text] of detail.outcomes.entries()) {
      if (haveOutcomes.has(key(text))) continue;
      const made = app.store.repo('course_outcome').insert(ctx, {
        course_id: courseId,
        ord: i + 1,
        text,
        source_id: input.sourceId,
      } as never);
      if (!isErr(made)) {
        haveOutcomes.add(key(text));
        out.outcomes++;
      }
    }

    const haveResources = new Set(
      app.store.repo('course_resource').findOrThrow({ course_id: courseId }).map((r) => key(String(r.title))),
    );
    for (const title of detail.resources) {
      if (haveResources.has(key(title))) continue;
      const made = app.store.repo('course_resource').insert(ctx, {
        course_id: courseId,
        kind: 'reading',
        title: title.slice(0, 300),
        is_required: 0,
        source_id: input.sourceId,
      } as never);
      if (!isErr(made)) {
        haveResources.add(key(title));
        out.resources++;
      }
    }

    // Prerequisites arrive as codes. The course they name may not be adopted yet, so the text is
    // kept either way and the link is made when both ends exist.
    const havePrereqs = new Set(
      app.store
        .repo('course_prerequisite')
        .findOrThrow({ course_id: courseId })
        .map((p) => key(String(p.prereq_text ?? ''))),
    );
    for (const text of detail.prerequisites) {
      if (havePrereqs.has(key(text))) continue;
      const target = app.store
        .repo('course')
        .findAll()
        .find((row) => String(row.code ?? '').trim().toLocaleUpperCase('tr') === text);
      const made = app.store.repo('course_prerequisite').insert(ctx, {
        course_id: courseId,
        prereq_course_id: target ? String(target.id) : null,
        prereq_text: text,
      } as never);
      if (!isErr(made)) {
        havePrereqs.add(key(text));
        out.prerequisites++;
      }
    }

    // Exam weights, with no date: the catalogue states what a midterm is worth, never when it is,
    // and a guessed exam date is the one thing a student cannot afford to be told wrongly (§34).
    const haveAssessments = new Set(
      app.store.repo('assessment').findOrThrow({ course_id: courseId }).map((a) => key(String(a.title))),
    );
    for (const assessment of detail.assessments) {
      if (haveAssessments.has(key(assessment.name))) continue;
      // Some packages put a paragraph of grading policy where the exam's name goes. Not an exam.
      if (assessment.name.length > 60 && assessment.name.split(/\s+/).length > 8) continue;
      const made = app.store.repo('assessment').insert(ctx, {
        course_id: courseId,
        kind: assessmentKind(assessment.name) === 'other' ? 'quiz' : assessmentKind(assessment.name),
        title: assessment.name,
        weight_pct: assessment.weightPct,
        scheduled_at: null,
        is_date_confirmed: 0,
        source_id: input.sourceId,
      } as never);
      if (!isErr(made)) {
        haveAssessments.add(key(assessment.name));
        out.assessments++;
      }
    }

    return ok(out);
  });
}

const key = (text: string): string => text.toLocaleLowerCase('tr').replace(/\s+/g, ' ').trim();

// --- the record of where things came from ----------------------------------------------

/**
 * A page ATLAS read, and the fact that reading it was not the same as believing it.
 *
 * `is_official` and the trust score are set here because the domain is the evidence: this is the
 * university's own publication, which is the strongest claim any source about a course can have —
 * and still not a claim that overrides the student.
 */
function recordSource(
  app: AtlasApp,
  input: { url: string; status: number; title: string },
): Result<string, AtlasError> {
  const ctx = studentContext(app.now);

  const existing = app.store.repo('source').findOne({ uri: input.url });
  const values = {
    kind: 'discovery',
    uri: input.url,
    domain: BOLOGNA_HOST,
    title: input.title.slice(0, 200),
    retrieved_at: app.now,
    http_status: input.status,
    trust_score: 0.95,
    is_official: 1,
    notes: 'Read from the university’s own information package.',
  };

  const saved = existing
    ? app.store.repo('source').update(ctx, String(existing.id), values as never)
    : app.store.repo('source').insert(ctx, values as never);
  if (isErr(saved)) return saved;

  const sourceId = String(saved.value.id);

  if (!app.store.repo('source_approval').findOne({ source_id: sourceId })) {
    app.store.repo('source_approval').insert(ctx, {
      source_id: sourceId,
      state: 'discovered',
    } as never);
  }

  // The signals that justify the trust score, recorded rather than implied — so a future source
  // with a different domain can be scored by the same visible rules.
  app.store.db.run(
    `INSERT INTO source_trust_signal (id, source_id, signal, value, weight, observed_at)
     VALUES (lower(hex(randomblob(16))), ?, 'official_domain', ?, 0.6, ?)`,
    [sourceId, BOLOGNA_HOST, app.now],
  );
  app.store.db.run(
    `INSERT INTO source_trust_signal (id, source_id, signal, value, weight, observed_at)
     VALUES (lower(hex(randomblob(16))), ?, 'publisher', 'university', 0.35, ?)`,
    [sourceId, app.now],
  );

  return ok(sourceId);
}

function approveSource(app: AtlasApp, sourceId: string, reason: string): void {
  const row = app.store.repo('source_approval').findOne({ source_id: sourceId });
  if (!row) return;
  app.store.repo('source_approval').update(studentContext(app.now), String(row.id), {
    state: 'approved',
    decided_by: 'student',
    decided_at: app.now,
    reason: reason.slice(0, 300),
  } as never);
}

export interface SourceRecord {
  readonly id: string;
  readonly title: string;
  readonly uri: string | null;
  readonly domain: string | null;
  readonly retrievedAt: string | null;
  readonly official: boolean;
  readonly trust: number | null;
  readonly state: string;
}

/** What ATLAS has read, and what it was told to do about each one. */
export function listSources(app: AtlasApp): SourceRecord[] {
  return app.store.db
    .all<Record<string, unknown>>(
      `SELECT s.id, s.title, s.uri, s.domain, s.retrieved_at, s.is_official, s.trust_score,
              COALESCE(a.state, 'discovered') AS state
         FROM source s
    LEFT JOIN source_approval a ON a.source_id = s.id AND a.deleted_at IS NULL
        WHERE s.deleted_at IS NULL
     ORDER BY s.retrieved_at DESC NULLS LAST, s.created_at DESC
        LIMIT 100`,
    )
    .map((row) => ({
      id: String(row.id),
      title: String(row.title ?? 'untitled'),
      uri: row.uri === null || row.uri === undefined ? null : String(row.uri),
      domain: row.domain === null || row.domain === undefined ? null : String(row.domain),
      retrievedAt: row.retrieved_at === null || row.retrieved_at === undefined ? null : String(row.retrieved_at),
      official: num(row.is_official) === 1,
      trust: row.trust_score === null || row.trust_score === undefined ? null : num(row.trust_score),
      state: String(row.state),
    }));
}

// --- settings ---------------------------------------------------------------------------

function readSetting<T>(app: AtlasApp, key: string): T | null {
  const row = app.store.db.get<{ value_json: string }>('SELECT value_json FROM setting WHERE key = ?', [key]);
  return parseJson<T | null>(row?.value_json, null);
}

function writeSetting(app: AtlasApp, key: string, value: unknown): void {
  app.store.db.run(
    `INSERT INTO setting (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    [key, JSON.stringify(value), app.now],
  );
}
