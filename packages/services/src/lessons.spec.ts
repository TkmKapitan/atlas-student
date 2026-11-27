/**
 * Lessons, end to end against a stubbed YouTube: a favourite added by @handle comes first in the
 * course it teaches, coverage is counted per teacher, a second teacher appears only when asked
 * for, and the student's key is used only where it should be and never repeated back.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { addFavouriteTeacher, findMoreTeachers, lessonsView, recordLessonVerdict, setLessonCourseHidden, setTeacherState, syncLessons } from './lessons.ts';

const START = instant('2026-10-03T09:00:00.000Z');
const LEONARD = 'UCoHhuummRZaIVX7bD4t2czg';
const BAZETT = 'UC9rTsvTxJnx1DNrDA3Rqa6A';
const KEY = 'AIzaTESTKEY_0123456789abcdefghijklmnop'; // privacy-scan: allow (a made-up test key)

const WEEKS = [
  'Introduction to differential equations: order, solutions and initial value problems',
  'First-order differential equations: separation of variables; exact equations',
  'Integrating factors; Bernoulli differential equations',
  'Substitutions in first-order equations; the Riccati equation',
  'Inverse Laplace transforms, and solving initial value problems with them',
];

const feed = (name: string, entries: [string, string][]) => `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>${name}</title>
${entries.map(([id, title]) => `<entry><id>yt:video:${id}</id><title>${title}</title><link rel="alternate" href="https://www.youtube.com/watch?v=${id}"/><published>2026-09-01T10:00:00+00:00</published></entry>`).join('\n')}
</feed>`;

function stub(): { urls: string[] } {
  const urls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => {
    const url = String(input);
    urls.push(url);
    const u = new URL(url);
    if (u.hostname === 'www.youtube.com' && u.pathname === '/@ProfessorLeonard') {
      return new Response('<html><link rel="canonical" href="https://www.youtube.com/channel/UCoHhuummRZaIVX7bD4t2czg"></html>');
    }
    if (u.pathname === '/feeds/videos.xml') {
      const id = u.searchParams.get('channel_id');
      if (id === LEONARD) return new Response(feed('Professor Leonard', [['aaaaaaaaaaa', 'Bernoulli Equations Made Easy (Differential Equations 24.5)'], ['bbbbbbbbbbb', 'Peterson Statistics Lesson 1']]));
      if (id === BAZETT) return new Response(feed('Dr. Trefor Bazett', [['ccccccccccc', 'Bernoulli Equations | Differential Equations'], ['ddddddddddd', 'Riccati Equations | Differential Equations']]));
      return new Response(feed('Someone', []));
    }
    if (u.hostname === 'www.googleapis.com') {
      const p = u.pathname.replace('/youtube/v3/', '');
      if (p === 'playlists' && u.searchParams.get('channelId') === LEONARD) {
        return Response.json({ items: [{ id: 'PLdiff', snippet: { title: 'Differential Equations' } }, { id: 'PLstat', snippet: { title: 'Statistics' } }] });
      }
      if (p === 'playlistItems' && u.searchParams.get('playlistId') === 'PLdiff') {
        return Response.json({ items: [
          { snippet: { title: 'Exact Equations' }, contentDetails: { videoId: 'eeeeeeeeeee', videoPublishedAt: '2020-01-01T00:00:00Z' } },
          { snippet: { title: 'Inverse Laplace Transforms' }, contentDetails: { videoId: 'fffffffffff' } },
        ] });
      }
      if (p === 'videos') return Response.json({ items: [{ id: 'eeeeeeeeeee', contentDetails: { duration: 'PT1H2M' } }] });
      if (p === 'search') return Response.json({ items: [{ snippet: { channelId: 'UCxxxxxxxxxxxxxxxxxxxxxx', channelTitle: 'A New Teacher' } }] });
      return Response.json({ items: [] });
    }
    return new Response('not found', { status: 404 });
  }));
  return { urls };
}

let app: AtlasApp;
let courseId: string;

beforeEach(() => {
  const clock: Clock = { now: () => START, timeZone: () => 'UTC', today: () => calendarDate('2026-10-03') };
  const opened = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock, registry: new ProviderRegistry(0) });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;
  courseId = crypto.randomUUID();
  app.store.db.run(
    `INSERT INTO course (id, code, title, ects, archived, priority_weight, grading_json, created_at, updated_at, version)
     VALUES (?, 'MAT 2071', 'DİFERANSİYEL DENKLEMLER I', 6, 0, 1, '{}', ?, ?, 1)`,
    [courseId, START, START],
  );
  WEEKS.forEach((title, i) => {
    app.store.db.run(
      `INSERT INTO syllabus_topic (id, course_id, week_no, ord, title, created_at, updated_at, version) VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
      [crypto.randomUUID(), courseId, i + 1, i + 1, title, START, START],
    );
  });
  delete process.env.YOUTUBE_API_KEY;
});

afterEach(() => {
  app?.close();
  vi.unstubAllGlobals();
  delete process.env.YOUTUBE_API_KEY;
});

const course = () => lessonsView(app).courses.find((c) => c.courseId === courseId)!;
const topicTitled = (word: string) => course().topics.find((t) => t.title.toLowerCase().includes(word))!;

describe('a favourite teacher', () => {
  it('is added by @handle, read at once, and comes first in the course it teaches', async () => {
    stub();
    await syncLessons(app, { force: true });
    const added = await addFavouriteTeacher(app, { ref: 'https://www.youtube.com/@ProfessorLeonard' });
    expect(added.ok).toBe(true);

    const view = lessonsView(app);
    expect(view.favourites.map((f) => f.name)).toEqual(['Professor Leonard']);
    const bernoulli = topicTitled('integrating');
    expect(bernoulli.teachers[0]?.channel).toBe('Professor Leonard');
    expect(bernoulli.teachers[0]?.favourite).toBe(true);
    // One per teacher: the second is someone else's, kept for when the first does not land.
    expect(bernoulli.teachers[1]?.channel).toBe('Dr. Trefor Bazett');
    // A statistics video is not a Differential Equations lesson.
    expect(course().topics.flatMap((t) => t.teachers.flatMap((g) => g.videos)).some((v) => v.videoId === 'bbbbbbbbbbb')).toBe(false);
  });

  it('counts how much of the course each teacher covers, and suggests who fills the gaps', async () => {
    stub();
    await syncLessons(app, { force: true });
    await addFavouriteTeacher(app, { ref: LEONARD });
    const c = course();
    expect(c.coverage[0]).toMatchObject({ name: 'Professor Leonard', favourite: true, covered: 1, total: 5 });
    const suggestion = c.suggestions.find((s) => s.name === 'Dr. Trefor Bazett');
    expect(suggestion?.fills.some((f) => f.toLowerCase().includes('riccati'))).toBe(true);
  });

  it('refuses a channel that is not on YouTube', async () => {
    stub();
    const result = await addFavouriteTeacher(app, { ref: 'https://evil.example/@ProfessorLeonard' });
    expect(result.ok).toBe(false);
  });
});

describe('the student deciding', () => {
  it('records one tap per video and topic, and a rejected teacher leaves every list', async () => {
    stub();
    await syncLessons(app, { force: true });
    const topic = topicTitled('integrating');
    const first = topic.teachers[0]!.videos[0]!;
    expect(recordLessonVerdict(app, { videoId: first.videoId, topicId: topic.topicId, courseId, verdict: 'not' }).ok).toBe(true);
    expect(recordLessonVerdict(app, { videoId: first.videoId, topicId: topic.topicId, courseId, verdict: 'partly' }).ok).toBe(true);
    expect(topicTitled('integrating').teachers[0]?.videos[0]?.verdict).toBe('partly');

    const rejected = setTeacherState(app, { channelId: BAZETT, state: 'rejected', reason: 'too_slow' });
    expect(rejected.ok).toBe(true);
    expect(course().topics.flatMap((t) => t.teachers.flatMap((g) => g.videos)).some((v) => v.channelId === BAZETT)).toBe(false);
    expect(lessonsView(app).rejected).toEqual([{ channelId: BAZETT, name: 'Dr. Trefor Bazett', reason: 'too_slow' }]);
  });

  it('refuses a verdict on a video it does not know', () => {
    expect(recordLessonVerdict(app, { videoId: 'zzzzzzzzzzz', verdict: 'got_it' }).ok).toBe(false);
  });
});

describe('with the YouTube key', () => {
  it('reads the course playlists and lengths, and asks for nothing about the student', async () => {
    process.env.YOUTUBE_API_KEY = KEY;
    const { urls } = stub();
    await addFavouriteTeacher(app, { ref: LEONARD });

    const exact = topicTitled('first-order differential').teachers[0]?.videos[0];
    expect(exact).toMatchObject({ videoId: 'eeeeeeeeeee', channel: 'Professor Leonard', minutes: 62 });
    expect(topicTitled('inverse laplace').teachers[0]?.videos[0]?.videoId).toBe('fffffffffff');

    const api = urls.filter((u) => u.includes('googleapis.com'));
    expect(api.length).toBeGreaterThan(0);
    // The statistics playlist was not read: it is not one of the student's courses.
    expect(api.some((u) => u.includes('PLstat'))).toBe(false);
    // The key goes to Google's API host and nowhere else.
    expect(urls.filter((u) => u.includes(KEY)).every((u) => new URL(u).hostname === 'www.googleapis.com')).toBe(true);
    // No request names a syllabus topic.
    expect(api.some((u) => /bernoulli|riccati|laplace/i.test(decodeURIComponent(u)))).toBe(false);
  });

  it('looks for new teachers by the course name only, and never says the key back', async () => {
    const none = await findMoreTeachers(app, { courseId });
    expect(none.ok).toBe(false);
    if (!none.ok) expect(none.error.message).not.toContain('AIza');

    process.env.YOUTUBE_API_KEY = KEY;
    const { urls } = stub();
    const found = await findMoreTeachers(app, { courseId });
    expect(found.ok).toBe(true);
    const search = urls.find((u) => u.includes('/search?'))!;
    expect(new URL(search).searchParams.get('q')).toBe('differential equations full course lectures');
    expect(JSON.stringify(lessonsView(app))).not.toContain(KEY);
  });
});

describe('setting a teacher aside, narrowly', () => {
  it('for one topic only — the teacher stays everywhere else', async () => {
    stub();
    await syncLessons(app, { force: true });
    const bernoulli = topicTitled('integrating');
    expect(bernoulli.teachers.some((t) => t.channelId === BAZETT)).toBe(true);

    const aside = setTeacherState(app, { channelId: BAZETT, state: 'rejected', scope: 'topic', topicId: bernoulli.topicId, reason: 'too_fast' });
    expect(aside.ok).toBe(true);
    expect(topicTitled('integrating').teachers.some((t) => t.channelId === BAZETT)).toBe(false);
    // Still the teacher for Riccati, and not turned down anywhere.
    expect(topicTitled('riccati').teachers[0]?.channelId).toBe(BAZETT);
    expect(lessonsView(app).rejected).toEqual([]);
    expect(course().setAside).toMatchObject([{ channelId: BAZETT, topicId: bernoulli.topicId, reason: 'too_fast' }]);

    // And brought back.
    setTeacherState(app, { channelId: BAZETT, state: 'known', scope: 'topic', topicId: bernoulli.topicId });
    expect(topicTitled('integrating').teachers.some((t) => t.channelId === BAZETT)).toBe(true);
  });

  it('for one course — no longer suggested there', async () => {
    stub();
    await syncLessons(app, { force: true });
    await addFavouriteTeacher(app, { ref: LEONARD });
    expect(course().suggestions.some((s) => s.channelId === BAZETT)).toBe(true);
    setTeacherState(app, { channelId: BAZETT, state: 'rejected', scope: 'course', courseId, reason: 'not_my_style' });
    expect(course().suggestions.some((s) => s.channelId === BAZETT)).toBe(false);
    expect(course().topics.flatMap((t) => t.teachers).some((t) => t.channelId === BAZETT)).toBe(false);
  });

  it('a course can be taken out of Lessons and brought back', () => {
    expect(setLessonCourseHidden(app, { courseId, hidden: true }).ok).toBe(true);
    expect(lessonsView(app).courses.some((c) => c.courseId === courseId)).toBe(false);
    expect(lessonsView(app).hiddenCourses.map((c) => c.courseId)).toEqual([courseId]);
    setLessonCourseHidden(app, { courseId, hidden: false });
    expect(lessonsView(app).courses.some((c) => c.courseId === courseId)).toBe(true);
  });
});
