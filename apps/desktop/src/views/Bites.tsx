import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, type BitePack, type BitesToday, type CardRow, type ReflexSkillView, type StatementBite } from '../api.ts';
import { Card, Empty } from '../ui.tsx';
import { Markdown } from '../markdown.tsx';
import { MathText } from '../math.tsx';
import { planBiteRun, biteRef, RUN_LENGTH, type BiteSlot } from '@atlas/kernel/bite-run';
import { reflexDrill, reflexCorrect, type ReflexItem } from '@atlas/kernel/reflex';
import { clozeFront, clozeFull } from '@atlas/kernel/cloze';
import { t } from '../i18n.ts';
import { useCourseScope } from '../scope.tsx';
import { play, runPitch } from '../sound.ts';

/**
 * Bites: a run of twelve quick things, each over in seconds, each marked on the spot.
 *
 * What a feed of short videos gets right — short, instant pay-off, the next one already there —
 * with the student's own course in it. What it gets wrong it does not copy: the run keeps its record
 * beside it (every bite, in order, right or wrong), every sixth bite asks again something from
 * earlier in the run, and the run ends at twelve with what was in it. Another run is one key away;
 * stopping is never a loss.
 *
 * Keys: ← false / → true; Space shows a card's answer, then ← didn't know / → knew it; 1–4 picks
 * a reflex's option; Enter goes on after a wrong answer (a right one goes on by itself).
 */

type Dealt =
  | { kind: 'card'; card: CardRow }
  | { kind: 'statement'; statement: StatementBite }
  | { kind: 'reflex'; skill: ReflexSkillView; item: ReflexItem; seed: number };

interface Answered {
  dealt: Dealt;
  label: string;
  correct: boolean;
  recap: boolean;
}

function labelOf(d: Dealt): string {
  const cut = (s: string) => (s.length > 90 ? `${s.slice(0, 88)}…` : s);
  if (d.kind === 'card') return cut(clozeFull(d.card.front).replace(/\s+/g, ' '));
  if (d.kind === 'statement') return cut(d.statement.statement);
  return `${d.skill.label}: ${cut(d.item.expression.replace(/\s+/g, ' '))}`;
}

function courseOf(d: Dealt): string | null {
  if (d.kind === 'card') return d.card.courseLabel;
  if (d.kind === 'statement') return d.statement.course;
  return d.skill.course;
}

