import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { api, connect, ApiError, type Session, type Dashboard, type TermSourceView } from './api.ts';
import { Icon } from './icons.tsx';
import { Setup } from './views/Setup.tsx';
import { setLang, t, useLang, serverText } from './i18n.ts';
import { setTheme, useTheme, type ThemeChoice } from './theme.ts';
import { Today } from './views/Today.tsx';
import { Courses } from './views/Courses.tsx';
import { Study } from './views/Study.tsx';
import { Exams } from './views/Exams.tsx';
import { Data } from './views/Data.tsx';
import { Import } from './views/Import.tsx';
import { Notes } from './views/Notes.tsx';
import { Phone } from './views/Phone.tsx';
import { KnowledgeMap } from './views/Map.tsx';
import { Progress } from './views/Progress.tsx';
import { Day } from './views/Day.tsx';
import { TimeGuardStrip } from './views/TimeGuard.tsx';
import { Play, type PlayTab } from './views/Play.tsx';
import { Focus } from './views/Focus.tsx';
import { Inbox } from './views/Inbox.tsx';
import { Discover } from './views/Discover.tsx';
import { Intake } from './views/Intake.tsx';
import { Library } from './views/Library.tsx';
import { Cards } from './views/Cards.tsx';
import { Feynman } from './views/Feynman.tsx';
import { Practice } from './views/Practice.tsx';
import { Prepare } from './views/Prepare.tsx';
import { PossibleExam } from './views/PossibleExam.tsx';
import { CalendarPage } from './views/CalendarPage.tsx';
import { CoachPage } from './views/CoachPage.tsx';
import { MusicDock } from './music.tsx';
import { Palette, type PaletteChoice } from './palette.tsx';
import { YoutubeKeyCard } from './views/YoutubeKey.tsx';
import { SpendLimitCard, PhoneAiCard } from './views/AiKeys.tsx';
import { Share } from './views/Share.tsx';
import { watchShareAddress } from './share-handoff.ts';

export type View =
  | 'today' | 'day' | 'focus' | 'courses' | 'map' | 'import'
  | 'notes' | 'study' | 'exams' | 'progress' | 'phone' | 'data' | 'inbox' | 'discover' | 'intake' | 'library' | 'cards' | 'practice'
  | 'prepare' | 'possible' | 'calendar' | 'coach' | 'gym' | 'bites' | 'paths' | 'play' | 'ai' | 'feynman' | 'share';

/** Screens another screen may open with `goTo`. */
const GO_TARGETS: ReadonlySet<View> = new Set<View>(['today', 'day', 'calendar', 'courses', 'library', 'intake', 'import', 'notes', 'ai', 'paths', 'exams', 'cards', 'share', 'feynman']);

/** Opened as `/#calendar`: the calendar alone, in a window of its own. */
const STANDALONE_CALENDAR = window.location.hash === '#calendar';

