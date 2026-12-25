/**
 * Flashcards: made from what the student captures, reviewed on a schedule, on the desk and the phone.
 *
 * The back of a card is what was captured — a picture clipped from a slide, a sentence quoted from
 * the book, a photo, a few lines from a note — kept as Markdown in the notes' dialect, so it renders
 * the same everywhere and a clip stays a picture. The front is the student's question; a model
 * offers one, written from what the back says (a clipped picture is read first, on this computer),
 * and the student takes it with Tab or writes their own.
 *
 * Scheduling is FSRS with learning steps (kernel `cards.ts`), aimed at the course's next exam: a
 * card for a course examined on Thursday comes back before Thursday whatever its interval says.
 * Reviews from the phone arrive later, with the moment they were made and a reference that makes
 * a review sent twice count once.
 */

import { z } from 'zod';
import { ok, err, isErr, atlasError, epochMs, instant, type Result, type AtlasError, type IsoInstant, type SraRating } from '@atlas/contracts';
import { scheduleCard, previewCard, cardState, parseMarkdown, plainText, type ScheduleContext, hasCloze, clozeFull, clozeFront } from '@atlas/kernel';
import { transcribePages } from '@atlas/ingestion';
import { studentContext } from '@atlas/store';
import type { AtlasApp } from './app.ts';
import { clipImage } from './notes.ts';
import { bestPageText } from './ocr.ts';
import { num, parseJson, txResult } from './util.ts';

const id = z.string().regex(/^[0-9a-fA-F-]{36}$/);

/** New cards shown in a day, as a flashcard program's default. Reviews are never capped. */
export const NEW_CARDS_PER_DAY = 20;
const DAY_MS = 86_400_000;
const CLIP_URL = /\/api\/notes\/clips\/([0-9a-fA-F-]{36})/g;

export const cardOrigins = ['clip', 'quote', 'image', 'note', 'manual'] as const;
export type CardOrigin = (typeof cardOrigins)[number];

export interface CardView {
  readonly id: string;
  readonly front: string;
  readonly back: string;
  readonly origin: CardOrigin;
  readonly courseId: string | null;
  readonly courseLabel: string | null;
  readonly nodeId: string | null;
  readonly nodeLabel: string | null;
  readonly sourceDocumentId: string | null;
  readonly sourceFilename: string | null;
  readonly sourcePage: number | null;
  readonly state: string;
  readonly dueAt: string | null;
  readonly reps: number;
  readonly lapses: number;
  readonly intervalDays: number;
  readonly createdAt: string;
  /** Regions of the back's first picture covered on the front, as fractions of its size. */
  readonly masks: readonly CardMask[];
  /** Where on its source page it came from, as fractions of the page; null when not from a box. */
  readonly sourceRect: CardMask | null;
  /** What each rating would do now: "1 min", "10 min", "3 d", "8 d". */
  readonly preview: Record<SraRating, string>;
}

// --- making, changing, removing --------------------------------------------------------------

