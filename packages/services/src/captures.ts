/**
 * The daily pile: photos of the board, photos of the student's own pages, the odd announcement.
 *
 * They arrive most days, in batches — forty at once from a WhatsApp export, or one at a time from
 * the phone straight after a lecture — and none of them says which course it belongs to. Asking
 * the student to answer that forty times is the job this file exists to take away. So a batch is
 * stored immediately (the upload is never at the mercy of anything clever), and a background job
 * then works through it one photo at a time:
 *
 *   1. **Read it.** The same two-pass vision OCR as everywhere else, without the syllabus
 *      extraction that follows it for a document — a board is not a syllabus, and asking a model
 *      for its "weekly topics" would invent some.
 *   2. **Say what it is.** Notes, an announcement, a timetable, an exam paper, a book page —
 *      from the words, by rules that can be read (`classifyCapture`).
 *   3. **Find its course.** By what it says if that is decisive (the same router the intake uses),
 *      and otherwise by *when it was taken*: a photo taken a few minutes after a lecture ends is
 *      from that lecture. Only when the time is worth something — a photo
 *      forwarded in a batch carries the minute it was forwarded, and that is not trusted.
 *   4. **Find its week.** The syllabus topic its words point at, not later than the week it was
 *      taken in; otherwise simply the week it was taken in.
 *   5. **Act on it.** Exam dates on an announcement become exams in the calendar, marked
 *      unconfirmed, with a notice asking for the click that confirms them. A timetable becomes a
 *      list of classes waiting for one click to add.
 *
 * Every row keeps the reason for where it went. A filing that cannot be explained is one the
 * student has to check by hand, which is the work this was meant to save.
 */

import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  ok,
  err,
  isErr,
  atlasError,
  instant,
  calendarDate,
  startOfDayInstant,
  toCalendarDate,
  weekday,
  type Result,
  type AtlasError,
  type IsoInstant,
  type CalendarDate,
  type AiTask,
  type DataSensitivity,
} from '@atlas/contracts';
import { classifyCapture, findExamDates, fold, matchTopic, routeToCourse, type CaptureKind, type ExamDate } from '@atlas/kernel';
import {
  isZip,
  isPdf,
  listZipEntries,
  readZipEntry,
  readJpegHeader,
  readPng,
  exifTakenAt,
  filenameTakenAt,
} from '@atlas/ingestion';
import { studentContext, systemContext } from '@atlas/store';
import type { AtlasApp } from './app.ts';
import { importDocument } from './documents.ts';
import { runOcr, ocrStatus, draftText, resetReadings } from './ocr.ts';
import { routingCandidates, documentText, settleAfterFiling } from './intake.ts';
import { activeTerm, addAssessment, addClassMeeting, listClassMeetings, listTopics } from './setup.ts';
import { raiseNotice } from './notifications.ts';
import { courseByLecturer } from './instructors.ts';
import { gatherIntel, describeFound } from './intel.ts';
import { num } from './util.ts';

// --- limits ------------------------------------------------------------------------------------

/** A term's worth of forwarded photos in one go, not a camera roll. */
const MAX_BATCH_FILES = 300;
/** Uncompressed, across everything a batch unpacks to. */
const MAX_BATCH_BYTES = 400 * 1024 * 1024;
/** One photo or one PDF. */
const MAX_FILE_BYTES = 50 * 1024 * 1024;
/**
 * Photos whose names say they were all made within this window, five or more at a time, were
 * forwarded rather than taken: the name records when the phone received them.
 */
const FORWARD_WINDOW_MS = 3 * 60_000;
const FORWARD_MIN_FILES = 5;
/** One background run; the scheduler runs its jobs one after another, so this must not hog it. */
const RUN_BUDGET_MS = 4 * 60_000;
/** Queue a picture already on file to be read as a timetable: its capture again, or a new one. */
function queueAsTimetable(app: AtlasApp, ctx: ReturnType<typeof studentContext>, documentId: string, batchId: string, origin: CaptureOrigin, cloudOk: boolean): string | null {
  const repo = app.store.repo('capture');
  const found = repo.findOne({ document_id: documentId });
  if (found) {
    const r = repo.update(ctx, String(found.id), { kind: 'timetable', state: 'queued', attempts: 0, error: null, cloud_ok: cloudOk ? 1 : 0 } as never);
    return isErr(r) ? null : String(found.id);
  }
  const r = repo.insert(ctx, {
    document_id: documentId,
    batch_id: batchId,
    origin,
    state: 'queued',
    kind: 'timetable',
    captured_at: app.now,
    capture_basis: 'uploaded',
    cloud_ok: cloudOk ? 1 : 0,
  } as never);
  return isErr(r) ? null : String(r.value.id);
}

/**
 * What a cloud model may be sent for this capture, with the student's yes given for this one
 * picture when it was sent: only for a timetable, and only what a timetable carries.
 */
function consentFor(capture: Record<string, unknown>): readonly DataSensitivity[] {
  return Number(capture.cloud_ok ?? 0) === 1 && String(capture.kind ?? '') === 'timetable'
    ? ['personal_identity', 'schedule_location']
    : [];
}

/** A photo that failed this often is shown as failed rather than retried forever. */
const MAX_ATTEMPTS = 4;
/** More unread pages than this is a scanned book, which belongs in the reader, not the pile. */
const MAX_OCR_PAGES = 12;
/** How early before a class, and how long after it ends, a photo still counts as from that class. */
const BEFORE_CLASS_MIN = 15;
const AFTER_CLASS_MIN = 60;

export type CaptureOrigin = 'desk' | 'phone';
export type CaptureBasis = 'camera' | 'photo_data' | 'filename' | 'uploaded';
export type CaptureState = 'queued' | 'reading' | 'sorted' | 'needs_you' | 'failed';

export interface IncomingFile {
  readonly data: Uint8Array;
  readonly filename: string;
}

export interface ReceivedFile {
  readonly filename: string;
  readonly outcome: 'queued' | 'duplicate' | 'refused';
  readonly captureId: string | null;
  readonly documentId: string | null;
  readonly why: string | null;
}

