import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type CardDraft, type Mistake, type MistakeCause, type PracticeData } from '../api.ts';
import { Card, Empty, Pill, titleCase } from '../ui.tsx';
import { MathText } from '../math.tsx';
import { CardEditor } from '../card-editor.tsx';
import { ExamRoom } from './ExamRoom.tsx';
import { RecallCard } from './Recall.tsx';

/**
 * Mixed sets and the mistakes notebook.
 *
 * A mixed set is a short paper drawn from several weeks already studied, shuffled, with no topic
 * shown: the first thing to work out is which method the question wants — the step a check on one
 * topic never asks for, and the one an exam always does.
 *
 * The notebook keeps every answer that lost most of its marks: what was asked, what was written,
 * what the marker said. The student says why it went wrong; a mistake closes when the question, or
 * a variant of it, is answered well on a later day.
 */

const CAUSES: { id: MistakeCause; label: string; hint: string }[] = [
  { id: 'strategy', label: 'Wrong method', hint: 'I did not see which method or theorem it wanted' },
  { id: 'recall_failure', label: 'Could not recall', hint: 'I knew which one — I could not state the definition, theorem or formula' },
  { id: 'calculation', label: 'Slip in the working', hint: 'Right method, an algebra or arithmetic error' },
  { id: 'conceptual', label: 'Did not understand', hint: 'The idea itself is not clear to me yet' },
  { id: 'misread_question', label: 'Misread it', hint: 'I answered a different question' },
  { id: 'time_pressure', label: 'Ran out of time', hint: 'I could have done it with more time' },
  { id: 'careless', label: 'Careless', hint: 'I knew it and wrote it wrong' },
];
const CAUSE_LABEL: Record<string, string> = {
  ...Object.fromEntries(CAUSES.map((c) => [c.id, c.label])),
  blank: 'Left blank',
  untagged: 'No cause given yet',
};

