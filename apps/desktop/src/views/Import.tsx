import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, type Course, type DocumentRole, type DocumentRow, type ImportResult, type ConflictRow } from '../api.ts';

const ROLES: { value: DocumentRole; labelKey: Key }[] = [
  { value: 'book', labelKey: 'import.role.book' },
  { value: 'lecturer_notes', labelKey: 'import.role.lecturer_notes' },
  { value: 'past_paper', labelKey: 'import.role.past_paper' },
  { value: 'student_notes', labelKey: 'import.role.student_notes' },
  { value: 'other', labelKey: 'import.role.other' },
];
import { Card, Pill, Empty } from '../ui.tsx';
import { PageReview } from './PageReview.tsx';
import { t, tp, type Key } from '../i18n.ts';

/**
 * Import a syllabus.
 *
 * The screen deliberately shows what was *proposed* and what was *applied* as separate
 * numbers. Extraction never edits a course silently — a disagreement with another source
 * stops the change and asks, and the student needs to see that distinction to trust it.
 */
export function Import({
  notify, refresh,
}: { notify: (t: string, danger?: boolean) => void; refresh: () => Promise<void> }) {
  const [courses, setCourses] = useState<Course[]>([]);
  const [courseId, setCourseId] = useState('');
  const [documents, setDocuments] = useState<DocumentRow[]>([]);
  const [conflicts, setConflicts] = useState<ConflictRow[]>([]);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [reviewing, setReviewing] = useState<string | null>(null);
  const [feed, setFeed] = useState<Awaited<ReturnType<typeof api.timetableFeed>> | null>(null);
  const [syncing, setSyncing] = useState(false);
  /** The document whose Remove has been pressed once and is waiting for the second press. */
  const [removing, setRemoving] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const fail = useCallback(
    (e: unknown) => notify(e instanceof ApiError ? e.message : String(e), true),
    [notify],
  );

  const load = useCallback(async () => {
    try {
      const [c, d, k, f] = await Promise.all([
        api.courses(),
        api.documents(),
        api.conflicts(),
        api.timetableFeed().catch(() => null),
      ]);
      setCourses(c);
      setDocuments(d);
      setConflicts(k);
      setFeed(f);
      setCourseId((id) => id || (c[0]?.id ?? ''));
    } catch (e) {
      fail(e);
    }
  }, [fail]);

  useEffect(() => {
    void load();
  }, [load]);

  const send = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    setBusy(true);
    setResult(null);
    try {
      const imported = await api.importDocument(file, courseId || null);
      setResult(imported);
      // Land the student on the reading screen when the file turned out to be pages of
      // pictures — otherwise the import looks like it silently did nothing.
      if (imported.ingest.pagesNeedingOcr.length > 0) setReviewing(imported.ingest.documentId);
      await load();
      await refresh();
      notify(`${file.name} imported.`);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  const chooseConflict = async (conflictId: string, factId: string) => {
    setBusy(true);
    try {
      await api.resolveConflict(conflictId, factId);
      await load();
      await refresh();
      notify(t('import.resolved_your_choice_was_applied'));
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const kb = (bytes: number) =>
    bytes > 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('import.import')}</h1>
          <div className="page-sub">
            {t('import.drop_a_syllabus_and_atlas')}
          </div>
        </div>
      </div>

      {feed && feed.url !== null && <TransitFeedCard feed={feed} syncing={syncing} onSync={() => {
        setSyncing(true);
        void (async () => {
          try {
            const imported = await api.syncTimetable();
            notify(t('import.importedDepartures', { departures: tp('import.departures', imported.departures), note: imported.note }));
            await load();
          } catch (e) {
            fail(e);
          } finally {
            setSyncing(false);
          }
        })();
      }} />}

      {reviewing ? (
        <div className="grid">
          <PageReview
            documentId={reviewing}
            onClose={() => {
              setReviewing(null);
              void load();
            }}
            notify={notify}
            refresh={refresh}
          />
        </div>
      ) : (
      <div className="grid cols-2">
        <div className="grid">
          <Card title={t('import.add_a_document')}>
            <label className="field" style={{ marginBottom: 12 }}>
              {t('import.add_to_course')}
              <select value={courseId} onChange={(e) => setCourseId(e.target.value)}>
                <option value="">{t('import.no_course_just_store_it')}</option>
                {courses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.code ? `${c.code} · ` : ''}{c.title}
                  </option>
                ))}
              </select>
            </label>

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
                void send(e.dataTransfer.files);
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
                accept=".pdf,.docx,.pptx,.html,.htm,.txt,.md,.png,.jpg,.jpeg"
                onChange={(e) => void send(e.target.files)}
              />
              {busy ? (
                <span>{t('import.reading')}</span>
              ) : (
                <>
                  <strong>{t('import.drop_a_file_here')}</strong>
                  <span className="small muted">{t('import.pdf_word_powerpoint_html_text')}</span>
                </>
              )}
            </div>
          </Card>

          {result && <ImportSummary result={result} />}

          <Card title={t('import.imported_documents')}>
            {documents.length === 0 ? (
              <Empty>{t('import.nothing_imported_yet')}</Empty>
            ) : (
              <div className="list">
                {documents.slice(0, 200).map((d) => {
                  const course = courses.find((c) => c.id === d.courseId);
                  // The same file name in the same course, imported again later: this one is the old copy.
                  const newer = documents.some((o) => o.id !== d.id && o.courseId === d.courseId && o.filename === d.filename && o.createdAt > d.createdAt);
                  return (
                  <div key={d.id} className="list-row">
                    <div style={{ minWidth: 0 }}>
                      <div style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {d.filename} {newer && <Pill tone="warn">{t('import.older_copy_a_newer_one')}</Pill>}
                      </div>
                      <div className="small" style={{ color: 'var(--dim)' }}>
                        {course ? `${course.code ?? course.title} · ` : t('import.no_course')}
                        {new Date(d.createdAt).toLocaleDateString()} · {kb(d.byteSize)}
                        {d.pageCount !== null ? ` · ${d.pageCount} pages` : ''}
                        {d.error ? ` · ${d.error}` : ''}
                      </div>
                    </div>
                    <div className="spacer" />
                    <select
                      className="input"
                      style={{ width: 'auto' }}
                      title={t('import.what_this_is_to_its')}
                      value={d.role ?? ''}
                      onChange={(e) => {
                        const role = (e.target.value || null) as DocumentRole | null;
                        void api
                          .setDocumentRole(d.id, role)
                          .then(() => load())
                          .catch((err: unknown) => notify(err instanceof ApiError ? err.message : String(err), true));
                      }}
                    >
                      <option value="">{t('import.what_is_it')}</option>
                      {ROLES.map((r) => (
                        <option key={r.value} value={r.value}>{t(r.labelKey)}</option>
                      ))}
                    </select>
                    {d.state !== 'failed' && (
                      <button className="btn sm" onClick={() => setReviewing(d.id)}>
                        {d.state === 'complete' ? t('import.pages') : t('import.read_pages_2')}
                      </button>
                    )}
                    <Pill
                      tone={
                        d.state === 'complete' ? 'ok' : d.state === 'failed' ? 'danger' : 'warn'
                      }
                    >
                      {d.state.replace('_', ' ')}
                    </Pill>
                    {/* Two clicks, the second one naming what it does, because this is the one
                        button on the screen that takes something away. */}
                    <button
                      className="btn sm ghost"
                      title={t('import.removes_the_file_from_atlas')}
                      onClick={() => {
                        if (removing !== d.id) {
                          setRemoving(d.id);
                          return;
                        }
                        setRemoving(null);
                        void api
                          .removeDocument(d.id)
                          .then(() => {
                            notify(`${d.filename} removed. What was read into its course stays.`);
                            return load();
                          })
                          .catch((e: unknown) => notify(e instanceof ApiError ? e.message : String(e), true));
                      }}
                    >
                      {removing === d.id ? t('import.remove_it') : t('import.remove')}
                    </button>
                  </div>
                  );
                })}
              </div>
            )}
          </Card>
        </div>

        <div className="grid">
          <Card title={t('import.disagreements')}>
            <p className="small muted" style={{ marginTop: 0 }}>
              {t('import.when_two_sources_say_different')}
            </p>
            {conflicts.length === 0 ? (
              <Empty>{t('import.no_disagreements')}</Empty>
            ) : (
              <div className="grid" style={{ gap: 12 }}>
                {conflicts.map((c) => (
                  <div key={c.id} className="list-row" style={{ display: 'block' }}>
                    <div className="small mono muted" style={{ marginBottom: 6 }}>
                      {c.field}
                    </div>
                    <div className="grid" style={{ gap: 6 }}>
                      {c.candidates.map((cand) => (
                        <div className="row" key={cand.factId}>
                          <div style={{ minWidth: 0 }}>
                            <div>{display(cand.value)}</div>
                            <div className="small" style={{ color: 'var(--dim)' }}>
                              {cand.source ?? t('import.unknown_source')}
                              {cand.pageNo !== null ? ` · page ${cand.pageNo}` : ''}
                            </div>
                          </div>
                          <div className="spacer" />
                          <button
                            className="btn sm"
                            disabled={busy}
                            onClick={() => void chooseConflict(c.id, cand.factId)}
                          >
                            {t('import.use_this')}
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>

          <Card title={t('import.photographed_pages')}>
            <p className="small muted" style={{ marginTop: 0 }}>
              A scan or a photographed book has no text to read, so ATLAS transcribes it with a
              local vision model. Press <strong>{t('import.read_pages')}</strong> on the document.
            </p>
            <p className="small muted" style={{ marginBottom: 0 }}>
              {t('import.every_page_is_read_twice')}
            </p>
          </Card>
        </div>
      </div>
      )}
    </>
  );
}

function ImportSummary({ result }: { result: ImportResult }) {
  const { ingest } = result;
  return (
    <Card title={t('import.what_was_read')}>
      <div className="row wrap" style={{ gap: 14, marginBottom: 10 }}>
        <Figure value={ingest.pageCount} label="pages" />
        <Figure value={result.topicsCreated} label="topics added" />
        <Figure value={result.assessmentsCreated} label="assessments added" />
        {/* Proposed and applied are shown separately on purpose: the gap is the conflicts. */}
        <Figure value={`${result.appliedFacts}/${result.proposedFacts}`} label="facts applied" />
      </div>

      {ingest.title && (
        <p className="small muted" style={{ marginTop: 0 }}>
          Title read from the file: <strong>{ingest.title}</strong>
        </p>
      )}

      {result.extractionNote && (
        <div className={`banner${result.conflicts.length > 0 ? ' warn' : ''}`} style={{ marginBottom: 10 }}>
          {result.extractionNote}
        </div>
      )}

      {ingest.pagesNeedingOcr.length > 0 && (
        <div className="banner warn" style={{ marginBottom: 10 }}>
          {tp('import.pagesNoText', ingest.pagesNeedingOcr.length)}
          {t('import.scansNeedOcr', { pages: ingest.pagesNeedingOcr.slice(0, 8).join(', '), ellipsis: ingest.pagesNeedingOcr.length > 8 ? '…' : '' })}
        </div>
      )}

      {result.uncertainties.length > 0 && (
        <>
          <h3 style={{ marginTop: 14 }}>{t('import.the_reader_was_unsure_about')}</h3>
          <ul className="small muted" style={{ paddingLeft: 18, marginBottom: 0 }}>
            {result.uncertainties.map((u) => (
              <li key={u}>{u}</li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}

/**
 * The bus timetable feed: what the last check found, and the one button that actually imports it.
 *
 * This is what "Open import" on the Inbox's "a newer bus timetable" notice used to send a
 * student to with nothing to actually do about it — the syllabus importer above has never had
 * anything to do with the bus. Checking for a newer feed runs on its own on a timer and only
 * ever *notices*; downloading and replacing two million departure rows is a real decision, so it
 * stays a button a person presses.
 */
function TransitFeedCard({
  feed,
  syncing,
  onSync,
}: {
  feed: { publishedAt: string | null; stale: boolean; note: string; checkedAt: string | null };
  syncing: boolean;
  onSync: () => void;
}) {
  return (
    <Card title={t('import.bus_timetable')}>
      <div className="row wrap" style={{ marginBottom: 8 }}>
        {feed.stale ? <Pill tone="warn">{t('import.newer_feed_available')}</Pill> : <Pill tone="ok">{t('import.up_to_date')}</Pill>}
        {feed.publishedAt && <span className="small muted mono">{t('import.published', { slice: feed.publishedAt.slice(0, 10) })}</span>}
      </div>
      <p className="small muted" style={{ marginTop: 0 }}>{feed.note}</p>
      {feed.stale && (
        <button className="btn" disabled={syncing} onClick={onSync}>
          {syncing ? t('import.importing') : t('import.import_it_now')}
        </button>
      )}
    </Card>
  );
}

const Figure = ({ value, label }: { value: number | string; label: string }) => (
  <div>
    <div className="stat" style={{ fontSize: 22 }}>{value}</div>
    <div className="stat-sub">{label}</div>
  </div>
);

function display(value: unknown): string {
  if (value === null || value === undefined) return 'nothing';
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record.weightPct === 'number') return `${record.weightPct}%`;
    if (typeof record.title === 'string') return record.title;
    return JSON.stringify(value).slice(0, 120);
  }
  return String(value);
}
