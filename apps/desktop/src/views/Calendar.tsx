/**
 * The calendar: a week you can look at and write into.
 *
 * Laid out the way every calendar people already know is laid out — days across, hours down, the
 * current moment as a line — because a student should not have to learn a new picture of their
 * own week. What is different is what is on it. Next to each lecture is the journey to it, drawn
 * as its own block that starts when you have to leave; behind the day, faintly, are the windows
 * where study actually fits; and the header of each day says when you have to get up.
 *
 * Clicking empty space puts an event there. That event is not decoration: it is a commitment the
 * planner and the commute engine take into account, so a dentist at two moves the journey and
 * takes the hour out of the day's study. A day marked off cancels that day's lectures.
 *
 * Only events you made can be moved or deleted here. A lecture belongs to the timetable and an
 * exam to its course, and the calendar says where to change them rather than pretending it can.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  api,
  ApiError,
  type CalendarEventInput,
  type CalendarEventView,
  type CalendarRangeView,
  type CampusLocation,
  type DayView,
} from '../api.ts';
import { Card, Pill } from '../ui.tsx';
import { t } from '../i18n.ts';

const UI_LOCALE = 'en-GB';

/** Pixels per hour. Tall enough that a fifty-minute lecture can carry its title and its room. */
const HOUR = 44;

/** The default window; stretched when something falls outside it, never shrunk below it. */
const DEFAULT_FIRST_HOUR = 7;
const DEFAULT_LAST_HOUR = 22;

type View = 'week' | 'day';

type Block =
  | { kind: 'commitment'; day: string; start: Date; end: Date; item: DayView['commitments'][number] }
  | { kind: 'trip'; day: string; start: Date; end: Date; item: DayView['shape']['trips'][number] }
  | { kind: 'study'; day: string; start: Date; end: Date; item: DayView['shape']['studyWindows'][number] };

// --- dates, in the student's own clock ------------------------------------------------------

const pad = (n: number): string => String(n).padStart(2, '0');

/** `YYYY-MM-DD` for a moment, in local time — the date on the student's wall calendar. */
const localDate = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

const addDays = (date: string, n: number): string => {
  const d = new Date(`${date}T12:00:00`);
  d.setDate(d.getDate() + n);
  return localDate(d);
};

/** The Monday on or before a date: Turkish weeks start on Monday, and so does this one. */
const mondayOf = (date: string): string => {
  const d = new Date(`${date}T12:00:00`);
  const shift = (d.getDay() + 6) % 7;
  return addDays(date, -shift);
};

const clock = (d: Date): string =>
  d.toLocaleTimeString(UI_LOCALE, { hour: '2-digit', minute: '2-digit', hour12: false });

const dayLabel = (date: string): string =>
  new Date(`${date}T12:00:00`).toLocaleDateString(UI_LOCALE, { weekday: 'short', day: 'numeric', month: 'short' });

const minutesInto = (d: Date): number => d.getHours() * 60 + d.getMinutes();

/**
 * Side-by-side lanes for blocks that overlap.
 *
 * The plain greedy algorithm: sort by start, put each block in the first lane whose last block has
 * ended. Two lectures that clash are then visibly two things at once, which is the whole point of
 * showing a clash — stacking them would hide one behind the other.
 */
function lanes<T extends { start: Date; end: Date }>(items: T[]): { item: T; lane: number; of: number }[] {
  const sorted = [...items].sort((a, b) => a.start.getTime() - b.start.getTime());
  const ends: number[] = [];
  const placed = sorted.map((item) => {
    let lane = ends.findIndex((end) => end <= item.start.getTime());
    if (lane === -1) {
      lane = ends.length;
      ends.push(0);
    }
    ends[lane] = item.end.getTime();
    return { item, lane };
  });
  const of = Math.max(1, ends.length);
  return placed.map((p) => ({ ...p, of }));
}

// --- the component -------------------------------------------------------------------------

