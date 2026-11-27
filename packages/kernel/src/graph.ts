/**
 * The knowledge graph (spec §9, §22).
 *
 * Edges run *prerequisite → dependent*: an edge from A to B means A must be understood before B
 * makes sense. Everything else here follows from that one direction.
 *
 * The engine exists because several parts of the system already ask questions of the graph and
 * have been answering them with a single hop. "How much does this unblock?" was a count of
 * direct dependents, which values a topic that unblocks one dead end exactly as highly as one
 * that unblocks a node on which ten others wait. That is not a rounding error in a planner whose
 * whole job is choosing what to study first — it is the difference between clearing the road and
 * polishing a cul-de-sac.
 *
 * Two properties the rest of the system depends on:
 *
 *   **Cycles are found, not assumed away.** `addPrerequisite` refuses to create one, but edges
 *   also arrive from sync and from AI edge-building, and the repair engine walking a cycle
 *   looking for a foundation does not fail — it hangs. Every traversal here is cycle-safe, and
 *   the cycles are reported so a student can break them.
 *
 *   **Layout is deterministic.** The same graph draws the same picture every time, because a
 *   map that rearranges itself between visits is a map nobody learns to read.
 */

import type { NodeId } from '@atlas/contracts';

export interface GraphNode {
  readonly id: NodeId;
  readonly label: string;
  readonly courseId: string | null;
  /** 0..1 composite. Used to decide what counts as met. */
  readonly mastery: number;
  /** Distinct from mastery 0: nothing has been asked yet. */
  readonly hasEvidence: boolean;
}

export interface GraphEdge {
  readonly from: NodeId;
  readonly to: NodeId;
  readonly weight?: number;
}

export interface Graph {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
}

/** At or above this composite, a prerequisite is treated as met. */
export const PREREQUISITE_MET = 0.6;

interface Adjacency {
  readonly out: ReadonlyMap<NodeId, NodeId[]>;
  readonly in: ReadonlyMap<NodeId, NodeId[]>;
  readonly ids: readonly NodeId[];
}

function adjacency(graph: Graph): Adjacency {
  const ids = graph.nodes.map((n) => n.id);
  const known = new Set(ids);
  const out = new Map<NodeId, NodeId[]>();
  const incoming = new Map<NodeId, NodeId[]>();
  for (const id of ids) {
    out.set(id, []);
    incoming.set(id, []);
  }

  for (const edge of graph.edges) {
    // An edge to a node that is not in this graph is not an error: the caller may have asked
    // for one course out of several, and a cross-course prerequisite is exactly the case §9
    // exists for. It is simply not traversable from here.
    if (!known.has(edge.from) || !known.has(edge.to)) continue;
    out.get(edge.from)!.push(edge.to);
    incoming.get(edge.to)!.push(edge.from);
  }

  // Sorted so every traversal below is order-stable whatever order the rows arrived in.
  for (const list of out.values()) list.sort();
  for (const list of incoming.values()) list.sort();

  return { out, in: incoming, ids };
}

// --- ordering ----------------------------------------------------------------

export interface TopologicalResult {
  /** Prerequisites before dependents. Nodes inside a cycle are appended at the end. */
  readonly order: readonly NodeId[];
  /** Each cycle, as the nodes involved. Empty when the graph is a DAG. */
  readonly cycles: readonly (readonly NodeId[])[];
}

/**
 * Kahn's algorithm, with whatever it cannot order reported rather than dropped.
 *
 * A node stuck in a cycle still has to appear somewhere: silently omitting it would remove a
 * topic from the student's syllabus because of a data problem they never saw.
 */
export function topologicalOrder(graph: Graph): TopologicalResult {
  const { out, in: incoming, ids } = adjacency(graph);
  const remaining = new Map(ids.map((id) => [id, incoming.get(id)!.length]));

  // A queue rather than a stack, and seeded in id order, so the result is stable.
  const ready = ids.filter((id) => remaining.get(id) === 0).sort();
  const order: NodeId[] = [];

  while (ready.length > 0) {
    const id = ready.shift()!;
    order.push(id);
    for (const next of out.get(id)!) {
      const left = remaining.get(next)! - 1;
      remaining.set(next, left);
      if (left === 0) {
        // Insert in id order to keep the traversal deterministic.
        const at = ready.findIndex((other) => other > next);
        if (at < 0) ready.push(next);
        else ready.splice(at, 0, next);
      }
    }
  }

  const stuck = ids.filter((id) => !order.includes(id));
  return { order: [...order, ...stuck], cycles: stuck.length > 0 ? findCycles(graph) : [] };
}

/**
 * Every cycle, by Tarjan's strongly-connected components.
 *
 * Iterative rather than recursive: a deep prerequisite chain is exactly the shape that blows a
 * call stack, and it would do so on the student's machine rather than in a test.
 */
