/**
 * Academic state engine (LEARNING_ENGINE §8).
 *
 * §10 is emphatic: the student must never have to tell the system "we are in week 4". The
 * position in the semester is derived from the calendar, the syllabus and measured progress.
 *
 * The subtlety worth getting right is holidays. A mid-semester break shifts what the student
 * is *expected* to have covered; a system that keeps counting wall-clock weeks through a
 * two-week recess will report a diligent student as "behind" and start escalating tiers on
 * material nobody has taught yet.
 */

import {
  type CalendarDate,
  type AcademicStatus,
  type DateRange,
  type Rationale,
  addDays,
  daysBetween,
  rationale,
} from '@atlas/contracts';
import { PROGRESS_TOPIC_THRESHOLD, STATUS_DELTA } from './constants.ts';
import { clamp, round } from './math.ts';

export interface TermWindow {
  readonly startsOn: CalendarDate;
  readonly endsOn: CalendarDate;
  /** The anchor everything counts from. Week 1 is [week1StartsOn, +6 days]. */
  readonly week1StartsOn: CalendarDate;
}

export interface TopicProgress {
  readonly topicId: string;
  readonly weekNo: number | null;
  /** Mean composite mastery across the topic's knowledge-graph nodes, 0..1. */
  readonly composite: number;
  /** False when the topic has no evidence at all — distinct from "evidence says 0". */
  readonly hasEvidence: boolean;
}

export interface AcademicState {
  /** Teaching weeks elapsed, excluding weeks fully lost to holidays. 0 before term starts. */
  readonly currentWeek: number;
  /** What the syllabus expects to have been covered by now. */
  readonly expectedWeek: number;
  /** Highest week whose topics are all at or above the progress threshold. */
  readonly actualProgressWeek: number;
  readonly deltaWeeks: number;
  readonly status: AcademicStatus;
  readonly expectedTopicIds: readonly string[];
  /** Topics from past weeks that are not yet at threshold — the actual catch-up list. */
  readonly unmetTopicIds: readonly string[];
  /** Fraction of expected topics with any evidence at all. */
  readonly coverage: number;
  readonly weeksRemaining: number;
  readonly inTerm: boolean;
  readonly rationale: Rationale;
}

/** The 7-day window of a given academic week. */
export function weekRange(term: TermWindow, weekNo: number): DateRange {
  const start = addDays(term.week1StartsOn, (weekNo - 1) * 7);
  return { start, end: addDays(start, 6) };
}

/**
 * Weeks lost entirely to holidays, up to `throughWeek`.
 * A week only counts as lost when a single break covers it completely — a one-day public
 * holiday does not pause the syllabus.
 */
export function lostWeeks(term: TermWindow, throughWeek: number, holidays: readonly DateRange[]): number {
  let lost = 0;
  for (let w = 1; w <= throughWeek; w++) {
    const range = weekRange(term, w);
    const covered = holidays.some((h) => h.start <= range.start && h.end >= range.end);
    if (covered) lost++;
  }
  return lost;
}

