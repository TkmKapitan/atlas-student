/**
 * Every tunable constant in the learning system, in one place.
 *
 * They are gathered here so the model can be retuned without touching logic, and so the
 * ASSUMPTIONS.md table has exactly one source of truth to point at. Each carries the reasoning
 * for its value, because a magic number without a rationale is a bug waiting to be "fixed".
 */

import type {
  Dimension,
  QuestionLevel,
  AttemptMode,
  Tier,
  ExamMode,
  DifficultyStage,
  DataFreshnessValue,
} from '@atlas/contracts';

// --- evidence weighting (LEARNING_ENGINE §1) --------------------------------

/** Roughly a third of a semester: recent work dominates without erasing history. */
export const EVIDENCE_HALF_LIFE_DAYS = 45;

/**
 * Below this grader confidence, evidence is stored and flagged but does NOT move mastery.
 * Guessing from a blurry photo must not silently rewrite the student model (§60).
 */
export const MIN_GRADING_CONFIDENCE = 0.45;

/** Harder questions are stronger evidence of real ability. */
export const LEVEL_WEIGHT: Readonly<Record<QuestionLevel, number>> = {
  foundational: 0.6,
  basic: 0.8,
  intermediate: 1.0,
  difficult: 1.25,
  very_difficult: 1.45,
  exam: 1.5,
  extreme: 1.6,
  transfer: 1.5,
};

/**
 * Exam evidence counts most: it is collected under the conditions we are optimising for.
 * Repair counts least: the student has just been taught the answer, so success proves less.
 */
export const MODE_WEIGHT: Readonly<Record<AttemptMode, number>> = {
  diagnostic: 1.0,
  practice: 1.0,
  sra: 0.9,
  repair: 0.85,
  exam: 1.4,
};

// --- mastery (LEARNING_ENGINE §2) -------------------------------------------

export const DIMENSION_WEIGHT: Readonly<Record<Dimension, number>> = {
  recall: 0.15,
  understanding: 0.18,
  application: 0.2,
  problem_solving: 0.2,
  transfer: 0.15,
  retention: 0.12,
};

/**
 * The reliability constant. `reliability = N / (N + k)`.
 *
 * k = 3 makes a single perfect attempt cap the composite at 0.25 — which is the arithmetic
 * answer to §20's "one correct answer must never be enough to declare mastery". No prompt can
 * shortcut it and no model can assert around it.
 */
export const RELIABILITY_K = 3;

/** Consistency contributes 15% of the composite as a multiplier, not as a weighted dimension. */
export const CONSISTENCY_FLOOR = 0.85;
export const CONSISTENCY_RANGE = 0.15;

/** How many recent outcomes feed the consistency and integrity calculations. */
export const RECENT_WINDOW = 10;

/** §59 "suspiciously perfect performance": near-perfect AND far too fast. */
export const INTEGRITY_MIN_RUN = 8;
export const INTEGRITY_PERFECT_THRESHOLD = 0.99;
export const INTEGRITY_SPEED_RATIO = 0.35;
/** An anomalous run has its reliability contribution capped rather than being accused. */
export const INTEGRITY_RELIABILITY_CAP = 0.6;

// --- tier (LEARNING_ENGINE §3) ----------------------------------------------

export const TIER_WEIGHT = {
  masteryDeficit: 0.26,
  examPressure: 0.2,
  retentionRisk: 0.14,
  errorRate: 0.12,
  prerequisiteCentrality: 0.12,
  difficulty: 0.08,
  negativeTrend: 0.08,
} as const;

export const TIER_THRESHOLD: Readonly<Record<Exclude<Tier, 'D'>, number>> = {
  S: 0.78,
  A: 0.6,
  B: 0.42,
  C: 0.25,
};

/** A tier changes only when the score crosses a boundary by more than this, to stop flapping. */
export const TIER_HYSTERESIS = 0.03;

/** D means "Mastered". Unknown is not mastered, so D is gated on evidence too. */
export const TIER_D_MIN_COMPOSITE = 0.85;
export const TIER_D_MIN_EVIDENCE = 8;

/** Exam proximity curve, in days-to-exam order. */
export const EXAM_PROXIMITY: readonly { withinDays: number; value: number }[] = [
  { withinDays: 3, value: 1.0 },
  { withinDays: 7, value: 0.85 },
  { withinDays: 14, value: 0.65 },
  { withinDays: 30, value: 0.45 },
  { withinDays: 60, value: 0.25 },
];
export const EXAM_PROXIMITY_FAR = 0.1;

