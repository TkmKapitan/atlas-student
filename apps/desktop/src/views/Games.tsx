import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, type BlitzItem, type GamePack, type GapItem, type MatchPair, type UseTermAnswer } from '../api.ts';
import { MathText } from '../math.tsx';
import { t, type Key } from '../i18n.ts';
import { useCourseScope } from '../scope.tsx';
import { play, runPitch } from '../sound.ts';

/**
 * Games: the student's own cards, played — in every course, because they are made from what the
 * student already has. No model is waited for while playing; only "use it in a sentence of your
 * own" asks the AI, and it answers as a guide (what works, the one thing to fix, a hint).
 *
 * Every answer goes into the day's record like a bite, so games count towards the day's quests.
 */

type Mode = 'menu' | 'match' | 'blitz' | 'context';
type Notify = (text: string, danger?: boolean) => void;

const BEST = 'atlas.games.best.';
const readBest = (mode: Mode): number => {
  try {
    return Number(localStorage.getItem(BEST + mode) ?? 0) || 0;
  } catch {
    return 0;
  }
};
const keepBest = (mode: Mode, score: number): boolean => {
  if (score <= readBest(mode)) return false;
  try {
    localStorage.setItem(BEST + mode, String(score));
  } catch {
    /* kept for this session only */
  }
  return true;
};

const ref = (): string => crypto.randomUUID().replace(/-/g, '');
const shuffle = <T,>(items: readonly T[]): T[] => {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
};

function record(kind: 'gap' | 'match' | 'use' | 'statement', item: { id: string; nodeId: string | null; course: string | null }, label: string, correct: boolean, ms?: number): void {
  void api
    .answerBite({ kind, ref: item.id, nodeId: item.nodeId, label: label.slice(0, 300) || '—', course: item.course, correct, ms: ms === undefined ? undefined : Math.min(600_000, Math.round(ms)), clientRef: ref() })
    .catch(() => undefined);
}

const clock = (ms: number): string => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

const MIN: Record<Exclude<Mode, 'menu'>, number> = { match: 3, blitz: 5, context: 1 };

export function Games({ notify }: { notify: Notify }) {
  const [course] = useCourseScope();
  const [pack, setPack] = useState<GamePack | null>(null);
  const [mode, setMode] = useState<Mode>('menu');
  const [round, setRound] = useState(0);

  const load = useCallback(() => {
    api
      .games(course)
      .then(setPack)
      .catch((e: unknown) => notify(e instanceof ApiError ? e.message : String(e), true));
  }, [course, notify]);

  useEffect(load, [load]);
  // Another course chosen mid-round: its cards are another board, so the round ends here rather
  // than going on with the old one's progress (or ending at once with a best it never earned).
  useEffect(() => setMode('menu'), [course]);

  const play = (next: Mode) => {
    setRound((r) => r + 1);
    setMode(next);
  };
  const back = () => {
    setMode('menu');
    load();
  };

  if (!pack) return null;

  if (mode === 'match') return <MatchGame key={round} pairs={pack.pairs} onAgain={() => play('match')} onBack={back} />;
  if (mode === 'blitz') return <BlitzGame key={round} items={pack.blitz} onAgain={() => play('blitz')} onBack={back} />;
  if (mode === 'context') return <ContextGame key={round} items={pack.gaps} notify={notify} onAgain={() => play('context')} onBack={back} />;

  const tiles: { mode: Exclude<Mode, 'menu'>; name: Key; what: Key; count: string; have: number; glyph: string }[] = [
    { mode: 'match', name: 'games.match', what: 'games.match.what', count: t('games.count.pairs', { n: pack.pairs.length }), have: pack.pairs.length, glyph: '⇄' },
    { mode: 'blitz', name: 'games.blitz', what: 'games.blitz.what', count: t('games.count.statements', { n: pack.blitz.length }), have: pack.blitz.length, glyph: '⚡' },
    { mode: 'context', name: 'games.context', what: 'games.context.what', count: t('games.count.sentences', { n: pack.gaps.length }), have: pack.gaps.length, glyph: '❝' },
  ];
  const nothing = pack.pairs.length === 0 && pack.blitz.length === 0 && pack.gaps.length === 0;

  return (
    <div className="games">
      {nothing && <p className="games-empty">{t('games.emptyCards')}</p>}

      <div className="games-tiles">
        {tiles.map((tile) => {
          const ready = tile.have >= MIN[tile.mode];
          const best = readBest(tile.mode);
          return (
            <article key={tile.mode} className={`game-tile ${tile.mode}${ready ? '' : ' waiting'}`}>
              <span className="game-glyph" aria-hidden="true">{tile.glyph}</span>
              <h3>{t(tile.name)}</h3>
              <p>{t(tile.what)}</p>
              <div className="game-tile-foot">
                <span className="game-count">{tile.count}</span>
                {best > 0 && <span className="game-best">★ {t('games.best', { score: best })}</span>}
              </div>
              {ready ? (
                <button className="btn primary game-go" onClick={() => play(tile.mode)}>
                  {t('games.play')}
                </button>
              ) : (
                <p className="game-wait">{tile.mode === 'context' && pack.pairs.length > 0 ? t('games.writing') : t('games.notEnough', { n: MIN[tile.mode] })}</p>
              )}
            </article>
          );
        })}
      </div>
    </div>
  );
}

