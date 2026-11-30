import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { ensureProfile, createInstitution, createTerm, createCourse } from './setup.ts';
import { createCard, reviewQueue, reviewCard, cardDecks, phoneCardPack, updateCard, listCards, tidyFront, undoReview, cardStats, cardMarks, setPhoneTrip, tripDaysLeft } from './cards.ts';
import { importDocument } from './documents.ts';
import { makePdf } from '@atlas/ingestion';

let app: AtlasApp;
let courseId: string;
let now = '2026-11-10T09:00:00.000Z';

beforeEach(() => {
  now = '2026-11-10T09:00:00.000Z';
  const clock: Clock = { now: () => instant(now), timeZone: () => 'UTC', today: () => calendarDate(now.slice(0, 10)) };
  const opened = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock, registry: new ProviderRegistry(0) });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;
  ensureProfile(app, { displayName: 'Test Student', timeZone: 'UTC', dailyCapacityMin: 240, prepMinutes: 45, bufferMinutes: 10 });
  const inst = createInstitution(app, { name: 'Test University' });
  if (isErr(inst)) throw new Error(inst.error.message);
  const term = createTerm(app, inst.value, { name: 'Fall', kind: 'fall', startsOn: calendarDate('2026-09-21'), endsOn: calendarDate('2027-01-15'), week1StartsOn: calendarDate('2026-09-21') });
  if (isErr(term)) throw new Error(term.error.message);
  const course = createCourse(app, term.value, { title: 'Differential Equations I', code: 'MAT 2071', priorityWeight: 1 });
  if (isErr(course)) throw new Error(course.error.message);
  courseId = course.value;
});

afterEach(() => app?.close());

