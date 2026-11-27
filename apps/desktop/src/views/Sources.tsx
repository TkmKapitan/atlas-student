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

const KIND: Record<IntelView['kind'], string> = {
  must_know: 'key point',
  homework: 'homework',
  scope: 'on the paper',
  excludes: 'not on the paper',
  format: 'format',
  weight: 'weight',
  date: 'date',
  cancelled: 'cancelled?',
  cleanup: 'tidied',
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
      title="What the sources say"
      action={
        <button className="btn sm ghost" disabled={busy} onClick={() => void refresh()}>
          {busy ? 'Reading…' : 'Read my uploads again'}
        </button>
      }
    >
      <p className="small muted" style={{ marginTop: 0 }}>
        Read from your photos and handouts: what the lecturer stressed, homework, what a paper covers or
        leaves out, its format and weight. Each was put where it belongs; anything that would remove or
        contradict something waits for you.
      </p>
      {live.length === 0 ? (
        <Empty>Nothing about the exams in this course's uploads yet.</Empty>
      ) : (
        <div className="list">
          {live.map((i) => (
            <div key={i.id} className={`intel intel-${i.state}`}>
              <div className="row wrap" style={{ gap: 6 }}>
                <Pill tone={i.state === 'proposed' ? 'warn' : i.kind === 'must_know' ? 'danger' : 'ok'}>{KIND[i.kind]}</Pill>
                {i.assessment && <span className="small muted">{i.assessment.title}</span>}
                {i.topic && <span className="small muted">W{i.topic.weekNo ?? '?'} · {i.topic.title.split(/[:.]/)[0]}</span>}
                <div className="spacer" />
                {i.state === 'proposed' ? (
                  <>
                    <button className="btn sm primary" onClick={() => void act(() => api.confirmIntel(i.id))}>Yes, do it</button>
                    <button className="btn sm ghost" onClick={() => void act(() => api.dismissIntel(i.id))}>No</button>
                  </>
                ) : (
                  <button className="btn sm ghost" onClick={() => void act(() => api.dismissIntel(i.id))}>Take back</button>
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
          <summary className="small muted" style={{ cursor: 'pointer' }}>Taken back ({gone.length})</summary>
          <ul className="small prepare-list">
            {gone.map((i) => (
              <li key={i.id}>
                <span className="muted">{KIND[i.kind]}:</span> {i.text}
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
      notify(r.note ?? `${r.kept} exercises ranked against the lecturer's questions.`);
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
      title="From the book, in the lecturer's style"
      action={shelf.uploaded.length > 0 ? <button className="btn sm ghost" onClick={() => void harvest()}>Rank again</button> : undefined}
    >
      <p className="small muted" style={{ marginTop: 0 }}>
        The exercises your books set, ranked by how much they look like the questions this lecturer
        really asked. Practising one first checks the ideas it needs, and teaches any you don't know.
        Scope: {scope.reason}.
      </p>

      {shelf.uploaded.length === 0 ? (
        <Empty>No book for this course is uploaded. Add a PDF under Add anything.</Empty>
      ) : exercises.length === 0 ? (
        <Empty>No exercise in your books falls in this paper's weeks yet.</Empty>
      ) : (
        <>
          <div className="list">
            {shown.map((x) => (
              <div key={x.id} className="past-q">
                <div className="row wrap" style={{ gap: 6 }}>
                  <strong className="small">{x.label ? `Exercise ${x.label}` : 'Exercise'}</strong>
                  <span className="small muted">
                    {x.filename.replace(/\.pdf$/i, '')}
                    {x.page ? `, p. ${x.page}` : ''}
                    {x.topic ? ` · W${x.topic.weekNo ?? '?'}` : ''}
                  </span>
                  <div className="spacer" />
                  <span className="small muted">exam-like</span>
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
                  <button className="btn sm" onClick={() => onPractice([x])}>Practise this</button>
                </div>
              </div>
            ))}
          </div>
          <div className="row" style={{ marginTop: 8, gap: 8 }}>
            {exercises.length > 6 && (
              <button className="btn sm ghost" onClick={() => setAll((v) => !v)}>
                {all ? 'Show fewer' : `Show all ${exercises.length}`}
              </button>
            )}
            <div className="spacer" />
            <button className="btn primary" onClick={() => onPractice(exercises.slice(0, 5))}>Practise the top 5</button>
          </div>
        </>
      )}

      {shelf.recommended.length > 0 && (
        <details style={{ marginTop: 10 }}>
          <summary className="small muted" style={{ cursor: 'pointer' }}>
            The catalogue's reading list — {shelf.recommended.filter((r) => r.documentId).length} of {shelf.recommended.length} uploaded
          </summary>
          <ul className="small prepare-list">
            {shelf.recommended.map((r) => (
              <li key={r.title}>
                <Pill tone={r.documentId ? 'ok' : undefined}>{r.documentId ? 'uploaded' : 'not uploaded'}</Pill> {r.title}
              </li>
            ))}
            {shelf.uploaded.filter((u) => !u.inCatalogue).map((u) => (
              <li key={u.documentId}>
                <Pill tone="ok">uploaded</Pill> {u.filename} <span className="muted">(not on the catalogue's list — used all the same)</span>
              </li>
            ))}
          </ul>
          <div className="small muted">Upload a PDF of any of these under Add anything, filed to this course, and its exercises are ranked here too.</div>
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
      <Card title="Practice finished">
        <p>
          {scores.length} of {exercises.length} marked{mean !== null ? ` · average ${pct(mean)}` : ''}. Each one counts as
          evidence for its topic, and each idea you used correctly is now marked as known.
        </p>
        <button className="btn primary" onClick={onClose}>Back</button>
      </Card>
    );
  }

  return (
    <div className="grid">
      <div className="row">
        <span className="small muted">Question {index + 1} of {exercises.length}</span>
        <div className="spacer" />
        <button className="btn sm ghost" onClick={onClose}>Stop practising</button>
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
            Your answer
            <textarea rows={8} value={answer} maxLength={20_000} disabled={marked !== null} onChange={(e) => setAnswer(e.target.value)} />
          </label>
          {marked === null ? (
            <div className="row" style={{ gap: 8 }}>
              <button className="btn primary" disabled={busy} onClick={() => void mark()}>
                {busy ? 'Marking…' : 'Mark it'}
              </button>
              <span className="small muted">The book prints no answer key: the marker works the problem itself.</span>
            </div>
          ) : (
            <div className="grid" style={{ gap: 6 }}>
              <div className="row" style={{ gap: 8 }}>
                <strong>{marked.score === null ? 'Not marked' : pct(marked.score)}</strong>
                <span className="small muted">{marked.gradedBy}</span>
              </div>
              {marked.note && <div className="small" style={{ whiteSpace: 'pre-wrap' }}>{marked.note}</div>}
              {marked.answerKey && <div className="small past-q-answer"><MathText text={marked.answerKey} /></div>}
              <div className="row">
                <div className="spacer" />
                <button className="btn primary" onClick={() => setIndex((i) => i + 1)}>
                  {index + 1 < exercises.length ? 'Next question' : 'Finish'}
                </button>
              </div>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
