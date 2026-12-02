import { useCallback, useEffect, useState } from 'react';
import {
  api,
  ApiError,
  type DayView,
  type Home,
  type CampusLocation,
  type ClassMeeting,
  type Course,
  type Freshness,
} from '../api.ts';
import { Card, Pill, Empty } from '../ui.tsx';
import { Calendar } from './Calendar.tsx';
import { DaySetup, TimetableFromPicture, coordinatesFrom, weekdayName } from './DaySetup.tsx';
import { t, serverSentences, type Key } from '../i18n.ts';

/**
 * The day: where you have to be, when to leave, and what is left.
 *
 * The screen's job is to make one thing impossible to miss — that a 09:00 lecture is not a
 * 09:00 commitment — and to be honest about how well it knows. Every travel figure is shown
 * next to the label for where it came from, because §13's rule is only real if the student
 * can see it: an estimate that looks like live data has already broken it.
 */
export function Day({ notify }: { notify: (text: string, danger?: boolean) => void }) {
  const [day, setDay] = useState<DayView | null>(null);
  const [home, setHome] = useState<Home | null>(null);
  const [locations, setLocations] = useState<CampusLocation[]>([]);
  const [meetings, setMeetings] = useState<ClassMeeting[]>([]);
  const [courses, setCourses] = useState<Course[]>([]);
  const [editing, setEditing] = useState(false);
  const [fromPicture, setFromPicture] = useState(false);

  /** Open the timetable and places, and bring them into view: they sit below the calendar. */
  const openSettings = () => {
    setEditing(true);
    setTimeout(() => document.getElementById('day-settings')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  };

  const fail = useCallback(
    (e: unknown) => notify(e instanceof ApiError ? e.message : String(e), true),
    [notify],
  );

  const load = useCallback(async () => {
    try {
      const [d, h, l, m, c] = await Promise.all([
        api.day(),
        api.home(),
        api.locations(),
        api.meetings(),
        api.courses(),
      ]);
      setDay(d);
      setHome(h.home);
      setLocations(l);
      setMeetings(m);
      setCourses(c);
    } catch (e) {
      fail(e);
    }
  }, [fail]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!day) return <Empty>{t('day.working_out_today')}</Empty>;

  const shape = day.shape;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('day.day')}</h1>
          <div className="page-sub">{serverSentences(day.note)}</div>
        </div>
        <div className="row wrap" style={{ gap: 6 }}>
          {meetings.length > 0 && (
            <button className="btn sm ghost" onClick={() => setFromPicture((v) => !v)}>
              {t('day.setup.fromPicture')}
            </button>
          )}
          <button className="btn sm" onClick={() => (editing ? setEditing(false) : openSettings())}>
            {editing ? t('day.done') : t('day.timetable_places')}
          </button>
        </div>
      </div>

      <DaySetup
        home={home}
        locations={locations}
        meetings={meetings}
        onPicture={() => setFromPicture(true)}
        onManual={openSettings}
      />

      {(fromPicture || meetings.length === 0) && (
        <TimetableFromPicture
          courses={courses}
          notify={notify}
          onAdded={() => void load()}
          {...(meetings.length > 0 ? { onClose: () => setFromPicture(false) } : {})}
        />
      )}

      {shape.conflicts.map((c) => (
        <div key={`${c.firstId}-${c.secondId}`} className="banner danger">
          {t('day.nothing_has_been_moved_for', { detail: c.detail })}</div>
      ))}

      {day.departure && <Leaving departure={day.departure} onSet={() => void syncAlarm(fail, notify, load)} />}

      <div className="grid cols-4">
        <Figure value={shape.effectiveCapacityMinutes} label={t('day.fig.planned')} />
        <Figure value={shape.committedMinutes} label={t('day.fig.classes')} />
        <Figure value={shape.travelMinutes} label={t('day.fig.travel')} freshness={shape.worstFreshness} />
        <Figure value={shape.awayMinutes} label={t('day.fig.away')} />
      </div>

      <Card title={t('day.where_the_day_went')}>
        <p className="small muted" style={{ marginTop: 0 }}>{serverSentences(shape.rationale.summary)}</p>
        {shape.reviewableMinutes > 0 && (
          <p className="small muted">
            {t('day.min_of_the_commute_are', { reviewableMinutes: Math.round(shape.reviewableMinutes) })}</p>
        )}
      </Card>

      <Calendar notify={notify} locations={locations} onChanged={() => void load()} />

      {shape.studyWindows.length > 0 && (
        <Card title={t('day.where_the_study_fits')}>
          <p className="small muted" style={{ marginTop: 0 }}>
            {t('day.gaps_shorter_than_25_minutes')}
          </p>
          <div className="list">
            {shape.studyWindows.map((w) => (
              <div key={w.startsAt} className="list-row">
                <div>
                  {clock(w.startsAt)}–{clock(w.endsAt)}
                </div>
                <div className="spacer" />
                <span className="mono small">{t('day.min', { minutes: Math.round(w.minutes) })}</span>
                <Pill tone={w.place === 'campus' ? undefined : 'ok'}>{w.place === 'campus' ? t('day.place.campus') : t('day.place.home')}</Pill>
              </div>
            ))}
          </div>
        </Card>
      )}

      {editing && (
        <div id="day-settings">
        <Settings
          home={home}
          locations={locations}
          meetings={meetings}
          courses={courses}
          notify={notify}
          fail={fail}
          reload={load}
        />
        </div>
      )}
    </>
  );
}

