/**
 * The knowledge graph as a use-case.
 *
 * Loading it, drawing it, and answering the two questions a student actually asks of it:
 * *what can I start on now?* and *what is in the way of this?*
 *
 * The graph is loaded whole rather than walked row by row. A traversal that queries per hop
 * turns one question into hundreds of round trips, and at the sizes involved — a term is a few
 * hundred topics — reading it all once and computing in memory is both faster and simpler to
 * reason about.
 */

import {
  ok,
  err,
  atlasError,
  type Result,
  type AtlasError,
  type NodeId,
  type Tier,
} from '@atlas/contracts';
import {
  layout,
  health,
  readyToLearn,
  blockedBy,
  pathTo,
  blockingCounts,
  descendants,
  PREREQUISITE_MET,
  type Graph,
  type GraphNode,
} from '@atlas/kernel';
import type { AtlasApp } from './app.ts';
import { loadMastery } from './learning.ts';
import { num } from './util.ts';

/** Edges are stored prerequisite → dependent under this kind. */
const PREREQUISITE_EDGE = 'prerequisite_of';

/**
 * Read the graph.
 *
 * `courseId` narrows the nodes but not the edges: an edge whose other end is in another course
 * is kept and simply not traversable from here, which is what lets §9's shared concepts exist
 * without duplicating a node per course.
 */
export function loadGraph(app: AtlasApp, courseId?: string): Graph {
  const repo = app.store.repo('kg_node');
  const rows = courseId ? repo.findOrThrow({ course_id: courseId }) : repo.findAll();

  const nodes: GraphNode[] = rows.map((row) => {
    const nodeId = String(row.id) as NodeId;
    const mastery = loadMastery(app.store, nodeId);
    return {
      id: nodeId,
      label: String(row.label),
      courseId: row.course_id === null || row.course_id === undefined ? null : String(row.course_id),
      mastery: mastery.composite,
      hasEvidence: mastery.evidenceCount > 0,
    };
  });

  const edges = app.store
    .repo('kg_edge')
    .findOrThrow({ kind: PREREQUISITE_EDGE })
    .map((row) => ({
      from: String(row.from_node_id) as NodeId,
      to: String(row.to_node_id) as NodeId,
      weight: num(row.weight, 1),
    }));

  return { nodes, edges };
}

// --- the map -----------------------------------------------------------------

export interface GraphViewNode {
  readonly id: NodeId;
  readonly label: string;
  readonly courseId: string | null;
  readonly mastery: number;
  readonly hasEvidence: boolean;
  readonly tier: Tier | null;
  /** Column and row from the kernel's deterministic layout. */
  readonly layer: number;
  readonly row: number;
  /** Topics this one unblocks, transitively. */
  readonly unblocks: number;
  readonly state: 'mastered' | 'ready' | 'blocked' | 'untouched';
}

export interface GraphView {
  readonly nodes: readonly GraphViewNode[];
  readonly edges: readonly { from: NodeId; to: NodeId; met: boolean }[];
  readonly layerCount: number;
  readonly widest: number;
  readonly ready: readonly { nodeId: NodeId; label: string; mastery: number; unblocks: number }[];
  readonly isolated: readonly NodeId[];
  readonly cycles: readonly (readonly NodeId[])[];
  readonly depth: number;
  /** One sentence about the shape of the graph, when there is something worth saying. */
  readonly note: string | null;
}

export function graphView(app: AtlasApp, courseId?: string): GraphView {
  const graph = loadGraph(app, courseId);
  const placed = layout(graph);
  const report = health(graph);
  const blocking = blockingCounts(graph);
  const ready = readyToLearn(graph);
  const readySet = new Set(ready.map((r) => String(r.nodeId)));

  const tiers = new Map(
    app.store.repo('tier_assignment').findAll().map((t) => [String(t.node_id), String(t.tier) as Tier]),
  );
  const positions = new Map(placed.nodes.map((n) => [String(n.id), n]));
  const known = new Set(graph.nodes.map((n) => String(n.id)));
  const masteryOf = new Map(graph.nodes.map((n) => [String(n.id), n.mastery]));

  const nodes: GraphViewNode[] = graph.nodes.map((node) => {
    const at = positions.get(String(node.id));
    return {
      id: node.id,
      label: node.label,
      courseId: node.courseId,
      mastery: node.mastery,
      hasEvidence: node.hasEvidence,
      tier: tiers.get(String(node.id)) ?? null,
      layer: at?.layer ?? 0,
      row: at?.row ?? 0,
      unblocks: blocking.get(node.id) ?? 0,
      state: stateOf(node, readySet.has(String(node.id))),
    };
  });

  return {
    nodes: nodes.sort((a, b) => a.layer - b.layer || a.row - b.row),
    edges: graph.edges
      .filter((e) => known.has(String(e.from)) && known.has(String(e.to)))
      // An edge is "met" when its prerequisite is done, which is what makes the picture
      // readable at a glance: the unmet edges are the ones still holding things up.
      .map((e) => ({ from: e.from, to: e.to, met: (masteryOf.get(String(e.from)) ?? 0) >= PREREQUISITE_MET })),
    layerCount: placed.layerCount,
    widest: placed.widest,
    ready: ready.slice(0, 8),
    isolated: report.isolated,
    cycles: report.cycles,
    depth: report.depth,
    note: noteFor(report, graph.nodes.length),
  };
}

