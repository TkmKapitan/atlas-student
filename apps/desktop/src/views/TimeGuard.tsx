import { useCallback, useEffect, useState } from 'react';
import { timeGuard, countdown, clockFace, breakFor } from '@atlas/kernel/time-guard';
import { api, type FocusSession } from '../api.ts';
import { t, serverText } from '../i18n.ts';
import { PaperTally } from './PaperTally.tsx';
import { play } from '../sound.ts';

/**
 * The time guard, across the top of every screen while a focus session is open (the work itself
 * happens in Study, not on the Focus screen, so this has to follow it there).
 *
 * One quiet line most of the time: how much of the planned time is left at the student's own pace.
 * After a block of work without a break it suggests one; past a quarter over the budget it asks
 * whether something is stuck. Either can be waved away for ten minutes. A break, if taken, is the
 * one thing that counts down, so it ends.
 *
 * Or, if the student asks for it, a visible timer: the block and the box counting down, against
 * Parkinson's law. It says on its face what it is for — keeping the time in hand — and that the
 * session is measured by what it finishes, never by the minutes (see the kernel's header).
 *
 * The mode, the block length and when the last break ended are per-window conveniences, kept in
 * this browser's storage; the session and its breaks are the server's.
 */

const BLOCKS = [25, 50, 0] as const;

/** Said by the Focus screen when the student picks a mode or a block, so the strip follows at once. */
export const GUARD_EVENT = 'atlas-guard';

export type GuardMode = 'quiet' | 'timer';

export function readGuardMode(): GuardMode {
  try {
    return localStorage.getItem('atlas.guard.mode') === 'timer' ? 'timer' : 'quiet';
  } catch {
    return 'quiet';
  }
}

export function readGuardBlock(): number {
  const n = readNumber('atlas.guard.block', 50);
  return (BLOCKS as readonly number[]).includes(n) ? n : 50;
}

export function saveGuard(mode: GuardMode, block: number): void {
  try {
    localStorage.setItem('atlas.guard.mode', mode);
  } catch {
    /* storage refused: this window only */
  }
  write('atlas.guard.block', (BLOCKS as readonly number[]).includes(block) ? block : 50);
  window.dispatchEvent(new Event(GUARD_EVENT));
}

function readNumber(key: string, fallback: number): number {
  try {
    const raw = localStorage.getItem(key);
    const n = raw === null ? NaN : Number(raw);
    return Number.isFinite(n) ? n : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: number): void {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    /* storage refused: the guard still works for this window */
  }
}

