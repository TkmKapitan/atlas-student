import { describe, it, expect } from 'vitest';
import {
  instant,
  asId,
  type Evidence,
  type Dimension,
  type QuestionLevel,
  type AttemptMode,
  type IsoInstant,
  type NodeId,
} from '@atlas/contracts';
import {
  emptyMastery,
  applyEvidence,
  evidenceWeight,
  reliabilityOf,
  projectRetention,
  projectComposite,
} from './mastery.ts';
import { RELIABILITY_K, MIN_GRADING_CONFIDENCE } from './constants.ts';

const NODE = asId<'NodeId'>('a1b2c3d4-0000-7000-8000-000000000001') as NodeId;
const T0 = instant('2026-09-03T09:00:00.000Z');

const ev = (over: Partial<Evidence> = {}): Evidence => ({
  nodeId: NODE,
  dimension: 'application' as Dimension,
  score: 1,
  level: 'intermediate' as QuestionLevel,
  mode: 'practice' as AttemptMode,
  confidence: 0.95,
  observedAt: T0,
  durationMs: 300_000,
  expectedMs: 300_000,
  ...over,
});

const days = (n: number): IsoInstant =>
  instant(Date.parse(T0) + n * 86_400_000) as IsoInstant;

/** Feed `n` identical pieces of evidence, one per day. */
function feed(n: number, over: Partial<Evidence> = {}) {
  let state = emptyMastery(NODE);
  for (let i = 0; i < n; i++) {
    const at = days(i);
    state = applyEvidence(state, ev({ ...over, observedAt: at }), at).state;
  }
  return state;
}

describe('the reliability gate (§20)', () => {
  it('caps a single perfect attempt at 0.25 composite', () => {
    // The headline requirement: one correct answer must never be enough to declare mastery.
    // This is arithmetic, not a prompt instruction — no model can assert around it.
    const after = applyEvidence(emptyMastery(NODE), ev(), T0);
    expect(after.applied).toBe(true);
    expect(after.state.composite).toBeLessThanOrEqual(0.25);
  });

  it('follows the documented reliability curve', () => {
    for (const [n, expected] of [
      [1, 0.25],
      [3, 0.5],
      [8, 0.727],
      [20, 0.87],
      [50, 0.943],
    ] as const) {
      expect(reliabilityOf(n)).toBeCloseTo(expected, 2);
    }
    expect(reliabilityOf(0)).toBe(0);
    expect(RELIABILITY_K).toBe(3);
  });

  it('requires sustained, varied, difficult evidence to reach high mastery', () => {
    // A perfect student answering only easy questions in one dimension stays capped, because
    // the composite weights six dimensions and only one of them is being fed.
    const easyOnly = feed(30, { level: 'basic', score: 1 });
    expect(easyOnly.composite).toBeLessThan(0.35);

    // Spread perfect performance across all six dimensions at exam level and it climbs.
    let broad = emptyMastery(NODE);
    const dims: Dimension[] = [
      'recall',
      'understanding',
      'application',
      'problem_solving',
      'transfer',
      'retention',
    ];
    for (let i = 0; i < 60; i++) {
      const at = days(i * 0.2);
      broad = applyEvidence(
        broad,
        ev({ dimension: dims[i % dims.length]!, level: 'exam', observedAt: at }),
        at,
      ).state;
    }
    expect(broad.composite).toBeGreaterThan(0.85);
  });

  it('never leaves the unit interval, for any input', () => {
    const levels: QuestionLevel[] = ['foundational', 'intermediate', 'exam', 'extreme'];
    const modes: AttemptMode[] = ['practice', 'sra', 'exam', 'repair', 'diagnostic'];
    let state = emptyMastery(NODE);
    for (let i = 0; i < 300; i++) {
      const at = days(i * 0.37);
      state = applyEvidence(
        state,
        ev({
          score: (i * 37) % 101 / 100,
          level: levels[i % levels.length]!,
          mode: modes[i % modes.length]!,
          confidence: 0.5 + ((i * 13) % 50) / 100,
          observedAt: at,
        }),
        at,
      ).state;
      expect(state.composite).toBeGreaterThanOrEqual(0);
      expect(state.composite).toBeLessThanOrEqual(1);
      expect(state.consistency).toBeGreaterThanOrEqual(0);
      expect(state.consistency).toBeLessThanOrEqual(1);
    }
  });
});

