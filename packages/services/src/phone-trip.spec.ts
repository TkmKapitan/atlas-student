import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { ensureProfile, createInstitution, createTerm, createCourse } from './setup.ts';
import { phoneTripShelf, TRIP_FILE_LIMIT } from './phone-views.ts';

let app: AtlasApp;
let courseId: string;
const now = '2026-11-30T09:00:00.000Z';

beforeEach(() => {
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

function doc(id: string, filename: string, mime: string, bytes: number, role: string | null, deleted = false): void {
  app.store.db.run(
    `INSERT INTO document (id, course_id, filename, mime, byte_size, blob_hash, page_count, role, created_at, updated_at, deleted_at)
     VALUES (?, ?, ?, ?, ?, ?, 12, ?, ?, ?, ?)`,
    [id, courseId, filename, mime, bytes, 'h' + id, role, now, now, deleted ? now : null],
  );
}

describe('the shelf a phone takes on a trip', () => {
  it('lists the PDFs of current courses, notes first, and leaves out the rest', () => {
    doc('d1', 'book.pdf', 'application/pdf', 5_000_000, 'book');
    doc('d2', 'week3.pdf', 'application/pdf', 800_000, 'lecturer_notes');
    doc('d3', 'photo.png', 'image/png', 100_000, null);
    doc('d4', 'old.pdf', 'application/pdf', 100_000, 'lecturer_notes', true);
    doc('d5', 'huge.pdf', 'application/pdf', TRIP_FILE_LIMIT + 1, 'book');
    const shelf = phoneTripShelf(app);
    expect(shelf).toHaveLength(1);
    expect(shelf[0]?.label).toBe('MAT 2071');
    expect(shelf[0]?.files.map((f) => f.id)).toEqual(['d2', 'd1']);
    expect(shelf[0]?.files[0]).toMatchObject({ filename: 'week3.pdf', pages: 12, bytes: 800_000, role: 'lecturer_notes' });
  });
});
