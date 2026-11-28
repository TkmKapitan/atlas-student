/**
 * Puzzles: new ones found every few hours — problems in the style of Codeforces 800–1400, their
 * mathematics only, from AtCoder and Stack Exchange — and ATLAS's own classics underneath.
 *
 * Answer in your own words: a number is checked exactly, an explanation by a model that nudges
 * rather than tells. A found puzzle has a few concrete cases from its source's own examples,
 * checked exactly. Hints one at a time; "Tell me" shows the answer and the source's own solution.
 * "Not my kind" sets one aside — too easy or too hard moves what comes next.
 */

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type PuzzleDropReason, type PuzzleView, type PuzzlesView } from '../api.ts';
import { Card, Empty, Pill } from '../ui.tsx';
import { MathText } from '../math.tsx';
import { t } from '../i18n.ts';

const STARS = ['', '★', '★★', '★★★'];

const DROP: { reason: PuzzleDropReason; label: string }[] = [
  { reason: 'too_easy', label: 'Too easy' },
  { reason: 'too_hard', label: 'Too hard' },
  { reason: 'programming', label: 'A programming problem' },
  { reason: 'not_my_kind', label: 'Not my kind' },
];

/** "≈ CF 1200", or the stars of a classic. */
export function puzzleLevelLabel(p: PuzzleView): string {
  if (p.rating !== null) return `≈ CF ${p.rating}${p.ratingBasis === 'estimated' ? ' (estimated)' : ''}`;
  return p.difficulty ? STARS[p.difficulty]! : '';
}

export function Puzzles({ notify }: { notify: (text: string, danger?: boolean) => void }) {
  const [view, setView] = useState<PuzzlesView | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [looking, setLooking] = useState(false);
  const [showClassics, setShowClassics] = useState(false);

  const load = useCallback(async () => {
    try {
      setView(await api.puzzles());
    } catch (e) {
      notify(e instanceof ApiError ? e.message : 'Could not read the puzzles.', true);
    }
  }, [notify]);

  useEffect(() => {
    void load();
  }, [load]);

  const lookNow = async () => {
    setLooking(true);
    try {
      const r = await api.refreshPuzzles();
      notify(r.line);
      await load();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : 'Could not look for new puzzles.', true);
    } finally {
      setLooking(false);
    }
  };

  if (view === null) return <Card title={t('puzzles.puzzles')}><Empty>{t('puzzles.reading')}</Empty></Card>;
  const all = [...view.fresh, ...view.yours, ...view.classics];
  const current = all.find((p) => p.id === openId) ?? view.today;

  const chip = (p: PuzzleView) => (
    <button
      key={p.id}
      className={`btn sm${p.id === current?.id ? ' primary' : ' ghost'}`}
      title={`${p.sourceLabel} · ${p.category} · ${puzzleLevelLabel(p)}`}
      onClick={() => setOpenId(p.id)}
    >
      {p.state === 'solved' ? '✓ ' : p.state === 'revealed' ? '◦ ' : ''}
      {p.title}
      {p.rating !== null ? <span className="muted"> · {p.rating}</span> : null}
    </button>
  );

  return (
    <>
      {current ? (
        <PuzzleCard
          key={current.id}
          puzzle={current}
          today={current.id === view.today?.id}
          notify={notify}
          reload={load}
          onDropped={() => setOpenId(null)}
        />
      ) : (
        <Card title={t('puzzles.puzzles')}><Empty>{t('puzzles.nothing_open_look_for_new')}</Empty></Card>
      )}

      <Card title={`New · ${view.fresh.length}`}>
        <p className="small muted" style={{ marginTop: 0 }}>
          Problems in the style of Codeforces {view.band.min}–{view.band.max}, mathematics only — AtCoder tasks with their
          official editorials, and Stack Exchange puzzles with an accepted answer. Chosen around ≈ {view.level}; “too easy”
          and “too hard” move it. {view.feed.line}
        </p>
        <div className="row wrap" style={{ gap: 6 }}>
          {view.fresh.length === 0 ? <span className="small muted">{t('puzzles.none_waiting')}</span> : view.fresh.map(chip)}
        </div>
        <div className="row" style={{ marginTop: 10 }}>
          <button className="btn sm" disabled={looking} onClick={() => void lookNow()}>
            {looking ? t('puzzles.looking_a_minute_or_two') : t('puzzles.find_new_puzzles_now')}
          </button>
        </div>
      </Card>

      {view.yours.length > 0 && (
        <Card title={`Yours · ${view.solved} solved, ${view.revealed} shown`}>
          <div className="row wrap" style={{ gap: 6 }}>{view.yours.map(chip)}</div>
        </Card>
      )}

      <Card title={`Classics · ${view.classics.length}`}>
        {showClassics ? (
          <div className="row wrap" style={{ gap: 6 }}>{view.classics.map(chip)}</div>
        ) : (
          <button className="btn sm ghost" onClick={() => setShowClassics(true)}>
            {t('puzzles.show_the_classics_the_thousand')}
          </button>
        )}
      </Card>
    </>
  );
}