export function Practice({
  notify, refresh, onStudy,
}: {
  notify: (text: string, danger?: boolean) => void;
  refresh: () => Promise<void>;
  onStudy: (nodeId: string, taskId: string | null, title: string, mode?: 'read' | 'test') => void;
}) {
  const [data, setData] = useState<PracticeData | null>(null);
  const [sitting, setSitting] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [count, setCount] = useState(5);
  const [showFixed, setShowFixed] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [cardDraft, setCardDraft] = useState<CardDraft | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api.practice());
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    }
  }, [notify]);
  useEffect(() => void load(), [load]);

  const fail = (e: unknown) => notify(e instanceof ApiError ? e.message : String(e), true);

  const start = async (courseId: string) => {
    setBusy(courseId);
    try {
      const session = await api.startMixedSet(courseId, count);
      setSitting(session.id);
    } catch (e) {
      // A paper already open for this course is the one to go back to.
      const open =
        e instanceof ApiError && e.kind === 'conflict'
          ? (await api.exams(courseId).catch(() => [])).find((x) => x.state === 'in_progress')
          : undefined;
      if (open) {
        notify('A paper of this course was still open — here it is.');
        setSitting(open.id);
      } else fail(e);
    } finally {
      setBusy(null);
    }
  };

  const tag = async (m: Mistake, cause: MistakeCause | null) => {
    try {
      await api.tagMistake(m.attemptId, cause);
      await load();
    } catch (e) { fail(e); }
  };

  const variant = async (m: Mistake) => {
    setBusy(m.attemptId);
    try {
      await api.mistakeVariant(m.attemptId);
      notify('A variant is written. It is asked first in the next mixed set of this course.');
      await load();
    } catch (e) { fail(e); } finally { setBusy(null); }
  };

  if (sitting) {
    return (
      <>
        <div className="page-head">
          <div>
            <h1>Mixed practice</h1>
            <div className="page-sub">
              No topic is shown. For each question, decide first which method it wants — then work it on paper and write the answer.
            </div>
          </div>
        </div>
        <div className="grid">
          <ExamRoom
            sessionId={sitting}
            onClose={() => { setSitting(null); void load(); void refresh(); }}
            notify={notify}
            refresh={refresh}
          />
        </div>
      </>
    );
  }

  const mistakes = (data?.mistakes ?? []).filter((m) => showFixed || m.status === 'open');
  const causeCounts = Object.entries(data?.byCause ?? {}).sort((a, b) => b[1] - a[1]);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Practice</h1>
          <div className="page-sub">Mixed sets across the weeks you have studied, and every mistake until it is put right.</div>
        </div>
      </div>

      <Card
        title="Mixed set"
        action={
          <label className="small muted row" style={{ gap: 6 }}>
            questions
            <select className="input sm" value={count} onChange={(e) => setCount(Number(e.target.value))}>
              {[3, 5, 8, 10].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
        }
      >
        <p className="small muted" style={{ marginTop: 0 }}>
          A few questions from different weeks, shuffled, topic hidden until you hand it in. Your open mistakes come first,
          then questions you have never tried. Untimed; marked like any paper.
        </p>
        {!data ? (
          <Empty>Loading…</Empty>
        ) : data.courses.length === 0 ? (
          <Empty>
            Nothing to mix yet. A mixed set needs questions from at least two topics you have studied — pass a check or two in
            Study, or add past questions under Exams.
          </Empty>
        ) : (
          <div className="list">
            {data.courses.map((c) => (
              <div key={c.courseId} className="list-row">
                <div style={{ minWidth: 0 }}>
                  <div><span className="mono small muted">{c.label}</span> {titleCase(c.title)}</div>
                  <div className="small muted">
                    {c.ready} question{c.ready === 1 ? '' : 's'} ready from {c.topics} topic{c.topics === 1 ? '' : 's'} over {c.weeks} week{c.weeks === 1 ? '' : 's'}
                    {c.openMistakes > 0 ? ` · ${c.openMistakes} open mistake${c.openMistakes === 1 ? '' : 's'}` : ''}
                  </div>
                </div>
                <div className="spacer" />
                <button className="btn sm primary" disabled={busy !== null || c.ready < 2} title={c.ready < 2 ? 'Needs at least two questions' : ''} onClick={() => void start(c.courseId)}>
                  {busy === c.courseId ? 'Building…' : `Start ${Math.min(count, c.ready)} question${Math.min(count, c.ready) === 1 ? '' : 's'}`}
                </button>
              </div>
            ))}
          </div>
        )}
      </Card>

      {data?.calibration && data.calibration.papers > 0 && (
        <p className="small muted" style={{ margin: '8px 2px 0' }}>
          {Math.abs(data.calibration.gap) <= 7
            ? `Over your last ${data.calibration.papers} paper${data.calibration.papers === 1 ? '' : 's'} the mark you expected was within ${Math.abs(data.calibration.gap)} points of the mark you got.`
            : data.calibration.gap > 0
              ? `Over your last ${data.calibration.papers} paper${data.calibration.papers === 1 ? '' : 's'} you expected ${data.calibration.gap} points more than you got, on average. What feels known is not all known yet — the blank page below is the cure.`
              : `Over your last ${data.calibration.papers} paper${data.calibration.papers === 1 ? '' : 's'} you got ${-data.calibration.gap} points more than you expected, on average.`}
        </p>
      )}

      <div style={{ height: 14 }} />

      <RecallCard notify={notify} onStudy={onStudy} />

      <div style={{ height: 14 }} />

      <Card
        title={`Mistakes${data ? ` · ${data.open} open` : ''}`}
        action={
          data && data.fixed > 0 ? (
            <label className="small muted row" style={{ gap: 6 }}>
              <input type="checkbox" checked={showFixed} onChange={(e) => setShowFixed(e.target.checked)} />
              show the {data.fixed} put right
            </label>
          ) : undefined
        }
      >
        {causeCounts.length > 0 && (
          <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
            {causeCounts.map(([cause, n]) => (
              <Pill key={cause} {...(cause === 'untagged' ? {} : { tone: 'warn' as const })}>{CAUSE_LABEL[cause] ?? cause} · {n}</Pill>
            ))}
          </div>
        )}
        {!data ? (
          <Empty>Loading…</Empty>
        ) : mistakes.length === 0 ? (
          <Empty>{data.fixed > 0 ? 'Every mistake so far has been put right.' : 'No mistakes recorded yet. They appear here after a check, a paper or a mixed set is marked.'}</Empty>
        ) : (
          <div className="mistakes">
            {mistakes.map((m) => {
              const open = openId === m.attemptId;
              return (
                <div key={m.attemptId} className={`mistake${m.status === 'fixed' ? ' fixed' : ''}`}>
                  <button className="mistake-head" onClick={() => setOpenId(open ? null : m.attemptId)} aria-expanded={open}>
                    <span className="mistake-score">{m.response === null ? '—' : `${m.scorePct}%`}</span>
                    <span className="mistake-prompt"><MathText question text={open ? m.prompt : cut(m.prompt, 150)} /></span>
                    <span className="mistake-meta small muted">
                      {m.course ?? ''} · {shortDate(m.at)}
                      {m.status === 'fixed' ? ' · put right' : m.variantWaiting ? ' · variant waiting' : ''}
                    </span>
                  </button>

                  {open && (
                    <div className="mistake-body">
                      <div className="small muted">{m.topic}{m.past ? ` · asked before: ${m.past}` : ''}</div>

                      <h4>You wrote</h4>
                      {m.response === null ? <p className="muted">Left blank.</p> : <p className="pre"><MathText text={m.response} /></p>}

                      {m.note && m.response !== null && (
                        <>
                          <h4>The marker said</h4>
                          <p className="pre"><MathText text={m.note} /></p>
                        </>
                      )}
                      {m.answerKey && (
                        <details>
                          <summary>The answer</summary>
                          <p className="pre"><MathText text={m.answerKey} /></p>
                        </details>
                      )}

                      <h4>Why did it go wrong?</h4>
                      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                        {CAUSES.map((c) => (
                          <button
                            key={c.id}
                            className={`btn sm${m.cause === c.id ? ' primary' : ' ghost'}`}
                            title={c.hint}
                            onClick={() => void tag(m, m.cause === c.id ? null : c.id)}
                          >
                            {c.label}
                          </button>
                        ))}
                      </div>
                      {m.cause && <p className="small muted" style={{ marginTop: 8 }}>{ADVICE[m.cause]}</p>}

                      <div className="row" style={{ gap: 8, marginTop: 14, flexWrap: 'wrap' }}>
                        <button className="btn sm" disabled={busy !== null || m.variantWaiting} title="A new question on the same method, asked first in the next mixed set" onClick={() => void variant(m)}>
                          {busy === m.attemptId ? 'Writing…' : m.variantWaiting ? 'Variant waiting in the next set' : 'Write me a variant'}
                        </button>
                        <button
                          className="btn sm"
                          title="Keep it as a flashcard: the question on the front, the answer on the back"
                          onClick={() =>
                            setCardDraft({
                              front: m.prompt,
                              back: [m.answerKey ?? '', m.note ? `> ${m.note.replace(/\n+/g, ' ')}` : ''].filter(Boolean).join('\n\n'),
                              origin: 'manual',
                              courseId: m.courseId,
                              nodeId: m.nodeId,
                            })
                          }
                        >
                          🃏 Make a card
                        </button>
                        <button className="btn sm ghost" onClick={() => onStudy(m.nodeId, null, m.topic)}>Read the topic again</button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Card>

      {cardDraft && (
        <CardEditor
          draft={cardDraft}
          onClose={() => setCardDraft(null)}
          onSaved={() => { setCardDraft(null); notify('Card added.'); }}
          notify={notify}
        />
      )}
    </>
  );
}

/** What to do about each kind of mistake — one line, the thing that actually helps. */
const ADVICE: Record<MistakeCause, string> = {
  strategy: 'Mixed sets are the cure: they make you choose the method before anything says which it is.',
  recall_failure: 'Make a card of the statement you could not recall — it comes back until it stays.',
  calculation: 'Slow the working down, and check each line against the one before it. A variant will tell you if it was a one-off.',
  conceptual: 'Read the topic again and ask the tutor about the step that lost you, then ask for a variant.',
  misread_question: 'Underline what is given and what is asked before writing anything.',
  time_pressure: 'Reflex drills in Gym, and a timed paper under Exams: speed comes from recognising the type at once.',
  careless: 'Re-read your last line against the question before handing in.',
};

const cut = (text: string, n: number): string => (text.length > n ? `${text.slice(0, n).trimEnd()}…` : text);
const shortDate = (iso: string): string => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
