/**
 * Notes as a use-case (§39, §46).
 *
 * A note-taking application inside a study system earns its place by being able to see the rest
 * of the system. Two anchors do that work: a note points at the page of the document it came
 * from, and at the topic in the knowledge graph it is about. From those, questions no separate
 * notes app can answer become ordinary queries — which topics have been written about and never
 * attempted, which pages of a textbook have been read closely, what links to what.
 *
 * The link index is rebuilt from the body on every save rather than maintained incrementally.
 * Bodies are small, saves are rare, and an index that can drift from the text it describes is an
 * index that will: the student edits a link in the editor and "what links here" quietly keeps
 * showing the old one.
 */

import { z } from 'zod';
import {
  ok,
  err,
  isErr,
  atlasError,
  type Result,
  type AtlasError,
  type NodeId,
} from '@atlas/contracts';
import { studentContext } from '@atlas/store';
import {
  parseLinks,
  parseTags,
  noteSlug,
  stub,
  buildGraph,
  backlinksOf,
  outboundOf,
  coverage,
  rewriteLinks,
  unlinkedMentions,
  linkFirstMention,
  linkContext,
  type NoteRef,
  type NoteGraph,
  type Mention,
  type CoverageReport,
} from '@atlas/kernel';
import type { AtlasApp } from './app.ts';
import { num, txResult } from './util.ts';

/**
 * What a note is made of, without any opinion about what is missing.
 *
 * Split out from the schemas below because a new note and a change to one need the same rules and
 * opposite treatment of an absent field: a new note without a body has an empty one, a change
 * that does not mention the body must leave it alone.
 */
const noteFields = {
  title: z.string().min(1).max(200),
  body: z.string().max(200_000),
  courseId: z.string().min(1).nullable(),
  nodeId: z.string().min(1).nullable(),
  pinned: z.boolean(),
};

export const noteInput = z.object({
  title: noteFields.title,
  body: noteFields.body.default(''),
  courseId: noteFields.courseId.default(null),
  nodeId: noteFields.nodeId.default(null),
  pinned: noteFields.pinned.default(false),
});
export type NoteInput = z.infer<typeof noteInput>;
export type NoteDraft = z.input<typeof noteInput>;

/**
 * A change to a note: any subset of its fields, and nothing filled in.
 *
 * Not `noteInput.partial()`. That makes the keys optional and leaves the defaults in place, so
 * parsing `{ title }` yields `{ title, body: '', courseId: null, pinned: false }` — and a client
 * that meant to rename a note erases its text, its course and its pin, then the link index is
 * rebuilt from the empty body and the note quietly loses its links and tags too.
 *
 * That is not hypothetical. It is what the rename route did until a drill renamed a note and the
 * note came back blank.
 */
export const notePatchInput = z.object(noteFields).partial();

export interface Note {
  readonly id: string;
  readonly title: string;
  readonly slug: string;
  readonly body: string;
  readonly courseId: string | null;
  readonly nodeId: string | null;
  readonly pinned: boolean;
  readonly stub: string;
  readonly tags: readonly string[];
  /** The line a search matched on, when the note was found by searching. */
  readonly match: string | null;
  readonly updatedAt: string;
}

const toNote = (row: Record<string, unknown>): Note => {
  const body = String(row.body ?? '');
  return {
    id: String(row.id),
    title: String(row.title),
    slug: String(row.slug),
    body,
    courseId: row.course_id === null ? null : String(row.course_id),
    nodeId: row.node_id === null ? null : String(row.node_id),
    pinned: num(row.pinned) === 1,
    stub: stub(body),
    // Read out of the body rather than the index, so what the note shows and what the note says
    // can never disagree. The index exists to answer the other direction — which notes carry a
    // tag — which is a query and not a property of one row.
    tags: parseTags(body),
    match: null,
    updatedAt: String(row.updated_at),
  };
};

// --- writing -----------------------------------------------------------------

/**
 * A slug nothing else is using.
 *
 * Two notes answering to the same name would make every link between them ambiguous, so the
 * second "Chain Rule" becomes `chain-rule-2`. The number is appended rather than the title
 * changed, because the title is what the student typed and renaming somebody's note to resolve
 * an internal collision is the sort of thing that makes people distrust a program.
 */
