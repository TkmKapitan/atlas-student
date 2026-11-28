/**
 * One place to put anything, and the machine works out what it is.
 *
 * The Import screen used to demand that the student answer the hard question before doing the easy
 * one: pick the course, *then* drop the file. That is backwards. Which course a syllabus belongs to
 * is written on the syllabus; making somebody read it and choose from a dropdown is asking them to
 * do the machine's job, and it is the reason documents ended up filed under "no course — just
 * store it" and never looked at again.
 *
 * So: give it a file or an address. It reads it, works out what it is about, files it, and then
 * does the things that follow from what it found — the plan, the wake-up time, the notices. The
 * whole chain, not the first link.
 *
 * Three decisions shape this file.
 *
 *   **It asks when it is not sure.** The routing engine returns a confidence, and anything short of
 *   confident stops and puts the candidates in front of the student. A document filed against the
 *   wrong course does not look like an error; it looks like a course that has quietly acquired
 *   somebody else's exam weights, and that is discovered in the week of the exam.
 *
 *   **A date read out of prose is recorded and marked unconfirmed.** Until now those were thrown
 *   away, on the grounds that a model reading "the midterm is on the 12th" has not established
 *   anything (§34). True, and useless: the exam belongs in the calendar. The compromise
 *   is that it goes in with `is_date_confirmed = 0`, everything downstream treats it as provisional,
 *   and a notice asks for one click to confirm. A visible guess beats a silent omission; a silent
 *   guess beats neither.
 *
 *   **Fetching a URL is not the same as browsing.** The address is fetched once, by this machine,
 *   at the moment the student pastes it — and every address that resolves inside this network is
 *   refused. The core listens on `0.0.0.0` so a phone can reach it, which means an unguarded
 *   fetcher is a way to make this machine read its own private services and hand back the answer.
 */

import { z } from 'zod';
import { safeFetch, FetchRefused } from './safe-fetch.ts';
import { ok, err, isErr, atlasError, type Result, type AtlasError } from '@atlas/contracts';
import { studentContext } from '@atlas/store';
import { routeToCourse, type CourseCandidate, type Routing } from '@atlas/kernel';
import {
  documentChunks,
  programmeIdFromUrl,
  courseRefFromUrl,
  courseUrl,
  courseCodesIn,
  normaliseCourseCode,
  extractSyllabus,
} from '@atlas/ingestion';
import type { AtlasApp } from './app.ts';
import { extractFromDocument, importDocument, type ExtractionSummary, type ImportDocumentResult } from './documents.ts';
import { ocrStatus } from './ocr.ts';
import { buildMission } from './mission.ts';
import { syncAlarms } from './travel.ts';
import { sweepNotices } from './notifications.ts';
import { discoverCourses, peekCatalogueCourse, catalogueByCodes, addFromCatalogue } from './discovery.ts';
import { gatherIntel, describeFound } from './intel.ts';
import { num } from './util.ts';

/** A web page is not a video. Anything much larger than this was not what was asked for. */
const MAX_FETCH_BYTES = 25 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 25_000;

/** How much of the document the router reads. The first pages carry the identifying matter. */
const ROUTING_CHARS = 200_000;
/** A handout or an announcement is read for exam intel; a book is not. */
const MAX_INTEL_PAGES = 30;

// --- fetching an address ---------------------------------------------------------------

export const urlIntake = z.object({
  url: z.string().url().max(2000),
});

interface FetchedPage {
  readonly url: string;
  readonly bytes: Uint8Array;
  readonly filename: string;
  readonly contentType: string;
}

/**
 * Read a pasted address. Every hop of a redirect and the connection itself are checked against
 * private addresses (`safe-fetch.ts`): a public page cannot send this process to itself, the
 * router, or the cloud metadata address — not by redirecting, not by resolving twice.
 */
async function fetchAddress(rawUrl: string): Promise<Result<FetchedPage, AtlasError>> {
  try {
    const page = await safeFetch(rawUrl, { maxBytes: MAX_FETCH_BYTES, timeoutMs: FETCH_TIMEOUT_MS, accept: 'text/html,application/pdf,text/plain,*/*' });
    if (page.bytes.byteLength === 0) return err(atlasError('validation_failed', 'that address returned nothing'));
    const url = new URL(page.url);
    return ok({ url: page.url, bytes: page.bytes, filename: filenameFor(url, page.contentType), contentType: page.contentType });
  } catch (e) {
    if (!(e instanceof FetchRefused)) return err(atlasError('provider_unavailable', 'could not reach that address', { retryable: true, cause: e }));
    const code = e.reason === 'private' ? 'forbidden' : e.reason === 'scheme' || e.reason === 'credentials' || e.reason === 'too_large' || e.reason === 'redirects' ? 'validation_failed' : 'provider_unavailable';
    return err(atlasError(code, e.message, { retryable: e.reason === 'timeout' || e.reason === 'network' }));
  }
}

