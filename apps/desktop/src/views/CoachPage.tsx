/**
 * The coach and the gap panel.
 *
 * The coach reads how the week went and where each course stands, and says what matters next —
 * weekly on its own, and whenever asked. Beneath it, the gaps: what has been taught and is not
 * known yet (or not measured yet), each with why, and the next step.
 */

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type CoachView, type GapView } from '../api.ts';
import { Card, Empty, Pill } from '../ui.tsx';
import { MathText } from '../math.tsx';

const KIND: Record<GapView['kind'], { label: string; tone?: 'warn' | 'danger' }> = {
  untested: { label: 'not measured' },
  weak: { label: 'weak', tone: 'danger' },
  shaky: { label: 'shaky', tone: 'warn' },
  slipping: { label: 'slipping', tone: 'warn' },
};

const ago = (iso: string): string => {
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (minutes < 60) return `${Math.max(1, minutes)} min ago`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h ago`;
  return `${Math.floor(minutes / 1440)} days ago`;
};

export function CoachPage({
  notify,
  onStudy,
}: {
  notify: (text: string, danger?: boolean) => void;
  onStudy: (nodeId: string, taskId: string | null, title: string, mode?: 'read' | 'test') => void;
}) {
  const [view, setView] = useState<CoachView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [question, setQuestion] = useState('');

  const load = useCallback(async () => {
    try {
      setView(await api.coach());
    } catch (e) {
      notify(e instanceof ApiError ? e.message : 'Could not reach the coach.', true);
    }
  }, [notify]);

  useEffect(() => {
    void load();
  }, [load]);

  const review = async () => {
    setBusy('Writing…');
    try {
      await api.coachReview();
      await load();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : 'Could not write the review.', true);
    } finally {
      setBusy(null);
    }
  };

  const ask = async () => {
    setBusy('Thinking…');
    try {
      await api.askCoach(question.trim());
      setQuestion('');
      await load();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : 'The coach could not answer.', true);
    } finally {
      setBusy(null);
    }
  };

  if (view === null) return <Card title="Coach"><Empty>Reading…</Empty></Card>;
  const r = view.review?.review ?? null;
  const w = view.week;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Coach</h1>
          <div className="page-sub">How the week went, what matters next, and the gaps in what has been taught — read from your own record, on this computer.</div>
        </div>
      </div>

      <div className="grid">
        <Card
          title="This week"
          action={
            <button className="btn sm" disabled={busy !== null} onClick={() => void review()}>
              {busy === 'Writing…' ? busy : r ? 'Write a new review' : 'Write the review'}
            </button>
          }
        >
          {r === null ? (
            <Empty>No review yet. One is written every Sunday evening — or now, with the button.</Empty>
          ) : (
            <>
              <h3 style={{ marginTop: 0 }}>{r.headline}</h3>
              <p>{r.assessment}</p>
              <ol>
                {r.priorities.map((p, i) => (
                  <li key={i} style={{ marginBottom: 6 }}>
                    <strong>{p.what}</strong>
                    <div className="small muted">{p.why}</div>
                  </li>
                ))}
              </ol>
              <div className="banner ok"><strong>Today:</strong> {r.today}</div>
              {r.encouragement && <p className="small">{r.encouragement}</p>}
              <p className="small muted" style={{ marginBottom: 0 }}>
                Written {ago(view.review!.at)}
                {r.byRule ? ' by rule — no model on this computer answered.' : ` by ${view.review!.model ?? 'a local model'}, on this computer.`}
              </p>
            </>
          )}
        </Card>

        <Card title="The week in numbers">
          <div className="list small">
            <div className="list-row">Daily missions finished <div className="spacer" /> <strong>{w.missionsDone}/{w.missionDays}</strong></div>
            <div className="list-row">Practice answers (good) <div className="spacer" /> <strong>{w.answers} ({w.answersRight})</strong></div>
            <div className="list-row">Lesson videos: got it / partly / not <div className="spacer" /> <strong>{w.lessonTaps.gotIt} / {w.lessonTaps.partly} / {w.lessonTaps.not}</strong></div>
            <div className="list-row">Reflex drills (right) <div className="spacer" /> <strong>{w.reflexAnswers} ({w.reflexRight})</strong></div>
            <div className="list-row">Puzzles solved <div className="spacer" /> <strong>{w.puzzlesSolved}</strong></div>
          </div>
          {view.examsSoon.length > 0 && (
            <>
              <div className="small" style={{ fontWeight: 600, margin: '12px 0 6px' }}>Exams in the next three weeks</div>
              <div className="list small">
                {view.examsSoon.map((e) => (
                  <div key={`${e.course}${e.at}`} className="list-row">
                    {e.course} — {e.title}
                    <div className="spacer" />
                    {new Date(e.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}
                    {e.weightPct !== null ? ` · ${e.weightPct}%` : ''}
                    {e.readiness !== null ? ` · ready ${Math.round(e.readiness * 100)}%` : ''}
                  </div>
                ))}
              </div>
            </>
          )}
        </Card>
      </div>

      <Card title="Ask your coach">
        <div className="row" style={{ gap: 8 }}>
          <textarea
            className="input"
            rows={2}
            style={{ flex: 1 }}
            placeholder="Anything — what to do tonight, whether you are ready for the quiz, why a course feels hard…"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
          />
          <button className="btn primary" disabled={busy !== null || question.trim().length < 3} onClick={() => void ask()}>
            {busy === 'Thinking…' ? busy : 'Ask'}
          </button>
        </div>
        {view.answers.map((a) => (
          <div key={a.id} className="list-row notice" style={{ marginTop: 10, display: 'block' }}>
            <div className="small muted">{a.question} · {ago(a.at)}</div>
            <p style={{ marginBottom: 0, whiteSpace: 'pre-wrap' }}><MathText text={a.answer} /></p>
          </div>
        ))}
        <p className="small muted" style={{ marginBottom: 0 }}>The coach runs only on a model on this computer: your record never leaves it.</p>
      </Card>

      <Card title="Gaps — what is taught and not known yet">
        {view.gaps.top.length === 0 ? (
          <Empty>No gaps among what has been taught.</Empty>
        ) : (
          <div className="list">{view.gaps.top.map((g) => <GapRow key={g.topicId} gap={g} withCourse onStudy={onStudy} />)}</div>
        )}
      </Card>

      {view.gaps.courses.filter((c) => c.taught > 0).map((c) => (
        <Card key={c.courseId} title={`${c.code ? `${c.code} · ` : ''}${c.title}`}>
          <p className="small muted" style={{ marginTop: 0 }}>
            {c.measured}/{c.taught} taught topics measured. {c.summary}
            {c.nextExam ? ` Next: ${c.nextExam.title}, ${new Date(c.nextExam.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}${c.nextExam.readiness !== null ? `, ready ${Math.round(c.nextExam.readiness * 100)}%` : ''}.` : ''}
          </p>
          <details>
            <summary className="small">{c.gaps.length} gap{c.gaps.length === 1 ? '' : 's'}</summary>
            <div className="list" style={{ marginTop: 8 }}>{c.gaps.map((g) => <GapRow key={g.topicId} gap={g} onStudy={onStudy} />)}</div>
          </details>
        </Card>
      ))}
    </>
  );
}

function GapRow({
  gap,
  withCourse = false,
  onStudy,
}: {
  gap: GapView;
  withCourse?: boolean;
  onStudy: (nodeId: string, taskId: string | null, title: string, mode?: 'read' | 'test') => void;
}) {
  const kind = KIND[gap.kind];
  return (
    <div className="list-row" style={{ display: 'block' }}>
      <div className="row wrap" style={{ gap: 8 }}>
        <Pill tone={kind.tone}>{kind.label}</Pill>
        <strong>{gap.title}</strong>
        <span className="small muted">
          {withCourse ? `${gap.courseTitle} · ` : ''}{gap.weekNo !== null ? `week ${gap.weekNo}` : ''}
          {gap.mastery !== null ? ` · mastery ${Math.round(gap.mastery * 100)}%` : ''}
        </span>
      </div>
      <ul className="small muted" style={{ margin: '4px 0 6px 18px', padding: 0 }}>
        {gap.evidence.map((e, i) => <li key={i}>{e}</li>)}
      </ul>
      <div className="row wrap" style={{ gap: 6 }}>
        {gap.actions.map((a, i) =>
          a.kind === 'lesson' && a.url ? (
            <a key={i} className="btn sm ghost" href={a.url} target="_blank" rel="noreferrer noopener">{a.label}</a>
          ) : (
            <button
              key={i}
              className={`btn sm${a.kind === 'test' ? ' primary' : ' ghost'}`}
              onClick={() => onStudy(gap.nodeId, null, gap.title, a.kind === 'test' ? 'test' : 'read')}
            >
              {a.label}
            </button>
          ),
        )}
      </div>
    </div>
  );
}
