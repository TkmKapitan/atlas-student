import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, type Course, type DocumentRole, type DocumentRow } from '../api.ts';
import { Card, Empty, Pill } from '../ui.tsx';
import { titleCase } from '../ui.tsx';
import { Intake } from './Intake.tsx';
import { Reader } from '../reader.tsx';
import { CardEditor } from '../card-editor.tsx';
import type { CardDraft, CardRow } from '../api.ts';
import { Import } from './Import.tsx';
import { t, tp, serverText, type Key } from '../i18n.ts';
import { shareThis } from '../share-handoff.ts';
import { FileCoverage } from './FileCoverage.tsx';

/**
 * Everything the student has put into ATLAS, in one place, and the one place to add more.
 *
 * Files came in four ways — Add anything, Import to a course, the photo pile, a course's own drop
 * box — and each screen showed only its own. Here every file is listed under its course with what
 * it is, how it came in, and whether it is a second copy of something already here, so "did I
 * already upload Linear's notes?" has an answer at a glance. Adding goes through the same door:
 * the core turns away a file it already has, whichever way it is sent.
 */

const ROLES: { value: DocumentRole; labelKey: Key }[] = [
  { value: 'lecturer_notes', labelKey: 'library.role.lecturer_notes' },
  { value: 'book', labelKey: 'library.role.book' },
  { value: 'past_paper', labelKey: 'library.role.past_paper' },
  { value: 'student_notes', labelKey: 'library.role.student_notes' },
  { value: 'other', labelKey: 'library.role.other' },
];
const roleLabel = (role: DocumentRole | null | undefined): string => {
  const key = ROLES.find((r) => r.value === role)?.labelKey;
  return key ? t(key) : t('library.notSaid');
};

type Kind = DocumentRole | 'auto' | 'photos' | 'handwritten';
type Tab = 'files' | 'track' | 'smart' | 'reading';

const kb = (bytes: number): string => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
const courseName = (c: Course | undefined): string => (c ? (c.code ? `${c.code} · ${titleCase(c.title)}` : titleCase(c.title)) : t('library.noCourse'));

interface Outcome {
  readonly filename: string;
  readonly ok: boolean;
  readonly text: string;
}

export function Library({
  notify, refresh, open,
}: {
  notify: (text: string, danger?: boolean) => void;
  refresh: () => Promise<void>;
  /** A file to open at once — from the search box — at a page when one was found. */
  open?: { id: string; page: number | null; n: number };
}) {
  const [tab, setTab] = useState<Tab>('files');
  const [documents, setDocuments] = useState<DocumentRow[]>([]);
  const [courses, setCourses] = useState<Course[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const [docs, list] = await Promise.all([api.documents(), api.courses()]);
      setDocuments(docs);
      setCourses(list.filter((c) => !c.archived));
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="grid" style={{ gap: 14 }}>
      <div className="row wrap" style={{ gap: 6 }}>
        <h2 style={{ margin: 0 }}>{t('library.library')}</h2>
        <div className="spacer" />
        <div className="seg" role="tablist">
          <button role="tab" aria-selected={tab === 'files'} className={`btn small${tab === 'files' ? ' on' : ''}`} onClick={() => setTab('files')}>{t('library.files_amp_adding')}</button>
          <button role="tab" aria-selected={tab === 'track'} className={`btn small${tab === 'track' ? ' on' : ''}`} title={t('track.tabWhy')} onClick={() => setTab('track')}>{t('track.tab')}</button>
          <button role="tab" aria-selected={tab === 'smart'} className={`btn small${tab === 'smart' ? ' on' : ''}`} title={t('library.a_web_address_a_programme')} onClick={() => setTab('smart')}>{t('library.from_a_link_or_a')}</button>
          <button role="tab" aria-selected={tab === 'reading'} className={`btn small${tab === 'reading' ? ' on' : ''}`} title={t('library.what_was_read_out_of')} onClick={() => setTab('reading')}>{t('library.reading_amp_disagreements')}</button>
        </div>
      </div>
      {tab === 'files' && <Files documents={documents} courses={courses} loading={loading} load={load} notify={notify} refresh={refresh} {...(open ? { open } : {})} />}
      {tab === 'track' && <FileCoverage documents={documents} courses={courses} />}
      {tab === 'smart' && <Intake notify={notify} refresh={() => void refresh().then(load)} />}
      {tab === 'reading' && <Import notify={notify} refresh={refresh} />}
    </div>
  );
}

