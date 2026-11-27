/**
 * Domain enums.
 *
 * Declared as const tuples plus derived union types rather than TS `enum`, because
 * `erasableSyntaxOnly` is on (Node runs these files with type stripping, no build step) and
 * because the runtime array is needed anyway for zod validation and DB CHECK constraints.
 */

import { z } from 'zod';

const asEnum = <const T extends readonly [string, ...string[]]>(values: T) =>
  ({ values, schema: z.enum(values) }) as const;

// --- knowledge -------------------------------------------------------------

export const NodeKinds = asEnum([
  'concept',
  'topic',
  'subtopic',
  'formula',
  'definition',
  'problem_type',
  'skill',
  'resource',
  'exam_concept',
]);
export type NodeKind = (typeof NodeKinds.values)[number];

export const EdgeKinds = asEnum([
  'prerequisite_of',
  'depends_on',
  'related_to',
  'applied_in',
  'equivalent_to',
  'commonly_confused_with',
  'appears_in',
  'sourced_from',
]);
export type EdgeKind = (typeof EdgeKinds.values)[number];

/** Edges that participate in prerequisite closure and must remain acyclic. */
export const ACYCLIC_EDGE_KINDS: ReadonlySet<EdgeKind> = new Set(['prerequisite_of', 'depends_on']);

// --- mastery ---------------------------------------------------------------

export const Dimensions = asEnum([
  'recall',
  'understanding',
  'application',
  'problem_solving',
  'transfer',
  'retention',
]);
export type Dimension = (typeof Dimensions.values)[number];

/** `consistency` is tracked but is a modifier, not a weighted dimension (LEARNING_ENGINE §2). */
export const Tiers = asEnum(['S', 'A', 'B', 'C', 'D']);
export type Tier = (typeof Tiers.values)[number];

// --- questions & attempts --------------------------------------------------

export const QuestionKinds = asEnum([
  'mcq',
  'short_answer',
  'numeric',
  'proof',
  'derivation',
  'multi_step',
  'conceptual',
  'transfer',
  'teach_back',
  // A block of statements, each to be judged true or false; the statements are its options.
  'true_false',
]);
export type QuestionKind = (typeof QuestionKinds.values)[number];

/** Ordered easiest → hardest. Index order is meaningful; do not reorder. */
export const QuestionLevels = asEnum([
  'foundational',
  'basic',
  'intermediate',
  'difficult',
  'very_difficult',
  'exam',
  'extreme',
  'transfer',
]);
export type QuestionLevel = (typeof QuestionLevels.values)[number];

export const AttemptModes = asEnum(['practice', 'sra', 'exam', 'repair', 'diagnostic']);
export type AttemptMode = (typeof AttemptModes.values)[number];

export const Correctness = asEnum(['correct', 'partial', 'incorrect', 'skipped', 'pending']);
export type CorrectnessValue = (typeof Correctness.values)[number];

export const SraStates = asEnum(['new', 'learning', 'review', 'relearning', 'suspended']);
export type SraState = (typeof SraStates.values)[number];

export const SraRatings = asEnum(['again', 'hard', 'good', 'easy']);
export type SraRating = (typeof SraRatings.values)[number];
export const SRA_RATING_VALUE: Readonly<Record<SraRating, 1 | 2 | 3 | 4>> = {
  again: 1,
  hard: 2,
  good: 3,
  easy: 4,
};

// --- errors ----------------------------------------------------------------

export const ErrorTypes = asEnum([
  'conceptual',
  'recall_failure',
  'calculation',
  'careless',
  'misread_question',
  'prerequisite_gap',
  'strategy',
  'transfer_failure',
  'time_pressure',
  'partial_understanding',
  'unknown',
]);
export type ErrorType = (typeof ErrorTypes.values)[number];

export const ErrorSeverities = asEnum(['minor', 'moderate', 'severe', 'critical']);
export type ErrorSeverity = (typeof ErrorSeverities.values)[number];

export const RepairStates = asEnum(['open', 'active', 'retesting', 'closed', 'abandoned']);
export type RepairState = (typeof RepairStates.values)[number];

export const RepairStepKinds = asEnum(['diagnose', 'teach', 'practice', 'retest', 'return']);
export type RepairStepKind = (typeof RepairStepKinds.values)[number];

// --- planning --------------------------------------------------------------

export const TaskKinds = asEnum([
  'learn',
  'practice',
  'review',
  'repair',
  'read',
  'exam_sim',
  'reflect',
  'teach_back',
]);
export type TaskKind = (typeof TaskKinds.values)[number];

export const TaskStates = asEnum([
  'planned',
  'active',
  'done',
  'overdue',
  'skipped',
  'cancelled',
]);
export type TaskState = (typeof TaskStates.values)[number];

export const AcademicStatuses = asEnum([
  'ahead',
  'on_track',
  'slightly_behind',
  'behind',
  'critical',
  'unknown',
]);
export type AcademicStatus = (typeof AcademicStatuses.values)[number];

// --- courses & assessment --------------------------------------------------

