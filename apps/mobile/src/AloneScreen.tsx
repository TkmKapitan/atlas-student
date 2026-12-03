/**
 * On my own: the phone studying with the student's AI key, away from the desk.
 *
 * Three ways in, each with the topic's own sources from the pack the desk made at home:
 * - **Ask**: a question about the topic, answered from the sources, with where to reread and a
 *   short question back;
 * - **Teach it back**: the Feynman round — explain it as to a child, the AI listens as that child
 *   and as a tutor, round after round;
 * - **Quick check**: three written questions, marked against the sources; the score goes to the desk
 *   the next time the phone is home and counts like a check taken there.
 *
 * The prompts are the desk's own (services/away-tasks.ts). What the student types has the
 * lecturers' names taken out first, as on the desk.
 */

import { useEffect, useMemo, useState } from 'react';
import { t, serverText, useLang, type Key } from '../../desktop/src/i18n.ts';
import type { AwayPackView, AwayTopicView } from '../../desktop/src/api.ts';
import {
  tutorTask,
  feynmanTask,
  tidyFeynman,
  checkTask,
  markTask,
  scoreOf,
  MAX_EXPLANATION_CHARS,
  MAX_QUESTION_CHARS,
  type FeynmanFeedback,
  type CheckQuestions,
  type Marks,
} from '../../../packages/services/src/away-tasks.ts';
import { MathText } from './math.tsx';
import { aiOnPhone, ask } from './ai.ts';
import { awayPack, refreshAwayPack, scrubberFor, queueAwayCheck, awayChecksWaiting } from './awaypack.ts';

type Mode = 'ask' | 'teach' | 'check';
const CHECK_COUNT = 3;
const PASS_PCT = 70;