/** A name for the stored document. The extension decides how it is parsed, so it has to be right. */
function filenameFor(url: URL, contentType: string): string {
  const last = url.pathname.split('/').filter(Boolean).pop() ?? '';
  if (/\.(pdf|docx|pptx|html?|txt|md|png|jpe?g)$/i.test(last)) return last.slice(0, 120);

  const extension = contentType === 'application/pdf' ? 'pdf' : contentType === 'text/plain' ? 'txt' : 'html';
  const stem = (last.length > 0 ? last : url.hostname).replace(/[^\w.-]+/g, '-').slice(0, 80);
  return `${stem || 'page'}.${extension}`;
}

// --- the intake ---------------------------------------------------------------------------

export interface IntakeCandidate {
  readonly courseId: string;
  readonly code: string | null;
  readonly title: string;
  readonly score: number;
  readonly why: readonly string[];
}

/**
 * A programme the pasted address turned out to be, rather than a document.
 *
 * Carried on the intake result instead of being a separate endpoint, because from where the
 * student stands it is one action: they pasted a link into the box that takes anything, and what
 * came back is what that link was. Making them notice that a catalogue link belongs on a different
 * screen is exactly the kind of "do the machine's job first" this screen exists to abolish.
 */
export interface IntakeProgramme {
  readonly sourceId: string;
  readonly programmeId: string;
  readonly programmeName: string | null;
  readonly courses: readonly {
    code: string;
    name: string;
    semester: 'fall' | 'spring' | null;
    compulsory: boolean;
    ects: number | null;
    ogrBirimKod: number;
    dersKod: number;
    alreadyAdded: boolean;
  }[];
}

export interface IntakeResult {
  /** Null for a catalogue address, which creates courses rather than storing a file. */
  readonly documentId: string | null;
  readonly filename: string;
  readonly source: 'file' | 'url';
  readonly url: string | null;
  /**
   * `filed` when it was confident; `needs_course` when it is asking; `stored` when nothing fit;
   * `needs_ocr` when there was nothing to search yet because the pages have not been read;
   * `catalogue` when the address was a programme and the answer is a list of courses to tick.
   */
  readonly state: 'filed' | 'needs_course' | 'stored' | 'needs_ocr' | 'catalogue';
  readonly courseId: string | null;
  readonly courseTitle: string | null;
  /** Why it chose, or why it could not. Always shown — a silent filing is an unauditable one. */
  readonly reason: string;
  readonly candidates: readonly IntakeCandidate[];
  readonly summary: ExtractionSummary | null;
  /** Set only when `state` is `catalogue`. Nothing is created until the student ticks. */
  readonly programme: IntakeProgramme | null;
  /**
   * Courses the document names that are in the university's catalogue but not in ATLAS.
   *
   * The case "add a course from its syllabus" turns on. A syllabus for a course the student has
   * not added cannot be routed — there is nothing to route it to — but its first page almost
   * always carries the course code, and the code is a row in the catalogue. So the answer is not
   * "stored, nothing matched" but "this is MAT 2051 — add it, and file this under it". Empty when
   * there is nothing to offer or the catalogue could not be reached.
   */
  readonly catalogueMatches: readonly IntakeCatalogueMatch[];
  /** What changed because of it: the plan, the alarms, the notices. */
  readonly followUp: readonly string[];
}

export interface IntakeCatalogueMatch {
  readonly ogrBirimKod: number;
  readonly dersKod: number;
  readonly code: string;
  readonly name: string;
  readonly programme: string | null;
}

export const fileIntake = z.object({
  filename: z.string().min(1).max(200),
  /** Set only when the student already knows; normally absent, which is the point of the screen. */
  courseId: z.string().max(64).nullable().default(null),
});

