import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { findKey, phone } from './store.ts';
import { deskGet, deskPost, unreachable } from './link.ts';
import { connect } from './connection.ts';
import { lookAlone } from './discover.ts';
import { MathText } from './math.tsx';
import { t, tp, serverText, type Key } from '../../desktop/src/i18n.ts';

/**
 * The desk's screens on the phone: the week, the courses, and Discover.
 *
 * Each is fetched live from the desk and kept on the phone, so between classes — on campus Wi-Fi
 * that is not the home network, or on no network at all — the screen still shows the last week it
 * heard, and says how old that is. Changes (an event added, a find kept) need the desk.
 */

// --- shared ------------------------------------------------------------------------------

export function Card({ title, children, action }: { title?: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section className="card">
      {(title || action) && (
        <div className="card-head">
          {title && <h2>{title}</h2>}
          <span className="spacer" />
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

const UI = 'en-GB';
const time = (iso: string): string => new Date(iso).toLocaleTimeString(UI, { hour: '2-digit', minute: '2-digit', hour12: false });
const dayName = (date: string): string =>
  new Date(`${date}T12:00:00`).toLocaleDateString(UI, { weekday: 'long', day: 'numeric', month: 'short' });
const shortDate = (iso: string): string =>
  new Date(iso).toLocaleDateString(UI, { weekday: 'short', day: 'numeric', month: 'short' });
export const ago = (iso: string): string => {
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (minutes < 1) return t('time.justNow');
  if (minutes < 60) return t('time.minAgo', { n: minutes });
  if (minutes < 48 * 60) return t('time.hAgo', { n: Math.floor(minutes / 60) });
  return t('time.daysAgo', { n: Math.floor(minutes / 1440) });
};
const addDays = (date: string, n: number): string => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const localToday = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Live from the desk, falling back to what was last heard. */
export function useDesk<T>(path: string | null, cacheKey: string) {
  const [data, setData] = useState<T | null>(() => phone.cached<T>(cacheKey)?.data ?? null);
  const [at, setAt] = useState<string | null>(() => phone.cached<T>(cacheKey)?.at ?? null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (path === null) return;
    setBusy(true);
    const result = await deskGet<T>(path, cacheKey);
    if (result.ok && result.value !== null) {
      setData(result.value);
      setAt(new Date().toISOString());
      setMessage(null);
    } else {
      const hit = phone.cached<T>(cacheKey);
      setData(hit?.data ?? null);
      setAt(hit?.at ?? null);
      setMessage(result.message);
    }
    setBusy(false);
  }, [path, cacheKey]);

  useEffect(() => {
    void load();
  }, [load]);

  return { data, at, message, busy, load };
}

export function Stale({ at, message }: { at: string | null; message: string | null }) {
  if (!message) return null;
  return (
    <p className="small warn-text">
      {unreachable(message) ? t('m_desk.away_from_the_desk') : t('m_desk.deskSaid', { msg: serverText(message) })}
      {at ? t('m_desk.showingFrom', { when: ago(at) }) : ''}
    </p>
  );
}

// --- calendar ------------------------------------------------------------------------------

interface CalendarItem {
  key: string;
  kind: 'class' | 'exam' | 'event';
  title: string;
  short?: string | null;
  startsAt: string;
  endsAt: string;
  location: string | null;
  online: boolean;
  yieldsTo: string | null;
  optional: boolean;
  eventId: string | null;
}

interface CalendarWeek {
  from: string;
  today: string;
  days: { date: string; items: CalendarItem[]; allDay: { eventId: string | null; title: string; kind: string }[] }[];
}

/**
 * The week, day by day: when each class starts and ends, the exams, and the student's own events.
 * Events can be added and removed here; a class belongs to the timetable and an exam to its
 * course, so neither can be removed from the calendar.
 */
export function CalendarScreen() {
  const [from, setFrom] = useState<string | null>(null);
  const key = `calendar:${from ?? 'this-week'}`;
  const { data, at, message, busy, load } = useDesk<CalendarWeek>(`/api/mobile/calendar${from ? `?from=${from}` : ''}`, key);
  const [mode, setMode] = useState<'week' | 'day'>('week');
  const [dayIndex, setDayIndex] = useState<number | null>(null);
  const [adding, setAdding] = useState<{ date: string; start?: string } | null>(null);
  const [open, setOpen] = useState<CalendarItem | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [, tick] = useState(0);

  // The line for "now" moves.
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 60_000);
    return () => clearInterval(t);
  }, []);

  const today = data?.today ?? localToday();
  const todayIndex = data ? data.days.findIndex((d) => d.date === today) : -1;
  const shownDay = dayIndex ?? (todayIndex >= 0 ? todayIndex : 0);

  const remove = async (eventId: string) => {
    if (confirming !== eventId) {
      setConfirming(eventId);
      return;
    }
    setConfirming(null);
    const result = await deskPost(`/api/mobile/calendar/events/${eventId}/delete`);
    setNote(result.ok ? t('m_desk.removed') : t('m_desk.notRemoved', { msg: serverText(result.message) }));
    setOpen(null);
    await load();
  };

  const days = data ? (mode === 'week' ? data.days : data.days.slice(shownDay, shownDay + 1)) : [];
  // The hours shown: the day's span of what is on, never less than 8:00–18:00.
  const hours = (() => {
    let lo = 8;
    let hi = 18;
    for (const d of data?.days ?? []) {
      for (const item of d.items) {
        lo = Math.min(lo, new Date(item.startsAt).getHours());
        hi = Math.max(hi, Math.ceil(new Date(item.endsAt).getHours() + new Date(item.endsAt).getMinutes() / 60));
      }
    }
    return { lo: Math.max(0, lo), hi: Math.min(24, Math.max(hi, lo + 6)) };
  })();
  const HOUR = mode === 'week' ? 46 : 58;
  const minutesOf = (iso: string) => {
    const d = new Date(iso);
    return d.getHours() * 60 + d.getMinutes();
  };
  const top = (iso: string) => ((minutesOf(iso) - hours.lo * 60) / 60) * HOUR;
  const now = new Date();
  const nowTop = ((now.getHours() * 60 + now.getMinutes() - hours.lo * 60) / 60) * HOUR;

  const range = data ? `${shortDay(data.days[0]?.date ?? data.from)} – ${shortDay(data.days[data.days.length - 1]?.date ?? data.from)}` : '';

  return (
    <>
      <section className="card cal-head">
        <div className="row">
          <strong className="cal-range">{mode === 'week' ? range : data ? dayName(data.days[shownDay]?.date ?? today) : ''}</strong>
          <span className="spacer" />
          <button className="btn small" disabled={busy} onClick={() => void load()}>{busy ? '…' : '↻'}</button>
        </div>
        <div className="row cal-controls">
          <button className="btn small" disabled={!data} onClick={() => {
            if (!data) return;
            if (mode === 'day' && shownDay > 0) setDayIndex(shownDay - 1);
            else { setFrom(addDays(data.from, -7)); setDayIndex(mode === 'day' ? 6 : null); }
          }}>‹</button>
          <button className="btn small" onClick={() => { setFrom(null); setDayIndex(null); }}>{t('m_desk.today')}</button>
          <button className="btn small" disabled={!data} onClick={() => {
            if (!data) return;
            if (mode === 'day' && shownDay < data.days.length - 1) setDayIndex(shownDay + 1);
            else { setFrom(addDays(data.from, 7)); setDayIndex(mode === 'day' ? 0 : null); }
          }}>›</button>
          <span className="spacer" />
          <div className="seg">
            <button className={mode === 'week' ? 'on' : ''} onClick={() => setMode('week')}>{t('m_desk.week')}</button>
            <button className={mode === 'day' ? 'on' : ''} onClick={() => setMode('day')}>{t('m_desk.day')}</button>
          </div>
          <button className="btn small primary" onClick={() => setAdding(adding ? null : { date: data?.days[shownDay]?.date ?? today })}>{adding ? t('m_desk.close') : t('m_desk.event')}</button>
        </div>
        <div className="cal-legend small">
          <span><i className="class" /> {t('m_desk.key.class')}</span><span><i className="exam" /> {t('m_desk.key.exam')}</span><span><i className="event" /> {t('m_desk.key.event')}</span>
        </div>
        <Stale at={at} message={message} />
        {note && <p className="small">{note}</p>}
        {adding && (
          <AddEvent
            defaultDate={adding.date}
            {...(adding.start ? { defaultStart: adding.start } : {})}
            onDone={(text) => {
              setNote(text);
              setAdding(null);
              void load();
            }}
          />
        )}
      </section>

      {!data ? (
        <Card><p className="muted">{busy ? t('m_desk.loading_the_week') : t('m_desk.nothing_heard_from_the_desk')}</p></Card>
      ) : (
        <section className={`card cal-grid-card ${mode}`}>
          <div className="cal-days" style={{ gridTemplateColumns: `34px repeat(${days.length}, minmax(0, 1fr))` }}>
            <span />
            {days.map((d, i) => (
              <button
                key={d.date}
                className={`cal-dayhead${d.date === today ? ' today' : ''}`}
                onClick={() => { setMode('day'); setDayIndex(mode === 'week' ? i : shownDay); }}
              >
                <span>{weekday(d.date)}</span>
                <strong>{Number(d.date.slice(8, 10))}</strong>
              </button>
            ))}
          </div>
          {days.some((d) => d.allDay.length > 0) && (
            <div className="cal-days cal-alldays" style={{ gridTemplateColumns: `34px repeat(${days.length}, minmax(0, 1fr))` }}>
              <span className="cal-hour-label">{t('m_desk.all_day')}</span>
              {days.map((d) => (
                <div key={d.date} className="cal-allday-cell">
                  {d.allDay.map((a) => (
                    <button key={`${a.title}-${a.eventId}`} className={`cal-allday-chip ${a.kind}`} onClick={() => a.eventId && void remove(a.eventId)}>
                      {confirming === a.eventId ? t('m_desk.remove') : a.title}
                    </button>
                  ))}
                </div>
              ))}
            </div>
          )}
          <div className="cal-body-grid" style={{ gridTemplateColumns: `34px repeat(${days.length}, minmax(0, 1fr))`, height: (hours.hi - hours.lo) * HOUR }}>
            <div className="cal-hours">
              {Array.from({ length: hours.hi - hours.lo }, (_, i) => (
                <span key={i} className="cal-hour-label" style={{ top: i * HOUR }}>{String(hours.lo + i).padStart(2, '0')}</span>
              ))}
            </div>
            {days.map((d) => (
              <div
                key={d.date}
                className={`cal-col${d.date === today ? ' today' : ''}`}
                style={{ backgroundSize: `100% ${HOUR}px` }}
                onClick={(e) => {
                  if (mode !== 'day' || e.target !== e.currentTarget) return;
                  const y = e.clientY - (e.currentTarget as HTMLElement).getBoundingClientRect().top;
                  const hour = Math.min(23, hours.lo + Math.floor(y / HOUR));
                  setAdding({ date: d.date, start: `${String(hour).padStart(2, '0')}:00` });
                }}
              >
                {d.items.map((item) => {
                  const t = top(item.startsAt);
                  const h = Math.max(18, top(item.endsAt) - t);
                  return (
                    <button
                      key={item.key}
                      className={`cal-block ${item.kind}${item.yieldsTo ? ' yields' : ''}${item.optional ? ' optional' : ''}`}
                      style={{ top: t, height: h }}
                      onClick={() => setOpen(item)}
                    >
                      <span className="cal-block-time">{time(item.startsAt)}</span>
                      <span className="cal-block-title">{mode === 'week' ? item.short ?? shortTitle(item.title) : item.title}</span>
                      {mode === 'day' && item.location && <span className="cal-block-where">{item.location}</span>}
                    </button>
                  );
                })}
                {d.date === today && nowTop >= 0 && nowTop <= (hours.hi - hours.lo) * HOUR && <i className="cal-now" style={{ top: nowTop }} />}
              </div>
            ))}
          </div>
          {mode === 'day' && <p className="small muted" style={{ margin: '8px 0 0' }}>{t('m_desk.tap_an_empty_hour_to')}</p>}
        </section>
      )}

      {open && (
        <div className="sheet-backdrop" onClick={() => { setOpen(null); setConfirming(null); }}>
          <section className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="small muted">{open.kind === 'exam' ? t('m_desk.exam') : open.kind === 'event' ? t('m_desk.your_event') : t('m_desk.class')}</div>
            <h2 className="sheet-title">{open.title}</h2>
            <p>{dayName(open.startsAt.slice(0, 10))} · {time(open.startsAt)}–{time(open.endsAt)}</p>
            {open.location && <p className="small">{open.location}{open.online ? t('m_desk.online') : ''}</p>}
            {open.optional && <p className="small muted">{t('m_desk.attendance_not_required')}</p>}
            {open.yieldsTo && <p className="small warn-text">{t('m_desk.clashes_with_that_one_gets', { yieldsTo: open.yieldsTo })}</p>}
            <div className="row" style={{ marginTop: 12 }}>
              {open.eventId && (
                <button className={`btn ${confirming === open.eventId ? 'danger' : ''}`} onClick={() => void remove(open.eventId!)}>
                  {confirming === open.eventId ? t('m_desk.tap_again_to_remove') : t('m_desk.remove_2')}
                </button>
              )}
              <span className="spacer" />
              <button className="btn" onClick={() => setOpen(null)}>{t('m_desk.close')}</button>
            </div>
          </section>
        </div>
      )}
    </>
  );
}

