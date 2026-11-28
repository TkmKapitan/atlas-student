/**
 * Everything that teaches one topic: the pages of the book, the photos from class, and whatever
 * else the student keeps for it.
 *
 * Study used to know about one thing, a span of one book, found again on every visit. A topic is
 * learned from more than that — the board from a lecture, the book's section, a lecture note found
 * online — and the student moves between them. So this keeps them together per syllabus topic:
 *
 *   - **book pages**, found by ATLAS from the catalogue's wording and the student's own notes, or
 *     added by hand ("pages 24–29 of the textbook"); a hand-added span outranks a found one;
 *   - **class notes** — the photos filed under the topic, or under its week when the photo named
 *     no topic;
 *   - **links and documents** the student adds.
 */

import { z } from 'zod';
import { ok, err, isErr, atlasError, type Result, type AtlasError } from '@atlas/contracts';
import { fold } from '@atlas/kernel';
import { studentContext, systemContext } from '@atlas/store';
import type { AtlasApp } from './app.ts';
import { documentText } from './intake.ts';
import { num } from './util.ts';

export interface TopicMaterialView {
  readonly id: string;
  readonly kind: 'book_pages' | 'link' | 'document';
  readonly documentId: string | null;
  readonly filename: string | null;
  readonly pageFrom: number | null;
  readonly pageTo: number | null;
  readonly url: string | null;
  readonly title: string;
  readonly origin: 'student' | 'atlas';
  readonly why: string | null;
}

export interface TopicNoteView {
  readonly captureId: string;
  readonly documentId: string;
  readonly filename: string;
  readonly weekNo: number | null;
  readonly capturedAt: string | null;
  readonly kind: string | null;
  /** Whether it was filed under this topic, or only under its week. */
  readonly match: 'topic' | 'week';
  readonly text: string;
}

/** The syllabus topic behind a knowledge-graph node, when there is one. */
export function topicOfNode(app: AtlasApp, nodeId: string): string | null {
  const link = app.store.repo('node_topic_link').findOne({ node_id: nodeId });
  return link ? String(link.topic_id) : null;
}

export function topicMaterials(app: AtlasApp, topicId: string): TopicMaterialView[] {
  const docs = new Map(app.store.repo('document').findAll().map((d) => [String(d.id), String(d.filename)]));
  return app.store
    .repo('topic_material')
    .findOrThrow({ topic_id: topicId }, { orderBy: { column: 'created_at' } })
    // Pages of a document that has since been removed are not somewhere to read any more.
    .filter((r) => r.document_id === null || docs.has(String(r.document_id)))
    .map((r) => ({
      id: String(r.id),
      kind: String(r.kind) as TopicMaterialView['kind'],
      documentId: r.document_id === null ? null : String(r.document_id),
      filename: r.document_id === null ? null : docs.get(String(r.document_id)) ?? null,
      pageFrom: r.page_from === null ? null : num(r.page_from),
      pageTo: r.page_to === null ? null : num(r.page_to),
      url: r.url === null ? null : String(r.url),
      title: String(r.title),
      origin: String(r.origin) as 'student' | 'atlas',
      why: r.why === null ? null : String(r.why),
    }))
    // The student's own choices first: a page they corrected stays corrected.
    .sort((a, b) => Number(a.origin === 'atlas') - Number(b.origin === 'atlas'));
}

export const materialInput = z
  .object({
    topicId: z.string().min(1).max(64),
    kind: z.enum(['book_pages', 'link', 'document']),
    documentId: z.string().min(1).max(64).nullable().default(null),
    pageFrom: z.number().int().min(1).max(10_000).nullable().default(null),
    pageTo: z.number().int().min(1).max(10_000).nullable().default(null),
    url: z.string().trim().max(2000).nullable().default(null),
    title: z.string().trim().max(200).default(''),
  })
  .refine((m) => m.kind !== 'link' || (m.url !== null && /^https:\/\/[^\s]+$/i.test(m.url)), {
    message: 'a link has to be an https:// address',
  })
  .refine((m) => m.kind === 'link' || m.documentId !== null, { message: 'pick the document' })
  .refine((m) => m.pageFrom === null || m.pageTo === null || m.pageTo >= m.pageFrom, {
    message: 'the last page comes before the first',
  });

export function addTopicMaterial(app: AtlasApp, raw: unknown): Result<TopicMaterialView, AtlasError> {
  const parsed = materialInput.safeParse(raw);
  if (!parsed.success) {
    return err(atlasError('validation_failed', parsed.error.issues[0]?.message ?? 'that is not material for a topic'));
  }
  const input = parsed.data;
  if (!app.store.repo('syllabus_topic').findById(input.topicId)) return err(atlasError('not_found', 'no such topic'));

  let title = input.title;
  if (input.documentId !== null) {
    const doc = app.store.repo('document').findById(input.documentId);
    if (!doc) return err(atlasError('not_found', 'no such document'));
    const pages = num(doc.page_count, 0);
    if (input.pageFrom !== null && pages > 0 && input.pageFrom > pages) {
      return err(atlasError('validation_failed', `that document has ${pages} pages`));
    }
    if (title.length === 0) {
      title =
        input.pageFrom !== null
          ? `${String(doc.filename)}, pp. ${input.pageFrom}–${input.pageTo ?? input.pageFrom}`
          : String(doc.filename);
    }
  }
  if (title.length === 0) title = input.url ?? 'Resource';

  const made = app.store.repo('topic_material').insert(studentContext(app.now), {
    topic_id: input.topicId,
    kind: input.kind,
    document_id: input.documentId,
    page_from: input.pageFrom,
    page_to: input.pageTo ?? input.pageFrom,
    url: input.url,
    title,
    origin: 'student',
  } as never);
  if (isErr(made)) return made;
  const view = topicMaterials(app, input.topicId).find((m) => m.id === String(made.value.id));
  return view ? ok(view) : err(atlasError('internal', 'saved but not readable'));
}

