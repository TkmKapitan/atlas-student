import { TripScreen } from './TripScreen.tsx';
import { AwayScreen } from './AwayScreen.tsx';
import { AloneScreen } from './AloneScreen.tsx';
import { forgetAi } from './ai.ts';
import { forgetAwayPack } from './awaypack.ts';
import { MenuFab, useClosedGroups } from './menu.tsx';
import { cameraAvailable, takePhoto } from './camera.ts';
import { PlayScreen } from './PlayScreen.tsx';
import { ShareScreen, type ShareIn } from './ShareScreen.tsx';
import { onIncoming, takeIncoming, isShareFile } from './share.ts';
import { keepToSend, keptFiles, refusalOf, sendKept, type KeptFile } from './outbox.ts';
import { Fragment, useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { phone, type Bundle, type LinkState } from './store.ts';
import { pair, ping, sync, snap, unreachable as unreachableDesk } from './link.ts';
import { connect, stayConnected } from './connection.ts';
import { permission, schedule, type PlannedAlarm } from './alarms.ts';
import { SettingsScreen, FirstRunNotices } from './SettingsScreen.tsx';
import './theme.ts';
import { Read } from './Read.tsx';
import { CalendarScreen, CoursesScreen, DiscoverScreen } from './DeskScreens.tsx';
import { CoachScreen } from './GymScreens.tsx';
import { CardsScreen } from './CardScreens.tsx';
import { PracticeScreen, ResultsScreen, SearchScreen } from './PracticeScreens.tsx';
import { MapScreen, StudyScreen, NoteEditor, PrepareScreen, ExamsScreen, PossibleScreen, ProgressScreen, InboxScreen } from './MoreScreens.tsx';
import type { PhoneNote } from './Read.tsx';
import { cardStore, dueNow } from './cards.ts';
import { keepHomeSyncSupplied, homeSyncAvailable, goHomeNow, catchUp } from './home.ts';
import { t, tp, serverText, serverSentences, useLang, type Key } from '../../desktop/src/i18n.ts';
import { UpdateBanner } from './UpdateCard.tsx';

/**
 * The phone.
 *
 * The screens, behind a menu at the bottom right: what is happening now, the week, the courses and
 * Discover from the desk, a photo for the pile, the trip that
 * just happened, something to read on the bus, and the desk this phone is paired with.
 *
 * Every screen works with no network. What the phone shows is what it last heard, with the age of
 * that answer stated plainly at the top — a plan from four days ago and a plan from four minutes
 * ago must not look the same, because one of them is worth acting on.
 */
type Screen = 'now' | 'cards' | 'practice' | 'results' | 'search' | 'study' | 'prepare' | 'exams' | 'possible' | 'progress' | 'inbox' | 'map' | 'calendar' | 'courses' | 'coach' | 'gym' | 'discover' | 'snap' | 'trip' | 'read' | 'desk' | 'bites' | 'paths' | 'play' | 'away' | 'share' | 'alone' | 'settings';

function PairFirst() {
  return (
    <section className="card">
      <h2>{t('m_app.not_paired')}</h2>
      <p className="muted">{t('m_app.pair_with_the_desk_first')}</p>
    </section>
  );
}

export function App() {
  // Drawn again when the language changes.
  useLang();
  const state = useSyncExternalStore(phone.subscribe, phone.get);
  const [screen, setScreen] = useState<Screen>('now');
  const [menuOpen, setMenuOpen] = useState(false);
  const [closedGroups, toggleGroup] = useClosedGroups();
  const [fabLeft, setFabLeft] = useState(false);
  const [busy, setBusy] = useState(false);
  const [studyTarget, setStudyTarget] = useState<{ nodeId: string; title: string } | null>(null);
  const [editingNote, setEditingNote] = useState<PhoneNote | 'new' | null>(null);
  const [reminder, setReminder] = useState<number | null>(reminderHour);
  // A friend's file the app was opened with ("Open with ATLAS" in WhatsApp or Files): straight to Share.
  // A tablet's notes or photos shared to ATLAS ("Share → ATLAS" in Samsung Notes, GoodNotes…): to Snap.
  const [shareIn, setShareIn] = useState<ShareIn | null>(null);
  const [snapIn, setSnapIn] = useState<SnapIn | null>(null);
  useEffect(() => {
    const look = async () => {
      const files: File[] = [];
      const tooBig: string[] = [];
      for (let i = 0; i < 10; i++) {
        const got = await takeIncoming().catch(() => null);
        if (!got) break;
        const name = 'file' in got ? got.file.name : got.tooBig;
        if (isShareFile(name)) {
          setShareIn((prev) => ({ ...got, n: (prev?.n ?? 0) + 1 }));
          setScreen('share');
          setMenuOpen(false);
        } else if ('file' in got) files.push(got.file);
        else tooBig.push(got.tooBig);
      }
      if (files.length > 0 || tooBig.length > 0) {
        setSnapIn((prev) => ({ files, tooBig, n: (prev?.n ?? 0) + 1 }));
        setScreen('snap');
        setMenuOpen(false);
      }
    };
    void look();
    return onIncoming(() => void look());
  }, []);

  const doSync = useCallback(async () => {
    setBusy(true);
    try {
      await connect(true);
    } finally {
      setBusy(false);
    }
  }, []);

  // Stay connected, KDE Connect style: on opening, on coming back to the front, when the network
  // changes and every few minutes, the phone looks for the desk and catches up with it. Failure is
  // ordinary here and shown as a light, not an error: the screens already say how old they are.
  // A screen opens at its top: the last screen's scroll belongs to the last screen.
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [screen]);

  const token = state.desk?.token ?? null;
  useEffect(() => (token ? stayConnected() : undefined), [token]);

  // The native job that goes home with the app closed: kept supplied, and read back on opening.
  useEffect(() => keepHomeSyncSupplied(), []);

  // Hand everything to whatever can ring it, every time the plan changes: the evening reminder,
  // the reminders before classes and exams of the hours ahead, the journey's alarms, and anything
  // new the desk decided to say. The phone rings them itself, with the app closed and away from home.
  useEffect(() => {
    const bundle = state.bundle;
    if (!bundle) return;
    const alarms = bundle.alarms ?? [];
    const fresh = freshNotices(bundle);
    void (async () => {
      const ringing = await schedule([
      ...studyReminders(bundle, reminder),
      ...(bundle.upcoming ?? []).map(upcomingAlarm),
      ...fresh.map((n, i) => ({ key: `notice-${n.id}`, title: serverText(n.title), body: n.body ? serverText(n.body) : '', at: new Date(Date.now() + 3000 + i * 1500).toISOString() })),
      ...alarms.flatMap((alarm) => [
        {
          key: `${alarm.id}-wake`,
          title: t('m_app.timeToGetUp'),
          body: t('m_app.alarmWakeBody', { title: alarm.title, at: clock(alarm.targetAt), leave: clock(alarm.departAt) }),
          at: alarm.wakeAt,
        },
        {
          key: `${alarm.id}-leave`,
          title: t('m_app.leaveNow'),
          body: t('m_app.alarmLeaveBody', { title: alarm.title, travel: alarm.travelMinutes, margin: alarm.marginMinutes }),
          at: alarm.departAt,
        },
      ]),
      ]);
      // Said once: a notice handed to the phone is not rung again at the next sync.
      if (ringing === 'system' && (await permission()) === 'granted') rememberShown(fresh.map((n) => n.id));
    })();
  }, [state.bundle, reminder]);

  return (
    <div className="phone">
      <header className="bar">
        <strong>{t('m_app.atlas')}</strong>
        <span className="spacer" />
        <Freshness fetchedAt={state.fetchedAt} date={state.bundle?.date ?? null} />
        {state.desk && <LinkLight link={state.link} />}
        <button className="btn small" disabled={busy || !state.desk} onClick={() => void doSync()}>
          {busy ? '…' : t('m_app.sync')}
        </button>
      </header>

      <main className="screen">
        {screen === 'now' && <UpdateBanner />}
        {screen === 'now' && (
          <Now bundle={state.bundle} queued={state.queue.length} dismissed={state.readQueue} go={setScreen} />
        )}
        {screen === 'cards' && <CardsScreen />}
        {screen === 'away' && <AwayScreen />}
        {screen === 'alone' && <AloneScreen />}
        {screen === 'practice' && (state.desk ? <PracticeScreen /> : <PairFirst />)}
        {screen === 'results' && (state.desk ? <ResultsScreen /> : <PairFirst />)}
        {screen === 'search' && (state.desk ? <SearchScreen /> : <PairFirst />)}
        {screen === 'snap' && <Snap paired={state.desk !== null} handed={snapIn} />}
        {screen === 'trip' && <TripScreen bundle={state.bundle} onLogged={() => setScreen('now')} />}
        {screen === 'read' &&
          (editingNote ? (
            <NoteEditor note={editingNote === 'new' ? null : editingNote} onDone={() => setEditingNote(null)} />
          ) : (
            <Read
              notes={state.bundle?.notes ?? []}
              {...(state.desk ? { onEdit: (n: PhoneNote) => setEditingNote(n), onNew: () => setEditingNote('new') } : {})}
            />
          ))}
        {screen === 'study' && (state.desk ? <StudyScreen target={studyTarget} onPick={() => setStudyTarget(null)} /> : <PairFirst />)}
        {screen === 'map' && (state.desk ? <MapScreen onStudy={(nodeId, title) => { setStudyTarget({ nodeId, title }); setScreen('study'); }} /> : <PairFirst />)}
        {screen === 'prepare' && (state.desk ? <PrepareScreen /> : <PairFirst />)}
        {screen === 'exams' && (state.desk ? <ExamsScreen /> : <PairFirst />)}
        {screen === 'possible' && (state.desk ? <PossibleScreen /> : <PairFirst />)}
        {screen === 'progress' && (state.desk ? <ProgressScreen /> : <PairFirst />)}
        {screen === 'inbox' && (state.desk ? <InboxScreen /> : <PairFirst />)}
        {screen === 'desk' && <Desk />}
        {screen === 'settings' && (
          <SettingsScreen
            reminder={reminder}
            onReminder={(hour) => {
              try {
                localStorage.setItem(REMINDER_KEY, hour === null ? 'off' : String(hour));
              } catch {
                // Not kept: it applies until the app closes.
              }
              setReminder(hour);
            }}
          />
        )}
        {screen === 'calendar' && (state.desk ? <CalendarScreen /> : <PairFirst />)}
        {screen === 'courses' && (state.desk ? <CoursesScreen /> : <PairFirst />)}
        {screen === 'discover' && (state.desk ? <DiscoverScreen /> : <PairFirst />)}
        {screen === 'coach' && (state.desk ? <CoachScreen /> : <PairFirst />)}
        {screen === 'share' && <ShareScreen paired={!!state.desk} handed={shareIn} />}
        {(screen === 'play' || screen === 'gym' || screen === 'bites' || screen === 'paths') && <PlayScreen key={screen} paired={!!state.desk} {...(screen === 'play' ? {} : { initial: screen })} />}
      </main>

      {menuOpen && <div className="menu-overlay" onClick={() => setMenuOpen(false)} />}
      {menuOpen && (
        <nav className={`menu-panel${fabLeft ? ' left' : ''}`} aria-label={t('m_app.menu')}>
          {state.desk && <p className={`menu-link ${state.link.state}`}>{linkLine(state.link)}</p>}
          {SCREENS.map(([id, label, group], i) => (
            <Fragment key={id}>
            {(i === 0 || SCREENS[i - 1]![2] !== group) && (
              <button className="menu-group" aria-expanded={!closedGroups.has(group)} onClick={() => toggleGroup(group)}>
                <span>{t(`m_nav.group.${GROUP_KEY[group] ?? 'phone'}` as Key)}</span>
                <span className="menu-caret">{closedGroups.has(group) ? '▸' : '▾'}</span>
              </button>
            )}
            {!closedGroups.has(group) && <button
              key={id}
              className={`menu-item${screen === id ? ' active' : ''}`}
              onClick={() => {
                setScreen(id);
                setMenuOpen(false);
              }}
            >
              {t(`m_nav.${id}` as Key) || label}
              {id === 'trip' && state.queue.length > 0 && <span className="badge">{state.queue.length}</span>}
            </button>}
            </Fragment>
          ))}
        </nav>
      )}
      <FirstRunNotices go={(next) => { setScreen(next); setMenuOpen(false); }} />
      <MenuFab open={menuOpen} onToggle={() => setMenuOpen((v) => !v)} onSide={setFabLeft}>
        {menuOpen ? '×' : '☰'}
        {!menuOpen && state.queue.length > 0 && <span className="badge">{state.queue.length}</span>}
      </MenuFab>
    </div>
  );
}

