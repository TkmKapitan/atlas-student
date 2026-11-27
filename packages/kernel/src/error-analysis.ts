/**
 * Error engine (LEARNING_ENGINE §5).
 *
 * The product's central idea lives here: find the **first invalid step**, not the wrong final
 * answer. A student who sets up a correct integral and then drops a minus sign has a different
 * problem from one who chose the wrong technique, and treating both as "got it wrong" is how
 * study tools waste months.
 *
 * Classification is deterministic wherever the evidence supports it — timing, step validity,
 * and which knowledge-graph node the broken step belongs to are all measurable. AI is only
 * needed for the genuinely interpretive part: *which principle* was misapplied. And `unknown`
 * is a legitimate terminal state; the engine never forces a category to look decisive (§60).
 */

import {
  type ErrorType,
  type ErrorSeverity,
  type NodeId,
  type AttemptMode,
  type QuestionLevel,
  type Rationale,
  type IsoInstant,
  rationale,
} from '@atlas/contracts';
import { clamp, round } from './math.ts';

export interface AttemptStep {
  readonly ord: number;
  /** null when the grader could not decide — do not guess. */
  readonly isValid: boolean | null;
  /** Node this step exercises, when identifiable. */
  readonly nodeId?: NodeId;
  readonly text?: string;
}

export interface AttemptFacts {
  readonly targetNodeId: NodeId;
  readonly level: QuestionLevel;
  readonly mode: AttemptMode;
  readonly steps: readonly AttemptStep[];
  readonly durationMs: number;
  readonly expectedMs: number;
  /** 0..1. Below 1 with valid steps throughout usually means an arithmetic slip. */
  readonly score: number;
  readonly finalAnswerCorrect: boolean;
  /** Student's stated confidence, for calibration. */
  readonly selfConfidence?: number;
  readonly observedAt: IsoInstant;
}

export interface GraphFacts {
  /** Prerequisites of the target node, transitively. */
  readonly prerequisites: ReadonlySet<NodeId>;
  /** Current composite mastery per node, for judging whether a gap is real. */
  readonly mastery: ReadonlyMap<NodeId, number>;
  /** Whether the student has previously succeeded on this node in a familiar framing. */
  readonly masteredInFamiliarFraming?: boolean;
}

export interface ErrorAnalysis {
  readonly errorType: ErrorType;
  readonly severity: ErrorSeverity;
  readonly nodeId: NodeId;
  /** Set when the first invalid step belongs to a prerequisite rather than the target. */
  readonly prerequisiteNodeId: NodeId | null;
  readonly firstWrongStep: number | null;
  readonly underTimePressure: boolean;
  /** How much of this the engine derived itself, versus needing interpretation. */
  readonly confidence: number;
  readonly detectedBy: 'kernel';
  readonly rationale: Rationale;
  /** True when an AI pass would add real information — used to decide whether to spend one. */
  readonly needsInterpretation: boolean;
}

/** Fast relative to expectation, and wrong, is the signature of carelessness. */
const CARELESS_SPEED_RATIO = 0.4;
/** Slow relative to expectation, under exam conditions, points at time pressure. */
const PRESSURE_SPEED_RATIO = 1.5;

export function analyseAttempt(attempt: AttemptFacts, graph: GraphFacts): ErrorAnalysis {
  const speed = attempt.expectedMs > 0 ? attempt.durationMs / attempt.expectedMs : 1;
  const firstInvalid = attempt.steps.find((s) => s.isValid === false) ?? null;
  const anyUndecided = attempt.steps.some((s) => s.isValid === null);
  const allValid =
    attempt.steps.length > 0 && attempt.steps.every((s) => s.isValid === true);

  // A correct answer is not automatically a non-event: under exam mode, a correct answer that
  // took far too long is a real finding, because the exam has a clock.
  if (attempt.finalAnswerCorrect && attempt.score >= 0.99) {
    if (attempt.mode === 'exam' && speed > PRESSURE_SPEED_RATIO) {
      return build('time_pressure', 'minor', attempt, graph, null, null, 0.75, speed, [
        'Answer was correct but took far longer than the exam allows.',
      ]);
    }
    return build('unknown', 'minor', attempt, graph, null, null, 0, speed, []);
  }

  // The first invalid step is the anchor for everything below.
  const stepNode = firstInvalid?.nodeId ?? null;
  const isPrerequisite = stepNode !== null && graph.prerequisites.has(stepNode);
  const prereqMastery = stepNode !== null ? (graph.mastery.get(stepNode) ?? 0) : 1;

  // 1. Prerequisite gap — the highest-value diagnosis, because it redirects the whole plan.
  if (isPrerequisite && prereqMastery < 0.7) {
    return build(
      'prerequisite_gap',
      prereqMastery < 0.4 ? 'critical' : 'severe',
      attempt,
      graph,
      firstInvalid?.ord ?? null,
      stepNode,
      0.85,
      speed,
      [
        `First invalid step is on a prerequisite (mastery ${round(prereqMastery, 2)}).`,
        'The target topic is not the real problem.',
      ],
    );
  }

  // 2. Every step valid but the answer is wrong: the method held, the arithmetic did not.
  if (allValid && !attempt.finalAnswerCorrect) {
    const careless = speed < CARELESS_SPEED_RATIO;
    return build(
      careless ? 'careless' : 'calculation',
      'minor',
      attempt,
      graph,
      null,
      null,
      0.8,
      speed,
      careless
        ? ['All reasoning steps are valid; the answer is wrong and the attempt was unusually fast.']
        : ['All reasoning steps are valid; the error is in execution, not method.'],
    );
  }

  // 3. Transfer failure — known in a familiar framing, fails in a novel one.
  if (
    graph.masteredInFamiliarFraming &&
    (attempt.level === 'transfer' || attempt.level === 'extreme')
  ) {
    return build('transfer_failure', 'moderate', attempt, graph, firstInvalid?.ord ?? null, null, 0.7, speed, [
      'Topic is solid in familiar framing but breaks in an unfamiliar one.',
    ]);
  }

  // 4. Time pressure — correct method, ran out of road, only meaningful under exam conditions.
  if (attempt.mode === 'exam' && speed > PRESSURE_SPEED_RATIO && attempt.score > 0.4) {
    return build('time_pressure', 'moderate', attempt, graph, firstInvalid?.ord ?? null, null, 0.7, speed, [
      'Substantial partial credit, but far over the expected time under exam conditions.',
    ]);
  }

  // 5. Failed at the very first step: nothing was retrieved to begin with.
  if (firstInvalid?.ord === 1 && attempt.score < 0.2) {
    return build('recall_failure', 'severe', attempt, graph, 1, null, 0.6, speed, [
      'The attempt broke down at the first step with almost no credit.',
    ]);
  }

  // 6. Partial understanding — got somewhere, then broke.
  if (firstInvalid && attempt.score >= 0.3) {
    return build(
      'partial_understanding',
      'moderate',
      attempt,
      graph,
      firstInvalid.ord,
      isPrerequisite ? stepNode : null,
      0.55,
      speed,
      ['Reasoning was sound up to a point and then broke down.'],
    );
  }

  // 7. Something is wrong and the evidence does not say what. Say so.
  return build(
    'unknown',
    attempt.score < 0.2 ? 'severe' : 'moderate',
    attempt,
    graph,
    firstInvalid?.ord ?? null,
    null,
    anyUndecided ? 0.25 : 0.35,
    speed,
    anyUndecided
      ? ['Some steps could not be judged, so the root cause is undetermined.']
      : ['The available evidence does not identify a specific cause.'],
  );
}

