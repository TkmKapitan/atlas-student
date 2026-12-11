import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type StandardRemindersView } from '../api.ts';
import { Card, Pill, goTo } from '../ui.tsx';
import { t, setLang, useLang } from '../i18n.ts';
import { setSoundOn, soundOn, SOUND_EVENT } from '../sound.ts';
import { setTheme, useTheme, type ThemeChoice } from '../theme.ts';

/**
 * Settings: everything the student sets once, in one place — the look, the language, reminders,
 * and how safe their data is — with the important steps a new student would not find by
 * themselves shown first, and offered once as they start (ImportantNotices).
 */

type Notify = (text: string, danger?: boolean) => void;

const NOTICES_KEY = 'atlas.notices.v1';
const CLASS_MINUTES = [5, 10, 15, 30, 60] as const;

/** The steps that keep a new student's term safe, and whether each is done. Unknown counts as done. */
export interface Checklist {
  readonly recovery: boolean;
  readonly offsite: boolean;
  readonly phone: boolean;
  readonly reminders: boolean;
}

async function readChecklist(): Promise<Checklist> {
  const [encryption, offsite, devices, reminders] = await Promise.all([
    api.encryption().catch(() => null),
    api.offsite().catch(() => null),
    api.devices().catch(() => null),
    api.standardReminders().catch(() => null),
  ]);
  return {
    recovery: encryption ? encryption.recovery || !encryption.encrypted : true,
    offsite: offsite ? offsite.folder !== null : true,
    phone: devices ? devices.devices.length > 0 : true,
    reminders: reminders ? reminders.classes !== null || reminders.exams : true,
  };
}

type Item = { key: keyof Checklist; title: string; why: string; act: string; run: () => void | Promise<void> };

function items(onReminders: () => Promise<void>): Item[] {
  return [
    { key: 'recovery', title: t('settings.recovery.title'), why: t('settings.recovery.why'), act: t('settings.setUp'), run: () => goTo('data') },
    { key: 'offsite', title: t('settings.offsite.title'), why: t('settings.offsite.why'), act: t('settings.setUp'), run: () => goTo('data') },
    { key: 'reminders', title: t('settings.reminders.title'), why: t('settings.reminders.why'), act: t('settings.reminders.turnOn'), run: onReminders },
    { key: 'phone', title: t('settings.phone.title'), why: t('settings.phone.why'), act: t('settings.setUp'), run: () => goTo('phone') },
  ];
}

const DEFAULT_REMINDERS = { classes: 15, exams: true } as const;

/**
 * Shown once as the student starts: the few things worth setting up that nobody finds by looking —
 * each with a button to do it now, and all of it skippable. "Later" asks again next time; "Don't
 * show again" never does (the same list stays under Settings).
 */
