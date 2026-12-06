import { useEffect } from 'react';
import { t, type Key } from '../../desktop/src/i18n.ts';
import { checkForUpdate, installUpdate, setUpdateChecks, useUpdate, type UpdateState } from './update.ts';

/**
 * "A new ATLAS is out — Update" (update.ts): a strip on Now when there is one, and a card in
 * Settings with this copy's version, a check now, and the daily check's switch.
 */

function Status({ s }: { s: UpdateState }) {
  const p = s.phase;
  if (p.kind === 'downloading') {
    return (
      <div className="small" role="status">
        {p.pct === null ? t('m_update.downloading') : t('m_update.downloadingPct', { pct: p.pct })}
        {p.pct !== null && (
          <div className="update-bar" aria-hidden="true"><i style={{ width: `${p.pct}%` }} /></div>
        )}
      </div>
    );
  }
  if (p.kind === 'installer') return <p className="small" role="status" style={{ margin: '6px 0 0' }}>{t('m_update.installer')}</p>;
  if (p.kind === 'not-allowed') return <p className="small" role="status" style={{ margin: '6px 0 0' }}>{t('m_update.notAllowed')}</p>;
  if (p.kind === 'failed') return <p className="small danger" role="status" style={{ margin: '6px 0 0' }}>{t(`m_update.err.${p.reason}` as Key)}</p>;
  return null;
}

/** On Now, only while a newer release waits. */
export function UpdateBanner() {
  const s = useUpdate();
  useEffect(() => {
    void checkForUpdate();
  }, []);
  if (!s.supported || !s.available || !s.latest) return null;
  const busy = s.phase.kind === 'downloading';
  return (
    <section className="card update-banner">
      <div className="row" style={{ gap: 10, alignItems: 'center' }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <strong>{t('m_update.ready', { version: s.latest })}</strong>
          <div className="small muted">{t('m_update.readyWhy')}</div>
        </div>
        <button className="btn primary" disabled={busy} onClick={() => void installUpdate()}>
          {busy ? '…' : t('m_update.install')}
        </button>
      </div>
      <Status s={s} />
    </section>
  );
}

/** In Settings: this copy's version, the latest, and the switch for the daily check. */
export function UpdateSettings() {
  const s = useUpdate();
  useEffect(() => {
    void checkForUpdate();
  }, []);
  if (!s.supported) return null;
  const busy = s.phase.kind === 'downloading' || s.phase.kind === 'checking';
  return (
    <section className="card">
      <h2>{t('m_update.title')}</h2>
      <p className="small" style={{ margin: '0 0 6px' }}>
        {t('m_update.current', { version: s.current ?? '?' })}
        {s.available && s.latest ? <> · <strong>{t('m_update.latest', { version: s.latest })}</strong></> : null}
        {!s.available && s.checkedAt > 0 && s.phase.kind !== 'failed' ? <> · {t('m_update.upToDate')}</> : null}
      </p>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        {s.available ? (
          <button className="btn primary" disabled={busy} onClick={() => void installUpdate()}>{t('m_update.install')}</button>
        ) : (
          <button className="btn" disabled={busy} onClick={() => void checkForUpdate(true)}>
            {s.phase.kind === 'checking' ? '…' : t('m_update.checkNow')}
          </button>
        )}
      </div>
      <Status s={s} />
      <label className="row small" style={{ gap: 8, marginTop: 10, alignItems: 'center' }}>
        <input type="checkbox" checked={s.enabled} onChange={(e) => setUpdateChecks(e.target.checked)} />
        <span>{t('m_update.daily')}</span>
      </label>
      <p className="small muted" style={{ marginBottom: 0 }}>{t('m_update.how')}</p>
    </section>
  );
}
