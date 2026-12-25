import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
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
import { Card, Bar, Pill, Empty, pct, fill, goTo } from '../ui.tsx';
import { Reader, type Rect } from '../reader.tsx';
import { RichEditor } from '../rich-editor.tsx';
import { CardEditor } from '../card-editor.tsx';
import type { CardDraft, CardRow, RunwayStep } from '../api.ts';
import { PdfPage, renderPagePng } from '../pdf.tsx';
import { StudyMaterials } from './StudyMaterials.tsx';
import { FocusMusicCard } from './FocusMusic.tsx';
import { ConceptPrimer } from './ConceptPrimer.tsx';
import { MathText } from '../math.tsx';
import { TopicSummaryPane } from './TopicSummary.tsx';
import { FailedCheckCard } from './Courage.tsx';
import { t, serverText, dateLocale, type Key } from '../i18n.ts';
import { play } from '../sound.ts';
import { Icon } from '../icons.tsx';

type Mastery = Awaited<ReturnType<typeof api.mastery>>;

const DIMENSIONS = ['recall', 'understanding', 'application', 'problem_solving', 'transfer', 'retention'] as const;

const LEVELS = [
  { value: 'foundational', labelKey: 'study.level.foundational' },
  { value: 'basic', labelKey: 'study.level.basic' },
  { value: 'intermediate', labelKey: 'study.level.intermediate' },
  { value: 'difficult', labelKey: 'study.level.difficult' },
  { value: 'very_difficult', labelKey: 'study.level.very_difficult' },
  { value: 'exam', labelKey: 'study.level.exam' },
  { value: 'extreme', labelKey: 'study.level.extreme' },
  { value: 'transfer', labelKey: 'study.level.transfer' },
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
  target, notify, refresh, onStudy,
}: {
  target: { nodeId: string; taskId: string | null; title: string; mode?: 'read' | 'test' } | null;
  notify: (t: string, danger?: boolean) => void;
  refresh: () => Promise<void>;
  onStudy?: (nodeId: string, taskId: string | null, title: string, mode?: 'read' | 'test') => void;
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
  // Checks already marked on this topic, newest first, and the one opened again to be read.
  const [past, setPast] = useState<StudySession[]>([]);
  const [reviewing, setReviewing] = useState<StudySession | null>(null);

  const fail = useCallback(
    (e: unknown) => notify(e instanceof ApiError ? e.message : String(e), true),
    [notify],
  );

  /** Everything about the topic that is not the session itself. */
  const loadContext = useCallback(async () => {
    if (!target) return;
    const [m, suggestion, rung, docs, history] = await Promise.all([
      api.mastery(target.nodeId).catch(() => null),
      api.suggestMethod(target.nodeId).catch(() => null),
      api.ladder(target.nodeId).catch(() => null),
      api.documents().catch(() => [] as DocumentRow[]),
      api.studyHistory(target.nodeId).catch(() => [] as StudySession[]),
    ]);
    setPast(history.filter((s) => s.state === 'done' && s.checks.length > 0));
    setMastery(m);
    setMethod(suggestion);
    setLadder(rung);
    setDocuments(docs.filter((d) => (d.pageCount ?? 0) > 0));
  }, [target]);

  useEffect(() => {
    setSession(null);
    setResult(null);
    setTrial(null);
    setPast([]);
    setReviewing(null);
    if (!target) return;

    setStarting(true);
    void (async () => {
      try {
        // Idempotent by design: pressing Study again on a topic resumes the session that is
        // already open rather than starting a second one alongside it.
        if (target.mode === 'test') {
          try {
            setSession(await api.startStudy(target.nodeId, target.taskId, 'test'));
            notify(t('study.straight_to_the_check_pass'));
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

  // A check opened again is brought into view: it opens below the fold, under the work in hand.
  useEffect(() => {
    if (reviewing) document.getElementById('study-review')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [reviewing]);

  if (!target) {
    return (
      <>
        <div className="page-head"><h1>{t('study.study')}</h1></div>
        <StudyStart onStudy={onStudy} />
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
      notify(t('study.answer_in_your_own_words'));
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
      if (marked.gate?.passed) play('done');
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
              ? t('study.answering_the_tutor_is_closed')
              : session?.state === 'done'
                ? t('study.marked_what_it_says_about')
                : t('study.read_it_write_about_it')}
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
                  notify(t('study.session_closed_it_stays_on'));
                } catch (e) {
                  fail(e);
                }
              })();
            }}
          >
            {t('study.start_over')}
          </button>
        )}
      </div>

      {starting && <Card><Empty>{t('study.finding_where_this_is_taught')}</Empty></Card>}

      {session?.gate?.state === 'reread' && session.state !== 'done' && (
        <div className="banner danger-banner">
          <strong>{t('study.not_learned_yet')}</strong> {session.gate.reason !== null ? serverText(session.gate.reason) : t('study.the_last_check_was_not')}{t('study.checkOpensAgain')}
        </div>
      )}
      {session?.gate?.state === 'learned' && session.state === 'reading' && (
        <div className="banner">
          {t('study.passedCheck')}{session.gate.scorePct !== null ? ` (${Math.round(session.gate.scorePct * 100)}%)` : ''}{t('study.readingAgainRevision')}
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
              notify(t('study.tryingMethod', { name: method.name }));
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
          <span>{serverText(session.checkNote)}</span>
        </div>
      )}

      {session?.state === 'checking' && session.repeats > 0 && (
        <div className="banner warn row wrap">
          <span>
            {session.repeats === session.checks.length
              ? t('study.you_have_had_all_of')
              : t('study.repeatsSome', { n: session.repeats })}{' '}
            {t('study.newOnesWritten')}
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
            {t('study.ask_me_new_ones')}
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

      <PastChecks
        past={past.filter((s) => !(s.id === session?.id && session.state === 'done'))}
        open={reviewing?.id ?? null}
        onOpen={(s) => setReviewing(reviewing?.id === s.id ? null : s)}
      />

      {reviewing && (
        <section id="study-review" className="study-review" aria-label={t('study.reviewingFrom', { date: shortDate(reviewing.startedAt) })}>
          <div className="banner row wrap">
            <strong>{t('study.reviewingFrom', { date: shortDate(reviewing.startedAt) })}</strong>
            <span className="small dim">{t('study.reviewOnly')}</span>
          </div>
          <MarkedPaper session={reviewing} result={null} onAgain={() => setReviewing(null)} againLabel={t('study.closeReview')} />
        </section>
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

/**
 * Study opened from the menu with nothing chosen. It used to say "pick something on Today", which
 * is a dead end on the very screen meant for studying: the next steps of the plan are offered here
 * directly, the same ones Today shows, and the courses are one click away for any other topic.
 */
function StudyStart({ onStudy }: { onStudy?: (nodeId: string, taskId: string | null, title: string, mode?: 'read' | 'test') => void }) {
  const [steps, setSteps] = useState<RunwayStep[] | null>(null);
  useEffect(() => {
    let live = true;
    api
      .runway()
      .then((r) => live && setSteps(r.steps.filter((s) => s.nodeId !== null && s.mode !== 'cards').slice(0, 6)))
      .catch(() => live && setSteps([]));
    return () => {
      live = false;
    };
  }, []);

  return (
    <Card title={t('study.start.title')}>
      {steps === null ? (
        <Empty>{t('study.start.looking')}</Empty>
      ) : steps.length === 0 ? (
        <Empty>{t('study.pick_a_task_or_a')}</Empty>
      ) : (
        <div className="list">
          {steps.map((step) => (
            <button
              key={`${step.kind}-${step.nodeId}`}
              className="list-row study-start-row"
              onClick={() => onStudy?.(step.nodeId!, step.taskId, step.title.replace(/^.*? — /, ''), step.mode === 'test' ? 'test' : 'read')}
            >
              <span className="study-start-title">{serverText(step.title)}</span>
              <span className="small muted">{step.course ?? ''}</span>
            </button>
          ))}
        </div>
      )}
      <div className="row" style={{ marginTop: 12 }}>
        <span className="small muted">{t('study.start.other')}</span>
        <div className="spacer" />
        <button className="btn sm" onClick={() => goTo('courses')}>{t('study.start.courses')}</button>
      </div>
    </Card>
  );
}

// --- reading -----------------------------------------------------------------

const ROLE_LABEL: Readonly<Record<DocumentRole, Key>> = {
  lecturer_notes: 'library.role.lecturer_notes',
  book: 'library.role.book',
  student_notes: 'library.role.student_notes',
  past_paper: 'library.role.past_paper',
  other: 'library.role.other',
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
          ? t('study.readingRole', { role: t(ROLE_LABEL[source.role]).toLocaleLowerCase(dateLocale()) })
          : t('study.readingBookAgain'),
      );
    } catch (e) {
      fail(e);
    }
  };

  return (
    <div className="source-picker">
      <span className="small" style={{ color: 'var(--dim)' }}>{t('study.read_it_in')}</span>
      {sources.map((source) => (
        <button
          key={source.documentId}
          className={`source-chip${source.current ? ' current' : ''}`}
          disabled={source.current}
          title={serverText(source.why)}
          onClick={() => void choose(source)}
        >
          <span className="source-role">{source.role ? t(ROLE_LABEL[source.role]) : t('study.document')}</span>
          <span>{shortName(source.filename)}</span>
          <span className="mono small">{t('study.pp', { firstPage: source.firstPage, lastPage: source.lastPage })}</span>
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
  /*
   * Where the screen was scrolled before full screen. While the reader is laid over the window the
   * screen behind it is shorter and the browser clamps its scroll; on leaving, it is put back, so
   * the reader returns to where it was instead of a few hundred pixels lower.
   */
  const screenTop = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (full || screenTop.current === null) return;
    const main = document.querySelector<HTMLElement>('.main');
    if (main) main.scrollTop = screenTop.current;
    screenTop.current = null;
  }, [full]);
  const goFull = (on: boolean) => {
    if (on && !full) screenTop.current = document.querySelector<HTMLElement>('.main')?.scrollTop ?? null;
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
            notify(t('study.card_added_it_is_in'));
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
              {session.reading.role && <Pill>{t(ROLE_LABEL[session.reading.role])}</Pill>}
              <strong>{parts.length > 1 ? `${parts.length} files` : session.reading.filename}</strong>
              {parts.length === 1 && (
                <Pill tone={session.reading.chosenBy === 'student' ? undefined : 'ok'}>
                  {t('study.pages', { firstPage: session.reading.firstPage, lastPage: session.reading.lastPage })}
                </Pill>
              )}
              <span className="small" style={{ color: 'var(--dim)' }}>
                {session.reading.chosenBy === 'student' ? t('study.you_chose_these') : serverText(session.reading.why)}
              </span>
              {parts.length > 1 && (
                <div className="reading-parts" style={{ flexBasis: '100%' }}>
                  <span className="small muted">{t('study.read_in_order')}</span>
                  {parts.map((part, i) => (
                    <button
                      key={`${part.documentId}-${part.firstPage}`}
                      className={`reading-part${i === partIndex ? ' on' : ''}`}
                      title={t('study.open_this_part')}
                      onClick={() => openPart(i)}
                    >
                      {t('study.pp_2', { i: i + 1, filename: part.filename, firstPage: part.firstPage, lastPage: part.lastPage })}
                    </button>
                  ))}
                </div>
              )}
            </>
          ) : (
            <span className="small no-reading">
              <strong>{t('study.no_reading_found')}</strong> {session.readingNote && serverText(session.readingNote)}
              {/* A tester's report: the lecturer's notes do not follow the catalogue's weeks, the
                  page is not found, and "Test me" then asks from the catalogue's title alone. The
                  check is written from the pages chosen here — so say so, and say how. */}
              <span className="no-reading-help">{t('study.noReadingHelp')}</span>
            </span>
          )}
          <div className="spacer" />
          <span className="mono small" style={{ color: 'var(--dim)' }}>
            {t('study.min_pages', { minutesRead: session.minutesRead, pagesRead: session.pagesRead })}</span>
          <button
            className={`btn small${session.reading ? '' : ' primary'}`}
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
            {session.reading ? t('study.wrong_pages') : t('study.pickPages')}
          </button>
        </div>

        <SourcePicker session={session} onChanged={onChanged} notify={notify} fail={fail} />

        {options !== null && (
          <div className="list" style={{ marginTop: 10 }}>
            {options.length === 0 ? (
              <Empty>{t('study.nothing_else_in_this_course')}</Empty>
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
                    {t('study.pp_3', { firstPage: option.firstPage, lastPage: option.lastPage })}
                  </span>
                  <div className="spacer" />
                  <span className="small" style={{ color: 'var(--dim)' }}>{serverText(option.why)}</span>
                </button>
              ))
            )}
            <div className="row">
              <span className="small" style={{ color: 'var(--dim)' }}>
                {t('study.orOpenBook')} <em>{t('study.use_this_page')}</em>.
              </span>
              <div className="spacer" />
              <button className="btn small" onClick={() => setOptions(null)}>{t('study.close')}</button>
            </div>
          </div>
        )}
      </Card>

      <div
        ref={layoutRef}
        className={`study-layout${full ? ' full' : ''}${full && !sideOpen ? ' side-closed' : ''}`}
        // The split as a variable, not as the columns themselves: written inline, the columns beat
        // the narrow-window rule that puts the side panel under the page, and the two panes were
        // squeezed side by side until what was in them ran over each other.
        style={{ '--split': `${split}%` } as React.CSSProperties}
      >
        {full ? (
          <div className="full-controls">
            <button className="btn small" title={sideOpen ? t('study.hide_the_side_panel') : t('study.notes_ask_class_notes_pages')} onClick={() => setSideOpen(!sideOpen)}>
              {sideOpen ? '›' : '‹'}
            </button>
            <button className="btn small" title={t('study.leave_full_screen_esc')} onClick={() => goFull(false)}>✕</button>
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
            onEditCard={(cardId) => void api.card(cardId).then(setMarkedCard).catch(() => notify(t('study.that_card_could_not_be'), true))}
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
                      notify(t('study.reading_set_to_this_book'));
                    } catch (e) {
                      fail(e);
                    }
                  })();
                }}
              >
                {t('study.use_this_page')}
              </button>
            </div>
          )}
        </div>

        <div className="split-handle" title={t('study.drag_to_resize')} onPointerDown={startDrag} onDoubleClick={() => { setSplit(57); keep('atlas.study.split', 57); }} />

        <div className="study-side">
          {/* One line: what the panel shows, then its text size and full screen. In a narrow panel
              the tabs keep their icons and only the open one its name. */}
          <div className="side-head">
            <div className="side-tabs" role="tablist">
              {(
                [
                  ['notes', 'notes', t('study.notes'), t('study.notes')],
                  ['tutor', 'coach', t('study.ask'), t('study.ask')],
                  ['class', 'courses', t('side.class'), t('study.class_notes')],
                  ['materials', 'library', t('side.pages'), t('study.pages_amp_links')],
                  ['summary', 'prepare', t('summary.tab'), t('summary.tab')],
                ] as const
              ).map(([id, icon, label, full]) => (
                <button key={id} role="tab" aria-selected={side === id} aria-label={full} title={full} className={`side-tab${side === id ? ' on' : ''}`} onClick={() => setSide(id)}>
                  <Icon name={icon} size={15} />
                  <span>{label}</span>
                </button>
              ))}
            </div>
            <div className="side-tools">
              <span className="side-size" role="group" aria-label={t('side.textSize')} title={t('side.textSize')}>
                <button type="button" aria-label={t('study.smaller')} title={t('study.smaller')} onClick={() => zoomSide(sideZoom - 0.1)}>−</button>
                <span aria-hidden="true">Aa</span>
                <button type="button" aria-label={t('study.larger')} title={t('study.larger')} onClick={() => zoomSide(sideZoom + 0.1)}>+</button>
              </span>
              {!full && (
                <button type="button" className="side-tool" aria-label={t('side.fullScreen')} title={t('study.read_the_page_in_full')} onClick={() => goFull(true)}>
                  <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
                    <path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
              )}
            </div>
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
            <TutorPane
              session={session}
              page={page}
              onToNote={(markdown, pageNo) => {
                void appendToNote(markdown, { pageNo, kind: 'quote' }).then(() => notify(t('tutor.addedToNote')));
              }}
            />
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
            <strong>{t('study.done_reading')}</strong>
            <div className="small" style={{ color: 'var(--dim)' }}>
              {t('study.questions_at_your_current_rung')}
            </div>
          </div>
          <div className="spacer" />
          <label className="field" style={{ marginBottom: 0 }}>
            <select value={count} onChange={(e) => setCount(Number(e.target.value))}>
              {[2, 3, 4, 5, 6].map((n) => <option key={n} value={n}>{t('study.questions', { n: n })}</option>)}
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
            {busy ? t('study.preparing') : t('study.check_me_on_this')}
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
    <div className="side-pane">
      {/* A clip from the page lands where the cursor was in the note, on a line of its own. */}
      <RichEditor
        compact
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
        placeholder={t('study.what_this_section_actually_says')}
      >
        <button title={t('study.clip_a_region_of_the')} onClick={onClip}>{t('study.clip')}</button>
      </RichEditor>
      <div className="row small" style={{ color: 'var(--dim)' }}>
        <span>
          {note ? t('study.savedTo', { title: note.title }) : t('study.a_note_is_created_the')}
        </span>
        <div className="spacer" />
        {saved && <span className="mono">{t('study.saved', { saved: saved })}</span>}
      </div>
    </div>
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
        <button className="btn sm tutor-reveal" onClick={() => setOpen(true)} title={t('study.try_the_first_step_on')}>
          {t('study.i_have_tried_show_the')}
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
const pendingAsks = new Map<string, { q: string; page: number; token: number; cut?: number }>();
const failedAsks = new Map<string, string>();
/** Where an edited question that did not go was to cut the conversation, so a retry still replaces. */
const failedCut = new Map<string, number>();
/** Why the last question did not go: said in the conversation, beside a way to send it again. */
const failedWhy = new Map<string, string>();
const askListeners = new Set<() => void>();
const askChanged = () => askListeners.forEach((listener) => listener());
let askToken = 0;