export function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  // Where the student was when ATLAS was last closed: the screen, and the topic being studied.
  const lang = useLang();
  const theme = useTheme();
  // The core writes feedback and the weekly review in the language the window is in.
  useEffect(() => {
    if (session) void api.setUiLang(lang === 'tr' ? 'tr' : 'en').catch(() => undefined);
  }, [lang, session]);
  const [view, setViewState] = useState<View>(() => resumeState().view ?? 'today');
  // Whether an AI is connected, or knowingly declined: until one or the other, setup asks.
  const [aiSettled, setAiSettled] = useState<boolean | null>(null);
  const [studyNode, setStudyNodeState] = useState<{ nodeId: string; taskId: string | null; title: string; mode?: 'read' | 'test' } | null>(
    () => resumeState().study ?? null,
  );
  const setView = (next: View) => {
    setViewState(next);
    saveResume({ view: next });
  };
  // A screen asking for another one (`goTo` in ui.tsx): only names of screens that exist.
  useEffect(() => {
    const go = (e: Event) => {
      const next = (e as CustomEvent<unknown>).detail;
      if (typeof next === 'string' && GO_TARGETS.has(next as View)) setView(next as View);
    };
    window.addEventListener('atlas:go', go);
    return () => window.removeEventListener('atlas:go', go);
  });
  // A `.atlas` file double-clicked in Windows: the window opened it with the core and names it in
  // the address. Not in the calendar's own window, which the window never hands one to.
  useEffect(() => (STANDALONE_CALENDAR ? undefined : watchShareAddress()), []);
  const setStudyNode = (next: { nodeId: string; taskId: string | null; title: string; mode?: 'read' | 'test' } | null) => {
    setStudyNodeState(next);
    // Coming back reads where it was left: a check that was open is still open on the desk anyway.
    saveResume({ study: next ? { nodeId: next.nodeId, taskId: next.taskId, title: next.title } : null });
  };
  const [focusing, setFocusing] = useState(false);
  const [playTab, setPlayTab] = useState<PlayTab>('paths');
  const [fatal, setFatal] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; danger?: boolean } | null>(null);
  const [unread, setUnread] = useState(0);
  const [cardsDue, setCardsDue] = useState(0);
  const [mistakesOpen, setMistakesOpen] = useState(0);
  const [menuHidden, setMenuHiddenState] = useState(() => remembered('atlas.nav.hidden', false));
  const [palette, setPalette] = useState(false);
  // What the palette asked a screen to open: a note, a file at a page, cards matching some words.
  const [jump, setJump] = useState<{ noteId?: string; document?: { id: string; page: number | null }; cards?: string; n: number }>({ n: 0 });

  // Ctrl+K anywhere; "/" when not typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPalette((open) => !open);
      } else if (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        setPalette(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  /**
   * §45: nothing cheerful interrupts a focus session.
   *
   * The server has already recorded whatever this would have said and will replay it in the
   * debrief, so holding the toast costs the student nothing. Errors are the exception and always
   * show: a failure someone needs to act on is not a distraction, and swallowing it to protect
   * their flow would be protecting the wrong thing.
   */
  const notify = useCallback(
    (text: string, danger = false) => {
      if (focusing && !danger) return;
      setToast({ text, ...(danger ? { danger: true } : {}) });
      window.setTimeout(() => setToast(null), 5000);
    },
    [focusing],
  );

  const refresh = useCallback(async () => {
    try {
      setDashboard(await api.dashboard());
      api
        .aiChoice()
        .then((c) => setAiSettled(c.ready || c.declined))
        .catch(() => setAiSettled(true));
    } catch (e) {
      const message = e instanceof ApiError ? e.message : String(e);
      // A failure here usually means the core stopped, which the student needs to know
      // immediately — a stale dashboard would look like everything is fine.
      setFatal(message);
    }
  }, []);

  /**
   * How many things the system has said that nobody has read.
   *
   * Polled rather than pushed: the count changes when a background sweep decides something, which
   * is not a moment the browser is party to. A minute is far finer than the quarter-hour the sweep
   * runs on, and one small query a minute costs nothing next to being wrong about it all day.
   */
  const refreshUnread = useCallback(async () => {
    try {
      setUnread((await api.inbox(true)).unread);
    } catch {
      // A failing count is not worth a banner; the inbox itself will say so when it is opened.
    }
    try {
      const decks = await api.cardDecks();
      setCardsDue(decks.dueNow + Math.min(decks.newLeft, decks.decks.reduce((n, d) => n + d.fresh, 0)));
    } catch {
      // the Cards screen says so when it is opened
    }
    try {
      setMistakesOpen((await api.practice()).open);
    } catch {
      // the Practice screen says so when it is opened
    }
  }, []);

  useEffect(() => {
    void refreshUnread();
    const timer = window.setInterval(() => void refreshUnread(), 60_000);
    return () => window.clearInterval(timer);
  }, [refreshUnread]);

  /**
   * The phone, home again, hands over what it did away — by itself, with nobody pressing Sync.
   * Every few seconds the desk is asked whether anything came; when it did, the screens that show
   * it are loaded again and a line says what arrived. Coming back to the window does the same.
   */
  const phoneSeq = useRef<number | null>(null);
  const [dataStamp, setDataStamp] = useState(0);
  useEffect(() => {
    let live = true;
    const look = async () => {
      try {
        const seen = await api.phoneActivity(phoneSeq.current);
        if (!live) return;
        const arrived = Object.entries(seen.counts);
        if (phoneSeq.current !== null && seen.seq > phoneSeq.current && arrived.length > 0) {
          notify(t('app.fromYourPhone', { items: arrived.map(([kind, n]) => `${n} ${kind}`).join(', ') }));
          await refresh();
          await refreshUnread();
          setDataStamp((n) => n + 1);
        }
        phoneSeq.current = seen.seq;
      } catch {
        // The core is restarting, or asleep: the next look will do.
      }
    };
    const back = () => {
      if (document.visibilityState !== 'visible') return;
      void refresh();
      void refreshUnread();
      void look();
    };
    void look();
    const timer = window.setInterval(() => void look(), 8000);
    document.addEventListener('visibilitychange', back);
    return () => {
      live = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', back);
    };
  }, [notify, refresh, refreshUnread]);

  useEffect(() => {
    void (async () => {
      try {
        setSession(await connect());
        await refresh();
      } catch (e) {
        setFatal(e instanceof ApiError ? e.message : t('app.coreUnreachable'));
      }
    })();
  }, [refresh]);

  if (fatal) {
    return (
      <div className="center-screen">
        <div className="setup">
          <div className="card">
            <h1 style={{ marginBottom: 12 }}>{t('fatal.title')}</h1>
            <p className="muted" style={{ marginTop: 0 }}>{fatal}</p>
            <p className="small muted">{t('fatal.missing')}</p>
            <button className="btn" onClick={() => window.location.reload()}>{t('fatal.retry')}</button>
          </div>
        </div>
      </div>
    );
  }

  if (!session || !dashboard) {
    return <div className="center-screen"><p className="muted">{t('app.connecting_to_the_atlas_core')}</p></div>;
  }

  if (STANDALONE_CALENDAR) {
    document.title = 'ATLAS — Calendar';
    return (
      <div className="standalone">
        <main className="main">
          <CalendarPage notify={notify} standalone />
        </main>
        {toast && <div className={`toast${toast.danger ? ' danger' : ''}`}>{toast.text}</div>}
      </div>
    );
  }

  // No courses means the student has not set anything up yet; the dashboard would be empty
  // and confusing, so the wizard takes over until there is something to plan against.
  if (dashboard.courseCount === 0) {
    return <Setup onDone={() => void refresh()} notify={notify} />;
  }
  if (aiSettled === false) {
    return <Setup start="ai" onDone={() => void refresh()} notify={notify} />;
  }

  const openStudy = (nodeId: string, taskId: string | null, title: string, mode: 'read' | 'test' = 'read') => {
    setStudyNode({ nodeId, taskId, title, mode });
    setView('study');
  };

  const setMenuHidden = (hidden: boolean) => {
    setMenuHiddenState(hidden);
    remember('atlas.nav.hidden', hidden);
  };

  const groups: NavGroupSpec[] = [
    {
      key: 'day',
      label: t('nav.myDay'),
      items: [
        { id: 'today', label: t('nav.today'), count: dashboard.mission?.tasks.length ?? 0 },
        { id: 'day', label: t('nav.day') },
        { id: 'calendar', label: t('nav.calendar') },
        { id: 'focus', label: t('nav.focus') },
      ],
    },
    {
      key: 'learn',
      label: t('nav.learn'),
      items: [
        { id: 'study', label: t('nav.study') },
        { id: 'play', label: t('nav.play') },
        { id: 'cards', label: t('nav.cards'), count: cardsDue },
        { id: 'feynman', label: t('nav.feynman') },
        { id: 'practice', label: t('nav.practice'), count: mistakesOpen },
        { id: 'notes', label: t('nav.notes') },
        { id: 'prepare', label: t('nav.prepare') },
        { id: 'coach', label: t('nav.coach') },
        { id: 'map', label: t('nav.map') },
      ],
    },
    {
      key: 'courses',
      label: t('nav.coursesExams'),
      items: [
        { id: 'courses', label: t('nav.courses'), count: dashboard.courseCount },
        { id: 'exams', label: t('nav.exams'), count: dashboard.upcomingAssessments.length },
        { id: 'possible', label: t('nav.possible') },
        { id: 'progress', label: t('nav.progress') },
      ],
    },
    {
      key: 'find',
      label: t('nav.findAdd'),
      items: [
        // Every way of adding a file, and every file added, in one place.
        { id: 'library', label: t('nav.library') },
        { id: 'discover', label: t('nav.discover') },
        { id: 'share', label: t('nav.share') },
      ],
    },
    {
      key: 'system',
      label: t('nav.thisComputer'),
      items: [
        { id: 'inbox', label: t('nav.inbox'), count: unread },
        { id: 'phone', label: t('nav.phone') },
        { id: 'data', label: t('nav.data') },
        { id: 'ai', label: t('nav.ai') },
      ],
    },
  ];

  const screens = groups.flatMap((group) => group.items.map((item) => ({ id: item.id, label: item.label, group: group.label, also: ALSO[item.id] ?? '' })));

  const choose = (choice: PaletteChoice) => {
    setPalette(false);
    if (choice.kind === 'screen') {
      setView(choice.id as View);
      return;
    }
    const hit = choice.hit;
    if (hit.kind === 'topic' && hit.nodeId) openStudy(hit.nodeId, null, hit.title);
    else if (hit.kind === 'note') {
      setJump({ noteId: hit.id, n: jump.n + 1 });
      setView('notes');
    } else if ((hit.kind === 'file' || hit.kind === 'page') && hit.documentId) {
      setJump({ document: { id: hit.documentId, page: hit.page }, n: jump.n + 1 });
      setView('library');
    } else if (hit.kind === 'card') {
      setJump({ cards: hit.title.slice(0, 60), n: jump.n + 1 });
      setView('cards');
    }
  };

  return (
    <div className={`app${menuHidden ? ' menu-hidden' : ''}`}>
      <button
        className="menu-toggle"
        title={menuHidden ? t('app.show_the_menu') : t('app.hide_the_menu')}
        aria-label={menuHidden ? t('app.show_the_menu') : t('app.hide_the_menu')}
        onClick={() => setMenuHidden(!menuHidden)}
      >
        {menuHidden ? '☰' : '«'}
      </button>
      <nav className="sidebar" hidden={menuHidden}>
        <div className="brand">ATL<span>AS</span></div>
        <button className="nav-search" onClick={() => setPalette(true)} title={t('app.go_to_a_screen_or')}>
          <span>{t('app.search')}</span>
          <kbd>{t('app.ctrl_k')}</kbd>
        </button>

        {groups.map((group) => (
          <NavGroup key={group.key} group={group} view={view} set={setView} />
        ))}

        <div className="lang-switch" role="group" aria-label={t('nav.language')}>
          {(['tr', 'en'] as const).map((l) => (
            <button key={l} className={lang === l ? 'on' : ''} onClick={() => setLang(l)}>{l.toUpperCase()}</button>
          ))}
        </div>
        <div className="lang-switch" role="group" aria-label={t('nav.theme')}>
          {([
            ['dark', '🌙', 'nav.theme.dark'],
            ['light', '☀', 'nav.theme.light'],
            ['system', 'A', 'nav.theme.system'],
          ] as const).map(([value, glyph, label]) => (
            <button key={value} className={theme === value ? 'on' : ''} title={t(label)} aria-label={t(label)} onClick={() => setTheme(value as ThemeChoice)}>
              {glyph}
            </button>
          ))}
        </div>

        <div className="sidebar-foot">
          <div className="level-chip"><span className="level-n">{dashboard.level.level}</span><span>{serverText(dashboard.level.title)}</span></div>
          <div style={{ margin: '6px 0' }}>
            <div className="bar"><i style={{ width: `${xpPct(dashboard)}%` }} /></div>
          </div>
          <div>{t('app.xp', { xpTotal: dashboard.level.xpTotal })}</div>
        </div>
      </nav>

      <main className="main">
        <TimeGuardStrip notify={notify} />
        {dashboard.warnings.map((w) => (
          <div key={w} className="banner warn">{w}</div>
        ))}
        <TermSourceBanner notify={notify} />

        <Fragment key={RELOADS.has(view) ? `${view}-${dataStamp}` : view}>
        {view === 'today' && (
          <Today dashboard={dashboard} refresh={refresh} notify={notify} onStudy={openStudy} onOpen={(next) => setView(next as View)} />
        )}
        {view === 'day' && <Day notify={notify} />}
        {view === 'calendar' && <CalendarPage notify={notify} />}
        {view === 'focus' && (
          <Focus notify={notify} refresh={refresh} onFocusChange={setFocusing} onStudy={openStudy} />
        )}
        {view === 'courses' && <Courses notify={notify} refresh={refresh} onStudy={openStudy} />}
        {view === 'discover' && <Discover notify={notify} refresh={() => void refresh()} />}
        {view === 'map' && (
          <KnowledgeMap
            notify={notify}
            onStudy={openStudy}
            onOpenNote={(id) => {
              setJump({ noteId: id, n: jump.n + 1 });
              setView('notes');
            }}
          />
        )}
        {view === 'library' && <Library notify={notify} refresh={refresh} {...(jump.document ? { open: { ...jump.document, n: jump.n } } : {})} />}
        {view === 'cards' && <Cards notify={notify} onChanged={() => void refreshUnread()} {...(jump.cards ? { find: { text: jump.cards, n: jump.n } } : {})} />}
        {view === 'practice' && <Practice notify={notify} refresh={async () => { await refresh(); await refreshUnread(); }} onStudy={openStudy} />}
        {view === 'intake' && <Intake notify={notify} refresh={() => void refresh()} />}
        {view === 'share' && <Share notify={notify} refresh={() => void refresh()} />}
        {view === 'import' && <Import notify={notify} refresh={refresh} />}
        {view === 'notes' && <Notes notify={notify} {...(jump.noteId ? { open: { id: jump.noteId, n: jump.n } } : {})} />}
        {view === 'phone' && <Phone notify={notify} />}
        {view === 'study' && <Study target={studyNode} notify={notify} refresh={refresh} />}
        {view === 'exams' && <Exams notify={notify} refresh={refresh} />}
        {view === 'prepare' && <Prepare notify={notify} onStudy={openStudy} />}
        {view === 'coach' && <CoachPage notify={notify} onStudy={openStudy} />}
        {(view === 'play' || view === 'paths' || view === 'bites' || view === 'gym') && (
          <Play tab={view === 'play' ? playTab : view} onTab={(t) => { setPlayTab(t); setView('play'); }} notify={notify} onStudy={openStudy} />
        )}
        {view === 'possible' && <PossibleExam notify={notify} refresh={refresh} />}
        {view === 'progress' && <Progress notify={notify} />}
        {view === 'inbox' && (
          <Inbox
            notify={notify}
            refreshCount={() => void refreshUnread()}
            onOpen={(next) => setView(next as View)}
          />
        )}
        {view === 'data' && <Data session={session} notify={notify} />}
        {view === 'feynman' && <Feynman notify={notify} />}
        {view === 'ai' && (
          <>
            <Setup start="ai" embedded onDone={() => setView('today')} notify={notify} />
            <SpendLimitCard notify={notify} />
            <PhoneAiCard notify={notify} />
            <YoutubeKeyCard notify={notify} />
          </>
        )}
        </Fragment>
      </main>

      {palette && <Palette screens={screens} onChoose={choose} onClose={() => setPalette(false)} />}
      <MusicDock />
      {toast && <div className={`toast${toast.danger ? ' danger' : ''}`}>{toast.text}</div>}
    </div>
  );
}

/** Screens that show what the phone hands over, loaded again when it arrives. Not Study or Notes: they hold work in progress. */
const RELOADS = new Set<View>(['today', 'cards', 'practice', 'exams', 'calendar', 'progress', 'coach', 'gym', 'inbox', 'day']);

/** Other words for a screen, so the palette finds it by what it does. */
/**
 * The term's dates, when they came from the university's calendar and nobody has looked yet: the
 * source, and one click to say they are right. Gone once confirmed.
 */
function TermSourceBanner({ notify }: { notify: (t: string, danger?: boolean) => void }) {
  useLang();
  const [source, setSource] = useState<TermSourceView | null>(null);
  useEffect(() => {
    void api.termSource().then((r) => setSource(r.source)).catch(() => setSource(null));
  }, []);
  if (!source || source.confirmed) return null;
  return (
    <div className="banner warn">
      {t('term.banner', { title: source.title })}{' '}
      <a href={source.url} target="_blank" rel="noopener noreferrer">{t('term.banner.check')}</a>{' '}
      <button
        className="btn small"
        onClick={() =>
          void api
            .confirmTermSource()
            .then(setSource)
            .catch((e: unknown) => notify(e instanceof ApiError ? e.message : String(e), true))
        }
      >
        {t('common.confirm')}
      </button>
    </div>
  );
}

const ALSO: Partial<Record<View, string>> = {
  today: 'home dashboard plan next',
  day: 'timetable travel alarms places',
  calendar: 'week events',
  focus: 'timer session pomodoro',
  study: 'read reader pdf tutor check test',
  cards: 'flashcards anki review',
  practice: 'mistakes errors mixed set interleaved',
  notes: 'notebook write graph',
  prepare: 'next class lecture',
  gym: 'reflex drills comprehension stuck problem',
  coach: 'weekly review gaps',
  map: 'graph prerequisites topics',
  courses: 'syllabus weeks assessments',
  exams: 'mock paper past questions dates',
  possible: 'predicted exam lecturer',
  progress: 'xp level achievements streak',
  library: 'files pdf upload import add',
  discover: 'lessons videos puzzles readings',
  inbox: 'notices messages',
  phone: 'pair apk',
  data: 'backup models ai sync',
};

interface ResumeState {
  view?: View;
  study?: { nodeId: string; taskId: string | null; title: string } | null;
}

function resumeState(): ResumeState {
  try {
    const parsed = JSON.parse(localStorage.getItem('atlas.resume') ?? '{}') as ResumeState;
    return typeof parsed === 'object' && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

function saveResume(patch: ResumeState): void {
  try {
    localStorage.setItem('atlas.resume', JSON.stringify({ ...resumeState(), ...patch }));
  } catch {
    // Not remembered; it still works for this session.
  }
}

interface NavGroupSpec {
  readonly key: string;
  readonly label: string;
  readonly items: readonly { id: View; label: string; count?: number }[];
}

/** Remembered on this computer only: which groups were folded, and whether the menu was hidden. */
const remembered = (key: string, fallback: boolean): boolean => {
  try {
    const value = localStorage.getItem(key);
    return value === null ? fallback : value === '1';
  } catch {
    return fallback;
  }
};
const remember = (key: string, value: boolean): void => {
  try {
    localStorage.setItem(key, value ? '1' : '0');
  } catch {
    // Not remembered; it still works for this session.
  }
};

/**
 * A group of screens that folds. A folded group still shows the sum of its counts, and the group
 * holding the open screen is always unfolded — the screen you are on never hides in the menu.
 */
function NavGroup({ group, view, set }: { group: NavGroupSpec; view: View; set: (v: View) => void }) {
  // Folded unless the student unfolded it.
  const [open, setOpen] = useState(() => remembered(`atlas.nav2.${group.key}`, false));
  const holdsCurrent = group.items.some((item) => item.id === view);
  const shown = open || holdsCurrent;
  const total = group.items.reduce((sum, item) => sum + (item.count ?? 0), 0);
  return (
    <div className="nav-group">
      <button
        className="nav-group-head"
        aria-expanded={shown}
        onClick={() => {
          setOpen(!shown);
          remember(`atlas.nav2.${group.key}`, !shown);
        }}
      >
        <span className="nav-caret">{shown ? '▾' : '▸'}</span>
        <span>{group.label}</span>
        {!shown && total > 0 && <span className="nav-count">{total}</span>}
      </button>
      {shown && group.items.map((item) => (
        <NavItem key={item.id} id={item.id} view={view} set={set} label={item.label} {...(item.count !== undefined ? { count: item.count } : {})} />
      ))}
    </div>
  );
}

function NavItem({
  id, view, set, label, count,
}: { id: View; view: View; set: (v: View) => void; label: string; count?: number }) {
  return (
    <button className="nav-item" aria-current={view === id} onClick={() => set(id)}>
      <Icon name={id} size={17} />
      <span className="nav-label">{label}</span>
      {count !== undefined && count > 0 && <span className="nav-count">{count}</span>}
    </button>
  );
}

function xpPct(d: Dashboard): number {
  const span = d.level.xpIntoLevel + d.level.xpToNext;
  return span === 0 ? 0 : Math.round((d.level.xpIntoLevel / span) * 100);
}
