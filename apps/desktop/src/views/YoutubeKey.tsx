import { useEffect, useState } from 'react';
import { api, ApiError } from '../api.ts';
import { t } from '../i18n.ts';

/**
 * The YouTube Data API key, on the AI screen. Optional: without it Lessons reads each channel's
 * latest videos; with it, every course playlist. Kept sealed with the AI keys; once saved it is never
 * shown again — only whether there is one, and where it comes from.
 */
export function YoutubeKeyCard({ notify }: { notify: (text: string, danger?: boolean) => void }) {
  const [state, setState] = useState<{ set: boolean; source: 'saved' | 'environment' | null } | null>(null);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void api.youtubeKey().then(setState).catch(() => setState({ set: false, source: null }));
  }, []);

  const act = async (fn: () => Promise<{ set: boolean; source: 'saved' | 'environment' | null }>, done: string) => {
    setBusy(true);
    try {
      setState(await fn());
      setKey('');
      notify(done);
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    } finally {
      setBusy(false);
    }
  };

  if (state === null) return null;
  return (
    <div className="card" style={{ marginTop: 16 }}>
      <h3 style={{ marginTop: 0 }}>{t('yt.title')}</h3>
      <p className="small muted" style={{ marginTop: 0 }}>{t('yt.note')}</p>
      {state.source === 'environment' ? (
        <p className="small">{t('yt.fromEnv')}</p>
      ) : state.set ? (
        <div className="row" style={{ gap: 8, alignItems: 'center' }}>
          <span className="small">✓ {t('yt.saved')}</span>
          <div className="spacer" />
          <button className="btn small" disabled={busy} onClick={() => void act(() => api.removeYoutubeKey(), t('yt.removed'))}>{t('yt.remove')}</button>
        </div>
      ) : (
        <div className="row" style={{ gap: 8 }}>
          <input
            className="input"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={key}
            maxLength={100}
            placeholder={t('yt.placeholder')}
            onChange={(e) => setKey(e.target.value)}
            style={{ flex: 1, minWidth: 0 }}
          />
          <button className="btn small primary" disabled={busy || key.trim().length < 20} onClick={() => void act(() => api.setYoutubeKey(key.trim()), t('yt.added'))}>{t('yt.save')}</button>
        </div>
      )}
    </div>
  );
}
