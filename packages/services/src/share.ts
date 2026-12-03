/**
 * Sharing with a friend: what a student picks — a book, a few pages of one, the photos of a week's
 * board, their notes, cards, a lesson, the timetable — as one file they can send any way they like
 * (WhatsApp, mail, a USB stick). The friend opens it in their own ATLAS and sees the same things,
 * filed under their own course, marked as shared.
 *
 * The file (`.atlas`) is a gzip'd tar: `atlas-share.json`, which says what each thing is, and the
 * files themselves under `f/<sha-256>`. Nothing in it is trusted on the way in: the manifest is read
 * against a strict schema, every file must hash to its name, every file is checked to be what the
 * item says it is, and the sizes are capped before anything is unpacked into memory.
 *
 * What never goes into one: who teaches the course, anything the student noted about lecturers or
 * exams, their progress, reviews, marks, settings, or where they live — and the hidden data inside
 * photos (location, camera, time taken) is cut out before a photo is packed.
 */

import { createHash, randomUUID } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { z } from 'zod';
import { PDFDocument } from 'pdf-lib';
import { ok, err, isErr, atlasError, type Result, type AtlasError } from '@atlas/contracts';
import { fold } from '@atlas/kernel';
import { createTar, readTar, studentContext } from '@atlas/store';
import type { AtlasApp } from './app.ts';
import { importDocument } from './documents.ts';
import { createNote, storeClip, clipImage } from './notes.ts';
import { createCard } from './cards.ts';
import { activeTerm, addClassMeeting, addLocation, addTopic, createCourse, ensureTopicNode, listClassMeetings, listTopics } from './setup.ts';
import { lessonStepsFrom } from './paths.ts';

export const SHARE_FORMAT = 'atlas-share';
export const SHARE_VERSION = 1;
const MANIFEST = 'atlas-share.json';
/** The whole package, packed and unpacked: a term's slides fit; it is still held in memory. */
export const MAX_SHARE_BYTES = 200 * 1024 * 1024;
/**
 * The most the phone sends or takes in one share. Everything crosses the Wi-Fi sealed, and the
 * phone holds the whole file in memory twice on the way (the bytes and their seal); a book-sized
 * share is the computer's job.
 */
export const PHONE_SHARE_BYTES = 50 * 1024 * 1024;

/** Too big, said for where it was asked: from the phone the way out is the computer. */
const tooBig = (limit: number) =>
  limit < MAX_SHARE_BYTES
    ? atlasError('validation_failed', `that is more than ${limit / 1024 / 1024} MB, the most the phone carries — send it from the computer, or pick less`)
    : atlasError('validation_failed', `that is more than ${limit / 1024 / 1024} MB — share it in two parts`);
const MAX_FILE_BYTES = 100 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
const MAX_ENTRIES = 3000;
const MAX_CUT_PAGES = 600;
/** An opened package waits this long for the student to say where it goes, then is let go. */
const PENDING_TTL_MS = 30 * 60 * 1000;
const MAX_PENDING = 2;

// --- the manifest ------------------------------------------------------------------------------

const key = z.string().regex(/^[a-z][0-9]{1,5}$/);
const sha = z.string().regex(/^[0-9a-f]{64}$/);
const title = z.string().trim().min(1).max(200);
const week = z.number().int().min(1).max(30).nullable();
const unit = z.number().min(0).max(1);
const box = z.object({ x: unit, y: unit, w: unit, h: unit }).strict();
const id = z.string().regex(/^[0-9a-fA-F-]{36}$/);

const ROLES = ['book', 'lecturer_notes', 'past_paper', 'student_notes', 'other'] as const;
const PHOTO_KINDS = ['notes', 'announcement', 'exam_paper', 'book_page', 'other'] as const;
const MEETING_KINDS = ['lecture', 'lab', 'seminar', 'tutorial', 'other'] as const;
const CARD_ORIGINS = ['clip', 'quote', 'image', 'note', 'manual'] as const;
/** What a shared document may be. Anything else stays out, both ways. */
const DOC_TYPES = ['pdf', 'png', 'jpg', 'jpeg', 'docx', 'pptx', 'txt', 'md'] as const;

const shareCourse = z
  .object({
    key,
    code: z.string().trim().max(40).nullable(),
    title,
    topics: z.array(z.object({ key, title, weekNo: week }).strict()).max(300),
  })
  .strict();

const shareItem = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('document'),
      file: sha,
      filename: z.string().min(1).max(200),
      role: z.enum(ROLES).nullable(),
      pages: z.object({ from: z.number().int().min(1), to: z.number().int().min(1), of: z.number().int().min(1) }).strict().nullable(),
      course: key.nullable(),
    })
    .strict(),
  z
    .object({
      type: z.literal('photo'),
      file: sha,
      filename: z.string().min(1).max(200),
      kind: z.enum(PHOTO_KINDS).nullable(),
      weekNo: week,
      course: key.nullable(),
    })
    .strict(),
  z
    .object({
      type: z.literal('note'),
      title,
      body: z.string().max(190_000),
      images: z.array(sha).max(60),
      course: key.nullable(),
      topic: key.nullable(),
    })
    .strict(),
  z
    .object({
      type: z.literal('card'),
      front: z.string().trim().min(1).max(2000),
      back: z.string().max(20_000),
      backText: z.string().max(20_000).nullable(),
      origin: z.enum(CARD_ORIGINS),
      masks: z.array(box).max(24),
      images: z.array(sha).max(8),
      course: key.nullable(),
      topic: key.nullable(),
    })
    .strict(),
  z
    .object({
      type: z.literal('lesson'),
      title,
      hook: z.string().max(1000),
      steps: z.array(z.unknown()).min(1).max(30),
      course: key,
      topic: key,
    })
    .strict(),
  z
    .object({
      type: z.literal('meeting'),
      course: key,
      kind: z.enum(MEETING_KINDS),
      weekday: z.number().int().min(0).max(6),
      start: z.number().int().min(0).max(1439),
      end: z.number().int().min(1).max(1439),
      room: z.string().trim().max(200).nullable(),
      online: z.boolean(),
    })
    .strict(),
]);

export type ShareItem = z.infer<typeof shareItem>;

const manifestSchema = z
  .object({
    format: z.literal(SHARE_FORMAT),
    version: z.literal(SHARE_VERSION),
    id: z.string().uuid(),
    createdAt: z.string().max(40),
    from: z.string().max(60),
    message: z.string().max(1000),
    courses: z.array(shareCourse).max(40),
    items: z.array(shareItem).min(1).max(8000),
    files: z.array(z.object({ sha256: sha, size: z.number().int().min(0).max(MAX_FILE_BYTES) }).strict()).max(MAX_ENTRIES),
  })
  .strict()
  .superRefine((m, ctx) => {
    const courses = new Map(m.courses.map((c) => [c.key, new Set(c.topics.map((t) => t.key))]));
    if (courses.size !== m.courses.length) ctx.addIssue({ code: 'custom', message: 'a course appears twice' });
    const files = new Set(m.files.map((f) => f.sha256));
    m.items.forEach((item, i) => {
      const course = 'course' in item ? item.course : null;
      if (course !== null && !courses.has(course)) ctx.addIssue({ code: 'custom', message: `item ${i} names a course that is not listed` });
      const topic = 'topic' in item ? item.topic : null;
      if (topic !== null && (course === null || !courses.get(course)?.has(topic))) {
        ctx.addIssue({ code: 'custom', message: `item ${i} names a topic outside its course` });
      }
      for (const f of filesOf(item)) if (!files.has(f)) ctx.addIssue({ code: 'custom', message: `item ${i} needs a file that is not listed` });
    });
  });

