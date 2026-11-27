import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type Assessment, type BookExerciseView, type Course, type InstructorView, type PredictionView } from '../api.ts';
import { Card, Empty, Pill, Bar } from '../ui.tsx';
import { ExamRoom } from './ExamRoom.tsx';
import { PastQuestions } from './PastQuestions.tsx';
import { SourcesCard, BookPracticeCard, PracticeRoom } from './Sources.tsx';
import { MathText } from '../math.tsx';

/**
 * The next paper, guessed — and sat under its own clock.
 *
 * Written from what the lecturer has asked before (past papers and practice sessions), what was on
 * the board in the weeks the paper will cover, and what is already known about how this lecturer
 * sets papers. Every question says how likely it is and what it was modelled on. "Sit it" opens
 * the same timed room the practice papers use, so the result is evidence like any other.
 */
export function PossibleExam({
  notify,
  refresh,
}: {
  notify: (t: string, danger?: boolean) => void;
  refresh: () => Promise<void>;
}) {
  const [courses, setCourses] = useState<Course[]>([]);
  const [courseId, setCourseId] = useState('');
  const [assessments, setAssessments] = useState<Assessment[]>([]);
  const [assessmentId, setAssessmentId] = useState('');
  const [predictions, setPredictions] = useState<PredictionView[]>([]);
  const [lecturers, setLecturers] = useState<InstructorView[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [sitting, setSitting] = useState<string | null>(null);
  const [mode, setMode] = useState<'simulation' | 'hardcore'>('simulation');
  const [practice, setPractice] = useState<BookExerciseView[] | null>(null);

  const fail = useCallback((e: unknown) => notify(e instanceof ApiError ? e.message : String(e), true), [notify]);

  useEffect(() => {
    void (async () => {
      try {
        const [c, a] = await Promise.all([api.courses(), api.assessments()]);
        setCourses(c);
        setAssessments(a);
        // Open on the course whose next dated paper comes first.
        const now = new Date().toISOString();
        const soonest = a.filter((x) => x.scheduledAt && x.scheduledAt > now).sort((x, y) => x.scheduledAt!.localeCompare(y.scheduledAt!))[0];
        setCourseId(soonest?.courseId ?? c[0]?.id ?? '');
      } catch (e) {
        fail(e);
      }
    })();
  }, [fail]);

  const load = useCallback(async () => {
    if (!courseId) return;
    try {
      const [p, l] = await Promise.all([api.predictions(courseId), api.instructors(courseId)]);
      setPredictions(p);
      setLecturers(l);
    } catch (e) {
      fail(e);
    }
  }, [courseId, fail]);

  useEffect(() => {
    setAssessmentId('');
    void load();
  }, [load]);

  const course = courses.find((c) => c.id === courseId) ?? null;
  const now = new Date().toISOString();
  const upcoming = assessments
    .filter((a) => a.courseId === courseId && (a.scheduledAt === null || a.scheduledAt > now))
    .sort((a, b) => (a.scheduledAt ?? '9999').localeCompare(b.scheduledAt ?? '9999'));

  const predict = async () => {
    setBusy('Reading your past and practice questions and your class notes, and writing the paper…');
    try {
      const made = await api.predict({ courseId, assessmentId: assessmentId || null });
      notify(made.basis === 'ai' ? 'Predicted paper ready.' : 'No AI model was available — assembled from your past and practice questions.');
      await load();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  };

  const sit = async (id: string) => {
    try {
      const session = await api.sitPrediction(id, mode);
      setSitting(session.id);
    } catch (e) {
      fail(e);
    }
  };

  if (practice) {
    return (
      <>
        <div className="page-head">
          <div>
            <h1>Possible exam — practice</h1>
            <div className="page-sub">The book's exam-like problems, one at a time. The ideas each needs come first.</div>
          </div>
        </div>
        <PracticeRoom
          courseId={courseId}
          exercises={practice}
          notify={notify}
          onClose={() => {
            setPractice(null);
            void refresh();
          }}
        />
      </>
    );
  }

  if (sitting) {
    return (
      <>
        <div className="page-head">
          <div>
            <h1>Possible exam</h1>
            <div className="page-sub">Under the clock of the real paper. Nothing on this screen helps you.</div>
          </div>
        </div>
        <div className="grid">
          <ExamRoom
            sessionId={sitting}
            onClose={() => {
              setSitting(null);
              void refresh();
            }}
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
          <h1>Possible exam</h1>
          <div className="page-sub">
            The next paper as this lecturer is likely to set it — from their past and practice
            questions and your notes — to sit under time pressure.
          </div>
        </div>
      </div>

      {busy && <div className="banner">{busy}</div>}

      <div className="grid cols-2">
        <div className="grid">
          <Card title="Predict the next paper">
            <div className="grid cols-2">
              <label className="field">
                Course
                <select value={courseId} onChange={(e) => setCourseId(e.target.value)}>
                  {courses.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.code ? `${c.code} · ` : ''}
                      {c.title}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                Paper
                <select value={assessmentId} onChange={(e) => setAssessmentId(e.target.value)}>
                  <option value="">the next one{upcoming[0] ? ` (${upcoming[0].title})` : ''}</option>
                  {upcoming.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.title}
                      {a.scheduledAt ? ` — ${a.scheduledAt.slice(0, 10)}` : ' — date unknown'}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <FreshTypes courseId={courseId} notify={notify} />
            <div className="row" style={{ marginTop: 10 }}>
              <span className="small muted">
                The more past and practice questions you add below, the closer the guess.
              </span>
              <div className="spacer" />
              <button className="btn primary" disabled={busy !== null || !courseId} onClick={() => void predict()}>
                Predict
              </button>
            </div>
          </Card>

          <BookPracticeCard courseId={courseId} assessmentId={assessmentId || null} notify={notify} onPractice={setPractice} />

          {predictions.length === 0 ? (
            <Card><Empty>No predicted paper for {course?.title ?? 'this course'} yet.</Empty></Card>
          ) : (
            predictions.map((p, i) => (
              <PredictionCard
                key={p.id}
                prediction={p}
                open={i === 0}
                mode={mode}
                setMode={setMode}
                onSit={() => void sit(p.id)}
                onRemove={async () => {
                  try {
                    await api.removePrediction(p.id);
                    await load();
                  } catch (e) {
                    fail(e);
                  }
                }}
              />
            ))
          )}
        </div>

        <div className="grid">
          <SourcesCard courseId={courseId} notify={notify} onChanged={() => void load()} />
          <Lecturers lecturers={lecturers} course={course} notify={notify} reload={load} />
          <PastQuestions courses={courses} notify={notify} />
        </div>
      </div>
    </>
  );
}

function PredictionCard({
  prediction,
  open,
  mode,
  setMode,
  onSit,
  onRemove,
}: {
  prediction: PredictionView;
  open: boolean;
  mode: 'simulation' | 'hardcore';
  setMode: (m: 'simulation' | 'hardcore') => void;
  onSit: () => void;
  onRemove: () => Promise<void>;
}) {
  const [showAnswers, setShowAnswers] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const total = prediction.questions.reduce((s, q) => s + q.estMinutes, 0);
  return (
    <Card title={`${prediction.assessment?.title ?? 'Next paper'} — predicted ${prediction.createdAt.slice(0, 10)}`}>
      <details open={open}>
        <summary className="small" style={{ cursor: 'pointer' }}>
          {prediction.questions.length} questions · {prediction.durationMin} min
          {prediction.basis === 'bank' ? ' · from your own questions (no AI)' : prediction.model ? ` · ${prediction.model}` : ''}
        </summary>
        {prediction.summary && <p className="small" style={{ whiteSpace: 'pre-wrap' }}>{prediction.summary}</p>}
        {prediction.scope.length > 0 && (
          <p className="small muted">
            Covers: {prediction.scope.map((t) => `W${t.weekNo ?? '?'} ${t.title.split(/[:.]/)[0]}`).join(' · ')}
          </p>
        )}
        <div className="list">
          {prediction.questions.map((q) => (
            <div key={q.id} className="past-q">
              <div className="row wrap" style={{ gap: 6 }}>
                <strong className="small">Q{q.ord}</strong>
                <span className="small muted">
                  {q.weekNo !== null ? `W${q.weekNo} · ` : ''}
                  {q.level} · ~{Math.round(q.estMinutes)} min
                </span>
                <div className="spacer" />
                <span className="small muted">likely</span>
                <span style={{ width: 80 }}><Bar value={q.likelihood} tone={q.likelihood >= 0.6 ? 'danger' : q.likelihood >= 0.4 ? 'warn' : 'ok'} /></span>
              </div>
              <div className="past-q-prompt"><MathText question text={q.prompt} /></div>
              {q.why && <div className="small muted">Why: {q.why}</div>}
              {q.basedOn.length > 0 && <div className="small muted">Modelled on: {q.basedOn.join(', ')}</div>}
              {showAnswers && q.answerKey && <div className="past-q-answer small"><MathText text={q.answerKey} /></div>}
            </div>
          ))}
        </div>
        {total > prediction.durationMin && (
          <p className="small" style={{ color: 'var(--warn)' }}>
            These questions add up to about {Math.round(total)} minutes against {prediction.durationMin} — the real paper will be just as tight.
          </p>
        )}
      </details>
      <div className="row wrap" style={{ gap: 8, marginTop: 10 }}>
        <select value={mode} onChange={(e) => setMode(e.target.value as 'simulation' | 'hardcore')}>
          <option value="simulation">timed</option>
          <option value="hardcore">timed, no going back</option>
        </select>
        <button className="btn primary" onClick={onSit}>Sit it now ({prediction.durationMin} min)</button>
        <button className="btn small ghost" onClick={() => setShowAnswers((v) => !v)}>
          {showAnswers ? 'Hide answers' : 'Show answers'}
        </button>
        <div className="spacer" />
        <button
          className={`btn small ${confirming ? 'danger' : 'ghost'}`}
          onClick={() => {
            if (!confirming) return setConfirming(true);
            void onRemove();
          }}
        >
          {confirming ? 'Remove — sure?' : 'Remove'}
        </button>
      </div>
    </Card>
  );
}

function Lecturers({
  lecturers,
  course,
  notify,
  reload,
}: {
  lecturers: InstructorView[];
  course: Course | null;
  notify: (t: string, danger?: boolean) => void;
  reload: () => Promise<void>;
}) {
  const [text, setText] = useState('');
  const [who, setWho] = useState('');
  const [kind, setKind] = useState('style');

  useEffect(() => {
    setWho((w) => w || lecturers.find((l) => l.courses.some((c) => c.role !== 'coordinator'))?.id || lecturers[0]?.id || '');
  }, [lecturers]);

  const add = async () => {
    if (!who || text.trim().length < 3) return;
    try {
      await api.addInsight({ instructorId: who, courseCode: course?.code ?? null, kind, text: text.trim() });
      setText('');
      await reload();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    }
  };

  return (
    <Card title="Lecturers">
      <p className="small muted" style={{ marginTop: 0 }}>
        What is known about how they set papers. Kept per lecturer, so it is used again in any course
        they teach later.
      </p>
      {lecturers.length === 0 ? (
        <Empty>No lecturer on record for this course — they are read from the timetable.</Empty>
      ) : (
        lecturers.map((l) => (
          <div key={l.id} style={{ marginBottom: 10 }}>
            <div className="row wrap" style={{ gap: 6 }}>
              <strong>{l.name}</strong>
              <span className="small muted">
                {l.courses.map((c) => `${c.code ?? c.title} (${c.role})`).join(', ')}
              </span>
            </div>
            {l.insights.length === 0 ? (
              <div className="small muted">Nothing noted yet.</div>
            ) : (
              <ul className="small prepare-list">
                {l.insights.map((i) => (
                  <li key={i.id}>
                    <Pill tone={i.origin === 'ai' ? undefined : 'ok'}>{i.origin === 'ai' ? 'inferred' : 'you'}</Pill> {i.text}
                    {i.courseCode && <span className="muted"> · {i.courseCode}</span>}{' '}
                    <button
                      className="btn sm ghost"
                      onClick={() =>
                        void api.removeInsight(i.id).then(reload).catch((e: unknown) => notify(e instanceof ApiError ? e.message : String(e), true))
                      }
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))
      )}
      {lecturers.length > 0 && (
        <div className="grid cols-2" style={{ marginTop: 8 }}>
          <label className="field">
            Lecturer
            <select value={who} onChange={(e) => setWho(e.target.value)}>
              {lecturers.map((l) => (
                <option key={l.id} value={l.id}>{l.name}</option>
              ))}
            </select>
          </label>
          <label className="field">
            About
            <select value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="style">how questions are asked</option>
              <option value="format">paper format</option>
              <option value="topics">favourite topics</option>
              <option value="difficulty">difficulty</option>
              <option value="timing">timing</option>
              <option value="other">other</option>
            </select>
          </label>
        </div>
      )}
      {lecturers.length > 0 && (
        <div className="row" style={{ marginTop: 6, gap: 8 }}>
          <input
            className="input"
            style={{ flex: 1 }}
            value={text}
            maxLength={600}
            placeholder="e.g. always one proof from the last week covered"
            onChange={(e) => setText(e.target.value)}
          />
          <button className="btn" onClick={() => void add()}>Add</button>
        </div>
      )}
    </Card>
  );
}

/**
 * "This lecturer changes the question types every year": last year's papers then count for their
 * topics, level and way of answering — not as a template for this year's questions.
 */
function FreshTypes({ courseId, notify }: { courseId: string; notify: (text: string, danger?: boolean) => void }) {
  const [fresh, setFresh] = useState<boolean | null>(null);
  useEffect(() => {
    if (!courseId) return;
    let live = true;
    api.examHabits(courseId).then((h) => live && setFresh(h.freshTypes)).catch(() => live && setFresh(null));
    return () => {
      live = false;
    };
  }, [courseId]);
  if (!courseId || fresh === null) return null;
  return (
    <label className="row small" style={{ gap: 8, marginTop: 10, alignItems: 'flex-start' }}>
      <input
        type="checkbox"
        checked={fresh}
        onChange={async (e) => {
          const next = e.target.checked;
          try {
            await api.setExamHabits(courseId, next);
            setFresh(next);
          } catch (err) {
            notify(err instanceof ApiError ? err.message : 'Could not save that.', true);
          }
        }}
      />
      <span>
        The lecturer changes the question types every year — use last year's papers for the topics, the level and how answers are
        written, not as a template for the questions.
      </span>
    </label>
  );
}