export function computeAcademicState(
  term: TermWindow,
  today: CalendarDate,
  topics: readonly TopicProgress[],
  holidays: readonly DateRange[] = [],
): AcademicState {
  const daysIn = daysBetween(term.week1StartsOn, today);
  const inTerm = today >= term.startsOn && today <= term.endsOn;

  const rawWeek = daysIn < 0 ? 0 : Math.floor(daysIn / 7) + 1;
  const currentWeek = rawWeek === 0 ? 0 : Math.max(1, rawWeek - lostWeeks(term, rawWeek, holidays));
  const expectedWeek = currentWeek;

  const withWeeks = topics.filter((t) => t.weekNo !== null);
  const expected = withWeeks.filter((t) => (t.weekNo as number) <= expectedWeek);
  const expectedTopicIds = expected.map((t) => t.topicId);
  const unmetTopicIds = expected
    .filter((t) => t.composite < PROGRESS_TOPIC_THRESHOLD)
    .map((t) => t.topicId);

  const actualProgressWeek = highestCompletedWeek(withWeeks);
  const deltaWeeks = round(actualProgressWeek - expectedWeek, 2);

  const coverage =
    expected.length === 0 ? 1 : expected.filter((t) => t.hasEvidence).length / expected.length;

  const status = classify(deltaWeeks, currentWeek, inTerm, daysIn);

  const totalWeeks = Math.max(1, Math.ceil((daysBetween(term.week1StartsOn, term.endsOn) + 1) / 7));
  const weeksRemaining = Math.max(0, totalWeeks - currentWeek);

  return {
    currentWeek,
    expectedWeek,
    actualProgressWeek,
    deltaWeeks,
    status,
    expectedTopicIds,
    unmetTopicIds,
    coverage: round(clamp(coverage)),
    weeksRemaining,
    inTerm,
    rationale: explain(currentWeek, actualProgressWeek, deltaWeeks, status, unmetTopicIds.length, coverage, daysIn),
  };
}

/**
 * The highest week for which *every* topic is at threshold. Deliberately strict: a student who
 * has done weeks 1–3 and half of week 4 is at week 3, not week 4. Overstating progress is the
 * failure mode that hurts, because it suppresses exactly the catch-up work that is needed.
 */
function highestCompletedWeek(topics: readonly TopicProgress[]): number {
  const byWeek = new Map<number, TopicProgress[]>();
  for (const t of topics) {
    const w = t.weekNo as number;
    const list = byWeek.get(w);
    if (list) list.push(t);
    else byWeek.set(w, [t]);
  }
  const weeks = [...byWeek.keys()].sort((a, b) => a - b);
  let highest = 0;
  for (const w of weeks) {
    const all = byWeek.get(w)!.every((t) => t.composite >= PROGRESS_TOPIC_THRESHOLD);
    if (!all) break;
    highest = w;
  }
  return highest;
}

function classify(
  delta: number,
  currentWeek: number,
  inTerm: boolean,
  daysIn: number,
): AcademicStatus {
  if (daysIn < 0) return 'unknown'; // term has not started
  if (!inTerm && currentWeek === 0) return 'unknown';
  if (delta >= STATUS_DELTA.ahead) return 'ahead';
  if (delta <= STATUS_DELTA.critical) return 'critical';
  if (delta <= STATUS_DELTA.behind) return 'behind';
  if (delta <= STATUS_DELTA.slightlyBehind) return 'slightly_behind';
  return 'on_track';
}

function explain(
  currentWeek: number,
  actual: number,
  delta: number,
  status: AcademicStatus,
  unmet: number,
  coverage: number,
  daysIn: number,
): Rationale {
  if (daysIn < 0) {
    return rationale(`Term has not started yet (starts in ${-daysIn} days).`, []);
  }
  const label: Record<AcademicStatus, string> = {
    ahead: 'ahead of the syllabus',
    on_track: 'on track',
    slightly_behind: 'slightly behind',
    behind: 'behind',
    critical: 'critically behind',
    unknown: 'not determinable',
  };
  const parts = [
    `Academic week ${currentWeek}; demonstrated progress is at week ${actual} — ${label[status]}.`,
  ];
  if (unmet > 0) parts.push(`${unmet} topic${unmet === 1 ? '' : 's'} from past weeks below threshold.`);
  if (coverage < 1) parts.push(`Only ${Math.round(coverage * 100)}% of expected topics have any evidence.`);

  return rationale(parts.join(' '), [
    { name: 'currentWeek', value: currentWeek, weight: 1 },
    { name: 'actualProgressWeek', value: actual, weight: 1 },
    { name: 'deltaWeeks', value: delta, weight: 1 },
    { name: 'coverage', value: coverage, weight: 1 },
  ]);
}
