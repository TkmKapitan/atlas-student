import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type Course, type GraphView, type GraphNode, type TopicRoute } from '../api.ts';
import { Card, Pill, Empty, pct } from '../ui.tsx';
import { WebMap } from './WebMap.tsx';

/**
 * The knowledge map.
 *
 * Drawn as SVG rather than a canvas or a graph library: a few hundred nodes is nothing for the
 * DOM, and it keeps the picture selectable, zoomable by the browser, and readable by a screen
 * reader — none of which a canvas gives you.
 *
 * The layout arrives from the server already computed. That is deliberate: the arithmetic is
 * deterministic and lives beside the engine that owns the graph, so the same syllabus draws the
 * same picture on every device. A client that positioned nodes itself would not.
 *
 * Colour carries state, and never carries it alone — every node is labelled, and the panel on
 * the right says in words what the picture says in colour.
 */
/** The knowledge map: the web (as Obsidian draws notes), or the order of study. */
export function KnowledgeMap({
  notify, onStudy, onOpenNote,
}: {
  notify: (text: string, danger?: boolean) => void;
  onStudy: (nodeId: string, taskId: string | null, title: string, mode?: 'read' | 'test') => void;
  onOpenNote: (noteId: string) => void;
}) {
  const [tab, setTab] = useState<'web' | 'order'>('web');
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Knowledge map</h1>
          <div className="page-sub">
            {tab === 'web'
              ? 'Every course, topic and note, and what connects them. Drag, zoom, point at a dot to light its neighbours.'
              : 'Left to right is order of dependency. Nothing sits to the left of something it needs.'}
          </div>
        </div>
        <div className="row" style={{ gap: 6 }}>
          <button className={`btn sm${tab === 'web' ? ' primary' : ''}`} onClick={() => setTab('web')}>Web</button>
          <button className={`btn sm${tab === 'order' ? ' primary' : ''}`} onClick={() => setTab('order')}>Order of study</button>
        </div>
      </div>
      {tab === 'web' ? <WebMap notify={notify} onStudy={onStudy} onOpenNote={onOpenNote} /> : <OrderMap notify={notify} />}
    </>
  );
}

function OrderMap({ notify }: { notify: (text: string, danger?: boolean) => void }) {
  const [courses, setCourses] = useState<Course[]>([]);
  const [courseId, setCourseId] = useState('');
  const [graph, setGraph] = useState<GraphView | null>(null);
  const [selected, setSelected] = useState<TopicRoute | null>(null);

  const fail = useCallback(
    (e: unknown) => notify(e instanceof ApiError ? e.message : String(e), true),
    [notify],
  );

  useEffect(() => {
    void (async () => {
      try {
        setCourses(await api.courses());
      } catch (e) {
        fail(e);
      }
    })();
  }, [fail]);

  useEffect(() => {
    void (async () => {
      try {
        setGraph(await api.graph(courseId || undefined));
        setSelected(null);
      } catch (e) {
        fail(e);
      }
    })();
  }, [courseId, fail]);

  const open = async (nodeId: string) => {
    try {
      setSelected(await api.topicRoute(nodeId));
    } catch (e) {
      fail(e);
    }
  };

  return (
    <>
      <div className="row" style={{ justifyContent: 'flex-end', marginBottom: 12 }}>
        <select value={courseId} onChange={(e) => setCourseId(e.target.value)} style={{ maxWidth: 240 }}>
          <option value="">All courses</option>
          {courses.map((c) => (
            <option key={c.id} value={c.id}>{c.title}</option>
          ))}
        </select>
      </div>

      {graph?.note && <div className="banner warn">{graph.note}</div>}

      <div className="grid cols-2" style={{ gridTemplateColumns: 'minmax(0, 2fr) minmax(0, 1fr)' }}>
        <Card title="The map">
          {!graph || graph.nodes.length === 0 ? (
            <Empty>No topics yet.</Empty>
          ) : (
            <>
              <Diagram graph={graph} selectedId={selected?.nodeId ?? null} onPick={(id) => void open(id)} />
              <div className="row wrap legend">
                <Key className="mastered" label="done" />
                <Key className="ready" label="ready to start" />
                <Key className="blocked" label="blocked" />
                <Key className="untouched" label="not started" />
              </div>
            </>
          )}
        </Card>

        <div className="grid">
          <Card title="Start here">
            <p className="small muted" style={{ marginTop: 0 }}>
              Reachable now, ordered by how much finishing each one opens up — which is rarely
              the same as what you are worst at.
            </p>
            {!graph || graph.ready.length === 0 ? (
              <Empty>Nothing is unblocked, or everything is done.</Empty>
            ) : (
              <div className="list">
                {graph.ready.map((topic) => (
                  <button key={topic.nodeId} className="list-row" onClick={() => void open(topic.nodeId)}>
                    <span style={{ textAlign: 'left' }}>{topic.label}</span>
                    <div className="spacer" />
                    {topic.unblocks > 0 && (
                      <span className="small" style={{ color: 'var(--dim)' }}>
                        opens {topic.unblocks}
                      </span>
                    )}
                    <span className="mono small">{pct(topic.mastery)}</span>
                  </button>
                ))}
              </div>
            )}
          </Card>

          {selected && <Route route={selected} />}

          {graph && (
            <Card title="Shape">
              <div className="row wrap" style={{ gap: 18 }}>
                <Figure value={graph.nodes.length} label="topics" />
                <Figure value={graph.depth} label="longest chain" />
                <Figure value={graph.isolated.length} label="standalone" />
              </div>
              {graph.cycles.length > 0 && (
                <div className="banner danger" style={{ marginTop: 12, marginBottom: 0 }}>
                  {graph.cycles.length} prerequisite chain(s) loop back on themselves. Remove one
                  link in each — until then nothing in the loop can ever be reached.
                </div>
              )}
            </Card>
          )}
        </div>
      </div>
    </>
  );
}

