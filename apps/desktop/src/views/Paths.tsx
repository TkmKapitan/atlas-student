import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type PathsView, type LessonData } from '../api.ts';
import { Empty, goTo } from '../ui.tsx';
import { MathText } from '../math.tsx';
import { biteRef } from '@atlas/kernel/bite-run';
import { LessonPlayer, LESSON_CSS } from '../lesson-player.tsx';
import { t as say } from '../i18n.ts';
import { useCourseScope } from '../scope.tsx';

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
  /** A topic with nothing added to write from: what to do about it, said where the student clicked. */
  const [bare, setBare] = useState<{ title: string; course: string; weekNo: number | null } | null>(null);

  const [course] = useCourseScope();
  const fail = useCallback((e: unknown) => notify(e instanceof ApiError ? e.message : String(e), true), [notify]);
  const load = useCallback(async () => {
    try {
      setView(await api.paths(course));
    } catch (e) {
      fail(e);
    }
  }, [fail, course]);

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

  const write = async (nodeId: string, about: { title: string; course: string; weekNo: number | null }) => {
    setWriting(nodeId);
    setBare(null);
    try {
      const made = await api.writeLesson(nodeId);
      await load();
      setLesson(made);
    } catch (e) {
      // Nothing to write from is not an error to flash and forget: it is something to do.
      if (e instanceof ApiError && e.kind === 'insufficient_evidence') setBare(about);
      else fail(e);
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
          onKeep={async (front, back) => {
            try {
              await api.createCard({ front, back, origin: 'manual', nodeId: lesson.nodeId });
              notify(say('lp.keptNote'));
              return true;
            } catch (e) {
              fail(e);
              return false;
            }
          }}
          onRewrite={() => {
            const about = { title: lesson.topic, course: lesson.course ?? '', weekNo: null };
            setLesson(null);
            void write(lesson.nodeId, about);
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

      {bare && (
        <div className="banner warn paths-bare">
          <strong>{say('paths.bare.title', { topic: bare.title })}</strong>
          <p className="small" style={{ margin: '6px 0 8px' }}>
            {say('paths.bare.why', { course: bare.course, week: bare.weekNo ?? '?' })}
          </p>
          <div className="row wrap" style={{ gap: 8 }}>
            <button className="btn sm primary" onClick={() => goTo('library')}>{say('paths.bare.library')}</button>
            <button className="btn sm" onClick={() => goTo('intake')}>{say('paths.bare.photos')}</button>
            <div className="spacer" />
            <button className="btn sm ghost" onClick={() => setBare(null)}>{say('paths.bare.close')}</button>
          </div>
        </div>
      )}

      {view.courses.length === 0 && <Empty>{say('paths.no_topic_has_been_reached')}</Empty>}

      <div className="paths-courses">
        {view.courses.map((c) => (
          <section key={c.courseId} className="paths-course">
            <h2>{c.course} <span className="muted small">{say('paths.week', { classWeek: c.classWeek })}</span></h2>
            {c.topics.length > 0 && c.topics.every((t) => !t.hasMaterial) && (
              <p className="small muted" style={{ margin: '0 0 10px' }}>
                {say('paths.course_bare')}{' '}
                <button className="btn sm ghost" onClick={() => goTo('library')}>{say('paths.bare.library')}</button>
              </p>
            )}
            <ol className="paths-trail">
              {c.topics.map((t, i) => {
                const state = t.stars > 0 ? 'done' : t.pathId ? 'ready' : t.hasMaterial ? 'waiting' : 'bare';
                const about = { title: t.title, course: c.course, weekNo: t.weekNo };
                return (
                  <li key={t.nodeId} className={`paths-stop ${state}`} style={{ marginLeft: `${[0, 28, 48, 28][i % 4]}px` }}>
                    <button
                      className="paths-node"
                      disabled={writing !== null}
                      onClick={() => void (t.pathId ? open(t.nodeId) : state === 'bare' ? setBare(about) : write(t.nodeId, about))}
                      title={t.pathId ? say('paths.play_this_lesson') : state === 'bare' ? say('paths.no_material_title') : say('paths.write_this_lesson_now')}
                    >
                      {state === 'done' ? '★' : state === 'ready' ? '▶' : writing === t.nodeId ? '…' : state === 'bare' ? '·' : '+'}
                    </button>
                    <div className="paths-label">
                      <div className="small muted">{say('paths.weekNo', { week: t.weekNo ?? '?' })}</div>
                      <div><MathText text={t.lessonTitle ?? t.title} /></div>
                      <div className="small">
                        {state === 'done' && <span className="paths-stars">{'★'.repeat(t.stars)}<span className="muted">{'★'.repeat(3 - t.stars)}</span></span>}
                        {state === 'ready' && <span className="muted">{say('paths.steps', { steps: t.steps })}</span>}
                        {state === 'waiting' && <span className="muted">{writing === t.nodeId ? say('paths.writing_the_lesson_a_few') : say('paths.not_written_yet_click_to')}</span>}
                        {state === 'bare' && <span className="muted">{say('paths.no_material_yet')}</span>}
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