describe('flashcards', () => {
  it('makes a card, turns away its twin, and puts it in the day\'s queue', () => {
    const made = createCard(app, { front: 'Define a separable equation.', back: 'An equation $y\' = g(x)h(y)$.', origin: 'quote', courseId });
    if (isErr(made)) throw new Error(made.error.message);
    expect(made.value.preview.again).toBe('1 min');
    expect(isErr(createCard(app, { front: 'define a separable equation.', back: 'An equation $y\' = g(x)h(y)$.', courseId }))).toBe(true);

    const queue = reviewQueue(app, { courseId });
    expect(queue.cards.map((c) => c.id)).toEqual([made.value.id]);
    expect(cardDecks(app).decks[0]).toMatchObject({ courseLabel: 'MAT 2071', fresh: 1, due: 0 });
  });

  it('schedules an answer, counts a resent answer once, and comes back when its minutes are up', () => {
    const made = createCard(app, { front: 'Q', back: 'A', courseId });
    if (isErr(made)) throw new Error(made.error.message);
    const first = reviewCard(app, { cardId: made.value.id, rating: 'good', clientRef: 'phone-ref-0001' });
    if (isErr(first)) throw new Error(first.error.message);
    expect(first.value?.state).toBe('learning');
    reviewCard(app, { cardId: made.value.id, rating: 'good', clientRef: 'phone-ref-0001' });
    expect(app.store.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM card_review')?.n).toBe(1);

    // Learning: not due yet, then due ten minutes on.
    expect(reviewQueue(app, {}).cards).toHaveLength(0);
    now = '2026-11-10T09:11:00.000Z';
    expect(reviewQueue(app, {}).cards.map((c) => c.id)).toEqual([made.value.id]);
    const graduated = reviewCard(app, { cardId: made.value.id, rating: 'good' });
    if (isErr(graduated)) throw new Error(graduated.error.message);
    expect(graduated.value?.state).toBe('review');
  });

  it('keeps a suspended card out of the queue, finds cards by their words, and packs them for the phone', () => {
    const a = createCard(app, { front: 'What is an integrating factor?', back: 'A function $\\mu(x)$ that makes the equation exact.', courseId });
    const b = createCard(app, { front: 'State the existence theorem.', back: 'If $f$ and $f_y$ are continuous…', courseId });
    if (isErr(a) || isErr(b)) throw new Error('cards not made');
    updateCard(app, b.value.id, { suspended: true });
    expect(reviewQueue(app, {}).cards.map((c) => c.id)).toEqual([a.value.id]);
    expect(listCards(app, { q: 'exact' }).map((c) => c.id)).toEqual([a.value.id]);
    expect(phoneCardPack(app).cards.map((c) => c.id)).toEqual([a.value.id]);
  });

  it('packs the whole of a trip the phone announced, then three days again once it is over', () => {
    expect(phoneCardPack(app).days).toBe(3);
    setPhoneTrip(app, 10);
    expect(tripDaysLeft(app)).toBe(11);
    expect(phoneCardPack(app).days).toBe(11);
    expect(phoneCardPack(app, 5).days).toBe(5);
    now = '2026-11-25T09:00:00.000Z';
    expect(tripDaysLeft(app)).toBeNull();
    expect(phoneCardPack(app).days).toBe(3);
    setPhoneTrip(app, 40);
    expect(phoneCardPack(app).days).toBe(14);
    setPhoneTrip(app, 0);
    expect(phoneCardPack(app).days).toBe(3);
  });

  it('takes the last answer back: the schedule returns and the review is withdrawn', () => {
    const made = createCard(app, { front: 'Q', back: 'A', courseId });
    if (isErr(made)) throw new Error(made.error.message);
    expect(isErr(undoReview(app, { cardId: made.value.id }))).toBe(true); // nothing to take back yet
    const answered = reviewCard(app, { cardId: made.value.id, rating: 'easy' });
    if (isErr(answered)) throw new Error(answered.error.message);
    expect(answered.value?.state).toBe('review');

    const undone = undoReview(app, { cardId: made.value.id });
    if (isErr(undone)) throw new Error(undone.error.message);
    expect(undone.value).toMatchObject({ state: 'new', reps: 0, dueAt: null });
    expect(app.store.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM card_review WHERE deleted_at IS NULL')?.n).toBe(0);
    expect(reviewQueue(app, {}).cards.map((c) => c.id)).toEqual([made.value.id]);
  });

  it('keeps the covered regions of a picture, and drops what is not a region', () => {
    const made = createCard(app, { front: 'State the theorem.', back: '![clip](/api/notes/clips/x)', courseId, masks: [{ x: 0.1, y: 0.5, w: 0.8, h: 0.2 }] });
    if (isErr(made)) throw new Error(made.error.message);
    expect(made.value.masks).toEqual([{ x: 0.1, y: 0.5, w: 0.8, h: 0.2 }]);
    expect(isErr(createCard(app, { front: 'Q2', back: 'A2', masks: [{ x: 2, y: 0, w: 1, h: 1 }] }))).toBe(true);
    const cleared = updateCard(app, made.value.id, { masks: null });
    if (isErr(cleared)) throw new Error(cleared.error.message);
    expect(cleared.value.masks).toEqual([]);
  });

  it('counts what is coming, what was remembered, and the cards that keep failing', () => {
    const a = createCard(app, { front: 'Q1', back: 'A1', courseId });
    const b = createCard(app, { front: 'Q2', back: 'A2', courseId });
    if (isErr(a) || isErr(b)) throw new Error('cards');
    reviewCard(app, { cardId: a.value.id, rating: 'easy' });
    app.store.repo('card').update({ actor: 'student', now: app.now }, b.value.id, { lapses: 5, state: 'review', due_at: '2026-11-12T09:00:00.000Z' } as never);

    const stats = cardStats(app);
    expect(stats.total).toBe(2);
    expect(stats.reviewedToday).toBe(1);
    expect(stats.streakDays).toBe(1);
    expect(stats.forecast).toHaveLength(7);
    expect(stats.forecast[2]).toMatchObject({ date: '2026-11-12', due: 1 });
    expect(stats.leeches.map((l) => l.id)).toEqual([b.value.id]);
    expect(stats.retention.pct).toBeNull(); // too few answers to call it a rate
  });

  it('takes a model\'s front as a front', () => {
    expect(tidyFront('Front: "What is the Wronskian of $y_1, y_2$?"\nIt is a determinant.')).toBe('What is the Wronskian of $y_1, y_2$?');
    expect(tidyFront('**Define an exact equation.**')).toBe('Define an exact equation.');
  });
});

describe('where a card came from on its page', () => {
  it('keeps the box, marks it on the document, and moves it when the picture is taken again', async () => {
    const imported = await importDocument(app, { data: makePdf(['Definition 2.2.3. A set is open if...', 'Theorem 2.3.1.']), filename: 'notes.pdf', extract: false });
    if (isErr(imported)) throw new Error(imported.error.message);
    const documentId = imported.value.ingest.documentId;
    const made = createCard(app, { front: 'When is a set open?', back: 'Definition 2.2.3 …', origin: 'clip', sourceDocumentId: documentId, sourcePage: 1, sourceRect: { x: 0.1, y: 0.2, w: 0.8, h: 0.15 } });
    if (isErr(made)) throw new Error(made.error.message);
    expect(made.value.sourceRect).toEqual({ x: 0.1, y: 0.2, w: 0.8, h: 0.15 });
    expect(cardMarks(app, documentId)).toEqual([expect.objectContaining({ cardId: made.value.id, page: 1, rect: { x: 0.1, y: 0.2, w: 0.8, h: 0.15 } })]);

    const moved = updateCard(app, made.value.id, { sourcePage: 2, sourceRect: { x: 0.05, y: 0.5, w: 0.9, h: 0.2 } });
    if (isErr(moved)) throw new Error(moved.error.message);
    expect(cardMarks(app, documentId)[0]).toMatchObject({ page: 2, rect: { x: 0.05, y: 0.5, w: 0.9, h: 0.2 } });
    // A box outside the page is not a box.
    expect(isErr(createCard(app, { front: 'x', back: 'y', sourceDocumentId: documentId, sourcePage: 1, sourceRect: { x: 2, y: 0, w: 1, h: 1 } }))).toBe(true);
  });
});
