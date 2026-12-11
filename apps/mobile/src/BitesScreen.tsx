import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { planBiteRun, biteRef, type BiteSlot } from '@atlas/kernel/bite-run';
import { reflexCorrect, reflexDrill, type ReflexItem } from '@atlas/kernel/reflex';
import { clozeFront, clozeFull } from '@atlas/kernel/cloze';
import { phone } from './store.ts';
import { dueNow, answer as answerCard, type PhoneCard } from './cards.ts';
import { biteStore, keepBite } from './bites.ts';
import { Card, Stale, useDesk } from './DeskScreens.tsx';
import { MathText } from './math.tsx';
import { Back, Masked, firstPicture } from './CardScreens.tsx';
import { t } from '../../desktop/src/i18n.ts';
import { scopedKey, scopedPath, useCourseScope } from './scope.tsx';

/**
 * Bites, in the hand: twelve quick ones, swiped. Right for true (or "knew it"), left for false.
 *
 * Works on the bus: cards are the phone's own, statements and the reflexes reached are what the
 * desk last handed over, reflex items are made here. The run's record stays on screen under the
 * card, and every sixth bite asks again something from earlier in the run.
 */

interface Statement {
  id: string;
  statement: string;
  truth: boolean;
  why: string | null;
  nodeId: string | null;
  topic: string | null;
  course: string | null;
}

interface Skill {
  skill: Parameters<typeof reflexDrill>[0];
  label: string;
  course: string;
  reach: number;
  level: 1 | 2 | 3;
}

interface Pack {
  statements: Statement[];
  reflex: Skill[];
  today: { count: number; right: number; goal: number };
}

type Dealt =
  | { kind: 'card'; card: PhoneCard }
  | { kind: 'statement'; statement: Statement }
  | { kind: 'reflex'; skill: Skill; item: ReflexItem; seed: number };

interface Answered {
  label: string;
  correct: boolean;
  recap: boolean;
}

const cut = (s: string) => (s.length > 80 ? `${s.slice(0, 78)}…` : s);

function labelOf(d: Dealt): string {
  if (d.kind === 'card') return cut(clozeFull(d.card.front).replace(/\s+/g, ' '));
  if (d.kind === 'statement') return cut(d.statement.statement);
  return `${d.skill.label}: ${cut(d.item.expression.replace(/\s+/g, ' '))}`;
}

