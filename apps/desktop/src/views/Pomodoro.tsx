import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { clockFace } from '@atlas/kernel/time-guard';
import { t } from '../i18n.ts';
import { play } from '../sound.ts';

/**
 * A plain Pomodoro clock that needs no focus session: started from the reader's toolbar, it keeps
 * running while the student moves between screens, and shows at the top of the other screens.
 *
 * The student sets the work and the break to the minute and the second (or picks 25 + 5 or
 * 50 + 10); a break of zero means the clock simply stops when the work time is up.
 *
 * It is a clock and nothing more, as the Focus screen's timer is: it keeps the time in hand and is
 * never added to any result (its button says so). When the work time ends it says so once, with
 * the quiet notify sound and, if allowed, a notification; the break that follows ends the same way
 * and the next round waits for the student to start it.
 *
 * The state is this window's own, kept in localStorage so a reload or a screen change keeps it.
 */

const KEY = 'atlas.pomodoro';
const LENGTHS_KEY = 'atlas.pomodoro.lengths';
const EVENT = 'atlas-pomodoro';

/** Seconds. The work runs at least five seconds and at most four hours; a break at most one hour. */
const WORK_MIN = 5;
const WORK_MAX = 4 * 3600;
const REST_MAX = 3600;
const PRESETS: readonly Lengths[] = [
  { work: 25 * 60, rest: 5 * 60 },
  { work: 50 * 60, rest: 10 * 60 },
];

interface Lengths {
  work: number;
  rest: number;
}

interface State extends Lengths {
  phase: 'work' | 'break';
  /** When this phase ends; while paused, kept as it was and ignored. */
  endsAt: number;
  /** Milliseconds that were left when it was paused. */
  pausedLeft?: number;
}

const whole = (n: unknown, lo: number, hi: number): number | null =>
  typeof n === 'number' && Number.isInteger(n) && n >= lo && n <= hi ? n : null;

function read(): State | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as Partial<State>;
    const work = whole(s.work, WORK_MIN, WORK_MAX);
    const rest = whole(s.rest, 0, REST_MAX);
    if ((s.phase !== 'work' && s.phase !== 'break') || typeof s.endsAt !== 'number' || !Number.isFinite(s.endsAt) || work === null || rest === null) return null;
    const pausedLeft = typeof s.pausedLeft === 'number' && Number.isFinite(s.pausedLeft) && s.pausedLeft > 0 ? Math.min(s.pausedLeft, WORK_MAX * 1000) : undefined;
    return { phase: s.phase, endsAt: s.endsAt, work, rest, ...(pausedLeft ? { pausedLeft } : {}) };
  } catch {
    return null;
  }
}

function save(s: State | null): void {
  try {
    if (s) localStorage.setItem(KEY, JSON.stringify(s));
    else localStorage.removeItem(KEY);
  } catch {
    /* storage refused: the clock lives as long as this screen */
  }
  window.dispatchEvent(new Event(EVENT));
}

function readLengths(): Lengths {
  try {
    const raw = localStorage.getItem(LENGTHS_KEY);
    const l = raw ? (JSON.parse(raw) as Partial<Lengths>) : {};
    const work = whole(l.work, WORK_MIN, WORK_MAX);
    const rest = whole(l.rest, 0, REST_MAX);
    if (work !== null && rest !== null) return { work, rest };
  } catch {
    /* fall through to the classic one */
  }
  return PRESETS[0]!;
}

function saveLengths(l: Lengths): void {
  try {
    localStorage.setItem(LENGTHS_KEY, JSON.stringify(l));
  } catch {
    /* this screen only */
  }
  window.dispatchEvent(new Event(EVENT));
}

function notifyOnce(body: string): void {
  play('notify');
  try {
    if ('Notification' in window && Notification.permission === 'granted') new Notification('ATLAS', { body });
  } catch {
    /* no notifications here */
  }
}

/**
 * Moves the clock on if a phase has run out. Only the always-present corner calls this, so each
 * change is announced once; a change that happened long ago (the app was closed) is made quietly.
 */
function advance(now: number): void {
  const s = read();
  if (!s || s.pausedLeft || now < s.endsAt) return;
  const late = now - s.endsAt > 2 * 60_000;
  if (s.phase === 'work') {
    const breakEnds = s.endsAt + s.rest * 1000;
    if (s.rest > 0 && breakEnds > now) {
      save({ phase: 'break', endsAt: breakEnds, work: s.work, rest: s.rest });
      if (!late) notifyOnce(t('pomodoro.workOver', { rest: clockFace(s.rest) }));
      return;
    }
    save(null);
    if (!late) notifyOnce(s.rest > 0 ? t('timeguard.breakOver') : t('pomodoro.timeUp'));
    return;
  }
  save(null);
  if (!late) notifyOnce(t('timeguard.breakOver'));
}