/** Stop waiting for an answer: the question goes back into the box, and a late answer is dropped. */
function cancelAsk(nodeId: string): void {
  const pending = pendingAsks.get(nodeId);
  if (!pending) return;
  pendingAsks.delete(nodeId);
  failedAsks.set(nodeId, pending.q);
  if (pending.cut !== undefined) failedCut.set(nodeId, pending.cut);
  failedWhy.delete(nodeId);
  askChanged();
}

/**
 * Sends a question. `cut`, for an edited question, is the turn it replaces: that turn and the ones
 * after it are left out of what the tutor reads, and taken away only once the answer is here.
 */
function sendAsk(sessionId: string, nodeId: string, q: string, page: number, cut?: number): void {
  if (pendingAsks.has(nodeId)) return;
  const token = ++askToken;
  pendingAsks.set(nodeId, { q, page, token, ...(cut === undefined ? {} : { cut }) });
  failedAsks.delete(nodeId);
  failedCut.delete(nodeId);
  failedWhy.delete(nodeId);
  askChanged();
  const current = () => pendingAsks.get(nodeId)?.token === token;
  // Cut to what the tutor reads of each turn anyway: a long answer must never make the next
  // question too big to send.
  const before = (turns: TutorTurn[]) => (cut === undefined ? turns : turns.slice(0, cut));
  const history = before(loadTurns(nodeId)).slice(-6).map((t) => ({ q: t.q.slice(0, 2000), a: t.a.answer.slice(0, 4000) }));
  void api
    .askTutor(sessionId, q, page, history)
    .then((answer) => {
      if (!current()) return; // stopped: the student no longer wants it
      // Read again: the list may have changed (cleared, another topic) while this was waiting.
      saveTurns(nodeId, [...before(loadTurns(nodeId)), { q, a: answer, page, at: new Date().toISOString() }]);
    })
    .catch((e: unknown) => {
      if (!current()) return;
      failedAsks.set(nodeId, q);
      if (cut !== undefined) failedCut.set(nodeId, cut);
      failedWhy.set(nodeId, e instanceof ApiError ? serverText(e.message) : e instanceof Error ? e.message : String(e));
    })
    .finally(() => {
      if (!current()) return;
      pendingAsks.delete(nodeId);
      askChanged();
    });
}