/** A column a seventh of a phone wide holds a word, not a course name: its first word, whole. */
const shortTitle = (title: string): string => {
  const head = title.split(/\s+[—–-]\s+/)[0] ?? title;
  const first = head.split(/\s+/)[0] ?? head;
  return first.length > 9 ? `${first.slice(0, 8)}…` : first;
};

const weekday = (date: string): string => new Date(`${date}T12:00:00`).toLocaleDateString(UI, { weekday: 'short' });
const shortDay = (date: string): string => new Date(`${date}T12:00:00`).toLocaleDateString(UI, { day: 'numeric', month: 'short' });

function AddEvent({ defaultDate, defaultStart, onDone }: { defaultDate: string; defaultStart?: string; onDone: (note: string) => void }) {
  const [title, setTitle] = useState('');
  const [date, setDate] = useState(defaultDate);
  const [start, setStart] = useState(defaultStart ?? '10:00');
  const [end, setEnd] = useState(defaultStart ? `${String(Math.min(23, Number(defaultStart.slice(0, 2)) + 1)).padStart(2, '0')}:00` : '11:00');
  const [dayOff, setDayOff] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    setError(null);
    const startsAt = new Date(`${date}T${dayOff ? '00:00' : start}`);
    const endsAt = dayOff ? null : new Date(`${date}T${end}`);
    if (endsAt && endsAt <= startsAt) endsAt.setDate(endsAt.getDate() + 1);
    const result = await deskPost('/api/mobile/calendar/events', {
      title: title.trim() || (dayOff ? t('m_desk.dayOff') : t('m_desk.event')),
      kind: dayOff ? 'holiday' : 'personal',
      startsAt: startsAt.toISOString(),
      endsAt: endsAt ? endsAt.toISOString() : null,
      allDay: dayOff,
    });
    setBusy(false);
    if (result.ok) onDone(dayOff ? t('m_desk.dayOffAdded') : t('m_desk.eventAdded'));
    else setError(serverText(result.message));
  };

  return (
    <div className="add-event">
      <label className="field">
        <span>{t('m_desk.what')}</span>
        <input className="input" value={title} maxLength={200} placeholder={t('m_desk.e_g_dentist')} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label className="field">
        <span>{t('m_desk.day')}</span>
        <input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </label>
      <label className="row small">
        <input type="checkbox" checked={dayOff} onChange={(e) => setDayOff(e.target.checked)} />{' '}{t('m_desk.day_off_the_whole_day')}
      </label>
      {!dayOff && (
        <div className="row">
          <label className="field grow">
            <span>{t('m_desk.from')}</span>
            <input className="input" type="time" value={start} onChange={(e) => setStart(e.target.value)} />
          </label>
          <label className="field grow">
            <span>{t('m_desk.to')}</span>
            <input className="input" type="time" value={end} onChange={(e) => setEnd(e.target.value)} />
          </label>
        </div>
      )}
      {error && <p className="small warn-text">{error}</p>}
      <button className="btn primary wide" disabled={busy} onClick={() => void save()}>
        {busy ? t('m_desk.adding') : t('m_desk.add_to_the_calendar')}
      </button>
    </div>
  );
}

