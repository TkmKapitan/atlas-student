import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { numberRight, orderRight, shuffled, starsFor, type LessonStep } from '@atlas/kernel/lesson-steps';
import { MathText } from './math.tsx';
import { compileExpr } from '@atlas/kernel/expr';
import { t } from './i18n.ts';
import { play } from './sound.ts';

/** The filled part of a slider's track (theme.css reads --fill). Kept here: the phone imports this file. */
const fill = (value: number, min: number, max: number): CSSProperties =>
  ({ '--fill': `${max > min ? Math.round(Math.max(0, Math.min(1, (value - min) / (max - min))) * 1000) / 10 : 0}%` }) as CSSProperties;

/**
 * A lesson played one screen at a time — shared by the desk and the phone (which imports this file).
 *
 * Every question is answered on the spot: the right option lights up with why; a wrong one says
 * what it gets wrong and is taken off, and the student tries again. Only the first try counts for
 * the stars, so a wrong guess costs nothing but a star. A streak of first tries shows as a flame.
 * Keys: Enter goes on, 1–4 picks an option, ←/→ false/true.
 *
 * Explanations with a look are drawn as what they are: a story as a story, an analogy as the
 * familiar thing and the idea side by side, a memory hook with its cue large (and, on the desk, a
 * button that keeps it as a card, so spacing does the rest). The opening screen says plainly that a
 * guess costs nothing — the fear of being wrong is what stops people trying, and trying is the work.
 */

export interface PlayableLesson {
  readonly id: string;
  readonly title: string;
  readonly hook: string;
  readonly topic: string;
  readonly course: string | null;
  readonly steps: readonly LessonStep[];
}

export interface LessonResult {
  readonly firstTry: number;
  readonly asked: number;
}

