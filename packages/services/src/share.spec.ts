import { describe, it, expect, afterEach } from 'vitest';
import { gunzipSync, gzipSync } from 'node:zlib';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { makePdf } from '@atlas/ingestion';
import { createTar, readTar, studentContext } from '@atlas/store';
import { AtlasApp } from './app.ts';
import { ensureProfile, createInstitution, createTerm, createCourse, addTopic, addLocation, addClassMeeting, listTopics, listClassMeetings } from './setup.ts';
import { importDocument } from './documents.ts';
import { receiveCaptures } from './captures.ts';
import { createNote, storeClip, clipImage } from './notes.ts';
import { createCard } from './cards.ts';
import { exportShare, openShare, previewShare, acceptShare, shareCatalog, shareHistory, cleanJpeg } from './share.ts';

const opened: AtlasApp[] = [];
afterEach(() => {
  for (const a of opened.splice(0)) a.close();
});

function openApp(course: { title: string; code: string } | null): { app: AtlasApp; courseId: string | null } {
  const now = '2026-12-03T09:00:00.000Z';
  const clock: Clock = { now: () => instant(now), timeZone: () => 'UTC', today: () => calendarDate(now.slice(0, 10)) };
  const made = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock, registry: new ProviderRegistry(0) });
  if (isErr(made)) throw new Error(made.error.message);
  const app = made.value;
  opened.push(app);
  ensureProfile(app, { displayName: 'Student', timeZone: 'UTC', dailyCapacityMin: 240, prepMinutes: 45, bufferMinutes: 10 });
  const inst = createInstitution(app, { name: 'University' });
  if (isErr(inst)) throw new Error(inst.error.message);
  const term = createTerm(app, inst.value, { name: 'Fall', kind: 'fall', startsOn: calendarDate('2026-09-21'), endsOn: calendarDate('2027-01-15'), week1StartsOn: calendarDate('2026-09-21') });
  if (isErr(term)) throw new Error(term.error.message);
  if (!course) return { app, courseId: null };
  const c = createCourse(app, term.value, { ...course, priorityWeight: 1 });
  if (isErr(c)) throw new Error(c.error.message);
  return { app, courseId: c.value };
}

/** A small PNG with a text chunk that must not travel: the bytes are only walked, never drawn. */
function png(note: string): Uint8Array {
  const chunk = (type: string, data: number[]) => [0, 0, (data.length >> 8) & 0xff, data.length & 0xff, ...[...type].map((c) => c.charCodeAt(0)), ...data, 0, 0, 0, 0];
  return Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ...chunk('IHDR', [0, 0, 0, 4, 0, 0, 0, 3, 8, 6, 0, 0, 0]),
    ...chunk('tEXt', [...`Comment\0${note}`].map((c) => c.charCodeAt(0))),
    ...chunk('IDAT', [1, 2, 3]),
    ...chunk('IEND', []),
  ]);
}

const has = (bytes: Uint8Array, text: string) => Buffer.from(bytes).includes(Buffer.from(text));

