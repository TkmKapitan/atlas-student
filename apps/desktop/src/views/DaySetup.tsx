import { useCallback, useEffect, useRef, useState } from 'react';
import {
  api,
  ApiError,
  type AiStatusView,
  type CampusLocation,
  type CaptureView,
  type ClassMeeting,
  type Course,
  type Home,
} from '../api.ts';
import { Card, Pill, goTo } from '../ui.tsx';
import { t, dateLocale, serverText } from '../i18n.ts';

/**
 * What the day screen needs before it can say anything useful — the timetable, home, the campus —
 * asked for where the student is already looking, rather than in a settings drawer they have to
 * know about. Each step says what it buys ("when to leave"), and the panel goes away once all
 * three are done.
 */

/** 0 = Sunday, in the language on screen (7 January 2024 was a Sunday). */
export const weekdayName = (d: number, style: 'long' | 'short' = 'long'): string =>
  new Date(2024, 0, 7 + d).toLocaleDateString(dateLocale(), { weekday: style });

const hhmm = (m: number): string => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/**
 * Coordinates out of what people actually paste: a Google Maps link (the pin, `!3d…!4d…`, before
 * the map's centre, `@…`), a `?q=` link, or "38.37, 27.20". Null for anything else. Capped and
 * matched with single-class patterns, so a long paste cannot make it slow.
 */