// --- courses -------------------------------------------------------------------------------

interface CourseView {
  id: string;
  code: string | null;
  title: string;
  attendanceRequired: boolean;
  followsCatalogue: boolean;
  paceLine: string;
  classWeek: number | null;
  nextClass: { startsAt: string; location: string | null } | null;
  nextTopic: string | null;
  topicsSoFar: number;
  learned: number;
  started: number;
  mastery: number | null;
  weakest: { title: string; mastery: number }[];
  nextExam: { title: string; at: string | null; confirmed: boolean; weightPct: number | null; readiness: number | null; risk: string | null } | null;
  status: 'on_track' | 'needs_work' | 'behind' | 'not_started';
  statusLine: string;
}

const STATUS: Record<CourseView['status'], { label: Key; tone: string }> = {
  on_track: { label: 'm_desk.status.on_track', tone: 'ok' },
  needs_work: { label: 'm_desk.status.needs_work', tone: 'warn' },
  behind: { label: 'm_desk.status.behind', tone: 'danger' },
  not_started: { label: 'm_desk.status.not_started', tone: '' },
};

/** Every course, and where the student stands in it. */
export function CoursesScreen() {
  const { data, at, message, busy, load } = useDesk<CourseView[]>('/api/mobile/courses', 'courses');
  return (
    <>
      <Card
        title={t('m_desk.courses')}
        action={
          <button className="btn small" disabled={busy} onClick={() => void load()}>
            {busy ? '…' : t('m_desk.refresh')}
          </button>
        }
      >
        <p className="small muted">{t('m_desk.how_you_stand_on_what')}</p>
        <Stale at={at} message={message} />
      </Card>
      {(data ?? []).map((c) => (
        <section key={c.id} className="card course-card">
          <div className="card-head">
            <h2>{c.code ? `${c.code} · ` : ''}{c.title}</h2>
          </div>
          <div className="row wrap">
            <span className={`pill ${STATUS[c.status].tone}`}>{t(STATUS[c.status].label)}</span>
            {c.classWeek !== null && <span className="pill">{t('m_desk.class_at_week', { classWeek: c.classWeek })}</span>}
            {c.followsCatalogue && <span className="pill">{t('m_desk.follows_the_catalogue')}</span>}
            {!c.attendanceRequired && <span className="pill">{t('m_desk.attendance_not_required_2')}</span>}
          </div>
          <p className="small">{c.statusLine}</p>
          {c.mastery !== null && (
            <div className="meter" aria-label={`mastery ${Math.round(c.mastery * 100)}%`}>
              <i style={{ width: `${Math.round(c.mastery * 100)}%` }} />
            </div>
          )}
          <p className="small muted">
            {t('m_desk.courseStatsLine', { topics: tp('m_desk.topicsTaught', c.topicsSoFar), learned: c.learned, started: c.started })}
            {c.mastery !== null ? t('m_desk.masteryTail', { pct: Math.round(c.mastery * 100) }) : ''}
          </p>
          {c.nextClass && (
            <p className="small">
              {t('m_desk.nextClassLine', { date: shortDate(c.nextClass.startsAt), time: time(c.nextClass.startsAt) })}
              {c.nextClass.location ? t('m_desk.locationTail', { location: c.nextClass.location }) : ''}
              {c.nextTopic ? t('m_desk.likelyTopicTail', { topic: c.nextTopic }) : ''}
            </p>
          )}
          {c.nextExam && (
            <p className="small">
              <strong>{c.nextExam.title}</strong>
              {c.nextExam.at ? ` ${shortDate(c.nextExam.at)}` : ''}
              {c.nextExam.confirmed ? '' : t('m_desk.date_unconfirmed')}
              {c.nextExam.weightPct !== null ? t('m_desk.ofGrade', { n: c.nextExam.weightPct }) : ''}
              {c.nextExam.readiness !== null ? ` · ready ${Math.round(c.nextExam.readiness * 100)}%` : ''}
            </p>
          )}
          {c.weakest.length > 0 && (
            <p className="small muted">{t('m_desk.weakestSoFar', { items: c.weakest.map((w) => `${w.title} (${Math.round(w.mastery * 100)}%)`).join(' · ') })}</p>
          )}
          <p className="small muted">{c.paceLine}</p>
        </section>
      ))}
    </>
  );
}