// --- the end of a round -------------------------------------------------------------------------------

function RoundEnd({ mode, score, lines, children, onAgain, onBack }: { mode: Mode; score: number; lines: [string, string][]; children?: React.ReactNode; onAgain: () => void; onBack: () => void }) {
  const [best] = useState(() => keepBest(mode, score));
  useEffect(() => play('done'), []);
  return (
    <div className="game-end" role="status">
      <p className="game-end-title">{t('games.done')}</p>
      <p className="game-end-score">{score}</p>
      {best && <p className="game-end-best">★ {t('games.newBest')}</p>}
      <dl className="game-end-lines">
        {lines.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {children}
      <div className="row" style={{ gap: 8, justifyContent: 'center' }}>
        <button className="btn primary" onClick={onAgain} autoFocus>
          {t('games.again')}
        </button>
        <button className="btn" onClick={onBack}>
          {t('games.choose')}
        </button>
      </div>
    </div>
  );
}

function GameBar({ title, onBack, children }: { title: Key; onBack: () => void; children?: React.ReactNode }) {
  return (
    <div className="game-bar">
      <button className="btn small" onClick={onBack}>
        ← {t('games.choose')}
      </button>
      <strong>{t(title)}</strong>
      <div className="game-bar-right">{children}</div>
    </div>
  );
}

// --- match ----------------------------------------------------------------------------------------------

function MatchGame({ pairs, onAgain, onBack }: { pairs: readonly MatchPair[]; onAgain: () => void; onBack: () => void }) {
  const set = useMemo(() => shuffle(pairs).slice(0, 6), [pairs]);
  const answers = useMemo(() => shuffle(set), [set]);
  const [picked, setPicked] = useState<{ side: 'q' | 'a'; id: string } | null>(null);
  const [done, setDone] = useState<Set<string>>(new Set());
  const [missed, setMissed] = useState<Set<string>>(new Set());
  const [shake, setShake] = useState<string | null>(null);
  const [mistakes, setMistakes] = useState(0);
  const streak = useRef(0);
  const started = useRef(Date.now());
  const [now, setNow] = useState(Date.now());
  const finished = done.size === set.length;
  const [ended, setEnded] = useState<number | null>(null);

  useEffect(() => {
    if (finished) {
      setEnded(Date.now() - started.current);
      return;
    }
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [finished]);

  const choose = (side: 'q' | 'a', id: string) => {
    if (done.has(id)) return;
    if (!picked || picked.side === side) {
      setPicked({ side, id });
      return;
    }
    const pair = set.find((p) => p.id === id)!;
    if (picked.id === id) {
      setDone((d) => new Set(d).add(id));
      record('match', pair, pair.prompt, !missed.has(id));
      streak.current += 1;
      // The last pair is answered by the round's own end sound.
      if (done.size + 1 < set.length) play('right', { pitch: runPitch(streak.current) });
    } else {
      streak.current = 0;
      setMistakes((m) => m + 1);
      setMissed((m) => new Set(m).add(picked.id).add(id));
      setShake(`${picked.side}:${picked.id}|${side}:${id}`);
      window.setTimeout(() => setShake(null), 420);
    }
    setPicked(null);
  };

  if (ended !== null) {
    const seconds = Math.round(ended / 1000);
    const score = Math.max(10, 1000 - seconds * 8 - mistakes * 60);
    return <RoundEnd mode="match" score={score} lines={[[t('games.time'), clock(ended)], [t('games.mistakes'), String(mistakes)]]} onAgain={onAgain} onBack={onBack} />;
  }

  const shaking = (side: 'q' | 'a', id: string) => shake?.includes(`${side}:${id}`) ?? false;
  const cell = (side: 'q' | 'a', p: MatchPair) => (
    <button
      key={`${side}${p.id}`}
      className={`match-cell${done.has(p.id) ? ' done' : ''}${picked?.side === side && picked.id === p.id ? ' picked' : ''}${shaking(side, p.id) ? ' shake' : ''}`}
      onClick={() => choose(side, p.id)}
      disabled={done.has(p.id)}
    >
      <MathText text={side === 'q' ? p.prompt : p.answer} />
    </button>
  );

  return (
    <div className="game">
      <GameBar title="games.match" onBack={onBack}>
        <span className="game-pill">{t('games.of', { a: done.size, b: set.length })}</span>
        <span className="game-pill mono">{clock(now - started.current)}</span>
      </GameBar>
      <p className="game-lead">{t('games.matchTitle')}</p>
      <div className="match-board">
        <div className="match-col">{set.map((p) => cell('q', p))}</div>
        <div className="match-col">{answers.map((p) => cell('a', p))}</div>
      </div>
    </div>
  );
}

// --- blitz ----------------------------------------------------------------------------------------------

const BLITZ_MS = 60_000;

function BlitzGame({ items, onAgain, onBack }: { items: readonly BlitzItem[]; onAgain: () => void; onBack: () => void }) {
  const deck = useMemo(() => shuffle(items), [items]);
  const [at, setAt] = useState(0);
  const [score, setScore] = useState(0);
  const [combo, setCombo] = useState(0);
  const [right, setRight] = useState(0);
  const [misses, setMisses] = useState<BlitzItem[]>([]);
  const [flash, setFlash] = useState<{ ok: boolean; why: string | null; key: number } | null>(null);
  const started = useRef(Date.now());
  const shown = useRef(Date.now());
  const [left, setLeft] = useState(BLITZ_MS);
  const over = left <= 0 || at >= deck.length;

  useEffect(() => {
    if (over) return;
    const timer = window.setInterval(() => setLeft(Math.max(0, BLITZ_MS - (Date.now() - started.current))), 100);
    return () => window.clearInterval(timer);
  }, [over]);

  const multiplier = Math.min(5, 1 + Math.floor(combo / 3));

  const answer = useCallback(
    (said: boolean) => {
      if (over) return;
      const item = deck[at]!;
      const ok = said === item.truth;
      record('statement', item, item.statement, ok, Date.now() - shown.current);
      shown.current = Date.now();
      if (ok) {
        // The last card's right answer is said by the round's own end sound.
        if (at + 1 < deck.length) play('right', { pitch: runPitch(combo + 1) });
        setScore((s) => s + 10 * multiplier);
        setCombo((c) => c + 1);
        setRight((r) => r + 1);
      } else {
        setCombo(0);
        setMisses((m) => [...m, item]);
      }
      setFlash({ ok, why: ok ? null : item.why, key: Date.now() });
      setAt((i) => i + 1);
    },
    [at, combo, deck, multiplier, over],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') answer(true);
      else if (e.key === 'ArrowRight') answer(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [answer]);

  if (over) {
    return (
      <RoundEnd mode="blitz" score={score} lines={[[t('games.score'), String(score)], [t('games.of', { a: right, b: at }), '✓']]} onAgain={onAgain} onBack={onBack}>
        {misses.length > 0 && (
          <div className="blitz-misses">
            <h4>{t('games.missed')}</h4>
            {misses.slice(0, 8).map((m) => (
              <div key={m.id} className="blitz-miss">
                <MathText text={m.statement} />
                <span className="muted small">
                  {m.truth ? t('games.true') : t('games.false')}
                  {m.why ? ' — ' : ''}
                  {m.why && <MathText text={m.why} />}
                </span>
              </div>
            ))}
          </div>
        )}
      </RoundEnd>
    );
  }

  const item = deck[at]!;
  const R = 26;
  const C = 2 * Math.PI * R;
  return (
    <div className="game">
      <GameBar title="games.blitz" onBack={onBack}>
        <span className={`game-pill combo${multiplier > 1 ? ' hot' : ''}`}>{t('games.combo', { n: multiplier })}</span>
        <span className="game-pill">{score}</span>
        <svg className="blitz-ring" viewBox="0 0 64 64" aria-label={clock(left)}>
          <circle cx="32" cy="32" r={R} className="blitz-ring-bg" />
          <circle cx="32" cy="32" r={R} className="blitz-ring-fg" strokeDasharray={C} strokeDashoffset={C * (1 - left / BLITZ_MS)} />
          <text x="32" y="37" textAnchor="middle">{Math.ceil(left / 1000)}</text>
        </svg>
      </GameBar>
      <div className="blitz-card" key={item.id}>
        <MathText text={item.statement} />
      </div>
      <div className="blitz-answers">
        <button className="btn blitz-true" onClick={() => answer(true)}>
          ← {t('games.true')}
        </button>
        <button className="btn blitz-false" onClick={() => answer(false)}>
          {t('games.false')} →
        </button>
      </div>
      <p className="game-hint">{t('games.keys')}</p>
      <div className="blitz-flash" aria-live="polite">
        {flash && (
          <span key={flash.key} className={flash.ok ? 'ok' : 'no'}>
            {flash.ok ? '✓' : '✗'} {flash.why && <MathText text={flash.why} />}
          </span>
        )}
      </div>
    </div>
  );
}

// --- in context -----------------------------------------------------------------------------------------

function Sentence({ text, fill, state }: { text: string; fill: string | null; state: 'open' | 'right' | 'wrong' }) {
  const [before, after] = text.split('___');
  return (
    <p className="ctx-sentence">
      <MathText text={before ?? ''} />
      <span className={`ctx-gap ${state}`}>{fill ?? '   '}</span>
      <MathText text={after ?? ''} />
    </p>
  );
}

function ContextGame({ items, notify, onAgain, onBack }: { items: readonly GapItem[]; notify: Notify; onAgain: () => void; onBack: () => void }) {
  const deck = useMemo(() => shuffle(items).slice(0, 10), [items]);
  const [at, setAt] = useState(0);
  const [chosen, setChosen] = useState<string | null>(null);
  const [right, setRight] = useState(0);
  const [own, setOwn] = useState('');
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<UseTermAnswer | null>(null);
  const shown = useRef(Date.now());
  const onBoard = useRef(0);

  if (at >= deck.length) {
    return <RoundEnd mode="context" score={right * 100} lines={[[t('games.score'), t('games.of', { a: right, b: deck.length })]]} onAgain={onAgain} onBack={onBack} />;
  }

  const item = deck[at]!;
  const ok = chosen === item.term;
  // The sentence on the board now: a verdict that comes back after Next belongs to the one before.
  onBoard.current = at;
  const pick = (choice: string) => {
    if (chosen) return;
    setChosen(choice);
    if (choice === item.term) {
      setRight((r) => r + 1);
      play('right');
    }
    record('gap', item, item.term, choice === item.term, Date.now() - shown.current);
  };
  const check = async () => {
    if (own.trim().length < 3) return;
    setBusy(true);
    try {
      const mine = at;
      const answer = await api.useTerm({ term: item.term, sentence: own.trim(), context: item.sentence.replace('___', item.term) });
      record('use', item, item.term, answer.verdict === 'right');
      if (onBoard.current !== mine) return;
      setReply(answer);
      if (answer.verdict === 'right') play('right');
      else if (answer.verdict === 'almost') play('partly');
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    } finally {
      setBusy(false);
    }
  };
  const next = () => {
    setAt((i) => i + 1);
    setChosen(null);
    setOwn('');
    setReply(null);
    shown.current = Date.now();
  };

  return (
    <div className="game">
      <GameBar title="games.context" onBack={onBack}>
        <span className="game-pill">{t('games.of', { a: at + 1, b: deck.length })}</span>
        {item.course && <span className="game-pill">{item.course}</span>}
      </GameBar>
      <p className="game-lead">{t('games.fillGap')}</p>
      <Sentence text={item.sentence} fill={chosen ? item.term : null} state={chosen === null ? 'open' : ok ? 'right' : 'wrong'} />
      <div className="ctx-choices">
        {item.choices.map((c) => (
          <button
            key={c}
            className={`btn ctx-choice${chosen === null ? '' : c === item.term ? ' right' : c === chosen ? ' wrong' : ' dim'}`}
            onClick={() => pick(c)}
            disabled={chosen !== null}
          >
            {c}
          </button>
        ))}
      </div>

      {chosen !== null && (
        <div className="ctx-after" aria-live="polite">
          {!ok && <p className="ctx-was">{t('games.wrongWas', { term: item.term })}</p>}
          {item.why && <p className="muted small"><MathText text={item.why} /></p>}

          <label className="ctx-use">
            <span>{t('games.useIt', { term: item.term })}</span>
            <small className="muted">{t('games.useItHint')}</small>
            <textarea value={own} onChange={(e) => setOwn(e.target.value)} rows={2} maxLength={500} disabled={busy || reply !== null} />
          </label>
          {reply && (
            <div className={`ctx-reply ${reply.verdict}`}>
              <strong>{t(`games.verdict.${reply.verdict}` as Key)}</strong>
              <MathText text={reply.note} />
              {reply.example && (
                <p className="small">
                  <span className="muted">{t('games.example')}: </span>
                  <MathText text={reply.example} />
                </p>
              )}
            </div>
          )}
          <div className="row" style={{ gap: 8 }}>
            {reply === null && (
              <button className="btn" onClick={() => void check()} disabled={busy || own.trim().length < 3}>
                {busy ? t('games.checking') : t('games.check')}
              </button>
            )}
            <button className="btn primary" onClick={next} autoFocus>
              {t('games.next')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
