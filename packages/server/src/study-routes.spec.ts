/**
 * The study flow, over real HTTP.
 *
 * The service tests already prove the logic. What this proves is the thing the student actually
 * uses: a real PDF uploaded through the real upload endpoint, a session opened over HTTP that
 * lands on the right pages of it, a check answered and handed in through the API, and the file
 * itself served back to the reader that has to draw it. Every one of those is a seam where the
 * pieces can be individually correct and still not meet.
 *
 * The traversal test at the end is here rather than in the security spec because the route it
 * guards was added with this flow: serving files off disk by a name taken from a URL is the
 * oldest way to hand out somebody's private keys, and the guard needs a test that would notice
 * if it were ever loosened.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { isErr } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { makePdf } from '@atlas/ingestion';
import { systemContext } from '@atlas/store';
import { ensureProfile, createInstitution, createTerm, createCourse, addTopic } from '@atlas/services';
import { createServer, type RunningServer } from './index.ts';

const PORT = 47_318;

let running: RunningServer;
let base: string;
let token: string;
let courseId: string;
let nodeId: string;

/**
 * A book with a real chapter in it, so the locator has something honest to find.
 *
 * Written as short lines because that is how a page comes back from extraction: one line per
 * rendered line, so a paragraph arrives as a column of them. A fixture written as one long string
 * would be testing the locator against input it never actually receives — and the first version of
 * this test, which did exactly that, hid a rule that would have called every page of every real
 * textbook an index.
 */
const PAGES = [
  ['Contents', '1 Limits .... 12', '2 Derivatives .... 84', '3 Integrals .... 260', '4 Series .... 512'].join('\n'),
  [
    'Limits and Continuity',
    'A limit describes the value a function approaches as its input approaches some',
    'point. It is the idea every later chapter in this book is built out of, and the',
    'definition in the next section is what makes it precise enough to prove with.',
  ].join('\n'),
  [
    'Integrals',
    'The integral of a function measures accumulated change, and it is defined as a',
    'limit of Riemann sums: partition the interval, multiply each width by a sample',
    'value, add the pieces together, and then refine the partition. This chapter builds',
    'the definite integral from that definition and shows why differentiation undoes it.',
  ].join('\n'),
  [
    'Properties of the integral follow from the sums that define it. Linearity comes',
    'first: the integral of a sum is the sum of the integrals, and a constant factor',
    'moves outside. Additivity over intervals lets a region be cut in two and the two',
    'pieces added together, which is the tool behind most of the estimates below.',
  ].join('\n'),
];

const api = (path: string, init: RequestInit = {}) =>
  fetch(`${base}${path}`, {
    ...init,
    headers: {
      ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(init.method && init.method !== 'GET' ? { 'x-atlas-token': token } : {}),
      ...(init.headers ?? {}),
    },
  });

