import { useCallback, useEffect, useState } from 'react';
import { api, type DocumentRow, type NodeMaterialsView } from '../api.ts';
import { Empty, Pill } from '../ui.tsx';
import { t } from '../i18n.ts';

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

  if (data === null) return <Empty>{t('materials.loading')}</Empty>;
  if (data.topicId === null) return <Empty>{t('materials.this_topic_is_not_part')}</Empty>;
  const topicId = data.topicId;

  if (view === 'class') {
    const stressed =
      data.keyPoints.length > 0 ? (
        <div className="keypoints">
          <div className="small muted">{t('materials.what_the_lecturer_stressed')}</div>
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
        <Empty>{t('materials.no_class_photos_filed_under')}</Empty>
      </>
    ) : (
      <div className="list">
        {stressed}
        {data.notes.map((n) => (
          <div key={n.captureId} className="class-note">
            <a href={api.documentFileUrl(n.documentId)} target="_blank" rel="noreferrer" className="class-note-img">
              {/\.(jpe?g|png)$/i.test(n.filename) ? <img src={api.documentFileUrl(n.documentId)} alt="" loading="lazy" /> : <span>{t('materials.pdf')}</span>}
            </a>
            <div className="small muted">
              {n.weekNo !== null ? t('common.weekN', { n: n.weekNo }) : ''}
              {n.match === 'week' ? t('materials.filed_by_week') : ''}
              {n.capturedAt ? ` · ${n.capturedAt.slice(0, 10)}` : ''}
            </div>
            <button className="btn sm ghost" onClick={() => setOpen(open === n.captureId ? null : n.captureId)}>
              {open === n.captureId ? t('materials.hide_the_text') : t('materials.show_the_text')}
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
      notify(t('materials.kept_for_this_topic'));
      await load();
    } catch (e) {
      fail(e);
    }
  };

  return (
    <div className="list">
      {data.materials.length === 0 ? (
        <Empty>{t('materials.nothing_kept_for_this_topic')}</Empty>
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
              {m.origin === 'atlas' && <Pill>{t('materials.found')}</Pill>}
              {m.why && <div className="small muted">{m.why}</div>}
            </div>
            <div className="spacer" />
            <button
              className="btn sm ghost"
              title={t('materials.remove')}
              onClick={() => void api.removeTopicMaterial(m.id).then(load).catch(fail)}
            >
              ×
            </button>
          </div>
        ))
      )}

      <div className="material-add">
        <div className="small"><strong>{t('materials.add_the_pages_in_the')}</strong></div>
        {reading ? (
          <div className="row wrap" style={{ gap: 6 }}>
            <span className="small muted">{t('materials.from_p_to', { filename: reading.filename, page: page })}</span>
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
              {t('materials.keep_these_pages')}
            </button>
          </div>
        ) : (
          <div className="small muted">{t('materials.open_a_book_in_the')}</div>
        )}

        <div className="small" style={{ marginTop: 8 }}><strong>{t('materials.add_a_link')}</strong></div>
        <div className="row wrap" style={{ gap: 6 }}>
          <input className="input" style={{ flex: 2, minWidth: 160 }} value={url} placeholder={t('materials.https')} onChange={(e) => setUrl(e.target.value)} />
          <input className="input" style={{ flex: 1, minWidth: 100 }} value={title} placeholder={t('materials.what_it_is')} onChange={(e) => setTitle(e.target.value)} />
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
            {t('materials.keep')}
          </button>
        </div>
      </div>

      {data.videos.length > 0 && (
        <>
          <div className="small" style={{ marginTop: 8 }}><strong>{t('materials.worth_watching')}</strong></div>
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
