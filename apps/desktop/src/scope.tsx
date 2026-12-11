import { useEffect, useState } from 'react';
import { api, type Course } from './api.ts';
import { t } from './i18n.ts';

/**
 * One course, or all of them. "I take A, B and C — today only A": chosen once, the choice holds on
 * every practice screen (paths, bites, games, the gym, cards, practice, teach it back, the coach,
 * progress) until it is changed back on any of them. Kept on this computer only.
 */

const KEY = 'atlas.scope.course';
const EVENT = 'atlas:scope';
const ID = /^[0-9a-fA-F-]{36}$/;

function readScope(): string | null {
  try {
    const saved = localStorage.getItem(KEY);
    return saved && ID.test(saved) ? saved : null;
  } catch {
    return null;
  }
}

export function setScope(course: string | null): void {
  try {
    if (course) localStorage.setItem(KEY, course);
    else localStorage.removeItem(KEY);
  } catch {
    /* kept for this window only */
  }
  window.dispatchEvent(new CustomEvent(EVENT, { detail: course }));
}

/** The course every practice screen is narrowed to (null: every course), and how to change it. */
export function useCourseScope(): [string | null, (course: string | null) => void] {
  const [course, setCourse] = useState<string | null>(readScope);
  useEffect(() => {
    const follow = () => setCourse(readScope());
    window.addEventListener(EVENT, follow);
    window.addEventListener('storage', follow);
    return () => {
      window.removeEventListener(EVENT, follow);
      window.removeEventListener('storage', follow);
    };
  }, []);
  return [course, setScope];
}

/** The row of choices: every course, or one of them. Hidden when there is only one course. */
export function CourseScope({ className = '' }: { className?: string }) {
  const [course, choose] = useCourseScope();
  const [courses, setCourses] = useState<Course[] | null>(null);

  useEffect(() => {
    let live = true;
    void api
      .courses()
      .then((all) => live && setCourses(all.filter((c) => !c.archived)))
      .catch(() => live && setCourses([]));
    return () => {
      live = false;
    };
  }, []);

  // A course that was archived or removed since it was chosen: back to every course.
  useEffect(() => {
    if (courses && course && !courses.some((c) => c.id === course)) choose(null);
  }, [courses, course, choose]);

  if (!courses || courses.length < 2) return null;
  return (
    <div className={`scope ${className}`} role="group" aria-label={t('scope.label')}>
      <button className={`chip${course === null ? ' on' : ''}`} aria-pressed={course === null} onClick={() => choose(null)}>
        {t('scope.all')}
      </button>
      {courses.map((c) => (
        <button key={c.id} className={`chip${course === c.id ? ' on' : ''}`} aria-pressed={course === c.id} title={c.title} onClick={() => choose(c.id)}>
          {c.code ?? c.title}
        </button>
      ))}
    </div>
  );
}