async function syncAlarm(
  fail: (e: unknown) => void,
  notify: (text: string, danger?: boolean) => void,
  reload: () => Promise<void>,
): Promise<void> {
  try {
    const alarms = await api.syncAlarms();
    notify(alarms.length === 0 ? t('day.nothingToAlarm') : t('day.alarmSetFor', { time: clock(alarms[0]!.wakeAt) }));
    await reload();
  } catch (e) {
    fail(e);
  }
}

const STATUS_TONE: Record<string, 'ok' | 'warn' | 'danger' | undefined> = {
  ok: undefined,
  prep_squeezed: 'warn',
  leave_now: 'warn',
  late: 'danger',
};

const STATUS_WORD: Record<string, Key> = {
  ok: 'day.status.ok',
  prep_squeezed: 'day.status.prep_squeezed',
  leave_now: 'day.status.leave_now',
  late: 'day.status.late',
};

function Leaving({ departure, onSet }: { departure: NonNullable<DayView['departure']>; onSet: () => void }) {
  return (
    <Card
      title={t('day.getting_there')}
      action={
        <button className="btn sm" onClick={onSet}>
          {t('day.set_the_alarm')}
        </button>
      }
    >
      <div className="row wrap" style={{ gap: 24, marginBottom: 10 }}>
        <Moment value={departure.wakeAt} label={t('day.moment.wake')} />
        <Moment value={departure.departAt} label={t('day.moment.leave')} />
        <Moment value={departure.arriveBy} label={t('day.moment.arrive')} />
        <div>
          <div className="stat" style={{ fontSize: 22 }}>{Math.round(departure.totalMinutes)}</div>
          <div className="stat-sub">{t('day.min_before_it_starts')}</div>
        </div>
      </div>
      <div className="row wrap" style={{ gap: 8, marginBottom: 8 }}>
        <Pill tone={STATUS_TONE[departure.status]}>{STATUS_WORD[departure.status] !== undefined ? t(STATUS_WORD[departure.status]!) : departure.status}</Pill>
        <FreshnessPill freshness={departure.freshness} />
      </div>
      <p className="small muted" style={{ margin: 0 }}>{serverSentences(departure.rationale.summary)}</p>
    </Card>
  );
}

const Moment = ({ value, label }: { value: string; label: string }) => (
  <div>
    <div className="stat" style={{ fontSize: 22 }}>{clock(value)}</div>
    <div className="stat-sub">{label}</div>
  </div>
);

