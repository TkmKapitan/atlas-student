import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type PrepareItemView } from '../api.ts';
import { Card, Empty, Pill } from '../ui.tsx';
import { t, serverText, serverJoined } from '../i18n.ts';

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
          <h1>{t('prepare.prepare')}</h1>
          <div className="page-sub">
            {t('prepare.the_next_class_in_each')}
          </div>
        </div>
        <div className="spacer" />
        <button className="btn small" onClick={() => void load()}>{t('prepare.refresh')}</button>
      </div>

      {items === null ? (
        <Card><Empty>{t('prepare.working_out_where_each_class')}</Empty></Card>
      ) : items.length === 0 ? (
        <Card><Empty>{t('prepare.no_courses_yet')}</Empty></Card>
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
            {t('prepare.nextClass', { when: when(pace.nextClass.startsAt) })}
            {pace.nextClass.location ? ` · ${pace.nextClass.location}` : ''}
          </Pill>
        ) : (
          <Pill tone="warn">{t('prepare.no_class_in_the_next')}</Pill>
        )}
        {pace.behindBy !== null && pace.behindBy >= 1 && <Pill tone="warn">{t('prepare.class_wk_behind_the_catalogue', { behindBy: pace.behindBy })}</Pill>}
        {pace.notesMode.mode === 'catalogue' && <Pill>{t('prepare.follows_the_catalogue')}</Pill>}
        {item.gate?.state === 'learned' && <Pill tone="ok">{t('prepare.learned')}</Pill>}
        {item.gate?.state === 'reread' && <Pill tone="danger">{t('prepare.not_learned_read_again')}</Pill>}
      </div>
      <p className="small muted" style={{ margin: '8px 0' }}>{serverJoined(pace.line)}</p>

      {next ? (
        <>
          <div className="prepare-topic">
            <div className="small muted">{t('prepare.mostLikelyNext')}{next.weekNo !== null ? t('prepare.weekTail', { week: next.weekNo }) : ''}</div>
            <strong>{next.title}</strong>
            <div className="small muted">{serverText(next.why)}</div>
            {item.keyPoints.length > 0 && (
              <div className="keypoints">
                <div className="small muted">{t('prepare.the_lecturer_stressed')}</div>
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
                  {t('prepare.prepare_read_it')}
                </button>
                <button
                  className="btn"
                  disabled={item.gate?.state === 'reread'}
                  title={item.gate?.state === 'reread' ? t('prepare.the_last_check_was_not') : t('prepare.go_straight_to_the_check')}
                  onClick={() => onStudy(next.nodeId!, null, next.title, 'test')}
                >
                  {t('prepare.i_studied_it_test_me')}
                </button>
              </>
            )}
          </div>

          <div className="prepare-grid">
            <div>
              <h4 className="prepare-h">{t('prepare.where_it_is_taught')}</h4>
              {item.materials.length === 0 ? (
                <p className="small muted">
                  {t('prepare.no_pages_yet_they_are')}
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
                      {m.origin === 'atlas' && <span className="muted">{' '}{t('prepare.found_by_atlas')}</span>}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div>
              <h4 className="prepare-h">{t('prepare.from_your_class_notes')}</h4>
              {item.notes.length === 0 ? (
                <p className="small muted">
                  {pace.notesMode.mode === 'catalogue'
                    ? t('prepare.you_take_no_notes_in')
                    : t('prepare.no_photos_filed_under_this')}
                </p>
              ) : (
                <div className="prepare-thumbs">
                  {item.notes.map((n) => (
                    <a key={n.captureId} href={api.documentFileUrl(n.documentId)} target="_blank" rel="noreferrer" title={n.excerpt}>
                      {/\.(jpe?g|png)$/i.test(n.filename) ? <img src={api.documentFileUrl(n.documentId)} alt="" loading="lazy" /> : <span>{t('prepare.pdf')}</span>}
                    </a>
                  ))}
                </div>
              )}
            </div>

            <div>
              <h4 className="prepare-h">{t('prepare.watch')}</h4>
              {item.videos.length === 0 ? (
                <p className="small muted">{t('prepare.nothing_in_the_video_library')}</p>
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
        <Empty>{t('prepare.this_course_has_no_weekly')}</Empty>
      )}
    </Card>
  );
}
