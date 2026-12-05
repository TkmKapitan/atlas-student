/**
 * Fear of failure, answered with the student's own record rather than with slogans.
 *
 * Fear of failing stops people before the work starts: not guessing, not taking the check, not
 * sitting the mock paper — because a failure that was never risked cannot say anything about how
 * able they are (Covington's self-worth account of why students hold back effort). What the
 * evidence offers against it, and what ATLAS builds on:
 *
 * - **Being wrong on the way is part of learning, not a verdict on it.** A wrong guess before the
 *   answer still improves learning of the answer (Kornell, Hays & Bjork 2009), and a mistake made
 *   with confidence, once corrected, is the one most likely to be remembered right afterwards (the
 *   hypercorrection effect, Butterfield & Metcalfe 2001). So lessons say a guess is free, and a
 *   failed check is shown as a map of what to read, not a mark.
 * - **Practice testing lowers test nerves.** Of 1,408 school students given regular low-stakes
 *   retrieval practice, 72% said it made them less nervous before tests (Agarwal et al. 2014).
 * - **The student's own comebacks.** Topics whose check failed at first and was passed later. A
 *   list of the times "I am just bad at this" turned out untrue is a better argument than any
 *   encouragement, and it is made only of the record.
 *
 * Read-only; every query has its values bound.
 */

import type { AtlasApp } from './app.ts';
import { PASS_PCT } from './study.ts';
import { num } from './util.ts';

export interface Comeback {
  readonly topic: string;
  readonly course: string | null;
  /** Checks taken until the one that passed, that one included. */
  readonly tries: number;
  readonly learnedAt: string;
}

export interface Courage {
  /** Topics failed at first and learned later. */
  readonly comebacks: number;
  /** The latest of them, newest first. */
  readonly recent: readonly Comeback[];
  /** Topic checks passed, ever. */
  readonly checksPassed: number;
  /** Answers right from memory, ever: questions and checks, and cards remembered. */
  readonly rightAnswers: number;
}

export function courage(app: AtlasApp): Courage {
  const db = app.store.db;
  const rows = db.all<{ node_id: string; score: number | null; out_of: number | null; ended_at: string; topic: string | null; course: string | null }>(
    `SELECT s.node_id, s.score, s.out_of, s.ended_at, n.label AS topic, COALESCE(c.code, c.title) AS course
       FROM study_session s
       JOIN kg_node n ON n.id = s.node_id
       LEFT JOIN course c ON c.id = COALESCE(s.course_id, n.course_id)
      WHERE s.deleted_at IS NULL AND s.state = 'done' AND s.out_of > 0 AND s.ended_at IS NOT NULL
      ORDER BY s.ended_at, s.created_at`,
  );

  const failedBefore = new Map<string, number>();
  const comebacks: Comeback[] = [];
  let checksPassed = 0;
  for (const r of rows) {
    const pct = num(r.score, 0) / Math.max(1e-9, num(r.out_of, 1));
    if (pct >= PASS_PCT) {
      checksPassed += 1;
      const failed = failedBefore.get(r.node_id) ?? 0;
      if (failed > 0) comebacks.push({ topic: r.topic ?? '', course: r.course, tries: failed + 1, learnedAt: r.ended_at });
      failedBefore.set(r.node_id, 0);
    } else {
      failedBefore.set(r.node_id, (failedBefore.get(r.node_id) ?? 0) + 1);
    }
  }

  const answers = num(db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM attempt WHERE deleted_at IS NULL AND correctness = 'correct'`)?.n, 0);
  const cards = num(db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM card_review WHERE deleted_at IS NULL AND rating <> 'again'`)?.n, 0);

  return {
    comebacks: comebacks.length,
    recent: comebacks.slice(-5).reverse(),
    checksPassed,
    rightAnswers: answers + cards,
  };
}
