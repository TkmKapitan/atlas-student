import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { checkPuzzle, puzzleHint, puzzlesView, revealPuzzle } from './puzzles.ts';

let app: AtlasApp;

beforeEach(() => {
  const clock: Clock = { now: () => instant('2026-10-04T10:00:00.000Z'), timeZone: () => 'UTC', today: () => calendarDate('2026-10-04') };
  const opened = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock, registry: new ProviderRegistry(0) });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;
});

afterEach(() => {
  app?.close();
  vi.restoreAllMocks();
});

const modelSays = (verdict: 'right' | 'close' | 'wrong', feedback: string) =>
  vi.spyOn(app.ai, 'run').mockResolvedValue({
    ok: true,
    value: { data: { verdict, feedback }, report: { route: { model: 'mock' } } },
  } as never);

describe('answering', () => {
  it('marks a number answer exactly, with no model at all', async () => {
    const result = await checkPuzzle(app, { id: 'poison-bottles', answer: 'en az 10 tadımcı' });
    expect(result.ok && result.value.verdict).toBe('right');
    const view = puzzlesView(app);
    expect(view.solved).toBe(1);
    // Solved: the answer and the solution are shown now.
    expect(view.puzzles.find((p) => p.id === 'poison-bottles')?.solution).toContain('binary');
  });

  it('never shows the answer before it is solved or asked for', async () => {
    await checkPuzzle(app, { id: 'poison-bottles', answer: '9' });
    const p = puzzlesView(app).puzzles.find((x) => x.id === 'poison-bottles')!;
    expect(p.state).toBe('open');
    expect(p.answer).toBeNull();
    expect(p.solution).toBeNull();
    expect(p.attempts).toBe(1);
  });

  it('lets a model read an explanation, and keeps its nudge', async () => {
    modelSays('close', 'Right idea — but what about the second rope?');
    const result = await checkPuzzle(app, { id: 'burning-ropes', answer: 'Light one rope at both ends.' });
    expect(result.ok && result.value.verdict).toBe('close');
    expect(result.ok && result.value.feedback).toContain('second rope');
  });

  it('does not let a model overrule an exact number check', async () => {
    modelSays('right', 'Correct!');
    const result = await checkPuzzle(app, { id: 'two-eggs', answer: 'I think 10' });
    expect(result.ok && result.value.verdict).not.toBe('right');
  });

  it('says plainly when nothing can mark an explanation', async () => {
    const result = await checkPuzzle(app, { id: 'chessboard', answer: 'It works if you start in a corner' });
    expect(result.ok && result.value.verdict).toBe('unmarked');
  });
});

describe('hints and telling', () => {
  it('gives the hints one at a time, then the answer on request', () => {
    const first = puzzleHint(app, { id: 'lockers' });
    expect(first.ok && first.value.hints).toHaveLength(1);
    const second = puzzleHint(app, { id: 'lockers' });
    expect(second.ok && second.value.hintsLeft).toBe(0);
    const told = revealPuzzle(app, { id: 'lockers' });
    expect(told.ok && told.value.state).toBe('revealed');
    expect(told.ok && told.value.answer).toBe('10');
    expect(puzzlesView(app).revealed).toBe(1);
  });

  it('refuses a puzzle that does not exist', () => {
    expect(puzzleHint(app, { id: 'nope' }).ok).toBe(false);
  });
});
