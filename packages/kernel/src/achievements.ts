/**
 * Achievements (spec §36–§38).
 *
 * The rule §36 sets is that gamification must not corrupt study behaviour, and the way most
 * study apps break it is by rewarding *activity*. "Opened the app seven days running" is
 * trivially farmable and rewards exactly the behaviour a student should be sceptical of — time
 * spent rather than capability gained. Every criterion below attaches to something academic:
 * a foundation repaired, retention that survived, a rung climbed at its own difficulty, a
 * method that turned out to work.
 *
 * The second idea is the one the schema was built for and most systems skip: an achievement can
 * be **lost**. "Retention above 80% across the course" is a state, not a trophy. Leaving it lit
 * after it has decayed would be a lie of the same family as every other one this system refuses
 * — and quietly deleting it would erase the fact that it was once true. So a lost achievement
 * changes state, keeps `bestValue`, and can be earned back.
 *
 * Everything here is a pure function of measured facts. No model decides whether something was
 * achieved, because "did this happen?" has an answer and asking is how it stops having one.
 */

import { rationale, type AchievementKind, type Rationale } from '@atlas/contracts';
import { clamp, round } from './math.ts';

/**
 * Everything the criteria can look at.
 *
 * One flat record gathered once, rather than each criterion querying for itself: it keeps the
 * engine pure, makes the whole catalogue testable from a literal, and means adding an
 * achievement cannot accidentally add a database round trip per evaluation.
 */
export interface AchievementFacts {
  /** Topics whose composite mastery is at or above the "met" bar. */
  readonly masteredNodes: number;
  readonly startedNodes: number;
  readonly totalNodes: number;
  /** Consecutive days on which the student actually completed planned work. */
  readonly studyStreakDays: number;
  /** Repairs opened for a broken foundation and since closed. */
  readonly repairsClosed: number;
  /** Error patterns that were open a week or more and are now closed. */
  readonly patternsBroken: number;
  /** Mean projected retention across topics with evidence, 0..1. */
  readonly meanRetention: number;
  /** Topics whose prerequisites are all met. */
  readonly unblockedNodes: number;
  /** Topics currently at the "exam" rung or above. */
  readonly nodesAtExamRung: number;
  /** The highest rung ever reached on any topic, 1-based. */
  readonly bestRung: number;
  /** Topics that dropped a rung and later climbed back past where they fell from. */
  readonly comebacks: number;
  readonly examsSubmitted: number;
  /** Best percentage on a simulation or harder, 0..1. Null when none has been sat. */
  readonly bestExamPct: number | null;
  /** Learning methods that have cleared the evidence threshold in some context. */
  readonly methodsMeasured: number;
}

export interface AchievementDefinition {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly kind: AchievementKind;
  readonly xp: number;
  /** Current value and the target it must reach. Both are shown to the student. */
  measure(facts: AchievementFacts): { value: number; target: number };
}

export interface AchievementProgress {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly kind: AchievementKind;
  readonly xp: number;
  readonly value: number;
  readonly target: number;
  readonly progress: number;
  readonly state: 'locked' | 'earned' | 'lost';
  /** What happened in this evaluation, as opposed to what the state now is. */
  readonly change: 'earned' | 'lost' | 'held' | 'none';
  /** The high-water mark. A broken 47-day streak still records 47 (§37, §38). */
  readonly bestValue: number;
  readonly timesEarned: number;
  readonly rationale: Rationale;
}

export interface StoredAchievement {
  readonly key: string;
  readonly state: 'locked' | 'earned' | 'lost';
  readonly bestValue: number;
  readonly timesEarned: number;
}

/**
 * The catalogue.
 *
 * Deliberately short. Twenty achievements nobody can name is a list; a dozen that each mark
 * something a student would actually be pleased about is a set of goals. Every one of these is
 * a fact about capability rather than about attendance — with the single exception of the
 * streak, which spec §37 asks for by name and which at least requires completed work rather
 * than an opened app.
 */
