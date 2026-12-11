import { useState, useSyncExternalStore } from 'react';
import { biteRef } from '@atlas/kernel/bite-run';
import { starsFor, type LessonStep } from '@atlas/kernel/lesson-steps';
import { LessonPlayer, LESSON_CSS } from '../../desktop/src/lesson-player.tsx';
import { biteStore, keepLessonDone } from './bites.ts';
import { Card, Stale, useDesk } from './DeskScreens.tsx';
import { MathText } from './math.tsx';
import { t as say } from '../../desktop/src/i18n.ts';
import { scopedKey, scopedPath, useCourseScope } from './scope.tsx';

/**
 * Paths on the phone: every lesson the desk has written, carried here and played offline with the
 * same player as the desk. A lesson finished here shows its stars at once and goes to the desk at
 * home.
 */

interface Lesson {
  id: string;
  nodeId: string;
  title: string;
  hook: string;
  topic: string;
  course: string | null;
  stars: number;
  steps: LessonStep[];
}

interface Overview {
  courses: { courseId: string; course: string; classWeek: number; topics: { nodeId: string; title: string; weekNo: number | null; pathId: string | null; stars: number }[] }[];
}

export function PathsScreen() {
  const all = useDesk<{ lessons: Lesson[] }>('/api/mobile/paths/all', 'paths-all');
  const [course] = useCourseScope();
  const overview = useDesk<Overview>(scopedPath('/api/mobile/paths', course), scopedKey('paths', course));
  const store = useSyncExternalStore(biteStore.subscribe, biteStore.get);
  const [playing, setPlaying] = useState<Lesson | null>(null);

  const lessons = new Map((all.data?.lessons ?? []).map((l) => [l.nodeId, l]));
  const starsOf = (l: Lesson | undefined, fromDesk: number) => Math.max(fromDesk, l ? store.stars[l.id] ?? 0 : 0, l?.stars ?? 0);

  if (playing) {
    return (
      <>
        <style>{LESSON_CSS}</style>
        <LessonPlayer
          lesson={playing}
          onClose={() => setPlaying(null)}
          onFinish={async (r) => {
            const stars = starsFor(r.firstTry, r.asked);
            keepLessonDone({ pathId: playing.id, firstTry: r.firstTry, asked: r.asked, clientRef: biteRef(), finishedAt: new Date().toISOString() }, stars);
            return { xp: 0, stars };
          }}
          saved={store.lessons.length > 0 ? say('m_paths.keptOnPhone') : null}
        />
      </>
    );
  }

  const courses = overview.data?.courses ?? [];
  return (
    <div className="bites-m">
      <p className="small muted" style={{ margin: '0 0 8px' }}>
        {say('m_paths.lessons_are_written_by_a')}
      </p>
      {courses.length === 0 && lessons.size === 0 && (
        <Card><p className="muted">{say('m_paths.open_this_at_home_once')}</p><Stale at={all.at} message={all.message} /></Card>
      )}
      {courses.map((c) => (
        <Card key={c.courseId} title={`${c.course} · week ${c.classWeek}`}>
          <ol className="paths-m">
            {c.topics.map((t) => {
              const l = lessons.get(t.nodeId);
              const stars = starsOf(l, t.stars);
              return (
                <li key={t.nodeId} className={stars > 0 ? 'done' : l ? 'ready' : 'waiting'}>
                  <button disabled={!l} onClick={() => l && setPlaying(l)}>
                    <span className="paths-m-node">{stars > 0 ? '★' : l ? '▶' : '·'}</span>
                    <span className="paths-m-text">
                      <span className="small muted">{say('m_paths.weekN', { week: t.weekNo ?? '?' })}</span>
                      <MathText text={l?.title ?? t.title} />
                      <span className="small">{stars > 0 ? '★'.repeat(stars) : l ? say('m_paths.steps', { n: l.steps.length }) : say('m_paths.written_at_the_desk_soon')}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </Card>
      ))}
      <Stale at={overview.at} message={overview.message} />
    </div>
  );
}
