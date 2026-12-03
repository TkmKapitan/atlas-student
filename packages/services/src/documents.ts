/**
 * Document import — the use-case that turns a syllabus into a course.
 *
 * The order matters and is the whole point of §6:
 *
 *   ingest  → the original is stored, parsed, chunked, with provenance
 *   extract → an AI proposes facts, each carrying its source and page
 *   compare → facts are checked against what other sources already said
 *   apply   → only *undisputed* facts touch the course
 *
 * A disagreement never resolves itself. The course keeps its current value and the conflict is
 * surfaced, because "whichever document was imported last" is not a judgement.
 */

import { createHash } from 'node:crypto';
import {
  ok,
  err,
  isErr,
  atlasError,
  instant,
  type Result,
  type AtlasError,
  type CourseId,
  type IsoInstant,
} from '@atlas/contracts';
import { studentContext, systemContext } from '@atlas/store';
import {
  ingestFile,
  documentChunks,
  extractSyllabus,
  toProposals,
  detectConflicts,
  agreedFacts,
  type IngestResult,
  type StoredFact,
  type Conflict,
} from '@atlas/ingestion';
import { z } from 'zod';
import type { AtlasApp } from './app.ts';
import { addTopic, addAssessment } from './setup.ts';
import { raiseNotice } from './notifications.ts';
import { num, txResult } from './util.ts';

export interface ImportDocumentInput {
  readonly data: Uint8Array;
  readonly filename: string;
  readonly courseId?: string | null;
  readonly uri?: string | null;
  /** When false, the document is stored and parsed but no AI extraction is attempted. */
  readonly extract?: boolean;
}

export interface ImportDocumentResult {
  readonly ingest: IngestResult;
  readonly extracted: boolean;
  /** Why extraction did not run or did not help — never silently absent. */
  readonly extractionNote: string | null;
  readonly proposedFacts: number;
  readonly appliedFacts: number;
  readonly topicsCreated: number;
  readonly assessmentsCreated: number;
  readonly conflicts: readonly {
    field: string;
    summary: string;
    candidates: { value: unknown; source: string | null }[];
  }[];
  readonly uncertainties: readonly string[];
}

export async function importDocument(
  app: AtlasApp,
  input: ImportDocumentInput,
): Promise<Result<ImportDocumentResult, AtlasError>> {
  // The same file twice is one file. Every way in (Import, Intake, a course's drop box, the photo
  // pile) arrives here, so this is where a second copy is turned away — with where the first is.
  const hash = createHash('sha256').update(input.data).digest('hex');
  const existing = app.store.repo('document').findOne({ blob_hash: hash });
  if (existing) {
    const course = existing.course_id ? app.store.repo('course').findById(String(existing.course_id)) : null;
    const where = course ? String(course.code ?? course.title) : 'no course yet';
    return err(
      atlasError(
        'conflict',
        `"${input.filename}" is already in your library as "${String(existing.filename)}" (${where}) — the same file, so it was not added again.`,
        { details: { documentId: String(existing.id) } },
      ),
    );
  }

  const ingested = await ingestFile(
    app.store,
    {
      data: input.data,
      filename: input.filename,
      courseId: (input.courseId ?? null) as CourseId | null,
      uri: input.uri ?? null,
    },
    () => app.now,
  );
  if (isErr(ingested)) return ingested;

  const base: ImportDocumentResult = {
    ingest: ingested.value,
    extracted: false,
    extractionNote: null,
    proposedFacts: 0,
    appliedFacts: 0,
    topicsCreated: 0,
    assessmentsCreated: 0,
    conflicts: [],
    uncertainties: [],
  };

  if (input.extract === false) return ok(base);

  // A scan has no text to extract from. Saying so beats running a model on an empty string
  // and reporting that it found nothing.
  if (ingested.value.characters === 0) {
    return ok({
      ...base,
      extractionNote:
        'No text could be read from this file, so nothing was extracted. It needs OCR first.',
    });
  }

  const extraction = await extractFromDocument(app, {
    documentId: ingested.value.documentId,
    sourceId: ingested.value.sourceId,
    courseId: input.courseId ?? null,
    filename: input.filename,
    fallbackNote: ingested.value.note,
  });
  if (isErr(extraction)) return extraction;

  return ok({ ...base, ...extraction.value });
}