/** The menu, top to bottom: the morning first, then the desk's screens, then the setup. */
/** The menu's groups, by the English name the list below uses. */
const GROUP_KEY: Readonly<Record<string, string>> = { 'My day': 'myday', 'Learn': 'learn', 'Courses & exams': 'courses', 'Find': 'find', 'This phone': 'phone' };

const SCREENS: readonly (readonly [Screen, string, string])[] = [
  ['now', 'Now', 'My day'],
  ['calendar', 'Calendar', 'My day'],
  ['trip', 'Trip', 'My day'],
  ['snap', 'Snap', 'My day'],
  ['away', 'Away (trip)', 'My day'],
  ['study', 'Study', 'Learn'],
  ['alone', 'On my own', 'Learn'],
  ['play', 'Play', 'Learn'],
  ['cards', 'Cards', 'Learn'],
  ['practice', 'Practice', 'Learn'],
  ['read', 'Notes', 'Learn'],
  ['prepare', 'Prepare', 'Learn'],
  ['coach', 'Coach', 'Learn'],
  ['map', 'Knowledge map', 'Learn'],
  ['courses', 'Courses', 'Courses & exams'],
  ['exams', 'Exams', 'Courses & exams'],
  ['results', 'Results', 'Courses & exams'],
  ['possible', 'Possible exam', 'Courses & exams'],
  ['progress', 'Progress', 'Courses & exams'],
  ['discover', 'Discover', 'Find'],
  ['search', 'Search', 'Find'],
  ['share', 'Share', 'Find'],
  ['settings', 'Settings', 'This phone'],
  ['inbox', 'Inbox', 'This phone'],
  ['desk', 'Desk', 'This phone'],
];