/** Node box geometry, in SVG units. */
const BOX = { width: 150, height: 42, gapX: 74, gapY: 18 };

function Diagram({
  graph,
  selectedId,
  onPick,
}: {
  graph: GraphView;
  selectedId: string | null;
  onPick: (nodeId: string) => void;
}) {
  const at = new Map(graph.nodes.map((n) => [n.id, n]));
  const x = (node: GraphNode) => node.layer * (BOX.width + BOX.gapX);
  const y = (node: GraphNode) => node.row * (BOX.height + BOX.gapY);

  const width = graph.layerCount * (BOX.width + BOX.gapX);
  const height = Math.max(1, graph.widest) * (BOX.height + BOX.gapY);

  // Highlight the selected node's immediate neighbourhood, which is what makes a dense map
  // legible: everything else stays visible but recedes.
  const near = new Set<string>();
  if (selectedId) {
    near.add(selectedId);
    for (const edge of graph.edges) {
      if (edge.from === selectedId) near.add(edge.to);
      if (edge.to === selectedId) near.add(edge.from);
    }
  }

  return (
    <div className="map-scroll">
      <svg
        viewBox={`-10 -10 ${width + 20} ${height + 20}`}
        style={{ width: '100%', minWidth: Math.min(width, 1400), height: 'auto' }}
        role="img"
        aria-label={`Knowledge map with ${graph.nodes.length} topics`}
      >
        <defs>
          <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor" />
          </marker>
        </defs>

        {graph.edges.map((edge) => {
          const from = at.get(edge.from);
          const to = at.get(edge.to);
          if (!from || !to) return null;

          const x1 = x(from) + BOX.width;
          const y1 = y(from) + BOX.height / 2;
          const x2 = x(to);
          const y2 = y(to) + BOX.height / 2;
          const mid = (x1 + x2) / 2;

          return (
            <path
              key={`${edge.from}-${edge.to}`}
              className={`map-edge${edge.met ? ' met' : ''}${selectedId && !(near.has(edge.from) && near.has(edge.to)) ? ' far' : ''}`}
              d={`M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`}
              markerEnd="url(#arrow)"
            />
          );
        })}

        {graph.nodes.map((node) => (
          <g
            key={node.id}
            className={`map-node ${node.state}${node.id === selectedId ? ' on' : ''}${selectedId && !near.has(node.id) ? ' far' : ''}`}
            transform={`translate(${x(node)}, ${y(node)})`}
            onClick={() => onPick(node.id)}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') onPick(node.id);
            }}
          >
            <rect width={BOX.width} height={BOX.height} rx="8" />
            <text x="10" y="18">{clip(node.label, 20)}</text>
            <text x="10" y="33" className="map-sub">
              {pct(node.mastery)}
              {node.unblocks > 0 ? ` · opens ${node.unblocks}` : ''}
            </text>
            {node.tier && <text x={BOX.width - 12} y="18" className="map-tier">{node.tier}</text>}
          </g>
        ))}
      </svg>
    </div>
  );
}

function Route({ route }: { route: TopicRoute }) {
  return (
    <Card title={route.label}>
      <div className="row wrap" style={{ marginBottom: 10 }}>
        <Pill tone={route.mastery >= 0.6 ? 'ok' : route.blockers.length === 0 ? 'warn' : 'danger'}>
          {pct(route.mastery)}
        </Pill>
        <span className="small muted">{route.summary}</span>
      </div>

      {route.blockers.length > 0 && (
        <>
          <h3>In the way</h3>
          <p className="small muted" style={{ marginTop: 0 }}>
            Nearest first. Working backwards from the deepest one would send you somewhere you
            cannot reach either.
          </p>
          <div className="list" style={{ marginBottom: 14 }}>
            {route.route.map((step, i) => (
              <div key={step.nodeId} className="list-row">
                <span className="mono small" style={{ color: 'var(--dim)' }}>{i + 1}</span>
                <span>{step.label}</span>
                <div className="spacer" />
                <span className="mono small">{pct(step.mastery)}</span>
              </div>
            ))}
          </div>
        </>
      )}

      {route.unblocks.length > 0 && (
        <>
          <h3>Finishing this opens</h3>
          <p className="small muted" style={{ marginTop: 0, marginBottom: 0 }}>
            {route.unblocks.map((u) => u.label).join(', ')}
          </p>
        </>
      )}
    </Card>
  );
}

const Key = ({ className, label }: { className: string; label: string }) => (
  <span className="legend-key">
    <i className={className} />
    {label}
  </span>
);

const Figure = ({ value, label }: { value: number; label: string }) => (
  <div>
    <div className="stat" style={{ fontSize: 22 }}>{value}</div>
    <div className="stat-sub">{label}</div>
  </div>
);

const clip = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max - 1)}…`;
