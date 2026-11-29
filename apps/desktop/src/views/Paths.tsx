import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type PathsView, type LessonData } from '../api.ts';
import { Empty } from '../ui.tsx';
import { MathText } from '../math.tsx';
import { biteRef } from '@atlas/kernel/bite-run';
import { LessonPlayer, LESSON_CSS } from '../lesson-player.tsx';
import { t as say } from '../i18n.ts';

/**
 * Paths: a short interactive lesson for every topic the class has reached, laid out course by
 * course as a path through the weeks. A lesson asks before it tells; finishing one gives stars (from
 * the first tries) and XP. Lessons are written in the background, this week's first; a topic
 * without one yet can have it written now.
 */
export function Paths({ notify }: { notify: (text: string, danger?: boolean) => void }) {
  const [view, setView] = useState<PathsView | null>(null);
  const [lesson, setLesson] = useState<LessonData | null>(null);
  const [writing, setWriting] = useState<string | null>(null);

  const fail = useCallback((e: unknown) => notify(e instanceof ApiError ? e.message : String(e), true), [notify]);
  const load = useCallback(async () => {
    try {
      setView(await api.paths());
    } catch (e) {
      fail(e);
    }
  }, [fail]);

  useEffect(() => {
    void load();
  }, [load]);

  const open = async (nodeId: string) => {
    try {
      setLesson(await api.lesson(nodeId));
    } catch (e) {
      fail(e);
    }
  };

  const write = async (nodeId: string) => {
    setWriting(nodeId);
    try {
      const made = await api.writeLesson(nodeId);
      await load();
      setLesson(made);
    } catch (e) {
      fail(e);
    } finally {
      setWriting(null);
    }
  };

  if (lesson) {
    return (
      <>
        <style>{LESSON_CSS}</style>
        <LessonPlayer
          lesson={lesson}
          onClose={() => {
            setLesson(null);
            void load();
          }}
          onFinish={async (r) => {
            try {
              const done = await api.finishLesson({ pathId: lesson.id, firstTry: r.firstTry, asked: r.asked, clientRef: biteRef() });
              return { xp: done.xp, stars: done.stars };
            } catch (e) {
              fail(e);
              return null;
            }
          }}
        />
      </>
    );
  }

  if (!view) return <Empty>{say('paths.loading')}</Empty>;

  return (
    <div className="paths">
      <div className="page-head">
        <div>
          <h1>{say('paths.paths')}</h1>
          <div className="page-sub">{say('paths.a_ten_minute_lesson_for')}</div>
        </div>
        <div className="bites-today"><strong>{view.finished}</strong>{say('paths.finishedTail', { ready: view.ready })}</div>
      </div>
      <p className="small muted paths-note">{say('paths.warn')}</p>

      {view.next && (
        <button className="paths-next" onClick={() => void open(view.next!.nodeId)}>
          <span className="paths-next-k">{say('paths.next_up', { course: view.next.course })}</span>
          <span className="paths-next-t"><MathText text={view.next.title} /></span>
          <span className="paths-next-go">{say('paths.start')}</span>
        </button>
      )}

      {view.courses.length === 0 && <Empty>{say('paths.no_topic_has_been_reached')}</Empty>}

      <div className="paths-courses">
        {view.courses.map((c) => (
          <section key={c.courseId} className="paths-course">
            <h2>{c.course} <span className="muted small">{say('paths.week', { classWeek: c.classWeek })}</span></h2>
            <ol className="paths-trail">
              {c.topics.map((t, i) => {
                const state = t.stars > 0 ? 'done' : t.pathId ? 'ready' : 'waiting';
                return (
                  <li key={t.nodeId} className={`paths-stop ${state}`} style={{ marginLeft: `${[0, 28, 48, 28][i % 4]}px` }}>
                    <button
                      className="paths-node"
                      disabled={writing !== null}
                      onClick={() => void (t.pathId ? open(t.nodeId) : write(t.nodeId))}
                      title={t.pathId ? say('paths.play_this_lesson') : say('paths.write_this_lesson_now')}
                    >
                      {state === 'done' ? '★' : state === 'ready' ? '▶' : writing === t.nodeId ? '…' : '+'}
                    </button>
                    <div className="paths-label">
                      <div className="small muted">{say('paths.weekNo', { week: t.weekNo ?? '?' })}</div>
                      <div><MathText text={t.lessonTitle ?? t.title} /></div>
                      <div className="small">
                        {state === 'done' && <span className="paths-stars">{'★'.repeat(t.stars)}<span className="muted">{'★'.repeat(3 - t.stars)}</span></span>}
                        {state === 'ready' && <span className="muted">{say('paths.steps', { steps: t.steps })}</span>}
                        {state === 'waiting' && <span className="muted">{writing === t.nodeId ? say('paths.writing_the_lesson_a_few') : say('paths.not_written_yet_click_to')}</span>}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ol>
          </section>
        ))}
      </div>
    </div>
  );
}
