import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type Course, type PastQuestionView, type Topic } from '../api.ts';
import { Card, Empty, Pill } from '../ui.tsx';
import { MathText } from '../math.tsx';
import { t, type Key } from '../i18n.ts';

const SOURCE_LABEL: Record<'exam' | 'practice' | 'homework' | 'example', Key> = {
  exam: 'past.kind.exam',
  practice: 'past.kind.practice',
  homework: 'past.kind.homework',
  example: 'past.kind.example',
};

/**
 * The questions that were really set, course by course.
 *
 * Typed in after a quiz, or kept from a friend's photo of last year's paper. Practice papers ask
 * these before anything written here, and the exam room marks them, because the lecturer who set
 * one is the lecturer setting the next. The topic can be left to ATLAS: it reads the question and
 * files it under the week it is about, and says which, so a wrong guess is one click to move.
 */
export function PastQuestions({
  courses,
  notify,
}: {
  courses: Course[];
  notify: (t: string, danger?: boolean) => void;
}) {
  const [courseId, setCourseId] = useState('');
  const [topics, setTopics] = useState<Topic[]>([]);
  const [items, setItems] = useState<PastQuestionView[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [label, setLabel] = useState('Quiz 1');
  const [sourceKind, setSourceKind] = useState<'exam' | 'practice' | 'homework' | 'example'>('exam');
  const [year, setYear] = useState<number | ''>(new Date().getFullYear());
  const [scope, setScope] = useState('');
  const [prompt, setPrompt] = useState('');
  const [answer, setAnswer] = useState('');
  const [nodeId, setNodeId] = useState('');

  const fail = useCallback(
    (e: unknown) => notify(e instanceof ApiError ? e.message : String(e), true),
    [notify],
  );

  // Open on a course that has past questions, rather than on whichever course sorts first.
  useEffect(() => {
    if (courseId !== '' || courses.length === 0) return;
    void api
      .pastQuestions()
      .then((all) => setCourseId(all[0]?.courseId ?? courses[0]!.id))
      .catch(() => setCourseId(courses[0]!.id));
  }, [courseId, courses]);

  const load = useCallback(async () => {
    if (!courseId) return;
    try {
      const [list, t] = await Promise.all([api.pastQuestions(courseId), api.topics(courseId)]);
      setItems(list);
      setTopics(t.filter((x) => x.nodeId !== null));
    } catch (e) {
      fail(e);
    }
  }, [courseId, fail]);

  useEffect(() => {
    void load();
  }, [load]);

  const add = async () => {
    if (!courseId || prompt.trim().length < 3 || !label.trim()) {
      notify(t('pastq.a_past_question_needs_a'), true);
      return;
    }
    setBusy(true);
    try {
      const saved = await api.addPastQuestion({
        courseId,
        nodeId: nodeId === '' ? null : nodeId,
        prompt: prompt.trim(),
        answerKey: answer.trim() === '' ? null : answer.trim(),
        assessmentLabel: label.trim(),
        assessmentKind: /quiz/i.test(label) ? 'quiz' : /mid|vize/i.test(label) ? 'midterm' : /final/i.test(label) ? 'final' : null,
        sourceKind,
        askedYear: year === '' ? null : Number(year),
        scope: scope.trim() === '' ? null : scope.trim(),
      });
      setPrompt('');
      setAnswer('');
      setNodeId('');
      notify(saved.filing);
      await load();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const move = async (id: string, to: string) => {
    try {
      await api.movePastQuestion(id, to);
      await load();
    } catch (e) {
      fail(e);
    }
  };

  const remove = async (id: string) => {
    if (confirming !== id) {
      setConfirming(id);
      return;
    }
    try {
      await api.removePastQuestion(id);
      setConfirming(null);
      await load();
    } catch (e) {
      fail(e);
    }
  };

  return (
    <Card title={t('pastq.past_and_practice_questions')}>
      <p className="small muted" style={{ marginTop: 0 }}>
        {t('pastq.questions_that_were_really_asked')}
      </p>

      <label className="field">
        {t('pastq.course')}
        <select value={courseId} onChange={(e) => setCourseId(e.target.value)}>
          {courses.map((c) => (
            <option key={c.id} value={c.id}>
              {c.code ? `${c.code} · ` : ''}
              {c.title}
            </option>
          ))}
        </select>
      </label>

      {items.length === 0 ? (
        <Empty>{t('pastq.none_for_this_course_yet')}</Empty>
      ) : (
        <div className="list" style={{ marginTop: 10 }}>
          {items.map((q) => (
            <div key={q.id} className="past-q">
              <div className="row wrap" style={{ gap: 6 }}>
                <Pill tone={q.sourceKind === 'exam' ? 'warn' : undefined}>
                  {q.sourceKind === 'exam' ? '' : `${t(SOURCE_LABEL[q.sourceKind])} · `}
                  {q.assessmentLabel}
                  {q.askedYear ? ` ${q.askedYear}` : ''}
                </Pill>
                {q.scope && <span className="small muted">{q.scope}</span>}
                <div className="spacer" />
                <span className="small muted">
                  {q.attempts === 0 ? t('pastq.not_tried_yet') : `tried ${q.attempts}×`}
                </span>
              </div>
              <div className="past-q-prompt"><MathText question text={q.prompt} /></div>
              <div className="row wrap small" style={{ gap: 6 }}>
                <select
                  value={q.nodeId ?? ''}
                  onChange={(e) => {
                    if (e.target.value !== '') void move(q.id, e.target.value);
                  }}
                  title={t('pastq.the_week_this_question_belongs')}
                >
                  {q.nodeId === null && <option value="">{t('pastq.no_topic_pick_one')}</option>}
                  {topics.map((t) => (
                    <option key={t.id} value={t.nodeId ?? ''}>
                      {t.weekNo !== null ? `W${t.weekNo} · ` : ''}
                      {t.title}
                    </option>
                  ))}
                </select>
                {q.answerKey && (
                  <button className="btn sm ghost" onClick={() => setOpen(open === q.id ? null : q.id)}>
                    {open === q.id ? t('pastq.hide_answer') : t('pastq.show_answer')}
                  </button>
                )}
                <div className="spacer" />
                <button className={`btn sm ${confirming === q.id ? 'danger' : 'ghost'}`} onClick={() => void remove(q.id)}>
                  {confirming === q.id ? t('pastq.remove_sure') : t('pastq.remove')}
                </button>
              </div>
              {open === q.id && q.answerKey && <div className="past-q-answer small"><MathText text={q.answerKey} /></div>}
            </div>
          ))}
        </div>
      )}

      <details style={{ marginTop: 14 }}>
        <summary className="small" style={{ cursor: 'pointer' }}>
          {t('pastq.add_a_question_you_were')}
        </summary>
        <div className="grid cols-2" style={{ marginTop: 10 }}>
          <label className="field">
            {t('pastq.kind')}
            <select
              value={sourceKind}
              onChange={(e) => {
                const next = e.target.value as typeof sourceKind;
                setSourceKind(next);
                if (next === 'practice' && /^quiz/i.test(label)) setLabel(t('past.practiceWeek1'));
              }}
            >
              <option value="exam">{t('pastq.asked_in_a_quiz_or')}</option>
              <option value="practice">{t('pastq.practice_session_uygulama')}</option>
              <option value="homework">{t('pastq.homework')}</option>
              <option value="example">{t('pastq.worked_example_from_class')}</option>
            </select>
          </label>
          <label className="field">
            {t('pastq.where')}
            <input value={label} maxLength={120} onChange={(e) => setLabel(e.target.value)} placeholder={t('pastq.quiz_1_midterm')} />
          </label>
          <label className="field">
            {t('pastq.year')}
            <input
              type="number"
              min={1950}
              max={2100}
              value={year}
              onChange={(e) => setYear(e.target.value === '' ? '' : Number(e.target.value))}
            />
          </label>
          <label className="field">
            {t('pastq.what_it_covered')}
            <input value={scope} maxLength={300} onChange={(e) => setScope(e.target.value)} placeholder={t('pastq.topics_up_to_week_4')} />
          </label>
          <label className="field">
            {t('pastq.topic')}
            <select value={nodeId} onChange={(e) => setNodeId(e.target.value)}>
              <option value="">{t('pastq.let_atlas_decide_from_the')}</option>
              {topics.map((t) => (
                <option key={t.id} value={t.nodeId ?? ''}>
                  {t.weekNo !== null ? `W${t.weekNo} · ` : ''}
                  {t.title}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="field" style={{ marginTop: 8 }}>
          {t('pastq.the_question')}
          <textarea rows={3} value={prompt} maxLength={8000} onChange={(e) => setPrompt(e.target.value)} />
        </label>
        <label className="field" style={{ marginTop: 8 }}>
          {t('pastq.the_answer_if_you_know')}
          <textarea rows={3} value={answer} maxLength={8000} onChange={(e) => setAnswer(e.target.value)} />
        </label>
        <div className="row" style={{ marginTop: 10 }}>
          <div className="spacer" />
          <button className="btn primary" disabled={busy} onClick={() => void add()}>
            {t('pastq.add')}
          </button>
        </div>
      </details>
    </Card>
  );
}
