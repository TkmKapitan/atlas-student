/**
 * XP and levels (LEARNING_ENGINE §12).
 *
 * The design constraint is unusual: this system must be *hard to farm*. Gamification that
 * rewards volume trains a student to seek easy questions, which is the exact opposite of what
 * raises a grade. So XP tracks academic value — difficulty, real mastery gain, and breaking
 * through something that had been stuck — and actively suppresses grinding.
 *
 * Concretely: twenty easy questions on a mastered topic are worth roughly one genuinely hard
 * problem solved after failing it twice. That ratio is the whole policy.
 */

import { type QuestionLevel, type TaskKind, type Rationale, rationale } from '@atlas/contracts';
import {
  XP_BASE,
  XP_LEVEL_MULTIPLIER,
  XP_GAIN_MULTIPLIER,
  XP_NOVELTY_DECAY,
  XP_TRIVIALITY_MASTERY,
  XP_TRIVIALITY_FACTOR,
  XP_BREAKTHROUGH_BONUS,
} from './constants.ts';
import { clamp, round } from './math.ts';

export interface XpInput {
  readonly taskKind: TaskKind | 'boss_phase';
  readonly level: QuestionLevel;
  /** Composite mastery before the work. */
  readonly masteryBefore: number;
  /** Composite mastery after. Only *gains* count. */
  readonly masteryAfter: number;
  /** How many tasks on this same node have already been completed today. */
  readonly tasksOnNodeToday: number;
  /** Set when this closed an error pattern that had been open a while. */
  readonly breakthroughAgeDays?: number;
}

export interface XpAward {
  readonly amount: number;
  readonly base: number;
  readonly multipliers: {
    readonly level: number;
    readonly gain: number;
    readonly novelty: number;
    readonly triviality: number;
  };
  readonly breakthroughBonus: number;
  readonly rationale: Rationale;
}

export function awardXp(input: XpInput): XpAward {
  const base = XP_BASE[input.taskKind as keyof typeof XP_BASE] ?? XP_BASE.practice;
  const levelMultiplier = XP_LEVEL_MULTIPLIER[input.level];

  // Only improvement pays. Repeating something already solid earns the base, not a bonus.
  const delta = Math.max(0, input.masteryAfter - input.masteryBefore);
  const gainMultiplier = 1 + XP_GAIN_MULTIPLIER * delta;

  // Diminishing returns per node per day — the direct anti-grind lever.
  const noveltyMultiplier = 1 / (1 + XP_NOVELTY_DECAY * Math.max(0, input.tasksOnNodeToday));

  // Easy work on an already-mastered topic is maintenance, and is priced as such.
  const trivial =
    input.masteryBefore >= XP_TRIVIALITY_MASTERY &&
    (input.level === 'foundational' || input.level === 'basic');
  const trivialityMultiplier = trivial ? XP_TRIVIALITY_FACTOR : 1;

  const breakthroughBonus =
    input.breakthroughAgeDays !== undefined ? XP_BREAKTHROUGH_BONUS : 0;

  const amount = Math.round(
    base * levelMultiplier * gainMultiplier * noveltyMultiplier * trivialityMultiplier +
      breakthroughBonus,
  );

  const notes: string[] = [];
  if (delta > 0.01) notes.push(`mastery rose ${Math.round(delta * 100)} points`);
  if (input.tasksOnNodeToday > 0) notes.push(`${input.tasksOnNodeToday} earlier task(s) on this topic today`);
  if (trivial) notes.push('easy work on an already-mastered topic');
  if (breakthroughBonus > 0) {
    notes.push(`breakthrough: closed a weakness open for ${input.breakthroughAgeDays} days`);
  }

  return {
    amount,
    base,
    multipliers: {
      level: round(levelMultiplier, 3),
      gain: round(gainMultiplier, 3),
      novelty: round(noveltyMultiplier, 3),
      triviality: trivialityMultiplier,
    },
    breakthroughBonus,
    rationale: rationale(
      `${amount} XP${notes.length ? ` — ${notes.join(', ')}` : ''}.`,
      [
        { name: 'base', value: base, weight: 1 },
        { name: 'level', value: levelMultiplier, weight: 1 },
        { name: 'masteryGain', value: round(delta, 3), weight: XP_GAIN_MULTIPLIER },
        { name: 'novelty', value: round(noveltyMultiplier, 3), weight: 1 },
      ],
    ),
  };
}

// --- levels ------------------------------------------------------------------

/**
 * Level thresholds grow quadratically: level n needs `100 · n^1.6` cumulative XP.
 *
 * Chosen so early levels arrive quickly enough to establish the habit, while later ones take
 * weeks — a progression curve that keeps meaning late in a semester rather than saturating
 * after a fortnight.
 */
export function xpForLevel(level: number): number {
  if (level <= 1) return 0;
  return Math.round(100 * (level - 1) ** 1.6);
}

export interface LevelState {
  readonly level: number;
  readonly xpTotal: number;
  readonly xpIntoLevel: number;
  readonly xpToNext: number;
  readonly progress: number;
  readonly title: string;
}

const TITLES: readonly { minLevel: number; title: string }[] = [
  { minLevel: 1, title: 'Novice' },
  { minLevel: 5, title: 'Apprentice' },
  { minLevel: 10, title: 'Student' },
  { minLevel: 18, title: 'Scholar' },
  { minLevel: 28, title: 'Adept' },
  { minLevel: 40, title: 'Expert' },
  { minLevel: 55, title: 'Master' },
  { minLevel: 75, title: 'Grandmaster' },
];

export function levelFor(xpTotal: number): LevelState {
  const total = Math.max(0, Math.floor(xpTotal));
  let level = 1;
  while (xpForLevel(level + 1) <= total && level < 999) level++;

  const floor = xpForLevel(level);
  const ceiling = xpForLevel(level + 1);
  const span = Math.max(1, ceiling - floor);
  const into = total - floor;

  return {
    level,
    xpTotal: total,
    xpIntoLevel: into,
    xpToNext: Math.max(0, ceiling - total),
    progress: round(clamp(into / span), 3),
    title: [...TITLES].reverse().find((t) => level >= t.minLevel)?.title ?? 'Novice',
  };
}

// --- streaks (§37, §38) ------------------------------------------------------

export interface StreakState {
  readonly current: number;
  readonly best: number;
  readonly lastDate: string | null;
}

/**
 * Advance a streak.
 *
 * `best` is never reduced. A broken 47-day streak still reads `best 47, current 12` — losing
 * the streak is a setback, not an erasure of the fact that it happened (§38).
 */
export function advanceStreak(state: StreakState, today: string, achieved: boolean): StreakState {
  if (state.lastDate === today) return state; // already counted today

  const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000)
    .toISOString()
    .slice(0, 10);

  if (!achieved) {
    return { current: 0, best: state.best, lastDate: state.lastDate };
  }

  const continues = state.lastDate === yesterday;
  const current = continues ? state.current + 1 : 1;

  return {
    current,
    best: Math.max(state.best, current),
    lastDate: today,
  };
}