export interface ExtractionSummary {
  readonly extracted: boolean;
  readonly extractionNote: string | null;
  readonly proposedFacts: number;
  readonly appliedFacts: number;
  readonly topicsCreated: number;
  readonly assessmentsCreated: number;
  readonly conflicts: readonly {
    field: string;
    summary: string;
    candidates: { value: unknown; source: string | null }[];
  }[];
  readonly uncertainties: readonly string[];
}

export interface ExtractFromDocumentInput {
  readonly documentId: string;
  readonly sourceId: string;
  readonly courseId: string | null;
  readonly filename: string;
  /**
   * Which pages may be read. Used after OCR to keep text the reader was unsure about out of
   * the facts entirely — an uncertain transcription is something to read, not something to
   * build a course from.
   */
  readonly pages?: ReadonlySet<number> | null;
  readonly fallbackNote?: string | null;
}

/**
 * Propose facts from a document's chunks and apply the undisputed ones.
 *
 * Shared by import and by OCR so that text which arrived through a camera is held to exactly
 * the same rules as text that arrived in a PDF: proposed with provenance, checked against
 * every other source, and applied only where nothing disagrees.
 */
export async function extractFromDocument(
  app: AtlasApp,
  input: ExtractFromDocumentInput,
): Promise<Result<ExtractionSummary, AtlasError>> {
  const empty: ExtractionSummary = {
    extracted: false,
    extractionNote: null,
    proposedFacts: 0,
    appliedFacts: 0,
    topicsCreated: 0,
    assessmentsCreated: 0,
    conflicts: [],
    uncertainties: [],
  };

  const all = documentChunks(app.store, input.documentId);
  const chunks = input.pages ? all.filter((c) => c.pageNo !== null && input.pages!.has(c.pageNo)) : all;
  if (chunks.length === 0) {
    return ok({
      ...empty,
      extractionNote: 'There is no text reliable enough to read facts from yet.',
    });
  }

  const extraction = await extractSyllabus(app.ai, {
    chunks: chunks.map((c) => ({ pageNo: c.pageNo, text: c.text })),
  });

  if (isErr(extraction)) {
    // The document is safely stored either way — extraction can be retried when a provider
    // is available, which is exactly what the durable job queue is for.
    return ok({
      ...empty,
      extractionNote:
        extraction.error.kind === 'no_route_available'
          ? 'The document was imported, but no AI provider is available to read it yet. Run "pnpm ai:setup" and import again, or add the topics by hand.'
          : `The document was imported, but extraction failed: ${extraction.error.message}`,
    });
  }

  const facts = extraction.value.facts;
  const proposals = toProposals(extraction.value, input.courseId);

  const stored = txResult(app.store, () => {
    const ctx = systemContext(app.now);
    const rows: StoredFact[] = [];

    for (const p of proposals) {
      const row = app.store.repo('extracted_fact').insert(ctx, {
        source_id: input.sourceId,
        document_id: input.documentId,
        page_no: p.pageNo,
        subject_kind: p.subjectKind,
        subject_id: p.subjectId,
        field: p.field,
        value_json: JSON.stringify(p.value),
        confidence: p.confidence,
        status: 'accepted',
      } as never);
      if (isErr(row)) return row;

      rows.push({
        id: String(row.value.id),
        subjectKind: p.subjectKind,
        subjectId: p.subjectId,
        field: p.field,
        value: p.value,
        confidence: p.confidence,
        sourceId: input.sourceId,
        sourceTitle: input.filename,
      });
    }
    return ok(rows);
  });
  if (isErr(stored)) return stored;

  // Compare against everything already accepted for this course, not just this document —
  // the interesting conflicts are between two different syllabi.
  const existing = loadAcceptedFacts(app, input.courseId, input.sourceId);
  const everything = [...existing, ...stored.value];

  const conflicts = detectConflicts(everything);
  markConflicted(app, conflicts);

  const undisputed = agreedFacts(stored.value).filter(
    (f) => !conflicts.some((c) => c.field === f.field && c.subjectKind === f.subjectKind),
  );

  const applied = applyFacts(app, input.courseId, undisputed, facts);

  return ok({
    extracted: true,
    proposedFacts: proposals.length,
    appliedFacts: applied.fields,
    topicsCreated: applied.topics,
    assessmentsCreated: applied.assessments,
    conflicts: conflicts.map((c) => ({
      field: c.field,
      summary: c.summary,
      candidates: c.candidates.map((f) => ({ value: f.value, source: f.sourceTitle ?? null })),
    })),
    uncertainties: facts.uncertainties,
    extractionNote:
      conflicts.length > 0
        ? `${conflicts.length} disagreement(s) with what another source said. Nothing was changed for those — review them below.`
        : (input.fallbackNote ?? null),
  });
}

