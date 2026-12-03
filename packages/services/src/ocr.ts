/**
 * OCR as a use-case: turning photographed pages into text the student can actually study from.
 *
 * The rule this file exists to enforce is the one the whole feature stands or falls on:
 *
 *   **text a model was not sure about may be read, but may never become a fact.**
 *
 * A photographed textbook page that comes back at 0.7 agreement is worth keeping — the student
 * can read it, correct it, and see the original image beside it. It is not worth deriving an
 * exam weighting from. Those are different bars, and conflating them is how a study system
 * ends up confidently telling someone their final is worth 40% when the page said 60%.
 *
 * So the pass runs page by page, storing four things per page: the transcription, the image
 * the model was actually shown, the measured confidence, and the specific lines the two
 * readings disagreed on. Only pages that cleared the trusted threshold are handed to the fact
 * extractor. The rest are shown, marked, and left to the student.
 */

import {
  ok,
  err,
  isErr,
  atlasError,
  type Result,
  type AtlasError,
  type DataSensitivity,
} from '@atlas/contracts';
import { studentContext, systemContext } from '@atlas/store';
import {
  transcribePages,
  chunkPages,
  isPdf,
  TRUSTED_AT,
  type OcrPage,
} from '@atlas/ingestion';
import type { AtlasApp } from './app.ts';
import { extractFromDocument, type ExtractionSummary } from './documents.ts';
import { num, txResult } from './util.ts';

/**
 * Pages read per request.
 *
 * One by default. A local vision model takes tens of seconds per page, and a request that sits
 * open for twenty minutes is a request that dies to some timeout with nothing saved. Each page
 * is committed as it finishes, so an interrupted run loses nothing and resumes where it
 * stopped.
 */
const DEFAULT_BATCH = 1;
const MAX_BATCH = 10;

/** Below this many characters a page never had a usable text layer, whatever is stored. */
const MIN_REAL_TEXT = 24;

/**
 * Documents currently being read.
 *
 * A page is claimed by reading the pending list, and released by writing the result minutes
 * later. Two requests overlapping in that window would both claim the same page, spend the
 * inference twice, and leave the document with duplicate chunks and a fact extracted twice.
 * The client sends one request at a time; the API is not entitled to assume that.
 */
const inFlight = new Set<string>();

export interface OcrPageStatus {
  readonly pageNo: number;
  readonly state: 'has_text' | 'transcribed' | 'unreadable' | 'pending';
  readonly confidence: number | null;
  readonly trusted: boolean;
  readonly characters: number;
  readonly problems: readonly string[];
  readonly notes: readonly string[];
  /** Lines where the two readings differed, with both versions, for the student to settle. */
  readonly uncertainLines: readonly { text: string; alternative: string | null; agreement: number }[];
  /** Lines only the second reading produced. Recorded, never merged into the text. */
  readonly extraLines: readonly string[];
  readonly hasImage: boolean;
  readonly model: string | null;
}

export interface OcrProgress {
  readonly documentId: string;
  readonly filename: string;
  readonly documentState: string;
  readonly totalPages: number;
  readonly pagesDone: number;
  readonly pagesPending: number;
  readonly pages: readonly OcrPageStatus[];
  /** True while pages remain — the caller should call again. */
  readonly more: boolean;
  /** Set once every page has been attempted. */
  readonly extraction: ExtractionSummary | null;
  readonly note: string | null;
}

// --- reading the current state -----------------------------------------------

export function ocrStatus(app: AtlasApp, documentId: string): Result<OcrProgress, AtlasError> {
  const document = app.store.repo('document').findById(documentId);
  if (!document) return err(atlasError('not_found', 'document not found'));
  return ok(progressOf(app, document, null, null));
}

/** The image a page was read from, so the student can check the transcription against it. */
export function pageImage(
  app: AtlasApp,
  documentId: string,
  pageNo: number,
): Result<Uint8Array, AtlasError> {
  const page = app.store
    .repo('document_page')
    .findOne({ document_id: documentId, page_no: pageNo });
  if (!page) return err(atlasError('not_found', 'page not found'));

  const hash = page.image_blob_hash;
  if (typeof hash !== 'string' || hash.length === 0) {
    return err(atlasError('not_found', 'no image was stored for this page'));
  }
  return app.store.blobs.get(hash);
}