async function senderWithEverything() {
  const { app, courseId } = openApp({ title: 'Differential Equations I', code: 'MAT 2071' });
  const course = courseId!;
  const sep = addTopic(app, course, { title: 'Separable equations', weekNo: 2 });
  const lin = addTopic(app, course, { title: 'Linear equations', weekNo: 3 });
  if (isErr(sep) || isErr(lin)) throw new Error('topics');

  const book = await importDocument(app, { data: makePdf(['page one', 'page two', 'page three']), filename: 'Boyce.pdf', courseId: course, extract: false });
  if (isErr(book)) throw new Error(book.error.message);

  const photo = await receiveCaptures(app, [{ data: makePdf(['board: y = Ce^x']), filename: 'board.pdf' }], { origin: 'desk' });
  if (isErr(photo)) throw new Error(photo.error.message);
  const captureId = photo.value.files[0]!.captureId!;
  app.store.repo('capture').update(studentContext(app.now), captureId, { state: 'sorted', course_id: course, week_no: 2, kind: 'notes' } as never);

  const clip = storeClip(app, png('taken at home'), { width: 4, height: 3 });
  if (isErr(clip)) throw new Error(clip.error.message);
  const note = createNote(app, {
    title: 'Integrating factor',
    body: `Multiply by $\\mu$.\n\n![clip](/api/notes/clips/${clip.value.mediaAssetId})\n\n![x](/api/backup/run) and [go](/api/backup/run) and [web](https://example.org)`,
    courseId: course,
    nodeId: lin.value.nodeId,
  });
  if (isErr(note)) throw new Error(note.error.message);

  const card = createCard(app, { front: 'Separable means?', back: 'y\' = g(x)h(y)', courseId: course, nodeId: sep.value.nodeId });
  if (isErr(card)) throw new Error(card.error.message);

  app.store.repo('lesson_path').insert(studentContext(app.now), {
    node_id: sep.value.nodeId,
    course_id: course,
    week_no: 2,
    title: 'Separate and integrate',
    hook: 'Two sides, two integrals.',
    steps_json: JSON.stringify([
      { type: 'explain', text: 'Move every y to one side.' },
      { type: 'truefalse', statement: 'y\' = xy is separable.', truth: true, explain: 'g(x)=x, h(y)=y.' },
      { type: 'truefalse', statement: 'y\' = x + y is separable.', truth: false, explain: 'A sum does not split.' },
      { type: 'choice', question: 'Which is separable?', options: [{ text: 'y\' = y sin x', right: true, feedback: 'Yes.' }, { text: 'y\' = x + y', right: false, feedback: 'No.' }], explain: 'A product splits.' },
    ]),
    source_hash: null,
    model: 'test',
  } as never);

  const room = addLocation(app, null, { name: 'B-204', latitude: null, longitude: null });
  if (isErr(room)) throw new Error(room.error.message);
  const meeting = addClassMeeting(app, course, { kind: 'lecture', weekday: 1, startMinute: 540, endMinute: 650, locationId: room.value, instructor: 'Lecturer Name', startsOn: null, endsOn: null, online: false });
  if (isErr(meeting)) throw new Error(meeting.error.message);

  return { app, course, bookId: book.value.ingest.documentId, captureId, noteId: note.value.id, cardId: card.value.id, lessonNode: sep.value.nodeId, meetingId: meeting.value };
}

async function packed() {
  const s = await senderWithEverything();
  const made = await exportShare(s.app, {
    from: 'Ali [x](y)',
    message: 'Week 2-3, good luck',
    documents: [{ id: s.bookId, pages: { from: 2, to: 3 } }],
    photos: [s.captureId],
    notes: [s.noteId],
    cards: [s.cardId],
    lessons: [s.lessonNode],
    meetings: [s.meetingId],
  });
  if (isErr(made)) throw new Error(made.error.message);
  return { ...s, file: made.value };
}

