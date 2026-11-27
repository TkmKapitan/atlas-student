/**
 * Where the class is, what the next lecture will cover, what teaches it, and what to watch.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { makePdf } from '@atlas/ingestion';
import { systemContext } from '@atlas/store';
import { AtlasApp } from './app.ts';
import { createInstitution, createTerm, createCourse, addTopic, addClassMeeting } from './setup.ts';
import { receiveCaptures, processCaptures, listCaptures, retagCapture } from './captures.ts';
import { classPace } from './pace.ts';
import { addTopicMaterial, removeTopicMaterial, topicMaterials, topicNotes, notePhrases, chosenPages } from './materials.ts';
import { videosFor, parseYouTube, setFocusMusic, focusMusic } from './edutainment.ts';

// Thursday of week 3 (term starts Monday 16 September).
const NOW = instant('2030-10-03T15:00:00.000Z');
const clock: Clock = { now: () => NOW, timeZone: () => 'UTC', today: () => calendarDate('2030-10-03') };

let app: AtlasApp;
let analysis: string;
const topic: Record<number, string> = {};

beforeEach(() => {
  const opened = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock, registry: new ProviderRegistry(0) });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;
  const inst = createInstitution(app, { name: 'DEU' });
  if (isErr(inst)) throw new Error(inst.error.message);
  const term = createTerm(app, inst.value, {
    name: 'Fall 2030', kind: 'fall',
    startsOn: calendarDate('2030-09-16'), endsOn: calendarDate('2031-01-24'), week1StartsOn: calendarDate('2030-09-16'),
  });
  if (isErr(term)) throw new Error(term.error.message);
  const c = createCourse(app, term.value, { title: 'Analysis I', code: 'MAT 2051', priorityWeight: 1 });
  if (isErr(c)) throw new Error(c.error.message);
  analysis = c.value;
  const titles = [
    'The real line: ordered fields and the completeness axiom.',
    'Sequences: limits of sequences and Cauchy sequences.',
    'Compact subsets of the line.',
    'Continuity: limits of functions; increasing functions.',
  ];
  titles.forEach((title, i) => {
    const r = addTopic(app, analysis, { title, weekNo: i + 1 });
    if (isErr(r)) throw new Error(r.error.message);
    topic[i + 1] = r.value.topicId;
  });
  // Mondays and Thursdays at 11:00.
  for (const weekday of [1, 4]) {
    addClassMeeting(app, analysis, { kind: 'lecture', weekday, startMinute: 11 * 60, endMinute: 12 * 60 + 40, locationId: null, startsOn: null, endsOn: null });
  }
});

afterEach(() => app?.close());

async function notesFromClass(text: string) {
  // Taken on Thursday 3 October (week 3), during the class.
  await receiveCaptures(app, [{ data: makePdf([text]), filename: 'IMG_20301003_120500.pdf' }], { origin: 'desk' });
  await processCaptures(app);
}

describe('where the class actually is', () => {
  it('follows the catalogue when there are no notes yet', () => {
    const [pace] = classPace(app);
    expect(pace!.calendarWeek).toBe(3);
    expect(pace!.catalogueTopic?.weekNo).toBe(3);
    expect(pace!.notesTopic).toBeNull();
    // Next class is Monday 7 October — week 4.
    expect(pace!.nextTopic?.weekNo).toBe(4);
    expect(pace!.nextTopic?.why).toMatch(/You take no notes in this course, so ATLAS follows the catalogue/);
  });

  it('reads the class pace off the notes, and predicts the next lecture from it', async () => {
    await notesFromClass('Completeness Axiom: every nonempty set bounded above has a least upper bound.');
    const [pace] = classPace(app);
    expect(pace!.notesTopic?.weekNo).toBe(1);
    expect(pace!.behindBy).toBe(2);
    expect(pace!.line).toMatch(/2 weeks behind the catalogue/);
    // Notes from week 3 reached week 1; Monday is week 4, so the class moves to week 2.
    expect(pace!.nextTopic?.weekNo).toBe(2);
  });
});

describe('what teaches a topic', () => {
  it('keeps the photos of a topic, and its week', async () => {
    await notesFromClass('Completeness Axiom: every nonempty set bounded above has a least upper bound.');
    const notes = topicNotes(app, topic[1]!);
    expect(notes).toHaveLength(1);
    expect(notes[0]!.match).toBe('topic');
    expect(notes[0]!.text).toMatch(/least upper bound/);
  });

  it('finds the names the board uses, to look for in the book', () => {
    const phrases = notePhrases([
      'Definition: Let S be a subset of R.\nTheorem (Monotone Convergence) Every bounded monotone sequence converges.\nBy the Archimedean Property, …',
    ]);
    expect(phrases).toContain('monotone convergence');
    expect(phrases).toContain('archimedean property');
  });

  it('takes pages, links and documents by hand, and refuses what is not one', () => {
    const doc = app.store.repo('document').insert(systemContext(NOW), {
      course_id: analysis, filename: 'textbook.pdf', mime: 'application/pdf', byte_size: 1, blob_hash: 'h', page_count: 300, ingest_state: 'parsed',
    } as never);
    if (isErr(doc)) throw new Error(doc.error.message);

    const pages = addTopicMaterial(app, { topicId: topic[1], kind: 'book_pages', documentId: String(doc.value.id), pageFrom: 31, pageTo: 36 });
    if (isErr(pages)) throw new Error(pages.error.message);
    expect(pages.value.title).toBe('textbook.pdf, pp. 31–36');
    expect(chosenPages(app, topic[1]!)?.firstPage).toBe(31);

    expect(isErr(addTopicMaterial(app, { topicId: topic[1], kind: 'link', url: 'javascript:alert(1)' }))).toBe(true);
    expect(isErr(addTopicMaterial(app, { topicId: topic[1], kind: 'link', url: 'http://example.com' }))).toBe(true);
    expect(isErr(addTopicMaterial(app, { topicId: topic[1], kind: 'book_pages', documentId: String(doc.value.id), pageFrom: 400 }))).toBe(true);
    const link = addTopicMaterial(app, { topicId: topic[1], kind: 'link', url: 'https://ocw.mit.edu/notes.pdf', title: 'MIT notes' });
    if (isErr(link)) throw new Error(link.error.message);

    expect(topicMaterials(app, topic[1]!)).toHaveLength(2);
    removeTopicMaterial(app, link.value.id);
    expect(topicMaterials(app, topic[1]!)).toHaveLength(1);
  });
});

describe('the week a photo belongs to', () => {
  it('can be corrected by topic or by week', async () => {
    await notesFromClass('Completeness Axiom: every nonempty set bounded above has a least upper bound.');
    const [c] = listCaptures(app);
    const byTopic = retagCapture(app, c!.id, { topicId: topic[2] });
    if (isErr(byTopic)) throw new Error(byTopic.error.message);
    expect(byTopic.value.weekNo).toBe(2);
    const byWeek = retagCapture(app, c!.id, { weekNo: 3 });
    if (isErr(byWeek)) throw new Error(byWeek.error.message);
    expect(byWeek.value.weekNo).toBe(3);
    expect(byWeek.value.topicTitle).toBeNull();
  });
});

describe('videos and music', () => {
  it('recommends the explanation that matches the notes, and says why', async () => {
    const eigen = addTopic(app, analysis, { title: 'Eigenvalues and eigenvectors; the characteristic polynomial', weekNo: 9 });
    if (isErr(eigen)) throw new Error(eigen.error.message);
    const picks = videosFor(app, { topicId: eigen.value.topicId });
    expect(picks[0]?.title).toMatch(/Eigenvectors and eigenvalues/);
    expect(picks[0]?.why).toMatch(/eigen/);
  });

  it('takes only a YouTube address for the music, and suggests one each week otherwise', () => {
    expect(parseYouTube('https://www.youtube.com/playlist?list=PLaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')).toEqual({ kind: 'playlist', id: 'PLaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' });
    expect(parseYouTube('https://youtu.be/jfKfPfyJRdk')).toEqual({ kind: 'video', id: 'jfKfPfyJRdk' });
    expect(parseYouTube('https://evil.example.com/watch?v=jfKfPfyJRdk')).toBeNull();
    expect(parseYouTube('http://www.youtube.com/watch?v=jfKfPfyJRdk')).toBeNull();

    expect(focusMusic(app).mine).toBe(false);
    expect(focusMusic(app).embedUrl).toMatch(/^https:\/\/www\.youtube-nocookie\.com\/embed\//);
    const set = setFocusMusic(app, { url: 'https://www.youtube.com/playlist?list=PLaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' });
    if (isErr(set)) throw new Error(set.error.message);
    expect(set.value.mine).toBe(true);
    expect(set.value.embedUrl).toBe('https://www.youtube-nocookie.com/embed/videoseries?list=PLaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    expect(isErr(setFocusMusic(app, { url: 'https://example.com/x' }))).toBe(true);
  });
});