// --- running the pass --------------------------------------------------------

export interface RunOcrInput {
  readonly documentId: string;
  /** How many pending pages to read in this call. */
  readonly limit?: number;
  /**
   * False to read the pages and stop there. A photo of a board is not a syllabus, and asking a
   * model to pull weekly topics and exam weights out of it costs a minute and invents structure.
   */
  readonly extract?: boolean;
  /** Data classes the student agreed may go to a cloud model for this document (see RouteHints). */
  readonly consented?: readonly DataSensitivity[];
}

export async function runOcr(
  app: AtlasApp,
  input: RunOcrInput,
): Promise<Result<OcrProgress, AtlasError>> {
  if (inFlight.has(input.documentId)) {
    return err(
      atlasError('conflict', 'this document is already being read — wait for the current page to finish'),
    );
  }
  inFlight.add(input.documentId);
  try {
    return await read(app, input);
  } finally {
    inFlight.delete(input.documentId);
  }
}

async function read(app: AtlasApp, input: RunOcrInput): Promise<Result<OcrProgress, AtlasError>> {
  const document = app.store.repo('document').findById(input.documentId);
  if (!document) return err(atlasError('not_found', 'document not found'));

  const pending = pendingPages(app, input.documentId);
  if (pending.length === 0) {
    const finished = await finish(app, document, input.extract !== false);
    return ok(finished);
  }

  const original = app.store.blobs.get(String(document.blob_hash));
  if (isErr(original)) {
    return err(
      atlasError(
        'not_found',
        'the original file is missing from the blob store, so these pages cannot be read again',
        { cause: original.error },
      ),
    );
  }

  const limit = Math.max(1, Math.min(MAX_BATCH, Math.trunc(input.limit ?? DEFAULT_BATCH)));
  const batch = pending.slice(0, limit);

  const transcribed = await transcribePages(app.ai, {
    data: original.value,
    pageNumbers: batch,
    isPdf: isPdf(original.value),
    ...(input.consented && input.consented.length > 0 ? { consented: input.consented } : {}),
  });
  if (isErr(transcribed)) return transcribed;

  for (const page of transcribed.value) {
    const stored = record(app, input.documentId, page);
    if (isErr(stored)) return stored;
  }

  const remaining = pendingPages(app, input.documentId);
  if (remaining.length > 0) {
    return ok(progressOf(app, document, null, null));
  }
  return ok(await finish(app, document, input.extract !== false));
}

/**
 * The student's judgement, which outranks every measurement above.
 *
 * They have the page in front of them and the original image beside the text. If they say it
 * reads correctly, it reads correctly — and from that point the text is treated like any other
 * text the document arrived with.
 */
export async function confirmDocument(
  app: AtlasApp,
  documentId: string,
): Promise<Result<OcrProgress, AtlasError>> {
  const document = app.store.repo('document').findById(documentId);
  if (!document) return err(atlasError('not_found', 'document not found'));

  const ctx = studentContext(app.now);
  app.store.transaction(() => {
    for (const page of app.store.repo('document_page').findOrThrow({ document_id: documentId })) {
      for (const result of app.store.repo('ocr_result').findOrThrow({ document_page_id: String(page.id) })) {
        app.store.repo('ocr_result').update(ctx, String(result.id), { needs_review: 0 } as never);
      }
    }
    app.store.repo('document').update(ctx, documentId, { ingest_state: 'complete' } as never);
  });

  // Confirmation is what unblocks extraction for pages the measurement would not trust on
  // its own. Without this the strict threshold above would be a dead end: a student could
  // check a page, agree with every line, and still never see a topic come out of it.
  const confirmed = app.store.repo('document').findById(documentId) ?? document;
  const readable = new Set(
    pageStatuses(app, documentId)
      .filter((p) => p.characters > 0)
      .map((p) => p.pageNo),
  );

  let extraction: ExtractionSummary | null = null;
  if (readable.size > 0) {
    const result = await extractFromDocument(app, {
      documentId,
      sourceId: String(confirmed.source_id),
      courseId: confirmed.course_id ? String(confirmed.course_id) : null,
      filename: String(confirmed.filename),
      pages: readable,
    });
    if (!isErr(result)) extraction = result.value;
  }

  return ok(progressOf(app, confirmed, extraction, null));
}