function PuzzleCard({
  puzzle,
  today,
  notify,
  reload,
  onDropped,
}: {
  puzzle: PuzzleView;
  today: boolean;
  notify: (text: string, danger?: boolean) => void;
  reload: () => Promise<void>;
  onDropped: () => void;
}) {
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState(false);
  const [mark, setMark] = useState<{ verdict: string; feedback: string } | null>(
    puzzle.lastFeedback ? { verdict: '', feedback: puzzle.lastFeedback } : null,
  );
  const [confirmTell, setConfirmTell] = useState(false);
  const [showOriginal, setShowOriginal] = useState(false);
  const [dropping, setDropping] = useState(false);
  const [caseAnswers, setCaseAnswers] = useState<string[]>(() => puzzle.cases.map(() => ''));
  const [caseMarks, setCaseMarks] = useState<(boolean | null)[]>(() => puzzle.cases.map(() => null));

  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await work();
      await reload();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : 'That did not work.', true);
    } finally {
      setBusy(false);
    }
  };

  const check = () =>
    act(async () => {
      const r = await api.checkPuzzle(puzzle.id, answer.trim());
      setMark({ verdict: r.verdict, feedback: r.feedback });
    });

  const checkCase = (index: number) =>
    act(async () => {
      const r = await api.checkPuzzleCase(puzzle.id, index, caseAnswers[index]!.trim());
      setCaseMarks((m) => m.map((x, i) => (i === index ? r.right : x)));
    });

  const drop = (reason: PuzzleDropReason) =>
    act(async () => {
      const r = await api.dropPuzzle(puzzle.id, reason);
      notify(reason === 'too_easy' || reason === 'too_hard' ? `Set aside — the next ones come at ≈ ${r.level}.` : 'Set aside.');
      onDropped();
    });

  const done = puzzle.state !== 'open';
  const found = puzzle.source !== 'atlas';

  return (
    <Card title={`${today ? 'Puzzle of the day · ' : ''}${puzzle.title}`}>
      <div className="row wrap small muted" style={{ marginBottom: 8, gap: 8 }}>
        <Pill>{puzzle.sourceLabel}</Pill>
        <Pill>{puzzle.category}</Pill>
        <span>{puzzleLevelLabel(puzzle)}</span>
        {puzzle.attempts > 0 && <span>{puzzle.attempts} tr{puzzle.attempts === 1 ? 'y' : 'ies'}</span>}
        {puzzle.state === 'solved' && <Pill tone="ok">{t('puzzles.solved')}</Pill>}
        {puzzle.state === 'revealed' && <Pill>{t('puzzles.shown')}</Pill>}
      </div>

      <p className="exam-prompt"><MathText text={puzzle.text} /></p>

      {found && puzzle.original && (
        <p className="small">
          <button className="btn sm ghost" onClick={() => setShowOriginal((s) => !s)}>
            {showOriginal ? t('puzzles.hide_the_problem_as_published') : t('puzzles.the_problem_as_published')}
          </button>
          {puzzle.url && (
            <>
              {' '}
              <a href={puzzle.url} target="_blank" rel="noreferrer noopener">{t('puzzles.open_at_the_source')}</a>
            </>
          )}
        </p>
      )}
      {showOriginal && puzzle.original && (
        <div className="banner small" style={{ whiteSpace: 'pre-wrap', lineHeight: 1.55 }}>{puzzle.original}</div>
      )}

      {puzzle.cases.length > 0 && (
        <div style={{ marginTop: 10 }}>
          <div className="small muted" style={{ marginBottom: 4 }}>{t('puzzles.try_a_case_first_checked')}</div>
          {puzzle.cases.map((c, i) => (
            <div key={i} className="row wrap" style={{ gap: 8, alignItems: 'center', marginBottom: 6 }}>
              <span className="small" style={{ flex: '1 1 260px' }}>{c.ask}</span>
              {done ? (
                <strong className="small"><MathText text={c.answer} /></strong>
              ) : (
                <>
                  <input
                    className="input"
                    style={{ width: 120 }}
                    value={caseAnswers[i] ?? ''}
                    onChange={(e) => setCaseAnswers((a) => a.map((x, j) => (j === i ? e.target.value : x)))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && (caseAnswers[i] ?? '').trim()) void checkCase(i);
                    }}
                  />
                  <button className="btn sm" disabled={busy || !(caseAnswers[i] ?? '').trim()} onClick={() => void checkCase(i)}>{t('puzzles.check')}</button>
                  {caseMarks[i] === true && <Pill tone="ok">{t('puzzles.right')}</Pill>}
                  {caseMarks[i] === false && <Pill tone="warn">{t('puzzles.not_that')}</Pill>}
                </>
              )}
            </div>
          ))}
        </div>
      )}

      {puzzle.hints.map((h, i) => (
        <p key={i} className="small"><strong>Hint {i + 1}.</strong> {h}</p>
      ))}

      {!done && (
        <>
          <textarea
            className="input"
            rows={3}
            style={{ width: '100%' }}
            placeholder={found ? t('puzzles.your_answer_the_formula_or') : t('puzzles.your_answer_a_number_or')}
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
          />
          <div className="row wrap" style={{ gap: 8, marginTop: 8 }}>
            <button className="btn sm primary" disabled={busy || answer.trim().length === 0} onClick={() => void check()}>
              {busy ? t('puzzles.checking') : t('puzzles.check_2')}
            </button>
            <button className="btn sm" disabled={busy || puzzle.hintsLeft === 0} onClick={() => void act(() => api.puzzleHint(puzzle.id))}>
              {puzzle.hintsLeft === 0 ? t('puzzles.no_hints_left') : `Hint (${puzzle.hintsLeft} left)`}
            </button>
            {confirmTell ? (
              <>
                <span className="small muted">{t('puzzles.show_the_answer')}</span>
                <button className="btn sm" onClick={() => void act(() => api.revealPuzzle(puzzle.id))}>{t('puzzles.yes_tell_me')}</button>
                <button className="btn sm ghost" onClick={() => setConfirmTell(false)}>{t('puzzles.not_yet')}</button>
              </>
            ) : (
              <button className="btn sm ghost" disabled={busy} onClick={() => setConfirmTell(true)}>{t('puzzles.tell_me')}</button>
            )}
            {found && puzzle.attempts === 0 && (
              dropping ? (
                <>
                  {DROP.map((d) => (
                    <button key={d.reason} className="btn sm ghost" disabled={busy} onClick={() => void drop(d.reason)}>{d.label}</button>
                  ))}
                  <button className="btn sm ghost" onClick={() => setDropping(false)}>{t('puzzles.keep_it')}</button>
                </>
              ) : (
                <button className="btn sm ghost" disabled={busy} onClick={() => setDropping(true)}>{t('puzzles.not_for_me')}</button>
              )
            )}
          </div>
        </>
      )}

      {mark && !done && (
        <div className={`banner${mark.verdict === 'right' ? ' ok' : mark.verdict === 'close' ? ' warn' : ''}`} style={{ marginTop: 10 }}>
          {mark.verdict === 'close' ? t('puzzles.close') : mark.verdict === 'wrong' ? t('puzzles.not_yet_2') : ''}<MathText text={mark.feedback} />
        </div>
      )}

      {done && (
        <div style={{ marginTop: 10 }}>
          <p><strong>{t('puzzles.answer')}</strong> <MathText text={puzzle.answer} /></p>
          {found && <div className="small muted" style={{ marginBottom: 4 }}>{t('puzzles.the_solution_as_the_source')}</div>}
          <p className="small" style={{ lineHeight: 1.6, whiteSpace: 'pre-wrap' }}><MathText text={puzzle.solution} /></p>
        </div>
      )}

      {puzzle.credit && (
        <p className="small muted" style={{ marginBottom: 0 }}>
          {puzzle.credit}
          {puzzle.url && (
            <>
              {' · '}
              <a href={puzzle.url} target="_blank" rel="noreferrer noopener">{t('puzzles.source')}</a>
            </>
          )}
        </p>
      )}
    </Card>
  );
}
