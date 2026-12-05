import { useEffect, useState } from 'react';
import { api, ApiError, type OffsiteView } from '../api.ts';
import { Card, Pill } from '../ui.tsx';
import { t, dateLocale } from '../i18n.ts';
import { PasswordInput } from '../password-input.tsx';

/**
 * A copy outside this computer: pick a folder (OneDrive, Google Drive, a USB stick), a password
 * the first time, and ATLAS keeps an encrypted bundle there every week, the newest three.
 */
export function OffsiteCard({ notify }: { notify: (text: string, danger?: boolean) => void }) {
  const [view, setView] = useState<OffsiteView | null>(null);
  const [folder, setFolder] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    void api.offsite().then((v) => {
      setView(v);
      setFolder(v.folder ?? v.suggestions[0]?.path ?? '');
    }).catch(() => setView(null));
  }, []);

  const run = async (work: () => Promise<OffsiteView>, done: string) => {
    setBusy(true);
    try {
      const next = await work();
      setView(next);
      setPassword('');
      setAgain('');
      setEditing(false);
      notify(done);
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
      try {
        setView(await api.offsite());
      } catch {
        /* keep what is shown */
      }
    } finally {
      setBusy(false);
    }
  };

  if (!view) return null;
  const configured = view.folder !== null && view.hasPassword;
  const needPassword = !view.hasPassword;
  const passwordOk = !needPassword ? password.length === 0 || (password.length >= 10 && password === again) : password.length >= 10 && password === again;
  const when = view.lastAt ? new Date(view.lastAt).toLocaleString(dateLocale(), { dateStyle: 'medium', timeStyle: 'short' }) : null;

  return (
    <Card title={t('offsite.title')}>
      <p className="small muted" style={{ marginTop: 0 }}>{t('offsite.intro')}</p>

      {configured && !editing ? (
        <>
          <div className="row wrap" style={{ gap: 8, alignItems: 'center' }}>
            <Pill tone={view.lastError ? 'danger' : view.overdue ? 'warn' : 'ok'}>
              {view.lastError ? t('offsite.failed') : when ? t('offsite.last', { when }) : t('offsite.none')}
            </Pill>
            <span className="small mono" style={{ wordBreak: 'break-all' }}>{view.target}</span>
          </div>
          {view.lastError && <p className="small" style={{ color: 'var(--danger)' }}>{view.lastError}</p>}
          {view.lastBytes !== null && <p className="small muted">{t('offsite.size', { file: view.lastFile ?? '', mb: Math.max(1, Math.round(view.lastBytes / 1_048_576)) })}</p>}
          <div className="row wrap" style={{ gap: 8, marginTop: 8 }}>
            <button className="btn primary" disabled={busy} onClick={() => void run(api.offsiteCopy, t('offsite.copied'))}>
              {busy ? t('offsite.copying') : t('offsite.copyNow')}
            </button>
            <button className="btn ghost" disabled={busy} onClick={() => setEditing(true)}>{t('offsite.change')}</button>
            <button className="btn ghost" disabled={busy} onClick={() => void run(api.offsiteStop, t('offsite.stopped'))}>{t('offsite.stop')}</button>
          </div>
          <p className="small dim" style={{ marginBottom: 0 }}>{t('offsite.restore')}</p>
        </>
      ) : (
        <>
          {view.suggestions.length > 0 && (
            <div className="row wrap" style={{ gap: 6, marginBottom: 8 }}>
              {view.suggestions.map((s) => (
                <button key={s.path} className={`btn sm${folder === s.path ? ' primary' : ' ghost'}`} onClick={() => setFolder(s.path)} title={s.path}>
                  {s.label}
                </button>
              ))}
            </div>
          )}
          <label className="field">
            {t('offsite.folder')}
            <input className="input mono" value={folder} onChange={(e) => setFolder(e.target.value)} placeholder={'D:\\Backups'} spellCheck={false} />
          </label>
          <p className="small muted" style={{ marginTop: 4 }}>{t('offsite.folderHint')}</p>
          <label className="field">
            {needPassword ? t('offsite.password') : t('offsite.passwordKeep')}
            <PasswordInput className="input" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={t('data.enc.min')} autoComplete="new-password" />
          </label>
          {(needPassword || password.length > 0) && (
            <label className="field">
              {t('offsite.again')}
              <PasswordInput className="input" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" />
            </label>
          )}
          {password.length > 0 && again.length > 0 && password !== again && <p className="small" style={{ color: 'var(--danger)' }}>{t('offsite.mismatch')}</p>}
          <p className="small dim">{t('offsite.passwordNote')}</p>
          <div className="row wrap" style={{ gap: 8 }}>
            <button
              className="btn primary"
              disabled={busy || folder.trim().length < 3 || !passwordOk}
              onClick={() => void run(() => api.setOffsite(folder.trim(), password.length > 0 ? password : null), t('offsite.saved'))}
            >
              {busy ? t('offsite.copying') : t('offsite.save')}
            </button>
            {editing && <button className="btn ghost" disabled={busy} onClick={() => setEditing(false)}>{t('offsite.cancel')}</button>}
          </div>
        </>
      )}
    </Card>
  );
}
