/**
 * Knowledge-graph tests.
 *
 * Two things get the most attention. First, that a cycle is survived rather than assumed away:
 * every traversal here can be reached with edges that arrived from sync or from AI
 * edge-building, where nothing checked. A hang on the student's machine is the worst outcome in
 * the file and the easiest one to write by accident.
 *
 * Second, that "how much does this unblock?" counts the whole chain. The one-hop version it
 * replaces valued a topic that unblocks one dead end exactly as highly as one that unblocks a
 * node with ten waiting behind it.
 */

import { describe, it, expect } from 'vitest';
import type { NodeId } from '@atlas/contracts';
import {
  topologicalOrder,
  findCycles,
  descendants,
  ancestors,
  blockingCounts,
  blockedBy,
  readyToLearn,
  pathTo,
  layout,
  health,
  type Graph,
  type GraphNode,
} from './graph.ts';

const id = (s: string): NodeId => s as NodeId;

const node = (name: string, mastery = 0): GraphNode => ({
  id: id(name),
  label: name,
  courseId: 'course',
  mastery,
  hasEvidence: mastery > 0,
});

const edge = (from: string, to: string) => ({ from: id(from), to: id(to) });

/**
 * A realistic calculus chain.
 *
 *   functions -> limits -> continuity -> derivatives -> chain-rule
 *                                     \-> integrals -> series
 *   trivia (nothing before or after it)
 */
function calculus(mastery: Record<string, number> = {}): Graph {
  const names = ['functions', 'limits', 'continuity', 'derivatives', 'chain-rule', 'integrals', 'series', 'trivia'];
  return {
    nodes: names.map((n) => node(n, mastery[n] ?? 0)),
    edges: [
      edge('functions', 'limits'),
      edge('limits', 'continuity'),
      edge('continuity', 'derivatives'),
      edge('derivatives', 'chain-rule'),
      edge('continuity', 'integrals'),
      edge('integrals', 'series'),
    ],
  };
}

const names = (ids: Iterable<NodeId>): string[] => [...ids].map(String).sort();

describe('ordering', () => {
  it('puts every prerequisite before what depends on it', () => {
    const { order, cycles } = topologicalOrder(calculus());
    const at = (n: string) => order.indexOf(id(n));

    expect(cycles).toEqual([]);
    expect(at('functions')).toBeLessThan(at('limits'));
    expect(at('limits')).toBeLessThan(at('continuity'));
    expect(at('continuity')).toBeLessThan(at('derivatives'));
    expect(at('integrals')).toBeLessThan(at('series'));
    expect(order).toHaveLength(8);
  });

  it('gives the same order every time, whatever order the rows arrived in', () => {
    const forwards = calculus();
    const backwards: Graph = { nodes: [...forwards.nodes].reverse(), edges: [...forwards.edges].reverse() };
    expect(topologicalOrder(forwards).order).toEqual(topologicalOrder(backwards).order);
  });

  it('keeps a node that cannot be ordered rather than dropping it', () => {
    // Omitting it would remove a topic from the student's syllabus because of a data problem
    // they never saw.
    const graph: Graph = {
      nodes: [node('a'), node('b'), node('c')],
      edges: [edge('a', 'b'), edge('b', 'a'), edge('b', 'c')],
    };
    const { order, cycles } = topologicalOrder(graph);

    expect(order).toHaveLength(3);
    expect(cycles).toHaveLength(1);
    expect(names(cycles[0]!)).toEqual(['a', 'b']);
  });
});