/** Take a file the student dropped, with no course chosen. */
export async function intakeFile(
  app: AtlasApp,
  input: { data: Uint8Array; filename: string; courseId?: string | null },
): Promise<Result<IntakeResult, AtlasError>> {
  return receive(app, {
    data: input.data,
    filename: input.filename,
    courseId: input.courseId ?? null,
    source: 'file',
    url: null,
  });
}

/** Take an address the student pasted. */
export async function intakeUrl(app: AtlasApp, input: unknown): Promise<Result<IntakeResult, AtlasError>> {
  const parsed = urlIntake.safeParse(input);
  if (!parsed.success) {
    return err(atlasError('validation_failed', 'that is not an address', { cause: parsed.error }));
  }

  /*
   * A programme page is not a document, and downloading it as one is what used to happen: the
   * catalogue is an Angular application, so what arrived was the same sixty-nine kilobytes of
   * bootstrap HTML for every programme in the university, with no course named anywhere in it.
   * Stored, routed against nothing, and reported as "nothing in it names a course" — correctly,
   * and uselessly.
   *
   * So this is checked first, and by the address alone, before a single byte is fetched.
   */
  const programmeId = programmeIdFromUrl(parsed.data.url);
  if (programmeId !== null) return readCatalogue(app, programmeId);

  const courseRef = courseRefFromUrl(parsed.data.url);
  if (courseRef !== null) return readCatalogueCourse(app, courseRef);

  const fetched = await fetchAddress(parsed.data.url);
  if (isErr(fetched)) return fetched;

  return receive(app, {
    data: fetched.value.bytes,
    filename: fetched.value.filename,
    courseId: null,
    source: 'url',
    url: fetched.value.url,
  });
}

/**
 * A programme address, turned into a list of courses to tick.
 *
 * Delegates to the discovery reader rather than fetching here: that is where the catalogue's host
 * allowlist and its `source` bookkeeping already live, and a second copy of either is a second
 * place for them to drift. What this adds is only the framing — the same result shape the rest of
 * this screen speaks.
 */
async function readCatalogue(app: AtlasApp, programmeId: number): Promise<Result<IntakeResult, AtlasError>> {
  const found = await discoverCourses(app, { programmeId: String(programmeId) });
  if (isErr(found)) return found;

  const { sourceId, programmeName, courses } = found.value;
  const already = courses.filter((c) => c.alreadyAdded).length;

  return ok({
    documentId: null,
    filename: programmeName ?? `Programme ${programmeId}`,
    source: 'url',
    url: found.value.url,
    state: 'catalogue',
    courseId: null,
    courseTitle: null,
    reason:
      `That address is a programme in your university's course catalogue, so ATLAS read the ` +
      `programme instead of saving the page. ${courses.length} courses are listed` +
      (already > 0 ? `, ${already} of which you already have` : '') +
      '. The catalogue says what the programme offers, not what you are taking — tick the ones ' +
      'that are yours.',
    candidates: [],
    summary: null,
    programme: {
      sourceId,
      programmeId: found.value.programmeId,
      programmeName,
      courses: courses.map((c) => ({
        code: c.code,
        name: c.name,
        semester: c.semester,
        compulsory: c.compulsory,
        ects: c.ects,
        ogrBirimKod: c.ogrBirimKod,
        dersKod: c.dersKod,
        alreadyAdded: c.alreadyAdded,
      })),
    },
    catalogueMatches: [],
    followUp: [],
  });
}

/**
 * A link to one course, answered with that one course to confirm.
 *
 * The same shape as a programme with a single row, deliberately: one screen, one tick-and-add
 * motion, whether the student pasted their whole degree or one elective.
 */
async function readCatalogueCourse(
  app: AtlasApp,
  ref: { ogrBirimKod: number; dersKod: number },
): Promise<Result<IntakeResult, AtlasError>> {
  const found = await peekCatalogueCourse(app, ref);
  if (isErr(found)) return found;
  const { hit, sourceId } = found.value;

  return ok({
    documentId: null,
    filename: `${hit.code} ${hit.name}`,
    source: 'url',
    url: courseUrl(ref.ogrBirimKod, ref.dersKod),
    state: 'catalogue',
    courseId: null,
    courseTitle: null,
    reason: hit.alreadyAdded
      ? `That address is ${hit.code} in your university's course catalogue, and you already have it. ` +
        'Adding it again tops up anything missing rather than duplicating it.'
      : `That address is ${hit.code} in your university's course catalogue. Tick it to add it with ` +
        'its weekly topics, outcomes, reading and exam weights.',
    candidates: [],
    summary: null,
    programme: {
      sourceId,
      programmeId: String(ref.ogrBirimKod),
      programmeName: `${hit.code} ${hit.name}`,
      courses: [
        {
          code: hit.code,
          name: hit.name,
          semester: null,
          compulsory: true,
          ects: null,
          ogrBirimKod: ref.ogrBirimKod,
          dersKod: ref.dersKod,
          alreadyAdded: hit.alreadyAdded,
        },
      ],
    },
    catalogueMatches: [],
    followUp: [],
  });
}