// --- discover ------------------------------------------------------------------------------

type FindKind = 'reading' | 'video' | 'course' | 'event';

interface Find {
  id: string;
  kind: FindKind;
  provider: string;
  title: string;
  url: string;
  author: string | null;
  summary: string | null;
  courseTitle: string | null;
  matched: string[];
  state: 'new' | 'saved' | 'hidden';
}

interface Feed {
  kind: FindKind;
  finds: Find[];
  lastSweep: { at: string; fetched: number; added: number; line: string } | null;
  note: string;
  coarse: string[];
}

/** A card on screen: the desk's find, or one the phone found away from home. */
interface Shown extends Find {
  fromPhone: boolean;
}

type DiscoverTab = FindKind | 'lessons' | 'puzzles';

const FEEDS: readonly { id: DiscoverTab; labelKey: Key; hintKey: Key }[] = [
  { id: 'reading', labelKey: 'm_desk.feed.reading', hintKey: 'm_desk.feedHint.reading' },
  { id: 'lessons', labelKey: 'm_desk.feed.lessons', hintKey: 'm_desk.feedHint.lessons' },
  { id: 'video', labelKey: 'm_desk.feed.video', hintKey: 'm_desk.feedHint.video' },
  { id: 'course', labelKey: 'm_desk.feed.course', hintKey: 'm_desk.feedHint.course' },
  { id: 'event', labelKey: 'm_desk.feed.event', hintKey: 'm_desk.feedHint.event' },
  { id: 'puzzles', labelKey: 'm_desk.feed.puzzles', hintKey: 'm_desk.feedHint.puzzles' },
];

const PROVIDER_NAME: Readonly<Record<string, string>> = {
  mit_notes: 'MIT notes',
  mit_video: 'MIT video',
  mit_course: 'MIT course',
  open_textbooks: 'Open Textbook Library',
  youtube: 'YouTube',
  deu_news: 'DEÜ',
  quanta: 'Quanta Magazine',
  plus_maths: 'Plus Magazine',
};

/**
 * Discover's feeds, as on the desk: why each is there, and Keep or Not this.
 *
 * At home "Look now" asks the desk to sweep. Away from home the phone sweeps by itself over its
 * own connection, with the same rules, and keeps what it finds — and any Keep or Not this — until
 * it is home again, when they go to the desk.
 */