type Manifest = z.infer<typeof manifestSchema>;

function filesOf(item: ShareItem): string[] {
  if (item.type === 'document' || item.type === 'photo') return [item.file];
  if (item.type === 'note' || item.type === 'card') return [...item.images];
  return [];
}

// --- bytes: what a file is, and what it hides --------------------------------------------------

const sha256 = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex');
const startsWith = (data: Uint8Array, magic: readonly number[]): boolean => magic.every((b, i) => data[i] === b);
const isPng = (d: Uint8Array) => startsWith(d, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const isJpeg = (d: Uint8Array) => startsWith(d, [0xff, 0xd8, 0xff]);
const isPdfBytes = (d: Uint8Array) => startsWith(d, [0x25, 0x50, 0x44, 0x46, 0x2d]);
const isZip = (d: Uint8Array) => startsWith(d, [0x50, 0x4b, 0x03, 0x04]);

function isText(d: Uint8Array): boolean {
  const head = d.subarray(0, 64 * 1024);
  if (head.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(d);
    return true;
  } catch {
    return false;
  }
}

const extOf = (name: string): string => (/\.([a-z0-9]{1,5})$/i.exec(name)?.[1] ?? '').toLowerCase();

/** Whether these bytes are the kind of file the name says, from the bytes alone. */
function fitsName(name: string, data: Uint8Array): boolean {
  switch (extOf(name)) {
    case 'pdf':
      return isPdfBytes(data);
    case 'png':
      return isPng(data);
    case 'jpg':
    case 'jpeg':
      return isJpeg(data);
    case 'docx':
    case 'pptx':
      return isZip(data);
    case 'txt':
    case 'md':
      return isText(data);
    default:
      return false;
  }
}

/** A name to show and store: the last segment, printable, short. Never used as a path. */
function cleanName(raw: string, fallback: string): string {
  const base = raw.split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  const printable = base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '').trim();
  return (printable.length > 0 ? printable : fallback).slice(0, 200);
}