/** How far back the trend comparison looks. */
export const TREND_WINDOW_DAYS = 14;

// --- spaced repetition (LEARNING_ENGINE §4) ---------------------------------

/** FSRS-5 default parameters. Re-fit per student once enough review history exists. */
export const FSRS_W: readonly number[] = [
  0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046, 1.54575, 0.1192, 1.01925,
  1.9395, 0.11, 0.29605, 2.2698, 0.2315, 2.9898, 0.51655, 0.6621,
];

export const FSRS_DECAY = -0.5;
export const FSRS_FACTOR = 19 / 81;

export const SRA_MIN_STABILITY = 0.01;
export const SRA_MAX_STABILITY = 36500;
export const SRA_MIN_DIFFICULTY = 1;
export const SRA_MAX_DIFFICULTY = 10;
export const SRA_MAX_INTERVAL_DAYS = 365 * 3;

/**
 * Target retention is dynamic. Cramming for Thursday and retaining for a career are different
 * optimisation problems, and one constant cannot serve both.
 */
export const RETENTION_TARGET = {
  default: 0.9,
  highTier: 0.94, // S or A tier
  examImminent: 0.97, // exam within 7 days and node is exam-relevant
  maintenance: 0.85, // D tier — stop spending the student's time
} as const;

export const RETENTION_EXAM_IMMINENT_DAYS = 7;

// --- planning (LEARNING_ENGINE §7) ------------------------------------------

export const PRIORITY_WEIGHT = {
  tier: 0.3,
  examPressure: 0.22,
  blocking: 0.16,
  overdue: 0.14,
  retentionRisk: 0.1,
  courseWeight: 0.08,
} as const;

export const TIER_PRIORITY: Readonly<Record<Tier, number>> = {
  S: 1.0,
  A: 0.75,
  B: 0.5,
  C: 0.3,
  D: 0.1,
};

export const DEFAULT_DAILY_CAPACITY_MIN = 180;

/** §26: nothing is lost, but carried work may not swallow the day. */
export const OVERDUE_CAPACITY_SHARE = 0.4;
export const CARRY_SPLIT_THRESHOLD = 3;
export const CARRY_ESCALATE_THRESHOLD = 5;

/** §28: anti-starvation and anti-domination. */
export const COURSE_TOUCH_INTERVAL_DAYS = 3;
export const COURSE_DAILY_CEILING = 0.6;
export const COURSE_CEILING_EXEMPT_DAYS = 3;

/** Interleaving: never this many consecutive tasks from one course when alternatives exist. */
export const MAX_CONSECUTIVE_SAME_COURSE = 2;

// --- readiness (LEARNING_ENGINE §9) -----------------------------------------

export const READINESS_WEIGHT = {
  conceptual: 0.2,
  recall: 0.15,
  application: 0.22,
  hardProblems: 0.2,
  transfer: 0.13,
  retention: 0.1,
} as const;

export const READINESS_RISK_THRESHOLD = { low: 0.85, moderate: 0.7, high: 0.5 } as const;

/** Readiness computed over a fraction of the syllabus is a sampling error, and must say so. */
export const READINESS_MIN_COVERAGE = 0.8;
export const HARD_PROBLEM_WINDOW_DAYS = 30;

// --- difficulty progression (LEARNING_ENGINE §10) ---------------------------

export const STAGE_ADVANCE_THRESHOLD = 0.75;
export const STAGE_ADVANCE_MIN_EVIDENCE = 4;
export const STAGE_REGRESS_FAILURES = 2;

/**
 * Attempts required at a rung's own level before the ladder may leave it.
 *
 * Two, which is low, and the point is not the number — it is that the count exists at all.
 * Without it the ladder advances on dimension scores earned at whatever difficulty the student
 * happened to be working at, and a live run climbed seven rungs on twelve intermediate answers.
 * A rung is a claim about performance *at that difficulty*, and nothing else can support it.
 */
export const STAGE_ADVANCE_MIN_AT_LEVEL = 2;

// --- repair (LEARNING_ENGINE §6) --------------------------------------------