export function Calendar({
  notify,
  locations,
  onChanged,
}: {
  notify: (text: string, danger?: boolean) => void;
  locations: CampusLocation[];
  onChanged: () => void;
}) {
  const [view, setView] = useState<View>('week');
  const [anchor, setAnchor] = useState<string>(() => localDate(new Date()));
  const [range, setRange] = useState<CalendarRangeView | null>(null);
  const [selected, setSelected] = useState<Block | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [now, setNow] = useState(() => new Date());

  const from = view === 'week' ? mondayOf(anchor) : anchor;
  const count = view === 'week' ? 7 : 1;

  const fail = useCallback(
    (e: unknown) => notify(e instanceof ApiError ? e.message : String(e), true),
    [notify],
  );

  const load = useCallback(async () => {
    try {
      setRange(await api.calendar(from, count));
    } catch (e) {
      fail(e);
    }
  }, [from, count, fail]);

  useEffect(() => {
    void load();
  }, [load]);

  // The now-line moves; a minute is fine enough to be right and coarse enough to cost nothing.
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const dates = useMemo(() => Array.from({ length: count }, (_, i) => addDays(from, i)), [from, count]);

  const blocks = useMemo<Block[]>(() => {
    if (range === null) return [];
    const out: Block[] = [];
    for (const day of range.days) {
      for (const c of day.commitments) {
        out.push({ kind: 'commitment', day: day.date, start: new Date(c.startsAt), end: new Date(c.endsAt), item: c });
      }
      for (const t of day.shape.trips) {
        out.push({ kind: 'trip', day: day.date, start: new Date(t.departAt), end: new Date(t.arriveAt), item: t });
      }
      for (const w of day.shape.studyWindows) {
        out.push({ kind: 'study', day: day.date, start: new Date(w.startsAt), end: new Date(w.endsAt), item: w });
      }
    }
    return out;
  }, [range]);

  // Stretch the grid to whatever the week actually contains — an eight o'clock exam at night must
  // not fall off the bottom — but never shrink it, so a quiet week still looks like a week.
  const [firstHour, lastHour] = useMemo(() => {
    let first = DEFAULT_FIRST_HOUR;
    let last = DEFAULT_LAST_HOUR;
    for (const b of blocks) {
      if (b.kind === 'study') continue;
      first = Math.min(first, Math.floor(minutesInto(b.start) / 60));
      last = Math.max(last, Math.ceil(minutesInto(b.end) / 60));
    }
    return [Math.max(0, first), Math.min(24, Math.max(last, first + 1))];
  }, [blocks]);

  const allDay = (date: string): CalendarEventView[] =>
    (range?.events ?? []).filter((e) => {
      if (!e.allDay) return false;
      const start = localDate(new Date(e.startsAt));
      const end = localDate(new Date(e.endsAt ?? e.startsAt));
      return date >= start && date <= end;
    });

  const shift = (days: number) => setAnchor((a) => addDays(a, days));

  const openDraftAt = (date: string, minute: number) => {
    const start = Math.max(0, Math.min(23 * 60, Math.round(minute / 30) * 30));
    setSelected(null);
    setDraft({
      id: null,
      title: '',
      kind: 'personal',
      date,
      start: `${pad(Math.floor(start / 60))}:${pad(start % 60)}`,
      end: `${pad(Math.floor((start + 60) / 60) % 24)}:${pad((start + 60) % 60)}`,
      allDay: false,
      locationId: '',
    });
  };

  const openDraftFor = (event: CalendarEventView) => {
    const start = new Date(event.startsAt);
    const end = event.endsAt ? new Date(event.endsAt) : new Date(start.getTime() + 3_600_000);
    setSelected(null);
    setDraft({
      id: event.id,
      title: event.title,
      kind: event.kind,
      date: localDate(start),
      start: clock(start),
      end: clock(end),
      allDay: event.allDay,
      locationId: event.locationId ?? '',
    });
  };

  const save = async (d: Draft) => {
    const startsAt = new Date(`${d.date}T${d.allDay ? '00:00' : d.start}`);
    const endsAt = d.allDay ? null : new Date(`${d.date}T${d.end}`);
    if (endsAt !== null && endsAt <= startsAt) {
      // An end earlier than the start on the same date is almost always "until after midnight".
      endsAt.setDate(endsAt.getDate() + 1);
    }
    const body: CalendarEventInput = {
      title: d.title.trim(),
      kind: d.kind,
      startsAt: startsAt.toISOString(),
      endsAt: endsAt === null ? null : endsAt.toISOString(),
      allDay: d.allDay || d.kind === 'holiday',
      locationId: d.locationId === '' ? null : d.locationId,
      courseId: null,
      description: null,
    };
    try {
      if (d.id === null) await api.createEvent(body);
      else await api.updateEvent(d.id, body);
      notify(
        d.kind === 'holiday'
          ? `${d.date} is marked off — its lectures are taken out of the plan.`
          : d.id === null
            ? 'Added. The day is planned around it now.'
            : 'Moved. The day is planned around it now.',
      );
      setDraft(null);
      await load();
      onChanged();
    } catch (e) {
      fail(e);
    }
  };

  const remove = async (id: string) => {
    try {
      await api.deleteEvent(id);
      notify('Removed from the calendar.');
      setDraft(null);
      setSelected(null);
      await load();
      onChanged();
    } catch (e) {
      fail(e);
    }
  };

  const today = localDate(now);
  const title =
    view === 'week'
      ? `${dayLabel(dates[0] ?? from)} – ${dayLabel(dates[dates.length - 1] ?? from)}`
      : new Date(`${from}T12:00:00`).toLocaleDateString(UI_LOCALE, {
          weekday: 'long',
          day: 'numeric',
          month: 'long',
          year: 'numeric',
        });

  return (
    <Card
      title={t('cal.calendar')}
      action={
        <div className="row">
          <button className="btn sm ghost" onClick={() => shift(view === 'week' ? -7 : -1)} aria-label={t('cal.previous')}>
            ‹
          </button>
          <button className="btn sm" onClick={() => setAnchor(localDate(new Date()))}>
            {t('cal.today')}
          </button>
          <button className="btn sm ghost" onClick={() => shift(view === 'week' ? 7 : 1)} aria-label={t('cal.next')}>
            ›
          </button>
          <button className={`btn sm${view === 'week' ? ' primary' : ' ghost'}`} onClick={() => setView('week')}>
            {t('cal.week')}
          </button>
          <button className={`btn sm${view === 'day' ? ' primary' : ' ghost'}`} onClick={() => setView('day')}>
            {t('cal.day')}
          </button>
          <button className="btn sm primary" onClick={() => openDraftAt(view === 'day' ? anchor : today, 9 * 60)}>
            {t('cal.event')}
          </button>
        </div>
      }
    >
      <div className="row wrap small muted" style={{ marginBottom: 8 }}>
        <strong style={{ color: 'var(--text)' }}>{title}</strong>
        <div className="spacer" />
        <span className="cal-key class">{t('cal.class')}</span>
        <span className="cal-key exam">{t('cal.exam')}</span>
        <span className="cal-key event">{t('cal.your_event')}</span>
        <span className="cal-key trip">{t('cal.journey')}</span>
        <span className="cal-key study">{t('cal.free_for_study')}</span>
      </div>

      {draft !== null && (
        <EventForm
          draft={draft}
          locations={locations}
          onChange={setDraft}
          onSave={() => void save(draft)}
          onCancel={() => setDraft(null)}
          onDelete={draft.id === null ? null : () => void remove(draft.id!)}
        />
      )}

      {selected !== null && draft === null && (
        <Detail
          block={selected}
          event={
            selected.kind === 'commitment' && selected.item.origin === 'event'
              ? (range?.events.find((e) => e.id === selected.item.id) ?? null)
              : null
          }
          onEdit={openDraftFor}
          onClose={() => setSelected(null)}
        />
      )}

      <div className="cal" style={{ ['--cal-days' as string]: String(count) }}>
        <div className="cal-head">
          <div className="cal-gutter" />
          {dates.map((date) => {
            const day = range?.days.find((d) => d.date === date);
            const wake = day?.departure?.wakeAt;
            return (
              <div key={date} className={`cal-day-head${date === today ? ' today' : ''}`}>
                <button className="btn ghost sm" style={{ border: 0, padding: 0 }} onClick={() => { setAnchor(date); setView('day'); }}>
                  {dayLabel(date)}
                </button>
                <div className="small muted">
                  {wake ? `up ${clock(new Date(wake))} · ` : ''}
                  {day ? `${Math.round(day.shape.effectiveCapacityMinutes)} min free` : ''}
                </div>
                {allDay(date).map((e) => (
                  <button key={e.id} className={`cal-allday ${e.kind}`} onClick={() => openDraftFor(e)}>
                    {e.kind === 'holiday' ? `Off: ${e.title}` : e.title}
                  </button>
                ))}
              </div>
            );
          })}
        </div>

        <div className="cal-body" style={{ height: (lastHour - firstHour) * HOUR }}>
          <div className="cal-gutter">
            {Array.from({ length: lastHour - firstHour }, (_, i) => (
              <div key={i} className="cal-hour-label" style={{ top: i * HOUR }}>
                {pad(firstHour + i)}:00
              </div>
            ))}
          </div>

          {dates.map((date) => {
            const own = blocks.filter((b) => b.day === date);
            const study = own.filter((b) => b.kind === 'study');
            const solid = lanes(own.filter((b) => b.kind !== 'study'));
            const top = (d: Date): number => ((minutesInto(d) - firstHour * 60) / 60) * HOUR;

            return (
              <div
                key={date}
                className={`cal-col${date === today ? ' today' : ''}`}
                onClick={(e) => {
                  if (e.target !== e.currentTarget) return;
                  const y = e.clientY - e.currentTarget.getBoundingClientRect().top;
                  openDraftAt(date, firstHour * 60 + (y / HOUR) * 60);
                }}
              >
                {Array.from({ length: lastHour - firstHour }, (_, i) => (
                  <div key={i} className="cal-line" style={{ top: i * HOUR }} />
                ))}

                {study.map((b) => (
                  <div
                    key={`s-${b.start.toISOString()}`}
                    className="cal-study"
                    style={{ top: top(b.start), height: Math.max(6, top(b.end) - top(b.start)) }}
                    title={`Free for study: ${clock(b.start)}–${clock(b.end)}`}
                  />
                ))}

                {solid.map(({ item: b, lane, of }) => {
                  const kindClass =
                    b.kind === 'trip'
                      ? 'trip'
                      : b.item.kind === 'exam'
                        ? 'exam'
                        : b.item.kind === 'class'
                          ? 'class'
                          : 'event';
                  const height = Math.max(18, top(b.end) - top(b.start));
                  return (
                    <button
                      key={`${b.kind}-${b.kind === 'commitment' ? b.item.id : b.start.toISOString()}`}
                      className={`cal-block ${kindClass}${b.kind === 'commitment' && b.item.yieldsTo !== null ? ' yields' : ''}`}
                      style={{
                        top: top(b.start),
                        height,
                        left: `calc(${(lane / of) * 100}% + 2px)`,
                        width: `calc(${100 / of}% - 4px)`,
                      }}
                      onClick={() => {
                        setDraft(null);
                        setSelected(b);
                      }}
                    >
                      <span className="cal-block-time">
                        {b.kind === 'trip' ? `leave ${clock(b.start)}` : `${clock(b.start)}–${clock(b.end)}`}
                      </span>
                      {height > 28 && (
                        <span className="cal-block-title">
                          {b.kind === 'trip' ? b.item.title : b.item.title}
                        </span>
                      )}
                      {height > 46 && b.kind === 'commitment' && b.item.locationLabel && (
                        <span className="cal-block-where">{b.item.locationLabel}</span>
                      )}
                    </button>
                  );
                })}

                {date === today && minutesInto(now) >= firstHour * 60 && minutesInto(now) <= lastHour * 60 && (
                  <div className="cal-now" style={{ top: top(now) }} />
                )}
              </div>
            );
          })}
        </div>
      </div>

      <p className="small muted">
        Click empty space to add an event there. Journeys are drawn from the moment you have to
        leave; the pale green behind a day is where study fits. Classes are edited under
        <strong>{' '}{t('cal.timetable_amp_places')}</strong>, exams on <strong>{t('cal.courses')}</strong>.
      </p>
    </Card>
  );
}