export function ImportantNotices({ notify }: { notify: Notify }) {
  const [list, setList] = useState<Checklist | null>(null);
  const [closed, setClosed] = useState(() => {
    try {
      return localStorage.getItem(NOTICES_KEY) === 'done';
    } catch {
      return false;
    }
  });

  const refresh = useCallback(() => void readChecklist().then(setList), []);
  useEffect(() => {
    if (!closed) refresh();
  }, [closed, refresh]);

  if (closed || list === null) return null;
  const all = items(async () => {
    try {
      await api.setStandardReminders(DEFAULT_REMINDERS);
      notify(t('settings.reminders.on'));
      refresh();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    }
  });
  const open = all.filter((item) => !list[item.key]);
  if (open.length === 0) return null;

  const never = () => {
    try {
      localStorage.setItem(NOTICES_KEY, 'done');
    } catch {
      // Not kept: it asks again next time.
    }
    setClosed(true);
  };

  return (
    <div className="card-editor-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setClosed(true)}>
      <div className="event-dialog" role="dialog" aria-modal="true" aria-label={t('settings.notices.title')}>
        <h2 style={{ margin: 0 }}>{t('settings.notices.title')}</h2>
        <p className="small muted" style={{ margin: 0 }}>{t('settings.notices.intro')}</p>
        {all.map((item) => (
          <div key={item.key} className="row" style={{ gap: 12, alignItems: 'flex-start' }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <strong>{item.title}</strong> {list[item.key] && <Pill tone="ok">{t('settings.done')}</Pill>}
              <div className="small muted">{item.why}</div>
            </div>
            {!list[item.key] && (
              <button
                className="btn small"
                onClick={() => {
                  void item.run();
                  if (item.key !== 'reminders') setClosed(true);
                }}
              >
                {item.act}
              </button>
            )}
          </div>
        ))}
        <div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
          <button className="btn" onClick={() => setClosed(true)}>{t('settings.notices.later')}</button>
          <button className="btn primary" onClick={never}>{t('settings.notices.never')}</button>
        </div>
      </div>
    </div>
  );
}

export function Settings({ notify }: { notify: Notify }) {
  const lang = useLang();
  const theme = useTheme();
  const [list, setList] = useState<Checklist | null>(null);
  const [reminders, setReminders] = useState<StandardRemindersView | null>(null);
  const [busy, setBusy] = useState(false);
  const [login, setLogin] = useState<{ available: boolean; mode: 'off' | 'background' | 'window' } | null>(null);
  const [sound, setSound] = useState(soundOn);
  useEffect(() => {
    const follow = () => setSound(soundOn());
    window.addEventListener(SOUND_EVENT, follow);
    return () => window.removeEventListener(SOUND_EVENT, follow);
  }, []);

  const refresh = useCallback(() => {
    void readChecklist().then(setList);
    void api.standardReminders().then(setReminders).catch(() => setReminders(null));
    void api.loginStart().then(setLogin).catch(() => setLogin(null));
  }, []);

  const chooseLogin = async (mode: 'off' | 'background' | 'window') => {
    setBusy(true);
    try {
      setLogin(await api.setLoginStart(mode));
      notify(t('settings.saved'));
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    } finally {
      setBusy(false);
    }
  };
  useEffect(refresh, [refresh]);

  const saveReminders = async (next: StandardRemindersView) => {
    setBusy(true);
    try {
      setReminders(await api.setStandardReminders(next));
      notify(t('settings.saved'));
      void readChecklist().then(setList);
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    } finally {
      setBusy(false);
    }
  };

  const themes: [ThemeChoice, string][] = [
    ['neon', t('nav.theme.neon')],
    ['dark', t('nav.theme.dark')],
    ['light', t('nav.theme.light')],
    ['system', t('nav.theme.system')],
  ];

  return (
    <div className="col" style={{ gap: 16, maxWidth: 820 }}>
      <h1 style={{ margin: 0 }}>{t('settings.title')}</h1>

      <Card title={t('settings.look')}>
        <div className="col" style={{ gap: 10 }}>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <span style={{ minWidth: 90 }}>{t('nav.theme')}</span>
            <span className="seg">
              {themes.map(([value, label]) => (
                <button key={value} className={`btn small${theme === value ? ' on' : ''}`} aria-pressed={theme === value} onClick={() => setTheme(value)}>
                  {label}
                </button>
              ))}
            </span>
          </div>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <span style={{ minWidth: 90 }}>{t('nav.language')}</span>
            <span className="seg">
              {([['tr', 'Türkçe'], ['en', 'English']] as const).map(([value, label]) => (
                <button key={value} className={`btn small${lang === value ? ' on' : ''}`} aria-pressed={lang === value} onClick={() => setLang(value)}>
                  {label}
                </button>
              ))}
            </span>
          </div>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <span style={{ minWidth: 90 }}>{t('settings.sound')}</span>
            <span className="seg">
              {([[true, t('settings.soundOn')], [false, t('settings.soundOff')]] as const).map(([value, label]) => (
                <button key={label} className={`btn small${sound === value ? ' on' : ''}`} aria-pressed={sound === value} onClick={() => setSoundOn(value)}>
                  {label}
                </button>
              ))}
            </span>
          </div>
          <p className="small muted" style={{ margin: 0 }}>{t('settings.soundWhy')}</p>
        </div>
      </Card>

      <Card title={t('settings.reminders.card')}>
        <p className="small muted" style={{ marginTop: 0 }}>{t('settings.reminders.note')}</p>
        {reminders ? (
          <div className="col" style={{ gap: 10 }}>
            <label className="row" style={{ gap: 8 }}>
              <span style={{ minWidth: 200 }}>{t('settings.reminders.classes')}</span>
              <select
                className="input"
                style={{ width: 'auto' }}
                disabled={busy}
                value={reminders.classes === null ? 'off' : String(reminders.classes)}
                onChange={(e) => void saveReminders({ ...reminders, classes: e.target.value === 'off' ? null : Number(e.target.value) })}
              >
                <option value="off">{t('settings.off')}</option>
                {CLASS_MINUTES.map((m) => (
                  <option key={m} value={m}>{t('settings.minutesBefore', { n: m })}</option>
                ))}
              </select>
            </label>
            <label className="row" style={{ gap: 8 }}>
              <input type="checkbox" disabled={busy} checked={reminders.exams} onChange={(e) => void saveReminders({ ...reminders, exams: e.target.checked })} />
              {t('settings.reminders.exams')}
            </label>
            <button className="btn small" style={{ alignSelf: 'flex-start' }} onClick={() => goTo('inbox')}>{t('settings.reminders.more')}</button>
          </div>
        ) : (
          <p className="small">…</p>
        )}
      </Card>

      {login?.available && (
        <Card title={t('settings.login.card')}>
          <p className="small muted" style={{ marginTop: 0 }}>{t('settings.login.note')}</p>
          <div className="col" style={{ gap: 6 }}>
            {(['off', 'background', 'window'] as const).map((mode) => (
              <label key={mode} className="row" style={{ gap: 8 }}>
                <input type="radio" name="login-start" disabled={busy} checked={login.mode === mode} onChange={() => void chooseLogin(mode)} />
                {t(`settings.login.${mode}`)}
              </label>
            ))}
          </div>
        </Card>
      )}

      <Card title={t('settings.safety')}>
        <div className="col" style={{ gap: 12 }}>
          <p className="small" style={{ margin: 0 }}>{t('settings.safety.folder')}</p>
          {list &&
            items(async () => saveReminders(DEFAULT_REMINDERS)).map((item) => (
              <div key={item.key} className="row" style={{ gap: 12, alignItems: 'flex-start' }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <strong>{item.title}</strong> <Pill tone={list[item.key] ? 'ok' : 'warn'}>{list[item.key] ? t('settings.done') : t('settings.notYet')}</Pill>
                  <div className="small muted">{item.why}</div>
                </div>
                {!list[item.key] && <button className="btn small" onClick={() => void item.run()}>{item.act}</button>}
              </div>
            ))}
          <p className="small" style={{ margin: 0 }}>{t('settings.safety.keys')}</p>
          <p className="small" style={{ margin: 0 }}>{t('settings.safety.nothingCollected')}</p>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button className="btn small" onClick={() => goTo('data')}>{t('nav.data')}</button>
            <button className="btn small" onClick={() => goTo('ai')}>{t('nav.ai')}</button>
            <button className="btn small" onClick={() => goTo('phone')}>{t('nav.phone')}</button>
          </div>
        </div>
      </Card>

      <Card title={t('settings.notices.card')}>
        <p className="small muted" style={{ marginTop: 0 }}>{t('settings.notices.cardNote')}</p>
        <button
          className="btn small"
          onClick={() => {
            try {
              localStorage.removeItem(NOTICES_KEY);
            } catch {
              // Nothing kept to clear.
            }
            notify(t('settings.notices.again'));
          }}
        >
          {t('settings.notices.showAgain')}
        </button>
      </Card>
    </div>
  );
}
