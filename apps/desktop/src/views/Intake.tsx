/**
 * Put anything here.
 *
 * The old flow asked the student to answer the hard question first — which course is this? — and
 * only then let them drop the file. The answer is written on the file. So this takes the file, or
 * an address, and comes back with one of three things: it filed it and here is what changed, it is
 * not sure and here are the candidates, or it could not tell and the document is stored.
 *
 * The middle case is the one this screen exists for. A router that always answers would file a
 * physics handout against Physics II and nobody would notice until the exam.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, type Course, type IntakeResultView } from '../api.ts';
import { Card, Empty, Pill } from '../ui.tsx';
import { PageReview } from './PageReview.tsx';
import { Captures } from './Captures.tsx';

/**
 * A programme's courses, to tick.
 *
 * Grouped by semester rather than listed flat, because a four-year plan is a hundred rows and the
 * only question the student is answering is "which of these am I taking *now*". The ones already
 * in ATLAS are marked rather than hidden: a second visit should top up, and a list that silently
 * dropped what you already had would look like the catalogue had lost them.
 */
function ProgrammeCourses({
  programme,
  busy,
  onAdopt,
}: {
  programme: NonNullable<IntakeResultView['programme']>;
  busy: boolean;
  onAdopt: (ticked: Set<string>) => void;
}) {
  const [ticked, setTicked] = useState<Set<string>>(new Set());

  const toggle = (code: string) =>
    setTicked((current) => {
      const next = new Set(current);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });

  return (
    <>
      <div className="row wrap" style={{ margin: '10px 0' }}>
        <strong>{programme.programmeName ?? 'That programme'}</strong>
        <div className="spacer" />
        <button className="btn primary sm" disabled={busy || ticked.size === 0} onClick={() => onAdopt(ticked)}>
          Add {ticked.size > 0 ? ticked.size : ''} to my courses
        </button>
      </div>

      {(['fall', 'spring', null] as const).map((semester) => {
        const rows = programme.courses.filter((c) => c.semester === semester);
        if (rows.length === 0) return null;
        return (
          <div key={semester ?? 'other'} style={{ marginBottom: 12 }}>
            <h4 className="muted small" style={{ margin: '10px 0 6px' }}>
              {semester === 'fall' ? 'Güz' : semester === 'spring' ? 'Bahar' : 'Seçmeli havuzu'}
              {' · '}
              {rows.length}
            </h4>
            <div className="list">
              {rows.map((course) => (
                <label key={`${course.ogrBirimKod}-${course.dersKod}`} className="list-row">
                  <input
                    type="checkbox"
                    checked={ticked.has(course.code)}
                    disabled={busy}
                    onChange={() => toggle(course.code)}
                  />
                  <span className="mono">{course.code}</span>
                  <span>{course.name}</span>
                  <div className="spacer" />
                  {course.ects !== null && <span className="small muted">{course.ects} AKTS</span>}
                  {!course.compulsory && <Pill>seçmeli</Pill>}
                  {course.alreadyAdded && <Pill tone="ok">added</Pill>}
                </label>
              ))}
            </div>
          </div>
        );
      })}

      <p className="small muted">
        Adding a course brings its weekly topics, learning outcomes, recommended reading and exam
        weights from the catalogue — but never an exam date, because the catalogue does not state
        one.
      </p>
    </>
  );
}

