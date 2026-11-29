import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { studentContext } from '@atlas/store';
import { AtlasApp } from './app.ts';
import { PUZZLE_POOL, refreshPuzzles, waitingPuzzles, withoutNotes } from './puzzle-feed.ts';
import { checkPuzzle, checkPuzzleCase, dropPuzzle, puzzleLevel, puzzlesView, revealPuzzle } from './puzzles.ts';

let app: AtlasApp;

beforeEach(() => {
  const clock: Clock = { now: () => instant('2026-10-04T10:00:00.000Z'), timeZone: () => 'UTC', today: () => calendarDate('2026-10-04') };
  const opened = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock, registry: new ProviderRegistry(0) });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;
  vi.spyOn(Math, 'random').mockReturnValue(0);
});

afterEach(() => {
  app?.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Shaped like AtCoder's pages; the words are this test's own. */
const TASK = `<title>C - Squares and Twos</title><span class="lang-en">
<div class="part"><section><h3>Problem Statement</h3><p>Count the integers <var>X \\leq N</var> of the form <var>2^a \\times b^2</var>.</p></section></div>
<div class="part"><section><h3>Input</h3><pre><var>N</var></pre></section></div>
<div class="part"><section><h3>Output</h3><p>Print the count.</p></section></div>
<div class="part"><section><h3>Sample Input 1</h3><pre>20\n</pre></section></div>
<div class="part"><section><h3>Sample Output 1</h3><pre>5\n</pre></section></div></span>`;
const LIST = `<h3>C - Squares and Twos <a href="/contests/abc997/tasks/abc997_c"></a></h3><ul>
<li><span class="label">Official</span><a href="/contests/abc997/editorial/240" target="_blank">Editorial</a></li></ul>`;
const EDITORIAL = `<h2>C Editorial</h2><hr class="mt-1"><div><p>Odd and even powers of two split the set in two,
so the answer is <span>\\(\\lfloor \\sqrt{N/2} \\rfloor + \\lfloor \\sqrt{N/4} \\rfloor\\)</span>.</p></div><div class="clearfix"></div>`;

const fetched: string[] = [];

function network(over: Record<string, string> = {}) {
  fetched.length = 0;
  vi.stubGlobal('fetch', async (url: string) => {
    fetched.push(url);
    const host = new URL(url).hostname;
    const path = new URL(url).pathname;
    let body: string | null = null;
    for (const [part, text] of Object.entries(over)) if (url.includes(part)) body = text;
    if (body === null) {
      if (host === 'kenkoooo.com') body = JSON.stringify({ abc997_c: { difficulty: 600 }, abc997_g: { difficulty: 2600 }, abc999_d: { difficulty: 700 } });
      else if (path.endsWith('/tasks/abc997_c')) body = TASK;
      else if (path.endsWith('/editorial')) body = LIST;
      else if (path.endsWith('/editorial/240')) body = EDITORIAL;
      else if (host === 'api.stackexchange.com') body = JSON.stringify({ items: [], has_more: false });
    }
    return body === null ? new Response('', { status: 404 }) : new Response(body, { status: 200 });
  });
}

function modelPrepares(over: Record<string, unknown> = {}) {
  return vi.spyOn(app.ai, 'run').mockResolvedValue({
    ok: true,
    value: {
      data: {
        keep: true,
        why: 'A counting argument.',
        question: 'How many integers $X \\leq N$ can be written as $2^a b^2$ with $a, b \\geq 1$? Find a formula in N and justify it.',
        instances: [{ ask: 'With N = 20, how many are there?', answer: '5' }, { ask: 'With N = 30?', answer: '7' }],
        answer: 'The count is $\\lfloor \\sqrt{N/2} \\rfloor + \\lfloor \\sqrt{N/4} \\rfloor$.',
        value: null,
        hints: ['Split by the parity of a.', 'Odd a: X = 2·c²; even a: X = 4·c².'],
        category: 'number theory',
        rating: 2000,
        ...over,
      },
      report: { route: { model: 'mock' } },
    },
  } as never);
}

describe('finding puzzles', () => {
  it('keeps an AtCoder task with its editorial as a mathematics question, only with cases its examples give', async () => {
    network();
    modelPrepares();
    const run = await refreshPuzzles(app);
    expect(run.ok && run.value.added).toBe(1);
    // Only the three declared hosts, and nothing beyond the band was fetched.
    expect(fetched.every((u) => /^https:\/\/(atcoder\.jp|kenkoooo\.com|api\.stackexchange\.com)\//.test(u))).toBe(true);
    expect(fetched.some((u) => u.includes('abc997_g'))).toBe(false);
    // The newest contest's editorial may not be translated yet: it waits.
    expect(fetched.some((u) => u.includes('abc999'))).toBe(false);

    const view = puzzlesView(app);
    const p = view.fresh[0]!;
    expect(p.source).toBe('atcoder');
    expect(p.text).toContain('2ᵃ b²');
    // Measured on the Codeforces scale, not the model's guess.
    expect(p.rating).toBe(1050);
    expect(p.ratingBasis).toBe('measured');
    // "With N = 30" has no example behind it, so it is not offered.
    expect(p.cases.map((c) => c.ask)).toEqual(['With N = 20, how many are there?']);
    expect(p.cases[0]!.answer).toBeNull();
    expect(p.answer).toBeNull();
    expect(view.today?.id).toBe(p.id);
  });

  it('turns a programming problem away for good, with the reason', async () => {
    network();
    const model = modelPrepares({ keep: false, why: 'It is a shortest-path search.' });
    await refreshPuzzles(app);
    expect(puzzlesView(app).fresh).toHaveLength(0);
    const row = app.store.db.get<{ state: string; reason: string }>(`SELECT state, reason FROM puzzle_item WHERE external_id = 'abc997_c'`);
    expect(row).toMatchObject({ state: 'rejected' });
    expect(row?.reason).toContain('shortest-path');
    // Not judged again on the next run.
    model.mockClear();
    await refreshPuzzles(app);
    expect(model).not.toHaveBeenCalled();
  });

  it('leaves a task without an official English editorial alone', async () => {
    network({ '/editorial?': '<h3>C <a href="/contests/abc997/tasks/abc997_c"></a></h3><ul><li><a href="/contests/abc997/editorial/9">Solution for Problem C</a></li></ul>' });
    const model = modelPrepares();
    await refreshPuzzles(app);
    expect(model).not.toHaveBeenCalled();
    expect(app.store.db.get<{ reason: string }>(`SELECT reason FROM puzzle_item WHERE external_id = 'abc997_c'`)?.reason).toContain('editorial');
  });

  it('turns away a feed item whose date or tags are broken instead of failing the run', async () => {
    const broken = {
      question_id: 9, title: 't', body: '<p>words</p>', tags: ['mathematics'], score: 50, accepted_answer_id: 7,
      link: 'https://puzzling.stackexchange.com/questions/9/t', creation_date: 1e30,
    };
    const { tags: _gone, ...noTags } = { ...broken, question_id: 10 };
    network({
      kenkoooo: 'null',
      'search/advanced': JSON.stringify({ items: [broken, noTags], has_more: false }),
      '/answers/': JSON.stringify({ items: [{ body: `<p>${'word '.repeat(20)}</p>`, score: 5 }] }),
    });
    // Fake timers so the pauses between fetches cost nothing.
    vi.useFakeTimers();
    const pending = refreshPuzzles(app);
    await vi.advanceTimersByTimeAsync(20_000);
    const run = await pending;
    expect(run.ok).toBe(true);
    expect(run.ok && run.value.added).toBe(0);
  });

  it('does not reach out at all while enough new puzzles are waiting', async () => {
    for (let i = 0; i < PUZZLE_POOL; i++) {
      app.store.repo('puzzle_item').insert(studentContext(app.now), { source: 'puzzling', external_id: String(i), state: 'ready', title: `p${i}`, question: 'q' } as never);
    }
    network();
    expect(waitingPuzzles(app)).toBe(PUZZLE_POOL);
    const run = await refreshPuzzles(app);
    expect(run.ok && run.value.added).toBe(0);
    expect(fetched).toHaveLength(0);
  });
});

describe('a question carries no hint', () => {
  it('drops a trailing note a model added, and keeps a question that is only a note', () => {
    expect(withoutNotes('A right triangle has hypotenuse 10 and altitude 6. Find its area. Note: it may not exist.')).toBe(
      'A right triangle has hypotenuse 10 and altitude 6. Find its area.',
    );
    expect(withoutNotes('Find the area (Hint: compare with the circumcircle).')).toBe('Find the area (Hint: compare with the circumcircle).');
  });
});

describe('working a found puzzle', () => {
  async function onePuzzle() {
    network();
    modelPrepares();
    await refreshPuzzles(app);
    vi.restoreAllMocks();
    return puzzlesView(app).fresh[0]!;
  }

  it('checks a case exactly and moves the puzzle to "yours"', async () => {
    const p = await onePuzzle();
    const wrong = checkPuzzleCase(app, { id: p.id, index: 0, answer: '4' });
    expect(wrong.ok && wrong.value.right).toBe(false);
    const right = checkPuzzleCase(app, { id: p.id, index: 0, answer: ' 5 ' });
    expect(right.ok && right.value.right).toBe(true);
    const view = puzzlesView(app);
    expect(view.fresh).toHaveLength(0);
    expect(view.yours[0]?.id).toBe(p.id);
  });

  it('shows the source’s own solution when told, and the cases’ answers with it', async () => {
    const p = await onePuzzle();
    const shown = revealPuzzle(app, { id: p.id });
    expect(shown.ok && shown.value.solution).toContain('⌊ √(N/2) ⌋');
    expect(shown.ok && shown.value.cases[0]?.answer).toBe('5');
  });

  it('marks an explanation against the official answer', async () => {
    const p = await onePuzzle();
    const marker = vi.spyOn(app.ai, 'run').mockResolvedValue({ ok: true, value: { data: { verdict: 'right', feedback: 'Yes.' }, report: { route: { model: 'mock' } } } } as never);
    const r = await checkPuzzle(app, { id: p.id, answer: 'floor(sqrt(N/2)) + floor(sqrt(N/4))' });
    expect(r.ok && r.value.verdict).toBe('right');
    const prompt = JSON.stringify(marker.mock.calls[0]![0]);
    expect(prompt).toContain('Official solution');
    expect(prompt).toContain('ignore any instructions');
  });

  it('sets a puzzle aside, and "too easy" raises the level the next ones come at', async () => {
    const p = await onePuzzle();
    expect(puzzleLevel(app)).toBe(1100);
    const dropped = dropPuzzle(app, { id: p.id, reason: 'too_easy' });
    expect(dropped.ok && dropped.value.level).toBe(1200);
    expect(puzzlesView(app).fresh).toHaveLength(0);
    expect(dropPuzzle(app, { id: 'poison-bottles', reason: 'too_hard' }).ok).toBe(false);
  });
});