export interface CaptureBatch {
  readonly batchId: string;
  readonly files: readonly ReceivedFile[];
  readonly queued: number;
  readonly duplicates: number;
  readonly refused: number;
  readonly line: string;
}

// --- receiving ---------------------------------------------------------------------------------

type Kind = 'jpeg' | 'png' | 'pdf';

function sniff(data: Uint8Array): Kind | 'heic' | null {
  if (readJpegHeader(data)) return 'jpeg';
  if (readPng(data)) return 'png';
  if (isPdf(data)) return 'pdf';
  // ....ftypheic / ftypmif1 — what an iPhone saves by default.
  if (data.length > 12 && String.fromCharCode(...data.subarray(4, 8)) === 'ftyp') {
    const brand = String.fromCharCode(...data.subarray(8, 12));
    if (/^(heic|heix|mif1|msf1|hevc)$/.test(brand)) return 'heic';
  }
  return null;
}

/** A name from inside an archive: the last path segment, printable, and not too long. */
function cleanName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? 'photo';
  // eslint-disable-next-line no-control-regex
  const printable = base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '').trim();
  return (printable.length > 0 ? printable : 'photo').slice(0, 200);
}

/** Everything the upload holds, with archives opened. Refusals are reported, never thrown. */
function unpack(files: readonly IncomingFile[]): { items: IncomingFile[]; refused: ReceivedFile[] } {
  const items: IncomingFile[] = [];
  const refused: ReceivedFile[] = [];
  let total = 0;

  const refuse = (filename: string, why: string) =>
    refused.push({ filename, outcome: 'refused', captureId: null, documentId: null, why });

  for (const file of files) {
    if (!isZip(file.data)) {
      total += file.data.byteLength;
      items.push({ data: file.data, filename: cleanName(file.filename) });
      continue;
    }

    let entries;
    try {
      entries = listZipEntries(file.data);
    } catch (e) {
      refuse(cleanName(file.filename), `The archive could not be opened (${e instanceof Error ? e.message : 'corrupt'}).`);
      continue;
    }

    for (const entry of entries) {
      const name = entry.name;
      if (name.endsWith('/') || name.includes('__MACOSX/') || cleanName(name).startsWith('.')) continue;
      if (entry.uncompressedSize > MAX_FILE_BYTES) {
        refuse(cleanName(name), `Larger than ${MAX_FILE_BYTES / 1024 / 1024} MB.`);
        continue;
      }
      if (total + entry.uncompressedSize > MAX_BATCH_BYTES) {
        refuse(cleanName(name), 'The upload as a whole is too large — send the rest separately.');
        continue;
      }
      try {
        const data = readZipEntry(file.data, entry);
        total += data.byteLength;
        items.push({ data, filename: cleanName(name) });
      } catch (e) {
        refuse(cleanName(name), `Could not be unpacked (${e instanceof Error ? e.message : 'corrupt'}).`);
      }
    }
  }

  if (items.length > MAX_BATCH_FILES) {
    for (const extra of items.splice(MAX_BATCH_FILES)) {
      refuse(extra.filename, `More than ${MAX_BATCH_FILES} files at once — send the rest separately.`);
    }
  }
  return { items, refused };
}

/** Local wall-clock "YYYY-MM-DDTHH:MM:SS" → an instant in the student's zone. */
function localToInstant(local: string, zone: string): IsoInstant {
  const date = calendarDate(local.slice(0, 10));
  const seconds = Number(local.slice(11, 13)) * 3600 + Number(local.slice(14, 16)) * 60 + Number(local.slice(17, 19));
  return instant(Date.parse(startOfDayInstant(date, zone)) + seconds * 1000);
}

/**
 * Store a batch and queue it for reading.
 *
 * Returns as soon as everything is on disk — the reading happens in the background, because
 * forty photos through a local vision model is most of an hour and nobody should watch a spinner
 * for that.
 */