/** A sender's name, as it may appear inside a note: no markup, no line breaks. */
function cleanSender(raw: string): string {
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\u0000-\u001f\u007f[\]()<>!*_`#|\\]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);
}

function cleanMessage(raw: string): string {
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, 1000);
}

/**
 * A JPEG without what a phone writes into it: where it was taken, the camera, the time, the
 * thumbnail. Only the orientation is kept, rewritten on its own, so the photo still stands up.
 * Null when the file does not walk like a JPEG — then it is not shared at all.
 */
export function cleanJpeg(data: Uint8Array): Uint8Array | null {
  if (!isJpeg(data)) return null;
  const kept: Uint8Array[] = [];
  let orientation: number | null = null;
  let jfif: Uint8Array | null = null;
  let i = 2;
  let tail: Uint8Array | null = null;
  while (i + 4 <= data.length) {
    if (data[i] !== 0xff) return null;
    const marker = data[i + 1]!;
    if (marker === 0xff) {
      i++;
      continue;
    }
    if (marker === 0xda) {
      tail = data.subarray(i);
      break;
    }
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      kept.push(data.subarray(i, i + 2));
      i += 2;
      continue;
    }
    const len = (data[i + 2]! << 8) | data[i + 3]!;
    if (len < 2 || i + 2 + len > data.length) return null;
    const segment = data.subarray(i, i + 2 + len);
    const payload = segment.subarray(4);
    if (marker === 0xe1) orientation ??= exifOrientation(payload);
    if (marker === 0xe0 && jfif === null) jfif = segment;
    else if (keepSegment(marker, payload)) kept.push(segment);
    i += 2 + len;
  }
  if (tail === null) return null;
  const parts: Uint8Array[] = [data.subarray(0, 2)];
  if (jfif) parts.push(jfif);
  if (orientation !== null && orientation !== 1) parts.push(orientationSegment(orientation));
  parts.push(...kept, tail);
  return concat(parts);
}

function keepSegment(marker: number, payload: Uint8Array): boolean {
  if (marker === 0xfe) return false; // a comment
  if (marker < 0xe0 || marker > 0xef) return true; // tables, frame: the picture itself
  if (marker === 0xee) return true; // Adobe: how the colours are stored
  if (marker === 0xe2) return new TextDecoder().decode(payload.subarray(0, 12)) === 'ICC_PROFILE\0';
  return false; // EXIF, XMP, IPTC, maker notes
}

function exifOrientation(p: Uint8Array): number | null {
  if (p.length < 14 || new TextDecoder().decode(p.subarray(0, 6)) !== 'Exif\0\0') return null;
  const t = p.subarray(6);
  const le = t[0] === 0x49 && t[1] === 0x49;
  if (!le && !(t[0] === 0x4d && t[1] === 0x4d)) return null;
  const u16 = (o: number) => (o + 2 > t.length ? -1 : le ? t[o]! | (t[o + 1]! << 8) : (t[o]! << 8) | t[o + 1]!);
  const u32 = (o: number) =>
    o + 4 > t.length ? -1 : le ? (t[o]! | (t[o + 1]! << 8) | (t[o + 2]! << 16) | (t[o + 3]! << 24)) >>> 0 : ((t[o]! << 24) | (t[o + 1]! << 16) | (t[o + 2]! << 8) | t[o + 3]!) >>> 0;
  const ifd = u32(4);
  if (ifd < 8) return null;
  const n = u16(ifd);
  if (n < 0 || n > 500) return null;
  for (let k = 0; k < n; k++) {
    const e = ifd + 2 + k * 12;
    if (u16(e) === 0x0112) {
      const v = u16(e + 8);
      return v >= 1 && v <= 8 ? v : null;
    }
  }
  return null;
}

/** An EXIF block holding nothing but the orientation. */
function orientationSegment(v: number): Uint8Array {
  return Uint8Array.from([
    0xff, 0xe1, 0x00, 0x22,
    0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // Exif\0\0
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, // big-endian TIFF, IFD at 8
    0x00, 0x01, // one entry
    0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, v & 0xff, 0x00, 0x00, // Orientation, SHORT, 1
    0x00, 0x00, 0x00, 0x00, // no next IFD
  ]);
}

/** A PNG without its text, time and EXIF chunks. Null when it does not walk like a PNG. */
export function cleanPng(data: Uint8Array): Uint8Array | null {
  if (!isPng(data)) return null;
  const drop = new Set(['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME']);
  const parts: Uint8Array[] = [data.subarray(0, 8)];
  let i = 8;
  while (i + 12 <= data.length) {
    const len = ((data[i]! << 24) | (data[i + 1]! << 16) | (data[i + 2]! << 8) | data[i + 3]!) >>> 0;
    const type = String.fromCharCode(...data.subarray(i + 4, i + 8));
    const end = i + 12 + len;
    if (end > data.length) return null;
    if (!drop.has(type)) parts.push(data.subarray(i, end));
    i = end;
    if (type === 'IEND') return concat(parts);
  }
  return null;
}

function pngSize(data: Uint8Array): { width: number; height: number } | null {
  if (!isPng(data) || data.length < 24 || String.fromCharCode(...data.subarray(12, 16)) !== 'IHDR') return null;
  const u32 = (o: number) => ((data[o]! << 24) | (data[o + 1]! << 16) | (data[o + 2]! << 8) | data[o + 3]!) >>> 0;
  const width = u32(16);
  const height = u32(20);
  return width > 0 && height > 0 && width <= 20_000 && height <= 20_000 ? { width, height } : null;
}

/** A picture or a file, with what it hides taken out; the bytes unchanged for anything else. */
function cleaned(data: Uint8Array): Uint8Array | null {
  if (isJpeg(data)) return cleanJpeg(data);
  if (isPng(data)) return cleanPng(data);
  return data;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

/** Some pages of a PDF, as a PDF of their own, carrying nothing of the original's metadata. */
async function cutPdf(data: Uint8Array, from: number, to: number): Promise<Result<{ bytes: Uint8Array; of: number }, AtlasError>> {
  let source: PDFDocument;
  try {
    source = await PDFDocument.load(data, { updateMetadata: false });
  } catch {
    return err(atlasError('validation_failed', 'this PDF cannot be cut into pages (it may be locked); share it whole instead'));
  }
  const of = source.getPageCount();
  if (from > to || to > of) return err(atlasError('validation_failed', `this PDF has ${of} pages`));
  if (to - from + 1 > MAX_CUT_PAGES) return err(atlasError('validation_failed', `cut at most ${MAX_CUT_PAGES} pages at a time`));
  const out = await PDFDocument.create({ updateMetadata: false });
  const pages = await out.copyPages(source, Array.from({ length: to - from + 1 }, (_, k) => from - 1 + k));
  for (const page of pages) out.addPage(page);
  out.setProducer('ATLAS');
  out.setCreator('ATLAS');
  return ok({ bytes: await out.save(), of });
}

// --- what can be shared ------------------------------------------------------------------------

export interface ShareCatalog {
  readonly courses: { id: string; label: string }[];
  readonly documents: { id: string; filename: string; role: string | null; pages: number | null; bytes: number; courseId: string | null }[];
  readonly photos: { id: string; filename: string; weekNo: number | null; kind: string | null; bytes: number; courseId: string | null }[];
  readonly notes: { id: string; title: string; topic: string | null; courseId: string | null; updatedAt: string }[];
  readonly cards: { id: string; front: string; topic: string | null; courseId: string | null }[];
  readonly lessons: { nodeId: string; title: string; topic: string | null; courseId: string | null; steps: number }[];
  readonly meetings: { id: string; courseId: string; weekday: number; start: number; end: number; kind: string; room: string | null; online: boolean }[];
}

const shareable = (filename: string) => (DOC_TYPES as readonly string[]).includes(extOf(filename));

export function shareCatalog(app: AtlasApp, courseId: string | null): ShareCatalog {
  const db = app.store.db;
  const inCourse = courseId === null ? '' : ' AND x.course_id = ?';
  const args = courseId === null ? [] : [courseId];
  const topicLabel = `(SELECT n.label FROM kg_node n WHERE n.id = x.node_id)`;

  const courses = db
    .all<{ id: string; label: string }>(`SELECT id, COALESCE(code, title) AS label FROM course WHERE deleted_at IS NULL ORDER BY code, title`)
    .map((c) => ({ id: c.id, label: c.label }));

  const documents = db
    .all<{ id: string; filename: string; role: string | null; page_count: number | null; byte_size: number; course_id: string | null }>(
      `SELECT x.id, x.filename, x.role, x.page_count, x.byte_size, x.course_id FROM document x
        WHERE x.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM capture c WHERE c.document_id = x.id AND c.deleted_at IS NULL)${inCourse}
        ORDER BY x.created_at DESC LIMIT 500`,
      args,
    )
    .filter((d) => shareable(d.filename))
    .map((d) => ({ id: d.id, filename: d.filename, role: d.role, pages: d.page_count, bytes: Number(d.byte_size), courseId: d.course_id }));

  const photos = db
    .all<{ id: string; filename: string; week_no: number | null; kind: string | null; byte_size: number; course_id: string | null }>(
      `SELECT x.id, d.filename, x.week_no, x.kind, d.byte_size, x.course_id FROM capture x JOIN document d ON d.id = x.document_id
        WHERE x.deleted_at IS NULL AND d.deleted_at IS NULL AND IFNULL(x.kind, '') <> 'timetable'${inCourse}
        ORDER BY x.week_no IS NULL, x.week_no, x.created_at LIMIT 1000`,
      args,
    )
    .map((p) => ({ id: p.id, filename: p.filename, weekNo: p.week_no, kind: p.kind, bytes: Number(p.byte_size), courseId: p.course_id }));

  const notes = db
    .all<{ id: string; title: string; topic: string | null; course_id: string | null; updated_at: string }>(
      `SELECT x.id, x.title, ${topicLabel} AS topic, x.course_id, x.updated_at FROM note x WHERE x.deleted_at IS NULL${inCourse} ORDER BY x.updated_at DESC LIMIT 1000`,
      args,
    )
    .map((n) => ({ id: n.id, title: n.title, topic: n.topic, courseId: n.course_id, updatedAt: n.updated_at }));

  const cards = db
    .all<{ id: string; front: string; topic: string | null; course_id: string | null }>(
      `SELECT x.id, substr(x.front, 1, 160) AS front, ${topicLabel} AS topic, x.course_id FROM card x WHERE x.deleted_at IS NULL${inCourse} ORDER BY x.created_at DESC LIMIT 3000`,
      args,
    )
    .map((c) => ({ id: c.id, front: c.front, topic: c.topic, courseId: c.course_id }));

  const lessons = db
    .all<{ node_id: string; title: string; topic: string | null; course_id: string | null; steps_json: string }>(
      `SELECT x.node_id, x.title, ${topicLabel} AS topic, x.course_id, x.steps_json FROM lesson_path x WHERE x.deleted_at IS NULL${inCourse} ORDER BY x.week_no, x.created_at LIMIT 300`,
      args,
    )
    .map((l) => ({ nodeId: l.node_id, title: l.title, topic: l.topic, courseId: l.course_id, steps: lessonStepsFrom(safeParse(l.steps_json)).length }))
    .filter((l) => l.steps > 0);

  const places = new Map(db.all<{ id: string; name: string }>(`SELECT id, name FROM campus_location`).map((p) => [p.id, p.name]));
  const meetings = listClassMeetings(app, courseId ?? undefined).map((m) => ({
    id: m.id,
    courseId: m.courseId,
    weekday: m.weekday,
    start: m.startMinute,
    end: m.endMinute,
    kind: m.kind,
    room: m.locationId ? (places.get(m.locationId) ?? null) : null,
    online: m.online,
  }));

  return { courses, documents, photos, notes, cards, lessons, meetings };
}

function safeParse(json: string): unknown {
  try {
    return JSON.parse(json) as unknown;
  } catch {
    return null;
  }
}

// --- making a package --------------------------------------------------------------------------

export const shareExportInput = z
  .object({
    from: z.string().max(60).default(''),
    message: z.string().max(1000).default(''),
    documents: z
      .array(z.object({ id, pages: z.object({ from: z.number().int().min(1), to: z.number().int().min(1) }).strict().nullable().default(null) }).strict())
      .max(300)
      .default([]),
    photos: z.array(id).max(1000).default([]),
    notes: z.array(id).max(1000).default([]),
    cards: z.array(id).max(5000).default([]),
    lessons: z.array(id).max(300).default([]),
    meetings: z.array(id).max(200).default([]),
  })
  .strict();

export interface ShareFile {
  readonly bytes: Uint8Array;
  readonly filename: string;
  readonly items: number;
}

/** Collects what goes into one package: the courses and topics things belong to, and the files. */
class Packer {
  readonly courses = new Map<string, { key: string; code: string | null; title: string; topics: Map<string, { key: string; title: string; weekNo: number | null }> }>();
  readonly files = new Map<string, Uint8Array>();
  readonly items: ShareItem[] = [];
  readonly app: AtlasApp;
  readonly limit: number;
  #bytes = 0;
  #topics = 0;

  constructor(app: AtlasApp, limit: number) {
    this.app = app;
    this.limit = limit;
  }

  course(courseId: string | null): string | null {
    if (courseId === null) return null;
    const known = this.courses.get(courseId);
    if (known) return known.key;
    const row = this.app.store.repo('course').findById(courseId);
    if (!row) return null;
    const topics = new Map<string, { key: string; title: string; weekNo: number | null }>();
    for (const t of listTopics(this.app, courseId).slice(0, 300)) {
      if (t.nodeId) topics.set(t.nodeId, { key: `t${++this.#topics}`, title: t.title.slice(0, 200), weekNo: t.weekNo !== null && t.weekNo >= 1 && t.weekNo <= 30 ? t.weekNo : null });
    }
    const made = { key: `c${this.courses.size + 1}`, code: row.code ? String(row.code).slice(0, 40) : null, title: String(row.title).slice(0, 200), topics };
    this.courses.set(courseId, made);
    return made.key;
  }

  /** The course and topic keys of a topic node, when it belongs to a course. */
  topic(courseId: string | null, nodeId: string | null): { course: string | null; topic: string | null } {
    const course = this.course(courseId);
    if (course === null || nodeId === null || courseId === null) return { course, topic: null };
    return { course, topic: this.courses.get(courseId)?.topics.get(nodeId)?.key ?? null };
  }

  file(data: Uint8Array): Result<string, AtlasError> {
    if (data.byteLength > MAX_FILE_BYTES) return err(atlasError('validation_failed', `one file is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB`));
    const hash = sha256(data);
    if (!this.files.has(hash)) {
      this.#bytes += data.byteLength;
      if (this.#bytes > this.limit) return err(tooBig(this.limit));
      this.files.set(hash, data);
    }
    return ok(hash);
  }

  /** A note's or card's own pictures, carried along; any other picture reference left as it is. */
  pictures(text: string, into: string[]): Result<string, AtlasError> {
    let failure: AtlasError | null = null;
    const out = text.replace(/!\[([^\]\n]*)\]\(\/api\/notes\/clips\/([0-9a-fA-F-]{36})\)/g, (whole, alt: string, clipId: string) => {
      if (failure) return whole;
      const image = clipImage(this.app, clipId);
      if (!image.ok) return alt;
      const clean = cleanPng(image.value);
      if (!clean) return alt;
      const hash = this.file(clean);
      if (!hash.ok) {
        failure = hash.error;
        return whole;
      }
      if (!into.includes(hash.value)) into.push(hash.value);
      return `![${alt}](atlas-share:${hash.value})`;
    });
    return failure ? err(failure) : ok(out);
  }
}

