/**
 * Building the paper (spec §30–§32).
 *
 * One decision shapes everything else here, and it is the difference between a simulation
 * that predicts a grade and one that flatters or frightens:
 *
 *   **A simulation mirrors the exam. Practice mirrors the student.**
 *
 * It is tempting to build every paper out of the topics the student is weakest on — that is,
 * after all, where the learning is. But a simulation weighted by weakness returns a score that
 * systematically under-predicts the real exam, and one weighted by strength over-predicts. In
 * both cases the number stops being a prediction, which is the only reason to sit a simulation
 * at all. So `simulation` and `hardcore` allocate strictly by the exam's own topic weighting,
 * and only `practice` skews toward what is weak.
 *
 * The same logic governs difficulty. Practice is capped at the stage the student has actually
 * reached, because a transfer question posed to someone still at the foundation stage measures
 * nothing but their frustration. A simulation is *not* capped: the real exam will not lower
 * itself to meet them, so neither does this.
 *
 * Everything below is arithmetic on the inputs. No model chooses a topic, a difficulty or a
 * mark, because the resulting score has to mean the same thing every time it is produced.
 */

import {
  DifficultyStages,
  QuestionLevels,
  rationale,
  type ExamMode,
  type QuestionLevel,
  type DifficultyStage,
  type NodeId,
  type Rationale,
} from '@atlas/contracts';
import {
  EXAM_LEVEL_MIX,
  EXAM_LEVEL_MINUTES,
  EXAM_LEVEL_POINTS,
  EXAM_MIN_TOPIC_WEIGHT,
  EXAM_PRACTICE_WEAKNESS_PULL,
  STAGE_LEVEL_CAP,
} from './constants.ts';
import { clamp, round } from './math.ts';

export interface BlueprintTopic {
  readonly nodeId: NodeId;
  readonly label: string;
  /** Share of the real exam. Normalised internally, so any positive scale works. */
  readonly weight: number;
  /** 0..1. Steers practice only; a simulation ignores it entirely. */
  readonly mastery: number;
}

export interface BlueprintInput {
  readonly mode: ExamMode;
  readonly topics: readonly BlueprintTopic[];
  readonly questionCount: number;
  readonly durationMin: number;
  /** How far up the difficulty ladder the student has actually got. Caps practice only. */
  readonly stage: DifficultyStage;
}

export interface BlueprintSlot {
  readonly ord: number;
  readonly nodeId: NodeId;
  readonly level: QuestionLevel;
  readonly points: number;
  readonly estMinutes: number;
}

export interface Blueprint {
  readonly slots: readonly BlueprintSlot[];
  readonly totalPoints: number;
  readonly estMinutes: number;
  /** Minutes by which the paper exceeds its own time limit. Reported, never silently trimmed. */
  readonly overrunMin: number;
  /** Share of the exam's weight this paper actually covers, 0..1. */
  readonly coverage: number;
  /** Topics that earned no slot, because the paper is shorter than the syllabus. */
  readonly omitted: readonly { nodeId: NodeId; label: string; weight: number }[];
  readonly rationale: Rationale;
}

/** The most questions one paper may hold. Past this it is a question bank, not an exam. */
const MAX_QUESTIONS = 60;