/** The small mark beside the tutor's answers: ATLAS's compass, so the speaker is always clear. */
function ChatMark({ big = false }: { big?: boolean }) {
  return (
    <span className={`chat-mark${big ? ' big' : ''}`} aria-hidden="true">
      <svg viewBox="0 0 20 20" width={big ? 26 : 16} height={big ? 26 : 16}>
        <circle cx="10" cy="10" r="8.6" fill="none" stroke="currentColor" strokeWidth="1.4" opacity="0.55" />
        <path d="M10 2.9 12.4 10H7.6Z" fill="var(--mark)" />
        <path d="M10 17.1 12.4 10H7.6Z" fill="currentColor" opacity="0.5" />
      </svg>
    </span>
  );
}

const SUGGESTIONS: readonly Key[] = ['tutor.s.explain', 'tutor.s.example', 'tutor.s.why', 'tutor.s.quiz'];

/**
 * The tutor as a conversation: the student's words on the right, the answers in the open on the
 * left with what can be done with them (copy, keep in the note, ask again), the box to write in
 * held at the bottom. The conversation runs in order, a line marking where the page changed.
 */
function TutorPane({
  session,
  page,
  onToNote,
}: {
  session: StudySession;
  page: number;
  /** Keeps an answer in the topic's note, anchored to the page it was asked on. */
  onToNote: (markdown: string, page: number) => void;
}) {
  const [question, setQuestion] = useState('');
  const [turns, setTurns] = useState<TutorTurn[]>(() => loadTurns(session.nodeId));
  const [asking, setAsking] = useState<string | null>(() => pendingAsks.get(session.nodeId)?.q ?? null);
  const [copied, setCopied] = useState<string | null>(null);
  /** Why the last question did not go, shown in the conversation. */
  const [why, setWhy] = useState<string | null>(() => failedWhy.get(session.nodeId) ?? null);
  /** The question being changed: on sending, it and every answer after it are replaced. */
  const [editing, setEditing] = useState<number | null>(null);
  const threadRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  // Only the conversation's own box scrolls — never the screen, which would carry the page away.
  const toEnd = (smooth: boolean) => {
    const box = threadRef.current;
    if (box) box.scrollTo({ top: box.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  };

  // Follow the questions in flight, including one sent before this pane was last open.
  useEffect(() => {
    const sync = () => {
      setTurns(loadTurns(session.nodeId));
      const pending = pendingAsks.get(session.nodeId)?.q ?? null;
      setAsking((was) => {
        if (was !== pending) setTimeout(() => toEnd(true), 40);
        return pending;
      });
      const failed = failedAsks.get(session.nodeId);
      if (failed !== undefined) {
        failedAsks.delete(session.nodeId);
        setQuestion((current) => current || failed);
        // An edit that did not go is still an edit: Try again replaces, as sending it would have.
        const cut = failedCut.get(session.nodeId);
        if (cut !== undefined) {
          failedCut.delete(session.nodeId);
          setEditing(cut);
        }
      }
      setWhy(failedWhy.get(session.nodeId) ?? null);
    };
    sync();
    askListeners.add(sync);
    return () => {
      askListeners.delete(sync);
    };
  }, [session.nodeId]);

  // A question that did not go, still in the box when the pane closes (another tab, another
  // screen), is kept with its error: back here, the box and Try again are as they were.
  const kept = useRef({ question: '', editing: null as number | null });
  kept.current = { question, editing };
  useEffect(() => {
    const nodeId = session.nodeId;
    return () => {
      if (!failedWhy.has(nodeId) || pendingAsks.has(nodeId)) return;
      if (kept.current.question.trim().length > 0) failedAsks.set(nodeId, kept.current.question);
      if (kept.current.editing !== null) failedCut.set(nodeId, kept.current.editing);
    };
  }, [session.nodeId]);

  useEffect(() => toEnd(false), []);

  // The box grows with what is written, up to a few lines, then scrolls inside.
  useLayoutEffect(() => {
    const box = inputRef.current;
    if (!box) return;
    box.style.height = 'auto';
    box.style.height = `${Math.min(box.scrollHeight, 180)}px`;
  }, [question]);

  const send = (text: string) => {
    const q = text.trim();
    if (q.length === 0 || asking) return;
    setQuestion('');
    // An edited question takes the place of the old one, and the answers after it go with it, once
    // its answer is here (a failed or stopped edit leaves the conversation as it was).
    const cut = editing ?? undefined;
    setEditing(null);
    sendAsk(session.id, session.nodeId, q, page, cut);
  };

  const startEdit = (i: number, q: string) => {
    setEditing(i);
    setQuestion(q);
    setTimeout(() => {
      const box = inputRef.current;
      if (box) {
        box.focus();
        box.setSelectionRange(box.value.length, box.value.length);
      }
    }, 0);
  };

  const copy = (id: string, text: string) => {
    void navigator.clipboard
      .writeText(text)
      .then(() => {
        setCopied(id);
        setTimeout(() => setCopied((c) => (c === id ? null : c)), 1600);
      })
      .catch(() => undefined);
  };

  const plainAnswer = (answer: string) => answer.replace(FULL_SOLUTION, '\n\n').trim();

  // While an edited question is on its way, the turns it replaces are already out of view.
  const pendingCut = asking !== null ? pendingAsks.get(session.nodeId)?.cut : undefined;
  const shownTurns = pendingCut === undefined ? turns : turns.slice(0, pendingCut);

  return (
    <div className="chat">
      <div className="chat-thread" ref={threadRef}>
        {turns.length === 0 && !asking ? (
          <div className="chat-hello">
            <ChatMark big />
            <h3>{t('tutor.hello')}</h3>
            <p>{t('tutor.helloSub')}</p>
            <div className="chat-suggest">
              {SUGGESTIONS.map((key) => (
                <button key={key} type="button" className="chat-chip" onClick={() => send(t(key))}>
                  {t(key)}
                </button>
              ))}
            </div>
          </div>
        ) : (
          shownTurns.map((turn, i) => {
            const id = `${turn.at}-${i}`;
            return (
              <div key={id} className="chat-turn">
                {(i === 0 || shownTurns[i - 1]?.page !== turn.page) && (
                  <div className="chat-divider">
                    <span>{t('tutor.page', { n: turn.page })}</span>
                  </div>
                )}
                <div className={`chat-msg me${editing === i ? ' editing' : ''}`}>
                  <div className="chat-bubble">{turn.q}</div>
                  <div className="chat-me-actions">
                    <button type="button" className="chat-act" title={t('tutor.copy')} aria-label={t('tutor.copy')} onClick={() => copy(`${id}-q`, turn.q)}>
                      {copied === `${id}-q` ? <Icon name="check" size={14} /> : <CopyGlyph />}
                    </button>
                    <button type="button" className="chat-act" title={t('tutor.edit')} aria-label={t('tutor.edit')} disabled={asking !== null} onClick={() => startEdit(i, turn.q)}>
                      <EditGlyph />
                    </button>
                  </div>
                </div>
                <div className="chat-msg ai">
                  <ChatMark />
                  <div className="chat-body">
                    <TutorAnswerText text={turn.a.answer} />
                    {turn.a.pointsAt && <div className="chat-from">↳ {turn.a.pointsAt}</div>}
                    {turn.a.weaker && <div className="chat-weaker">{t('tutor.weaker')}</div>}
                    <div className="chat-actions">
                      <button type="button" className="chat-act" onClick={() => copy(id, plainAnswer(turn.a.answer))}>
                        {copied === id ? <Icon name="check" size={14} /> : <CopyGlyph />}
                        <span>{copied === id ? t('tutor.copied') : t('tutor.copy')}</span>
                      </button>
                      <button type="button" className="chat-act" onClick={() => onToNote(`**${turn.q}**\n\n${plainAnswer(turn.a.answer)}`, turn.page)}>
                        <Icon name="notes" size={14} />
                        <span>{t('tutor.toNote')}</span>
                      </button>
                      <button type="button" className="chat-act" disabled={asking !== null} onClick={() => sendAsk(session.id, session.nodeId, turn.q, turn.page)}>
                        <AgainGlyph />
                        <span>{t('tutor.again')}</span>
                      </button>
                      <span className="chat-model">
                        {turn.a.ranLocally ? t('study.this_machine') : 'cloud'}
                        {turn.a.model ? ` · ${turn.a.model.split('/').pop()?.replace(/:free$/, '')}` : ''}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            );
          })
        )}
        {asking && (
          <div className="chat-turn">
            <div className="chat-msg me">
              <div className="chat-bubble">{asking}</div>
            </div>
            <div className="chat-msg ai">
              <ChatMark />
              <div className="chat-typing" role="status" aria-label={t('study.thinking')}>
                <i />
                <i />
                <i />
              </div>
            </div>
          </div>
        )}
      </div>

      {why && !asking && (
        <div className="chat-error" role="alert">
          <span>{t('tutor.failed', { why })}</span>
          <div className="row" style={{ gap: 6 }}>
            {question.trim().length > 0 && (
              <button type="button" className="chat-act" onClick={() => send(question)}>
                <AgainGlyph />
                <span>{t('tutor.retry')}</span>
              </button>
            )}
            <button
              type="button"
              className="chat-act"
              onClick={() => {
                failedWhy.delete(session.nodeId);
                setWhy(null);
              }}
            >
              {t('tutor.dismiss')}
            </button>
          </div>
        </div>
      )}
      {editing !== null && (
        <div className="chat-editing">
          <span>{t('tutor.editing')}</span>
          <button
            type="button"
            className="chat-link"
            onClick={() => {
              setEditing(null);
              setQuestion('');
            }}
          >
            {t('tutor.cancelEdit')}
          </button>
        </div>
      )}
      <form
        className="chat-composer"
        onSubmit={(e) => {
          e.preventDefault();
          send(question);
        }}
      >
        <textarea
          ref={inputRef}
          rows={1}
          value={question}
          maxLength={2000}
          aria-label={t('study.ask')}
          placeholder={t('tutor.placeholder')}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send(question);
            }
          }}
        />
        <div className="chat-composer-row">
          <span className="chat-ctx" title={t('study.ask_anything_about_this_page')}>
            <Icon name="library" size={13} />
            {t('tutor.pageCtx', { n: page })}
          </span>
          <div className="spacer" />
          {asking !== null ? (
            // Its own key, and no default: React would otherwise reuse one button for Stop and Send,
            // and the click would submit the question again as the button turned back into Send.
            <button
              key="stop"
              type="button"
              className="chat-send stop"
              onClick={(e) => {
                e.preventDefault();
                cancelAsk(session.nodeId);
              }}
              aria-label={t('tutor.stop')}
              title={t('tutor.stop')}
            >
              <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                <rect x="3.5" y="3.5" width="9" height="9" rx="1.6" fill="currentColor" />
              </svg>
            </button>
          ) : (
            <button key="send" type="submit" className="chat-send" disabled={question.trim().length === 0} aria-label={t('tutor.send')} title={t('tutor.send')}>
              <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
                <path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          )}
        </div>
      </form>
      <div className="chat-foot">
        <span>{t('tutor.disclaimer')}</span>
        {turns.length > 0 && (
          <button
            type="button"
            className="chat-link"
            title={t('study.kept_on_this_computer_for')}
            onClick={() => {
              setTurns([]);
              saveTurns(session.nodeId, []);
            }}
          >
            {t('tutor.newChat')}
          </button>
        )}
      </div>
    </div>
  );
}