interface ReceiveInput {
  readonly data: Uint8Array;
  readonly filename: string;
  readonly courseId: string | null;
  readonly source: 'file' | 'url';
  readonly url: string | null;
}

/**
 * Store it, work out what it is, and act on it.
 *
 * Stored first, always. Whatever the routing decides, the student's file is on this machine before
 * anything clever is attempted — a clever step that fails must not also lose the document.
 */
async function receive(app: AtlasApp, input: ReceiveInput): Promise<Result<IntakeResult, AtlasError>> {
  const stored = await importDocument(app, {
    data: input.data,
    filename: input.filename,
    courseId: input.courseId,
    // Extraction needs to know the course, and that is what has not been decided yet.
    extract: input.courseId !== null,
  });
  if (isErr(stored)) return stored;

  const documentId = stored.value.ingest.documentId;

  if (input.courseId !== null) {
    const followUp = await settle(app, stored.value);
    return ok({
      documentId,
      filename: input.filename,
      source: input.source,
      url: input.url,
      state: 'filed',
      courseId: input.courseId,
      courseTitle: titleOf(app, input.courseId),
      reason: 'You chose the course.',
      candidates: [],
      summary: stored.value,
      programme: null,
      catalogueMatches: [],
      followUp,
    });
  }

  return decideAndFile(app, documentId, {
    filename: input.filename,
    source: input.source,
    url: input.url,
    pagesNeedingOcr: stored.value.ingest.pagesNeedingOcr,
    freshSummary: stored.value,
  });
}

interface DecideMeta {
  readonly filename: string;
  readonly source: 'file' | 'url';
  readonly url: string | null;
  /** From the ingest that just ran. Empty when re-deciding after the pages have been read. */
  readonly pagesNeedingOcr: readonly number[];
  /** The just-produced ingest summary, when this call followed one; `null` on a re-decision. */
  readonly freshSummary: ExtractionSummary | null;
}

/**
 * Work out which course a stored document belongs to, and file it if it is confident.
 *
 * Shared between a fresh upload and a re-decision after OCR, because the decision itself does not
 * care which one asked — it only cares whether there is text yet, and if so, what it says.
 */
async function decideAndFile(
  app: AtlasApp,
  documentId: string,
  meta: DecideMeta,
): Promise<Result<IntakeResult, AtlasError>> {
  const text = textOf(app, documentId);

  /*
   * A scanned page or a photo has no text yet — that only exists once OCR has read it — so
   * routing on it always scores zero and would say "nothing in it names a course", which reads
   * as an analysis failure when the real story is that nothing has been *read* yet. Distinguished
   * here rather than in `routeToCourse` itself: an empty document and a document with no OCR
   * pending are different facts, and only this caller knows which one it is looking at.
   */
  if (text.trim().length === 0 && meta.pagesNeedingOcr.length > 0) {
    return ok({
      documentId,
      filename: meta.filename,
      source: meta.source,
      url: meta.url,
      state: 'needs_ocr',
      courseId: null,
      courseTitle: null,
      reason:
        'This looks like a scan or a photo — there is no text to search yet. Read it in Notes ' +
        'first, and ATLAS can work out which course it belongs to once it has.',
      candidates: [],
      summary: meta.freshSummary,
      programme: null,
      catalogueMatches: [],
      followUp: [],
    });
  }

  const routing = routeToCourse(candidates(app), text);
  const ranked = withNames(app, routing);

  if (routing.verdict !== 'confident' || routing.best === null) {
    // Nothing in ATLAS fits — but the document may name a course that simply has not been added.
    const matches = (await catalogueByCodes(app, courseCodesIn(text, 6)))
      .filter((hit) => !hit.alreadyAdded)
      .slice(0, 3)
      .map((hit) => ({
        ogrBirimKod: hit.ogrBirimKod,
        dersKod: hit.dersKod,
        code: hit.code,
        name: hit.name,
        programme: hit.programme,
      }));

    const first = matches[0];
    return ok({
      documentId,
      filename: meta.filename,
      source: meta.source,
      url: meta.url,
      state: routing.verdict === 'unknown' ? 'stored' : 'needs_course',
      courseId: null,
      courseTitle: null,
      reason:
        first === undefined
          ? routing.reason
          : `This is about ${first.code} ${first.name}, which you have not added yet. Add it from ` +
            'the catalogue and this document is filed under it in the same step.',
      candidates: ranked,
      summary: meta.freshSummary,
      programme: null,
      catalogueMatches: matches,
      followUp: [],
    });
  }

  const filed = await fileAgainst(app, documentId, routing.best.courseId);
  if (isErr(filed)) return filed;

  return ok({
    documentId,
    filename: meta.filename,
    source: meta.source,
    url: meta.url,
    state: 'filed',
    courseId: routing.best.courseId,
    courseTitle: titleOf(app, routing.best.courseId),
    reason: routing.reason,
    candidates: ranked,
    summary: filed.value.summary,
    programme: null,
    catalogueMatches: [],
    followUp: filed.value.followUp,
  });
}

