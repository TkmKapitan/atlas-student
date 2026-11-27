/**
 * Flashcards on top of the FSRS scheduler (`sra.ts`).
 *
 * FSRS schedules in days. A card just made, or just forgotten, needs minutes first: seen again in
 * a minute after a miss, in ten after a first success, and only then handed to the day scale. These
 * are the learning steps every flashcard program has, kept here so the desk and the phone schedule
 * a card the same way, from the same code.
 *
 *   new / learning:  Again → 1 min · Hard → 6 min · Good → 10 min, then graduates · Easy → graduates
 *   review:          FSRS; Again → relearning, back in 10 min
 *   relearning:      Again / Hard → 10 min · Good / Easy → back to review, on FSRS's interval
 *
 * Graduating and every review go through FSRS, so stability and difficulty are learnt from the
 * student's own answers; the minutes in between only decide when the card comes back today.
 */

import { type IsoInstant, type SraItemState, type SraRating, epochMs, instant } from '@atlas/contracts';
import { review, intervalFor, targetRetention, type ScheduleContext } from './sra.ts';

const MINUTE = 60_000;
const DAY = 86_400_000;

/** Minutes to wait in the learning steps, by rating. */
const LEARN = { again: 1, hard: 6, good: 10 } as const;
const RELEARN = 10;

export interface CardStep {
  readonly next: SraItemState;
  /** When the card is due again, in words: "1 min", "10 min", "3 d". */
  readonly label: string;
}

/** The card after one answer. */
export function scheduleCard(item: SraItemState, rating: SraRating, now: IsoInstant, ctx: ScheduleContext = {}): CardStep {
  const at = epochMs(now);
  const inMinutes = (minutes: number, state: SraItemState['state'], base: SraItemState = item): CardStep => {
    const next: SraItemState = { ...base, state, dueAt: instant(at + minutes * MINUTE), lastReviewedAt: now };
    return { next, label: dueLabel(minutes * MINUTE) };
  };
  const fsrs = (state: SraItemState['state'] = 'review'): CardStep => {
    const scheduled = review(item, rating, now, ctx).next;
    const next: SraItemState = { ...scheduled, state };
    return { next, label: dueLabel(epochMs(next.dueAt ?? now) - at) };
  };

  if (item.state === 'new' || item.state === 'learning') {
    // A new card counts as learnt once, on its first answer; the steps do not add reps.
    const counted: SraItemState = item.state === 'new' ? { ...item, reps: item.reps + 1 } : item;
    if (rating === 'again') return inMinutes(LEARN.again, 'learning', counted);
    if (rating === 'hard') return inMinutes(LEARN.hard, 'learning', counted);
    if (rating === 'good' && item.state === 'new') return inMinutes(LEARN.good, 'learning', counted);
    return fsrs('review');
  }

  if (item.state === 'relearning') {
    if (rating === 'again' || rating === 'hard') return inMinutes(RELEARN, 'relearning');
    // Back to the day scale on the stability the lapse left, without counting the steps as a review.
    const target = targetRetention(ctx, now);
    const days = Math.max(1, intervalFor(item.stability, target));
    const next: SraItemState = { ...item, state: 'review', dueAt: instant(at + days * DAY), lastReviewedAt: now, intervalDays: days };
    return { next, label: dueLabel(days * DAY) };
  }

  // review
  if (rating === 'again') {
    const lapsed = review(item, rating, now, ctx).next;
    return inMinutes(RELEARN, 'relearning', lapsed);
  }
  return fsrs('review');
}

/** What each answer would do, for the buttons: "1 min", "10 min", "4 d", "9 d". */
export function previewCard(item: SraItemState, now: IsoInstant, ctx: ScheduleContext = {}): Record<SraRating, string> {
  return {
    again: scheduleCard(item, 'again', now, ctx).label,
    hard: scheduleCard(item, 'hard', now, ctx).label,
    good: scheduleCard(item, 'good', now, ctx).label,
    easy: scheduleCard(item, 'easy', now, ctx).label,
  };
}

/** A wait, as the button under a rating says it. */
export function dueLabel(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / MINUTE));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h`;
  const days = Math.round(ms / DAY);
  if (days < 31) return `${days} d`;
  const months = Math.round(days / 30);
  if (months < 12) return `${months} mo`;
  return `${(days / 365).toFixed(1).replace(/\.0$/, '')} y`;
}

/** The scheduling fields of a card row, as the scheduler wants them. */
export function cardState(row: {
  stability: unknown;
  difficulty: unknown;
  reps: unknown;
  lapses: unknown;
  state: unknown;
  due_at: unknown;
  last_reviewed_at: unknown;
  interval_days: unknown;
}): SraItemState {
  const state = String(row.state);
  return {
    stability: Number(row.stability) || 0,
    difficulty: Number(row.difficulty) || 5,
    reps: Number(row.reps) || 0,
    lapses: Number(row.lapses) || 0,
    state: (['new', 'learning', 'review', 'relearning', 'suspended'].includes(state) ? state : 'new') as SraItemState['state'],
    dueAt: typeof row.due_at === 'string' ? (row.due_at as IsoInstant) : null,
    lastReviewedAt: typeof row.last_reviewed_at === 'string' ? (row.last_reviewed_at as IsoInstant) : null,
    intervalDays: Number(row.interval_days) || 0,
  };
}