function loadAcceptedFacts(
  app: AtlasApp,
  courseId: string | null,
  excludeSourceId: string,
): StoredFact[] {
  const sources = new Map(
    app.store.repo('source').findAll().map((s) => [String(s.id), String(s.title ?? 'a source')]),
  );

  return app.store
    .repo('extracted_fact')
    .findOrThrow({ status: 'accepted' })
    .filter((row) => String(row.source_id) !== excludeSourceId)
    .filter((row) => (courseId ? row.subject_id === courseId || row.subject_id === null : true))
    .map((row) => ({
      id: String(row.id),
      subjectKind: String(row.subject_kind),
      subjectId: row.subject_id === null ? null : String(row.subject_id),
      field: String(row.field),
      value: safeJson(row.value_json),
      confidence: num(row.confidence, 0.5),
      sourceId: row.source_id === null ? null : String(row.source_id),
      sourceTitle: row.source_id ? (sources.get(String(row.source_id)) ?? null) : null,
    }));
}

/** Record the disagreement so the UI can show it and the facts stop being auto-applicable. */
function markConflicted(app: AtlasApp, conflicts: readonly Conflict[]): void {
  if (conflicts.length === 0) return;
  const ctx = systemContext(app.now);

  app.store.transaction(() => {
    for (const conflict of conflicts) {
      const row = app.store.repo('fact_conflict').insert(ctx, {
        subject_kind: conflict.subjectKind,
        subject_id: conflict.subjectId,
        field: conflict.field,
        resolution: 'unresolved',
      } as never);
      if (isErr(row)) continue;

      for (const candidate of conflict.candidates) {
        app.store.repo('fact_conflict_candidate').insert(ctx, {
          conflict_id: row.value.id,
          fact_id: candidate.id,
        } as never);
        app.store.repo('extracted_fact').update(ctx, candidate.id, {
          status: 'conflicted',
        } as never);
      }
    }
  });
}

interface Applied {
  fields: number;
  topics: number;
  assessments: number;
}

/**
 * Write the undisputed facts through.
 *
 * Course scalars are only filled where the course is currently blank: an import should enrich
 * what the student has, not quietly rewrite a title they typed themselves.
 */
/**
 * A date the extractor produced, if it is one at all.
 *
 * The model is asked not to normalise dates, so this gets whatever the document said. Anything
 * that does not parse, or that lands more than a year either side of now, is not a date somebody
 * wrote about this term — a page number and a year read as one string will do that.
 */
function examDate(raw: string | null): IsoInstant | null {
  if (raw === null || raw.trim().length === 0) return null;
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) return null;

  const years = Math.abs(parsed - Date.now()) / (365 * 86_400_000);
  return years > 1 ? null : instant(parsed);
}

