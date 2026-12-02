import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, type ExamSession, type ExamQuestion } from '../api.ts';
import { Card, Pill, Empty, Bar, pct } from '../ui.tsx';
import { MathText } from '../math.tsx';
import { t, tp, type Key } from '../i18n.ts';

/**
 * Sitting a paper, and reading it afterwards.
 *
 * The screen deliberately looks less helpful than the rest of the application. No mastery bars,
 * no tier badges, no hints, nothing about how the student is doing — because the value of a
 * simulation comes from its resemblance to a room where none of that is available either. The
 * only thing on screen that is not on a real paper is the clock, which is on the wall.
 *
 * The timer counts down locally for smoothness and is *not* authoritative: the server recomputes
 * the deadline from the stored start time on every write and refuses late answers whatever this
 * component believes. A paused tab does not buy a minute.
 */
export function ExamRoom({
  sessionId,
  onClose,
  notify,
  refresh,
}: {
  sessionId: string;
  onClose: () => void;
  notify: (text: string, danger?: boolean) => void;
  refresh: () => Promise<void>;
}) {
  const [session, setSession] = useState<ExamSession | null>(null);
  const [current, setCurrent] = useState(1);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  // Asked at hand-in, before any marking is seen: the mark the student expects.
  const [asking, setAsking] = useState(false);
  const [expected, setExpected] = useState('');
  const [seconds, setSeconds] = useState<number | null>(null);
  const enteredAt = useRef(Date.now());
  // Each question opens at its top, not where the last one was scrolled to.
  const topRef = useRef<HTMLDivElement | null>(null);
  const sessionKey = session?.id ?? null;
  useEffect(() => {
    topRef.current?.scrollIntoView({ block: 'start' });
  }, [current, sessionKey]);

  const fail = useCallback(
    (e: unknown) => notify(e instanceof ApiError ? e.message : String(e), true),
    [notify],
  );

  const load = useCallback(async () => {
    try {
      const loaded = await api.exam(sessionId);
      setSession(loaded);
      setSeconds(loaded.secondsRemaining);
      return loaded;
    } catch (e) {
      fail(e);
      return null;
    }
  }, [sessionId, fail]);

  useEffect(() => {
    void load();
  }, [load]);

  // A display tick only. The number it shows is refreshed from the server on every answer, so
  // it cannot drift far, and it is never what decides whether an answer is in time.
  useEffect(() => {
    if (seconds === null || session?.state !== 'in_progress') return;
    const timer = window.setInterval(() => setSeconds((s) => (s === null ? null : Math.max(0, s - 1))), 1000);
    return () => window.clearInterval(timer);
  }, [seconds === null, session?.state]);

  const question = session?.questions.find((q) => q.ord === current) ?? null;

  useEffect(() => {
    setDraft(question?.responseText ?? '');
    enteredAt.current = Date.now();
  }, [question?.ord, question?.responseText]);

  if (!session) {
    return (
      <Card title={t('examroom.exam')}>
        <Empty>{t('examroom.loading')}</Empty>
      </Card>
    );
  }

  const live = session.state === 'in_progress';

  const answer = async (patch: Record<string, unknown>) => {
    setBusy(true);
    try {
      const updated = await api.answerExam(sessionId, {
        ord: current,
        timeSpentMs: Date.now() - enteredAt.current,
        ...patch,
      });
      setSession(updated);
      setSeconds(updated.secondsRemaining);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const move = async (to: number) => {
    if (to < 1 || to > session.questions.length) return;
    // A typed answer is saved on the way out, so moving on never silently discards working.
    if (live && question && question.kind !== 'mcq' && draft !== (question.responseText ?? '')) {
      await answer({ responseText: draft });
    }
    setCurrent(to);
  };

  const submit = async (expectedPct: number | null = null) => {
    setBusy(true);
    try {
      if (live && question && question.kind !== 'mcq' && draft !== (question.responseText ?? '')) {
        await api.answerExam(sessionId, { ord: current, responseText: draft });
      }
      const result = await api.submitExam(sessionId, expectedPct);
      setAsking(false);
      setSession(result);
      await refresh();
      notify(
        result.pct === null || result.pct === undefined
          ? t('examroom.handedInUnmarked')
          : t('examroom.handedInPct', { pct: pct(result.pct) }),
      );
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const mark = async (ord: number, score: number) => {
    setBusy(true);
    try {
      setSession(await api.markExamAnswer(sessionId, ord, score));
      await refresh();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div ref={topRef} />
      <Card title={t(live ? 'examroom.inProgress' : 'examroom.markedTitle', { mode: EXAM_MODE[session.mode] !== undefined ? t(EXAM_MODE[session.mode]!) : session.mode })}>
        <div className="row wrap" style={{ marginBottom: 10 }}>
          <div>
            <div>{session.courseTitle}</div>
            <div className="small" style={{ color: 'var(--dim)' }}>
              {t('examroom.summaryLine', { questions: tp('examroom.questions', session.questions.length), marks: tp('examroom.marks', session.totalPoints) })}
              {session.rules.timed ? t('examroom.timedTail', { minutes: tp('examroom.minutes', session.durationMin) }) : t('examroom.untimed')}
            </div>
          </div>
          <div className="spacer" />
          {live && seconds !== null && <Clock seconds={seconds} />}
          <button className="btn sm ghost" onClick={onClose}>
            {live ? t('examroom.leave') : t('examroom.close')}
          </button>
        </div>

        {session.note && <div className="banner warn">{session.note}</div>}

        {live ? (
          <>
            <div className="bar" style={{ marginBottom: 12 }}>
              <i style={{ width: `${(session.answeredCount / Math.max(1, session.questions.length)) * 100}%` }} />
            </div>
            <div className="qnav">
              {session.questions.map((q) => (
                <button
                  key={q.ord}
                  className={`qnav-item${q.ord === current ? ' on' : ''}${q.answered ? ' done' : ''}${q.flagged ? ' flag' : ''}`}
                  disabled={!session.rules.allowNavigation && q.ord !== current}
                  onClick={() => void move(q.ord)}
                  title={q.flagged ? 'flagged' : q.answered ? 'answered' : t('examroom.not_answered')}
                >
                  {q.ord}
                </button>
              ))}
            </div>
            {!session.rules.allowNavigation && (
              <p className="small muted" style={{ marginBottom: 0 }}>
                {t('examroom.this_paper_does_not_allow')}
              </p>
            )}
          </>
        ) : (
          <Verdict session={session} />
        )}
      </Card>

      {live && asking && (
        <Card title={t('examroom.before_it_is_marked')}>
          <p className="small" style={{ marginTop: 0 }}>
            {t('examroom.what_mark_do_you_expect')}
          </p>
          <div className="row wrap" style={{ gap: 8 }}>
            <input
              className="input sm"
              style={{ width: 90 }}
              inputMode="numeric"
              autoFocus
              placeholder="e.g. 65"
              value={expected}
              onChange={(e) => setExpected(e.target.value.replace(/[^0-9]/g, '').slice(0, 3))}
              onKeyDown={(e) => e.key === 'Enter' && expected !== '' && Number(expected) <= 100 && void submit(Number(expected))}
            />
            <span className="muted">%</span>
            <button className="btn primary" disabled={busy || expected === '' || Number(expected) > 100} onClick={() => void submit(Number(expected))}>
              {t('examroom.hand_in')}
            </button>
            <button className="btn" disabled={busy} onClick={() => void submit(null)}>{t('examroom.hand_in_without_guessing')}</button>
            <div className="spacer" />
            <button className="btn ghost" disabled={busy} onClick={() => setAsking(false)}>{t('examroom.back_to_the_paper')}</button>
          </div>
        </Card>
      )}

      {live && question && !asking && (
        <LiveQuestion
          question={question}
          total={session.questions.length}
          busy={busy}
          draft={draft}
          setDraft={setDraft}
          allowFlagging={session.rules.allowFlagging}
          onAnswer={answer}
          onMove={move}
          onSubmit={async () => setAsking(true)}
        />
      )}

      {!live &&
        session.questions.map((q) => (
          <MarkedQuestion key={q.ord} question={q} busy={busy} onMark={(score) => void mark(q.ord, score)} />
        ))}
    </>
  );
}

function Clock({ seconds }: { seconds: number }) {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  const tone = seconds <= 300 ? 'danger' : seconds <= 900 ? 'warn' : undefined;
  return (
    <span className={`exam-clock${tone ? ` ${tone}` : ''}`}>
      {minutes}:{String(rest).padStart(2, '0')}
    </span>
  );
}

function LiveQuestion({
  question,
  total,
  busy,
  draft,
  setDraft,
  allowFlagging,
  onAnswer,
  onMove,
  onSubmit,
}: {
  question: ExamQuestion;
  total: number;
  busy: boolean;
  draft: string;
  setDraft: (v: string) => void;
  allowFlagging: boolean;
  onAnswer: (patch: Record<string, unknown>) => Promise<void>;
  onMove: (to: number) => Promise<void>;
  onSubmit: () => Promise<void>;
}) {
  return (
    <Card title={t('examroom.questionOfTotal', { ord: question.ord, total })}>
      <div className="row wrap" style={{ marginBottom: 12 }}>
        <Pill>{tp('examroom.marks', question.points)}</Pill>
        <span className="small" style={{ color: 'var(--dim)' }}>{question.topic}</span>
        {question.past && <Pill tone="warn">{t('examroom.asked_before', { past: question.past })}</Pill>}
        <div className="spacer" />
        {allowFlagging && (
          <button
            className={`btn sm${question.flagged ? ' primary' : ' ghost'}`}
            disabled={busy}
            onClick={() => void onAnswer({ flagged: !question.flagged })}
          >
            {question.flagged ? t('examroom.flagged') : t('examroom.flag_for_review')}
          </button>
        )}
      </div>

      <p className="exam-prompt"><MathText question text={question.prompt} /></p>

      {question.kind === 'mcq' ? (
        <div className="grid" style={{ gap: 8 }}>
          {question.options.map((option) => (
            <button
              key={option.id}
              className={`choice${question.responseOptionId === option.id ? ' on' : ''}`}
              disabled={busy}
              onClick={() => void onAnswer({ responseOptionId: option.id })}
            >
              <MathText text={option.text} />
            </button>
          ))}
        </div>
      ) : (
        <label className="field">
          {t('examroom.your_answer_with_your_working')}
          <textarea
            rows={10}
            value={draft}
            disabled={busy}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={t('examroom.show_the_steps_partial_credit')}
          />
        </label>
      )}

      <div className="row wrap" style={{ marginTop: 14 }}>
        <button className="btn" disabled={busy || question.ord === 1} onClick={() => void onMove(question.ord - 1)}>
          {t('examroom.back')}
        </button>
        <button className="btn" disabled={busy || question.ord === total} onClick={() => void onMove(question.ord + 1)}>
          {t('examroom.next')}
        </button>
        <div className="spacer" />
        <button className="btn primary" disabled={busy} onClick={() => void onSubmit()}>
          {t('examroom.hand_in')}
        </button>
      </div>
    </Card>
  );
}

function Verdict({ session }: { session: ExamSession }) {
  const analysis = session.analysis;
  const marked = session.pct !== null && session.pct !== undefined;

  return (
    <>
      <div className="row wrap" style={{ gap: 20, marginBottom: 12 }}>
        <div>
          <div className="stat">{marked ? pct(session.pct!) : '—'}</div>
          <div className="stat-sub">
            {marked ? t('examroom.marks', { scored: session.scored ?? 0, outOf: session.outOf ?? 0 }) : t('examroom.nothing_could_be_marked_yet')}
          </div>
        </div>
        {(session.unmarked ?? 0) > 0 && (
          <div>
            <div className="stat" style={{ fontSize: 22 }}>{session.unmarked}</div>
            <div className="stat-sub">{t('examroom.awaiting_your_marking')}</div>
          </div>
        )}
        {analysis && (
          <div>
            <div className="stat" style={{ fontSize: 22 }}>
              {Math.round(analysis.time.totalMin)}/{analysis.time.allowedMin}
            </div>
            <div className="stat-sub">{t('examroom.minutes_used')}</div>
          </div>
        )}
      </div>

      {(session.unmarked ?? 0) > 0 && (
        <div className="banner warn">
          {t('examroom.answer_s_could_not_be', { unmarked: session.unmarked ?? 0 })}</div>
      )}

      {analysis && <div className="banner">{analysis.verdict}</div>}

      {marked && session.expectedPct !== null && session.expectedPct !== undefined && (
        <div className="banner">{calibrationLine(session.expectedPct, Math.round(session.pct! * 100))}</div>
      )}

      {analysis?.strategy && analysis.strategy.perQuestion.some((q) => q.minutes > 0) && (
        <>
          <h3 style={{ marginTop: 16 }}>{t('examroom.how_the_time_went')}</h3>
          <ul className="small" style={{ marginTop: 0 }}>
            {analysis.strategy.advice.map((line, i) => <li key={i}>{line}</li>)}
          </ul>
          <div className="list small">
            {analysis.strategy.perQuestion.map((q) => (
              <div key={q.ord} className="list-row">
                <span className="mono" style={{ width: 34 }}>Q{q.ord}</span>
                <span style={{ width: 70 }}>{t('examroom.pt', { points: q.points })}</span>
                <span style={{ width: 130 }}>{q.answered ? `${q.minutes} / ${q.budgetMin} min` : 'blank'}</span>
                <span>{q.pct === null ? '' : `${Math.round(q.pct * 100)}%`}</span>
                <div className="spacer" />
                <span className={`pill${q.pace === 'stuck' || q.pace === 'blank' ? ' danger' : q.pace === 'slow' ? ' warn' : q.pace === 'quick' ? ' ok' : ''}`}>
                  {q.pace === 'on_time' ? t('examroom.on_time') : q.pace}
                </span>
              </div>
            ))}
          </div>
          <p className="small muted">{t('examroom.takeInOrder', { order: analysis.strategy.order.map((o) => `Q${o}`).join(' → ') })}</p>
        </>
      )}

      {analysis && analysis.topics.length > 0 && (
        <>
          <h3 style={{ marginTop: 16 }}>{t('examroom.by_topic')}</h3>
          <div className="dims">
            {analysis.topics.map((topic) => (
              <div className="dim-row" key={topic.nodeId}>
                <span className="small">{topic.label}</span>
                <Bar value={topic.pct} tone={topic.pct >= 0.75 ? 'ok' : topic.pct >= 0.5 ? 'warn' : 'danger'} />
                <span className="mono small">{pct(topic.pct)}</span>
              </div>
            ))}
          </div>
        </>
      )}

      {analysis && analysis.levels.length > 0 && (
        <>
          <h3 style={{ marginTop: 16 }}>{t('examroom.by_difficulty')}</h3>
          <div className="dims">
            {analysis.levels.map((level) => (
              <div className="dim-row" key={level.level}>
                <span className="small">{level.level.replace('_', ' ')}</span>
                <Bar value={level.pct} tone={level.pct >= 0.75 ? 'ok' : level.pct >= 0.5 ? 'warn' : 'danger'} />
                <span className="mono small">{pct(level.pct)}</span>
              </div>
            ))}
          </div>
        </>
      )}
    </>
  );
}

function MarkedQuestion({
  question,
  busy,
  onMark,
}: {
  question: ExamQuestion;
  busy: boolean;
  onMark: (score: number) => void;
}) {
  const unmarked = question.score === null;

  return (
    <Card title={`Question ${question.ord} · ${question.topic}`}>
      <div className="row wrap" style={{ marginBottom: 10 }}>
        {unmarked ? (
          <Pill tone="warn">{t('examroom.not_marked')}</Pill>
        ) : (
          <Pill tone={question.score! >= 0.99 ? 'ok' : question.score! > 0 ? 'warn' : 'danger'}>
            {t('examroom.of', { score: pct(question.score!), points: question.points })}
          </Pill>
        )}
        {question.gradedBy && (
          <span className="small" style={{ color: 'var(--dim)' }}>{t('examroom.marked_by', { gradedBy: question.gradedBy })}</span>
        )}
      </div>

      <p className="exam-prompt"><MathText question text={question.prompt} /></p>

      <div className="grid cols-2" style={{ gap: 14 }}>
        <div>
          <h3>{t('examroom.you_wrote')}</h3>
          <p className="small" style={{ whiteSpace: 'pre-wrap', marginTop: 0 }}>
            <MathText text={question.responseText ??
              question.options.find((o) => o.id === question.responseOptionId)?.text ??
              t('examroom.leftBlank')} />
          </p>
        </div>
        <div>
          <h3>{t('examroom.the_answer')}</h3>
          <p className="small" style={{ whiteSpace: 'pre-wrap', marginTop: 0 }}><MathText text={question.answerKey ?? '—'} /></p>
          {question.expectedSteps.length > 0 && (
            <ol className="small muted" style={{ paddingLeft: 18 }}>
              {question.expectedSteps.map((step, i) => (
                <li key={`${i}-${step}`}><MathText text={step} /></li>
              ))}
            </ol>
          )}
        </div>
      </div>

      {question.graderNote && <div className="banner" style={{ marginTop: 12 }}><MathText text={question.graderNote} /></div>}

      {unmarked && (
        <div className="row wrap" style={{ marginTop: 12 }}>
          <span className="small muted">{t('examroom.mark_it_yourself')}</span>
          <button className="btn sm" disabled={busy} onClick={() => onMark(0)}>{t('examroom.wrong')}</button>
          <button className="btn sm" disabled={busy} onClick={() => onMark(0.5)}>{t('examroom.partly_right')}</button>
          <button className="btn sm" disabled={busy} onClick={() => onMark(1)}>{t('examroom.right')}</button>
        </div>
      )}
    </Card>
  );
}

const EXAM_MODE: Record<string, Key> = {
  practice: 'exam.mode.practice',
  simulation: 'exam.mode.simulation',
  hardcore: 'exam.mode.hardcore',
  boss: 'exam.mode.boss',
};

/** Expected against got, said plainly. Within a few points either way is knowing what one knows. */
function calibrationLine(expected: number, got: number): string {
  const gap = expected - got;
  const head = t('examroom.expectedGot', { expected, got });
  if (Math.abs(gap) <= 7) return t('examroom.calibOk', { head });
  if (gap > 0) {
    return t('examroom.calibOver', { head, gap });
  }
  return t('examroom.calibUnder', { head, gap: -gap });
}
