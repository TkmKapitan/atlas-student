import { describe, it, expect } from 'vitest';
import { instant, asId, type IsoInstant, type NodeId, type Tier } from '@atlas/contracts';
import { assessTier, examProximity, scoreOf, computeFactors, type TierInput } from './tier.ts';
import { TIER_D_MIN_COMPOSITE, TIER_D_MIN_EVIDENCE } from './constants.ts';

const NODE = asId<'NodeId'>('a1b2c3d4-0000-7000-8000-000000000002') as NodeId;
const T0 = instant('2026-09-03T09:00:00.000Z');
const at = (days: number): IsoInstant => instant(Date.parse(T0) + days * 86_400_000) as IsoInstant;

const input = (over: Partial<TierInput> = {}): TierInput => ({
  nodeId: NODE,
  composite: 0.5,
  effectiveEvidence: 10,
  examRelevance: 0.5,
  examAt: null,
  retrievabilitySoon: 0.8,
  errorRate: 0.2,
  prerequisiteCentrality: 0.3,
  difficulty: 0.5,
  compositeBefore: null,
  previousTier: null,
  ...over,
});

describe('exam proximity', () => {
  it('follows the documented step curve', () => {
    expect(examProximity(at(2), T0)).toBe(1.0);
    expect(examProximity(at(5), T0)).toBe(0.85);
    expect(examProximity(at(10), T0)).toBe(0.65);
    expect(examProximity(at(20), T0)).toBe(0.45);
    expect(examProximity(at(45), T0)).toBe(0.25);
    expect(examProximity(at(120), T0)).toBe(0.1);
  });

  it('treats an unknown exam date as distant pressure, not zero pressure', () => {
    // A course with an unscheduled final is not risk-free, it is merely unscheduled (§34).
    expect(examProximity(null, T0)).toBe(0.1);
    expect(examProximity(null, T0)).toBeGreaterThan(0);
  });

  it('drops to zero for an exam already sat', () => {
    expect(examProximity(at(-1), T0)).toBe(0);
  });
});

describe('tier banding', () => {
  it('escalates a weak, imminent, foundational topic to S', () => {
    const a = assessTier(
      input({
        composite: 0.1,
        examRelevance: 1,
        examAt: at(2),
        retrievabilitySoon: 0.2,
        errorRate: 0.8,
        prerequisiteCentrality: 0.9,
        difficulty: 0.8,
      }),
      T0,
    );
    expect(a.tier).toBe('S');
    expect(a.score).toBeGreaterThanOrEqual(0.78);
  });

  it('gives a strong, distant, peripheral topic a low band', () => {
    const a = assessTier(
      input({
        composite: 0.95,
        effectiveEvidence: 30,
        examRelevance: 0.1,
        examAt: at(200),
        retrievabilitySoon: 0.98,
        errorRate: 0,
        prerequisiteCentrality: 0.05,
        difficulty: 0.2,
      }),
      T0,
    );
    expect(a.tier).toBe('D');
  });

  it('scores are bounded and monotone in each factor', () => {
    const base = computeFactors(input(), T0);
    expect(scoreOf(base)).toBeGreaterThanOrEqual(0);
    expect(scoreOf(base)).toBeLessThanOrEqual(1);

    const weaker = scoreOf(computeFactors(input({ composite: 0.1 }), T0));
    const stronger = scoreOf(computeFactors(input({ composite: 0.9 }), T0));
    expect(weaker).toBeGreaterThan(stronger);

    const risky = scoreOf(computeFactors(input({ retrievabilitySoon: 0.1 }), T0));
    expect(risky).toBeGreaterThan(scoreOf(computeFactors(input({ retrievabilitySoon: 0.99 }), T0)));
  });

  it('raises priority when performance is declining', () => {
    const flat = assessTier(input({ compositeBefore: 0.5 }), T0);
    const falling = assessTier(input({ compositeBefore: 0.9 }), T0);
    expect(falling.score).toBeGreaterThan(flat.score);
    expect(falling.factors.negativeTrend).toBeCloseTo(0.4, 6);
  });
});

