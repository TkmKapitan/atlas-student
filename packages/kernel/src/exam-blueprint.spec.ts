/**
 * Blueprint tests.
 *
 * The property under test throughout is that a simulation is a *prediction*. Most of these
 * cases exist to catch the ways a paper stops being one: silently dropping a topic worth a
 * seventh of the marks, drifting to nine questions when ten were asked for, or quietly getting
 * easier because the student is weak.
 */

import { describe, it, expect } from 'vitest';
import type { NodeId, QuestionLevel } from '@atlas/contracts';
import { planExam, type BlueprintTopic } from './exam-blueprint.ts';
import { EXAM_LEVEL_POINTS, EXAM_LEVEL_MINUTES } from './constants.ts';

const node = (n: string): NodeId => n as NodeId;

const topic = (id: string, weight: number, mastery = 0.5): BlueprintTopic => ({
  nodeId: node(id),
  label: id,
  weight,
  mastery,
});

/** A realistic small course: four topics, one of them dominant. */
const COURSE: BlueprintTopic[] = [
  topic('limits', 0.4),
  topic('derivatives', 0.3),
  topic('integrals', 0.2),
  topic('series', 0.1),
];

const plan = (over: Partial<Parameters<typeof planExam>[0]> = {}) =>
  planExam({
    mode: 'simulation',
    topics: COURSE,
    questionCount: 10,
    durationMin: 90,
    stage: 'application',
    ...over,
  });

const countsByTopic = (slots: readonly { nodeId: NodeId }[]): Map<string, number> => {
  const out = new Map<string, number>();
  for (const s of slots) out.set(String(s.nodeId), (out.get(String(s.nodeId)) ?? 0) + 1);
  return out;
};