/** The clock's state, kept current: each second while it runs. */
function usePomodoro(): { state: State | null; now: number; lengths: Lengths } {
  const [state, setState] = useState<State | null>(read);
  const [lengths, setLengths] = useState(readLengths);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const follow = () => {
      setState(read());
      setLengths(readLengths());
      setNow(Date.now());
    };
    const fromOtherTab = (e: StorageEvent) => {
      if (e.key === KEY || e.key === LENGTHS_KEY) follow();
    };
    window.addEventListener(EVENT, follow);
    window.addEventListener('storage', fromOtherTab);
    return () => {
      window.removeEventListener(EVENT, follow);
      window.removeEventListener('storage', fromOtherTab);
    };
  }, []);
  const running = state !== null && !state.pausedLeft;
  useEffect(() => {
    if (!running) return;
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, [running]);
  return { state, now, lengths };
}

async function start(l: Lengths): Promise<void> {
  save({ phase: 'work', endsAt: Date.now() + l.work * 1000, work: l.work, rest: l.rest });
  try {
    if ('Notification' in window && Notification.permission === 'default') await Notification.requestPermission();
  } catch {
    /* the sound still says it */
  }
}

function pauseOrGoOn(s: State): void {
  if (s.pausedLeft) save({ phase: s.phase, endsAt: Date.now() + s.pausedLeft, work: s.work, rest: s.rest });
  else save({ ...s, pausedLeft: Math.max(1000, s.endsAt - Date.now()) });
}

const lengthsFace = (l: Lengths): string => (l.rest > 0 ? `${clockFace(l.work)} + ${clockFace(l.rest)}` : clockFace(l.work));

/** The running clock with its pause and stop buttons, wherever it is shown. */
function Running({ state, now }: { state: State; now: number }) {
  const left = state.pausedLeft ?? Math.max(0, state.endsAt - now);
  return (
    <span className={`pomo${state.phase === 'break' ? ' break' : ''}`} title={t('timer.principle')}>
      <span>{state.phase === 'work' ? t('pomodoro.work') : t('timer.break')}</span>
      <strong className="pomo-clock">{clockFace(left / 1000)}</strong>
      {state.pausedLeft && <span className="muted">{t('pomodoro.paused')}</span>}
      <button className="btn small" title={state.pausedLeft ? t('pomodoro.goOn') : t('pomodoro.pause')} aria-label={state.pausedLeft ? t('pomodoro.goOn') : t('pomodoro.pause')} onClick={() => pauseOrGoOn(state)}>
        {state.pausedLeft ? '▶' : '❚❚'}
      </button>
      <button className="btn small" title={t('pomodoro.stop')} aria-label={t('pomodoro.stop')} onClick={() => save(null)}>■</button>
    </span>
  );
}

/**
 * Minutes and seconds, typed freely. A length the clock can take is kept as it is typed; one it
 * cannot (75 seconds, 2.5 minutes, past the range) is marked with the range, and on leaving the
 * field it goes back to the length that is kept, so what the box shows is always what is kept.
 */
function TimeField({ label, seconds, min, max, onChange }: { label: string; seconds: number; min: number; max: number; onChange: (s: number) => void }) {
  const [m, setM] = useState(String(Math.floor(seconds / 60)));
  const [s, setS] = useState(String(seconds % 60));
  const [bad, setBad] = useState(false);
  const parse = (mm: string, ss: string): number | null => {
    if (!/^\d{0,4}$/.test(mm.trim()) || !/^\d{0,2}$/.test(ss.trim())) return null;
    const mi = mm.trim() === '' ? 0 : Number(mm);
    const se = ss.trim() === '' ? 0 : Number(ss);
    if (se > 59) return null;
    const total = mi * 60 + se;
    return total >= min && total <= max ? total : null;
  };
  const take = (mm: string, ss: string) => {
    setM(mm);
    setS(ss);
    const total = parse(mm, ss);
    setBad(total === null);
    if (total !== null) onChange(total);
  };
  const putBack = () => {
    if (!bad) return;
    setM(String(Math.floor(seconds / 60)));
    setS(String(seconds % 60));
    setBad(false);
  };
  return (
    <div
      className="pomo-field"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) putBack();
      }}
    >
      <span>{label}</span>
      <input className="input" type="text" inputMode="numeric" value={m} aria-invalid={bad} aria-label={`${label}: ${t('pomodoro.minutes')}`} onChange={(e) => take(e.target.value, s)} />
      <span className="muted">{t('pomodoro.min')}</span>
      <input className="input" type="text" inputMode="numeric" value={s} aria-invalid={bad} aria-label={`${label}: ${t('pomodoro.seconds')}`} onChange={(e) => take(m, e.target.value)} />
      <span className="muted">{t('pomodoro.sec')}</span>
      {bad && <span className="pomo-bad" role="status">{t('pomodoro.range', { min: clockFace(min), max: clockFace(max) })}</span>}
    </div>
  );
}