/** `limit`: the most the finished file may weigh — less when it is for the phone (PHONE_SHARE_BYTES). */
export async function exportShare(app: AtlasApp, raw: unknown, limit: number = MAX_SHARE_BYTES): Promise<Result<ShareFile, AtlasError>> {
  const parsed = shareExportInput.safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', 'that is not something to share'));
  const pick = parsed.data;
  const p = new Packer(app, Math.min(limit, MAX_SHARE_BYTES));
  const db = app.store.db;

  for (const d of pick.documents) {
    const row = app.store.repo('document').findById(d.id);
    if (!row) return err(atlasError('not_found', 'one of those files is no longer in your library'));
    const filename = cleanName(String(row.filename), 'document');
    if (!shareable(filename)) return err(atlasError('validation_failed', `"${filename}" is not a kind of file that can be shared`));
    const blob = app.store.blobs.get(String(row.blob_hash));
    if (isErr(blob)) return blob;
    let data: Uint8Array | null = blob.value;
    let pages: { from: number; to: number; of: number } | null = null;
    let name = filename;
    if (d.pages) {
      if (!isPdfBytes(data)) return err(atlasError('validation_failed', `only a PDF can be cut into pages — "${filename}" is shared whole or not at all`));
      const cut = await cutPdf(data, d.pages.from, d.pages.to);
      if (isErr(cut)) return err(atlasError('validation_failed', `"${filename}": ${cut.error.message}`));
      data = cut.value.bytes;
      pages = { from: d.pages.from, to: d.pages.to, of: cut.value.of };
      name = `${filename.replace(/\.pdf$/i, '')} (${d.pages.from}-${d.pages.to}).pdf`.slice(0, 200);
    } else {
      data = cleaned(data);
      if (data === null) return err(atlasError('validation_failed', `"${filename}" could not be read to take its hidden details out, so it is not shared`));
    }
    const file = p.file(data);
    if (isErr(file)) return file;
    const role = row.role ? String(row.role) : null;
    p.items.push({
      type: 'document',
      file: file.value,
      filename: name,
      role: (ROLES as readonly string[]).includes(role ?? '') ? (role as (typeof ROLES)[number]) : null,
      pages,
      course: p.course(row.course_id ? String(row.course_id) : null),
    });
  }

  for (const captureId of pick.photos) {
    const row = db.get<{ document_id: string; kind: string | null; week_no: number | null; course_id: string | null; filename: string; blob_hash: string }>(
      `SELECT c.document_id, c.kind, c.week_no, c.course_id, d.filename, d.blob_hash FROM capture c JOIN document d ON d.id = c.document_id
        WHERE c.id = ? AND c.deleted_at IS NULL AND d.deleted_at IS NULL`,
      [captureId],
    );
    if (!row) return err(atlasError('not_found', 'one of those photos is no longer here'));
    // A timetable picture can carry a name and student number; the timetable is shared as classes instead.
    if (row.kind === 'timetable') continue;
    const blob = app.store.blobs.get(row.blob_hash);
    if (isErr(blob)) return blob;
    const data = isJpeg(blob.value) || isPng(blob.value) ? cleaned(blob.value) : isPdfBytes(blob.value) ? blob.value : null;
    if (data === null) return err(atlasError('validation_failed', `"${row.filename}" could not be read to take its hidden details out, so it is not shared`));
    const file = p.file(data);
    if (isErr(file)) return file;
    const kind = (PHOTO_KINDS as readonly string[]).includes(row.kind ?? '') ? (row.kind as (typeof PHOTO_KINDS)[number]) : null;
    const ext = isJpeg(data) ? 'jpg' : isPng(data) ? 'png' : 'pdf';
    p.items.push({
      type: 'photo',
      file: file.value,
      filename: `${cleanName(row.filename, 'photo').replace(/\.[a-z0-9]{1,5}$/i, '')}.${ext}`.slice(0, 200),
      kind,
      weekNo: row.week_no !== null && row.week_no >= 1 && row.week_no <= 30 ? row.week_no : null,
      course: p.course(row.course_id),
    });
  }

  for (const noteId of pick.notes) {
    const row = app.store.repo('note').findById(noteId);
    if (!row) return err(atlasError('not_found', 'one of those notes is no longer here'));
    const images: string[] = [];
    const body = p.pictures(String(row.body ?? ''), images);
    if (isErr(body)) return body;
    if (body.value.length > 190_000) return err(atlasError('validation_failed', `the note "${String(row.title)}" is too long to share`));
    p.items.push({
      type: 'note',
      title: String(row.title).slice(0, 200),
      body: body.value,
      images,
      ...p.topic(row.course_id ? String(row.course_id) : null, row.node_id ? String(row.node_id) : null),
    });
  }

  for (const cardId of pick.cards) {
    const row = db.get<{ front: string; back: string; back_text: string | null; origin: string; masks_json: string | null; course_id: string | null; node_id: string | null }>(
      `SELECT front, back, back_text, origin, masks_json, course_id, node_id FROM card WHERE id = ? AND deleted_at IS NULL`,
      [cardId],
    );
    if (!row) return err(atlasError('not_found', 'one of those cards is no longer here'));
    const images: string[] = [];
    const front = p.pictures(row.front, images);
    if (isErr(front)) return front;
    const back = p.pictures(row.back, images);
    if (isErr(back)) return back;
    const masks = z.array(box).max(24).safeParse(safeParse(row.masks_json ?? '[]'));
    p.items.push({
      type: 'card',
      front: front.value.slice(0, 2000),
      back: back.value.slice(0, 20_000),
      backText: row.back_text ? row.back_text.slice(0, 20_000) : null,
      origin: (CARD_ORIGINS as readonly string[]).includes(row.origin) ? (row.origin as (typeof CARD_ORIGINS)[number]) : 'manual',
      masks: masks.success ? masks.data : [],
      images: images.slice(0, 8),
      ...p.topic(row.course_id, row.node_id),
    });
  }

  for (const nodeId of pick.lessons) {
    const row = db.get<{ title: string; hook: string; steps_json: string; course_id: string | null }>(
      `SELECT title, hook, steps_json, course_id FROM lesson_path WHERE node_id = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1`,
      [nodeId],
    );
    if (!row) return err(atlasError('not_found', 'one of those lessons is no longer here'));
    const steps = lessonStepsFrom(safeParse(row.steps_json));
    const placed = p.topic(row.course_id, nodeId);
    if (steps.length === 0 || placed.course === null || placed.topic === null) continue;
    p.items.push({ type: 'lesson', title: row.title.slice(0, 200), hook: row.hook.slice(0, 1000), steps, course: placed.course, topic: placed.topic });
  }

  const places = new Map(db.all<{ id: string; name: string }>(`SELECT id, name FROM campus_location`).map((l) => [l.id, l.name]));
  const meetings = new Map(listClassMeetings(app).map((m) => [m.id, m]));
  for (const meetingId of pick.meetings) {
    const m = meetings.get(meetingId);
    if (!m) return err(atlasError('not_found', 'one of those classes is no longer in your timetable'));
    const course = p.course(m.courseId);
    if (course === null) continue;
    p.items.push({
      type: 'meeting',
      course,
      kind: (MEETING_KINDS as readonly string[]).includes(m.kind) ? (m.kind as (typeof MEETING_KINDS)[number]) : 'lecture',
      weekday: m.weekday,
      start: m.startMinute,
      end: m.endMinute,
      room: m.online || !m.locationId ? null : (places.get(m.locationId) ?? null)?.slice(0, 200) ?? null,
      online: m.online,
    });
  }

  if (p.items.length === 0) return err(atlasError('validation_failed', 'pick at least one thing to share'));

  const manifest: Manifest = {
    format: SHARE_FORMAT,
    version: SHARE_VERSION,
    id: randomUUID(),
    createdAt: app.now,
    from: cleanSender(pick.from),
    message: cleanMessage(pick.message),
    courses: [...p.courses.values()].map((c) => ({ key: c.key, code: c.code, title: c.title, topics: [...c.topics.values()] })),
    items: p.items,
    files: [...p.files].map(([hash, data]) => ({ sha256: hash, size: data.byteLength })),
  };
  // The package is read back against the same rules a friend's copy will be: what one cannot open is not made.
  const check = manifestSchema.safeParse(manifest);
  if (!check.success) return err(atlasError('validation_failed', 'the package did not come out right; nothing was made'));

  const tar = createTar([
    { name: MANIFEST, data: new TextEncoder().encode(JSON.stringify(manifest)) },
    ...[...p.files].map(([hash, data]) => ({ name: `f/${hash}`, data })),
  ]);
  const bytes = new Uint8Array(gzipSync(tar, { level: 6 }));
  if (bytes.byteLength > p.limit) return err(tooBig(p.limit));

  const firstCourse = manifest.courses[0];
  const label = firstCourse ? (firstCourse.code ?? firstCourse.title) : 'share';
  const slug = fold(label).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'share';
  const filename = `ATLAS-${slug}-${app.now.slice(0, 10)}.atlas`;

  app.store.repo('share_log').insert(studentContext(app.now), {
    direction: 'out',
    package_id: manifest.id,
    sender: manifest.from || null,
    message: manifest.message || null,
    made_at: app.now,
    summary_json: JSON.stringify({ counts: countTypes(manifest.items), courses: manifest.courses.map((c) => c.code ?? c.title), filename, bytes: bytes.byteLength }),
  } as never);

  return ok({ bytes, filename, items: manifest.items.length });
}