export function DiscoverScreen() {
  const [kind, setKind] = useState<DiscoverTab>('reading');
  const { data, at, message, busy, load } = useDesk<Feed>(kind === 'lessons' || kind === 'puzzles' ? null : `/api/mobile/finds?kind=${kind}`, `finds:${kind}`);
  const state = useSyncExternalStore(phone.subscribe, phone.get);
  const [note, setNote] = useState<string | null>(null);
  const [looking, setLooking] = useState(false);
  const home = state.link.state === 'home';
  const activeFeed = FEEDS.find((f) => f.id === kind);

  const courseTitle = (id: string | null): string | null =>
    id === null ? null : state.discover.plan?.courses.find((c) => c.courseId === id)?.title ?? null;

  const fromPhone: Shown[] = state.discover.finds
    .filter((f) => f.kind === kind && f.decision !== 'hidden')
    .sort((a, b) => b.relevance - a.relevance || (b.published ?? '').localeCompare(a.published ?? ''))
    .map((f) => ({
      id: findKey(f),
      kind: f.kind,
      provider: f.provider,
      title: f.title,
      url: f.url,
      author: f.author,
      summary: f.summary,
      courseTitle: courseTitle(f.courseId),
      matched: [...f.matched],
      state: f.decision ?? 'new',
      fromPhone: true,
    }));
  const phoneUrls = new Set(fromPhone.map((f) => f.url));
  const fromDesk: Shown[] = (data?.finds ?? [])
    .map((f) => ({ ...f, state: state.discover.decisions[f.id] ?? f.state, fromPhone: false }))
    .filter((f) => f.state !== 'hidden' && !phoneUrls.has(f.url));
  const shown = [...fromPhone, ...fromDesk];

  const decide = async (f: Shown, decision: 'saved' | 'hidden') => {
    const done = decision === 'saved' ? (f.courseTitle ? t('m_desk.keptGoesOn', { course: f.courseTitle }) : t('m_desk.keptSentence')) : t('m_desk.hiddenNotProposed');
    if (f.fromPhone) {
      phone.decidePhoneFind(f.id, decision);
      setNote(t('m_desk.doneToldAtHome', { done }));
      return;
    }
    if (home) {
      const result = await deskPost(decision === 'saved' ? '/api/mobile/finds/save' : '/api/mobile/finds/hide', { id: f.id });
      if (result.ok) {
        setNote(done);
        await load();
        return;
      }
      if (!unreachable(result.message)) {
        setNote(serverText(result.message));
        return;
      }
    }
    phone.decideDeskFind(f.id, decision);
    setNote(`${done} ${t('m_desk.hearsAtHome')}`);
  };

  const look = async () => {
    setLooking(true);
    setNote(null);
    if (await connect(true)) {
      const result = await deskPost<{ line: string }>('/api/mobile/finds/refresh');
      setNote(result.ok && result.value ? serverText(result.value.line) : serverText(result.message));
      await load();
    } else {
      const result = await lookAlone();
      setNote(serverText(result.line));
    }
    setLooking(false);
  };

  const tabs = (
    <div className="segmented">
      {FEEDS.map((f) => (
        <button key={f.id} className={`seg${kind === f.id ? ' active' : ''}`} onClick={() => setKind(f.id)}>
          {t(f.labelKey)}
        </button>
      ))}
    </div>
  );

  if (kind === 'lessons' || kind === 'puzzles') {
    return (
      <>
        <Card title={t('m_desk.discover')}>
          {tabs}
          <p className="small muted">{activeFeed ? t(activeFeed.hintKey) : ''}</p>
        </Card>
        {kind === 'lessons' ? <LessonsPanel /> : <PuzzlesPanel />}
      </>
    );
  }

  return (
    <>
      <Card
        title={t('m_desk.discover')}
        action={
          <button className="btn small" disabled={looking} onClick={() => void look()}>
            {looking ? t('m_desk.looking') : t('m_desk.look_now')}
          </button>
        }
      >
        {tabs}
        <p className="small muted">{activeFeed ? t(activeFeed.hintKey) : ''}</p>
        {data?.lastSweep && <p className="small muted">{t('m_desk.the_desk_last_looked', { at: ago(data.lastSweep.at) })}</p>}
        {state.discover.lastLook && <p className="small muted">{t('m_desk.this_phone_last_looked', { at: ago(state.discover.lastLook.at) })}</p>}
        {!home && (
          <p className="small muted">
            {t('m_desk.away_from_the_desk_look')}
          </p>
        )}
        {data && data.coarse.length > 0 && (
          <p className="small warn-text">{t('m_desk.coarseCourses', { courses: data.coarse.join(', ') })}</p>
        )}
        {home && <Stale at={at} message={message} />}
        {note && <p className="small">{note}</p>}
      </Card>

      {shown.length === 0 && (
        <Card><p className="muted">{busy ? t('m_desk.loading') : data?.note || t('m_desk.nothing_here_yet_try_look')}</p></Card>
      )}
      {shown.map((f) => (
        <section key={f.id} className="card find">
          <a className="find-title" href={f.url} target="_blank" rel="noreferrer noopener">{f.title}</a>
          <div className="small muted">
            {f.fromPhone && <span className="pill new">{t('m_desk.new')}</span>} {PROVIDER_NAME[f.provider] ?? f.provider}
            {f.author ? ` · ${f.author}` : ''}
            {f.courseTitle ? ` · ${f.courseTitle}` : ''}
          </div>
          {f.matched.length > 0 ? (
            <div className="small">{t('m_desk.becauseSyllabus', { topics: f.matched.slice(0, 3).map((m) => `“${m}”`).join(', ') })}</div>
          ) : (
            f.kind !== 'event' && f.author && <div className="small muted">{t('m_desk.new_from_which_covers_your', { author: f.author })}</div>
          )}
          {f.summary && <p className="small muted find-summary">{f.summary}</p>}
          <div className="row">
            {f.state === 'saved' ? (
              <span className="pill ok">{t('m_desk.kept')}</span>
            ) : (
              <button className="btn small primary" onClick={() => void decide(f, 'saved')}>
                {t('m_desk.keep')}
              </button>
            )}
            <button className="btn small ghost" onClick={() => void decide(f, 'hidden')}>
              {t('m_desk.not_this')}
            </button>
          </div>
        </section>
      ))}
    </>
  );
}

