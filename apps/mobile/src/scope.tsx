import { useEffect, useState } from 'react';
import { useDesk } from './DeskScreens.tsx';
import { t } from '../../desktop/src/i18n.ts';

/**
 * One course, or all of them, on the phone: chosen once, it holds on Paths, Bites, the Gym, the
 * coach and card review, until it is changed back on any of them. Each choice keeps its own copy
 * of what the desk sent, so it still works away from home.
 */

const KEY = 'atlas.scope.course';
const EVENT = 'atlas:scope';
const ID = /^[0-9a-fA-F-]{36}$/;

interface CourseLite {
  id: string;
  code: string | null;
  title: string;
}

function readScope(): string | null {
  try {
    const saved = localStorage.getItem(KEY);
    return saved && ID.test(saved) ? saved : null;
  } catch {
    return null;
  }
}

function setScope(course: string | null): void {
  try {
    if (course) localStorage.setItem(KEY, course);
    else localStorage.removeItem(KEY);
  } catch {
    /* kept for this session only */
  }
  window.dispatchEvent(new CustomEvent(EVENT, { detail: course }));
}

export function useCourseScope(): [string | null, (course: string | null) => void] {
  const [course, setCourse] = useState<string | null>(readScope);
  useEffect(() => {
    const follow = () => setCourse(readScope());
    window.addEventListener(EVENT, follow);
    return () => window.removeEventListener(EVENT, follow);
  }, []);
  return [course, setScope];
}

/** A desk path narrowed to the course, and the cache key its copy is kept under. */
export const scopedPath = (path: string, course: string | null): string => (course ? `${path}?course=${encodeURIComponent(course)}` : path);
export const scopedKey = (key: string, course: string | null): string => (course ? `${key}:${course}` : key);

/** The chosen course's short name, as card labels write it (its code, or its title). */
export function useScopeLabel(): string | null {
  const [course] = useCourseScope();
  const { data } = useDesk<CourseLite[]>('/api/mobile/courses', 'courses');
  const found = data?.find((c) => c.id === course);
  return found ? found.code ?? found.title : null;
}

export function CourseScope() {
  const [course, choose] = useCourseScope();
  const { data } = useDesk<CourseLite[]>('/api/mobile/courses', 'courses');
  if (!data || data.length < 2) return null;
  return (
    <div className="chips scope-m" role="group" aria-label={t('scope.label')}>
      <button className={`chip${course === null ? ' on' : ''}`} aria-pressed={course === null} onClick={() => choose(null)}>
        {t('scope.all')}
      </button>
      {data.map((c) => (
        <button key={c.id} className={`chip${course === c.id ? ' on' : ''}`} aria-pressed={course === c.id} onClick={() => choose(c.id)}>
          {c.code ?? c.title}
        </button>
      ))}
    </div>
  );
}
