import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { reflexCorrect, reflexDrill, type ReflexItem } from '@atlas/kernel/reflex';
import { phone } from './store.ts';
import { deskBytes, deskPost, unreachable } from './link.ts';
import { Card, Stale, ago, useDesk } from './DeskScreens.tsx';
import { MathText } from './math.tsx';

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

const KIND: Record<Gap['kind'], string> = { untested: 'not measured', weak: 'weak', shaky: 'shaky', slipping: 'slipping' };

export function CoachScreen() {
  const { data, at, message, busy, load } = useDesk<Coach>('/api/mobile/coach', 'coach');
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
    } else setNote(result.message);
  };

  if (!data) return <Card><p className="muted">{busy ? 'Loading…' : 'Open this at home once, and the coach stays on the phone.'}</p><Stale at={at} message={message} /></Card>;
  const r = data.review?.review ?? null;

  return (
    <>
      <Card title="This week">
        {r === null ? (
          <p className="muted">No review yet — one is written every Sunday evening.</p>
        ) : (
          <>
            <p><strong>{r.headline}</strong></p>
            <p className="small">{r.assessment}</p>
            <ol className="small">
              {r.priorities.map((p, i) => <li key={i}><strong>{p.what}</strong> — {p.why}</li>)}
            </ol>
            <p className="small"><strong>Today:</strong> {r.today}</p>
            {r.encouragement && <p className="small">{r.encouragement}</p>}
            <p className="small muted">{data.review ? ago(data.review.at) : ''}{r.byRule ? ' · written by rule' : ''}</p>
          </>
        )}
        <Stale at={at} message={message} />
      </Card>

      <Card title="Gaps">
        {data.gaps.top.length === 0 && <p className="muted">No gaps among what has been taught.</p>}
        {data.gaps.top.map((g) => (
          <div key={g.topicId} className="lesson">
            <div className="small"><span className={`pill${g.kind === 'weak' ? ' danger' : g.kind === 'untested' ? '' : ' warn'}`}>{KIND[g.kind]}</span> <strong>{g.title}</strong></div>
            <div className="small muted">{g.courseTitle}{g.mastery !== null ? ` · ${Math.round(g.mastery * 100)}%` : ''}</div>
            <div className="small">{g.evidence[0]}</div>
          </div>
        ))}
      </Card>

      <Card title="Ask your coach">
        {home ? (
          <>
            <textarea className="input" rows={2} placeholder="What should I do tonight?" value={question} onChange={(e) => setQuestion(e.target.value)} />
            <button className="btn small primary" disabled={asking || question.trim().length < 3} onClick={() => void ask()}>{asking ? 'Thinking…' : 'Ask'}</button>
          </>
        ) : (
          <p className="small muted">The coach thinks on the computer at home — ask when you are there.</p>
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
      <Card title="Gym">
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
  const { data, at, message } = useDesk<{ skills: Skill[] }>('/api/mobile/reflex', 'reflex');
  const state = useSyncExternalStore(phone.subscribe, phone.get);
  const [drill, setDrill] = useState<{ skill: Skill; seed: number; items: ReflexItem[] } | null>(null);

  if (drill) return <Drill {...drill} onDone={() => setDrill(null)} />;
  return (
    <Card title="Reflexes">
      {!data && <p className="muted">Open this at home once — after that, drills work anywhere, with no network.</p>}
      {data?.skills.length === 0 && <p className="muted">Nothing to drill yet — drills open as your classes reach the topics.</p>}
      {data?.skills.map((s) => (
        <div key={s.skill} className="lesson">
          <div className="small"><strong>{s.label}</strong></div>
          <div className="small muted">{s.course} · level {s.level}{s.accuracy !== null ? ` · ${Math.round(s.accuracy * 100)}% right` : ''}</div>
          <button
            className="btn small primary"
            onClick={() => {
              const seed = Math.floor(Math.random() * 4_000_000_000);
              setDrill({ skill: s, seed, items: reflexDrill(s.skill, s.level, seed, 10, s.reach) });
            }}
          >
            Start 10
          </button>
        </div>
      ))}
      {state.drillQueue.length > 0 && <p className="small muted">{state.drillQueue.length} drill{state.drillQueue.length === 1 ? '' : 's'} waiting to go to the desk.</p>}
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
          <button className="btn small primary" disabled={feedback !== null || !typed.trim()} onClick={() => answer(typed.trim())}>OK</button>
        </div>
      )}
      {feedback && (
        <div className="small" style={{ marginTop: 8 }}>
          <strong>{feedback.correct ? 'Right.' : `It is: ${item.answer}.`}</strong> {item.why}
          <div style={{ marginTop: 8 }}>
            {done ? (
              <>
                <p><strong>{right}/{items.length}</strong> right.</p>
                <button className="btn small primary" onClick={onDone}>Done</button>
              </>
            ) : (
              <button className="btn small primary" onClick={() => { setFeedback(null); setTyped(''); setIndex(index + 1); }}>Next</button>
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
    const result = await deskPost<Statement>('/api/mobile/comprehension/next', {});
    setBusy(false);
    if (!result.ok || !result.value) {
      setNote(unreachable(result.message) ? 'This needs the desk — try at home.' : result.message);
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
    } else setNote(result.message);
  };

  return (
    <Card title="Fast comprehension">
      {state.link.state !== 'home' && !item && <p className="small muted">The statements and the marking come from the desk — this works at home.</p>}
      <button className="btn small primary" disabled={busy} onClick={() => void start()}>{busy ? '…' : item ? 'Another' : 'Give me a statement'}</button>
      {note && <p className="small">{note}</p>}
      {item && (
        <>
          <p className="small muted">{item.course}</p>
          <p><strong>{item.title}</strong></p>
          {phase !== 'answer' && <blockquote className="statement"><MathText text={item.statement} /></blockquote>}
          {phase === 'read' && <button className="btn primary wide" onClick={() => { setReadMs(Date.now() - shownAt.current); setPhase('answer'); }}>I’ve got it</button>}
          {phase !== 'read' && (
            <>
              <p className="small muted">Read in {(readMs / 1000).toFixed(1)} s.</p>
              {item.questions.map((q, i) => (
                <div key={i} className="lesson">
                  <div className="small"><strong>{i + 1}.</strong> <MathText question text={q.prompt} /></div>
                  {phase === 'answer' ? (
                    <textarea className="input" rows={2} value={answers[i] ?? ''} onChange={(e) => setAnswers(answers.map((a, j) => (j === i ? e.target.value : a)))} />
                  ) : (
                    <div className="small">
                      {marks?.[i]?.correct === true ? '✓ ' : marks?.[i]?.correct === false ? '✗ ' : ''}{marks?.[i]?.feedback}
                      {marks?.[i]?.answer && <div className="muted">Reference: {marks[i]!.answer}</div>}
                    </div>
                  )}
                </div>
              ))}
              {phase === 'answer' && <button className="btn small primary" disabled={busy} onClick={() => void submit()}>{busy ? 'Marking…' : 'Mark'}</button>}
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
    } else setNote(unreachable(result.message) ? 'This needs the desk — try at home.' : result.message);
  };

  const photo = async (file: File) => {
    setBusy('Reading the photo…');
    done(await deskBytes<ProblemView>('/api/mobile/problems/photo', new Uint8Array(await file.arrayBuffer()), file.name || 'problem.jpg'));
    setBusy(null);
  };

  return (
    <>
      <Card title="Stuck on a problem">
        <label className={`btn primary wide${busy ? ' disabled' : ''}`}>
          {busy ?? 'Photograph it'}
          <input type="file" accept="image/jpeg,image/png" capture="environment" hidden disabled={busy !== null} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void photo(f); }} />
        </label>
        <textarea className="input" rows={3} placeholder="…or type it" value={text} onChange={(e) => setText(e.target.value)} />
        <button className="btn small" disabled={busy !== null || text.trim().length < 5} onClick={() => { setBusy('…'); void deskPost<ProblemView>('/api/mobile/problems', { text: text.trim() }).then((r) => { done(r); setBusy(null); }); }}>Help me</button>
        {note && <p className="small">{note}</p>}
      </Card>
      {current && (
        <Card title={current.course ? `${current.course.title}${current.topic ? ` · ${current.topic.title}` : ''}` : 'Your problem'}>
          {current.note && <p className="small warn-text">{current.note}</p>}
          <p className="small" style={{ whiteSpace: 'pre-wrap' }}><MathText text={current.text} /></p>
          {current.lesson && <a className="find-title" href={current.lesson.url} target="_blank" rel="noreferrer noopener">Lesson: {current.lesson.channel}</a>}
          {current.exercises.length > 0 && <p className="small muted">Like it in the book: {current.exercises.map((x) => `${x.label ?? 'exercise'}${x.page ? ` (p. ${x.page})` : ''}`).join(', ')}</p>}
          {current.hints.map((h, i) => <p key={i} className="small"><strong>Hint {i + 1}.</strong> <MathText text={h} /></p>)}
          <div className="row">
            <button className="btn small primary" disabled={current.hintsLeft === 0} onClick={() => void deskPost<ProblemView>('/api/mobile/problems/hint', { id: current.id }).then(done)}>
              {current.hints.length === 0 ? 'First hint' : 'Next hint'}
            </button>
            {current.solution === null && <button className="btn small ghost" onClick={() => void deskPost<ProblemView>('/api/mobile/problems/solution', { id: current.id }).then(done)}>Solution</button>}
          </div>
          {current.solution && <p className="small" style={{ whiteSpace: 'pre-wrap' }}><MathText text={current.solution} /></p>}
        </Card>
      )}
    </>
  );
}
