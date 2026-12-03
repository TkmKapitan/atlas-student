/**
 * The ingestion pipeline.
 *
 *   file → blob (originals preserved) → parse → chunk → document/pages/chunks → provenance
 *
 * Originals are stored before anything else happens and are never mutated. A photographed
 * solution or a syllabus PDF is *evidence*: re-running it later through a better OCR model has
 * to operate on the exact bytes the student supplied, not on something this pipeline rewrote.
 */

import {
  ok,
  err,
  isErr,
  atlasError,
  type Result,
  type AtlasError,
  type CourseId,
} from '@atlas/contracts';
import { studentContext, type Store } from '@atlas/store';
import { parseDocument, type ParsedDocument } from './parse.ts';
import { MAX_PAGES } from './parsers/pdf.ts';
import { chunkPages, type Chunk } from './chunker.ts';

export interface IngestInput {
  readonly data: Uint8Array;
  readonly filename: string;
  readonly courseId?: CourseId | string | null;
  /** Where it came from: a URL, or null for a direct upload. */
  readonly uri?: string | null;
  readonly mime?: string;
}

export interface IngestResult {
  readonly documentId: string;
  readonly sourceId: string;
  readonly blobHash: string;
  readonly kind: ParsedDocument['kind'];
  readonly title: string | null;
  readonly pageCount: number;
  readonly chunkCount: number;
  readonly characters: number;
  /** Pages with no text layer — scans and image-only slides. */
  readonly pagesNeedingOcr: readonly number[];
  readonly state: 'complete' | 'needs_review';
  /** Plain-language note when the result is not what the student would expect. */
  readonly note: string | null;
}

const MAX_BYTES = 64 * 1024 * 1024;

export async function ingestFile(
  store: Store,
  input: IngestInput,
  now: () => string,
): Promise<Result<IngestResult, AtlasError>> {
  if (input.data.byteLength === 0) {
    return err(atlasError('validation_failed', 'the file is empty'));
  }
  if (input.data.byteLength > MAX_BYTES) {
    return err(
      atlasError('validation_failed', `file is larger than the ${MAX_BYTES / 1024 / 1024} MB limit`),
    );
  }

  const ctx = studentContext(now() as never);

  // 1. Preserve the original first. If parsing fails, the file is still safely stored and can
  //    be retried against a better parser later.
  const blob = store.blobs.put(input.data);
  if (isErr(blob)) return blob;

  // 2. Provenance. Content-addressed, so re-uploading the same file reuses its source row
  //    rather than creating a second identity for the same bytes.
  const existingSource = store.repo('source').findOne({ content_hash: blob.value.hash });
  const sourceRow = existingSource
    ? { ok: true as const, value: existingSource }
    : store.repo('source').insert(ctx, {
        kind: input.uri ? 'url' : 'file',
        uri: input.uri ?? null,
        domain: input.uri ? safeDomain(input.uri) : null,
        title: input.filename,
        retrieved_at: now(),
        content_hash: blob.value.hash,
        is_official: 0,
      } as never);
  if (isErr(sourceRow)) return sourceRow;
  const sourceId = String(sourceRow.value.id);

  // 3. Parse.
  const parsed = await parseDocument(input.data, {
    filename: input.filename,
    ...(input.mime ? { mime: input.mime } : {}),
  });
  if (isErr(parsed)) {
    // Record the failure against the document so a broken file is visible in the UI rather
    // than vanishing.
    store.repo('document').insert(ctx, {
      source_id: sourceId,
      course_id: input.courseId ?? null,
      filename: input.filename,
      mime: input.mime ?? 'application/octet-stream',
      byte_size: input.data.byteLength,
      blob_hash: blob.value.hash,
      ingest_state: 'failed',
      ingest_error: parsed.error.message,
    } as never);
    return parsed;
  }

  const doc = parsed.value;
  // Backstop for every format, not just PDF: one row per page in a single transaction is an
  // unbounded write, so a document past the page limit is refused before any of it is stored.
  if (doc.pages.length > MAX_PAGES) {
    return err(
      atlasError('validation_failed', `this document has ${doc.pages.length} pages; the limit is ${MAX_PAGES}`),
    );
  }
  const chunks = chunkPages(doc.pages.map((p) => ({ pageNo: p.pageNo, text: p.text })));
  const characters = doc.pages.reduce((a, p) => a + p.text.length, 0);

  // A document that parsed cleanly but yielded nothing is a scan. Saying "complete" would be
  // technically true and practically a lie.
  const needsReview = characters === 0 || doc.pagesNeedingOcr.length > doc.pages.length / 2;

  const document = store.repo('document').insert(ctx, {
    source_id: sourceId,
    course_id: input.courseId ?? null,
    filename: input.filename,
    mime: input.mime ?? mimeFor(doc.kind),
    byte_size: input.data.byteLength,
    blob_hash: blob.value.hash,
    page_count: doc.pages.length,
    ingest_state: needsReview ? 'needs_review' : 'complete',
    handwritten: doc.meta.handwritten === true ? 1 : 0,
  } as never);
  if (isErr(document)) return document;
  const documentId = String(document.value.id);

  store.transaction(() => {
    for (const page of doc.pages) {
      store.repo('document_page').insert(ctx, {
        document_id: documentId,
        page_no: page.pageNo,
        text_layer: page.text,
      } as never);
    }
    for (const chunk of chunks) {
      store.repo('document_chunk').insert(ctx, {
        document_id: documentId,
        page_no: chunk.pageNo,
        ord: chunk.ord,
        text: chunk.text,
        token_count: chunk.tokenEstimate,
      } as never);
    }
  });

  return ok({
    documentId,
    sourceId,
    blobHash: blob.value.hash,
    kind: doc.kind,
    title: doc.title,
    pageCount: doc.pages.length,
    chunkCount: chunks.length,
    characters,
    pagesNeedingOcr: doc.pagesNeedingOcr,
    state: needsReview ? 'needs_review' : 'complete',
    note: noteFor(doc, characters),
  });
}

function noteFor(doc: ParsedDocument, characters: number): string | null {
  if (doc.kind === 'image') {
    return 'This is an image, so it has no text to read yet. Local vision OCR can transcribe it.';
  }
  if (doc.meta.handwritten === true) {
    return 'Notes written on a tablet: every page is read from its picture, in the background.';
  }
  if (characters === 0) {
    return 'This document contains no selectable text — it is almost certainly a scan. Nothing was lost; it needs OCR to become readable.';
  }
  if (doc.pagesNeedingOcr.length > 0) {
    return `${doc.pagesNeedingOcr.length} of ${doc.pages.length} pages have no text layer and are probably scanned.`;
  }
  return null;
}

/** Read the chunks of a document back, in order, for extraction. */
export function documentChunks(store: Store, documentId: string): Chunk[] {
  return store
    .repo('document_chunk')
    .findOrThrow({ document_id: documentId }, { orderBy: { column: 'ord' } })
    .map((row) => ({
      ord: Number(row.ord),
      pageNo: row.page_no === null ? null : Number(row.page_no),
      text: String(row.text),
      tokenEstimate: Number(row.token_count ?? 0),
    }));
}

function safeDomain(uri: string): string | null {
  try {
    return new URL(uri).hostname.toLowerCase();
  } catch {
    return null;
  }
}

const MIME: Readonly<Record<ParsedDocument['kind'], string>> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  html: 'text/html',
  text: 'text/plain',
  markdown: 'text/markdown',
  image: 'image/png',
  unknown: 'application/octet-stream',
};

const mimeFor = (kind: ParsedDocument['kind']): string => MIME[kind];
