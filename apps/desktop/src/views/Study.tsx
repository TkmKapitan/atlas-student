import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  api,
  ApiError,
  type AttemptResult,
  type DocumentRole,
  type DocumentRow,
  type Ladder,
  type MethodSuggestion,
  type MethodTrial,
  type NoteRow,
  type ReadingOption,
  type ReadingSourceRow,
  type StudyCheckRow,
  type StudyResultView,
  type StudySession,
  type TutorReply,
} from '../api.ts';
import { Card, Bar, Pill, Empty, pct } from '../ui.tsx';
import { Reader, type Rect } from '../reader.tsx';
import { RichEditor } from '../rich-editor.tsx';
import { CardEditor } from '../card-editor.tsx';
import type { CardDraft, CardRow } from '../api.ts';
import { PdfPage, renderPagePng } from '../pdf.tsx';
import { StudyMaterials } from './StudyMaterials.tsx';
import { FocusMusicCard } from './FocusMusic.tsx';
import { ConceptPrimer } from './ConceptPrimer.tsx';
import { MathText } from '../math.tsx';
import { TopicSummaryPane } from './TopicSummary.tsx';
import { t } from '../i18n.ts';

type Mastery = Awaited<ReturnType<typeof api.mastery>>;

const DIMENSIONS = ['recall', 'understanding', 'application', 'problem_solving', 'transfer', 'retention'] as const;

const LEVELS = [
  { value: 'foundational', label: 'Foundational' },
  { value: 'basic', label: 'Basic' },
  { value: 'intermediate', label: 'Intermediate' },
  { value: 'difficult', label: 'Difficult' },
  { value: 'very_difficult', label: 'Very difficult' },
  { value: 'exam', label: 'Exam level' },
  { value: 'extreme', label: 'Extreme' },
  { value: 'transfer', label: 'Transfer' },
] as const;

/**
 * Studying a topic: the reading, the notebook, the tutor, and then the check.
 *
 * This screen used to be a form. It asked the student to go and read something, somewhere, by
 * themselves, and then come back and grade themselves on a slider — which meant every number in
 * the system downstream of it rested on self-report, the one input a learning system cannot
 * check. Somebody who believes they understood the chapter grades themselves as having understood
 * the chapter, and the model agrees with them right up to the exam.
 *
 * So the whole thing happens here now. ATLAS opens the pages in the course's own books where the
 * topic is actually taught and says why it picked them. The notebook is the next pane along, and
 * a quote or a clip lands in it anchored to the page it came from. The tutor is a pane after that
 * and can be shut, because a panel that cannot be closed is a panel that is in the way.
 *
 * Then it asks. Questions at the rung the ladder is on, answered in writing, marked by the same
 * marker that marks exam papers, and recorded as evidence with the time each one actually took.
 * The mastery number that comes out the other end was produced by marking answers rather than by
 * a student dragging a slider about themselves.
 *
 * The old form is still here, at the bottom, behind a disclosure. Not everything can be checked
 * with generated questions — a proof worked through on paper is real study — and refusing to
 * record it because the machine could not mark it would be worse than trusting the student for
 * that one case, clearly labelled as what it is.
 */
