/**
 * Bites — quick things, one after another, each over in seconds.
 *
 * What makes a feed of short videos hard to put down is that each one is short, each one pays off
 * at once, and the next one is already there. A run of bites works the same way, with the student's
 * own course in it instead of noise: a card due today, a statement from their notes to call true
 * or false in a second, a reflex to recognise. Every answer is marked on the spot.
 *
 * What a video feed does wrong is that three videos later nothing is left. So a run keeps its own
 * record in sight (every bite answered, in order, right or wrong), every sixth bite asks again
 * something from earlier in the run, and a run ends after twelve with what was in it. The record is
 * kept here, so the day's bites can be looked back on from the desk or the phone.
 *
 * Statements are written in the background from the student's cards (a card's own fact, and the
 * fact bent the way it is usually got wrong, with a line on why) — no model is waited for while
 * playing.
 */

import { z } from 'zod';
import { ok, err, isErr, atlasError, startOfDayInstant, type Result, type AtlasError, type AiTask } from '@atlas/contracts';
import { studentContext, systemContext } from '@atlas/store';
import type { AtlasApp } from './app.ts';
import { reviewQueue, type CardView } from './cards.ts';
import { reflexView, type ReflexSkillView } from './reflex.ts';
import { grantXp } from './learning.ts';
import { MATH_NOTATION } from './notation.ts';
import { num } from './util.ts';
import { leaked, mendLatex } from '@atlas/kernel/model-text';

export interface StatementBite {
  readonly id: string;
  readonly statement: string;
  readonly truth: boolean;
  readonly why: string | null;
  readonly nodeId: string | null;
  readonly topic: string | null;
  readonly course: string | null;
}

export interface BitePack {
  /** Cards due now and new ones within the day's allowance: rated as cards. */
  readonly cards: readonly CardView[];
  /** True-or-false statements, the least recently seen first. */
  readonly statements: readonly StatementBite[];
  /** What reflexes may be drilled (the class has reached them); the items are made where they are played. */
  readonly reflex: readonly ReflexSkillView[];
  readonly today: BitesToday;
}

export interface BiteLogEntry {
  readonly kind: string;
  readonly label: string;
  readonly course: string | null;
  readonly correct: boolean;
  readonly at: string;
}

export interface BitesToday {
  readonly count: number;
  readonly right: number;
  /** The day's own goal: a few runs. */
  readonly goal: number;
  readonly entries: readonly BiteLogEntry[];
}

const GOAL = 36;
const XP_RIGHT = 2;
const XP_TRIED = 1;

export function bitesToday(app: AtlasApp): BitesToday {
  const since = startOfDayInstant(app.today, app.clock.timeZone());
  const rows = app.store.db.all<{ kind: string; label: string; course: string | null; correct: number; answered_at: string }>(
    `SELECT kind, label, course, correct, answered_at FROM bite_log WHERE deleted_at IS NULL AND answered_at >= ? ORDER BY answered_at DESC LIMIT 400`,
    [since],
  );
  return {
    count: rows.length,
    right: rows.filter((r) => num(r.correct) === 1).length,
    goal: GOAL,
    entries: rows.map((r) => ({ kind: r.kind, label: r.label, course: r.course, correct: num(r.correct) === 1, at: r.answered_at })),
  };
}

/** A run of bites from every course, or from one (`courseId`). */
export function bitePack(app: AtlasApp, count = 40, courseId: string | null = null): BitePack {
  const cards = reviewQueue(app, { limit: Math.min(30, count), ...(courseId ? { courseId } : {}) }).cards;
  const statements = app.store.db
    .all<{ id: string; statement: string; truth: number; why: string | null; node_id: string | null; topic: string | null; course: string | null; seen: string | null }>(
      `SELECT b.id, b.statement, b.truth, b.why, b.node_id, n.label AS topic, COALESCE(c.code, c.title) AS course,
              (SELECT MAX(answered_at) FROM bite_log l WHERE l.ref = b.id AND l.deleted_at IS NULL) AS seen
         FROM bite_item b
         LEFT JOIN kg_node n ON n.id = b.node_id
         LEFT JOIN course c ON c.id = b.course_id
        WHERE b.deleted_at IS NULL AND b.kind = 'tf' AND length(b.statement) > 0 AND (? IS NULL OR b.course_id = ?)
          AND (b.course_id IS NULL OR c.deleted_at IS NULL)
          -- Made from a card: only while that card is there and not set aside.
          AND (b.source_card_id IS NULL OR EXISTS (SELECT 1 FROM card k WHERE k.id = b.source_card_id AND k.deleted_at IS NULL AND k.state <> 'suspended'))
        ORDER BY seen IS NOT NULL, seen, random()
        LIMIT ?`,
      [courseId, courseId, count],
    )
    // A statement with a model's thinking in it is never dealt (and is written again: see `retireLeaked`).
    .filter((r) => !leaked(r.statement) && !leaked(r.why))
    .map((r): StatementBite => ({ id: r.id, statement: mendLatex(r.statement), truth: num(r.truth) === 1, why: r.why === null ? null : mendLatex(r.why), nodeId: r.node_id, topic: r.topic, course: r.course }));
  return { cards, statements, reflex: reflexView(app, courseId).skills, today: bitesToday(app) };
}