/**
 * Try the decision again, now that the pages have been read.
 *
 * The intake screen shows this once OCR finishes on a document that came in with nothing to
 * search: the file did not change, but what can be read out of it did, and the student should not
 * have to re-drop it to get a real answer instead of "nothing to search yet".
 */
export async function rerouteIntake(
  app: AtlasApp,
  documentId: string,
): Promise<Result<IntakeResult, AtlasError>> {
  const document = app.store.repo('document').findById(documentId);
  if (!document) return err(atlasError('not_found', 'that document is no longer on file'));

  const source = document.source_id ? app.store.repo('source').findById(String(document.source_id)) : null;
  const uri = source?.uri ? String(source.uri) : null;

  const progress = ocrStatus(app, documentId);
  // A stand-in count, not a real page list: `decideAndFile` only checks whether this is empty,
  // to tell "still nothing to search" apart from "read, and still nothing in it".
  const stillPending = !isErr(progress) && progress.value.pagesPending > 0 ? [1] : [];

  return decideAndFile(app, documentId, {
    filename: String(document.filename),
    source: uri !== null ? 'url' : 'file',
    url: uri,
    pagesNeedingOcr: stillPending,
    freshSummary: null,
  });
}

export const assignInput = z.object({
  documentId: z.string().min(1).max(64),
  courseId: z.string().min(1).max(64),
});

/** The student's answer to "which course is this?". */
export async function assignIntake(app: AtlasApp, input: unknown): Promise<Result<IntakeResult, AtlasError>> {
  const parsed = assignInput.safeParse(input);
  if (!parsed.success) {
    return err(atlasError('validation_failed', 'expected a document and a course', { cause: parsed.error }));
  }

  const document = app.store.repo('document').findById(parsed.data.documentId);
  if (!document) return err(atlasError('not_found', 'that document is no longer on file'));
  if (!app.store.repo('course').findById(parsed.data.courseId)) {
    return err(atlasError('not_found', 'that course does not exist'));
  }

  const filed = await fileAgainst(app, parsed.data.documentId, parsed.data.courseId);
  if (isErr(filed)) return filed;

  return ok({
    documentId: parsed.data.documentId,
    filename: String(document.filename),
    source: 'file',
    url: null,
    state: 'filed',
    courseId: parsed.data.courseId,
    courseTitle: titleOf(app, parsed.data.courseId),
    reason: 'You chose the course.',
    candidates: [],
    summary: filed.value.summary,
    programme: null,
    catalogueMatches: [],
    followUp: filed.value.followUp,
  });
}

export const adoptAndFileInput = z.object({
  documentId: z.string().min(1).max(64),
  ogrBirimKod: z.number().int().min(1).max(99_999_999),
  dersKod: z.number().int().min(1).max(99_999_999),
});

/**
 * "This is MAT 2051 — add it, and file this under it." One click, two effects.
 *
 * The course comes from the catalogue, not from the document, even though the document is what
 * named it: the catalogue is the university's own statement of the course and arrives complete,
 * where a syllabus a lecturer typed may be last year's. The document is then filed against it and
 * read the usual way — so where the two disagree, say on the midterm's weight, the existing
 * conflict machinery puts both claims in front of the student rather than one quietly winning.
 */