export interface CardMask {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

const unit = z.number().min(0).max(1);
const masksInput = z.array(z.object({ x: unit, y: unit, w: unit, h: unit })).max(24);

/** Stored masks, read back defensively: anything that is not a box inside the picture is dropped. */
function masksOf(raw: unknown): CardMask[] {
  if (typeof raw !== 'string' || raw.length === 0) return [];
  try {
    const parsed = masksInput.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data.filter((m) => m.w > 0.005 && m.h > 0.005) : [];
  } catch {
    return [];
  }
}

export const cardInput = z.object({
  front: z.string().trim().min(1).max(2000),
  /** May be empty for a sentence with a hidden part: its answer is the sentence itself. */
  back: z.string().trim().max(20_000).default(''),
  backText: z.string().max(20_000).nullish(),
  origin: z.enum(cardOrigins).default('manual'),
  courseId: id.nullish(),
  nodeId: id.nullish(),
  sourceDocumentId: id.nullish(),
  sourcePage: z.number().int().min(1).max(100_000).nullish(),
  masks: masksInput.nullish(),
  sourceRect: z.object({ x: unit, y: unit, w: unit, h: unit }).nullish(),
});

/** A stored box, read back defensively. */
function rectOf(raw: unknown): CardMask | null {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  try {
    const parsed = z.object({ x: unit, y: unit, w: unit, h: unit }).safeParse(JSON.parse(raw));
    return parsed.success && parsed.data.w > 0.005 && parsed.data.h > 0.005 ? parsed.data : null;
  } catch {
    return null;
  }
}

export function createCard(app: AtlasApp, raw: unknown): Result<CardView, AtlasError> {
  const parsed = cardInput.safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', 'a card needs a front and a back'));
  const input = { ...parsed.data, back: parsed.data.back || (hasCloze(parsed.data.front) ? clozeFull(parsed.data.front) : '') };
  if (input.back.length === 0) return err(atlasError('validation_failed', 'a card needs a front and a back'));
  const courseId = input.courseId && app.store.repo('course').findById(input.courseId) ? input.courseId : null;
  const nodeId = input.nodeId && app.store.repo('kg_node').findById(input.nodeId) ? input.nodeId : null;
  const documentId = input.sourceDocumentId && app.store.repo('document').findById(input.sourceDocumentId) ? input.sourceDocumentId : null;

  // The same question about the same thing twice is one card: the second is turned away, saying so.
  const twin = app.store.db.get<{ id: string }>(
    `SELECT id FROM card WHERE deleted_at IS NULL AND lower(trim(front)) = lower(trim(?)) AND trim(back) = trim(?) LIMIT 1`,
    [input.front, input.back],
  );
  if (twin) return err(atlasError('conflict', 'that card is already in your deck'));

  const made = app.store.repo('card').insert(studentContext(app.now), {
    course_id: courseId,
    node_id: nodeId,
    front: input.front,
    back: input.back,
    back_text: input.backText?.trim() || plainBack(input.back) || null,
    origin: input.origin,
    source_document_id: documentId,
    source_page: documentId ? (input.sourcePage ?? null) : null,
    source_rect_json: documentId && input.sourcePage && input.sourceRect ? JSON.stringify(input.sourceRect) : null,
    masks_json: input.masks && input.masks.length > 0 ? JSON.stringify(input.masks) : null,
    state: 'new',
  } as never);
  if (isErr(made)) return made;
  const view = cardView(app, String(made.value.id));
  return view ? ok(view) : err(atlasError('storage_failure', 'the card could not be read back'));
}

export const cardPatch = z.object({
  front: z.string().trim().min(1).max(2000).optional(),
  back: z.string().trim().min(1).max(20_000).optional(),
  courseId: id.nullable().optional(),
  nodeId: id.nullable().optional(),
  suspended: z.boolean().optional(),
  masks: masksInput.nullable().optional(),
  /** A new box on the page (the picture was taken again), with its page. */
  sourceRect: z.object({ x: unit, y: unit, w: unit, h: unit }).nullable().optional(),
  sourcePage: z.number().int().min(1).max(100_000).optional(),
});

export function updateCard(app: AtlasApp, cardId: string, raw: unknown): Result<CardView, AtlasError> {
  const parsed = cardPatch.safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', 'that is not a change to a card'));
  const row = app.store.repo('card').findById(cardId);
  if (!row) return err(atlasError('not_found', 'no such card'));
  const p = parsed.data;
  const patch: Record<string, unknown> = {};
  if (p.front !== undefined) patch.front = p.front;
  if (p.back !== undefined) {
    patch.back = p.back;
    patch.back_text = plainBack(p.back) || row.back_text;
  }
  if (p.courseId !== undefined) patch.course_id = p.courseId && app.store.repo('course').findById(p.courseId) ? p.courseId : null;
  if (p.nodeId !== undefined) patch.node_id = p.nodeId && app.store.repo('kg_node').findById(p.nodeId) ? p.nodeId : null;
  if (p.masks !== undefined) patch.masks_json = p.masks && p.masks.length > 0 ? JSON.stringify(p.masks) : null;
  if (p.sourceRect !== undefined) patch.source_rect_json = p.sourceRect ? JSON.stringify(p.sourceRect) : null;
  if (p.sourcePage !== undefined && row.source_document_id) patch.source_page = p.sourcePage;
  if (p.suspended === true) patch.state = 'suspended';
  if (p.suspended === false && String(row.state) === 'suspended') patch.state = num(row.reps) > 0 ? 'review' : 'new';
  const updated = app.store.repo('card').update(studentContext(app.now), cardId, patch as never);
  if (isErr(updated)) return updated;
  const view = cardView(app, cardId);
  return view ? ok(view) : err(atlasError('storage_failure', 'the card could not be read back'));
}

export function deleteCard(app: AtlasApp, cardId: string): Result<{ id: string }, AtlasError> {
  const gone = app.store.repo('card').softDelete(studentContext(app.now), cardId, 'deleted by the student');
  return isErr(gone) ? gone : ok({ id: cardId });
}

// --- reading cards ----------------------------------------------------------------------------

const VIEW_SQL = `
  SELECT c.*, co.code AS course_code, co.title AS course_title, k.label AS node_label, d.filename AS source_filename
    FROM card c
    LEFT JOIN course co ON co.id = c.course_id
    LEFT JOIN kg_node k ON k.id = c.node_id
    LEFT JOIN document d ON d.id = c.source_document_id AND d.deleted_at IS NULL
   WHERE c.deleted_at IS NULL`;

type CardRow = Record<string, unknown>;

function toView(app: AtlasApp, row: CardRow): CardView {
  const state = cardState(row as never);
  return {
    id: String(row.id),
    front: String(row.front),
    back: String(row.back),
    origin: String(row.origin) as CardOrigin,
    courseId: row.course_id ? String(row.course_id) : null,
    courseLabel: row.course_code ? String(row.course_code) : row.course_title ? String(row.course_title) : null,
    nodeId: row.node_id ? String(row.node_id) : null,
    nodeLabel: row.node_label ? String(row.node_label) : null,
    sourceDocumentId: row.source_filename ? String(row.source_document_id) : null,
    sourceFilename: row.source_filename ? String(row.source_filename) : null,
    sourcePage: row.source_page === null || row.source_page === undefined ? null : num(row.source_page),
    state: String(row.state),
    dueAt: row.due_at ? String(row.due_at) : null,
    reps: num(row.reps),
    lapses: num(row.lapses),
    intervalDays: Number(row.interval_days) || 0,
    createdAt: String(row.created_at),
    masks: masksOf(row.masks_json),
    sourceRect: rectOf(row.source_rect_json),
    preview: previewCard(state, app.now, examContext(app, row.course_id ? String(row.course_id) : null)),
  };
}

export function cardView(app: AtlasApp, cardId: string): CardView | null {
  const row = app.store.db.get<CardRow>(`${VIEW_SQL} AND c.id = ?`, [cardId]);
  return row ? toView(app, row) : null;
}

export interface CardMark {
  readonly cardId: string;
  readonly page: number;
  readonly rect: CardMask;
  readonly front: string;
  readonly origin: CardOrigin;
}

/** The boxes on a document's pages that are already cards: the reader marks them. */
export function cardMarks(app: AtlasApp, documentId: string): CardMark[] {
  const rows = app.store.db.all<{ id: string; source_page: number; source_rect_json: string; front: string; origin: string }>(
    `SELECT id, source_page, source_rect_json, front, origin FROM card
      WHERE deleted_at IS NULL AND source_document_id = ? AND source_page IS NOT NULL AND source_rect_json IS NOT NULL
      LIMIT 5000`,
    [documentId],
  );
  const out: CardMark[] = [];
  for (const r of rows) {
    const rect = rectOf(r.source_rect_json);
    if (rect) out.push({ cardId: String(r.id), page: num(r.source_page), rect, front: String(r.front).slice(0, 300), origin: String(r.origin) as CardOrigin });
  }
  return out;
}

export const listCardsQuery = z.object({
  courseId: id.optional(),
  nodeId: id.optional(),
  q: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

export function listCards(app: AtlasApp, raw: unknown): CardView[] {
  const query = listCardsQuery.safeParse(raw ?? {});
  const q = query.success ? query.data : {};
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (q.courseId) {
    where.push('c.course_id = ?');
    args.push(q.courseId);
  }
  if (q.nodeId) {
    where.push('c.node_id = ?');
    args.push(q.nodeId);
  }
  if (q.q && q.q.trim()) {
    where.push(`(c.front LIKE ? ESCAPE '\\' OR IFNULL(c.back_text, '') LIKE ? ESCAPE '\\')`);
    const like = `%${q.q.trim().replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
    args.push(like, like);
  }
  const rows = app.store.db.all<CardRow>(
    `${VIEW_SQL}${where.length > 0 ? ` AND ${where.join(' AND ')}` : ''} ORDER BY c.created_at DESC LIMIT ${q.limit ?? 300}`,
    args,
  );
  return rows.map((r) => toView(app, r));
}

export interface DeckView {
  readonly courseId: string | null;
  readonly courseLabel: string;
  readonly nodeId: string | null;
  readonly nodeLabel: string | null;
  readonly total: number;
  /** Due now: learning, relearning and review cards whose time has come. */
  readonly due: number;
  readonly fresh: number;
  readonly suspended: number;
}

/** Every course, and every topic under it, with how many of its cards wait. */
export function cardDecks(app: AtlasApp): { decks: DeckView[]; dueNow: number; newToday: number; newLeft: number } {
  const rows = app.store.db.all<{
    course_id: string | null;
    course_label: string | null;
    node_id: string | null;
    node_label: string | null;
    total: number;
    due: number;
    fresh: number;
    suspended: number;
  }>(
    `SELECT c.course_id, COALESCE(co.code, co.title) AS course_label, c.node_id, k.label AS node_label,
            COUNT(*) AS total,
            SUM(CASE WHEN c.state IN ('learning','review','relearning') AND c.due_at <= ? THEN 1 ELSE 0 END) AS due,
            SUM(CASE WHEN c.state = 'new' THEN 1 ELSE 0 END) AS fresh,
            SUM(CASE WHEN c.state = 'suspended' THEN 1 ELSE 0 END) AS suspended
       FROM card c
       LEFT JOIN course co ON co.id = c.course_id
       LEFT JOIN kg_node k ON k.id = c.node_id
      WHERE c.deleted_at IS NULL
      GROUP BY c.course_id, c.node_id
      ORDER BY course_label, node_label`,
    [app.now],
  );
  const newToday = newCardsToday(app);
  const decks = rows.map((r) => ({
    courseId: r.course_id,
    courseLabel: r.course_label ?? 'No course',
    nodeId: r.node_id,
    nodeLabel: r.node_label,
    total: num(r.total),
    due: num(r.due),
    fresh: num(r.fresh),
    suspended: num(r.suspended),
  }));
  return {
    decks,
    dueNow: decks.reduce((n, d) => n + d.due, 0),
    newToday,
    newLeft: Math.max(0, NEW_CARDS_PER_DAY - newToday),
  };
}

/** New cards first seen in the last day — the daily allowance is counted against these. */
function newCardsToday(app: AtlasApp): number {
  const since = instant(epochMs(app.now) - DAY_MS);
  return num(
    app.store.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM card_review WHERE deleted_at IS NULL AND state_before = 'new' AND reviewed_at >= ?`, [since])?.n,
  );
}

export const queueQuery = z.object({
  courseId: id.optional(),
  nodeId: id.optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

/**
 * What to review now, in order: cards in their learning steps whose minutes are up, then the day's
 * due reviews (most overdue first), then new cards up to what is left of the day's allowance.
 */
export function reviewQueue(app: AtlasApp, raw: unknown): { cards: CardView[]; newLeft: number } {
  const parsed = queueQuery.safeParse(raw ?? {});
  const q = parsed.success ? parsed.data : {};
  const scope: string[] = [];
  const args: string[] = [];
  if (q.courseId) {
    scope.push('c.course_id = ?');
    args.push(q.courseId);
  }
  if (q.nodeId) {
    scope.push('c.node_id = ?');
    args.push(q.nodeId);
  }
  const and = scope.length > 0 ? ` AND ${scope.join(' AND ')}` : '';
  const limit = q.limit ?? 200;
  const due = app.store.db.all<CardRow>(
    `${VIEW_SQL}${and} AND c.state IN ('learning','review','relearning') AND c.due_at <= ?
      ORDER BY CASE c.state WHEN 'review' THEN 1 ELSE 0 END, c.due_at LIMIT ${limit}`,
    [...args, app.now],
  );
  const newLeft = Math.max(0, NEW_CARDS_PER_DAY - newCardsToday(app));
  const fresh = newLeft > 0
    ? app.store.db.all<CardRow>(`${VIEW_SQL}${and} AND c.state = 'new' ORDER BY c.created_at LIMIT ${Math.min(newLeft, limit)}`, args)
    : [];
  return { cards: [...due, ...fresh].slice(0, limit).map((r) => toView(app, r)), newLeft };
}

// --- reviewing --------------------------------------------------------------------------------

/** The course's next exam, which no card of it should be scheduled past. */
function examContext(app: AtlasApp, courseId: string | null): ScheduleContext {
  if (!courseId) return {};
  const next = app.store.db.get<{ at: string }>(
    `SELECT scheduled_at AS at FROM assessment WHERE course_id = ? AND deleted_at IS NULL AND scheduled_at IS NOT NULL AND scheduled_at > ?
      ORDER BY scheduled_at LIMIT 1`,
    [courseId, app.now],
  );
  return next ? { examAt: next.at as IsoInstant, examRelevant: true } : {};
}

export const reviewInput = z.object({
  cardId: id,
  rating: z.enum(['again', 'hard', 'good', 'easy']),
  answerMs: z.number().int().min(0).max(3_600_000).nullish(),
  /** From the phone: when it was answered there, and a reference that makes a resend count once. */
  reviewedAt: z.string().datetime().nullish(),
  clientRef: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/).nullish(),
});

export function reviewCard(app: AtlasApp, raw: unknown, device: string | null = null): Result<CardView | null, AtlasError> {
  const parsed = reviewInput.safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', 'that is not an answer to a card'));
  const input = parsed.data;
  // A withdrawn review still holds its reference: the same answer sent again stays withdrawn.
  if (input.clientRef && app.store.db.get(`SELECT 1 AS one FROM card_review WHERE client_ref = ?`, [input.clientRef])) {
    return ok(cardView(app, input.cardId)); // already counted
  }
  const row = app.store.repo('card').findById(input.cardId);
  if (!row) return err(atlasError('not_found', 'no such card'));
  if (String(row.state) === 'suspended') return err(atlasError('conflict', 'that card is suspended'));

  // A review made on the phone keeps its own moment, if it is a believable one.
  const now = epochMs(app.now);
  const told = input.reviewedAt ? Date.parse(input.reviewedAt) : NaN;
  const at = Number.isFinite(told) && told <= now && told > now - 30 * DAY_MS ? instant(told) : app.now;

  const before = cardState(row as never);
  const step = scheduleCard(before, input.rating, at, examContext(app, row.course_id ? String(row.course_id) : null));
  const next = step.next;
  const ctx = studentContext(app.now);
  const updated = app.store.repo('card').update(ctx, input.cardId, {
    stability: next.stability,
    difficulty: next.difficulty,
    reps: next.reps,
    lapses: next.lapses,
    state: next.state,
    due_at: next.dueAt,
    last_reviewed_at: next.lastReviewedAt,
    interval_days: next.intervalDays,
  } as never);
  if (isErr(updated)) return updated;
  const logged = app.store.repo('card_review').insert(ctx, {
    card_id: input.cardId,
    rating: input.rating,
    reviewed_at: at,
    elapsed_days: before.lastReviewedAt ? Math.max(0, (epochMs(at) - epochMs(before.lastReviewedAt)) / DAY_MS) : 0,
    scheduled_days: next.intervalDays,
    stability_before: before.stability,
    stability_after: next.stability,
    state_before: before.state,
    state_after: next.state,
    answer_ms: input.answerMs ?? null,
    before_json: JSON.stringify(before),
    device,
    client_ref: input.clientRef ?? null,
  } as never);
  if (isErr(logged)) return logged;
  return ok(cardView(app, input.cardId));
}

const undoInput = z.object({ cardId: id });

/**
 * Take back the last answer to a card: its schedule goes back to what it was, and the review is
 * withdrawn. Only the card's latest answer, and only one made here since reviews began keeping
 * what they replaced.
 */
export function undoReview(app: AtlasApp, raw: unknown): Result<CardView, AtlasError> {
  const parsed = undoInput.safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', 'which card?'));
  const cardId = parsed.data.cardId;
  const card = app.store.repo('card').findById(cardId);
  if (!card) return err(atlasError('not_found', 'no such card'));
  const last = app.store.db.get<{ id: string; before_json: string | null }>(
    `SELECT id, before_json FROM card_review WHERE card_id = ? AND deleted_at IS NULL ORDER BY reviewed_at DESC, created_at DESC LIMIT 1`,
    [cardId],
  );
  const before = last?.before_json ? parseJson<Record<string, unknown> | null>(last.before_json, null) : null;
  if (!last || !before || typeof before.state !== 'string') return err(atlasError('conflict', 'there is no answer to take back for that card'));

  return txResult(app.store, () => {
    const ctx = studentContext(app.now);
    const restored = app.store.repo('card').update(ctx, cardId, {
      stability: Number(before.stability) || 0,
      difficulty: Number(before.difficulty) || 0,
      reps: Math.max(0, Math.trunc(Number(before.reps) || 0)),
      lapses: Math.max(0, Math.trunc(Number(before.lapses) || 0)),
      // A suspended card stays suspended; otherwise the state it had.
      state: String(card.state) === 'suspended' ? 'suspended' : before.state,
      due_at: typeof before.dueAt === 'string' ? before.dueAt : null,
      last_reviewed_at: typeof before.lastReviewedAt === 'string' ? before.lastReviewedAt : null,
      interval_days: Number(before.intervalDays) || 0,
    } as never);
    if (isErr(restored)) return restored;
    const withdrawn = app.store.repo('card_review').softDelete(ctx, last.id, 'taken back by the student');
    if (isErr(withdrawn)) return withdrawn;
    const view = cardView(app, cardId);
    return view ? ok(view) : err(atlasError('storage_failure', 'the card could not be read back'));
  });
}

// --- how the deck is doing ----------------------------------------------------------------------

export interface CardStats {
  readonly total: number;
  readonly byState: Readonly<Record<string, number>>;
  /** Cards coming due on each of the next seven days, today first (today includes what is overdue). */
  readonly forecast: readonly { readonly date: string; readonly due: number }[];
  /** Of the answers to cards already learned, in the last 30 days, the share that were remembered. */
  readonly retention: { readonly remembered: number; readonly answers: number; readonly pct: number | null };
  readonly reviewedToday: number;
  /** Days in a row, ending today or yesterday, with at least one card answered. */
  readonly streakDays: number;
  /** Cards forgotten again and again: the card is the problem, not the memory. */
  readonly leeches: readonly { readonly id: string; readonly front: string; readonly lapses: number; readonly courseLabel: string | null }[];
}

const LEECH_LAPSES = 4;

/** How the deck is doing; with a course, that course's cards only (the streak is the student's own, kept whole). */
export function cardStats(app: AtlasApp, courseId: string | null = null): CardStats {
  const zone = app.clock.timeZone();
  const dayOf = (iso: string): string => new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date(iso));
  const today = dayOf(app.now);
  const now = epochMs(app.now);

  const cards = app.store.db.all<{ id: string; front: string; state: string; due_at: string | null; lapses: number; course_code: string | null }>(
    `SELECT c.id, c.front, c.state, c.due_at, c.lapses, co.code AS course_code
       FROM card c LEFT JOIN course co ON co.id = c.course_id WHERE c.deleted_at IS NULL${courseId ? ' AND c.course_id = ?' : ''}`,
    courseId ? [courseId] : [],
  );
  const byState: Record<string, number> = {};
  for (const c of cards) byState[c.state] = (byState[c.state] ?? 0) + 1;

  const days = Array.from({ length: 7 }, (_, i) => dayOf(instant(now + i * DAY_MS)));
  const due = new Map(days.map((d) => [d, 0]));
  for (const c of cards) {
    if (c.state === 'new' || c.state === 'suspended' || !c.due_at) continue;
    const day = Date.parse(c.due_at) <= now ? today : dayOf(c.due_at);
    if (due.has(day)) due.set(day, (due.get(day) ?? 0) + 1);
  }

  const since = instant(now - 30 * DAY_MS);
  const answers = app.store.db.all<{ rating: string; state_before: string; reviewed_at: string; card_id: string }>(
    `SELECT rating, state_before, reviewed_at, card_id FROM card_review WHERE deleted_at IS NULL AND reviewed_at >= ? ORDER BY reviewed_at`,
    [since],
  );
  const inScope = new Set(cards.map((c) => c.id));
  const scoped = courseId ? answers.filter((a) => inScope.has(a.card_id)) : answers;
  const mature = scoped.filter((a) => a.state_before === 'review');
  const remembered = mature.filter((a) => a.rating !== 'again').length;

  const active = new Set(answers.map((a) => dayOf(a.reviewed_at)));
  let streakDays = 0;
  // Today not done yet does not break a streak that ran to yesterday.
  let cursor = active.has(today) ? now : now - DAY_MS;
  while (active.has(dayOf(instant(cursor)))) {
    streakDays++;
    cursor -= DAY_MS;
  }

  return {
    total: cards.length,
    byState,
    forecast: days.map((date) => ({ date, due: due.get(date) ?? 0 })),
    retention: { remembered, answers: mature.length, pct: mature.length >= 5 ? Math.round((remembered / mature.length) * 100) : null },
    reviewedToday: scoped.filter((a) => dayOf(a.reviewed_at) === today).length,
    streakDays,
    leeches: cards
      .filter((c) => c.lapses >= LEECH_LAPSES && c.state !== 'suspended')
      .sort((a, b) => b.lapses - a.lapses)
      .slice(0, 10)
      .map((c) => ({ id: c.id, front: clozeFront(c.front), lapses: c.lapses, courseLabel: c.course_code })),
  };
}

// --- a front, suggested -----------------------------------------------------------------------

/** The words of a back: Markdown taken off, pictures left out (not even their "clip" label). */
function plainBack(back: string): string {
  const withoutPictures = back.replace(/!\[[^\]\n[]{0,500}\]\([^)\s]{0,4096}\)/g, ' ');
  return plainText(parseMarkdown(withoutPictures)).replace(/\s+/g, ' ').trim().slice(0, 20_000);
}

/**
 * What a clipped picture says, read on this computer. `sure` when the vision model read it; a
 * rougher reading (no model awake) is still enough to tell what the clip is about — its heading,
 * its words — and is used for the question only, never kept with the card. Null when nothing could.
 */
async function readClip(app: AtlasApp, mediaAssetId: string): Promise<{ text: string; sure: boolean } | null> {
  const bytes = clipImage(app, mediaAssetId);
  if (isErr(bytes)) return null;
  const read = await transcribePages(app.ai, { data: bytes.value, pageNumbers: [1], isPdf: false });
  if (isErr(read)) return null;
  const text = (read.value[0]?.text ?? '').trim();
  const sure = Boolean(read.value[0]?.model);
  if (text.length === 0 || (!sure && text.length < 30)) return null;
  return { text: text.slice(0, 4000), sure };
}

export const suggestInput = z.object({
  back: z.string().max(20_000),
  backText: z.string().max(20_000).nullish(),
  courseId: id.nullish(),
  nodeId: id.nullish(),
  sourceDocumentId: id.nullish(),
  sourcePage: z.number().int().min(1).max(100_000).nullish(),
  /** Fronts already offered, so a second ask gives a different one. */
  avoid: z.array(z.string().max(500)).max(5).optional(),
});

/**
 * The front of a card, written for its back: one question whose answer is what the back holds.
 * A picture on the back is read first (the transcription comes back too, to keep with the card).
 */
export async function suggestFront(app: AtlasApp, raw: unknown): Promise<Result<{ front: string; backText: string | null }, AtlasError>> {
  const parsed = suggestInput.safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', 'nothing to write a question for'));
  const input = parsed.data;

  let backText = input.backText?.trim() || plainBack(input.back);
  const clip = [...input.back.matchAll(CLIP_URL)][0]?.[1];
  // What goes to the model as the back, and what is handed back to keep with the card: a rough
  // reading of a picture serves the first and not the second.
  let kept = backText;
  let rough = false;
  if (clip && !input.backText) {
    const read = await readClip(app, clip);
    if (read) {
      backText = [backText, read.text].filter((t) => t.length > 0).join('\n');
      if (read.sure) kept = backText;
      else rough = true;
    }
  }
  const node = input.nodeId ? app.store.repo('kg_node').findById(input.nodeId) : null;
  // The question is about what was clipped, and only that. With nothing read from the back there
  // is nothing to ask about: the rest of the page — its exercises, its other results — is not the
  // card, and a question written from it is a question about something else.
  if (backText.trim().length === 0) {
    return err(
      atlasError(
        'insufficient_evidence',
        clip ? 'the picture could not be read just now — write the front, or ask again in a moment' : 'there is nothing on the back to write a question for yet',
      ),
    );
  }
  // The page is shown only to place a short back (which theorem "it" is, what $f$ stands for);
  // a back that says enough by itself is asked about by itself.
  const page =
    backText.trim().length < 160 && input.sourceDocumentId && input.sourcePage
      ? bestPageText(app, input.sourceDocumentId, input.sourcePage)
      : null;

  const answered = await app.ai.text(
    'generate_question',
    [
      {
        role: 'user',
        content: [
          'Write the FRONT of a flashcard for a university student. The BACK is below: it is what the',
          'student captured from their lecturer\'s notes or book, and it is the answer. The front is the question that',
          'this back answers, so that seeing the front, the student has to recall the back.',
          '',
          '- One question or prompt, at most 25 words. Nothing the student has to recall may be on the front: not the',
          '  formula, the condition, the name or the result the back gives — only what identifies what is asked.',
          '  Never "What does the card say" or "What is shown".',
          '- The question must be answered by the BACK and by nothing else. Decide first what the back IS, then ask for',
          '  exactly that: a definition → "Define …" or "What is …?"; a theorem → "State …"; a formula → "What is the',
          '  formula for …?"; a list of facts, properties or remarks under a heading → "What are the facts about …?" or',
          '  "State the properties of …", using the heading\'s own subject; a method → "How do you …?"; a worked example',
          '  → "Solve …" with the data given.',
          '- Never set an exercise or a problem to solve unless the back itself is the worked solution of that very',
          '  problem. A back that states facts is asked for its facts, not for an application of them.',
          '- Precise: name the object, the condition, the case. A heading such as "Facts", "Remarks" or "Properties"',
          '  does not say what the card is about: name the subject from what the items actually state ("the zeros of a',
          '  polynomial of degree $n$", not "polynomials"), and when the back is a list, say how many items it has —',
          '  "State the three facts about the zeros of a polynomial of degree $n$."',
          '- In the language the back is written in. Mathematics in LaTeX between single dollar signs, single backslashes.',
          '- Reply with the front only: no quotes, no label, no explanation.',
          ...(node ? ['', `Topic: ${String(node.label)}`] : []),
          ...(clip
            ? [
                '',
                rough
                  ? 'The back is a picture, read roughly: symbols may be garbled, but its heading and words say what it is about.'
                  : 'Part of the back is a picture; what could be read from it is included below.',
              ]
            : []),
          '',
          'BACK:',
          '"""',
          backText.slice(0, 4000),
          '"""',
          ...(page
            ? [
                '',
                'The page the back was taken from. Use it ONLY to understand what the back refers to. The page also holds',
                'other results, examples and exercises: they are NOT part of this card — do not ask about them.',
                '"""',
                page.slice(0, 2000),
                '"""',
              ]
            : []),
          ...((input.avoid ?? []).length > 0 ? ['', 'Already offered — write a different one:', ...(input.avoid ?? []).map((a) => `- ${a}`)] : []),
        ].join('\n'),
      },
    ],
    { requires: [], sensitivity: ['coursework'], minQuality: 0.6 },
  );
  if (isErr(answered)) return answered;
  const front = tidyFront(answered.value.text);
  if (front.length === 0) return err(atlasError('provider_error', 'no question came back — ask again'));
  return ok({ front, backText: kept.trim() || null });
}

/** A model's front made fit for the field: the first real line, labels and quotes taken off. */
export function tidyFront(raw: string): string {
  const line =
    raw
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.length > 0 && !/^(front|question|soru|ön yüz)\s*:?\s*$/i.test(l)) ?? '';
  return line
    .replace(/^(front|question|soru|ön yüz)\s*:\s*/i, '')
    .replace(/^\*\*(.+)\*\*$/, '$1')
    .replace(/^["“'`]+|["”'`]+$/g, '')
    .trim()
    .slice(0, 300);
}

// --- the phone's pack ---------------------------------------------------------------------------

const PACK_DAYS = 3;
const MAX_PACK_DAYS = 14;

/** When the phone's current trip ends (an instant), kept on the desk. */
const TRIP_KEY = 'phone.trip_until';

/**
 * The phone is going away for `days` days (0 ends a trip). Until then every card pack — the
 * window's and the phone's background job's — covers the rest of the trip, so a sync at home the
 * morning of departure does not shrink the pack back to three days.
 */
export function setPhoneTrip(app: AtlasApp, days: number): { until: string | null; days: number } {
  const span = Number.isInteger(days) ? Math.min(Math.max(days, 0), MAX_PACK_DAYS) : 0;
  if (span === 0) {
    app.store.db.run('DELETE FROM setting WHERE key = ?', [TRIP_KEY]);
    return { until: null, days: 0 };
  }
  const until = instant(epochMs(app.now) + span * DAY_MS);
  app.store.db.run(
    `INSERT INTO setting (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    [TRIP_KEY, JSON.stringify(until), app.now],
  );
  return { until, days: span };
}

/** Days left of the phone's trip (counting the day it ends), or null when none is under way. */
export function tripDaysLeft(app: AtlasApp): number | null {
  const row = app.store.db.get<{ value_json: string }>('SELECT value_json FROM setting WHERE key = ?', [TRIP_KEY]);
  if (!row) return null;
  let until: unknown;
  try {
    until = JSON.parse(row.value_json);
  } catch {
    return null;
  }
  if (typeof until !== 'string') return null;
  const left = Date.parse(until) - epochMs(app.now);
  if (!Number.isFinite(left) || left <= 0) return null;
  return Math.min(Math.ceil(left / DAY_MS) + 1, MAX_PACK_DAYS);
}

/** When the current trip ends, or null. */
export function phoneTripUntil(app: AtlasApp): string | null {
  const row = app.store.db.get<{ value_json: string }>('SELECT value_json FROM setting WHERE key = ?', [TRIP_KEY]);
  if (!row || tripDaysLeft(app) === null) return null;
  try {
    const until: unknown = JSON.parse(row.value_json);
    return typeof until === 'string' ? until : null;
  } catch {
    return null;
  }
}
const PACK_IMAGE_BYTES = 3_500_000;

export interface PackCard {
  readonly id: string;
  readonly front: string;
  /** The back, its clips replaced by the pictures themselves where the budget allows. */
  readonly back: string;
  readonly courseLabel: string | null;
  readonly nodeLabel: string | null;
  readonly state: string;
  readonly stability: number;
  readonly difficulty: number;
  readonly reps: number;
  readonly lapses: number;
  readonly dueAt: string | null;
  readonly lastReviewedAt: string | null;
  readonly intervalDays: number;
  /** Regions of the back's first picture covered on the front. */
  readonly masks: readonly CardMask[];
}

/**
 * The cards the phone may need before it is home again: everything due in the next few days and a
 * few days' worth of new cards, with their pictures inside them (up to a budget, the soonest first),
 * so a review on the bus needs nothing from the desk. The phone schedules them with the same kernel
 * and sends its answers back; the desk schedules again from those answers, in their order.
 */
export function phoneCardPack(app: AtlasApp, days?: number): { cards: PackCard[]; generatedAt: string; newPerDay: number; days: number } {
  // Three days, or until the end of a trip the phone announced (whichever is longer); a phone may
  // also ask for a number of days outright. Never more than a fortnight's worth.
  const wanted = days !== undefined && Number.isInteger(days) ? days : Math.max(PACK_DAYS, tripDaysLeft(app) ?? 0);
  const span = Math.min(Math.max(wanted, 1), MAX_PACK_DAYS);
  const horizon = instant(epochMs(app.now) + span * DAY_MS);
  const rows = app.store.db.all<CardRow>(
    `${VIEW_SQL} AND ((c.state IN ('learning','review','relearning') AND c.due_at <= ?) OR c.state = 'new')
      ORDER BY CASE c.state WHEN 'new' THEN 1 ELSE 0 END, c.due_at, c.created_at LIMIT ?`,
    [horizon, Math.max(400, 140 * span)],
  );
  let fresh = 0;
  let budget = PACK_IMAGE_BYTES;
  const cards: PackCard[] = [];
  for (const r of rows) {
    if (String(r.state) === 'new' && fresh++ >= NEW_CARDS_PER_DAY * span) continue;
    let back = String(r.back);
    for (const m of [...back.matchAll(CLIP_URL)]) {
      const bytes = clipImage(app, m[1] ?? '');
      if (isErr(bytes) || bytes.value.byteLength > budget) continue;
      budget -= bytes.value.byteLength;
      back = back.split(m[0]).join(`data:image/png;base64,${Buffer.from(bytes.value).toString('base64')}`);
    }
    cards.push({
      id: String(r.id),
      front: String(r.front),
      back,
      courseLabel: r.course_code ? String(r.course_code) : r.course_title ? String(r.course_title) : null,
      nodeLabel: r.node_label ? String(r.node_label) : null,
      state: String(r.state),
      stability: Number(r.stability) || 0,
      difficulty: Number(r.difficulty) || 5,
      reps: num(r.reps),
      lapses: num(r.lapses),
      dueAt: r.due_at ? String(r.due_at) : null,
      lastReviewedAt: r.last_reviewed_at ? String(r.last_reviewed_at) : null,
      intervalDays: Number(r.interval_days) || 0,
      masks: masksOf(r.masks_json),
    });
  }
  return { cards, generatedAt: app.now, newPerDay: NEW_CARDS_PER_DAY, days: span };
}