export function coordinatesFrom(raw: string): { lat: number; lon: number } | null {
  let s = raw.trim().slice(0, 2000);
  try {
    s = decodeURIComponent(s);
  } catch {
    // Not URL-encoded, or encoded badly: read it as it is.
  }
  const patterns = [
    /!3d(-?\d{1,2}\.\d+)!4d(-?\d{1,3}\.\d+)/,
    /@(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/,
    /[?&](?:q|ll|query|destination|center)=(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/,
    /^(-?\d{1,2}\.\d+)[\s,;]+(-?\d{1,3}\.\d+)$/,
  ];
  for (const re of patterns) {
    const m = re.exec(s);
    if (!m) continue;
    const lat = Number(m[1]);
    const lon = Number(m[2]);
    if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) return { lat, lon };
  }
  return null;
}

// --- the three steps -------------------------------------------------------------------------

export function DaySetup({
  home,
  locations,
  meetings,
  onPicture,
  onManual,
}: {
  home: Home | null;
  locations: CampusLocation[];
  meetings: ClassMeeting[];
  onPicture: () => void;
  onManual: () => void;
}) {
  const steps = [
    {
      key: 'timetable',
      done: meetings.length > 0,
      icon: '📅',
      title: t('day.setup.timetable'),
      why: meetings.length > 0 ? t('day.setup.timetableDone', { n: meetings.length }) : t('day.setup.timetableWhy'),
      actions: (
        <>
          <button className="btn sm primary" onClick={onPicture}>{t('day.setup.fromPicture')}</button>
          <button className="btn sm ghost" onClick={onManual}>{t('day.setup.byHand')}</button>
        </>
      ),
    },
    {
      key: 'home',
      done: home !== null && home.latitude !== null,
      icon: '🏠',
      title: t('day.setup.home'),
      why: t('day.setup.homeWhy'),
      actions: <button className="btn sm" onClick={onManual}>{t('day.setup.add')}</button>,
    },
    {
      key: 'campus',
      done: locations.some((l) => l.latitude !== null),
      icon: '🏫',
      title: t('day.setup.campus'),
      why: t('day.setup.campusWhy'),
      actions: <button className="btn sm" onClick={onManual}>{t('day.setup.add')}</button>,
    },
  ];
  const left = steps.filter((s) => !s.done).length;
  if (left === 0) return null;

  return (
    <Card title={t('day.setup.title')}>
      <p className="small muted" style={{ marginTop: 0 }}>{t('day.setup.intro', { n: left })}</p>
      <div className="day-setup">
        {steps.map((s, i) => (
          <div key={s.key} className={`day-step${s.done ? ' done' : ''}`}>
            <div className="day-step-head">
              <span className="day-step-badge">{s.done ? '✓' : i + 1}</span>
              <span>{s.icon} {s.title}</span>
            </div>
            <p>{s.why}</p>
            {!s.done && <div className="row wrap" style={{ gap: 6 }}>{s.actions}</div>}
          </div>
        ))}
      </div>
    </Card>
  );
}

// --- the timetable, read off a picture ---------------------------------------------------------

const OPEN: ReadonlySet<CaptureView['state']> = new Set(['queued', 'reading', 'needs_you', 'failed']);

/**
 * Drop a screenshot of the timetable; the classes read off it are shown, and added in one click.
 *
 * The same reading as the daily pile (Add anything), with two differences: the picture is sent as
 * a timetable, so nothing has to guess that it is one, and the result is shown here, where the
 * student will look for it. Reading a timetable stays on this computer — where and when someone
 * will be is the one thing a cloud model is never shown — so it needs a local model, and says so.
 */
export function TimetableFromPicture({
  courses,
  notify,
  onAdded,
  onClose,
}: {
  courses: Course[];
  notify: (text: string, danger?: boolean) => void;
  onAdded: () => void;
  onClose?: () => void;
}) {
  const [ai, setAi] = useState<AiStatusView | null>(null);
  const [items, setItems] = useState<CaptureView[]>([]);
  const [dragging, setDragging] = useState(false);
  const [sending, setSending] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  /** Asked for each picture and never remembered: unticked again after every send. */
  const [cloudOk, setCloudOk] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const fail = useCallback((e: unknown) => notify(e instanceof ApiError ? e.message : String(e), true), [notify]);

  const load = useCallback(async () => {
    try {
      const got = await api.captures({ limit: 200 });
      setItems(got.items.filter((c) => c.kind === 'timetable' && OPEN.has(c.state)));
    } catch (e) {
      fail(e);
    }
  }, [fail]);

  useEffect(() => {
    void load();
    void api.ai().then(setAi).catch(() => setAi(null));
  }, [load]);

  const reading = items.some((c) => c.state === 'queued' || c.state === 'reading');
  useEffect(() => {
    if (!reading) return;
    const timer = setInterval(() => void load(), 4000);
    return () => clearInterval(timer);
  }, [reading, load]);

  const localIds = new Set((ai?.providers ?? []).filter((p) => p.local).map((p) => p.id));
  const canRead = ai === null || (ai.models ?? []).some((m) => localIds.has(m.provider) && m.roles.includes('vision_ocr'));
  // No model here can read a picture, but a cloud one the student set up can: offer it, for this one.
  const cloudCan =
    !canRead && (ai?.models ?? []).some((m) => !localIds.has(m.provider) && (m.roles.includes('vision_ocr') || m.roles.includes('deep_vision')));

  const send = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setSending(true);
    try {
      const batch = await api.uploadCaptures([...files], 'timetable', cloudCan && cloudOk);
      const refused = batch.files.filter((f) => f.outcome === 'refused');
      if (refused.length > 0) notify(refused.map((f) => `${f.filename}: ${serverText(f.why ?? '')}`).join(' · '), true);
      await load();
    } catch (e) {
      fail(e);
    } finally {
      setSending(false);
      setCloudOk(false);
      if (input.current) input.current.value = '';
    }
  };

  const act = async (id: string, work: () => Promise<unknown>) => {
    setBusy(id);
    try {
      await work();
      await load();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  };

  const apply = (c: CaptureView) =>
    act(c.id, async () => {
      const r = await api.applyTimetable(c.id);
      notify(t('captures.classesAdded', { n: r.added }) + (r.skipped.length > 0 ? t('captures.skipped', { list: r.skipped.map(serverText).join(', ') }) : ''));
      onAdded();
    });

  return (
    <Card
      title={t('day.tt.title')}
      action={onClose ? <button className="btn sm ghost" onClick={onClose}>{t('day.tt.close')}</button> : undefined}
    >
      <p className="small muted" style={{ marginTop: 0 }}>{t('day.tt.intro')}</p>

      {courses.length === 0 && (
        <div className="banner warn" style={{ marginBottom: 10 }}>
          {t('day.tt.noCourses')}{' '}
          <button className="btn sm" onClick={() => goTo('courses')}>{t('day.tt.toCourses')}</button>
        </div>
      )}

      {!canRead && (
        <div className="banner warn" style={{ marginBottom: 10 }}>
          {t('day.tt.needsLocal')}{' '}
          <button className="btn sm" onClick={() => goTo('ai')}>{t('day.tt.toAi')}</button>
          {cloudCan && (
            <label className="row small" style={{ gap: 8, marginTop: 8, alignItems: 'flex-start' }}>
              <input type="checkbox" checked={cloudOk} onChange={(e) => setCloudOk(e.target.checked)} />
              <span>{t('day.tt.cloudOk')}</span>
            </label>
          )}
        </div>
      )}

      <div
        className={`dropzone${dragging ? ' over' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          void send(e.dataTransfer.files);
        }}
        onClick={() => input.current?.click()}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') input.current?.click();
        }}
      >
        <input ref={input} type="file" hidden accept=".png,.jpg,.jpeg,.pdf" onChange={(e) => void send(e.target.files)} />
        <span style={{ fontSize: 26 }} aria-hidden>🗓️</span>
        <strong>{sending ? t('day.tt.sending') : t('day.tt.drop')}</strong>
        <span className="small muted">{t('day.tt.dropSub')}</span>
      </div>

      {items.length > 0 && (
        <div className="list" style={{ marginTop: 12 }}>
          {items.map((c) => {
            const meetings = c.proposal?.meetings ?? [];
            const known = meetings.filter((m) => m.courseId !== null).length;
            const unknown = meetings.length - known;
            return (
              <div key={c.id} className="list-row" style={{ display: 'block' }}>
                <div className="row wrap" style={{ gap: 6 }}>
                  <strong className="small">{c.filename}</strong>
                  <div className="spacer" />
                  {(c.state === 'queued' || c.state === 'reading') && <Pill>{t('day.tt.reading')}</Pill>}
                  {c.state === 'needs_you' && meetings.length > 0 && <Pill tone="ok">{t('day.tt.found', { n: meetings.length })}</Pill>}
                  {(c.state === 'failed' || (c.state === 'needs_you' && meetings.length === 0)) && <Pill tone="warn">{t('day.tt.notRead')}</Pill>}
                </div>

                {c.state === 'queued' && c.error && <div className="small muted" style={{ marginTop: 4 }}>{serverText(c.error)}</div>}

                {meetings.length > 0 && c.state === 'needs_you' && (
                  <>
                    <ul className="tt-rows">
                      {meetings.map((m, i) => (
                        <li key={i} className={`tt-row${m.courseId === null ? ' unknown' : ''}`}>
                          <span>{weekdayName(m.weekday)}</span>
                          <span className="mono">{hhmm(m.startMinute)}–{hhmm(m.endMinute)}</span>
                          <span>
                            <strong>{m.code}</strong> {m.courseTitle ?? t('day.tt.notYours')}
                            {m.online ? ` · ${t('day.online_word')}` : m.room ? ` · ${m.room}` : ''}
                          </span>
                        </li>
                      ))}
                    </ul>
                    {unknown > 0 && (
                      <p className="small muted" style={{ margin: '0 0 8px' }}>
                        {t('day.tt.unknownNote', { n: unknown })}{' '}
                        <button className="btn sm ghost" onClick={() => goTo('courses')}>{t('day.tt.toCourses')}</button>
                      </p>
                    )}
                  </>
                )}

                {(c.state === 'failed' || (c.state === 'needs_you' && meetings.length === 0)) && (
                  <p className="small" style={{ margin: '6px 0' }}>{c.reason ? serverText(c.reason) : c.error ? serverText(c.error) : t('day.tt.nothingRead')}</p>
                )}

                <div className="row wrap" style={{ gap: 6, marginTop: 6 }}>
                  {c.state === 'needs_you' && known > 0 && (
                    <button className="btn sm primary" disabled={busy !== null} onClick={() => void apply(c)}>
                      {t('day.tt.add', { n: known })}
                    </button>
                  )}
                  {(c.state === 'failed' || c.state === 'needs_you') && (
                    <button className="btn sm ghost" disabled={busy !== null} onClick={() => void act(c.id, () => api.retryCapture(c.id))}>
                      {t('day.tt.readAgain')}
                    </button>
                  )}
                  <div className="spacer" />
                  <button className="btn sm ghost" disabled={busy !== null} onClick={() => void act(c.id, () => api.removeCapture(c.id))}>
                    {t('day.tt.remove')}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <p className="small muted" style={{ marginBottom: 0 }}>
        {t('day.tt.pileNote')}{' '}
        <button className="btn sm ghost" onClick={() => goTo('intake')}>{t('day.tt.toPile')}</button>
      </p>
    </Card>
  );
}
