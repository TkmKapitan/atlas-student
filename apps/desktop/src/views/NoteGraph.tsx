import { useEffect, useMemo, useRef, useState } from 'react';
import { layoutGraph, neighbourhood, type LayoutEdge } from '@atlas/kernel/layout';
import type { NoteGraphView } from '../api.ts';
import { t } from '../i18n.ts';

/**
 * The picture of the notebook.
 *
 * Dots for notes, lines for links, hollow dots for names that have been linked to and never
 * written. It earns its place by showing two things a list cannot: where a subject has actually
 * been thought about — a cluster — and where a note is sitting on its own with nothing connected
 * to it, which for a student is usually a sign they wrote something down once and never came
 * back to it.
 *
 * The arrangement comes from the kernel, so it is the same arrangement every time. A map that
 * rearranges itself between visits teaches the reader nothing.
 */
export function NoteGraph({
  graph,
  focusId,
  onOpen,
  onOpenSlug,
}: {
  graph: NoteGraphView;
  /** The note being read, if any: drawn brighter, and the anchor for the local view. */
  focusId: string | null;
  onOpen: (id: string) => void;
  onOpenSlug: (slug: string) => void;
}) {
  const [local, setLocal] = useState(false);
  const [depth, setDepth] = useState(1);
  const [hover, setHover] = useState<string | null>(null);
  const [view, setView] = useState({ x: 0, y: 0, scale: 1 });
  const dragging = useRef<{ x: number; y: number } | null>(null);

  /**
   * The graph is laid out in the pane's own pixels.
   *
   * Laying it out in a fixed thousand-by-seven-hundred box and letting the SVG scale it to fit
   * looked right in a wide window and turned the labels into two-pixel smudges in a narrow one.
   * Measuring means a dot is a dot and eleven-point text is eleven-point text at any width.
   */
  const paneRef = useRef<SVGSVGElement | null>(null);
  const [size, setSize] = useState({ width: 900, height: 600 });

  useEffect(() => {
    const pane = paneRef.current;
    if (!pane) return;

    const measure = (): void => {
      const box = pane.getBoundingClientRect();
      setSize({
        width: Math.max(320, Math.round(box.width)),
        height: Math.max(280, Math.round(box.height)),
      });
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    return () => observer.disconnect();
  }, []);

  const edges = useMemo<LayoutEdge[]>(
    () => graph.edges.map((e) => ({ from: e.fromId, to: e.toId ?? `wanted:${e.toSlug}` })),
    [graph.edges],
  );

  const shown = useMemo(() => {
    if (!local || !focusId) return null;
    return neighbourhood(edges, focusId, depth);
  }, [local, focusId, depth, edges]);

  const nodes = useMemo(
    () => graph.nodes.filter((n) => shown === null || shown.has(n.id)),
    [graph.nodes, shown],
  );

  const visible = useMemo(() => new Set(nodes.map((n) => n.id)), [nodes]);
  const drawnEdges = useMemo(
    () => edges.filter((e) => visible.has(e.from) && visible.has(e.to) && e.from !== e.to),
    [edges, visible],
  );

  const places = useMemo(() => {
    const positions = layoutGraph(
      nodes.map((n) => ({ id: n.id, weight: 1 + n.degree })),
      drawnEdges,
      { width: size.width, height: size.height },
    );
    return new Map(positions.map((p) => [p.id, p]));
  }, [nodes, drawnEdges, size]);

  /** Everything one link from whatever the pointer is over — the rest is dimmed, not hidden. */
  const near = useMemo(() => {
    if (!hover) return null;
    return neighbourhood(drawnEdges, hover, 1);
  }, [hover, drawnEdges]);

  const zoom = (delta: number, at?: { x: number; y: number }) => {
    setView((current) => {
      const scale = Math.min(4, Math.max(0.4, current.scale * (delta < 0 ? 1.12 : 1 / 1.12)));
      if (!at) return { ...current, scale };
      // Keep the point under the cursor where it is, which is the difference between zooming
      // and being thrown across the canvas.
      const k = scale / current.scale;
      return { scale, x: at.x - (at.x - current.x) * k, y: at.y - (at.y - current.y) * k };
    });
  };

  return (
    <div className="graph-pane">
      <div className="row small graph-controls">
        <button className={`btn small${local ? ' primary' : ''}`} onClick={() => setLocal(!local)} disabled={!focusId}>
          {local ? t('notegraph.local') : t('notegraph.whole_notebook')}
        </button>

        {local && (
          <>
            <span className="muted" style={{ marginLeft: 8 }}>{t('notegraph.depth')}</span>
            <span className="seg">
              {[1, 2, 3].map((d) => (
                <button
                  key={d}
                  aria-pressed={depth === d}
                  className={`btn small${depth === d ? ' on' : ''}`}
                  onClick={() => setDepth(d)}
                >
                  {d}
                </button>
              ))}
            </span>
          </>
        )}

        <div className="spacer" />
        <button className="btn small" onClick={() => zoom(1)}>−</button>
        <button className="btn small" onClick={() => zoom(-1)}>+</button>
        <button className="btn small" onClick={() => setView({ x: 0, y: 0, scale: 1 })}>{t('notegraph.reset')}</button>
      </div>

      <svg
        ref={paneRef}
        className="graph-canvas"
        viewBox={`0 0 ${size.width} ${size.height}`}
        preserveAspectRatio="xMidYMid meet"
        onWheel={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          zoom(e.deltaY, {
            x: ((e.clientX - box.left) / box.width) * size.width,
            y: ((e.clientY - box.top) / box.height) * size.height,
          });
        }}
        onMouseDown={(e) => {
          dragging.current = { x: e.clientX, y: e.clientY };
        }}
        onMouseMove={(e) => {
          const from = dragging.current;
          if (!from) return;
          const box = e.currentTarget.getBoundingClientRect();
          const dx = ((e.clientX - from.x) / box.width) * size.width;
          const dy = ((e.clientY - from.y) / box.height) * size.height;
          dragging.current = { x: e.clientX, y: e.clientY };
          setView((current) => ({ ...current, x: current.x + dx, y: current.y + dy }));
        }}
        onMouseUp={() => {
          dragging.current = null;
        }}
        onMouseLeave={() => {
          dragging.current = null;
          setHover(null);
        }}
      >
        <g transform={`translate(${view.x},${view.y}) scale(${view.scale})`}>
          {drawnEdges.map((edge, i) => {
            const from = places.get(edge.from);
            const to = places.get(edge.to);
            if (!from || !to) return null;

            const lit = near === null || (near.has(edge.from) && near.has(edge.to));
            return (
              <line
                key={i}
                className={`graph-edge${lit ? '' : ' dim'}`}
                x1={from.x}
                y1={from.y}
                x2={to.x}
                y2={to.y}
              />
            );
          })}

          {nodes.map((node) => {
            const place = places.get(node.id);
            if (!place) return null;

            const radius = 5 + Math.min(11, node.degree * 1.7);
            const lit = near === null || near.has(node.id);
            const label = node.title.length > 28 ? `${node.title.slice(0, 27)}…` : node.title;

            return (
              <g
                key={node.id}
                className={`graph-node${node.existing ? '' : ' unwritten'}${node.id === focusId ? ' focus' : ''}${lit ? '' : ' dim'}`}
                onMouseEnter={() => setHover(node.id)}
                onClick={() => (node.existing ? onOpen(node.id) : onOpenSlug(node.slug))}
              >
                <circle cx={place.x} cy={place.y} r={radius} />
                <text x={place.x} y={place.y + radius + 12} textAnchor="middle">
                  {label}
                </text>
              </g>
            );
          })}
        </g>
      </svg>

      <div className="row small muted graph-legend">
        <span>{t('notegraph.notes', { nodes: nodes.length })}</span>
        <span>{t('notegraph.links', { drawnEdges: drawnEdges.length })}</span>
        <span className="legend-key unwritten">{t('notegraph.not_written_yet')}</span>
        {graph.orphans.length > 0 && <span>{t('notegraph.unconnected', { orphans: graph.orphans.length })}</span>}
      </div>
    </div>
  );
}