function countTypes(items: readonly ShareItem[]): Record<ShareItem['type'], number> {
  const out = { document: 0, photo: 0, note: 0, card: 0, lesson: 0, meeting: 0 };
  for (const item of items) out[item.type]++;
  return out;
}

// --- opening one -------------------------------------------------------------------------------

interface Pending {
  readonly manifest: Manifest;
  readonly files: Map<string, Uint8Array>;
  /** Why an item cannot be taken in, by its index: its file is missing, damaged or not what it says. */
  readonly problems: Map<number, string>;
  readonly openedAt: number;
  /** How big the file was, for the preview shown again. */
  readonly bytes: number;
}

const pending = new Map<string, Pending>();

function sweepPending(): void {
  const now = Date.now();
  for (const [k, v] of pending) if (now - v.openedAt > PENDING_TTL_MS) pending.delete(k);
  while (pending.size >= MAX_PENDING) {
    const oldest = pending.keys().next().value;
    if (oldest === undefined) break;
    pending.delete(oldest);
  }
}

export type CourseChoice = { to: 'existing'; courseId: string } | { to: 'new' } | { to: 'none' };

export interface SharePreview {
  readonly pendingId: string;
  readonly from: string;
  readonly message: string;
  readonly createdAt: string;
  /** When this same package was opened here before, if it was. */
  readonly openedBefore: string | null;
  readonly courses: {
    key: string;
    code: string | null;
    title: string;
    topics: number;
    items: number;
    suggestion: CourseChoice;
    suggestionLabel: string | null;
  }[];
  readonly items: {
    index: number;
    type: ShareItem['type'];
    label: string;
    course: string | null;
    weekNo: number | null;
    pages: { from: number; to: number; of: number } | null;
    weekday: number | null;
    start: number | null;
    end: number | null;
    bytes: number | null;
    /** Already here: the same file, note or card. */
    have: boolean;
    /** Why it cannot be taken in, as a short code; null when it can. */
    problem: string | null;
  }[];
  readonly bytes: number;
}

const notShare = () => err(atlasError('validation_failed', 'this is not an ATLAS share file, or it was damaged on the way'));