export const AssessmentKinds = asEnum([
  'midterm',
  'final',
  'quiz',
  'assignment',
  'project',
  'lab',
  'makeup',
  'presentation',
]);
export type AssessmentKind = (typeof AssessmentKinds.values)[number];

export const ClassKinds = asEnum(['lecture', 'lab', 'tutorial', 'seminar', 'exam']);
export type ClassKind = (typeof ClassKinds.values)[number];

export const TermKinds = asEnum(['fall', 'spring', 'summer', 'winter']);
export type TermKind = (typeof TermKinds.values)[number];

export const CalendarEventKinds = asEnum([
  'registration',
  'add_drop',
  'exam_period',
  'holiday',
  'break',
  'announcement',
  'deadline',
  'class',
  'study',
  'personal',
  'other',
]);
export type CalendarEventKind = (typeof CalendarEventKinds.values)[number];

export const InstitutionKinds = asEnum(['university', 'faculty', 'department', 'campus']);
export type InstitutionKind = (typeof InstitutionKinds.values)[number];

// --- sources & ingestion ---------------------------------------------------

export const SourceKinds = asEnum(['url', 'file', 'manual', 'discovery', 'ai_generated']);
export type SourceKind = (typeof SourceKinds.values)[number];

export const ApprovalStates = asEnum([
  'discovered',
  'analyzed',
  'pending',
  'approved',
  'rejected',
  'superseded',
]);
export type ApprovalState = (typeof ApprovalStates.values)[number];

export const FactStatuses = asEnum(['proposed', 'accepted', 'rejected', 'conflicted']);
export type FactStatus = (typeof FactStatuses.values)[number];

export const IngestStates = asEnum([
  'received',
  'parsing',
  'ocr',
  'structuring',
  'extracting',
  'complete',
  'failed',
  'needs_review',
]);
export type IngestState = (typeof IngestStates.values)[number];

export const TrustSignals = asEnum([
  'https',
  'official_domain',
  'domain_age',
  'redirect_chain',
  'reputation',
  'cert_valid',
  'malware_flag',
  'known_publisher',
  'suspicious_pattern',
]);
export type TrustSignal = (typeof TrustSignals.values)[number];

// --- exams -----------------------------------------------------------------

export const ExamModes = asEnum(['practice', 'simulation', 'hardcore', 'boss']);
export type ExamMode = (typeof ExamModes.values)[number];

export const RiskLevels = asEnum(['low', 'moderate', 'high', 'critical']);
export type RiskLevel = (typeof RiskLevels.values)[number];

/** Difficulty ladder from spec §62. Ordered; index order is meaningful. */
export const DifficultyStages = asEnum([
  'foundation',
  'understanding',
  'application',
  'difficult',
  'very_difficult',
  'hardcore',
  'exam',
  'exam_plus',
]);
export type DifficultyStage = (typeof DifficultyStages.values)[number];

// --- learning methods ------------------------------------------------------

export const LearningMethods = asEnum([
  'feynman',
  'sherlock',
  'active_recall',
  'spaced_retrieval',
  'interleaving',
  'elaborative_interrogation',
  'teach_back',
  'problem_first',
  'worked_example_fading',
  'dual_coding',
]);
export type LearningMethodKey = (typeof LearningMethods.values)[number];

// --- gamification ----------------------------------------------------------

export const AchievementKinds = asEnum(['permanent', 'maintainable', 'hidden']);
export type AchievementKind = (typeof AchievementKinds.values)[number];

export const AchievementStates = asEnum(['locked', 'earned', 'lost']);
export type AchievementStateValue = (typeof AchievementStates.values)[number];

export const QuestKinds = asEnum(['main', 'side', 'challenge', 'boss']);
export type QuestKind = (typeof QuestKinds.values)[number];

export const UnlockableKinds = asEnum([
  'theme',
  'companion',
  'environment',
  'cosmetic',
  'effect',
]);
export type UnlockableKind = (typeof UnlockableKinds.values)[number];

// --- system ----------------------------------------------------------------

export const Actors = asEnum(['student', 'system', 'ai']);
export type Actor = (typeof Actors.values)[number];

export const DataClasses = asEnum(['identity', 'derived', 'material']);
export type DataClass = (typeof DataClasses.values)[number];

export const JobStates = asEnum(['queued', 'running', 'succeeded', 'failed', 'dead', 'cancelled']);
export type JobState = (typeof JobStates.values)[number];

/**
 * §13 forbids presenting estimated transit data as live. The distinction is a required field.
 *
 * Ordered best to worst. `observed` is the student's own measured history: not live, not the
 * operator's published timetable, and better than either at answering "when will I get there",
 * because it is the only one that has ever seen this person make this journey.
 */
export const DataFreshness = asEnum(['live', 'observed', 'scheduled', 'estimated', 'unknown']);
export type DataFreshnessValue = (typeof DataFreshness.values)[number];

export const NotificationChannels = asEnum(['in_app', 'push', 'desktop', 'alarm', 'email']);
export type NotificationChannel = (typeof NotificationChannels.values)[number];

export const Severities = asEnum(['info', 'success', 'warning', 'critical']);
export type Severity = (typeof Severities.values)[number];
