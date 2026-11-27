import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  practiceStore, syncPractice, tagCause, markOwn, keepRecall, enterGrade,
  type Cause, type GradeLine, type PhoneMistake, type RecallEntry, type RecallTopic, type SetQuestion, type Verdict,
} from './practice.ts';
import { deskGet, unreachable } from './link.ts';
import { Card, ago } from './DeskScreens.tsx';
import { MathText } from './math.tsx';

/**
 * Practice in the pocket: the open mistakes, a mixed set to work on paper, and the blank page.
 *
 * Nothing here needs the desk while it is being done. A question is worked on paper and marked by
 * the student against its answer; a page is written from memory and read against the notes when
 * the phone is home. Sitting a marked paper, and having a variant written, stay on the desk.
 */

const CAUSES: { id: Cause; label: string }[] = [
  { id: 'strategy', label: 'Wrong method' },
  { id: 'recall_failure', label: 'Could not recall' },
  { id: 'calculation', label: 'Slip' },
  { id: 'conceptual', label: 'Did not understand' },
  { id: 'misread_question', label: 'Misread' },
  { id: 'time_pressure', label: 'No time' },
  { id: 'careless', label: 'Careless' },
];

const VERDICTS: { id: Verdict; label: string }[] = [
  { id: 'wrong', label: 'Wrong' },
  { id: 'partly', label: 'Partly' },
  { id: 'right', label: 'Right' },
];

type Tab = 'mistakes' | 'paper' | 'recall';

function useSyncOnOpen() {
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    const result = await syncPractice(true);
    setMessage(result.ok ? null : result.message);
    setBusy(false);
  };
  useEffect(() => {
    void run();
  }, []);
  return { message, busy, run };
}

export function PracticeScreen() {
  const store = useSyncExternalStore(practiceStore.subscribe, practiceStore.get);
  const [tab, setTab] = useState<Tab>('mistakes');
  const sync = useSyncOnOpen();
  const open = (store.pack?.mistakes ?? []).filter((m) => store.marked[m.questionId] !== 'right').length;

  return (
    <>
      <div className="row" style={{ gap: 6, marginBottom: 10, flexWrap: 'wrap' }}>
        <button className={`btn small${tab === 'mistakes' ? ' primary' : ''}`} onClick={() => setTab('mistakes')}>Mistakes{open > 0 ? ` · ${open}` : ''}</button>
        <button className={`btn small${tab === 'paper' ? ' primary' : ''}`} onClick={() => setTab('paper')}>On paper</button>
        <button className={`btn small${tab === 'recall' ? ' primary' : ''}`} onClick={() => setTab('recall')}>Blank page</button>
        <span className="spacer" />
        <button className="btn small" disabled={sync.busy} onClick={() => void sync.run()}>{sync.busy ? '…' : '↻'}</button>
      </div>
      <p className="small muted" style={{ marginTop: 0 }}>
        {store.fetchedAt ? `From the desk ${ago(store.fetchedAt)}` : 'Not fetched yet'}
        {store.queue.length > 0 ? ` · ${store.queue.length} waiting for the desk` : ''}
        {sync.message ? ` · ${sync.message}` : ''}
      </p>
      {!store.pack ? (
        <Card><p>Open this once at home, and the mistakes and a set to work on come with you.</p></Card>
      ) : tab === 'mistakes' ? (
        <Mistakes mistakes={store.pack.mistakes} marked={store.marked} />
      ) : tab === 'paper' ? (
        <OnPaper sets={store.pack.sets} marked={store.marked} />
      ) : (
        <BlankPage />
      )}
    </>
  );
}

// --- mistakes ----------------------------------------------------------------------------------

