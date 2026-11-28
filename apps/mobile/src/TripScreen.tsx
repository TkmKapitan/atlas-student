import { useEffect, useState } from 'react';
import type { Bundle, QueuedTrip } from './store.ts';
import { phone, newRef } from './store.ts';
import { sync } from './link.ts';
import { t } from '../../desktop/src/i18n.ts';

/**
 * A trip, logged as it happens: one tap at each moment.
 *
 * Remembering at the end when each thing happened produces guesses, and a guess is worse than a
 * gap because nothing marks it as one. So the trip is started when leaving home, and each step
 * is a big button pressed at the moment it happens — at the stop, on the bus, off it, at the
 * second stop after the walk, on the second bus, off it, there. Any step can be skipped or its
 * time corrected; only leaving and arriving are needed. A trip in progress is kept on the phone,
 * so closing the app on the bus loses nothing.
 *
 * Every watched stop can be chosen at every step; the ones that fit the step and the direction
 * come first. Each stop is named after the way the buses on that side of the road go (from the
 * operator's own data): "Central Square (City side)" is where buses heading to the city stop.
 */

type Dir = 'to_campus' | 'to_home';
type StepKey = 'left' | 'reached' | 'boarded1' | 'off1' | 'reached2' | 'boarded2' | 'off2' | 'arrived';
type Stop = Bundle['stops'][number] & { towards?: 'campus' | 'home' | 'both' | null; lines?: string[] };

interface Live {
  direction: Dir;
  date: string;
  times: Partial<Record<StepKey, number | null>>;
  stop1: string;
  line1: string;
  offStop1: string;
  stop2: string;
  line2: string;
  offStop2: string;
  /** One bus only: the first bus's stop is where the trip ended. */
  single: boolean;
  step: StepKey;
  note: string;
}

const KEY = 'atlas.phone.trip.live';
const ORDER: StepKey[] = ['left', 'reached', 'boarded1', 'off1', 'reached2', 'boarded2', 'off2', 'arrived'];

const STEPS: Record<StepKey, { now: string; title: string; hint: string }> = {
  left: { now: 'I am leaving now', title: 'Left', hint: 'The moment you leave the door — not when you get on the bus.' },
  reached: { now: 'At the stop now', title: 'At the stop', hint: 'You reached the first stop and are waiting.' },
  boarded1: { now: 'On the bus now', title: 'On bus 1', hint: 'The first bus, the moment you get on. Pick the stop and the line.' },
  off1: { now: 'Off the bus now', title: 'Off bus 1', hint: 'Where you got off the first bus.' },
  reached2: { now: 'At the next stop now', title: 'At stop 2', hint: 'After the walk: you reached the stop of the second bus.' },
  boarded2: { now: 'On bus 2 now', title: 'On bus 2', hint: 'The second bus, the moment you get on.' },
  off2: { now: 'Off bus 2 now', title: 'Off bus 2', hint: 'Where you got off the second bus.' },
  arrived: { now: 'Arrived now', title: 'Arrived', hint: 'At the door of where you were going (the faculty, the class, home) — not the bus stop.' },
};

