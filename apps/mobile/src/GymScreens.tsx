import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { reflexCorrect, reflexDrill, type ReflexItem } from '@atlas/kernel/reflex';
import { phone } from './store.ts';
import { deskBytes, deskPost, unreachable } from './link.ts';
import { Card, Stale, ago, useDesk } from './DeskScreens.tsx';
import { MathText } from './math.tsx';
import { t, tp, serverText, type Key } from '../../desktop/src/i18n.ts';
import { CourseScope, scopedKey, scopedPath, useCourseScope } from './scope.tsx';

/**
 * The coach and the gym, on the phone.
 *
 * The coach's review and the gaps are read from the desk and kept here, so they can be read on the
 * bus. Reflex drills need nothing at all: they are generated on the phone, answered here, and
 * handed to the desk when home — which checks them again from their seed. Fast comprehension and a
 * problem you are stuck on need the desk's models, so they work at home.
 */

// --- coach ---------------------------------------------------------------------------------------

interface Gap {
  courseTitle: string;
  topicId: string;
  title: string;
  kind: 'untested' | 'weak' | 'slipping' | 'shaky';
  mastery: number | null;
  evidence: string[];
}

interface Coach {
  review: {
    at: string;
    review: { headline: string; assessment: string; priorities: { what: string; why: string }[]; today: string; encouragement: string; byRule: boolean } | null;
  } | null;
  answers: { id: string; question: string | null; answer: string | null; at: string }[];
  gaps: { top: Gap[] };
}

const KIND: Record<Gap['kind'], Key> = { untested: 'coach.kind.untested', weak: 'coach.kind.weak', shaky: 'coach.kind.shaky', slipping: 'coach.kind.slipping' };

export function CoachScreen() {
  const [course] = useCourseScope();
  const { data, at, message, busy, load } = useDesk<Coach>(scopedPath('/api/mobile/coach', course), scopedKey('coach', course));
  const state = useSyncExternalStore(phone.subscribe, phone.get);
  const home = state.link.state === 'home';
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const ask = async () => {
    setAsking(true);
    const result = await deskPost('/api/mobile/coach/ask', { question: question.trim() });
    setAsking(false);
    if (result.ok) {
      setQuestion('');
      await load();
    } else setNote(serverText(result.message));
  };

  if (!data) return <Card><p className="muted">{busy ? t('m_gym.loading') : t('m_gym.open_this_at_home_once_2')}</p><Stale at={at} message={message} /></Card>;
  const r = data.review?.review ?? null;

  return (
    <>
      <CourseScope />
      <Card title={t('m_gym.this_week')}>
        {r === null ? (
          <p className="muted">{t('m_gym.no_review_yet_one_is')}</p>
        ) : (
          <>
            <p><strong>{serverText(r.headline)}</strong></p>
            <p className="small">{r.assessment}</p>
            <ol className="small">
              {r.priorities.map((p, i) => <li key={i}><strong>{serverText(p.what)}</strong> — {serverText(p.why)}</li>)}
            </ol>
            <p className="small"><strong>{t('m_gym.today')}</strong> {r.today}</p>
            {r.encouragement && <p className="small">{r.encouragement}</p>}
            <p className="small muted">{data.review ? ago(data.review.at) : ''}{r.byRule ? t('m_gym.written_by_rule') : ''}</p>
          </>
        )}
        <Stale at={at} message={message} />
      </Card>

      <Card title={t('m_gym.gaps')}>
        {data.gaps.top.length === 0 && <p className="muted">{t('m_gym.no_gaps_among_what_has')}</p>}
        {data.gaps.top.map((g) => (
          <div key={g.topicId} className="lesson">
            <div className="small"><span className={`pill${g.kind === 'weak' ? ' danger' : g.kind === 'untested' ? '' : ' warn'}`}>{t(KIND[g.kind])}</span> <strong>{g.title}</strong></div>
            <div className="small muted">{g.courseTitle}{g.mastery !== null ? ` · ${Math.round(g.mastery * 100)}%` : ''}</div>
            <div className="small">{g.evidence[0]}</div>
          </div>
        ))}
      </Card>

      <Card title={t('m_gym.ask_your_coach')}>
        {home ? (
          <>
            <textarea className="input" rows={2} placeholder={t('m_gym.what_should_i_do_tonight')} value={question} onChange={(e) => setQuestion(e.target.value)} />
            <button className="btn small primary" disabled={asking || question.trim().length < 3} onClick={() => void ask()}>{asking ? t('m_gym.thinking') : t('m_gym.ask')}</button>
          </>
        ) : (
          <p className="small muted">{t('m_gym.the_coach_thinks_on_the')}</p>
        )}
        {note && <p className="small">{note}</p>}
        {data.answers.slice(0, 3).map((a) => (
          <div key={a.id} className="lesson small">
            <div className="muted">{a.question}</div>
            <div>{a.answer}</div>
          </div>
        ))}
      </Card>
    </>
  );
}