export function BitesScreen() {
  const [course] = useCourseScope();
  const { data, at, message } = useDesk<Pack>(scopedPath('/api/mobile/bites', course), scopedKey('bites', course));
  const store = useSyncExternalStore(biteStore.subscribe, biteStore.get);
  const [seed, setSeed] = useState(() => Math.floor(Math.random() * 2 ** 31));
  const [pos, setPos] = useState(0);
  const [log, setLog] = useState<Answered[]>([]);
  const [combo, setCombo] = useState(0);

  // Fixed for the run: what was dealt does not shift under the student as answers come in.
  const [run, setRun] = useState<{ slots: BiteSlot[]; dealt: (Dealt | null)[] } | null>(null);

  const deal = useCallback(() => {
    const seen = new Set(biteStore.get().seen);
    const statements = [...(data?.statements ?? [])].sort((a, b) => Number(seen.has(a.id)) - Number(seen.has(b.id)));
    const cards = dueNow().slice(0, 5);
    const skills = (data?.reflex ?? []).filter((s) => s.reach > 0);
    const slots = planBiteRun({ cards: cards.length, statements: statements.length, reflex: skills.length > 0 ? 4 : 0 }, seed);
    const dealt = slots.map((slot, i): Dealt | null => {
      if (slot.kind === 'card') return cards[slot.index] ? { kind: 'card', card: cards[slot.index]! } : null;
      if (slot.kind === 'statement') return statements[slot.index] ? { kind: 'statement', statement: statements[slot.index]! } : null;
      if (slot.kind === 'reflex') {
        const skill = skills[(slot.index + seed) % skills.length];
        if (!skill) return null;
        const s = (seed + i * 7919) % 2 ** 31;
        const item = reflexDrill(skill.skill, skill.level, s, 1, skill.reach)[0];
        return item ? { kind: 'reflex', skill, item, seed: s } : null;
      }
      return null;
    });
    setRun({ slots, dealt });
  }, [data, seed]);

  useEffect(() => {
    if (run === null && data !== null) deal();
  }, [run, data, deal]);
  useEffect(() => {
    // Without the desk ever having answered, cards alone still make a run.
    if (run === null && data === null && message) deal();
  }, [run, data, message, deal]);

  const next = useCallback(() => setPos((p) => p + 1), []);

  const again = () => {
    setSeed(Math.floor(Math.random() * 2 ** 31));
    setRun(null);
    setPos(0);
    setLog([]);
    setCombo(0);
  };

  const record = (d: Dealt, correct: boolean, ms: number, recap: boolean) => {
    const label = labelOf(d);
    setLog((l) => [...l, { label, correct, recap }]);
    setCombo((c) => (correct ? c + 1 : 0));
    if (!recap && d.kind === 'card') answerCard(d.card, correct ? 'good' : 'again', ms);
    if (!recap && d.kind === 'reflex') {
      phone.queueDrill({ skill: d.skill.skill, level: d.skill.level, seed: d.seed, reach: d.skill.reach, count: 1, at: new Date().toISOString(), answers: [{ index: 0, response: correct ? d.item.answer : '', ms }] });
    }
    keepBite({
      kind: recap ? 'recap' : d.kind,
      ref: d.kind === 'card' ? d.card.id : d.kind === 'statement' ? d.statement.id : d.skill.skill,
      nodeId: d.kind === 'statement' ? d.statement.nodeId : null,
      label,
      course: d.kind === 'card' ? d.card.courseLabel : d.kind === 'statement' ? d.statement.course : d.skill.course,
      correct,
      ms,
      clientRef: biteRef(),
      answeredAt: new Date().toISOString(),
    });
  };

  if (!run) return <Card><p className="muted">{t('m_bites.dealing')}</p><Stale at={at} message={message} /></Card>;

  const slot = run.slots[pos];
  const recapOf = slot?.kind === 'recap' ? slot.of : null;
  const current = slot ? (recapOf !== null ? run.dealt[recapOf] : run.dealt[pos]) ?? null : null;
  const done = pos >= run.slots.length;
  const right = log.filter((a) => a.correct).length;
  const todayCount = (data?.today.count ?? 0) + store.queue.length;

  return (
    <div className="bites-m">
      <div className="bites-bar">
        {run.slots.map((s, i) => (
          <i key={i} className={i < log.length ? (log[i]!.correct ? 'ok' : 'miss') : i === pos ? 'now' : s.kind === 'recap' ? 'recap' : ''} />
        ))}
      </div>
      <div className="row small muted" style={{ justifyContent: 'space-between' }}>
        <span>{Math.min(pos + 1, run.slots.length)}/{run.slots.length}{combo >= 2 ? ` · ×${combo}` : ''}</span>
        <span>{t('m_bites.today', { todayCount: todayCount, goal: data?.today.goal ?? 36 })}</span>
      </div>

      {run.slots.length === 0 ? (
        <Card>
          <p>{t('m_bites.nothing_to_bite_on_yet')}</p>
          <p className="small muted">{t('m_bites.no_cards_are_due_and')}</p>
          <Stale at={at} message={message} />
        </Card>
      ) : done ? (
        <Card title={t('m_bites.rightOf', { right, n: log.length })}>
          {log.some((a) => !a.correct) ? (
            <>
              <p className="small muted">{t('m_bites.worth_another_look')}</p>
              <ul className="small">{log.filter((a) => !a.correct).map((a, i) => <li key={i}><MathText text={a.label} /></li>)}</ul>
            </>
          ) : (
            <p className="muted">{t('m_bites.a_clean_run')}</p>
          )}
          <button className="btn primary wide" onClick={again}>{t('m_bites.another_run')}</button>
        </Card>
      ) : current ? (
        <MobileBite key={`${seed}-${pos}`} dealt={current} recap={recapOf !== null} onAnswered={(c, ms) => record(current, c, ms, recapOf !== null)} onNext={next} />
      ) : (
        <Skip onNext={next} />
      )}

      {log.length > 0 && (
        <ol className="bites-log-m">
          {log.map((a, i) => (
            <li key={i} className={a.correct ? 'ok' : 'miss'}>
              <span>{a.correct ? '✓' : '✗'}</span> {a.recap && <em>{t('m_bites.again')}{' '}</em>}<MathText text={a.label} />
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function Skip({ onNext }: { onNext: () => void }) {
  useEffect(() => onNext(), [onNext]);
  return null;
}

function MobileBite({ dealt, recap, onAnswered, onNext }: { dealt: Dealt; recap: boolean; onAnswered: (correct: boolean, ms: number) => void; onNext: () => void }) {
  const shownAt = useRef(Date.now());
  const touch = useRef<{ x: number; y: number } | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [result, setResult] = useState<{ correct: boolean; response?: string } | null>(null);
  const [drag, setDrag] = useState(0);
  const [typed, setTyped] = useState('');

  const answer = (correct: boolean, response?: string) => {
    if (result) return;
    setResult(response === undefined ? { correct } : { correct, response });
    onAnswered(correct, Date.now() - shownAt.current);
    try {
      navigator.vibrate?.(correct ? 12 : [30, 40, 30]);
    } catch {
      /* no vibration here */
    }
  };

  // A right answer with nothing to read moves on by itself; one with a why waits to be read.
  const why = dealt.kind === 'statement' ? dealt.statement.why : dealt.kind === 'reflex' ? dealt.item.why : null;
  const lingers = typeof why === 'string' && why.trim().length > 0;
  useEffect(() => {
    if (!result?.correct || lingers) return;
    const t = window.setTimeout(onNext, dealt.kind === 'card' ? 300 : 850);
    return () => window.clearTimeout(t);
  }, [result, onNext, dealt, lingers]);

  // A swipe: right is "true" / "knew it", left is "false" / "didn't".
  const swipeable = !result && (dealt.kind === 'statement' || (dealt.kind === 'card' && revealed));
  const onSwipe = (right: boolean) => {
    if (dealt.kind === 'statement') answer(right === dealt.statement.truth);
    else if (dealt.kind === 'card') answer(right);
  };

  const where = dealt.kind === 'card' ? dealt.card.courseLabel : dealt.kind === 'statement' ? dealt.statement.course : dealt.skill.course;
  const tag = dealt.kind === 'card' ? t('bites.tag.card') : dealt.kind === 'statement' ? t('bites.tag.tf') : dealt.skill.label;

  return (
    <div
      className={`bite-m${result ? (result.correct ? ' right' : ' wrong') : ''}`}
      style={swipeable && drag !== 0 ? { transform: `translateX(${drag}px) rotate(${drag / 40}deg)` } : undefined}
      onTouchStart={(e) => {
        const t = e.touches[0];
        if (t) touch.current = { x: t.clientX, y: t.clientY };
      }}
      onTouchMove={(e) => {
        const t = e.touches[0];
        if (!swipeable || !touch.current || !t) return;
        const dx = t.clientX - touch.current.x;
        if (Math.abs(dx) > Math.abs(t.clientY - touch.current.y)) setDrag(dx);
      }}
      onTouchEnd={() => {
        const dx = drag;
        setDrag(0);
        touch.current = null;
        if (swipeable && Math.abs(dx) > 70) onSwipe(dx > 0);
      }}
    >
      <div className="bite-m-tag">
        {recap && <span className="accent">{t('m_bites.again_2')}{' '}</span>}
        {tag}{where ? ` · ${where}` : ''}
      </div>

      {dealt.kind === 'statement' && (
        <>
          <div className="bite-m-body"><MathText text={dealt.statement.statement} /></div>
          {result ? (
            <div className="bite-m-verdict">
              <strong>{result.correct ? t('m_bites.right') : t('m_bites.not_quite')} — {dealt.statement.truth ? 'true' : 'false'}.</strong>
              {dealt.statement.why && <div><MathText text={dealt.statement.why} /></div>}
            </div>
          ) : (
            <div className="bite-m-choices">
              <button className="btn" onClick={() => answer(!dealt.statement.truth)}>{t('m_bites.false')}</button>
              <button className="btn" onClick={() => answer(dealt.statement.truth)}>{t('m_bites.true')}</button>
            </div>
          )}
        </>
      )}

      {dealt.kind === 'card' && (
        <>
          <div className="bite-m-body"><MathText text={revealed ? clozeFull(dealt.card.front) : clozeFront(dealt.card.front)} /></div>
          {!revealed && (dealt.card.masks?.length ?? 0) > 0 && firstPicture(dealt.card.back) && (
            <Masked src={firstPicture(dealt.card.back)!} masks={dealt.card.masks ?? []} />
          )}
          {revealed && <div className="bite-m-back"><Back source={dealt.card.back} /></div>}
          {!revealed ? (
            <button className="btn primary wide" onClick={() => setRevealed(true)}>{t('m_bites.show_answer')}</button>
          ) : !result ? (
            <div className="bite-m-choices">
              <button className="btn" onClick={() => answer(false)}>{t('m_bites.didn_t_know')}</button>
              <button className="btn" onClick={() => answer(true)}>{t('m_bites.knew_it')}</button>
            </div>
          ) : null}
        </>
      )}

      {dealt.kind === 'reflex' && (
        <>
          <div className="small muted"><MathText text={dealt.item.prompt} /></div>
          <pre className="reflex-expression">{dealt.item.expression}</pre>
          {dealt.item.kind === 'choice' ? (
            <div className="bite-m-options">
              {dealt.item.options.map((o) => (
                <button
                  key={o}
                  className={`btn${result ? (o === dealt.item.answer ? ' primary' : o === result.response ? ' danger' : '') : ''}`}
                  disabled={result !== null}
                  onClick={() => answer(reflexCorrect(dealt.item, o), o)}
                >
                  {o}
                </button>
              ))}
            </div>
          ) : (
            <div className="row" style={{ gap: 8 }}>
              <input inputMode="decimal" value={typed} disabled={result !== null} onChange={(e) => setTyped(e.target.value)} />
              <button className="btn primary" disabled={result !== null || !typed.trim()} onClick={() => answer(reflexCorrect(dealt.item, typed.trim()), typed.trim())}>{t('m_bites.ok')}</button>
            </div>
          )}
          {result && <div className="bite-m-verdict"><strong>{result.correct ? t('m_bites.right_2') : t('common.itIs', { answer: dealt.item.answer })}</strong> {dealt.item.why}</div>}
        </>
      )}

      {result && (!result.correct || lingers) && <button className="btn primary wide" onClick={onNext}>{t('m_bites.next')}</button>}
    </div>
  );
}