export async function adoptAndFile(app: AtlasApp, input: unknown): Promise<Result<IntakeResult, AtlasError>> {
  const parsed = adoptAndFileInput.safeParse(input);
  if (!parsed.success) {
    return err(atlasError('validation_failed', 'expected a document and a catalogue course', { cause: parsed.error }));
  }

  const document = app.store.repo('document').findById(parsed.data.documentId);
  if (!document) return err(atlasError('not_found', 'that document is no longer on file'));

  const added = await addFromCatalogue(app, {
    ogrBirimKod: parsed.data.ogrBirimKod,
    dersKod: parsed.data.dersKod,
  });
  if (isErr(added)) return added;

  const courseId = added.value.adopted[0]?.courseId ?? null;
  if (courseId === null) {
    return err(atlasError('storage_failure', added.value.adopted[0]?.note ?? 'the course could not be added'));
  }

  return assignIntake(app, { documentId: parsed.data.documentId, courseId });
}

export const courseFromDocumentInput = z.object({
  documentId: z.string().min(1).max(64),
});

/**
 * Make a course out of a document the catalogue has never heard of.
 *
 * The last resort, and deliberately the only one that needs a model: a syllabus from another
 * university, a summer school, a course the department never published. The model reads the code
 * and title off the first pages; the course is created from them; and the document is then filed
 * the ordinary way, which is what brings the weeks and the weights.
 *
 * If what the model read turns out to be a code the catalogue *does* know, the catalogue wins — a
 * complete, attributed record beats a model's transcription of a PDF every time.
 */
export async function courseFromDocument(app: AtlasApp, input: unknown): Promise<Result<IntakeResult, AtlasError>> {
  const parsed = courseFromDocumentInput.safeParse(input);
  if (!parsed.success) {
    return err(atlasError('validation_failed', 'expected a document', { cause: parsed.error }));
  }
  const { documentId } = parsed.data;

  const document = app.store.repo('document').findById(documentId);
  if (!document) return err(atlasError('not_found', 'that document is no longer on file'));

  const chunks = documentChunks(app.store, documentId);
  if (chunks.every((chunk) => chunk.text.trim().length === 0)) {
    return err(
      atlasError('insufficient_evidence', 'there is no text in this document yet — read it first, then try again'),
    );
  }

  const facts = await extractSyllabus(app.ai, {
    chunks: chunks.map((chunk) => ({ pageNo: chunk.pageNo, text: chunk.text })),
    maxChars: 24_000,
  });
  if (isErr(facts)) {
    return err(
      atlasError(
        facts.error.kind,
        `ATLAS could not read a course out of this (${facts.error.message}). Add it by hand on Courses instead.`,
      ),
    );
  }

  const code = facts.value.facts.courseCode === null ? null : normaliseCourseCode(facts.value.facts.courseCode);
  if (code !== null) {
    const known = (await catalogueByCodes(app, [code]))[0];
    if (known !== undefined) {
      return adoptAndFile(app, { documentId, ogrBirimKod: known.ogrBirimKod, dersKod: known.dersKod });
    }
  }

  const title =
    facts.value.facts.courseTitle?.trim() ||
    String(document.filename).replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[_-]+/g, ' ').trim() ||
    'Untitled course';

  const term = app.store.repo('academic_term').findOne({ is_active: 1 });
  const created = app.store.repo('course').insert(studentContext(app.now), {
    term_id: term ? String(term.id) : null,
    title: title.slice(0, 200),
    code: code ?? facts.value.facts.courseCode?.trim().slice(0, 40) ?? null,
    instructor: facts.value.facts.instructor?.slice(0, 200) ?? null,
    ects: facts.value.facts.ects,
    description: facts.value.facts.description?.slice(0, 4000) ?? null,
    priority_weight: 1,
  } as never);
  if (isErr(created)) return created;

  return assignIntake(app, { documentId, courseId: String(created.value.id) });
}

