import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, ApiError, type CaptureStateView, type CaptureView, type Course, type CoursePaceView } from '../api.ts';
import { Card, Empty, Pill } from '../ui.tsx';
import { t, tp, dateLocale, serverJoined, type Key } from '../i18n.ts';

const KIND_LABEL: Record<NonNullable<CaptureView['kind']>, Key> = {
  notes: 'captures.kind.notes',
  announcement: 'captures.kind.announcement',
  timetable: 'captures.kind.timetable',
  exam_paper: 'captures.kind.exam_paper',
  book_page: 'captures.kind.book_page',
  other: 'captures.kind.other',
};

const STATE_LABEL: Record<CaptureStateView, Key> = {
  queued: 'captures.state.queued',
  reading: 'captures.state.reading',
  sorted: 'captures.state.sorted',
  needs_you: 'captures.state.needs_you',
  failed: 'captures.state.failed',
};

/** 0 = Sunday, in the language on screen (7 January 2024 was a Sunday). */
const weekdayName = (d: number): string => new Date(2024, 0, 7 + d).toLocaleDateString(dateLocale(), { weekday: 'short' });
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/**
 * The daily pile, as it is being read.
 *
 * Every photo shows where it went and why, so a wrong filing is one change of a dropdown, and the
 * ones ATLAS could not place are at the top. Polls while anything is still being read, because
 * forty photos through a local model takes a while and the list should fill in on its own.
 */