function freeSlug(app: AtlasApp, title: string, exceptId?: string): string {
  const base = noteSlug(title);
  for (let n = 1; n < 200; n++) {
    const candidate = n === 1 ? base : `${base}-${n}`;
    const taken = app.store.repo('note').findOne({ slug: candidate });
    if (!taken || String(taken.id) === exceptId) return candidate;
  }
  return `${base}-${Date.now()}`;
}

export function createNote(app: AtlasApp, draft: NoteDraft): Result<Note, AtlasError> {
  const parsed = noteInput.safeParse(draft);
  if (!parsed.success) return err(atlasError('validation_failed', 'that is not a note'));
  const input = parsed.data;

  return txResult(app.store, () => {
    const created = app.store.repo('note').insert(studentContext(app.now), {
      title: input.title,
      slug: freeSlug(app, input.title),
      body: input.body,
      course_id: input.courseId,
      node_id: input.nodeId,
      pinned: input.pinned ? 1 : 0,
    } as never);
    if (isErr(created)) return created;

    reindex(app, String(created.value.id), input.body);
    return ok(toNote(created.value as Record<string, unknown>));
  });
}

/**
 * A change to a note: any subset of its fields.
 *
 * Written out rather than `Partial<NoteDraft>` because under `exactOptionalPropertyTypes` an
 * absent property and one explicitly set to `undefined` are different types, and a JSON body
 * parsed by zod produces the second.
 */
export interface NotePatch {
  readonly title?: string | undefined;
  readonly body?: string | undefined;
  readonly courseId?: string | null | undefined;
  readonly nodeId?: string | null | undefined;
  readonly pinned?: boolean | undefined;
}

export interface SavedNote extends Note {
  /** How many other notes had their links rewritten because this one was renamed. */
  readonly relinked: number;
}

export function updateNote(
  app: AtlasApp,
  id: string,
  patch: NotePatch,
): Result<SavedNote, AtlasError> {
  const existing = app.store.repo('note').findById(id);
  if (!existing) return err(atlasError('not_found', 'no note with that id'));
  const previousSlug = String(existing.slug);

  return txResult(app.store, () => {
    const values: Record<string, unknown> = {};
    if (patch.title !== undefined) {
      values.title = patch.title;
      values.slug = freeSlug(app, patch.title, id);
    }
    if (patch.body !== undefined) values.body = patch.body;
    if (patch.courseId !== undefined) values.course_id = patch.courseId;
    if (patch.nodeId !== undefined) values.node_id = patch.nodeId;
    if (patch.pinned !== undefined) values.pinned = patch.pinned ? 1 : 0;

    const updated = app.store.repo('note').update(studentContext(app.now), id, values as never);
    if (isErr(updated)) return updated;

    // A renamed note can resolve links that were dangling, and a rewritten body changes its own.
    if (patch.body !== undefined) reindex(app, id, patch.body);

    let relinked = 0;
    if (patch.title !== undefined) {
      const slug = String(updated.value.slug);
      if (slug !== previousSlug) relinked = relink(app, previousSlug, String(updated.value.title), id);
      resolveDangling(app);
    }

    return ok({ ...toNote(updated.value as Record<string, unknown>), relinked });
  });
}

export function deleteNote(app: AtlasApp, id: string): Result<true, AtlasError> {
  const r = app.store.repo('note').softDelete(studentContext(app.now), id);
  if (isErr(r)) return r;
  // Links *into* it become dangling again rather than disappearing: something still refers to
  // that name, and the reference is the student's, not ours to discard.
  app.store.db.run('UPDATE note_link SET to_note_id = NULL WHERE to_note_id = ?', [id]);
  return ok(true);
}

/**
 * Bring back a note that was deleted.
 *
 * Deleting only ever hides a note, so this is the undo: the text, tags and anchors were never
 * gone, and links written to its name while it was away point at it again.
 */
export function restoreNote(app: AtlasApp, id: string): Result<Note, AtlasError> {
  return txResult(app.store, () => {
    const restored = app.store.repo('note').restore(studentContext(app.now), id);
    if (isErr(restored)) return restored;
    resolveDangling(app);
    return ok(toNote(restored.value as Record<string, unknown>));
  });
}