// --- gym -----------------------------------------------------------------------------------------

interface Skill {
  skill: ReflexItem['skill'];
  label: string;
  course: string;
  reach: number;
  level: 1 | 2 | 3;
  accuracy: number | null;
}

type GymTab = 'reflex' | 'comprehension' | 'problem';

export function GymScreen() {
  const [tab, setTab] = useState<GymTab>('reflex');
  return (
    <>
      <Card title={t('m_gym.gym')}>
        <div className="segmented">
          {([['reflex', 'Reflexes'], ['comprehension', 'Comprehension'], ['problem', 'Stuck?']] as const).map(([id, label]) => (
            <button key={id} className={`seg${tab === id ? ' active' : ''}`} onClick={() => setTab(id)}>{label}</button>
          ))}
        </div>
      </Card>
      {tab === 'reflex' && <Reflexes />}
      {tab === 'comprehension' && <Comprehension />}
      {tab === 'problem' && <Problem />}
    </>
  );
}

function Reflexes() {
  const [course] = useCourseScope();
  const { data, at, message } = useDesk<{ skills: Skill[] }>(scopedPath('/api/mobile/reflex', course), scopedKey('reflex', course));
  const state = useSyncExternalStore(phone.subscribe, phone.get);
  const [drill, setDrill] = useState<{ skill: Skill; seed: number; items: ReflexItem[] } | null>(null);

  if (drill) return <Drill {...drill} onDone={() => setDrill(null)} />;
  return (
    <Card title={t('m_gym.reflexes')}>
      {!data && <p className="muted">{t('m_gym.open_this_at_home_once')}</p>}
      {data?.skills.length === 0 && <p className="muted">{t('m_gym.nothing_to_drill_yet_drills')}</p>}
      {data?.skills.map((s) => (
        <div key={s.skill} className="lesson">
          <div className="small"><strong>{s.label}</strong></div>
          <div className="small muted">{t('m_gym.courseLevel', { course: s.course, level: s.level })}{s.accuracy !== null ? t('m_gym.accuracyTail', { pct: Math.round(s.accuracy * 100) }) : ''}</div>
          <button
            className="btn small primary"
            onClick={() => {
              const seed = Math.floor(Math.random() * 4_000_000_000);
              setDrill({ skill: s, seed, items: reflexDrill(s.skill, s.level, seed, 10, s.reach) });
            }}
          >
            {t('m_gym.start_10')}
          </button>
        </div>
      ))}
      {state.drillQueue.length > 0 && <p className="small muted">{tp('m_gym.drillsWaiting', state.drillQueue.length)}</p>}
      <Stale at={at} message={message} />
    </Card>
  );
}

