import { useEffect, useRef, useState } from 'react';
import { api, ApiError, type SyncRun, type SyncView } from '../api.ts';
import { Card, Pill } from '../ui.tsx';
import { t, dateLocale, serverText } from '../i18n.ts';
import { PasswordInput } from '../password-input.tsx';
import { SyncActivity } from './SyncProgress.tsx';

/** Letters and digits that cannot be mistaken for one another when copied by hand. */
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

/** Twenty-four characters in groups of four: about 115 bits, and easy to type on another keyboard. */
function makePassphrase(): string {
  const bytes = new Uint8Array(24);
  // Rejection keeps every letter equally likely (256 is not a multiple of the alphabet's size).
  const out: string[] = [];
  while (out.length < 24) {
    crypto.getRandomValues(bytes);
    for (const b of bytes) {
      if (b < 248 && out.length < 24) out.push(ALPHABET[b % ALPHABET.length]!);
    }
  }
  return out.join('').replace(/(.{4})(?=.)/g, '$1-');
}

/** A status line from the core: its parts, each in the student's language where known. */
const lineText = (line: string): string => line.split(', ').map(serverText).join(', ');

const when = (run: SyncRun | null): string =>
  run ? new Date(run.at).toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit' }) : t('sync.never');

/**
 * Syncing with the student's other computers: a passphrase they share, and one or more ways for
 * them to meet — a shared folder, a private repository, the same network. Used on the Data screen,
 * and on a fresh start as "join the computer I already use" (`join`), which reloads once the
 * first exchange is done.
 */
