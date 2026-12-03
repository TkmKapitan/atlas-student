import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type Assessment, type BookExerciseView, type Course, type InstructorView, type PredictionView } from '../api.ts';
import { Card, Empty, Pill, Bar } from '../ui.tsx';
import { ExamRoom } from './ExamRoom.tsx';
import { PastQuestions } from './PastQuestions.tsx';
import { SourcesCard, BookPracticeCard, PracticeRoom } from './Sources.tsx';
import { MathText } from '../math.tsx';
import { t, type Key } from '../i18n.ts';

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
    setBusy(t('possible.writingPaper'));
    try {
      const made = await api.predict({ courseId, assessmentId: assessmentId || null });
      notify(made.basis === 'ai' ? t('possible.paperReady') : t('possible.noAiAssembled'));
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
            <h1>{t('possible.possible_exam_practice')}</h1>
            <div className="page-sub">{t('possible.the_book_s_exam_like')}</div>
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
            <h1>{t('possible.possible_exam')}</h1>
            <div className="page-sub">{t('possible.under_the_clock_of_the')}</div>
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
          <h1>{t('possible.possible_exam')}</h1>
          <div className="page-sub">
            {t('possible.the_next_paper_as_this')}
          </div>
        </div>
      </div>

      {busy && <div className="banner">{busy}</div>}

      <div className="grid cols-2">
        <div className="grid">
          <Card title={t('possible.predict_the_next_paper')}>
            <div className="grid cols-2">
              <label className="field">
                {t('possible.course')}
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
                {t('possible.paper')}
                <select value={assessmentId} onChange={(e) => setAssessmentId(e.target.value)}>
                  <option value="">{t('possible.theNextOne')}{upcoming[0] ? ` (${upcoming[0].title})` : ''}</option>
                  {upcoming.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.title}
                      {a.scheduledAt ? ` — ${a.scheduledAt.slice(0, 10)}` : t('possible.date_unknown')}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <FreshTypes courseId={courseId} notify={notify} />
            <div className="row" style={{ marginTop: 10 }}>
              <span className="small muted">
                {t('possible.the_more_past_and_practice')}
              </span>
              <div className="spacer" />
              <button className="btn primary" disabled={busy !== null || !courseId} onClick={() => void predict()}>
                {t('possible.predict')}
              </button>
            </div>
          </Card>

          <BookPracticeCard courseId={courseId} assessmentId={assessmentId || null} notify={notify} onPractice={setPractice} />

          {predictions.length === 0 ? (
            <Card><Empty>{t('possible.noPredicted', { course: course?.title ?? t('possible.this_course') })}</Empty></Card>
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
    <Card title={t('possible.cardTitle', { title: prediction.assessment?.title ?? t('possible.nextPaper'), date: prediction.createdAt.slice(0, 10) })}>
      <details open={open}>
        <summary className="small" style={{ cursor: 'pointer' }}>
          {t('possible.questions', { n: prediction.questions.length })} · {prediction.durationMin} min
          {prediction.basis === 'bank' ? t('possible.from_your_own_questions_no') : prediction.model ? ` · ${prediction.model}` : ''}
        </summary>
        {prediction.summary && <p className="small" style={{ whiteSpace: 'pre-wrap' }}>{prediction.summary}</p>}
        {prediction.scope.length > 0 && (
          <p className="small muted">
            {t('possible.covers', { topics: prediction.scope.map((s) => `W${s.weekNo ?? '?'} ${s.title.split(/[:.]/)[0]}`).join(' · ') })}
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
                <span className="small muted">{t('possible.likely')}</span>
                <span style={{ width: 80 }}><Bar value={q.likelihood} tone={q.likelihood >= 0.6 ? 'danger' : q.likelihood >= 0.4 ? 'warn' : 'ok'} /></span>
              </div>
              <div className="past-q-prompt"><MathText question text={q.prompt} /></div>
              {q.why && <div className="small muted">{t('possible.why', { why: q.why })}</div>}
              {q.basedOn.length > 0 && <div className="small muted">{t('possible.modelledOn', { sources: q.basedOn.join(', ') })}</div>}
              {showAnswers && q.answerKey && <div className="past-q-answer small"><MathText text={q.answerKey} /></div>}
            </div>
          ))}
        </div>
        {total > prediction.durationMin && (
          <p className="small" style={{ color: 'var(--warn)' }}>
            {t('possible.these_questions_add_up_to', { total: Math.round(total), durationMin: prediction.durationMin })}</p>
        )}
      </details>
      <div className="row wrap" style={{ gap: 8, marginTop: 10 }}>
        <select value={mode} onChange={(e) => setMode(e.target.value as 'simulation' | 'hardcore')}>
          <option value="simulation">{t('possible.timed')}</option>
          <option value="hardcore">{t('possible.timed_no_going_back')}</option>
        </select>
        <button className="btn primary" onClick={onSit}>{t('possible.sit_it_now_min', { durationMin: prediction.durationMin })}</button>
        <button className="btn small ghost" onClick={() => setShowAnswers((v) => !v)}>
          {showAnswers ? t('possible.hide_answers') : t('possible.show_answers')}
        </button>
        <div className="spacer" />
        <button
          className={`btn small ${confirming ? 'danger' : 'ghost'}`}
          onClick={() => {
            if (!confirming) return setConfirming(true);
            void onRemove();
          }}
        >
          {confirming ? t('possible.remove_sure') : t('possible.remove')}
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
  const [naming, setNaming] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState('');

  useEffect(() => {
    setWho((w) => w || lecturers.find((l) => l.courses.some((c) => c.role !== 'coordinator'))?.id || lecturers[0]?.id || '');
  }, [lecturers]);

  /*
   * Named by the course and what they do on it, never by name: this screen is about how a course is
   * examined, and it should read that way to anyone looking over a shoulder — the lecturer included.
   */
  const ROLE: Record<string, Key> = { lecturer: 'possible.role.lecturer', practice: 'possible.role.practice', coordinator: 'possible.role.coordinator' };
  const roleWord = (role: string): string => (ROLE[role] ? t(ROLE[role]!) : role);
  const labels = new Map<string, string>();
  for (const l of lecturers) {
    const own = l.courses.find((c) => c.courseId === course?.id) ?? l.courses[0];
    const base = own ? t('possible.whoLabel', { course: own.code ?? own.title, role: roleWord(own.role) }) : t('possible.role.lecturer');
    let label = l.nickname ?? base;
    for (let n = 2; [...labels.values()].includes(label); n++) label = `${base} (${n})`;
    labels.set(l.id, label);
  }

  const saveName = async (id: string, value: string | null) => {
    try {
      await api.nameLecturer(id, value);
      setNaming(null);
      await reload();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    }
  };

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
    <Card title={t('possible.lecturers')}>
      <p className="small muted" style={{ marginTop: 0 }}>
        {t('possible.what_is_known_about_how')}
      </p>
      {lecturers.length > 0 && <p className="small muted">{t('possible.nameHint')}</p>}
      {lecturers.length === 0 ? (
        <Empty>{t('possible.no_lecturer_on_record_for')}</Empty>
      ) : (
        lecturers.map((l) => (
          <div key={l.id} style={{ marginBottom: 10 }}>
            <div className="row wrap" style={{ gap: 6 }}>
              {naming === l.id ? (
                <>
                  <input
                    className="input"
                    style={{ minWidth: 180 }}
                    value={nameDraft}
                    maxLength={60}
                    autoFocus
                    placeholder={t('possible.namePlaceholder')}
                    onChange={(e) => setNameDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void saveName(l.id, nameDraft.trim() || null);
                      if (e.key === 'Escape') setNaming(null);
                    }}
                  />
                  <button className="btn sm primary" onClick={() => void saveName(l.id, nameDraft.trim() || null)}>{t('possible.nameSave')}</button>
                  {l.nickname && <button className="btn sm ghost" onClick={() => void saveName(l.id, null)}>{t('possible.nameClear')}</button>}
                  <button className="btn sm ghost" onClick={() => setNaming(null)}>{t('possible.nameCancel')}</button>
                </>
              ) : (
                <>
                  <strong>{labels.get(l.id)}</strong>
                  <button
                    className="btn sm ghost"
                    title={t('possible.nameTitle')}
                    aria-label={t('possible.nameTitle')}
                    onClick={() => {
                      setNaming(l.id);
                      setNameDraft(l.nickname ?? '');
                    }}
                  >
                    ✎
                  </button>
                </>
              )}
              {(l.courses.length > 1 || l.nickname) && (
                <span className="small muted">
                  {l.courses.map((c) => `${c.code ?? c.title} · ${roleWord(c.role)}`).join(', ')}
                </span>
              )}
            </div>
            {l.insights.length === 0 ? (
              <div className="small muted">{t('possible.nothing_noted_yet')}</div>
            ) : (
              <ul className="small prepare-list">
                {l.insights.map((i) => (
                  <li key={i.id}>
                    <Pill tone={i.origin === 'ai' ? undefined : 'ok'}>{i.origin === 'ai' ? t('possible.origin.ai') : t('possible.origin.you')}</Pill> {i.text}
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
            {t('possible.lecturer')}
            <select value={who} onChange={(e) => setWho(e.target.value)}>
              {lecturers.map((l) => (
                <option key={l.id} value={l.id}>{labels.get(l.id)}</option>
              ))}
            </select>
          </label>
          <label className="field">
            {t('possible.about')}
            <select value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="style">{t('possible.how_questions_are_asked')}</option>
              <option value="format">{t('possible.paper_format')}</option>
              <option value="topics">{t('possible.favourite_topics')}</option>
              <option value="difficulty">{t('possible.difficulty')}</option>
              <option value="timing">{t('possible.timing')}</option>
              <option value="other">{t('possible.other')}</option>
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
            placeholder={t('possible.e_g_always_one_proof')}
            onChange={(e) => setText(e.target.value)}
          />
          <button className="btn" onClick={() => void add()}>{t('possible.add')}</button>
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
            notify(err instanceof ApiError ? err.message : t('possible.couldNotSave'), true);
          }
        }}
      />
      <span>
        {t('possible.the_lecturer_changes_the_question')}
      </span>
    </label>
  );
}