export function LessonPlayer({
  lesson,
  onFinish,
  onClose,
  saved,
  onKeep,
  onRewrite,
}: {
  lesson: PlayableLesson;
  /** Called once, at the end; what it resolves to (XP, best stars) is shown on the last screen. */
  onFinish: (result: LessonResult) => Promise<{ xp: number; stars: number } | null>;
  onClose: () => void;
  /** Shown under the result when the answer could not reach the desk yet. */
  saved?: string | null;
  /** Keeps a memory hook as a card (the desk; the phone plays offline and has none). */
  onKeep?: (front: string, back: string) => Promise<boolean>;
  /** Writes the lesson again with the story, picture and hook — offered when it has none of them. */
  onRewrite?: () => void;
}) {
  const [index, setIndex] = useState(-1);
  const [firstTry, setFirstTry] = useState(0);
  const [streak, setStreak] = useState(0);
  const [done, setDone] = useState<{ xp: number; stars: number } | null>(null);
  const [finished, setFinished] = useState(false);
  const steps = lesson.steps;
  const asked = steps.filter((s) => s.type !== 'explain').length;
  const step = index >= 0 ? steps[index] : undefined;

  const next = () => {
    if (index + 1 < steps.length) {
      setIndex(index + 1);
      return;
    }
    setFinished(true);
    play('done');
    void onFinish({ firstTry, asked }).then((r) => setDone(r ?? { xp: 0, stars: starsFor(firstTry, asked) }));
  };

  const answered = (atFirst: boolean) => {
    if (atFirst) {
      setFirstTry((n) => n + 1);
      setStreak((n) => n + 1);
    } else setStreak(0);
  };

  if (index === -1) {
    return (
      <div className="lp">
        <div className="lp-top"><button className="lp-x" onClick={onClose} aria-label={t('lp.close')}>✕</button></div>
        <div className="lp-card lp-intro">
          <div className="lp-kicker">{lesson.course ? `${lesson.course} · ` : ''}{lesson.topic}</div>
          <h2 className="lp-title"><MathText text={lesson.title} /></h2>
          {lesson.hook && <p className="lp-hook"><MathText text={lesson.hook} /></p>}
          <p className="lp-meta">{t('lp.steps_questions_about_min', { steps: steps.length, asked: asked, steps2: Math.max(4, Math.round(steps.length * 0.9)) })}</p>
          <p className="lp-safe">{t('lp.guessFree')}</p>
          <div className="lp-row">
            {onRewrite && !steps.some((s) => s.type === 'explain' && s.look) && (
              <button className="btn ghost" onClick={onRewrite} title={t('lp.rewriteWhy')}>{t('lp.rewrite')}</button>
            )}
            <div style={{ flex: 1 }} />
            <Go label={t('lp.start')} onGo={() => setIndex(0)} />
          </div>
        </div>
      </div>
    );
  }

  if (finished) {
    const stars = done?.stars ?? starsFor(firstTry, asked);
    return (
      <div className="lp">
        <div className="lp-card lp-end">
          <div className="lp-stars">{[1, 2, 3].map((n) => <span key={n} className={n <= stars ? 'on' : ''} style={{ animationDelay: `${n * 0.18}s` }}>★</span>)}</div>
          <h2 className="lp-title">{stars === 3 ? t('lp.nailed_it') : stars === 2 ? t('lp.well_done') : t('lp.done_worth_another_go')}</h2>
          <p className="lp-hook">{t('lp.firstTryLine', { firstTry, asked })}{done && done.xp > 0 ? t('lp.xpTail', { xp: done.xp }) : ''}</p>
          {saved && <p className="lp-meta">{saved}</p>}
          <div className="lp-row">
            <button className="btn" onClick={() => { setIndex(-1); setFirstTry(0); setStreak(0); setDone(null); setFinished(false); }}>{t('lp.play_again')}</button>
            <Go label={t('lp.backToPath')} onGo={onClose} />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="lp">
      <div className="lp-top">
        <button className="lp-x" onClick={onClose} aria-label={t('lp.close')}>✕</button>
        <div className="lp-bar"><i style={{ width: `${(index / steps.length) * 100}%` }} /></div>
        <span className={`lp-streak${streak >= 2 ? ' on' : ''}`}>🔥 {streak}</span>
      </div>
      {step && <StepView key={index} step={step} seed={index * 31 + lesson.id.length} onAnswered={answered} onNext={next} onKeep={onKeep ? (cue, text) => onKeep(`${lesson.topic} — ${cue}`, text) : undefined} />}
    </div>
  );
}

/** A story, a picture or a memory hook: an explanation in the form memory holds. */
function LookStep({ step, onNext, onKeep }: { step: Extract<LessonStep, { type: 'explain' }>; onNext: () => void; onKeep?: (cue: string, text: string) => Promise<boolean> }) {
  const [kept, setKept] = useState<'no' | 'busy' | 'yes'>('no');
  const kicker = step.look === 'story' ? t('lp.look.story') : step.look === 'picture' ? t('lp.look.picture') : t('lp.look.memory');
  const keep = async () => {
    if (!onKeep || kept !== 'no') return;
    setKept('busy');
    setKept((await onKeep(step.cue ?? step.text.slice(0, 60), step.text)) ? 'yes' : 'no');
  };
  return (
    <div className={`lp-card lp-look ${step.look ?? ''}`}>
      <div className="lp-look-k">{kicker}</div>
      {step.look === 'memory' && step.cue && <div className="lp-cue"><MathText text={step.cue} /></div>}
      <div className="lp-text"><MathText question text={step.text} /></div>
      {step.look === 'picture' && step.pairs && step.pairs.length > 0 && (
        <div className="lp-pairs">
          <div className="lp-pairs-h">{t('lp.look.familiar')}</div>
          <div />
          <div className="lp-pairs-h">{t('lp.look.idea')}</div>
          {step.pairs.map((p, i) => (
            <div key={i} className="lp-pair">
              <span><MathText text={p.familiar} /></span>
              <span className="lp-pair-arrow" aria-hidden>⟷</span>
              <span><MathText text={p.idea} /></span>
            </div>
          ))}
        </div>
      )}
      <div className="lp-row">
        {step.look === 'memory' && onKeep && (
          <button className="btn" disabled={kept !== 'no'} onClick={() => void keep()}>
            {kept === 'yes' ? t('lp.kept') : t('lp.keepCard')}
          </button>
        )}
        <div style={{ flex: 1 }} />
        <Go label={t('lp.continue')} onGo={onNext} />
      </div>
    </div>
  );
}

function Go({ label, onGo, disabled }: { label: string; onGo: () => void; disabled?: boolean }) {
  useEffect(() => {
    if (disabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || (e.target instanceof HTMLInputElement)) return;
      e.preventDefault();
      onGo();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onGo, disabled]);
  return <button className="btn primary lp-go" disabled={disabled} onClick={onGo}>{label}</button>;
}

/** A Greek letter's name, shown as the letter. */
const GREEK: Readonly<Record<string, string>> = { alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', theta: 'θ', lambda: 'λ', mu: 'μ', nu: 'ν', rho: 'ρ', sigma: 'σ', tau: 'τ', phi: 'φ', omega: 'ω' };

function StepView({ step, seed, onAnswered, onNext, onKeep }: { step: LessonStep; seed: number; onAnswered: (atFirst: boolean) => void; onNext: () => void; onKeep?: (cue: string, text: string) => Promise<boolean> }) {
  const [tries, setTries] = useState(0);
  const [solved, setSolved] = useState(false);
  const [said, setSaid] = useState<{ tone: 'right' | 'wrong'; text: string } | null>(null);

  const attempt = (right: boolean, reply: string) => {
    if (solved) return;
    if (right) {
      setSolved(true);
      if (tries === 0) onAnswered(true);
      play('right');
      setSaid({ tone: 'right', text: reply });
    } else {
      if (tries === 0) onAnswered(false);
      setTries((n) => n + 1);
      setSaid({ tone: 'wrong', text: reply });
    }
  };
  const giveUp = (text: string) => {
    setSolved(true);
    setSaid({ tone: 'wrong', text });
  };

  let body: ReactNode = null;
  if (step.type === 'explain') {
    if (step.look) return <LookStep step={step} onNext={onNext} onKeep={onKeep} />;
    return (
      <div className="lp-card">
        <div className="lp-text"><MathText question text={step.text} /></div>
        <Go label={t('lp.continue')} onGo={onNext} />
      </div>
    );
  }
  if (step.type === 'choice') body = <Choice step={step} solved={solved} onPick={(o) => attempt(o.right, o.right ? [o.feedback, step.explain].filter(Boolean).join(' ') : o.feedback)} />;
  // A true-or-false has only two answers: one try, and the reply is the lesson.
  if (step.type === 'truefalse') {
    body = (
      <TrueFalse
        step={step}
        solved={solved}
        onPick={(v) => {
          if (v === step.truth) attempt(true, `Right. ${step.explain}`);
          else {
            onAnswered(false);
            giveUp(t('lp.itIsTruth', { truth: step.truth ? t('lp.trueWord') : t('lp.falseWord'), explain: step.explain }));
          }
        }}
      />
    );
  }
  if (step.type === 'number') body = <NumberStep solved={solved} tries={tries} onTry={(v) => attempt(numberRight(step.answer, v), numberRight(step.answer, v) ? step.explain || t('lp.rightWord') : step.hint || t('lp.notQuiteTryAgain'))} onGiveUp={() => giveUp(t('lp.itIsAnswer', { answer: step.answer, explain: step.explain }))} />;
  if (step.type === 'explore') {
    body = (
      <>
        <ExploreGraph step={step} />
        <NumberStep solved={solved} tries={tries} onTry={(v) => attempt(numberRight(step.answer, v), numberRight(step.answer, v) ? step.explain || t('lp.rightWord') : step.hint || t('lp.notQuiteSliders'))} onGiveUp={() => giveUp(t('lp.itIsAnswer', { answer: step.answer, explain: step.explain }))} />
      </>
    );
  }
  if (step.type === 'order') body = <OrderStep step={step} seed={seed} solved={solved} onTry={(chosen) => attempt(orderRight(step.items, chosen), orderRight(step.items, chosen) ? step.explain || t('lp.rightWord') : t('lp.notInThatOrder'))} />;

  return (
    <div className={`lp-card${said ? ` ${said.tone}` : ''}`}>
      <div className="lp-q"><MathText question text={step.type === 'truefalse' ? step.statement : step.question} /></div>
      {body}
      {said && <div className={`lp-say ${said.tone}`}><MathText text={said.text} /></div>}
      {solved && <Go label="Continue" onGo={onNext} />}
    </div>
  );
}

type Choice = Extract<LessonStep, { type: 'choice' }>;
function Choice({ step, solved, onPick }: { step: Choice; solved: boolean; onPick: (o: Choice['options'][number]) => void }) {
  const [out, setOut] = useState<Set<number>>(new Set());
  const [picked, setPicked] = useState<number | null>(null);
  const pick = (i: number) => {
    const o = step.options[i];
    if (!o || solved || out.has(i)) return;
    setPicked(i);
    if (!o.right) setOut((s) => new Set(s).add(i));
    onPick(o);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/^[1-5]$/.test(e.key)) pick(Number(e.key) - 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  return (
    <div className="lp-options">
      {step.options.map((o, i) => (
        <button
          key={i}
          className={`lp-opt${out.has(i) ? ' out' : ''}${solved && o.right ? ' right' : ''}${picked === i && !o.right ? ' wrong' : ''}`}
          disabled={solved || out.has(i)}
          onClick={() => pick(i)}
        >
          <span className="lp-key">{i + 1}</span>
          <MathText text={o.text} />
        </button>
      ))}
    </div>
  );
}

function TrueFalse({ step, solved, onPick }: { step: Extract<LessonStep, { type: 'truefalse' }>; solved: boolean; onPick: (v: boolean) => void }) {
  const [picked, setPicked] = useState<boolean | null>(null);
  const pick = (v: boolean) => {
    if (solved || picked !== null) return;
    setPicked(v);
    onPick(v);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') pick(false);
      if (e.key === 'ArrowRight') pick(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  return (
    <div className="lp-row">
      {[false, true].map((v) => (
        <button key={String(v)} className={`lp-opt half${picked === v ? (v === step.truth ? ' right' : ' wrong') : ''}${picked !== null && v === step.truth ? ' right' : ''}`} disabled={picked !== null} onClick={() => pick(v)}>
          {v ? t('lp.true') : t('lp.false')}
        </button>
      ))}
    </div>
  );
}

type Explore = Extract<LessonStep, { type: 'explore' }>;

/**
 * A curve the student changes: one slider per parameter, the curve redrawn as it moves, a fixed
 * curve beside it when the lesson compares two. The formula is read by expr.ts — never run as
 * code — and a formula it cannot read draws nothing rather than something wrong.
 */
function ExploreGraph({ step }: { step: Explore }) {
  const names = step.params.map((p) => p.name);
  const fn = useMemo(() => compileExpr(step.fn, ['x', ...names]), [step.fn, names.join(',')]);
  const ref = useMemo(() => (step.ref ? compileExpr(step.ref, ['x']) : null), [step.ref]);
  const [vals, setVals] = useState<Record<string, number>>(() => Object.fromEntries(step.params.map((p) => [p.name, p.start])));
  const W = 400;
  const H = 250;
  const [x0, x1] = step.x;
  const [y0, y1] = step.y;
  const sx = (x: number) => ((x - x0) / (x1 - x0)) * W;
  const sy = (y: number) => H - ((y - y0) / (y1 - y0)) * H;
  const curve = (f: ((v: Readonly<Record<string, number>>) => number) | null, vars: Record<string, number>): string => {
    if (!f) return '';
    let d = '';
    let pen = false;
    const span = y1 - y0;
    for (let i = 0; i <= 320; i++) {
      const x = x0 + ((x1 - x0) * i) / 320;
      const y = f({ ...vars, x });
      if (!Number.isFinite(y) || y < y0 - span * 2 || y > y1 + span * 2) {
        pen = false;
        continue;
      }
      d += `${pen ? 'L' : 'M'}${sx(x).toFixed(1)},${sy(y).toFixed(1)}`;
      pen = true;
    }
    return d;
  };
  const ticks = (a: number, b: number): number[] => {
    // A window from a lesson someone handed over can be anything: only a sane one gets numbers.
    if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a) > 1e6 || Math.abs(b) > 1e6 || b <= a) return [];
    const span = b - a;
    const unit = span <= 12 ? 1 : span <= 30 ? 5 : span <= 120 ? 10 : 0;
    if (unit === 0) return [];
    const out: number[] = [];
    const first = Math.ceil(a / unit);
    for (let k = 0; k <= 130; k++) {
      const t = (first + k) * unit;
      if (t >= b) break;
      if (t !== 0 && t > a) out.push(t);
    }
    return out;
  };
  const shown = (p: Explore['params'][number], v: number) => {
    const digits = Math.min(4, Math.max(0, -Math.floor(Math.log10(p.step))));
    return v.toFixed(digits);
  };
  if (!fn) return null;
  return (
    <div className="lp-explore">
      {step.text && <div className="lp-text"><MathText question text={step.text} /></div>}
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t('lp.graphOf', { fn: step.fn })}>
        {ticks(x0, x1).map((t) => <line key={`x${t}`} className="lp-grid" x1={sx(t)} x2={sx(t)} y1={0} y2={H} />)}
        {ticks(y0, y1).map((t) => <line key={`y${t}`} className="lp-grid" x1={0} x2={W} y1={sy(t)} y2={sy(t)} />)}
        {x0 < 0 && x1 > 0 && <line className="lp-axis" x1={sx(0)} x2={sx(0)} y1={0} y2={H} />}
        {y0 < 0 && y1 > 0 && <line className="lp-axis" x1={0} x2={W} y1={sy(0)} y2={sy(0)} />}
        {/* Numbers on the axes, so what the question asks can be read off the picture. */}
        {ticks(x0, x1).map((t) => (
          <text key={`xl${t}`} className="lp-tick" x={sx(t)} y={Math.min(H - 4, Math.max(12, (y0 < 0 && y1 > 0 ? sy(0) : H) + 13))} textAnchor="middle">{t}</text>
        ))}
        {ticks(y0, y1).map((t) => (
          <text key={`yl${t}`} className="lp-tick" x={Math.min(W - 4, Math.max(4, (x0 < 0 && x1 > 0 ? sx(0) : 0) + 5))} y={sy(t) + 4}>{t}</text>
        ))}
        {ref && <path className="lp-ref" d={curve(ref, {})} />}
        <path className="lp-curve" d={curve(fn, vals)} />
      </svg>
      <div className="lp-sliders">
        {step.params.map((p) => (
          <label key={p.name} className="lp-slider">
            <span className="mono">{GREEK[p.name] ?? p.name} = {shown(p, vals[p.name] ?? p.start)}</span>
            <input
              type="range"
              min={p.min}
              max={p.max}
              step={p.step}
              value={vals[p.name] ?? p.start}
              style={fill(vals[p.name] ?? p.start, p.min, p.max)}
              onChange={(e) => setVals((v) => ({ ...v, [p.name]: Number(e.target.value) }))}
            />
          </label>
        ))}
      </div>
    </div>
  );
}

function NumberStep({ solved, tries, onTry, onGiveUp }: { solved: boolean; tries: number; onTry: (v: string) => void; onGiveUp: () => void }) {
  const [v, setV] = useState('');
  return (
    <div className="lp-row">
      <input
        className="lp-input"
        inputMode="decimal"
        autoFocus
        value={v}
        disabled={solved}
        placeholder={t('lp.your_answer')}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && v.trim()) {
            e.preventDefault();
            e.stopPropagation();
            onTry(v);
          }
        }}
      />
      {!solved && <button className="btn primary" disabled={!v.trim()} onClick={() => onTry(v)}>{t('lp.check')}</button>}
      {!solved && tries >= 2 && <button className="btn ghost" onClick={onGiveUp}>{t('lp.show_me')}</button>}
    </div>
  );
}

