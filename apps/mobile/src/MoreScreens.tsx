import { PdfReader, type ReadingPart } from './PdfReader.tsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { deskGet, deskPost, unreachable } from './link.ts';
import { sync } from './link.ts';
import { Card, Stale, useDesk } from './DeskScreens.tsx';
import { MathText } from './math.tsx';
import { mountGraph, courseColours, type GraphHandle } from '../../desktop/src/graph-view.ts';
import { t, tp, serverText } from '../../desktop/src/i18n.ts';

/**
 * The desk's other screens, on the phone: Study (ask, be checked), Notes, Prepare, Exams, the
 * possible paper, Progress, the inbox and the knowledge map. Each reaches the desk's own route
 * through the phone's sealed door (/api/mobile/desk/…); what can be kept for later is kept, so a
 * screen opened away from home still shows what it last heard.
 */

const D = '/api/mobile/desk';
const say = (message: string): string => (unreachable(message) ? t('m_more.needsDeskWorksAtHome') : serverText(message));
const UI = 'en-GB';
const dateLine = (iso: string): string => new Date(iso).toLocaleDateString(UI, { weekday: 'short', day: 'numeric', month: 'short' });
const pct = (n: number): string => `${Math.round(n * 100)}%`;

// --- the knowledge map ------------------------------------------------------------------------------------

interface WebData {
  nodes: { id: string; kind: 'course' | 'topic' | 'note'; label: string; courseId: string | null; course: string | null; weekNo: number | null; state: 'learned' | 'started' | 'untouched' | null; cards: number }[];
  edges: { from: string; to: string; kind: 'course' | 'prerequisite' | 'note-topic' | 'note-note' }[];
  courses: { id: string; label: string; title: string }[];
}