function EditGlyph() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M10.8 2.7 13.3 5.2 6 12.5l-3.2.7.7-3.2z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
    </svg>
  );
}

function CopyGlyph() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.8" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M10.5 3.5V3a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 3v5A1.5 1.5 0 0 0 4 9.5h.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

function AgainGlyph() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M13 8a5 5 0 1 1-1.6-3.7M13 2.5v3h-3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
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
        <Card key={check.ord} title={t('study.questionOf', { ord: check.ord, total: session.checks.length })}>
          <div className="row wrap" style={{ marginBottom: 8 }}>
            <Pill>{check.level.replace('_', ' ')}</Pill>
            {check.fromBook && <Pill tone="ok">{t('study.from_your_book_p', { page: check.fromBook.page })}</Pill>}
            <span className="mono small" style={{ color: 'var(--dim)' }}>{t('study.min', { estMinutes: check.estMinutes })}</span>
          </div>

          <p style={{ whiteSpace: 'pre-wrap', marginTop: 0 }}><MathText question text={check.prompt} /></p>

          {check.fromBook && <BookPage from={check.fromBook} documents={documents} notify={notify} />}

          {isBlock(check) ? (
            <div className="tf-block">
              <span className="small" style={{ color: 'var(--dim)' }}>
                {t('study.each_statement_is_worth_2')}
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
                      <button className={`choice${said === true ? ' on' : ''}`} aria-pressed={said === true} onClick={() => judge(true)}>{t('study.true')}</button>
                      <button className={`choice${said === false ? ' on' : ''}`} aria-pressed={said === false} onClick={() => judge(false)}>{t('study.false')}</button>
                    </span>
                  </div>
                );
              })}
            </div>
          ) : isChoice(check) ? (
            <div className="grid" style={{ gap: 8, marginBottom: 12 }}>
              <span className="small" style={{ color: 'var(--dim)' }}>
                {t('study.choose_every_option_you_think')}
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
            {t('study.your_answer')}
            <textarea
              rows={6}
              value={answers[check.ord] ?? ''}
              maxLength={20_000}
              onChange={(e) => setAnswers({ ...answers, [check.ord]: e.target.value })}
              onBlur={() => void store(check)}
              placeholder={t('study.work_it_through_partial_credit')}
            />
          </label>
          )}

          <label className="field">
            {t('study.howSure')} <strong className="mono">{pct(confidence[check.ord] ?? 0.6)}</strong>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={confidence[check.ord] ?? 0.6}
              style={fill(confidence[check.ord] ?? 0.6)}
              onChange={(e) => setConfidence({ ...confidence, [check.ord]: Number(e.target.value) })}
              onMouseUp={() => void store(check)}
              onTouchEnd={() => void store(check)}
              onKeyUp={() => void store(check)}
            />
            <span className="small" style={{ color: 'var(--dim)' }}>
              {t('study.asked_before_you_see_the')}
            </span>
          </label>
        </Card>
      ))}

      <Card>
        <div className="row wrap">
          <span className="small" style={{ color: 'var(--dim)' }}>
            {unanswered === 0
              ? t('study.all_answered')
              : t('study.leftBlankN', { n: unanswered })}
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
                notify(t('study.marked_2'));
              })();
            }}
          >
            {busy ? t('study.marking') : t('study.hand_it_in')}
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
    (message: string) => notify(t('study.pageWouldNotRender', { message }), true),
    [notify],
  );

  return (
    <div style={{ marginBottom: 12 }}>
      <button className="btn small" onClick={() => setOpen(!open)}>
        {open ? t('study.hide_the_page') : t('study.showPage', { n: from.page })}
      </button>

      {open && (
        <div className="page-canvas" style={{ marginTop: 8 }}>
          {isPdf ? (
            <PdfPage documentId={from.documentId} pageNo={from.page} canvasRef={canvasRef} onError={onError} />
          ) : (
            <img src={api.pageImageUrl(from.documentId, from.page)} alt={t('common.pageN', { n: from.page })} draggable={false} />
          )}
        </div>
      )}
    </div>
  );
}