function Mistakes({ mistakes, marked }: { mistakes: PhoneMistake[]; marked: Record<string, Verdict> }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [retrying, setRetrying] = useState<string | null>(null);
  const open = mistakes.filter((m) => marked[m.questionId] !== 'right');

  if (open.length === 0) {
    return <Card><p><strong>No open mistakes.</strong> Every answer that lost marks has been put right, or nothing has been marked yet.</p></Card>;
  }
  return (
    <>
      {open.map((m) => {
        const isOpen = openId === m.attemptId;
        const again = retrying === m.attemptId;
        return (
          <section key={m.attemptId} className="card mistake">
            <div className="small muted" onClick={() => { setOpenId(isOpen ? null : m.attemptId); setRetrying(null); }}>
              {m.course ?? ''} · {m.topic.slice(0, 44)} · {m.response === null ? 'left blank' : `${m.scorePct}%`}{m.past ? ` · ${m.past}` : ''}
            </div>
            <div className="mistake-prompt" onClick={() => { setOpenId(isOpen ? null : m.attemptId); setRetrying(null); }}>
              <MathText question text={isOpen ? m.prompt : m.prompt.length > 150 ? `${m.prompt.slice(0, 150)}…` : m.prompt} />
            </div>

            {isOpen && again && (
              <Retry
                answer={m.answerKey ?? ''}
                onMark={(verdict) => {
                  markOwn(m.questionId, verdict);
                  setRetrying(null);
                  if (verdict === 'right') setOpenId(null);
                }}
              />
            )}

            {isOpen && !again && (
              <>
                {m.response !== null && (
                  <div className="mistake-part"><div className="small muted">You wrote</div><MathText text={m.response} /></div>
                )}
                {m.note && <div className="mistake-part"><div className="small muted">The marker said</div><MathText text={m.note} /></div>}
                <div className="small muted" style={{ marginTop: 10 }}>Why did it go wrong?</div>
                <div className="chips">
                  {CAUSES.map((c) => (
                    <button key={c.id} className={`chip${m.cause === c.id ? ' on' : ''}`} onClick={() => tagCause(m.attemptId, m.cause === c.id ? null : c.id)}>{c.label}</button>
                  ))}
                </div>
                {m.answerKey && (
                  <details className="mistake-part">
                    <summary className="small muted">The answer</summary>
                    <MathText text={m.answerKey} />
                  </details>
                )}
                <div className="row" style={{ marginTop: 10, gap: 8 }}>
                  {m.retry ? (
                    <button className="btn small primary" onClick={() => setRetrying(m.attemptId)}>Try it again on paper</button>
                  ) : (
                    <span className="small muted">{m.answerKey ? 'Missed today — it can be tried again tomorrow, when it is a test and not a re-read.' : 'No answer is kept for this one; try it again at the desk.'}</span>
                  )}
                  {marked[m.questionId] && <span className="small muted">marked {marked[m.questionId]} just now</span>}
                </div>
              </>
            )}
          </section>
        );
      })}
    </>
  );
}

/** Work it on paper first; the answer and the marking come after. */
function Retry({ answer, onMark }: { answer: string; onMark: (verdict: Verdict) => void }) {
  const [shown, setShown] = useState(false);
  return (
    <div className="mistake-part">
      {!shown ? (
        <>
          <p className="small muted">Work it on paper, start to finish, without looking anything up. Then:</p>
          <button className="btn primary wide" onClick={() => setShown(true)}>I have worked it — show the answer</button>
        </>
      ) : (
        <>
          <div className="small muted">The answer</div>
          <MathText text={answer} />
          <div className="small muted" style={{ marginTop: 10 }}>Mark your own working against it, as a marker would:</div>
          <div className="verdicts">
            {VERDICTS.map((v) => <button key={v.id} className={`verdict ${v.id}`} onClick={() => onMark(v.id)}>{v.label}</button>)}
          </div>
        </>
      )}
    </div>
  );
}

// --- a mixed set, on paper ----------------------------------------------------------------------