export const REPAIR_TRIGGER_OCCURRENCES = 2;
export const REPAIR_TRIGGER_WINDOW_DAYS = 14;
export const REPAIR_SEVERE_MASTERY_THRESHOLD = 0.5;
export const REPAIR_PRACTICE_MASTERY_TARGET = 0.7;
export const REPAIR_PRACTICE_MIN_EVIDENCE = 4;
/** Deeper than this is a conversation with the student, not an automated 40-hour detour. */
export const REPAIR_MAX_DEPTH = 3;

// --- learning methods (LEARNING_ENGINE §11) ---------------------------------

/**
 * Trials needed in one context before a method's number means anything about this student.
 *
 * Five is low for a statistical claim, deliberately: the alternative is not more rigour, it is a
 * student who never gets a personalised suggestion inside a fourteen-week term. What makes the
 * low bar defensible is that below it the system says it does not know rather than pretending.
 */
export const METHOD_MIN_TRIALS = 5;

/**
 * How a trial's outcome splits between improvement now and what survives a week.
 *
 * Weighted toward the gain because that is what the study block was for, but never at full
 * weight: a method producing a jump the student cannot hold seven days later has taught them
 * nothing, and one scored purely on retention rewards never having moved at all.
 */
export const METHOD_GAIN_WEIGHT = 0.6;
export const METHOD_RETENTION_WEIGHT = 0.4;
export const METHOD_RETENTION_CHECK_DAYS = 7;

// --- XP (LEARNING_ENGINE §12) -----------------------------------------------

export const XP_BASE = {
  review: 5,
  practice: 10,
  learn: 20,
  read: 10,
  reflect: 10,
  teach_back: 25,
  repair: 35,
  exam_sim: 80,
  boss_phase: 150,
} as const;

export const XP_LEVEL_MULTIPLIER: Readonly<Record<QuestionLevel, number>> = {
  foundational: 0.5,
  basic: 0.7,
  intermediate: 1.0,
  difficult: 1.4,
  very_difficult: 1.7,
  exam: 2.0,
  extreme: 2.5,
  transfer: 2.2,
};

export const XP_GAIN_MULTIPLIER = 4;
export const XP_NOVELTY_DECAY = 0.6;
export const XP_TRIVIALITY_MASTERY = 0.9;
export const XP_TRIVIALITY_FACTOR = 0.1;
export const XP_BREAKTHROUGH_BONUS = 250;
export const XP_BREAKTHROUGH_MIN_AGE_DAYS = 7;

// --- academic state (LEARNING_ENGINE §8) ------------------------------------

export const PROGRESS_TOPIC_THRESHOLD = 0.6;
export const STATUS_DELTA = { ahead: 1, onTrack: 0, slightlyBehind: -1, behind: -2, critical: -4 } as const;

// --- travel (§13, §14) -------------------------------------------------------

export const DEFAULT_PREP_MINUTES = 45;
export const DEFAULT_BUFFER_MINUTES = 10;

/**
 * How much slack to add to a travel estimate, as a share of it, by how much the estimate is
 * worth.
 *
 * §13 forbids presenting estimated data as live, and the usual way that rule is broken is not
 * by lying about the label — it is by treating both numbers the same downstream. A live figure
 * from a transit API and a straight-line guess off two sets of coordinates are not the same
 * kind of thing, and the alarm derived from them should not be the same alarm.
 *
 * The margin is reported separately from the travel time rather than folded into it, so the
 * student is told "22 minutes, plus 6 because this is a guess" instead of an invented 28.
 */
export const TRAVEL_MARGIN_SHARE: Readonly<Record<DataFreshnessValue, number>> = {
  live: 0.05,
  // A fallback only. A prediction built from the student's own trips carries a margin derived
  // from the spread of those trips instead — a commute that is reliably 34 minutes deserves a
  // smaller allowance than one that is 34 on a good day and 52 on a bad one, and no fixed
  // percentage can tell those apart. See `predictCommute`.
  observed: 0.1,
  scheduled: 0.12,
  estimated: 0.25,
  unknown: 0.4,
};

/** A five-minute walk misjudged by 25% is a minute, which is not a margin. */
export const TRAVEL_MARGIN_FLOOR_MIN: Readonly<Record<DataFreshnessValue, number>> = {
  live: 2,
  observed: 3,
  scheduled: 4,
  estimated: 6,
  unknown: 10,
};