describe('cycles are found, not assumed away', () => {
  it('reports none for a clean graph', () => {
    expect(findCycles(calculus())).toEqual([]);
  });

  it('finds a long loop', () => {
    const graph: Graph = {
      nodes: ['a', 'b', 'c', 'd'].map((n) => node(n)),
      edges: [edge('a', 'b'), edge('b', 'c'), edge('c', 'd'), edge('d', 'a')],
    };
    expect(names(findCycles(graph)[0]!)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('finds two separate loops', () => {
    const graph: Graph = {
      nodes: ['a', 'b', 'x', 'y', 'free'].map((n) => node(n)),
      edges: [edge('a', 'b'), edge('b', 'a'), edge('x', 'y'), edge('y', 'x')],
    };
    expect(findCycles(graph)).toHaveLength(2);
  });

  it('does not hang walking a cycle', () => {
    // The failure this whole guard exists for: the repair engine looking for a foundation in a
    // loop does not error, it hangs — on the student's machine, not in a test.
    const graph: Graph = {
      nodes: ['a', 'b', 'c'].map((n) => node(n)),
      edges: [edge('a', 'b'), edge('b', 'c'), edge('c', 'a')],
    };

    expect(names(descendants(graph, id('a')))).toEqual(['b', 'c']);
    expect(names(ancestors(graph, id('a')))).toEqual(['b', 'c']);
    expect(blockedBy(graph, id('a')).length).toBeLessThanOrEqual(2);
    expect(() => blockingCounts(graph)).not.toThrow();
    expect(() => layout(graph)).not.toThrow();
    expect(pathTo(graph, id('a')).length).toBeLessThanOrEqual(3);
  });

  it('never calls a node its own descendant', () => {
    const graph: Graph = { nodes: [node('a'), node('b')], edges: [edge('a', 'b'), edge('b', 'a')] };
    expect(descendants(graph, id('a')).has(id('a'))).toBe(false);
  });
});

describe('reach', () => {
  it('follows the whole chain forwards', () => {
    expect(names(descendants(calculus(), id('limits')))).toEqual([
      'chain-rule',
      'continuity',
      'derivatives',
      'integrals',
      'series',
    ]);
  });

  it('follows the whole chain backwards', () => {
    expect(names(ancestors(calculus(), id('series')))).toEqual([
      'continuity',
      'functions',
      'integrals',
      'limits',
    ]);
  });

  it('returns nothing for an isolated topic', () => {
    expect(descendants(calculus(), id('trivia')).size).toBe(0);
    expect(ancestors(calculus(), id('trivia')).size).toBe(0);
  });
});

describe('what a topic unblocks', () => {
  it('counts the whole chain, not the next hop', () => {
    // The defect this replaces: `functions` has one direct dependent and six transitive ones,
    // and the planner was told those two facts were the same.
    const counts = blockingCounts(calculus());

    expect(counts.get(id('functions'))).toBe(6);
    expect(counts.get(id('continuity'))).toBe(4);
    expect(counts.get(id('integrals'))).toBe(1);
    expect(counts.get(id('chain-rule'))).toBe(0);
    expect(counts.get(id('trivia'))).toBe(0);
  });

  it('values a chain above a dead end even when both have one direct dependent', () => {
    const graph: Graph = {
      nodes: ['road', 'deadend', 'a', 'b', 'c'].map((n) => node(n)),
      edges: [edge('road', 'a'), edge('a', 'b'), edge('b', 'c'), edge('deadend', 'c')],
    };
    const counts = blockingCounts(graph);

    expect(counts.get(id('road'))).toBe(3);
    expect(counts.get(id('deadend'))).toBe(1);
  });
});

describe('what to do next', () => {
  it('lists the unmet prerequisites nearest first', () => {
    // Deepest-first would send the student six topics back to start on something they cannot
    // reach either.
    const blockers = blockedBy(calculus(), id('series'));
    expect(blockers.map((b) => b.label)).toEqual(['integrals', 'continuity', 'limits', 'functions']);
    expect(blockers[0]!.distance).toBe(1);
    expect(blockers[3]!.distance).toBe(4);
  });

  it('stops at a prerequisite that is met, and does not report what is behind it', () => {
    const graph = calculus({ functions: 0.9, limits: 0.8, continuity: 0.7 });
    expect(blockedBy(graph, id('series')).map((b) => b.label)).toEqual(['integrals']);
  });

  it('reports nothing blocking a topic whose prerequisites are all met', () => {
    expect(blockedBy(calculus({ functions: 0.9 }), id('limits'))).toEqual([]);
  });

  it('offers only topics that can actually be started', () => {
    const ready = readyToLearn(calculus({ functions: 0.9 }));
    expect(ready.map((r) => r.label)).toContain('limits');
    expect(ready.map((r) => r.label)).not.toContain('derivatives');
  });

  it('puts the topic that opens the most road first, not the weakest one', () => {
    // The most valuable thing to study is rarely the thing you are worst at.
    const graph: Graph = {
      nodes: [node('gateway', 0.4), node('cul-de-sac', 0.1), node('a'), node('b'), node('c')],
      edges: [edge('gateway', 'a'), edge('a', 'b'), edge('b', 'c')],
    };
    const ready = readyToLearn(graph);
    expect(ready[0]!.label).toBe('gateway');
    expect(ready[0]!.unblocks).toBe(3);
  });

  it('offers nothing once everything is mastered', () => {
    const mastered = Object.fromEntries(calculus().nodes.map((n) => [String(n.id), 0.95]));
    expect(readyToLearn(calculus(mastered))).toEqual([]);
  });
});

describe('the route to a topic', () => {
  it('is an ordered list, because the answer is a route and a set is not', () => {
    const path = pathTo(calculus(), id('series')).map(String);
    expect(path).toEqual(['functions', 'limits', 'continuity', 'integrals', 'series']);
  });

  it('skips what is already met', () => {
    const path = pathTo(calculus({ functions: 0.9, limits: 0.9 }), id('derivatives')).map(String);
    expect(path).toEqual(['continuity', 'derivatives']);
  });

  it('is just the topic itself when nothing is in the way', () => {
    expect(pathTo(calculus({ functions: 0.9 }), id('limits')).map(String)).toEqual(['limits']);
  });

  it('returns nothing for a topic that is not in the graph', () => {
    expect(pathTo(calculus(), id('nonsense'))).toEqual([]);
  });
});

describe('drawing it', () => {
  it('never places a node to the left of its own prerequisite', () => {
    // A picture with an arrow pointing backwards is worse than no picture.
    const placed = layout(calculus());
    const layerOf = new Map(placed.nodes.map((n) => [String(n.id), n.layer]));

    for (const e of calculus().edges) {
      expect(layerOf.get(String(e.from))!).toBeLessThan(layerOf.get(String(e.to))!);
    }
  });

  it('uses the longest path, so a shortcut does not pull a node forward', () => {
    // `c` depends on `a` directly and on `a -> b`; it belongs after both.
    const graph: Graph = {
      nodes: ['a', 'b', 'c'].map((n) => node(n)),
      edges: [edge('a', 'b'), edge('b', 'c'), edge('a', 'c')],
    };
    const layerOf = new Map(layout(graph).nodes.map((n) => [String(n.id), n.layer]));
    expect(layerOf.get('c')).toBe(2);
  });

  it('gives every node a distinct place in its layer', () => {
    const placed = layout(calculus());
    const seen = new Set(placed.nodes.map((n) => `${n.layer}:${n.row}`));
    expect(seen.size).toBe(placed.nodes.length);
  });

  it('draws the same picture every time', () => {
    // A map that rearranges itself between visits is a map nobody learns to read.
    const forwards = calculus();
    const shuffled: Graph = { nodes: [...forwards.nodes].reverse(), edges: [...forwards.edges].reverse() };
    expect(layout(forwards)).toEqual(layout(shuffled));
  });

  it('copes with an empty graph', () => {
    const empty = layout({ nodes: [], edges: [] });
    expect(empty.nodes).toEqual([]);
    expect(empty.layerCount).toBe(0);
  });
});

describe('what is wrong with the graph', () => {
  it('names the isolated topics and measures the longest chain', () => {
    const report = health(calculus());
    expect(names(report.isolated)).toEqual(['trivia']);
    expect(report.depth).toBe(5);
    expect(report.edgeCount).toBe(6);
    expect(report.cycles).toEqual([]);
  });

  it('ignores an edge pointing outside the graph it was given', () => {
    // A cross-course prerequisite is exactly the case §9 exists for; it is simply not
    // traversable from inside one course.
    const graph: Graph = {
      nodes: [node('inside')],
      edges: [edge('elsewhere', 'inside'), edge('inside', 'elsewhere')],
    };
    expect(health(graph).edgeCount).toBe(0);
    expect(names(health(graph).isolated)).toEqual(['inside']);
  });

  it('reports a broken graph rather than throwing on it', () => {
    const graph: Graph = { nodes: [node('a'), node('b')], edges: [edge('a', 'b'), edge('b', 'a')] };
    expect(health(graph).cycles).toHaveLength(1);
  });
});
