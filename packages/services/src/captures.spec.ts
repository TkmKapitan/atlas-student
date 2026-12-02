/**
 * The daily pile: stored at once, read in the background, filed by what it says or by when it
 * was taken, and never filed by a time that only records when it was forwarded.
 *
 * Photos need a vision model to read, which a test does not have, so these use PDFs with a text
 * layer — the same path after the reading step, which is the part with decisions in it.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { makePdf, makeZip } from '@atlas/ingestion';
import { AtlasApp } from './app.ts';
import { createInstitution, createTerm, createCourse, addTopic, addClassMeeting, listAssessments } from './setup.ts';
import {
  receiveCaptures,
  processCaptures,
  listCaptures,
  assignCapture,
  removeCapture,
  captureCounts,
} from './captures.ts';

const NOW = instant('2030-10-30T15:00:00.000Z'); // a Wednesday, week 7
const clock: Clock = { now: () => NOW, timeZone: () => 'UTC', today: () => calendarDate('2030-10-30') };

let app: AtlasApp;
let analysis: string;
let linear: string;

beforeEach(() => {
  const opened = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock, registry: new ProviderRegistry(0) });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;

  const inst = createInstitution(app, { name: 'DEU' });
  if (isErr(inst)) throw new Error(inst.error.message);
  const term = createTerm(app, inst.value, {
    name: 'Fall 2030',
    kind: 'fall',
    startsOn: calendarDate('2030-09-16'),
    endsOn: calendarDate('2031-01-24'),
    week1StartsOn: calendarDate('2030-09-16'),
  });
  if (isErr(term)) throw new Error(term.error.message);

  const a = createCourse(app, term.value, { title: 'Analysis I', code: 'MAT 2051', priorityWeight: 1 });
  const l = createCourse(app, term.value, { title: 'Linear Algebra I', code: 'MAT 2061', priorityWeight: 1 });
  if (isErr(a) || isErr(l)) throw new Error('course');
  analysis = a.value;
  linear = l.value;
  addTopic(app, analysis, { title: 'The Completeness Property', weekNo: 2 });
  addTopic(app, analysis, { title: 'Limits of Sequences', weekNo: 4 });
  addTopic(app, linear, { title: 'Row Echelon Form and Gaussian Elimination', weekNo: 2 });

  // Analysis on Tuesdays 10:00–11:40.
  addClassMeeting(app, analysis, {
    kind: 'lecture', weekday: 2, startMinute: 10 * 60, endMinute: 11 * 60 + 40,
    locationId: null, startsOn: null, endsOn: null,
  });
});

afterEach(() => app?.close());

const pdf = (text: string) => makePdf([text]);

describe('receiving a pile', () => {
  it('opens archives, skips what is already here, and says what it would not take', async () => {
    const first = pdf('MAT 2051 notes: supremum of a bounded set');
    const zip = makeZip([
      { name: 'board/one.pdf', content: Buffer.from(pdf('MAT 2061 row echelon form')).toString('latin1') },
      { name: '__MACOSX/._one.pdf', content: 'junk' },
    ]);

    const r = await receiveCaptures(
      app,
      [
        { data: first, filename: 'a.pdf' },
        { data: first, filename: 'a copy.pdf' },
        { data: zip, filename: 'photos.zip' },
        { data: new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63, 0, 0]), filename: 'IMG_1.HEIC' },
        { data: new TextEncoder().encode('hello'), filename: 'note.txt' },
      ],
      { origin: 'desk' },
    );
    if (isErr(r)) throw new Error(r.error.message);

    expect(r.value.queued).toBe(2);
    expect(r.value.duplicates).toBe(1);
    expect(r.value.refused).toBe(2);
    expect(r.value.files.find((f) => f.filename === 'IMG_1.HEIC')?.why).toMatch(/Most Compatible/);
    expect(captureCounts(app).queued).toBe(2);
  });

  it('takes a picture sent as a timetable as one — even one already here, filed as something else', async () => {
    const page = pdf('MAT 2051 notes: supremum of a bounded set');
    const first = await receiveCaptures(app, [{ data: page, filename: 'a.pdf' }], { origin: 'desk' });
    if (isErr(first)) throw new Error(first.error.message);
    const id = first.value.files[0]!.captureId!;
    expect(listCaptures(app, { limit: 10 }).find((c) => c.id === id)?.kind ?? null).toBeNull();

    const again = await receiveCaptures(app, [{ data: page, filename: 'timetable.pdf' }], { origin: 'desk', expect: 'timetable' });
    if (isErr(again)) throw new Error(again.error.message);
    expect(again.value.files[0]).toMatchObject({ outcome: 'queued', captureId: id });
    expect(listCaptures(app, { limit: 10 }).find((c) => c.id === id)).toMatchObject({ kind: 'timetable', state: 'queued' });

    const fresh = await receiveCaptures(app, [{ data: pdf('Mon 09:00 MAT 2061'), filename: 'week.pdf' }], { origin: 'desk', expect: 'timetable' });
    if (isErr(fresh)) throw new Error(fresh.error.message);
    expect(listCaptures(app, { limit: 10 }).find((c) => c.id === fresh.value.files[0]!.captureId)?.kind).toBe('timetable');
  });
});

describe('filing it', () => {
  it('files by what it says, under the week its words point at, and puts the exam date in the calendar unconfirmed', async () => {
    await receiveCaptures(
      app,
      [{ data: pdf('MAT 2051 Analysis I\nsup S = 1, least upper bound\n2nd Quiz: 07.11.2030 09:40-10:20'), filename: 'x.pdf' }],
      { origin: 'desk' },
    );
    const run = await processCaptures(app);
    expect(run.sorted).toBe(1);

    const [c] = listCaptures(app);
    expect(c!.courseId).toBe(analysis);
    expect(c!.courseBasis).toBe('content');
    expect(c!.topicTitle).toBe('The Completeness Property');
    expect(c!.kind).toBe('announcement');

    const quiz = listAssessments(app, analysis).find((a) => a.title === 'Quiz 2');
    expect(quiz?.scheduledAt).toBe('2030-11-07T09:40:00.000Z');
    expect(quiz?.isDateConfirmed).toBe(false);
  });

  it('files a page that names nothing by the class that was on when it was taken', async () => {
    await receiveCaptures(app, [{ data: pdf('proof: every convergent sequence is bounded'), filename: 'IMG_20301022_101500.pdf' }], {
      origin: 'desk',
    });
    await processCaptures(app);

    const [c] = listCaptures(app);
    expect(c!.courseId).toBe(analysis);
    expect(c!.courseBasis).toBe('timetable');
    expect(c!.reason).toMatch(/Tuesday at 10:15/);
    expect(c!.topicTitle).toBe('Limits of Sequences');
  });

  it('does not trust the time on photos that were forwarded together, and asks instead', async () => {
    const files = [0, 1, 2, 3, 4].map((i) => ({
      data: pdf(`page ${i}: see the figure on the left`),
      filename: `WhatsApp Image 2030-10-29 at 10.21.0${i}.pdf`,
    }));
    const r = await receiveCaptures(app, files, { origin: 'desk' });
    if (isErr(r)) throw new Error(r.error.message);
    expect(r.value.line).toMatch(/forwarded/);

    await processCaptures(app);
    const all = listCaptures(app);
    expect(all.every((c) => c.state === 'needs_you')).toBe(true);
    expect(all[0]!.reason).toMatch(/forwarded/);

    // One click names the course.
    const fixed = await assignCapture(app, all[0]!.id, { courseId: analysis });
    if (isErr(fixed)) throw new Error(fixed.error.message);
    expect(fixed.value.state).toBe('sorted');
    expect(fixed.value.courseBasis).toBe('student');
    // Nothing on the page names a week, and the forwarded time does not either.
    expect(fixed.value.weekNo).toBeNull();
  });

  it('files a forwarded page by its subject when one course clearly owns it', async () => {
    const files = [0, 1, 2, 3, 4].map((i) => ({
      data: pdf(`step ${i}: every nonempty set bounded above has a least upper bound (Completeness Axiom)`),
      filename: `WhatsApp Image 2030-10-29 at 10.21.0${i}.pdf`,
    }));
    await receiveCaptures(app, files, { origin: 'desk' });
    await processCaptures(app);
    const all = listCaptures(app);
    expect(all.every((c) => c.state === 'sorted' && c.courseId === analysis && c.courseBasis === 'content')).toBe(true);
    expect(all[0]!.topicTitle).toBe('The Completeness Property');
  });

  it('can take a photo back out', async () => {
    const r = await receiveCaptures(app, [{ data: pdf('MAT 2061 notes'), filename: 'y.pdf' }], { origin: 'desk' });
    if (isErr(r)) throw new Error(r.error.message);
    expect(isErr(removeCapture(app, r.value.files[0]!.captureId!))).toBe(false);
    expect(listCaptures(app)).toHaveLength(0);
  });
});
