/**
 * Notes service tests.
 *
 * The bookkeeping that makes the graph trustworthy: a link written before its note exists is
 * kept and resolves later, an edited body does not leave the old links behind, and deleting a
 * note does not delete the fact that something still refers to it.
 *
 * Plus the two anchors that are the reason these notes live inside ATLAS rather than beside it —
 * the page a note came from, and the topic it is about.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { ensureProfile, createInstitution, createTerm, createCourse, addTopic } from './setup.ts';
import { recordAttempt } from './learning.ts';
import {
  createNote,
  updateNote,
  deleteNote,
  restoreNote,
  getNote,
  noteBySlug,
  listNotes,
  noteGraph,
  noteDetail,
  createFromLink,
  anchorNote,
  anchorsOf,
  removeAnchor,
  notesOnPage,
  noteCoverage,
  noteTags,
  linkMention,
  notePatchInput,
} from './notes.ts';

const START = instant('2026-11-11T09:00:00.000Z');

let app: AtlasApp;
let courseId: string;
let nodeId: string;
let documentId: string;

beforeEach(() => {
  const clock: Clock = {
    now: () => START,
    timeZone: () => 'UTC',
    today: () => calendarDate('2026-11-11'),
  };
  const opened = AtlasApp.open({
    dbPath: ':memory:',
    skipGuard: true,
    autoBackup: false,
    clock,
    registry: new ProviderRegistry(0),
  });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;

  ensureProfile(app, {
    displayName: 'Reader',
    timeZone: 'UTC',
    dailyCapacityMin: 240,
    prepMinutes: 45,
    bufferMinutes: 10,
  });
  const inst = createInstitution(app, { name: 'Test' });
  if (isErr(inst)) throw new Error(inst.error.message);
  const term = createTerm(app, inst.value, {
    name: 'Fall',
    kind: 'fall',
    startsOn: calendarDate('2026-09-21'),
    endsOn: calendarDate('2027-01-15'),
    week1StartsOn: calendarDate('2026-09-21'),
  });
  if (isErr(term)) throw new Error(term.error.message);
  const course = createCourse(app, term.value, { title: 'Calculus I', priorityWeight: 1 });
  if (isErr(course)) throw new Error(course.error.message);
  courseId = course.value;

  const topic = addTopic(app, courseId, { title: 'Limits', weekNo: 1 });
  if (isErr(topic)) throw new Error(topic.error.message);
  nodeId = topic.value.nodeId;

  documentId = crypto.randomUUID();
  app.store.db.run(
    `INSERT INTO document (id, filename, mime, byte_size, blob_hash, page_count,
       ingest_state, created_at, updated_at, version)
     VALUES (?, 'calculus-book.pdf', 'application/pdf', 1024, 'deadbeef', 400, 'ready', ?, ?, 1)`,
    [documentId, app.now, app.now],
  );
});

afterEach(() => app?.close());

const make = (title: string, body = '') => {
  const r = createNote(app, { title, body });
  if (isErr(r)) throw new Error(r.error.message);
  return r.value;
};

describe('writing a note', () => {
  it('gives it a slug a link can resolve against', () => {
    expect(make('Türev Kuralları').slug).toBe('turev-kurallari');
  });

  it('numbers a second note with the same name rather than renaming it', () => {
    // The title is what the student typed. Renaming somebody's note to resolve an internal
    // collision is the sort of thing that makes people distrust a program.
    const first = make('Chain Rule');
    const second = make('Chain Rule');

    expect(first.slug).toBe('chain-rule');
    expect(second.slug).toBe('chain-rule-2');
    expect(second.title).toBe('Chain Rule');
  });

  it('shows a preview without the link markup in it', () => {
    expect(make('A', 'Follows from [[Limits|the limit]].').stub).toBe('Follows from the limit.');
  });
});

describe('links between notes', () => {
  it('resolves a link to a note that already exists', () => {
    const limits = make('Limits');
    const chain = make('Chain Rule', 'Follows from [[Limits]].');

    const detail = noteDetail(app, chain.id);
    if (isErr(detail)) throw new Error(detail.error.message);
    expect(detail.value.outbound[0]!.id).toBe(limits.id);
  });

  it('keeps a link to a note nobody has written, and resolves it when they do', () => {
    // The single most useful thing about this syntax: it records the intention to write it.
    const chain = make('Chain Rule', 'See [[Product Rule]].');
    expect(noteGraph(app).wanted.map((w) => w.slug)).toEqual(['product-rule']);

    const product = make('Product Rule');
    const detail = noteDetail(app, chain.id);
    if (isErr(detail)) throw new Error(detail.error.message);
    expect(detail.value.outbound[0]!.id).toBe(product.id);
    expect(noteGraph(app).wanted).toHaveLength(0);
  });

  it('answers what links here', () => {
    const limits = make('Limits');
    make('Chain Rule', 'Follows from [[Limits]].');

    const detail = noteDetail(app, limits.id);
    if (isErr(detail)) throw new Error(detail.error.message);
    expect(detail.value.backlinks).toHaveLength(1);
    expect(detail.value.backlinks[0]!.title).toBe('Chain Rule');
  });

  it('does not leave the old links behind when a body is rewritten', () => {
    // An index that can drift from the text it describes is an index that will.
    const limits = make('Limits');
    const chain = make('Chain Rule', 'Follows from [[Limits]].');

    const before = noteDetail(app, limits.id);
    if (isErr(before)) throw new Error(before.error.message);
    expect(before.value.backlinks).toHaveLength(1);

    const updated = updateNote(app, chain.id, { body: 'Actually it does not.' });
    if (isErr(updated)) throw new Error(updated.error.message);

    const detail = noteDetail(app, limits.id);
    if (isErr(detail)) throw new Error(detail.error.message);
    expect(detail.value.backlinks).toHaveLength(0);
  });

  it('resolves links waiting on a name when a note is renamed into it', () => {
    make('Chain Rule', 'See [[Product Rule]].');
    const other = make('Something Else');

    const renamed = updateNote(app, other.id, { title: 'Product Rule' });
    if (isErr(renamed)) throw new Error(renamed.error.message);
    expect(noteGraph(app).wanted).toHaveLength(0);
  });

  it('turns a link into the note it was asking for', () => {
    make('Chain Rule', 'See [[Product Rule]].');
    const created = createFromLink(app, 'product-rule');
    if (isErr(created)) throw new Error(created.error.message);

    expect(created.value.title).toBe('Product Rule');
    expect(noteGraph(app).wanted).toHaveLength(0);
    expect(isErr(createFromLink(app, 'nothing-asks-for-this'))).toBe(true);
  });

  it('does not delete the reference when the note it points at is deleted', () => {
    // Something still refers to that name, and the reference is the student's to keep.
    const limits = make('Limits');
    make('Chain Rule', 'Follows from [[Limits]].');

    const removed = deleteNote(app, limits.id);
    if (isErr(removed)) throw new Error(removed.error.message);

    expect(getNote(app, limits.id)).toBeNull();
    expect(noteGraph(app).wanted.map((w) => w.slug)).toEqual(['limits']);
  });

  it('can take a deletion back, and the links find it again', () => {
    const limits = make('Limits');
    make('Chain Rule', 'Follows from [[Limits]].');
    deleteNote(app, limits.id);

    const back = restoreNote(app, limits.id);
    if (isErr(back)) throw new Error(back.error.message);

    expect(getNote(app, limits.id)?.title).toBe('Limits');
    expect(noteGraph(app).wanted).toHaveLength(0);
    expect(isErr(restoreNote(app, 'no-such-note'))).toBe(true);
  });
});

describe('finding a note again', () => {
  it('searches title and body, case- and Turkish-insensitively', () => {
    make('Türev', 'Bir fonksiyonun eğimi.');
    make('İntegral', 'Alan hesabı.');

    expect(listNotes(app, { search: 'türev' })).toHaveLength(1);
    expect(listNotes(app, { search: 'EĞİM' })).toHaveLength(1);
    expect(listNotes(app, { search: 'alan' })).toHaveLength(1);
  });

  it('puts pinned notes first', () => {
    const a = make('First');
    make('Second');
    const pinned = updateNote(app, a.id, { pinned: true });
    if (isErr(pinned)) throw new Error(pinned.error.message);

    expect(listNotes(app)[0]!.id).toBe(a.id);
  });

  it('finds one by slug, which is what a link click does', () => {
    const note = make('Chain Rule');
    expect(noteBySlug(app, 'chain-rule')!.id).toBe(note.id);
    expect(noteBySlug(app, 'nothing')).toBeNull();
  });

  it('filters by course and by topic', () => {
    const scoped = createNote(app, { title: 'Scoped', courseId, nodeId });
    if (isErr(scoped)) throw new Error(scoped.error.message);
    make('Unscoped');

    expect(listNotes(app, { courseId })).toHaveLength(1);
    expect(listNotes(app, { nodeId })).toHaveLength(1);
  });
});

describe('where a note came from', () => {
  it('remembers the page and the quotation', () => {
    const note = make('On continuity');
    const anchored = anchorNote(app, {
      noteId: note.id,
      documentId,
      pageNo: 47,
      kind: 'quote',
      quote: 'A function is continuous at a if lim f(x) = f(a).',
    });
    if (isErr(anchored)) throw new Error(anchored.error.message);

    const anchors = anchorsOf(app, note.id);
    expect(anchors).toHaveLength(1);
    expect(anchors[0]!.pageNo).toBe(47);
    expect(anchors[0]!.quote).toMatch(/continuous at a/);
  });

  it('remembers where on the page a clip was taken from', () => {
    const note = make('The diagram');
    const assetId = crypto.randomUUID();
    app.store.db.run(
      `INSERT INTO media_asset (id, kind, blob_hash, mime, width, height, created_at, updated_at, version)
       VALUES (?, 'clip', 'deadbeef', 'image/png', 400, 220, ?, ?, 1)`,
      [assetId, app.now, app.now],
    );

    const anchored = anchorNote(app, {
      noteId: note.id,
      documentId,
      pageNo: 47,
      kind: 'clip',
      rect: { x: 120, y: 300, width: 400, height: 220 },
      mediaAssetId: assetId,
    });
    if (isErr(anchored)) throw new Error(anchored.error.message);

    const anchor = anchorsOf(app, note.id)[0]!;
    expect(anchor.kind).toBe('clip');
    expect(anchor.rect).toEqual({ x: 120, y: 300, width: 400, height: 220 });
    expect(anchor.mediaAssetId).toBe(assetId);
  });

  it('shows an anchor whose stored rectangle is not JSON as having no rectangle, instead of throwing', () => {
    // rect_json is exported and an import does not check that it is JSON; a crafted bundle can
    // leave "x" here. Reading the note must degrade to no rectangle, not break the note screen.
    const note = make('The diagram');
    app.store.db.run(
      `INSERT INTO note_anchor (id, note_id, document_id, page_no, kind, rect_json, created_at, updated_at, version)
       VALUES ('a-bad', ?, ?, 5, 'clip', 'x', ?, ?, 1)`,
      [note.id, documentId, app.now, app.now],
    );
    const anchors = anchorsOf(app, note.id);
    expect(anchors).toHaveLength(1);
    expect(anchors[0]!.rect).toBeNull();
  });

  it('lists the notes taken from a page, which is what the reader shows in the margin', () => {
    const a = make('First thought');
    const b = make('Second thought');
    for (const note of [a, b]) {
      const r = anchorNote(app, { noteId: note.id, documentId, pageNo: 12, kind: 'page' });
      if (isErr(r)) throw new Error(r.error.message);
    }
    // Two anchors on the same note must not list it twice.
    const again = anchorNote(app, { noteId: a.id, documentId, pageNo: 12, kind: 'quote', quote: 'x' });
    if (isErr(again)) throw new Error(again.error.message);

    expect(notesOnPage(app, documentId, 12)).toHaveLength(2);
    expect(notesOnPage(app, documentId, 99)).toHaveLength(0);
  });

  it('refuses to anchor to a note or document that is not there', () => {
    const note = make('A');
    expect(isErr(anchorNote(app, { noteId: 'nope', documentId, pageNo: 1 }))).toBe(true);
    expect(isErr(anchorNote(app, { noteId: note.id, documentId: 'nope', pageNo: 1 }))).toBe(true);
  });

  it('can drop an anchor without touching the note', () => {
    const note = make('A');
    const anchored = anchorNote(app, { noteId: note.id, documentId, pageNo: 3, kind: 'page' });
    if (isErr(anchored)) throw new Error(anchored.error.message);

    const removed = removeAnchor(app, anchored.value);
    if (isErr(removed)) throw new Error(removed.error.message);
    expect(anchorsOf(app, note.id)).toHaveLength(0);
    expect(getNote(app, note.id)).not.toBeNull();
  });
});

describe('what the notes say about the studying', () => {
  it('names a topic written about at length and never attempted', () => {
    // The whole argument for keeping the notes inside the study system.
    const written = createNote(app, { title: 'Limits, carefully', nodeId });
    if (isErr(written)) throw new Error(written.error.message);

    const report = noteCoverage(app);
    expect(report.readNotPractised.map((t) => t.nodeId)).toEqual([nodeId]);
    expect(report.rationale.summary).toMatch(/feels like learning it/);
  });

  it('stops saying it once the topic has actually been attempted', () => {
    const written = createNote(app, { title: 'Limits, carefully', nodeId });
    if (isErr(written)) throw new Error(written.error.message);

    const attempt = recordAttempt(app, {
      nodeId: nodeId as never,
      mode: 'practice',
      level: 'intermediate',
      dimension: 'understanding',
      score: 0.8,
      finalAnswerCorrect: true,
      durationMs: 60_000,
      expectedMs: 60_000,
      confidence: 0.9,
    });
    if (isErr(attempt)) throw new Error(attempt.error.message);

    expect(noteCoverage(app).readNotPractised).toHaveLength(0);
  });

  it('ignores a topic with neither notes nor attempts', () => {
    // Not started is not the same as out of step, and the planner already says the first.
    expect(noteCoverage(app).readNotPractised).toHaveLength(0);
    expect(noteCoverage(app).practisedNotWritten).toHaveLength(0);
  });
});

describe('tags', () => {
  const make = (title: string, body: string) => {
    const r = createNote(app, { title, body });
    if (isErr(r)) throw new Error(r.error.message);
    return r.value;
  };

  it('indexes the tags in a body and counts them', () => {
    make('One', 'about #proofs and #weak');
    make('Two', 'more #proofs');

    expect(noteTags(app)).toEqual([
      { tag: 'proofs', label: 'proofs', count: 2 },
      { tag: 'weak', label: 'weak', count: 1 },
    ]);
  });

  it('filters the list by tag', () => {
    make('One', 'about #proofs');
    make('Two', 'about nothing in particular');

    expect(listNotes(app, { tag: 'proofs' }).map((n) => n.title)).toEqual(['One']);
  });

  it('folds case the Turkish way, which SQLite would not', () => {
    // "İntegral" lowercases to "integral" only if the folding knows the language.
    make('One', 'about #İntegral');
    expect(listNotes(app, { tag: 'integral' }).map((n) => n.title)).toEqual(['One']);
  });

  it('drops a tag when it is taken out of the body', () => {
    const note = make('One', 'about #proofs');
    const updated = updateNote(app, note.id, { body: 'about nothing now' });
    if (isErr(updated)) throw new Error(updated.error.message);

    expect(noteTags(app)).toEqual([]);
    expect(updated.value.tags).toEqual([]);
  });

  it('stops counting a deleted note', () => {
    const note = make('One', 'about #proofs');
    deleteNote(app, note.id);
    expect(noteTags(app)).toEqual([]);
  });
});

describe('searching', () => {
  it('shows the line a note matched on', () => {
    const created = createNote(app, {
      title: 'Derivatives',
      body: 'first line\nthe quotient rule is the awkward one\nlast line',
    });
    if (isErr(created)) throw new Error(created.error.message);

    const [hit] = listNotes(app, { search: 'quotient' });
    expect(hit?.title).toBe('Derivatives');
    expect(hit?.match).toContain('quotient rule is the awkward one');
  });
});

describe('renaming a note', () => {
  it('rewrites the links that point at it, and says how many', () => {
    const target = createNote(app, { title: 'Limitler', body: 'the idea' });
    if (isErr(target)) throw new Error(target.error.message);
    const other = createNote(app, { title: 'Türev', body: 'builds on [[Limitler]] entirely' });
    if (isErr(other)) throw new Error(other.error.message);

    const renamed = updateNote(app, target.value.id, { title: 'Limit Kavramı' });
    if (isErr(renamed)) throw new Error(renamed.error.message);

    expect(renamed.value.relinked).toBe(1);
    expect(getNote(app, other.value.id)?.body).toBe('builds on [[Limit Kavramı]] entirely');

    // And the link still resolves rather than becoming a name nobody has written.
    const detail = noteDetail(app, target.value.id);
    if (isErr(detail)) throw new Error(detail.error.message);
    expect(detail.value.backlinks.map((b) => b.title)).toEqual(['Türev']);
    expect(noteGraph(app).wanted).toHaveLength(0);
  });

  it('touches nothing when only the body changes', () => {
    const note = createNote(app, { title: 'One', body: 'a' });
    if (isErr(note)) throw new Error(note.error.message);

    const saved = updateNote(app, note.value.id, { body: 'b' });
    if (isErr(saved)) throw new Error(saved.error.message);
    expect(saved.value.relinked).toBe(0);
  });
});

describe('mentions that are not links', () => {
  it('finds a note that talks about another without linking it, with the sentence', () => {
    const target = createNote(app, { title: 'Chain Rule', body: '' });
    if (isErr(target)) throw new Error(target.error.message);
    const other = createNote(app, {
      title: 'Derivatives',
      body: 'the chain rule turns up in every composite',
    });
    if (isErr(other)) throw new Error(other.error.message);

    const detail = noteDetail(app, target.value.id);
    if (isErr(detail)) throw new Error(detail.error.message);

    expect(detail.value.unlinked.map((m) => m.title)).toEqual(['Derivatives']);
    expect(detail.value.unlinked[0]?.context).toContain('chain rule turns up');
  });

  it('links one on request, and then it is a backlink instead of a mention', () => {
    const target = createNote(app, { title: 'Chain Rule', body: '' });
    if (isErr(target)) throw new Error(target.error.message);
    const other = createNote(app, { title: 'Derivatives', body: 'the chain rule again' });
    if (isErr(other)) throw new Error(other.error.message);

    const linked = linkMention(app, other.value.id, target.value.id);
    if (isErr(linked)) throw new Error(linked.error.message);
    expect(linked.value.body).toBe('the [[Chain Rule|chain rule]] again');

    const detail = noteDetail(app, target.value.id);
    if (isErr(detail)) throw new Error(detail.error.message);
    expect(detail.value.unlinked).toHaveLength(0);
    expect(detail.value.backlinks.map((b) => b.title)).toEqual(['Derivatives']);
  });

  it('refuses when there is nothing left to link', () => {
    const target = createNote(app, { title: 'Chain Rule', body: '' });
    if (isErr(target)) throw new Error(target.error.message);
    const other = createNote(app, { title: 'Derivatives', body: 'nothing relevant' });
    if (isErr(other)) throw new Error(other.error.message);

    const linked = linkMention(app, other.value.id, target.value.id);
    expect(isErr(linked)).toBe(true);
  });
});

describe('backlinks with the line they were written on', () => {
  it('shows the sentence around the link', () => {
    const target = createNote(app, { title: 'Limits', body: '' });
    if (isErr(target)) throw new Error(target.error.message);
    const other = createNote(app, {
      title: 'Continuity',
      body: 'intro\nthis needs [[Limits]] before it makes sense\nend',
    });
    if (isErr(other)) throw new Error(other.error.message);

    const detail = noteDetail(app, target.value.id);
    if (isErr(detail)) throw new Error(detail.error.message);
    expect(detail.value.backlinks[0]?.context).toBe('this needs Limits before it makes sense');
  });
});

describe('a change that mentions one field', () => {
  /*
   * This is the shape of a bug that reached a running server. `noteInput.partial()` makes every
   * key optional and leaves the defaults in place, so a rename posted as `{ title }` parsed into
   * a change that also set the body to '', the course to null and the pin to false — and then the
   * link index was rebuilt from the empty body, taking the note's links and tags with it.
   *
   * A drill caught it: a note was renamed and came back blank.
   */
  it('leaves every field it does not mention alone', () => {
    const parsed = notePatchInput.safeParse({ title: 'A new name' });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data).toEqual({ title: 'A new name' });
  });

  it('keeps the body, the tags and the links when only the title is sent', () => {
    const created = createNote(app, {
      title: 'Limitler',
      body: 'süreklilik için gerekli. #analiz',
      courseId,
      pinned: true,
    });
    if (isErr(created)) throw new Error(created.error.message);

    const patch = notePatchInput.parse({ title: 'Limit Kavramı' });
    const saved = updateNote(app, created.value.id, patch);
    if (isErr(saved)) throw new Error(saved.error.message);

    expect(saved.value.body).toBe('süreklilik için gerekli. #analiz');
    expect(saved.value.tags).toEqual(['analiz']);
    expect(saved.value.courseId).toBe(courseId);
    expect(saved.value.pinned).toBe(true);
    expect(noteTags(app)).toEqual([{ tag: 'analiz', label: 'analiz', count: 1 }]);
  });

  it('still accepts a change that does mean to empty the body', () => {
    const created = createNote(app, { title: 'One', body: 'something' });
    if (isErr(created)) throw new Error(created.error.message);

    const saved = updateNote(app, created.value.id, notePatchInput.parse({ body: '' }));
    if (isErr(saved)) throw new Error(saved.error.message);
    expect(saved.value.body).toBe('');
  });
});