export function findCycles(graph: Graph): NodeId[][] {
  const { out, ids } = adjacency(graph);

  const index = new Map<NodeId, number>();
  const low = new Map<NodeId, number>();
  const onStack = new Set<NodeId>();
  const stack: NodeId[] = [];
  const cycles: NodeId[][] = [];
  let counter = 0;

  for (const root of ids) {
    if (index.has(root)) continue;

    const work: { id: NodeId; child: number }[] = [{ id: root, child: 0 }];
    index.set(root, counter);
    low.set(root, counter);
    counter++;
    stack.push(root);
    onStack.add(root);

    while (work.length > 0) {
      const frame = work[work.length - 1]!;
      const children = out.get(frame.id)!;

      if (frame.child < children.length) {
        const next = children[frame.child]!;
        frame.child++;
        if (!index.has(next)) {
          index.set(next, counter);
          low.set(next, counter);
          counter++;
          stack.push(next);
          onStack.add(next);
          work.push({ id: next, child: 0 });
        } else if (onStack.has(next)) {
          low.set(frame.id, Math.min(low.get(frame.id)!, index.get(next)!));
        }
        continue;
      }

      work.pop();
      const parent = work[work.length - 1];
      if (parent) low.set(parent.id, Math.min(low.get(parent.id)!, low.get(frame.id)!));

      if (low.get(frame.id) === index.get(frame.id)) {
        const component: NodeId[] = [];
        for (;;) {
          const popped = stack.pop()!;
          onStack.delete(popped);
          component.push(popped);
          if (popped === frame.id) break;
        }
        // A component of one is only a cycle if the node points at itself, which the schema
        // forbids — so anything larger is the real thing.
        if (component.length > 1) cycles.push(component.sort());
      }
    }
  }

  return cycles.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
}

// --- reach -------------------------------------------------------------------

/** Everything that depends on this node, directly or through a chain. */
export function descendants(graph: Graph, nodeId: NodeId): Set<NodeId> {
  return reach(adjacency(graph).out, nodeId);
}

/** Everything this node depends on, directly or through a chain. */
export function ancestors(graph: Graph, nodeId: NodeId): Set<NodeId> {
  return reach(adjacency(graph).in, nodeId);
}

function reach(edges: ReadonlyMap<NodeId, NodeId[]>, from: NodeId): Set<NodeId> {
  const seen = new Set<NodeId>();
  const stack = [...(edges.get(from) ?? [])];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...(edges.get(id) ?? []));
  }
  // The start node can reappear through a cycle; it is never its own descendant.
  seen.delete(from);
  return seen;
}

/**
 * How many topics each node unblocks, transitively, in one pass.
 *
 * Walking outward from every node separately is quadratic and, on a graph this size, would still
 * be fast enough — but the reverse-topological union is both exact and obviously correct, which
 * matters more for a number that steers what the student is told to do next.
 */
export function blockingCounts(graph: Graph): Map<NodeId, number> {
  const { out } = adjacency(graph);
  const { order } = topologicalOrder(graph);

  const sets = new Map<NodeId, Set<NodeId>>();
  for (const id of [...order].reverse()) {
    const set = new Set<NodeId>();
    for (const child of out.get(id) ?? []) {
      set.add(child);
      // A cycle means a child may not have been resolved yet; it contributes what it has, and
      // the cycle is separately reported rather than being allowed to hang this loop.
      for (const further of sets.get(child) ?? []) set.add(further);
    }
    set.delete(id);
    sets.set(id, set);
  }

  return new Map([...sets.entries()].map(([id, set]) => [id, set.size]));
}

// --- what to do next ---------------------------------------------------------

export interface Blocker {
  readonly nodeId: NodeId;
  readonly label: string;
  readonly mastery: number;
  /** Hops back to this blocker. 1 is a direct prerequisite. */
  readonly distance: number;
}

/**
 * The unmet prerequisites standing between the student and a topic, nearest first.
 *
 * Breadth-first, so the first entries are the ones to fix now. A chain reported deepest-first
 * would send the student six topics back to start on something they cannot yet reach either.
 */