/**
 * A file, opened: the same reader Study uses — page or scroll, zoom, find, the arrow keys — over
 * the whole window. What is selected or clipped is put on the clipboard, ready to paste into any
 * note. Esc or ✕ closes it, and it opens again where it was left.
 */
function Viewer({
  documents,
  open,
  onClose,
  notify,
}: {
  documents: DocumentRow[];
  open: DocumentRow;
  onClose: () => void;
  notify: (text: string, danger?: boolean) => void;
}) {
  const [reading, setReading] = useState<DocumentRow>(open);
  const [cardDraft, setCardDraft] = useState<CardDraft | null>(null);
  // A card opened from its mark on the page, and a count that has the marks read again.
  const [markedCard, setMarkedCard] = useState<CardRow | null>(null);
  const [marksVersion, setMarksVersion] = useState(0);
  const pageKey = (id: string): string => `atlas.library.page.${id}`;
  const lastPage = (id: string): number => {
    try {
      const n = Number(localStorage.getItem(pageKey(id)));
      return Number.isInteger(n) && n >= 1 ? n : 1;
    } catch {
      return 1;
    }
  };
  const [page, setPageState] = useState(() => lastPage(open.id));
  const setPage = (n: number) => {
    setPageState(n);
    try {
      localStorage.setItem(pageKey(reading.id), String(n));
    } catch {
      // not remembered
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A card being made over the page is closed first, on its own.
      if (e.key === 'Escape' && !(e.target instanceof HTMLInputElement) && !document.querySelector('.card-editor')) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const copy = async (text: string, said: string) => {
    try {
      await navigator.clipboard.writeText(text);
      notify(said);
    } catch {
      notify(t('library.the_clipboard_would_not_take'), true);
    }
  };

  return (
    <div className="library-viewer" role="dialog" aria-label={reading.filename}>
      <div className="library-viewer-bar">
        <strong className="library-name">{reading.filename}</strong>
        <span className="small muted">{roleLabel(reading.role)}</span>
        <div className="spacer" />
        <button className="btn small" title={t('library.close_esc')} onClick={onClose}>{t('library.close')}</button>
      </div>
      <div className="library-viewer-body">
        <Reader
          documents={documents}
          reading={reading}
          setReading={(d) => {
            if (!d) {
              onClose();
              return;
            }
            setReading(d);
            setPageState(lastPage(d.id));
          }}
          page={page}
          setPage={setPage}
          onQuote={(quote) => void copy(`> ${quote.replace(/\n+/g, '\n> ')}`, t('library.copiedPaste'))}
          onClip={(assetId) => void copy(`![clip](${api.clipUrl(assetId)})`, t('library.clipCopiedPaste'))}
          notify={notify}
          fail={(e) => notify(e instanceof ApiError ? e.message : String(e), true)}
          onCard={(made) =>
            setCardDraft({
              back: made.kind === 'clip' ? `![clip](${api.clipUrl(made.mediaAssetId)})` : made.text,
              origin: made.kind === 'clip' ? 'clip' : 'quote',
              courseId: reading.courseId,
              sourceDocumentId: made.documentId,
              sourcePage: made.page,
              sourceRect: made.kind === 'clip' ? made.rect : null,
              ...(made.kind === 'clip' && made.text ? { backText: made.text } : {}),
            })
          }
          marksVersion={marksVersion}
          onEditCard={(cardId) => void api.card(cardId).then(setMarkedCard).catch((e: unknown) => notify(e instanceof ApiError ? e.message : String(e), true))}
        />
      </div>
      {cardDraft && (
        <CardEditor
          draft={cardDraft}
          onClose={() => setCardDraft(null)}
          onSaved={() => {
            setMarksVersion((n) => n + 1);
            notify(t('library.card_added_it_is_in'));
          }}
          notify={notify}
        />
      )}
      {markedCard && (
        <CardEditor
          editing={markedCard}
          onClose={() => setMarkedCard(null)}
          onSaved={() => {
            setMarksVersion((n) => n + 1);
            notify(t('library.card_saved'));
          }}
          onDeleted={() => {
            setMarkedCard(null);
            setMarksVersion((n) => n + 1);
            notify(t('library.card_deleted_it_is_in'));
          }}
          notify={notify}
        />
      )}
    </div>
  );
}

function Files({
  documents,
  courses,
  loading,
  load,
  notify,
  refresh,
  open,
}: {
  documents: DocumentRow[];
  courses: Course[];
  loading: boolean;
  load: () => Promise<void>;
  notify: (text: string, danger?: boolean) => void;
  refresh: () => void | Promise<void>;
  open?: { id: string; page: number | null; n: number };
}) {
  const [courseFor, setCourseFor] = useState<string>('auto');
  const [kind, setKind] = useState<Kind>('auto');
  const [busy, setBusy] = useState<string | null>(null);
  const [outcomes, setOutcomes] = useState<Outcome[]>([]);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const [query, setQuery] = useState('');
  const [showCourse, setShowCourse] = useState<string>('all');
  const [showRole, setShowRole] = useState<string>('all');
  const [problemsOnly, setProblemsOnly] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const [viewing, setViewing] = useState<DocumentRow | null>(null);
  // Asked for from the search box: open that file, at the page the words were found on.
  const openedFor = useRef(0);
  useEffect(() => {
    if (!open || openedFor.current === open.n) return;
    const doc = documents.find((d) => d.id === open.id);
    if (!doc) return;
    openedFor.current = open.n;
    if (open.page !== null) {
      try {
        localStorage.setItem(`atlas.library.page.${doc.id}`, String(open.page));
      } catch {
        // it opens where it was left instead
      }
    }
    setViewing(null);
    window.setTimeout(() => setViewing(doc), 0);
  }, [open, documents]);

  const byId = useMemo(() => new Map(documents.map((d) => [d.id, d])), [documents]);
  const courseById = useMemo(() => new Map(courses.map((c) => [c.id, c])), [courses]);

  /** Why a file needs a look, if it does. */
  const problems = useCallback(
    (d: DocumentRow): string[] => {
      const out: string[] = [];
      if (d.sameFileAs) out.push(t('library.sameFileAs', { file: byId.get(d.sameFileAs)?.filename ?? t('library.another') }));
      if (documents.some((o) => o.id !== d.id && o.courseId === d.courseId && o.filename === d.filename && o.createdAt > d.createdAt)) out.push(t('library.olderCopy'));
      if (d.state === 'failed') out.push(t('library.unreadable'));
      if (!d.courseId) out.push(t('library.noCourseIssue'));
      else if (!d.role && !d.fromPhotos) out.push(t('library.roleNotSaid'));
      return out;
    },
    [byId, documents],
  );

  const shown = useMemo(() => {
    const q = query.trim().toLocaleLowerCase('tr');
    return documents.filter((d) => {
      if (showCourse !== 'all' && (showCourse === 'none' ? d.courseId !== null : d.courseId !== showCourse)) return false;
      if (showRole !== 'all' && (showRole === 'none' ? d.role !== null : d.role !== showRole)) return false;
      if (q && !d.filename.toLocaleLowerCase('tr').includes(q)) return false;
      if (problemsOnly && problems(d).length === 0) return false;
      return true;
    });
  }, [documents, problems, problemsOnly, query, showCourse, showRole]);

  const groups = useMemo(() => {
    const order = [...courses.map((c) => c.id), null];
    return order
      .map((id) => ({ id, course: id ? courseById.get(id) : undefined, docs: shown.filter((d) => d.courseId === id) }))
      .filter((g) => g.docs.length > 0);
  }, [courseById, courses, shown]);

  const problemCount = documents.filter((d) => problems(d).length > 0).length;

  // --- adding -----------------------------------------------------------------------------------

  const add = async (files: FileList | File[] | null) => {
    const list = files ? [...files] : [];
    if (list.length === 0) return;
    const results: Outcome[] = [];
    const roleToSet = kind === 'handwritten' ? 'student_notes' : kind !== 'auto' && kind !== 'photos' ? kind : null;
    try {
      if (kind === 'photos') {
        setBusy(tp('library.storing', list.length));
        const batch = await api.uploadCaptures(list);
        for (const f of batch.files) {
          if (f.outcome === 'queued' && f.captureId && courseFor !== 'auto' && courseFor !== 'none') {
            await api.assignCapture(f.captureId, courseFor).catch(() => undefined);
          }
          results.push({ filename: f.filename, ok: f.outcome === 'queued', text: f.outcome === 'queued' ? t('library.storedBackground') : serverText(f.why ?? f.outcome) });
        }
      } else {
        for (const file of list) {
          setBusy(`Reading ${file.name}…`);
          try {
            let documentId: string | null = null;
            let text = '';
            if (courseFor === 'auto') {
              const r = await api.intakeFile(file);
              documentId = r.documentId;
              text = r.courseTitle ? t('library.filedUnder', { course: r.courseTitle }) : serverText(r.reason);
            } else {
              const r = await api.importDocument(file, courseFor === 'none' ? null : courseFor);
              documentId = r.ingest.documentId;
              text = `added${courseFor === 'none' ? '' : ` to ${courseName(courseById.get(courseFor))}`}`;
            }
            if (documentId && roleToSet) {
              await api.setDocumentRole(documentId, roleToSet);
              text += ` as ${roleLabel(roleToSet).toLowerCase()}`;
            }
            if (documentId && kind === 'handwritten') await api.setHandwritten(documentId, true);
            results.push({ filename: file.name, ok: true, text });
          } catch (e) {
            results.push({ filename: file.name, ok: false, text: e instanceof ApiError ? e.message : String(e) });
          }
        }
      }
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    } finally {
      setBusy(null);
      setOutcomes(results);
      await load();
      void refresh();
    }
  };

  const act = async (work: () => Promise<unknown>, done?: string) => {
    try {
      await work();
      if (done) notify(done);
      await load();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    }
  };

  return (
    <>
      {viewing && <Viewer documents={documents} open={viewing} onClose={() => setViewing(null)} notify={notify} />}
      <Card title={t('library.add_files')}>
        <div className="row wrap" style={{ gap: 10, marginBottom: 10 }}>
          <label className="small">
            {t('library.course')}{' '}
            <select className="input" style={{ width: 'auto' }} value={courseFor} onChange={(e) => setCourseFor(e.target.value)}>
              <option value="auto">{t('library.let_atlas_work_it_out')}</option>
              {courses.map((c) => (
                <option key={c.id} value={c.id}>{courseName(c)}</option>
              ))}
              <option value="none">{t('library.no_course')}</option>
            </select>
          </label>
          <label className="small">
            {t('library.whatItIs')}{' '}
            <select className="input" style={{ width: 'auto' }} value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
              <option value="auto">{t('library.let_atlas_work_it_out')}</option>
              {ROLES.map((r) => (
                <option key={r.value} value={r.value}>{t(r.labelKey)}</option>
              ))}
              <option value="photos">{t('library.photos_of_class_notes_the')}</option>
              <option value="handwritten">{t('library.tabletNotes')}</option>
            </select>
          </label>
        </div>
        <p className="small muted" style={{ marginTop: 0 }}>{t('library.tabletHint')}</p>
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
            void add(e.dataTransfer.files);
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
            accept=".pdf,.docx,.pptx,.html,.htm,.txt,.md,.png,.jpg,.jpeg,.zip,.goodnotes,.note,.sdoc,.sdocx,.one,.heic,.heif"
            onChange={(e) => {
              void add(e.target.files);
              e.target.value = '';
            }}
          />
          {busy ? <span>{busy}</span> : (
            <>
              <strong>{t('library.drop_files_here_or_click')}</strong>
              <span className="small muted">{t('library.a_file_already_in_the')}</span>
            </>
          )}
        </div>
        {outcomes.length > 0 && (
          <div className="list" style={{ marginTop: 10 }}>
            {outcomes.map((o, i) => (
              <div key={i} className="list-row small">
                <span>{o.filename}</span>
                <div className="spacer" />
                <Pill tone={o.ok ? 'ok' : 'warn'}>{o.ok ? 'added' : t('library.not_added')}</Pill>
                <span className="muted" style={{ maxWidth: '55%' }}>{o.text}</span>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card title={t('library.yourFiles', { n: documents.length })}>
        <div className="row wrap" style={{ gap: 8, marginBottom: 10 }}>
          <input className="input" style={{ width: 220 }} placeholder={t('library.search_by_name')} value={query} onChange={(e) => setQuery(e.target.value)} />
          <select className="input" style={{ width: 'auto' }} value={showCourse} onChange={(e) => setShowCourse(e.target.value)}>
            <option value="all">{t('library.every_course')}</option>
            {courses.map((c) => (
              <option key={c.id} value={c.id}>{courseName(c)}</option>
            ))}
            <option value="none">{t('library.no_course')}</option>
          </select>
          <select className="input" style={{ width: 'auto' }} value={showRole} onChange={(e) => setShowRole(e.target.value)}>
            <option value="all">{t('library.every_kind')}</option>
            {ROLES.map((r) => (
              <option key={r.value} value={r.value}>{t(r.labelKey)}</option>
            ))}
            <option value="none">{t('library.not_said')}</option>
          </select>
          <label className="small row" style={{ gap: 4 }}>
            <input type="checkbox" checked={problemsOnly} onChange={(e) => setProblemsOnly(e.target.checked)} />
            {t('library.onlyNeedingLook')}{problemCount > 0 && <Pill tone="warn">{problemCount}</Pill>}
          </label>
        </div>

        {/* At a glance: every course and what it holds. */}
        <div className="library-summary">
          {[...courses, undefined].map((c) => {
            const docs = documents.filter((d) => d.courseId === (c?.id ?? null));
            if (docs.length === 0 && !c) return null;
            const counts = ROLES.map((r) => [t(r.labelKey), docs.filter((d) => d.role === r.value).length] as const).filter(([, n]) => n > 0);
            const photos = docs.filter((d) => d.fromPhotos && !d.role).length;
            return (
              <button key={c?.id ?? 'none'} className={`library-chip${showCourse === (c?.id ?? 'none') ? ' on' : ''}`} onClick={() => setShowCourse(showCourse === (c?.id ?? 'none') ? 'all' : (c?.id ?? 'none'))}>
                <strong>{c?.code ?? c?.title ?? t('library.no_course_2')}</strong>
                {c?.code && <span className="library-chip-title">{titleCase(c.title)}</span>}
                <span>{docs.length === 0 ? t('library.nothing_yet') : tp('library.count', docs.length)}</span>
                {counts.length > 0 && <span className="muted">{counts.map(([l, n]) => `${n} ${l.toLowerCase()}`).join(' · ')}</span>}
                {photos > 0 && <span className="muted">{tp('library.classPhotos', photos)}</span>}
              </button>
            );
          })}
        </div>

        {loading ? <Empty>{t('library.loading')}</Empty> : groups.length === 0 ? <Empty>{documents.length === 0 ? t('library.nothing_added_yet') : t('library.nothing_matches')}</Empty> : (
          groups.map((g) => {
            const key = g.id ?? 'none';
            const isFolded = folded.has(key);
            return (
              <div key={key} className="library-group">
                <button
                  className="library-group-head"
                  onClick={() => setFolded((f) => {
                    const next = new Set(f);
                    if (next.has(key)) next.delete(key);
                    else next.add(key);
                    return next;
                  })}
                >
                  {isFolded ? '▸' : '▾'} {courseName(g.course)} <span className="muted">· {g.docs.length}</span>
                </button>
                {!isFolded && (
                  <div className="list">
                    {g.docs.map((d) => {
                      const issues = problems(d);
                      return (
                        <div key={d.id} className="list-row library-row">
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <button className="library-name library-open" title={t('library.open_it')} onClick={() => setViewing(d)}>{d.filename}</button>
                            <div className="small muted">
                              {d.pageCount !== null ? `${t('library.pages', { n: d.pageCount })} · ` : ''}{kb(d.byteSize)}{t('library.addedTail', { date: new Date(d.createdAt).toLocaleDateString() })}
                              {d.fromPhotos ? t('library.came_in_with_the_class') : ''}
                              {d.state === 'needs_review' && !d.handwritten ? t('library.scanned_its_pages_are_read') : ''}
                              {d.handwritten ? t('library.handwrittenTail') : ''}
                            </div>
                            {issues.length > 0 && (
                              <div className="row wrap" style={{ gap: 4, marginTop: 4 }}>
                                {issues.map((i) => <Pill key={i} tone="warn">{i}</Pill>)}
                              </div>
                            )}
                          </div>
                          <select
                            className="input"
                            style={{ width: 'auto' }}
                            title={t('library.what_this_is_to_its')}
                            value={d.role ?? ''}
                            onChange={(e) => void act(() => api.setDocumentRole(d.id, (e.target.value || null) as DocumentRole | null))}
                          >
                            <option value="">{t('library.not_said')}</option>
                            {ROLES.map((r) => (
                              <option key={r.value} value={r.value}>{t(r.labelKey)}</option>
                            ))}
                          </select>
                          <select
                            className="input"
                            style={{ width: 'auto', maxWidth: 170 }}
                            title={t('library.move_it_to_another_course')}
                            value={d.courseId ?? ''}
                            onChange={(e) => void act(() => api.moveDocument(d.id, e.target.value || null), `${d.filename} moved.`)}
                          >
                            {courses.map((c) => (
                              <option key={c.id} value={c.id}>{courseName(c)}</option>
                            ))}
                            <option value="">{t('library.no_course')}</option>
                          </select>
                          {d.state !== 'failed' && (d.mime.includes('pdf') || d.mime.startsWith('image/')) && (
                            <label className="small row" style={{ gap: 4 }} title={t('library.handwrittenTitle')}>
                              <input type="checkbox" checked={d.handwritten === true} onChange={(e) => void act(() => api.setHandwritten(d.id, e.target.checked))} />
                              {t('library.handwritten')}
                            </label>
                          )}
                          {d.state === 'failed' && <Pill tone="danger">{t('library.failed')}</Pill>}
                          {d.state !== 'failed' && (
                            <button className="btn sm" onClick={() => setViewing(d)}>{t('library.open')}</button>
                          )}
                          {d.state !== 'failed' && (
                            <button className="btn sm ghost" title={t('share.thisFile')} onClick={() => shareThis({ ...(d.courseId ? { courseId: d.courseId } : {}), documents: [d.id] })}>
                              {t('share.button')}
                            </button>
                          )}
                          <button
                            className={`btn sm ${removing === d.id ? 'danger' : 'ghost'}`}
                            title={t('library.removes_the_file_from_atlas')}
                            onClick={() => {
                              if (removing !== d.id) {
                                setRemoving(d.id);
                                return;
                              }
                              setRemoving(null);
                              void act(() => api.removeDocument(d.id), `${d.filename} removed.`);
                            }}
                          >
                            {removing === d.id ? t('library.remove_it') : t('library.remove')}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })
        )}
      </Card>
    </>
  );
}
