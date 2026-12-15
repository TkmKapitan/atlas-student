import { useEffect, useState } from 'react';
import { breakFor, clockFace } from '@atlas/kernel/time-guard';
import { t } from '../i18n.ts';
import { play } from '../sound.ts';

/**
 * A plain Pomodoro clock that needs no focus session: started from the reader's toolbar, it keeps
 * running while the student moves between screens, and shows at the top of the other screens.
 *
 * It is a clock and nothing more, as the Focus screen's timer is: it keeps the time in hand and is
 * never added to any result (its button says so). When a block ends it says so once, with the
 * quiet notify sound and, if allowed, a notification; the break that follows ends the same way and
 * the next block waits for the student to start it.
 *
 * The state is this window's own, kept in localStorage so a reload or a screen change keeps it.
 */

const KEY = 'atlas.pomodoro';
const BLOCK_KEY = 'atlas.pomodoro.block';
const EVENT = 'atlas-pomodoro';
const BLOCKS = [25, 50] as const;

interface State {
  phase: 'work' | 'break';
  /** When this phase ends; while paused, kept as it was and ignored. */
  endsAt: number;
  block: number;
  /** Milliseconds that were left when it was paused. */
  pausedLeft?: number;
}

function read(): State | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as Partial<State>;
    if ((s.phase !== 'work' && s.phase !== 'break') || !Number.isFinite(s.endsAt) || !(BLOCKS as readonly number[]).includes(s.block ?? 0)) return null;
    const pausedLeft = Number.isFinite(s.pausedLeft) && (s.pausedLeft ?? 0) > 0 ? Math.min(s.pausedLeft!, 60 * 60_000) : undefined;
    return { phase: s.phase, endsAt: s.endsAt!, block: s.block!, ...(pausedLeft ? { pausedLeft } : {}) };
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

function readBlock(): number {
  try {
    const n = Number(localStorage.getItem(BLOCK_KEY));
    return (BLOCKS as readonly number[]).includes(n) ? n : 25;
  } catch {
    return 25;
  }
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
    const rest = breakFor(s.block);
    const breakEnds = s.endsAt + rest * 60_000;
    if (breakEnds > now) {
      save({ phase: 'break', endsAt: breakEnds, block: s.block });
      if (!late) notifyOnce(t('pomodoro.workOver', { rest }));
      return;
    }
    save(null);
    return;
  }
  save(null);
  if (!late) notifyOnce(t('timeguard.breakOver'));
}

/** The clock's state, kept current: each second while it runs. */
function usePomodoro(): { state: State | null; now: number; block: number } {
  const [state, setState] = useState<State | null>(read);
  const [block, setBlock] = useState(readBlock);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const follow = () => {
      setState(read());
      setBlock(readBlock());
      setNow(Date.now());
    };
    const fromOtherTab = (e: StorageEvent) => {
      if (e.key === KEY || e.key === BLOCK_KEY) follow();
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
  return { state, now, block };
}

async function start(block: number): Promise<void> {
  save({ phase: 'work', endsAt: Date.now() + block * 60_000, block });
  try {
    if ('Notification' in window && Notification.permission === 'default') await Notification.requestPermission();
  } catch {
    /* the sound still says it */
  }
}

function pauseOrGoOn(s: State): void {
  if (s.pausedLeft) save({ phase: s.phase, endsAt: Date.now() + s.pausedLeft, block: s.block });
  else save({ ...s, pausedLeft: Math.max(1000, s.endsAt - Date.now()) });
}

function nextBlock(block: number): void {
  const next = BLOCKS[(BLOCKS.indexOf(block as (typeof BLOCKS)[number]) + 1) % BLOCKS.length] ?? 25;
  try {
    localStorage.setItem(BLOCK_KEY, String(next));
  } catch {
    /* this screen only */
  }
  window.dispatchEvent(new Event(EVENT));
}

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

let shownInToolbars = 0;
const TOOLBARS = 'atlas-pomodoro-toolbars';

/** In the reader's toolbar: the start button, or the running clock. */
export function PomodoroButton() {
  const { state, now, block } = usePomodoro();
  useEffect(() => {
    shownInToolbars += 1;
    window.dispatchEvent(new Event(TOOLBARS));
    return () => {
      shownInToolbars -= 1;
      window.dispatchEvent(new Event(TOOLBARS));
    };
  }, []);
  if (state) return <Running state={state} now={now} />;
  const rest = breakFor(block);
  return (
    <span className="pomo">
      <button className="btn small" title={`${t('pomodoro.startWhat', { work: block, rest })} ${t('timer.principle')}`} onClick={() => void start(block)}>
        ⏱ {t('pomodoro.start')}
      </button>
      <button className="btn small mono" title={t('pomodoro.length')} onClick={() => nextBlock(block)}>
        {block}+{rest}
      </button>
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