export const biteAnswerInput = z.object({
  kind: z.enum(['card', 'statement', 'reflex', 'recap', 'gap', 'match', 'use']),
  /** The card, the statement, or the reflex skill. */
  ref: z.string().max(120).nullish(),
  nodeId: z.string().max(64).nullish(),
  label: z.string().trim().min(1).max(300),
  course: z.string().max(80).nullish(),
  correct: z.boolean(),
  ms: z.number().int().min(0).max(600_000).nullish(),
  clientRef: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  answeredAt: z.string().datetime().nullish(),
});

/**
 * One bite, answered: kept in the day's record and paid a little XP. A card's own review and a
 * reflex's own record go through their own routes; this is the run's record of them.
 */
export function answerBite(app: AtlasApp, raw: unknown, device: string | null = null): Result<{ xp: number; today: BitesToday }, AtlasError> {
  const parsed = biteAnswerInput.safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', 'that is not an answered bite'));
  const input = parsed.data;
  if (app.store.db.get(`SELECT 1 AS x FROM bite_log WHERE client_ref = ?`, [input.clientRef])) {
    return ok({ xp: 0, today: bitesToday(app) });
  }
  const claimed = input.answeredAt ? Date.parse(input.answeredAt) : NaN;
  const now = Date.parse(app.now);
  const at = Number.isFinite(claimed) && claimed <= now + 60_000 && now - claimed < 30 * 86_400_000 ? new Date(claimed).toISOString() : app.now;
  const made = app.store.repo('bite_log').insert(studentContext(app.now), {
    kind: input.kind,
    ref: input.ref ?? null,
    node_id: input.nodeId ?? null,
    label: input.label,
    course: input.course ?? null,
    correct: input.correct ? 1 : 0,
    ms: input.ms ?? null,
    device,
    client_ref: input.clientRef,
    answered_at: at,
  } as never);
  if (isErr(made)) return made;
  const xp = input.correct ? XP_RIGHT : XP_TRIED;
  grantXp(app, xp, 'bite', String(made.value.id), `Bite: ${input.label.slice(0, 80)}`);
  return ok({ xp, today: bitesToday(app) });
}

// --- statements, written from the cards in the background ------------------------------------------

/**
 * Statements written before the leak check existed, with a model's thinking in them: taken out with
 * their pair, so the card they came from is written for again. Returns how many cards that was.
 */
export function retireLeaked(app: AtlasApp): number {
  const rows = app.store.db.all<{ id: string; source_card_id: string | null; statement: string; why: string | null }>(
    `SELECT id, source_card_id, statement, why FROM bite_item WHERE deleted_at IS NULL AND kind = 'tf'`,
  );
  const cards = new Set(rows.filter((r) => leaked(r.statement) || leaked(r.why)).map((r) => r.source_card_id ?? r.id));
  if (cards.size === 0) return 0;
  const ctx = systemContext(app.now);
  const repo = app.store.repo('bite_item');
  for (const r of rows) if (cards.has(r.source_card_id ?? r.id)) repo.softDelete(ctx, r.id);
  return cards.size;
}

const statementsSchema = z.object({
  items: z
    .array(
      z.object({
        card: z.number().int().min(1).max(20),
        true_statement: z.string().min(8).max(400),
        false_statement: z.string().min(8).max(400),
        why_false: z.string().min(4).max(300),
      }),
    )
    .max(20),
});