// --- lessons ------------------------------------------------------------------------------------

type Verdict = 'got_it' | 'partly' | 'not';

interface LessonVideo {
  videoId: string;
  channelId: string;
  channel: string;
  title: string;
  url: string;
  minutes: number | null;
  favourite: boolean;
  verdict: Verdict | null;
}

interface LessonTeacher {
  channelId: string;
  channel: string;
  favourite: boolean;
  videos: LessonVideo[];
}

interface LessonTopic {
  topicId: string;
  title: string;
  weekNo: number | null;
  why: 'now' | 'next' | 'weak' | null;
  teachers: LessonTeacher[];
}

interface CourseLessons {
  courseId: string;
  code: string | null;
  title: string;
  teachable: boolean;
  now: LessonTopic[];
  topics: LessonTopic[];
  coverage: { channelId: string; name: string; favourite: boolean; covered: number; total: number }[];
  suggestions: { channelId: string; name: string; covered: number; total: number; favouritesCover: number; fills: string[] }[];
}

interface Lessons {
  keyReady: boolean;
  favourites: { channelId: string; name: string; videos: number }[];
  courses: CourseLessons[];
}

const WHY_LABEL: Record<NonNullable<LessonTopic['why']>, Key> = { now: 'lessons.why.now', next: 'lessons.why.next', weak: 'lessons.why.weak' };

/**
 * Lessons on the phone: per course, what to watch for what the class is on — the favourite
 * teacher's videos first, all of them on the topic — and who covers how much. A tap after watching
 * (Got it / Partly / Not) is kept here when the desk is out of reach and handed over at home;
 * "Partly" or "Not" brings up another teacher for the same topic.
 */