// --- one block, explained ------------------------------------------------------------------

function Detail({
  block,
  event,
  onEdit,
  onClose,
}: {
  block: Block;
  event: CalendarEventView | null;
  onEdit: (event: CalendarEventView) => void;
  onClose: () => void;
}) {
  return (
    <div className="banner" style={{ marginBottom: 10 }}>
      <div className="row wrap">
        <strong>{block.kind === 'study' ? 'Free for study' : block.item.title}</strong>
        <span className="mono small">
          {clock(block.start)}–{clock(block.end)}
        </span>
        {block.kind === 'commitment' && block.item.kind === 'exam' && <Pill tone="warn">{t('cal.exam')}</Pill>}
        {block.kind === 'commitment' && !block.item.attendanceRequired && <Pill>{t('cal.attendance_not_required')}</Pill>}
        <div className="spacer" />
        {event !== null && (
          <button className="btn sm" onClick={() => onEdit(event)}>
            {t('cal.edit')}
          </button>
        )}
        <button className="btn sm ghost" onClick={onClose}>
          {t('cal.close')}
        </button>
      </div>
      <div className="small muted" style={{ marginTop: 4 }}>
        {block.kind === 'trip' &&
          `${Math.round(block.item.travel.minutes)} min of travel plus ${Math.round(block.item.travel.marginMinutes)} min of margin — ` +
            `${block.item.travel.freshness === 'estimated' ? 'an estimate, not live data' : block.item.travel.freshness}.`}
        {block.kind === 'commitment' &&
          (block.item.yieldsTo !== null
            ? `Clashes with ${block.item.yieldsTo}, which takes attendance — the day is planned around that one. `
            : '') +
            (block.item.online
              ? 'Online, so no journey. '
              : block.item.locationLabel
                ? `At ${block.item.locationLabel}. `
                : 'No place set, so no journey is planned. ') +
            (block.item.origin === 'meeting'
              ? 'A class — change it under Timetable & places.'
              : block.item.origin === 'assessment'
                ? 'An exam — change its date on Courses.'
                : 'Your event — Edit to move or delete it.')}
        {block.kind === 'study' && `${Math.round(block.item.minutes)} minutes at ${block.item.place}.`}
      </div>
    </div>
  );
}