function Drill({ skill, seed, items, onDone }: { skill: Skill; seed: number; items: ReflexItem[]; onDone: () => void }) {
  const [index, setIndex] = useState(0);
  const [typed, setTyped] = useState('');
  const [feedback, setFeedback] = useState<{ correct: boolean; response: string } | null>(null);
  const [answers, setAnswers] = useState<{ index: number; response: string; ms: number }[]>([]);
  const [done, setDone] = useState(false);
  const started = useRef(Date.now());
  const item = items[index];

  useEffect(() => {
    started.current = Date.now();
  }, [index]);

  const answer = (response: string) => {
    if (!item || feedback) return;
    const all = [...answers, { index, response, ms: Date.now() - started.current }];
    setAnswers(all);
    setFeedback({ correct: reflexCorrect(item, response), response });
    if (index === items.length - 1) {
      // Kept on the phone; sent when home, and checked again there from the seed.
      phone.queueDrill({ skill: skill.skill, level: skill.level, seed, reach: skill.reach, count: items.length, at: new Date().toISOString(), answers: all });
      setDone(true);
    }
  };

  if (!item) return null;
  const right = answers.filter((a) => reflexCorrect(items[a.index]!, a.response)).length;

  return (
    <Card title={`${skill.label} · ${index + 1}/${items.length}`}>
      <p className="small muted"><MathText text={item.prompt} /></p>
      <pre className="reflex-expression">{item.expression}</pre>
      {item.kind === 'choice' ? (
        item.options.map((o) => (
          <button
            key={o}
            className={`btn wide${feedback ? (o === item.answer ? ' primary' : o === feedback.response ? ' danger' : ' ghost') : ''}`}
            style={{ marginBottom: 6 }}
            disabled={feedback !== null}
            onClick={() => answer(o)}
          >
            {o}
          </button>
        ))
      ) : (
        <div className="row">
          <input className="input" inputMode="numeric" value={typed} disabled={feedback !== null} onChange={(e) => setTyped(e.target.value)} />
          <button className="btn small primary" disabled={feedback !== null || !typed.trim()} onClick={() => answer(typed.trim())}>{t('m_gym.ok')}</button>
        </div>
      )}
      {feedback && (
        <div className="small" style={{ marginTop: 8 }}>
          <strong>{feedback.correct ? t('m_gym.right') : t('common.itIs', { answer: item.answer })}</strong> {item.why}
          <div style={{ marginTop: 8 }}>
            {done ? (
              <>
                <p><strong>{right}/{items.length}</strong> right.</p>
                <button className="btn small primary" onClick={onDone}>{t('m_gym.done')}</button>
              </>
            ) : (
              <button className="btn small primary" onClick={() => { setFeedback(null); setTyped(''); setIndex(index + 1); }}>{t('m_gym.next')}</button>
            )}
          </div>
        </div>
      )}
    </Card>
  );
}

interface Statement {
  id: string;
  course: string;
  title: string;
  statement: string;
  questions: { prompt: string }[];
}