/** Throw away this note's links and tags and write them again from what the body now says. */
function reindex(app: AtlasApp, noteId: string, body: string): void {
  app.store.db.run('DELETE FROM note_link WHERE from_note_id = ?', [noteId]);

  for (const link of parseLinks(body)) {
    const slug = noteSlug(link.target);
    const target = app.store.repo('note').findOne({ slug });
    app.store.db.run(
      'INSERT INTO note_link (id, from_note_id, to_slug, to_note_id, label) VALUES (?, ?, ?, ?, ?)',
      [crypto.randomUUID(), noteId, slug, target ? String(target.id) : null, link.label],
    );
  }

  app.store.db.run('DELETE FROM note_tag WHERE note_id = ?', [noteId]);

  for (const tag of parseTags(body)) {
    app.store.db.run('INSERT INTO note_tag (id, note_id, tag, label) VALUES (?, ?, ?, ?)', [
      crypto.randomUUID(),
      noteId,
      // Folded here rather than by SQLite: `lower()` is ASCII-only, and "İntegral" and
      // "integral" would end up in two different piles.
      tag.toLocaleLowerCase('tr'),
      tag,
    ]);
  }
}

/**
 * Point every link at a renamed note's new name.
 *
 * The one place this program edits text somebody else wrote, and it is the right call: a rename
 * that leaves `[[Limitler]]` behind everywhere breaks the student's own graph — the note is still
 * there, six notes still mean to point at it, and all six now read as links to something
 * unwritten. The count comes back so the interface can say what it did.
 */
function relink(app: AtlasApp, fromSlug: string, toTitle: string, exceptId: string): number {
  const linking = app.store.db.all<{ from_note_id: string }>(
    'SELECT DISTINCT from_note_id FROM note_link WHERE to_slug = ? AND from_note_id <> ?',
    [fromSlug, exceptId],
  );

  let touched = 0;
  for (const row of linking) {
    const note = app.store.repo('note').findById(row.from_note_id);
    if (!note) continue;

    const body = String(note.body ?? '');
    const rewritten = rewriteLinks(body, fromSlug, toTitle);
    if (rewritten === body) continue;

    const updated = app.store
      .repo('note')
      .update(studentContext(app.now), String(note.id), { body: rewritten } as never);
    if (isErr(updated)) continue;

    reindex(app, String(note.id), rewritten);
    touched += 1;
  }
  return touched;
}

/** After a rename or a new note, links that were waiting for that name now point somewhere. */
function resolveDangling(app: AtlasApp): void {
  const rows = app.store.db.all('SELECT id, to_slug FROM note_link WHERE to_note_id IS NULL') as {
    id: string;
    to_slug: string;
  }[];

  for (const row of rows) {
    const target = app.store.repo('note').findOne({ slug: row.to_slug });
    if (target) {
      app.store.db.run('UPDATE note_link SET to_note_id = ? WHERE id = ?', [String(target.id), row.id]);
    }
  }
}

/**
 * Write the note a link was asking for.
 *
 * The link came first: somebody wrote `[[Chain Rule]]` before there was a Chain Rule note, and
 * this is how that intention becomes a note without them having to retype the title.
 */
export function createFromLink(app: AtlasApp, slug: string): Result<Note, AtlasError> {
  const wanted = app.store.db.get<{ label: string }>(
    'SELECT label FROM note_link WHERE to_slug = ? AND to_note_id IS NULL LIMIT 1',
    [slug],
  );
  if (!wanted) return err(atlasError('not_found', `nothing is asking for a note called "${slug}"`));

  const created = createNote(app, { title: wanted.label || slug, body: '' });
  if (isErr(created)) return created;
  resolveDangling(app);
  return created;
}

/**
 * Turn a mention of one note in another into an actual link, on request.
 *
 * The student asks for it note by note. Doing it for all of them at once would be one button and
 * a graph full of connections nobody chose — and the whole value of the graph is that every line
 * in it was drawn on purpose.
 */
export function linkMention(
  app: AtlasApp,
  mentionNoteId: string,
  targetNoteId: string,
): Result<Note, AtlasError> {
  const target = app.store.repo('note').findById(targetNoteId);
  if (!target) return err(atlasError('not_found', 'no note with that id'));

  const source = app.store.repo('note').findById(mentionNoteId);
  if (!source) return err(atlasError('not_found', 'no note with that id'));

  const linked = linkFirstMention(String(source.body ?? ''), String(target.title));
  if (linked === null) {
    return err(atlasError('validation_failed', 'that note no longer mentions this one'));
  }

  return updateNote(app, mentionNoteId, { body: linked });
}