export async function receiveCaptures(
  app: AtlasApp,
  files: readonly IncomingFile[],
  /**
   * `expect`: the student said what this is (a timetable sent from the day screen), so it is not
   * guessed. `cloudOk`: for such a timetable, their yes to a cloud model reading it when none on
   * this computer can; ignored for anything else.
   */
  options: { origin: CaptureOrigin; expect?: 'timetable'; cloudOk?: boolean },
): Promise<Result<CaptureBatch, AtlasError>> {
  if (files.length === 0) return err(atlasError('validation_failed', 'nothing was uploaded'));

  const batchId = crypto.randomUUID();
  const zone = app.clock.timeZone();
  const { items, refused } = unpack(files);
  const out: ReceivedFile[] = [...refused];

  // Forwarded or taken? Decided for the batch as a whole, from the names alone.
  const named = items.map((i) => filenameTakenAt(i.filename)).filter((t): t is string => t !== null);
  const spans = named.map((t) => Date.parse(`${t}Z`));
  const forwarded =
    named.length >= FORWARD_MIN_FILES && Math.max(...spans) - Math.min(...spans) <= FORWARD_WINDOW_MS;

  const seen = new Set<string>();
  const ctx = studentContext(app.now);

  for (const item of items) {
    const kind = sniff(item.data);
    if (kind === null || kind === 'heic') {
      out.push({
        filename: item.filename,
        outcome: 'refused',
        captureId: null,
        documentId: null,
        why:
          kind === 'heic'
            ? 'An iPhone HEIC photo. Set the camera to “Most Compatible” or send it through WhatsApp, which converts it.'
            : 'Only photos (JPEG, PNG) and PDFs are read here.',
      });
      continue;
    }
    if (item.data.byteLength > MAX_FILE_BYTES) {
      out.push({ filename: item.filename, outcome: 'refused', captureId: null, documentId: null, why: 'Larger than 50 MB.' });
      continue;
    }

    const hash = createHash('sha256').update(item.data).digest('hex');
    const existing = app.store.repo('document').findOne({ blob_hash: hash });
    if (seen.has(hash) || existing) {
      // A timetable sent from the day screen is read as one even when the same picture came in
      // before and was filed as something else: the student has just said what it is.
      if (options.expect === 'timetable' && existing && !seen.has(hash)) {
        seen.add(hash);
        const again = queueAsTimetable(app, ctx, String(existing.id), batchId, options.origin, options.cloudOk === true);
        if (again !== null) {
          out.push({ filename: item.filename, outcome: 'queued', captureId: again, documentId: String(existing.id), why: null });
          continue;
        }
      }
      out.push({
        filename: item.filename,
        outcome: 'duplicate',
        captureId: null,
        documentId: existing ? String(existing.id) : null,
        why: 'Already here — the same file came in before.',
      });
      continue;
    }
    seen.add(hash);

    // When it was taken, and how much that is worth.
    let capturedAt: IsoInstant = app.now;
    let basis: CaptureBasis = options.origin === 'phone' ? 'camera' : 'uploaded';
    const exif = kind === 'jpeg' ? exifTakenAt(item.data) : null;
    const fromName = filenameTakenAt(item.filename);
    if (exif) {
      capturedAt = localToInstant(exif, zone);
      basis = 'photo_data';
    } else if (fromName) {
      capturedAt = localToInstant(fromName, zone);
      basis = forwarded ? 'uploaded' : 'filename';
    }

    const stored = await importDocument(app, { data: item.data, filename: item.filename, extract: false });
    if (isErr(stored)) {
      out.push({ filename: item.filename, outcome: 'refused', captureId: null, documentId: null, why: stored.error.message });
      continue;
    }
    const documentId = stored.value.ingest.documentId;

    const row = app.store.repo('capture').insert(ctx, {
      document_id: documentId,
      batch_id: batchId,
      origin: options.origin,
      state: 'queued',
      captured_at: capturedAt,
      capture_basis: basis,
      ...(options.expect ? { kind: options.expect } : {}),
      ...(options.expect === 'timetable' && options.cloudOk === true ? { cloud_ok: 1 } : {}),
    } as never);
    if (isErr(row)) {
      out.push({ filename: item.filename, outcome: 'refused', captureId: null, documentId, why: row.error.message });
      continue;
    }
    out.push({ filename: item.filename, outcome: 'queued', captureId: String(row.value.id), documentId, why: null });
  }

  const queued = out.filter((f) => f.outcome === 'queued').length;
  const duplicates = out.filter((f) => f.outcome === 'duplicate').length;
  const refusedCount = out.filter((f) => f.outcome === 'refused').length;
  const parts = [`${queued} queued for reading`];
  if (duplicates > 0) parts.push(`${duplicates} already here`);
  if (refusedCount > 0) parts.push(`${refusedCount} not taken`);
  if (forwarded) parts.push('their file names are the time they were forwarded, so the time is not used to pick a course');

  return ok({ batchId, files: out, queued, duplicates, refused: refusedCount, line: `${parts.join(', ')}.` });
}

// --- reading -----------------------------------------------------------------------------------

export interface CaptureRun {
  readonly processed: number;
  readonly sorted: number;
  readonly needsYou: number;
  readonly failed: number;
  readonly waiting: number;
  readonly line: string;
}

/**
 * The run in progress, if any. The job and an upload that wants its photos read straight away can
 * both ask; two loops over one queue would read the same photo twice.
 */
let running: Promise<CaptureRun> | null = null;

/** The background job: read what is waiting, until the queue is empty or the run's time is up. */
export function processCaptures(app: AtlasApp, options: { budgetMs?: number } = {}): Promise<CaptureRun> {
  if (running) return running;
  running = processQueue(app, options).finally(() => {
    running = null;
  });
  return running;
}