export function Intake({
  notify,
  refresh,
}: {
  notify: (text: string, danger?: boolean) => void;
  refresh: () => void;
}) {
  const [courses, setCourses] = useState<Course[]>([]);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<IntakeResultView | null>(null);
  const [dragging, setDragging] = useState(false);
  /** Set while reading a scan or a photo: routing has nothing to search until this is done. */
  const [reviewing, setReviewing] = useState<string | null>(null);
  /** Bumped after a batch goes in, so the pile below reloads at once. */
  const [pileKey, setPileKey] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      setCourses(await api.courses());
    } catch {
      // The list is only used to offer a manual choice; failing to load it is not fatal here.
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (label: string, work: () => Promise<IntakeResultView>) => {
    setBusy(label);
    setResult(null);
    try {
      const outcome = await work();
      setResult(outcome);
      notify(
        outcome.state === 'filed'
          ? `Filed under ${outcome.courseTitle ?? 'a course'}.`
          : outcome.state === 'catalogue'
            ? `That address is a programme — ${outcome.programme?.courses.length ?? 0} courses. Tick yours.`
            : outcome.state === 'needs_course'
              ? 'Read it — which course is it for?'
              : outcome.state === 'needs_ocr'
                ? 'That looks like a scan — read it first, below.'
                : 'Stored. Nothing in it named a course.',
      );
      refresh();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : 'That could not be read.', true);
    } finally {
      setBusy(null);
    }
  };

  /**
   * One document goes through the old path, which answers there and then. Photos, archives and
   * anything more than one go to the pile: stored now, read and filed in the background, because a
   * day's photos through a local model is not something to wait on.
   */
  const sendFiles = (files: FileList | null) => {
    const list = files ? [...files] : [];
    if (inputRef.current) inputRef.current.value = '';
    if (list.length === 0) return;

    const toPile = list.length > 1 || list.some((f) => /.(zip|jpe?g|png)$/i.test(f.name));
    if (!toPile) {
      const file = list[0]!;
      void run(`Reading ${file.name}…`, () => api.intakeFile(file));
      return;
    }

    setBusy(`Taking ${list.length} file${list.length === 1 ? '' : 's'}…`);
    void (async () => {
      try {
        const batch = await api.uploadCaptures(list);
        notify(batch.line);
        setPileKey((k) => k + 1);
      } catch (e) {
        notify(e instanceof ApiError ? e.message : 'Those could not be taken.', true);
      } finally {
        setBusy(null);
      }
    })();
  };

  const sendUrl = () => {
    const address = url.trim();
    if (address.length === 0) return;
    void run('Fetching that address…', () => api.intakeUrl(address));
  };

  const assign = (courseId: string) => {
    const documentId = result?.documentId;
    if (documentId === null || documentId === undefined) return;
    void run('Filing it…', () => api.assignIntake(documentId, courseId));
  };

  /**
   * Turn the ticked rows of a catalogue programme into real courses.
   *
   * The §16 gate, and the reason this screen does not simply adopt everything it read: a
   * programme lists what it *offers* across four years, and only the student knows which of those
   * is theirs this term.
   */
  const adopt = async (ticked: Set<string>) => {
    const programme = result?.programme;
    const address = result?.url;
    if (programme === null || programme === undefined || address == null || ticked.size === 0) return;

    const wanted = programme.courses.filter((c) => ticked.has(c.code));
    setBusy(`Reading ${wanted.length} course page${wanted.length === 1 ? '' : 's'}…`);
    try {
      const report = await api.adoptCourses({
        sourceId: programme.sourceId,
        courses: wanted.map((c) => ({
          code: c.code,
          name: c.name,
          ects: c.ects,
          ogrBirimKod: c.ogrBirimKod,
          dersKod: c.dersKod,
        })),
      });
      notify(report.line);
      // Read the programme again, so the "added" marks are right without a reload. It is a second
      // request to the same place rather than a guess at what the write did.
      setResult(await api.intakeUrl(address));
      refresh();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : 'Could not add those courses.', true);
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Add anything</h1>
          <div className="page-sub">
            A syllabus, an announcement, a page from the department site. ATLAS reads it, works out
            which course it is about, and does what follows from it.
          </div>
        </div>
      </div>

      {busy && <div className="banner">{busy}</div>}

      <div className="grid cols-2">
        <div className="grid">
          <Card title="A file">
            <div
              className={`dropzone${dragging ? ' over' : ''}`}
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                sendFiles(e.dataTransfer.files);
              }}
              onClick={() => inputRef.current?.click()}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') inputRef.current?.click();
              }}
            >
              <input
                ref={inputRef}
                type="file"
                hidden
                multiple
                accept=".pdf,.docx,.pptx,.html,.htm,.txt,.md,.png,.jpg,.jpeg,.zip"
                onChange={(e) => sendFiles(e.target.files)}
              />
              <strong>Drop it here</strong>
              <span className="small muted">PDF · Word · PowerPoint · HTML · text · photos, many at once · a zip</span>
            </div>
            <p className="small muted">
              No need to say which course. If it can tell, it files it; if it cannot, it asks.
            </p>
          </Card>

          <Card title="An address">
            <div className="row wrap">
              <input
                className="input mono"
                style={{ flex: 1, minWidth: 220 }}
                value={url}
                placeholder="https://…"
                onChange={(e) => setUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') sendUrl();
                }}
              />
              <button className="btn" disabled={busy !== null || url.trim().length === 0} onClick={sendUrl}>
                Read it
              </button>
            </div>
            <p className="small muted">
              Fetched once, now, by this machine. Addresses inside your own network are refused —
              ATLAS will not be used to read its own private services back to you.
            </p>
          </Card>
        </div>

        <Card title="What it made of it">
          {reviewing ? (
            <PageReview
              documentId={reviewing}
              onClose={() => {
                setReviewing(null);
                // Routing had nothing to search before; now that reading has produced some text,
                // try the decision again rather than leaving the stale "nothing to search" result
                // on screen.
                void run('Working out which course it is…', () => api.intakeReroute(reviewing));
              }}
              notify={notify}
              refresh={async () => refresh()}
            />
          ) : result === null ? (
            <Empty>Nothing yet. Drop something, or paste an address.</Empty>
          ) : (
            <>
              <div className="row wrap" style={{ marginBottom: 10 }}>
                <span className="mono">{result.filename}</span>
                <Pill
                  tone={
                    result.state === 'filed' || result.state === 'catalogue'
                      ? 'ok'
                      : result.state === 'needs_course' || result.state === 'needs_ocr'
                        ? 'warn'
                        : undefined
                  }
                >
                  {result.state === 'filed'
                    ? 'filed'
                    : result.state === 'catalogue'
                      ? 'a programme'
                      : result.state === 'needs_course'
                        ? 'which course?'
                        : result.state === 'needs_ocr'
                          ? 'needs reading'
                          : 'stored'}
                </Pill>
                {result.url && <span className="small muted mono">{result.url}</span>}
              </div>

              <p className="small muted">{result.reason}</p>

              {result.state === 'needs_ocr' && result.documentId !== null && (
                <button className="btn" onClick={() => setReviewing(result.documentId)}>
                  Read it now
                </button>
              )}

              {result.state === 'filed' && result.courseTitle && (
                <p>
                  Filed under <strong>{result.courseTitle}</strong>.
                </p>
              )}

              {result.summary && (
                <div className="row wrap small muted" style={{ marginBottom: 10 }}>
                  <span>{result.summary.topicsCreated} topics</span>
                  <span>{result.summary.assessmentsCreated} assessments</span>
                  <span>
                    {result.summary.appliedFacts}/{result.summary.proposedFacts} facts applied
                  </span>
                  {result.summary.conflicts.length > 0 && (
                    <Pill tone="warn">{result.summary.conflicts.length} disagreements</Pill>
                  )}
                </div>
              )}

              {result.state === 'catalogue' && result.programme !== null && (
                <ProgrammeCourses
                  programme={result.programme}
                  busy={busy !== null}
                  onAdopt={(ticked) => void adopt(ticked)}
                />
              )}

              {result.documentId !== null && result.catalogueMatches.length > 0 && (
                <div className="list" style={{ marginBottom: 10 }}>
                  {result.catalogueMatches.map((match) => (
                    <div key={`${match.ogrBirimKod}-${match.dersKod}`} className="list-row">
                      <span className="mono">{match.code}</span>
                      <span>{match.name}</span>
                      <div className="spacer" />
                      {match.programme && <span className="small muted">{match.programme}</span>}
                      <button
                        className="btn primary sm"
                        disabled={busy !== null}
                        onClick={() => {
                          const documentId = result.documentId;
                          if (documentId === null) return;
                          void run(`Adding ${match.code} and filing this under it…`, () =>
                            api.adoptAndFile(documentId, match.ogrBirimKod, match.dersKod),
                          );
                        }}
                      >
                        Add it and file this
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {result.documentId !== null &&
                (result.state === 'stored' || result.state === 'needs_course') &&
                result.catalogueMatches.length === 0 && (
                  <div className="row wrap" style={{ marginBottom: 10 }}>
                    <button
                      className="btn sm"
                      disabled={busy !== null}
                      onClick={() => {
                        const documentId = result.documentId;
                        if (documentId === null) return;
                        void run('Reading a course out of it…', () => api.courseFromDocument(documentId));
                      }}
                    >
                      It is a course I have not added — make it
                    </button>
                    <span className="small muted">
                      Reads the code and title off the first pages with your AI model, then files this
                      under the new course.
                    </span>
                  </div>
                )}

              {result.state !== 'filed' && result.state !== 'catalogue' && (
                <>
                  <h4 className="muted small" style={{ margin: '12px 0 6px' }}>
                    {result.candidates.length > 0 ? 'Did you mean one of these?' : 'Or file it under a course you have'}
                  </h4>
                  <div className="list">
                    {result.candidates.map((candidate) => (
                      <button
                        key={candidate.courseId}
                        className="list-row"
                        disabled={busy !== null}
                        onClick={() => assign(candidate.courseId)}
                      >
                        <span className="mono">{candidate.code ?? '—'}</span>
                        <span>{candidate.title}</span>
                        <div className="spacer" />
                        <span className="small muted">{candidate.why[0]}</span>
                      </button>
                    ))}
                  </div>

                  {courses.length > 0 && (
                    <label className="field small" style={{ marginTop: 10 }}>
                      <span className="muted">…or any other course</span>
                      <select
                        className="input"
                        defaultValue=""
                        disabled={busy !== null}
                        onChange={(e) => {
                          if (e.target.value.length > 0) assign(e.target.value);
                        }}
                      >
                        <option value="">Choose…</option>
                        {courses.map((course) => (
                          <option key={course.id} value={course.id}>
                            {course.code ? `${course.code} · ` : ''}
                            {course.title}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </>
              )}

              {result.followUp.length > 0 && (
                <>
                  <h4 className="muted small" style={{ margin: '14px 0 6px' }}>And then, on its own</h4>
                  <ul className="plain small">
                    {result.followUp.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                </>
              )}
            </>
          )}
        </Card>
      </div>

      <div style={{ marginTop: 16 }}>
        <Captures courses={courses} notify={notify} refreshKey={pileKey} />
      </div>
    </>
  );
}
