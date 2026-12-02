import { useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, type WebGraphData } from '../api.ts';
import { mountGraph, courseColours, type GraphHandle } from '../graph-view.ts';
import { Pill } from '../ui.tsx';
import { t, tp } from '../i18n.ts';

/**
 * The web: every course, topic and note, and what connects them — Obsidian's graph view over the
 * whole term. Drag a dot, drag the background, wheel to zoom; point at a dot to light its
 * neighbours; click it to see what it is and go there.
 */
export function WebMap({
  notify, onStudy, onOpenNote,
}: {
  notify: (text: string, danger?: boolean) => void;
  onStudy: (nodeId: string, taskId: string | null, title: string, mode?: 'read' | 'test') => void;
  onOpenNote: (noteId: string) => void;
}) {
  const [data, setData] = useState<WebGraphData | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [courseId, setCourseId] = useState<string>('');
  const [showNotes, setShowNotes] = useState(true);
  const [showPrereq, setShowPrereq] = useState(true);
  const [showCourse, setShowCourse] = useState(true);
  const canvas = useRef<HTMLCanvasElement>(null);
  const handle = useRef<GraphHandle | null>(null);

  useEffect(() => {
    void api.webGraph().then(setData).catch((e) => notify(e instanceof ApiError ? e.message : String(e), true));
  }, [notify]);

  const colours = useMemo(() => courseColours((data?.courses ?? []).map((c) => c.id)), [data]);

  useEffect(() => {
    if (!data || !canvas.current) return;
    handle.current = mountGraph(canvas.current, data.nodes, data.edges, { colours, onSelect: setSelected });
    return () => {
      handle.current?.destroy();
      handle.current = null;
    };
  }, [data, colours]);

  useEffect(() => {
    const kinds = new Set<string>(['topic', ...(showCourse ? ['course'] : []), ...(showNotes ? ['note'] : [])]);
    const edgeKinds = new Set<string>([...(showCourse ? ['course'] : []), ...(showPrereq ? ['prerequisite'] : []), 'note-topic', 'note-note']);
    handle.current?.setVisible(kinds, edgeKinds, courseId || null);
  }, [showNotes, showPrereq, showCourse, courseId, data]);

  useEffect(() => handle.current?.setQuery(query), [query]);

  const node = data?.nodes.find((n) => n.id === selected) ?? null;
  const links = useMemo(() => {
    if (!data || !node) return [];
    const ids = new Set<string>();
    for (const e of data.edges) {
      if (e.from === node.id) ids.add(e.to);
      if (e.to === node.id) ids.add(e.from);
    }
    return data.nodes.filter((n) => ids.has(n.id));
  }, [data, node]);

  const counts = data
    ? {
        topics: data.nodes.filter((n) => n.kind === 'topic').length,
        notes: data.nodes.filter((n) => n.kind === 'note').length,
        learned: data.nodes.filter((n) => n.state === 'learned').length,
      }
    : null;

  return (
    <div className="web-map">
      <div className="web-toolbar">
        <input className="web-search" placeholder={t('webmap.find_a_topic_or_a')} value={query} onChange={(e) => setQuery(e.target.value)} />
        <select value={courseId} onChange={(e) => setCourseId(e.target.value)}>
          <option value="">{t('webmap.every_course')}</option>
          {(data?.courses ?? []).map((c) => (
            <option key={c.id} value={c.id}>{c.label} · {c.title}</option>
          ))}
        </select>
        <label className="web-toggle"><input type="checkbox" checked={showNotes} onChange={(e) => setShowNotes(e.target.checked)} />{' '}{t('webmap.notes')}</label>
        <label className="web-toggle"><input type="checkbox" checked={showPrereq} onChange={(e) => setShowPrereq(e.target.checked)} />{' '}{t('webmap.prerequisites')}</label>
        <label className="web-toggle"><input type="checkbox" checked={showCourse} onChange={(e) => setShowCourse(e.target.checked)} />{' '}{t('webmap.courses')}</label>
        <div className="spacer" />
        <button className="btn sm" onClick={() => handle.current?.fit()}>{t('webmap.fit')}</button>
      </div>

      <div className="web-stage">
        <canvas ref={canvas} className="web-canvas" />
        {!data && <div className="web-empty">{t('webmap.drawing_the_web')}</div>}

        <div className="web-legend">
          {(data?.courses ?? []).map((c) => (
            <button key={c.id} className={`web-course${courseId === c.id ? ' on' : ''}`} onClick={() => setCourseId(courseId === c.id ? '' : c.id)}>
              <i style={{ background: colours[c.id] }} />{c.label}
            </button>
          ))}
          <span className="web-key"><i className="k learned" /> {t('today.legend.learned')} <i className="k started" /> {t('today.legend.started')} <i className="k untouched" /> {t('today.legend.untouched')} <i className="k note" /> {t('webmap.noteKey')}</span>
          {counts && <span className="web-key muted">{t('webmap.topics_learned_notes', { learned: counts.learned, topics: counts.topics, notes: counts.notes })}</span>}
        </div>

        {node && (
          <aside className="web-panel">
            <div className="row">
              <span className="small muted">{node.kind === 'course' ? t('webmap.course') : node.kind === 'topic' ? `${node.course ?? ''}${node.weekNo ? ` · ${t('common.weekN', { n: node.weekNo })}` : ''}` : `${t('webmap.noteWord')}${node.course ? ` · ${node.course}` : ''}`}</span>
              <div className="spacer" />
              <button className="btn sm ghost" onClick={() => { setSelected(null); handle.current?.select(null); }}>×</button>
            </div>
            <h3 className="web-title">{node.label}</h3>
            {node.kind === 'topic' && (
              <>
                <div className="row wrap" style={{ gap: 6 }}>
                  <Pill tone={node.state === 'learned' ? 'ok' : node.state === 'started' ? 'warn' : undefined}>
                    {node.state === 'learned' ? 'learned' : node.state === 'started' ? 'started' : t('webmap.not_started')}
                  </Pill>
                  {node.cards > 0 && <Pill>{tp('webmap.cards', node.cards)}</Pill>}
                </div>
                <div className="row" style={{ gap: 8, marginTop: 12 }}>
                  <button className="btn sm primary" onClick={() => onStudy(node.id, null, node.label, 'read')}>{t('webmap.study')}</button>
                  <button className="btn sm" onClick={() => onStudy(node.id, null, node.label, 'test')}>{t('webmap.test_me')}</button>
                </div>
              </>
            )}
            {node.kind === 'note' && (
              <button className="btn sm primary" style={{ marginTop: 8 }} onClick={() => onOpenNote(node.id.replace(/^note:/, ''))}>{t('webmap.open_the_note')}</button>
            )}
            {node.kind === 'course' && (
              <button className="btn sm" style={{ marginTop: 8 }} onClick={() => setCourseId(node.courseId ?? '')}>{t('webmap.show_only_this_course')}</button>
            )}
            {links.length > 0 && (
              <>
                <div className="small muted" style={{ marginTop: 14 }}>{t('webmap.connected_to')}</div>
                <div className="web-links">
                  {links.slice(0, 30).map((l) => (
                    <button key={l.id} className="web-link" onClick={() => { setSelected(l.id); handle.current?.select(l.id); }}>
                      <i style={{ background: l.kind === 'note' ? '#b9b2ff' : colours[l.courseId ?? ''] ?? '#8b93a8' }} />
                      {l.label}
                    </button>
                  ))}
                </div>
              </>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
