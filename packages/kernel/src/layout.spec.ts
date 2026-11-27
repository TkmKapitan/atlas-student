/**
 * Graph-layout tests.
 *
 * A layout is normally checked by looking at it, which is why layouts are normally wrong in ways
 * nobody notices — dots stacked exactly on top of each other, a cluster off the edge of the
 * canvas, the whole picture rearranged because the database returned the rows in a different
 * order. Those are all assertions, so they are made here.
 *
 * The property that matters most to the student is the dull one: the same notes must produce the
 * same map twice. A map that moves between visits is not a map.
 */

import { describe, it, expect } from 'vitest';
import { layoutGraph, neighbourhood, seedFrom, type LayoutEdge, type LayoutNode } from './layout.ts';

const node = (id: string, weight = 1): LayoutNode => ({ id, weight });
const edge = (from: string, to: string): LayoutEdge => ({ from, to });

const distance = (a: { x: number; y: number }, b: { x: number; y: number }): number =>
  Math.hypot(a.x - b.x, a.y - b.y);

const at = (places: { id: string; x: number; y: number }[], id: string) => {
  const found = places.find((p) => p.id === id);
  if (!found) throw new Error(`nothing placed for ${id}`);
  return found;
};

describe('laying out a graph', () => {
  it('places nothing for no notes, and the middle for one', () => {
    expect(layoutGraph([], [])).toEqual([]);
    expect(layoutGraph([node('a')], [], { width: 800, height: 600 })).toEqual([
      { id: 'a', x: 400, y: 300 },
    ]);
  });

  it('draws the same graph the same way twice', () => {
    const nodes = ['a', 'b', 'c', 'd', 'e'].map((id) => node(id));
    const edges = [edge('a', 'b'), edge('b', 'c'), edge('d', 'e')];

    expect(layoutGraph(nodes, edges)).toEqual(layoutGraph(nodes, edges));
  });

  it('draws the same graph the same way whatever order the notes arrive in', () => {
    // The store returns notes by whatever was last edited. Without this the map would rearrange
    // itself every time a word was typed into one of them.
    const ids = ['a', 'b', 'c', 'd', 'e'];
    const edges = [edge('a', 'b'), edge('b', 'c'), edge('d', 'e')];

    const straight = layoutGraph(ids.map((id) => node(id)), edges);
    const shuffled = layoutGraph([...ids].reverse().map((id) => node(id)), edges);

    for (const id of ids) {
      expect(at(shuffled, id)).toEqual(at(straight, id));
    }
  });

  it('keeps every note on the canvas', () => {
    const nodes = Array.from({ length: 40 }, (_, i) => node(`n${i}`));
    const edges = nodes.slice(1).map((n, i) => edge(`n${i}`, n.id));

    for (const place of layoutGraph(nodes, edges, { width: 900, height: 600 })) {
      expect(place.x).toBeGreaterThanOrEqual(0);
      expect(place.x).toBeLessThanOrEqual(900);
      expect(place.y).toBeGreaterThanOrEqual(0);
      expect(place.y).toBeLessThanOrEqual(600);
    }
  });

  it('does not stack two notes on top of each other', () => {
    const nodes = Array.from({ length: 25 }, (_, i) => node(`n${i}`));
    const places = layoutGraph(nodes, [], { width: 900, height: 600 });

    for (let i = 0; i < places.length; i++) {
      for (let j = i + 1; j < places.length; j++) {
        expect(distance(at(places, `n${i}`), at(places, `n${j}`))).toBeGreaterThan(4);
      }
    }
  });

  it('draws linked notes nearer to each other than unlinked ones', () => {
    // The whole point of the picture: a subject that has been thought about properly looks like
    // a cluster, and one that has not looks like scattered dots.
    const nodes = ['a1', 'a2', 'a3', 'b1', 'b2', 'b3'].map((id) => node(id, 2));
    const edges = [
      edge('a1', 'a2'),
      edge('a2', 'a3'),
      edge('a3', 'a1'),
      edge('b1', 'b2'),
      edge('b2', 'b3'),
      edge('b3', 'b1'),
    ];

    const places = layoutGraph(nodes, edges, { width: 900, height: 600 });

    const within = [
      distance(at(places, 'a1'), at(places, 'a2')),
      distance(at(places, 'a2'), at(places, 'a3')),
      distance(at(places, 'b1'), at(places, 'b2')),
      distance(at(places, 'b2'), at(places, 'b3')),
    ];
    const across = [
      distance(at(places, 'a1'), at(places, 'b1')),
      distance(at(places, 'a2'), at(places, 'b2')),
      distance(at(places, 'a3'), at(places, 'b3')),
    ];

    const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
    expect(mean(within)).toBeLessThan(mean(across));
  });

  it('ignores an edge to a note that is not in the picture', () => {
    const places = layoutGraph([node('a'), node('b')], [edge('a', 'ghost')]);
    expect(places.map((p) => p.id)).toEqual(['a', 'b']);
  });

  it('gives the same seed whatever order the ids come in', () => {
    expect(seedFrom(['a', 'b', 'c'])).toBe(seedFrom(['c', 'a', 'b']));
    expect(seedFrom(['a', 'b'])).not.toBe(seedFrom(['a', 'c']));
  });
});

describe('the neighbourhood of one note', () => {
  const edges = [edge('a', 'b'), edge('b', 'c'), edge('c', 'd'), edge('x', 'y')];

  it('follows links in both directions', () => {
    expect([...neighbourhood(edges, 'b', 1)].sort()).toEqual(['a', 'b', 'c']);
  });

  it('goes as deep as it is asked to', () => {
    expect([...neighbourhood(edges, 'a', 2)].sort()).toEqual(['a', 'b', 'c']);
    expect([...neighbourhood(edges, 'a', 3)].sort()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('is just the note itself at depth zero, or when nothing links to it', () => {
    expect([...neighbourhood(edges, 'a', 0)]).toEqual(['a']);
    expect([...neighbourhood(edges, 'alone', 3)]).toEqual(['alone']);
  });
});