function stateOf(node: GraphNode, isReady: boolean): GraphViewNode['state'] {
  if (node.mastery >= PREREQUISITE_MET) return 'mastered';
  if (isReady) return 'ready';
  return node.hasEvidence ? 'blocked' : 'untouched';
}

function noteFor(report: ReturnType<typeof health>, nodeCount: number): string | null {
  if (nodeCount === 0) return 'No topics yet — import a syllabus or add them by hand.';

  if (report.cycles.length > 0) {
    return `${report.cycles.length} prerequisite chain(s) loop back on themselves. Until one link is removed, the repair engine cannot find a foundation to go back to.`;
  }
  if (report.isolated.length === nodeCount && nodeCount > 1) {
    // Not an error, but worth saying: with no structure the planner's ordering is arbitrary and
    // the repair engine has nothing to walk back through.
    return 'No prerequisites are recorded, so every topic looks equally ready and repairs have nothing to go back to. Linking even a few would change what gets recommended.';
  }
  if (report.isolated.length > 0) {
    return `${report.isolated.length} topic(s) stand alone, with nothing before or after them.`;
  }
  return null;
}

// --- one topic ---------------------------------------------------------------

export interface TopicRoute {
  readonly nodeId: NodeId;
  readonly label: string;
  readonly mastery: number;
  /** Unmet prerequisites, nearest first. */
  readonly blockers: readonly { nodeId: NodeId; label: string; mastery: number; distance: number }[];
  /** The order to work through, ending at this topic. */
  readonly route: readonly { nodeId: NodeId; label: string; mastery: number }[];
  /** What finishing this opens up. */
  readonly unblocks: readonly { nodeId: NodeId; label: string }[];
  readonly summary: string;
}

/**
 * "What do I have to do before I can start on this?" — answered as a route.
 *
 * A set of prerequisites is not an answer to that question. An order is.
 */
export function topicRoute(app: AtlasApp, nodeId: string): Result<TopicRoute, AtlasError> {
  const graph = loadGraph(app);
  const node = graph.nodes.find((n) => String(n.id) === nodeId);
  if (!node) return err(atlasError('not_found', 'topic not found'));

  const labels = new Map(graph.nodes.map((n) => [String(n.id), n]));
  const target = node.id;

  const blockers = blockedBy(graph, target);
  const route = pathTo(graph, target).map((id) => ({
    nodeId: id,
    label: labels.get(String(id))?.label ?? 'unknown',
    mastery: labels.get(String(id))?.mastery ?? 0,
  }));
  const opens = [...descendants(graph, target)].map((id) => ({
    nodeId: id,
    label: labels.get(String(id))?.label ?? 'unknown',
  }));

  return ok({
    nodeId: target,
    label: node.label,
    mastery: node.mastery,
    blockers,
    route,
    unblocks: opens.sort((a, b) => a.label.localeCompare(b.label)),
    summary: summarise(node, blockers.length, route.length, opens.length),
  });
}

function summarise(node: GraphNode, blockers: number, route: number, opens: number): string {
  if (node.mastery >= PREREQUISITE_MET) {
    return opens > 0
      ? `Done, and it opens ${opens} other topic(s).`
      : 'Done. Nothing else is waiting on it.';
  }
  if (blockers === 0) {
    return opens > 0
      ? `Ready to start now, and finishing it opens ${opens} other topic(s).`
      : 'Ready to start now.';
  }
  return `${blockers} prerequisite(s) in the way — ${route} topic(s) to work through, this one last.`;
}
