import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  practiceStore, syncPractice, tagCause, markOwn, keepRecall, enterGrade,
  type Cause, type GradeLine, type PhoneMistake, type RecallEntry, type RecallTopic, type SetQuestion, type Verdict,
} from './practice.ts';
import { deskGet, unreachable } from './link.ts';
import { Card, ago } from './DeskScreens.tsx';
import { MathText } from './math.tsx';
import { t, t as say, serverText, type Key } from '../../desktop/src/i18n.ts';

/**
 * Practice in the pocket: the open mistakes, a mixed set to work on paper, and the blank page.
 *
 * Nothing here needs the desk while it is being done. A question is worked on paper and marked by
 * the student against its answer; a page is written from memory and read against the notes when
 * the phone is home. Sitting a marked paper, and having a variant written, stay on the desk.
 */

const CAUSES: { id: Cause; labelKey: Key }[] = [
  { id: 'strategy', labelKey: 'm_practice.cause.strategy' },
  { id: 'recall_failure', labelKey: 'm_practice.cause.recall_failure' },
  { id: 'calculation', labelKey: 'm_practice.cause.calculation' },
  { id: 'conceptual', labelKey: 'm_practice.cause.conceptual' },
  { id: 'misread_question', labelKey: 'm_practice.cause.misread_question' },
  { id: 'time_pressure', labelKey: 'm_practice.cause.time_pressure' },
  { id: 'careless', labelKey: 'm_practice.cause.careless' },
];

const VERDICTS: { id: Verdict; label: Key }[] = [
  { id: 'wrong', label: 'm_practice.verdict.wrong' },
  { id: 'partly', label: 'm_practice.verdict.partly' },
  { id: 'right', label: 'm_practice.verdict.right' },
];

type Tab = 'mistakes' | 'paper' | 'recall';