// --- snap --------------------------------------------------------------------

/** Files shared to ATLAS from another app (a tablet's notes, photos), for Snap to send. */
type SnapIn = { files: File[]; tooBig: string[]; n: number };

/**
 * A photo of the board — or a tablet's notes as a PDF — straight to the desk.
 *
 * The camera button opens the camera itself; the other picks photos or PDFs. Nothing else is
 * asked — which course, which week — because the desk works that out from the time the photo was
 * taken and what is written on it. A note app's "Share → ATLAS" lands here too. If the desk cannot
 * be reached the files are kept on the phone and go by themselves the next time it is home.
 */
function Snap({ paired, handed }: { paired: boolean; handed: SnapIn | null }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [kept, setKept] = useState<KeptFile[]>([]);

  const refreshKept = useCallback(() => void keptFiles().then(setKept).catch(() => setKept([])), []);
  useEffect(refreshKept, [refreshKept]);

  const send = async (all: File[], tooBig: string[] = []) => {
    const refused = [...tooBig.map((n) => `${n}: ${t('m_app.snapTooBig')}`)];
    const files = all.filter((f) => {
      const why = refusalOf(f);
      if (why) refused.push(`${f.name}: ${serverText(why)}`);
      return why === null;
    });
    if (files.length === 0) {
      if (refused.length > 0) setMessage({ text: refused.join(' · '), ok: false });
      return;
    }
    setBusy(true);
    setMessage(null);
    const result = await snap(files);
    if (result.ok && result.value) {
      setMessage({ text: [t('m_app.snapSent', { n: result.value.queued }), ...refused].join(' · '), ok: refused.length === 0 });
    } else if (unreachableDesk(result.message)) {
      // Away: kept for home, and sent by themselves when the phone is next on the desk's Wi-Fi.
      const k = await keepToSend(files);
      setMessage({ text: [t('m_app.snapKept', { n: k.kept }), ...k.refused.map((n) => `${n}: ${t('m_app.snapFull')}`), ...refused].join(' · '), ok: k.kept > 0 });
      refreshKept();
    } else {
      setMessage({ text: [serverText(result.message), ...refused].join(' · '), ok: false });
    }
    setBusy(false);
  };

  // Shared to ATLAS from another app: sent at once (or kept for home).
  useEffect(() => {
    if (handed && paired) void send(handed.files, handed.tooBig);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handed?.n, paired]);

  const sendKeptNow = async () => {
    setBusy(true);
    const n = await sendKept().catch(() => 0);
    setBusy(false);
    refreshKept();
    setMessage(n > 0 ? { text: t('m_app.snapSent', { n }), ok: true } : { text: t('m_app.snapStillAway'), ok: false });
  };

  const pick = (list: FileList | null) => {
    const files = list ? [...list].slice(0, 10) : [];
    void send(files);
  };

  if (!paired) {
    return (
      <Card title={t('m_app.snap')}>
        <p className="muted">{t('m_app.pair_with_the_desk_first_2')}</p>
      </Card>
    );
  }

  return (
    <Card title={t('m_app.snap_the_board')}>
      {cameraAvailable() ? (
        // The camera app itself; the picture is kept in the gallery (Pictures/ATLAS) and sent here.
        <button
          className={`btn primary wide snap-button${busy ? ' disabled' : ''}`}
          disabled={busy}
          onClick={() => {
            void takePhoto()
              .then((file) => file && send([file]))
              .catch((e: unknown) => setMessage({ text: serverText(e instanceof Error ? e.message : String(e)), ok: false }));
          }}
        >
          {busy ? t('m_app.sending') : t('m_app.take_a_photo')}
        </button>
      ) : (
        <label className={`btn primary wide snap-button${busy ? ' disabled' : ''}`}>
          {busy ? t('m_app.sending') : t('m_app.take_a_photo')}
          <input type="file" accept="image/jpeg,image/png" capture="environment" hidden disabled={busy} onChange={(e) => pick(e.target.files)} />
        </label>
      )}
      <label className={`btn wide${busy ? ' disabled' : ''}`} style={{ marginTop: 10 }}>
        {t('m_app.snapChoose')}
        <input type="file" accept="image/jpeg,image/png,application/pdf,.pdf" multiple hidden disabled={busy} onChange={(e) => pick(e.target.files)} />
      </label>
      {message && (
        <p className={message.ok ? 'ok' : 'warn'} style={{ marginTop: 12 }}>
          {message.text}
        </p>
      )}
      {kept.length > 0 && (
        <div className="snap-kept" style={{ marginTop: 10 }}>
          <p className="small" style={{ margin: '0 0 6px' }}>{t('m_app.snapWaiting', { n: kept.length })}</p>
          <button className="btn wide" disabled={busy} onClick={() => void sendKeptNow()}>
            {t('m_app.snapSendNow')}
          </button>
        </div>
      )}
      <p className="small muted" style={{ marginTop: 12 }}>
        {t('m_app.up_to_10_at_a')}
      </p>
      <p className="small muted">{t('m_app.snapTablet')}</p>
    </Card>
  );
}