/**
 * Past this the answer is not an earlier alarm.
 *
 * An unknown two-hour journey would otherwise pad by forty-eight minutes, and a student who is
 * told to get up forty-eight minutes early for a number nobody knows will stop believing the
 * alarms. The honest response to that much uncertainty is to say the estimate is not good
 * enough and to go and find a timetable.
 */
export const TRAVEL_MARGIN_CAP_MIN = 30;

/** Below this a gap between commitments is a break, not a study session. */
export const MIN_STUDY_BLOCK_MIN = 25;

/** Sitting down, finding the page, getting back out again. Charged to on-campus gaps only. */
export const CAMPUS_SETTLE_MIN = 5;

/** The window in which studying is plausible at all, local minutes of day. */
export const DAY_WINDOW_START_MIN = 480; // 08:00
export const DAY_WINDOW_END_MIN = 1380; // 23:00

/** A commute leg worth offering review on, if the student's hands and eyes are free. */
export const MIN_REVIEWABLE_LEG_MIN = 10;

/** Within this much of departure, the useful thing to say is "leave now". */
export const LEAVE_NOW_WINDOW_MIN = 5;

/**
 * Time away from home is not free.
 *
 * Clock time alone almost never binds: a fifteen-hour window minus even a long day on campus
 * still leaves more hours than anyone studies. So a model that only subtracts *time* would
 * report that an eleven-hour day with two commutes in it holds exactly as much study as a
 * Sunday at home, which is plainly false and is how a plan comes to be one the student fails
 * and then feels bad about.
 *
 * This is not a claim about neuroscience. It is the observation that the same person at 20:00
 * is not the same after eleven hours out as after none, and that the planner had better know.
 * The first four hours are free, because a normal teaching day is not an ordeal; past that each
 * hour costs twelve minutes of study capacity; and the whole deduction is capped at 40%, so it
 * can shorten a day and can never be the reason one is empty.
 */
export const FATIGUE_FREE_AWAY_MIN = 240;
export const FATIGUE_MIN_PER_HOUR_AWAY = 12;
export const MAX_FATIGUE_SHARE = 0.4;

/**
 * Fallback speeds for the estimator of last resort, km/h door to door.
 *
 * Deliberately pessimistic against the textbook figures — 5 km/h is the walking speed of
 * someone crossing an empty field, not of someone crossing a campus between lectures — because
 * the cost of the two errors is not symmetric. Arriving early wastes minutes; arriving late
 * costs the lecture.
 */
export const TRAVEL_SPEED_KMH: Readonly<Record<string, number>> = {
  walk: 4.5,
  cycle: 14,
  drive: 28,
  transit: 18,
  rideshare: 28,
  unknown: 4.5,
};

/** Straight-line distance is not street distance. */
export const TRAVEL_DETOUR_FACTOR = 1.3;

/**
 * How far a student will cross a campus on foot.
 * 
 * A hop between two university buildings is normally a walk, and costing it as public
 * transport would charge it a waiting overhead it never pays. But 'normally' has a limit: a
 * satellite campus five kilometres away is an hour on foot, and calling that a walk turns a
 * routine afternoon into an impossible one. Past this, the student's usual mode is the better
 * guess.
 */
export const CAMPUS_WALK_LIMIT_KM = 1.5;

/** Waiting, parking, finding the stop — the part that does not scale with distance. */
export const TRAVEL_OVERHEAD_MIN: Readonly<Record<string, number>> = {
  walk: 2,
  cycle: 5,
  drive: 8,
  transit: 12,
  rideshare: 8,
  unknown: 5,
};

// --- focus sessions (§35, §45) ----------------------------------------------

/**
 * Measurements needed before the planner is resized around this student.
 *
 * Eight rather than the five the method engine uses, because this multiplier touches every
 * task in every plan rather than one topic. A wrong personalisation here is felt everywhere,
 * and the cost of waiting is only that days stay sized as written for another week.
 */
export const FOCUS_MIN_SESSIONS_TO_CALIBRATE = 8;

/** The same n/(n+k) gate the mastery engine uses, so early evidence nudges rather than rewrites. */
export const FOCUS_CALIBRATION_RELIABILITY_K = 6;

