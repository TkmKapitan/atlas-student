/**
 * Where to draw a graph (§39).
 *
 * The note graph is the picture a student recognises: dots for notes, lines for links, clusters
 * where a subject has been thought about properly. Producing that picture is a physics problem —
 * nodes push apart, links pull together, and the arrangement settles — and it is solved here,
 * in the kernel, for two reasons.
 *
 * **It has to be the same picture every time.** A layout seeded from `Math.random()` redraws
 * itself differently on every reload, and a map that rearranges itself between visits is not a
 * map; the student never learns where anything is. Everything random here comes from a seed
 * derived from the node names, so the same graph is always drawn the same way, and adding one
 * note moves things a little rather than shuffling the board.
 *
 * **It has to be testable.** A layout that lives in a component is checked by looking at it.
 * This one is a function from a graph to co-ordinates, and the properties that matter — nothing
 * lands on top of anything else, connected notes end up nearer than unconnected ones, the result
 * is stable — are assertions.
 *
 * Fruchterman–Reingold, with a weak pull toward the centre so that disconnected notes drift to
 * the edge instead of to infinity. Pure: no clock, no randomness that is not seeded.
 */

export interface LayoutNode {
  readonly id: string;
  /** How much room this node wants — degree, usually. Heavier nodes push harder. */
  readonly weight: number;
}

export interface LayoutEdge {
  readonly from: string;
  readonly to: string;
}

export interface Placement {
  readonly id: string;
  readonly x: number;
  readonly y: number;
}

export interface LayoutOptions {
  readonly width: number;
  readonly height: number;
  readonly iterations: number;
}

const DEFAULTS: LayoutOptions = { width: 1000, height: 700, iterations: 320 };

/**
 * A seed from the names of the nodes.
 *
 * FNV-1a over the sorted ids: the same set of notes always produces the same seed regardless of
 * the order the database happened to return them in, which is what makes the drawing stable
 * across reloads rather than merely deterministic within one.
 */