const post = (path: string, body?: unknown) =>
  api(path, { method: 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

beforeAll(async () => {
  const started = await createServer({
    port: PORT,
    dbPath: ':memory:',
    skipGuard: true,
    autoBackup: false,
    // No provider. The check below is marked by rule, which is what a student without a local
    // model gets, and it must work.
    registry: new ProviderRegistry(0),
  });
  if (!started.ok) throw new Error(started.error.message);
  running = started.value;
  base = running.url;
  token = running.token;

  const app = running.app;
  ensureProfile(app, {
    displayName: 'Test Student',
    timeZone: 'UTC',
    dailyCapacityMin: 240,
    prepMinutes: 45,
    bufferMinutes: 10,
  });
  const institution = createInstitution(app, { name: 'Test University' });
  if (isErr(institution)) throw new Error(institution.error.message);
  const term = createTerm(app, institution.value, {
    name: 'Fall 2026',
    kind: 'fall',
    startsOn: '2026-09-21' as never,
    endsOn: '2027-01-15' as never,
    week1StartsOn: '2026-09-21' as never,
  });
  if (isErr(term)) throw new Error(term.error.message);
  const course = createCourse(app, term.value, { title: 'Calculus I', code: 'MAT 1001', priorityWeight: 1 });
  if (isErr(course)) throw new Error(course.error.message);
  courseId = course.value;

  const topic = addTopic(app, courseId, { title: 'Integrals', weekNo: 5 });
  if (isErr(topic)) throw new Error(topic.error.message);
  nodeId = topic.value.nodeId;

  // One question in the bank, so the check has something to ask without a model to write it.
  const question = app.store.repo('question').insert(systemContext(app.now), {
    course_id: courseId,
    node_id: nodeId,
    kind: 'open',
    level: 'foundational',
    prompt: 'In your own words, what does the definite integral of a function measure?',
    answer_key: 'accumulated change',
    expected_steps_json: JSON.stringify(['name the quantity', 'say what the limit is over']),
    est_minutes: 4,
    generated_by: 'test',
    content_hash: 'hash-integrals-1',
    retired: 0,
  } as never);
  if (isErr(question)) throw new Error(question.error.message);
}, 30_000);

afterAll(async () => {
  await running.close();
});

let documentId = '';
let sessionId = '';

describe('a study session, end to end', () => {
  it('takes a real PDF through the real upload endpoint', async () => {
    const form = new FormData();
    form.append('courseId', courseId);
    // Extraction off: this test is about reading the book, not about proposing facts from it.
    form.append('extract', 'false');
    // Copied into a plain ArrayBuffer: `Blob` will not accept a view whose buffer might be shared,
    // and the fixture's return type does not promise that it is not.
    const pdf = makePdf(PAGES, 'Example Calculus');
    const buffer = new ArrayBuffer(pdf.byteLength);
    new Uint8Array(buffer).set(pdf);
    form.append('file', new Blob([buffer], { type: 'application/pdf' }), 'calculus.pdf');

    const response = await fetch(`${base}/api/documents`, {
      method: 'POST',
      headers: { 'x-atlas-token': token },
      body: form,
    });
    expect(response.status).toBe(200);

    const listed = (await (await api('/api/documents')).json()) as { id: string; pageCount: number | null }[];
    expect(listed).toHaveLength(1);
    documentId = listed[0]!.id;
    expect(listed[0]!.pageCount).toBe(PAGES.length);
  }, 30_000);

  it('opens the session on the chapter, and says why', async () => {
    const response = await post('/api/study/start', { nodeId });
    expect(response.status).toBe(200);

    const session = (await response.json()) as {
      id: string;
      state: string;
      reading: { documentId: string; firstPage: number; why: string } | null;
    };
    sessionId = session.id;

    expect(session.state).toBe('reading');
    expect(session.reading?.documentId).toBe(documentId);
    // Page 3 of the fixture is the chapter opening; page 1 is the contents.
    expect(session.reading?.firstPage).toBe(3);
    expect(session.reading?.why).toContain('heading');
  });

  it('serves the file back to the reader that has to draw it', async () => {
    const response = await api(`/api/documents/${documentId}/file`);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('pdf');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');

    const bytes = new Uint8Array(await response.arrayBuffer());
    // A real PDF, byte for byte, and not an error page with a 200 on it.
    expect(String.fromCharCode(...bytes.slice(0, 5))).toBe('%PDF-');
  });

  it('counts the pages that were actually turned', async () => {
    expect((await post(`/api/study/${sessionId}/page`, { pageNo: 3, ms: 120_000 })).status).toBe(200);

    const session = (await (await api(`/api/study/${sessionId}`)).json()) as { minutesRead: number };
    expect(session.minutesRead).toBeCloseTo(2, 1);
  });

  it('asks, takes an answer, and marks it into real evidence', async () => {
    const begun = await post(`/api/study/${sessionId}/check`, { count: 1 });
    expect(begun.status).toBe(200);

    const checking = (await begun.json()) as { state: string; checks: { ord: number; answerKey: string | null }[] };
    expect(checking.state).toBe('checking');
    expect(checking.checks).toHaveLength(1);
    // The key stays hidden while the question is open.
    expect(checking.checks[0]?.answerKey).toBeNull();

    expect(
      (await post(`/api/study/${sessionId}/answer`, {
        ord: 1,
        responseText: 'Accumulated change',
        selfConfidence: 0.7,
      })).status,
    ).toBe(200);

    const submitted = await post(`/api/study/${sessionId}/submit`);
    expect(submitted.status).toBe(200);

    const marked = (await submitted.json()) as {
      session: { state: string; score: number | null; verdict: string | null; checks: { answerKey: string | null }[] };
      evidence: { score: number }[];
      masteryAfter: number;
    };

    expect(marked.session.state).toBe('done');
    expect(marked.session.score).toBe(1);
    expect(marked.evidence).toHaveLength(1);
    expect(marked.masteryAfter).toBeGreaterThan(0);
    // And now the key is shown, because the check is over.
    expect(marked.session.checks[0]?.answerKey).toBe('accumulated change');
  });

  it('leaves the evidence where the rest of the system reads it', async () => {
    const mastery = (await (await api(`/api/topics/${nodeId}/mastery`)).json()) as { evidenceCount: number };
    expect(mastery.evidenceCount).toBe(1);
  });
});

describe('the pdf.js asset route', () => {
  it('serves a font pdf.js asks for by name', async () => {
    const response = await api('/api/pdf-assets/standard_fonts/FoxitSans.pfb');
    // Either the file is there or the package layout changed; a 500 or a directory listing is
    // the failure this is watching for.
    expect([200, 404]).toContain(response.status);
  });

  it('refuses anything that is not a plain file name', async () => {
    for (const path of [
      '/api/pdf-assets/standard_fonts/..%2F..%2Fpackage.json',
      '/api/pdf-assets/standard_fonts/../../package.json',
      '/api/pdf-assets/cmaps/..%5C..%5Cpackage.json',
      '/api/pdf-assets/secrets/id_rsa',
      '/api/pdf-assets/standard_fonts/a%00.pfb',
    ]) {
      const response = await api(path);
      expect([400, 404], path).toContain(response.status);
      const body = await response.text();
      expect(body, path).not.toContain('"name": "atlas"');
    }
  });
});