function OrderStep({ step, seed, solved, onTry }: { step: Extract<LessonStep, { type: 'order' }>; seed: number; solved: boolean; onTry: (chosen: string[]) => void }) {
  const start = useMemo(() => shuffled(step.items, seed + 1), [step.items, seed]);
  const [chosen, setChosen] = useState<string[]>([]);
  const [checked, setChecked] = useState(false);
  const pool = start.filter((x) => !chosen.includes(x));
  return (
    <div className="lp-order">
      <ol className="lp-slots">
        {chosen.map((item, i) => (
          <li key={item} className={checked ? (step.items[i] === item ? 'right' : 'wrong') : ''}>
            <button disabled={solved} onClick={() => { setChosen((c) => c.filter((x) => x !== item)); setChecked(false); }}>
              <span className="lp-key">{i + 1}</span><MathText text={item} />
            </button>
          </li>
        ))}
        {chosen.length === 0 && <li className="lp-hint">{t('lp.tap_the_steps_below_in')}</li>}
      </ol>
      {pool.length > 0 && (
        <div className="lp-pool">
          {pool.map((item) => (
            <button key={item} className="lp-opt" onClick={() => { setChosen((c) => [...c, item]); setChecked(false); }}><MathText text={item} /></button>
          ))}
        </div>
      )}
      {!solved && pool.length === 0 && (
        <button className="btn primary" onClick={() => { setChecked(true); onTry(chosen); }}>{t('lp.check_the_order')}</button>
      )}
    </div>
  );
}