export function Bites({ notify }: { notify: (text: string, danger?: boolean) => void }) {
  const [pack, setPack] = useState<BitePack | null>(null);
  const [today, setToday] = useState<BitesToday | null>(null);
  const [runSeed, setRunSeed] = useState(() => Math.floor(Math.random() * 2 ** 31));
  const [pos, setPos] = useState(0);
  const [log, setLog] = useState<Answered[]>([]);
  const [combo, setCombo] = useState(0);
  const [best, setBest] = useState(0);
  const [xpFloat, setXpFloat] = useState<{ n: number; key: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [course] = useCourseScope();
  const load = useCallback(async () => {
    try {
      const p = await api.bites(course);
      setPack(p);
      setToday(p.today);
      setPos(0);
      setLog([]);
      setCombo(0);
      setBest(0);
      setRunSeed(Math.floor(Math.random() * 2 ** 31));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  }, [course]);

  useEffect(() => {
    void load();
  }, [load]);

  // Reflexes the class has reached and that were drilled at least a little, or any reached.
  const reflexSkills = useMemo(() => (pack?.reflex ?? []).filter((s) => s.reach > 0), [pack]);

  const slots = useMemo<BiteSlot[]>(
    () => (pack ? planBiteRun({ cards: Math.min(pack.cards.length, 5), statements: pack.statements.length, reflex: reflexSkills.length > 0 ? 4 : 0 }, runSeed) : []),
    [pack, reflexSkills, runSeed],
  );

  const dealt = useMemo<(Dealt | null)[]>(() => {
    if (!pack) return [];
    return slots.map((slot, i) => {
      if (slot.kind === 'card') {
        const card = pack.cards[slot.index];
        return card ? { kind: 'card', card } : null;
      }
      if (slot.kind === 'statement') {
        const statement = pack.statements[slot.index];
        return statement ? { kind: 'statement', statement } : null;
      }
      if (slot.kind === 'reflex') {
        const skill = reflexSkills[(slot.index + runSeed) % reflexSkills.length];
        if (!skill) return null;
        const seed = (runSeed + i * 7919) % 2 ** 31;
        const item = reflexDrill(skill.skill, skill.level, seed, 1, skill.reach)[0];
        return item ? { kind: 'reflex', skill, item, seed } : null;
      }
      return null;
    });
  }, [pack, slots, reflexSkills, runSeed]);

  const next = useCallback(() => setPos((p) => p + 1), []);

  const slot = slots[pos];
  const recapOf = slot?.kind === 'recap' ? slot.of : null;
  const current: Dealt | null = slot ? (recapOf !== null ? dealt[recapOf] ?? null : dealt[pos] ?? null) : null;
  const finished = pack !== null && (pos >= slots.length || slots.length === 0);

  const record = async (d: Dealt, correct: boolean, ms: number, recap: boolean) => {
    const label = labelOf(d);
    setLog((l) => [...l, { dealt: d, label, correct, recap }]);
    if (correct) play('right', { pitch: runPitch(combo + 1) });
    setCombo((c) => {
      const next = correct ? c + 1 : 0;
      setBest((b) => Math.max(b, next));
      return next;
    });
    try {
      // A card's own schedule moves only the first time; a recap is the run's own question.
      if (!recap && d.kind === 'card') await api.reviewCard(d.card.id, correct ? 'good' : 'again', ms);
      if (!recap && d.kind === 'reflex') {
        await api.recordReflex({ skill: d.skill.skill, level: d.skill.level, seed: d.seed, reach: d.skill.reach, count: 1, answers: [{ index: 0, response: correct ? d.item.answer : '', ms }] });
      }
      const ref = d.kind === 'card' ? d.card.id : d.kind === 'statement' ? d.statement.id : d.skill.skill;
      const nodeId = d.kind === 'card' ? d.card.nodeId : d.kind === 'statement' ? d.statement.nodeId : null;
      const r = await api.answerBite({ kind: recap ? 'recap' : d.kind, ref, nodeId, label, course: courseOf(d), correct, ms, clientRef: biteRef() });
      setToday(r.today);
      setXpFloat({ n: r.xp, key: Date.now() });
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    }
  };

  if (error) return <Empty>{error}</Empty>;
  if (!pack) return <Empty>{t('bites.loading')}</Empty>;

  const right = log.filter((a) => a.correct).length;

  return (
    <div className="bites">
      <div className="page-head">
        <div>
          <h1>{t('bites.bites')}</h1>
          <div className="page-sub">{t('bites.twelve_quick_ones_from_your')}</div>
        </div>
        {today && (
          <div className="bites-today">
            <strong>{today.count}</strong>{t('bites.todayLine', { goal: today.goal, right: today.right })}
          </div>
        )}
      </div>

      <div className="bites-layout">
        <div className="bites-stage">
          <div className="bites-progress">
            {slots.map((s, i) => (
              <i key={i} className={i < log.length ? (log[i]!.correct ? 'ok' : 'miss') : i === pos ? 'now' : s.kind === 'recap' ? 'recap' : ''} />
            ))}
          </div>
          <div className="bites-meta">
            <span>{Math.min(pos + 1, slots.length)} / {slots.length || RUN_LENGTH}</span>
            {combo >= 2 && <span className="bites-combo">{t('bites.in_a_row', { combo: combo })}</span>}
            {xpFloat && <span key={xpFloat.key} className="bites-xp">{t('bites.xp', { n: xpFloat.n })}</span>}
          </div>

          {finished ? (
            <RunEnd log={log} best={best} onAgain={() => void load()} empty={slots.length === 0} pack={pack} />
          ) : current ? (
            <Bite
              key={`${pos}-${runSeed}`}
              dealt={current}
              recap={recapOf !== null}
              onAnswered={(correct, ms) => void record(current, correct, ms, recapOf !== null)}
              onNext={next}
            />
          ) : (
            <Bite key={`${pos}-skip`} dealt={null} recap={false} onAnswered={() => undefined} onNext={next} />
          )}
        </div>

        <aside className="bites-side">
          <Card title={t('bites.this_run')}>
            {log.length === 0 ? (
              <p className="small muted" style={{ margin: 0 }}>{t('bites.what_you_answer_appears_here')}</p>
            ) : (
              <ol className="bites-log">
                {log.map((a, i) => (
                  <li key={i} className={a.correct ? 'ok' : 'miss'}>
                    <span className="mark">{a.correct ? '✓' : '✗'}</span>
                    <span className="what">{a.recap && <em>{t('bites.again')}{' '}</em>}<MathText text={a.label} /></span>
                  </li>
                ))}
              </ol>
            )}
            {log.length > 0 && <p className="small muted" style={{ marginBottom: 0 }}>{t('bites.of_right', { right: right, log: log.length })}</p>}
          </Card>
          {today && today.entries.length > log.length && (
            <Card title={t('bites.earlier_today')}>
              <ol className="bites-log dim">
                {today.entries.slice(log.length, log.length + 24).map((e, i) => (
                  <li key={i} className={e.correct ? 'ok' : 'miss'}>
                    <span className="mark">{e.correct ? '✓' : '✗'}</span>
                    <span className="what"><MathText text={e.label} /></span>
                  </li>
                ))}
              </ol>
            </Card>
          )}
        </aside>
      </div>
    </div>
  );
}

/**
 * One bite: shown, answered, marked. A right answer with nothing to read moves on by itself; a
 * wrong one, or any answer that comes with a why, waits for the student — the why flashing past in
 * under a second is the explanation nobody gets to read.
 */
function Bite({ dealt, recap, onAnswered, onNext }: { dealt: Dealt | null; recap: boolean; onAnswered: (correct: boolean, ms: number) => void; onNext: () => void }) {
  const shownAt = useRef(Date.now());
  const [revealed, setRevealed] = useState(false);
  const [result, setResult] = useState<{ correct: boolean; response?: string } | null>(null);
  const [typed, setTyped] = useState('');

  useEffect(() => {
    if (!dealt) onNext();
  }, [dealt, onNext]);

  const answer = (correct: boolean, response?: string) => {
    if (result) return;
    setResult(response === undefined ? { correct } : { correct, response });
    onAnswered(correct, Date.now() - shownAt.current);
  };

  const why = dealt?.kind === 'statement' ? dealt.statement.why : dealt?.kind === 'reflex' ? dealt.item.why : null;
  const lingers = typeof why === 'string' && why.trim().length > 0;

  // Right with nothing to read: on after a beat. Wrong, or a why to read: stays.
  useEffect(() => {
    if (!result?.correct || lingers) return;
    const t = window.setTimeout(onNext, dealt?.kind === 'card' ? 350 : 900);
    return () => window.clearTimeout(t);
  }, [result, onNext, dealt, lingers]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!dealt || (e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName))) return;
      if (result) {
        if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowRight') {
          e.preventDefault();
          onNext();
        }
        return;
      }
      if (dealt.kind === 'statement' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        answer((e.key === 'ArrowRight') === dealt.statement.truth);
      } else if (dealt.kind === 'card') {
        if (!revealed && (e.key === ' ' || e.key === 'Enter')) {
          e.preventDefault();
          setRevealed(true);
        } else if (revealed && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
          e.preventDefault();
          answer(e.key === 'ArrowRight');
        }
      } else if (dealt.kind === 'reflex' && dealt.item.kind === 'choice' && /^[1-4]$/.test(e.key)) {
        const option = dealt.item.options[Number(e.key) - 1];
        if (option) answer(reflexCorrect(dealt.item, option), option);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!dealt) return null;

  const tag = dealt.kind === 'card' ? t('bites.tag.card') : dealt.kind === 'statement' ? t('bites.tag.tf') : dealt.skill.label;
  const where = courseOf(dealt);

  return (
    <div className={`bite-card${result ? (result.correct ? ' right' : ' wrong') : ''}`}>
      <div className="bite-tag">
        {recap && <span className="bite-recap">{t('bites.again_from_this_run')}</span>}
        <span>{tag}</span>
        {where && <span className="muted">· {where}</span>}
      </div>

      {dealt.kind === 'statement' && (
        <>
          <div className="bite-body"><MathText text={dealt.statement.statement} /></div>
          {!result ? (
            <div className="bite-choices two">
              <button className="btn bite-false" onClick={() => answer(!dealt.statement.truth)}>{t('bites.false')}</button>
              <button className="btn bite-true" onClick={() => answer(dealt.statement.truth)}>{t('bites.true')}</button>
            </div>
          ) : (
            <div className="bite-verdict">
              <strong>{t('bites.itIsLine', { verdict: result.correct ? t('bites.right') : t('bites.not_quite'), truth: dealt.statement.truth ? t('bites.trueWord') : t('bites.falseWord') })}</strong>
              {dealt.statement.why && <div><MathText text={dealt.statement.why} /></div>}
            </div>
          )}
        </>
      )}

      {dealt.kind === 'card' && (
        <>
          <div className="bite-body"><MathText text={revealed ? clozeFull(dealt.card.front) : clozeFront(dealt.card.front)} /></div>
          {revealed && (
            <div className="bite-back">
              <Markdown source={dealt.card.back} math onOpenNote={() => undefined} onOpenTag={() => undefined} />
            </div>
          )}
          {!revealed ? (
            <div className="bite-choices"><button className="btn primary" onClick={() => setRevealed(true)}>{t('bites.show_answer_space')}</button></div>
          ) : !result ? (
            <div className="bite-choices two">
              <button className="btn bite-false" onClick={() => answer(false)}>{t('bites.didn_t_know')}</button>
              <button className="btn bite-true" onClick={() => answer(true)}>{t('bites.knew_it')}</button>
            </div>
          ) : null}
        </>
      )}

      {dealt.kind === 'reflex' && (
        <>
          <div className="small muted"><MathText text={dealt.item.prompt} /></div>
          <pre className="reflex-expression">{dealt.item.expression}</pre>
          {dealt.item.kind === 'choice' ? (
            <div className="bite-choices wrap">
              {dealt.item.options.map((o, i) => (
                <button
                  key={o}
                  className={`btn${result ? (o === dealt.item.answer ? ' primary' : o === result.response ? ' danger' : ' ghost') : ''}`}
                  disabled={result !== null}
                  onClick={() => answer(reflexCorrect(dealt.item, o), o)}
                >
                  <span className="mono small muted">{i + 1}</span> {o}
                </button>
              ))}
            </div>
          ) : (
            <div className="bite-choices">
              <input
                className="input"
                autoFocus
                value={typed}
                disabled={result !== null}
                onChange={(e) => setTyped(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && typed.trim()) answer(reflexCorrect(dealt.item, typed.trim()), typed.trim());
                }}
              />
              <button className="btn primary" disabled={result !== null || !typed.trim()} onClick={() => answer(reflexCorrect(dealt.item, typed.trim()), typed.trim())}>{t('bites.answer')}</button>
            </div>
          )}
          {result && (
            <div className="bite-verdict">
              <strong>{result.correct ? t('bites.right_2') : t('common.itIs', { answer: dealt.item.answer })}</strong> {dealt.item.why}
            </div>
          )}
        </>
      )}

      {result && (!result.correct || lingers) && (
        <div className="bite-choices"><button className="btn primary" autoFocus onClick={onNext}>{t('bites.next_enter')}</button></div>
      )}
    </div>
  );
}