export function TimeGuardStrip({ notify }: { notify: (text: string, danger?: boolean) => void }) {
  const [session, setSession] = useState<FocusSession | null>(null);
  const [pace, setPace] = useState(1);
  const [now, setNow] = useState(() => Date.now());
  const [block, setBlock] = useState(readGuardBlock);
  const [mode, setMode] = useState<GuardMode>(readGuardMode);
  const [, bump] = useState(0);

  const load = useCallback(async () => {
    try {
      const f = await api.focus();
      setSession(f.session);
      setPace(f.pace.measured ? f.pace.factor : 1);
    } catch {
      /* the core is restarting; the next tick tries again */
    }
  }, []);

  useEffect(() => {
    void load();
    const poll = window.setInterval(() => void load(), 60_000);
    const follow = () => {
      setMode(readGuardMode());
      setBlock(readGuardBlock());
      void load();
    };
    window.addEventListener(GUARD_EVENT, follow);
    return () => {
      window.clearInterval(poll);
      window.removeEventListener(GUARD_EVENT, follow);
    };
  }, [load]);

  // A visible clock ticks each second; the quiet line needs no more than four times a minute.
  useEffect(() => {
    const tick = window.setInterval(() => setNow(Date.now()), mode === 'timer' && session ? 1000 : 15_000);
    return () => window.clearInterval(tick);
  }, [mode, session]);

  const started = session ? Date.parse(session.startedAt) : NaN;
  const key = session ? `atlas.guard.${session.id}` : '';
  const breakEnds = session ? readNumber(`${key}.breakEnds`, 0) : 0;
  const workFrom = session ? Math.max(started, readNumber(`${key}.workFrom`, started)) : 0;
  const snoozeTo = session ? readNumber(`${key}.snooze`, 0) : 0;
  const onBreak = breakEnds > now;
  const breakMinutes = breakFor(block);

  // Said once when a break runs out, as a notification the window may be behind.
  const [announced, setAnnounced] = useState(0);
  useEffect(() => {
    if (!session || breakEnds === 0 || breakEnds > now || announced === breakEnds) return;
    setAnnounced(breakEnds);
    play('notify');
    try {
      if ('Notification' in window && Notification.permission === 'granted') new Notification('ATLAS', { body: t('timeguard.breakOver') });
    } catch {
      /* no notifications here */
    }
  }, [session, breakEnds, now, announced]);

  if (!session || !Number.isFinite(started)) return null;

  const planned = session.tasks.reduce((sum, t) => sum + t.estMinutes, 0);
  const minutes = (ms: number) => ms / 60_000;
  const state = timeGuard({
    elapsedMinutes: minutes(now - started),
    sinceBreakMinutes: onBreak ? 0 : minutes(now - workFrom),
    blockMinutes: block,
    plannedMinutes: planned,
    pace,
    snoozedUntilMinutes: snoozeTo > 0 ? minutes(snoozeTo - started) : undefined,
    breakMinutes,
  });

  const takeBreak = async () => {
    const ends = Date.now() + breakMinutes * 60_000;
    write(`${key}.breakEnds`, ends);
    write(`${key}.workFrom`, ends);
    bump((n) => n + 1);
    try {
      if ('Notification' in window && Notification.permission === 'default') await Notification.requestPermission();
      await api.focusOverride('break', 'planned break');
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), true);
    }
  };

  const later = () => {
    write(`${key}.snooze`, Date.now() + 10 * 60_000);
    bump((n) => n + 1);
  };

  const cycleBlock = () => {
    const next = BLOCKS[(BLOCKS.indexOf(block as (typeof BLOCKS)[number]) + 1) % BLOCKS.length] ?? 50;
    saveGuard(mode, next);
  };

  const toggleMode = () => saveGuard(mode === 'timer' ? 'quiet' : 'timer', block);

  const clock = countdown({
    elapsedSeconds: (now - started) / 1000,
    sinceBreakSeconds: onBreak ? 0 : (now - workFrom) / 1000,
    blockMinutes: block,
    budgetMinutes: state.budgetMinutes,
  });

  if (onBreak) {
    const left = Math.max(0, Math.ceil(minutes(breakEnds - now)));
    return (
      <div className="guard-strip break">
        {mode === 'timer' ? (
          <span className="guard-clock" title={t('timer.principle')}>
            <span>{t('timer.break')} <strong>{clockFace((breakEnds - now) / 1000)}</strong></span>
          </span>
        ) : (
          <span>{t('timeguard.break_min_left_stand_up', { left: left })}</span>
        )}
        <div className="spacer" />
        <button className="btn sm" onClick={() => { write(`${key}.breakEnds`, Date.now()); write(`${key}.workFrom`, Date.now()); bump((n) => n + 1); }}>
          {t('timeguard.back_now')}
        </button>
      </div>
    );
  }

  return (
    <div className={`guard-strip ${state.kind}`}>
      {mode === 'timer' ? (
        <span className="guard-clock" title={t('timer.principle')}>
          {clock.blockLeft !== null && (
            <span>{t('timer.block')} <strong>{clockFace(clock.blockLeft)}</strong></span>
          )}
          <span>
            {clock.boxLeft >= 0 ? t('timer.box') : t('timer.boxOver')} <strong>{clockFace(clock.boxLeft)}</strong>
          </span>
          {state.kind !== 'fine' && <span className="guard-clock-line">{serverText(state.line)}</span>}
        </span>
      ) : (
        <span>{serverText(state.line)}</span>
      )}
      <div className="spacer" />
      <PaperTally sessionId={session.id} notify={notify} />
      {state.kind === 'break' && (
        <button className="btn sm primary" onClick={() => void takeBreak()}>{t('timeguard.take_min', { BREAK_MINUTES: breakMinutes })}</button>
      )}
      {state.kind !== 'fine' && <button className="btn sm" onClick={later}>{t('timeguard.10_more_minutes')}</button>}
      <button className="btn sm ghost" title={t('timer.principle')} aria-pressed={mode === 'timer'} onClick={toggleMode}>
        {mode === 'timer' ? t('timer.hide') : t('timer.show')}
      </button>
      <button className="btn sm ghost" title={t('timeguard.how_long_a_block_of')} onClick={cycleBlock}>
        {block === 0 ? t('timeguard.no_break_reminders') : t('timeguard.blocks', { n: block })}
      </button>
    </div>
  );
}