export function openShare(app: AtlasApp, data: Uint8Array): Result<SharePreview, AtlasError> {
  if (data.byteLength > MAX_SHARE_BYTES) return err(atlasError('validation_failed', `a share file is at most ${MAX_SHARE_BYTES / 1024 / 1024} MB`));
  if (!startsWith(data, [0x1f, 0x8b])) return notShare();

  let entries: { name: string; data: Uint8Array }[];
  try {
    // The cap is on what comes out, so a small file that unpacks into gigabytes stops at the cap.
    const tar = gunzipSync(data, { maxOutputLength: MAX_SHARE_BYTES + 4 * 1024 * 1024 });
    entries = readTar(new Uint8Array(tar.buffer, tar.byteOffset, tar.byteLength), MAX_ENTRIES);
  } catch {
    return notShare();
  }

  const head = entries.find((e) => e.name === MANIFEST);
  if (!head || head.data.byteLength > MAX_MANIFEST_BYTES) return notShare();
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(head.data));
  } catch {
    return notShare();
  }
  const version = z.object({ format: z.literal(SHARE_FORMAT), version: z.number().int() }).safeParse(json);
  if (!version.success) return notShare();
  if (version.data.version > SHARE_VERSION) {
    return err(atlasError('validation_failed', 'this was made by a newer ATLAS — update ATLAS to open it'));
  }
  const parsed = manifestSchema.safeParse(json);
  if (!parsed.success) return notShare();
  const manifest = parsed.data;

  // Every file must be named for its own hash, once, and listed; anything else in the archive is ignored.
  const listed = new Map(manifest.files.map((f) => [f.sha256, f.size]));
  const files = new Map<string, Uint8Array>();
  for (const entry of entries) {
    const m = /^f\/([0-9a-f]{64})$/.exec(entry.name);
    if (!m) continue;
    const hash = m[1]!;
    if (files.has(hash)) return notShare();
    if (!listed.has(hash) || listed.get(hash) !== entry.data.byteLength) continue;
    if (sha256(entry.data) !== hash) continue;
    files.set(hash, entry.data);
  }

  const problems = new Map<number, string>();
  manifest.items.forEach((item, i) => {
    const needed = filesOf(item);
    if (needed.some((h) => !files.has(h))) return void problems.set(i, 'missing');
    if (item.type === 'document') {
      const name = cleanName(item.filename, 'document');
      if (!shareable(name)) return void problems.set(i, 'kind');
      if (!fitsName(name, files.get(item.file)!)) return void problems.set(i, 'damaged');
    }
    if (item.type === 'photo') {
      const f = files.get(item.file)!;
      if (!isJpeg(f) && !isPng(f) && !isPdfBytes(f)) return void problems.set(i, 'damaged');
    }
    if ((item.type === 'note' || item.type === 'card') && item.images.some((h) => pngSize(files.get(h)!) === null)) {
      return void problems.set(i, 'damaged');
    }
    if (item.type === 'lesson' && lessonStepsFrom(item.steps).length < 3) return void problems.set(i, 'damaged');
    if (item.type === 'meeting' && item.end <= item.start) return void problems.set(i, 'damaged');
  });

  sweepPending();
  const pendingId = randomUUID();
  pending.set(pendingId, { manifest, files, problems, openedAt: Date.now(), bytes: data.byteLength });
  return ok(preview(app, pendingId, manifest, files, problems, data.byteLength));
}

/**
 * A file opened already, shown again: what the window does when a `.atlas` file was double-clicked
 * (the window opened it with the core and hands the page only its id). Worked out afresh, so what
 * is "already here" is what is here now.
 */
export function previewShare(app: AtlasApp, pendingId: string): Result<SharePreview, AtlasError> {
  const open = pending.get(pendingId);
  if (!open || Date.now() - open.openedAt > PENDING_TTL_MS) {
    pending.delete(pendingId);
    return err(atlasError('not_found', 'that share is no longer open — open the file again'));
  }
  return ok(preview(app, pendingId, open.manifest, open.files, open.problems, open.bytes));
}

/** Course codes compared the way people write them: case, spaces and dashes aside. */
const codeKey = (code: string) => fold(code).replace(/[^a-z0-9]/g, '');
const titleKey = (t: string) => fold(t).replace(/[^a-z0-9]+/g, ' ').trim();

function suggestCourse(app: AtlasApp, course: Manifest['courses'][number]): { choice: CourseChoice; label: string | null } {
  const rows = app.store.db.all<{ id: string; code: string | null; title: string }>(`SELECT id, code, title FROM course WHERE deleted_at IS NULL`);
  const byCode = course.code ? rows.find((r) => r.code && codeKey(r.code) === codeKey(course.code!) && codeKey(r.code).length > 0) : undefined;
  const byTitle = byCode ?? rows.find((r) => titleKey(r.title) === titleKey(course.title));
  return byTitle ? { choice: { to: 'existing', courseId: byTitle.id }, label: byTitle.code ?? byTitle.title } : { choice: { to: 'new' }, label: null };
}

function itemLabel(item: ShareItem): string {
  switch (item.type) {
    case 'document':
    case 'photo':
      return cleanName(item.filename, item.type);
    case 'note':
    case 'lesson':
      return item.title;
    case 'card':
      return item.front.replace(/!\[[^\]\n]*\]\([^)]*\)/g, '').trim().slice(0, 140) || '…';
    case 'meeting':
      return item.room ?? '';
  }
}

function preview(app: AtlasApp, pendingId: string, manifest: Manifest, files: Map<string, Uint8Array>, problems: Map<number, string>, bytes: number): SharePreview {
  const db = app.store.db;
  const before = db.get<{ made_at: string; created_at: string }>(
    `SELECT made_at, created_at FROM share_log WHERE package_id = ? AND direction = 'in' AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1`,
    [manifest.id],
  );
  const courses = manifest.courses.map((c) => {
    const s = suggestCourse(app, c);
    return {
      key: c.key,
      code: c.code,
      title: c.title,
      topics: c.topics.length,
      items: manifest.items.filter((i) => 'course' in i && i.course === c.key).length,
      suggestion: s.choice,
      suggestionLabel: s.label,
    };
  });

  const items = manifest.items.map((item, index) => {
    let have = false;
    if (item.type === 'document' || item.type === 'photo') {
      have = db.get(`SELECT 1 AS x FROM document WHERE blob_hash = ? AND deleted_at IS NULL`, [item.file]) !== undefined;
    } else if (item.type === 'note') {
      have = db
        .all<{ body: string }>(`SELECT body FROM note WHERE deleted_at IS NULL AND lower(title) = lower(?)`, [item.title])
        .some((n) => n.body.endsWith(item.body.trim()) && item.images.length === 0);
    } else if (item.type === 'card' && item.images.length === 0) {
      have = db.get(`SELECT 1 AS x FROM card WHERE deleted_at IS NULL AND lower(trim(front)) = lower(trim(?)) AND trim(back) = trim(?)`, [item.front, item.back]) !== undefined;
    }
    return {
      index,
      type: item.type,
      label: itemLabel(item),
      course: 'course' in item ? item.course : null,
      weekNo: item.type === 'photo' ? item.weekNo : null,
      pages: item.type === 'document' ? item.pages : null,
      weekday: item.type === 'meeting' ? item.weekday : null,
      start: item.type === 'meeting' ? item.start : null,
      end: item.type === 'meeting' ? item.end : null,
      bytes: item.type === 'document' || item.type === 'photo' ? (files.get(item.file)?.byteLength ?? null) : null,
      have,
      problem: problems.get(index) ?? null,
    };
  });

  return {
    pendingId,
    from: cleanSender(manifest.from),
    message: cleanMessage(manifest.message),
    createdAt: Number.isNaN(Date.parse(manifest.createdAt)) ? '' : manifest.createdAt,
    openedBefore: before ? before.created_at : null,
    courses,
    items,
    bytes,
  };
}

// --- taking it in ------------------------------------------------------------------------------