function RunEnd({ log, best, onAgain, empty, pack }: { log: Answered[]; best: number; onAgain: () => void; empty: boolean; pack: BitePack }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter') onAgain();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onAgain]);

  if (empty) {
    return (
      <div className="bite-card">
        <div className="bite-body">{t('bites.nothing_to_bite_on_yet')}</div>
        <p className="muted">
          {pack.statements.length === 0
            ? t('bites.true_or_false_statements_are')
            : ''}
          {t('bites.noCardsDue')}
        </p>
      </div>
    );
  }
  const right = log.filter((a) => a.correct).length;
  const missed = log.filter((a) => !a.correct);
  return (
    <div className="bite-card end">
      <div className="bite-body">{t('bites.of_right', { right: right, log: log.length })}{best >= 3 ? t('bites.bestStreak', { best: best }) : ''}</div>
      {missed.length > 0 ? (
        <>
          <p className="small muted" style={{ marginBottom: 6 }}>{t('bites.worth_another_look')}</p>
          <ul className="bites-missed">
            {missed.map((a, i) => <li key={i}><MathText text={a.label} /></li>)}
          </ul>
        </>
      ) : (
        <p className="muted">{t('bites.a_clean_run')}</p>
      )}
      <div className="bite-choices"><button className="btn primary" autoFocus onClick={onAgain}>{t('bites.another_run_enter')}</button></div>
    </div>
  );
}