// --- reading -----------------------------------------------------------------

export function getNote(app: AtlasApp, id: string): Note | null {
  const row = app.store.repo('note').findById(id);
  return row ? toNote(row as Record<string, unknown>) : null;
}

export function noteBySlug(app: AtlasApp, slug: string): Note | null {
  const row = app.store.repo('note').findOne({ slug });
  return row ? toNote(row as Record<string, unknown>) : null;
}

export interface NoteQuery {
  readonly courseId?: string | undefined;
  readonly nodeId?: string | undefined;
  readonly search?: string | undefined;
  readonly tag?: string | undefined;
  readonly limit?: number | undefined;
}

/** How much of the matching line to show under a search result. */
const MATCH_LENGTH = 120;

/** The words around a hit, so a result says why it is a result. */
function matchContext(body: string, at: number, length: number): string {
  const from = Math.max(0, at - 40);
  const text = body.slice(from, at + length + 80).replace(/\s+/g, ' ').trim();
  const clipped = text.length > MATCH_LENGTH ? `${text.slice(0, MATCH_LENGTH - 1).trimEnd()}…` : text;
  return from > 0 ? `…${clipped}` : clipped;
}

/**
 * Notes, most recently touched first, pinned ones ahead of them.
 *
 * Search is a plain case-insensitive substring over title and body, folded for Turkish. Still not
 * FTS: the corpus is one student's notes, the whole of it fits in memory several times over, and
 * SQLite's tokenizer would file "İntegral" and "integral" as different words — a wrong answer is
 * worth more than a fast one here.
 *
 * A hit carries the line it matched on. A list of titles makes the student open six notes to find
 * out which one they meant.
 */
export function listNotes(app: AtlasApp, query: NoteQuery = {}): Note[] {
  const criteria: Record<string, string> = {};
  if (query.courseId) criteria.course_id = query.courseId;
  if (query.nodeId) criteria.node_id = query.nodeId;

  const tag = query.tag?.trim().toLocaleLowerCase('tr');
  const tagged = tag
    ? new Set(
        app.store.db
          .all<{ note_id: string }>('SELECT note_id FROM note_tag WHERE tag = ?', [tag])
          .map((row) => row.note_id),
      )
    : null;

  const needle = query.search?.trim().toLocaleLowerCase('tr');

  return app.store
    .repo('note')
    .findOrThrow(criteria)
    .map((row) => toNote(row as Record<string, unknown>))
    .filter((note) => tagged === null || tagged.has(note.id))
    .flatMap((note) => {
      if (!needle) return [note];

      const inTitle = note.title.toLocaleLowerCase('tr').includes(needle);
      const at = note.body.toLocaleLowerCase('tr').indexOf(needle);
      if (!inTitle && at < 0) return [];

      return [{ ...note, match: at < 0 ? null : matchContext(note.body, at, needle.length) }];
    })
    .sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt),
    )
    .slice(0, query.limit ?? 200);
}

export interface TagCount {
  readonly tag: string;
  readonly label: string;
  readonly count: number;
}

/**
 * Every tag in the notebook, commonest first.
 *
 * Joined against `note` rather than read straight out of the index, so a note that has been
 * deleted stops contributing to the counts. A tag list that includes deleted notes sends the
 * student to an empty filter and gives them no way to find out why.
 */
export function noteTags(app: AtlasApp): TagCount[] {
  return app.store.db
    .all<{ tag: string; label: string; count: number }>(
      `SELECT t.tag AS tag, MIN(t.label) AS label, COUNT(*) AS count
         FROM note_tag t
         JOIN note n ON n.id = t.note_id AND n.deleted_at IS NULL
        GROUP BY t.tag
        ORDER BY count DESC, t.tag ASC`,
    )
    .map((row) => ({ tag: row.tag, label: row.label, count: num(row.count) }));
}

function allRefs(app: AtlasApp): NoteRef[] {
  return app.store
    .repo('note')
    .findAll()
    .map((row) => ({
      id: String(row.id),
      slug: String(row.slug),
      title: String(row.title),
      body: String(row.body ?? ''),
      nodeId: row.node_id === null ? null : String(row.node_id),
    }));
}