function applyFacts(
  app: AtlasApp,
  courseId: string | null,
  undisputed: readonly StoredFact[],
  facts: { weeklyTopics: readonly { weekNo: number | null; title: string }[]; assessments: readonly { title: string; kind: string; weightPct: number | null; scheduledAt: string | null }[] },
): Applied {
  const out: Applied = { fields: 0, topics: 0, assessments: 0 };
  if (!courseId) return out;

  const ctx = studentContext(app.now);
  const course = app.store.repo('course').findById(courseId);
  if (!course) return out;

  const scalarFields = new Set(['title', 'code', 'instructor', 'ects', 'credits', 'description']);
  const patch: Record<string, unknown> = {};

  for (const fact of undisputed) {
    if (fact.subjectKind !== 'course' || !scalarFields.has(fact.field)) continue;
    const current = course[fact.field];
    if (current !== null && current !== undefined && String(current).length > 0) continue;
    patch[fact.field] = fact.value;
    out.fields++;
  }

  if (Object.keys(patch).length > 0) {
    app.store.repo('course').update(ctx, courseId, patch as never);
  }

  // Topics and assessments are additive: only create what is not already there, matched by
  // title, so re-importing the same syllabus does not duplicate the course.
  const existingTopics = new Set(
    app.store
      .repo('syllabus_topic')
      .findOrThrow({ course_id: courseId })
      .map((t) => String(t.title).toLowerCase().trim()),
  );

  // A document names weeks only when it is a plan of weeks. A handout whose contents page numbers
  // its chapters 15 to 21 is numbering chapters, and taken as weeks it would fill a 14-week course
  // with weeks 15 to 21 and leave a dozen topics with no week at all.
  // So: a real week of the term only, and never one the course's plan already has.
  const plannedWeeks = new Set(
    app.store
      .repo('syllabus_topic')
      .findOrThrow({ course_id: courseId })
      .map((t) => Number(t.week_no))
      .filter((w) => Number.isInteger(w) && w > 0),
  );
  for (const topic of facts.weeklyTopics) {
    const key = topic.title.toLowerCase().trim();
    if (existingTopics.has(key)) continue;
    if (topic.weekNo === null || topic.weekNo === undefined) {
      // A list of topics without weeks is a plan only for a course that has none yet.
      if (plannedWeeks.size > 0) continue;
    } else if (topic.weekNo < 1 || topic.weekNo > TERM_WEEKS || plannedWeeks.has(topic.weekNo)) {
      continue;
    }
    const created = addTopic(app, courseId, { title: topic.title, weekNo: topic.weekNo });
    if (!isErr(created)) {
      existingTopics.add(key);
      out.topics++;
    }
  }

  const existingAssessments = new Set(
    app.store
      .repo('assessment')
      .findOrThrow({ course_id: courseId })
      .map((a) => String(a.title).toLowerCase().trim()),
  );

  for (const assessment of facts.assessments) {
    const key = assessment.title.toLowerCase().trim();
    if (existingAssessments.has(key)) continue;
    /*
     * The date goes in, and goes in marked unconfirmed.
     *
     * It used to be dropped here, because a date a model read out of prose is not a confirmed exam
     * date (§34). That reasoning is sound and the consequence was not: ATLAS knew about an exam and
     * planned as though there were none, which is the one thing a student cannot afford. So it is
     * recorded with `is_date_confirmed = 0` — the flag the day view, the planner and the readiness
     * model all already read — and a notice asks for the click that makes it real. A visible guess
     * beats a silent omission.
     */
    const proposed = examDate(assessment.scheduledAt);
    const created = addAssessment(app, courseId, {
      title: assessment.title,
      kind: assessment.kind as never,
      weightPct: assessment.weightPct,
      scheduledAt: proposed,
      durationMin: null,
      dateConfirmed: false,
    });
    if (!isErr(created)) {
      existingAssessments.add(key);
      out.assessments++;

      if (proposed !== null) {
        raiseNotice(app, {
          kind: 'exam_date_proposed',
          title: `${assessment.title} — date read from a document`,
          body:
            `ATLAS read ${proposed.slice(0, 10)} out of what you imported and is planning around it. ` +
            'Confirm or correct it on the course.',
          severity: 'warning',
          channel: 'in_app',
          dedupeKey: `exam-date:${created.value}:${proposed.slice(0, 10)}`,
          entityKind: 'assessment',
          entityId: created.value,
          action: { view: 'exams', id: created.value },
        });
      }
    }
  }

  return out;
}

// --- reading back ------------------------------------------------------------

export interface DocumentFile {
  readonly bytes: Uint8Array;
  readonly mime: string;
  readonly filename: string;
}

/**
 * The original file, exactly as it was imported.
 *
 * The reader needs this: a PDF is rendered in the client, page by page, from the real file. The
 * alternative would have been rasterising every page on import — hours of work on a 900-page
 * book, gigabytes of PNGs beside the file they came from, and a rendering the student cannot
 * select text out of.
 *
 * Served from the blob store by hash, so a document whose bytes were lost says so rather than
 * returning an empty page that looks like a blank one in the book.
 */
export function documentFile(app: AtlasApp, documentId: string): Result<DocumentFile, AtlasError> {
  const document = app.store.repo('document').findById(documentId);
  if (!document) return err(atlasError('not_found', 'document not found'));

  const bytes = app.store.blobs.get(String(document.blob_hash));
  if (isErr(bytes)) return bytes;

  return ok({
    bytes: bytes.value,
    mime: String(document.mime),
    filename: String(document.filename),
  });
}

export const DocumentRoles = ['book', 'lecturer_notes', 'past_paper', 'student_notes', 'other'] as const;
export type DocumentRole = (typeof DocumentRoles)[number];