const nowMinutes = (): number => {
  const d = new Date();
  return d.getHours() * 60 + d.getMinutes();
};
const toClock = (m: number | null | undefined): string =>
  m === null || m === undefined ? '' : `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const fromClock = (v: string): number | null => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(v.trim());
  if (!m) return null;
  const n = Number(m[1]) * 60 + Number(m[2]);
  return n >= 0 && n < 1440 ? n : null;
};

function readLive(): Live | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Live) : null;
  } catch {
    return null;
  }
}
function writeLive(live: Live | null): void {
  try {
    if (live) localStorage.setItem(KEY, JSON.stringify(live));
    else localStorage.removeItem(KEY);
  } catch {
    /* kept in memory until the app closes */
  }
}

/** The stops a step most likely uses, first; then the rest. */
function rank(stops: readonly Stop[], step: StepKey, dir: Dir): { likely: Stop[]; rest: Stop[] } {
  const side = dir === 'to_campus' ? 'campus' : 'home';
  const roles: Record<string, Dir extends never ? never : string[]> = {
    boarded1: dir === 'to_campus' ? ['board'] : ['alight'],
    off1: ['transfer'],
    boarded2: ['transfer'],
    off2: dir === 'to_campus' ? ['alight'] : ['board'],
  };
  const want = roles[step] ?? [];
  const fits = (s: Stop) => want.includes(s.role) && (s.towards == null || s.towards === 'both' || s.towards === side);
  return { likely: stops.filter(fits), rest: stops.filter((s) => !fits(s)) };
}

function StopPick({ stops, step, dir, value, onChange }: { stops: readonly Stop[]; step: StepKey; dir: Dir; value: string; onChange: (v: string) => void }) {
  const { likely, rest } = rank(stops, step, dir);
  return (
    <select className="input" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{t('m_trip.which_stop')}</option>
      {likely.length > 0 && (
        <optgroup label="Most likely">
          {likely.map((s) => <option key={s.externalId} value={s.externalId}>{s.name}</option>)}
        </optgroup>
      )}
      <optgroup label="All stops">
        {rest.map((s) => <option key={s.externalId} value={s.externalId}>{s.name}</option>)}
      </optgroup>
    </select>
  );
}

function LinePick({ stop, value, onChange }: { stop: Stop | undefined; value: string; onChange: (v: string) => void }) {
  const lines = stop?.lines ?? [];
  return (
    <div className="trip-lines">
      {lines.slice(0, 8).map((l) => (
        <button key={l} className={`chip${value === l ? ' on' : ''}`} onClick={() => onChange(value === l ? '' : l)}>{l}</button>
      ))}
      <input className="input trip-line-input" inputMode="numeric" placeholder={t('m_trip.line')} value={value} maxLength={10} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

export function TripScreen({ bundle, onLogged }: { bundle: Bundle | null; onLogged: () => void }) {
  const stops = (bundle?.stops ?? []) as Stop[];
  const byId = new Map(stops.map((s) => [s.externalId, s]));
  const [live, setLiveState] = useState<Live | null>(readLive);
  const [direction, setDirection] = useState<Dir>(nowMinutes() < 12 * 60 ? 'to_campus' : 'to_home');
  const [problem, setProblem] = useState<string | null>(null);

  const setLive = (next: Live | null) => {
    setLiveState(next);
    writeLive(next);
  };
  useEffect(() => setProblem(null), [live?.step]);

  if (!live) {
    return (
      <section className="card">
        <h2 className="sheet-title">{t('m_trip.trip')}</h2>
        <p className="small muted">
          {t('m_trip.start_when_you_leave_then')}
        </p>
        <div className="row" style={{ gap: 8, margin: '10px 0' }}>
          {([['to_campus', 'To campus'], ['to_home', 'Home']] as const).map(([id, label]) => (
            <button key={id} className={`btn${direction === id ? ' primary' : ''}`} onClick={() => setDirection(id)}>{label}</button>
          ))}
        </div>
        <button
          className="btn primary wide trip-big"
          onClick={() => setLive({ direction, date: new Date().toLocaleDateString('en-CA'), times: { left: nowMinutes() }, stop1: '', line1: '', offStop1: '', stop2: '', line2: '', offStop2: '', single: false, step: 'reached', note: '' })}
        >
          {t('m_trip.i_am_leaving_now')}
        </button>
        <button
          className="btn wide"
          style={{ marginTop: 8 }}
          onClick={() => setLive({ direction, date: new Date().toLocaleDateString('en-CA'), times: {}, stop1: '', line1: '', offStop1: '', stop2: '', line2: '', offStop2: '', single: false, step: 'left', note: '' })}
        >
          {t('m_trip.log_a_trip_that_already')}
        </button>
      </section>
    );
  }

  const time = (k: StepKey) => live.times[k] ?? null;
  const stamp = (k: StepKey, minute: number | null) => ({ ...live.times, [k]: minute });
  const nextOf = (k: StepKey): StepKey => {
    if (live.single && (k === 'off1')) return 'arrived';
    const i = ORDER.indexOf(k);
    return ORDER[Math.min(ORDER.length - 1, i + 1)]!;
  };
  const advance = (k: StepKey, patch: Partial<Live> = {}) => setLive({ ...live, ...patch, times: { ...live.times, ...(patch.times ?? {}) }, step: nextOf(k) });

  const save = () => {
    const left = time('left');
    const arrived = time('arrived');
    if (left === null) return setProblem('When did you leave? Fill in "Left".');
    if (arrived === null) return setProblem('When did you get there? Fill in "Arrived".');
    const two = !live.single && (live.stop2 !== '' || time('boarded2') !== null);
    const trip: QueuedTrip = {
      clientRef: newRef(),
      travelledOn: live.date,
      direction: live.direction,
      leftAtMinute: left,
      arrivedAtMinute: arrived,
      reachedStopMinute: time('reached'),
      boardedMinute: time('boarded1'),
      boardedStopId: live.stop1 || null,
      boardedLine: live.line1.trim() || null,
      transferStopId: two ? live.stop2 || null : null,
      alightedStopId: (two ? live.offStop2 : live.offStop1) || null,
      transfers: two ? 1 : 0,
      firstAlightMinute: two ? time('off1') : null,
      firstAlightStopId: two ? live.offStop1 || null : null,
      secondReachedMinute: two ? time('reached2') : null,
      secondBoardedMinute: two ? time('boarded2') : null,
      secondBoardedStopId: two ? live.stop2 || null : null,
      secondLine: two ? live.line2.trim() || null : null,
      finalAlightMinute: two ? time('off2') : time('off1'),
      note: live.note.trim() || null,
      loggedAt: new Date().toISOString(),
    };
    phone.queueTrip(trip);
    void sync();
    setLive(null);
    onLogged();
    return undefined;
  };

  const steps = ORDER.filter((k) => !(live.single && (k === 'reached2' || k === 'boarded2' || k === 'off2')));
  const current = live.step;
  const info = STEPS[current];
  const stopOf = (k: StepKey) => (k === 'boarded1' ? live.stop1 : k === 'off1' ? live.offStop1 : k === 'boarded2' ? live.stop2 : k === 'off2' ? live.offStop2 : '');

  return (
    <>
      <section className="card">
        <div className="row small muted" style={{ justifyContent: 'space-between' }}>
          <span>{live.direction === 'to_campus' ? t('m_trip.to_campus') : t('m_trip.home')} · {live.date}</span>
          <button className="btn small" onClick={() => setLive(null)}>{t('m_trip.discard')}</button>
        </div>

        {/* The steps so far, each time correctable. */}
        <ol className="trip-steps">
          {steps.map((k) => {
            const done = time(k) !== null;
            const here = k === current;
            const stopName = byId.get(stopOf(k))?.name;
            const line = k === 'boarded1' ? live.line1 : k === 'boarded2' ? live.line2 : '';
            return (
              <li key={k} className={`${done ? 'done' : ''}${here ? ' here' : ''}`} onClick={() => !here && setLive({ ...live, step: k })}>
                <span className="trip-dot" />
                <span className="trip-what">{STEPS[k].title}{line ? ` · ${line}` : ''}{stopName ? ` · ${stopName}` : ''}</span>
                <input
                  className="input trip-time"
                  type="time"
                  value={toClock(time(k))}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => setLive({ ...live, times: stamp(k, fromClock(e.target.value)) })}
                />
              </li>
            );
          })}
        </ol>
      </section>

      <section className="card trip-now">
        <div className="small muted">{info.hint}</div>

        {(current === 'boarded1' || current === 'boarded2') && (
          <>
            <StopPick stops={stops} step={current} dir={live.direction} value={current === 'boarded1' ? live.stop1 : live.stop2} onChange={(v) => setLive(current === 'boarded1' ? { ...live, stop1: v } : { ...live, stop2: v })} />
            <LinePick
              stop={byId.get(current === 'boarded1' ? live.stop1 : live.stop2)}
              value={current === 'boarded1' ? live.line1 : live.line2}
              onChange={(v) => setLive(current === 'boarded1' ? { ...live, line1: v } : { ...live, line2: v })}
            />
          </>
        )}
        {(current === 'off1' || current === 'off2') && (
          <StopPick stops={stops} step={current} dir={live.direction} value={current === 'off1' ? live.offStop1 : live.offStop2} onChange={(v) => setLive(current === 'off1' ? { ...live, offStop1: v } : { ...live, offStop2: v })} />
        )}

        {current !== 'arrived' ? (
          <>
            <button className="btn primary wide trip-big" onClick={() => advance(current, { times: { [current]: nowMinutes() } })}>
              {info.now}
            </button>
            <div className="row" style={{ gap: 8, marginTop: 8 }}>
              {current === 'off1' ? (
                <>
                  <button className="btn" onClick={() => setLive({ ...live, single: false, step: time('off1') !== null ? 'reached2' : 'off1' })}>
                    {live.single ? t('m_trip.i_changed_buses_after_all') : t('m_trip.i_change_to_a_2nd')}
                  </button>
                  <button className="btn" onClick={() => setLive({ ...live, single: true, times: stamp('off1', time('off1') ?? nowMinutes()), step: 'arrived' })}>
                    {t('m_trip.only_one_bus_today')}
                  </button>
                </>
              ) : (
                <button className="btn" onClick={() => setLive({ ...live, step: nextOf(current) })}>{t('m_trip.skip_this_step')}</button>
              )}
            </div>
          </>
        ) : (
          <>
            {time('arrived') === null && (
              <button className="btn primary wide trip-big" onClick={() => setLive({ ...live, times: stamp('arrived', nowMinutes()) })}>{info.now}</button>
            )}
            <label className="field">
              <span>{t('m_trip.anything_odd')}</span>
              <input className="input" placeholder={t('m_trip.waited_ages_road_closed_missed')} value={live.note} maxLength={200} onChange={(e) => setLive({ ...live, note: e.target.value })} />
            </label>
            {problem && <p className="warn small">{problem}</p>}
            <button className="btn primary wide" onClick={save}>{t('m_trip.save_the_trip')}</button>
          </>
        )}
      </section>
    </>
  );
}