/**
 * The best reading of a document that did not pass verification: the latest attempt per page,
 * joined. For filing a photo by its subject only — never for facts, never shown as the page's text.
 */
export function draftText(app: AtlasApp, documentId: string): string {
  const out: string[] = [];
  for (const page of app.store.repo('document_page').findOrThrow({ document_id: documentId }, { orderBy: { column: 'page_no' } })) {
    const latest = app.store
      .repo('ocr_result')
      .findOrThrow({ document_page_id: String(page.id) })
      .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
      .at(-1);
    if (latest && typeof latest.text === 'string' && latest.text.length > 0) out.push(latest.text);
  }
  return out.join('\n');
}

/**
 * Forget a document's readings so the next run reads it again. Readings are derived data — the
 * image they came from is kept — so this loses nothing that cannot be produced again.
 */
export function resetReadings(app: AtlasApp, documentId: string): number {
  let removed = 0;
  for (const page of app.store.repo('document_page').findOrThrow({ document_id: documentId })) {
    for (const result of app.store.repo('ocr_result').findOrThrow({ document_page_id: String(page.id) })) {
      const gone = app.store.repo('ocr_result').hardDelete(systemContext(app.now), String(result.id));
      if (!isErr(gone)) removed++;
    }
  }
  return removed;
}

// --- persistence -------------------------------------------------------------

/**
 * Write one page's result.
 *
 * Everything lands in a single transaction: the image, the OCR row, the page text and its
 * chunks. A half-written page — text stored but the image it came from lost — would leave the
 * student with a transcription they have no way to check.
 */
/**
 * Read a page from the picture the reader drew of it, for a page that already has a text layer.
 *
 * A typeset PDF's text layer loses its mathematics — "x Ú 2" for x ≥ 2, fractions flattened to a
 * line of symbols — and that is the text a tutor or a question writer is handed. The page itself is
 * drawn in the student's window anyway; that drawing is sent here and read by the vision model,
 * and the reading — clean LaTeX — is kept beside the text layer, never in place of it: selection
 * and search keep working off the PDF's own text. A page already read, or being read, is skipped.
 */
const readingPages = new Set<string>();

