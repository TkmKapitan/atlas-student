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
  type Course,
  type DayView,
  type EventColour,
  EVENT_COLOURS,
} from '../api.ts';
import { Card, Pill } from '../ui.tsx';
import { t, dateLocale, type Key } from '../i18n.ts';
import { downloadIcs } from '../ics.ts';

/** Clock times stay 24-hour whatever the language; day and month names follow the screen's language. */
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
  new Date(`${date}T12:00:00`).toLocaleDateString(dateLocale(), { weekday: 'short', day: 'numeric', month: 'short' });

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

const TRIP_FRESH: Record<string, Key> = {
  estimated: 'cal.fresh.estimated',
  live: 'cal.fresh.live',
  scheduled: 'cal.fresh.scheduled',
  unknown: 'cal.fresh.unknown',
};

export function Calendar({
  notify,
  locations,
  onChanged,
}: {
  notify: (text: string, danger?: boolean) => void;
  locations: CampusLocation[];
  onChanged: () => void;
}) {
  // A narrow window shows one day: seven columns there are seven slivers of single words.
  const [view, setView] = useState<View>(() => (window.innerWidth < 700 ? 'day' : 'week'));
  const [anchor, setAnchor] = useState<string>(() => localDate(new Date()));
  // The courses an exam typed into the calendar can belong to.
  const [courses, setCourses] = useState<Course[]>([]);
  useEffect(() => {
    void api.courses().then(setCourses).catch(() => undefined);
  }, []);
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
      place: '',
      description: '',
      remind: null,
      colour: null,
      courseId: '',
      examKind: 'midterm',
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
      place: locations.find((l) => l.id === event.locationId)?.name ?? '',
      description: event.description ?? '',
      remind: null,
      colour: event.colour ?? null,
      courseId: event.courseId ?? '',
      examKind: 'midterm',
    });
    // Its reminder, if it has one, fills in a moment later.
    void api
      .reminders()
      .then(({ reminders }) => {
        const own = reminders.find((r) => r.entityKind === 'calendar_event' && r.entityId === event.id && r.enabled);
        if (own) setDraft((d) => (d !== null && d.id === event.id ? { ...d, remind: own.offsetMinutes } : d));
      })
      .catch(() => undefined);
  };

  /** The place typed in: one already on file by its name, or a new one made from it. */
  const placeFor = async (name: string): Promise<string | null> => {
    const wanted = name.trim().slice(0, 200);
    if (wanted === '') return null;
    const known = (await api.locations()).find((l) => l.name.trim().toLocaleLowerCase() === wanted.toLocaleLowerCase());
    if (known) return known.id;
    return (await api.addLocation({ name: wanted, latitude: null, longitude: null })).id;
  };

  /** One reminder per event, at most: the one chosen in the form, or none. */
  const syncReminder = async (eventId: string, offset: number | null) => {
    const { reminders } = await api.reminders();
    const own = reminders.filter((r) => r.entityKind === 'calendar_event' && r.entityId === eventId);
    for (const r of own) if (r.offsetMinutes !== offset) await api.deleteReminder(r.id);
    if (offset !== null && !own.some((r) => r.offsetMinutes === offset)) {
      await api.saveReminder({ entityKind: 'calendar_event', entityId: eventId, offsetMinutes: offset });
    }
  };

  const save = async (d: Draft) => {
    const startsAt = new Date(`${d.date}T${d.allDay ? '00:00' : d.start}`);
    const endsAt = d.allDay ? null : new Date(`${d.date}T${d.end}`);
    if (endsAt !== null && endsAt <= startsAt) {
      // An end earlier than the start on the same date is almost always "until after midnight".
      endsAt.setDate(endsAt.getDate() + 1);
    }
    if (d.kind === 'exam') {
      // An exam is filed on its course, where the planner, the countdown and Possible exam read
      // exams from — not kept as an event they would never see. An event turned into an exam
      // leaves the calendar as an event, so it is not counted twice.
      if (!d.courseId) {
        notify(t('cal.form.examCourseNeeded'), true);
        return;
      }
      try {
        const minutes = endsAt === null ? null : Math.round((endsAt.getTime() - startsAt.getTime()) / 60_000);
        await api.addAssessment(d.courseId, {
          title: d.title.trim(),
          kind: d.examKind,
          weightPct: null,
          scheduledAt: startsAt.toISOString(),
          durationMin: minutes !== null && minutes >= 1 && minutes <= 600 ? minutes : null,
        });
        if (d.id !== null) {
          await api.deleteEvent(d.id);
          await syncReminder(d.id, null).catch(() => undefined);
        }
        notify(t('cal.examFiled'));
        setDraft(null);
        await load();
        onChanged();
      } catch (e) {
        fail(e);
      }
      return;
    }
    try {
      const body: CalendarEventInput = {
        title: d.title.trim(),
        kind: d.kind,
        startsAt: startsAt.toISOString(),
        endsAt: endsAt === null ? null : endsAt.toISOString(),
        allDay: d.allDay || d.kind === 'holiday',
        locationId: d.kind === 'holiday' ? null : await placeFor(d.place),
        courseId: null,
        description: d.description.trim() === '' ? null : d.description.trim().slice(0, 2000),
        colour: d.kind === 'personal' ? d.colour : null,
      };
      const saved = d.id === null ? await api.createEvent(body) : await api.updateEvent(d.id, body);
      // A day off or an all-day event has no start to be reminded of.
      await syncReminder(saved.id, d.kind === 'personal' && !d.allDay ? d.remind : null).catch(() => undefined);
      notify(
        d.kind === 'holiday'
          ? t('cal.markedOff', { date: d.date })
          : d.id === null
            ? t('cal.addedPlanned')
            : t('cal.movedPlanned'),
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
      await syncReminder(id, null).catch(() => undefined);
      notify(t('cal.removed_from_the_calendar'));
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
      : new Date(`${from}T12:00:00`).toLocaleDateString(dateLocale(), {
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
          courses={courses}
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
                  {wake ? `${t('cal.up', { time: clock(new Date(wake)) })} · ` : ''}
                  {day ? (
                    <span title={t('cal.studyCap', { n: Math.round(day.shape.effectiveCapacityMinutes) })}>
                      {freeLabel(day.shape.availableMinutes)}
                    </span>
                  ) : ''}
                </div>
                {allDay(date).map((e) => (
                  <button key={e.id} className={`cal-allday ${e.kind}`} onClick={() => openDraftFor(e)}>
                    {e.kind === 'holiday' ? t('cal.off', { title: e.title }) : e.title}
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
                    title={t('cal.freeForStudyRange', { start: clock(b.start), end: clock(b.end) })}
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
                      data-colour={b.kind === 'commitment' && b.item.origin === 'event' && b.item.colour ? b.item.colour : undefined}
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
                        {b.kind === 'trip' ? t('cal.leaveAt', { time: clock(b.start) }) : `${clock(b.start)}–${clock(b.end)}`}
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
        {t('cal.howTo1')}
        <strong>{' '}{t('cal.timetable_amp_places')}</strong>{t('cal.howTo2')}<strong>{t('cal.courses')}</strong>.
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
        <strong>{block.kind === 'study' ? t('cal.free_for_study_2') : block.item.title}</strong>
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
          t('cal.tripLine', { travel: Math.round(block.item.travel.minutes), margin: Math.round(block.item.travel.marginMinutes), freshness: t(TRIP_FRESH[block.item.travel.freshness] ?? 'cal.fresh.unknown') })}
        {block.kind === 'commitment' &&
          (block.item.yieldsTo !== null
            ? t('cal.clashesWith', { name: block.item.yieldsTo })
            : '') +
            (block.item.online
              ? t('cal.online')
              : block.item.locationLabel
                ? t('cal.atPlace', { place: block.item.locationLabel })
                : t('cal.noPlace')) +
            (block.item.origin === 'meeting'
              ? t('cal.aClass')
              : block.item.origin === 'assessment'
                ? t('cal.examChangeDate')
                : t('cal.yourEventEdit'))}
        {block.kind === 'study' && t('cal.studyAt', { n: Math.round(block.item.minutes), place: block.item.place === 'campus' ? t('day.place.campus') : t('day.place.home') })}
      </div>
    </div>
  );
}

/**
 * The time actually free that day, between the classes and the events and the journeys — not the
 * planner's ceiling on study, which is the same 180 every day and read as a counter stuck.
 */
const freeLabel = (minutes: number): string => {
  const n = Math.max(0, Math.round(minutes));
  if (n < 60) return t('cal.minFree', { n });
  return n % 60 === 0 ? t('cal.hOnlyFree', { h: n / 60 }) : t('cal.hFree', { h: Math.floor(n / 60), m: n % 60 });
};

// --- adding and editing an event ----------------------------------------------------------

interface Draft {
  id: string | null;
  title: string;
  /** An event, a day off, or an exam — which is filed on its course rather than kept as an event. */
  kind: 'personal' | 'holiday' | 'exam';
  date: string;
  start: string;
  end: string;
  allDay: boolean;
  /** Typed like any calendar's location: a place on file by its name, or a new one. */
  place: string;
  description: string;
  /** Minutes before the start; null for none. */
  remind: number | null;
  /** The event's colour; null is the default look. */
  colour: EventColour | null;
  /** For an exam: the course it belongs to, and what sort of paper it is. */
  courseId: string;
  examKind: ExamKind;
}

const EXAM_KINDS = ['midterm', 'final', 'quiz', 'makeup'] as const;
type ExamKind = (typeof EXAM_KINDS)[number];

const REMIND_CHOICES: readonly (number | null)[] = [null, 10, 30, 60, 120, 1440];

const remindLabel = (m: number | null): string =>
  m === null
    ? t('cal.form.noReminder')
    : m === 1440
      ? t('cal.form.dayBefore')
      : m >= 60
        ? t('cal.form.hoursBefore', { n: m / 60 })
        : t('cal.form.minutesBefore', { n: m });

/**
 * Adding an event the way every calendar people already use does it: a title, the time, where, a
 * reminder, a note — in a window over the week, closed with Escape. What is different is the line
 * under the place: a place with coordinates moves the journey, and the form says so.
 */
function EventForm({
  draft,
  locations,
  courses,
  onChange,
  onSave,
  onCancel,
  onDelete,
}: {
  draft: Draft;
  locations: CampusLocation[];
  courses: Course[];
  onChange: (d: Draft) => void;
  onSave: () => void;
  onCancel: () => void;
  onDelete: (() => void) | null;
}) {
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => onChange({ ...draft, [key]: value });
  const holiday = draft.kind === 'holiday';
  const exam = draft.kind === 'exam';
  const personal = draft.kind === 'personal';
  const timed = (!draft.allDay && personal) || exam;
  const known = locations.find((l) => l.name.trim().toLocaleLowerCase() === draft.place.trim().toLocaleLowerCase());
  const placeNote =
    draft.place.trim() === ''
      ? null
      : known === undefined
        ? t('cal.form.placeNew')
        : known.latitude === null
          ? t('cal.form.placeNoCoords')
          : t('cal.form.placeTravel');
  const canSave = draft.title.trim().length > 0 && (!exam || draft.courseId !== '');

  return (
    <div
      className="card-editor-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onCancel();
      }}
    >
      <div className="event-dialog" role="dialog" aria-modal="true" aria-label={draft.id === null ? t('cal.form.new') : t('cal.form.edit')}>
        <input
          className="event-title"
          autoFocus
          placeholder={holiday ? t('cal.why_ill_travelling_bayram') : exam ? t('cal.form.examTitle') : t('cal.form.title')}
          value={draft.title}
          maxLength={200}
          onChange={(e) => set('title', e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && canSave) onSave();
          }}
        />

        <div className="event-kinds" role="tablist">
          <button role="tab" aria-selected={personal} className={`btn sm${personal ? ' primary' : ' ghost'}`} onClick={() => set('kind', 'personal')}>
            {t('cal.event_2')}
          </button>
          <button role="tab" aria-selected={exam} className={`btn sm${exam ? ' primary' : ' ghost'}`} onClick={() => set('kind', 'exam')}>
            {t('cal.form.exam')}
          </button>
          <button role="tab" aria-selected={holiday} className={`btn sm${holiday ? ' primary' : ' ghost'}`} onClick={() => set('kind', 'holiday')}>
            {t('cal.day_off')}
          </button>
        </div>

        {exam && (
          <div className="event-line">
            <span className="event-icon" aria-hidden>🎓</span>
            <div className="row wrap" style={{ gap: 8, flex: 1, minWidth: 0 }}>
              <select
                className="input"
                aria-label={t('cal.form.examCourse')}
                value={draft.courseId}
                onChange={(e) => set('courseId', e.target.value)}
                style={{ flex: '1 1 200px', minWidth: 0 }}
              >
                <option value="">{t('cal.form.examCourse')}</option>
                {courses.map((c) => (
                  <option key={c.id} value={c.id}>{c.code ? `${c.code} · ${c.title}` : c.title}</option>
                ))}
              </select>
              <select
                className="input"
                aria-label={t('cal.form.examKind')}
                value={draft.examKind}
                onChange={(e) => set('examKind', e.target.value as ExamKind)}
              >
                {EXAM_KINDS.map((k) => (
                  <option key={k} value={k}>{t(`cal.examKind.${k}` as Key)}</option>
                ))}
              </select>
            </div>
          </div>
        )}

        <div className="event-line">
          <span className="event-icon" aria-hidden>🕒</span>
          <div className="row wrap" style={{ gap: 8 }}>
            <input className="input" type="date" value={draft.date} onChange={(e) => set('date', e.target.value)} />
            {timed && (
              <>
                <input className="input" type="time" value={draft.start} onChange={(e) => set('start', e.target.value)} />
                <span className="muted">–</span>
                <input className="input" type="time" value={draft.end} onChange={(e) => set('end', e.target.value)} />
              </>
            )}
            {personal && (
              <label className="row small" style={{ gap: 6 }}>
                <input type="checkbox" checked={draft.allDay} onChange={(e) => set('allDay', e.target.checked)} />
                {t('cal.all_day')}
              </label>
            )}
          </div>
        </div>

        {personal && (
          <div className="event-line">
            <span className="event-icon" aria-hidden>🎨</span>
            <div className="event-colours" role="radiogroup" aria-label={t('cal.form.colour')}>
              <button
                type="button"
                role="radio"
                aria-checked={draft.colour === null}
                aria-label={t('cal.colour.default')}
                title={t('cal.colour.default')}
                className="event-swatch"
                data-colour="default"
                onClick={() => set('colour', null)}
              />
              {EVENT_COLOURS.map((c) => (
                <button
                  key={c}
                  type="button"
                  role="radio"
                  aria-checked={draft.colour === c}
                  aria-label={t(`cal.colour.${c}` as Key)}
                  title={t(`cal.colour.${c}` as Key)}
                  className="event-swatch"
                  data-colour={c}
                  onClick={() => set('colour', c)}
                />
              ))}
            </div>
          </div>
        )}

        {personal && (
          <div className="event-line">
            <span className="event-icon" aria-hidden>📍</span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <input
                className="input"
                style={{ width: '100%' }}
                list="atlas-places"
                placeholder={t('cal.form.place')}
                value={draft.place}
                maxLength={200}
                onChange={(e) => set('place', e.target.value)}
              />
              <datalist id="atlas-places">
                {locations.map((l) => (
                  <option key={l.id} value={l.name}>{l.room ?? ''}</option>
                ))}
              </datalist>
              {placeNote && <div className="small muted" style={{ marginTop: 4 }}>{placeNote}</div>}
            </div>
          </div>
        )}

        {timed && personal && (
          <div className="event-line">
            <span className="event-icon" aria-hidden>🔔</span>
            <select
              className="input"
              value={draft.remind === null ? '' : String(draft.remind)}
              onChange={(e) => set('remind', e.target.value === '' ? null : Number(e.target.value))}
            >
              {REMIND_CHOICES.map((m) => (
                <option key={m ?? 'none'} value={m === null ? '' : String(m)}>{remindLabel(m)}</option>
              ))}
            </select>
          </div>
        )}

        {personal && (
          <div className="event-line">
            <span className="event-icon" aria-hidden>☰</span>
            <textarea
              className="input"
              style={{ flex: 1, minHeight: 64, resize: 'vertical' }}
              placeholder={t('cal.form.description')}
              value={draft.description}
              maxLength={2000}
              onChange={(e) => set('description', e.target.value)}
            />
          </div>
        )}

        <p className="small muted" style={{ margin: '4px 0 0' }}>
          {holiday ? t('cal.a_day_off_takes_that') : exam ? t('cal.form.examNote') : t('cal.it_takes_its_time_out')}
        </p>

        <div className="row" style={{ marginTop: 12, gap: 8 }}>
          {onDelete && (
            <button className="btn sm ghost" onClick={onDelete}>
              {t('cal.delete')}
            </button>
          )}
          {canSave && !exam && (
            <button className="btn sm ghost" title={t('cal.form.icsTitle')} onClick={() => downloadIcs({ ...draft, allDay: draft.allDay || holiday })}>
              📅 {t('cal.form.ics')}
            </button>
          )}
          <div className="spacer" />
          <button className="btn sm ghost" onClick={onCancel}>
            {t('cal.cancel')}
          </button>
          <button className="btn sm primary" disabled={!canSave} onClick={onSave}>
            {draft.id === null ? t('cal.add') : t('cal.save')}
          </button>
        </div>
      </div>
    </div>
  );
}