export function seedFrom(ids: readonly string[]): number {
  let hash = 0x811c9dc5;
  for (const id of [...ids].sort()) {
    for (let i = 0; i < id.length; i++) {
      hash ^= id.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    hash ^= 0x2f;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** mulberry32 — small, fast, and good enough for scattering dots. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function layoutGraph(
  nodes: readonly LayoutNode[],
  edges: readonly LayoutEdge[],
  options: Partial<LayoutOptions> = {},
): Placement[] {
  const { width, height, iterations } = { ...DEFAULTS, ...options };
  if (nodes.length === 0) return [];
  if (nodes.length === 1) {
    const only = nodes[0];
    return only ? [{ id: only.id, x: width / 2, y: height / 2 }] : [];
  }

  const next = random(seedFrom(nodes.map((n) => n.id)));

  // Everything below walks the nodes in name order rather than the order they arrived in. The
  // database returns notes by whatever it last touched, and without this the map would rearrange
  // itself every time a note was edited — same graph, different picture, which is the one thing
  // a map must never do. The caller still gets the order it gave.
  const ordered = [...nodes].sort((a, b) => a.id.localeCompare(b.id));

  // The ideal distance between two connected nodes: the area, shared out.
  const k = Math.sqrt((width * height) / nodes.length) * 0.8;

  // Start on a circle rather than at random. Two nodes in the same place have no direction to
  // push each other in, and a ring gives the first iteration something to work with.
  const xs = new Map<string, number>();
  const ys = new Map<string, number>();
  ordered.forEach((node, i) => {
    const angle = (i / ordered.length) * Math.PI * 2;
    const radius = (Math.min(width, height) / 2) * (0.35 + next() * 0.5);
    xs.set(node.id, width / 2 + Math.cos(angle) * radius);
    ys.set(node.id, height / 2 + Math.sin(angle) * radius);
  });

  const present = new Set(nodes.map((n) => n.id));
  const links = edges.filter((e) => present.has(e.from) && present.has(e.to) && e.from !== e.to);
  const weights = new Map(nodes.map((n) => [n.id, Math.max(1, n.weight)]));

  let temperature = Math.min(width, height) / 8;
  const cooling = temperature / (iterations + 1);

  for (let step = 0; step < iterations; step++) {
    const dx = new Map<string, number>(ordered.map((n) => [n.id, 0]));
    const dy = new Map<string, number>(ordered.map((n) => [n.id, 0]));

    // Repulsion: every node pushes every other away. O(n²), which for a student's notebook is a
    // few hundred squared — nothing. A quadtree would be the answer at ten thousand notes and a
    // second thing to get wrong at two hundred.
    for (let i = 0; i < ordered.length; i++) {
      const a = ordered[i];
      if (!a) continue;
      for (let j = i + 1; j < ordered.length; j++) {
        const b = ordered[j];
        if (!b) continue;

        let vx = (xs.get(a.id) ?? 0) - (xs.get(b.id) ?? 0);
        let vy = (ys.get(a.id) ?? 0) - (ys.get(b.id) ?? 0);
        let distance = Math.hypot(vx, vy);

        if (distance < 0.01) {
          // Exactly coincident: nudge them apart along a seeded direction so the result stays
          // reproducible rather than depending on floating-point luck.
          vx = next() - 0.5;
          vy = next() - 0.5;
          distance = Math.hypot(vx, vy) || 0.01;
        }

        const push = ((k * k) / distance) * Math.sqrt((weights.get(a.id) ?? 1) * (weights.get(b.id) ?? 1));
        const ux = (vx / distance) * push;
        const uy = (vy / distance) * push;

        dx.set(a.id, (dx.get(a.id) ?? 0) + ux);
        dy.set(a.id, (dy.get(a.id) ?? 0) + uy);
        dx.set(b.id, (dx.get(b.id) ?? 0) - ux);
        dy.set(b.id, (dy.get(b.id) ?? 0) - uy);
      }
    }

    // Attraction along the links.
    for (const edge of links) {
      const vx = (xs.get(edge.from) ?? 0) - (xs.get(edge.to) ?? 0);
      const vy = (ys.get(edge.from) ?? 0) - (ys.get(edge.to) ?? 0);
      const distance = Math.hypot(vx, vy) || 0.01;
      const pull = (distance * distance) / k;

      const ux = (vx / distance) * pull;
      const uy = (vy / distance) * pull;

      dx.set(edge.from, (dx.get(edge.from) ?? 0) - ux);
      dy.set(edge.from, (dy.get(edge.from) ?? 0) - uy);
      dx.set(edge.to, (dx.get(edge.to) ?? 0) + ux);
      dy.set(edge.to, (dy.get(edge.to) ?? 0) + uy);
    }

    for (const node of ordered) {
      // A weak pull to the middle. Without it every component that links to nothing else sails
      // off the canvas, and the student is left looking at an empty rectangle with a dot in it.
      const cx = (xs.get(node.id) ?? 0) - width / 2;
      const cy = (ys.get(node.id) ?? 0) - height / 2;
      dx.set(node.id, (dx.get(node.id) ?? 0) - cx * 0.02);
      dy.set(node.id, (dy.get(node.id) ?? 0) - cy * 0.02);

      const fx = dx.get(node.id) ?? 0;
      const fy = dy.get(node.id) ?? 0;
      const length = Math.hypot(fx, fy) || 1;
      const move = Math.min(length, temperature);

      const x = (xs.get(node.id) ?? 0) + (fx / length) * move;
      const y = (ys.get(node.id) ?? 0) + (fy / length) * move;

      const margin = 24;
      xs.set(node.id, Math.min(width - margin, Math.max(margin, x)));
      ys.set(node.id, Math.min(height - margin, Math.max(margin, y)));
    }

    temperature -= cooling;
  }

  return nodes.map((node) => ({
    id: node.id,
    x: Math.round((xs.get(node.id) ?? 0) * 100) / 100,
    y: Math.round((ys.get(node.id) ?? 0) * 100) / 100,
  }));
}

/**
 * The nodes within `depth` links of one, in either direction.
 *
 * This is the local graph: what a note is connected to, without the rest of the notebook in the
 * way. On a full graph of any size, that is the view that is actually readable — the whole
 * picture answers "how does my thinking hang together", and this one answers "what does *this*
 * touch", which is the question asked while writing.
 */
export function neighbourhood(
  edges: readonly LayoutEdge[],
  focusId: string,
  depth: number,
): Set<string> {
  const found = new Set<string>([focusId]);
  let frontier = [focusId];

  for (let step = 0; step < Math.max(0, depth); step++) {
    const nextFrontier: string[] = [];
    for (const edge of edges) {
      if (frontier.includes(edge.from) && !found.has(edge.to)) {
        found.add(edge.to);
        nextFrontier.push(edge.to);
      }
      if (frontier.includes(edge.to) && !found.has(edge.from)) {
        found.add(edge.from);
        nextFrontier.push(edge.from);
      }
    }
    if (nextFrontier.length === 0) break;
    frontier = nextFrontier;
  }

  return found;
}