// --- now ---------------------------------------------------------------------

function Now({
  bundle,
  queued,
  dismissed,
  go,
}: {
  bundle: Bundle | null;
  queued: number;
  dismissed: readonly string[];
  go: (screen: Screen) => void;
}) {
  const [, tick] = useState(0);

  // A countdown that does not count is a picture of a number. One minute is enough: this is a
  // "leave in twelve minutes" screen, not a stopwatch.
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(timer);
  }, []);

  if (!bundle) {
    return (
      <Card title={t('m_app.nothing_yet')}>
        <p>{t('m_app.pair_this_phone_with_the')}</p>
      </Card>
    );
  }

  const alarm = bundle.alarms[0];
  const journey = bundle.journey;

  // Dismissed here but not yet admitted to the desk — the desk will keep sending them until it
  // is told, and a card that comes back after being cleared is one the student stops reading.
  const notices = bundle.notices.filter((notice) => !dismissed.includes(notice.id));

  return (
    <>
      {notices.map((notice) => (
        <Card key={notice.id} title={serverText(notice.title)}>
          {notice.body && <p className="small">{serverText(notice.body)}</p>}
          <div className="row spread small">
            <Pill tone={notice.severity === 'urgent' ? 'danger' : notice.severity === 'warning' ? 'warn' : undefined}>
              {notice.severity}
            </Pill>
            <button className="btn small" onClick={() => phone.dismissNotice(notice.id)}>
              {t('m_app.got_it')}
            </button>
          </div>
        </Card>
      ))}

      <Runway runway={bundle.runway} go={go}>
        <Quests quests={bundle.quests} go={go} />
      </Runway>

      {alarm ? (
        <Card title={alarm.title}>
          <div className="big">{clock(alarm.departAt)}</div>
          <div className="muted">{t('m_app.leave', { departAt: until(alarm.departAt) })}</div>

          <div className="row spread small" style={{ marginTop: 10 }}>
            <span>{t('m_app.up_at', { wakeAt: clock(alarm.wakeAt) })}</span>
            <span>{t('m_app.there_by', { targetAt: clock(alarm.targetAt) })}</span>
          </div>

          <p className="small muted">{alarm.why}</p>
          <Pill tone={alarm.freshness === 'observed' ? 'ok' : 'warn'}>{alarm.freshness}</Pill>
        </Card>
      ) : (
        <Card title={t('m_app.today')}>
          <p>{bundle.journeyNote ?? t('m_app.nothing_to_be_anywhere_for')}</p>
        </Card>
      )}

      {journey && (
        <Card title={t('m_app.the_way_there')}>
          {journey.transfer && (
            <p className="change">
              {t('m_app.changeAt')}<strong>{journey.transfer.label}</strong>
              {journey.transfer.walkMinutes > 0 && t('m_app.walkTail', { minutes: journey.transfer.walkMinutes })}
            </p>
          )}
          <ol className="steps">
            {journey.steps.map((step, i) => (
              <li key={i}>{step}</li>
            ))}
          </ol>
          <p className="small muted">{journey.note}</p>
        </Card>
      )}

      {bundle.commute && (
        <Card title={t('m_app.usually')}>
          <p className="small">{bundle.commute.summary}</p>
        </Card>
      )}

      {bundle.mission && (
        <Card title={t('m_app.today_s_study')}>
          <p className="small">{serverSentences(bundle.mission.headline)}</p>
          <ul className="tasks">
            {bundle.mission.tasks.map((task) => (
              <li key={task.id} className={task.done ? 'done' : undefined}>
                <span>{serverText(task.title)}</span>
                <span className="muted">{task.minutes}′</span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {queued > 0 && (
        <Card title={t('m_app.waiting_to_be_sent')}>
          <p className="small">
            {t('m_app.tripsLogged', { trips: tp('m_app.trips', queued) })}
          </p>
        </Card>
      )}
    </>
  );
}



// --- the desk ----------------------------------------------------------------

function Desk() {
  const state = useSyncExternalStore(phone.subscribe, phone.get);
  const [url, setUrl] = useState(() => state.desk?.url ?? guessDeskUrl());
  const [code, setCode] = useState('');
  const [name, setName] = useState('Phone');
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const connect = async () => {
    setBusy(true);
    setMessage(null);
    const result = await pair(url.trim(), code.trim(), name.trim() || 'Phone');
    setMessage(result.ok ? t('m_app.pairedFetching') : serverText(result.message));
    if (result.ok) await sync();
    setBusy(false);
  };

  const check = async () => {
    if (!state.desk) return;
    setBusy(true);
    const result = await ping(state.desk.url, state.desk.token);
    setMessage(serverText(result.message));
    setBusy(false);
  };

  return (
    <>
      {state.desk ? (
        <Card title={t('m_app.paired')}>
          <p className="small">
            {state.desk.deviceName} — {state.desk.url}
          </p>
          <p className="small muted">
            {state.lastSync
              ? t('m_app.lastTalked', { at: ago(state.lastSync.at), message: serverText(state.lastSync.message) })
              : t('m_app.not_yet_synced')}
          </p>
          <div className="row">
            <button className="btn" disabled={busy} onClick={() => void check()}>
              {t('m_app.is_it_there')}
            </button>
            <button className="btn" disabled={busy} onClick={() => void sync()}>
              {t('m_app.fetch_the_day')}
            </button>
          </div>
          <button className="btn danger wide" onClick={() => { phone.forget(); forgetAi(); void forgetAwayPack(); }}>
            {t('m_app.forget_this_desk')}
          </button>
        </Card>
      ) : (
        <Card title={t('m_app.pair_with_the_desk')}>
          <p className="small muted">
            {t('m_app.on_the_computer_open_phone')}
          </p>
          <label className="field">
            <span>{t('m_app.desk_address')}</span>
            <input
              className="input"
              inputMode="url"
              placeholder={t('m_app.http_192_168_1_50')}
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          </label>
          <label className="field">
            <span>{t('m_app.code')}</span>
            <input
              className="input code"
              autoCapitalize="characters"
              placeholder={t('m_app.abcd_efgh_jklm_npqr')}
              value={code}
              maxLength={24}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
            />
          </label>
          <label className="field">
            <span>{t('m_app.call_this_phone')}</span>
            <input className="input" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
          </label>
          <button className="btn primary wide" disabled={busy || code.replace(/[^A-Z0-9]/g, '').length < 16} onClick={() => void connect()}>
            {t('m_app.pair')}
          </button>
        </Card>
      )}

      {message && <Card title={t('m_app.what_happened')}>{message}</Card>}

      {homeSyncAvailable() && state.desk && <BackgroundSync />}
    </>
  );
}

// --- today, for the pocket ------------------------------------------------------

/**
 * What to do now, and where each course stands.
 *
 * The cards count is the phone's own — it knows what was answered on the bus; the rest is what the
 * desk last said. Reading is desk work and is listed as such; what can be done here and now is a
 * tap away: the cards, the mistakes, a page from memory.
 */
function Runway({ runway, go, children }: { runway: Bundle['runway']; go: (screen: Screen) => void; children?: React.ReactNode }) {
  useSyncExternalStore(cardStore.subscribe, cardStore.get);
  if (!runway) return null;
  const due = dueNow().length;
  const steps = runway.steps.filter((s) => s.kind !== 'cards');
  const done = runway.today.cards + runway.today.answers + runway.today.readings + runway.today.recalls;
  const streak =
    runway.streakDays > 1 ? t('m_app.daysInRow', { n: runway.streakDays }) : runway.streakDays === 1 ? t('m_app.day1') : done > 0 ? t('m_app.startedToday') : t('m_app.nothingYetToday');

  return (
    <>
      <section className="card hero">
        <div className="row small muted">
          <span className="hero-label">{t('m_app.do_this_now')}</span>
          <span className="spacer" />
          <span>{streak}</span>
        </div>
        {due > 0 ? (
          <button className="btn primary wide" onClick={() => go('cards')}>{t('m_app.reviewCards', { cards: tp('m_app.cards', due) })}</button>
        ) : steps.length === 0 ? (
          <p>{t('m_app.you_are_caught_up_nothing')}</p>
        ) : null}
        {steps.slice(0, 3).map((step, i) => (
          <div key={i} className="hero-step">
            <strong>{serverText(step.title)}</strong>
            <div className="small muted">{step.course && !step.detail.includes(step.course) ? `${step.course} · ` : ''}{serverText(step.detail)}{step.kind === 'start' || step.kind === 'continue' || step.kind === 'reread' ? t('m_app.at_the_desk') : ''}</div>
          </div>
        ))}
        <div className="row" style={{ gap: 8, marginTop: 10 }}>
          <button className="btn small" onClick={() => go('practice')}>{t('m_app.mistakes_amp_a_set_on')}</button>
          <button className="btn small" onClick={() => go('results')}>{t('m_app.results')}</button>
        </div>
      </section>

      {children}

      {runway.courses.length > 0 && (
        <Card title={t('m_app.your_courses')}>
          {runway.courses.map((c) => (
            <div key={c.code} className="runway-row">
              <div className="row">
                <strong>{c.code}</strong>
                <span className="spacer" />
                <span className="small muted">{t('m_app.weeksLearned', { learned: c.learned, weeks: tp('m_app.weeks', c.taught) })}</span>
              </div>
              <div className="wk-row">
                {c.weeks.map((w) => <i key={w.weekNo} className={`wk ${w.state}`} title={t('common.weekN', { n: w.weekNo })} />)}
              </div>
              <div className="small muted">
                {c.minutesNeeded > 0 ? t('m_app.hOpen', { n: Math.round(c.minutesNeeded / 6) / 10 }) : t('m_app.nothing_open')}
                {c.nextExam ? ` · ${t('m_app.examInDays', { title: c.nextExam.title, n: c.nextExam.daysAway })}${c.minutesPerDay ? t('m_app.minADay', { n: c.minutesPerDay }) : ''}` : ''}
              </div>
            </div>
          ))}
          {runway.undated > 0 && (
            <p className="small warn-text">{tp('m_app.undatedExams', runway.undated)}</p>
          )}
        </Card>
      )}
    </>
  );
}

/**
 * The day's quests and the boss, as the desk issued them. Each is done when the record shows the
 * work — nothing here is ticked by hand — so after doing one, the next sync shows it done.
 */
function Quests({ quests, go }: { quests: Bundle['quests']; go: (screen: Screen) => void }) {
  if (!quests || quests.total === 0) return null;
  const where: Record<string, Screen | null> = { cards: 'cards', practice: 'practice', recall: 'practice', gym: 'gym', lesson: 'paths', bites: 'bites', step: null };
  const boss = quests.boss;
  return (
    <section className="card quests">
      <div className="row">
        <h2>{t('m_app.today_s_quests')}</h2>
        <span className="spacer" />
        <span className="small muted">{t('m_app.xp', { done: quests.done, total: quests.total, xpToday: quests.xpToday })}</span>
      </div>
      {quests.quests.map((q) => {
        const target = where[q.kind] ?? null;
        return (
          <button key={q.id} className={`quest${q.done ? ' done' : ''}`} disabled={!target || q.done} onClick={() => target && go(target)}>
            <span className="quest-check">{q.done ? '✓' : ''}</span>
            <span className="quest-body">
              <strong>{serverText(q.title)}</strong>
              <span className="small muted">{q.target > 1 ? t('m_app.questProgress', { progress: q.progress, target: q.target }) : ''}{q.kind === 'step' && !q.done ? t('m_app.at_the_desk_2') : ''}{t('m_app.xpGain', { xp: q.xp })}</span>
            </span>
          </button>
        );
      })}
      <div className={`chest small${quests.chest.opened ? ' open' : ''}`}>
        {quests.chest.opened ? t('m_app.chestOpened', { xp: quests.chest.xp }) : t('m_app.chestAllDone', { xp: quests.chest.xp })}
      </div>
      {boss && (
        <div className="boss">
          <div className="row small">
            <strong>{t('m_app.boss', { course: boss.course, title: boss.title })}</strong>
            <span className="spacer" />
            <span className="muted">{t('m_app.in_d', { daysAway: boss.daysAway })}</span>
          </div>
          <div className="hp"><i style={{ width: `${boss.maxHp === 0 ? 0 : (boss.hp / boss.maxHp) * 100}%` }} /></div>
          <div className="small muted">
            {boss.hp === 0 ? t('m_app.down_every_week_taught_is') : t('m_app.bossLeft', { hp: boss.hp, max: boss.maxHp })}
          </div>
        </div>
      )}
    </section>
  );
}

const REMINDER_KEY = 'atlas.phone.reminder';
const SHOWN_KEY = 'atlas.phone.notices.shown';

/** The desk's notices this phone has already rung: a notice is said once, not at every sync. */
function shownNotices(): Set<string> {
  try {
    const parsed = JSON.parse(localStorage.getItem(SHOWN_KEY) ?? '[]') as unknown;
    return new Set(Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

function rememberShown(ids: readonly string[]): void {
  if (ids.length === 0) return;
  try {
    localStorage.setItem(SHOWN_KEY, JSON.stringify([...shownNotices(), ...ids].slice(-300)));
  } catch {
    // Not kept: at worst one is said twice.
  }
}

/**
 * What the desk decided to say that this phone has not said yet — not the reminders, which come
 * ahead of time in `upcoming` and ring at their own minute. A few at most: a phone that buzzes ten
 * times after a sync is one whose notifications get switched off.
 */
function freshNotices(bundle: Bundle): Bundle['notices'] {
  const shown = shownNotices();
  return bundle.notices.filter((n) => n.kind !== 'reminder' && !shown.has(n.id)).slice(0, 3);
}

/** A reminder of the hours ahead, said the way a calendar says it. */
function upcomingAlarm(u: NonNullable<Bundle['upcoming']>[number]): PlannedAlarm {
  const minutes = Math.round((Date.parse(u.startsAt) - Date.parse(u.at)) / 60_000);
  const when =
    minutes >= 20 * 60
      ? t('m_app.remind.tomorrow', { time: clock(u.startsAt) })
      : minutes >= 60
        ? t('m_app.remind.hours', { n: Math.round(minutes / 60), time: clock(u.startsAt) })
        : t('m_app.remind.minutes', { n: Math.max(1, minutes), time: clock(u.startsAt) });
  const title = u.kind === 'exam' ? t('m_app.remind.exam', { title: u.title }) : u.title;
  return { key: u.key, title, body: when, at: u.at };
}

/** The hour of the evening reminder; null when it is switched off. Eight in the evening unless set. */
function reminderHour(): number | null {
  try {
    const raw = localStorage.getItem(REMINDER_KEY);
    if (raw === 'off') return null;
    const hour = Number(raw ?? '20');
    return Number.isInteger(hour) && hour >= 6 && hour <= 23 ? hour : 20;
  } catch {
    return 20;
  }
}

/**
 * One notification in the evening saying what is due. Today's is left out when something was
 * already done today; tomorrow's is always planned, and replanned at the next sync.
 */
function studyReminders(bundle: Bundle, hour: number | null): PlannedAlarm[] {
  const runway = bundle.runway;
  if (!runway || hour === null) return [];
  const cards = runway.cards.due + runway.cards.fresh;
  const step = runway.steps.find((s) => s.kind !== 'cards');
  const exam = runway.courses
    .filter((c) => c.nextExam !== null)
    .sort((a, b) => a.nextExam!.daysAway - b.nextExam!.daysAway)[0];
  const left = bundle.quests ? bundle.quests.total - bundle.quests.done : 0;
  const line = [
    left > 0 ? tp('m_app.questsLeft', left) : null,
    cards > 0 ? tp('m_app.cardsToReview', cards) : null,
    step ? serverText(step.title) : null,
    exam ? t('m_app.examIn', { code: exam.code ?? '', title: exam.nextExam!.title, n: exam.nextExam!.daysAway }) : null,
  ]
    .filter(Boolean)
    .join(' · ');
  if (!line) return [];

  const at = (offset: number): string => {
    const d = new Date();
    d.setDate(d.getDate() + offset);
    d.setHours(hour, 0, 0, 0);
    return d.toISOString();
  };
  const done = runway.today.cards + runway.today.answers + runway.today.readings + runway.today.recalls > 0;
  const title = runway.streakDays > 1 ? t('m_app.keepTheRun', { days: runway.streakDays }) : t('m_app.todaysStudy');
  return [
    ...(done ? [] : [{ key: 'study-today', title, body: line, at: at(0) }]),
    { key: 'study-tomorrow', title: t('m_app.todaysStudy'), body: line, at: at(1) },
  ];
}

/** What the phone did by itself at home, and a way to make it go now. */
function BackgroundSync() {
  const [line, setLine] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void catchUp().then(setLine);
  }, []);
  return (
    <Card title={t('m_app.at_home_by_itself')}>
      <p className="small">
        {t('m_app.with_the_app_closed_the')}
      </p>
      <p className="small muted">{t('m_app.lastTime', { line: line ?? t('m_app.not_yet') })}</p>
      <button
        className="btn"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void goHomeNow().then((l) => {
            setLine(l);
            setBusy(false);
          });
        }}
      >
        {busy ? '…' : t('m_app.do_it_now')}
      </button>
    </Card>
  );
}

// --- small pieces -------------------------------------------------------------

/** The connected light: green at home with the desk, grey away, amber when the desk refused. */
function LinkLight({ link }: { link: LinkState }) {
  return <span className={`link-dot ${link.state}`} title={linkLine(link)} aria-label={linkLine(link)} />;
}

function linkLine(link: LinkState): string {
  switch (link.state) {
    case 'home':
      return t('m_nav.link.home');
    case 'away':
      return link.message === 'on mobile data' ? t('m_nav.link.awayData') : t('m_nav.link.away');
    case 'trouble':
      return t('m_nav.link.trouble', { reason: link.message ? serverText(link.message) : t('m_nav.link.unknownReason') });
    default:
      return t('m_nav.link.looking');
  }
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="card">
      <h2>{title}</h2>
      {children}
    </section>
  );
}

function Pill({ tone, children }: { tone?: 'ok' | 'warn' | 'danger'; children: React.ReactNode }) {
  return <span className={`pill${tone ? ` ${tone}` : ''}`}>{children}</span>;
}

/**
 * How old the plan on this phone is.
 *
 * Stated on every screen because the phone is usually offline, and a plan from four days ago and
 * a plan from four minutes ago must not look the same.
 */
function Freshness({ fetchedAt, date }: { fetchedAt: string | null; date: string | null }) {
  if (!fetchedAt) return <span className="stale small">{t('m_app.no_plan_yet')}</span>;

  // The phone's own day, not UTC's: after midnight here it is still yesterday in UTC.
  const today = new Date().toLocaleDateString('en-CA');
  const stale = date !== null && date !== today;

  return (
    <span className={stale ? 'stale small' : 'fresh small'}>
      {stale ? t('m_app.planFrom', { date }) : ago(fetchedAt)}
    </span>
  );
}

/** Local wall-clock time of an instant. The phone's own zone is the student's zone. */
function clock(at: string): string {
  const date = new Date(at);
  return Number.isNaN(date.getTime())
    ? '—'
    : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

function until(at: string): string {
  const minutes = Math.round((Date.parse(at) - Date.now()) / 60_000);
  if (Number.isNaN(minutes)) return '';
  if (minutes < -60) return t('time.longGone');
  if (minutes < 0) return t('time.minAgo', { n: -minutes });
  if (minutes === 0) return t('time.now');
  if (minutes < 60) return t('time.inMin', { n: minutes });
  return t('time.inHMin', { h: Math.floor(minutes / 60), m: minutes % 60 });
}

function ago(at: string): string {
  const minutes = Math.round((Date.now() - Date.parse(at)) / 60_000);
  if (Number.isNaN(minutes)) return '';
  if (minutes < 1) return t('time.justNow');
  if (minutes < 60) return t('time.minAgo', { n: minutes });
  if (minutes < 48 * 60) return t('time.hAgo', { n: Math.floor(minutes / 60) });
  return t('time.daysAgo', { n: Math.floor(minutes / 1440) });
}

/**
 * A first guess at where the desk is.
 *
 * When the phone loaded this application from the desk itself — which is how it is installed —
 * the address is already known, and typing an IP address on a phone is a small misery worth
 * saving.
 */
function guessDeskUrl(): string {
  const origin = window.location.origin;
  return origin.startsWith('http') && !origin.includes('localhost') ? origin : '';
}