/**
 * Bounds on the multiplier.
 *
 * Outside this range the honest conclusion is not "this student is slow" but "something other
 * than pace is happening" — a task left open for three days, a definition of done nobody could
 * meet — and scaling every future estimate by it would encode that accident permanently.
 */
export const FOCUS_CALIBRATION_MIN = 0.6;
export const FOCUS_CALIBRATION_MAX = 2.0;

/** Roughly one break every six minutes: past this the session is telling you about the room. */
export const FOCUS_OVERRIDE_HEAVY_PER_HOUR = 10;

/**
 * Before this much evidence, a rate is not a rate.
 *
 * One break in a forty-second session is sixty an hour, and reading that as "the material is
 * above where you are" is a confident diagnosis from a single data point — precisely the kind
 * of claim §60 exists to stop. Both floors have to clear before the session says anything
 * about *why* focus broke; the count itself is always reported.
 */
export const FOCUS_MIN_OVERRIDES_TO_DIAGNOSE = 3;
export const FOCUS_MIN_MINUTES_TO_DIAGNOSE = 15;

/** Below this a measurement is noise — starting and stopping, not doing. */
export const FOCUS_MIN_MEASURABLE_MINUTES = 3;

// --- the commute, learned from the student's own trips (§13, §14) -----------

/**
 * Observations of the same weekday needed before that weekday is predicted on its own.
 *
 * Four, which is a month of Mondays. The cut matters because a timetable that is identical
 * on paper for all five weekdays very often is not identical in practice — a market, a shift
 * change, a school run — and that difference is invisible to every published source.
 */
export const COMMUTE_MIN_SAME_WEEKDAY = 4;

/** Below this, across all days, the operator's timetable is still the better guess. */
export const COMMUTE_MIN_OBSERVATIONS = 6;

/**
 * How far back to look.
 *
 * Routes get retimed and roadworks end. Rather than a decay curve nobody can check, the window
 * is simply the recent past: what the commute has been lately is what it is.
 */
export const COMMUTE_WINDOW_DAYS = 120;
export const COMMUTE_MAX_SAMPLES = 40;

/**
 * Plan to arrive on time this often.
 *
 * The prediction is the median trip and the margin carries it to the 90th percentile, so nine
 * mornings in ten arrive with the buffer intact. Stated as a frequency because that is a claim
 * the student can actually check against their own week, unlike a percentage of a mean.
 */
export const COMMUTE_ON_TIME_TARGET = 0.9;

/** A trip this far from the median is a story, not a data point. */
export const COMMUTE_OUTLIER_FACTOR = 3;

// --- notes (§39, §46) --------------------------------------------------------

/** How much of a note to show in a list before it stops being a preview and starts being the note. */
export const NOTE_STUB_LENGTH = 160;

// --- planning the journey (§13, §14) ----------------------------------------

/**
 * Slack between getting off one bus and the next one leaving.
 *
 * Not a safety margin on the whole journey — that comes from the measured spread — but the
 * minimum that makes a connection a connection rather than a coincidence. Two minutes is enough
 * to cross a road and not enough to cross a campus, which is why the transfer walk is modelled
 * separately and added on top.
 */
export const JOURNEY_MIN_TRANSFER_MIN = 2;

/**
 * How close to a scheduled departure counts as having caught it.
 *
 * Timetables are not accurate to the minute and neither is a student's note of when they reached
 * the stop. Telling somebody they missed a bus that may never have come is worse than saying
 * nothing at all, so the benefit of the doubt is two minutes wide in both directions.
 */
export const JOURNEY_MISSED_TOLERANCE_MIN = 2;

// --- the background scheduler (§13, §45, §51) --------------------------------

/**
 * How long a run may hold its task before the lease is treated as abandoned.
 *
 * The lease is what stops a four-minute download starting four times on a one-minute tick, and
 * its *expiry* is what stops a task staying "running" forever when the process dies mid-run.
 * Fifteen minutes is comfortably longer than any job here and short enough that a crash costs
 * one cycle rather than a day.
 */
export const SCHEDULE_LEASE_MIN = 15;

/**
 * Retry backoff: doubling from this base, capped.
 *
 * A provider that is down for an hour should be retried about six times, not sixty. Retrying
 * every minute forever turns one outage into a log nobody reads, and makes the failure look
 * like noise rather than the fault it is.
 */