export async function readPageImage(app: AtlasApp, documentId: string, pageNo: number, png: Uint8Array): Promise<Result<boolean, AtlasError>> {
  const row = app.store.repo('document_page').findOne({ document_id: documentId, page_no: pageNo });
  if (!row) return err(atlasError('not_found', 'no such page'));
  const key = `${documentId}:${pageNo}`;
  const already = app.store.db.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM ocr_result WHERE document_page_id = ? AND deleted_at IS NULL AND model IS NOT NULL`,
    [String(row.id)],
  );
  if ((already?.n ?? 0) > 0 || readingPages.has(key)) return ok(false);

  readingPages.add(key);
  try {
    const transcribed = await transcribePages(app.ai, { data: png, pageNumbers: [1], isPdf: false });
    if (isErr(transcribed)) return transcribed;
    const page = transcribed.value[0];
    // No model answered (none installed, or it failed): nothing is kept, so the page is tried again.
    if (!page || page.model === null) return ok(false);
    const stored = record(app, documentId, { ...page, pageNo }, { keepTextLayer: true });
    return isErr(stored) ? stored : ok(true);
  } finally {
    readingPages.delete(key);
  }
}

/** The page's best text for a model: its vision reading when there is one, else its text layer. */
export function bestPageText(app: AtlasApp, documentId: string, pageNo: number): string | null {
  const row = app.store.repo('document_page').findOne({ document_id: documentId, page_no: pageNo });
  if (!row) return null;
  const reading = app.store.db.get<{ text: string | null }>(
    `SELECT text FROM ocr_result WHERE document_page_id = ? AND deleted_at IS NULL AND model IS NOT NULL AND text IS NOT NULL
      ORDER BY created_at DESC LIMIT 1`,
    [String(row.id)],
  );
  const vision = reading?.text?.trim() ?? '';
  if (vision.length > 40) return vision;
  const layer = typeof row.text_layer === 'string' ? row.text_layer.trim() : '';
  return layer.length > 0 ? layer : null;
}

function record(app: AtlasApp, documentId: string, page: OcrPage, options: { keepTextLayer?: boolean } = {}): Result<true, AtlasError> {
  const row = app.store
    .repo('document_page')
    .findOne({ document_id: documentId, page_no: page.pageNo });
  if (!row) return ok(true as const);

  const pageId = String(row.id);
  const ctx = systemContext(app.now);

  let imageHash: string | null = null;
  if (page.image && options.keepTextLayer !== true) {
    const put = app.store.blobs.put(page.image.png);
    if (isErr(put)) return put;
    imageHash = put.value.hash;
  }

  // txResult, not a bare transaction: a bare one commits whatever it wrote before the error.
  return txResult(app.store, () => {
    const inserted = app.store.repo('ocr_result').insert(ctx, {
      document_page_id: pageId,
      engine: 'vision-2pass',
      model: page.model,
      // Kept even when the page was not usable: two readings that disagree about a number still
      // agree about the word "Completeness". That text never becomes the page's text layer and
      // nothing is extracted from it — it is only read to work out which course and week a photo
      // belongs to (see `draftText`).
      text: page.text.length > 0 ? page.text : null,
      confidence: page.confidence,
      needs_review: page.trusted ? 0 : 1,
      regions_json: JSON.stringify({
        trusted: page.trusted,
        usable: page.usable,
        problems: page.problems,
        notes: page.notes,
        uncertainLines: page.uncertainLines,
        extraLines: page.extraLines,
        image: page.image ? { width: page.image.width, height: page.image.height } : null,
      }),
    } as never);
    if (isErr(inserted)) return inserted;

    const patch: Record<string, unknown> = {};
    if (imageHash) patch.image_blob_hash = imageHash;
    if (page.image) {
      patch.width = page.image.width;
      patch.height = page.image.height;
    }
    // Only a usable reading becomes the page's text. A rejected one is kept on the OCR row
    // for the record and goes no further.
    if (page.usable && page.text.length > 0 && options.keepTextLayer !== true) patch.text_layer = page.text;
    if (options.keepTextLayer === true) delete patch.image_blob_hash;

    if (Object.keys(patch).length > 0 && options.keepTextLayer !== true) {
      const updated = app.store.repo('document_page').update(ctx, pageId, patch as never);
      if (isErr(updated)) return updated;
    }

    if (page.usable && page.text.length > 0 && options.keepTextLayer !== true) {
      const chunks = chunkPages([{ pageNo: page.pageNo, text: page.text }]);
      let ord = nextOrd(app, documentId);
      for (const chunk of chunks) {
        const created = app.store.repo('document_chunk').insert(ctx, {
          document_id: documentId,
          page_no: page.pageNo,
          ord: ord++,
          text: chunk.text,
          token_count: chunk.tokenEstimate,
        } as never);
        if (isErr(created)) return created;
      }
    }

    return ok(true as const);
  });
}

/** Chunks are appended, never rewritten, so the ordinals continue past whatever is there. */
function nextOrd(app: AtlasApp, documentId: string): number {
  const rows = app.store.repo('document_chunk').findOrThrow({ document_id: documentId });
  return rows.reduce((max, r) => Math.max(max, num(r.ord, 0) + 1), 0);
}

// --- finishing ---------------------------------------------------------------

/**
 * Every page has been attempted. Settle the document's state and, if there is text solid
 * enough to justify it, read the facts out of it.
 */
async function finish(app: AtlasApp, document: Record<string, unknown>, extract = true): Promise<OcrProgress> {
  const documentId = String(document.id);
  const statuses = pageStatuses(app, documentId);

  const trustedPages = new Set(
    statuses.filter((p) => p.trusted && p.characters > 0).map((p) => p.pageNo),
  );
  const transcribed = statuses.filter((p) => p.state === 'transcribed');
  const everythingTrusted =
    transcribed.length > 0 && transcribed.every((p) => p.trusted);

  const ctx = systemContext(app.now);
  const state = everythingTrusted ? 'complete' : 'needs_review';
  if (String(document.ingest_state) !== state) {
    app.store.repo('document').update(ctx, documentId, { ingest_state: state } as never);
  }

  let extraction: ExtractionSummary | null = null;
  let note: string | null = null;

  if (trustedPages.size > 0 && extract) {
    const source = app.store.repo('source').findById(String(document.source_id));
    const result = await extractFromDocument(app, {
      documentId,
      sourceId: String(document.source_id),
      courseId: document.course_id ? String(document.course_id) : null,
      filename: String(document.filename),
      pages: trustedPages,
      fallbackNote: source ? null : null,
    });
    if (!isErr(result)) extraction = result.value;
  } else if (transcribed.length > 0) {
    note =
      'The pages were read, but none of them came back reliably enough to take facts from. ' +
      'Check the text against the images, correct anything wrong, and confirm the document.';
  }

  const updated = app.store.repo('document').findById(documentId) ?? document;
  return progressOf(app, updated, extraction, note);
}

// --- shared reads ------------------------------------------------------------

function pendingPages(app: AtlasApp, documentId: string): number[] {
  return pageStatuses(app, documentId)
    .filter((p) => p.state === 'pending')
    .map((p) => p.pageNo);
}

/** A line, with its numbers blanked, so "Sayfa 3" and "Sayfa 4" are the same line. */
const lineKey = (line: string): string => line.replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();

/**
 * The lines that repeat on most of a document's pages — a running header, "MAT 9001 2030-2031
 * Sayfa 7" — which are not what the page says. A handwritten note exported with a typed header has
 * nothing else in its text layer, and counting the header as text left every page of it unread.
 */
export function boilerplateLines(texts: readonly string[]): Set<string> {
  if (texts.length < 4) return new Set();
  const seen = new Map<string, number>();
  for (const text of texts) {
    for (const key of new Set(text.split('\n').map(lineKey).filter((k) => k.length > 0))) seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  return new Set([...seen].filter(([, n]) => n >= texts.length * 0.6).map(([key]) => key));
}

/** How much a page says once its running header and footer are taken away. */
export function realTextLength(text: string, boilerplate: ReadonlySet<string>): number {
  if (boilerplate.size === 0) return text.length;
  return text
    .split('\n')
    .filter((line) => !boilerplate.has(lineKey(line)))
    .join('\n')
    .trim().length;
}

/**
 * Handwriting whose file text is not the page: notes written on a tablet (marked so when the PDF
 * names a note-taking app, or by the student), or a file the student marked (the lecturer's notes,
 * say) that came in with the class photos.
 */
export function isInkedNotes(app: AtlasApp, documentId: string): boolean {
  return (
    app.store.db.get<{ one: number }>(
      `SELECT 1 AS one FROM document d WHERE d.id = ? AND (d.handwritten = 1 OR (d.role IS NOT NULL AND d.mime LIKE '%pdf%'
          AND EXISTS (SELECT 1 FROM capture c WHERE c.document_id = d.id AND c.deleted_at IS NULL)))`,
      [documentId],
    ) !== undefined
  );
}

function pageStatuses(app: AtlasApp, documentId: string): OcrPageStatus[] {
  const pages = app.store
    .repo('document_page')
    .findOrThrow({ document_id: documentId }, { orderBy: { column: 'page_no' } });
  const boilerplate = boilerplateLines(pages.map((p) => (typeof p.text_layer === 'string' ? p.text_layer : '')));
  // Notes written over slides on a tablet: the file's text is the tablet's guess at
  // the handwriting, and the slides themselves are pictures with no text at all. Text of that kind
  // is not the page, so every page of such a file is read from its picture.
  const inked = isInkedNotes(app, documentId);

  return pages.map((page) => {
    const pageId = String(page.id);
    const text = typeof page.text_layer === 'string' ? page.text_layer : '';
    const said = realTextLength(text, boilerplate);
    const results = app.store.repo('ocr_result').findOrThrow({ document_page_id: pageId });
    // The most recent attempt is the one that counts; earlier ones stay as history.
    const latest = results.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))).at(-1);

    if (!latest) {
      // A reading withdrawn (cut short, say) leaves its text on the page; that text is what was
      // wrong, so the page is read again rather than counted as having text of its own.
      const withdrawn = app.store.db.get<{ one: number }>(
        'SELECT 1 AS one FROM ocr_result WHERE document_page_id = ? AND deleted_at IS NOT NULL LIMIT 1',
        [pageId],
      );
      return {
        pageNo: num(page.page_no),
        state: said >= MIN_REAL_TEXT && !withdrawn && !inked ? 'has_text' : 'pending',
        confidence: null,
        trusted: said >= MIN_REAL_TEXT,
        characters: text.length,
        problems: [],
        notes: [],
        uncertainLines: [],
        extraLines: [],
        hasImage: typeof page.image_blob_hash === 'string' && page.image_blob_hash.length > 0,
        model: null,
      } satisfies OcrPageStatus;
    }

    const detail = parseDetail(latest.regions_json);
    const confidence = num(latest.confidence, 0);
    const usable = detail.usable ?? text.length > 0;

    return {
      pageNo: num(page.page_no),
      state: usable ? 'transcribed' : 'unreadable',
      confidence,
      // A student's confirmation clears needs_review, and that outranks the measurement.
      trusted: num(latest.needs_review, 1) === 0 || confidence >= TRUSTED_AT,
      characters: text.length,
      problems: detail.problems,
      notes: detail.notes,
      uncertainLines: detail.uncertainLines,
      extraLines: detail.extraLines,
      hasImage: typeof page.image_blob_hash === 'string' && page.image_blob_hash.length > 0,
      model: latest.model ? String(latest.model) : null,
    } satisfies OcrPageStatus;
  });
}

interface Detail {
  usable: boolean | null;
  problems: string[];
  notes: string[];
  uncertainLines: { text: string; alternative: string | null; agreement: number }[];
  extraLines: string[];
}

/**
 * Read back the review payload.
 *
 * Defensive because this column is JSON written by an earlier version of this code and read by
 * a later one; a shape change must degrade to "no detail", never to a crashed page listing.
 */
function parseDetail(raw: unknown): Detail {
  const empty: Detail = { usable: null, problems: [], notes: [], uncertainLines: [], extraLines: [] };
  if (typeof raw !== 'string') return empty;

  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    return {
      usable: typeof value.usable === 'boolean' ? value.usable : null,
      problems: strings(value.problems),
      notes: strings(value.notes),
      extraLines: strings(value.extraLines),
      uncertainLines: Array.isArray(value.uncertainLines)
        ? value.uncertainLines.flatMap((line) => {
            if (typeof line !== 'object' || line === null) return [];
            const l = line as Record<string, unknown>;
            return typeof l.text === 'string'
              ? [{
                  text: l.text,
                  alternative: typeof l.alternative === 'string' ? l.alternative : null,
                  agreement: typeof l.agreement === 'number' ? l.agreement : 0,
                }]
              : [];
          })
        : [],
    };
  } catch {
    return empty;
  }
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];

function progressOf(
  app: AtlasApp,
  document: Record<string, unknown>,
  extraction: ExtractionSummary | null,
  note: string | null,
): OcrProgress {
  const documentId = String(document.id);
  const pages = pageStatuses(app, documentId);
  const pending = pages.filter((p) => p.state === 'pending').length;

  return {
    documentId,
    filename: String(document.filename),
    documentState: String(document.ingest_state),
    totalPages: pages.length,
    pagesDone: pages.length - pending,
    pagesPending: pending,
    pages,
    more: pending > 0,
    extraction,
    note,
  };
}