describe('how many questions, and of what', () => {
  it('produces exactly the number of questions asked for', () => {
    // Rounding each topic's share independently makes a "ten-question paper" sometimes nine
    // and sometimes eleven, which is precisely the kind of drift a predicted grade cannot have.
    for (const count of [1, 3, 7, 10, 13, 20, 25]) {
      expect(plan({ questionCount: count }).slots).toHaveLength(count);
    }
  });

  it('numbers the questions from one, without gaps', () => {
    const { slots } = plan({ questionCount: 12 });
    expect(slots.map((s) => s.ord)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
  });

  it('allocates roughly in proportion to what the exam weights', () => {
    const counts = countsByTopic(plan({ questionCount: 20 }).slots);
    expect(counts.get('limits')).toBe(8);
    expect(counts.get('derivatives')).toBe(6);
    expect(counts.get('integrals')).toBe(4);
    expect(counts.get('series')).toBe(2);
  });

  it('refuses to drop a topic that carries real weight, even from a short paper', () => {
    // A topic worth a fifth of the marks missing from a five-question simulation would make
    // the score useless as a prediction, which is the only thing a simulation is for.
    const { slots, omitted } = plan({ questionCount: 5 });
    const counts = countsByTopic(slots);

    expect(counts.get('limits')).toBeGreaterThan(0);
    expect(counts.get('derivatives')).toBeGreaterThan(0);
    expect(counts.get('integrals')).toBeGreaterThan(0);
    expect(omitted.map((o) => o.label)).not.toContain('integrals');
  });

  it('says which marginal topics it left out rather than rounding them away silently', () => {
    const topics = [topic('big', 0.6), topic('medium', 0.35), topic('tiny', 0.05)];
    const { slots, omitted, coverage } = planExam({
      mode: 'simulation',
      topics,
      questionCount: 3,
      durationMin: 45,
      stage: 'application',
    });

    expect(slots).toHaveLength(3);
    expect(omitted.map((o) => o.label)).toEqual(['tiny']);
    expect(coverage).toBeCloseTo(0.95, 2);
  });

  it('handles a single topic and a single question', () => {
    const { slots } = planExam({
      mode: 'simulation',
      topics: [topic('only', 1)],
      questionCount: 1,
      durationMin: 20,
      stage: 'application',
    });
    expect(slots).toHaveLength(1);
    expect(String(slots[0]!.nodeId)).toBe('only');
  });

  it('returns an empty paper with a reason rather than an exception', () => {
    const blueprint = planExam({
      mode: 'simulation',
      topics: [],
      questionCount: 10,
      durationMin: 90,
      stage: 'application',
    });
    expect(blueprint.slots).toHaveLength(0);
    expect(blueprint.rationale.summary).toMatch(/no topics/i);
  });
});

describe('a simulation mirrors the exam, not the student', () => {
  it('builds the same paper for a strong student and a weak one', () => {
    // The decision the whole file rests on. A paper skewed to weakness under-predicts and one
    // skewed to strength over-predicts; either way the score stops meaning anything.
    const strong = COURSE.map((t) => ({ ...t, mastery: 0.95 }));
    const weak = COURSE.map((t) => ({ ...t, mastery: 0.05 }));

    expect(plan({ topics: strong }).slots).toEqual(plan({ topics: weak }).slots);
  });

  it('does not get easier because the student has not got far up the ladder', () => {
    // The real exam will not lower itself, so neither does a rehearsal of it.
    const early = plan({ stage: 'foundation' });
    const late = plan({ stage: 'exam' });
    expect(early.slots).toEqual(late.slots);
  });

  it('asks harder questions in hardcore than in a simulation', () => {
    const hardest = (levels: readonly QuestionLevel[]) =>
      Math.max(...levels.map((l) => EXAM_LEVEL_POINTS[l]));

    const simulation = plan({ mode: 'simulation', questionCount: 20 });
    const hardcore = plan({ mode: 'hardcore', questionCount: 20 });

    expect(hardest(hardcore.slots.map((s) => s.level))).toBeGreaterThan(
      hardest(simulation.slots.map((s) => s.level)),
    );
    expect(hardcore.totalPoints).toBeGreaterThan(simulation.totalPoints);
  });
});

describe('practice mirrors the student', () => {
  it('gives more questions to the topic with the least evidence behind it', () => {
    const topics = [
      topic('solid', 0.5, 0.95),
      topic('shaky', 0.5, 0.05),
    ];
    const counts = countsByTopic(
      planExam({ mode: 'practice', topics, questionCount: 20, durationMin: 90, stage: 'application' }).slots,
    );

    expect(counts.get('shaky')!).toBeGreaterThan(counts.get('solid')!);
  });

  it('keeps the skew bounded, so the rest of the syllabus is not abandoned', () => {
    const topics = [topic('solid', 0.5, 1), topic('shaky', 0.5, 0)];
    const counts = countsByTopic(
      planExam({ mode: 'practice', topics, questionCount: 20, durationMin: 90, stage: 'application' }).slots,
    );

    // At most 1.6x the exam weight, so a weak topic cannot swallow the paper.
    expect(counts.get('solid')!).toBeGreaterThanOrEqual(7);
  });

  it('will not ask beyond the stage the student has actually reached', () => {
    // A transfer question posed to someone still at the foundation stage measures nothing but
    // their frustration.
    const early = planExam({
      mode: 'practice',
      topics: COURSE,
      questionCount: 20,
      durationMin: 90,
      stage: 'foundation',
    });

    const allowed: QuestionLevel[] = ['foundational', 'basic'];
    expect(early.slots.every((s) => allowed.includes(s.level))).toBe(true);
    // Capping makes the paper easier, never shorter.
    expect(early.slots).toHaveLength(20);
  });

  it('gets harder as the student climbs', () => {
    const hardestOf = (stage: 'foundation' | 'application' | 'exam') =>
      Math.max(
        ...planExam({
          mode: 'practice',
          topics: COURSE,
          questionCount: 20,
          durationMin: 120,
          stage,
        }).slots.map((s) => EXAM_LEVEL_POINTS[s.level]),
      );

    expect(hardestOf('foundation')).toBeLessThan(hardestOf('application'));
    expect(hardestOf('application')).toBeLessThanOrEqual(hardestOf('exam'));
  });
});

describe('the shape of the paper', () => {
  it('runs from easier to harder', () => {
    const points = plan({ questionCount: 20 }).slots.map((s) => EXAM_LEVEL_POINTS[s.level]);
    const sorted = [...points].sort((a, b) => a - b);
    expect(points).toEqual(sorted);
  });

  it('does not put two questions on the same topic back to back within a band', () => {
    // Consecutive questions on one idea let the first carry the second, which inflates the
    // score exactly where it should be measuring independent recall.
    const { slots } = plan({ questionCount: 20 });
    for (let i = 1; i < slots.length; i++) {
      const previous = slots[i - 1]!;
      const current = slots[i]!;
      if (previous.level === current.level) {
        expect(String(previous.nodeId)).not.toBe(String(current.nodeId));
      }
    }
  });

  it('keeps marks and minutes agreeing with the difficulty ladder', () => {
    // The ladder declares itself ordered and calls that order meaningful. A level it calls
    // harder must not be worth fewer marks or less time — an earlier version of this table had
    // `exam` above `very_difficult` on the ladder and below it on marks, which produced a paper
    // whose difficulty curve and mark scheme pointed in opposite directions.
    const ladder: QuestionLevel[] = [
      'foundational',
      'basic',
      'intermediate',
      'difficult',
      'very_difficult',
      'exam',
      'extreme',
      'transfer',
    ];
    for (let i = 1; i < ladder.length; i++) {
      expect(EXAM_LEVEL_POINTS[ladder[i]!]).toBeGreaterThanOrEqual(EXAM_LEVEL_POINTS[ladder[i - 1]!]);
      expect(EXAM_LEVEL_MINUTES[ladder[i]!]).toBeGreaterThanOrEqual(EXAM_LEVEL_MINUTES[ladder[i - 1]!]);
    }
  });

  it('costs marks and minutes according to difficulty', () => {
    const { slots, totalPoints, estMinutes } = plan({ questionCount: 10 });
    expect(totalPoints).toBe(slots.reduce((sum, s) => sum + EXAM_LEVEL_POINTS[s.level], 0));
    expect(estMinutes).toBeCloseTo(
      slots.reduce((sum, s) => sum + EXAM_LEVEL_MINUTES[s.level], 0),
      3,
    );
  });

  it('reports a paper that will not fit its own time limit instead of trimming it', () => {
    // A fact the student is entitled to before they sit it, not a discovery at minute eighty-five.
    const tight = plan({ questionCount: 20, durationMin: 30 });
    expect(tight.slots).toHaveLength(20);
    expect(tight.overrunMin).toBeGreaterThan(0);

    const roomy = plan({ questionCount: 5, durationMin: 180 });
    expect(roomy.overrunMin).toBe(0);
  });
});

describe('the same syllabus always produces the same paper', () => {
  it('is deterministic', () => {
    expect(plan({ questionCount: 17 })).toEqual(plan({ questionCount: 17 }));
  });

  it('does not depend on the order the topics arrive in', () => {
    const forwards = countsByTopic(plan({ questionCount: 20 }).slots);
    const backwards = countsByTopic(plan({ topics: [...COURSE].reverse(), questionCount: 20 }).slots);
    expect([...forwards.entries()].sort()).toEqual([...backwards.entries()].sort());
  });

  it('caps an absurd request rather than building a paper nobody can sit', () => {
    expect(plan({ questionCount: 5000 }).slots.length).toBeLessThanOrEqual(60);
  });
});
