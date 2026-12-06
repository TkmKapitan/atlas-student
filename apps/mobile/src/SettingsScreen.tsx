/**
 * The phone's settings, in one place: the look and the language, notifications (whether the phone
 * may show them, the evening reminder, the reminders before classes and exams), and a word on how
 * its data is kept. And the start-up notice that offers the important steps once (FirstRunNotices).
 */

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { t, setLang, useLang, serverText, type Key } from '../../desktop/src/i18n.ts';
import type { StandardRemindersView } from '../../desktop/src/api.ts';
import { askPermission, channelNote, permission, schedule, type Permission } from './alarms.ts';
import { deskGet, deskPost } from './link.ts';
import { connect } from './connection.ts';
import { phone } from './store.ts';
import { setTheme, useTheme, type ThemeChoice } from './theme.ts';
import { UpdateSettings } from './UpdateCard.tsx';

const NOTICES_KEY = 'atlas.phone.notices.v1';
const CLASS_MINUTES = [5, 10, 15, 30, 60] as const;
const DEFAULT_REMINDERS: StandardRemindersView = { classes: 15, exams: true };

function usePermission(): [Permission | null, () => void] {
  const [state, setState] = useState<Permission | null>(null);
  const refresh = useCallback(() => void permission().then(setState), []);
  useEffect(() => {
    refresh();
    const back = () => document.visibilityState === 'visible' && refresh();
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, [refresh]);
  return [state, refresh];
}

function useStandardReminders(paired: boolean): [StandardRemindersView | null, (next: StandardRemindersView) => Promise<boolean>] {
  const [value, setValue] = useState<StandardRemindersView | null>(null);
  useEffect(() => {
    if (!paired) return;
    void deskGet<StandardRemindersView>('/api/mobile/reminders/standard').then((r) => setValue(r.ok ? r.value : null));
  }, [paired]);
  const save = async (next: StandardRemindersView): Promise<boolean> => {
    const r = await deskPost<StandardRemindersView>('/api/mobile/reminders/standard', next);
    if (!r.ok || !r.value) return false;
    setValue(r.value);
    // The plan comes back with the reminders of the hours ahead, for the phone to ring.
    void connect(true);
    return true;
  };
  return [value, save];
}

function PermissionLine({ state }: { state: Permission | null }) {
  if (state === null) return null;
  return <p className="small" style={{ margin: '4px 0' }}>{t(`m_settings.perm.${state}` as Key)}</p>;
}

/**
 * Shown once as the student starts, and once after this update: notifications, pairing and the
 * reminders — each with a button, all skippable. "Later" asks again next time.
 */
export function FirstRunNotices({ go }: { go: (screen: 'desk' | 'settings') => void }) {
  const state = useSyncExternalStore(phone.subscribe, phone.get);
  const paired = state.desk !== null;
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(NOTICES_KEY) !== 'done';
    } catch {
      return false;
    }
  });
  const [perm, refreshPerm] = usePermission();
  const [reminders, saveReminders] = useStandardReminders(paired);

  if (!open) return null;
  const allowed = perm === 'granted' || perm === 'unsupported';
  const remindersOn = reminders !== null && (reminders.classes !== null || reminders.exams);
  if (perm !== null && allowed && paired && remindersOn) return null;

  const never = () => {
    try {
      localStorage.setItem(NOTICES_KEY, 'done');
    } catch {
      // Not kept: it asks again next time.
    }
    setOpen(false);
  };

  return (
    <div className="sheet-backdrop" onClick={(e) => e.target === e.currentTarget && setOpen(false)}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={t('m_settings.notices.title')}>
        <h2 style={{ marginTop: 0 }}>{t('m_settings.notices.title')}</h2>
        <p className="small muted">{t('m_settings.notices.intro')}</p>

        <div className="first-run-item">
          <div>
            <strong>{t('m_settings.notif.title')}</strong> {allowed && <span className="pill ok">✓</span>}
            <div className="small muted">{t('m_settings.notif.why')}</div>
          </div>
          {!allowed && perm !== null && (
            <button className="btn small primary" onClick={() => void askPermission().then(refreshPerm)}>
              {t('m_settings.notif.allow')}
            </button>
          )}
        </div>

        <div className="first-run-item">
          <div>
            <strong>{t('m_settings.pair.title')}</strong> {paired && <span className="pill ok">✓</span>}
            <div className="small muted">{t('m_settings.pair.why')}</div>
          </div>
          {!paired && (
            <button className="btn small" onClick={() => { setOpen(false); go('desk'); }}>
              {t('m_settings.pair.go')}
            </button>
          )}
        </div>

        <div className="first-run-item">
          <div>
            <strong>{t('m_settings.rem.title')}</strong> {remindersOn && <span className="pill ok">✓</span>}
            <div className="small muted">{paired ? t('m_settings.rem.why') : t('m_settings.rem.pairFirst')}</div>
          </div>
          {paired && reminders !== null && !remindersOn && (
            <button className="btn small" onClick={() => void saveReminders(DEFAULT_REMINDERS)}>
              {t('m_settings.rem.turnOn')}
            </button>
          )}
        </div>

        <div className="row" style={{ gap: 8, marginTop: 12 }}>
          <button className="btn" onClick={() => setOpen(false)}>{t('m_settings.notices.later')}</button>
          <button className="btn primary" style={{ flex: 1 }} onClick={never}>{t('m_settings.notices.never')}</button>
        </div>
      </div>
    </div>
  );
}