/** The styles, in one place so the phone (which has its own stylesheet) uses the same. */
export const LESSON_CSS = `
.lp-explore { display: grid; gap: 8px; }
.lp-explore svg { width: 100%; height: auto; max-width: 100%; background: var(--panel-2, #151a26); border: 1px solid var(--line, rgba(140,150,180,.18)); border-radius: 10px; }
.lp-grid { stroke: var(--line, rgba(140,150,180,.14)); stroke-width: 1; }
.lp-axis { stroke: var(--line-strong, rgba(140,150,180,.45)); stroke-width: 1.2; }
.lp-curve { fill: none; stroke: var(--accent, #7c6cff); stroke-width: 2.6; stroke-linejoin: round; }
.lp-tick { font-size: 10px; fill: var(--dim, #8a93ad); font-family: var(--mono, ui-monospace, monospace); }
.lp-ref { fill: none; stroke: var(--muted, #9aa3b8); stroke-width: 1.6; stroke-dasharray: 6 5; }
.lp-sliders { display: grid; gap: 6px; }
.lp-slider { display: flex; align-items: center; gap: 12px; font-size: 14px; }
.lp-slider .mono { min-width: 92px; }
.lp-slider input[type=range] { flex: 1; min-width: 0; accent-color: var(--accent, #7c6cff); }
.lp { display: flex; flex-direction: column; gap: 14px; max-width: 760px; margin: 0 auto; width: 100%; }
.lp-top { display: flex; align-items: center; gap: 12px; }
.lp-x { background: none; border: 0; color: var(--dim, #8a93ad); font-size: 18px; cursor: pointer; padding: 4px 8px; }
.lp-bar { flex: 1; height: 10px; border-radius: 6px; background: rgba(148, 163, 214, 0.15); overflow: hidden; }
.lp-bar i { display: block; height: 100%; background: var(--ok, #3ddc97); border-radius: 6px; transition: width .35s ease; }
.lp-streak { font-size: 14px; opacity: .35; min-width: 42px; text-align: right; transition: opacity .2s, transform .2s; }
.lp-streak.on { opacity: 1; transform: scale(1.1); }
.lp-card { background: var(--panel, #151a24); border: 2px solid rgba(148, 163, 214, 0.14); border-radius: 18px; padding: 24px; display: flex; flex-direction: column; gap: 16px; animation: lp-in .25s ease-out; }
@keyframes lp-in { from { opacity: 0; transform: translateX(18px); } to { opacity: 1; transform: none; } }
.lp-card.right { border-color: rgba(61, 220, 151, 0.55); }
.lp-card.wrong { border-color: rgba(255, 93, 115, 0.45); }
.lp-kicker { font-size: 13px; color: var(--muted, #a3abc2); }
.lp-title { margin: 0; font-size: 26px; line-height: 1.25; }
.lp-hook { margin: 0; font-size: 16px; line-height: 1.5; color: var(--muted, #a3abc2); }
.lp-safe { margin: 0; font-size: 14px; line-height: 1.5; padding: 10px 12px; border-radius: 10px; background: rgba(61, 220, 151, 0.08); color: var(--text, #eef1f8); }
.lp-look-k { font-size: 13px; color: var(--accent, #8b7cff); font-weight: 600; }
.lp-look.story { border-color: rgba(255, 200, 87, 0.35); }
.lp-look.story .lp-look-k { color: var(--gold, #ffc857); }
.lp-look.story .lp-text { font-family: Georgia, "Iowan Old Style", "Palatino Linotype", serif; font-size: 19px; line-height: 1.7; }
.lp-look.picture { border-color: var(--accent-soft, rgba(139, 124, 255, 0.4)); }
.lp-look.memory { border-color: rgba(61, 220, 151, 0.4); }
.lp-look.memory .lp-look-k { color: var(--ok, #3ddc97); }
.lp-cue { font-size: 28px; font-weight: 700; line-height: 1.25; letter-spacing: .01em; text-align: center; padding: 14px 10px; border-radius: 12px; background: rgba(61, 220, 151, 0.08); }
.lp-pairs { display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); gap: 8px 12px; align-items: center; }
.lp-pairs-h { font-size: 12.5px; color: var(--dim, #6f7891); }
.lp-pair { display: contents; }
.lp-pair > span:not(.lp-pair-arrow) { padding: 10px 12px; border-radius: 10px; background: rgba(148, 163, 214, 0.07); font-size: 15px; line-height: 1.45; min-width: 0; overflow-wrap: anywhere; }
.lp-pair > span:last-child { background: var(--accent-soft, rgba(139, 124, 255, 0.12)); }
.lp-pair-arrow { color: var(--accent, #8b7cff); font-size: 18px; text-align: center; }
.lp-meta { margin: 0; font-size: 13px; color: var(--dim, #6f7891); }
.lp-text, .lp-q { font-size: 18px; line-height: 1.6; }
.lp-options { display: flex; flex-direction: column; gap: 10px; }
.lp-opt { display: flex; gap: 12px; align-items: center; text-align: left; padding: 14px 16px; border-radius: 12px; border: 2px solid rgba(148, 163, 214, 0.18);
  background: rgba(148, 163, 214, 0.05); color: inherit; font: inherit; font-size: 16px; cursor: pointer; transition: transform .08s, border-color .15s, background .15s; }
.lp-opt:hover:not(:disabled) { border-color: var(--accent, #8b7cff); }
.lp-opt:active:not(:disabled) { transform: scale(.98); }
.lp-opt.right { border-color: #3ddc97; background: rgba(61, 220, 151, 0.12); }
.lp-opt.wrong { border-color: #ff5d73; background: rgba(255, 93, 115, 0.1); animation: lp-shake .3s; }
.lp-opt.out { opacity: .45; }
.lp-opt.half { flex: 1; justify-content: center; font-weight: 600; }
@keyframes lp-shake { 0%, 100% { transform: none; } 25% { transform: translateX(-5px); } 75% { transform: translateX(5px); } }
.lp-key { flex: none; width: 24px; height: 24px; border-radius: 7px; display: grid; place-items: center; font-size: 12px; background: rgba(148, 163, 214, 0.12); color: var(--muted, #a3abc2); }
.lp-say { padding: 12px 14px; border-radius: 12px; line-height: 1.5; font-size: 15px; }
.lp-say.right { background: rgba(61, 220, 151, 0.1); }
.lp-say.wrong { background: rgba(255, 93, 115, 0.08); }
.lp-row { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
.lp-go { align-self: flex-end; padding: 12px 26px; font-size: 16px; border-radius: 12px; }
.lp-input { flex: 1; min-width: 0; padding: 12px 14px; font-size: 18px; border-radius: 12px; border: 2px solid rgba(148, 163, 214, 0.2); background: rgba(148, 163, 214, 0.05); color: inherit; }
.lp-order { display: flex; flex-direction: column; gap: 12px; }
.lp-slots { list-style: none; margin: 0; padding: 12px; border-radius: 12px; border: 2px dashed rgba(148, 163, 214, 0.2); min-height: 56px; display: flex; flex-direction: column; gap: 8px; }
.lp-slots button { display: flex; gap: 10px; align-items: center; width: 100%; text-align: left; background: var(--accent-soft, rgba(139, 124, 255, 0.1)); border: 2px solid transparent; border-radius: 10px; padding: 10px 12px; color: inherit; font: inherit; cursor: pointer; }
.lp-slots li.right button { border-color: #3ddc97; }
.lp-slots li.wrong button { border-color: #ff5d73; }
.lp-hint { color: var(--dim, #6f7891); font-size: 14px; }
.lp-pool { display: flex; flex-direction: column; gap: 8px; }
.lp-end { align-items: center; text-align: center; }
.lp-stars { font-size: 44px; letter-spacing: 6px; }
.lp-stars span { color: rgba(148, 163, 214, 0.25); display: inline-block; }
.lp-stars span.on { color: #ffc857; animation: lp-pop .45s both; }
@keyframes lp-pop { from { transform: scale(0); } 70% { transform: scale(1.3); } to { transform: scale(1); } }
`;