/**
 * Write true-or-false statements for cards that have none yet, a few cards per call, until the
 * time is up or no model answers. Returns a line for the job log.
 */
export async function makeStatements(app: AtlasApp, options: { budgetMs?: number; perCall?: number } = {}): Promise<string> {
  retireLeaked(app);
  const started = Date.now();
  const budget = options.budgetMs ?? 15 * 60_000;
  const perCall = options.perCall ?? 6;
  let made = 0;
  let calls = 0;
  for (;;) {
    if (Date.now() - started > budget) break;
    const cards = app.store.db.all<{ id: string; front: string; back: string; back_text: string | null; node_id: string | null; course_id: string | null }>(
      `SELECT c.id, c.front, c.back, c.back_text, c.node_id, c.course_id FROM card c
        WHERE c.deleted_at IS NULL AND c.state <> 'suspended'
          AND NOT EXISTS (SELECT 1 FROM bite_item b WHERE b.source_card_id = c.id AND b.kind IN ('tf', 'none') AND b.deleted_at IS NULL)
        ORDER BY c.created_at DESC LIMIT ?`,
      [perCall],
    );
    if (cards.length === 0) break;
    const task: AiTask<z.infer<typeof statementsSchema>> = {
      kind: 'generate_question',
      schema: statementsSchema,
      messages: [
        {
          role: 'user',
          content: [
            'For each flashcard below (a university course), write two one-sentence statements a student',
            'judges in two seconds:',
            '- true_statement: what the card says, as a plain statement (not a question);',
            '- false_statement: the same statement made false in the way students actually get it wrong — a dropped',
            '  hypothesis, a reversed implication, "at most" for "at least", a sign or an index off, a cause or a stage swapped,',
            '  a wrong name, number or unit. Plausible, not silly,',
            '  and clearly false to someone who knows the card;',
            '- why_false: one short line saying what is wrong with it.',
            'The student sees each statement alone, without the card: name what it is about inside the sentence ("In',
            '  prophase, …", "For a continuous function on [a, b], …"). A false statement must be false on its own — never a',
            '  true fact about something else that only the card shows is out of place.',
            'Write in the language of the card.',
            'At most 25 words each. Mathematics in LaTeX between single dollar signs. Answer for every card, by its number.',
            'Each field holds only the finished sentence: no working, no second thoughts, no notes to yourself. Think',
            'before you answer, never inside a field. If a card is unclear, leave it out.',
            '',
            MATH_NOTATION,
            '',
            ...cards.flatMap((c, i) => [`CARD ${i + 1}`, `Q: ${c.front.slice(0, 400)}`, `A: ${(c.back_text ?? c.back).replace(/!\[[^\]\n]*\]\([^)]*\)/g, '(picture)').slice(0, 800)}`, '']),
          ].join('\n'),
        },
      ],
      hints: { requires: ['structured'], sensitivity: ['coursework'] },
    };
    const answer = await app.ai.run(task);
    calls++;
    const ctx = systemContext(app.now);
    const repo = app.store.repo('bite_item');
    if (isErr(answer)) {
      if (calls === 1) return `no statements written: ${answer.error.message}`;
      break;
    }
    const byCard = new Map(answer.value.data.items.map((it) => [it.card, it]));
    for (const [i, card] of cards.entries()) {
      const item = byCard.get(i + 1);
      // A card the model said nothing about — or said it with its thinking in the text — is marked done with
      // no statements, so it is not asked about again.
      if (!item || leaked(item.true_statement) || leaked(item.false_statement) || leaked(item.why_false)) {
        repo.insert(ctx, { kind: 'none', source_card_id: card.id, node_id: card.node_id, course_id: card.course_id, statement: '', truth: 0 } as never);
        continue;
      }
      repo.insert(ctx, { kind: 'tf', source_card_id: card.id, node_id: card.node_id, course_id: card.course_id, statement: item.true_statement.trim(), truth: 1, why: null } as never);
      repo.insert(ctx, { kind: 'tf', source_card_id: card.id, node_id: card.node_id, course_id: card.course_id, statement: item.false_statement.trim(), truth: 0, why: item.why_false.trim() } as never);
      made += 2;
    }
  }
  return made === 0 ? 'nothing new to write' : `${made} statements written`;
}
