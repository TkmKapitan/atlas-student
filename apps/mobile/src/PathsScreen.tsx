import { useState, useSyncExternalStore } from 'react';
import { biteRef } from '@atlas/kernel/bite-run';
import { starsFor, type LessonStep } from '@atlas/kernel/lesson-steps';
import { LessonPlayer, LESSON_CSS } from '../../desktop/src/lesson-player.tsx';
import { biteStore, keepLessonDone } from './bites.ts';
import { Card, Stale, useDesk } from './DeskScreens.tsx';
import { MathText } from './math.tsx';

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
  const overview = useDesk<Overview>('/api/mobile/paths', 'paths');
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
          saved={store.lessons.length > 0 ? 'Kept on the phone; it goes to the desk when you are home.' : null}
        />
      </>
    );
  }

  const courses = overview.data?.courses ?? [];
  return (
    <div className="bites-m">
      <p className="small muted" style={{ margin: '0 0 8px' }}>
        Lessons are written by a model from your course material, to make each topic stick. They can be wrong or leave out a condition: check them against the book or the lecturer's notes.
      </p>
      {courses.length === 0 && lessons.size === 0 && (
        <Card><p className="muted">Open this at home once and the lessons stay on the phone.</p><Stale at={all.at} message={all.message} /></Card>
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
                      <span className="small muted">Week {t.weekNo ?? '?'}</span>
                      <MathText text={l?.title ?? t.title} />
                      <span className="small">{stars > 0 ? '★'.repeat(stars) : l ? `${l.steps.length} steps` : 'written at the desk soon'}</span>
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