describe('evidence weighting (§1)', () => {
  it('weights harder questions and exam conditions more', () => {
    const base = evidenceWeight(ev({ level: 'intermediate', mode: 'practice' }), T0);
    expect(evidenceWeight(ev({ level: 'extreme', mode: 'practice' }), T0)).toBeGreaterThan(base);
    expect(evidenceWeight(ev({ level: 'foundational', mode: 'practice' }), T0)).toBeLessThan(base);
    // Exam evidence counts most; repair-mode counts least — the student was just taught it.
    expect(evidenceWeight(ev({ mode: 'exam' }), T0)).toBeGreaterThan(
      evidenceWeight(ev({ mode: 'practice' }), T0),
    );
    expect(evidenceWeight(ev({ mode: 'repair' }), T0)).toBeLessThan(
      evidenceWeight(ev({ mode: 'practice' }), T0),
    );
  });

  it('decays old evidence on a 45-day half-life', () => {
    const now = days(45);
    expect(evidenceWeight(ev({ observedAt: T0 }), now)).toBeCloseTo(
      evidenceWeight(ev({ observedAt: now }), now) / 2,
      3,
    );
  });

  it('ignores evidence below the confidence threshold entirely', () => {
    // A blurry photo the OCR could not read must not silently rewrite the student model (§60).
    const state = feed(5);
    const after = applyEvidence(state, ev({ score: 0, confidence: 0.3 }), days(5));
    expect(after.applied).toBe(false);
    expect(after.skipReason).toBe('low_confidence');
    expect(after.state).toBe(state); // unchanged, not merely equal
    expect(after.delta).toBe(0);
    expect(after.rationale.summary).toMatch(/below the .* threshold/);
  });

  it('applies evidence exactly at the threshold', () => {
    const after = applyEvidence(emptyMastery(NODE), ev({ confidence: MIN_GRADING_CONFIDENCE }), T0);
    expect(after.applied).toBe(true);
  });
});

describe('monotonicity and responsiveness', () => {
  it('is monotone in the evidence score', () => {
    const base = feed(6, { score: 0.5 });
    const worse = applyEvidence(base, ev({ score: 0.0 }), days(6));
    const same = applyEvidence(base, ev({ score: 0.5 }), days(6));
    const better = applyEvidence(base, ev({ score: 1.0 }), days(6));
    expect(worse.state.composite).toBeLessThan(same.state.composite);
    expect(same.state.composite).toBeLessThan(better.state.composite);
  });

  it('lets a long-stale belief be overwritten by new evidence', () => {
    // A topic untouched for a year should update almost entirely from the next attempt;
    // a topic drilled last week should not swing on one bad morning.
    const drilled = feed(10, { score: 1 });
    const badDayNow = applyEvidence(drilled, ev({ score: 0 }), days(10));
    const badDayMuchLater = applyEvidence(drilled, ev({ score: 0, observedAt: days(400) }), days(400));

    const dropNow = drilled.dimensions.application.value - badDayNow.state.dimensions.application.value;
    const dropLater =
      drilled.dimensions.application.value - badDayMuchLater.state.dimensions.application.value;
    expect(dropLater).toBeGreaterThan(dropNow);
  });

  it('penalises inconsistency', () => {
    const steady = feed(10, { score: 0.7 });
    let erratic = emptyMastery(NODE);
    for (let i = 0; i < 10; i++) {
      const at = days(i);
      erratic = applyEvidence(erratic, ev({ score: i % 2 === 0 ? 1 : 0.4, observedAt: at }), at).state;
    }
    // Same mean, different volatility. The erratic student is not equally masterful.
    expect(erratic.consistency).toBeLessThan(steady.consistency);
    expect(erratic.composite).toBeLessThan(steady.composite);
  });
});

describe('integrity flag (§59)', () => {
  it('flags a run that is both perfect and far too fast', () => {
    const suspicious = feed(9, { score: 1, durationMs: 20_000, expectedMs: 300_000 });
    expect(suspicious.integrityFlag).toBe('anomalous');
    // Capped, not accused: reliability contribution is limited pending verification.
    const honest = feed(9, { score: 1, durationMs: 280_000, expectedMs: 300_000 });
    expect(honest.integrityFlag).toBe('normal');
    expect(suspicious.composite).toBeLessThan(honest.composite);
  });

  it('does not flag genuine speed alone, or genuine excellence alone', () => {
    expect(feed(9, { score: 0.8, durationMs: 20_000, expectedMs: 300_000 }).integrityFlag).toBe(
      'normal',
    );
    expect(feed(9, { score: 1, durationMs: 300_000, expectedMs: 300_000 }).integrityFlag).toBe(
      'normal',
    );
  });

  it('needs a long enough run before judging', () => {
    expect(feed(4, { score: 1, durationMs: 10_000, expectedMs: 300_000 }).integrityFlag).toBe(
      'normal',
    );
  });
});

describe('retention projection', () => {
  it('decays toward zero as time passes without review', () => {
    const reviewed = T0;
    const r0 = projectRetention(10, reviewed, T0);
    const r10 = projectRetention(10, reviewed, days(10));
    const r100 = projectRetention(10, reviewed, days(100));
    expect(r0).toBeCloseTo(1, 6);
    expect(r10).toBeLessThan(r0);
    expect(r100).toBeLessThan(r10);
    expect(r100).toBeGreaterThan(0);
  });

  it('hits ~0.9 retrievability after exactly one stability period', () => {
    // That is the definition of stability in FSRS, so it is worth pinning down.
    expect(projectRetention(21, T0, days(21))).toBeCloseTo(0.9, 2);
  });

  it('reports zero for an item that has never been reviewed', () => {
    expect(projectRetention(10, null, T0)).toBe(0);
    expect(projectRetention(0, T0, T0)).toBe(0);
  });

  it('projects mastery forward to an exam date, not just today', () => {
    // Knowing something perfectly today and having it decay by the 14th is not readiness.
    const state = feed(20, { dimension: 'retention', score: 1 });
    const atExam = projectComposite(state, projectRetention(5, T0, days(30)));
    expect(atExam).toBeLessThan(state.composite);
  });
});