const FRESHNESS_WORD: Record<Freshness, Key> = {
  live: 'day.fresh.live',
  scheduled: 'day.fresh.scheduled',
  estimated: 'day.fresh.estimated',
  unknown: 'day.fresh.unknown',
};

/** The label is never dropped: an estimate that looks like live data has already lied (§13). */
const FreshnessPill = ({ freshness }: { freshness: Freshness }) => (
  <Pill tone={freshness === 'live' ? 'ok' : freshness === 'unknown' ? 'danger' : 'warn'}>
    {t(FRESHNESS_WORD[freshness])}
  </Pill>
);

function Figure({ value, label, freshness }: { value: number; label: string; freshness?: Freshness }) {
  return (
    <div className="card">
      <div className="stat">{Math.round(value)}</div>
      <div className="stat-sub">{label}</div>
      {freshness && value > 0 && (
        <div style={{ marginTop: 8 }}>
          <FreshnessPill freshness={freshness} />
        </div>
      )}
    </div>
  );
}

// --- setting it up -----------------------------------------------------------

const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

const KIND_WORD: Record<string, Key> = { lecture: 'day.lecture', lab: 'day.practice_lab', tutorial: 'day.tutorial' };

/** A field that takes a pasted Google Maps link (or "lat, lon") and fills the two numbers. */
function PasteCoordinates({ onFound }: { onFound: (lat: string, lon: string) => void }) {
  const [text, setText] = useState('');
  const found = text.trim() === '' ? null : coordinatesFrom(text);
  return (
    <label className="field" style={{ gridColumn: '1 / -1' }}>
      {t('day.paste_map')}
      <input
        value={text}
        placeholder={t('day.paste_map_hint')}
        onChange={(e) => {
          setText(e.target.value);
          const c = coordinatesFrom(e.target.value);
          if (c) onFound(String(c.lat), String(c.lon));
        }}
      />
      {text.trim() !== '' && (
        <span className="small" style={{ color: found ? 'var(--ok)' : 'var(--warn)' }}>
          {found ? t('day.paste_map_ok', { lat: found.lat.toFixed(5), lon: found.lon.toFixed(5) }) : t('day.paste_map_no')}
        </span>
      )}
    </label>
  );
}