// --- the marked paper --------------------------------------------------------

const shortDate = (iso: string): string => {
  const at = new Date(iso);
  return Number.isNaN(at.getTime())
    ? iso
    : at.toLocaleDateString(dateLocale(), { day: 'numeric', month: 'short', year: 'numeric' });
};

/**
 * Every check already marked on this topic, newest first. Passing one used to be the last the
 * student saw of it: the questions, their answers and the marker's comments are worth reading
 * again before an exam, and the session keeps all of them.
 */
function PastChecks({ past, open, onOpen }: { past: StudySession[]; open: string | null; onOpen: (s: StudySession) => void }) {
  if (past.length === 0) return null;
  return (
    <Card title={t('study.pastChecks')}>
      <ul className="past-checks">
        {past.map((s) => {
          const ratio = s.score !== null && s.outOf ? s.score / s.outOf : null;
          return (
            <li key={s.id}>
              <span className="past-when">{shortDate(s.startedAt)}</span>
              <span className="past-score mono">
                {s.score === null || s.outOf === null ? '—' : `${Math.round(s.score * 10) / 10}/${s.outOf}`}
              </span>
              {ratio !== null && <Pill tone={ratio >= 0.7 ? 'ok' : ratio >= 0.5 ? 'warn' : 'danger'}>{pct(ratio)}</Pill>}
              <span className="past-n small dim">{t('study.pastQuestions', { n: s.checks.length })}</span>
              <button className="btn sm" aria-expanded={open === s.id} onClick={() => onOpen(s)}>
                {open === s.id ? t('study.closeReview') : t('study.review')}
              </button>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function MarkedPaper({
  session,
  result,
  onAgain,
  againLabel,
}: {
  session: StudySession;
  result: StudyResultView | null;
  onAgain: () => void;
  /** What the button under the score says: "Study it again" unless this is a past check reread. */
  againLabel?: string;
}) {
  const delta = result ? result.masteryAfter - result.masteryBefore : 0;

  return (
    <>
      {result?.gate && (
        <div className={`banner${result.gate.passed ? '' : ' danger-banner'}`}>
          <strong>{result.gate.passed ? t('study.learned') : t('study.not_learned_yet_2')}</strong> {serverText(result.gate.reason)}
        </div>
      )}
      {result?.gate && !result.gate.passed && <FailedCheckCard />}
      <Card title={t('study.how_that_went')}>
        <div className="row wrap" style={{ gap: 18, marginBottom: 10 }}>
          <div>
            <div className="stat">
              {session.score === null ? '—' : `${Math.round(session.score * 10) / 10}/${session.outOf}`}
            </div>
            <div className="stat-sub">{t('study.marked')}</div>
          </div>
          {result && (
            <>
              <div>
                <div className="stat" style={{ fontSize: 22, color: delta >= 0 ? 'var(--ok)' : 'var(--danger)' }}>
                  {delta >= 0 ? '+' : ''}{pct(delta)}
                </div>
                <div className="stat-sub">{t('study.mastery')}</div>
              </div>
              <div>
                <div className="stat" style={{ fontSize: 22 }}>+{result.xpAwarded}</div>
                <div className="stat-sub">{t('study.xp')}</div>
              </div>
            </>
          )}
          <div className="spacer" />
          <span className="mono small" style={{ color: 'var(--dim)' }}>
            {t('study.min_reading_pages', { minutesRead: session.minutesRead, pagesRead: session.pagesRead })}</span>
          <button className="btn" onClick={onAgain}>{againLabel ?? t('study.study_it_again')}</button>
        </div>

        {session.verdict && <p style={{ marginBottom: 0 }}>{serverText(session.verdict)}</p>}

        {result?.repairOpened && (
          <div className="banner danger" style={{ marginTop: 10 }}>
            <strong>{t('study.foundations_first')}</strong> {t('study.blockedBody')}
          </div>
        )}

        {result?.stage && result.stage.moved !== 'held' && (
          <div className={`banner ${result.stage.moved === 'advanced' ? 'ok' : 'warn'}`} style={{ marginTop: 10 }}>
            {t('study.ladderMoved', { moved: result.stage.moved, level: result.stage.targetLevel.replace('_', ' '), reason: result.stage.reason })}
          </div>
        )}
      </Card>

      {session.checks.map((check) => (
        <Card key={check.ord} title={t('study.questionN', { n: check.ord })}>
          <div className="row wrap" style={{ marginBottom: 8 }}>
            {check.score === null ? (
              <Pill tone="warn">{t('study.not_marked')}</Pill>
            ) : (
              <Pill tone={check.score >= 0.99 ? 'ok' : check.score >= 0.5 ? 'warn' : 'danger'}>
                {pct(check.score)}
              </Pill>
            )}
            {check.fromBook && <Pill tone="ok">{t('study.from_your_book_p_2', { page: check.fromBook.page })}</Pill>}
            {check.gradedBy && (
              <span className="small" style={{ color: 'var(--dim)' }}>
                {check.gradedBy === 'ai_unkeyed'
                  ? t('study.marked_by_working_the_problem')
                  : t('study.markedBy', { who: check.gradedBy })}
              </span>
            )}
            {check.selfConfidence !== null && check.score !== null && check.selfConfidence >= 0.7 && check.score < 0.5 && (
              <Pill tone="danger">{t('study.you_were_sure_about_this')}</Pill>
            )}
          </div>

          <p style={{ whiteSpace: 'pre-wrap', marginTop: 0 }}><MathText question text={check.prompt} /></p>

          <div className="small" style={{ color: 'var(--dim)' }}>{t('study.you_wrote')}</div>
          {check.kind === 'true_false' && check.options.length > 0 ? (
            <ol className="small" style={{ marginTop: 4 }}>
              {check.options.map((statement) => (
                <li key={statement.id}>
                  <MathText text={statement.text} /> — <strong>
                    {check.verdicts[statement.id] === undefined ? t('study.no_answer') : check.verdicts[statement.id] ? 'true' : 'false'}
                  </strong>
                </li>
              ))}
            </ol>
          ) : (
          <p style={{ whiteSpace: 'pre-wrap', marginTop: 4 }}>
            {(check.kind === 'mcq' ? check.options.filter((o) => check.optionIds.includes(o.id)).map((o) => o.text).join(' · ') : null) || check.responseText
              ? <MathText text={(check.kind === 'mcq' ? check.options.filter((o) => check.optionIds.includes(o.id)).map((o) => o.text).join(' · ') : null) || check.responseText || ''} />
              : <em>{t('study.nothing')}</em>}
          </p>
          )}

          {check.graderNote && (
            <div className="banner" style={{ marginBottom: 10 }}><MathText text={check.graderNote} /></div>
          )}

          {check.answerKey && (
            <>
              <div className="small" style={{ color: 'var(--dim)' }}>{t('study.the_answer')}</div>
              <p style={{ whiteSpace: 'pre-wrap', marginTop: 4 }}><MathText text={check.answerKey} /></p>
            </>
          )}

          {check.expectedSteps.length > 0 && (
            <ol className="small">
              {check.expectedSteps.map((step, i) => (
                <li key={i} style={check.missedStep === i + 1 ? { color: 'var(--danger)' } : undefined}>
                  <MathText text={step} />
                  {check.missedStep === i + 1 && <strong>{' '}{t('study.this_is_where_it_went')}</strong>}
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
    <Card title={t('study.measured_mastery')}>
      {!mastery ? (
        <Empty>{t('study.no_measurements_yet_for_this')}</Empty>
      ) : (
        <>
          <div className="row" style={{ marginBottom: 12 }}>
            <div className="stat">{pct(mastery.composite)}</div>
            <div className="spacer" />
            {mastery.integrityFlag === 'anomalous' && <Pill tone="warn">{t('study.unusually_fast_run')}</Pill>}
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
            {t('study.backedBy')}<strong>{mastery.effectiveEvidence.toFixed(1)}</strong>{t('study.effectiveEvidenceAfter', { attempts: mastery.evidenceCount })}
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
      <Card title={t('study.studied_it_another_way')}>
        <p className="small" style={{ marginTop: 0 }}>
          {t('study.worked_through_a_problem_sheet')}
        </p>
        <button className="btn small" onClick={() => setOpen(true)}>{t('study.record_it_by_hand')}</button>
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
    <Card title={t('study.record_an_attempt_by_hand')}>
      <div className="grid cols-2">
        <label className="field">
          {t('study.difficulty_attempted')}
          <select value={level} onChange={(e) => setLevel(e.target.value)}>
            {LEVELS.map((l) => <option key={l.value} value={l.value}>{t(l.labelKey)}</option>)}
          </select>
        </label>
        <label className="field">
          {t('study.what_it_tested')}
          <select value={dimension} onChange={(e) => setDimension(e.target.value)}>
            {DIMENSIONS.map((d) => <option key={d} value={d}>{d.replace('_', ' ')}</option>)}
          </select>
        </label>
      </div>

      <label className="field">
        {t('study.howDidItGo')} <strong className="mono">{pct(score)}</strong>
        <input type="range" min={0} max={1} step={0.05} value={score} style={fill(score)}
               onChange={(e) => setScore(Number(e.target.value))} />
      </label>

      <label className="field">
        {t('study.howSureWere')} <strong className="mono">{pct(selfConfidence)}</strong>
        <input type="range" min={0} max={1} step={0.05} value={selfConfidence} style={fill(selfConfidence)}
               onChange={(e) => setSelfConfidence(Number(e.target.value))} />
      </label>

      <label className="field">
        {t('study.minutes_it_took')}
        <input type="number" min={1} max={600} value={minutes}
               onChange={(e) => setMinutes(Number(e.target.value))} />
      </label>

      <label className="field">
        {t('study.notesLabel')} <span style={{ color: 'var(--dim)' }}>{t('study.optional')}</span>
        <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)}
                  maxLength={20000} placeholder={t('study.what_went_wrong_or_what')} />
      </label>

      <div className="row">
        <button className="btn small" onClick={() => setOpen(false)}>{t('study.close')}</button>
        <div className="spacer" />
        <button className="btn primary" onClick={() => void submit()} disabled={busy}>
          {busy ? t('study.recording') : t('study.record_attempt')}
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
    <Card title={t('study.how_to_study_this')}>
      <div className="row wrap" style={{ marginBottom: 8 }}>
        <strong>{method.name}</strong>
        <Pill tone={tone}>
          {method.basis === 'measured'
            ? t('study.measuredOnYou', { n: method.trials })
            : method.basis === 'exploring'
              ? t('study.stillFinding', { n: method.trials })
              : t('study.general_evidence_not_yours_yet')}
        </Pill>
        {method.expected !== null && method.interval && (
          <span className="mono small" style={{ color: 'var(--dim)' }}>
            {pct(method.expected)} ({pct(method.interval[0])}–{pct(method.interval[1])})
          </span>
        )}
        <div className="spacer" />
        {trial ? (
          <Pill tone="warn">{t('study.trial_running')}</Pill>
        ) : (
          <button className="btn sm" disabled={busy} onClick={() => void onStart()}>
            {t('study.try_it')}
          </button>
        )}
      </div>

      <p className="small" style={{ marginTop: 0 }}>{method.description}</p>
      <p className="small muted" style={{ marginBottom: 0 }}>{method.rationale.summary}</p>

      {trial && (
        <p className="small muted" style={{ marginBottom: 0 }}>
          {t('study.the_trial_closes_when_you')}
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
    <Card title={t('study.difficulty')}>
      <div className="row wrap" style={{ marginBottom: 10 }}>
        <div className="rungs" aria-label={t('study.rungOf', { rung: ladder.rung, total: ladder.rungs })}>
          {Array.from({ length: ladder.rungs }, (_, i) => (
            <i key={i} className={i < ladder.rung ? 'on' : ''} />
          ))}
        </div>
        <strong>{ladder.stage.replace('_', ' ')}</strong>
        <Pill tone={falling ? 'warn' : undefined}>
          {t('study.asking', { level: ladder.targetLevel.replace('_', ' ') })}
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