function LessonsPanel() {
  const { data, at, message, busy, load } = useDesk<Lessons>('/api/mobile/lessons', 'lessons');
  const state = useSyncExternalStore(phone.subscribe, phone.get);
  const [note, setNote] = useState<string | null>(null);
  const [ref, setRef] = useState('');
  const home = state.link.state === 'home';
  const queued = new Map(state.lessonQueue.map((q) => [`${q.videoId}|${q.topicId}`, q.verdict]));
  const verdictOf = (v: LessonVideo, topicId: string): Verdict | null => queued.get(`${v.videoId}|${topicId}`) ?? v.verdict;

  const verdict = async (course: CourseLessons, topic: LessonTopic, video: LessonVideo, value: Verdict) => {
    const entry = { videoId: video.videoId, topicId: topic.topicId, courseId: course.courseId, verdict: value };
    if (home) {
      const result = await deskPost('/api/mobile/lessons/verdict', entry);
      if (result.ok) {
        await load();
        return;
      }
    }
    phone.queueLessonVerdict(entry);
    setNote(t('m_desk.noted_the_desk_hears_about'));
  };

  const teacher = async (body: Record<string, string>, done: string) => {
    const result = await deskPost('/api/mobile/lessons/teacher', body);
    setNote(result.ok ? done : serverText(result.message));
    if (result.ok) await load();
  };

  const add = async () => {
    const result = await deskPost('/api/mobile/lessons/favourite', { ref: ref.trim() });
    setNote(result.ok ? t('m_desk.favouriteAdded') : serverText(result.message));
    if (result.ok) {
      setRef('');
      await load();
    }
  };

  if (!data) {
    return <Card><p className="muted">{busy ? t('m_desk.loading') : t('m_desk.open_this_at_home_once')}</p><Stale at={at} message={message} /></Card>;
  }

  return (
    <>
      <Card title={t('m_desk.your_teachers')}>
        <p className="small">
          {data.favourites.length === 0 ? t('m_desk.no_favourite_yet') : data.favourites.map((f) => `★ ${f.name}`).join(' · ')}
        </p>
        {home && (
          <div className="row">
            <input className="input" placeholder={t('m_desk.youtube_link_or_handle')} value={ref} onChange={(e) => setRef(e.target.value)} />
            <button className="btn small" disabled={ref.trim().length < 2} onClick={() => void add()}>{t('m_desk.add')}</button>
          </div>
        )}
        {!data.keyReady && <p className="small muted">{t('m_desk.without_the_youtube_key_only')}</p>}
        <Stale at={at} message={message} />
        {note && <p className="small">{note}</p>}
      </Card>

      {data.courses.filter((c) => c.teachable).map((course) => (
        <Card key={course.courseId} title={course.title}>
          {course.coverage.length > 0 && (
            <p className="small muted">
              {course.coverage.map((c) => `${c.favourite ? '★ ' : ''}${c.name} ${c.covered}/${c.total}`).join(' · ')}
            </p>
          )}
          {course.now.length === 0 && <p className="small muted">{t('m_desk.nothing_to_watch_for_right')}</p>}
          {course.now.map((topic) => {
            const first = topic.teachers[0];
            const missed = first?.videos.some((v) => {
              const mine = verdictOf(v, topic.topicId);
              return mine === 'partly' || mine === 'not';
            });
            const shown = missed ? topic.teachers.slice(0, 2) : topic.teachers.slice(0, 1);
            return (
              <div key={topic.topicId} className="lesson">
                <div className="small">
                  {topic.why && <span className={`pill${topic.why === 'weak' ? ' warn' : ''}`}>{t(WHY_LABEL[topic.why])}</span>} <strong>{topic.title}</strong>
                </div>
                {shown.length === 0 && <p className="small muted">{t('m_desk.no_lesson_video_for_this')}</p>}
                {shown.map((group, g) => (
                  <div key={group.channelId} className="lesson-video">
                    <div className="small muted">
                      {group.favourite ? '★ ' : ''}{group.channel}
                      {group.videos.length > 1 ? ` · ${group.videos.length} videos` : ''}
                      {g > 0 ? t('m_desk.another_teacher') : ''}
                    </div>
                    {group.videos.map((v) => {
                      const mine = verdictOf(v, topic.topicId);
                      return (
                        <div key={v.videoId} className="lesson-video">
                          <a className="find-title" href={v.url} target="_blank" rel="noreferrer noopener">{v.title}</a>
                          {v.minutes !== null && <div className="small muted">{t('m_desk.min', { minutes: v.minutes })}</div>}
                          <div className="row">
                            {(['got_it', 'partly', 'not'] as const).map((value) => (
                              <button key={value} className={`btn small${mine === value ? ' primary' : ' ghost'}`} onClick={() => void verdict(course, topic, v, value)}>
                                {value === 'got_it' ? t('m_desk.got_it') : value === 'partly' ? t('m_desk.partly') : t('m_desk.not')}
                              </button>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                    {home && (
                      <button
                        className="btn small ghost"
                        onClick={() => void teacher(
                          { channelId: group.channelId, state: 'rejected', scope: 'topic', topicId: topic.topicId, reason: 'not_my_style' },
                          t('m_desk.setAside', { channel: group.channel }),
                        )}
                      >
                        {t('m_desk.not_for_this_topic')}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            );
          })}
          {home && course.suggestions.map((s) => (
            <div key={s.channelId} className="small lesson-suggestion">
              {t('m_desk.tryAlso')}<strong>{s.name}</strong>{t('m_desk.coversLine', { covered: s.covered, total: s.total })}
              {s.fills.length > 0 ? t('m_desk.includingFills', { fills: s.fills.slice(0, 2).join(', ') }) : ''}.
              <div className="row">
                <button className="btn small" onClick={() => void teacher({ channelId: s.channelId, state: 'favourite' }, t('m_desk.favNow'))}>{t('m_desk.make_favourite')}</button>
                <button className="btn small ghost" onClick={() => void teacher({ channelId: s.channelId, state: 'rejected', scope: 'course', courseId: course.courseId, reason: 'not_my_style' }, t('m_desk.notSuggestedAgain'))}>
                  {t('m_desk.not_for_this_course')}
                </button>
              </div>
            </div>
          ))}
        </Card>
      ))}
    </>
  );
}

// --- puzzles ------------------------------------------------------------------------------------

interface PuzzleItem {
  id: string;
  title: string;
  category: string;
  difficulty: number | null;
  rating?: number | null;
  ratingBasis?: 'measured' | 'estimated' | null;
  source?: 'atlas' | 'atcoder' | 'puzzling' | 'math_se';
  sourceLabel?: string;
  url?: string | null;
  credit?: string | null;
  original?: string | null;
  cases?: { ask: string; answer: string | null }[];
  text: string;
  state: 'open' | 'solved' | 'revealed';
  attempts: number;
  hints: string[];
  hintsLeft: number;
  lastFeedback: string | null;
  answer: string | null;
  solution: string | null;
}

interface Puzzles {
  today: PuzzleItem | null;
  fresh?: PuzzleItem[];
  yours?: PuzzleItem[];
  classics?: PuzzleItem[];
  puzzles: PuzzleItem[];
  solved: number;
  revealed: number;
  total: number;
  level?: number;
  feed?: { at: string | null; line: string };
}

const levelOf = (p: PuzzleItem): string =>
  p.rating != null ? `≈ CF ${p.rating}${p.ratingBasis === 'estimated' ? ' (est.)' : ''}` : '★'.repeat(p.difficulty ?? 0);

const DROP_REASONS: { reason: string; labelKey: Key }[] = [
  { reason: 'too_easy', labelKey: 'm_desk.drop.too_easy' },
  { reason: 'too_hard', labelKey: 'm_desk.drop.too_hard' },
  { reason: 'programming', labelKey: 'm_desk.drop.programming' },
  { reason: 'not_my_kind', labelKey: 'm_desk.drop.not_my_kind' },
];

/**
 * Puzzles on the phone: new ones (Codeforces-style, mathematics only) and the classics. They stay
 * on the phone once seen; checking an answer or a case, a hint or the answer itself come from the
 * desk, so they wait until home.
 */
function PuzzlesPanel() {
  const { data, at, message, busy, load } = useDesk<Puzzles>('/api/mobile/puzzles', 'puzzles');
  const state = useSyncExternalStore(phone.subscribe, phone.get);
  const home = state.link.state === 'home';
  const [openId, setOpenId] = useState<string | null>(null);
  const [answer, setAnswer] = useState('');
  const [caseAnswer, setCaseAnswer] = useState<Record<number, string>>({});
  const [caseMark, setCaseMark] = useState<Record<number, boolean>>({});
  const [note, setNote] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [original, setOriginal] = useState(false);
  const [dropping, setDropping] = useState(false);
  const [classics, setClassics] = useState(false);

  if (!data) return <Card><p className="muted">{busy ? t('m_desk.loading') : t('m_desk.open_this_at_home_once_2')}</p><Stale at={at} message={message} /></Card>;
  const fresh = data.fresh ?? [];
  const yours = data.yours ?? [];
  const classicList = data.classics ?? data.puzzles;
  const all = [...fresh, ...yours, ...classicList];
  const p = all.find((x) => x.id === openId) ?? data.today;

  const open = (id: string | null) => {
    setOpenId(id);
    setAnswer('');
    setNote(null);
    setCaseAnswer({});
    setCaseMark({});
    setOriginal(false);
    setDropping(false);
  };

  const act = async (path: string, body: Record<string, unknown>, after?: (v: unknown) => void) => {
    setWorking(true);
    const result = await deskPost(path, body);
    setWorking(false);
    if (!result.ok) {
      setNote(unreachable(result.message) ? t('m_desk.needsDeskTryAgain') : serverText(result.message));
      return;
    }
    after?.(result.value);
    await load();
  };

  const chips = (list: PuzzleItem[]) => (
    <div className="row wrap">
      {list.map((x) => (
        <button key={x.id} className={`btn small${x.id === p?.id ? ' primary' : ' ghost'}`} onClick={() => open(x.id)}>
          {x.state === 'solved' ? '✓ ' : x.state === 'revealed' ? '◦ ' : ''}{x.title}{x.rating != null ? ` · ${x.rating}` : ''}
        </button>
      ))}
    </div>
  );

  const found = p != null && p.source != null && p.source !== 'atlas';

  return (
    <>
      {p ? (
        <Card title={`${p.id === data.today?.id ? 'Today · ' : ''}${p.title}`}>
          <p className="small muted">
            {p.sourceLabel ? `${p.sourceLabel} · ` : ''}{p.category} · {levelOf(p)}
            {p.state === 'solved' ? t('m_desk.solved') : p.state === 'revealed' ? t('m_desk.shown') : ''}
          </p>
          <p style={{ whiteSpace: 'pre-wrap' }}><MathText text={p.text} /></p>
          {found && p.original && (
            <button className="btn small ghost" onClick={() => setOriginal((o) => !o)}>
              {original ? t('m_desk.hide_the_original') : t('m_desk.as_published')}
            </button>
          )}
          {original && p.original && <p className="small" style={{ whiteSpace: 'pre-wrap' }}>{p.original}</p>}
          {(p.cases ?? []).map((c, i) => (
            <div key={i} className="small" style={{ marginTop: 6 }}>
              <div>{c.ask}</div>
              {p.state !== 'open' ? (
                <strong><MathText text={c.answer} /></strong>
              ) : (
                <div className="row">
                  <input className="input" style={{ maxWidth: 120 }} value={caseAnswer[i] ?? ''} onChange={(e) => setCaseAnswer({ ...caseAnswer, [i]: e.target.value })} />
                  <button
                    className="btn small"
                    disabled={working || !(caseAnswer[i] ?? '').trim()}
                    onClick={() => void act('/api/mobile/puzzles/case', { id: p.id, index: i, answer: (caseAnswer[i] ?? '').trim() }, (v) => {
                      setCaseMark({ ...caseMark, [i]: (v as { right: boolean }).right });
                    })}
                  >
                    {t('m_desk.check')}
                  </button>
                  {caseMark[i] === true && <span>✓</span>}
                  {caseMark[i] === false && <span>✗</span>}
                </div>
              )}
            </div>
          ))}
          {p.hints.map((h, i) => <p key={i} className="small"><strong>{t('m_desk.hint_2', { i: i + 1 })}</strong> {h}</p>)}
          {p.state === 'open' ? (
            <>
              <textarea className="input" rows={3} placeholder={t('m_desk.your_answer_and_why')} value={answer} onChange={(e) => setAnswer(e.target.value)} />
              <div className="row wrap">
                <button
                  className="btn small primary"
                  disabled={working || answer.trim().length === 0}
                  onClick={() => void act('/api/mobile/puzzles/check', { id: p.id, answer: answer.trim() }, (v) => {
                    const r = v as { verdict: string; feedback: string };
                    setNote(`${r.verdict === 'close' ? t('m_desk.close') : r.verdict === 'wrong' ? t('m_desk.notYet') : ''}${r.feedback}`);
                  })}
                >
                  {working ? '…' : t('m_desk.check')}
                </button>
                <button className="btn small" disabled={working || p.hintsLeft === 0} onClick={() => void act('/api/mobile/puzzles/hint', { id: p.id })}>
                  {t('m_desk.hint')}
                </button>
                <button className="btn small ghost" disabled={working} onClick={() => void act('/api/mobile/puzzles/reveal', { id: p.id })}>
                  {t('m_desk.tell_me')}
                </button>
                {found && p.attempts === 0 && !dropping && (
                  <button className="btn small ghost" disabled={working} onClick={() => setDropping(true)}>{t('m_desk.not_for_me')}</button>
                )}
              </div>
              {dropping && (
                <div className="row wrap">
                  {DROP_REASONS.map((d) => (
                    <button key={d.reason} className="btn small ghost" disabled={working} onClick={() => void act('/api/mobile/puzzles/drop', { id: p.id, reason: d.reason }, () => open(null))}>
                      {t(d.labelKey)}
                    </button>
                  ))}
                </div>
              )}
              {!home && <p className="small muted">{t('m_desk.checking_happens_at_the_desk')}</p>}
            </>
          ) : (
            <>
              <p><strong>{t('m_desk.answer')}</strong> <MathText text={p.answer} /></p>
              <p className="small" style={{ whiteSpace: 'pre-wrap' }}><MathText text={p.solution} /></p>
            </>
          )}
          {p.credit && <p className="small muted">{p.credit}{p.url ? <> · <a href={p.url} target="_blank" rel="noreferrer noopener">{t('m_desk.source')}</a></> : null}</p>}
          {note && <p className="small">{note}</p>}
        </Card>
      ) : (
        <Card><p className="muted">{t('m_desk.nothing_open_new_puzzles_arrive')}</p></Card>
      )}
      {data.fresh && (
        <Card title={`New · ${fresh.length}`}>
          {fresh.length === 0 ? <p className="small muted">{t('m_desk.none_waiting')}</p> : chips(fresh)}
          {data.feed && <p className="small muted">{serverText(data.feed.line)}</p>}
        </Card>
      )}
      {yours.length > 0 && <Card title={t('m_desk.yoursSolved', { n: data.solved })}>{chips(yours)}</Card>}
      <Card title={`Classics · ${classicList.length}`}>
        {classics || !data.fresh ? chips(classicList) : <button className="btn small ghost" onClick={() => setClassics(true)}>{t('m_desk.show_the_classics')}</button>}
      </Card>
    </>
  );
}
