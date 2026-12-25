/**
 * Taking a removal back.
 *
 * Right after anything is deleted a bar offers Undo for a few seconds; and Data keeps a list of
 * what was removed in the last weeks, each with Bring back. Nothing is erased when the student
 * deletes it (it is marked deleted and kept), so either brings it back as it was.
 */

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type DeletedEntry } from '../api.ts';
import { t, serverText, dateLocale, type Key } from '../i18n.ts';
import { Card } from '../ui.tsx';

/** Said once something is back, so the screen showing it can load it again. */
export const RESTORED_EVENT = 'atlas:restored';
/** A screen brought back what it had just deleted with its own Undo: the Undo bar here goes. */
export const UNDONE_EVENT = 'atlas:undone';

const kindKey = (kind: string): Key => `trash.kind.${kind}` as Key;

export function kindText(kind: string): string {
  const said = t(kindKey(kind)) as string | undefined;
  return said ?? kind;
}

function whyFailed(e: unknown): string {
  return e instanceof ApiError ? serverText(e.message) : e instanceof Error ? e.message : String(e);
}

/** The Undo bar after a deletion, anywhere on the desk. */
export function UndoDelete({ notify }: { notify: (text: string, danger?: boolean) => void }) {
  const [entry, setEntry] = useState<DeletedEntry | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let timer: number | undefined;
    const deleted = (e: Event) => {
      const since = (e as CustomEvent<string>).detail;
      void api
        .trash(since)
        .then((list) => {
          const newest = list[0];
          if (!newest) return;
          setEntry(newest);
          window.clearTimeout(timer);
          timer = window.setTimeout(() => setEntry(null), 12_000);
        })
        .catch(() => undefined);
    };
    const undone = () => setEntry(null);
    window.addEventListener('atlas:deleted', deleted);
    window.addEventListener(UNDONE_EVENT, undone);
    return () => {
      window.removeEventListener('atlas:deleted', deleted);
      window.removeEventListener(UNDONE_EVENT, undone);
      window.clearTimeout(timer);
    };
  }, []);

  if (!entry) return null;
  const undo = async () => {
    setBusy(true);
    try {
      await api.restoreDeleted(entry.key);
      setEntry(null);
      notify(t('trash.back', { label: entry.head.label }));
      window.dispatchEvent(new CustomEvent(RESTORED_EVENT));
    } catch (e) {
      notify(whyFailed(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="toast undo-toast" role="status">
      <span>{t('trash.removed', { kind: kindText(entry.head.kind), label: entry.head.label })}</span>
      <button type="button" className="btn small primary" disabled={busy} onClick={() => void undo()}>
        {t('trash.undo')}
      </button>
      <button type="button" className="undo-close" aria-label={t('trash.close')} title={t('trash.close')} onClick={() => setEntry(null)}>
        ×
      </button>
    </div>
  );
}

/** Data → Recently deleted: every removal of the last weeks, each brought back with one press. */
export function RecentlyDeletedCard({ notify }: { notify: (text: string, danger?: boolean) => void }) {
  const [list, setList] = useState<DeletedEntry[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [all, setAll] = useState(false);

  const load = useCallback(() => {
    void api
      .trash()
      .then(setList)
      .catch(() => setList([]));
  }, []);
  useEffect(() => {
    load();
    window.addEventListener('atlas:deleted', load);
    return () => window.removeEventListener('atlas:deleted', load);
  }, [load]);

  const bring = async (entry: DeletedEntry) => {
    setBusy(entry.key);
    try {
      await api.restoreDeleted(entry.key);
      notify(t('trash.back', { label: entry.head.label }));
      load();
      window.dispatchEvent(new CustomEvent(RESTORED_EVENT));
    } catch (e) {
      notify(whyFailed(e), true);
    } finally {
      setBusy(null);
    }
  };

  const shown = list ? (all ? list : list.slice(0, 8)) : [];
  return (
    <Card title={t('trash.title')}>
      <p className="small" style={{ marginTop: 0, color: 'var(--muted)' }}>
        {t('trash.hint')}
      </p>
      {list === null ? (
        <p className="small" style={{ color: 'var(--dim)' }}>{t('trash.loading')}</p>
      ) : list.length === 0 ? (
        <p className="small" style={{ color: 'var(--dim)' }}>{t('trash.empty')}</p>
      ) : (
        <ul className="trash-list">
          {shown.map((entry) => (
            <li key={entry.key}>
              <span className="trash-kind">{kindText(entry.head.kind)}</span>
              <span className="trash-label">
                {entry.head.label}
                {entry.more > 0 && <span className="trash-more"> {t('trash.more', { n: entry.more })}</span>}
              </span>
              <span className="trash-when">
                {new Date(entry.at).toLocaleString(dateLocale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
              </span>
              <button type="button" className="btn small" disabled={busy !== null} onClick={() => void bring(entry)}>
                {busy === entry.key ? t('trash.bringing') : t('trash.bring')}
              </button>
            </li>
          ))}
        </ul>
      )}
      {list && list.length > 8 && (
        <button type="button" className="btn small" style={{ marginTop: 8 }} onClick={() => setAll(!all)}>
          {all ? t('trash.fewer') : t('trash.all', { n: list.length })}
        </button>
      )}
    </Card>
  );
}