export function AloneScreen() {
  useLang();
  const [kept, setKept] = useState<{ pack: AwayPackView; fetchedAt: string } | null | undefined>(undefined);
  const [preparing, setPreparing] = useState(false);
  const [prepareNote, setPrepareNote] = useState<string | null>(null);
  const [courseId, setCourseId] = useState('');
  const [nodeId, setNodeId] = useState('');
  const [mode, setMode] = useState<Mode>('ask');
  const hasAi = aiOnPhone();

  useEffect(() => {
    void awayPack().then(setKept);
  }, []);

  const courses = useMemo(() => {
    const seen = new Map<string, string>();
    for (const topic of kept?.pack.topics ?? []) if (!seen.has(topic.courseId)) seen.set(topic.courseId, topic.course);
    return [...seen].map(([id, name]) => ({ id, name }));
  }, [kept]);
  const topics = useMemo(() => (kept?.pack.topics ?? []).filter((x) => x.courseId === courseId), [kept, courseId]);
  const topic = topics.find((x) => x.nodeId === nodeId) ?? null;

  useEffect(() => {
    if (courses.length > 0 && !courses.some((c) => c.id === courseId)) setCourseId(courses[0]!.id);
  }, [courses, courseId]);
  useEffect(() => {
    if (topics.length > 0 && !topics.some((x) => x.nodeId === nodeId)) setNodeId(topics[0]!.nodeId);
  }, [topics, nodeId]);

  const prepare = async () => {
    setPreparing(true);
    setPrepareNote(null);
    try {
      const done = await refreshAwayPack(true);
      setKept(await awayPack());
      setPrepareNote(done ? t('m_alone.prepared') : t('m_alone.prepareFailed'));
    } finally {
      setPreparing(false);
    }
  };

  if (!hasAi) {
    return (
      <section className="card">
        <h2>{t('m_alone.title')}</h2>
        <p className="small">{t('m_alone.noAi')}</p>
      </section>
    );
  }
  if (kept === undefined) return <section className="card"><p className="small muted">…</p></section>;
  if (kept === null || kept.pack.topics.length === 0) {
    return (
      <section className="card">
        <h2>{t('m_alone.title')}</h2>
        <p className="small">{kept === null ? t('m_alone.noPack') : t('m_alone.emptyPack')}</p>
        <button className="btn primary wide" disabled={preparing} onClick={() => void prepare()}>
          {preparing ? '…' : t('m_alone.prepare')}
        </button>
        {prepareNote && <p className="small muted">{prepareNote}</p>}
      </section>
    );
  }

  const scrub = scrubberFor(kept.pack.scrub[courseId]);
  const waiting = awayChecksWaiting();

  return (
    <>
      <section className="card">
        <h2>{t('m_alone.title')}</h2>
        <p className="small muted" style={{ marginTop: 0 }}>{t('m_alone.intro')}</p>
        <select className="input" style={{ marginBottom: 8 }} value={courseId} onChange={(e) => setCourseId(e.target.value)}>
          {courses.map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </select>
        <select className="input" value={nodeId} onChange={(e) => setNodeId(e.target.value)}>
          {topics.map((x) => (
            <option key={x.nodeId} value={x.nodeId}>
              {x.weekNo !== null ? `${t('m_alone.week', { n: x.weekNo })} · ` : ''}
              {x.title}
            </option>
          ))}
        </select>
        {topic && topic.material === null && <p className="small dim">{t('m_alone.noSources')}</p>}
        <div className="segmented alone-tabs" role="tablist" style={{ marginTop: 10 }}>
          {(['ask', 'teach', 'check'] as const).map((m) => (
            <button key={m} role="tab" aria-selected={mode === m} className={`seg${mode === m ? ' active' : ''}`} onClick={() => setMode(m)}>
              {t(`m_alone.tab.${m}` as Key)}
            </button>
          ))}
        </div>
        <p className="small dim" style={{ marginBottom: 0 }}>
          {t('m_alone.packAge', { date: new Date(kept.fetchedAt).toLocaleDateString() })}
          {waiting > 0 ? ` · ${t('m_alone.checksWaiting', { n: waiting })}` : ''}
        </p>
      </section>
      {topic && mode === 'ask' && <AskTopic key={topic.nodeId} topic={topic} scrub={scrub} />}
      {topic && mode === 'teach' && <TeachTopic key={topic.nodeId} topic={topic} scrub={scrub} />}
      {topic && mode === 'check' && <CheckTopic key={topic.nodeId} topic={topic} scrub={scrub} />}
      <p className="small dim" style={{ padding: '0 4px' }}>{t('m_alone.mayBeWrong')}</p>
    </>
  );
}

type Props = { topic: AwayTopicView; scrub: (text: string) => string };

function Failed({ message }: { message: string | null }) {
  return message ? <p className="small" style={{ color: 'var(--danger, #e5484d)' }}>{serverText(message)}</p> : null;
}

// --- ask ----------------------------------------------------------------------------------------

function AskTopic({ topic, scrub }: Props) {
  const lang = useLang();
  const [turns, setTurns] = useState<{ role: 'student' | 'tutor'; text: string; reread?: string; check?: string }[]>([]);
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  const send = async () => {
    const asked = scrub(question.trim());
    if (!asked) return;
    setBusy(true);
    setFailed(null);
    const history = turns.map((x) => ({ role: x.role, text: x.text }));
    const r = await ask(tutorTask({ title: topic.title, course: topic.course, material: topic.material, question: asked, history, lang }));
    setBusy(false);
    if (!r.ok) {
      setFailed(r.message);
      return;
    }
    setTurns([...turns, { role: 'student', text: asked }, { role: 'tutor', text: r.data.answer, reread: r.data.reread, check: r.data.check }]);
    setQuestion('');
  };

  return (
    <section className="card">
      {turns.map((turn, i) =>
        turn.role === 'student' ? (
          <p key={i} className="small alone-you">{turn.text}</p>
        ) : (
          <div key={i} className="alone-tutor">
            <MathText text={turn.text} />
            {turn.reread && <p className="small muted">{t('m_alone.reread', { where: turn.reread })}</p>}
            {turn.check && <p className="small"><strong>{t('m_alone.checkBack')}</strong> <MathText text={turn.check} /></p>}
          </div>
        ),
      )}
      <textarea className="input" rows={4} value={question} maxLength={MAX_QUESTION_CHARS} placeholder={t('m_alone.askPlaceholder')} onChange={(e) => setQuestion(e.target.value)} />
      <Failed message={failed} />
      <div className="row" style={{ gap: 8, marginTop: 8 }}>
        <button className="btn primary" disabled={busy || question.trim().length < 3} onClick={() => void send()}>
          {busy ? '…' : t('m_alone.askSend')}
        </button>
        {turns.length > 0 && (
          <button className="btn ghost" disabled={busy} onClick={() => setTurns([])}>
            {t('m_alone.startOver')}
          </button>
        )}
      </div>
    </section>
  );
}

// --- teach it back ------------------------------------------------------------------------------

function TeachTopic({ topic, scrub }: Props) {
  const lang = useLang();
  const [text, setText] = useState('');
  const [previous, setPrevious] = useState<string | undefined>(undefined);
  const [heard, setHeard] = useState<FeynmanFeedback | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [round, setRound] = useState(1);

  const send = async () => {
    setBusy(true);
    setFailed(null);
    const r = await ask(feynmanTask({ title: topic.title, course: topic.course, material: topic.material, explanation: scrub(text.trim()), previous: previous ? scrub(previous) : undefined, lang }));
    setBusy(false);
    if (!r.ok) {
      setFailed(r.message);
      return;
    }
    setHeard(tidyFeynman(r.data, topic.title, topic.course, topic.material !== null));
  };

  const nextRound = () => {
    setPrevious(text.trim());
    setHeard(null);
    setRound(round + 1);
  };

  return (
    <section className="card">
      <p className="small muted" style={{ marginTop: 0 }}>{round === 1 ? t('m_alone.teachIntro') : t('m_alone.teachAgain', { n: round })}</p>
      {!heard && (
        <>
          <textarea className="input" rows={8} value={text} maxLength={MAX_EXPLANATION_CHARS} placeholder={t('m_alone.teachPlaceholder')} onChange={(e) => setText(e.target.value)} />
          <Failed message={failed} />
          <button className="btn primary wide" style={{ marginTop: 8 }} disabled={busy || text.trim().length < 40} onClick={() => void send()}>
            {busy ? '…' : t('m_alone.teachSend')}
          </button>
          {text.trim().length > 0 && text.trim().length < 40 && <p className="small dim">{t('m_alone.teachMore')}</p>}
        </>
      )}
      {heard && (
        <div className="col" style={{ gap: 10 }}>
          <p style={{ margin: 0 }}>
            <strong>{t(`m_alone.verdict.${heard.verdict}` as Key)}</strong> {heard.encouragement}
          </p>
          {heard.childQuestions.length > 0 && (
            <div>
              <h3 className="small">{t('m_alone.child')}</h3>
              <ul className="small">{heard.childQuestions.map((q, i) => <li key={i}><MathText text={q} /></li>)}</ul>
            </div>
          )}
          {heard.gaps.length > 0 && (
            <div>
              <h3 className="small">{t('m_alone.gaps')}</h3>
              <ul className="small">
                {heard.gaps.map((g, i) => (
                  <li key={i}>
                    <strong>{t(`m_alone.gap.${g.kind}` as Key)}</strong> <MathText text={g.what} />
                    {g.reread && <div className="muted">{t('m_alone.reread', { where: g.reread })}</div>}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {heard.simplify.length > 0 && (
            <div>
              <h3 className="small">{t('m_alone.simpler')}</h3>
              <ul className="small">{heard.simplify.map((s, i) => <li key={i}><MathText text={s} /></li>)}</ul>
            </div>
          )}
          {!heard.sourced && <p className="small dim">{t('m_alone.noSources')}</p>}
          <button className="btn primary wide" onClick={nextRound}>{t('m_alone.nextRound')}</button>
        </div>
      )}
    </section>
  );
}

// --- quick check --------------------------------------------------------------------------------

function CheckTopic({ topic, scrub }: Props) {
  const lang = useLang();
  const [paper, setPaper] = useState<CheckQuestions['questions'] | null>(null);
  const [answers, setAnswers] = useState<string[]>([]);
  const [marks, setMarks] = useState<Marks['marks'] | null>(null);
  const [score, setScore] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  if (topic.material === null) {
    return (
      <section className="card">
        <p className="small" style={{ margin: 0 }}>{t('m_alone.checkNeedsSources')}</p>
      </section>
    );
  }
  const material = topic.material;

  const write = async () => {
    setBusy(true);
    setFailed(null);
    setMarks(null);
    setScore(null);
    const r = await ask(checkTask({ title: topic.title, course: topic.course, material, count: CHECK_COUNT, lang }));
    setBusy(false);
    if (!r.ok) {
      setFailed(r.message);
      return;
    }
    setPaper(r.data.questions);
    setAnswers(r.data.questions.map(() => ''));
  };

  const mark = async () => {
    if (!paper) return;
    setBusy(true);
    setFailed(null);
    const items = paper.map((q, i) => ({ prompt: q.prompt, answerKey: q.answer_key, answer: scrub(answers[i]?.trim() || '(no answer)') }));
    const r = await ask(markTask({ title: topic.title, items, lang }));
    setBusy(false);
    if (!r.ok) {
      setFailed(r.message);
      return;
    }
    const pct = scoreOf(r.data, paper.length);
    setMarks(r.data.marks);
    setScore(pct);
    queueAwayCheck(topic.nodeId, pct, paper.length);
  };

  return (
    <section className="card">
      {!paper && (
        <>
          <p className="small muted" style={{ marginTop: 0 }}>{t('m_alone.checkIntro', { n: CHECK_COUNT, pass: PASS_PCT })}</p>
          <Failed message={failed} />
          <button className="btn primary wide" disabled={busy} onClick={() => void write()}>{busy ? '…' : t('m_alone.checkWrite')}</button>
        </>
      )}
      {paper && (
        <div className="col" style={{ gap: 12 }}>
          {paper.map((q, i) => (
            <div key={i}>
              <MathText text={q.prompt} question />
              {marks === null ? (
                <textarea className="input" rows={3} value={answers[i] ?? ''} maxLength={2000} placeholder={t('m_alone.answerPlaceholder')}
                  onChange={(e) => setAnswers(answers.map((a, j) => (j === i ? e.target.value : a)))} />
              ) : (
                <div className="small">
                  <p style={{ margin: '4px 0' }}><strong>{Math.round((marks[i]?.score ?? 0) * 100)}%</strong> {marks[i]?.feedback ?? ''}</p>
                  <details>
                    <summary className="muted">{t('m_alone.answerKey')}</summary>
                    <MathText text={q.answer_key} />
                  </details>
                </div>
              )}
            </div>
          ))}
          <Failed message={failed} />
          {marks === null ? (
            <button className="btn primary wide" disabled={busy || answers.every((a) => !a.trim())} onClick={() => void mark()}>{busy ? '…' : t('m_alone.checkMark')}</button>
          ) : (
            <>
              <p style={{ margin: 0 }}>
                <strong>{score}%</strong> — {score !== null && score >= PASS_PCT ? t('m_alone.passed') : t('m_alone.notYet', { pass: PASS_PCT })}
              </p>
              <p className="small dim" style={{ margin: 0 }}>{t('m_alone.countsAtHome')}</p>
              <button className="btn wide" disabled={busy} onClick={() => void write()}>{t('m_alone.checkAgain')}</button>
            </>
          )}
        </div>
      )}
    </section>
  );
}
