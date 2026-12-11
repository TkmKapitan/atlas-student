import { useEffect, useState } from 'react';
import { api, type SyncView } from '../api.ts';
import { t, type Key } from '../i18n.ts';

/**
 * What a sync run is doing right now, and what the other computers are fetching from this one:
 * so "Sync now" is never a button that goes quiet for minutes. Shown on the sync card, and as a
 * small line at the foot of the menu while files or changes are really moving.
 */

const WAY: Record<'folder' | 'git' | 'nearby', Key> = { folder: 'sync.wayFolder', git: 'sync.wayGit', nearby: 'sync.wayNearby' };

const mb = (bytes: number): string => (bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(bytes >= 100 * 1024 * 1024 ? 0 : 1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

export const elapsed = (seconds: number): string =>
  seconds < 60 ? t('sync.sec', { s: seconds }) : t('sync.min', { m: Math.floor(seconds / 60), s: seconds % 60 });

/** The step in words: "Receiving changes: 3 of 25". */
export function stepText(p: NonNullable<SyncView['progress']>): string {
  const counts = { done: p.done, total: p.total ?? '?' };
  const line =
    p.step === 'look'
      ? t('sync.step.look')
      : p.step === 'receive'
        ? t('sync.step.receive', counts)
        : p.step === 'send'
          ? t('sync.step.send', counts)
          : t(p.way === 'nearby' ? 'sync.step.filesIn' : 'sync.step.files', counts);
  return p.bytes > 0 && p.step !== 'look' ? `${line} · ${mb(p.bytes)}` : line;
}

/** Whether a run is really moving something (not the minute's quick look that finds nothing). */
export const moving = (v: SyncView | null): boolean =>
  !!v?.progress && v.progress.step !== 'look' && (v.progress.total ?? 1) > 0;

export function servingText(s: NonNullable<SyncView['serving']>): string {
  const parts = [
    ...(s.batches > 0 ? [t('sync.serving.batches', { n: s.batches })] : []),
    ...(s.files > 0 ? [t('sync.serving.files', { n: s.files })] : []),
  ];
  return t('sync.serving', { what: `${parts.join(', ')} · ${mb(s.bytes)}` });
}

/** The block on the sync card: way, step, a bar, how long; and what is being fetched from here. */
export function SyncActivity({ view, starting }: { view: SyncView; starting: boolean }) {
  const p = view.progress ?? null;
  const s = view.serving ?? null;
  if (!p && !s && !starting && !view.running) return null;
  const pct = p && p.total !== null && p.total > 0 ? Math.min(100, Math.round((p.done / p.total) * 100)) : null;
  return (
    <div className="sync-activity" role="status" aria-live="polite">
      {(p || starting || view.running) && (
        <div>
          <div className="row" style={{ gap: 8, justifyContent: 'space-between' }}>
            <span className="small">
              <span className="sync-dot" aria-hidden="true" />
              {p ? `${t(WAY[p.way])}: ${stepText(p)}` : t('sync.step.start')}
            </span>
            {p && <span className="small dim">{elapsed(p.seconds)}</span>}
          </div>
          <div className={`bar sync-bar${pct === null ? ' busy' : ''}`}>
            <i style={pct === null ? undefined : { width: `${Math.max(3, pct)}%` }} />
          </div>
        </div>
      )}
      {s && (
        <p className="small" style={{ margin: p ? '8px 0 0' : 0 }}>
          <span className="sync-dot out" aria-hidden="true" />
          {servingText(s)}
        </p>
      )}
    </div>
  );
}

/**
 * The foot of the menu: one line while changes or files are moving, in either direction. Looks
 * every few seconds while the window is in front, and not at all when syncing is off.
 */
export function SyncPulse({ onOpen }: { onOpen: () => void }) {
  const [view, setView] = useState<SyncView | null>(null);
  useEffect(() => {
    let alive = true;
    let timer: number | null = null;
    const look = async () => {
      if (document.visibilityState === 'visible') {
        try {
          const v = await api.sync();
          if (!alive) return;
          setView(v);
          // Syncing off here: looked at again only rarely, in case it is set up later.
          if (!v.available || !v.on) {
            timer = window.setTimeout(() => void look(), 60_000);
            return;
          }
        } catch {
          /* the core is restarting: tried again below */
        }
      }
      if (alive) timer = window.setTimeout(() => void look(), 4000);
    };
    void look();
    return () => {
      alive = false;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, []);

  const p = moving(view) ? view!.progress! : null;
  const s = view?.serving ?? null;
  if (!p && !s) return null;
  const pct = p && p.total ? Math.min(100, Math.round((p.done / p.total) * 100)) : null;
  return (
    <button type="button" className="sync-pulse" onClick={onOpen} title={p ? stepText(p) : s ? servingText(s) : ''}>
      <span className="sync-dot" aria-hidden="true" />
      <span>{p ? t('sync.pulse') : t('sync.pulse.serving')}</span>
      {pct !== null && <span className="dim">{pct}%</span>}
    </button>
  );
}
