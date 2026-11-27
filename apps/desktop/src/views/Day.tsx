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

  if (!day) return <Empty>Working out today…</Empty>;

  const shape = day.shape;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Day</h1>
          <div className="page-sub">{day.note}</div>
        </div>
        <button className="btn sm" onClick={() => setEditing((v) => !v)}>
          {editing ? 'Done' : 'Timetable & places'}
        </button>
      </div>

      {shape.conflicts.map((c) => (
        <div key={`${c.firstId}-${c.secondId}`} className="banner danger">
          {c.detail} Nothing has been moved for you — the system does not know which of these
          matters more.
        </div>
      ))}

      {day.departure && <Leaving departure={day.departure} onSet={() => void syncAlarm(fail, notify, load)} />}

      <div className="grid cols-4">
        <Figure value={shape.effectiveCapacityMinutes} label="min planned today" />
        <Figure value={shape.committedMinutes} label="min of classes" />
        <Figure value={shape.travelMinutes} label="min of travel" freshness={shape.worstFreshness} />
        <Figure value={shape.awayMinutes} label="min out of the house" />
      </div>

      <Card title="Where the day went">
        <p className="small muted" style={{ marginTop: 0 }}>{shape.rationale.summary}</p>
        {shape.reviewableMinutes > 0 && (
          <p className="small muted">
            {Math.round(shape.reviewableMinutes)} min of the commute are hands-free, so they can
            hold a review — they are not counted towards the day, because a bus is a poor desk.
          </p>
        )}
      </Card>

      <Calendar notify={notify} locations={locations} onChanged={() => void load()} />

      {shape.studyWindows.length > 0 && (
        <Card title="Where the study fits">
          <p className="small muted" style={{ marginTop: 0 }}>
            Gaps shorter than 25 minutes are not listed. Eleven minutes between lectures is a
            walk to the next room.
          </p>
          <div className="list">
            {shape.studyWindows.map((w) => (
              <div key={w.startsAt} className="list-row">
                <div>
                  {clock(w.startsAt)}–{clock(w.endsAt)}
                </div>
                <div className="spacer" />
                <span className="mono small">{Math.round(w.minutes)} min</span>
                <Pill tone={w.place === 'campus' ? undefined : 'ok'}>{w.place}</Pill>
              </div>
            ))}
          </div>
        </Card>
      )}

      {editing && (
        <Settings
          home={home}
          locations={locations}
          meetings={meetings}
          courses={courses}
          notify={notify}
          fail={fail}
          reload={load}
        />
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
    notify(alarms.length === 0 ? 'Nothing to set an alarm for today.' : `Alarm set for ${clock(alarms[0]!.wakeAt)}.`);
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

const STATUS_WORD: Record<string, string> = {
  ok: 'on time',
  prep_squeezed: 'getting ready time is short',
  leave_now: 'leave now',
  late: 'late',
};

function Leaving({ departure, onSet }: { departure: NonNullable<DayView['departure']>; onSet: () => void }) {
  return (
    <Card
      title="Getting there"
      action={
        <button className="btn sm" onClick={onSet}>
          Set the alarm
        </button>
      }
    >
      <div className="row wrap" style={{ gap: 24, marginBottom: 10 }}>
        <Moment value={departure.wakeAt} label="get up" />
        <Moment value={departure.departAt} label="leave" />
        <Moment value={departure.arriveBy} label="be there" />
        <div>
          <div className="stat" style={{ fontSize: 22 }}>{Math.round(departure.totalMinutes)}</div>
          <div className="stat-sub">min before it starts</div>
        </div>
      </div>
      <div className="row wrap" style={{ gap: 8, marginBottom: 8 }}>
        <Pill tone={STATUS_TONE[departure.status]}>{STATUS_WORD[departure.status] ?? departure.status}</Pill>
        <FreshnessPill freshness={departure.freshness} />
      </div>
      <p className="small muted" style={{ margin: 0 }}>{departure.rationale.summary}</p>
    </Card>
  );
}

const Moment = ({ value, label }: { value: string; label: string }) => (
  <div>
    <div className="stat" style={{ fontSize: 22 }}>{clock(value)}</div>
    <div className="stat-sub">{label}</div>
  </div>
);

const FRESHNESS_WORD: Record<Freshness, string> = {
  live: 'live data',
  scheduled: 'from a timetable',
  estimated: 'estimated',
  unknown: 'not known',
};

/** The label is never dropped: an estimate that looks like live data has already lied (§13). */
const FreshnessPill = ({ freshness }: { freshness: Freshness }) => (
  <Pill tone={freshness === 'live' ? 'ok' : freshness === 'unknown' ? 'danger' : 'warn'}>
    {FRESHNESS_WORD[freshness]}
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

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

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
  const [label, setLabel] = useState(home?.label ?? 'Home');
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
      notify('Home saved.');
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
      <Card title="Home">
        <p className="small muted" style={{ marginTop: 0 }}>
          Coordinates stay on this machine and are never sent anywhere. Without them no journey
          can be timed, and the day will say so rather than assume the commute is free.
        </p>
        <div className="grid cols-4">
          <label className="field">
            Name
            <input value={label} onChange={(e) => setLabel(e.target.value)} />
          </label>
          <label className="field">
            Latitude
            <input value={lat} onChange={(e) => setLat(e.target.value)} placeholder="41.0082" />
          </label>
          <label className="field">
            Longitude
            <input value={lon} onChange={(e) => setLon(e.target.value)} placeholder="28.9784" />
          </label>
          <label className="field">
            Usually by
            <select value={mode} onChange={(e) => setMode(e.target.value as Home['mode'])}>
              <option value="walk">walking</option>
              <option value="cycle">cycling</option>
              <option value="transit">public transport</option>
              <option value="drive">driving</option>
              <option value="rideshare">taxi or lift</option>
            </select>
          </label>
        </div>
        <button className="btn primary sm" style={{ marginTop: 12 }} onClick={() => void saveHome()}>
          Save home
        </button>
      </Card>

      <Card title="Places">
        <div className="grid cols-4">
          <label className="field">
            Name
            <input value={placeName} onChange={(e) => setPlaceName(e.target.value)} placeholder="Main campus" />
          </label>
          <label className="field">
            Latitude
            <input value={placeLat} onChange={(e) => setPlaceLat(e.target.value)} />
          </label>
          <label className="field">
            Longitude
            <input value={placeLon} onChange={(e) => setPlaceLon(e.target.value)} />
          </label>
          <div style={{ alignSelf: 'end' }}>
            <button className="btn sm" disabled={placeName.trim() === ''} onClick={() => void addPlace()}>
              Add place
            </button>
          </div>
        </div>

        {locations.length > 0 && (
          <div className="list" style={{ marginTop: 12 }}>
            {locations.map((l) => (
              <div key={l.id} className="list-row">
                <div>{l.name}</div>
                <div className="spacer" />
                {l.latitude === null && <Pill tone="warn">no coordinates</Pill>}
                <button
                  className="btn ghost sm"
                  onClick={() => void api.deleteLocation(l.id).then(reload).catch(fail)}
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card title="Timetable">
        <div className="grid cols-4">
          <label className="field">
            Course
            <select value={courseId} onChange={(e) => setCourseId(e.target.value)}>
              {courses.map((c) => (
                <option key={c.id} value={c.id}>{c.title}</option>
              ))}
            </select>
          </label>
          <label className="field">
            Day
            <select value={weekday} onChange={(e) => setWeekday(Number(e.target.value))}>
              {WEEKDAYS.map((name, i) => (
                <option key={name} value={i}>{name}</option>
              ))}
            </select>
          </label>
          <label className="field">
            From
            <input type="time" value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="field">
            To
            <input type="time" value={to} onChange={(e) => setTo(e.target.value)} />
          </label>
          <label className="field">
            Kind
            <select value={meetingKind} onChange={(e) => setMeetingKind(e.target.value as typeof meetingKind)}>
              <option value="lecture">lecture</option>
              <option value="lab">practice / lab</option>
              <option value="tutorial">tutorial</option>
            </select>
          </label>
          <label className="field">
            <span>
              <input type="checkbox" checked={online} onChange={(e) => setOnline(e.target.checked)} /> Online
            </span>
            <span className="small muted">no room, no journey</span>
          </label>
          <label className="field">
            Where
            <select value={locationId} disabled={online} onChange={(e) => setLocationId(e.target.value)}>
              <option value="">not set</option>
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
              Add class
            </button>
          </div>
        </div>

        {meetings.length === 0 ? (
          <Empty>No classes yet.</Empty>
        ) : (
          <div className="list" style={{ marginTop: 12 }}>
            {meetings.map((m) => (
              <div key={m.id} className="list-row">
                <div style={{ minWidth: 0 }}>
                  <div>
                    {courses.find((c) => c.id === m.courseId)?.title ?? 'Course'}
                    {courses.find((c) => c.id === m.courseId)?.attendanceRequired === false && (
                      <span className="small muted"> · attendance not required</span>
                    )}
                  </div>
                  <div className="small" style={{ color: 'var(--dim)' }}>
                    {WEEKDAYS[m.weekday]} {hhmm(m.startMinute)}–{hhmm(m.endMinute)} · {m.kind}
                    {m.online
                      ? ' · online'
                      : m.locationId
                        ? ` · ${locations.find((l) => l.id === m.locationId)?.name ?? 'unknown place'}`
                        : ' · no location'}
                  </div>
                </div>
                <div className="spacer" />
                <button
                  className="btn ghost sm"
                  onClick={() => void api.deleteMeeting(m.id).then(reload).catch(fail)}
                >
                  Remove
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