function Settings({
  home,
  locations,
  meetings,
  courses,
  notify,
  fail,
  reload,
}: {
  home: Home | null;
  locations: CampusLocation[];
  meetings: ClassMeeting[];
  courses: Course[];
  notify: (text: string, danger?: boolean) => void;
  fail: (e: unknown) => void;
  reload: () => Promise<void>;
}) {
  const [label, setLabel] = useState(home?.label ?? t('day.home_default'));
  const [lat, setLat] = useState(home?.latitude?.toString() ?? '');
  const [lon, setLon] = useState(home?.longitude?.toString() ?? '');
  const [mode, setMode] = useState<Home['mode']>(home?.mode ?? 'walk');

  const [placeName, setPlaceName] = useState('');
  const [placeLat, setPlaceLat] = useState('');
  const [placeLon, setPlaceLon] = useState('');

  const [courseId, setCourseId] = useState(courses[0]?.id ?? '');
  const [weekday, setWeekday] = useState(1);
  const [from, setFrom] = useState('09:00');
  const [to, setTo] = useState('11:00');
  const [locationId, setLocationId] = useState('');
  const [meetingKind, setMeetingKind] = useState<'lecture' | 'lab' | 'tutorial'>('lecture');
  const [online, setOnline] = useState(false);

  const saveHome = async () => {
    try {
      await api.setHome({
        label,
        address: null,
        latitude: lat.trim() === '' ? null : Number(lat),
        longitude: lon.trim() === '' ? null : Number(lon),
        mode,
      });
      notify(t('day.home_saved'));
      await reload();
    } catch (e) {
      fail(e);
    }
  };

  const addPlace = async () => {
    try {
      await api.addLocation({
        institutionId: null,
        name: placeName,
        latitude: placeLat.trim() === '' ? null : Number(placeLat),
        longitude: placeLon.trim() === '' ? null : Number(placeLon),
      });
      setPlaceName('');
      setPlaceLat('');
      setPlaceLon('');
      await reload();
    } catch (e) {
      fail(e);
    }
  };

  const addMeeting = async () => {
    try {
      await api.addMeeting(courseId, {
        kind: meetingKind,
        weekday,
        startMinute: minuteOf(from),
        endMinute: minuteOf(to),
        locationId: online || locationId === '' ? null : locationId,
        startsOn: null,
        endsOn: null,
        online,
      });
      await reload();
    } catch (e) {
      fail(e);
    }
  };

  return (
    <>
      <Card title={t('day.home')}>
        <p className="small muted" style={{ marginTop: 0 }}>
          {t('day.coordinates_stay_on_this_machine')}
        </p>
        <div className="grid cols-4">
          <PasteCoordinates onFound={(a, b) => { setLat(a); setLon(b); }} />
          <label className="field">
            {t('day.name')}
            <input value={label} onChange={(e) => setLabel(e.target.value)} />
          </label>
          <label className="field">
            {t('day.latitude')}
            <input value={lat} onChange={(e) => setLat(e.target.value)} placeholder="41.0082" />
          </label>
          <label className="field">
            {t('day.longitude')}
            <input value={lon} onChange={(e) => setLon(e.target.value)} placeholder="28.9784" />
          </label>
          <label className="field">
            {t('day.usually_by')}
            <select value={mode} onChange={(e) => setMode(e.target.value as Home['mode'])}>
              <option value="walk">{t('day.walking')}</option>
              <option value="cycle">{t('day.cycling')}</option>
              <option value="transit">{t('day.public_transport')}</option>
              <option value="drive">{t('day.driving')}</option>
              <option value="rideshare">{t('day.taxi_or_lift')}</option>
            </select>
          </label>
        </div>
        <button className="btn primary sm" style={{ marginTop: 12 }} onClick={() => void saveHome()}>
          {t('day.save_home')}
        </button>
      </Card>

      <Card title={t('day.places')}>
        <div className="grid cols-4">
          <PasteCoordinates onFound={(a, b) => { setPlaceLat(a); setPlaceLon(b); }} />
          <label className="field">
            {t('day.name')}
            <input value={placeName} onChange={(e) => setPlaceName(e.target.value)} placeholder={t('day.main_campus')} />
          </label>
          <label className="field">
            {t('day.latitude')}
            <input value={placeLat} onChange={(e) => setPlaceLat(e.target.value)} />
          </label>
          <label className="field">
            {t('day.longitude')}
            <input value={placeLon} onChange={(e) => setPlaceLon(e.target.value)} />
          </label>
          <div style={{ alignSelf: 'end' }}>
            <button className="btn sm" disabled={placeName.trim() === ''} onClick={() => void addPlace()}>
              {t('day.add_place')}
            </button>
          </div>
        </div>

        {locations.length > 0 && (
          <div className="list" style={{ marginTop: 12 }}>
            {locations.map((l) => (
              <div key={l.id} className="list-row">
                <div>{l.name}</div>
                <div className="spacer" />
                {l.latitude === null && <Pill tone="warn">{t('day.no_coordinates')}</Pill>}
                <button
                  className="btn ghost sm"
                  onClick={() => void api.deleteLocation(l.id).then(reload).catch(fail)}
                >
                  {t('day.remove')}
                </button>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card title={t('day.timetable')}>
        <div className="grid cols-4">
          <label className="field">
            {t('day.course')}
            <select value={courseId} onChange={(e) => setCourseId(e.target.value)}>
              {courses.map((c) => (
                <option key={c.id} value={c.id}>{c.title}</option>
              ))}
            </select>
          </label>
          <label className="field">
            {t('day.day')}
            <select value={weekday} onChange={(e) => setWeekday(Number(e.target.value))}>
              {WEEKDAY_ORDER.map((i) => (
                <option key={i} value={i}>{weekdayName(i)}</option>
              ))}
            </select>
          </label>
          <label className="field">
            {t('day.from')}
            <input type="time" value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="field">
            {t('day.to')}
            <input type="time" value={to} onChange={(e) => setTo(e.target.value)} />
          </label>
          <label className="field">
            {t('day.kind')}
            <select value={meetingKind} onChange={(e) => setMeetingKind(e.target.value as typeof meetingKind)}>
              <option value="lecture">{t('day.lecture')}</option>
              <option value="lab">{t('day.practice_lab')}</option>
              <option value="tutorial">{t('day.tutorial')}</option>
            </select>
          </label>
          <label className="field">
            <span>
              <input type="checkbox" checked={online} onChange={(e) => setOnline(e.target.checked)} />{' '}{t('day.online')}
            </span>
            <span className="small muted">{t('day.no_room_no_journey')}</span>
          </label>
          <label className="field">
            {t('day.where')}
            <select value={locationId} disabled={online} onChange={(e) => setLocationId(e.target.value)}>
              <option value="">{t('day.not_set')}</option>
              {locations.map((l) => (
                <option key={l.id} value={l.id}>{l.name}</option>
              ))}
            </select>
          </label>
          <div style={{ alignSelf: 'end' }}>
            <button
              className="btn sm"
              disabled={courseId === '' || minuteOf(to) <= minuteOf(from)}
              onClick={() => void addMeeting()}
            >
              {t('day.add_class')}
            </button>
          </div>
        </div>

        {meetings.length === 0 ? (
          <Empty>{t('day.no_classes_yet')}</Empty>
        ) : (
          <div className="list" style={{ marginTop: 12 }}>
            {meetings.map((m) => (
              <div key={m.id} className="list-row">
                <div style={{ minWidth: 0 }}>
                  <div>
                    {courses.find((c) => c.id === m.courseId)?.title ?? t('day.course_2')}
                    {courses.find((c) => c.id === m.courseId)?.attendanceRequired === false && (
                      <span className="small muted">{' '}{t('day.attendance_not_required')}</span>
                    )}
                  </div>
                  <div className="small" style={{ color: 'var(--dim)' }}>
                    {weekdayName(m.weekday)} {hhmm(m.startMinute)}–{hhmm(m.endMinute)} · {KIND_WORD[m.kind] ? t(KIND_WORD[m.kind]!) : m.kind}
                    {m.online
                      ? t('day.online_2')
                      : m.locationId
                        ? ` · ${locations.find((l) => l.id === m.locationId)?.name ?? t('day.unknown_place')}`
                        : t('day.no_location')}
                  </div>
                </div>
                <div className="spacer" />
                <button
                  className="btn ghost sm"
                  onClick={() => void api.deleteMeeting(m.id).then(reload).catch(fail)}
                >
                  {t('day.remove')}
                </button>
              </div>
            ))}
          </div>
        )}
      </Card>
    </>
  );
}

// --- formatting --------------------------------------------------------------

/**
 * Times in the student's own zone — that is where they will be standing — but named in the
 * interface's language rather than the machine's.
 *
 * `undefined` as the locale takes whichever one the OS is set to, which quietly produced a
 * Turkish week inside an English screen. Twenty-four hours because that is how every timetable
 * a student will compare this against is written.
 */
const UI_LOCALE = 'en-GB';

const clock = (iso: string): string =>
  new Date(iso).toLocaleTimeString(UI_LOCALE, { hour: '2-digit', minute: '2-digit', hour12: false });


const hhmm = (minute: number): string =>
  `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

const minuteOf = (value: string): number => {
  const [h, m] = value.split(':');
  return Number(h ?? 0) * 60 + Number(m ?? 0);
};
