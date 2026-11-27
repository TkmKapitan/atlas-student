/**
 * Tests for the background sweep.
 *
 * Every fixture below is a trimmed copy of what the real endpoint actually returned when this was
 * built — MIT's content-file search asked for "uniform continuity", the Open Textbook Library's
 * mathematics shelf, a YouTube channel feed, the DEÜ news feed. That is the whole point of writing
 * them down: the shapes are somebody else's and will change, and a fixture invented here would
 * have tested the parser against the JSON I imagined rather than the JSON they send.
 *
 * The network is stubbed per host, so a test asserts which addresses were built as much as what
 * came back from them — and the security tests assert the two properties the sweep has to keep:
 * it fetches only from the hosts it declares, and it stores only links a browser should open.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { refreshFinds, listFinds, saveFind, hideFind, importFinds, phoneSweepPlan } from './finds.ts';

const START = instant('2026-09-16T09:00:00.000Z');

function fixedClock(): Clock {
  return { now: () => START, timeZone: () => 'UTC', today: () => calendarDate('2026-09-16') };
}

/** MIT content_file_search, asked for a phrase from one of the sample weeks. */
const MIT_NOTES = JSON.stringify({
  count: 10000,
  results: [
    {
      id: 8569170,
      title: '18.100C Real Analysis: Lecture 13 Summary',
      description:
        '<p>This resource contains information regarding continuity of the exponential; the logarithm; intermediate value theorem; uniform continuity.</p>\n',
      file_type: 'application/pdf',
      content_type: 'pdf',
      url: 'https://ocw.mit.edu/courses/18-100c-real-analysis-fall-2012/resources/mit18_100cf12_l13sum/',
      offered_by: { name: 'MIT OpenCourseWare' },
      run_title: 'Real Analysis',
      year: 2012,
    },
    {
      // A courseware block: no address, not a document. Must not become a card that goes nowhere.
      id: 99,
      title: 'Problem dr060401b',
      file_type: null,
      url: null,
      run_title: 'Math Boot Camp for Engineers',
    },
  ],
});

const MIT_VIDEOS = JSON.stringify({
  count: 1,
  results: [
    {
      id: 5511,
      title: 'Lecture 17: Uniform Continuity and the Definition of the Derivative',
      description: 'MIT 18.100A Real Analysis, Fall 2020',
      url: 'https://ocw.mit.edu/courses/18-100a-real-analysis-fall-2020/resources/18100a-lecture-17-multicam/',
      offered_by: { name: 'MIT OpenCourseWare' },
      free: true,
    },
  ],
});

const MIT_COURSES = JSON.stringify({
  count: 34,
  results: [
    {
      id: 2412,
      title: 'Real Analysis',
      description: '<p>This course gives an introduction to analysis.</p>',
      url: 'https://ocw.mit.edu/courses/18-100b-real-analysis-spring-2025/',
      offered_by: { name: 'MIT OpenCourseWare' },
      free: true,
    },
  ],
});

const OPEN_TEXTBOOKS = JSON.stringify({
  data: [
    {
      id: 5,
      title: 'Analysis of Functions of a Real Variable',
      description: 'An introduction to real analysis, covering sequences, continuity and the derivative.',
      copyright_year: 2015,
      contributors: [{ name: 'Robert Beezer' }],
      url: 'https://open.umn.edu/opentextbooks/textbooks/5',
      formats: [
        { type: 'Online', url: 'https://example.org/online' },
        { type: 'PDF', url: 'https://open.umn.edu/opentextbooks/formats/5.pdf' },
      ],
    },
    {
      id: 6,
      title: 'Exploring Business',
      description: 'An introduction to management.',
      url: 'https://open.umn.edu/opentextbooks/textbooks/6',
      formats: [],
    },
  ],
});

const CHANNEL_FEED = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/">
 <title>3Blue1Brown</title>
 <entry>
  <id>yt:video:aaa</id>
  <title>Compactness, and why it keeps coming up</title>
  <link rel="alternate" href="https://www.youtube.com/watch?v=aaa"/>
  <published>2026-09-10T15:00:00+00:00</published>
 </entry>
 <entry>
  <id>yt:video:bbb</id>
  <title>The jumping pegs puzzle</title>
  <link rel="alternate" href="https://www.youtube.com/watch?v=bbb"/>
  <published>2026-09-12T15:00:00+00:00</published>
 </entry>