export function Study({
  target, notify, refresh,
}: {
  target: { nodeId: string; taskId: string | null; title: string; mode?: 'read' | 'test' } | null;
  notify: (t: string, danger?: boolean) => void;
  refresh: () => Promise<void>;
}) {
  const [session, setSession] = useState<StudySession | null>(null);
  const [result, setResult] = useState<StudyResultView | null>(null);
  const [mastery, setMastery] = useState<Mastery | null>(null);
  const [method, setMethod] = useState<MethodSuggestion | null>(null);
  const [trial, setTrial] = useState<MethodTrial | null>(null);
  const [ladder, setLadder] = useState<Ladder | null>(null);
  const [documents, setDocuments] = useState<DocumentRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [starting, setStarting] = useState(false);

  const fail = useCallback(
    (e: unknown) => notify(e instanceof ApiError ? e.message : String(e), true),
    [notify],
  );

  /** Everything about the topic that is not the session itself. */
  const loadContext = useCallback(async () => {
    if (!target) return;
    const [m, suggestion, rung, docs] = await Promise.all([
      api.mastery(target.nodeId).catch(() => null),
      api.suggestMethod(target.nodeId).catch(() => null),
      api.ladder(target.nodeId).catch(() => null),
      api.documents().catch(() => [] as DocumentRow[]),
    ]);
    setMastery(m);
    setMethod(suggestion);
    setLadder(rung);
    setDocuments(docs.filter((d) => (d.pageCount ?? 0) > 0));
  }, [target]);

  useEffect(() => {
    setSession(null);
    setResult(null);
    setTrial(null);
    if (!target) return;

    setStarting(true);
    void (async () => {
      try {
        // Idempotent by design: pressing Study again on a topic resumes the session that is
        // already open rather than starting a second one alongside it.
        if (target.mode === 'test') {
          try {
            setSession(await api.startStudy(target.nodeId, target.taskId, 'test'));
            notify('Straight to the check. Pass it and the topic counts as learned; miss it and it goes back to reading.');
          } catch (e) {
            // The last check was failed: the reading comes first, and says so.
            notify(e instanceof ApiError ? e.message : String(e), true);
            setSession(await api.startStudy(target.nodeId, target.taskId, 'read'));
          }
        } else {
          setSession(await api.startStudy(target.nodeId, target.taskId));
        }
        await loadContext();
      } catch (e) {
        fail(e);
      } finally {
        setStarting(false);
      }
    })();
  }, [target, loadContext, fail]);

  if (!target) {
    return (
      <>
        <div className="page-head"><h1>Study</h1></div>
        <Card><Empty>Pick a task or a weak topic from Today to start studying.</Empty></Card>
      </>
    );
  }

  const reload = async () => {
    if (!session) return;
    try {
      setSession(await api.study(session.id));
    } catch (e) {
      fail(e);
    }
  };

  const startCheck = async (count: number) => {
    if (!session) return;
    setBusy(true);
    try {
      setSession(await api.beginCheck(session.id, count));
      notify('Answer in your own words. Partial credit is real — write the reasoning, not just the answer.');
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const handIn = async () => {
    if (!session) return;
    setBusy(true);
    try {
      const marked = await api.submitCheck(session.id);
      setResult(marked);
      setSession(marked.session);
      if (trial) {
        // The trial measured this study block, so it closes with it. A trial left open would
        // score whatever the student did next instead.
        await api.completeTrial(trial.id).catch(() => undefined);
        setTrial(null);
      }
      await loadContext();
      await refresh();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{target.title}</h1>
          <div className="page-sub">
            {session?.courseTitle ? `${session.courseTitle} · ` : ''}
            {session?.state === 'checking'
              ? 'Answering. The tutor is closed until this is marked.'
              : session?.state === 'done'
                ? 'Marked. What it says about you is below.'
                : 'Read it, write about it, then be checked on it.'}
          </div>
        </div>
        <div className="spacer" />
        {session && session.state !== 'done' && (
          <button
            className="btn small"
            disabled={busy}
            onClick={() => {
              void (async () => {
                try {
                  await api.abandonStudy(session.id);
                  setSession(await api.startStudy(target.nodeId, target.taskId));
                  notify('Session closed. It stays on the record as unfinished.');
                } catch (e) {
                  fail(e);
                }
              })();
            }}
          >
            Start over
          </button>
        )}
      </div>

      {starting && <Card><Empty>Finding where this is taught in your books…</Empty></Card>}

      {session?.gate?.state === 'reread' && session.state !== 'done' && (
        <div className="banner danger-banner">
          <strong>Not learned yet.</strong> {session.gate.reason ?? 'The last check was not passed.'} The check opens
          again once you have read the pages.
        </div>
      )}
      {session?.gate?.state === 'learned' && session.state === 'reading' && (
        <div className="banner">
          You passed this topic's check{session.gate.scorePct !== null ? ` (${Math.round(session.gate.scorePct * 100)}%)` : ''}. Reading it again is revision.
        </div>
      )}

      <FocusMusicCard notify={notify} />

      {ladder && <LadderCard ladder={ladder} />}

      {method && session?.state === 'reading' && (
        <MethodCard
          method={method}
          trial={trial}
          busy={busy}
          onStart={async () => {
            setBusy(true);
            try {
              setTrial(await api.startTrial(target.nodeId, method.method, target.taskId));
              notify(`Trying ${method.name}. How it goes will be measured, not assumed.`);
            } catch (e) {
              notify(e instanceof ApiError ? e.message : String(e), true);
            } finally {
              setBusy(false);
            }
          }}
        />
      )}

      {session?.state === 'reading' && (
        <ReadingRoom
          session={session}
          documents={documents}
          busy={busy}
          onChanged={setSession}
          onCheck={startCheck}
          notify={notify}
          fail={fail}
          reload={reload}
        />
      )}

      {session?.state === 'checking' && session.checkNote && (
        <div className="banner warn">
          <span>{session.checkNote}</span>
        </div>
      )}

      {session?.state === 'checking' && session.repeats > 0 && (
        <div className="banner warn row wrap">
          <span>
            {session.repeats === session.checks.length
              ? 'You have had all of these questions before.'
              : `${session.repeats} of these questions you have had before.`}{' '}
            New ones are written when the bank has none left.
          </span>
          <div className="spacer" />
          <button
            className="btn sm"
            disabled={busy}
            onClick={() => {
              void (async () => {
                try {
                  // This check closes unmarked; the next one draws questions not met before.
                  await api.abandonStudy(session.id);
                  setSession(await api.startStudy(target.nodeId, target.taskId, 'test'));
                } catch (e) {
                  fail(e);
                }
              })();
            }}
          >
            Ask me new ones
          </button>
        </div>
      )}

      {session?.state === 'checking' && (
        <CheckRoom session={session} documents={documents} busy={busy} onSubmit={handIn} notify={notify} fail={fail} />
      )}

      {session?.state === 'done' && (
        <MarkedPaper
          session={session}
          result={result}
          onAgain={() => {
            void (async () => {
              try {
                setResult(null);
                setSession(await api.startStudy(target.nodeId, target.taskId));
                await loadContext();
              } catch (e) {
                fail(e);
              }
            })();
          }}
        />
      )}

      <div className="grid cols-2" style={{ marginTop: 14 }}>
        <MasteryCard mastery={mastery} />
        <ByHand
          target={target}
          notify={notify}
          onRecorded={async () => {
            await loadContext();
            await refresh();
          }}
        />
      </div>
    </>
  );
}

// --- reading -----------------------------------------------------------------

const ROLE_LABEL: Readonly<Record<DocumentRole, string>> = {
  lecturer_notes: "Lecturer's notes",
  book: 'Book',
  student_notes: 'My notes',
  past_paper: 'Past paper',
  other: 'Other',
};

/** "2_week_two_notes.pdf" → "2 week two notes". */
const shortName = (filename: string): string => {
  const name = filename.replace(/\.pdf$/i, '').replace(/[_+]+/g, ' ').trim();
  return name.length > 42 ? `${name.slice(0, 40)}…` : name;
};

/**
 * Every document of the course that covers this topic, one click each: the lecturer's notes, the
 * book, the student's own. Choosing one opens it at its pages, keeps it for this topic, and makes
 * that kind of document the first one opened in this course from then on.
 */
function SourcePicker({
  session,
  onChanged,
  notify,
  fail,
}: {
  session: StudySession;
  onChanged: (s: StudySession) => void;
  notify: (t: string, danger?: boolean) => void;
  fail: (e: unknown) => void;
}) {
  const [sources, setSources] = useState<ReadingSourceRow[] | null>(null);
  const openKey = `${session.id}|${session.reading?.documentId ?? ''}|${session.reading?.firstPage ?? ''}`;

  useEffect(() => {
    let live = true;
    setSources(null);
    api
      .readingSources(session.id)
      .then((found) => { if (live) setSources(found); })
      .catch(() => { if (live) setSources([]); });
    return () => { live = false; };
    // Only when the session or the open reading changes, not on every render of the room.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openKey]);

  if (sources === null || !sources.some((s) => !s.current)) return null;

  const choose = async (source: ReadingSourceRow) => {
    try {
      onChanged(await api.chooseReading(session.id, { documentId: source.documentId, firstPage: source.firstPage, lastPage: source.lastPage }));
      notify(
        source.role && source.role !== 'book'
          ? `Reading ${ROLE_LABEL[source.role].toLowerCase()}. Other topics of this course open in them first from now on.`
          : 'Reading the book again for this topic.',
      );
    } catch (e) {
      fail(e);
    }
  };

  return (
    <div className="source-picker">
      <span className="small" style={{ color: 'var(--dim)' }}>Read it in</span>
      {sources.map((source) => (
        <button
          key={source.documentId}
          className={`source-chip${source.current ? ' current' : ''}`}
          disabled={source.current}
          title={source.why}
          onClick={() => void choose(source)}
        >
          <span className="source-role">{source.role ? ROLE_LABEL[source.role] : 'Document'}</span>
          <span>{shortName(source.filename)}</span>
          <span className="mono small">pp. {source.firstPage}–{source.lastPage}</span>
        </button>
      ))}
    </div>
  );
}

/**
 * The reading, the notebook and the tutor, side by side.
 *
 * Three panes rather than three screens because the whole point is not having to leave the page:
 * a student who has to navigate away to write about what they just read stops writing about what
 * they just read.
 */
function ReadingRoom({
  session,
  documents,
  busy,
  onChanged,
  onCheck,
  notify,
  fail,
  reload,
}: {
  session: StudySession;
  documents: DocumentRow[];
  busy: boolean;
  onChanged: (s: StudySession) => void;
  onCheck: (count: number) => Promise<void>;
  notify: (t: string, danger?: boolean) => void;
  fail: (e: unknown) => void;
  reload: () => Promise<void>;
}) {
  const [reading, setReading] = useState<DocumentRow | null>(null);
  const [page, setPage] = useState(1);
  const [side, setSide] = useState<'notes' | 'tutor' | 'class' | 'materials' | 'summary'>('notes');
  const [options, setOptions] = useState<ReadingOption[] | null>(null);
  const [count, setCount] = useState(4);
  const [note, setNote] = useState<NoteRow | null>(null);
  const noteInsert = useRef<((text: string) => void) | null>(null);
  const [clipRequest, setClipRequest] = useState(0);
  /** A flashcard being made from the page or the note: its back, and where it came from. */
  const [cardDraft, setCardDraft] = useState<CardDraft | null>(null);
  const [markedCard, setMarkedCard] = useState<CardRow | null>(null);
  const [marksVersion, setMarksVersion] = useState(0);
  const sentPages = useRef(new Set<string>());
  // Full screen: the page alone, the side panel opening over half the screen from the right.
  const [full, setFull] = useState(false);
  const [sideOpen, setSideOpen] = useState(false);
  // The split between the page and the side panel, dragged by the handle between them, and the
  // side panel's own zoom — both kept on this computer.
  const stored = (key: string, fallback: number, min: number, max: number): number => {
    try {
      const v = Number(localStorage.getItem(key));
      return Number.isFinite(v) && v >= min && v <= max ? v : fallback;
    } catch {
      return fallback;
    }
  };
  const [split, setSplit] = useState(() => stored('atlas.study.split', 57, 20, 85));
  const [sideZoom, setSideZoom] = useState(() => stored('atlas.study.sideZoom', 1, 0.6, 2));
  const keep = (key: string, value: number) => {
    try {
      localStorage.setItem(key, String(value));
    } catch {
      // not remembered
    }
  };
  const layoutRef = useRef<HTMLDivElement | null>(null);
  const startDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const layout = layoutRef.current;
    if (!layout) return;
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const box = layout.getBoundingClientRect();
      const pct = Math.min(85, Math.max(20, ((ev.clientX - box.left) / box.width) * 100));
      setSplit(Math.round(pct * 10) / 10);
    };
    const up = (ev: PointerEvent) => {
      handle.releasePointerCapture(ev.pointerId);
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      setSplit((current) => {
        keep('atlas.study.split', current);
        return current;
      });
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
  };
  const zoomSide = (next: number) => {
    const z = Math.round(Math.min(2, Math.max(0.6, next)) * 100) / 100;
    setSideZoom(z);
    keep('atlas.study.sideZoom', z);
  };
  const goFull = (on: boolean) => {
    setFull(on);
    setSideOpen(false);
    try {
      if (on && !document.fullscreenElement) void document.documentElement.requestFullscreen?.().catch(() => undefined);
      if (!on && document.fullscreenElement) void document.exitFullscreen?.().catch(() => undefined);
    } catch {
      // The window stays as it is; the page still fills it.
    }
  };
  useEffect(() => {
    if (!full) return;
    const key = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA)$/.test(target.tagName)) return;
      if (e.key === 'Escape') goFull(false);
    };
    // Leaving the system's full screen (F11, Esc) leaves ours too.
    const left = () => {
      if (!document.fullscreenElement) setFull(false);
    };
    window.addEventListener('keydown', key);
    document.addEventListener('fullscreenchange', left);
    return () => {
      window.removeEventListener('keydown', key);
      document.removeEventListener('fullscreenchange', left);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [full]);

  // Open the reader where the session says, once, and follow it if the student re-picks.
  /** The reading in order: several files when the week runs across them, else the one span. */
  const parts = useMemo(
    () =>
      session.reading
        ? (session.reading.parts && session.reading.parts.length > 0
            ? session.reading.parts
            : [{ documentId: session.reading.documentId, filename: session.reading.filename, firstPage: session.reading.firstPage, lastPage: session.reading.lastPage }])
        : [],
    [session.reading],
  );
  const inReading = (documentId: string | undefined): boolean => parts.some((p) => p.documentId === documentId);
  const partIndex = reading ? parts.findIndex((p) => p.documentId === reading.id) : -1;
  const openPart = useCallback(
    (index: number, at: 'start' | 'end' = 'start') => {
      const part = parts[index];
      const document = part ? documents.find((d) => d.id === part.documentId) : undefined;
      if (!part || !document) return;
      setReading(document);
      setPage(at === 'start' ? part.firstPage : part.lastPage);
    },
    [documents, parts],
  );

  useEffect(() => {
    if (!session.reading || parts.length === 0) return;
    // Where the student was in this session — which file and which page — if they were here before;
    // else the very beginning of the reading.
    let saved = '';
    try {
      saved = localStorage.getItem(`atlas.study.page.${session.id}`) ?? '';
    } catch {
      // the beginning, then
    }
    const [savedDoc, savedPage] = saved.includes(':') ? saved.split(':') : [parts[0]!.documentId, saved];
    const n = Number(savedPage);
    const document = documents.find((d) => d.id === savedDoc && inReading(savedDoc));
    if (document && Number.isInteger(n) && n >= 1) {
      setReading(document);
      setPage(n);
    } else {
      openPart(0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.reading, documents]);

  useEffect(() => {
    if (!reading || !inReading(reading.id)) return;
    try {
      localStorage.setItem(`atlas.study.page.${session.id}`, `${reading.id}:${page}`);
    } catch {
      // not remembered
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, reading, session.id, parts]);

  /** Append to the topic's note, creating it the first time something is sent to it. */
  const appendToNote = useCallback(
    async (text: string, anchor: { pageNo: number; kind: 'quote' | 'clip'; quote?: string; rect?: Rect; mediaAssetId?: string }) => {
      try {
        let target = note;
        if (!target) {
          const existing = await api.notes({ nodeId: session.nodeId });
          target = existing[0] ?? (await api.createNote({
            title: session.label,
            body: '',
            courseId: session.courseId,
            nodeId: session.nodeId,
          }));
          setNote(target);
        }

        const detail = await api.note(target.id);
        const body = detail.body.trimEnd();
        const saved = await api.updateNote(target.id, {
          body: `${body}${body.length > 0 ? '\n\n' : ''}${text}`,
        });
        setNote(saved);

        if (session.reading) {
          await api.anchorNote({
            noteId: target.id,
            documentId: session.reading.documentId,
            pageNo: anchor.pageNo,
            kind: anchor.kind,
            quote: anchor.quote ?? null,
            rect: anchor.rect ?? null,
            mediaAssetId: anchor.mediaAssetId ?? null,
          });
        }
      } catch (e) {
        fail(e);
      }
    },
    [fail, note, session.courseId, session.label, session.nodeId, session.reading],
  );

  return (
    <>
      {cardDraft && (
        <CardEditor
          draft={cardDraft}
          onClose={() => setCardDraft(null)}
          onSaved={() => {
            setMarksVersion((n) => n + 1);
            notify('Card added — it is in Cards, under this topic.');
          }}
          notify={notify}
        />
      )}
      {markedCard && (
        <CardEditor
          editing={markedCard}
          onClose={() => setMarkedCard(null)}
          onSaved={() => setMarksVersion((n) => n + 1)}
          onDeleted={() => {
            setMarkedCard(null);
            setMarksVersion((n) => n + 1);
          }}
          notify={notify}
        />
      )}
      <Card>
        <div className="row wrap">
          {session.reading ? (
            <>
              {session.reading.role && <Pill>{ROLE_LABEL[session.reading.role]}</Pill>}
              <strong>{parts.length > 1 ? `${parts.length} files` : session.reading.filename}</strong>
              {parts.length === 1 && (
                <Pill tone={session.reading.chosenBy === 'student' ? undefined : 'ok'}>
                  pages {session.reading.firstPage}–{session.reading.lastPage}
                </Pill>
              )}
              <span className="small" style={{ color: 'var(--dim)' }}>
                {session.reading.chosenBy === 'student' ? 'you chose these' : session.reading.why}
              </span>
              {parts.length > 1 && (
                <div className="reading-parts" style={{ flexBasis: '100%' }}>
                  <span className="small muted">Read in order:</span>
                  {parts.map((part, i) => (
                    <button
                      key={`${part.documentId}-${part.firstPage}`}
                      className={`reading-part${i === partIndex ? ' on' : ''}`}
                      title="Open this part"
                      onClick={() => openPart(i)}
                    >
                      {i + 1}. {part.filename} pp. {part.firstPage}–{part.lastPage}
                    </button>
                  ))}
                </div>
              )}
            </>
          ) : (
            <span className="small">
              <strong>No reading found.</strong> {session.readingNote}
            </span>
          )}
          <div className="spacer" />
          <span className="mono small" style={{ color: 'var(--dim)' }}>
            {session.minutesRead} min · {session.pagesRead} pages
          </span>
          <button
            className="btn small"
            onClick={() => {
              void (async () => {
                try {
                  setOptions(await api.readingOptions(session.id));
                } catch (e) {
                  fail(e);
                }
              })();
            }}
          >
            {session.reading ? 'Wrong pages?' : 'Look again'}
          </button>
        </div>

        <SourcePicker session={session} onChanged={onChanged} notify={notify} fail={fail} />

        {options !== null && (
          <div className="list" style={{ marginTop: 10 }}>
            {options.length === 0 ? (
              <Empty>Nothing else in this course's documents covers it either.</Empty>
            ) : (
              options.map((option) => (
                <button
                  key={`${option.documentId}-${option.firstPage}`}
                  className="list-row"
                  onClick={() => {
                    void (async () => {
                      try {
                        onChanged(
                          await api.chooseReading(session.id, {
                            documentId: option.documentId,
                            firstPage: option.firstPage,
                            lastPage: option.lastPage,
                          }),
                        );
                        setOptions(null);
                      } catch (e) {
                        fail(e);
                      }
                    })();
                  }}
                >
                  <span>{option.filename}</span>
                  <span className="mono small" style={{ marginLeft: 8 }}>
                    pp. {option.firstPage}–{option.lastPage}
                  </span>
                  <div className="spacer" />
                  <span className="small" style={{ color: 'var(--dim)' }}>{option.why}</span>
                </button>
              ))
            )}
            <div className="row">
              <span className="small" style={{ color: 'var(--dim)' }}>
                Or open any book from the reader's library and press <em>Use this page</em>.
              </span>
              <div className="spacer" />
              <button className="btn small" onClick={() => setOptions(null)}>Close</button>
            </div>
          </div>
        )}
      </Card>

      <div
        ref={layoutRef}
        className={`study-layout${full ? ' full' : ''}${full && !sideOpen ? ' side-closed' : ''}`}
        style={full && !sideOpen ? undefined : { gridTemplateColumns: `minmax(0, ${split}%) 10px minmax(0, 1fr)` }}
      >
        {full ? (
          <div className="full-controls">
            <button className="btn small" title={sideOpen ? 'Hide the side panel' : 'Notes, Ask, Class notes, Pages & links'} onClick={() => setSideOpen(!sideOpen)}>
              {sideOpen ? '›' : '‹'}
            </button>
            <button className="btn small" title="Leave full screen (Esc)" onClick={() => goFull(false)}>✕</button>
          </div>
        ) : null}
        <div className="study-reader">
          <Reader
            documents={documents}
            reading={reading}
            setReading={setReading}
            page={page}
            setPage={setPage}
            range={partIndex >= 0 ? { first: parts[partIndex]!.firstPage, last: parts[partIndex]!.lastPage } : null}
            continuation={
              partIndex >= 0
                ? {
                    next: parts[partIndex + 1] ? { label: `${parts[partIndex + 1]!.filename}, p. ${parts[partIndex + 1]!.firstPage}`, go: () => openPart(partIndex + 1) } : null,
                    previous: parts[partIndex - 1] ? { label: parts[partIndex - 1]!.filename, go: () => openPart(partIndex - 1, 'end') } : null,
                  }
                : undefined
            }
            onDwell={(pageNo, ms) => {
              // Fire and forget: a failed page-turn report is not worth interrupting reading for.
              void api.pageTurned(session.id, pageNo, ms).catch(() => undefined);
            }}
            onQuote={(quote) => void appendToNote(`> ${quote}\n>\n> — p. ${page}`, { pageNo: page, kind: 'quote', quote })}
            clipRequest={clipRequest}
            marksVersion={marksVersion}
            onEditCard={(cardId) => void api.card(cardId).then(setMarkedCard).catch(() => notify('That card could not be opened.', true))}
            onCard={(made) =>
              setCardDraft({
                back: made.kind === 'clip' ? `![clip](${api.clipUrl(made.mediaAssetId)})` : made.text,
                origin: made.kind === 'clip' ? 'clip' : 'quote',
                courseId: session.courseId,
                nodeId: session.nodeId,
                sourceDocumentId: made.documentId,
                sourcePage: made.page,
                sourceRect: made.kind === 'clip' ? made.rect : null,
                ...(made.kind === 'clip' && made.text ? { backText: made.text } : {}),
              })
            }
            onPageSeen={(pageNo) => {
              // The session's own document only, each page once a visit: read from its picture so
              // the tutor sees the mathematics the PDF's text layer garbles.
              if (!session.reading || !reading || !inReading(reading.id)) return;
              const key = `${reading.id}:${pageNo}`;
              if (sentPages.current.has(key)) return;
              sentPages.current.add(key);
              void renderPagePng(reading.id, pageNo)
                .then(async (blob) => {
                  if (!blob) return;
                  const bytes = new Uint8Array(await blob.arrayBuffer());
                  let binary = '';
                  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
                  await api.readPageImage(session.id, pageNo, btoa(binary));
                })
                .catch(() => sentPages.current.delete(key));
            }}
            onClip={(assetId, rect) => {
              const picture = `![clip](${api.clipUrl(assetId)})\n*p. ${page}*`;
              // Into the open note, at the cursor; otherwise onto the end of the topic's note.
              if (side === 'notes' && noteInsert.current) {
                noteInsert.current(picture);
                if (note && session.reading) {
                  void api.anchorNote({ noteId: note.id, documentId: session.reading.documentId, pageNo: page, kind: 'clip', quote: null, rect, mediaAssetId: assetId }).catch(() => undefined);
                }
              } else {
                void appendToNote(picture, { pageNo: page, kind: 'clip', rect, mediaAssetId: assetId });
              }
            }}
            notify={notify}
            fail={fail}
          />

          {reading && session.reading && !inReading(reading.id) && (
            <div className="row" style={{ marginTop: 8 }}>
              <button
                className="btn small primary"
                onClick={() => {
                  void (async () => {
                    try {
                      onChanged(
                        await api.chooseReading(session.id, {
                          documentId: reading.id,
                          firstPage: page,
                          lastPage: Math.min(reading.pageCount ?? page, page + 5),
                        }),
                      );
                      notify('Reading set to this book. ATLAS will remember that it had it wrong.');
                    } catch (e) {
                      fail(e);
                    }
                  })();
                }}
              >
                Use this page
              </button>
            </div>
          )}
        </div>

        <div className="split-handle" title="Drag to resize" onPointerDown={startDrag} onDoubleClick={() => { setSplit(57); keep('atlas.study.split', 57); }} />

        <div className="study-side">
          <div className="row small" style={{ marginBottom: 8 }}>
            <button className={`btn small${side === 'notes' ? ' primary' : ''}`} onClick={() => setSide('notes')}>
              Notes
            </button>
            <button className={`btn small${side === 'tutor' ? ' primary' : ''}`} onClick={() => setSide('tutor')}>
              Ask
            </button>
            <button className={`btn small${side === 'class' ? ' primary' : ''}`} onClick={() => setSide('class')}>
              Class notes
            </button>
            <button className={`btn small${side === 'materials' ? ' primary' : ''}`} onClick={() => setSide('materials')}>
              Pages &amp; links
            </button>
            <button className={`btn small${side === 'summary' ? ' primary' : ''}`} onClick={() => setSide('summary')}>
              {t('summary.tab')}
            </button>
            <div className="spacer" />
            <button className="btn small" title="Smaller" onClick={() => zoomSide(sideZoom - 0.1)}>A−</button>
            <button className="btn small" title="Larger" onClick={() => zoomSide(sideZoom + 0.1)}>A+</button>
            {!full && (
              <button className="btn small" title="Read the page in full screen (Esc leaves)" onClick={() => goFull(true)}>⛶ Full screen</button>
            )}
          </div>
          <div className="side-zoom" style={{ zoom: sideZoom, ['--side-zoom' as string]: sideZoom }}>

          {side === 'notes' ? (
            <NotePane
              session={session}
              note={note}
              setNote={setNote}
              fail={fail}
              insertRef={noteInsert}
              onClip={() => setClipRequest((n) => n + 1)}
              onMakeCard={(markdown) => setCardDraft({ back: markdown, origin: 'note', courseId: session.courseId, nodeId: session.nodeId })}
            />
          ) : side === 'tutor' ? (
            <TutorPane session={session} page={page} fail={fail} />
          ) : side === 'summary' ? (
            <TopicSummaryPane nodeId={session.nodeId} fail={fail} />
          ) : (
            <StudyMaterials
              nodeId={session.nodeId}
              view={side === 'class' ? 'class' : 'materials'}
              documents={documents}
              reading={reading}
              page={page}
              onOpenPages={(documentId, first) => {
                const doc = documents.find((d) => d.id === documentId) ?? null;
                if (doc) {
                  setReading(doc);
                  setPage(first);
                }
              }}
              notify={notify}
              fail={fail}
            />
          )}
          </div>
        </div>
      </div>

      <Card>
        <div className="row wrap">
          <div>
            <strong>Done reading?</strong>
            <div className="small" style={{ color: 'var(--dim)' }}>
              Questions at your current rung. Answered in writing, marked properly, and recorded as
              real evidence — this is what moves the mastery number, not a slider.
            </div>
          </div>
          <div className="spacer" />
          <label className="field" style={{ marginBottom: 0 }}>
            <select value={count} onChange={(e) => setCount(Number(e.target.value))}>
              {[2, 3, 4, 5, 6].map((n) => <option key={n} value={n}>{n} questions</option>)}
            </select>
          </label>
          <button
            className="btn primary"
            disabled={busy}
            onClick={() => {
              void (async () => {
                await onCheck(count);
                await reload();
              })();
            }}
          >
            {busy ? 'Preparing…' : 'Check me on this'}
          </button>
        </div>
      </Card>
    </>
  );
}

/**
 * The notebook for this topic.
 *
 * One note per topic by default, because the useful unit later is "everything written about
 * integrals" rather than a dated file. Saved on a debounce and again when the box loses focus:
 * a note that only saves on a button is a note that gets lost.
 */
function NotePane({
  session,
  note,
  setNote,
  fail,
  insertRef,
  onClip,
  onMakeCard,
}: {
  session: StudySession;
  note: NoteRow | null;
  setNote: (n: NoteRow | null) => void;
  fail: (e: unknown) => void;
  /** Filled here: how the reader puts a clip where the cursor is. */
  insertRef: { current: ((text: string) => void) | null };
  /** Ask the reader for one clip, the screenshot-tool way. */
  onClip: () => void;
  /** A flashcard from the selected part of the note. */
  onMakeCard: (markdown: string) => void;
}) {
  const [body, setBody] = useState('');
  const [saved, setSaved] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bodyRef = useRef(body);
  bodyRef.current = body;

  useEffect(() => {
    void (async () => {
      try {
        const existing = await api.notes({ nodeId: session.nodeId });
        const first = existing[0] ?? null;
        setNote(first);
        if (first) {
          const detail = await api.note(first.id);
          setBody(detail.body);
        }
      } catch (e) {
        fail(e);
      }
    })();
    // Only when the topic changes: reloading on every keystroke would fight the editor.
  }, [session.nodeId, setNote, fail]);

  // Follow the note when the reader appends a quote or a clip to it.
  useEffect(() => {
    if (!note) return;
    void (async () => {
      try {
        const detail = await api.note(note.id);
        setBody((current) => (current.length === 0 || detail.body.startsWith(current.trimEnd()) ? detail.body : current));
      } catch {
        // The editor keeps what the student typed; a failed refresh must never eat it.
      }
    })();
  }, [note]);

  const save = useCallback(
    async (text: string) => {
      try {
        let target = note;
        if (!target) {
          target = await api.createNote({
            title: session.label,
            body: text,
            courseId: session.courseId,
            nodeId: session.nodeId,
          });
          setNote(target);
        } else {
          await api.updateNote(target.id, { body: text });
        }
        setSaved(new Date().toLocaleTimeString());
      } catch (e) {
        fail(e);
      }
    },
    [fail, note, session.courseId, session.label, session.nodeId, setNote],
  );

  const onType = (text: string) => {
    bodyRef.current = text;
    setBody(text);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(text), 1200);
  };

  return (
    <Card title="Notes">
      {/* A clip from the page lands where the cursor was in the note, on a line of its own. */}
      <RichEditor
        value={body}
        onChange={onType}
        onMakeCard={onMakeCard}
        onBlur={() => {
          if (timer.current) clearTimeout(timer.current);
          // Nothing written and no note yet: leaving the box is not a reason to make one.
          if (note || bodyRef.current.trim()) void save(bodyRef.current);
        }}
        insertRef={insertRef}
        fail={fail}
        placeholder="What this section actually says, in your words. Select text on the page and press Send selection to quote it, or press ✂ Clip and drag a box on the page to put a picture of it here."
      >
        <button title="Clip a region of the page into the note, at the cursor" onClick={onClip}>✂ Clip</button>
      </RichEditor>
      <div className="row small" style={{ color: 'var(--dim)' }}>
        <span>
          {note ? `Saved to "${note.title}"` : 'A note is created the first time you type.'}
        </span>
        <div className="spacer" />
        {saved && <span className="mono">saved {saved}</span>}
      </div>
    </Card>
  );
}

/**
 * The tutor: a knowledgeable assistant, with the page in front of the student as its context.
 *
 * Kept per topic on this computer, so leaving the tab, turning the page or coming back tomorrow
 * does not wipe what was asked: the questions asked on the open page come first, the rest of the
 * topic's conversation below them. The last few exchanges travel with each new question, so a
 * follow-up — "is that right?", "and for y''?" — is understood.
 */
/** The tutor's marker between "how to start" and the worked solution of an exercise nobody tried yet. */
const FULL_SOLUTION = /\n?\s*-{2,}\s*full solution\s*-{2,}\s*\n?/i;

/**
 * An answer, with a worked solution kept one click away when the tutor gave a first step before
 * it: reading a solution feels like learning and is not; trying the first step is.
 */
function TutorAnswerText({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const cut = FULL_SOLUTION.exec(text);
  if (!cut || cut.index < 20) return <div className="tutor-a"><MathText text={text.replace(FULL_SOLUTION, '\n\n')} /></div>;
  const first = text.slice(0, cut.index).trim();
  const rest = text.slice(cut.index + cut[0].length).trim();
  return (
    <div className="tutor-a">
      <MathText text={first} />
      {open ? (
        <div className="tutor-solution"><MathText text={rest} /></div>
      ) : (
        <button className="btn sm tutor-reveal" onClick={() => setOpen(true)} title="Try the first step on paper before opening it">
          I have tried — show the full solution
        </button>
      )}
    </div>
  );
}

interface TutorTurn {
  readonly q: string;
  readonly a: TutorReply;
  readonly page: number;
  readonly at: string;
}

const TUTOR_KEEP = 80;
const tutorKey = (nodeId: string): string => `atlas.tutor.${nodeId}`;

function loadTurns(nodeId: string): TutorTurn[] {
  try {
    // Session storage: a conversation about the student's work is not left on disk, unencrypted,
    // after the window closes.
    const parsed = JSON.parse(sessionStorage.getItem(tutorKey(nodeId)) ?? '[]') as unknown;
    return Array.isArray(parsed) ? (parsed as TutorTurn[]).filter((t) => typeof t?.q === 'string' && typeof t?.a?.answer === 'string') : [];
  } catch {
    return [];
  }
}

function saveTurns(nodeId: string, turns: readonly TutorTurn[]): void {
  try {
    sessionStorage.setItem(tutorKey(nodeId), JSON.stringify(turns.slice(-TUTOR_KEEP)));
  } catch {
    // Not kept; the conversation still works for this visit.
  }
}

/**
 * Questions on their way to the tutor, kept outside the pane: switching to Notes while the answer
 * is being written unmounts the pane, and the answer must still arrive and be kept when it does.
 */
const pendingAsks = new Map<string, { q: string; page: number }>();
const failedAsks = new Map<string, string>();
const askListeners = new Set<() => void>();
const askChanged = () => askListeners.forEach((listener) => listener());

function sendAsk(sessionId: string, nodeId: string, q: string, page: number, onError: (e: unknown) => void): void {
  if (pendingAsks.has(nodeId)) return;
  pendingAsks.set(nodeId, { q, page });
  failedAsks.delete(nodeId);
  askChanged();
  // Cut to what the tutor reads of each turn anyway: a long answer must never make the next
  // question too big to send.
  const history = loadTurns(nodeId).slice(-6).map((t) => ({ q: t.q.slice(0, 2000), a: t.a.answer.slice(0, 4000) }));
  void api
    .askTutor(sessionId, q, page, history)
    .then((answer) => {
      // Read again: the list may have changed (cleared, another topic) while this was waiting.
      saveTurns(nodeId, [...loadTurns(nodeId), { q, a: answer, page, at: new Date().toISOString() }]);
    })
    .catch((e: unknown) => {
      failedAsks.set(nodeId, q);
      onError(e);
    })
    .finally(() => {
      pendingAsks.delete(nodeId);
      askChanged();
    });
}

function TutorPane({
  session,
  page,
  fail,
}: {
  session: StudySession;
  page: number;
  fail: (e: unknown) => void;
}) {
  const [question, setQuestion] = useState('');
  const [turns, setTurns] = useState<TutorTurn[]>(() => loadTurns(session.nodeId));
  const [asking, setAsking] = useState<string | null>(() => pendingAsks.get(session.nodeId)?.q ?? null);
  const [showRest, setShowRest] = useState(false);
  const endRef = useRef<HTMLDivElement | null>(null);

  // Follow the questions in flight, including one sent before this pane was last open.
  useEffect(() => {
    const sync = () => {
      setTurns(loadTurns(session.nodeId));
      const pending = pendingAsks.get(session.nodeId)?.q ?? null;
      setAsking((was) => {
        if (was !== null && pending === null) setTimeout(() => endRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' }), 50);
        return pending;
      });
      const failed = failedAsks.get(session.nodeId);
      if (failed !== undefined) {
        failedAsks.delete(session.nodeId);
        setQuestion((current) => current || failed);
      }
    };
    sync();
    askListeners.add(sync);
    return () => {
      askListeners.delete(sync);
    };
  }, [session.nodeId]);

  const ask = () => {
    const text = question.trim();
    if (text.length === 0 || asking) return;
    setQuestion('');
    sendAsk(session.id, session.nodeId, text, page, fail);
  };

  const here = turns.filter((t) => t.page === page);
  const elsewhere = turns.filter((t) => t.page !== page);

  const bubble = (turn: TutorTurn, i: number) => (
    <div key={`${turn.at}-${i}`} className="tutor-turn">
      <div className="tutor-q">{turn.q}</div>
      <TutorAnswerText text={turn.a.answer} />
      <div className="tutor-meta">
        {turn.a.pointsAt && <span className="tutor-from">↳ {turn.a.pointsAt}</span>}
        <div className="spacer" />
        <span>{turn.a.ranLocally ? 'this machine' : 'cloud'}{turn.a.model ? ` · ${turn.a.model.split('/').pop()?.replace(/:free$/, '')}` : ''}</span>
        <span className="mono">p. {turn.page}</span>
      </div>
    </div>
  );

  return (
    <Card title="Ask">
      <div className="tutor-thread">
        {here.length === 0 && !asking && (
          <p className="small" style={{ color: 'var(--dim)', margin: 0 }}>
            Ask anything about this page or the topic — a definition, why a step holds, an example, whether your own
            reasoning is right. The page is sent along as context; the answer is not limited to it.
          </p>
        )}
        {here.map(bubble)}
        {asking && (
          <div className="tutor-turn">
            <div className="tutor-q">{asking}</div>
            <div className="tutor-a" style={{ color: 'var(--dim)' }}>Thinking…</div>
          </div>
        )}
        <div ref={endRef} />
        {elsewhere.length > 0 && (
          <div className="tutor-rest">
            <button className="btn sm ghost" onClick={() => setShowRest(!showRest)}>
              {showRest ? '▾' : '▸'} Earlier in this topic ({elsewhere.length})
            </button>
            {showRest && [...elsewhere].reverse().map(bubble)}
          </div>
        )}
      </div>

      <div className="tutor-ask">
        <textarea
          rows={2}
          value={question}
          maxLength={2000}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void ask();
            }
          }}
          placeholder="Ask about this page…  (Enter to send, Shift+Enter for a new line)"
        />
        <button className="btn primary" disabled={asking !== null || question.trim().length === 0} onClick={() => void ask()}>
          {asking ? '…' : 'Ask'}
        </button>
      </div>
      {turns.length > 0 && (
        <div className="row small" style={{ color: 'var(--dim)', marginTop: 6 }}>
          <span>Kept on this computer, for this topic.</span>
          <div className="spacer" />
          <button
            className="btn sm ghost"
            onClick={() => {
              setTurns([]);
              saveTurns(session.nodeId, []);
            }}
          >
            Clear
          </button>
        </div>
      )}
    </Card>
  );
}

// --- the check ---------------------------------------------------------------

/**
 * Answering.
 *
 * Confidence is asked per question and before the mark is known, which is the only moment it
 * means anything: afterwards it is a memory of a feeling, and what ATLAS is looking for —
 * confidently wrong — cannot be reconstructed from the answer alone.
 */
function CheckRoom({
  session,
  documents,
  busy,
  onSubmit,
  notify,
  fail,
}: {
  session: StudySession;
  documents: DocumentRow[];
  busy: boolean;
  onSubmit: () => Promise<void>;
  notify: (t: string, danger?: boolean) => void;
  fail: (e: unknown) => void;
}) {
  const [answers, setAnswers] = useState<Record<number, string>>(() =>
    Object.fromEntries(session.checks.map((c) => [c.ord, c.responseText ?? ''])),
  );
  const [confidence, setConfidence] = useState<Record<number, number>>(() =>
    Object.fromEntries(session.checks.map((c) => [c.ord, c.selfConfidence ?? 0.6])),
  );
  // A multiple-choice question is answered by its options — as many as the student thinks are right.
  const [chosen, setChosen] = useState<Record<number, string[]>>(() =>
    Object.fromEntries(session.checks.map((c) => [c.ord, [...c.optionIds]])),
  );
  const isChoice = (check: StudyCheckRow) => check.kind === 'mcq' && check.options.length > 0;
  // A true-or-false block: a verdict on every statement.
  const [verdicts, setVerdicts] = useState<Record<number, Record<string, boolean>>>(() =>
    Object.fromEntries(session.checks.map((c) => [c.ord, { ...c.verdicts }])),
  );
  const isBlock = (check: StudyCheckRow) => check.kind === 'true_false' && check.options.length > 0;

  const store = async (
    check: StudyCheckRow,
    optionIds: string[] = chosen[check.ord] ?? [],
    said: Record<string, boolean> = verdicts[check.ord] ?? {},
  ) => {
    try {
      await api.answerCheck(session.id, {
        ord: check.ord,
        responseText: answers[check.ord] ?? '',
        ...(isChoice(check) ? { optionIds } : {}),
        ...(isBlock(check) ? { verdicts: said } : {}),
        selfConfidence: confidence[check.ord] ?? 0.6,
      });
    } catch (e) {
      fail(e);
    }
  };

  const unanswered = session.checks.filter((c) =>
    isBlock(c)
      ? Object.keys(verdicts[c.ord] ?? {}).length === 0
      : isChoice(c) ? (chosen[c.ord] ?? []).length === 0 : (answers[c.ord] ?? '').trim().length === 0,
  ).length;
  // The ideas the questions rest on come first: checked, or taught, before any question is shown.
  const [primed, setPrimed] = useState(session.courseId === null);

  // The check opens at its top — the first question, the cursor in its answer — not wherever the
  // page had been scrolled to while reading, which left the student at the last question.
  const topRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const top = topRef.current;
    if (!top) return;
    top.scrollIntoView({ block: 'start' });
    if (primed) {
      requestAnimationFrame(() =>
        top.parentElement?.querySelector<HTMLElement>('textarea, input[type="text"]')?.focus({ preventScroll: true }),
      );
    }
  }, [primed]);

  if (!primed && session.courseId !== null) {
    return (
      <>
      <div ref={topRef} />
      <ConceptPrimer
        courseId={session.courseId}
        questionIds={session.checks.map((c) => c.questionId)}
        onReady={() => setPrimed(true)}
        notify={notify}
      />
      </>
    );
  }

  return (
    <>
      <div ref={topRef} />
      {session.checks.map((check) => (
        <Card key={check.ord} title={`Question ${check.ord} of ${session.checks.length}`}>
          <div className="row wrap" style={{ marginBottom: 8 }}>
            <Pill>{check.level.replace('_', ' ')}</Pill>
            {check.fromBook && <Pill tone="ok">from your book · p. {check.fromBook.page}</Pill>}
            <span className="mono small" style={{ color: 'var(--dim)' }}>~{check.estMinutes} min</span>
          </div>

          <p style={{ whiteSpace: 'pre-wrap', marginTop: 0 }}><MathText question text={check.prompt} /></p>

          {check.fromBook && <BookPage from={check.fromBook} documents={documents} notify={notify} />}

          {isBlock(check) ? (
            <div className="tf-block">
              <span className="small" style={{ color: 'var(--dim)' }}>
                Each statement is worth 2 points. They are edge cases — look for the counterexample before you say true.
              </span>
              {check.options.map((statement, i) => {
                const said = verdicts[check.ord]?.[statement.id];
                const judge = (value: boolean) => {
                  const next = { ...(verdicts[check.ord] ?? {}), [statement.id]: value };
                  setVerdicts({ ...verdicts, [check.ord]: next });
                  void store(check, undefined, next);
                };
                return (
                  <div key={statement.id} className="tf-row">
                    <span className="mono small tf-n">{i + 1}.</span>
                    <span className="tf-text"><MathText text={statement.text} /></span>
                    <span className="tf-buttons">
                      <button className={`choice${said === true ? ' on' : ''}`} aria-pressed={said === true} onClick={() => judge(true)}>True</button>
                      <button className={`choice${said === false ? ' on' : ''}`} aria-pressed={said === false} onClick={() => judge(false)}>False</button>
                    </span>
                  </div>
                );
              })}
            </div>
          ) : isChoice(check) ? (
            <div className="grid" style={{ gap: 8, marginBottom: 12 }}>
              <span className="small" style={{ color: 'var(--dim)' }}>
                Choose every option you think is right. Each wrong one cancels a right one.
              </span>
              {check.options.map((option) => {
                const on = (chosen[check.ord] ?? []).includes(option.id);
                return (
                  <button
                    key={option.id}
                    className={`choice${on ? ' on' : ''}`}
                    aria-pressed={on}
                    onClick={() => {
                      const now = chosen[check.ord] ?? [];
                      const next = on ? now.filter((id) => id !== option.id) : [...now, option.id];
                      setChosen({ ...chosen, [check.ord]: next });
                      void store(check, next);
                    }}
                  >
                    <span className="choice-box" aria-hidden="true">{on ? '☑' : '☐'}</span> <MathText text={option.text} />
                  </button>
                );
              })}
            </div>
          ) : (
          <label className="field">
            Your answer
            <textarea
              rows={6}
              value={answers[check.ord] ?? ''}
              maxLength={20_000}
              onChange={(e) => setAnswers({ ...answers, [check.ord]: e.target.value })}
              onBlur={() => void store(check)}
              placeholder="Work it through. Partial credit is given for correct reasoning that lands on the wrong answer, so write the steps."
            />
          </label>
          )}

          <label className="field">
            How sure are you? <strong className="mono">{pct(confidence[check.ord] ?? 0.6)}</strong>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={confidence[check.ord] ?? 0.6}
              onChange={(e) => setConfidence({ ...confidence, [check.ord]: Number(e.target.value) })}
              onMouseUp={() => void store(check)}
            />
            <span className="small" style={{ color: 'var(--dim)' }}>
              Asked before you see the mark, because that is the only point at which it means
              anything. Confidently wrong is the state that does the damage in an exam.
            </span>
          </label>
        </Card>
      ))}

      <Card>
        <div className="row wrap">
          <span className="small" style={{ color: 'var(--dim)' }}>
            {unanswered === 0
              ? 'All answered.'
              : `${unanswered} left blank — a blank is marked as nought, which is fair but not useful.`}
          </span>
          <div className="spacer" />
          <button
            className="btn primary"
            disabled={busy}
            onClick={() => {
              void (async () => {
                // Flush every box before handing in: a blur that never happened would otherwise
                // lose the answer the student is looking at.
                for (const check of session.checks) await store(check);
                await onSubmit();
                notify('Marked.');
              })();
            }}
          >
            {busy ? 'Marking…' : 'Hand it in'}
          </button>
        </div>
      </Card>
    </>
  );
}

/**
 * The page an exercise is printed on, shown on request.
 *
 * Closed by default and opened per question, because it is only sometimes needed and always
 * expensive: a page render is a real PDF render. It is needed at all because a text layer is not
 * the page — it loses figures, it mangles the occasional symbol, and an exercise that refers to
 * "the graph above" is unanswerable without looking at the graph above.
 *
 * This is not a way to look up the answer. Textbooks print their exercises in one place and their
 * answers, if at all, at the back — so what opening this shows is the problem, exactly as it was
 * set.
 */
export function BookPage({
  from,
  documents,
  notify,
}: {
  from: { documentId: string; page: number };
  documents: DocumentRow[];
  notify: (t: string, danger?: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const document = documents.find((d) => d.id === from.documentId) ?? null;
  const isPdf = document !== null && /pdf/i.test(document.mime);

  const onError = useCallback(
    (message: string) => notify(`That page would not render: ${message}`, true),
    [notify],
  );

  return (
    <div style={{ marginBottom: 12 }}>
      <button className="btn small" onClick={() => setOpen(!open)}>
        {open ? 'Hide the page' : `Show page ${from.page}`}
      </button>

      {open && (
        <div className="page-canvas" style={{ marginTop: 8 }}>
          {isPdf ? (
            <PdfPage documentId={from.documentId} pageNo={from.page} canvasRef={canvasRef} onError={onError} />
          ) : (
            <img src={api.pageImageUrl(from.documentId, from.page)} alt={`Page ${from.page}`} draggable={false} />
          )}
        </div>
      )}
    </div>
  );
}

// --- the marked paper --------------------------------------------------------

function MarkedPaper({
  session,
  result,
  onAgain,
}: {
  session: StudySession;
  result: StudyResultView | null;
  onAgain: () => void;
}) {
  const delta = result ? result.masteryAfter - result.masteryBefore : 0;

  return (
    <>
      {result?.gate && (
        <div className={`banner${result.gate.passed ? '' : ' danger-banner'}`}>
          <strong>{result.gate.passed ? 'Learned.' : 'Not learned yet.'}</strong> {result.gate.reason}
        </div>
      )}
      <Card title="How that went">
        <div className="row wrap" style={{ gap: 18, marginBottom: 10 }}>
          <div>
            <div className="stat">
              {session.score === null ? '—' : `${Math.round(session.score * 10) / 10}/${session.outOf}`}
            </div>
            <div className="stat-sub">marked</div>
          </div>
          {result && (
            <>
              <div>
                <div className="stat" style={{ fontSize: 22, color: delta >= 0 ? 'var(--ok)' : 'var(--danger)' }}>
                  {delta >= 0 ? '+' : ''}{pct(delta)}
                </div>
                <div className="stat-sub">mastery</div>
              </div>
              <div>
                <div className="stat" style={{ fontSize: 22 }}>+{result.xpAwarded}</div>
                <div className="stat-sub">XP</div>
              </div>
            </>
          )}
          <div className="spacer" />
          <span className="mono small" style={{ color: 'var(--dim)' }}>
            {session.minutesRead} min reading · {session.pagesRead} pages
          </span>
          <button className="btn" onClick={onAgain}>Study it again</button>
        </div>

        {session.verdict && <p style={{ marginBottom: 0 }}>{session.verdict}</p>}

        {result?.repairOpened && (
          <div className="banner danger" style={{ marginTop: 10 }}>
            <strong>Foundations first.</strong> This topic is blocked by a weaker prerequisite, so
            ATLAS has paused new work here and scheduled a repair sequence. Continuing would be
            building on sand.
          </div>
        )}

        {result?.stage && result.stage.moved !== 'held' && (
          <div className={`banner ${result.stage.moved === 'advanced' ? 'ok' : 'warn'}`} style={{ marginTop: 10 }}>
            The ladder {result.stage.moved}: next time you will be asked{' '}
            {result.stage.targetLevel.replace('_', ' ')} questions. {result.stage.reason}
          </div>
        )}
      </Card>

      {session.checks.map((check) => (
        <Card key={check.ord} title={`Question ${check.ord}`}>
          <div className="row wrap" style={{ marginBottom: 8 }}>
            {check.score === null ? (
              <Pill tone="warn">not marked</Pill>
            ) : (
              <Pill tone={check.score >= 0.99 ? 'ok' : check.score >= 0.5 ? 'warn' : 'danger'}>
                {pct(check.score)}
              </Pill>
            )}
            {check.fromBook && <Pill tone="ok">from your book · p. {check.fromBook.page}</Pill>}
            {check.gradedBy && (
              <span className="small" style={{ color: 'var(--dim)' }}>
                {check.gradedBy === 'ai_unkeyed'
                  ? 'marked by working the problem — your book prints no answer here, so this counts for less'
                  : `marked by ${check.gradedBy}`}
              </span>
            )}
            {check.selfConfidence !== null && check.score !== null && check.selfConfidence >= 0.7 && check.score < 0.5 && (
              <Pill tone="danger">you were sure about this one</Pill>
            )}
          </div>

          <p style={{ whiteSpace: 'pre-wrap', marginTop: 0 }}><MathText question text={check.prompt} /></p>

          <div className="small" style={{ color: 'var(--dim)' }}>You wrote</div>
          {check.kind === 'true_false' && check.options.length > 0 ? (
            <ol className="small" style={{ marginTop: 4 }}>
              {check.options.map((statement) => (
                <li key={statement.id}>
                  <MathText text={statement.text} /> — <strong>
                    {check.verdicts[statement.id] === undefined ? 'no answer' : check.verdicts[statement.id] ? 'true' : 'false'}
                  </strong>
                </li>
              ))}
            </ol>
          ) : (
          <p style={{ whiteSpace: 'pre-wrap', marginTop: 4 }}>
            {(check.kind === 'mcq' ? check.options.filter((o) => check.optionIds.includes(o.id)).map((o) => o.text).join(' · ') : null) || check.responseText
              ? <MathText text={(check.kind === 'mcq' ? check.options.filter((o) => check.optionIds.includes(o.id)).map((o) => o.text).join(' · ') : null) || check.responseText || ''} />
              : <em>nothing</em>}
          </p>
          )}

          {check.graderNote && (
            <div className="banner" style={{ marginBottom: 10 }}><MathText text={check.graderNote} /></div>
          )}

          {check.answerKey && (
            <>
              <div className="small" style={{ color: 'var(--dim)' }}>The answer</div>
              <p style={{ whiteSpace: 'pre-wrap', marginTop: 4 }}><MathText text={check.answerKey} /></p>
            </>
          )}

          {check.expectedSteps.length > 0 && (
            <ol className="small">
              {check.expectedSteps.map((step, i) => (
                <li key={i} style={check.missedStep === i + 1 ? { color: 'var(--danger)' } : undefined}>
                  <MathText text={step} />
                  {check.missedStep === i + 1 && <strong> ← this is where it went wrong</strong>}
                </li>
              ))}
            </ol>
          )}
        </Card>
      ))}
    </>
  );
}

// --- the parts that were already here ----------------------------------------

function MasteryCard({ mastery }: { mastery: Mastery | null }) {
  return (
    <Card title="Measured mastery">
      {!mastery ? (
        <Empty>No measurements yet for this topic.</Empty>
      ) : (
        <>
          <div className="row" style={{ marginBottom: 12 }}>
            <div className="stat">{pct(mastery.composite)}</div>
            <div className="spacer" />
            {mastery.integrityFlag === 'anomalous' && <Pill tone="warn">unusually fast run</Pill>}
          </div>

          <div className="dims">
            {DIMENSIONS.map((d) => (
              <div className="dim-row" key={d}>
                <span className="muted small">{d.replace('_', ' ')}</span>
                <Bar value={mastery.dimensions[d] ?? 0} />
                <span className="mono small" style={{ textAlign: 'right' }}>
                  {pct(mastery.dimensions[d] ?? 0)}
                </span>
              </div>
            ))}
          </div>

          <p className="small muted" style={{ marginTop: 14, marginBottom: 0 }}>
            Backed by <strong>{mastery.effectiveEvidence.toFixed(1)}</strong> effective evidence
            from {mastery.evidenceCount} attempts. The composite is deliberately capped until
            there is enough of it — one correct answer can never mean mastery.
          </p>
        </>
      )}
    </Card>
  );
}

/**
 * The old form, kept and demoted.
 *
 * Not everything can be checked with generated questions: a proof worked through on paper is real
 * study, and refusing to record it because the machine could not mark it would be worse than
 * trusting the student for that one case. It is labelled as self-marked, and the mastery engine
 * already weights self-marked evidence below a marked answer — so it counts, and it counts less.
 */
function ByHand({
  target,
  notify,
  onRecorded,
}: {
  target: { nodeId: string; taskId: string | null };
  notify: (t: string, danger?: boolean) => void;
  onRecorded: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<AttemptResult | null>(null);
  const [score, setScore] = useState(1);
  const [level, setLevel] = useState<string>('intermediate');
  const [dimension, setDimension] = useState<string>('application');
  const [minutes, setMinutes] = useState(5);
  const [selfConfidence, setSelfConfidence] = useState(0.7);
  const [notes, setNotes] = useState('');

  if (!open) {
    return (
      <Card title="Studied it another way?">
        <p className="small" style={{ marginTop: 0 }}>
          Worked through a problem sheet on paper, or read something ATLAS does not have? Record it
          by hand. It counts for less than a marked answer, because it is your own judgement of
          your own work — which is exactly what the check above exists to replace.
        </p>
        <button className="btn small" onClick={() => setOpen(true)}>Record it by hand</button>
      </Card>
    );
  }

  const submit = async () => {
    setBusy(true);
    try {
      const r = await api.recordAttempt({
        nodeId: target.nodeId,
        ...(target.taskId ? { taskId: target.taskId } : {}),
        mode: 'practice',
        level,
        dimension,
        score,
        finalAnswerCorrect: score >= 0.99,
        durationMs: Math.max(1000, Math.round(minutes * 60_000)),
        expectedMs: 300_000,
        // Self-marked: weaker evidence than a marked answer, and weighted as such downstream.
        confidence: 0.6,
        selfConfidence,
        ...(notes.trim() ? { responseText: notes.trim() } : {}),
      });
      setResult(r);
      setNotes('');
      await onRecorded();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="Record an attempt by hand">
      <div className="grid cols-2">
        <label className="field">
          Difficulty attempted
          <select value={level} onChange={(e) => setLevel(e.target.value)}>
            {LEVELS.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
          </select>
        </label>
        <label className="field">
          What it tested
          <select value={dimension} onChange={(e) => setDimension(e.target.value)}>
            {DIMENSIONS.map((d) => <option key={d} value={d}>{d.replace('_', ' ')}</option>)}
          </select>
        </label>
      </div>

      <label className="field">
        How did it go? <strong className="mono">{pct(score)}</strong>
        <input type="range" min={0} max={1} step={0.05} value={score}
               onChange={(e) => setScore(Number(e.target.value))} />
      </label>

      <label className="field">
        How sure were you? <strong className="mono">{pct(selfConfidence)}</strong>
        <input type="range" min={0} max={1} step={0.05} value={selfConfidence}
               onChange={(e) => setSelfConfidence(Number(e.target.value))} />
      </label>

      <label className="field">
        Minutes it took
        <input type="number" min={1} max={600} value={minutes}
               onChange={(e) => setMinutes(Number(e.target.value))} />
      </label>

      <label className="field">
        Notes <span style={{ color: 'var(--dim)' }}>(optional)</span>
        <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)}
                  maxLength={20000} placeholder="What went wrong, or what finally clicked" />
      </label>

      <div className="row">
        <button className="btn small" onClick={() => setOpen(false)}>Close</button>
        <div className="spacer" />
        <button className="btn primary" onClick={() => void submit()} disabled={busy}>
          {busy ? 'Recording…' : 'Record attempt'}
        </button>
      </div>

      {result && (
        <p className="small muted" style={{ marginBottom: 0, marginTop: 10 }}>
          {result.explanation}
        </p>
      )}
    </Card>
  );
}

/**
 * The suggested method, and where the suggestion came from.
 *
 * The basis is shown as prominently as the method itself, because the difference between "this
 * is what the evidence says generally" and "this is what has been measured on you" is the whole
 * claim. A study app that blurs the two is selling a learning-styles quiz.
 */
function MethodCard({
  method,
  trial,
  busy,
  onStart,
}: {
  method: MethodSuggestion;
  trial: MethodTrial | null;
  busy: boolean;
  onStart: () => Promise<void>;
}) {
  const tone = method.basis === 'measured' ? 'ok' : method.basis === 'exploring' ? 'warn' : undefined;

  return (
    <Card title="How to study this">
      <div className="row wrap" style={{ marginBottom: 8 }}>
        <strong>{method.name}</strong>
        <Pill tone={tone}>
          {method.basis === 'measured'
            ? `measured on you · ${method.trials} trials`
            : method.basis === 'exploring'
              ? `still finding out · ${method.trials} trials`
              : 'general evidence, not yours yet'}
        </Pill>
        {method.expected !== null && method.interval && (
          <span className="mono small" style={{ color: 'var(--dim)' }}>
            {pct(method.expected)} ({pct(method.interval[0])}–{pct(method.interval[1])})
          </span>
        )}
        <div className="spacer" />
        {trial ? (
          <Pill tone="warn">trial running</Pill>
        ) : (
          <button className="btn sm primary" disabled={busy} onClick={() => void onStart()}>
            Try it
          </button>
        )}
      </div>

      <p className="small" style={{ marginTop: 0 }}>{method.description}</p>
      <p className="small muted" style={{ marginBottom: 0 }}>{method.rationale.summary}</p>

      {trial && (
        <p className="small muted" style={{ marginBottom: 0 }}>
          The trial closes when you hand the check in, and is scored again in a week — when how
          much you kept can actually be measured.
        </p>
      )}
    </Card>
  );
}

/**
 * Where the difficulty ladder has got to.
 *
 * Shown because §63 asks that the student can always answer "why is the system asking me this?"
 * — and the answer to "why is this question this hard?" is a rung and a reason, both of which
 * were computed alongside the decision rather than reconstructed afterwards.
 */
function LadderCard({ ladder }: { ladder: Ladder }) {
  const falling = ladder.consecutiveFailures > 0;

  return (
    <Card title="Difficulty">
      <div className="row wrap" style={{ marginBottom: 10 }}>
        <div className="rungs" aria-label={`Rung ${ladder.rung} of ${ladder.rungs}`}>
          {Array.from({ length: ladder.rungs }, (_, i) => (
            <i key={i} className={i < ladder.rung ? 'on' : ''} />
          ))}
        </div>
        <strong>{ladder.stage.replace('_', ' ')}</strong>
        <Pill tone={falling ? 'warn' : undefined}>
          asking {ladder.targetLevel.replace('_', ' ')}
        </Pill>
      </div>

      <p className="small muted" style={{ marginTop: 0, marginBottom: ladder.lastReason ? 8 : 0 }}>
        {ladder.summary}
      </p>
      {ladder.lastReason && (
        <p className="small" style={{ color: 'var(--dim)', margin: 0 }}>{ladder.lastReason}</p>
      )}
    </Card>
  );
}