/** The lengths, set by hand or from the two classic ones. */
function LengthsPanel({ lengths, onClose }: { lengths: Lengths; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  // A new key per preset, so picking one refills the fields.
  const [round, setRound] = useState(0);
  useEffect(() => {
    const away = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) onClose();
    };
    // Esc closes this panel only: the reader or full screen around it stays open.
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onClose();
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [onClose]);
  // Opened from a button near the left (the reader's toolbar wraps it there), it would reach under
  // the sidebar: then it opens to the right of its button.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const edge = el.closest('main')?.getBoundingClientRect().left ?? 0;
    if (el.getBoundingClientRect().left < edge + 8) {
      el.style.right = 'auto';
      el.style.left = '0';
    }
  }, []);
  return (
    <div className="pomo-panel" ref={box} role="dialog" aria-label={t('pomodoro.length')}>
      <div key={round} className="pomo-fields">
        <TimeField label={t('pomodoro.work')} seconds={lengths.work} min={WORK_MIN} max={WORK_MAX} onChange={(work) => saveLengths({ ...readLengths(), work })} />
        <TimeField label={t('timer.break')} seconds={lengths.rest} min={0} max={REST_MAX} onChange={(rest) => saveLengths({ ...readLengths(), rest })} />
      </div>
      <p className="small muted" style={{ margin: '6px 0' }}>{t('pomodoro.noBreak')}</p>
      <div className="row" style={{ gap: 6 }}>
        {PRESETS.map((p) => (
          <button key={p.work} className={`btn small${p.work === lengths.work && p.rest === lengths.rest ? ' on' : ''}`} onClick={() => { saveLengths(p); setRound((r) => r + 1); }}>
            {lengthsFace(p)}
          </button>
        ))}
        <div className="spacer" />
        <button className="btn small primary" onClick={onClose}>{t('pomodoro.done')}</button>
      </div>
    </div>
  );
}

let shownInToolbars = 0;
const TOOLBARS = 'atlas-pomodoro-toolbars';

/** In the reader's toolbar: the start button and the lengths, or the running clock. */
export function PomodoroButton() {
  const { state, now, lengths } = usePomodoro();
  const [setting, setSetting] = useState(false);
  useEffect(() => {
    shownInToolbars += 1;
    window.dispatchEvent(new Event(TOOLBARS));
    return () => {
      shownInToolbars -= 1;
      window.dispatchEvent(new Event(TOOLBARS));
    };
  }, []);
  if (state) return <Running state={state} now={now} />;
  return (
    <span className="pomo pomo-anchor">
      <button
        className="btn small"
        title={`${lengths.rest > 0 ? t('pomodoro.startWhat', { work: clockFace(lengths.work), rest: clockFace(lengths.rest) }) : t('pomodoro.startNoBreak', { work: clockFace(lengths.work) })} ${t('timer.principle')}`}
        onClick={() => { setSetting(false); void start(lengths); }}
      >
        ⏱ {t('pomodoro.start')}
      </button>
      <button className={`btn small mono${setting ? ' on' : ''}`} title={t('pomodoro.length')} aria-expanded={setting} onMouseDown={(e) => e.stopPropagation() /* the panel's click-away must not close it first */} onClick={() => setSetting((v) => !v)}>
        {lengthsFace(lengths)}
      </button>
      {setting && <LengthsPanel lengths={lengths} onClose={() => setSetting(false)} />}
    </span>
  );
}

/**
 * Always mounted at the top of the main area: moves the clock on and announces it, and shows the
 * running clock on screens whose toolbar does not already show it.
 */
export function PomodoroCorner() {
  const { state, now } = usePomodoro();
  const [toolbars, setToolbars] = useState(shownInToolbars);
  useEffect(() => {
    const follow = () => setToolbars(shownInToolbars);
    window.addEventListener(TOOLBARS, follow);
    return () => window.removeEventListener(TOOLBARS, follow);
  }, []);
  useEffect(() => advance(now), [now]);
  if (!state || toolbars > 0) return null;
  return (
    <div className={`guard-strip${state.phase === 'break' ? ' break' : ''}`}>
      <span>{t('pomodoro.start')}</span>
      <Running state={state} now={now} />
    </div>
  );
}
