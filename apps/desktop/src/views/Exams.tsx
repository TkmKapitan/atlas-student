import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type Assessment, type Course, type Readiness, type ExamSummary } from '../api.ts';
import { Card, Bar, Pill, Empty, pct, toneForRisk } from '../ui.tsx';
import { ExamRoom } from './ExamRoom.tsx';
import { PastQuestions } from './PastQuestions.tsx';
import { GradesCard } from './Grades.tsx';
import { ExamCalm } from './Courage.tsx';
import { t, serverSentences } from '../i18n.ts';

/** An instant as the value a datetime-local input shows: the student's own clock, to the minute. */
function localInput(iso: string): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

const KINDS = ['midterm', 'final', 'quiz', 'assignment', 'project', 'lab', 'makeup', 'presentation'] as const;

export function Exams({
  notify, refresh,
}: { notify: (t: string, danger?: boolean) => void; refresh: () => Promise<void> }) {
  const [courses, setCourses] = useState<Course[]>([]);
  const [assessments, setAssessments] = useState<Assessment[]>([]);
  const [readiness, setReadiness] = useState<Readiness | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [papers, setPapers] = useState<ExamSummary[]>([]);
  const [sitting, setSitting] = useState<string | null>(null);
  const [mode, setMode] = useState('simulation');
  const [questionCount, setQuestionCount] = useState(10);
  const [durationMin, setDurationMin] = useState(90);

  const [courseId, setCourseId] = useState('');
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState<string>('midterm');
  const [weight, setWeight] = useState<number | ''>('');
  const [date, setDate] = useState('');

  const fail = (e: unknown) => notify(e instanceof ApiError ? e.message : String(e), true);

  const load = useCallback(async () => {
    try {
      const [c, a, p] = await Promise.all([api.courses(), api.assessments(), api.exams()]);
      setCourses(c);
      setAssessments(a);
      setPapers(p);
      setCourseId((id) => id || (c[0]?.id ?? ''));
      // The next one still to come, not a quiz that finished this afternoon.
      const now = new Date().toISOString();
      setSelected((id) => id ?? a.find((x) => x.scheduledAt !== null && x.scheduledAt > now)?.id ?? a[0]?.id ?? null);
    } catch (e) { fail(e); }
  }, []);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!selected) { setReadiness(null); return; }
    void (async () => {
      try { setReadiness(await api.readiness(selected)); } catch { setReadiness(null); }
    })();
  }, [selected, assessments]);

  const add = async () => {
    if (!courseId || !title.trim()) return notify(t('exams.pick_a_course_and_give'), true);
    setBusy(true);
    try {
      await api.addAssessment(courseId, {
        title: title.trim(),
        kind,
        weightPct: weight === '' ? null : Number(weight),
        // Left null on purpose when unknown — §34: a course is fully usable with no exam date.
        scheduledAt: date ? new Date(`${date}T09:00:00`).toISOString() : null,
        durationMin: null,
      });
      setTitle(''); setWeight(''); setDate('');
      await load();
      await refresh();
      notify(t('exams.assessment_added'));
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  const setDateFor = async (id: string, value: string) => {
    setBusy(true);
    try {
      // A bare date means nine in the morning; a date with a time keeps the time (a quiz at 16:30).
      const at = value === '' ? null : value.includes('T') ? new Date(value) : new Date(`${value}T09:00:00`);
      await api.setAssessmentDate(id, at ? at.toISOString() : null);
      await load();
      await refresh();
      // Every interval, tier and priority downstream was computed against the old date.
      notify(t('exams.date_updated_priorities_and_review'));
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  const [removing, setRemoving] = useState<string | null>(null);
  const removeAssessment = async (id: string, name: string) => {
    if (removing !== id) {
      setRemoving(id);
      return;
    }
    setRemoving(null);
    setBusy(true);
    try {
      await api.deleteAssessment(id);
      await load();
      await refresh();
      notify(`${name} removed.`);
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  const courseName = (id: string) => courses.find((c) => c.id === id)?.title ?? t('exams.unknownCourse');

  const sit = async () => {
    if (!courseId) return notify(t('exams.pick_a_course_first'), true);
    setBusy(true);
    try {
      const started = await api.startExam({
        courseId,
        assessmentId: selected,
        mode,
        questionCount,
        durationMin,
      });
      setSitting(started.id);
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  const resume = (id: string) => setSitting(id);

  if (sitting) {
    return (
      <>
        <div className="page-head">
          <div>
            <h1>{t('exams.exam')}</h1>
            <div className="page-sub">
              {t('exams.nothing_on_this_screen_helps')}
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

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('exams.exams')}</h1>
          <div className="page-sub">{t('exams.dates_are_optional_add_them')}</div>
        </div>
      </div>

      <ExamCalm soon={assessments.some((a) => a.scheduledAt !== null && Date.parse(a.scheduledAt) > Date.now() && Date.parse(a.scheduledAt) - Date.now() < 7 * 86_400_000)} />

      <div className="grid cols-2">
        <div className="grid">
          <GradesCard notify={notify} stamp={assessments.map((a) => `${a.id}:${a.weightPct ?? ''}`).join('|')} />

          <Card title={t('exams.assessments')}>
            {assessments.length === 0 ? <Empty>{t('exams.nothing_recorded_yet')}</Empty> : (
              <div className="list">
                {assessments.map((a) => (
                  <div key={a.id} className="list-row" style={{
                    borderColor: a.id === selected ? 'var(--accent-dim)' : undefined,
                  }}>
                    <button className="btn ghost sm" style={{ border: 0, padding: 0, textAlign: 'left' }}
                            onClick={() => setSelected(a.id)}>
                      <strong>{a.title}</strong>
                      <div className="small muted">{courseName(a.courseId)}{a.weightPct !== null ? ` · ${a.weightPct}%` : ''}</div>
                    </button>
                    <div className="spacer" />
                    {a.scheduledAt && !a.isDateConfirmed && (
                      <button className="btn sm" disabled={busy} title={t('exams.read_from_a_document_or')}
                              onClick={() => void setDateFor(a.id, localInput(a.scheduledAt!))}>
                        {t('exams.confirm_date')}
                      </button>
                    )}
                    <button className="btn sm ghost" disabled={busy} title={t('exams.remove_this_assessment')}
                            onClick={() => void removeAssessment(a.id, a.title)}>
                      {removing === a.id ? t('exams.sure') : '×'}
                    </button>
                    <input type="datetime-local" style={{ width: 190, maxWidth: '100%' }}
                           value={a.scheduledAt ? localInput(a.scheduledAt) : ''}
                           disabled={busy}
                           onChange={(e) => void setDateFor(a.id, e.target.value)} />
                  </div>
                ))}
              </div>
            )}
          </Card>

          <Card title={t('exams.add_an_assessment')}>
            <div className="grid cols-2">
              <label className="field">
                {t('exams.course')}
                <select value={courseId} onChange={(e) => setCourseId(e.target.value)}>
                  {courses.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
                </select>
              </label>
              <label className="field">
                {t('exams.type')}
                <select value={kind} onChange={(e) => setKind(e.target.value)}>
                  {KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
                </select>
              </label>
              <label className="field">
                {t('exams.title')}
                <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder={t('exams.midterm')} />
              </label>
              <label className="field">
                {t('exams.weight')}
                <input type="number" min={0} max={100} value={weight}
                       onChange={(e) => setWeight(e.target.value === '' ? '' : Number(e.target.value))} />
              </label>
              <label className="field">
                {t('exams.date')} <span style={{ color: 'var(--dim)' }}>{t('exams.leave_blank_if_unknown')}</span>
                <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
              </label>
            </div>
            <div className="row" style={{ marginTop: 12 }}>
              <div className="spacer" />
              <button className="btn primary" onClick={() => void add()} disabled={busy}>{t('exams.add')}</button>
            </div>
          </Card>
        </div>

        <div className="grid">
          <Card title={t('exams.sit_a_paper')}>
            <p className="small muted" style={{ marginTop: 0 }}>
              {t('exams.a_simulation_is_built_from')}
            </p>
            <div className="grid cols-2">
              <label className="field">
                {t('exams.course')}
                <select value={courseId} onChange={(e) => setCourseId(e.target.value)}>
                  {courses.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
                </select>
              </label>
              <label className="field">
                {t('exams.mode')}
                <select value={mode} onChange={(e) => setMode(e.target.value)}>
                  <option value="practice">{t('exams.practice_untimed_aimed_at_what')}</option>
                  <option value="simulation">{t('exams.simulation_timed_mirrors_the_real')}</option>
                  <option value="hardcore">{t('exams.hardcore_timed_harder_no_going')}</option>
                </select>
              </label>
              <label className="field">
                {t('exams.questions')}
                <input type="number" min={1} max={60} value={questionCount}
                       onChange={(e) => setQuestionCount(Number(e.target.value))} />
              </label>
              <label className="field">
                {t('exams.minutes')}
                <input type="number" min={5} max={300} value={durationMin}
                       onChange={(e) => setDurationMin(Number(e.target.value))} />
              </label>
            </div>
            <div className="row" style={{ marginTop: 12 }}>
              <span className="small muted">
                {selected ? t('exams.scoped_to_the_selected_assessment') : t('exams.covers_the_whole_course')}
              </span>
              <div className="spacer" />
              <button className="btn primary" disabled={busy} onClick={() => void sit()}>{t('exams.start')}</button>
            </div>
          </Card>

          <PastQuestions courses={courses} notify={notify} />

          <Card title={t('exams.papers_sat')}>
            {papers.length === 0 ? <Empty>{t('exams.none_yet')}</Empty> : (
              <div className="list">
                {papers.slice(0, 8).map((paper) => (
                  <div key={paper.id} className="list-row">
                    <div style={{ minWidth: 0 }}>
                      <div>{paper.mode} · {courseName(paper.courseId)}</div>
                      <div className="small" style={{ color: 'var(--dim)' }}>
                        {t('exams.questions_2', { slice: paper.startedAt.slice(0, 10), questionCount: paper.questionCount })}</div>
                    </div>
                    <div className="spacer" />
                    {paper.pct !== null && <span className="mono small">{pct(paper.pct)}</span>}
                    <Pill tone={paper.state === 'submitted' ? 'ok' : paper.state === 'in_progress' ? 'warn' : undefined}>
                      {paper.state.replace('_', ' ')}
                    </Pill>
                    <button className="btn sm" onClick={() => resume(paper.id)}>
                      {paper.state === 'in_progress' ? t('exams.resume') : t('exams.review')}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </Card>

          <Card title={t('exams.readiness')}>
          {!readiness ? <Empty>{t('exams.select_an_assessment')}</Empty> : (
            <>
              <div className="row" style={{ marginBottom: 4 }}>
                <div>
                  <div className="stat">{pct(readiness.overall)}</div>
                  <div className="stat-sub">{readiness.assessmentTitle}</div>
                </div>
                <div className="spacer" />
                <Pill tone={toneForRisk(readiness.risk)}>{t('exams.risk', { risk: readiness.risk })}</Pill>
                {readiness.daysRemaining !== null && <Pill>{readiness.daysRemaining}d</Pill>}
              </div>

              <div className="dims" style={{ marginTop: 16 }}>
                {([
                  [t('exams.dim.conceptual'), readiness.conceptual],
                  [t('exams.dim.recall'), readiness.recall],
                  [t('exams.dim.application'), readiness.application],
                  [t('exams.dim.hard'), readiness.hardProblems],
                  [t('exams.dim.transfer'), readiness.transfer],
                  [t('exams.dim.retention'), readiness.retention],
                ] as const).map(([label, value]) => (
                  <div className="dim-row" key={label}>
                    <span className="muted small">{label}</span>
                    <Bar value={value} tone={value >= 0.75 ? 'ok' : value >= 0.5 ? 'warn' : 'danger'} />
                    <span className="mono small" style={{ textAlign: 'right' }}>{pct(value)}</span>
                  </div>
                ))}
              </div>

              <div className="dim-row" style={{ marginTop: 14 }}>
                <span className="muted small">{t('exams.syllabus_covered')}</span>
                <Bar value={readiness.coverage} tone={readiness.coverage >= 0.8 ? 'ok' : 'danger'} />
                <span className="mono small" style={{ textAlign: 'right' }}>{pct(readiness.coverage)}</span>
              </div>

              <p className="small muted" style={{ marginTop: 14 }}>{serverSentences(readiness.summary)}</p>

              {readiness.weakest.length > 0 && (
                <>
                  <h3 style={{ marginTop: 18 }}>{t('exams.weakest_topics')}</h3>
                  <div className="list">
                    {readiness.weakest.map((w) => (
                      <div key={w.nodeId} className="list-row">
                        <span>{w.label}</span>
                        <div className="spacer" />
                        <span className="mono small">{pct(w.score)}</span>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </>
          )}
          </Card>
        </div>
      </div>
    </>
  );
}
