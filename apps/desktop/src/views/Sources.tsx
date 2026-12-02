import { useCallback, useEffect, useRef, useState } from 'react';
import {
  api,
  ApiError,
  type BookExerciseView,
  type BooksView,
  type DocumentRow,
  type IntelView,
  type PracticeMarkedView,
} from '../api.ts';
import { Card, Empty, Pill, Bar, pct } from '../ui.tsx';
import { ConceptPrimer } from './ConceptPrimer.tsx';
import { BookPage } from './Study.tsx';
import { MathText } from '../math.tsx';
import { t, serverText, type Key } from '../i18n.ts';

const KIND: Record<IntelView['kind'], Key> = {
  must_know: 'sources.kind.must_know',
  homework: 'sources.kind.homework',
  scope: 'sources.kind.scope',
  excludes: 'sources.kind.excludes',
  format: 'sources.kind.format',
  weight: 'sources.kind.weight',
  date: 'sources.kind.date',
  cancelled: 'sources.kind.cancelled',
  cleanup: 'sources.kind.cleanup',
};

/**
 * What the uploads say about the exams, and what ATLAS did with each line. Proposals — anything
 * that would remove or contradict — wait here for a yes; everything done can be taken back.
 */
export function SourcesCard({ courseId, notify, onChanged }: { courseId: string; notify: (t: string, danger?: boolean) => void; onChanged?: () => void }) {
  const [items, setItems] = useState<IntelView[]>([]);
  const [busy, setBusy] = useState(false);
  const fail = useCallback((e: unknown) => notify(e instanceof ApiError ? e.message : String(e), true), [notify]);

  const load = useCallback(async () => {
    if (!courseId) return;
    try {
      setItems(await api.intel(courseId));
    } catch (e) {
      fail(e);
    }
  }, [courseId, fail]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      await load();
      onChanged?.();
    } catch (e) {
      fail(e);
    }
  };

  const refresh = async () => {
    setBusy(true);
    try {
      const r = await api.refreshIntel();
      notify(r.line);
      await load();
      onChanged?.();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const live = items.filter((i) => i.state !== 'dismissed');
  const gone = items.filter((i) => i.state === 'dismissed');

  return (
    <Card
      title={t('sources.what_the_sources_say')}
      action={
        <button className="btn sm ghost" disabled={busy} onClick={() => void refresh()}>
          {busy ? t('sources.reading') : t('sources.read_my_uploads_again')}
        </button>
      }
    >
      <p className="small muted" style={{ marginTop: 0 }}>
        {t('sources.read_from_your_photos_and')}
      </p>
      {live.length === 0 ? (
        <Empty>{t('sources.nothing_about_the_exams_in')}</Empty>
      ) : (
        <div className="list">
          {live.map((i) => (
            <div key={i.id} className={`intel intel-${i.state}`}>
              <div className="row wrap" style={{ gap: 6 }}>
                <Pill tone={i.state === 'proposed' ? 'warn' : i.kind === 'must_know' ? 'danger' : 'ok'}>{t(KIND[i.kind])}</Pill>
                {i.assessment && <span className="small muted">{i.assessment.title}</span>}
                {i.topic && <span className="small muted">W{i.topic.weekNo ?? '?'} · {i.topic.title.split(/[:.]/)[0]}</span>}
                <div className="spacer" />
                {i.state === 'proposed' ? (
                  <>
                    <button className="btn sm primary" onClick={() => void act(() => api.confirmIntel(i.id))}>{t('sources.yes_do_it')}</button>
                    <button className="btn sm ghost" onClick={() => void act(() => api.dismissIntel(i.id))}>{t('sources.no')}</button>
                  </>
                ) : (
                  <button className="btn sm ghost" onClick={() => void act(() => api.dismissIntel(i.id))}>{t('sources.take_back')}</button>
                )}
              </div>
              <div className="small" style={{ whiteSpace: 'pre-wrap' }}>{i.text}</div>
              {i.quote && i.quote !== i.text && <div className="small muted intel-quote">“{i.quote}”</div>}
              <div className="small muted">
                {i.effect}
                {i.source?.filename ? ` · from ${i.source.filename}` : ''}
              </div>
            </div>
          ))}
        </div>
      )}
      {gone.length > 0 && (
        <details style={{ marginTop: 8 }}>
          <summary className="small muted" style={{ cursor: 'pointer' }}>{t('sources.taken_back', { gone: gone.length })}</summary>
          <ul className="small prepare-list">
            {gone.map((i) => (
              <li key={i.id}>
                <span className="muted">{t(KIND[i.kind])}:</span> {i.text}
              </li>
            ))}
          </ul>
        </details>
      )}
    </Card>
  );
}

/**
 * The course books' problems that look most like this lecturer's questions, for the scope of the
 * chosen paper — and which of the catalogue's recommended books ATLAS can read.
 */
export function BookPracticeCard({
  courseId,
  assessmentId,
  notify,
  onPractice,
}: {
  courseId: string;
  assessmentId: string | null;
  notify: (t: string, danger?: boolean) => void;
  onPractice: (exercises: BookExerciseView[]) => void;
}) {
  const [books, setBooks] = useState<BooksView | null>(null);
  const [all, setAll] = useState(false);
  const fail = useCallback((e: unknown) => notify(e instanceof ApiError ? e.message : String(e), true), [notify]);

  const load = useCallback(async () => {
    if (!courseId) return;
    try {
      setBooks(await api.books(courseId, assessmentId));
    } catch (e) {
      fail(e);
    }
  }, [courseId, assessmentId, fail]);

  useEffect(() => {
    void load();
  }, [load]);

  const harvest = async () => {
    try {
      const r = await api.harvestBooks(courseId);
      notify(r.note ? serverText(r.note) : t('sources.ranked', { n: r.kept }));
      await load();
    } catch (e) {
      fail(e);
    }
  };

  if (!books) return null;
  const { shelf, exercises, scope } = books;
  const shown = all ? exercises : exercises.slice(0, 6);

  return (
    <Card
      title={t('sources.from_the_book_in_the')}
      action={shelf.uploaded.length > 0 ? <button className="btn sm ghost" onClick={() => void harvest()}>{t('sources.rank_again')}</button> : undefined}
    >
      <p className="small muted" style={{ marginTop: 0 }}>
        {t('sources.the_exercises_your_books_set', { reason: scope.reason })}</p>

      {shelf.uploaded.length === 0 ? (
        <Empty>{t('sources.no_book_for_this_course')}</Empty>
      ) : exercises.length === 0 ? (
        <Empty>{t('sources.no_exercise_in_your_books')}</Empty>
      ) : (
        <>
          <div className="list">
            {shown.map((x) => (
              <div key={x.id} className="past-q">
                <div className="row wrap" style={{ gap: 6 }}>
                  <strong className="small">{x.label ? `Exercise ${x.label}` : t('sources.exercise')}</strong>
                  <span className="small muted">
                    {x.filename.replace(/\.pdf$/i, '')}
                    {x.page ? `, p. ${x.page}` : ''}
                    {x.topic ? ` · W${x.topic.weekNo ?? '?'}` : ''}
                  </span>
                  <div className="spacer" />
                  <span className="small muted">{t('sources.exam_like')}</span>
                  <span style={{ width: 70 }}><Bar value={x.likeness} tone={x.likeness >= 0.6 ? 'danger' : x.likeness >= 0.4 ? 'warn' : 'ok'} /></span>
                </div>
                <div className="past-q-prompt"><MathText question text={x.prompt} /></div>
                {x.why && <div className="small muted">{x.why}</div>}
                <div className="row wrap" style={{ gap: 4, marginTop: 4 }}>
                  {x.concepts.map((c) => (
                    <Pill key={c.key} tone={c.state === 'known' || c.state === 'taught' ? 'ok' : c.state === 'unknown' ? 'danger' : undefined}>
                      {c.name.split(' (')[0]}
                    </Pill>
                  ))}
                  <div className="spacer" />
                  <button className="btn sm" onClick={() => onPractice([x])}>{t('sources.practise_this')}</button>
                </div>
              </div>
            ))}
          </div>
          <div className="row" style={{ marginTop: 8, gap: 8 }}>
            {exercises.length > 6 && (
              <button className="btn sm ghost" onClick={() => setAll((v) => !v)}>
                {all ? t('sources.show_fewer') : t('sources.showAll', { n: exercises.length })}
              </button>
            )}
            <div className="spacer" />
            <button className="btn primary" onClick={() => onPractice(exercises.slice(0, 5))}>{t('sources.practise_the_top_5')}</button>
          </div>
        </>
      )}

      {shelf.recommended.length > 0 && (
        <details style={{ marginTop: 10 }}>
          <summary className="small muted" style={{ cursor: 'pointer' }}>
            {t('sources.the_catalogue_s_reading_list', { documentId: shelf.recommended.filter((r) => r.documentId).length, recommended: shelf.recommended.length })}</summary>
          <ul className="small prepare-list">
            {shelf.recommended.map((r) => (
              <li key={r.title}>
                <Pill tone={r.documentId ? 'ok' : undefined}>{r.documentId ? 'uploaded' : t('sources.not_uploaded')}</Pill> {r.title}
              </li>
            ))}
            {shelf.uploaded.filter((u) => !u.inCatalogue).map((u) => (
              <li key={u.documentId}>
                <Pill tone="ok">{t('sources.uploaded')}</Pill> {u.filename} <span className="muted">{t('sources.not_on_the_catalogue_s')}</span>
              </li>
            ))}
          </ul>
          <div className="small muted">{t('sources.upload_a_pdf_of_any')}</div>
        </details>
      )}
    </Card>
  );
}

/**
 * Untimed practice, one question at a time: the ideas first, then the question, then the marking.
 */
export function PracticeRoom({
  courseId,
  exercises,
  onClose,
  notify,
}: {
  courseId: string;
  exercises: BookExerciseView[];
  onClose: () => void;
  notify: (t: string, danger?: boolean) => void;
}) {
  const [index, setIndex] = useState(0);
  const [ready, setReady] = useState(false);
  const [answer, setAnswer] = useState('');
  const [marked, setMarked] = useState<PracticeMarkedView | null>(null);
  const [busy, setBusy] = useState(false);
  const [documents, setDocuments] = useState<DocumentRow[]>([]);
  const [scores, setScores] = useState<number[]>([]);
  const shownAt = useRef(Date.now());
  const fail = useCallback((e: unknown) => notify(e instanceof ApiError ? e.message : String(e), true), [notify]);

  useEffect(() => {
    void api.documents(courseId).then(setDocuments).catch(() => undefined);
  }, [courseId]);

  const exercise = exercises[index] ?? null;

  useEffect(() => {
    setReady(false);
    setAnswer('');
    setMarked(null);
  }, [index]);

  useEffect(() => {
    if (ready) shownAt.current = Date.now();
  }, [ready]);

  const mark = async () => {
    if (!exercise) return;
    setBusy(true);
    try {
      const r = await api.answerPractice(exercise.questionId, answer, Date.now() - shownAt.current);
      setMarked(r);
      if (r.score !== null) setScores((s) => [...s, r.score!]);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  if (!exercise) {
    const mean = scores.length > 0 ? scores.reduce((a, b) => a + b, 0) / scores.length : null;
    return (
      <Card title={t('sources.practice_finished')}>
        <p>
          {t('sources.markedOf', { done: scores.length, total: exercises.length })}{mean !== null ? t('sources.averageTail', { pct: pct(mean) }) : ''}{t('sources.eachCounts')}
        </p>
        <button className="btn primary" onClick={onClose}>{t('sources.back')}</button>
      </Card>
    );
  }

  return (
    <div className="grid">
      <div className="row">
        <span className="small muted">{t('sources.question_of', { index: index + 1, exercises: exercises.length })}</span>
        <div className="spacer" />
        <button className="btn sm ghost" onClick={onClose}>{t('sources.stop_practising')}</button>
      </div>

      {!ready && (
        <ConceptPrimer courseId={courseId} questionIds={[exercise.questionId]} onReady={() => setReady(true)} notify={notify} />
      )}

      {ready && (
        <Card title={`${exercise.label ? `Exercise ${exercise.label}` : 'Exercise'} — ${exercise.filename.replace(/\.pdf$/i, '')}${exercise.page ? `, p. ${exercise.page}` : ''}`}>
          {exercise.why && <div className="small muted" style={{ marginBottom: 6 }}>{exercise.why}</div>}
          <p style={{ whiteSpace: 'pre-wrap', marginTop: 0 }}><MathText question text={exercise.prompt} /></p>
          {exercise.page && <BookPage from={{ documentId: exercise.documentId, page: exercise.page }} documents={documents} notify={notify} />}
          <label className="field">
            {t('sources.your_answer')}
            <textarea rows={8} value={answer} maxLength={20_000} disabled={marked !== null} onChange={(e) => setAnswer(e.target.value)} />
          </label>
          {marked === null ? (
            <div className="row" style={{ gap: 8 }}>
              <button className="btn primary" disabled={busy} onClick={() => void mark()}>
                {busy ? t('sources.marking') : t('sources.mark_it')}
              </button>
              <span className="small muted">{t('sources.the_book_prints_no_answer')}</span>
            </div>
          ) : (
            <div className="grid" style={{ gap: 6 }}>
              <div className="row" style={{ gap: 8 }}>
                <strong>{marked.score === null ? t('sources.not_marked') : pct(marked.score)}</strong>
                <span className="small muted">{marked.gradedBy}</span>
              </div>
              {marked.note && <div className="small" style={{ whiteSpace: 'pre-wrap' }}>{marked.note}</div>}
              {marked.answerKey && <div className="small past-q-answer"><MathText text={marked.answerKey} /></div>}
              <div className="row">
                <div className="spacer" />
                <button className="btn primary" onClick={() => setIndex((i) => i + 1)}>
                  {index + 1 < exercises.length ? t('sources.next_question') : t('sources.finish')}
                </button>
              </div>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