function Comprehension() {
  const [course] = useCourseScope();
  const state = useSyncExternalStore(phone.subscribe, phone.get);
  const [item, setItem] = useState<Statement | null>(null);
  const [phase, setPhase] = useState<'read' | 'answer' | 'marked'>('read');
  const [readMs, setReadMs] = useState(0);
  const [answers, setAnswers] = useState<string[]>([]);
  const [marks, setMarks] = useState<{ correct: boolean | null; feedback: string; answer: string }[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const shownAt = useRef(0);

  const start = async () => {
    setBusy(true);
    const result = await deskPost<Statement>('/api/mobile/comprehension/next', course ? { courseId: course } : {});
    setBusy(false);
    if (!result.ok || !result.value) {
      setNote(unreachable(result.message) ? t('m_gym.needsDeskTryAtHome') : serverText(result.message));
      return;
    }
    setItem(result.value);
    setAnswers(result.value.questions.map(() => ''));
    setMarks(null);
    setPhase('read');
    shownAt.current = Date.now();
  };

  const submit = async () => {
    if (!item) return;
    setBusy(true);
    const result = await deskPost<{ marks: { correct: boolean | null; feedback: string; answer: string }[] }>('/api/mobile/comprehension/answer', { itemId: item.id, readMs, answers });
    setBusy(false);
    if (result.ok && result.value) {
      setMarks(result.value.marks);
      setPhase('marked');
    } else setNote(serverText(result.message));
  };

  return (
    <Card title={t('m_gym.fast_comprehension')}>
      {state.link.state !== 'home' && !item && <p className="small muted">{t('m_gym.the_statements_and_the_marking')}</p>}
      <button className="btn small primary" disabled={busy} onClick={() => void start()}>{busy ? '…' : item ? t('m_gym.another') : t('m_gym.give_me_a_statement')}</button>
      {note && <p className="small">{note}</p>}
      {item && (
        <>
          <p className="small muted">{item.course}</p>
          <p><strong>{item.title}</strong></p>
          {phase !== 'answer' && <blockquote className="statement"><MathText text={item.statement} /></blockquote>}
          {phase === 'read' && <button className="btn primary wide" onClick={() => { setReadMs(Date.now() - shownAt.current); setPhase('answer'); }}>{t('m_gym.i_ve_got_it')}</button>}
          {phase !== 'read' && (
            <>
              <p className="small muted">{t('m_gym.read_in_s', { toFixed: (readMs / 1000).toFixed(1) })}</p>
              {item.questions.map((q, i) => (
                <div key={i} className="lesson">
                  <div className="small"><strong>{i + 1}.</strong> <MathText question text={q.prompt} /></div>
                  {phase === 'answer' ? (
                    <textarea className="input" rows={2} value={answers[i] ?? ''} onChange={(e) => setAnswers(answers.map((a, j) => (j === i ? e.target.value : a)))} />
                  ) : (
                    <div className="small">
                      {marks?.[i]?.correct === true ? '✓ ' : marks?.[i]?.correct === false ? '✗ ' : ''}{marks?.[i]?.feedback}
                      {marks?.[i]?.answer && <div className="muted">{t('m_gym.reference', { answer: marks[i]!.answer })}</div>}
                    </div>
                  )}
                </div>
              ))}
              {phase === 'answer' && <button className="btn small primary" disabled={busy} onClick={() => void submit()}>{busy ? t('m_gym.marking') : t('m_gym.mark')}</button>}
            </>
          )}
        </>
      )}
    </Card>
  );
}

interface ProblemView {
  id: string;
  text: string;
  course: { title: string } | null;
  topic: { title: string; weekNo: number | null } | null;
  hints: string[];
  hintsLeft: number;
  solution: string | null;
  lesson: { title: string; url: string; channel: string } | null;
  exercises: { label: string | null; page: number | null }[];
  note: string | null;
}

function Problem() {
  const [text, setText] = useState('');
  const [current, setCurrent] = useState<ProblemView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const done = (result: { ok: boolean; value: ProblemView | null; message: string }) => {
    if (result.ok && result.value) {
      setCurrent(result.value);
      setNote(null);
    } else setNote(unreachable(result.message) ? t('m_gym.needsDeskTryAtHome') : serverText(result.message));
  };

  const photo = async (file: File) => {
    setBusy(t('gym.readingPhoto'));
    done(await deskBytes<ProblemView>('/api/mobile/problems/photo', new Uint8Array(await file.arrayBuffer()), file.name || 'problem.jpg'));
    setBusy(null);
  };

  return (
    <>
      <Card title={t('m_gym.stuck_on_a_problem')}>
        <label className={`btn primary wide${busy ? ' disabled' : ''}`}>
          {busy ?? t('m_gym.photograph_it')}
          <input type="file" accept="image/jpeg,image/png" capture="environment" hidden disabled={busy !== null} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void photo(f); }} />
        </label>
        <textarea className="input" rows={3} placeholder={t('m_gym.or_type_it')} value={text} onChange={(e) => setText(e.target.value)} />
        <button className="btn small" disabled={busy !== null || text.trim().length < 5} onClick={() => { setBusy('…'); void deskPost<ProblemView>('/api/mobile/problems', { text: text.trim() }).then((r) => { done(r); setBusy(null); }); }}>{t('m_gym.help_me')}</button>
        {note && <p className="small">{note}</p>}
      </Card>
      {current && (
        <Card title={current.course ? `${current.course.title}${current.topic ? ` · ${current.topic.title}` : ''}` : t('m_gym.your_problem')}>
          {current.note && <p className="small warn-text">{current.note}</p>}
          <p className="small" style={{ whiteSpace: 'pre-wrap' }}><MathText text={current.text} /></p>
          {current.lesson && <a className="find-title" href={current.lesson.url} target="_blank" rel="noreferrer noopener">{t('m_gym.lesson', { channel: current.lesson.channel })}</a>}
          {current.exercises.length > 0 && <p className="small muted">{t('m_gym.likeInBook', { items: current.exercises.map((x) => `${x.label ?? t('m_gym.exercise')}${x.page ? ` (p. ${x.page})` : ''}`).join(', ') })}</p>}
          {current.hints.map((h, i) => <p key={i} className="small"><strong>{t('m_gym.hint', { i: i + 1 })}</strong> <MathText text={h} /></p>)}
          <div className="row">
            <button className="btn small primary" disabled={current.hintsLeft === 0} onClick={() => void deskPost<ProblemView>('/api/mobile/problems/hint', { id: current.id }).then(done)}>
              {current.hints.length === 0 ? t('m_gym.first_hint') : t('m_gym.next_hint')}
            </button>
            {current.solution === null && <button className="btn small ghost" onClick={() => void deskPost<ProblemView>('/api/mobile/problems/solution', { id: current.id }).then(done)}>{t('m_gym.solution')}</button>}
          </div>
          {current.solution && <p className="small" style={{ whiteSpace: 'pre-wrap' }}><MathText text={current.solution} /></p>}
        </Card>
      )}
    </>
  );
}