export function blockedBy(
  graph: Graph,
  nodeId: NodeId,
  threshold = PREREQUISITE_MET,
): Blocker[] {
  const { in: incoming } = adjacency(graph);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));

  const out: Blocker[] = [];
  const seen = new Set<NodeId>([nodeId]);
  let frontier = [...(incoming.get(nodeId) ?? [])];
  let distance = 1;

  while (frontier.length > 0 && distance < 32) {
    const next: NodeId[] = [];
    for (const id of frontier) {
      if (seen.has(id)) continue;
      seen.add(id);

      const node = byId.get(id);
      if (!node) continue;
      if (node.mastery >= threshold) continue; // met: nothing behind it is blocking either

      out.push({ nodeId: id, label: node.label, mastery: node.mastery, distance });
      next.push(...(incoming.get(id) ?? []));
    }
    frontier = next;
    distance++;
  }

  // Nearest first, and within one distance the blocker that unblocks more comes first — the
  // same tie-break `pathTo` uses, so the two lists a student sees side by side agree.
  const leverage = blockingCounts(graph);
  return out.sort(
    (x, y) =>
      x.distance - y.distance ||
      (leverage.get(y.nodeId) ?? 0) - (leverage.get(x.nodeId) ?? 0) ||
      x.label.localeCompare(y.label),
  );
}

export interface ReadyTopic {
  readonly nodeId: NodeId;
  readonly label: string;
  readonly mastery: number;
  /** How many topics this unblocks, transitively. */
  readonly unblocks: number;
}

/**
 * Topics whose prerequisites are all met and which are not themselves mastered.
 *
 * Sorted by what they unblock, because the most valuable thing to study is rarely the weakest
 * topic — it is the reachable one that opens the most road behind it.
 */
export function readyToLearn(graph: Graph, threshold = PREREQUISITE_MET): ReadyTopic[] {
  const { in: incoming } = adjacency(graph);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const blocking = blockingCounts(graph);

  return graph.nodes
    .filter((node) => node.mastery < threshold)
    .filter((node) =>
      (incoming.get(node.id) ?? []).every((p) => (byId.get(p)?.mastery ?? 0) >= threshold),
    )
    .map((node) => ({
      nodeId: node.id,
      label: node.label,
      mastery: node.mastery,
      unblocks: blocking.get(node.id) ?? 0,
    }))
    .sort((a, b) => b.unblocks - a.unblocks || a.mastery - b.mastery || a.label.localeCompare(b.label));
}

/**
 * The route to a topic: every unmet prerequisite, in an order that can actually be followed.
 *
 * "What do I have to do before I can start on this?" — answered as a route, because a set of
 * prerequisites is not an answer to that question and an order is.
 *
 * Depth first in the ordering sense: nothing appears before something it needs. Where two steps
 * could be taken in either order, the one that unblocks more of the course comes first — they
 * are interchangeable to the graph and they are not interchangeable to the student.
 */
export function pathTo(graph: Graph, target: NodeId, threshold = PREREQUISITE_MET): NodeId[] {
  const { in: incoming } = adjacency(graph);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  if (!byId.has(target)) return [];

  const met = (id: NodeId): boolean => (byId.get(id)?.mastery ?? 0) >= threshold;

  // 1. Everything unmet that stands between the student and the target, plus the target itself.
  const needed = new Set<NodeId>([target]);
  const stack = [target];
  while (stack.length > 0) {
    const id = stack.pop()!;
    for (const prerequisite of incoming.get(id) ?? []) {
      if (met(prerequisite) || needed.has(prerequisite)) continue;
      needed.add(prerequisite);
      stack.push(prerequisite);
    }
  }

  // 2. Depth inside that subgraph, so nothing is suggested before what it needs. Iterated
  //    rather than recursed, and bounded, so a cycle among the prerequisites settles instead
  //    of spinning.
  const depth = new Map<NodeId, number>([...needed].map((id) => [id, 0]));
  for (let pass = 0; pass < needed.size; pass++) {
    let moved = false;
    for (const id of needed) {
      for (const prerequisite of incoming.get(id) ?? []) {
        if (!needed.has(prerequisite)) continue;
        const candidate = depth.get(prerequisite)! + 1;
        if (candidate > depth.get(id)!) {
          depth.set(id, candidate);
          moved = true;
        }
      }
    }
    if (!moved) break;
  }

  // 3. Ties broken by leverage: two prerequisites you could do in either order are not equal,
  //    and doing the one that opens more of the course first is strictly better.
  const leverage = blockingCounts(graph);
  return [...needed].sort(
    (a, b) =>
      depth.get(a)! - depth.get(b)! ||
      (leverage.get(b) ?? 0) - (leverage.get(a) ?? 0) ||
      (byId.get(a)?.label ?? '').localeCompare(byId.get(b)?.label ?? ''),
  );
}

// --- drawing it --------------------------------------------------------------

export interface PlacedNode {
  readonly id: NodeId;
  /** Longest distance from a root. Column, in a left-to-right drawing. */
  readonly layer: number;
  /** Position within the layer. */
  readonly row: number;
}

export interface Layout {
  readonly nodes: readonly PlacedNode[];
  readonly layerCount: number;
  readonly widest: number;
}

/** Passes of the barycentre sweep. Two is where the crossing count stops improving much. */
const SWEEPS = 4;