export function noteGraph(app: AtlasApp): NoteGraph {
  return buildGraph(allRefs(app));
}

export interface NoteDetail extends Note {
  readonly backlinks: readonly { id: string; title: string; label: string; context: string | null }[];
  readonly outbound: readonly { slug: string; id: string | null; label: string }[];
  /** Notes that talk about this one without linking to it. */
  readonly unlinked: readonly Mention[];
  readonly anchors: readonly NoteAnchor[];
}

export function noteDetail(app: AtlasApp, id: string): Result<NoteDetail, AtlasError> {
  const note = getNote(app, id);
  if (!note) return err(atlasError('not_found', 'no note with that id'));

  const refs = allRefs(app);
  const graph = buildGraph(refs);
  const byId = new Map(refs.map((n) => [n.id, n]));
  const self = byId.get(id);

  return ok({
    ...note,
    backlinks: backlinksOf(graph, id).map((e) => {
      const from = byId.get(e.fromId);
      return {
        id: e.fromId,
        title: from?.title ?? e.fromSlug,
        label: e.label,
        // The sentence the link was written in. "Six notes point here" is half an answer; the
        // student wanted to know why.
        context: from ? linkContext(from.body, note.slug) : null,
      };
    }),
    outbound: outboundOf(graph, id).map((e) => ({ slug: e.toSlug, id: e.toId, label: e.label })),
    unlinked: self ? unlinkedMentions(refs, self) : [],
    anchors: anchorsOf(app, id),
  });
}

// --- where a note came from --------------------------------------------------

export const anchorInput = z.object({
  noteId: z.string().min(1),
  documentId: z.string().min(1),
  pageNo: z.number().int().min(1).max(20_000),
  kind: z.enum(['quote', 'clip', 'page']).default('quote'),
  quote: z.string().max(20_000).nullable().default(null),
  /** Where on the page, in the co-ordinates of the rendering it was taken from. */
  rect: z
    .object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() })
    .nullable()
    .default(null),
  mediaAssetId: z.string().min(1).nullable().default(null),
});
export type AnchorDraft = z.input<typeof anchorInput>;

export interface NoteAnchor {
  readonly id: string;
  readonly noteId: string;
  readonly documentId: string;
  readonly pageNo: number;
  readonly kind: 'quote' | 'clip' | 'page';
  readonly quote: string | null;
  readonly rect: { x: number; y: number; width: number; height: number } | null;
  readonly mediaAssetId: string | null;
}

export function anchorNote(app: AtlasApp, draft: AnchorDraft): Result<string, AtlasError> {
  const parsed = anchorInput.safeParse(draft);
  if (!parsed.success) return err(atlasError('validation_failed', 'that is not an anchor'));
  const input = parsed.data;

  if (!app.store.repo('note').findById(input.noteId)) {
    return err(atlasError('not_found', 'no note with that id'));
  }
  if (!app.store.repo('document').findById(input.documentId)) {
    return err(atlasError('not_found', 'no document with that id'));
  }

  const r = app.store.repo('note_anchor').insert(studentContext(app.now), {
    note_id: input.noteId,
    document_id: input.documentId,
    page_no: input.pageNo,
    kind: input.kind,
    quote: input.quote,
    rect_json: input.rect ? JSON.stringify(input.rect) : null,
    media_asset_id: input.mediaAssetId,
  } as never);
  return isErr(r) ? r : ok(String(r.value.id));
}

export function removeAnchor(app: AtlasApp, id: string): Result<true, AtlasError> {
  const r = app.store.repo('note_anchor').softDelete(studentContext(app.now), id);
  return isErr(r) ? r : ok(true);
}

export function anchorsOf(app: AtlasApp, noteId: string): NoteAnchor[] {
  return app.store
    .repo('note_anchor')
    .findOrThrow({ note_id: noteId })
    .map((row) => ({
      id: String(row.id),
      noteId: String(row.note_id),
      documentId: String(row.document_id),
      pageNo: num(row.page_no),
      kind: String(row.kind) as NoteAnchor['kind'],
      quote: row.quote === null ? null : String(row.quote),
      rect: row.rect_json === null ? null : (JSON.parse(String(row.rect_json)) as NoteAnchor['rect']),
      mediaAssetId: row.media_asset_id === null ? null : String(row.media_asset_id),
    }))
    .sort((a, b) => a.pageNo - b.pageNo);
}