// --- adding and editing an event ----------------------------------------------------------

interface Draft {
  id: string | null;
  title: string;
  kind: 'personal' | 'holiday';
  date: string;
  start: string;
  end: string;
  allDay: boolean;
  locationId: string;
}

function EventForm({
  draft,
  locations,
  onChange,
  onSave,
  onCancel,
  onDelete,
}: {
  draft: Draft;
  locations: CampusLocation[];
  onChange: (d: Draft) => void;
  onSave: () => void;
  onCancel: () => void;
  onDelete: (() => void) | null;
}) {
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => onChange({ ...draft, [key]: value });
  const timed = !draft.allDay && draft.kind === 'personal';

  return (
    <div className="banner" style={{ marginBottom: 10 }}>
      <div className="row wrap">
        <input
          className="input"
          style={{ flex: 2, minWidth: 180 }}
          autoFocus
          placeholder={draft.kind === 'holiday' ? 'Why — ill, travelling, bayram…' : 'What — dentist, study group…'}
          value={draft.title}
          maxLength={200}
          onChange={(e) => set('title', e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && draft.title.trim().length > 0) onSave();
            if (e.key === 'Escape') onCancel();
          }}
        />
        <select className="input" value={draft.kind} onChange={(e) => set('kind', e.target.value as Draft['kind'])}>
          <option value="personal">{t('cal.event_2')}</option>
          <option value="holiday">{t('cal.day_off')}</option>
        </select>
        <input className="input" type="date" value={draft.date} onChange={(e) => set('date', e.target.value)} />
        {draft.kind === 'personal' && (
          <label className="row small">
            <input type="checkbox" checked={draft.allDay} onChange={(e) => set('allDay', e.target.checked)} />
            {t('cal.all_day')}
          </label>
        )}
        {timed && (
          <>
            <input className="input" type="time" value={draft.start} onChange={(e) => set('start', e.target.value)} />
            <span className="muted">–</span>
            <input className="input" type="time" value={draft.end} onChange={(e) => set('end', e.target.value)} />
          </>
        )}
        {timed && (
          <select className="input" value={draft.locationId} onChange={(e) => set('locationId', e.target.value)}>
            <option value="">{t('cal.no_place')}</option>
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}{l.room ? ` · ${l.room}` : ''}
              </option>
            ))}
          </select>
        )}
      </div>
      <div className="row" style={{ marginTop: 8 }}>
        <span className="small muted">
          {draft.kind === 'holiday'
            ? "A day off takes that day's lectures out of the plan, the way a university holiday does."
            : timed && draft.locationId
              ? 'With a place, the journey to it is planned like any lecture.'
              : 'It takes its time out of the day the planner can use for study.'}
        </span>
        <div className="spacer" />
        {onDelete && (
          <button className="btn sm ghost" onClick={onDelete}>
            {t('cal.delete')}
          </button>
        )}
        <button className="btn sm ghost" onClick={onCancel}>
          {t('cal.cancel')}
        </button>
        <button className="btn sm primary" disabled={draft.title.trim().length === 0} onClick={onSave}>
          {draft.id === null ? 'Add' : 'Save'}
        </button>
      </div>
    </div>
  );
}
