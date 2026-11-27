import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type PrepareItemView } from '../api.ts';
import { Card, Empty, Pill } from '../ui.tsx';

/**
 * The next class in every course, and what to do before it.
 *
 * Where the class actually is comes from the student's own photos of the board — carried forward
 * at the class's pace, not the catalogue's — so "prepare for the next lecture" means the lecture
 * that is really coming. For that topic: the pages that teach it, the last class's photos, a few
 * videos chosen because the notes mention what they explain, and two ways in — read it properly,
 * or say "I studied it already" and go straight to the check that decides whether it is learned.
 */
export function Prepare({
  notify,
  onStudy,
}: {
  notify: (t: string, danger?: boolean) => void;
  onStudy: (nodeId: string, taskId: string | null, title: string, mode?: 'read' | 'test') => void;
}) {
  const [items, setItems] = useState<PrepareItemView[] | null>(null);

  const load = useCallback(async () => {
    try {
      const list = await api.prepare();
      // The class that comes first, first.
      list.sort((a, b) => (a.pace.nextClass?.startsAt ?? '9999').localeCompare(b.pace.nextClass?.startsAt ?? '9999'));
      setItems(list);
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    }
  }, [notify]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Prepare</h1>
          <div className="page-sub">
            The next class in each course, at the pace your notes say the class is really going — and
            what to read, look at and watch before it.
          </div>
        </div>
        <div className="spacer" />
        <button className="btn small" onClick={() => void load()}>Refresh</button>
      </div>

      {items === null ? (
        <Card><Empty>Working out where each class is…</Empty></Card>
      ) : items.length === 0 ? (
        <Card><Empty>No courses yet.</Empty></Card>
      ) : (
        <div className="grid">
          {items.map((item) => (
            <PrepareCard key={item.pace.courseId} item={item} onStudy={onStudy} />
          ))}
        </div>
      )}
    </>
  );
}

const when = (iso: string): string => {
  const d = new Date(iso);
  return d.toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
};

function PrepareCard({
  item,
  onStudy,
}: {
  item: PrepareItemView;
  onStudy: (nodeId: string, taskId: string | null, title: string, mode?: 'read' | 'test') => void;
}) {
  const { pace } = item;
  const next = pace.nextTopic;
  return (
    <Card title={`${pace.code ? `${pace.code} · ` : ''}${pace.title}`}>
      <div className="row wrap" style={{ gap: 8 }}>
        {pace.nextClass ? (
          <Pill>
            next class {when(pace.nextClass.startsAt)}
            {pace.nextClass.location ? ` · ${pace.nextClass.location}` : ''}
          </Pill>
        ) : (
          <Pill tone="warn">no class in the next three weeks</Pill>
        )}
        {pace.behindBy !== null && pace.behindBy >= 1 && <Pill tone="warn">class {pace.behindBy} wk behind the catalogue</Pill>}
        {pace.notesMode.mode === 'catalogue' && <Pill>follows the catalogue</Pill>}
        {item.gate?.state === 'learned' && <Pill tone="ok">learned</Pill>}
        {item.gate?.state === 'reread' && <Pill tone="danger">not learned — read again</Pill>}
      </div>
      <p className="small muted" style={{ margin: '8px 0' }}>{pace.line}</p>

      {next ? (
        <>
          <div className="prepare-topic">
            <div className="small muted">Most likely next{next.weekNo !== null ? ` · week ${next.weekNo}` : ''}</div>
            <strong>{next.title}</strong>
            <div className="small muted">{next.why}</div>
            {item.keyPoints.length > 0 && (
              <div className="keypoints">
                <div className="small muted">The lecturer stressed</div>
                <ul className="small prepare-list">
                  {item.keyPoints.map((k) => (
                    <li key={k.id}><strong>{k.text}</strong></li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          <div className="row wrap" style={{ gap: 8, marginTop: 10 }}>
            {next.nodeId && (
              <>
                <button className="btn primary" onClick={() => onStudy(next.nodeId!, null, next.title, 'read')}>
                  Prepare — read it
                </button>
                <button
                  className="btn"
                  disabled={item.gate?.state === 'reread'}
                  title={item.gate?.state === 'reread' ? 'The last check was not passed: read it again first' : 'Go straight to the check'}
                  onClick={() => onStudy(next.nodeId!, null, next.title, 'test')}
                >
                  I studied it — test me
                </button>
              </>
            )}
          </div>

          <div className="prepare-grid">
            <div>
              <h4 className="prepare-h">Where it is taught</h4>
              {item.materials.length === 0 ? (
                <p className="small muted">
                  No pages yet — they are found the first time you open it to read, and you can add your own there.
                </p>
              ) : (
                <ul className="small prepare-list">
                  {item.materials.map((m) => (
                    <li key={m.id}>
                      {m.kind === 'link' && m.url ? (
                        <a href={m.url} target="_blank" rel="noreferrer noopener">{m.title}</a>
                      ) : (
                        m.title
                      )}
                      {m.origin === 'atlas' && <span className="muted"> · found by ATLAS</span>}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div>
              <h4 className="prepare-h">From your class notes</h4>
              {item.notes.length === 0 ? (
                <p className="small muted">
                  {pace.notesMode.mode === 'catalogue'
                    ? 'You take no notes in this course — the catalogue and the book carry it.'
                    : 'No photos filed under this topic yet.'}
                </p>
              ) : (
                <div className="prepare-thumbs">
                  {item.notes.map((n) => (
                    <a key={n.captureId} href={api.documentFileUrl(n.documentId)} target="_blank" rel="noreferrer" title={n.excerpt}>
                      {/\.(jpe?g|png)$/i.test(n.filename) ? <img src={api.documentFileUrl(n.documentId)} alt="" loading="lazy" /> : <span>PDF</span>}
                    </a>
                  ))}
                </div>
              )}
            </div>

            <div>
              <h4 className="prepare-h">Watch</h4>
              {item.videos.length === 0 ? (
                <p className="small muted">Nothing in the video library matches this topic.</p>
              ) : (
                <div className="video-list">
                  {item.videos.map((v) => (
                    <a key={v.videoId} className="video-card" href={v.url} target="_blank" rel="noreferrer noopener">
                      <img src={`https://i.ytimg.com/vi/${v.videoId}/mqdefault.jpg`} alt="" loading="lazy" />
                      <span className="video-meta">
                        <strong className="small">{v.title}</strong>
                        <span className="small muted">{v.channel} · {v.why}</span>
                      </span>
                    </a>
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      ) : (
        <Empty>This course has no weekly topics to predict from.</Empty>
      )}
    </Card>
  );
}