export const documentRoleInput = z.object({ role: z.enum(DocumentRoles).nullable() });

/**
 * What a document is to its course: the book, the lecturer's own notes, a past paper, the
 * student's notes. The lecturer's notes are what a solution is written after (their method,
 * their steps); a past paper is what they really asked.
 */
export function setDocumentRole(app: AtlasApp, documentId: string, raw: unknown): Result<{ role: DocumentRole | null }, AtlasError> {
  const parsed = documentRoleInput.safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', 'say what the document is'));
  const doc = app.store.repo('document').findById(documentId);
  if (!doc) return err(atlasError('not_found', 'document not found'));
  const updated = app.store.repo('document').update(studentContext(app.now), documentId, { role: parsed.data.role } as never);
  return isErr(updated) ? updated : ok({ role: parsed.data.role });
}

/**
 * Notes written by hand (on a tablet, usually): every page is then read from its picture, in the
 * background, whatever text the file carries. Off again reads by the file's text as before; pages
 * already read keep their reading.
 */
export function setHandwritten(app: AtlasApp, documentId: string, raw: unknown): Result<{ handwritten: boolean }, AtlasError> {
  const parsed = z.object({ handwritten: z.boolean() }).safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', 'say whether the notes are handwritten'));
  if (!app.store.repo('document').findById(documentId)) return err(atlasError('not_found', 'document not found'));
  const updated = app.store.repo('document').update(studentContext(app.now), documentId, { handwritten: parsed.data.handwritten ? 1 : 0 } as never);
  return isErr(updated) ? updated : ok({ handwritten: parsed.data.handwritten });
}