export function planExam(input: BlueprintInput): Blueprint {
  const count = Math.max(1, Math.min(MAX_QUESTIONS, Math.trunc(input.questionCount)));
  const mirrorsTheExam = input.mode !== 'practice';

  const eligible = input.topics.filter((t) => t.weight > 0);
  if (eligible.length === 0) {
    return empty('there are no topics with any weight to build a paper from');
  }

  // Practice pulls toward weakness; a simulation does not. `EXAM_PRACTICE_WEAKNESS_PULL` bounds
  // how far it can pull, so even practice keeps some contact with what the exam will ask.
  const weighted = eligible.map((topic) => ({
    topic,
    weight: mirrorsTheExam
      ? topic.weight
      : topic.weight * (1 + EXAM_PRACTICE_WEAKNESS_PULL * (1 - clamp(topic.mastery))),
  }));

  const allocation = allocate(weighted, count);

  const totalWeight = eligible.reduce((sum, t) => sum + t.weight, 0);
  const covered = allocation
    .filter((a) => a.count > 0)
    .reduce((sum, a) => sum + a.topic.weight, 0);
  const omitted = allocation
    .filter((a) => a.count === 0)
    .map((a) => ({ nodeId: a.topic.nodeId, label: a.topic.label, weight: round(a.topic.weight / totalWeight, 3) }));

  // Practice may not ask beyond where the student has reached; the real exam will, so a
  // simulation does too.
  const cap = mirrorsTheExam ? null : STAGE_LEVEL_CAP[input.stage];
  const mix = EXAM_LEVEL_MIX[input.mode];

  // Build per topic, then interleave, so the paper does not run through one topic at a time —
  // consecutive questions on the same idea let one recall carry the next, which inflates the
  // score exactly where it should be measuring independently.
  const byTopic = allocation
    .filter((a) => a.count > 0)
    .map((a) => ({
      nodeId: a.topic.nodeId,
      levels: allocateLevels(a.count, mix, cap),
    }));

  const slots = interleave(byTopic).map((slot, index) => ({
    ord: index + 1,
    nodeId: slot.nodeId,
    level: slot.level,
    points: EXAM_LEVEL_POINTS[slot.level],
    estMinutes: EXAM_LEVEL_MINUTES[slot.level],
  }));

  const estMinutes = slots.reduce((sum, s) => sum + s.estMinutes, 0);
  const totalPoints = slots.reduce((sum, s) => sum + s.points, 0);
  const coverage = totalWeight === 0 ? 0 : clamp(covered / totalWeight);

  return {
    slots,
    totalPoints,
    estMinutes: round(estMinutes, 1),
    // A paper that cannot be finished in its own time limit is a fact the student is entitled
    // to before they sit it, not a discovery they make at minute eighty-five.
    overrunMin: round(Math.max(0, estMinutes - input.durationMin), 1),
    coverage: round(coverage, 3),
    omitted,
    rationale: rationale(
      mirrorsTheExam
        ? `${slots.length} questions allocated across ${byTopic.length} topics by the exam's own weighting, covering ${Math.round(coverage * 100)}% of it`
        : `${slots.length} practice questions, weighted toward the topics with the least evidence behind them`,
      [
        { name: 'topics covered', value: coverage, weight: 0.5 },
        { name: 'time fit', value: input.durationMin === 0 ? 0 : clamp(estMinutes / input.durationMin), weight: 0.3 },
        { name: 'questions', value: slots.length / count, weight: 0.2 },
      ],
    ),
  };
}

// --- allocation --------------------------------------------------------------

interface Allocated {
  readonly topic: BlueprintTopic;
  count: number;
}

/**
 * Largest remainder, so the counts sum to exactly the number asked for.
 *
 * Rounding each share independently loses or gains questions depending on the topic mix, which
 * would make a "10-question paper" sometimes nine and sometimes eleven. Ties break on weight
 * and then on node id, so the same syllabus always produces the same paper.
 */
function allocate(
  weighted: readonly { topic: BlueprintTopic; weight: number }[],
  count: number,
): Allocated[] {
  const total = weighted.reduce((sum, w) => sum + w.weight, 0);
  if (total <= 0) return weighted.map((w) => ({ topic: w.topic, count: 0 }));

  const shares = weighted.map((w) => {
    const exact = (w.weight / total) * count;
    return { topic: w.topic, weight: w.weight, floor: Math.floor(exact), remainder: exact - Math.floor(exact) };
  });

  let remaining = count - shares.reduce((sum, s) => sum + s.floor, 0);
  const order = [...shares].sort(
    (a, b) =>
      b.remainder - a.remainder ||
      b.weight - a.weight ||
      String(a.topic.nodeId).localeCompare(String(b.topic.nodeId)),
  );

  const counts = new Map(shares.map((s) => [s.topic.nodeId, s.floor]));
  for (const share of order) {
    if (remaining <= 0) break;
    counts.set(share.topic.nodeId, (counts.get(share.topic.nodeId) ?? 0) + 1);
    remaining--;
  }

  // A topic that carries real weight and got nothing takes a question from the largest holder.
  // Below the threshold it is genuinely marginal and dropping it is the honest outcome — which
  // is why it is reported in `omitted` rather than quietly rounded away.
  const significant = shares.filter(
    (s) => s.weight / total >= EXAM_MIN_TOPIC_WEIGHT && (counts.get(s.topic.nodeId) ?? 0) === 0,
  );
  for (const share of significant) {
    const donor = [...counts.entries()]
      .filter(([, n]) => n > 1)
      .sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))[0];
    if (!donor) break;
    counts.set(donor[0], donor[1] - 1);
    counts.set(share.topic.nodeId, 1);
  }

  return shares.map((s) => ({ topic: s.topic, count: counts.get(s.topic.nodeId) ?? 0 }));
}