export const CATALOGUE: readonly AchievementDefinition[] = [
  {
    key: 'foundation_repaired',
    name: 'Went back for it',
    description: 'Closed a repair on a broken foundation rather than pushing past it.',
    kind: 'permanent',
    xp: 150,
    measure: (f) => ({ value: f.repairsClosed, target: 1 }),
  },
  {
    key: 'pattern_broken',
    name: 'Broke the habit',
    description: 'Closed an error pattern that had been recurring for a week or more.',
    kind: 'permanent',
    xp: 250,
    measure: (f) => ({ value: f.patternsBroken, target: 1 }),
  },
  {
    key: 'nothing_blocked',
    name: 'Road is clear',
    description: 'Every topic you have started has all of its prerequisites behind it.',
    kind: 'maintainable',
    xp: 200,
    measure: (f) => ({ value: f.unblockedNodes, target: Math.max(1, f.startedNodes) }),
  },
  {
    key: 'retention_holds',
    name: 'It stuck',
    description: 'Projected retention across everything you have studied is above 80%.',
    kind: 'maintainable',
    xp: 300,
    // Scaled to percentage points so the progress bar is not an eight-hundredth of a step.
    measure: (f) => ({ value: round(f.meanRetention * 100, 1), target: 80 }),
  },
  {
    key: 'half_the_syllabus',
    name: 'Halfway in',
    description: 'Half the course is at a standard you could be examined on.',
    kind: 'maintainable',
    xp: 200,
    measure: (f) => ({ value: f.masteredNodes, target: Math.max(1, Math.ceil(f.totalNodes / 2)) }),
  },
  {
    key: 'whole_syllabus',
    name: 'All of it',
    description: 'Every topic in the course is at a standard you could be examined on.',
    kind: 'maintainable',
    xp: 600,
    measure: (f) => ({ value: f.masteredNodes, target: Math.max(1, f.totalNodes) }),
  },
  {
    key: 'exam_rung',
    name: 'Exam standard',
    description: 'Reached the exam rung of the difficulty ladder on a topic.',
    kind: 'permanent',
    xp: 300,
    // Rung 7 of 8 is "exam"; the ladder's own ordering is what defines it.
    measure: (f) => ({ value: f.bestRung, target: 7 }),
  },
  {
    key: 'exam_rung_held',
    name: 'Holding it',
    description: 'Three topics are sitting at the exam rung right now.',
    kind: 'maintainable',
    xp: 400,
    measure: (f) => ({ value: f.nodesAtExamRung, target: 3 }),
  },
  {
    key: 'sat_a_paper',
    name: 'Sat one',
    description: 'Finished a timed simulation from start to hand-in.',
    kind: 'permanent',
    xp: 200,
    measure: (f) => ({ value: f.examsSubmitted, target: 1 }),
  },
  {
    key: 'passed_a_paper',
    name: 'Would have passed',
    description: 'Scored 75% or better on a timed simulation.',
    kind: 'permanent',
    xp: 400,
    measure: (f) => ({ value: round((f.bestExamPct ?? 0) * 100, 1), target: 75 }),
  },
  {
    key: 'knows_what_works',
    name: 'Knows what works',
    description: 'Enough trials to know which study method actually works for you.',
    kind: 'permanent',
    xp: 250,
    measure: (f) => ({ value: f.methodsMeasured, target: 1 }),
  },
  {
    key: 'comeback',
    name: 'Got it back',
    description: 'Dropped rungs on a topic and climbed all the way back to where you fell from.',
    // Hidden: told about in advance it would be an incentive to fail on purpose, which is the
    // exact shape of gamification corrupting study behaviour that §36 warns against.
    kind: 'hidden',
    xp: 350,
    measure: (f) => ({ value: f.comebacks, target: 1 }),
  },
  {
    key: 'streak_7',
    name: 'A week of it',
    description: 'Seven days running with the day’s work actually finished.',
    kind: 'maintainable',
    xp: 150,
    measure: (f) => ({ value: f.studyStreakDays, target: 7 }),
  },
  {
    key: 'streak_30',
    name: 'A month of it',
    description: 'Thirty days running with the day’s work actually finished.',
    kind: 'maintainable',
    xp: 500,
    measure: (f) => ({ value: f.studyStreakDays, target: 30 }),
  },
];

