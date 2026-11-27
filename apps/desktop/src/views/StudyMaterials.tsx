import { useCallback, useEffect, useState } from 'react';
import { api, type DocumentRow, type NodeMaterialsView } from '../api.ts';
import { Empty, Pill } from '../ui.tsx';

/**
 * Everything else that teaches the topic being read, beside the book.
 *
 * Two views of one record. **Class notes**: the photos of the board and of the student's own pages
 * filed under this topic (or its week), with the text they were read as. **Pages & links**: the
 * book spans found for the topic or chosen by hand — one click opens them in the reader — plus any
 * link the student keeps for it; the page in the reader right now can be added in one click.
 */
export function StudyMaterials({
  nodeId,
  view,
  documents,
  reading,
  page,
  onOpenPages,
  notify,
  fail,
}: {
  nodeId: string;
  view: 'class' | 'materials';
  documents: DocumentRow[];
  reading: DocumentRow | null;
  page: number;
  onOpenPages: (documentId: string, firstPage: number) => void;
  notify: (t: string, danger?: boolean) => void;
  fail: (e: unknown) => void;
}) {
  const [data, setData] = useState<NodeMaterialsView | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [to, setTo] = useState<number | ''>('');
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');

  const load = useCallback(async () => {
    try {
      setData(await api.nodeMaterials(nodeId));
    } catch (e) {
      fail(e);
    }
  }, [fail, nodeId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (data === null) return <Empty>Loading…</Empty>;
  if (data.topicId === null) return <Empty>This topic is not part of a course syllabus, so nothing is filed under it.</Empty>;
  const topicId = data.topicId;

  if (view === 'class') {
    const stressed =
      data.keyPoints.length > 0 ? (
        <div className="keypoints">
          <div className="small muted">What the lecturer stressed</div>
          <ul className="small prepare-list">
            {data.keyPoints.map((k) => (
              <li key={k.id}><strong>{k.text}</strong></li>
            ))}
          </ul>
        </div>
      ) : null;
    return data.notes.length === 0 ? (
      <>
        {stressed}
        <Empty>No class photos filed under this topic or its week yet. Add them on Add anything, or with Snap on the phone.</Empty>
      </>
    ) : (
      <div className="list">
        {stressed}
        {data.notes.map((n) => (
          <div key={n.captureId} className="class-note">
            <a href={api.documentFileUrl(n.documentId)} target="_blank" rel="noreferrer" className="class-note-img">
              {/\.(jpe?g|png)$/i.test(n.filename) ? <img src={api.documentFileUrl(n.documentId)} alt="" loading="lazy" /> : <span>PDF</span>}
            </a>
            <div className="small muted">
              {n.weekNo !== null ? `Week ${n.weekNo}` : ''}
              {n.match === 'week' ? ' · filed by week' : ''}
              {n.capturedAt ? ` · ${n.capturedAt.slice(0, 10)}` : ''}
            </div>
            <button className="btn sm ghost" onClick={() => setOpen(open === n.captureId ? null : n.captureId)}>
              {open === n.captureId ? 'Hide the text' : 'Show the text'}
            </button>
            {open === n.captureId && <pre className="class-note-text">{n.text}</pre>}
          </div>
        ))}
      </div>
    );
  }

  const add = async (body: Parameters<typeof api.addTopicMaterial>[0]) => {
    try {
      await api.addTopicMaterial(body);
      notify('Kept for this topic.');
      await load();
    } catch (e) {
      fail(e);
    }
  };

  return (
    <div className="list">
      {data.materials.length === 0 ? (
        <Empty>Nothing kept for this topic yet.</Empty>
      ) : (
        data.materials.map((m) => (
          <div key={m.id} className="list-row">
            <div style={{ minWidth: 0 }}>
              {m.kind === 'link' && m.url ? (
                <a href={m.url} target="_blank" rel="noreferrer noopener">{m.title}</a>
              ) : (
                <button
                  className="btn sm ghost"
                  disabled={m.documentId === null || !documents.some((d) => d.id === m.documentId)}
                  onClick={() => m.documentId && onOpenPages(m.documentId, m.pageFrom ?? 1)}
                >
                  {m.title}
                </button>
              )}
              {m.origin === 'atlas' && <Pill>found</Pill>}
              {m.why && <div className="small muted">{m.why}</div>}
            </div>
            <div className="spacer" />
            <button
              className="btn sm ghost"
              title="Remove"
              onClick={() => void api.removeTopicMaterial(m.id).then(load).catch(fail)}
            >
              ×
            </button>
          </div>
        ))
      )}

      <div className="material-add">
        <div className="small"><strong>Add the pages in the reader</strong></div>
        {reading ? (
          <div className="row wrap" style={{ gap: 6 }}>
            <span className="small muted">{reading.filename}, from p. {page} to</span>
            <input
              className="input"
              style={{ width: 70 }}
              type="number"
              min={page}
              value={to}
              placeholder={String(page)}
              onChange={(e) => setTo(e.target.value === '' ? '' : Number(e.target.value))}
            />
            <button
              className="btn sm"
              onClick={() =>
                void add({ topicId, kind: 'book_pages', documentId: reading.id, pageFrom: page, pageTo: to === '' ? page : Math.max(page, Number(to)) })
              }
            >
              Keep these pages
            </button>
          </div>
        ) : (
          <div className="small muted">Open a book in the reader first.</div>
        )}

        <div className="small" style={{ marginTop: 8 }}><strong>Add a link</strong></div>
        <div className="row wrap" style={{ gap: 6 }}>
          <input className="input" style={{ flex: 2, minWidth: 160 }} value={url} placeholder="https://…" onChange={(e) => setUrl(e.target.value)} />
          <input className="input" style={{ flex: 1, minWidth: 100 }} value={title} placeholder="what it is" onChange={(e) => setTitle(e.target.value)} />
          <button
            className="btn sm"
            disabled={!/^https:\/\/\S+$/i.test(url.trim())}
            onClick={() => {
              void add({ topicId, kind: 'link', url: url.trim(), title: title.trim() }).then(() => {
                setUrl('');
                setTitle('');
              });
            }}
          >
            Keep
          </button>
        </div>
      </div>

      {data.videos.length > 0 && (
        <>
          <div className="small" style={{ marginTop: 8 }}><strong>Worth watching</strong></div>
          <div className="video-list">
            {data.videos.map((v) => (
              <a key={v.videoId} className="video-card" href={v.url} target="_blank" rel="noreferrer noopener">
                <img src={`https://i.ytimg.com/vi/${v.videoId}/mqdefault.jpg`} alt="" loading="lazy" />
                <span className="video-meta">
                  <strong className="small">{v.title}</strong>
                  <span className="small muted">{v.channel} · {v.why}</span>
                </span>
              </a>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