async function processQueue(app: AtlasApp, options: { budgetMs?: number }): Promise<CaptureRun> {
  const deadline = Date.now() + (options.budgetMs ?? RUN_BUDGET_MS);
  const tally = { processed: 0, sorted: 0, needsYou: 0, failed: 0 };

  // Only one run exists per process (see `running`), so anything still marked "reading" when a
  // run starts was left by a core that stopped mid-page. It goes back in the queue.
  app.store.db.run(`UPDATE capture SET state = 'queued' WHERE state = 'reading' AND deleted_at IS NULL`);

  while (Date.now() < deadline) {
    const next = app.store.db.get<{ id: string }>(
      `SELECT id FROM capture WHERE state = 'queued' AND deleted_at IS NULL ORDER BY created_at, id LIMIT 1`,
    );
    if (!next) break;

    const outcome = await processOne(app, next.id);
    tally.processed++;
    if (outcome === 'sorted') tally.sorted++;
    else if (outcome === 'needs_you') tally.needsYou++;
    else if (outcome === 'failed') tally.failed++;
    // Reading is down (no model, no memory): stop, rather than burn the queue's attempts.
    else if (outcome === 'stop') break;
  }

  const waiting = num(
    app.store.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM capture WHERE state = 'queued' AND deleted_at IS NULL`)?.n,
    0,
  );
  const line =
    tally.processed === 0
      ? waiting > 0
        ? `${waiting} waiting; reading is not available right now.`
        : 'Nothing waiting.'
      : `${tally.sorted} filed, ${tally.needsYou} need you, ${tally.failed} failed; ${waiting} still waiting.`;
  return { ...tally, waiting, line };
}

type Outcome = 'sorted' | 'needs_you' | 'failed' | 'stop';

async function processOne(app: AtlasApp, captureId: string): Promise<Outcome> {
  const ctx = systemContext(app.now);
  const capture = app.store.repo('capture').findById(captureId);
  if (!capture) return 'failed';
  const attempts = num(capture.attempts, 0) + 1;
  app.store.repo('capture').update(ctx, captureId, { state: 'reading', attempts, error: null } as never);

  const documentId = String(capture.document_id);
  const document = app.store.repo('document').findById(documentId);
  if (!document) {
    app.store.repo('capture').update(ctx, captureId, { state: 'failed', error: 'the file is no longer on record' } as never);
    return 'failed';
  }

  // 1. Read it, unless it already has words (a PDF with a text layer does).
  let text = documentText(app, documentId);
  if (text.trim().length === 0) {
    const status = ocrStatus(app, documentId);
    const pending = isErr(status) ? 0 : status.value.pages.filter((p) => p.state === 'pending').length;
    if (pending > MAX_OCR_PAGES) {
      // A tablet's notes are read in the background, page by page; only the course is asked for.
      const handwritten = num(document.handwritten) === 1;
      return settleRow(app, captureId, {
        state: 'needs_you',
        kind: 'book_page',
        reason: handwritten
          ? 'notes written on a tablet — say which course they are for; their pages are read in the background'
          : `${pending} scanned pages — that is a book or a handout, not a photo. Open it in Notes to read it page by page.`,
      });
    }

    for (let i = 0; i < pending; i++) {
      const consented = consentFor(capture);
      const read = await runOcr(app, { documentId, limit: 1, extract: false, ...(consented.length > 0 ? { consented } : {}) });
      if (isErr(read)) {
        const giveUp = attempts >= MAX_ATTEMPTS;
        app.store.repo('capture').update(ctx, captureId, {
          state: giveUp ? 'failed' : 'queued',
          error: read.error.message.slice(0, 500),
        } as never);
        return giveUp ? 'failed' : 'stop';
      }
      if (read.value.pages.every((p) => p.state !== 'pending')) break;
    }
    text = documentText(app, documentId);
  }

  if (text.trim().length === 0) {
    // The two readings disagreed (usually about a number), so the page has no trusted text — but
    // the words they share are still enough to say which course and week it is.
    const draft = draftText(app, documentId);
    if (draft.trim().length > 0) {
      const outcome = await fileCapture(app, captureId, draft, null, false);
      const row = app.store.repo('capture').findById(captureId);
      if (row) {
        app.store.repo('capture').update(systemContext(app.now), captureId, {
          reason: `Read with low confidence (the two readings disagreed), so it was filed by the words both agree on — check it. ${String(row.reason ?? '')}`.slice(0, 1000),
        } as never);
      }
      return outcome;
    }
    return settleRow(app, captureId, {
      state: 'needs_you',
      kind: String(capture.kind ?? '') === 'timetable' ? 'timetable' : 'other',
      reason: 'Nothing could be read on it — too dark, blurred, or not writing. Pick its course, or remove it.',
    });
  }

  return fileCapture(app, captureId, text, null);
}

/**
 * Decide course, week and follow-ups from what the photo says. Shared by the background run and by
 * the student choosing a course by hand (`courseId` given). `trusted` is false for a reading the two
 * passes disagreed on: it may file the photo, but nothing is taken from it as a fact.
 */
async function fileCapture(app: AtlasApp, captureId: string, text: string, chosenCourse: string | null, trusted = true): Promise<Outcome> {
  const capture = app.store.repo('capture').findById(captureId)!;
  const documentId = String(capture.document_id);
  const document = app.store.repo('document').findById(documentId);
  // Said to be a timetable when it was sent: not guessed again — unless the student has since
  // filed it under a course, which says it is not one.
  const kind: CaptureKind = chosenCourse === null && String(capture.kind ?? '') === 'timetable' ? 'timetable' : classifyCapture(text);
  const capturedAt = capture.captured_at ? (String(capture.captured_at) as IsoInstant) : null;
  const basis = String(capture.capture_basis ?? 'uploaded') as CaptureBasis;
  const timeCounts = capturedAt !== null && basis !== 'uploaded';
  const zone = app.clock.timeZone();

  // A timetable belongs to the term, not to a course.
  if (kind === 'timetable') {
    const proposal = await readTimetable(app, text, chosenCourse === null ? consentFor(capture) : []);
    return settleRow(app, captureId, {
      state: 'needs_you',
      kind,
      proposal: proposal.meetings.length > 0 ? proposal : null,
      reason:
        proposal.meetings.length > 0
          ? `A timetable: ${proposal.meetings.length} classes read off it. Check them and add them in one click.`
          : `A timetable, but its rows could not be read into classes${proposal.note ? ` (${proposal.note})` : ''}. Enter them under Day → Timetable.`,
    });
  }

  // 2. Which course.
  let courseId: string | null = chosenCourse ?? (document?.course_id ? String(document.course_id) : null);
  let courseBasis: 'content' | 'timetable' | 'student' | null = courseId ? 'student' : null;
  let why = courseId ? 'You chose the course.' : '';

  if (courseId === null) {
    const routing = routeToCourse(routingCandidates(app), text);
    if (routing.verdict === 'confident' && routing.best) {
      courseId = routing.best.courseId;
      courseBasis = 'content';
      why = routing.reason;
    } else if (timeCounts) {
      const during = classAt(app, capturedAt);
      if (during) {
        courseId = during.courseId;
        courseBasis = 'timetable';
        why = `Taken ${during.when} — during or just after ${during.title}.`;
      }
    }
  }

  // An announcement is signed by its lecturer, and the timetable says what they teach.
  if (courseId === null) {
    const byLecturer = courseByLecturer(app, text);
    if (byLecturer) {
      courseId = byLecturer.courseId;
      courseBasis = 'content';
      why = `It names ${byLecturer.name}, who teaches this course of yours and no other.`;
    }
  }

  // A board rarely names its course, but it always names its subject: "the Completeness Axiom" is
  // week one of Analysis and nothing else this term. Used only when one course clearly wins — a
  // page on derivatives fits Calculus and Analysis alike, and that one the student decides.
  if (courseId === null) {
    const byTopic = courseByTopic(app, text);
    if (byTopic) {
      courseId = byTopic.courseId;
      courseBasis = 'content';
      why = `It is about ${byTopic.matched.join(', ')} — “${byTopic.topicTitle}” in ${byTopic.courseTitle}.`;
    }
  }

  if (courseId === null) {
    const dates = findExamDates(text, new Date(capturedAt ?? app.now).getUTCFullYear());
    return settleRow(app, captureId, {
      state: 'needs_you',
      kind,
      reason:
        (timeCounts
          ? 'Nothing in it names a course, and no class was on when it was taken.'
          : 'Nothing in it names a course, and the time it came with is when it was forwarded, not when it was taken.') +
        (dates.length > 0 ? ` It mentions ${dates.map((d) => `${d.label} on ${d.date}`).join(', ')} — pick the course and they go in the calendar.` : ' Pick its course.'),
    });
  }

  if (!document?.course_id || String(document.course_id) !== courseId) {
    app.store.repo('document').update(studentContext(app.now), documentId, { course_id: courseId } as never);
  }

  // 3. Which week.
  const takenWeek = timeCounts ? termWeek(app, toCalendarDate(capturedAt, zone)) : null;
  const topics = listTopics(app, courseId);
  const topic = matchTopic(
    text,
    topics.map((t) => ({ id: t.id, title: t.title, weekNo: t.weekNo })),
    { maxWeek: takenWeek },
  );
  const topicRow = topic ? topics.find((t) => t.id === topic.topicId) : undefined;
  const weekNo = topicRow?.weekNo ?? takenWeek;

  // 4. What follows from it: exam dates go in the calendar, unconfirmed; what it says about the
  //    exams goes where it belongs (intel.ts). Only from a reading both passes agreed on.
  const proposed: string[] = [];
  const found = trusted
    ? gatherIntel(app, {
        courseId,
        text,
        captureId,
        documentId,
        topicId: topicRow?.id ?? null,
        weekNo,
        takenAt: timeCounts ? capturedAt : null,
      })
    : [];
  if (trusted) {
    for (const date of findExamDates(text, new Date(capturedAt ?? app.now).getUTCFullYear())) {
      const made = proposeExamDate(app, courseId, date, captureId);
      if (made) proposed.push(made);
    }
  }
  if (proposed.length > 0) {
    await settleAfterFiling(app, { topicsCreated: 0, assessmentsCreated: proposed.length, appliedFacts: 0 } as never);
  }

  const course = app.store.repo('course').findById(courseId);
  const where = topicRow
    ? ` Filed under “${topicRow.title}”${topicRow.weekNo !== null ? ` (week ${topicRow.weekNo})` : ''} — it is about ${topic!.matched.join(', ')}.`
    : weekNo !== null
      ? ` Filed under week ${weekNo}, the week it was taken.`
      : '';
  const dates = proposed.length > 0 ? ` Added to the calendar, unconfirmed: ${proposed.join(', ')}.` : '';

  return settleRow(app, captureId, {
    state: 'sorted',
    kind,
    courseId,
    courseBasis,
    weekNo,
    topicId: topicRow?.id ?? null,
    reason: `${String(course?.title ?? 'Course')}: ${why}${where}${dates}${describeFound(found)}`.trim(),
  });
}

function settleRow(
  app: AtlasApp,
  captureId: string,
  values: {
    state: 'sorted' | 'needs_you' | 'failed';
    kind?: CaptureKind;
    courseId?: string | null;
    courseBasis?: string | null;
    weekNo?: number | null;
    topicId?: string | null;
    reason: string;
    proposal?: TimetableProposal | null;
  },
): Outcome {
  const patch: Record<string, unknown> = { state: values.state, reason: values.reason.slice(0, 1000), error: null };
  if (values.kind !== undefined) patch.kind = values.kind;
  if (values.courseId !== undefined) patch.course_id = values.courseId;
  if (values.courseBasis !== undefined) patch.course_basis = values.courseBasis;
  if (values.weekNo !== undefined) patch.week_no = values.weekNo;
  if (values.topicId !== undefined) patch.topic_id = values.topicId;
  if (values.proposal !== undefined) patch.proposal_json = values.proposal ? JSON.stringify(values.proposal) : null;
  app.store.repo('capture').update(systemContext(app.now), captureId, patch as never);
  return values.state;
}

/** How far ahead the best course's topic must score before the words alone decide. */
const TOPIC_MIN_SCORE = 0.5;
const TOPIC_MARGIN = 0.15;

function courseByTopic(
  app: AtlasApp,
  text: string,
): { courseId: string; courseTitle: string; topicTitle: string; matched: readonly string[] } | null {
  const scored = app.store
    .repo('course')
    .findAll()
    .filter((c) => num(c.archived) !== 1)
    .map((c) => {
      const topics = listTopics(app, String(c.id));
      const match = matchTopic(text, topics.map((t) => ({ id: t.id, title: t.title, weekNo: t.weekNo })));
      return { course: c, match, topic: match ? topics.find((t) => t.id === match.topicId) : undefined };
    })
    .filter((x) => x.match !== null)
    .sort((a, b) => b.match!.score - a.match!.score);

  const [first, second] = scored;
  if (!first?.match || first.match.score < TOPIC_MIN_SCORE) return null;
  if (second?.match && first.match.score - second.match.score < TOPIC_MARGIN) return null;
  return {
    courseId: String(first.course.id),
    courseTitle: String(first.course.title),
    topicTitle: first.topic?.title ?? '',
    matched: first.match.matched,
  };
}

// --- when, and which class ---------------------------------------------------------------------

/** Teaching week of a date, 1-based, or null outside the active term. */
function termWeek(app: AtlasApp, date: CalendarDate): number | null {
  const term = activeTerm(app);
  if (!term) return null;
  const days = Math.floor((Date.parse(date) - Date.parse(term.week1StartsOn)) / 86_400_000);
  if (days < 0 || date > term.endsOn) return null;
  return Math.floor(days / 7) + 1;
}

/**
 * The class a photo taken at this moment most likely came from.
 *
 * On the day, from a little before a class starts to an hour after it ends. When two classes
 * qualify, the one in progress beats the one just finished, and a class that takes attendance
 * beats one that does not — the student was in the room they had to be in.
 */
function classAt(app: AtlasApp, at: IsoInstant): { courseId: string; title: string; when: string } | null {
  const zone = app.clock.timeZone();
  const date = toCalendarDate(at, zone);
  const minute = Math.floor((Date.parse(at) - Date.parse(startOfDayInstant(date, zone))) / 60_000);
  const day = weekday(date);

  const courses = new Map(app.store.repo('course').findAll().map((c) => [String(c.id), c]));
  const scored = listClassMeetings(app)
    .filter((m) => m.weekday === day)
    .filter((m) => (!m.startsOn || date >= m.startsOn) && (!m.endsOn || date <= m.endsOn))
    .filter((m) => minute >= m.startMinute - BEFORE_CLASS_MIN && minute <= m.endMinute + AFTER_CLASS_MIN)
    .map((m) => {
      const course = courses.get(m.courseId);
      const during = minute >= m.startMinute && minute <= m.endMinute;
      const required = num(course?.attendance_required, 1) === 1;
      return {
        m,
        course,
        rank: (during ? 0 : 10) + (required ? 0 : 5) + (during ? 0 : Math.abs(minute - m.endMinute) / 60),
      };
    })
    .filter((x) => x.course !== undefined)
    .sort((a, b) => a.rank - b.rank);

  const best = scored[0];
  if (!best) return null;
  const hhmm = `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  return { courseId: best.m.courseId, title: String(best.course!.title), when: `${days[day]} at ${hhmm}` };
}

// --- exam dates --------------------------------------------------------------------------------

/**
 * Put a date read off a photo in the calendar, unconfirmed. Returns a description, or null when
 * the course already has something on that day (the photo is telling us what we know).
 */
function proposeExamDate(app: AtlasApp, courseId: string, date: ExamDate, captureId: string): string | null {
  const zone = app.clock.timeZone();
  const today = toCalendarDate(app.now, zone);
  // Last week's quiz is history, not a plan; next year's is a misread.
  if (date.date < addDaysIso(today, -7) || date.date > addDaysIso(today, 400)) return null;

  const rows = app.store.repo('assessment').findOrThrow({ course_id: courseId });
  const onThatDay = rows.some((a) => a.scheduled_at !== null && toCalendarDate(String(a.scheduled_at) as IsoInstant, zone) === date.date);
  if (onThatDay) return null;

  const at = instant(Date.parse(startOfDayInstant(calendarDate(date.date), zone)) + (date.minute ?? 9 * 60) * 60_000);
  const hhmm = date.minute !== null ? ` ${String(Math.floor(date.minute / 60)).padStart(2, '0')}:${String(date.minute % 60).padStart(2, '0')}` : '';

  // The paper is already known by name: fill in its date, or move it — never a second "Quiz 2".
  const named = rows.find((a) => fold(String(a.title)).replace(/\s+/g, ' ').trim() === fold(date.label).replace(/\s+/g, ' ').trim());
  if (named) {
    const was = named.scheduled_at ? toCalendarDate(String(named.scheduled_at) as IsoInstant, zone) : null;
    if (num(named.is_date_confirmed) === 1 && was !== null) {
      raiseNotice(app, {
        kind: 'exam_date_conflict',
        title: `${date.label}: a photo says ${date.date}, your calendar says ${was}`,
        body: `“${date.line}”. Nothing was changed, because you confirmed ${was}. If it moved, change it on Exams.`,
        severity: 'warning',
        channel: 'in_app',
        dedupeKey: `capture-date-conflict:${String(named.id)}:${date.date}`,
        entityKind: 'assessment',
        entityId: String(named.id),
        action: { view: 'exams', id: String(named.id) },
      });
      return null;
    }
    app.store.repo('assessment').update(systemContext(app.now), String(named.id), {
      scheduled_at: at,
      is_date_confirmed: 0,
      ...(named.duration_min === null && date.kind === 'quiz' ? { duration_min: 45 } : {}),
    } as never);
    raiseNotice(app, {
      kind: 'exam_date_proposed',
      title: `${date.label} ${was === null ? 'is' : 'moved to'} ${date.date} — read from a photo`,
      body: `“${date.line}”.${was !== null ? ` It was ${was}.` : ''} It is in the calendar, marked unconfirmed. Confirm it on Exams, or change it.`,
      severity: 'warning',
      channel: 'in_app',
      dedupeKey: `capture-date:${courseId}:${date.date}:${date.label}`,
      entityKind: 'assessment',
      entityId: String(named.id),
      action: { view: 'exams', id: String(named.id) },
    });
    return `${date.label} ${date.date}${hhmm}${was !== null ? ` (was ${was})` : ''}`;
  }
  const created = addAssessment(app, courseId, {
    title: date.label,
    kind: date.kind ?? 'midterm',
    weightPct: null,
    scheduledAt: at,
    durationMin: date.kind === 'quiz' ? 45 : null,
    dateConfirmed: false,
  });
  if (isErr(created)) return null;

  raiseNotice(app, {
    kind: 'exam_date_proposed',
    title: `${date.label} on ${date.date} — read from a photo`,
    body: `“${date.line}”. It is in the calendar now, marked unconfirmed. Confirm it on Exams, or change it.`,
    severity: 'warning',
    channel: 'in_app',
    dedupeKey: `capture-date:${courseId}:${date.date}:${date.label}`,
    entityKind: 'assessment',
    entityId: created.value,
    action: { view: 'exams', id: created.value },
  });
  void captureId;
  return `${date.label} ${date.date}${hhmm}`;
}

function addDaysIso(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

// --- timetables --------------------------------------------------------------------------------

export interface ProposedMeeting {
  readonly code: string;
  readonly courseId: string | null;
  readonly courseTitle: string | null;
  readonly weekday: number;
  readonly startMinute: number;
  readonly endMinute: number;
  readonly room: string | null;
  readonly kind: 'lecture' | 'lab' | 'tutorial';
  readonly online: boolean;
}

export interface TimetableProposal {
  readonly meetings: readonly ProposedMeeting[];
  readonly note: string | null;
}

const clock = z.string().regex(/^([01]?\d|2[0-3])[:.][0-5]\d$/);
const timetableSchema = z.object({
  meetings: z
    .array(
      z.object({
        code: z.string().min(2).max(20),
        weekday: z.number().int().min(1).max(6),
        start: clock,
        end: clock,
        room: z.string().max(80).nullable().optional(),
        kind: z.enum(['lecture', 'lab', 'tutorial']).optional(),
        online: z.boolean().optional(),
      }),
    )
    .max(60),
});

const TIMETABLE_SYSTEM = [
  'You read a university weekly timetable that was photographed and transcribed.',
  'Return every class meeting as JSON: {"meetings":[{"code","weekday","start","end","room","kind","online"}]}.',
  'code is the course code as printed (e.g. "MAT 2051"). weekday is 1=Monday … 6=Saturday.',
  'start and end are 24-hour "HH:MM". kind is "lab" for practice/uygulama/lab sessions, "tutorial" for',
  'problem sessions, otherwise "lecture". online is true when the row says online/uzaktan/çevrimiçi.',
  'Only include what is written. Do not invent rooms or times. If nothing is a timetable, return {"meetings":[]}.',
].join(' ');

const toMinute = (hhmm: string): number => Number(hhmm.slice(0, hhmm.length - 3)) * 60 + Number(hhmm.slice(-2));
const normaliseCode = (code: string): string => code.replace(/\s+/g, '').toUpperCase();

async function readTimetable(app: AtlasApp, text: string, consented: readonly DataSensitivity[] = []): Promise<TimetableProposal> {
  const task: AiTask<z.infer<typeof timetableSchema>> = {
    kind: 'extract_document_structure',
    schema: timetableSchema,
    messages: [
      { role: 'system', content: TIMETABLE_SYSTEM },
      { role: 'user', content: text.slice(0, 12_000) },
    ],
    hints: {
      requires: ['structured'],
      // A timetable is where the student will be and when: it stays on this machine.
      sensitivity: ['schedule_location'],
      ...(consented.length > 0 ? { consented } : {}),
      preferLocal: true,
      estimatedTokens: Math.ceil(Math.min(text.length, 12_000) / 4) + 600,
    },
  };

  const result = await app.ai.run(task);
  if (isErr(result)) return { meetings: [], note: result.error.message.slice(0, 200) };

  const byCode = new Map(
    app.store
      .repo('course')
      .findAll()
      .filter((c) => c.code)
      .map((c) => [normaliseCode(String(c.code)), c]),
  );

  const meetings: ProposedMeeting[] = [];
  for (const m of result.value.data.meetings) {
    const start = toMinute(m.start.replace('.', ':'));
    const end = toMinute(m.end.replace('.', ':'));
    if (end <= start) continue;
    const course = byCode.get(normaliseCode(m.code));
    meetings.push({
      code: m.code.trim(),
      courseId: course ? String(course.id) : null,
      courseTitle: course ? String(course.title) : null,
      weekday: m.weekday,
      startMinute: start,
      endMinute: end,
      room: m.room?.trim() || null,
      kind: m.kind ?? 'lecture',
      online: m.online === true,
    });
  }
  return { meetings, note: null };
}

/**
 * Add the classes a timetable photo listed. Only rows whose course exists, and only those not
 * already on the timetable, so pressing it twice changes nothing.
 */
export function applyTimetable(app: AtlasApp, captureId: string): Result<{ added: number; skipped: string[] }, AtlasError> {
  const capture = app.store.repo('capture').findById(captureId);
  if (!capture) return err(atlasError('not_found', 'no such photo'));
  let proposal: TimetableProposal;
  try {
    proposal = JSON.parse(String(capture.proposal_json ?? 'null')) as TimetableProposal;
  } catch {
    return err(atlasError('validation_failed', 'there is nothing to add from this photo'));
  }
  if (!proposal || !Array.isArray(proposal.meetings)) {
    return err(atlasError('validation_failed', 'there is nothing to add from this photo'));
  }

  const locations = app.store.repo('campus_location').findAll();
  const existing = listClassMeetings(app);
  let added = 0;
  const skipped: string[] = [];

  for (const m of proposal.meetings) {
    if (!m.courseId || !app.store.repo('course').findById(m.courseId)) {
      skipped.push(`${m.code} (not one of your courses)`);
      continue;
    }
    if (existing.some((e) => e.courseId === m.courseId && e.weekday === m.weekday && e.startMinute === m.startMinute)) continue;
    const place = m.room
      ? locations.find((l) => String(l.name).toLocaleLowerCase('tr') === m.room!.toLocaleLowerCase('tr'))
      : undefined;
    const made = addClassMeeting(app, m.courseId, {
      kind: m.kind,
      weekday: m.weekday,
      startMinute: m.startMinute,
      endMinute: m.endMinute,
      locationId: m.online ? null : place ? String(place.id) : null,
      startsOn: null,
      endsOn: null,
      online: m.online,
    });
    if (isErr(made)) skipped.push(`${m.code}: ${made.error.message}`);
    else added++;
  }

  app.store.repo('capture').update(studentContext(app.now), captureId, {
    state: 'sorted',
    reason: `Timetable: ${added} classes added${skipped.length > 0 ? `; skipped ${skipped.join(', ')}` : ''}.`,
  } as never);
  return ok({ added, skipped });
}

// --- the student's side ------------------------------------------------------------------------

export interface CaptureView {
  readonly id: string;
  readonly batchId: string;
  readonly documentId: string;
  readonly filename: string;
  readonly origin: CaptureOrigin;
  readonly state: CaptureState;
  readonly kind: CaptureKind | null;
  readonly capturedAt: string | null;
  readonly captureBasis: CaptureBasis | null;
  readonly courseId: string | null;
  readonly courseTitle: string | null;
  readonly courseBasis: string | null;
  readonly weekNo: number | null;
  readonly topicTitle: string | null;
  readonly reason: string | null;
  readonly error: string | null;
  readonly proposal: TimetableProposal | null;
  readonly receivedAt: string;
}

export function listCaptures(
  app: AtlasApp,
  options: { courseId?: string; state?: CaptureState; limit?: number } = {},
): CaptureView[] {
  const limit = Math.max(1, Math.min(500, Math.trunc(options.limit ?? 200)));
  const where: string[] = ['c.deleted_at IS NULL', 'd.deleted_at IS NULL'];
  const params: (string | number)[] = [];
  if (options.courseId) {
    where.push('c.course_id = ?');
    params.push(options.courseId);
  }
  if (options.state) {
    where.push('c.state = ?');
    params.push(options.state);
  }
  params.push(limit);

  const rows = app.store.db.all(
    `SELECT c.*, d.filename AS filename, co.title AS course_title, t.title AS topic_title
       FROM capture c
       JOIN document d ON d.id = c.document_id
       LEFT JOIN course co ON co.id = c.course_id
       LEFT JOIN syllabus_topic t ON t.id = c.topic_id
      WHERE ${where.join(' AND ')}
      ORDER BY c.created_at DESC, c.id
      LIMIT ?`,
    params,
  ) as Record<string, unknown>[];

  return rows.map((r) => {
    let proposal: TimetableProposal | null = null;
    if (r.proposal_json) {
      try {
        proposal = JSON.parse(String(r.proposal_json)) as TimetableProposal;
      } catch {
        proposal = null;
      }
    }
    return {
      id: String(r.id),
      batchId: String(r.batch_id),
      documentId: String(r.document_id),
      filename: String(r.filename),
      origin: String(r.origin) as CaptureOrigin,
      state: String(r.state) as CaptureState,
      kind: r.kind === null ? null : (String(r.kind) as CaptureKind),
      capturedAt: r.captured_at === null ? null : String(r.captured_at),
      captureBasis: r.capture_basis === null ? null : (String(r.capture_basis) as CaptureBasis),
      courseId: r.course_id === null ? null : String(r.course_id),
      courseTitle: r.course_title === null || r.course_title === undefined ? null : String(r.course_title),
      courseBasis: r.course_basis === null ? null : String(r.course_basis),
      weekNo: r.week_no === null ? null : Number(r.week_no),
      topicTitle: r.topic_title === null || r.topic_title === undefined ? null : String(r.topic_title),
      reason: r.reason === null ? null : String(r.reason),
      error: r.error === null ? null : String(r.error),
      proposal,
      receivedAt: String(r.created_at),
    };
  });
}

export function captureCounts(app: AtlasApp): Record<CaptureState, number> {
  const out: Record<CaptureState, number> = { queued: 0, reading: 0, sorted: 0, needs_you: 0, failed: 0 };
  for (const row of app.store.db.all(
    'SELECT state, COUNT(*) AS n FROM capture WHERE deleted_at IS NULL GROUP BY state',
  ) as { state: CaptureState; n: number }[]) {
    out[row.state] = Number(row.n);
  }
  return out;
}

export const assignCaptureInput = z.object({ courseId: z.string().min(1).max(64) });

/** The student naming the course. Week, topic and dates are worked out again from there. */
export async function assignCapture(app: AtlasApp, captureId: string, raw: unknown): Promise<Result<CaptureView, AtlasError>> {
  const parsed = assignCaptureInput.safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', 'pick a course'));
  const capture = app.store.repo('capture').findById(captureId);
  if (!capture) return err(atlasError('not_found', 'no such photo'));
  if (!app.store.repo('course').findById(parsed.data.courseId)) return err(atlasError('not_found', 'no such course'));

  const trusted = documentText(app, String(capture.document_id));
  const text = trusted.trim().length > 0 ? trusted : draftText(app, String(capture.document_id));
  await fileCapture(app, captureId, text, parsed.data.courseId, trusted.trim().length > 0);
  app.store.repo('capture').update(studentContext(app.now), captureId, { course_basis: 'student' } as never);
  const view = listCaptures(app, { limit: 500 }).find((c) => c.id === captureId);
  return view ? ok(view) : err(atlasError('not_found', 'no such photo'));
}

/**
 * Put a failed or unread photo back in the queue. A photo nothing usable was read from is read
 * again from scratch — the readings are derived, the image is kept.
 */
export function retryCapture(app: AtlasApp, captureId: string): Result<true, AtlasError> {
  const capture = app.store.repo('capture').findById(captureId);
  if (capture) {
    const documentId = String(capture.document_id);
    if (documentText(app, documentId).trim().length === 0 && draftText(app, documentId).trim().length === 0) {
      resetReadings(app, documentId);
    }
  }
  const r = app.store
    .repo('capture')
    .update(studentContext(app.now), captureId, { state: 'queued', attempts: 0, error: null } as never);
  return isErr(r) ? r : ok(true as const);
}

/** Take a photo back out: the capture and its document, both hidden rather than destroyed. */
export function removeCapture(app: AtlasApp, captureId: string): Result<true, AtlasError> {
  const capture = app.store.repo('capture').findById(captureId);
  if (!capture) return err(atlasError('not_found', 'no such photo'));
  const ctx = studentContext(app.now);
  const gone = app.store.repo('capture').softDelete(ctx, captureId, 'removed by the student');
  if (isErr(gone)) return gone;
  app.store.repo('document').softDelete(ctx, String(capture.document_id), 'removed by the student');
  return ok(true as const);
}

export const retagInput = z.object({
  weekNo: z.number().int().min(1).max(30).nullable().optional(),
  topicId: z.string().min(1).max(64).nullable().optional(),
});

/**
 * The student correcting which week (or which topic) a photo belongs to. A topic decides the
 * week; a week alone clears a topic from another week, so the two never disagree on screen.
 */
export function retagCapture(app: AtlasApp, captureId: string, raw: unknown): Result<CaptureView, AtlasError> {
  const parsed = retagInput.safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', 'pick a week or a topic'));
  const capture = app.store.repo('capture').findById(captureId);
  if (!capture) return err(atlasError('not_found', 'no such photo'));

  const patch: Record<string, unknown> = {};
  if (parsed.data.topicId) {
    const topic = app.store.repo('syllabus_topic').findById(parsed.data.topicId);
    if (!topic || String(topic.course_id) !== String(capture.course_id)) {
      return err(atlasError('validation_failed', 'that topic is not part of this photo’s course'));
    }
    patch.topic_id = parsed.data.topicId;
    patch.week_no = topic.week_no;
  } else if (parsed.data.weekNo !== undefined) {
    patch.week_no = parsed.data.weekNo;
    const topic = capture.topic_id ? app.store.repo('syllabus_topic').findById(String(capture.topic_id)) : null;
    if (topic && topic.week_no !== parsed.data.weekNo) patch.topic_id = null;
  }
  if (Object.keys(patch).length === 0) return err(atlasError('validation_failed', 'nothing to change'));

  const r = app.store.repo('capture').update(studentContext(app.now), captureId, patch as never);
  if (isErr(r)) return r;
  const view = listCaptures(app, { limit: 500 }).find((c) => c.id === captureId);
  return view ? ok(view) : err(atlasError('not_found', 'no such photo'));
}