function useSyncOnOpen() {
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    const result = await syncPractice(true);
    setMessage(result.ok ? null : serverText(result.message));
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
        <button className={`btn small${tab === 'mistakes' ? ' primary' : ''}`} onClick={() => setTab('mistakes')}>{t('m_practice.mistakesTab')}{open > 0 ? t('m_practice.mistakesCountTail', { count: open }) : ''}</button>
        <button className={`btn small${tab === 'paper' ? ' primary' : ''}`} onClick={() => setTab('paper')}>{t('m_practice.on_paper')}</button>
        <button className={`btn small${tab === 'recall' ? ' primary' : ''}`} onClick={() => setTab('recall')}>{t('m_practice.blank_page')}</button>
        <span className="spacer" />
        <button className="btn small" disabled={sync.busy} onClick={() => void sync.run()}>{sync.busy ? '…' : '↻'}</button>
      </div>
      <p className="small muted" style={{ marginTop: 0 }}>
        {store.fetchedAt ? t('m_practice.fromDesk', { when: ago(store.fetchedAt) }) : t('m_practice.not_fetched_yet')}
        {store.queue.length > 0 ? t('m_practice.waitingDesk', { n: store.queue.length }) : ''}
        {sync.message ? ` · ${serverText(sync.message)}` : ''}
      </p>
      {!store.pack ? (
        <Card><p>{t('m_practice.open_this_once_at_home')}</p></Card>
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
    return <Card><p><strong>{t('m_practice.no_open_mistakes')}</strong> {t('m_practice.allPutRight')}</p></Card>;
  }
  return (
    <>
      {open.map((m) => {
        const isOpen = openId === m.attemptId;
        const again = retrying === m.attemptId;
        return (
          <section key={m.attemptId} className="card mistake">
            <div className="small muted" onClick={() => { setOpenId(isOpen ? null : m.attemptId); setRetrying(null); }}>
              {m.course ?? ''} · {m.topic.slice(0, 44)} · {m.response === null ? t('m_practice.left_blank') : `${m.scorePct}%`}{m.past ? ` · ${m.past}` : ''}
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
                  <div className="mistake-part"><div className="small muted">{t('m_practice.you_wrote')}</div><MathText text={m.response} /></div>
                )}
                {m.note && <div className="mistake-part"><div className="small muted">{t('m_practice.the_marker_said')}</div><MathText text={m.note} /></div>}
                <div className="small muted" style={{ marginTop: 10 }}>{t('m_practice.why_did_it_go_wrong')}</div>
                <div className="chips">
                  {CAUSES.map((c) => (
                    <button key={c.id} className={`chip${m.cause === c.id ? ' on' : ''}`} onClick={() => tagCause(m.attemptId, m.cause === c.id ? null : c.id)}>{t(c.labelKey)}</button>
                  ))}
                </div>
                {m.answerKey && (
                  <details className="mistake-part">
                    <summary className="small muted">{t('m_practice.the_answer')}</summary>
                    <MathText text={m.answerKey} />
                  </details>
                )}
                <div className="row" style={{ marginTop: 10, gap: 8 }}>
                  {m.retry ? (
                    <button className="btn small primary" onClick={() => setRetrying(m.attemptId)}>{t('m_practice.try_it_again_on_paper')}</button>
                  ) : (
                    <span className="small muted">{m.answerKey ? t('m_practice.missed_today_it_can_be') : t('m_practice.no_answer_is_kept_for')}</span>
                  )}
                  {marked[m.questionId] && <span className="small muted">{t('m_practice.marked_just_now', { questionId: marked[m.questionId] ?? '' })}</span>}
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
          <p className="small muted">{t('m_practice.work_it_on_paper_start')}</p>
          <button className="btn primary wide" onClick={() => setShown(true)}>{t('m_practice.i_have_worked_it_show')}</button>
        </>
      ) : (
        <>
          <div className="small muted">{t('m_practice.the_answer')}</div>
          <MathText text={answer} />
          <div className="small muted" style={{ marginTop: 10 }}>{t('m_practice.mark_your_own_working_against')}</div>
          <div className="verdicts">
            {VERDICTS.map((v) => <button key={v.id} className={`verdict ${v.id}`} onClick={() => onMark(v.id)}>{say(v.label)}</button>)}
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
    return <Card><p>{t('m_practice.nothing_to_mix_yet_a')}</p></Card>;
  }
  if (!set) {
    return (
      <Card title={t('m_practice.a_mixed_set_on_paper')}>
        <p className="small muted">
          {t('m_practice.questions_from_different_weeks_shuffled')}
        </p>
        {sets.map((s) => {
          const left = s.questions.filter((q) => !marked[q.id]).length;
          return (
            <button key={s.courseId} className="btn wide" style={{ marginTop: 8 }} disabled={left === 0}
              onClick={() => { setCourseId(s.courseId); setAt(0); setShown(false); setTally([]); }}>
              {s.label} — {left === 0 ? t('m_practice.done_for_now') : `${left} question${left === 1 ? '' : 's'}`}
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
      <Card title={t('m_practice.set_finished')}>
        <p><strong>{t('m_practice.of', { right: right, tally: tally.length })}</strong>{t('m_practice.rightWord')}{tally.includes('partly') ? t('m_practice.partlyTail', { count: tally.filter((v) => v === 'partly').length }) : ''}.</p>
        <p className="small muted">{t('m_practice.the_ones_you_missed_are')}</p>
        <button className="btn wide" onClick={() => setCourseId(null)}>{t('m_practice.back')}</button>
      </Card>
    );
  }
  return (
    <section className="card">
      <div className="row small muted">
        <span>{t('m_practice.of_2', { label: set.label, at: at + 1, questions: questions.length })}</span>
        <span className="spacer" />
        <button className="btn small ghost" onClick={() => setCourseId(null)}>{t('m_practice.leave')}</button>
      </div>
      <div className="paper-prompt"><MathText question text={question.prompt} /></div>
      {!shown ? (
        <button className="btn primary wide" onClick={() => setShown(true)}>{t('m_practice.i_have_worked_it_show')}</button>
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
              }}>{say(v.label)}</button>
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
        <p className="small muted">{t('m_practice.notes_closed_everything_you_remember', { course: writing.course })}</p>
        <textarea className="input" rows={12} value={text} maxLength={12000} autoFocus placeholder={t('m_practice.in_your_own_words_turkish')} onChange={(e) => setText(e.target.value)} />
        <div className="row" style={{ marginTop: 10, gap: 8 }}>
          <button className="btn" onClick={() => { setWriting(null); setText(''); }}>{t('m_practice.cancel')}</button>
          <span className="spacer" />
          <button className="btn primary" disabled={text.trim().length < 20} onClick={() => { keepRecall(writing, text.trim()); setWriting(null); setText(''); }}>{t('m_practice.keep_the_page')}</button>
        </div>
      </Card>
    );
  }
  return (
    <>
      <Card title={t('m_practice.write_it_from_memory')}>
        <p className="small muted">
          {t('m_practice.a_topic_you_read_a')}
        </p>
        {topics.length === 0 ? (
          <p className="small">{t('m_practice.nothing_has_rested_long_enough')}</p>
        ) : (
          topics.slice(0, 8).map((t) => (
            <button key={t.nodeId} className="btn wide recall-topic" onClick={() => setWriting(t)}>
              <span>{t.title}</span>
              <span className="small muted">{t.course}{t.weekNo !== null ? ` · ${say('common.weekN', { n: t.weekNo })}` : ''} · {t.daysSince === 0 ? say('time.yesterday') : say('time.dAgo', { n: t.daysSince })}{t.lastCoveredPct !== null ? say('m_practice.lastPct', { n: t.lastCoveredPct }) : ''}</span>
            </button>
          ))
        )}
      </Card>
      {waiting.length > 0 && (
        <Card title={t('m_practice.waiting_for_the_desk')}>
          {waiting.map((q) => q.kind === 'recall' && <p key={q.clientRef} className="small">{t('m_practice.written', { topic: q.topic, writtenAt: ago(q.writtenAt) })}</p>)}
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
          {entry.coveredPct === null ? t('m_practice.not_read_yet') : `${entry.coveredPct}%`}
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
              <div className="small muted">{t('m_practice.stated_wrongly')}</div>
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
    return <Card><p>{sync.busy ? t('m_practice.asking_the_desk') : t('m_practice.open_this_once_at_home_2')}</p></Card>;
  }
  if (courses.length === 0) {
    return <Card><p>{t('m_practice.no_papers_are_recorded_yet')}</p></Card>;
  }
  return (
    <>
      {sync.message && <p className="small muted">{serverText(sync.message)}</p>}
      {courses.map((c) => (
        <Card key={c.courseId} title={c.code ?? c.title}>
          <p className="small muted" style={{ marginTop: 0 }}>
            {c.averagePct === null ? t('m_practice.no_marks_yet') : t('grades.earned', { earned: c.earned, weight: c.weightGraded, avg: c.averagePct })}
          </p>
          {c.lines.map((line) => <ResultLine key={line.assessmentId} line={line} />)}
          {c.note ? (
            <p className="small warn-text">{c.note}</p>
          ) : c.weightLeft > 0 && c.weightGraded > 0 ? (
            <>
              <p className="small muted" style={{ marginBottom: 6 }}>{t('m_practice.the_remaining_must_average', { weightLeft: c.weightLeft })}</p>
              <div className="needs">
                {c.needs.map((n) => (
                  <span key={n.target} className={`need ${n.state}`}>
                    <b>{n.state === 'secured' ? '✓' : n.state === 'out_of_reach' ? '—' : `${Math.ceil(n.needPct ?? 0)}%`}</b>
                    <i>{t('m_practice.for', { target: n.target })}</i>
                  </span>
                ))}
              </div>
            </>
          ) : null}
        </Card>
      ))}
      <p className="small muted">{t('m_practice.a_mark_entered_away_from')}</p>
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
      <input className="input result-num" inputMode="decimal" placeholder={t('m_practice.mark')} value={points} onChange={(e) => setPoints(e.target.value)} />
      <span className="muted">/</span>
      <input className="input result-num" inputMode="decimal" value={max} onChange={(e) => setMax(e.target.value)} />
      {dirty ? (
        <button className="btn small primary" onClick={() => enterGrade(line.assessmentId, p, m)}>{t('m_practice.save')}</button>
      ) : line.pct !== null ? (
        <button className="btn small ghost" title={t('m_practice.take_this_mark_away')} onClick={() => enterGrade(line.assessmentId, null, 100)}>{line.pct}% ×</button>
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

const KIND: Record<Hit['kind'], Key> = { topic: 'palette.kind.topic', note: 'palette.kind.note', file: 'palette.kind.file', page: 'm_practice.kind.page', card: 'palette.kind.card' };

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
        setMessage(unreachable(result.message) ? t('m_practice.searchNeedsDesk') : serverText(result.message));
      }
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query]);

  return (
    <>
      <input className="input" autoFocus placeholder={t('m_practice.a_word_from_your_notes')} value={query} maxLength={80} onChange={(e) => setQuery(e.target.value)} />
      {message && <p className="small warn-text">{serverText(message)}</p>}
      {hits && hits.length === 0 && <p className="small muted" style={{ marginTop: 10 }}>{t('m_practice.nothing_found_for', { trim: query.trim() })}</p>}
      {(hits ?? []).map((hit) => (
        <section key={`${hit.kind}-${hit.id}-${hit.page ?? ''}`} className="card search-hit">
          <div className="small muted">{t(KIND[hit.kind])}{hit.page !== null ? t('m_practice.pageSuffix', { n: hit.page }) : ''}</div>
          <div><MathText text={hit.title} /></div>
          {hit.detail && <div className="small muted"><MathText text={hit.detail} /></div>}
        </section>
      ))}
      {!hits && !message && <p className="small muted" style={{ marginTop: 10 }}>{t('m_practice.two_letters_or_more_it')}</p>}
    </>
  );
}
