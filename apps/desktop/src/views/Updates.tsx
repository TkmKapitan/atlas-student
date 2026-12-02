import { useEffect, useState } from 'react';
import { api, ApiError, type UpdateView } from '../api.ts';
import { Card, Pill } from '../ui.tsx';
import { t } from '../i18n.ts';

/** This copy's version, the newest published one, and whether to ask once a week. */
export function UpdatesCard({ notify }: { notify: (text: string, danger?: boolean) => void }) {
  const [view, setView] = useState<UpdateView | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void api.updates().then(setView).catch(() => setView(null));
  }, []);

  if (!view) return null;

  const toggle = async () => {
    setBusy(true);
    try {
      setView(await api.setUpdates(!view.enabled));
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title={t('updates.title')}>
      <div className="row wrap" style={{ gap: 8, alignItems: 'center' }}>
        <span className="small">{view.current ? t('updates.current', { v: view.current }) : t('updates.fromSource')}</span>
        {view.available && view.latest && <Pill tone="warn">{t('updates.available', { v: view.latest.version })}</Pill>}
        {!view.available && view.current && view.checkedAt && <Pill tone="ok">{t('updates.upToDate')}</Pill>}
      </div>
      {view.available && view.latest && (
        <p className="small" style={{ marginBottom: 0 }}>
          <a href={view.latest.url} target="_blank" rel="noreferrer noopener">{t('updates.download')}</a> — {t('updates.howTo')}
        </p>
      )}
      <label className="row small" style={{ gap: 6, marginTop: 10, alignItems: 'center' }}>
        <input type="checkbox" checked={view.enabled} disabled={busy} onChange={() => void toggle()} />
        {t('updates.weekly')}
      </label>
      <p className="small dim" style={{ marginBottom: 0 }}>{t('updates.note')}</p>
    </Card>
  );
}