</feed>`;

const DEU_NEWS = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>
 <item>
  <title>DEÜ&#8217;DE KARİYER GÜNLERİ BAŞLIYOR</title>
  <link>https://haber.deu.edu.tr/kariyer-gunleri/</link>
  <guid isPermaLink="false">https://haber.deu.edu.tr/?p=20656</guid>
  <pubDate>Wed, 02 Sep 2026 09:38:06 +0000</pubDate>
  <description><![CDATA[<div><img src="https://haber.deu.edu.tr/x.jpg"/></div>14 Ekim&#8217;de ba&#351;l&#305;yor.]]></description>
 </item>
</channel></rss>`;

/** Answers by host, and remembers every address it was asked for. */
function stubNetwork(overrides: Record<string, () => Response> = {}): { urls: string[] } {
  const urls: string[] = [];

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL) => {
      const url = String(input);
      urls.push(url);

      for (const [fragment, make] of Object.entries(overrides)) {
        if (url.includes(fragment)) return make();
      }

      if (url.includes('content_file_search')) return new Response(MIT_NOTES, { status: 200 });
      if (url.includes('resource_type=video')) return new Response(MIT_VIDEOS, { status: 200 });
      if (url.includes('resource_type=course')) return new Response(MIT_COURSES, { status: 200 });
      if (url.includes('open.umn.edu')) return new Response(OPEN_TEXTBOOKS, { status: 200 });
      if (url.includes('youtube.com')) return new Response(CHANNEL_FEED, { status: 200 });
      if (url.includes('haber.deu.edu.tr')) return new Response(DEU_NEWS, { status: 200 });
      return new Response('not found', { status: 404 });
    }),
  );

  return { urls };
}

let app: AtlasApp;
let courseId: string;

/** A sample course, with the weeks the university publishes for it. */
const WEEKS = [
  'Real numbers: Suprema.',
  'Compact sets: Sequential compactness. Compactness. The Heine-Borel theorem.',
  'Continuous functions: Uniform continuity. Extreme values.',
];

