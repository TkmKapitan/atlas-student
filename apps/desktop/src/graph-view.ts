/**
 * The web, drawn the way Obsidian's graph view draws notes: dots that push one another apart, lines
 * that pull what is connected together, the whole thing settling as you watch and moving when you
 * pull a dot. Drag a dot to move it, drag the background to pan, wheel or pinch to zoom; pointing
 * at a dot lights it and its neighbours and dims the rest. Labels come in as you zoom.
 *
 * Plain TypeScript over a <canvas> — no React, no library — so the desk and the phone (which
 * imports this same file) draw the same web.
 */

export interface GraphNodeIn {
  readonly id: string;
  readonly kind: 'course' | 'topic' | 'note';
  readonly label: string;
  readonly courseId: string | null;
  readonly state: 'learned' | 'started' | 'untouched' | null;
  readonly cards: number;
}

export interface GraphEdgeIn {
  readonly from: string;
  readonly to: string;
  readonly kind: 'course' | 'prerequisite' | 'note-topic' | 'note-note';
}

export interface GraphOptions {
  /** A colour per course id. */
  readonly colours: Readonly<Record<string, string>>;
  readonly onSelect?: (id: string | null) => void;
  /** Larger touch targets and bigger labels. */
  readonly touch?: boolean;
}

export interface GraphHandle {
  /** Only these node kinds and edge kinds are drawn (and pull on one another). */
  setVisible(kinds: ReadonlySet<string>, edgeKinds: ReadonlySet<string>, courseId: string | null): void;
  /** Nodes whose label contains the text are ringed; the rest fade. */
  setQuery(text: string): void;
  select(id: string | null): void;
  /** Zoom out to show everything. */
  fit(): void;
  destroy(): void;
}

interface N {
  id: string;
  kind: GraphNodeIn['kind'];
  label: string;
  courseId: string | null;
  state: GraphNodeIn['state'];
  r: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  fx: number | null;
  fy: number | null;
  degree: number;
  shown: boolean;
}

interface E {
  s: N;
  t: N;
  kind: GraphEdgeIn['kind'];
  shown: boolean;
}

const NOTE_COLOUR = '#b9b2ff';
const FALLBACK = '#8b93a8';

/** A stable pseudo-random start from the ids, so the web opens the same way each time. */
function seeded(ids: readonly string[]): () => number {
  let h = 2166136261;
  for (const id of [...ids].sort()) for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  let s = h >>> 0 || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x1_0000_0000;
  };
}