export function Captures({
  courses,
  courseId,
  notify,
  refreshKey,
  compact = false,
}: {
  courses: Course[];
  /** Only this course's photos, grouped by week — the course page's view of the pile. */
  courseId?: string;
  notify: (t: string, danger?: boolean) => void;
  /** Bumped by the parent after an upload, to reload at once. */
  refreshKey?: number;
  compact?: boolean;
}) {
  const [items, setItems] = useState<CaptureView[]>([]);
  const [counts, setCounts] = useState<Record<CaptureStateView, number> | null>(null);
  const [filter, setFilter] = useState<'all' | CaptureStateView>('all');
  const [open, setOpen] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [pace, setPace] = useState<CoursePaceView[]>([]);

  const fail = useCallback((e: unknown) => notify(e instanceof ApiError ? e.message : String(e), true), [notify]);

  const load = useCallback(async () => {
    try {
      const got = await api.captures(courseId ? { courseId, limit: 500 } : { limit: 300 });
      setItems(got.items);
      setCounts(got.counts);
      setPace(await api.pace().catch(() => [] as CoursePaceView[]));
    } catch (e) {
      fail(e);
    }
  }, [courseId, fail]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const busy = (counts?.queued ?? 0) + (counts?.reading ?? 0) > 0;
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => void load(), 8000);
    return () => clearInterval(timer);
  }, [busy, load]);

  const shown = useMemo(() => {
    const list = filter === 'all' ? items : items.filter((c) => c.state === filter);
    // What needs a decision first, then newest.
    const order: Record<CaptureStateView, number> = { needs_you: 0, failed: 1, reading: 2, queued: 3, sorted: 4 };
    return [...list].sort((a, b) => order[a.state] - order[b.state] || b.receivedAt.localeCompare(a.receivedAt));
  }, [items, filter]);

  const byWeek = useMemo(() => {
    if (!courseId) return null;
    const groups = new Map<string, CaptureView[]>();
    for (const c of items.filter((x) => x.state === 'sorted')) {
      const key = c.weekNo === null ? t('captures.noWeek') : t('common.weekN', { n: c.weekNo });
      groups.set(key, [...(groups.get(key) ?? []), c]);
    }
    return [...groups.entries()].sort((a, b) => {
      const n = (k: string) => (k === 'No week' ? 999 : Number(k.slice(5)));
      return n(b[0]) - n(a[0]);
    });
  }, [items, courseId]);

  const act = async (work: () => Promise<unknown>, done?: string) => {
    try {
      await work();
      if (done) notify(done);
      await load();
    } catch (e) {
      fail(e);
    }
  };

  const row = (c: CaptureView) => (
    <div key={c.id} className="capture-row">
      <a href={api.documentFileUrl(c.documentId)} target="_blank" rel="noreferrer" className="capture-thumb" title={t('captures.open_the_original')}>
        {/\.(jpe?g|png)$/i.test(c.filename) ? <img src={api.documentFileUrl(c.documentId)} alt="" loading="lazy" /> : <span>{t('captures.pdf')}</span>}
      </a>
      <div className="capture-body">
        <div className="row wrap" style={{ gap: 6 }}>
          <Pill tone={c.state === 'sorted' ? 'ok' : c.state === 'needs_you' || c.state === 'failed' ? 'warn' : undefined}>
            {t(STATE_LABEL[c.state])}
          </Pill>
          {c.kind && <span className="small muted">{t(KIND_LABEL[c.kind])}</span>}
          {c.courseTitle && <strong className="small">{c.courseTitle}</strong>}
          {c.weekNo !== null && <span className="small">{t('captures.week', { weekNo: c.weekNo })}</span>}
          {c.topicTitle && <span className="small muted">· {c.topicTitle}</span>}
          {c.origin === 'phone' && <span className="small muted">{t('captures.from_the_phone')}</span>}
        </div>
        <div className="small muted capture-name">{c.filename}</div>
        {c.reason && <div className="small">{c.reason}</div>}
        {c.error && c.state !== 'sorted' && <div className="small" style={{ color: 'var(--warn)' }}>{c.error}</div>}

        {c.proposal && c.proposal.meetings.length > 0 && c.state === 'needs_you' && (
          <div className="capture-proposal">
            <button className="btn sm ghost" onClick={() => setOpen(open === c.id ? null : c.id)}>
              {open === c.id
                ? t('captures.hideTheClasses', { classes: tp('captures.classes', c.proposal.meetings.length) })
                : t('captures.showTheClasses', { classes: tp('captures.classes', c.proposal.meetings.length) })}
            </button>
            {open === c.id && (
              <ul className="small">
                {c.proposal.meetings.map((m, i) => (
                  <li key={i}>
                    {weekdayName(m.weekday)} {hhmm(m.startMinute)}–{hhmm(m.endMinute)} · {m.code}
                    {m.courseTitle ? ` (${m.courseTitle})` : t('captures.not_one_of_your_courses')}
                    {m.online ? t('captures.online') : m.room ? ` · ${m.room}` : ''} · {m.kind}
                  </li>
                ))}
              </ul>
            )}
            <button
              className="btn sm primary"
              onClick={() =>
                void act(async () => {
                  const r = await api.applyTimetable(c.id);
                  notify(t('captures.classesAdded', { n: r.added }) + (r.skipped.length > 0 ? t('captures.skipped', { list: r.skipped.join(', ') }) : ''));
                })
              }
            >
              {t('captures.add_these_classes')}
            </button>
          </div>
        )}

        <div className="row wrap small" style={{ gap: 6, marginTop: 4 }}>
          {(c.state === 'needs_you' || c.state === 'sorted') && (
            <select
              value={c.courseId ?? ''}
              onChange={(e) => {
                if (e.target.value) void act(() => api.assignCapture(c.id, e.target.value), 'Filed.');
              }}
              title={t('captures.which_course_this_belongs_to')}
            >
              <option value="">{c.courseId ? t('captures.move_to') : t('captures.which_course')}</option>
              {courses.map((co) => (
                <option key={co.id} value={co.id}>
                  {co.code ? `${co.code} · ` : ''}
                  {co.title}
                </option>
              ))}
            </select>
          )}
          {c.state === 'sorted' && (
            <select
              value={c.weekNo ?? ''}
              title={t('captures.which_week_of_the_syllabus')}
              onChange={(e) => {
                const week = e.target.value === '' ? null : Number(e.target.value);
                void act(() => api.retagCapture(c.id, { weekNo: week }), t('captures.weekChanged'));
              }}
            >
              <option value="">{t('captures.no_week')}</option>
              {Array.from({ length: 16 }, (_, i) => i + 1).map((w) => (
                <option key={w} value={w}>{t('captures.week_2', { w: w })}</option>
              ))}
            </select>
          )}
          {(c.state === 'failed' || c.state === 'needs_you') && (
            <button className="btn sm ghost" onClick={() => void act(() => api.retryCapture(c.id), t('captures.queuedToReadAgain'))}>
              {t('captures.read_again')}
            </button>
          )}
          <div className="spacer" />
          <button
            className={`btn sm ${confirming === c.id ? 'danger' : 'ghost'}`}
            onClick={() => {
              if (confirming !== c.id) {
                setConfirming(c.id);
                return;
              }
              setConfirming(null);
              void act(() => api.removeCapture(c.id), 'Removed.');
            }}
          >
            {confirming === c.id ? t('captures.remove_sure') : t('captures.remove')}
          </button>
        </div>
      </div>
    </div>
  );

  const paceFor = (id: string) => pace.find((p) => p.courseId === id);

  if (courseId && byWeek) {
    return (
      <Card title={t('captures.class_photos_and_notes')}>
        {paceFor(courseId) && <p className="small muted" style={{ marginTop: 0 }}>{serverJoined(paceFor(courseId)!.line)}</p>}
        {byWeek.length === 0 ? (
          <Empty>{t('captures.nothing_filed_under_this_course')}</Empty>
        ) : (
          byWeek.map(([week, list]) => (
            <details key={week} open={week === byWeek[0]?.[0]}>
              <summary className="small" style={{ cursor: 'pointer' }}>
                <strong>{week}</strong> · {list.length}
              </summary>
              <div className="list" style={{ marginTop: 6 }}>{list.map(row)}</div>
            </details>
          ))
        )}
      </Card>
    );
  }

  const coursesInPile = [...new Set(items.filter((c) => c.courseId).map((c) => c.courseId!))];

  return (
    <Card title={t('captures.the_daily_pile')}>
      {coursesInPile.length > 0 && pace.length > 0 && (
        <div className="pace-lines">
          {coursesInPile.map((id) => {
            const p = paceFor(id);
            return p ? (
              <div key={id} className="small">
                <strong>{p.code ?? p.title}</strong> — {serverJoined(p.line)}
              </div>
            ) : null;
          })}
        </div>
      )}
      {counts && (
        <div className="row wrap small" style={{ gap: 6, marginBottom: 8 }}>
          {(['all', 'needs_you', 'queued', 'sorted', 'failed'] as const).map((f) => (
            <button key={f} className={`btn sm${filter === f ? ' primary' : ' ghost'}`} onClick={() => setFilter(f)}>
              {f === 'all' ? t('captures.all') : t(STATE_LABEL[f])}
              {f !== 'all' ? ` ${f === 'queued' ? counts.queued + counts.reading : counts[f]}` : ''}
            </button>
          ))}
          {busy && <span className="muted">{t('captures.reading_in_the_background_this')}</span>}
        </div>
      )}
      {shown.length === 0 ? (
        <Empty>{t('captures.nothing_here_yet_drop_photos')}</Empty>
      ) : (
        <div className="list">{(compact ? shown.slice(0, 30) : shown).map(row)}</div>
      )}
    </Card>
  );
}