export function removeTopicMaterial(app: AtlasApp, id: string): Result<true, AtlasError> {
  const r = app.store.repo('topic_material').softDelete(studentContext(app.now), id, 'removed by student');
  return isErr(r) ? r : ok(true as const);
}

/**
 * Remember a span ATLAS found, so the next visit opens the same pages and the student can see and
 * correct the choice. One found span per topic and document; finding it again replaces it.
 */
export function rememberFoundPages(
  app: AtlasApp,
  topicId: string,
  span: { documentId: string; firstPage: number; lastPage: number },
  why: string,
): void {
  const repo = app.store.repo('topic_material');
  const ctx = systemContext(app.now);
  const existing = repo
    .findOrThrow({ topic_id: topicId, document_id: span.documentId, origin: 'atlas' })
    .find((r) => String(r.kind) === 'book_pages');
  const doc = app.store.repo('document').findById(span.documentId);
  const title = `${String(doc?.filename ?? 'Book')}, pp. ${span.firstPage}–${span.lastPage}`;
  const values = {
    topic_id: topicId,
    kind: 'book_pages',
    document_id: span.documentId,
    page_from: span.firstPage,
    page_to: span.lastPage,
    title,
    origin: 'atlas',
    why: why.slice(0, 500),
  };
  if (existing) repo.update(ctx, String(existing.id), values as never);
  else repo.insert(ctx, values as never);
}

/** The pages the student chose by hand for this topic, if any — they outrank any search. */
export function chosenPages(
  app: AtlasApp,
  topicId: string,
): { documentId: string; firstPage: number; lastPage: number; origin: 'student' | 'atlas'; why: string | null } | null {
  const best = topicMaterials(app, topicId).find(
    (m) => m.kind === 'book_pages' && m.documentId !== null && m.pageFrom !== null,
  );
  if (!best || best.documentId === null || best.pageFrom === null) return null;
  return {
    documentId: best.documentId,
    firstPage: best.pageFrom,
    lastPage: best.pageTo ?? best.pageFrom,
    origin: best.origin,
    why: best.why,
  };
}

/** Class photos for a topic: filed under it, or under its week of the same course. */
export function topicNotes(app: AtlasApp, topicId: string, limit = 12): TopicNoteView[] {
  const topic = app.store.repo('syllabus_topic').findById(topicId);
  if (!topic) return [];
  const rows = app.store.db.all(
    `SELECT c.id, c.document_id, c.week_no, c.captured_at, c.kind, c.topic_id, d.filename
       FROM capture c JOIN document d ON d.id = c.document_id
      WHERE c.deleted_at IS NULL AND d.deleted_at IS NULL AND c.state = 'sorted'
        AND c.course_id = ?
        AND (c.topic_id = ? OR (c.topic_id IS NULL AND c.week_no IS NOT NULL AND c.week_no = ?))
      ORDER BY (c.topic_id = ?) DESC, c.captured_at DESC, c.created_at DESC
      LIMIT ?`,
    [String(topic.course_id), topicId, topic.week_no === null ? -1 : num(topic.week_no), topicId, limit],
  ) as Record<string, unknown>[];
  return rows.map((r) => ({
    captureId: String(r.id),
    documentId: String(r.document_id),
    filename: String(r.filename),
    weekNo: r.week_no === null ? null : num(r.week_no),
    capturedAt: r.captured_at === null ? null : String(r.captured_at),
    kind: r.kind === null ? null : String(r.kind),
    match: String(r.topic_id) === topicId ? 'topic' : 'week',
    text: documentText(app, String(r.document_id)).slice(0, 4000),
  }));
}

/**
 * Phrases the class notes use for a topic, to look for in the book.
 *
 * Boards and notebooks announce their subject — "Definition: …", "Theorem (Bolzano–Weierstrass)",
 * "Completeness Axiom" — and those words are exactly what the book's section is titled with,
 * which the catalogue's long one-line summary of the week often is not.
 */
export function notePhrases(texts: readonly string[], max = 8): string[] {
  const found = new Map<string, number>();
  const add = (raw: string) => {
    const phrase = raw
      .replace(/[$\\{}[\]_^]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const words = phrase.split(' ');
    if (words.length < 1 || words.length > 5 || phrase.length < 5 || phrase.length > 60) return;
    if (!/[a-zA-ZçğıöşüÇĞİÖŞÜ]{4,}/.test(phrase)) return;
    const key = fold(phrase);
    found.set(key, (found.get(key) ?? 0) + 1);
  };

  for (const text of texts) {
    for (const line of text.split(/\r\n?|\n|[\u2028\u2029]/)) {
      const m =
        /^\s*(?:definition|def|theorem|thm|proposition|prop|lemma|corollary|axiom|tanım|teorem|önerme)\b\.?\s*(?:\(([^)]{3,60})\))?\s*[:.-]?\s*(.*)$/i.exec(line);
      if (m) {
        if (m[1]) add(m[1]);
        const head = (m[2] ?? '').split(/[,.;:]| is | if | of a /)[0] ?? '';
        if (head.length > 0) add(head);
      }
      for (const named of line.matchAll(/\b((?:[A-Z][a-z]+[- ]){0,2}(?:Axiom|Theorem|Principle|Property|Criterion|Test|Lemma))\b/g)) {
        add(named[1]!);
      }
    }
  }
  return [...found.entries()].sort((a, b) => b[1] - a[1]).slice(0, max).map(([k]) => k);
}