/**
 * Spread one topic's questions across the difficulty mix.
 *
 * Largest remainder again, then a guarantee that a single-question topic gets the mix's modal
 * level rather than whichever one happened to round up.
 */
function allocateLevels(
  count: number,
  mix: Readonly<Partial<Record<QuestionLevel, number>>>,
  cap: QuestionLevel | null,
): QuestionLevel[] {
  const capIndex = cap === null ? QuestionLevels.values.length - 1 : QuestionLevels.values.indexOf(cap);

  // Levels above the cap fold their share into the hardest level still allowed, so capping
  // makes a paper easier without making it shorter.
  const folded = new Map<QuestionLevel, number>();
  for (const [level, share] of Object.entries(mix) as [QuestionLevel, number][]) {
    const index = QuestionLevels.values.indexOf(level);
    const target = index <= capIndex ? level : QuestionLevels.values[capIndex]!;
    folded.set(target, (folded.get(target) ?? 0) + share);
  }

  const entries = [...folded.entries()].sort(
    (a, b) => QuestionLevels.values.indexOf(a[0]) - QuestionLevels.values.indexOf(b[0]),
  );
  const total = entries.reduce((sum, [, share]) => sum + share, 0);
  if (total <= 0 || entries.length === 0) return Array.from({ length: count }, () => 'intermediate');

  if (count === 1) {
    const modal = entries.reduce((best, entry) => (entry[1] > best[1] ? entry : best));
    return [modal[0]];
  }

  const shares = entries.map(([level, share]) => {
    const exact = (share / total) * count;
    return { level, share, floor: Math.floor(exact), remainder: exact - Math.floor(exact) };
  });

  let remaining = count - shares.reduce((sum, s) => sum + s.floor, 0);
  const counts = new Map(shares.map((s) => [s.level, s.floor]));
  for (const share of [...shares].sort((a, b) => b.remainder - a.remainder || b.share - a.share)) {
    if (remaining <= 0) break;
    counts.set(share.level, (counts.get(share.level) ?? 0) + 1);
    remaining--;
  }

  const out: QuestionLevel[] = [];
  for (const { level } of shares) {
    for (let i = 0; i < (counts.get(level) ?? 0); i++) out.push(level);
  }
  return out;
}

/**
 * Order the paper: easiest band first, topics rotated within each band.
 *
 * Easy-to-hard is how most real papers are built and it is the ordering a student's own timing
 * strategy assumes. Rotating topics within a band keeps two questions on the same idea apart,
 * so the second is answered from knowledge rather than from the first one still being on screen.
 */
function interleave(
  byTopic: readonly { nodeId: NodeId; levels: readonly QuestionLevel[] }[],
): { nodeId: NodeId; level: QuestionLevel }[] {
  const bands = new Map<QuestionLevel, { nodeId: NodeId }[]>();
  for (const topic of byTopic) {
    for (const level of topic.levels) {
      const band = bands.get(level);
      if (band) band.push({ nodeId: topic.nodeId });
      else bands.set(level, [{ nodeId: topic.nodeId }]);
    }
  }

  const out: { nodeId: NodeId; level: QuestionLevel }[] = [];
  for (const level of QuestionLevels.values) {
    const band = bands.get(level);
    if (!band) continue;

    // Round-robin by topic within the band.
    const queues = new Map<NodeId, number>();
    for (const item of band) queues.set(item.nodeId, (queues.get(item.nodeId) ?? 0) + 1);

    while ([...queues.values()].some((n) => n > 0)) {
      for (const [nodeId, n] of queues) {
        if (n <= 0) continue;
        out.push({ nodeId, level });
        queues.set(nodeId, n - 1);
      }
    }
  }
  return out;
}

function empty(reason: string): Blueprint {
  return {
    slots: [],
    totalPoints: 0,
    estMinutes: 0,
    overrunMin: 0,
    coverage: 0,
    omitted: [],
    rationale: rationale(reason, []),
  };
}

/** The stages, in order, so a caller can compare two without knowing the list. */
export const stageRank = (stage: DifficultyStage): number => DifficultyStages.values.indexOf(stage);