export function SyncCard({ notify, join = false }: { notify: (text: string, danger?: boolean) => void; join?: boolean }) {
  const [view, setView] = useState<SyncView | null>(null);
  const [editing, setEditing] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const [again, setAgain] = useState('');
  const [made, setMade] = useState(false);
  const [folder, setFolder] = useState('');
  const [git, setGit] = useState('');
  const [nearby, setNearby] = useState(true);
  const [peers, setPeers] = useState('');
  const [busy, setBusy] = useState(false);
  const [joining, setJoining] = useState(false);
  /** "Sync now" pressed and not answered yet: the card looks at how far it is meanwhile. */
  const [kicked, setKicked] = useState(false);
  /** Both computers set up a semester of their own: what the core said, until kept or cancelled. */
  const [both, setBoth] = useState<string | null>(null);
  /** The other computer did not answer: whether it has a semester is not known, so no "use the other's". */
  const [bothUnsure, setBothUnsure] = useState(false);
  const [suggestions, setSuggestions] = useState<{ label: string; path: string }[]>([]);
  const poll = useRef<number | null>(null);

  const fill = (v: SyncView) => {
    setView(v);
    setFolder(v.folder?.dir ?? '');
    setGit(v.git?.url ?? '');
    setNearby(v.on ? v.nearby != null : true);
    setPeers(
      (v.nearby?.peers ?? [])
        .filter((p) => p.manual)
        .map((p) => p.address)
        .join(', '),
    );
  };

  useEffect(() => {
    void api.sync().then(fill).catch(() => setView(null));
    // The cloud folders the copy outside this computer found are good shared folders too.
    void api.offsite().then((o) => setSuggestions(o.suggestions)).catch(() => undefined);
    return () => {
      if (poll.current !== null) window.clearTimeout(poll.current);
    };
  }, []);

  // While a run is going, look again every second and a half; on a fresh start, reload once it is done.
  useEffect(() => {
    if (!view?.running && !joining && !kicked && !view?.serving) return;
    poll.current = window.setTimeout(() => {
      void api
        .sync()
        .then((v) => {
          setView(v);
          if (joining && !v.running) {
            const runs = [v.folder?.last, v.git?.last, v.nearby?.last].filter((r): r is SyncRun => r != null);
            if (runs.some((r) => r.ok)) window.location.reload();
            else if (runs.length > 0) setJoining(false);
          }
        })
        .catch(() => undefined);
    }, 1500);
    return () => {
      if (poll.current !== null) window.clearTimeout(poll.current);
    };
  }, [view, joining, kicked]);

  if (!view || !view.available) return null;

  const configured = view.on === true && !view.needsPassphrase;
  const firstTime = !view.on;
  const needAgain = firstTime && !join && !made;
  const passOk = firstTime || view.needsPassphrase ? passphrase.trim().length >= 12 && (!needAgain || passphrase === again) : passphrase.length === 0 || passphrase.trim().length >= 12;
  const anyWay = folder.trim().length > 0 || git.trim().length > 0 || nearby;

  const save = async (choice: 'together' | 'replace' | null = null) => {
    const together = choice !== null;
    setBusy(true);
    setBoth(null);
    try {
      const next = await api.setSync({
        ...(passphrase.trim().length > 0 ? { passphrase: passphrase.trim() } : {}),
        folder: folder.trim() || null,
        git: git.trim() || null,
        nearby,
        peers: peers
          .split(/[,\s]+/)
          .map((p) => p.trim())
          .filter((p) => p.length > 0),
        ...(choice === 'together' ? { together: true } : {}),
        ...(choice === 'replace' ? { replace: true } : {}),
      });
      fill(next);
      setPassphrase('');
      setAgain('');
      setMade(false);
      setEditing(false);
      notify(t('sync.saved'));
      if (join) setJoining(true);
    } catch (e) {
      // Both computers set up a semester of their own: said here, with the way on, not as a toast.
      if (e instanceof ApiError && e.kind === 'conflict' && !together) {
        setBoth(e.message);
        setBothUnsure(e.raw.startsWith('could not ask every computer'));
      }
      else notify(e instanceof ApiError ? e.message : String(e), true);
    } finally {
      setBusy(false);
    }
  };

  /** Sync now, with the card showing each step while the core works (it answers when all is done). */
  const syncNow = async () => {
    setKicked(true);
    try {
      fill(await api.syncNow());
      notify(t('sync.done'));
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    } finally {
      setKicked(false);
    }
  };

  const act = async (work: () => Promise<SyncView>, done: string) => {
    setBusy(true);
    try {
      fill(await work());
      notify(done);
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    } finally {
      setBusy(false);
    }
  };

  const ways: { key: string; label: string; detail: string | null; run: SyncRun | null }[] = [
    ...(view.folder ? [{ key: 'folder', label: t('sync.wayFolder'), detail: view.folder.dir, run: view.folder.last }] : []),
    ...(view.git ? [{ key: 'git', label: t('sync.wayGit'), detail: view.git.url, run: view.git.last }] : []),
    ...(view.nearby ? [{ key: 'nearby', label: t('sync.wayNearby'), detail: null, run: view.nearby.last }] : []),
  ];
  const here = view.here && view.here.addresses.length > 0 ? view.here.addresses.join(', ') : null;

  const status = (
    <>
      <SyncActivity view={view} starting={kicked} />
      <div className="list">
        {ways.map((w) => (
          <div key={w.key} className="list-row" style={{ alignItems: 'flex-start', gap: 10 }}>
            <Pill tone={w.run === null ? undefined : w.run.ok ? 'ok' : 'warn'}>{w.label}</Pill>
            <div style={{ minWidth: 0, flex: 1 }}>
              {w.detail && <div className="small mono" style={{ wordBreak: 'break-all' }}>{w.detail}</div>}
              <div className="small muted">
                {when(w.run)}
                {w.run ? ` — ${lineText(w.run.line)}` : ''}
              </div>
            </div>
          </div>
        ))}
      </div>
      {view.nearby && (
        <div className="small muted" style={{ marginTop: 8 }}>
          {view.nearby.peers.length === 0
            ? t('sync.peersNone')
            : view.nearby.peers.map((p) => `${p.address} (${p.seenSecondsAgo !== null ? t('sync.peerHeard', { s: p.seenSecondsAgo }) : t('sync.peerTyped')})`).join(' · ')}
          {here && <div>{t('sync.here', { addresses: here })}</div>}
          {!view.nearby.listening && <div>{t('sync.notListening')}</div>}
          {(view.nearby.otherGroups ?? 0) > 0 && <div>{t('sync.otherGroups', { n: view.nearby.otherGroups ?? 0 })}</div>}
        </div>
      )}
      {(view.conflicts ?? 0) > 0 && <p className="small dim">{t('sync.conflicts', { n: view.conflicts ?? 0 })}</p>}
    </>
  );

  const form = (
    <>
      {view.needsPassphrase && <p className="small" style={{ color: 'var(--warn)' }}>{t('sync.needsPassphrase')}</p>}
      <label className="field">
        {firstTime || view.needsPassphrase ? t('sync.passphrase') : t('sync.passphraseKeep')}
        <div className="row" style={{ gap: 6 }}>
          <PasswordInput
            className={`input${made ? ' mono' : ''}`}
            reveal={made}
            value={passphrase}
            maxLength={256}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => {
              setPassphrase(e.target.value);
              setMade(false);
            }}
            style={{ flex: 1, minWidth: 0 }}
          />
          {firstTime && !join && (
            <button
              type="button"
              className="btn ghost sm"
              onClick={() => {
                setPassphrase(makePassphrase());
                setAgain('');
                setMade(true);
              }}
            >
              {t('sync.make')}
            </button>
          )}
        </div>
      </label>
      {made && <p className="small" style={{ color: 'var(--warn)', marginTop: 4 }}>{t('sync.made')}</p>}
      {needAgain && (
        <label className="field">
          {t('sync.again')}
          <PasswordInput className="input" value={again} maxLength={256} autoComplete="off" onChange={(e) => setAgain(e.target.value)} />
        </label>
      )}
      {needAgain && again.length > 0 && passphrase !== again && <p className="small" style={{ color: 'var(--danger)' }}>{t('sync.mismatch')}</p>}

      <p className="small dim" style={{ marginTop: 6 }}>{t('sync.groupsHint')}</p>

      <p className="small" style={{ margin: '12px 0 4px' }}>{t('sync.ways')}</p>

      <label className="row" style={{ gap: 8, alignItems: 'flex-start' }}>
        <input type="checkbox" checked={nearby} onChange={(e) => setNearby(e.target.checked)} style={{ marginTop: 3 }} />
        <span>
          {t('sync.nearby')}
          <span className="small dim" style={{ display: 'block' }}>{t('sync.nearbyHint')}</span>
        </span>
      </label>
      {nearby && (
        <label className="field" style={{ marginLeft: 24 }}>
          <span className="small">{t('sync.peers')}</span>
          <input className="input mono" value={peers} maxLength={200} spellCheck={false} placeholder="192.168.1.50" onChange={(e) => setPeers(e.target.value)} />
          {here && <span className="small dim">{t('sync.here', { addresses: here })}</span>}
        </label>
      )}

      <label className="field" style={{ marginTop: 10 }}>
        {t('sync.folder')}
        {suggestions.length > 0 && (
          <div className="row wrap" style={{ gap: 6, margin: '4px 0' }}>
            {suggestions.map((s) => (
              <button key={s.path} type="button" className={`btn sm${folder === s.path ? ' primary' : ' ghost'}`} onClick={() => setFolder(s.path)} title={s.path}>
                {s.label}
              </button>
            ))}
          </div>
        )}
        <input className="input mono" value={folder} maxLength={1024} spellCheck={false} placeholder={'D:\\Shared  ·  /media/you/Shared'} onChange={(e) => setFolder(e.target.value)} />
        <span className="small dim">{t('sync.folderHint')}</span>
      </label>

      <label className="field" style={{ marginTop: 10 }}>
        {t('sync.git')}
        <input className="input mono" value={git} maxLength={512} spellCheck={false} placeholder="https://github.com/you/atlas-sync.git" onChange={(e) => setGit(e.target.value)} />
        <span className="small dim">{view.gitFound ? t('sync.gitHint') : t('sync.noGit')}</span>
      </label>

      <p className="small dim">{t('sync.dualBoot')}</p>
      {firstTime && !join && <p className="small dim">{t('sync.secondHint')}</p>}

      {both && (
        <div className="card" style={{ borderColor: 'var(--warn)', margin: '8px 0' }}>
          <p className="small" style={{ margin: 0 }}>{both}</p>
          <div className="row wrap" style={{ gap: 8, marginTop: 8 }}>
            <button className="btn ghost" disabled={busy} onClick={() => setBoth(null)}>
              {t('sync.both.cancel')}
            </button>
            <button className="btn" disabled={busy} onClick={() => void save('together')}>
              {bothUnsure ? t('sync.both.anyway') : t('sync.both.keep')}
            </button>
            {!bothUnsure && (
              <button className="btn primary" disabled={busy} onClick={() => void save('replace')}>
                {t('sync.both.replace')}
              </button>
            )}
          </div>
        </div>
      )}

      <div className="row wrap" style={{ gap: 8 }}>
        <button className="btn primary" disabled={busy || !passOk || !anyWay} onClick={() => void save()}>
          {busy ? t('sync.saving') : join ? t('sync.join') : configured ? t('sync.update') : t('sync.save')}
        </button>
        {editing && (
          <button className="btn ghost" disabled={busy} onClick={() => setEditing(false)}>
            {t('sync.cancel')}
          </button>
        )}
      </div>
    </>
  );

  if (join) {
    return (
      <div>
        <p className="small dim" style={{ margin: '6px 0' }}>{t('sync.joinNote')}</p>
        {joining || view.running ? (
          <>
            <p className="small">{t('sync.joinWaiting')}</p>
            {status}
          </>
        ) : (
          <>
            {view.on && status}
            {form}
          </>
        )}
      </div>
    );
  }

  return (
    <Card title={t('sync.title')}>
      <p className="small muted" style={{ marginTop: 0 }}>{t('sync.intro')}</p>
      {configured && !editing ? (
        <>
          {status}
          <div className="row wrap" style={{ gap: 8, marginTop: 10 }}>
            <button className="btn primary" disabled={busy || kicked || view.running} onClick={() => void syncNow()}>
              {busy || kicked || view.running ? t('sync.syncing') : t('sync.now')}
            </button>
            <button className="btn ghost" disabled={busy} onClick={() => setEditing(true)}>
              {t('sync.change')}
            </button>
            <button className="btn ghost" disabled={busy} onClick={() => void act(api.syncOff, t('sync.offDone'))}>
              {t('sync.off')}
            </button>
          </div>
        </>
      ) : (
        form
      )}
    </Card>
  );
}