/** Attach the document to a course, read the facts out of it, and act on what it found. */
async function fileAgainst(
  app: AtlasApp,
  documentId: string,
  courseId: string,
): Promise<Result<{ summary: ExtractionSummary; followUp: readonly string[] }, AtlasError>> {
  const document = app.store.repo('document').findById(documentId);
  if (!document) return err(atlasError('not_found', 'that document is no longer on file'));

  app.store.repo('document').update(studentContext(app.now), documentId, { course_id: courseId } as never);

  // The same extraction the Import screen runs, now that the course is known — so a document
  // that arrived with no course is held to exactly the same rules as one that arrived with one.
  const summary = await extractFromDocument(app, {
    documentId,
    sourceId: String(document.source_id ?? ''),
    courseId,
    filename: String(document.filename),
  });
  if (isErr(summary)) return summary;

  const followUp = await settle(app, summary.value);

  // What a handout or an announcement says about the exams, beyond its dates. Not a book: a book's
  // "important" is the author's, not the lecturer's.
  if (num(document.page_count, 0) <= MAX_INTEL_PAGES) {
    const text = documentChunks(app.store, documentId).map((chunk) => chunk.text).join('\n').slice(0, ROUTING_CHARS);
    const found = gatherIntel(app, { courseId, text, documentId });
    const said = describeFound(found).trim();
    if (said.length > 0) followUp.push(said);
  }
  return ok({ summary: summary.value, followUp });
}

// --- what follows from it -------------------------------------------------------------------

/**
 * Everything that has to be recomputed once a document has told us something.
 *
 * This is the part that was missing: an exam date
 * appearing in the database changed nothing until the nightly job ran, so dropping a syllabus at
 * two in the afternoon left the plan, the wake-up time and the notices all describing a term that
 * no longer existed. The same three jobs the midnight chain runs, in the same order, run here —
 * the plan is built against the timetable, and the wake-up time is derived from the plan.
 *
 * Each is allowed to fail without taking the intake with it. The document is filed either way, and
 * a plan that could not be rebuilt is a line in the report rather than a lost upload.
 */
async function settle(app: AtlasApp, summary: ExtractionSummary | ImportDocumentResult): Promise<string[]> {
  const out: string[] = [];
  const changed = summary.topicsCreated > 0 || summary.assessmentsCreated > 0 || summary.appliedFacts > 0;
  if (!changed) return out;

  const mission = buildMission(app, true);
  out.push(mission.ok ? `Today's plan rebuilt: ${mission.value.tasks.length} outcomes.` : `The plan could not be rebuilt: ${mission.error.message}`);

  const alarms = syncAlarms(app);
  if (alarms.ok) {
    const first = alarms.value[0];
    out.push(first ? `Wake-up recalculated: ${first.wakeAt} for ${first.title}.` : 'No journey today, so no alarm changed.');
  }

  const sweep = sweepNotices(app);
  if (sweep.raised > 0 || sweep.sent > 0) out.push(`Notices: ${sweep.line}`);

  await Promise.resolve();
  return out;
}

// --- the courses it can choose between --------------------------------------------------------

function candidates(app: AtlasApp): CourseCandidate[] {
  const topicsByCourse = new Map<string, string[]>();
  for (const topic of app.store.repo('syllabus_topic').findAll()) {
    const courseId = String(topic.course_id);
    const list = topicsByCourse.get(courseId) ?? [];
    list.push(String(topic.title));
    topicsByCourse.set(courseId, list);
  }

  return app.store
    .repo('course')
    .findAll()
    .filter((row) => num(row.archived) !== 1)
    .map((row) => ({
      id: String(row.id),
      code: row.code === null || row.code === undefined ? null : String(row.code),
      title: String(row.title),
      topics: topicsByCourse.get(String(row.id)) ?? [],
    }));
}

function withNames(app: AtlasApp, routing: Routing): IntakeCandidate[] {
  return routing.ranked.slice(0, 5).map((match) => {
    const course = app.store.repo('course').findById(match.courseId);
    return {
      courseId: match.courseId,
      code: course?.code === null || course?.code === undefined ? null : String(course.code),
      title: String(course?.title ?? 'unknown'),
      score: match.score,
      why: match.why,
    };
  });
}

const titleOf = (app: AtlasApp, courseId: string): string | null => {
  const course = app.store.repo('course').findById(courseId);
  return course ? String(course.title) : null;
};

// For the daily-capture pipeline, which files photos the same way without re-implementing any of it.
export { candidates as routingCandidates, textOf as documentText, settle as settleAfterFiling };

/** The document's text, as the router sees it. */
function textOf(app: AtlasApp, documentId: string): string {
  return documentChunks(app.store, documentId)
    .map((chunk) => chunk.text)
    .join('\n')
    .slice(0, ROUTING_CHARS);
}