describe('sharing with a friend', () => {
  it('lists what can be shared, without a timetable picture', async () => {
    const s = await senderWithEverything();
    const catalog = shareCatalog(s.app, s.course);
    expect(catalog.documents.map((d) => d.filename)).toEqual(['Boyce.pdf']);
    expect(catalog.photos).toHaveLength(1);
    expect(catalog.notes).toHaveLength(1);
    expect(catalog.cards).toHaveLength(1);
    expect(catalog.lessons[0]).toMatchObject({ title: 'Separate and integrate', steps: 4 });
    expect(catalog.meetings[0]).toMatchObject({ room: 'B-204', weekday: 1 });
  });

  it('makes one file that carries no lecturer, no hidden picture text, and only the pages asked for', async () => {
    const { file } = await packed();
    expect(file.filename).toBe('ATLAS-mat-2071-2026-12-03.atlas');
    const entries = readTar(new Uint8Array(gunzipSync(file.bytes)));
    const manifest = JSON.parse(new TextDecoder().decode(entries.find((e) => e.name === 'atlas-share.json')!.data)) as Record<string, unknown>;
    const text = JSON.stringify(manifest);
    expect(text).not.toContain('Lecturer Name');
    expect(manifest.from).toBe('Ali xy');
    for (const e of entries) expect(has(e.data, 'taken at home')).toBe(false);
  });

  it('opens on a friend\'s computer under their own course, marked as shared, and only once', async () => {
    const { file } = await packed();
    const { app: friend, courseId } = openApp({ title: 'Diferansiyel Denklemler', code: 'MAT2071' });
    addTopic(friend, courseId!, { title: 'separable equations', weekNo: 2 });

    const preview = openShare(friend, file.bytes);
    if (isErr(preview)) throw new Error(preview.error.message);
    expect(preview.value.from).toBe('Ali xy');
    expect(preview.value.courses[0]).toMatchObject({ code: 'MAT 2071', suggestion: { to: 'existing', courseId } });
    expect(preview.value.items.map((i) => i.problem)).toEqual([null, null, null, null, null, null]);
    expect(preview.value.openedBefore).toBeNull();

    const taken = await acceptShare(friend, { pendingId: preview.value.pendingId, lang: 'tr' });
    if (isErr(taken)) throw new Error(taken.error.message);
    expect(taken.value.added).toEqual({ document: 1, photo: 1, note: 1, card: 1, lesson: 1, meeting: 1 });
    expect(taken.value.coursesMade).toBe(0);
    // The lesson's topic was already there by its name; the note's was made.
    expect(taken.value.topicsMade).toBe(1);
    expect(listTopics(friend, courseId!).map((t) => t.title).sort()).toEqual(['Linear equations', 'separable equations']);

    const note = friend.store.db.get<{ body: string; course_id: string }>(`SELECT body, course_id FROM note WHERE deleted_at IS NULL`)!;
    expect(note.course_id).toBe(courseId);
    expect(note.body.startsWith('> Ali xy paylaştı · 2026-12-03')).toBe(true);
    expect(note.body).not.toContain('atlas-share:');
    expect(note.body).not.toContain('/api/backup');
    expect(note.body).toContain('[web](https://example.org)');
    const clipId = /\/api\/notes\/clips\/([0-9a-f-]{36})/.exec(note.body)![1]!;
    const clip = clipImage(friend, clipId);
    if (isErr(clip)) throw new Error(clip.error.message);
    expect(has(clip.value, 'taken at home')).toBe(false);

    const doc = friend.store.db.get<{ filename: string; page_count: number; role: string | null }>(`SELECT filename, page_count, role FROM document WHERE filename LIKE 'Boyce%'`)!;
    expect(doc).toMatchObject({ filename: 'Boyce (2-3).pdf', page_count: 2 });
    expect(listClassMeetings(friend, courseId!)[0]).toMatchObject({ weekday: 1, startMinute: 540, instructor: null });
    expect(friend.store.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM lesson_path WHERE deleted_at IS NULL`)!.n).toBe(1);

    // The same file again: noticed, and nothing is doubled.
    const again = openShare(friend, file.bytes);
    if (isErr(again)) throw new Error(again.error.message);
    expect(again.value.openedBefore).not.toBeNull();
    const twice = await acceptShare(friend, { pendingId: again.value.pendingId });
    if (isErr(twice)) throw new Error(twice.error.message);
    expect(twice.value.added).toMatchObject({ document: 0, photo: 0, meeting: 0, lesson: 0 });
    expect(twice.value.already).toBeGreaterThanOrEqual(4);
    expect(shareHistory(friend).filter((h) => h.direction === 'in')).toHaveLength(2);

    // An answer cannot be given twice to the same opened file.
    expect(isErr(await acceptShare(friend, { pendingId: again.value.pendingId }))).toBe(true);
  });

  it('makes the course, with its topics, for a friend who does not have it — or leaves things unfiled', async () => {
    const { file } = await packed();
    const { app: friend } = openApp(null);
    const preview = openShare(friend, file.bytes);
    if (isErr(preview)) throw new Error(preview.error.message);
    expect(preview.value.courses[0]!.suggestion).toEqual({ to: 'new' });
    const taken = await acceptShare(friend, { pendingId: preview.value.pendingId, courses: { c1: { to: 'new' } } });
    if (isErr(taken)) throw new Error(taken.error.message);
    expect(taken.value.coursesMade).toBe(1);
    expect(taken.value.topicsMade).toBe(2);

    const { app: other } = openApp(null);
    const p2 = openShare(other, file.bytes);
    if (isErr(p2)) throw new Error(p2.error.message);
    const none = await acceptShare(other, { pendingId: p2.value.pendingId, courses: { c1: { to: 'none' } } });
    if (isErr(none)) throw new Error(none.error.message);
    expect(none.value.coursesMade).toBe(0);
    expect(none.value.added).toMatchObject({ document: 1, note: 1, card: 1, meeting: 0, lesson: 0 });
    expect(none.value.skipped.map((s) => s.why)).toEqual(['no_course', 'no_course']);
  });

  it('shows an opened file again by its id until it is taken, and keeps the phone to its own size', async () => {
    const { app, bookId, file } = await packed();
    const { app: friend } = openApp(null);
    const first = openShare(friend, file.bytes);
    if (isErr(first)) throw new Error(first.error.message);
    const again = previewShare(friend, first.value.pendingId);
    if (isErr(again)) throw new Error(again.error.message);
    expect(again.value.items).toEqual(first.value.items);
    expect(again.value.bytes).toBe(file.bytes.byteLength);
    await acceptShare(friend, { pendingId: first.value.pendingId });
    expect(isErr(previewShare(friend, first.value.pendingId))).toBe(true);

    const small = await exportShare(app, { documents: [{ id: bookId, pages: null }] }, 200);
    expect(isErr(small) && small.error.message).toMatch(/the most the phone carries/);
  });

  it('refuses what is not a share file, and a file whose contents were changed on the way', async () => {
    const { file } = await packed();
    const { app: friend } = openApp(null);
    expect(isErr(openShare(friend, new TextEncoder().encode('hello')))).toBe(true);
    expect(isErr(openShare(friend, gzipSync(Buffer.from('not a tar at all'))))).toBe(true);

    const entries = readTar(new Uint8Array(gunzipSync(file.bytes)));
    const tampered = entries.map((e) => {
      if (!e.name.startsWith('f/')) return e;
      const data = new Uint8Array(e.data);
      data[data.length - 1] = (data[data.length - 1] ?? 0) ^ 0xff;
      return { name: e.name, data };
    });
    const opened = openShare(friend, new Uint8Array(gzipSync(createTar(tampered))));
    if (isErr(opened)) throw new Error(opened.error.message);
    expect(opened.value.items.filter((i) => i.problem === 'missing').length).toBeGreaterThanOrEqual(3);

    const manifest = JSON.parse(new TextDecoder().decode(entries.find((e) => e.name === 'atlas-share.json')!.data)) as Record<string, unknown>;
    const newer = createTar([{ name: 'atlas-share.json', data: new TextEncoder().encode(JSON.stringify({ ...manifest, version: 9 })) }]);
    const refused = openShare(friend, new Uint8Array(gzipSync(newer)));
    expect(isErr(refused) && refused.error.message).toMatch(/newer ATLAS/);

    const extra = createTar([{ name: 'atlas-share.json', data: new TextEncoder().encode(JSON.stringify({ ...manifest, instructor: 'x' })) }]);
    expect(isErr(openShare(friend, new Uint8Array(gzipSync(extra))))).toBe(true);
  });

  it('takes where a photo was taken out of it, and keeps which way up it is', () => {
    const exif = [
      0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
      0x02, 0x00,
      0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, 0x06, 0x00, 0x00, 0x00,
      0x25, 0x88, 0x04, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x00,
      ...[...'GPS 38.4192N 27.1287E'].map((c) => c.charCodeAt(0)),
    ];
    const seg = (marker: number, payload: number[]) => [0xff, marker, ((payload.length + 2) >> 8) & 0xff, (payload.length + 2) & 0xff, ...payload];
    const jpeg = Uint8Array.from([
      0xff, 0xd8,
      ...seg(0xe0, [...'JFIF\0'].map((c) => c.charCodeAt(0)).concat([1, 1, 0, 0, 1, 0, 1, 0, 0])),
      ...seg(0xe1, exif),
      ...seg(0xfe, [...'my room'].map((c) => c.charCodeAt(0))),
      ...seg(0xdb, [0, 1]),
      0xff, 0xda, 0x00, 0x02, 9, 9, 9, 0xff, 0xd9,
    ]);
    const clean = cleanJpeg(jpeg)!;
    expect(clean).not.toBeNull();
    expect(has(clean, 'GPS')).toBe(false);
    expect(has(clean, 'my room')).toBe(false);
    expect(has(clean, 'JFIF')).toBe(true);
    // The orientation block: big-endian, tag 0x0112, value 6.
    expect(Buffer.from(clean).includes(Buffer.from([0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06]))).toBe(true);
    expect([...clean.subarray(clean.length - 9)]).toEqual([0xff, 0xda, 0x00, 0x02, 9, 9, 9, 0xff, 0xd9]);
    expect(cleanJpeg(Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff]))).toBeNull();
  });
});