/**
 * Evaluate the whole catalogue against the facts.
 *
 * Three rules do the work:
 *
 *   A **permanent** achievement, once earned, stays earned. It records something that happened,
 *   and it did happen.
 *
 *   A **maintainable** one tracks a state and can be lost when the state stops being true. That
 *   is the honest behaviour: "retention above 80%" is a claim about now.
 *
 *   `bestValue` only ever rises. A broken 47-day streak records `best = 47, current = 12` —
 *   losing the achievement must not erase the fact that it was once true (§37, §38).
 */
export function evaluate(
  facts: AchievementFacts,
  stored: readonly StoredAchievement[],
  catalogue: readonly AchievementDefinition[] = CATALOGUE,
): AchievementProgress[] {
  const byKey = new Map(stored.map((s) => [s.key, s]));

  return catalogue.map((definition) => {
    const previous = byKey.get(definition.key) ?? {
      key: definition.key,
      state: 'locked' as const,
      bestValue: 0,
      timesEarned: 0,
    };

    const { value, target } = definition.measure(facts);
    const met = target > 0 && value >= target;
    const bestValue = Math.max(previous.bestValue, value);

    let state = previous.state;
    let change: AchievementProgress['change'] = 'none';
    let timesEarned = previous.timesEarned;

    if (met && previous.state !== 'earned') {
      state = 'earned';
      change = 'earned';
      timesEarned = previous.timesEarned + 1;
    } else if (met) {
      change = 'held';
    } else if (previous.state === 'earned') {
      // Permanent achievements record that something happened, and it did. Only a maintainable
      // one describes a state that can stop being true.
      if (definition.kind === 'maintainable') {
        state = 'lost';
        change = 'lost';
      } else {
        change = 'held';
      }
    }

    return {
      key: definition.key,
      name: definition.name,
      description: definition.description,
      kind: definition.kind,
      xp: definition.xp,
      value: round(value, 2),
      target,
      progress: target <= 0 ? 0 : round(clamp(value / target), 3),
      state,
      change,
      bestValue: round(bestValue, 2),
      timesEarned,
      rationale: explain(value, target, change, previous.bestValue),
    };
  });
}

function explain(
  value: number,
  target: number,
  change: AchievementProgress['change'],
  previousBest: number,
): Rationale {
  const factors = [
    { name: 'progress', value: target <= 0 ? 0 : clamp(value / target), weight: 1 },
    { name: 'best so far', value: target <= 0 ? 0 : clamp(previousBest / target), weight: 0 },
  ];

  if (change === 'earned') return rationale(`${value} of ${target} — earned.`, factors);
  if (change === 'lost') {
    return rationale(
      `Down to ${value} from a best of ${previousBest}, so this is no longer true. The best still stands.`,
      factors,
    );
  }
  if (change === 'held') return rationale(`Still true: ${value} of ${target}.`, factors);
  return rationale(`${value} of ${target}.`, factors);
}

/**
 * XP for achievements earned in this evaluation.
 *
 * Only the transitions, and only upward ones. Re-earning something after losing it pays again,
 * because getting retention back up after it slipped is real work — but *holding* it pays
 * nothing, or standing still would be a source of income.
 */
export const xpFor = (results: readonly AchievementProgress[]): number =>
  results.filter((r) => r.change === 'earned').reduce((sum, r) => sum + r.xp, 0);

/** What to show, in the order worth showing it: closest to earned first, hidden ones last. */
export function displayOrder(results: readonly AchievementProgress[]): AchievementProgress[] {
  const rank = (r: AchievementProgress): number =>
    r.state === 'earned' ? 0 : r.state === 'lost' ? 1 : 2;

  return [...results]
    .filter((r) => r.kind !== 'hidden' || r.state === 'earned')
    .sort((a, b) => rank(a) - rank(b) || b.progress - a.progress || a.name.localeCompare(b.name));
}