export function listDocuments(app: AtlasApp, courseId?: string) {
  const repo = app.store.repo('document');
  const rows = courseId ? repo.findOrThrow({ course_id: courseId }) : repo.findAll();
  const sources = new Map(
    app.store.repo('source').findAll().map((s) => [String(s.id), s]),
  );
  // Came in with the class photos (and is shown under Class notes too).
  const captured = new Set(app.store.repo('capture').findAll().map((c) => String(c.document_id)));
  // The first document with each file's bytes: any later one with the same bytes is a copy of it.
  const firstWithBytes = new Map<string, string>();
  for (const row of [...repo.findAll()].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))) {
    const hash = String(row.blob_hash);
    if (!firstWithBytes.has(hash)) firstWithBytes.set(hash, String(row.id));
  }

  return rows
    .map((row) => {
      const source = row.source_id ? sources.get(String(row.source_id)) : undefined;
      const first = firstWithBytes.get(String(row.blob_hash));
      return {
        id: String(row.id),
        filename: String(row.filename),
        mime: String(row.mime),
        byteSize: num(row.byte_size),
        pageCount: row.page_count === null ? null : num(row.page_count),
        state: String(row.ingest_state),
        error: row.ingest_error ? String(row.ingest_error) : null,
        courseId: row.course_id ? String(row.course_id) : null,
        uri: source?.uri ? String(source.uri) : null,
        role: row.role === null || row.role === undefined ? null : (String(row.role) as DocumentRole),
        createdAt: String(row.created_at),
        fromPhotos: captured.has(String(row.id)),
        handwritten: num(row.handwritten) === 1,
        sameFileAs: first !== undefined && first !== String(row.id) ? first : null,
      };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function listConflicts(app: AtlasApp) {
  const facts = new Map(
    app.store.repo('extracted_fact').findAll().map((f) => [String(f.id), f]),
  );
  const sources = new Map(
    app.store.repo('source').findAll().map((s) => [String(s.id), String(s.title ?? 'a source')]),
  );

  return app.store
    .repo('fact_conflict')
    .findOrThrow({ resolution: 'unresolved' })
    .map((row) => {
      const candidates = app.store
        .repo('fact_conflict_candidate')
        .findOrThrow({ conflict_id: String(row.id) })
        .map((c) => {
          const fact = facts.get(String(c.fact_id));
          return {
            factId: String(c.fact_id),
            value: fact ? safeJson(fact.value_json) : null,
            source: fact?.source_id ? (sources.get(String(fact.source_id)) ?? null) : null,
            pageNo: fact?.page_no === null || fact?.page_no === undefined ? null : num(fact.page_no),
            confidence: fact ? num(fact.confidence, 0.5) : 0,
          };
        });

      return {
        id: String(row.id),
        field: String(row.field),
        subjectKind: String(row.subject_kind),
        subjectId: row.subject_id ? String(row.subject_id) : null,
        candidates,
        createdAt: String(row.created_at),
      };
    });
}

/** The student chooses. Nothing else does. */
export function resolveConflict(
  app: AtlasApp,
  conflictId: string,
  chosenFactId: string,
): Result<true, AtlasError> {
  return txResult(app.store, () => {
    const ctx = studentContext(app.now);
    const conflict = app.store.repo('fact_conflict').findById(conflictId);
    if (!conflict) return err(atlasError('not_found', 'conflict not found'));

    const candidates = app.store
      .repo('fact_conflict_candidate')
      .findOrThrow({ conflict_id: conflictId });
    if (!candidates.some((c) => String(c.fact_id) === chosenFactId)) {
      return err(atlasError('validation_failed', 'that fact is not one of this conflict\'s candidates'));
    }

    for (const candidate of candidates) {
      app.store.repo('extracted_fact').update(ctx, String(candidate.fact_id), {
        status: String(candidate.fact_id) === chosenFactId ? 'accepted' : 'rejected',
      } as never);
    }

    const updated = app.store.repo('fact_conflict').update(ctx, conflictId, {
      resolution: 'resolved',
      chosen_fact_id: chosenFactId,
      resolved_at: app.now,
    } as never);
    if (isErr(updated)) return updated;

    const chosen = app.store.repo('extracted_fact').findById(chosenFactId);
    if (chosen && chosen.subject_id && String(chosen.subject_kind) === 'course') {
      const field = String(chosen.field);
      if (['title', 'code', 'instructor', 'ects', 'credits', 'description'].includes(field)) {
        app.store.repo('course').update(ctx, String(chosen.subject_id), {
          [field]: safeJson(chosen.value_json),
        } as never);
      }
    }

    return ok(true as const);
  });
}

const safeJson = (raw: unknown): unknown => {
  if (typeof raw !== 'string') return null;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
};

export { instant };

/**
 * Take a document out of the library.
 *
 * Soft-deleted, like everything else here, so the event log still records that it existed and a
 * restore can bring it back. What was already read *out* of it stays: the weekly topics and exam
 * weights it contributed to a course are facts about the course now, each attributed to its
 * source, and removing a file is not the same decision as unlearning what it said. The book's
 * exercises in the question bank stay for the same reason, pointing at a page that is no longer
 * listed.
 *
 * What only *points at* the file goes with it: a topic's "read pages x–y of this" materials, and
 * (in study.ts) an open study session reading it, which finds its reading again among what is left
 * — so a replaced handout never turns up again in Study.
 */
/**
 * File a document under another course, or under none. Only the filing changes: what was read
 * out of it for its old course stays with that course, as when a document is removed.
 */
export function moveDocument(app: AtlasApp, documentId: string, courseId: string | null): Result<{ id: string; courseId: string | null }, AtlasError> {
  const row = app.store.repo('document').findById(documentId);
  if (!row) return err(atlasError('not_found', 'that document is no longer on file'));
  if (courseId !== null && !app.store.repo('course').findById(courseId)) return err(atlasError('not_found', 'no such course'));
  const ctx = studentContext(app.now);
  const moved = app.store.repo('document').update(ctx, documentId, { course_id: courseId } as never);
  if (isErr(moved)) return moved;
  // Its class-photo record follows it, so Class notes files it under the same course.
  for (const capture of app.store.repo('capture').findOrThrow({ document_id: documentId })) {
    app.store.repo('capture').update(ctx, String(capture.id), { course_id: courseId } as never);
  }
  return ok({ id: documentId, courseId });
}

/** The longest term a week number can belong to; anything above is a chapter or a page. */
const TERM_WEEKS = 16;

export function removeDocument(app: AtlasApp, documentId: string): Result<{ id: string }, AtlasError> {
  const row = app.store.repo('document').findById(documentId);
  if (!row) return err(atlasError('not_found', 'that document is no longer on file'));

  const ctx = studentContext(app.now);
  const gone = app.store.repo('document').softDelete(ctx, documentId, 'removed by the student');
  if (isErr(gone)) return gone;
  for (const material of app.store.repo('topic_material').findOrThrow({ document_id: documentId })) {
    app.store.repo('topic_material').softDelete(ctx, String(material.id), 'its document was removed');
  }
  return ok({ id: documentId });
}
