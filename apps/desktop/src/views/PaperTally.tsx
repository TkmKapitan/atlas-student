import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api.ts';
import { t } from '../i18n.ts';

/**
 * Working on paper, one tap a problem — solved, partly, stuck — and an answer on screen at once:
 * the count jumps, the run of solved ones grows, the bar fills toward the set's target, and (if
 * the sound is on) a soft tick. services/paper-tally.ts says why: a game answers every move, a sheet
 * of paper answers none, and the work goes where the answers are.
 *
 * Lives in the time guard's strip, so it is at hand on every screen while a session is open. The
 * session's tally is this window's convenience (browser storage); each tap is also kept by the core.
 */

interface Tally {
  right: number;
  partly: number;
  wrong: number;
  run: number;
  best: number;
}

const TARGETS = [5, 10, 15, 20] as const;
const EMPTY: Tally = { right: 0, partly: 0, wrong: 0, run: 0, best: 0 };

function read<T>(key: string, fallback: T, ok: (v: unknown) => v is T): T {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    const v: unknown = JSON.parse(raw);
    return ok(v) ? v : fallback;
  } catch {
    return fallback;
  }
}
function save(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage refused: this window only */
  }
}
const isTally = (v: unknown): v is Tally =>
  typeof v === 'object' && v !== null && (['right', 'partly', 'wrong', 'run', 'best'] as const).every((k) => {
    const n = (v as Record<string, unknown>)[k];
    return typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < 100_000;
  });
const isTarget = (v: unknown): v is number => typeof v === 'number' && (TARGETS as readonly number[]).includes(v);
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';

/** A soft tick, made on the spot: no file, nothing fetched. Louder and higher for a run. */
function tick(run: number): void {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = 660 + Math.min(run, 10) * 40;
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.08, ctx.currentTime + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.18);
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.2);
    osc.onended = () => void ctx.close();
  } catch {
    /* no sound here */
  }
}

export function PaperTally({ sessionId, notify }: { sessionId: string; notify: (text: string, danger?: boolean) => void }) {
  const key = `atlas.paper.${sessionId}`;
  const [tally, setTally] = useState<Tally>(() => read(key, EMPTY, isTally));
  const [target, setTarget] = useState<number>(() => read('atlas.paper.target', 10, isTarget));
  const [sound, setSound] = useState<boolean>(() => read('atlas.paper.sound', true, isBool));
  const [said, setSaid] = useState<{ text: string; tone: 'up' | 'stuck' } | null>(null);
  const [pop, setPop] = useState(0);
  const quiet = useRef<number | null>(null);

  useEffect(() => setTally(read(key, EMPTY, isTally)), [key]);
  useEffect(() => () => {
    if (quiet.current !== null) window.clearTimeout(quiet.current);
  }, []);

  const say = useCallback((text: string, tone: 'up' | 'stuck') => {
    setSaid({ text, tone });
    if (quiet.current !== null) window.clearTimeout(quiet.current);
    quiet.current = window.setTimeout(() => setSaid(null), tone === 'stuck' ? 6000 : 2500);
  }, []);

  const mark = (verdict: 'right' | 'partly' | 'wrong') => {
    const next: Tally = { ...tally };
    if (verdict === 'right') {
      next.right += 1;
      next.run += 1;
      next.best = Math.max(next.best, next.run);
    } else if (verdict === 'partly') {
      next.partly += 1;
    } else {
      next.wrong += 1;
      next.run = 0;
    }
    setTally(next);
    save(key, next);
    setPop((n) => n + 1);

    if (verdict === 'right') {
      if (sound) tick(next.run);
      const done = next.right + next.partly;
      if (done === target) say(t('paper.target', { n: target }), 'up');
      else if ([3, 5, 10, 15, 20].includes(next.run)) say(t('paper.run', { n: next.run }), 'up');
      else if (next.run === next.best && next.best >= 3 && next.run > 3) say(t('paper.best', { n: next.best }), 'up');
    } else if (verdict === 'wrong') {
      say(t('paper.stuck'), 'stuck');
    }

    void api.paperTally({ verdict, clientRef: crypto.randomUUID() }).catch((e: unknown) => notify(e instanceof Error ? e.message : String(e), true));
  };

  const done = tally.right + tally.partly;
  const cycleTarget = () => {
    const next = TARGETS[(TARGETS.indexOf(target as (typeof TARGETS)[number]) + 1) % TARGETS.length] ?? 10;
    setTarget(next);
    save('atlas.paper.target', next);
  };

  return (
    <span className="paper" title={t('paper.why')}>
      <span className="paper-k">{t('paper.label')}</span>
      <button className="paper-b right" onClick={() => mark('right')} aria-label={t('paper.right')} title={t('paper.right')}>✓</button>
      <button className="paper-b partly" onClick={() => mark('partly')} aria-label={t('paper.partly')} title={t('paper.partly')}>½</button>
      <button className="paper-b wrong" onClick={() => mark('wrong')} aria-label={t('paper.wrong')} title={t('paper.wrong')}>✗</button>
      <strong key={pop} className="paper-n">{done}</strong>
      <button className="paper-bar" onClick={cycleTarget} title={t('paper.targetWhy')}>
        <i style={{ width: `${Math.min(100, (done / target) * 100)}%` }} />
        <span>{done}/{target}</span>
      </button>
      {tally.run >= 2 && <span className="paper-run">🔥 {tally.run}</span>}
      <button className="paper-sound" onClick={() => { setSound(!sound); save('atlas.paper.sound', !sound); }} aria-pressed={sound} title={sound ? t('paper.soundOff') : t('paper.soundOn')}>
        {sound ? '🔊' : '🔇'}
      </button>
      {said && <span className={`paper-say ${said.tone}`} role="status">{said.text}</span>}
    </span>
  );
}