export function MapScreen({ onStudy }: { onStudy: (nodeId: string, title: string) => void }) {
  const { data, at, message } = useDesk<WebData>(`${D}/web-graph`, 'web-graph');
  const canvas = useRef<HTMLCanvasElement>(null);
  const handle = useRef<GraphHandle | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [courseId, setCourseId] = useState('');
  const colours = useMemo(() => courseColours((data?.courses ?? []).map((c) => c.id)), [data]);

  useEffect(() => {
    if (!data || !canvas.current) return;
    handle.current = mountGraph(canvas.current, data.nodes, data.edges, { colours, onSelect: setSelected, touch: true });
    return () => {
      handle.current?.destroy();
      handle.current = null;
    };
  }, [data, colours]);

  useEffect(() => {
    handle.current?.setVisible(new Set(['course', 'topic', 'note']), new Set(['course', 'prerequisite', 'note-topic', 'note-note']), courseId || null);
  }, [courseId, data]);

  const node = data?.nodes.find((n) => n.id === selected) ?? null;
  return (
    <>
      <div className="row" style={{ gap: 6, marginBottom: 8 }}>
        <select className="input" value={courseId} onChange={(e) => setCourseId(e.target.value)}>
          <option value="">{t('m_more.every_course')}</option>
          {(data?.courses ?? []).map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        </select>
        <button className="btn small" onClick={() => handle.current?.fit()}>{t('m_more.fit')}</button>
      </div>
      <Stale at={at} message={message} />
      <div className="map-stage">
        <canvas ref={canvas} className="map-canvas" />
        {!data && <p className="muted map-empty">{t('m_more.opening_the_map')}</p>}
      </div>
      <p className="small muted">{t('m_more.drag_to_move_pinch_to')}</p>
      {node && (
        <section className="card">
          <div className="small muted">{node.kind === 'course' ? t('m_more.course') : node.kind === 'note' ? t('m_more.note') : `${node.course ?? ''}${node.weekNo ? ` · week ${node.weekNo}` : ''}`}</div>
          <h2 className="sheet-title">{node.label}</h2>
          {node.kind === 'topic' && (
            <>
              <p className="small">{node.state === 'learned' ? t('m_more.learned') : node.state === 'started' ? t('m_more.started') : t('m_more.not_started')}{node.cards > 0 ? ` · ${node.cards} cards` : ''}</p>
              <button className="btn primary wide" onClick={() => onStudy(node.id, node.label)}>{t('m_more.study_this_topic')}</button>
            </>
          )}
        </section>
      )}
    </>
  );
}

// --- Study: ask the tutor, be checked ---------------------------------------------------------------------

interface CheckRow {
  ord: number;
  prompt: string;
  kind: string;
  options: { id: string; ord: number; text: string }[];
  optionIds: string[];
  verdicts: Record<string, boolean>;
  responseText: string | null;
  answered: boolean;
  score: number | null;
  graderNote: string | null;
  answerKey: string | null;
}

interface Session {
  id: string;
  nodeId: string;
  label: string;
  courseTitle: string | null;
  state: 'reading' | 'checking' | 'done' | 'abandoned';
  reading: { documentId: string; filename: string; firstPage: number; lastPage: number; why: string; parts?: ReadingPart[] } | null;
  checks: CheckRow[];
  score: number | null;
  outOf: number | null;
  verdict: string | null;
  checkNote?: string | null;
  gate: { state: 'learned' | 'reread'; scorePct: number | null; reason: string | null } | null;
}

interface Result {
  session: Session;
  gate: { passed: boolean; scorePct: number; reason: string } | null;
  xpAwarded: number;
}

export function StudyScreen({ target, onPick }: { target: { nodeId: string; title: string } | null; onPick: () => void }) {
  const { data: web } = useDesk<WebData>(`${D}/web-graph`, 'web-graph');
  const [session, setSession] = useState<Session | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [question, setQuestion] = useState('');
  const [turns, setTurns] = useState<{ q: string; a: string }[]>([]);
  const [result, setResult] = useState<Result | null>(null);
  const [picked, setPicked] = useState<{ nodeId: string; title: string } | null>(target);
  const [filter, setFilter] = useState('');

  useEffect(() => setPicked(target), [target]);

  useEffect(() => {
    if (!picked) return;
    setSession(null);
    setTurns([]);
    setResult(null);
    setMessage(null);
    setBusy('Opening…');
    void (async () => {
      const open = await deskGet<Session | null>(`${D}/study/open/${picked.nodeId}`);
      if (open.ok && open.value) setSession(open.value);
      else if (open.ok) {
        const started = await deskPost<Session>(`${D}/study/start`, { nodeId: picked.nodeId, mode: 'read' });
        if (started.ok && started.value) setSession(started.value);
        else setMessage(say(started.message));
      } else setMessage(say(open.message));
      setBusy(null);
    })();
  }, [picked]);

  if (!picked) {
    const topics = (web?.nodes ?? []).filter((n) => n.kind === 'topic' && (!filter || `${n.course} ${n.label}`.toLocaleLowerCase('tr').includes(filter.toLocaleLowerCase('tr'))));
    return (
      <Card title={t('m_more.study')}>
        <p className="small muted">{t('m_more.pick_a_topic_ask_the')}</p>
        <input className="input" placeholder={t('m_more.find_a_topic')} value={filter} onChange={(e) => setFilter(e.target.value)} />
        <div className="topic-list">
          {topics.slice(0, 60).map((t) => (
            <button key={t.id} className="topic-pick" onClick={() => setPicked({ nodeId: t.id, title: t.label })}>
              <span className={`dot ${t.state ?? 'untouched'}`} />
              <span><strong>{t.label}</strong><span className="small muted">{t.course}{t.weekNo ? ` · week ${t.weekNo}` : ''}</span></span>
            </button>
          ))}
          {!web && <p className="small muted">{t('m_more.open_this_once_at_home')}</p>}
        </div>
      </Card>
    );
  }

  const ask = async () => {
    if (!session || question.trim().length < 2) return;
    const q = question.trim();
    setBusy(t('m_more.tutorThinking'));
    const answer = await deskPost<{ answer: string }>(`${D}/study/${session.id}/tutor`, { question: q, history: turns.slice(-4) });
    setBusy(null);
    if (answer.ok && answer.value) {
      setTurns((t) => [...t, { q, a: answer.value!.answer }]);
      setQuestion('');
    } else setMessage(say(answer.message));
  };

  const check = async () => {
    if (!session) return;
    setBusy(t('m_more.writingCheck'));
    const begun = await deskPost<Session>(`${D}/study/${session.id}/check`, {});
    setBusy(null);
    if (begun.ok && begun.value) setSession(begun.value);
    else setMessage(say(begun.message));
  };

  const answer = async (row: CheckRow, body: Record<string, unknown>) => {
    if (!session) return;
    const saved = await deskPost<Session>(`${D}/study/${session.id}/answer`, { ord: row.ord, ...body });
    if (saved.ok && saved.value) setSession(saved.value);
    else setMessage(say(saved.message));
  };

  const submit = async () => {
    if (!session) return;
    setBusy('Marking…');
    const marked = await deskPost<Result>(`${D}/study/${session.id}/submit`, {});
    setBusy(null);
    if (marked.ok && marked.value) {
      setResult(marked.value);
      setSession(marked.value.session);
    } else setMessage(say(marked.message));
  };

  return (
    <>
      <section className="card">
        <button className="btn small" onClick={() => { setPicked(null); onPick(); }}>{t('m_more.topics')}</button>
        <h2 className="sheet-title" style={{ marginTop: 10 }}>{picked.title}</h2>
        {session?.courseTitle && <p className="small muted">{session.courseTitle}</p>}
        {session?.reading && (
          <p className="small">{t('m_more.reading_pp', { filename: session.reading.filename, firstPage: session.reading.firstPage, lastPage: session.reading.lastPage })}</p>
        )}
        {session?.gate && <p className={`small ${session.gate.state === 'learned' ? 'ok' : 'warn-text'}`}>{session.gate.state === 'learned' ? t('m_more.gateLearned', { pct: session.gate.scorePct ?? '' }) : session.gate.reason ? t('m_more.gateReadAgainReason', { reason: serverText(session.gate.reason) }) : t('m_more.gateReadAgain')}</p>}
        {busy && <p className="small muted">{busy}</p>}
        {message && <p className="small warn-text">{message}</p>}
      </section>

      {session && session.state === 'reading' && session.reading && !result && (
        <section className="card">
          <PdfReader
            sessionId={session.id}
            parts={session.reading.parts && session.reading.parts.length > 0 ? session.reading.parts : [{ documentId: session.reading.documentId, filename: session.reading.filename, firstPage: session.reading.firstPage, lastPage: session.reading.lastPage }]}
          />
        </section>
      )}

      {session && session.state !== 'checking' && !result && (
        <Card title={t('m_more.ask_the_tutor')}>
          {turns.map((t, i) => (
            <div key={i} className="tutor-turn">
              <p className="small muted">{t.q}</p>
              <div className="tutor-a"><MathText text={t.a.replace(/\n?\s*-{2,}\s*full solution\s*-{2,}\s*\n?/i, '\n\n— Full solution —\n\n')} /></div>
            </div>
          ))}
          <textarea className="input" rows={3} placeholder={t('m_more.a_definition_why_a_step')} value={question} onChange={(e) => setQuestion(e.target.value)} />
          <div className="row" style={{ marginTop: 8 }}>
            <span className="spacer" />
            <button className="btn primary" disabled={!!busy || question.trim().length < 2} onClick={() => void ask()}>{t('m_more.ask')}</button>
          </div>
        </Card>
      )}

      {session && session.state === 'reading' && !result && (
        <Card title={t('m_more.check_me_on_this')}>
          <p className="small muted">{t('m_more.written_questions_on_what_the')}</p>
          <button className="btn primary wide" disabled={!!busy} onClick={() => void check()}>{t('m_more.start_the_check')}</button>
        </Card>
      )}

      {session && session.state === 'checking' && (
        <>
          {session.checkNote && <p className="small warn">{serverText(session.checkNote)}</p>}
          {session.checks.map((row) => <CheckQuestion key={row.ord} row={row} onAnswer={(body) => void answer(row, body)} />)}
          <button className="btn primary wide" disabled={!!busy} onClick={() => void submit()}>{t('m_more.hand_it_in')}</button>
        </>
      )}

      {result && (
        <Card title={result.gate?.passed ? t('m_more.passed') : t('m_more.not_yet')}>
          <p><strong>{result.gate ? `${result.gate.scorePct}%` : session?.score !== null && session?.outOf ? `${session.score}/${session.outOf}` : ''}</strong>{result.xpAwarded > 0 ? ` · +${result.xpAwarded} XP` : ''}</p>
          {result.gate?.reason && <p className="small">{serverText(result.gate.reason)}</p>}
          {result.session.checks.map((row) => (
            <div key={row.ord} className="mistake-part">
              <div className="small muted">{t('m_more.questionScore', { ord: row.ord, score: row.score === null ? t('m_more.not_marked') : `${Math.round(row.score * 100)}%` })}</div>
              <MathText question text={row.prompt} />
              {row.graderNote && <p className="small"><MathText text={row.graderNote} /></p>}
            </div>
          ))}
        </Card>
      )}
    </>
  );
}

function CheckQuestion({ row, onAnswer }: { row: CheckRow; onAnswer: (body: Record<string, unknown>) => void }) {
  const [text, setText] = useState(row.responseText ?? '');
  return (
    <section className="card">
      <div className="small muted">{t('m_more.questionN', { ord: row.ord })}{row.answered ? t('m_more.answered') : ''}</div>
      <div className="paper-prompt"><MathText question text={row.prompt} /></div>
      {row.kind === 'mcq' ? (
        row.options.map((o) => (
          <button key={o.id} className={`btn wide${row.optionIds.includes(o.id) ? ' primary' : ''}`} style={{ marginTop: 6, justifyContent: 'flex-start', textAlign: 'left' }} onClick={() => onAnswer({ optionId: o.id })}>
            <MathText text={o.text} />
          </button>
        ))
      ) : row.kind === 'true_false' ? (
        row.options.map((o) => (
          <div key={o.id} className="tf-phone">
            <MathText text={o.text} />
            <div className="row" style={{ gap: 6 }}>
              {[true, false].map((v) => (
                <button key={String(v)} className={`btn small${row.verdicts[o.id] === v ? ' primary' : ''}`} onClick={() => onAnswer({ verdicts: { ...row.verdicts, [o.id]: v } })}>{v ? t('m_more.true') : t('m_more.false')}</button>
              ))}
            </div>
          </div>
        ))
      ) : (
        <>
          <textarea className="input" rows={5} placeholder={t('m_more.your_answer_with_your_working')} value={text} onChange={(e) => setText(e.target.value)} onBlur={() => text !== (row.responseText ?? '') && onAnswer({ responseText: text })} />
          <p className="small muted">{t('m_more.saved_when_you_leave_the')}</p>
        </>
      )}
    </section>
  );
}

// --- notes -------------------------------------------------------------------------------------------------

export function NoteEditor({ note, onDone }: { note: { id: string; title: string; body: string } | null; onDone: (saved: boolean) => void }) {
  const [title, setTitle] = useState(note?.title ?? '');
  const [body, setBody] = useState(note?.body ?? '');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const save = async () => {
    if (!title.trim()) {
      setMessage(t('m_more.a_note_needs_a_title'));
      return;
    }
    setBusy(true);
    const result = note
      ? await deskPost(`${D}/notes/${note.id}`, { title: title.trim(), body })
      : await deskPost(`${D}/notes`, { title: title.trim(), body });
    setBusy(false);
    if (!result.ok) {
      setMessage(say(result.message));
      return;
    }
    void sync();
    onDone(true);
  };
  return (
    <Card title={note ? t('m_more.edit_the_note') : t('m_more.a_new_note')}>
      <input className="input" placeholder={t('m_more.title')} value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
      <textarea className="input" rows={14} style={{ marginTop: 8 }} placeholder={t('m_more.write_bold_x_2_another')} value={body} onChange={(e) => setBody(e.target.value)} />
      {message && <p className="small warn-text">{message}</p>}
      <div className="row" style={{ marginTop: 10 }}>
        <button className="btn" onClick={() => onDone(false)}>{t('m_more.cancel')}</button>
        <span className="spacer" />
        <button className="btn primary" disabled={busy} onClick={() => void save()}>{busy ? t('m_more.saving') : t('m_more.save')}</button>
      </div>
    </Card>
  );
}

// --- prepare -----------------------------------------------------------------------------------------------

interface PrepareItem {
  pace: { courseId: string; code: string | null; title: string; classWeek: number | null; nextClass: { startsAt: string; location: string | null } | null; nextTopic: { title: string; why: string } | null };
  materials: { id: string; title: string; filename: string | null; pageFrom: number | null; pageTo: number | null; url: string | null; why: string | null }[];
  videos: { videoId: string; url: string; title: string; channel: string; why: string }[];
  keyPoints: { id: string; text: string }[];
  gate: { state: 'learned' | 'reread'; scorePct: number | null } | null;
}

export function PrepareScreen() {
  const { data, at, message, busy, load } = useDesk<PrepareItem[]>(`${D}/prepare`, 'prepare');
  return (
    <>
      <div className="row" style={{ marginBottom: 8 }}>
        <span className="small muted">{t('m_more.the_next_class_in_each')}</span>
        <span className="spacer" />
        <button className="btn small" disabled={busy} onClick={() => void load()}>{busy ? '…' : '↻'}</button>
      </div>
      <Stale at={at} message={message} />
      {(data ?? []).map((item) => (
        <Card key={item.pace.courseId} title={item.pace.code ?? item.pace.title}>
          {item.pace.nextClass && <p className="small">{t('m_more.nextClassLine', { date: dateLine(item.pace.nextClass.startsAt), time: new Date(item.pace.nextClass.startsAt).toLocaleTimeString(UI, { hour: '2-digit', minute: '2-digit' }) })}{item.pace.nextClass.location ? t('m_more.locationTail', { location: item.pace.nextClass.location }) : ''}</p>}
          {item.pace.nextTopic && <p><strong>{item.pace.nextTopic.title}</strong><br /><span className="small muted">{serverText(item.pace.nextTopic.why)}</span></p>}
          {item.keyPoints.length > 0 && <ul className="small">{item.keyPoints.slice(0, 5).map((k) => <li key={k.id}><MathText text={k.text} /></li>)}</ul>}
          {item.materials.slice(0, 4).map((m) => (
            <p key={m.id} className="small">📄 {m.title}{m.filename && m.pageFrom ? ` — pp. ${m.pageFrom}–${m.pageTo ?? m.pageFrom}` : ''}</p>
          ))}
          {item.videos.slice(0, 2).map((v) => (
            <a key={v.videoId} className="btn small wide" style={{ marginTop: 6 }} href={v.url} target="_blank" rel="noreferrer">▶ {v.title}</a>
          ))}
        </Card>
      ))}
      {data && data.length === 0 && <Card><p>{t('m_more.nothing_to_prepare')}</p></Card>}
    </>
  );
}

// --- exams: dates, readiness ----------------------------------------------------------------------------------

interface Assessment { id: string; courseId: string; title: string; weightPct: number | null; scheduledAt: string | null; isDateConfirmed: boolean }
interface Readiness { overall: number; coverage: number; risk: string; daysRemaining: number | null; summary: string; weakest: { label: string; score: number }[] }
interface CourseLite { id: string; code: string | null; title: string }

export function ExamsScreen() {
  const exams = useDesk<Assessment[]>(`${D}/assessments`, 'assessments');
  const courses = useDesk<CourseLite[]>(`${D}/courses`, 'desk-courses');
  const [editing, setEditing] = useState<string | null>(null);
  const [when, setWhen] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [readiness, setReadiness] = useState<Record<string, Readiness>>({});
  const name = (id: string) => {
    const c = (courses.data ?? []).find((x) => x.id === id);
    return c ? c.code ?? c.title : '';
  };
  const save = async (id: string, value: string | null) => {
    const result = await deskPost(`${D}/assessments/${id}/date`, { scheduledAt: value ? new Date(value).toISOString() : null });
    setMessage(result.ok ? t('m_more.savedPlanRebuilt') : say(result.message));
    setEditing(null);
    await exams.load();
  };
  const look = async (id: string) => {
    const r = await deskGet<Readiness>(`${D}/assessments/${id}/readiness`);
    if (r.ok && r.value) setReadiness((all) => ({ ...all, [id]: r.value! }));
    else setMessage(say(r.message));
  };
  // Coming first, nearest first; then the ones with no date; then what is past, most recent first.
  const nowIso = new Date().toISOString();
  const all = exams.data ?? [];
  const coming = all.filter((a) => a.scheduledAt && a.scheduledAt >= nowIso).sort((a, b) => a.scheduledAt!.localeCompare(b.scheduledAt!));
  const noDate = all.filter((a) => !a.scheduledAt);
  const past = all.filter((a) => a.scheduledAt && a.scheduledAt < nowIso).sort((a, b) => b.scheduledAt!.localeCompare(a.scheduledAt!));
  const list = [...coming, ...noDate, ...past];
  const undated = noDate.length;
  return (
    <>
      <Stale at={exams.at} message={exams.message} />
      {undated > 0 && <p className="small warn-text">{tp('m_more.undatedExams', undated)}</p>}
      {message && <p className="small">{message}</p>}
      {list.map((a) => (
        <section key={a.id} className={`card${a.scheduledAt && a.scheduledAt < nowIso ? ' past' : ''}`}>
          <div className="row">
            <span className="small muted">{name(a.courseId)}{a.weightPct !== null ? ` · ${a.weightPct}%` : ''}</span>
            <span className="spacer" />
            {a.scheduledAt && !a.isDateConfirmed && <span className="pill warn">{t('m_more.not_confirmed')}</span>}
          </div>
          <strong>{a.title}</strong>
          {editing === a.id ? (
            <div className="row" style={{ gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
              <input className="input" type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
              <button className="btn small primary" disabled={!when} onClick={() => void save(a.id, when)}>{t('m_more.save')}</button>
              {a.scheduledAt && <button className="btn small" onClick={() => void save(a.id, null)}>{t('m_more.no_date')}</button>}
              <button className="btn small ghost" onClick={() => setEditing(null)}>{t('m_more.cancel')}</button>
            </div>
          ) : (
            <div className="row" style={{ gap: 8, marginTop: 6 }}>
              <button className="btn small" onClick={() => { setEditing(a.id); setWhen(a.scheduledAt ? a.scheduledAt.slice(0, 16) : ''); }}>
                {a.scheduledAt ? `${dateLine(a.scheduledAt)} ${new Date(a.scheduledAt).toLocaleTimeString(UI, { hour: '2-digit', minute: '2-digit' })}` : t('m_more.enter_the_date')}
              </button>
              <button className="btn small ghost" onClick={() => void look(a.id)}>{t('m_more.how_ready_am_i')}</button>
            </div>
          )}
          {readiness[a.id] && (
            <div className="mistake-part">
              <p><strong>{pct(readiness[a.id]!.overall)}</strong>{t('m_more.readyRisk', { risk: readiness[a.id]!.risk })}{readiness[a.id]!.daysRemaining !== null ? t('m_more.daysTail', { days: tp('m_more.daysLeft', readiness[a.id]!.daysRemaining!) }) : ''}</p>
              <p className="small">{readiness[a.id]!.summary}</p>
              {readiness[a.id]!.weakest.slice(0, 3).map((w) => <p key={w.label} className="small muted">{t('m_more.weakest', { label: w.label, score: pct(w.score) })}</p>)}
            </div>
          )}
        </section>
      ))}
    </>
  );
}

// --- the possible paper -----------------------------------------------------------------------------------------

interface Prediction {
  id: string;
  courseTitle: string;
  assessment: { title: string } | null;
  summary: string | null;
  durationMin: number;
  createdAt: string;
  questions: { id: string; ord: number; prompt: string; answerKey: string | null; topic: string; likelihood: number; why: string | null }[];
}

export function PossibleScreen() {
  const list = useDesk<Prediction[]>(`${D}/predictions`, 'predictions');
  const [open, setOpen] = useState<Prediction | null>(null);
  const [shown, setShown] = useState<Set<string>>(new Set());
  if (open) {
    return (
      <>
        <button className="btn small" onClick={() => setOpen(null)}>{t('m_more.papers')}</button>
        <Card title={`${open.courseTitle}${open.assessment ? ` · ${open.assessment.title}` : ''}`}>
          {open.summary && <p className="small">{open.summary}</p>}
          <p className="small muted">{t('m_more.questions_min_work_them_on', { questions: open.questions.length, durationMin: open.durationMin })}</p>
        </Card>
        {open.questions.map((q) => (
          <section key={q.id} className="card">
            <div className="small muted">{t('m_more.likely', { ord: q.ord, topic: q.topic, likelihood: pct(q.likelihood) })}</div>
            <div className="paper-prompt"><MathText question text={q.prompt} /></div>
            {q.answerKey && (shown.has(q.id) ? (
              <div className="mistake-part"><MathText text={q.answerKey} /></div>
            ) : (
              <button className="btn small" onClick={() => setShown((s) => new Set([...s, q.id]))}>{t('m_more.show_the_answer')}</button>
            ))}
          </section>
        ))}
      </>
    );
  }
  return (
    <>
      <p className="small muted">{t('m_more.the_next_paper_as_the')}</p>
      <Stale at={list.at} message={list.message} />
      {(list.data ?? []).map((p) => (
        <button key={p.id} className="card topic-pick" style={{ width: '100%' }} onClick={() => setOpen(p)}>
          <span><strong>{p.courseTitle}{p.assessment ? ` · ${p.assessment.title}` : ''}</strong><span className="small muted">{t('m_more.questions_predicted', { questions: p.questions.length, createdAt: dateLine(p.createdAt) })}</span></span>
        </button>
      ))}
      {list.data && list.data.length === 0 && <Card><p>{t('m_more.no_predicted_paper_yet_make')}</p></Card>}
    </>
  );
}

// --- progress -----------------------------------------------------------------------------------------------

interface Achievement { key: string; name: string; description: string; xp: number; progress: number; state: string }
interface Achievements { earned: Achievement[]; inProgress: Achievement[]; lost: Achievement[] }
interface DashboardLite { level: { level: number; title: string; xpTotal: number; xpIntoLevel: number; xpToNext: number } }

export function ProgressScreen() {
  const ach = useDesk<Achievements>(`${D}/achievements`, 'achievements');
  const dash = useDesk<DashboardLite>(`${D}/dashboard`, 'dashboard');
  const level = dash.data?.level;
  return (
    <>
      {level && (
        <section className="card level-card">
          <span className="level-n">{level.level}</span>
          <div style={{ flex: 1 }}>
            <strong>{level.title}</strong>
            <div className="hp xp"><i style={{ width: `${(level.xpIntoLevel / Math.max(1, level.xpIntoLevel + level.xpToNext)) * 100}%` }} /></div>
            <span className="small muted">{t('m_more.xp_to_level', { xpTotal: level.xpTotal, xpToNext: level.xpToNext, level: level.level + 1 })}</span>
          </div>
        </section>
      )}
      <Stale at={ach.at} message={ach.message} />
      {(ach.data?.earned ?? []).length > 0 && (
        <Card title={t('m_more.earned')}>
          {ach.data!.earned.map((a) => <p key={a.key} className="small">⭐ <strong>{a.name}</strong> — {a.description}</p>)}
        </Card>
      )}
      {(ach.data?.inProgress ?? []).length > 0 && (
        <Card title={t('m_more.in_reach')}>
          {ach.data!.inProgress.slice(0, 12).map((a) => (
            <div key={a.key} style={{ marginBottom: 10 }}>
              <div className="row small"><strong>{a.name}</strong><span className="spacer" /><span className="muted">{t('m_more.xp', { xp: a.xp })}</span></div>
              <div className="hp xp"><i style={{ width: `${Math.round(a.progress * 100)}%` }} /></div>
              <span className="small muted">{a.description}</span>
            </div>
          ))}
        </Card>
      )}
    </>
  );
}

// --- inbox ----------------------------------------------------------------------------------------------------

interface Notice { id: string; title: string; body: string | null; severity: string; createdAt: string; readAt: string | null }

export function InboxScreen() {
  const { data, at, message, load } = useDesk<{ notices: Notice[]; unread: number }>(`${D}/notifications`, 'inbox');
  const [note, setNote] = useState<string | null>(null);
  const read = async (ids: string[]) => {
    const r = await deskPost(`${D}/notifications/read`, { ids });
    if (!r.ok) setNote(say(r.message));
    await load();
  };
  const unread = (data?.notices ?? []).filter((n) => !n.readAt);
  return (
    <>
      <div className="row" style={{ marginBottom: 8 }}>
        <span className="small muted">{data ? `${data.unread} unread` : ''}</span>
        <span className="spacer" />
        {unread.length > 0 && <button className="btn small" onClick={() => void read(unread.map((n) => n.id).slice(0, 100))}>{t('m_more.mark_all_read')}</button>}
      </div>
      <Stale at={at} message={message} />
      {note && <p className="small warn-text">{note}</p>}
      {(data?.notices ?? []).slice(0, 60).map((n) => (
        <section key={n.id} className={`card notice${n.readAt ? ' read' : ''}`}>
          <div className="row small">
            <span className={`pill ${n.severity === 'urgent' ? 'danger' : n.severity === 'warning' ? 'warn' : ''}`}>{n.severity}</span>
            <span className="muted">{dateLine(n.createdAt)}</span>
            <span className="spacer" />
            {!n.readAt && <button className="btn small ghost" onClick={() => void read([n.id])}>{t('m_more.read')}</button>}
          </div>
          <strong>{serverText(n.title)}</strong>
          {n.body && <p className="small">{serverText(n.body)}</p>}
        </section>
      ))}
    </>
  );
}