export const shareAcceptInput = z
  .object({
    pendingId: z.string().uuid(),
    courses: z
      .record(
        key,
        z.discriminatedUnion('to', [
          z.object({ to: z.literal('existing'), courseId: id }).strict(),
          z.object({ to: z.literal('new') }).strict(),
          z.object({ to: z.literal('none') }).strict(),
        ]),
      )
      .default({}),
    skip: z.array(z.number().int().min(0)).max(8000).default([]),
    lang: z.enum(['tr', 'en']).default('en'),
  })
  .strict();

export interface ShareReceipt {
  readonly added: Record<ShareItem['type'], number>;
  /** Already here, so not added again. */
  readonly already: number;
  readonly coursesMade: number;
  readonly topicsMade: number;
  readonly skipped: { label: string; why: string }[];
}

/** Where things of one course in the package land here, and its topics, found or made as needed. */
class Landing {
  readonly made: { courses: number; topics: number } = { courses: 0, topics: 0 };
  readonly #course = new Map<string, string | null>();
  readonly #topic = new Map<string, string | null>();
  readonly #topicIds = new Map<string, { title: string; nodeId: string | null; topicId: string; weekNo: number | null }[]>();

  readonly app: AtlasApp;
  readonly manifest: Manifest;
  readonly choices: Record<string, CourseChoice>;

  constructor(app: AtlasApp, manifest: Manifest, choices: Record<string, CourseChoice>) {
    this.app = app;
    this.manifest = manifest;
    this.choices = choices;
  }

  course(key: string | null): string | null {
    if (key === null) return null;
    if (this.#course.has(key)) return this.#course.get(key)!;
    const source = this.manifest.courses.find((c) => c.key === key);
    const choice = this.choices[key] ?? (source ? suggestCourse(this.app, source).choice : { to: 'none' as const });
    let courseId: string | null = null;
    if (choice.to === 'existing') {
      courseId = this.app.store.repo('course').findById(choice.courseId) ? choice.courseId : null;
    } else if (choice.to === 'new' && source) {
      const term = activeTerm(this.app);
      const made = createCourse(this.app, term?.id ?? null, { title: source.title, ...(source.code ? { code: source.code } : {}), priorityWeight: 1 });
      if (made.ok) {
        courseId = made.value;
        this.made.courses++;
        // A new course gets the friend's topic list: the same course, the same syllabus.
        for (const t of source.topics) {
          const topic = addTopic(this.app, courseId, { title: t.title, weekNo: t.weekNo });
          if (topic.ok) {
            this.made.topics++;
            this.#topic.set(`${key}/${t.key}`, topic.value.nodeId);
          }
        }
      }
    }
    this.#course.set(key, courseId);
    return courseId;
  }

  /** The topic's node here: the same title, else the one topic of that week, else made. */
  topic(courseKey: string | null, topicKey: string | null): string | null {
    if (courseKey === null || topicKey === null) return null;
    const courseId = this.course(courseKey);
    if (courseId === null) return null;
    const k = `${courseKey}/${topicKey}`;
    if (this.#topic.has(k)) return this.#topic.get(k)!;
    const source = this.manifest.courses.find((c) => c.key === courseKey)?.topics.find((t) => t.key === topicKey);
    if (!source) return null;
    let here = this.#topicIds.get(courseId);
    if (!here) {
      here = listTopics(this.app, courseId).map((t) => ({ title: t.title, nodeId: t.nodeId, topicId: t.id, weekNo: t.weekNo }));
      this.#topicIds.set(courseId, here);
    }
    const byTitle = here.find((t) => titleKey(t.title) === titleKey(source.title));
    const sameWeek = source.weekNo === null ? [] : here.filter((t) => t.weekNo === source.weekNo);
    const found = byTitle ?? (sameWeek.length === 1 ? sameWeek[0] : undefined);
    let nodeId: string | null = null;
    if (found) {
      nodeId = found.nodeId;
      if (nodeId === null) {
        const node = ensureTopicNode(this.app, found.topicId);
        nodeId = node.ok ? String(node.value) : null;
      }
    } else {
      const made = addTopic(this.app, courseId, { title: source.title, weekNo: source.weekNo });
      if (made.ok) {
        nodeId = String(made.value.nodeId);
        this.made.topics++;
        here.push({ title: source.title, nodeId, topicId: made.value.topicId, weekNo: source.weekNo });
      }
    }
    this.#topic.set(k, nodeId);
    return nodeId;
  }
}

/**
 * Pictures of a shared note or card, stored here as this student's own clips; every other picture
 * or link to a path on this computer is turned into plain text. A friend's file decides what is
 * shown, never what this computer is asked for.
 */
function landPictures(app: AtlasApp, text: string, files: Map<string, Uint8Array>, stored: Map<string, string>): string {
  const withPictures = text.replace(/!\[([^\]\n]*)\]\(([^)\s]*)\)/g, (_whole, alt: string, url: string) => {
    const m = /^atlas-share:([0-9a-f]{64})$/.exec(url);
    const label = alt.replace(/[[\]]/g, '').trim();
    if (!m) return label ? `🖼 ${label}` : '🖼';
    const hash = m[1]!;
    let clipId = stored.get(hash);
    if (clipId === undefined) {
      const data = files.get(hash);
      const size = data ? pngSize(data) : null;
      const clean = data ? cleanPng(data) : null;
      const saved = clean && size ? storeClip(app, clean, size) : null;
      if (!saved || !saved.ok) return label ? `🖼 ${label}` : '🖼';
      clipId = saved.value.mediaAssetId;
      stored.set(hash, clipId);
    }
    return `![${label}](/api/notes/clips/${clipId})`;
  });
  // Links that point into this computer rather than out to the web keep their words only.
  return withPictures.replace(/(?<!!)\[([^\]\n]*)\]\(([^)\s]*)\)/g, (whole, words: string, url: string) =>
    /^(https?:|mailto:)/i.test(url) ? whole : words,
  );
}