export const SCHEDULE_BACKOFF_BASE_MIN = 2;
export const SCHEDULE_BACKOFF_CAP_MIN = 60;

/**
 * Consecutive failures before a task stops and says so.
 *
 * It stops *visibly*, in a state the student can be shown. A task that retries quietly forever
 * is how a broken integration survives a whole term without anyone noticing it was broken.
 */
export const SCHEDULE_MAX_FAILURES = 6;

/**
 * How long a task waits for the job it depends on before giving up and running anyway.
 *
 * An unbounded wait would let one broken job silently cancel the two behind it: no timetable
 * check, therefore no plan for the day, therefore no wake-up time — and no message saying why.
 * Running late on stale data and saying so is better than not running.
 */
export const SCHEDULE_MAX_DEPENDENCY_WAIT_MIN = 120;

/** How often the loop looks for work. Cheap: it is one indexed query against due tasks. */
export const SCHEDULE_TICK_SECONDS = 60;

// --- exam blueprints (spec §30-§32) -----------------------------------------

/**
 * The difficulty mix of a paper, by mode.
 *
 * A simulation is not a harder practice set and hardcore is not a nastier simulation — each
 * shifts the whole distribution. Practice spends most of its questions where understanding is
 * built; a simulation sits where a real paper sits; hardcore is the deliberate over-preparation
 * of spec §31, so that the real exam feels easier than the rehearsal rather than harder.
 *
 * Shares need not sum to exactly one: they are normalised on use, which keeps a table like this
 * editable without arithmetic.
 */
export const EXAM_LEVEL_MIX: Readonly<Record<ExamMode, Readonly<Partial<Record<QuestionLevel, number>>>>> = {
  practice: { foundational: 0.1, basic: 0.25, intermediate: 0.35, difficult: 0.2, exam: 0.1 },
  simulation: { basic: 0.15, intermediate: 0.3, difficult: 0.25, exam: 0.2, very_difficult: 0.1 },
  hardcore: { intermediate: 0.2, difficult: 0.3, very_difficult: 0.25, exam: 0.15, extreme: 0.1 },
  boss: { difficult: 0.25, very_difficult: 0.3, exam: 0.2, extreme: 0.15, transfer: 0.1 },
};

/**
 * Minutes a competent student needs per question at each level.
 *
 * Non-decreasing along `QuestionLevels`, which declares itself ordered easiest to hardest. A
 * table that disagreed with that order would produce papers whose marks and timing contradict
 * their own difficulty curve.
 */
export const EXAM_LEVEL_MINUTES: Readonly<Record<QuestionLevel, number>> = {
  foundational: 2,
  basic: 3,
  intermediate: 5,
  difficult: 8,
  very_difficult: 11,
  exam: 12,
  extreme: 15,
  transfer: 18,
};

/** Marks per question. Non-decreasing along the ladder, for the same reason as the minutes. */
export const EXAM_LEVEL_POINTS: Readonly<Record<QuestionLevel, number>> = {
  foundational: 1,
  basic: 1,
  intermediate: 2,
  difficult: 3,
  very_difficult: 4,
  exam: 4,
  extreme: 5,
  transfer: 6,
};

/**
 * A topic below this share of the exam may be dropped from a short paper.
 *
 * Above it, the topic takes a question from the largest holder instead: a 15 % topic missing
 * from a ten-question simulation would make the resulting score meaningless as a prediction.
 */
export const EXAM_MIN_TOPIC_WEIGHT = 0.1;

/**
 * How far practice may skew toward weakness.
 *
 * At 0.6, a topic with no evidence gets at most 1.6x its exam weight. Unbounded skew would turn
 * practice into a drill on one topic and leave the rest of the syllabus untouched.
 */
export const EXAM_PRACTICE_WEAKNESS_PULL = 0.6;

/**
 * The hardest question a practice paper may ask, by the stage the student has reached (§62).
 *
 * A simulation ignores this: the real exam does not lower itself to meet anybody, so neither
 * does a rehearsal of it.
 */
export const STAGE_LEVEL_CAP: Readonly<Record<DifficultyStage, QuestionLevel>> = {
  foundation: 'basic',
  understanding: 'intermediate',
  application: 'difficult',
  difficult: 'very_difficult',
  very_difficult: 'exam',
  hardcore: 'extreme',
  exam: 'extreme',
  exam_plus: 'transfer',
};

