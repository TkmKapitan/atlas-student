import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type Session, type BackupList, type AiStatusView } from '../api.ts';
import { Card, Pill, Empty } from '../ui.tsx';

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
          <h1>Data safety</h1>
          <div className="page-sub">Where your work lives, and how to get it back.</div>
        </div>
      </div>

      <div className="banner">
        <strong>Nothing can be rebuilt from the AI models.</strong> They answer a question and
        forget it — no provider keeps a copy of your history. Swapping models loses nothing;
        losing this database loses everything. Keep an exported bundle somewhere else.
      </div>

      <div className="grid cols-2">
        <div className="grid">
          <Card title="Where your data is">
            <div className="list">
              <div className="list-row">
                <span className="muted small">Database</span>
                <div className="spacer" />
                <span className="mono small">{session.dataDir}</span>
              </div>
              <div className="list-row">
                <span className="muted small">Exports</span>
                <div className="spacer" />
                <span className="mono small">{data?.exportDir ?? '—'}</span>
              </div>
              <div className="list-row">
                <span className="muted small">Recorded events</span>
                <div className="spacer" />
                <span className="mono small">{health?.events ?? '—'}</span>
              </div>
              <div className="list-row">
                <span className="muted small">Integrity</span>
                <div className="spacer" />
                {health
                  ? <Pill tone={health.ok ? 'ok' : 'danger'}>{health.ok ? 'healthy' : 'problem detected'}</Pill>
                  : <Pill>checking…</Pill>}
              </div>
            </div>

            <p className="small muted" style={{ marginTop: 14, marginBottom: 0 }}>
              Deliberately not in <code className="mono">%APPDATA%</code> and not inside OneDrive.
              If this folder is ever emptied, ATLAS refuses to start with a blank database rather
              than pretending it is a fresh install.
            </p>
          </Card>

          <Card title="Encryption on this computer">
            <div className="list">
              <div className="list-row">
                <span className="muted small">Data folder</span>
                <div className="spacer" />
                {enc ? <Pill tone={enc.encrypted ? 'ok' : 'danger'}>{enc.encrypted ? 'encrypted' : 'not encrypted'}</Pill> : <Pill>checking…</Pill>}
              </div>
              <div className="list-row">
                <span className="muted small">Key held by</span>
                <div className="spacer" />
                <span className="small">{enc?.holder === 'dpapi' ? 'your Windows account' : enc?.holder === 'file' ? 'a file in the data folder' : '—'}</span>
              </div>
              <div className="list-row">
                <span className="muted small">Recovery password</span>
                <div className="spacer" />
                {enc ? <Pill tone={enc.recovery ? 'ok' : 'warn'}>{enc.recovery ? 'set' : 'not set'}</Pill> : <Pill>checking…</Pill>}
              </div>
            </div>

            <p className="small muted" style={{ marginTop: 12 }}>
              The database, your files and the backups beside them are encrypted. A copy of the
              folder opens only on this computer, under your Windows account — or anywhere with
              the recovery password. Without that password, a new computer or a reinstalled
              Windows cannot open this folder, and nobody can recover it for you.
            </p>

            <div className="grid cols-2" style={{ gap: 8 }}>
              <label className="field">
                {enc?.recovery ? 'New recovery password' : 'Recovery password'}
                <input type="password" autoComplete="new-password" value={recovery} minLength={10} maxLength={512}
                       onChange={(e) => setRecovery(e.target.value)} placeholder="at least 10 characters" />
              </label>
              <label className="field">
                Again
                <input type="password" autoComplete="new-password" value={recoveryAgain} minLength={10} maxLength={512}
                       onChange={(e) => setRecoveryAgain(e.target.value)} />
              </label>
            </div>
            <div className="row wrap" style={{ gap: 8, alignItems: 'center' }}>
              <button className="btn primary" disabled={busy || !enc?.encrypted || recovery.length < 10 || recovery !== recoveryAgain}
                      onClick={() => void run(async () => {
                        await api.setRecoveryPassword(recovery);
                        setRecovery(''); setRecoveryAgain('');
                      }, 'Recovery password set. Write it down somewhere safe.')}>
                {enc?.recovery ? 'Change recovery password' : 'Set recovery password'}
              </button>
              {recoveryAgain.length > 0 && recovery !== recoveryAgain && <span className="small" style={{ color: 'var(--danger)' }}>The two do not match.</span>}
            </div>
          </Card>

          <Card title="Backups and exports">
            <div className="row wrap" style={{ gap: 8, marginBottom: 12 }}>
              <button className="btn" disabled={busy}
                      onClick={() => void run(api.createBackup, 'Backup created.')}>
                Back up now
              </button>
              <button className="btn primary" disabled={busy || passphrase.length < 10}
                      onClick={() => void run(() => api.exportBundle(passphrase), 'Encrypted bundle exported.')}>
                Export encrypted copy
              </button>
            </div>

            <label className="field" style={{ marginBottom: 12 }}>
              Export passphrase
              <input type="password" value={passphrase} minLength={10} maxLength={512}
                     onChange={(e) => setPassphrase(e.target.value)}
                     placeholder="at least 10 characters" />
              <span className="small" style={{ color: 'var(--dim)' }}>
                {/* The default export target is OneDrive, so an unencrypted bundle would sync
                    a complete academic history to a third party. */}
                The bundle is encrypted with AES-256-GCM before it is written. Without this
                passphrase the file is useless — to you as well, so keep it somewhere safe.
              </span>
            </label>

            <p className="small muted" style={{ marginTop: 0 }}>
              <strong>Backups</strong> sit beside the database and guard against corruption or a
              mistake. <strong>Exports</strong> are written outside it — that is the copy that
              survives losing the folder or the machine.
            </p>

            {!data || data.backups.length === 0 ? <Empty>No backups yet.</Empty> : (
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
          <Card title="If the folder is deleted">
            <ol className="small muted" style={{ paddingLeft: 18, marginTop: 0, lineHeight: 1.8 }}>
              <li>ATLAS will refuse to start and tell you what it last saw.</li>
              <li>
                Run <code className="mono">pnpm data info</code> to list the backups it can find.
              </li>
              <li>
                Restore with <code className="mono">pnpm data restore &lt;file&gt;</code> — the current
                database is snapshotted first, so a mistaken restore is itself reversible.
              </li>
              <li>
                If the whole folder is gone, import your exported bundle instead:{' '}
                <code className="mono">pnpm data import &lt;bundle&gt;</code>.
              </li>
            </ol>
          </Card>

          <Card
            title="AI models"
            action={
              <button
                className="btn sm"
                disabled={busy}
                onClick={() => void run(() => api.refreshAi(), 'Looked again.')}
              >
                Look again
              </button>
            }
          >
            <p className="small muted" style={{ marginTop: 0 }}>
              ATLAS works with none of these. What they add is reading photographed pages, writing
              practice questions, and marking free text — never a mastery number, which is always
              arithmetic.
            </p>

            {ai === null ? (
              <Empty>Checking…</Empty>
            ) : (
              <>
                <div className="row wrap" style={{ marginBottom: 10 }}>
                  <Pill tone={ai.canReason ? 'ok' : 'warn'}>
                    {ai.canReason ? 'can reason' : 'no reasoning model'}
                  </Pill>
                  <Pill tone={ai.canRead ? 'ok' : 'warn'}>
                    {ai.canRead ? 'can read pages' : 'no vision model'}
                  </Pill>
                </div>

                {ai.models.length === 0 ? (
                  <Empty>
                    Nothing installed. Run <code className="mono">pnpm ai:setup</code> in the project
                    folder — it checks this machine, says what it would download, and asks before
                    doing anything.
                  </Empty>
                ) : (
                  <div className="list">
                    {ai.models.map((model) => (
                      <div key={`${model.provider}/${model.model}`} className="list-row">
                        <span className="mono">{model.model}</span>
                        <div className="spacer" />
                        <span className="small muted">{model.roles.join(" · ") || "no role"}</span>
                      </div>
                    ))}
                  </div>
                )}

                {ai.note && <p className="small muted">{ai.note}</p>}

                <p className="small muted">
                  Providers:{" "}
                  {ai.providers.length === 0
                    ? 'none reachable'
                    : ai.providers.map((p) => `${p.id}${p.local ? ' (local)' : ' (cloud)'}`).join(', ')}
                </p>
              </>
            )}
          </Card>

          <Card title="Recent decisions">
            <p className="small muted" style={{ marginTop: 0 }}>
              Every significant automatic change is recorded with its reason.
            </p>
            {audit.length === 0 ? <Empty>Nothing recorded yet.</Empty> : (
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
