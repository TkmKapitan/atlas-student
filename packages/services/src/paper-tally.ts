/**
 * A consequence for every problem solved on paper, at once.
 *
 * Why a game holds someone for hours and homework does not, in one line: the game answers every
 * move — at once, every time, where you can see it — while a problem solved on a sheet of paper
 * does nothing; its consequence is weeks away, at the exam. For anyone whose self-motivation runs
 * thin (and for everyone at eleven at night) that gap is the whole difficulty: what drives the work
 * has to be put outside the head, at the point where the work is done.
 *
 * So, while working on paper, each problem is one tap — solved, partly, stuck — and the tap
 * answers straight away on screen (the count, the run of solved ones, the bar to the set's target).
 * It is also kept: an answer worked on paper and marked by the student, like the phone's self-mark,
 * so it counts in the week's race and the day's practice quest. Not tied to a question in the bank,
 * so it never moves a mastery estimate on the student's word alone.
 *
 * "Stuck" is not a failure here: it costs nothing, and the screen offers the way on.
 */

import { z } from 'zod';
import { ok, err, isErr, atlasError, startOfDayInstant, type Result, type AtlasError } from '@atlas/contracts';
import { studentContext } from '@atlas/store';
import type { AtlasApp } from './app.ts';
import { num } from './util.ts';

export const PAPER_MARK = '(worked on paper — tallied by you)';

export const paperTallyInput = z
  .object({
    verdict: z.enum(['right', 'partly', 'wrong']),
    /** The screen's own reference for this tap: sent twice, it counts once. */
    clientRef: z.string().uuid(),
    /** The topic being worked on, when the screen knows it. */
    nodeId: z.string().min(1).max(100).nullish(),
  })
  .strict();

export interface PaperToday {
  readonly right: number;
  readonly partly: number;
  readonly wrong: number;
}

export function paperToday(app: AtlasApp): PaperToday {
  const since = startOfDayInstant(app.today, app.clock.timeZone());
  const rows = app.store.db.all<{ correctness: string; n: number }>(
    `SELECT correctness, COUNT(*) AS n FROM attempt
      WHERE deleted_at IS NULL AND response_text = ? AND submitted_at >= ?
      GROUP BY correctness`,
    [PAPER_MARK, since],
  );
  const of = (c: string) => num(rows.find((r) => r.correctness === c)?.n, 0);
  return { right: of('correct'), partly: of('partial'), wrong: of('incorrect') };
}

export function paperTally(app: AtlasApp, raw: unknown): Result<PaperToday, AtlasError> {
  const parsed = paperTallyInput.safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', 'right, partly or wrong, with a reference'));
  const { verdict, clientRef, nodeId } = parsed.data;

  if (app.store.db.get(`SELECT 1 AS one FROM attempt WHERE client_ref = ?`, [clientRef])) return ok(paperToday(app));

  // A topic only when it is one: a stale or made-up id is dropped rather than refused.
  const node = nodeId ? app.store.db.get<{ id: string }>(`SELECT id FROM kg_node WHERE id = ? AND deleted_at IS NULL`, [nodeId]) : undefined;
  const score = verdict === 'right' ? 1 : verdict === 'partly' ? 0.5 : 0;
  const made = app.store.repo('attempt').insert(studentContext(app.now), {
    node_id: node?.id ?? null,
    mode: 'practice',
    started_at: app.now,
    submitted_at: app.now,
    correctness: verdict === 'right' ? 'correct' : verdict === 'partly' ? 'partial' : 'incorrect',
    score,
    max_score: 1,
    graded_by: 'student',
    response_text: PAPER_MARK,
    client_ref: clientRef,
  } as never);
  if (isErr(made)) return made;
  return ok(paperToday(app));
}