export function SettingsScreen({ reminder, onReminder }: { reminder: number | null; onReminder: (hour: number | null) => void }) {
  const lang = useLang();
  const theme = useTheme();
  const state = useSyncExternalStore(phone.subscribe, phone.get);
  const paired = state.desk !== null;
  const [perm, refreshPerm] = usePermission();
  const [reminders, saveReminders] = useStandardReminders(paired);
  const [note, setNote] = useState<string | null>(null);

  const themes: [ThemeChoice, string][] = [
    ['dark', t('nav.theme.dark')],
    ['light', t('nav.theme.light')],
    ['system', t('m_settings.themeSystem')],
  ];

  const save = async (next: StandardRemindersView) => {
    setNote(null);
    setNote((await saveReminders(next)) ? t('m_settings.saved') : t('m_settings.rem.notSaved'));
  };

  return (
    <>
      <section className="card">
        <h2>{t('m_settings.look')}</h2>
        <p className="small muted" style={{ margin: '0 0 6px' }}>{t('nav.theme')}</p>
        <div className="segmented settings-tabs" role="group" aria-label={t('nav.theme')}>
          {themes.map(([value, label]) => (
            <button key={value} aria-pressed={theme === value} className={`seg${theme === value ? ' active' : ''}`} onClick={() => setTheme(value)}>
              {label}
            </button>
          ))}
        </div>
        <p className="small muted" style={{ margin: '12px 0 6px' }}>{t('nav.language')}</p>
        <div className="segmented settings-tabs two" role="group" aria-label={t('nav.language')}>
          {([['tr', 'Türkçe'], ['en', 'English']] as const).map(([value, label]) => (
            <button key={value} aria-pressed={lang === value} className={`seg${lang === value ? ' active' : ''}`} onClick={() => setLang(value)}>
              {label}
            </button>
          ))}
        </div>
      </section>

      <section className="card">
        <h2>{t('m_settings.notif.title')}</h2>
        <p className="small">{serverText(channelNote())}</p>
        <PermissionLine state={perm} />
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {perm !== 'granted' && perm !== 'unsupported' && (
            <button className="btn primary" onClick={() => void askPermission().then(refreshPerm)}>{t('m_settings.notif.allow')}</button>
          )}
          <button
            className="btn"
            onClick={() =>
              void schedule([{ key: 'test', title: 'ATLAS', body: t('m_app.alarmTestBody'), at: new Date(Date.now() + 5000).toISOString() }]).then((how) =>
                setNote(how === 'none' ? t('m_settings.perm.denied') : t('m_settings.testSent')),
              )
            }
          >
            {t('m_app.test_in_5s')}
          </button>
        </div>

        <label className="field" style={{ marginTop: 12 }}>
          <span>{t('m_app.study_reminder')}</span>
          <select className="input" value={reminder === null ? 'off' : String(reminder)} onChange={(e) => onReminder(e.target.value === 'off' ? null : Number(e.target.value))}>
            <option value="off">{t('m_app.off')}</option>
            {[17, 18, 19, 20, 21, 22].map((h) => <option key={h} value={h}>{h}:00</option>)}
          </select>
        </label>

        {paired ? (
          reminders && (
            <>
              <label className="field">
                <span>{t('settings.reminders.classes')}</span>
                <select className="input" value={reminders.classes === null ? 'off' : String(reminders.classes)} onChange={(e) => void save({ ...reminders, classes: e.target.value === 'off' ? null : Number(e.target.value) })}>
                  <option value="off">{t('m_app.off')}</option>
                  {CLASS_MINUTES.map((m) => <option key={m} value={m}>{t('settings.minutesBefore', { n: m })}</option>)}
                </select>
              </label>
              <label className="row" style={{ gap: 8 }}>
                <input type="checkbox" checked={reminders.exams} onChange={(e) => void save({ ...reminders, exams: e.target.checked })} />
                <span className="small">{t('settings.reminders.exams')}</span>
              </label>
            </>
          )
        ) : (
          <p className="small muted">{t('m_settings.rem.pairFirst')}</p>
        )}
        {note && <p className="small muted">{note}</p>}
      </section>

      <UpdateSettings />

      <section className="card">
        <h2>{t('m_settings.safety')}</h2>
        <p className="small">{t('m_settings.safety.phone')}</p>
        <p className="small">{t('m_settings.safety.keys')}</p>
        <p className="small" style={{ marginBottom: 0 }}>{t('settings.safety.nothingCollected')}</p>
      </section>

      <section className="card">
        <h2>{t('settings.notices.card')}</h2>
        <button
          className="btn"
          onClick={() => {
            try {
              localStorage.removeItem(NOTICES_KEY);
            } catch {
              // Nothing kept to clear.
            }
            setNote(t('m_settings.noticesAgain'));
          }}
        >
          {t('settings.notices.showAgain')}
        </button>
      </section>
    </>
  );
}