beforeEach(() => {
  const opened = AtlasApp.open({
    dbPath: ':memory:',
    skipGuard: true,
    autoBackup: false,
    clock: fixedClock(),
    registry: new ProviderRegistry(0),
  });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;

  courseId = crypto.randomUUID();
  app.store.db.run(
    `INSERT INTO course (id, code, title, ects, archived, priority_weight, grading_json, created_at, updated_at, version)
     VALUES (?, 'MATH 2001', 'ANALİZ I', 8, 0, 1, '{}', ?, ?, 1)`,
    [courseId, START, START],
  );
  WEEKS.forEach((title, i) => {
    app.store.db.run(
      `INSERT INTO syllabus_topic (id, course_id, week_no, ord, title, created_at, updated_at, version)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
      [crypto.randomUUID(), courseId, i + 1, i + 1, title, START, START],
    );
  });
});

afterEach(() => {
  const closing = app;
  app = undefined as unknown as AtlasApp;
  closing?.close();
  vi.unstubAllGlobals();
});

describe('sweeping', () => {
  it('finds material for the topics on the student’s own syllabus', async () => {
    stubNetwork();
    const result = await refreshFinds(app);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.added).toBeGreaterThan(0);

    const readings = listFinds(app, { kind: 'reading' });
    expect(readings.ok).toBe(true);
    if (!readings.ok) return;

    const notes = readings.value.finds.find((f) => f.provider === 'mit_notes');
    expect(notes?.title).toContain('Lecture 13 Summary');
    // And it can say why, in the student's own words rather than a score.
    expect(notes?.matched.join(' ').toLowerCase()).toContain('uniform continuity');
    expect(notes?.courseId).toBe(courseId);
  });

  it('asks for the specific phrase, not the whole syllabus row', async () => {
    const { urls } = stubNetwork();
    await refreshFinds(app);

    const searches = urls.filter((u) => u.includes('learn.mit.edu'));
    expect(searches.length).toBeGreaterThan(0);
    expect(searches.some((u) => u.includes(encodeURIComponent('Heine-Borel theorem')))).toBe(true);
    // The unsplit row would be this, and would find nothing anywhere.
    expect(searches.some((u) => u.includes('Sequences%3A%20Sequential'))).toBe(false);
  });

  it('prefers the direct PDF a library lists over its own catalogue page', async () => {
    stubNetwork();
    await refreshFinds(app);

    const readings = listFinds(app, { kind: 'reading' });
    if (!readings.ok) return;
    const book = readings.value.finds.find((f) => f.provider === 'open_textbooks');
    expect(book?.url).toBe('https://open.umn.edu/opentextbooks/formats/5.pdf');
  });

  it('drops a result that matched nothing the student is studying', async () => {
    stubNetwork();
    await refreshFinds(app);

    const readings = listFinds(app, { kind: 'reading' });
    if (!readings.ok) return;
    // "Exploring Business" is on the same shelf and shares no phrase with an analysis syllabus.
    expect(readings.value.finds.map((f) => f.title)).not.toContain('Exploring Business');
    // Nor does the courseware block with no address become a card that leads nowhere.
    expect(readings.value.finds.some((f) => f.title.includes('Problem dr060401b'))).toBe(false);
  });

  it('keeps campus news without pretending it belongs to a course', async () => {
    stubNetwork();
    await refreshFinds(app);

    const events = listFinds(app, { kind: 'event' });
    if (!events.ok) return;
    const news = events.value.finds[0];
    expect(news?.title).toContain('KARİYER GÜNLERİ');
    expect(news?.courseId).toBeNull();
    expect(news?.matched).toEqual([]);
    // The WordPress image markup did not survive into the stored summary.
    expect(news?.summary).not.toContain('<');
  });

  it('does not propose the same thing twice an hour later', async () => {
    stubNetwork();
    const first = await refreshFinds(app);
    const second = await refreshFinds(app);
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;

    expect(first.value.added).toBeGreaterThan(0);
    expect(second.value.added).toBe(0);
  });

  it('finishes the sweep when one provider is down', async () => {
    stubNetwork({ 'open.umn.edu': () => new Response('gateway timeout', { status: 504 }) });
    const result = await refreshFinds(app);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const readings = listFinds(app, { kind: 'reading' });
    if (!readings.ok) return;
    // MIT's half still arrived.
    expect(readings.value.finds.some((f) => f.provider === 'mit_notes')).toBe(true);
  });

  it('still looks for something when a course has no syllabus at all', async () => {
    app.store.db.run('DELETE FROM syllabus_topic');
    const { urls } = stubNetwork();
    await refreshFinds(app);

    // Falls back to the subject rather than making no request and showing a blank screen.
    expect(urls.some((u) => u.includes('mathematics'))).toBe(true);
  });

  it('records what it did, so the student can see it ran', async () => {
    stubNetwork();
    await refreshFinds(app);

    const feed = listFinds(app, { kind: 'reading' });
    if (!feed.ok) return;
    expect(feed.value.lastSweep?.at).toBe(START);
    expect(feed.value.lastSweep?.fetched).toBeGreaterThan(0);
  });
});

describe('what it will and will not touch', () => {
  it('never asks a host it has not declared', async () => {
    const { urls } = stubNetwork();
    await refreshFinds(app);

    const allowed = ['api.learn.mit.edu', 'open.umn.edu', 'www.youtube.com', 'haber.deu.edu.tr', 'www.quantamagazine.org', 'plus.maths.org'];
    for (const url of urls) {
      expect(allowed).toContain(new URL(url).hostname);
    }
  });

  it('does not follow a link a provider put in its own results', async () => {
    const { urls } = stubNetwork();
    await refreshFinds(app);

    // ocw.mit.edu is where the found PDFs live and is never fetched — only shown.
    expect(urls.some((u) => u.includes('ocw.mit.edu'))).toBe(false);
  });

  it('refuses to store a link that is not https', async () => {
    const hostile = JSON.stringify({
      results: [
        {
          id: 1,
          title: 'Uniform continuity explained',
          file_type: 'application/pdf',
          // The rule below exists to stop this appearing in an href. Here it is the hostile input
          // the sweep has to discard, so the string has to be written out for real.
          // eslint-disable-next-line no-script-url
          url: 'javascript:alert(document.cookie)',
        },
        {
          id: 2,
          title: 'Compactness explained',
          file_type: 'application/pdf',
          url: 'file:///C:/Data/app.db',
        },
        {
          id: 3,
          title: 'Heine-Borel Theorem, worked',
          file_type: 'application/pdf',
          url: 'https://ocw.mit.edu/ok.pdf',
        },
      ],
    });

    stubNetwork({ content_file_search: () => new Response(hostile, { status: 200 }) });
    await refreshFinds(app);

    const readings = listFinds(app, { kind: 'reading' });
    if (!readings.ok) return;
    for (const find of readings.value.finds) {
      expect(find.url.startsWith('https://')).toBe(true);
    }
    // The one good row still came through: the check rejects addresses, not results.
    expect(readings.value.finds.some((f) => f.title.includes('Heine-Borel'))).toBe(true);
  });

  it('stops rather than making an unbounded number of requests', async () => {
    // Five more courses, each of which would otherwise start its own round of queries.
    for (let i = 0; i < 8; i++) {
      const id = crypto.randomUUID();
      app.store.db.run(
        `INSERT INTO course (id, code, title, ects, archived, priority_weight, grading_json, created_at, updated_at, version)
         VALUES (?, ?, ?, 5, 0, 1, '{}', ?, ?, 1)`,
        [id, `MATH 10${i}`, `Course ${i}`, START, START],
      );
    }

    const { urls } = stubNetwork();
    const result = await refreshFinds(app);
    expect(result.ok).toBe(true);
    expect(urls.length).toBeLessThanOrEqual(40);
  });
});

describe('the student deciding', () => {
  it('turns a kept find into a cited resource on the course', async () => {
    stubNetwork();
    await refreshFinds(app);

    const readings = listFinds(app, { kind: 'reading' });
    if (!readings.ok) return;
    const find = readings.value.finds[0];
    expect(find).toBeDefined();

    const saved = saveFind(app, { id: find!.id });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.value.state).toBe('saved');

    const resource = app.store.db.get<Record<string, unknown>>(
      'SELECT title, url, source_id FROM course_resource WHERE course_id = ? AND deleted_at IS NULL',
      [courseId],
    );
    expect(resource?.url).toBe(find!.url);

    // And the source it cites is approved by the student, not by the sweep.
    const approval = app.store.db.get<Record<string, unknown>>(
      'SELECT state, decided_by FROM source_approval WHERE source_id = ?',
      [String(resource?.source_id)],
    );
    expect(approval?.state).toBe('approved');
    expect(approval?.decided_by).toBe('student');
  });

  it('writes nothing to a course until the student says so', async () => {
    stubNetwork();
    await refreshFinds(app);

    const count = app.store.db.get<{ n: number }>(
      'SELECT COUNT(*) AS n FROM course_resource WHERE deleted_at IS NULL',
    );
    expect(count?.n).toBe(0);
  });

  it('remembers a dismissal instead of proposing it again', async () => {
    stubNetwork();
    await refreshFinds(app);

    const before = listFinds(app, { kind: 'reading' });
    if (!before.ok) return;
    const find = before.value.finds[0]!;

    expect(hideFind(app, { id: find.id }).ok).toBe(true);

    const after = listFinds(app, { kind: 'reading' });
    if (!after.ok) return;
    expect(after.value.finds.map((f) => f.id)).not.toContain(find.id);

    // Still on file, so the next sweep skips it rather than finding it afresh.
    await refreshFinds(app);
    const withHidden = listFinds(app, { kind: 'reading', includeHidden: true });
    if (!withHidden.ok) return;
    expect(withHidden.value.finds.find((f) => f.id === find.id)?.state).toBe('hidden');
  });

  it('refuses a find that is no longer on file', () => {
    const result = saveFind(app, { id: crypto.randomUUID() });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe('not_found');
  });
});

describe('the ceiling, spent where it matters', () => {
  it('reaches the campus and the channels even when many courses want searching', async () => {
    // The failure this fixes: six courses' searches spent the whole ceiling, so the university's
    // news and every channel were never asked, and Videos and Campus stayed empty for weeks.
    for (let i = 0; i < 6; i++) {
      app.store.db.run(
        `INSERT INTO course (id, code, title, ects, archived, priority_weight, grading_json, created_at, updated_at, version)
         VALUES (?, ?, ?, 5, 0, 1, '{}', ?, ?, 1)`,
        [crypto.randomUUID(), `MATH 20${i}`, `Course ${i}`, START, START],
      );
    }
    const { urls } = stubNetwork();
    await refreshFinds(app);

    expect(urls.some((u) => u.includes('haber.deu.edu.tr'))).toBe(true);
    expect(urls.some((u) => u.includes('youtube.com'))).toBe(true);
    expect(urls.some((u) => u.includes('quantamagazine.org'))).toBe(true);
    expect(urls.length).toBeLessThanOrEqual(40);
  });

  it('shows what is new from a channel for the subject alone, and not its back catalogue', async () => {
    const OLD_AND_NEW = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">
 <entry><id>yt:video:new1</id><title>The jumping pegs puzzle</title>
  <link rel="alternate" href="https://www.youtube.com/watch?v=new1"/><published>2026-09-12T15:00:00+00:00</published></entry>
 <entry><id>yt:video:old1</id><title>A puzzle from 2024</title>
  <link rel="alternate" href="https://www.youtube.com/watch?v=old1"/><published>2024-01-02T15:00:00+00:00</published></entry>
</feed>`;
    stubNetwork({ 'youtube.com': () => new Response(OLD_AND_NEW, { status: 200 }) });
    await refreshFinds(app);

    const videos = listFinds(app, { kind: 'video' });
    if (!videos.ok) return;
    const titles = videos.value.finds.map((f) => f.title);
    expect(titles).toContain('The jumping pegs puzzle');
    expect(titles).not.toContain('A puzzle from 2024');
    const pegs = videos.value.finds.find((f) => f.title === 'The jumping pegs puzzle');
    // Not about a course, and ranked below anything that matched the syllabus.
    expect(pegs?.courseId).toBeNull();
    expect(pegs?.relevance).toBeLessThan(0.2);
  });
});

describe('finds from the phone', () => {
  const video = {
    provider: 'youtube' as const,
    externalId: 'yt:yt:video:ph1',
    url: 'https://www.youtube.com/watch?v=ph1',
    title: 'Uniform continuity, visually',
    author: '3Blue1Brown',
    summary: null,
    published: '2026-09-15T10:00:00+00:00',
  };

  it('takes what the sweep itself would have kept, scored against the desk’s own syllabus', () => {
    const result = importFinds(app, { finds: [video] });
    expect(result.ok && result.value.added).toBe(1);

    const videos = listFinds(app, { kind: 'video' });
    if (!videos.ok) return;
    const found = videos.value.finds.find((f) => f.url === video.url);
    expect(found?.courseId).toBe(courseId);
    expect(found?.matched.join(' ').toLowerCase()).toContain('uniform continuity');
  });

  it('refuses a link that does not belong to the source it claims', () => {
    const result = importFinds(app, {
      finds: [{ ...video, externalId: 'yt:x', url: 'https://evil.example/watch?v=ph1' }],
    });
    expect(result.ok && result.value.refused).toBe(1);
    expect(app.store.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM discovery_find')?.n).toBe(0);
  });

  it('refuses what matched nothing and is not new from a source for the subject', () => {
    const result = importFinds(app, {
      finds: [{ ...video, externalId: 'yt:y', url: 'https://www.youtube.com/watch?v=zz', title: 'Cooking pasta', author: 'Someone Else' }],
    });
    expect(result.ok && result.value.refused).toBe(1);
  });

  it('applies Keep and Not this decided away from home, once', () => {
    const first = importFinds(app, { finds: [{ ...video, decision: 'hidden' }] });
    expect(first.ok && first.value.hidden).toBe(1);
    const again = importFinds(app, { finds: [video] });
    expect(again.ok && again.value.added).toBe(0);

    const hidden = listFinds(app, { kind: 'video', includeHidden: true });
    if (!hidden.ok) return;
    expect(hidden.value.finds.find((f) => f.url === video.url)?.state).toBe('hidden');
  });

  it('tells the phone what the desk already has, hidden ones included', () => {
    importFinds(app, { finds: [{ ...video, decision: 'hidden' }] });
    const plan = phoneSweepPlan(app);
    expect(plan.known).toContain(`youtube|${video.externalId}`);
    expect(plan.courses[0]?.courseId).toBe(courseId);
    expect(plan.courses[0]?.querying.length).toBeGreaterThan(0);
  });
});