describe('the D gate — unknown is not mastered', () => {
  it('refuses D for a node with no evidence, however low its score', () => {
    const a = assessTier(
      input({
        composite: 0,
        effectiveEvidence: 0,
        examRelevance: 0,
        examAt: at(300),
        retrievabilitySoon: 1,
        errorRate: 0,
        prerequisiteCentrality: 0,
        difficulty: 0,
      }),
      T0,
    );
    // Calling an untested node "Mastered" would hide the largest gaps in the student's knowledge.
    expect(a.tier).not.toBe('D');
    expect(a.rationale.summary).toMatch(/Not marked Mastered/);
  });

  it('requires both a high composite and enough evidence', () => {
    const strongButUntested = assessTier(
      input({
        composite: TIER_D_MIN_COMPOSITE + 0.05,
        effectiveEvidence: TIER_D_MIN_EVIDENCE - 1,
        examRelevance: 0,
        retrievabilitySoon: 1,
        errorRate: 0,
        prerequisiteCentrality: 0,
        difficulty: 0,
      }),
      T0,
    );
    expect(strongButUntested.tier).not.toBe('D');

    const properlyMastered = assessTier(
      input({
        composite: TIER_D_MIN_COMPOSITE + 0.05,
        effectiveEvidence: TIER_D_MIN_EVIDENCE,
        examRelevance: 0,
        retrievabilitySoon: 1,
        errorRate: 0,
        prerequisiteCentrality: 0,
        difficulty: 0,
      }),
      T0,
    );
    expect(properlyMastered.tier).toBe('D');
  });
});

describe('hysteresis', () => {
  it('holds the previous tier when the score only just crosses a boundary', () => {
    // Tuned to land a hair under the A threshold (0.60): high exam pressure, weak mastery.
    const nearBoundary = {
      examRelevance: 1,
      examAt: at(2),
      retrievabilitySoon: 0.8,
      errorRate: 0.5,
      prerequisiteCentrality: 0.5,
      difficulty: 0.5,
      composite: 0.2,
    } as const;

    const fresh = assessTier(input({ ...nearBoundary, previousTier: null }), T0);
    expect(fresh.score).toBeGreaterThan(0.57);
    expect(fresh.score).toBeLessThan(0.6);
    expect(fresh.tier).toBe('B'); // banding alone would demote it

    // With A as the previous tier, hysteresis holds it: one attempt must not churn the
    // priority list back and forth across a boundary.
    const held = assessTier(input({ ...nearBoundary, previousTier: 'A' }), T0);
    expect(held.tier).toBe('A');
    expect(held.changed).toBe(false);

    // And the hold is itself stable when repeated.
    const again = assessTier(input({ ...nearBoundary, previousTier: held.tier }), T0);
    expect(again.tier).toBe('A');
  });

  it('still moves when the score decisively leaves the band', () => {
    const promoted = assessTier(
      input({
        composite: 0.05,
        examRelevance: 1,
        examAt: at(1),
        retrievabilitySoon: 0.1,
        errorRate: 0.9,
        prerequisiteCentrality: 1,
        difficulty: 0.9,
        previousTier: 'C',
      }),
      T0,
    );
    expect(promoted.tier).toBe('S');
    expect(promoted.changed).toBe(true);
  });

  it('never holds a D that no longer meets the mastery gate', () => {
    const a = assessTier(
      input({ composite: 0.3, effectiveEvidence: 2, previousTier: 'D' }),
      T0,
    );
    expect(a.tier).not.toBe('D');
  });
});

describe('explanations', () => {
  it('names the factors that actually drove the tier', () => {
    const a = assessTier(
      input({ composite: 0.1, examRelevance: 1, examAt: at(2), errorRate: 0.9 }),
      T0,
    );
    expect(a.rationale.summary).toMatch(
      /^[SABCD] — (Critical|High priority|Important|Maintenance|Mastered)/,
    );
    expect(a.rationale.summary).toMatch(/exam pressure|unmastered material/);
    // The full factor vector is always attached, so the audit view can show the arithmetic.
    expect(a.rationale.factors.length).toBe(7);
    const total = a.rationale.factors.reduce((s, f) => s + f.contribution, 0);
    expect(total).toBeCloseTo(a.score, 3);
  });

  it('reports every tier with its meaning', () => {
    const tiers: Tier[] = ['S', 'A', 'B', 'C', 'D'];
    const seen = new Set<string>();
    for (const composite of [0.0, 0.25, 0.5, 0.75, 0.99]) {
      const a = assessTier(
        input({ composite, effectiveEvidence: 20, examRelevance: 0.8, examAt: at(10) }),
        T0,
      );
      seen.add(a.tier);
      expect(tiers).toContain(a.tier);
      expect(a.rationale.summary.length).toBeGreaterThan(10);
    }
    expect(seen.size).toBeGreaterThan(1);
  });
});