/** Every note taken from a given page — what the reader shows in the margin. */
export function notesOnPage(app: AtlasApp, documentId: string, pageNo: number): Note[] {
  const anchors = app.store
    .repo('note_anchor')
    .findOrThrow({ document_id: documentId, page_no: pageNo });

  const seen = new Set<string>();
  const out: Note[] = [];
  for (const anchor of anchors) {
    const id = String(anchor.note_id);
    if (seen.has(id)) continue;
    seen.add(id);
    const note = getNote(app, id);
    if (note) out.push(note);
  }
  return out;
}

// --- what the notes say about the studying ----------------------------------

/**
 * Where reading and practice have come apart.
 *
 * The whole argument for keeping notes inside the study system rather than beside it. Reading
 * about a topic feels like learning it and measurably is not the same thing, and only something
 * that can see both the notes and the mastery model can say so.
 */
export function noteCoverage(app: AtlasApp): CoverageReport {
  const counts = new Map<string, number>();
  for (const row of app.store.repo('note').findAll()) {
    if (row.node_id === null) continue;
    const id = String(row.node_id);
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }

  const topics = app.store
    .repo('kg_node')
    .findAll()
    .map((row) => {
      const nodeId = String(row.id) as NodeId;
      const mastery = app.store.repo('mastery').findOne({ node_id: nodeId });
      return {
        nodeId,
        notes: counts.get(nodeId) ?? 0,
        mastery: num(mastery?.composite),
        hasEvidence: num(mastery?.evidence_count) > 0,
      };
    })
    // A topic with neither notes nor attempts has not come apart from anything; it simply has
    // not been started, which the planner already says.
    .filter((t) => t.notes > 0 || t.hasEvidence);

  return coverage(topics);
}

// --- clipping a region out of a page ----------------------------------------

/** A PNG file signature. Anything else is not what it says it is. */
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Two thousand pixels square at 32-bit colour, with room to spare. Not a file upload channel. */
const MAX_CLIP_BYTES = 8 * 1024 * 1024;

export interface ClipResult {
  readonly mediaAssetId: string;
  readonly byteSize: number;
}

/**
 * Store an image clipped out of a page.
 *
 * The cropping happens in the client, on the rendering the student actually drew the rectangle
 * on. That is not laziness: a rectangle is only meaningful against the exact image it was drawn
 * over, and documents get re-rendered at different scales — at which point a stored rectangle
 * silently points at the wrong part of the page, which is worse than losing it, because nothing
 * says it moved. So the pixels are kept, and the rectangle is kept alongside only as a hint for
 * showing the reader where to look again.
 *
 * The bytes are checked to be a PNG rather than trusted from the content type. A client that can
 * post arbitrary bytes under an image mime type has turned the notes table into a file drop.
 */
export function storeClip(
  app: AtlasApp,
  png: Uint8Array,
  size: { width: number; height: number },
): Result<ClipResult, AtlasError> {
  if (png.byteLength === 0) return err(atlasError('validation_failed', 'the clip is empty'));
  if (png.byteLength > MAX_CLIP_BYTES) {
    return err(atlasError('validation_failed', 'that clip is larger than a page of a book'));
  }
  if (!PNG_MAGIC.every((byte, i) => png[i] === byte)) {
    return err(atlasError('validation_failed', 'that is not a PNG'));
  }

  const stored = app.store.blobs.put(png);
  if (isErr(stored)) return stored;

  const asset = app.store.repo('media_asset').insert(studentContext(app.now), {
    kind: 'clip',
    blob_hash: stored.value.hash,
    mime: 'image/png',
    width: Math.round(size.width),
    height: Math.round(size.height),
    captured_at: app.now,
  } as never);
  if (isErr(asset)) return asset;

  return ok({ mediaAssetId: String(asset.value.id), byteSize: stored.value.byteSize });
}

/** The bytes of a clip, for showing it back inside a note. */
export function clipImage(app: AtlasApp, mediaAssetId: string): Result<Uint8Array, AtlasError> {
  const asset = app.store.repo('media_asset').findById(mediaAssetId);
  if (!asset) return err(atlasError('not_found', 'no clip with that id'));
  return app.store.blobs.get(String(asset.blob_hash));
}