/**
 * Place the graph for drawing: layer by depth, then order within layers to reduce crossings.
 *
 * Longest path rather than shortest, so a node always sits to the right of every one of its
 * prerequisites — a picture where an arrow points backwards is worse than no picture.
 *
 * The within-layer ordering is the standard barycentre heuristic: repeatedly put each node at
 * the average position of its neighbours in the adjacent layer. It does not minimise crossings
 * optimally (nothing cheap does) and it is deterministic, which is the property that matters
 * here — a map that rearranges itself between visits is a map nobody learns to read.
 */
export function layout(graph: Graph): Layout {
  const { out, in: incoming } = adjacency(graph);
  const { order } = topologicalOrder(graph);

  const layerOf = new Map<NodeId, number>();
  for (const id of order) {
    const parents = incoming.get(id) ?? [];
    const depth = parents.reduce((max, p) => Math.max(max, (layerOf.get(p) ?? -1) + 1), 0);
    layerOf.set(id, depth);
  }

  const layers = new Map<number, NodeId[]>();
  for (const id of order) {
    const layer = layerOf.get(id) ?? 0;
    const list = layers.get(layer);
    if (list) list.push(id);
    else layers.set(layer, [id]);
  }

  const layerNumbers = [...layers.keys()].sort((a, b) => a - b);
  for (const layer of layerNumbers) layers.get(layer)!.sort();

  const positionIn = (layer: number): Map<NodeId, number> =>
    new Map((layers.get(layer) ?? []).map((id, i) => [id, i]));

  for (let sweep = 0; sweep < SWEEPS; sweep++) {
    const forwards = sweep % 2 === 0;
    const sequence = forwards ? layerNumbers : [...layerNumbers].reverse();

    for (const layer of sequence) {
      const neighbourLayer = forwards ? layer - 1 : layer + 1;
      if (!layers.has(neighbourLayer)) continue;

      const positions = positionIn(neighbourLayer);
      const neighboursOf = forwards ? incoming : out;
      const current = positionIn(layer);

      layers.get(layer)!.sort((a, b) => {
        const ba = barycentre(neighboursOf.get(a) ?? [], positions, current.get(a) ?? 0);
        const bb = barycentre(neighboursOf.get(b) ?? [], positions, current.get(b) ?? 0);
        // Ties broken by id, never by the previous order, so a sweep cannot drift.
        return ba - bb || String(a).localeCompare(String(b));
      });
    }
  }

  const placed: PlacedNode[] = [];
  for (const layer of layerNumbers) {
    for (const [row, id] of layers.get(layer)!.entries()) placed.push({ id, layer, row });
  }

  return {
    nodes: placed,
    layerCount: layerNumbers.length,
    widest: layerNumbers.reduce((max, l) => Math.max(max, layers.get(l)!.length), 0),
  };
}

/** A node with no neighbours in the adjacent layer keeps its place rather than jumping to zero. */
function barycentre(
  neighbours: readonly NodeId[],
  positions: ReadonlyMap<NodeId, number>,
  fallback: number,
): number {
  const known = neighbours.map((n) => positions.get(n)).filter((p): p is number => p !== undefined);
  return known.length === 0 ? fallback : known.reduce((a, b) => a + b, 0) / known.length;
}

// --- health ------------------------------------------------------------------

export interface GraphHealth {
  readonly nodeCount: number;
  readonly edgeCount: number;
  /** Topics with no prerequisites and nothing depending on them. */
  readonly isolated: readonly NodeId[];
  /** Prerequisite chains that loop. Each one breaks the repair engine until it is cut. */
  readonly cycles: readonly (readonly NodeId[])[];
  /** The longest chain of prerequisites in the graph. */
  readonly depth: number;
}

/**
 * What is wrong with the graph, said plainly.
 *
 * Isolated topics are not an error — a course legitimately has standalone material — but a
 * course where *every* topic is isolated has no prerequisite structure at all, which means the
 * repair engine has nothing to work with and the planner's ordering is arbitrary. Worth
 * surfacing rather than leaving the student to wonder why nothing is ever recommended.
 */
export function health(graph: Graph): GraphHealth {
  const { out, in: incoming } = adjacency(graph);
  const placed = layout(graph);

  return {
    nodeCount: graph.nodes.length,
    edgeCount: graph.edges.filter(
      (e) => graph.nodes.some((n) => n.id === e.from) && graph.nodes.some((n) => n.id === e.to),
    ).length,
    isolated: graph.nodes
      .filter((n) => (out.get(n.id) ?? []).length === 0 && (incoming.get(n.id) ?? []).length === 0)
      .map((n) => n.id),
    cycles: findCycles(graph),
    depth: placed.layerCount,
  };
}