function OnPaper({ sets, marked }: { sets: { courseId: string; label: string; questions: SetQuestion[] }[]; marked: Record<string, Verdict> }) {
  const [courseId, setCourseId] = useState<string | null>(null);
  const set = sets.find((s) => s.courseId === courseId) ?? null;
  // The set as it stood when it was opened: answering must not shuffle what is left.
  const questions = useMemo(() => (set ? set.questions.filter((q) => !marked[q.id]) : []), [courseId]); // eslint-disable-line react-hooks/exhaustive-deps
  const [at, setAt] = useState(0);
  const [shown, setShown] = useState(false);
  const [tally, setTally] = useState<Verdict[]>([]);

  if (sets.length === 0) {
    return <Card><p>Nothing to mix yet. A set needs questions with answers from the topics you have studied — pass a check or two at the desk.</p></Card>;
  }
  if (!set) {
    return (
      <Card title="A mixed set, on paper">
        <p className="small muted">
          Questions from different weeks, shuffled, with no topic shown: the first thing to work out is which method each
          one wants. Work each on paper, then mark it yourself against the answer.
        </p>
        {sets.map((s) => {
          const left = s.questions.filter((q) => !marked[q.id]).length;
          return (
            <button key={s.courseId} className="btn wide" style={{ marginTop: 8 }} disabled={left === 0}
              onClick={() => { setCourseId(s.courseId); setAt(0); setShown(false); setTally([]); }}>
              {s.label} — {left === 0 ? 'done for now' : `${left} question${left === 1 ? '' : 's'}`}
            </button>
          );
        })}
      </Card>
    );
  }

  const question = questions[at];
  if (!question) {
    const right = tally.filter((v) => v === 'right').length;
    return (
      <Card title="Set finished">
        <p><strong>{right} of {tally.length}</strong> right{tally.includes('partly') ? `, ${tally.filter((v) => v === 'partly').length} partly` : ''}.</p>
        <p className="small muted">The ones you missed are in Mistakes from the next sync, and come back first in the next set.</p>
        <button className="btn wide" onClick={() => setCourseId(null)}>Back</button>
      </Card>
    );
  }
  return (
    <section className="card">
      <div className="row small muted">
        <span>{set.label} · {at + 1} of {questions.length}</span>
        <span className="spacer" />
        <button className="btn small ghost" onClick={() => setCourseId(null)}>Leave</button>
      </div>
      <div className="paper-prompt"><MathText question text={question.prompt} /></div>
      {!shown ? (
        <button className="btn primary wide" onClick={() => setShown(true)}>I have worked it — show the answer</button>
      ) : (
        <>
          <div className="mistake-part">
            <div className="small muted">{question.topic}{question.past ? ` · ${question.past}` : ''}</div>
            <MathText text={question.answerKey} />
          </div>
          <div className="verdicts">
            {VERDICTS.map((v) => (
              <button key={v.id} className={`verdict ${v.id}`} onClick={() => {
                markOwn(question.id, v.id);
                setTally((t) => [...t, v.id]);
                setShown(false);
                setAt((n) => n + 1);
              }}>{v.label}</button>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

// --- the blank page -----------------------------------------------------------------------------

function BlankPage() {
  const store = useSyncExternalStore(practiceStore.subscribe, practiceStore.get);
  const [writing, setWriting] = useState<RecallTopic | null>(null);
  const [text, setText] = useState('');
  const waiting = store.queue.filter((q) => q.kind === 'recall');
  const topics = store.recall?.topics ?? [];
  const recent = store.recall?.recent ?? [];

  if (writing) {
    return (
      <Card title={writing.title}>
        <p className="small muted">{writing.course} · notes closed. Everything you remember: the definitions, the theorems with their conditions, how the method goes.</p>
        <textarea className="input" rows={12} value={text} maxLength={12000} autoFocus placeholder="In your own words — Turkish or English." onChange={(e) => setText(e.target.value)} />
        <div className="row" style={{ marginTop: 10, gap: 8 }}>
          <button className="btn" onClick={() => { setWriting(null); setText(''); }}>Cancel</button>
          <span className="spacer" />
          <button className="btn primary" disabled={text.trim().length < 20} onClick={() => { keepRecall(writing, text.trim()); setWriting(null); setText(''); }}>Keep the page</button>
        </div>
      </Card>
    );
  }
  return (
    <>
      <Card title="Write it from memory">
        <p className="small muted">
          A topic you read a day or more ago, written out with the notes closed. At home it is compared with the pages you
          read: what is there, what is missing, what was stated wrongly.
        </p>
        {topics.length === 0 ? (
          <p className="small">Nothing has rested long enough yet. A topic appears here the day after you read it.</p>
        ) : (
          topics.slice(0, 8).map((t) => (
            <button key={t.nodeId} className="btn wide recall-topic" onClick={() => setWriting(t)}>
              <span>{t.title}</span>
              <span className="small muted">{t.course}{t.weekNo !== null ? ` · week ${t.weekNo}` : ''} · {t.daysSince === 0 ? 'yesterday' : `${t.daysSince} d ago`}{t.lastCoveredPct !== null ? ` · last ${t.lastCoveredPct}%` : ''}</span>
            </button>
          ))
        )}
      </Card>
      {waiting.length > 0 && (
        <Card title="Waiting for the desk">
          {waiting.map((q) => q.kind === 'recall' && <p key={q.clientRef} className="small">{q.topic} — written {ago(q.writtenAt)}</p>)}
        </Card>
      )}
      {recent.map((entry) => <RecallCard key={entry.id} entry={entry} />)}
    </>
  );
}

const MARK: Record<string, string> = { have: '✓', partly: '~', missing: '✗' };

function RecallCard({ entry }: { entry: RecallEntry }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="card" onClick={() => setOpen((v) => !v)}>
      <div className="row">
        <strong>{entry.topic}</strong>
        <span className="spacer" />
        <span className={`pill${entry.coveredPct === null ? '' : entry.coveredPct >= 70 ? ' ok' : entry.coveredPct >= 40 ? ' warn' : ' danger'}`}>
          {entry.coveredPct === null ? 'not read yet' : `${entry.coveredPct}%`}
        </span>
      </div>
      <div className="small muted">{entry.course ?? ''} · {ago(entry.writtenAt)}</div>
      {open && (
        <>
          <ul className="recall-ideas">
            {entry.ideas.map((idea, i) => (
              <li key={i} className={idea.state}><span className="recall-mark">{MARK[idea.state]}</span><span><MathText text={idea.idea} /></span></li>
            ))}
          </ul>
          {entry.wrong.length > 0 && (
            <div className="mistake-part">
              <div className="small muted">Stated wrongly</div>
              {entry.wrong.map((w, i) => <p key={i} className="small"><MathText text={w} /></p>)}
            </div>
          )}
        </>
      )}
    </section>
  );
}

// --- results ------------------------------------------------------------------------------------

/** Real marks: enter one the moment it is announced, and see what the rest must be. */
export function ResultsScreen() {
  const store = useSyncExternalStore(practiceStore.subscribe, practiceStore.get);
  const sync = useSyncOnOpen();
  const courses = store.grades;

  if (!courses) {
    return <Card><p>{sync.busy ? 'Asking the desk…' : 'Open this once at home, and the courses and their papers come with you.'}</p></Card>;
  }
  if (courses.length === 0) {
    return <Card><p>No papers are recorded yet. Add each quiz, midterm and final at the desk (Exams), with its weight.</p></Card>;
  }
  return (
    <>
      {sync.message && <p className="small muted">{sync.message}</p>}
      {courses.map((c) => (
        <Card key={c.courseId} title={c.code ?? c.title}>
          <p className="small muted" style={{ marginTop: 0 }}>
            {c.averagePct === null ? 'No marks yet.' : `${c.earned} of ${c.weightGraded} points earned · average ${c.averagePct}%`}
          </p>
          {c.lines.map((line) => <ResultLine key={line.assessmentId} line={line} />)}
          {c.note ? (
            <p className="small warn-text">{c.note}</p>
          ) : c.weightLeft > 0 && c.weightGraded > 0 ? (
            <>
              <p className="small muted" style={{ marginBottom: 6 }}>The remaining {c.weightLeft}% must average</p>
              <div className="needs">
                {c.needs.map((n) => (
                  <span key={n.target} className={`need ${n.state}`}>
                    <b>{n.state === 'secured' ? '✓' : n.state === 'out_of_reach' ? '—' : `${Math.ceil(n.needPct ?? 0)}%`}</b>
                    <i>for {n.target}</i>
                  </span>
                ))}
              </div>
            </>
          ) : null}
        </Card>
      ))}
      <p className="small muted">A mark entered away from the desk is told to it when the phone is home; the figures for what the rest must be are the desk's, and follow then.</p>
    </>
  );
}

function ResultLine({ line }: { line: GradeLine }) {
  const [points, setPoints] = useState(line.points === null ? '' : String(line.points));
  const [max, setMax] = useState(String(line.maxPoints ?? 100));
  useEffect(() => {
    setPoints(line.points === null ? '' : String(line.points));
    setMax(String(line.maxPoints ?? 100));
  }, [line.points, line.maxPoints]);
  const p = Number(points.replace(',', '.'));
  const m = Number(max.replace(',', '.'));
  const valid = points.trim() !== '' && Number.isFinite(p) && Number.isFinite(m) && m > 0 && p >= 0 && p <= m;
  const dirty = valid && (p !== line.points || m !== (line.maxPoints ?? 100));
  return (
    <div className="result-line">
      <span className="result-title">{line.title}<span className="small muted">{line.weightPct !== null ? ` · ${line.weightPct}%` : ''}</span></span>
      <input className="input result-num" inputMode="decimal" placeholder="mark" value={points} onChange={(e) => setPoints(e.target.value)} />
      <span className="muted">/</span>
      <input className="input result-num" inputMode="decimal" value={max} onChange={(e) => setMax(e.target.value)} />
      {dirty ? (
        <button className="btn small primary" onClick={() => enterGrade(line.assessmentId, p, m)}>Save</button>
      ) : line.pct !== null ? (
        <button className="btn small ghost" title="Take this mark away" onClick={() => enterGrade(line.assessmentId, null, 100)}>{line.pct}% ×</button>
      ) : (
        <span className="result-gap" />
      )}
    </div>
  );
}

// --- search -------------------------------------------------------------------------------------

interface Hit {
  kind: 'topic' | 'note' | 'file' | 'page' | 'card';
  id: string;
  title: string;
  detail: string;
  page: number | null;
}

const KIND: Record<Hit['kind'], string> = { topic: 'Topic', note: 'Note', file: 'File', page: 'Page', card: 'Card' };

/** The desk's search — topics, notes, files, the words on their pages, cards — when it is in reach. */
export function SearchScreen() {
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setHits(null);
      return;
    }
    let live = true;
    const timer = setTimeout(async () => {
      const result = await deskGet<{ hits: Hit[] }>(`/api/mobile/search?q=${encodeURIComponent(q)}`);
      if (!live) return;
      if (result.ok && result.value) {
        setHits(result.value.hits);
        setMessage(null);
      } else {
        setHits(null);
        setMessage(unreachable(result.message) ? 'Search needs the desk — it works at home.' : result.message);
      }
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query]);

  return (
    <>
      <input className="input" autoFocus placeholder="A word from your notes, a topic, a file…" value={query} maxLength={80} onChange={(e) => setQuery(e.target.value)} />
      {message && <p className="small warn-text">{message}</p>}
      {hits && hits.length === 0 && <p className="small muted" style={{ marginTop: 10 }}>Nothing found for “{query.trim()}”.</p>}
      {(hits ?? []).map((hit) => (
        <section key={`${hit.kind}-${hit.id}-${hit.page ?? ''}`} className="card search-hit">
          <div className="small muted">{KIND[hit.kind]}{hit.page !== null ? ` · p. ${hit.page}` : ''}</div>
          <div><MathText text={hit.title} /></div>
          {hit.detail && <div className="small muted"><MathText text={hit.detail} /></div>}
        </section>
      ))}
      {!hits && !message && <p className="small muted" style={{ marginTop: 10 }}>Two letters or more. It looks through topics, notes, file names, the pages of your PDFs and your cards.</p>}
    </>
  );
}
