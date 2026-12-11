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
import { t, tp, serverText, serverSentences, type Key } from '../i18n.ts';
import { CourseScope, useCourseScope } from '../scope.tsx';

const KIND: Record<GapView['kind'], { label: Key; tone?: 'warn' | 'danger' }> = {
  untested: { label: 'coach.kind.untested' },
  weak: { label: 'coach.kind.weak', tone: 'danger' },
  shaky: { label: 'coach.kind.shaky', tone: 'warn' },
  slipping: { label: 'coach.kind.slipping', tone: 'warn' },
};

const ago = (iso: string): string => {
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (minutes < 60) return t('time.minAgo', { n: Math.max(1, minutes) });
  if (minutes < 48 * 60) return t('time.hAgo', { n: Math.floor(minutes / 60) });
  return t('time.daysAgo', { n: Math.floor(minutes / 1440) });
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

  const [course] = useCourseScope();
  const load = useCallback(async () => {
    try {
      setView(await api.coach(course));
    } catch (e) {
      notify(e instanceof ApiError ? e.message : t('coach.couldNotReach'), true);
    }
  }, [notify, course]);

  useEffect(() => {
    void load();
  }, [load]);

  const review = async () => {
    setBusy('Writing…');
    try {
      await api.coachReview();
      await load();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : t('coach.couldNotWriteReview'), true);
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
      notify(e instanceof ApiError ? e.message : t('coach.couldNotAnswer'), true);
    } finally {
      setBusy(null);
    }
  };

  if (view === null) return <Card title={t('coach.coach')}><Empty>{t('coach.reading')}</Empty></Card>;
  const r = view.review?.review ?? null;
  const w = view.week;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('coach.coach')}</h1>
          <div className="page-sub">{t('coach.how_the_week_went_what')}</div>
        </div>
      </div>
      <CourseScope />

      <div className="grid">
        <Card
          title={t('coach.this_week')}
          action={
            <button className="btn sm" disabled={busy !== null} onClick={() => void review()}>
              {busy === 'Writing…' ? busy : r ? t('coach.write_a_new_review') : t('coach.write_the_review')}
            </button>
          }
        >
          {r === null ? (
            <Empty>{t('coach.no_review_yet_one_is')}</Empty>
          ) : (
            <>
              <h3 style={{ marginTop: 0 }}>{serverText(r.headline)}</h3>
              <p>{serverSentences(r.assessment)}</p>
              <ol>
                {r.priorities.map((p, i) => (
                  <li key={i} style={{ marginBottom: 6 }}>
                    <strong>{serverText(p.what)}</strong>
                    <div className="small muted">{serverText(p.why)}</div>
                  </li>
                ))}
              </ol>
              <div className="banner ok"><strong>{t('coach.today')}</strong> {serverText(r.today)}</div>
              {r.encouragement && <p className="small">{r.encouragement}</p>}
              <p className="small muted" style={{ marginBottom: 0 }}>
                {t('coach.written', { ago: ago(view.review!.at) })}
                {r.byRule ? t('coach.byRule') : t('coach.byModel', { model: view.review!.model ?? t('coach.aLocalModel') })}
              </p>
            </>
          )}
        </Card>

        <Card title={t('coach.the_week_in_numbers')}>
          <div className="list small">
            <div className="list-row">Daily missions finished <div className="spacer" /> <strong>{w.missionsDone}/{w.missionDays}</strong></div>
            <div className="list-row">{t('coach.practiceAnswers')} <div className="spacer" /> <strong>{w.answers} ({w.answersRight})</strong></div>
            <div className="list-row">{t('coach.lessonTaps')} <div className="spacer" /> <strong>{w.lessonTaps.gotIt} / {w.lessonTaps.partly} / {w.lessonTaps.not}</strong></div>
            <div className="list-row">{t('coach.reflex')} <div className="spacer" /> <strong>{w.reflexAnswers} ({w.reflexRight})</strong></div>
            <div className="list-row">Puzzles solved <div className="spacer" /> <strong>{w.puzzlesSolved}</strong></div>
          </div>
          {view.examsSoon.length > 0 && (
            <>
              <div className="small" style={{ fontWeight: 600, margin: '12px 0 6px' }}>{t('coach.exams_in_the_next_three')}</div>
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

      <Card title={t('coach.ask_your_coach')}>
        <div className="row" style={{ gap: 8 }}>
          <textarea
            className="input"
            rows={2}
            style={{ flex: 1 }}
            placeholder={t('coach.anything_what_to_do_tonight')}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
          />
          <button className="btn primary" disabled={busy !== null || question.trim().length < 3} onClick={() => void ask()}>
            {busy === 'Thinking…' ? busy : t('coach.ask')}
          </button>
        </div>
        {view.answers.map((a) => (
          <div key={a.id} className="list-row notice" style={{ marginTop: 10, display: 'block' }}>
            <div className="small muted">{a.question} · {ago(a.at)}</div>
            <p style={{ marginBottom: 0, whiteSpace: 'pre-wrap' }}><MathText text={a.answer} /></p>
          </div>
        ))}
        <p className="small muted" style={{ marginBottom: 0 }}>{t('coach.the_coach_runs_only_on')}</p>
      </Card>

      <Card title={t('coach.gaps_what_is_taught_and')}>
        {view.gaps.top.length === 0 ? (
          <Empty>{t('coach.no_gaps_among_what_has')}</Empty>
        ) : (
          <div className="list">{view.gaps.top.map((g) => <GapRow key={g.topicId} gap={g} withCourse onStudy={onStudy} />)}</div>
        )}
      </Card>

      {view.gaps.courses.filter((c) => c.taught > 0).map((c) => (
        <Card key={c.courseId} title={`${c.code ? `${c.code} · ` : ''}${c.title}`}>
          <p className="small muted" style={{ marginTop: 0 }}>
            {t('coach.measuredLine', { measured: c.measured, taught: c.taught, summary: c.summary })}
            {c.nextExam ? t('coach.nextExam', { title: c.nextExam.title, date: new Date(c.nextExam.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }), ready: c.nextExam.readiness !== null ? t('coach.readyTail', { pct: Math.round(c.nextExam.readiness * 100) }) : '' }) : ''}
          </p>
          <details>
            <summary className="small">{tp('coach.gaps', c.gaps.length)}</summary>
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
        <Pill tone={kind.tone}>{t(kind.label)}</Pill>
        <strong>{gap.title}</strong>
        <span className="small muted">
          {withCourse ? `${gap.courseTitle} · ` : ''}{gap.weekNo !== null ? t('common.weekN', { n: gap.weekNo }) : ''}
          {gap.mastery !== null ? ` · mastery ${Math.round(gap.mastery * 100)}%` : ''}
        </span>
      </div>
      <ul className="small muted" style={{ margin: '4px 0 6px 18px', padding: 0 }}>
        {gap.evidence.map((e, i) => <li key={i}>{serverText(e)}</li>)}
      </ul>
      <div className="row wrap" style={{ gap: 6 }}>
        {gap.actions.map((a, i) =>
          a.kind === 'lesson' && a.url ? (
            <a key={i} className="btn sm ghost" href={a.url} target="_blank" rel="noreferrer noopener">{serverText(a.label)}</a>
          ) : (
            <button
              key={i}
              className={`btn sm${a.kind === 'test' ? ' primary' : ' ghost'}`}
              onClick={() => onStudy(gap.nodeId, null, gap.title, a.kind === 'test' ? 'test' : 'read')}
            >
              {serverText(a.label)}
            </button>
          ),
        )}
      </div>
    </div>
  );
}
