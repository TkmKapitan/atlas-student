import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type Session, type BackupList, type AiStatusView } from '../api.ts';
import { Card, Pill, Empty } from '../ui.tsx';
import { t } from '../i18n.ts';
import { PasswordInput } from '../password-input.tsx';
import { OffsiteCard } from './Offsite.tsx';
import { SyncCard } from './SyncCard.tsx';
import { UpdatesCard } from './Updates.tsx';
import { RecentlyDeletedCard } from './Trash.tsx';

/**
 * Data safety.
 *
 * This page exists because the honest answer to "what if I delete this folder" has to be
 * visible, not buried in documentation. It states plainly what is protected, what is not, and
 * the one thing that cannot be recovered from anywhere.
 */
export function Data({ session, notify }: { session: Session; notify: (t: string, danger?: boolean) => void }) {
  const [data, setData] = useState<BackupList | null>(null);
  const [health, setHealth] = useState<Awaited<ReturnType<typeof api.health>> | null>(null);
  const [audit, setAudit] = useState<Awaited<ReturnType<typeof api.audit>>>([]);
  const [ai, setAi] = useState<AiStatusView | null>(null);
  const [busy, setBusy] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const [enc, setEnc] = useState<Awaited<ReturnType<typeof api.encryption>> | null>(null);
  const [recovery, setRecovery] = useState('');
  const [recoveryAgain, setRecoveryAgain] = useState('');

  const load = useCallback(async () => {
    try {
      const [b, h, a, m, e] = await Promise.all([api.backups(), api.health(), api.audit(), api.ai(), api.encryption()]);
      setData(b); setHealth(h); setAudit(a); setAi(m); setEnc(e);
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    }
  }, [notify]);

  useEffect(() => { void load(); }, [load]);

  const run = async (fn: () => Promise<unknown>, message: string) => {
    setBusy(true);
    try {
      await fn();
      await load();
      notify(message);
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    } finally { setBusy(false); }
  };

  const mb = (bytes: number) => `${(bytes / 1_048_576).toFixed(2)} MB`;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('data.title')}</h1>
          <div className="page-sub">{t('data.sub')}</div>
        </div>
      </div>

      <div className="banner">
        <strong>{t('data.banner.strong')}</strong> {t('data.banner.body')}
      </div>

      <div className="grid cols-2">
        <div className="grid">
          <Card title={t('data.where')}>
            <div className="list">
              <div className="list-row">
                <span className="muted small">{t('data.database')}</span>
                <div className="spacer" />
                <span className="mono small">{session.dataDir}</span>
              </div>
              <div className="list-row">
                <span className="muted small">{t('data.exports')}</span>
                <div className="spacer" />
                <span className="mono small">{data?.exportDir ?? '—'}</span>
              </div>
              <div className="list-row">
                <span className="muted small">{t('data.events')}</span>
                <div className="spacer" />
                <span className="mono small">{health?.events ?? '—'}</span>
              </div>
              <div className="list-row">
                <span className="muted small">{t('data.integrity')}</span>
                <div className="spacer" />
                {health
                  ? <Pill tone={health.ok ? 'ok' : 'danger'}>{health.ok ? t('data.healthy') : t('data.problem')}</Pill>
                  : <Pill>{t('data.checking')}</Pill>}
              </div>
            </div>

            <p className="small muted" style={{ marginTop: 14, marginBottom: 0 }}>
              {t('data.where.note')}
            </p>
          </Card>

          <Card title={t('data.enc.title')}>
            <div className="list">
              <div className="list-row">
                <span className="muted small">{t('data.enc.folder')}</span>
                <div className="spacer" />
                {enc ? <Pill tone={enc.encrypted ? 'ok' : 'danger'}>{enc.encrypted ? t('data.enc.encrypted') : t('data.enc.notEncrypted')}</Pill> : <Pill>{t('data.checking')}</Pill>}
              </div>
              <div className="list-row">
                <span className="muted small">{t('data.enc.keyBy')}</span>
                <div className="spacer" />
                <span className="small">{enc?.holder === 'dpapi'
                    ? t('data.enc.windows')
                    : enc?.holder === 'keychain'
                      ? t('data.enc.keychain')
                      : enc?.holder === 'secret-service'
                        ? t('data.enc.secret')
                        : enc?.holder === 'file'
                          ? t('data.enc.file')
                          : '—'}</span>
              </div>
              <div className="list-row">
                <span className="muted small">{t('data.enc.recovery')}</span>
                <div className="spacer" />
                {enc ? <Pill tone={enc.recovery ? 'ok' : 'warn'}>{enc.recovery ? t('data.enc.set') : t('data.enc.notSet')}</Pill> : <Pill>{t('data.checking')}</Pill>}
              </div>
            </div>

            <p className="small muted" style={{ marginTop: 12 }}>
              {t('data.enc.note')}
            </p>

            <div className="grid cols-2" style={{ gap: 8 }}>
              <label className="field">
                {enc?.recovery ? t('data.enc.new') : t('data.enc.recovery')}
                <PasswordInput autoComplete="new-password" value={recovery} minLength={10} maxLength={512}
                       onChange={(e) => setRecovery(e.target.value)} placeholder={t('data.enc.min')} />
              </label>
              <label className="field">
                {t('data.enc.again')}
                <PasswordInput autoComplete="new-password" value={recoveryAgain} minLength={10} maxLength={512}
                       onChange={(e) => setRecoveryAgain(e.target.value)} />
              </label>
            </div>
            <div className="row wrap" style={{ gap: 8, alignItems: 'center' }}>
              <button className="btn primary" disabled={busy || !enc?.encrypted || recovery.length < 10 || recovery !== recoveryAgain}
                      onClick={() => void run(async () => {
                        await api.setRecoveryPassword(recovery);
                        setRecovery(''); setRecoveryAgain('');
                      }, t('data.enc.done'))}>
                {enc?.recovery ? t('data.enc.change') : t('data.enc.setBtn')}
              </button>
              {recoveryAgain.length > 0 && recovery !== recoveryAgain && <span className="small" style={{ color: 'var(--danger)' }}>{t('data.enc.mismatch')}</span>}
            </div>
          </Card>

          <Card title={t('data.backups')}>
            <div className="row wrap" style={{ gap: 8, marginBottom: 12 }}>
              <button className="btn" disabled={busy}
                      onClick={() => void run(api.createBackup, t('data.backup.done'))}>
                {t('data.backup.now')}
              </button>
              <button className="btn primary" disabled={busy || passphrase.length < 10}
                      onClick={() => void run(() => api.exportBundle(passphrase), t('data.export.done'))}>
                {t('data.export.btn')}
              </button>
            </div>

            <label className="field" style={{ marginBottom: 12 }}>
              {t('data.export.passphrase')}
              <PasswordInput value={passphrase} minLength={10} maxLength={512}
                     onChange={(e) => setPassphrase(e.target.value)}
                     placeholder={t('data.enc.min')} />
              <span className="small" style={{ color: 'var(--dim)' }}>
                {/* The default export target is OneDrive, so an unencrypted bundle would sync
                    a complete academic history to a third party. */}
                {t('data.export.note')}
              </span>
            </label>

            <p className="small muted" style={{ marginTop: 0 }}>
              {t('data.backups.note')}
            </p>

            {!data || data.backups.length === 0 ? <Empty>{t('data.backups.none')}</Empty> : (
              <div className="list">
                {data.backups.slice(0, 8).map((b) => (
                  <div key={b.file} className="list-row">
                    <span className="mono small" style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {b.file}
                    </span>
                    <div className="spacer" />
                    <Pill>{b.kind}</Pill>
                    <span className="small muted mono">{mb(b.byteSize)}</span>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>

        <div className="grid">
          <RecentlyDeletedCard notify={notify} />

          <SyncCard notify={notify} />

          <OffsiteCard notify={notify} />

          <UpdatesCard notify={notify} />

          <Card title={t('data.deleted')}>
            <ol className="small muted" style={{ paddingLeft: 18, marginTop: 0, lineHeight: 1.8 }}>
              <li>{t('data.deleted.1')}</li>
              <li>{t('data.deleted.2')}</li>
              <li>{t('data.deleted.3')}</li>
            </ol>
          </Card>

          <Card
            title={t('data.ai')}
            action={
              <button
                className="btn sm"
                disabled={busy}
                onClick={() => void run(() => api.refreshAi(), t('data.ai.looked'))}
              >
                {t('data.ai.look')}
              </button>
            }
          >
            <p className="small muted" style={{ marginTop: 0 }}>
              {t('data.ai.note')}
            </p>

            {ai === null ? (
              <Empty>{t('data.checking')}</Empty>
            ) : (
              <>
                <div className="row wrap" style={{ marginBottom: 10 }}>
                  <Pill tone={ai.canReason ? 'ok' : 'warn'}>
                    {ai.canReason ? t('data.ai.canReason') : t('data.ai.noReason')}
                  </Pill>
                  <Pill tone={ai.canRead ? 'ok' : 'warn'}>
                    {ai.canRead ? t('data.ai.canRead') : t('data.ai.noVision')}
                  </Pill>
                </div>
                {ai.smallOnly && <p className="small muted">{t('data.ai.smallOnly')}</p>}

                {ai.models.length === 0 ? (
                  <Empty>
                    {t('data.noModels')}
                  </Empty>
                ) : (
                  <div className="list">
                    {ai.models.map((model) => (
                      <div key={`${model.provider}/${model.model}`} className="list-row">
                        <span className="mono">{model.model}</span>
                        <div className="spacer" />
                        <span className="small muted">{model.roles.join(' · ') || t('data.noRole')}</span>
                      </div>
                    ))}
                  </div>
                )}

                {ai.note && <p className="small muted">{ai.note}</p>}

                <p className="small muted">
                  {t('data.ai.providers')}{" "}
                  {ai.providers.length === 0
                    ? t('data.ai.noneReachable')
                    : ai.providers.map((p) => `${p.id}${p.local ? ' (local)' : ' (cloud)'}`).join(', ')}
                </p>
              </>
            )}
          </Card>

          <Card title={t('data.decisions')}>
            <p className="small muted" style={{ marginTop: 0 }}>
              {t('data.decisions.note')}
            </p>
            {audit.length === 0 ? <Empty>{t('data.decisions.none')}</Empty> : (
              <div className="list">
                {audit.slice(0, 10).map((d, i) => (
                  <div key={`${d.created_at}-${i}`} className="list-row" style={{ alignItems: 'flex-start' }}>
                    <div style={{ minWidth: 0 }}>
                      <div className="small mono muted">{d.decision_kind}</div>
                      <div className="small">{d.reason}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