export function mountGraph(canvas: HTMLCanvasElement, nodesIn: readonly GraphNodeIn[], edgesIn: readonly GraphEdgeIn[], options: GraphOptions): GraphHandle {
  const ctx = canvas.getContext('2d')!;
  const touch = options.touch === true;
  const random = seeded(nodesIn.map((n) => n.id));
  const byId = new Map<string, N>();
  const nodes: N[] = nodesIn.map((n, i) => {
    const angle = i * 2.399963;
    const radius = 30 + Math.sqrt(i) * 34;
    const node: N = {
      id: n.id,
      kind: n.kind,
      label: n.label,
      courseId: n.courseId,
      state: n.state,
      r: n.kind === 'course' ? 17 : n.kind === 'topic' ? 7 + Math.min(6, Math.sqrt(n.cards) * 1.5) : 5.5,
      x: Math.cos(angle) * radius + (random() - 0.5) * 10,
      y: Math.sin(angle) * radius + (random() - 0.5) * 10,
      vx: 0,
      vy: 0,
      fx: null,
      fy: null,
      degree: 0,
      shown: true,
    };
    byId.set(n.id, node);
    return node;
  });
  const edges: E[] = [];
  for (const e of edgesIn) {
    const s = byId.get(e.from);
    const t = byId.get(e.to);
    if (!s || !t || s === t) continue;
    edges.push({ s, t, kind: e.kind, shown: true });
    s.degree++;
    t.degree++;
  }
  const neighbours = new Map<N, Set<N>>();
  for (const e of edges) {
    if (!neighbours.has(e.s)) neighbours.set(e.s, new Set());
    if (!neighbours.has(e.t)) neighbours.set(e.t, new Set());
    neighbours.get(e.s)!.add(e.t);
    neighbours.get(e.t)!.add(e.s);
  }

  // --- the physics: charge, springs, a pull to the middle --------------------------------------------

  let alpha = 1;
  let alphaTarget = 0;
  const DECAY = 0.0228;

  function tick(): void {
    const shown = nodes.filter((n) => n.shown);
    // Springs: connected dots settle at a distance that suits what they are.
    for (const e of edges) {
      if (!e.shown) continue;
      const rest = e.kind === 'course' ? 58 : e.kind === 'prerequisite' ? 50 : 36;
      const strength = e.kind === 'course' ? 0.25 : e.kind === 'prerequisite' ? 0.35 : 0.5;
      let dx = e.t.x + e.t.vx - e.s.x - e.s.vx;
      let dy = e.t.y + e.t.vy - e.s.y - e.s.vy;
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      const k = ((d - rest) / d) * alpha * strength;
      dx *= k;
      dy *= k;
      const bias = e.s.degree / (e.s.degree + e.t.degree);
      e.t.vx -= dx * bias;
      e.t.vy -= dy * bias;
      e.s.vx += dx * (1 - bias);
      e.s.vy += dy * (1 - bias);
    }
    // Charge: every dot pushes every other away, hubs harder.
    for (let i = 0; i < shown.length; i++) {
      const a = shown[i]!;
      for (let j = i + 1; j < shown.length; j++) {
        const b = shown[j]!;
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let d2 = dx * dx + dy * dy;
        if (d2 > 160_000) continue;
        if (d2 < 1) {
          dx = random() - 0.5;
          dy = random() - 0.5;
          d2 = dx * dx + dy * dy + 1;
        }
        const strength = (a.kind === 'course' && b.kind === 'course' ? -420 : a.kind === 'course' || b.kind === 'course' ? -150 : -70) * alpha;
        const f = strength / d2;
        a.vx += dx * f;
        a.vy += dy * f;
        b.vx -= dx * f;
        b.vy -= dy * f;
      }
    }
    // A gentle pull to the middle, so what has no lines drifts to the edge and not away.
    for (const n of shown) {
      // Hubs are held nearer the middle, so the courses gather as one web instead of drifting apart.
      const pull = n.kind === 'course' ? 0.06 : 0.025;
      n.vx -= n.x * pull * alpha;
      n.vy -= n.y * pull * alpha;
    }
    for (const n of shown) {
      if (n.fx !== null && n.fy !== null) {
        n.x = n.fx;
        n.y = n.fy;
        n.vx = 0;
        n.vy = 0;
        continue;
      }
      n.vx *= 0.6;
      n.vy *= 0.6;
      n.x += n.vx;
      n.y += n.vy;
    }
    alpha += (alphaTarget - alpha) * DECAY;
  }

  // --- the view ------------------------------------------------------------------------------------------

  let scale = 1;
  let ox = 0;
  let oy = 0;
  let hover: N | null = null;
  let selected: N | null = null;
  let query = '';
  let frame = 0;
  let running = true;
  let fitted = false;

  const dpr = () => window.devicePixelRatio || 1;
  function resize(): void {
    const rect = canvas.getBoundingClientRect();
    canvas.width = Math.max(1, Math.round(rect.width * dpr()));
    canvas.height = Math.max(1, Math.round(rect.height * dpr()));
  }
  const observer = new ResizeObserver(() => {
    resize();
    draw();
  });
  observer.observe(canvas);
  resize();

  const toWorld = (px: number, py: number) => ({ x: (px - ox) / scale, y: (py - oy) / scale });

  function fit(): void {
    const shown = nodes.filter((n) => n.shown);
    if (shown.length === 0) return;
    const rect = canvas.getBoundingClientRect();
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of shown) {
      minX = Math.min(minX, n.x - n.r);
      minY = Math.min(minY, n.y - n.r);
      maxX = Math.max(maxX, n.x + n.r);
      maxY = Math.max(maxY, n.y + n.r);
    }
    const w = Math.max(80, maxX - minX);
    const h = Math.max(80, maxY - minY);
    scale = Math.min(2.2, Math.max(0.15, Math.min(rect.width / (w * 1.12), rect.height / (h * 1.12))));
    ox = rect.width / 2 - ((minX + maxX) / 2) * scale;
    oy = rect.height / 2 - ((minY + maxY) / 2) * scale;
  }

  const lit = (): Set<N> | null => {
    const focus = hover ?? selected;
    if (!focus) return null;
    const set = new Set<N>([focus]);
    for (const n of neighbours.get(focus) ?? []) set.add(n);
    return set;
  };

  function colourOf(n: N): string {
    if (n.kind === 'note') return NOTE_COLOUR;
    return (n.courseId && options.colours[n.courseId]) || FALLBACK;
  }

  function draw(): void {
    const rect = canvas.getBoundingClientRect();
    ctx.setTransform(dpr(), 0, 0, dpr(), 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);
    ctx.save();
    ctx.translate(ox, oy);
    ctx.scale(scale, scale);

    const focus = lit();
    const q = query.trim().toLowerCase();
    const matches = (n: N) => q.length > 0 && n.label.toLowerCase().includes(q);

    // Lines first.
    for (const e of edges) {
      if (!e.shown) continue;
      const on = focus ? focus.has(e.s) && focus.has(e.t) : false;
      const faded = (focus && !on) || (q && !matches(e.s) && !matches(e.t));
      ctx.beginPath();
      ctx.moveTo(e.s.x, e.s.y);
      ctx.lineTo(e.t.x, e.t.y);
      ctx.lineWidth = (on ? 1.8 : e.kind === 'prerequisite' ? 1.2 : 0.8) / Math.max(0.6, scale);
      ctx.strokeStyle = on
        ? 'rgba(201, 193, 255, 0.9)'
        : e.kind === 'prerequisite'
          ? `rgba(139, 124, 255, ${faded ? 0.08 : 0.45})`
          : `rgba(148, 163, 214, ${faded ? 0.05 : 0.22})`;
      ctx.stroke();
      if (e.kind === 'prerequisite' && !faded) {
        // An arrowhead toward the topic that needs it.
        const dx = e.t.x - e.s.x;
        const dy = e.t.y - e.s.y;
        const d = Math.sqrt(dx * dx + dy * dy) || 1;
        const ux = dx / d;
        const uy = dy / d;
        const tipX = e.t.x - ux * (e.t.r + 2);
        const tipY = e.t.y - uy * (e.t.r + 2);
        const size = 5 / Math.max(0.7, scale);
        ctx.beginPath();
        ctx.moveTo(tipX, tipY);
        ctx.lineTo(tipX - ux * size - uy * size * 0.6, tipY - uy * size + ux * size * 0.6);
        ctx.lineTo(tipX - ux * size + uy * size * 0.6, tipY - uy * size - ux * size * 0.6);
        ctx.closePath();
        ctx.fillStyle = on ? 'rgba(201, 193, 255, 0.9)' : 'rgba(139, 124, 255, 0.55)';
        ctx.fill();
      }
    }

    // Then the dots.
    for (const n of nodes) {
      if (!n.shown) continue;
      const on = focus ? focus.has(n) : true;
      const hit = matches(n);
      const faded = (focus && !on) || (q.length > 0 && !hit);
      const colour = colourOf(n);
      ctx.globalAlpha = faded ? 0.18 : 1;
      ctx.beginPath();
      ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2);
      if (n.kind === 'topic') {
        // Learned: solid. Started: half. Untouched: a ring only.
        ctx.fillStyle = colour;
        ctx.globalAlpha *= n.state === 'learned' ? 1 : n.state === 'started' ? 0.55 : 0.16;
        ctx.fill();
        ctx.globalAlpha = faded ? 0.18 : 1;
        ctx.lineWidth = 1.6 / Math.max(0.6, scale);
        ctx.strokeStyle = colour;
        ctx.stroke();
      } else if (n.kind === 'course') {
        const g = ctx.createRadialGradient(n.x - n.r / 3, n.y - n.r / 3, 1, n.x, n.y, n.r);
        g.addColorStop(0, '#ffffff');
        g.addColorStop(0.25, colour);
        g.addColorStop(1, colour);
        ctx.fillStyle = g;
        ctx.fill();
        ctx.lineWidth = 3 / Math.max(0.6, scale);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
        ctx.stroke();
      } else {
        ctx.fillStyle = colour;
        ctx.fill();
      }
      if (n === selected || hit) {
        ctx.beginPath();
        ctx.arc(n.x, n.y, n.r + 4 / scale, 0, Math.PI * 2);
        ctx.lineWidth = 2 / scale;
        ctx.strokeStyle = n === selected ? '#ffc857' : '#4cc9f0';
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }

    // Labels: the courses always; the rest as you zoom in, or when lit.
    const base = touch ? 13 : 12;
    for (const n of nodes) {
      if (!n.shown) continue;
      const on = focus ? focus.has(n) : false;
      const show = n.kind === 'course' || on || matches(n) || n === selected || (n.kind === 'topic' && scale > 1.15) || scale > 1.9;
      if (!show) continue;
      if (focus && !on && n.kind !== 'course') continue;
      const size = (n.kind === 'course' ? base + 3 : base) / Math.max(0.55, Math.min(scale, 1.6));
      ctx.font = `${n.kind === 'course' ? 700 : 500} ${size}px "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      const text = n.label.length > 46 ? `${n.label.slice(0, 44)}…` : n.label;
      const y = n.y + n.r + 3 / scale;
      ctx.lineWidth = 3 / scale;
      ctx.strokeStyle = 'rgba(12, 15, 22, 0.9)';
      ctx.strokeText(text, n.x, y);
      ctx.fillStyle = on || n === selected ? '#ffffff' : n.kind === 'course' ? '#eef1f8' : 'rgba(220, 225, 240, 0.85)';
      ctx.fillText(text, n.x, y);
    }
    ctx.restore();
  }

  // Settle a little before the first picture, then let it move.
  for (let i = 0; i < 160; i++) tick();
  fit();
  fitted = true;
  // Once it has settled, it is framed again — unless the student has started moving it about.
  let touched = false;
  let reframed = false;
  /*
   * Drawn only when something moved: the layout still settling, or the student pointing, dragging,
   * zooming, searching or choosing. Settled and left alone, the picture is not painted again —
   * repainting it every frame kept a core and the battery busy for nothing.
   */
  let dirty = true;
  const invalidate = (): void => {
    dirty = true;
  };
  function loop(): void {
    if (!running) return;
    const moving = alpha > 0.002 || alphaTarget > 0;
    if (moving) {
      tick();
      if (!fitted) fit();
      if (!reframed && !touched && alpha < 0.03) {
        fit();
        reframed = true;
      }
    }
    if (moving || dirty) {
      draw();
      dirty = false;
    }
    frame = requestAnimationFrame(loop);
  }
  frame = requestAnimationFrame(loop);

  // --- pointing ---------------------------------------------------------------------------------------------

  const pointers = new Map<number, { x: number; y: number }>();
  let dragging: N | null = null;
  let panning = false;
  let moved = 0;
  let pinch: { d: number; scale: number; cx: number; cy: number } | null = null;

  const local = (e: PointerEvent | WheelEvent) => {
    const rect = canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };
  function nodeAt(px: number, py: number): N | null {
    const w = toWorld(px, py);
    const slack = (touch ? 14 : 6) / scale;
    let best: N | null = null;
    let bestD = Infinity;
    for (const n of nodes) {
      if (!n.shown) continue;
      const d = Math.hypot(n.x - w.x, n.y - w.y);
      if (d <= n.r + slack && d < bestD) {
        best = n;
        bestD = d;
      }
    }
    return best;
  }

  function down(e: PointerEvent): void {
    touched = true;
    canvas.setPointerCapture(e.pointerId);
    const p = local(e);
    pointers.set(e.pointerId, p);
    moved = 0;
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()] as [{ x: number; y: number }, { x: number; y: number }];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), scale, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
      dragging = null;
      panning = false;
      return;
    }
    const n = nodeAt(p.x, p.y);
    if (n) {
      dragging = n;
      const w = toWorld(p.x, p.y);
      n.fx = w.x;
      n.fy = w.y;
      alphaTarget = 0.3;
      alpha = Math.max(alpha, 0.3);
    } else {
      panning = true;
    }
  }

  function move(e: PointerEvent): void {
    const p = local(e);
    const last = pointers.get(e.pointerId);
    if (!last) {
      const n = nodeAt(p.x, p.y);
      if (n !== hover) {
        hover = n;
        canvas.style.cursor = n ? 'pointer' : 'grab';
      }
      return;
    }
    moved += Math.hypot(p.x - last.x, p.y - last.y);
    pointers.set(e.pointerId, p);
    if (pinch && pointers.size === 2) {
      const [a, b] = [...pointers.values()] as [{ x: number; y: number }, { x: number; y: number }];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const next = Math.min(5, Math.max(0.12, pinch.scale * (d / pinch.d)));
      const w = toWorld(pinch.cx, pinch.cy);
      scale = next;
      ox = pinch.cx - w.x * scale;
      oy = pinch.cy - w.y * scale;
      return;
    }
    if (dragging) {
      const w = toWorld(p.x, p.y);
      dragging.fx = w.x;
      dragging.fy = w.y;
    } else if (panning) {
      ox += p.x - last.x;
      oy += p.y - last.y;
      canvas.style.cursor = 'grabbing';
    }
  }

  function up(e: PointerEvent): void {
    const p = local(e);
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
    if (dragging) {
      dragging.fx = null;
      dragging.fy = null;
      alphaTarget = 0;
      if (moved < 6) select(dragging);
      dragging = null;
    } else if (panning && moved < 6) {
      select(nodeAt(p.x, p.y));
    }
    panning = false;
    canvas.style.cursor = hover ? 'pointer' : 'grab';
  }

  function wheel(e: WheelEvent): void {
    e.preventDefault();
    touched = true;
    const p = local(e);
    const w = toWorld(p.x, p.y);
    scale = Math.min(5, Math.max(0.12, scale * Math.exp(-e.deltaY * 0.0015)));
    ox = p.x - w.x * scale;
    oy = p.y - w.y * scale;
  }

  function leave(): void {
    if (pointers.size === 0) hover = null;
  }

  canvas.style.touchAction = 'none';
  canvas.style.cursor = 'grab';
  canvas.addEventListener('pointerdown', down);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('pointerleave', leave);
  canvas.addEventListener('wheel', wheel, { passive: false });
  const INPUTS = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'pointerleave', 'wheel'] as const;
  for (const kind of INPUTS) canvas.addEventListener(kind, invalidate, { passive: true });

  function select(n: N | null): void {
    selected = n;
    options.onSelect?.(n ? n.id : null);
  }

  return {
    setVisible(kinds, edgeKinds, courseId) {
      for (const n of nodes) n.shown = kinds.has(n.kind) && (courseId === null || n.courseId === courseId);
      for (const e of edges) e.shown = edgeKinds.has(e.kind) && e.s.shown && e.t.shown;
      alpha = Math.max(alpha, 0.6);
      fitted = false;
      window.setTimeout(() => {
        fitted = true;
      }, 900);
    },
    setQuery(text) {
      query = text;
      invalidate();
    },
    select(id) {
      selected = id ? byId.get(id) ?? null : null;
      invalidate();
    },
    fit() {
      fit();
      invalidate();
    },
    destroy() {
      running = false;
      cancelAnimationFrame(frame);
      observer.disconnect();
      canvas.removeEventListener('pointerdown', down);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('pointercancel', up);
      canvas.removeEventListener('pointerleave', leave);
      canvas.removeEventListener('wheel', wheel);
      for (const kind of INPUTS) canvas.removeEventListener(kind, invalidate);
    },
  };
}

/** One colour per course, from a palette that reads on the dark ground. */
export const COURSE_PALETTE = ['#8b7cff', '#4cc9f0', '#3ddc97', '#ffc857', '#ff8fab', '#ff9f43', '#a0e7e5', '#f15bb5', '#9bf6ff', '#c0eb75'];

export function courseColours(courseIds: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  courseIds.forEach((id, i) => {
    out[id] = COURSE_PALETTE[i % COURSE_PALETTE.length]!;
  });
  return out;
}
