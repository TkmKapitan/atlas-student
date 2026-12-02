import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type ConceptView } from '../api.ts';
import { Card, Pill } from '../ui.tsx';
import { MathText } from '../math.tsx';
import { t, tp, serverText } from '../i18n.ts';

/**
 * Before the question: the ideas it rests on.
 *
 * Each idea the questions name is shown with where the student stands. One already shown is let
 * through. One never shown is asked for — say what it means, in a line, or admit not knowing. One
 * not known is taught: the lecturer's definition from the board, the book's, the worked examples
 * from the student's own notes, a plain explanation and a quick check. Only then come the
 * questions.
 */
export function ConceptPrimer({
  courseId,
  questionIds,
  onReady,
  notify,
}: {
  courseId: string;
  questionIds: string[];
  onReady: () => void;
  notify: (t: string, danger?: boolean) => void;
}) {
  const [concepts, setConcepts] = useState<ConceptView[] | null>(null);
  const fail = useCallback((e: unknown) => notify(e instanceof ApiError ? e.message : String(e), true), [notify]);
  const key = questionIds.join(',');

  useEffect(() => {
    let live = true;
    void api
      .primer(courseId, questionIds)
      .then((p) => {
        if (!live) return;
        setConcepts(p.concepts);
        if (p.ready) onReady();
      })
      .catch((e: unknown) => {
        fail(e);
        onReady();
      });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [courseId, key]);

  if (concepts === null) return <Card><span className="small muted">{t('primer.checking_which_ideas_these_questions')}</span></Card>;
  const open = concepts.filter((c) => c.state !== 'known' && c.state !== 'taught');
  if (open.length === 0) return null;

  const update = (next: ConceptView) => {
    const all = concepts.map((c) => (c.key === next.key ? next : c));
    setConcepts(all);
    if (all.every((c) => c.state === 'known' || c.state === 'taught')) onReady();
  };

  return (
    <Card title={t('primer.before_the_question_the_ideas')}>
      <p className="small muted" style={{ marginTop: 0 }}>
        {concepts.length === 1 ? t('primer.this_question_rests_on_one') : t('primer.restsOnIdeas', { ideas: tp('primer.ideas', concepts.length) })}.{' '}
        {concepts.length - open.length > 0 && `${tp('primer.alreadyKnown', concepts.length - open.length)} `}
        {t('primer.sayWhatEachMeans')}
      </p>
      <div className="list">
        {concepts.map((c) => (
          <ConceptItem key={c.key} courseId={courseId} concept={c} onChange={update} fail={fail} />
        ))}
      </div>
      <div className="row" style={{ marginTop: 8 }}>
        <div className="spacer" />
        <button className="btn sm ghost" onClick={onReady}>{t('primer.skip_ask_me_the_question')}</button>
      </div>
    </Card>
  );
}

function ConceptItem({
  courseId,
  concept,
  onChange,
  fail,
}: {
  courseId: string;
  concept: ConceptView;
  onChange: (c: ConceptView) => void;
  fail: (e: unknown) => void;
}) {
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [compare, setCompare] = useState(false);
  const [lesson, setLesson] = useState<ConceptView | null>(null);
  const [showCheck, setShowCheck] = useState(false);

  const teach = async () => {
    setBusy(true);
    try {
      setLesson(await api.teachConcept(courseId, concept.key));
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (concept.state === 'unknown' && lesson === null) void teach();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [concept.state]);

  const check = async (text: string | null) => {
    setBusy(true);
    try {
      const r = await api.checkConcept(courseId, concept.key, text);
      setFeedback(r.feedback);
      if (r.correct === null) setCompare(true);
      onChange(r.concept);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const verdict = async (v: 'known' | 'taught' | 'unknown') => {
    try {
      const next = await api.conceptVerdict(courseId, concept.key, v);
      setCompare(false);
      onChange(next);
    } catch (e) {
      fail(e);
    }
  };

  const tone = concept.state === 'known' || concept.state === 'taught' ? 'ok' : concept.state === 'unknown' ? 'danger' : undefined;
  const label = t(({ known: 'primer.state.known', taught: 'primer.state.taught', unknown: 'primer.state.unknown', unchecked: 'primer.state.unchecked' } as const)[concept.state]);
  const shown = lesson ?? concept;

  return (
    <div className="concept">
      <div className="row wrap" style={{ gap: 6 }}>
        <strong>{concept.name}</strong>
        <Pill tone={tone}>{label}</Pill>
        {(concept.state === 'known' || concept.state === 'taught') && <span className="small muted">{serverText(concept.why)}</span>}
      </div>

      {concept.state === 'unchecked' && !compare && (
        <div style={{ marginTop: 6 }}>
          <textarea
            rows={2}
            value={answer}
            maxLength={2000}
            placeholder={t('primer.whatIsIt', { name: concept.name })}
            onChange={(e) => setAnswer(e.target.value)}
          />
          <div className="row" style={{ gap: 8, marginTop: 4 }}>
            <button className="btn sm primary" disabled={busy || answer.trim().length < 3} onClick={() => void check(answer)}>
              {t('primer.check_me')}
            </button>
            <button className="btn sm" disabled={busy} onClick={() => void check(null)}>
              {t('primer.i_don_t_know_it')}
            </button>
          </div>
        </div>
      )}

      {compare && (
        <div style={{ marginTop: 6 }}>
          <div className="small muted">{t('primer.no_marker_is_available_compare')}</div>
          <Definitions concept={concept} />
          <div className="row" style={{ gap: 8 }}>
            <button className="btn sm primary" onClick={() => void verdict('known')}>{t('primer.i_had_it')}</button>
            <button className="btn sm" onClick={() => void verdict('unknown')}>{t('primer.i_didn_t_teach_me')}</button>
          </div>
        </div>
      )}

      {feedback && concept.state !== 'known' && <div className="small" style={{ marginTop: 4 }}>{feedback}</div>}

      {concept.state === 'unknown' && (
        <div className="concept-lesson">
          <Definitions concept={shown} />
          {busy && !lesson && <div className="small muted">{t('primer.writing_the_lesson')}</div>}
          {shown.lesson?.plain && (
            <>
              <div className="small muted">{t('primer.in_plain_words')}</div>
              <p className="small" style={{ whiteSpace: 'pre-wrap', marginTop: 2 }}><MathText text={shown.lesson.plain} /></p>
            </>
          )}
          {shown.lesson?.example && (
            <>
              <div className="small muted">{t('primer.an_example')}</div>
              <p className="small" style={{ whiteSpace: 'pre-wrap', marginTop: 2 }}><MathText text={shown.lesson.example} /></p>
            </>
          )}
          {shown.examples.length > 0 && (
            <>
              <div className="small muted">{t('primer.from_your_class_notes')}</div>
              <ul className="small prepare-list">
                {shown.examples.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ul>
            </>
          )}
          {shown.lesson?.check && (
            <div className="concept-check">
              <div className="small"><strong>{t('primer.quick_check')}</strong> <MathText text={serverText(shown.lesson.check.prompt)} /></div>
              {showCheck ? (
                <>
                  <div className="small past-q-answer"><MathText text={shown.lesson.check.answer} /></div>
                  <div className="row" style={{ gap: 8, marginTop: 4 }}>
                    <button className="btn sm primary" onClick={() => void verdict('taught')}>{t('primer.i_got_it')}</button>
                    <button className="btn sm" onClick={() => { setShowCheck(false); void verdict('unknown'); }}>{t('primer.not_yet_read_again')}</button>
                  </div>
                </>
              ) : (
                <button className="btn sm" style={{ marginTop: 4 }} onClick={() => setShowCheck(true)}>
                  {t('primer.i_ve_answered_it_show')}
                </button>
              )}
            </div>
          )}
          {!shown.lesson?.check && !busy && (
            <button className="btn sm primary" style={{ marginTop: 4 }} onClick={() => void verdict('taught')}>
              {t('primer.i_ve_read_it_i')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function Definitions({ concept }: { concept: ConceptView }) {
  if (concept.definitions.length === 0) {
    return <div className="small muted">{t('primer.neither_your_notes_nor_your')}</div>;
  }
  return (
    <div className="list" style={{ margin: '6px 0' }}>
      {concept.definitions.map((d, i) => (
        <div key={i} className="concept-def">
          <div className="small muted">
            {d.origin === 'notes' ? t('primer.your_lecturer_s_definition_from') : `${d.label ? serverText(d.label) : t('primer.definition')} — ${d.filename ?? t('primer.theBook')}${d.page ? t('primer.pageSuffix', { n: d.page }) : ''}`}
          </div>
          <div className="small" style={{ whiteSpace: 'pre-wrap' }}><MathText text={d.text} /></div>
        </div>
      ))}
    </div>
  );
}