function build(
  errorType: ErrorType,
  severity: ErrorSeverity,
  attempt: AttemptFacts,
  graph: GraphFacts,
  firstWrongStep: number | null,
  prerequisiteNodeId: NodeId | null,
  confidence: number,
  speed: number,
  notes: readonly string[],
): ErrorAnalysis {
  const underTimePressure = attempt.mode === 'exam' && speed > PRESSURE_SPEED_RATIO;

  // An AI pass is worth spending only when the deterministic signal is weak but there is
  // something to interpret — not on a clean arithmetic slip, and not on a correct answer.
  const needsInterpretation =
    errorType === 'unknown' || (confidence < 0.7 && errorType !== 'careless');

  return {
    errorType,
    severity,
    nodeId: attempt.targetNodeId,
    prerequisiteNodeId,
    firstWrongStep,
    underTimePressure,
    confidence: round(clamp(confidence)),
    detectedBy: 'kernel',
    needsInterpretation,
    rationale: rationale(
      [
        `Classified as "${errorType}" (${severity}).`,
        ...notes,
        `Score ${round(attempt.score, 2)}, ${round(speed, 2)}× expected time.`,
      ].join(' '),
      [
        { name: 'score', value: attempt.score, weight: 1 },
        { name: 'speedRatio', value: round(speed, 3), weight: 1 },
        { name: 'firstWrongStep', value: firstWrongStep ?? 0, weight: 1 },
        { name: 'prerequisiteMastery', value: prerequisiteNodeId ? (graph.mastery.get(prerequisiteNodeId) ?? 0) : 1, weight: 1 },
      ],
    ),
  };
}

// --- confidence calibration --------------------------------------------------

/**
 * How well the student's stated confidence tracks their actual performance.
 *
 * Worth measuring because miscalibration is directly actionable in a way raw accuracy is not:
 * a student who is confidently wrong needs different intervention from one who is correct but
 * doesn't trust it, and neither shows up in a score.
 */
export interface Calibration {
  readonly samples: number;
  /** Mean(confidence) − mean(score). Positive = overconfident. */
  readonly bias: number;
  readonly label: 'overconfident' | 'well_calibrated' | 'underconfident' | 'insufficient_data';
  /** Attempts that were confidently wrong — the most dangerous category before an exam. */
  readonly confidentlyWrong: number;
}

export function calibration(
  history: readonly { selfConfidence?: number; score: number }[],
): Calibration {
  const withConfidence = history.filter(
    (h): h is { selfConfidence: number; score: number } => typeof h.selfConfidence === 'number',
  );
  if (withConfidence.length < 5) {
    return { samples: withConfidence.length, bias: 0, label: 'insufficient_data', confidentlyWrong: 0 };
  }
  const bias =
    withConfidence.reduce((a, h) => a + (h.selfConfidence - h.score), 0) / withConfidence.length;
  const confidentlyWrong = withConfidence.filter((h) => h.selfConfidence >= 0.8 && h.score < 0.5).length;

  return {
    samples: withConfidence.length,
    bias: round(bias, 3),
    label: bias > 0.15 ? 'overconfident' : bias < -0.15 ? 'underconfident' : 'well_calibrated',
    confidentlyWrong,
  };
}