export async function acceptShare(app: AtlasApp, raw: unknown): Promise<Result<ShareReceipt, AtlasError>> {
  const parsed = shareAcceptInput.safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', 'that is not an answer to an opened share'));
  const input = parsed.data;
  const open = pending.get(input.pendingId);
  if (!open || Date.now() - open.openedAt > PENDING_TTL_MS) {
    pending.delete(input.pendingId);
    return err(atlasError('not_found', 'that share is no longer open — open the file again'));
  }
  // Taken once: a second click does not add everything twice.
  pending.delete(input.pendingId);

  const { manifest, files, problems } = open;
  const skip = new Set(input.skip);
  const land = new Landing(app, manifest, input.courses as Record<string, CourseChoice>);
  const ctx = studentContext(app.now);
  const sender = cleanSender(manifest.from);
  const day = app.now.slice(0, 10);
  const by =
    input.lang === 'tr'
      ? sender ? `${sender} paylaştı · ${day}` : `Seninle paylaşıldı · ${day}`
      : sender ? `Shared by ${sender} · ${day}` : `Shared with you · ${day}`;

  const added = { document: 0, photo: 0, note: 0, card: 0, lesson: 0, meeting: 0 };
  let already = 0;
  const skipped: { label: string; why: string }[] = [];
  const log: { type: string; id: string; label: string }[] = [];
  const clips = new Map<string, string>();
  const batchId = randomUUID();
  const places = app.store.db.all<{ id: string; name: string }>(`SELECT id, name FROM campus_location WHERE deleted_at IS NULL`);
  const meetingsHere = listClassMeetings(app);

  // In an order where nothing waits on what comes after it.
  const order: ShareItem['type'][] = ['meeting', 'document', 'photo', 'note', 'card', 'lesson'];
  const indexed = manifest.items.map((item, index) => ({ item, index }));
  for (const type of order) {
    for (const { item, index } of indexed) {
      if (item.type !== type || skip.has(index)) continue;
      const label = itemLabel(item);
      const problem = problems.get(index);
      if (problem) {
        skipped.push({ label, why: problem });
        continue;
      }

      if (item.type === 'meeting') {
        const courseId = land.course(item.course);
        if (courseId === null) {
          skipped.push({ label, why: 'no_course' });
          continue;
        }
        if (meetingsHere.some((m) => m.courseId === courseId && m.weekday === item.weekday && m.startMinute === item.start)) {
          already++;
          continue;
        }
        let locationId: string | null = null;
        if (!item.online && item.room) {
          const found = places.find((p) => titleKey(p.name) === titleKey(item.room!));
          if (found) locationId = found.id;
          else {
            const made = addLocation(app, null, { name: item.room, latitude: null, longitude: null });
            if (made.ok) {
              locationId = made.value;
              places.push({ id: made.value, name: item.room });
            }
          }
        }
        const made = addClassMeeting(app, courseId, {
          kind: item.kind,
          weekday: item.weekday,
          startMinute: item.start,
          endMinute: item.end,
          locationId,
          startsOn: null,
          endsOn: null,
          online: item.online,
        });
        if (made.ok) {
          added.meeting++;
          meetingsHere.push({ id: made.value, courseId: courseId as never, kind: item.kind, weekday: item.weekday, startMinute: item.start, endMinute: item.end, locationId, instructor: null, startsOn: null, endsOn: null, online: item.online });
        } else skipped.push({ label, why: made.error.message });
        continue;
      }

      if (item.type === 'document' || item.type === 'photo') {
        const courseId = land.course(item.course);
        const data = files.get(item.file)!;
        const filename = cleanName(item.filename, item.type);
        const imported = await importDocument(app, { data, filename, courseId, extract: false });
        let documentId: string;
        let fresh = true;
        if (imported.ok) documentId = imported.value.ingest.documentId;
        else if (imported.error.kind === 'conflict' && typeof imported.error.details?.documentId === 'string') {
          documentId = imported.error.details.documentId;
          fresh = false;
        } else {
          skipped.push({ label, why: imported.error.message });
          continue;
        }
        if (item.type === 'document') {
          if (!fresh) {
            already++;
            continue;
          }
          if (item.role) app.store.repo('document').update(ctx, documentId, { role: item.role } as never);
          added.document++;
          log.push({ type: 'document', id: documentId, label: filename });
          continue;
        }
        if (app.store.repo('capture').findOne({ document_id: documentId })) {
          already++;
          continue;
        }
        const capture = app.store.repo('capture').insert(ctx, {
          document_id: documentId,
          batch_id: batchId,
          origin: 'desk',
          state: 'sorted',
          kind: item.kind,
          captured_at: app.now,
          capture_basis: 'uploaded',
          course_id: courseId,
          course_basis: courseId ? 'student' : null,
          week_no: item.weekNo,
          reason: by,
        } as never);
        if (isErr(capture)) skipped.push({ label, why: capture.error.message });
        else {
          added.photo++;
          log.push({ type: 'photo', id: String(capture.value.id), label: filename });
        }
        continue;
      }

      if (item.type === 'note') {
        const courseId = land.course(item.course);
        const nodeId = land.topic(item.course, item.topic);
        const body = landPictures(app, item.body.trim(), files, clips);
        const twin = app.store.db
          .all<{ body: string }>(`SELECT body FROM note WHERE deleted_at IS NULL AND lower(title) = lower(?)`, [item.title])
          .some((n) => n.body.endsWith(body));
        if (twin) {
          already++;
          continue;
        }
        const made = createNote(app, { title: item.title, body: `> ${by}\n\n${body}`, courseId, nodeId });
        if (made.ok) {
          added.note++;
          log.push({ type: 'note', id: made.value.id, label: item.title });
        } else skipped.push({ label, why: made.error.message });
        continue;
      }

      if (item.type === 'card') {
        const courseId = land.course(item.course);
        const nodeId = land.topic(item.course, item.topic);
        const made = createCard(app, {
          front: landPictures(app, item.front, files, clips),
          back: landPictures(app, item.back, files, clips),
          backText: item.backText,
          origin: item.origin,
          courseId,
          nodeId,
          masks: item.masks.length > 0 ? item.masks : null,
        });
        if (made.ok) added.card++;
        else if (made.error.kind === 'conflict') already++;
        else skipped.push({ label, why: made.error.message });
        continue;
      }

      // A lesson, for a topic here that has none yet: one written from the student's own material wins.
      const courseId = land.course(item.course);
      const nodeId = land.topic(item.course, item.topic);
      if (courseId === null || nodeId === null) {
        skipped.push({ label, why: 'no_course' });
        continue;
      }
      if (app.store.db.get(`SELECT 1 AS x FROM lesson_path WHERE node_id = ? AND deleted_at IS NULL`, [nodeId]) !== undefined) {
        already++;
        continue;
      }
      const steps = lessonStepsFrom(item.steps);
      const weekNo = manifest.courses.find((c) => c.key === item.course)?.topics.find((t) => t.key === item.topic)?.weekNo ?? null;
      const made = app.store.repo('lesson_path').insert(ctx, {
        node_id: nodeId,
        course_id: courseId,
        week_no: weekNo,
        title: item.title,
        hook: item.hook,
        steps_json: JSON.stringify(steps),
        source_hash: null,
        model: 'shared',
      } as never);
      if (isErr(made)) skipped.push({ label, why: made.error.message });
      else {
        added.lesson++;
        log.push({ type: 'lesson', id: nodeId, label: item.title });
      }
    }
  }

  const receipt: ShareReceipt = { added, already, coursesMade: land.made.courses, topicsMade: land.made.topics, skipped: skipped.slice(0, 200) };
  app.store.repo('share_log').insert(ctx, {
    direction: 'in',
    package_id: manifest.id,
    sender: sender || null,
    message: cleanMessage(manifest.message) || null,
    made_at: Number.isNaN(Date.parse(manifest.createdAt)) ? app.now : manifest.createdAt,
    summary_json: JSON.stringify({ ...receipt, items: log.slice(0, 500) }),
  } as never);
  return ok(receipt);
}

/** Let go of an opened package without taking anything from it. */
export function closeShare(pendingId: string): void {
  pending.delete(pendingId);
}

// --- what was sent and received ----------------------------------------------------------------

export interface ShareLogEntry {
  readonly id: string;
  readonly direction: 'in' | 'out';
  readonly sender: string | null;
  readonly message: string | null;
  readonly madeAt: string;
  readonly at: string;
  readonly summary: unknown;
}

export function shareHistory(app: AtlasApp): ShareLogEntry[] {
  return app.store.db
    .all<{ id: string; direction: 'in' | 'out'; sender: string | null; message: string | null; made_at: string; created_at: string; summary_json: string }>(
      `SELECT id, direction, sender, message, made_at, created_at, summary_json FROM share_log WHERE deleted_at IS NULL ORDER BY created_at DESC LIMIT 60`,
    )
    .map((r) => ({ id: r.id, direction: r.direction, sender: r.sender, message: r.message, madeAt: r.made_at, at: r.created_at, summary: safeParse(r.summary_json) }));
}
